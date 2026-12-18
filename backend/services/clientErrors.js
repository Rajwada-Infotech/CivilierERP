"use strict";
/** Errors reported by the Employee Portal App (migration 775): one row per distinct error, counted. */
const crypto = require("crypto");
const { sql } = require("../db");

let ready_ = null;
const ready = async (pool) => (ready_ === true ? true : (ready_ = !!(await pool.request().query("SELECT OBJECT_ID('dbo.ClientErrorLog', 'U') AS t")).recordset[0]?.t));
const clip = (v, n) => (v == null ? null : String(v).slice(0, n));

async function report(pool, { app, appVersion, platform, message, stack, screen, fatal }, { userId, employeeId }) {
  if (!(await ready(pool))) return;
  const msg = clip(message, 500);
  if (!msg) return;
  const a = clip(app || "employee", 30);
  const v = clip(appVersion, 40);
  const firstLine = String(stack || "").split("\n").find((l) => l.trim()) || "";
  const fp = crypto.createHash("sha256").update(`${a}|${v}|${msg}|${firstLine}`).digest("hex");
  await pool.request().input("A", sql.NVarChar(30), a).input("V", sql.NVarChar(40), v).input("P", sql.NVarChar(20), clip(platform, 20))
    .input("F", sql.NVarChar(64), fp).input("M", sql.NVarChar(500), msg).input("S", sql.NVarChar(4000), clip(stack, 4000))
    .input("Sc", sql.NVarChar(100), clip(screen, 100)).input("Fa", sql.Bit, fatal ? 1 : 0).input("U", sql.Int, userId ?? null).input("E", sql.Int, employeeId ?? null)
    .query(`
      MERGE dbo.ClientErrorLog WITH (HOLDLOCK) AS t USING (SELECT @F AS Fingerprint) s ON t.Fingerprint = s.Fingerprint
      WHEN MATCHED THEN UPDATE SET Hits = t.Hits + 1, LastAt = SYSUTCDATETIME(), UserId = @U, EmployeeId = @E, Fatal = CASE WHEN @Fa = 1 THEN 1 ELSE t.Fatal END
      WHEN NOT MATCHED THEN INSERT (App, AppVersion, Platform, Fingerprint, Message, Stack, Screen, Fatal, UserId, EmployeeId)
        VALUES (@A, @V, @P, @F, @M, @S, @Sc, @Fa, @U, @E);`);
}

async function list(pool, days = 30) {
  if (!(await ready(pool))) return { enabled: false, rows: [] };
  const r = await pool.request().input("D", sql.Int, Math.min(Math.max(Number(days) || 30, 1), 90)).query(`
    SELECT TOP 300 l.ErrorId, l.App, l.AppVersion, l.Platform, l.Message, l.Stack, l.Screen, l.Fatal, l.Hits, l.FirstAt, l.LastAt,
           e.EmployeeName, e.EmployeeCode
    FROM dbo.ClientErrorLog l LEFT JOIN dbo.EmployeeMaster e ON e.EmployeeId = l.EmployeeId
    WHERE l.LastAt >= DATEADD(DAY, -@D, SYSUTCDATETIME()) ORDER BY l.LastAt DESC`);
  return { enabled: true, rows: r.recordset };
}

module.exports = { report, list };
