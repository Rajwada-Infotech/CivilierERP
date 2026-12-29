"use strict";
/**
 * A changed Work Location, for the user to confirm: the pin and radius as they were and as they would be, and what that
 * does to the people who punch there (their accepted punches of the last 30 days, measured against the new circle).
 * Punching and location tracking use a new pin at once, so a pin moved by a stray touch stops everyone there from punching.
 */
const { sql } = require("../db");
const { haversine } = require("./face/geofence");
const { hasAccessType, kindSql } = require("./workLocationAccess");

const DAYS = 30;

/** `next` = { lat, lng, radius, active }. → null when neither pin nor radius changes and it isn't being made inactive.
 *  `risk`: more punches would be refused than today. */
async function moveImpact(pool, id, next) {
  const rq = () => pool.request().input("Id", sql.Int, id);
  const was = (await rq().query(`
    SELECT LocationName AS name, CAST(Latitude AS FLOAT) AS lat, CAST(Longitude AS FLOAT) AS lng, RadiusMeters AS radius, IsActive AS active
    FROM dbo.WorkLocationMaster WHERE LocationId = @Id`)).recordset[0];
  if (!was) return null;
  const closing = !!was.active && !next.active;
  if (was.lat === next.lat && was.lng === next.lng && was.radius === next.radius && !closing) return null;
  const moved = haversine(was.lat, was.lng, next.lat, next.lng);

  // Only people still assigned here: a punch by somebody who has left this office says nothing about tomorrow.
  const punches = (await rq().input("Days", sql.Int, DAYS).query(`
    SELECT a.EmployeeId AS employeeId, e.EmployeeName AS name, CAST(p.Lat AS FLOAT) AS lat, CAST(p.Lng AS FLOAT) AS lng
    FROM dbo.EmployeeAttendance a
    JOIN dbo.EmployeeMaster e ON e.EmployeeId = a.EmployeeId AND e.IsActive = 1
    CROSS APPLY (VALUES (a.InLocationId, a.InLatitude, a.InLongitude), (a.OutLocationId, a.OutLatitude, a.OutLongitude)) p(LocationId, Lat, Lng)
    WHERE a.AttendanceDate >= DATEADD(DAY, -@Days, CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE))
      AND p.LocationId = @Id AND p.Lat IS NOT NULL AND p.Lng IS NOT NULL
      AND EXISTS (SELECT 1 FROM dbo.EmployeeWorkLocation x WHERE x.EmployeeId = a.EmployeeId AND x.LocationId = @Id)`)).recordset;
  const inside = (c, p) => haversine(c.lat, c.lng, p.lat, p.lng) <= c.radius;
  const by = new Map();
  let before = 0, outside = 0;
  for (const p of punches) {
    const row = by.get(p.employeeId) ?? { employeeId: p.employeeId, name: p.name, punches: 0, outside: 0 };
    by.set(p.employeeId, row);
    row.punches++;
    if (!inside(was, p)) before++;
    if (!next.active || !inside(next, p)) { outside++; row.outside++; }
  }

  const n = (await rq().query(`
    SELECT (SELECT COUNT(DISTINCT x.EmployeeId) FROM dbo.EmployeeWorkLocation x JOIN dbo.EmployeeMaster e ON e.EmployeeId = x.EmployeeId AND e.IsActive = 1
            WHERE x.LocationId = @Id AND ${kindSql(await hasAccessType(pool), "Punch")}) AS assigned,
      (SELECT COUNT(*) FROM dbo.EmployeeAttendance a WHERE a.InLocationId = @Id AND a.InTime IS NOT NULL AND a.OutTime IS NULL
        AND a.AttendanceDate = CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE)) AS punchedIn`)).recordset[0];
  // Worse than today, or (no punches to go by) a pin that lands outside its present circle, or an office closed to people.
  const blind = !punches.length && n.assigned > 0 && (!next.active || moved > was.radius);
  return {
    risk: !!was.active && (outside > before || blind), name: was.name, closing, days: DAYS,
    from: { lat: was.lat, lng: was.lng }, to: { lat: next.lat, lng: next.lng }, moved: Math.round(moved * 10) / 10, radiusFrom: was.radius, radiusTo: next.radius,
    punches: punches.length, outside, assigned: n.assigned, punchedIn: n.punchedIn,
    people: [...by.values()].filter((p) => p.outside).sort((a, b) => b.outside - a.outside || a.name.localeCompare(b.name)),
  };
}

/** The change in words, for the activity log. */
function describe(m) {
  const at = (p) => `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;
  return [
    m.moved > 0 && `pin moved ${m.moved} m (${at(m.from)} to ${at(m.to)})`,
    m.radiusFrom !== m.radiusTo && `radius ${m.radiusFrom} m to ${m.radiusTo} m`,
    m.closing && "made inactive",
    m.risk && `saved after a warning that ${m.outside} of ${m.punches} recent punches would be refused`,
  ].filter(Boolean).join("; ");
}

module.exports = { moveImpact, describe, DAYS };
