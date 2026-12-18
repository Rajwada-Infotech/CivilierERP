"use strict";
/**
 * Employee Portal self-service requests that HR decides (migration 772):
 *
 *   Profile change  phone, address, emergency contact, bank and nominee details. One waiting request at a time.
 *                   Approve → the new values are written to Employee Master; the request keeps old → new as the audit.
 *   Expense claim   date, category, amount, what for, and a photo of the bill. HR approves (full or a lower amount,
 *                   with a note) or rejects; once paid, HR marks it Paid with a reference. The employee can withdraw a
 *                   waiting claim.
 *   Resignation     reason and the last working day asked (at least today). HR accepts (may set a different last day)
 *                   or rejects; the employee can withdraw while it waits. Accepting does not deactivate the employee —
 *                   HR does that on the last day in Employee Master.
 *
 * New requests notify everyone with edit rights on HR → Employee Requests; decisions are pushed to the employee.
 */
const { sql } = require("../db");
const { emitNotification } = require("./notify");
const { notifyEmployee } = require("./employeeNotify");
const { hasFullAccess } = require("../middleware/role");
const { userHasEffectivePageRight } = require("../middleware/permissions");

const PAGE = "employee-requests";
const IST_MIN = 330;
class SelfServiceError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const istToday = () => new Date(Date.now() + IST_MIN * 60_000).toISOString().slice(0, 10);
const ymd = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const iso = (d) => (d ? new Date(d).toISOString() : null);
const actorId = (u) => u?.userId ?? u?.id ?? null;
const actorName = (u) => u?.name || u?.email || null;

let ready_ = null;
async function ready(pool) {
  if (ready_ !== true) ready_ = !!(await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeResignation', 'U') AS t")).recordset[0]?.t;
  return ready_;
}
async function need(pool) {
  if (!(await ready(pool))) throw new SelfServiceError("This isn't set up on the server yet (migration 772).", 503);
}

async function approvers(pool) {
  const users = (await pool.request().query(`
    SELECT u.id, u.RoleId, r.RName FROM dbo.users u LEFT JOIN dbo.Role r ON r.RId = u.RoleId WHERE ISNULL(u.discontinue, 0) = 0`)).recordset;
  const out = [];
  for (const u of users) {
    if (hasFullAccess(u.RName)) { out.push(u.id); continue; }
    try { if (await userHasEffectivePageRight(u.id, u.RoleId, PAGE, "edit")) out.push(u.id); } catch { /* skip */ }
  }
  return out;
}
async function tellHr(pool, type, title, body) {
  for (const uid of await approvers(pool).catch(() => [])) {
    await emitNotification(pool, uid, type, title, body, null, "employee-requests", { push: true }).catch(() => {});
  }
}
const checkImage = (v, label) => {
  if (v == null || v === "") return null;
  const s = String(v);
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,/.test(s)) throw new SelfServiceError(`${label} must be a photo (JPEG or PNG).`);
  if (s.length > 3_000_000) throw new SelfServiceError(`${label} is too large — take the photo again at a lower size.`);
  return s;
};

// ─── Profile change ──────────────────────────────────────────────────────────

/** Fields an employee may ask to change, with simple checks. */
const PROFILE_FIELDS = {
  Mobile: { label: "Mobile", check: (v) => /^[0-9+\- ]{10,15}$/.test(v) || "Enter a valid mobile number." },
  Address: { label: "Address", check: (v) => v.length >= 10 || "Enter the full address." },
  EmergencyContactName: { label: "Emergency contact name" },
  EmergencyContactPhone: { label: "Emergency contact phone", check: (v) => /^[0-9+\- ]{10,15}$/.test(v) || "Enter a valid emergency contact phone." },
  BankName: { label: "Bank name" },
  BankAccountNumber: { label: "Bank account number", check: (v) => /^[0-9]{6,20}$/.test(v) || "The bank account number must be 6–20 digits." },
  BankIFSC: { label: "IFSC", check: (v) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v) || "Enter a valid IFSC (e.g. SBIN0001234)." },
  NomineeName: { label: "Nominee name" },
  NomineeRelationship: { label: "Nominee relationship" },
  NomineeContact: { label: "Nominee contact", check: (v) => /^[0-9+\- ]{10,15}$/.test(v) || "Enter a valid nominee contact number." },
};
const BANK = ["BankName", "BankAccountNumber", "BankIFSC"];
const maskAcct = (f, v) => (f === "BankAccountNumber" && v ? `••••${String(v).slice(-4)}` : v);

async function currentProfile(pool, employeeId) {
  const cols = Object.keys(PROFILE_FIELDS).join(", ");
  return (await pool.request().input("E", sql.Int, employeeId).query(`SELECT ${cols} FROM dbo.EmployeeMaster WHERE EmployeeId = @E`)).recordset[0] || {};
}

const shapeProfile = (x, forHr = false) => {
  let changes = [];
  try { changes = JSON.parse(x.Changes) || []; } catch { changes = []; }
  return {
    requestId: x.RequestId, employeeId: x.EmployeeId, employeeName: x.EmployeeName ?? null, employeeCode: x.EmployeeCode ?? null,
    changes: forHr ? changes : changes.map((c) => ({ ...c, old: maskAcct(c.field, c.old) })),
    reason: x.Reason ?? null, hasProof: !!x.HasProof, status: x.Status, requestedAt: iso(x.RequestedAt), decidedAt: iso(x.DecidedAt),
    decidedByName: x.DecidedByName ?? null, decisionNote: x.DecisionNote ?? null,
  };
};

async function myProfile(pool, employeeId) {
  if (!(await ready(pool))) return { enabled: false, current: {}, fields: [], requests: [] };
  const cur = await currentProfile(pool, employeeId);
  const r = await pool.request().input("E", sql.Int, employeeId).query(`
    SELECT TOP 10 RequestId, EmployeeId, Changes, Reason, CASE WHEN Proof IS NULL THEN 0 ELSE 1 END AS HasProof, Status, RequestedAt, DecidedAt, DecidedByName, DecisionNote
    FROM dbo.EmployeeProfileChangeRequest WHERE EmployeeId = @E ORDER BY RequestedAt DESC`);
  return {
    enabled: true,
    current: Object.fromEntries(Object.keys(PROFILE_FIELDS).map((f) => [f, maskAcct(f, cur[f] ?? null)])),
    fields: Object.entries(PROFILE_FIELDS).map(([field, d]) => ({ field, label: d.label })),
    requests: r.recordset.map((x) => shapeProfile(x)),
  };
}

async function createProfile(pool, employee, { changes, reason, proof }) {
  await need(pool);
  const cur = await currentProfile(pool, employee.EmployeeId);
  const list = [];
  for (const [field, raw] of Object.entries(changes || {})) {
    const def = PROFILE_FIELDS[field];
    if (!def) throw new SelfServiceError(`${field} can't be changed from the portal — ask HR.`);
    let v = String(raw ?? "").trim().replace(/\s+/g, " ");
    if (field === "BankIFSC") v = v.toUpperCase();
    if (field === "BankAccountNumber") v = v.replace(/\s/g, "");
    if (!v) continue;
    if (String(cur[field] ?? "").trim() === v) continue;
    const ok = def.check ? def.check(v) : v.length <= 200 || "Too long.";
    if (ok !== true) throw new SelfServiceError(ok);
    list.push({ field, label: def.label, old: cur[field] ?? null, new: v.slice(0, 500) });
  }
  if (!list.length) throw new SelfServiceError("Nothing has changed — enter the new value(s).");
  const bank = list.some((c) => BANK.includes(c.field));
  const pic = checkImage(proof, "The proof");
  if (bank && !pic) throw new SelfServiceError("For a bank change, attach a photo of a cancelled cheque or the passbook page.");
  try {
    await pool.request().input("E", sql.Int, employee.EmployeeId).input("C", sql.NVarChar(sql.MAX), JSON.stringify(list))
      .input("R", sql.NVarChar(500), String(reason || "").trim().slice(0, 500) || null).input("P", sql.NVarChar(sql.MAX), pic)
      .query("INSERT INTO dbo.EmployeeProfileChangeRequest (EmployeeId, Changes, Reason, Proof) VALUES (@E, @C, @R, @P)");
  } catch (e) {
    if (/UX_ProfileChange_OnePending|duplicate key/i.test(e.message)) throw new SelfServiceError("A profile change is already waiting for HR — wait for it to be decided.", 409);
    throw e;
  }
  await tellHr(pool, "profile_change_request", "Profile change request", `${employee.EmployeeName} asks to change: ${list.map((c) => c.label).join(", ")}.`);
  return myProfile(pool, employee.EmployeeId);
}

// ─── Expense claim ───────────────────────────────────────────────────────────

const CATEGORIES = ["Travel", "Fuel", "Food", "Site purchase", "Phone / internet", "Courier / stationery", "Other"];
const shapeClaim = (x) => ({
  claimId: x.ClaimId, claimNo: x.ClaimNo, employeeId: x.EmployeeId, employeeName: x.EmployeeName ?? null, employeeCode: x.EmployeeCode ?? null,
  companyName: x.CompanyName ?? null, expenseDate: ymd(x.ExpenseDate), category: x.Category, amount: Number(x.Amount), description: x.Description,
  hasReceipt: !!x.HasReceipt, status: x.Status, approvedAmount: x.ApprovedAmount != null ? Number(x.ApprovedAmount) : null,
  requestedAt: iso(x.RequestedAt), decidedAt: iso(x.DecidedAt), decidedByName: x.DecidedByName ?? null, decisionNote: x.DecisionNote ?? null,
  paidAt: iso(x.PaidAt), paidByName: x.PaidByName ?? null, paidRef: x.PaidRef ?? null,
});
const CLAIM_COLS = `c.ClaimId, c.ClaimNo, c.EmployeeId, c.ExpenseDate, c.Category, c.Amount, c.Description, CASE WHEN c.Receipt IS NULL THEN 0 ELSE 1 END AS HasReceipt,
  c.Status, c.ApprovedAmount, c.RequestedAt, c.DecidedAt, c.DecidedByName, c.DecisionNote, c.PaidAt, c.PaidByName, c.PaidRef`;

async function myClaims(pool, employeeId) {
  if (!(await ready(pool))) return { enabled: false, categories: CATEGORIES, claims: [] };
  const r = await pool.request().input("E", sql.Int, employeeId)
    .query(`SELECT TOP 100 ${CLAIM_COLS} FROM dbo.EmployeeExpenseClaim c WHERE c.EmployeeId = @E ORDER BY c.RequestedAt DESC`);
  return { enabled: true, categories: CATEGORIES, claims: r.recordset.map(shapeClaim) };
}

async function createClaim(pool, employee, { date, category, amount, description, receipt }) {
  await need(pool);
  const d = String(date || "");
  const amt = Math.round(Number(amount) * 100) / 100;
  const what = String(description || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > istToday()) throw new SelfServiceError("Pick the date of the expense (not in the future).");
  if (!CATEGORIES.includes(category)) throw new SelfServiceError("Choose a category.");
  if (!(amt > 0) || amt > 1_000_000) throw new SelfServiceError("Enter the amount.");
  if (what.length < 5) throw new SelfServiceError("Write what the expense was for.");
  const pic = checkImage(receipt, "The bill photo");
  if (!pic) throw new SelfServiceError("Attach a photo of the bill.");
  for (let attempt = 0; attempt < 3; attempt++) {
    const year = istToday().slice(0, 4);
    const n = (await pool.request().input("P", sql.NVarChar(30), `EXP/${year}/%`).query("SELECT COUNT(*) AS n FROM dbo.EmployeeExpenseClaim WHERE ClaimNo LIKE @P")).recordset[0].n + 1;
    const no = `EXP/${year}/${String(n).padStart(4, "0")}`;
    try {
      await pool.request().input("No", sql.NVarChar(30), no).input("E", sql.Int, employee.EmployeeId).input("D", sql.Date, d)
        .input("C", sql.NVarChar(40), category).input("A", sql.Decimal(12, 2), amt).input("W", sql.NVarChar(500), what.slice(0, 500))
        .input("R", sql.NVarChar(sql.MAX), pic)
        .query("INSERT INTO dbo.EmployeeExpenseClaim (ClaimNo, EmployeeId, ExpenseDate, Category, Amount, Description, Receipt) VALUES (@No, @E, @D, @C, @A, @W, @R)");
      await tellHr(pool, "expense_claim", "Expense claim", `${employee.EmployeeName}: ${category} ₹${amt.toLocaleString("en-IN")} on ${d} (${no}).`);
      return myClaims(pool, employee.EmployeeId);
    } catch (e) {
      if (!/UQ_ExpenseClaim_No/.test(e.message)) throw e;
    }
  }
  throw new SelfServiceError("Couldn't number the claim — try again.", 409);
}

async function withdrawClaim(pool, employee, claimId) {
  await need(pool);
  const r = await pool.request().input("Id", sql.Int, Number(claimId)).input("E", sql.Int, employee.EmployeeId)
    .query("UPDATE dbo.EmployeeExpenseClaim SET Status = N'Withdrawn' WHERE ClaimId = @Id AND EmployeeId = @E AND Status = N'Pending'");
  if (!r.rowsAffected[0]) throw new SelfServiceError("Only a claim still waiting for HR can be withdrawn.", 409);
  return myClaims(pool, employee.EmployeeId);
}

// ─── Resignation ─────────────────────────────────────────────────────────────

const shapeResignation = (x) => ({
  resignationId: x.ResignationId, employeeId: x.EmployeeId, employeeName: x.EmployeeName ?? null, employeeCode: x.EmployeeCode ?? null,
  companyName: x.CompanyName ?? null, department: x.Department ?? null, designation: x.Designation ?? null, joiningDate: ymd(x.JoiningDate),
  reason: x.Reason, requestedLastDay: ymd(x.RequestedLastDay), status: x.Status, submittedAt: iso(x.SubmittedAt),
  acceptedLastDay: ymd(x.AcceptedLastDay), decidedAt: iso(x.DecidedAt), decidedByName: x.DecidedByName ?? null, decisionNote: x.DecisionNote ?? null,
});

async function myResignation(pool, employeeId) {
  if (!(await ready(pool))) return { enabled: false, current: null, history: [] };
  const r = (await pool.request().input("E", sql.Int, employeeId)
    .query("SELECT TOP 10 * FROM dbo.EmployeeResignation WHERE EmployeeId = @E ORDER BY SubmittedAt DESC")).recordset.map(shapeResignation);
  const pr = require("./probation").status((await pool.request().input("E", sql.Int, employeeId)
    .query("SELECT JoiningDate, ConfirmationDate FROM dbo.EmployeeMaster WHERE EmployeeId = @E")).recordset[0]);
  return { enabled: true, current: r.find((x) => x.status === "Pending" || x.status === "Accepted") ?? null, history: r,
    noticeDays: pr.noticeDays, onProbation: pr.onProbation, probationUntil: pr.until };
}

async function submitResignation(pool, employee, { reason, lastDay }) {
  await need(pool);
  const why = String(reason || "").trim();
  const d = String(lastDay || "");
  if (why.length < 10) throw new SelfServiceError("Write the reason (at least 10 characters).");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < istToday()) throw new SelfServiceError("Pick your last working day (today or later).");
  // Notice period: 15 days on probation, 30 after (services/probation.js).
  const pr = require("./probation").status((await pool.request().input("E", sql.Int, employee.EmployeeId)
    .query("SELECT JoiningDate, ConfirmationDate FROM dbo.EmployeeMaster WHERE EmployeeId = @E")).recordset[0]);
  const earliest = new Date(Date.parse(`${istToday()}T00:00:00Z`) + pr.noticeDays * 86_400_000).toISOString().slice(0, 10);
  if (d < earliest) throw new SelfServiceError(`Your notice period is ${pr.noticeDays} days${pr.onProbation ? " (on probation)" : ""} — the last working day can be ${earliest} or later. Talk to HR for an earlier release.`);
  try {
    await pool.request().input("E", sql.Int, employee.EmployeeId).input("R", sql.NVarChar(1000), why.slice(0, 1000)).input("D", sql.Date, d)
      .query("INSERT INTO dbo.EmployeeResignation (EmployeeId, Reason, RequestedLastDay) VALUES (@E, @R, @D)");
  } catch (e) {
    if (/UX_Resignation_OneOpen|duplicate key/i.test(e.message)) throw new SelfServiceError("You already have a resignation waiting or accepted.", 409);
    throw e;
  }
  await tellHr(pool, "resignation", "Resignation submitted", `${employee.EmployeeName} has resigned — last working day asked: ${d}.`);
  return myResignation(pool, employee.EmployeeId);
}

async function withdrawResignation(pool, employee) {
  await need(pool);
  const r = await pool.request().input("E", sql.Int, employee.EmployeeId)
    .query("UPDATE dbo.EmployeeResignation SET Status = N'Withdrawn' WHERE EmployeeId = @E AND Status = N'Pending'");
  if (!r.rowsAffected[0]) throw new SelfServiceError("Only a resignation still waiting for HR can be withdrawn — talk to HR.", 409);
  await tellHr(pool, "resignation", "Resignation withdrawn", `${employee.EmployeeName} has withdrawn their resignation.`);
  return myResignation(pool, employee.EmployeeId);
}

// ─── HR ──────────────────────────────────────────────────────────────────────

async function hrList(pool, status = "Pending") {
  if (!(await ready(pool))) return { enabled: false, profile: [], claims: [], resignations: [] };
  const st = String(status || "Pending");
  const all = st === "All";
  const emp = "JOIN dbo.EmployeeMaster e ON e.EmployeeId = x.EmployeeId LEFT JOIN dbo.enterprise co ON co.id = e.CompanyId";
  const req = () => pool.request().input("S", sql.NVarChar(20), st);
  const p = await req().query(`SELECT TOP 300 x.RequestId, x.EmployeeId, x.Changes, x.Reason, CASE WHEN x.Proof IS NULL THEN 0 ELSE 1 END AS HasProof, x.Status, x.RequestedAt,
      x.DecidedAt, x.DecidedByName, x.DecisionNote, e.EmployeeName, e.EmployeeCode FROM dbo.EmployeeProfileChangeRequest x ${emp}
      WHERE ${all ? "1 = 1" : "x.Status = @S"} ORDER BY x.RequestedAt DESC`);
  const c = await req().query(`SELECT TOP 300 ${CLAIM_COLS.replace(/\bc\./g, "x.")}, e.EmployeeName, e.EmployeeCode, co.name AS CompanyName FROM dbo.EmployeeExpenseClaim x ${emp}
      WHERE ${all ? "1 = 1" : st === "Pending" ? "x.Status IN (N'Pending', N'Approved')" : "x.Status = @S"} ORDER BY x.RequestedAt DESC`);
  const r = await req().query(`SELECT TOP 300 x.*, e.EmployeeName, e.EmployeeCode, e.Department, e.Designation, e.JoiningDate, co.name AS CompanyName FROM dbo.EmployeeResignation x ${emp}
      WHERE ${all ? "1 = 1" : st === "Pending" ? "x.Status IN (N'Pending', N'Accepted')" : "x.Status = @S"} ORDER BY x.SubmittedAt DESC`);
  return { enabled: true, profile: p.recordset.map((x) => shapeProfile(x, true)), claims: c.recordset.map(shapeClaim), resignations: r.recordset.map(shapeResignation) };
}

async function hrImage(pool, kind, id) {
  await need(pool);
  const q = kind === "receipt" ? "SELECT Receipt AS Img FROM dbo.EmployeeExpenseClaim WHERE ClaimId = @Id"
    : kind === "proof" ? "SELECT Proof AS Img FROM dbo.EmployeeProfileChangeRequest WHERE RequestId = @Id" : null;
  if (!q) throw new SelfServiceError("Unknown image.", 404);
  const img = (await pool.request().input("Id", sql.Int, Number(id)).query(q)).recordset[0]?.Img;
  if (!img) throw new SelfServiceError("No photo.", 404);
  return img;
}

async function decideProfile(pool, user, requestId, approve, note) {
  await need(pool);
  const memo = String(note || "").trim();
  if (!approve && memo.length < 3) throw new SelfServiceError("Write why the request is rejected.");
  const q = (await pool.request().input("Id", sql.Int, Number(requestId)).query("SELECT * FROM dbo.EmployeeProfileChangeRequest WHERE RequestId = @Id")).recordset[0];
  if (!q) throw new SelfServiceError("Request not found.", 404);
  if (q.Status !== "Pending") throw new SelfServiceError(`Already ${q.Status.toLowerCase()}.`, 409);
  const changes = JSON.parse(q.Changes || "[]").filter((c) => PROFILE_FIELDS[c.field]);
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    if (approve && changes.length) {
      const rq = new sql.Request(tx).input("E", sql.Int, q.EmployeeId).input("U", sql.Int, actorId(user));
      changes.forEach((c, i) => rq.input(`v${i}`, sql.NVarChar(500), c.new));
      await rq.query(`UPDATE dbo.EmployeeMaster SET ${changes.map((c, i) => `${c.field} = @v${i}`).join(", ")}, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE EmployeeId = @E`);
    }
    const u = await new sql.Request(tx).input("Id", sql.Int, q.RequestId).input("S", sql.NVarChar(20), approve ? "Approved" : "Rejected")
      .input("U", sql.Int, actorId(user)).input("N", sql.NVarChar(150), actorName(user)).input("M", sql.NVarChar(500), memo || null)
      .query(`UPDATE dbo.EmployeeProfileChangeRequest SET Status = @S, DecidedAt = SYSUTCDATETIME(), DecidedBy = @U, DecidedByName = @N, DecisionNote = @M
              WHERE RequestId = @Id AND Status = N'Pending'`);
    if (!u.rowsAffected[0]) throw new SelfServiceError("Someone else decided it just now — refresh.", 409);
    await tx.commit();
  } catch (e) { await tx.rollback().catch(() => {}); throw e; }
  await notifyEmployee(pool, q.EmployeeId, "profile_change_decided", approve ? "Profile updated" : "Profile change rejected",
    approve ? `${changes.map((c) => c.label).join(", ")} updated.` : memo, q.RequestId, "employee-requests");
  return { ok: true };
}

async function decideClaim(pool, user, claimId, action, { note, amount, ref } = {}) {
  await need(pool);
  const memo = String(note || "").trim();
  const c = (await pool.request().input("Id", sql.Int, Number(claimId)).query("SELECT * FROM dbo.EmployeeExpenseClaim WHERE ClaimId = @Id")).recordset[0];
  if (!c) throw new SelfServiceError("Claim not found.", 404);
  const r = pool.request().input("Id", sql.Int, c.ClaimId).input("U", sql.Int, actorId(user)).input("N", sql.NVarChar(150), actorName(user)).input("M", sql.NVarChar(500), memo || null);
  let title, body;
  if (action === "approve") {
    if (c.Status !== "Pending") throw new SelfServiceError(`Already ${c.Status.toLowerCase()}.`, 409);
    const amt = amount === undefined || amount === null || amount === "" ? Number(c.Amount) : Math.round(Number(amount) * 100) / 100;
    if (!(amt >= 0) || amt > Number(c.Amount)) throw new SelfServiceError(`The approved amount must be between 0 and ₹${Number(c.Amount).toLocaleString("en-IN")}.`);
    if (amt < Number(c.Amount) && memo.length < 3) throw new SelfServiceError("Write why a lower amount is approved.");
    await r.input("A", sql.Decimal(12, 2), amt).query(`UPDATE dbo.EmployeeExpenseClaim SET Status = N'Approved', ApprovedAmount = @A, DecidedAt = SYSUTCDATETIME(),
      DecidedBy = @U, DecidedByName = @N, DecisionNote = @M WHERE ClaimId = @Id AND Status = N'Pending'`);
    title = "Expense claim approved"; body = `${c.ClaimNo}: ₹${amt.toLocaleString("en-IN")} approved${memo ? ` — ${memo}` : ""}. It will be paid soon.`;
  } else if (action === "reject") {
    if (c.Status !== "Pending") throw new SelfServiceError(`Already ${c.Status.toLowerCase()}.`, 409);
    if (memo.length < 3) throw new SelfServiceError("Write why the claim is rejected.");
    await r.query(`UPDATE dbo.EmployeeExpenseClaim SET Status = N'Rejected', DecidedAt = SYSUTCDATETIME(), DecidedBy = @U, DecidedByName = @N, DecisionNote = @M
      WHERE ClaimId = @Id AND Status = N'Pending'`);
    title = "Expense claim rejected"; body = `${c.ClaimNo}: ${memo}`;
  } else if (action === "paid") {
    if (c.Status !== "Approved") throw new SelfServiceError("Only an approved claim can be marked paid.", 409);
    const reference = String(ref || "").trim();
    if (reference.length < 2) throw new SelfServiceError("Enter the payment reference (UTR / cheque / voucher no., or 'With salary').");
    await r.input("R", sql.NVarChar(100), reference.slice(0, 100)).query(`UPDATE dbo.EmployeeExpenseClaim SET Status = N'Paid', PaidAt = SYSUTCDATETIME(),
      PaidByName = @N, PaidRef = @R WHERE ClaimId = @Id AND Status = N'Approved'`);
    title = "Expense claim paid"; body = `${c.ClaimNo}: ₹${Number(c.ApprovedAmount ?? c.Amount).toLocaleString("en-IN")} paid (${reference}).`;
  } else throw new SelfServiceError("Unknown action.");
  await notifyEmployee(pool, c.EmployeeId, "expense_claim_decided", title, body, c.ClaimId, "employee-requests");
  return { ok: true };
}

async function decideResignation(pool, user, resignationId, accept, { note, lastDay } = {}) {
  await need(pool);
  const memo = String(note || "").trim();
  const x = (await pool.request().input("Id", sql.Int, Number(resignationId)).query("SELECT * FROM dbo.EmployeeResignation WHERE ResignationId = @Id")).recordset[0];
  if (!x) throw new SelfServiceError("Resignation not found.", 404);
  if (x.Status !== "Pending") throw new SelfServiceError(`Already ${x.Status.toLowerCase()}.`, 409);
  if (!accept && memo.length < 3) throw new SelfServiceError("Write why the resignation is not accepted.");
  const day = accept ? String(lastDay || ymd(x.RequestedLastDay)) : null;
  if (accept && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new SelfServiceError("Set the last working day.");
  const u = await pool.request().input("Id", sql.Int, x.ResignationId).input("S", sql.NVarChar(20), accept ? "Accepted" : "Rejected")
    .input("D", sql.Date, day).input("U", sql.Int, actorId(user)).input("N", sql.NVarChar(150), actorName(user)).input("M", sql.NVarChar(500), memo || null)
    .query(`UPDATE dbo.EmployeeResignation SET Status = @S, AcceptedLastDay = @D, DecidedAt = SYSUTCDATETIME(), DecidedBy = @U, DecidedByName = @N, DecisionNote = @M
            WHERE ResignationId = @Id AND Status = N'Pending'`);
  if (!u.rowsAffected[0]) throw new SelfServiceError("Someone else decided it just now — refresh.", 409);
  await notifyEmployee(pool, x.EmployeeId, "resignation_decided", accept ? "Resignation accepted" : "Resignation not accepted",
    accept ? `Your last working day is ${day}.${memo ? ` ${memo}` : ""}` : memo, x.ResignationId, "employee-requests");
  return { ok: true };
}

module.exports = {
  SelfServiceError, ready, PROFILE_FIELDS, CATEGORIES,
  myProfile, createProfile, myClaims, createClaim, withdrawClaim, myResignation, submitResignation, withdrawResignation,
  hrList, hrImage, decideProfile, decideClaim, decideResignation,
};
