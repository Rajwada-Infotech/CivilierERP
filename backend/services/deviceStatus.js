"use strict";
/**
 * Phone settings reported by the Employee Portal App (migration 777) and the "phone health" view:
 * which employees' phones stop tracking, how often, and which setting is wrong.
 */
const { sql } = require("../db");

let ready_ = null;
const ready = async (pool) => (ready_ === true ? true : (ready_ = !!(await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeDeviceStatus', 'U') AS t")).recordset[0]?.t));
const bit = (v) => (v === true ? 1 : v === false ? 0 : null);
const clip = (v, n) => (v == null || v === "" ? null : String(v).slice(0, n));

/** Problems a status row shows, in plain words (empty = all fine). */
function problems(s) {
  if (!s) return ["The app hasn't reported this phone yet — open the updated app once."];
  const p = [];
  if (s.BatteryOptimized === true || s.BatteryOptimized === 1) p.push("Battery saver can stop the app — set Battery to Unrestricted / High background usage");
  if (s.BackgroundLocation === false || s.BackgroundLocation === 0) p.push("Location is not \"Allow all the time\"");
  if (s.PreciseLocation === false || s.PreciseLocation === 0) p.push("Precise location is off");
  if (s.LocationServices === false || s.LocationServices === 0) p.push("Phone location (GPS) is switched off");
  if (s.Notifications === false || s.Notifications === 0) p.push("Notifications are off — the employee won't get alerts");
  return p;
}

async function save(pool, employeeId, b) {
  if (!(await ready(pool))) return null;
  await pool.request().input("E", sql.Int, employeeId).input("P", sql.NVarChar(20), clip(b.platform, 20)).input("M", sql.NVarChar(60), clip(b.manufacturer, 60))
    .input("Mo", sql.NVarChar(80), clip(b.model, 80)).input("V", sql.NVarChar(40), clip(b.appVersion, 40))
    .input("B", sql.Bit, bit(b.batteryOptimized)).input("BL", sql.Bit, bit(b.backgroundLocation)).input("PL", sql.Bit, bit(b.preciseLocation))
    .input("N", sql.Bit, bit(b.notifications)).input("LS", sql.Bit, bit(b.locationServices)).query(`
      MERGE dbo.EmployeeDeviceStatus WITH (HOLDLOCK) AS t USING (SELECT @E AS EmployeeId) s ON t.EmployeeId = s.EmployeeId
      WHEN MATCHED THEN UPDATE SET Platform = @P, Manufacturer = @M, Model = @Mo, AppVersion = @V, BatteryOptimized = @B, BackgroundLocation = @BL,
        PreciseLocation = @PL, Notifications = @N, LocationServices = @LS, UpdatedAt = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (EmployeeId, Platform, Manufacturer, Model, AppVersion, BatteryOptimized, BackgroundLocation, PreciseLocation, Notifications, LocationServices)
        VALUES (@E, @P, @M, @Mo, @V, @B, @BL, @PL, @N, @LS);`);
  return get(pool, employeeId);
}

async function get(pool, employeeId) {
  if (!(await ready(pool))) return null;
  return (await pool.request().input("E", sql.Int, employeeId).query("SELECT * FROM dbo.EmployeeDeviceStatus WHERE EmployeeId = @E")).recordset[0] || null;
}

/** Tracking gaps of employees over the last `days`: count, minutes, last one. */
async function gapStats(pool, days, employeeId = null) {
  const r = await pool.request().input("D", sql.Int, days).input("E", sql.Int, employeeId).query(`
    SELECT m.EmployeeId, COUNT(*) AS Gaps, SUM(DATEDIFF(MINUTE, m.StartAt, ISNULL(m.EndAt, SYSUTCDATETIME()))) AS Minutes, MAX(m.StartAt) AS LastAt
    FROM dbo.EmployeeAttendanceMovement m
    WHERE m.Kind = N'TrackingLost' AND m.StartAt >= DATEADD(DAY, -@D, SYSUTCDATETIME()) AND (@E IS NULL OR m.EmployeeId = @E)
    GROUP BY m.EmployeeId`);
  return new Map(r.recordset.map((x) => [x.EmployeeId, { gaps: x.Gaps, minutes: x.Minutes || 0, lastAt: x.LastAt ? new Date(x.LastAt).toISOString() : null }]));
}

const shape = (s) => s && ({
  platform: s.Platform, manufacturer: s.Manufacturer, model: s.Model, appVersion: s.AppVersion,
  batteryOptimized: s.BatteryOptimized == null ? null : !!s.BatteryOptimized, backgroundLocation: s.BackgroundLocation == null ? null : !!s.BackgroundLocation,
  preciseLocation: s.PreciseLocation == null ? null : !!s.PreciseLocation, notifications: s.Notifications == null ? null : !!s.Notifications,
  locationServices: s.LocationServices == null ? null : !!s.LocationServices, updatedAt: s.UpdatedAt ? new Date(s.UpdatedAt).toISOString() : null,
});

/** The employee's own phone and its tracking gaps (app / portal). */
async function mine(pool, employeeId, days = 30) {
  const s = await get(pool, employeeId);
  const g = (await gapStats(pool, days, employeeId)).get(employeeId) || { gaps: 0, minutes: 0, lastAt: null };
  return { enabled: await ready(pool), status: shape(s), problems: problems(s), gaps: g, days };
}

/** HR: every active employee with Employee Portal access — gaps and phone settings, worst first. */
async function hrList(pool, days = 30) {
  const d = Math.min(Math.max(Number(days) || 30, 1), 90);
  const has = await ready(pool);
  const emps = (await pool.request().query(`
    SELECT e.EmployeeId, e.EmployeeCode, e.EmployeeName, e.Department, ${has ? "s.*" : "NULL AS UpdatedAt"}
    FROM dbo.EmployeeMaster e JOIN dbo.EmployeePortalLogin l ON l.EmployeeId = e.EmployeeId
    ${has ? "LEFT JOIN dbo.EmployeeDeviceStatus s ON s.EmployeeId = e.EmployeeId" : ""}
    WHERE e.IsActive = 1`)).recordset;
  const g = await gapStats(pool, d);
  const rows = emps.map((e) => {
    const st = e.UpdatedAt ? e : null;
    const gp = g.get(e.EmployeeId) || { gaps: 0, minutes: 0, lastAt: null };
    return { employeeId: e.EmployeeId, code: e.EmployeeCode, name: e.EmployeeName, department: e.Department, ...gp, status: shape(st), problems: problems(st) };
  });
  rows.sort((a, b) => b.gaps - a.gaps || b.minutes - a.minutes || b.problems.length - a.problems.length || String(a.name).localeCompare(String(b.name)));
  return { enabled: has, days: d, rows };
}

module.exports = { save, get, mine, hrList, problems };
