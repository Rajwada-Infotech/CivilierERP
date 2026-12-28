"use strict";

/**
 * backend/routes/employeePortal.js
 *
 * Employee-facing endpoints for the Employee Portal. Mounted at /api/employee-portal behind authenticateToken +
 * role("employee") in server.js. Every handler resolves the caller's own Employee Master record from the signed-in
 * user's e-mail (the same match Employee Attendance uses) and scopes every query to that EmployeeId -- the client
 * never supplies an employee id.
 *
 *   GET    /me                      profile
 *   GET    /salary                  CTC / structure, latest payslip breakdown, monthly history
 *   GET    /payslips                locked payroll months, newest first
 *   GET    /payslips/:runId         one payslip (earnings, deductions, net)
 *   GET    /login-history           this person's recent sign-ins
 *   GET    /attendance?month=YYYY-MM
 *   GET    /holidays?year=YYYY
 *   GET    /leave/balances?year=YYYY
 *   GET    /leave                   leave history
 *   POST   /leave                   apply (Pending until HR decides)
 *   DELETE /leave/:id               withdraw a Pending application
 */

const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { bumpCacheVersion } = require("../redis");
const attendanceSvc = require("../services/employeeAttendance");
const movementSvc = require("../services/attendanceMovement");
const faceSvc = require("../services/face/faceService");
const leaveLedger = require("../services/leaveLedger");

const LEAVE_TYPES = ["Casual", "Sick", "Earned", "Unpaid", "Comp Off"];
const LIMITED_TYPES = ["Casual", "Sick", "Earned", "Comp Off"];

const toDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const punchOut = require("../services/punchOutRequests");
const autoOut = require("../services/autoPunchOut");
const bad = (res, msg, status = 400) => res.status(status).json({ error: msg });

// ── The caller's own Employee Master record ──────────────────────────────────
async function resolveEmployee(req, res, next) {
  try {
    // A view-only session (HR / Super Admin looking at an employee's portal, from Employee Master) may read, never write.
    const viewAs = Number(req.user?.viewAs) || null;
    if (viewAs && !["GET", "HEAD"].includes(req.method)) {
      return bad(res, "You are viewing this portal in view-only mode. Actions are disabled.", 403);
    }
    const email = String(req.user?.email || "").trim();
    if (!email) return bad(res, "Your login has no e-mail address, so it can't be matched to an employee.", 403);
    const r = await getPool().request().input("Email", sql.NVarChar(150), email).input("ViewAs", sql.Int, viewAs).query(`
      SELECT e.EmployeeId, e.EmployeeCode, e.EmployeeName, e.Email, e.Mobile, e.Department, e.Designation, e.BranchLocation,
             e.EmploymentType, e.JoiningDate, e.ConfirmationDate, e.CompanyId, comp.name AS CompanyName,
             e.CTCAmount, e.CTCFrequency, e.SalaryStructureCode, e.PhotoBase64,
             e.BankName, e.BankAccountNumber
      FROM dbo.EmployeeMaster e
      LEFT JOIN dbo.enterprise comp ON comp.id = e.CompanyId
      WHERE e.IsActive = 1 AND LOWER(LTRIM(RTRIM(e.Email))) = LOWER(@Email)
        AND (@ViewAs IS NULL OR e.EmployeeId = @ViewAs)
    `);
    if (r.recordset.length === 0) return bad(res, "Your login isn't linked to an active employee record. Please contact HR.", 403);
    if (r.recordset.length > 1) return bad(res, "More than one employee record has your e-mail address. Please contact HR.", 403);
    req.employee = r.recordset[0];
    next();
  } catch (err) {
    console.error("[employee-portal] resolveEmployee:", err.message);
    res.status(500).json({ error: err.message });
  }
}
router.use(resolveEmployee);

const maskAccount = (n) => {
  const s = String(n || "").trim();
  return s.length > 4 ? `${"•".repeat(s.length - 4)}${s.slice(-4)}` : s;
};

// ── GET /me ──────────────────────────────────────────────────────────────────
router.get("/me", (req, res) => {
  const e = req.employee;
  res.json({
    EmployeeId: e.EmployeeId, EmployeeCode: e.EmployeeCode, EmployeeName: e.EmployeeName, Email: e.Email, Mobile: e.Mobile,
    Department: e.Department, Designation: e.Designation, BranchLocation: e.BranchLocation, EmploymentType: e.EmploymentType,
    JoiningDate: e.JoiningDate, CompanyName: e.CompanyName, Photo: e.PhotoBase64 || null,
    ...(() => { const p = require("../services/probation").status(e); return { OnProbation: p.onProbation, ProbationUntil: p.until, NoticeDays: p.noticeDays }; })(),
  });
});

// ── Payslips ─────────────────────────────────────────────────────────────────
// Only Locked runs: HR locks a month once it is final, so an employee never sees draft or reprocessed figures.
const RUN_ROWS = `
  FROM dbo.PayrollRunEmployee pre
  JOIN dbo.PayrollRun r ON r.PayrollRunId = pre.PayrollRunId
  WHERE pre.EmployeeId = @EmployeeId AND r.Status = N'Locked'
`;

// An extra (supplementary) payroll gives a second payslip for the same month; RunType tells them apart.
const runType = async () => ((await require("../services/payrollAdjustments").ready(getPool())) ? ", r.RunType" : "");

router.get("/payslips", async (req, res) => {
  try {
    const r = await getPool().request().input("EmployeeId", sql.Int, req.employee.EmployeeId).query(`
      SELECT r.PayrollRunId, r.PeriodMonth, r.PeriodYear, pre.GrossSalary, pre.TotalEmployeeDeduction, pre.NetSalary${await runType()}
      ${RUN_ROWS}
      ORDER BY r.PeriodYear DESC, r.PeriodMonth DESC, r.PayrollRunId DESC
    `);
    res.json(r.recordset);
  } catch (err) {
    console.error("[employee-portal] GET /payslips:", err.message);
    res.status(500).json({ error: err.message });
  }
});

async function loadPayslip(pool, employee, runId) {
  const pre = (await pool.request().input("EmployeeId", sql.Int, employee.EmployeeId).input("RunId", sql.Int, runId).query(`
    SELECT pre.PayrollRunEmployeeId, r.PayrollRunId, r.PeriodMonth, r.PeriodYear,
           ss.Name AS SalaryStructureName, pre.GrossSalary, pre.TotalEmployeeDeduction, pre.NetSalary${await runType()}
    FROM dbo.PayrollRunEmployee pre
    JOIN dbo.PayrollRun r ON r.PayrollRunId = pre.PayrollRunId
    LEFT JOIN dbo.SalaryStructure ss ON ss.SalaryStructureId = pre.SalaryStructureId
    WHERE pre.EmployeeId = @EmployeeId AND r.Status = N'Locked' AND r.PayrollRunId = @RunId
  `)).recordset[0];
  if (!pre) return null;
  const lines = (await pool.request().input("PREId", sql.Int, pre.PayrollRunEmployeeId).query(`
    SELECT HeadName, HeadCode, ComponentType, Amount
    FROM dbo.PayrollRunEmployeeLines WHERE PayrollRunEmployeeId = @PREId ORDER BY LineId
  `)).recordset;
  const attendance = await require("../services/payrollDeductions").payslipLines(pool, runId, employee.EmployeeId);
  return {
    Employee: {
      EmployeeCode: employee.EmployeeCode, EmployeeName: employee.EmployeeName, Designation: employee.Designation,
      Department: employee.Department, CompanyName: employee.CompanyName, JoiningDate: employee.JoiningDate,
      BankName: employee.BankName, BankAccountNumber: maskAccount(employee.BankAccountNumber),
    },
    PayrollRunId: pre.PayrollRunId, PeriodMonth: pre.PeriodMonth, PeriodYear: pre.PeriodYear,
    RunType: pre.RunType ?? "Regular",
    SalaryStructureName: pre.RunType === "Supplementary" ? "Supplementary payroll" : pre.SalaryStructureName,
    Earnings: lines.filter((l) => l.ComponentType === "Earning"),
    Deductions: [...lines.filter((l) => l.ComponentType === "Deduction"),
      ...attendance.map((d) => ({ HeadName: d.HeadName, HeadCode: `${d.Category}-${d.DeductionId}`, ComponentType: "Deduction", Amount: Number(d.Amount) }))],
    GrossSalary: pre.GrossSalary, TotalEmployeeDeduction: pre.TotalEmployeeDeduction, NetSalary: pre.NetSalary,
  };
}

router.get("/payslips/:runId", async (req, res) => {
  const runId = parseInt(req.params.runId, 10);
  if (!Number.isInteger(runId)) return bad(res, "Invalid payslip");
  try {
    const slip = await loadPayslip(getPool(), req.employee, runId);
    if (!slip) return bad(res, "No payslip found for that month.", 404);
    res.json(slip);
  } catch (err) {
    console.error("[employee-portal] GET /payslips/:runId:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /salary ──────────────────────────────────────────────────────────────
router.get("/salary", async (req, res) => {
  try {
    const pool = getPool();
    const e = req.employee;
    const history = (await pool.request().input("EmployeeId", sql.Int, e.EmployeeId).query(`
      SELECT TOP 12 r.PayrollRunId, r.PeriodMonth, r.PeriodYear, pre.GrossSalary, pre.TotalEmployeeDeduction, pre.NetSalary
      ${RUN_ROWS}
      ORDER BY r.PeriodYear DESC, r.PeriodMonth DESC, r.PayrollRunId
    `)).recordset;
    const structure = e.SalaryStructureCode
      ? (await pool.request().input("Code", sql.NVarChar(50), e.SalaryStructureCode).query(
          "SELECT TOP 1 Name FROM dbo.SalaryStructure WHERE Code = @Code ORDER BY IsActive DESC, Version DESC",
        )).recordset[0]
      : null;
    const latest = history.length ? await loadPayslip(pool, e, history[0].PayrollRunId) : null;
    res.json({
      CTCAmount: e.CTCAmount, CTCFrequency: e.CTCFrequency, SalaryStructureName: structure?.Name || null,
      Latest: latest, History: history,
    });
  } catch (err) {
    console.error("[employee-portal] GET /salary:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /login-history ───────────────────────────────────────────────────────
router.get("/login-history", async (req, res) => {
  try {
    let userId = req.user?.userId ?? req.user?.id;
    if (req.user?.viewAs) {
      // Viewing as an employee: show THEIR portal sign-ins, not the viewer's.
      const l = await getPool().request().input("E", sql.Int, req.employee.EmployeeId).query("SELECT UserId FROM dbo.EmployeePortalLogin WHERE EmployeeId = @E");
      userId = l.recordset[0]?.UserId ?? -1;
    }
    const r = await getPool().request().input("UserId", sql.Int, userId).query(`
      SELECT TOP 100 LoginHistoryId, LoginAt, Success, FailureReason, IpAddress, UserAgent, Portal
      FROM dbo.UserLoginHistory WHERE UserId = @UserId ORDER BY LoginAt DESC
    `);
    res.json(r.recordset);
  } catch (err) {
    console.error("[employee-portal] GET /login-history:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /holidays ────────────────────────────────────────────────────────────
router.get("/holidays", async (req, res) => {
  try {
    const year = parseInt(req.query.year, 10) || new Date().getFullYear();
    const r = await getPool().request().input("Year", sql.Int, year).query(`
      SELECT HolidayId, HolidayName, HolidayDate
      FROM dbo.HolidayMaster WHERE IsActive = 1 AND YEAR(HolidayDate) = @Year ORDER BY HolidayDate
    `);
    res.json(r.recordset);
  } catch (err) {
    console.error("[employee-portal] GET /holidays:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /attendance?month=YYYY-MM ────────────────────────────────────────────
// One row per day that has anything: HR's attendance entry wins; otherwise the employee's own clock in/out counts as
// Present; approved leave and holidays fill the rest. Times are UTC ISO strings (the page formats them in IST).
router.get("/attendance", async (req, res) => {
  const m = /^(\d{4})-(\d{2})$/.exec(String(req.query.month || ""));
  const now = new Date();
  const year = m ? Number(m[1]) : now.getFullYear();
  const month = m ? Number(m[2]) : now.getMonth() + 1;
  if (month < 1 || month > 12) return bad(res, "Invalid month");
  let from = `${year}-${String(month).padStart(2, "0")}-01`;
  let to = ymd(new Date(Date.UTC(year, month, 0)));
  // Any range instead of a month (week / year / custom): ?from=YYYY-MM-DD&to=YYYY-MM-DD, up to 366 days.
  const D = /^\d{4}-\d{2}-\d{2}$/;
  if (D.test(String(req.query.from || "")) && D.test(String(req.query.to || ""))) {
    const f = String(req.query.from), t = String(req.query.to);
    if (t < f) return bad(res, "To date can't be before From date.");
    if ((Date.parse(t) - Date.parse(f)) / 86400000 > 366) return bad(res, "Choose up to one year at a time.");
    from = f; to = t;
  }
  try {
    const pool = getPool();
    const q = (extra = (r) => r) => extra(pool.request().input("E", sql.Int, req.employee.EmployeeId).input("From", sql.Date, from).input("To", sql.Date, to));
    const [self, hr, leave, hol, brk] = await Promise.all([
      q().query(`SELECT AttendanceDate, InTime, OutTime FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND AttendanceDate BETWEEN @From AND @To`),
      q().query(`SELECT AttendanceDate, Status, CheckIn, CheckOut, Remarks, Source FROM dbo.AttendanceRecord WHERE EmployeeId = @E AND IsActive = 1 AND AttendanceDate BETWEEN @From AND @To`),
      q().query(`SELECT FromDate, ToDate, LeaveType FROM dbo.LeaveRecord WHERE EmployeeId = @E AND IsActive = 1 AND Status = N'Approved' AND ToDate >= @From AND FromDate <= @To`),
      q().query(`SELECT HolidayDate, HolidayName FROM dbo.HolidayMaster WHERE IsActive = 1 AND HolidayDate BETWEEN @From AND @To`),
      // Break time per day (finished breaks only): taken off work, counted as official work, and beyond the allowance.
      q().query(`
        SELECT a.AttendanceDate,
               SUM(CASE WHEN b.DeductFromWork = 1 THEN DATEDIFF(SECOND, b.BreakStart, b.BreakEnd) ELSE 0 END) AS BreakSec,
               SUM(CASE WHEN b.DeductFromWork = 0 THEN DATEDIFF(SECOND, b.BreakStart, b.BreakEnd) ELSE 0 END) AS OfficialSec,
               SUM(CASE WHEN b.AllowedMinutes IS NOT NULL AND DATEDIFF(SECOND, b.BreakStart, b.BreakEnd) > b.AllowedMinutes * 60
                        THEN DATEDIFF(SECOND, b.BreakStart, b.BreakEnd) - b.AllowedMinutes * 60 ELSE 0 END) AS ExtraSec
        FROM dbo.EmployeeAttendance a JOIN dbo.EmployeeAttendanceBreak b ON b.AttendanceId = a.AttendanceId
        WHERE a.EmployeeId = @E AND a.AttendanceDate BETWEEN @From AND @To AND b.BreakEnd IS NOT NULL
        GROUP BY a.AttendanceDate`),
    ]);

    const days = new Map();
    const put = (date, patch) => days.set(date, { Date: date, Status: null, CheckIn: null, CheckOut: null, Hours: null, Note: null, ...(days.get(date) || {}), ...patch });

    for (const h of hol.recordset) put(ymd(h.HolidayDate), { Status: "Holiday", Note: h.HolidayName });
    for (const l of leave.recordset) {
      for (let d = new Date(l.FromDate); d <= new Date(l.ToDate); d = new Date(d.getTime() + 86400000)) {
        const key = ymd(d);
        if (key >= from && key <= to) put(key, { Status: "On Leave", Note: `${l.LeaveType} leave` });
      }
    }
    for (const s of self.recordset) {
      const hours = s.OutTime ? Math.round(((new Date(s.OutTime) - new Date(s.InTime)) / 3600000) * 100) / 100 : null;
      const missing = !s.OutTime && ymd(s.AttendanceDate) < punchOut.istToday();
      put(ymd(s.AttendanceDate), { Status: missing ? "Incomplete" : "Present", CheckIn: new Date(s.InTime).toISOString(), CheckOut: s.OutTime ? new Date(s.OutTime).toISOString() : null, Hours: hours,
        Note: s.OutTime ? null : missing ? "Punch out missing — not counted. Send a punch-out request to HR." : "Not clocked out" });
    }
    for (const b of brk.recordset) {
      put(ymd(b.AttendanceDate), { BreakMinutes: Math.round(b.BreakSec / 60), OfficialMinutes: Math.round(b.OfficialSec / 60), ExtraMinutes: Math.round(b.ExtraSec / 60) });
    }
    // Break time as HR sees it: breaks plus time away from the office (outside, location off) — see employeeAttendance.
    for (const r of await attendanceSvc.listRecords(pool, { employeeId: req.employee.EmployeeId, from, to }).catch(() => [])) {
      if (r.breakSeconds) put(r.attendanceDate, { BreakMinutes: Math.round(r.breakSeconds / 60) });
      // Late In / early Out against the day's shift (migration 769).
      if (r.lateMinutes || r.earlyOutMinutes) put(r.attendanceDate, { LateMinutes: r.lateMinutes || 0, EarlyOutMinutes: r.earlyOutMinutes || 0 });
    }
    for (const a of hr.recordset) {
      const cur = days.get(ymd(a.AttendanceDate));
      if (cur?.Status === "Incomplete" && (a.Status === "Present" || a.Status === "Incomplete") && a.Source !== "Manual") continue;
      put(ymd(a.AttendanceDate), { Status: a.Status, CheckInText: a.CheckIn, CheckOutText: a.CheckOut, Note: a.Remarks || null });
    }

    // Week off set by HR for a date (migration 773): an 'Off' day with no punch shows as Week Off; both kinds are sent
    // so the calendars can follow them.
    const weekOffOverrides = {};
    if (await require("../services/weekOff").hasOverride(pool)) {
      const o = await q().query("SELECT CONVERT(char(10), OffDate, 23) AS D, Kind FROM dbo.EmployeeWeekOffOverride WHERE EmployeeId = @E AND OffDate BETWEEN @From AND @To");
      for (const x of o.recordset) {
        weekOffOverrides[x.D] = x.Kind;
        if (x.Kind === "Off" && !days.get(x.D)?.CheckIn) put(x.D, { Status: "Week Off", Note: "Week off set by HR" });
      }
    }
    // Every day so far with nothing on it: the employee's week off (fixed / chosen / set by HR), or Absent on a past
    // working day (from joining; today is not over yet).
    {
      const wk = await require("../services/weekOff").forEmployee(pool, req.employee.EmployeeId, from, to);
      const j = (await q().query("SELECT CONVERT(char(10), JoiningDate, 23) AS J FROM dbo.EmployeeMaster WHERE EmployeeId = @E")).recordset[0]?.J || null;
      const today = punchOut.istToday();
      for (let d = from; d <= to && d <= today; d = ymd(new Date(Date.parse(`${d}T00:00:00Z`) + 86400000))) {
        if (days.get(d)?.Status || (j && d < j)) continue;
        if (wk.isOff(d)) put(d, { Status: "Week Off" });
        else if (d < today) put(d, { Status: "Absent", Note: "No punch" });
      }
    }
    const rows = [...days.values()].sort((a, b) => (a.Date < b.Date ? -1 : 1));
    const count = (s) => rows.filter((r) => r.Status === s).length;
    res.json({
      Month: `${year}-${String(month).padStart(2, "0")}`,
      Summary: { Present: count("Present"), Absent: count("Absent"), Incomplete: count("Incomplete"), HalfDay: count("Half Day"), OnLeave: count("On Leave"), Holiday: count("Holiday"), WeekOff: count("Week Off"),
        BreakMinutes: rows.reduce((t, r) => t + (r.BreakMinutes || 0), 0), ExtraMinutes: rows.reduce((t, r) => t + (r.ExtraMinutes || 0), 0),
        LateDays: rows.filter((r) => r.LateMinutes > 0).length, LateMinutes: rows.reduce((t, r) => t + (r.LateMinutes || 0), 0),
        EarlyOutDays: rows.filter((r) => r.EarlyOutMinutes > 0).length },
      Days: rows,
      WeekOffOverrides: weekOffOverrides,
    });
  } catch (err) {
    console.error("[employee-portal] GET /attendance:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── One day's movement while on duty (own record only) ──
router.get("/attendance/day", async (req, res) => {
  const date = toDate(req.query.date);
  if (!date) return bad(res, "Invalid date");
  try {
    const pool = getPool();
    const r = await pool.request().input("E", sql.Int, req.employee.EmployeeId).input("D", sql.Date, date)
      .query("SELECT TOP 1 AttendanceId FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND AttendanceDate = @D");
    const id = r.recordset[0]?.AttendanceId;
    const movements = id ? (await movementSvc.list(pool, id).catch(() => [])).filter((m) => !m.autoDismissed) : [];
    res.json({ date, movements });
  } catch (err) {
    console.error("[employee-portal] GET /attendance/day:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Flexible week off: the employee picks ONE day per week (this week and next) ──
const weekOffSvc = require("../services/weekOff");
const addDaysS = (s, n) => ymd(new Date(new Date(`${s}T00:00:00Z`).getTime() + n * 86400000));
async function weekOffState(pool, employeeId) {
  const today = punchOut.istToday();
  const thisWeek = weekOffSvc.weekStart(today), nextWeek = addDaysS(thisWeek, 7);
  const wk = await weekOffSvc.forEmployee(pool, employeeId, thisWeek, addDaysS(nextWeek, 6));
  const end = addDaysS(nextWeek, 6);
  // Days that can't be the week off, with the reason shown to the employee.
  const blocked = {};
  const q = () => pool.request().input("E", sql.Int, employeeId).input("F", sql.Date, thisWeek).input("T", sql.Date, end);
  const [punch, hol, leave] = await Promise.all([
    q().query("SELECT AttendanceDate FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND AttendanceDate BETWEEN @F AND @T"),
    q().query("SELECT HolidayDate, HolidayName FROM dbo.HolidayMaster WHERE IsActive = 1 AND HolidayDate BETWEEN @F AND @T"),
    q().query("SELECT FromDate, ToDate, Status FROM dbo.LeaveRecord WHERE EmployeeId = @E AND IsActive = 1 AND Status IN (N'Approved', N'Pending') AND ToDate >= @F AND FromDate <= @T"),
  ]);
  for (let d = thisWeek; d <= end; d = addDaysS(d, 1)) if (d < today) blocked[d] = "Already passed";
  for (const l of leave.recordset) for (let d = ymd(l.FromDate); d <= ymd(l.ToDate); d = addDaysS(d, 1)) if (d >= thisWeek && d <= end && !blocked[d]) blocked[d] = l.Status === "Approved" ? "On leave" : "Leave applied";
  for (const h of hol.recordset) blocked[ymd(h.HolidayDate)] = `Holiday: ${h.HolidayName}`;
  for (const p of punch.recordset) blocked[ymd(p.AttendanceDate)] = "You punched in this day";
  const weeks = [thisWeek, nextWeek].map((start) => ({
    weekStart: start, weekEnd: addDaysS(start, 6), chosen: wk.choices.get(start) ?? null,
    days: Array.from({ length: 7 }, (_, i) => addDaysS(start, i)),
  }));
  // A chosen day that has passed is "used" only if it was really taken off. Worked on it (punched in) → the week off
  // was not used, so it can still move to a later free day this week.
  for (const w of weeks) w.locked = !!w.chosen && w.chosen < today && blocked[w.chosen] !== "You punched in this day";
  return { flexible: wk.flexible, defaultDays: wk.days, today, weeks, blocked };
}
router.get("/week-off", async (req, res) => {
  try {
    const pool = getPool();
    if (!(await weekOffSvc.hasFlexible(pool))) return res.json({ flexible: false, defaultDays: [], weeks: [] });
    res.json(await weekOffState(pool, req.employee.EmployeeId));
  } catch (err) {
    console.error("[employee-portal] GET /week-off:", err.message);
    res.status(500).json({ error: err.message });
  }
});
// Give up a week's week off (this week or next) that hasn't passed — e.g. working on the chosen day with no later day free.
router.delete("/week-off", async (req, res) => {
  const start = toDate(req.query?.weekStart);
  if (!start) return bad(res, "Choose the week.");
  try {
    const pool = getPool();
    if (!(await weekOffSvc.hasFlexible(pool))) return bad(res, "Flexible week off isn't available yet.");
    const st = await weekOffState(pool, req.employee.EmployeeId);
    if (!st.flexible) return bad(res, "Your week off is set by HR.", 403);
    const week = st.weeks.find((w) => w.weekStart === start);
    if (!week) return bad(res, "You can change this week or next week only.");
    if (!week.chosen) return res.json(st);
    if (week.locked) return bad(res, "This week's week off is already used and can't be changed.");
    await pool.request().input("E", sql.Int, req.employee.EmployeeId).input("W", sql.Date, week.weekStart)
      .query("DELETE FROM dbo.EmployeeWeekOffChoice WHERE EmployeeId = @E AND WeekStart = @W");
    res.json(await weekOffState(pool, req.employee.EmployeeId));
  } catch (err) {
    console.error("[employee-portal] DELETE /week-off:", err.message);
    res.status(500).json({ error: err.message });
  }
});
router.post("/week-off", async (req, res) => {
  const date = toDate(req.body?.date);
  if (!date) return bad(res, "Choose a day.");
  try {
    const pool = getPool();
    if (!(await weekOffSvc.hasFlexible(pool))) return bad(res, "Flexible week off isn't available yet.");
    const st = await weekOffState(pool, req.employee.EmployeeId);
    if (!st.flexible) return bad(res, "Your week off is set by HR.", 403);
    const week = st.weeks.find((w) => date >= w.weekStart && date <= w.weekEnd);
    if (!week) return bad(res, "You can choose a day in this week or next week only.");
    if (week.chosen === date) return res.json(st);
    if (st.blocked[date]) return bad(res, `You can't choose ${date}: ${st.blocked[date].toLowerCase()}.`);
    // A week off that has passed is used. One chosen for today can still be moved to a later day (the employee came to
    // work today — Punch In asks for this); "Already passed" blocks moving it to an earlier day.
    // A worked chosen day (punched in) was not used and can move to a later free day ("Already passed" blocks earlier).
    if (week.locked) return bad(res, "This week's week off is already used and can't be changed.");
    // HR already set this week's week off (or this day is set as a working day): one week off a week.
    if (await weekOffSvc.hasOverride(pool)) {
      const o = (await pool.request().input("E", sql.Int, req.employee.EmployeeId).input("F", sql.Date, week.weekStart).input("T", sql.Date, week.weekEnd)
        .query("SELECT CONVERT(char(10), OffDate, 23) AS D, Kind FROM dbo.EmployeeWeekOffOverride WHERE EmployeeId = @E AND OffDate BETWEEN @F AND @T")).recordset;
      const hrOff = o.find((x) => x.Kind === "Off");
      if (hrOff) return bad(res, `HR has set your week off on ${hrOff.D} this week — ask HR to change it.`, 409);
      if (o.some((x) => x.D === date && x.Kind === "Working")) return bad(res, `HR has set ${date} as a working day.`, 409);
    }
    await pool.request().input("E", sql.Int, req.employee.EmployeeId).input("W", sql.Date, week.weekStart).input("D", sql.Date, date).query(`
      MERGE dbo.EmployeeWeekOffChoice WITH (HOLDLOCK) AS t
      USING (SELECT @E AS EmployeeId, @W AS WeekStart) AS s ON t.EmployeeId = s.EmployeeId AND t.WeekStart = s.WeekStart
      WHEN MATCHED THEN UPDATE SET OffDate = @D, CreatedAt = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (EmployeeId, WeekStart, OffDate) VALUES (@E, @W, @D);`);
    res.json(await weekOffState(pool, req.employee.EmployeeId));
  } catch (err) {
    console.error("[employee-portal] POST /week-off:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Punch In / Out with a live photo and the device location ─────────────────
// The same clock the staff Attendance page uses (services/employeeAttendance.js -- times come from the database clock,
// one record a day), but a portal punch must carry { photo, latitude, longitude, accuracy }, which are stored with it.
function punchFail(res, err, where) {
  if (err instanceof attendanceSvc.AttendanceError) return res.status(err.status).json({ error: err.message });
  if (err instanceof faceSvc.VerifyError) return res.status(err.status).json({ error: err.message, stage: err.stage, code: err.code });
  console.error(`[employee-portal] ${where}:`, err.message);
  return res.status(500).json({ error: err.message });
}

// ── This phone's settings (migration 777): the app reports them; the app and portal show them ──
router.post("/device-status", async (req, res) => {
  try {
    if (req.user?.viewAs) return res.json(await require("../services/deviceStatus").mine(getPool(), req.employee.EmployeeId));
    await require("../services/deviceStatus").save(getPool(), req.employee.EmployeeId, req.body || {});
    res.json(await require("../services/deviceStatus").mine(getPool(), req.employee.EmployeeId));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.get("/device-status", async (req, res) => {
  try { res.json(await require("../services/deviceStatus").mine(getPool(), req.employee.EmployeeId)); } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Quick sign-in on this phone (migration 776): turn on / off ──
router.post("/device-login/enroll", async (req, res) => {
  try {
    if (req.user?.viewAs) return bad(res, "Not available in view-only mode.", 403);
    res.json(await require("../services/deviceLogin").enroll(getPool(), { userId: req.user?.userId ?? req.user?.id, employeeId: req.employee.EmployeeId,
      deviceName: req.body?.deviceName, platform: req.body?.platform }));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.post("/device-login/revoke", async (req, res) => {
  try { res.json({ revoked: await require("../services/deviceLogin").revoke(getPool(), { id: req.body?.id, userId: req.user?.userId ?? req.user?.id, all: !!req.body?.all }) }); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ── An error in the app (crash or unexpected error), for Admin → App Error Log (migration 775) ──
router.post("/client-error", async (req, res) => {
  try {
    await require("../services/clientErrors").report(getPool(), req.body || {}, { userId: req.user?.userId ?? req.user?.id, employeeId: req.employee.EmployeeId });
  } catch (e) { console.warn("[employee-portal] client-error:", e.message); }
  res.json({ ok: true });
});

// ── My team (reporting manager): today and approvals ──
const team = require("../services/managerTeam");
const teamFail = (res, e, where) => { if (!e.status) console.error(`[employee-portal] ${where}:`, e.message); res.status(e.status || 500).json({ error: e.message }); };
router.get("/team", async (req, res) => {
  try { res.json({ isManager: (await team.members(getPool(), req.employee.EmployeeId)).length > 0 }); } catch (e) { teamFail(res, e, "GET /team"); }
});
router.get("/team/today", async (req, res) => {
  try { res.json(await team.today(getPool(), req.employee.EmployeeId)); } catch (e) { teamFail(res, e, "GET /team/today"); }
});
router.get("/team/approvals", async (req, res) => {
  try { res.json(await team.approvals(getPool(), req.employee.EmployeeId)); } catch (e) { teamFail(res, e, "GET /team/approvals"); }
});
router.post("/team/approvals/:kind/:id", async (req, res) => {
  try {
    await team.decide(getPool(), req.employee.EmployeeId, { ...req.user, name: req.employee.EmployeeName }, req.params.kind, req.params.id, req.body || {});
    res.json(await team.approvals(getPool(), req.employee.EmployeeId));
  } catch (e) { teamFail(res, e, "POST /team/approvals"); }
});

// ── My documents, profile change, expense claims and resignation (migration 772) ──
const selfSvc = require("../services/employeeSelfService");
const ssFail = (res, e, where) => { if (!e.status) console.error(`[employee-portal] ${where}:`, e.message); res.status(e.status || 500).json({ error: e.message }); };
router.get("/documents", async (req, res) => {
  try {
    const letter = await require("./appointmentLetter").letterFor(getPool(), req.employee.EmployeeId).catch(() => null);
    res.json({ documents: letter ? [{ key: "appointment-letter", title: "Appointment Letter", number: letter.letterNo, date: letter.letterDate }] : [] });
  } catch (e) { ssFail(res, e, "GET /documents"); }
});
router.get("/documents/appointment-letter", async (req, res) => {
  try {
    const letter = await require("./appointmentLetter").letterFor(getPool(), req.employee.EmployeeId);
    if (!letter) return res.status(404).json({ error: "Your appointment letter hasn't been issued yet." });
    res.json(letter);
  } catch (e) { ssFail(res, e, "GET /documents/appointment-letter"); }
});
router.get("/profile-change", async (req, res) => {
  try { res.json(await selfSvc.myProfile(getPool(), req.employee.EmployeeId)); } catch (e) { ssFail(res, e, "GET /profile-change"); }
});
router.post("/profile-change", async (req, res) => {
  try { res.json(await selfSvc.createProfile(getPool(), req.employee, req.body || {})); } catch (e) { ssFail(res, e, "POST /profile-change"); }
});
router.get("/expense-claims", async (req, res) => {
  try { res.json(await selfSvc.myClaims(getPool(), req.employee.EmployeeId)); } catch (e) { ssFail(res, e, "GET /expense-claims"); }
});
router.post("/expense-claims", async (req, res) => {
  try { res.json(await selfSvc.createClaim(getPool(), req.employee, req.body || {})); } catch (e) { ssFail(res, e, "POST /expense-claims"); }
});
router.post("/expense-claims/:id/withdraw", async (req, res) => {
  try { res.json(await selfSvc.withdrawClaim(getPool(), req.employee, req.params.id)); } catch (e) { ssFail(res, e, "withdraw claim"); }
});
router.get("/resignation", async (req, res) => {
  try { res.json(await selfSvc.myResignation(getPool(), req.employee.EmployeeId)); } catch (e) { ssFail(res, e, "GET /resignation"); }
});
router.post("/resignation", async (req, res) => {
  try { res.json(await selfSvc.submitResignation(getPool(), req.employee, req.body || {})); } catch (e) { ssFail(res, e, "POST /resignation"); }
});
router.post("/resignation/withdraw", async (req, res) => {
  try { res.json(await selfSvc.withdrawResignation(getPool(), req.employee)); } catch (e) { ssFail(res, e, "withdraw resignation"); }
});

// ── Attendance correction (forgot to punch / wrong time) and comp-off requests (migration 771) ──
const attReq = require("../services/attendanceRequests");
router.get("/attendance/corrections", async (req, res) => {
  try { res.json(await attReq.myCorrections(getPool(), req.employee.EmployeeId)); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.post("/attendance/corrections", async (req, res) => {
  try { res.json(await attReq.createCorrection(getPool(), req.employee, req.body || {}, req.user?.email)); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.get("/attendance/comp-off", async (req, res) => {
  try { res.json(await attReq.myCompOff(getPool(), req.employee.EmployeeId)); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.post("/attendance/comp-off", async (req, res) => {
  try { res.json(await attReq.createCompOff(getPool(), req.employee, req.body || {})); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ── Missed punch-out: the employee's Incomplete days and their requests to HR ──
router.get("/attendance/punch-out-requests", async (req, res) => {
  try { res.json(await punchOut.mine(getPool(), req.employee.EmployeeId)); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.post("/attendance/punch-out-request", async (req, res) => {
  try { res.json(await punchOut.create(getPool(), req.employee, req.body || {}, req.user?.email)); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.get("/attendance/today", async (req, res) => {
  try { res.json(await attendanceSvc.getMyState(getPool(), req.user)); } catch (e) { punchFail(res, e, "GET /attendance/today"); }
});
// Each punch first asks for a single-use challenge, then sends it with the photo + location; the server checks the
// geofence and the face (1:1 against this employee's registered template) before the existing punch runs.
router.post("/attendance/challenge", async (req, res) => {
  try { res.json(await faceSvc.createChallenge(getPool(), req.employee.EmployeeId, String(req.body?.kind || ""))); } catch (e) { punchFail(res, e, "POST /attendance/challenge"); }
});
// Face self-registration: the employee sends 3 front-camera photos with consent; it waits for HR approval.
router.get("/face", async (req, res) => {
  try { res.json(await faceSvc.selfStatus(getPool(), req.employee.EmployeeId)); } catch (e) { punchFail(res, e, "GET /face"); }
});
router.post("/face/enroll", async (req, res) => {
  try {
    const out = await faceSvc.enroll(getPool(), req.employee.EmployeeId, req.body || {}, req.user?.userId || null, req.ip, "Self");
    bumpCacheVersion("employee-master").catch(() => {});
    res.json(out);
  } catch (e) { punchFail(res, e, "POST /face/enroll"); }
});
const attempts = require("../services/punchAttempts");
// A punch refused by an attendance rule (already in, week off, missing photo) is kept in the attempt log too.
async function punchRefused(req, res, err, kind) {
  if (err instanceof attendanceSvc.AttendanceError) {
    const p = attempts.point(req.body);
    await attempts.write(getPool(), { employeeId: req.employee.EmployeeId, purpose: kind, result: "Fail", stage: "rule", code: "RULE", reason: err.message, ip: req.ip, lat: p.lat, lng: p.lng, accuracyM: p.acc, meta: attempts.meta(req.body) })
      .catch((e) => console.error("[employee-portal] punch log:", e.message));
  }
  return punchFail(res, err, `POST /attendance/${kind}`);
}
// The app's readings: the offices to compare them with, and a check before the camera opens when none was inside.
router.get("/attendance/punch-offices", async (req, res) => {
  try { res.json(await require("../services/face/geofence").punchOffices(getPool(), req.employee.EmployeeId, req.query.kind === "out" ? "out" : "in")); } catch (e) { punchFail(res, e, "GET /attendance/punch-offices"); }
});
router.post("/attendance/location-check", async (req, res) => {
  try { res.json(await attempts.check(getPool(), req.employee.EmployeeId, req.body || {}, req.ip)); } catch (e) {
    if (e instanceof attempts.AttemptError) return res.status(e.status).json({ error: e.message });
    punchFail(res, e, "POST /attendance/location-check");
  }
});
const verifier = (req, kind) => (employee, ev) => faceSvc.verifyPunch(getPool(), employee, kind, req.body?.nonce, ev, req.ip);
router.post("/attendance/in", async (req, res) => {
  try { res.json(await attendanceSvc.clockIn(getPool(), req.user, { evidence: req.body, requireEvidence: true, verify: verifier(req, "in") })); } catch (e) { await punchRefused(req, res, e, "in"); }
});
// Not punched out on an earlier day: the server punched it out at 11:59 PM; the employee says why before the next Punch In.
router.post("/attendance/missed-out-reason", async (req, res) => {
  try {
    await autoOut.giveReason(getPool(), req.employee.EmployeeId, req.body?.attendanceId, req.body?.reason, req.user?.email);
    res.json(await attendanceSvc.getMyState(getPool(), req.user));
  } catch (e) {
    if (e instanceof autoOut.AutoOutError) return res.status(e.status).json({ error: e.message });
    punchFail(res, e, "POST /attendance/missed-out-reason");
  }
});
router.get("/attendance/break-types", async (req, res) => {
  try { res.json(await attendanceSvc.getBreakTypes(getPool())); } catch (e) { punchFail(res, e, "GET /attendance/break-types"); }
});
router.post("/attendance/break-start", async (req, res) => {
  try { res.json(await attendanceSvc.breakStart(getPool(), req.user, { type: req.body?.type, note: req.body?.note })); } catch (e) { punchFail(res, e, "POST /attendance/break-start"); }
});
router.post("/attendance/break-stop", async (req, res) => {
  try { res.json(await attendanceSvc.breakStop(getPool(), req.user)); } catch (e) { punchFail(res, e, "POST /attendance/break-stop"); }
});
router.post("/attendance/out", async (req, res) => {
  try {
    const out = await attendanceSvc.clockOut(getPool(), req.user, { evidence: req.body, requireEvidence: true, verify: verifier(req, "out") });
    await movementSvc.closeAll(getPool(), req.employee.EmployeeId).catch((e) => console.error("[employee-portal] movement close:", e.message));
    res.json(out);
  } catch (e) { await punchRefused(req, res, e, "out"); }
});

// ── On-duty movement: the app sends its location after each 100 m move while punched in ──
function moveFail(res, err, where) {
  if (err instanceof movementSvc.MovementError) return res.status(err.status).json({ error: err.message });
  return punchFail(res, err, where);
}
router.post("/attendance/location", async (req, res) => {
  try { res.json(await movementSvc.recordPoints(getPool(), req.employee.EmployeeId, req.body?.points ?? req.body, req.body?.platform)); } catch (e) { moveFail(res, e, "POST /attendance/location"); }
});
router.post("/attendance/location-status", async (req, res) => {
  try { res.json(await movementSvc.locationStatus(getPool(), req.employee.EmployeeId, { enabled: req.body?.enabled !== false, at: req.body?.at })); } catch (e) { moveFail(res, e, "POST /attendance/location-status"); }
});
// The app reports its tracking service starting, stopping or failing (permission refused, service not allowed). The
// reply is all; the request itself is the record — it lands in the Activity Browser (middleware/activityAudit.js).
const TRACKING_EVENTS = new Set(["started", "stopped", "permission_denied", "start_failed", "closed_by_server"]);
router.post("/attendance/tracking-event", (req, res) => {
  const event = String(req.body?.event || "");
  if (!TRACKING_EVENTS.has(event)) return bad(res, "Unknown tracking event.");
  movementSvc.trackingEvent(getPool(), req.employee.EmployeeId, event).catch((e) => console.error("[movement] tracking event:", e.message));
  res.json({ ok: true });
});
router.post("/attendance/movement/:id/skip", async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try { res.json({ pending: await movementSvc.skip(getPool(), req.employee.EmployeeId, id) }); } catch (e) { moveFail(res, e, "POST /attendance/movement/:id/skip"); }
});
router.get("/attendance/visits", async (req, res) => {
  try { res.json({ visits: await movementSvc.myVisits(getPool(), req.employee.EmployeeId, req.query.month) }); } catch (e) { moveFail(res, e, "GET /attendance/visits"); }
});
router.get("/attendance/movement/reasons", async (req, res) => {
  try { res.json({ reasons: await movementSvc.reasonList(getPool()) }); } catch (e) { moveFail(res, e, "GET /attendance/movement/reasons"); }
});
router.get("/attendance/movement/pending", async (req, res) => {
  try { res.json({ pending: await movementSvc.pending(getPool(), req.employee.EmployeeId) }); } catch (e) { moveFail(res, e, "GET /attendance/movement/pending"); }
});
router.post("/attendance/movement/:id/reason", async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try { res.json({ pending: await movementSvc.giveReason(getPool(), req.employee.EmployeeId, id, req.body?.reason, req.body?.siteId) }); } catch (e) { moveFail(res, e, "POST /attendance/movement/:id/reason"); }
});
// Sites (active projects) for "which site?" on a site visit.
router.get("/attendance/sites", async (_req, res) => {
  try { res.json(await movementSvc.sites(getPool())); } catch (e) { moveFail(res, e, "GET /attendance/sites"); }
});

// ── Leave ────────────────────────────────────────────────────────────────────
// Balances follow the leave rules (services/leaveLedger.js): pro-rated entitlement, approved-only deduction, half days,
// sandwich days, and days beyond the balance counted as unpaid.
async function balancesFor(pool, employeeId, year) {
  const l = await leaveLedger.ledger(pool, employeeId, year);
  return l ? l.balances : [];
}

router.get("/leave/balances", async (req, res) => {
  try {
    const year = parseInt(req.query.year, 10) || new Date().getFullYear();
    res.json({ Year: year, Balances: await balancesFor(getPool(), req.employee.EmployeeId, year) });
  } catch (err) {
    console.error("[employee-portal] GET /leave/balances:", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get("/leave", async (req, res) => {
  try {
    const r = await getPool().request().input("E", sql.Int, req.employee.EmployeeId).query(`
      SELECT LeaveId, LeaveType, FromDate, ToDate, TotalDays, Reason, Status, HrRemarks, CreatedAt${(await leaveLedger.hasRules(getPool())) ? ", IsHalfDay" : ""}
      FROM dbo.LeaveRecord WHERE EmployeeId = @E AND IsActive = 1 ORDER BY FromDate DESC, LeaveId DESC
    `);
    res.json(r.recordset);
  } catch (err) {
    console.error("[employee-portal] GET /leave:", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post("/leave", async (req, res) => {
  const { LeaveType, Reason } = req.body || {};
  const halfDay = req.body?.IsHalfDay === true;
  const FromDate = toDate(req.body?.FromDate);
  const ToDate = halfDay ? FromDate : toDate(req.body?.ToDate);
  if (!LEAVE_TYPES.includes(LeaveType)) return bad(res, `Leave type must be one of: ${LEAVE_TYPES.join(", ")}`);
  if (!FromDate || !ToDate) return bad(res, "From date and to date are required");
  if (ToDate < FromDate) return bad(res, "To date cannot be before from date");
  if (FromDate.slice(0, 4) !== ToDate.slice(0, 4)) return bad(res, "A leave application cannot span two calendar years. Apply for each year separately.");
  const reason = String(Reason || "").trim();
  if (!reason) return bad(res, "Please give a reason for the leave");
  if (reason.length > 500) return bad(res, "Reason must be 500 characters or less");
  const today = ymd(new Date());
  if (FromDate < ymd(new Date(Date.now() - 30 * 86400000))) return bad(res, "Leave cannot be applied for dates more than 30 days in the past. Please contact HR.");
  if (ToDate > ymd(new Date(Date.now() + 366 * 86400000))) return bad(res, "Leave cannot be applied more than a year ahead");

  try {
    const pool = getPool();
    const e = req.employee;
    if (halfDay && !(await leaveLedger.hasRules(pool))) return bad(res, "Half-day leave is not set up on this server yet.");
    const days = await leaveLedger.workingDays(pool, e.EmployeeId, FromDate, ToDate, halfDay);
    if (!days) return bad(res, "These dates are all holidays or week offs — no leave is needed.");

    const overlap = await pool.request().input("E", sql.Int, e.EmployeeId).input("From", sql.Date, FromDate).input("To", sql.Date, ToDate).query(`
      SELECT TOP 1 LeaveId FROM dbo.LeaveRecord
      WHERE EmployeeId = @E AND IsActive = 1 AND Status IN (N'Pending', N'Approved') AND FromDate <= @To AND ToDate >= @From
    `);
    if (overlap.recordset.length) return bad(res, "You already have a pending or approved leave that overlaps these dates.", 409);

    // Applying beyond the balance is allowed: once approved, the extra days are unpaid (salary cut). Tell the employee.
    let note = null;
    if (LIMITED_TYPES.includes(LeaveType)) {
      const b = (await balancesFor(pool, e.EmployeeId, Number(FromDate.slice(0, 4)))).find((x) => x.LeaveType === LeaveType);
      // Comp Off only from the comp-off earned (working a week off / holiday) — never unpaid.
      if (LeaveType === "Comp Off" && (!b || days > b.Balance))
        return bad(res, `You have ${Math.max(b?.Balance ?? 0, 0)} Comp Off day(s). Comp off is earned by working on a week off or holiday (Attendance → Comp-off).`, 409);
      if (b && days > b.Balance) note = `You have ${Math.max(b.Balance, 0)} ${LeaveType} day(s) left; if approved, ${days - Math.max(b.Balance, 0)} day(s) will be unpaid.`;
    }
    // On probation: paid leave isn't available yet — Casual / Sick / Earned on a probation day is unpaid.
    if (["Casual", "Sick", "Earned"].includes(LeaveType)) {
      const pr = require("../services/probation").status((await pool.request().input("E", sql.Int, e.EmployeeId)
        .query("SELECT JoiningDate, ConfirmationDate FROM dbo.EmployeeMaster WHERE EmployeeId = @E")).recordset[0]);
      if (pr.until && FromDate <= pr.until && !require("../services/probation").PAID_LEAVE_ON_PROBATION()) note = `You are on probation till ${pr.until} — paid leave isn't available yet, so leave on those days will be unpaid.`;
    }

    const userId = req.user?.userId ?? req.user?.id ?? null;
    const ins = await pool.request()
      .input("E", sql.Int, e.EmployeeId).input("Type", sql.NVarChar(20), LeaveType)
      .input("From", sql.Date, FromDate).input("To", sql.Date, ToDate).input("Days", sql.Decimal(6, 1), days)
      .input("Reason", sql.NVarChar(500), reason).input("By", sql.Int, userId).input("Half", sql.Bit, halfDay ? 1 : 0)
      .query(`
        INSERT INTO dbo.LeaveRecord (EmployeeId, LeaveType, FromDate, ToDate, TotalDays, Reason, Status, IsActive, CreatedBy, CreatedAt${(await leaveLedger.hasRules(pool)) ? ", IsHalfDay" : ""})
        OUTPUT INSERTED.LeaveId
        VALUES (@E, @Type, @From, @To, @Days, @Reason, N'Pending', 1, @By, SYSUTCDATETIME()${(await leaveLedger.hasRules(pool)) ? ", @Half" : ""})
      `);
    await bumpCacheVersion("leave-record");
    require("../services/employeeNotify").notifyManager(pool, e.EmployeeId, "leave_request", "Leave request",
      `${e.EmployeeName}: ${LeaveType} leave ${FromDate}${ToDate !== FromDate ? ` – ${ToDate}` : ""} (${days} day${days === 1 ? "" : "s"})`, ins.recordset[0].LeaveId, "leave").catch(() => {});
    res.status(201).json({ message: note ? `Leave application submitted. ${note}` : "Leave application submitted", LeaveId: ins.recordset[0].LeaveId, TotalDays: days, AppliedOn: today, Note: note });
  } catch (err) {
    console.error("[employee-portal] POST /leave:", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.delete("/leave/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return bad(res, "Invalid leave");
  try {
    const r = await getPool().request().input("Id", sql.Int, id).input("E", sql.Int, req.employee.EmployeeId).query(`
      DELETE FROM dbo.LeaveRecord WHERE LeaveId = @Id AND EmployeeId = @E AND Status = N'Pending'
    `);
    if (!r.rowsAffected[0]) return bad(res, "Only your own pending applications can be withdrawn.", 404);
    await bumpCacheVersion("leave-record");
    res.json({ message: "Application withdrawn" });
  } catch (err) {
    console.error("[employee-portal] DELETE /leave/:id:", err.message);
    res.status(500).json({ error: err.message });
  }
});


// ── Notices (Notice Board): for All, or for this employee's department; live between PublishFrom and ExpiresOn ──
const noticesReady = async (pool) => !!(await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeNotice', 'U') AS t")).recordset[0].t;
router.get("/notices", async (req, res) => {
  try {
    const pool = getPool();
    if (!(await noticesReady(pool))) return res.json([]);
    const r = await pool.request().input("E", sql.Int, req.employee.EmployeeId).input("Dept", sql.NVarChar(150), String(req.employee.Department || "").trim()).query(`
      DECLARE @today DATE = CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE);
      SELECT n.NoticeId, n.Title, n.Body, n.Priority, n.IsPinned, CONVERT(char(10), n.PublishFrom, 23) AS PublishFrom, CONVERT(char(10), n.ExpiresOn, 23) AS ExpiresOn,
             (SELECT name FROM dbo.users WHERE id = n.CreatedBy) AS PostedBy,
             CASE WHEN n.Audience = N'All' THEN N'All employees' ELSE (SELECT STRING_AGG(d.DepartmentName, ', ') FROM dbo.EmployeeNoticeDepartment nd JOIN dbo.DepartmentMaster d ON d.Id = nd.DepartmentId WHERE nd.NoticeId = n.NoticeId) END AS ForWhom,
             CAST(CASE WHEN EXISTS (SELECT 1 FROM dbo.EmployeeNoticeRead x WHERE x.NoticeId = n.NoticeId AND x.EmployeeId = @E) THEN 1 ELSE 0 END AS bit) AS IsRead
      FROM dbo.EmployeeNotice n
      WHERE n.IsActive = 1 AND n.PublishFrom <= @today AND (n.ExpiresOn IS NULL OR n.ExpiresOn >= @today)
        AND (n.Audience = N'All' OR EXISTS (SELECT 1 FROM dbo.EmployeeNoticeDepartment nd JOIN dbo.DepartmentMaster d ON d.Id = nd.DepartmentId
                                            WHERE nd.NoticeId = n.NoticeId AND LOWER(LTRIM(RTRIM(d.DepartmentName))) = LOWER(@Dept)))
      ORDER BY n.IsPinned DESC, CASE n.Priority WHEN N'Important' THEN 0 ELSE 1 END, n.PublishFrom DESC, n.NoticeId DESC`);
    res.json(r.recordset);
  } catch (err) {
    console.error("[employee-portal] GET /notices:", err.message);
    res.status(500).json({ error: "Couldn't load notices" });
  }
});
router.post("/notices/:id/read", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return bad(res, "Invalid notice");
  try {
    await getPool().request().input("N", sql.Int, id).input("E", sql.Int, req.employee.EmployeeId).query(`
      IF EXISTS (SELECT 1 FROM dbo.EmployeeNotice WHERE NoticeId = @N AND IsActive = 1)
        AND NOT EXISTS (SELECT 1 FROM dbo.EmployeeNoticeRead WHERE NoticeId = @N AND EmployeeId = @E)
        INSERT INTO dbo.EmployeeNoticeRead (NoticeId, EmployeeId) VALUES (@N, @E)`);
    res.json({ ok: true });
  } catch (err) {
    console.error("[employee-portal] POST /notices/:id/read:", err.message);
    res.status(500).json({ error: "Couldn't mark as read" });
  }
});

module.exports = router;
