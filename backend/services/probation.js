"use strict";
/**
 * Probation: from joining for PROBATION_MONTHS (default 6), or until the Confirmation Date in Employee Master if HR set
 * an earlier one. During probation:
 *   - no paid leave: Casual / Sick / Earned leave taken on a probation day is charged as Unpaid (services/leaveLedger.js)
 *   - Comp Off only from earned comp-off balance (no balance → refused, never unpaid)
 *   - resignation notice NOTICE_PROBATION_DAYS (default 15) instead of NOTICE_DAYS (default 30)
 * HR is reminded 7 days before a probation ends (daily, 9:00 AM IST).
 */
// Editable by Super Admin: HR and Payroll → Setup → HR Policy Settings (services/hrSettings.js).
const S = (k) => require("./hrSettings").get(k);
const PROBATION_MONTHS = () => S("probationMonths");
const NOTICE_PROBATION_DAYS = () => S("noticeProbationDays");
const NOTICE_DAYS = () => S("noticeDays");
const PAID_LEAVE_ON_PROBATION = () => S("paidLeaveOnProbation") === 1;
const ymd = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** Last day of probation (YYYY-MM-DD) or null when the joining date isn't known. */
function probationEnd(joiningDate, confirmationDate) {
  const j = ymd(joiningDate);
  if (!j || PROBATION_MONTHS() === 0) return null;
  const d = new Date(`${j}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + PROBATION_MONTHS());
  d.setUTCDate(d.getUTCDate() - 1);
  const auto = d.toISOString().slice(0, 10);
  const c = ymd(confirmationDate);
  return c && c <= auto ? new Date(Date.parse(`${c}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : auto;
}
/** { onProbation, until, noticeDays } for an employee row (JoiningDate, ConfirmationDate), as of `on` (default today IST). */
function status(row, on = istToday()) {
  const until = probationEnd(row?.JoiningDate, row?.ConfirmationDate);
  const onProbation = !!until && on <= until;
  return { onProbation, until, noticeDays: onProbation ? NOTICE_PROBATION_DAYS() : NOTICE_DAYS() };
}

async function remindHr(pool) {
  const { sql } = require("../db");
  const target = new Date(Date.parse(`${istToday()}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  const rows = (await pool.request().query("SELECT EmployeeId, EmployeeName, EmployeeCode, JoiningDate, ConfirmationDate FROM dbo.EmployeeMaster WHERE IsActive = 1 AND JoiningDate IS NOT NULL")).recordset;
  const due = rows.filter((r) => probationEnd(r.JoiningDate, r.ConfirmationDate) === target);
  if (!due.length) return 0;
  const { approvers } = require("./punchOutRequests");
  const { emitNotification } = require("./notify");
  const ids = await approvers(pool).catch(() => []);
  for (const r of due) for (const uid of ids) {
    await emitNotification(pool, uid, "probation_ending", "Probation ending in 7 days",
      `${r.EmployeeName} (${r.EmployeeCode}) — probation ends on ${target}. Confirm them (Employee Master → Confirmation Date) or extend.`, r.EmployeeId, "employee").catch(() => {});
  }
  void sql;
  return due.length;
}
let started = false;
function startProbationReminders() {
  if (started) return;
  started = true;
  const { getPool } = require("../db");
  const next = () => { const ist = Date.now() + 330 * 60_000; const d = new Date(ist); d.setUTCHours(9, 0, 0, 0); let t = d.getTime(); if (t <= ist) t += 86_400_000; return t - ist; };
  const loop = () => { const t = setTimeout(async () => { await remindHr(getPool()).catch((e) => console.warn("[probation] reminder:", e.message)); loop(); }, next()); t.unref?.(); };
  loop();
}

module.exports = { PAID_LEAVE_ON_PROBATION, probationEnd, status, remindHr, startProbationReminders, PROBATION_MONTHS, NOTICE_DAYS, NOTICE_PROBATION_DAYS };
