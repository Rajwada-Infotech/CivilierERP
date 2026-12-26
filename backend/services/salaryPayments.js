"use strict";
/**
 * Salary payments against locked payroll runs (migration 788). Recording a payment here does not move money or post to
 * accounts. A payment that failed or was wrong is reversed with a reason, and the amount is due again.
 */
const { sql } = require("../db");
const { istToday, isDate } = require("./employeeLoans");

class PaymentError extends Error { constructor(m, s = 400) { super(m); this.status = s; } }
const METHODS = ["Bank transfer", "NEFT", "RTGS", "IMPS", "UPI", "Cheque", "Cash"];
const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

let known = false;
async function ready(conn) {
  if (!known) known = !!(await conn.request().query("SELECT OBJECT_ID('dbo.SalaryPayment', 'U') AS t")).recordset[0]?.t;
  return known;
}
const PAID = "SELECT EmployeeId, PayrollRunId, SUM(Amount) AS Paid FROM dbo.SalaryPayment WHERE ReversedAt IS NULL GROUP BY EmployeeId, PayrollRunId";

const type = async (conn) => ((await require("./payrollAdjustments").ready(conn)) ? "r.RunType" : "N'Regular'");

/** Locked runs with what is paid and still due. */
async function runs(pool) {
  return (await pool.request().query(`
    SELECT r.PayrollRunId, c.name AS CompanyName, r.PeriodMonth, r.PeriodYear, ${await type(pool)} AS RunType, COUNT(pre.EmployeeId) AS Employees, ISNULL(SUM(pre.NetSalary), 0) AS Net, ISNULL(SUM(p.Paid), 0) AS Paid,
      SUM(CASE WHEN pre.NetSalary > ISNULL(p.Paid, 0) THEN 1 ELSE 0 END) AS Waiting
    FROM dbo.PayrollRun r LEFT JOIN dbo.enterprise c ON c.id = r.CompanyId
    LEFT JOIN dbo.PayrollRunEmployee pre ON pre.PayrollRunId = r.PayrollRunId
    LEFT JOIN (${PAID}) p ON p.PayrollRunId = r.PayrollRunId AND p.EmployeeId = pre.EmployeeId
    WHERE r.Status = N'Locked' GROUP BY r.PayrollRunId, c.name, r.PeriodMonth, r.PeriodYear${(await type(pool)) === "r.RunType" ? ", r.RunType" : ""}
    ORDER BY r.PeriodYear DESC, r.PeriodMonth DESC, r.PayrollRunId DESC`)).recordset;
}
async function lockedRun(conn, runId) {
  const r = (await conn.request().input("R", sql.Int, runId).query(`SELECT r.PayrollRunId, r.PeriodMonth, r.PeriodYear, ${await type(conn)} AS RunType, r.Status, c.name AS CompanyName FROM dbo.PayrollRun r LEFT JOIN dbo.enterprise c ON c.id = r.CompanyId WHERE r.PayrollRunId = @R`)).recordset[0];
  if (!r) throw new PaymentError("Payroll run not found", 404);
  if (r.Status !== "Locked") throw new PaymentError("Lock the payroll run before paying salaries.");
  return r;
}
const due = (conn, runId, hold = "") => conn.request().input("R", sql.Int, runId).query(`
  SELECT pre.EmployeeId, e.EmployeeCode, e.EmployeeName, e.BankName, e.BankAccountNumber, e.BankIFSC, pre.NetSalary AS Net, ISNULL(p.Paid, 0) AS Paid, pre.NetSalary - ISNULL(p.Paid, 0) AS Due
  FROM dbo.PayrollRunEmployee pre ${hold} JOIN dbo.EmployeeMaster e ON e.EmployeeId = pre.EmployeeId
  LEFT JOIN (${PAID}) p ON p.PayrollRunId = pre.PayrollRunId AND p.EmployeeId = pre.EmployeeId
  WHERE pre.PayrollRunId = @R ORDER BY e.EmployeeName, e.EmployeeId`).then((r) => r.recordset);
const bankOk = (e) => !!(String(e.BankAccountNumber || "").trim() && String(e.BankIFSC || "").trim());
const masked = (n) => { const s = String(n || "").trim(); return s ? `••••${s.slice(-4)}` : null; };

async function detail(pool, runId) {
  const run = await lockedRun(pool, runId);
  const employees = (await due(pool, runId)).map(({ BankAccountNumber, BankIFSC, ...e }) => ({ ...e, Account: masked(BankAccountNumber), BankReady: bankOk({ BankAccountNumber, BankIFSC }) }));
  const payments = (await pool.request().input("R", sql.Int, runId).query(`
    SELECT s.PaymentId, s.EmployeeId, e.EmployeeName, s.Amount, s.PaidOn, s.Method, s.Reference, s.Remarks, s.CreatedByName, s.CreatedAt, s.ReversedAt, s.ReversedByName, s.ReverseReason
    FROM dbo.SalaryPayment s JOIN dbo.EmployeeMaster e ON e.EmployeeId = s.EmployeeId WHERE s.PayrollRunId = @R ORDER BY s.PaymentId DESC`)).recordset;
  return { run, employees, payments };
}

/**
 * body: { paidOn, method, reference, remarks, items: [{ employeeId, amount, due }] }. due = what the screen showed; if it
 * has changed since (someone else paid, or the button was pressed twice) nothing is recorded.
 */
async function pay(pool, runId, body, user) {
  const items = Array.isArray(body.items) ? body.items.map((i) => ({ id: Number(i.employeeId), amount: money(i.amount), due: money(i.due) })) : [];
  const paidOn = String(body.paidOn || ""), ref = String(body.reference ?? "").trim().slice(0, 100);
  if (!items.length || items.length > 5000) throw new PaymentError("Choose who is paid.");
  if (new Set(items.map((i) => i.id)).size !== items.length) throw new PaymentError("An employee is in the list twice.");
  if (items.some((i) => !(i.amount > 0))) throw new PaymentError("Enter an amount greater than 0.");
  if (!isDate(paidOn) || paidOn > istToday()) throw new PaymentError("Enter the payment date, not in the future.");
  if (!METHODS.includes(body.method)) throw new PaymentError("Choose how it was paid.");
  if (body.method !== "Cash" && !ref) throw new PaymentError("Enter the bank, UPI or cheque reference.");
  const tx = pool.transaction(); await tx.begin();
  try {
    await lockedRun(tx, runId);
    // The run's rows stay held until the payments are saved, so two people can't pay the same salary.
    const now = new Map((await due(tx, runId, "WITH (UPDLOCK, HOLDLOCK)")).map((e) => [e.EmployeeId, e]));
    for (const i of items) {
      const e = now.get(i.id);
      if (!e) throw new PaymentError("An employee in the list isn't in this payroll run.");
      if (money(e.Due) !== i.due) throw new PaymentError(`${e.EmployeeName}'s due amount has changed to ₹${money(e.Due)}. Nothing was recorded. Check and try again.`, 409);
      if (i.amount > money(e.Due)) throw new PaymentError(`${e.EmployeeName} is due only ₹${money(e.Due)}.`);
    }
    await tx.request().input("R", sql.Int, runId).input("J", sql.NVarChar(sql.MAX), JSON.stringify(items)).input("D", sql.Date, paidOn).input("M", sql.NVarChar(20), body.method)
      .input("Ref", sql.NVarChar(100), ref || null).input("N", sql.NVarChar(500), String(body.remarks ?? "").trim().slice(0, 500) || null).input("U", sql.Int, user?.userId ?? null).input("B", sql.NVarChar(150), user?.name || user?.email || null)
      .query(`INSERT INTO dbo.SalaryPayment (PayrollRunId, EmployeeId, Amount, PaidOn, Method, Reference, Remarks, CreatedBy, CreatedByName)
              SELECT @R, j.id, j.amount, @D, @M, @Ref, @N, @U, @B FROM OPENJSON(@J) WITH (id INT, amount DECIMAL(18, 2)) j`);
    await tx.commit();
    return { employees: items.length, amount: money(items.reduce((t, i) => t + i.amount, 0)) };
  } catch (e) { await tx.rollback().catch(() => {}); throw e; }
}

async function reverse(pool, paymentId, body, user) {
  const reason = String(body.reason ?? "").trim();
  if (!reason) throw new PaymentError("Write why the payment is reversed.");
  const r = await pool.request().input("Id", sql.Int, paymentId).input("W", sql.NVarChar(500), reason.slice(0, 500)).input("U", sql.Int, user?.userId ?? null).input("B", sql.NVarChar(150), user?.name || user?.email || null)
    .query("UPDATE dbo.SalaryPayment SET ReversedAt = SYSUTCDATETIME(), ReversedBy = @U, ReversedByName = @B, ReverseReason = @W WHERE PaymentId = @Id AND ReversedAt IS NULL");
  if (!r.rowsAffected[0]) throw new PaymentError("This payment doesn't exist or is already reversed.", 409);
  return { message: "Payment reversed. The amount is due again." };
}

/** Rows for the bank's upload: everyone still due, with full account numbers. */
async function bankSheet(pool, runId) {
  const run = await lockedRun(pool, runId);
  const left = (await due(pool, runId)).filter((e) => money(e.Due) > 0);
  return { run, rows: left.filter(bankOk).map((e) => ({ code: e.EmployeeCode, name: e.EmployeeName, bank: e.BankName, account: String(e.BankAccountNumber).trim(), ifsc: String(e.BankIFSC).trim(), amount: money(e.Due) })), missing: left.filter((e) => !bankOk(e)).map((e) => e.EmployeeName) };
}

module.exports = { ready, runs, detail, pay, reverse, bankSheet, PaymentError };
