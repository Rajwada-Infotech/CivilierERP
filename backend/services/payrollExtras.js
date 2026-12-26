"use strict";
/**
 * Approved overtime and incentives of a month, paid through the payroll run (migration 787).
 *   Overtime  = hours × (full month's gross ÷ per-day basis ÷ work hours) × the record's multiplier.
 *   Incentive = its amount. One already marked Paid was paid outside payroll and is left out.
 * Each record is in one run at most (PayrollRunExtra), so it is never paid twice.
 */
const { sql } = require("../db");
const employment = require("./payrollEmployment");

const money = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
let known = false;
async function ready(conn) {
  if (!known) known = !!(await conn.request().query("SELECT OBJECT_ID('dbo.PayrollRunExtra', 'U') AS t")).recordset[0]?.t;
  return known;
}

/**
 * Records dated from..to and not in another run. status: "Approved" or "Pending".
 * inAnyRun (previews): also those a run already pays, including incentives that became Paid when it was locked.
 */
async function records(conn, { from, to, runId = 0, employeeId = null, status = "Approved", inAnyRun = false }) {
  const r = await conn.request().input("F", sql.Date, from).input("T", sql.Date, to).input("R", sql.Int, runId || 0)
    .input("E", sql.Int, employeeId).input("S", sql.NVarChar(20), status).input("Any", sql.Bit, inAnyRun ? 1 : 0).query(`
    SELECT x.* FROM (
      SELECT N'Overtime' AS Kind, o.OvertimeId AS SourceId, o.EmployeeId, o.OvertimeDate AS OnDate, o.Hours, o.RateMultiplier AS Multiplier, CAST(NULL AS DECIMAL(18, 2)) AS Amount, CAST(NULL AS NVARCHAR(30)) AS DocumentNo, CAST(NULL AS NVARCHAR(20)) AS IncentiveType
      FROM dbo.OvertimeRecord o WHERE o.IsActive = 1 AND o.Status = @S AND o.OvertimeDate BETWEEN @F AND @T
      UNION ALL
      SELECT N'Incentive', i.IncentiveId, i.EmployeeId, i.IncentiveDate, NULL, NULL, i.Amount, i.DocumentNo, i.IncentiveType
      FROM dbo.IncentiveRecord i WHERE i.IsActive = 1 AND (i.Status = @S OR (@Any = 1 AND i.Status = N'Paid' AND EXISTS (SELECT 1 FROM dbo.PayrollRunExtra p WHERE p.Kind = N'Incentive' AND p.SourceId = i.IncentiveId))) AND i.IncentiveDate BETWEEN @F AND @T
    ) x
    WHERE (@E IS NULL OR x.EmployeeId = @E)
      AND (@Any = 1 OR NOT EXISTS (SELECT 1 FROM dbo.PayrollRunExtra p WHERE p.Kind = x.Kind AND p.SourceId = x.SourceId AND p.PayrollRunId <> @R))
    ORDER BY x.OnDate, x.Kind, x.SourceId`);
  return r.recordset;
}

/** What one record pays. rates = payrollDeductions.rates(run, full month's gross). */
function price(run, rates, x) {
  if (x.Kind === "Incentive") return { ...x, HourlyRate: null, Amount: money(Number(x.Amount)) };
  const hourly = rates.rawPerDay / Number(run.WorkHoursPerDay || 8);
  return { ...x, HourlyRate: hourly, Amount: money(Number(x.Hours) * hourly * Number(x.Multiplier)) };
}

/** Payslip lines: overtime added up in one line, each incentive on its own. */
function lines(priced) {
  const ot = priced.filter((x) => x.Kind === "Overtime");
  const hours = ot.reduce((t, x) => t + Number(x.Hours), 0);
  return [
    ...(ot.length ? [{ HeadCode: "OVERTIME", HeadName: `Overtime (${Math.round(hours * 100) / 100} h)`, Amount: money(ot.reduce((t, x) => t + x.Amount, 0)) }] : []),
    ...priced.filter((x) => x.Kind === "Incentive").map((x) => ({
      HeadCode: x.DocumentNo || `INC-${x.SourceId}`, HeadName: `${x.IncentiveType === "Other" ? "Incentive" : `${x.IncentiveType} incentive`}${x.DocumentNo ? ` (${x.DocumentNo})` : ""}`, Amount: x.Amount,
    })),
  ];
}
const total = (priced) => money(priced.reduce((t, x) => t + x.Amount, 0));

/** The run's month as Map employeeId → records (not priced yet). */
async function forRun(conn, run) {
  const { from, to } = employment.period(run);
  const map = new Map();
  for (const x of await records(conn, { from, to, runId: run.PayrollRunId })) map.set(x.EmployeeId, [...(map.get(x.EmployeeId) || []), x]);
  return map;
}

async function store(conn, runId, employeeId, priced) {
  for (const x of priced) {
    await conn.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId).input("K", sql.NVarChar(20), x.Kind).input("S", sql.Int, x.SourceId)
      .input("H", sql.Decimal(6, 2), x.Hours ?? null).input("Rt", sql.Decimal(18, 4), x.HourlyRate ?? null).input("M", sql.Decimal(4, 2), x.Multiplier ?? null).input("A", sql.Decimal(18, 2), x.Amount)
      .query("INSERT INTO dbo.PayrollRunExtra (PayrollRunId, EmployeeId, Kind, SourceId, Hours, HourlyRate, Multiplier, Amount) VALUES (@R, @E, @K, @S, @H, @Rt, @M, @A)");
  }
}

/** Refusal text when the record is already in an approved or locked payroll, else null. */
async function settledIn(conn, kind, sourceId) {
  if (!(await ready(conn))) return null;
  const r = (await conn.request().input("K", sql.NVarChar(20), kind).input("S", sql.Int, sourceId).query(`
    SELECT r.PeriodMonth, r.PeriodYear, r.Status FROM dbo.PayrollRunExtra x JOIN dbo.PayrollRun r ON r.PayrollRunId = x.PayrollRunId
    WHERE x.Kind = @K AND x.SourceId = @S AND r.Status IN (N'Approved', N'Locked')`)).recordset[0];
  return r ? `This ${kind.toLowerCase()} is in the ${r.Status.toLowerCase()} payroll of ${r.PeriodMonth}/${r.PeriodYear}, so it can't be changed.` : null;
}

/** SQL column "PaidIn" for the overtime / incentive lists: the payroll that pays the record. */
async function paidInColumn(conn, kind, idColumn) {
  return (await ready(conn))
    ? `(SELECT CONCAT(RIGHT(CONCAT('0', r.PeriodMonth), 2), '/', r.PeriodYear, ' (', r.Status, ')') FROM dbo.PayrollRunExtra px JOIN dbo.PayrollRun r ON r.PayrollRunId = px.PayrollRunId WHERE px.Kind = N'${kind}' AND px.SourceId = ${idColumn}) AS PaidIn`
    : "CAST(NULL AS NVARCHAR(40)) AS PaidIn";
}

module.exports = { ready, records, price, lines, total, forRun, store, settledIn, paidInColumn };
