const allowRoles = require("../middleware/role");
const { pageRightByMethod } = require("../middleware/requirePageRight");
const express = require("express");
const multer = require("multer");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { projectPredicate, assertProjectAllowed } = require("../services/projectScope");
const { resolveLayoutType, getLayoutComposition, getEffectiveComposition, syncUnitRooms, syncRoomsForUnits, inferRoomCategoryId, bumpFlatMasterCaches, ROOM_NAME_MAX, ROOM_HAS_WORK, floorLabelOf } = require("../services/unitLayout");
const { sortNatural } = require("../utils/routeHelpers");
const { FLOOR_BLUEPRINT_FOR_UNIT, floorBlueprintForRoom } = require("../services/floorBlueprint");

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const BLUEPRINT_MIME_TYPES = new Set(["application/pdf", "image/jpeg", "image/jpg", "image/png"]);

bumpCacheVersion("room-master").catch(() => {});

// GET all rooms — supports optional ?unitId=X and ?activeOnly=1 filters
// so callers like locationMasterApi can fetch only the rooms they need
// instead of loading the entire table (which scales poorly for large projects).
router.get("/", cache("room-master", 300), async (req, res) => {
  const unitId    = parseInt(req.query.unitId, 10);
  const activeOnly = req.query.activeOnly === "1";
  try {
    const pool = getPool();
    const request = pool.request();
    let where = "WHERE 1=1";
    if (Number.isFinite(unitId) && unitId > 0) {
      request.input("UnitId", sql.Int, unitId);
      where += " AND r.UnitId = @UnitId";
    }
    if (activeOnly) {
      where += " AND r.IsActive = 1";
    }
    where += projectPredicate(req.projectScope, "r.ProjectId");
    const result = await request.query(`
      SELECT
        r.Id,
        r.ProjectId,
        ep.name   AS ProjectName,
        r.BlockId,
        b.BlockName,
        r.UnitId,
        u.UnitName,
        r.RoomName,
        r.RoomCategoryId,
        cat.Alias AS RoomCategoryAlias,
        r.Floor,
        r.Storey,
        r.IsActive,
        r.BlueprintFileName,
        r.BlueprintMimeType,
        -- The unit's floor drawing from Floor Master, shown for a room with no blueprint of its own.
        fbp.BlueprintFileName AS FloorBlueprintFileName,
        r.CreatedAt,
        r.UpdatedAt
      FROM dbo.RoomMaster r
      LEFT JOIN dbo.enterprise  ep ON ep.id = r.ProjectId AND ep.business_type = 'P'
      LEFT JOIN dbo.BlockMaster  b ON b.Id  = r.BlockId
      LEFT JOIN dbo.UnitMaster   u ON u.Id  = r.UnitId
      LEFT JOIN dbo.RoomCategoryMaster cat ON cat.Id = r.RoomCategoryId
      OUTER APPLY (${FLOOR_BLUEPRINT_FOR_UNIT("fb.BlueprintFileName")}) fbp
      ${where}
      -- A villa's rooms run floor by floor (G, 1, 2, …) before name order.
      ORDER BY ep.name, b.BlockName, u.UnitName,
        CASE WHEN r.Storey IS NULL THEN -2 WHEN r.Storey = 'B' THEN -1 WHEN r.Storey = 'G' THEN 0 ELSE ISNULL(TRY_CAST(r.Storey AS INT), 999) END,
        r.RoomName
    `);
    // Number order for blocks and units; within a unit the storey order above is kept (the sort is stable).
    res.json(sortNatural(result.recordset, "ProjectName", "BlockName", "UnitName"));
  } catch (err) {
    console.error("[room-master] GET error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET projects dropdown (enterprise where business_type = P)
router.get("/projects", cache("room-master-projects", 600, { dropOnAnyWrite: true }), async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT id AS Id, name AS Name
      FROM dbo.enterprise
      WHERE business_type = 'P'
        AND ISNULL(discontinue, 0) = 0${projectPredicate(req.projectScope, "id")}
      ORDER BY name
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error("[room-master] GET /projects error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET units dropdown — filtered by projectId query param.
// Each unit carries its BlockId + BlockName so the frontend can show which
// block the unit (and therefore the room) belongs to, without letting the
// user pick the block directly.
router.get("/units", cache("room-master-units", 300), async (req, res) => {
  const projectId = parseInt(req.query.projectId, 10);
  try {
    const pool = getPool();
    const request = pool.request();
    let query = `
      SELECT
        u.Id,
        u.UnitName AS Name,
        u.ProjectId,
        u.BlockId,
        b.BlockName,
        u.UnitType,
        u.FloorNo,
        -- Land (a plot kept as a unit row) never has rooms; a villa built on a
        -- plot has no tower floor — its rooms sit on the villa's own floors.
        CAST(CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmConstructedAssetKind k WHERE k.Code = u.UnitKind AND k.IsLand = 1) THEN 1 ELSE 0 END AS BIT) AS IsLand,
        CAST(CASE WHEN EXISTS (SELECT 1 FROM dbo.PlotMaster pl WHERE pl.ConvertedUnitId = u.Id AND pl.IsActive = 1) THEN 1 ELSE 0 END AS BIT) AS IsVilla
      FROM dbo.UnitMaster u
      LEFT JOIN dbo.BlockMaster b ON b.Id = u.BlockId
      WHERE u.IsActive = 1
    `;
    if (Number.isFinite(projectId) && projectId > 0) {
      request.input("ProjectId", sql.Int, projectId);
      query += ` AND u.ProjectId = @ProjectId`;
    }
    query += projectPredicate(req.projectScope, "u.ProjectId");
    query += ` ORDER BY u.UnitName`;
    const result = await request.query(query);
    res.json(sortNatural(result.recordset, "UnitName"));
  } catch (err) {
    console.error("[room-master] GET /units error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /structure?projectId= — the Block > Floor scaffold Flat Master's tree
// browses, reusing the same dbo.CrmProjectAutoSetupFloor rows the CRM Auto
// Project Setup wizard maintains (Blocks/Floors/Units all live upstream of
// this page — Flat Master only tags real rooms onto units that already
// exist). Deliberately NOT gated behind "crm-auto-project-setup" rights
// (requirePageRight elsewhere in this file's GETs isn't used at all) so
// anyone with Flat Master access can browse the tree without also needing
// CRM Auto Setup access.
router.get("/structure", cache("room-master-structure", 120), async (req, res) => {
  const projectId = parseInt(req.query.projectId, 10);
  if (!Number.isFinite(projectId) || projectId <= 0) return res.status(400).json({ error: "projectId is required" });
  if (!assertProjectAllowed(req, res, projectId)) return;
  try {
    const pool = getPool();
    const blocks = await pool.request().input("pid", sql.Int, projectId).query(`
      SELECT Id, BlockName FROM dbo.BlockMaster WHERE ProjectId = @pid AND IsActive = 1 ORDER BY BlockName
    `);
    sortNatural(blocks.recordset, "BlockName");
    const floors = await pool.request().input("pid", sql.Int, projectId).query(`
      SELECT
        f.Id, f.BlockId, f.FloorNo, f.FloorLabel,
        (SELECT COUNT(*) FROM dbo.UnitMaster u
         WHERE u.BlockId = f.BlockId AND u.IsActive = 1
           AND ((f.FloorNo = -1 AND u.FloorNo IS NULL AND NOT EXISTS (SELECT 1 FROM dbo.CrmConstructedAssetKind lk WHERE lk.Code = u.UnitKind AND lk.IsLand = 1)) OR (f.FloorNo <> -1 AND u.FloorNo = f.FloorNo))
        ) AS UnitCount
      FROM dbo.CrmProjectAutoSetupFloor f
      WHERE f.ProjectId = @pid AND f.IsActive = 1
      ORDER BY f.BlockId, f.FloorNo
    `);
    res.json({ blocks: blocks.recordset, floors: floors.recordset });
  } catch (err) {
    console.error("[room-master] GET /structure error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /floor-units/:floorId — the real Units generated on this floor (Unit
// Master's own data, same source the auto-setup wizard writes to), each
// annotated with how many of its template's rooms already have a real
// RoomMaster row vs. how many the template calls for — so the tree can show
// a "4/6 rooms" progress badge per unit without a per-unit round trip.
router.get("/floor-units/:floorId", async (req, res) => {
  const floorId = parseInt(req.params.floorId, 10);
  if (!Number.isFinite(floorId) || floorId <= 0) return res.status(400).json({ error: "Invalid floorId" });
  try {
    const pool = getPool();
    const floorRes = await pool.request().input("id", sql.Int, floorId)
      .query("SELECT BlockId, FloorNo FROM dbo.CrmProjectAutoSetupFloor WHERE Id = @id AND IsActive = 1");
    if (!floorRes.recordset.length) return res.status(404).json({ error: "Floor not found" });
    const { BlockId, FloorNo } = floorRes.recordset[0];

    const request = pool.request().input("bid", sql.Int, BlockId);
    const floorFilter = FloorNo === -1 ? `u.FloorNo IS NULL AND NOT EXISTS (SELECT 1 FROM dbo.CrmConstructedAssetKind lk WHERE lk.Code = u.UnitKind AND lk.IsLand = 1)` : "u.FloorNo = @fno";
    if (FloorNo !== -1) request.input("fno", sql.Int, FloorNo);

    const result = await request.query(`
      SELECT
        u.Id, u.ProjectId, u.BlockId, u.UnitName, u.FloorNo, u.UnitType, u.LayoutTypeId,
        (SELECT COUNT(*) FROM dbo.RoomMaster r WHERE r.UnitId = u.Id AND r.IsActive = 1) AS GeneratedRoomCount
      FROM dbo.UnitMaster u
      WHERE u.BlockId = @bid AND ${floorFilter} AND u.IsActive = 1
      ORDER BY u.UnitName
    `);
    sortNatural(result.recordset, "UnitName");
    // TemplateRoomCount = the unit's EFFECTIVE layout (override if one
    // applies, else global) — computed via the shared resolver so the badge
    // can never disagree with what the sync builds.
    const cache = new Map();
    const units = [];
    for (const u of result.recordset) {
      const layout = u.LayoutTypeId
        ? await resolveLayoutType(pool, { layoutTypeId: u.LayoutTypeId })
        : await resolveLayoutType(pool, { unitType: u.UnitType });
      const eff = await getEffectiveComposition(pool, u, layout, cache);
      units.push({
        Id: u.Id, UnitName: u.UnitName, FloorNo: u.FloorNo, UnitType: u.UnitType,
        GeneratedRoomCount: u.GeneratedRoomCount,
        TemplateRoomCount: eff.composition.reduce((n, c) => n + c.quantity, 0) || null,
      });
    }
    res.json({ units });
  } catch (err) {
    console.error("[room-master] GET /floor-units/:floorId error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /unit-rooms/:unitId — the unit's room template (from Unit Composition,
// keyed off its UnitType) alongside whatever real RoomMaster rows already
// exist for it, for the "rooms configured for this unit" preview card. Same
// template query POST /generate/:unitId itself runs, just without writing
// anything — lets the UI show what generating would create before the user
// commits to it.
router.get("/unit-rooms/:unitId", async (req, res) => {
  const unitId = parseInt(req.params.unitId, 10);
  if (!Number.isFinite(unitId) || unitId <= 0) return res.status(400).json({ error: "Invalid unitId" });
  try {
    const pool = getPool();
    const unitRes = await pool.request().input("UnitId", sql.Int, unitId).query(`
      SELECT Id, ProjectId, BlockId, UnitName, FloorNo, UnitType, LayoutTypeId FROM dbo.UnitMaster WHERE Id = @UnitId AND IsActive = 1
    `);
    if (!unitRes.recordset.length) return res.status(404).json({ error: "Unit not found" });
    const unit = unitRes.recordset[0];
    // FK first; UnitType text only for a unit not yet linked (pre-477).
    const layout = unit.LayoutTypeId
      ? await resolveLayoutType(pool, { layoutTypeId: unit.LayoutTypeId })
      : await resolveLayoutType(pool, { unitType: unit.UnitType });
    // The unit's EFFECTIVE layout — a Project/Block/Floor/Unit override if
    // one applies, else the layout type's global composition.
    const effective = await getEffectiveComposition(pool, unit, layout);
    const template = { recordset: effective.composition.map((c) => ({ quantity: c.quantity, alias: c.alias })) };

    const existing = await pool.request().input("UnitId", sql.Int, unitId).query(`
      SELECT Id, RoomName, Floor, IsActive, BlueprintFileName
      FROM dbo.RoomMaster WHERE UnitId = @UnitId ORDER BY RoomName
    `);
    sortNatural(existing.recordset, "RoomName");

    res.json({ unit, template: template.recordset, templateSource: effective.source, existing: existing.recordset });
  } catch (err) {
    console.error("[room-master] GET /unit-rooms/:unitId error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST — add room
router.post("/", pageRightByMethod("civilworkdpr-room-master"), async (req, res) => {
  const { ProjectId, UnitId, RoomName, RoomCategoryId, IsActive } = req.body;
  const createdBy = req.user?.userId || null;

  // ProjectId, UnitId and RoomName are NOT NULL columns with no fallback
  // default in the insert below. UnitId happens to be indirectly guarded by
  // the unit lookup just below (a missing/invalid id won't match any row),
  // but ProjectId and RoomName have no such protection and would otherwise
  // reach the INSERT and crash with an unhandled SQL "Cannot insert the
  // value NULL" 500. Same bug class found and fixed across
  // purchaseOrders.js, expenseBooking.js, workOrder.js, materialIssues.js,
  // chequeMasterSchemas.js, debitNote.js, and cardMasterSchemas.js during a
  // live-DB workflow test.
  if (!Number.isFinite(parseInt(ProjectId, 10))) {
    return res.status(400).json({ error: "ProjectId is required." });
  }
  if (!Number.isFinite(parseInt(UnitId, 10))) {
    return res.status(400).json({ error: "UnitId is required." });
  }
  if (!RoomName || !String(RoomName).trim()) {
    return res.status(400).json({ error: "RoomName is required." });
  }

  try {
    const pool = getPool();

    // Block and Floor are never chosen by the user — both derive from the
    // selected unit's own Auto Project Setup data (BlockId directly,
    // Floor from FloorNo using the same 'G'/numbered-string convention
    // CrmProjectAutoSetupFloor.FloorLabel uses), same reasoning /generate/:unitId
    // below already follows. A free-typed Floor field used to let a room's
    // Floor drift out of sync with the unit's real floor — this removes that
    // possibility entirely rather than trusting the client to keep them in sync.
    const unitRow = await pool
      .request()
      .input("UnitId", sql.Int, parseInt(UnitId))
      .query("SELECT BlockId, FloorNo FROM dbo.UnitMaster WHERE Id = @UnitId");
    if (!unitRow.recordset.length)
      return res.status(400).json({ error: "Selected unit not found" });
    const { BlockId, FloorNo } = unitRow.recordset[0];
    const Floor = FloorNo === 0 ? "G" : FloorNo != null ? String(FloorNo) : null;

    // Every room should carry its Room Category — it's what the unit's
    // layout sync counts (services/unitLayout.js) and what the DPR Activity
    // Chain Template keys off. The form doesn't send one, so a name picked
    // from the category suggestions ("Bedroom", "Bedroom 3") is mapped back
    // to its category; a genuinely custom name stays uncategorized.
    const categoryId = RoomCategoryId ? parseInt(RoomCategoryId, 10) : await inferRoomCategoryId(pool, RoomName);

    const insertRes = await pool
      .request()
      .input("ProjectId", sql.Int, parseInt(ProjectId))
      .input("BlockId",   sql.Int, BlockId)
      .input("UnitId",    sql.Int, parseInt(UnitId))
      .input("RoomName",  sql.NVarChar(ROOM_NAME_MAX), RoomName)
      .input("RoomCategoryId", sql.Int, categoryId)
      .input("Floor",     sql.NVarChar(50), Floor || null)
      .input("IsActive",  sql.Bit, IsActive !== false ? 1 : 0)
      .input("CreatedBy", sql.Int, createdBy)
      .input("CreatedAt", sql.DateTime2(3), new Date()).query(`
        INSERT INTO dbo.RoomMaster (ProjectId, BlockId, UnitId, RoomName, RoomCategoryId, Floor, IsActive, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@ProjectId, @BlockId, @UnitId, @RoomName, @RoomCategoryId, @Floor, @IsActive, @CreatedBy, @CreatedAt)
      `);
    await bumpCacheVersion("room-master");
    res.json({ id: insertRes.recordset[0].Id, message: "Room added successfully" });
  } catch (err) {
    console.error("[room-master] POST error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT — update room
router.put("/:id", pageRightByMethod("civilworkdpr-room-master"), async (req, res) => {
  const { id } = req.params;
  const { ProjectId, UnitId, RoomName, RoomCategoryId, IsActive } = req.body;
  const updatedBy = req.user?.userId || null;

  // Same NOT NULL columns as POST / — this UPDATE overwrites them
  // unconditionally, so omitting any of them here would null out the
  // existing value and crash the same way the create path did before the
  // fix above.
  if (!Number.isFinite(parseInt(ProjectId, 10))) {
    return res.status(400).json({ error: "ProjectId is required." });
  }
  if (!Number.isFinite(parseInt(UnitId, 10))) {
    return res.status(400).json({ error: "UnitId is required." });
  }
  if (!RoomName || !String(RoomName).trim()) {
    return res.status(400).json({ error: "RoomName is required." });
  }

  try {
    const pool = getPool();

    const unitRow = await pool
      .request()
      .input("UnitId", sql.Int, parseInt(UnitId))
      .query("SELECT BlockId, FloorNo FROM dbo.UnitMaster WHERE Id = @UnitId");
    if (!unitRow.recordset.length)
      return res.status(400).json({ error: "Selected unit not found" });
    const { BlockId, FloorNo } = unitRow.recordset[0];
    const Floor = FloorNo === 0 ? "G" : FloorNo != null ? String(FloorNo) : null;

    // The Flat Master form never sends RoomCategoryId — previously this
    // UPDATE wrote NULL over it on every edit (even just attaching a
    // blueprint), which turned a generated "Kitchen" into an uncategorized
    // room and made the next layout sync add a duplicate Kitchen. Now: an
    // explicit value wins; otherwise the new name's category if it maps to
    // one; otherwise the room keeps the category it already had (a renamed
    // kitchen is still the kitchen).
    const current = await pool.request().input("Id", sql.Int, parseInt(id))
      .query("SELECT RoomCategoryId FROM dbo.RoomMaster WHERE Id = @Id");
    if (!current.recordset.length) return res.status(404).json({ error: "Room not found" });
    const categoryId = RoomCategoryId !== undefined
      ? (RoomCategoryId ? parseInt(RoomCategoryId, 10) : null)
      : (await inferRoomCategoryId(pool, RoomName)) ?? current.recordset[0].RoomCategoryId;

    await pool
      .request()
      .input("Id",        sql.Int, parseInt(id))
      .input("ProjectId", sql.Int, parseInt(ProjectId))
      .input("BlockId",   sql.Int, BlockId)
      .input("UnitId",    sql.Int, parseInt(UnitId))
      .input("RoomName",  sql.NVarChar(ROOM_NAME_MAX), RoomName)
      .input("RoomCategoryId", sql.Int, categoryId)
      .input("Floor",     sql.NVarChar(50), Floor || null)
      .input("IsActive",  sql.Bit, IsActive !== false ? 1 : 0)
      .input("UpdatedBy", sql.Int, updatedBy)
      .input("UpdatedAt", sql.DateTime2(3), new Date()).query(`
        UPDATE dbo.RoomMaster SET
          ProjectId = @ProjectId,
          BlockId   = @BlockId,
          UnitId    = @UnitId,
          RoomName  = @RoomName,
          RoomCategoryId = @RoomCategoryId,
          Floor     = @Floor,
          IsActive  = @IsActive,
          UpdatedBy = @UpdatedBy,
          UpdatedAt = @UpdatedAt
        WHERE Id = @Id
      `);
    await bumpCacheVersion("room-master");
    res.json({ message: "Room updated successfully" });
  } catch (err) {
    console.error("[room-master] PUT error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE
router.delete("/:id", pageRightByMethod("civilworkdpr-room-master"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const existing = await pool
      .request()
      .input("Id", sql.Int, id)
      .query("SELECT RoomName FROM dbo.RoomMaster WHERE Id = @Id");
    if (!existing.recordset.length)
      return res.status(404).json({ error: "Room not found" });
    const { RoomName } = existing.recordset[0];
    await pool
      .request()
      .input("Id", sql.Int, id)
      .query("DELETE FROM dbo.RoomMaster WHERE Id = @Id");
    await bumpCacheVersion("room-master");
    res.json({ message: `Room "${RoomName}" deleted successfully` });
  } catch (err) {
    console.error("[room-master] DELETE error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST — upload (or replace) a room's blueprint. PDF, JPG, or PNG only.
router.post("/:id/blueprint", pageRightByMethod("civilworkdpr-room-master"), upload.single("file"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });
  if (!BLUEPRINT_MIME_TYPES.has(req.file.mimetype)) {
    return res.status(400).json({ error: "Blueprint must be a PDF, JPG, or PNG file" });
  }
  try {
    const pool = getPool();
    const existing = await pool
      .request()
      .input("Id", sql.Int, id)
      .query("SELECT Id FROM dbo.RoomMaster WHERE Id = @Id");
    if (!existing.recordset.length)
      return res.status(404).json({ error: "Room not found" });

    await pool
      .request()
      .input("Id", sql.Int, id)
      .input("FileName", sql.NVarChar(255), req.file.originalname)
      .input("MimeType", sql.NVarChar(100), req.file.mimetype)
      .input("FileData", sql.NVarChar(sql.MAX), req.file.buffer.toString("base64"))
      .input("UploadedAt", sql.DateTime2(3), new Date()).query(`
        UPDATE dbo.RoomMaster SET
          BlueprintFileName = @FileName,
          BlueprintMimeType = @MimeType,
          BlueprintFileData = @FileData,
          BlueprintUploadedAt = @UploadedAt
        WHERE Id = @Id
      `);
    await bumpCacheVersion("room-master");
    res.json({ fileName: req.file.originalname });
  } catch (err) {
    console.error("[room-master] POST /:id/blueprint error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET — a room's blueprint as base64 JSON (not a raw stream). This is
// always reached through fetchWithAuth on the frontend, never a plain
// <a href> — the app's auth is a Bearer token attached only by
// fetchWithAuth's own header, so a bare link/navigation to this endpoint
// 401s with "No token provided". The frontend decodes the base64 into a
// Blob and opens/downloads that instead.
router.get("/:id/blueprint", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const result = await pool
      .request()
      .input("Id", sql.Int, id)
      .query("SELECT BlueprintFileName, BlueprintMimeType, BlueprintFileData FROM dbo.RoomMaster WHERE Id = @Id");
    const row = result.recordset[0];
    if (!row) return res.status(404).json({ error: "Room not found" });
    if (row.BlueprintFileData) {
      return res.json({
        fileName: row.BlueprintFileName,
        mimeType: row.BlueprintMimeType,
        dataBase64: row.BlueprintFileData,
        source: "room",
      });
    }
    // No drawing of its own: the floor its unit is on (uploaded in Floor Master), if there is one. Work Allocation's
    // preview and markup read the room's blueprint here, so they pick this up unchanged.
    const floor = await floorBlueprintForRoom(pool, id);
    if (!floor) return res.status(404).json({ error: "No blueprint uploaded for this room" });
    res.json({ ...floor, source: "floor" });
  } catch (err) {
    console.error("[room-master] GET /:id/blueprint error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /generate/:unitId — bulk-creates real dbo.RoomMaster rows from the
// unit's own BHK layout: UnitMaster.UnitType (set during the auto project
// setup flow's Unit Type template, e.g. "2 BHK") resolves to the matching
// RoomLayoutType/UnitRoomConfig template (see unitBhkConfig.js's own
// GET /room-instances/:unitId, which drives Work Reporting's synthetic Room
// dropdown) and each active RoomCategory x Quantity becomes a real
// "{Alias} {index}" row here. Room Master needs real rows — unlike Work
// Reporting's on-the-fly instances — because blueprints and Dependency
// Master scope attach to a specific RoomMaster.Id.
// Idempotent/additive, same convention as generate-units/generate-parking-
// slots: an existing active RoomName for this unit is left untouched, so
// re-running after growing the unit's template only fills in the gap.
router.post("/generate/:unitId", pageRightByMethod("civilworkdpr-room-master"), async (req, res) => {
  const unitId = parseInt(req.params.unitId, 10);
  if (!Number.isFinite(unitId) || unitId <= 0) return res.status(400).json({ error: "Invalid unitId" });
  const createdBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const unitRes = await pool.request().input("UnitId", sql.Int, unitId).query(`
      SELECT Id, UnitType, LayoutTypeId FROM dbo.UnitMaster WHERE Id = @UnitId AND IsActive = 1
    `);
    if (!unitRes.recordset.length) return res.status(404).json({ error: "Unit not found" });
    const unit = unitRes.recordset[0];
    if (!unit.LayoutTypeId && !String(unit.UnitType || "").trim()) {
      return res.status(400).json({
        error: "This unit has no Unit Type set — set one in Unit Master (or the auto project setup's Unit Type template) first.",
      });
    }

    // Shared with CRM generate-units / Unit Master (services/unitLayout.js):
    // matches by room category count, reactivates a soft-deleted room before
    // inserting a new one, and safely removes empty surplus rooms.
    const tx = pool.transaction();
    await tx.begin();
    let r;
    try {
      r = await syncUnitRooms(tx, unitId, { removeUnused: true, createdBy });
      await tx.commit();
    } catch (e) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw e;
    }
    if (r.skipped === "villa") {
      return res.status(400).json({ error: "This is a villa built on a plot — its rooms follow its villa type's floor plan. Use Plot Master (Change type / Add missing rooms)." });
    }
    if (r.skipped === "no-layout") {
      return res.status(400).json({ error: `"${unit.UnitType}" isn't a registered layout type — add it in Unit Composition first.` });
    }
    if (r.skipped === "no-composition") {
      return res.status(400).json({
        error: `No unit composition template set up for "${r.layout?.label ?? unit.UnitType}" yet — set one in Unit Composition first.`,
      });
    }

    const created = r.created + r.reactivated;
    if (created > 0 || r.renamed > 0 || r.deactivated > 0) await bumpFlatMasterCaches();
    
    let msg = "Every room from this layout already exists";
    if (created > 0 && r.deactivated > 0) msg = `${created} room(s) generated and ${r.deactivated} unused room(s) removed`;
    else if (created > 0) msg = `${created} room(s) generated from ${r.layout.label} layout`;
    else if (r.deactivated > 0) msg = `${r.deactivated} unused room(s) removed`;

    res.json({
      message: msg,
      createdCount: created,
      renamedCount: r.renamed,
      removedCount: r.deactivated,
      total: r.layout.roomCount,
    });
  } catch (err) {
    console.error("[room-master] POST /generate/:unitId error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /generate-bulk — { ProjectId, BlockId? }: builds the rooms of every
// active unit in the project (or one block of it) from each unit's own
// layout. Removes unused empty rooms automatically.
// For backfilling units that existed before rooms were generated automatically
// (new units get theirs at creation). Idempotent — re-running only fills gaps.
// Units with no layout type / no composition are skipped and counted.
router.post("/generate-bulk", pageRightByMethod("civilworkdpr-room-master"), async (req, res) => {
  const projectId = parseInt(req.body?.ProjectId, 10);
  const blockId = req.body?.BlockId != null && req.body.BlockId !== "" ? parseInt(req.body.BlockId, 10) : null;
  if (!Number.isFinite(projectId) || projectId <= 0) return res.status(400).json({ error: "ProjectId is required" });
  if (blockId !== null && (!Number.isFinite(blockId) || blockId <= 0)) return res.status(400).json({ error: "Invalid BlockId" });
  try {
    const pool = getPool();
    const request = pool.request().input("pid", sql.Int, projectId);
    let where = "u.ProjectId = @pid AND u.IsActive = 1";
    if (blockId !== null) {
      request.input("bid", sql.Int, blockId);
      where += " AND u.BlockId = @bid";
    }
    // Commercial units (shops, offices…) have no rooms by design — leave them out.
    const commercialCol = (await pool.request().query("SELECT COL_LENGTH('dbo.CrmConstructedAssetKind', 'IsCommercial') AS c")).recordset[0].c != null;
    if (commercialCol) where += " AND NOT EXISTS (SELECT 1 FROM dbo.CrmConstructedAssetKind k WHERE k.Code = u.UnitKind AND k.IsCommercial = 1)";
    const units = await request.query(`SELECT u.Id FROM dbo.UnitMaster u WHERE ${where} ORDER BY u.BlockId, u.FloorNo, u.UnitName`);
    const totals = await syncRoomsForUnits(pool, units.recordset.map((u) => u.Id), { removeUnused: true, createdBy: req.user?.userId || null });
    if (totals.created || totals.reactivated || totals.renamed || totals.deactivated) await bumpFlatMasterCaches();
    if (totals.failed.length) console.error("[room-master] POST /generate-bulk failures:", totals.failed);
    const added = totals.created + totals.reactivated;
    const removed = totals.deactivated;
    
    let baseMsg = `${added} room(s) generated across ${totals.unitsChanged} unit(s)`;
    if (added > 0 && removed > 0) baseMsg = `${added} room(s) generated and ${removed} removed across ${totals.unitsChanged} unit(s)`;
    else if (removed > 0) baseMsg = `${removed} room(s) removed across ${totals.unitsChanged} unit(s)`;
    
    res.json({
      message: baseMsg
        + (totals.skippedNoLayout ? ` — ${totals.skippedNoLayout} unit(s) skipped (no Unit Type / no layout defined)` : "")
        + (totals.skippedVillas ? ` — ${totals.skippedVillas} villa(s) left as they are (their rooms follow their villa type; see Plot Master)` : "")
        + (totals.failed.length ? ` — ${totals.failed.length} unit(s) failed` : ""),
      unitsChecked: totals.units,
      unitsUpdated: totals.unitsChanged,
      roomsAdded: added,
      roomsRemoved: removed,
      skippedNoLayout: totals.skippedNoLayout,
      failed: totals.failed,
    });
  } catch (err) {
    console.error("[room-master] POST /generate-bulk error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /delete-bulk — Delete rooms hierarchically by level (Project/Block/Floor/Unit).
// Rooms that have work entries or blueprints attached are automatically skipped (retained)
// rather than blocking the entire operation — the response tells the caller exactly how many
// were deleted vs skipped.
router.post("/delete-bulk", allowRoles.superAdminOnly, async (req, res) => {
  const { level, position } = req.body;
  if (!level || !position) return res.status(400).json({ error: "level and position are required" });

  // Parse all IDs as integers — guards against string values sent by the client
  // (Number.isFinite("5") === false, so we must coerce first, same as every other route).
  const projectId = parseInt(position.projectId, 10);
  const blockId   = position.blockId  != null && position.blockId  !== "" ? parseInt(position.blockId,  10) : null;
  const floorNo   = position.floorNo  != null ? Number(position.floorNo) : null;
  const unitId    = position.unitId   != null && position.unitId   !== "" ? parseInt(position.unitId,   10) : null;

  if (!Number.isFinite(projectId) || projectId <= 0)
    return res.status(400).json({ error: "projectId is required" });

  try {
    const pool = getPool();
    let rWhere = "r.ProjectId = @ProjectId";
    const request = pool.request().input("ProjectId", sql.Int, projectId);

    if (level === "BLOCK" || level === "FLOOR" || level === "UNIT") {
      if (!Number.isFinite(blockId)) return res.status(400).json({ error: "blockId is required for this level" });
      request.input("BlockId", sql.Int, blockId);
      rWhere += " AND r.BlockId = @BlockId";
    }

    if (level === "FLOOR" || level === "UNIT") {
      // floorNo === null or floorNo === -1: both mean "no floor" — CrmProjectAutoSetupFloor
      // uses FloorNo = -1 as a sentinel for units with FloorNo IS NULL in UnitMaster,
      // which are stored with Floor = NULL in RoomMaster.
      if (floorNo === null || floorNo === -1 || !Number.isFinite(floorNo)) {
        rWhere += " AND r.Floor IS NULL";
      } else {
        request.input("Floor", sql.NVarChar(50), floorLabelOf(floorNo));
        rWhere += " AND r.Floor = @Floor";
      }
    }

    if (level === "UNIT") {
      if (!Number.isFinite(unitId)) return res.status(400).json({ error: "unitId is required for this level" });
      request.input("UnitId", sql.Int, unitId);
      rWhere += " AND r.UnitId = @UnitId";
    }

    // Step 1 — Count total rooms in scope (separate query).
    // CRITICAL: mssql/tedious does NOT reliably support DECLARE variables that span across
    // a DELETE and a subsequent SELECT in a single .query() call. Splitting into two
    // separate round-trips gives deterministic, correct results every time.
    // Active rooms are counted separately: the Room Master tree (and so the
    // confirm dialog's "Delete N rooms?") only ever shows active rooms, so the
    // reported deleted/skipped numbers must be about those N. Inactive rooms
    // (soft-removed by layout sync) are cleaned up too but reported apart.
    const countRes = await request.query(
      `SELECT COUNT(*) AS TotalAll, SUM(CASE WHEN r.IsActive = 1 THEN 1 ELSE 0 END) AS TotalActive
       FROM dbo.RoomMaster r WHERE ${rWhere}`
    );
    const totalAll = countRes.recordset[0]?.TotalAll ?? 0;
    const totalActive = countRes.recordset[0]?.TotalActive ?? 0;

    if (totalAll === 0) {
      return res.json({ message: "No rooms found to delete in this scope.", count: 0, skipped: 0, inactiveRemoved: 0 });
    }

    // Step 2 — Delete only safe rooms (no work/blueprints) and capture exactly which
    // rows were removed via OUTPUT DELETED (far more reliable than @@ROWCOUNT after SELECT).
    // ROOM_HAS_WORK is the shared macro exported from services/unitLayout.js — it automatically
    // stays in sync as new room-level data relations are added in the future.
    const deleteRes = await request.query(`
      DELETE r
      OUTPUT DELETED.Id, DELETED.IsActive
      FROM dbo.RoomMaster r
      WHERE ${rWhere} AND (${ROOM_HAS_WORK}) = 0
    `);

    if (deleteRes.recordset.length > 0) await bumpFlatMasterCaches();

    const deleted = deleteRes.recordset.filter((row) => row.IsActive).length;
    const inactiveRemoved = deleteRes.recordset.length - deleted;
    const skipped = totalActive - deleted;

    let msg;
    if (deleted === 0 && totalActive > 0) {
      msg = "No empty rooms to delete — all rooms in this scope have work entries or blueprints attached.";
    } else {
      msg = `Deleted ${deleted} room(s) successfully`;
      if (skipped > 0) {
        msg += ` — ${skipped} room(s) were retained because they have work entries or blueprints attached.`;
      }
    }

    res.json({ message: msg, count: deleted, skipped, inactiveRemoved });
  } catch (err) {
    console.error("[room-master] POST /delete-bulk error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
