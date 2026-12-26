"use strict";
/**
 * What an employee's salary was on any date, and what a month pays (migration 789).
 * Every salary figure (Payroll Run, Salary Calculation, month preview, arrears) is worked out here.
 *   An approved revision applies from its date. Before the first one the salary is what that revision replaced; with no
 *   revision it is the Employee Master's.
 *   A raise inside the month pays each part at its own rate (calendar days ÷ days in the month). Fixed deductions such
 *   as Professional Tax are taken once, not once per part.
 */
const { sql } = require("../db");
const { pickStructureVersion, calculateStructure, ctcMismatch } = require("../lib/formulaEngine");
const employment = require("./payrollEmployment");

const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const addDays = (s, n) => ymd(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000);
const daysIn = (from, to) => (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
const show = (s) => s.split("-").reverse().join("/");
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

let known = false;
async function ready(conn) {
  if (!known) known = !!(await conn.request().query("SELECT OBJECT_ID('dbo.EmployeeSalaryRevision', 'U') AS t")).recordset[0]?.t;
  return known;
}

/** Approved revisions, oldest first: Map employeeId → rows. */
async function revisions(conn, employeeId = null) {
  const map = new Map();
  if (!(await ready(conn))) return map;
  const rows = (await conn.request().input("E", sql.Int, employeeId).query(`
    SELECT RevisionId, EmployeeId, EffectiveFrom, OldCTC, OldFrequency, OldStructureCode, NewCTC, NewFrequency, NewStructureCode, DecidedAt
    FROM dbo.EmployeeSalaryRevision WHERE Status = N'Approved' AND (@E IS NULL OR EmployeeId = @E) ORDER BY EmployeeId, EffectiveFrom`)).recordset;
  for (const r of rows) map.set(r.EmployeeId, [...(map.get(r.EmployeeId) || []), { ...r, from: ymd(r.EffectiveFrom) }]);
  return map;
}

const of = (ctc, frequency, code) => ({ ctc: ctc == null ? null : Number(ctc), frequency, code });
function salaryOn(emp, revs, date) {
  const list = revs || [];
  const now = list.filter((r) => r.from <= date).at(-1);
  if (now) return of(now.NewCTC, now.NewFrequency, now.NewStructureCode);
  if (list.length) return of(list[0].OldCTC, list[0].OldFrequency, list[0].OldStructureCode);
  return of(emp.CTCAmount, emp.CTCFrequency, emp.SalaryStructureCode);
}
/** from..to cut where the salary changes. */
function parts(emp, revs, from, to) {
  const starts = [from, ...(revs || []).map((r) => r.from).filter((d) => d > from && d <= to)];
  return starts.map((s, i) => ({ from: s, to: starts[i + 1] ? addDays(starts[i + 1], -1) : to, ...salaryOn(emp, revs, s) }));
}

/** Loads structures once per calculation batch. */
function structures(conn) {
  const routes = require("../routes/salaryStructure");
  const versions = new Map(), lines = new Map();
  return async (code, date) => {
    if (!versions.has(code)) versions.set(code, (await conn.request().input("Code", sql.NVarChar(30), code).query(`${routes.HEADER_SELECT} WHERE s.Code = @Code`)).recordset);
    const structure = pickStructureVersion(versions.get(code), new Date(date));
    if (!structure) return null;
    const id = structure.SalaryStructureId;
    if (!lines.has(id)) {
      const rows = (await conn.request().input("Id", sql.Int, id).query(`${routes.LINES_SELECT} WHERE l.SalaryStructureId = @Id ORDER BY l.Sequence, l.LineId`)).recordset;
      lines.set(id, (await routes.buildEngineLines(conn, rows)).engineLines);
    }
    return { structure, engineLines: lines.get(id) };
  };
}

/** Adds up the parts of a month. A fixed deduction or contribution counts once, from the latest part that has it. */
function join(list) {
  if (list.length === 1) return { calc: list[0].calc, engineLines: list[0].engineLines };
  const heads = new Map(), flags = new Map();
  for (const p of list) for (const l of p.calc.lines) {
    const e = p.engineLines.find((x) => x.DeductionAdditionId === l.DeductionAdditionId);
    const once = l.HeadType === "Informational" || (l.HeadType !== "Earning" && e.CalculationType === "Fixed" && !e.IsBalancing);
    const had = heads.get(l.DeductionAdditionId);
    heads.set(l.DeductionAdditionId, { ...l, Amount: once || !had ? l.Amount : money(had.Amount + l.Amount) });
    flags.set(l.DeductionAdditionId, e);
  }
  const lines = [...heads.values()], flag = (l) => flags.get(l.DeductionAdditionId);
  const add = (pred) => money(lines.filter(pred).reduce((t, l) => t + l.Amount, 0));
  const cut = (l) => l.HeadType === "Deduction";
  const days = list.reduce((t, p) => t + p.days, 0);
  const average = (k) => money(list.reduce((t, p) => t + p.calc.totals[k] * p.days, 0) / days);
  const gross = add((l) => flag(l).IncludeInGross && !cut(l)), ded = add(cut);
  return {
    engineLines: [...flags.values()],
    calc: {
      valid: true, errors: [], lines,
      totals: {
        AnnualCTC: average("AnnualCTC"), MonthlyCTC: average("MonthlyCTC"), GrossSalary: gross, TotalEmployeeDeduction: ded, NetSalary: money(gross - ded),
        TotalEmployerContribution: add((l) => l.HeadType === "Employer Contribution"), TotalCTC: add((l) => flag(l).IncludeInCTC && !cut(l)),
        FullMonthGross: average("FullMonthGross"), CTCVariance: average("CTCVariance"),
      },
    },
  };
}

/**
 * The salary for from..to in a month of monthDays days (full: a whole month whatever the dates).
 * Returns { error } or { calc, engineLines, structure, ctc, mismatches, changes }.
 */
async function compute(find, emp, revs, { from, to, monthDays, structureOn, full = false }) {
  const list = [];
  for (const p of parts(emp, revs, from, to)) {
    if (p.ctc == null || !p.frequency) return { error: "Employee does not have a CTC configured" };
    if (!p.code) return { error: "Employee does not have a Salary Structure assigned" };
    const last = p.to === to;
    const found = await find(p.code, last ? structureOn : p.to);
    if (!found) return { error: `No active Salary Structure version found for code "${p.code}" as of ${show(ymd(last ? structureOn : p.to))}` };
    const days = daysIn(p.from, p.to);
    const calc = calculateStructure(found.engineLines, p.ctc, p.frequency, found.structure.CTCFrequency, { proration: full ? 1 : days / monthDays });
    if (!calc.valid) return { error: calc.errors.map((e) => e.message).join("; "), calc, structure: found.structure };
    list.push({ ...p, ...found, days, calc, mismatch: ctcMismatch(calc, found.structure.CTCFrequency) });
  }
  return { ...join(list), structure: list.at(-1).structure, ctc: list.at(-1).ctc, mismatches: list.map((p) => p.mismatch).filter(Boolean), changes: list.slice(1).map((p) => p.from) };
}

/** What a payroll month pays an employee. work = payrollEmployment's window. */
const forMonth = (find, emp, revs, run, work) => {
  const p = employment.period(run);
  return compute(find, emp, revs, { from: work.from, to: work.to, monthDays: p.monthDays, structureOn: p.to });
};

/**
 * Arrears an employee is owed in this run: for each earlier locked month that a later-approved revision reaches back to,
 * what the month should have paid less what it paid and less arrears already in other runs. Overtime and attendance
 * deductions of that month follow the new rate too. Returns [{ year, month, amount }], negative = to recover.
 */
async function arrears(conn, find, emp, revs, run) {
  if (!revs?.length || !(await employment.hasColumns(conn))) return [];
  const rows = (await conn.request().input("E", sql.Int, emp.EmployeeId).input("R", sql.Int, run.PayrollRunId ?? 0).input("K", sql.Int, run.PeriodYear * 12 + run.PeriodMonth).query(`
    SELECT r.PayrollRunId, r.PeriodYear, r.PeriodMonth, r.ProcessedAt, pre.FullMonthGross, pre.PaidFrom, pre.PaidTo,
      (SELECT SUM(CASE WHEN l.ComponentType = N'Deduction' THEN -l.Amount WHEN l.IncludeInGross = 1 THEN l.Amount ELSE 0 END) FROM dbo.PayrollRunEmployeeLines l WHERE l.PayrollRunEmployeeId = pre.PayrollRunEmployeeId AND l.DeductionAdditionId IS NOT NULL) AS Net,
      ISNULL((SELECT SUM(x.Amount) FROM dbo.PayrollRunExtra x WHERE x.PayrollRunId = r.PayrollRunId AND x.EmployeeId = pre.EmployeeId AND x.Kind = N'Overtime'), 0) AS Overtime,
      ISNULL((SELECT SUM(d.Amount) FROM dbo.PayrollRunDeduction d WHERE d.PayrollRunId = r.PayrollRunId AND d.EmployeeId = pre.EmployeeId AND d.Selected = 1 AND d.OverrideAmount IS NULL AND d.Category <> N'Other'), 0) AS Cut,
      ISNULL((SELECT SUM(a.Amount) FROM dbo.PayrollRunArrear a WHERE a.EmployeeId = pre.EmployeeId AND a.ForYear = r.PeriodYear AND a.ForMonth = r.PeriodMonth AND a.PayrollRunId <> @R), 0) AS Given
    FROM dbo.PayrollRunEmployee pre JOIN dbo.PayrollRun r ON r.PayrollRunId = pre.PayrollRunId
    WHERE pre.EmployeeId = @E AND r.Status = N'Locked'${(await require("./payrollAdjustments").ready(conn)) ? " AND pre.IsTopUp = 0" : ""} AND r.PeriodYear * 12 + r.PeriodMonth < @K ORDER BY r.PeriodYear, r.PeriodMonth`)).recordset;
  const out = [];
  for (const m of rows) {
    const p = employment.period(m);
    if (!revs.some((r) => r.from <= p.to && new Date(r.DecidedAt) > new Date(m.ProcessedAt))) continue;
    const now = await forMonth(find, emp, revs, m, { from: m.PaidFrom ? ymd(m.PaidFrom) : p.from, to: m.PaidTo ? ymd(m.PaidTo) : p.to });
    if (now.error) continue;
    const old = Number(m.FullMonthGross) || 0;
    const rate = old > 0 ? now.calc.totals.FullMonthGross / old - 1 : 0;
    const amount = money(now.calc.totals.NetSalary - Number(m.Net || 0) + (Number(m.Overtime) - Number(m.Cut)) * rate - Number(m.Given));
    if (Math.abs(amount) >= 1) out.push({ year: m.PeriodYear, month: m.PeriodMonth, amount });
  }
  return out;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const arrearLine = (a) => ({ HeadCode: `ARR-${a.year}-${a.month}`, HeadName: `${a.amount < 0 ? "Recovery of excess salary" : "Arrears"} for ${MONTHS[a.month - 1]} ${a.year}`, Amount: Math.abs(a.amount), type: a.amount < 0 ? "Deduction" : "Earning" });
async function storeArrears(conn, runId, employeeId, list) {
  for (const a of list) {
    await conn.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId).input("Y", sql.Int, a.year).input("M", sql.Int, a.month).input("A", sql.Decimal(18, 2), a.amount)
      .query("INSERT INTO dbo.PayrollRunArrear (PayrollRunId, EmployeeId, ForYear, ForMonth, Amount) VALUES (@R, @E, @Y, @M, @A)");
  }
}

/** Employee Master shows today's salary: approved revisions whose date has come are copied there. Returns how many changed. */
async function syncMaster(conn) {
  if (!(await ready(conn))) return 0;
  const n = (await conn.request().input("D", sql.Date, istToday()).query(`
    UPDATE e SET CTCAmount = r.NewCTC, CTCFrequency = r.NewFrequency, SalaryStructureCode = r.NewStructureCode, UpdatedBy = N'Salary revision', UpdatedAt = SYSDATETIME()
    FROM dbo.EmployeeMaster e CROSS APPLY (SELECT TOP 1 x.* FROM dbo.EmployeeSalaryRevision x WHERE x.EmployeeId = e.EmployeeId AND x.Status = N'Approved' AND x.EffectiveFrom <= @D ORDER BY x.EffectiveFrom DESC) r
    WHERE e.CTCAmount IS NULL OR e.CTCAmount <> r.NewCTC OR ISNULL(e.CTCFrequency, N'') <> r.NewFrequency OR ISNULL(e.SalaryStructureCode, N'') <> r.NewStructureCode`)).rowsAffected[0];
  if (n) await require("../redis").bumpCacheVersion("employee-master").catch(() => {});
  return n;
}
function startSync() {
  const run = () => syncMaster(require("../db").getPool()).catch((e) => console.warn("[salary-revision] sync:", e.message));
  run();
  setInterval(run, 30 * 60_000).unref();
}

/** Employee Master may set the first salary; once a revision exists or a salary has been paid, only a revision changes it. */
async function masterRefusal(conn, employeeId, body) {
  if (!(await ready(conn))) return null;
  const e = (await conn.request().input("E", sql.Int, employeeId).query(`
    SELECT CTCAmount, CTCFrequency, SalaryStructureCode,
      CASE WHEN EXISTS (SELECT 1 FROM dbo.EmployeeSalaryRevision r WHERE r.EmployeeId = @E AND r.Status IN (N'Pending', N'Approved'))
        OR EXISTS (SELECT 1 FROM dbo.PayrollRunEmployee p JOIN dbo.PayrollRun r ON r.PayrollRunId = p.PayrollRunId WHERE p.EmployeeId = @E AND r.Status = N'Locked') THEN 1 ELSE 0 END AS Fixed
    FROM dbo.EmployeeMaster WHERE EmployeeId = @E`)).recordset[0];
  if (!e?.Fixed) return null;
  const amount = body.CTCAmount === "" || body.CTCAmount == null ? null : money(body.CTCAmount);
  const same = amount === (e.CTCAmount == null ? null : money(e.CTCAmount)) && (body.CTCFrequency || null) === (e.CTCFrequency || null) && (body.SalaryStructureCode || null) === (e.SalaryStructureCode || null);
  return same ? null : "This employee's salary has already been paid or revised, so the CTC and salary structure can't be changed here. Use HR and Payroll › Salary Revisions.";
}

module.exports = { ready, revisions, salaryOn, parts, structures, compute, forMonth, arrears, arrearLine, storeArrears, syncMaster, startSync, masterRefusal, istToday, ymd, addDays, show };
