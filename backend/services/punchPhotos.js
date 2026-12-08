"use strict";
/**
 * Punch photos (EmployeeAttendance.InPhoto / OutPhoto) are evidence for HR, not needed for the face match.
 *
 *   - Face matched  → no photo kept (time, location and face score are enough).
 *   - Needs review (face-exempt, or no face check ran) → photo kept, AES-GCM encrypted ("enc:v1:" prefix).
 *   - Kept photos are deleted after PUNCH_PHOTO_KEEP_DAYS (default 30). A daily sweep also clears any
 *     photo of a face-matched punch (older rows from before this rule).
 */
const { sql } = require("../db");
const { encryptBytes, decryptBytes, isConfigured } = require("./face/faceCrypto");

const PREFIX = "enc:v1:";
const LABEL = "punch-photo";
const KEEP_DAYS = Math.max(1, Number(process.env.PUNCH_PHOTO_KEEP_DAYS) || 30);

/** Keep the photo only when no face match vouched for the punch. */
const shouldKeep = (v) => !v || !!v.review || v.faceScore == null;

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

async function purge(pool) {
  const has = (await pool.request().query(
    "SELECT COL_LENGTH('dbo.EmployeeAttendance','InFaceScore') AS f, COL_LENGTH('dbo.EmployeeAttendance','NeedsReview') AS n",
  )).recordset[0];
  const matched = (side) => (has.f && has.n ? ` OR (ISNULL(NeedsReview, 0) = 0 AND ${side}FaceScore IS NOT NULL)` : "");
  const r = await pool.request().input("Days", sql.Int, KEEP_DAYS).query(`
    DECLARE @cut DATE = DATEADD(DAY, -@Days, CAST(SYSUTCDATETIME() AS DATE));
    UPDATE dbo.EmployeeAttendance SET InPhoto = NULL WHERE InPhoto IS NOT NULL AND (AttendanceDate < @cut${matched("In")});
    DECLARE @a INT = @@ROWCOUNT;
    UPDATE dbo.EmployeeAttendance SET OutPhoto = NULL WHERE OutPhoto IS NOT NULL AND (AttendanceDate < @cut${matched("Out")});
    SELECT @a + @@ROWCOUNT AS cleared;`);
  return r.recordset[0]?.cleared ?? 0;
}

let timer = null;
function startPunchPhotoSweep() {
  if (timer) return;
  const { getPool } = require("../db");
  const run = async () => {
    try {
      const n = await purge(getPool());
      if (n) console.log(`[punch-photos] cleared ${n} photo(s)`);
    } catch (e) {
      console.error("[punch-photos] sweep failed:", e.message);
    }
  };
  setTimeout(run, 60 * 1000);
  timer = setInterval(run, 24 * 60 * 60 * 1000);
  timer.unref?.();
}

module.exports = { shouldKeep, seal, open, purge, startPunchPhotoSweep, KEEP_DAYS };
