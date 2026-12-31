"use strict";
/**
 * On-duty movement. While an employee is punched in, the app sends a location after every 100 m move. Each point is put in
 * one of three zones and the trips are kept in EmployeeAttendanceMovement:
 *   home    — inside one of the employee's own work locations     → closes any open trip / visit
 *   office  — inside another active Work Location Master office   → opens a Visit (entry / exit), marks the trip HasVisit
 *   outside — anywhere else                                       → opens an Outside trip (unless a break is running)
 * An Outside trip that ends back home without an office visit needs the employee's reason (asked by the app).
 *
 * GPS drift protection (all distances in metres, all settings in .env):
 *   ATTENDANCE_GPS_MAX_ACCURACY_M          100  points less accurate than this are ignored (the app is asked for a new fix)
 *   ATTENDANCE_GEOFENCE_INSIDE_BUFFER_M      5  inside  = distance ≤ radius − buffer          (50 m office → 45 m)
 *   ATTENDANCE_GEOFENCE_OUTSIDE_BUFFER_M    10  outside = distance − accuracy > radius + buffer (50 m office → 60 m)
 *                                               anything between is "Uncertain" — never counted as outside
 *   ATTENDANCE_OUTSIDE_CONFIRM_POINTS        3  consecutive reliable outside readings before a trip is opened
 *   ATTENDANCE_VISIT_CONFIRM_POINTS          2  consecutive readings inside another office before a visit is opened
 *   ATTENDANCE_MAX_SPEED_KMH               150  a point implying a faster move than this is a GPS jump and ignored
 *   ATTENDANCE_MIN_TRIP_SECONDS            180  a trip shorter than this with no visit is treated as drift (not asked)
 * Every point is kept in EmployeeLocationPoint with its accuracy, distance, radius and result (audit).
 */
const { sql } = require("../db");
const { hasAccessType, kindSql } = require("./workLocationAccess");
const { haversine } = require("./face/geofence");

const num = (k, d) => { const v = Number(process.env[k]); return Number.isFinite(v) && v >= 0 ? v : d; };
const maxAccuracy = () => num("ATTENDANCE_GPS_MAX_ACCURACY_M", 100) || 100;
// A reading rougher than this can't open a trip outside or a visit (Android "Approximate location" gives ±100–300 m).
const tripAccuracy = () => require("./hrSettings").get("tripMaxAccuracyM"); // HR Policy Settings
// The app sends a reading only after the employee moves this far from the last one it sent (50–500 m, default 100).
const moveMetres = () => Math.min(500, Math.max(50, num("ATTENDANCE_GPS_MOVE_M", 100) || 100));
const cfg = () => ({
  inBuf: num("ATTENDANCE_GEOFENCE_INSIDE_BUFFER_M", 5), outBuf: num("ATTENDANCE_GEOFENCE_OUTSIDE_BUFFER_M", 10),
  confirm: Math.max(1, Math.round(num("ATTENDANCE_OUTSIDE_CONFIRM_POINTS", 3))), visitConfirm: Math.max(1, Math.round(num("ATTENDANCE_VISIT_CONFIRM_POINTS", 2))),
  maxSpeed: num("ATTENDANCE_MAX_SPEED_KMH", 150) || 150, minTrip: num("ATTENDANCE_MIN_TRIP_SECONDS", 180),
});
// Table present once migration has run: cached once found, so a busy day doesn't repeat the check per reading.
let auditKnown = false;
let reviewKnown = false;
/** Migration 758: Cause + HR review columns on movements. */
const hasReview = async (pool) => reviewKnown || (reviewKnown = !!(await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeAttendanceMovement', 'ReviewDecision') AS c")).recordset[0].c);
const hasAudit = async (pool) => auditKnown || (auditKnown = !!(await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeLocationPoint', 'U') AS t")).recordset[0].t);

class MovementError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

async function openAttendance(pool, employeeId) {
  const r = await pool.request().input("E", sql.Int, employeeId).query(`
    SELECT TOP 1 a.AttendanceId, a.InTime,
           CASE WHEN EXISTS (SELECT 1 FROM dbo.EmployeeAttendanceBreak b WHERE b.AttendanceId = a.AttendanceId AND b.BreakEnd IS NULL) THEN 1 ELSE 0 END AS OnBreak
    FROM dbo.EmployeeAttendance a
    WHERE a.EmployeeId = @E AND a.OutTime IS NULL
      -- Not after the day's 11:59 PM (IST): the day is punched out automatically then (services/autoPunchOut.js), so
      -- a forgotten punch-out never turns the evening at home into an "Outside office" trip.
      AND DATEADD(MINUTE, ${23 * 60 + 59 - 330}, CAST(a.AttendanceDate AS DATETIME2(0))) > SYSUTCDATETIME()
    ORDER BY a.InTime DESC`);
  return r.recordset[0] || null;
}

// Offices per employee, cached briefly (ATTENDANCE_LOCATION_CACHE_S, default 60 s): readings arrive often, offices rarely change.
const locCache = new Map();
async function workLocations(pool, employeeId) {
  const ttl = num("ATTENDANCE_LOCATION_CACHE_S", 60) * 1000;
  const hit = locCache.get(employeeId);
  if (hit && Date.now() - hit.at < ttl) return hit.rows;
  const rows = await loadWorkLocations(pool, employeeId);
  if (locCache.size > 5000) locCache.clear();
  locCache.set(employeeId, { at: Date.now(), rows });
  return rows;
}
async function loadWorkLocations(pool, employeeId) {
  return (await pool.request().input("E", sql.Int, employeeId).query(`
    SELECT w.LocationId, w.LocationName, CAST(w.Latitude AS FLOAT) AS Lat, CAST(w.Longitude AS FLOAT) AS Lng, w.RadiusMeters,
           CASE WHEN ${kindSql(await hasAccessType(pool), "Punch")} THEN 1 ELSE 0 END AS Own
    FROM dbo.WorkLocationMaster w
    JOIN dbo.EmployeeWorkLocation x ON x.LocationId = w.LocationId AND x.EmployeeId = @E
    WHERE w.IsActive = 1`)).recordset;
}

/**
 * Accuracy-aware geofence with hysteresis. A point is
 *   Inside    within radius − inside buffer of one of the employee's own locations (the reliable "home" reading);
 *   Uncertain not clearly inside, and the accuracy circle still reaches radius + outside buffer — never counted as out;
 *   Office    clearly outside every own location and within radius − inside buffer of a Visit office tagged to the employee;
 *   Outside   clearly outside every own location (distance − accuracy > radius + outside buffer) and at no tagged Visit office
 *             (an office not tagged to the employee counts as Outside).
 */
function classify(locs, lat, lng, acc, c) {
  const a = acc == null ? maxAccuracy() / 2 : acc; // unknown accuracy: assume half the limit
  const all = locs.map((l) => ({ ...l, d: haversine(lat, lng, l.Lat, l.Lng), r: Number(l.RadiusMeters) || 100 }));
  const own = all.filter((l) => l.Own).sort((x, y) => x.d - y.d);
  const nearest = own[0] ?? all.sort((x, y) => x.d - y.d)[0] ?? null;
  const base = { location: nearest, distance: nearest?.d ?? null, radius: nearest?.r ?? null };
  const inside = own.find((l) => l.d <= l.r - c.inBuf);
  if (inside) return { ...base, result: "Inside", location: inside, distance: inside.d, radius: inside.r };
  const unsure = own.find((l) => !(l.d - a > l.r + c.outBuf));
  if (unsure) return { ...base, result: "Uncertain", note: unsure.d <= unsure.r + c.outBuf
    ? `${Math.round(unsure.d)} m from ${unsure.LocationName} — between the inside line (${unsure.r - c.inBuf} m) and the outside line (${unsure.r + c.outBuf} m)`
    : `${Math.round(unsure.d)} m from ${unsure.LocationName} but ±${Math.round(a)} m accuracy reaches the outside line (${unsure.r + c.outBuf} m)` };
  const office = all.filter((l) => !l.Own && l.d <= l.r - c.inBuf).sort((x, y) => x.d - y.d)[0];
  if (office) return { ...base, result: "Office", office };
  return { ...base, result: "Outside" };
}

async function openRows(pool, attendanceId) {
  const r = await pool.request().input("A", sql.Int, attendanceId).query(
    "SELECT MovementId, Kind, LocationId, StartAt FROM dbo.EmployeeAttendanceMovement WHERE AttendanceId = @A AND EndAt IS NULL AND Kind NOT IN (N'LocationOff', N'TrackingLost')",
  );
  return { trip: r.recordset.find((x) => x.Kind === "Outside") || null, visit: r.recordset.find((x) => x.Kind === "Visit") || null };
}

const close = (pool, id, at) => pool.request().input("Id", sql.Int, id).input("At", sql.DateTime2(0), at)
  .query("UPDATE dbo.EmployeeAttendanceMovement SET EndAt = CASE WHEN @At < StartAt THEN StartAt ELSE @At END WHERE MovementId = @Id AND EndAt IS NULL");

async function open_(pool, a, employeeId, kind, at, lat, lng, locationId = null, hasVisit = 0) {
  await pool.request()
    .input("A", sql.Int, a.AttendanceId).input("E", sql.Int, employeeId).input("K", sql.NVarChar(20), kind)
    .input("L", sql.Int, locationId).input("At", sql.DateTime2(0), at).input("Lat", sql.Float, lat).input("Lng", sql.Float, lng).input("V", sql.Bit, hasVisit)
    .query(`INSERT INTO dbo.EmployeeAttendanceMovement (AttendanceId, EmployeeId, Kind, LocationId, StartAt, StartLat, StartLng, HasVisit)
            VALUES (@A, @E, @K, @L, @At, @Lat, @Lng, @V)`);
}

async function audit(pool, a, employeeId, p, k, result, note = null, movementId = null) {
  if (!(await hasAudit(pool))) return;
  await pool.request().input("A", sql.Int, a.AttendanceId).input("E", sql.Int, employeeId).input("Lat", sql.Decimal(9, 6), p.lat).input("Lng", sql.Decimal(9, 6), p.lng)
    .input("Acc", sql.Decimal(9, 1), p.acc).input("At", sql.DateTime2(0), p.at).input("L", sql.Int, k?.location?.LocationId ?? null)
    .input("D", sql.Decimal(9, 1), k?.distance == null ? null : Math.round(k.distance * 10) / 10).input("R", sql.Int, k?.radius ?? null)
    .input("Res", sql.NVarChar(20), result).input("N", sql.NVarChar(300), note ? String(note).slice(0, 300) : null).input("M", sql.Int, movementId)
    .query(`INSERT INTO dbo.EmployeeLocationPoint (AttendanceId, EmployeeId, Lat, Lng, AccuracyM, PointAt, LocationId, DistanceM, RadiusM, Result, Note, MovementId)
            VALUES (@A, @E, @Lat, @Lng, @Acc, @At, @L, @D, @R, @Res, @N, @M)`);
}

/** The reliable readings since the last Inside, newest first (Uncertain / rejected readings neither count nor reset). */
async function streak(pool, attendanceId) {
  const rows = (await pool.request().input("A", sql.Int, attendanceId).query(`
    SELECT TOP 20 PointId, Lat, Lng, AccuracyM, PointAt, DistanceM, RadiusM, Result, LocationId, Note FROM dbo.EmployeeLocationPoint
    WHERE AttendanceId = @A AND Result IN (N'Inside', N'Outside', N'Office') ORDER BY PointAt DESC, PointId DESC`)).recordset;
  const out = [];
  for (const r of rows) { if (r.Result === "Inside") break; out.push(r); }
  return out;
}

async function lastReliable(pool, attendanceId) {
  return (await pool.request().input("A", sql.Int, attendanceId).query(`
    SELECT TOP 1 CAST(Lat AS FLOAT) AS Lat, CAST(Lng AS FLOAT) AS Lng, PointAt FROM dbo.EmployeeLocationPoint
    WHERE AttendanceId = @A AND Result IN (N'Inside', N'Outside', N'Office', N'Uncertain') ORDER BY PointAt DESC, PointId DESC`)).recordset[0] || null;
}

const newId = async (pool, attendanceId, kind) => (await pool.request().input("A", sql.Int, attendanceId).input("K", sql.NVarChar(20), kind)
  .query("SELECT TOP 1 MovementId FROM dbo.EmployeeAttendanceMovement WHERE AttendanceId = @A AND Kind = @K ORDER BY MovementId DESC")).recordset[0]?.MovementId ?? null;

/** Close a trip; a very short one with no office visit is GPS drift — dismissed, not asked. */
/**
 * A visit ends between its last reading inside the office and the first reading after it. When those are close
 * together (≤ ATTENDANCE_VISIT_END_SPLIT_MIN, default 10 min) the end is their midpoint; further apart, the departure
 * time isn't known well enough to estimate, so the visit ends at the last reading inside (never stretched over a gap).
 */
async function closeVisit(pool, attendanceId, visit, at) {
  let end = at;
  if (await hasAudit(pool)) {
    const lastIn = (await pool.request().input("A", sql.Int, attendanceId).input("L", sql.Int, visit.LocationId).input("S", sql.DateTime2(0), visit.StartAt)
      .query(`SELECT MAX(PointAt) AS At FROM dbo.EmployeeLocationPoint WHERE AttendanceId = @A AND Result = N'Office' AND LocationId = @L AND PointAt >= @S`)).recordset[0]?.At;
    if (lastIn) {
      const li = new Date(lastIn).getTime(), fo = new Date(at).getTime();
      if (fo > li) end = new Date(fo - li <= num("ATTENDANCE_VISIT_END_SPLIT_MIN", 10) * 60_000 ? Math.round((li + fo) / 2) : li);
    }
  }
  await close(pool, visit.MovementId, end);
}

async function closeTrip(pool, trip, at, c) {
  await close(pool, trip.MovementId, at);
  if (!(await hasAudit(pool))) return;
  await pool.request().input("Id", sql.Int, trip.MovementId).input("Min", sql.Int, Math.round(c.minTrip)).input("N", sql.NVarChar(300), `Under ${Math.round(c.minTrip / 60)} min outside with no office visit — treated as GPS drift`)
    .query(`UPDATE dbo.EmployeeAttendanceMovement SET AutoDismissed = 1, DismissNote = @N
            WHERE MovementId = @Id AND HasVisit = 0 AND Reason IS NULL AND DATEDIFF(second, StartAt, EndAt) < @Min`);
}

/**
 * Location points from the app. Processed in time order: unreliable points (poor accuracy, impossible speed) are
 * ignored, the rest classified Inside / Uncertain / Office / Outside; an Outside trip opens only after
 * ATTENDANCE_OUTSIDE_CONFIRM_POINTS reliable outside readings in a row (back-dated to the first), and is cancelled by
 * one reliable inside reading. The reply tells the app to take another reading when one is needed to decide.
 */
// ── Tracking stopped (app swiped away / killed by the phone) ──
// Android sends a reading after each move of moveMetres(), and a "still here" reading every 20 min when standing still,
// so silence means the app is not running. If none arrives for trackingLostMin() minutes (HR Policy Settings), the day gets a
// "TrackingLost" entry (HR sees it, the employee is asked to open the app and give a reason). The next reading closes it.
// iPhones only report when moving, so silence there is normal and is not flagged.
// HR Policy Settings (services/hrSettings.js); read through a getter so a change applies without a restart.
const trackingLostMin = () => require("./hrSettings").get("trackingGapMinutes");
const seen = new Map(); // employeeId → { platform, at: Date, flagged }

// One employee's uploads are handled one after another. The phone often sends several at once (after a gap it empties
// its queue); side by side, each would find no open trip and open its own copy of the same trip and visit.
// In memory is enough: the backend runs as one process.
const queues = new Map(); // employeeId → the last queued piece of work
function inTurn(employeeId, work) {
  const run = (queues.get(employeeId) || Promise.resolve()).then(work);
  const tail = run.catch(() => {});
  queues.set(employeeId, tail);
  tail.then(() => { if (queues.get(employeeId) === tail) queues.delete(employeeId); });
  return run;
}

const recordPoints = (pool, employeeId, points, platform) => inTurn(employeeId, () => recordPointsNow(pool, employeeId, points, platform));
async function recordPointsNow(pool, employeeId, points, platform) {
  const res = await recordPoints_(pool, employeeId, points, platform);
  if (res && res.__lostAttendance) { const id = res.__lostAttendance; delete res.__lostAttendance; await autoReview(pool, id).catch(() => {}); }
  return res;
}
async function recordPoints_(pool, employeeId, points, platform) {
  const sentAt = new Date();
  const list = (Array.isArray(points) ? points : [points]).filter(Boolean).slice(0, 200)
    .map((p) => ({ lat: Number(p.lat), lng: Number(p.lng), acc: p.acc == null ? null : Number(p.acc), at: p.at ? new Date(p.at) : new Date() }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 && !Number.isNaN(+p.at))
    .sort((x, y) => x.at - y.at);
  const a = await openAttendance(pool, employeeId);
  if (!a) { seen.delete(employeeId); return { tracking: false, pending: await pending(pool, employeeId) }; }
  // A late or queued reading from before this session's Punch In (yesterday's day, a stale background send) never
  // lands on this attendance record.
  const inAt = a.InTime ? new Date(a.InTime) : null;
  if (inAt) for (let i = list.length - 1; i >= 0; i--) if (list[i].at < inAt) list.splice(i, 1);
  seen.set(employeeId, { platform: String(platform || seen.get(employeeId)?.platform || "").toLowerCase(), at: sentAt, flagged: false });
  await loadReasons(pool);
  const plat = seen.get(employeeId).platform;
  if (plat && platformSaved.get(a.AttendanceId) !== plat && (await hasPlatformCol(pool))) {
    platformSaved.set(a.AttendanceId, plat);
    await pool.request().input("A", sql.Int, a.AttendanceId).input("P", sql.NVarChar(10), plat.slice(0, 10))
      .query("UPDATE dbo.EmployeeAttendance SET TrackingPlatform = @P WHERE AttendanceId = @A");
  }
  const lost = (await pool.request().input("A", sql.Int, a.AttendanceId)
    .query("SELECT TOP 1 MovementId FROM dbo.EmployeeAttendanceMovement WHERE AttendanceId = @A AND Kind = N'TrackingLost' AND EndAt IS NULL")).recordset[0];
  let lostClosed = false;
  if (lost) {
    lostClosed = true;
    await close(pool, lost.MovementId, list[0]?.at || sentAt);
    // Readings taken during the gap but only uploaded now: the phone was tracking, the network wasn't there.
    if (list.length && sentAt - list[0].at > 5 * 60_000 && (await hasReview(pool)))
      await pool.request().input("Id", sql.Int, lost.MovementId).query("UPDATE dbo.EmployeeAttendanceMovement SET Cause = ISNULL(Cause, N'Network unavailable') WHERE MovementId = @Id");
    lostClosed = true;
  } else if (list.length && seen.get(employeeId)?.platform === "android" && (await hasAudit(pool))) {
    // No open gap, but the last saved reading is long ago: the app was stopped and the server's watch missed it (e.g. the
    // server restarted). Record the silence now from the saved readings, so the gap is never lost.
    const prev = (await pool.request().input("A", sql.Int, a.AttendanceId)
      .query("SELECT MAX(PointAt) AS At FROM dbo.EmployeeLocationPoint WHERE AttendanceId = @A")).recordset[0]?.At;
    const from = prev ? new Date(prev) : inAt;
    const dup = from && (await pool.request().input("A", sql.Int, a.AttendanceId).input("F", sql.DateTime2(0), from).query(
      "SELECT TOP 1 1 AS x FROM dbo.EmployeeAttendanceMovement WHERE AttendanceId = @A AND Kind = N'TrackingLost' AND ISNULL(EndAt, '9999-12-31') > @F")).recordset[0];
    if (from && !dup && list[0].at - from > trackingLostMin() * 60_000) {
      try {
        await open_(pool, a, employeeId, "TrackingLost", from, null, null);
        const id = await newId(pool, a.AttendanceId, "TrackingLost");
        if (id) await close(pool, id, list[0].at);
        lostClosed = true;
      } catch (e) { if (!/CK_EmployeeAttendanceMovement_Kind/.test(e.message)) throw e; }
    }
  }
  const c = cfg();
  const auditOn = await hasAudit(pool);
  const locs = await workLocations(pool, employeeId);
  const now = Date.now();
  let needFix = false;
  let last; // last reliable reading: read once, then kept up to date in memory as this batch is processed
  for (const p of list) {
    needFix = false; // only the newest point decides whether another reading is wanted
    if (p.at < new Date(a.InTime) || +p.at > now + 60_000) { await audit(pool, a, employeeId, p, null, "Ignored", "Outside the duty period"); continue; }
    if (p.acc != null && p.acc > maxAccuracy()) {
      await audit(pool, a, employeeId, p, null, "LowAccuracy", `±${Math.round(p.acc)} m is worse than ${maxAccuracy()} m`); needFix = true; continue;
    }
    const k = classify(locs, p.lat, p.lng, p.acc, c);
    if (auditOn) {
      if (last === undefined) last = await lastReliable(pool, a.AttendanceId);
      if (last) {
        const secs = (p.at - new Date(last.PointAt)) / 1000;
        const metres = haversine(p.lat, p.lng, last.Lat, last.Lng);
        // Same time or older than the last saved reading: a re-sent copy (the app resends its queue when a reply is lost) or a
        // late straggler. Skipped without a row, so a resend never duplicates a reading, a visit or a trip.
        if (secs <= 0) { if (metres > 0) await audit(pool, a, employeeId, p, k, "Ignored", "Older than the last reading"); continue; }
        const kmh = secs > 0 ? (metres / secs) * 3.6 : 0;
        if (kmh > c.maxSpeed && metres > (p.acc ?? 0) + 50) {
          await audit(pool, a, employeeId, p, k, "Jump", `${Math.round(metres)} m in ${Math.round(secs)} s = ${Math.round(kmh)} km/h (limit ${c.maxSpeed})`); needFix = true; continue;
        }
      }
    }
    last = { Lat: p.lat, Lng: p.lng, PointAt: p.at };
    const { trip, visit } = await openRows(pool, a.AttendanceId);
    if (k.result === "Uncertain") { await audit(pool, a, employeeId, p, k, "Uncertain", k.note); needFix = needFix || !trip; continue; }
    if ((k.result === "Outside" || k.result === "Office") && p.acc != null && p.acc > tripAccuracy()) {
      await audit(pool, a, employeeId, p, k, "Uncertain", `±${Math.round(p.acc)} m is too rough to count as outside (limit ±${tripAccuracy()} m)`);
      needFix = true; continue;
    }
    if (k.result === "Inside") {
      if (visit) await closeVisit(pool, a.AttendanceId, visit, p.at);
      if (trip) await closeTrip(pool, trip, p.at, c);
      await audit(pool, a, employeeId, p, k, "Inside", trip ? "Back inside — trip closed" : null, trip?.MovementId ?? null);
      continue;
    }
    // Outside or Office: record first, then confirm from the run of reliable readings.
    // An office reading is stored against that office (distance / radius of the office), so visits confirm per office.
    await audit(pool, a, employeeId, p, k.result === "Office" ? { location: k.office, distance: k.office.d, radius: k.office.r } : k, k.result,
      k.result === "Office" ? `Inside ${k.office.LocationName}` : `${Math.round(k.distance ?? 0)} m from ${k.location?.LocationName ?? "the office"} (±${Math.round(p.acc ?? 0)} m)`);
    const run = auditOn ? await streak(pool, a.AttendanceId) : [{ PointAt: p.at, Lat: p.lat, Lng: p.lng, AccuracyM: p.acc, DistanceM: k.distance, RadiusM: k.radius, Result: k.result }];
    const first = run[run.length - 1];
    let tripId = trip?.MovementId ?? null;
    if (!trip && !a.OnBreak && run.length >= c.confirm) {
      const accs = run.map((r) => Number(r.AccuracyM)).filter(Number.isFinite), dists = run.filter((r) => r.Result === "Outside").map((r) => Number(r.DistanceM)).filter(Number.isFinite);
      const note = `${run.length} consecutive reliable readings outside from ${new Date(first.PointAt).toISOString().slice(11, 16)} UTC`
        + (dists.length ? `; ${Math.round(Math.min(...dists))}–${Math.round(Math.max(...dists))} m from ${k.location?.LocationName ?? "the office"} (radius ${k.radius} m, outside line ${k.radius + c.outBuf} m)` : "")
        + (accs.length ? `; accuracy ±${Math.round(Math.min(...accs))}–${Math.round(Math.max(...accs))} m` : "");
      await open_(pool, a, employeeId, "Outside", new Date(first.PointAt), Number(first.Lat), Number(first.Lng), null, run.some((r) => r.Result === "Office") ? 1 : 0);
      tripId = await newId(pool, a.AttendanceId, "Outside");
      if (auditOn) await pool.request().input("Id", sql.Int, tripId).input("N", sql.NVarChar(400), note.slice(0, 400))
        .query("UPDATE dbo.EmployeeAttendanceMovement SET ConfirmNote = @N WHERE MovementId = @Id");
    } else if (!trip && !a.OnBreak) needFix = true; // an exit is pending — another reading decides it
    if (k.result === "Office") {
      // Visit: the last ATTENDANCE_VISIT_CONFIRM_POINTS reliable readings are all inside this same office.
      const recent = auditOn ? run.slice(0, c.visitConfirm) : [{ Result: "Office", LocationId: k.office.LocationId }];
      const sameOffice = recent.length >= (auditOn ? c.visitConfirm : 1) && recent.every((r) => r.Result === "Office" && r.LocationId === k.office.LocationId);
      if (visit && visit.LocationId !== k.office.LocationId) await closeVisit(pool, a.AttendanceId, visit, p.at);
      if ((!visit || visit.LocationId !== k.office.LocationId) && sameOffice) {
        // Starts at the first reading of the run inside this office, not the reading that confirmed it.
        let firstIn = recent[recent.length - 1] || null;
        for (const r of run) { if (r.Result === "Office" && r.LocationId === k.office.LocationId) firstIn = r; else break; }
        const visitAt = auditOn && firstIn?.PointAt ? new Date(firstIn.PointAt) : p.at;
        await open_(pool, a, employeeId, "Visit", visitAt, firstIn ? Number(firstIn.Lat) : p.lat, firstIn ? Number(firstIn.Lng) : p.lng, k.office.LocationId);
        if (tripId) await pool.request().input("Id", sql.Int, tripId).query("UPDATE dbo.EmployeeAttendanceMovement SET HasVisit = 1 WHERE MovementId = @Id");
      } else if (!sameOffice) needFix = true;
    } else if (visit) await closeVisit(pool, a.AttendanceId, visit, p.at);
  }
  // needFix: the app should take another reading soon (poor accuracy, a jump, an uncertain point or an unconfirmed exit).
  // A gap just closed: decide it now that the reading after it is stored.
  // fences: this employee's offices (own and visit), so the app can send at once when it enters or leaves one,
  // whatever the move threshold.
  const fences = locs.map((l) => ({ id: l.LocationId, lat: l.Lat, lng: l.Lng, r: Number(l.RadiusMeters) || 100 }));
  return { tracking: true, needFix, moveM: moveMetres(), fences, pending: await pending(pool, employeeId), ...(lostClosed ? { __lostAttendance: a.AttendanceId } : {}) };
}

/**
 * SQL condition: this trip outside (alias `m`) is a second copy of a trip that did take in an office visit — same day,
 * started within two minutes of it and overlapping. Uploads handled side by side (before 30 Dec 2026) could save the
 * copy without its visit; it is the same journey, so it is neither away time nor something to explain.
 */
const visitCopySql = (m) => `EXISTS (SELECT 1 FROM dbo.EmployeeAttendanceMovement cp WHERE cp.AttendanceId = ${m}.AttendanceId AND cp.MovementId <> ${m}.MovementId
  AND cp.Kind = N'Outside' AND cp.HasVisit = 1 AND ABS(DATEDIFF(second, cp.StartAt, ${m}.StartAt)) <= 120
  AND cp.StartAt < ISNULL(${m}.EndAt, '9999-12-31') AND ${m}.StartAt < ISNULL(cp.EndAt, '9999-12-31'))`;

/**
 * What the app must ask a reason for: finished Outside trips with no office visit, and any location-off spell (also
 * while still off). Skipped ones are not asked again — HR sees them highlighted.
 */
async function pending(pool, employeeId) {
  const r = await pool.request().input("E", sql.Int, employeeId).query(`
    SELECT MovementId, Kind, StartAt, EndAt FROM dbo.EmployeeAttendanceMovement m
    WHERE EmployeeId = @E AND Reason IS NULL AND Skipped = 0 AND StartAt >= DATEADD(day, -7, SYSUTCDATETIME())
      ${(await hasAudit(pool)) ? "AND AutoDismissed = 0" : ""}
      AND ((Kind = N'Outside' AND EndAt IS NOT NULL AND HasVisit = 0 AND NOT ${visitCopySql("m")}) OR Kind = N'LocationOff'
           OR (Kind = N'TrackingLost' AND ${require("./hrSettings").get("askGapReason") === 1 ? "1 = 1" : (await hasReview(pool)) ? "EndAt IS NOT NULL AND ReviewDecision IS NULL" : "1 = 0"}))
    ORDER BY StartAt`);
  return r.recordset.map((x) => ({
    movementId: x.MovementId, kind: x.Kind,
    leftAt: new Date(x.StartAt).toISOString(), returnedAt: x.EndAt ? new Date(x.EndAt).toISOString() : null,
  }));
}

/** The phone's location was switched off (enabled=false) or on again while the employee is punched in. */
const locationStatus = (pool, employeeId, status) => inTurn(employeeId, () => locationStatusNow(pool, employeeId, status));
async function locationStatusNow(pool, employeeId, { enabled, at }) {
  const when = at ? new Date(at) : new Date();
  if (Number.isNaN(+when) || +when > Date.now() + 60_000) throw new MovementError("Invalid time.");
  const a = await openAttendance(pool, employeeId);
  if (!a) return { tracking: false, pending: await pending(pool, employeeId) };
  const t = when < new Date(a.InTime) ? new Date(a.InTime) : when;
  const open = (await pool.request().input("A", sql.Int, a.AttendanceId)
    .query("SELECT TOP 1 MovementId FROM dbo.EmployeeAttendanceMovement WHERE AttendanceId = @A AND Kind = N'LocationOff' AND EndAt IS NULL")).recordset[0];
  if (enabled) { if (open) { await close(pool, open.MovementId, t); await autoReview(pool, a.AttendanceId).catch(() => {}); } }
  else if (!open) await open_(pool, a, employeeId, "LocationOff", t, null, null);
  return { tracking: true, moveM: moveMetres(), pending: await pending(pool, employeeId) };
}

/** The employee closed the popup without a reason: not asked again, highlighted for HR. */
async function skip(pool, employeeId, movementId) {
  const r = await pool.request().input("Id", sql.Int, movementId).input("E", sql.Int, employeeId)
    .query("UPDATE dbo.EmployeeAttendanceMovement SET Skipped = 1 WHERE MovementId = @Id AND EmployeeId = @E AND Reason IS NULL");
  if (!r.rowsAffected[0]) throw new MovementError("Not found or already answered.", 404);
  const day = (await pool.request().input("Id", sql.Int, movementId).query("SELECT AttendanceId FROM dbo.EmployeeAttendanceMovement WHERE MovementId = @Id")).recordset[0];
  if (day) await autoReview(pool, day.AttendanceId).catch(() => {});
  return pending(pool, employeeId);
}

// Reasons that make a trip outside the office official work: it is NOT counted as break (services/employeeAttendance.js
// loadAwayTime). Anything else (personal work, lunch / tea outside, a free-text reason) or no reason counts as break.
const WORK_REASONS = ["Site visit", "Client / vendor meeting", "Bank / government office work", "Material purchase"];
// The list is configurable (dbo.AttendanceGapReason, migration 767 — Setup > Snap Types); WORK_REASONS is the fallback.
// A reason that is not on the list as Work (free text, a Snap reason) is never counted as work.
let reasonCache = { at: 0, rows: null };
async function loadReasons(pool, force = false) {
  if (!force && reasonCache.rows && Date.now() - reasonCache.at < 5 * 60_000) return reasonCache.rows;
  try {
    const t = (await pool.request().query("SELECT OBJECT_ID('dbo.AttendanceGapReason', 'U') AS t")).recordset[0].t;
    const rows = t ? (await pool.request().query("SELECT Reason, Category FROM dbo.AttendanceGapReason WHERE IsActive = 1 ORDER BY SortOrder, Reason")).recordset : null;
    reasonCache = { at: Date.now(), rows: rows && rows.length ? rows.map((r) => ({ reason: r.Reason, category: r.Category })) : null };
  } catch { reasonCache = { at: Date.now(), rows: null }; }
  return reasonCache.rows;
}
const forgetReasons = () => { reasonCache = { at: 0, rows: null }; };
const workList = () => (reasonCache.rows ? reasonCache.rows.filter((r) => r.category === "Work").map((r) => r.reason) : WORK_REASONS);
// A work reason followed by a note in any form ("Site visit · Magnus", "Site visit magnus", "site visit - magnus") is work.
const isWorkReason = (r) => {
  const t = String(r || "").trim().toLowerCase().replace(/\s+/g, " ");
  return workList().some((w) => { const k = w.toLowerCase(); return t === k || (t.startsWith(k) && !/[a-z0-9]/.test(t.charAt(k.length))); });
};
/** Reasons for the app: [{ reason, category }] (active, in order). */
async function reasonList(pool) {
  const rows = await loadReasons(pool);
  return rows || [...WORK_REASONS.map((reason) => ({ reason, category: "Work" })), { reason: "Personal work", category: "Snap" }, { reason: "Lunch / tea outside", category: "Snap" }];
}

/** Active projects (enterprise rows of type P, not discontinued), for "which site?" on a site visit. */
async function sites(pool) {
  const r = await pool.request().query(`
    SELECT id AS Id, LTRIM(RTRIM(name)) AS Name FROM dbo.enterprise
    WHERE business_type = 'P' AND ISNULL(discontinue, 0) = 0 AND NULLIF(LTRIM(RTRIM(name)), N'') IS NOT NULL ORDER BY 2`);
  return r.recordset.map((x) => ({ id: x.Id, name: x.Name }));
}

async function giveReason(pool, employeeId, movementId, reason, siteId) {
  let why = String(reason || "").trim();
  if (why.length < 3) throw new MovementError("Enter the reason (at least 3 characters).");
  // A site visit names the site (a project), saved as "Site visit · <site>".
  if (why.toLowerCase() === "site visit") {
    const id = Number(siteId);
    if (!Number.isInteger(id) || id <= 0) throw new MovementError("Choose which site you visited.");
    const site = (await sites(pool)).find((x) => x.id === id);
    if (!site) throw new MovementError("That site was not found.");
    why = `Site visit · ${site.name}`;
  }
  const r = await pool.request().input("Id", sql.Int, movementId).input("E", sql.Int, employeeId).input("R", sql.NVarChar(500), why.slice(0, 500))
    .query(`UPDATE dbo.EmployeeAttendanceMovement SET Reason = @R, ReasonAt = SYSUTCDATETIME()
            WHERE MovementId = @Id AND EmployeeId = @E AND Kind IN (N'Outside', N'LocationOff', N'TrackingLost') AND Reason IS NULL`);
  if (!r.rowsAffected[0]) throw new MovementError("This trip was not found or already has a reason.", 404);
  const day = (await pool.request().input("Id", sql.Int, movementId).query("SELECT AttendanceId FROM dbo.EmployeeAttendanceMovement WHERE MovementId = @Id")).recordset[0];
  if (day) await autoReview(pool, day.AttendanceId).catch(() => {});
  return pending(pool, employeeId);
}

/** Close whatever is still open when the employee punches out. */
async function closeAll(pool, employeeId, at = new Date()) {
  // Punched out inside a work location: an open trip outside ended before that — at its last outside reading.
  await pool.request().input("E", sql.Int, employeeId).query(`
    UPDATE m SET EndAt = CASE WHEN lp.At > m.StartAt THEN lp.At ELSE m.StartAt END
    FROM dbo.EmployeeAttendanceMovement m
    JOIN dbo.EmployeeAttendance a ON a.AttendanceId = m.AttendanceId AND a.OutTime IS NOT NULL AND a.OutLocationId IS NOT NULL
    CROSS APPLY (SELECT MAX(PointAt) AS At FROM dbo.EmployeeLocationPoint p
                 WHERE p.AttendanceId = m.AttendanceId AND p.Result = N'Outside' AND p.PointAt >= m.StartAt) lp
    WHERE m.EmployeeId = @E AND m.EndAt IS NULL AND m.Kind = N'Outside' AND lp.At IS NOT NULL`).catch(() => {}); // before migration 721: plain close
  await pool.request().input("E", sql.Int, employeeId).input("At", sql.DateTime2(0), at)
    .query("UPDATE dbo.EmployeeAttendanceMovement SET EndAt = CASE WHEN @At < StartAt THEN StartAt ELSE @At END WHERE EmployeeId = @E AND EndAt IS NULL");
}

/** Every trip and office visit of one attendance day, for HR and the employee. */
async function list(pool, attendanceId) {
  const r = await pool.request().input("A", sql.Int, attendanceId).query(`
    SELECT m.MovementId, m.Kind, m.LocationId, w.LocationName, m.StartAt, m.EndAt, m.HasVisit, m.Reason, m.ReasonAt, m.Skipped
           ${(await hasAudit(pool)) ? `, m.ConfirmNote, m.AutoDismissed, m.DismissNote,
             lb.Lat AS BeforeLat, lb.Lng AS BeforeLng, lb.PointAt AS BeforeAt, lbw.LocationName AS BeforePlace,
             fa.Lat AS AfterLat, fa.Lng AS AfterLng, fa.PointAt AS AfterAt, faw.LocationName AS AfterPlace,
             lf.PointAt AS LeftAt, lf.LocationName AS LeftPlace` : ""}
           ${(await hasReview(pool)) ? ", m.Cause, m.ReviewDecision, m.ReviewReason, m.ReviewedBy, m.ReviewedAt" : ""}
    FROM dbo.EmployeeAttendanceMovement m LEFT JOIN dbo.WorkLocationMaster w ON w.LocationId = m.LocationId
    ${(await hasAudit(pool)) ? `
    OUTER APPLY (SELECT TOP 1 CAST(p.Lat AS FLOAT) AS Lat, CAST(p.Lng AS FLOAT) AS Lng, p.PointAt, p.LocationId FROM dbo.EmployeeLocationPoint p
                 WHERE p.AttendanceId = m.AttendanceId AND p.PointAt <= m.StartAt AND p.Result NOT IN (N'LowAccuracy', N'Ignored', N'Jump') ORDER BY p.PointAt DESC) lb
    LEFT JOIN dbo.WorkLocationMaster lbw ON lbw.LocationId = lb.LocationId
    OUTER APPLY (SELECT TOP 1 CAST(p.Lat AS FLOAT) AS Lat, CAST(p.Lng AS FLOAT) AS Lng, p.PointAt, p.LocationId FROM dbo.EmployeeLocationPoint p
                 WHERE p.AttendanceId = m.AttendanceId AND m.EndAt IS NOT NULL AND p.PointAt >= m.EndAt AND p.Result NOT IN (N'LowAccuracy', N'Ignored', N'Jump') ORDER BY p.PointAt) fa
    LEFT JOIN dbo.WorkLocationMaster faw ON faw.LocationId = fa.LocationId
    -- Where the employee was last really seen before a trip: the reading that opened the trip itself never counts.
    OUTER APPLY (SELECT TOP 1 p.PointAt, w2.LocationName FROM dbo.EmployeeLocationPoint p JOIN dbo.WorkLocationMaster w2 ON w2.LocationId = p.LocationId
                 WHERE m.Kind = N'Outside' AND p.AttendanceId = m.AttendanceId AND p.PointAt < m.StartAt AND p.Result IN (N'Inside', N'Office') ORDER BY p.PointAt DESC) lf` : ""}
    WHERE m.AttendanceId = @A ORDER BY m.StartAt, m.MovementId`);
  const at = (lat, lng, t, place) => (lat == null ? null : { lat: Number(lat), lng: Number(lng), at: new Date(t).toISOString(), place: place || null });
  return splitTrips(r.recordset.map((x) => ({
    movementId: x.MovementId, kind: x.Kind, locationId: x.LocationId, locationName: x.LocationName || null,
    start: new Date(x.StartAt).toISOString(), end: x.EndAt ? new Date(x.EndAt).toISOString() : null,
    seconds: x.EndAt ? Math.max(0, Math.round((new Date(x.EndAt) - new Date(x.StartAt)) / 1000)) : null,
    hasVisit: !!x.HasVisit, reason: x.Reason || null, skipped: !!x.Skipped,
    confirmNote: x.ConfirmNote || null, autoDismissed: !!x.AutoDismissed, dismissNote: x.DismissNote || null,
    // Tracking interruption (location disabled / tracking stopped): what is known about it, and HR's decision.
    interruption: x.Kind === "LocationOff" || x.Kind === "TrackingLost",
    cause: x.Cause || null,
    review: x.ReviewDecision ? { decision: x.ReviewDecision, reason: x.ReviewReason || null, by: x.ReviewedBy || null, at: x.ReviewedAt ? new Date(x.ReviewedAt).toISOString() : null } : null,
    lastBefore: at(x.BeforeLat, x.BeforeLng, x.BeforeAt, x.BeforePlace),
    firstAfter: at(x.AfterLat, x.AfterLng, x.AfterAt, x.AfterPlace),
    leftFrom: x.LeftAt ? { place: x.LeftPlace || null, at: new Date(x.LeftAt).toISOString() } : null,
    // Needs HR's eye: location switched off, or a trip outside without a reason (skipped or not given).
    alert: x.Kind === "LocationOff" || x.Kind === "TrackingLost" || (x.Kind === "Outside" && !x.HasVisit && !x.Reason && !!x.EndAt && !x.AutoDismissed),
  })));
}

/**
 * A trip outside that took in other offices is shown as its legs, not one long "Outside office": travel to the first
 * office, the visit, travel to the next, …, and travel back (or "outside — not at an office" while it goes on).
 * Each leg is kind "Travel" with from / to places; the visits stay as they are. Display only — nothing is stored.
 */
const GAP_TOUCH_MS = 2 * 60_000;
const COPY_MS = 2 * 60_000;
/**
 * Days saved before uploads were handled in turn can hold the same trip or visit two or three times: same kind and
 * place, started within two minutes of each other and overlapping. One is shown, ending at the earliest end (the first
 * reading that ended it; the copies were closed by later readings). Trips outside with no office visit are left alone:
 * each of those is counted, explained and reviewed on its own.
 */
function dropCopies(rows) {
  const from = (m) => Date.parse(m.start), to = (m) => (m.end ? Date.parse(m.end) : Infinity);
  const visits = rows.filter((m) => m.kind === "Visit");
  const tookInVisit = (m) => visits.some((v) => from(v) >= from(m) && from(v) <= to(m));
  const out = [];
  for (const m of rows) {
    const can = m.kind === "Visit" || (m.kind === "Outside" && tookInVisit(m));
    const i = can ? out.findIndex((o) => o.kind === m.kind && (o.locationId ?? o.locationName ?? null) === (m.locationId ?? m.locationName ?? null)
      && Math.abs(from(o) - from(m)) <= COPY_MS && from(m) < to(o) && from(o) < to(m) && (o.kind === "Visit" || tookInVisit(o))) : -1;
    if (i < 0) { out.push(m); continue; }
    const first = to(m) < to(out[i]) ? m : out[i];
    out[i] = { ...out[i], end: first.end, seconds: first.end ? Math.max(0, Math.round((to(first) - from(out[i])) / 1000)) : null, firstAfter: first.firstAfter, reason: out[i].reason ?? m.reason ?? null };
  }
  return out;
}

function splitTrips(all) {
  const rows = dropCopies(all);
  const visits = rows.filter((m) => m.kind === "Visit");
  const gaps = rows.filter((m) => m.kind === "TrackingLost" || m.kind === "LocationOff");
  const out = [];
  for (const m of rows) {
    if (m.kind !== "Outside") { out.push(m); continue; }
    const end = m.end ? Date.parse(m.end) : Infinity;
    const inside = visits.filter((v) => Date.parse(v.start) >= Date.parse(m.start) && Date.parse(v.start) <= end)
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    if (!inside.length) { out.push(m); continue; }
    // A leg that touches a tracking gap (no location / location off) has no readings to time it: its duration is
    // unknown, not 0 s. Shown as "time unknown", never as a made-up travel time.
    const touchesGap = (f, t) => gaps.some((g) => Date.parse(g.start) <= t + 60_000 && (g.end ? Date.parse(g.end) : Infinity) >= f - GAP_TOUCH_MS);
    const leg = (i, from, to, fromPlace, toPlace, text) => {
      const f = Date.parse(from), t = to ? Date.parse(to) : Infinity;
      const unknown = touchesGap(f, t) || t <= f; // no reading on the way: the time isn't known, it isn't 0 s
      const label = fromPlace && fromPlace === toPlace ? `Out, then back at ${toPlace}` : text;
      return {
        ...m, kind: "Travel", movementId: m.movementId * 100 + i, tripId: m.movementId, start: from, end: to,
        seconds: to && !unknown ? Math.max(0, Math.round((t - f) / 1000)) : null, timeUnknown: unknown,
        fromPlace, toPlace, legLabel: unknown ? `${label} (time unknown)` : label, alert: false, hasVisit: true,
      };
    };
    const home = m.leftFrom?.place || m.lastBefore?.place || "office";
    const first = inside[0], arrived = Date.parse(first.start);
    // The first usable reading of the trip was already inside the office: the employee set off some time after they were
    // last seen, so the travel is shown from then (leftAfter), unless a tracking gap makes that a guess.
    const late = Date.parse(m.start) >= arrived && m.leftFrom && Date.parse(m.leftFrom.at) < arrived && !touchesGap(Date.parse(m.leftFrom.at), arrived);
    if (!(Date.parse(m.start) >= arrived && home === first.locationName))
      out.push({ ...leg(0, late ? m.leftFrom.at : m.start, first.start, home, first.locationName, `Travel to ${first.locationName ?? "another office"}`), leftAfter: !!late });
    inside.forEach((v, i) => {
      const next = inside[i + 1];
      if (!v.end) return; // still at this office
      if (next && Date.parse(next.start) < Date.parse(v.end)) return; // offices overlap: no travel in between
      if (next) out.push(leg(i + 1, v.end, next.start, v.locationName, next.locationName, `Travel to ${next.locationName ?? "another office"}`));
      else if (m.end) out.push(leg(i + 1, v.end, m.end, v.locationName, m.firstAfter?.place || home, `Travel back to ${m.firstAfter?.place || home}`));
      else out.push(leg(i + 1, v.end, null, v.locationName, null, "Outside — not at an office"));
    });
  }
  return out.sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || (a.kind === "Travel" ? -1 : 1));
}

/** The raw location points of one attendance day (audit), for HR. */
async function points(pool, attendanceId) {
  if (!(await hasAudit(pool))) return [];
  const r = await pool.request().input("A", sql.Int, attendanceId).query(`
    SELECT p.PointId, CAST(p.Lat AS FLOAT) AS Lat, CAST(p.Lng AS FLOAT) AS Lng, p.AccuracyM, p.PointAt, p.LocationId, w.LocationName, p.DistanceM, p.RadiusM, p.Result, p.Note, p.MovementId
    FROM dbo.EmployeeLocationPoint p LEFT JOIN dbo.WorkLocationMaster w ON w.LocationId = p.LocationId WHERE p.AttendanceId = @A ORDER BY p.PointAt, p.PointId`);
  return r.recordset.map((x) => ({ pointId: x.PointId, lat: x.Lat, lng: x.Lng, accuracyM: x.AccuracyM == null ? null : Number(x.AccuracyM), at: new Date(x.PointAt).toISOString(),
    locationName: x.LocationName || null, distanceM: x.DistanceM == null ? null : Number(x.DistanceM), radiusM: x.RadiusM, result: x.Result, note: x.Note || null, movementId: x.MovementId }));
}

/** The employee's own office visits in one month (YYYY-MM), for the app's attendance screen. */
async function myVisits(pool, employeeId, month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ""))) throw new MovementError("Month must be YYYY-MM.");
  const r = await pool.request().input("E", sql.Int, employeeId).input("F", sql.Date, `${month}-01`).query(`
    SELECT CONVERT(char(10), a.AttendanceDate, 23) AS AttendanceDate, w.LocationName, m.StartAt, m.EndAt
    FROM dbo.EmployeeAttendanceMovement m
    JOIN dbo.EmployeeAttendance a ON a.AttendanceId = m.AttendanceId
    LEFT JOIN dbo.WorkLocationMaster w ON w.LocationId = m.LocationId
    WHERE m.EmployeeId = @E AND m.Kind = N'Visit' AND a.AttendanceDate >= @F AND a.AttendanceDate < DATEADD(MONTH, 1, @F)
    ORDER BY m.StartAt`);
  return r.recordset.map((x) => ({
    date: x.AttendanceDate, office: x.LocationName || "Office", start: new Date(x.StartAt).toISOString(), end: x.EndAt ? new Date(x.EndAt).toISOString() : null,
    minutes: x.EndAt ? Math.max(0, Math.round((new Date(x.EndAt) - new Date(x.StartAt)) / 60000)) : null,
  }));
}

/** Drop cached offices after HR changes an employee's tags or the Work Location Master. */
const forgetLocations = (employeeId) => (employeeId == null ? locCache.clear() : locCache.delete(Number(employeeId)));

let platformCol = null;
const platformSaved = new Map(); // attendanceId → platform already written (one UPDATE per day)
async function hasPlatformCol(pool) {
  if (platformCol == null) platformCol = !!(await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeAttendance', 'TrackingPlatform') AS c")).recordset[0].c;
  return platformCol;
}

/**
 * Every 10 min: Android employees on duty with no reading for trackingLostMin() minutes → an open TrackingLost gap + a push to
 * open the app. Read from the database (saved readings and the phone type), so a server restart loses nothing; a day
 * with a gap already open is skipped, so a gap is never created twice.
 */
async function sweepTrackingLost(pool) {
  if (!(await hasPlatformCol(pool)) || !(await hasAudit(pool))) return 0;
  const rows = (await pool.request().input("M", sql.Int, trackingLostMin()).query(`
    SELECT a.AttendanceId, a.EmployeeId, ISNULL(p.LastAt, a.InTime) AS LastAt
    FROM dbo.EmployeeAttendance a
    OUTER APPLY (SELECT MAX(PointAt) AS LastAt FROM dbo.EmployeeLocationPoint WHERE AttendanceId = a.AttendanceId) p
    WHERE a.OutTime IS NULL AND a.InTime IS NOT NULL AND a.TrackingPlatform = N'android'
      AND a.InTime > DATEADD(hour, -20, SYSUTCDATETIME())
      AND ISNULL(p.LastAt, a.InTime) < DATEADD(minute, -@M, SYSUTCDATETIME())
      AND NOT EXISTS (SELECT 1 FROM dbo.EmployeeAttendanceMovement m WHERE m.AttendanceId = a.AttendanceId AND m.Kind = N'TrackingLost' AND m.EndAt IS NULL)`)).recordset;
  let n = 0;
  for (const r of rows) {
    const a = await openAttendance(pool, r.EmployeeId);
    if (!a || a.AttendanceId !== r.AttendanceId) continue;
    try { await open_(pool, a, r.EmployeeId, "TrackingLost", new Date(r.LastAt), null, null); n++; }
    catch (e) { if (!/CK_EmployeeAttendanceMovement_Kind/.test(e.message)) throw e; continue; }
    try {
      const u = (await pool.request().input("E", sql.Int, r.EmployeeId).query(`
        SELECT TOP 1 u.id FROM dbo.EmployeeMaster e JOIN dbo.users u ON LOWER(LTRIM(RTRIM(u.email))) = LOWER(LTRIM(RTRIM(e.Email))) WHERE e.EmployeeId = @E`)).recordset[0];
      if (u) await require("./notify").emitNotification(pool, u.id, "attendance_tracking_lost", "On-duty tracking stopped",
        "Civilier was closed, so your location is not being recorded. Open the app to continue.", a.AttendanceId, "attendance", { push: true });
    } catch { /* notification is best effort */ }
  }
  return n;
}

// ── Automatic decision on tracking interruptions (HR sees only the doubtful ones) ──
// Settings: ATTENDANCE_AUTO_WORK_MIN (default 15) and ATTENDANCE_AUTO_OFFICE_MAX_MIN (default 120).
const IN_OFFICE = new Set(["Inside", "Office"]);
const READING = "Result IN (N'Inside', N'Outside', N'Office')";

/** Decide one closed, unreviewed interruption: { decision: "Work" | "Break", rule } or null (left for HR). */
async function autoDecision(pool, m) {
  const mins = (new Date(m.EndAt) - new Date(m.StartAt)) / 60_000;
  const shortMin = require("./hrSettings").get("autoWorkMinutes");
  const officeMax = require("./hrSettings").get("autoOfficeMaxMinutes");
  const len = `${Math.round(mins)} min`;
  await loadReasons(pool);
  if (mins < shortMin) return { decision: "Work", rule: `under ${shortMin} min (${len})` };
  if (m.Kind === "TrackingLost" && require("./hrSettings").get("askGapReason") === 1) {
    // Asking the employee (HR Policy Settings): a Work reason on the list → working time; anything else → snap.
    // A reason → counted as work (highlighted for HR unless it's a Work reason on the list); no reason → held for HR.
    if (m.Reason) return { decision: "Work", check: !isWorkReason(m.Reason), rule: `tracking gap, employee's reason: ${m.Reason} (${len})` };
    return null;
  }
  if (m.Kind === "TrackingLost") return autoGap(pool, m, len, mins, officeMax);
  if (m.Kind === "LocationOff") {
    // A reason → counted as work (highlighted for HR unless it's a Work reason on the list); no reason → held for HR.
    if (m.Reason) return { decision: "Work", check: !isWorkReason(m.Reason), rule: `location off, employee's reason: ${m.Reason} (${len})` };
    return null;
  }
  const side = async (before) => (await pool.request().input("A", sql.Int, m.AttendanceId).input("T", sql.DateTime2(0), before ? m.StartAt : m.EndAt).query(
    `SELECT TOP 1 Result FROM dbo.EmployeeLocationPoint WHERE AttendanceId = @A AND ${READING} AND PointAt ${before ? "<= @T ORDER BY PointAt DESC" : ">= @T ORDER BY PointAt"}`)).recordset[0]?.Result;
  if (!(await hasAudit(pool))) return null;
  const b = await side(true), a = await side(false);
  if (!b || !a) return null; // location unknown on a side → HR
  if (IN_OFFICE.has(b) && IN_OFFICE.has(a)) return mins <= officeMax ? { decision: "Work", rule: `in the office before and after (${len})` } : null;
  return { decision: "Break", rule: `${IN_OFFICE.has(b) ? "in the office" : "outside"} before, ${IN_OFFICE.has(a) ? "in the office" : "outside"} after (${len})` };
}

/**
 * A tracking gap decided by the system, without asking the employee (HR Policy Settings → "Ask the employee…" = No):
 *   cause   network (late readings arrived) / the phone stopped the app (battery saver reported on) / app not running
 *   in an office before AND after (own or visited) → Work, up to "In office before & after — count as work up to"
 *   network gap with an office on one side → Work (the phone was tracking, the upload was late)
 *   longer than that, outside before or after, or no reading on a side → the employee is asked why: with a reason it
 *   counts as work, highlighted "HR to check" (HR can switch it to snap); with no reason it is held for HR (not paid)
 */
async function autoGap(pool, m, len, mins, officeMax) {
  if (!m.Cause && (await hasReview(pool))) {
    const st = await require("./deviceStatus").get(pool, m.EmployeeId).catch(() => null);
    const cause = st && st.BatteryOptimized ? "Phone stopped the app (battery saver)" : "Phone stopped the app";
    await pool.request().input("Id", sql.Int, m.MovementId).input("C", sql.NVarChar(40), cause.slice(0, 40))
      .query("UPDATE dbo.EmployeeAttendanceMovement SET Cause = ISNULL(Cause, @C) WHERE MovementId = @Id").catch(() => {});
    m.Cause = cause;
  }
  if (!(await hasAudit(pool))) return null;
  const side = async (before) => (await pool.request().input("A", sql.Int, m.AttendanceId).input("T", sql.DateTime2(0), before ? m.StartAt : m.EndAt).query(
    `SELECT TOP 1 Result FROM dbo.EmployeeLocationPoint WHERE AttendanceId = @A AND ${READING} AND PointAt ${before ? "<= @T ORDER BY PointAt DESC" : ">= @T ORDER BY PointAt"}`)).recordset[0]?.Result;
  const b = await side(true), a = await side(false);
  const why = String(m.Cause || "tracking stopped").toLowerCase();
  if (b && a && IN_OFFICE.has(b) && IN_OFFICE.has(a))
    return mins <= officeMax ? { decision: "Work", rule: `${why} — in the office before and after (${len})` }
      : held(m, `${why} — in the office before and after, longer than ${officeMax} min (${len})`);
  if (m.Cause === "Network unavailable" && (IN_OFFICE.has(b) || IN_OFFICE.has(a)))
    return { decision: "Work", rule: `network unavailable — the phone kept tracking, readings arrived late (${len})` };
  // Outside on a side, or not known: the employee's reason decides (counted as work, HR to check); no reason → held.
  return held(m, `${why} — ${!b || !a ? "location not known on a side" : "outside on a side"} (${len})`);
}
/** A gap the rules can't settle: with the employee's reason → work, highlighted for HR; without → held (unpaid) for HR. */
const held = (m, rule) => m.Reason ? { decision: "Work", check: true, rule: `${rule}; employee's reason: ${m.Reason}` } : null;

/** Auto-decide closed, unreviewed interruptions (all, or one attendance day). Saved as "Auto" with the rule; HR can overturn. */
async function autoReview(pool, attendanceId = null) {
  if (!(await hasReview(pool))) return 0;
  const req = pool.request();
  if (attendanceId) req.input("A", sql.Int, attendanceId);
  const rows = (await req.query(`SELECT TOP 300 MovementId, AttendanceId, EmployeeId, Kind, StartAt, EndAt, Cause, Reason, Skipped FROM dbo.EmployeeAttendanceMovement
    WHERE Kind IN (N'LocationOff', N'TrackingLost') AND EndAt IS NOT NULL AND ReviewDecision IS NULL ${attendanceId ? "AND AttendanceId = @A" : ""}
    ORDER BY MovementId`)).recordset;
  let n = 0;
  const days = new Set();
  for (const m of rows) {
    const d = await autoDecision(pool, m);
    if (!d) continue;
    await pool.request().input("Id", sql.Int, m.MovementId).input("D", sql.NVarChar(10), d.decision).input("R", sql.NVarChar(500), `${d.check ? "Auto (check)" : "Auto"}: ${d.rule}`.slice(0, 500))
      .query("UPDATE dbo.EmployeeAttendanceMovement SET ReviewDecision = @D, ReviewReason = @R, ReviewedBy = N'Auto', ReviewedAt = SYSUTCDATETIME() WHERE MovementId = @Id AND ReviewDecision IS NULL");
    days.add(m.AttendanceId); n++;
  }
  // Payroll's attendance summary follows the decision.
  const ea = require("./employeeAttendance");
  for (const id of days) await ea.syncById(pool, id).catch(() => {});
  return n;
}

let lostTimer = null;
function startTrackingLostSweep() {
  if (lostTimer) return;
  const { getPool } = require("../db");
  lostTimer = setInterval(() => {
    sweepTrackingLost(getPool()).catch((e) => console.error("[movement] tracking-lost sweep:", e.message));
    autoReview(getPool()).catch((e) => console.error("[movement] auto review:", e.message));
  }, 10 * 60_000);
  lostTimer.unref?.();
}

/** The app reported permission denied / tracking could not start while an interruption is open → record the cause. */
async function trackingEvent(pool, employeeId, event) {
  const cause = { permission_denied: "Permission denied", start_failed: "Tracking could not start" }[event];
  if (!cause || !(await hasReview(pool))) return;
  const a = await openAttendance(pool, employeeId);
  if (!a) return;
  await pool.request().input("A", sql.Int, a.AttendanceId).input("C", sql.NVarChar(40), cause)
    .query("UPDATE dbo.EmployeeAttendanceMovement SET Cause = @C WHERE AttendanceId = @A AND Kind IN (N'TrackingLost', N'LocationOff') AND EndAt IS NULL");
}

module.exports = { visitCopySql, splitTrips, inTurn, reasonList, loadReasons, forgetReasons, autoReview, autoDecision, trackingEvent, hasReview, WORK_REASONS, isWorkReason, sites, sweepTrackingLost, startTrackingLostSweep, forgetLocations, myVisits, recordPoints, pending, locationStatus, skip, giveReason, closeAll, list, points, MovementError, classify };
