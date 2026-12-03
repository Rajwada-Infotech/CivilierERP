const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requireAnyPageRight } = require("../middleware/requirePageRight");
const { actorId } = require("../services/saAccess");
const { bumpCacheVersion } = require("../redis");
const { bumpFlatMasterCaches } = require("../services/unitLayout");

async function bumpMilestoneCaches() {
  await Promise.all([
    ...["crm-payment-plans", "unit-master", "block-master"].map((k) => bumpCacheVersion(k)),
    bumpFlatMasterCaches(),
  ]).catch(() => {});
}

router.use(apiRateLimit);
router.use(authMiddleware);

// GET / — the reusable milestone catalog, sorted for display in the Payment
// Plan Master's step picker.
// Payment plans are built from these milestones, so Payment Plans users may read the list too.
router.get("/", requireAnyPageRight(["crm-milestone-master", "crm-payment-plans"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT m.Id, m.Name, m.SortOrder, m.IsActive, m.CreatedAt, m.UpdatedAt,
        -- How many payment plans use it: those can't delete it (deactivate instead), so the page says so up front.
        (SELECT COUNT(DISTINCT i.PlanTemplateId) FROM dbo.CrmPaymentPlanTemplateItem i WHERE i.MilestoneMasterId = m.Id) AS PlanCount
      FROM dbo.CrmMilestoneMaster m
      ORDER BY m.SortOrder, m.Name
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-milestone-master] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post("/", requireAnyPageRight(["crm-milestone-master", "crm-payment-plans"], "create"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    const cleanName = String(b?.Name || "").trim();
    if (!cleanName) return res.status(400).json({ error: "Name is required" });
    if (cleanName.toLowerCase() === "booking") {
      return res.status(400).json({ error: "\"Booking\" is a fixed amount handled automatically in Payment Plans." });
    }

    const result = await pool.request()
      .input("name", sql.NVarChar(200), cleanName)
      .input("sort", sql.Int,           b.SortOrder != null && b.SortOrder !== "" ? parseInt(b.SortOrder) : 0)
      // The form's status was ignored: a milestone created inactive came out active.
      .input("active", sql.Bit,        b.IsActive === false || b.IsActive === 0 ? 0 : 1)
      .input("cb",   sql.Int,           actorId(req))
      .query(`
        INSERT INTO dbo.CrmMilestoneMaster (Name, SortOrder, IsActive, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@name, @sort, @active, @cb, SYSDATETIME())
      `);
    await bumpMilestoneCaches();
    res.status(201).json({ success: true, id: result.recordset[0].Id });
  } catch (e) {
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique"))
      return res.status(409).json({ error: "A milestone with this name already exists" });
    console.error("[crm-milestone-master] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.put("/:id", requireAnyPageRight(["crm-milestone-master", "crm-payment-plans"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body ?? {};
    const hasName = Object.prototype.hasOwnProperty.call(b, "Name");
    const cleanName = hasName ? String(b.Name || "").trim() : null;
    if (hasName && !cleanName) return res.status(400).json({ error: "Name cannot be blank" });
    if (cleanName && cleanName.toLowerCase() === "booking") {
      return res.status(400).json({ error: "\"Booking\" is a fixed amount handled automatically in Payment Plans." });
    }
    const upd = await pool.request()
      .input("id",   sql.Int,           id)
      .input("name", sql.NVarChar(200), cleanName)
      .input("sort", sql.Int,           b.SortOrder != null && b.SortOrder !== "" ? parseInt(b.SortOrder) : null)
      .input("active", sql.Bit,        b.IsActive !== false ? 1 : 0)
      .input("ub",   sql.Int,           actorId(req))
      .query(`
        UPDATE dbo.CrmMilestoneMaster SET
          Name = ISNULL(@name, Name),
          SortOrder = ISNULL(@sort, SortOrder), IsActive = @active,
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);
    if (!upd.rowsAffected[0]) return res.status(404).json({ error: "Milestone not found" });
    await bumpMilestoneCaches();
    res.json({ success: true });
  } catch (e) {
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique"))
      return res.status(409).json({ error: "A milestone with this name already exists" });
    console.error("[crm-milestone-master] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PATCH /bulk-status — atomic multi-milestone active/inactive toggle
router.patch("/bulk-status", requireAnyPageRight(["crm-milestone-master", "crm-payment-plans"], "edit"), async (req, res) => {
  const { Ids, IsActive } = req.body ?? {};
  if (typeof IsActive !== "boolean") return res.status(400).json({ error: "IsActive (boolean) is required" });
  const ids = Array.isArray(Ids)
    ? [...new Set(Ids.map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n > 0))]
    : [];
  if (!ids.length) return res.status(400).json({ error: "Ids (non-empty number array) is required" });
  if (ids.length > 500) return res.status(400).json({ error: "Maximum 500 milestones per batch" });

  try {
    const pool = getPool();
    const request = pool.request()
      .input("active", sql.Bit, IsActive ? 1 : 0)
      .input("ub", sql.Int, actorId(req));
    const placeholders = ids.map((v, i) => {
      const k = `id${i}`;
      request.input(k, sql.Int, v);
      return `@${k}`;
    });
    const upd = await request.query(`
      UPDATE dbo.CrmMilestoneMaster
      SET IsActive = @active, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
      WHERE Id IN (${placeholders.join(",")})
    `);
    const updatedCount = upd.rowsAffected?.[0] ?? 0;
    if (!updatedCount) return res.status(404).json({ error: "Milestone(s) not found" });
    await bumpMilestoneCaches();
    res.json({
      message: `${updatedCount} milestone${updatedCount === 1 ? "" : "s"} ${IsActive ? "activated" : "deactivated"}`,
      updatedCount,
      IsActive,
    });
  } catch (e) {
    console.error("[crm-milestone-master] PATCH bulk-status error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PATCH /:id/status — atomic status toggle
router.patch("/:id/status", requireAnyPageRight(["crm-milestone-master", "crm-payment-plans"], "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  const { IsActive } = req.body ?? {};
  if (typeof IsActive !== "boolean") return res.status(400).json({ error: "IsActive (boolean) is required" });
  try {
    const pool = getPool();
    const upd = await pool.request()
      .input("id", sql.Int, id)
      .input("active", sql.Bit, IsActive ? 1 : 0)
      .input("ub", sql.Int, actorId(req))
      .query(`
        UPDATE dbo.CrmMilestoneMaster
        SET IsActive = @active, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);
    if (!upd.rowsAffected[0]) return res.status(404).json({ error: "Milestone not found" });
    await bumpMilestoneCaches();
    res.json({ message: IsActive ? "Milestone activated" : "Milestone deactivated", IsActive });
  } catch (e) {
    console.error("[crm-milestone-master] PATCH status error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:id/inspector — list all Payment Plans that depend on this milestone
router.get("/:id/inspector", requireAnyPageRight(["crm-milestone-master", "crm-payment-plans"], "view"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const [mRes, plansRes] = await Promise.all([
      pool.request().input("id", sql.Int, id).query("SELECT Id, Name, SortOrder, IsActive FROM dbo.CrmMilestoneMaster WHERE Id = @id"),
      pool.request().input("id", sql.Int, id).query(`
        SELECT p.Id AS PlanId, p.PlanName, p.IsActive, i.[Percent] AS SharePercent
        FROM dbo.CrmPaymentPlanTemplateItem i
        JOIN dbo.CrmPaymentPlanTemplate p ON p.Id = i.PlanTemplateId
        WHERE i.MilestoneMasterId = @id
        ORDER BY p.IsActive DESC, p.PlanName
      `),
    ]);
    const milestone = mRes.recordset[0];
    if (!milestone) return res.status(404).json({ error: "Milestone not found" });
    res.json({ milestone, plans: plansRes.recordset || [] });
  } catch (e) {
    console.error("[crm-milestone-master] GET inspector error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.delete("/:id", requireAnyPageRight(["crm-milestone-master", "crm-payment-plans"], "delete"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const usage = await pool.request().input("id", sql.Int, id)
      .query("SELECT COUNT(*) AS Cnt FROM dbo.CrmPaymentPlanTemplateItem WHERE MilestoneMasterId = @id");
    if (usage.recordset[0].Cnt > 0) {
      return res.status(409).json({ error: "This milestone is used by one or more payment plans — deactivate it instead of deleting." });
    }
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.CrmMilestoneMaster WHERE Id = @id");
    await bumpMilestoneCaches();
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-milestone-master] DELETE error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
