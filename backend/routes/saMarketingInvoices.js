const express = require("express");
const { bumpCacheVersion } = require("../redis");
const { requirePageRight } = require("../middleware/requirePageRight");
const authMiddleware = require("../middleware/auth");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
router.use(authMiddleware);
const { getPool, sql } = require("../db");
const { CAMPAIGN_SPEND_SQL } = require("../constants/saStatuses");
const { postSaMarketingInvoiceToGL } = require("../services/saLedger");
const { recordGLPosting } = require("../services/approvalService");

bumpCacheVersion("sa-marketing-invoices").catch(() => {});

async function invalidateMarketingInvoiceDependents() {
  await Promise.all([
    bumpCacheVersion("sa-marketing-invoices"),
    bumpCacheVersion("sa-ads"),
    bumpCacheVersion("sa-campaigns"),
  ]);
}

// A paid invoice is money that left the company: it goes into the books. A failure is recorded, never blocks the save.
async function bookPaidInvoice(pool, id, req) {
  const actorEmail = req.user?.name || req.user?.email || "system";
  try {
    const outcome = await postSaMarketingInvoiceToGL(pool, id, actorEmail);
    await recordGLPosting("sa-marketing-invoice", id, outcome, actorEmail);
    return !!(outcome.posted || outcome.none);
  } catch (glErr) {
    console.error("[sa-marketing-invoices] GL posting failed:", glErr.message);
    await recordGLPosting("sa-marketing-invoice", id, { failed: true, reason: glErr.message }, actorEmail);
    return false;
  }
}

const OPEN = "i.PaymentStatus IN ('Pending', 'Partial') AND i.ApprovalStatus <> 'Rejected'";
const TODAY = "CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE)";
const VIEWS = {
  Waiting: "i.ApprovalStatus = 'Pending' AND i.PaymentStatus <> 'Cancelled'",
  Unpaid: `i.ApprovalStatus = 'Approved' AND ${OPEN}`,
  Overdue: `i.DueDate < ${TODAY} AND ${OPEN}`,
  Month: `i.InvoiceDate >= DATEFROMPARTS(YEAR(${TODAY}), MONTH(${TODAY}), 1) AND i.InvoiceDate <= EOMONTH(${TODAY}) AND i.ApprovalStatus <> 'Rejected' AND i.PaymentStatus <> 'Cancelled'`,
  Paid: "i.PaymentStatus = 'Paid'",
  Rejected: "i.ApprovalStatus = 'Rejected'",
  NotBooked: `i.PaymentStatus = 'Paid' AND i.TotalAmount > 0 AND NOT EXISTS (SELECT 1 FROM dbo.GeneralLedgerEntry g WHERE g.SourceType = 'SaMarketingInvoice' AND g.SourceId = i.Id AND g.IsReversed = 0)`,
};
const vendorSql = "ISNULL(NULLIF(LTRIM(RTRIM(i.VendorName)), ''), 'No vendor')";

// One page of invoices (all=1: every one, for an export), the figures of all of them, and the vendors to filter by.
router.get("/", requirePageRight("sa-marketing-invoices", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const q = req.query;
    const view = Object.hasOwn(VIEWS, q.view) ? q.view : null;
    const size = Math.min(Math.max(parseInt(q.pageSize) || 25, 1), 100);
    const page = Math.max(parseInt(q.page) || 1, 1);
    const campaign = parseInt(q.campaign, 10);
    const where = (r) => {
      const w = ["1=1"];
      if (view) w.push(VIEWS[view]);
      if (campaign > 0) { r.input("campaign", sql.Int, campaign); w.push("ISNULL(i.CampaignId, a.CampaignId) = @campaign"); }
      if (q.vendor) { r.input("vendor", sql.NVarChar(200), String(q.vendor)); w.push(`${vendorSql} = @vendor`); }
      if (q.q) {
        r.input("q", sql.NVarChar(200), `%${String(q.q).trim().slice(0, 100).replace(/[%_[]/g, "[$&]")}%`);
        w.push("(i.InvoiceNumber LIKE @q OR i.VendorName LIKE @q OR c.Name LIKE @q OR a.Name LIKE @q)");
      }
      return w.join(" AND ");
    };
    const FROM = `
      FROM dbo.SaMarketingInvoice i
      LEFT JOIN dbo.SaAd a ON a.Id = i.AdId
      LEFT JOIN dbo.SaCampaign c ON c.Id = ISNULL(i.CampaignId, a.CampaignId)`;
    const [rowsReq, countReq] = [pool.request(), pool.request()];
    const [rows, count, figures, vendors] = await Promise.all([
      rowsReq.query(`
        SELECT i.Id, i.InvoiceNumber, i.VendorName, i.CampaignId, c.Name AS CampaignName, i.AdId, a.Name AS AdName, i.InvoiceDate, i.Amount, i.GstAmount, i.TotalAmount,
          i.DueDate, i.PaymentStatus, i.Notes, i.ApprovalStatus, i.ApprovedAt, i.ApprovalNotes, u.name AS ApproverName,
          CASE WHEN i.PaymentStatus = 'Paid' THEN CASE WHEN ${VIEWS.NotBooked} THEN 0 ELSE 1 END END AS InBooks
        ${FROM} LEFT JOIN dbo.Users u ON u.id = i.ApprovedBy
        WHERE ${where(rowsReq)}
        ORDER BY CASE WHEN ${OPEN} THEN 0 ELSE 1 END, CASE WHEN ${OPEN} THEN ISNULL(i.DueDate, '9999-12-31') END, i.InvoiceDate DESC, i.Id DESC
        ${q.all === "1" ? "" : `OFFSET ${(page - 1) * size} ROWS FETCH NEXT ${size} ROWS ONLY`}`),
      countReq.query(`SELECT COUNT(*) AS Total ${FROM} WHERE ${where(countReq)}`),
      pool.request().query(`SELECT ${Object.entries(VIEWS).filter(([k]) => k !== "NotBooked").map(([k, w]) => `ISNULL(SUM(CASE WHEN ${w} THEN 1 ELSE 0 END), 0) AS ${k}Count, ISNULL(SUM(CASE WHEN ${w} THEN i.TotalAmount END), 0) AS ${k}`).join(", ")},
          ISNULL(SUM(CASE WHEN ${OPEN} THEN i.TotalAmount END), 0) AS ToPay, MIN(CASE WHEN ${VIEWS.Overdue} THEN i.DueDate END) AS OldestDue,
          (SELECT COUNT(*) FROM dbo.SaMarketingInvoice i WHERE ${VIEWS.NotBooked}) AS NotBookedCount
        FROM dbo.SaMarketingInvoice i`),
      pool.request().query(`SELECT DISTINCT ${vendorSql} AS Name FROM dbo.SaMarketingInvoice i ORDER BY Name`),
    ]);
    res.json({ rows: rows.recordset, total: count.recordset[0]?.Total ?? 0, figures: figures.recordset[0] ?? {}, vendors: vendors.recordset.map((v) => v.Name) });
  } catch (err) {
    console.error("[sa-marketing-invoices] GET error:", err.message);
    res.status(500).json({ error: "Couldn't load the invoices." });
  }
});

// What each running campaign, or one with spend, has used of its budget: the same spend as Campaigns and the reports.
router.get("/budgets", requirePageRight("sa-marketing-invoices", "view"), async (_req, res) => {
  try {
    const r = await getPool().request().query(`
      WITH spend AS (${CAMPAIGN_SPEND_SQL})
      SELECT TOP 50 c.Id, c.Name, c.Budget, s.CostSpent FROM dbo.SaCampaign c JOIN spend s ON s.CampaignId = c.Id
      WHERE c.IsActive = 1 AND (s.CostSpent > 0 OR (c.Status = 'Active' AND c.Budget > 0))
      ORDER BY CASE WHEN c.Budget > 0 THEN s.CostSpent / c.Budget ELSE 0 END DESC, s.CostSpent DESC`);
    res.json(r.recordset);
  } catch (err) {
    console.error("[sa-marketing-invoices] budgets error:", err.message);
    res.status(500).json({ error: "Couldn't load the budgets." });
  }
});

// Marks an invoice paid without opening it, or puts a paid one in the books when that failed before.
router.post("/:id/paid", requirePageRight("sa-marketing-invoices", "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const r = await pool.request().input("Id", sql.Int, id).input("By", sql.Int, req.user?.userId || null).query(`
      UPDATE dbo.SaMarketingInvoice SET PaymentStatus = 'Paid', UpdatedBy = @By, UpdatedAt = SYSDATETIME() WHERE Id = @Id AND PaymentStatus IN ('Pending', 'Partial');
      SELECT PaymentStatus FROM dbo.SaMarketingInvoice WHERE Id = @Id;`);
    if (!r.recordset[0]) return res.status(404).json({ error: "Invoice not found" });
    if (r.recordset[0].PaymentStatus !== "Paid") return res.status(409).json({ error: "This invoice is cancelled." });
    const inBooks = await bookPaidInvoice(pool, id, req);
    await invalidateMarketingInvoiceDependents();
    res.json({ success: true, inBooks });
  } catch (err) {
    console.error("[sa-marketing-invoices] paid error:", err.message);
    res.status(500).json({ error: "Couldn't mark the invoice paid." });
  }
});

// POST
router.post("/", requirePageRight("sa-marketing-invoices", "create"), async (req, res) => {
  const { InvoiceNumber, VendorName, CampaignId, AdId, InvoiceDate, Amount, GstAmount, DueDate, PaymentStatus, Notes, IsActive } = req.body;
  const createdBy = req.user?.userId || null;
  if (!InvoiceNumber || !String(InvoiceNumber).trim())
    return res.status(400).json({ error: "Invoice Number is required" });
  try {
    const pool = getPool();
    const created = await pool.request()
      .input("InvoiceNumber", sql.NVarChar(50), InvoiceNumber)
      .input("VendorName", sql.NVarChar(200), VendorName || null)
      .input("CampaignId", sql.Int, CampaignId || null)
      .input("AdId", sql.Int, AdId || null)
      .input("InvoiceDate", sql.Date, InvoiceDate || null)
      .input("Amount", sql.Decimal(18, 2), Amount || 0)
      .input("GstAmount", sql.Decimal(18, 2), GstAmount || 0)
      .input("DueDate", sql.Date, DueDate || null)
      .input("PaymentStatus", sql.NVarChar(20), PaymentStatus || "Pending")
      .input("Notes", sql.NVarChar(sql.MAX), Notes || null)
      .input("IsActive", sql.Bit, IsActive !== false ? 1 : 0)
      .input("CreatedBy", sql.Int, createdBy)
      .input("CreatedAt", sql.DateTime2(3), new Date()).query(`
        INSERT INTO dbo.SaMarketingInvoice
          (InvoiceNumber, VendorName, CampaignId, AdId, InvoiceDate, Amount, GstAmount,
           DueDate, PaymentStatus, Notes, IsActive, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES
          (@InvoiceNumber, @VendorName, @CampaignId, @AdId, @InvoiceDate, @Amount, @GstAmount,
           @DueDate, @PaymentStatus, @Notes, @IsActive, @CreatedBy, @CreatedAt)
      `);
    if (PaymentStatus === "Paid") await bookPaidInvoice(pool, created.recordset[0].Id, req);
    await invalidateMarketingInvoiceDependents();
    res.json({ message: "Invoice added successfully" });
  } catch (err) {
    if (err.number === 2627 || err.number === 2601)
      return res.status(409).json({ error: "Invoice Number already exists" });
    console.error("[sa-marketing-invoices] POST error:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT
router.put("/:id", requirePageRight("sa-marketing-invoices", "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const { InvoiceNumber, VendorName, CampaignId, AdId, InvoiceDate, Amount, GstAmount, DueDate, PaymentStatus, Notes, IsActive } = req.body;
  const updatedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    const cur = await pool.request().input("Id", sql.Int, id)
      .query("SELECT PaymentStatus FROM dbo.SaMarketingInvoice WHERE Id = @Id");
    const previousStatus = cur.recordset[0]?.PaymentStatus;

    await pool.request()
      .input("Id", sql.Int, id)
      .input("InvoiceNumber", sql.NVarChar(50), InvoiceNumber)
      .input("VendorName", sql.NVarChar(200), VendorName || null)
      .input("CampaignId", sql.Int, CampaignId || null)
      .input("AdId", sql.Int, AdId || null)
      .input("InvoiceDate", sql.Date, InvoiceDate || null)
      .input("Amount", sql.Decimal(18, 2), Amount || 0)
      .input("GstAmount", sql.Decimal(18, 2), GstAmount || 0)
      .input("DueDate", sql.Date, DueDate || null)
      .input("PaymentStatus", sql.NVarChar(20), PaymentStatus || "Pending")
      .input("Notes", sql.NVarChar(sql.MAX), Notes || null)
      .input("IsActive", sql.Bit, IsActive !== false ? 1 : 0)
      .input("UpdatedBy", sql.Int, updatedBy)
      .input("UpdatedAt", sql.DateTime2(3), new Date()).query(`
        UPDATE dbo.SaMarketingInvoice SET
          InvoiceNumber = @InvoiceNumber, VendorName = @VendorName,
          CampaignId = @CampaignId, AdId = @AdId, InvoiceDate = @InvoiceDate,
          Amount = @Amount, GstAmount = @GstAmount,
          DueDate = @DueDate,
          PaymentStatus = @PaymentStatus, Notes = @Notes, IsActive = @IsActive,
          UpdatedBy = @UpdatedBy, UpdatedAt = @UpdatedAt
        WHERE Id = @Id
      `);

    // "PAID -> REAL DISBURSEMENT" — same pattern as CRM/commissions: a
    // marketing invoice being marked Paid is real cash leaving the company,
    // not just a status flag. Only fires on the actual Pending->Paid edge,
    // and never blocks the update itself if GL posting fails.
    if (PaymentStatus === "Paid" && previousStatus !== "Paid") {
      await bookPaidInvoice(pool, id, req);
    }

    await invalidateMarketingInvoiceDependents();
    res.json({ message: "Invoice updated successfully" });
  } catch (err) {
    if (err.number === 2627 || err.number === 2601)
      return res.status(409).json({ error: "Invoice Number already exists" });
    console.error("[sa-marketing-invoices] PUT error:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE
router.delete("/:id", requirePageRight("sa-marketing-invoices", "delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0)
    return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const existing = await pool.request()
      .input("Id", sql.Int, id)
      .query("SELECT InvoiceNumber FROM dbo.SaMarketingInvoice WHERE Id = @Id");
    if (!existing.recordset.length)
      return res.status(404).json({ error: "Invoice not found" });
    const { InvoiceNumber } = existing.recordset[0];
    await pool.request()
      .input("Id", sql.Int, id)
      .query("DELETE FROM dbo.SaMarketingInvoice WHERE Id = @Id");
    await invalidateMarketingInvoiceDependents();
    res.json({ message: `Invoice "${InvoiceNumber}" deleted successfully` });
  } catch (err) {
    console.error("[sa-marketing-invoices] DELETE error:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /:id/approve
router.post("/:id/approve", requirePageRight("sa-marketing-invoices", "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const actorId = req.user?.userId || null;
  const { ApprovalNotes } = req.body;
  try {
    const pool = getPool();
    const check = await pool.request().input("Id", sql.Int, id)
      .query("SELECT Id, ApprovalStatus FROM dbo.SaMarketingInvoice WHERE Id = @Id");
    if (!check.recordset.length) return res.status(404).json({ error: "Invoice not found" });
    if (check.recordset[0].ApprovalStatus === "Approved")
      return res.status(400).json({ error: "Invoice is already approved" });
    await pool.request()
      .input("Id", sql.Int, id)
      .input("ApprovedBy", sql.Int, actorId)
      .input("ApprovedAt", sql.DateTime2(3), new Date())
      .input("ApprovalNotes", sql.NVarChar(500), ApprovalNotes || null)
      .query(`UPDATE dbo.SaMarketingInvoice SET
        ApprovalStatus = 'Approved',
        ApprovedBy     = @ApprovedBy,
        ApprovedAt     = @ApprovedAt,
        ApprovalNotes  = @ApprovalNotes,
        UpdatedAt      = GETDATE()
      WHERE Id = @Id`);
    await invalidateMarketingInvoiceDependents();
    res.json({ message: "Invoice approved" });
  } catch (err) {
    console.error("[sa-marketing-invoices] POST /approve error:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /:id/reject
router.post("/:id/reject", requirePageRight("sa-marketing-invoices", "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const actorId = req.user?.userId || null;
  const { ApprovalNotes } = req.body;
  try {
    const pool = getPool();
    const check = await pool.request().input("Id", sql.Int, id)
      .query("SELECT Id, ApprovalStatus FROM dbo.SaMarketingInvoice WHERE Id = @Id");
    if (!check.recordset.length) return res.status(404).json({ error: "Invoice not found" });
    if (check.recordset[0].ApprovalStatus === "Approved")
      return res.status(400).json({ error: "Approved invoice cannot be rejected" });
    if (check.recordset[0].ApprovalStatus === "Rejected")
      return res.status(400).json({ error: "Invoice is already rejected" });
    await pool.request()
      .input("Id", sql.Int, id)
      .input("ApprovedBy", sql.Int, actorId)
      .input("ApprovedAt", sql.DateTime2(3), new Date())
      .input("ApprovalNotes", sql.NVarChar(500), ApprovalNotes || null)
      .query(`UPDATE dbo.SaMarketingInvoice SET
        ApprovalStatus = 'Rejected',
        ApprovedBy     = @ApprovedBy,
        ApprovedAt     = @ApprovedAt,
        ApprovalNotes  = @ApprovalNotes,
        UpdatedAt      = GETDATE()
      WHERE Id = @Id`);
    await invalidateMarketingInvoiceDependents();
    res.json({ message: "Invoice rejected" });
  } catch (err) {
    console.error("[sa-marketing-invoices] POST /reject error:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

module.exports = router;
