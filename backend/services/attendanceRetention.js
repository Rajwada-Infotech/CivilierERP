"use strict";
/**
 * Attendance data retention — runs every day at 3:00 AM IST (and 5 minutes after the server starts).
 * Records the law expects (attendance / muster: Payment of Wages, Shops & Establishments, PF/ESI — 3 years) are kept
 * 3 years; detail that only supports day-to-day checks is removed much sooner:
 *   • 3 years : Punch In/Out days, breaks, movement / trips (they decide break and net hours), daily attendance
 *               summary, HR correction / audit history, week-off choices, this clean-up's own log
 *   • 1 year  : punch-out correction requests (the decision is kept in the day and its audit)
 *   • 90 days : GPS location points, face-match details
 *   (Punch photos follow their own rule in services/punchPhotos.js: kept for the day, deleted at the employee's next
 *    Punch In, and all deleted when the employee leaves.)
 *   • 1 day   : used / expired single-use punch codes
 * Deleted in small batches so the live database isn't locked. Each run is logged in dbo.AttendanceRetentionLog
 * (migration 765) and the server log. Periods can be shortened (never lengthened) with ATTENDANCE_RETENTION_DAYS,
 * ATTENDANCE_REQUEST_RETENTION_DAYS and ATTENDANCE_GPS_FACE_RETENTION_DAYS; ATTENDANCE_RETENTION_DISABLED=true stops it.
 * Not covered here: Security / Worker attendance (other modules), leave records, payroll results and payslips.
 */
const { getPool, sql } = require("../db");

const MAX_DAYS = 3 * 365 + 1;   // 3 years
const MAX_REQUEST_DAYS = 365;     // 1 year
const MAX_SHORT_DAYS = 90;
const days = (name, max) => { const n = Number(process.env[name]); return Number.isInteger(n) && n > 0 ? Math.min(n, max) : max; };
const BATCH = 2000;

const exists = async (pool, table) => !!(await pool.request().query(`SELECT OBJECT_ID(N'dbo.${table}', 'U') AS t`)).recordset[0].t;

/** Deletes in batches until nothing older is left; returns the rows deleted. `where` uses @Cut. */
async function purge(pool, table, where, cut) {
  if (!(await exists(pool, table))) return 0;
  let total = 0;
  for (;;) {
    const r = await pool.request().input("Cut", sql.DateTime2(0), cut).query(`DELETE TOP (${BATCH}) FROM dbo.${table} WHERE ${where}`);
    total += r.rowsAffected[0];
    if (r.rowsAffected[0] < BATCH) return total;
  }
}

async function run(pool = getPool(), now = new Date()) {
  const longDays = days("ATTENDANCE_RETENTION_DAYS", MAX_DAYS);
  const requestDays = days("ATTENDANCE_REQUEST_RETENTION_DAYS", MAX_REQUEST_DAYS);
  const shortDays = days("ATTENDANCE_GPS_FACE_RETENTION_DAYS", MAX_SHORT_DAYS);
  // Cut-offs as IST dates: everything strictly before them goes; today's retention window is never touched.
  const istToday = new Date(now.getTime() + 330 * 60_000); istToday.setUTCHours(0, 0, 0, 0);
  const longCut = new Date(istToday.getTime() - longDays * 86_400_000);
  const shortCut = new Date(istToday.getTime() - shortDays * 86_400_000);
  const requestCut = new Date(istToday.getTime() - requestDays * 86_400_000);
  // Same moments in UTC for the columns stored in UTC.
  const longCutUtc = new Date(longCut.getTime() - 330 * 60_000);
  const shortCutUtc = new Date(shortCut.getTime() - 330 * 60_000);

  const started = new Date();
  const deleted = {};
  const logOk = await exists(pool, "AttendanceRetentionLog");
  let runId = null;
  if (logOk) runId = (await pool.request().input("S", sql.DateTime2(0), started)
    .query("INSERT INTO dbo.AttendanceRetentionLog (StartedAt) OUTPUT INSERTED.RunId VALUES (@S)")).recordset[0].RunId;
  try {
    // 90 days
    deleted.EmployeeLocationPoint = await purge(pool, "EmployeeLocationPoint", "PointAt < @Cut", shortCutUtc);
    deleted.EmployeeFaceVerification = await purge(pool, "EmployeeFaceVerification", "CreatedAt < @Cut", shortCutUtc);
    deleted.ClientErrorLog = await purge(pool, "ClientErrorLog", "LastAt < @Cut", shortCutUtc); // app errors: 90 days
    deleted.AttendanceChallenge = await purge(pool, "AttendanceChallenge", "ExpiresAt < @Cut", new Date(now.getTime() - 86_400_000)); // single-use codes
    // 1 year
    deleted.AttendancePunchOutRequest = await purge(pool, "AttendancePunchOutRequest", "AttendanceDate < CAST(@Cut AS DATE)", requestCut);
    // 3 years — children first (audit and requests have no cascade), then the days (breaks, movement, points cascade).
    const oldDay = "AttendanceId IN (SELECT AttendanceId FROM dbo.EmployeeAttendance WHERE AttendanceDate < CAST(@Cut AS DATE))";
    deleted.EmployeeAttendanceAudit = await purge(pool, "EmployeeAttendanceAudit", `ChangedAt < @Cut OR ${oldDay}`, longCutUtc);
    deleted.AttendancePunchOutRequest += await purge(pool, "AttendancePunchOutRequest", oldDay, longCut);
    deleted.EmployeeAttendanceBreak = await purge(pool, "EmployeeAttendanceBreak", oldDay, longCut);
    deleted.EmployeeAttendanceMovement = await purge(pool, "EmployeeAttendanceMovement", oldDay, longCut);
    deleted.EmployeeLocationPoint += await purge(pool, "EmployeeLocationPoint", oldDay, longCut);
    deleted.EmployeeAttendance = await purge(pool, "EmployeeAttendance", "AttendanceDate < CAST(@Cut AS DATE)", longCut);
    deleted.AttendanceRecord = await purge(pool, "AttendanceRecord", "AttendanceDate < CAST(@Cut AS DATE)", longCut);
    deleted.EmployeeWeekOffChoice = await purge(pool, "EmployeeWeekOffChoice", "OffDate < CAST(@Cut AS DATE)", longCut);
    // The clean-up's own log: kept as long as the records.
    deleted.AttendanceRetentionLog = await purge(pool, "AttendanceRetentionLog", "StartedAt < @Cut", longCutUtc);

    const ms = Date.now() - started.getTime();
    if (runId) await pool.request().input("Id", sql.Int, runId).input("D", sql.NVarChar(sql.MAX), JSON.stringify(deleted)).input("Ms", sql.Int, ms)
      .query("UPDATE dbo.AttendanceRetentionLog SET FinishedAt = SYSUTCDATETIME(), DurationMs = @Ms, Ok = 1, Deleted = @D WHERE RunId = @Id");
    const total = Object.values(deleted).reduce((s, n) => s + n, 0);
    console.log(`[attendance-retention] done in ${ms} ms — ${total} row(s) deleted ${JSON.stringify(deleted)}`);
    return deleted;
  } catch (e) {
    const ms = Date.now() - started.getTime();
    console.error("[attendance-retention] failed:", e.message);
    if (runId) await pool.request().input("Id", sql.Int, runId).input("D", sql.NVarChar(sql.MAX), JSON.stringify(deleted)).input("Ms", sql.Int, ms)
      .input("E", sql.NVarChar(2000), String(e.message).slice(0, 2000))
      .query("UPDATE dbo.AttendanceRetentionLog SET FinishedAt = SYSUTCDATETIME(), DurationMs = @Ms, Ok = 0, Deleted = @D, Error = @E WHERE RunId = @Id").catch(() => {});
    throw e;
  }
}

/** ms until the next 3:00 AM IST. */
function msToNextRun(now = Date.now()) {
  const ist = now + 330 * 60_000;
  const d = new Date(ist); d.setUTCHours(3, 0, 0, 0);
  let next = d.getTime();
  if (next <= ist) next += 86_400_000;
  return next - ist;
}

let started = false;
function startAttendanceRetention() {
  if (started || process.env.ATTENDANCE_RETENTION_DISABLED === "true") return;
  started = true;
  const tick = () => run(getPool()).catch(() => {});
  setTimeout(tick, 5 * 60_000).unref?.();
  const daily = () => { const t = setTimeout(async () => { await tick(); daily(); }, msToNextRun()); t.unref?.(); };
  daily();
}

module.exports = { run, startAttendanceRetention, msToNextRun };
