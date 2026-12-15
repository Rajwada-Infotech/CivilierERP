// A floor's blueprint (migration 755) and how a room falls back to it.
//
// Floors come from Auto Project Setup (dbo.CrmProjectAutoSetupFloor, one block) or are added in Floor Master
// (dbo.DprFloorMaster, one block or — BlockId NULL — every block of the project). Floor Master uploads one drawing per
// floor; every unit on that floor (UnitMaster.ProjectId / BlockId / FloorNo) then shows it for any room without a
// blueprint of its own. The drawing is stored once on the floor, not copied into each room.

const { sql } = require("../db");

const BLUEPRINT_MIME_TYPES = new Set(["application/pdf", "image/jpeg", "image/jpg", "image/png"]);

// The two floor tables, by the `source` Floor Master's list gives each row.
const FLOOR_TABLES = { setup: "dbo.CrmProjectAutoSetupFloor", manual: "dbo.DprFloorMaster" };

// The floor blueprint that applies to a unit (alias `u`), most specific first: the setup floor of its block, a floor
// added for its block, then a floor added for all blocks. Used inside OUTER APPLY / CROSS APPLY.
const FLOOR_BLUEPRINT_FOR_UNIT = (cols) => `
  SELECT TOP 1 ${cols} FROM (
    SELECT 1 AS pri, f.FloorNo, f.FloorLabel, f.BlueprintFileName, f.BlueprintMimeType, f.BlueprintFileData
      FROM dbo.CrmProjectAutoSetupFloor f
     WHERE f.BlockId = u.BlockId AND f.FloorNo = u.FloorNo AND f.IsActive = 1 AND f.BlueprintFileData IS NOT NULL
    UNION ALL
    SELECT CASE WHEN m.BlockId IS NULL THEN 3 ELSE 2 END, m.FloorNo, m.FloorLabel, m.BlueprintFileName, m.BlueprintMimeType, m.BlueprintFileData
      FROM dbo.DprFloorMaster m
     WHERE m.ProjectId = u.ProjectId AND m.FloorNo = u.FloorNo AND (m.BlockId IS NULL OR m.BlockId = u.BlockId)
       AND m.IsActive = 1 AND m.BlueprintFileData IS NOT NULL
  ) fb ORDER BY fb.pri`;

/** The blueprint of the floor a room's unit is on, or null. { fileName, mimeType, dataBase64, floorLabel } */
async function floorBlueprintForRoom(pool, roomId) {
  const r = await pool.request().input("Id", sql.Int, roomId).query(`
    SELECT b.FloorLabel, b.BlueprintFileName, b.BlueprintMimeType, b.BlueprintFileData
      FROM dbo.RoomMaster r
      JOIN dbo.UnitMaster u ON u.Id = r.UnitId
     CROSS APPLY (${FLOOR_BLUEPRINT_FOR_UNIT("fb.FloorLabel, fb.BlueprintFileName, fb.BlueprintMimeType, fb.BlueprintFileData")}) b
     WHERE r.Id = @Id`);
  const row = r.recordset[0];
  if (!row) return null;
  return { fileName: row.BlueprintFileName, mimeType: row.BlueprintMimeType, dataBase64: row.BlueprintFileData, floorLabel: row.FloorLabel };
}

module.exports = { BLUEPRINT_MIME_TYPES, FLOOR_TABLES, FLOOR_BLUEPRINT_FOR_UNIT, floorBlueprintForRoom };
