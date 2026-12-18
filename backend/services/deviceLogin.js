"use strict";
/**
 * Quick sign-in for the Employee Portal App (migration 776). See the migration for the idea. The secret is 32 random
 * bytes; only its SHA-256 is stored; compared in constant time. A device login is refused once expired / revoked, when
 * the user or employee is inactive, or when the user isn't an Employee Portal login any more.
 */
const crypto = require("crypto");
const { sql } = require("../db");

const DAYS = 90, MAX_DEVICES = 3;
const hash = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
let ready_ = null;
const ready = async (pool) => (ready_ === true ? true : (ready_ = !!(await pool.request().query("SELECT OBJECT_ID('dbo.UserDeviceLogin', 'U') AS t")).recordset[0]?.t));

async function enroll(pool, { userId, employeeId, deviceName, platform }) {
  if (!(await ready(pool))) { const e = new Error("Quick sign-in isn't set up on the server yet."); e.status = 503; throw e; }
  const secret = crypto.randomBytes(32).toString("base64url");
  // Keep at most MAX_DEVICES active: revoke the oldest beyond that.
  await pool.request().input("U", sql.Int, userId).input("N", sql.Int, MAX_DEVICES - 1).query(`
    UPDATE dbo.UserDeviceLogin SET RevokedAt = SYSUTCDATETIME()
    WHERE DeviceLoginId IN (SELECT DeviceLoginId FROM dbo.UserDeviceLogin WHERE UserId = @U AND RevokedAt IS NULL AND ExpiresAt > SYSUTCDATETIME()
                            ORDER BY CreatedAt DESC, DeviceLoginId DESC OFFSET @N ROWS)`);
  const r = await pool.request().input("U", sql.Int, userId).input("E", sql.Int, employeeId).input("H", sql.Char(64), hash(secret))
    .input("D", sql.NVarChar(100), String(deviceName || "").slice(0, 100) || null).input("P", sql.NVarChar(20), String(platform || "").slice(0, 20) || null)
    .input("X", sql.Int, DAYS).query(`
      INSERT INTO dbo.UserDeviceLogin (UserId, EmployeeId, SecretHash, DeviceName, Platform, ExpiresAt)
      OUTPUT INSERTED.DeviceLoginId, INSERTED.ExpiresAt VALUES (@U, @E, @H, @D, @P, DATEADD(DAY, @X, SYSUTCDATETIME()))`);
  return { id: r.recordset[0].DeviceLoginId, secret, expiresAt: new Date(r.recordset[0].ExpiresAt).toISOString() };
}

/** The user behind a valid device login, or null. Marks it used. */
async function verify(pool, id, secret) {
  if (!(await ready(pool))) return null;
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0 || typeof secret !== "string" || secret.length < 20 || secret.length > 200) return null;
  const row = (await pool.request().input("Id", sql.Int, n).query(`
    SELECT d.DeviceLoginId, d.UserId, d.EmployeeId, d.SecretHash, e.Email AS EmployeeEmail
    FROM dbo.UserDeviceLogin d JOIN dbo.EmployeeMaster e ON e.EmployeeId = d.EmployeeId AND e.IsActive = 1
    WHERE d.DeviceLoginId = @Id AND d.RevokedAt IS NULL AND d.ExpiresAt > SYSUTCDATETIME()`)).recordset[0];
  const a = Buffer.from(hash(secret)), b = Buffer.from(String(row?.SecretHash || "").padEnd(64, "0").slice(0, 64));
  const ok = !!row && a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!ok) return null;
  await pool.request().input("Id", sql.Int, n).query("UPDATE dbo.UserDeviceLogin SET LastUsedAt = SYSUTCDATETIME() WHERE DeviceLoginId = @Id");
  return { userId: row.UserId, employeeId: row.EmployeeId, employeeEmail: row.EmployeeEmail };
}

async function revoke(pool, { id, userId, all = false }) {
  if (!(await ready(pool))) return 0;
  const r = await pool.request().input("Id", sql.Int, Number(id) || null).input("U", sql.Int, userId).input("A", sql.Bit, all ? 1 : 0).query(`
    UPDATE dbo.UserDeviceLogin SET RevokedAt = SYSUTCDATETIME() WHERE UserId = @U AND RevokedAt IS NULL AND (@A = 1 OR DeviceLoginId = @Id)`);
  return r.rowsAffected[0] || 0;
}

module.exports = { enroll, verify, revoke, DAYS };
