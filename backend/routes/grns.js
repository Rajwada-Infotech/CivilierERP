const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const { transition, restartApprovalCycle, getRecordStatus } = require("../services/approvalService");
const { snapshotRow, recordAmendment } = require("../services/amendmentLog");
const { requirePageRight } = require("../middleware/requirePageRight");
const { checkPermissionForMethod } = require("../middleware/routePermission");
const { validateBody } = require("../middleware/validateRequest");
const { grnBodySchema } = require("../validation/financialRouteSchemas");
const multer = require("multer");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 }, // 100 MB per file
});
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const rateLimit = require("../middleware/rateLimiter");
router.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 1000,
    validate: false,
    message: { error: "Too many requests, please try again later." },
  }),
);
const { getPool, sql } = require("../db");
const { projectPredicate, projectAllowed } = require("../services/projectScope");
const {
  lockNextDocNumber,
  backPatchRecordId,
  resolveDocTypeId,
  resolveGRNPrefix,
  previewNextDocNumber,
} = require("../utils/docNumberLock");
const { downstreamOfGRN } = require("../utils/materialChainGuard");
const {
  assertVehicleInOutHasNoGRN,
  assertGRNQuantitiesWithinVehicleInOut,
  getDocumentChainForGRN,
} = require("../services/poVehicleGrnChain");

// Approve/Reject are exempt — transition() (approvalService.js) is the real
// authority there (role whitelist / approval-inbox edit right / named
// workflow approver), not this blanket per-module permission gate.
router.use((req, res, next) => {
  if (req.path.endsWith("/approve") || req.path.endsWith("/reject")) return next();
  return checkPermissionForMethod("Material", "GRN")(req, res, next);
});

// A GRN belongs to the project of its parent PO (GRNs have no project column).
const poProjectOf = async (poId) => {
  const r = await getPool().request().input("poid", sql.Int, poId)
    .query("SELECT ProjectId FROM dbo.PurchaseOrders WHERE PurchaseOrderID = @poid");
  return r.recordset.length ? r.recordset[0].ProjectId : null;
};

// Any GRN route with :id — refuse a GRN whose parent PO's project is outside
// the user's scope. /po/:id and /by-*/:id reuse the same param name for other
// record types (a PO id, a vehicle-in-out id, a transfer id), so skip those.
router.param("id", async (req, res, next, id) => {
  if (!req.projectScope) return next();
  if (req.path.startsWith("/po/") || req.path.startsWith("/by-")) return next();
  const grnId = parseInt(id, 10);
  if (!Number.isFinite(grnId)) return next();
  try {
    const r = await getPool().request().input("id", sql.Int, grnId).query(`
      SELECT p.ProjectId FROM dbo.GoodsReceiptNotes grn
      LEFT JOIN dbo.PurchaseOrders p ON p.PurchaseOrderID = grn.POID
      WHERE grn.GRNID = @id`);
    if (r.recordset.length && !projectAllowed(req.projectScope, r.recordset[0].ProjectId)) {
      return res.status(403).json({ error: "You don't have access to this project." });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Routes keyed by a PO id — same check against that PO's project.
router.param("poId", async (req, res, next, poId) => {
  if (!req.projectScope) return next();
  const id = parseInt(poId, 10);
  if (!Number.isFinite(id)) return next();
  try {
    if (!projectAllowed(req.projectScope, await poProjectOf(id))) {
      return res.status(403).json({ error: "You don't have access to this project." });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const requireUserEmail = (req, res) => {
  const email = req.user?.email;
  if (!email) {
    res.status(401).json({ error: "User context missing" });
    return null;
  }
  return email;
};

function parseGRNItems(grnItems) {
  if (Array.isArray(grnItems)) return grnItems;
  if (typeof grnItems === "string" && grnItems.trim())
    return JSON.parse(grnItems);
  return [];
}

/**
 * Sum (base + GST) for every line item.
 * base     = rate ├ù billingQty  (or stored totalAmount when positive)
 * gstPct   = per-item GST % carried from PO → GRN line (field: gstPct)
 * The result is stored in GoodsReceiptNotes.TotalAmount (incl. GST) so
 * it can be directly compared with PurchaseOrders.TotalAmount (also incl. GST).
 */
function computeGRNTotal(grnItems) {
  const items = parseGRNItems(grnItems);
  return items.reduce((sum, item) => {
    const base =
      Number(item.totalAmount) > 0
        ? Number(item.totalAmount)
        : Number(item.rate || 0) * Number(item.quantity || 0);
    const gstPct = Number(item.gstPct || 0);
    const gstAmt = base * (gstPct / 100);
    return sum + base + gstAmt;
  }, 0);
}

/**
 * After any GRN create/update/delete: re-sum receivedQty per PO item
 * across all non-rejected GRNs and write it back to PurchaseOrderItems.ReceivedQty.
 * This keeps the PO line-item table accurate for the PO modal "Received" column.
 */
async function syncPOItemReceivedQty(pool, sql, poId) {
  if (!poId) return;
  try {
    const grns = await pool
      .request()
      .input("POID", sql.Int, parseInt(poId, 10))
      .query(
        "SELECT GRNItems FROM dbo.GoodsReceiptNotes WHERE POID = @POID AND Status != 'Rejected'",
      );

    // Sum receivedQty per itemId across all GRNs
    const sumByItem = {};
    for (const row of grns.recordset) {
      const items = parseGRNItems(row.GRNItems);
      for (const it of items) {
        const id = String(it.itemId || it.ItemId || "");
        if (!id) continue;
        sumByItem[id] =
          (sumByItem[id] || 0) + Number(it.receivedQty || it.ReceivedQty || 0);
      }
    }

    // Fetch all PO items to know their ItemIds
    const poItems = await pool
      .request()
      .input("POID2", sql.Int, parseInt(poId, 10))
      .query(
        "SELECT Id, ItemId FROM dbo.PurchaseOrderItems WHERE PurchaseOrderID = @POID2",
      );

    for (const poItem of poItems.recordset) {
      const itemId = String(poItem.ItemId || "");
      const received = sumByItem[itemId] ?? 0;
      await pool
        .request()
        .input("Id", sql.Int, poItem.Id)
        .input("ReceivedQty", sql.Decimal(18, 4), received)
        .query(
          "UPDATE dbo.PurchaseOrderItems SET ReceivedQty = @ReceivedQty WHERE Id = @Id",
        );
    }
  } catch (err) {
    console.warn("syncPOItemReceivedQty failed (non-fatal):", err.message);
  }
}

// Normalise the GRNItems field on a raw DB row so the client always
// receives a parsed array, never a raw JSON string. This prevents the
// frontend from needing to double-parse and avoids issues with truncated
// strings returned by some MSSQL NVARCHAR(MAX) driver configurations.
function normaliseGRNRow(row) {
  if (!row) return row;
  try {
    row.GRNItems = parseGRNItems(row.GRNItems);
  } catch {
    row.GRNItems = [];
  }
  // Parse the parent PO's GST JSON so the frontend can auto-fill GST rates
  if (row.ParentGST && typeof row.ParentGST === "string") {
    try {
      row.ParentGST = JSON.parse(row.ParentGST);
    } catch {
      row.ParentGST = null;
    }
  }
  return row;
}

// Resolve the godown linked to a project (enterprise with business_type='P')
// Returns null if no project-specific godown exists (caller should fall back to Main)
async function resolveProjectGodownId(pool, projectId) {
  if (!projectId) return null;
  try {
    const res = await pool
      .request()
      .input("ProjectID", sql.Int, parseInt(projectId, 10))
      .query(
        "SELECT TOP 1 GodownID FROM dbo.Godowns WHERE ProjectID = @ProjectID AND IsDeleted = 0 ORDER BY GodownID",
      );
    return res.recordset[0]?.GodownID || null;
  } catch {
    return null;
  }
}

async function resolveMainGodownId(pool) {
  try {
    const res = await pool
      .request()
      .query(
        "SELECT TOP 1 GodownID FROM dbo.Godowns WHERE IsMain = 1 AND IsDeleted = 0 ORDER BY GodownID",
      );
    return res.recordset[0]?.GodownID || null;
  } catch {
    return null;
  }
}

async function insertStockLedgerEntries(
  transaction,
  grnId,
  grnItems,
  docNo,
  godownId,
) {
  const items = parseGRNItems(grnItems);

  for (const item of items) {
    if (item.itemId && Number(item.receivedQty) > 0) {
      await transaction
        .request()
        .input("ItemID", sql.NVarChar(50), item.itemId)
        .input("Qty", sql.Decimal(18, 2), Number(item.receivedQty))
        .input("UOM", sql.NVarChar(20), item.uom || null)
        .input("Type", sql.NVarChar(10), "IN")
        .input("RefType", sql.NVarChar(20), "GRN")
        .input("RefID", sql.Int, grnId)
        .input("DocNo", sql.NVarChar(100), docNo || null)
        .input("GodownID", sql.Int, godownId || null).query(`
          INSERT INTO StockLedger (ItemID, Qty, UOM, Type, RefType, RefID, DocNo, GodownID, CreatedDate)
          VALUES (@ItemID, @Qty, @UOM, @Type, @RefType, @RefID, @DocNo, @GodownID, GETDATE())
        `);
    }
  }
}

// GET /grn-gst-data?grnId=<id>
// Returns a fully computed GST breakdown for an Expense Booking against a GRN.
// Reads receivedQty + rate from GRNItems JSON, HSN/GST% from ItemMaster,
// vendor/company states from the linked PO + supplier + enterprise tables.
// Must be declared before /:id to avoid being swallowed by the param route.
// ── PO list + detail for the GRN form, under the GRN right ───────────────────
// The GRN form's PO picker read /api/purchase-orders, which is gated by the
// separate Purchase Orders right — so a store user with GRN rights but none on
// Purchase Orders saw an empty PO list. Same handlers, gated by this router.
// Must stay above "/:id".
router.get("/po-list", (req, res) => require("./purchaseOrders").poHandlers.list(req, res));
router.get("/po/:id", (req, res) => require("./purchaseOrders").poHandlers.detail(req, res));

router.get("/grn-gst-data", async (req, res) => {
  const grnId = parseInt(req.query.grnId, 10);
  if (isNaN(grnId)) return res.status(400).json({ error: "grnId is required" });

  try {
    const pool = getPool();

    // ── 1. Fetch GRN header + linked PO/supplier/company context ────────────
    const headerResult = await pool.request().input("GRNID", sql.Int, grnId)
      .query(`
        SELECT
          grn.GRNID,
          grn.GRNNo,
          grn.GRNItems,
          grn.POID,
          grn.SupplierID,
          p.PurchaseOrderNo  AS PONo,
          s.LHeadName        AS SupplierName,
          s.LGSTState        AS VendorState,
          s.LGSTType         AS SupplierGstType,
          s.LGST             AS SupplierGst,
          company.state      AS CompanyState,
          p.CompanyId
        FROM GoodsReceiptNotes grn
        LEFT JOIN PurchaseOrders        p       ON p.PurchaseOrderID = grn.POID
        LEFT JOIN dbo.AccountHeadMaster s       ON s.LHeadId        = grn.SupplierID
        LEFT JOIN dbo.enterprise        company ON company.id        = p.CompanyId
        WHERE grn.GRNID = @GRNID
      `);

    if (headerResult.recordset.length === 0)
      return res.status(404).json({ error: "GRN not found" });

    const hdr = headerResult.recordset[0];
    // A non-GST (Unregistered) supplier can't charge GST at all — the
    // item's own HSN/item-master rate never applies.
    const supplierIsGstRegistered =
      hdr.SupplierGstType === "Unregistered"
        ? false
        : hdr.SupplierGstType
          ? true
          : !!(hdr.SupplierGst && String(hdr.SupplierGst).trim());
    const grnItems = parseGRNItems(hdr.GRNItems);

    if (grnItems.length === 0)
      return res.json({
        grnId,
        grnNo: hdr.GRNNo,
        poId: hdr.POID || null,
        poNo: hdr.PONo || null,
        supplierId: hdr.SupplierID || null,
        supplierName: hdr.SupplierName || null,
        companyId: hdr.CompanyId || null,
        vendorState: hdr.VendorState || "",
        companyState: hdr.CompanyState || "",
        taxMode: "cgst_sgst",
        gstPercent: 0,
        cgstRate: 0,
        sgstRate: 0,
        igstRate: 0,
        totals: {
          taxableAmount: 0,
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: 0,
          gstAmount: 0,
          netAmount: 0,
          receivedQty: 0,
        },
        lines: [],
      });

    // ── 2. Determine tax mode (intra vs inter state) ─────────────────────────
    const vendorState = (hdr.VendorState || "").trim().toLowerCase();
    const companyState = (hdr.CompanyState || "").trim().toLowerCase();
    const taxMode =
      vendorState && companyState && vendorState === companyState
        ? "cgst_sgst"
        : "igst";

    // ── 3. Fetch HSN/GST% for every itemId present in GRN items ─────────────
    //    Items store GST% directly when saved, but we re-fetch from the item
    //    master (joined to the HSN master, the authoritative rate source —
    //    same join buildGrnGstData.js uses) for accuracy. dbo.ItemMaster
    //    doesn't exist — the real table is dbo.Item_Master_Group, keyed by
    //    M_Id and carrying only the HSN code (M_HSN); the GST% itself lives
    //    on dbo.HSN, matched by HCode.
    const itemIds = [...new Set(grnItems.map((i) => i.itemId).filter(Boolean))];

    let hsnMap = {}; // itemId → { hsnCode, gstPercent }
    if (itemIds.length > 0) {
      // Build parameterised list  @p0, @p1, …
      const req2 = pool.request();
      const placeholders = itemIds.map((id, idx) => {
        req2.input(`p${idx}`, sql.NVarChar(100), String(id));
        return `@p${idx}`;
      });
      const hsnResult = await req2.query(`
        SELECT
          CONVERT(NVARCHAR(100), img.M_Id) AS ItemId,
          img.M_HSN                        AS HSNCode,
          ISNULL(h.HIGST, ISNULL(h.HCGST, 0) + ISNULL(h.HSGST, 0)) AS GSTPercent
        FROM   dbo.Item_Master_Group img
        LEFT JOIN dbo.HSN h ON h.HCode = img.M_HSN AND h.HStatus = 1
        WHERE  CONVERT(NVARCHAR(100), img.M_Id) IN (${placeholders.join(",")})
      `);
      for (const row of hsnResult.recordset) {
        hsnMap[String(row.ItemId)] = {
          hsnCode: row.HSNCode || null,
          gstPercent: Number(row.GSTPercent) || 0,
        };
      }
    }

    // ── 4. Compute per-line GST ──────────────────────────────────────────────
    let dominantGstPct = 0;
    const lines = grnItems.map((item, idx) => {
      const receivedQty = Number(item.receivedQty || item.quantity || 0);
      const orderedQty = Number(item.orderedQty || item.quantity || 0);
      const unitRate = Number(item.unitRate || item.rate || 0);
      const itemId = item.itemId ? String(item.itemId) : null;

      // GST%: prefer ItemMaster lookup; fall back to what was saved on the
      // item — unless the supplier is non-GST, in which case neither applies.
      const hsnInfo = itemId ? hsnMap[itemId] || {} : {};
      const gstPercent = supplierIsGstRegistered
        ? Number(hsnInfo.gstPercent ?? item.gstPercent ?? 0)
        : 0;
      const hsnCode = hsnInfo.hsnCode ?? item.hsnCode ?? null;

      if (gstPercent > dominantGstPct) dominantGstPct = gstPercent;

      const taxableAmount = receivedQty * unitRate;
      const gstAmount = taxableAmount * (gstPercent / 100);

      let cgstRate = 0,
        sgstRate = 0,
        igstRate = 0;
      let cgstAmount = 0,
        sgstAmount = 0,
        igstAmount = 0;

      if (taxMode === "cgst_sgst") {
        cgstRate = gstPercent / 2;
        sgstRate = gstPercent / 2;
        cgstAmount = gstAmount / 2;
        sgstAmount = gstAmount / 2;
      } else {
        igstRate = gstPercent;
        igstAmount = gstAmount;
      }

      const netAmount = taxableAmount + gstAmount;

      return {
        lineNo: idx + 1,
        itemId,
        itemName: item.itemName || item.name || `Item ${idx + 1}`,
        orderedQty,
        receivedQty,
        uom: item.uom || "",
        unitRate,
        hsnCode,
        gstPercent,
        taxableAmount: Math.round(taxableAmount * 100) / 100,
        cgstRate,
        sgstRate,
        igstRate,
        cgstAmount: Math.round(cgstAmount * 100) / 100,
        sgstAmount: Math.round(sgstAmount * 100) / 100,
        igstAmount: Math.round(igstAmount * 100) / 100,
        gstAmount: Math.round(gstAmount * 100) / 100,
        netAmount: Math.round(netAmount * 100) / 100,
      };
    });

    // ── 5. Aggregate totals ──────────────────────────────────────────────────
    const totals = lines.reduce(
      (acc, l) => ({
        taxableAmount: acc.taxableAmount + l.taxableAmount,
        cgstAmount: acc.cgstAmount + l.cgstAmount,
        sgstAmount: acc.sgstAmount + l.sgstAmount,
        igstAmount: acc.igstAmount + l.igstAmount,
        gstAmount: acc.gstAmount + l.gstAmount,
        netAmount: acc.netAmount + l.netAmount,
        receivedQty: acc.receivedQty + l.receivedQty,
      }),
      {
        taxableAmount: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        gstAmount: 0,
        netAmount: 0,
        receivedQty: 0,
      },
    );
    // Round totals
    for (const k of Object.keys(totals))
      totals[k] = Math.round(totals[k] * 100) / 100;

    const halfGst = dominantGstPct / 2;

    return res.json({
      grnId,
      grnNo: hdr.GRNNo,
      poId: hdr.POID || null,
      poNo: hdr.PONo || null,
      supplierId: hdr.SupplierID || null,
      supplierName: hdr.SupplierName || null,
      companyId: hdr.CompanyId || null,
      vendorState: hdr.VendorState || "",
      companyState: hdr.CompanyState || "",
      taxMode,
      gstPercent: dominantGstPct,
      cgstRate: taxMode === "cgst_sgst" ? halfGst : 0,
      sgstRate: taxMode === "cgst_sgst" ? halfGst : 0,
      igstRate: taxMode === "igst" ? dominantGstPct : 0,
      totals,
      lines,
    });
  } catch (err) {
    console.error("GET /grn-gst-data ERROR:", err);
    res
      .status(500)
      .json({ error: "Failed to compute GRN GST data", message: err.message });
  }
});

// GET all GRNs
// GET suppliers list for GRN filtering.
// Must be declared before /filtered and /:id.
router.get("/suppliers", async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT LHeadId AS id, LHeadName AS label
      FROM dbo.AccountHeadMaster
      WHERE IsActive = 1
      ORDER BY LHeadName
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /filtered ─────────────────────────────────────────────────────────────
// Filter GRNs by supplierId, projectId, companyId.
// We join via PurchaseOrders for company/project filters because GRN itself
// does not carry those columns directly.
// Also includes GRNs where POID is NULL by only applying PO-based filters
// when the corresponding parameter is provided.
// GET /next-number - preview the next GRN DocNo without locking it.
router.get("/next-number", async (req, res) => {
  try {
    const pool = getPool();
    const parentDocNo = req.query.parentDocNo || null;
    const prefix = resolveGRNPrefix(parentDocNo);
    const docTypeId = await resolveDocTypeId(pool, sql, prefix);
    const preview = await previewNextDocNumber(pool, sql, docTypeId);
    res.json(preview);
  } catch (err) {
    console.error("GRN next-number error:", err.message);
    res.status(500).json({ error: "Failed to preview next GRN number" });
  }
});

router.get("/filtered", async (req, res) => {
  const supplierId = parseInt(req.query.supplierId, 10) || null;
  const projectId = parseInt(req.query.projectId, 10) || null;
  const companyId = parseInt(req.query.companyId, 10) || null;
  try {
    const pool = getPool();
    const request = pool.request();
    let whereClause = "WHERE 1=1";
    if (supplierId) {
      request.input("SupplierID", sql.Int, supplierId);
      whereClause += " AND grn.SupplierID = @SupplierID";
    }
    if (projectId) {
      request.input("ProjectId", sql.Int, projectId);
      whereClause += " AND (p.ProjectId = @ProjectId OR grn.POID IS NULL)";
    }
    if (req.projectScope) whereClause += projectPredicate(req.projectScope, "p.ProjectId");
    if (companyId) {
      request.input("CompanyId", sql.Int, companyId);
      whereClause += " AND (p.CompanyId = @CompanyId OR grn.POID IS NULL)";
    }
    const result = await request.query(`
      SELECT grn.GRNID, grn.GRNNo, grn.GRNDate, grn.SupplierID, grn.POID,
             grn.Status, grn.Remarks, grn.DocNo,
             grn.SourceTransferID,
             grn.SourceTransferDocNo,
             s.LHeadName AS SupplierName,
             p.PurchaseOrderNo AS PONumber,
             p.POType,
             p.SourceWODocNo,
             p.SourceMRDocNo,
             p.SourceWDDocNo,
             p.ProjectId, p.CompanyId,
             p.GST AS ParentGST,
             p.TotalAmount    AS POTotalAmount,
             p.SubtotalAmount AS POSubtotalAmount
      FROM GoodsReceiptNotes grn
      LEFT JOIN dbo.AccountHeadMaster s ON grn.SupplierID = s.LHeadId
      LEFT JOIN PurchaseOrders p ON grn.POID = p.PurchaseOrderID
      ${whereClause}
      ORDER BY grn.GRNID DESC
    `);
    res.json(result.recordset.map(normaliseGRNRow));
  } catch (err) {
    console.error("GET filtered GRNs ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// GET all GRNs
// NOTE: GRNItems is intentionally NOT normalised here — the list endpoint
// returns raw strings (or null) which is fine for picker row counts.
// The frontend always re-fetches GET /:id for authoritative item data.
router.get("/", cache("grns", 300), async (req, res) => {
  try {
    const pool = getPool();

    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 10, 1), 500);
    const offset = (page - 1) * limit;
    const finYearFilter = req.query.finYear || null; // e.g. "2025-2026"
    const companyId = parseInt(req.query.companyId, 10) || null;
    // The page searched and filtered only the rows it had loaded, so a GRN on any other page was never found.
    // LIKE's own wildcards in the text are matched literally.
    const searchText = String(req.query.search || "").trim().slice(0, 100);
    const search = searchText ? `%${searchText.replace(/[\[%_]/g, "[$&]")}%` : null;
    const status = req.query.status && req.query.status !== "All" ? String(req.query.status).slice(0, 30) : null;

    const result = await pool
      .request()
      .input("offset", sql.Int, offset)
      .input("limit", sql.Int, limit)
      .input("finYear", sql.NVarChar(20), finYearFilter)
      .input("companyId", sql.Int, companyId)
      .input("search", sql.NVarChar(220), search)
      .input("status", sql.NVarChar(30), status)
      .input("projectId", sql.Int, parseInt(req.query.projectId, 10) || null).query(`
      SELECT
        grn.GRNID,
        grn.GRNNo,
        grn.GRNDate,
        grn.SupplierID,
        grn.POID,
        p.GST AS ParentGST,
        grn.Status,
        grn.Remarks,
        grn.CreatedDate,
        grn.DocTypeId,
        grn.DocNo,
        grn.GRNItems,
        grn.TotalAmount,
        grn.DocYear,
        -- Derive a FinYear string so the expense-booking picker can filter correctly.
        -- Dash-format GRNs store the calendar year of GRN date in DocYear (e.g. 2026).
        -- Indian FY runs Apr–Mar: if GRN month >= 4 the FY starts that year, else previous year.
        CASE
          WHEN grn.DocYear IS NOT NULL THEN
            CASE
              WHEN MONTH(grn.GRNDate) >= 4
                THEN CAST(grn.DocYear AS NVARCHAR(4)) + '-' + CAST(grn.DocYear + 1 AS NVARCHAR(4))
              ELSE CAST(grn.DocYear - 1 AS NVARCHAR(4)) + '-' + CAST(grn.DocYear AS NVARCHAR(4))
            END
          ELSE NULL
        END AS FinYear,
        s.LHeadName AS SupplierName,
        p.PurchaseOrderNo AS PONumber,
        p.POType,
        p.SourceWODocNo,
        p.SourceMRDocNo,
        p.SourceWDDocNo,
        p.ProjectId,
        p.CompanyId,
        co.name AS CompanyName,
        pr.name AS ProjectName,
        fyGrn.FName AS FinYearName,
        p.TotalAmount    AS POTotalAmount,
        p.SubtotalAmount AS POSubtotalAmount,
        td.Prefix AS DocTypePrefix,
        td.Description AS DocTypeDescription,
        grn.SourceTransferID,
        grn.SourceTransferDocNo,
        grn.VehicleInOutID,
        grn.DirectEntryReason,
        -- Derived, not stored — see migration 357's own comment on why a
        -- separate EntryMode column would just be one more thing to drift
        -- out of sync with the FK it describes.
        CASE WHEN grn.VehicleInOutID IS NULL THEN 'DIRECT' ELSE 'GATE' END AS EntryMode,
        COUNT(*) OVER() AS _total
      FROM GoodsReceiptNotes grn
      LEFT JOIN dbo.AccountHeadMaster s ON grn.SupplierID = s.LHeadId
      LEFT JOIN PurchaseOrders p ON grn.POID = p.PurchaseOrderID
      LEFT JOIN dbo.enterprise co ON co.id = p.CompanyId
      LEFT JOIN dbo.enterprise pr ON pr.id = p.ProjectId
      LEFT JOIN dbo.FinYear fyGrn ON fyGrn.FId = (
        SELECT TOP 1 fy.FId FROM dbo.FinYear fy
        WHERE grn.GRNDate >= fy.FStartDate AND grn.GRNDate <= fy.FEndDate
        ORDER BY fy.FId
      )
      LEFT JOIN dbo.TypeOfDoc td ON td.TypeOfDocId = grn.DocTypeId
      WHERE (@finYear IS NULL OR (
        grn.DocYear IS NOT NULL AND (
          CASE
            WHEN MONTH(grn.GRNDate) >= 4
              THEN CAST(grn.DocYear AS NVARCHAR(4)) + '-' + CAST(grn.DocYear + 1 AS NVARCHAR(4))
            ELSE CAST(grn.DocYear - 1 AS NVARCHAR(4)) + '-' + CAST(grn.DocYear AS NVARCHAR(4))
          END
        ) = @finYear
      ))
        AND (@companyId IS NULL OR p.CompanyId = @companyId)${projectPredicate(req.projectScope, "p.ProjectId")}
        AND (@status IS NULL OR grn.Status = @status)
        AND (@projectId IS NULL OR p.ProjectId = @projectId)
        AND (@search IS NULL OR grn.DocNo LIKE @search OR grn.GRNNo LIKE @search OR p.PurchaseOrderNo LIKE @search
          OR p.DocNo LIKE @search OR s.LHeadName LIKE @search OR grn.SourceTransferDocNo LIKE @search OR p.SourceMRDocNo LIKE @search)
      ORDER BY grn.GRNID DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

    const total = result.recordset[0]?._total ?? 0;

    res.json({
      data: result.recordset.map((r) => {
        const { _total, ...rest } = r;
        return normaliseGRNRow(rest);
      }),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    });
  } catch (err) {
    console.error("GET GRN ERROR:", err);
    res.status(500).json({
      error: "Failed to fetch GRNs",
      message: err.message,
    });
  }
});

// -- GET /by-po/:poId --
// Returns all GRNs created against a given PO, ordered newest-first.
// Used by the Expense Booking preview modal to fetch the GST breakdown for
// PO-linked bookings (eSourceType = 'PO' | 'WO_PO') \u2014 the GRN holds the
// actual received quantities and item-level GST rates, which are the
// authoritative source for the incl-GST amount shown in the breakdown.
// Must be declared before /:id to avoid route collision.
router.get("/by-po/:poId", async (req, res) => {
  const poId = parseInt(req.params.poId, 10);
  if (isNaN(poId) || poId <= 0)
    return res.status(400).json({ error: "Invalid PO ID" });

  try {
    const pool = getPool();
    const result = await pool.request().input("POID", sql.Int, poId).query(`
      SELECT
        grn.GRNID,
        grn.GRNNo,
        grn.DocNo,
        grn.GRNDate,
        grn.Status,
        grn.TotalAmount,
        s.LHeadName AS SupplierName
      FROM dbo.GoodsReceiptNotes grn
      LEFT JOIN dbo.AccountHeadMaster s ON s.LHeadId = grn.SupplierID
      WHERE grn.POID = @POID
        AND (grn.Status IS NULL OR grn.Status != 'Rejected')
      ORDER BY grn.GRNID DESC
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error("GET /by-po/:poId ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /register ─────────────────────────────────────────────────────────────
// Audit-ready GRN Register report. One row per GRN header (never per line item —
// line-level amounts are aggregated in-query so joins to supplier/company/user/
// audit tables can't fan a GRN out into duplicate register rows).
//
// This is a READ-ONLY reporting endpoint. It does NOT touch GRN creation,
// posting, accounting, inventory, tax or stock logic, introduces no new
// columns, and never recomputes a posted GRN's stored total:
//   • Grand Total      = GoodsReceiptNotes.TotalAmount  (the posted value)
//   • Taxable Amount   = Σ line base, using the SAME keys/formula computeGRNTotal
//                        used when that stored total was written (totalAmount>0
//                        ? totalAmount : rate*quantity)
//   • Total Tax        = Grand Total − Taxable Amount   (so the identity
//                        GrandTotal = Taxable + Tax ± RoundOff always holds)
//   • CGST/SGST vs IGST split follows the same intra-/inter-state rule as
//     /grn-gst-data (supplier LGSTState vs company enterprise.state). Cess /
//     Other Tax / Round Off have no stored component in this ERP → returned 0.
//
// "Created By" comes from dbo.DocNumberSequence.IssuedBy — the email captured
// when the GRN's DocNo was locked at creation time (utils/docNumberLock.js) —
// resolved to a display name via dbo.Users. It is NEVER the report-running user.
// "Posted By" comes from the ActionStatus='Approved' row of dbo.ApprovalAuditLog
// (TableName 'GRN'); "Modified By" from the latest dbo.Amendments row for the GRN.
//
// Filters (all optional, all applied server-side): companyId, projectId,
// supplierId, status, grnNo, docNo, createdBy (email/name substring),
// dateFrom / dateTo (against GRN date). Company scoping mirrors the existing
// GET / list: a chosen company matches via the linked PO's CompanyId.
// Must be declared before /:id so the literal path wins over the param route.
router.get("/register", cache("grns", 300), async (req, res) => {
  try {
    const pool = getPool();

    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 500, 1), 1000);
    const offset = (page - 1) * limit;

    const companyId = parseInt(req.query.companyId, 10) || null;
    const projectId = parseInt(req.query.projectId, 10) || null;
    const supplierId = parseInt(req.query.supplierId, 10) || null;
    const status = (req.query.status || "").trim() || null;
    const grnNo = (req.query.grnNo || "").trim() || null;
    const docNo = (req.query.docNo || "").trim() || null;
    const createdBy = (req.query.createdBy || "").trim() || null;
    const dateFrom = (req.query.dateFrom || "").trim() || null;
    const dateTo = (req.query.dateTo || "").trim() || null;

    const result = await pool
      .request()
      .input("offset", sql.Int, offset)
      .input("limit", sql.Int, limit)
      .input("companyId", sql.Int, companyId)
      .input("projectId", sql.Int, projectId)
      .input("supplierId", sql.Int, supplierId)
      .input("status", sql.NVarChar(50), status)
      .input("grnNo", sql.NVarChar(100), grnNo)
      .input("docNo", sql.NVarChar(100), docNo)
      .input("createdBy", sql.NVarChar(200), createdBy)
      .input("dateFrom", sql.Date, dateFrom)
      .input("dateTo", sql.Date, dateTo).query(`
      WITH grn_base AS (
        SELECT
          grn.GRNID,
          grn.GRNNo,
          grn.DocNo,
          grn.GRNDate,
          grn.DocDate,
          grn.Status,
          grn.Remarks,
          grn.ParentDocNo,
          grn.CreatedDate,
          grn.TotalAmount        AS GrandTotalStored,
          grn.SupplierID,
          grn.POID,
          grn.GodownID,
          p.PurchaseOrderNo      AS PONumber,
          p.CompanyId,
          p.ProjectId,
          co.name                AS CompanyName,
          co.short_name          AS CompanyCode,
          co.state               AS CompanyState,
          pr.name                AS ProjectName,
          g.GodownName           AS BranchLocation,
          s.LHeadName            AS SupplierName,
          s.LHeadCode            AS SupplierCode,
          s.LGST                 AS SupplierGSTIN,
          s.LGSTState            AS SupplierState,
          s.LHeadAddress         AS SupplierAddress,
          tax.TaxableAmount,
          tax.GstFromLines,
          ds.IssuedBy            AS CreatedByEmail,
          ds.IssuedAt            AS DocIssuedAt,
          cu.name                AS CreatedByName,
          amd.CreatedBy          AS ModifiedByEmail,
          amd.CreatedAt          AS ModifiedAt,
          mu.name                AS ModifiedByName,
          appr.ApproverEmail     AS PostedByEmail,
          appr.ActionAt          AS PostedAt,
          pu.name                AS PostedByName
        FROM dbo.GoodsReceiptNotes grn
        LEFT JOIN dbo.PurchaseOrders     p  ON p.PurchaseOrderID = grn.POID
        LEFT JOIN dbo.enterprise         co ON co.id = p.CompanyId
        LEFT JOIN dbo.enterprise         pr ON pr.id = p.ProjectId
        LEFT JOIN dbo.Godowns            g  ON g.GodownID = grn.GodownID
        LEFT JOIN dbo.AccountHeadMaster  s  ON s.LHeadId = grn.SupplierID
        LEFT JOIN dbo.DocNumberSequence  ds ON ds.TableName = 'GoodsReceiptNotes'
                                            AND ds.DocNo = COALESCE(grn.DocNo, grn.GRNNo)
        LEFT JOIN dbo.Users cu ON cu.email = ds.IssuedBy
        OUTER APPLY (
          SELECT
            SUM(base) AS TaxableAmount,
            SUM(base * gstPct / 100.0) AS GstFromLines
          FROM (
            SELECT
              CASE
                WHEN TRY_CONVERT(DECIMAL(18,4), JSON_VALUE(j.value, '$.totalAmount')) > 0
                  THEN TRY_CONVERT(DECIMAL(18,4), JSON_VALUE(j.value, '$.totalAmount'))
                ELSE COALESCE(TRY_CONVERT(DECIMAL(18,4), JSON_VALUE(j.value, '$.rate')), 0)
                   * COALESCE(TRY_CONVERT(DECIMAL(18,4), JSON_VALUE(j.value, '$.quantity')), 0)
              END AS base,
              COALESCE(TRY_CONVERT(DECIMAL(9,4), JSON_VALUE(j.value, '$.gstPct')), 0) AS gstPct
            FROM OPENJSON(CASE WHEN ISJSON(grn.GRNItems) = 1 THEN grn.GRNItems ELSE '[]' END) j
          ) lines
        ) tax
        OUTER APPLY (
          SELECT TOP 1 a.CreatedBy, a.CreatedAt
          FROM dbo.Amendments a
          WHERE a.RefDocType = 'grn' AND a.RefDocId = grn.GRNID
            AND ISNULL(a.IsDeleted, 0) = 0
          ORDER BY a.CreatedAt DESC
        ) amd
        LEFT JOIN dbo.Users mu ON mu.email = amd.CreatedBy
        OUTER APPLY (
          SELECT TOP 1 aal.ApproverEmail, aal.ActionAt
          FROM dbo.ApprovalAuditLog aal
          WHERE aal.TableName = 'GRN' AND aal.RecordId = grn.GRNID
            AND aal.ActionStatus = 'Approved'
          ORDER BY aal.ActionAt DESC
        ) appr
        LEFT JOIN dbo.Users pu ON pu.email = appr.ApproverEmail
        WHERE (@companyId  IS NULL OR p.CompanyId = @companyId)
          AND (@projectId  IS NULL OR p.ProjectId = @projectId)${projectPredicate(req.projectScope, "p.ProjectId")}
          AND (@supplierId IS NULL OR grn.SupplierID = @supplierId)
          AND (@status     IS NULL OR grn.Status = @status)
          AND (@grnNo      IS NULL OR grn.GRNNo LIKE '%' + @grnNo + '%')
          AND (@docNo      IS NULL OR grn.DocNo LIKE '%' + @docNo + '%')
          AND (@dateFrom   IS NULL OR grn.GRNDate >= @dateFrom)
          AND (@dateTo     IS NULL OR grn.GRNDate <= @dateTo)
          AND (
            @createdBy IS NULL
            OR ds.IssuedBy LIKE '%' + @createdBy + '%'
            OR cu.name     LIKE '%' + @createdBy + '%'
          )
      ),
      grn_calc AS (
        SELECT *,
          ROUND(COALESCE(TaxableAmount, 0), 2) AS TaxableAmt,
          ROUND(
            COALESCE(GrandTotalStored, COALESCE(TaxableAmount, 0) + COALESCE(GstFromLines, 0)),
          2) AS GrandTotalAmt
        FROM grn_base
      ),
      grn_final AS (
        SELECT *,
          CASE WHEN GrandTotalAmt - TaxableAmt > 0
               THEN ROUND(GrandTotalAmt - TaxableAmt, 2) ELSE 0 END AS TotalTaxAmt,
          CASE
            WHEN LTRIM(RTRIM(LOWER(COALESCE(SupplierState, '')))) <> ''
             AND LTRIM(RTRIM(LOWER(COALESCE(SupplierState, '')))) =
                 LTRIM(RTRIM(LOWER(COALESCE(CompanyState, ''))))
            THEN 1 ELSE 0
          END AS IsIntraState
        FROM grn_calc
      )
      SELECT
        GRNID,
        GRNNo,
        DocNo,
        DocDate,
        GRNDate,
        COALESCE(PONumber, ParentDocNo)          AS ReferenceNo,
        Status                                   AS GRNStatus,
        Remarks,
        CompanyName,
        CompanyCode,
        ProjectName,
        BranchLocation,
        SupplierName,
        SupplierCode,
        SupplierGSTIN,
        SupplierAddress,
        TaxableAmt                               AS TaxableAmount,
        CASE WHEN IsIntraState = 1 THEN ROUND(TotalTaxAmt / 2, 2) ELSE 0 END AS CGSTAmount,
        CASE WHEN IsIntraState = 1 THEN ROUND(TotalTaxAmt - ROUND(TotalTaxAmt / 2, 2), 2) ELSE 0 END AS SGSTAmount,
        CASE WHEN IsIntraState = 1 THEN 0 ELSE TotalTaxAmt END AS IGSTAmount,
        0                                        AS CessAmount,
        0                                        AS OtherTaxAmount,
        TotalTaxAmt                              AS TotalTaxAmount,
        GrandTotalAmt                            AS GrandTotal,
        0                                        AS RoundOff,
        GrandTotalAmt                            AS NetPayable,
        COALESCE(CreatedByName, CreatedByEmail)  AS CreatedBy,
        COALESCE(CreatedDate, DocIssuedAt)       AS CreatedDate,
        COALESCE(ModifiedByName, ModifiedByEmail) AS ModifiedBy,
        ModifiedAt                               AS ModifiedDate,
        COALESCE(PostedByName, PostedByEmail)    AS PostedBy,
        PostedAt                                 AS PostedDate,
        COUNT(*) OVER() AS _total
      FROM grn_final
      ORDER BY GRNID DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

    const total = result.recordset[0]?._total ?? 0;
    res.json({
      data: result.recordset.map((r) => {
        const { _total, ...rest } = r;
        return rest;
      }),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    });
  } catch (err) {
    console.error("GET /grns/register ERROR:", err);
    res.status(500).json({
      error: "Failed to fetch GRN Register",
      message: err.message,
    });
  }
});

// GET single GRN by ID
// This is the authoritative endpoint used by the expense booking form to load
// GRN items. GRNItems is normalised to a parsed array before returning so the
// frontend never has to deal with raw JSON strings or truncation.
router.get("/:id", async (req, res) => {
  const grnId = parseInt(req.params.id, 10);
  if (isNaN(grnId)) return res.status(400).json({ error: "Invalid GRN ID" });

  try {
    const pool = getPool();
    const result = await pool.request().input("GRNID", sql.Int, grnId).query(`
        SELECT
          grn.GRNID,
          grn.GRNNo,
          grn.GRNDate,
          grn.DocDate,
          grn.SupplierID,
          grn.POID,
          grn.VehicleInOutID,
          grn.DirectEntryReason,
          CASE WHEN grn.VehicleInOutID IS NULL THEN 'DIRECT' ELSE 'GATE' END AS EntryMode,
          grn.GRNItems,
          grn.Status,
          grn.Remarks,
          grn.CreatedDate,
          grn.DocTypeId,
          grn.DocNo,
          grn.TotalAmount,
          s.LHeadName AS SupplierName,
          p.PurchaseOrderNo AS PONumber,
          p.POType,
          p.SourceWODocNo,
          p.SourceMRDocNo,
          p.SourceWDDocNo,
          p.ProjectId,
          p.CompanyId,
          co.name AS CompanyName,
          pr.name AS ProjectName,
          p.GST AS ParentGST,
          p.TotalAmount    AS POTotalAmount,
          p.SubtotalAmount AS POSubtotalAmount,
          s.LGSTType AS SupplierGstType,
          s.LGST AS SupplierGst,
          td.Prefix AS DocTypePrefix,
          td.Description AS DocTypeDescription,
          vio.DocNo AS VehicleInOutDocNo,
          vio.VehicleNo AS VehicleInOutVehicleNo,
          COALESCE(cu.name, ds.IssuedBy) AS CreatedBy
        FROM GoodsReceiptNotes grn
        LEFT JOIN dbo.AccountHeadMaster s ON grn.SupplierID = s.LHeadId
        LEFT JOIN PurchaseOrders p ON grn.POID = p.PurchaseOrderID
        LEFT JOIN dbo.TypeOfDoc td ON td.TypeOfDocId = grn.DocTypeId
        LEFT JOIN dbo.enterprise co ON co.id = p.CompanyId
        LEFT JOIN dbo.enterprise pr ON pr.id = p.ProjectId
        LEFT JOIN dbo.VehicleInOut vio ON vio.VehicleInOutID = grn.VehicleInOutID
        LEFT JOIN dbo.DocNumberSequence ds ON ds.TableName = 'GoodsReceiptNotes'
                                          AND ds.DocNo = COALESCE(grn.DocNo, grn.GRNNo)
        LEFT JOIN dbo.Users cu ON cu.email = ds.IssuedBy
        WHERE grn.GRNID = @GRNID
      `);

    if (result.recordset.length === 0)
      return res.status(404).json({ error: "GRN not found" });

    // FIX: normalise GRNItems to a parsed array so the client always receives
    // an array, not a raw JSON string. This prevents double-parsing issues on
    // the frontend and handles cases where the NVARCHAR(MAX) column is returned
    // as a truncated string by some mssql driver versions.
    const grnRow = normaliseGRNRow(result.recordset[0]);
    const documentChain = await getDocumentChainForGRN(pool, grnId);
    res.json({ ...grnRow, documentChain });
  } catch (err) {
    console.error("GET GRN by ID ERROR:", err);
    res
      .status(500)
      .json({ error: "Failed to fetch GRN", message: err.message });
  }
});

// POST - Create GRN + Stock Ledger Entries
async function createGRNInternal(pool, body, userEmail) {
    const {
      grnDate,
      docDate,
      supplierId,
      poId,
      vehicleInOutId = null,
      // Only meaningful when vehicleInOutId is null — why the vehicle gate
      // was skipped for this GRN (Local Supplier, Emergency Procurement,
      // etc.), for audit trail. Silently ignored otherwise rather than
      // erroring, since a client could legitimately send a stale value
      // left over from toggling the form back to Gate mode.
      directEntryReason = null,
      grnItems,
      remarks,
      docTypeId: clientDocTypeId,
      finYear,
      parentDocNo = null,
      rootExBDocNo = null,
      godownId = null,
      projectId = null,
    } = body;

    if (!grnDate || !supplierId) {
      throw new Error("GRNDate and SupplierID are required");
    }
    const todayStr = new Date().toISOString().slice(0, 10);
    if (grnDate > todayStr) {
      throw Object.assign(new Error("GRN Date cannot be a future date"), { status: 400 });
    }
    if (docDate && docDate > todayStr) {
      throw Object.assign(new Error("Doc Date cannot be a future date"), { status: 400 });
    }
    // Resolve effective doc date: use client-supplied if valid and not future, else today
    const effectiveDocDate = (docDate && docDate <= todayStr) ? docDate : todayStr;

    // ── Guard: a GRN can only be raised against an Approved PO ────────────────
    if (poId) {
      const poStatusCheck = await pool
        .request()
        .input("POID", sql.Int, parseInt(poId, 10))
        .query(
          "SELECT Status FROM dbo.PurchaseOrders WHERE PurchaseOrderID = @POID",
        );

      if (poStatusCheck.recordset.length === 0) {
        throw Object.assign(new Error("Purchase Order not found"), { status: 404 });
      }

      const poStatus = poStatusCheck.recordset[0].Status;
      if (poStatus !== "Approved" && poStatus !== "Received") {
        throw Object.assign(new Error(`Cannot create a GRN: Purchase Order is "${poStatus}". Only Approved Purchase Orders can be used to raise a GRN.`), { status: 400 });
      }
    }

    // ── PO -> Vehicle In/Out -> GRN chain guards ─────────────────────────
    // One Vehicle In/Out document can only ever have one active GRN, and a
    // GRN can't confirm receipt of more than what that specific vehicle
    // lot actually brought in.
    if (vehicleInOutId) {
      const vioId = parseInt(vehicleInOutId, 10);
      await assertVehicleInOutHasNoGRN(pool, vioId);
      await assertGRNQuantitiesWithinVehicleInOut(pool, vioId, grnItems);
    }

    const transaction = pool.transaction();

    try {
      await transaction.begin();

      let resolvedDocTypeId = clientDocTypeId
        ? parseInt(clientDocTypeId, 10)
        : null;

      // ── Auto-resolve GRN prefix from parent chain ────────────────────────────
      // If no explicit docTypeId was passed but we have a parentDocNo, derive the
      // correct prefix automatically:
      //   parent starts with ExB-PO-  →  ExB-PO-GRN
      //   parent starts with ExB-WO-  →  ExB-WO-GRN
      //   parent starts with ExB-     →  ExB-GRN
      //   otherwise                   →  GRN
      if (!resolvedDocTypeId) {
        const grnPrefix = resolveGRNPrefix(parentDocNo);
        resolvedDocTypeId = await resolveDocTypeId(pool, sql, grnPrefix);
      }

      const finalDocNo = await lockNextDocNumber(pool, sql, {
        docTypeId: resolvedDocTypeId,
        finYear,
        tableName: "GoodsReceiptNotes",
        docNoColumn: "DocNo",
        issuedBy: userEmail,
        parentDocNo,
        rootExBDocNo,
      });

      // Parse year + serial for storage
      const parts = (finalDocNo || "").split("-");
      const docYear =
        parts.length >= 2
          ? parseInt(parts[parts.length - 2], 10) || null
          : null;
      const docSerial =
        parts.length >= 1
          ? parseInt(parts[parts.length - 1], 10) || null
          : null;

      // Godown resolution priority (resolved BEFORE the insert so the row is
      // written correctly the first time):
      // 1. Explicit godownId from client
      // 2. Project's linked godown (when PO has a ProjectId)
      // 3. Main Godown fallback
      // NOTE: this used to run AFTER the insert, then patch GodownID via a
      // separate `pool.request()` UPDATE on the same row. That UPDATE ran on a
      // different pooled connection than the still-open `transaction`, which
      // already held an exclusive lock on this row from the INSERT below.
      // The UPDATE would block waiting on that lock, but the only thing that
      // could release the lock (transaction.commit()) was sequenced AFTER the
      // UPDATE — a self-deadlock that hung until the client request timeout
      // fired (ETIMEOUT), every single time a GRN was created. Resolving the
      // godown first and inserting it directly removes the second statement
      // — and the deadlock — entirely.
      let resolvedGodownId = godownId ? parseInt(godownId, 10) : null;
      if (!resolvedGodownId) {
        // Try to get ProjectId from the PO if not provided in body
        let resolvedProjectId = projectId ? parseInt(projectId, 10) : null;
        if (!resolvedProjectId && poId) {
          const poRow = await pool
            .request()
            .input("POID", sql.Int, parseInt(poId, 10))
            .query(
              "SELECT TOP 1 ProjectId FROM dbo.PurchaseOrders WHERE PurchaseOrderID = @POID",
            );
          resolvedProjectId = poRow.recordset[0]?.ProjectId || null;
        }
        if (resolvedProjectId) {
          resolvedGodownId = await resolveProjectGodownId(
            pool,
            resolvedProjectId,
          );
        }
        if (!resolvedGodownId) {
          resolvedGodownId = await resolveMainGodownId(pool);
        }
      }

      const grnResult = await transaction
        .request()
        .input("GRNNo", sql.NVarChar(50), finalDocNo)
        .input("GRNDate", sql.Date, grnDate)
        .input("DocDate", sql.Date, effectiveDocDate)
        .input("SupplierID", sql.Int, supplierId)
        .input("POID", sql.Int, poId || null)
        .input(
          "VehicleInOutID",
          sql.Int,
          vehicleInOutId ? parseInt(vehicleInOutId, 10) : null,
        )
        .input(
          "DirectEntryReason",
          sql.NVarChar(200),
          !vehicleInOutId && directEntryReason ? String(directEntryReason).slice(0, 200) : null,
        )
        .input(
          "GRNItems",
          sql.NVarChar(sql.MAX),
          JSON.stringify(grnItems || []),
        )
        // Always Draft: the auto-submit below makes it Pending. A status sent by the client is never trusted —
        // only the approval engine (transition()) approves a GRN and posts its stock.
        .input("Status", sql.NVarChar(50), "Draft")
        .input("Remarks", sql.NVarChar(sql.MAX), remarks || null)
        .input("DocTypeId", sql.Int, resolvedDocTypeId || null)
        .input("DocNo", sql.NVarChar(100), finalDocNo)
        .input("DocYear", sql.SmallInt, docYear)
        .input("DocSerial", sql.Int, docSerial)
        .input("ParentDocNo", sql.NVarChar(100), parentDocNo)
        .input("RootExBDocNo", sql.NVarChar(100), rootExBDocNo)
        .input("TotalAmount", sql.Decimal(18, 2), computeGRNTotal(grnItems))
        .input("GodownID", sql.Int, resolvedGodownId)
        .input("CreatedDate", sql.DateTime2, new Date()).query(`
        INSERT INTO GoodsReceiptNotes
          (GRNNo, GRNDate, DocDate, SupplierID, POID, VehicleInOutID, DirectEntryReason, GRNItems, Status, Remarks,
           DocTypeId, DocNo, DocYear, DocSerial, ParentDocNo, RootExBDocNo,
           TotalAmount, GodownID, CreatedDate)
        OUTPUT INSERTED.GRNID
        VALUES
          (@GRNNo, @GRNDate, @DocDate, @SupplierID, @POID, @VehicleInOutID, @DirectEntryReason, @GRNItems, @Status, @Remarks,
           @DocTypeId, @DocNo, @DocYear, @DocSerial, @ParentDocNo, @RootExBDocNo,
           @TotalAmount, @GodownID, @CreatedDate)
      `);

      const grnId = grnResult.recordset[0].GRNID;
      await linkGRNAttachments(
        transaction,
        grnId,
        parseIdList(body.attachmentIds),
      );

      // Stock is intentionally NOT credited here — a freshly-created GRN
      // starts Draft/Pending and hasn't been vetted yet. StockLedger only
      // gets its IN rows once the GRN clears approval (postGRNApproval in
      // services/generalLedger.js), so available stock never counts goods
      // nobody has actually approved receipt of.
      await transaction.commit();

      // backPatchRecordId uses pool directly — must run after commit
      await backPatchRecordId(
        pool,
        sql,
        finalDocNo,
        "GoodsReceiptNotes",
        grnId,
      );

      // ── Update parent PO status ───────────────────────────────────────────────
      // Check if all ordered quantities are now received; set status accordingly.
      if (poId) {
        try {
          const poCheck = await pool
            .request()
            .input("POID", sql.Int, parseInt(poId, 10)).query(`
            SELECT
              po.Status          AS POStatus,
              po.TotalAmount     AS POTotalAmount,
              ISNULL(SUM(grn.TotalAmount), 0) AS TotalReceived,
              COUNT(grn.GRNID)   AS GRNCount
            FROM PurchaseOrders po
            LEFT JOIN GoodsReceiptNotes grn ON grn.POID = po.PurchaseOrderID
              AND grn.Status != 'Rejected'
            WHERE po.PurchaseOrderID = @POID
            GROUP BY po.Status, po.TotalAmount
          `);

          if (poCheck.recordset.length > 0) {
            const poRow = poCheck.recordset[0];
            // Use PO's stored TotalAmount (incl. GST) as the ordered baseline,
            // because grn.TotalAmount is also stored inclusive of GST.
            // Previously this compared qty*rate (ex-GST) against GST-inclusive
            // GRN totals, causing POs to never be marked Received.
            const totalOrdered = Number(poRow.POTotalAmount || 0);
            // Only promote PO to "Received" when all items are fully received.
            // Never write "Partially Received" back to PO — that belongs on GRN.
            const newPOStatus =
              poRow.GRNCount > 0 &&
              totalOrdered > 0 &&
              poRow.TotalReceived >= totalOrdered
                ? "Received"
                : null;

            if (
              newPOStatus &&
              newPOStatus !== poRow.POStatus &&
              ["Approved"].includes(poRow.POStatus)
            ) {
              await pool
                .request()
                .input("POID", sql.Int, parseInt(poId, 10))
                .input("Status", sql.NVarChar(50), newPOStatus)
                .query(
                  `UPDATE PurchaseOrders SET Status = @Status WHERE PurchaseOrderID = @POID`,
                );
              await bumpCacheVersion("purchase-orders");
            }
          }
        } catch (poErr) {
          // Non-fatal — GRN was saved; PO status update is best-effort
          console.warn(
            "PO status update after GRN failed (non-fatal):",
            poErr.message,
          );
        }
        // Sync per-item ReceivedQty back to PurchaseOrderItems from all GRNs
        await syncPOItemReceivedQty(pool, sql, poId);
      }
      await bumpCacheVersion("stock-ledger");
      await bumpCacheVersion("grns");

    // PascalCase matching the actual column name, consistent with every
    // other internal creation function this session (PurchaseOrderID,
    // SaleOrderID, SaleInvoiceID, etc.) — callers besides this route's own
    // POST / handler (e.g. the Inter-Company Stock Transfer orchestrator)
    // rely on this exact shape.
    return { GRNID: grnId, DocNo: finalDocNo };
  } catch (err) {
    await transaction.rollback().catch(() => {});
    throw err;
  }
}

router.post("/", requirePageRight("grn-master", "create"), validateBody(grnBodySchema), async (req, res) => {
  try {
    const userEmail = req.user?.email || req.user?.name || null;
    const pool = getPool();
    // A GRN's project is its PO's: a project-restricted user must raise it against a PO of their projects
    // (a GRN without a PO has no project and would be hidden from them once saved).
    const requestedPoId = req.body?.poId ?? req.body?.POID;
    const requestedPoIdNum = Number(requestedPoId);
    const hasValidPoId = Number.isInteger(requestedPoIdNum) && requestedPoIdNum > 0;
    if (req.projectScope && (!hasValidPoId || !projectAllowed(req.projectScope, await poProjectOf(requestedPoIdNum)))) {
      return res.status(403).json({ error: hasValidPoId ? "You don't have access to this project." : "Select a Purchase Order of your project." });
    }
    const { GRNID: grnId, DocNo: docNo } = await createGRNInternal(pool, req.body, userEmail);
    const grnNo = docNo;

    await bumpCacheVersion("stock-ledger");
    await bumpCacheVersion("grns");

    // Auto-submit: transition Draft → Pending immediately after creation.
    try {
      await transition(
        "goods-receipt",
        grnId,
        "Pending",
        req.user?.email,
        req.user?.role,
      );
    } catch (submitErr) {
      console.warn("GRN auto-submit failed (non-fatal):", submitErr.message);
    }

    res.status(201).json({
      message: "GRN created successfully",
      grnId,
      grnNo,
      docNo,
      status: "Pending",
    });
  } catch (err) {
    console.error("CREATE GRN FULL ERROR:", err);
    if (res.headersSent) return;
    res.status(500).json({
      error: "Failed to create GRN",
      message: err.message,
      detail: err.originalError?.info || null,
    });
  }
});

// PUT - Update GRN
router.put(
  "/:id",
  requirePageRight("grn-master", "edit"),
  validateBody(grnBodySchema),
  async (req, res) => {
    let wasApproved = false;
    let wasRejected = false;
    let wasPending = false;
    let beforeSnapshot = null;
    try {
      const currentStatus = await getRecordStatus("goods-receipt", req.params.id);
      // Only a Draft, Pending or Rejected GRN is edited. Once approved it changes only through Amend (an approved
      // amendment request, services/docAmendment.js, which re-posts its stock and ledger entry), for every role.
      if (currentStatus && !["Draft", "Pending", "Rejected"].includes(currentStatus))
        return res.status(409).json({ error: `This GRN is ${currentStatus}, so it can't be edited. Use Amend to change it.` });

      // Chain guard: an Expense Booking already raised against this GRN
      // (directly, or as one of a multi-GRN combined invoice) must be
      // deleted first — editing received quantities after invoicing would
      // silently drift the GRN out of sync with what was already billed.
      const blockedBy = await downstreamOfGRN(getPool(), req.params.id);
      if (blockedBy) {
        return res.status(409).json({
          error: `Cannot edit: this GRN has ${blockedBy}. Delete them first, then edit the GRN.`,
        });
      }

      wasApproved = currentStatus === "Approved";
      wasRejected = currentStatus === "Rejected";
      wasPending = currentStatus === "Pending";
      if (wasApproved) {
        beforeSnapshot = await snapshotRow(getPool(), "dbo.GoodsReceiptNotes", "GRNID", req.params.id);
      }
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const {
      grnNo,
      grnDate,
      docDate,
      supplierId,
      poId,
      grnItems,
      status,
      remarks,
      docTypeId,
      docNo,
    } = req.body;
    const grnId = parseId(req.params.id);
    if (!grnId) return res.status(400).json({ error: "Invalid id" });

    // An edit to an already-Approved GRN must go back through approval —
    // ignore whatever status the client sent (the New/Edit form always
    // submits "Draft", which used to silently downgrade an approved GRN
    // instead of re-queuing it: invisible to Approval Inbox, WHERE
    // Status='Pending', and to the invoice picker, which only offers
    // Status='Approved' GRNs). Mirrors journalVoucher.js's wasApproved
    // handling.
    // The form always sends "Draft", so a Pending GRN is held at Pending too.
    // A save can only leave the GRN Draft, Pending or Rejected (Rejected is re-submitted below). Approved is reached
    // only through transition() — or an approved amendment, which sets it itself — never from a status in the body.
    const effectiveStatus = wasApproved || wasPending
      ? "Pending"
      : wasRejected
        ? "Rejected"
        : status === "Pending"
          ? "Pending"
          : "Draft";

    // Reject future dates
    const todayStr = new Date().toISOString().slice(0, 10);
    if (grnDate && grnDate > todayStr) {
      return res.status(400).json({ error: "GRN Date cannot be a future date" });
    }
    if (docDate && docDate > todayStr) {
      return res.status(400).json({ error: "Doc Date cannot be a future date" });
    }

    const pool = getPool();

    // Project access: re-linking may not move the GRN to a PO outside the user's projects (or to no PO).
    const putPoIdNum = Number(poId);
    const hasValidPutPoId = Number.isInteger(putPoIdNum) && putPoIdNum > 0;
    if (req.projectScope && (!hasValidPutPoId || !projectAllowed(req.projectScope, await poProjectOf(putPoIdNum)))) {
      return res.status(403).json({ error: hasValidPutPoId ? "You don't have access to this project." : "Select a Purchase Order of your project." });
    }

    // ── Guard: a GRN can only be linked to an Approved PO ──────────────────────
    if (poId) {
      const poStatusCheck = await pool
        .request()
        .input("POID", sql.Int, parseInt(poId, 10))
        .query(
          "SELECT Status FROM dbo.PurchaseOrders WHERE PurchaseOrderID = @POID",
        );

      if (poStatusCheck.recordset.length === 0) {
        return res.status(404).json({ error: "Purchase Order not found" });
      }

      const poStatus = poStatusCheck.recordset[0].Status;
      if (poStatus !== "Approved" && poStatus !== "Received") {
        return res.status(400).json({
          error: `Cannot update GRN: Purchase Order is "${poStatus}". Only Approved Purchase Orders can be used to raise a GRN.`,
        });
      }
    }

    const transaction = pool.transaction();
    try {
      await transaction.begin();

      const result = await transaction
        .request()
        .input("GRNID", sql.Int, grnId)
        .input("GRNNo", sql.NVarChar(50), grnNo)
        .input("GRNDate", sql.Date, grnDate)
        .input("SupplierID", sql.Int, supplierId)
        .input("POID", sql.Int, poId || null)
        .input(
          "GRNItems",
          sql.NVarChar(sql.MAX),
          JSON.stringify(grnItems || []),
        )
        .input("Status", sql.NVarChar(50), effectiveStatus)
        .input("Remarks", sql.NVarChar(sql.MAX), remarks || null)
        .input("DocTypeId", sql.Int, docTypeId ? parseInt(docTypeId, 10) : null)
        .input("DocNo", sql.NVarChar(100), docNo || null)
        .input("TotalAmount", sql.Decimal(18, 2), computeGRNTotal(grnItems))
        .input("UpdatedDate", sql.DateTime2, new Date()).query(`
        UPDATE GoodsReceiptNotes
        SET GRNNo = @GRNNo,
            GRNDate = @GRNDate,
            SupplierID = @SupplierID,
            POID = @POID,
            GRNItems = @GRNItems,
            Status = @Status,
            Remarks = @Remarks,
            DocTypeId = @DocTypeId,
            DocNo = @DocNo,
            TotalAmount = @TotalAmount
        WHERE GRNID = @GRNID
      `);

      if (result.rowsAffected[0] === 0) {
        await transaction.rollback();
        return res.status(404).json({ error: "GRN not found" });
      }

      // Reverse whatever this GRN already posted to GL — the old amounts no
      // longer reflect what's on the GRN, and it only re-posts once it's
      // approved again with the new numbers. Two possible SourceTypes: "GRN"
      // (auto-posted on approval) and "GRNPosting" (the manual "Post to GL"
      // action) — reverse both, only one will ever actually have rows.
      if (wasApproved) {
        const { reversePostingBySource } = require("../services/generalLedger");
        await reversePostingBySource(transaction, "GRN", grnId);
        await reversePostingBySource(transaction, "GRNPosting", grnId);
      }

      // Stock only ever reflects an Approved GRN's items (see
      // postGRNApproval in services/generalLedger.js, which is what
      // normally credits StockLedger). Editing a Draft/Pending GRN has
      // nothing to resync since it was never counted. Editing an
      // already-Approved GRN (allowed via allowPostApproval) DOES need a
      // resync here, though, since transition() only fires its GL_POSTERS
      // hook on a fresh Draft/Pending -> Approved transition, not on a
      // same-status edit — this is the one path that has to redo it
      // directly rather than going through that hook.
      const resultingStatus = effectiveStatus;
      await transaction
        .request()
        .input("RefID", sql.Int, grnId)
        .query(
          "DELETE FROM StockLedger WHERE RefType = 'GRN' AND RefID = @RefID",
        );

      if (resultingStatus === "Approved") {
        // Preserve the godown that was set when the GRN was created.
        // Must read via `transaction`, not `pool` — the UPDATE above is still
        // uncommitted and holds a lock on this row on the transaction's
        // connection. A read from a different pooled connection would block
        // waiting on that lock until transaction.commit() runs, but commit()
        // is sequenced after this read — the same self-deadlock as the POST
        // handler's old GodownID UPDATE, just with a SELECT instead.
        const grnGodownRes = await transaction
          .request()
          .input("GID", sql.Int, grnId)
          .query(
            "SELECT TOP 1 GodownID FROM dbo.GoodsReceiptNotes WHERE GRNID = @GID",
          );
        const putGodownId =
          grnGodownRes.recordset[0]?.GodownID ??
          (await resolveMainGodownId(pool));
        await insertStockLedgerEntries(
          transaction,
          grnId,
          grnItems,
          docNo,
          putGodownId,
        );
      }
      await transaction.commit();
      await linkGRNAttachments(
        pool,
        grnId,
        parseIdList(req.body.attachmentIds),
      );

      await bumpCacheVersion("grns");
      await bumpCacheVersion("expense-booking-options");
      await bumpCacheVersion("stock-ledger");

      if (wasApproved && beforeSnapshot) {
        try {
          const afterSnapshot = await snapshotRow(pool, "dbo.GoodsReceiptNotes", "GRNID", grnId);
          await recordAmendment({
            refDocType: "grn",
            refDocId: grnId,
            refDocNo: afterSnapshot?.GRNNo || beforeSnapshot.GRNNo,
            projectName: null,
            companyName: null,
            changedBy: req.user?.email || req.user?.name || null,
            before: beforeSnapshot,
            after: afterSnapshot,
          });
        } catch (logErr) {
          console.error("Amendment log error (grn):", logErr.message);
        }
      }

      // Edited while Pending: it stays Pending, but earlier sign-offs were given to the old figures, so the
      // approval starts again from level 1 (same as Journal Voucher and Fund Transfer).
      if (wasPending) {
        try {
          await restartApprovalCycle("goods-receipt", grnId, req.user?.email, req.user?.role, null, null, req.user?.userId ?? req.user?.id ?? null);
        } catch (cycleErr) {
          console.error("[grns] could not restart approval cycle after pending edit:", cycleErr.message);
        }
      }

      // A corrected, previously-Rejected GRN goes straight back into the
      // approval queue on save — no separate "Submit" click. transition()'s
      // Pending branch writes a fresh Level=0 marker, which restarts
      // approval at level 1 regardless of what was approved before the
      // rejection (see approvalService.js's currentCycleCutoffSql).
      let resubmitted = false;
      if (wasRejected) {
        try {
          await transition("goods-receipt", grnId, "Pending", req.user?.email, req.user?.role);
          resubmitted = true;
        } catch (resubmitErr) {
          console.error("[grns] auto-resubmit after edit failed:", resubmitErr.message);
          return res.status(207).json({
            message: "GRN updated, but could not be re-submitted for approval — submit it manually.",
            resubmitError: resubmitErr.message,
          });
        }
      }

      res.json({
        message: wasApproved
          ? "GRN updated — previous GL posting and stock reversed, sent back for approval"
          : resubmitted
            ? "GRN updated and re-submitted for approval"
            : "GRN updated successfully",
        reopenedForApproval: wasApproved,
        resubmitted,
      });
    } catch (err) {
      await transaction.rollback().catch(() => {});
      console.error("UPDATE GRN ERROR:", err);
      if (res.headersSent) return; // timeout middleware already sent 503
      res.status(500).json({
        error: "Failed to update GRN",
        message: err.message,
      });
    }
  },
);

// GET /:id/can-delete — check whether GRN can be safely deleted
// Chain: GRN → ExpenseBooking → NewPayment → BankReconciliation
router.get("/:id/can-delete", async (req, res) => {
  const grnId = parseInt(req.params.id, 10);
  if (!Number.isFinite(grnId) || grnId <= 0)
    return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();

    // ── 1. Linked expense bookings ────────────────────────────────────────────
    // A multi-GRN combined invoice (see migration 194) only stores its
    // PRIMARY (first) GRN as ESourceId — the rest live only in the JSON
    // ELinkedGrnIds array. Checking ESourceId alone let a non-primary GRN
    // in a combined invoice be deleted even though the invoice was still
    // active against it (the actual bug this fixes).
    const expCheck = await pool.request().input("GRNID", sql.Int, grnId).query(`
        SELECT eb.Eid, eb.EDocNo, eb.EStatus
        FROM dbo.ExpenseBooking eb
        WHERE ISNULL(eb.EStatus, '') NOT IN ('Deleted', 'Draft')
          AND (
            (eb.ESourceType = 'GRN' AND eb.ESourceId = @GRNID)
            OR (eb.ELinkedGrnIds IS NOT NULL AND EXISTS (
                  SELECT 1 FROM OPENJSON(eb.ELinkedGrnIds) WHERE TRY_CAST(value AS INT) = @GRNID
                ))
          )
      `);

    if (expCheck.recordset.length === 0) return res.json({ deletable: true });

    const expenseBookings = expCheck.recordset.map((e) => ({
      id: e.Eid,
      docNo: e.EDocNo,
      status: e.EStatus,
    }));

    const docNoList = expCheck.recordset.map((e) => e.EDocNo).filter(Boolean);

    // ── 2. BRS-cleared payments ───────────────────────────────────────────────
    if (docNoList.length > 0) {
      const brsReq = pool.request();
      const brsParams = docNoList.map((d, i) => {
        brsReq.input(`dn${i}`, sql.NVarChar(100), d);
        return `@dn${i}`;
      });
      const brsCheck = await brsReq.query(`
        SELECT np.PPaymentID, np.PPaymentName, np.PAmount, brc.BRSID, eb.EDocNo
        FROM dbo.NewPayment np
        JOIN dbo.BankReconciliation brc
          ON brc.SourceType = 'PAYMENT' AND brc.SourceID = np.PPaymentID AND brc.IsMatched = 1
        JOIN dbo.ExpenseBooking eb ON eb.EDocNo = np.PExpenseRef
        WHERE np.PExpenseRef IN (${brsParams.join(",")})
      `);
      if (brsCheck.recordset.length > 0) {
        return res.json({
          deletable: false,
          reason: "brs_cleared",
          expenseBookings,
          clearedPayments: brsCheck.recordset.map((r) => ({
            paymentId: r.PPaymentID,
            paymentName: r.PPaymentName,
            amount: r.PAmount,
            brsId: r.BRSID,
            expenseDocNo: r.EDocNo,
          })),
        });
      }

      // ── 3. Uncleared payments ─────────────────────────────────────────────
      const payReq = pool.request();
      const payParams = docNoList.map((d, i) => {
        payReq.input(`pdn${i}`, sql.NVarChar(100), d);
        return `@pdn${i}`;
      });
      const payCheck = await payReq.query(`
        SELECT np.PPaymentID, np.PPaymentName, np.PAmount, eb.EDocNo
        FROM dbo.NewPayment np
        JOIN dbo.ExpenseBooking eb ON eb.EDocNo = np.PExpenseRef
        WHERE np.PExpenseRef IN (${payParams.join(",")})
      `);
      if (payCheck.recordset.length > 0) {
        return res.json({
          deletable: false,
          reason: "has_payments",
          expenseBookings,
          linkedPayments: payCheck.recordset.map((r) => ({
            paymentId: r.PPaymentID,
            paymentName: r.PPaymentName,
            amount: r.PAmount,
            expenseDocNo: r.EDocNo,
          })),
        });
      }
    }

    // ── 4. Expense bookings exist but no payments yet ─────────────────────────
    return res.json({
      deletable: false,
      reason: "has_expense",
      expenseBookings,
    });
  } catch (err) {
    console.error("GRN can-delete error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE
router.delete(
  "/:id",
  requirePageRight("grn-master", "delete"),
  async (req, res) => {
    const grnId = parseId(req.params.id);
    if (!grnId) return res.status(400).json({ error: "Invalid id" });
    const pool = getPool();

    // ── Guard: linked expense bookings ────────────────────────────────────────
    // Same OPENJSON expansion as GET /:id/can-delete above — a non-primary
    // GRN in a multi-GRN combined invoice (migration 194's ELinkedGrnIds)
    // only appears there, not in ESourceId, so it must be checked too.
    const expGuard = await pool.request().input("GRNID", sql.Int, grnId).query(`
      SELECT COUNT(*) AS cnt
      FROM dbo.ExpenseBooking eb
      WHERE ISNULL(eb.EStatus, '') NOT IN ('Deleted', 'Draft')
        AND (
          (eb.ESourceType = 'GRN' AND eb.ESourceId = @GRNID)
          OR (eb.ELinkedGrnIds IS NOT NULL AND EXISTS (
                SELECT 1 FROM OPENJSON(eb.ELinkedGrnIds) WHERE TRY_CAST(value AS INT) = @GRNID
              ))
        )
    `);
    if (Number(expGuard.recordset[0]?.cnt) > 0) {
      return res.status(409).json({
        error: "has_expense",
        message:
          "This GRN has linked Expense Booking(s). Delete the expense booking(s) first, then delete the GRN.",
      });
    }

    const transaction = pool.transaction();

    try {
      await transaction.begin();

      // Capture the linked POID before deleting so we can revert PO status after
      const grnMeta = await pool
        .request()
        .input("GRNID", sql.Int, grnId)
        .query("SELECT POID FROM dbo.GoodsReceiptNotes WHERE GRNID = @GRNID");
      const linkedPOId = grnMeta.recordset[0]?.POID ?? null;

      await transaction
        .request()
        .input("RefID", sql.Int, grnId)
        .query(
          "DELETE FROM StockLedger WHERE RefType = 'GRN' AND RefID = @RefID",
        );

      const result = await transaction
        .request()
        .input("GRNID", sql.Int, grnId)
        .query("DELETE FROM GoodsReceiptNotes WHERE GRNID = @GRNID");

      if (result.rowsAffected[0] === 0) {
        await transaction.rollback();
        return res.status(404).json({ error: "GRN not found" });
      }

      await transaction.commit();

      await bumpCacheVersion("grns");
      await bumpCacheVersion("expense-booking-options");
      await bumpCacheVersion("stock-ledger");

      // If this GRN was linked to a PO, recalculate PO status now that the GRN
      // is gone. If no active GRNs remain, revert PO to 'Approved' so a new GRN
      // can be raised. If GRNs remain but total received < PO total, also revert
      // (partial-receipt case where a GRN was deleted mid-way).
      if (linkedPOId) {
        try {
          const poRecheck = await pool
            .request()
            .input("POID", sql.Int, linkedPOId).query(`
            SELECT
              po.Status         AS POStatus,
              po.TotalAmount    AS POTotalAmount,
              ISNULL(SUM(grn.TotalAmount), 0) AS TotalReceived,
              COUNT(grn.GRNID)  AS GRNCount
            FROM dbo.PurchaseOrders po
            LEFT JOIN dbo.GoodsReceiptNotes grn
              ON grn.POID = po.PurchaseOrderID
              AND ISNULL(grn.Status, '') != 'Rejected'
            WHERE po.PurchaseOrderID = @POID
            GROUP BY po.Status, po.TotalAmount
          `);

          if (poRecheck.recordset.length > 0) {
            const poRow = poRecheck.recordset[0];
            const totalOrdered = Number(poRow.POTotalAmount || 0);
            const totalReceived = Number(poRow.TotalReceived || 0);
            const grnCount = Number(poRow.GRNCount || 0);

            // Revert to 'Approved' if: no GRNs left, or remaining GRNs don't
            // fully cover the PO total — meaning it's no longer fully received.
            const shouldRevert =
              poRow.POStatus === "Received" &&
              (grnCount === 0 || totalReceived < totalOrdered);

            if (shouldRevert) {
              await pool
                .request()
                .input("POID", sql.Int, linkedPOId)
                .query(
                  "UPDATE dbo.PurchaseOrders SET Status = 'Approved', UpdatedAt = GETDATE() WHERE PurchaseOrderID = @POID AND Status = 'Received'",
                );
              await bumpCacheVersion("purchase-orders");
            }
          }
        } catch (poErr) {
          console.error(
            "PO status revert after GRN delete failed (non-fatal):",
            poErr.message,
          );
        }
        await syncPOItemReceivedQty(pool, sql, linkedPOId);
      }

      res.json({ message: "GRN deleted successfully" });
    } catch (err) {
      await transaction.rollback().catch(() => {});
      console.error("DELETE GRN ERROR:", err);
      res.status(500).json({
        error: "Failed to delete GRN",
        message: err.message,
      });
    }
  },
);

// ── PUT /:id/submit — Draft/Partially Received → Pending ──────────────────────
router.put(
  "/:id/submit",
  requirePageRight("grn-master", "edit"),
  async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid id" });
    try {
      const userEmail = requireUserEmail(req, res);
      if (!userEmail) return;

      const result = await transition(
        "goods-receipt",
        id,
        "Pending",
        userEmail,
        req.user?.role,
      );
      await bumpCacheVersion("grns");
      await bumpCacheVersion("expense-booking-options");
      res.json({ message: "GRN submitted for approval", ...result });
    } catch (err) {
      console.error("GRN submit error:", err.message);
      res.status(400).json({ error: err.message });
    }
  },
);

// ── PUT /:id/approve — Pending → Approved ─────────────────────────────────────
// No requirePageRight gate — transition() is the real authority (role
// whitelist / approval-inbox edit right / named workflow approver); the
// page-right gate used to 403 a named approver before transition() ever
// ran, same bug fixed for journal-voucher.js.
router.put(
  "/:id/approve",
  async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid id" });
    try {
      const userEmail = requireUserEmail(req, res);
      if (!userEmail) return;

      const result = await transition(
        "goods-receipt",
        id,
        "Approved",
        userEmail,
        req.user?.role,
        null,
        req.user?.userId ?? req.user?.id ?? null,
      );
      // On full approval, transition()'s GL_POSTERS hook already ran
      // postGRNApproval — the one place StockLedger gets credited for this
      // GRN (see services/generalLedger.js). Just bust the caches here.
      await bumpCacheVersion("grns");
      await bumpCacheVersion("stock-ledger");
      await bumpCacheVersion("expense-booking-options");
      res.json({ message: "GRN approved", ...result });
    } catch (err) {
      console.error("GRN approve error:", err.message);
      const status = err.message.includes("not authorized") ? 403 : 400;
      res.status(status).json({ error: err.message });
    }
  },
);

// ── PUT /:id/reject — Pending → Rejected ──────────────────────────────────────
router.put(
  "/:id/reject",
  async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid id" });
    const { note } = req.body;
    try {
      const userEmail = requireUserEmail(req, res);
      if (!userEmail) return;

      const result = await transition(
        "goods-receipt",
        id,
        "Rejected",
        userEmail,
        req.user?.role,
        note || null,
        req.user?.userId ?? req.user?.id ?? null,
      );

      // Reversal — normally a no-op today (reject only fires from Pending,
      // and stock isn't credited until Approved), but this keeps the
      // Approved -> Rejected path safe too if that transition is ever
      // allowed, and guards against any stock rows a pre-approval-gate GRN
      // may still be carrying.
      await getPool()
        .request()
        .input("RefID", sql.Int, id)
        .query("DELETE FROM StockLedger WHERE RefType = 'GRN' AND RefID = @RefID");
      await bumpCacheVersion("grns");
      await bumpCacheVersion("stock-ledger");
      await bumpCacheVersion("expense-booking-options");
      res.json({ message: "GRN rejected", ...result });
    } catch (err) {
      console.error("GRN reject error:", err.message);
      const status = err.message.includes("not authorized") ? 403 : 400;
      res.status(status).json({ error: err.message });
    }
  },
);

// ── GET /:id/gst-breakdown ────────────────────────────────────────────────────
// Returns GRN items enriched with HSN code + CGST/SGST rates from Item_Master_Group.
// Each item has: itemId, itemName, uom, receivedQty, rate, totalAmountInclGST,
//               hsnCode, cgstRate, sgstRate, baseAmount, cgstAmount, sgstAmount, gstAmount
// Totals: totalBase, totalCGST, totalSGST, totalGST, totalInclGST
router.get("/:id/gst-breakdown", async (req, res) => {
  const grnId = parseInt(req.params.id, 10);
  if (isNaN(grnId)) return res.status(400).json({ error: "Invalid GRN ID" });

  try {
    const pool = getPool();

    // Fetch GRN row for its items JSON + supplier GST registration
    const grnResult = await pool
      .request()
      .input("GRNID", sql.Int, grnId)
      .query(`
        SELECT grn.GRNItems, s.LGSTType AS SupplierGstType, s.LGST AS SupplierGst
        FROM dbo.GoodsReceiptNotes grn
        LEFT JOIN dbo.AccountHeadMaster s ON s.LHeadId = grn.SupplierID
        WHERE grn.GRNID = @GRNID
      `);

    if (!grnResult.recordset.length)
      return res.status(404).json({ error: "GRN not found" });

    const grnRow = grnResult.recordset[0];
    // A non-GST (Unregistered) supplier can't charge GST at all.
    const supplierIsGstRegistered =
      grnRow.SupplierGstType === "Unregistered"
        ? false
        : grnRow.SupplierGstType
          ? true
          : !!(grnRow.SupplierGst && String(grnRow.SupplierGst).trim());

    const rawItems = parseGRNItems(grnRow.GRNItems);
    const receivedItems = rawItems.filter((it) => {
      const receivedQty = Number(it.receivedQty || it.ReceivedQty || 0);
      const billingQty = Number(it.quantity || it.Quantity || 0);
      const amt = Number(it.totalAmount || 0);
      return receivedQty > 0 || billingQty > 0 || amt > 0;
    });

    if (receivedItems.length === 0)
      return res.json({
        items: [],
        totals: {
          totalBase: 0,
          totalCGST: 0,
          totalSGST: 0,
          totalGST: 0,
          totalInclGST: 0,
        },
      });

    // Build itemId list for a single batch lookup against Item_Master_Group
    const itemIds = receivedItems
      .map((it) => String(it.itemId || it.ItemId || "").trim())
      .filter(Boolean);

    let masterMap = {};
    if (itemIds.length > 0) {
      const masterReq = pool.request();
      const placeholders = itemIds
        .map((id, i) => {
          masterReq.input(`iid${i}`, sql.NVarChar(100), id);
          return `@iid${i}`;
        })
        .join(",");

      const masterRes = await masterReq.query(`
        SELECT
          CONVERT(NVARCHAR(100), M_Id) AS M_Id,
          M_HSN,
          ISNULL(M_CGST, 0) AS M_CGST,
          ISNULL(M_SGST, 0) AS M_SGST
        FROM dbo.Item_Master_Group
        WHERE CONVERT(NVARCHAR(100), M_Id) IN (${placeholders})
      `);

      for (const row of masterRes.recordset) {
        masterMap[row.M_Id] = {
          hsnCode: row.M_HSN || "",
          cgstRate: parseFloat(row.M_CGST) || 0,
          sgstRate: parseFloat(row.M_SGST) || 0,
        };
      }
    }

    let totalBase = 0,
      totalCGST = 0,
      totalSGST = 0,
      totalInclGST = 0;

    const items = receivedItems.map((it) => {
      const itemId = String(it.itemId || it.ItemId || "");
      const receivedQty = Number(it.receivedQty || it.ReceivedQty || 0);
      const rate = Number(it.rate || it.Rate || 0);
      // baseAmount stored in GRN = receivedQty ├ù rate (GST-exclusive),
      // mirroring computeGRNTotal's `base` for this line.
      const baseAmount =
        Number(it.totalAmount) > 0
          ? Number(it.totalAmount)
          : rate * Number(it.quantity || it.Quantity || receivedQty || 0);

      const master = masterMap[itemId] || {
        hsnCode: "",
        cgstRate: 0,
        sgstRate: 0,
      };

      // GST % for this line: prefer the rate carried on the GRN line itself
      // (gstPct, same value computeGRNTotal uses) so totals stay consistent
      // with GoodsReceiptNotes.TotalAmount. Fall back to master CGST+SGST
      // only if the line has no gstPct recorded.
      const lineGstPct = Number(it.gstPct ?? it.GstPct ?? NaN);
      const masterGstPct = master.cgstRate + master.sgstRate;
      const totalGSTRate = !supplierIsGstRegistered
        ? 0
        : Number.isFinite(lineGstPct)
          ? lineGstPct
          : masterGstPct;

      // Split the line's total GST rate between CGST/SGST using the master's
      // ratio when available (defaults to a 50/50 split).
      let cgstShare = 0.5,
        sgstShare = 0.5;
      if (masterGstPct > 0) {
        cgstShare = master.cgstRate / masterGstPct;
        sgstShare = master.sgstRate / masterGstPct;
      }

      const gstAmount = baseAmount * (totalGSTRate / 100);
      const cgstAmount = gstAmount * cgstShare;
      const sgstAmount = gstAmount * sgstShare;
      const inclGST = baseAmount + gstAmount;

      totalBase += baseAmount;
      totalCGST += cgstAmount;
      totalSGST += sgstAmount;
      totalInclGST += inclGST;

      return {
        itemId,
        itemName: it.itemName || it.ItemName || "",
        uom: it.uom || it.UOM || "",
        orderedQty: Number(it.orderedQty || 0),
        receivedQty,
        remainingQty: Number(it.remainingQty || 0),
        rate,
        totalAmountInclGST: Math.round(inclGST * 100) / 100,
        hsnCode: master.hsnCode,
        cgstRate: Math.round(totalGSTRate * cgstShare * 100) / 100,
        sgstRate: Math.round(totalGSTRate * sgstShare * 100) / 100,
        baseAmount: Math.round(baseAmount * 100) / 100,
        cgstAmount: Math.round(cgstAmount * 100) / 100,
        sgstAmount: Math.round(sgstAmount * 100) / 100,
        gstAmount: Math.round(gstAmount * 100) / 100,
      };
    });

    res.json({
      items,
      totals: {
        totalBase: Math.round(totalBase * 100) / 100,
        totalCGST: Math.round(totalCGST * 100) / 100,
        totalSGST: Math.round(totalSGST * 100) / 100,
        totalGST: Math.round((totalCGST + totalSGST) * 100) / 100,
        totalInclGST: Math.round(totalInclGST * 100) / 100,
      },
    });
  } catch (err) {
    console.error("GRN GST breakdown error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// -- GET /:id/posting -- preview the GRN journal entry (base, tax, cost centre, ledgers, posted status)
router.get("/:id/posting", async (req, res) => {
  const grnId = parseInt(req.params.id, 10);
  if (isNaN(grnId)) return res.status(400).json({ error: "Invalid GRN ID" });
  try {
    const pool = getPool();

    // GRN row + linked PO cost centre
    const grnRes = await pool.request().input("GRNID", sql.Int, grnId).query(`
      SELECT g.GRNID, g.GRNNo, g.GRNItems, g.POID,
             po.CompanyId, po.ProjectId, po.CostCenterId,
             cc.Name AS CostCenterName, cc.Code AS CostCenterCode
      FROM dbo.GoodsReceiptNotes g
      LEFT JOIN dbo.PurchaseOrders po ON po.PurchaseOrderID = g.POID
      LEFT JOIN dbo.CostCenter cc ON cc.CostCenterId = po.CostCenterId
      WHERE g.GRNID = @GRNID
    `);
    if (!grnRes.recordset.length) return res.status(404).json({ error: "GRN not found" });
    const grn = grnRes.recordset[0];

    // Compute base + tax totals (same algorithm as gst-breakdown)
    const rawItems = parseGRNItems(grn.GRNItems);
    const receivedItems = rawItems.filter((it) => {
      return Number(it.receivedQty || it.ReceivedQty || 0) > 0
        || Number(it.quantity || it.Quantity || 0) > 0
        || Number(it.totalAmount || 0) > 0;
    });

    // Per-item breakdown for the posting-preview tab — each item's own
    // base/GST contribution, not just the GRN-wide sum, so a reviewer can
    // see exactly what's being posted instead of one opaque lumped figure
    // per GL account.
    let totalBase = 0, totalGST = 0;
    const itemBreakdown = [];
    if (receivedItems.length > 0) {
      const itemIds = receivedItems.map((it) => String(it.itemId || it.ItemId || "").trim()).filter(Boolean);
      let masterMap = {};
      if (itemIds.length > 0) {
        const mReq = pool.request();
        const ph = itemIds.map((id, i) => { mReq.input(`iid${i}`, sql.NVarChar(100), id); return `@iid${i}`; }).join(",");
        const mRes = await mReq.query(`
          SELECT CONVERT(NVARCHAR(100), m.M_Id) AS M_Id, ISNULL(m.M_CGST,0) AS M_CGST, ISNULL(m.M_SGST,0) AS M_SGST,
                 m.M_Type, m.M_GLHeadId, gl.LHeadName AS GLHeadName, gl.LHeadCode AS GLHeadCode
          FROM dbo.Item_Master_Group m
          LEFT JOIN dbo.AccountHeadMaster gl ON gl.LHeadId = m.M_GLHeadId
          WHERE CONVERT(NVARCHAR(100), m.M_Id) IN (${ph})
        `);
        for (const row of mRes.recordset) masterMap[row.M_Id] = {
          cgstRate: parseFloat(row.M_CGST) || 0, sgstRate: parseFloat(row.M_SGST) || 0,
          isFixedAsset: row.M_Type === "Fixed Asset",
          glHeadId: row.M_GLHeadId ?? null, glHeadName: row.GLHeadName ?? null, glHeadCode: row.GLHeadCode ?? null,
        };
      }
      // Untagged Fixed Asset items fall back to the "Fixed Assets A/c"
      // capitalization ledger, not the generic "Purchase A/c" — otherwise a
      // fixed-asset purchase silently posts as an ordinary expense instead
      // of showing up under FIXED ASSETS in Trial Balance/Balance Sheet.
      // Mirrors postGRNApproval's (services/generalLedger.js) existing
      // fixed-asset handling, which the manual "Post to GL" route never had.
      const needsFixedAssetHead = Object.values(masterMap).some((m) => m.isFixedAsset && !m.glHeadId);
      let fixedAssetLed = null;
      if (needsFixedAssetHead) {
        const faRes = await pool.request().query(`SELECT TOP 1 LHeadId, LHeadName, LHeadCode FROM dbo.AccountHeadMaster WHERE LHeadType='GL' AND IsSystemGenerated=1 AND LHeadStatus=1 AND LHeadName = 'Fixed Assets A/c'`);
        fixedAssetLed = faRes.recordset[0] ?? null;
      }
      // Per-item Cost Centre — Cost Centre now lives on the PO's own line
      // item (migration 365), not the PO header, since one PO/GRN can mix
      // e.g. a fixed-asset item with a consumption item. Resolve each
      // received item's cost centre by matching ItemId back to the same
      // PO's PurchaseOrderItems row.
      let itemCostCentreMap = {};
      if (grn.POID && itemIds.length > 0) {
        const ccReq = pool.request().input("POID", sql.Int, grn.POID);
        const ph2 = itemIds.map((id, i) => { ccReq.input(`ccid${i}`, sql.NVarChar(100), id); return `@ccid${i}`; }).join(",");
        const ccRes = await ccReq.query(`
          SELECT CONVERT(NVARCHAR(100), poi.ItemId) AS ItemId, poi.CostCenterId, cc.Name AS CostCenterName, cc.Code AS CostCenterCode
          FROM dbo.PurchaseOrderItems poi
          LEFT JOIN dbo.CostCenter cc ON cc.CostCenterId = poi.CostCenterId
          WHERE poi.PurchaseOrderID = @POID AND CONVERT(NVARCHAR(100), poi.ItemId) IN (${ph2})
        `);
        for (const row of ccRes.recordset) {
          itemCostCentreMap[row.ItemId] = row.CostCenterId
            ? { id: row.CostCenterId, name: row.CostCenterName, code: row.CostCenterCode }
            : null;
        }
      }
      for (const it of receivedItems) {
        const itemId = String(it.itemId || it.ItemId || "");
        const receivedQty = Number(it.receivedQty || it.ReceivedQty || 0);
        const qty = Number(it.quantity || it.Quantity || receivedQty || 0);
        const rate = Number(it.rate || it.Rate || 0);
        const baseAmount = Number(it.totalAmount) > 0 ? Number(it.totalAmount) : rate * qty;
        const master = masterMap[itemId] || { cgstRate: 0, sgstRate: 0, isFixedAsset: false, glHeadId: null, glHeadName: null, glHeadCode: null };
        const lineGstPct = Number(it.gstPct ?? it.GstPct ?? NaN);
        const totalGSTRate = Number.isFinite(lineGstPct) ? lineGstPct : (master.cgstRate + master.sgstRate);
        const gstAmount = Math.round(baseAmount * (totalGSTRate / 100) * 100) / 100;
        totalBase += baseAmount;
        totalGST += gstAmount;
        // Effective posting account: the item's own tagged GL Account
        // (Item_Master_Group.M_GLHeadId) if set; otherwise "Fixed Assets
        // A/c" for untagged Fixed Asset items (capitalized, not expensed);
        // otherwise null, which falls back to the shared "Purchase A/c".
        const effGlHeadId = master.glHeadId ?? (master.isFixedAsset ? fixedAssetLed?.LHeadId ?? null : null);
        const effGlHeadName = master.glHeadName ?? (master.isFixedAsset ? fixedAssetLed?.LHeadName ?? null : null);
        const effGlHeadCode = master.glHeadCode ?? (master.isFixedAsset ? fixedAssetLed?.LHeadCode ?? null : null);
        itemBreakdown.push({
          itemId,
          itemName: it.itemName || it.ItemName || it.description || it.Description || "Item",
          uom: it.uom || it.UOM || it.uomName || null,
          qty,
          rate,
          baseAmount: Math.round(baseAmount * 100) / 100,
          gstAmount,
          costCentre: itemCostCentreMap[itemId] ?? null,
          glHeadId: effGlHeadId,
          glHeadName: effGlHeadName,
          glHeadCode: effGlHeadCode,
          // True only when the item itself was explicitly tagged with a GL
          // Account — false for the Fixed Assets A/c type-based fallback,
          // which replaces Purchase A/c outright rather than standing
          // alongside it (a fixed-asset purchase was never a Purchase A/c
          // candidate to begin with).
          glHeadIsExplicitTag: !!master.glHeadId,
        });
      }
    }

    // Cost-centre-wise money breakdown — same base+GST totals as above,
    // regrouped by each item's own cost centre instead of by item, so the
    // Posting tab can show e.g. "Fixed Asset: ₹X · Consumption: ₹Y" instead
    // of forcing the reviewer to add up items manually.
    const costCentreBreakdownMap = new Map();
    for (const row of itemBreakdown) {
      const key = row.costCentre?.id ?? "unassigned";
      const existing = costCentreBreakdownMap.get(key);
      if (existing) {
        existing.baseAmount += row.baseAmount;
        existing.gstAmount += row.gstAmount;
      } else {
        costCentreBreakdownMap.set(key, {
          costCentre: row.costCentre ?? null,
          baseAmount: row.baseAmount,
          gstAmount: row.gstAmount,
        });
      }
    }
    const costCentreBreakdown = [...costCentreBreakdownMap.values()].map((r) => ({
      ...r,
      baseAmount: Math.round(r.baseAmount * 100) / 100,
      gstAmount: Math.round(r.gstAmount * 100) / 100,
      totalAmount: Math.round((r.baseAmount + r.gstAmount) * 100) / 100,
    }));
    totalBase = Math.round(totalBase * 100) / 100;
    totalGST = Math.round(totalGST * 100) / 100;
    const totalInclGST = Math.round((totalBase + totalGST) * 100) / 100;

    // System-generated ledgers
    const ledRes = await pool.request().query(`
      SELECT LHeadId, LHeadName, LHeadCode FROM dbo.AccountHeadMaster
      WHERE LHeadType='GL' AND IsSystemGenerated=1 AND LHeadStatus=1
    `);
    const leds = ledRes.recordset;
    const findLed = (fn) => { const l = leds.find(fn); return l ? { id: l.LHeadId, name: l.LHeadName, code: l.LHeadCode } : null; };
    const purchaseLed   = findLed((l) => l.LHeadName.toLowerCase().includes("purchase"));
    const pgrnLed       = findLed((l) => l.LHeadName.toLowerCase().includes("pending"));
    const provisionalLed = findLed((l) => l.LHeadName.toLowerCase().includes("provisional") && l.LHeadName.toLowerCase().includes("credit"));

    // Check if already posted (GRNPosting source type in GL)
    const postedRes = await pool.request().input("SrcId", sql.Int, grnId).query(`
      SELECT TOP 1 EntryId, VoucherNo FROM dbo.GeneralLedgerEntry
      WHERE SourceType='GRNPosting' AND SourceId=@SrcId AND IsReversed=0
    `);
    const existingPost = postedRes.recordset[0];

    res.json({
      grnNo: grn.GRNNo,
      baseAmount: totalBase,
      taxAmount: totalGST,
      totalAmount: totalInclGST,
      items: itemBreakdown,
      // Legacy single flat cost centre (PO header) — kept for any old
      // caller, but the Posting tab now uses costCentreBreakdown / each
      // item's own costCentre instead of this.
      costCentre: grn.CostCenterName ? { id: grn.CostCenterId, name: grn.CostCenterName, code: grn.CostCenterCode } : null,
      costCentreBreakdown,
      accounts: { purchase: purchaseLed, pgrn: pgrnLed, provisional: provisionalLed },
      isPosted: !!existingPost,
      jvNo: existingPost?.VoucherNo ?? null,
      jvId: existingPost?.EntryId ?? null,
    });
  } catch (err) {
    console.error("GRN posting preview error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// -- POST /:id/post-to-gl -- create JV + post GRN journal entry to GL
router.post("/:id/post-to-gl", async (req, res) => {
  const grnId = parseInt(req.params.id, 10);
  if (isNaN(grnId)) return res.status(400).json({ error: "Invalid GRN ID" });
  const userEmail = req.user?.email || "system";
  try {
    const pool = getPool();
    const { lockNextDocNumber, resolveDocTypeId } = require("../utils/docNumberLock");

    // Fetch posting preview (reuse endpoint logic via internal call)
    const grnRes = await pool.request().input("GRNID", sql.Int, grnId).query(`
      SELECT g.GRNID, g.GRNNo, g.GRNDate, g.GRNItems, g.POID,
             po.CompanyId, po.ProjectId, po.CostCenterId
      FROM dbo.GoodsReceiptNotes g
      LEFT JOIN dbo.PurchaseOrders po ON po.PurchaseOrderID = g.POID
      WHERE g.GRNID = @GRNID
    `);
    if (!grnRes.recordset.length) return res.status(404).json({ error: "GRN not found" });
    const grn = grnRes.recordset[0];

    // Check if already posted
    const alreadyPosted = await pool.request().input("SrcId", sql.Int, grnId).query(`
      SELECT TOP 1 EntryId FROM dbo.GeneralLedgerEntry WHERE SourceType='GRNPosting' AND SourceId=@SrcId AND IsReversed=0
    `);
    if (alreadyPosted.recordset.length) return res.status(409).json({ error: "This GRN has already been posted to GL." });

    // This route (SourceType='GRNPosting') is the authoritative posting
    // path for a GRN — postGRNApproval (SourceType='GRN', fires
    // automatically on approval) independently guards against re-entry the
    // same way, but neither ever checked for the OTHER's posting, so a GRN
    // that auto-posted on approval and was later run through this manual
    // "Post to GL" action got double-posted under two different accounting
    // treatments (see migration 410's cleanup of the historical cases).
    // Reverse any stale GRN posting for this GRN before superseding it
    // here, so GRNPosting always wins going forward.
    const { reversePostingBySource } = require("../services/generalLedger");
    await reversePostingBySource(pool, "GRN", grnId);

    // Recompute totals — and each item's own Cost Centre (migration 365:
    // Cost Centre lives on the PO's line item now, not the PO header, since
    // one PO/GRN can mix e.g. a fixed-asset item with a consumption item).
    // Grouping the JV legs by cost centre AND by each item's own GL Account
    // (instead of one flat Purchase/PGRN pair for the whole GRN) is what
    // makes the Posting tab's breakdown actually true to what's posted in
    // GL. Shared with scripts/backfillGrnItemGlHeads.js so a retroactive
    // backfill can never drift from what a live posting produces.
    const { computeGrnPostingBuckets, buildGrnPostingLines } = require("../services/grnPosting");
    const { buckets: costCentreBuckets, totalBase, totalGST } = await computeGrnPostingBuckets(pool, sql, grn);

    if (totalBase <= 0) return res.status(400).json({ error: "GRN has no receivable amount to post." });

    // Get system ledger IDs
    const ledRes = await pool.request().query(`SELECT LHeadId, LHeadName FROM dbo.AccountHeadMaster WHERE LHeadType='GL' AND IsSystemGenerated=1 AND LHeadStatus=1`);
    const leds = ledRes.recordset;
    const findId = (fn) => leds.find(fn)?.LHeadId;
    const purchaseId   = findId((l)=>l.LHeadName.toLowerCase().includes("purchase"));
    const pgrnId       = findId((l)=>l.LHeadName.toLowerCase().includes("pending"));
    const provisionalId = findId((l)=>l.LHeadName.toLowerCase().includes("provisional")&&l.LHeadName.toLowerCase().includes("credit"));
    if (!purchaseId || !pgrnId || !provisionalId) return res.status(422).json({ error: "One or more required system ledgers (Purchase, PGRN, Provisional Credit) are not configured." });

    const lines = buildGrnPostingLines({ buckets: costCentreBuckets, grnNo: grn.GRNNo, purchaseId, pgrnId, provisionalId });

    // Voucher number only — GL posting is independent of the Journal
    // Voucher module. This used to ALSO insert a dbo.JournalVoucher header +
    // JournalVoucherLines row mirroring these exact legs, which meant every
    // GRN posting silently created a second, duplicate-looking JV that
    // (a) cluttered the Journal Voucher list with system-generated rows
    // indistinguishable from real user-entered ones, and (b) would have
    // double-posted the same accounting event a second time under
    // SourceType='JournalVoucher' if anything ever approved/posted it (a
    // GL-backfill script found exactly this). dbo.GeneralLedgerEntry below
    // (SourceType='GRNPosting') is the single, independent source of truth —
    // lockNextDocNumber still reserves a real doc number for the voucher
    // label shown to the user, it just no longer needs a JournalVoucher
    // table row to hang off.
    const dtId = await resolveDocTypeId(pool, sql, "JV").catch(() => null);
    const finalDocNo = dtId
      ? await lockNextDocNumber(pool, sql, {
          docTypeId: dtId,
          tableName: "JournalVoucher",
          docNoColumn: "JVNo",
          issuedBy: userEmail,
        }).catch(() => null)
      : null;

    // Post to GL using GRNPosting source type so we can detect it later
    const { postVoucher } = require("../services/generalLedger");
    await postVoucher(pool, {
      voucherNo: finalDocNo || `JV-GRN${grnId}`,
      // The GRN's own date, not the date it happened to get posted — same
      // fix as Invoice/Loan posting below.
      voucherDate: grn.GRNDate,
      sourceType: "GRNPosting",
      sourceId: grnId,
      companyId: grn.CompanyId ?? null,
      projectId: grn.ProjectId ?? null,
      costCenterId: grn.CostCenterId ?? null,
      createdBy: userEmail,
      legs: lines.map((l) => ({ lHeadId: l.LHeadId, debit: l.DebitAmount, credit: l.CreditAmount, narration: l.Narration, costCenterId: l.CostCenterId ?? null })),
    });

    await bumpCacheVersion("journal-voucher");
    res.json({ jvNo: finalDocNo, message: "GRN posted to GL successfully." });
  } catch (err) {
    console.error("GRN post-to-gl error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// -- GET /:id/pending-items --
// Returns items from a GRN that still have remainingQty > 0.
// These are items ordered on the linked PO but not yet fully received.
// Used to surface "pending items" directly on the GRN — replacing the old
// auto-draft expense booking approach.
router.get("/:id/pending-items", async (req, res) => {
  const grnId = parseInt(req.params.id, 10);
  if (isNaN(grnId)) return res.status(400).json({ error: "Invalid GRN ID" });

  try {
    const pool = getPool();

    const grnResult = await pool.request().input("GRNID", sql.Int, grnId)
      .query(`
        SELECT
          grn.GRNID, grn.GRNNo, grn.DocNo, grn.GRNDate,
          grn.GRNItems, grn.SupplierID, grn.POID,
          s.LHeadName AS SupplierName,
          p.PurchaseOrderNo, p.TotalAmount AS POTotal,
          p.CompanyId, p.ProjectId,
          ISNULL((
            SELECT SUM(g2.TotalAmount)
            FROM dbo.GoodsReceiptNotes g2
            WHERE g2.POID = grn.POID
              AND g2.Status != 'Rejected'
          ), 0) AS POTotalReceived
        FROM dbo.GoodsReceiptNotes grn
        LEFT JOIN dbo.AccountHeadMaster s ON s.LHeadId = grn.SupplierID
        LEFT JOIN dbo.PurchaseOrders p ON p.PurchaseOrderID = grn.POID
        WHERE grn.GRNID = @GRNID
      `);

    if (!grnResult.recordset.length)
      return res.status(404).json({ error: "GRN not found" });

    const row = grnResult.recordset[0];
    const allItems = parseGRNItems(row.GRNItems);

    const pendingItems = allItems
      .filter((it) => Number(it.remainingQty || 0) > 0)
      .map((it) => ({
        itemId: it.itemId || it.ItemId || null,
        itemName: it.itemName || it.ItemName || "",
        uom: it.uom || it.UOM || "",
        orderedQty: Number(it.orderedQty || 0),
        receivedQty: Number(it.receivedQty || it.ReceivedQty || 0),
        remainingQty: Number(it.remainingQty || 0),
        rate: Number(it.rate || it.Rate || 0),
        pendingAmount:
          Number(it.remainingQty || 0) * Number(it.rate || it.Rate || 0),
      }));

    // Use PO's stored total (incl. GST) minus all GRN receipts against it
    // as the true pending value — more accurate than summing remainingQty * rate
    // which omits GST and any rate amendments made after GRN entry.
    const poTotal = Number(row.POTotal || 0);
    const poTotalReceived = Number(row.POTotalReceived || 0);
    const totalPendingAmount =
      poTotal > 0
        ? Math.max(0, poTotal - poTotalReceived)
        : pendingItems.reduce((s, i) => s + i.pendingAmount, 0);

    // Other GRNs for the same PO (partial receipts — excludes this GRN and rejected ones)
    let partialGRNs = [];
    if (row.POID) {
      const otherGRNsResult = await pool.request()
        .input("POID", sql.Int, row.POID)
        .input("GRNID", sql.Int, grnId)
        .query(`
          SELECT grn.GRNID, grn.GRNNo, grn.DocNo, grn.GRNDate, grn.Status,
                 grn.TotalAmount, grn.GRNItems
          FROM dbo.GoodsReceiptNotes grn
          WHERE grn.POID = @POID
            AND grn.GRNID != @GRNID
            AND grn.Status != 'Rejected'
          ORDER BY grn.GRNDate DESC
        `);
      partialGRNs = otherGRNsResult.recordset.map((g) => {
        const items = parseGRNItems(g.GRNItems);
        return {
          grnId: g.GRNID,
          grnNo: g.GRNNo || g.DocNo,
          grnDate: g.GRNDate,
          status: g.Status,
          totalAmount: Number(g.TotalAmount || 0),
          itemCount: items.length,
        };
      });
    }

    res.json({
      grnId: row.GRNID,
      grnNo: row.GRNNo || row.DocNo,
      supplierName: row.SupplierName || null,
      poId: row.POID ?? null,
      poNo: row.PurchaseOrderNo || null,
      pendingItems,
      totalPendingAmount: Math.round(totalPendingAmount * 100) / 100,
      hasPending: pendingItems.length > 0,
      partialGRNs,
    });
  } catch (err) {
    console.error("GET pending-items error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /from-transfer/:transferId ──────────────────────────────────────────
// Create a GRN from a Stock Transfer document.
//
// Flow:
//   1. Fetch the StockTransfer by ID (validate it exists & is Completed).
//   2. Map TransferItems → GRNItems (receivedQty = transferred qty).
//   3. Target godown = ToGodownID of the transfer (stock already landed there).
//   4. Lock a GRN doc-number using the standard "GRN" prefix (same series as all GRNs).
//   5. Insert GoodsReceiptNotes row (no POID / SupplierID required).
//   6. Insert StockLedger IN entries (credit the destination godown).
//   7. Store SourceTransferID + SourceTransferDocNo for traceability.
//
// The caller may pass { remarks, supplierId } in the request body to optionally
// attach a supplier and free-text note.  All other fields are derived from the
// transfer.
router.post(
  "/from-transfer/:transferId",
  requirePageRight("grn-master", "create"),
  async (req, res) => {
    const transferId = parseInt(req.params.transferId, 10);
    if (isNaN(transferId)) {
      return res.status(400).json({ error: "Invalid transferId" });
    }

    const pool = getPool();

    // ── 1. Fetch transfer ──────────────────────────────────────────────────────
    let transfer;
    try {
      const trResult = await pool
        .request()
        .input("TransferID", sql.Int, transferId).query(`
        SELECT
          st.TransferID, st.DocNo, st.TransferDate,
          st.FromGodownID, fg.GodownName AS FromGodownName,
          st.ToGodownID,   tg.GodownName AS ToGodownName, tg.ProjectID AS ToProjectId,
          st.TransferItems, st.Status
        FROM dbo.StockTransfers st
        JOIN dbo.Godowns fg ON fg.GodownID = st.FromGodownID
        JOIN dbo.Godowns tg ON tg.GodownID = st.ToGodownID
        WHERE st.TransferID = @TransferID
      `);

      if (!trResult.recordset.length) {
        return res.status(404).json({ error: "Stock Transfer not found" });
      }

      transfer = trResult.recordset[0];

      // Project access: the receiving godown's project must be one of the user's.
      if (req.projectScope && !projectAllowed(req.projectScope, transfer.ToProjectId)) {
        return res.status(403).json({ error: "You don't have access to this project." });
      }

      // Parse TransferItems JSON
      if (
        typeof transfer.TransferItems === "string" &&
        transfer.TransferItems.trim()
      ) {
        transfer.TransferItems = JSON.parse(transfer.TransferItems);
      }
      if (
        !Array.isArray(transfer.TransferItems) ||
        !transfer.TransferItems.length
      ) {
        return res.status(400).json({ error: "This transfer has no items to receive." });
      }
    } catch (err) {
      console.error("[grns] from-transfer fetch error:", err.message);
      return res.status(500).json({ error: err.message });
    }

    // ── 2. Check for duplicate GRN (idempotency guard) ──────────────────────
    const dupCheck = await pool
      .request()
      .input("SourceTransferID", sql.Int, transferId)
      .query(
        "SELECT GRNID, GRNNo FROM dbo.GoodsReceiptNotes WHERE SourceTransferID = @SourceTransferID AND Status != 'Rejected'",
      );
    if (dupCheck.recordset.length > 0) {
      const existing = dupCheck.recordset[0];
      return res.status(409).json({
        error: `A GRN (${existing.GRNNo}) already exists for this transfer`,
        existingGrnId: existing.GRNID,
        existingGrnNo: existing.GRNNo,
      });
    }

    const { remarks = null, supplierId = null } = req.body || {};
    const grnDate = transfer.TransferDate
      ? transfer.TransferDate.toISOString
        ? transfer.TransferDate.toISOString().slice(0, 10)
        : String(transfer.TransferDate).slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    // ── 3. Map TransferItems → GRNItems ────────────────────────────────────────
    const grnItems = transfer.TransferItems.map((item) => ({
      itemId: String(item.itemId),
      itemName: item.itemName || item.itemId,
      orderedQty: Number(item.qty),
      receivedQty: Number(item.qty),
      remainingQty: 0,
      uom: item.uom || "",
      rate: Number(item.rate || 0),
      quantity: Number(item.qty),
      totalAmount: Number(item.rate || 0) * Number(item.qty),
      gstPct: 0,
      gstAmount: 0,
    }));

    const transaction = pool.transaction();
    try {
      await transaction.begin();

      // ── 4. Lock doc number using the standard "GRN" prefix ───────────────────
      // Transfer GRNs share the same GRN-YYYY-NNNNN number series as all other
      // GRNs. The source transfer is tracked via SourceTransferDocNo (Ref Doc).
      const resolvedDocTypeId = await resolveDocTypeId(pool, sql, "GRN");

      const finalDocNo = await lockNextDocNumber(pool, sql, {
        docTypeId: resolvedDocTypeId,
        finYear: null,
        tableName: "GoodsReceiptNotes",
        docNoColumn: "DocNo",
        issuedBy: req.user?.email || req.user?.name || null,
        parentDocNo: transfer.DocNo,
        rootExBDocNo: null,
      });

      const parts = (finalDocNo || "").split("-");
      const docYear =
        parts.length >= 2
          ? parseInt(parts[parts.length - 2], 10) || null
          : null;
      const docSerial =
        parts.length >= 1
          ? parseInt(parts[parts.length - 1], 10) || null
          : null;

      // ── 5. Insert GoodsReceiptNotes ────────────────────────────────────────
      const grnResult = await transaction
        .request()
        .input("GRNNo", sql.NVarChar(50), finalDocNo)
        .input("GRNDate", sql.Date, grnDate)
        .input(
          "SupplierID",
          sql.Int,
          supplierId ? parseInt(supplierId, 10) : null,
        )
        .input("POID", sql.Int, null)
        .input("GRNItems", sql.NVarChar(sql.MAX), JSON.stringify(grnItems))
        .input("Status", sql.NVarChar(50), "Draft")
        .input(
          "Remarks",
          sql.NVarChar(sql.MAX),
          remarks || `Auto-generated from Stock Transfer ${transfer.DocNo}`,
        )
        .input("DocTypeId", sql.Int, resolvedDocTypeId || null)
        .input("DocNo", sql.NVarChar(100), finalDocNo)
        .input("DocYear", sql.SmallInt, docYear)
        .input("DocSerial", sql.Int, docSerial)
        .input("ParentDocNo", sql.NVarChar(100), transfer.DocNo)
        .input("RootExBDocNo", sql.NVarChar(100), null)
        .input("TotalAmount", sql.Decimal(18, 2), computeGRNTotal(grnItems))
        .input("GodownID", sql.Int, parseInt(transfer.ToGodownID, 10))
        .input("SourceTransferID", sql.Int, transferId)
        .input("SourceTransferDocNo", sql.NVarChar(100), transfer.DocNo)
        .input("CreatedDate", sql.DateTime2, new Date()).query(`
        INSERT INTO dbo.GoodsReceiptNotes
          (GRNNo, GRNDate, SupplierID, POID, GRNItems, Status, Remarks,
           DocTypeId, DocNo, DocYear, DocSerial, ParentDocNo, RootExBDocNo,
           TotalAmount, GodownID, SourceTransferID, SourceTransferDocNo, CreatedDate)
        OUTPUT INSERTED.GRNID
        VALUES
          (@GRNNo, @GRNDate, @SupplierID, @POID, @GRNItems, @Status, @Remarks,
           @DocTypeId, @DocNo, @DocYear, @DocSerial, @ParentDocNo, @RootExBDocNo,
           @TotalAmount, @GodownID, @SourceTransferID, @SourceTransferDocNo, @CreatedDate)
      `);

      const grnId = grnResult.recordset[0].GRNID;

      // Stock is credited on approval (postGRNApproval), not here — this
      // GRN still starts Draft and gets auto-submitted to Pending below,
      // same as any other GRN; it isn't exempt from being vetted just
      // because it originated from a transfer.
      await transaction.commit();

      // Back-patch the doc number reservation record with the real GRNID
      await backPatchRecordId(
        pool,
        sql,
        finalDocNo,
        "GoodsReceiptNotes",
        grnId,
      );

      // Auto-submit: Draft → Pending
      try {
        const { transition } = require("../services/approvalService");
        await transition(
          "goods-receipt",
          grnId,
          "Pending",
          req.user?.email,
          req.user?.role,
        );
      } catch (submitErr) {
        console.warn(
          "[grns] from-transfer auto-submit failed (non-fatal):",
          submitErr.message,
        );
      }

      await bumpCacheVersion("grns");
      await bumpCacheVersion("stock-ledger");

      return res.status(201).json({
        message: `GRN created from transfer ${transfer.DocNo}`,
        grnId,
        grnNo: finalDocNo,
        docNo: finalDocNo,
        sourceTransferDocNo: transfer.DocNo,
        toGodownName: transfer.ToGodownName,
      });
    } catch (err) {
      await transaction.rollback().catch(() => {});
      console.error("[grns] from-transfer create error:", err.message);
      return res.status(500).json({
        error: "Failed to create GRN from transfer",
        message: err.message,
      });
    }
  },
);

// ─── GET /by-transfer/:transferId ─────────────────────────────────────────────
// Returns all GRNs linked to a specific stock transfer (for UI badge/check).
router.get("/by-transfer/:transferId", async (req, res) => {
  const transferId = parseInt(req.params.transferId, 10);
  if (isNaN(transferId)) {
    return res.status(400).json({ error: "Invalid transferId" });
  }
  try {
    const pool = getPool();
    const result = await pool
      .request()
      .input("SourceTransferID", sql.Int, transferId).query(`
        SELECT GRNID, GRNNo, DocNo, GRNDate, Status, TotalAmount, SourceTransferDocNo
        FROM dbo.GoodsReceiptNotes
        WHERE SourceTransferID = @SourceTransferID
        ORDER BY CreatedDate DESC
      `);
    return res.json(result.recordset);
  } catch (err) {
    console.error("[grns] by-transfer error:", err.message);
    return res.status(500).json({ error: err.message });
  }
});

// ── GET /by-vehicle-in-out/:id ────────────────────────────────────────
// Returns the (at most one) active GRN linked to a specific Vehicle
// In/Out document — lets the VehicleInOut UI show a "GRN Created" badge
// with a link, and lets GRN.tsx re-check before letting a user pick an
// already-consumed Vehicle In/Out record.
router.get("/by-vehicle-in-out/:id", async (req, res) => {
  const vehicleInOutId = parseInt(req.params.id, 10);
  if (isNaN(vehicleInOutId)) {
    return res.status(400).json({ error: "Invalid vehicle in/out id" });
  }
  try {
    const pool = getPool();
    const result = await pool
      .request()
      .input("VehicleInOutID", sql.Int, vehicleInOutId).query(`
        SELECT GRNID, GRNNo, DocNo, GRNDate, Status, TotalAmount, POID
        FROM dbo.GoodsReceiptNotes
        WHERE VehicleInOutID = @VehicleInOutID AND Status <> 'Rejected'
        ORDER BY CreatedDate DESC
      `);
    return res.json(result.recordset[0] || null);
  } catch (err) {
    console.error("[grns] by-vehicle-in-out error:", err.message);
    return res.status(500).json({ error: err.message });
  }
});

// ─── GRN Attachments ──────────────────────────────────────────────────────────
// Mirrors the Vehicle In/Out attachment pattern: files stored as binary in
// the DB (not disk), uploaded while the form is still being filled out
// (GRNID = NULL), then linked to the GRN once it's actually saved.

let _grnAttachTableExists = null;
async function grnAttachTableExists(pool) {
  if (_grnAttachTableExists !== null) return _grnAttachTableExists;
  const r = await pool
    .request()
    .query(
      "SELECT 1 AS f FROM sys.tables WHERE object_id = OBJECT_ID('dbo.GRNAttachments')",
    );
  _grnAttachTableExists = !!r.recordset[0];
  return _grnAttachTableExists;
}

async function linkGRNAttachments(pool, grnId, attachmentIds) {
  if (!attachmentIds.length) return;
  if (!(await grnAttachTableExists(pool))) return;
  for (const attachId of attachmentIds) {
    await pool
      .request()
      .input("AttachmentId", sql.Int, attachId)
      .input("GRNID", sql.Int, grnId).query(`
        UPDATE dbo.GRNAttachments
        SET GRNID = @GRNID
        WHERE AttachmentId = @AttachmentId AND GRNID IS NULL
      `);
  }
}

function parseIdList(raw) {
  if (Array.isArray(raw))
    return raw.map((n) => parseInt(n, 10)).filter((n) => !isNaN(n));
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed))
        return parsed.map((n) => parseInt(n, 10)).filter((n) => !isNaN(n));
    } catch {
      return [];
    }
  }
  return [];
}

// ── POST /upload — GRN attachments (stored in DB, not disk) ──────────────────
// Accepts multiple files at once (images, videos, documents, etc).
router.post(
  "/upload",
  requirePageRight("grn-master", "edit"),
  upload.array("file", 20),
  async (req, res) => {
    const userEmail = req.user?.email;
    if (!userEmail)
      return res.status(401).json({ error: "User context missing" });

    const files = req.files;
    if (!files || files.length === 0)
      return res.status(400).json({ error: "No file uploaded" });

    try {
      const pool = getPool();
      if (!(await grnAttachTableExists(pool)))
        return res
          .status(503)
          .json({
            error:
              "GRN attachments not yet available. Please run pending database migrations.",
          });
      const results = [];

      for (const file of files) {
        const insertResult = await pool
          .request()
          .input("FileName", sql.NVarChar(255), file.originalname)
          .input("MimeType", sql.NVarChar(100), file.mimetype)
          .input("FileSize", sql.Int, file.size)
          .input("FileData", sql.VarBinary(sql.MAX), file.buffer)
          .input("UploadedBy", sql.NVarChar(150), userEmail).query(`
            INSERT INTO dbo.GRNAttachments
              (GRNID, FileName, MimeType, FileSize, FileData, UploadedBy)
            OUTPUT INSERTED.AttachmentId
            VALUES
              (NULL, @FileName, @MimeType, @FileSize, @FileData, @UploadedBy)
          `);

        const attachId = insertResult.recordset[0].AttachmentId;
        results.push({
          id: attachId,
          filename: file.originalname,
          mimeType: file.mimetype,
          size: file.size,
          url: `/api/grns/attachment/${attachId}`,
        });
      }

      res.json({
        success: true,
        attachments: results,
        ids: results.map((r) => r.id),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  },
);

// ── GET /attachment/:attachId — stream binary from DB ─────────────────────────
router.get("/attachment/:attachId", async (req, res) => {
  try {
    const attachId = parseInt(req.params.attachId, 10);
    if (isNaN(attachId))
      return res.status(400).json({ error: "Invalid attachment id" });

    const pool = getPool();
    if (!(await grnAttachTableExists(pool)))
      return res.status(404).json({ error: "Attachment not found" });
    const result = await pool.request().input("AttachmentId", sql.Int, attachId)
      .query(`
        SELECT AttachmentId, FileName, MimeType, FileData
        FROM dbo.GRNAttachments
        WHERE AttachmentId = @AttachmentId
      `);

    if (!result.recordset.length)
      return res.status(404).json({ error: "Attachment not found" });

    const attachment = result.recordset[0];
    res.setHeader("Content-Type", attachment.MimeType);
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${encodeURIComponent(attachment.FileName)}"`,
    );
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.send(attachment.FileData);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /attachment/:attachId — remove a single attachment ────────────────
router.delete(
  "/attachment/:attachId",
  requirePageRight("grn-master", "delete"),
  async (req, res) => {
    try {
      const attachId = parseInt(req.params.attachId, 10);
      if (isNaN(attachId))
        return res.status(400).json({ error: "Invalid attachment id" });

      const pool = getPool();
      const result = await pool
        .request()
        .input("AttachmentId", sql.Int, attachId)
        .query(
          `DELETE FROM dbo.GRNAttachments WHERE AttachmentId = @AttachmentId`,
        );

      if (result.rowsAffected[0] === 0)
        return res.status(404).json({ error: "Attachment not found" });

      await bumpCacheVersion("grns");
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  },
);

module.exports = router;
module.exports.createGRNInternal = createGRNInternal;
module.exports.syncPOItemReceivedQty = syncPOItemReceivedQty;