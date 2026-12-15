"use strict";
/**
 * Attendance calendar for one employee (HR → My Attendance page): one status per day for a date range.
 *   Present   punched in (Employee Portal / app) or HR marked Present / Half Day        → blue
 *   Leave     approved leave, or HR marked On Leave                                      → yellow
 *   Absent    a past working day with no punch and no approved leave, or HR marked Absent → red
 *   Holiday   Holiday Master; Week Off: the employee's week-off days (Employee Master; Sunday if not set) → grey
 *   (none)    future days and days before the employee joined
 * HR's own attendance entry (Attendance Records) wins over everything else for that day.
 */
const { sql } = require("../db");
const weekOff = require("./weekOff");
const leaveLedger = require("./leaveLedger");

const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const HR_MAP = { Incomplete: "Incomplete", Present: "Present", "Half Day": "Half Day", Absent: "Absent", "On Leave": "Leave", Holiday: "Holiday", "Week Off": "Week Off" };

class CalendarError extends Error { constructor(m, s = 400) { super(m); this.status = s; } }

async function options(pool) {
  const [companies, employees] = await Promise.all([
    pool.request().query("SELECT id, name AS label FROM dbo.enterprise WHERE business_type = 'C' AND (discontinue IS NULL OR discontinue = 0) ORDER BY name"),
    pool.request().query("SELECT EmployeeId AS id, EmployeeName AS label, EmployeeCode AS code, CompanyId AS companyId, Department AS department, Designation AS designation FROM dbo.EmployeeMaster WHERE IsActive = 1 ORDER BY EmployeeName"),
  ]);
  return { companies: companies.recordset, employees: employees.recordset };
}

async function calendar(pool, employeeId, from, to) {
  if (!Number.isInteger(employeeId) || employeeId <= 0) throw new CalendarError("Choose an employee.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new CalendarError("Invalid date range.");
  if ((new Date(to) - new Date(from)) / 86400000 > 370) throw new CalendarError("Choose at most one year.");
  const q = () => pool.request().input("E", sql.Int, employeeId).input("F", sql.Date, from).input("T", sql.Date, to);
  const wo = (await weekOff.hasWeekOff(pool)) ? "e.WeekOffDays" : "CAST(NULL AS NVARCHAR(20)) AS WeekOffDays";
  const [emp, punch, hr, hol] = await Promise.all([
    q().query("SELECT e.EmployeeName, e.EmployeeCode, e.JoiningDate, " + wo + ", comp.name AS CompanyName FROM dbo.EmployeeMaster e LEFT JOIN dbo.enterprise comp ON comp.id = e.CompanyId WHERE e.EmployeeId = @E"),
    q().query("SELECT AttendanceId, AttendanceDate, InTime, OutTime FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND AttendanceDate BETWEEN @F AND @T"),
    q().query("SELECT AttendanceDate, Status, Remarks, Source FROM dbo.AttendanceRecord WHERE EmployeeId = @E AND IsActive = 1 AND AttendanceDate BETWEEN @F AND @T"),
    q().query("SELECT HolidayDate, HolidayName FROM dbo.HolidayMaster WHERE IsActive = 1 AND HolidayDate BETWEEN @F AND @T"),
  ]);
  const e = emp.recordset[0];
  if (!e) throw new CalendarError("Employee not found.", 404);
  const joined = e.JoiningDate ? ymd(e.JoiningDate) : null;
  const today = istToday();
  const wk = await weekOff.forEmployee(pool, employeeId, from, to);
  const offDays = wk.days;

  const punches = new Map(punch.recordset.map((p) => [ymd(p.AttendanceDate), p]));
  const hrDay = new Map(hr.recordset.map((h) => [ymd(h.AttendanceDate), h]));
  const holidays = new Map(hol.recordset.map((h) => [ymd(h.HolidayDate), h.HolidayName]));
  // Approved leave days as the leave rules charge them (half days, sandwich days, unpaid beyond balance, monthly limit).
  const leaves = new Map();
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    const book = await leaveLedger.ledger(pool, employeeId, y);
    for (const d of book?.days ?? []) if (d.status === "Approved") leaves.set(d.date, d);
  }
  const leaveNote = (l) => [l.halfDay ? `${l.type} leave (half day)` : `${l.type} leave`, l.sandwich && "sandwich day", l.unpaid > 0 && (l.type === "Unpaid" ? "unpaid" : "beyond balance — unpaid"),
    l.overLimit > 0 && "over the monthly limit"].filter(Boolean).join(" · ");

  const days = [];
  for (let d = new Date(`${from}T00:00:00Z`); ymd(d) <= to; d = new Date(d.getTime() + 86400000)) {
    const key = ymd(d);
    const p = punches.get(key), h = hrDay.get(key);
    let status = null, note = null;
    const outMissing = p && !p.OutTime && key < today;
    if (h && HR_MAP[h.Status] && !(h.Status === "Present" && h.Source !== "Manual" && outMissing)) { status = HR_MAP[h.Status]; note = h.Remarks || null; }
    else if (outMissing) { status = "Incomplete"; note = "Punch out missing — not counted until HR approves a punch-out request"; }
    else if (p) { status = "Present"; note = p.OutTime ? null : "Not clocked out"; }
    else if (leaves.has(key)) { status = "Leave"; note = leaveNote(leaves.get(key)); }
    else if (holidays.has(key)) { status = "Holiday"; note = holidays.get(key); }
    else if (wk.isOff(key)) { status = "Week Off"; if (wk.flexible && wk.choices.has(weekOff.weekStart(key))) note = "Chosen by the employee"; }
    else if (key < today && (!joined || key >= joined)) status = "Absent";
    const lv = leaves.get(key);
    if (status === "Present" && lv) note = [note, `${leaveNote(lv)} (approved)`].filter(Boolean).join(" · ");
    days.push({
      date: key, status, note, attendanceId: p?.AttendanceId ?? null,
      leave: lv ? { type: lv.type, halfDay: lv.halfDay, sandwich: lv.sandwich, unpaid: lv.unpaid, overLimit: lv.overLimit > 0 } : null,
      inTime: p ? new Date(p.InTime).toISOString() : null, outTime: p?.OutTime ? new Date(p.OutTime).toISOString() : null,
      hours: p?.OutTime ? Math.round(((new Date(p.OutTime) - new Date(p.InTime)) / 3600000) * 100) / 100 : null,
    });
  }
  const count = (...s) => days.filter((x) => s.includes(x.status)).length;
  return {
    employee: { id: employeeId, name: e.EmployeeName, code: e.EmployeeCode, company: e.CompanyName || null, joiningDate: joined, weekOffDays: offDays, flexibleWeekOff: wk.flexible, weekOffSet: weekOff.clean(e.WeekOffDays) != null },
    from, to, days,
    summary: { overLimit: days.filter((x) => x.leave?.overLimit).length, unpaidLeave: days.reduce((t, x) => t + (x.leave?.unpaid ?? 0), 0), present: count("Present", "Half Day"), halfDay: count("Half Day"), leave: count("Leave"), absent: count("Absent"), incomplete: count("Incomplete"), holiday: count("Holiday"), weekOff: count("Week Off") },
  };
}

module.exports = { options, calendar, CalendarError };
