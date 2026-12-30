"use strict";

/**
 * backend/routes/quotations.js
 *
 * Quotation (QT) routes — RFQ sent to one or more suppliers against a tagged
 * Material Request, plus the L1 Price Comparative Chart data feed and the
 * PO prefill handoff once a winning supplier is picked.
 *
 * Document numbering:  QT-YYYY-NNNNN  (see backend/utils/docNumberLock.js)
 *
 * Tables touched:
 *   dbo.Quotations              — header (company, project, fin year, source MR, dates)
 *   dbo.QuotationItems          — line items (item, uom, qty) — copied from the tagged MR
 *   dbo.QuotationSuppliers      — suppliers tagged/invited to quote
 *   dbo.QuotationSupplierPrices — each supplier's per-item Rate/SupplyDate/Quality response
 *
 * Status flow: Draft → Sent → PartiallyQuoted → Quoted → Closed
 */

const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const rateLimit = require("../middleware/rateLimiter");
router.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 200, validate: false }));
const { getPool, sql } = require("../db");
const { projectPredicate, projectParamGuard, assertProjectAllowed } = require("../services/projectScope");

// Any :id route — refuse a Quotation whose project is outside the user's scope.
router.param("id", projectParamGuard("SELECT ProjectId FROM dbo.Quotations WHERE QuotationId = @id"));
const authenticateToken = require("../middleware/auth");
const { makeColumnProbe } = require("../services/columnProbe");
// Each tagged supplier's own payment term (migration 583); the code keeps working before it is run.
const hasSupplierTerm = makeColumnProbe("dbo.QuotationSuppliers", "PaymentTermId");
const termCols = (on) => on
  ? "qs.PaymentTermId, pt.Description AS PaymentTermName, pt.Days AS PaymentTermDays"
  : "CAST(NULL AS INT) AS PaymentTermId, CAST(NULL AS NVARCHAR(500)) AS PaymentTermName, CAST(NULL AS INT) AS PaymentTermDays";
const termJoin = (on) => (on ? "LEFT JOIN dbo.VendorPaymentTerm pt ON pt.PaymentTermId = qs.PaymentTermId" : "");
const { requirePageRight } = require("../middleware/requirePageRight");
const {
  lockNextDocNumber,
  backPatchRecordId,
  resolveDocTypeId,
} = require("../utils/docNumberLock");

const requireUser = (req, res) => {
  const name = req.user?.name || req.user?.email;
  if (!name) {
    res.status(401).json({ error: "User context missing" });
    return null;
  }
  return name;
};

// ── GET / (list) ───────────────────────────────────────────────────────────────
router.get("/", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const request = pool.request();
    const conditions = ["1=1"];
    if (req.projectScope) conditions.push(projectPredicate(req.projectScope, "q.ProjectId", "").trim());

    if (req.query.companyId) {
      conditions.push("q.CompanyId = @companyId");
      request.input("companyId", sql.Int, parseInt(req.query.companyId, 10));
    }
    if (req.query.projectId) {
      conditions.push("q.ProjectId = @projectId");
      request.input("projectId", sql.Int, parseInt(req.query.projectId, 10));
    }
    if (req.query.finYearId) {
      conditions.push("q.FinYearId = @finYearId");
      request.input("finYearId", sql.Int, parseInt(req.query.finYearId, 10));
    }
    if (req.query.status) {
      conditions.push("q.Status = @status");
      request.input("status", sql.NVarChar(30), req.query.status);
    }

    const result = await request.query(`
      SELECT
        q.QuotationId, q.DocNo, q.Status, q.DocDate, q.DueDate,
        q.CompanyId, q.ProjectId, q.FinYearId, q.SourceMRId, q.SourceMRDocNo,
        q.Remarks, q.CreatedBy, q.CreatedAt,
        ec.name  AS CompanyName,
        ep.name  AS ProjectName,
        fy.FName AS FinYearName,
        (SELECT COUNT(*) FROM dbo.QuotationItems qi WHERE qi.QuotationId = q.QuotationId) AS ItemCount,
        (SELECT COUNT(*) FROM dbo.QuotationSuppliers qs WHERE qs.QuotationId = q.QuotationId) AS SupplierCount,
        (SELECT COUNT(*) FROM dbo.QuotationSuppliers qs WHERE qs.QuotationId = q.QuotationId AND qs.Status = 'Submitted') AS SubmittedCount
      FROM       dbo.Quotations q
      LEFT JOIN  dbo.enterprise ec ON ec.id  = q.CompanyId
      LEFT JOIN  dbo.enterprise ep ON ep.id  = q.ProjectId
      LEFT JOIN  dbo.FinYear    fy ON fy.FId = q.FinYearId
      WHERE ${conditions.join(" AND ")}
      ORDER BY q.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /:id ───────────────────────────────────────────────────────────────────
router.get("/:id", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const hdr = await pool.request().input("id", sql.Int, id).query(`
      SELECT q.*, ec.name AS CompanyName, ep.name AS ProjectName, fy.FName AS FinYearName
      FROM   dbo.Quotations q
      LEFT JOIN dbo.enterprise ec ON ec.id  = q.CompanyId
      LEFT JOIN dbo.enterprise ep ON ep.id  = q.ProjectId
      LEFT JOIN dbo.FinYear    fy ON fy.FId = q.FinYearId
      WHERE q.QuotationId = @id
    `);
    if (!hdr.recordset.length) return res.status(404).json({ error: "Not found" });

    const items = await pool.request().input("id", sql.Int, id).query(`
      SELECT qi.*, u.UOMName, u.Symbol AS UOMSymbol
      FROM   dbo.QuotationItems qi
      LEFT JOIN dbo.UOMMaster u ON u.UOMCode = qi.UOMCode
      WHERE  qi.QuotationId = @id
      ORDER  BY qi.QuotationItemId
    `);

    const withTerm = await hasSupplierTerm(pool);
    const suppliers = await pool.request().input("id", sql.Int, id).query(`
      SELECT qs.Id, qs.SupplierLHeadId, qs.Status, qs.InvitedAt,
             ISNULL(ah.DisplayName, ah.LHeadName) AS SupplierName, ${termCols(withTerm)}
      FROM   dbo.QuotationSuppliers qs
      LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = qs.SupplierLHeadId
      ${termJoin(withTerm)}
      WHERE  qs.QuotationId = @id
      ORDER  BY SupplierName
    `);

    const prices = await pool.request().input("id", sql.Int, id).query(`
      SELECT QuotationItemId, SupplierLHeadId, Rate, SupplyDate, Quality, SubmittedAt, EnteredBy
      FROM   dbo.QuotationSupplierPrices
      WHERE  QuotationId = @id
    `);

    // Item photos a supplier sent, per item (migration 797) — the list only; the image comes from /photos/:photoId.
    let photos = [];
    try {
      photos = (await pool.request().input("id", sql.Int, id).query(`
        SELECT Id, SupplierLHeadId, QuotationItemId, FileName, MimeType, SizeBytes, UploadedBy, UploadedAt
        FROM dbo.QuotationPricePhoto WHERE QuotationId = @id ORDER BY Id`)).recordset;
    } catch (e) {
      if (e.number !== 208) throw e; // migration 797 not run yet
    }

    res.json({
      ...hdr.recordset[0],
      items: items.recordset,
      suppliers: suppliers.recordset,
      prices: prices.recordset,
      photos,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST / ─────────────────────────────────────────────────────────────────────
router.post("/", authenticateToken, requirePageRight("quotation", "create"), async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!assertProjectAllowed(req, res, req.body?.ProjectId)) return;

  try {
    const pool = getPool();
    const {
      CompanyId,
      ProjectId,
      FinYearId,
      SourceMRId,
      SourceMRDocNo,
      DocDate,
      DueDate,
      Remarks,
      TermsConditionIds,
      items = [],
      supplierLHeadIds = [],
    } = req.body;

    if (!items.length)
      return res.status(400).json({ error: "Add at least one item." });

    let dtId = null;
    try {
      dtId = await resolveDocTypeId(pool, sql, "QT");
    } catch {
      /* no QT doc type configured — proceed without numbering */
    }
    let lockedDocNo = null;
    if (dtId) {
      try {
        lockedDocNo = await lockNextDocNumber(pool, sql, {
          docTypeId: dtId,
          tableName: "Quotations",
          docNoColumn: "DocNo",
          issuedBy: user,
        });
      } catch {
        lockedDocNo = null;
      }
    }

    // Header + items + tagged suppliers must be one atomic unit — previously
    // each ran on the plain pool (auto-committing individually), so a
    // failure partway through either loop left a Quotations header
    // permanently committed with only some of its intended items/suppliers,
    // and no rollback to clean it up. Same bug class found and fixed in
    // materialRequests.js.
    const tx = pool.transaction();
    await tx.begin();
    let newId;
    try {
      const insertHdr = await tx
        .request()
        .input("CompanyId", sql.Int, CompanyId || null)
        .input("ProjectId", sql.Int, ProjectId || null)
        .input("FinYearId", sql.Int, FinYearId || null)
        .input("SourceMRId", sql.Int, SourceMRId || null)
        .input("SourceMRDocNo", sql.NVarChar(100), SourceMRDocNo || null)
        .input("DocDate", sql.Date, DocDate || new Date())
        .input("DueDate", sql.Date, DueDate || null)
        .input("Remarks", sql.NVarChar(sql.MAX), Remarks || null)
        .input("TermsConditionIds", sql.NVarChar(sql.MAX), TermsConditionIds ? JSON.stringify(TermsConditionIds) : null)
        .input("DocTypeId", sql.Int, dtId || null)
        .input("DocNo", sql.NVarChar(100), lockedDocNo || null)
        .input("CreatedBy", sql.NVarChar(200), user).query(`
          INSERT INTO dbo.Quotations
            (CompanyId, ProjectId, FinYearId, SourceMRId, SourceMRDocNo,
             DocDate, DueDate, Remarks, TermsConditionIds, Status, DocTypeId, DocNo, CreatedBy, UpdatedBy)
          OUTPUT INSERTED.QuotationId
          VALUES (@CompanyId, @ProjectId, @FinYearId, @SourceMRId, @SourceMRDocNo,
                  @DocDate, @DueDate, @Remarks, @TermsConditionIds, 'Draft', @DocTypeId, @DocNo, @CreatedBy, @CreatedBy)
        `);

      newId = insertHdr.recordset[0].QuotationId;

      for (const item of items) {
        await tx
          .request()
          .input("QuotationId", sql.Int, newId)
          .input("MRItemId", sql.Int, item.MRItemId || null)
          .input("ItemId", sql.NVarChar(50), String(item.ItemId))
          .input("ItemName", sql.NVarChar(200), item.ItemName || null)
          .input("UOMCode", sql.NVarChar(20), item.UOMCode || null)
          .input("Quantity", sql.Decimal(18, 4), parseFloat(item.Quantity) || 0)
          .input("Remarks", sql.NVarChar(sql.MAX), item.Remarks || null).query(`
            INSERT INTO dbo.QuotationItems (QuotationId, MRItemId, ItemId, ItemName, UOMCode, Quantity, Remarks)
            VALUES (@QuotationId, @MRItemId, @ItemId, @ItemName, @UOMCode, @Quantity, @Remarks)
          `);
      }

      for (const lheadId of supplierLHeadIds) {
        await tx
          .request()
          .input("QuotationId", sql.Int, newId)
          .input("SupplierLHeadId", sql.Int, parseInt(lheadId, 10)).query(`
            INSERT INTO dbo.QuotationSuppliers (QuotationId, SupplierLHeadId)
            VALUES (@QuotationId, @SupplierLHeadId)
          `);
      }

      await tx.commit();
    } catch (txErr) {
      try {
        await tx.rollback();
      } catch {
        /* best-effort — original error is what propagates */
      }
      throw txErr;
    }

    // Best-effort, after commit — matching materialRequests.js's convention:
    // a failure here shouldn't roll back an already-successful quotation.
    if (lockedDocNo) {
      await backPatchRecordId(pool, sql, lockedDocNo, "Quotations", newId);
    }

    const created = await pool
      .request()
      .input("id", sql.Int, newId)
      .query("SELECT DocNo, Status FROM dbo.Quotations WHERE QuotationId = @id");

    res.status(201).json({
      QuotationId: newId,
      DocNo: created.recordset[0]?.DocNo,
      Status: created.recordset[0]?.Status,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /:id ───────────────────────────────────────────────────────────────────
router.put("/:id", authenticateToken, requirePageRight("quotation", "edit"), async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!assertProjectAllowed(req, res, req.body?.ProjectId)) return;

  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const statusCheck = await pool
      .request()
      .input("id", sql.Int, id)
      .query("SELECT Status FROM dbo.Quotations WHERE QuotationId=@id");
    if (!statusCheck.recordset.length) return res.status(404).json({ error: "Not found" });
    if (statusCheck.recordset[0].Status !== "Draft")
      return res.status(409).json({
        error: `Cannot edit a Quotation with status "${statusCheck.recordset[0].Status}". Only Draft quotations can be edited.`,
      });

    const {
      CompanyId,
      ProjectId,
      FinYearId,
      SourceMRId,
      SourceMRDocNo,
      DocDate,
      DueDate,
      Remarks,
      TermsConditionIds,
      items = [],
    } = req.body;

    // Header update + item replacement must be one atomic unit — the item
    // replacement DELETEs all existing items before re-inserting the new
    // set, so a failure partway through the insert loop used to leave the
    // quotation with neither its old nor its complete new items. Same bug
    // class found and fixed in materialRequests.js.
    const tx = pool.transaction();
    await tx.begin();
    try {
      const updateResult = await tx
        .request()
        .input("id", sql.Int, id)
        .input("CompanyId", sql.Int, CompanyId || null)
        .input("ProjectId", sql.Int, ProjectId || null)
        .input("FinYearId", sql.Int, FinYearId || null)
        .input("SourceMRId", sql.Int, SourceMRId || null)
        .input("SourceMRDocNo", sql.NVarChar(100), SourceMRDocNo || null)
        .input("DocDate", sql.Date, DocDate || new Date())
        .input("DueDate", sql.Date, DueDate || null)
        .input("Remarks", sql.NVarChar(sql.MAX), Remarks || null)
        .input("TermsConditionIds", sql.NVarChar(sql.MAX), TermsConditionIds ? JSON.stringify(TermsConditionIds) : null)
        .input("UpdatedBy", sql.NVarChar(200), user).query(`
          UPDATE dbo.Quotations
          SET CompanyId=@CompanyId, ProjectId=@ProjectId, FinYearId=@FinYearId,
              SourceMRId=@SourceMRId, SourceMRDocNo=@SourceMRDocNo,
              DocDate=@DocDate, DueDate=@DueDate, Remarks=@Remarks,
              TermsConditionIds=@TermsConditionIds,
              UpdatedBy=@UpdatedBy, UpdatedAt=SYSDATETIME()
          WHERE QuotationId=@id AND Status='Draft'
        `);

      // Race-condition guard: if another request approved/sent this
      // quotation between our status check and the UPDATE, rowsAffected
      // will be 0.
      if (updateResult.rowsAffected[0] === 0) {
        await tx.rollback();
        return res.status(409).json({
          error: "Update failed: the quotation status changed before the update could be applied.",
        });
      }

      await tx.request().input("id", sql.Int, id).query(
        "DELETE FROM dbo.QuotationItems WHERE QuotationId=@id",
      );

      for (const item of items) {
        await tx
          .request()
          .input("QuotationId", sql.Int, id)
          .input("MRItemId", sql.Int, item.MRItemId || null)
          .input("ItemId", sql.NVarChar(50), String(item.ItemId))
          .input("ItemName", sql.NVarChar(200), item.ItemName || null)
          .input("UOMCode", sql.NVarChar(20), item.UOMCode || null)
          .input("Quantity", sql.Decimal(18, 4), parseFloat(item.Quantity) || 0)
          .input("Remarks", sql.NVarChar(sql.MAX), item.Remarks || null).query(`
            INSERT INTO dbo.QuotationItems (QuotationId, MRItemId, ItemId, ItemName, UOMCode, Quantity, Remarks)
            VALUES (@QuotationId, @MRItemId, @ItemId, @ItemName, @UOMCode, @Quantity, @Remarks)
          `);
      }

      await tx.commit();
    } catch (txErr) {
      try {
        await tx.rollback();
      } catch {
        /* best-effort — original error is what propagates */
      }
      throw txErr;
    }

    res.json({ message: "Quotation updated" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /:id (Draft only) ──────────────────────────────────────────────────
router.delete("/:id", authenticateToken, requirePageRight("quotation", "delete"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const check = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status FROM dbo.Quotations WHERE QuotationId=@id");
    if (!check.recordset.length) return res.status(404).json({ error: "Not found" });
    if (check.recordset[0].Status !== "Draft")
      return res.status(409).json({ error: "Only Draft quotations can be deleted." });

    await pool.request().input("id", sql.Int, id)
      .query("DELETE FROM dbo.Quotations WHERE QuotationId=@id");

    res.json({ message: "Quotation deleted" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /:id/send ─────────────────────────────────────────────────────────────
// Flips Draft → Sent, making the quotation visible in tagged suppliers' portal.
router.post("/:id/send", authenticateToken, requirePageRight("quotation", "edit"), async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const supplierCheck = await pool.request().input("id", sql.Int, id)
      .query("SELECT COUNT(*) AS cnt FROM dbo.QuotationSuppliers WHERE QuotationId=@id");
    if (!supplierCheck.recordset[0].cnt)
      return res.status(400).json({ error: "Tag at least one supplier before sending the quotation." });

    const result = await pool
      .request()
      .input("id", sql.Int, id)
      .input("user", sql.NVarChar(200), user).query(`
        UPDATE dbo.Quotations
        SET Status='Sent', UpdatedBy=@user, UpdatedAt=SYSDATETIME()
        WHERE QuotationId=@id AND Status='Draft'
      `);

    if (result.rowsAffected[0] === 0)
      return res.status(409).json({ error: "Only Draft quotations can be sent." });

    res.json({ message: "Quotation sent to suppliers" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /:id/suppliers ───────────────────────────────────────────────────────
// Tag additional suppliers onto an existing quotation (used from the L1 Chart
// "+ Add Supplier" button as well as during initial creation).
router.post("/:id/suppliers", authenticateToken, requirePageRight("quotation", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const { supplierLHeadIds = [] } = req.body;
    if (!supplierLHeadIds.length)
      return res.status(400).json({ error: "supplierLHeadIds is required" });

    const qCheck = await pool.request().input("id", sql.Int, id)
      .query("SELECT QuotationId FROM dbo.Quotations WHERE QuotationId=@id");
    if (!qCheck.recordset.length) return res.status(404).json({ error: "Quotation not found" });

    for (const lheadId of supplierLHeadIds) {
      const supplierId = parseInt(lheadId, 10);
      if (!supplierId) continue;
      const exists = await pool
        .request()
        .input("QuotationId", sql.Int, id)
        .input("SupplierLHeadId", sql.Int, supplierId)
        .query(
          "SELECT 1 FROM dbo.QuotationSuppliers WHERE QuotationId=@QuotationId AND SupplierLHeadId=@SupplierLHeadId",
        );
      if (exists.recordset.length) continue;

      await pool
        .request()
        .input("QuotationId", sql.Int, id)
        .input("SupplierLHeadId", sql.Int, supplierId).query(`
          INSERT INTO dbo.QuotationSuppliers (QuotationId, SupplierLHeadId)
          VALUES (@QuotationId, @SupplierLHeadId)
        `);
    }

    // A quotation gaining suppliers after being Sent should surface as Sent again
    // (in case it had already moved to Quoted/Closed — keep it simple: no-op there).
    res.json({ message: "Supplier(s) tagged" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /:id/suppliers/:supplierId ─────────────────────────────────────────
router.delete("/:id/suppliers/:supplierId", authenticateToken, requirePageRight("quotation", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    const supplierId = parseInt(req.params.supplierId, 10);
    if (isNaN(id) || isNaN(supplierId)) return res.status(400).json({ error: "Invalid id" });
    await pool
      .request()
      .input("QuotationId", sql.Int, id)
      .input("SupplierLHeadId", sql.Int, supplierId)
      .query("DELETE FROM dbo.QuotationSuppliers WHERE QuotationId=@QuotationId AND SupplierLHeadId=@SupplierLHeadId");
    res.json({ message: "Supplier removed" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /:id/suppliers/:supplierId/payment-term ───────────────────────────────
// The payment term agreed with one tagged supplier. Settable at any stage — terms are usually settled once the
// quotes are in. Body: { PaymentTermId } (null clears it).
router.put("/:id/suppliers/:supplierId/payment-term", authenticateToken, requirePageRight("quotation", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    const supplierId = parseInt(req.params.supplierId, 10);
    if (isNaN(id) || isNaN(supplierId)) return res.status(400).json({ error: "Invalid id" });
    if (!(await hasSupplierTerm(pool))) return res.status(503).json({ error: "Payment terms per supplier need migration 583 to be run." });

    const raw = req.body?.PaymentTermId;
    const termId = raw == null || raw === "" ? null : parseInt(raw, 10);
    if (termId !== null) {
      if (!Number.isFinite(termId)) return res.status(400).json({ error: "Invalid payment term" });
      const t = await pool.request().input("t", sql.Int, termId)
        .query("SELECT 1 AS x FROM dbo.VendorPaymentTerm WHERE PaymentTermId = @t AND IsActive = 1");
      if (!t.recordset.length) return res.status(400).json({ error: "That payment term doesn't exist or is inactive." });
    }
    const r = await pool.request()
      .input("id", sql.Int, id)
      .input("s", sql.Int, supplierId)
      .input("t", sql.Int, termId)
      .query("UPDATE dbo.QuotationSuppliers SET PaymentTermId = @t WHERE QuotationId = @id AND SupplierLHeadId = @s");
    if (!r.rowsAffected[0]) return res.status(404).json({ error: "That supplier is not tagged on this quotation." });
    res.json({ message: "Payment term saved" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /:id/suppliers/:supplierId/prices ─────────────────────────────────────
// Prices for one tagged supplier, entered by staff when the supplier replied outside the Supplier Portal (WhatsApp,
// phone). Written to the same QuotationSupplierPrices rows as a portal submission (with EnteredBy), so the L1 chart,
// the award and the PO prefill treat them alike. Body: { items: [{ QuotationItemId, Rate, SupplyDate, Quality }] };
// an item left without a rate is not quoted (its earlier price, if any, is removed). The supplier is then Submitted
// and the quotation header rolls forward the same way as after a portal submission.
// A Draft counts too: entering a WhatsApp / phone quote on it moves it on, the same as sending it would.
const PRICE_ENTRY_STATUSES = ["Draft", "Sent", "PartiallyQuoted", "Quoted"];
router.put("/:id/suppliers/:supplierId/prices", authenticateToken, requirePageRight("quotation", "edit"), async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    const supplierId = parseInt(req.params.supplierId, 10);
    if (isNaN(id) || isNaN(supplierId)) return res.status(400).json({ error: "Invalid id" });

    const q = await pool.request().input("id", sql.Int, id).query("SELECT Status FROM dbo.Quotations WHERE QuotationId = @id");
    if (!q.recordset.length) return res.status(404).json({ error: "Quotation not found" });
    const status = q.recordset[0].Status;
    if (!PRICE_ENTRY_STATUSES.includes(status)) return res.status(409).json({ error: "This quotation is closed; its prices can't be changed." });

    const tag = await pool.request().input("id", sql.Int, id).input("s", sql.Int, supplierId)
      .query("SELECT 1 AS x FROM dbo.QuotationSuppliers WHERE QuotationId = @id AND SupplierLHeadId = @s");
    if (!tag.recordset.length) return res.status(404).json({ error: "That supplier is not tagged on this quotation." });

    const lines = await pool.request().input("id", sql.Int, id)
      .query("SELECT QuotationItemId FROM dbo.QuotationItems WHERE QuotationId = @id");
    const itemIds = new Set(lines.recordset.map((r) => r.QuotationItemId));

    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const rows = [];
    for (const it of items) {
      const itemId = parseInt(it?.QuotationItemId, 10);
      if (!itemIds.has(itemId)) continue;
      const rawRate = it?.Rate;
      const blank = rawRate == null || String(rawRate).trim() === "";
      const rate = blank ? null : Number(rawRate);
      if (!blank && (!Number.isFinite(rate) || rate < 0)) return res.status(400).json({ error: "A rate must be a number of zero or more." });
      if (rate != null && rate > 9_999_999_999_999) return res.status(400).json({ error: "A rate is too large." });
      const supplyDate = it?.SupplyDate ? String(it.SupplyDate).slice(0, 10) : null;
      if (supplyDate && !/^\d{4}-\d{2}-\d{2}$/.test(supplyDate)) return res.status(400).json({ error: "A supply date is not a valid date." });
      const quality = it?.Quality ? String(it.Quality).trim().slice(0, 200) || null : null;
      rows.push({ itemId, rate: rate && rate > 0 ? Math.round(rate * 100) / 100 : null, supplyDate, quality });
    }
    if (!rows.some((r) => r.rate != null)) return res.status(400).json({ error: "Enter a rate for at least one item." });

    const tx = pool.transaction();
    await tx.begin();
    try {
      for (const r of rows) {
        if (r.rate == null) {
          await tx.request().input("qi", sql.Int, r.itemId).input("s", sql.Int, supplierId)
            .query("DELETE FROM dbo.QuotationSupplierPrices WHERE QuotationItemId = @qi AND SupplierLHeadId = @s");
          continue;
        }
        await tx.request()
          .input("QuotationId", sql.Int, id)
          .input("SupplierLHeadId", sql.Int, supplierId)
          .input("QuotationItemId", sql.Int, r.itemId)
          .input("Rate", sql.Decimal(18, 2), r.rate)
          .input("SupplyDate", sql.Date, r.supplyDate)
          .input("Quality", sql.NVarChar(200), r.quality)
          .input("EnteredBy", sql.NVarChar(200), user).query(`
            MERGE dbo.QuotationSupplierPrices AS target
            USING (SELECT @QuotationItemId AS QuotationItemId, @SupplierLHeadId AS SupplierLHeadId) AS src
              ON target.QuotationItemId = src.QuotationItemId AND target.SupplierLHeadId = src.SupplierLHeadId
            WHEN MATCHED THEN
              UPDATE SET Rate = @Rate, SupplyDate = @SupplyDate, Quality = @Quality, SubmittedAt = SYSDATETIME(), EnteredBy = @EnteredBy
            WHEN NOT MATCHED THEN
              INSERT (QuotationId, SupplierLHeadId, QuotationItemId, Rate, SupplyDate, Quality, SubmittedAt, EnteredBy)
              VALUES (@QuotationId, @SupplierLHeadId, @QuotationItemId, @Rate, @SupplyDate, @Quality, SYSDATETIME(), @EnteredBy);
          `);
      }
      await tx.request().input("id", sql.Int, id).input("s", sql.Int, supplierId)
        .query("UPDATE dbo.QuotationSuppliers SET Status = 'Submitted' WHERE QuotationId = @id AND SupplierLHeadId = @s");
      // Same roll-up as a portal submission: Quoted once every tagged supplier has quoted, else PartiallyQuoted.
      await tx.request().input("id", sql.Int, id).input("user", sql.NVarChar(200), user).query(`
        UPDATE dbo.Quotations
        SET Status = CASE
              WHEN (SELECT COUNT(*) FROM dbo.QuotationSuppliers WHERE QuotationId = @id AND Status <> 'Submitted') = 0 THEN 'Quoted'
              ELSE 'PartiallyQuoted'
            END,
            UpdatedBy = @user, UpdatedAt = SYSDATETIME()
        WHERE QuotationId = @id AND Status IN ('Draft', 'Sent', 'PartiallyQuoted')
      `);
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch { /* the original error is what propagates */ }
      throw txErr;
    }
    res.json({ message: "Prices saved" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /:id/l1-chart ──────────────────────────────────────────────────────────
// Comparative data: every item x every tagged supplier's Rate/SupplyDate/Quality.
router.get("/:id/l1-chart", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const items = await pool.request().input("id", sql.Int, id).query(`
      SELECT qi.QuotationItemId, qi.ItemId, qi.ItemName, qi.UOMCode, u.UOMName, qi.Quantity
      FROM   dbo.QuotationItems qi
      LEFT JOIN dbo.UOMMaster u ON u.UOMCode = qi.UOMCode
      WHERE  qi.QuotationId = @id
      ORDER  BY qi.QuotationItemId
    `);

    const withTerm = await hasSupplierTerm(pool);
    const suppliers = await pool.request().input("id", sql.Int, id).query(`
      SELECT qs.SupplierLHeadId, qs.Status,
             ISNULL(ah.DisplayName, ah.LHeadName) AS SupplierName, ${termCols(withTerm)}
      FROM   dbo.QuotationSuppliers qs
      LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = qs.SupplierLHeadId
      ${termJoin(withTerm)}
      WHERE  qs.QuotationId = @id
      ORDER  BY SupplierName
    `);

    const prices = await pool.request().input("id", sql.Int, id).query(`
      SELECT QuotationItemId, SupplierLHeadId, Rate, SupplyDate, Quality, EnteredBy
      FROM   dbo.QuotationSupplierPrices
      WHERE  QuotationId = @id
    `);

    res.json({
      items: items.recordset,
      suppliers: suppliers.recordset,
      prices: prices.recordset,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /:id/po-prefill?supplierId= ───────────────────────────────────────────
// Shapes the winning supplier's submitted rates as a PO prefill payload —
// mirrors the shape of GET /api/material-requests/:id/create-po-prefill.
router.get("/:id/po-prefill", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    const supplierId = parseInt(req.query.supplierId, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
    if (!supplierId) return res.status(400).json({ error: "supplierId is required" });

    const header = await pool.request().input("id", sql.Int, id).query(`
      SELECT q.QuotationId, q.DocNo, q.Status,
             q.CompanyId, ec.name AS CompanyName,
             q.ProjectId, ep.name AS ProjectName,
             q.FinYearId, q.Remarks,
             q.SourceMRId, q.SourceMRDocNo
      FROM dbo.Quotations q
      LEFT JOIN dbo.enterprise ec ON ec.id = q.CompanyId
      LEFT JOIN dbo.enterprise ep ON ep.id = q.ProjectId
      WHERE q.QuotationId = @id
    `);
    if (!header.recordset.length) return res.status(404).json({ error: "Quotation not found" });
    const qt = header.recordset[0];

    const supplierCheck = await pool
      .request()
      .input("id", sql.Int, id)
      .input("supplierId", sql.Int, supplierId)
      .query(
        `SELECT ${(await hasSupplierTerm(pool)) ? "PaymentTermId" : "CAST(NULL AS INT) AS PaymentTermId"}
         FROM dbo.QuotationSuppliers WHERE QuotationId=@id AND SupplierLHeadId=@supplierId`,
      );
    if (!supplierCheck.recordset.length)
      return res.status(400).json({ error: "That supplier is not tagged on this quotation." });

    const supplierName = await pool
      .request()
      .input("id", sql.Int, supplierId)
      .query("SELECT ISNULL(DisplayName, LHeadName) AS Name FROM dbo.AccountHeadMaster WHERE LHeadId=@id");

    const items = await pool
      .request()
      .input("id", sql.Int, id)
      .input("supplierId", sql.Int, supplierId).query(`
        SELECT
          qi.QuotationItemId, qi.ItemId, qi.ItemName, qi.UOMCode, u.UOMName,
          qi.Quantity, qi.Remarks,
          im.M_CGST, im.M_SGST, im.M_IGST,
          qsp.Rate, qsp.SupplyDate, qsp.Quality
        FROM dbo.QuotationItems qi
        LEFT JOIN dbo.UOMMaster u ON u.UOMCode = qi.UOMCode
        LEFT JOIN dbo.Item_Master_Group im ON CONVERT(NVARCHAR(50), im.M_Id) = CONVERT(NVARCHAR(50), qi.ItemId)
        LEFT JOIN dbo.QuotationSupplierPrices qsp
          ON qsp.QuotationItemId = qi.QuotationItemId AND qsp.SupplierLHeadId = @supplierId
        WHERE qi.QuotationId = @id
      `);

    res.json({
      QuotationId: qt.QuotationId,
      DocNo: qt.DocNo,
      CompanyId: qt.CompanyId,
      CompanyName: qt.CompanyName,
      ProjectId: qt.ProjectId,
      ProjectName: qt.ProjectName,
      FinYearId: qt.FinYearId,
      Remarks: qt.Remarks,
      SupplierId: supplierId,
      SupplierName: supplierName.recordset[0]?.Name || null,
      // The payment term agreed with this supplier on the quotation — the PO starts with it.
      PaymentTermId: supplierCheck.recordset[0].PaymentTermId ?? null,
      SourceMRId: qt.SourceMRId ?? null,
      SourceMRDocNo: qt.SourceMRDocNo ?? null,
      items: items.recordset,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Item photos sent by a supplier (migration 797) ─────────────────────────────────────────────────────────────────
// Attached per item in Enter prices: POST /:id/suppliers/:supplierId/items/:itemId/photos (multipart "file"),
// GET /:id/photos/:photoId (the image), DELETE /:id/photos/:photoId.
const multer = require("multer");
const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const PHOTOS_PER_ITEM = 10;
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PHOTO_MAX_BYTES } });

router.post("/:id/suppliers/:supplierId/items/:itemId/photos", authenticateToken, requirePageRight("quotation", "edit"), (req, res, next) => {
  photoUpload.single("file")(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "A photo can be at most 10 MB." : "Couldn't read the photo." });
    next();
  });
}, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const id = parseInt(req.params.id, 10);
  const supplierId = parseInt(req.params.supplierId, 10);
  const itemId = parseInt(req.params.itemId, 10);
  if ([id, supplierId, itemId].some((n) => isNaN(n))) return res.status(400).json({ error: "Invalid id" });
  const f = req.file;
  if (!f) return res.status(400).json({ error: "Attach a photo." });
  if (!/^image\//i.test(f.mimetype || "")) return res.status(400).json({ error: "Only images can be attached here." });
  try {
    const pool = getPool();
    const q = await pool.request().input("id", sql.Int, id).input("s", sql.Int, supplierId).input("i", sql.Int, itemId).query(`
      SELECT q.Status,
             (SELECT COUNT(*) FROM dbo.QuotationSuppliers WHERE QuotationId = @id AND SupplierLHeadId = @s) AS Tagged,
             (SELECT COUNT(*) FROM dbo.QuotationItems WHERE QuotationId = @id AND QuotationItemId = @i) AS HasItem,
             (SELECT COUNT(*) FROM dbo.QuotationPricePhoto WHERE QuotationId = @id AND SupplierLHeadId = @s AND QuotationItemId = @i) AS Photos
      FROM dbo.Quotations q WHERE q.QuotationId = @id`);
    const row = q.recordset[0];
    if (!row) return res.status(404).json({ error: "Quotation not found" });
    if (!PRICE_ENTRY_STATUSES.includes(row.Status)) return res.status(409).json({ error: "This quotation is closed; its photos can't be changed." });
    if (!row.Tagged) return res.status(404).json({ error: "That supplier is not tagged on this quotation." });
    if (!row.HasItem) return res.status(404).json({ error: "That item is not on this quotation." });
    if (row.Photos >= PHOTOS_PER_ITEM) return res.status(409).json({ error: `At most ${PHOTOS_PER_ITEM} photos per item.` });
    const r = await pool.request().input("id", sql.Int, id).input("s", sql.Int, supplierId).input("i", sql.Int, itemId)
      .input("n", sql.NVarChar(260), String(f.originalname || "photo").slice(0, 260)).input("m", sql.NVarChar(100), f.mimetype)
      .input("z", sql.Int, f.size).input("d", sql.VarBinary(sql.MAX), f.buffer).input("by", sql.NVarChar(200), user)
      .query(`INSERT INTO dbo.QuotationPricePhoto (QuotationId, SupplierLHeadId, QuotationItemId, FileName, MimeType, SizeBytes, FileData, UploadedBy)
              OUTPUT INSERTED.Id, INSERTED.SupplierLHeadId, INSERTED.QuotationItemId, INSERTED.FileName, INSERTED.MimeType, INSERTED.SizeBytes, INSERTED.UploadedBy, INSERTED.UploadedAt
              VALUES (@id, @s, @i, @n, @m, @z, @d, @by)`);
    res.json(r.recordset[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id/photos/:photoId", authenticateToken, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const photoId = parseInt(req.params.photoId, 10);
  if (isNaN(id) || isNaN(photoId)) return res.status(400).json({ error: "Invalid id" });
  try {
    const r = await getPool().request().input("id", sql.Int, id).input("p", sql.Int, photoId)
      .query("SELECT FileName, MimeType, FileData FROM dbo.QuotationPricePhoto WHERE Id = @p AND QuotationId = @id");
    const f = r.recordset[0];
    if (!f) return res.status(404).json({ error: "Photo not found" });
    res.setHeader("Content-Type", /^image\//i.test(f.MimeType) ? f.MimeType : "application/octet-stream");
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(f.FileName)}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(f.FileData);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id/photos/:photoId", authenticateToken, requirePageRight("quotation", "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const photoId = parseInt(req.params.photoId, 10);
  if (isNaN(id) || isNaN(photoId)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const q = await pool.request().input("id", sql.Int, id).query("SELECT Status FROM dbo.Quotations WHERE QuotationId = @id");
    if (!q.recordset.length) return res.status(404).json({ error: "Quotation not found" });
    if (!PRICE_ENTRY_STATUSES.includes(q.recordset[0].Status)) return res.status(409).json({ error: "This quotation is closed; its photos can't be changed." });
    await pool.request().input("id", sql.Int, id).input("p", sql.Int, photoId)
      .query("DELETE FROM dbo.QuotationPricePhoto WHERE Id = @p AND QuotationId = @id");
    res.json({ message: "Photo removed" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
