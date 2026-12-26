"use strict";
/** Salary revisions: propose, approve or reject, withdraw. How they change pay is in salaryHistory.js. */
const { sql } = require("../db");
const history = require("./salaryHistory");
const { isDate } = require("./employeeLoans");

class RevisionError extends Error { constructor(m, s = 400) { super(m); this.status = s; } }
const KINDS = ["Increment", "Promotion", "Correction", "Structure change", "Decrease"];
const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const yearly = (ctc, f) => (f === "Annual" ? Number(ctc) : Number(ctc) * 12);

const SELECT = `
  SELECT r.RevisionId, r.EmployeeId, e.EmployeeCode, e.EmployeeName, r.Kind, r.EffectiveFrom, r.OldCTC, r.OldFrequency, r.OldStructureCode, r.NewCTC, r.NewFrequency, r.NewStructureCode,
    r.Reason, r.Status, r.CreatedByName, r.CreatedAt, r.DecidedByName, r.DecidedAt, r.DecisionNote
  FROM dbo.EmployeeSalaryRevision r JOIN dbo.EmployeeMaster e ON e.EmployeeId = r.EmployeeId`;
const withChange = (r) => { const a = yearly(r.OldCTC, r.OldFrequency), b = yearly(r.NewCTC, r.NewFrequency); return { ...r, YearlyChange: money(b - a), Percent: a > 0 ? Math.round(((b - a) / a) * 10000) / 100 : null }; };

async function list(pool) {
  await history.syncMaster(pool);
  return (await pool.request().query(`${SELECT} ORDER BY r.RevisionId DESC`)).recordset.map(withChange);
}
async function employeeOf(conn, id) {
  const e = (await conn.request().input("E", sql.Int, id).query("SELECT EmployeeId, EmployeeName, EmployeeCode, JoiningDate, CTCAmount, CTCFrequency, SalaryStructureCode FROM dbo.EmployeeMaster WHERE EmployeeId = @E")).recordset[0];
  if (!e) throw new RevisionError("Employee not found", 404);
  return e;
}
/** People who can be revised, with the salary they have now (after every approved revision, also a future one). */
async function employees(pool) {
  const revs = await history.revisions(pool);
  return (await pool.request().query("SELECT EmployeeId, EmployeeName, EmployeeCode, CTCAmount, CTCFrequency, SalaryStructureCode FROM dbo.EmployeeMaster WHERE IsActive = 1 AND CTCAmount IS NOT NULL AND CTCFrequency IS NOT NULL AND SalaryStructureCode IS NOT NULL ORDER BY EmployeeName")).recordset
    .map((e) => { const r = revs.get(e.EmployeeId), s = history.salaryOn(e, r, "9999-12-31"); return { id: e.EmployeeId, name: e.EmployeeName, code: e.EmployeeCode, ctc: s.ctc, frequency: s.frequency, structure: s.code, since: r?.at(-1)?.from ?? null }; });
}
const structureCodes = async (pool) => (await pool.request().query("SELECT Code, MAX(Name) AS Name FROM dbo.SalaryStructure WHERE IsActive = 1 GROUP BY Code ORDER BY MAX(Name)")).recordset;

async function read(conn, b) {
  const v = { employeeId: Number(b.employeeId), kind: b.kind, from: String(b.effectiveFrom || ""), ctc: money(b.ctc), frequency: b.frequency, code: String(b.structure || "").trim(), reason: String(b.reason ?? "").trim().slice(0, 500) };
  if (!Number.isInteger(v.employeeId) || v.employeeId <= 0) throw new RevisionError("Choose the employee.");
  if (!KINDS.includes(v.kind)) throw new RevisionError("Choose the kind of revision.");
  if (!isDate(v.from)) throw new RevisionError("Enter the date it applies from.");
  if (!(v.ctc > 0)) throw new RevisionError("Enter the new CTC.");
  if (!["Monthly", "Annual"].includes(v.frequency)) throw new RevisionError("Choose monthly or annual.");
  if (!v.code) throw new RevisionError("Choose the salary structure.");
  const emp = await employeeOf(conn, v.employeeId);
  if (emp.CTCAmount == null || !emp.CTCFrequency || !emp.SalaryStructureCode) throw new RevisionError("Set this employee's first CTC and salary structure in Employee Master.");
  if (emp.JoiningDate && v.from <= history.ymd(emp.JoiningDate)) throw new RevisionError(`It must apply after the joining date (${history.show(history.ymd(emp.JoiningDate))}).`);
  const revs = (await history.revisions(conn, v.employeeId)).get(v.employeeId);
  const last = revs?.at(-1);
  if (last && v.from <= last.from) throw new RevisionError(`There is already an approved revision from ${history.show(last.from)}. A new one must apply after that date.`);
  const old = history.salaryOn(emp, revs, "9999-12-31");
  if (old.ctc === v.ctc && old.frequency === v.frequency && old.code === v.code) throw new RevisionError("Nothing changes: this is the salary the employee already has.");
  return { v, emp, revs: revs || [], old };
}

/** Old and new full-month salary side by side, and the arrears it creates for locked months. */
async function preview(pool, body) {
  const { v, emp, revs, old } = await read(pool, { ...body, reason: "x" });
  const find = history.structures(pool);
  const whole = async (s, date) => {
    const r = await history.compute(find, { CTCAmount: s.ctc, CTCFrequency: s.frequency, SalaryStructureCode: s.code }, null, { from: date, to: date, monthDays: 1, structureOn: date, full: true });
    return r.error ? { error: r.error } : { lines: r.calc.lines, totals: r.calc.totals, structure: r.structure.Name, warnings: r.mismatches.map((m) => m.message) };
  };
  const today = history.istToday();
  const next = [...revs, { from: v.from, DecidedAt: new Date(), OldCTC: old.ctc, OldFrequency: old.frequency, OldStructureCode: old.code, NewCTC: v.ctc, NewFrequency: v.frequency, NewStructureCode: v.code }];
  const run = { PayrollRunId: 0, PeriodYear: Number(today.slice(0, 4)) + 1, PeriodMonth: 12 };
  return {
    old: { ...old, ...(await whole(old, history.addDays(v.from, -1))) }, new: { ctc: v.ctc, frequency: v.frequency, code: v.code, ...(await whole({ ctc: v.ctc, frequency: v.frequency, code: v.code }, v.from)) },
    change: withChange({ OldCTC: old.ctc, OldFrequency: old.frequency, NewCTC: v.ctc, NewFrequency: v.frequency }),
    arrears: v.from <= today ? await history.arrears(pool, find, emp, next, run) : [],
  };
}

async function inTx(pool, work) {
  const tx = pool.transaction(); await tx.begin();
  try { const r = await work(tx); await tx.commit(); return r; }
  catch (e) {
    await tx.rollback().catch(() => {});
    if (e.number === 2601 || e.number === 2627) throw new RevisionError("This employee already has a revision waiting for approval, or one from the same date.", 409);
    throw e;
  }
}
const by = (rq, user) => rq.input("U", sql.Int, user?.userId ?? null).input("N", sql.NVarChar(150), user?.name || user?.email || null);

async function create(pool, body, user) {
  return inTx(pool, async (tx) => {
    const { v, old } = await read(tx, body);
    if (!v.reason) throw new RevisionError("Write the reason.");
    const p = await history.structures(tx)(v.code, v.from);
    if (!p) throw new RevisionError(`Salary structure "${v.code}" isn't active on ${history.show(v.from)}.`);
    const id = (await by(tx.request(), user).input("E", sql.Int, v.employeeId).input("K", sql.NVarChar(30), v.kind).input("F", sql.Date, v.from).input("OC", sql.Decimal(18, 2), old.ctc).input("OF", sql.NVarChar(10), old.frequency).input("OS", sql.NVarChar(30), old.code)
      .input("NC", sql.Decimal(18, 2), v.ctc).input("NF", sql.NVarChar(10), v.frequency).input("NS", sql.NVarChar(30), v.code).input("R", sql.NVarChar(500), v.reason).query(`
      INSERT INTO dbo.EmployeeSalaryRevision (EmployeeId, Kind, EffectiveFrom, OldCTC, OldFrequency, OldStructureCode, NewCTC, NewFrequency, NewStructureCode, Reason, CreatedBy, CreatedByName)
      OUTPUT INSERTED.RevisionId VALUES (@E, @K, @F, @OC, @OF, @OS, @NC, @NF, @NS, @R, @U, @N)`)).recordset[0].RevisionId;
    return { id, message: "Saved. It applies once approved." };
  });
}

async function hold(tx, id) {
  const r = (await tx.request().input("Id", sql.Int, id).query("SELECT * FROM dbo.EmployeeSalaryRevision WITH (UPDLOCK, HOLDLOCK) WHERE RevisionId = @Id")).recordset[0];
  if (!r) throw new RevisionError("Revision not found", 404);
  return r;
}
const setStatus = (tx, id, status, user, note) => by(tx.request(), user).input("Id", sql.Int, id).input("S", sql.NVarChar(20), status).input("W", sql.NVarChar(500), note || null)
  .query("UPDATE dbo.EmployeeSalaryRevision SET Status = @S, DecidedBy = @U, DecidedByName = @N, DecidedAt = SYSUTCDATETIME(), DecisionNote = @W WHERE RevisionId = @Id");

async function decide(pool, id, body, user) {
  const note = String(body.note ?? "").trim().slice(0, 500);
  if (!["approve", "reject"].includes(body.action)) throw new RevisionError("Choose approve or reject.");
  if (body.action === "reject" && !note) throw new RevisionError("Write why it is rejected.");
  const r = await inTx(pool, async (tx) => {
    const x = await hold(tx, id);
    if (x.Status !== "Pending") throw new RevisionError(`This revision is already ${x.Status.toLowerCase()}.`, 409);
    if (body.action === "approve") {
      // The salary may have changed since it was proposed.
      const { old } = await read(tx, { employeeId: x.EmployeeId, kind: x.Kind, effectiveFrom: history.ymd(x.EffectiveFrom), ctc: x.NewCTC, frequency: x.NewFrequency, structure: x.NewStructureCode, reason: x.Reason });
      if (old.ctc !== Number(x.OldCTC) || old.frequency !== x.OldFrequency || old.code !== x.OldStructureCode) throw new RevisionError("The employee's salary has changed since this was proposed. Reject it and make a new one.", 409);
    }
    await setStatus(tx, id, body.action === "approve" ? "Approved" : "Rejected", user, note);
    return { message: body.action === "approve" ? "Approved. Process any open payroll run again to use it." : "Rejected" };
  });
  await history.syncMaster(pool);
  return r;
}

/** Withdraw: a pending one, or an approved one whose date hasn't come. Once it applies, make a new revision instead. */
async function cancel(pool, id, body, user) {
  const note = String(body.note ?? "").trim().slice(0, 500);
  if (!note) throw new RevisionError("Write why it is withdrawn.");
  return inTx(pool, async (tx) => {
    const x = await hold(tx, id);
    if (!["Pending", "Approved"].includes(x.Status)) throw new RevisionError(`This revision is already ${x.Status.toLowerCase()}.`, 409);
    if (x.Status === "Approved" && history.ymd(x.EffectiveFrom) <= history.istToday()) throw new RevisionError("This salary already applies. Make a new revision to change it.");
    await setStatus(tx, id, "Cancelled", user, note);
    return { message: "Withdrawn" };
  });
}

module.exports = { list, employees, structureCodes, preview, create, decide, cancel, RevisionError };
