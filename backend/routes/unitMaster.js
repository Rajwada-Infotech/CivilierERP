const express = require("express");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { logAudit } = require("../utils/auditLog");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
// A unit (by id) and any project / block given must be inside the user's projects.
require("../services/projectScope").setupScopeGuard(router, { idPaths: [["/kinds", null], ["/", "unit"]] });
const { getPool, sql } = require("../db");
const { getUnitLockReason, getUnitHardDeleteBlockers } = require("../services/crmHierarchyLocks");
const { getApplicablePaymentPlans } = require("../services/crmEntityCreation");
const { resolveUnitTypeInput, LayoutValidationError, syncUnitRooms, removeUnitRoomsForDelete, removeOverridesFor, moveUnitOverrides, bumpFlatMasterCaches } = require("../services/unitLayout");
const { projectPredicate } = require("../services/projectScope");
const { sortNatural } = require("../utils/routeHelpers");

async function bumpUnitHierarchyCaches() {
  await Promise.all([
    ...["unit-master", "block-master", "parking-master", "parking-slot-master", "project-master", "plot-master"].map(
      (k) => bumpCacheVersion(k),
    ),
    bumpFlatMasterCaches(),
  ]).catch(() => {});
}

// Compact, client-facing view of a syncUnitRooms() result.
function summarizeRoomSync(r) {
  if (!r) return null;
  return {
    layout: r.layout?.label ?? null,
    added: r.created + r.reactivated,
    renamed: r.renamed,
    deactivated: r.deactivated,
    keptWithWork: r.keptWithWork,
  };
}

bumpCacheVersion("unit-master").catch(() => {});

// Shared lock check — moved to services/crmHierarchyLocks.js (also reused
// by blockMaster.js's roll-up and the Auto Project Setup page). Mirrors the
// exact Booked/OnHold definitions unitMatrix.js uses, so "locked" here
// always matches what the matrix displays, PLUS a live (non-Cancelled/
// Rejected) Application whose PreferredUnitId points at this unit —
// "applied", not just booked/held.

// A unit can be tagged with multiple Payment Plans (dbo.CrmUnitPaymentPlan,
// many-to-many) — plans themselves are created independently in Payment Plan
// Master; this just decides which of them apply to this specific unit, for
// the Application wizard's Payment Plan dropdown to offer. Existing tags are
// deactivated and the new set (re-)activated in one pass — same
// deactivate-then-upsert pattern the old CrmPaymentPlanProject scope table
// used, so a removed tag doesn't leave a dangling active row behind.
async function syncUnitPaymentPlanTags(pool, unitId, planIds) {
  await pool.request().input("uid", sql.Int, unitId)
    .query("UPDATE dbo.CrmUnitPaymentPlan SET IsActive = 0 WHERE UnitId = @uid");
  for (const planId of planIds) {
    if (!Number.isFinite(planId)) continue;
    await pool.request()
      .input("uid", sql.Int, unitId)
      .input("pid", sql.Int, planId)
      .query(`
        MERGE dbo.CrmUnitPaymentPlan AS tgt
        USING (SELECT @uid AS UnitId, @pid AS PlanId) AS src
        ON tgt.UnitId = src.UnitId AND tgt.PlanId = src.PlanId
        WHEN MATCHED THEN UPDATE SET IsActive = 1
        WHEN NOT MATCHED THEN INSERT (UnitId, PlanId, IsActive, CreatedAt) VALUES (src.UnitId, src.PlanId, 1, SYSDATETIME());
      `);
  }
}

// GET all units — ?isActive=1 filters out soft-deleted units (used by unit
// pickers like CrmBooking's; the Unit Master admin grid itself omits this
// param so it can still see/reactivate deactivated units).
router.get("/", cache("unit-master", 300), async (req, res) => {
  try {
    const pool = getPool();
    const req0 = pool.request();
    // Only the user's projects (the cache key carries the scope). Every project's units used to come back to everyone.
    const conds = [];
    if (req.query.isActive != null) conds.push("u.IsActive = 1");
    if (req.projectScope) conds.push(require("../services/projectScope").projectPredicate(req.projectScope, "u.ProjectId", "").trim());
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const result = await req0.query(`
      SELECT
        u.Id,
        u.ProjectId,
        ep.name   AS ProjectName,
        u.BlockId,
        b.BlockName,
        COALESCE(bt.Name, pt.Name) AS BlockTypeName,
        u.UnitName,
        u.FloorNo,
        u.UnitType,
        u.UnitKind,
        k.Name AS UnitKindName,
        ISNULL(k.IsCommercial, 0) AS IsCommercial,
        u.LayoutTypeId,
        u.AreaSqFt,
        u.CarpetAreaSqFt,
        u.BuiltUpAreaSqFt,
        u.SuperBuiltUpAreaSqFt,
        u.OpenTerraceAreaSqFt,
        u.RatePerSqFt,
        -- BlockUnitTypeSpec: block-level area defaults. Joined so Unit Master
        -- can show inherited values vs. per-unit overrides without re-querying.
        spec.CarpetAreaSqFt       AS SpecCarpetAreaSqFt,
        spec.BuiltUpAreaSqFt      AS SpecBuiltUpAreaSqFt,
        spec.SuperBuiltUpAreaSqFt AS SpecSuperBuiltUpAreaSqFt,
        spec.OpenTerraceAreaSqFt  AS SpecOpenTerraceAreaSqFt,
        spec.BaseRatePerSqFt      AS SpecBaseRatePerSqFt,
        u.IsActive,
        u.CreatedAt,
        u.UpdatedAt,
        tags.PlanIds AS PaymentPlanIds,
        tags.PlanNames AS PaymentPlanNames,
        COALESCE(blkPlans.PlanNames, projPlans.PlanNames) AS InheritedPlanNames,
        CASE WHEN blkPlans.PlanNames IS NOT NULL THEN 'block'
             WHEN projPlans.PlanNames IS NOT NULL THEN 'project'
             ELSE 'global' END AS InheritedPlanSource,
        bk.BookingNo AS LockBookingNo,
        bk.Status AS BookingStatus,
        h.Id AS LockHoldId,
        app.ApplicationNo AS LockApplicationNo,
        ISNULL(rmStats.RoomCount, 0) AS RoomCount,
        -- Land (a plot kept as a unit row) and a villa built on a plot — the
        -- DPR pickers hide land and list villas under their own "Villas" floor.
        CAST(CASE WHEN ISNULL(k.IsLand, 0) = 1 THEN 1 ELSE 0 END AS BIT) AS IsLand,
        CAST(CASE WHEN EXISTS (SELECT 1 FROM dbo.PlotMaster pl WHERE pl.ConvertedUnitId = u.Id AND pl.IsActive = 1) THEN 1 ELSE 0 END AS BIT) AS IsVilla,
        (SELECT TOP 1 vt.Code FROM dbo.VillaTypeMaster vt WHERE vt.Id = u.VillaTypeId) AS VillaTypeCode
      FROM dbo.UnitMaster u
      LEFT JOIN dbo.enterprise  ep ON ep.id = u.ProjectId AND ep.business_type = 'P'
      LEFT JOIN dbo.BlockMaster  b ON b.Id  = u.BlockId
      LEFT JOIN dbo.ProjectTypeMaster bt ON bt.Id = b.ProjectTypeId
      LEFT JOIN dbo.ProjectTypeMaster pt ON pt.Id = ep.project_type_id
      LEFT JOIN dbo.CrmConstructedAssetKind k ON k.Code = u.UnitKind
      OUTER APPLY (
        SELECT STRING_AGG(CAST(upp.PlanId AS VARCHAR(20)), ',') AS PlanIds,
               STRING_AGG(pp.PlanName, ', ') AS PlanNames
        FROM dbo.CrmUnitPaymentPlan upp
        JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = upp.PlanId
        WHERE upp.UnitId = u.Id AND upp.IsActive = 1
      ) tags
      OUTER APPLY (
        SELECT STRING_AGG(pp.PlanName, ', ') AS PlanNames
        FROM dbo.CrmBlockPaymentPlan bpp
        JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = bpp.PlanId AND pp.IsActive = 1
        WHERE bpp.BlockId = u.BlockId AND bpp.IsActive = 1
      ) blkPlans
      OUTER APPLY (
        SELECT STRING_AGG(pp.PlanName, ', ') AS PlanNames
        FROM dbo.CrmPaymentPlanProject ppp
        JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = ppp.PlanId AND pp.IsActive = 1
        WHERE ppp.ProjectId = u.ProjectId AND ppp.IsActive = 1
      ) projPlans
      OUTER APPLY (
        SELECT TOP 1 bk.BookingNo, bk.Status
        FROM dbo.CrmBooking bk
        WHERE bk.UnitId = u.Id AND bk.IsActive = 1 AND bk.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
          AND (bk.Status = 'Approved' OR bk.ConfirmDeadline IS NULL OR bk.ConfirmDeadline >= SYSDATETIME())
        ORDER BY bk.Id DESC
      ) bk
      OUTER APPLY (
        SELECT TOP 1 h.Id
        FROM dbo.CrmInventoryHold h
        WHERE h.EntityType = 'Unit' AND h.EntityId = u.Id AND h.Status = 'Active' AND h.HoldUntil >= SYSDATETIME()
        ORDER BY h.Id DESC
      ) h
      OUTER APPLY (
        SELECT TOP 1 a.ApplicationNo
        FROM dbo.CrmApplication a
        WHERE a.PreferredUnitId = u.Id AND a.IsActive = 1 AND a.Status NOT IN ('Cancelled', 'Rejected', 'Expired', 'Converted')
        ORDER BY a.Id DESC
      ) app
      OUTER APPLY (
        SELECT COUNT(*) AS RoomCount
        FROM dbo.RoomMaster rm
        WHERE rm.UnitId = u.Id AND rm.IsActive = 1
      ) rmStats
      LEFT JOIN dbo.BlockUnitTypeSpec spec
        ON spec.BlockId = u.BlockId AND spec.UnitType = u.UnitType
      ${where}
      ORDER BY ep.name, b.BlockName, u.UnitName
    `);
    res.json(sortNatural(result.recordset, "ProjectName", "BlockName", "UnitName"));
  } catch (err) {
    console.error("[unit-master] GET error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET projects dropdown (enterprise where business_type = P)
router.get("/projects", cache("unit-master-projects", 600, { dropOnAnyWrite: true }), async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT id AS Id, name AS Name, company_id AS CompanyId
      FROM dbo.enterprise
      WHERE business_type = 'P'
        AND ISNULL(discontinue, 0) = 0${require("../services/projectScope").projectPredicate(req.projectScope, "id")}
      ORDER BY name
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error("[unit-master] GET /projects error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET blocks dropdown — filtered by projectId query param
router.get("/blocks", async (req, res) => {
  const projectId = parseInt(req.query.projectId, 10);
  try {
    const pool = getPool();
    const request = pool.request();
    let query = `
      SELECT Id, BlockName AS Name, ProjectId
      FROM dbo.BlockMaster
      WHERE IsActive = 1${require("../services/projectScope").projectPredicate(req.projectScope, "ProjectId")}
    `;
    if (Number.isFinite(projectId) && projectId > 0) {
      request.input("ProjectId", sql.Int, projectId);
      query += ` AND ProjectId = @ProjectId`;
    }
    query += ` ORDER BY BlockName`;
    const result = await request.query(query);
    res.json(sortNatural(result.recordset, "BlockName"));
  } catch (err) {
    console.error("[unit-master] GET /blocks error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /applicable-payment-plans?blockId=&projectId= — the bottom tier of
// the cascade (see crmEntityCreation.js's getApplicablePaymentPlans): the
// Block's own tagged plans if any, else the Project's, else every active
// plan. This is what Unit Master's own Payment Plan chip-picker now offers,
// instead of always listing every active plan regardless of hierarchy.
router.get("/applicable-payment-plans", async (req, res) => {
  try {
    const blockId = parseInt(req.query.blockId, 10);
    const projectId = parseInt(req.query.projectId, 10);
    const pool = getPool();
    const plans = await getApplicablePaymentPlans(pool, {
      blockId: Number.isFinite(blockId) ? blockId : null,
      projectId: Number.isFinite(projectId) ? projectId : null,
    });
    res.json(plans);
  } catch (err) {
    console.error("[unit-master] GET /applicable-payment-plans error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST — add unit
// Unit kind (FLAT, SHOP, OFFICE…) — validated against the kind master, never
// a fixed list. Land kinds belong to Plot Master, so they're refused here.
// Undefined / "" means "leave the unit's kind as it is".
async function applyUnitKind(db, unitId, rawKind) {
  if (rawKind === undefined || rawKind === null || String(rawKind).trim() === "") {
    // No kind chosen: the unit keeps its current one (or the default) — still
    // has to be something this project's type sells.
    const u = (await db.request().input("id", sql.Int, unitId).query("SELECT ProjectId, BlockId, UnitKind FROM dbo.UnitMaster WHERE Id = @id")).recordset[0];
    const isLand = u && u.UnitKind && (await db.request().input("c", sql.NVarChar(20), u.UnitKind)
      .query("SELECT IsLand FROM dbo.CrmConstructedAssetKind WHERE Code = @c")).recordset[0]?.IsLand;
    if (u && u.UnitKind && !isLand) { // legacy land rows are Plot Master's business
      const ok = await unitKindSvc.allowedKinds(db, { projectId: u.ProjectId, blockId: u.BlockId });
      if (ok.length && !ok.some((x) => x.Code === String(u.UnitKind).toUpperCase())) {
        throw new LayoutValidationError(`This project's type doesn't sell "${u.UnitKind}" units — pick a Unit Kind it does sell.`);
      }
    }
    return;
  }
  const code = String(rawKind).trim().toUpperCase();
  const k = (await db.request().input("c", sql.NVarChar(20), code)
    .query("SELECT TOP 1 Code, IsLand FROM dbo.CrmConstructedAssetKind WHERE Code = @c AND IsActive = 1")).recordset[0];
  if (!k) throw new LayoutValidationError(`Unit kind "${code}" is not defined (or inactive) in the unit kind master.`);
  if (k.IsLand) throw new LayoutValidationError(`"${code}" is a land kind — land is managed in Plot Master, not as a unit.`);
  const unit = (await db.request().input("id", sql.Int, unitId).query("SELECT ProjectId, BlockId FROM dbo.UnitMaster WHERE Id = @id")).recordset[0];
  if (unit) {
    const ok = await unitKindSvc.allowedKinds(db, { projectId: unit.ProjectId, blockId: unit.BlockId });
    if (!ok.some((x) => x.Code === k.Code)) throw new LayoutValidationError(`This project's type doesn't sell "${code}" units — change the project type or pick another kind.`);
  }
  await db.request().input("id", sql.Int, unitId).input("k", sql.NVarChar(20), k.Code)
    .query("UPDATE dbo.UnitMaster SET UnitKind = @k WHERE Id = @id");
}

// Unit kind master — managed here (Flat, Villa, Shop, Office… with Land /
// Commercial flags). Shared logic in services/unitKind.js.
const unitKindSvc = require("../services/unitKind");
router.get("/kinds/manage", requirePageRight("followup-unit-master", "view"), async (_req, res) => {
  try { res.json(await unitKindSvc.listKinds({ activeOnly: false })); }
  catch (err) { console.error("[unit-master] GET kinds/manage:", err.message); res.status(500).json({ error: err.message }); }
});
router.post("/kinds", requirePageRight("followup-unit-master", "create"), async (req, res) => {
  try { const r = await unitKindSvc.createKind(req.body, req.user?.userId); res.status(r.status).json(r.body); }
  catch (err) { console.error("[unit-master] POST kinds:", err.message); res.status(500).json({ error: err.message }); }
});
router.put("/kinds/:id", requirePageRight("followup-unit-master", "edit"), async (req, res) => {
  try { const r = await unitKindSvc.updateKind(Number(req.params.id), req.body, req.user?.userId); res.status(r.status).json(r.body); }
  catch (err) { console.error("[unit-master] PUT kinds:", err.message); res.status(500).json({ error: err.message }); }
});

// GET /kinds — the active non-land unit kinds, for the Unit Master form.
// ?projectId= / ?blockId= narrows to what that project's type allows.
router.get("/kinds", requirePageRight("followup-unit-master", "view"), async (req, res) => {
  try {
    const n = (v) => (v === undefined || v === "" ? null : parseInt(v, 10));
    const kinds = await unitKindSvc.allowedKinds(getPool(), { projectId: n(req.query.projectId), blockId: n(req.query.blockId) });
    res.json(kinds.map((k) => ({ Code: k.Code, Name: k.Name, IsCommercial: !!k.IsCommercial })));
  } catch (err) {
    console.error("[unit-master] GET kinds error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post("/", requirePageRight("followup-unit-master", "create"), async (req, res) => {
  const { ProjectId, BlockId, FloorNo, LayoutTypeId, AreaSqFt, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, RatePerSqFt, IsActive, PaymentPlanIds } = req.body;
  const UnitName = String(req.body?.UnitName || "").trim();
  const parsedProjectId = parseInt(ProjectId, 10);
  const parsedBlockId = parseInt(BlockId, 10);
  const requestedPlanIds = Array.isArray(PaymentPlanIds) ? PaymentPlanIds.map((x) => parseInt(x)).filter(Number.isFinite) : [];
  const createdBy = req.user?.userId || null;
  if (!Number.isFinite(parsedProjectId) || parsedProjectId <= 0) {
    return res.status(400).json({ error: "Project is required." });
  }
  if (!Number.isFinite(parsedBlockId) || parsedBlockId <= 0) {
    return res.status(400).json({ error: "Block is required." });
  }
  if (!UnitName) {
    return res.status(400).json({ error: "Unit Name is required." });
  }
  if (FloorNo == null || FloorNo === "") {
    return res.status(400).json({ error: "Floor No. is required — every unit must be assigned to a floor." });
  }

  try {
    const pool = getPool();
    const blkCheck = await pool.request()
      .input("bid", sql.Int, parsedBlockId)
      .input("pid", sql.Int, parsedProjectId)
      .query("SELECT Id FROM dbo.BlockMaster WHERE Id = @bid AND ProjectId = @pid");
    if (!blkCheck.recordset.length) {
      return res.status(400).json({ error: "Selected Block does not belong to the chosen Project." });
    }

    // Unit Type must be a Unit Composition layout type with its rooms
    // defined — that's what the unit's Room Master rows are built from.
    // Stored as both the FK (LayoutTypeId) and the layout's own Label
    // (UnitType, the display copy bookings/reports read).
    const { layoutTypeId, unitType: UnitType } = await resolveUnitTypeInput(
      pool, { LayoutTypeId, UnitType: req.body.UnitType }, { requireComposition: true },
    );

    // Fetch block-level spec for this unit type.
    // Inheritance chain: explicit value → block spec → null.
    let blockSpec = null;
    if (BlockId && UnitType) {
      const bsr = await pool.request()
        .input("bid", sql.Int, parseInt(BlockId))
        .input("ut",  sql.NVarChar(50), UnitType)
        .query("SELECT * FROM dbo.BlockUnitTypeSpec WHERE BlockId=@bid AND UnitType=@ut");
      blockSpec = bsr.recordset[0] ?? null;
    }

    const fromSpec = (val, field) => {
      if (val != null && val !== "") return parseFloat(val);
      if (blockSpec?.[field] != null) return Number(blockSpec[field]);
      return null;
    };

    const carpetArea    = fromSpec(CarpetAreaSqFt,       "CarpetAreaSqFt");
    const builtUpArea   = fromSpec(BuiltUpAreaSqFt,      "BuiltUpAreaSqFt");
    const sbuArea       = fromSpec(SuperBuiltUpAreaSqFt, "SuperBuiltUpAreaSqFt");
    const openTerrace   = fromSpec(OpenTerraceAreaSqFt,  "OpenTerraceAreaSqFt");
    const ratePerSqFt   = fromSpec(RatePerSqFt,          "BaseRatePerSqFt");
    const effectiveArea = sbuArea ?? (AreaSqFt != null && AreaSqFt !== "" ? parseFloat(AreaSqFt) : null);

    // Every tagged plan must be within this Unit's own applicable cascade
    // (Block's tags -> Project's tags -> all active) — same defensive shape
    // blockMaster.js uses one tier up.
    let planIds = [];
    if (requestedPlanIds.length) {
      const applicable = await getApplicablePaymentPlans(pool, { blockId: parseInt(BlockId, 10), projectId: parseInt(ProjectId, 10) });
      const applicableIds = new Set(applicable.map((p) => p.Id));
      const invalid = requestedPlanIds.filter((pid) => !applicableIds.has(pid));
      if (invalid.length) {
        return res.status(400).json({ error: "One or more selected Payment Plans are not applicable to this Unit." });
      }
      planIds = requestedPlanIds;
    }

    // Guard against duplicate units. Without this, deleting (soft-deleting)
    // a unit and later re-adding one with the same Project+Block+UnitName
    // creates a second row instead of reactivating the original — leaving
    // one active row and one dangling inactive duplicate, both with the
    // same name (this is how the current duplicates got created).
    const dupe = await pool
      .request()
      .input("ProjectId", sql.Int, parseInt(ProjectId))
      .input("BlockId", sql.Int, parseInt(BlockId))
      .input("UnitName", sql.NVarChar(100), UnitName)
      .query(`
        SELECT Id, IsActive FROM dbo.UnitMaster
        WHERE ProjectId = @ProjectId AND BlockId = @BlockId AND UnitName = @UnitName
      `);

    if (dupe.recordset.length) {
      const existing = dupe.recordset[0];
      if (existing.IsActive) {
        return res.status(409).json({ error: `Unit "${UnitName}" already exists in this Block.` });
      }
      // A soft-deleted unit with this exact name already exists — reactivate
      // and update it instead of inserting a duplicate row. The unit write
      // and its room sync are one transaction.
      const rtx = pool.transaction();
      await rtx.begin();
      let roomSync;
      try {
      await rtx
        .request()
        .input("Id", sql.Int, existing.Id)
        .input("FloorNo", sql.Int, FloorNo != null && FloorNo !== "" ? parseInt(FloorNo) : null)
        .input("UnitType", sql.NVarChar(50), UnitType || null)
        .input("LayoutTypeId", sql.Int, layoutTypeId)
        .input("Area",         sql.Decimal(18, 2), effectiveArea)
        .input("CarpetArea",   sql.Decimal(18, 2), carpetArea)
        .input("BuiltUpArea",  sql.Decimal(18, 2), builtUpArea)
        .input("SuperBuiltUpArea", sql.Decimal(18, 2), sbuArea)
        .input("OpenTerraceArea",  sql.Decimal(18, 2), openTerrace)
        .input("Rate",         sql.Decimal(18, 2), ratePerSqFt)
        .input("UpdatedBy", sql.Int, createdBy)
        .input("UpdatedAt", sql.DateTime2(3), new Date()).query(`
          UPDATE dbo.UnitMaster SET
            FloorNo = @FloorNo,
            UnitType = @UnitType,
            LayoutTypeId = @LayoutTypeId,
            AreaSqFt = @Area,
            CarpetAreaSqFt = @CarpetArea,
            BuiltUpAreaSqFt = @BuiltUpArea,
            SuperBuiltUpAreaSqFt = @SuperBuiltUpArea,
            OpenTerraceAreaSqFt = @OpenTerraceArea,
            RatePerSqFt = @Rate,
            IsActive = 1,
            UpdatedBy = @UpdatedBy,
            UpdatedAt = @UpdatedAt
          WHERE Id = @Id
        `);
        // Reactivated with a (possibly different) type — same rule as a type
        // change on PUT: add the layout's rooms, retire unused ones that
        // have no work.
        roomSync = await syncUnitRooms(rtx, existing.Id, { removeUnused: true, createdBy });
        await rtx.commit();
      } catch (e) {
        try { await rtx.rollback(); } catch (_) { /* already rolled back */ }
        throw e;
      }
      await syncUnitPaymentPlanTags(pool, existing.Id, planIds);
      await bumpUnitHierarchyCaches();
      await logAudit({ module: "UnitMaster", recordId: existing.Id, recordNo: UnitName, action: "Reactivated", changedBy: req.user?.userId ?? null });
      return res.json({ message: "Unit reactivated successfully", roomSync: summarizeRoomSync(roomSync) });
    }

    // Unit insert + its rooms (from the layout) in one transaction.
    const tx = pool.transaction();
    await tx.begin();
    let result;
    let roomSync;
    try {
    result = await tx
      .request()
      .input("ProjectId", sql.Int, parseInt(ProjectId))
      .input("BlockId",   sql.Int, parseInt(BlockId))
      .input("UnitName",  sql.NVarChar(100), UnitName)
      .input("FloorNo",   sql.Int, FloorNo != null && FloorNo !== "" ? parseInt(FloorNo) : null)
      .input("UnitType",  sql.NVarChar(50), UnitType || null)
      .input("LayoutTypeId", sql.Int, layoutTypeId)
      .input("Area",      sql.Decimal(18,2), effectiveArea)
      .input("CarpetArea",      sql.Decimal(18,2), carpetArea)
      .input("BuiltUpArea",     sql.Decimal(18,2), builtUpArea)
      .input("SuperBuiltUpArea", sql.Decimal(18,2), sbuArea)
      .input("OpenTerraceArea", sql.Decimal(18,2), openTerrace)
      .input("Rate",      sql.Decimal(18,2), ratePerSqFt)
      .input("IsActive",  sql.Bit, IsActive !== false ? 1 : 0)
      .input("CreatedBy", sql.Int, createdBy)
      .input("CreatedAt", sql.DateTime2(3), new Date()).query(`
        INSERT INTO dbo.UnitMaster (ProjectId, BlockId, UnitName, FloorNo, UnitType, LayoutTypeId, AreaSqFt, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, RatePerSqFt, IsActive, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@ProjectId, @BlockId, @UnitName, @FloorNo, @UnitType, @LayoutTypeId, @Area, @CarpetArea, @BuiltUpArea, @SuperBuiltUpArea, @OpenTerraceArea, @Rate, @IsActive, @CreatedBy, @CreatedAt)
      `);
      await applyUnitKind(tx, result.recordset[0].Id, req.body.UnitKind);
      roomSync = await syncUnitRooms(tx, result.recordset[0].Id, { removeUnused: false, createdBy });
      await tx.commit();
    } catch (e) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw e;
    }
    await syncUnitPaymentPlanTags(pool, result.recordset[0].Id, planIds);
    await bumpUnitHierarchyCaches();
    await logAudit({ module: "UnitMaster", recordId: result.recordset[0].Id, recordNo: UnitName, action: "Created", changedBy: req.user?.userId ?? null });
    res.json({ message: "Unit added successfully", roomSync: summarizeRoomSync(roomSync) });
  } catch (err) {
    if (err instanceof LayoutValidationError) return res.status(400).json({ error: err.message });
    console.error("[unit-master] POST error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT — update unit
// Also edited from Auto Project Setup's unit lists.
router.put("/:id", requireAnyPageRight(["followup-unit-master", "crm-auto-project-setup"], "edit"), async (req, res) => {
  const { id } = req.params;
  const parsedId = parseInt(id, 10);
  if (!Number.isFinite(parsedId) || parsedId <= 0) return res.status(400).json({ error: "Invalid unit id" });
  const { ProjectId, BlockId, FloorNo, LayoutTypeId, AreaSqFt, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, RatePerSqFt, IsActive, PaymentPlanIds } = req.body;
  const UnitName = String(req.body?.UnitName || "").trim();
  const parsedProjectId = parseInt(ProjectId, 10);
  const parsedBlockId = parseInt(BlockId, 10);
  const requestedPlanIds = Array.isArray(PaymentPlanIds) ? PaymentPlanIds.map((x) => parseInt(x)).filter(Number.isFinite) : [];
  const updatedBy = req.user?.userId || null;
  if (!Number.isFinite(parsedProjectId) || parsedProjectId <= 0) {
    return res.status(400).json({ error: "Project is required." });
  }
  if (!Number.isFinite(parsedBlockId) || parsedBlockId <= 0) {
    return res.status(400).json({ error: "Block is required." });
  }
  if (!UnitName) {
    return res.status(400).json({ error: "Unit Name is required." });
  }
  if (FloorNo == null || FloorNo === "") {
    return res.status(400).json({ error: "Floor No. is required — every unit must be assigned to a floor." });
  }
  try {
    const pool = getPool();
    const blkCheck = await pool.request()
      .input("bid", sql.Int, parsedBlockId)
      .input("pid", sql.Int, parsedProjectId)
      .query("SELECT Id FROM dbo.BlockMaster WHERE Id = @bid AND ProjectId = @pid");
    if (!blkCheck.recordset.length) {
      return res.status(400).json({ error: "Selected Block does not belong to the chosen Project." });
    }

    const currentRes = await pool.request().input("Id", sql.Int, parseInt(id))
      .query("SELECT UnitType, LayoutTypeId FROM dbo.UnitMaster WHERE Id = @Id");
    if (!currentRes.recordset.length) return res.status(404).json({ error: "Unit not found" });
    const current = currentRes.recordset[0];

    // Same rule as POST, except the unit may keep the type it already has
    // even if that layout's rooms aren't defined yet (or, for a legacy
    // unlinked value, even if it isn't registered) — only a NEW pick has to
    // be a type with a defined layout.
    const { layoutTypeId, unitType: UnitType } = await resolveUnitTypeInput(
      pool,
      { LayoutTypeId, UnitType: req.body.UnitType },
      { requireComposition: true, keepLayoutIds: current.LayoutTypeId ? [current.LayoutTypeId] : [], keepText: current.UnitType },
    );
    const typeChanged = layoutTypeId !== (current.LayoutTypeId ?? null)
      || (layoutTypeId == null && (UnitType ?? null) !== (current.UnitType ?? null));

    // Fetch block-level spec for this unit type.
    // Inheritance chain: explicit value → block spec → null.
    let blockSpec = null;
    if (BlockId && UnitType) {
      const bsr = await pool.request()
        .input("bid", sql.Int, parseInt(BlockId))
        .input("ut",  sql.NVarChar(50), UnitType)
        .query("SELECT * FROM dbo.BlockUnitTypeSpec WHERE BlockId=@bid AND UnitType=@ut");
      blockSpec = bsr.recordset[0] ?? null;
    }
    const fromSpec = (val, field) => {
      if (val != null && val !== "") return parseFloat(val);
      if (blockSpec?.[field] != null) return Number(blockSpec[field]);
      return null;
    };
    const carpetArea  = fromSpec(CarpetAreaSqFt,       "CarpetAreaSqFt");
    const builtUpArea = fromSpec(BuiltUpAreaSqFt,      "BuiltUpAreaSqFt");
    const sbuArea     = fromSpec(SuperBuiltUpAreaSqFt, "SuperBuiltUpAreaSqFt");
    const openTerrace = fromSpec(OpenTerraceAreaSqFt,  "OpenTerraceAreaSqFt");
    const ratePerSqFt = fromSpec(RatePerSqFt,          "BaseRatePerSqFt");
    const effectiveArea = sbuArea ?? (AreaSqFt != null && AreaSqFt !== "" ? parseFloat(AreaSqFt) : null);

    let planIds = [];
    if (requestedPlanIds.length) {
      const applicable = await getApplicablePaymentPlans(pool, { blockId: parseInt(BlockId, 10), projectId: parseInt(ProjectId, 10) });
      const applicableIds = new Set(applicable.map((p) => p.Id));
      const invalid = requestedPlanIds.filter((pid) => !applicableIds.has(pid));
      if (invalid.length) {
        return res.status(400).json({ error: "One or more selected Payment Plans are not applicable to this Unit." });
      }
      planIds = requestedPlanIds;
    }

    // Same duplicate guard as POST — prevent editing a unit's name/block
    // into a collision with another existing row.
    const dupe = await pool
      .request()
      .input("Id", sql.Int, parseInt(id))
      .input("ProjectId", sql.Int, parseInt(ProjectId))
      .input("BlockId", sql.Int, parseInt(BlockId))
      .input("UnitName", sql.NVarChar(100), UnitName)
      .query(`
        SELECT Id FROM dbo.UnitMaster
        WHERE ProjectId = @ProjectId AND BlockId = @BlockId AND UnitName = @UnitName AND Id <> @Id
      `);
    if (dupe.recordset.length) {
      return res.status(409).json({ error: `Unit "${UnitName}" already exists in this Block.` });
    }

    // A Booked or OnHold unit can never be edited — not just deactivated.
    // Locking down every field, not only IsActive, since letting staff
    // silently change a sold unit's block/name/area/etc. underneath a live
    // booking is exactly the kind of drift that caused the A1-1001 mess.
    const lockReason = await getUnitLockReason(pool, parseInt(id));
    if (lockReason) {
      return res.status(409).json({
        error: `Unit "${UnitName}" ${lockReason} and cannot be edited. Cancel/release the booking or hold first.`,
      });
    }

    // Unit update + keeping its rooms in step with it, in one transaction.
    const tx = pool.transaction();
    await tx.begin();
    let roomSync = null;
    try {
    await tx
      .request()
      .input("Id",        sql.Int, parseInt(id))
      .input("ProjectId", sql.Int, parseInt(ProjectId))
      .input("BlockId",   sql.Int, parseInt(BlockId))
      .input("UnitName",  sql.NVarChar(100), UnitName)
      .input("FloorNo",   sql.Int, FloorNo != null && FloorNo !== "" ? parseInt(FloorNo) : null)
      .input("UnitType",  sql.NVarChar(50), UnitType || null)
      .input("LayoutTypeId", sql.Int, layoutTypeId)
      .input("Area",      sql.Decimal(18,2), effectiveArea)
      .input("CarpetArea",      sql.Decimal(18,2), carpetArea)
      .input("BuiltUpArea",     sql.Decimal(18,2), builtUpArea)
      .input("SuperBuiltUpArea",sql.Decimal(18,2), sbuArea)
      .input("OpenTerraceArea", sql.Decimal(18,2), openTerrace)
      .input("Rate",            sql.Decimal(18,2), ratePerSqFt)
      .input("IsActive",  sql.Bit, IsActive !== false ? 1 : 0)
      .input("UpdatedBy", sql.Int, updatedBy)
      .input("UpdatedAt", sql.DateTime2(3), new Date()).query(`
        UPDATE dbo.UnitMaster SET
          ProjectId = @ProjectId,
          BlockId   = @BlockId,
          UnitName  = @UnitName,
          FloorNo   = @FloorNo,
          UnitType  = @UnitType,
          LayoutTypeId = @LayoutTypeId,
          AreaSqFt  = @Area,
          CarpetAreaSqFt = @CarpetArea,
          BuiltUpAreaSqFt = @BuiltUpArea,
          SuperBuiltUpAreaSqFt = @SuperBuiltUpArea,
          OpenTerraceAreaSqFt = @OpenTerraceArea,
          RatePerSqFt = @Rate,
          IsActive  = @IsActive,
          UpdatedBy = @UpdatedBy,
          UpdatedAt = @UpdatedAt
        WHERE Id = @Id
      `);
      await applyUnitKind(tx, parseInt(id), req.body.UnitKind);
      // A room carries its unit's Project/Block/Floor — keep them in step if
      // the unit was moved.
      await tx.request()
        .input("Id",        sql.Int, parseInt(id))
        .input("ProjectId", sql.Int, parseInt(ProjectId))
        .input("BlockId",   sql.Int, parseInt(BlockId))
        .input("Floor",     sql.NVarChar(50), FloorNo != null && FloorNo !== "" ? (parseInt(FloorNo) === 0 ? "G" : String(parseInt(FloorNo))) : null)
        .query(`
          UPDATE dbo.RoomMaster SET ProjectId = @ProjectId, BlockId = @BlockId, Floor = @Floor
          WHERE UnitId = @Id AND (ProjectId <> @ProjectId OR BlockId <> @BlockId OR ISNULL(Floor, '') <> ISNULL(@Floor, ''))
        `);
      // DependencyMaster (DPR work chains) carries its own copy of
      // ProjectId/TowerId(=BlockId)/Floor, stamped once at chain creation
      // (autoDprChains.js) and never re-joined through UnitMaster/RoomMaster
      // afterward — DPR filtering, dashboards and attendance screens all key
      // off these columns directly. Without this, moving a unit to a
      // different block/project left its DPR chains permanently showing
      // under the OLD block/floor, even though Room Master and Unit Master
      // itself correctly show the new one. Only attempted when chains
      // actually exist — chainFloorLabel can throw for a plot-built unit
      // that isn't converted yet, which must not block an otherwise-normal
      // edit of a unit that has no DPR work started at all.
      const hasChains = (await tx.request().input("Id", sql.Int, parseInt(id))
        .query("SELECT TOP 1 1 AS x FROM dbo.DependencyMaster WHERE FlatId = @Id")).recordset.length > 0;
      if (hasChains) {
        const { chainFloorLabel } = require("../services/unitLayout");
        const newFloorLabel = await chainFloorLabel(tx, { UnitId: parseInt(id), UnitName, ProjectId: parseInt(ProjectId), BlockId: parseInt(BlockId), FloorNo: FloorNo != null && FloorNo !== "" ? parseInt(FloorNo) : null });
        await tx.request()
          .input("Id",        sql.Int, parseInt(id))
          .input("ProjectId", sql.Int, parseInt(ProjectId))
          .input("BlockId",   sql.Int, parseInt(BlockId))
          .input("Floor",     sql.NVarChar(50), newFloorLabel)
          .query(`
            UPDATE dbo.DependencyMaster SET ProjectId = @ProjectId, TowerId = @BlockId, Floor = @Floor
            WHERE FlatId = @Id AND (ProjectId <> @ProjectId OR TowerId <> @BlockId OR ISNULL(Floor, '') <> ISNULL(@Floor, ''))
          `);
      }
      await moveUnitOverrides(tx, parseInt(id), parseInt(ProjectId), parseInt(BlockId));
      // Type changed: add the new layout's rooms, soft-deactivate rooms it
      // doesn't have — only those with no DPR work (kept ones are reported).
      if (typeChanged) {
        roomSync = await syncUnitRooms(tx, parseInt(id), { removeUnused: true, createdBy: updatedBy });
      }
      await tx.commit();
    } catch (e) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw e;
    }
    if (Array.isArray(PaymentPlanIds)) {
      await syncUnitPaymentPlanTags(pool, parseInt(id), planIds);
    }
    await bumpUnitHierarchyCaches();
    await logAudit({ module: "UnitMaster", recordId: parseInt(id), recordNo: UnitName, action: "Updated", changedBy: req.user?.userId ?? null });
    res.json({ message: "Unit updated successfully", roomSync: summarizeRoomSync(roomSync) });
  } catch (err) {
    if (err instanceof LayoutValidationError) return res.status(400).json({ error: err.message });
    console.error("[unit-master] PUT error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /bulk-status — atomic activate / deactivate respecting live bookings, holds & applications
router.patch("/bulk-status", requirePageRight("followup-unit-master", "edit"), async (req, res) => {
  const { Ids, IsActive } = req.body ?? {};
  if (typeof IsActive !== "boolean") return res.status(400).json({ error: "IsActive (boolean) is required" });
  const ids = Array.isArray(Ids)
    ? [...new Set(Ids.map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n > 0))]
    : [];
  if (ids.length === 0) return res.status(400).json({ error: "Ids (non-empty number array) is required" });
  if (ids.length > 500) return res.status(400).json({ error: "Maximum 500 units per batch" });

  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const scopeClause = req.projectScope ? projectPredicate(req.projectScope, "ProjectId") : "";
    const authReq = pool.request();
    const authPlaceholders = ids.map((v, i) => {
      const k = `aid${i}`;
      authReq.input(k, sql.Int, v);
      return `@${k}`;
    });
    const authRes = await authReq.query(`
      SELECT Id FROM dbo.UnitMaster
      WHERE Id IN (${authPlaceholders.join(",")})${scopeClause}
    `);
    const authorizedIds = (authRes.recordset || []).map((r) => Number(r.Id)).filter(Number.isFinite);
    if (!authorizedIds.length) return res.status(404).json({ error: "No authorized units matched" });

    if (!IsActive) {
      for (const uid of authorizedIds) {
        const lockReason = await getUnitLockReason(pool, uid);
        if (lockReason) {
          return res.status(409).json({
            error: `Cannot deactivate locked unit (#${uid}) because it ${lockReason}. Release the booking, hold, or application first.`,
          });
        }
      }
    }
    const request = pool.request()
      .input("IsActive", sql.Bit, IsActive ? 1 : 0)
      .input("UpdatedBy", sql.Int, updatedBy)
      .input("UpdatedAt", sql.DateTime2(3), new Date());
    const placeholders = authorizedIds.map((v, i) => {
      const k = `id${i}`;
      request.input(k, sql.Int, v);
      return `@${k}`;
    });
    const upd = await request.query(`
      UPDATE dbo.UnitMaster
      SET IsActive = @IsActive, UpdatedBy = @UpdatedBy, UpdatedAt = @UpdatedAt
      WHERE Id IN (${placeholders.join(",")})${scopeClause}
    `);
    const updatedCount = upd.rowsAffected?.[0] ?? 0;
    if (!updatedCount) return res.status(404).json({ error: "No authorized units matched" });
    await bumpUnitHierarchyCaches();
    res.json({
      message: `${updatedCount} unit${updatedCount === 1 ? "" : "s"} ${IsActive ? "activated" : "deactivated"}`,
      updatedCount,
      IsActive,
    });
  } catch (err) {
    console.error("[unit-master] PATCH bulk-status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /:id/status — atomic status toggle with lock check when deactivating
router.patch("/:id/status", requirePageRight("followup-unit-master", "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const { IsActive } = req.body ?? {};
  if (typeof IsActive !== "boolean") return res.status(400).json({ error: "IsActive (boolean) is required" });
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    if (!IsActive) {
      const lockReason = await getUnitLockReason(pool, id);
      if (lockReason) {
        return res.status(409).json({
          error: `Unit ${lockReason} and cannot be deactivated. Release the booking, hold, or application first.`,
        });
      }
    }
    const upd = await pool
      .request()
      .input("Id", sql.Int, id)
      .input("IsActive", sql.Bit, IsActive ? 1 : 0)
      .input("UpdatedBy", sql.Int, updatedBy)
      .input("UpdatedAt", sql.DateTime2(3), new Date())
      .query(`
        UPDATE dbo.UnitMaster
        SET IsActive = @IsActive, UpdatedBy = @UpdatedBy, UpdatedAt = @UpdatedAt
        WHERE Id = @Id
      `);
    if (!upd.rowsAffected[0]) return res.status(404).json({ error: "Unit not found" });
    await bumpUnitHierarchyCaches();
    res.json({ message: IsActive ? "Unit activated" : "Unit deactivated", IsActive });
  } catch (err) {
    console.error("[unit-master] PATCH status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/unit-master/:id/inspector — live 360° unit telemetry, rooms, DPR work & cascade diagnostics
router.get("/:id/inspector", requirePageRight("followup-unit-master", "view"), async (req, res) => {
  const unitId = parseInt(req.params.id, 10);
  if (!Number.isFinite(unitId) || unitId <= 0) return res.status(400).json({ error: "Invalid unit id" });
  try {
    const pool = getPool();
    const uRes = await pool.request().input("uid", sql.Int, unitId).query(`
      SELECT
        u.Id, u.ProjectId, u.BlockId, u.UnitName, u.FloorNo, u.UnitType, u.UnitKind,
        u.LayoutTypeId, u.IsActive,
        u.CarpetAreaSqFt, u.BuiltUpAreaSqFt, u.SuperBuiltUpAreaSqFt, u.OpenTerraceAreaSqFt, u.RatePerSqFt, u.AreaSqFt,
        e.name AS ProjectName, b.BlockName,
        k.Name AS UnitKindName, ISNULL(k.IsCommercial, 0) AS IsCommercial,
        spec.CarpetAreaSqFt AS SpecCarpetAreaSqFt,
        spec.BuiltUpAreaSqFt AS SpecBuiltUpAreaSqFt,
        spec.SuperBuiltUpAreaSqFt AS SpecSuperBuiltUpAreaSqFt,
        spec.OpenTerraceAreaSqFt AS SpecOpenTerraceAreaSqFt,
        spec.BaseRatePerSqFt AS SpecBaseRatePerSqFt
      FROM dbo.UnitMaster u
      LEFT JOIN dbo.enterprise e ON e.id = u.ProjectId AND e.business_type = 'P'
      LEFT JOIN dbo.BlockMaster b ON b.Id = u.BlockId
      LEFT JOIN dbo.CrmConstructedAssetKind k ON k.Code = u.UnitKind
      LEFT JOIN dbo.BlockUnitTypeSpec spec ON spec.BlockId = u.BlockId AND spec.UnitType = u.UnitType
      WHERE u.Id = @uid
    `);
    const u = uRes.recordset[0];
    if (!u) return res.status(404).json({ error: "Unit not found" });

    const [
      unitTagsRes,
      blockTagsRes,
      projTagsRes,
      effectivePlans,
      roomsRes,
      dprRes,
      bookingRes,
      holdRes,
      appRes,
      lockReason,
      hardBlockers,
    ] = await Promise.all([
      pool.request().input("uid", sql.Int, unitId).query(
        "SELECT pp.Id, pp.PlanName FROM dbo.CrmUnitPaymentPlan t JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = t.PlanId AND pp.IsActive = 1 WHERE t.UnitId = @uid AND t.IsActive = 1",
      ),
      pool.request().input("bid", sql.Int, u.BlockId).query(
        "SELECT pp.Id FROM dbo.CrmBlockPaymentPlan t JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = t.PlanId AND pp.IsActive = 1 WHERE t.BlockId = @bid AND t.IsActive = 1",
      ),
      pool.request().input("pid", sql.Int, u.ProjectId).query(
        "SELECT pp.Id FROM dbo.CrmPaymentPlanProject t JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = t.PlanId AND pp.IsActive = 1 WHERE t.ProjectId = @pid AND t.IsActive = 1",
      ),
      getApplicablePaymentPlans(pool, { unitId, blockId: u.BlockId, projectId: u.ProjectId }),
      pool.request().input("uid", sql.Int, unitId).query(`
        SELECT
          r.Id, r.RoomName, r.Floor, r.IsActive,
          CASE WHEN EXISTS (SELECT 1 FROM dbo.DprLayoutDrawing ld WHERE ld.RoomId = r.Id AND ld.RemovedAt IS NULL)
            OR EXISTS (SELECT 1 FROM dbo.DailyLabourEntry d WHERE d.RoomId = r.Id)
            OR EXISTS (SELECT 1 FROM dbo.DependencyMaster dm WHERE dm.RoomId = r.Id)
          THEN 1 ELSE 0 END AS HasWork
        FROM dbo.RoomMaster r
        WHERE r.UnitId = @uid
        ORDER BY r.IsActive DESC, r.RoomName
      `),
      pool.request().input("uid", sql.Int, unitId).query(
        "SELECT COUNT(*) AS TotalChains FROM dbo.DependencyMaster WHERE FlatId = @uid",
      ),
      pool.request().input("uid", sql.Int, unitId).query(`
        SELECT TOP 1 Id, BookingNo, Status
        FROM dbo.CrmBooking
        WHERE UnitId = @uid AND IsActive = 1 AND Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
          AND (Status = 'Approved' OR ConfirmDeadline IS NULL OR ConfirmDeadline >= SYSDATETIME())
        ORDER BY Id DESC
      `),
      pool.request().input("uid", sql.Int, unitId).query(`
        SELECT TOP 1 Id, HoldUntil
        FROM dbo.CrmInventoryHold
        WHERE EntityType = 'Unit' AND EntityId = @uid AND Status = 'Active' AND HoldUntil >= SYSDATETIME()
        ORDER BY Id DESC
      `),
      pool.request().input("uid", sql.Int, unitId).query(`
        SELECT TOP 1 Id, ApplicationNo, Status
        FROM dbo.CrmApplication
        WHERE PreferredUnitId = @uid AND IsActive = 1 AND Status NOT IN ('Cancelled', 'Rejected', 'Expired', 'Converted')
        ORDER BY Id DESC
      `),
      getUnitLockReason(pool, unitId),
      getUnitHardDeleteBlockers(pool, unitId, { skipTables: ["RoomMaster"] }),
    ]);

    const planSource = unitTagsRes.recordset.length > 0
      ? "unit"
      : blockTagsRes.recordset.length > 0
        ? "block"
        : projTagsRes.recordset.length > 0
          ? "project"
          : "global";

    const sbu = u.SuperBuiltUpAreaSqFt ?? u.SpecSuperBuiltUpAreaSqFt ?? u.AreaSqFt ?? null;
    const rate = u.RatePerSqFt ?? u.SpecBaseRatePerSqFt ?? null;
    const rooms = (roomsRes.recordset || []).map((r) => ({
      id: r.Id,
      roomName: r.RoomName,
      floor: r.Floor ?? null,
      isActive: !!r.IsActive,
      hasWork: !!r.HasWork,
    }));

    res.json({
      unit: {
        id: u.Id,
        projectId: u.ProjectId,
        projectName: u.ProjectName,
        blockId: u.BlockId,
        blockName: u.BlockName,
        unitName: u.UnitName,
        floorNo: u.FloorNo,
        unitType: u.UnitType,
        unitKind: u.UnitKind,
        unitKindName: u.UnitKindName ?? u.UnitKind,
        isCommercial: !!u.IsCommercial,
        isActive: !!u.IsActive,
      },
      areasAndPricing: {
        carpet: { own: u.CarpetAreaSqFt, spec: u.SpecCarpetAreaSqFt },
        builtUp: { own: u.BuiltUpAreaSqFt, spec: u.SpecBuiltUpAreaSqFt },
        sbu: { own: u.SuperBuiltUpAreaSqFt, spec: u.SpecSuperBuiltUpAreaSqFt },
        openTerrace: { own: u.OpenTerraceAreaSqFt, spec: u.SpecOpenTerraceAreaSqFt },
        ratePerSqFt: { own: u.RatePerSqFt, spec: u.SpecBaseRatePerSqFt },
        indicativeBaseValue: sbu != null && rate != null && Number(sbu) > 0 && Number(rate) > 0
          ? Math.round(Number(sbu) * Number(rate))
          : null,
      },
      effectivePlans: {
        source: planSource,
        plans: effectivePlans,
      },
      rooms: {
        totalActive: rooms.filter((r) => r.isActive).length,
        withWork: rooms.filter((r) => r.hasWork).length,
        items: rooms,
      },
      dprChainCount: Number(dprRes.recordset[0]?.TotalChains || 0),
      locks: {
        lockReason,
        hardBlockers,
        booking: bookingRes.recordset[0] ?? null,
        hold: holdRes.recordset[0] ?? null,
        application: appRes.recordset[0] ?? null,
      },
    });
  } catch (err) {
    console.error("[unit-master] GET inspector error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE — soft delete (IsActive = 0), matching the platform-wide convention
// used everywhere else. Previously this was a hard DELETE, the one place in
// the module that didn't follow that pattern: since there are no DB-level FK
// constraints in this system, a unit referenced by CrmBooking.UnitId (or any
// other table's UnitId column) would silently become a dangling reference —
// a NULL/broken join surfacing later — rather than a clean, reversible
// deactivation. Bookings themselves are unaffected either way since
// CrmBooking snapshots UnitNo/BlockName/UnitType/AreaSqFt onto its own row
// at creation time rather than re-joining UnitMaster live.
//
// Refuses to delete a Booked or OnHold unit (see getUnitLockReason above) —
// deactivating a booked unit made it read as "Blocked" instead of "Booked"
// in the unit matrix, which is what happened to A1-1001 and is the most
// likely reason it got recreated as a duplicate row rather than the
// underlying problem being noticed and fixed.
//
// This is now a real, permanent DELETE, not a soft IsActive=0 flag left
// sitting in the grid as a ghost "Inactive" row. Two checks run first:
//   1. getUnitLockReason — booked/held/applied.
//   2. getUnitHardDeleteBlockers — dbo.UnitMaster is the target of real SQL
//      Server FK constraints (CrmApplication.PreferredUnitId,
//      CrmBooking.UnitId, CrmUnitChangeLog, DailyLabourEntry.UnitId,
//      FollowupApplications.UnitId, RoomMaster.UnitId — confirmed via
//      sys.foreign_keys), so even a HISTORICAL/terminal reference (e.g. a
//      long-Cancelled Application) still physically blocks a hard DELETE.
// Only once both come back clear does the row actually get removed.
router.delete("/:id", requireAnyPageRight(["followup-unit-master", "crm-auto-project-setup"], "delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });
  const userName = req.user?.name || req.user?.email || null;
  try {
    const pool = getPool();
    const existing = await pool
      .request()
      .input("Id", sql.Int, id)
      .query("SELECT UnitName FROM dbo.UnitMaster WHERE Id = @Id");
    if (!existing.recordset.length)
      return res.status(404).json({ error: "Unit not found" });
    const { UnitName } = existing.recordset[0];

    const lockReason = await getUnitLockReason(pool, id);
    if (lockReason) {
      return res.status(409).json({
        error: `Unit "${UnitName}" ${lockReason} and cannot be deleted. Cancel/release the booking or hold first.`,
      });
    }

    // RoomMaster is handled below instead: the unit's rooms (auto-generated
    // from its layout) go with it, unless any of them has DPR work.
    const hardBlockers = await getUnitHardDeleteBlockers(pool, id, { skipTables: ["RoomMaster"] });
    if (hardBlockers) {
      return res.status(409).json({
        error: `Unit "${UnitName}" ${hardBlockers}.`,
      });
    }

    const tx = pool.transaction();
    await tx.begin();
    try {
      const roomBlocker = await removeUnitRoomsForDelete(tx, id);
      if (roomBlocker) {
        await tx.rollback();
        return res.status(409).json({ error: `Unit "${UnitName}" ${roomBlocker}.` });
      }
      // its own layout overrides (settings of this unit) go with it
      await removeOverridesFor(tx, { unitId: id });
      // its layout drawings too (a room's own drawing keeps the room, so none are left by now — see ROOM_HAS_WORK)
      await tx.request().input("Id", sql.Int, id).query("DELETE FROM dbo.DprLayoutDrawing WHERE UnitId = @Id");
      await tx.request().input("Id", sql.Int, id).query("DELETE FROM dbo.UnitMaster WHERE Id = @Id");
      await tx.commit();
    } catch (e) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw e;
    }
    await bumpUnitHierarchyCaches();
    await logAudit({ module: "UnitMaster", recordId: id, recordNo: UnitName, action: "Deleted", changedBy: req.user?.userId ?? null });
    res.json({ message: `Unit "${UnitName}" deleted` });
  } catch (err) {
    console.error("[unit-master] DELETE error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
