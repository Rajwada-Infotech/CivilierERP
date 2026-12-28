"use strict";
/** Geofence check against the employee's assigned Work Locations (Work Location Master + EmployeeWorkLocation). */
const { sql } = require("../../db");
const { hasAccessType, kindSql, hasPunchOutAtVisit } = require("../workLocationAccess");

const R = 6371008.8; // mean Earth radius, metres
const rad = (d) => (d * Math.PI) / 180;
/** Haversine distance in metres. */
function haversine(lat1, lng1, lat2, lng2) {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

const MAX_AGE_S = 180;
const maxAccuracy = () => Number(process.env.ATTENDANCE_GPS_MAX_ACCURACY_M) || 100;

/** Active locations this employee may punch at. */
async function officesOf(pool, employeeId, kind) {
  // Punch Out may also be at a Visit Office when HR has allowed it for this employee (Punch In: own punch office only).
  const has = await hasAccessType(pool);
  const visitOut = kind === "out" && has && (await hasPunchOutAtVisit(pool))
    && !!(await pool.request().input("E", sql.Int, employeeId).query("SELECT PunchOutAtVisit FROM dbo.EmployeeMaster WHERE EmployeeId = @E")).recordset[0]?.PunchOutAtVisit;
  return (await pool.request().input("E", sql.Int, employeeId).query(`
    SELECT w.LocationId, w.LocationName, CAST(w.Latitude AS FLOAT) AS Lat, CAST(w.Longitude AS FLOAT) AS Lng, w.RadiusMeters
    FROM dbo.EmployeeWorkLocation x JOIN dbo.WorkLocationMaster w ON w.LocationId = x.LocationId AND w.IsActive = 1
    WHERE x.EmployeeId = @E AND (${kindSql(has, "Punch")}${visitOut ? ` OR ${kindSql(has, "Visit")}` : ""})`)).recordset;
}

/**
 * { ok, code, location, distanceM, accuracyM, reason } — ok when the point is inside at least one assigned, active location's
 * radius and the reported GPS accuracy is good enough. The nearest location is reported either way. A refusal says which it
 * is: WEAK_GPS (reading too rough to use), UNSURE (outside, but by less than the reading may be wrong), OUTSIDE (outside
 * even so), STALE (an old reading). None of them is accepted: the radius is never stretched.
 */
async function checkGeofence(pool, employeeId, { lat, lng, acc, meta }, kind = "in") {
  const locs = await officesOf(pool, employeeId, kind);
  if (!locs.length) return { ok: false, code: "NO_OFFICE", reason: "No punch office is assigned to you. Ask HR to add one in Employee Master." };
  // Newer apps say how old their reading is (the time to take the photo is part of it).
  if (meta?.ageS != null && (meta.ageS > MAX_AGE_S || meta.ageS < -5)) return { ok: false, code: "STALE", accuracyM: acc, reason: "Your location is out of date. Please punch again." };
  const ranked = locs.map((l) => ({ ...l, d: haversine(lat, lng, l.Lat, l.Lng) })).sort((a, b) => a.d - b.d);
  const inside = ranked.find((l) => l.d <= l.RadiusMeters);
  const near = inside || ranked[0];
  const distanceM = Math.round(near.d);
  if (acc == null || acc > maxAccuracy()) {
    return { ok: false, code: "WEAK_GPS", location: near, distanceM, accuracyM: acc, reason: `Your GPS signal is too weak (±${acc ?? "?"} m, needs ±${maxAccuracy()} m or better). Move to an open area and try again.` };
  }
  if (!inside && near.d - acc <= near.RadiusMeters) {
    return { ok: false, code: "UNSURE", location: near, distanceM, accuracyM: acc, reason: `Your phone can't tell exactly where you are: it shows ${distanceM} m from ${near.LocationName} but may be wrong by ${acc} m (allowed ${near.RadiusMeters} m). Go near a window or outside and try again.` };
  }
  if (!inside) return { ok: false, code: "OUTSIDE", location: near, distanceM, accuracyM: acc, reason: `You are ${distanceM} m from ${near.LocationName} (allowed ${near.RadiusMeters} m). Punch from your work location.` };
  return { ok: true, location: inside, distanceM, accuracyM: acc };
}

/** The offices a punch of this kind is allowed at: the app checks its readings against them before it asks the server. */
async function punchOffices(pool, employeeId, kind) {
  return (await officesOf(pool, employeeId, kind)).map((l) => ({ name: l.LocationName, lat: l.Lat, lng: l.Lng, radius: l.RadiusMeters }));
}

module.exports = { haversine, checkGeofence, punchOffices };
