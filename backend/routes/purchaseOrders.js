const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { projectPredicate, projectAllowed, assertProjectAllowed } = require("../services/projectScope");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const { transition, restartApprovalCycle, getRecordStatus } = require("../services/approvalService");
const { snapshotRow, recordAmendment } = require("../services/amendmentLog");
const { requirePageRight } = require("../middleware/requirePageRight");
const { checkPermissionForMethod } = require("../middleware/routePermission");
const { validateBody } = require("../middleware/validateRequest");
const { requireValidId, checkRowsAffected, toJsonText: parseJson, parseJsonOrNull: safeJson } = require("../utils/routeHelpers");
const { downstreamOfPO } = require("../utils/materialChainGuard");
const { getDocumentChainForPO } = require("../services/poVehicleGrnChain");
const { getServicePurchaseOrders } = require("../services/invoiceLinking");
const {
  purchaseOrderBodySchema,
  purchaseOrderUpdateSchema,
} = require("../validation/financialRouteSchemas");
const {
  lockNextDocNumber,
  backPatchRecordId,
} = require("../utils/docNumberLock");
const {
  getMRItemFulfillment,
  recomputeMRFulfillment,
} = require("../services/materialRequestFulfillment");
const { multiMrReady, getPoMrIds, savePoMrs, lineMrSources } = require("../services/poMrLinks");
const supplierDeviation = require("../services/poSupplierDeviation");

// Recompute every MR a PO draws on — after it's created, edited, deleted or rejected. Best-effort.
async function recomputePoMrs(pool, mrIds, userEmail) {
  for (const mrId of mrIds) {
    try {
      await recomputeMRFulfillment(pool, mrId, userEmail || null);
    } catch (e) {
      console.error(`MR ${mrId} status update failed:`, e.message);
    }
  }
}

// Approve/Reject are exempt — transition() (approvalService.js) is the real
// authority there (role whitelist / approval-inbox edit right / named
// workflow approver), not this blanket per-module permission gate.
router.use((req, res, next) => {
  if (req.path.endsWith("/approve") || req.path.endsWith("/reject")) return next();
  return checkPermissionForMethod("Material", "PurchaseOrders")(req, res, next);
});

// Any route with :id — refuse a PO whose project is outside the user's scope.
router.param("id", async (req, res, next, id) => {
  if (!req.projectScope) return next();
  const poId = parseInt(id, 10);
  if (!Number.isFinite(poId)) return next();
  try {
    const r = await getPool().request().input("id", sql.Int, poId)
      .query("SELECT ProjectId FROM dbo.PurchaseOrders WHERE PurchaseOrderID = @id");
    if (r.recordset.length && !projectAllowed(req.projectScope, r.recordset[0].ProjectId)) {
      return res.status(403).json({ error: "You don't have access to this project." });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

const requireUserName = (req, res) => {
  const name = req.user?.name || req.user?.email;
  if (!name) {
    res.status(401).json({ error: "User context missing" });
    return null;
  }
  return name;
};



// Extract scalar GST fields from the GST JSON blob for the new columns
const extractGstScalars = (gstVal) => {
  const obj = typeof gstVal === "string" ? safeJson(gstVal) : gstVal;
  if (!obj) return { hsnCode: null, gstType: null, gstRate: null };
  return {
    hsnCode: obj.hsnCode || null,
    gstType: obj.type || null,
    gstRate: obj.rate != null ? parseFloat(obj.rate) || null : null,
  };
};

// Compute subtotal from POItems array (sum of qty × rate, before GST)
const computeSubtotal = (items) => {
  if (!Array.isArray(items) || items.length === 0) return null;
  return items.reduce((s, it) => {
    const qty = parseFloat(it.quantity) || 0;
    const rate = parseFloat(it.rate) || 0;
    return s + qty * rate;
  }, 0);
};

// A PO must be all-Goods or all-Service — never a mix. Goods items always
// have to be received via a GRN before they can be invoiced; Service items
// can be invoiced directly with no GRN (see the "service-eligible" PO
// endpoint used for direct/TOD invoicing). Mixing the two on one PO would
// make that invoice-eligibility ambiguous per line, so a Material Request
// containing both (e.g. Cement + Sand as Goods, Plastering as Service) must
// be split into separate POs by item type. Mirrors the same check in
// PurchaseOrderMaster.tsx's validate() — this is the server-side backstop
// in case that client-side check is ever bypassed.
async function assertNoMixedItemTypes(pool, poItemsArray) {
  const itemIds = [
    ...new Set(
      (Array.isArray(poItemsArray) ? poItemsArray : [])
        .map((it) => it.itemId)
        .filter((id) => id && typeof id === "string"),
    ),
  ];
  if (itemIds.length < 2) return; // can't mix with 0-1 distinct items

  const request = pool.request();
  const idParams = itemIds.map((id, i) => {
    const p = `mtItemId${i}`;
    request.input(p, sql.UniqueIdentifier, id);
    return `@${p}`;
  });
  const result = await request.query(`
    SELECT DISTINCT M_Type FROM dbo.Item_Master_Group
    WHERE M_Id IN (${idParams.join(",")}) AND M_Type IS NOT NULL AND M_Type <> ''
  `);
  const types = new Set(result.recordset.map((r) => r.M_Type));
  if (types.has("Goods") && types.has("Service")) {
    const err = new Error(
      "This PO mixes Goods and Service items. Create separate POs — one for the Goods items (they'll need a GRN) and another for the Service items (can be invoiced directly).",
    );
    err.status = 400;
    throw err;
  }
}

// The base date + longest lead time (Days of Supply) among the items on this
// PO — ExpectedDeliveryDate can never be earlier than this, since the
// slowest item to supply can't arrive any sooner. Mirrors the client-side
// min-date computation in PurchaseOrderMaster.tsx so a direct API call
// can't bypass it. Returns null when there's nothing to enforce.
async function computeMinExpectedDate(pool, baseDate, poItemsArray) {
  const itemIds = [
    ...new Set(
      (Array.isArray(poItemsArray) ? poItemsArray : [])
        .map((it) => it.itemId)
        .filter((id) => id && typeof id === "string"),
    ),
  ];
  if (!itemIds.length || !baseDate) return null;

  const hasCol = await pool
    .request()
    .query(
      `SELECT COUNT(1) AS cnt FROM sys.columns
       WHERE object_id = OBJECT_ID(N'dbo.Item_Master_Group') AND name = N'M_DaysOfSupply'`,
    )
    .then((r) => r.recordset[0].cnt > 0);
  if (!hasCol) return null;

  const request = pool.request();
  const idParams = itemIds.map((id, i) => {
    const p = `dosItemId${i}`;
    request.input(p, sql.UniqueIdentifier, id);
    return `@${p}`;
  });
  const result = await request.query(`
    SELECT MAX(M_DaysOfSupply) AS MaxDays
    FROM   dbo.Item_Master_Group
    WHERE  M_Id IN (${idParams.join(",")})
  `);
  const maxDays = result.recordset[0]?.MaxDays;
  if (!maxDays || maxDays <= 0) return null;

  const min = new Date(baseDate);
  min.setDate(min.getDate() + maxDays);
  return min;
}

// Resolve a FinYear.FId from its FName label (e.g. "2026-2027", "FY 2026-27",
// "AY24-25"). The label is whatever the frontend's Financial Year dropdown
// happens to display, and that name is free-text — it can contain any
// letters/spacing the Financial Year master allows — so an exact
// byte-for-byte string match silently failed (and left fy_id NULL, with the
// rest of the PO still saving "successfully") for anything that wasn't a
// perfect match. This now falls back to a trimmed/case-insensitive compare,
// then to matching on the two embedded year numbers, so any naming
// convention resolves correctly.
// Returns null if no label was supplied or no matching row exists.
const resolveFyId = async (pool, finYearLabel) => {
  if (!finYearLabel) return null;
  const label = String(finYearLabel).trim();
  if (!label) return null;
  try {
    const exact = await pool
      .request()
      .input("FName", sql.NVarChar, label)
      .query(
        "SELECT FId FROM dbo.FinYear WHERE LTRIM(RTRIM(FName)) = @FName",
      );
    if (exact.recordset[0]?.FId) return exact.recordset[0].FId;

    const digits = label.match(/\d+/g) ?? [];
    if (digits.length >= 1) {
      const startYear = Number(digits[0].length <= 2 ? `20${digits[0]}` : digits[0]);
      const endYear =
        digits.length >= 2
          ? Number(digits[1].length <= 2 ? `20${digits[1]}` : digits[1])
          : startYear + 1;
      const byYear = await pool
        .request()
        .input("StartYear", sql.Int, startYear)
        .input("EndYear", sql.Int, endYear)
        .query(
          `SELECT FId FROM dbo.FinYear
           WHERE YEAR(FStartDate) = @StartYear AND YEAR(FEndDate) = @EndYear`,
        );
      if (byYear.recordset[0]?.FId) return byYear.recordset[0].FId;
    }
    return null;
  } catch {
    return null;
  }
};

// Build the UOM-id lookup map: name → id (used when syncing PurchaseOrderItems)
const buildUomMap = async (pool) => {
  try {
    const r = await pool
      .request()
      .query("SELECT Id, UOMName FROM dbo.UOMMaster WHERE IsActive = 1");
    const map = {};
    for (const row of r.recordset) map[row.UOMName] = row.Id;
    return map;
  } catch {
    return {};
  }
};

// ─── Sync PurchaseOrderItems child rows ──────────────────────────────────────
//
// Strategy: delete all existing rows for this PO then re-insert from POItems
// JSON.  This keeps the normalised table perfectly in sync with the JSON blob
// without needing per-row diffing.  For the volumes typical of a PO (< 100
// lines) a delete-and-reinsert is fast and simple.
//
const syncLineItems = async (
  transaction,
  sqlRef,
  purchaseOrderID,
  poItems,
  uomMap,
  multiMr = false,
) => {
  if (!Array.isArray(poItems) || poItems.length === 0) return;

  // Delete existing child rows for this PO
  await transaction
    .request()
    .input("POID", sqlRef.Int, purchaseOrderID)
    .query("DELETE FROM dbo.PurchaseOrderItems WHERE PurchaseOrderID = @POID");

  // Re-insert each line item
  for (let i = 0; i < poItems.length; i++) {
    const it = poItems[i];
    const itemName = String(it.itemDescription || it.itemName || "").substring(
      0,
      255,
    );
    if (!itemName) continue; // skip blank rows

    const qty = parseFloat(it.quantity) || 0;
    const rate = parseFloat(it.rate) || 0;
    const amount = parseFloat(it.amount) || qty * rate;
    const uomName = String(it.unit || "").substring(0, 50);
    const uomId = uomMap[uomName] || null;
    // The MR lines this PO line draws on. One source keeps MRItemId on the line itself (as before); a line summed
    // from several MRs records each share in PurchaseOrderItemMRLinks (migration 585).
    const sources = lineMrSources(it);
    const singleMrItemId = sources.length === 1 ? sources[0].mrItemId : !multiMr && it.mrItemId ? parseInt(it.mrItemId, 10) : null;

    const inserted = await transaction
      .request()
      .input("POID", sqlRef.Int, purchaseOrderID)
      .input("ItemId", sqlRef.NVarChar(100), it.itemId || null)
      .input("ItemName", sqlRef.NVarChar(255), itemName)
      .input("ItemCode", sqlRef.NVarChar(50), it.itemCode || null)
      .input("Desc", sqlRef.NVarChar(sqlRef.MAX), it.description || null)
      .input("Qty", sqlRef.Decimal(18, 4), qty)
      .input("UomId", sqlRef.Int, uomId)
      .input("UomName", sqlRef.NVarChar(50), uomName || null)
      .input("Rate", sqlRef.Decimal(18, 4), rate)
      .input("TaxPct", sqlRef.Decimal(5, 2), parseFloat(it.tax) || 0)
      .input("LineAmt", sqlRef.Decimal(18, 2), amount)
      .input("Sort", sqlRef.Int, i)
      .input("ReceivedQty", sqlRef.Decimal(18, 4), 0)
      .input("MRItemId", sqlRef.Int, singleMrItemId)
      .input("CostCenterId", sqlRef.Int, it.costCenterId !== undefined && it.costCenterId !== null && it.costCenterId !== "" ? parseInt(it.costCenterId, 10) : null)
      .input("Now", sqlRef.DateTime2, new Date()).query(`
        INSERT INTO dbo.PurchaseOrderItems
          (PurchaseOrderID, ItemId, ItemName, ItemCode, Description,
           Quantity, ReceivedQty, UomId, UomName, Rate, TaxPct, LineAmount, SortOrder, MRItemId, CostCenterId, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES
          (@POID, @ItemId, @ItemName, @ItemCode, @Desc,
           @Qty, @ReceivedQty, @UomId, @UomName, @Rate, @TaxPct, @LineAmt, @Sort, @MRItemId, @CostCenterId, @Now)
      `);
    if (multiMr) {
      for (const src of sources) {
        await transaction
          .request()
          .input("POItemId", sqlRef.Int, inserted.recordset[0].Id)
          .input("MRItemId", sqlRef.Int, src.mrItemId)
          .input("Qty", sqlRef.Decimal(18, 4), src.qty)
          .query("INSERT INTO dbo.PurchaseOrderItemMRLinks (PurchaseOrderItemId, MRItemId, Quantity) VALUES (@POItemId, @MRItemId, @Qty)");
      }
    }
  }
};

// Keep dbo.SupplierItems automatically enriched whenever a PO is created or
// edited for a real vendor/supplier: additive-only (never removes manual tags),
// ignores StockTransfer / Rejected / Cancelled / Deleted POs and Landlords.
let _hasSupplierItemsTable = false;
async function autoTagSupplierItemsFromPo(pool, purchaseOrderId, actor) {
  try {
    if (!_hasSupplierItemsTable) {
      const tbl = await pool.request().query("SELECT OBJECT_ID('dbo.SupplierItems', 'U') AS tid");
      if (!tbl.recordset[0]?.tid) return;
      _hasSupplierItemsTable = true;
    }
    const res = await pool
      .request()
      .input("poId", sql.Int, purchaseOrderId)
      .input("actor", sql.NVarChar(100), actor || "po-auto-tag")
      .query(`
        INSERT INTO dbo.SupplierItems (SupplierLHeadId, ItemId, CreatedBy)
        SELECT DISTINCT
          po.SupplierID,
          im.M_Id,
          @actor
        FROM dbo.PurchaseOrders po
        JOIN dbo.PurchaseOrderItems poi
          ON poi.PurchaseOrderID = po.PurchaseOrderID
        JOIN dbo.AccountHeadMaster supp
          ON supp.LHeadId = po.SupplierID
        JOIN dbo.Item_Master_Group im
          ON CONVERT(NVARCHAR(50), im.M_Id) = LTRIM(RTRIM(CONVERT(NVARCHAR(100), poi.ItemId)))
        WHERE po.PurchaseOrderID = @poId
          AND ISNULL(po.Status, '') NOT IN ('Rejected', 'Cancelled', 'Deleted')
          AND ISNULL(po.POType, '') <> 'StockTransfer'
          AND RTRIM(supp.LHeadType) IN ('S', 'V')
          AND ISNULL(supp.LHeadCode, '') NOT LIKE 'PRJ-%-SUPP'
          AND ISNULL(supp.LHeadCategory, '') <> 'Landlord'
          AND (im.Parent_Id IS NOT NULL OR im.M_IdentityCode = 1)
          AND NOT EXISTS (
            SELECT 1
            FROM dbo.SupplierItems si
            WHERE si.SupplierLHeadId = po.SupplierID
              AND si.ItemId = im.M_Id
          )
      `);
    if (res.rowsAffected[0] > 0) {
      await Promise.all([
        bumpCacheVersion("account-head-master"),
        bumpCacheVersion("item-master"),
      ]);
    }
  } catch (e) {
    console.warn("[purchase-orders] autoTagSupplierItemsFromPo warning:", e?.message || e);
  }
}

// ─── Internal creation function ──────────────────────────────────────────────
// Extracted from POST / so other server-side callers (the Inter-Company
// Stock Transfer orchestrator) can create a real, fully-validated Purchase
// Order in-process without duplicating this validation/numbering/insert
// logic or making an HTTP self-call. Mechanical extraction — the POST route
// below now just calls this for the DB write, then keeps doing its own
// cache-bump, MR/QT status updates, and auto-submit exactly as before, so
// its behavior is unchanged. The orchestrator, by contrast, drives its own
// approval transition separately rather than auto-submitting to Pending —
// see interCompanyTransfer.js. Thrown errors carry a `.status` for the HTTP
// code to use.
const createPurchaseOrderInternal = async (pool, payload, userEmail) => {
  const {
    PurchaseOrderNo: poNoFromClient,
    PODate,
    ExpectedDeliveryDate,
    SupplierID,
    CompanyId,
    ProjectId,
    ItemDescription,
    Quantity,
    Unit,
    Rate,
    TotalAmount,
    PaymentTerms,
    Status,
    Remarks,
    DocTypeId,
    finYear,
    POItems,
    Discount,
    GST,
    SourceWOId,
    SourceWODocNo,
    SourceMRId,
    SourceMRDocNo,
    SourceMRIds,
    SourceWDId,
    SourceWDDocNo,
    SourceQTId,
    SourceQTDocNo,
    POType,
    SourceSaleOrderId,
    SourceSaleOrderDocNo,
    SourceSaleInvoiceId,
    SourceSaleInvoiceDocNo,
    CostCenterId,
    VendorInvoiceDate,
    VendorInvoiceNo,
    PaymentTermId,
  } = payload;

  const poItemsArray = Array.isArray(POItems)
    ? POItems
    : (safeJson(parseJson(POItems)) ?? []);
  const poItemsJson = JSON.stringify(poItemsArray);
  const discountJson = parseJson(Discount);
  const gstJson = parseJson(GST);
  const { hsnCode, gstType, gstRate } = extractGstScalars(GST);
  const subtotal =
    computeSubtotal(poItemsArray) ??
    (parseFloat(Quantity) * parseFloat(Rate) || 0);

  if (!PODate) {
    const err = new Error("PODate is required.");
    err.status = 400;
    throw err;
  }
  if (!SupplierID) {
    const err = new Error("SupplierID is required.");
    err.status = 400;
    throw err;
  }

  await assertNoMixedItemTypes(pool, poItemsArray);

  if (ExpectedDeliveryDate) {
    const minDate = await computeMinExpectedDate(pool, PODate, poItemsArray);
    if (minDate && new Date(ExpectedDeliveryDate) < minDate) {
      const err = new Error(
        `Expected Delivery can't be earlier than ${minDate.toISOString().slice(0, 10)} — the slowest item to supply needs that long.`,
      );
      err.status = 400;
      throw err;
    }
  }

  // Enforce: a PO can only be raised against a paid Sale Invoice
  // (Sale Order workflow — Migration 111).
  if (SourceSaleInvoiceId) {
    const siId = parseInt(SourceSaleInvoiceId, 10);
    const siCheck = await pool
      .request()
      .input("SIId", sql.Int, siId)
      .query(
        "SELECT SaleInvoiceID, PaymentStatus, Amount FROM dbo.SaleInvoices WHERE SaleInvoiceID = @SIId AND IsDeleted = 0",
      );

    if (!siCheck.recordset.length) {
      const err = new Error("Source Sale Invoice not found.");
      err.status = 404;
      throw err;
    }

    const siStatus = siCheck.recordset[0].PaymentStatus;
    if (siStatus !== "Paid") {
      const err = new Error(
        `Cannot create Purchase Order: Sale Invoice is "${siStatus}". Only fully Paid Sale Invoices can be used to raise a Purchase Order.`,
      );
      err.status = 400;
      throw err;
    }
  }

  // Every Material Request this PO is raised against: SourceMRId (the first) plus SourceMRIds (several MRs merged
  // into one PO). Each must be Approved / Partially Fulfilled, all of them of one company and one project, and that
  // the PO's own company and project too — no mixing.
  const multiMr = await multiMrReady(pool);
  const mrIds = [...new Set([SourceMRId, ...(Array.isArray(SourceMRIds) ? SourceMRIds : [])]
    .map((x) => parseInt(x, 10)).filter(Number.isFinite))];
  if (mrIds.length > 1 && !multiMr) {
    const err = new Error("Raising one PO from several Material Requests needs migration 585 to be run first.");
    err.status = 400;
    throw err;
  }
  const taggedMrs = [];
  if (mrIds.length) {
    const r = pool.request();
    mrIds.forEach((id, i) => r.input(`mr${i}`, sql.Int, id));
    const rows = (await r.query(`
      SELECT MRId, DocNo, Status, CompanyId, ProjectId FROM dbo.MaterialRequests
      WHERE MRId IN (${mrIds.map((_, i) => `@mr${i}`).join(", ")})`)).recordset;
    const byId = new Map(rows.map((m) => [m.MRId, m]));
    for (const id of mrIds) {
      const mr = byId.get(id);
      if (!mr) {
        const err = new Error("Source Material Request not found.");
        err.status = 404;
        throw err;
      }
      if (!["Approved", "Partially Fulfilled"].includes(mr.Status)) {
        const err = new Error(
          `Cannot create a Purchase Order: Material Request ${mr.DocNo || id} is "${mr.Status}". Only Approved or Partially Fulfilled Material Requests can be used to raise a Purchase Order.`,
        );
        err.status = 400;
        throw err;
      }
      taggedMrs.push({ id, docNo: mr.DocNo });
    }
    const first = byId.get(mrIds[0]);
    const mismatch = rows.find((m) => String(m.CompanyId) !== String(first.CompanyId) || String(m.ProjectId) !== String(first.ProjectId));
    if (mismatch) {
      const err = new Error(`${mismatch.DocNo} belongs to a different company or project — one PO can only combine Material Requests of the same company and project.`);
      err.status = 400;
      throw err;
    }
    if ((CompanyId && String(CompanyId) !== String(first.CompanyId)) || (ProjectId && String(ProjectId) !== String(first.ProjectId))) {
      const err = new Error("The PO's company and project must be the ones its Material Requests were raised for.");
      err.status = 400;
      throw err;
    }

    // Per MR line cap: what this PO takes from each MR line (a summed line spreads over several), plus what was
    // already ordered against it, can't exceed what was requested — even if the frontend's own cap is bypassed.
    const pending = new Map();
    for (const id of mrIds) {
      for (const f of await getMRItemFulfillment(pool, id)) pending.set(f.MRItemId, f);
    }
    const asked = new Map();
    for (const it of poItemsArray) {
      for (const src of lineMrSources(it)) {
        if (!pending.has(src.mrItemId)) {
          const err = new Error(`"${it.itemDescription || it.itemName || "A line"}" points at an item that isn't on the tagged Material Requests.`);
          err.status = 400;
          throw err;
        }
        asked.set(src.mrItemId, (asked.get(src.mrItemId) || 0) + src.qty);
      }
    }
    for (const [mrItemId, qty] of asked) {
      const f = pending.get(mrItemId);
      if (qty - f.PendingQty > 0.0001) {
        const err = new Error(`Cannot order ${qty} of "${f.ItemName}" — only ${f.PendingQty} still pending on its Material Request.`);
        err.status = 400;
        throw err;
      }
    }
  }

  const uomMap = await buildUomMap(pool);
  const fyId = await resolveFyId(pool, finYear);
  const { hasCC, hasVID, hasVIN, hasPT } = await getPOCols(pool);

  const transaction = pool.transaction();
  await transaction.begin();

  try {
    // Generate document number server-side when a document type is selected.
    // Client-provided values are previews only and are intentionally ignored
    // for numbered PO documents.
    let finalDocNo = null;
    if (DocTypeId) {
      finalDocNo = await lockNextDocNumber(pool, sql, {
        docTypeId: parseInt(DocTypeId, 10),
        finYear,
        tableName: "PurchaseOrders",
        issuedBy: userEmail,
      });
    } else {
      finalDocNo = poNoFromClient || null;
    }

    if (!finalDocNo) {
      const err = new Error(
        "PurchaseOrderNo is required. Select a document type or enter a PO number manually.",
      );
      err.status = 400;
      throw err;
    }

    const insertReq = transaction
      .request()
      .input("PurchaseOrderNo", sql.NVarChar(100), finalDocNo)
      .input("PODate", sql.Date, PODate)
      .input(
        "ExpectedDeliveryDate",
        sql.Date,
        ExpectedDeliveryDate || PODate,
      )
      .input("SupplierID", sql.Int, parseInt(SupplierID, 10))
      .input("CompanyId", sql.Int, CompanyId ? parseInt(CompanyId, 10) : null)
      .input("ProjectId", sql.Int, ProjectId ? parseInt(ProjectId, 10) : null)
      .input("ItemDescription", sql.NVarChar(sql.MAX), ItemDescription || null)
      .input("Quantity", sql.Decimal(18, 2), parseFloat(Quantity) || 0)
      .input("Unit", sql.NVarChar(50), Unit || "NOS")
      .input("Rate", sql.Decimal(18, 2), parseFloat(Rate) || 0)
      .input("SubtotalAmount", sql.Decimal(18, 2), subtotal)
      .input("TotalAmount", sql.Decimal(18, 2), parseFloat(TotalAmount) || 0)
      .input("HsnCode", sql.NVarChar(20), hsnCode)
      .input("GstType", sql.NVarChar(20), gstType)
      .input("GstRate", sql.Decimal(5, 2), gstRate)
      .input("PaymentTerms", sql.NVarChar(sql.MAX), PaymentTerms || null)
      .input("Status", sql.NVarChar(50), Status || "Draft")
      .input("Remarks", sql.NVarChar(sql.MAX), Remarks || null)
      .input("DocTypeId", sql.Int, DocTypeId ? parseInt(DocTypeId, 10) : null)
      .input("DocNo", sql.NVarChar(100), finalDocNo)
      .input("CreatedBy", sql.NVarChar(100), userEmail)
      .input("CreatedAt", sql.DateTime2, new Date())
      .input("POItems", sql.NVarChar(sql.MAX), poItemsJson)
      .input("Discount", sql.NVarChar(sql.MAX), discountJson)
      .input("GST", sql.NVarChar(sql.MAX), gstJson)
      .input(
        "SourceWOId",
        sql.Int,
        SourceWOId ? parseInt(SourceWOId, 10) : null,
      )
      .input("SourceWODocNo", sql.NVarChar(100), SourceWODocNo || null)
      .input(
        "SourceMRId",
        sql.Int,
        taggedMrs[0]?.id ?? null,
      )
      .input("SourceMRDocNo", sql.NVarChar(100), taggedMrs[0]?.docNo || SourceMRDocNo || null)
      .input(
        "SourceWDId",
        sql.Int,
        SourceWDId ? parseInt(SourceWDId, 10) : null,
      )
      .input("SourceWDDocNo", sql.NVarChar(100), SourceWDDocNo || null)
      .input(
        "SourceQTId",
        sql.Int,
        SourceQTId ? parseInt(SourceQTId, 10) : null,
      )
      .input("SourceQTDocNo", sql.NVarChar(100), SourceQTDocNo || null)
      .input(
        "SourceSaleOrderId",
        sql.Int,
        SourceSaleOrderId ? parseInt(SourceSaleOrderId, 10) : null,
      )
      .input("SourceSaleOrderDocNo", sql.NVarChar(100), SourceSaleOrderDocNo || null)
      .input(
        "SourceSaleInvoiceId",
        sql.Int,
        SourceSaleInvoiceId !== undefined && SourceSaleInvoiceId !== null && SourceSaleInvoiceId !== "" ? parseInt(SourceSaleInvoiceId, 10) : null,
      )
      .input("SourceSaleInvoiceDocNo", sql.NVarChar(100), SourceSaleInvoiceDocNo || null)
      .input(
        "POType",
        sql.NVarChar(20),
        POType ||
          (SourceSaleInvoiceId
            ? "SaleOrder"
            : SourceQTId
            ? "QPO"
            : SourceWOId
            ? "WO_PO"
            : taggedMrs.length
            ? "Normal"
            : SourceWDId
            ? "WO_PO"
            : "Direct"),
      )
      .input("FyId", sql.Int, fyId);

    if (hasCC) insertReq.input("CostCenterId", sql.Int, CostCenterId !== undefined && CostCenterId !== null && CostCenterId !== "" ? parseInt(CostCenterId, 10) : null);
    if (hasVID) insertReq.input("VendorInvoiceDate", sql.Date, VendorInvoiceDate || null);
    if (hasVIN) insertReq.input("VendorInvoiceNo", sql.NVarChar(100), VendorInvoiceNo || null);
    if (hasPT) insertReq.input("PaymentTermId", sql.Int, PaymentTermId ? parseInt(PaymentTermId, 10) : null);

    const result = await insertReq.query(`
        INSERT INTO dbo.PurchaseOrders (
          PurchaseOrderNo, PODate, ExpectedDeliveryDate, SupplierID, CompanyId,
          ProjectId, ItemDescription, Quantity, Unit, Rate,
          SubtotalAmount, TotalAmount,
          HsnCode, GstType, GstRate,
          PaymentTerms, Status, Remarks, DocTypeId, DocNo,
          CreatedBy, CreatedAt, POItems, Discount, GST,
          SourceWOId, SourceWODocNo,
          SourceMRId, SourceMRDocNo,
          SourceWDId, SourceWDDocNo,
          SourceQTId, SourceQTDocNo,
          SourceSaleOrderId, SourceSaleOrderDocNo,
          SourceSaleInvoiceId, SourceSaleInvoiceDocNo,
          POType, fy_id
          ${hasCC ? ", CostCenterId" : ""}
          ${hasVID ? ", VendorInvoiceDate" : ""}
          ${hasVIN ? ", VendorInvoiceNo" : ""}
          ${hasPT ? ", PaymentTermId" : ""}
        )
        OUTPUT INSERTED.PurchaseOrderID
        VALUES (
          @PurchaseOrderNo, @PODate, @ExpectedDeliveryDate, @SupplierID, @CompanyId,
          @ProjectId, @ItemDescription, @Quantity, @Unit, @Rate,
          @SubtotalAmount, @TotalAmount,
          @HsnCode, @GstType, @GstRate,
          @PaymentTerms, @Status, @Remarks, @DocTypeId, @DocNo,
          @CreatedBy, @CreatedAt, @POItems, @Discount, @GST,
          @SourceWOId, @SourceWODocNo,
          @SourceMRId, @SourceMRDocNo,
          @SourceWDId, @SourceWDDocNo,
          @SourceQTId, @SourceQTDocNo,
          @SourceSaleOrderId, @SourceSaleOrderDocNo,
          @SourceSaleInvoiceId, @SourceSaleInvoiceDocNo,
          @POType, @FyId
          ${hasCC ? ", @CostCenterId" : ""}
          ${hasVID ? ", @VendorInvoiceDate" : ""}
          ${hasVIN ? ", @VendorInvoiceNo" : ""}
          ${hasPT ? ", @PaymentTermId" : ""}
        )
      `);

    const newId = result.recordset[0].PurchaseOrderID;

    await syncLineItems(transaction, sql, newId, poItemsArray, uomMap, multiMr);
    await savePoMrs(pool, transaction, newId, taggedMrs);

    if (DocTypeId) {
      await backPatchRecordId(pool, sql, finalDocNo, "PurchaseOrders", newId);
    }

    await transaction.commit();

    return { PurchaseOrderID: newId, PurchaseOrderNo: finalDocNo };
  } catch (err) {
    try {
      await transaction.rollback();
    } catch {
      /* already rolled back */
    }
    throw err;
  }
};

// ─── SELECT columns shared by GET / and GET /:id ─────────────────────────────
// Built lazily on first use — migration-148 columns may not exist yet.

let _poCols = null;
let _poSelect = null;

async function getPOCols(pool) {
  if (_poCols) return _poCols;
  const check = async (col) => {
    const r = await pool.request()
      .input("T", sql.NVarChar(128), "PurchaseOrders")
      .input("C", sql.NVarChar(128), col)
      .query("SELECT 1 AS f FROM sys.columns WHERE object_id=OBJECT_ID(@T) AND name=@C");
    return !!r.recordset[0];
  };
  const [hasCC, hasVID, hasVIN, hasPT] = await Promise.all([
    check("CostCenterId"), check("VendorInvoiceDate"), check("VendorInvoiceNo"), check("PaymentTermId"),
  ]);
  _poCols = { hasCC, hasVID, hasVIN, hasPT };
  return _poCols;
}

async function getPOSelect(pool) {
  if (_poSelect) return _poSelect;
  const { hasCC, hasVID, hasVIN, hasPT } = await getPOCols(pool);

  _poSelect = `
  SELECT
    po.PurchaseOrderID,
    po.PurchaseOrderNo,
    po.PODate,
    po.ExpectedDeliveryDate,
    po.SupplierID,
    ah.LHeadName          AS SupplierName,
    ah.LGSTType           AS SupplierGstType,
    ah.LGST               AS SupplierGst,
    po.CompanyId,
    co.name               AS CompanyName,
    po.ProjectId,
    pr.name               AS ProjectName,
    po.ItemDescription,
    po.Quantity,
    po.Unit,
    po.Rate,
    po.SubtotalAmount,
    po.TotalAmount,
    po.HsnCode,
    po.GstType,
    po.GstRate,
    po.PaymentTerms,
    po.Remarks,
    po.Status,
    -- Every line's received quantity (kept in step by each GRN) has reached what was ordered.
    CAST(CASE WHEN EXISTS (SELECT 1 FROM dbo.PurchaseOrderItems fr WHERE fr.PurchaseOrderID = po.PurchaseOrderID)
      AND NOT EXISTS (SELECT 1 FROM dbo.PurchaseOrderItems fr WHERE fr.PurchaseOrderID = po.PurchaseOrderID
                        AND ISNULL(fr.ReceivedQty, 0) < ISNULL(fr.Quantity, 0) - 0.0001)
      THEN 1 ELSE 0 END AS BIT) AS FullyReceived,
    po.CreatedBy,
    COALESCE(cu.name, po.CreatedBy) AS CreatedByName,
    po.CreatedAt,
    po.UpdatedAt,
    po.ApprovedBy,
    po.ApprovedAt,
    po.DocTypeId,
    po.DocNo,
    po.ParentDocNo,
    po.RootExBDocNo,
    po.fy_id,
    COALESCE(
      fy.FName,
      (SELECT TOP 1 fyWO.FName
       FROM dbo.WorkOrderHeader woh
       JOIN dbo.FinYear fyWO
         ON woh.DocumentDate >= fyWO.FStartDate
        AND woh.DocumentDate <= fyWO.FEndDate
       WHERE woh.Id = po.SourceWOId)
    )                     AS FinYearName,
    po.SequenceNo,
    po.POItems,
    po.Discount,
    po.GST,
    po.SourceWOId,
    po.SourceWODocNo,
    po.SourceMRId,
    po.SourceMRDocNo,
    po.SourceWDId,
    po.SourceWDDocNo,
    po.SourceQTId,
    po.SourceQTDocNo,
    po.SourceSaleOrderId,
    po.SourceSaleOrderDocNo,
    po.SourceSaleInvoiceId,
    po.SourceSaleInvoiceDocNo,
    po.POType,
    po.SupplierAcknowledged,
    po.SupplierAcknowledgedAt,
    po.SuppliedDate,
    po.ChallanNumber,
    ${hasCC ? "po.CostCenterId" : "CAST(NULL AS INT) AS CostCenterId"},
    ${hasVID ? "po.VendorInvoiceDate" : "CAST(NULL AS DATE) AS VendorInvoiceDate"},
    ${hasVIN ? "po.VendorInvoiceNo" : "CAST(NULL AS NVARCHAR(100)) AS VendorInvoiceNo"},
    ${hasCC ? "cc.Name" : "CAST(NULL AS NVARCHAR(200))"} AS CostCenterName,
    ${hasPT ? "po.PaymentTermId" : "CAST(NULL AS INT) AS PaymentTermId"},
    ${hasPT ? "pt.Description" : "CAST(NULL AS NVARCHAR(500))"} AS PaymentTermDescription,
    ${hasPT ? "pt.Days" : "CAST(NULL AS INT)"} AS PaymentTermDays,
    td.Prefix             AS DocTypePrefix,
    td.Description        AS DocTypeDescription,
    -- The MR this PO is ultimately tagged to — direct (po.SourceMRId, set
    -- when the PO was raised straight off an MR) or indirect (raised off a
    -- Quotation that itself was raised off an MR — po.SourceMRDocNo isn't
    -- reliably back-filled in that case, so fall back to the Quotation's
    -- own SourceMRDocNo). See backend/routes/materialChain.js's
    -- getEffectiveMR for the same fallback used by the chain API.
    COALESCE(po.SourceMRDocNo, qt.SourceMRDocNo) AS EffectiveMRDocNo,
    COALESCE(po.SourceMRId, qt.SourceMRId)       AS EffectiveMRId
  FROM dbo.PurchaseOrders po
  LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId    = po.SupplierID
  LEFT JOIN dbo.enterprise        co ON co.id         = po.CompanyId
  LEFT JOIN dbo.enterprise        pr ON pr.id         = po.ProjectId
  LEFT JOIN dbo.FinYear           fy ON fy.FId        = po.fy_id
  LEFT JOIN dbo.TypeOfDoc         td ON td.TypeOfDocId = po.DocTypeId
  LEFT JOIN dbo.Quotations        qt ON qt.QuotationId = po.SourceQTId
  -- Plain = (both columns are case-insensitive, CI_AS): LOWER() on both sides hid the email index and gave a
  -- plan that took 3-4 s to run the 10-row list page.
  LEFT JOIN dbo.users             cu ON cu.email = po.CreatedBy
  ${hasCC ? "LEFT JOIN dbo.CostCenter cc ON cc.CostCenterId = po.CostCenterId" : ""}
  ${hasPT ? "LEFT JOIN dbo.VendorPaymentTerm pt ON pt.PaymentTermId = po.PaymentTermId" : ""}
`;
  return _poSelect;
}

const mapRow = (po) => ({
  ...po,
  POItems: safeJson(po.POItems) ?? [],
  Discount: safeJson(po.Discount) ?? null,
  GST: safeJson(po.GST) ?? null,
});

// ── GET /  (List with Pagination) ────────────────────────────────────────────
const listPurchaseOrders = async (req, res) => {
    try {
      const pool = getPool();
      const page = Math.max(parseInt(req.query.page) || 1, 1);
      const limit = Math.min(Math.max(parseInt(req.query.limit) || 10, 1), 500);
      const offset = (page - 1) * limit;

      const sourceWOId = req.query.sourceWOId
        ? parseInt(req.query.sourceWOId, 10)
        : null;

      const fyId = req.query.fyId ? parseInt(req.query.fyId, 10) : null;

      const sourceSaleInvoiceId = req.query.sourceSaleInvoiceId
        ? parseInt(req.query.sourceSaleInvoiceId, 10)
        : null;

      // ?poType=WO_PO  → show only WO-POs
      // ?poType=Direct → show only direct POs (excludes WO-POs)
      // (no param)     → show ALL types (default: includes WO-POs)
      const poTypeFilter = req.query.poType
        ? req.query.poType.toString().trim()
        : null;

      // Short Closed POs are legacy year-end write-offs — excluded from every
      // operational lookup (GRN's PO picker, etc.) by default so they can't
      // accidentally be selected for a new transaction, but the PO list page
      // itself opts back in via ?includeShortClosed=1 so they stay fully
      // visible for document search/history.
      const includeShortClosed = req.query.includeShortClosed === "1";
      const companyId = req.query.companyId
        ? parseInt(req.query.companyId, 10) || null
        : null;
      const projectId = req.query.projectId
        ? parseInt(req.query.projectId, 10) || null
        : null;

      const groupByProject = req.query.groupBy === "project";

      const whereConditions = [];
      if (sourceWOId) whereConditions.push("po.SourceWOId = @sourceWOId");
      if (fyId) whereConditions.push("po.fy_id = @fyId");
      if (sourceSaleInvoiceId)
        whereConditions.push("po.SourceSaleInvoiceId = @sourceSaleInvoiceId");
      if (poTypeFilter) whereConditions.push("po.POType = @poTypeFilter");
      if (!includeShortClosed) whereConditions.push("ISNULL(po.Status, '') != 'Short Closed'");
      if (companyId) whereConditions.push("po.CompanyId = @companyId");
      if (projectId) whereConditions.push("po.ProjectId = @projectId");
      // Item filter: POs with at least one line of this item. Item ids are GUID strings (PurchaseOrderItems.ItemId
      // is NVARCHAR); lines saved without an id match on the item's name.
      const itemId = typeof req.query.itemId === "string" && /^[\w-]{1,100}$/.test(req.query.itemId) ? req.query.itemId : null;
      if (itemId)
        whereConditions.push(`EXISTS (SELECT 1 FROM dbo.PurchaseOrderItems poi WHERE poi.PurchaseOrderID = po.PurchaseOrderID
          AND (LTRIM(RTRIM(poi.ItemId)) = @itemId
               OR (NULLIF(LTRIM(RTRIM(poi.ItemId)), '') IS NULL
                   AND poi.ItemName = (SELECT TOP 1 M_Name FROM dbo.Item_Master_Group WHERE CAST(M_Id AS NVARCHAR(100)) = @itemId))))`);
      if (req.projectScope) whereConditions.push(projectPredicate(req.projectScope, "po.ProjectId", "").trim());
      const whereClause = whereConditions.length
        ? `WHERE ${whereConditions.join(" AND ")}`
        : "";

      const PO_SELECT = await getPOSelect(pool);
      const result = await pool
        .request()
        .input("offset", sql.Int, offset)
        .input("limit", sql.Int, limit)
        .input("sourceWOId", sql.Int, sourceWOId)
        .input("fyId", sql.Int, fyId)
        .input("sourceSaleInvoiceId", sql.Int, sourceSaleInvoiceId)
        .input("poTypeFilter", sql.NVarChar(20), poTypeFilter)
        .input("companyId", sql.Int, companyId)
        .input("projectId", sql.Int, projectId)
        .input("itemId", sql.NVarChar(100), itemId).query(`
        ${
          groupByProject
            ? `
        -- groupBy=project pages by PROJECT: each page holds @limit whole
        -- projects (most recent PO first) with every one of their POs.
        WITH base AS (
          ${PO_SELECT}
          ${whereClause}
        ),
        proj AS (
          SELECT ISNULL(ProjectId, 0) AS PKey, MAX(PurchaseOrderID) AS LastId FROM base GROUP BY ISNULL(ProjectId, 0)
        ),
        ranked AS (
          SELECT PKey, ROW_NUMBER() OVER (ORDER BY LastId DESC) AS rn, COUNT(*) OVER () AS _total FROM proj
        )
        SELECT b.*, r._total FROM base b JOIN ranked r ON r.PKey = ISNULL(b.ProjectId, 0)
        WHERE r.rn > @offset AND r.rn <= @offset + @limit
        ORDER BY r.rn, b.PurchaseOrderID DESC`
            : `
        SELECT *, COUNT(*) OVER() AS _total FROM (
          ${PO_SELECT}
          ${whereClause}
        ) _po
        ORDER BY _po.PurchaseOrderID DESC
        OFFSET @offset ROWS
        FETCH NEXT @limit ROWS ONLY`
        }
      `);

      const total = result.recordset[0]?._total ?? 0;

      // The global request-timeout middleware (30s) may have already sent a
      // 503 while this query was still running — the DB call itself isn't
      // cancelled by an HTTP timeout, so it can resolve (or reject, below)
      // well after that. Writing a second response here would crash with
      // ERR_HTTP_HEADERS_SENT instead of just being a harmless no-op.
      if (res.headersSent) return;
      res.json({
        data: result.recordset.map((r) => {
          const { _total, ...rest } = r;
          return mapRow(rest);
        }),
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      });
    } catch (err) {
      console.error("GET PurchaseOrders error:", err);
      if (res.headersSent) return;
      res.status(500).json({ error: err.message });
    }
};
router.get("/", cache("purchase-orders", 300, { shared: true }), listPurchaseOrders);

// ── GET /service-eligible — POs whose items are all Service items ────────────
// Backs the Invoice page's "PO" tab: goods must go through a GRN first,
// but a Service-only PO can be invoiced directly. Declared before /:id so
// "service-eligible" isn't swallowed as an :id param.
router.get("/service-eligible", async (req, res) => {
  try {
    const pool = getPool();
    const pos = await getServicePurchaseOrders(pool);
    res.json(req.projectScope ? pos.filter((po) => projectAllowed(req.projectScope, po.ProjectId)) : pos);
  } catch (err) {
    console.error("GET service-eligible POs error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /:id ──────────────────────────────────────────────────────────────────
const getPurchaseOrderDetail = async (req, res) => {
  try {
    const id = requireValidId(req, res);
    if (!id) return;
    const pool = getPool();
    const PO_SELECT = await getPOSelect(pool);
    const result = await pool.request().input("PurchaseOrderID", sql.Int, id)
      .query(`
        ${PO_SELECT}
        WHERE po.PurchaseOrderID = @PurchaseOrderID
      `);

    if (result.recordset.length === 0)
      return res.status(404).json({ error: "Purchase order not found" });

    // Also return normalised line items for the new form
    const lineItems = await pool.request().input("POID", sql.Int, id).query(`
        SELECT
          poi.Id, poi.PurchaseOrderID, poi.ItemId, poi.ItemName, poi.ItemCode, poi.Description,
          poi.Quantity, poi.ReceivedQty, poi.UomId, poi.UomName, poi.Rate, poi.Discount, poi.TaxPct,
          poi.LineAmount, poi.SortOrder, poi.CostCenterId,
          cc.Name AS CostCenterName, cc.Code AS CostCenterCode
        FROM dbo.PurchaseOrderItems poi
        LEFT JOIN dbo.CostCenter cc ON cc.CostCenterId = poi.CostCenterId
        WHERE poi.PurchaseOrderID = @POID
        ORDER BY poi.SortOrder
      `);

    // Every Material Request this PO is raised against (one, or several merged into it).
    let sourceMRs = [];
    try {
      const mrIds = await getPoMrIds(pool, id);
      if (mrIds.length) {
        const mr = pool.request();
        mrIds.forEach((m, i) => mr.input(`m${i}`, sql.Int, m));
        const rows = (await mr.query(`SELECT MRId, DocNo FROM dbo.MaterialRequests WHERE MRId IN (${mrIds.map((_, i) => `@m${i}`).join(", ")})`)).recordset;
        const doc = new Map(rows.map((r) => [r.MRId, r.DocNo]));
        sourceMRs = mrIds.map((m) => ({ MRId: m, DocNo: doc.get(m) || null }));
      }
    } catch (e) {
      console.error("PO source MRs lookup failed:", e.message);
    }

    // Sum of all non-rejected GRNs already submitted against this PO.
    // Used by the GRN form to show the true remaining balance.
    const receivedResult = await pool.request().input("POID2", sql.Int, id)
      .query(`
        SELECT ISNULL(SUM(TotalAmount), 0) AS POTotalReceived
        FROM dbo.GoodsReceiptNotes
        WHERE POID = @POID2 AND Status != 'Rejected'
      `);
    const poTotalReceived = Number(
      receivedResult.recordset[0]?.POTotalReceived ?? 0,
    );

    res.json({
      ...mapRow(result.recordset[0]),
      LineItems: lineItems.recordset,
      POTotalReceived: poTotalReceived,
      SourceMRs: sourceMRs,
    });
  } catch (err) {
    console.error("GET PurchaseOrder by id error:", err);
    res.status(500).json({ error: err.message });
  }
};
// GET /last-rates?supplierId=&itemIds=1,2&excludeId= — for each item, the base rate (excl. GST) it was last ordered at
// from this supplier: the latest PO by date that wasn't rejected or cancelled (the PO being edited is left out). The
// PO form shows it beside the line's rate. Respects project scope.
router.get("/last-rates", async (req, res) => {
  const supplierId = parseInt(req.query.supplierId, 10);
  const itemIds = String(req.query.itemIds || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 100);
  const excludeId = parseInt(req.query.excludeId, 10);
  if (!Number.isFinite(supplierId) || !itemIds.length) return res.json([]);
  try {
    const r = getPool().request().input("sup", sql.Int, supplierId).input("ex", sql.Int, Number.isFinite(excludeId) ? excludeId : null);
    itemIds.forEach((id, i) => r.input(`it${i}`, sql.NVarChar(100), id));
    const result = await r.query(`
      SELECT ItemId, Rate, UomName, PurchaseOrderID, DocNo, PODate, Status FROM (
        SELECT CONVERT(NVARCHAR(100), poi.ItemId) AS ItemId, poi.Rate, poi.UomName, po.PurchaseOrderID,
               COALESCE(po.DocNo, po.PurchaseOrderNo) AS DocNo, po.PODate, po.Status,
               ROW_NUMBER() OVER (PARTITION BY poi.ItemId ORDER BY po.PODate DESC, po.PurchaseOrderID DESC, poi.SortOrder) AS rn
        FROM dbo.PurchaseOrderItems poi
        JOIN dbo.PurchaseOrders po ON po.PurchaseOrderID = poi.PurchaseOrderID
        WHERE po.SupplierID = @sup
          AND ISNULL(po.Status, '') NOT IN ('Rejected', 'Cancelled', 'Deleted')
          AND (@ex IS NULL OR po.PurchaseOrderID <> @ex)
          AND CONVERT(NVARCHAR(100), poi.ItemId) IN (${itemIds.map((_, i) => `@it${i}`).join(", ")})
          ${req.projectScope ? projectPredicate(req.projectScope, "po.ProjectId") : ""}
      ) x WHERE rn = 1
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The quotations for these MRs (or this quotation) whose lowest (L1) supplier is not this one — the PO form asks for a
// reason when there are any. excludeId: an existing PO being edited (its own MRs and quotation are added).
router.get("/l1-check", async (req, res) => {
  const ids = (v) => String(v || "").split(",").map((x) => parseInt(x, 10)).filter(Number.isFinite).slice(0, 50);
  try {
    const pool = getPool();
    let mrIds = ids(req.query.mrIds);
    let qtId = parseInt(req.query.qtId, 10);
    const poId = parseInt(req.query.excludeId, 10);
    if (Number.isFinite(poId)) {
      mrIds = [...mrIds, ...(await getPoMrIds(pool, poId))];
      const row = (await pool.request().input("id", sql.Int, poId)
        .query("SELECT SourceQTId FROM dbo.PurchaseOrders WHERE PurchaseOrderID = @id")).recordset[0];
      if (!Number.isFinite(qtId) && row?.SourceQTId) qtId = row.SourceQTId;
    }
    res.json(await supplierDeviation.findL1Deviations(pool, { mrIds, qtId: Number.isFinite(qtId) ? qtId : null, supplierId: req.query.supplierId }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /item-register — Reports > Material > PO Item Register ───────────────
// One row per PO line (dbo.PurchaseOrderItems) with its PO's company, project, supplier, date, status and remarks.
// Filters (optional): companyId, projectId, dateFrom / dateTo (PO date), search (item, PO no, supplier).
// Declared before /:id so the literal path wins.
router.get("/item-register", cache("purchase-orders", 300, { shared: true }), async (req, res) => {
  try {
    const pool = getPool();
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 500, 1), 1000);
    const offset = (page - 1) * limit;
    const ymd = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const companyId = parseInt(req.query.companyId, 10) || null;
    const projectId = parseInt(req.query.projectId, 10) || null;
    const dateFrom = ymd(req.query.dateFrom);
    const dateTo = ymd(req.query.dateTo);
    const search = String(req.query.search || "").trim() || null;

    const result = await pool.request()
      .input("offset", sql.Int, offset)
      .input("limit", sql.Int, limit)
      .input("companyId", sql.Int, companyId)
      .input("projectId", sql.Int, projectId)
      .input("dateFrom", sql.Date, dateFrom)
      .input("dateTo", sql.Date, dateTo)
      .input("search", sql.NVarChar(200), search)
      .query(`
        SELECT
          po.PurchaseOrderID,
          COALESCE(po.DocNo, po.PurchaseOrderNo) AS PONo,
          po.PODate,
          po.Status                              AS POStatus,
          po.POType,
          co.name                                AS CompanyName,
          pr.name                                AS ProjectName,
          fy.FName                               AS FinYearName,
          ah.LHeadName                           AS SupplierName,
          COALESCE(po.SourceMRDocNo, qt.SourceMRDocNo) AS MRDocNo,
          po.SourceQTDocNo                       AS QuotationDocNo,
          poi.SortOrder + 1                      AS LineNumber,
          poi.ItemCode,
          poi.ItemName,
          poi.Description                        AS ItemRemarks,
          poi.Quantity,
          poi.UomName,
          poi.Rate,
          poi.TaxPct,
          -- The stored line amount already includes the line's tax (the PO form saves qty × rate + tax),
          -- so the amount before tax is qty × rate and the tax is the difference.
          ROUND(poi.Quantity * poi.Rate, 2)                     AS AmountBeforeTax,
          ROUND(poi.LineAmount - poi.Quantity * poi.Rate, 2)    AS TaxAmount,
          poi.LineAmount                                        AS AmountWithTax,
          cc.Name                                AS CostCenterName,
          po.Remarks                             AS PORemarks,
          COALESCE(cu.name, po.CreatedBy)        AS CreatedBy,
          po.CreatedAt,
          COUNT(*) OVER()                        AS _total
        FROM dbo.PurchaseOrderItems poi
        JOIN dbo.PurchaseOrders po            ON po.PurchaseOrderID = poi.PurchaseOrderID
        LEFT JOIN dbo.enterprise co           ON co.id = po.CompanyId
        LEFT JOIN dbo.enterprise pr           ON pr.id = po.ProjectId
        LEFT JOIN dbo.FinYear fy              ON fy.FId = po.fy_id
        LEFT JOIN dbo.AccountHeadMaster ah    ON ah.LHeadId = po.SupplierID
        LEFT JOIN dbo.Quotations qt           ON qt.QuotationId = po.SourceQTId
        LEFT JOIN dbo.CostCenter cc           ON cc.CostCenterId = poi.CostCenterId
        LEFT JOIN dbo.users cu                ON cu.email = po.CreatedBy
        WHERE (@companyId IS NULL OR po.CompanyId = @companyId)
          AND (@projectId IS NULL OR po.ProjectId = @projectId)${projectPredicate(req.projectScope, "po.ProjectId")}
          AND (@dateFrom  IS NULL OR CAST(po.PODate AS DATE) >= @dateFrom)
          AND (@dateTo    IS NULL OR CAST(po.PODate AS DATE) <= @dateTo)
          AND (@search IS NULL
               OR poi.ItemName LIKE '%' + @search + '%' OR poi.ItemCode LIKE '%' + @search + '%'
               OR po.DocNo LIKE '%' + @search + '%' OR po.PurchaseOrderNo LIKE '%' + @search + '%'
               OR ah.LHeadName LIKE '%' + @search + '%')
        ORDER BY po.PODate DESC, po.PurchaseOrderID DESC, poi.SortOrder
        OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
      `);

    const total = result.recordset[0]?._total ?? 0;
    if (res.headersSent) return;
    res.json({
      data: result.recordset.map(({ _total, ...r }) => r),
      page, limit, total, totalPages: Math.ceil(total / limit),
    });
  } catch (err) {
    console.error("GET /purchase-orders/item-register error:", err);
    if (res.headersSent) return;
    res.status(500).json({ error: "Failed to fetch PO Item Register", message: err.message });
  }
});

router.get("/:id", getPurchaseOrderDetail);

// ── GET /:id/document-chain — PO -> Vehicle In/Out -> GRN tree ───────────────
router.get("/:id/document-chain", async (req, res) => {
  try {
    const id = requireValidId(req, res);
    if (!id) return;
    const pool = getPool();
    const chain = await getDocumentChainForPO(pool, id);
    res.json(chain);
  } catch (err) {
    console.error("GET PurchaseOrder document-chain error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ── POST /  (Create) ──────────────────────────────────────────────────────────
router.post("/", requirePageRight("purchase-orders", "create"), validateBody(purchaseOrderBodySchema), async (req, res) => {
  try {
    const userEmail = requireUserName(req, res);
    if (!userEmail) return;
    if (!assertProjectAllowed(req, res, req.body?.ProjectId)) return;

    const pool = getPool();
    // A PO for an MR whose quotation has an L1 supplier, going to someone else, needs a reason; the directors are told.
    const { SourceMRId: firstMr, SourceMRIds: moreMrs, SourceQTId: qtForCheck, SupplierID: supplierForCheck, SupplierChangeReason } = req.body;
    const deviations = await supplierDeviation.assertReasonIfDeviating(
      pool,
      { mrIds: [firstMr, ...(Array.isArray(moreMrs) ? moreMrs : [])], qtId: qtForCheck, supplierId: supplierForCheck },
      SupplierChangeReason,
    );

    const { PurchaseOrderID: newId, PurchaseOrderNo: finalDocNo } =
      await createPurchaseOrderInternal(pool, req.body, userEmail);

    if (deviations.length) {
      try {
        await supplierDeviation.saveReason(pool, newId, SupplierChangeReason);
      } catch (e) {
        console.error("PO supplier-change reason not saved:", e.message);
      }
      supplierDeviation.notifyDirectors(pool, newId, deviations, SupplierChangeReason)
        .catch((e) => console.error("PO supplier-change notification failed:", e.message));
    }

    await bumpCacheVersion("purchase-orders");
    await autoTagSupplierItemsFromPo(pool, newId, userEmail);

    const { SourceQTId } = req.body;

    // Recompute every source MR's fulfillment (Approved → Partially Fulfilled → Completed) from actual
    // ordered-vs-requested quantities, now that this PO's items (with their MR links) are committed.
    (async () => {
      try {
        await recomputePoMrs(pool, await getPoMrIds(pool, newId), userEmail);
      } catch (e) {
        console.error("MR status update failed:", e.message);
      }
    })();

    // Mark the source Quotation as Closed once a PO is raised against it.
    if (SourceQTId) {
      (async () => {
        try {
          const qtId = parseInt(SourceQTId, 10);
          await pool
            .request()
            .input("qtId", sql.Int, qtId)
            .input("user", sql.NVarChar(200), userEmail).query(`
              UPDATE dbo.Quotations
              SET Status = 'Closed', UpdatedBy = @user, UpdatedAt = SYSDATETIME()
              WHERE QuotationId = @qtId
            `);
        } catch (e) {
          console.error("Quotation status update failed:", e.message);
        }
      })();
    }

    // Auto-submit: transition Draft → Pending immediately after creation
    // so no separate "Submit" step is needed.
    try {
      await transition(
        "purchase-orders",
        newId,
        "Pending",
        req.user?.email || userEmail,
        req.user?.role,
      );
    } catch (submitErr) {
      console.warn("PO auto-submit failed (non-fatal):", submitErr.message);
    }

    res.status(201).json({
      message: "Purchase order created successfully",
      PurchaseOrderID: newId,
      PurchaseOrderNo: finalDocNo,
      Status: "Pending",
    });
  } catch (err) {
    console.error("POST PurchaseOrders error:", err);
    res.status(err.status || 500).json({ error: err.message, ...(err.code ? { code: err.code, deviations: err.deviations } : {}) });
  }
});

// ── PUT /:id  (Update) ────────────────────────────────────────────────────────
router.put(
  "/:id",
  requirePageRight("purchase-orders", "edit"),
  validateBody(purchaseOrderUpdateSchema),
  async (req, res) => {
    const id = requireValidId(req, res);
    if (!id) return;
    if (!assertProjectAllowed(req, res, req.body?.ProjectId)) return;
    const {
      PurchaseOrderNo,
      PODate,
      ExpectedDeliveryDate,
      SupplierID,
      CompanyId,
      ProjectId,
      ItemDescription,
      Quantity,
      Unit,
      Rate,
      TotalAmount,
      PaymentTerms,
      Status,
      Remarks,
      DocTypeId,
      DocNo,
      finYear,
      POItems,
      Discount,
      GST,
      CostCenterId,
      VendorInvoiceDate,
      VendorInvoiceNo,
      PaymentTermId,
      SupplierChangeReason,
    } = req.body;

    const poItemsArray = Array.isArray(POItems)
      ? POItems
      : (safeJson(parseJson(POItems)) ?? []);
    const poItemsJson = JSON.stringify(poItemsArray);
    const discountJson = parseJson(Discount);
    const gstJson = parseJson(GST);
    const { hsnCode, gstType, gstRate } = extractGstScalars(GST);
    const subtotal =
      computeSubtotal(poItemsArray) ??
      (parseFloat(Quantity) * parseFloat(Rate) || 0);

    let transaction;
    try {
      const userEmail = requireUserName(req, res);
      if (!userEmail) return;

      // Same NOT NULL columns as POST / — this UPDATE overwrites them
      // unconditionally (not a COALESCE-style partial update), so omitting
      // either here would null out the existing value and crash the same
      // way the create path did before the fix above.
      if (!PODate) {
        return res.status(400).json({ error: "PODate is required." });
      }
      if (!SupplierID) {
        return res.status(400).json({ error: "SupplierID is required." });
      }

      await assertNoMixedItemTypes(getPool(), poItemsArray);

      if (ExpectedDeliveryDate) {
        const minDate = await computeMinExpectedDate(getPool(), PODate, poItemsArray);
        if (minDate && new Date(ExpectedDeliveryDate) < minDate) {
          return res.status(400).json({
            error: `Expected Delivery can't be earlier than ${minDate.toISOString().slice(0, 10)} — the slowest item to supply needs that long.`,
          });
        }
      }

      const currentStatus = await getRecordStatus("purchase-orders", id);
      // Only a Draft, Pending or Rejected PO is edited. Once approved it changes only through Amend (an approved
      // amendment request, services/docAmendment.js), for every role.
      if (currentStatus && !["Draft", "Pending", "Rejected"].includes(currentStatus))
        return res.status(409).json({ error: `This Purchase Order is ${currentStatus}, so it can't be edited. Use Amend to change it.` });
      const wasApproved = currentStatus === "Approved";
      const wasRejected = currentStatus === "Rejected";
      const wasPending = currentStatus === "Pending";

      const pool = getPool();

      // Chain guard: nothing downstream (Vehicle In/Out, GRN, or a direct
      // Expense Booking) may exist yet — those already locked in quantities
      // derived from this PO, so it must stay frozen until they're deleted.
      const blockedBy = await downstreamOfPO(pool, id);
      if (blockedBy)
        return res.status(409).json({
          error: `Cannot edit: this Purchase Order has ${blockedBy}. Delete them first, then edit the PO.`,
        });

      // Changing the supplier to one other than the quotation's L1 needs a reason too (as on create).
      let deviations = [];
      const prior = (await pool.request().input("id", sql.Int, id)
        .query("SELECT SupplierID, SourceQTId FROM dbo.PurchaseOrders WHERE PurchaseOrderID = @id")).recordset[0];
      if (prior && String(prior.SupplierID) !== String(SupplierID)) {
        deviations = await supplierDeviation.assertReasonIfDeviating(
          pool,
          { mrIds: await getPoMrIds(pool, id), qtId: prior.SourceQTId, supplierId: SupplierID },
          SupplierChangeReason,
        );
      }
      const beforeSnapshot = wasApproved
        ? await snapshotRow(pool, "dbo.PurchaseOrders", "PurchaseOrderID", id)
        : null;
      // Editing an already-Approved PO must go back through approval —
      // ignore whatever status the client sent. Mirrors journalVoucher.js's
      // wasApproved handling and grns.js's identical fix (PO itself doesn't
      // post to GL directly, so no reversal needed here — only GRN does).
      const effectiveStatus = wasApproved || wasPending ? "Pending" : Status || "Draft";
      const uomMap = await buildUomMap(pool);
      const fyId = await resolveFyId(pool, finYear);
      const { hasCC, hasVID, hasVIN, hasPT } = await getPOCols(pool);

      transaction = pool.transaction();
      await transaction.begin();

      const updateReq = transaction
        .request()
        .input("PurchaseOrderID", sql.Int, id)
        .input("PurchaseOrderNo", sql.NVarChar(100), PurchaseOrderNo || null)
        .input("PODate", sql.Date, PODate)
        .input(
          "ExpectedDeliveryDate",
          sql.Date,
          ExpectedDeliveryDate || PODate,
        )
        .input("SupplierID", sql.Int, parseInt(SupplierID, 10))
        .input("CompanyId", sql.Int, CompanyId ? parseInt(CompanyId, 10) : null)
        .input("ProjectId", sql.Int, ProjectId ? parseInt(ProjectId, 10) : null)
        .input(
          "ItemDescription",
          sql.NVarChar(sql.MAX),
          ItemDescription || null,
        )
        .input("Quantity", sql.Decimal(18, 2), parseFloat(Quantity) || 0)
        .input("Unit", sql.NVarChar(50), Unit || "NOS")
        .input("Rate", sql.Decimal(18, 2), parseFloat(Rate) || 0)
        .input("SubtotalAmount", sql.Decimal(18, 2), subtotal)
        .input("TotalAmount", sql.Decimal(18, 2), parseFloat(TotalAmount) || 0)
        .input("HsnCode", sql.NVarChar(20), hsnCode)
        .input("GstType", sql.NVarChar(20), gstType)
        .input("GstRate", sql.Decimal(5, 2), gstRate)
        .input("PaymentTerms", sql.NVarChar(sql.MAX), PaymentTerms || null)
        .input("Status", sql.NVarChar(50), effectiveStatus)
        .input("Remarks", sql.NVarChar(sql.MAX), Remarks || null)
        .input("DocTypeId", sql.Int, DocTypeId ? parseInt(DocTypeId, 10) : null)
        .input("DocNo", sql.NVarChar(100), DocNo || null)
        .input("UpdatedBy", sql.NVarChar(100), userEmail)
        .input("UpdatedAt", sql.DateTime2, new Date())
        .input("POItems", sql.NVarChar(sql.MAX), poItemsJson)
        .input("Discount", sql.NVarChar(sql.MAX), discountJson)
        .input("GST", sql.NVarChar(sql.MAX), gstJson)
        .input("FyId", sql.Int, fyId);

      if (hasCC) updateReq.input("CostCenterId2", sql.Int, CostCenterId !== undefined && CostCenterId !== null && CostCenterId !== "" ? parseInt(CostCenterId, 10) : null);
      if (hasVID) updateReq.input("VendorInvoiceDate2", sql.Date, VendorInvoiceDate || null);
      if (hasVIN) updateReq.input("VendorInvoiceNo2", sql.NVarChar(100), VendorInvoiceNo || null);
      if (hasPT) updateReq.input("PaymentTermId2", sql.Int, PaymentTermId ? parseInt(PaymentTermId, 10) : null);

      const result = await updateReq.query(`
        UPDATE dbo.PurchaseOrders SET
          PurchaseOrderNo       = @PurchaseOrderNo,
          PODate                = @PODate,
          ExpectedDeliveryDate  = @ExpectedDeliveryDate,
          SupplierID            = @SupplierID,
          CompanyId             = @CompanyId,
          ProjectId             = @ProjectId,
          ItemDescription       = @ItemDescription,
          Quantity              = @Quantity,
          Unit                  = @Unit,
          Rate                  = @Rate,
          SubtotalAmount        = @SubtotalAmount,
          TotalAmount           = @TotalAmount,
          HsnCode               = @HsnCode,
          GstType               = @GstType,
          GstRate               = @GstRate,
          PaymentTerms          = @PaymentTerms,
          Status                = @Status,
          Remarks               = @Remarks,
          DocTypeId             = @DocTypeId,
          DocNo                 = @DocNo,
          UpdatedBy             = @UpdatedBy,
          UpdatedAt             = @UpdatedAt,
          POItems               = @POItems,
          Discount              = @Discount,
          GST                   = @GST,
          fy_id                 = COALESCE(@FyId, fy_id)
          ${hasCC ? ", CostCenterId = @CostCenterId2" : ""}
          ${hasVID ? ", VendorInvoiceDate = @VendorInvoiceDate2" : ""}
          ${hasVIN ? ", VendorInvoiceNo = @VendorInvoiceNo2" : ""}
          ${hasPT ? ", PaymentTermId = @PaymentTermId2" : ""}
        WHERE PurchaseOrderID = @PurchaseOrderID
      `);

      if (!checkRowsAffected(result, res, "Purchase order")) {
        await transaction.rollback();
        return;
      }

      // Sync normalised child table
      await syncLineItems(transaction, sql, id, poItemsArray, uomMap, await multiMrReady(pool));

      await transaction.commit();

      if (deviations.length) {
        try {
          await supplierDeviation.saveReason(pool, id, SupplierChangeReason);
        } catch (e) {
          console.error("PO supplier-change reason not saved:", e.message);
        }
        supplierDeviation.notifyDirectors(pool, id, deviations, SupplierChangeReason)
          .catch((e) => console.error("PO supplier-change notification failed:", e.message));
      }
      await bumpCacheVersion("purchase-orders");
      await autoTagSupplierItemsFromPo(pool, id, userEmail);
      // Quantities on MR-linked lines may have changed: bring every source MR's status up to date.
      recomputePoMrs(pool, await getPoMrIds(pool, id), userEmail).catch(() => {});

      if (wasApproved && beforeSnapshot) {
        try {
          const afterSnapshot = await snapshotRow(pool, "dbo.PurchaseOrders", "PurchaseOrderID", id);
          await recordAmendment({
            refDocType: "purchase-order",
            refDocId: id,
            refDocNo: afterSnapshot?.PurchaseOrderNo || beforeSnapshot.PurchaseOrderNo,
            projectName: null,
            companyName: null,
            changedBy: userEmail,
            before: beforeSnapshot,
            after: afterSnapshot,
          });
        } catch (logErr) {
          console.error("Amendment log error (purchase-order):", logErr.message);
        }
      }

      // Edited while Pending: it stays Pending, but earlier sign-offs were given to the old figures, so the
      // approval starts again from level 1 (same as Journal Voucher and Fund Transfer).
      if (wasPending) {
        try {
          await restartApprovalCycle("purchase-orders", id, userEmail, req.user?.role, null, null, req.user?.userId ?? req.user?.id ?? null);
        } catch (cycleErr) {
          console.error("[purchase-orders] could not restart approval cycle after pending edit:", cycleErr.message);
        }
      }

      // A corrected, previously-Rejected PO goes straight back into the
      // approval queue on save — no separate "Submit" click. transition()'s
      // Pending branch writes a fresh Level=0 marker, which restarts
      // approval at level 1 regardless of what was approved before the
      // rejection (see approvalService.js's currentCycleCutoffSql).
      let resubmitted = false;
      if (wasRejected) {
        try {
          await transition("purchase-orders", id, "Pending", userEmail, req.user?.role);
          resubmitted = true;
        } catch (resubmitErr) {
          console.error("[purchase-orders] auto-resubmit after edit failed:", resubmitErr.message);
          return res.status(207).json({
            message: "Purchase order updated, but could not be re-submitted for approval — submit it manually.",
            resubmitError: resubmitErr.message,
          });
        }
      }

      res.json({
        message: wasApproved
          ? "Purchase order updated — sent back for approval"
          : resubmitted
            ? "Purchase order updated and re-submitted for approval"
            : "Purchase order updated successfully",
        reopenedForApproval: wasApproved,
        resubmitted,
      });
    } catch (err) {
      try {
        if (transaction) await transaction.rollback();
      } catch (_) {
        /* ignore */
      }
      console.error("PUT PurchaseOrders error:", err);
      res.status(err.status || 500).json({ error: err.message, ...(err.code ? { code: err.code, deviations: err.deviations } : {}) });
    }
  },
);

// ── GET /:id/can-delete ───────────────────────────────────────────────────────
// Checks the full PO → GRN → ExpenseBooking → Payment → BRS chain before delete.
// Returns { deletable: true } or { deletable: false, reason, ... } with detail.
router.get("/:id/can-delete", async (req, res) => {
  const id = requireValidId(req, res);
  if (!id) return;
  try {
    const pool = getPool();

    // ── 1. Check for linked GRNs ──────────────────────────────────────────────
    const grnCheck = await pool
      .request()
      .input("POID", sql.Int, id)
      .query(
        "SELECT GRNID, GRNNo, Status FROM dbo.GoodsReceiptNotes WHERE POID = @POID",
      );

    if (grnCheck.recordset.length > 0) {
      const grns = grnCheck.recordset.map((g) => ({
        grnId: g.GRNID,
        grnNo: g.GRNNo,
        status: g.Status,
      }));

      // For each GRN, check if it has an expense booking
      const grnIds = grns.map((g) => g.grnId);
      const expReq = pool.request();
      const expPlaceholders = grnIds.map((id, i) => {
        expReq.input(`gid${i}`, sql.Int, id);
        return `@gid${i}`;
      });
      const expCheck = await expReq.query(`
        SELECT eb.Eid, eb.EDocNo, eb.EStatus, eb.ESourceId
        FROM dbo.ExpenseBooking eb
        WHERE eb.ESourceType = 'GRN'
          AND eb.ESourceId IN (${expPlaceholders.join(",")})
          AND ISNULL(eb.EStatus, '') NOT IN ('Deleted', 'Draft')
      `);

      if (expCheck.recordset.length > 0) {
        // Check if any of those expense bookings have cleared BRS payments
        const docNoList = expCheck.recordset.map((e) => e.EDocNo).filter(Boolean);

        let brsCleared = [];
        if (docNoList.length > 0) {
          // Parameterise every doc-number — never interpolate DB-sourced strings into SQL.
          const brsReq = pool.request();
          const brsPlaceholders = docNoList.map((d, i) => {
            brsReq.input(`dn${i}`, sql.NVarChar(100), d);
            return `@dn${i}`;
          });
          brsCleared = (await brsReq.query(`
            SELECT np.PPaymentID, np.PPaymentName, np.PAmount, brc.BRSID, eb.EDocNo
            FROM dbo.NewPayment np
            JOIN dbo.BankReconciliation brc
              ON brc.SourceType = 'PAYMENT' AND brc.SourceID = np.PPaymentID AND brc.IsMatched = 1
            JOIN dbo.ExpenseBooking eb ON eb.EDocNo = np.PExpenseRef
            WHERE np.PExpenseRef IN (${brsPlaceholders.join(",")})
          `)).recordset;
        }

        if (brsCleared.length > 0) {
          return res.json({
            deletable: false,
            reason: "grn_expense_brs_cleared",
            grns,
            expenseBookings: expCheck.recordset.map((e) => ({
              id: e.Eid,
              docNo: e.EDocNo,
              status: e.EStatus,
            })),
            clearedPayments: brsCleared.map((r) => ({
              paymentId: r.PPaymentID,
              paymentName: r.PPaymentName,
              amount: r.PAmount,
              brsId: r.BRSID,
              expenseDocNo: r.EDocNo,
            })),
          });
        }

        // Check for uncleared payments
        let linkedPayments = [];
        if (docNoList.length > 0) {
          const payReq = pool.request();
          const payPlaceholders = docNoList.map((d, i) => {
            payReq.input(`pd${i}`, sql.NVarChar(100), d);
            return `@pd${i}`;
          });
          linkedPayments = (await payReq.query(`
            SELECT np.PPaymentID, np.PPaymentName, np.PAmount, eb.EDocNo
            FROM dbo.NewPayment np
            JOIN dbo.ExpenseBooking eb ON eb.EDocNo = np.PExpenseRef
            WHERE np.PExpenseRef IN (${payPlaceholders.join(",")})
          `)).recordset;
        }

        if (linkedPayments.length > 0) {
          return res.json({
            deletable: false,
            reason: "grn_expense_has_payments",
            grns,
            expenseBookings: expCheck.recordset.map((e) => ({
              id: e.Eid,
              docNo: e.EDocNo,
              status: e.EStatus,
            })),
            linkedPayments: linkedPayments.map((r) => ({
              paymentId: r.PPaymentID,
              paymentName: r.PPaymentName,
              amount: r.PAmount,
              expenseDocNo: r.EDocNo,
            })),
          });
        }

        // GRNs have expense bookings but no payments — block, must delete expense first
        return res.json({
          deletable: false,
          reason: "grn_has_expense",
          grns,
          expenseBookings: expCheck.recordset.map((e) => ({
            id: e.Eid,
            docNo: e.EDocNo,
            status: e.EStatus,
          })),
        });
      }

      // GRNs exist but no expense bookings — must delete GRNs first
      return res.json({
        deletable: false,
        reason: "has_grns",
        grns,
      });
    }

    res.json({ deletable: true });
  } catch (err) {
    console.error("PO can-delete check error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /:id ───────────────────────────────────────────────────────────────
// PurchaseOrderItems child rows are cascade-deleted by FK constraint.
// Guard: block if linked GRNs exist (those must be deleted first).
router.delete("/:id", requirePageRight("purchase-orders", "delete"), async (req, res) => {
  try {
    const id = requireValidId(req, res);
    if (!id) return;
    const pool = getPool();

    // ── Guard: linked Vehicle In/Out records ──────────────────────────────────
    const vioCheck = await pool
      .request()
      .input("POID", sql.Int, id)
      .query(
        "SELECT COUNT(*) AS cnt FROM dbo.VehicleInOut WHERE POID = @POID",
      );
    if (Number(vioCheck.recordset[0]?.cnt) > 0) {
      return res.status(409).json({
        error: "has_vehicle_in_out",
        message:
          "This Purchase Order has linked Vehicle In/Out record(s). Delete them first, then delete the PO.",
      });
    }

    // ── Guard: linked GRNs ────────────────────────────────────────────────────
    const grnCheck = await pool
      .request()
      .input("POID", sql.Int, id)
      .query(
        "SELECT COUNT(*) AS cnt FROM dbo.GoodsReceiptNotes WHERE POID = @POID",
      );
    if (Number(grnCheck.recordset[0]?.cnt) > 0) {
      return res.status(409).json({
        error: "has_grns",
        message:
          "This Purchase Order has linked GRN(s). Delete the GRN(s) first, then delete the PO.",
      });
    }

    // ── Guard: expense bookings linked directly to PO (non-GRN path) ─────────
    const expCheck = await pool.request().input("POID", sql.Int, id).query(`
        SELECT COUNT(*) AS cnt
        FROM dbo.ExpenseBooking eb
        WHERE eb.ESourceType = 'PO' AND eb.ESourceId = @POID
          AND ISNULL(eb.EStatus, '') NOT IN ('Deleted', 'Draft')
      `);
    if (Number(expCheck.recordset[0]?.cnt) > 0) {
      return res.status(409).json({
        error: "has_expense",
        message:
          "This Purchase Order has linked Expense Booking(s). Delete the expense bookings first.",
      });
    }

    // Capture SourceMRId before deleting so we can reset the MR afterwards
    const poMeta = await pool
      .request()
      .input("PurchaseOrderID", sql.Int, id)
      .query(
        "SELECT SourceMRId FROM dbo.PurchaseOrders WHERE PurchaseOrderID = @PurchaseOrderID",
      );
    const sourceMRIds = poMeta.recordset[0] ? await getPoMrIds(pool, id) : [];

    const result = await pool
      .request()
      .input("PurchaseOrderID", sql.Int, id)
      .query(
        "DELETE FROM dbo.PurchaseOrders WHERE PurchaseOrderID = @PurchaseOrderID",
      );

    if (!checkRowsAffected(result, res, "Purchase order")) return;

    await bumpCacheVersion("purchase-orders");

    // If this PO was raised from a Material Request, recompute that MR's
    // fulfillment now that the deleted PO's items no longer count — drops
    // it back to Approved / Partially Fulfilled as the remaining ordered
    // quantity actually warrants, not just an all-or-nothing reset.
    await recomputePoMrs(pool, sourceMRIds, null);

    res.json({ message: "Purchase order deleted successfully" });
  } catch (err) {
    console.error("DELETE PurchaseOrders error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ── Approval routes ───────────────────────────────────────────────────────────

router.put("/:id/submit", requirePageRight("purchase-orders", "edit"), async (req, res) => {
  const id = requireValidId(req, res);
  if (!id) return;
  try {
    const userEmail = requireUserName(req, res);
    if (!userEmail) return;
    const result = await transition(
      "purchase-orders",
      id,
      "Pending",
      userEmail,
      req.user?.role,
    );
    await bumpCacheVersion("purchase-orders");
    res.json({ message: "Purchase order submitted for approval", ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// No requirePageRight gate — transition() is the real authority (role
// whitelist / approval-inbox edit right / named workflow approver); the
// page-right gate used to 403 a named approver before transition() ever
// ran, same bug fixed for journal-voucher.js.
router.put("/:id/approve", async (req, res) => {
  const id = requireValidId(req, res);
  if (!id) return;
  try {
    const userEmail = requireUserName(req, res);
    if (!userEmail) return;
    const result = await transition(
      "purchase-orders",
      id,
      "Approved",
      userEmail,
      req.user?.role,
      null,
      req.user?.userId ?? req.user?.id ?? null,
    );
    await bumpCacheVersion("purchase-orders");
    res.json({ message: "Purchase order approved", ...result });
  } catch (err) {
    res
      .status(err.message.includes("not authorized") ? 403 : 400)
      .json({ error: err.message });
  }
});

router.put("/:id/reject", async (req, res) => {
  const id = requireValidId(req, res);
  if (!id) return;
  const { note } = req.body;
  try {
    const userEmail = requireUserName(req, res);
    if (!userEmail) return;
    const result = await transition(
      "purchase-orders",
      id,
      "Rejected",
      userEmail,
      req.user?.role,
      note || null,
      req.user?.userId ?? req.user?.id ?? null,
    );
    await bumpCacheVersion("purchase-orders");

    // A rejected PO no longer holds its Material Request's quantity, so refresh
    // that MR's status (a Completed MR goes back to Approved / Partially
    // Fulfilled and can be ordered or transferred again).
    try {
      const pool = getPool();
      await recomputePoMrs(pool, await getPoMrIds(pool, id), null);
    } catch (e) {
      console.error("MR status update after PO reject failed:", e.message);
    }
    res.json({ message: "Purchase order rejected", ...result });
  } catch (err) {
    res
      .status(err.message.includes("not authorized") ? 403 : 400)
      .json({ error: err.message });
  }
});

// ── Item type check for direct invoice restriction ───────────────────────────
// Returns whether this PO contains any Goods-type items (blocks direct invoice).
router.get("/:id/item-types", async (req, res) => {
  const poId = parseInt(req.params.id, 10);
  if (!poId) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const poRes = await pool.request().input("POID", sql.Int, poId)
      .query(`SELECT POItems FROM dbo.PurchaseOrders WHERE PurchaseOrderID = @POID`);
    if (!poRes.recordset.length) return res.status(404).json({ error: "PO not found" });

    const rawItems = (() => {
      try { return JSON.parse(poRes.recordset[0].POItems || "[]"); } catch { return []; }
    })();

    // Collect item IDs from PO items JSON
    const itemIds = rawItems
      .map((it) => String(it.itemId ?? it.ItemId ?? it.M_Id ?? "").trim())
      .filter(Boolean);

    if (!itemIds.length) {
      // No item IDs — can't determine type, allow through
      return res.json({ hasGoods: false, hasServices: false, itemTypes: [] });
    }

    const mReq = pool.request();
    const ph = itemIds.map((id, i) => { mReq.input(`iid${i}`, sql.NVarChar(100), id); return `@iid${i}`; }).join(",");
    const mRes = await mReq.query(`
      SELECT CONVERT(NVARCHAR(100), M_Id) AS M_Id, M_Name, ISNULL(M_Type, '') AS M_Type
      FROM dbo.Item_Master_Group
      WHERE CONVERT(NVARCHAR(100), M_Id) IN (${ph})
    `);

    const itemTypes = mRes.recordset.map((r) => ({ id: r.M_Id, name: r.M_Name, type: r.M_Type }));
    const hasGoods    = itemTypes.some((it) => it.type.toLowerCase() === "goods");
    const hasServices = itemTypes.some((it) => it.type.toLowerCase() === "service" || it.type.toLowerCase() === "services");

    res.json({ hasGoods, hasServices, itemTypes });
  } catch (err) {
    console.error("PO item-types check error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Lazy Socket.IO handle (mirrors ticketRoutes.js's pattern) ───────────────
let _getIo = null;
function getIo() {
  if (!_getIo) _getIo = require("../socket").getIo;
  return _getIo();
}
function emitPOMessage(poId, comment) {
  try {
    getIo().to(`po:${poId}`).emit("po:message", { poId, comment });
  } catch (err) {
    console.warn(`[purchaseOrders] Socket emit failed for poId="${poId}": ${err?.message || err}`);
  }
}

// ── GET /:id/comments — PO<->supplier chat thread (staff side) ──────────────
const listPurchaseOrderComments = async (req, res) => {
  const poId = parseInt(req.params.id, 10);
  if (!poId) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const result = await pool.request().input("POID", sql.Int, poId).query(`
      SELECT Id, PurchaseOrderId, Comment AS comment, AuthorName AS author_name,
             AuthorId AS author_id, AuthorRole AS author_role, CreatedAt AS created_at
      FROM dbo.PurchaseOrderComments
      WHERE PurchaseOrderId = @POID
      ORDER BY CreatedAt ASC
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.get("/:id/comments", listPurchaseOrderComments);

// ── POST /:id/comment — reply in the PO<->supplier chat (staff side) ────────
const addPurchaseOrderComment = async (req, res) => {
  const poId = parseInt(req.params.id, 10);
  if (!poId) return res.status(400).json({ error: "Invalid id" });
  const comment = (req.body?.comment || "").trim();
  if (!comment) return res.status(400).json({ error: "Comment is required" });

  try {
    const pool = getPool();
    const exists = await pool.request().input("POID", sql.Int, poId)
      .query(`SELECT 1 FROM dbo.PurchaseOrders WHERE PurchaseOrderID = @POID`);
    if (!exists.recordset.length) return res.status(404).json({ error: "PO not found" });

    const authorName = req.user?.name ?? req.user?.username ?? "Staff";
    const authorId = req.user?.userId ?? req.user?.id ?? null;
    const authorRole = req.user?.role ?? "staff";

    const insert = await pool.request()
      .input("POID",       sql.Int,           poId)
      .input("Comment",    sql.NVarChar(sql.MAX), comment)
      .input("AuthorName", sql.NVarChar(200), authorName)
      .input("AuthorId",   sql.Int,           authorId)
      .input("AuthorRole", sql.NVarChar(50),  authorRole)
      .query(`
        INSERT INTO dbo.PurchaseOrderComments (PurchaseOrderId, Comment, AuthorName, AuthorId, AuthorRole)
        OUTPUT INSERTED.Id, INSERTED.PurchaseOrderId, INSERTED.Comment AS comment,
               INSERTED.AuthorName AS author_name, INSERTED.AuthorId AS author_id,
               INSERTED.AuthorRole AS author_role, INSERTED.CreatedAt AS created_at
        VALUES (@POID, @Comment, @AuthorName, @AuthorId, @AuthorRole)
      `);

    const saved = insert.recordset[0];
    res.json({ comment: saved });
    emitPOMessage(poId, saved);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.post("/:id/comment", addPurchaseOrderComment);

module.exports = router;
module.exports.createPurchaseOrderInternal = createPurchaseOrderInternal;
// The PO's own save helpers, reused by services/docAmendment.js so an applied amendment writes the PO exactly as an
// edit would (same subtotal, GST scalars, optional columns, financial year).
module.exports.poSaveHelpers = {
  parseJson,
  safeJson,
  extractGstScalars,
  computeSubtotal,
  resolveFyId,
  buildUomMap,
  getPOCols,
  recomputePoMrs,
};
// Reused by Vehicle In/Out and GRN so their PO pickers / chat work under THEIR
// page right — this router is gated by the separate Purchase Orders right, which
// a store user may not have. The gate lives on the router, so these bare handlers
// are not gated here; the mounting router must enforce its own permission.
module.exports.poHandlers = {
  list: listPurchaseOrders,
  detail: getPurchaseOrderDetail,
  listComments: listPurchaseOrderComments,
  addComment: addPurchaseOrderComment,
};

