"use strict";
/**
 * Payroll reports (Reports › HR and Payroll) and the dashboard's payroll figures. They read what each payroll saved and
 * never work a salary out again. Only locked payrolls count, except in the Salary Register, which also lists open ones
 * with their status so HR can check a month before locking it.
 */
const { sql } = require("../db");

class ReportError extends Error { constructor(m, s = 400) { super(m); this.status = s; } }
let known = false;
async function ready(pool) {
  if (!known) known = !!(await pool.request().query("SELECT COL_LENGTH('dbo.PayrollRunEmployee', 'IsTopUp') AS c")).recordset[0]?.c;
  return known;
}
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

/** companyId, and the dates: a financial year, a from–to range, or one day (its month; for dated lists, that day). */
async function filters(pool, query) {
  let from = String(query.dateFrom || "") || null, to = String(query.dateTo || "") || null;
  for (const d of [from, to]) if (d && !isDate(d)) throw new ReportError("Invalid date");
  if (query.finYearId) {
    const fy = (await pool.request().input("Id", sql.Int, Number(query.finYearId) || 0).query("SELECT FStartDate, FEndDate FROM dbo.FinYear WHERE FId = @Id")).recordset[0];
    if (!fy) throw new ReportError("Financial year not found", 404);
    from = new Date(fy.FStartDate).toISOString().slice(0, 10); to = new Date(fy.FEndDate).toISOString().slice(0, 10);
  } else if (from && !to) to = from;
  const company = query.companyId ? Number(query.companyId) : null;
  if (query.companyId && !Number.isInteger(company)) throw new ReportError("Invalid company");
  return { from, to, company };
}
const PERIOD = "DATEFROMPARTS(r.PeriodYear, r.PeriodMonth, 1)";
/** A payroll month is in the range when any of its days is. */
const IN_RANGE = `(@C IS NULL OR pre.CompanyId = @C) AND (@F IS NULL OR EOMONTH(${PERIOD}) >= @F) AND (@T IS NULL OR ${PERIOD} <= @T)`;
const ON_DAY = (col) => `(@F IS NULL OR ${col} >= @F) AND (@T IS NULL OR ${col} < DATEADD(DAY, 1, @T))`;
const PAY = `dbo.PayrollRunEmployee pre JOIN dbo.PayrollRun r ON r.PayrollRunId = pre.PayrollRunId JOIN dbo.EmployeeMaster e ON e.EmployeeId = pre.EmployeeId LEFT JOIN dbo.enterprise c ON c.id = pre.CompanyId`;
const WHO = `CONVERT(char(7), ${PERIOD}, 126) AS Month, c.name AS Company, e.EmployeeCode AS Code, e.EmployeeName AS Employee, pre.Department, pre.Designation`;
const ORDER = "ORDER BY r.PeriodYear DESC, r.PeriodMonth DESC, c.name, e.EmployeeName";
const LOCKED = "r.Status = N'Locked'";
const EXTRA = (kind) => `ISNULL((SELECT SUM(x.Amount) FROM dbo.PayrollRunExtra x WHERE x.PayrollRunId = pre.PayrollRunId AND x.EmployeeId = pre.EmployeeId AND x.Kind = N'${kind}'), 0)`;
const LOAN = "ISNULL((SELECT SUM(x.Amount) FROM dbo.EmployeeLoanRecovery x JOIN dbo.EmployeeLoan l ON l.LoanId = x.LoanId WHERE x.PayrollRunId = pre.PayrollRunId AND l.EmployeeId = pre.EmployeeId), 0)";
const ARREAR = "ISNULL((SELECT SUM(x.Amount) FROM dbo.PayrollRunArrear x WHERE x.PayrollRunId = pre.PayrollRunId AND x.EmployeeId = pre.EmployeeId), 0)";
const PAID = "ISNULL((SELECT SUM(x.Amount) FROM dbo.SalaryPayment x WHERE x.PayrollRunId = pre.PayrollRunId AND x.EmployeeId = pre.EmployeeId AND x.ReversedAt IS NULL), 0)";
// A supplementary top-up adds to a salary already counted, so it brings no days and no extra head or month.
const PAID_DAYS = `CASE WHEN pre.IsTopUp = 1 THEN 0 ELSE DATEDIFF(DAY, ISNULL(pre.PaidFrom, ${PERIOD}), ISNULL(pre.PaidTo, EOMONTH(${PERIOD}))) + 1 END`;
const UNPAID_DAYS = "ISNULL((SELECT SUM(d.Days) FROM dbo.PayrollRunDeduction d WHERE d.PayrollRunId = pre.PayrollRunId AND d.EmployeeId = pre.EmployeeId AND d.Selected = 1 AND d.Category IN (N'UnpaidLeave', N'Absent', N'HalfDay', N'Sandwich', N'Late', N'AutoPunchOut')), 0)";
const KIND = "CASE d.Category WHEN N'UnpaidLeave' THEN N'Unpaid leave' WHEN N'HalfDay' THEN N'Half day' WHEN N'Sandwich' THEN N'Sandwich leave' WHEN N'ExcessBreak' THEN N'Excess break' WHEN N'AutoPunchOut' THEN N'Did not punch out' WHEN N'Late' THEN N'Late in' ELSE d.Category END";
const grouped = (label, group) => `
  SELECT CONVERT(char(7), ${PERIOD}, 126) AS Month, ${label}, COUNT(DISTINCT pre.EmployeeId) AS Employees, SUM(pre.GrossSalary) AS Gross, SUM(pre.TotalEmployeeDeduction) AS Deductions, SUM(pre.NetSalary) AS Net,
    SUM(pre.TotalEmployerContribution) AS Employer, SUM(pre.GrossSalary + pre.TotalEmployerContribution) AS Cost
  FROM ${PAY} WHERE ${LOCKED} AND ${IN_RANGE} GROUP BY r.PeriodYear, r.PeriodMonth, ${group} ORDER BY r.PeriodYear DESC, r.PeriodMonth DESC, ${group}`;

/** id → { text, total: columns added up in the last row, label: the column that says "Total" }. */
const REPORTS = {
  "salary-register": {
    label: "Employee", total: ["Gross", "Overtime", "Incentives", "Arrears", "AttendanceCut", "LoanCut", "OtherCut", "Deductions", "Net", "Employer"],
    text: `SELECT ${WHO}, ${PAID_DAYS} AS PaidDays, ${UNPAID_DAYS} AS UnpaidDays, pre.MonthlyCTCUsed AS MonthlyCTC, pre.GrossSalary AS Gross, ${EXTRA("Overtime")} AS Overtime, ${EXTRA("Incentive")} AS Incentives, ${ARREAR} AS Arrears,
      ISNULL(pre.AttendanceDeduction, 0) AS AttendanceCut, ${LOAN} AS LoanCut, pre.TotalEmployeeDeduction - ISNULL(pre.AttendanceDeduction, 0) - ${LOAN} AS OtherCut, pre.TotalEmployeeDeduction AS Deductions, pre.NetSalary AS Net,
      pre.TotalEmployerContribution AS Employer, CASE r.RunType WHEN N'Supplementary' THEN CONCAT(N'Supplementary, ', r.Status) ELSE r.Status END AS Status FROM ${PAY} WHERE r.Status <> N'Draft' AND ${IN_RANGE} ${ORDER}`,
  },
  "annual-statement": {
    label: "Employee", total: ["Gross", "Deductions", "Net", "Employer"],
    text: `SELECT e.EmployeeCode AS Code, e.EmployeeName AS Employee, e.PAN, SUM(CASE WHEN pre.IsTopUp = 1 THEN 0 ELSE 1 END) AS Months, MIN(CONVERT(char(7), ${PERIOD}, 126)) AS FirstMonth, MAX(CONVERT(char(7), ${PERIOD}, 126)) AS LastMonth, SUM(pre.GrossSalary) AS Gross,
      SUM(pre.TotalEmployeeDeduction) AS Deductions, SUM(pre.NetSalary) AS Net, SUM(pre.TotalEmployerContribution) AS Employer
      FROM ${PAY} WHERE ${LOCKED} AND ${IN_RANGE} GROUP BY e.EmployeeId, e.EmployeeCode, e.EmployeeName, e.PAN ORDER BY e.EmployeeName`,
  },
  "department-salary": { label: "Department", total: ["Gross", "Deductions", "Net", "Employer", "Cost"], text: grouped("ISNULL(NULLIF(pre.Department, N''), N'Not set') AS Department", "ISNULL(NULLIF(pre.Department, N''), N'Not set')") },
  "company-salary": { label: "Company", total: ["Gross", "Deductions", "Net", "Employer", "Cost"], text: grouped("ISNULL(c.name, N'Not set') AS Company", "ISNULL(c.name, N'Not set')") },
  "pay-heads": {
    label: "Head", total: [],
    text: `SELECT CONVERT(char(7), ${PERIOD}, 126) AS Month, MAX(l.HeadName) AS Head, CASE WHEN l.HeadCode LIKE N'INC-%' THEN N'INC' WHEN l.HeadCode LIKE N'LOAN-%' THEN N'LOAN' WHEN l.HeadCode LIKE N'ARR-%' THEN N'ARREARS' ELSE l.HeadCode END AS Code, l.ComponentType AS Type,
        COUNT(DISTINCT pre.EmployeeId) AS Employees, SUM(l.Amount) AS Amount
      FROM ${PAY} JOIN dbo.PayrollRunEmployeeLines l ON l.PayrollRunEmployeeId = pre.PayrollRunEmployeeId WHERE ${LOCKED} AND ${IN_RANGE} AND l.ComponentType <> N'Informational'
      GROUP BY r.PeriodYear, r.PeriodMonth, l.ComponentType, CASE WHEN l.HeadCode LIKE N'INC-%' THEN N'INC' WHEN l.HeadCode LIKE N'LOAN-%' THEN N'LOAN' WHEN l.HeadCode LIKE N'ARR-%' THEN N'ARREARS' ELSE l.HeadCode END
      ORDER BY r.PeriodYear DESC, r.PeriodMonth DESC, l.ComponentType DESC, 3`,
    after: (rows) => rows.map((x) => ({ ...x, Head: { INC: "Incentives", LOAN: "Loan and advance recovery", ARREARS: x.Type === "Deduction" ? "Recovery of excess salary" : "Arrears", OVERTIME: "Overtime" }[x.Code] ?? x.Head })),
  },
  "attendance-deductions": {
    label: "Employee", total: ["Amount"],
    text: `SELECT ${WHO}, ${KIND} AS Kind, d.Title AS Detail, d.Days, d.Minutes, d.Amount AS Calculated, COALESCE(d.OverrideAmount, d.Amount) AS Amount, COALESCE(d.OverrideReason, d.Remarks) AS Reason
      FROM ${PAY} JOIN dbo.PayrollRunDeduction d ON d.PayrollRunId = pre.PayrollRunId AND d.EmployeeId = pre.EmployeeId AND d.Selected = 1 WHERE ${LOCKED} AND ${IN_RANGE} ${ORDER}, d.Category`,
  },
  "loss-of-pay": {
    label: "Employee", total: ["UnpaidDays", "Cut"],
    text: `SELECT * FROM (SELECT ${WHO}, ${PAID_DAYS} AS EmployedDays, ${UNPAID_DAYS} AS UnpaidDays, ${PAID_DAYS} - ${UNPAID_DAYS} AS PaidDays, ISNULL(pre.AttendanceDeduction, 0) AS Cut FROM ${PAY} WHERE ${LOCKED} AND ${IN_RANGE}) q WHERE q.UnpaidDays > 0 ORDER BY q.Month DESC, q.Company, q.Employee`,
  },
  "overtime-incentives": {
    label: "Employee", total: ["Amount"],
    text: `SELECT ${WHO}, x.Kind, COALESCE(o.OvertimeDate, i.IncentiveDate) AS OnDate, CASE WHEN x.Kind = N'Incentive' THEN CONCAT(i.IncentiveType, N' ', i.DocumentNo) END AS Detail, x.Hours, x.HourlyRate, x.Multiplier, x.Amount
      FROM ${PAY} JOIN dbo.PayrollRunExtra x ON x.PayrollRunId = pre.PayrollRunId AND x.EmployeeId = pre.EmployeeId
      LEFT JOIN dbo.OvertimeRecord o ON x.Kind = N'Overtime' AND o.OvertimeId = x.SourceId LEFT JOIN dbo.IncentiveRecord i ON x.Kind = N'Incentive' AND i.IncentiveId = x.SourceId
      WHERE ${LOCKED} AND ${IN_RANGE} ${ORDER}, x.Kind, OnDate`,
  },
  "employer-contributions": {
    label: "Employee", total: ["Amount"],
    text: `SELECT ${WHO}, l.HeadName AS Head, l.Amount FROM ${PAY} JOIN dbo.PayrollRunEmployeeLines l ON l.PayrollRunEmployeeId = pre.PayrollRunEmployeeId AND l.ComponentType = N'Employer Contribution' WHERE ${LOCKED} AND ${IN_RANGE} ${ORDER}, l.LineId`,
  },
  "loans": {
    label: "Employee", total: ["Amount", "Recovered", "Remaining"],
    text: `SELECT q.*, q.Amount - q.Recovered AS Remaining FROM (SELECT l.LoanId AS No, c.name AS Company, e.EmployeeCode AS Code, e.EmployeeName AS Employee, CASE l.LoanType WHEN N'Advance' THEN N'Salary advance' ELSE l.LoanType END AS Type, l.GivenOn, l.Amount, l.Installment,
        ISNULL((SELECT SUM(x.Amount) FROM dbo.EmployeeLoanRecovery x LEFT JOIN dbo.PayrollRun r ON r.PayrollRunId = x.PayrollRunId WHERE x.LoanId = l.LoanId AND (x.PayrollRunId IS NULL OR r.Status = N'Locked')), 0) AS Recovered,
        CASE WHEN l.IsPaused = 1 THEN N'Paused' ELSE N'Recovering' END AS State
      FROM dbo.EmployeeLoan l JOIN dbo.EmployeeMaster e ON e.EmployeeId = l.EmployeeId LEFT JOIN dbo.enterprise c ON c.id = e.CompanyId
      WHERE l.Status = N'Approved' AND (@C IS NULL OR e.CompanyId = @C) AND ${ON_DAY("l.GivenOn")}) q ORDER BY q.Employee, q.No`,
    after: (rows) => rows.map((x) => ({ ...x, State: Number(x.Remaining) <= 0 ? "Recovered" : x.State })),
  },
  "salary-payments": {
    label: "Employee", total: ["Amount"],
    text: `SELECT s.PaidOn, CONVERT(char(7), ${PERIOD}, 126) AS Month, c.name AS Company, e.EmployeeCode AS Code, e.EmployeeName AS Employee, s.Method, s.Reference, s.Amount, s.CreatedByName AS RecordedBy
      FROM dbo.SalaryPayment s JOIN ${PAY.replace("JOIN dbo.PayrollRun r", "ON pre.PayrollRunId = s.PayrollRunId AND pre.EmployeeId = s.EmployeeId JOIN dbo.PayrollRun r")}
      WHERE s.ReversedAt IS NULL AND (@C IS NULL OR pre.CompanyId = @C) AND ${ON_DAY("s.PaidOn")} ORDER BY s.PaidOn DESC, s.PaymentId DESC`,
  },
  "pending-payments": {
    label: "Employee", total: ["Net", "Paid", "Remaining"],
    text: `SELECT * FROM (SELECT ${WHO}, pre.NetSalary AS Net, ${PAID} AS Paid, pre.NetSalary - ${PAID} AS Remaining, CASE WHEN ISNULL(e.BankAccountNumber, N'') = N'' OR ISNULL(e.BankIFSC, N'') = N'' THEN N'Missing' ELSE N'Ready' END AS Bank
      FROM ${PAY} WHERE ${LOCKED} AND ${IN_RANGE}) q WHERE q.Remaining > 0 ORDER BY q.Month DESC, q.Company, q.Employee`,
  },
  "salary-revisions": {
    label: "Employee", total: [],
    text: `SELECT v.EffectiveFrom, c.name AS Company, e.EmployeeCode AS Code, e.EmployeeName AS Employee, v.Kind, v.OldCTC, v.OldFrequency, v.NewCTC, v.NewFrequency, v.OldStructureCode AS OldStructure, v.NewStructureCode AS NewStructure, v.Reason, v.DecidedByName AS ApprovedBy, v.DecidedAt AS ApprovedOn
      FROM dbo.EmployeeSalaryRevision v JOIN dbo.EmployeeMaster e ON e.EmployeeId = v.EmployeeId LEFT JOIN dbo.enterprise c ON c.id = e.CompanyId
      WHERE v.Status = N'Approved' AND (@C IS NULL OR e.CompanyId = @C) AND ${ON_DAY("v.EffectiveFrom")} ORDER BY v.EffectiveFrom DESC, e.EmployeeName`,
    after: (rows) => rows.map((x) => { const y = (n, f) => Number(n) * (f === "Annual" ? 1 : 12); const a = y(x.OldCTC, x.OldFrequency), b = y(x.NewCTC, x.NewFrequency); return { ...x, OldYear: a, NewYear: b, Percent: a ? Math.round(((b - a) / a) * 10000) / 100 : null }; }),
  },
  "activity-log": {
    label: "Action", total: [],
    // Times are stored in UTC; the day filter is India time.
    text: `SELECT TOP 20000 q.At, q.Area, q.Employee, q.Action, q.Detail, q.ByName FROM (
        SELECT g.At, CONCAT(N'Payroll run ', g.PayrollRunId, CASE WHEN r.PayrollRunId IS NULL THEN N'' ELSE CONCAT(N' (', r.PeriodMonth, N'/', r.PeriodYear, N')') END) AS Area, CAST(NULL AS NVARCHAR(200)) AS Employee, g.Action, g.Note AS Detail, g.ByName, r.CompanyId
          FROM dbo.PayrollRunLog g LEFT JOIN dbo.PayrollRun r ON r.PayrollRunId = g.PayrollRunId
        UNION ALL SELECT a.ChangedAt, CONCAT(N'Deduction, run ', a.PayrollRunId), e.EmployeeName, a.Action, CONCAT(a.Category, N': ', a.OldValue, N' → ', a.NewValue, N' ', a.Reason), a.ChangedByName, e.CompanyId FROM dbo.PayrollRunDeductionAudit a JOIN dbo.EmployeeMaster e ON e.EmployeeId = a.EmployeeId
        UNION ALL SELECT a.CreatedAt, CONCAT(N'Adjustment, run ', a.PayrollRunId), e.EmployeeName, a.Kind, CONCAT(a.Title, N' ', a.Amount, N': ', a.Reason), a.CreatedByName, e.CompanyId FROM dbo.PayrollRunAdjustment a JOIN dbo.EmployeeMaster e ON e.EmployeeId = a.EmployeeId
        UNION ALL SELECT g.At, CONCAT(N'Loan no. ', g.LoanId), e.EmployeeName, g.Action, g.Note, g.ByName, e.CompanyId FROM dbo.EmployeeLoanLog g JOIN dbo.EmployeeLoan l ON l.LoanId = g.LoanId JOIN dbo.EmployeeMaster e ON e.EmployeeId = l.EmployeeId
        UNION ALL SELECT s.CreatedAt, CONCAT(N'Salary payment, run ', s.PayrollRunId), e.EmployeeName, N'Paid', CONCAT(s.Amount, N' by ', s.Method, N' ', s.Reference), s.CreatedByName, e.CompanyId FROM dbo.SalaryPayment s JOIN dbo.EmployeeMaster e ON e.EmployeeId = s.EmployeeId
        UNION ALL SELECT s.ReversedAt, CONCAT(N'Salary payment, run ', s.PayrollRunId), e.EmployeeName, N'Reversed', CONCAT(s.Amount, N': ', s.ReverseReason), s.ReversedByName, e.CompanyId FROM dbo.SalaryPayment s JOIN dbo.EmployeeMaster e ON e.EmployeeId = s.EmployeeId WHERE s.ReversedAt IS NOT NULL
        UNION ALL SELECT v.CreatedAt, N'Salary revision', e.EmployeeName, N'Proposed', CONCAT(v.OldCTC, N' ', v.OldFrequency, N' → ', v.NewCTC, N' ', v.NewFrequency, N': ', v.Reason), v.CreatedByName, e.CompanyId FROM dbo.EmployeeSalaryRevision v JOIN dbo.EmployeeMaster e ON e.EmployeeId = v.EmployeeId
        UNION ALL SELECT v.DecidedAt, N'Salary revision', e.EmployeeName, v.Status, v.DecisionNote, v.DecidedByName, e.CompanyId FROM dbo.EmployeeSalaryRevision v JOIN dbo.EmployeeMaster e ON e.EmployeeId = v.EmployeeId WHERE v.DecidedAt IS NOT NULL
      ) q WHERE (@C IS NULL OR q.CompanyId = @C) AND ${ON_DAY("DATEADD(MINUTE, 330, q.At)")} ORDER BY q.At DESC`,
  },
};

async function report(pool, id, query) {
  const def = Object.hasOwn(REPORTS, id) ? REPORTS[id] : null;
  if (!def) throw new ReportError("Report not found", 404);
  const f = await filters(pool, query);
  const found = (await pool.request().input("C", sql.Int, f.company).input("F", sql.Date, f.from).input("T", sql.Date, f.to).query(def.text)).recordset;
  const rows = def.after ? def.after(found) : found;
  if (rows.length > 1 && def.total.length) {
    const sum = (k) => Math.round(rows.reduce((t, r) => t + (Number(r[k]) || 0), 0) * 100) / 100;
    rows.push({ [def.label]: "TOTAL", ...Object.fromEntries(def.total.map((k) => [k, sum(k)])) });
  }
  return rows;
}

/** Dashboard: the last 12 locked months by company and department, and what waits for someone. The page filters it. */
async function summary(pool) {
  const rows = (await pool.request().query(`
    SELECT r.PeriodYear AS Year, r.PeriodMonth AS Month, pre.CompanyId, ISNULL(c.name, N'Not set') AS Company, ISNULL(NULLIF(pre.Department, N''), N'Not set') AS Department, SUM(CASE WHEN pre.IsTopUp = 1 THEN 0 ELSE 1 END) AS Employees,
      SUM(pre.GrossSalary) AS Gross, SUM(pre.TotalEmployeeDeduction) AS Deductions, SUM(ISNULL(pre.AttendanceDeduction, 0)) AS Attendance, SUM(pre.NetSalary) AS Net, SUM(pre.TotalEmployerContribution) AS Employer,
      SUM(ISNULL(x.Overtime, 0)) AS Overtime, SUM(ISNULL(x.Incentives, 0)) AS Incentives, SUM(ISNULL(p.Paid, 0)) AS Paid
    FROM ${PAY}
    LEFT JOIN (SELECT PayrollRunId, EmployeeId, SUM(CASE WHEN Kind = N'Overtime' THEN Amount ELSE 0 END) AS Overtime, SUM(CASE WHEN Kind = N'Incentive' THEN Amount ELSE 0 END) AS Incentives FROM dbo.PayrollRunExtra GROUP BY PayrollRunId, EmployeeId) x ON x.PayrollRunId = pre.PayrollRunId AND x.EmployeeId = pre.EmployeeId
    LEFT JOIN (SELECT PayrollRunId, EmployeeId, SUM(Amount) AS Paid FROM dbo.SalaryPayment WHERE ReversedAt IS NULL GROUP BY PayrollRunId, EmployeeId) p ON p.PayrollRunId = pre.PayrollRunId AND p.EmployeeId = pre.EmployeeId
    WHERE ${LOCKED} AND ${PERIOD} > DATEADD(MONTH, -13, CAST(SYSUTCDATETIME() AS DATE))
    GROUP BY r.PeriodYear, r.PeriodMonth, pre.CompanyId, c.name, ISNULL(NULLIF(pre.Department, N''), N'Not set')`)).recordset;
  const waiting = (await pool.request().query(`SELECT (SELECT COUNT(*) FROM dbo.PayrollRun WHERE Status = N'Processed') AS runs, (SELECT COUNT(*) FROM dbo.EmployeeLoan WHERE Status = N'Pending') AS loans, (SELECT COUNT(*) FROM dbo.EmployeeSalaryRevision WHERE Status = N'Pending') AS revisions`)).recordset[0];
  return { rows, waiting };
}

module.exports = { REPORTS, ready, filters, report, summary, ReportError };
