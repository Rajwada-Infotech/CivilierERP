// Layout Drawings (Civil Work DPR > Setup > Layout Drawings, migration 781).
//
// One drawing per project, block, floor (one block or every block), unit or room. Each room shows every drawing that
// covers it, the closest first (services/layoutDrawings.js); Work Allocation, Reporting and the phone app read them
// through GET /room/:roomId and GET /:id/file here, and GET /room-master/:id/blueprint still returns the closest one.

const express = require("express");
const router = express.Router();
const multer = require("multer");
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { requirePageRight, requireAnyPageAction, hasAnyPageAction } = require("../middleware/requirePageRight");
const { projectAllowed } = require("../services/projectScope");
const { floorName } = require("../services/projectFloors");
const { sortNatural, naturalCompare } = require("../utils/routeHelpers");
const {
  LAYOUT_MIME_TYPES, LAYOUT_MAX_BYTES, LEVELS, META_COLS, META_JOINS, withLabel,
  layoutStackForRoom, layoutDrawingFile, projectOfRoom,
} = require("../services/layoutDrawings");

const PAGE = "dpr-layout-drawings";
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: LAYOUT_MAX_BYTES } });
const actorOf = (req) => req.user?.email || req.user?.name || "system";
const posInt = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const intOrNull = (v) => (v === null || v === undefined || v === "" ? null : Number.isInteger(Number(v)) ? Number(v) : NaN);
const noAccess = (res) => res.status(403).json({ error: "You don't have access to this project." });

// GET /tree?projectId= — what the page needs to place and list drawings: the project's blocks, floors and units, and
// every drawing uploaded for it (no file data).
router.get("/tree", requirePageRight(PAGE, "view"), async (req, res) => {
  const projectId = posInt(req.query.projectId);
  if (!projectId) return res.json({ blocks: [], floors: [], units: [], drawings: [] });
  if (!projectAllowed(req.projectScope, projectId)) return noAccess(res);
  try {
    const pool = getPool();
    const rq = () => pool.request().input("P", sql.Int, projectId);
    const [blocks, floors, units, drawings] = await Promise.all([
      rq().query("SELECT Id AS id, BlockName AS name FROM dbo.BlockMaster WHERE ProjectId = @P AND IsActive = 1"),
      rq().query(`
        SELECT f.BlockId AS blockId, f.FloorNo AS floorNo, f.FloorLabel AS floorLabel
          FROM dbo.CrmProjectAutoSetupFloor f JOIN dbo.BlockMaster b ON b.Id = f.BlockId AND b.IsActive = 1
         WHERE f.ProjectId = @P AND f.IsActive = 1
        UNION
        SELECT m.BlockId, m.FloorNo, m.FloorLabel FROM dbo.DprFloorMaster m WHERE m.ProjectId = @P AND m.IsActive = 1
        UNION
        SELECT u.BlockId, u.FloorNo, NULL FROM dbo.UnitMaster u
         WHERE u.ProjectId = @P AND u.IsActive = 1 AND u.FloorNo IS NOT NULL AND u.BlockId IS NOT NULL`),
      rq().query(`SELECT Id AS id, UnitName AS name, BlockId AS blockId, FloorNo AS floorNo
                    FROM dbo.UnitMaster WHERE ProjectId = @P AND IsActive = 1`),
      rq().query(`SELECT ${META_COLS} FROM dbo.DprLayoutDrawing d ${META_JOINS} WHERE d.ProjectId = @P`),
    ]);
    sortNatural(blocks.recordset, "name");
    sortNatural(units.recordset, "name");
    // One floor per block and number (a labelled row wins over an unlabelled one); NULL block = every block.
    const byKey = new Map();
    for (const f of floors.recordset) {
      const key = `${f.blockId ?? "all"}:${f.floorNo}`;
      const had = byKey.get(key);
      if (!had || (!had.floorLabel && f.floorLabel)) byKey.set(key, f);
    }
    const floorList = [...byKey.values()]
      .map((f) => ({ ...f, name: floorName(f.floorNo, f.floorLabel) }))
      .sort((a, b) => a.floorNo - b.floorNo);
    const drawingList = drawings.recordset.map(withLabel)
      .sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || naturalCompare(a.scopeLabel, b.scopeLabel));
    res.json({ blocks: blocks.recordset, floors: floorList, units: units.recordset, drawings: drawingList });
  } catch (err) {
    console.error("[dpr-layout-drawings] GET /tree error:", err.message);
    res.status(500).json({ error: "Couldn't load the project's drawings" });
  }
});

// GET /rooms?unitId= — a unit's rooms, for placing a room drawing.
router.get("/rooms", requirePageRight(PAGE, "view"), async (req, res) => {
  const unitId = posInt(req.query.unitId);
  if (!unitId) return res.json([]);
  try {
    const pool = getPool();
    const u = (await pool.request().input("U", sql.Int, unitId).query("SELECT ProjectId FROM dbo.UnitMaster WHERE Id = @U")).recordset[0];
    if (!u) return res.json([]);
    if (!projectAllowed(req.projectScope, u.ProjectId)) return noAccess(res);
    const r = await pool.request().input("U", sql.Int, unitId).query(
      "SELECT Id AS id, RoomName AS name, Storey AS storey FROM dbo.RoomMaster WHERE UnitId = @U AND IsActive = 1");
    sortNatural(r.recordset, "name");
    res.json(r.recordset);
  } catch (err) {
    console.error("[dpr-layout-drawings] GET /rooms error:", err.message);
    res.status(500).json({ error: "Couldn't load the unit's rooms" });
  }
});

// GET /room/:roomId — the drawings a room shows, closest first (no file data). Read by Work Allocation, Reporting and
// the phone app, so it needs only a sign-in and access to the project, like the room blueprint it replaces.
router.get("/room/:roomId", async (req, res) => {
  const roomId = posInt(req.params.roomId);
  if (!roomId) return res.status(400).json({ error: "Invalid room" });
  try {
    const pool = getPool();
    const projectId = await projectOfRoom(pool, roomId);
    if (projectId == null) return res.json([]);
    if (!projectAllowed(req.projectScope, projectId)) return noAccess(res);
    res.json(await layoutStackForRoom(pool, roomId));
  } catch (err) {
    console.error("[dpr-layout-drawings] GET /room/:roomId error:", err.message);
    res.status(500).json({ error: "Couldn't load the room's drawings" });
  }
});

// GET /:id/file — one drawing as base64 JSON (reached through fetchWithAuth, like the room blueprints).
router.get("/:id/file", async (req, res) => {
  const id = posInt(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid drawing" });
  try {
    const row = await layoutDrawingFile(getPool(), id);
    if (!row) return res.status(404).json({ error: "This drawing has been removed" });
    if (!projectAllowed(req.projectScope, row.projectId)) return noAccess(res);
    res.json(row);
  } catch (err) {
    console.error("[dpr-layout-drawings] GET /:id/file error:", err.message);
    res.status(500).json({ error: "Couldn't load the drawing" });
  }
});

// Checks where a drawing is placed and fills in what follows from it (a unit's block, a room's unit).
// → { level, projectId, blockId, floorNo, unitId, roomId } or { error }.
async function resolveScope(pool, body) {
  const level = String(body.scopeLevel || "").toLowerCase();
  if (!LEVELS.includes(level)) return { error: "Choose where the drawing applies: project, block, floor, unit or room." };
  const projectId = posInt(body.projectId);
  if (!projectId) return { error: "Choose a project." };
  const p = (await pool.request().input("P", sql.Int, projectId).query(
    "SELECT id FROM dbo.enterprise WHERE id = @P AND business_type = 'P'")).recordset[0];
  if (!p) return { error: "Project not found." };
  const scope = { level, projectId, blockId: null, floorNo: null, unitId: null, roomId: null };
  const blockOf = async (blockId) => (await pool.request().input("B", sql.Int, blockId).input("P", sql.Int, projectId)
    .query("SELECT Id FROM dbo.BlockMaster WHERE Id = @B AND ProjectId = @P AND IsActive = 1")).recordset[0];

  if (level === "block" || level === "floor") {
    const blockId = intOrNull(body.blockId);
    if (Number.isNaN(blockId)) return { error: "Invalid block." };
    if (level === "block" && !blockId) return { error: "Choose a block." };
    if (blockId && !(await blockOf(blockId))) return { error: "That block isn't in this project." };
    scope.blockId = blockId || null;
  }
  if (level === "floor") {
    const floorNo = intOrNull(body.floorNo);
    if (floorNo == null || Number.isNaN(floorNo)) return { error: "Choose a floor." };
    scope.floorNo = floorNo;
  }
  if (level === "unit") {
    const unitId = posInt(body.unitId);
    if (!unitId) return { error: "Choose a unit." };
    const u = (await pool.request().input("U", sql.Int, unitId).query(
      "SELECT Id, ProjectId, BlockId FROM dbo.UnitMaster WHERE Id = @U AND IsActive = 1")).recordset[0];
    if (!u || u.ProjectId !== projectId) return { error: "That unit isn't in this project." };
    Object.assign(scope, { unitId, blockId: u.BlockId ?? null });
  }
  if (level === "room") {
    const roomId = posInt(body.roomId);
    if (!roomId) return { error: "Choose a room." };
    const r = (await pool.request().input("R", sql.Int, roomId).query(`
      SELECT r.Id, u.Id AS UnitId, u.ProjectId, u.BlockId FROM dbo.RoomMaster r JOIN dbo.UnitMaster u ON u.Id = r.UnitId
       WHERE r.Id = @R AND r.IsActive = 1`)).recordset[0];
    if (!r || r.ProjectId !== projectId) return { error: "That room isn't in this project." };
    Object.assign(scope, { roomId, unitId: r.UnitId, blockId: r.BlockId ?? null });
  }
  return scope;
}

const SAME_PLACE = `ProjectId = @P AND ScopeLevel = @L
  AND ((BlockId IS NULL AND @B IS NULL) OR BlockId = @B) AND ((FloorNo IS NULL AND @F IS NULL) OR FloorNo = @F)
  AND ((UnitId IS NULL AND @U IS NULL) OR UnitId = @U) AND ((RoomId IS NULL AND @R IS NULL) OR RoomId = @R)`;
const placeInputs = (rq, s) => rq.input("P", sql.Int, s.projectId).input("L", sql.VarChar(10), s.level)
  .input("B", sql.Int, s.blockId).input("F", sql.Int, s.floorNo).input("U", sql.Int, s.unitId).input("R", sql.Int, s.roomId);

// POST / — multipart: file + scopeLevel, projectId and blockId / floorNo / unitId / roomId as the level needs, and an
// optional title. Puts the drawing there, replacing the one already there (replacing needs the Edit right).
router.post("/", requireAnyPageAction(PAGE, ["create", "edit"]), (req, res, next) => {
  upload.single("file")(req, res, (err) => {
    if (err?.code === "LIMIT_FILE_SIZE") return res.status(400).json({ error: "The drawing must be 10 MB or smaller." });
    if (err) return res.status(400).json({ error: err.message });
    next();
  });
}, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose a file." });
  if (!LAYOUT_MIME_TYPES.has(req.file.mimetype)) return res.status(400).json({ error: "The drawing must be a PDF, JPG or PNG file." });
  try {
    const pool = getPool();
    const scope = await resolveScope(pool, req.body || {});
    if (scope.error) return res.status(400).json({ error: scope.error });
    if (!projectAllowed(req.projectScope, scope.projectId)) return noAccess(res);
    const title = String(req.body.title ?? "").trim().replace(/\s+/g, " ").slice(0, 150) || null;

    const existing = (await placeInputs(pool.request(), scope).query(
      `SELECT Id FROM dbo.DprLayoutDrawing WHERE ${SAME_PLACE}`)).recordset[0];
    const action = existing ? "edit" : "create";
    if (!(await hasAnyPageAction(req, PAGE, [action]))) {
      return res.status(403).json({ error: existing
        ? "A drawing is already there. Replacing it needs the Edit right on Layout Drawings."
        : "Adding a drawing needs the Create right on Layout Drawings." });
    }
    const rq = placeInputs(pool.request(), scope)
      .input("Title", sql.NVarChar(150), title)
      .input("FileName", sql.NVarChar(255), req.file.originalname.slice(0, 255))
      .input("MimeType", sql.NVarChar(100), req.file.mimetype)
      .input("FileData", sql.NVarChar(sql.MAX), req.file.buffer.toString("base64"))
      .input("Size", sql.Int, req.file.size)
      .input("By", sql.NVarChar(200), actorOf(req));
    let id;
    if (existing) {
      id = existing.Id;
      await rq.input("Id", sql.Int, id).query(`
        UPDATE dbo.DprLayoutDrawing SET Title = @Title, FileName = @FileName, MimeType = @MimeType, FileData = @FileData,
               FileSize = @Size, UploadedBy = @By, UploadedAt = SYSDATETIME() WHERE Id = @Id`);
    } else {
      id = (await rq.query(`
        INSERT INTO dbo.DprLayoutDrawing (ScopeLevel, ProjectId, BlockId, FloorNo, UnitId, RoomId, Title, FileName, MimeType, FileData, FileSize, UploadedBy)
        OUTPUT INSERTED.Id VALUES (@L, @P, @B, @F, @U, @R, @Title, @FileName, @MimeType, @FileData, @Size, @By)`)).recordset[0].Id;
    }
    const saved = (await pool.request().input("Id", sql.Int, id).query(
      `SELECT ${META_COLS} FROM dbo.DprLayoutDrawing d ${META_JOINS} WHERE d.Id = @Id`)).recordset[0];
    res.status(existing ? 200 : 201).json({ ...withLabel(saved), replaced: !!existing });
  } catch (err) {
    console.error("[dpr-layout-drawings] POST error:", err.message);
    res.status(500).json({ error: "Couldn't save the drawing" });
  }
});

// DELETE /:id — remove a drawing. The rooms it covered show the next drawing up; markup drawn on it is kept and
// opens on the room's drawing from then on.
router.delete("/:id", requirePageRight(PAGE, "delete"), async (req, res) => {
  const id = posInt(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid drawing" });
  try {
    const pool = getPool();
    const row = (await pool.request().input("Id", sql.Int, id).query("SELECT ProjectId FROM dbo.DprLayoutDrawing WHERE Id = @Id")).recordset[0];
    if (!row) return res.status(404).json({ error: "This drawing has already been removed" });
    if (!projectAllowed(req.projectScope, row.ProjectId)) return noAccess(res);
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      await tx.request().input("Id", sql.Int, id).query("UPDATE dbo.ActivityBlueprintAnnotation SET LayoutDrawingId = NULL WHERE LayoutDrawingId = @Id");
      await tx.request().input("Id", sql.Int, id).query("DELETE FROM dbo.DprLayoutDrawing WHERE Id = @Id");
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    res.json({ message: "Drawing removed" });
  } catch (err) {
    console.error("[dpr-layout-drawings] DELETE error:", err.message);
    res.status(500).json({ error: "Couldn't remove the drawing" });
  }
});

module.exports = router;
