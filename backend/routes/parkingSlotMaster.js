const express = require("express");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
// A slot (by id) and any project / block given must be inside the user's projects.
require("../services/projectScope").setupScopeGuard(router, { idPaths: [["/", "slot"]] });
const { requireAnyPageRight } = require("../middleware/requirePageRight");
const { getPool, sql } = require("../db");
const { getParkingSlotLockReason, getParkingSlotHardDeleteBlockers } = require("../services/crmHierarchyLocks");
const { PARKING_TYPES } = require("../constants/parkingTypes");
const { sortNatural } = require("../utils/routeHelpers");
const { bumpFlatMasterCaches } = require("../services/unitLayout");
const { projectPredicate } = require("../services/projectScope");

bumpCacheVersion("parking-slot-master").catch(() => {});

async function bumpParkingSlotHierarchyCaches() {
  await Promise.all([
    bumpCacheVersion("parking-slot-master"),
    bumpCacheVersion("parking-master"),
    bumpCacheVersion("block-master"),
    bumpCacheVersion("unit-master"),
    bumpFlatMasterCaches(),
  ]);
}

async function validateSlotPayload(pool, body) {
  const { ProjectId, BlockId, SlotNo, ParkingType } = body || {};
  const projectId = parseInt(ProjectId, 10);
  if (!Number.isFinite(projectId) || projectId <= 0) {
    return { error: "Valid ProjectId is required" };
  }
  const slotNo = typeof SlotNo === "string" ? SlotNo.trim() : "";
  if (!slotNo) {
    return { error: "SlotNo is required" };
  }
  if (!PARKING_TYPES.includes(ParkingType)) {
    return { error: `Invalid ParkingType. Must be: ${PARKING_TYPES.join(", ")}` };
  }
  const blockId = BlockId !== undefined && BlockId !== null && BlockId !== "" ? parseInt(BlockId, 10) : null;
  if (BlockId !== undefined && BlockId !== null && BlockId !== "" && (!Number.isFinite(blockId) || blockId <= 0)) {
    return { error: "Invalid BlockId" };
  }
  if (blockId !== null) {
    const blk = await pool
      .request()
      .input("bid", sql.Int, blockId)
      .query("SELECT Id, ProjectId FROM dbo.BlockMaster WHERE Id = @bid");
    if (!blk.recordset.length) {
      return { error: "Selected Block not found" };
    }
    if (Number(blk.recordset[0].ProjectId) !== projectId) {
      return { error: "Selected Block does not belong to the chosen Project" };
    }
  }
  return { projectId, blockId, slotNo, parkingType: ParkingType };
}

// Shared lock check — moved to services/crmHierarchyLocks.js. Mirrors
// unitMaster.js's getUnitLockReason exactly, using the same join shape
// parkingMatrix.js uses to compute Status, so "locked" here can never drift
// from what the matrix shows.

// GET all parking slots — includes per-row lock fields (same shape as
// unitMaster.js's LockBookingNo/LockHoldId) so the grid can grey out
// Edit/Delete without a second round trip, and matches the matrix's
// Blocked/Booked/OnHold/Available precedence exactly.
router.get("/", cache("parking-slot-master", 300), async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT
        s.Id, s.ProjectId, e.name AS ProjectName, e.company_id AS CompanyId,
        s.BlockId, b.BlockName,
        s.SlotNo, s.ParkingType, s.IsActive,
        s.CreatedAt, s.UpdatedAt,
        pa.Id AS LockAllotmentId, pa.BookingId AS LockBookingId,
        pa.RateSnapshot AS AllottedCharge, pa.GstRateSnapshot AS AllottedGstRate,
        pa.TotalAmount AS AllottedTotalAmount, pa.ParkingMasterId AS AllottedParkingMasterId,
        bk.BookingNo AS LockBookingNo, a.ApplicantName AS LockApplicantName,
        h.Id AS LockHoldId, h.HoldUntil AS LockHoldUntil,
        rate.Id AS ApplicableRateId, rate.Charge AS ApplicableCharge,
        rate.GstRate AS ApplicableGstRate, rate.IsBlockRateOverride
      FROM dbo.ParkingSlot s
      LEFT JOIN dbo.enterprise  e ON e.id = s.ProjectId AND e.business_type = 'P'
      LEFT JOIN dbo.BlockMaster b ON b.Id = s.BlockId
      LEFT JOIN dbo.CrmParkingAllotment pa ON pa.ParkingSlotId = s.Id AND pa.IsActive = 1
      LEFT JOIN dbo.CrmBooking bk ON bk.Id = pa.BookingId
      LEFT JOIN dbo.CrmApplication a ON a.Id = COALESCE(pa.ApplicationId, bk.ApplicationId)
      LEFT JOIN dbo.CrmInventoryHold h
        ON h.EntityType = 'Parking' AND h.EntityId = s.Id AND h.Status = 'Active' AND h.HoldUntil >= SYSDATETIME()
      OUTER APPLY (
        SELECT TOP 1
          pm.Id, pm.Charge, pm.GstRate,
          CASE WHEN pm.BlockId IS NOT NULL THEN 1 ELSE 0 END AS IsBlockRateOverride
        FROM dbo.ParkingMaster pm
        WHERE pm.ProjectId = s.ProjectId
          AND LTRIM(RTRIM(pm.ParkingType)) = LTRIM(RTRIM(s.ParkingType))
          AND pm.IsActive = 1
          AND (pm.BlockId = s.BlockId OR pm.BlockId IS NULL)
        ORDER BY CASE WHEN pm.BlockId = s.BlockId THEN 0 ELSE 1 END
      ) rate
      ${req.projectScope ? `WHERE ${projectPredicate(req.projectScope, "s.ProjectId", "").trim()}` : ""}
      ORDER BY e.name, b.BlockName, s.SlotNo
    `);
    res.json(sortNatural(result.recordset, "ProjectName", "BlockName", "SlotNo"));
  } catch (err) {
    console.error("[parking-slot-master] GET error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /:id/inspector — 360° slot view: lock state, applicable ParkingMaster rate, and allotment history
router.get("/:id/inspector", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const slotRes = await pool.request().input("Id", sql.Int, id).query(`
      SELECT
        s.Id, s.ProjectId, e.name AS ProjectName, e.company_id AS CompanyId,
        s.BlockId, b.BlockName,
        s.SlotNo, s.ParkingType, s.IsActive,
        s.CreatedAt, s.UpdatedAt,
        pa.Id AS LockAllotmentId, pa.BookingId AS LockBookingId,
        pa.RateSnapshot AS AllottedCharge, pa.GstRateSnapshot AS AllottedGstRate,
        pa.TotalAmount AS AllottedTotalAmount, pa.ParkingMasterId AS AllottedParkingMasterId,
        bk.BookingNo AS LockBookingNo, a.ApplicantName AS LockApplicantName,
        h.Id AS LockHoldId, h.HoldUntil AS LockHoldUntil
      FROM dbo.ParkingSlot s
      LEFT JOIN dbo.enterprise e ON e.id = s.ProjectId AND e.business_type = 'P'
      LEFT JOIN dbo.BlockMaster b ON b.Id = s.BlockId
      LEFT JOIN dbo.CrmParkingAllotment pa ON pa.ParkingSlotId = s.Id AND pa.IsActive = 1
      LEFT JOIN dbo.CrmBooking bk ON bk.Id = pa.BookingId
      LEFT JOIN dbo.CrmApplication a ON a.Id = COALESCE(pa.ApplicationId, bk.ApplicationId)
      LEFT JOIN dbo.CrmInventoryHold h
        ON h.EntityType = 'Parking' AND h.EntityId = s.Id AND h.Status = 'Active' AND h.HoldUntil >= SYSDATETIME()
      WHERE s.Id = @Id
    `);
    if (!slotRes.recordset.length) return res.status(404).json({ error: "Parking slot not found" });
    const slot = slotRes.recordset[0];

    const [rateRes, allotmentsRes] = await Promise.all([
      pool.request()
        .input("pid", sql.Int, slot.ProjectId)
        .input("bid", sql.Int, slot.BlockId || null)
        .input("pt", sql.NVarChar(50), String(slot.ParkingType || "").trim())
        .query(`
          SELECT TOP 1
            pm.Id, pm.BlockId, pm.Charge, pm.GstRate, pm.IsActive,
            CASE WHEN pm.BlockId IS NOT NULL THEN 1 ELSE 0 END AS IsBlockOverride
          FROM dbo.ParkingMaster pm
          WHERE pm.ProjectId = @pid AND LTRIM(RTRIM(pm.ParkingType)) = @pt
            AND (pm.BlockId = @bid OR pm.BlockId IS NULL)
          ORDER BY pm.IsActive DESC, CASE WHEN pm.BlockId = @bid THEN 0 ELSE 1 END
        `),
      pool.request()
        .input("sid", sql.Int, id)
        .query(`
          SELECT TOP 20
            pa.Id, pa.BookingId, pa.ApplicationId, pa.IsActive,
            pa.RateSnapshot, pa.GstRateSnapshot, pa.TotalAmount,
            bk.BookingNo, bk.Status AS BookingStatus, a.ApplicantName
          FROM dbo.CrmParkingAllotment pa
          LEFT JOIN dbo.CrmBooking bk ON bk.Id = pa.BookingId
          LEFT JOIN dbo.CrmApplication a ON a.Id = COALESCE(pa.ApplicationId, bk.ApplicationId)
          WHERE pa.ParkingSlotId = @sid
          ORDER BY pa.Id DESC
        `),
    ]);

    res.json({
      slot,
      applicableRate: rateRes.recordset[0] || null,
      allotments: allotmentsRes.recordset,
    });
  } catch (err) {
    console.error("[parking-slot-master] GET /:id/inspector error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /bulk — batch create/reactivate numbered parking slots (e.g. B1-101 .. B1-120)
router.post("/bulk", requireAnyPageRight(["followup-parking-slot-master", "followup-parking-master"], "create"), async (req, res) => {
  const { ProjectId, BlockId, ParkingType, SlotNumbers, IsActive } = req.body || {};
  const projectId = parseInt(ProjectId, 10);
  if (!Number.isFinite(projectId) || projectId <= 0) {
    return res.status(400).json({ error: "Valid ProjectId is required" });
  }
  if (!PARKING_TYPES.includes(ParkingType)) {
    return res.status(400).json({ error: `Invalid ParkingType. Must be: ${PARKING_TYPES.join(", ")}` });
  }
  const cleanSlots = [...new Set(
    (Array.isArray(SlotNumbers) ? SlotNumbers : [])
      .map((s) => (typeof s === "string" ? s.trim() : ""))
      .filter((s) => s.length > 0 && s.length <= 50),
  )];
  if (!cleanSlots.length) {
    return res.status(400).json({ error: "Provide at least one valid SlotNo" });
  }
  if (cleanSlots.length > 500) {
    return res.status(400).json({ error: "Maximum 500 slots can be generated per batch" });
  }
  const blockId = BlockId !== undefined && BlockId !== null && BlockId !== "" ? parseInt(BlockId, 10) : null;
  if (BlockId !== undefined && BlockId !== null && BlockId !== "" && (!Number.isFinite(blockId) || blockId <= 0)) {
    return res.status(400).json({ error: "Invalid BlockId" });
  }

  const createdBy = req.user?.userId || null;
  const activeBit = IsActive !== false ? 1 : 0;

  try {
    const pool = getPool();
    if (blockId !== null) {
      const blk = await pool.request().input("bid", sql.Int, blockId).query("SELECT Id, ProjectId FROM dbo.BlockMaster WHERE Id = @bid");
      if (!blk.recordset.length) return res.status(400).json({ error: "Selected Block not found" });
      if (Number(blk.recordset[0].ProjectId) !== projectId) {
        return res.status(400).json({ error: "Selected Block does not belong to the chosen Project" });
      }
    }

    const existingRes = await pool
      .request()
      .input("ProjectId", sql.Int, projectId)
      .input("BlockId", sql.Int, blockId)
      .query(`
        SELECT Id, SlotNo, IsActive FROM dbo.ParkingSlot
        WHERE ProjectId = @ProjectId AND ISNULL(BlockId, -1) = ISNULL(@BlockId, -1)
      `);
    const existingByNo = new Map();
    for (const row of existingRes.recordset) {
      existingByNo.set(String(row.SlotNo).trim().toLowerCase(), row);
    }

    let createdCount = 0;
    let reactivatedCount = 0;
    let skippedExisting = 0;

    const tx = pool.transaction();
    await tx.begin();
    try {
      for (const slotNo of cleanSlots) {
        const hit = existingByNo.get(slotNo.toLowerCase());
        if (hit) {
          if (hit.IsActive) {
            skippedExisting++;
            continue;
          }
          await tx
            .request()
            .input("Id", sql.Int, hit.Id)
            .input("Type", sql.NVarChar(50), ParkingType)
            .input("Active", sql.Bit, activeBit)
            .input("UpdatedBy", sql.Int, createdBy)
            .query(`
              UPDATE dbo.ParkingSlot
              SET ParkingType = @Type, IsActive = @Active, UpdatedBy = @UpdatedBy, UpdatedAt = SYSDATETIME()
              WHERE Id = @Id
            `);
          reactivatedCount++;
        } else {
          await tx
            .request()
            .input("ProjectId", sql.Int, projectId)
            .input("BlockId", sql.Int, blockId)
            .input("SlotNo", sql.NVarChar(50), slotNo)
            .input("Type", sql.NVarChar(50), ParkingType)
            .input("IsActive", sql.Bit, activeBit)
            .input("CreatedBy", sql.Int, createdBy)
            .query(`
              INSERT INTO dbo.ParkingSlot (ProjectId, BlockId, SlotNo, ParkingType, IsActive, CreatedBy, CreatedAt)
              VALUES (@ProjectId, @BlockId, @SlotNo, @Type, @IsActive, @CreatedBy, SYSDATETIME())
            `);
          createdCount++;
        }
      }
      await tx.commit();
    } catch (e) {
      try { await tx.rollback(); } catch { /* already rolled back */ }
      throw e;
    }

    await bumpParkingSlotHierarchyCaches();
    res.json({
      createdCount,
      reactivatedCount,
      skippedExisting,
      message: `Generated ${createdCount} slot(s)${reactivatedCount ? `, reactivated ${reactivatedCount}` : ""}${skippedExisting ? `, skipped ${skippedExisting} existing` : ""}`,
    });
  } catch (err) {
    console.error("[parking-slot-master] POST /bulk error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST — add a parking slot
// Parking Slot Master's own rights (admins always pass); edits and deletes also come from Auto Project Setup's parking
// lists. Create was admin-only, and edit / delete took only Auto Setup's rights, so this page's own users were refused.
router.post("/", requireAnyPageRight(["followup-parking-slot-master", "followup-parking-master"], "create"), async (req, res) => {
  const { IsActive } = req.body;
  const createdBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const v = await validateSlotPayload(pool, req.body);
    if (v.error) return res.status(400).json({ error: v.error });

    // Guard against duplicate slots — same reasoning as unitMaster.js:
    // without this, deleting a slot and re-adding one with the same
    // Project+Block+SlotNo creates a second row instead of reactivating the
    // original. BlockId is optional so it's compared with ISNULL to treat
    // two NULLs as equal.
    const dupe = await pool
      .request()
      .input("ProjectId", sql.Int, v.projectId)
      .input("BlockId", sql.Int, v.blockId)
      .input("SlotNo", sql.NVarChar(50), v.slotNo)
      .query(`
        SELECT Id, IsActive FROM dbo.ParkingSlot
        WHERE ProjectId = @ProjectId
          AND ISNULL(BlockId, -1) = ISNULL(@BlockId, -1)
          AND SlotNo = @SlotNo
      `);

    if (dupe.recordset.length) {
      const existing = dupe.recordset[0];
      if (existing.IsActive) {
        return res.status(409).json({ error: `Parking slot "${v.slotNo}" already exists in this Block.` });
      }
      await pool
        .request()
        .input("Id", sql.Int, existing.Id)
        .input("Type", sql.NVarChar(50), v.parkingType)
        .input("UpdatedBy", sql.Int, createdBy)
        .query(`
          UPDATE dbo.ParkingSlot SET
            ParkingType = @Type,
            IsActive = 1,
            UpdatedBy = @UpdatedBy,
            UpdatedAt = SYSDATETIME()
          WHERE Id = @Id
        `);
      await bumpParkingSlotHierarchyCaches();
      return res.json({ id: existing.Id, reactivated: true, message: "Parking slot reactivated successfully" });
    }

    const inserted = await pool
      .request()
      .input("ProjectId", sql.Int, v.projectId)
      .input("BlockId",   sql.Int, v.blockId)
      .input("SlotNo",    sql.NVarChar(50), v.slotNo)
      .input("Type",      sql.NVarChar(50), v.parkingType)
      .input("IsActive",  sql.Bit, IsActive !== false ? 1 : 0)
      .input("CreatedBy", sql.Int, createdBy)
      .query(`
        INSERT INTO dbo.ParkingSlot (ProjectId, BlockId, SlotNo, ParkingType, IsActive, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@ProjectId, @BlockId, @SlotNo, @Type, @IsActive, @CreatedBy, SYSDATETIME())
      `);
    await bumpParkingSlotHierarchyCaches();
    res.json({ id: inserted.recordset[0]?.Id ?? null, message: "Parking slot added successfully" });
  } catch (err) {
    if (err.message?.includes("UNIQUE") || err.message?.includes("duplicate key")) {
      return res.status(409).json({ error: `Parking slot "${req.body?.SlotNo}" already exists in this Block.` });
    }
    console.error("[parking-slot-master] POST error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /bulk-status — bulk activate/deactivate unlocked parking slots
router.patch("/bulk-status", requireAnyPageRight(["followup-parking-slot-master", "followup-parking-master", "crm-auto-project-setup"], "edit"), async (req, res) => {
  const { ids, isActive } = req.body || {};
  const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n > 0))];
  if (!cleanIds.length) return res.status(400).json({ error: "Select at least one parking slot." });
  const activeBit = isActive === true || isActive === 1 ? 1 : 0;
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const request = pool.request().input("Active", sql.Bit, activeBit).input("UpdatedBy", sql.Int, updatedBy);
    const placeholders = cleanIds.map((id, idx) => {
      request.input(`id${idx}`, sql.Int, id);
      return `@id${idx}`;
    });
    const scopeClause = req.projectScope ? `AND ${projectPredicate(req.projectScope, "ProjectId", "").trim()}` : "";
    const result = await request.query(`
      UPDATE dbo.ParkingSlot
      SET IsActive = @Active, UpdatedBy = @UpdatedBy, UpdatedAt = SYSDATETIME()
      WHERE Id IN (${placeholders.join(", ")})
        ${scopeClause}
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmParkingAllotment pa WHERE pa.ParkingSlotId = dbo.ParkingSlot.Id AND pa.IsActive = 1)
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmInventoryHold h WHERE h.EntityType = 'Parking' AND h.EntityId = dbo.ParkingSlot.Id AND h.Status = 'Active' AND h.HoldUntil >= SYSDATETIME())
    `);
    const updated = result.rowsAffected?.[0] || 0;
    const skippedLocked = cleanIds.length - updated;
    await bumpParkingSlotHierarchyCaches();
    res.json({
      updated,
      skippedLocked,
      message: `${updated} parking slot(s) ${activeBit ? "activated" : "deactivated"}${skippedLocked > 0 ? ` (${skippedLocked} locked/out-of-scope skipped)` : ""}`,
    });
  } catch (err) {
    console.error("[parking-slot-master] PATCH /bulk-status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /bulk-assign — bulk reassign BlockId and/or ParkingType on unlocked slots
router.patch("/bulk-assign", requireAnyPageRight(["followup-parking-slot-master", "followup-parking-master", "crm-auto-project-setup"], "edit"), async (req, res) => {
  const { ids, BlockId, ParkingType } = req.body || {};
  const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n > 0))];
  if (!cleanIds.length) return res.status(400).json({ error: "Select at least one parking slot." });

  const hasBlockUpdate = BlockId !== undefined;
  const hasTypeUpdate = ParkingType !== undefined && ParkingType !== "";
  if (!hasBlockUpdate && !hasTypeUpdate) {
    return res.status(400).json({ error: "Specify a Block or ParkingType to assign." });
  }
  if (hasTypeUpdate && !PARKING_TYPES.includes(ParkingType)) {
    return res.status(400).json({ error: `Invalid ParkingType. Must be: ${PARKING_TYPES.join(", ")}` });
  }

  let blockId = null;
  if (hasBlockUpdate && BlockId !== null && BlockId !== "") {
    blockId = parseInt(BlockId, 10);
    if (!Number.isFinite(blockId) || blockId <= 0) {
      return res.status(400).json({ error: "Invalid BlockId" });
    }
  }

  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    let blockProjectId = null;
    if (blockId !== null) {
      const blk = await pool.request().input("bid", sql.Int, blockId).query("SELECT Id, ProjectId FROM dbo.BlockMaster WHERE Id = @bid");
      if (!blk.recordset.length) return res.status(400).json({ error: "Selected Block not found" });
      blockProjectId = Number(blk.recordset[0].ProjectId);
    }

    const request = pool.request().input("UpdatedBy", sql.Int, updatedBy);
    const sets = ["UpdatedBy = @UpdatedBy", "UpdatedAt = SYSDATETIME()"];
    if (hasBlockUpdate) {
      request.input("BlockId", sql.Int, blockId);
      sets.push("BlockId = @BlockId");
    }
    if (hasTypeUpdate) {
      request.input("Type", sql.NVarChar(50), ParkingType);
      sets.push("ParkingType = @Type");
    }

    const placeholders = cleanIds.map((id, idx) => {
      request.input(`id${idx}`, sql.Int, id);
      return `@id${idx}`;
    });
    const scopeClause = req.projectScope ? `AND ${projectPredicate(req.projectScope, "ProjectId", "").trim()}` : "";
    const projectMatchClause = blockProjectId !== null ? "AND ProjectId = @BlockProjectId" : "";
    if (blockProjectId !== null) {
      request.input("BlockProjectId", sql.Int, blockProjectId);
    }

    const result = await request.query(`
      UPDATE dbo.ParkingSlot
      SET ${sets.join(", ")}
      WHERE Id IN (${placeholders.join(", ")})
        ${scopeClause}
        ${projectMatchClause}
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmParkingAllotment pa WHERE pa.ParkingSlotId = dbo.ParkingSlot.Id AND pa.IsActive = 1)
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmInventoryHold h WHERE h.EntityType = 'Parking' AND h.EntityId = dbo.ParkingSlot.Id AND h.Status = 'Active' AND h.HoldUntil >= SYSDATETIME())
    `);

    const updated = result.rowsAffected?.[0] || 0;
    const skipped = cleanIds.length - updated;
    await bumpParkingSlotHierarchyCaches();
    res.json({
      updated,
      skipped,
      message: `Updated ${updated} parking slot(s)${skipped > 0 ? ` (${skipped} locked or different-project skipped)` : ""}`,
    });
  } catch (err) {
    if (err.message?.includes("UNIQUE") || err.message?.includes("duplicate key")) {
      return res.status(409).json({ error: "Cannot reassign: one or more slot numbers already exist in the target Block." });
    }
    console.error("[parking-slot-master] PATCH /bulk-assign error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /:id/status — toggle single unlocked parking slot status
router.patch("/:id/status", requireAnyPageRight(["followup-parking-slot-master", "followup-parking-master", "crm-auto-project-setup"], "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const activeBit = req.body?.isActive === true || req.body?.isActive === 1 ? 1 : 0;
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const existing = await pool.request().input("Id", sql.Int, id).query("SELECT SlotNo FROM dbo.ParkingSlot WHERE Id = @Id");
    if (!existing.recordset.length) return res.status(404).json({ error: "Parking slot not found" });
    const { SlotNo } = existing.recordset[0];

    const tx = pool.transaction();
    await tx.begin();
    try {
      await lockSlot(tx, id);
      const lockReason = await getParkingSlotLockReason(tx, id);
      if (lockReason) {
        await tx.rollback();
        return res.status(409).json({
          error: `Parking slot "${SlotNo}" ${lockReason} and cannot be changed. Cancel/release the booking or hold first.`,
        });
      }
      await tx.request()
        .input("Id", sql.Int, id)
        .input("Active", sql.Bit, activeBit)
        .input("UpdatedBy", sql.Int, updatedBy)
        .query("UPDATE dbo.ParkingSlot SET IsActive = @Active, UpdatedBy = @UpdatedBy, UpdatedAt = SYSDATETIME() WHERE Id = @Id");
      await tx.commit();
    } catch (e) {
      try { await tx.rollback(); } catch { /* already rolled back */ }
      throw e;
    }
    await bumpParkingSlotHierarchyCaches();
    res.json({ message: `Parking slot "${SlotNo}" ${activeBit ? "activated" : "deactivated"}` });
  } catch (err) {
    console.error("[parking-slot-master] PATCH /:id/status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT — update a parking slot
// This page's users, or anyone who may edit in Auto Project Setup (its parking lists edit slots here).
router.put("/:id", requireAnyPageRight(["followup-parking-slot-master", "followup-parking-master", "crm-auto-project-setup"], "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const { IsActive } = req.body;
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const v = await validateSlotPayload(pool, req.body);
    if (v.error) return res.status(400).json({ error: v.error });

    // Same duplicate guard as POST — prevent editing a slot's number/block
    // into a collision with another existing row.
    const dupe = await pool
      .request()
      .input("Id", sql.Int, id)
      .input("ProjectId", sql.Int, v.projectId)
      .input("BlockId", sql.Int, v.blockId)
      .input("SlotNo", sql.NVarChar(50), v.slotNo)
      .query(`
        SELECT Id FROM dbo.ParkingSlot
        WHERE ProjectId = @ProjectId
          AND ISNULL(BlockId, -1) = ISNULL(@BlockId, -1)
          AND SlotNo = @SlotNo
          AND Id <> @Id
      `);
    if (dupe.recordset.length) {
      return res.status(409).json({ error: `Parking slot "${v.slotNo}" already exists in this Block.` });
    }

    // A Booked or OnHold slot can never be edited — not just deactivated —
    // same reasoning as unitMaster.js's PUT lock check. Checked and written
    // under the slot's lock (lockSlot).
    const tx = pool.transaction();
    await tx.begin();
    try {
      await lockSlot(tx, id);
      const lockReason = await getParkingSlotLockReason(tx, id);
      if (lockReason) {
        await tx.rollback();
        return res.status(409).json({
          error: `Parking slot "${v.slotNo}" ${lockReason} and cannot be edited. Cancel/release the booking or hold first.`,
        });
      }

      const updated = await tx
        .request()
        .input("Id",        sql.Int, id)
        .input("ProjectId", sql.Int, v.projectId)
        .input("BlockId",   sql.Int, v.blockId)
        .input("SlotNo",    sql.NVarChar(50), v.slotNo)
        .input("Type",      sql.NVarChar(50), v.parkingType)
        .input("IsActive",  sql.Bit, IsActive !== false ? 1 : 0)
        .input("UpdatedBy", sql.Int, updatedBy)
        .query(`
          UPDATE dbo.ParkingSlot SET
            ProjectId = @ProjectId, BlockId = @BlockId, SlotNo = @SlotNo,
            ParkingType = @Type, IsActive = @IsActive,
            UpdatedBy = @UpdatedBy, UpdatedAt = SYSDATETIME()
          WHERE Id = @Id
        `);
      if (!updated.rowsAffected?.[0]) {
        await tx.rollback();
        return res.status(404).json({ error: "Parking slot not found" });
      }
      await tx.commit();
    } catch (e) {
      try { await tx.rollback(); } catch { /* already rolled back */ }
      throw e;
    }
    await bumpParkingSlotHierarchyCaches();
    res.json({ message: "Parking slot updated successfully" });
  } catch (err) {
    if (err.message?.includes("UNIQUE") || err.message?.includes("duplicate key")) {
      return res.status(409).json({ error: `Parking slot "${req.body?.SlotNo}" already exists in this Block.` });
    }
    console.error("[parking-slot-master] PUT error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Locks one slot, and the allotment and hold rows that could claim it (range
// locks: HOLDLOCK covers rows not there yet), until the transaction ends — so a
// booking or hold can't land between "not booked or held" and the edit /
// delete that check guards. Same rows crmParking.js's assertSlotAvailable locks.
async function lockSlot(tx, id) {
  await tx.request().input("Id", sql.Int, id).query(`
    SELECT Id FROM dbo.ParkingSlot WITH (UPDLOCK, HOLDLOCK) WHERE Id = @Id;
    SELECT Id FROM dbo.CrmParkingAllotment WITH (UPDLOCK, HOLDLOCK) WHERE ParkingSlotId = @Id;
    SELECT Id FROM dbo.CrmInventoryHold WITH (UPDLOCK, HOLDLOCK) WHERE EntityType = 'Parking' AND EntityId = @Id;
  `);
}

// DELETE — a real, permanent removal (not a soft IsActive=0 flag left
// sitting in the grid forever). Two checks run first: getParkingSlotLockReason
// (booked/held), then getParkingSlotHardDeleteBlockers — dbo.ParkingSlot is
// the target of a real SQL Server FK (CrmParkingAllotment.ParkingSlotId,
// confirmed via sys.foreign_keys), so even a historical/inactive allotment
// still physically blocks a hard DELETE. Only once both are clear does the
// row actually get removed.
router.delete("/:id", requireAnyPageRight(["followup-parking-slot-master", "followup-parking-master", "crm-auto-project-setup"], "delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const existing = await pool.request().input("Id", sql.Int, id)
      .query("SELECT SlotNo FROM dbo.ParkingSlot WHERE Id = @Id");
    if (!existing.recordset.length) return res.status(404).json({ error: "Parking slot not found" });
    const { SlotNo } = existing.recordset[0];

    const tx = pool.transaction();
    await tx.begin();
    try {
      await lockSlot(tx, id);
      const lockReason = await getParkingSlotLockReason(tx, id);
      if (lockReason) {
        await tx.rollback();
        return res.status(409).json({
          error: `Parking slot "${SlotNo}" ${lockReason} and cannot be deleted. Cancel/release the booking or hold first.`,
        });
      }
      const hardBlockers = await getParkingSlotHardDeleteBlockers(tx, id);
      if (hardBlockers) {
        await tx.rollback();
        return res.status(409).json({ error: `Parking slot "${SlotNo}" ${hardBlockers}.` });
      }
      await tx.request().input("Id", sql.Int, id).query("DELETE FROM dbo.ParkingSlot WHERE Id = @Id");
      await tx.commit();
    } catch (e) {
      try { await tx.rollback(); } catch { /* already rolled back */ }
      throw e;
    }
    await bumpParkingSlotHierarchyCaches();
    res.json({ message: `Parking slot "${SlotNo}" deleted` });
  } catch (err) {
    console.error("[parking-slot-master] DELETE error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;