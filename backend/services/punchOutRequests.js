"use strict";
/**
 * Missed punch-out → "Incomplete" day → punch-out request → HR / Admin / Super Admin decides.
 *
 *   - A past day (IST) punched In with no Out is "Incomplete": shown in orange and NOT counted as attendance
 *     (calendar, Attendance Records, payroll treat it as absent).
 *   - The employee asks for the Out time (time + reason) from the Employee Portal or the app.
 *   - Everyone who can edit Attendance Records (and the full-access roles) is notified.
 *   - Approve → the Out time is recorded (HR edit), the day becomes Present. Reject → stays Incomplete.
 * Needs migration 749; every function is a no-op / clear error without it.
 */
const { sql } = require("../db");
const { emitNotification } = require("./notify");
const { hasFullAccess } = require("../middleware/role");
const { userHasEffectivePageRight } = require("../middleware/permissions");

const PAGE = "attendance-leave-overtime";
const IST_MIN = 330;

class PunchOutError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

let hasTable = null;
async function ready(pool) {
  if (hasTable !== true) hasTable = !!(await pool.request().query("SELECT OBJECT_ID('dbo.AttendancePunchOutRequest','U') AS t")).recordset[0].t;
  return hasTable;
}

const istToday = () => new Date(Date.now() + IST_MIN * 60_000).toISOString().slice(0, 10);
const ymd = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const istHHmm = (d) => new Date(new Date(d).getTime() + IST_MIN * 60_000).toISOString().slice(11, 16);
/** "YYYY-MM-DD" + "HH:mm" in IST → UTC Date. */
const istToUtc = (date, hhmm) => new Date(new Date(`${date}T${hhmm}:00Z`).getTime() - IST_MIN * 60_000);

/** Users who may decide: full-access roles, or an Edit right on Attendance Records. */
async function approvers(pool) {
  const users = (await pool.request().query(`
    SELECT u.id, u.RoleId, r.RName FROM dbo.users u LEFT JOIN dbo.Role r ON r.RId = u.RoleId
    WHERE ISNULL(u.discontinue, 0) = 0`)).recordset;
  const out = [];
  for (const u of users) {
    if (hasFullAccess(u.RName)) { out.push(u.id); continue; }
    try { if (await userHasEffectivePageRight(u.id, u.RoleId, PAGE, "edit")) out.push(u.id); } catch { /* skip */ }
  }
  return out;
}

async function userIdForEmployee(pool, employeeId) {
  const r = await pool.request().input("E", sql.Int, employeeId).query(`
    SELECT TOP 1 u.id FROM dbo.EmployeeMaster e JOIN dbo.users u ON LOWER(LTRIM(RTRIM(u.email))) = LOWER(LTRIM(RTRIM(e.Email)))
    WHERE e.EmployeeId = @E`);
  return r.recordset[0]?.id ?? null;
}

const shape = (x) => ({
  requestId: x.RequestId, attendanceId: x.AttendanceId, employeeId: x.EmployeeId,
  employeeName: x.EmployeeName ?? null, employeeCode: x.EmployeeCode ?? null, companyName: x.CompanyName ?? null,
  date: ymd(x.AttendanceDate), inTime: x.InTime ? new Date(x.InTime).toISOString() : null,
  requestedOutTime: new Date(x.RequestedOutTime).toISOString(), requestedOut: istHHmm(x.RequestedOutTime),
  reason: x.Reason, status: x.Status, requestedAt: new Date(x.RequestedAt).toISOString(),
  decidedAt: x.DecidedAt ? new Date(x.DecidedAt).toISOString() : null, decidedByName: x.DecidedByName ?? null, decisionNote: x.DecisionNote ?? null,
});

/** The employee's own Incomplete days (last 60 days) with any request on them. */
async function mine(pool, employeeId) {
  if (!(await ready(pool))) return { enabled: false, days: [] };
  const r = await pool.request().input("E", sql.Int, employeeId).input("T", sql.Date, istToday()).query(`
    SELECT a.AttendanceId, a.AttendanceDate, a.InTime,
           q.RequestId, q.RequestedOutTime, q.Reason, q.Status, q.RequestedAt, q.DecidedAt, q.DecidedByName, q.DecisionNote, q.EmployeeId
    FROM dbo.EmployeeAttendance a
    OUTER APPLY (SELECT TOP 1 * FROM dbo.AttendancePunchOutRequest x WHERE x.AttendanceId = a.AttendanceId ORDER BY x.RequestedAt DESC) q
    WHERE a.EmployeeId = @E AND a.OutTime IS NULL AND a.AttendanceDate < @T AND a.AttendanceDate >= DATEADD(DAY, -60, @T)
    ORDER BY a.AttendanceDate DESC`);
  return {
    enabled: true,
    days: r.recordset.map((x) => ({
      attendanceId: x.AttendanceId, date: ymd(x.AttendanceDate), inTime: new Date(x.InTime).toISOString(), inTimeIst: istHHmm(x.InTime),
      request: x.RequestId ? shape(x) : null,
    })),
  };
}

/** Employee asks for an Out time on one of their Incomplete days. */
async function create(pool, employee, { attendanceId, outTime, reason }, byEmail) {
  if (!(await ready(pool))) throw new PunchOutError("Punch-out requests are not set up on the server yet.", 503);
  const id = Number(attendanceId);
  const why = String(reason || "").trim();
  if (!Number.isInteger(id) || id <= 0) throw new PunchOutError("Pick the day.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(outTime || ""))) throw new PunchOutError("Enter the Out time as HH:mm.");
  if (why.length < 5) throw new PunchOutError("Write a reason (at least 5 characters).");
  const a = (await pool.request().input("Id", sql.Int, id).input("E", sql.Int, employee.EmployeeId)
    .query("SELECT AttendanceId, AttendanceDate, InTime, OutTime FROM dbo.EmployeeAttendance WHERE AttendanceId = @Id AND EmployeeId = @E")).recordset[0];
  if (!a) throw new PunchOutError("That attendance day was not found.", 404);
  if (a.OutTime) throw new PunchOutError("Out time is already recorded for that day.", 409);
  const date = ymd(a.AttendanceDate);
  if (date >= istToday()) throw new PunchOutError("Today is still open — punch out normally from the app.", 409);
  const out = istToUtc(date, outTime);
  if (out <= new Date(a.InTime)) throw new PunchOutError(`Out time must be after your In time (${istHHmm(a.InTime)}).`);
  try {
    await pool.request().input("A", sql.Int, id).input("E", sql.Int, employee.EmployeeId).input("D", sql.Date, date)
      .input("O", sql.DateTime2(0), out).input("R", sql.NVarChar(500), why.slice(0, 500)).input("B", sql.NVarChar(150), byEmail || null)
      .query(`INSERT INTO dbo.AttendancePunchOutRequest (AttendanceId, EmployeeId, AttendanceDate, RequestedOutTime, Reason, RequestedBy)
              VALUES (@A, @E, @D, @O, @R, @B)`);
  } catch (e) {
    if (/UX_AttendancePunchOutRequest_OnePending|duplicate key/i.test(e.message)) throw new PunchOutError("A request for that day is already waiting for HR.", 409);
    throw e;
  }
  const title = "Punch-out request";
  const body = `${employee.EmployeeName} asks to record Out ${outTime} on ${date}: ${why.slice(0, 120)}`;
  for (const uid of await approvers(pool)) {
    await emitNotification(pool, uid, "attendance_punch_out_request", title, body, id, "attendance", { push: true }).catch(() => {});
  }
  await require("./employeeNotify").notifyManager(pool, employee.EmployeeId, "attendance_punch_out_request", title, body, id, "attendance");
  return mine(pool, employee.EmployeeId);
}

/** HR list (default: Pending). */
async function list(pool, status = "Pending") {
  if (!(await ready(pool))) return { enabled: false, requests: [] };
  const st = ["Pending", "Approved", "Rejected"].includes(status) ? status : null;
  const r = await pool.request().input("S", sql.NVarChar(20), st).query(`
    SELECT TOP 300 q.*, e.EmployeeName, e.EmployeeCode, c.name AS CompanyName, a.InTime
    FROM dbo.AttendancePunchOutRequest q
    JOIN dbo.EmployeeMaster e ON e.EmployeeId = q.EmployeeId
    LEFT JOIN dbo.enterprise c ON c.id = e.CompanyId
    LEFT JOIN dbo.EmployeeAttendance a ON a.AttendanceId = q.AttendanceId
    WHERE (@S IS NULL OR q.Status = @S)
    ORDER BY CASE WHEN q.Status = N'Pending' THEN 0 ELSE 1 END, q.RequestedAt DESC`);
  return { enabled: true, requests: r.recordset.map(shape) };
}

/** Approve (records the Out time) or reject. `syncById` re-syncs the day's Attendance Record. */
async function decide(pool, user, requestId, approve, note, syncById) {
  if (!(await ready(pool))) throw new PunchOutError("Punch-out requests are not set up on the server yet.", 503);
  const memo = String(note || "").trim();
  if (!approve && memo.length < 3) throw new PunchOutError("Write why the request is rejected.");
  const q = (await pool.request().input("Id", sql.Int, Number(requestId))
    .query("SELECT * FROM dbo.AttendancePunchOutRequest WHERE RequestId = @Id")).recordset[0];
  if (!q) throw new PunchOutError("Request not found.", 404);
  if (q.Status !== "Pending") throw new PunchOutError(`Already ${q.Status.toLowerCase()}.`, 409);

  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const rq = () => new sql.Request(tx);
    const upd = await rq().input("Id", sql.Int, q.RequestId).input("S", sql.NVarChar(20), approve ? "Approved" : "Rejected")
      .input("U", sql.Int, user?.userId ?? user?.id ?? null).input("N", sql.NVarChar(150), user?.name || user?.email || null)
      .input("M", sql.NVarChar(500), memo || null)
      .query(`UPDATE dbo.AttendancePunchOutRequest SET Status = @S, DecidedAt = SYSUTCDATETIME(), DecidedBy = @U, DecidedByName = @N, DecisionNote = @M
              WHERE RequestId = @Id AND Status = N'Pending'`);
    if (!upd.rowsAffected[0]) throw new PunchOutError("Someone else decided it just now — refresh.", 409);
    if (approve) {
      const r = await rq().input("A", sql.Int, q.AttendanceId).input("O", sql.DateTime2(0), q.RequestedOutTime).query(`
        UPDATE dbo.EmployeeAttendanceBreak SET BreakEnd = @O WHERE AttendanceId = @A AND BreakEnd IS NULL AND BreakStart < @O;
        UPDATE dbo.EmployeeAttendance SET OutTime = @O, IsHrEdited = 1, UpdatedAt = SYSUTCDATETIME()
        WHERE AttendanceId = @A AND OutTime IS NULL AND InTime < @O;`);
      if (!r.rowsAffected[r.rowsAffected.length - 1]) throw new PunchOutError("The day already has an Out time, or the time is before In — reject this request.", 409);
    }
    await tx.commit();
  } catch (e) {
    await tx.rollback().catch(() => {});
    throw e;
  }
  if (approve && syncById) await syncById(pool, q.AttendanceId);
  const uid = await userIdForEmployee(pool, q.EmployeeId).catch(() => null);
  if (uid) {
    await emitNotification(pool, uid, "attendance_punch_out_decided",
      approve ? "Punch-out approved" : "Punch-out rejected",
      approve ? `Out ${istHHmm(q.RequestedOutTime)} on ${ymd(q.AttendanceDate)} is recorded — the day now counts.` : `${ymd(q.AttendanceDate)}: ${memo}`,
      q.AttendanceId, "attendance", { push: true }).catch(() => {});
  }
  return { ok: true };
}

/** Past punch days with no Out → Attendance Record "Incomplete" (only rows the punch created). */
async function markIncomplete(pool) {
  if (!(await ready(pool))) return 0;
  const r = await pool.request().input("T", sql.Date, istToday()).query(`
    UPDATE r SET Status = N'Incomplete', UpdatedAt = SYSUTCDATETIME()
    FROM dbo.AttendanceRecord r JOIN dbo.EmployeeAttendance p ON p.EmployeeId = r.EmployeeId AND p.AttendanceDate = r.AttendanceDate
    WHERE r.Source = N'Punch' AND r.Status = N'Present' AND p.OutTime IS NULL AND p.AttendanceDate < @T`);
  return r.rowsAffected[0] || 0;
}

let timer = null;
function startIncompleteSweep() {
  if (timer) return;
  const { getPool } = require("../db");
  const run = async () => {
    try {
      const n = await markIncomplete(getPool());
      if (n) console.log(`[punch-out] ${n} day(s) marked Incomplete`);
    } catch (e) {
      console.error("[punch-out] sweep failed:", e.message);
    }
  };
  setTimeout(run, 90 * 1000);
  timer = setInterval(run, 60 * 60 * 1000);
  timer.unref?.();
}

module.exports = { mine, create, list, decide, markIncomplete, startIncompleteSweep, PunchOutError, istToday, approvers };
