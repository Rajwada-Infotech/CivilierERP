const { requirePageRight } = require("../middleware/requirePageRight");
// routes/paymentPlanMaster.js  — flat PaymentTermMaster CRUD
// Mounted at: /api/payment-plan-master  (no server.js change needed)
const express = require("express");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const { bumpFlatMasterCaches } = require("../services/unitLayout");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");

const CACHE_KEY = "payment-term-master";
bumpCacheVersion(CACHE_KEY).catch(() => {});

async function bumpTermCaches() {
  await Promise.all([bumpCacheVersion(CACHE_KEY), bumpFlatMasterCaches()]).catch(() => {});
}

async function hasColumn(pool, tableName, columnName) {
  const result = await pool
    .request()
    .input("TableName", sql.NVarChar(128), tableName)
    .input("ColumnName", sql.NVarChar(128), columnName).query(`
      SELECT 1 AS found
      FROM sys.columns
      WHERE object_id = OBJECT_ID(@TableName)
        AND name = @ColumnName
    `);
  return !!result.recordset[0];
}

// ── GET all ──────────────────────────────────────────────────────────────────
router.get("/", cache(CACHE_KEY, 300), async (req, res) => {
  try {
    const pool = getPool();
    const hasCreditDays = await hasColumn(pool, "dbo.PaymentTermMaster", "CreditDays");
    const result = await pool.request().query(`
      SELECT TermID, TermName, ValueType, TermValue,
             ${hasCreditDays ? "CreditDays" : "CAST(NULL AS INT) AS CreditDays"},
             IsActive, CreatedAt, UpdatedAt
      FROM dbo.PaymentTermMaster
      ORDER BY TermName
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error("[payment-term-master] GET error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET single ───────────────────────────────────────────────────────────────
router.get("/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const r = await pool
      .request()
      .input("TermID", sql.Int, id)
      .query("SELECT * FROM dbo.PaymentTermMaster WHERE TermID = @TermID");
    if (!r.recordset.length)
      return res.status(404).json({ error: "Not found" });
    res.json(r.recordset[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST ─────────────────────────────────────────────────────────────────────
router.post("/", requirePageRight("payment-plan-master", "create"), async (req, res) => {
  const { TermName, ValueType, TermValue, CreditDays } = req.body;
  if (!TermName?.trim())
    return res.status(400).json({ error: "TermName is required" });
  const validTypes = ["percent", "fixed"];
  if (!validTypes.includes(ValueType))
    return res
      .status(400)
      .json({ error: "ValueType must be percent or fixed" });
  const val = parseFloat(TermValue);
  if (isNaN(val) || val < 0)
    return res.status(400).json({ error: "The term value can't be negative." });
  if (ValueType === "percent" && val > 100)
    return res.status(400).json({ error: "Percentage value cannot exceed 100." });
  const creditDays =
    CreditDays === undefined || CreditDays === null || CreditDays === ""
      ? null
      : parseInt(CreditDays, 10);
  if (creditDays !== null && (!Number.isFinite(creditDays) || creditDays < 0))
    return res.status(400).json({ error: "Credit days can't be negative." });

  try {
    const pool = getPool();
    const dupe = await pool
      .request()
      .input("TermName", sql.NVarChar(200), TermName.trim())
      .query("SELECT TermID FROM dbo.PaymentTermMaster WHERE LOWER(TermName) = LOWER(@TermName)");
    if (dupe.recordset.length) {
      return res.status(409).json({ error: `Payment term "${TermName.trim()}" already exists.` });
    }
    const hasCreditDays = await hasColumn(pool, "dbo.PaymentTermMaster", "CreditDays");
    const request = pool
      .request()
      .input("TermName", sql.NVarChar(200), TermName.trim())
      .input("ValueType", sql.NVarChar(20), ValueType)
      .input("TermValue", sql.Decimal(18, 4), val)
      .input("CreatedBy", sql.Int, req.user?.userId || null)
      .input("CreatedAt", sql.DateTime2(3), new Date());
    if (hasCreditDays) request.input("CreditDays", sql.Int, creditDays);
    const r = await request.query(`
        INSERT INTO dbo.PaymentTermMaster (TermName, ValueType, TermValue, ${hasCreditDays ? "CreditDays, " : ""}CreatedBy, CreatedAt)
        OUTPUT INSERTED.*
        VALUES (@TermName, @ValueType, @TermValue, ${hasCreditDays ? "@CreditDays, " : ""}@CreatedBy, @CreatedAt)
      `);
    await bumpTermCaches();
    res.json(r.recordset[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PUT ──────────────────────────────────────────────────────────────────────
router.put("/:id", requirePageRight("payment-plan-master", "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });

  const { TermName, ValueType, TermValue, CreditDays, IsActive } = req.body;
  const sets = [];
  const pool = await getPool();
  const hasCreditDays = await hasColumn(pool, "dbo.PaymentTermMaster", "CreditDays");
  const request = pool.request().input("TermID", sql.Int, id);

  if (TermName !== undefined) {
    if (!TermName?.trim())
      return res.status(400).json({ error: "Enter the term name." });
    sets.push("TermName = @TermName");
    request.input("TermName", sql.NVarChar(200), TermName.trim());
  }
  if (ValueType !== undefined) {
    const validTypes = ["percent", "fixed"];
    if (!validTypes.includes(ValueType))
      return res.status(400).json({ error: "Choose whether the term is in days or a percentage." });
    sets.push("ValueType = @ValueType");
    request.input("ValueType", sql.NVarChar(20), ValueType);
  }
  if (TermValue !== undefined) {
    const val = parseFloat(TermValue);
    if (isNaN(val) || val < 0)
      return res.status(400).json({ error: "The term value can't be negative." });
    sets.push("TermValue = @TermValue");
    request.input("TermValue", sql.Decimal(18, 4), val);
  }
  if (CreditDays !== undefined && hasCreditDays) {
    const creditDays =
      CreditDays === null || CreditDays === ""
        ? null
        : parseInt(CreditDays, 10);
    if (creditDays !== null && (!Number.isFinite(creditDays) || creditDays < 0))
      return res.status(400).json({ error: "Credit days can't be negative." });
    sets.push("CreditDays = @CreditDays");
    request.input("CreditDays", sql.Int, creditDays);
  }
  if (IsActive !== undefined) {
    sets.push("IsActive = @IsActive");
    request.input("IsActive", sql.Bit, IsActive ? 1 : 0);
  }
  if (!sets.length) return res.status(400).json({ error: "There are no changes to save." });

  sets.push("UpdatedAt = @UpdatedAt", "UpdatedBy = @UpdatedBy");
  request
    .input("UpdatedAt", sql.DateTime2(3), new Date())
    .input("UpdatedBy", sql.Int, req.user?.userId || null);

  try {
    const existingRes = await pool
      .request()
      .input("TermID", sql.Int, id)
      .query("SELECT TermID, TermName, ValueType, TermValue FROM dbo.PaymentTermMaster WHERE TermID = @TermID");
    if (!existingRes.recordset.length)
      return res.status(404).json({ error: "Not found" });
    const existing = existingRes.recordset[0];
    const nextType = ValueType !== undefined ? ValueType : existing.ValueType;
    const nextVal = TermValue !== undefined ? parseFloat(TermValue) : Number(existing.TermValue);
    if (nextType === "percent" && nextVal > 100) {
      return res.status(400).json({ error: "Percentage value cannot exceed 100." });
    }
    if (TermName !== undefined) {
      const dupe = await pool
        .request()
        .input("TermID", sql.Int, id)
        .input("TermName", sql.NVarChar(200), TermName.trim())
        .query("SELECT TermID FROM dbo.PaymentTermMaster WHERE LOWER(TermName) = LOWER(@TermName) AND TermID <> @TermID");
      if (dupe.recordset.length) {
        return res.status(409).json({ error: `Payment term "${TermName.trim()}" already exists.` });
      }
    }
    const r = await request.query(`
      UPDATE dbo.PaymentTermMaster
      SET ${sets.join(", ")}
      OUTPUT INSERTED.*
      WHERE TermID = @TermID
    `);
    if (!r.recordset.length)
      return res.status(404).json({ error: "Not found" });
    await bumpTermCaches();
    res.json(r.recordset[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PATCH /bulk-status ───────────────────────────────────────────────────────
router.patch("/bulk-status", requirePageRight("payment-plan-master", "edit"), async (req, res) => {
  const { Ids, IsActive } = req.body ?? {};
  if (typeof IsActive !== "boolean") return res.status(400).json({ error: "IsActive (boolean) is required" });
  const ids = Array.isArray(Ids)
    ? [...new Set(Ids.map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n > 0))]
    : [];
  if (!ids.length) return res.status(400).json({ error: "Ids (non-empty number array) is required" });
  if (ids.length > 500) return res.status(400).json({ error: "Maximum 500 terms per batch" });

  try {
    const pool = getPool();
    const request = pool
      .request()
      .input("IsActive", sql.Bit, IsActive ? 1 : 0)
      .input("UpdatedAt", sql.DateTime2(3), new Date())
      .input("UpdatedBy", sql.Int, req.user?.userId || null);
    const placeholders = ids.map((v, i) => {
      const k = `id${i}`;
      request.input(k, sql.Int, v);
      return `@${k}`;
    });
    const upd = await request.query(`
      UPDATE dbo.PaymentTermMaster
      SET IsActive = @IsActive, UpdatedAt = @UpdatedAt, UpdatedBy = @UpdatedBy
      WHERE TermID IN (${placeholders.join(",")})
    `);
    const updatedCount = upd.rowsAffected?.[0] ?? 0;
    if (!updatedCount) return res.status(404).json({ error: "No terms found" });
    await bumpTermCaches();
    res.json({
      message: `${updatedCount} term${updatedCount === 1 ? "" : "s"} ${IsActive ? "activated" : "deactivated"}`,
      updatedCount,
      IsActive,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PATCH /:id/status ────────────────────────────────────────────────────────
router.patch("/:id/status", requirePageRight("payment-plan-master", "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const { IsActive } = req.body ?? {};
  if (typeof IsActive !== "boolean") return res.status(400).json({ error: "IsActive (boolean) is required" });
  try {
    const pool = getPool();
    const upd = await pool
      .request()
      .input("TermID", sql.Int, id)
      .input("IsActive", sql.Bit, IsActive ? 1 : 0)
      .input("UpdatedAt", sql.DateTime2(3), new Date())
      .input("UpdatedBy", sql.Int, req.user?.userId || null)
      .query(`
        UPDATE dbo.PaymentTermMaster
        SET IsActive = @IsActive, UpdatedAt = @UpdatedAt, UpdatedBy = @UpdatedBy
        WHERE TermID = @TermID
      `);
    if (!upd.rowsAffected[0]) return res.status(404).json({ error: "Not found" });
    await bumpTermCaches();
    res.json({ message: IsActive ? "Term activated" : "Term deactivated", IsActive });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE — hard if unused, soft otherwise ──────────────────────────────────
router.delete("/:id", requirePageRight("payment-plan-master", "delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });

  try {
    const pool = getPool();
    const existing = await pool
      .request()
      .input("TermID", sql.Int, id)
      .query(
        "SELECT TermName FROM dbo.PaymentTermMaster WHERE TermID = @TermID",
      );
    if (!existing.recordset.length)
      return res.status(404).json({ error: "Not found" });

    await pool
      .request()
      .input("TermID", sql.Int, id)
      .query("DELETE FROM dbo.PaymentTermMaster WHERE TermID = @TermID");
    await bumpTermCaches();
    res.json({ message: "Term deleted", softDeleted: false });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;




