const { requirePageRight } = require("../middleware/requirePageRight");
const express = require("express");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
// A rate (by id) and any project / block given must be inside the user's projects.
require("../services/projectScope").setupScopeGuard(router, { idPaths: [["/", "parkingRate"]] });
// Parking Master's own rights (admins always pass). Writes used to be admin-only while the page offered them to anyone
// holding these rights, so everyone else got "Forbidden".
const PAGE = "followup-parking-master";
const { getPool, sql } = require("../db");
const { PARKING_TYPES } = require("../constants/parkingTypes");
const { sortNatural } = require("../utils/routeHelpers");
const { bumpFlatMasterCaches } = require("../services/unitLayout");
const { projectPredicate } = require("../services/projectScope");

bumpCacheVersion("parking-master").catch(() => {});

async function bumpParkingHierarchyCaches() {
  await Promise.all([
    bumpCacheVersion("parking-master"),
    bumpCacheVersion("parking-slot-master"),
    bumpCacheVersion("block-master"),
    bumpCacheVersion("unit-master"),
    bumpFlatMasterCaches(),
  ]);
}

async function validateRatePayload(pool, body) {
  const { ProjectId, BlockId, ParkingType, Charge, GstRate } = body || {};
  const projectId = parseInt(ProjectId, 10);
  if (!Number.isFinite(projectId) || projectId <= 0) {
    return { error: "Valid ProjectId is required" };
  }
  if (!PARKING_TYPES.includes(ParkingType)) {
    return { error: `Invalid ParkingType. Must be: ${PARKING_TYPES.join(", ")}` };
  }
  const chargeNum = Charge !== undefined && Charge !== null && Charge !== "" ? Number(Charge) : NaN;
  if (!Number.isFinite(chargeNum) || chargeNum < 0) {
    return { error: "Charge must be a non-negative number" };
  }
  const gstNum = GstRate !== undefined && GstRate !== null && GstRate !== "" ? Number(GstRate) : 18;
  if (!Number.isFinite(gstNum) || gstNum < 0 || gstNum > 100) {
    return { error: "GstRate must be between 0 and 100" };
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
  return { projectId, blockId, parkingType: ParkingType, charge: chargeNum, gstRate: gstNum };
}

// GET /types — the canonical list of parking types, sourced from the shared
// constant so every frontend that needs a parking type dropdown reads the
// same authoritative list rather than maintaining its own hardcoded copy.
router.get("/types", async (req, res) => {
  res.json(PARKING_TYPES);
});

// GET all parking rates — includes an InUse flag (any CrmParkingAllotment
// row ever referencing this rate) so the frontend can grey out Delete
// pre-emptively, same isDeleteLocked pattern as Block Master. Edit is never
// locked here — like a Block, a rate is looked up live by ProjectId/
// BlockId/ParkingType rather than snapshotted, so a correction is expected
// to apply immediately to anything not yet booked.
router.get("/", cache("parking-master", 300), async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT
        p.Id, p.ProjectId, e.name AS ProjectName, e.company_id AS CompanyId,
        p.BlockId, b.BlockName,
        p.ParkingType, p.Charge, p.GstRate, p.IsActive,
        p.CreatedAt, p.UpdatedAt,
        CASE WHEN p.BlockId IS NOT NULL THEN 1 ELSE 0 END AS IsBlockOverride,
        ISNULL((
          SELECT COUNT(*) FROM dbo.ParkingSlot s
          WHERE s.ProjectId = p.ProjectId
            AND s.ParkingType = p.ParkingType
            AND s.IsActive = 1
            AND (p.BlockId IS NULL OR s.BlockId = p.BlockId)
        ), 0) AS ActiveSlotCount,
        ISNULL((
          SELECT COUNT(*) FROM dbo.CrmParkingAllotment pa
          WHERE pa.ParkingMasterId = p.Id AND pa.IsActive = 1
        ), 0) AS ActiveAllotmentCount,
        ISNULL((
          SELECT COUNT(*) FROM dbo.CrmParkingAllotment pa
          WHERE pa.ParkingMasterId = p.Id
        ), 0) AS TotalAllotmentCount,
        CASE WHEN EXISTS (
          SELECT 1 FROM dbo.CrmParkingAllotment pa WHERE pa.ParkingMasterId = p.Id
        ) THEN 1 ELSE 0 END AS InUse
      FROM dbo.ParkingMaster p
      LEFT JOIN dbo.enterprise  e ON e.id = p.ProjectId AND e.business_type = 'P'
      LEFT JOIN dbo.BlockMaster b ON b.Id = p.BlockId
      ${req.projectScope ? `WHERE ${projectPredicate(req.projectScope, "p.ProjectId", "").trim()}` : ""}
      ORDER BY e.name, b.BlockName, p.ParkingType
    `);
    res.json(sortNatural(result.recordset, "ProjectName", "BlockName")); // stable: parking type order kept
  } catch (err) {
    console.error("[parking-master] GET error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET the applicable rate for a project/block — block-specific rate wins
// over the project-wide rate when both exist. Used by booking-side
// parking allotment to snapshot the correct charge/GST.
router.get("/rate", async (req, res) => {
  const projectId = parseInt(req.query.projectId, 10);
  const blockId = parseInt(req.query.blockId, 10);
  const parkingType = req.query.parkingType || "Open";
  if (!Number.isFinite(projectId)) return res.status(400).json({ error: "projectId is required" });
  try {
    const pool = getPool();
    const result = await pool.request()
      .input("pid", sql.Int, projectId)
      .input("bid", sql.Int, Number.isFinite(blockId) ? blockId : null)
      .input("pt",  sql.NVarChar(50), parkingType)
      .query(`
        SELECT TOP 1 Id, Charge, GstRate, ParkingType, BlockId
        FROM dbo.ParkingMaster
        WHERE ProjectId = @pid AND ParkingType = @pt AND IsActive = 1
          AND (BlockId = @bid OR BlockId IS NULL)
        ORDER BY CASE WHEN BlockId = @bid THEN 0 ELSE 1 END
      `);
    res.json(result.recordset[0] || null);
  } catch (err) {
    console.error("[parking-master] GET /rate error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /:id/inspector — 360° rate inspection: scope resolution (block override vs project-wide fallback),
// matching active slots, and recent booking allotments.
router.get("/:id/inspector", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const rateRes = await pool.request().input("Id", sql.Int, id).query(`
      SELECT
        p.Id, p.ProjectId, e.name AS ProjectName, e.company_id AS CompanyId,
        p.BlockId, b.BlockName,
        p.ParkingType, p.Charge, p.GstRate, p.IsActive,
        p.CreatedAt, p.UpdatedAt,
        CASE WHEN p.BlockId IS NOT NULL THEN 1 ELSE 0 END AS IsBlockOverride
      FROM dbo.ParkingMaster p
      LEFT JOIN dbo.enterprise e ON e.id = p.ProjectId AND e.business_type = 'P'
      LEFT JOIN dbo.BlockMaster b ON b.Id = p.BlockId
      WHERE p.Id = @Id
    `);
    if (!rateRes.recordset.length) return res.status(404).json({ error: "Parking rate not found" });
    const rate = rateRes.recordset[0];

    const [fallbackRes, overridesRes, slotsRes, allotmentsRes] = await Promise.all([
      rate.BlockId
        ? pool.request()
            .input("pid", sql.Int, rate.ProjectId)
            .input("pt", sql.NVarChar(50), rate.ParkingType)
            .query(`
              SELECT TOP 1 Id, Charge, GstRate, IsActive
              FROM dbo.ParkingMaster
              WHERE ProjectId = @pid AND BlockId IS NULL AND ParkingType = @pt
            `)
        : Promise.resolve({ recordset: [] }),
      !rate.BlockId
        ? pool.request()
            .input("pid", sql.Int, rate.ProjectId)
            .input("pt", sql.NVarChar(50), rate.ParkingType)
            .query(`
              SELECT p.Id, p.BlockId, b.BlockName, p.Charge, p.GstRate, p.IsActive
              FROM dbo.ParkingMaster p
              LEFT JOIN dbo.BlockMaster b ON b.Id = p.BlockId
              WHERE p.ProjectId = @pid AND p.BlockId IS NOT NULL AND p.ParkingType = @pt
              ORDER BY b.BlockName
            `)
        : Promise.resolve({ recordset: [] }),
      pool.request()
        .input("pid", sql.Int, rate.ProjectId)
        .input("bid", sql.Int, rate.BlockId || null)
        .input("pt", sql.NVarChar(50), rate.ParkingType)
        .query(`
          SELECT TOP 20
            s.Id, s.SlotNo, s.BlockId, b.BlockName, s.IsActive,
            CASE WHEN EXISTS (
              SELECT 1 FROM dbo.CrmParkingAllotment pa WHERE pa.ParkingSlotId = s.Id AND pa.IsActive = 1
            ) THEN 1 ELSE 0 END AS IsAllotted
          FROM dbo.ParkingSlot s
          LEFT JOIN dbo.BlockMaster b ON b.Id = s.BlockId
          WHERE s.ProjectId = @pid AND s.ParkingType = @pt
            AND (@bid IS NULL OR s.BlockId = @bid)
          ORDER BY b.BlockName, s.SlotNo
        `),
      pool.request()
        .input("pmid", sql.Int, id)
        .query(`
          SELECT TOP 20
            pa.Id, pa.BookingId, pa.ApplicationId, pa.IsActive, pa.TotalAmount,
            s.SlotNo, b.BookingNo, b.Status AS BookingStatus, a.ApplicantName
          FROM dbo.CrmParkingAllotment pa
          LEFT JOIN dbo.ParkingSlot s ON s.Id = pa.ParkingSlotId
          LEFT JOIN dbo.CrmBooking b ON b.Id = pa.BookingId
          LEFT JOIN dbo.CrmApplication a ON a.Id = pa.ApplicationId
          WHERE pa.ParkingMasterId = @pmid
          ORDER BY pa.Id DESC
        `),
    ]);

    res.json({
      rate,
      projectFallback: fallbackRes.recordset[0] || null,
      blockOverrides: overridesRes.recordset,
      slots: sortNatural(slotsRes.recordset, "BlockName", "SlotNo"),
      allotments: allotmentsRes.recordset,
    });
  } catch (err) {
    console.error("[parking-master] GET /:id/inspector error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST — add parking rate
router.post("/", requirePageRight(PAGE, "create"), async (req, res) => {
  const { IsActive } = req.body;
  const createdBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const v = await validateRatePayload(pool, req.body);
    if (v.error) return res.status(400).json({ error: v.error });

    // Guard against duplicate rates — same reasoning as blockMaster.js:
    // without this, deactivating a rate and re-adding one with the same
    // Project+Block+ParkingType creates a second row instead of
    // reactivating the original. BlockId is optional (NULL = whole
    // project) so it's compared with ISNULL to treat two NULLs as equal.
    const dupe = await pool
      .request()
      .input("ProjectId", sql.Int, v.projectId)
      .input("BlockId", sql.Int, v.blockId)
      .input("Type", sql.NVarChar(50), v.parkingType)
      .query(`
        SELECT Id, IsActive FROM dbo.ParkingMaster
        WHERE ProjectId = @ProjectId
          AND ISNULL(BlockId, -1) = ISNULL(@BlockId, -1)
          AND ParkingType = @Type
      `);

    if (dupe.recordset.length) {
      const existing = dupe.recordset[0];
      if (existing.IsActive) {
        return res.status(409).json({ error: `A "${v.parkingType}" parking rate already exists for this Project/Block.` });
      }
      await pool
        .request()
        .input("Id", sql.Int, existing.Id)
        .input("Charge", sql.Decimal(18, 2), v.charge)
        .input("Gst", sql.Decimal(5, 2), v.gstRate)
        .input("UpdatedBy", sql.Int, createdBy)
        .query(`
          UPDATE dbo.ParkingMaster SET
            Charge = @Charge, GstRate = @Gst, IsActive = 1,
            UpdatedBy = @UpdatedBy, UpdatedAt = SYSDATETIME()
          WHERE Id = @Id
        `);
      await bumpParkingHierarchyCaches();
      return res.json({ id: existing.Id, reactivated: true, message: "Parking rate reactivated successfully" });
    }

    const inserted = await pool
      .request()
      .input("ProjectId", sql.Int, v.projectId)
      .input("BlockId",   sql.Int, v.blockId)
      .input("Type",      sql.NVarChar(50), v.parkingType)
      .input("Charge",    sql.Decimal(18, 2), v.charge)
      .input("Gst",       sql.Decimal(5, 2), v.gstRate)
      .input("IsActive",  sql.Bit, IsActive !== false ? 1 : 0)
      .input("CreatedBy", sql.Int, createdBy)
      .query(`
        INSERT INTO dbo.ParkingMaster (ProjectId, BlockId, ParkingType, Charge, GstRate, IsActive, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@ProjectId, @BlockId, @Type, @Charge, @Gst, @IsActive, @CreatedBy, SYSDATETIME())
      `);
    await bumpParkingHierarchyCaches();
    res.json({ id: inserted.recordset[0]?.Id ?? null, message: "Parking rate added successfully" });
  } catch (err) {
    if (err.message?.includes("UNIQUE") || err.message?.includes("duplicate key")) {
      return res.status(409).json({ error: `A "${req.body?.ParkingType}" parking rate already exists for this Project/Block.` });
    }
    console.error("[parking-master] POST error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /bulk-status — bulk activate / deactivate rates
router.patch("/bulk-status", requirePageRight(PAGE, "edit"), async (req, res) => {
  const { ids, isActive } = req.body || {};
  const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n > 0))];
  if (!cleanIds.length) return res.status(400).json({ error: "Select at least one parking rate." });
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
      UPDATE dbo.ParkingMaster
      SET IsActive = @Active, UpdatedBy = @UpdatedBy, UpdatedAt = SYSDATETIME()
      WHERE Id IN (${placeholders.join(", ")}) ${scopeClause}
    `);
    await bumpParkingHierarchyCaches();
    res.json({
      updated: result.rowsAffected?.[0] || 0,
      message: `${result.rowsAffected?.[0] || 0} parking rate(s) ${activeBit ? "activated" : "deactivated"} successfully`,
    });
  } catch (err) {
    console.error("[parking-master] PATCH /bulk-status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /:id/status — toggle single parking rate status
router.patch("/:id/status", requirePageRight(PAGE, "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const activeBit = req.body?.isActive === true || req.body?.isActive === 1 ? 1 : 0;
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const result = await pool.request()
      .input("Id", sql.Int, id)
      .input("Active", sql.Bit, activeBit)
      .input("UpdatedBy", sql.Int, updatedBy)
      .query(`
        UPDATE dbo.ParkingMaster
        SET IsActive = @Active, UpdatedBy = @UpdatedBy, UpdatedAt = SYSDATETIME()
        WHERE Id = @Id
      `);
    if (!result.rowsAffected?.[0]) return res.status(404).json({ error: "Parking rate not found" });
    await bumpParkingHierarchyCaches();
    res.json({ message: `Parking rate ${activeBit ? "activated" : "deactivated"} successfully` });
  } catch (err) {
    console.error("[parking-master] PATCH /:id/status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT — update parking rate
router.put("/:id", requirePageRight(PAGE, "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const { IsActive } = req.body;
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const v = await validateRatePayload(pool, req.body);
    if (v.error) return res.status(400).json({ error: v.error });

    // Same duplicate guard as POST — prevent editing a rate's
    // Project/Block/Type into a collision with another existing row.
    const dupe = await pool
      .request()
      .input("Id", sql.Int, id)
      .input("ProjectId", sql.Int, v.projectId)
      .input("BlockId", sql.Int, v.blockId)
      .input("Type", sql.NVarChar(50), v.parkingType)
      .query(`
        SELECT Id FROM dbo.ParkingMaster
        WHERE ProjectId = @ProjectId
          AND ISNULL(BlockId, -1) = ISNULL(@BlockId, -1)
          AND ParkingType = @Type
          AND Id <> @Id
      `);
    if (dupe.recordset.length) {
      return res.status(409).json({ error: `A "${v.parkingType}" parking rate already exists for this Project/Block.` });
    }

    const updated = await pool
      .request()
      .input("Id",        sql.Int, id)
      .input("ProjectId",  sql.Int, v.projectId)
      .input("BlockId",    sql.Int, v.blockId)
      .input("Type",       sql.NVarChar(50), v.parkingType)
      .input("Charge",     sql.Decimal(18, 2), v.charge)
      .input("Gst",        sql.Decimal(5, 2), v.gstRate)
      .input("IsActive",   sql.Bit, IsActive !== false ? 1 : 0)
      .input("UpdatedBy",  sql.Int, updatedBy)
      .query(`
        UPDATE dbo.ParkingMaster SET
          ProjectId = @ProjectId, BlockId = @BlockId, ParkingType = @Type,
          Charge = @Charge, GstRate = @Gst, IsActive = @IsActive,
          UpdatedBy = @UpdatedBy, UpdatedAt = SYSDATETIME()
        WHERE Id = @Id
      `);
    if (!updated.rowsAffected?.[0]) return res.status(404).json({ error: "Parking rate not found" });
    await bumpParkingHierarchyCaches();
    res.json({ message: "Parking rate updated successfully" });
  } catch (err) {
    if (err.message?.includes("UNIQUE") || err.message?.includes("duplicate key")) {
      return res.status(409).json({ error: `A "${req.body?.ParkingType}" parking rate already exists for this Project/Block.` });
    }
    console.error("[parking-master] PUT error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE — soft delete (IsActive = 0), matching the platform-wide convention:
// re-adding the same Project/Block/Type later reactivates this row (via the
// POST dupe guard above) instead of creating a duplicate. A rate that has
// ever been allotted against (even a past/cancelled booking) stays blocked
// from deletion since bookings may still display/report off it live —
// deactivate it instead.
router.delete("/:id", requirePageRight(PAGE, "delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const inUse = await pool.request().input("id", sql.Int, id)
      .query("SELECT COUNT(*) AS Cnt FROM dbo.CrmParkingAllotment WHERE ParkingMasterId = @id");
    if (inUse.recordset[0].Cnt > 0) {
      return res.status(409).json({ error: "This parking rate has already been allotted to bookings and cannot be deleted. Deactivate it instead." });
    }
    const existing = await pool.request().input("Id", sql.Int, id)
      .query("SELECT ParkingType FROM dbo.ParkingMaster WHERE Id = @Id");
    if (!existing.recordset.length) return res.status(404).json({ error: "Parking rate not found" });
    await pool
      .request()
      .input("Id", sql.Int, id)
      .input("UpdatedBy", sql.Int, updatedBy)
      .query("UPDATE dbo.ParkingMaster SET IsActive = 0, UpdatedBy = @UpdatedBy, UpdatedAt = SYSDATETIME() WHERE Id = @Id");
    await bumpParkingHierarchyCaches();
    res.json({ message: `Parking rate "${existing.recordset[0].ParkingType}" deactivated successfully` });
  } catch (err) {
    console.error("[parking-master] DELETE error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;