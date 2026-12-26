// Layout Drawings (migration 781): one drawing per project, block, floor, unit or room, and the stack a room shows.
//
// A room shows every drawing that covers it, the closest first:
//   1 room · 2 unit · 3 floor of its block · 4 floor of every block · 5 block · 6 project
// The first one is the room's drawing (Work Allocation's preview and markup, Reporting, the phone app); the rest are
// listed under it. Removing a drawing lets the next one show again; nothing is copied into the rooms.
// A replaced or removed drawing is kept with RemovedAt set (migration 782): it covers no room, but can be opened, put
// back, and still carries the markup drawn on it.

const zlib = require("zlib");
const { promisify } = require("util");
const { sql } = require("../db");
const { floorName } = require("./projectFloors");

const LAYOUT_MIME_TYPES = new Set(["application/pdf", "image/jpeg", "image/jpg", "image/png"]);
const LAYOUT_MAX_BYTES = 10 * 1024 * 1024;
const LEVELS = ["project", "block", "floor", "unit", "room"];

// Rank of a drawing row `d` (lower = closer to the room). Floors of every block (BlockId NULL) sit under one block's.
const RANK_SQL = `CASE d.ScopeLevel WHEN 'room' THEN 1 WHEN 'unit' THEN 2
  WHEN 'floor' THEN CASE WHEN d.BlockId IS NULL THEN 4 ELSE 3 END WHEN 'block' THEN 5 ELSE 6 END`;

// The drawings covering a unit (alias `u`) — and, when `roomAlias` is given, that room. For use in a WHERE.
const COVERS_SQL = (roomAlias) => `d.RemovedAt IS NULL AND d.ProjectId = u.ProjectId AND (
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
  d.RemovedAt AS removedAt, d.RemovedBy AS removedBy,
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

// ── A PDF as a picture (the phone app has no PDF viewer) ─────────────────────────────────────────────────────────────
const PREVIEW_LONG_SIDE = 3200; // px; lines stay readable when zoomed on a phone
const deflate = promisify(zlib.deflate);
let pdfium = null; // the library, loaded on first use and then kept

/** A PNG (RGB, 8 bit) from RGBA pixels. */
async function rgbaToPng(data, width, height) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height); // each row starts with filter byte 0
  for (let y = 0, i = 0; y < height; y++) {
    let o = y * stride + 1;
    for (let x = 0; x < width; x++, i += 4) { raw[o++] = data[i]; raw[o++] = data[i + 1]; raw[o++] = data[i + 2]; }
  }
  const chunk = (type, body) => {
    const out = Buffer.alloc(body.length + 12);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, "latin1");
    body.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, body.length + 8)), body.length + 8);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8; // bits
  head[9] = 2; // RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head), chunk("IDAT", await deflate(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A PDF's first page as a PNG buffer. */
async function pdfFirstPagePng(pdf) {
  if (!pdfium) pdfium = require("@hyzyla/pdfium").PDFiumLibrary.init().catch((e) => { pdfium = null; throw e; });
  const doc = await (await pdfium).loadDocument(pdf);
  try {
    const page = doc.getPage(0);
    const { originalWidth: w, originalHeight: h } = page.getOriginalSize();
    const r = await page.render({ scale: PREVIEW_LONG_SIDE / Math.max(w, h), render: "bitmap" });
    return await rgbaToPng(r.data, r.width, r.height);
  } finally {
    doc.destroy();
  }
}

/** A drawing (from layoutDrawingFile) as a picture: a PDF's first page as PNG, made once and stored; an image as it is. */
async function asPicture(pool, drawing) {
  if (drawing.mimeType !== "application/pdf") return drawing;
  const kept = (await pool.request().input("Id", sql.Int, drawing.id).query(
    "SELECT PreviewImage AS img FROM dbo.DprLayoutDrawing WHERE Id = @Id")).recordset[0]?.img;
  const png = kept || await pdfFirstPagePng(Buffer.from(drawing.dataBase64, "base64"));
  if (!kept) {
    await pool.request().input("Id", sql.Int, drawing.id).input("Img", sql.VarBinary(sql.MAX), png).query(
      "UPDATE dbo.DprLayoutDrawing SET PreviewImage = @Img WHERE Id = @Id");
  }
  return { ...drawing, mimeType: "image/png", dataBase64: png.toString("base64") };
}

/**
 * Keeps away the drawing of a floor that was just deleted (blockId null = a floor of every block), unless the floor is
 * still there some other way: in Auto Project Setup, in Floor Master, or because units are on it.
 */
async function retireDeletedFloorDrawing(db, { projectId, blockId, floorNo, by }) {
  await db.request().input("P", sql.Int, projectId).input("B", sql.Int, blockId ?? null).input("F", sql.Int, floorNo)
    .input("By", sql.NVarChar(200), by).query(`
    UPDATE dbo.DprLayoutDrawing SET RemovedAt = SYSDATETIME(), RemovedBy = @By
     WHERE RemovedAt IS NULL AND ScopeLevel = 'floor' AND ProjectId = @P AND FloorNo = @F
       AND (BlockId = @B OR (BlockId IS NULL AND @B IS NULL))
       AND NOT EXISTS (SELECT 1 FROM dbo.CrmProjectAutoSetupFloor f WHERE f.ProjectId = @P AND f.FloorNo = @F AND f.IsActive = 1 AND (@B IS NULL OR f.BlockId = @B))
       AND NOT EXISTS (SELECT 1 FROM dbo.DprFloorMaster m WHERE m.ProjectId = @P AND m.FloorNo = @F AND m.IsActive = 1 AND (@B IS NULL OR m.BlockId IS NULL OR m.BlockId = @B))
       AND NOT EXISTS (SELECT 1 FROM dbo.UnitMaster u WHERE u.ProjectId = @P AND u.FloorNo = @F AND u.IsActive = 1 AND (@B IS NULL OR u.BlockId = @B))`);
}

/** The closest drawing of a room, with its file — what GET /room-master/:id/blueprint has always returned. */
async function topLayoutForRoom(pool, roomId) {
  const [top] = await layoutStackForRoom(pool, roomId);
  return top ? layoutDrawingFile(pool, top.id) : null;
}

module.exports = {
  LAYOUT_MIME_TYPES, LAYOUT_MAX_BYTES, LEVELS, RANK_SQL, COVERS_SQL, META_COLS, META_JOINS,
  scopeLabel, withLabel, layoutStackForRoom, layoutDrawingFile, topLayoutForRoom, projectOfRoom,
  asPicture, retireDeletedFloorDrawing,
};
