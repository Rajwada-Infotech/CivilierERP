// Admin-editable brokerage commission tiers — replaces the old hardcoded
// "2% under 1Cr, 1% at 1Cr+" constants that used to live directly in
// tierBrokeragePercent (crmWorkflowGuards.js). That function now reads from
// dbo.CrmBrokerageRateTier instead, so an admin can change the thresholds
// or rates here without a code deploy. Only used as a FALLBACK default when
// staff don't type an explicit commission override % on the Application/
// Booking itself (BrokerageRatePercent) — an explicit override always wins.
const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requireAnyPageRight } = require("../middleware/requirePageRight");
const { actorId } = require("../services/saAccess");

router.use(authMiddleware);

// tierBrokeragePercent takes the active tier whose range holds the deal value, the highest minimum winning when two
// overlap — so an overlapping tier silently changed which rate a deal got. Active tiers may not overlap. Returns the
// clashing tier's range, or null.
async function overlapping(pool, min, max, excludeId) {
  const r = await pool.request()
    .input("min", sql.Decimal(18, 2), min).input("max", sql.Decimal(18, 2), max).input("id", sql.Int, excludeId ?? 0)
    .query(`SELECT TOP 1 MinDealValue, MaxDealValue FROM dbo.CrmBrokerageRateTier
      WHERE IsActive = 1 AND Id <> @id
        AND (@max IS NULL OR MinDealValue < @max) AND (MaxDealValue IS NULL OR MaxDealValue > @min)`);
  const t = r.recordset[0];
  if (!t) return null;
  const rs = (v) => `₹${Number(v).toLocaleString("en-IN")}`;
  return `${rs(t.MinDealValue)} – ${t.MaxDealValue != null ? rs(t.MaxDealValue) : "and above"}`;
}

router.get("/", requireAnyPageRight(["crm-brokerage-rate-tiers", "broker-master", "crm-broker-master"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT Id, MinDealValue, MaxDealValue, RatePercent, IsActive, CreatedAt, UpdatedAt
      FROM dbo.CrmBrokerageRateTier
      ORDER BY MinDealValue
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-brokerage-rate-tiers] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post("/", requireAnyPageRight(["crm-brokerage-rate-tiers", "broker-master", "crm-broker-master"], "create"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    const min = Number(b.MinDealValue);
    const max = b.MaxDealValue != null && b.MaxDealValue !== "" ? Number(b.MaxDealValue) : null;
    const rate = Number(b.RatePercent);
    if (!Number.isFinite(min) || min < 0) return res.status(400).json({ error: "Min Deal Value must be a non-negative number" });
    if (max != null && (!Number.isFinite(max) || max <= min)) return res.status(400).json({ error: "Max Deal Value must be greater than Min Deal Value (or left blank for no upper bound)" });
    if (!Number.isFinite(rate) || rate <= 0 || rate > 10) return res.status(400).json({ error: "Rate % must be between 0 and 10" });
    // The form's status was ignored: a tier created inactive came out active.
    const active = b.IsActive === false || b.IsActive === 0 ? 0 : 1;
    if (active) {
      const clash = await overlapping(pool, min, max, null);
      if (clash) return res.status(409).json({ error: `This range overlaps the active tier ${clash} — adjust one of them first.` });
    }

    const result = await pool.request()
      .input("min", sql.Decimal(18,2), min)
      .input("max", sql.Decimal(18,2), max)
      .input("rate", sql.Decimal(5,2), rate)
      .input("active", sql.Bit, active)
      .input("cb", sql.Int, actorId(req))
      .query(`
        INSERT INTO dbo.CrmBrokerageRateTier (MinDealValue, MaxDealValue, RatePercent, IsActive, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@min, @max, @rate, @active, @cb, SYSDATETIME())
      `);
    res.status(201).json({ success: true, id: result.recordset[0].Id });
  } catch (e) {
    console.error("[crm-brokerage-rate-tiers] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.put("/:id", requireAnyPageRight(["crm-brokerage-rate-tiers", "broker-master", "crm-broker-master"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body;
    const min = Number(b.MinDealValue);
    const max = b.MaxDealValue != null && b.MaxDealValue !== "" ? Number(b.MaxDealValue) : null;
    const rate = Number(b.RatePercent);
    if (!Number.isFinite(min) || min < 0) return res.status(400).json({ error: "Min Deal Value must be a non-negative number" });
    if (max != null && (!Number.isFinite(max) || max <= min)) return res.status(400).json({ error: "Max Deal Value must be greater than Min Deal Value (or left blank for no upper bound)" });
    if (!Number.isFinite(rate) || rate <= 0 || rate > 10) return res.status(400).json({ error: "Rate % must be between 0 and 10" });
    if (b.IsActive !== false) {
      const clash = await overlapping(pool, min, max, id);
      if (clash) return res.status(409).json({ error: `This range overlaps the active tier ${clash} — adjust one of them first.` });
    }

    const upd = await pool.request()
      .input("id", sql.Int, id)
      .input("min", sql.Decimal(18,2), min)
      .input("max", sql.Decimal(18,2), max)
      .input("rate", sql.Decimal(5,2), rate)
      .input("active", sql.Bit, b.IsActive !== false ? 1 : 0)
      .input("ub", sql.Int, actorId(req))
      .query(`
        UPDATE dbo.CrmBrokerageRateTier SET
          MinDealValue = @min, MaxDealValue = @max, RatePercent = @rate, IsActive = @active,
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);
    if (!upd.rowsAffected[0]) return res.status(404).json({ error: "Tier not found" });
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-brokerage-rate-tiers] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.delete("/:id", requireAnyPageRight(["crm-brokerage-rate-tiers", "broker-master", "crm-broker-master"], "delete"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.CrmBrokerageRateTier WHERE Id = @id");
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-brokerage-rate-tiers] DELETE error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
