"use strict";
/**
 * Who is present and who is absent on one day: every active employee who has joined, once. The HR & Payroll dashboard and
 * Attendance Records → "Present / Absent" both read this, so their numbers are the same.
 *
 * A punch counts first, then what HR marked by hand, then Holiday, Week off and approved Leave; anyone left is Absent. Today,
 * Absent means "not punched in yet".
 */
const { sql } = require("../db");
const weekOff = require("./weekOff");

const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const STATES = ["Present", "Absent", "Leave", "Week off", "Holiday"];
const MARKED = { Present: "Present", "Half Day": "Present", Incomplete: "Present", Absent: "Absent", "On Leave": "Leave", "Week Off": "Week off", Holiday: "Holiday" };

async function dayRoll(pool, { date, companyId, department }) {
  const r = pool.request().input("D", sql.Date, date);
  const where = ["e.IsActive = 1", "(e.JoiningDate IS NULL OR e.JoiningDate <= @D)"];
  if (companyId) { r.input("C", sql.Int, companyId); where.push("e.CompanyId = @C"); }
  if (department) { r.input("Dept", sql.NVarChar(100), department); where.push("e.Department = @Dept"); }
  const q = (text) => pool.request().input("D", sql.Date, date).query(text).then((x) => x.recordset);
  const [people, holiday, leave, isOff] = await Promise.all([
    r.query(`
      SELECT e.EmployeeId, e.EmployeeCode, e.EmployeeName, c.name AS CompanyName, e.Department, a.AttendanceId, a.InTime, a.OutTime, m.Status AS Marked
      FROM dbo.EmployeeMaster e LEFT JOIN dbo.enterprise c ON c.id = e.CompanyId
      LEFT JOIN dbo.EmployeeAttendance a ON a.EmployeeId = e.EmployeeId AND a.AttendanceDate = @D
      LEFT JOIN dbo.AttendanceRecord m ON m.EmployeeId = e.EmployeeId AND m.AttendanceDate = @D AND m.IsActive = 1 AND m.Source = N'Manual'
      WHERE ${where.join(" AND ")} ORDER BY e.EmployeeName`).then((x) => x.recordset),
    q("SELECT TOP 1 HolidayName FROM dbo.HolidayMaster WHERE IsActive = 1 AND HolidayDate = @D"),
    q("SELECT EmployeeId, LeaveType FROM dbo.LeaveRecord WHERE IsActive = 1 AND Status = N'Approved' AND @D BETWEEN FromDate AND ToDate"),
    weekOff.offOn(pool, date),
  ]);
  const onLeave = new Map(leave.map((l) => [l.EmployeeId, l.LeaveType]));
  const today = date === istToday();
  const judge = (e) => {
    if (e.AttendanceId) return ["Present", null];
    if (MARKED[e.Marked]) return [MARKED[e.Marked], e.Marked === "Half Day" ? "Half day, marked by HR" : "Marked by HR"];
    if (holiday[0]) return ["Holiday", holiday[0].HolidayName];
    if (isOff(e.EmployeeId)) return ["Week off", null];
    if (onLeave.has(e.EmployeeId)) return ["Leave", `${onLeave.get(e.EmployeeId)} leave`];
    return ["Absent", today ? "Not punched in yet" : "No punch"];
  };
  const seen = new Set();
  const rows = [];
  for (const e of people) {
    if (seen.has(e.EmployeeId)) continue; // two punch rows on one day: the person still counts once
    seen.add(e.EmployeeId);
    const [state, note] = judge(e);
    rows.push({ employeeId: e.EmployeeId, employeeCode: e.EmployeeCode, employeeName: e.EmployeeName, companyName: e.CompanyName, department: e.Department,
      state, note, attendanceId: e.AttendanceId ?? null, inTime: e.InTime ? new Date(e.InTime).toISOString() : null, outTime: e.OutTime ? new Date(e.OutTime).toISOString() : null });
  }
  return { date, total: rows.length, counts: Object.fromEntries(STATES.map((s) => [s, rows.filter((x) => x.state === s).length])), rows };
}

module.exports = { dayRoll };
