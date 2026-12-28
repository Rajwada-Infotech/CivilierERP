"use strict";
/**
 * Every try to Punch In / Out, accepted or refused (dbo.EmployeeFaceVerification, migrations 692 and 792): written by the
 * server's own checks, and by the app for problems it finds before a punch is sent (GPS off, no permission, timeout).
 * HR reads them on Attendance Records › Punch attempts.
 */
const { sql } = require("../db");
const { sqlPage } = require("../lib/paging");

class AttemptError extends Error { constructor(m, s = 400) { super(m); this.status = s; } }

let known = false;
async function ready(pool) {
  if (!known) known = !!(await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeFaceVerification', 'Code') AS c")).recordset[0]?.c;
  return known;
}
const text = (v, n) => (v == null || v === "" ? null : String(v).slice(0, n));
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** What a phone may say about its reading, tidied. ageS = seconds since the reading, on the phone's own clock. */
function meta(raw) {
  const e = raw || {};
  const at = e.locationAt ? new Date(e.locationAt) : null;
  const n = num(e.readings), age = num(e.locationAgeSeconds);
  return {
    locationAt: at && !Number.isNaN(at.getTime()) && Math.abs(at.getTime() - Date.now()) < 7 * 86_400_000 ? at : null,
    ageS: age == null ? null : Math.round(age), readings: n == null ? null : Math.min(Math.max(Math.round(n), 0), 50),
    platform: text(e.platform, 40), appVersion: text(e.appVersion, 40),
  };
}
/** Coordinates of a reading, or nulls when they aren't real. */
function point(raw) {
  const lat = num(raw?.latitude), lng = num(raw?.longitude), acc = num(raw?.accuracy);
  const ok = lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  return { lat: ok ? Math.round(lat * 1e6) / 1e6 : null, lng: ok ? Math.round(lng * 1e6) / 1e6 : null, acc: acc == null ? null : Math.min(Math.max(Math.round(acc), 0), 1_000_000) };
}

/** One row. The columns of migration 792 are left out until it has run. */
async function write(pool, r) {
  const more = await ready(pool);
  const rq = pool.request()
    .input("E", sql.Int, r.employeeId).input("P", sql.NVarChar(20), r.purpose).input("R", sql.NVarChar(20), r.result)
    .input("St", sql.NVarChar(20), r.stage ?? null).input("Sc", sql.Decimal(6, 4), r.score ?? null).input("Re", sql.NVarChar(300), text(r.reason, 300))
    .input("L", sql.Int, r.locationId ?? null).input("D", sql.Int, r.distanceM ?? null).input("A", sql.Int, r.accuracyM ?? null)
    .input("T", sql.Int, r.templateId ?? null).input("Ip", sql.NVarChar(64), text(r.ip, 64));
  if (more) {
    const o = r.office, m = r.meta || {};
    rq.input("Code", sql.NVarChar(20), r.code ?? null).input("La", sql.Decimal(9, 6), r.lat ?? null).input("Ln", sql.Decimal(9, 6), r.lng ?? null)
      .input("OLa", sql.Decimal(9, 6), o?.Lat ?? null).input("OLn", sql.Decimal(9, 6), o?.Lng ?? null).input("ORa", sql.Int, o?.RadiusMeters ?? null)
      .input("At", sql.DateTime2(0), m.locationAt ?? null).input("N", sql.TinyInt, m.readings ?? null).input("Pl", sql.NVarChar(40), m.platform ?? null).input("V", sql.NVarChar(40), m.appVersion ?? null);
  }
  await rq.query(`INSERT INTO dbo.EmployeeFaceVerification (EmployeeId, Purpose, Result, Stage, Score, Reason, LocationId, DistanceM, AccuracyM, FaceTemplateId, IpAddress
      ${more ? ", Code, Latitude, Longitude, OfficeLatitude, OfficeLongitude, OfficeRadiusM, LocationAt, Readings, Platform, AppVersion" : ""})
    VALUES (@E, @P, @R, @St, @Sc, @Re, @L, @D, @A, @T, @Ip${more ? ", @Code, @La, @Ln, @OLa, @OLn, @ORa, @At, @N, @Pl, @V" : ""})`);
}

/** Problems the phone finds itself, so there is no punch to check. The wording HR sees is the server's. */
const PHONE = {
  GPS_OFF: "Location (GPS) was switched off on the phone",
  PERMISSION: "Location access is not allowed for the app",
  PRECISE_OFF: "Precise location is off for the app",
  TIMEOUT: "The phone could not find its location in time",
};

/**
 * The app asks before opening the camera when its best reading isn't inside an office, and tells the server about its own
 * problems. A location is judged here by the same rule as a punch; only a refusal is saved. → { ok } | { ok, code, message }
 */
async function check(pool, employeeId, body, ip) {
  const kind = body?.kind;
  if (!["in", "out"].includes(kind)) throw new AttemptError("Invalid punch");
  const row = { employeeId, purpose: kind, result: "Fail", ip, meta: meta(body) };
  if (body.code) {
    if (!Object.hasOwn(PHONE, body.code)) throw new AttemptError("Unknown problem");
    await write(pool, { ...row, stage: "phone", code: body.code, reason: PHONE[body.code] });
    return { ok: false, code: body.code };
  }
  const p = point(body);
  if (p.lat == null) throw new AttemptError("Your location is required.");
  const geo = await require("./face/geofence").checkGeofence(pool, employeeId, { ...p, meta: row.meta }, kind);
  if (geo.ok) return { ok: true };
  await write(pool, { ...row, stage: "geofence", code: geo.code, reason: geo.reason, locationId: geo.location?.LocationId, distanceM: geo.distanceM, accuracyM: p.acc, lat: p.lat, lng: p.lng, office: geo.location });
  return { ok: false, code: geo.code, message: geo.reason };
}

// Rows from before migration 792 have no code: worked out from the step that refused them.
const CODE = `COALESCE(v.Code, CASE WHEN v.Result IN (N'Pass', N'Exempt') THEN N'OK' WHEN v.Stage IN (N'match', N'quality', N'enrollment', N'lockout') THEN N'FACE' WHEN v.Stage = N'challenge' THEN N'EXPIRED'
  WHEN v.Stage = N'geofence' AND v.DistanceM IS NOT NULL THEN N'OUTSIDE' WHEN v.Stage = N'geofence' AND v.Reason LIKE N'%too weak%' THEN N'WEAK_GPS' WHEN v.Stage = N'geofence' THEN N'NO_OFFICE' END)`;

async function list(pool, f, page) {
  if (!(await ready(pool))) return { enabled: false, rows: [], total: 0, refused: 0, page: 1, pageSize: page.pageSize };
  const where = `v.Purpose IN (N'in', N'out') AND v.CreatedAt >= DATEADD(MINUTE, -330, CAST(@F AS DATETIME2(0))) AND v.CreatedAt < DATEADD(MINUTE, -330, CAST(DATEADD(DAY, 1, @T) AS DATETIME2(0)))
    AND (@E IS NULL OR v.EmployeeId = @E) AND (@L IS NULL OR v.LocationId = @L) AND (@C IS NULL OR e.CompanyId = @C) AND (@Q IS NULL OR e.EmployeeName LIKE @Q ESCAPE N'\\' OR e.EmployeeCode LIKE @Q ESCAPE N'\\')`;
  const status = `(@S IS NULL OR (@S = N'refused' AND v.Result NOT IN (N'Pass', N'Exempt')) OR (@S = N'accepted' AND v.Result IN (N'Pass', N'Exempt')) OR ${CODE} = @S)`;
  const from = "FROM dbo.EmployeeFaceVerification v JOIN dbo.EmployeeMaster e ON e.EmployeeId = v.EmployeeId LEFT JOIN dbo.WorkLocationMaster w ON w.LocationId = v.LocationId";
  const rq = () => pool.request().input("F", sql.Date, f.from).input("T", sql.Date, f.to).input("E", sql.Int, f.employeeId ?? null).input("L", sql.Int, f.locationId ?? null).input("C", sql.Int, f.companyId ?? null)
    .input("S", sql.NVarChar(20), f.status || null).input("Q", sql.NVarChar(120), f.search ? `%${String(f.search).slice(0, 50).replace(/[\\%_[]/g, "\\$&")}%` : null);
  const n = (await rq().query(`SELECT COUNT(CASE WHEN ${status} THEN 1 END) AS total, COUNT(CASE WHEN v.Result NOT IN (N'Pass', N'Exempt') THEN 1 END) AS refused ${from} WHERE ${where}`)).recordset[0];
  const { offset, fetch } = sqlPage(page, {}, "v.CreatedAt DESC");
  const rows = (await rq().query(`
    SELECT v.VerificationId AS id, v.EmployeeId AS employeeId, e.EmployeeName AS name, e.EmployeeCode AS employeeCode, v.Purpose AS kind, CASE WHEN v.Result IN (N'Pass', N'Exempt') THEN 1 ELSE 0 END AS accepted, ${CODE} AS code, v.Reason AS reason,
      v.LocationId AS locationId, w.LocationName AS office, v.DistanceM AS distanceM, v.AccuracyM AS accuracyM, v.Latitude AS lat, v.Longitude AS lng, v.OfficeLatitude AS officeLat, v.OfficeLongitude AS officeLng,
      COALESCE(v.OfficeRadiusM, w.RadiusMeters) AS radiusM, v.LocationAt AS locationAt, v.Readings AS readings, v.Platform AS platform, v.AppVersion AS appVersion, v.CreatedAt AS at,
      CONVERT(char(10), DATEADD(MINUTE, 330, v.CreatedAt), 23) AS day, v.ReviewedAt AS reviewedAt, v.ReviewedByName AS reviewedBy, v.ReviewNote AS reviewNote,
      a.AttendanceId AS attendanceId, a.InTime AS dayIn, a.OutTime AS dayOut
    ${from} LEFT JOIN dbo.EmployeeAttendance a ON a.EmployeeId = v.EmployeeId AND a.AttendanceDate = CAST(DATEADD(MINUTE, 330, v.CreatedAt) AS DATE)
    WHERE ${where} AND ${status} ORDER BY v.CreatedAt DESC, v.VerificationId DESC OFFSET ${Number(offset)} ROWS FETCH NEXT ${Number(fetch)} ROWS ONLY`)).recordset;
  return { enabled: true, rows: rows.map((r) => ({ ...r, accepted: !!r.accepted })), total: n.total, refused: n.refused, page: page.page, pageSize: page.pageSize };
}

/** HR has looked into a refused attempt. The log itself can't be changed. */
async function review(pool, id, note, user) {
  const why = String(note ?? "").trim();
  if (!why) throw new AttemptError("Write what you found.");
  if (!(await ready(pool))) throw new AttemptError("Punch attempts aren't set up on the server yet (migration 792).", 503);
  const r = await pool.request().input("Id", sql.Int, id).input("N", sql.NVarChar(500), why.slice(0, 500)).input("B", sql.NVarChar(150), user?.name || user?.email || null)
    .query("UPDATE dbo.EmployeeFaceVerification SET ReviewedAt = SYSUTCDATETIME(), ReviewedByName = @B, ReviewNote = @N WHERE VerificationId = @Id AND Purpose IN (N'in', N'out') AND Result NOT IN (N'Pass', N'Exempt') AND ReviewedAt IS NULL");
  if (!r.rowsAffected[0]) throw new AttemptError("This attempt was not refused, or is already reviewed.", 409);
  return { message: "Marked as reviewed" };
}

module.exports = { ready, meta, point, write, check, list, review, AttemptError, PHONE };
