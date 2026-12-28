"use strict";
/**
 * Who belongs in a month's payroll, and for how much of it.
 *   Joined during the month   → paid from the joining date.
 *   Left during the month     → paid up to the last working day HR accepted on the resignation (also when the
 *                               employee has already been made inactive).
 *   Joined after / left before the month → not in the run.
 * The part paid is calendar days employed ÷ days in the month.
 */
const { sql } = require("../db");

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const dayNo = (s) => Date.parse(`${s}T00:00:00Z`) / 86_400_000;
const show = (s) => s.split("-").reverse().join("/");

function period(run) {
  const monthDays = new Date(Date.UTC(run.PeriodYear, run.PeriodMonth, 0)).getUTCDate();
  const month = `${run.PeriodYear}-${pad(run.PeriodMonth)}`;
  return { from: `${month}-01`, to: `${month}-${pad(monthDays)}`, monthDays };
}

/** emp: { JoiningDate, IsActive, LastWorkingDay }. Returns { include, reason } or { include, from, to, days, monthDays, factor }. */
function employment(run, emp) {
  const p = period(run);
  const joined = ymd(emp.JoiningDate);
  let last = ymd(emp.LastWorkingDay);
  if (last && joined && joined > last) last = null; // joined again after that resignation
  if (joined && joined > p.to) return { include: false, reason: `Joined on ${show(joined)}, after this month` };
  if (last && last < p.from) return { include: false, reason: `Last working day was ${show(last)}, before this month` };
  if (!emp.IsActive && !last) return { include: false, reason: "Inactive, with no accepted last working day — accept the resignation in Employee Requests, or make the employee active, to pay this month" };
  const from = joined && joined > p.from ? joined : p.from;
  const to = last && last < p.to ? last : p.to;
  const days = dayNo(to) - dayNo(from) + 1;
  return { include: true, from, to, days, monthDays: p.monthDays, factor: days / p.monthDays };
}

/** SQL for the last working day HR accepted (the latest one), as a column of EmployeeMaster e. */
async function lastDayColumn(pool) {
  const t = (await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeResignation', 'U') AS t")).recordset[0]?.t;
  return t
    ? `(SELECT TOP 1 x.AcceptedLastDay FROM dbo.EmployeeResignation x WHERE x.EmployeeId = e.EmployeeId AND x.Status = N'Accepted' AND x.AcceptedLastDay IS NOT NULL ORDER BY x.SubmittedAt DESC, x.ResignationId DESC)`
    : "CAST(NULL AS DATE)";
}

/**
 * Employees of the run's company who have a CTC and a structure: every active one, plus inactive ones who may still
 * be owed pay for this month (an accepted last working day in or after it, or a punch in it).
 */
async function candidates(pool, run) {
  const p = period(run);
  const last = await lastDayColumn(pool);
  return (await pool.request().input("C", sql.Int, run.CompanyId || null).input("F", sql.Date, p.from).input("T", sql.Date, p.to).query(`
    SELECT * FROM (
      SELECT e.EmployeeId, e.EmployeeName, e.CTCAmount, e.CTCFrequency, e.SalaryStructureCode, e.JoiningDate, e.IsActive, ${last} AS LastWorkingDay
      FROM dbo.EmployeeMaster e
      WHERE e.CTCAmount IS NOT NULL AND e.CTCFrequency IS NOT NULL AND e.SalaryStructureCode IS NOT NULL
        AND (@C IS NULL OR e.CompanyId = @C)
    ) q
    WHERE q.IsActive = 1 OR q.LastWorkingDay >= @F
       OR (q.LastWorkingDay IS NULL AND EXISTS (SELECT 1 FROM dbo.EmployeeAttendance a WHERE a.EmployeeId = q.EmployeeId AND a.AttendanceDate BETWEEN @F AND @T))
    ORDER BY q.EmployeeId`)).recordset;
}

/** Employment window of one employee in the run's month. */
async function forEmployee(pool, run, employeeId) {
  const last = await lastDayColumn(pool);
  const e = (await pool.request().input("E", sql.Int, employeeId)
    .query(`SELECT e.JoiningDate, e.IsActive, ${last} AS LastWorkingDay FROM dbo.EmployeeMaster e WHERE e.EmployeeId = @E`)).recordset[0];
  return e ? employment(run, e) : null;
}

let known = false;
/** Migration 786: FullMonthGross / PaidFrom / PaidTo on PayrollRunEmployee. */
async function hasColumns(pool) {
  if (!known) known = !!(await pool.request().query("SELECT COL_LENGTH('dbo.PayrollRunEmployee', 'FullMonthGross') AS c")).recordset[0]?.c;
  return known;
}

module.exports = { employment, candidates, forEmployee, hasColumns, period };
