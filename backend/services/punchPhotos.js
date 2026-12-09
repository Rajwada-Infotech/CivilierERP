"use strict";
/**
 * Punch photos (EmployeeAttendance.InPhoto / OutPhoto) are evidence for HR, not needed for the face match.
 *
 *   - Every punch photo is kept AES-GCM encrypted ("enc:v1:" prefix) for that day only. When the employee punches
 *     In on a new day, their earlier days' photos are deleted. Time, location and face score stay.
 */
const { sql } = require("../db");
const { encryptBytes, decryptBytes, isConfigured } = require("./face/faceCrypto");

const PREFIX = "enc:v1:";
const LABEL = "punch-photo";

/** Every punch photo is kept (until the employee's next punch-in day). */
const shouldKeep = () => true;

/** Data URL → what is stored (encrypted when the face key is set). */
function seal(employeeId, dataUrl) {
  if (!dataUrl) return null;
  if (!isConfigured()) return dataUrl;
  const b64 = String(dataUrl).split(",")[1] || "";
  return PREFIX + encryptBytes(LABEL, employeeId, Buffer.from(b64, "base64")).toString("base64");
}

/** Stored value → data URL (null if it can't be read). */
function open(employeeId, stored) {
  if (!stored) return null;
  if (!String(stored).startsWith(PREFIX)) return stored;
  try {
    const bytes = decryptBytes(LABEL, employeeId, Buffer.from(String(stored).slice(PREFIX.length), "base64"));
    return `data:image/jpeg;base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}

/** On a punch In: delete this employee's photos from every earlier day. */
async function purgeEarlier(pool, employeeId, attendanceDate) {
  const r = await pool.request().input("E", sql.Int, employeeId).input("D", sql.Date, attendanceDate).query(`
    UPDATE dbo.EmployeeAttendance SET InPhoto = NULL, OutPhoto = NULL
    WHERE EmployeeId = @E AND AttendanceDate < @D AND (InPhoto IS NOT NULL OR OutPhoto IS NOT NULL)`);
  return r.rowsAffected[0] || 0;
}

/** The employee left (made inactive or deleted): delete all their punch photos. */
async function purgeAll(executor, employeeId) {
  const r = await executor.request().input("E", sql.Int, employeeId).query(`
    UPDATE dbo.EmployeeAttendance SET InPhoto = NULL, OutPhoto = NULL
    WHERE EmployeeId = @E AND (InPhoto IS NOT NULL OR OutPhoto IS NOT NULL)`);
  return r.rowsAffected[0] || 0;
}

module.exports = { shouldKeep, seal, open, purgeEarlier, purgeAll };
