"use strict";
/**
 * Automatic punch-out (migration 754). A day still punched In at 11:59 PM IST is closed by the server, so location
 * tracking stops and the evening at home is never counted as an "Outside office" trip or a break.
 *
 * The Out time is the moment GPS last saw the employee at work (EmployeeLocationPoint, readings up to 11:59 PM):
 *   1. they left — the first reliable "Outside" reading after their last "Inside" / "Office" reading
 *      (the same moment an Outside trip is back-dated to); else
 *   2. they never left — their last "Inside" / "Office" / "Uncertain" reading; else
 *   3. no reading after Punch In — one second after In (nothing is counted; HR sets the real time).
 * Breaks, trips and visits after that moment are cut off there (trips that started after it are dismissed, so they
 * neither count as a break nor ask a reason). The day counts as Present with that Out time — no HR approval; HR sees it
 * highlighted and can correct it. Before their next Punch In the employee is asked why they didn't punch out.
 *
 * Runs once at 11:59 PM IST and once when the server starts (catches a night the server was down), and for one
 * employee whenever their attendance screen loads (so the prompt is right even if the nightly run was missed). Days with a punch-out request still waiting for HR are left to that request.
 */
const { sql } = require("../db");

const IST_MIN = 330;
const CUTOFF_MIN = 23 * 60 + 59;   // 11:59 PM IST
const BACKLOG_DAYS = 7;            // open days older than this stay in the punch-out request flow
const REASON_DAYS = 14;            // auto punched-out days the employee is still asked about

class AutoOutError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Columns present once migration 754 has run: cached once found.
let ready = false;
const isReady = async (pool) => ready || (ready = !!(await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeAttendance', 'AutoOutAt') AS c")).recordset[0].c);
let pointsKnown = false;
const hasPoints = async (pool) => pointsKnown || (pointsKnown = !!(await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeLocationPoint', 'U') AS t")).recordset[0].t);
let requestsKnown = false;
const hasRequests = async (pool) => requestsKnown || (requestsKnown = !!(await pool.request().query("SELECT OBJECT_ID('dbo.AttendancePunchOutRequest', 'U') AS t")).recordset[0].t);
let movementCols = null; // "none" | "basic" | "audit"
async function movementKind(pool) {
  if (movementCols && movementCols !== "none") return movementCols;
  const t = (await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeAttendanceMovement', 'U') AS t, COL_LENGTH('dbo.EmployeeAttendanceMovement', 'AutoDismissed') AS d")).recordset[0];
  return (movementCols = !t.t ? "none" : t.d ? "audit" : "basic");
}

/** 11:59 PM IST of an attendance date (YYYY-MM-DD) as a UTC Date. */
const cutoffOf = (date) => new Date(new Date(`${String(date).slice(0, 10)}T00:00:00Z`).getTime() + (CUTOFF_MIN - IST_MIN) * 60_000);
const istHHmm = (d) => {
  const t = new Date(new Date(d).getTime() + IST_MIN * 60_000);
  const h = t.getUTCHours();
  return `${String(h % 12 || 12).padStart(2, "0")}:${String(t.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};
const istDay = (date) => new Date(`${String(date).slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const ymd = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
// SQL: the attendance date's 11:59 PM IST in UTC.
const CUTOFF_SQL = `DATEADD(MINUTE, ${CUTOFF_MIN - IST_MIN}, CAST(a.AttendanceDate AS DATETIME2(0)))`;

/** When GPS last saw the employee at work, between In and the cut-off. → { at: Date, note } */
async function lastSeenAtWork(pool, a, cut) {
  const inT = new Date(a.InTime);
  const fallback = { at: new Date(inT.getTime() + 1000), note: "No location reading after Punch In — nothing counted; HR to set the Out time" };
  if (!(await hasPoints(pool))) return fallback;
  const q = (extra, order) => pool.request().input("A", sql.Int, a.AttendanceId).input("In", sql.DateTime2(0), inT).input("Cut", sql.DateTime2(0), cut)
    .query(`SELECT TOP 1 p.PointAt, p.Result, w.LocationName FROM dbo.EmployeeLocationPoint p
            LEFT JOIN dbo.WorkLocationMaster w ON w.LocationId = p.LocationId
            WHERE p.AttendanceId = @A AND p.PointAt >= @In AND p.PointAt <= @Cut ${extra} ORDER BY p.PointAt ${order}, p.PointId ${order}`)
    .then((r) => r.recordset[0] || null);
  const lastIn = await q("AND p.Result IN (N'Inside', N'Office')", "DESC");
  const after = lastIn ? new Date(lastIn.PointAt) : inT;
  // 1. Left: the first reliable Outside reading after the last reading at work.
  const left = await pool.request().input("A", sql.Int, a.AttendanceId).input("After", sql.DateTime2(0), after).input("Cut", sql.DateTime2(0), cut)
    .query(`SELECT TOP 1 PointAt FROM dbo.EmployeeLocationPoint WHERE AttendanceId = @A AND Result = N'Outside' AND PointAt > @After AND PointAt <= @Cut
            ORDER BY PointAt, PointId`).then((r) => r.recordset[0] || null);
  if (left) {
    return { at: new Date(left.PointAt), note: lastIn
      ? `Left ${lastIn.LocationName || "the office"} at ${istHHmm(left.PointAt)} (first GPS reading outside; last inside ${istHHmm(lastIn.PointAt)}) and did not come back`
      : `First GPS reading outside the office at ${istHHmm(left.PointAt)} — no reading inside after Punch In` };
  }
  // 2. Never left: the last reading at work (inside, at another office, or close to the office line).
  const last = await q("AND p.Result IN (N'Inside', N'Office', N'Uncertain')", "DESC");
  if (last && new Date(last.PointAt) > inT) {
    return { at: new Date(last.PointAt), note: `Last GPS reading at ${last.LocationName || "work"} at ${istHHmm(last.PointAt)} (${last.Result.toLowerCase()}); no reading after it` };
  }
  return fallback;
}

/** Close one open attendance day at the time GPS last saw the employee at work. Returns true if it closed it. */
async function closeDay(pool, a) {
  const cut = cutoffOf(a.AttendanceDate);
  const seen = await lastSeenAtWork(pool, a, cut);
  const out = seen.at > cut ? cut : seen.at;
  const mk = await movementKind(pool);
  const tx = new sql.Transaction(pool);
  await tx.begin();
  let cutBreaks = 0;
  try {
    const rq = () => new sql.Request(tx).input("A", sql.Int, a.AttendanceId).input("O", sql.DateTime2(0), out);
    // Breaks: anything started after Out is not part of the day; a break running across Out ends there.
    const del = await rq().query("DELETE FROM dbo.EmployeeAttendanceBreak WHERE AttendanceId = @A AND BreakStart >= @O");
    cutBreaks = del.rowsAffected[0] || 0;
    await rq().query("UPDATE dbo.EmployeeAttendanceBreak SET BreakEnd = @O WHERE AttendanceId = @A AND BreakStart < @O AND (BreakEnd IS NULL OR BreakEnd > @O)");
    if (mk !== "none") {
      // Trips / visits / location-off spells after Out: closed and (if the column exists) dismissed — not counted, not asked.
      await rq().input("Cut", sql.DateTime2(0), cut).input("DN", sql.NVarChar(300), `After the automatic punch-out (Out ${istHHmm(out)}) — not counted`).query(`
        UPDATE dbo.EmployeeAttendanceMovement SET EndAt = ISNULL(EndAt, CASE WHEN @Cut > StartAt THEN @Cut ELSE StartAt END)
          ${mk === "audit" ? ", AutoDismissed = 1, DismissNote = @DN" : ""}
        WHERE AttendanceId = @A AND StartAt >= @O`);
      await rq().query("UPDATE dbo.EmployeeAttendanceMovement SET EndAt = @O WHERE AttendanceId = @A AND StartAt < @O AND (EndAt IS NULL OR EndAt > @O)");
    }
    const up = await rq().input("N", sql.NVarChar(300), seen.note.slice(0, 300)).query(`
      UPDATE dbo.EmployeeAttendance SET OutTime = @O, AutoOutAt = SYSUTCDATETIME(), AutoOutNote = @N, UpdatedAt = SYSUTCDATETIME()
      WHERE AttendanceId = @A AND OutTime IS NULL`);
    if (!up.rowsAffected[0]) { await tx.rollback(); return false; } // punched out meanwhile
    await new sql.Request(tx).input("A", sql.Int, a.AttendanceId).input("E", sql.Int, a.EmployeeId)
      .input("D", sql.NVarChar(sql.MAX), `Automatic punch-out at 11:59 PM: Out ${istHHmm(out)}. ${seen.note}${cutBreaks ? `. ${cutBreaks} break(s) after that time removed` : ""}`)
      .query(`INSERT INTO dbo.EmployeeAttendanceAudit (AttendanceId, EmployeeId, Action, Detail, Reason, ChangedBy)
              VALUES (@A, @E, N'AUTO_OUT', @D, N'Did not punch out', N'system')`);
    await tx.commit();
  } catch (e) {
    await tx.rollback().catch(() => {});
    throw e;
  }
  // Attendance Record (payroll sheet) follows the punch: the day is Present with this Out time.
  await require("./employeeAttendance").syncById(pool, a.AttendanceId).catch((e) => console.warn("[auto-out] record sync:", e.message));
  notify(pool, a, out).catch(() => {});
  return true;
}

async function notify(pool, a, out) {
  const u = (await pool.request().input("E", sql.Int, a.EmployeeId).query(`
    SELECT TOP 1 u.id FROM dbo.EmployeeMaster e JOIN dbo.users u ON LOWER(LTRIM(RTRIM(u.email))) = LOWER(LTRIM(RTRIM(e.Email))) WHERE e.EmployeeId = @E`)).recordset[0];
  if (!u) return;
  await require("./notify").emitNotification(pool, u.id, "attendance_auto_punch_out", "You didn't punch out",
    `${istDay(a.AttendanceDate)}: Out recorded as ${istHHmm(out)}, the last time you were at work. You'll be asked why before your next Punch In.`,
    a.AttendanceId, "attendance", { push: true });
}

/** Open days whose 11:59 PM has passed (optionally for one employee). */
async function dueDays(pool, employeeId = null) {
  const req = pool.request().input("Days", sql.Int, BACKLOG_DAYS);
  if (employeeId != null) req.input("E", sql.Int, employeeId);
  const waiting = (await hasRequests(pool))
    ? "AND NOT EXISTS (SELECT 1 FROM dbo.AttendancePunchOutRequest q WHERE q.AttendanceId = a.AttendanceId AND q.Status = N'Pending')" : "";
  return (await req.query(`
    SELECT a.AttendanceId, a.EmployeeId, CONVERT(char(10), a.AttendanceDate, 23) AS AttendanceDate, a.InTime
    FROM dbo.EmployeeAttendance a
    WHERE a.OutTime IS NULL ${employeeId != null ? "AND a.EmployeeId = @E" : ""}
      -- Once only, and never a day HR reopened on purpose (cleared its Out time).
      AND a.AutoOutAt IS NULL AND ISNULL(a.IsHrEdited, 0) = 0
      AND ${CUTOFF_SQL} <= SYSUTCDATETIME()
      AND a.AttendanceDate >= CAST(DATEADD(DAY, -@Days, DATEADD(MINUTE, ${IST_MIN}, SYSUTCDATETIME())) AS DATE)
      ${waiting}
    ORDER BY a.AttendanceDate`)).recordset;
}

/** Close every due day (sweep), or one employee's (screen load). Never throws for one bad day. Returns how many closed. */
async function run(pool, employeeId = null) {
  if (!(await isReady(pool))) return 0;
  let n = 0;
  for (const a of await dueDays(pool, employeeId)) {
    try { if (await closeDay(pool, a)) n++; } catch (e) { console.error(`[auto-out] attendance ${a.AttendanceId}:`, e.message); }
  }
  return n;
}

/** The oldest auto punched-out day the employee hasn't explained yet, or null. */
async function pendingReason(pool, employeeId) {
  if (!(await isReady(pool))) return null;
  const r = (await pool.request().input("E", sql.Int, employeeId).input("Days", sql.Int, REASON_DAYS).query(`
    SELECT TOP 1 AttendanceId, CONVERT(char(10), AttendanceDate, 23) AS AttendanceDate, InTime, OutTime, AutoOutNote
    FROM dbo.EmployeeAttendance
    WHERE EmployeeId = @E AND AutoOutAt IS NOT NULL AND MissedOutReason IS NULL
      AND AttendanceDate >= CAST(DATEADD(DAY, -@Days, DATEADD(MINUTE, ${IST_MIN}, SYSUTCDATETIME())) AS DATE)
    ORDER BY AttendanceDate`)).recordset[0];
  return r ? {
    attendanceId: r.AttendanceId, date: ymd(r.AttendanceDate), inTime: new Date(r.InTime).toISOString(),
    outTime: r.OutTime ? new Date(r.OutTime).toISOString() : null, note: r.AutoOutNote || null,
  } : null;
}

/** The employee says why they didn't punch out on an auto punched-out day. */
async function giveReason(pool, employeeId, attendanceId, reason, byEmail) {
  if (!(await isReady(pool))) throw new AutoOutError("Automatic punch-out is not set up on the server yet.", 503);
  const why = String(reason || "").trim();
  if (why.length < 5) throw new AutoOutError("Write the reason (at least 5 characters).");
  const id = Number(attendanceId);
  if (!Number.isInteger(id) || id <= 0) throw new AutoOutError("Pick the day.");
  const r = await pool.request().input("Id", sql.Int, id).input("E", sql.Int, employeeId).input("R", sql.NVarChar(500), why.slice(0, 500)).query(`
    UPDATE dbo.EmployeeAttendance SET MissedOutReason = @R, MissedOutReasonAt = SYSUTCDATETIME()
    WHERE AttendanceId = @Id AND EmployeeId = @E AND AutoOutAt IS NOT NULL AND MissedOutReason IS NULL`);
  if (!r.rowsAffected[0]) throw new AutoOutError("That day was not found or already has a reason.", 404);
  await pool.request().input("A", sql.Int, id).input("E", sql.Int, employeeId).input("R", sql.NVarChar(500), why.slice(0, 500)).input("By", sql.NVarChar(150), byEmail || null)
    .query(`INSERT INTO dbo.EmployeeAttendanceAudit (AttendanceId, EmployeeId, Action, Detail, Reason, ChangedBy)
            VALUES (@A, @E, N'MISSED_OUT_REASON', N'Employee explained the missed punch-out', @R, ISNULL(@By, N'employee'))`)
    .catch((e) => console.warn("[auto-out] audit:", e.message));
}

/** Milliseconds from `now` to the next 11:59:30 PM IST (30 s past the cut-off, so a slightly slow DB clock has passed it too). */
function msToNextRun(now = Date.now()) {
  const istNow = now + IST_MIN * 60_000;
  const dayStart = Math.floor(istNow / 86_400_000) * 86_400_000;
  let next = dayStart + CUTOFF_MIN * 60_000 + 30_000;
  if (next <= istNow) next += 86_400_000;
  return next - istNow;
}

let timer = null;
let started = false;
/** Once at 11:59 PM IST every day, plus once 2 minutes after the server starts (catches a night the server was down). */
function startAutoPunchOutSweep() {
  if (started) return;
  started = true;
  const { getPool } = require("../db");
  const tick = async () => {
    try {
      const n = await run(getPool());
      if (n) console.log(`[auto-out] ${n} day(s) punched out automatically`);
    } catch (e) {
      console.error("[auto-out] sweep failed:", e.message);
    }
  };
  setTimeout(tick, 2 * 60_000).unref?.();
  const nightly = () => {
    timer = setTimeout(async () => { await tick(); nightly(); }, msToNextRun());
    timer.unref?.();
  };
  nightly();
}

module.exports = { msToNextRun, run, closeDay, lastSeenAtWork, pendingReason, giveReason, startAutoPunchOutSweep, AutoOutError, cutoffOf, CUTOFF_SQL, isReady };
