"use strict";
/**
 * Employee requests that HR decides (migration 771):
 *
 *  Attendance correction
 *    MissedDay  — "I worked but forgot to punch": the employee gives In (and Out) for a past day with no record.
 *    WrongTime  — "my In / Out is wrong": a past punched day, with the correct In / Out.
 *    Approve → the day is created (hrCreateRecord) or corrected (hrUpdateRecord) as an HR edit, audited with the request;
 *    reject → nothing changes. The employee is told on their phone either way.
 *
 *  Comp-off
 *    The employee worked on their week off or a holiday and asks for comp-off (1 day, or 0.5 for a short day).
 *    Approve → that many days of "Comp Off" leave are credited for the year (services/leaveLedger.js), which the
 *    employee then applies for like any leave.
 *
 * Everyone who can edit Attendance Records is notified of a new request. Times are IST "HH:mm" on the given date.
 */
const { sql } = require("../db");
const { emitNotification } = require("./notify");
const { notifyEmployee } = require("./employeeNotify");

const IST_MIN = 330;
class RequestError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const istToday = () => new Date(Date.now() + IST_MIN * 60_000).toISOString().slice(0, 10);
const istHHmm = (d) => new Date(new Date(d).getTime() + IST_MIN * 60_000).toISOString().slice(11, 16);
const istAt = (date, hhmm) => new Date(Date.parse(`${date}T${hhmm}:00+05:30`));
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let ready_ = null;
async function ready(pool) {
  if (ready_ !== true) ready_ = !!(await pool.request().query("SELECT OBJECT_ID('dbo.CompOffRequest', 'U') AS t")).recordset[0]?.t;
  return ready_;
}
async function need(pool) {
  if (!(await ready(pool))) throw new RequestError("Attendance requests are not set up on the server yet (migration 771).", 503);
}

/** Everyone who decides attendance requests (same people as punch-out requests). */
async function tellApprovers(pool, type, title, body, refId) {
  const { approvers } = require("./punchOutRequests");
  for (const uid of await approvers(pool).catch(() => [])) {
    await emitNotification(pool, uid, type, title, body, refId, "attendance", { push: true }).catch(() => {});
  }
}

// ─── Attendance correction ───────────────────────────────────────────────────

const shapeCorrection = (x) => ({
  requestId: x.RequestId, employeeId: x.EmployeeId, employeeName: x.EmployeeName ?? null, employeeCode: x.EmployeeCode ?? null,
  companyName: x.CompanyName ?? null, date: ymd(x.AttendanceDate), kind: x.Kind, attendanceId: x.AttendanceId ?? null,
  currentIn: x.CurIn ? istHHmm(x.CurIn) : null, currentOut: x.CurOut ? istHHmm(x.CurOut) : null,
  requestedIn: istHHmm(x.RequestedIn), requestedOut: x.RequestedOut ? istHHmm(x.RequestedOut) : null,
  reason: x.Reason, status: x.Status, requestedAt: new Date(x.RequestedAt).toISOString(),
  decidedAt: x.DecidedAt ? new Date(x.DecidedAt).toISOString() : null, decidedByName: x.DecidedByName ?? null, decisionNote: x.DecisionNote ?? null,
});

const CORRECTION_SELECT = `
  SELECT q.*, e.EmployeeName, e.EmployeeCode, c.name AS CompanyName, a.InTime AS CurIn, a.OutTime AS CurOut
  FROM dbo.AttendanceCorrectionRequest q
  JOIN dbo.EmployeeMaster e ON e.EmployeeId = q.EmployeeId
  LEFT JOIN dbo.enterprise c ON c.id = e.CompanyId
  LEFT JOIN dbo.EmployeeAttendance a ON a.EmployeeId = q.EmployeeId AND a.AttendanceDate = q.AttendanceDate`;

/** The employee's own correction requests (last 90 days). */
async function myCorrections(pool, employeeId) {
  if (!(await ready(pool))) return { enabled: false, requests: [] };
  const r = await pool.request().input("E", sql.Int, employeeId)
    .query(`${CORRECTION_SELECT} WHERE q.EmployeeId = @E AND q.RequestedAt >= DATEADD(DAY, -90, SYSUTCDATETIME()) ORDER BY q.RequestedAt DESC`);
  return { enabled: true, requests: r.recordset.map(shapeCorrection) };
}

/** Employee asks to add a missed day or correct a punched day. */
async function createCorrection(pool, employee, { date, inTime, outTime, reason }, byEmail) {
  await need(pool);
  const d = String(date || "");
  const why = String(reason || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new RequestError("Pick the date.");
  if (d >= istToday()) throw new RequestError("Only a past day can be corrected — today, punch normally from the app.");
  if (d < addDays(istToday(), -60)) throw new RequestError("Only the last 60 days can be corrected — ask HR for older days.");
  if (!HHMM.test(String(inTime || ""))) throw new RequestError("Enter the In time as HH:mm.");
  if (outTime && !HHMM.test(String(outTime))) throw new RequestError("Enter the Out time as HH:mm.");
  if (why.length < 5) throw new RequestError("Write a reason (at least 5 characters).");
  const inAt = istAt(d, inTime);
  const outAt = outTime ? istAt(d, outTime) : null;
  if (outAt && outAt <= inAt) throw new RequestError("Out time must be after the In time.");
  const day = (await pool.request().input("E", sql.Int, employee.EmployeeId).input("D", sql.Date, d)
    .query("SELECT AttendanceId, InTime, OutTime FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND AttendanceDate = @D")).recordset[0];
  const kind = day ? "WrongTime" : "MissedDay";
  if (kind === "MissedDay" && !outAt) throw new RequestError("Give both the In and the Out time for a day you forgot to punch.");
  if (day && +new Date(day.InTime) === +inAt && (outAt ? +new Date(day.OutTime || 0) === +outAt : true))
    throw new RequestError("Those are already the recorded times — nothing to correct.");
  try {
    await pool.request().input("E", sql.Int, employee.EmployeeId).input("D", sql.Date, d).input("K", sql.NVarChar(20), kind)
      .input("A", sql.Int, day?.AttendanceId ?? null).input("I", sql.DateTime2(0), inAt).input("O", sql.DateTime2(0), outAt)
      .input("R", sql.NVarChar(500), why.slice(0, 500)).input("B", sql.NVarChar(150), byEmail || null)
      .query(`INSERT INTO dbo.AttendanceCorrectionRequest (EmployeeId, AttendanceDate, Kind, AttendanceId, RequestedIn, RequestedOut, Reason, RequestedBy)
              VALUES (@E, @D, @K, @A, @I, @O, @R, @B)`);
  } catch (e) {
    if (/UX_AttCorrection_OnePending|duplicate key/i.test(e.message)) throw new RequestError("A request for that day is already waiting for HR.", 409);
    throw e;
  }
  await tellApprovers(pool, "attendance_correction_request", "Attendance correction request",
    `${employee.EmployeeName}: ${kind === "MissedDay" ? "forgot to punch" : "wrong time"} on ${d} — In ${inTime}${outTime ? `, Out ${outTime}` : ""}. ${why.slice(0, 100)}`, null);
  await require("./employeeNotify").notifyManager(pool, employee.EmployeeId, "attendance_correction_request", "Attendance correction request",
    `${employee.EmployeeName}: ${kind === "MissedDay" ? "forgot to punch" : "wrong time"} on ${d}`);
  return myCorrections(pool, employee.EmployeeId);
}

/** HR list (default: Pending). */
async function listCorrections(pool, status = "Pending") {
  if (!(await ready(pool))) return { enabled: false, requests: [] };
  const st = ["Pending", "Approved", "Rejected"].includes(status) ? status : null;
  const r = await pool.request().input("S", sql.NVarChar(20), st)
    .query(`${CORRECTION_SELECT.replace("SELECT q.*", "SELECT TOP 300 q.*")} WHERE (@S IS NULL OR q.Status = @S)
            ORDER BY CASE WHEN q.Status = N'Pending' THEN 0 ELSE 1 END, q.RequestedAt DESC`);
  return { enabled: true, requests: r.recordset.map(shapeCorrection) };
}

/** Approve (creates / corrects the day as an HR edit) or reject (note required). */
async function decideCorrection(pool, user, requestId, approve, note) {
  await need(pool);
  const memo = String(note || "").trim();
  if (!approve && memo.length < 3) throw new RequestError("Write why the request is rejected.");
  const q = (await pool.request().input("Id", sql.Int, Number(requestId)).query("SELECT * FROM dbo.AttendanceCorrectionRequest WHERE RequestId = @Id")).recordset[0];
  if (!q) throw new RequestError("Request not found.", 404);
  if (q.Status !== "Pending") throw new RequestError(`Already ${q.Status.toLowerCase()}.`, 409);
  const actor = user?.email || user?.name || null;
  const date = ymd(q.AttendanceDate);
  let attendanceId = q.AttendanceId;
  if (approve) {
    const ea = require("./employeeAttendance");
    const why = `Correction request #${q.RequestId} (employee): ${q.Reason}${memo ? ` · HR: ${memo}` : ""}`.slice(0, 500);
    const day = (await pool.request().input("E", sql.Int, q.EmployeeId).input("D", sql.Date, date)
      .query("SELECT AttendanceId FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND AttendanceDate = @D")).recordset[0];
    try {
      if (day) {
        await ea.hrUpdateRecord(pool, day.AttendanceId, { inTime: q.RequestedIn.toISOString(), ...(q.RequestedOut ? { outTime: q.RequestedOut.toISOString() } : {}), reason: why }, actor);
        attendanceId = day.AttendanceId;
      } else {
        if (!q.RequestedOut) throw new RequestError("This request has no Out time — reject it and ask the employee for both times.", 409);
        const rec = await ea.hrCreateRecord(pool, { employeeId: q.EmployeeId, inTime: q.RequestedIn.toISOString(), outTime: q.RequestedOut.toISOString(), reason: why }, actor);
        attendanceId = rec?.attendanceId ?? null;
      }
    } catch (e) {
      if (e instanceof RequestError) throw e;
      throw new RequestError(e.message || "Couldn't apply the correction.", e.status || 409);
    }
  }
  const upd = await pool.request().input("Id", sql.Int, q.RequestId).input("S", sql.NVarChar(20), approve ? "Approved" : "Rejected")
    .input("U", sql.Int, user?.userId ?? user?.id ?? null).input("N", sql.NVarChar(150), user?.name || user?.email || null)
    .input("M", sql.NVarChar(500), memo || null).input("A", sql.Int, attendanceId ?? null)
    .query(`UPDATE dbo.AttendanceCorrectionRequest SET Status = @S, DecidedAt = SYSUTCDATETIME(), DecidedBy = @U, DecidedByName = @N, DecisionNote = @M,
              AttendanceId = ISNULL(@A, AttendanceId) WHERE RequestId = @Id AND Status = N'Pending'`);
  if (!upd.rowsAffected[0]) throw new RequestError("Someone else decided it just now — refresh.", 409);
  await notifyEmployee(pool, q.EmployeeId, "attendance_correction_decided",
    approve ? "Attendance corrected" : "Correction request rejected",
    approve ? `${date}: In ${istHHmm(q.RequestedIn)}${q.RequestedOut ? `, Out ${istHHmm(q.RequestedOut)}` : ""} is recorded.` : `${date}: ${memo}`,
    attendanceId, "attendance");
  return { ok: true };
}

// ─── Comp-off ────────────────────────────────────────────────────────────────

const shapeCompOff = (x) => ({
  requestId: x.RequestId, employeeId: x.EmployeeId, employeeName: x.EmployeeName ?? null, employeeCode: x.EmployeeCode ?? null,
  companyName: x.CompanyName ?? null, workDate: ymd(x.WorkDate), days: Number(x.Days), reason: x.Reason, status: x.Status,
  inTime: x.InTime ? istHHmm(x.InTime) : null, outTime: x.OutTime ? istHHmm(x.OutTime) : null,
  hours: x.InTime && x.OutTime ? Math.round(((new Date(x.OutTime) - new Date(x.InTime)) / 3_600_000) * 10) / 10 : null,
  requestedAt: new Date(x.RequestedAt).toISOString(), decidedAt: x.DecidedAt ? new Date(x.DecidedAt).toISOString() : null,
  decidedByName: x.DecidedByName ?? null, decisionNote: x.DecisionNote ?? null,
});
const COMPOFF_SELECT = `
  SELECT q.*, e.EmployeeName, e.EmployeeCode, c.name AS CompanyName, a.InTime, a.OutTime
  FROM dbo.CompOffRequest q
  JOIN dbo.EmployeeMaster e ON e.EmployeeId = q.EmployeeId
  LEFT JOIN dbo.enterprise c ON c.id = e.CompanyId
  LEFT JOIN dbo.EmployeeAttendance a ON a.EmployeeId = q.EmployeeId AND a.AttendanceDate = q.WorkDate`;

/** Days in the last 60 the employee worked (punched In and Out) on their week off or a holiday, and any request on them. */
async function compOffDays(pool, employeeId) {
  const from = addDays(istToday(), -60), to = addDays(istToday(), -1);
  const worked = (await pool.request().input("E", sql.Int, employeeId).input("F", sql.Date, from).input("T", sql.Date, to).query(`
    SELECT a.AttendanceId, CONVERT(char(10), a.AttendanceDate, 23) AS D, a.InTime, a.OutTime, h.HolidayName
    FROM dbo.EmployeeAttendance a LEFT JOIN dbo.HolidayMaster h ON h.HolidayDate = a.AttendanceDate AND h.IsActive = 1
    WHERE a.EmployeeId = @E AND a.AttendanceDate BETWEEN @F AND @T AND a.OutTime IS NOT NULL ORDER BY a.AttendanceDate DESC`)).recordset;
  const wk = await require("./weekOff").forEmployee(pool, employeeId, from, to);
  return worked.filter((w) => w.HolidayName || wk.isOff(w.D)).map((w) => ({
    date: w.D, kind: w.HolidayName ? `Holiday — ${w.HolidayName}` : "Week off", attendanceId: w.AttendanceId,
    inTime: istHHmm(w.InTime), outTime: istHHmm(w.OutTime), hours: Math.round(((new Date(w.OutTime) - new Date(w.InTime)) / 3_600_000) * 10) / 10,
  }));
}

/** The employee's comp-off: days they can ask for, their requests, and the balance comes from the leave ledger. */
async function myCompOff(pool, employeeId) {
  if (!(await ready(pool))) return { enabled: false, eligible: [], requests: [] };
  const requests = (await pool.request().input("E", sql.Int, employeeId)
    .query(`${COMPOFF_SELECT} WHERE q.EmployeeId = @E AND q.RequestedAt >= DATEADD(DAY, -365, SYSUTCDATETIME()) ORDER BY q.WorkDate DESC`)).recordset.map(shapeCompOff);
  const taken = new Set(requests.filter((r) => r.status !== "Rejected").map((r) => r.workDate));
  return { enabled: true, eligible: (await compOffDays(pool, employeeId)).filter((d) => !taken.has(d.date)), requests };
}

async function createCompOff(pool, employee, { date, days, reason }) {
  await need(pool);
  const d = String(date || "");
  const n = Number(days);
  const why = String(reason || "").trim();
  if (n !== 1 && n !== 0.5) throw new RequestError("Choose a full day or half a day.");
  if (why.length < 5) throw new RequestError("Write what work you did (at least 5 characters).");
  const day = (await compOffDays(pool, employee.EmployeeId)).find((x) => x.date === d);
  if (!day) throw new RequestError("Comp-off can only be asked for a week off or holiday you worked (punched In and Out) in the last 60 days.");
  try {
    await pool.request().input("E", sql.Int, employee.EmployeeId).input("D", sql.Date, d).input("A", sql.Int, day.attendanceId)
      .input("N", sql.Decimal(3, 1), n).input("R", sql.NVarChar(500), why.slice(0, 500))
      .query("INSERT INTO dbo.CompOffRequest (EmployeeId, WorkDate, AttendanceId, Days, Reason) VALUES (@E, @D, @A, @N, @R)");
  } catch (e) {
    if (/UX_CompOff_Day|duplicate key/i.test(e.message)) throw new RequestError("Comp-off for that day is already asked or approved.", 409);
    throw e;
  }
  await require("./employeeNotify").notifyManager(pool, employee.EmployeeId, "comp_off_request", "Comp-off request", `${employee.EmployeeName} worked on ${d} and asks for comp-off`);
  await tellApprovers(pool, "comp_off_request", "Comp-off request",
    `${employee.EmployeeName} worked on ${d} (${day.kind}, ${day.hours} h) and asks for ${n === 1 ? "1 day" : "half a day"} comp-off. ${why.slice(0, 100)}`, day.attendanceId);
  return myCompOff(pool, employee.EmployeeId);
}

async function listCompOff(pool, status = "Pending") {
  if (!(await ready(pool))) return { enabled: false, requests: [] };
  const st = ["Pending", "Approved", "Rejected"].includes(status) ? status : null;
  const r = await pool.request().input("S", sql.NVarChar(20), st)
    .query(`${COMPOFF_SELECT.replace("SELECT q.*", "SELECT TOP 300 q.*")} WHERE (@S IS NULL OR q.Status = @S)
            ORDER BY CASE WHEN q.Status = N'Pending' THEN 0 ELSE 1 END, q.RequestedAt DESC`);
  return { enabled: true, requests: r.recordset.map(shapeCompOff) };
}

/** Approve (optionally changing the days, e.g. full → half) or reject (note required). */
async function decideCompOff(pool, user, requestId, approve, note, days) {
  await need(pool);
  const memo = String(note || "").trim();
  if (!approve && memo.length < 3) throw new RequestError("Write why the request is rejected.");
  const q = (await pool.request().input("Id", sql.Int, Number(requestId)).query("SELECT * FROM dbo.CompOffRequest WHERE RequestId = @Id")).recordset[0];
  if (!q) throw new RequestError("Request not found.", 404);
  if (q.Status !== "Pending") throw new RequestError(`Already ${q.Status.toLowerCase()}.`, 409);
  const n = days === undefined || days === null || days === "" ? Number(q.Days) : Number(days);
  if (approve && n !== 1 && n !== 0.5) throw new RequestError("Comp-off is a full day or half a day.");
  const upd = await pool.request().input("Id", sql.Int, q.RequestId).input("S", sql.NVarChar(20), approve ? "Approved" : "Rejected")
    .input("N", sql.Decimal(3, 1), approve ? n : Number(q.Days)).input("U", sql.Int, user?.userId ?? user?.id ?? null)
    .input("B", sql.NVarChar(150), user?.name || user?.email || null).input("M", sql.NVarChar(500), memo || null)
    .query(`UPDATE dbo.CompOffRequest SET Status = @S, Days = @N, DecidedAt = SYSUTCDATETIME(), DecidedBy = @U, DecidedByName = @B, DecisionNote = @M
            WHERE RequestId = @Id AND Status = N'Pending'`);
  if (!upd.rowsAffected[0]) throw new RequestError("Someone else decided it just now — refresh.", 409);
  const date = ymd(q.WorkDate);
  await notifyEmployee(pool, q.EmployeeId, "comp_off_decided", approve ? "Comp-off approved" : "Comp-off rejected",
    approve ? `${n === 1 ? "1 day" : "Half a day"} of Comp Off leave is added for working on ${date}. Apply for it in Leave.` : `${date}: ${memo}`,
    q.AttendanceId, "attendance");
  return { ok: true };
}

module.exports = {
  RequestError, ready, myCorrections, createCorrection, listCorrections, decideCorrection,
  myCompOff, createCompOff, listCompOff, decideCompOff, compOffDays,
};
