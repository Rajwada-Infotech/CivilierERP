const express = require("express");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { cleanNames } = require("../middleware/cleanNames");
// Item Master: names are saved without stray spaces (see middleware/cleanNames.js).
router.use(cleanNames(["M_Name", "M_code"]));
const { getPool, sql } = require("../db");
const { requirePageRight } = require("../middleware/requirePageRight");

// Item_Master_Group has grown several optional columns via migration over
// time (M_UOM, default_supplier_id, and now M_GLHeadId/M_CostCenterId) — this
// probes all of them in one round trip so every handler below can safely
// interpolate them into its SQL only when the migration has actually run.
async function getItemOptionalCols(pool) {
  const result = await pool.request().query(`
    SELECT name FROM sys.columns
    WHERE object_id = OBJECT_ID(N'dbo.Item_Master_Group')
      AND name IN (N'M_UOM', N'default_supplier_id', N'M_GLHeadId', N'M_CostCenterId', N'M_DaysOfSupply', N'M_IsActive')
  `);
  const names = new Set(result.recordset.map((r) => r.name));
  return {
    hasUOM: names.has("M_UOM"),
    hasDS: names.has("default_supplier_id"),
    hasGL: names.has("M_GLHeadId"),
    hasCC: names.has("M_CostCenterId"),
    hasDOS2: names.has("M_DaysOfSupply"),
    hasActive: names.has("M_IsActive"),
  };
}

// ── Item–Supplier tagging helpers (dbo.SupplierItems) ───────────────────────
// Keeps Item Master's supplier list (default_supplier_id + supplier_ids)
// synced bidirectionally with Supplier Master's SuppliedItems.
let _hasSupplierItemsTable = false;

async function hasSupplierItemsTable(poolOrTx) {
  if (_hasSupplierItemsTable) return true;
  const r = await poolOrTx
    .request()
    .query("SELECT OBJECT_ID('dbo.SupplierItems', 'U') AS tid");
  if (r.recordset[0]?.tid) {
    _hasSupplierItemsTable = true;
    return true;
  }
  return false;
}

function normalizeSupplierIds(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const val of raw) {
    const id = parseInt(val, 10);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

async function attachItemSuppliers(pool, rows, singleItemId = null) {
  if (!rows.length) return rows;
  const hasTable = await hasSupplierItemsTable(pool);
  const byItem = new Map();

  if (hasTable) {
    const req = pool.request();
    const whereClause = singleItemId
      ? (req.input("itemId", sql.UniqueIdentifier, singleItemId), "WHERE si.ItemId = @itemId")
      : "";
    const result = await req.query(`
      SELECT
        CONVERT(NVARCHAR(36), si.ItemId) AS ItemId,
        si.SupplierLHeadId               AS LHeadId,
        ISNULL(supp.DisplayName, supp.LHeadName) AS LHeadName,
        supp.LHeadCategory               AS LHeadCategory
      FROM dbo.SupplierItems si
      JOIN dbo.AccountHeadMaster supp ON supp.LHeadId = si.SupplierLHeadId
      ${whereClause}
      ORDER BY ISNULL(supp.DisplayName, supp.LHeadName) ASC
    `);
    for (const r of result.recordset) {
      const key = String(r.ItemId).toLowerCase();
      if (!byItem.has(key)) byItem.set(key, []);
      byItem.get(key).push({
        LHeadId: r.LHeadId,
        LHeadName: r.LHeadName || "",
        LHeadCategory: r.LHeadCategory || null,
      });
    }
  }

  for (const row of rows) {
    const key = String(row.M_Id || "").toLowerCase();
    const list = [...(byItem.get(key) || [])];
    if (
      row.default_supplier_id &&
      !list.some((s) => s.LHeadId === row.default_supplier_id)
    ) {
      list.unshift({
        LHeadId: row.default_supplier_id,
        LHeadName: row.DefaultSupplierName || "",
        LHeadCategory: null,
      });
    }
    row.SuppliedBy = list;
    row.SuppliedByIds = list.map((s) => s.LHeadId);
  }
  return rows;
}

async function syncItemSuppliers(tx, itemId, supplierIds, defaultSupplierId, actor, hasExplicitList) {
  if (!(await hasSupplierItemsTable(tx))) return;
  const defId = defaultSupplierId && Number.isInteger(defaultSupplierId) ? defaultSupplierId : null;

  if (hasExplicitList) {
    const cleanIds = normalizeSupplierIds(supplierIds);
    if (defId && !cleanIds.includes(defId)) cleanIds.push(defId);

    await tx
      .request()
      .input("itemId", sql.UniqueIdentifier, itemId)
      .query("DELETE FROM dbo.SupplierItems WHERE ItemId = @itemId");

    for (const supplierId of cleanIds) {
      await tx
        .request()
        .input("supplierId", sql.Int, supplierId)
        .input("itemId", sql.UniqueIdentifier, itemId)
        .input("createdBy", sql.NVarChar(100), actor || null)
        .query(`
          INSERT INTO dbo.SupplierItems (SupplierLHeadId, ItemId, CreatedBy)
          VALUES (@supplierId, @itemId, @createdBy)
        `);
    }
    return;
  }

  // Legacy / CSV import path where only default_supplier_id was supplied:
  // ensure the default supplier is also tagged in dbo.SupplierItems without
  // wiping any additional suppliers already tagged to this item.
  if (defId) {
    await tx
      .request()
      .input("supplierId", sql.Int, defId)
      .input("itemId", sql.UniqueIdentifier, itemId)
      .input("createdBy", sql.NVarChar(100), actor || null)
      .query(`
        IF NOT EXISTS (
          SELECT 1 FROM dbo.SupplierItems
          WHERE SupplierLHeadId = @supplierId AND ItemId = @itemId
        )
        INSERT INTO dbo.SupplierItems (SupplierLHeadId, ItemId, CreatedBy)
        VALUES (@supplierId, @itemId, @createdBy)
      `);
  }
}

async function withTransaction(pool, fn) {
  if (typeof pool.transaction !== "function") return fn(pool);
  const tx = pool.transaction();
  await tx.begin();
  try {
    const out = await fn(tx);
    await tx.commit();
    return out;
  } catch (err) {
    try {
      await tx.rollback();
    } catch {
      /* best-effort — original error propagates */
    }
    throw err;
  }
}

// ─── GET all items ────────────────────────────────────────────────────────────
router.get("/", cache("item-master", 300), async (req, res) => {
  try {
    const pool = getPool();
    const { hasUOM, hasDS, hasGL, hasCC, hasDOS2, hasActive } = await getItemOptionalCols(pool);

    const result = await pool.request().query(`
      SELECT
        item.M_Id,
        item.M_Name,
        item.M_Description,
        item.M_Type,
        item.M_BelongsTo,
        item.M_Group,
        item.M_code,
        item.M_IdentityCode,
        item.M_HSN,
        item.M_CGST,
        item.M_IGST,
        item.M_SGST,
        -- The item's GST % as the PO takes it (work-order meta/items): the HSN Master's current rate, else the item's
        -- own columns; NULL when neither has one. Lets the BOQ fill Tax % when an item is picked.
        CASE
          WHEN hsn.HCode IS NOT NULL THEN CASE WHEN ISNULL(hsn.HIGST, 0) > 0 THEN hsn.HIGST ELSE ISNULL(hsn.HCGST, 0) + ISNULL(hsn.HSGST, 0) END
          WHEN ISNULL(item.M_IGST, 0) > 0 THEN item.M_IGST
          WHEN ISNULL(item.M_CGST, 0) + ISNULL(item.M_SGST, 0) > 0 THEN ISNULL(item.M_CGST, 0) + ISNULL(item.M_SGST, 0)
        END AS HsnGstRate,
        ${hasUOM ? "item.M_UOM," : "NULL AS M_UOM,"}
        item.M_CreatedBy,
        item.M_CreatedDate,
        item.M_UpdatedBy,
        item.UpdatedAt,
        item.M_ApprovedBy,
        item.ApprovedAt,
        item.Parent_Id,
        grp.M_Name AS ParentGroupName,
        ${hasDS ? "item.default_supplier_id," : "NULL AS default_supplier_id,"}
        ${hasDS ? "supp.LHeadName AS DefaultSupplierName," : "NULL AS DefaultSupplierName,"}
        ${hasGL ? "item.M_GLHeadId," : "NULL AS M_GLHeadId,"}
        ${hasGL ? "gl.LHeadName AS GLHeadName," : "NULL AS GLHeadName,"}
        ${hasCC ? "item.M_CostCenterId," : "NULL AS M_CostCenterId,"}
        ${hasCC ? "cc.Name AS CostCenterName," : "NULL AS CostCenterName,"}
        ${hasDOS2 ? "item.M_DaysOfSupply," : "NULL AS M_DaysOfSupply,"}
        ${hasActive ? "item.M_IsActive" : "CAST(1 AS BIT) AS M_IsActive"}
      FROM dbo.Item_Master_Group item
      LEFT JOIN dbo.Item_Master_Group grp ON grp.M_Id = item.Parent_Id
      -- One HSN row per item: a code can have more than one active row, and a plain join repeated the item.
      OUTER APPLY (
        SELECT TOP 1 h.HCode, h.HIGST, h.HCGST, h.HSGST
        FROM dbo.HSN h
        WHERE h.HCode = item.M_HSN AND h.HStatus = 1
        ORDER BY h.HId DESC
      ) hsn
      ${hasDS ? "LEFT JOIN dbo.AccountHeadMaster supp ON supp.LHeadId = item.default_supplier_id" : ""}
      ${hasGL ? "LEFT JOIN dbo.AccountHeadMaster gl ON gl.LHeadId = item.M_GLHeadId" : ""}
      ${hasCC ? "LEFT JOIN dbo.CostCenter cc ON cc.CostCenterId = item.M_CostCenterId" : ""}
      WHERE item.Parent_Id IS NOT NULL
         OR item.M_IdentityCode = 1
      ORDER BY grp.M_Name, item.M_Name
    `);
    await attachItemSuppliers(pool, result.recordset);
    res.json(result.recordset);
  } catch (err) {
    console.error("ITEM_MASTER GET ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── GET items by group ───────────────────────────────────────────────────────
router.get("/by-group/:groupId", async (req, res) => {
  const { groupId } = req.params;
  try {
    const pool = getPool();
    const { hasGL, hasCC } = await getItemOptionalCols(pool);
    const result = await pool
      .request()
      .input("Parent_Id", sql.UniqueIdentifier, groupId).query(`
        SELECT
          M_Id, M_Name, M_Description, M_Type,
          M_BelongsTo, M_Group, M_code,
          M_IdentityCode,
          M_HSN, M_CGST, M_IGST, M_SGST,
          M_UOM, M_CreatedBy, M_CreatedDate,
          M_UpdatedBy, UpdatedAt, M_ApprovedBy, ApprovedAt, Parent_Id
          ${hasGL ? ", M_GLHeadId" : ""}
          ${hasCC ? ", M_CostCenterId" : ""}
        FROM dbo.Item_Master_Group
        WHERE Parent_Id = @Parent_Id
        ORDER BY M_Name
      `);
    res.json(result.recordset);
  } catch (err) {
    console.error("ITEM_MASTER BY_GROUP ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── GET single item by ID ────────────────────────────────────────────────────
router.get("/:id", async (req, res) => {
  const { id } = req.params;
  try {
    const pool = getPool();
    const { hasUOM, hasGL, hasCC, hasDOS2, hasActive } = await getItemOptionalCols(pool);

    const result = await pool.request().input("M_Id", sql.UniqueIdentifier, id)
      .query(`
        SELECT
          item.M_Id,
          item.M_Name,
          item.M_Description,
          item.M_Type,
          item.M_BelongsTo,
          item.M_Group,
          item.M_code,
          item.M_IdentityCode,
          item.M_HSN,
          item.M_CGST,
          item.M_IGST,
          item.M_SGST,
          ${hasUOM ? "item.M_UOM," : "NULL AS M_UOM,"}
          item.M_CreatedBy,
          item.M_CreatedDate,
          item.M_UpdatedBy,
          item.UpdatedAt,
          item.M_ApprovedBy,
          item.ApprovedAt,
          item.Parent_Id,
          grp.M_Name AS ParentGroupName,
          item.default_supplier_id,
          supp.LHeadName AS DefaultSupplierName,
          ${hasGL ? "item.M_GLHeadId," : "NULL AS M_GLHeadId,"}
          ${hasGL ? "gl.LHeadName AS GLHeadName," : "NULL AS GLHeadName,"}
          ${hasCC ? "item.M_CostCenterId," : "NULL AS M_CostCenterId,"}
          ${hasCC ? "cc.Name AS CostCenterName," : "NULL AS CostCenterName,"}
          ${hasDOS2 ? "item.M_DaysOfSupply," : "NULL AS M_DaysOfSupply,"}
          ${hasActive ? "item.M_IsActive" : "CAST(1 AS BIT) AS M_IsActive"}
        FROM dbo.Item_Master_Group item
        LEFT JOIN dbo.Item_Master_Group grp ON grp.M_Id = item.Parent_Id
        LEFT JOIN dbo.AccountHeadMaster supp ON supp.LHeadId = item.default_supplier_id
        ${hasGL ? "LEFT JOIN dbo.AccountHeadMaster gl ON gl.LHeadId = item.M_GLHeadId" : ""}
        ${hasCC ? "LEFT JOIN dbo.CostCenter cc ON cc.CostCenterId = item.M_CostCenterId" : ""}
        WHERE item.M_Id = @M_Id
      `);
    if (!result.recordset.length)
      return res.status(404).json({ error: "Item not found" });
    await attachItemSuppliers(pool, result.recordset, id);
    res.json(result.recordset[0]);
  } catch (err) {
    console.error("ITEM_MASTER GET_ONE ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── Short code (M_code) is unique across items ───────────────────────────────
// Case-insensitive and ignoring surrounding spaces, so "cem" and " CEM " clash. Item groups share the
// table but are not items (no Parent_Id), so they are not part of this rule.
const SHORT_CODE_MAX = 20;
const normalizeShortCode = (v) => {
  const code = v == null ? "" : String(v).trim();
  return code || null;
};

async function findItemWithShortCode(pool, code, excludeId) {
  const r = await pool
    .request()
    .input("code", sql.NVarChar(SHORT_CODE_MAX), code)
    .input("excludeId", sql.UniqueIdentifier, excludeId || null)
    .query(`
      SELECT TOP 1 M_Id, M_Name
      FROM dbo.Item_Master_Group
      WHERE Parent_Id IS NOT NULL
        AND UPPER(LTRIM(RTRIM(M_code))) = UPPER(@code)
        AND (@excludeId IS NULL OR M_Id <> @excludeId)
    `);
  return r.recordset[0] || null;
}

const duplicateCodeMessage = (code, other) =>
  `Short code "${code}" is already used by item "${other.M_Name}". Each item needs its own short code.`;

// ─── POST create item ─────────────────────────────────────────────────────────
router.post("/", requirePageRight("item-master", "create"), async (req, res) => {
  const {
    M_Name,
    M_Description,
    M_Type,
    M_BelongsTo, // ← group M_Id (UUID)
    M_Group, // ← group Name (string)
    M_code, // ← short code
    M_IdentityCode,
    M_HSN,
    M_CGST,
    M_IGST,
    M_SGST,
    M_UOM,
    Parent_Id, // ← group M_Id (UUID)
    default_supplier_id,
    supplier_ids,
    M_GLHeadId,
    M_CostCenterId,
    M_DaysOfSupply,
  } = req.body;

  if (!M_Name) return res.status(400).json({ error: "M_Name is required" });
  if (!Parent_Id)
    return res
      .status(400)
      .json({ error: "Parent_Id (group) is required for items" });

  const shortCode = normalizeShortCode(M_code);
  if (shortCode && shortCode.length > SHORT_CODE_MAX)
    return res.status(400).json({ error: `Short code can be at most ${SHORT_CODE_MAX} characters.` });

  try {
    const pool = getPool();
    if (shortCode) {
      const clash = await findItemWithShortCode(pool, shortCode, null);
      if (clash) return res.status(409).json({ error: duplicateCodeMessage(shortCode, clash) });
    }
    const { hasUOM, hasDS, hasGL, hasCC, hasDOS2 } = await getItemOptionalCols(pool);
    const defaultSuppId = default_supplier_id ? parseInt(default_supplier_id, 10) : null;
    const validDefaultSuppId = defaultSuppId && Number.isInteger(defaultSuppId) ? defaultSuppId : null;
    const actor = req.user?.name || req.user?.email || null;

    const newItemId = await withTransaction(pool, async (tx) => {
      const req2 = tx
        .request()
        .input("M_Name", sql.NVarChar(200), M_Name)
        .input("M_Description", sql.NVarChar(500), M_Description || null)
        .input("M_Type", sql.NVarChar(50), M_Type || null)
        .input("M_BelongsTo", sql.UniqueIdentifier, M_BelongsTo || null) // ← UUID
        .input("M_Group", sql.NVarChar(200), M_Group || null) // ← Name
        .input("M_code", sql.NVarChar(SHORT_CODE_MAX), shortCode) // ← short code
        .input("M_IdentityCode", sql.Bit, M_IdentityCode ? 1 : 0)
        .input("M_HSN", sql.NVarChar(20), M_HSN || null)
        .input("M_CGST", sql.Decimal(5, 2), M_CGST ?? null)
        .input("M_IGST", sql.Decimal(5, 2), M_IGST ?? null)
        .input("M_SGST", sql.Decimal(5, 2), M_SGST ?? null)
        .input("M_CreatedBy", sql.Int, req.user?.userId || null)
        .input("M_CreatedDate", sql.DateTime2(3), new Date())
        .input("Parent_Id", sql.UniqueIdentifier, Parent_Id); // ← UUID

      if (hasUOM) req2.input("M_UOM", sql.NVarChar(20), M_UOM || null);
      if (hasDS)
        req2.input("default_supplier_id", sql.Int, validDefaultSuppId);
      if (hasGL)
        req2.input("M_GLHeadId", sql.Int, M_GLHeadId ? parseInt(M_GLHeadId, 10) : null);
      if (hasCC)
        req2.input("M_CostCenterId", sql.Int, M_CostCenterId !== undefined && M_CostCenterId !== null && M_CostCenterId !== "" ? parseInt(M_CostCenterId, 10) : null);
      if (hasDOS2)
        req2.input("M_DaysOfSupply", sql.Int, M_DaysOfSupply != null && M_DaysOfSupply !== "" ? parseInt(M_DaysOfSupply, 10) : null);

      const result = await req2.query(`
        INSERT INTO dbo.Item_Master_Group (
          M_Id,
          M_Name, M_Description, M_Type,
          M_BelongsTo, M_Group, M_code,
          M_IdentityCode,
          M_HSN, M_CGST, M_IGST, M_SGST,
          ${hasUOM ? "M_UOM," : ""}
          ${hasDS ? "default_supplier_id," : ""}
          ${hasGL ? "M_GLHeadId," : ""}
          ${hasCC ? "M_CostCenterId," : ""}
          ${hasDOS2 ? "M_DaysOfSupply," : ""}
          M_CreatedBy, M_CreatedDate, Parent_Id
        )
        OUTPUT INSERTED.M_Id
        VALUES (
          NEWID(),
          @M_Name, @M_Description, @M_Type,
          @M_BelongsTo, @M_Group, @M_code,
          @M_IdentityCode,
          @M_HSN, @M_CGST, @M_IGST, @M_SGST,
          ${hasUOM ? "@M_UOM," : ""}
          ${hasDS ? "@default_supplier_id," : ""}
          ${hasGL ? "@M_GLHeadId," : ""}
          ${hasCC ? "@M_CostCenterId," : ""}
          ${hasDOS2 ? "@M_DaysOfSupply," : ""}
          @M_CreatedBy, @M_CreatedDate, @Parent_Id
        )
      `);

      const createdId = result.recordset[0].M_Id;
      await syncItemSuppliers(
        tx,
        createdId,
        supplier_ids,
        validDefaultSuppId,
        actor,
        Array.isArray(supplier_ids),
      );
      return createdId;
    });

    await bumpCacheVersion("item-master");
    await bumpCacheVersion("stock-ledger");
    await bumpCacheVersion("account-head-master");

    res.status(201).json({
      message: "Item created successfully",
      M_Id: newItemId,
    });
  } catch (err) {
    console.error("ITEM_MASTER INSERT ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── PUT update item ──────────────────────────────────────────────────────────
router.put("/:id", requirePageRight("item-master", "edit"), async (req, res) => {
  const { id } = req.params;
  const {
    M_Name,
    M_Description,
    M_Type,
    M_BelongsTo, // ← group M_Id (UUID)
    M_Group, // ← group Name (string)
    M_code, // ← short code
    M_IdentityCode,
    M_HSN,
    M_CGST,
    M_IGST,
    M_SGST,
    M_UOM,
    M_ApprovedBy,
    Parent_Id, // ← group M_Id (UUID)
    default_supplier_id,
    supplier_ids,
    M_GLHeadId,
    M_CostCenterId,
    M_DaysOfSupply,
    M_IsActive, // ← false disables the item; left out, the current value is kept
  } = req.body;

  if (!M_Name) return res.status(400).json({ error: "M_Name is required" });

  const shortCode = normalizeShortCode(M_code);
  if (shortCode && shortCode.length > SHORT_CODE_MAX)
    return res.status(400).json({ error: `Short code can be at most ${SHORT_CODE_MAX} characters.` });

  try {
    const pool = getPool();
    if (shortCode) {
      // An item that already shares its code with another (from before this rule) can still be saved
      // with that code untouched; changing it to a code another item uses is refused.
      const current = await pool
        .request()
        .input("id", sql.UniqueIdentifier, id)
        .query("SELECT M_code FROM dbo.Item_Master_Group WHERE M_Id = @id");
      const unchanged = (normalizeShortCode(current.recordset[0]?.M_code) || "").toUpperCase() === shortCode.toUpperCase();
      if (!unchanged) {
        const clash = await findItemWithShortCode(pool, shortCode, id);
        if (clash) return res.status(409).json({ error: duplicateCodeMessage(shortCode, clash) });
      }
    }
    const { hasUOM, hasDS, hasGL, hasCC, hasDOS2, hasActive } = await getItemOptionalCols(pool);
    const setActive = hasActive && M_IsActive !== undefined && M_IsActive !== null;
    const defaultSuppId = default_supplier_id ? parseInt(default_supplier_id, 10) : null;
    const validDefaultSuppId = defaultSuppId && Number.isInteger(defaultSuppId) ? defaultSuppId : null;
    const actor = req.user?.name || req.user?.email || null;

    const rowsAffected = await withTransaction(pool, async (tx) => {
      const req2 = tx
        .request()
        .input("M_Id", sql.UniqueIdentifier, id)
        .input("M_Name", sql.NVarChar(200), M_Name)
        .input("M_Description", sql.NVarChar(500), M_Description || null)
        .input("M_Type", sql.NVarChar(50), M_Type || null)
        .input("M_BelongsTo", sql.UniqueIdentifier, M_BelongsTo || null) // ← UUID
        .input("M_Group", sql.NVarChar(200), M_Group || null) // ← Name
        .input("M_code", sql.NVarChar(SHORT_CODE_MAX), shortCode) // ← short code
        .input("M_IdentityCode", sql.Bit, M_IdentityCode ? 1 : 0)
        .input("M_HSN", sql.NVarChar(20), M_HSN || null)
        .input("M_CGST", sql.Decimal(5, 2), M_CGST ?? null)
        .input("M_IGST", sql.Decimal(5, 2), M_IGST ?? null)
        .input("M_SGST", sql.Decimal(5, 2), M_SGST ?? null)
        .input("M_UpdatedBy", sql.Int, req.user?.userId || null)
        .input("UpdatedAt", sql.DateTime2(3), new Date())
        .input("M_ApprovedBy", sql.Int, M_ApprovedBy || null)
        .input("Parent_Id", sql.UniqueIdentifier, Parent_Id || null); // ← UUID

      if (hasUOM) req2.input("M_UOM", sql.NVarChar(20), M_UOM || null);
      if (hasDS)
        req2.input("default_supplier_id", sql.Int, validDefaultSuppId);
      if (hasGL)
        req2.input("M_GLHeadId", sql.Int, M_GLHeadId ? parseInt(M_GLHeadId, 10) : null);
      if (hasCC)
        req2.input("M_CostCenterId", sql.Int, M_CostCenterId !== undefined && M_CostCenterId !== null && M_CostCenterId !== "" ? parseInt(M_CostCenterId, 10) : null);
      if (hasDOS2)
        req2.input("M_DaysOfSupply", sql.Int, M_DaysOfSupply != null && M_DaysOfSupply !== "" ? parseInt(M_DaysOfSupply, 10) : null);
      if (setActive) req2.input("M_IsActive", sql.Bit, M_IsActive === false || M_IsActive === 0 || M_IsActive === "0" ? 0 : 1);

      const result = await req2.query(`
        UPDATE dbo.Item_Master_Group SET
          M_Name         = @M_Name,
          M_Description  = @M_Description,
          M_Type         = @M_Type,
          M_BelongsTo    = @M_BelongsTo,
          M_Group        = @M_Group,
          M_code         = @M_code,
          M_IdentityCode = @M_IdentityCode,
          M_HSN          = @M_HSN,
          M_CGST         = @M_CGST,
          M_IGST         = @M_IGST,
          M_SGST         = @M_SGST,
          ${hasUOM ? "M_UOM = @M_UOM," : ""}
          ${hasDS ? "default_supplier_id = @default_supplier_id," : ""}
          ${hasGL ? "M_GLHeadId = @M_GLHeadId," : ""}
          ${hasCC ? "M_CostCenterId = @M_CostCenterId," : ""}
          ${hasDOS2 ? "M_DaysOfSupply = @M_DaysOfSupply," : ""}
          ${setActive ? "M_IsActive = @M_IsActive," : ""}
          M_UpdatedBy    = @M_UpdatedBy,
          UpdatedAt      = @UpdatedAt,
          M_ApprovedBy   = @M_ApprovedBy,
          Parent_Id      = @Parent_Id
        WHERE M_Id = @M_Id
      `);

      const updated = result.rowsAffected[0] || 0;
      if (updated > 0) {
        await syncItemSuppliers(
          tx,
          id,
          supplier_ids,
          validDefaultSuppId,
          actor,
          Array.isArray(supplier_ids),
        );
      }
      return updated;
    });

    if (rowsAffected === 0)
      return res.status(404).json({ error: "Item not found" });

    await bumpCacheVersion("item-master");
    await bumpCacheVersion("stock-ledger");
    await bumpCacheVersion("account-head-master");

    res.json({ message: "Item updated successfully" });
  } catch (err) {
    console.error("ITEM_MASTER UPDATE ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── DELETE item ──────────────────────────────────────────────────────────────
router.delete("/:id", requirePageRight("item-master", "delete"), async (req, res) => {
  const { id } = req.params;
  try {
    const pool = getPool();
    const rowsAffected = await withTransaction(pool, async (tx) => {
      if (await hasSupplierItemsTable(tx)) {
        await tx
          .request()
          .input("itemId", sql.UniqueIdentifier, id)
          .query("DELETE FROM dbo.SupplierItems WHERE ItemId = @itemId");
      }
      const result = await tx
        .request()
        .input("M_Id", sql.UniqueIdentifier, id)
        .query("DELETE FROM dbo.Item_Master_Group WHERE M_Id = @M_Id");
      return result.rowsAffected[0] || 0;
    });
    if (rowsAffected === 0)
      return res.status(404).json({ error: "Item not found" });

    await bumpCacheVersion("item-master");
    await bumpCacheVersion("stock-ledger");
    await bumpCacheVersion("account-head-master");

    res.json({ message: "Item deleted successfully" });
  } catch (err) {
    console.error("ITEM_MASTER DELETE ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
module.exports._test = { normalizeShortCode };
