const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
// A user limited to some projects can't read or change another project's floors.
const { setupScopeGuard, projectAllowed } = require("../services/projectScope");
setupScopeGuard(router, {});
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { floorName } = require("../services/projectFloors");
const { sortNatural, naturalCompare } = require("../utils/routeHelpers");
const multer = require("multer");
const { bumpCacheVersion } = require("../redis");
const { BLUEPRINT_MIME_TYPES, FLOOR_TABLES } = require("../services/floorBlueprint");

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// Floor Master (Civil Work DPR setup). Lists a project's floors: those from Auto Project Setup (read-only here —
// they're changed in the setup wizard) and those added for the project in dbo.DprFloorMaster (migration 663).
// The BOQ Floor dropdown offers both (services/projectFloors.js).

const actorOf = (req) => req.user?.email || req.user?.name || "system";
const cleanLabel = (v) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, 50);
const intOrNull = (v) => (v === null || v === undefined || v === "" ? null : Number.isInteger(Number(v)) ? Number(v) : NaN);

// GET /?projectId= — { blocks, floors }: the project's blocks, and every floor of it by block then floor number.
router.get("/", authMiddleware, requirePageRight("dpr-floor-master", "view"), async (req, res) => {
  const projectId = parseInt(req.query.projectId, 10) || null;
  if (!projectId) return res.json({ blocks: [], floors: [] });
  try {
    const pool = getPool();
    const r = await pool.request().input("P", sql.Int, projectId).query(`
      SELECT 'setup' AS source, f.Id AS id, f.BlockId AS blockId, b.BlockName AS blockName, f.FloorNo AS floorNo,
             f.FloorLabel AS floorLabel, f.UnitCount AS unitCount, CAST(NULL AS NVARCHAR(200)) AS createdBy,
             f.BlueprintFileName AS blueprintFileName, f.BlueprintUploadedAt AS blueprintUploadedAt,
             (SELECT COUNT(*) FROM dbo.UnitMaster u WHERE u.BlockId = f.BlockId AND u.FloorNo = f.FloorNo AND u.IsActive = 1) AS units
      FROM dbo.CrmProjectAutoSetupFloor f
      JOIN dbo.BlockMaster b ON b.Id = f.BlockId AND b.IsActive = 1
      WHERE f.ProjectId = @P AND f.IsActive = 1 AND f.FloorNo >= 0
      UNION ALL
      SELECT 'manual', m.Id, m.BlockId, b.BlockName, m.FloorNo, m.FloorLabel, NULL, m.CreatedBy,
             m.BlueprintFileName, m.BlueprintUploadedAt,
             (SELECT COUNT(*) FROM dbo.UnitMaster u WHERE u.ProjectId = m.ProjectId AND u.FloorNo = m.FloorNo
                AND (m.BlockId IS NULL OR u.BlockId = m.BlockId) AND u.IsActive = 1)
      FROM dbo.DprFloorMaster m
      LEFT JOIN dbo.BlockMaster b ON b.Id = m.BlockId
      WHERE m.ProjectId = @P AND m.IsActive = 1`);
    const rows = r.recordset
      .map((x) => ({ ...x, name: floorName(x.floorNo, x.floorLabel) }))
      .sort((a, b) => naturalCompare(a.blockName, b.blockName)
        || a.floorNo - b.floorNo || (a.source === "setup" ? -1 : 1));
    const blocks = (await pool.request().input("P", sql.Int, projectId).query(
      "SELECT Id AS id, BlockName AS name FROM dbo.BlockMaster WHERE ProjectId = @P AND IsActive = 1 ORDER BY BlockName")).recordset;
    sortNatural(blocks, "name");
    res.json({ blocks, floors: rows });
  } catch (err) {
    console.error("[dpr-floor-master] GET error:", err.message);
    res.status(500).json({ error: "Couldn't load floors" });
  }
});

// The same floor number already on this block (from setup or added here), or, for an all-blocks floor, on any
// block of the project. Returns a short description of the clash, or null.
async function clashOf(pool, { projectId, blockId, floorNo, excludeId }) {
  const r = await pool.request().input("P", sql.Int, projectId).input("B", sql.Int, blockId).input("F", sql.Int, floorNo)
    .input("X", sql.Int, excludeId || 0).query(`
      SELECT TOP 1 b.BlockName AS blockName, 'Auto Project Setup' AS src
      FROM dbo.CrmProjectAutoSetupFloor f JOIN dbo.BlockMaster b ON b.Id = f.BlockId
      WHERE f.ProjectId = @P AND f.IsActive = 1 AND f.FloorNo = @F AND (@B IS NULL OR f.BlockId = @B)
      UNION ALL
      SELECT TOP 1 b.BlockName, 'Floor Master'
      FROM dbo.DprFloorMaster m LEFT JOIN dbo.BlockMaster b ON b.Id = m.BlockId
      WHERE m.ProjectId = @P AND m.IsActive = 1 AND m.FloorNo = @F AND m.Id <> @X
        AND (@B IS NULL OR m.BlockId IS NULL OR m.BlockId = @B)`);
  const c = r.recordset[0];
  return c ? `${c.blockName ? `${c.blockName} already has` : "All blocks already have"} this floor (${c.src})` : null;
}

async function validate(pool, body) {
  const projectId = parseInt(body?.projectId, 10) || null;
  const blockId = intOrNull(body?.blockId);
  const floorNo = intOrNull(body?.floorNo);
  const floorLabel = cleanLabel(body?.floorLabel) || (floorNo === 0 ? "Ground" : floorNo != null ? String(floorNo) : "");
  if (!projectId) return { error: "Select the project" };
  if (Number.isNaN(blockId)) return { error: "Invalid block" };
  if (floorNo == null || Number.isNaN(floorNo) || floorNo < -10 || floorNo > 300) return { error: "Floor number must be a whole number from -10 to 300" };
  if (blockId != null) {
    const b = await pool.request().input("B", sql.Int, blockId).input("P", sql.Int, projectId)
      .query("SELECT 1 AS x FROM dbo.BlockMaster WHERE Id = @B AND ProjectId = @P AND IsActive = 1");
    if (!b.recordset.length) return { error: "That block isn't in this project" };
  }
  return { projectId, blockId, floorNo, floorLabel };
}

// Live BOQs on a floor added here: it can't be renumbered or removed while they point at it.
async function boqsOn(pool, row) {
  const r = await pool.request().input("P", sql.Int, row.ProjectId).input("B", sql.Int, row.BlockId).input("F", sql.NVarChar(20), String(row.FloorNo))
    .query(`SELECT COUNT(*) AS n FROM dbo.BOQ WHERE ProjectId = @P AND FloorNo = @F AND (@B IS NULL OR BlockId = @B)
              AND ISNULL(Status, '') NOT IN ('Rejected', 'Cancelled')`);
  return r.recordset[0].n;
}

// POST / — add a floor to the project { projectId, blockId (null = all blocks), floorNo, floorLabel }
router.post("/", authMiddleware, requirePageRight("dpr-floor-master", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const v = await validate(pool, req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const clash = await clashOf(pool, v);
    if (clash) return res.status(409).json({ error: clash });
    const ins = await pool.request().input("P", sql.Int, v.projectId).input("B", sql.Int, v.blockId).input("F", sql.Int, v.floorNo)
      .input("L", sql.NVarChar(50), v.floorLabel).input("by", sql.NVarChar(200), actorOf(req))
      .query("INSERT INTO dbo.DprFloorMaster (ProjectId, BlockId, FloorNo, FloorLabel, CreatedBy) OUTPUT INSERTED.Id AS id VALUES (@P, @B, @F, @L, @by)");
    res.status(201).json({ id: ins.recordset[0].id, message: "Floor added" });
  } catch (err) {
    console.error("[dpr-floor-master] POST error:", err.message);
    res.status(500).json({ error: "Couldn't add the floor" });
  }
});

// PUT /:id — rename; the number and block change only while no BOQ is on the floor.
router.put("/:id", authMiddleware, requirePageRight("dpr-floor-master", "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const row = (await pool.request().input("Id", sql.Int, id).query("SELECT * FROM dbo.DprFloorMaster WHERE Id = @Id AND IsActive = 1")).recordset[0];
    if (!row) return res.status(404).json({ error: "Floor not found" });
    if (!projectAllowed(req.projectScope, row.ProjectId)) return res.status(403).json({ error: "You don't have access to this project." });
    const v = await validate(pool, { ...req.body, projectId: row.ProjectId });
    if (v.error) return res.status(400).json({ error: v.error });
    const moved = v.floorNo !== row.FloorNo || (v.blockId ?? null) !== (row.BlockId ?? null);
    if (moved) {
      const n = await boqsOn(pool, row);
      if (n) return res.status(409).json({ error: `${n} BOQ${n === 1 ? " is" : "s are"} on this floor, so only its name can change` });
      const clash = await clashOf(pool, { ...v, excludeId: id });
      if (clash) return res.status(409).json({ error: clash });
    }
    await pool.request().input("Id", sql.Int, id).input("B", sql.Int, v.blockId).input("F", sql.Int, v.floorNo)
      .input("L", sql.NVarChar(50), v.floorLabel).input("by", sql.NVarChar(200), actorOf(req))
      .query("UPDATE dbo.DprFloorMaster SET BlockId = @B, FloorNo = @F, FloorLabel = @L, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE Id = @Id");
    res.json({ message: "Floor updated" });
  } catch (err) {
    console.error("[dpr-floor-master] PUT error:", err.message);
    res.status(500).json({ error: "Couldn't update the floor" });
  }
});

// DELETE /:id — remove a floor added here (refused while a BOQ is on it).
router.delete("/:id", authMiddleware, requirePageRight("dpr-floor-master", "delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const row = (await pool.request().input("Id", sql.Int, id).query("SELECT * FROM dbo.DprFloorMaster WHERE Id = @Id AND IsActive = 1")).recordset[0];
    if (!row) return res.status(404).json({ error: "Floor not found" });
    if (!projectAllowed(req.projectScope, row.ProjectId)) return res.status(403).json({ error: "You don't have access to this project." });
    const n = await boqsOn(pool, row);
    if (n) return res.status(409).json({ error: `${n} BOQ${n === 1 ? " is" : "s are"} on this floor, so it can't be removed` });
    await pool.request().input("Id", sql.Int, id).input("by", sql.NVarChar(200), actorOf(req))
      .query("UPDATE dbo.DprFloorMaster SET IsActive = 0, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE Id = @Id");
    res.json({ message: "Floor removed" });
  } catch (err) {
    console.error("[dpr-floor-master] DELETE error:", err.message);
    res.status(500).json({ error: "Couldn't remove the floor" });
  }
});

// ── Floor blueprint (migration 755) ─────────────────────────────────────────────────────────────────────────────────
// One drawing per floor, stored once on the floor row. Every unit on the floor shows it for any room without a
// blueprint of its own (room-master GET /:id/blueprint → services/floorBlueprint.js), which is what Work Allocation
// reads — so its preview and markup flow are unchanged. A room's own upload in Flat Master still wins.

// The floor row behind /:source/:id, checked against the person's projects. → { table, row } or sends the error.
async function floorRow(req, res) {
  const table = FLOOR_TABLES[req.params.source];
  const id = parseInt(req.params.id, 10);
  if (!table || !id) { res.status(400).json({ error: "Invalid floor" }); return null; }
  const row = (await getPool().request().input("Id", sql.Int, id)
    .query(`SELECT Id, ProjectId FROM ${table} WHERE Id = @Id AND IsActive = 1`)).recordset[0];
  if (!row) { res.status(404).json({ error: "Floor not found" }); return null; }
  if (!projectAllowed(req.projectScope, row.ProjectId)) { res.status(403).json({ error: "You don't have access to this project." }); return null; }
  return { table, id };
}

// POST /:source/:id/blueprint — upload or replace the floor's drawing (PDF, JPG or PNG, up to 10 MB).
router.post("/:source/:id/blueprint", authMiddleware, requirePageRight("dpr-floor-master", "edit"), upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });
  if (!BLUEPRINT_MIME_TYPES.has(req.file.mimetype)) return res.status(400).json({ error: "Blueprint must be a PDF, JPG, or PNG file" });
  try {
    const f = await floorRow(req, res);
    if (!f) return;
    await getPool().request().input("Id", sql.Int, f.id)
      .input("FileName", sql.NVarChar(255), req.file.originalname)
      .input("MimeType", sql.NVarChar(100), req.file.mimetype)
      .input("FileData", sql.NVarChar(sql.MAX), req.file.buffer.toString("base64"))
      .query(`UPDATE ${f.table} SET BlueprintFileName = @FileName, BlueprintMimeType = @MimeType, BlueprintFileData = @FileData,
                BlueprintUploadedAt = SYSDATETIME() WHERE Id = @Id`);
    await bumpCacheVersion("room-master"); // Flat Master's list shows which rooms take the floor's drawing
    res.json({ fileName: req.file.originalname });
  } catch (err) {
    console.error("[dpr-floor-master] POST blueprint error:", err.message);
    res.status(500).json({ error: "Couldn't upload the blueprint" });
  }
});

// GET /:source/:id/blueprint — the drawing as base64 JSON (reached through fetchWithAuth, like room blueprints).
router.get("/:source/:id/blueprint", authMiddleware, requirePageRight("dpr-floor-master", "view"), async (req, res) => {
  try {
    const f = await floorRow(req, res);
    if (!f) return;
    const row = (await getPool().request().input("Id", sql.Int, f.id)
      .query(`SELECT BlueprintFileName, BlueprintMimeType, BlueprintFileData FROM ${f.table} WHERE Id = @Id`)).recordset[0];
    if (!row?.BlueprintFileData) return res.status(404).json({ error: "No blueprint uploaded for this floor" });
    res.json({ fileName: row.BlueprintFileName, mimeType: row.BlueprintMimeType, dataBase64: row.BlueprintFileData });
  } catch (err) {
    console.error("[dpr-floor-master] GET blueprint error:", err.message);
    res.status(500).json({ error: "Couldn't load the blueprint" });
  }
});

// DELETE /:source/:id/blueprint — remove the floor's drawing (rooms' own blueprints and markup are untouched).
router.delete("/:source/:id/blueprint", authMiddleware, requirePageRight("dpr-floor-master", "edit"), async (req, res) => {
  try {
    const f = await floorRow(req, res);
    if (!f) return;
    await getPool().request().input("Id", sql.Int, f.id)
      .query(`UPDATE ${f.table} SET BlueprintFileName = NULL, BlueprintMimeType = NULL, BlueprintFileData = NULL,
                BlueprintUploadedAt = NULL WHERE Id = @Id`);
    await bumpCacheVersion("room-master");
    res.json({ message: "Blueprint removed" });
  } catch (err) {
    console.error("[dpr-floor-master] DELETE blueprint error:", err.message);
    res.status(500).json({ error: "Couldn't remove the blueprint" });
  }
});

module.exports = router;
