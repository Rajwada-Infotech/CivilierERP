const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const { CrmStatus, DEAD_BOOKING_SQL } = require("../constants/crmStatuses");
const { PARKING_TYPES } = require("../constants/parkingTypes");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);

// A user limited to some projects can't read or change another project's
// blocks, floors, plots, villas or villa types (services/projectScope.js).
require("../services/projectScope").setupScopeGuard(router, { params: { projectId: "project", blockId: "block", unitId: "unit" }, idPaths: [["/blocks", "block"], ["/floors", "floor"], ["/plots", "plot"]] });
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { bumpCacheVersion } = require("../redis");
const { isValidShortCode, ensureProjectShortCode } = require("../services/projectShortCode");
const { logAudit } = require("../utils/auditLog");
const { getBlockLockReason, getFloorLockReason, getBlockHardDeleteBlockers, getUnitLockReason } = require("../services/crmHierarchyLocks");
const { getApplicablePaymentPlans } = require("../services/crmEntityCreation");
const { resolveUnitTypeInput, LayoutValidationError, syncUnitRooms, bumpFlatMasterCaches, removeOverridesFor } = require("../services/unitLayout");
const { getEffectiveType } = require("../services/projectType");
const { assertProjectAllowed } = require("../services/projectScope");
const { retireDeletedFloorDrawing } = require("../services/layoutDrawings");
const { sortNatural } = require("../utils/routeHelpers");

const PLOT_CONVERSION_TIMEOUT_MS = 120000;

// Mirrors unitMaster.js's syncUnitPaymentPlanTags — deactivate all, then
// upsert each valid plan ID back in. Called after generating each unit so
// the block's payment plans propagate down to every generated unit.
async function syncUnitPaymentPlanTags(pool, unitId, planIds) {
  await pool.request().input("uid", sql.Int, unitId)
    .query("UPDATE dbo.CrmUnitPaymentPlan SET IsActive = 0 WHERE UnitId = @uid");
  for (const pid of planIds) {
    await pool.request()
      .input("uid", sql.Int, unitId)
      .input("pid", sql.Int, pid)
      .query(`
        MERGE dbo.CrmUnitPaymentPlan AS tgt
        USING (SELECT @uid AS UnitId, @pid AS PlanId) AS src
          ON tgt.UnitId = src.UnitId AND tgt.PlanId = src.PlanId
        WHEN MATCHED THEN UPDATE SET IsActive = 1
        WHEN NOT MATCHED THEN INSERT (UnitId, PlanId, IsActive, CreatedAt) VALUES (src.UnitId, src.PlanId, 1, SYSDATETIME());
      `);
  }
}

// Mirrors blockMaster.js's syncBlockPaymentPlanTags.
async function syncBlockPaymentPlanTags(pool, blockId, planIds) {
  await pool.request().input("bid", sql.Int, blockId)
    .query("UPDATE dbo.CrmBlockPaymentPlan SET IsActive = 0 WHERE BlockId = @bid");
  for (const pid of planIds) {
    await pool.request()
      .input("bid", sql.Int, blockId)
      .input("pid", sql.Int, pid)
      .query(`
        MERGE dbo.CrmBlockPaymentPlan AS tgt
        USING (SELECT @bid AS BlockId, @pid AS PlanId) AS src
          ON tgt.BlockId = src.BlockId AND tgt.PlanId = src.PlanId
        WHEN MATCHED THEN UPDATE SET IsActive = 1
        WHEN NOT MATCHED THEN INSERT (BlockId, PlanId, IsActive, CreatedAt) VALUES (src.BlockId, src.PlanId, 1, SYSDATETIME());
      `);
  }
}

router.use(authMiddleware);


async function getProject(pool, projectId) {
  const r = await pool.request().input("id", sql.Int, projectId).query(`
    SELECT id AS Id, name AS Name, short_name AS ShortName, business_identity AS Code
    FROM dbo.enterprise
    WHERE id = @id AND business_type = 'P' AND ISNULL(discontinue, 0) = 0
  `);
  return r.recordset[0] || null;
}

// One writer at a time per project. Every structure write on this page (blocks,
// floors, parking mixes and slots) runs its checks AND its writes inside one
// transaction holding this project's lock — the same lock GET /status takes to
// back-fill the scaffold — so a check ("no units on this floor", "N slots
// missing") can't go stale before the write it guards. `fn(tx)` must do all
// its reads and writes through `tx`.
const setupLockName = (projectId) => `crm-auto-setup-sync-${projectId}`;
async function inSetupLock(pool, projectId, fn) {
  const tx = pool.transaction();
  await tx.begin();
  try {
    await tx.request().input("r", sql.NVarChar(100), setupLockName(projectId))
      .query("EXEC sp_getapplock @Resource = @r, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000");
    const out = await fn(tx);
    await tx.commit();
    return out;
  } catch (e) {
    try { await tx.rollback(); } catch { /* already rolled back */ }
    throw e;
  }
}
// A unique index refused a duplicate (two people saving the same name at once).
const isUniqueViolation = (e) => [2601, 2627].includes(e?.number || e?.originalError?.info?.number);
// An error with a status the route answers with as is (400 / 404 / 409).
const httpError = (status, message) => Object.assign(new Error(message), { status });
// The shared catch for these routes: a known status, a duplicate, or a 500.
function sendSetupError(res, e, label, duplicateMessage = "That name already exists in this project — refresh and try again.") {
  if (e.status) return res.status(e.status).json({ error: e.message });
  if (isUniqueViolation(e)) return res.status(409).json({ error: duplicateMessage });
  console.error(`[crm-project-auto-setup] ${label} error:`, e.message);
  return res.status(500).json({ error: e.message });
}

function resolveShortCode(project) {
  return String(project.ShortName || project.Code || "").trim();
}

// Backfills the Floor scaffold from whatever real Units already exist under
// a project's Blocks — this is what makes a project with pre-existing,
// manually-created Blocks/Units (from Block Master/Unit Master, predating
// this wizard entirely) show up here instead of being refused outright.
// Every (BlockId, FloorNo) combination already in active use on a Unit gets
// a CrmProjectAutoSetupFloor row if one doesn't already exist, marked
// IsGenerated=1 (real Units are already there — this only ever adds a
// missing scaffold row, never touches an existing one) with UnitCount set to
// the real count on that floor. Units with FloorNo IS NULL can't be
// represented in the per-floor tree and are left untouched in Unit Master —
// this sync is additive/read-modeling only, it never changes real inventory.
async function syncExistingStructure(pool, projectId) {
  // ── Scaffold backward fill (existing behaviour) ──────────────────────────
  // Sync floor-level unit counts from real UnitMaster rows, and create
  // scaffold entries for any Block/FloorNo pair that has live units but no
  // wizard floor row yet.
  await pool.request().input("pid", sql.Int, projectId).query(`
    UPDATE f SET
      UnitCount = realUnits.UnitCount,
      HasUnits = CASE WHEN realUnits.UnitCount > 0 THEN 1 ELSE f.HasUnits END,
      IsGenerated = CASE WHEN realUnits.UnitCount > 0 THEN 1 ELSE 0 END,
      UpdatedAt = SYSDATETIME()
    FROM dbo.CrmProjectAutoSetupFloor f
    OUTER APPLY (
      SELECT COUNT(*) AS UnitCount
      FROM dbo.UnitMaster u
      WHERE u.BlockId = f.BlockId AND u.FloorNo = f.FloorNo AND u.IsActive = 1
    ) realUnits
    WHERE f.ProjectId = @pid AND f.IsActive = 1 AND f.IsGenerated = 1
      AND ISNULL(realUnits.UnitCount, 0) <> ISNULL(f.UnitCount, 0)
  `);

  const rows = await pool.request().input("pid", sql.Int, projectId).query(`
    SELECT DISTINCT u.BlockId, u.FloorNo,
      COUNT(*) OVER (PARTITION BY u.BlockId, u.FloorNo) AS UnitCount
    FROM dbo.UnitMaster u
    JOIN dbo.BlockMaster b ON b.Id = u.BlockId
    WHERE b.ProjectId = @pid AND b.IsActive = 1 AND u.IsActive = 1 AND u.FloorNo IS NOT NULL
  `);
  for (const r of rows.recordset) {
    const existing = await pool.request().input("bid", sql.Int, r.BlockId).input("fno", sql.Int, r.FloorNo)
      .query("SELECT Id FROM dbo.CrmProjectAutoSetupFloor WHERE BlockId = @bid AND FloorNo = @fno AND IsActive = 1");
    if (existing.recordset.length) continue;
    const label = r.FloorNo === 0 ? "G" : String(r.FloorNo);
    await pool.request()
      .input("pid", sql.Int, projectId).input("bid", sql.Int, r.BlockId).input("fno", sql.Int, r.FloorNo)
      .input("label", sql.NVarChar(20), label).input("uc", sql.Int, r.UnitCount)
      .query(`
        INSERT INTO dbo.CrmProjectAutoSetupFloor (ProjectId, BlockId, FloorNo, FloorLabel, UnitCount, HasUnits, IsGenerated, IsActive, CreatedAt)
        VALUES (@pid, @bid, @fno, @label, @uc, 1, 1, 1, SYSDATETIME())
      `);
  }

  // ── "Unassigned" synthetic bucket (Option B) ──────────────────────────────
  // For each block that has active UnitMaster rows with FloorNo IS NULL (i.e.
  // units that predate this wizard and were created without a floor), create or
  // maintain a synthetic CrmProjectAutoSetupFloor row keyed at FloorNo = -1,
  // FloorLabel = 'Unassigned'. This makes those units visible in the wizard's
  // floor tree so staff can expand the bucket, click Edit on each unit, and
  // assign a real floor — instead of just seeing a count in an amber banner
  // with no actionable path inside this page.
  //
  // IsGenerated = 1: the generate-units handler filters IsGenerated = 0, so
  //   this row is permanently excluded from generation — the units already exist.
  // Auto-cleanup: when the real count reaches 0 (all units fixed), the row is
  //   deleted so it disappears from the tree without staff having to do anything.
  // Option A (FloorNo required in unitMaster.js) prevents this bucket from
  //   ever growing from new data; this section handles the legacy backlog only.
  const blocksWithOrphanUnits = await pool.request().input("pid", sql.Int, projectId).query(`
    SELECT b.Id AS BlockId, COUNT(*) AS OrphanCount
    FROM dbo.UnitMaster u
    JOIN dbo.BlockMaster b ON b.Id = u.BlockId
    WHERE b.ProjectId = @pid AND b.IsActive = 1 AND u.IsActive = 1 AND u.FloorNo IS NULL
      -- land rows (plots kept as units) never sit on a floor; they aren't missing one
      AND NOT EXISTS (SELECT 1 FROM dbo.CrmConstructedAssetKind lk WHERE lk.Code = u.UnitKind AND lk.IsLand = 1)
    GROUP BY b.Id
  `);
  // Also collect blocks that HAD the bucket but now have no orphans (for cleanup).
  const blocksWithBucket = await pool.request().input("pid", sql.Int, projectId).query(`
    SELECT BlockId FROM dbo.CrmProjectAutoSetupFloor
    WHERE ProjectId = @pid AND FloorNo = -1 AND IsActive = 1
  `);
  const orphanMap = new Map(blocksWithOrphanUnits.recordset.map((r) => [r.BlockId, r.OrphanCount]));
  const bucketBlockIds = new Set(blocksWithBucket.recordset.map((r) => r.BlockId));

  for (const { BlockId, OrphanCount } of blocksWithOrphanUnits.recordset) {
    if (bucketBlockIds.has(BlockId)) {
      // Update existing bucket's count if it changed.
      await pool.request()
        .input("bid", sql.Int, BlockId).input("uc", sql.Int, OrphanCount)
        .query(`
          UPDATE dbo.CrmProjectAutoSetupFloor SET UnitCount = @uc, UpdatedAt = SYSDATETIME()
          WHERE BlockId = @bid AND FloorNo = -1 AND IsActive = 1
            AND UnitCount <> @uc
        `);
    } else {
      // Create the synthetic bucket for the first time.
      await pool.request()
        .input("pid", sql.Int, projectId).input("bid", sql.Int, BlockId)
        .input("uc", sql.Int, OrphanCount)
        .query(`
          INSERT INTO dbo.CrmProjectAutoSetupFloor
            (ProjectId, BlockId, FloorNo, FloorLabel, UnitCount, HasUnits, IsGenerated, IsActive, CreatedAt)
          -- In a plotted block the floorless units are villas built on plots,
          -- not legacy flats missing a floor: label the row by their kind.
          VALUES (@pid, @bid, -1, COALESCE(
            (SELECT TOP 1 k.Name FROM dbo.UnitMaster u JOIN dbo.CrmConstructedAssetKind k ON k.Code = u.UnitKind
              WHERE u.BlockId = @bid AND u.IsActive = 1 AND u.FloorNo IS NULL
                AND EXISTS (SELECT 1 FROM dbo.PlotMaster pl WHERE pl.ConvertedUnitId = u.Id)),
            'Unassigned'), @uc, 1, 1, 1, SYSDATETIME())
        `);
    }
  }
  // Remove stale buckets for blocks that no longer have any floor-less units.
  for (const BlockId of bucketBlockIds) {
    if (!orphanMap.has(BlockId)) {
      await pool.request().input("bid", sql.Int, BlockId)
        .query("DELETE FROM dbo.CrmProjectAutoSetupFloor WHERE BlockId = @bid AND FloorNo = -1");
    }
  }

  // ── Template backward fill ────────────────────────────────────────────────
  // For each block that has live units but NO active unit-template rows:
  // derive the template from the actual UnitType distribution in UnitMaster
  // (group by UnitType, count rows, average areas) and write it through to
  // both CrmProjectAutoSetupUnitTemplate and BlockUnitTypeSpec.
  // Only runs when the template slot is empty — never overwrites a template
  // the user has already intentionally saved.
  const blocksWithUnits = await pool.request().input("pid", sql.Int, projectId).query(`
    SELECT DISTINCT b.Id AS BlockId
    FROM dbo.BlockMaster b
    JOIN dbo.UnitMaster u ON u.BlockId = b.Id AND u.IsActive = 1
    WHERE b.ProjectId = @pid AND b.IsActive = 1
      AND NOT EXISTS (
        SELECT 1 FROM dbo.CrmProjectAutoSetupUnitTemplate t
        WHERE t.BlockId = b.Id AND t.IsActive = 1
      )
  `);
  for (const { BlockId } of blocksWithUnits.recordset) {
    const typeRows = await pool.request().input("bid", sql.Int, BlockId).query(`
      SELECT
        UnitType,
        MAX(LayoutTypeId) AS LayoutTypeId,
        -- Units-per-floor: total / distinct floors — that is what the template
        -- Count column means. Minimum 1 so the template row is never a no-op.
        GREATEST(1, COUNT(*) / NULLIF(COUNT(DISTINCT FloorNo), 0)) AS Cnt,
        AVG(NULLIF(CarpetAreaSqFt, 0))       AS AvgCarpet,
        AVG(NULLIF(BuiltUpAreaSqFt, 0))      AS AvgBuiltUp,
        AVG(NULLIF(SuperBuiltUpAreaSqFt, 0)) AS AvgSBU,
        AVG(NULLIF(OpenTerraceAreaSqFt, 0))  AS AvgOT,
        AVG(NULLIF(RatePerSqFt, 0))          AS AvgRate
      FROM dbo.UnitMaster
      WHERE BlockId = @bid AND IsActive = 1 AND UnitType IS NOT NULL AND FloorNo IS NOT NULL
      GROUP BY UnitType
      ORDER BY COUNT(*) DESC
    `);
    if (!typeRows.recordset.length) continue;
    let so = 1;
    for (const tr of typeRows.recordset) {
      await pool.request()
        .input("bid",  sql.Int,          BlockId)
        .input("so",   sql.Int,          so++)
        .input("type", sql.NVarChar(50), tr.UnitType)
        .input("lt",   sql.Int,          tr.LayoutTypeId ?? null)
        .input("cnt",  sql.Int,          tr.Cnt)
        .input("ca",   sql.Decimal(18,2), tr.AvgCarpet  ?? null)
        .input("bua",  sql.Decimal(18,2), tr.AvgBuiltUp ?? null)
        .input("sbu",  sql.Decimal(18,2), tr.AvgSBU     ?? null)
        .input("ot",   sql.Decimal(18,2), tr.AvgOT      ?? null)
        .input("rate", sql.Decimal(18,2), tr.AvgRate    ?? null)
        .query(`
          INSERT INTO dbo.CrmProjectAutoSetupUnitTemplate
            (BlockId, SortOrder, UnitType, LayoutTypeId, Count, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, RatePerSqFt, IsActive, CreatedAt)
          VALUES (@bid, @so, @type, @lt, @cnt, @ca, @bua, @sbu, @ot, @rate, 1, SYSDATETIME())
        `);
      // Also write-through to BlockUnitTypeSpec (forward-fill anchor).
      if (tr.AvgCarpet || tr.AvgBuiltUp || tr.AvgSBU || tr.AvgRate) {
        await pool.request()
          .input("bid",  sql.Int,          BlockId)
          .input("ut",   sql.NVarChar(50), tr.UnitType)
          .input("lt",   sql.Int,          tr.LayoutTypeId ?? null)
          .input("ca",   sql.Decimal(18,2), tr.AvgCarpet  ?? null)
          .input("bua",  sql.Decimal(18,2), tr.AvgBuiltUp ?? null)
          .input("sbu",  sql.Decimal(18,2), tr.AvgSBU     ?? null)
          .input("ot",   sql.Decimal(18,2), tr.AvgOT      ?? null)
          .input("rate", sql.Decimal(18,2), tr.AvgRate    ?? null)
          .query(`
            MERGE dbo.BlockUnitTypeSpec AS tgt
            USING (SELECT @bid AS BlockId, @ut AS UnitType) AS src
              ON tgt.BlockId = src.BlockId AND tgt.UnitType = src.UnitType
            WHEN MATCHED AND (tgt.CarpetAreaSqFt IS NULL AND tgt.SuperBuiltUpAreaSqFt IS NULL) THEN
              UPDATE SET CarpetAreaSqFt=@ca, BuiltUpAreaSqFt=@bua, SuperBuiltUpAreaSqFt=@sbu,
                         OpenTerraceAreaSqFt=@ot, BaseRatePerSqFt=@rate,
                         LayoutTypeId=ISNULL(tgt.LayoutTypeId, @lt), UpdatedAt=SYSDATETIME()
            WHEN NOT MATCHED THEN
              INSERT (BlockId, UnitType, LayoutTypeId, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, BaseRatePerSqFt)
              VALUES (@bid, @ut, @lt, @ca, @bua, @sbu, @ot, @rate);
          `);
      }
    }
  }

  // ── Parking template backward fill ───────────────────────────────────────
  // For each block that has live ParkingSlot rows but NO active parking-
  // template rows: derive the template from the actual ParkingType distribution
  // in ParkingSlot (group by type, count). Only runs when the template slot is
  // empty — never overwrites an intentionally saved parking template.
  const blocksWithParking = await pool.request().input("pid", sql.Int, projectId).query(`
    SELECT DISTINCT b.Id AS BlockId
    FROM dbo.BlockMaster b
    JOIN dbo.ParkingSlot ps ON ps.BlockId = b.Id AND ps.IsActive = 1
    WHERE b.ProjectId = @pid AND b.IsActive = 1
      AND NOT EXISTS (
        SELECT 1 FROM dbo.CrmProjectAutoSetupParkingTemplate t
        WHERE t.BlockId = b.Id AND t.IsActive = 1
      )
  `);
  for (const { BlockId } of blocksWithParking.recordset) {
    // Also try blocks that have ParkingMaster pricing but no slots yet.
    const parkingRows = await pool.request().input("bid", sql.Int, BlockId).query(`
      SELECT ParkingType, COUNT(*) AS Cnt
      FROM dbo.ParkingSlot
      WHERE BlockId = @bid AND IsActive = 1 AND ParkingType IS NOT NULL
      GROUP BY ParkingType
      ORDER BY COUNT(*) DESC
    `);
    if (!parkingRows.recordset.length) continue;
    // Pull pricing from ParkingMaster — block-specific wins over project-wide.
    const pmRows = await pool.request().input("bid", sql.Int, BlockId).input("pid", sql.Int, projectId).query(`
      SELECT ParkingType, Charge, GstRate
      FROM dbo.ParkingMaster
      WHERE ProjectId = @pid AND IsActive = 1
        AND (BlockId = @bid OR BlockId IS NULL)
      ORDER BY CASE WHEN BlockId = @bid THEN 0 ELSE 1 END
    `);
    const pricingMap = {};
    for (const pm of pmRows.recordset) {
      if (!pricingMap[pm.ParkingType]) pricingMap[pm.ParkingType] = { Charge: pm.Charge, GstRate: pm.GstRate };
    }
    let so = 1;
    for (const pr of parkingRows.recordset) {
      await pool.request()
        .input("bid",  sql.Int,          BlockId)
        .input("so",   sql.Int,          so++)
        .input("type", sql.NVarChar(50), pr.ParkingType)
        .input("cnt",  sql.Int,          pr.Cnt)
        .query(`
          INSERT INTO dbo.CrmProjectAutoSetupParkingTemplate
            (BlockId, SortOrder, ParkingType, Count, IsActive, CreatedAt)
          VALUES (@bid, @so, @type, @cnt, 1, SYSDATETIME())
        `);
    }
  }

  // ── ParkingMaster backward fill ───────────────────────────────────────────
  // For each block that has ParkingMaster pricing rows but NO parking template
  // yet: build a template from ParkingMaster types (Count = 0 placeholder so
  // the UI shows the types with pricing for the user to fill in slot counts).
  const blocksWithPricingOnly = await pool.request().input("pid", sql.Int, projectId).query(`
    SELECT DISTINCT b.Id AS BlockId
    FROM dbo.BlockMaster b
    JOIN dbo.ParkingMaster pm ON pm.BlockId = b.Id AND pm.ProjectId = b.ProjectId AND pm.IsActive = 1
    WHERE b.ProjectId = @pid AND b.IsActive = 1
      AND NOT EXISTS (
        SELECT 1 FROM dbo.CrmProjectAutoSetupParkingTemplate t
        WHERE t.BlockId = b.Id AND t.IsActive = 1
      )
      AND NOT EXISTS (
        SELECT 1 FROM dbo.ParkingSlot ps WHERE ps.BlockId = b.Id AND ps.IsActive = 1
      )
  `);
  for (const { BlockId } of blocksWithPricingOnly.recordset) {
    const pmRows = await pool.request().input("bid", sql.Int, BlockId).input("pid", sql.Int, projectId).query(`
      SELECT DISTINCT ParkingType FROM dbo.ParkingMaster
      WHERE ProjectId = @pid AND BlockId = @bid AND IsActive = 1
      ORDER BY ParkingType
    `);
    let so = 1;
    for (const pm of pmRows.recordset) {
      await pool.request()
        .input("bid",  sql.Int,          BlockId)
        .input("so",   sql.Int,          so++)
        .input("type", sql.NVarChar(50), pm.ParkingType)
        .query(`
          INSERT INTO dbo.CrmProjectAutoSetupParkingTemplate
            (BlockId, SortOrder, ParkingType, Count, IsActive, CreatedAt)
          VALUES (@bid, @so, @type, 0, 1, SYSDATETIME())
        `);
    }
  }

  // ── Payment plan backward fill ────────────────────────────────────────────
  // For each block that has CrmUnitPaymentPlan entries on its units but NO
  // active CrmBlockPaymentPlan rows: union the unit-level plan IDs and write
  // them up to the block. Only runs when the block slot is empty — never
  // overwrites a block-level assignment the user has already saved.
  const blocksNeedingPlanSync = await pool.request().input("pid", sql.Int, projectId).query(`
    SELECT DISTINCT b.Id AS BlockId
    FROM dbo.BlockMaster b
    JOIN dbo.UnitMaster u ON u.BlockId = b.Id AND u.IsActive = 1
    JOIN dbo.CrmUnitPaymentPlan upp ON upp.UnitId = u.Id AND upp.IsActive = 1
    WHERE b.ProjectId = @pid AND b.IsActive = 1
      AND NOT EXISTS (
        SELECT 1 FROM dbo.CrmBlockPaymentPlan bpp
        WHERE bpp.BlockId = b.Id AND bpp.IsActive = 1
      )
  `);
  for (const { BlockId } of blocksNeedingPlanSync.recordset) {
    const planIds = await pool.request().input("bid", sql.Int, BlockId).query(`
      SELECT DISTINCT upp.PlanId
      FROM dbo.CrmUnitPaymentPlan upp
      JOIN dbo.UnitMaster u ON u.Id = upp.UnitId AND u.IsActive = 1
      WHERE u.BlockId = @bid AND upp.IsActive = 1
    `);
    for (const { PlanId } of planIds.recordset) {
      await pool.request()
        .input("bid", sql.Int, BlockId)
        .input("pid", sql.Int, PlanId)
        .query(`
          MERGE dbo.CrmBlockPaymentPlan AS tgt
          USING (SELECT @bid AS BlockId, @pid AS PlanId) AS src
            ON tgt.BlockId = src.BlockId AND tgt.PlanId = src.PlanId
          WHEN MATCHED THEN UPDATE SET IsActive = 1
          WHEN NOT MATCHED THEN INSERT (BlockId, PlanId, IsActive, CreatedAt) VALUES (src.BlockId, src.PlanId, 1, SYSDATETIME());
        `);
    }
  }
}

// GET /status?projectId= — everything the wizard needs to render/resume at
// the right step: the project, its Blocks (manually-created or wizard-made,
// no distinction), and each Block's Floor scaffold (synced against real
// Units first, so pre-existing structure is always visible).
router.get("/status", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  try {
    const projectId = parseInt(req.query.projectId, 10);
    if (!Number.isFinite(projectId)) return res.status(400).json({ error: "projectId is required" });

    const pool = getPool();
    const project = await getProject(pool, projectId);
    if (!project) return res.status(404).json({ error: "Project not found" });

    // Two tabs (or a refetch) opening the page at once both passed the
    // "not there yet" checks and inserted the same backfilled rows - a floor
    // then counted twice. One sync per project at a time, all-or-nothing.
    {
      const tx = pool.transaction();
      await tx.begin();
      try {
        await tx.request().input("r", sql.NVarChar(100), setupLockName(projectId))
          .query("EXEC sp_getapplock @Resource = @r, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000");
        await syncExistingStructure(tx, projectId);
        await tx.commit();
      } catch (e) {
        try { await tx.rollback(); } catch { /* rolled back */ }
        throw e;
      }
    }

    const blocks = await pool.request().input("pid", sql.Int, projectId).query(`
      SELECT
        b.Id, b.BlockName, b.ProjectTypeId AS OwnTypeId,
        (SELECT COUNT(*) FROM dbo.ParkingSlot ps WHERE ps.BlockId = b.Id AND ps.IsActive = 1) AS ParkingSlotCount,
        (SELECT ISNULL(SUM(sf.Missing), 0) FROM (${parkingShortfallSql("b.Id")}) sf) AS ParkingSlotsToCreate
      FROM dbo.BlockMaster b
      WHERE b.ProjectId = @pid AND b.IsActive = 1
      ORDER BY b.Id
    `);

    const floorKindCol = (await pool.request().query("SELECT COL_LENGTH('dbo.CrmProjectAutoSetupFloor', 'UnitKind') AS c")).recordset[0].c != null;
    const floors = await pool.request().input("pid", sql.Int, projectId).query(`
      SELECT
        f.Id, f.BlockId, f.FloorNo, f.FloorLabel, f.UnitCount, f.HasUnits, f.IsGenerated,
        ${floorKindCol ? "f.UnitKind" : "CAST(NULL AS NVARCHAR(20)) AS UnitKind"},
        (SELECT COUNT(*) FROM dbo.UnitMaster u
         WHERE u.BlockId = f.BlockId AND u.IsActive = 1
           AND (
             (f.FloorNo = -1 AND u.FloorNo IS NULL AND NOT EXISTS (SELECT 1 FROM dbo.CrmConstructedAssetKind lk WHERE lk.Code = u.UnitKind AND lk.IsLand = 1))
             OR
             (f.FloorNo <> -1 AND u.FloorNo = f.FloorNo)
           )
        ) AS GeneratedUnitCount
      FROM dbo.CrmProjectAutoSetupFloor f
      WHERE f.ProjectId = @pid AND f.IsActive = 1
      ORDER BY f.BlockId, f.FloorNo
    `);

    // Auto-derives and persists a Short Name straight onto Project Master's
    // own record the moment a project without one is opened here — this used
    // to block the whole wizard behind a "go set it in Project Master first"
    // message; now it just happens, so it's returned already valid below.
    const shortCode = await ensureProjectShortCode(pool, {
      Id: project.Id, Name: project.Name, ShortName: resolveShortCode(project),
    });

    // Surfaces the exact class of gap that caused the Royal Garden mix-up:
    // real, active Units under this project with no FloorNo at all can't be
    // represented in the per-floor tree (syncExistingStructure above only
    // ever backfills Units that already have one), so they'd otherwise sit
    // invisible here while still showing up in Unit Matrix — returned as a
    // full list (Id + UnitName + BlockName) so the UI can show which units
    // are affected, not just how many. legacyUnitCount kept for back-compat
    // with any other consumer that reads the count directly.
    const legacyUnitsRes = await pool.request().input("pid", sql.Int, projectId).query(`
      SELECT u.Id, u.UnitName, b.BlockName
      FROM dbo.UnitMaster u
      JOIN dbo.BlockMaster b ON b.Id = u.BlockId
      WHERE b.ProjectId = @pid AND b.IsActive = 1 AND u.IsActive = 1 AND u.FloorNo IS NULL AND NOT EXISTS (SELECT 1 FROM dbo.CrmConstructedAssetKind lk WHERE lk.Code = u.UnitKind AND lk.IsLand = 1)
      ORDER BY b.BlockName, u.UnitName
    `);

    // Parking slots whose BlockId IS NULL are visible in the parking matrix
    // but completely invisible to the wizard's per-block totals — the same
    // structural gap as floor-less units, but for parking. parkingSlotMaster.js
    // POST allows BlockId to be optional, so this can accumulate silently.
    // No equivalent of legacyUnitCount existed here before; adding it so the
    // Parking tab can surface the same class of warning.
    const orphanParkingRes = await pool.request().input("pid", sql.Int, projectId).query(`
      SELECT COUNT(*) AS c FROM dbo.ParkingSlot
      WHERE ProjectId = @pid AND IsActive = 1 AND BlockId IS NULL
    `);

    // The effective project type, and each block's own, so the wizard knows
    // whether to render the floor path or the plot path. Resolved server-side
    // rather than left to the client to work out, and returned as FLAGS — the
    // UI must branch on HasFloors, never on the type's name.
    const projectType = await getEffectiveType(pool, { projectId });
    const plotTemplates = await pool.request().input("pid", sql.Int, projectId).query(`
      SELECT t.BlockId, t.PlotCount, t.NumberPrefix, t.StartNumber,
             t.DefaultAreaSqFt, t.DefaultRatePerSqFt, t.DefaultFacing, t.DefaultRoadWidthFt,
             t.IsGenerated,
             (SELECT COUNT(*) FROM dbo.PlotMaster p
               WHERE p.BlockId = t.BlockId AND p.IsActive = 1) AS PlotsCreated
      FROM dbo.CrmProjectAutoSetupPlotTemplate t
      WHERE t.ProjectId = @pid AND t.IsActive = 1
    `);
    const tplByBlock = new Map(plotTemplates.recordset.map((t) => [t.BlockId, t]));
    // Plots entered directly in Plot Master (or imported) have no layout
    // template. Such a block is already laid out: report its real plots as a
    // generated layout, so the wizard neither shows 0 plots nor offers to
    // generate a second set on top of them.
    const plotCounts = await pool.request().input("pid", sql.Int, projectId).query(`
      SELECT BlockId, COUNT(*) AS n FROM dbo.PlotMaster WHERE ProjectId = @pid AND IsActive = 1 GROUP BY BlockId`);
    for (const { BlockId, n } of plotCounts.recordset) {
      if (!tplByBlock.has(BlockId)) {
        tplByBlock.set(BlockId, { BlockId, PlotCount: n, PlotsCreated: n, IsGenerated: true, NumberPrefix: null, StartNumber: null,
          DefaultAreaSqFt: null, DefaultRatePerSqFt: null, DefaultFacing: null, DefaultRoadWidthFt: null, FromPlotMaster: true });
      }
    }

    // Per-block effective type: a mixed township can hold both kinds, so this
    // cannot be answered once for the whole project.
    const blocksOut = [];
    for (const b of blocks.recordset) {
      const bType = await getEffectiveType(pool, { blockId: b.Id, projectId });
      blocksOut.push({
        ...b,
        HasFloors: bType.HasFloors,
        ProjectTypeName: bType.Name,
        ProjectTypeCode: bType.Code,
        PlotTemplate: tplByBlock.get(b.Id) || null,
      });
    }

    res.json({
      project: { Id: project.Id, Name: project.Name, ShortCode: shortCode },
      shortCodeValid: isValidShortCode(shortCode),
      projectType,
      legacyUnitCount: legacyUnitsRes.recordset.length,
      legacyUnits: legacyUnitsRes.recordset,
      orphanParkingSlotCount: orphanParkingRes.recordset[0].c,
      blocks: blocksOut,
      floors: floors.recordset,
    });
  } catch (e) {
    console.error("[crm-project-auto-setup] GET /status error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /blocks — Step 1's "OK". Bulk-creates every Block in one transaction.
// Names are always sent final by the frontend (it pre-fills them from the
// chosen Alphabetical/Numeric/Custom scheme and lets the user edit any of
// them before submit) — this route just validates and persists them.
router.post("/blocks", requirePageRight("crm-auto-project-setup", "create"), async (req, res) => {
  const pool = getPool();
  const createdBy = req.user?.userId || null;
  try {
    const projectId = parseInt(req.body.ProjectId, 10);
    const names = Array.isArray(req.body.Names) ? req.body.Names.map((n) => String(n || "").trim()) : [];
    if (!Number.isFinite(projectId)) return res.status(400).json({ error: "ProjectId is required" });
    if (!names.length || names.length > 100) return res.status(400).json({ error: "Provide between 1 and 100 block names" });
    if (names.some((n) => !n)) return res.status(400).json({ error: "Every block name is required" });
    const lower = names.map((n) => n.toLowerCase());
    if (new Set(lower).size !== lower.length) return res.status(400).json({ error: "Block names must be unique" });

    const project = await getProject(pool, projectId);
    if (!project) return res.status(404).json({ error: "Project not found" });

    // Auto-derives one if missing rather than blocking — see
    // ensureProjectShortCode. It's what becomes the first segment of every
    // generated unit name (RYG/A/1001), so it always exists by this point.
    await ensureProjectShortCode(pool, { Id: project.Id, Name: project.Name, ShortName: resolveShortCode(project) });

    // No longer refuses on a project with pre-existing manually-created
    // Blocks — this just adds more Blocks alongside whatever's already
    // there, guarded by the same name-collision check as Block Master
    // itself. (See syncExistingStructure in GET /status for how existing
    // Blocks/Units become visible to the wizard in the first place.)
    const created = await inSetupLock(pool, projectId, async (tx) => {
      const existing = await tx.request().input("pid", sql.Int, projectId)
        .query("SELECT BlockName FROM dbo.BlockMaster WHERE ProjectId = @pid AND IsActive = 1");
      const existingLower = new Set(existing.recordset.map((r) => String(r.BlockName).toLowerCase()));
      const collision = names.find((n) => existingLower.has(n.toLowerCase()));
      if (collision) throw httpError(409, `Block "${collision}" already exists in this Project.`);
      const rows = [];
      for (const name of names) {
        const result = await tx.request()
          .input("pid", sql.Int, projectId)
          .input("name", sql.NVarChar(100), name)
          .input("cb", sql.Int, createdBy)
          .query(`
            INSERT INTO dbo.BlockMaster (ProjectId, BlockName, IsActive, CreatedBy, CreatedAt)
            OUTPUT INSERTED.Id, INSERTED.BlockName
            VALUES (@pid, @name, 1, @cb, SYSDATETIME())
          `);
        rows.push(result.recordset[0]);
      }
      return rows;
    });
    await bumpCacheVersion("block-master");
    await bumpFlatMasterCaches();
    res.status(201).json({ blocks: created });
  } catch (e) {
    sendSetupError(res, e, "POST /blocks", "A block with that name already exists in this project.");
  }
});

// PUT /blocks/:id — rename a Block without leaving this page. Thin wrapper
// around the same update Block Master's own PUT does; duplicate-name guard
// matches it too.
router.put("/blocks/:id", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const pool = getPool();
  const updatedBy = req.user?.userId || null;
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const name = String(req.body.BlockName || "").trim();
    if (!name) return res.status(400).json({ error: "BlockName is required" });

    const existing = await pool.request().input("id", sql.Int, id)
      .query("SELECT Id, ProjectId FROM dbo.BlockMaster WHERE Id = @id AND IsActive = 1");
    if (!existing.recordset.length) return res.status(404).json({ error: "Block not found" });
    const { ProjectId } = existing.recordset[0];

    await inSetupLock(pool, ProjectId, async (tx) => {
      const dupe = await tx.request().input("id", sql.Int, id).input("pid", sql.Int, ProjectId).input("name", sql.NVarChar(100), name)
        .query("SELECT Id FROM dbo.BlockMaster WHERE ProjectId = @pid AND BlockName = @name AND Id <> @id AND IsActive = 1");
      if (dupe.recordset.length) throw httpError(409, `Block "${name}" already exists in this Project.`);
      const upd = await tx.request().input("id", sql.Int, id).input("name", sql.NVarChar(100), name).input("ub", sql.Int, updatedBy)
        .query("UPDATE dbo.BlockMaster SET BlockName = @name, UpdatedBy = @ub, UpdatedAt = SYSDATETIME() WHERE Id = @id AND IsActive = 1");
      if (!upd.rowsAffected[0]) throw httpError(404, "Block not found — it may have just been deleted.");
    });
    await bumpCacheVersion("block-master");
    await bumpFlatMasterCaches();
    res.json({ message: "Block renamed", Id: id, BlockName: name });
  } catch (e) {
    sendSetupError(res, e, "PUT /blocks/:id", "A block with that name already exists in this project.");
  }
});

// DELETE /blocks/:id — refuses via the shared, hierarchy-wide lock check
// (getBlockLockReason: any active Unit or Parking Slot under it, booked or
// not). Once clear, also soft-deletes this Block's own
// CrmProjectAutoSetupFloor scaffold rows in the same transaction — they're
// this Block's children in that table and would otherwise dangle, pointing
// at a now-inactive Block, once it's gone.
router.delete("/blocks/:id", requirePageRight("crm-auto-project-setup", "delete"), async (req, res) => {
  const pool = getPool();
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const existing = await pool.request().input("id", sql.Int, id)
      .query("SELECT Id, BlockName, ProjectId FROM dbo.BlockMaster WHERE Id = @id AND IsActive = 1");
    if (!existing.recordset.length) return res.status(404).json({ error: "Block not found" });
    const { BlockName, ProjectId } = existing.recordset[0];

    // The checks run inside the lock, so no unit or slot can be added between
    // "nothing under it" and the delete.
    await inSetupLock(pool, ProjectId, async (tx) => {
      const lockReason = await getBlockLockReason(tx, id);
      if (lockReason) throw httpError(409, `Block "${BlockName}" ${lockReason} and cannot be deleted. Delete its Units/Parking Slots first.`);
      // No units or slots under it: the block's own setup rows go with it — its
      // parking mix, unit mix and plot layout, and its parking rates that no
      // allotment ever used. Saving a parking mix creates those rates, so
      // without this a block could never be deleted here once its mix was saved.
      await tx.request().input("bid", sql.Int, id).query(`
        DELETE pm FROM dbo.ParkingMaster pm
        WHERE pm.BlockId = @bid AND NOT EXISTS (SELECT 1 FROM dbo.CrmParkingAllotment pa WHERE pa.ParkingMasterId = pm.Id);
        DELETE FROM dbo.CrmProjectAutoSetupParkingTemplate WHERE BlockId = @bid;
        DELETE FROM dbo.CrmProjectAutoSetupUnitTemplate WHERE BlockId = @bid;
        IF OBJECT_ID('dbo.CrmProjectAutoSetupPlotTemplate') IS NOT NULL DELETE FROM dbo.CrmProjectAutoSetupPlotTemplate WHERE BlockId = @bid;
      `);
      // Real, permanent removal — dbo.BlockMaster is the target of real SQL
      // Server FK constraints (see blockMaster.js's own DELETE route for the
      // full list), so a hard delete still has to check for those regardless
      // of the business-lock check above already passing.
      const hardBlockers = await getBlockHardDeleteBlockers(tx, id);
      if (hardBlockers) throw httpError(409, `Block "${BlockName}" ${hardBlockers}.`);
      await removeOverridesFor(tx, { blockId: id });
      await tx.request().input("id", sql.Int, id).query("DELETE FROM dbo.DprLayoutDrawing WHERE BlockId = @id AND ScopeLevel IN ('block', 'floor')");
      await tx.request().input("id", sql.Int, id).query("DELETE FROM dbo.BlockMaster WHERE Id = @id");
      await tx.request().input("bid", sql.Int, id).query("DELETE FROM dbo.CrmProjectAutoSetupFloor WHERE BlockId = @bid");
    });
    await bumpCacheVersion("block-master");
    await bumpFlatMasterCaches();
    res.json({ message: `Block "${BlockName}" deleted` });
  } catch (e) {
    sendSetupError(res, e, "DELETE /blocks/:id");
  }
});

// ── Floor stack: typical floor + per-floor "Own mix" (migration 530) ─────────
const mixReady = async (pool) =>
  (await pool.request().query("SELECT CASE WHEN OBJECT_ID('dbo.CrmProjectAutoSetupFloorMix') IS NULL THEN 0 ELSE 1 END AS ok")).recordset[0].ok === 1;

// Keeps every not-yet-generated floor's UnitCount equal to what it will hold:
// its own mix if it has one, else the block's typical floor. Replaces the old
// separate "Apply to Floors" step, so counts are never stale.
async function syncFloorCounts(pool, blockId, updatedBy = null) {
  const typical = (await pool.request().input("bid", sql.Int, blockId)
    .query("SELECT ISNULL(SUM(Count), 0) AS n FROM dbo.CrmProjectAutoSetupUnitTemplate WHERE BlockId = @bid AND IsActive = 1")).recordset[0].n;
  const hasMix = await mixReady(pool);
  await pool.request().input("bid", sql.Int, blockId).input("typ", sql.Int, typical).input("ub", sql.Int, updatedBy).query(`
    UPDATE f SET
      UnitCount = CASE WHEN f.HasUnits = 0 THEN 0
                       ${hasMix ? "WHEN m.n IS NOT NULL THEN m.n" : ""}
                       ELSE @typ END,
      UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
    FROM dbo.CrmProjectAutoSetupFloor f
    ${hasMix ? "OUTER APPLY (SELECT SUM(x.Count) AS n FROM dbo.CrmProjectAutoSetupFloorMix x WHERE x.FloorId = f.Id AND x.IsActive = 1) m" : ""}
    WHERE f.BlockId = @bid AND f.IsActive = 1 AND f.IsGenerated = 0`);
}

// Validates mix rows (typical or own): each is a BHK layout with rooms defined,
// or a unit kind the block's project type sells. Normalises in place.
async function normaliseMixItems(pool, { projectId, blockId }, items) {
  const allowed = await require("../services/unitKind").allowedKinds(pool, { projectId, blockId });
  for (const it of items) {
    const count = parseInt(it.Count, 10);
    if (!Number.isFinite(count) || count < 1 || count > 100) throw new LayoutValidationError("Each row needs a count between 1 and 100");
    it.Count = count;
    if (it.UnitKind) {
      const k = allowed.find((x) => x.Code === String(it.UnitKind).toUpperCase());
      if (!k) throw new LayoutValidationError(`"${it.UnitKind}" isn't a unit kind this block's type sells.`);
      it.UnitKind = k.Code; it.UnitType = k.Name; it.LayoutTypeId = null;
      continue;
    }
    if (!String(it.UnitType || "").trim() && !it.LayoutTypeId) throw new LayoutValidationError("Each row needs a unit type");
    if (!allowed.some((k) => !k.IsCommercial)) throw new LayoutValidationError(`This block's type sells no residential units — "${it.UnitType}" can't be used; pick a commercial kind.`);
    const resolved = await resolveUnitTypeInput(pool, { LayoutTypeId: it.LayoutTypeId, UnitType: String(it.UnitType || "").trim() }, { requireComposition: true });
    it.UnitType = resolved.unitType; it.LayoutTypeId = resolved.layoutTypeId; it.UnitKind = null;
  }
}
const mixNum = (v) => (v === undefined || v === null || v === "" ? null : parseFloat(v));

// GET /blocks/:id/stack — the block as a building: typical floor + each floor
// (top first) with its own mix when it has one.
router.get("/blocks/:id/stack", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const blockId = parseId(req.params.id);
    if (blockId === null) return res.status(400).json({ error: "Invalid id" });
    const kindCol = (await pool.request().query("SELECT COL_LENGTH('dbo.CrmProjectAutoSetupUnitTemplate', 'UnitKind') AS c")).recordset[0].c != null;
    const typical = (await pool.request().input("bid", sql.Int, blockId).query(`
      SELECT UnitType, LayoutTypeId, ${kindCol ? "UnitKind" : "CAST(NULL AS NVARCHAR(20)) AS UnitKind"}, Count,
             CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, RatePerSqFt
      FROM dbo.CrmProjectAutoSetupUnitTemplate WHERE BlockId = @bid AND IsActive = 1 ORDER BY SortOrder`)).recordset;
    const floors = (await pool.request().input("bid", sql.Int, blockId).query(`
      SELECT f.Id, f.FloorNo, f.FloorLabel, f.HasUnits, f.IsGenerated, f.UnitCount,
        (SELECT COUNT(*) FROM dbo.UnitMaster u WHERE u.BlockId = f.BlockId AND u.IsActive = 1 AND u.FloorNo = f.FloorNo) AS GeneratedUnitCount
      FROM dbo.CrmProjectAutoSetupFloor f WHERE f.BlockId = @bid AND f.IsActive = 1 AND f.FloorNo >= 0
      ORDER BY f.FloorNo DESC`)).recordset;
    const ready = await mixReady(pool);
    const own = ready ? (await pool.request().input("bid", sql.Int, blockId).query(`
      SELECT x.FloorId, x.UnitType, x.LayoutTypeId, x.UnitKind, x.Count, x.CarpetAreaSqFt, x.BuiltUpAreaSqFt, x.SuperBuiltUpAreaSqFt, x.OpenTerraceAreaSqFt, x.RatePerSqFt
      FROM dbo.CrmProjectAutoSetupFloorMix x JOIN dbo.CrmProjectAutoSetupFloor f ON f.Id = x.FloorId
      WHERE f.BlockId = @bid AND x.IsActive = 1 ORDER BY x.SortOrder`)).recordset : [];
    const planIds = (await pool.request().input("bid", sql.Int, blockId)
      .query("SELECT PlanId FROM dbo.CrmBlockPaymentPlan WHERE BlockId = @bid AND IsActive = 1")).recordset.map((r) => r.PlanId);
    res.json({
      mixReady: ready,
      paymentPlanIds: planIds,
      typical,
      floors: floors.map((f) => ({ ...f, ownMix: own.some((o) => o.FloorId === f.Id) ? own.filter((o) => o.FloorId === f.Id) : null })),
    });
  } catch (e) {
    console.error("[auto-setup] GET stack:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /floors/:id/mix { Items | null } — a floor's own mix; null = back to the typical floor.
router.put("/floors/:id/mix", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const pool = getPool();
  try {
    if (!(await mixReady(pool))) return res.status(409).json({ error: "Own floor mixes need database migration 530 — run the migrations and reload." });
    const floorId = parseId(req.params.id);
    if (floorId === null) return res.status(400).json({ error: "Invalid id" });
    const fl = (await pool.request().input("id", sql.Int, floorId)
      .query("SELECT f.Id, f.BlockId, f.IsGenerated, b.ProjectId FROM dbo.CrmProjectAutoSetupFloor f JOIN dbo.BlockMaster b ON b.Id = f.BlockId WHERE f.Id = @id AND f.IsActive = 1")).recordset[0];
    if (!fl) return res.status(404).json({ error: "Floor not found" });
    if (fl.IsGenerated) return res.status(409).json({ error: "This floor's units are already generated — edit them in Unit Master." });
    const items = Array.isArray(req.body.Items) ? req.body.Items : null;
    if (items) {
      if (!items.length) return res.status(400).json({ error: "Add at least one row, or switch the floor back to the typical floor" });
      await normaliseMixItems(pool, { projectId: fl.ProjectId, blockId: fl.BlockId }, items);
    }
    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request().input("id", sql.Int, floorId)
        .query("UPDATE dbo.CrmProjectAutoSetupFloorMix SET IsActive = 0, UpdatedAt = SYSDATETIME() WHERE FloorId = @id AND IsActive = 1");
      for (let i = 0; items && i < items.length; i++) {
        const it = items[i];
        await tx.request().input("f", sql.Int, floorId).input("s", sql.Int, i + 1)
          .input("ut", sql.NVarChar(50), it.UnitType || null).input("lt", sql.Int, it.LayoutTypeId ?? null).input("k", sql.NVarChar(20), it.UnitKind || null)
          .input("c", sql.Int, it.Count).input("ca", sql.Decimal(18, 2), mixNum(it.CarpetAreaSqFt)).input("bu", sql.Decimal(18, 2), mixNum(it.BuiltUpAreaSqFt))
          .input("sb", sql.Decimal(18, 2), mixNum(it.SuperBuiltUpAreaSqFt)).input("ot", sql.Decimal(18, 2), mixNum(it.OpenTerraceAreaSqFt)).input("r", sql.Decimal(18, 2), mixNum(it.RatePerSqFt))
          .input("by", sql.Int, req.user?.userId || null)
          .query(`INSERT INTO dbo.CrmProjectAutoSetupFloorMix (FloorId, SortOrder, UnitType, LayoutTypeId, UnitKind, Count, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, RatePerSqFt, CreatedBy)
                  VALUES (@f, @s, @ut, @lt, @k, @c, @ca, @bu, @sb, @ot, @r, @by)`);
      }
      // A floor given its own mix obviously has units.
      if (items) await tx.request().input("id", sql.Int, floorId).query("UPDATE dbo.CrmProjectAutoSetupFloor SET HasUnits = 1 WHERE Id = @id");
      // The mix now decides each unit's kind — drop any older whole-floor kind.
      if ((await tx.request().query("SELECT COL_LENGTH('dbo.CrmProjectAutoSetupFloor', 'UnitKind') AS c")).recordset[0].c != null) {
        await tx.request().input("id", sql.Int, floorId).query("UPDATE dbo.CrmProjectAutoSetupFloor SET UnitKind = NULL WHERE Id = @id");
      }
      await tx.commit();
    } catch (e) { try { await tx.rollback(); } catch (_) { /* ignore */ } throw e; }
    await syncFloorCounts(pool, fl.BlockId, req.user?.userId || null);
    await bumpFlatMasterCaches();
    res.json({ success: true });
  } catch (e) {
    if (e instanceof LayoutValidationError) return res.status(400).json({ error: e.message });
    console.error("[auto-setup] PUT floor mix:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// A floor's own mix, expanded like getBlockUnitSequence; [] when it follows the typical floor.
async function getFloorUnitSequence(pool, floorId) {
  if (!(await mixReady(pool))) return [];
  const rows = await pool.request().input("f", sql.Int, floorId).query(`
    SELECT UnitType, LayoutTypeId, UnitKind, Count, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, RatePerSqFt
    FROM dbo.CrmProjectAutoSetupFloorMix WHERE FloorId = @f AND IsActive = 1 ORDER BY SortOrder`);
  const seq = [];
  for (const r of rows.recordset) for (let i = 0; i < r.Count; i++) {
    seq.push({ UnitKind: r.UnitKind || null, UnitType: r.UnitKind ? null : r.UnitType, LayoutTypeId: r.UnitKind ? null : r.LayoutTypeId,
      AreaSqFt: r.SuperBuiltUpAreaSqFt, CarpetAreaSqFt: r.CarpetAreaSqFt, BuiltUpAreaSqFt: r.BuiltUpAreaSqFt,
      SuperBuiltUpAreaSqFt: r.SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt: r.OpenTerraceAreaSqFt, RatePerSqFt: r.RatePerSqFt });
  }
  return seq;
}

// GET /blocks/:id/unit-template — the Block's "typical floor" unit mix
// (e.g. 2x 2BHK + 2x 3BHK), in SortOrder, plus the computed total. Empty
// array for a block that hasn't set one up yet — generate-units falls back
// to today's behavior (UnitType left NULL) in that case.
router.get("/blocks/:id/unit-template", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  const pool = getPool();
  try {
    const blockId = parseId(req.params.id);
    if (blockId === null) return res.status(400).json({ error: "Invalid id" });
    const tplKindCol = (await pool.request().query("SELECT COL_LENGTH('dbo.CrmProjectAutoSetupUnitTemplate', 'UnitKind') AS c")).recordset[0].c != null;
    const items = await pool.request().input("bid", sql.Int, blockId).query(`
      SELECT Id, SortOrder, UnitType, LayoutTypeId, Count, AreaSqFt,
             ${tplKindCol ? "UnitKind" : "CAST(NULL AS NVARCHAR(20)) AS UnitKind"},
             CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, RatePerSqFt
      FROM dbo.CrmProjectAutoSetupUnitTemplate
      WHERE BlockId = @bid AND IsActive = 1
      ORDER BY SortOrder
    `);
    const planRows = await pool.request().input("bid", sql.Int, blockId)
      .query("SELECT PlanId FROM dbo.CrmBlockPaymentPlan WHERE BlockId = @bid AND IsActive = 1");
    const total = items.recordset.reduce((s, r) => s + r.Count, 0);
    res.json({ items: items.recordset, total, paymentPlanIds: planRows.recordset.map((r) => r.PlanId) });
  } catch (e) {
    console.error("[crm-project-auto-setup] GET /blocks/:id/unit-template error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /blocks/:id/unit-template — replaces the block's whole template in
// one transaction (deactivate-then-reinsert, same pattern as
// unitMaster.js's syncUnitPaymentPlanTags) — simpler and safer than trying
// to diff/patch individual rows for what's always a short, fully-replaced
// list edited as a unit in the UI.
router.put("/blocks/:id/unit-template", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const pool = getPool();
  const updatedBy = req.user?.userId || null;
  try {
    const blockId = parseId(req.params.id);
    if (blockId === null) return res.status(400).json({ error: "Invalid id" });
    const items = Array.isArray(req.body.Items) ? req.body.Items : [];
    if (!items.length) return res.status(400).json({ error: "At least one Unit Type row is required" });
    for (const it of items) {
      const count = parseInt(it.Count, 10);
      if (!String(it.UnitType || "").trim()) return res.status(400).json({ error: "Every row needs a Unit Type" });
      if (!Number.isFinite(count) || count < 1 || count > 100) return res.status(400).json({ error: "Count must be between 1 and 100" });
    }
    const requestedPlanIds = Array.isArray(req.body.PaymentPlanIds)
      ? req.body.PaymentPlanIds.map((x) => parseInt(x, 10)).filter(Number.isFinite)
      : [];

    const block = await pool.request().input("id", sql.Int, blockId)
      .query("SELECT Id, ProjectId FROM dbo.BlockMaster WHERE Id = @id AND IsActive = 1");
    if (!block.recordset.length) return res.status(404).json({ error: "Block not found" });
    const projectId = block.recordset[0].ProjectId;

    // Every row's Unit Type must be a Unit Composition layout type with its
    // rooms defined (that's what the generated units' rooms are built
    // from). A type this block's template ALREADY uses may stay even if its
    // layout isn't defined yet, so re-saving an older template never fails
    // over a row nobody touched. Each row's UnitType is normalized to the
    // layout's own Label and its LayoutTypeId stored alongside.
    const currentRows = await pool.request().input("bid", sql.Int, blockId)
      .query("SELECT UnitType, LayoutTypeId FROM dbo.CrmProjectAutoSetupUnitTemplate WHERE BlockId = @bid AND IsActive = 1");
    const keepLayoutIds = currentRows.recordset.map((r) => r.LayoutTypeId).filter(Boolean);
    const keepTexts = new Set(currentRows.recordset.filter((r) => !r.LayoutTypeId).map((r) => String(r.UnitType || "").trim()));
    // A row may be a unit kind (Shop, Office…) the project type sells,
    // instead of a BHK layout — such units get no layout or rooms.
    const tplKindCol = (await pool.request().query("SELECT COL_LENGTH('dbo.CrmProjectAutoSetupUnitTemplate', 'UnitKind') AS c")).recordset[0].c != null;
    const allowed = await require("../services/unitKind").allowedKinds(pool, { projectId, blockId });
    for (const it of items) {
      if (it.UnitKind) {
        if (!tplKindCol) return res.status(409).json({ error: "Shops / offices in the unit mix need database migration 529 — run the migrations and reload." });
        const k = allowed.find((x) => x.Code === String(it.UnitKind).toUpperCase());
        if (!k) return res.status(400).json({ error: `"${it.UnitKind}" isn't a unit kind this project's type sells.` });
        it.UnitKind = k.Code; it.UnitType = k.Name; it.LayoutTypeId = null;
        continue;
      }
      if (!allowed.some((k) => !k.IsCommercial)) {
        return res.status(400).json({ error: `This block's type sells no residential units — "${it.UnitType}" can't be used; pick a commercial kind.` });
      }
      const text = String(it.UnitType || "").trim();
      const resolved = await resolveUnitTypeInput(
        pool,
        { LayoutTypeId: it.LayoutTypeId, UnitType: text },
        { requireComposition: true, keepLayoutIds, keepText: keepTexts.has(text) ? text : null },
      );
      it.UnitType = resolved.unitType;
      it.LayoutTypeId = resolved.layoutTypeId;
    }

    // Checked before anything is written - it used to run after the template
    // was saved, so a refused plan left the template changed anyway.
    if (requestedPlanIds.length) {
      const applicable = await getApplicablePaymentPlans(pool, { projectId });
      const applicableIds = new Set(applicable.map((p) => p.Id));
      if (requestedPlanIds.some((pid) => !applicableIds.has(pid))) return res.status(400).json({ error: "One or more selected Payment Plans are not applicable to this Block." });
    }

    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request().input("bid", sql.Int, blockId)
        .query("UPDATE dbo.CrmProjectAutoSetupUnitTemplate SET IsActive = 0, UpdatedAt = SYSDATETIME() WHERE BlockId = @bid AND IsActive = 1");
      for (let i = 0; i < items.length; i++) {
        await tx.request()
          .input("bid", sql.Int, blockId)
          .input("so", sql.Int, i + 1)
          .input("type", sql.NVarChar(50), String(items[i].UnitType).trim())
          .input("lt", sql.Int, items[i].LayoutTypeId ?? null)
          .input("count", sql.Int, parseInt(items[i].Count, 10))
          .input("area", sql.Decimal(18, 2), items[i].AreaSqFt != null && items[i].AreaSqFt !== "" ? parseFloat(items[i].AreaSqFt) : null)
          .input("carpetArea", sql.Decimal(18, 2), items[i].CarpetAreaSqFt != null && items[i].CarpetAreaSqFt !== "" ? parseFloat(items[i].CarpetAreaSqFt) : null)
          .input("builtUpArea", sql.Decimal(18, 2), items[i].BuiltUpAreaSqFt != null && items[i].BuiltUpAreaSqFt !== "" ? parseFloat(items[i].BuiltUpAreaSqFt) : null)
          .input("superBuiltUpArea", sql.Decimal(18, 2), items[i].SuperBuiltUpAreaSqFt != null && items[i].SuperBuiltUpAreaSqFt !== "" ? parseFloat(items[i].SuperBuiltUpAreaSqFt) : null)
          .input("openTerraceArea", sql.Decimal(18, 2), items[i].OpenTerraceAreaSqFt != null && items[i].OpenTerraceAreaSqFt !== "" ? parseFloat(items[i].OpenTerraceAreaSqFt) : null)
          .input("rate", sql.Decimal(18, 2), items[i].RatePerSqFt != null && items[i].RatePerSqFt !== "" ? parseFloat(items[i].RatePerSqFt) : null)
          .input("cb", sql.Int, updatedBy)
          .input("kind", sql.NVarChar(20), items[i].UnitKind || null)
          .query(`
            INSERT INTO dbo.CrmProjectAutoSetupUnitTemplate
              (BlockId, SortOrder, UnitType, LayoutTypeId, Count, AreaSqFt, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, RatePerSqFt, IsActive, CreatedBy, CreatedAt${tplKindCol ? ", UnitKind" : ""})
            VALUES (@bid, @so, @type, @lt, @count, @area, @carpetArea, @builtUpArea, @superBuiltUpArea, @openTerraceArea, @rate, 1, @cb, SYSDATETIME()${tplKindCol ? ", @kind" : ""})
          `);
      }
      await tx.commit();
    } catch (e) {
      await tx.rollback();
      throw e;
    }

    // Write-through to BlockUnitTypeSpec so Unit Master inherits these areas
    // automatically for any new unit of this type in this block.
    // MERGE ensures we upsert (update if exists, insert if not) without wiping
    // unrelated rows for other unit types in the same block.
    for (const item of items) {
      if (item.UnitKind) continue; // BHK area spec only
      const carpetArea  = item.CarpetAreaSqFt  != null && item.CarpetAreaSqFt  !== "" ? parseFloat(item.CarpetAreaSqFt)  : null;
      const builtUpArea = item.BuiltUpAreaSqFt != null && item.BuiltUpAreaSqFt !== "" ? parseFloat(item.BuiltUpAreaSqFt) : null;
      const sbuArea     = item.SuperBuiltUpAreaSqFt != null && item.SuperBuiltUpAreaSqFt !== "" ? parseFloat(item.SuperBuiltUpAreaSqFt) : null;
      const openTerrace = item.OpenTerraceAreaSqFt  != null && item.OpenTerraceAreaSqFt  !== "" ? parseFloat(item.OpenTerraceAreaSqFt)  : null;
      const baseRate    = item.RatePerSqFt != null && item.RatePerSqFt !== "" ? parseFloat(item.RatePerSqFt) : null;
      if (!sbuArea && !carpetArea && !builtUpArea && !baseRate) continue;
      await pool.request()
        .input("bid",  sql.Int,          blockId)
        .input("ut",   sql.NVarChar(50), String(item.UnitType).trim())
        .input("lt",   sql.Int,          item.LayoutTypeId ?? null)
        .input("ca",   sql.Decimal(18,2), carpetArea)
        .input("bua",  sql.Decimal(18,2), builtUpArea)
        .input("sbu",  sql.Decimal(18,2), sbuArea)
        .input("ot",   sql.Decimal(18,2), openTerrace)
        .input("rate", sql.Decimal(18,2), baseRate)
        .query(`
          MERGE dbo.BlockUnitTypeSpec AS tgt
          USING (SELECT @bid AS BlockId, @ut AS UnitType) AS src
            ON tgt.BlockId = src.BlockId AND tgt.UnitType = src.UnitType
          WHEN MATCHED THEN
            UPDATE SET
              CarpetAreaSqFt       = @ca,
              BuiltUpAreaSqFt      = @bua,
              SuperBuiltUpAreaSqFt = @sbu,
              OpenTerraceAreaSqFt  = @ot,
              BaseRatePerSqFt      = @rate,
              LayoutTypeId         = ISNULL(@lt, tgt.LayoutTypeId),
              UpdatedAt            = SYSDATETIME()
          WHEN NOT MATCHED THEN
            INSERT (BlockId, UnitType, LayoutTypeId, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, BaseRatePerSqFt)
            VALUES (@bid, @ut, @lt, @ca, @bua, @sbu, @ot, @rate);
        `);
    }

    // Validate and sync block-level payment plan tags if provided.
    if (requestedPlanIds.length) {
      await syncBlockPaymentPlanTags(pool, blockId, requestedPlanIds);
    } else if (req.body.PaymentPlanIds !== undefined) {
      // Explicit empty array = clear all plan tags for this block.
      await syncBlockPaymentPlanTags(pool, blockId, []);
    }

    const total = items.reduce((s, it) => s + parseInt(it.Count, 10), 0);
    await syncFloorCounts(pool, blockId, updatedBy);
    res.json({ message: "Template saved", total });
  } catch (e) {
    if (e instanceof LayoutValidationError) return res.status(400).json({ error: e.message });
    console.error("[crm-project-auto-setup] PUT /blocks/:id/unit-template error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /blocks/:id/unit-template/apply — applies this Block's own template
// total onto every one of its own non-generated, HasUnits=1 floors — the
// per-Block equivalent of the project-wide PUT /floors/bulk-apply (still
// left in place, just unused by this page's UI now that templates are
// scoped per Block instead of one global count).
router.post("/blocks/:id/unit-template/apply", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const pool = getPool();
  const updatedBy = req.user?.userId || null;
  try {
    const blockId = parseId(req.params.id);
    if (blockId === null) return res.status(400).json({ error: "Invalid id" });
    const totalRes = await pool.request().input("bid", sql.Int, blockId)
      .query("SELECT ISNULL(SUM(Count), 0) AS total FROM dbo.CrmProjectAutoSetupUnitTemplate WHERE BlockId = @bid AND IsActive = 1");
    const total = totalRes.recordset[0].total;
    if (!total) return res.status(400).json({ error: "Save a Unit Type template for this block first" });

    await syncFloorCounts(pool, blockId, updatedBy);
    res.json({ message: "Applied to this block's floors", total });
  } catch (e) {
    console.error("[crm-project-auto-setup] POST /blocks/:id/unit-template/apply error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /blocks/:id/parking-template — the Block's Parking mix (e.g. 10x Open
// + 5x Covered) joined with ParkingMaster pricing (Charge + GstRate) so the
// UI can show and edit both in one place. Pricing comes from ParkingMaster
// keyed by ProjectId + BlockId + ParkingType — block-specific rate wins
// over project-wide rate, same precedence the booking flow uses.
router.get("/blocks/:id/parking-template", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  const pool = getPool();
  try {
    const blockId = parseId(req.params.id);
    if (blockId === null) return res.status(400).json({ error: "Invalid id" });
    const blockRow = await pool.request().input("bid", sql.Int, blockId)
      .query("SELECT ProjectId FROM dbo.BlockMaster WHERE Id = @bid AND IsActive = 1");
    const projectId = blockRow.recordset[0]?.ProjectId ?? null;

    const items = await pool.request().input("bid", sql.Int, blockId).query(`
      SELECT t.Id, t.SortOrder, t.ParkingType, t.Count
      FROM dbo.CrmProjectAutoSetupParkingTemplate t
      WHERE t.BlockId = @bid AND t.IsActive = 1
      ORDER BY t.SortOrder
    `);

    // Fetch pricing from ParkingMaster — block-specific wins over project-wide.
    let pricingMap = {};
    if (projectId) {
      const pm = await pool.request()
        .input("pid", sql.Int, projectId)
        .input("bid", sql.Int, blockId)
        .query(`
          SELECT ParkingType, Charge, GstRate
          FROM dbo.ParkingMaster
          WHERE ProjectId = @pid AND IsActive = 1
            AND (BlockId = @bid OR BlockId IS NULL)
          ORDER BY CASE WHEN BlockId = @bid THEN 0 ELSE 1 END
        `);
      // Block-specific wins — first-seen per type.
      for (const row of pm.recordset) {
        if (!pricingMap[row.ParkingType]) {
          pricingMap[row.ParkingType] = { Charge: row.Charge, GstRate: row.GstRate };
        }
      }
    }

    const merged = items.recordset.map((it) => ({
      ...it,
      Charge: pricingMap[it.ParkingType]?.Charge ?? null,
      GstRate: pricingMap[it.ParkingType]?.GstRate ?? null,
    }));

    const total = items.recordset.reduce((s, r) => s + r.Count, 0);
    res.json({ items: merged, total, projectId });
  } catch (e) {
    console.error("[crm-project-auto-setup] GET /blocks/:id/parking-template error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /blocks/:id/parking-template — replaces the block's whole Parking
// template and forward-fills ParkingMaster pricing (Charge + GstRate) per type.
// Items accept optional Charge + GstRate — when present and non-empty the
// ParkingMaster row for this ProjectId + BlockId + ParkingType is upserted.
router.put("/blocks/:id/parking-template", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const pool = getPool();
  const updatedBy = req.user?.userId || null;
  try {
    const blockId = parseId(req.params.id);
    if (blockId === null) return res.status(400).json({ error: "Invalid id" });
    const items = Array.isArray(req.body.Items) ? req.body.Items : [];
    if (!items.length) return res.status(400).json({ error: "At least one Parking Type row is required" });
    for (const it of items) {
      const count = parseInt(it.Count, 10);
      if (!PARKING_TYPES.includes(it.ParkingType)) {
        return res.status(400).json({ error: `Invalid Parking Type. Must be: ${PARKING_TYPES.join(", ")}` });
      }
      if (!Number.isFinite(count) || count < 1 || count > 500) return res.status(400).json({ error: "Count must be between 1 and 500" });
      const charge = it.Charge !== undefined && it.Charge !== "" && it.Charge !== null ? Number(it.Charge) : null;
      const gst = it.GstRate !== undefined && it.GstRate !== "" && it.GstRate !== null ? Number(it.GstRate) : null;
      if (charge !== null && !(charge >= 0)) return res.status(400).json({ error: `${it.ParkingType}: the charge can't be negative` });
      if (gst !== null && !(gst >= 0 && gst <= 100)) return res.status(400).json({ error: `${it.ParkingType}: GST must be between 0 and 100%` });
    }
    // One row per type: a block holds one charge per type (ParkingMaster), so
    // a second "Open" row would silently replace the first one's charge.
    const dupType = items.map((it) => it.ParkingType).find((t, i, a) => a.indexOf(t) !== i);
    if (dupType) return res.status(400).json({ error: `"${dupType}" is listed twice — put all ${dupType} slots in one row.` });

    const blockRow = await pool.request().input("id", sql.Int, blockId)
      .query("SELECT Id, ProjectId FROM dbo.BlockMaster WHERE Id = @id AND IsActive = 1");
    if (!blockRow.recordset.length) return res.status(404).json({ error: "Block not found" });
    const projectId = blockRow.recordset[0].ProjectId;

    // The mix and its prices are saved together, under the project's lock.
    await inSetupLock(pool, projectId, async (tx) => {
      await tx.request().input("bid", sql.Int, blockId)
        .query("UPDATE dbo.CrmProjectAutoSetupParkingTemplate SET IsActive = 0, UpdatedAt = SYSDATETIME() WHERE BlockId = @bid AND IsActive = 1");
      for (let i = 0; i < items.length; i++) {
        await tx.request()
          .input("bid", sql.Int, blockId)
          .input("so", sql.Int, i + 1)
          .input("type", sql.NVarChar(50), items[i].ParkingType)
          .input("count", sql.Int, parseInt(items[i].Count, 10))
          .input("cb", sql.Int, updatedBy)
          .query(`
            INSERT INTO dbo.CrmProjectAutoSetupParkingTemplate (BlockId, SortOrder, ParkingType, Count, IsActive, CreatedBy, CreatedAt)
            VALUES (@bid, @so, @type, @count, 1, @cb, SYSDATETIME())
          `);
      }

      // Forward-fill ParkingMaster pricing — only for items that supply Charge or GstRate.
      for (const it of items) {
        const charge = it.Charge !== undefined && it.Charge !== "" && it.Charge !== null ? parseFloat(it.Charge) : null;
        const gst    = it.GstRate !== undefined && it.GstRate !== "" && it.GstRate !== null ? parseFloat(it.GstRate) : null;
        if (charge === null && gst === null) continue;
        await tx.request()
          .input("pid",  sql.Int,           projectId)
          .input("bid",  sql.Int,           blockId)
          .input("type", sql.NVarChar(50),  it.ParkingType)
          .input("chg",  sql.Decimal(18,2), charge ?? 0)
          .input("gst",  sql.Decimal(5,2),  gst ?? 0)
          .query(`
            MERGE dbo.ParkingMaster AS tgt
            USING (SELECT @pid AS ProjectId, @bid AS BlockId, @type AS ParkingType) AS src
              ON tgt.ProjectId = src.ProjectId AND tgt.BlockId = src.BlockId AND tgt.ParkingType = src.ParkingType
            WHEN MATCHED THEN
              UPDATE SET Charge = @chg, GstRate = @gst, IsActive = 1
            WHEN NOT MATCHED THEN
              INSERT (ProjectId, BlockId, ParkingType, Charge, GstRate, IsActive)
              VALUES (src.ProjectId, src.BlockId, src.ParkingType, @chg, @gst, 1);
          `);
      }
    });

    const total = items.reduce((s, it) => s + parseInt(it.Count, 10), 0);
    res.json({ message: "Parking template saved", total });
  } catch (e) {
    sendSetupError(res, e, "PUT /blocks/:id/parking-template");
  }
});

// GET /blocks/:id/parking-slots — real dbo.ParkingSlot rows generated for
// this Block, for Step 4's tree to expand into and offer per-slot edit/
// delete straight through the existing parking-slot-master endpoints (which
// already enforce the shared booking/hold lock check — not duplicated
// here).
// Active parking slots with what holds each one (allotment -> booking, live
// hold), for one block or a whole project. `where` is a trusted SQL condition
// on alias s. One query shape for both routes below.
const parkingSlotsSql = (where) => `
  SELECT s.Id, s.ProjectId, s.BlockId, s.SlotNo, s.ParkingType, s.IsActive,
    pa.Id AS LockAllotmentId, bk.BookingNo AS LockBookingNo, h.Id AS LockHoldId
  FROM dbo.ParkingSlot s
  LEFT JOIN dbo.CrmParkingAllotment pa ON pa.ParkingSlotId = s.Id AND pa.IsActive = 1
  LEFT JOIN dbo.CrmBooking bk ON bk.Id = pa.BookingId
  LEFT JOIN dbo.CrmInventoryHold h
    ON h.EntityType = 'Parking' AND h.EntityId = s.Id AND h.Status = '${CrmStatus.ACTIVE}' AND h.HoldUntil >= SYSDATETIME()
  WHERE ${where} AND s.IsActive = 1
  ORDER BY s.BlockId, s.SlotNo`;

// GET /projects/:projectId/parking-slots — every block's slots in one call,
// for the Parking tab's slot maps and project totals.
router.get("/projects/:projectId/parking-slots", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  try {
    const projectId = parseId(req.params.projectId);
    if (projectId === null) return res.status(400).json({ error: "Invalid project id" });
    const slots = await getPool().request().input("pid", sql.Int, projectId).query(parkingSlotsSql("s.ProjectId = @pid"));
    res.json({ slots: sortNatural(slots.recordset, "BlockId", "SlotNo") });
  } catch (e) {
    console.error("[crm-project-auto-setup] GET /projects/:projectId/parking-slots error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.get("/blocks/:id/parking-slots", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  const pool = getPool();
  try {
    const blockId = parseId(req.params.id);
    if (blockId === null) return res.status(400).json({ error: "Invalid id" });
    const block = await pool.request().input("id", sql.Int, blockId)
      .query("SELECT Id FROM dbo.BlockMaster WHERE Id = @id AND IsActive = 1");
    if (!block.recordset.length) return res.status(404).json({ error: "Block not found" });

    const slots = await pool.request().input("bid", sql.Int, blockId).query(parkingSlotsSql("s.BlockId = @bid"));
    res.json({ slots: slots.recordset });
  } catch (e) {
    console.error("[crm-project-auto-setup] GET /blocks/:id/parking-slots error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /floors — Step 2's "OK". Additive/idempotent per block: only inserts
// FloorNo rows that don't already exist (0..FloorCount-1); never shrinks or
// touches an already-generated floor, so re-running with a bigger count just
// adds new floors on top.
router.post("/floors", requirePageRight("crm-auto-project-setup", "create"), async (req, res) => {
  const pool = getPool();
  const createdBy = req.user?.userId || null;
  try {
    const projectId = parseInt(req.body.ProjectId, 10);
    const blocks = Array.isArray(req.body.Blocks) ? req.body.Blocks : [];
    if (!Number.isFinite(projectId)) return res.status(400).json({ error: "ProjectId is required" });
    if (!blocks.length) return res.status(400).json({ error: "At least one block's floor count is required" });

    // Validate every block first, then add all floors in one locked
    // transaction: a failure part-way no longer leaves some blocks' floors.
    const plan = [];
    for (const b of blocks) {
      const blockId = parseInt(b.BlockId, 10);
      const floorCount = parseInt(b.FloorCount, 10);
      // A plotted block has no floors. Refused here rather than silently
      // creating floor rows that could never hold anything, which is what made
      // choosing "Plotted Development" still walk the user into a floor step.
      // Decided by the type's HasFloors flag, never by its name — see
      // services/projectType.js.
      if (Number.isFinite(blockId)) {
        const effType = await getEffectiveType(pool, { blockId, projectId });
        if (!effType.HasFloors) {
          return res.status(400).json({
            error: `This block is part of a ${effType.Name} project, which has no floors — lay it out with a plot template instead.`,
          });
        }
      }
      if (!Number.isFinite(blockId) || !Number.isFinite(floorCount) || floorCount < 1 || floorCount > 100) {
        return res.status(400).json({ error: "Each block needs a valid FloorCount between 1 and 100" });
      }
      const block = await pool.request().input("id", sql.Int, blockId).input("pid", sql.Int, projectId)
        .query("SELECT Id FROM dbo.BlockMaster WHERE Id = @id AND ProjectId = @pid AND IsActive = 1");
      if (!block.recordset.length) return res.status(404).json({ error: `Block ${blockId} not found on this project` });
      plan.push({ blockId, floorCount });
    }

    await inSetupLock(pool, projectId, async (tx) => {
      for (const { blockId, floorCount } of plan) {
        const existingFloors = await tx.request().input("bid", sql.Int, blockId)
          .query("SELECT FloorNo FROM dbo.CrmProjectAutoSetupFloor WHERE BlockId = @bid AND IsActive = 1");
        const existingNos = new Set(existingFloors.recordset.map((r) => r.FloorNo));

        for (let floorNo = 0; floorNo < floorCount; floorNo++) {
          if (existingNos.has(floorNo)) continue;
          const label = floorNo === 0 ? "G" : String(floorNo);
          const hasUnits = floorNo === 0 ? 0 : 1;
          await tx.request()
            .input("pid", sql.Int, projectId)
            .input("bid", sql.Int, blockId)
            .input("fno", sql.Int, floorNo)
            .input("label", sql.NVarChar(20), label)
            .input("hu", sql.Bit, hasUnits)
            .input("cb", sql.Int, createdBy)
            .query(`
              INSERT INTO dbo.CrmProjectAutoSetupFloor (ProjectId, BlockId, FloorNo, FloorLabel, UnitCount, HasUnits, IsGenerated, IsActive, CreatedBy, CreatedAt)
              VALUES (@pid, @bid, @fno, @label, 0, @hu, 0, 1, @cb, SYSDATETIME())
            `);
        }
        // New floors take the typical floor's count straight away.
        await syncFloorCounts(tx, blockId, createdBy);
      }
    });

    const floors = await pool.request().input("pid", sql.Int, projectId).query(`
      SELECT Id, BlockId, FloorNo, FloorLabel, UnitCount, HasUnits, IsGenerated
      FROM dbo.CrmProjectAutoSetupFloor WHERE ProjectId = @pid AND IsActive = 1 ORDER BY BlockId, FloorNo
    `);
    await bumpFlatMasterCaches();
    res.status(201).json({ floors: floors.recordset });
  } catch (e) {
    sendSetupError(res, e, "POST /floors", "Those floors were just added by someone else — refresh to see them.");
  }
});

// PUT /floors/bulk-apply — the Unit step's "Apply to all". Persists
// immediately (not just a client-side prefill) onto every non-generated
// floor with HasUnits=1 for the project — deliberately skips HasUnits=0
// floors (Ground, by default) so this never silently seeds a count onto a
// floor nobody's marked sellable yet.
//
// Registered BEFORE PUT /floors/:id deliberately — Express matches routes in
// registration order, and "/:id" is a single-segment param that would
// otherwise greedily match the literal path "/bulk-apply" too (as if
// "bulk-apply" were an id), the exact bug this codebase's own crmParking.js
// "/standalone" ordering comment warns about.
// PUT /floors/:id — a single floor's planned unit count and/or its
// sellable-floor toggle (this is also what the Ground floor's "has sellable
// units" toggle calls). Locked once IsGenerated=1 — real Units already exist
// for it, so further changes belong in Unit Master, not here.
router.put("/floors/:id", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const pool = getPool();
  const updatedBy = req.user?.userId || null;
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const head = await pool.request().input("id", sql.Int, id)
      .query("SELECT ProjectId FROM dbo.CrmProjectAutoSetupFloor WHERE Id = @id AND IsActive = 1");
    if (!head.recordset.length) return res.status(404).json({ error: "Floor not found" });

    const result = await inSetupLock(pool, head.recordset[0].ProjectId, async (pool) => {
      const existing = await pool.request().input("id", sql.Int, id)
        .query("SELECT Id, IsGenerated, HasUnits, UnitCount FROM dbo.CrmProjectAutoSetupFloor WHERE Id = @id AND IsActive = 1");
      if (!existing.recordset.length) throw httpError(404, "Floor not found");
      if (existing.recordset[0].IsGenerated) {
        throw httpError(409, "Units have already been generated for this floor — edit them in Unit Master instead.");
      }

      const hasUnits = req.body.HasUnits !== undefined ? !!req.body.HasUnits : !!existing.recordset[0].HasUnits;
      // Turning a floor off always zeroes its count so a stray value can't
      // survive a re-toggle later.
      const unitCount = !hasUnits ? 0
        : (req.body.UnitCount !== undefined ? parseInt(req.body.UnitCount, 10) : existing.recordset[0].UnitCount);
      if (!Number.isFinite(unitCount) || unitCount < 0 || unitCount > 500) {
        throw httpError(400, "UnitCount must be between 0 and 500");
      }

      // What the floor's units are (Unit Master › Unit kinds), limited to what
      // the project type sells. "" = back to the default (flats).
      if (req.body.UnitKind !== undefined) {
        const hasCol = (await pool.request().query("SELECT COL_LENGTH('dbo.CrmProjectAutoSetupFloor', 'UnitKind') AS c")).recordset[0].c != null;
        if (!hasCol) throw httpError(409, "Floor use needs database migration 528 — run the migrations and reload.");
        const code = req.body.UnitKind ? String(req.body.UnitKind).trim().toUpperCase() : null;
        if (code) {
          const fl = (await pool.request().input("id", sql.Int, id).query("SELECT ProjectId, BlockId FROM dbo.CrmProjectAutoSetupFloor WHERE Id = @id")).recordset[0];
          const allowed = await require("../services/unitKind").allowedKinds(pool, { projectId: fl.ProjectId, blockId: fl.BlockId });
          if (!allowed.some((k) => k.Code === code)) throw httpError(400, `"${code}" isn't a unit kind this project's type sells.`);
        }
        await pool.request().input("id", sql.Int, id).input("k", sql.NVarChar(20), code)
          .query("UPDATE dbo.CrmProjectAutoSetupFloor SET UnitKind = @k WHERE Id = @id");
      }

      await pool.request()
        .input("id", sql.Int, id)
        .input("uc", sql.Int, unitCount)
        .input("hu", sql.Bit, hasUnits ? 1 : 0)
        .input("ub", sql.Int, updatedBy)
        .query(`
          UPDATE dbo.CrmProjectAutoSetupFloor SET
            UnitCount = @uc, HasUnits = @hu, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @id
        `);
      if (req.body.HasUnits !== undefined && req.body.UnitCount === undefined) {
        const bid = (await pool.request().input("id", sql.Int, id).query("SELECT BlockId FROM dbo.CrmProjectAutoSetupFloor WHERE Id = @id")).recordset[0]?.BlockId;
        if (bid) await syncFloorCounts(pool, bid, updatedBy);
      }
      return { unitCount, hasUnits };
    });
    await bumpFlatMasterCaches();
    res.json({ message: "Floor updated", Id: id, UnitCount: result.unitCount, HasUnits: result.hasUnits });
  } catch (e) {
    sendSetupError(res, e, "PUT /floors/:id");
  }
});

// DELETE /floors/:id — refuses via getFloorLockReason (any active Unit on
// that floor, booked or not — the child has to go first). Once clear,
// soft-deletes the Floor scaffold row itself.
router.delete("/floors/:id", requirePageRight("crm-auto-project-setup", "delete"), async (req, res) => {
  const pool = getPool();
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const existing = await pool.request().input("id", sql.Int, id)
      .query("SELECT Id, ProjectId, BlockId, FloorNo, FloorLabel FROM dbo.CrmProjectAutoSetupFloor WHERE Id = @id AND IsActive = 1");
    if (!existing.recordset.length) return res.status(404).json({ error: "Floor not found" });
    const floor = existing.recordset[0];

    // Checked and deleted under the project's lock: units can't be generated
    // onto the floor between "no units on it" and the delete.
    await inSetupLock(pool, floor.ProjectId, async (tx) => {
      const lockReason = await getFloorLockReason(tx, floor.BlockId, floor.FloorNo);
      if (lockReason) throw httpError(409, `Floor "${floor.FloorLabel}" ${lockReason} and cannot be deleted. Delete the unit(s) first.`);
      // No FK references this table (it's just this wizard's own scaffold),
      // so a real permanent delete is safe here with no further checks.
      // The floor's own mix goes with it (setup rows only — no units exist on it).
      if (await mixReady(tx)) {
        await tx.request().input("id", sql.Int, id).query("DELETE FROM dbo.CrmProjectAutoSetupFloorMix WHERE FloorId = @id");
      }
      await tx.request().input("id", sql.Int, id).query("DELETE FROM dbo.CrmProjectAutoSetupFloor WHERE Id = @id");
      await retireDeletedFloorDrawing(tx, { projectId: floor.ProjectId, blockId: floor.BlockId, floorNo: floor.FloorNo, by: req.user?.email || req.user?.name || "system" });
    });
    await bumpFlatMasterCaches();
    res.json({ message: `Floor "${floor.FloorLabel}" deleted` });
  } catch (e) {
    sendSetupError(res, e, "DELETE /floors/:id");
  }
});

// GET /floors/:id/units — real UnitMaster rows on this floor, for Step 3's
// tree to expand into and offer per-unit delete (via the existing
// DELETE /api/unit-master/:id, which already enforces the — now
// Application-aware — Unit-level lock check; not duplicated here).
router.get("/floors/:id/units", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  const pool = getPool();
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const floor = await pool.request().input("id", sql.Int, id)
      .query("SELECT BlockId, FloorNo FROM dbo.CrmProjectAutoSetupFloor WHERE Id = @id AND IsActive = 1");
    if (!floor.recordset.length) return res.status(404).json({ error: "Floor not found" });
    const { BlockId, FloorNo } = floor.recordset[0];

    // Synthetic Unassigned bucket (FloorNo = -1) holds units whose FloorNo
    // IS NULL in UnitMaster — a regular equality filter would return nothing.
    // All other floors use the normal equality join.
    const unitsQuery = FloorNo === -1
      ? pool.request().input("bid", sql.Int, BlockId).query(`
          SELECT u.Id, u.ProjectId, u.BlockId, u.UnitName, u.FloorNo, u.UnitType, u.UnitKind,
            (SELECT TOP 1 k.Name FROM dbo.CrmConstructedAssetKind k WHERE k.Code = u.UnitKind) AS KindName,
            u.AreaSqFt, u.CarpetAreaSqFt, u.BuiltUpAreaSqFt, u.SuperBuiltUpAreaSqFt, u.OpenTerraceAreaSqFt, u.RatePerSqFt,
            u.IsActive,
            tags.PlanIds AS PaymentPlanIds,
            bk.BookingNo AS LockBookingNo, h.Id AS LockHoldId, app.ApplicationNo AS LockApplicationNo
          FROM dbo.UnitMaster u
          OUTER APPLY (
            SELECT STRING_AGG(CAST(upp.PlanId AS VARCHAR(20)), ',') AS PlanIds
            FROM dbo.CrmUnitPaymentPlan upp
            WHERE upp.UnitId = u.Id AND upp.IsActive = 1
          ) tags
          LEFT JOIN dbo.CrmBooking bk ON bk.UnitId = u.Id AND bk.IsActive = 1 AND bk.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
          LEFT JOIN dbo.CrmInventoryHold h ON h.EntityType = 'Unit' AND h.EntityId = u.Id AND h.Status = '${CrmStatus.ACTIVE}' AND h.HoldUntil >= SYSDATETIME()
          LEFT JOIN dbo.CrmApplication app ON app.PreferredUnitId = u.Id AND app.IsActive = 1 AND app.Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.REJECTED}', 'Expired', 'Converted')
          WHERE u.BlockId = @bid AND u.FloorNo IS NULL AND NOT EXISTS (SELECT 1 FROM dbo.CrmConstructedAssetKind lk WHERE lk.Code = u.UnitKind AND lk.IsLand = 1) AND u.IsActive = 1
          ORDER BY u.UnitName
        `)
      : pool.request().input("bid", sql.Int, BlockId).input("fno", sql.Int, FloorNo).query(`
          SELECT u.Id, u.ProjectId, u.BlockId, u.UnitName, u.FloorNo, u.UnitType, u.UnitKind,
            (SELECT TOP 1 k.Name FROM dbo.CrmConstructedAssetKind k WHERE k.Code = u.UnitKind) AS KindName,
            u.AreaSqFt, u.CarpetAreaSqFt, u.BuiltUpAreaSqFt, u.SuperBuiltUpAreaSqFt, u.OpenTerraceAreaSqFt, u.RatePerSqFt,
            u.IsActive,
            tags.PlanIds AS PaymentPlanIds,
            bk.BookingNo AS LockBookingNo, h.Id AS LockHoldId, app.ApplicationNo AS LockApplicationNo
          FROM dbo.UnitMaster u
          OUTER APPLY (
            SELECT STRING_AGG(CAST(upp.PlanId AS VARCHAR(20)), ',') AS PlanIds
            FROM dbo.CrmUnitPaymentPlan upp
            WHERE upp.UnitId = u.Id AND upp.IsActive = 1
          ) tags
          LEFT JOIN dbo.CrmBooking bk ON bk.UnitId = u.Id AND bk.IsActive = 1 AND bk.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
          LEFT JOIN dbo.CrmInventoryHold h ON h.EntityType = 'Unit' AND h.EntityId = u.Id AND h.Status = '${CrmStatus.ACTIVE}' AND h.HoldUntil >= SYSDATETIME()
          LEFT JOIN dbo.CrmApplication app ON app.PreferredUnitId = u.Id AND app.IsActive = 1 AND app.Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.REJECTED}', 'Expired', 'Converted')
          WHERE u.BlockId = @bid AND u.FloorNo = @fno AND u.IsActive = 1
          ORDER BY u.UnitName
        `);
    const units = await unitsQuery;
    res.json({ units: sortNatural(units.recordset, "UnitName") });
  } catch (e) {
    console.error("[crm-project-auto-setup] GET /floors/:id/units error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// Expands a Block's CrmProjectAutoSetupUnitTemplate rows (ordered by
// SortOrder) into a flat per-unit sequence, e.g. [{2BHK,2},{3BHK,2}] ->
// [{UnitType:2BHK,AreaSqFt},{UnitType:2BHK,AreaSqFt},{UnitType:3BHK,...},{UnitType:3BHK,...}].
// A floor's unit `seq` (1-based) is assigned sequence[(seq-1) % length] —
// this is what makes a floor whose count doesn't match the template total
// (e.g. a terrace-setback floor with fewer units) still get a sensible,
// repeating type pattern instead of nothing. Empty array (no template set
// for this block) means every generated unit keeps UnitType/AreaSqFt NULL,
// exactly like before this feature existed.
async function getBlockUnitSequence(pool, blockId) {
  const kindCol = (await pool.request().query("SELECT COL_LENGTH('dbo.CrmProjectAutoSetupUnitTemplate', 'UnitKind') AS c")).recordset[0].c != null;
  const rows = await pool.request().input("bid", sql.Int, blockId).query(`
    SELECT UnitType, LayoutTypeId, Count, ${kindCol ? "UnitKind" : "CAST(NULL AS NVARCHAR(20)) AS UnitKind"}, AreaSqFt, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, RatePerSqFt
    FROM dbo.CrmProjectAutoSetupUnitTemplate
    WHERE BlockId = @bid AND IsActive = 1 ORDER BY SortOrder
  `);
  const sequence = [];
  for (const r of rows.recordset) {
    for (let i = 0; i < r.Count; i++) {
      sequence.push({
        // A kind row (Shop…) carries no BHK: the unit gets the kind, no layout.
        UnitKind: r.UnitKind || null,
        UnitType: r.UnitKind ? null : r.UnitType,
        LayoutTypeId: r.UnitKind ? null : r.LayoutTypeId,
        AreaSqFt: r.AreaSqFt,
        CarpetAreaSqFt: r.CarpetAreaSqFt,
        BuiltUpAreaSqFt: r.BuiltUpAreaSqFt,
        SuperBuiltUpAreaSqFt: r.SuperBuiltUpAreaSqFt,
        OpenTerraceAreaSqFt: r.OpenTerraceAreaSqFt,
        RatePerSqFt: r.RatePerSqFt,
      });
    }
  }
  return sequence;
}

// Same expansion as getBlockUnitSequence, for dbo.CrmProjectAutoSetupParkingTemplate
// (e.g. [{Open,10},{Covered,5},{Stack,3}] -> 18-long flat array of
// ParkingType). Unlike Units, this sequence's own length IS the block's
// total slot count to generate — there's no separate per-floor count step,
// since dbo.ParkingSlot has no FloorNo (Parking is Block-scoped only).
// A block's parking still to create, per type: what its saved mix asks for
// minus the active slots of that type it already has. Counted by TYPE, not by
// name — a block's existing slots can carry an older naming pattern (EMP/CP1)
// that the current one (EMP/1/P1) would never match, and counting by name
// made "create" duplicate every one of them. Read by the status (the "+N to
// create" figure) and by POST /generate-parking-slots, so the two always agree.
// `blockIdExpr` is a trusted SQL expression (b.Id or @bid).
// How many names to try in one block before giving up on the pattern.
const MAX_PARKING_NAME_TRIES = 5000;
function parkingShortfallSql(blockIdExpr) {
  return `
    SELECT t.ParkingType, t.SortOrder,
      CASE WHEN t.Wanted > ISNULL(x.Have, 0) THEN t.Wanted - ISNULL(x.Have, 0) ELSE 0 END AS Missing
    FROM (
      SELECT ParkingType, MIN(SortOrder) AS SortOrder, SUM(Count) AS Wanted
      FROM dbo.CrmProjectAutoSetupParkingTemplate
      WHERE BlockId = ${blockIdExpr} AND IsActive = 1
      GROUP BY ParkingType
    ) t
    OUTER APPLY (
      SELECT COUNT(*) AS Have FROM dbo.ParkingSlot ps
      WHERE ps.BlockId = ${blockIdExpr} AND ps.IsActive = 1 AND ps.ParkingType = t.ParkingType
    ) x`;
}

// POST /generate-units — the final commit. For every eligible floor
// (non-generated, HasUnits=1, UnitCount>0 — all three re-checked here as a
// backstop, not just trusted from the UI), bulk-creates real UnitMaster rows
// named by the floor's naming pattern (services/namingPattern.js: floor ->
// block -> project), or with none assigned the legacy short/block/floor01. UnitType/AreaSqFt come from the
// Block's own Unit Type template (see getBlockUnitSequence above) if one has
// been set up; otherwise left NULL exactly like before this feature
// existed, filled in afterward via the existing Unit Master edit page.
// ── Project / block type, chosen right here ─────────────────────────────────
// Type-change safety checks live in services/typeGuard.js (shared with Project Master).
const { typeImpact, layoutConflict } = require("../services/typeGuard");

// PUT /project-type { ProjectId, TypeId|null }
router.put("/project-type", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const projectId = parseInt(req.body.ProjectId, 10);
    const typeId = req.body.TypeId === null || req.body.TypeId === "" ? null : parseInt(req.body.TypeId, 10);
    if (!Number.isFinite(projectId)) return res.status(400).json({ error: "ProjectId is required" });
    if (typeId != null) {
      const followers = (await pool.request().input("p", sql.Int, projectId)
        .query("SELECT Id FROM dbo.BlockMaster WHERE ProjectId = @p AND IsActive = 1 AND ProjectTypeId IS NULL")).recordset.map((b) => b.Id);
      const clash = await layoutConflict(pool, typeId, followers);
      if (clash) return res.status(400).json({ error: clash });
      const why = await typeImpact(pool, typeId, { projectId });
      if (why) return res.status(400).json({ error: `This type would make ${why} unsellable — pick a type that sells them.` });
    }
    await pool.request().input("p", sql.Int, projectId).input("t", sql.Int, typeId)
      .query("UPDATE dbo.enterprise SET project_type_id = @t WHERE id = @p");
    // Same caches Project Master clears on save, so its list shows the new type at once.
    await Promise.all(["enterprises", "project-master", "block-master"].map((k) => bumpCacheVersion(k))).catch(() => {});
    res.json({ success: true });
  } catch (err) {
    console.error("[auto-setup] PUT project-type:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /blocks/:id/type { TypeId|null } — null = same as the project.
router.put("/blocks/:id/type", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const blockId = parseId(req.params.id);
    if (blockId === null) return res.status(400).json({ error: "Invalid block" });
    const blk = (await pool.request().input("b", sql.Int, blockId).query("SELECT ProjectId FROM dbo.BlockMaster WHERE Id = @b")).recordset[0];
    if (!blk) return res.status(404).json({ error: "Block not found" });
    let typeId = req.body.TypeId === null || req.body.TypeId === "" ? null : parseInt(req.body.TypeId, 10);
    const effective = typeId ?? (await pool.request().input("p", sql.Int, blk.ProjectId)
      .query("SELECT project_type_id AS t FROM dbo.enterprise WHERE id = @p")).recordset[0]?.t ?? null;
    if (effective != null) {
      const clash = await layoutConflict(pool, effective, [blockId]);
      if (clash) return res.status(400).json({ error: clash });
      const why = await typeImpact(pool, effective, { projectId: blk.ProjectId, blockId });
      if (why) return res.status(400).json({ error: `This type would make ${why} unsellable — pick a type that sells them.` });
    }
    await pool.request().input("b", sql.Int, blockId).input("t", sql.Int, typeId)
      .query("UPDATE dbo.BlockMaster SET ProjectTypeId = @t WHERE Id = @b");
    await Promise.all([
      ...["block-master", "project-master", "unit-master", "parking-master", "parking-slot-master", "plot-master"].map((k) => bumpCacheVersion(k)),
      require("../services/unitLayout").bumpFlatMasterCaches(),
    ]).catch(() => {});
    res.json({ success: true });
  } catch (err) {
    console.error("[auto-setup] PUT block type:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /kinds?ProjectId= — unit kinds this project's type may use (for the
// per-floor "use" picker). Same rule as Unit Master and the booking guard.
router.get("/kinds", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  try {
    // Per block: a block with its own type (e.g. a commercial block inside a
    // township) allows what ITS type sells, not the project's.
    const pool = getPool();
    const projectId = parseInt(req.query.ProjectId, 10);
    if (!Number.isFinite(projectId)) return res.json({ project: [], blocks: {} });
    const uk = require("../services/unitKind");
    const shape = (list) => list.map((k) => ({ Code: k.Code, Name: k.Name, IsCommercial: !!k.IsCommercial }));
    const blocks = {};
    for (const b of (await pool.request().input("p", sql.Int, projectId)
      .query("SELECT Id FROM dbo.BlockMaster WHERE ProjectId = @p AND IsActive = 1")).recordset) {
      blocks[b.Id] = shape(await uk.allowedKinds(pool, { projectId, blockId: b.Id }));
    }
    res.json({ project: shape(await uk.allowedKinds(pool, { projectId })), blocks, defaultKind: await uk.defaultKind(pool) });
  } catch (err) {
    console.error("[auto-setup] GET kinds:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Naming patterns (migration 527) ──────────────────────────────────────────
// GET /naming?ProjectId= — active patterns + what's assigned at project, block
// and floor level, so the wizard can show and change it at every stage.
router.get("/naming", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const projectId = parseInt(req.query.ProjectId, 10);
    if (!Number.isFinite(projectId)) return res.status(400).json({ error: "ProjectId is required" });
    if (!(await require("../services/namingPattern").namingAvailable(pool))) {
      return res.status(409).json({ error: "Unit naming needs database migration 527 — run the migrations and reload. Units still generate with the default names." });
    }
    const [patterns, project, blocks, floors] = await Promise.all([
      pool.request().query(`SELECT Id, Name, Scope, Template, GroundLabel, SkipLetters, NumberStart
                            FROM dbo.CrmNamingPattern WHERE IsActive = 1 ORDER BY Scope, SortOrder, Name`),
      pool.request().input("pid", sql.Int, projectId)
        .query("SELECT UnitNamingPatternId, ParkingNamingPatternId FROM dbo.enterprise WHERE id = @pid"),
      pool.request().input("pid", sql.Int, projectId)
        .query("SELECT Id, UnitNamingPatternId, ParkingNamingPatternId FROM dbo.BlockMaster WHERE ProjectId = @pid AND IsActive = 1"),
      pool.request().input("pid", sql.Int, projectId)
        .query("SELECT Id, UnitNamingPatternId FROM dbo.CrmProjectAutoSetupFloor WHERE ProjectId = @pid AND IsActive = 1"),
    ]);
    res.json({ patterns: patterns.recordset, project: project.recordset[0] || {}, blocks: blocks.recordset, floors: floors.recordset });
  } catch (err) {
    console.error("[auto-setup] GET naming:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /naming { Level: project|block|floor, Id, Scope: UNIT|PARKING, PatternId|null }
router.put("/naming", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const level = String(req.body.Level || "");
    const scope = req.body.Scope === "PARKING" ? "PARKING" : "UNIT";
    const id = parseInt(req.body.Id, 10);
    const patternId = req.body.PatternId === null || req.body.PatternId === "" ? null : parseInt(req.body.PatternId, 10);
    const target = {
      project: { table: "dbo.enterprise", key: "id" },
      block: { table: "dbo.BlockMaster", key: "Id" },
      floor: { table: "dbo.CrmProjectAutoSetupFloor", key: "Id" },
    }[level];
    if (!target || !Number.isFinite(id)) return res.status(400).json({ error: "Level (project/block/floor) and Id are required" });
    if (level === "floor" && scope === "PARKING") return res.status(400).json({ error: "Parking is named per block, not per floor" });
    // The target comes from Level + Id, which the setup guard can't see -
    // check its project here.
    if (req.projectScope) {
      const projectId = level === "project" ? id : (await pool.request().input("id", sql.Int, id)
        .query(`SELECT ProjectId FROM ${level === "block" ? "dbo.BlockMaster" : "dbo.CrmProjectAutoSetupFloor"} WHERE Id = @id`)).recordset[0]?.ProjectId;
      if (projectId != null && !require("../services/projectScope").assertProjectAllowed(req, res, projectId)) return;
    }
    if (patternId != null) {
      const p = await pool.request().input("id", sql.Int, patternId).input("s", sql.NVarChar(10), scope)
        .query("SELECT Id FROM dbo.CrmNamingPattern WHERE Id = @id AND IsActive = 1 AND Scope = @s");
      if (!p.recordset.length) return res.status(400).json({ error: "That naming pattern doesn't exist, is inactive, or is for a different scope" });
    }
    const col = scope === "PARKING" ? "ParkingNamingPatternId" : "UnitNamingPatternId";
    const r = await pool.request().input("id", sql.Int, id).input("pat", sql.Int, patternId)
      .query(`UPDATE ${target.table} SET ${col} = @pat WHERE ${target.key} = @id`);
    if (!r.rowsAffected[0]) return res.status(404).json({ error: `${level} not found` });
    res.json({ success: true });
  } catch (err) {
    console.error("[auto-setup] PUT naming:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /naming-preview { ProjectId, Draft? } — the exact names the next
// generate will create for every pending floor, plus any that already exist,
// so nothing is generated blind. Draft = { Template, SkipLetters, GroundLabel,
// BlockId|null } previews an unsaved choice: BlockId null = the whole project
// (blocks with their own naming keep it), a BlockId = that block only.
router.post("/naming-preview", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const projectId = parseInt(req.body.ProjectId, 10);
    if (!Number.isFinite(projectId)) return res.status(400).json({ error: "ProjectId is required" });
    const project = await getProject(pool, projectId);
    if (!project) return res.status(404).json({ error: "Project not found" });
    const shortCode = resolveShortCode(project) || "(short name)";
    const { SCOPE, towerNumbers, resolvePattern, nameFor } = require("../services/namingPattern");
    const towers = await towerNumbers(pool, projectId);

    const floors = (await pool.request().input("pid", sql.Int, projectId).query(`
      SELECT f.Id, f.BlockId, f.FloorNo, f.FloorLabel, f.UnitCount, b.BlockName
      FROM dbo.CrmProjectAutoSetupFloor f JOIN dbo.BlockMaster b ON b.Id = f.BlockId
      WHERE f.ProjectId = @pid AND f.IsActive = 1 AND f.IsGenerated = 0 AND f.HasUnits = 1 AND f.UnitCount > 0
      ORDER BY f.BlockId, f.FloorNo`)).recordset;
    const existing = new Set((await pool.request().input("pid", sql.Int, projectId)
      .query("SELECT UnitName FROM dbo.UnitMaster WHERE ProjectId = @pid AND IsActive = 1")).recordset.map((u) => u.UnitName));

    const draft = req.body.Draft && req.body.Draft.Template ? {
      Template: String(req.body.Draft.Template), SkipLetters: req.body.Draft.SkipLetters || null,
      GroundLabel: req.body.Draft.GroundLabel || "G", NumberStart: 1,
      BlockId: req.body.Draft.BlockId == null ? null : parseInt(req.body.Draft.BlockId, 10),
    } : null;
    const blockOwn = new Map((await pool.request().input("pid", sql.Int, projectId)
      .query("SELECT Id, UnitNamingPatternId FROM dbo.BlockMaster WHERE ProjectId = @pid")).recordset.map((b) => [b.Id, b.UnitNamingPatternId]));
    const out = [];
    const seen = new Set();
    for (const f of floors) {
      const inDraft = draft && (draft.BlockId == null ? blockOwn.get(f.BlockId) == null : draft.BlockId === f.BlockId);
      const pattern = inDraft ? draft : await resolvePattern(pool, { projectId, blockId: f.BlockId, floorId: f.Id, scope: SCOPE.UNIT });
      const names = [];
      for (let seq = 1; seq <= f.UnitCount; seq++) {
        names.push(nameFor(pattern, SCOPE.UNIT, { shortCode, blockName: f.BlockName, towerNo: towers.get(f.BlockId), floorNo: f.FloorNo, floorLabel: f.FloorLabel, seq }));
      }
      const clashes = names.filter((n) => existing.has(n) || seen.has(n));
      names.forEach((n) => seen.add(n));
      out.push({ FloorId: f.Id, BlockId: f.BlockId, FloorLabel: f.FloorLabel, Pattern: pattern ? pattern.Name : null, Names: names, Clashes: clashes });
    }
    res.json({ floors: out, clashCount: out.reduce((s, f) => s + f.Clashes.length, 0) });
  } catch (err) {
    console.error("[auto-setup] POST naming-preview:", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post("/generate-units", requirePageRight("crm-auto-project-setup", "create"), async (req, res) => {
  const pool = getPool();
  const createdBy = req.user?.userId || null;
  try {
    const projectId = parseInt(req.body.ProjectId, 10);
    if (!Number.isFinite(projectId)) return res.status(400).json({ error: "ProjectId is required" });
    const floorIds = Array.isArray(req.body.FloorIds) ? req.body.FloorIds.map((x) => parseInt(x, 10)).filter(Number.isFinite) : null;

    const project = await getProject(pool, projectId);
    if (!project) return res.status(404).json({ error: "Project not found" });
    const shortCode = await ensureProjectShortCode(pool, { Id: project.Id, Name: project.Name, ShortName: resolveShortCode(project) });

    const req0 = pool.request().input("pid", sql.Int, projectId);
    let query = `
      SELECT f.Id, f.BlockId, f.FloorNo, f.FloorLabel, f.UnitCount, b.BlockName,
             ${(await pool.request().query("SELECT COL_LENGTH('dbo.CrmProjectAutoSetupFloor', 'UnitKind') AS c")).recordset[0].c != null ? "f.UnitKind" : "CAST(NULL AS NVARCHAR(20)) AS UnitKind"}
      FROM dbo.CrmProjectAutoSetupFloor f
      JOIN dbo.BlockMaster b ON b.Id = f.BlockId
      WHERE f.ProjectId = @pid AND f.IsActive = 1 AND f.IsGenerated = 0 AND f.HasUnits = 1 AND f.UnitCount > 0
    `;
    if (floorIds && floorIds.length) {
      req0.input("ids", sql.NVarChar(sql.MAX), floorIds.join(","));
      query += ` AND f.Id IN (SELECT value FROM STRING_SPLIT(@ids, ','))`;
    }
    query += " ORDER BY f.BlockId, f.FloorNo";
    const floors = await req0.query(query);

    let totalCreated = 0;
    let roomsCreated = 0;
    // Units that got NO rooms because their Unit Type has no layout (or no
    // type at all) — reported back so the user knows to set the layout up in
    // Unit Composition and then run Flat Master's bulk "Generate Rooms".
    const noRoomTypes = new Map(); // type label -> unit count
    const commercialKindsForTally = await require("../services/projectType").loadCommercialKinds(pool);
    const tallyRooms = (rs, unitType, unitKind = null) => {
      roomsCreated += rs.created + rs.reactivated;
      // Commercial units (shop, office…) have no rooms by design — not a gap to report.
      if (unitKind && commercialKindsForTally.has(String(unitKind).toUpperCase())) return;
      if (rs.skipped === "no-layout" || rs.skipped === "no-composition") {
        const key = unitType || "No Unit Type";
        noRoomTypes.set(key, (noRoomTypes.get(key) || 0) + 1);
      }
    };
    const sample = [];
    const sequenceByBlock = new Map();
    // Naming pattern per floor (floor → block → project; none = legacy names).
    const { SCOPE, towerNumbers, resolvePattern, nameFor } = require("../services/namingPattern");
    const towers = await towerNumbers(pool, projectId);
    const commercialKinds = await require("../services/projectType").loadCommercialKinds(pool);
    // Pre-fetch payment plan tags per block — forward-fill to each generated unit.
    const plansByBlock = new Map();
    for (const floor of floors.recordset) {
      if (!plansByBlock.has(floor.BlockId)) {
        const pr = await pool.request().input("bid", sql.Int, floor.BlockId)
          .query("SELECT PlanId FROM dbo.CrmBlockPaymentPlan WHERE BlockId = @bid AND IsActive = 1");
        plansByBlock.set(floor.BlockId, pr.recordset.map((r) => r.PlanId));
      }
    }
    for (const floor of floors.recordset) {
      if (!sequenceByBlock.has(floor.BlockId)) {
        sequenceByBlock.set(floor.BlockId, await getBlockUnitSequence(pool, floor.BlockId));
      }
      const ownSeq = await getFloorUnitSequence(pool, floor.Id);
      const sequence = ownSeq.length ? ownSeq : sequenceByBlock.get(floor.BlockId);
      const pattern = await resolvePattern(pool, { projectId, blockId: floor.BlockId, floorId: floor.Id, scope: SCOPE.UNIT });

      for (let seq = 1; seq <= floor.UnitCount; seq++) {
        const unitName = nameFor(pattern, SCOPE.UNIT, {
          shortCode, blockName: floor.BlockName, towerNo: towers.get(floor.BlockId), floorNo: floor.FloorNo, floorLabel: floor.FloorLabel, seq,
        });
        // A commercial floor (shops, offices…) takes no BHK from the block's
        // unit mix — those units have no layout or rooms by design.
        // The floor's own mix (or typical floor) decides each unit; a legacy
        // whole-floor commercial kind only applies when the floor has no own mix.
        const typeSlot = ownSeq.length ? ownSeq[(seq - 1) % ownSeq.length]
          : commercialKinds.has(String(floor.UnitKind || "").toUpperCase()) ? null
          : (sequence.length ? sequence[(seq - 1) % sequence.length] : null);
        const blockPlanIds = plansByBlock.get(floor.BlockId) || [];

        // Wrap the check+INSERT in a transaction with UPDLOCK so that two
        // concurrent generate-units requests for the same project serialise
        // on a per-unit-name basis. Without this, both can pass the dupe-check
        // SELECT before either INSERT commits and produce duplicate rows.
        // Mirrors the identical fix in applyAddParking() / crmEntityCreation.js.
        const tx = pool.transaction();
        await tx.begin();
        try {
          const dupe = await tx.request()
            .input("pid", sql.Int, projectId).input("bid", sql.Int, floor.BlockId).input("name", sql.NVarChar(100), unitName)
            .query("SELECT Id, IsActive FROM dbo.UnitMaster WITH (UPDLOCK, ROWLOCK) WHERE ProjectId = @pid AND BlockId = @bid AND UnitName = @name");

          if (dupe.recordset.length) {
            if (!dupe.recordset[0].IsActive) {
              const reactivatedId = dupe.recordset[0].Id;
              await tx.request()
                .input("id",             sql.Int,         reactivatedId)
                .input("fno",            sql.Int,         floor.FloorNo)
                .input("utype",          sql.NVarChar(50),typeSlot?.UnitType || null)
                .input("ltype",          sql.Int,         typeSlot?.LayoutTypeId ?? null)
                .input("area",           sql.Decimal(18,2),typeSlot?.AreaSqFt ?? null)
                .input("carpetArea",     sql.Decimal(18,2),typeSlot?.CarpetAreaSqFt ?? null)
                .input("builtUp",        sql.Decimal(18,2),typeSlot?.BuiltUpAreaSqFt ?? null)
                .input("superBuiltUp",   sql.Decimal(18,2),typeSlot?.SuperBuiltUpAreaSqFt ?? null)
                .input("openTerrace",    sql.Decimal(18,2),typeSlot?.OpenTerraceAreaSqFt ?? null)
                .input("rate",           sql.Decimal(18,2),typeSlot?.RatePerSqFt ?? null)
                .query(`UPDATE dbo.UnitMaster SET
                  IsActive = 1, FloorNo = @fno,
                  UnitType           = ISNULL(UnitType, @utype),
                  -- SET clauses read pre-update values: only take the slot's
                  -- layout when the slot's UnitType is the one being taken.
                  LayoutTypeId       = CASE WHEN UnitType IS NULL THEN @ltype ELSE LayoutTypeId END,
                  AreaSqFt           = ISNULL(AreaSqFt, @area),
                  CarpetAreaSqFt     = ISNULL(CarpetAreaSqFt, @carpetArea),
                  BuiltUpAreaSqFt    = ISNULL(BuiltUpAreaSqFt, @builtUp),
                  SuperBuiltUpAreaSqFt = ISNULL(SuperBuiltUpAreaSqFt, @superBuiltUp),
                  OpenTerraceAreaSqFt  = ISNULL(OpenTerraceAreaSqFt, @openTerrace),
                  RatePerSqFt          = ISNULL(RatePerSqFt, @rate),
                  UpdatedAt = SYSDATETIME()
                WHERE Id = @id`);
              // Its rooms, from its layout, in the same transaction (add-only;
              // a reactivated unit's existing rooms are kept).
              const reKind = typeSlot?.UnitKind || floor.UnitKind || null;
              if (reKind) {
                await tx.request().input("id", sql.Int, reactivatedId).input("kind", sql.NVarChar(20), reKind)
                  .query("UPDATE dbo.UnitMaster SET UnitKind = @kind WHERE Id = @id");
              }
              const rs = await syncUnitRooms(tx, reactivatedId, { removeUnused: false, createdBy });
              tallyRooms(rs, rs.layout?.label ?? typeSlot?.UnitType, typeSlot?.UnitKind || floor.UnitKind);
              await tx.commit();
              if (blockPlanIds.length) await syncUnitPaymentPlanTags(pool, reactivatedId, blockPlanIds);
              totalCreated++;
            } else {
              // Already active — leave it alone, it's already real inventory.
              await tx.commit();
            }
          } else {
            const ins = await tx.request()
              .input("pid",          sql.Int,          projectId)
              .input("bid",          sql.Int,          floor.BlockId)
              .input("name",         sql.NVarChar(100),unitName)
              .input("fno",          sql.Int,          floor.FloorNo)
              .input("utype",        sql.NVarChar(50), typeSlot?.UnitType || null)
              .input("ltype",        sql.Int,          typeSlot?.LayoutTypeId ?? null)
              .input("area",         sql.Decimal(18,2),typeSlot?.AreaSqFt ?? null)
              .input("carpetArea",   sql.Decimal(18,2),typeSlot?.CarpetAreaSqFt ?? null)
              .input("builtUp",      sql.Decimal(18,2),typeSlot?.BuiltUpAreaSqFt ?? null)
              .input("superBuiltUp", sql.Decimal(18,2),typeSlot?.SuperBuiltUpAreaSqFt ?? null)
              .input("openTerrace",  sql.Decimal(18,2),typeSlot?.OpenTerraceAreaSqFt ?? null)
              .input("rate",         sql.Decimal(18,2),typeSlot?.RatePerSqFt ?? null)
              .input("cb",           sql.Int,          createdBy)
              .query(`
                INSERT INTO dbo.UnitMaster
                  (ProjectId, BlockId, UnitName, FloorNo, UnitType, LayoutTypeId,
                   AreaSqFt, CarpetAreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, OpenTerraceAreaSqFt, RatePerSqFt,
                   IsActive, CreatedBy, CreatedAt)
                OUTPUT INSERTED.Id
                VALUES
                  (@pid, @bid, @name, @fno, @utype, @ltype,
                   @area, @carpetArea, @builtUp, @superBuiltUp, @openTerrace, @rate,
                   1, @cb, SYSDATETIME())
              `);
            // Floor use wins, then the unit-mix row's kind; otherwise the column default stands.
            const unitKind = typeSlot?.UnitKind || floor.UnitKind || null;
            if (unitKind && ins.recordset[0]?.Id) {
              await tx.request().input("id", sql.Int, ins.recordset[0].Id).input("kind", sql.NVarChar(20), unitKind)
                .query("UPDATE dbo.UnitMaster SET UnitKind = @kind WHERE Id = @id");
            }
            const newId = ins.recordset[0]?.Id;
            // The new unit's rooms (Bedroom 1, Kitchen, ...) from its layout,
            // in the same transaction as the unit itself.
            if (newId) {
              const rs = await syncUnitRooms(tx, newId, { removeUnused: false, createdBy });
              tallyRooms(rs, rs.layout?.label ?? typeSlot?.UnitType, typeSlot?.UnitKind || floor.UnitKind);
            }
            await tx.commit();
            if (newId && blockPlanIds.length) await syncUnitPaymentPlanTags(pool, newId, blockPlanIds);
            totalCreated++;
          }
        } catch (txErr) {
          try { await tx.rollback(); } catch (_) { /* already rolled back */ }
          throw txErr;
        }
        if (sample.length < 5) sample.push(unitName);
      }

      // IsGenerated flag is a progress marker, not inventory — kept outside
      // the per-unit transaction so a unit-level failure doesn't prevent the
      // floor from being marked done once the remaining units succeed.
      await pool.request().input("id", sql.Int, floor.Id)
        .query("UPDATE dbo.CrmProjectAutoSetupFloor SET IsGenerated = 1, UpdatedAt = SYSDATETIME() WHERE Id = @id");
    }

    if (totalCreated > 0) await bumpCacheVersion("unit-master");
    // Flat Master shows these units (and the rooms just built for them)
    // under its Block > Floor tree — refresh its caches so they appear
    // immediately rather than after the cache TTL.
    if (totalCreated > 0 || roomsCreated > 0 || floors.recordset.length > 0) await bumpFlatMasterCaches();
    res.status(201).json({
      message: "Units generated",
      createdCount: totalCreated,
      roomsCreated,
      unitsWithoutRooms: [...noRoomTypes.entries()].map(([unitType, count]) => ({ unitType, count })),
      sample,
      floorsGenerated: floors.recordset.length,
    });
  } catch (e) {
    console.error("[crm-project-auto-setup] POST /generate-units error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /generate-parking-slots — the Parking commit, Block-scoped
// (dbo.ParkingSlot has no FloorNo). For every Block with a saved Parking mix
// (optionally only BlockIds), creates exactly the slots its mix still lacks,
// type by type (parkingShortfallSql), in the mix's order. Each new slot takes
// the next name the block's naming pattern gives that is not already used in
// the block; a deactivated slot of that name is brought back instead.
// Idempotent/additive: existing slots are never renamed, retyped or removed,
// and a second run creates nothing.
router.post("/generate-parking-slots", requirePageRight("crm-auto-project-setup", "create"), async (req, res) => {
  const pool = getPool();
  const createdBy = req.user?.userId || null;
  try {
    const projectId = parseInt(req.body.ProjectId, 10);
    if (!Number.isFinite(projectId)) return res.status(400).json({ error: "ProjectId is required" });
    const blockIds = Array.isArray(req.body.BlockIds) ? req.body.BlockIds.map((x) => parseInt(x, 10)).filter(Number.isFinite) : null;

    const project = await getProject(pool, projectId);
    if (!project) return res.status(404).json({ error: "Project not found" });
    const shortCode = await ensureProjectShortCode(pool, { Id: project.Id, Name: project.Name, ShortName: resolveShortCode(project) });

    const { SCOPE, towerNumbers, resolvePattern, nameFor } = require("../services/namingPattern");
    const towers = await towerNumbers(pool, projectId);

    // What is missing is counted INSIDE the project's lock, and all of it is
    // created in that one transaction: two clicks on Create (or two people)
    // can't both see "5 missing" and make 10.
    const { totalCreated, sample, blocksGenerated } = await inSetupLock(pool, projectId, async (tx) => {
      const req0 = tx.request().input("pid", sql.Int, projectId);
      let query = `
        SELECT b.Id AS BlockId, b.BlockName
        FROM dbo.BlockMaster b
        WHERE b.ProjectId = @pid AND b.IsActive = 1
          AND (SELECT ISNULL(SUM(sf.Missing), 0) FROM (${parkingShortfallSql("b.Id")}) sf) > 0
      `;
      if (blockIds && blockIds.length) {
        req0.input("ids", sql.NVarChar(sql.MAX), blockIds.join(","));
        query += ` AND b.Id IN (SELECT value FROM STRING_SPLIT(@ids, ','))`;
      }
      query += " ORDER BY b.Id";
      const blocks = (await req0.query(query)).recordset;

      let created = 0;
      const names = [];
      for (const block of blocks) {
        const shortfall = (await tx.request().input("bid", sql.Int, block.BlockId)
          .query(`${parkingShortfallSql("@bid")} ORDER BY t.SortOrder`)).recordset.filter((r) => r.Missing > 0);
        const pattern = await resolvePattern(pool, { projectId, blockId: block.BlockId, scope: SCOPE.PARKING });
        const nameAt = (seq) => nameFor(pattern, SCOPE.PARKING, { shortCode, blockName: block.BlockName, towerNo: towers.get(block.BlockId), seq });

        let seq = 0;
        for (const { ParkingType: parkingType, Missing } of shortfall) {
          for (let made = 0; made < Missing;) {
            seq++;
            // A pattern whose names never change with the number would loop for ever.
            if (seq > MAX_PARKING_NAME_TRIES) {
              throw httpError(400, `Block ${block.BlockName}: its parking naming pattern gives no free slot name — check the pattern in Naming`);
            }
            const slotNo = nameAt(seq);
            const dupe = await tx.request()
              .input("pid", sql.Int, projectId).input("bid", sql.Int, block.BlockId).input("slot", sql.NVarChar(50), slotNo)
              .query("SELECT Id, IsActive FROM dbo.ParkingSlot WITH (UPDLOCK, ROWLOCK) WHERE ProjectId = @pid AND BlockId = @bid AND SlotNo = @slot");
            // Name taken by a live slot — real inventory, left alone; try the next name.
            if (dupe.recordset.length && dupe.recordset[0].IsActive) continue;
            if (dupe.recordset.length) {
              await tx.request().input("id", sql.Int, dupe.recordset[0].Id).input("type", sql.NVarChar(50), parkingType)
                .query("UPDATE dbo.ParkingSlot SET IsActive = 1, ParkingType = @type, UpdatedAt = SYSDATETIME() WHERE Id = @id");
            } else {
              await tx.request()
                .input("pid", sql.Int, projectId).input("bid", sql.Int, block.BlockId)
                .input("slot", sql.NVarChar(50), slotNo).input("type", sql.NVarChar(50), parkingType)
                .input("cb", sql.Int, createdBy)
                .query(`
                  INSERT INTO dbo.ParkingSlot (ProjectId, BlockId, SlotNo, ParkingType, IsActive, CreatedBy, CreatedAt)
                  VALUES (@pid, @bid, @slot, @type, 1, @cb, SYSDATETIME())
                `);
            }
            made++;
            created++;
            if (names.length < 5) names.push(slotNo);
          }
        }
      }
      return { totalCreated: created, sample: names, blocksGenerated: blocks.length };
    });

    if (totalCreated > 0) await bumpCacheVersion("parking-slot-master");
    res.status(201).json({ message: "Parking slots generated", createdCount: totalCreated, sample, blocksGenerated });
  } catch (e) {
    sendSetupError(res, e, "POST /generate-parking-slots", "A slot with that name was just created by someone else — refresh and try again.");
  }
});

// ─── Plotted layouts ────────────────────────────────────────────────────────
// The floor-driven routes above cannot express a plotted block: there are no
// floors to hang units off. These three do the equivalent job — a template on
// the BLOCK, because in a plotted development the block IS the layout.

router.get("/blocks/:id/plot-template", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  const blockId = parseId(req.params.id);
  if (blockId === null) return res.status(400).json({ error: "Invalid block id" });
  try {
    const pool = getPool();
    const r = await pool.request().input("bid", sql.Int, blockId).query(`
      SELECT Id, BlockId, ProjectId, PlotCount, NumberPrefix, StartNumber,
             DefaultAreaSqFt, DefaultRatePerSqFt, DefaultFacing, DefaultRoadWidthFt,
             IsGenerated, GeneratedAt
      FROM dbo.CrmProjectAutoSetupPlotTemplate
      WHERE BlockId = @bid AND IsActive = 1
    `);
    // An absent template is a normal state (nothing laid out yet), not an
    // error — the UI renders an empty form from it.
    res.json(r.recordset[0] || null);
  } catch (e) {
    console.error("[auto-setup] GET plot-template:", e.message);
    res.status(500).json({ error: "Failed to load the plot template" });
  }
});

router.put("/blocks/:id/plot-template", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const blockId = parseId(req.params.id);
  if (blockId === null) return res.status(400).json({ error: "Invalid block id" });
  const b = req.body || {};
  const plotCount = parseInt(b.PlotCount, 10);
  if (!Number.isFinite(plotCount) || plotCount < 1 || plotCount > 500)
    return res.status(400).json({ error: "PlotCount must be between 1 and 500" });

  try {
    const pool = getPool();
    const blk = await pool.request().input("bid", sql.Int, blockId)
      .query("SELECT Id, ProjectId, BlockName FROM dbo.BlockMaster WHERE Id = @bid");
    const block = blk.recordset[0];
    if (!block) return res.status(404).json({ error: "Block not found" });

    // A block whose plots already exist (entered or imported in Plot Master)
    // is laid out; a template here would generate a second, duplicate set.
    const existing = await pool.request().input("bid", sql.Int, blockId).query(`
      SELECT (SELECT COUNT(*) FROM dbo.PlotMaster WHERE BlockId = @bid AND IsActive = 1) AS plots,
             (SELECT COUNT(*) FROM dbo.CrmProjectAutoSetupPlotTemplate WHERE BlockId = @bid AND IsActive = 1) AS tpl`);
    if (existing.recordset[0].plots > 0 && existing.recordset[0].tpl === 0)
      return res.status(409).json({ error: `Block ${block.BlockName} already has ${existing.recordset[0].plots} plot(s) in Plot Master — manage them there.` });

    // Mirror of the floors guard: a tower block must not be laid out as plots.
    const effType = await getEffectiveType(pool, { blockId, projectId: block.ProjectId });
    if (effType.HasFloors)
      return res.status(400).json({ error: `This block is part of a ${effType.Name} project, which uses floors — define floors instead of a plot layout.` });

    const startNumber = Number.isFinite(parseInt(b.StartNumber, 10)) ? parseInt(b.StartNumber, 10) : 1;
    const num = (v) => (v != null && v !== "" ? Number(v) : null);

    await pool.request()
      .input("bid", sql.Int, blockId)
      .input("pid", sql.Int, block.ProjectId)
      .input("count", sql.Int, plotCount)
      .input("prefix", sql.NVarChar(20), b.NumberPrefix ?? null)
      .input("start", sql.Int, startNumber)
      .input("area", sql.Decimal(18, 2), num(b.DefaultAreaSqFt))
      .input("rate", sql.Decimal(18, 2), num(b.DefaultRatePerSqFt))
      .input("facing", sql.NVarChar(20), b.DefaultFacing || null)
      .input("road", sql.Decimal(18, 2), num(b.DefaultRoadWidthFt))
      .input("by", sql.Int, req.user?.userId || null)
      .query(`
        MERGE dbo.CrmProjectAutoSetupPlotTemplate AS tgt
        USING (SELECT @bid AS BlockId) AS src ON tgt.BlockId = src.BlockId AND tgt.IsActive = 1
        WHEN MATCHED THEN UPDATE SET
          PlotCount = @count, NumberPrefix = @prefix, StartNumber = @start,
          DefaultAreaSqFt = @area, DefaultRatePerSqFt = @rate,
          DefaultFacing = @facing, DefaultRoadWidthFt = @road,
          UpdatedBy = @by, UpdatedAt = SYSDATETIME()
        WHEN NOT MATCHED THEN INSERT
          (BlockId, ProjectId, PlotCount, NumberPrefix, StartNumber,
           DefaultAreaSqFt, DefaultRatePerSqFt, DefaultFacing, DefaultRoadWidthFt, CreatedBy)
          VALUES (@bid, @pid, @count, @prefix, @start, @area, @rate, @facing, @road, @by);
      `);
    res.json({ success: true });
  } catch (e) {
    console.error("[auto-setup] PUT plot-template:", e.message);
    res.status(500).json({ error: "Failed to save the plot template" });
  }
});

// Lays the plots out as real UnitMaster rows with UnitKind = 'PLOT'.
//
// Sizes are seeded from the template and then edited per plot: a real layout
// has plots of differing sizes, each with its own dimensions, facing and survey
// number. Generating uniform plots and refining them beats hand-creating sixty
// rows, which is the same bargain the floor path already makes.
router.post("/generate-plots", requirePageRight("crm-auto-project-setup", "create"), async (req, res) => {
  const pool = getPool();
  const createdBy = req.user?.userId || null;
  try {
    const blockId = parseInt(req.body.BlockId, 10);
    if (!Number.isFinite(blockId)) return res.status(400).json({ error: "BlockId is required" });

    // Columns listed explicitly rather than `t.*` plus b.ProjectId: both tables
    // carry a ProjectId, and the duplicate name collapsed in the recordset so
    // tpl.ProjectId came back undefined.
    const tplRow = await pool.request().input("bid", sql.Int, blockId).query(`
      SELECT t.Id, t.BlockId, t.ProjectId, t.PlotCount, t.NumberPrefix, t.StartNumber,
             t.DefaultAreaSqFt, t.DefaultRatePerSqFt, t.DefaultFacing, t.DefaultRoadWidthFt,
             t.IsGenerated, b.BlockName
      FROM dbo.CrmProjectAutoSetupPlotTemplate t
      JOIN dbo.BlockMaster b ON b.Id = t.BlockId
      WHERE t.BlockId = @bid AND t.IsActive = 1
    `);
    const tpl = tplRow.recordset[0];
    if (!tpl) return res.status(400).json({ error: "No plot template defined for this block" });
    if (tpl.IsGenerated)
      return res.status(400).json({ error: "Plots have already been generated for this block — add further plots from Unit Master." });

    const effType = await getEffectiveType(pool, { blockId, projectId: tpl.ProjectId });
    if (effType.HasFloors)
      return res.status(400).json({ error: `This block is part of a ${effType.Name} project, which uses floors.` });

    // "" is a real choice (plain 1, 2, 3); only an unset prefix falls back to "P".
    const prefix = tpl.NumberPrefix ?? "P";
    let created = 0;
    const skipped = [];

    for (let i = 0; i < tpl.PlotCount; i++) {
      const plotNo = `${prefix}${tpl.StartNumber + i}`;
      // Wrap the check+INSERT in a transaction with UPDLOCK so two concurrent
      // generate-plots requests for the same block serialize per-plot-name —
      // without this, both can pass the dupe-check SELECT before either
      // INSERT commits, producing duplicate plots. Mirrors the identical fix
      // already applied to generate-units/generate-parking-slots in this file.
      const tx = pool.transaction();
      await tx.begin();
      try {
        // Existing names are skipped rather than erroring the whole run, so a
        // partially-generated block can be completed without manual cleanup.
        const dupe = await tx.request()
          .input("pid", sql.Int, tpl.ProjectId).input("bid", sql.Int, blockId).input("n", sql.NVarChar(100), plotNo)
          .query("SELECT Id FROM dbo.PlotMaster WITH (UPDLOCK, ROWLOCK) WHERE ProjectId = @pid AND BlockId = @bid AND PlotName = @n AND IsActive = 1");
        if (dupe.recordset.length) { await tx.commit(); skipped.push(plotNo); continue; }

        await tx.request()
          .input("pid", sql.Int, tpl.ProjectId)
          .input("bid", sql.Int, blockId)
          .input("name", sql.NVarChar(100), plotNo)
          .input("plotNo", sql.NVarChar(50), plotNo)
          .input("area", sql.Decimal(18, 2), tpl.DefaultAreaSqFt)
          .input("rate", sql.Decimal(18, 2), tpl.DefaultRatePerSqFt)
          .input("facing", sql.NVarChar(20), tpl.DefaultFacing)
          .input("road", sql.Decimal(18, 2), tpl.DefaultRoadWidthFt)
          .input("by", sql.Int, createdBy)
          .query(`
            INSERT INTO dbo.PlotMaster
              (ProjectId, BlockId, PlotName, PlotNo, AreaSqFt, RatePerSqFt,
               Facing, RoadWidthFt, IsActive, CreatedBy, CreatedAt)
            VALUES (@pid, @bid, @name, @plotNo, @area, @rate,
                    @facing, @road, 1, @by, SYSDATETIME())
          `);
        await tx.commit();
        created++;
      } catch (txErr) {
        try { await tx.rollback(); } catch { /* already rolled back */ }
        throw txErr;
      }
    }

    await pool.request().input("id", sql.Int, tpl.Id)
      .query("UPDATE dbo.CrmProjectAutoSetupPlotTemplate SET IsGenerated = 1, GeneratedAt = SYSDATETIME() WHERE Id = @id");
    await bumpCacheVersion("unit-master");

    res.json({ success: true, created, skipped, blockName: tpl.BlockName });
  } catch (e) {
    console.error("[auto-setup] POST generate-plots:", e.message);
    res.status(500).json({ error: "Failed to generate plots" });
  }
});

// GET /blocks/:blockId/plots — lists all PLOT-kind units in this block so the
// Auto Setup UI can show a drill-down browse panel (same pattern as
// /floors/:id/units for the floor path). No pagination — plot counts are
// bounded by the template (≤ 500); returning them all in one shot is fine.
router.get("/blocks/:blockId/plots", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  const pool = getPool();
  try {
    const blockId = parseInt(req.params.blockId, 10);
    if (!Number.isFinite(blockId)) return res.status(400).json({ error: "blockId required" });

    const r = await pool.request().input("bid", sql.Int, blockId).query(`
      SELECT
        p.Id, p.PlotName AS UnitName, p.PlotNo, p.AreaSqFt, p.RatePerSqFt, p.Facing, p.RoadWidthFt,
        p.IsActive, N'PLOT' AS UnitKind,
        -- booking / hold / application locks (same pattern as /floors/:id/units)
        (SELECT TOP 1 b.BookingNo FROM dbo.CrmBooking b
           JOIN dbo.CrmBookingPlot bp ON bp.BookingId = b.Id
           -- same lock rule as Plot Master (routes/plotMaster.js)
           WHERE bp.PlotId = p.Id AND bp.Status = N'Active' AND b.IsActive = 1
             AND b.Status NOT IN ${DEAD_BOOKING_SQL}) AS LockBookingNo,
        (SELECT TOP 1 CAST(h.Id AS NVARCHAR) FROM dbo.CrmInventoryHold h
           WHERE h.EntityType = N'Plot' AND h.EntityId = p.Id AND h.Status = N'Active'
             AND h.HoldUntil > SYSDATETIME()) AS LockHoldId,
        (SELECT TOP 1 a.ApplicationNo FROM dbo.CrmApplication a
           JOIN dbo.CrmApplicationPlot ap ON ap.ApplicationId = a.Id
           WHERE ap.PlotId = p.Id AND ap.Status = N'Active' AND a.IsActive = 1
             AND a.Status NOT IN (N'Rejected', N'Cancelled', N'Expired', N'Converted')) AS LockApplicationNo
      FROM dbo.PlotMaster p
      WHERE p.BlockId = @bid AND p.IsActive = 1
      ORDER BY p.PlotName
    `);
    res.json({ plots: sortNatural(r.recordset, "PlotName") });
  } catch (e) {
    console.error("[auto-setup] GET /blocks/:blockId/plots:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.delete("/plots/:id", requirePageRight("crm-auto-project-setup", "delete"), async (req, res) => {
  const plotId = parseInt(req.params.id, 10);
  if (!Number.isFinite(plotId)) return res.status(400).json({ error: "Invalid plot id" });
  try {
    const pool = getPool();
    const blocked = await pool.request().input("pid", sql.Int, plotId).query(`
      SELECT TOP 1 1 AS IsBlocked FROM dbo.CrmBookingPlot WHERE PlotId = @pid AND Status = N'Active'
      UNION ALL
      SELECT TOP 1 1 FROM dbo.CrmApplicationPlot WHERE PlotId = @pid AND Status = N'Active'
      UNION ALL
      SELECT TOP 1 1 FROM dbo.PlotMaster WHERE Id = @pid AND ConvertedUnitId IS NOT NULL
    `);
    if (blocked.recordset.length) return res.status(409).json({ error: "This plot is booked, applied for, or converted and cannot be deleted" });
    const result = await pool.request().input("pid", sql.Int, plotId)
      .query("UPDATE dbo.PlotMaster SET IsActive = 0, UpdatedAt = SYSDATETIME() WHERE Id = @pid AND IsActive = 1");
    if (!result.rowsAffected[0]) return res.status(404).json({ error: "Plot not found" });
    res.json({ success: true, message: "Plot deleted" });
  } catch (e) {
    console.error("[auto-setup] DELETE plot:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// Convert one or more adjacent plots into one constructed asset. The source
// plots remain in PlotMaster for land-sale history; UnitMaster begins here.
router.post("/plots/convert", requirePageRight("crm-auto-project-setup", "create"), async (req, res) => {
  res.setTimeout(PLOT_CONVERSION_TIMEOUT_MS);
  const plotIds = Array.isArray(req.body?.PlotIds) ? req.body.PlotIds.map(Number).filter(Number.isInteger) : [];
  const unitName = String(req.body?.UnitName || "").trim();
  const unitType = String(req.body?.UnitType || "").trim();
  const unitKind = String(req.body?.UnitKind || "").trim();
  const hasVillaType = req.body?.VillaTypeId != null && req.body.VillaTypeId !== "";
  if (!plotIds.length || !unitName || (!unitType && !hasVillaType) || !unitKind) return res.status(400).json({ error: "PlotIds, UnitName, UnitKind and a villa type (or unit type) are required" });
  // Merging plots into one villa cannot be undone, so it must be asked for
  // explicitly; one villa per plot is the default and needs no flag.
  if (new Set(plotIds).size > 1 && req.body?.Combine !== true) {
    return res.status(400).json({ error: "Several plots make ONE villa only when Combine is confirmed. To build one villa per plot, convert each plot on its own." });
  }
  // The villa's own construction rate. Never the plot's land rate: the plot's
  // owner has already paid for the land, and a villa priced at the land rate
  // would charge them for it again. Rate is optional — defaults to 0 when not provided.
  const villaRateRaw = req.body?.RatePerSqFt;
  const villaRate = (villaRateRaw == null || villaRateRaw === "" || Number(villaRateRaw) < 0 || !Number.isFinite(Number(villaRateRaw)))
    ? 0
    : Number(villaRateRaw);
  // A villa's built-up area is its own (per villa design), never the land
  // area. Super built-up is optional; when given it is the saleable area, as
  // for flats (AreaSqFt = SBU), otherwise the built-up area is.
  // A villa type (dbo.VillaTypeMaster) supplies the areas a field leaves blank.
  const optArea = (v) => (v != null && v !== "" ? Number(v) : null);
  const villaTypeId = req.body?.VillaTypeId != null && req.body.VillaTypeId !== "" ? Number(req.body.VillaTypeId) : null;
  if (villaTypeId != null && !(Number.isInteger(villaTypeId) && villaTypeId > 0)) return res.status(400).json({ error: "Invalid villa type" });
  let villaType = null;
  if (villaTypeId != null) {
    villaType = (await getPool().request().input("id", sql.Int, villaTypeId)
      .query(`SELECT v.Id, v.ProjectId, v.Name, v.BuiltUpAreaSqFt, v.SuperBuiltUpAreaSqFt, v.LayoutTypeId, l.Label AS LayoutLabel
                FROM dbo.VillaTypeMaster v LEFT JOIN dbo.RoomLayoutType l ON l.Id = v.LayoutTypeId AND l.IsActive = 1
                WHERE v.Id = @id AND v.IsActive = 1`)).recordset[0];
    if (!villaType) return res.status(400).json({ error: "Select an active villa type" });
    // The villa type decides the rooms. Without a layout it would silently take
    // whatever unit type the form held, so it is refused instead.
    if (!villaType.LayoutLabel) return res.status(400).json({ error: `${villaType.Name} has no room layout — set it in Plot Master > Villa types first` });
  }
  const builtUpArea = optArea(req.body?.BuiltUpAreaSqFt ?? req.body?.AreaSqFt) ?? (villaType ? Number(villaType.BuiltUpAreaSqFt) : null);
  const superBuiltUpArea = optArea(req.body?.SuperBuiltUpAreaSqFt)
    ?? (villaType && villaType.SuperBuiltUpAreaSqFt != null ? Number(villaType.SuperBuiltUpAreaSqFt) : null);
  if (builtUpArea == null || !Number.isFinite(builtUpArea) || builtUpArea <= 0) {
    return res.status(400).json({ error: "Built-up area of the villa is required (sq ft)" });
  }
  if (superBuiltUpArea != null && (!Number.isFinite(superBuiltUpArea) || superBuiltUpArea < builtUpArea)) {
    return res.status(400).json({ error: "Super built-up area must be a number not less than the built-up area" });
  }
  try {
    const pool = getPool();
    const kind = await pool.request().input("kind", sql.NVarChar(20), unitKind)
      .query("SELECT Code, ISNULL(IsLand, 0) AS IsLand FROM dbo.CrmConstructedAssetKind WHERE Code = @kind AND IsActive = 1");
    if (!kind.recordset.length) return res.status(400).json({ error: "Select an active constructed asset kind" });
    // What stands on a plot is a building, never land again.
    if (kind.recordset[0].IsLand) return res.status(400).json({ error: "A plot is converted into a building — choose a constructed kind such as Villa, not land" });
    const resolvedType = await resolveUnitTypeInput(
      pool, villaType ? { LayoutTypeId: villaType.LayoutTypeId } : { UnitType: unitType }, { requireComposition: true },
    );
    const tx = pool.transaction();
    await tx.begin();
    try {
      // Any statement that errors aborts the whole transaction, so nothing
      // half-done can be committed. (A statement cancelled by the request
      // timeout is not covered by this — the rollback in the catch below is
      // what releases the plot locks then, and it must never be skipped.)
      await tx.request().query("SET XACT_ABORT ON");
      // Lock source plots and re-check all inventory claims inside this
      // transaction. UI availability is advisory; this is the authority.
      //
      // A SOLD plot can be built on — that is the business: plot first, the
      // villa after, bought separately by the plot's owner (services/
      // villaLand.js). What must not be built on is a plot whose ownership is
      // still in flux: applied for but not yet booked, or on hold. The owner
      // check below then requires one owner across all the plots.
      const plots = await tx.request().query(`
        SELECT p.Id, p.ProjectId, p.BlockId, p.AreaSqFt, p.RatePerSqFt,
               (SELECT TOP 1 a.CustomerId
                  FROM dbo.CrmBookingPlot bp
                  JOIN dbo.CrmBooking b ON b.Id = bp.BookingId
                  JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
                 WHERE bp.PlotId = p.Id AND bp.Status = N'Active'
                   AND b.IsActive = 1 AND b.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}) AS OwnerCustomerId
        FROM dbo.PlotMaster p WITH (UPDLOCK, HOLDLOCK)
        WHERE p.Id IN (${plotIds.join(",")})
          AND p.IsActive = 1 AND p.ConvertedUnitId IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM dbo.CrmApplicationPlot ap
            JOIN dbo.CrmApplication a ON a.Id = ap.ApplicationId
            WHERE ap.PlotId = p.Id AND ap.Status = N'Active'
              AND a.IsActive = 1 AND a.Status NOT IN (N'Rejected', N'Cancelled', N'Expired', N'Converted')
              -- An application that already became a booking is ownership,
              -- not an open claim.
              AND NOT EXISTS (SELECT 1 FROM dbo.CrmBooking ab WHERE ab.ApplicationId = a.Id AND ab.IsActive = 1
                                AND ab.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL})
          )
          AND NOT EXISTS (
            SELECT 1 FROM dbo.CrmInventoryHold h
            WHERE h.EntityType = N'Plot' AND h.EntityId = p.Id
              AND h.Status = N'Active' AND h.HoldUntil > SYSDATETIME()
          )
      `);
      const owners = new Set(plots.recordset.map((p) => p.OwnerCustomerId ?? "unsold"));
      if (plots.recordset.length === plotIds.length && owners.size > 1) {
        const mixed = new Error("A villa must stand on plots with one owner — these plots belong to different owners, or some are sold and some are not");
        mixed.status = 409;
        throw mixed;
      }
      if (plots.recordset.length !== plotIds.length) {
        const conflict = new Error("One or more plots are applied for but not yet booked, on hold, inactive, or already converted");
        conflict.status = 409;
        throw conflict;
      }
      const first = plots.recordset[0];
      if (!plots.recordset.every((p) => p.ProjectId === first.ProjectId && p.BlockId === first.BlockId)) {
        const invalid = new Error("All converted plots must belong to the same project and block");
        invalid.status = 400;
        throw invalid;
      }
      if (villaType && villaType.ProjectId !== first.ProjectId) {
        const invalid = new Error("The villa type belongs to a different project");
        invalid.status = 400;
        throw invalid;
      }
      if (plotIds.length > 1) {
        const adjacency = await tx.request().query(`
          SELECT PlotId, AdjacentPlotId FROM dbo.PlotAdjacency
          WHERE PlotId IN (${plotIds.join(",")}) AND AdjacentPlotId IN (${plotIds.join(",")})
        `);
        const neighbours = new Map(plotIds.map((id) => [id, new Set()]));
        adjacency.recordset.forEach(({ PlotId, AdjacentPlotId }) => {
          neighbours.get(PlotId)?.add(AdjacentPlotId);
          neighbours.get(AdjacentPlotId)?.add(PlotId);
        });
        const connected = new Set([plotIds[0]]);
        const queue = [plotIds[0]];
        while (queue.length) {
          const current = queue.shift();
          for (const next of neighbours.get(current) || []) {
            if (!connected.has(next)) { connected.add(next); queue.push(next); }
          }
        }
        if (connected.size !== plotIds.length) {
          const invalid = new Error("Selected plots must form one connected adjacent group before conversion");
          invalid.status = 409;
          throw invalid;
        }
      }
      const area = superBuiltUpArea ?? builtUpArea;
      // A bare name (the plot's own, e.g. "P-100") is given the same
      // SHORT/BLOCK/ prefix every other unit carries, so the villa and its DPR
      // chains ("SW/A/P-100/Bedroom 1") read like the rest of the system.
      const villaName = await fullVillaName(tx, first.ProjectId, first.BlockId, unitName);
      // A clear message instead of the name index's raw error.
      const nameTaken = (await tx.request().input("p", sql.Int, first.ProjectId).input("n", sql.NVarChar(100), villaName)
        .query("SELECT TOP 1 Id FROM dbo.UnitMaster WHERE ProjectId = @p AND UnitName = @n")).recordset[0];
      if (nameTaken) { const dup = new Error(`${villaName} is already used by another unit in this project — choose another villa name`); dup.status = 409; throw dup; }
      const created = await tx.request()
        .input("pid", sql.Int, first.ProjectId).input("bid", sql.Int, first.BlockId)
        .input("name", sql.NVarChar(100), villaName).input("type", sql.NVarChar(50), resolvedType.unitType)
        .input("layoutTypeId", sql.Int, resolvedType.layoutTypeId)
        .input("kind", sql.NVarChar(20), unitKind)
        .input("area", sql.Decimal(18, 2), area).input("rate", sql.Decimal(18, 2), villaRate)
        .input("bua", sql.Decimal(18, 2), builtUpArea).input("sbu", sql.Decimal(18, 2), superBuiltUpArea)
        .input("villaType", sql.Int, villaType?.Id ?? null)
        .input("by", sql.Int, req.user?.userId || null)
        .query(`INSERT INTO dbo.UnitMaster (ProjectId, BlockId, UnitName, UnitType, LayoutTypeId, UnitKind, AreaSqFt, BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt, VillaTypeId, RatePerSqFt, IsActive, CreatedBy, CreatedAt)
                OUTPUT INSERTED.Id VALUES (@pid, @bid, @name, @type, @layoutTypeId, @kind, @area, @bua, @sbu, @villaType, @rate, 1, @by, SYSDATETIME())`);
      const unitId = created.recordset[0].Id;
      await syncUnitRooms(tx, unitId, { removeUnused: false, createdBy: req.user?.userId || null, villaTool: true });
      await tx.request().input("uid", sql.Int, unitId)
        .query(`UPDATE dbo.PlotMaster SET ConvertedUnitId = @uid, ConvertedAt = SYSDATETIME(), UpdatedAt = SYSDATETIME()
                WHERE Id IN (${plotIds.join(",")})`);
      // A plotted block has no floors, so its villas sit in the block's
      // floorless row (FloorNo = -1) — what makes them show in Room Master and
      // DPR pickers. Labelled with the asset kind's own name, e.g. "Villa".
      await tx.request().input("pid", sql.Int, first.ProjectId).input("bid", sql.Int, first.BlockId).input("kind", sql.NVarChar(20), unitKind).query(`
        DECLARE @n INT = (SELECT COUNT(*) FROM dbo.UnitMaster u WHERE u.BlockId = @bid AND u.IsActive = 1 AND u.FloorNo IS NULL AND NOT EXISTS (SELECT 1 FROM dbo.CrmConstructedAssetKind lk WHERE lk.Code = u.UnitKind AND lk.IsLand = 1));
        IF EXISTS (SELECT 1 FROM dbo.CrmProjectAutoSetupFloor WHERE BlockId = @bid AND FloorNo = -1 AND IsActive = 1)
          UPDATE dbo.CrmProjectAutoSetupFloor SET UnitCount = @n, HasUnits = 1, UpdatedAt = SYSDATETIME() WHERE BlockId = @bid AND FloorNo = -1 AND IsActive = 1;
        ELSE
          INSERT INTO dbo.CrmProjectAutoSetupFloor (ProjectId, BlockId, FloorNo, FloorLabel, UnitCount, HasUnits, IsGenerated, IsActive, CreatedAt)
          VALUES (@pid, @bid, -1, (SELECT TOP 1 Name FROM dbo.CrmConstructedAssetKind WHERE Code = @kind), @n, 1, 1, 1, SYSDATETIME());`);
      // DPR follows conversion: the villa's rooms get their work chains now.
      // The villa type's rooms sit on its floors (G, 1, 2 …) before DPR is wired.
      await require("../services/villaComposition").applyStoreys(tx, unitId);
      const dpr = await require("../services/autoDprChains").createChainsForUnit(tx, unitId, req.user?.email || req.user?.name || null);
      await tx.commit();
      await bumpCacheVersion("unit-master");
      await bumpFlatMasterCaches(); // Room Master lists the villa at once, not after its cache expires
      await logAudit({ module: "PlotConversion", recordId: unitId, recordNo: villaName, action: "Converted",
        changedBy: req.user?.userId ?? null,
        notes: `Plots ${plotIds.join(", ")} -> villa ${villaName}; ${dpr.created} DPR chain(s)${dpr.skipped.length ? `; no steps yet for ${dpr.skipped.join(", ")}` : ""}` }).catch(() => {});
      res.status(201).json({ success: true, UnitId: unitId, UnitName: villaName, PlotIds: plotIds, DprChainsCreated: dpr.created, DprRoomsWithoutTemplate: dpr.skipped });
    } catch (e) {
      try { await tx.rollback(); } catch (rbErr) { console.error("[auto-setup] convert-plots rollback:", rbErr.message); }
      throw e;
    }
  } catch (e) {
    if (e instanceof LayoutValidationError) return res.status(400).json({ error: e.message });
    console.error("[auto-setup] POST convert-plots:", e.message);
    if (res.headersSent) return; // the request already timed out and was answered
    res.status(e.status || 500).json({ error: e.message });
  }
});

// POST /projects/:projectId/villas/fill-dpr — gives every villa room that
// has no DPR chain yet the step list of a room of its type, now that one
// exists (e.g. a Store Room step list created in Dependency Master after the
// villas were built). Rooms that already have a chain are never touched;
// types still without any step list are reported back.
router.post("/projects/:projectId/villas/fill-dpr", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const projectId = Number(req.params.projectId);
  if (!Number.isInteger(projectId) || projectId <= 0) return res.status(400).json({ error: "Invalid project" });
  if (!assertProjectAllowed(req, res, projectId)) return;
  const pool = getPool();
  const r = await require("../services/autoDprChains").fillChainlessVillaRooms(pool, { projectId, actor: req.user?.email || req.user?.name || null });
  if (r.chainsCreated) { await bumpCacheVersion("unit-master"); await bumpFlatMasterCaches(); }
  res.json({ success: r.failed.length === 0, ...r });
});

// The full name a villa is stored under: a bare name ("V-21", "Rose Villa")
// gets the same SHORT/BLOCK/ prefix every unit carries; a name that already
// has "/" in it is taken as given.
async function fullVillaName(db, projectId, blockId, name) {
  const n = String(name || "").trim();
  if (!n || n.includes("/")) return n;
  const proj = await getProject(db, projectId);
  const blk = (await db.request().input("b", sql.Int, blockId).query("SELECT BlockName FROM dbo.BlockMaster WHERE Id = @b")).recordset[0];
  const short = proj ? resolveShortCode(proj) : "";
  return short && blk?.BlockName ? `${short}/${String(blk.BlockName).trim()}/${n}` : n;
}

// Rename a built villa. Its DPR chains are renamed with it (each in its own
// naming style), and so are its live bookings / applications, so every screen
// shows the new name; dead and transferred sales keep the name they had.
// POST /villas/:unitId/add-missing-rooms — a built villa brought up to its
// type's floor plan: the plan's rooms it lacks are ADDED (floor + DPR steps);
// existing rooms, their names and their work are never touched.
// ?dryRun=1 reports what would be added and changes nothing.
router.post("/villas/:unitId/add-missing-rooms", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const unitId = Number(req.params.unitId);
  if (!Number.isInteger(unitId) || unitId <= 0) return res.status(400).json({ error: "Invalid villa" });
  const dryRun = req.query.dryRun === "1" || req.body?.dryRun === true;
  const pool = getPool();
  const tx = pool.transaction();
  await tx.begin();
  try {
    const { addMissingPlanRooms } = require("../services/villaComposition");
    const r = await addMissingPlanRooms(tx, unitId, req.user?.userId || null);
    if (dryRun || !r.added) await tx.rollback(); else await tx.commit();
    if (!dryRun && r.added) { await bumpCacheVersion("unit-master"); await bumpFlatMasterCaches(); }
    res.json({ success: true, dryRun, ...r,
      message: !r.added ? "Already has every room in its floor plan"
        : `${dryRun ? "Would add" : "Added"} ${r.added} room(s)${r.withoutSteps.length ? ` — ${r.withoutSteps.length} without DPR steps yet (no step list for their room type)` : ""}` });
  } catch (e) {
    try { await tx.rollback(); } catch (_) { /* rolled back */ }
    res.status(e.status || 500).json({ error: e.status ? e.message : "Couldn't add the rooms" });
  }
});

// POST /projects/:projectId/villas/add-missing-rooms — the same for every
// typed villa in the project, each in its own transaction. ?dryRun=1 reports only.
router.post("/projects/:projectId/villas/add-missing-rooms", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const projectId = Number(req.params.projectId);
  if (!Number.isInteger(projectId) || projectId <= 0) return res.status(400).json({ error: "Invalid project" });
  if (!assertProjectAllowed(req, res, projectId)) return;
  const dryRun = req.query.dryRun === "1" || req.body?.dryRun === true;
  const pool = getPool();
  const villaTypeId = req.query.villaTypeId ? Number(req.query.villaTypeId) : null;
  const villas = (await pool.request().input("p", sql.Int, projectId).input("vt", sql.Int, Number.isInteger(villaTypeId) ? villaTypeId : null).query(`
    SELECT DISTINCT u.Id, u.UnitName FROM dbo.UnitMaster u
    JOIN dbo.PlotMaster p ON p.ConvertedUnitId = u.Id AND p.IsActive = 1
    JOIN dbo.VillaTypeMaster v ON v.Id = u.VillaTypeId AND v.IsActive = 1 AND v.LayoutTypeId IS NOT NULL
    WHERE u.ProjectId = @p AND u.IsActive = 1 AND (@vt IS NULL OR u.VillaTypeId = @vt) ORDER BY u.UnitName`)).recordset;
  const { addMissingPlanRooms } = require("../services/villaComposition");
  const changed = []; const failed = [];
  let added = 0;
  for (const v of villas) {
    const tx = pool.transaction();
    await tx.begin();
    try {
      const r = await addMissingPlanRooms(tx, v.Id, req.user?.userId || null);
      if (dryRun || !r.added) await tx.rollback(); else await tx.commit();
      if (r.added) { added += r.added; changed.push({ villa: v.UnitName, added: r.added, withoutSteps: r.withoutSteps.length }); }
    } catch (e) {
      try { await tx.rollback(); } catch (_) { /* rolled back */ }
      failed.push(`${v.UnitName}: ${e.message}`);
    }
  }
  if (!dryRun && added) { await bumpCacheVersion("unit-master"); await bumpFlatMasterCaches(); }
  res.json({ success: failed.length === 0, dryRun, villas: villas.length, roomsAdded: added, changed, failed });
});

router.post("/villas/:unitId/rename", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const unitId = Number(req.params.unitId);
  const raw = String(req.body?.UnitName || "").trim();
  if (!Number.isInteger(unitId) || unitId <= 0) return res.status(400).json({ error: "Invalid villa" });
  if (!raw || raw.length > 80) return res.status(400).json({ error: "Enter a villa name of up to 80 characters" });
  const pool = getPool();
  const tx = pool.transaction();
  await tx.begin();
  const fail = async (status, error) => { try { await tx.rollback(); } catch (_) { /* rolled back */ } return res.status(status).json({ error }); };
  try {
    await tx.request().query("SET XACT_ABORT ON");
    const unit = (await tx.request().input("u", sql.Int, unitId).query(`
      SELECT u.Id, u.UnitName, u.ProjectId, u.BlockId FROM dbo.UnitMaster u WITH (UPDLOCK)
      WHERE u.Id = @u AND u.IsActive = 1 AND EXISTS (SELECT 1 FROM dbo.PlotMaster p WHERE p.ConvertedUnitId = u.Id AND p.IsActive = 1)`)).recordset[0];
    if (!unit) return fail(404, "That is not an active villa built on a plot");
    const name = await fullVillaName(tx, unit.ProjectId, unit.BlockId, raw);
    if (name.length > 100) return fail(400, "The full name is too long — shorten it");
    if (name === unit.UnitName) return fail(400, "That is already the villa's name");
    const taken = (await tx.request().input("p", sql.Int, unit.ProjectId).input("n", sql.NVarChar(100), name).input("u", sql.Int, unitId)
      .query("SELECT TOP 1 Id FROM dbo.UnitMaster WHERE ProjectId = @p AND UnitName = @n AND Id <> @u")).recordset[0];
    if (taken) return fail(409, `${name} is already used by another unit in this project`);
    // Chain names: re-built in each chain's own style from its room.
    const { aliasFormatOf, buildAlias } = require("../services/autoDprChains");
    const chains = (await tx.request().input("u", sql.Int, unitId).query(`
      SELECT d.Id, d.Alias, r.RoomName FROM dbo.DependencyMaster d JOIN dbo.RoomMaster r ON r.Id = d.RoomId WHERE d.FlatId = @u`)).recordset;
    await tx.request().input("u", sql.Int, unitId).input("n", sql.NVarChar(100), name)
      .query("UPDATE dbo.UnitMaster SET UnitName = @n, UpdatedAt = SYSDATETIME() WHERE Id = @u");
    let renamedChains = 0;
    for (const c of chains) {
      const style = aliasFormatOf({ Alias: c.Alias, UnitName: unit.UnitName, RoomName: c.RoomName });
      if (!style) continue; // a hand-named chain keeps its name
      await tx.request().input("id", sql.Int, c.Id).input("a", sql.NVarChar(200), buildAlias(style, name, c.RoomName).slice(0, 200))
        .query("UPDATE dbo.DependencyMaster SET Alias = @a, UpdatedAt = SYSDATETIME() WHERE Id = @id");
      renamedChains++;
    }
    const sales = await tx.request().input("u", sql.Int, unitId).input("n", sql.NVarChar(100), name).query(`
      UPDATE dbo.CrmBooking SET UnitNo = @n, UpdatedAt = SYSDATETIME()
      WHERE UnitId = @u AND IsActive = 1 AND Status NOT IN ${DEAD_BOOKING_SQL};
      UPDATE dbo.CrmApplication SET InterestedUnit = @n, UpdatedAt = SYSDATETIME()
      WHERE PreferredUnitId = @u AND IsActive = 1 AND Status NOT IN (N'Rejected', N'Cancelled', N'Expired');`);
    await tx.commit();
    await bumpCacheVersion("unit-master");
    await bumpFlatMasterCaches();
    await logAudit({ module: "PlotConversion", recordId: unitId, recordNo: name, action: "VillaRenamed",
      changedBy: req.user?.userId ?? null, notes: `${unit.UnitName} -> ${name}; ${renamedChains} DPR chain(s) renamed` }).catch(() => {});
    res.json({ success: true, UnitName: name, chainsRenamed: renamedChains, bookingsUpdated: sales.rowsAffected[0] || 0, applicationsUpdated: sales.rowsAffected[1] || 0 });
  } catch (e) {
    try { await tx.rollback(); } catch (_) { /* rolled back */ }
    console.error("[auto-setup] POST villa rename:", e.message);
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

// Give a villa that is already built its villa type (or a different one), and
// rebuild its rooms floor by floor from the type's plan. For villas converted
// before their type had a plan, or built to the wrong type. Allowed only while
// no DPR work has started on it (the same test undo uses): its rooms and
// chains are still untouched stubs, so they are re-cut to the plan. Rooms of a
// category the plan keeps return with their Id and their chain; new rooms get
// fresh chains; rooms the plan drops are retired with their chains.
router.post("/villas/:unitId/villa-type", requirePageRight("crm-auto-project-setup", "edit"), async (req, res) => {
  const unitId = Number(req.params.unitId);
  const villaTypeId = Number(req.body?.VillaTypeId);
  if (!Number.isInteger(unitId) || unitId <= 0) return res.status(400).json({ error: "Invalid villa" });
  if (!Number.isInteger(villaTypeId) || villaTypeId <= 0) return res.status(400).json({ error: "Choose a villa type" });
  const pool = getPool();
  const tx = pool.transaction();
  await tx.begin();
  const fail = async (status, error) => { try { await tx.rollback(); } catch (_) { /* already rolled back */ } return res.status(status).json({ error }); };
  try {
    await tx.request().query("SET XACT_ABORT ON");
    const q = (text) => tx.request().input("u", sql.Int, unitId).input("vt", sql.Int, villaTypeId).query(text);
    const unit = (await q(`SELECT u.Id, u.UnitName, u.ProjectId, u.VillaTypeId FROM dbo.UnitMaster u WITH (UPDLOCK)
                           WHERE u.Id = @u AND u.IsActive = 1
                             AND EXISTS (SELECT 1 FROM dbo.PlotMaster p WHERE p.ConvertedUnitId = u.Id AND p.IsActive = 1)`)).recordset[0];
    if (!unit) return fail(404, "That is not an active villa built on a plot");
    const vt = (await q(`SELECT v.Id, v.Code, v.Name, v.ProjectId, v.LayoutTypeId, l.Label AS LayoutLabel
                         FROM dbo.VillaTypeMaster v LEFT JOIN dbo.RoomLayoutType l ON l.Id = v.LayoutTypeId AND l.IsActive = 1
                         WHERE v.Id = @vt AND v.IsActive = 1`)).recordset[0];
    if (!vt) return fail(400, "Select an active villa type");
    if (vt.ProjectId !== unit.ProjectId) return fail(400, "That villa type belongs to a different project");
    if (!vt.LayoutLabel) return fail(400, `${vt.Name} has no rooms yet — set them with Rooms in Villa types first`);
    // Same booking/hold/application lock every other structural change in
    // this file checks first (block delete, plot unconvert, …) — without
    // it, a villa's type/layout/DPR plan could be swapped out from under
    // an active sale with no error and no record that the sold layout
    // changed.
    const lock = await getUnitLockReason(tx, unitId);
    if (lock) return fail(409, `${unit.UnitName} ${lock} — its type can't be changed now`);
    const work = (await q(`
      SELECT
        (SELECT COUNT(*) FROM dbo.DependencyActivityAssignment a
           JOIN dbo.DependencyMasterActivity x ON x.Id = a.DependencyMasterActivityId
           JOIN dbo.DependencyMaster d ON d.Id = x.DependencyMasterId
          WHERE d.FlatId = @u AND (ISNULL(a.Status, N'PENDING') NOT IN (N'PENDING', N'CANCELLED') OR a.EngineerId IS NOT NULL OR a.StartDate IS NOT NULL)) AS Steps,
        (SELECT COUNT(*) FROM dbo.DailyLabourEntry l JOIN dbo.RoomMaster r ON r.Id = l.RoomId WHERE r.UnitId = @u) AS Labour,
        (SELECT COUNT(*) FROM dbo.ActivityBlueprintAnnotation b JOIN dbo.RoomMaster r ON r.Id = b.RoomId WHERE r.UnitId = @u) AS Drawings,
        (SELECT COUNT(*) FROM dbo.DprLayoutDrawing ld WHERE ld.UnitId = @u AND ld.ScopeLevel = 'room' AND ld.RemovedAt IS NULL) AS Blueprints`)).recordset[0];
    if (work.Steps || work.Labour || work.Drawings || work.Blueprints) {
      return fail(409, `Work has started on ${unit.UnitName} (${work.Steps} step(s), ${work.Labour} labour entr(ies), ${work.Drawings + work.Blueprints} drawing(s)) — its rooms can't be re-cut now`);
    }
    // Each chain's naming style, read now while its name still matches its room.
    const { aliasFormatOf, buildAlias } = require("../services/autoDprChains");
    const styleByChain = new Map((await q(`
      SELECT d.Id, d.Alias, r.RoomName, u.UnitName FROM dbo.DependencyMaster d
      JOIN dbo.RoomMaster r ON r.Id = d.RoomId JOIN dbo.UnitMaster u ON u.Id = d.FlatId
      WHERE d.FlatId = @u`)).recordset.map((c) => [c.Id, aliasFormatOf(c)]));
    // 1. Retire the old chains. Their (untouched) steps keep their status —
    //    nobody cancelled that work; the chain is simply no longer live, and
    //    every list and count reads live chains only.
    await q("UPDATE dbo.DependencyMaster SET IsActive = 0, UpdatedAt = SYSDATETIME() WHERE FlatId = @u AND IsActive = 1");
    await q("UPDATE dbo.RoomMaster SET IsActive = 0, UpdatedAt = SYSDATETIME() WHERE UnitId = @u AND IsActive = 1 AND RoomCategoryId IS NOT NULL");
    // 2. The type and its own layout. Its areas too when asked — never once
    //    the villa is sold, so an agreed price can't move under the buyer.
    await q("UPDATE dbo.UnitMaster SET VillaTypeId = @vt, LayoutTypeId = (SELECT LayoutTypeId FROM dbo.VillaTypeMaster WHERE Id = @vt), UpdatedAt = SYSDATETIME() WHERE Id = @u");
    let areasTaken = false;
    if (req.body?.TakeAreas === true) {
      const sold = (await q(`SELECT TOP 1 BookingNo FROM dbo.CrmBooking WHERE UnitId = @u AND IsActive = 1 AND Status NOT IN ${DEAD_BOOKING_SQL}`)).recordset[0];
      if (sold) return fail(409, `${unit.UnitName} is booked (${sold.BookingNo}) — its areas can't change now. Change the type without taking its areas.`);
      await q(`UPDATE u SET BuiltUpAreaSqFt = v.BuiltUpAreaSqFt, SuperBuiltUpAreaSqFt = v.SuperBuiltUpAreaSqFt,
                 AreaSqFt = COALESCE(v.SuperBuiltUpAreaSqFt, v.BuiltUpAreaSqFt)
               FROM dbo.UnitMaster u JOIN dbo.VillaTypeMaster v ON v.Id = @vt WHERE u.Id = @u`);
      areasTaken = true;
    }
    await tx.request().input("u", sql.Int, unitId).input("l", sql.NVarChar(50), vt.LayoutLabel).query("UPDATE dbo.UnitMaster SET UnitType = @l WHERE Id = @u");
    // 3. Rooms from the plan (an inactive room of the same category comes back first), then their floors.
    const sync = await syncUnitRooms(tx, unitId, { removeUnused: false, createdBy: req.user?.userId || null, villaTool: true });
    await require("../services/villaComposition").applyStoreys(tx, unitId);
    // 4. A returning room gets its own chain back (steps restored, alias renamed with the room).
    const revived = await q(`
      UPDATE d SET IsActive = 1, UpdatedAt = SYSDATETIME()
      OUTPUT INSERTED.Id
      FROM dbo.DependencyMaster d
      JOIN dbo.RoomMaster r ON r.Id = d.RoomId AND r.IsActive = 1
      WHERE d.FlatId = @u AND d.IsActive = 0
        AND d.Id = (SELECT MAX(d2.Id) FROM dbo.DependencyMaster d2 WHERE d2.RoomId = d.RoomId)`);
    // Renamed after its room (the sync may have renumbered it), in the chain's own style.
    if (revived.recordset.length) {
      const named = (await tx.request().query(`
        SELECT d.Id, r.RoomName, u.UnitName FROM dbo.DependencyMaster d
        JOIN dbo.RoomMaster r ON r.Id = d.RoomId JOIN dbo.UnitMaster u ON u.Id = d.FlatId
        WHERE d.Id IN (${revived.recordset.map((r) => r.Id).join(",")})`)).recordset;
      for (const c of named) {
        const style = styleByChain.get(c.Id) || { sep: "/", unitCase: "asIs", roomCase: "asIs" };
        await tx.request().input("id", sql.Int, c.Id).input("a", sql.NVarChar(200), buildAlias(style, c.UnitName, c.RoomName).slice(0, 200))
          .query("UPDATE dbo.DependencyMaster SET Alias = @a WHERE Id = @id");
      }
    }
    if (revived.recordset.length) {
      await tx.request().query(`
        UPDATE a SET Status = ISNULL(a.PreCancelStatus, N'PENDING'), PreCancelStatus = NULL, UpdatedAt = SYSDATETIME()
        FROM dbo.DependencyActivityAssignment a
        JOIN dbo.DependencyMasterActivity x ON x.Id = a.DependencyMasterActivityId
        WHERE x.DependencyMasterId IN (${revived.recordset.map((r) => r.Id).join(",")}) AND a.Status = N'CANCELLED'`);
    }
    // 5. Brand-new rooms get chains copied from a room of the same kind.
    const dpr = await require("../services/autoDprChains").createChainsForUnit(tx, unitId, req.user?.email || req.user?.name || null);
    await tx.commit();
    await bumpCacheVersion("unit-master");
    await bumpFlatMasterCaches();
    const rooms = (await pool.request().input("u", sql.Int, unitId).query("SELECT COUNT(*) AS n FROM dbo.RoomMaster WHERE UnitId = @u AND IsActive = 1")).recordset[0].n;
    await logAudit({ module: "PlotConversion", recordId: unitId, recordNo: unit.UnitName, action: "VillaTypeSet",
      changedBy: req.user?.userId ?? null,
      notes: `${unit.UnitName} -> ${vt.Code} ${vt.Name}; ${rooms} room(s); ${revived.recordset.length} chain(s) kept, ${dpr.created} new${dpr.skipped.length ? `; no steps yet for ${dpr.skipped.join(", ")}` : ""}` }).catch(() => {});
    res.json({ success: true, rooms, chainsKept: revived.recordset.length, chainsCreated: dpr.created, roomsWithoutSteps: dpr.skipped, created: sync.created, areasTaken });
  } catch (e) {
    try { await tx.rollback(); } catch (_) { /* already rolled back */ }
    console.error("[auto-setup] POST villa-type:", e.message);
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

// Undo a plot -> villa conversion made by mistake. Allowed only while nothing
// real hangs on the villa: no booking / application / hold on it, and no DPR
// work started (every step still an untouched PENDING stub, no labour or
// drawings on its rooms). Nothing is deleted: the villa, its rooms and its
// stub chains are deactivated and the plot is freed to convert again.
router.post("/plots/unconvert", requirePageRight("crm-auto-project-setup", "delete"), async (req, res) => {
  const unitId = Number(req.body?.UnitId);
  if (!Number.isInteger(unitId) || unitId <= 0) return res.status(400).json({ error: "UnitId is required" });
  const pool = getPool();
  const tx = pool.transaction();
  await tx.begin();
  try {
    const q = (text) => tx.request().input("u", sql.Int, unitId).query(text);
    const plots = (await q("SELECT Id, PlotName FROM dbo.PlotMaster WITH (UPDLOCK) WHERE ConvertedUnitId = @u")).recordset;
    if (!plots.length) { await tx.rollback(); return res.status(404).json({ error: "That unit was not converted from a plot" }); }
    const lock = await getUnitLockReason(tx, unitId);
    if (lock) { await tx.rollback(); return res.status(409).json({ error: `The villa ${lock} — release it first` }); }
    const work = (await q(`
      SELECT
        (SELECT COUNT(*) FROM dbo.DependencyActivityAssignment a
           JOIN dbo.DependencyMasterActivity x ON x.Id = a.DependencyMasterActivityId
           JOIN dbo.DependencyMaster d ON d.Id = x.DependencyMasterId
          WHERE d.FlatId = @u AND (ISNULL(a.Status, N'PENDING') <> N'PENDING' OR a.EngineerId IS NOT NULL OR a.StartDate IS NOT NULL)) AS Steps,
        (SELECT COUNT(*) FROM dbo.DailyLabourEntry l JOIN dbo.RoomMaster r ON r.Id = l.RoomId WHERE r.UnitId = @u) AS Labour,
        (SELECT COUNT(*) FROM dbo.ActivityBlueprintAnnotation b JOIN dbo.RoomMaster r ON r.Id = b.RoomId WHERE r.UnitId = @u) AS Drawings`)).recordset[0];
    if (work.Steps || work.Labour || work.Drawings) {
      await tx.rollback();
      return res.status(409).json({ error: `Work has started on this villa (${work.Steps} step(s) allocated or progressed, ${work.Labour} labour entr(ies), ${work.Drawings} drawing note(s)) — it can't be undone` });
    }
    const villaName = (await q("SELECT UnitName FROM dbo.UnitMaster WHERE Id = @u")).recordset[0]?.UnitName || `Unit #${unitId}`;
    // The chains are retired; their (untouched) steps keep their status —
    // a retired chain is out of every list and count, not "cancelled" work.
    const retired = await q("UPDATE dbo.DependencyMaster SET IsActive = 0, UpdatedAt = SYSDATETIME() WHERE FlatId = @u AND IsActive = 1");
    await q("UPDATE dbo.RoomMaster SET IsActive = 0, UpdatedAt = SYSDATETIME() WHERE UnitId = @u AND IsActive = 1");
    // Renamed as it retires: UnitMaster's name index also counts inactive rows,
    // so keeping the name would stop this plot ever being converted again.
    await q("UPDATE dbo.UnitMaster SET IsActive = 0, UnitName = LEFT(UnitName, 80) + N' ~undone ' + CAST(Id AS NVARCHAR(12)), UpdatedAt = SYSDATETIME() WHERE Id = @u");
    await q("UPDATE dbo.PlotMaster SET ConvertedUnitId = NULL, ConvertedAt = NULL, UpdatedAt = SYSDATETIME() WHERE ConvertedUnitId = @u");
    await tx.commit();
    await bumpCacheVersion("unit-master");
    await bumpFlatMasterCaches();
    await logAudit({ module: "PlotConversion", recordId: unitId, recordNo: villaName, action: "ConversionUndone",
      changedBy: req.user?.userId ?? null,
      notes: `Villa ${villaName} retired; ${retired.rowsAffected[0]} DPR chain(s) retired; plots ${plots.map((p) => p.PlotName).join(", ")} freed` }).catch(() => {});
    res.json({ success: true, PlotIds: plots.map((p) => p.Id), message: `Conversion undone — ${plots.map((p) => p.PlotName).join(", ")} can be converted again` });
  } catch (e) {
    try { await tx.rollback(); } catch (_) { /* already rolled back */ }
    console.error("[auto-setup] POST unconvert:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /projects/:projectId/plot-summary — what a plotted project's setup page
// needs at a glance: where its land stands (available / held / sold / built
// on), its villa types and whether each has a room layout, and how far the
// villas are wired into DPR. Counts only; one round trip.
router.get("/projects/:projectId/plot-summary", requirePageRight("crm-auto-project-setup", "view"), async (req, res) => {
  const projectId = parseInt(req.params.projectId, 10);
  if (!Number.isFinite(projectId)) return res.status(400).json({ error: "Invalid project" });
  try {
    const r = await getPool().request().input("p", sql.Int, projectId).query(`
      WITH plots AS (
        SELECT p.Id, p.ConvertedUnitId,
          CASE
            WHEN EXISTS (SELECT 1 FROM dbo.CrmBookingPlot bp JOIN dbo.CrmBooking b ON b.Id = bp.BookingId
                         WHERE bp.PlotId = p.Id AND bp.Status = N'Active' AND b.IsActive = 1
                           AND b.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}) THEN 'Sold'
            WHEN EXISTS (SELECT 1 FROM dbo.CrmApplicationPlot ap JOIN dbo.CrmApplication a ON a.Id = ap.ApplicationId
                         WHERE ap.PlotId = p.Id AND ap.Status = N'Active' AND a.IsActive = 1
                           AND a.Status NOT IN (N'Rejected', N'Cancelled', N'Expired', N'Converted'))
              OR EXISTS (SELECT 1 FROM dbo.CrmInventoryHold h WHERE h.EntityType = N'Plot' AND h.EntityId = p.Id
                         AND h.Status = N'Active' AND h.HoldUntil > SYSDATETIME()) THEN 'Held'
            ELSE 'Available' END AS LandState
        FROM dbo.PlotMaster p WHERE p.ProjectId = @p AND p.IsActive = 1
      ),
      villas AS (
        SELECT DISTINCT u.Id FROM dbo.UnitMaster u JOIN plots pl ON pl.ConvertedUnitId = u.Id WHERE u.IsActive = 1
      )
      SELECT
        (SELECT COUNT(*) FROM plots) AS Plots,
        (SELECT COUNT(*) FROM plots WHERE LandState = 'Available' AND ConvertedUnitId IS NULL) AS Available,
        (SELECT COUNT(*) FROM plots WHERE LandState = 'Held') AS Held,
        (SELECT COUNT(*) FROM plots WHERE LandState = 'Sold') AS Sold,
        (SELECT COUNT(*) FROM plots WHERE ConvertedUnitId IS NOT NULL) AS BuiltOn,
        (SELECT COUNT(*) FROM villas) AS Villas,
        (SELECT COUNT(*) FROM villas v WHERE EXISTS (SELECT 1 FROM dbo.DependencyMaster d WHERE d.FlatId = v.Id AND d.IsActive = 1)) AS VillasWithDpr,
        (SELECT COUNT(*) FROM dbo.RoomMaster r JOIN villas v ON v.Id = r.UnitId
           WHERE r.IsActive = 1 AND NOT EXISTS (SELECT 1 FROM dbo.DependencyMaster d WHERE d.RoomId = r.Id AND d.IsActive = 1)) AS VillaRoomsWithoutDpr,
        (SELECT COUNT(*) FROM dbo.VillaTypeMaster vt WHERE vt.ProjectId = @p AND vt.IsActive = 1) AS VillaTypes,
        (SELECT COUNT(*) FROM dbo.VillaTypeMaster vt JOIN dbo.RoomLayoutType l ON l.Id = vt.LayoutTypeId AND l.IsActive = 1
           WHERE vt.ProjectId = @p AND vt.IsActive = 1) AS VillaTypesWithLayout,
        (SELECT COUNT(*) FROM dbo.PlotMaster p WHERE p.ProjectId = @p AND p.IsActive = 1 AND p.ConvertedUnitId IS NULL AND p.PlannedVillaTypeId IS NOT NULL) AS PlannedNotBuilt
    `);
    res.json(r.recordset[0]);
  } catch (e) {
    console.error("[auto-setup] GET plot-summary:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
