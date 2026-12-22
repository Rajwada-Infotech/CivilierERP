// Layout Drawings (migration 781): one drawing per project, block, floor, unit or room, and the stack a room shows.
//
// A room shows every drawing that covers it, the closest first:
//   1 room · 2 unit · 3 floor of its block · 4 floor of every block · 5 block · 6 project
// The first one is the room's drawing (Work Allocation's preview and markup, Reporting, the phone app); the rest are
// listed under it. Removing a drawing lets the next one show again; nothing is copied into the rooms.

const { sql } = require("../db");
const { floorName } = require("./projectFloors");

const LAYOUT_MIME_TYPES = new Set(["application/pdf", "image/jpeg", "image/jpg", "image/png"]);
const LAYOUT_MAX_BYTES = 10 * 1024 * 1024;
const LEVELS = ["project", "block", "floor", "unit", "room"];

// Rank of a drawing row `d` (lower = closer to the room). Floors of every block (BlockId NULL) sit under one block's.
const RANK_SQL = `CASE d.ScopeLevel WHEN 'room' THEN 1 WHEN 'unit' THEN 2
  WHEN 'floor' THEN CASE WHEN d.BlockId IS NULL THEN 4 ELSE 3 END WHEN 'block' THEN 5 ELSE 6 END`;

// The drawings covering a unit (alias `u`) — and, when `roomAlias` is given, that room. For use in a WHERE.
const COVERS_SQL = (roomAlias) => `d.ProjectId = u.ProjectId AND (
     ${roomAlias ? `(d.ScopeLevel = 'room' AND d.RoomId = ${roomAlias}.Id) OR` : ""}
     (d.ScopeLevel = 'unit' AND d.UnitId = u.Id)
  OR (d.ScopeLevel = 'floor' AND u.FloorNo IS NOT NULL AND d.FloorNo = u.FloorNo AND (d.BlockId = u.BlockId OR d.BlockId IS NULL))
  OR (d.ScopeLevel = 'block' AND d.BlockId = u.BlockId)
  OR  d.ScopeLevel = 'project')`;

// What each drawing is for, in words: "Project", "Block A", "Block A · Floor 3", "Floor 3 · all blocks", "Unit A-302",
// "A-302 · Kitchen". Floor labels come from the project's floors (Auto Project Setup, Floor Master).
const META_COLS = `d.Id AS id, d.ScopeLevel AS level, d.ProjectId AS projectId, d.BlockId AS blockId, d.FloorNo AS floorNo,
  d.UnitId AS unitId, d.RoomId AS roomId, d.Title AS title, d.FileName AS fileName, d.MimeType AS mimeType,
  d.FileSize AS fileSize, d.UploadedBy AS uploadedBy, d.UploadedAt AS uploadedAt,
  b.BlockName AS blockName, un.UnitName AS unitName, rm.RoomName AS roomName,
  COALESCE(sf.FloorLabel, mf.FloorLabel) AS floorLabel`;
const META_JOINS = `
  LEFT JOIN dbo.BlockMaster b ON b.Id = d.BlockId
  LEFT JOIN dbo.UnitMaster un ON un.Id = d.UnitId
  LEFT JOIN dbo.RoomMaster rm ON rm.Id = d.RoomId
  OUTER APPLY (SELECT TOP 1 f.FloorLabel FROM dbo.CrmProjectAutoSetupFloor f
                WHERE d.ScopeLevel = 'floor' AND f.ProjectId = d.ProjectId AND f.FloorNo = d.FloorNo AND f.IsActive = 1
                  AND (d.BlockId IS NULL OR f.BlockId = d.BlockId)) sf
  OUTER APPLY (SELECT TOP 1 m.FloorLabel FROM dbo.DprFloorMaster m
                WHERE d.ScopeLevel = 'floor' AND m.ProjectId = d.ProjectId AND m.FloorNo = d.FloorNo AND m.IsActive = 1
                  AND (m.BlockId IS NULL OR m.BlockId = d.BlockId)) mf`;

function scopeLabel(row) {
  const floor = row.floorNo != null ? floorName(row.floorNo, row.floorLabel) : null;
  switch (row.level) {
    case "project": return "Whole project";
    case "block": return row.blockName || "Block";
    case "floor": return row.blockId ? `${row.blockName || "Block"} · ${floor}` : `${floor} · all blocks`;
    case "unit": return `Unit ${row.unitName || row.unitId}`;
    case "room": return `${row.unitName || "Unit"} · ${row.roomName || "Room"}`;
    default: return row.level;
  }
}
const withLabel = (row) => ({ ...row, scopeLabel: scopeLabel(row) });

/** The drawings covering a room, closest first (no file data). [] when the room has none or doesn't exist. */
async function layoutStackForRoom(pool, roomId) {
  const r = await pool.request().input("RoomId", sql.Int, roomId).query(`
    SELECT ${META_COLS}, ${RANK_SQL} AS rank
      FROM dbo.RoomMaster r
      JOIN dbo.UnitMaster u ON u.Id = r.UnitId
      JOIN dbo.DprLayoutDrawing d ON ${COVERS_SQL("r")}
      ${META_JOINS}
     WHERE r.Id = @RoomId
     ORDER BY ${RANK_SQL}, d.UploadedAt DESC`);
  return r.recordset.map(withLabel);
}

/** The project a room belongs to (via its unit), or null. */
async function projectOfRoom(pool, roomId) {
  const r = await pool.request().input("RoomId", sql.Int, roomId).query(
    "SELECT u.ProjectId FROM dbo.RoomMaster r JOIN dbo.UnitMaster u ON u.Id = r.UnitId WHERE r.Id = @RoomId");
  return r.recordset[0]?.ProjectId ?? null;
}

/** One drawing with its file. { id, level, scopeLabel, fileName, mimeType, dataBase64, projectId } or null. */
async function layoutDrawingFile(pool, id) {
  const r = await pool.request().input("Id", sql.Int, id).query(`
    SELECT ${META_COLS}, d.FileData AS dataBase64 FROM dbo.DprLayoutDrawing d ${META_JOINS} WHERE d.Id = @Id`);
  return r.recordset[0] ? withLabel(r.recordset[0]) : null;
}

/** The closest drawing of a room, with its file — what GET /room-master/:id/blueprint has always returned. */
async function topLayoutForRoom(pool, roomId) {
  const [top] = await layoutStackForRoom(pool, roomId);
  return top ? layoutDrawingFile(pool, top.id) : null;
}

module.exports = {
  LAYOUT_MIME_TYPES, LAYOUT_MAX_BYTES, LEVELS, RANK_SQL, COVERS_SQL, META_COLS, META_JOINS,
  scopeLabel, withLabel, layoutStackForRoom, layoutDrawingFile, topLayoutForRoom, projectOfRoom,
};
