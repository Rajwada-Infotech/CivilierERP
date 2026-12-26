"use strict";
/**
 * Checks on a processed payroll run, and Approve / Send back (migration 787).
 * level "stop": the run can't be approved until it is corrected. level "check": the approver decides.
 */
const { sql } = require("../db");
const employment = require("./payrollEmployment");
const deductions = require("./payrollDeductions");
const extras = require("./payrollExtras");
const loans = require("./employeeLoans");
const salary = require("./salaryHistory");
const hrSettings = require("./hrSettings");

const Err = deductions.DeductionError;
const rupees = (n) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

async function log(conn, runId, action, user, note) {
  if (!(await extras.ready(conn))) return;
  await conn.request().input("R", sql.Int, runId).input("A", sql.NVarChar(20), action).input("N", sql.NVarChar(500), note ? String(note).slice(0, 500) : null)
    .input("U", sql.Int, user?.userId ?? null).input("B", sql.NVarChar(150), user?.name || user?.email || null)
    .query("INSERT INTO dbo.PayrollRunLog (PayrollRunId, Action, Note, ByUserId, ByName) VALUES (@R, @A, @N, @U, @B)");
}
const history = async (conn, runId) => (await extras.ready(conn))
  ? (await conn.request().input("R", sql.Int, runId).query("SELECT LogId, Action, Note, ByName, At FROM dbo.PayrollRunLog WHERE PayrollRunId = @R ORDER BY LogId DESC")).recordset : [];

/** Everything to look at before approving. Runs one query at a time, so it also works inside a transaction. */
async function checks(conn, runId) {
  const run = await deductions.loadRun(conn, runId);
  const { from, to } = employment.period(run);
  const out = [];
  const q = async (text) => (await conn.request().input("R", sql.Int, runId).input("C", sql.Int, run.CompanyId || null).input("F", sql.Date, from).input("T", sql.Date, to).query(text)).recordset;
  const add = (level, title, rows, line) => { if (rows.length) out.push({ level, title, count: rows.length, lines: rows.map(line) }); };
  const who = (x) => x.EmployeeName;

  const topUps = await require("./payrollAdjustments").ready(conn);
  const staff = await q(`
    SELECT pre.EmployeeId, e.EmployeeName, pre.CTCUsed, e.CTCAmount, e.CTCFrequency, e.SalaryStructureCode, ${(await employment.hasColumns(conn)) ? "pre.PaidTo" : "NULL AS PaidTo"}, pre.MonthlyCTCUsed, pre.TotalCTC, pre.GrossSalary, pre.NetSalary, ${(await employment.hasColumns(conn)) ? "pre.FullMonthGross" : "NULL AS FullMonthGross"}, ${topUps ? "pre.IsTopUp" : "0 AS IsTopUp"}, e.BankAccountNumber
    FROM dbo.PayrollRunEmployee pre JOIN dbo.EmployeeMaster e ON e.EmployeeId = pre.EmployeeId WHERE pre.PayrollRunId = @R ORDER BY e.EmployeeName`);
  const salaried = staff.filter((s) => !s.IsTopUp); // rows that pay the month's salary, not only a top-up
  const byId = new Map(staff.map((s) => [s.EmployeeId, s]));
  if (!staff.length) out.push({ level: "stop", title: "Nobody is paid in this run", count: 0, lines: [] });
  add("stop", "Net pay is below zero", staff.filter((s) => Number(s.NetSalary) < 0), (s) => `${who(s)}: ${rupees(s.NetSalary)}`);
  const revs = await salary.revisions(conn);
  const ctcNow = (s) => salary.salaryOn(s, revs.get(s.EmployeeId), s.PaidTo ? salary.ymd(s.PaidTo) : to).ctc ?? 0;
  const late = (s) => (revs.get(s.EmployeeId) || []).some((r) => r.from <= to && run.ProcessedAt && new Date(r.DecidedAt) > new Date(run.ProcessedAt));
  add("stop", "Salary changed after Process — process again", salaried.filter((s) => Number(s.CTCUsed) !== ctcNow(s) || late(s)), (s) => `${who(s)}: paid on ${rupees(s.CTCUsed)}, now ${rupees(ctcNow(s))}`);
  if (await salary.ready(conn)) {
    const find = salary.structures(conn), wrong = [];
    const stored = new Map();
    for (const x of await q("SELECT EmployeeId, ForYear, ForMonth, Amount FROM dbo.PayrollRunArrear WHERE PayrollRunId = @R")) stored.set(x.EmployeeId, [...(stored.get(x.EmployeeId) || []), { year: x.ForYear, month: x.ForMonth, amount: Number(x.Amount) }]);
    const key = (l) => l.map((a) => `${a.year}-${a.month}:${a.amount.toFixed(2)}`).sort().join();
    for (const s of salaried) if (!late(s) && (revs.has(s.EmployeeId) || stored.has(s.EmployeeId)) && key(await salary.arrears(conn, find, s, revs.get(s.EmployeeId), run)) !== key(stored.get(s.EmployeeId) || [])) wrong.push(s);
    add("stop", "Arrears changed after Process — process again", wrong, who);
    add("check", "Salary revisions waiting for approval — not paid", await q("SELECT e.EmployeeName, v.EffectiveFrom FROM dbo.EmployeeSalaryRevision v JOIN dbo.EmployeeMaster e ON e.EmployeeId = v.EmployeeId JOIN dbo.PayrollRunEmployee p ON p.PayrollRunId = @R AND p.EmployeeId = v.EmployeeId WHERE v.Status = N'Pending' AND v.EffectiveFrom <= @T"), (x) => `${x.EmployeeName}: from ${salary.show(salary.ymd(x.EffectiveFrom))}`);
  }

  if (await extras.ready(conn)) {
    // Overtime and incentives as they are now against what the run pays.
    const now = await extras.forRun(conn, run);
    const paid = new Map();
    for (const x of await q("SELECT EmployeeId, Kind, SourceId, Amount FROM dbo.PayrollRunExtra WHERE PayrollRunId = @R")) paid.set(`${x.Kind}-${x.SourceId}`, x);
    const changed = new Set();
    for (const s of staff) {
      const rates = deductions.rates(run, Number(s.FullMonthGross ?? s.GrossSalary));
      for (const x of now.get(s.EmployeeId) || []) {
        const k = `${x.Kind}-${x.SourceId}`, p = paid.get(k);
        if (!p || p.EmployeeId !== s.EmployeeId || Math.abs(Number(p.Amount) - extras.price(run, rates, x).Amount) > 0.01) changed.add(s.EmployeeId);
        paid.delete(k);
      }
    }
    for (const x of paid.values()) changed.add(x.EmployeeId); // no longer approved, or moved to another month
    add("stop", "Overtime or incentives changed after Process — process again", [...changed].map((i) => byId.get(i)).filter(Boolean), who);

    const names = new Map((await q("SELECT EmployeeId, EmployeeName FROM dbo.EmployeeMaster")).map((x) => [x.EmployeeId, x.EmployeeName]));
    const mine = (rows) => rows.filter((x) => byId.has(x.EmployeeId));
    const say = (x) => `${names.get(x.EmployeeId)}: ${x.Kind === "Overtime" ? `${Number(x.Hours)} h overtime` : `${rupees(x.Amount)} incentive`} on ${new Date(x.OnDate).toISOString().slice(0, 10).split("-").reverse().join("/")}`;
    add("check", "Overtime or incentives waiting for approval — not paid", mine(await extras.records(conn, { from, to, runId, status: "Pending" })), say);
    const back = new Date(Date.UTC(run.PeriodYear, run.PeriodMonth - 4, 1)).toISOString().slice(0, 10);
    const before = new Date(Date.parse(from) - 86400000).toISOString().slice(0, 10);
    add("check", "Approved in the last 3 months but in no payroll — not paid", mine(await extras.records(conn, { from: back, to: before, runId })), say);
  }

  if (await loans.ready(conn)) {
    const now = await loans.forRun(conn, run);
    const planned = new Map();
    for (const x of await q("SELECT l.EmployeeId, r.LoanId, r.Amount FROM dbo.EmployeeLoanRecovery r JOIN dbo.EmployeeLoan l ON l.LoanId = r.LoanId WHERE r.PayrollRunId = @R")) planned.set(x.LoanId, x);
    const key = (list) => list.map((x) => `${x.LoanId}:${Number(x.Amount).toFixed(2)}`).sort().join();
    add("stop", "Loan or advance recovery changed after Process — process again",
      salaried.filter((s) => key(now.get(s.EmployeeId) || []) !== key([...planned.values()].filter((x) => x.EmployeeId === s.EmployeeId))), who);
    add("check", "Leaving this month with a loan or advance still to recover",
      (await employment.hasColumns(conn)) ? await q(`SELECT e.EmployeeName, SUM(l.Amount - ISNULL(t.Taken, 0)) AS Remaining FROM dbo.PayrollRunEmployee p JOIN dbo.EmployeeMaster e ON e.EmployeeId = p.EmployeeId
        JOIN dbo.EmployeeLoan l ON l.EmployeeId = p.EmployeeId AND l.Status = N'Approved' OUTER APPLY (SELECT SUM(r.Amount) AS Taken FROM dbo.EmployeeLoanRecovery r WHERE r.LoanId = l.LoanId) t
        WHERE p.PayrollRunId = @R AND p.PaidTo < @T AND l.Amount > ISNULL(t.Taken, 0) GROUP BY e.EmployeeName`) : [], (x) => `${x.EmployeeName}: ${rupees(x.Remaining)}`);
  }

  if (await deductions.ready(conn)) {
    const s = await deductions.runSummary(conn, runId);
    add("check", "Attendance deductions found but not applied", s.categories.filter((c) => c.employees), (c) => `${deductions.LABELS[c.category]}: ${c.employees} employee(s), ${rupees(c.amount)}`);
  }
  const pending = [];
  pending.push(...await q(`SELECT e.EmployeeName, N'leave' AS What, COUNT(*) AS N FROM dbo.LeaveRecord l JOIN dbo.PayrollRunEmployee p ON p.PayrollRunId = @R AND p.EmployeeId = l.EmployeeId JOIN dbo.EmployeeMaster e ON e.EmployeeId = l.EmployeeId
    WHERE l.IsActive = 1 AND l.Status = N'Pending' AND l.FromDate <= @T AND l.ToDate >= @F GROUP BY e.EmployeeName`));
  for (const [table, what, dateSql] of [["AttendanceCorrectionRequest", "attendance correction", "x.AttendanceDate"], ["AttendancePunchOutRequest", "punch-out request", "(SELECT a.AttendanceDate FROM dbo.EmployeeAttendance a WHERE a.AttendanceId = x.AttendanceId)"]]) {
    if (!(await q(`SELECT OBJECT_ID('dbo.${table}', 'U') AS t`))[0]?.t) continue;
    pending.push(...await q(`SELECT e.EmployeeName, N'${what}' AS What, COUNT(*) AS N FROM (SELECT x.EmployeeId, ${dateSql} AS D FROM dbo.${table} x WHERE x.Status = N'Pending') y
      JOIN dbo.PayrollRunEmployee p ON p.PayrollRunId = @R AND p.EmployeeId = y.EmployeeId JOIN dbo.EmployeeMaster e ON e.EmployeeId = y.EmployeeId WHERE y.D BETWEEN @F AND @T GROUP BY e.EmployeeName`));
  }
  add("check", "Requests still waiting for HR", pending, (x) => `${x.EmployeeName}: ${x.N} ${x.What}`);
  add("check", "Active employees not paid in this month", await q(`
    SELECT e.EmployeeName, e.CTCAmount, e.SalaryStructureCode FROM dbo.EmployeeMaster e
    WHERE e.IsActive = 1 AND (@C IS NULL OR e.CompanyId = @C) AND (e.JoiningDate IS NULL OR e.JoiningDate <= @T)
      AND NOT EXISTS (SELECT 1 FROM dbo.PayrollRunEmployee p JOIN dbo.PayrollRun r ON r.PayrollRunId = p.PayrollRunId WHERE p.EmployeeId = e.EmployeeId AND r.PeriodMonth = ${Number(run.PeriodMonth)} AND r.PeriodYear = ${Number(run.PeriodYear)}${topUps ? " AND p.IsTopUp = 0" : ""})
    ORDER BY e.EmployeeName`), (x) => `${x.EmployeeName}: ${x.CTCAmount == null ? "no CTC" : !x.SalaryStructureCode ? "no salary structure" : "left out by Process"}`);
  add("check", "Salary adds up to more than the CTC", staff.filter((s) => Number(s.TotalCTC) > Number(s.MonthlyCTCUsed) + 1), (s) => `${who(s)}: ${rupees(s.TotalCTC)} against ${rupees(s.MonthlyCTCUsed)}`);
  add("check", "No bank account number", staff.filter((s) => !String(s.BankAccountNumber || "").trim()), who);
  // Attendance is counted when the run is processed: a run processed before the month ended misses the days after it.
  const processedOn = run.ProcessedAt ? new Date(new Date(run.ProcessedAt).getTime() + 330 * 60000).toISOString().slice(0, 10) : null;
  if (to >= istToday()) out.push({ level: "check", title: "The month isn't over yet — later attendance won't be counted", count: 0, lines: [] });
  else if (processedOn && processedOn <= to) out.push({ level: "stop", title: `Processed on ${processedOn.split("-").reverse().join("/")}, before the month ended — process again to count all attendance`, count: 0, lines: [] });
  return { status: run.Status, checks: out.sort((a, b) => (a.level === b.level ? 0 : a.level === "stop" ? -1 : 1)) };
}

async function inTx(pool, runId, work) {
  const tx = pool.transaction(); await tx.begin();
  try {
    const run = (await tx.request().input("Id", sql.Int, runId).query("SELECT Status, ProcessedBy FROM dbo.PayrollRun WITH (UPDLOCK, HOLDLOCK) WHERE PayrollRunId = @Id")).recordset[0];
    if (!run) throw new Err("Payroll run not found", 404);
    const r = await work(tx, run);
    await tx.commit();
    return r;
  } catch (e) { await tx.rollback().catch(() => {}); throw e; }
}
const needs = async (pool) => { if (!(await extras.ready(pool))) throw new Err("Payroll approval isn't set up on the server yet (migration 787).", 503); };

async function approve(pool, runId, body, user) {
  await needs(pool);
  await hrSettings.refresh(pool);
  return inTx(pool, runId, async (tx, run) => {
    if (run.Status !== "Processed") throw new Err(run.Status === "Draft" ? "Process the payroll run first." : `This payroll run is already ${run.Status.toLowerCase()}.`);
    if (hrSettings.get("payrollSecondPerson") && run.ProcessedBy != null && run.ProcessedBy === user?.userId) throw new Err("You processed this payroll, so someone else has to approve it.", 403);
    const stops = (await checks(tx, runId)).checks.filter((c) => c.level === "stop");
    if (stops.length) throw new Err(`Can't approve yet: ${stops.map((s) => s.title).join("; ")}.`, 409);
    await tx.request().input("Id", sql.Int, runId).input("U", sql.Int, user?.userId ?? null).input("N", sql.NVarChar(150), user?.name || user?.email || null)
      .query("UPDATE dbo.PayrollRun SET Status = N'Approved', ApprovedBy = @U, ApprovedByName = @N, ApprovedAt = SYSUTCDATETIME() WHERE PayrollRunId = @Id");
    await log(tx, runId, "Approved", user, body?.note);
    return { message: "Payroll run approved" };
  });
}

async function sendBack(pool, runId, body, user) {
  await needs(pool);
  const reason = String(body?.reason ?? "").trim();
  if (!reason) throw new Err("Write why it is sent back.");
  return inTx(pool, runId, async (tx, run) => {
    if (run.Status !== "Approved") throw new Err("Only an approved payroll run can be sent back.");
    await tx.request().input("Id", sql.Int, runId).query("UPDATE dbo.PayrollRun SET Status = N'Processed', ApprovedBy = NULL, ApprovedByName = NULL, ApprovedAt = NULL WHERE PayrollRunId = @Id");
    await log(tx, runId, "SentBack", user, reason);
    return { message: "Payroll run sent back" };
  });
}

/** Final: payslips go to employees, and the incentives it pays become Paid. */
async function lock(pool, runId, user) {
  const approval = await extras.ready(pool);
  return inTx(pool, runId, async (tx, run) => {
    const need = approval ? "Approved" : "Processed";
    if (run.Status !== need) throw new Err(run.Status === "Locked" ? "This payroll run is already locked." : approval ? "The payroll run must be approved before it can be locked." : "Only a processed payroll run can be locked — process it first.");
    await tx.request().input("Id", sql.Int, runId).query("UPDATE dbo.PayrollRun SET Status = N'Locked' WHERE PayrollRunId = @Id");
    if (approval) {
      await tx.request().input("Id", sql.Int, runId).input("U", sql.Int, user?.userId ?? null).query(`
        UPDATE i SET Status = N'Paid', UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() FROM dbo.IncentiveRecord i
        JOIN dbo.PayrollRunExtra x ON x.Kind = N'Incentive' AND x.SourceId = i.IncentiveId WHERE x.PayrollRunId = @Id`);
      await log(tx, runId, "Locked", user);
    }
    return { message: "Payroll run locked" };
  });
}

module.exports = { checks, approve, sendBack, lock, log, history };
