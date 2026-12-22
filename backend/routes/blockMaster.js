const { requirePageRight } = require("../middleware/requirePageRight");
const express = require("express");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
// A block (by id) and any project given must be inside the user's projects.
require("../services/projectScope").setupScopeGuard(router, { idPaths: [["/", "block"]] });
// Block Master's own rights (admins always pass). Writes used to be admin-only while the page offered them to anyone
// holding these rights, so everyone else got "Forbidden".
const PAGE = "followup-block-master";
const { getPool, sql } = require("../db");
const { getBlockLockReason, getBlockHardDeleteBlockers } = require("../services/crmHierarchyLocks");
const { getApplicablePaymentPlans } = require("../services/crmEntityCreation");
const { resolveLayoutType, bumpFlatMasterCaches, removeOverridesFor } = require("../services/unitLayout");
const { typeImpact, layoutConflict } = require("../services/typeGuard");
const { projectPredicate } = require("../services/projectScope");
const { sortNatural } = require("../utils/routeHelpers");

// A Block can be tagged with 1+ Payment Plans (dbo.CrmBlockPaymentPlan,
// many-to-many) — the middle tier of the Project -> Block -> Unit cascade
// (see crmEntityCreation.js's getApplicablePaymentPlans). Same
// deactivate-then-MERGE pattern as unitMaster.js's own
// syncUnitPaymentPlanTags / crmPaymentPlans.js's syncPaymentPlanProjectTags.
async function syncBlockPaymentPlanTags(pool, blockId, planIds) {
  await pool.request().input("bid", sql.Int, blockId)
    .query("UPDATE dbo.CrmBlockPaymentPlan SET IsActive = 0 WHERE BlockId = @bid");
  for (const planId of planIds) {
    if (!Number.isFinite(planId)) continue;
    await pool.request()
      .input("bid", sql.Int, blockId)
      .input("pid", sql.Int, planId)
      .query(`
        MERGE dbo.CrmBlockPaymentPlan AS tgt
        USING (SELECT @bid AS BlockId, @pid AS PlanId) AS src
        ON tgt.BlockId = src.BlockId AND tgt.PlanId = src.PlanId
        WHEN MATCHED THEN UPDATE SET IsActive = 1
        WHEN NOT MATCHED THEN INSERT (BlockId, PlanId, IsActive, CreatedAt) VALUES (src.BlockId, src.PlanId, 1, SYSDATETIME());
      `);
  }
}

bumpCacheVersion("block-master").catch(() => {});

// Keeps every downstream module cache (Units, Rooms, Parking, Plots, Projects)
// in sync whenever a Block is created, renamed, toggled, deleted, or specs updated.
async function bumpBlockHierarchyCaches() {
  await Promise.all([
    bumpCacheVersion("block-master"),
    bumpCacheVersion("unit-master"),
    bumpCacheVersion("parking-master"),
    bumpCacheVersion("parking-slot-master"),
    bumpCacheVersion("project-master"),
    bumpCacheVersion("plot-master"),
    bumpFlatMasterCaches(),
  ]).catch(() => {});
}

// Shared lock check — moved to services/crmHierarchyLocks.js so Block
// Master, Unit Master, the Auto Project Setup page, and Project-level
// deletion all agree on the exact same rule: a Block refuses deletion while
// it has ANY active Unit or Parking Slot under it, not just a booked/held
// one (a plain, never-booked Unit has to be deleted first too). Editing a
// Block is still allowed even when locked (ProjectId/BlockName changes are
// live-joined everywhere via BlockId, so they apply project-wide
// immediately) — only DELETE is gated.

// GET all blocks — includes per-row lock fields (same OUTER APPLY shape as
// unitMaster.js's LockBookingNo/LockHoldId columns) so the grid can grey out
// the Delete button without a second round trip.
router.get("/", cache("block-master", 300), async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT
        b.Id,
        b.ProjectId,
        e.name  AS ProjectName,
        b.BlockName,
        b.IsActive,
        b.CreatedAt,
        b.UpdatedAt,
        COALESCE(unitLock.LockBookingNo, parkLock.LockBookingNo) AS LockBookingNo,
        COALESCE(unitLock.LockHoldId, parkLock.LockHoldId) AS LockHoldId,
        planTags.PlanIds AS PaymentPlanIds, planTags.PlanNames AS PaymentPlanNames,
        projPlans.PlanNames AS InheritedPlanNames,
        b.ProjectTypeId,
        pt.Name AS ProjectTypeName,
        COALESCE(bt.Name, pt.Name) AS TypeName,
        CASE WHEN b.ProjectTypeId IS NOT NULL THEN 1 ELSE 0 END AS HasOwnType,
        ISNULL(inv.UnitCount, 0) AS UnitCount,
        ISNULL(inv.BookedUnits, 0) AS BookedUnits,
        ISNULL(inv.HeldUnits, 0) AS HeldUnits,
        ISNULL(inv.AvailableUnits, 0) AS AvailableUnits,
        ISNULL(inv.ParkingSlotCount, 0) AS ParkingSlotCount,
        ISNULL(inv.AllottedParkingCount, 0) AS AllottedParkingCount,
        ISNULL(inv.FloorCount, 0) AS FloorCount,
        ISNULL(specAgg.SpecCount, 0) AS SpecCount,
        ISNULL(specAgg.SpecUnitTypeCount, 0) AS SpecUnitTypeCount
      FROM dbo.BlockMaster b
      LEFT JOIN dbo.enterprise e
        ON e.id = b.ProjectId AND e.business_type = 'P'
      LEFT JOIN dbo.ProjectTypeMaster bt ON bt.Id = b.ProjectTypeId
      LEFT JOIN dbo.ProjectTypeMaster pt ON pt.Id = e.project_type_id
      OUTER APPLY (
        SELECT
          (SELECT COUNT(*) FROM dbo.UnitMaster u WHERE u.BlockId = b.Id AND u.IsActive = 1) AS UnitCount,
          (SELECT COUNT(*) FROM dbo.UnitMaster u WHERE u.BlockId = b.Id AND u.IsActive = 1 AND EXISTS (
            SELECT 1 FROM dbo.CrmBooking bk
            WHERE bk.UnitId = u.Id AND bk.IsActive = 1 AND bk.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
              AND (bk.Status = 'Approved' OR bk.ConfirmDeadline IS NULL OR bk.ConfirmDeadline >= SYSDATETIME())
          )) AS BookedUnits,
          (SELECT COUNT(*) FROM dbo.UnitMaster u WHERE u.BlockId = b.Id AND u.IsActive = 1
            AND NOT EXISTS (
              SELECT 1 FROM dbo.CrmBooking bk
              WHERE bk.UnitId = u.Id AND bk.IsActive = 1 AND bk.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
                AND (bk.Status = 'Approved' OR bk.ConfirmDeadline IS NULL OR bk.ConfirmDeadline >= SYSDATETIME())
            )
            AND EXISTS (
              SELECT 1 FROM dbo.CrmInventoryHold h
              WHERE h.EntityType = 'Unit' AND h.EntityId = u.Id AND h.Status = 'Active' AND h.HoldUntil >= SYSDATETIME()
            )) AS HeldUnits
      ) uStats
      OUTER APPLY (
        SELECT
          ISNULL(uStats.UnitCount, 0) AS UnitCount,
          ISNULL(uStats.BookedUnits, 0) AS BookedUnits,
          ISNULL(uStats.HeldUnits, 0) AS HeldUnits,
          CASE WHEN ISNULL(uStats.UnitCount, 0) - ISNULL(uStats.BookedUnits, 0) - ISNULL(uStats.HeldUnits, 0) > 0
               THEN ISNULL(uStats.UnitCount, 0) - ISNULL(uStats.BookedUnits, 0) - ISNULL(uStats.HeldUnits, 0)
               ELSE 0 END AS AvailableUnits,
          (SELECT COUNT(*) FROM dbo.ParkingSlot s WHERE s.BlockId = b.Id AND s.IsActive = 1) AS ParkingSlotCount,
          (SELECT COUNT(*) FROM dbo.ParkingSlot s WHERE s.BlockId = b.Id AND s.IsActive = 1 AND EXISTS (SELECT 1 FROM dbo.CrmParkingAllotment pa WHERE pa.ParkingSlotId = s.Id AND pa.IsActive = 1)) AS AllottedParkingCount,
          (SELECT COUNT(DISTINCT FloorNo) FROM dbo.UnitMaster u WHERE u.BlockId = b.Id AND u.IsActive = 1 AND u.FloorNo IS NOT NULL) AS FloorCount
      ) inv
      OUTER APPLY (
        SELECT
          (SELECT COUNT(*) FROM dbo.BlockUnitTypeSpec sp WHERE sp.BlockId = b.Id AND (sp.CarpetAreaSqFt IS NOT NULL OR sp.BuiltUpAreaSqFt IS NOT NULL OR sp.SuperBuiltUpAreaSqFt IS NOT NULL OR sp.OpenTerraceAreaSqFt IS NOT NULL OR sp.BaseRatePerSqFt IS NOT NULL)) AS SpecCount,
          (SELECT COUNT(DISTINCT UnitType) FROM (
            SELECT UnitType FROM dbo.CrmProjectAutoSetupUnitTemplate WHERE BlockId = b.Id AND IsActive = 1 AND UnitType IS NOT NULL
            UNION
            SELECT UnitType FROM dbo.UnitMaster WHERE BlockId = b.Id AND IsActive = 1 AND UnitType IS NOT NULL
          ) ut) AS SpecUnitTypeCount
      ) specAgg
      OUTER APPLY (
        SELECT STRING_AGG(pp.PlanName, ', ') AS PlanNames
        FROM dbo.CrmPaymentPlanProject ppp
        JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = ppp.PlanId AND pp.IsActive = 1
        WHERE ppp.ProjectId = b.ProjectId AND ppp.IsActive = 1
      ) projPlans
      OUTER APPLY (
        SELECT STRING_AGG(CAST(bpp.PlanId AS VARCHAR(20)), ',') AS PlanIds,
               STRING_AGG(pp.PlanName, ', ') AS PlanNames
        FROM dbo.CrmBlockPaymentPlan bpp
        JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = bpp.PlanId
        WHERE bpp.BlockId = b.Id AND bpp.IsActive = 1
      ) planTags
      OUTER APPLY (
        SELECT TOP 1 bk.BookingNo AS LockBookingNo, h.Id AS LockHoldId
        FROM dbo.UnitMaster u
        LEFT JOIN dbo.CrmBooking bk
          ON bk.UnitId = u.Id AND bk.IsActive = 1 AND bk.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
        LEFT JOIN dbo.CrmInventoryHold h
          ON h.EntityType = 'Unit' AND h.EntityId = u.Id AND h.Status = 'Active' AND h.HoldUntil >= SYSDATETIME()
        WHERE u.BlockId = b.Id AND (bk.Id IS NOT NULL OR h.Id IS NOT NULL)
      ) unitLock
      OUTER APPLY (
        SELECT TOP 1 bk.BookingNo AS LockBookingNo, h.Id AS LockHoldId
        FROM dbo.ParkingSlot s
        LEFT JOIN dbo.CrmParkingAllotment pa ON pa.ParkingSlotId = s.Id AND pa.IsActive = 1
        LEFT JOIN dbo.CrmBooking bk ON bk.Id = pa.BookingId
        LEFT JOIN dbo.CrmInventoryHold h
          ON h.EntityType = 'Parking' AND h.EntityId = s.Id AND h.Status = 'Active' AND h.HoldUntil >= SYSDATETIME()
        WHERE s.BlockId = b.Id AND (pa.Id IS NOT NULL OR h.Id IS NOT NULL)
      ) parkLock
      ${req.projectScope ? `WHERE ${require("../services/projectScope").projectPredicate(req.projectScope, "b.ProjectId", "").trim()}` : ""}
      ORDER BY e.name, b.BlockName
    `);
    res.json(sortNatural(result.recordset, "ProjectName", "BlockName"));
  } catch (err) {
    console.error("[block-master] GET error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET projects for dropdown (enterprise where business_type = P)
router.get(
  "/projects",
  cache("block-master-projects", 600, { dropOnAnyWrite: true }),
  async (req, res) => {
    try {
      const pool = getPool();
      const result = await pool.request().query(`
      SELECT id AS Id, name AS Name
      FROM dbo.enterprise
      WHERE business_type = 'P'
        AND ISNULL(discontinue, 0) = 0${require("../services/projectScope").projectPredicate(req.projectScope, "id")}
      ORDER BY name
    `);
      res.json(result.recordset);
    } catch (err) {
      console.error("[block-master] GET /projects error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// GET project types dropdown for BlockMaster's optional block-level type override
router.get(
  "/project-types",
  cache("block-master-project-types", 600, { dropOnAnyWrite: true }),
  async (_req, res) => {
    try {
      const pool = getPool();
      const result = await pool.request().query(`
        SELECT Id, Name, HasFloors, SellsLand, SellsConstruction, SellsResidential, SellsCommercial
        FROM dbo.ProjectTypeMaster
        WHERE IsActive = 1
        ORDER BY Name
      `);
      res.json(result.recordset);
    } catch (err) {
      console.error("[block-master] GET /project-types error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// GET /applicable-payment-plans?projectId= — dropdown source for the
// Block-level Payment Plan tagger: the Project's own tagged plans (falling
// back further up the cascade — ultimately "all active plans" — only if the
// Project itself has nothing tagged, same rule the whole hierarchy uses).
router.get("/applicable-payment-plans", async (req, res) => {
  try {
    const projectId = parseInt(req.query.projectId, 10);
    if (!Number.isFinite(projectId)) return res.status(400).json({ error: "projectId is required" });
    const pool = getPool();
    const plans = await getApplicablePaymentPlans(pool, { projectId });
    res.json(plans);
  } catch (err) {
    console.error("[block-master] GET /applicable-payment-plans error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST — add block
router.post("/", requirePageRight(PAGE, "create"), async (req, res) => {
  const { ProjectId, IsActive, PaymentPlanIds } = req.body;
  const BlockName = String(req.body?.BlockName || "").trim();
  const parsedProjectId = parseInt(ProjectId, 10);
  if (!Number.isFinite(parsedProjectId) || parsedProjectId <= 0) {
    return res.status(400).json({ error: "Project is required" });
  }
  if (!BlockName) {
    return res.status(400).json({ error: "Block Name is required" });
  }
  const hasType = Object.prototype.hasOwnProperty.call(req.body ?? {}, "ProjectTypeId");
  const rawType = req.body?.ProjectTypeId;
  const parsedTypeId = rawType === null || rawType === "" || rawType === undefined ? null : parseInt(rawType, 10);
  if (rawType !== null && rawType !== "" && rawType !== undefined && (!Number.isFinite(parsedTypeId) || parsedTypeId <= 0)) {
    return res.status(400).json({ error: "Invalid Block Type" });
  }
  const createdBy = req.user?.userId || null;
  try {
    const pool = getPool();

    if (parsedTypeId != null) {
      const pt = await pool.request().input("pt", sql.Int, parsedTypeId).query("SELECT Id FROM dbo.ProjectTypeMaster WHERE Id = @pt AND IsActive = 1");
      if (!pt.recordset.length) return res.status(400).json({ error: "Selected Block Type does not exist or is inactive." });
    }

    // Every tagged Payment Plan must actually be applicable to this Block's
    // Project (the whole point of the cascade — a Block can't offer a plan
    // its own Project never offered it). Same defensive shape
    // resolveApplicationPaymentPlan already uses to reject an out-of-scope
    // pick at the Unit level.
    let validPlanIds = [];
    if (Array.isArray(PaymentPlanIds) && PaymentPlanIds.length) {
      const requested = PaymentPlanIds.map((x) => parseInt(x, 10)).filter(Number.isFinite);
      const applicable = await getApplicablePaymentPlans(pool, { projectId: parsedProjectId });
      const applicableIds = new Set(applicable.map((p) => p.Id));
      const invalid = requested.filter((id) => !applicableIds.has(id));
      if (invalid.length) {
        return res.status(400).json({ error: "One or more selected Payment Plans are not applicable to this Block's Project." });
      }
      validPlanIds = requested;
    }

    // Guard against duplicate blocks — same reasoning as unitMaster.js:
    // without this, deleting a block and re-adding one with the same
    // Project+BlockName creates a second row instead of reactivating the
    // original, which is exactly how the duplicate A1 rows in the grid
    // happened.
    const dupe = await pool
      .request()
      .input("ProjectId", sql.Int, parsedProjectId)
      .input("BlockName", sql.NVarChar(100), BlockName)
      .query(`
        SELECT Id, IsActive FROM dbo.BlockMaster
        WHERE ProjectId = @ProjectId AND BlockName = @BlockName
      `);

    if (dupe.recordset.length) {
      const existing = dupe.recordset[0];
      if (existing.IsActive) {
        return res.status(409).json({ error: `Block "${BlockName}" already exists in this Project.` });
      }
      await pool
        .request()
        .input("Id", sql.Int, existing.Id)
        .input("ProjectTypeId", sql.Int, hasType ? parsedTypeId : null)
        .input("HasType", sql.Bit, hasType ? 1 : 0)
        .input("UpdatedBy", sql.Int, createdBy)
        .input("UpdatedAt", sql.DateTime2(3), new Date()).query(`
          UPDATE dbo.BlockMaster SET
            IsActive = 1,
            ProjectTypeId = CASE WHEN @HasType = 1 THEN @ProjectTypeId ELSE ProjectTypeId END,
            UpdatedBy = @UpdatedBy,
            UpdatedAt = @UpdatedAt
          WHERE Id = @Id
        `);
      if (Array.isArray(PaymentPlanIds)) await syncBlockPaymentPlanTags(pool, existing.Id, validPlanIds);
      await bumpBlockHierarchyCaches();
      return res.json({ message: "Block reactivated successfully", id: existing.Id });
    }

    const inserted = await pool
      .request()
      .input("ProjectId", sql.Int, parsedProjectId)
      .input("BlockName", sql.NVarChar(100), BlockName)
      .input("ProjectTypeId", sql.Int, parsedTypeId)
      .input("IsActive", sql.Bit, IsActive !== false ? 1 : 0)
      .input("CreatedBy", sql.Int, createdBy)
      .input("CreatedAt", sql.DateTime2(3), new Date()).query(`
        INSERT INTO dbo.BlockMaster (ProjectId, BlockName, ProjectTypeId, IsActive, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@ProjectId, @BlockName, @ProjectTypeId, @IsActive, @CreatedBy, @CreatedAt)
      `);
    if (validPlanIds.length) await syncBlockPaymentPlanTags(pool, inserted.recordset[0].Id, validPlanIds);
    await bumpBlockHierarchyCaches();
    res.json({ message: "Block added successfully", id: inserted.recordset[0].Id });
  } catch (err) {
    // Backstop for the race-condition case the pre-check above can't catch
    // (two concurrent requests both passing it before either commits) —
    // UX_BlockMaster_Project_BlockName is the actual guarantee.
    if (err.message?.includes("UNIQUE") || err.message?.includes("duplicate key")) {
      return res.status(409).json({ error: `Block "${BlockName}" already exists in this Project.` });
    }
    console.error("[block-master] POST error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT — update block
router.put("/:id", requirePageRight(PAGE, "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const { ProjectId, IsActive, PaymentPlanIds } = req.body;
  const BlockName = String(req.body?.BlockName || "").trim();
  const parsedProjectId = parseInt(ProjectId, 10);
  if (!Number.isFinite(parsedProjectId) || parsedProjectId <= 0) {
    return res.status(400).json({ error: "Project is required" });
  }
  if (!BlockName) {
    return res.status(400).json({ error: "Block Name is required" });
  }
  const hasType = Object.prototype.hasOwnProperty.call(req.body ?? {}, "ProjectTypeId");
  const rawType = req.body?.ProjectTypeId;
  const parsedTypeId = rawType === null || rawType === "" || rawType === undefined ? null : parseInt(rawType, 10);
  if (rawType !== null && rawType !== "" && rawType !== undefined && (!Number.isFinite(parsedTypeId) || parsedTypeId <= 0)) {
    return res.status(400).json({ error: "Invalid Block Type" });
  }
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();

    const cur = await pool
      .request()
      .input("Id", sql.Int, id)
      .query("SELECT Id, ProjectId, ProjectTypeId FROM dbo.BlockMaster WHERE Id = @Id");
    if (!cur.recordset.length) {
      return res.status(404).json({ error: "Block not found" });
    }
    const currentProjectId = Number(cur.recordset[0].ProjectId);
    const currentTypeId = cur.recordset[0].ProjectTypeId ?? null;
    if (currentProjectId !== parsedProjectId) {
      const lockReason = await getBlockLockReason(pool, id);
      if (lockReason) {
        return res.status(409).json({
          error: `Cannot move this block to another project because it ${lockReason}. Clear child inventory first.`,
        });
      }
      const hardBlockers = await getBlockHardDeleteBlockers(pool, id);
      if (hardBlockers) {
        return res.status(409).json({
          error: `Cannot move this block to another project because it ${hardBlockers}.`,
        });
      }
    }

    const nextTypeId = hasType ? parsedTypeId : currentTypeId;
    if (hasType && parsedTypeId !== currentTypeId) {
      const effectiveType = parsedTypeId ?? (await pool.request().input("p", sql.Int, parsedProjectId)
        .query("SELECT project_type_id AS t FROM dbo.enterprise WHERE id = @p")).recordset[0]?.t ?? null;
      if (effectiveType != null) {
        const clash = await layoutConflict(pool, effectiveType, [id]);
        if (clash) return res.status(400).json({ error: clash });
        const why = await typeImpact(pool, effectiveType, { projectId: parsedProjectId, blockId: id });
        if (why) return res.status(400).json({ error: `This type would make ${why} unsellable — pick a type that sells them.` });
      }
    }

    // Same defensive check as POST — every tagged plan must be applicable
    // to this Block's (possibly just-changed) Project.
    let validPlanIds = null;
    if (Array.isArray(PaymentPlanIds)) {
      const requested = PaymentPlanIds.map((x) => parseInt(x, 10)).filter(Number.isFinite);
      const applicable = await getApplicablePaymentPlans(pool, { projectId: parsedProjectId });
      const applicableIds = new Set(applicable.map((p) => p.Id));
      const invalid = requested.filter((pid) => !applicableIds.has(pid));
      if (invalid.length) {
        return res.status(400).json({ error: "One or more selected Payment Plans are not applicable to this Block's Project." });
      }
      validPlanIds = requested;
    }

    // Same duplicate guard as POST — prevent renaming a block into a
    // collision with another existing row. Edit itself is never locked
    // (unlike delete) — it's expected to propagate project-wide since
    // every consumer live-joins on BlockId rather than snapshotting.
    const dupe = await pool
      .request()
      .input("Id", sql.Int, id)
      .input("ProjectId", sql.Int, parsedProjectId)
      .input("BlockName", sql.NVarChar(100), BlockName)
      .query(`
        SELECT Id FROM dbo.BlockMaster
        WHERE ProjectId = @ProjectId AND BlockName = @BlockName AND Id <> @Id
      `);
    if (dupe.recordset.length) {
      return res.status(409).json({ error: `Block "${BlockName}" already exists in this Project.` });
    }

    await pool
      .request()
      .input("Id", sql.Int, id)
      .input("ProjectId", sql.Int, parsedProjectId)
      .input("BlockName", sql.NVarChar(100), BlockName)
      .input("ProjectTypeId", sql.Int, nextTypeId)
      .input("IsActive", sql.Bit, IsActive !== false ? 1 : 0)
      .input("UpdatedBy", sql.Int, updatedBy)
      .input("UpdatedAt", sql.DateTime2(3), new Date()).query(`
        UPDATE dbo.BlockMaster SET
          ProjectId = @ProjectId,
          BlockName = @BlockName,
          ProjectTypeId = @ProjectTypeId,
          IsActive  = @IsActive,
          UpdatedBy = @UpdatedBy,
          UpdatedAt = @UpdatedAt
        WHERE Id = @Id
      `);

    if (validPlanIds) await syncBlockPaymentPlanTags(pool, id, validPlanIds);

    await bumpBlockHierarchyCaches();
    res.json({ message: "Block updated successfully" });
  } catch (err) {
    if (err.message?.includes("UNIQUE") || err.message?.includes("duplicate key")) {
      return res.status(409).json({ error: `Block "${BlockName}" already exists in this Project.` });
    }
    console.error("[block-master] PUT error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /bulk-status — atomic multi-block active/inactive toggle with one cache bump
router.patch("/bulk-status", requirePageRight(PAGE, "edit"), async (req, res) => {
  const { Ids, IsActive } = req.body ?? {};
  if (typeof IsActive !== "boolean") return res.status(400).json({ error: "IsActive (boolean) is required" });
  const ids = Array.isArray(Ids)
    ? [...new Set(Ids.map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n > 0))]
    : [];
  if (ids.length === 0) return res.status(400).json({ error: "Ids (non-empty number array) is required" });
  if (ids.length > 500) return res.status(400).json({ error: "Maximum 500 blocks per batch" });

  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const request = pool.request()
      .input("IsActive", sql.Bit, IsActive ? 1 : 0)
      .input("UpdatedBy", sql.Int, updatedBy)
      .input("UpdatedAt", sql.DateTime2(3), new Date());
    const placeholders = ids.map((v, i) => {
      const k = `id${i}`;
      request.input(k, sql.Int, v);
      return `@${k}`;
    });
    const scopeClause = req.projectScope ? projectPredicate(req.projectScope, "ProjectId") : "";
    const upd = await request.query(`
      UPDATE dbo.BlockMaster
      SET IsActive = @IsActive, UpdatedBy = @UpdatedBy, UpdatedAt = @UpdatedAt
      WHERE Id IN (${placeholders.join(",")})${scopeClause}
    `);
    const updatedCount = upd.rowsAffected?.[0] ?? 0;
    if (!updatedCount) return res.status(404).json({ error: "No authorized blocks matched" });
    await bumpBlockHierarchyCaches();
    res.json({
      message: `${updatedCount} block${updatedCount === 1 ? "" : "s"} ${IsActive ? "activated" : "deactivated"}`,
      updatedCount,
      IsActive,
    });
  } catch (err) {
    console.error("[block-master] PATCH bulk-status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /:id/status — lightweight active/inactive toggle without rewriting tags
router.patch("/:id/status", requirePageRight(PAGE, "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const { IsActive } = req.body ?? {};
  if (typeof IsActive !== "boolean") return res.status(400).json({ error: "IsActive (boolean) is required" });
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const upd = await pool
      .request()
      .input("Id", sql.Int, id)
      .input("IsActive", sql.Bit, IsActive ? 1 : 0)
      .input("UpdatedBy", sql.Int, updatedBy)
      .input("UpdatedAt", sql.DateTime2(3), new Date())
      .query(`
        UPDATE dbo.BlockMaster
        SET IsActive = @IsActive, UpdatedBy = @UpdatedBy, UpdatedAt = @UpdatedAt
        WHERE Id = @Id
      `);
    if (!upd.rowsAffected[0]) return res.status(404).json({ error: "Block not found" });
    await bumpBlockHierarchyCaches();
    res.json({ message: IsActive ? "Block activated" : "Block deactivated", IsActive });
  } catch (err) {
    console.error("[block-master] PATCH status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE — a real, permanent removal (not a soft IsActive=0 flag left
// sitting in the grid forever). Two checks run first, in order:
//   1. getBlockLockReason — the usual business rule: refuses while any
//      ACTIVE Unit/Parking Slot exists under it (booked, held, applied, or
//      even just plain unbooked — "clear the child first").
//   2. getBlockHardDeleteBlockers — dbo.BlockMaster is the target of real SQL
//      Server FK constraints (UnitMaster.BlockId, ParkingSlot.BlockId,
//      RoomMaster.BlockId, ParkingMaster.BlockId, DailyLabourEntry.BlockId —
//      confirmed via sys.foreign_keys), so even a fully deactivated child row
//      still physically blocks a hard DELETE. This check catches that and
//      reports it clearly instead of letting a raw SQL FK-violation surface.
// Only once BOTH come back clear does the row actually get removed.
router.delete("/:id", requirePageRight(PAGE, "delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });

  try {
    const pool = getPool();

    const existing = await pool
      .request()
      .input("Id", sql.Int, id)
      .query("SELECT BlockName FROM dbo.BlockMaster WHERE Id = @Id");

    if (!existing.recordset.length)
      return res.status(404).json({ error: "Block not found" });

    const { BlockName } = existing.recordset[0];

    const lockReason = await getBlockLockReason(pool, id);
    if (lockReason) {
      return res.status(409).json({
        error: `Block "${BlockName}" ${lockReason} and cannot be deleted. Cancel/release it first.`,
      });
    }

    const hardBlockers = await getBlockHardDeleteBlockers(pool, id);
    if (hardBlockers) {
      return res.status(409).json({
        error: `Block "${BlockName}" ${hardBlockers}.`,
      });
    }

    // Clean up unused block setup scaffolding, payment-plan tags, and layout
    // overrides atomically alongside deleting the BlockMaster row.
    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request().input("bid", sql.Int, id).query(`
        DELETE pm FROM dbo.ParkingMaster pm
        WHERE pm.BlockId = @bid AND NOT EXISTS (SELECT 1 FROM dbo.CrmParkingAllotment pa WHERE pa.ParkingMasterId = pm.Id);
        DELETE FROM dbo.CrmBlockPaymentPlan WHERE BlockId = @bid;
        DELETE FROM dbo.BlockUnitTypeSpec WHERE BlockId = @bid;
        DELETE FROM dbo.CrmProjectAutoSetupParkingTemplate WHERE BlockId = @bid;
        DELETE FROM dbo.CrmProjectAutoSetupUnitTemplate WHERE BlockId = @bid;
        IF OBJECT_ID('dbo.CrmProjectAutoSetupPlotTemplate') IS NOT NULL DELETE FROM dbo.CrmProjectAutoSetupPlotTemplate WHERE BlockId = @bid;
        DELETE FROM dbo.CrmProjectAutoSetupFloor WHERE BlockId = @bid;
      `);
      await removeOverridesFor(tx, { blockId: id });
      await tx.request().input("Id", sql.Int, id).query("DELETE FROM dbo.DprLayoutDrawing WHERE BlockId = @Id AND ScopeLevel IN ('block', 'floor')");
      await tx.request().input("Id", sql.Int, id).query("DELETE FROM dbo.BlockMaster WHERE Id = @Id");
      await tx.commit();
    } catch (e) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw e;
    }

    await bumpBlockHierarchyCaches();
    res.json({ message: `Block "${BlockName}" deleted` });
  } catch (err) {
    console.error("[block-master] DELETE error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Unit Type Specs ────────────────────────────────────────────────────────────
// BlockUnitTypeSpec is the authoritative source for area breakdown per unit type
// per block. All units of the same type in a block share the same RERA-registered
// Carpet/Built-up/SBU areas — defining it once here avoids repeating it across
// every individual unit row in Unit Master.

// GET /api/block-master/:id/unit-type-specs
// Returns { unitTypes, specs }:
//   unitTypes — distinct unit types that actually exist in this block
//               (from Auto Setup template OR from real UnitMaster rows)
//   specs     — current BlockUnitTypeSpec rows for this block
// The frontend merges these: for every known unit type, show its spec values
// (empty if not yet set). Unit types are real data — never free-typed by staff.
router.get("/:id/unit-type-specs", async (req, res) => {
  const blockId = parseInt(req.params.id, 10);
  if (!Number.isFinite(blockId)) return res.status(400).json({ error: "Invalid block id" });
  try {
    const pool = getPool();

    // Distinct unit types from the Auto Setup template + actual generated units
    const typesResult = await pool.request()
      .input("bid", sql.Int, blockId)
      .query(`
        SELECT DISTINCT UnitType FROM (
          SELECT UnitType FROM dbo.CrmProjectAutoSetupUnitTemplate
          WHERE BlockId = @bid AND IsActive = 1 AND UnitType IS NOT NULL
          UNION
          SELECT UnitType FROM dbo.UnitMaster
          WHERE BlockId = @bid AND IsActive = 1 AND UnitType IS NOT NULL
        ) t
        ORDER BY UnitType
      `);

    const specsResult = await pool.request()
      .input("bid", sql.Int, blockId)
      .query(`
        SELECT Id, BlockId, UnitType,
               CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt,
               OpenTerraceAreaSqFt, BaseRatePerSqFt
        FROM dbo.BlockUnitTypeSpec
        WHERE BlockId = @bid
        ORDER BY UnitType
      `);

    const syncPreviewRes = await pool.request().input("bid", sql.Int, blockId).query(`
      SELECT
        x.UnitType,
        COUNT(*) AS TotalUnits,
        SUM(x.IsLocked) AS LockedUnits
      FROM (
        SELECT
          u.UnitType,
          CASE WHEN EXISTS (
            SELECT 1 FROM dbo.CrmBooking bk WHERE bk.UnitId = u.Id AND bk.IsActive = 1 AND bk.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
          ) OR EXISTS (
            SELECT 1 FROM dbo.CrmInventoryHold h WHERE h.EntityType = 'Unit' AND h.EntityId = u.Id AND h.Status = 'Active' AND h.HoldUntil >= SYSDATETIME()
          ) OR EXISTS (
            SELECT 1 FROM dbo.CrmApplication app WHERE app.PreferredUnitId = u.Id AND app.IsActive = 1 AND app.Status NOT IN ('Cancelled', 'Rejected', 'Expired', 'Converted')
          ) THEN 1 ELSE 0 END AS IsLocked
        FROM dbo.UnitMaster u
        WHERE u.BlockId = @bid AND u.IsActive = 1 AND u.UnitType IS NOT NULL
      ) x
      GROUP BY x.UnitType
    `);

    const syncSummary = {};
    for (const r of syncPreviewRes.recordset || []) {
      const total = Number(r.TotalUnits || 0);
      const locked = Number(r.LockedUnits || 0);
      syncSummary[r.UnitType] = { total, locked, syncable: Math.max(0, total - locked) };
    }

    res.json({
      unitTypes: typesResult.recordset.map((r) => r.UnitType),
      specs: specsResult.recordset,
      syncSummary,
    });
  } catch (err) {
    console.error("[block-master] GET unit-type-specs error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/block-master/:id/floors — distinct floor numbers already in use
// under this block's units. There's no standalone Floor Master table —
// FloorNo only ever exists as a plain value on UnitMaster rows, so this is
// the closest thing to a "floor list" for this block (used by Material
// Issue's Block -> Floor dropdown pair).
router.get("/:id/floors", async (req, res) => {
  const blockId = parseInt(req.params.id, 10);
  if (!Number.isFinite(blockId)) return res.status(400).json({ error: "Invalid block id" });
  try {
    const pool = getPool();
    const result = await pool.request()
      .input("bid", sql.Int, blockId)
      .query(`
        SELECT DISTINCT FloorNo FROM dbo.UnitMaster
        WHERE BlockId = @bid AND IsActive = 1 AND FloorNo IS NOT NULL
        ORDER BY FloorNo
      `);
    res.json(result.recordset.map((r) => r.FloorNo));
  } catch (err) {
    console.error("[block-master] GET floors error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/block-master/:id/unit-type-specs — full replace for this block
// Receives an array of {UnitType, CarpetAreaSqFt, BuiltUpAreaSqFt,
// SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, BaseRatePerSqFt}.
router.put("/:id/unit-type-specs", requirePageRight(PAGE, "edit"), async (req, res) => {
  const blockId = parseInt(req.params.id, 10);
  if (!Number.isFinite(blockId)) return res.status(400).json({ error: "Invalid block id" });
  const specs = req.body;
  if (!Array.isArray(specs)) return res.status(400).json({ error: "Expected an array" });
  try {
    const pool = getPool();
    const skippedUnits = [];
    // Full replace — delete existing then re-insert, same pattern as payment plan tag sync.
    await pool.request().input("blockId", sql.Int, blockId)
      .query("DELETE FROM dbo.BlockUnitTypeSpec WHERE BlockId = @blockId");
    for (const s of specs) {
      if (!s.UnitType?.trim()) continue;
      const toDb = (v) => v != null && v !== "" ? parseFloat(v) : null;
      const carpet   = toDb(s.CarpetAreaSqFt);
      const builtUp  = toDb(s.BuiltUpAreaSqFt);
      const sbu      = toDb(s.SuperBuiltUpAreaSqFt);
      const openTerr = toDb(s.OpenTerraceAreaSqFt);
      const rate     = toDb(s.BaseRatePerSqFt);
      // Keep the FK to the Unit Composition layout (migration 477) — this
      // full replace would otherwise drop it.
      const layout = await resolveLayoutType(pool, { unitType: s.UnitType });

      await pool.request()
        .input("blockId",    sql.Int, blockId)
        .input("unitType",   sql.NVarChar(50),   s.UnitType.trim())
        .input("layoutTypeId", sql.Int,          layout?.id ?? null)
        .input("carpet",     sql.Decimal(18, 2), carpet)
        .input("builtUp",    sql.Decimal(18, 2), builtUp)
        .input("sbu",        sql.Decimal(18, 2), sbu)
        .input("openTerr",   sql.Decimal(18, 2), openTerr)
        .input("rate",       sql.Decimal(18, 2), rate)
        .query(`
          INSERT INTO dbo.BlockUnitTypeSpec
            (BlockId, UnitType, LayoutTypeId, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt,
             OpenTerraceAreaSqFt, BaseRatePerSqFt, UpdatedAt)
          VALUES
            (@blockId, @unitType, @layoutTypeId, @carpet, @builtUp, @sbu, @openTerr, @rate, SYSDATETIME())
        `);

      // Cascade spec changes to every unit in this block that shares the
      // same unit type. The spec is the single source of truth — individual
      // unit rows must always reflect whatever the block-level spec says.
      // AreaSqFt is the legacy single-field kept in sync with SBU.
      //
      // Excludes any unit getUnitLockReason would refuse to edit (booked,
      // held, or a live Application pointing at it) — unitMaster.js's own
      // PUT /:id already blocks changing a locked unit's area/rate one at a
      // time for exactly this reason ("letting staff silently change a sold
      // unit's area/rate underneath a live booking is exactly the kind of
      // drift that caused the A1-1001 mess"); this cascade was bypassing
      // that same rule in bulk.
      await pool.request()
        .input("blockId",  sql.Int, blockId)
        .input("unitType", sql.NVarChar(50),   s.UnitType.trim())
        .input("carpet",   sql.Decimal(18, 2), carpet)
        .input("builtUp",  sql.Decimal(18, 2), builtUp)
        .input("sbu",      sql.Decimal(18, 2), sbu)
        .input("openTerr", sql.Decimal(18, 2), openTerr)
        .input("rate",     sql.Decimal(18, 2), rate)
        .query(`
          UPDATE u SET
            CarpetAreaSqFt       = @carpet,
            BuiltUpAreaSqFt      = @builtUp,
            SuperBuiltUpAreaSqFt = @sbu,
            AreaSqFt             = COALESCE(@sbu, AreaSqFt),
            OpenTerraceAreaSqFt  = @openTerr,
            RatePerSqFt          = @rate,
            UpdatedAt            = SYSDATETIME()
          FROM dbo.UnitMaster u
          WHERE u.BlockId = @blockId AND u.UnitType = @unitType AND u.IsActive = 1
            AND NOT EXISTS (SELECT 1 FROM dbo.CrmBooking bk WHERE bk.UnitId = u.Id AND bk.IsActive = 1 AND bk.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL})
            AND NOT EXISTS (SELECT 1 FROM dbo.CrmInventoryHold h WHERE h.EntityType = 'Unit' AND h.EntityId = u.Id AND h.Status = 'Active' AND h.HoldUntil >= SYSDATETIME())
            AND NOT EXISTS (SELECT 1 FROM dbo.CrmApplication app WHERE app.PreferredUnitId = u.Id AND app.IsActive = 1 AND app.Status NOT IN ('Cancelled', 'Rejected', 'Expired', 'Converted'))
        `);
      const skippedCount = await pool.request()
        .input("blockId",  sql.Int, blockId)
        .input("unitType", sql.NVarChar(50), s.UnitType.trim())
        .query(`SELECT COUNT(*) AS n FROM dbo.UnitMaster u
          WHERE u.BlockId = @blockId AND u.UnitType = @unitType AND u.IsActive = 1
            AND (
              EXISTS (SELECT 1 FROM dbo.CrmBooking bk WHERE bk.UnitId = u.Id AND bk.IsActive = 1 AND bk.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL})
              OR EXISTS (SELECT 1 FROM dbo.CrmInventoryHold h WHERE h.EntityType = 'Unit' AND h.EntityId = u.Id AND h.Status = 'Active' AND h.HoldUntil >= SYSDATETIME())
              OR EXISTS (SELECT 1 FROM dbo.CrmApplication app WHERE app.PreferredUnitId = u.Id AND app.IsActive = 1 AND app.Status NOT IN ('Cancelled', 'Rejected', 'Expired', 'Converted'))
            )`);
      if (skippedCount.recordset[0].n > 0) {
        skippedUnits.push({ unitType: s.UnitType.trim(), count: skippedCount.recordset[0].n });
      }
    }
    await bumpBlockHierarchyCaches();
    res.json({
      message: skippedUnits.length
        ? `Unit type specs saved — ${skippedUnits.map((s) => `${s.count} ${s.unitType} unit(s)`).join(", ")} kept their original area/rate (booked, held, or applied for)`
        : "Unit type specs saved",
      skippedUnits,
    });
  } catch (err) {
    console.error("[block-master] PUT unit-type-specs error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/block-master/:id/inspector — live 360° block transparency diagnostics
router.get("/:id/inspector", async (req, res) => {
  const blockId = parseInt(req.params.id, 10);
  if (!Number.isFinite(blockId) || blockId <= 0) return res.status(400).json({ error: "Invalid block id" });
  try {
    const pool = getPool();
    const blkRes = await pool.request().input("bid", sql.Int, blockId).query(`
      SELECT
        b.Id, b.ProjectId, b.BlockName, b.IsActive, b.ProjectTypeId,
        e.name AS ProjectName, e.project_type_id AS ProjectDefaultTypeId,
        pt.Name AS ProjectTypeName, bt.Name AS BlockOwnTypeName,
        COALESCE(bt.Name, pt.Name) AS TypeName
      FROM dbo.BlockMaster b
      LEFT JOIN dbo.enterprise e ON e.id = b.ProjectId AND e.business_type = 'P'
      LEFT JOIN dbo.ProjectTypeMaster bt ON bt.Id = b.ProjectTypeId
      LEFT JOIN dbo.ProjectTypeMaster pt ON pt.Id = e.project_type_id
      WHERE b.Id = @bid
    `);
    const blk = blkRes.recordset[0];
    if (!blk) return res.status(404).json({ error: "Block not found" });

    const [blockTagsRes, projTagsRes, effectivePlans, unitsRes, parkingRes, floorsRes, depsRes, lockReason, hardBlockers] = await Promise.all([
      pool.request().input("bid", sql.Int, blockId).query(
        "SELECT pp.Id, pp.PlanName, pp.BookingAmount FROM dbo.CrmBlockPaymentPlan t JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = t.PlanId AND pp.IsActive = 1 WHERE t.BlockId = @bid AND t.IsActive = 1 ORDER BY pp.PlanName",
      ),
      pool.request().input("pid", sql.Int, blk.ProjectId).query(
        "SELECT pp.Id, pp.PlanName, pp.BookingAmount FROM dbo.CrmPaymentPlanProject t JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = t.PlanId AND pp.IsActive = 1 WHERE t.ProjectId = @pid AND t.IsActive = 1 ORDER BY pp.PlanName",
      ),
      getApplicablePaymentPlans(pool, { blockId, projectId: blk.ProjectId }),
      pool.request().input("bid", sql.Int, blockId).query(`
        SELECT TOP 250
          u.Id, u.UnitName, u.FloorNo, u.UnitType, u.UnitKind, u.IsActive,
          u.CarpetAreaSqFt, u.BuiltUpAreaSqFt, u.SuperBuiltUpAreaSqFt, u.RatePerSqFt, u.AreaSqFt,
          bk.BookingNo,
          h.Id AS HoldId,
          app.ApplicationNo
        FROM dbo.UnitMaster u
        OUTER APPLY (
          SELECT TOP 1 bk.BookingNo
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
        WHERE u.BlockId = @bid
        ORDER BY u.FloorNo, u.UnitName
      `),
      pool.request().input("bid", sql.Int, blockId).query(`
        SELECT
          (SELECT COUNT(*) FROM dbo.ParkingSlot ps WHERE ps.BlockId = @bid AND ps.IsActive = 1) AS Total,
          (SELECT COUNT(*) FROM dbo.ParkingSlot ps WHERE ps.BlockId = @bid AND ps.IsActive = 1
            AND EXISTS (SELECT 1 FROM dbo.CrmParkingAllotment pa WHERE pa.ParkingSlotId = ps.Id AND pa.IsActive = 1)) AS Allotted
      `),
      pool.request().input("bid", sql.Int, blockId).query(`
        SELECT DISTINCT FloorNo FROM dbo.UnitMaster WHERE BlockId = @bid AND IsActive = 1 AND FloorNo IS NOT NULL ORDER BY FloorNo
      `),
      pool.request().input("bid", sql.Int, blockId).query(`
        SELECT
          (SELECT COUNT(*) FROM dbo.CrmProjectAutoSetupFloor WHERE BlockId = @bid) AS FloorSetupCount,
          (SELECT COUNT(*) FROM dbo.CrmProjectAutoSetupUnitTemplate WHERE BlockId = @bid AND IsActive = 1) AS UnitTemplateCount,
          (SELECT COUNT(*) FROM dbo.CrmProjectAutoSetupParkingTemplate WHERE BlockId = @bid AND IsActive = 1) AS ParkingTemplateCount,
          (SELECT COUNT(*) FROM dbo.RoomMaster WHERE BlockId = @bid AND IsActive = 1) AS ActiveRoomCount
      `),
      getBlockLockReason(pool, blockId),
      getBlockHardDeleteBlockers(pool, blockId),
    ]);

    const unitItems = (unitsRes.recordset || []).map((u) => {
      const status = !u.IsActive
        ? "Inactive"
        : u.BookingNo
          ? "Booked"
          : u.HoldId != null
            ? "On Hold"
            : u.ApplicationNo
              ? "Applied"
              : "Available";
      return {
        id: u.Id,
        unitName: u.UnitName,
        floorNo: u.FloorNo,
        unitType: u.UnitType,
        unitKind: u.UnitKind,
        status,
        sbuArea: u.SuperBuiltUpAreaSqFt ?? u.AreaSqFt ?? null,
        carpetArea: u.CarpetAreaSqFt ?? null,
        ratePerSqFt: u.RatePerSqFt ?? null,
        bookingNo: u.BookingNo ?? null,
        holdId: u.HoldId ?? null,
        applicationNo: u.ApplicationNo ?? null,
      };
    });

    const summary = {
      totalActive: unitItems.filter((u) => u.status !== "Inactive").length,
      available: unitItems.filter((u) => u.status === "Available").length,
      booked: unitItems.filter((u) => u.status === "Booked").length,
      held: unitItems.filter((u) => u.status === "On Hold").length,
      applied: unitItems.filter((u) => u.status === "Applied").length,
      inactive: unitItems.filter((u) => u.status === "Inactive").length,
    };

    const planSource = blockTagsRes.recordset.length > 0
      ? "block"
      : projTagsRes.recordset.length > 0
        ? "project"
        : "global";

    const pRow = parkingRes.recordset[0] || {};
    const dRow = depsRes.recordset[0] || {};
    res.json({
      block: {
        id: blk.Id,
        projectId: blk.ProjectId,
        projectName: blk.ProjectName,
        blockName: blk.BlockName,
        isActive: !!blk.IsActive,
        typeName: blk.TypeName || null,
        projectTypeName: blk.ProjectTypeName || null,
        hasOwnType: blk.ProjectTypeId != null,
      },
      effectivePlans: {
        source: planSource,
        plans: effectivePlans,
      },
      units: { summary, items: unitItems },
      parking: {
        total: Number(pRow.Total || 0),
        allotted: Number(pRow.Allotted || 0),
        available: Math.max(0, Number(pRow.Total || 0) - Number(pRow.Allotted || 0)),
      },
      floors: (floorsRes.recordset || []).map((r) => r.FloorNo),
      dependencies: {
        lockReason,
        hardBlockers,
        floorSetupCount: Number(dRow.FloorSetupCount || 0),
        unitTemplateCount: Number(dRow.UnitTemplateCount || 0),
        parkingTemplateCount: Number(dRow.ParkingTemplateCount || 0),
        activeRoomCount: Number(dRow.ActiveRoomCount || 0),
      },
    });
  } catch (err) {
    console.error("[block-master] GET inspector error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
