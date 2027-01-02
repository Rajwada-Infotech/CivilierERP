const { requirePageRight } = require("../middleware/requirePageRight");
const { postApprovalRefusal } = require("../middleware/permissions");
const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { projectPredicate, projectParamGuard, assertProjectRawAllowed } = require("../services/projectScope");

// Any :id route — refuse a receipt whose project is outside the user's scope.
router.param("id", projectParamGuard("SELECT RPProjectId AS ProjectId FROM dbo.ReceivedPayment WHERE RPPaymentID = @id"));
const {
  lockNextDocNumber,
  backPatchRecordId,
} = require("../utils/docNumberLock");
const { cache, localVersionCache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const { checkPermissionForMethod } = require("../middleware/routePermission");
const { postReceivedPaymentApproval } = require("../services/generalLedger");
const { recordGLPosting, receivedPaymentStep, isReceivedPaymentApprover, restartReceivedPaymentSteps, writeAuditLog, userMatchesLevel, RP_TABLE } = require("../services/approvalService");
const { areEarlierMilestonesCoveredByOnAccount } = require("../services/crmOnAccountCoverage");
const { snapshotRow, recordAmendment } = require("../services/amendmentLog");

// Approve/Reject gate: who may act on THIS receipt now is set in Approval Setup — its step's roles or named people,
// or a super admin. A CRM customer payment may have several steps ("crm-customer-payment", e.g. Finance then
// Directors); every other receipt has one ("received-payment"). See approvalService.js receivedPaymentStep.
const actorId = (req) => Number(req.user?.userId ?? req.user?.id) || null;
const stepRefusal = (step) =>
  `You are not authorized to act on this received payment${step?.total > 1 ? ` at step ${step.level} of ${step.total}${step.levelDef?.label ? ` (${step.levelDef.label})` : ""}` : ""} — Approval Setup doesn't name your role or you.`;
async function allowApprover(req, res, next) {
  try {
    if (!(await isReceivedPaymentApprover(req.user?.role, actorId(req)))) return res.status(403).json({ error: stepRefusal(null) });
    const step = await receivedPaymentStep(parseInt(req.params.id, 10));
    if (!step) return res.status(404).json({ error: "Received payment not found" });
    if (userMatchesLevel(step.levelDef, req.user?.role, actorId(req))) return next();
    return res.status(403).json({ error: stepRefusal(step) });
  } catch (err) {
    console.error("[received-payment] approval step check failed:", err.message);
    return res.status(500).json({ error: "Couldn't check your approval rights" });
  }
}

// Approve/Reject are exempt from the page's Edit right — the receipt's step in Approval Setup (allowApprover above)
// is the authority there, as in newPayment.js and expenseBooking.js. A Director named on a step approves without
// needing the right to edit received payments.
router.use((req, res, next) => {
  if (req.method === "PUT" && (req.path.endsWith("/approve") || req.path.endsWith("/reject"))) return next();
  return checkPermissionForMethod("Finance", "ReceivedPayments")(req, res, next);
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

// FIX: _hasNewCols was module-scoped, which means it memoizes correctly in
// long-running Node processes but resets to null on every Vercel cold start.
// The sys.columns probe was therefore firing on the first request of every
// cold invocation, adding ~200-400ms before the actual query could run.
//
// Fix: persist the result in Redis with a long TTL (24 h).  Warm requests
// still use the in-process variable (zero overhead).  Cold starts pay one
// Redis GET (~2ms) instead of a SQL Server sys.columns scan (~200ms+).
let _hasNewCols = null;

// pdc-report/pdc-due-count feed the PDC report and reminder bell — bumped
// unconditionally on every mutation here (cheap, and simpler than threading
// RPMode through every call site) rather than risk a cheque-mode receipt
// silently going stale in the bell for up to the report's own cache TTL.
const MUTATION_CACHE_KEYS = ["received-payment", "brs", "finance-dashboard", "pdc-report", "pdc-due-count"];

async function invalidateReceivedPaymentWorkflowCaches() {
  MUTATION_CACHE_KEYS.forEach((key) => localVersionCache.invalidate(key));
  await Promise.all(MUTATION_CACHE_KEYS.map((key) => bumpCacheVersion(key)));
}

// System-generated Received Payment rows (CRM Money Receipt sync, CRM
// Booking token-payment capture, Inter-Company Transfer's Dummy Bank auto
// receipt, Contract advance auto-adjustment — see crmPayments.js,
// crmMoneyReceiptWorkflow.js, interCompanyTransfer.js, saleInvoices.js)
// never passed RPFinYear through their payload, so every auto-created row
// landed with a NULL Fin Year — the Fin Year column in the Received
// Payments table looked "not working" for these, even though the column
// itself and the manual Add Received Payment form were both correct.
// Falling back here to the currently active, unlocked Financial Year
// covers every caller without threading it through each one individually.
async function getActiveFinYearName(pool) {
  try {
    const r = await pool.request().query(
      "SELECT TOP 1 FName FROM dbo.FinYear WHERE FStatus = 1 AND FisLocked = 0 ORDER BY FStartDate DESC",
    );
    return r.recordset[0]?.FName ?? null;
  } catch {
    return null;
  }
}

// ── GET / ─────────────────────────────────────────────────────────────────────
// Sale payments (Sales → Payment): the ones raised against a sale order - tagged "[SalePayment]" in the remarks or
// received from an "SO-" document. Same test the Sales Payment page applied on the client.
const SALE_PAYMENT_SQL = "(RPRemarks LIKE '%[[]SalePayment]%' OR RPReceivedFrom LIKE 'SO-%')";

// dropOnAnyWrite: approvals from the Approval Inbox change RPStatus without bumping "received-payment".
router.get("/", cache("received-payment", 300, { dropOnAnyWrite: true }), async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 20, 1), 100);
    const offset = (page - 1) * limit;
    const companyId = req.query.companyId ? parseInt(req.query.companyId, 10) : null;
    const statusFilter = req.query.status || null;
    const salePaymentsOnly = req.query.salePayment === "1";
    const emiOnly = req.query.isEmi === "1"; // the EMI Register report
    const pool = getPool();

    const req2 = pool.request()
      .input("offset", sql.Int, offset)
      .input("limit", sql.Int, limit)
      .input("companyId", sql.Int, companyId)
      .input("status", sql.NVarChar(20), statusFilter);

    // All new schema columns always present (migration 107+)
    const result = await req2.query(`
        SELECT
          RPPaymentID, RPCompanyName, RPReceivedFrom, RPProjectName,
          RPDocDate, RPMode, RPAmount, RPBankName, RPTransactionID, RPCheckNumber,
          RPRemarks, RPIsEmi, RPEmiTotal, RPEmiMonths, RPEmiStartDate,
          RPEmiSchedule, RPEmiPaying, RPStatus, RPCreatedBy, RPCreatedAt,
          RPUpdatedBy, RPUpdatedAt, RPApprovedBy, RPApprovedAt,
          RPRejectedBy, RPRejectedAt, RPRejectionNote,
          RPDocNo, RPFinYear, RPDocTypeId, RPCompanyId, RPProjectId,
          RPCustomerName, RPDepositBankId, RPDepositBankName,
          SourceSaleInvoiceId, SourceSaleInvoiceDocNo, CrmBookingId,
          COUNT(*) OVER() AS _total,
          SUM(RPAmount) OVER() AS _totalAmount,
          SUM(CASE WHEN RPStatus = 'Approved' THEN 1 ELSE 0 END) OVER() AS _approvedCount,
          SUM(CASE WHEN RPStatus = 'Draft' THEN 1 ELSE 0 END) OVER() AS _draftCount,
          SUM(CASE WHEN RPStatus = 'Pending' THEN 1 ELSE 0 END) OVER() AS _pendingCount,
          SUM(CASE WHEN RPStatus = 'Rejected' THEN 1 ELSE 0 END) OVER() AS _rejectedCount
        FROM dbo.ReceivedPayment
        WHERE (@companyId IS NULL OR RPCompanyId = @companyId)${projectPredicate(req.projectScope, "RPProjectId")}
          AND (@status IS NULL OR RPStatus = @status)${salePaymentsOnly ? ` AND ${SALE_PAYMENT_SQL}` : ""}${emiOnly ? " AND RPIsEmi = 1" : ""}
        ORDER BY RPCreatedAt DESC
        OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
      `);

    const rows = result.recordset;
    const total = rows.length > 0 ? rows[0]._total : 0;
    const summary = rows.length > 0 ? {
      totalAmount: Number(rows[0]._totalAmount || 0),
      approvedCount: Number(rows[0]._approvedCount || 0),
      draftCount: Number(rows[0]._draftCount || 0),
      pendingCount: Number(rows[0]._pendingCount || 0),
      rejectedCount: Number(rows[0]._rejectedCount || 0),
    } : { totalAmount: 0, approvedCount: 0, draftCount: 0, pendingCount: 0, rejectedCount: 0 };
    const data = rows.map(({ _total, _totalAmount, _approvedCount, _draftCount, _pendingCount, _rejectedCount, ...r }) => r);

    res.json({
      data,
      page,
      totalPages: Math.ceil(total / limit),
      total,
      summary,
    });
  } catch (err) {
    console.error("GET /received-payment error:", err);
    res.status(500).json({ error: "Failed to fetch received payments" });
  }
});

// ── GET /sale-order-paid ──────────────────────────────────────────────────────
// Doc numbers of sale orders that already have an active (not Rejected) sale payment - the Sales Payment form
// hides those from its order picker. Replaces downloading every received payment to work this out on the client.
router.get("/sale-order-paid", cache("received-payment", 300, { dropOnAnyWrite: true }), async (req, res) => {
  try {
    const r = await getPool().request().query(`
      SELECT DISTINCT RPReceivedFrom
      FROM dbo.ReceivedPayment
      WHERE ${SALE_PAYMENT_SQL}
        AND ISNULL(RPStatus, '') <> 'Rejected'
        AND ISNULL(RPReceivedFrom, '') <> ''${projectPredicate(req.projectScope, "RPProjectId")}
    `);
    res.json({ docNos: r.recordset.map((x) => x.RPReceivedFrom) });
  } catch (err) {
    console.error("GET /received-payment/sale-order-paid error:", err);
    res.status(500).json({ error: "Failed to fetch paid sale orders" });
  }
});

// ── GET /:id — single record, for deep links (Trial Balance's ledger
// drill-down navigates here as /received-payments?view=<id>) ────────────────
router.get("/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const result = await pool.request().input("id", sql.Int, id).query(`
        SELECT
          RPPaymentID, RPCompanyName, RPReceivedFrom, RPProjectName,
          RPDocDate, RPMode, RPAmount, RPBankName, RPTransactionID, RPCheckNumber,
          RPChequeDate, RPIsPostDated, RPRemarks, RPIsEmi, RPEmiTotal, RPEmiMonths, RPEmiStartDate,
          RPEmiSchedule, RPEmiPaying, RPStatus, RPCreatedBy, RPCreatedAt,
          RPUpdatedBy, RPUpdatedAt, RPApprovedBy, RPApprovedAt,
          RPRejectedBy, RPRejectedAt, RPRejectionNote,
          RPDocNo, RPFinYear, RPDocTypeId, RPCompanyId, RPProjectId,
          RPCustomerName, RPDepositBankId, RPDepositBankName,
          SourceSaleInvoiceId, SourceSaleInvoiceDocNo, CrmBookingId,
          COALESCE(cu.name, RPCreatedBy) AS CreatedByName
        FROM dbo.ReceivedPayment
        LEFT JOIN dbo.users cu ON cu.email = RPCreatedBy
        WHERE RPPaymentID = @id
      `);
    if (!result.recordset.length) return res.status(404).json({ error: "Received payment not found" });
    res.json(result.recordset[0]);
  } catch (err) {
    console.error("GET /received-payment/:id error:", err);
    res.status(500).json({ error: "Failed to fetch received payment" });
  }
});

// ── GET /:id/posting — GL posting preview for the page's Posting tab ────────
// Received Payment posts on approval via postReceivedPaymentApproval in
// generalLedger.js (Dr the deposit Bank / Cr the Customer — money arrives in
// the company's bank, reduces what the customer owes). This mirrors that
// same resolution read-only so the tab can show the voucher whether or not
// it has actually posted yet (e.g. still Pending, or approved but the GL
// posting attempt failed — see dbo.GLPostingLog).
router.get("/:id/posting", async (req, res) => {
  const rpId = parseInt(req.params.id, 10);
  if (!Number.isFinite(rpId)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const { getHeadIdByName } = require("../services/generalLedger");

    const result = await pool.request().input("id", sql.Int, rpId).query(`
      SELECT RPPaymentID, RPDocNo, RPDocDate, RPAmount, RPMode, RPStatus,
             RPDepositBankId, RPDepositBankName, RPCustomerName, RPReceivedFrom,
             SourceSaleInvoiceId, CrmMilestoneId, CrmBookingId
      FROM dbo.ReceivedPayment
      WHERE RPPaymentID = @id
    `);
    const rp = result.recordset[0];
    if (!rp) return res.status(404).json({ error: "Received payment not found" });

    let customerHeadId = null;
    let customerName = rp.RPCustomerName || rp.RPReceivedFrom || null;
    if (rp.SourceSaleInvoiceId) {
      const siResult = await pool.request().input("SaleInvoiceID", sql.Int, rp.SourceSaleInvoiceId)
        .query(`
          SELECT si.CustomerID, ah.LHeadName AS CustomerName
          FROM dbo.SaleInvoices si
          LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = si.CustomerID
          WHERE si.SaleInvoiceID = @SaleInvoiceID
        `);
      if (siResult.recordset.length) {
        customerHeadId = siResult.recordset[0].CustomerID ?? null;
        customerName = siResult.recordset[0].CustomerName || customerName;
      }
    }
    if (!customerHeadId) customerHeadId = await getHeadIdByName(pool, customerName);

    const accounts = {
      bank: rp.RPDepositBankId ? { id: rp.RPDepositBankId, label: rp.RPDepositBankName || "Bank A/c", code: null } : null,
      customer: customerHeadId
        ? { id: customerHeadId, label: customerName ? `Customer — ${customerName}` : "Customer A/c", code: null }
        : null,
    };

    // CRM-linked receipts (CrmMilestoneId/CrmBookingId set) never post GL
    // under SourceType='ReceivedPayment' — applyCrmMilestonePaymentApproval /
    // applyCrmOnAccountPaymentApproval post via postCrmReceiptToGL /
    // postCrmOnAccountToGL instead, under SourceType='CrmPaymentReceipt' /
    // 'CrmOnAccountPayment' keyed by the CrmPaymentReceipt/CrmOnAccountPayment
    // row's own id (see crmLedger.js). Checking only 'ReceivedPayment' left
    // every CRM-linked receipt showing "Not yet posted" even once approved
    // and actually posted — same join trialBalance.js already uses.
    const postedRes = (rp.CrmMilestoneId != null || rp.CrmBookingId != null)
      ? await pool.request().input("SrcId", sql.Int, rpId).query(`
          SELECT TOP 1 gle.VoucherNo
          FROM dbo.GeneralLedgerEntry gle
          WHERE gle.IsReversed = 0
            AND (
              (gle.SourceType = 'CrmPaymentReceipt' AND gle.SourceId IN (
                SELECT Id FROM dbo.CrmPaymentReceipt WHERE SourceReceivedPaymentId = @SrcId
              ))
              OR (gle.SourceType = 'CrmOnAccountPayment' AND gle.SourceId IN (
                SELECT Id FROM dbo.CrmOnAccountPayment WHERE SourceReceivedPaymentId = @SrcId
              ))
            )
          ORDER BY gle.EntryId DESC
        `)
      : await pool.request().input("SrcId", sql.Int, rpId).query(
          `SELECT TOP 1 VoucherNo FROM dbo.GeneralLedgerEntry WHERE SourceType='ReceivedPayment' AND SourceId=@SrcId AND IsReversed=0`
        );
    const isPosted = postedRes.recordset.length > 0;

    const toDateStr = (v) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);

    res.json({
      amount: parseFloat(rp.RPAmount) || 0,
      mode: rp.RPMode,
      status: rp.RPStatus,
      accounts,
      isPosted,
      jvNo: isPosted ? postedRes.recordset[0].VoucherNo : null,
      // Same entries[] shape Payment.tsx's Posting tab already renders off
      // (see routes/newPayment.js GET /:id/posting) — one Dr/Cr row here
      // since a Received Payment is always a single voucher, no chain.
      entries: [
        {
          date: toDateStr(rp.RPDocDate),
          docNo: rp.RPDocNo || `RCV-${rpId}`,
          pmtId: rp.RPPaymentID,
          type: "receipt",
          amount: parseFloat(rp.RPAmount) || 0,
          mode: rp.RPMode,
          accounts,
          isPosted,
          jvNo: isPosted ? postedRes.recordset[0].VoucherNo : null,
        },
      ],
    });
  } catch (err) {
    console.error("GET /received-payment/:id/posting error:", err);
    res.status(500).json({ error: "Failed to fetch posting details" });
  }
});

// ── POST / ────────────────────────────────────────────────────────────────────
// ─── Internal creation function ──────────────────────────────────────────────
// Extracted from POST / so other server-side callers (the Inter-Company
// Stock Transfer orchestrator) can create a real, fully-validated Received
// Payment in-process without duplicating this validation/numbering/insert
// logic or making an HTTP self-call. Mechanical extraction — the POST route
// below now just calls this and maps thrown errors to a response; behavior
// is unchanged. Thrown errors carry a `.status` for the HTTP code to use.
async function createReceivedPaymentInternal(pool, payload, createdBy) {
    // A receipt created by CRM (money receipt approval, milestone receipt, on-account
    // deposit) passes no document type, so it used to get no receipt number at
    // all. It takes the active document type tagged for Received Payment — the
    // same one the Received Payment screen resolves — so every receipt is numbered.
    if (!payload.RPDocTypeId && (payload.CrmBookingId || payload.CrmMilestoneId || payload.CrmApplicationId)) {
      const dt = await pool.request().query(`
        SELECT TOP 1 TypeOfDocId FROM dbo.TypeOfDoc
        WHERE IsActive = 1 AND links_to LIKE '%Received Payment%'
        ORDER BY TypeOfDocId`);
      if (dt.recordset[0]) payload = { ...payload, RPDocTypeId: dt.recordset[0].TypeOfDocId };
    }
    const {
      RPCompanyName,
      RPCompanyId,
      RPReceivedFrom,
      RPCustomerName,
      RPProjectName,
      RPProjectId,
      RPDocDate,
      RPFinYear,
      RPDocTypeId,
      RPMode,
      RPAmount,
      RPBankName,
      RPTransactionID,
      RPCheckNumber,
      RPChequeDate,
      RPIsPostDated,
      RPRemarks,
      RPDepositBankId,
      RPDepositBankName,
      RPIsEmi,
      RPEmiTotal,
      RPEmiMonths,
      RPEmiStartDate,
      RPEmiSchedule,
      RPEmiPaying,
      // ── Sale-Order workflow (Migration 111) ──
      SourceSaleInvoiceId,
      SourceSaleInvoiceDocNo,
      // ── Contract Master (Migration 176) — see services/contractLedger.js ──
      ContractId,
      // ── CRM (Migration 269) — see routes/crmPayments.js createReceiptForMilestone ──
      CrmMilestoneId,
      CrmBookingId,
      CrmApplicationId,
    } = payload;
    const body = { ...payload };
    const effectiveFinYear = RPFinYear || (await getActiveFinYearName(pool));
    let finalDocNo = null;
    if (RPDocTypeId) {
      finalDocNo = await lockNextDocNumber(pool, sql, {
        docTypeId: Number(RPDocTypeId),
        finYear: effectiveFinYear || null,
        tableName: "ReceivedPayment",
        docNoColumn: "RPDocNo",
        parentDocNo: null,
        rootExBDocNo: null,
      });
    } else if (
      RPRemarks?.includes("[SalePayment]") &&
      RPReceivedFrom?.startsWith("SO-")
    ) {
      // ── Sale payment: check for duplicate, then generate SP-YYYYMMDD-NNN ──
      const dupCheck = await pool
        .request()
        .input("saleOrderDocNo", sql.NVarChar(255), RPReceivedFrom).query(`
          SELECT COUNT(1) AS cnt FROM dbo.ReceivedPayment
          WHERE RPReceivedFrom = @saleOrderDocNo
            AND RPRemarks LIKE '%[SalePayment]%'
            AND RPStatus NOT IN ('Rejected')
        `);
      if (Number(dupCheck.recordset[0].cnt) > 0) {
        const err = new Error(
          `A payment against sale order ${RPReceivedFrom} already exists. Only one active payment per sale order is allowed.`,
        );
        err.status = 409;
        throw err;
      }
      const dateStr = (
        RPDocDate || new Date().toISOString().slice(0, 10)
      ).replace(/-/g, "");
      const seqRes = await pool.request().query(`
        SELECT COUNT(1)+1 AS N FROM dbo.ReceivedPayment
        WHERE CAST(RPCreatedAt AS DATE) = CAST(GETDATE() AS DATE)
          AND RPRemarks LIKE '%[SalePayment]%'
      `);
      const seq = String(seqRes.recordset[0].N).padStart(3, "0");
      finalDocNo = `SP-${dateStr}-${seq}`;
    }

    // ── Sale-Invoice workflow validations ─────────────────────────────────────
    if (SourceSaleInvoiceId) {
      const siId = parseInt(SourceSaleInvoiceId, 10);

      // 1. Mode must be Cash
      const effectiveMode = (RPMode || "").trim();
      if (effectiveMode !== "Cash") {
        const err = new Error(
          "Sale Invoice payments must use Cash mode only. Other payment modes are disabled for this workflow.",
        );
        err.status = 400;
        throw err;
      }

      // 2. The deposit bank must be the Dummy Bank
      const dummyBank = await pool
        .request()
        .query(
          "SELECT TOP 1 LHeadId, LHeadName FROM dbo.AccountHeadMaster WHERE LHeadCode = 'DUMMY-BANK' AND Status = 'Approved'",
        );
      if (!dummyBank.recordset.length) {
        const err = new Error(
          "Dummy Bank account not found. Please contact your administrator.",
        );
        err.status = 500;
        throw err;
      }
      const dummyBankId = dummyBank.recordset[0].LHeadId;
      const dummyBankName = dummyBank.recordset[0].LHeadName;

      // Override whatever the client sent — Dummy Bank is always the deposit target
      if (
        RPDepositBankId &&
        parseInt(RPDepositBankId, 10) !== dummyBankId
      ) {
        const err = new Error(
          `Sale Invoice payments must be deposited to the Dummy Bank (${dummyBankName}). Other deposit accounts are not allowed for this workflow.`,
        );
        err.status = 400;
        throw err;
      }

      // 3. The invoice must exist and not be already Paid
      const siCheck = await pool
        .request()
        .input("SIID", sql.Int, siId)
        .query(
          "SELECT SaleInvoiceID, Amount, AmountReceived, PaymentStatus FROM dbo.SaleInvoices WHERE SaleInvoiceID = @SIID AND IsDeleted = 0",
        );
      if (!siCheck.recordset.length) {
        const err = new Error("Sale Invoice not found.");
        err.status = 404;
        throw err;
      }
      if (siCheck.recordset[0].PaymentStatus === "Paid") {
        const err = new Error("This Sale Invoice is already fully paid.");
        err.status = 400;
        throw err;
      }

      // Force-set deposit bank to Dummy Bank regardless of client payload
      body.RPDepositBankId = dummyBankId;
      body.RPDepositBankName = dummyBankName;
    }

    const req2 = pool
      .request()
      .input("RPCompanyName", sql.NVarChar(255), RPCompanyName || null)
      .input("RPReceivedFrom", sql.NVarChar(255), RPReceivedFrom || "")
      .input("RPProjectName", sql.NVarChar(255), RPProjectName || "")
      // RPDocDate is NOT NULL — a caller that omits it (e.g. CRM's
      // createReceiptForMilestone when the payment form doesn't collect a
      // date) must not crash the insert; default to today, same fallback
      // already used for the SalePayment doc-number branch above. Bug: this
      // previously inserted NULL, 500-ing the whole request before the
      // ReceivedPayment row (and thus the approval-queue entry) was ever
      // created — CRM payment submissions silently never reached approval.
      .input("RPDocDate", sql.Date, RPDocDate || new Date().toISOString().slice(0, 10))
      .input("RPMode", sql.NVarChar(50), RPMode || "Cash")
      .input("RPAmount", sql.Decimal(18, 2), Number(RPAmount) || 0)
      .input("RPBankName", sql.NVarChar(255), RPBankName || null)
      .input("RPTransactionID", sql.NVarChar(255), RPTransactionID || null)
      .input("RPCheckNumber", sql.NVarChar(100), RPCheckNumber || null)
      .input("RPChequeDate", sql.Date, RPChequeDate || null)
      .input("RPIsPostDated", sql.Bit, RPIsPostDated ? 1 : 0)
      .input("RPRemarks", sql.NVarChar(sql.MAX), RPRemarks || null)
      .input("RPIsEmi", sql.Bit, RPIsEmi ? 1 : 0)
      .input("RPEmiTotal", sql.Decimal(18, 2), RPEmiTotal || null)
      .input("RPEmiMonths", sql.Int, RPEmiMonths || null)
      .input("RPEmiStartDate", sql.NVarChar(30), RPEmiStartDate || null)
      .input(
        "RPEmiSchedule",
        sql.NVarChar(sql.MAX),
        RPEmiSchedule ? JSON.stringify(RPEmiSchedule) : null,
      )
      .input(
        "RPEmiPaying",
        sql.NVarChar(sql.MAX),
        RPEmiPaying ? JSON.stringify(RPEmiPaying) : null,
      )
      .input("RPCreatedBy", sql.NVarChar(100), createdBy)
      .input("RPDocNo", sql.NVarChar(100), finalDocNo || null)
      .input("RPFinYear", sql.NVarChar(20), effectiveFinYear || null)
      .input("RPDocTypeId", sql.Int, RPDocTypeId || null)
      .input("RPCompanyId", sql.Int, RPCompanyId || null)
      .input("RPProjectId", sql.Int, RPProjectId || null)
      .input("RPCustomerName", sql.NVarChar(255), RPCustomerName || null)
      .input(
        "RPDepositBankId",
        sql.Int,
        body.RPDepositBankId
          ? parseInt(body.RPDepositBankId, 10)
          : RPDepositBankId
          ? parseInt(RPDepositBankId, 10)
          : null,
      )
      .input(
        "RPDepositBankName",
        sql.NVarChar(255),
        body.RPDepositBankName || RPDepositBankName || null,
      )
      // ── Sale-Order workflow ──────────────────────────────────────────────────
      .input(
        "SourceSaleInvoiceId",
        sql.Int,
        SourceSaleInvoiceId !== undefined && SourceSaleInvoiceId !== null && SourceSaleInvoiceId !== "" ? parseInt(SourceSaleInvoiceId, 10) : null,
      )
      .input(
        "SourceSaleInvoiceDocNo",
        sql.NVarChar(100),
        SourceSaleInvoiceDocNo || null,
      )
      .input("ContractId", sql.Int, ContractId ? parseInt(ContractId, 10) : null)
      .input("CrmMilestoneId", sql.Int, CrmMilestoneId != null && CrmMilestoneId !== "" ? parseInt(CrmMilestoneId, 10) : null)
      .input("CrmBookingId", sql.Int, CrmBookingId != null && CrmBookingId !== "" ? parseInt(CrmBookingId, 10) : null)
      .input("CrmApplicationId", sql.Int, CrmApplicationId != null && CrmApplicationId !== "" ? parseInt(CrmApplicationId, 10) : null);

    const extraCols = `, RPDocNo, RPFinYear, RPDocTypeId, RPCompanyId, RPProjectId, RPCustomerName, RPDepositBankId, RPDepositBankName, SourceSaleInvoiceId, SourceSaleInvoiceDocNo, ContractId, RPChequeDate, RPIsPostDated, CrmMilestoneId, CrmBookingId, CrmApplicationId`;
    const extraVals = `, @RPDocNo, @RPFinYear, @RPDocTypeId, @RPCompanyId, @RPProjectId, @RPCustomerName, @RPDepositBankId, @RPDepositBankName, @SourceSaleInvoiceId, @SourceSaleInvoiceDocNo, @ContractId, @RPChequeDate, @RPIsPostDated, @CrmMilestoneId, @CrmBookingId, @CrmApplicationId`;

    const crmBookingInsert = CrmBookingId != null;
    const result = await req2.query(`
      INSERT INTO dbo.ReceivedPayment (
        RPCompanyName, RPReceivedFrom, RPProjectName, RPDocDate, RPMode,
        RPAmount, RPBankName, RPTransactionID, RPCheckNumber, RPRemarks,
        RPIsEmi, RPEmiTotal, RPEmiMonths, RPEmiStartDate, RPEmiSchedule, RPEmiPaying,
        RPStatus, RPCreatedBy, RPCreatedAt ${extraCols}
      )
      OUTPUT INSERTED.*
      ${crmBookingInsert ? `
        SELECT @RPCompanyName, @RPReceivedFrom, @RPProjectName, @RPDocDate, @RPMode,
          @RPAmount, @RPBankName, @RPTransactionID, @RPCheckNumber, @RPRemarks,
          @RPIsEmi, @RPEmiTotal, @RPEmiMonths, @RPEmiStartDate, @RPEmiSchedule, @RPEmiPaying,
          'Draft', @RPCreatedBy, GETDATE() ${extraVals}
        FROM dbo.CrmBooking crmBooking WITH (UPDLOCK, HOLDLOCK)
        WHERE crmBooking.Id = @CrmBookingId AND crmBooking.IsActive = 1
          AND crmBooking.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
      ` : `
        VALUES (
          @RPCompanyName, @RPReceivedFrom, @RPProjectName, @RPDocDate, @RPMode,
          @RPAmount, @RPBankName, @RPTransactionID, @RPCheckNumber, @RPRemarks,
          @RPIsEmi, @RPEmiTotal, @RPEmiMonths, @RPEmiStartDate, @RPEmiSchedule, @RPEmiPaying,
          'Draft', @RPCreatedBy, GETDATE() ${extraVals}
        )
      `}
    `);

    if (crmBookingInsert && !result.recordset.length) {
      const err = new Error("This booking is no longer active; the payment was not submitted.");
      err.status = 409;
      throw err;
    }

    const row = result.recordset[0];

    // Auto-submit: Draft -> Pending immediately, same pattern every other
    // module in this codebase uses (Material Requests, Vehicle In/Out,
    // Debit Note, …) — no manual "Submit for Approval" step required after
    // creation. Harmless no-op for callers that promote/approve the row
    // themselves right after (crmPayments.js's own Draft->Pending, or
    // interCompanyTransfer.js's straight-to-Approved auto-receipt) — the
    // WHERE RPStatus='Draft' guard means only the first transition sticks.
    if (row?.RPPaymentID) {
      await pool
        .request()
        .input("rpid", sql.Int, row.RPPaymentID)
        .query("UPDATE dbo.ReceivedPayment SET RPStatus = 'Pending' WHERE RPPaymentID = @rpid AND RPStatus = 'Draft'");
      row.RPStatus = "Pending";
    }

    if (finalDocNo && row?.RPPaymentID) {
      await backPatchRecordId(pool, sql, finalDocNo, "ReceivedPayment", row.RPPaymentID);
    }

    // ── Recalculate Sale Invoice PaymentStatus ────────────────────────────────
    if (SourceSaleInvoiceId) {
      const { recalcInvoicePaymentStatus } = require("./saleInvoices");
      await recalcInvoicePaymentStatus(pool, parseInt(SourceSaleInvoiceId, 10));
    }

    // ── Contract Master: record as an advance ONLY when this payment isn't
    // already tied to a specific invoice — a payment against a real invoice
    // settles that invoice directly and has nothing to allocate later.
    if (ContractId && !SourceSaleInvoiceId) {
      const { recordAdvance } = require("../services/contractLedger");
      await recordAdvance(pool, {
        contractId: parseInt(ContractId, 10),
        sourceType: "ReceivedPayment",
        sourceId: row.RPPaymentID,
        sourceDocNo: row.RPDocNo,
        amount: Number(RPAmount) || 0,
        createdBy,
      });
    }

    return row;
}

router.post("/", requirePageRight("received-payment", "create"), async (req, res) => {
  try {
    const createdBy = req.user?.name || req.user?.email || null;
    const pool = getPool();
    if (!(await assertProjectRawAllowed(req, res, req.body?.RPProjectId))) return;
    const row = await createReceivedPaymentInternal(pool, req.body, createdBy);
    await invalidateReceivedPaymentWorkflowCaches();
    res.status(201).json(row);
  } catch (err) {
    console.error("POST /received-payment error:", err);
    res.status(err.status || 500).json({ error: err.status ? err.message : "Failed to create received payment" });
  }
});

// ── PUT /:id ──────────────────────────────────────────────────────────────────
router.put("/:id", requirePageRight("received-payment", "edit"), async (req, res) => {
  try {
    const { id } = req.params;
    if (!(await assertProjectRawAllowed(req, res, req.body?.RPProjectId))) return;
    const {
      RPCompanyName,
      RPCompanyId,
      RPReceivedFrom,
      RPCustomerName,
      RPProjectName,
      RPProjectId,
      RPDocDate,
      RPFinYear,
      RPMode,
      RPAmount,
      RPBankName,
      RPTransactionID,
      RPCheckNumber,
      RPChequeDate,
      RPIsPostDated,
      RPRemarks,
      RPDepositBankId,
      RPDepositBankName,
      RPIsEmi,
      RPEmiTotal,
      RPEmiMonths,
      RPEmiStartDate,
      RPEmiSchedule,
      RPEmiPaying,
    } = req.body;

    const updatedBy = req.user?.name || req.user?.email || null;
    const pool = getPool();
    const beforeSnapshot = await snapshotRow(pool, "dbo.ReceivedPayment", "RPPaymentID", id);
    const wasApproved = beforeSnapshot?.RPStatus === "Approved";
    const refusal = wasApproved ? await postApprovalRefusal(req, "received-payment", "Received Payment") : null;
    if (refusal) return res.status(403).json({ error: refusal });

    // CRM approval writes a separate on-account deposit and GL posting keyed
    // by that deposit. Re-queuing an approved source row without reversing and
    // rebuilding those linked records would leave amount/bank/status data out
    // of sync while the old CRM GL entry remains live. Bounce/reversal is the
    // supported path for correcting an already-approved CRM receipt.
    if (wasApproved && (beforeSnapshot?.CrmBookingId != null || beforeSnapshot?.CrmMilestoneId != null)) {
      return res.status(409).json({
        error: "This CRM-linked receipt is already approved and posted. Use the payment bounce/reversal workflow before entering a corrected replacement.",
      });
    }

    // Editing an already-Approved payment must go back through approval —
    // this UPDATE never touched RPStatus before, so an edited-Approved
    // receipt silently stayed Approved with no re-approval and no GL
    // reversal. Mirrors journalVoucher.js's wasApproved handling. Only
    // reverses the standard (non-CRM) posting path. CRM-linked approved
    // receipts were rejected above because their linked CRM records need a
    // separate source-aware reversal.
    if (wasApproved) {
      const { reversePostingBySource } = require("../services/generalLedger");
      await reversePostingBySource(pool, "ReceivedPayment", id);
    }

    const extraSet = `, RPCompanyId=@RPCompanyId, RPProjectId=@RPProjectId,
      RPCustomerName=@RPCustomerName, RPFinYear=@RPFinYear,
      RPDepositBankId=@RPDepositBankId, RPDepositBankName=@RPDepositBankName`;

    const result = await pool
      .request()
      .input("id", sql.Int, id)
      .input("RPCompanyName", sql.NVarChar(255), RPCompanyName || null)
      .input("RPReceivedFrom", sql.NVarChar(255), RPReceivedFrom || "")
      .input("RPProjectName", sql.NVarChar(255), RPProjectName || "")
      // RPDocDate is NOT NULL — an edit that omits it must not blank out the
      // date the record was originally created with; COALESCE against the
      // existing value in the SET clause below instead of overwriting it.
      .input("RPDocDate", sql.Date, RPDocDate || null)
      .input("RPMode", sql.NVarChar(50), RPMode || "Cash")
      .input("RPAmount", sql.Decimal(18, 2), Number(RPAmount) || 0)
      .input("RPBankName", sql.NVarChar(255), RPBankName || null)
      .input("RPTransactionID", sql.NVarChar(255), RPTransactionID || null)
      .input("RPCheckNumber", sql.NVarChar(100), RPCheckNumber || null)
      .input("RPChequeDate", sql.Date, RPChequeDate || null)
      .input("RPIsPostDated", sql.Bit, RPIsPostDated ? 1 : 0)
      .input("RPRemarks", sql.NVarChar(sql.MAX), RPRemarks || null)
      .input("RPIsEmi", sql.Bit, RPIsEmi ? 1 : 0)
      .input("RPEmiTotal", sql.Decimal(18, 2), RPEmiTotal || null)
      .input("RPEmiMonths", sql.Int, RPEmiMonths || null)
      .input("RPEmiStartDate", sql.NVarChar(30), RPEmiStartDate || null)
      .input(
        "RPEmiSchedule",
        sql.NVarChar(sql.MAX),
        RPEmiSchedule ? JSON.stringify(RPEmiSchedule) : null,
      )
      .input(
        "RPEmiPaying",
        sql.NVarChar(sql.MAX),
        RPEmiPaying ? JSON.stringify(RPEmiPaying) : null,
      )
      .input("RPUpdatedBy", sql.NVarChar(150), updatedBy)
      .input("RPCompanyId", sql.Int, RPCompanyId || null)
      .input("RPProjectId", sql.Int, RPProjectId || null)
      .input("RPCustomerName", sql.NVarChar(255), RPCustomerName || null)
      .input("RPDepositBankId", sql.Int, RPDepositBankId ? parseInt(RPDepositBankId, 10) : null)
      .input("RPDepositBankName", sql.NVarChar(255), RPDepositBankName || null)
      .input("RPFinYear", sql.NVarChar(20), RPFinYear || null).query(`
        UPDATE dbo.ReceivedPayment SET
          ${wasApproved ? "RPStatus        = 'Pending'," : ""}
          RPCompanyName   = @RPCompanyName,
          RPReceivedFrom  = @RPReceivedFrom,
          RPProjectName   = @RPProjectName,
          RPDocDate       = COALESCE(@RPDocDate, RPDocDate),
          RPMode          = @RPMode,
          RPAmount        = @RPAmount,
          RPBankName      = @RPBankName,
          RPTransactionID = @RPTransactionID,
          RPCheckNumber   = @RPCheckNumber,
          RPChequeDate    = @RPChequeDate,
          RPIsPostDated   = @RPIsPostDated,
          RPRemarks       = @RPRemarks,
          RPIsEmi         = @RPIsEmi,
          RPEmiTotal      = @RPEmiTotal,
          RPEmiMonths     = @RPEmiMonths,
          RPEmiStartDate  = @RPEmiStartDate,
          RPEmiSchedule   = @RPEmiSchedule,
          RPEmiPaying     = @RPEmiPaying,
          RPUpdatedBy     = @RPUpdatedBy,
          RPUpdatedAt     = GETDATE()
          ${extraSet}
        OUTPUT INSERTED.*
        WHERE RPPaymentID = @id
      `);

    if (result.recordset.length === 0)
      return res.status(404).json({ error: "Not found" });

    // Recalc invoice status if this payment is linked to a sale invoice
    const updated = result.recordset[0];
    // A CRM payment changed while it waits: the steps already given were for the old figures, so it is checked again
    // from the first step (Approval Setup "crm-customer-payment"; a receipt with one step is unaffected).
    if (updated.RPStatus === "Pending" && updated.CrmBookingId != null) {
      await restartReceivedPaymentSteps(parseInt(id, 10), req.user?.role, req.user?.email, actorId(req));
    }
    if (updated.SourceSaleInvoiceId) {
      const { recalcInvoicePaymentStatus } = require("./saleInvoices");
      await recalcInvoicePaymentStatus(pool, updated.SourceSaleInvoiceId);
    }

    await invalidateReceivedPaymentWorkflowCaches();

    if (wasApproved && beforeSnapshot) {
      try {
        await recordAmendment({
          refDocType: "received-payment",
          refDocId: parseInt(id, 10),
          refDocNo: updated.RPDocNo || String(id),
          projectName: updated.RPProjectName || beforeSnapshot.RPProjectName,
          companyName: updated.RPCompanyName || beforeSnapshot.RPCompanyName,
          changedBy: updatedBy,
          before: beforeSnapshot,
          after: updated,
        });
      } catch (logErr) {
        console.error("Amendment log error (received-payment):", logErr.message);
      }
    }

    res.json(result.recordset[0]);
  } catch (err) {
    console.error("PUT /received-payment error:", err);
    res.status(500).json({ error: "Failed to update" });
  }
});

// ── DELETE /:id ───────────────────────────────────────────────────────────────
router.delete("/:id", requirePageRight("received-payment", "delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid payment id" });
  }
  const pool = getPool();
  const tx = new sql.Transaction(pool);
  let txDone = false;

  try {
    await tx.begin();

    const existing = await new sql.Request(tx).input("id", sql.Int, id).query(`
      SELECT RPPaymentID, SourceSaleInvoiceId
      FROM dbo.ReceivedPayment
      WHERE RPPaymentID = @id
    `);

    if (existing.recordset.length === 0) {
      await tx.rollback();
      txDone = true;
      return res.status(404).json({ error: "Received payment not found" });
    }

    const linkedSIId = existing.recordset[0].SourceSaleInvoiceId;

    // Reverse whatever GL this payment posted at approval (SourceType
    // 'ReceivedPayment', SourceId = RPPaymentID — see generalLedger.js's
    // postReceivedPaymentApproval) before hard-deleting it. Previously
    // skipped, so a deleted receipt's GeneralLedgerEntry rows survived with
    // IsReversed=0 forever, inflating every ledger/report reading off that
    // table. Same fix already applied to loanSanction.js's DELETE.
    const { reversePostingBySource } = require("../services/generalLedger");
    await reversePostingBySource(tx, "ReceivedPayment", id);

    // A CRM customer's payment: the booking stops counting it (its milestones reopen, its own ledger entry is reversed
    // and its money receipt goes back to CRM), in this same transaction.
    const crm = await require("../services/crmBouncedPayment")
      .unwindBouncedCrmPayment(pool, id, "Payment deleted in Finance", actorId(req) ?? null, { deletedIn: tx });

    await new sql.Request(tx).input("id", sql.Int, id).query(`
      DELETE FROM dbo.BankReconciliation
      WHERE SourceType = 'RECEIVED' AND SourceID = @id
    `);

    const deleted = await new sql.Request(tx).input("id", sql.Int, id).query(`
      DELETE FROM dbo.ReceivedPayment
      WHERE RPPaymentID = @id
    `);

    if ((deleted.rowsAffected?.[0] || 0) === 0) {
      await tx.rollback();
      txDone = true;
      return res.status(404).json({ error: "Received payment not found" });
    }

    await tx.commit();
    txDone = true;

    // Recalculate invoice status after deleting the payment
    if (linkedSIId) {
      const { recalcInvoicePaymentStatus } = require("./saleInvoices");
      await recalcInvoicePaymentStatus(pool, linkedSIId);
    }

    if (crm.settleBookingId) await require("./crmPayments").autoApplyOnAccountIfFullyFunded(pool, crm.settleBookingId, null, "system");

    await invalidateReceivedPaymentWorkflowCaches();
    res.json({ success: true, message: "Received payment deleted", ...(crm.crm ? { crm: { bookingId: crm.bookingId, reversed: crm.reversed, invoicesToReview: crm.invoices || [] } } : {}) });
  } catch (err) {
    try {
      if (!txDone) await tx.rollback();
    } catch {}
    console.error("DELETE /received-payment error:", err);
    res.status(500).json({ error: err.message || "Failed to delete" });
  }
});

// ── PATCH /:id/submit ─────────────────────────────────────────────────────────
// Sets status = 'Pending' so it appears in the admin Approval Inbox
router.patch("/:id/submit", requirePageRight("received-payment", "edit"), async (req, res) => {
  try {
    const { id } = req.params;
    const submittedBy = req.user?.name || req.user?.email || null;
    const pool = getPool();

    const check = await pool
      .request()
      .input("id", sql.Int, id)
      .query(`SELECT RPStatus FROM dbo.ReceivedPayment WHERE RPPaymentID = @id`);

    if (check.recordset.length === 0)
      return res.status(404).json({ error: "Payment not found" });

    const current = check.recordset[0].RPStatus;
    if (current === "Pending")
      return res.json({ success: true, message: "Already pending approval" });
    if (current !== "Draft")
      return res
        .status(400)
        .json({ error: `Cannot submit: status is '${current}'` });

    await pool
      .request()
      .input("id", sql.Int, id)
      .input("by", sql.NVarChar(150), submittedBy).query(`
        UPDATE dbo.ReceivedPayment
        SET RPStatus = 'Pending', RPUpdatedBy = @by, RPUpdatedAt = GETDATE()
        WHERE RPPaymentID = @id
      `);

    await invalidateReceivedPaymentWorkflowCaches();
    res.json({ success: true, message: "Submitted for approval" });
  } catch (err) {
    console.error("PATCH /submit error:", err);
    res.status(500).json({ error: "Submit failed" });
  }
});

// ── PATCH /:id/deposit-bank (Accounts) ───────────────────────────────────────
// CRM payments are entered in CRM WITHOUT a deposit bank (the CRM user
// receives the cheque but doesn't decide where it is banked). Accounts sets
// the bank here, on the Pending Received Payment, before it can be approved
// (PUT /:id/approve refuses a CRM payment with no bank). Deliberately a
// narrow action: it changes ONLY the deposit bank — amount, mode and cheque
// details came from CRM and stay as entered.
router.patch("/:id/deposit-bank", requirePageRight("received-payment", "edit"), async (req, res) => {
  const pid = parseInt(req.params.id, 10);
  const bankId = parseInt(req.body?.RPDepositBankId, 10);
  if (!Number.isInteger(pid) || pid <= 0) return res.status(400).json({ error: "Invalid id" });
  if (!Number.isInteger(bankId) || bankId <= 0) return res.status(400).json({ error: "Select a deposit bank" });
  const by = req.user?.name || req.user?.email || null;
  try {
    const pool = getPool();
    const bank = await pool.request().input("b", sql.Int, bankId).query(`
      SELECT LHeadId, LHeadName FROM dbo.AccountHeadMaster
      WHERE LHeadId = @b AND LHeadType = 'B' AND ISNULL(LHeadStatus, 1) = 1
    `);
    if (!bank.recordset.length) return res.status(400).json({ error: "That account is not an active bank account" });

    const r = await pool.request()
      .input("id", sql.Int, pid)
      .input("bid", sql.Int, bankId)
      .input("bname", sql.NVarChar(255), bank.recordset[0].LHeadName)
      .input("by", sql.NVarChar(150), by)
      .query(`
        UPDATE dbo.ReceivedPayment
        SET RPDepositBankId = @bid, RPDepositBankName = @bname, RPUpdatedBy = @by, RPUpdatedAt = GETDATE()
        OUTPUT INSERTED.RPPaymentID, INSERTED.RPDocNo, INSERTED.RPDepositBankId, INSERTED.RPDepositBankName
        WHERE RPPaymentID = @id AND RPStatus = 'Pending' AND CrmBookingId IS NOT NULL
      `);
    if (!r.recordset.length) {
      const cur = await pool.request().input("id", sql.Int, pid)
        .query("SELECT RPStatus, CrmBookingId FROM dbo.ReceivedPayment WHERE RPPaymentID = @id");
      if (!cur.recordset.length) return res.status(404).json({ error: "Received payment not found" });
      if (cur.recordset[0].CrmBookingId == null) return res.status(400).json({ error: "Only customer (CRM) payments get their deposit bank set here." });
      return res.status(400).json({ error: `The deposit bank can only be set while the payment is Pending (it is ${cur.recordset[0].RPStatus})` });
    }
    try {
      const { logAudit } = require("../utils/auditLog");
      await logAudit({ module: "ReceivedPayment", recordId: pid, recordNo: r.recordset[0].RPDocNo, action: `Deposit bank set: ${bank.recordset[0].LHeadName}`, changedBy: req.user?.userId ?? null });
    } catch (auditErr) { console.error("[received-payment] deposit-bank audit log failed:", auditErr.message); }
    await invalidateReceivedPaymentWorkflowCaches();
    res.json({ success: true, ...r.recordset[0] });
  } catch (err) {
    console.error("PATCH /received-payment/:id/deposit-bank error:", err);
    res.status(500).json({ error: "Failed to set the deposit bank" });
  }
});

// ── PUT /:id/approve (approver roles only — called from Approval Inbox) ──────
router.put("/:id/approve", allowApprover, async (req, res) => {
  const pid = parseInt(req.params.id, 10);
  if (!Number.isFinite(pid))
    return res.status(400).json({ error: "Invalid id" });
  const actor = req.user?.name || req.user?.email || null;
  const actorUserId = Number(req.user?.userId ?? req.user?.id) || null;
  const pool = getPool();

  // Lock + guard the status change: only a Pending receipt can be approved,
  // and the row lock serialises concurrent approvals so the same receipt
  // can't be approved twice (which would otherwise re-run GL posting).
  // CRM-linked rows (see migration 269) also get their predecessor-milestone
  // rule re-checked here, INSIDE this same transaction — a second payment
  // approved before its own predecessor's approval must be refused outright
  // (RPStatus stays Pending, rolled back with a clear reason) rather than
  // silently approved into a milestone schedule that's still out of order.
  const tx = new sql.Transaction(pool);
  let crmRow = null;
  try {
    await tx.begin();
    const cur = await tx.request().input("id", sql.Int, pid).query(`
      SELECT RPStatus, RPAmount, RPDocDate, RPMode, RPTransactionID, RPChequeDate, RPRemarks,
             RPDepositBankId, RPDepositBankName, CrmMilestoneId, CrmBookingId, CrmApplicationId
      FROM dbo.ReceivedPayment WITH (UPDLOCK, HOLDLOCK)
      WHERE RPPaymentID=@id
    `);
    if (!cur.recordset.length) {
      await tx.rollback();
      return res.status(404).json({ error: "Received payment not found" });
    }
    const status = cur.recordset[0].RPStatus;
    if (status !== "Pending") {
      await tx.rollback();
      return res
        .status(400)
        .json({ error: `Cannot approve from status "${status}"` });
    }

    if (cur.recordset[0].CrmMilestoneId != null) {
      const target = await tx.request().input("mid", sql.Int, cur.recordset[0].CrmMilestoneId)
        .query("SELECT BookingId, MilestoneNo FROM dbo.CrmPaymentMilestone WHERE Id = @mid");
      const targetRow = target.recordset[0];
      // Same virtual-coverage predecessor check as crmPayments.js
      // (createReceiptForMilestone / applyCrmMilestonePaymentApproval) — real
      // Status can't gate this, since Milestone 1 itself only becomes Paid
      // once the WHOLE booking (money for every later milestone included) is
      // already on-account. Checking real Status here would make it
      // impossible to ever approve a payment past Milestone 1.
      // Entries still waiting for verification count, so Finance can verify
      // a booking's payments in any order (crmOnAccountCoverage.js).
      // A cancelled booking's payment goes to its refund (crmPayments.js
      // holdIfBookingCancelled), so the old schedule's order doesn't apply.
      const bookingCancelled = targetRow && (await tx.request().input("bid", sql.Int, targetRow.BookingId)
        .query("SELECT 1 AS x FROM dbo.CrmBooking WHERE Id = @bid AND Status = 'Cancelled'")).recordset.length > 0;
      if (targetRow && !bookingCancelled && !(await areEarlierMilestonesCoveredByOnAccount(tx, targetRow.BookingId, targetRow.MilestoneNo, { withPendingVerification: true }))) {
        const predecessor = await tx.request()
          .input("mid", sql.Int, cur.recordset[0].CrmMilestoneId).query(`
            SELECT TOP 1 p.MilestoneName
            FROM dbo.CrmPaymentMilestone m
            JOIN dbo.CrmPaymentMilestone p ON p.BookingId = m.BookingId AND p.MilestoneNo < m.MilestoneNo
            WHERE m.Id = @mid AND p.Status NOT IN ('Paid', 'Waived')
            ORDER BY p.MilestoneNo
          `);
        await tx.rollback();
        return res.status(400).json({ error: `Cannot approve — "${predecessor.recordset[0]?.MilestoneName || "an earlier milestone"}" is still due first` });
      }
    }

    // CRM-linked rows (milestone payment or on-account deposit) post to GL
    // the moment this approval commits (applyCrmMilestonePaymentApproval /
    // applyCrmOnAccountPaymentApproval below), debiting whatever bank is on
    // this row right now — with no bank, that posting either fails outright
    // or (older code) silently fell back to a proxy clearing account
    // ("CRM Collections A/c"), producing a real-looking asset balance that
    // doesn't correspond to any actual bank. Reject the approval itself
    // instead of letting it commit and only discovering the gap later —
    // same rollback-with-clear-reason pattern as the predecessor-milestone
    // check above.
    if (cur.recordset[0].CrmBookingId != null && !cur.recordset[0].RPDepositBankId) {
      await tx.rollback();
      return res.status(400).json({
        error: "This payment has no Deposit Bank set — add one before approving so it posts to the correct GL account.",
      });
    }

    // The receipt's step, read again under the row lock (another approver may have just acted).
    const step = await receivedPaymentStep(pid, tx, { restart: true });
    if (!userMatchesLevel(step?.levelDef, req.user?.role, actorUserId)) {
      await tx.rollback();
      return res.status(403).json({ error: stepRefusal(step) });
    }
    if (step.total > 1) {
      await writeAuditLog(RP_TABLE, pid, step.level, req.user?.role || null, req.user?.email || null, "Approved", null, tx, actorUserId);
      if (step.level < step.total) {
        // Not the last step: the sign-off is recorded and the payment waits for the next step. Nothing counts or
        // posts to the ledger yet — that happens only at the last step, below.
        await tx.commit();
        await invalidateReceivedPaymentWorkflowCaches();
        const next = step.defs[step.level];
        return res.json({ success: true, newStatus: "Pending", level: step.level, totalLevels: step.total,
          message: `Step ${step.level} of ${step.total} approved — now waiting for ${next?.label || `step ${step.level + 1}`}.` });
      }
    }

    await tx
      .request()
      .input("id", sql.Int, pid)
      .input("by", sql.NVarChar(150), actor).query(`
        UPDATE dbo.ReceivedPayment
        SET RPStatus='Approved', RPApprovedBy=@by, RPApprovedAt=GETDATE()
        WHERE RPPaymentID=@id
      `);
    crmRow = { RPPaymentID: pid, ...cur.recordset[0] };
    await tx.commit();
  } catch (err) {
    try {
      await tx.rollback();
    } catch {
      /* best-effort */
    }
    console.error("PUT /:id/approve error:", err);
    return res.status(500).json({ error: "Approval failed" });
  }

  // CRM-linked rows never go through the generic postReceivedPaymentApproval
  // GL path below — applyCrmMilestonePaymentApproval does the CRM-specific
  // receipt/rollup/GL posting instead (crmLedger.js's postCrmReceiptToGL,
  // not the generic customer-name-matched GL posting), same as when
  // createReceiptForMilestone posted directly before this approval detour
  // existed. Never allowed to fail the approval itself; outcome logged the
  // same way GL posting failures already are everywhere else.
  if (crmRow?.CrmMilestoneId != null) {
    let brokerWarning = null, crmWarning = null;
    try {
      const { applyCrmMilestonePaymentApproval } = require("./crmPayments");
      const outcome = await applyCrmMilestonePaymentApproval(pool, crmRow, actorUserId, actor);
      brokerWarning = outcome?.brokerWarning || null;
      await recordGLPosting("crm-received-payment", pid, outcome, actor);
    } catch (crmErr) {
      await recordGLPosting("crm-received-payment", pid, { failed: true, reason: crmErr.message }, actor);
      // CRM side-effects failed (milestone not updated, no receipt row, no GL).
      // Finance approval is committed; surface as warning so staff can investigate.
      crmWarning = `CRM payment side-effects failed: ${crmErr.message}. Please notify admin to reconcile.`;
      console.error("[receivedPayment] CRM milestone approval side-effects failed for RP", pid, "—", crmErr.message);
    }
    await invalidateReceivedPaymentWorkflowCaches();
    return res.json({ success: true, brokerWarning, crmWarning });
  }

  // CrmBookingId set but no CrmMilestoneId — a manual on-account deposit
  // (POST /booking/:id/on-account in crmPayments.js), not a payment against
  // a specific milestone. Same detour as the branch above: the real
  // CrmOnAccountPayment insert/GL/auto-sweep only happens here, once
  // approved, instead of when it was originally submitted.
  if (crmRow?.CrmBookingId != null) {
    let crmWarning = null;
    try {
      const { applyCrmOnAccountPaymentApproval } = require("./crmPayments");
      const outcome = await applyCrmOnAccountPaymentApproval(pool, crmRow, actorUserId, actor);
      await recordGLPosting("crm-received-payment", pid, outcome, actor);
    } catch (crmErr) {
      await recordGLPosting("crm-received-payment", pid, { failed: true, reason: crmErr.message }, actor);
      crmWarning = `CRM on-account deposit side-effects failed: ${crmErr.message}. Please notify admin to reconcile.`;
      console.error("[receivedPayment] CRM on-account approval side-effects failed for RP", pid, "—", crmErr.message);
    }
    await invalidateReceivedPaymentWorkflowCaches();
    return res.json({ success: true, crmWarning });
  }

  // GL posting AFTER the status commit (postVoucher has its own transaction),
  // with the outcome recorded so an approved-but-unposted receipt is findable
  // (dbo.GLPostingLog — see migration 154), mirroring the approval engine.
  try {
    const outcome = await postReceivedPaymentApproval(pool, pid, actor);
    await recordGLPosting("received-payment", pid, outcome, actor);
  } catch (glErr) {
    await recordGLPosting(
      "received-payment",
      pid,
      { failed: true, reason: glErr.message },
      actor,
    );
  }

  await invalidateReceivedPaymentWorkflowCaches();
  res.json({ success: true });
});

// ── PUT /:id/reject (approver roles only — called from Approval Inbox) ───────
router.put("/:id/reject", allowApprover, async (req, res) => {
  const pid = parseInt(req.params.id, 10);
  if (!Number.isFinite(pid))
    return res.status(400).json({ error: "Invalid id" });
  const { note } = req.body;
  const actor = req.user?.name || req.user?.email || null;
  const pool = getPool();

  const tx = new sql.Transaction(pool);
  let rejected = null;
  try {
    await tx.begin();
    const cur = await tx.request().input("id", sql.Int, pid).query(`
      SELECT RPStatus, RPDocNo, RPAmount, RPCreatedBy, CrmBookingId FROM dbo.ReceivedPayment WITH (UPDLOCK, HOLDLOCK)
      WHERE RPPaymentID=@id
    `);
    if (!cur.recordset.length) {
      await tx.rollback();
      return res.status(404).json({ error: "Received payment not found" });
    }
    rejected = cur.recordset[0];
    const status = cur.recordset[0].RPStatus;
    // A receipt already posted to the ledger must not be silently rejected —
    // that would strand the GL entry. Only Pending can be rejected.
    if (status !== "Pending") {
      await tx.rollback();
      return res
        .status(400)
        .json({ error: `Cannot reject from status "${status}"` });
    }
    const step = await receivedPaymentStep(pid, tx);
    if (!userMatchesLevel(step?.levelDef, req.user?.role, actorId(req))) {
      await tx.rollback();
      return res.status(403).json({ error: stepRefusal(step) });
    }
    if (step.total > 1) await writeAuditLog(RP_TABLE, pid, step.level, req.user?.role || null, req.user?.email || null, "Rejected", note || null, tx, actorId(req));
    await tx
      .request()
      .input("id", sql.Int, pid)
      .input("by", sql.NVarChar(150), actor)
      .input("note", sql.NVarChar(500), note || null).query(`
        UPDATE dbo.ReceivedPayment
        SET RPStatus='Rejected', RPRejectedBy=@by, RPRejectedAt=GETDATE(), RPRejectionNote=@note
        WHERE RPPaymentID=@id
      `);
    await tx.commit();
  } catch (err) {
    try {
      await tx.rollback();
    } catch {
      /* best-effort */
    }
    console.error("PUT /:id/reject error:", err);
    return res.status(500).json({ error: "Rejection failed" });
  }

  await invalidateReceivedPaymentWorkflowCaches();

  // If this ReceivedPayment is the one a CRM Money Receipt was generated
  // from (Booking Amount / Milestone #1 submissions — see
  // crmPayments.js's createReceiptForMilestone), its status is derived live
  // from RPStatus, so rejecting here IS that receipt going Bounced. Best-
  // effort PDF regen only, so a re-download shows the bounce reason
  // immediately instead of a stale "Pending Approval" copy.
  try {
    const { getMoneyReceiptByReceivedPaymentId, generateMoneyReceiptPdf } = require("../services/moneyReceiptPdf");
    const mr = await getMoneyReceiptByReceivedPaymentId(pool, pid);
    if (mr) await generateMoneyReceiptPdf(pool, mr.Id);
  } catch (mrErr) {
    console.error("[received-payment] Money Receipt PDF regeneration on reject failed:", mrErr.message);
  }

  // A CRM payment returned by Finance: tell whoever entered it, so it doesn't
  // just drop out of the booking's "With Finance" list unnoticed.
  if (rejected?.CrmBookingId) {
    try {
      const who = (await pool.request().input("c", sql.NVarChar(150), String(rejected.RPCreatedBy || "")).query(
        "SELECT TOP 1 u.id FROM dbo.Users u WHERE u.email = @c OR u.name = @c OR CAST(u.id AS NVARCHAR(20)) = @c")).recordset[0];
      const bk = (await pool.request().input("b", sql.Int, rejected.CrmBookingId).query("SELECT BookingNo FROM dbo.CrmBooking WHERE Id = @b")).recordset[0];
      await require("../services/notify").emitNotification(pool, who?.id, "crm_payment_returned", "Payment returned by Finance",
        `${rejected.RPDocNo || "A payment"} of Rs ${Number(rejected.RPAmount || 0).toLocaleString("en-IN")} on ${bk?.BookingNo || "a booking"} was returned${note ? `: ${String(note).slice(0, 200)}` : ""}. Enter it again once corrected.`,
        rejected.CrmBookingId, "crm_payment");
    } catch (nErr) {
      console.error("[received-payment] return notification failed:", nErr.message);
    }
  }

  res.json({ success: true });
});

module.exports = router;
module.exports.createReceivedPaymentInternal = createReceivedPaymentInternal;
module.exports.invalidateReceivedPaymentWorkflowCaches = invalidateReceivedPaymentWorkflowCaches;
module.exports.getActiveFinYearName = getActiveFinYearName;
