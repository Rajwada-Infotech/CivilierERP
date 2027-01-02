// Removes the per-pile units (and their checks) left on a BOQ line whose activity is checked once for the whole line.
// Before the fix, a line with a BOQ breakdown was always split one unit per pile, whatever the activity's setting; the
// line's own "Whole line" unit is made when the Progress page opens it, and units with checks are never removed by it.
//
// Dry run by default: lists what would go. APPLY=1 deletes, in one transaction. Refuses if any of the checks is Approved.
// Variables: BOQ_NO (e.g. BOQ-2026-0036), ACTIVITY (the activity's name, e.g. AGUR Piling), APPLY=1.
// Run only after the fix is deployed — the old code would make the units again the next time the line is opened.
// Script Console: paste with require("./db") instead of "../db".
require("dotenv").config();
const sql = require("mssql");
const { connectDB, getPool } = require("../db");

(async () => {
  const boqNo = (process.env.BOQ_NO || "").trim();
  const activity = (process.env.ACTIVITY || "").trim();
  const apply = process.env.APPLY === "1";
  if (!boqNo || !activity) throw new Error("Set BOQ_NO and ACTIVITY.");
  await connectDB();
  const pool = getPool();

  const line = (await pool.request().input("No", sql.NVarChar(50), boqNo).input("Act", sql.NVarChar(200), activity).query(`
    SELECT DISTINCT b.BoqID, COALESCE(b.DocNo, b.BoqNo) AS BoqNo, TRY_CAST(ba.ActivityId AS INT) AS ActivityId, ba.ActivityName,
           s.UnitName
    FROM dbo.BOQ b
    JOIN dbo.BoqActivities ba ON ba.BoqID = b.BoqID
    LEFT JOIN dbo.EngActivityCheckSetup s ON s.ActivityId = TRY_CAST(ba.ActivityId AS INT)
    WHERE COALESCE(b.DocNo, b.BoqNo) = @No AND ba.ActivityName = @Act`)).recordset;
  if (line.length !== 1) throw new Error(`Expected one line for ${boqNo} / ${activity}, found ${line.length}.`);
  const { BoqID, ActivityId, UnitName } = line[0];
  console.log("Line:", JSON.stringify(line[0]));
  if (UnitName) throw new Error(`${activity} is checked per unit ("${UnitName}"), so its per-pile units are right. Nothing to do.`);

  const units = (await pool.request().input("b", sql.Int, BoqID).input("a", sql.Int, ActivityId).query(`
    SELECT u.Id, u.UnitLabel, u.UnitType, u.TypeNo,
           (SELECT COUNT(*) FROM dbo.EngCheckMaterial m WHERE m.UnitId = u.Id) AS Materials
    FROM dbo.EngCheckUnit u WHERE u.BoqID = @b AND u.ActivityId = @a AND u.UnitType IS NOT NULL`)).recordset;
  const ids = units.map((u) => Number(u.Id));
  const checks = ids.length ? (await pool.request().query(`
    SELECT c.Id, c.UnitId, t.Name AS CheckName, c.Status, c.CheckDate, c.CreatedBy,
           (SELECT COUNT(*) FROM dbo.EngCheckFile f WHERE f.CheckId = c.Id) AS Files
    FROM dbo.EngCheck c JOIN dbo.EngCheckType t ON t.Id = c.CheckTypeId WHERE c.UnitId IN (${ids.join(",")})`)).recordset : [];

  console.log(`Per-pile units: ${units.length}`);
  console.table(units);
  console.log(`Their checks: ${checks.length}`);
  if (checks.length) console.table(checks);
  if (!units.length) { console.log("Nothing to remove."); process.exit(0); }
  if (checks.some((c) => c.Status === "Approved")) throw new Error("One of these checks is Approved — not removing anything.");
  if (!apply) { console.log("Dry run: nothing changed. Run again with APPLY=1 to remove the above."); process.exit(0); }

  const checkIds = checks.map((c) => Number(c.Id));
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const q = (text) => new sql.Request(tx).query(text);
    let log = 0;
    if (checkIds.length) {
      log = (await q(`DELETE FROM dbo.ApprovalAuditLog WHERE TableName = N'EngCheck' AND RecordId IN (${checkIds.join(",")})`)).rowsAffected[0];
      await q(`DELETE FROM dbo.EngCheckFile WHERE CheckId IN (${checkIds.join(",")})`);
      await q(`DELETE FROM dbo.EngCheck WHERE Id IN (${checkIds.join(",")})`);
    }
    await q(`DELETE FROM dbo.EngCheckMaterial WHERE UnitId IN (${ids.join(",")})`);
    const gone = (await q(`DELETE FROM dbo.EngCheckUnit WHERE Id IN (${ids.join(",")})`)).rowsAffected[0];
    await tx.commit();
    console.log(`Removed ${gone} unit(s), ${checkIds.length} check(s), ${log} approval log row(s).`);
  } catch (e) {
    await tx.rollback();
    throw e;
  }
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
