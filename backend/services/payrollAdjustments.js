"use strict";
/**
 * Manual earnings and deductions in an open payroll run, and supplementary runs (migration 791).
 * A supplementary run belongs to a locked regular run and pays, for the same month:
 *   - a missed employee's salary (Kind Salary), worked out like any other;
 *   - overtime and incentives approved after the month was locked;
 *   - earnings or deductions HR adds with a reason.
 * The last two are "top-ups": they never count as the month's salary, so nothing is deducted or recovered from them again.
 */
const { sql } = require("../db");
const deductions = require("./payrollDeductions");
const employment = require("./payrollEmployment");

const Err = deductions.DeductionError;
const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

let known = false;
async function ready(conn) {
  if (!known) known = !!(await conn.request().query("SELECT COL_LENGTH('dbo.PayrollRunEmployee', 'IsTopUp') AS c")).recordset[0]?.c;
  return known;
}

async function runOf(conn, id) {
  const r = (await conn.request().input("Id", sql.Int, id).query("SELECT PayrollRunId, CompanyId, PeriodMonth, PeriodYear, Status, RunType, ParentRunId FROM dbo.PayrollRun WHERE PayrollRunId = @Id")).recordset[0];
  if (!r) throw new Err("Payroll run not found", 404);
  return r;
}
const needs = async (conn) => { if (!(await ready(conn))) throw new Err("This isn't set up on the server yet (migration 791).", 503); };

/** Employees whose salary for the month is in a run already: Map id → { FullMonthGross, EmployeeName }. */
async function paidInMonth(conn, run) {
  const rows = (await conn.request().input("M", sql.Int, run.PeriodMonth).input("Y", sql.Int, run.PeriodYear).input("R", sql.Int, run.PayrollRunId).query(`
    SELECT pre.EmployeeId, e.EmployeeName, ISNULL(pre.FullMonthGross, pre.GrossSalary) AS FullMonthGross, r.Status, r.PayrollRunId FROM dbo.PayrollRunEmployee pre
    JOIN dbo.PayrollRun r ON r.PayrollRunId = pre.PayrollRunId JOIN dbo.EmployeeMaster e ON e.EmployeeId = pre.EmployeeId
    WHERE r.PeriodMonth = @M AND r.PeriodYear = @Y AND pre.IsTopUp = 0 AND r.PayrollRunId <> @R`)).recordset;
  return new Map(rows.map((x) => [x.EmployeeId, x]));
}

async function list(conn, runId) {
  if (!(await ready(conn))) return [];
  return (await conn.request().input("R", sql.Int, runId).query(`
    SELECT a.AdjustmentId, a.EmployeeId, e.EmployeeName, e.EmployeeCode, a.Kind, a.Title, a.Amount, a.Reason, a.CreatedByName, a.CreatedAt
    FROM dbo.PayrollRunAdjustment a JOIN dbo.EmployeeMaster e ON e.EmployeeId = a.EmployeeId WHERE a.PayrollRunId = @R ORDER BY a.AdjustmentId`)).recordset;
}

/** The Adjustments window: what is added, and who can be chosen. */
async function view(pool, runId) {
  await needs(pool);
  const run = await runOf(pool, runId);
  const extra = run.RunType === "Supplementary";
  const paid = await paidInMonth(pool, run);
  const able = await employment.candidates(pool, run);
  const staff = extra ? [...paid.values()].filter((x) => x.PayrollRunId === run.ParentRunId).map((x) => ({ id: x.EmployeeId, name: x.EmployeeName }))
    : able.filter((e) => !paid.has(e.EmployeeId)).map((e) => ({ id: e.EmployeeId, name: e.EmployeeName }));
  const missed = extra ? able.filter((e) => !paid.has(e.EmployeeId) && employment.employment(run, e).include).map((e) => ({ id: e.EmployeeId, name: e.EmployeeName })) : [];
  return { runType: run.RunType, status: run.Status, items: await list(pool, runId), staff: staff.sort((a, b) => a.name.localeCompare(b.name)), missed };
}

/** An added or removed adjustment puts the run back to Draft, so its figures can't be approved without a new Process. */
async function change(pool, runId, user, work) {
  await needs(pool);
  const tx = pool.transaction(); await tx.begin();
  try {
    await deductions.holdRun(tx, runId);
    const note = await work(tx, await runOf(tx, runId));
    await tx.request().input("Id", sql.Int, runId).query("UPDATE dbo.PayrollRun SET Status = N'Draft' WHERE PayrollRunId = @Id");
    await require("./payrollApproval").log(tx, runId, "Adjusted", user, note);
    await tx.commit();
  } catch (e) { await tx.rollback().catch(() => {}); throw e; }
  return view(pool, runId);
}

async function add(pool, runId, body, user) {
  const employeeId = Number(body.employeeId), kind = body.kind, title = String(body.title ?? "").trim().slice(0, 100), reason = String(body.reason ?? "").trim().slice(0, 500);
  const amount = kind === "Salary" ? null : money(body.amount);
  if (!Number.isInteger(employeeId) || employeeId <= 0) throw new Err("Choose the employee.");
  if (!["Earning", "Deduction", "Salary"].includes(kind)) throw new Err("Choose earning or deduction.");
  if (kind !== "Salary" && !title) throw new Err("Write what it is for. It shows on the payslip.");
  if (kind !== "Salary" && !(amount > 0)) throw new Err("Enter an amount greater than 0.");
  if (!reason) throw new Err("Write the reason.");
  return change(pool, runId, user, async (tx, run) => {
    const paid = (await paidInMonth(tx, run)).get(employeeId);
    const items = await list(tx, runId);
    if (kind === "Salary") {
      if (run.RunType !== "Supplementary") throw new Err("Only a supplementary run adds a missed employee. Here, Process finds everyone.");
      if (paid) throw new Err("This employee's salary for the month is already in a payroll run.");
      if (items.some((i) => i.EmployeeId === employeeId && i.Kind === "Salary")) throw new Err("This employee is already added.", 409);
      if (!(await employment.candidates(tx, run)).some((e) => e.EmployeeId === employeeId)) throw new Err("This employee has no CTC or salary structure, or belongs to another company.");
    } else if (run.RunType === "Supplementary") {
      if (paid?.PayrollRunId !== run.ParentRunId && !items.some((i) => i.EmployeeId === employeeId && i.Kind === "Salary")) throw new Err("Choose someone paid in the locked payroll of this month, or add their salary first.");
    } else if (paid) throw new Err("This employee is paid in another payroll run of this month.");
    const e = (await tx.request().input("E", sql.Int, employeeId).query("SELECT EmployeeName FROM dbo.EmployeeMaster WHERE EmployeeId = @E")).recordset[0];
    if (!e) throw new Err("Employee not found", 404);
    await tx.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId).input("K", sql.NVarChar(20), kind).input("T", sql.NVarChar(100), title || "Salary of the month").input("A", sql.Decimal(18, 2), amount).input("W", sql.NVarChar(500), reason)
      .input("U", sql.Int, user?.userId ?? null).input("N", sql.NVarChar(150), user?.name || user?.email || null)
      .query("INSERT INTO dbo.PayrollRunAdjustment (PayrollRunId, EmployeeId, Kind, Title, Amount, Reason, CreatedBy, CreatedByName) VALUES (@R, @E, @K, @T, @A, @W, @U, @N)");
    return `Added for ${e.EmployeeName}: ${kind === "Salary" ? "salary of the month" : `${kind.toLowerCase()} ${title} ₹${amount}`} (${reason})`;
  });
}

const remove = (pool, runId, adjustmentId, user) => change(pool, runId, user, async (tx) => {
  const a = (await list(tx, runId)).find((x) => x.AdjustmentId === adjustmentId);
  if (!a) throw new Err("Adjustment not found", 404);
  await tx.request().input("Id", sql.Int, adjustmentId).query("DELETE FROM dbo.PayrollRunAdjustment WHERE AdjustmentId = @Id");
  return `Removed for ${a.EmployeeName}: ${a.Title}${a.Amount == null ? "" : ` ₹${Number(a.Amount)}`}`;
});

async function createSupplementary(pool, parentId, user) {
  await needs(pool);
  const p = await runOf(pool, parentId);
  if (p.RunType !== "Regular" || p.Status !== "Locked") throw new Err("A supplementary run is made from a locked payroll run.");
  try {
    const id = (await pool.request().input("P", sql.Int, parentId).input("U", sql.Int, user?.userId ?? null).query(`
      INSERT INTO dbo.PayrollRun (CompanyId, PeriodMonth, PeriodYear, Status, PerDayBasis, WorkHoursPerDay, RunType, ParentRunId, CreatedBy, CreatedAt) OUTPUT INSERTED.PayrollRunId
      SELECT CompanyId, PeriodMonth, PeriodYear, N'Draft', PerDayBasis, WorkHoursPerDay, N'Supplementary', PayrollRunId, @U, SYSUTCDATETIME() FROM dbo.PayrollRun WHERE PayrollRunId = @P`)).recordset[0].PayrollRunId;
    return { id, message: "Supplementary run created. Add what to pay, then process it." };
  } catch (e) {
    if (e.number === 2601 || e.number === 2627) throw new Err("This payroll already has an open supplementary run. Finish or delete it first.", 409);
    throw e;
  }
}

/** Payslip lines and totals of an employee's adjustments. */
const lines = (items) => items.filter((i) => i.Kind !== "Salary").map((i) => ({ HeadCode: `ADJ-${i.AdjustmentId}`, HeadName: i.Title, Amount: money(i.Amount), type: i.Kind }));

/** Process result for an employee who only gets a top-up: no salary, only what is added to it. */
const topUp = (base) => ({
  topUp: true, emp: { EmployeeId: base.EmployeeId, EmployeeName: base.EmployeeName }, structure: { SalaryStructureId: null }, engineLines: [], found: [], work: { from: null, to: null }, ctc: null,
  calc: { lines: [], totals: { MonthlyCTC: null, GrossSalary: 0, TotalEmployeeDeduction: 0, NetSalary: 0, TotalEmployerContribution: 0, TotalCTC: 0, FullMonthGross: Number(base.FullMonthGross) } },
});

module.exports = { ready, paidInMonth, list, view, add, remove, createSupplementary, lines, topUp };
