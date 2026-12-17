const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const sql = require("mssql");

const { cache } = require("../middleware/cache");
const { syncBillStatus } = require("../utils/syncBillStatus");
const { bumpCacheVersion } = require("../redis");
const { getPool } = require("../db");
const { checkPermissionForMethod } = require("../middleware/routePermission");
const { hasPosting, reversePostingBySource } = require("../services/generalLedger");
const { BRS_SOURCES, isApprovedStatus, findUnapproved, unapprovedResponse, NOT_CLEARABLE_REASON } = require("../utils/brsClearGuard");

// Maps a BRS-level sourceType to the GeneralLedgerEntry.SourceType(s) that
// carry its actual money-movement leg(s), in authority order — the first
// one found live is reversed. PAYMENT checks 'PaymentPosting' before
// 'NewPayment' for the same reason the rest of this codebase does (manual/
// Posting SourceType is authoritative when both exist — see migration 411).
// CRM_RECEIVED and the LOAN_* types are intentionally left out: bouncing
// those isn't currently wired to a GL reversal here (a real gap, but a
// separate, lower-confidence fix — their GL SourceType naming isn't
// established the way PAYMENT/RECEIVED/FUND_TRANSFER already are).
const BRS_BOUNCE_GL_SOURCE_TYPES = {
  PAYMENT: ["PaymentPosting", "NewPayment"],
  RECEIVED: ["ReceivedPayment"],
  FUND_TRANSFER_OUT: ["FundTransfer"],
  FUND_TRANSFER_IN: ["FundTransfer"],
};

// A bounced cheque/transfer never actually moved the money, so its GL
// posting must stop counting — otherwise the ledger keeps showing it as
// paid/received forever (see brs.js bounce endpoint comment history: this
// was the root cause of a supplier's residual balance after a reissued
// payment replaced a bounced one, since the bounced payment's own GL leg
// was never reversed). Mirrors reversePostingBySource's existing
// audit-trail convention (IsReversed=1, never a physical delete).
async function reverseGLForBounce(pool, brsSourceType, sourceId) {
  const candidates = BRS_BOUNCE_GL_SOURCE_TYPES[brsSourceType];
  if (!candidates) return { reversed: false, reason: `no GL reversal mapping for ${brsSourceType}` };
  for (const glSourceType of candidates) {
    if (await hasPosting(pool, glSourceType, sourceId)) {
      await reversePostingBySource(pool, glSourceType, sourceId);
      return { reversed: true, glSourceType };
    }
  }
  return { reversed: false, reason: "no live GL posting found for this source" };
}

router.use(checkPermissionForMethod("Finance", "BRS"));

// Every SourceType the unified BRS view (GET /) can produce — the /clear,
// /unclear, /bounce actions below all validate against this same list.
// One list, from utils/brsClearGuard.js.
const RECONCILABLE_SOURCE_TYPES = Object.keys(BRS_SOURCES);

// Bust cache on startup so the unmatched-payments filter fix above takes
// effect immediately instead of waiting out the 60s TTL on stale entries.
bumpCacheVersion("brs").catch(() => {});

// ── Dynamic column detection for AccountHeadMaster (same pattern as bankMaster.js) ──
let _colMetaPromise = null;
async function getAHMColumnMeta() {
  if (!_colMetaPromise) {
    _colMetaPromise = getPool()
      .request()
      .query(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='dbo' AND TABLE_NAME='AccountHeadMaster'`,
      )
      .then((r) => {
        const m = new Map();
        r.recordset.forEach((row) =>
          m.set(row.COLUMN_NAME.toLowerCase(), row.COLUMN_NAME),
        );
        return m;
      })
      .catch(() => {
        _colMetaPromise = null;
        return new Map();
      });
  }
  return _colMetaPromise;
}
const findAHMCol = (meta, names, fallback = null) => {
  for (const n of names) {
    const m = meta.get(n.toLowerCase());
    if (m) return m;
  }
  return fallback;
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /brs/filters  —  companies + banks for dropdown filters
// ─────────────────────────────────────────────────────────────────────────────
router.get("/filters", cache("brs-filters", 300, { dropOnAnyWrite: true }), async (req, res) => {
  try {
    const pool = getPool();

    const companyResult = await pool.request().query(`
      SELECT id, name
      FROM   dbo.enterprise
      WHERE  business_type = 'C'
      ORDER BY name
    `);

    // Detect the company column dynamically (may be CompanyName, LCompanyName, or fall back to LDescription)
    const colMeta = await getAHMColumnMeta();
    const companyCol = findAHMCol(
      colMeta,
      ["CompanyName", "companyname", "LCompanyName"],
      "LDescription",
    );

    const bankResult = await pool.request().query(`
      SELECT
        ahm.LHeadId            AS BId,
        ahm.LHeadName          AS BName,
        ahm.${companyCol}      AS CompanyName,
        ent.id                 AS CompanyId,
        RIGHT(ahm.LAccountNo, 4) AS AccountNoLast4
      FROM dbo.AccountHeadMaster ahm
      LEFT JOIN dbo.enterprise ent
        ON  ent.business_type = 'C'
        AND ent.name          = ahm.${companyCol}
      WHERE ahm.LHeadType   = 'B'
        AND ahm.LHeadStatus = 1
      ORDER BY ahm.LHeadName
    `);

    // Same bank can have several ledger heads (e.g. two branches/accounts
    // both named "HDFC Bank") — the dropdown otherwise shows indistinguishable
    // duplicate labels, same fix already applied to Journal Voucher's account
    // picker.
    const banks = bankResult.recordset.map((b) => ({
      id: b.BId,
      name: b.BName,
      companyId: b.CompanyId ?? null,
      companyName: b.CompanyName ?? null,
      accountNoLast4: b.AccountNoLast4 || null,
    }));

    res.json({ companies: companyResult.recordset, banks });
  } catch (err) {
    console.error("BRS filters error:", err);
    res.status(500).json({ error: "Failed to fetch filter options" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /brs  —  unified list: NewPayment + ReceivedPayment rows that have a bank
//              linked, surfaced as BRS entries with clear/unclear status.
//
// Query params:
//   bankId      INT    filter by bank
//   companyId   INT    filter by company (matched via bank's CompanyName)
//   fromDate    DATE   payment date range start  (YYYY-MM-DD)
//   toDate      DATE   payment date range end    (YYYY-MM-DD)
//   status      STRING "clear" | "unclear"  (IsMatched 1/0 in BankReconciliation)
//   page        INT    default 1
//   limit       INT    default 20, max 100
// ─────────────────────────────────────────────────────────────────────────────
router.get("/", cache("brs", 60), async (req, res) => {
  try {
    const pool = getPool();
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 20, 1), 100);
    const offset = (page - 1) * limit;

    // ── WHERE clause for the unified UNION CTE ───────────────────────────────
    // companyName is passed as the enterprise name string for reliable matching
    const { bankId, companyName, fromDate, toDate, status, hideDummyBank } = req.query;

    const conditions = ["1=1"];
    if (bankId) conditions.push("u.BankID      = @bankId");
    if (companyName) conditions.push("u.CompanyName = @companyName");
    if (fromDate) conditions.push("u.PayDate    >= @fromDate");
    if (toDate) conditions.push("u.PayDate    <= @toDate");
    if (status === "clear")   conditions.push("u.IsMatched = 1");
    if (status === "unclear") conditions.push("u.IsMatched = 0 AND u.IsBounced = 0");
    if (status === "bounced") conditions.push("u.IsBounced = 1");
    if (hideDummyBank === "true") conditions.push(
      "NOT EXISTS (SELECT 1 FROM dbo.AccountHeadMaster _ahm WHERE _ahm.LHeadId = u.BankID AND _ahm.LHeadCode = 'DUMMY-BANK')"
    );

    const where = "WHERE " + conditions.join(" AND ");

    // Helper: bind params onto a request object
    const bind = (r) => {
      if (bankId) r.input("bankId", sql.Int, parseInt(bankId));
      if (companyName) r.input("companyName", sql.NVarChar(255), companyName);
      if (fromDate) r.input("fromDate", sql.Date, fromDate);
      if (toDate) r.input("toDate", sql.Date, toDate);
      return r;
    };

    // ── Base CTE: merge NewPayment + ReceivedPayment ─────────────────────────
    //   We LEFT JOIN BankReconciliation by (source, sourceId) to get IsMatched.
    //   Payments that have no BRS row are surfaced as "unclear" (IsMatched=0).
    const baseCte = `
      WITH UnifiedPayments AS (
        -- Outgoing payments (NewPayment)
        SELECT
          np.PPaymentID            AS SourceID,
          'PAYMENT'                AS SourceType,
          -- Party/payee name — NOT np.PPaymentName, which is the free-text
          -- "Payment Purpose"/reason field (e.g. "Material Purchase"), not
          -- who the payment was made to. Same resolution chain newPayment.js
          -- itself uses for its own party column (GRN/PO-linked invoice ->
          -- supplier head, else the direct party picked on the payment).
          -- Using PPaymentName here showed the payment's reason instead of
          -- its party in this report.
          COALESCE(
            CASE
              WHEN eb.ESourceType = 'GRN' THEN grn_sup.LHeadName
              WHEN eb.ESourceType = 'PO'  THEN po_sup.LHeadName
              ELSE grn2_sup.LHeadName
            END,
            party_head.LHeadName
          )                         AS PaymentName,
          ISNULL(ent.name, np.PCompany) AS CompanyName,
          ent.id                   AS CompanyID,
          np.PBankID               AS BankID,
          -- The selected bank account's own name: PBankName is text saved with the payment and can still name the
          -- previous bank after the bank was changed on it.
          COALESCE(pbk.LHeadName, np.PBankName) AS BankName,
          -- What actually left the bank. A payment with its own TDS (no invoice / JV line behind it) holds the GROSS
          -- amount in PAmount and posts Bank = PAmount - TDS, TDS head = TDS (postPaymentApproval). An invoice- or
          -- JV-linked payment is already net (TDS was withheld on the invoice / JV), so its TDSAmount is not subtracted.
          CASE WHEN ISNULL(np.PExpenseRef, '') = '' AND np.JVLineId IS NULL
               THEN np.PAmount - ISNULL(np.TDSAmount, 0)
               ELSE np.PAmount END AS Amount,
          np.PDate                 AS PayDate,
          np.PMode                 AS Mode,
          np.DocNo                 AS DocNo,
          -- Transaction ID: digital ref takes priority, then cheque
          COALESCE(
            np.PNeftNumber,
            np.PUpiTransactionId,
            np.PRtgsReference,
            np.PImpsReference,
            np.PChequeNo
          )                        AS TxnId,
          np.Status                AS PayStatus,
          np.PIsChequeCancelled    AS IsChequeCancelled,
          np.PCreatedAt            AS CreatedAt,
          np.PChequeNo             AS ChequeNo,
          np.PChequeLotNumber      AS ChequeLotNumber,
          COALESCE(ep.name, np.PProject) AS ProjectName,
          COALESCE(brc.IsMatched, 0)  AS IsMatched,
          COALESCE(brc.IsBounced, 0)  AS IsBounced,
          brc.BounceDate           AS BounceDate,
          brc.BounceReason         AS BounceReason,
          brc.BounceRemarks        AS BounceRemarks,
          brc.BRSID                AS BRSID,
          -- Clearing timestamp: FORMAT() returns a plain string so mssql does not
          -- reinterpret the IST DATETIME2 value as UTC (which would add +5:30 in the browser).
          CASE WHEN brc.IsMatched = 1 THEN FORMAT(brc.UpdatedAt, 'yyyy-MM-ddTHH:mm:ss') ELSE NULL END AS ClearingDate,
          brc.BankClearingDate     AS BankClearingDate,
          brc.ClearedBy            AS ClearedBy,
          -- Re-issue chain: DocNo of the payment that replaced this one (if any)
          repl.DocNo               AS ReplacementDocNo,
          repl.PPaymentID          AS ReplacementPaymentId,
          -- Re-issue chain: DocNo of the bounced payment this one replaced (if any)
          orig.DocNo               AS OriginalDocNo,
          orig.PPaymentID          AS OriginalPaymentId
        FROM dbo.NewPayment np
        LEFT JOIN dbo.NewPayment repl
          ON  repl.ReplacesPaymentId = np.PPaymentID
          AND repl.Status NOT IN ('Draft', 'Rejected')
        LEFT JOIN dbo.NewPayment orig
          ON  orig.PPaymentID = np.ReplacesPaymentId
        -- Party resolution chain — mirrors newPayment.js's own PSupplierName join exactly.
        LEFT JOIN dbo.ExpenseBooking eb ON eb.EDocNo = np.PExpenseRef
        LEFT JOIN dbo.PurchaseOrders po
          ON eb.ESourceType = 'PO' AND po.PurchaseOrderID = TRY_CAST(eb.ESourceId AS INT)
        LEFT JOIN dbo.GoodsReceiptNotes grn_eb
          ON eb.ESourceType = 'GRN' AND grn_eb.GRNID = TRY_CAST(eb.ESourceId AS INT)
        LEFT JOIN dbo.AccountHeadMaster grn_sup ON grn_sup.LHeadId = grn_eb.SupplierID
        LEFT JOIN dbo.AccountHeadMaster po_sup  ON po_sup.LHeadId  = po.SupplierID
        LEFT JOIN dbo.GoodsReceiptNotes grn2
          ON eb.ESourceType NOT IN ('GRN','PO') AND grn2.POID = po.PurchaseOrderID
        LEFT JOIN dbo.AccountHeadMaster grn2_sup ON grn2_sup.LHeadId = grn2.SupplierID
        LEFT JOIN dbo.AccountHeadMaster party_head ON party_head.LHeadId = np.PPartyId
        LEFT JOIN dbo.AccountHeadMaster pbk ON pbk.LHeadId = np.PBankID
        LEFT JOIN dbo.enterprise ent
          ON  ent.business_type = 'C'
          AND (
            ent.name = np.PCompany
            OR (
              TRY_CAST(np.PCompany AS INT) IS NOT NULL
              AND ent.id = TRY_CAST(np.PCompany AS INT)
            )
          )
        LEFT JOIN dbo.enterprise ep
          ON  ep.business_type = 'P'
          AND TRY_CAST(np.PProject AS INT) IS NOT NULL
          AND ep.id = TRY_CAST(np.PProject AS INT)
        LEFT JOIN BankReconciliation brc
          ON  brc.SourceType = 'PAYMENT'
          AND brc.SourceID   = np.PPaymentID
        -- Cash payments never hit a bank, so they're rightly excluded from BRS.
        -- Every other mode belongs here even if PBankID wasn't captured at
        -- save time (PBankID is nullable — see migration 089).
        WHERE ISNULL(np.PMode, '') <> 'Cash'
          AND ISNULL(np.Status, 'Draft') NOT IN ('Draft', 'Rejected')

        UNION ALL

        -- Incoming payments (ReceivedPayment)
        SELECT
          rp.RPPaymentID           AS SourceID,
          'RECEIVED'               AS SourceType,
          ISNULL(rp.RPCustomerName, rp.RPReceivedFrom) AS PaymentName,
          rp.RPCompanyName         AS CompanyName,
          ent2.id                  AS CompanyID,
          -- Prefer RPDepositBankId (accurate FK), fall back to name-match
          COALESCE(rp.RPDepositBankId, bk.LHeadId) AS BankID,
          ISNULL(rp.RPDepositBankName, rp.RPBankName) AS BankName,
          rp.RPAmount              AS Amount,
          rp.RPDocDate             AS PayDate,
          rp.RPMode                AS Mode,
          rp.RPDocNo               AS DocNo,
          COALESCE(
            rp.RPTransactionId,
            rp.RPCheckNumber
          )                        AS TxnId,
          rp.RPStatus              AS PayStatus,
          CAST(0 AS BIT)           AS IsChequeCancelled,
          rp.RPCreatedAt           AS CreatedAt,
          rp.RPCheckNumber         AS ChequeNo,
          CAST(NULL AS NVARCHAR(100)) AS ChequeLotNumber,
          CAST(NULL AS NVARCHAR(200)) AS ProjectName,
          COALESCE(brc2.IsMatched, 0)  AS IsMatched,
          COALESCE(brc2.IsBounced, 0)  AS IsBounced,
          brc2.BounceDate          AS BounceDate,
          brc2.BounceReason        AS BounceReason,
          brc2.BounceRemarks       AS BounceRemarks,
          brc2.BRSID               AS BRSID,
          CASE WHEN brc2.IsMatched = 1 THEN FORMAT(brc2.UpdatedAt, 'yyyy-MM-ddTHH:mm:ss') ELSE NULL END AS ClearingDate,
          brc2.BankClearingDate    AS BankClearingDate,
          brc2.ClearedBy           AS ClearedBy,
          CAST(NULL AS NVARCHAR(100)) AS ReplacementDocNo,
          CAST(NULL AS INT)           AS ReplacementPaymentId,
          CAST(NULL AS NVARCHAR(100)) AS OriginalDocNo,
          CAST(NULL AS INT)           AS OriginalPaymentId
        FROM dbo.ReceivedPayment rp
        -- Join by ID first (reliable), then fall back to name match
        LEFT JOIN dbo.AccountHeadMaster bk
          ON  bk.LHeadType   = 'B'
          AND bk.LHeadStatus = 1
          AND bk.LHeadId     = rp.RPDepositBankId
        LEFT JOIN dbo.enterprise ent2
          ON  ent2.business_type = 'C'
          AND ent2.name          = rp.RPCompanyName
        LEFT JOIN BankReconciliation brc2
          ON  brc2.SourceType = 'RECEIVED'
          AND brc2.SourceID   = rp.RPPaymentID
        -- Show Pending and Approved — exclude Draft and Rejected
        WHERE (rp.RPDepositBankId IS NOT NULL OR rp.RPBankName IS NOT NULL)
          AND ISNULL(rp.RPStatus, 'Draft') NOT IN ('Draft', 'Rejected')

        UNION ALL

        -- Incoming CRM customer payments (CrmPaymentReceipt)
        SELECT
          cr.Id                    AS SourceID,
          'CRM_RECEIVED'           AS SourceType,
          a.ApplicantName          AS PaymentName,
          co.name                  AS CompanyName,
          co.id                    AS CompanyID,
          COALESCE(cr.DepositBankId, bk3.LHeadId) AS BankID,
          COALESCE(cr.DepositBankName, bk3.LHeadName) AS BankName,
          cr.Amount                AS Amount,
          cr.ReceivedDate          AS PayDate,
          cr.PaymentMode           AS Mode,
          cr.ReceiptNo             AS DocNo,
          cr.TransactionRef        AS TxnId,
          'Approved'               AS PayStatus,
          CAST(0 AS BIT)           AS IsChequeCancelled,
          cr.CreatedAt             AS CreatedAt,
          CAST(NULL AS NVARCHAR(50)) AS ChequeNo,
          CAST(NULL AS NVARCHAR(100)) AS ChequeLotNumber,
          b.ProjectName            AS ProjectName,
          COALESCE(brc3.IsMatched, 0)  AS IsMatched,
          COALESCE(brc3.IsBounced, 0)  AS IsBounced,
          brc3.BounceDate          AS BounceDate,
          brc3.BounceReason        AS BounceReason,
          brc3.BounceRemarks       AS BounceRemarks,
          brc3.BRSID               AS BRSID,
          CASE WHEN brc3.IsMatched = 1 THEN FORMAT(brc3.UpdatedAt, 'yyyy-MM-ddTHH:mm:ss') ELSE NULL END AS ClearingDate,
          brc3.BankClearingDate    AS BankClearingDate,
          brc3.ClearedBy           AS ClearedBy,
          CAST(NULL AS NVARCHAR(100)) AS ReplacementDocNo,
          CAST(NULL AS INT)           AS ReplacementPaymentId,
          CAST(NULL AS NVARCHAR(100)) AS OriginalDocNo,
          CAST(NULL AS INT)           AS OriginalPaymentId
        FROM dbo.CrmPaymentReceipt cr
        JOIN dbo.CrmPaymentMilestone m ON m.Id = cr.MilestoneId
        JOIN dbo.CrmBooking b ON b.Id = m.BookingId
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        LEFT JOIN dbo.enterprise co ON co.business_type = 'C' AND co.id = b.CompanyId
        LEFT JOIN dbo.AccountHeadMaster bk3
          ON  bk3.LHeadType   = 'B'
          AND bk3.LHeadStatus = 1
          AND bk3.LHeadId     = cr.DepositBankId
        LEFT JOIN BankReconciliation brc3
          ON  brc3.SourceType = 'CRM_RECEIVED'
          AND brc3.SourceID   = cr.Id
        -- Same rule as the other two branches: cash never hits a bank, and a
        -- receipt with no deposit bank on file has nothing to reconcile against.
        WHERE ISNULL(cr.PaymentMode, '') <> 'Cash'
          AND (cr.DepositBankId IS NOT NULL OR cr.DepositBankName IS NOT NULL)

        UNION ALL

        -- Fund Transfer — outgoing leg (SourceBankId). Every FundTransfer
        -- (Intra or Inter) posts a real credit against SourceBankId at
        -- approval time (see generalLedger.js's postFundTransferApproval),
        -- so both bank legs need their own independently-reconcilable BRS
        -- row — same reason PAYMENT/RECEIVED are two separate rows for one
        -- underlying movement of money, not one.
        SELECT
          ft.FTId                  AS SourceID,
          'FUND_TRANSFER_OUT'      AS SourceType,
          dco.name                 AS PaymentName,
          sco.name                 AS CompanyName,
          sco.id                   AS CompanyID,
          ft.SourceBankId          AS BankID,
          sbk.LHeadName            AS BankName,
          ft.Amount                AS Amount,
          ft.TransferDate          AS PayDate,
          'Fund Transfer'          AS Mode,
          ft.DocNo                 AS DocNo,
          CAST(CASE WHEN ft.Mode LIKE '%Cheque%' THEN NULL ELSE ft.DigitalRefNumber END AS NVARCHAR(100)) AS TxnId,
          ft.Status                AS PayStatus,
          CAST(0 AS BIT)           AS IsChequeCancelled,
          ft.CreatedAt             AS CreatedAt,
          CAST(CASE WHEN ft.Mode LIKE '%Cheque%' THEN ft.ChequeNo END AS NVARCHAR(50)) AS ChequeNo,
          CAST(NULL AS NVARCHAR(100)) AS ChequeLotNumber,
          CAST(NULL AS NVARCHAR(200)) AS ProjectName,
          COALESCE(brc4.IsMatched, 0)  AS IsMatched,
          COALESCE(brc4.IsBounced, 0)  AS IsBounced,
          brc4.BounceDate          AS BounceDate,
          brc4.BounceReason        AS BounceReason,
          brc4.BounceRemarks       AS BounceRemarks,
          brc4.BRSID               AS BRSID,
          CASE WHEN brc4.IsMatched = 1 THEN FORMAT(brc4.UpdatedAt, 'yyyy-MM-ddTHH:mm:ss') ELSE NULL END AS ClearingDate,
          brc4.BankClearingDate    AS BankClearingDate,
          brc4.ClearedBy           AS ClearedBy,
          CAST(NULL AS NVARCHAR(100)) AS ReplacementDocNo,
          CAST(NULL AS INT)           AS ReplacementPaymentId,
          CAST(NULL AS NVARCHAR(100)) AS OriginalDocNo,
          CAST(NULL AS INT)           AS OriginalPaymentId
        FROM dbo.FundTransfer ft
        LEFT JOIN dbo.enterprise sco ON sco.business_type = 'C' AND sco.id = ft.SourceCompanyId
        LEFT JOIN dbo.enterprise dco ON dco.business_type = 'C' AND dco.id = ft.DestinationCompanyId
        LEFT JOIN dbo.AccountHeadMaster sbk ON sbk.LHeadId = ft.SourceBankId
        LEFT JOIN BankReconciliation brc4
          ON  brc4.SourceType = 'FUND_TRANSFER_OUT'
          AND brc4.SourceID   = ft.FTId
        WHERE ISNULL(ft.Status, 'Draft') NOT IN ('Draft', 'Rejected')

        UNION ALL

        -- Fund Transfer — incoming leg (DestinationBankId).
        SELECT
          ft2.FTId                 AS SourceID,
          'FUND_TRANSFER_IN'       AS SourceType,
          sco2.name                AS PaymentName,
          dco2.name                AS CompanyName,
          dco2.id                  AS CompanyID,
          ft2.DestinationBankId    AS BankID,
          dbk.LHeadName            AS BankName,
          ft2.Amount               AS Amount,
          ft2.TransferDate         AS PayDate,
          'Fund Transfer'          AS Mode,
          ft2.DocNo                AS DocNo,
          CAST(CASE WHEN ft2.Mode LIKE '%Cheque%' THEN NULL ELSE ft2.DigitalRefNumber END AS NVARCHAR(100)) AS TxnId,
          ft2.Status                AS PayStatus,
          CAST(0 AS BIT)           AS IsChequeCancelled,
          ft2.CreatedAt            AS CreatedAt,
          CAST(CASE WHEN ft2.Mode LIKE '%Cheque%' THEN ft2.ChequeNo END AS NVARCHAR(50)) AS ChequeNo,
          CAST(NULL AS NVARCHAR(100)) AS ChequeLotNumber,
          CAST(NULL AS NVARCHAR(200)) AS ProjectName,
          COALESCE(brc5.IsMatched, 0)  AS IsMatched,
          COALESCE(brc5.IsBounced, 0)  AS IsBounced,
          brc5.BounceDate          AS BounceDate,
          brc5.BounceReason        AS BounceReason,
          brc5.BounceRemarks       AS BounceRemarks,
          brc5.BRSID               AS BRSID,
          CASE WHEN brc5.IsMatched = 1 THEN FORMAT(brc5.UpdatedAt, 'yyyy-MM-ddTHH:mm:ss') ELSE NULL END AS ClearingDate,
          brc5.BankClearingDate    AS BankClearingDate,
          brc5.ClearedBy           AS ClearedBy,
          CAST(NULL AS NVARCHAR(100)) AS ReplacementDocNo,
          CAST(NULL AS INT)           AS ReplacementPaymentId,
          CAST(NULL AS NVARCHAR(100)) AS OriginalDocNo,
          CAST(NULL AS INT)           AS OriginalPaymentId
        FROM dbo.FundTransfer ft2
        LEFT JOIN dbo.enterprise sco2 ON sco2.business_type = 'C' AND sco2.id = ft2.SourceCompanyId
        LEFT JOIN dbo.enterprise dco2 ON dco2.business_type = 'C' AND dco2.id = ft2.DestinationCompanyId
        LEFT JOIN dbo.AccountHeadMaster dbk ON dbk.LHeadId = ft2.DestinationBankId
        LEFT JOIN BankReconciliation brc5
          ON  brc5.SourceType = 'FUND_TRANSFER_IN'
          AND brc5.SourceID   = ft2.FTId
        WHERE ISNULL(ft2.Status, 'Draft') NOT IN ('Draft', 'Rejected')

        UNION ALL

        -- Inter-Company Loan disbursement — lender's outgoing bank leg.
        -- Bank Loan/Customer Loan never touch a real bank account directly
        -- in their own LoanPosting entry (see postLoanToGLInternal — they
        -- post against Loan ledger heads, not a bank head); the actual cash
        -- movement for those types already flows through NewPayment/
        -- ReceivedPayment, already covered above. Only Inter-Company posts
        -- LenderBankAccountId/BorrowerBankAccountId directly, and only once
        -- disbursed. Fund-Transfer-originated Inter-Company loans are
        -- excluded — their bank legs are the FUND_TRANSFER_* rows above,
        -- posting them again here would double-count the same money.
        SELECT
          ls.LoanId                AS SourceID,
          'LOAN_DISBURSED'         AS SourceType,
          COALESCE(bco.name, bcrm.CustomerName, bah.LHeadName) AS PaymentName,
          lco.name                 AS CompanyName,
          lco.id                   AS CompanyID,
          ls.LenderBankAccountId   AS BankID,
          lbk.LHeadName            AS BankName,
          ls.Amount                AS Amount,
          ls.LoanDate              AS PayDate,
          'Loan Disbursement'      AS Mode,
          ls.LoanNo                AS DocNo,
          CAST(CASE WHEN ls.PaymentMode LIKE '%Cheque%' THEN NULL ELSE ls.DigitalRefNumber END AS NVARCHAR(100)) AS TxnId,
          'Approved'                AS PayStatus,
          CAST(0 AS BIT)           AS IsChequeCancelled,
          ls.LoanDate              AS CreatedAt,
          CAST(CASE WHEN ls.PaymentMode LIKE '%Cheque%' THEN ls.ChequeNo END AS NVARCHAR(50)) AS ChequeNo,
          CAST(NULL AS NVARCHAR(100)) AS ChequeLotNumber,
          CAST(NULL AS NVARCHAR(200)) AS ProjectName,
          COALESCE(brc6.IsMatched, 0)  AS IsMatched,
          COALESCE(brc6.IsBounced, 0)  AS IsBounced,
          brc6.BounceDate          AS BounceDate,
          brc6.BounceReason        AS BounceReason,
          brc6.BounceRemarks       AS BounceRemarks,
          brc6.BRSID               AS BRSID,
          CASE WHEN brc6.IsMatched = 1 THEN FORMAT(brc6.UpdatedAt, 'yyyy-MM-ddTHH:mm:ss') ELSE NULL END AS ClearingDate,
          brc6.BankClearingDate    AS BankClearingDate,
          brc6.ClearedBy           AS ClearedBy,
          CAST(NULL AS NVARCHAR(100)) AS ReplacementDocNo,
          CAST(NULL AS INT)           AS ReplacementPaymentId,
          CAST(NULL AS NVARCHAR(100)) AS OriginalDocNo,
          CAST(NULL AS INT)           AS OriginalPaymentId
        FROM dbo.LoanSanction ls
        LEFT JOIN dbo.enterprise lco ON lco.business_type = 'C' AND lco.id = ls.LenderCompanyId
        LEFT JOIN dbo.enterprise bco ON bco.business_type = 'C' AND bco.id = ls.BorrowerCompanyId
        LEFT JOIN dbo.AccountHeadMaster lbk ON lbk.LHeadId = ls.LenderBankAccountId
        LEFT JOIN dbo.CrmCustomer bcrm ON ls.LoanType = 'Customer Loan' AND ls.BorrowerCustomerSource = 'CRM' AND bcrm.Id = ls.BorrowerCustomerId
        LEFT JOIN dbo.AccountHeadMaster bah ON ls.LoanType = 'Customer Loan' AND ISNULL(ls.BorrowerCustomerSource, '') <> 'CRM' AND bah.LHeadId = ls.BorrowerCustomerId
        LEFT JOIN BankReconciliation brc6
          ON  brc6.SourceType = 'LOAN_DISBURSED'
          AND brc6.SourceID   = ls.LoanId
        WHERE (ls.LoanType = 'Inter-Company'
               -- Customer Loan (Company → Customer) disbursed straight from the loan: same bank leg.
               OR (ls.LoanType = 'Customer Loan' AND ls.LenderCustomerId IS NULL AND ls.DisbursementPaymentId IS NULL))
          AND ls.DisbursedAt IS NOT NULL
          AND ls.LenderBankAccountId IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM dbo.FundTransfer ft3 WHERE ft3.LinkedLoanId = ls.LoanId)

        UNION ALL

        -- Inter-Company Loan disbursement — borrower's incoming bank leg.
        SELECT
          ls2.LoanId               AS SourceID,
          'LOAN_RECEIVED'          AS SourceType,
          lco2.name                AS PaymentName,
          bco2.name                AS CompanyName,
          bco2.id                  AS CompanyID,
          ls2.BorrowerBankAccountId AS BankID,
          bbk.LHeadName            AS BankName,
          ls2.Amount               AS Amount,
          ls2.LoanDate             AS PayDate,
          'Loan Receipt'           AS Mode,
          ls2.LoanNo               AS DocNo,
          CAST(CASE WHEN ls2.PaymentMode LIKE '%Cheque%' THEN NULL ELSE ls2.DigitalRefNumber END AS NVARCHAR(100)) AS TxnId,
          'Approved'                AS PayStatus,
          CAST(0 AS BIT)           AS IsChequeCancelled,
          ls2.LoanDate             AS CreatedAt,
          CAST(CASE WHEN ls2.PaymentMode LIKE '%Cheque%' THEN ls2.ChequeNo END AS NVARCHAR(50)) AS ChequeNo,
          CAST(NULL AS NVARCHAR(100)) AS ChequeLotNumber,
          CAST(NULL AS NVARCHAR(200)) AS ProjectName,
          COALESCE(brc7.IsMatched, 0)  AS IsMatched,
          COALESCE(brc7.IsBounced, 0)  AS IsBounced,
          brc7.BounceDate          AS BounceDate,
          brc7.BounceReason        AS BounceReason,
          brc7.BounceRemarks       AS BounceRemarks,
          brc7.BRSID               AS BRSID,
          CASE WHEN brc7.IsMatched = 1 THEN FORMAT(brc7.UpdatedAt, 'yyyy-MM-ddTHH:mm:ss') ELSE NULL END AS ClearingDate,
          brc7.BankClearingDate    AS BankClearingDate,
          brc7.ClearedBy           AS ClearedBy,
          CAST(NULL AS NVARCHAR(100)) AS ReplacementDocNo,
          CAST(NULL AS INT)           AS ReplacementPaymentId,
          CAST(NULL AS NVARCHAR(100)) AS OriginalDocNo,
          CAST(NULL AS INT)           AS OriginalPaymentId
        FROM dbo.LoanSanction ls2
        LEFT JOIN dbo.enterprise lco2 ON lco2.business_type = 'C' AND lco2.id = ls2.LenderCompanyId
        LEFT JOIN dbo.enterprise bco2 ON bco2.business_type = 'C' AND bco2.id = ls2.BorrowerCompanyId
        LEFT JOIN dbo.AccountHeadMaster bbk ON bbk.LHeadId = ls2.BorrowerBankAccountId
        LEFT JOIN BankReconciliation brc7
          ON  brc7.SourceType = 'LOAN_RECEIVED'
          AND brc7.SourceID   = ls2.LoanId
        WHERE ls2.LoanType = 'Inter-Company'
          AND ls2.DisbursedAt IS NOT NULL
          AND ls2.BorrowerBankAccountId IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM dbo.FundTransfer ft4 WHERE ft4.LinkedLoanId = ls2.LoanId)
      )
    `;

    // ── Count ────────────────────────────────────────────────────────────────
    const countSql = `${baseCte}
      SELECT COUNT(*) AS total
      FROM UnifiedPayments u
      ${where}
    `;
    const countResult = await bind(pool.request()).query(countSql);
    const total = countResult.recordset[0].total;

    // ── Summary (totals for clear / unclear) ─────────────────────────────────
    const summarySql = `${baseCte}
      SELECT
        SUM(CASE WHEN u.IsMatched = 1 THEN u.Amount ELSE 0 END)  AS clearAmount,
        SUM(CASE WHEN u.IsMatched = 0 THEN u.Amount ELSE 0 END)  AS unclearAmount,
        SUM(CASE WHEN u.IsBounced = 1 THEN u.Amount ELSE 0 END)  AS bounceAmount,
        COUNT(CASE WHEN u.IsMatched = 1 THEN 1 END)              AS clearCount,
        COUNT(CASE WHEN u.IsMatched = 0 AND u.IsBounced = 0 THEN 1 END) AS unclearCount,
        COUNT(CASE WHEN u.IsBounced = 1 THEN 1 END)              AS bounceCount
      FROM UnifiedPayments u
      ${where}
    `;
    const summaryResult = await bind(pool.request()).query(summarySql);
    const { clearAmount, unclearAmount, bounceAmount, clearCount, unclearCount, bounceCount } =
      summaryResult.recordset[0];

    // ── Data ─────────────────────────────────────────────────────────────────
    const dataReq = bind(pool.request())
      .input("offset", sql.Int, offset)
      .input("limit", sql.Int, limit);

    const dataSql = `${baseCte}
      SELECT
        u.BRSID,
        u.SourceID,
        u.SourceType,
        u.PaymentName,
        u.CompanyName,
        u.CompanyID,
        u.BankID,
        u.BankName,
        u.Amount,
        u.PayDate,
        u.Mode,
        u.DocNo,
        u.TxnId,
        u.ChequeNo,
        u.PayStatus,
        u.IsChequeCancelled,
        u.IsMatched,
        u.IsBounced,
        u.BounceDate,
        u.BounceReason,
        u.BounceRemarks,
        u.ReplacementDocNo,
        u.ReplacementPaymentId,
        u.OriginalDocNo,
        u.OriginalPaymentId,
        u.ClearingDate,
        u.BankClearingDate,
        u.ClearedBy,
        u.CreatedAt
      FROM UnifiedPayments u
      ${where}
      ORDER BY u.PayDate DESC, u.SourceID DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `;

    const dataResult = await dataReq.query(dataSql);

    res.json({
      // Clearable: the backend's decision (utils/brsClearGuard.js) — web and
      // mobile only reflect it.
      data: dataResult.recordset.map((r) => isApprovedStatus(r.PayStatus)
        ? { ...r, Clearable: true }
        : { ...r, Clearable: false, ClearBlockReason: NOT_CLEARABLE_REASON }),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      clearAmount:   clearAmount   || 0,
      unclearAmount: unclearAmount || 0,
      bounceAmount:  bounceAmount  || 0,
      clearCount:    clearCount    || 0,
      unclearCount:  unclearCount  || 0,
      bounceCount:   bounceCount   || 0,
    });
  } catch (err) {
    console.error("BRS list error:", err);
    res.status(500).json({ error: "Failed to fetch BRS entries" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PUT /brs/:sourceType/:sourceId/clear   — mark a payment as clear (matched)
// PUT /brs/:sourceType/:sourceId/unclear — mark a payment as unclear
//
// sourceType: PAYMENT | RECEIVED
// sourceId:   the primary key in the source table
// ─────────────────────────────────────────────────────────────────────────────
router.put("/:sourceType/:sourceId/clear", async (req, res) => {
  const { sourceType, sourceId } = req.params;
  if (!RECONCILABLE_SOURCE_TYPES.includes(sourceType))
    return res.status(400).json({ error: "This entry's source isn't recognised. Refresh the page and try again." });

  const { bankClearingDate } = req.body;
  if (!bankClearingDate)
    return res.status(400).json({ error: "bankClearingDate is required" });

  const clearedBy = req.user?.email || null;

  try {
    const pool = getPool();

    // Only an Approved document may be cleared — re-read and locked inside the
    // same transaction as the write, so it cannot change mid-clear.
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
    const blocked = await findUnapproved(tx, [{ SourceType: sourceType, SourceID: parseInt(sourceId) }]);
    if (blocked.length) {
      await tx.rollback();
      return res.status(400).json(unapprovedResponse(blocked));
    }

    // Upsert into BankReconciliation — BankClearingDate/ClearedBy/ClearedAt
    // describe the CURRENT clear state and get overwritten on every
    // clear/unclear cycle (unclear nulls them back out below), same
    // convention BounceDate/BounceReason already use.
    await tx
      .request()
      .input("SourceType", sql.NVarChar(20), sourceType)
      .input("SourceID", sql.Int, parseInt(sourceId))
      .input("BankClearingDate", sql.Date, bankClearingDate)
      .input("ClearedBy", sql.NVarChar(150), clearedBy).query(`
        IF EXISTS (
          SELECT 1 FROM BankReconciliation
          WHERE SourceType = @SourceType AND SourceID = @SourceID
        )
          UPDATE BankReconciliation
          SET IsMatched = 1, BankClearingDate = @BankClearingDate,
              ClearedBy = @ClearedBy, ClearedAt = GETDATE(), UpdatedAt = GETDATE()
          WHERE SourceType = @SourceType AND SourceID = @SourceID
        ELSE
          INSERT INTO BankReconciliation
            (SourceType, SourceID, IsMatched, BankClearingDate, ClearedBy, ClearedAt, CreatedAt, UpdatedAt)
          VALUES
            (@SourceType, @SourceID, 1, @BankClearingDate, @ClearedBy, GETDATE(), GETDATE(), GETDATE())
      `);
    await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch { /* already ended */ }
      throw txErr;
    }

    await bumpCacheVersion("brs");
    // The payment/received-payment list's DisplayStatus (Cheque Issued ->
    // Cheque Cleared) is derived from this same BankReconciliation row —
    // without bumping its cache too, the list keeps serving the stale
    // cached response for up to its 5-minute TTL even though the UI
    // refetches immediately on navigating back to it.
    await bumpCacheVersion(sourceType === "PAYMENT" ? "new-payment" : "received-payment");
    res.json({ message: "Marked as clear" });

    // Fire-and-forget — update invoice balance after responding so UI isn't blocked
    if (sourceType === "PAYMENT") {
      const pool2 = getPool();
      pool2.request()
        .input("PPaymentID", sql.Int, parseInt(sourceId))
        .query("SELECT PExpenseRef FROM dbo.NewPayment WHERE PPaymentID = @PPaymentID")
        .then((refRes) => {
          const expenseRef = refRes.recordset[0]?.PExpenseRef;
          if (expenseRef) return syncBillStatus(pool2, sql, expenseRef);
        })
        .catch((err) => console.warn("syncBillStatus after clear failed:", err.message));
    }
  } catch (err) {
    console.error("BRS clear error:", err);
    res.status(500).json({ error: "Failed to mark as clear" });
  }
});

router.put("/:sourceType/:sourceId/unclear", async (req, res) => {
  const { sourceType, sourceId } = req.params;
  if (!RECONCILABLE_SOURCE_TYPES.includes(sourceType))
    return res.status(400).json({ error: "This entry's source isn't recognised. Refresh the page and try again." });

  try {
    const pool = getPool();

    // Un-clearing used to be blocked server-side once IsMatched=1 (a
    // mis-tick was permanent). That's been relaxed: an operator can revert
    // a Clear back to Unclear to correct a mistake. BankClearingDate/
    // ClearedBy/ClearedAt describe the CURRENT clear state, so they're
    // nulled out here rather than left stale/misleading.
    await pool
      .request()
      .input("SourceType", sql.NVarChar(20), sourceType)
      .input("SourceID", sql.Int, parseInt(sourceId)).query(`
        UPDATE BankReconciliation
        SET IsMatched = 0, BankClearingDate = NULL, ClearedBy = NULL, ClearedAt = NULL,
            UpdatedAt = GETDATE()
        WHERE SourceType = @SourceType AND SourceID = @SourceID
      `);

    await bumpCacheVersion("brs");
    await bumpCacheVersion(sourceType === "PAYMENT" ? "new-payment" : "received-payment");
    res.json({ message: "Marked as unclear" });
  } catch (err) {
    console.error("BRS unclear error:", err);
    res.status(500).json({ error: "Failed to mark as unclear" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PUT /brs/:sourceType/:sourceId/bounce   — mark a payment as bounced/dishonoured
// PUT /brs/:sourceType/:sourceId/unbound  — clear the bounce flag
// ─────────────────────────────────────────────────────────────────────────────
router.put("/:sourceType/:sourceId/bounce", async (req, res) => {
  const { sourceType, sourceId } = req.params;
  if (!RECONCILABLE_SOURCE_TYPES.includes(sourceType))
    return res.status(400).json({ error: "This entry's source isn't recognised. Refresh the page and try again." });

  const { bounceDate, bounceReason, bounceRemarks } = req.body;
  if (!bounceDate || !bounceReason)
    return res.status(400).json({ error: "Pick the bounce date and enter the reason it bounced." });

  try {
    const pool = getPool();
    // Same rule as clear: only an Approved document can be bounced.
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
    const blocked = await findUnapproved(tx, [{ SourceType: sourceType, SourceID: parseInt(sourceId) }]);
    if (blocked.length) {
      await tx.rollback();
      return res.status(400).json(unapprovedResponse(blocked));
    }
    await tx
      .request()
      .input("SourceType",    sql.NVarChar(20),  sourceType)
      .input("SourceID",      sql.Int,            parseInt(sourceId))
      .input("BounceDate",    sql.Date,           bounceDate)
      .input("BounceReason",  sql.NVarChar(200),  bounceReason)
      .input("BounceRemarks", sql.NVarChar(500),  bounceRemarks || null)
      .query(`
        IF EXISTS (
          SELECT 1 FROM BankReconciliation
          WHERE SourceType = @SourceType AND SourceID = @SourceID
        )
          UPDATE BankReconciliation
          SET IsBounced     = 1,
              IsMatched     = 0,
              BounceDate    = @BounceDate,
              BounceReason  = @BounceReason,
              BounceRemarks = @BounceRemarks,
              UpdatedAt     = GETDATE()
          WHERE SourceType = @SourceType AND SourceID = @SourceID
        ELSE
          INSERT INTO BankReconciliation
            (SourceType, SourceID, IsMatched, IsBounced, BounceDate, BounceReason, BounceRemarks, CreatedAt)
          VALUES
            (@SourceType, @SourceID, 0, 1, @BounceDate, @BounceReason, @BounceRemarks, GETDATE())
      `);
    await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch { /* already ended */ }
      throw txErr;
    }

    // A bounced instrument never actually moved money — reverse its GL
    // posting now, before the response, so a caller sees the true outcome
    // instead of the BankReconciliation flag and the ledger disagreeing.
    const glReversal = await reverseGLForBounce(pool, sourceType, parseInt(sourceId));
    if (!glReversal.reversed) {
      console.warn(`BRS bounce: ${sourceType} ${sourceId} — GL not reversed (${glReversal.reason})`);
    }

    // A CRM customer's payment: the booking stops counting it (milestones
    // reopen, the money goes back on account). This is a separate transaction
    // from the BRS flag and GL reversal, so surface failures for an explicit retry.
    let crm = null;
    if (sourceType === "RECEIVED") {
      try {
        crm = await require("../services/crmBouncedPayment").unwindBouncedCrmPayment(pool, parseInt(sourceId), bounceReason, req.user?.userId ?? null);
        if (crm?.crm) for (const k of ["crm-payments", "crm-bookings", "crm-money-receipts", "crm-on-account"]) await bumpCacheVersion(k);
      } catch (crmErr) {
        console.error("BRS bounce: CRM unwind failed for receipt", sourceId, crmErr.message);
        crm = { crm: true, error: crmErr.message };
      }
      for (const k of ["crm-payments", "crm-bookings", "crm-money-receipts", "crm-on-account"]) await bumpCacheVersion(k);
    }

    await bumpCacheVersion("brs");
    await bumpCacheVersion(sourceType === "PAYMENT" ? "new-payment" : "received-payment");
    if (crm?.error) {
      return res.status(503).json({
        error: "Payment marked bounced, but the CRM unwind failed. Retry the bounce action to finish reconciling the booking.",
        retryable: true,
        bounced: true,
        glReversed: glReversal.reversed || !!crm?.glReversed,
        crm: { error: crm.error },
      });
    }
    res.json({ message: "Marked as bounced", glReversed: glReversal.reversed || !!crm?.glReversed,
      ...(crm?.crm ? { crm: { bookingId: crm.bookingId, reversed: crm.reversed, invoicesToReview: crm.invoices || [], error: crm.error } } : {}) });

    // Fire-and-forget — bounced cheques must not count as paid, update after responding
    if (sourceType === "PAYMENT") {
      const pool2 = getPool();
      pool2.request()
        .input("PPaymentID", sql.Int, parseInt(sourceId))
        .query("SELECT PExpenseRef FROM dbo.NewPayment WHERE PPaymentID = @PPaymentID")
        .then((refRes) => {
          const expenseRef = refRes.recordset[0]?.PExpenseRef;
          if (expenseRef) return syncBillStatus(pool2, sql, expenseRef);
        })
        .catch((err) => console.warn("syncBillStatus after bounce failed:", err.message));
    }
  } catch (err) {
    console.error("BRS bounce error:", err);
    res.status(500).json({ error: "Failed to mark as bounced" });
  }
});

// ── Legacy match/unmatch routes kept for backward compat ──────────────────────
router.put("/:id/match", async (req, res) => {
  try {
    const pool = getPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const row = (await tx.request().input("id", sql.Int, req.params.id)
        .query("SELECT SourceType, SourceID FROM BankReconciliation WITH (UPDLOCK, HOLDLOCK) WHERE BRSID = @id")).recordset[0];
      const blocked = row ? await findUnapproved(tx, [row]) : [];
      if (blocked.length) {
        await tx.rollback();
        return res.status(400).json(unapprovedResponse(blocked));
      }
      await tx.request().input("id", sql.Int, req.params.id)
        .query("UPDATE BankReconciliation SET IsMatched = 1 WHERE BRSID = @id");
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch { /* already ended */ }
      throw txErr;
    }
    await bumpCacheVersion("brs");
    res.json({ message: "Marked as matched" });
  } catch (err) {
    res.status(500).json({ error: "Match failed" });
  }
});

router.put("/:id/unmatch", async (req, res) => {
  try {
    const pool = getPool();
    await pool
      .request()
      .input("id", sql.Int, req.params.id)
      .query("UPDATE BankReconciliation SET IsMatched = 0 WHERE BRSID = @id");
    await bumpCacheVersion("brs");
    res.json({ message: "Marked as unmatched" });
  } catch (err) {
    res.status(500).json({ error: "Unmatch failed" });
  }
});

// ── Auto-match (legacy) ───────────────────────────────────────────────────────
router.put("/auto-match", async (req, res) => {
  res.json({
    message: "Auto-match is not applicable to the unified BRS view.",
  });
});

module.exports = router;
