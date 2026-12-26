"use strict";
/**
 * Employee loans and salary advances (migration 788), without interest.
 * Each payroll run recovers one installment (or what is left) from the month recovery starts, unless paused. The
 * recovery is planned when the run is processed and counts as paid back once the run is locked.
 */
const { sql } = require("../db");
const employment = require("./payrollEmployment");

class LoanError extends Error { constructor(m, s = 400) { super(m); this.status = s; } }
const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(s)) && ymd(s) === s;

let known = false;
async function ready(conn) {
  if (!known) known = !!(await conn.request().query("SELECT OBJECT_ID('dbo.EmployeeLoan', 'U') AS t")).recordset[0]?.t;
  return known;
}

/** Recoveries due in the run's month: Map employeeId → [{ LoanId, LoanType, Amount, Left }]. */
async function forRun(conn, run, employeeId = null) {
  const map = new Map();
  if (!(await ready(conn))) return map;
  const { from } = employment.period(run);
  // Left = not yet taken by direct payments or by the runs of other months, locked or not, so nothing is recovered twice.
  const rows = (await conn.request().input("F", sql.Date, from).input("M", sql.Int, run.PeriodMonth).input("Y", sql.Int, run.PeriodYear).input("E", sql.Int, employeeId).query(`
    SELECT l.LoanId, l.EmployeeId, l.LoanType, l.Installment, l.Amount - ISNULL(t.Taken, 0) AS LeftNow
    FROM dbo.EmployeeLoan l
    OUTER APPLY (SELECT SUM(r.Amount) AS Taken FROM dbo.EmployeeLoanRecovery r LEFT JOIN dbo.PayrollRun p ON p.PayrollRunId = r.PayrollRunId
      WHERE r.LoanId = l.LoanId AND (r.PayrollRunId IS NULL OR NOT (p.PeriodMonth = @M AND p.PeriodYear = @Y))) t
    WHERE l.Status = N'Approved' AND l.IsPaused = 0 AND l.RecoverFrom <= @F AND (@E IS NULL OR l.EmployeeId = @E)
      AND l.Amount - ISNULL(t.Taken, 0) > 0
    ORDER BY l.LoanId`)).recordset;
  for (const x of rows) {
    const Amount = money(Math.min(Number(x.Installment), Number(x.LeftNow)));
    map.set(x.EmployeeId, [...(map.get(x.EmployeeId) || []), { LoanId: x.LoanId, LoanType: x.LoanType, Amount, Left: money(Number(x.LeftNow) - Amount) }]);
  }
  return map;
}
const total = (list) => money((list || []).reduce((t, x) => t + x.Amount, 0));
const lineOf = (x) => ({ HeadCode: `LOAN-${x.LoanId}`, HeadName: `${x.LoanType === "Advance" ? "Salary advance" : "Loan"} recovery (no. ${x.LoanId}, ₹${x.Left.toLocaleString("en-IN")} left)`, Amount: x.Amount });

const SELECT = `
  SELECT l.LoanId, l.EmployeeId, e.EmployeeCode, e.EmployeeName, l.LoanType, l.Amount, l.GivenOn, l.RecoverFrom, l.Installment, l.Status, l.IsPaused, l.Remarks, l.DecidedByName, l.DecidedAt,
    ISNULL(t.Recovered, 0) AS Recovered, l.Amount - ISNULL(t.Recovered, 0) AS Outstanding, ISNULL(t.Planned, 0) AS Planned
  FROM dbo.EmployeeLoan l JOIN dbo.EmployeeMaster e ON e.EmployeeId = l.EmployeeId
  OUTER APPLY (SELECT SUM(CASE WHEN r.PayrollRunId IS NULL OR p.Status = N'Locked' THEN r.Amount ELSE 0 END) AS Recovered,
      SUM(CASE WHEN p.Status <> N'Locked' THEN r.Amount ELSE 0 END) AS Planned
    FROM dbo.EmployeeLoanRecovery r LEFT JOIN dbo.PayrollRun p ON p.PayrollRunId = r.PayrollRunId WHERE r.LoanId = l.LoanId) t`;
const list = async (pool) => (await pool.request().query(`${SELECT} ORDER BY l.LoanId DESC`)).recordset;

async function one(pool, id) {
  const loan = (await pool.request().input("Id", sql.Int, id).query(`${SELECT} WHERE l.LoanId = @Id`)).recordset[0];
  if (!loan) throw new LoanError("Loan not found", 404);
  const recoveries = (await pool.request().input("Id", sql.Int, id).query(`
    SELECT r.RecoveryId, r.Amount, r.OnDate, r.Note, r.CreatedByName, p.PeriodMonth, p.PeriodYear, p.Status AS RunStatus
    FROM dbo.EmployeeLoanRecovery r LEFT JOIN dbo.PayrollRun p ON p.PayrollRunId = r.PayrollRunId WHERE r.LoanId = @Id ORDER BY r.OnDate DESC, r.RecoveryId DESC`)).recordset;
  const history = (await pool.request().input("Id", sql.Int, id).query("SELECT LogId, Action, Note, ByName, At FROM dbo.EmployeeLoanLog WHERE LoanId = @Id ORDER BY LogId DESC")).recordset;
  return { ...loan, recoveries, history };
}

async function log(conn, id, action, user, note) {
  await conn.request().input("L", sql.Int, id).input("A", sql.NVarChar(30), action).input("N", sql.NVarChar(500), note ? String(note).slice(0, 500) : null)
    .input("U", sql.Int, user?.userId ?? null).input("B", sql.NVarChar(150), user?.name || user?.email || null)
    .query("INSERT INTO dbo.EmployeeLoanLog (LoanId, Action, Note, ByUserId, ByName) VALUES (@L, @A, @N, @U, @B)");
}

/** Holds the loan while it changes. Taken = everything recovered or planned by any run. */
async function inTx(pool, id, work) {
  const tx = pool.transaction(); await tx.begin();
  try {
    let loan = null;
    if (id) {
      loan = (await tx.request().input("Id", sql.Int, id).query(`
        SELECT l.*, ISNULL((SELECT SUM(r.Amount) FROM dbo.EmployeeLoanRecovery r WHERE r.LoanId = l.LoanId), 0) AS Taken
        FROM dbo.EmployeeLoan l WITH (UPDLOCK, HOLDLOCK) WHERE l.LoanId = @Id`)).recordset[0];
      if (!loan) throw new LoanError("Loan not found", 404);
    }
    const r = await work(tx, loan);
    await tx.commit();
    return r;
  } catch (e) { await tx.rollback().catch(() => {}); throw e; }
}

function read(b) {
  const v = { employeeId: Number(b.employeeId), type: b.loanType, amount: money(b.amount), installment: money(b.installment), givenOn: String(b.givenOn || ""), from: `${String(b.recoverFrom || "").slice(0, 7)}-01`, remarks: String(b.remarks ?? "").trim().slice(0, 500) || null };
  if (!Number.isInteger(v.employeeId) || v.employeeId <= 0) throw new LoanError("Choose the employee.");
  if (!["Loan", "Advance"].includes(v.type)) throw new LoanError("Choose loan or advance.");
  if (!(v.amount > 0)) throw new LoanError("Enter an amount greater than 0.");
  if (!(v.installment > 0) || v.installment > v.amount) throw new LoanError("The monthly installment must be more than 0 and not more than the amount.");
  if (!isDate(v.givenOn)) throw new LoanError("Enter the date it was given.");
  if (!isDate(v.from)) throw new LoanError("Choose the month recovery starts.");
  if (v.from < `${v.givenOn.slice(0, 7)}-01`) throw new LoanError("Recovery can't start before the money is given.");
  return v;
}
const bind = (rq, v) => rq.input("E", sql.Int, v.employeeId).input("T", sql.NVarChar(20), v.type).input("A", sql.Decimal(18, 2), v.amount).input("I", sql.Decimal(18, 2), v.installment)
  .input("G", sql.Date, v.givenOn).input("F", sql.Date, v.from).input("R", sql.NVarChar(500), v.remarks);
const summary = (v) => `₹${v.amount}, ₹${v.installment} a month from ${v.from.slice(0, 7)}`;

async function create(pool, body, user) {
  const v = read(body);
  return inTx(pool, null, async (tx) => {
    if (!(await tx.request().input("E", sql.Int, v.employeeId).query("SELECT 1 AS x FROM dbo.EmployeeMaster WHERE EmployeeId = @E")).recordset.length) throw new LoanError("Employee not found", 404);
    const id = (await bind(tx.request(), v).input("U", sql.Int, user?.userId ?? null).query(`
      INSERT INTO dbo.EmployeeLoan (EmployeeId, LoanType, Amount, Installment, GivenOn, RecoverFrom, Remarks, CreatedBy) OUTPUT INSERTED.LoanId VALUES (@E, @T, @A, @I, @G, @F, @R, @U)`)).recordset[0].LoanId;
    await log(tx, id, "Created", user, summary(v));
    return { id, message: "Saved. It is recovered from salary once approved." };
  });
}

/** Before approval everything can change; an approved loan is fixed except for how it is recovered. */
async function update(pool, id, body, user) {
  return inTx(pool, id, async (tx, loan) => {
    if (loan.Status !== "Approved") {
      const v = read(body);
      await bind(tx.request(), v).input("Id", sql.Int, id).query(`
        UPDATE dbo.EmployeeLoan SET EmployeeId = @E, LoanType = @T, Amount = @A, Installment = @I, GivenOn = @G, RecoverFrom = @F, Remarks = @R,
          Status = N'Pending', DecidedBy = NULL, DecidedByName = NULL, DecidedAt = NULL WHERE LoanId = @Id`);
      await log(tx, id, "Changed", user, summary(v));
      return { message: "Saved" };
    }
    const why = String(body.reason ?? "").trim();
    if (!why) throw new LoanError("Write why the recovery changes.");
    const inst = body.installment == null ? money(loan.Installment) : money(body.installment);
    const paused = body.isPaused == null ? !!loan.IsPaused : !!body.isPaused;
    if (!(inst > 0) || inst > Number(loan.Amount)) throw new LoanError("The monthly installment must be more than 0 and not more than the amount.");
    await tx.request().input("Id", sql.Int, id).input("I", sql.Decimal(18, 2), inst).input("P", sql.Bit, paused ? 1 : 0).query("UPDATE dbo.EmployeeLoan SET Installment = @I, IsPaused = @P WHERE LoanId = @Id");
    await log(tx, id, "Recovery changed", user, `₹${Number(loan.Installment)}${loan.IsPaused ? " (paused)" : ""} → ₹${inst}${paused ? " (paused)" : ""}: ${why}`);
    return { message: "Recovery changed. Process the open payroll run again to use it." };
  });
}

async function decide(pool, id, body, user) {
  const status = body.action === "approve" ? "Approved" : body.action === "reject" ? "Rejected" : null;
  if (!status) throw new LoanError("Choose approve or reject.");
  const note = String(body.note ?? "").trim();
  if (status === "Rejected" && !note) throw new LoanError("Write why it is rejected.");
  return inTx(pool, id, async (tx, loan) => {
    if (loan.Status !== "Pending") throw new LoanError(`This is already ${loan.Status.toLowerCase()}.`, 409);
    await tx.request().input("Id", sql.Int, id).input("S", sql.NVarChar(20), status).input("U", sql.Int, user?.userId ?? null).input("N", sql.NVarChar(150), user?.name || user?.email || null)
      .query("UPDATE dbo.EmployeeLoan SET Status = @S, DecidedBy = @U, DecidedByName = @N, DecidedAt = SYSUTCDATETIME() WHERE LoanId = @Id");
    await log(tx, id, status, user, note);
    return { message: status };
  });
}

/** Money the employee paid back directly, outside payroll. */
async function repay(pool, id, body, user) {
  const amount = money(body.amount), onDate = String(body.onDate || ""), note = String(body.note ?? "").trim();
  if (!(amount > 0)) throw new LoanError("Enter an amount greater than 0.");
  if (!isDate(onDate) || onDate > istToday()) throw new LoanError("Enter the date it was paid back, not in the future.");
  if (!note) throw new LoanError("Write how it was paid back (cash, UPI reference…).");
  return inTx(pool, id, async (tx, loan) => {
    if (loan.Status !== "Approved") throw new LoanError("Only an approved loan can be paid back.");
    const left = money(Number(loan.Amount) - Number(loan.Taken));
    if (amount > left) throw new LoanError(`Only ₹${left} is left, counting what open payroll runs will deduct.`);
    await tx.request().input("L", sql.Int, id).input("A", sql.Decimal(18, 2), amount).input("D", sql.Date, onDate).input("N", sql.NVarChar(500), note.slice(0, 500)).input("U", sql.Int, user?.userId ?? null).input("B", sql.NVarChar(150), user?.name || user?.email || null)
      .query("INSERT INTO dbo.EmployeeLoanRecovery (LoanId, Amount, OnDate, Note, CreatedBy, CreatedByName) VALUES (@L, @A, @D, @N, @U, @B)");
    await log(tx, id, "Paid back", user, `₹${amount}: ${note}`);
    return { message: `₹${amount} recorded` };
  });
}

async function remove(pool, id) {
  return inTx(pool, id, async (tx, loan) => {
    if (loan.Status === "Approved") throw new LoanError("An approved loan can't be deleted. Pause its recovery instead.");
    await tx.request().input("Id", sql.Int, id).query("DELETE FROM dbo.EmployeeLoanLog WHERE LoanId = @Id; DELETE FROM dbo.EmployeeLoan WHERE LoanId = @Id");
    return { message: "Deleted" };
  });
}

/** Plans the run's recoveries (called while it is processed). */
async function store(conn, run, items, user) {
  for (const x of items) {
    await conn.request().input("L", sql.Int, x.LoanId).input("R", sql.Int, run.PayrollRunId).input("A", sql.Decimal(18, 2), x.Amount).input("D", sql.Date, employment.period(run).to).input("U", sql.Int, user?.userId ?? null)
      .query("INSERT INTO dbo.EmployeeLoanRecovery (LoanId, PayrollRunId, Amount, OnDate, CreatedBy) VALUES (@L, @R, @A, @D, @U)");
  }
}

module.exports = { ready, forRun, total, lineOf, store, list, one, create, update, decide, repay, remove, LoanError, istToday, isDate };
