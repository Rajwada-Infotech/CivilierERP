"use strict";
/**
 * HR tools on Attendance Records:
 *
 *  Manual week off (migration 773) — for one or many employees and one or many dates, HR marks the date a Week off,
 *  or a Working day (cancelling the normal week off). It wins over the fixed / flexible week off for that date
 *  (services/weekOff.js), so the calendar, absent counts, payroll and leave all follow it. A date that already has
 *  a punch can't be made a week off. "Remove" goes back to the normal week off.
 *
 *  Bulk attendance — for many employees over a date range, add the same In / Out time (IST) on every working day.
 *  Preview first: week offs, holidays, approved leave, days already recorded, days before joining and future days are
 *  skipped and listed. Apply adds each day as an HR entry (hrCreateRecord, audited "HR_ADD" with the reason).
 */
const { sql } = require("../db");
const weekOff = require("./weekOff");

class BulkError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const IST_MIN = 330;
const istToday = () => new Date(Date.now() + IST_MIN * 60_000).toISOString().slice(0, 10);
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_EMPLOYEES = 300, MAX_DAYS = 62;

function employeeIds(list) {
  const ids = [...new Set((Array.isArray(list) ? list : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) throw new BulkError("Choose at least one employee.");
  if (ids.length > MAX_EMPLOYEES) throw new BulkError(`Up to ${MAX_EMPLOYEES} employees at a time.`);
  return ids;
}
function dateRange(from, to) {
  if (!DATE.test(String(from || "")) || !DATE.test(String(to || ""))) throw new BulkError("Pick the From and To dates.");
  if (to < from) throw new BulkError("To date can't be before From date.");
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) { out.push(d); if (out.length > MAX_DAYS) throw new BulkError(`Up to ${MAX_DAYS} days at a time.`); }
  return out;
}
// Lists go to SQL as JSON parameters (OPENJSON), never as text in the query.
const IDS = "(SELECT CAST([value] AS INT) FROM OPENJSON(@Ids))";
const DAYS = "(SELECT CAST([value] AS DATE) FROM OPENJSON(@Days))";
async function employeesOf(pool, ids) {
  return (await pool.request().input("Ids", sql.NVarChar(sql.MAX), JSON.stringify(ids))
    .query(`SELECT EmployeeId, EmployeeCode, EmployeeName, JoiningDate FROM dbo.EmployeeMaster WHERE EmployeeId IN ${IDS}`)).recordset;
}

// ─── Manual week off ─────────────────────────────────────────────────────────

/** Overrides in a range (HR list). */
async function listWeekOff(pool, { from, to }) {
  if (!(await weekOff.hasOverride(pool))) return { enabled: false, rows: [] };
  const f = DATE.test(String(from || "")) ? from : addDays(istToday(), -30);
  const t = DATE.test(String(to || "")) ? to : addDays(istToday(), 60);
  const r = await pool.request().input("F", sql.Date, f).input("T", sql.Date, t).query(`
    SELECT o.EmployeeId, e.EmployeeCode, e.EmployeeName, CONVERT(char(10), o.OffDate, 23) AS OffDate, o.Kind, o.Reason, o.SetBy, o.SetAt
    FROM dbo.EmployeeWeekOffOverride o JOIN dbo.EmployeeMaster e ON e.EmployeeId = o.EmployeeId
    WHERE o.OffDate BETWEEN @F AND @T
    ORDER BY o.OffDate DESC, e.EmployeeName`);
  return {
    enabled: true,
    rows: r.recordset.map((x) => ({ employeeId: x.EmployeeId, employeeCode: x.EmployeeCode, employeeName: x.EmployeeName, date: x.OffDate,
      kind: x.Kind, reason: x.Reason, setBy: x.SetBy, setAt: new Date(x.SetAt).toISOString() })),
  };
}

/**
 * Set 'Off' / 'Working' on the dates for the employees. `dates` = explicit list, or from/to with weekdays (0 = Sun).
 * Returns what was set and what was skipped (punched day for 'Off').
 */
async function setWeekOff(pool, user, { employeeIds: list, dates, from, to, weekdays, kind, reason }) {
  if (!(await weekOff.hasOverride(pool))) throw new BulkError("Manual week off isn't set up on the server yet (migration 773).", 503);
  if (!["Off", "Working", "CompOff"].includes(kind)) throw new BulkError("Choose Week off, Working day or Comp Off.");
  const why = String(reason || "").trim();
  if (why.length < 3) throw new BulkError("Write the reason.");
  const ids = employeeIds(list);
  let days = Array.isArray(dates) && dates.length ? [...new Set(dates.map(String))] : dateRange(from, to);
  if (days.some((d) => !DATE.test(d))) throw new BulkError("A date is not valid.");
  const wd = Array.isArray(weekdays) ? weekdays.map(Number).filter((n) => n >= 0 && n <= 6) : [];
  if (wd.length) days = days.filter((d) => wd.includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
  if (!days.length) throw new BulkError("No dates match.");
  if (days.length > MAX_DAYS) throw new BulkError(`Up to ${MAX_DAYS} dates at a time.`);
  const punched = new Set((await pool.request().input("Ids", sql.NVarChar(sql.MAX), JSON.stringify(ids)).input("Days", sql.NVarChar(sql.MAX), JSON.stringify(days)).query(`
    SELECT EmployeeId, CONVERT(char(10), AttendanceDate, 23) AS D FROM dbo.EmployeeAttendance
    WHERE EmployeeId IN ${IDS} AND AttendanceDate IN ${DAYS}`)).recordset.map((x) => `${x.EmployeeId}:${x.D}`));
  const by = user?.email || user?.name || null;
  const done = [], skipped = [];
  for (const e of ids) for (const d of days) {
    if (kind !== "Working" && punched.has(`${e}:${d}`)) { skipped.push({ employeeId: e, date: d, why: "Punched that day" }); continue; }
    if (kind === "CompOff") {
      // An extra day off is Comp Off leave (uses the comp-off balance), not a second week off.
      const why2 = await giveCompOff(pool, e, d, why, by);
      if (why2) skipped.push({ employeeId: e, date: d, why: why2 }); else done.push({ employeeId: e, date: d });
      continue;
    }
    if (kind === "Off") {
      // One week has only the employee's own number of week offs (flexible: 1; fixed: their weekdays, e.g. Sat + Sun).
      const ws = weekOff.weekStart(d), we = addDays(ws, 6);
      const wk = await weekOff.forEmployee(pool, e, ws, we);
      const allowed = wk.flexible ? 1 : Math.max(1, wk.days.length);
      const offs = [];
      for (let x = ws; x <= we; x = addDays(x, 1)) if (x !== d && wk.isOff(x)) offs.push(x);
      if (offs.length >= allowed) {
        skipped.push({ employeeId: e, date: d, why: `Week off already on ${offs.join(", ")} this week — mark that day Working first, or give Comp Off` });
        continue;
      }
    }
    await pool.request().input("E", sql.Int, e).input("D", sql.Date, d).input("K", sql.NVarChar(10), kind).input("R", sql.NVarChar(300), why.slice(0, 300))
      .input("B", sql.NVarChar(150), by).query(`
        MERGE dbo.EmployeeWeekOffOverride WITH (HOLDLOCK) AS t USING (SELECT @E AS EmployeeId, @D AS OffDate) s
          ON t.EmployeeId = s.EmployeeId AND t.OffDate = s.OffDate
        WHEN MATCHED THEN UPDATE SET Kind = @K, Reason = @R, SetBy = @B, SetAt = SYSUTCDATETIME()
        WHEN NOT MATCHED THEN INSERT (EmployeeId, OffDate, Kind, Reason, SetBy) VALUES (@E, @D, @K, @R, @B);`);
    done.push({ employeeId: e, date: d });
  }
  const emps = new Map((await employeesOf(pool, ids)).map((x) => [x.EmployeeId, x.EmployeeName]));
  return { set: done.length, skipped: skipped.map((s) => ({ ...s, employeeName: emps.get(s.employeeId) ?? null })) };
}

/** Approved Comp Off leave for one day (HR). Returns why it can't be given, or null. */
async function giveCompOff(pool, employeeId, date, reason, by) {
  const clash = (await pool.request().input("E", sql.Int, employeeId).input("D", sql.Date, date).query(`
    SELECT TOP 1 LeaveType, Status FROM dbo.LeaveRecord WHERE EmployeeId = @E AND IsActive = 1 AND Status IN (N'Pending', N'Approved')
      AND FromDate <= @D AND ToDate >= @D`)).recordset[0];
  if (clash) return `${clash.LeaveType} leave already ${String(clash.Status).toLowerCase()} that day`;
  if ((await weekOff.forEmployee(pool, employeeId, date, date)).isOff(date)) return "Already a week off — no comp off needed";
  // Comp off only from the employee's earned comp-off balance (never unpaid).
  const book = await require("./leaveLedger").ledger(pool, employeeId, Number(date.slice(0, 4)));
  const bal = book?.balances?.find((b) => b.LeaveType === "Comp Off")?.Balance ?? 0;
  if (bal < 1) return `No comp-off balance (${bal} day) — comp off is earned by working on a week off or holiday`;
  await pool.request().input("E", sql.Int, employeeId).input("D", sql.Date, date).input("R", sql.NVarChar(500), reason.slice(0, 500))
    .input("H", sql.NVarChar(500), `Comp off given by HR${by ? ` (${by})` : ""}`).query(`
      INSERT INTO dbo.LeaveRecord (EmployeeId, LeaveType, FromDate, ToDate, TotalDays, Reason, Status, HrRemarks, IsActive, CreatedAt)
      VALUES (@E, N'Comp Off', @D, @D, 1, @R, N'Approved', @H, 1, SYSUTCDATETIME())`);
  return null;
}

async function removeWeekOff(pool, employeeId, date) {
  if (!DATE.test(String(date || ""))) throw new BulkError("Invalid date.");
  const r = await pool.request().input("E", sql.Int, Number(employeeId)).input("D", sql.Date, date)
    .query("DELETE FROM dbo.EmployeeWeekOffOverride WHERE EmployeeId = @E AND OffDate = @D");
  if (!r.rowsAffected[0]) throw new BulkError("Not found.", 404);
  return { ok: true };
}

// ─── Bulk attendance ─────────────────────────────────────────────────────────

/** Which days would be added for each employee, and which are skipped and why. */
async function bulkPlan(pool, { employeeIds: list, from, to, inTime, outTime }) {
  const ids = employeeIds(list);
  const days = dateRange(from, to);
  if (!HHMM.test(String(inTime || "")) || !HHMM.test(String(outTime || ""))) throw new BulkError("Enter In and Out as HH:mm.");
  if (outTime <= inTime) throw new BulkError("Out time must be after In time.");
  const today = istToday();
  const emps = await employeesOf(pool, ids);
  const punched = new Set((await pool.request().input("Ids", sql.NVarChar(sql.MAX), JSON.stringify(ids)).input("F", sql.Date, from).input("T", sql.Date, to).query(`
    SELECT EmployeeId, CONVERT(char(10), AttendanceDate, 23) AS D FROM dbo.EmployeeAttendance
    WHERE EmployeeId IN ${IDS} AND AttendanceDate BETWEEN @F AND @T`)).recordset.map((x) => `${x.EmployeeId}:${x.D}`));
  const holidays = new Map((await pool.request().input("F", sql.Date, from).input("T", sql.Date, to)
    .query("SELECT CONVERT(char(10), HolidayDate, 23) AS D, HolidayName FROM dbo.HolidayMaster WHERE IsActive = 1 AND HolidayDate BETWEEN @F AND @T")).recordset.map((h) => [h.D, h.HolidayName]));
  const leave = (await pool.request().input("Ids", sql.NVarChar(sql.MAX), JSON.stringify(ids)).input("F", sql.Date, from).input("T", sql.Date, to).query(`
    SELECT EmployeeId, FromDate, ToDate, LeaveType, IsHalfDay FROM dbo.LeaveRecord
    WHERE EmployeeId IN ${IDS} AND IsActive = 1 AND Status = N'Approved' AND ToDate >= @F AND FromDate <= @T`).catch(() => ({ recordset: [] }))).recordset;
  const plan = [];
  for (const e of emps) {
    const wk = await weekOff.forEmployee(pool, e.EmployeeId, from, to);
    const joined = e.JoiningDate ? ymd(e.JoiningDate) : null;
    const add = [], skip = [];
    for (const d of days) {
      const lv = leave.find((l) => l.EmployeeId === e.EmployeeId && !l.IsHalfDay && ymd(l.FromDate) <= d && ymd(l.ToDate) >= d);
      const why = d > today || (d === today && `${d}T${outTime}` > new Date(Date.now() + IST_MIN * 60_000).toISOString().slice(0, 16)) ? "Future"
        : joined && d < joined ? "Before joining"
        : punched.has(`${e.EmployeeId}:${d}`) ? "Already recorded"
        : holidays.has(d) ? `Holiday — ${holidays.get(d)}`
        : wk.isOff(d) ? "Week off"
        : lv ? `${lv.LeaveType} leave` : null;
      if (why) skip.push({ date: d, why }); else add.push(d);
    }
    plan.push({ employeeId: e.EmployeeId, employeeCode: e.EmployeeCode, employeeName: e.EmployeeName, add, skip });
  }
  plan.sort((a, b) => String(a.employeeName).localeCompare(String(b.employeeName)));
  return { inTime, outTime, from, to, total: plan.reduce((t, p) => t + p.add.length, 0), plan };
}

/** Apply the plan: each day is added as an HR entry with the reason (audited). */
async function bulkApply(pool, user, body) {
  const why = String(body?.reason || "").trim();
  if (why.length < 5) throw new BulkError("Write the reason (at least 5 characters) — it is saved on every day.");
  const p = await bulkPlan(pool, body);
  if (!p.total) throw new BulkError("Nothing to add — every day is skipped.");
  if (p.total > 3000) throw new BulkError("Too many days at once — split the range.");
  const ea = require("./employeeAttendance");
  const actor = user?.email || user?.name || null;
  const iso = (d, t) => new Date(Date.parse(`${d}T${t}:00+05:30`)).toISOString();
  let added = 0;
  const failed = [];
  for (const e of p.plan) for (const d of e.add) {
    try {
      await ea.hrCreateRecord(pool, { employeeId: e.employeeId, inTime: iso(d, p.inTime), outTime: iso(d, p.outTime), reason: `Bulk attendance: ${why}`.slice(0, 500) }, actor);
      added++;
    } catch (err) { failed.push({ employeeName: e.employeeName, date: d, why: err.message }); }
  }
  return { added, failed };
}

/**
 * One employee's days with no punch in a range (up to yesterday, from joining): Week off (and whose: HR / fixed /
 * chosen), Holiday, Leave (approved) or Absent — for the Attendance Records day list next to the punched days.
 */
async function employeeOffDays(pool, { employeeId, from, to }) {
  const e = Number(employeeId);
  if (!Number.isInteger(e) || e <= 0) throw new BulkError("Choose the employee.");
  const days = dateRange(String(from || ""), String(to || "")).filter((d) => d <= istToday());
  if (!days.length) return { days: [] };
  const emp = (await pool.request().input("E", sql.Int, e).query("SELECT JoiningDate FROM dbo.EmployeeMaster WHERE EmployeeId = @E")).recordset[0];
  const joined = emp?.JoiningDate ? ymd(emp.JoiningDate) : null;
  const f = days[0], t = days[days.length - 1];
  const punched = new Set((await pool.request().input("E", sql.Int, e).input("F", sql.Date, f).input("T", sql.Date, t)
    .query("SELECT CONVERT(char(10), AttendanceDate, 23) AS D FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND AttendanceDate BETWEEN @F AND @T")).recordset.map((x) => x.D));
  const hol = new Map((await pool.request().input("F", sql.Date, f).input("T", sql.Date, t)
    .query("SELECT CONVERT(char(10), HolidayDate, 23) AS D, HolidayName FROM dbo.HolidayMaster WHERE IsActive = 1 AND HolidayDate BETWEEN @F AND @T")).recordset.map((h) => [h.D, h.HolidayName]));
  const leave = (await pool.request().input("E", sql.Int, e).input("F", sql.Date, f).input("T", sql.Date, t).query(`
    SELECT FromDate, ToDate, LeaveType FROM dbo.LeaveRecord WHERE EmployeeId = @E AND IsActive = 1 AND Status = N'Approved' AND ToDate >= @F AND FromDate <= @T`)).recordset;
  const wk = await weekOff.forEmployee(pool, e, f, t);
  const out = [];
  for (const d of days) {
    if (punched.has(d) || (joined && d < joined)) continue;
    const lv = leave.find((l) => ymd(l.FromDate) <= d && ymd(l.ToDate) >= d);
    const hr = wk.overrides?.get(d);
    if (hol.has(d)) out.push({ date: d, status: "Holiday", note: hol.get(d) });
    else if (wk.isOff(d)) out.push({ date: d, status: "Week off", note: hr === "Off" ? "Set by HR" : wk.flexible ? "Chosen by the employee" : "Fixed week off", setByHr: hr === "Off" });
    else if (lv) out.push({ date: d, status: "Leave", note: `${lv.LeaveType} leave` });
    else if (d < istToday()) out.push({ date: d, status: "Absent", note: hr === "Working" ? "Working day set by HR — no punch" : "No punch" });
  }
  return { days: out };
}

module.exports = { employeeOffDays, BulkError, listWeekOff, setWeekOff, removeWeekOff, bulkPlan, bulkApply };
