const express = require("express");
const { REFUND_TRANSFER_MODES } = require("../constants/crmStatuses");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { projectPredicate, projectParamGuard, paymentProjectSql, ebResolvedProjectSql, assertProjectRawAllowed } = require("../services/projectScope");

// Any :id route — refuse a payment whose project is outside the user's scope.
router.param("id", projectParamGuard(`SELECT ${paymentProjectSql("np")} AS ProjectId FROM dbo.NewPayment np WHERE np.PPaymentID = @id`));

// A restricted user may only record a payment against a project they can see:
// the one on the form, else the one on the invoice it settles.
async function assertPaymentProjectAllowed(req, res, body) {
  if (!req.projectScope) return true;
  let raw = body?.PProject;
  if ((raw == null || String(raw).trim() === "") && body?.PExpenseRef) {
    const r = await getPool().request().input("d", sql.NVarChar(100), String(body.PExpenseRef))
      .query(`SELECT TOP 1 ${ebResolvedProjectSql("eb")} AS pid FROM dbo.ExpenseBooking eb WHERE eb.EDocNo = @d`);
    raw = r.recordset[0]?.pid;
  }
  return assertProjectRawAllowed(req, res, raw);
}
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const { transition } = require("../services/approvalService");
const { snapshotRow, recordAmendment } = require("../services/amendmentLog");
const { assertProjectVisibleToCompany } = require("../services/projectVisibility");
const { normalizePaymentDimensions } = require("../services/paymentDimensions");
const { requirePageRight } = require("../middleware/requirePageRight");
const { checkPermissionForMethod } = require("../middleware/routePermission");
const { validateBody } = require("../middleware/validateRequest");
const { paymentBodySchema } = require("../validation/financialRouteSchemas");
const {
  lockNextDocNumber,
  backPatchRecordId,
  resolveDocTypeId,
} = require("../utils/docNumberLock");
const { syncBillStatus } = require("../utils/syncBillStatus");
const {
  normalizeAllocations,
  sumAllocations,
  replaceAllocations,
  getAllocationsForMany,
} = require("../services/expenseHeadAllocation");
const {
  replaceLinks,
  getLinks,
  getLinksForMany,
} = require("../services/paymentExpenseBookingLink");

// Approve/Reject are exempt from this blanket per-module permission gate —
// transition() (approvalService.js) is the real authority there (role
// whitelist / approval-inbox edit right / named workflow approver). Without
// this, a person Approval Setup named as an approver but who never got this
// module's own CanEdit permission under the legacy Finance/Payments role
// grid got "Access denied" right here, before transition() ever ran — same
// bug class already fixed by removing requirePageRight from those two
// routes directly (this blanket check is a second, separate gate that fix
// didn't reach).
router.use((req, res, next) => {
  if (req.path.endsWith("/approve") || req.path.endsWith("/reject")) return next();
  return checkPermissionForMethod("Finance", "Payments")(req, res, next);
});

const requireUserEmail = (req, res) => {
  const email = req.user?.email;
  if (!email) {
    res.status(401).json({ error: "User context missing" });
    return null;
  }
  return email;
};

function normalizeBankId(value) {
  const bankId = Number(value);
  return Number.isFinite(bankId) && bankId > 0 ? bankId : null;
}

// "Merge invoices into one payment" (migration 501) — validates a proposed
// set of ExpenseBooking ids and returns everything the create-payment route
// needs to build the merged payment from scratch: the per-invoice link rows
// (full settlement each, TDS already netted out) and the ONE shared
// company/project/supplier every invoice in the set must agree on. Throws
// (with .status = 400) on any mismatch — never trusts the client's own
// company/project/partyId fields for a merged payment, since those are
// derived here from the invoices themselves, not re-validated against them.
async function resolveMergedInvoices(pool, sql, expenseBookingIds) {
  const ids = [...new Set(expenseBookingIds)]
    .map((id) => parseInt(id, 10))
    .filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length < 2) {
    const err = new Error("Merging invoices requires at least two.");
    err.status = 400;
    throw err;
  }

  const req = pool.request();
  const placeholders = ids.map((id, i) => {
    req.input(`id${i}`, sql.Int, id);
    return `@id${i}`;
  });
  const result = await req.query(`
    SELECT
      eb.Eid, eb.EDocNo, eb.EStatus, eb.EEmiPayment, eb.EBillStatus,
      eb.ECompanyId, eb.EProjectName,
      -- EProjectName is stored inconsistently — a numeric enterprise id as
      -- text for most bookings, but a literal project NAME for others (same
      -- ambiguity NewPayment.PCompany/PProject already have, see
      -- resolvePaymentCompanyId's comment below). TRY_CAST-ing it to an int
      -- and comparing THAT silently treated two invoices as "different
      -- projects" whenever one was the numeric-id shape and the other the
      -- literal-name shape, even though they displayed (and had already
      -- passed the picker's own name-based filter) as the exact same
      -- project. ProjectKey instead resolves to the enterprise's own name
      -- when the value is a valid id, falling back to the raw value when
      -- it's already a name — the same COALESCE expenseBooking.js's own
      -- /options route already uses to DISPLAY a project name, so "same
      -- project" here means exactly what the picker already showed the
      -- user as matching.
      COALESCE(proj.name, eb.EProjectName) AS ProjectKey,
      proj.id AS ProjectId,
      ISNULL(eb.TDSAmount, 0) AS TDSAmount,
      ISNULL(eb.ERemainingAmount, ISNULL(eb.ENetAmount, ISNULL(eb.EAmount, 0))) AS RemainingAmount,
      CASE
        WHEN eb.ESourceType = 'GRN'      AND eb.ESourceId IS NOT NULL THEN ahm.LHeadId
        WHEN eb.ESourceType IN ('PO','WO_PO')                          THEN po_supp.LHeadId
        WHEN eb.ESourceType = 'WORK_DONE'                              THEN wd_supp.LHeadId
        WHEN eb.ESourceType = 'WO'                                     THEN wo_supp.LHeadId
        ELSE eb.LHeadId
      END AS SupplierId,
      CASE WHEN EXISTS (
        SELECT 1 FROM dbo.DebitNote dn WHERE dn.bill_id = eb.Eid AND dn.is_active = 1
      ) THEN 1 ELSE 0 END AS HasActiveDebitNote
    FROM dbo.ExpenseBooking eb
    LEFT JOIN dbo.enterprise proj ON proj.id = TRY_CAST(eb.EProjectName AS INT)
    LEFT JOIN dbo.GoodsReceiptNotes grn
      ON eb.ESourceType = 'GRN' AND grn.GRNID = TRY_CAST(eb.ESourceId AS INT)
    LEFT JOIN dbo.AccountHeadMaster ahm ON ahm.LHeadId = grn.SupplierID
    LEFT JOIN dbo.PurchaseOrders po_supp_po
      ON eb.ESourceType IN ('PO','WO_PO') AND po_supp_po.PurchaseOrderID = TRY_CAST(eb.ESourceId AS INT)
    LEFT JOIN dbo.AccountHeadMaster po_supp ON po_supp.LHeadId = po_supp_po.SupplierID
    LEFT JOIN dbo.WorkDone wd_supp_wd
      ON eb.ESourceType = 'WORK_DONE' AND wd_supp_wd.ID = TRY_CAST(eb.ESourceId AS INT)
    LEFT JOIN dbo.AccountHeadMaster wd_supp ON wd_supp.LHeadId = wd_supp_wd.SupplierId
    LEFT JOIN dbo.WorkOrderHeader wo_supp_wo
      ON eb.ESourceType = 'WO' AND wo_supp_wo.Id = TRY_CAST(eb.ESourceId AS INT)
    LEFT JOIN dbo.AccountHeadMaster wo_supp
      ON wo_supp.LHeadId = COALESCE(wo_supp_wo.SupplierId, wo_supp_wo.ContractorId)
    WHERE eb.Eid IN (${placeholders.join(",")})
  `);

  // In the order the ids came — the first picked invoice's project is the payment's own, and the links
  // (which the GL posting reads first-to-last) keep that order.
  const rows = result.recordset.sort((a, b) => ids.indexOf(a.Eid) - ids.indexOf(b.Eid));
  const bad = (msg) => { const e = new Error(msg); e.status = 400; throw e; };

  if (rows.length !== ids.length) bad("One or more invoices in this merge could not be found.");
  for (const r of rows) {
    if (r.EStatus !== "Approved") bad(`${r.EDocNo}: only Approved invoices can be paid.`);
    if (r.EEmiPayment) bad(`${r.EDocNo}: EMI-enabled invoices are paid via their own installments, not a merge.`);
    if (r.HasActiveDebitNote) bad(`${r.EDocNo}: has an active Debit Note — settle that first.`);
    if (!r.SupplierId) bad(`${r.EDocNo}: could not resolve its supplier/party account.`);
    if (Number(r.RemainingAmount) <= 0) bad(`${r.EDocNo}: already fully paid — nothing left to merge.`);
  }

  // Trim+lowercase ProjectKey specifically — it can fall back to the raw,
  // manually-entered EProjectName text (see its own comment above) when the
  // invoice isn't on a real enterprise id, and stray whitespace there
  // shouldn't split two otherwise-identical projects into "different".
  const distinctCompanies = new Set(rows.map((r) => Number(r.ECompanyId)));
  const distinctProjects = new Set(rows.map((r) => String(r.ProjectKey ?? "").trim().toLowerCase()));
  const distinctSuppliers = new Set(rows.map((r) => Number(r.SupplierId)));
  if (distinctCompanies.size > 1) bad("All merged invoices must belong to the same company.");
  if (distinctSuppliers.size > 1) bad("All merged invoices must share the same supplier.");
  // Different projects merge when the company is on each of them — its own project or one tagged to it
  // (Project Master's extra companies), e.g. Delta Realty paying its Boulevard and Magnus invoices together.
  // Each invoice's ledger line keeps its own project.
  if (distinctProjects.size > 1) {
    const projectIds = [...new Set(rows.map((r) => r.ProjectId))];
    if (projectIds.some((id) => !id)) bad("Invoices of different projects can be merged only when each is on a project from Project Master.");
    const preq = pool.request().input("co", sql.Int, Number(rows[0].ECompanyId));
    const pph = projectIds.map((id, i) => { preq.input(`p${i}`, sql.Int, id); return `@p${i}`; });
    const off = (await preq.query(`
      SELECT p.name FROM dbo.enterprise p
      WHERE p.id IN (${pph.join(",")})
        AND ISNULL(p.company_id, 0) <> @co
        AND NOT EXISTS (SELECT 1 FROM dbo.ProjectCompanies pc WHERE pc.ProjectId = p.id AND pc.CompanyId = @co)
    `)).recordset;
    if (off.length) bad(`${off.map((p) => p.name).join(", ")} is not tagged to the invoices' company.`);
  }

  const links = rows.map((r) => ({
    expenseBookingId: r.Eid,
    eDocNo: r.EDocNo,
    allocatedAmount: Math.round(Number(r.RemainingAmount) * 100) / 100,
    tdsAmount: Number(r.TDSAmount) || 0,
  }));

  return {
    links,
    companyId: rows[0].ECompanyId,
    // Raw EProjectName (not ProjectKey) — PProject stores whatever shape
    // the source invoice itself used (id-as-text or literal name), same
    // convention a normal single-invoice payment already relies on.
    projectRaw: rows[0].EProjectName,
    supplierId: rows[0].SupplierId,
    totalAmount: Math.round(links.reduce((s, l) => s + l.allocatedAmount, 0) * 100) / 100,
  };
}

function paymentReferenceForBrokerage(row) {
  return row.PNeftNumber || row.PUpiTransactionId || row.PRtgsReference ||
    row.PImpsReference || row.PCardReference || row.PChequeNo || row.DocNo || null;
}

// Resolves the dbo.FinYear row a payment date falls into — the year in the
// payment's own PDate IS the financial year it belongs to, independent of
// DocYear (which only reflects the calendar year the doc number was issued
// in). Used so direct/manual payments (no linked ExpenseBooking) are still
// correctly filterable/displayable by Financial Year in Reports.
// NewPayment.PCompany holds either the enterprise id ("23") or, for payments
// saved from the current form, the company's NAME ("ABC TEST COMPANY") — both
// shapes exist in the data (see also brs.js's dual match). TDS needs the id.
async function resolvePaymentCompanyId(pool, pCompany) {
  const text = String(pCompany ?? "").trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return parseInt(text, 10);
  const r = await pool
    .request()
    .input("Name", sql.NVarChar(255), text)
    .query("SELECT TOP 1 id FROM dbo.enterprise WHERE name = @Name AND business_type = 'C'");
  return r.recordset[0]?.id ?? null;
}

async function resolveFinYearId(pool, pDate) {
  if (!pDate) return null;
  const result = await pool
    .request()
    .input("PDate", sql.Date, pDate)
    .query(`
      SELECT TOP 1 FId FROM dbo.FinYear
      WHERE @PDate >= FStartDate AND @PDate <= FEndDate
      ORDER BY FStartDate DESC
    `);
  return result.recordset[0]?.FId ?? null;
}

// syncBillStatus is imported from ../utils/syncBillStatus
// Wrap to match existing call sites that pass (pool, expenseRef) without sql
const _syncBillStatus = (pool, expenseRef) => syncBillStatus(pool, sql, expenseRef);

// ── GET all payments ──────────────────────────────────────────────────────────
router.get("/", cache("new-payment", 300), async (req, res) => {
  try {
    const pool = getPool();
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 10, 1), 100);
    const offset = (page - 1) * limit;
    // String() coercion guards against Express parsing duplicate params as an
    // array (e.g. ?supplier[]=a&supplier[]=b), which would make .trim() throw.
    const search = req.query.supplier ? String(req.query.supplier).trim() : "";
    // The party filter picks one AccountHeadMaster row, so it filters by that row's id: by name, two heads sharing
    // a name (a partner who is also an employee, a vendor and an employee) matched each other's payments, and a
    // payment against a direct invoice was only found through the payment's own party.
    const supplierId = parseInt(req.query.supplierId, 10) || null;
    const companyId = req.query.company ? String(req.query.company).trim() : "";
    const project = req.query.project ? String(req.query.project).trim() : "";
    const finYear = req.query.finYear ? String(req.query.finYear).trim() : "";
    const docNumber = req.query.docNumber ? String(req.query.docNumber).trim() : "";
    const docDate = req.query.docDate ? String(req.query.docDate).trim() : "";
    const dateParam = req.query.date ? String(req.query.date).trim() : "";
    const dueDate = req.query.dueDate ? String(req.query.dueDate).trim() : "";
    const remarks = req.query.remarks ? String(req.query.remarks).trim() : "";
    // Cheque number (np.PChequeNo) - "contains", so typing the last digits of a cheque finds it.
    const chequeNo = req.query.chequeNo ? String(req.query.chequeNo).trim().slice(0, 50) : "";
    const idFilter = req.query.id ? parseInt(req.query.id, 10) : null;
    // Payment Date (np.PDate) range — list view's Date filter.
    const dateFrom = req.query.from ? String(req.query.from).trim() : "";
    const dateTo = req.query.to ? String(req.query.to).trim() : "";

    // Every column here is qualified with np. — the data query joins
    // dbo.GoodsReceiptNotes and dbo.PurchaseOrders, both of which also have a
    // DocNo column, so an unqualified `DocNo LIKE @search`/`DocNo LIKE
    // @docNumber` throws "Ambiguous column name 'DocNo'" the moment the
    // search or docNumber filter is used. The count query below is aliased
    // to match.
    //
    // The "Supplier / Contractor / Broker" filter (search) matches this
    // same resolved-supplier expression the SELECT below exposes as
    // PSupplierName — np.PPaymentName is just a free-text purpose/remarks
    // field ("Overhead Expenses", "v2", "test payment"), essentially never
    // the party's actual name, so a supplier search against it alone
    // silently found nothing for the vast majority of payments. Both the
    // count and data queries need the same supplier-resolving joins for
    // this to work (SUPPLIER_JOINS_SQL below, shared with the data query's
    // own copy further down).
    const SUPPLIER_JOINS_SQL = `
      LEFT JOIN dbo.ExpenseBooking eb_s ON eb_s.EDocNo = np.PExpenseRef
      LEFT JOIN dbo.PurchaseOrders po_s
        ON eb_s.ESourceType = 'PO' AND po_s.PurchaseOrderID = TRY_CAST(eb_s.ESourceId AS INT)
      LEFT JOIN dbo.GoodsReceiptNotes grn_eb_s
        ON eb_s.ESourceType = 'GRN' AND grn_eb_s.GRNID = TRY_CAST(eb_s.ESourceId AS INT)
      LEFT JOIN dbo.AccountHeadMaster grn_sup_s ON grn_sup_s.LHeadId = grn_eb_s.SupplierID
      LEFT JOIN dbo.AccountHeadMaster po_sup_s ON po_sup_s.LHeadId = po_s.SupplierID
      LEFT JOIN dbo.GoodsReceiptNotes grn2_s
        ON eb_s.ESourceType NOT IN ('GRN','PO') AND grn2_s.POID = po_s.PurchaseOrderID
      LEFT JOIN dbo.AccountHeadMaster grn2_sup_s ON grn2_sup_s.LHeadId = grn2_s.SupplierID
      LEFT JOIN dbo.AccountHeadMaster party_head_s ON party_head_s.LHeadId = np.PPartyId
    `;
    // A payment's party: the invoice's PO/GRN supplier, the supplier picked on a direct invoice (eb.LHeadId), or the
    // party picked on the payment itself.
    const SUPPLIER_ID_MATCH_SQL = `(np.PPartyId = @supplierId OR eb_s.LHeadId = @supplierId
      OR grn_sup_s.LHeadId = @supplierId OR po_sup_s.LHeadId = @supplierId OR grn2_sup_s.LHeadId = @supplierId)`;
    const RESOLVED_SUPPLIER_SQL = `
      COALESCE(
        CASE
          WHEN eb_s.ESourceType = 'GRN' THEN grn_sup_s.LHeadName
          WHEN eb_s.ESourceType = 'PO'  THEN po_sup_s.LHeadName
          ELSE grn2_sup_s.LHeadName
        END,
        party_head_s.LHeadName
      )
    `;

    const conditions = [];
    if (req.projectScope) conditions.push(projectPredicate(req.projectScope, paymentProjectSql("np"), "").trim());
    if (idFilter) conditions.push(`np.PPaymentID = @idFilter`);
    if (supplierId) conditions.push(SUPPLIER_ID_MATCH_SQL);
    if (search) {
      conditions.push(`(np.PPaymentName LIKE @search
          OR np.DocNo LIKE @search
          OR np.PExpenseRef LIKE @search
          OR np.PProject LIKE @search
          OR np.PCompany LIKE @search
          OR np.PBankName LIKE @search
          OR ${RESOLVED_SUPPLIER_SQL} LIKE @search)`);
    }
    // The company / project filter sends a name or an id, and a payment holds either: match both.
    if (companyId) conditions.push(`(np.PCompany = @companyId OR np.PCompany IN (SELECT CAST(ent.id AS VARCHAR(20)) FROM dbo.enterprise ent WHERE ent.business_type = 'C' AND (ent.name = @companyId OR CAST(ent.id AS VARCHAR(20)) = @companyId)) OR np.PCompany IN (SELECT ent.name FROM dbo.enterprise ent WHERE ent.business_type = 'C' AND CAST(ent.id AS VARCHAR(20)) = @companyId))`);
    if (project) conditions.push(`(np.PProject LIKE @project OR np.PProject IN (SELECT CAST(ent.id AS VARCHAR(20)) FROM dbo.enterprise ent WHERE ent.business_type = 'P' AND ent.name LIKE @project))`);
    // Filters by the FinYear the payment's own PDate falls into (PFinYearId
    // — resolved at save time, see resolveFinYearId), matching the same
    // dbo.FinYear.FId the Reports page's FY dropdown sends. NOT DocYear,
    // which is just the calendar year the doc number happened to be issued
    // in and never matches a FinYear.FId.
    if (finYear) conditions.push(`np.PFinYearId = @finYear`);
    if (docNumber) conditions.push(`np.DocNo LIKE @docNumber`);
    if (docDate) conditions.push(`CAST(np.PCreatedAt AS DATE) = @docDate`);
    if (dateParam) conditions.push(`np.PDate = @dateParam`);
    if (dueDate) conditions.push(`np.PChequeDate = @dueDate`);
    if (chequeNo) conditions.push(`np.PChequeNo LIKE @chequeNo`);
    if (dateFrom) conditions.push(`np.PDate >= @dateFrom`);
    if (dateTo) conditions.push(`np.PDate <= @dateTo`);
    if (remarks)
      conditions.push(
        `(np.PPaymentName LIKE @remarks OR np.PExpenseRef LIKE @remarks)`,
      );

    const whereClause = conditions.length
      ? `WHERE ${conditions.join(" AND ")}`
      : "";

    const request = pool.request();
    if (idFilter) request.input("idFilter", sql.Int, idFilter);
    if (supplierId) request.input("supplierId", sql.Int, supplierId);
    if (search) request.input("search", sql.NVarChar(200), `%${search}%`);
    if (companyId) request.input("companyId", sql.NVarChar(50), companyId);
    if (project) request.input("project", sql.NVarChar(200), `%${project}%`);
    if (finYear) request.input("finYear", sql.Int, parseInt(finYear));
    if (docNumber)
      request.input("docNumber", sql.NVarChar(100), `%${docNumber}%`);
    if (docDate) request.input("docDate", sql.Date, docDate);
    if (dateParam) request.input("dateParam", sql.Date, dateParam);
    if (dueDate) request.input("dueDate", sql.Date, dueDate);
    if (dateFrom) request.input("dateFrom", sql.Date, dateFrom);
    if (dateTo) request.input("dateTo", sql.Date, dateTo);
    if (remarks) request.input("remarks", sql.NVarChar(200), `%${remarks}%`);
    if (chequeNo) request.input("chequeNo", sql.NVarChar(60), `%${chequeNo}%`);

    // Totals over every payment matching the filters (not just this page) — the list's Total paid / By cheque / By cash.
    const countResult = await request.query(
      `SELECT COUNT(*) AS total,
              ISNULL(SUM(np.PAmount), 0) AS totalAmount,
              SUM(CASE WHEN np.PMode IN ('Cheque', 'Post-Dated Cheque') THEN 1 ELSE 0 END) AS chequeCount,
              SUM(CASE WHEN np.PMode = 'Cash' THEN 1 ELSE 0 END) AS cashCount
       FROM dbo.NewPayment np ${SUPPLIER_JOINS_SQL} ${whereClause}`,
    );
    const total = parseInt(countResult.recordset[0].total);
    const summary = {
      totalAmount: Number(countResult.recordset[0].totalAmount) || 0,
      chequeCount: Number(countResult.recordset[0].chequeCount) || 0,
      cashCount: Number(countResult.recordset[0].cashCount) || 0,
    };

    const dataRequest = pool
      .request()
      .input("offset", sql.Int, offset)
      .input("limit", sql.Int, limit);
    if (idFilter) dataRequest.input("idFilter", sql.Int, idFilter);
    if (supplierId) dataRequest.input("supplierId", sql.Int, supplierId);
    if (search) dataRequest.input("search", sql.NVarChar(200), `%${search}%`);
    if (companyId) dataRequest.input("companyId", sql.NVarChar(50), companyId);
    if (project)
      dataRequest.input("project", sql.NVarChar(200), `%${project}%`);
    if (finYear) dataRequest.input("finYear", sql.Int, parseInt(finYear));
    if (docNumber)
      dataRequest.input("docNumber", sql.NVarChar(100), `%${docNumber}%`);
    if (docDate) dataRequest.input("docDate", sql.Date, docDate);
    if (dateParam) dataRequest.input("dateParam", sql.Date, dateParam);
    if (dueDate) dataRequest.input("dueDate", sql.Date, dueDate);
    if (dateFrom) dataRequest.input("dateFrom", sql.Date, dateFrom);
    if (dateTo) dataRequest.input("dateTo", sql.Date, dateTo);
    if (remarks)
      dataRequest.input("remarks", sql.NVarChar(200), `%${remarks}%`);
    if (chequeNo) dataRequest.input("chequeNo", sql.NVarChar(60), `%${chequeNo}%`);

    const result = await dataRequest.query(`
      SELECT
        np.*,
        COALESCE(pcu.name, np.PCreatedBy)                  AS CreatedByName,
        -- Company name (resolved from enterprise table via PCompany text match)
        ISNULL(ec.name, np.PCompany)                       AS PCompanyName,
        -- Project name (resolved from EB → enterprise, or PO → enterprise)
        COALESCE(ep.name, po_proj.name, np_proj.name, np.PProject) AS PProjectName,
        mproj.Names                                        AS PMergedProjectNames,
        -- Supplier/contractor name — from the ExpenseBooking resolved chain
        -- when this payment is linked to an invoice, otherwise fall back to
        -- the party (PPartyId) picked directly on a direct/TOD payment.
        COALESCE(
          CASE
            WHEN eb.ESourceType = 'GRN' THEN grn_sup.LHeadName
            WHEN eb.ESourceType = 'PO'  THEN po_sup.LHeadName
            ELSE grn2_sup.LHeadName
          END,
          party_head.LHeadName
        )                                                  AS PSupplierName,
        -- Supplier contact person
        COALESCE(
          CASE
            WHEN eb.ESourceType = 'GRN' THEN grn_sup.LHeadContactPerson
            WHEN eb.ESourceType = 'PO'  THEN po_sup.LHeadContactPerson
            ELSE grn2_sup.LHeadContactPerson
          END,
          party_head.LHeadContactPerson
        )                                                  AS PSupplierContact,
        -- Net Payable (the payment amount already on np.PAmount, but also expose EB net for reference)
        ISNULL(eb.ENetAmount, eb.EAmount)                  AS EBNetPayable,
        -- Tax amount: computed as (ENetAmount - EAmount) when both are set, else 0
        -- EAmount = taxable base, ENetAmount = amount after tax
        CASE
          WHEN eb.ENetAmount IS NOT NULL AND eb.EAmount IS NOT NULL
          THEN ROUND(eb.ENetAmount - eb.EAmount, 2)
          ELSE 0
        END                                                AS TaxAmount,
        -- Taxable / Base amount
        ISNULL(eb.EAmount, 0)                              AS TaxableAmount,
        -- HSN codes from GRN items (comma-separated, via scalar subquery)
        (
          SELECT STRING_AGG(ISNULL(j.hsnCode, j.HsnCode), ', ')
          FROM dbo.GoodsReceiptNotes grn_hsn
          CROSS APPLY OPENJSON(grn_hsn.GRNItems) WITH (
            hsnCode NVARCHAR(50) '$.hsnCode',
            HsnCode NVARCHAR(50) '$.HsnCode'
          ) j
          WHERE grn_hsn.GRNID = TRY_CAST(eb.ESourceId AS INT)
            AND eb.ESourceType = 'GRN'
        )                                                  AS HSNCodes,
        -- Financial year from ExpenseBooking
        -- Financial year: prefer the linked ExpenseBooking's own EFinYear;
        -- for direct/manual payments (no linked EB) fall back to the FinYear
        -- resolved from the payment's own PDate (see resolveFinYearId).
        ISNULL(eb.EFinYear, ISNULL(pfy.FName, ''))         AS EBFinYear,
        -- Ref Doc = the ExpenseBooking DocNo
        eb.EDocNo                                          AS RefDoc,
        -- Expense Booking primary key — used by "Pay Remaining" to pre-fill the form
        eb.Eid                                             AS PExpenseId,
        -- Journal Voucher this payment settles (JVLineId, migration 417) —
        -- so the list's Expense Ref column can show a JV chip the same way
        -- it shows an invoice/GRN chip, instead of a bare "—".
        COALESCE(
          (
            SELECT jv.JVNo FROM dbo.JournalVoucherLines jvl
            JOIN dbo.JournalVoucher jv ON jv.JVID = jvl.JVID
            WHERE jvl.LineID = np.JVLineId
          ),
          -- a payment settling several JV lines (migration 620) lists them all
          (
            SELECT STRING_AGG(jv2.JVNo, ', ') WITHIN GROUP (ORDER BY jv2.JVNo)
            FROM dbo.PaymentJvLineLink pjl
            JOIN dbo.JournalVoucherLines jvl2 ON jvl2.LineID = pjl.JVLineId
            JOIN dbo.JournalVoucher jv2 ON jv2.JVID = jvl2.JVID
            WHERE pjl.PPaymentID = np.PPaymentID
          )
        )                                                  AS JVNo,
        -- EB DocDate for reference
        eb.EDocDate                                        AS EBDocDate,
        -- Card display info (last 4 digits + network) when PCardId is set
        cmast.card_number                                  AS PCardNumber,
        cmast.card_network                                 AS PCardNetwork,
        cmast.card_holder_name                              AS PCardHolderName,
        -- BRS state
        COALESCE(brc_list.IsMatched, 0)                    AS IsMatched,
        COALESCE(brc_list.IsBounced, 0)                    AS IsBounced,
        brc_list.BounceDate,
        brc_list.BounceReason,
        -- Computed display status (derived from approval status + BRS state + replacement chain)
        CASE
          WHEN EXISTS (
            SELECT 1 FROM dbo.NewPayment r2
            WHERE r2.ReplacesPaymentId = np.PPaymentID
              AND r2.Status NOT IN ('Rejected', 'Deleted')
          ) THEN 'Reissued'
          WHEN np.PIsChequeCancelled = 1
            THEN 'Cheque Cancelled'
          WHEN COALESCE(brc_list.IsBounced, 0) = 1
            THEN 'Cheque Bounced'
          WHEN COALESCE(brc_list.IsMatched, 0) = 1
            AND np.PMode IN ('Cheque', 'Post-Dated Cheque')
            THEN 'Cheque Cleared'
          WHEN np.Status = 'Approved'
            AND np.PMode IN ('Cheque', 'Post-Dated Cheque')
            THEN 'Cheque Issued'
          WHEN np.Status = 'Approved'
            THEN 'Success'
          WHEN np.Status = 'Pending'
            THEN 'Pending'
          WHEN np.Status = 'Rejected'
            THEN 'Failed'
          WHEN np.Status = 'Deleted'
            THEN 'Cancelled'
          ELSE np.Status
        END                                                AS DisplayStatus
      FROM dbo.NewPayment np
      -- A merged payment's every project (its invoices can span the company's projects).
      OUTER APPLY (
        SELECT STRING_AGG(x.ProjName, ', ') AS Names FROM (
          SELECT DISTINCT COALESCE(lp.name, leb.EProjectName) AS ProjName
          FROM dbo.PaymentExpenseBookingLink pl
          JOIN dbo.ExpenseBooking leb ON leb.Eid = pl.ExpenseBookingId
          LEFT JOIN dbo.enterprise lp ON lp.id = TRY_CAST(leb.EProjectName AS INT)
          WHERE pl.PPaymentID = np.PPaymentID
        ) x
      ) mproj
      LEFT JOIN dbo.users pcu ON pcu.email = np.PCreatedBy
      LEFT JOIN dbo.ExpenseBooking eb ON eb.EDocNo = np.PExpenseRef
      LEFT JOIN dbo.FinYear pfy ON pfy.FId = np.PFinYearId
      LEFT JOIN dbo.card_master cmast ON cmast.id = np.PCardId
      -- Resolve company
      LEFT JOIN dbo.enterprise ec
        ON ec.id = TRY_CAST(np.PCompany AS INT) AND ec.business_type = 'C'
      -- Resolve project from EB
      LEFT JOIN dbo.enterprise ep
        ON ep.id = TRY_CAST(eb.EProjectName AS INT) AND ep.business_type = 'P'
      -- Resolve project via PO when EB source is PO
      LEFT JOIN dbo.PurchaseOrders po
        ON eb.ESourceType = 'PO' AND po.PurchaseOrderID = TRY_CAST(eb.ESourceId AS INT)
      LEFT JOIN dbo.enterprise po_proj
        ON po_proj.id = po.ProjectId AND po_proj.business_type = 'P'
      -- Resolve project directly from np.PProject — same "the field itself
      -- is a raw enterprise id as text" case as np.PCompany/ec above, for a
      -- payment with no ExpenseBooking/PO linkage at all (CRM-sourced
      -- payouts: Brokerage, Refund). Without this, PProjectName silently
      -- fell back to the numeric id text with no company-name-style fix.
      LEFT JOIN dbo.enterprise np_proj
        ON np_proj.id = TRY_CAST(np.PProject AS INT) AND np_proj.business_type = 'P'
      -- Resolve supplier: GRN path
      LEFT JOIN dbo.GoodsReceiptNotes grn_eb
        ON eb.ESourceType = 'GRN' AND grn_eb.GRNID = TRY_CAST(eb.ESourceId AS INT)
      LEFT JOIN dbo.AccountHeadMaster grn_sup
        ON grn_sup.LHeadId = grn_eb.SupplierID
      -- Resolve supplier: PO path
      LEFT JOIN dbo.AccountHeadMaster po_sup
        ON po_sup.LHeadId = po.SupplierID
      -- Resolve supplier: fallback via GRN linked to PO
      LEFT JOIN dbo.GoodsReceiptNotes grn2
        ON eb.ESourceType NOT IN ('GRN','PO') AND grn2.POID = po.PurchaseOrderID
      LEFT JOIN dbo.AccountHeadMaster grn2_sup
        ON grn2_sup.LHeadId = grn2.SupplierID
      -- Resolve party directly picked on a direct/TOD payment (no linked EB)
      LEFT JOIN dbo.AccountHeadMaster party_head
        ON party_head.LHeadId = np.PPartyId
      -- BRS state for DisplayStatus
      LEFT JOIN dbo.BankReconciliation brc_list
        ON  brc_list.SourceType = 'PAYMENT'
        AND brc_list.SourceID   = np.PPaymentID
      ${SUPPLIER_JOINS_SQL}
      ${whereClause}
      ORDER BY np.PPaymentID DESC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);

    // Direct Expense Payment (migration 303) — attach each row's Expense
    // Head allocations (empty for every "normal" payment, which is the vast
    // majority) so the edit form can repopulate the allocation editor.
    const allocMap = await getAllocationsForMany(
      pool, sql, "NewPayment", result.recordset.map((r) => r.PPaymentID),
    );
    // A merged payment's invoices (migration 501), for the list's "Against" column.
    const linkMap = await getLinksForMany(pool, sql, result.recordset.map((r) => r.PPaymentID));
    const dataWithAllocations = result.recordset.map((r) => ({
      ...r,
      EExpenseHeadAllocations: allocMap.get(r.PPaymentID) ?? [],
      MergedInvoiceDocNos: (linkMap.get(r.PPaymentID) ?? []).map((l) => l.eDocNo),
    }));

    res.json({
      data: dataWithAllocations,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      summary,
    });
  } catch (err) {
    console.error("PAYMENT GET ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /:id — full detail for a single payment (used by Trial Balance drill-down) ──
// ── GET /cheque-lots — fetch active lots, optionally filtered by bankId ────────
router.get("/cheque-lots", async (req, res) => {
  try {
    const pool = getPool();
    const bankId = req.query.bankId ? parseInt(req.query.bankId) : null;

    const request = pool.request();
    // ChequeMaster.Status is nvarchar — existing rows store 'Draft' (active)
    // or '0'/'Inactive' (inactive). Migration 121 converts this to BIT, after
    // which active rows become 1. Until then, exclude only explicit inactive values.
    let whereClause =
      "WHERE cm.Status = 1 AND (cm.ChequeEndNumber - cm.ChequeStartNumber + 1) > 0";
    if (bankId) {
      request.input("BankId", sql.Int, bankId);
      whereClause += " AND cm.BankId = @BankId";
    }

    const result = await request.query(`
      SELECT
        cm.CId,
        cm.ChequeLotNumber,
        cm.AccountNumber,
        cm.IFSCCode,
        cm.ChequeStartNumber,
        cm.ChequeEndNumber,
        (cm.ChequeEndNumber - cm.ChequeStartNumber + 1) AS TotalCheques,
        cm.BankId,
        bm.BName        AS BankName,
        bm.BBranch      AS BankBranch,
        bm.BAccountType AS BankAccountType,
        cm.Remarks,
        -- Remaining: explicit arithmetic avoids computed-column resolution issues.
        -- Subtracts both cheques currently attached to an active payment AND
        -- cancelled cheques (dbo.CancelledCheque — permanently blocked from
        -- reissue even though cancellation detaches PChequeLotId from the
        -- originating NewPayment row).
        (cm.ChequeEndNumber - cm.ChequeStartNumber + 1)
          - ISNULL((
              SELECT COUNT(*) FROM dbo.NewPayment np
              WHERE np.PChequeLotId = cm.CId AND np.PChequeNo IS NOT NULL
            ), 0)
          - ISNULL((
              SELECT COUNT(*) FROM dbo.CancelledCheque cc
              WHERE cc.ChequeLotId = cm.CId
            ), 0)
          - ISNULL((
              SELECT COUNT(*) FROM dbo.JournalVoucher jv
              WHERE jv.ChequeLotId = cm.CId AND jv.ChequeNo IS NOT NULL
                AND jv.Status NOT IN ('Rejected', 'Deleted')
            ), 0) AS RemainingCheques
      FROM dbo.ChequeMaster cm
      LEFT JOIN dbo.BankMaster bm ON cm.BankId = bm.BId
      ${whereClause}
      ORDER BY cm.ChequeLotNumber
    `);

    res.json(result.recordset);
  } catch (err) {
    console.error("CHEQUE LOTS GET ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /cheque-numbers/:lotId — list all cheque numbers in a lot with used status ──
router.get("/cheque-numbers/:lotId", async (req, res) => {
  const lotId = parseInt(req.params.lotId);
  if (!lotId) return res.status(400).json({ error: "lotId is required" });

  try {
    const pool = getPool();

    // Fetch lot range
    const lotRes = await pool.request().input("CId", sql.Int, lotId).query(`
      SELECT ChequeStartNumber, ChequeEndNumber
      FROM dbo.ChequeMaster
      WHERE CId = @CId AND Status = 1
    `);

    if (!lotRes.recordset.length) {
      return res
        .status(404)
        .json({ error: "Cheque lot not found or inactive" });
    }

    // mssql returns BIGINT columns as JS strings, not numbers — comparing
    // ("61" <= "100") lexicographically is false, so without Number()
    // coercion the loop below never runs and every lot looks empty.
    const ChequeStartNumber = Number(lotRes.recordset[0].ChequeStartNumber);
    const ChequeEndNumber = Number(lotRes.recordset[0].ChequeEndNumber);

    // Fetch all cheque numbers used from this lot, plus their bounce status
    const usedRes = await pool.request().input("PChequeLotId", sql.Int, lotId)
      .query(`
        SELECT np.PChequeNo, COALESCE(brc.IsBounced, 0) AS IsBounced
        FROM dbo.NewPayment np
        LEFT JOIN dbo.BankReconciliation brc
          ON brc.SourceType = 'PAYMENT' AND brc.SourceID = np.PPaymentID
        WHERE np.PChequeLotId = @PChequeLotId AND np.PChequeNo IS NOT NULL
          AND np.Status NOT IN ('Rejected', 'Deleted')
      `);
    const usedSet    = new Set(usedRes.recordset.map((r) => String(r.PChequeNo)));
    const bouncedSet = new Set(
      usedRes.recordset.filter((r) => r.IsBounced).map((r) => String(r.PChequeNo))
    );

    // A cheque leaf consumed by a Fund Transfer is just as unavailable as
    // one consumed by a Payment — same physical cheque book, same lot.
    const ftUsedRes = await pool.request().input("ChequeLotId", sql.Int, lotId)
      .query(`
        SELECT ChequeNo FROM dbo.FundTransfer
        WHERE ChequeLotId = @ChequeLotId AND ChequeNo IS NOT NULL
          AND Status NOT IN ('Rejected', 'Deleted')
      `);
    ftUsedRes.recordset.forEach((r) => usedSet.add(String(r.ChequeNo)));

    // ...and by a Journal Voucher that records a cheque settlement.
    const jvUsedRes = await pool.request().input("ChequeLotId", sql.Int, lotId)
      .query(`
        SELECT ChequeNo FROM dbo.JournalVoucher
        WHERE ChequeLotId = @ChequeLotId AND ChequeNo IS NOT NULL
          AND Status NOT IN ('Rejected', 'Deleted')
      `);
    jvUsedRes.recordset.forEach((r) => usedSet.add(String(r.ChequeNo)));

    // Same for Loan Sanctions
    const lsUsedRes = await pool.request().input("ChequeLotId", sql.Int, lotId)
      .query(`
        SELECT ChequeNo FROM dbo.LoanSanction
        WHERE ChequeLotId = @ChequeLotId AND ChequeNo IS NOT NULL
          AND Status NOT IN ('Rejected', 'Deleted', 'Closed')
      `);
    lsUsedRes.recordset.forEach((r) => usedSet.add(String(r.ChequeNo)));

    // Cancelled cheques are permanently blocked from reissue even though
    // cancellation detaches the originating payment's PChequeLotId (so they
    // no longer show up in usedSet above) — see chequeCancellation.js.
    const cancelledRes = await pool.request().input("ChequeLotId", sql.Int, lotId)
      .query(`SELECT ChequeNo FROM dbo.CancelledCheque WHERE ChequeLotId = @ChequeLotId`);
    const cancelledSet = new Set(cancelledRes.recordset.map((r) => String(r.ChequeNo)));

    // Build list of all cheque numbers in range
    const cheques = [];
    for (let n = ChequeStartNumber; n <= ChequeEndNumber; n++) {
      const num = String(n);
      cheques.push({
        number: num,
        used: usedSet.has(num),
        bounced: bouncedSet.has(num),
        cancelled: cancelledSet.has(num),
      });
    }

    res.json(cheques);
  } catch (err) {
    console.error("CHEQUE NUMBERS GET ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── POST /deduct-cheque — validate cheque number selection (no longer auto-assigns) ──
// TotalCheques is a COMPUTED column on ChequeMaster — cannot be updated directly.
// Usage is tracked via NewPayment.PChequeNo records instead.
router.post("/deduct-cheque", requirePageRight("new-payment", "edit"), async (req, res) => {
  const { lotId, chequeNo } = req.body;
  if (!lotId) return res.status(400).json({ error: "lotId is required" });
  if (!chequeNo) return res.status(400).json({ error: "chequeNo is required" });

  try {
    const pool = getPool();

    // Verify lot exists and is active
    const lotRes = await pool.request().input("CId", sql.Int, lotId).query(`
      SELECT CId, ChequeStartNumber, ChequeEndNumber
      FROM dbo.ChequeMaster
      WHERE CId = @CId AND Status = 1
    `);

    if (!lotRes.recordset.length) {
      return res
        .status(404)
        .json({ error: "Cheque lot not found or inactive" });
    }

    // Same string-vs-number BIGINT coercion issue as /cheque-numbers/:lotId.
    const lot = {
      ...lotRes.recordset[0],
      ChequeStartNumber: Number(lotRes.recordset[0].ChequeStartNumber),
      ChequeEndNumber: Number(lotRes.recordset[0].ChequeEndNumber),
    };
    const num = parseInt(chequeNo);
    if (num < lot.ChequeStartNumber || num > lot.ChequeEndNumber) {
      return res.status(400).json({ error: "This cheque number isn't in the selected cheque book's range." });
    }

    // Check if already used
    const dupRes = await pool
      .request()
      .input("PChequeLotId", sql.Int, lotId)
      .input("PChequeNo", sql.NVarChar(50), String(chequeNo)).query(`
        SELECT COUNT(*) AS cnt FROM dbo.NewPayment
        WHERE PChequeLotId = @PChequeLotId AND PChequeNo = @PChequeNo
          AND Status NOT IN ('Rejected', 'Deleted')
      `);

    if (dupRes.recordset[0].cnt > 0) {
      return res
        .status(409)
        .json({ error: "Cheque number already used in another payment" });
    }

    // Same leaf, same cheque book — also block if a Fund Transfer already
    // claimed this number from this lot.
    const ftDupRes = await pool
      .request()
      .input("ChequeLotId", sql.Int, lotId)
      .input("ChequeNo", sql.NVarChar(50), String(chequeNo)).query(`
        SELECT COUNT(*) AS cnt FROM dbo.FundTransfer
        WHERE ChequeLotId = @ChequeLotId AND ChequeNo = @ChequeNo
          AND Status NOT IN ('Rejected', 'Deleted')
      `);
    if (ftDupRes.recordset[0].cnt > 0) {
      return res
        .status(409)
        .json({ error: "Cheque number already used in a Fund Transfer" });
    }

    // ...and if a Journal Voucher claimed it.
    const jvDupRes = await pool
      .request()
      .input("ChequeLotId", sql.Int, lotId)
      .input("ChequeNo", sql.NVarChar(50), String(chequeNo)).query(`
        SELECT COUNT(*) AS cnt FROM dbo.JournalVoucher
        WHERE ChequeLotId = @ChequeLotId AND ChequeNo = @ChequeNo
          AND Status NOT IN ('Rejected', 'Deleted')
      `);
    if (jvDupRes.recordset[0].cnt > 0) {
      return res
        .status(409)
        .json({ error: "Cheque number already used in a Journal Voucher" });
    }

    // Also block if a Loan Sanction claimed this number from this lot.
    const lsDupRes = await pool
      .request()
      .input("ChequeLotId", sql.Int, lotId)
      .input("ChequeNo", sql.NVarChar(50), String(chequeNo)).query(`
        SELECT COUNT(*) AS cnt FROM dbo.LoanSanction
        WHERE ChequeLotId = @ChequeLotId AND ChequeNo = @ChequeNo
          AND Status NOT IN ('Rejected', 'Deleted')
      `);
    if (lsDupRes.recordset[0].cnt > 0) {
      return res
        .status(409)
        .json({ error: "Cheque number already used in a Loan Sanction" });
    }

    // Cancelled cheques are permanently blocked — cancellation detaches
    // PChequeLotId from the payment row, so the check above alone wouldn't
    // catch a previously-cancelled number being picked again.
    const cancelledDupRes = await pool
      .request()
      .input("ChequeLotId", sql.Int, lotId)
      .input("ChequeNo", sql.NVarChar(50), String(chequeNo))
      .query(`SELECT COUNT(*) AS cnt FROM dbo.CancelledCheque WHERE ChequeLotId = @ChequeLotId AND ChequeNo = @ChequeNo`);
    if (cancelledDupRes.recordset[0].cnt > 0) {
      return res
        .status(409)
        .json({ error: "This cheque number has been cancelled and cannot be reissued." });
    }

    // Count remaining available cheques (exclude Rejected/Deleted), across
    // both Payment and Fund Transfer usage of this same lot.
    const usedRes = await pool.request().input("PChequeLotId", sql.Int, lotId)
      .query(`
      SELECT
        (SELECT COUNT(*) FROM dbo.NewPayment
          WHERE PChequeLotId = @PChequeLotId AND PChequeNo IS NOT NULL
            AND Status NOT IN ('Rejected', 'Deleted')) +
        (SELECT COUNT(*) FROM dbo.FundTransfer
          WHERE ChequeLotId = @PChequeLotId AND ChequeNo IS NOT NULL
            AND Status NOT IN ('Rejected', 'Deleted')) +
        (SELECT COUNT(*) FROM dbo.LoanSanction
          WHERE ChequeLotId = @PChequeLotId AND ChequeNo IS NOT NULL
            AND Status NOT IN ('Rejected', 'Deleted')) +
        (SELECT COUNT(*) FROM dbo.JournalVoucher
          WHERE ChequeLotId = @PChequeLotId AND ChequeNo IS NOT NULL
            AND Status NOT IN ('Rejected', 'Deleted')) AS usedCount
    `);
    const totalCheques = lot.ChequeEndNumber - lot.ChequeStartNumber + 1;
    const usedCount = usedRes.recordset[0].usedCount;
    const remainingCheques = totalCheques - usedCount - 1; // -1 for this one being taken

    res.json({
      nextChequeNumber: String(chequeNo),
      remainingCheques: Math.max(0, remainingCheques),
    });
  } catch (err) {
    console.error("DEDUCT CHEQUE ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── POST — Create payment ─────────────────────────────────────────────────────
router.post("/", requirePageRight("new-payment", "create"), validateBody(paymentBodySchema), async (req, res) => {
  if (!(await assertPaymentProjectAllowed(req, res, req.body))) return;
  let {
    PPaymentName,
    PRemarks,
    PMode,
    PAmount,
    PDocType,
    PDate,
    PBankID,
    PBankName,
    PProject,
    PCompany,
    PExpenseRef,
    parentDocNo,
    rootExBDocNo,
    // Cheque
    PChequeNo,
    PChequeLotId,
    PChequeLotNumber,
    PChequeDate,
    PChequeAccountNumber,
    PChequeIfsc,
    PIsPostDated,
    // Digital
    PNeftNumber,
    PUpiTransactionId,
    PRtgsReference,
    PImpsReference,
    PCardReference,
    PCardId,
    // Re-issue: links this payment back to a bounced predecessor
    ReplacesPaymentId,
    // Optional bounce charge added on top of the original amount
    BounceCharge,
    // Contract Master (Migration 176) — see services/contractLedger.js
    ContractId,
    // Party ID (AccountHeadMaster LHeadId) for direct-invoice payments.
    // Migration 180 adds PPartyId column; resolvePartyFromRef reads it as fallback.
    partyId,
    // Journal Voucher credit line this payment settles (migration 417) —
    // set alongside partyId (the JV line's own LHeadId) when the payment
    // is made from the Payment page's "Journal Vouchers" tab.
    JVLineId,
    // "Keep the balance on his on account" checkbox — see migration 188.
    oaSkipAutoApply,
    // Direct Expense Payment (migration 303) — pay one or more Expense
    // Heads straight from the bank, with no linked invoice/contract/party.
    // See services/expenseHeadAllocation.js.
    EExpenseHeadAllocations,
    // "Merge invoices into one payment" (migration 501) — pays off several
    // Approved ExpenseBooking invoices at once. When set, this REPLACES
    // PExpenseRef/PCompany/PProject/partyId/PAmount below with values
    // resolved (and validated) from the invoices themselves — never
    // trusting whatever the client happened to send for those fields.
    ExpenseBookingIds,
  } = req.body;

  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;

    const pool = getPool();

    let mergedLinks = null;
    if (Array.isArray(ExpenseBookingIds) && ExpenseBookingIds.length > 0) {
      try {
        const resolved = await resolveMergedInvoices(pool, sql, ExpenseBookingIds);
        mergedLinks = resolved.links;
        PCompany = String(resolved.companyId);
        PProject = String(resolved.projectRaw ?? "");
        partyId = resolved.supplierId;
        PAmount = resolved.totalAmount;
        PExpenseRef = null;
      } catch (err) {
        return res.status(err.status || 400).json({ error: err.message });
      }
    }

    try {
      // The form sends the company's and project's names; the ledger posting and the reports read ids.
      ({ PCompany, PProject } = await normalizePaymentDimensions(pool, { PCompany, PProject }));
      await assertProjectVisibleToCompany(pool, PProject, PCompany);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }

    const expenseHeadAllocations = normalizeAllocations(EExpenseHeadAllocations);
    if (expenseHeadAllocations.length > 0) {
      const allocSum = sumAllocations(expenseHeadAllocations);
      const target = Math.round((Number(PAmount) || 0) * 100) / 100;
      if (Math.abs(allocSum - target) > 0.5) {
        return res.status(400).json({
          error: `Expense Head amounts (₹${allocSum.toFixed(2)}) must add up to the payment amount (₹${target.toFixed(2)}).`,
        });
      }
    }


    // Enforce: a payment can only be made against an Approved Expense Booking.
    // Skipped for Contract-linked payments — the frontend's Contract picker
    // (Payment.tsx's handleContractSelect) reuses this same PExpenseRef field
    // to hold the Contract's own DocNo (purely so existing "is a source
    // linked?" UI gating keeps working), not a real ExpenseBooking reference,
    // so looking it up against dbo.ExpenseBooking would always 404.
    if (PExpenseRef && !ContractId) {
      const isEmiRef = /-EMI-\d+$/.test(PExpenseRef);
      let ebCheck;
      if (isEmiRef) {
        // EMI installment ref — look up parent expense booking via EmiInstallments
        ebCheck = await pool
          .request()
          .input("RefNumber", sql.NVarChar(200), PExpenseRef)
          .query(`SELECT eb.EStatus FROM dbo.EmiInstallments ei
                  JOIN dbo.ExpenseBooking eb ON eb.Eid = ei.ExpenseBookingId
                  WHERE ei.RefNumber = @RefNumber`);
      } else {
        ebCheck = await pool
          .request()
          .input("EDocNo", sql.NVarChar(100), PExpenseRef)
          .query("SELECT EStatus FROM dbo.ExpenseBooking WHERE EDocNo = @EDocNo");
      }

      if (!ebCheck.recordset.length) {
        return res
          .status(404)
          .json({ error: "Referenced Expense Booking not found." });
      }

      const ebStatus = ebCheck.recordset[0].EStatus;
      if (ebStatus !== "Approved") {
        return res.status(400).json({
          error: `Cannot make payment: Expense Booking is "${ebStatus}". Only Approved Expense Bookings can be paid.`,
        });
      }
    }

    // TDS (migration 304) — Section 8/14/17 of the spec: an invoice-linked
    // payment (PExpenseRef set, not a Contract advance) READS the invoice's
    // own TDS snapshot rather than letting the payment pick its own; a
    // direct payment resolves TDS fresh against the client's chosen TDSId.
    // resolveInvoiceLinkedTds/resolveTds both throw a 400 (via .status) when
    // TDS is due but nothing was selected — caught below like every other
    // validation error in this handler.
    //
    // A payment settling a Journal Voucher's credit line (JVLineId) is a
    // third case, same as invoice-linked: TDS (if any) was already withheld
    // as its own liability leg when the JV itself was posted — the party's
    // JV credit line is already net of TDS. Re-running the fresh-TDS
    // threshold check here resolved to the same party head and demanded a
    // TDS be selected all over again, which would then double-deduct TDS in
    // this payment's own GL split on top of what the JV already withheld.
    const isInvoiceLinkedForTds = !!PExpenseRef && !ContractId;
    const isJvLinkedForTds = !!JVLineId;
    // A merged payment (migration 501) is the same case as invoice-linked —
    // every one of its invoices already had its own TDS withheld as its own
    // liability leg when THAT invoice was posted, individually. Re-running
    // fresh-TDS resolution against the shared supplier here would demand a
    // TDS be selected all over again and then double-deduct it.
    const isMergedForTds = !!mergedLinks;
    const companyIdForTds = await resolvePaymentCompanyId(pool, PCompany);
    const finYearIdForTds = await resolveFinYearId(pool, PDate);
    let tdsSnapshot;
    try {
      const { resolveInvoiceLinkedTds, resolveTds } = require("../services/tds");
      if (isJvLinkedForTds || isMergedForTds) {
        tdsSnapshot = { eligible: false, thresholdMet: false, tdsId: null, tdsAmount: 0, tdsNature: null, tdsName: null, tdsPercentage: null };
      } else if (isInvoiceLinkedForTds) {
        tdsSnapshot = await resolveInvoiceLinkedTds(pool, sql, {
          expenseRef: PExpenseRef,
          companyId: companyIdForTds,
          finYearId: finYearIdForTds,
        });
      } else {
        const { resolvePaymentSupplierHeadId } = require("../services/generalLedger");
        const directPartyId = await resolvePaymentSupplierHeadId(pool, { ContractId, PExpenseRef: null, PPartyId: partyId });
        const tdsFlagRes = directPartyId
          ? await pool.request().input("Id", sql.Int, directPartyId).query("SELECT IsTdsApplicable, ISNULL(TdsLimitApplicable, 1) AS TdsLimitApplicable FROM dbo.AccountHeadMaster WHERE LHeadId = @Id")
          : null;
        tdsSnapshot = await resolveTds(pool, sql, {
          partyHeadId: directPartyId,
          tdsApplicableFlag: !!tdsFlagRes?.recordset[0]?.IsTdsApplicable,
          tdsLimitApplicable: !!tdsFlagRes?.recordset[0]?.TdsLimitApplicable,
          billAmount: PAmount,
          companyId: companyIdForTds,
          finYearId: finYearIdForTds,
          selectedTdsId: req.body.TDSId,
        });
      }
    } catch (tdsErr) {
      return res.status(tdsErr.status || 400).json({ error: tdsErr.message });
    }

    // Always use 'PAY' prefix — TypeOfDoc only has a 'PAY' row.
    // rootExBDocNo is stored on the record for traceability only.
    const prefix = "PAY";
    const docTypeId = await resolveDocTypeId(pool, sql, prefix);
    const finalDocNo = await lockNextDocNumber(pool, sql, {
      docTypeId,
      tableName: "NewPayment",
      docNoColumn: "DocNo",
      issuedBy: userEmail,
      parentDocNo,
      rootExBDocNo,
    });
    const parts = finalDocNo.split("-");
    const docYear = parseInt(parts[parts.length - 2], 10) || null;
    const docSerial = parseInt(parts[parts.length - 1], 10) || null;

    // The financial year a payment belongs to is the one its own PDate falls
    // into — not DocYear (the calendar year the doc number happened to be
    // locked in, always "today"). Resolved once here so it's filterable and
    // displayable via Reports even for direct/manual payments with no
    // linked ExpenseBooking to inherit a fin year from.
    const pFinYearId = await resolveFinYearId(pool, PDate);

    // All new payments auto-submit to Pending for approval — no manual submit step.
    const initialStatus = "Pending";

    // Cash-mode payments never carry a PBankID (Payment.tsx disables the
    // Bank field for Cash — "Not applicable for cash payments") but
    // PBankName is a NOT NULL column, so an unset value fails the insert.
    // Stamp it with the same "Cash-in-Hand A/c" label GL posting already
    // resolves to for cash payments (see postPaymentApproval, line ~2212)
    // — PBankID itself stays null, matching that code's documented
    // assumption that cash payments never carry one.
    let resolvedPBankName = req.body.PBankName || PBankName || null;
    if (PMode === "Cash" && !resolvedPBankName) {
      resolvedPBankName = "Cash-in-Hand A/c";
    }

    const insertResult = await pool
      .request()
      .input("PPaymentName", sql.VarChar, PPaymentName || "")
      .input("PRemarks", sql.NVarChar(1000), PRemarks || null)
      .input("PMode", sql.VarChar, PMode || "")
      .input("PAmount", sql.Decimal(18, 2), PAmount != null ? Number(PAmount) : null)
      .input("PDocType", sql.VarChar, PDocType || "N/A")
      .input("PDate", sql.Date, PDate || null)
      .input("PBankID", sql.Int, normalizeBankId(req.body.PBankID ?? PBankID))
      .input("PBankName", sql.VarChar, resolvedPBankName)
      .input("PProject", sql.VarChar, PProject || "")
      .input("PCompany", sql.VarChar, PCompany || "")
      .input("PExpenseRef", sql.NVarChar(100), PExpenseRef || null)
      // Cheque fields
      .input("PChequeNo", sql.NVarChar(50), PChequeNo || null)
      .input("PChequeLotId", sql.Int, PChequeLotId || null)
      .input("PChequeLotNumber", sql.NVarChar(100), PChequeLotNumber || null)
      .input("PChequeDate", sql.Date, PChequeDate || null)
      .input(
        "PChequeAccountNumber",
        sql.NVarChar(50),
        PChequeAccountNumber || null,
      )
      .input("PChequeIfsc", sql.NVarChar(20), PChequeIfsc || null)
      .input("PIsPostDated", sql.Bit, PIsPostDated ? 1 : 0)
      // Digital reference fields
      .input("PNeftNumber", sql.NVarChar(50), PNeftNumber || null)
      .input("PUpiTransactionId", sql.NVarChar(100), PUpiTransactionId || null)
      .input("PRtgsReference", sql.NVarChar(100), PRtgsReference || null)
      .input("PImpsReference", sql.NVarChar(100), PImpsReference || null)
      .input("PCardReference", sql.NVarChar(100), PCardReference || null)
      .input("PCardId", sql.Int, PCardId || null)
      // Document numbering
      .input("DocNo", sql.NVarChar(100), finalDocNo)
      .input("DocTypeId", sql.Int, docTypeId)
      .input("DocYear", sql.SmallInt, docYear)
      .input("DocSerial", sql.Int, docSerial)
      .input("PFinYearId", sql.Int, pFinYearId)
      .input("ParentDocNo", sql.NVarChar(100), parentDocNo || null)
      .input("RootExBDocNo", sql.NVarChar(100), rootExBDocNo || null)
      // Audit
      .input("ReplacesPaymentId", sql.Int, ReplacesPaymentId ? parseInt(ReplacesPaymentId) : null)
      .input("BounceCharge", sql.Decimal(18, 2), BounceCharge ? parseFloat(BounceCharge) : null)
      .input("ContractId", sql.Int, ContractId ? parseInt(ContractId, 10) : null)
      .input("PPartyId", sql.Int, partyId ? parseInt(partyId, 10) : null)
      .input("JVLineId", sql.Int, JVLineId ? parseInt(JVLineId, 10) : null)
      .input("OASkipAutoApply", sql.Bit, oaSkipAutoApply ? 1 : 0)
      .input("PCreatedAt", sql.DateTime, new Date())
      .input("PCreatedBy", sql.NVarChar(100), userEmail)
      .input("PApprovedBy", sql.NVarChar(100), null)
      .input("Status", sql.NVarChar(20), initialStatus)
      .input("TDSId", sql.Int, tdsSnapshot.tdsId)
      .input("TDSNature", sql.NVarChar(200), tdsSnapshot.tdsNature)
      .input("TDSName", sql.NVarChar(200), tdsSnapshot.tdsName)
      .input("TDSPercentage", sql.Decimal(5, 2), tdsSnapshot.tdsPercentage)
      .input("TDSAmount", sql.Decimal(18, 2), tdsSnapshot.tdsAmount).query(`
        INSERT INTO dbo.NewPayment (
          PPaymentName, PRemarks, PMode, PAmount, PDocType, PDate,
          PBankID, PBankName, PProject, PCompany, PExpenseRef,
          PChequeNo, PChequeLotId, PChequeLotNumber, PChequeDate,
          PChequeAccountNumber, PChequeIfsc, PIsPostDated,
          PNeftNumber, PUpiTransactionId, PRtgsReference, PImpsReference, PCardReference, PCardId,
          DocNo, DocTypeId, DocYear, DocSerial, PFinYearId, ParentDocNo, RootExBDocNo,
          ReplacesPaymentId, BounceCharge, ContractId, PPartyId, JVLineId, OASkipAutoApply,
          PCreatedAt, PCreatedBy, PApprovedBy, Status,
          TDSId, TDSNature, TDSName, TDSPercentage, TDSAmount
        )
        OUTPUT INSERTED.PPaymentID
        VALUES (
          @PPaymentName, @PRemarks, @PMode, @PAmount, @PDocType, @PDate,
          @PBankID, @PBankName, @PProject, @PCompany, @PExpenseRef,
          @PChequeNo, @PChequeLotId, @PChequeLotNumber, @PChequeDate,
          @PChequeAccountNumber, @PChequeIfsc, @PIsPostDated,
          @PNeftNumber, @PUpiTransactionId, @PRtgsReference, @PImpsReference, @PCardReference, @PCardId,
          @DocNo, @DocTypeId, @DocYear, @DocSerial, @PFinYearId, @ParentDocNo, @RootExBDocNo,
          @ReplacesPaymentId, @BounceCharge, @ContractId, @PPartyId, @JVLineId, @OASkipAutoApply,
          @PCreatedAt, @PCreatedBy, @PApprovedBy, @Status,
          @TDSId, @TDSNature, @TDSName, @TDSPercentage, @TDSAmount
        )
      `);

    const newId = insertResult.recordset[0]?.PPaymentID;
    await backPatchRecordId(pool, sql, finalDocNo, "NewPayment", newId);

    if (expenseHeadAllocations.length > 0 && newId) {
      await replaceAllocations(() => pool.request(), sql, "NewPayment", newId, expenseHeadAllocations);
    }

    if (mergedLinks && newId) {
      await replaceLinks(() => pool.request(), sql, newId, mergedLinks);
    }

    // Sync bill status on the referenced expense booking(s) — a merged
    // payment has no single PExpenseRef, so every one of its invoices
    // needs its own sync instead of just one.
    if (mergedLinks) {
      for (const l of mergedLinks) await _syncBillStatus(pool, l.eDocNo);
    } else if (PExpenseRef) {
      await _syncBillStatus(pool, PExpenseRef);
    }

    // NOTE: On Account hooks (excess credit / OA debit) fire on APPROVE, not here.
    // A Pending payment has not moved funds yet, so recording OA at creation would
    // create balances that may never materialise (if the payment is rejected).

    // Contract Master: any payment tagged with a ContractId records an
    // advance against that contract. PExpenseRef isn't a useful signal to
    // gate on here — the frontend's Contract picker sets it to the
    // Contract's own DocNo (see the validation skip above), so it's always
    // truthy whenever ContractId is; ContractId alone is what actually
    // means "this payment is against a contract, not a real invoice".
    if (ContractId) {
      const { recordAdvance } = require("../services/contractLedger");
      await recordAdvance(pool, {
        contractId: parseInt(ContractId, 10),
        sourceType: "NewPayment",
        sourceId: newId,
        sourceDocNo: finalDocNo,
        amount: PAmount != null ? Number(PAmount) : 0,
        createdBy: userEmail,
      });
    }

    await bumpCacheVersion("new-payment");
    // Cheque-mode payments (Post-Dated Cheque especially) feed the PDC
    // report/reminder bell — without this a freshly-created PDC wouldn't
    // show there for up to the report's own 60s cache TTL.
    if (PMode === "Cheque" || PMode === "Post-Dated Cheque") {
      await bumpCacheVersion("pdc-report");
      await bumpCacheVersion("pdc-due-count");
    }
    res.status(201).json({
      message: "Payment added successfully",
      PPaymentID: newId,
      docNo: finalDocNo,
    });
  } catch (err) {
    // Unique index UX_NewPayment_ChequeLot_ChequeNo — the same cheque number
    // was assigned to another payment (race between two concurrent creates).
    if (
      (err.number === 2601 || err.number === 2627) &&
      String(err.message).includes("UX_NewPayment_ChequeLot_ChequeNo")
    ) {
      return res.status(409).json({
        error: "Cheque number already used in another payment. Pick a different cheque.",
      });
    }
    console.error("PAYMENT INSERT ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /:id — Update payment ─────────────────────────────────────────────────
router.put("/:id", requirePageRight("new-payment", "edit"), validateBody(paymentBodySchema), async (req, res) => {
  if (!(await assertPaymentProjectAllowed(req, res, req.body))) return;
  const { id } = req.params;
  let { PAmount, PProject, PCompany, PExpenseRef } = req.body;
  const {
    PPaymentName,
    PRemarks,
    PMode,
    PDocType,
    PDate,
    PBankID,
    PBankName,
    parentDocNo,
    rootExBDocNo,
    // Cheque
    PChequeNo,
    PChequeLotId,
    PChequeLotNumber,
    PChequeDate,
    PChequeAccountNumber,
    PChequeIfsc,
    PIsPostDated,
    // Digital
    PNeftNumber,
    PUpiTransactionId,
    PRtgsReference,
    PImpsReference,
    PCardReference,
    PCardId,
    // "Keep the balance on his on account" checkbox — see migration 188.
    oaSkipAutoApply,
    // Direct Expense Payment (migration 303) — see matching comment on POST /.
    EExpenseHeadAllocations,
  } = req.body;

  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;

    const pool = getPool();
    const beforeSnapshot = await snapshotRow(pool, "dbo.NewPayment", "PPaymentID", id);
    const wasApproved = beforeSnapshot?.Status === "Approved";
    const wasRejected = beforeSnapshot?.Status === "Rejected";

    // What this payment settles. Left alone unless the form says it was changed (tagChange). Checked here, before an approved
    // payment's ledger entries are reversed below, so a refused change leaves everything as it was.
    const paymentId = parseInt(id, 10);
    const tagChange = req.body.tagChange === true;
    const oldInvoiceLinks = await getLinks(pool, sql, paymentId);
    const oldJvLinks = (await pool.request().input("id", sql.Int, paymentId)
      .query("SELECT COUNT(*) AS n FROM dbo.PaymentJvLineLink WHERE PPaymentID = @id")).recordset[0].n;
    let nextJvLineId = beforeSnapshot?.JVLineId ?? null;
    let nextPartyId = beforeSnapshot?.PPartyId ?? null;
    let nextInvoiceLinks = oldInvoiceLinks;
    const amountChanged = Math.abs((Number(PAmount) || 0) - (Number(beforeSnapshot?.PAmount) || 0)) > 0.005;

    if (tagChange) {
      if (req.body.ContractId || beforeSnapshot?.ContractId) {
        return res.status(400).json({ error: "A contract can't be added or changed on a saved payment. Delete the payment and create it again." });
      }
      nextJvLineId = req.body.JVLineId ? parseInt(req.body.JVLineId, 10) : null;
      nextPartyId = req.body.partyId ? parseInt(req.body.partyId, 10) : nextPartyId;
      nextInvoiceLinks = [];
      if (Array.isArray(req.body.ExpenseBookingIds) && req.body.ExpenseBookingIds.length > 0) {
        const resolved = await resolveMergedInvoices(pool, sql, req.body.ExpenseBookingIds);
        nextInvoiceLinks = resolved.links;
        PCompany = String(resolved.companyId);
        PProject = String(resolved.projectRaw ?? "");
        PAmount = resolved.totalAmount;
        PExpenseRef = null;
        nextPartyId = resolved.supplierId;
        nextJvLineId = null;
      }
      if (nextJvLineId) PExpenseRef = null;
    } else if (amountChanged && (oldJvLinks > 0 || oldInvoiceLinks.length > 0)) {
      return res.status(400).json({ error: "This payment settles several invoices or JVs, each with its own share. Pick what it settles again to change the amount." });
    }

    if (nextJvLineId && (tagChange || amountChanged)) {
      const line = (await pool.request().input("line", sql.Int, nextJvLineId).input("id", sql.Int, paymentId).query(`
        SELECT jv.JVNo, jv.Status, jvl.LHeadId, jvl.CreditAmount,
          ISNULL((SELECT SUM(np.PAmount) FROM dbo.NewPayment np
                  WHERE np.JVLineId = jvl.LineID AND np.PPaymentID <> @id AND ISNULL(np.Status, N'') NOT IN (N'Rejected', N'Cancelled', N'Deleted')), 0)
          + ISNULL((SELECT SUM(k.Amount) FROM dbo.PaymentJvLineLink k JOIN dbo.NewPayment np ON np.PPaymentID = k.PPaymentID
                  WHERE k.JVLineId = jvl.LineID AND np.PPaymentID <> @id AND ISNULL(np.Status, N'') NOT IN (N'Rejected', N'Cancelled', N'Deleted')), 0) AS OtherPayments
        FROM dbo.JournalVoucherLines jvl JOIN dbo.JournalVoucher jv ON jv.JVID = jvl.JVID
        WHERE jvl.LineID = @line AND jvl.CreditAmount > 0`)).recordset[0];
      if (!line) return res.status(404).json({ error: "That JV line was not found." });
      if (tagChange && line.Status !== "Approved") {
        return res.status(400).json({ error: `${line.JVNo} is ${line.Status}. Only an Approved JV can be paid.` });
      }
      const room = Math.round((Number(line.CreditAmount) - Number(line.OtherPayments)) * 100) / 100;
      if ((Number(PAmount) || 0) > room + 0.005) {
        return res.status(400).json({ error: `${line.JVNo} has only ₹${room.toFixed(2)} left to pay, after its other payments.` });
      }
      nextPartyId = line.LHeadId;
    }

    // A CRM refund payout may already have been paid and settled in CRM.
    // Editing it could change the voucher while leaving that settlement in
    // place, so corrections must use the authorized reversal workflow.
    if (wasApproved && beforeSnapshot?.SourceCrmRefundId) {
      return res.status(409).json({
        error: "An approved CRM refund payout cannot be edited because its cash may already have moved and its refund may already be settled. Use the authorized reversal and reconciliation workflow.",
      });
    }

    // Editing an already-Approved payment must go back through approval —
    // this UPDATE never touched Status before, so an edited-Approved
    // payment silently stayed Approved with no re-approval and no GL
    // reversal. Mirrors journalVoucher.js's wasApproved handling. Two
    // possible SourceTypes ("NewPayment" auto-post, "PaymentPosting"
    // manual) — reverse both, only one will ever actually have rows.
    if (wasApproved) {
      const { reversePostingBySource } = require("../services/generalLedger");
      await reversePostingBySource(pool, "NewPayment", id);
      await reversePostingBySource(pool, "PaymentPosting", id);
    }

    // A cancelled payment's GL posting was already reversed and the invoice
    // recomputed on that assumption (see routes/chequeCancellation.js) —
    // editing it back to life (e.g. changing PAmount) would silently
    // desync both without redoing either, so it's a hard stop, not just a
    // hidden Edit button on the frontend.
    if (beforeSnapshot?.Status === "Cancelled") {
      return res.status(400).json({ error: "This payment's cheque was cancelled and cannot be edited." });
    }

    // Names from the form become enterprise ids, as on create (the ledger posting and the reports read ids).
    const dims = await normalizePaymentDimensions(pool, { PCompany, PProject });
    await assertProjectVisibleToCompany(pool, dims.PProject, dims.PCompany);

    const expenseHeadAllocationsPut = normalizeAllocations(EExpenseHeadAllocations);
    if (expenseHeadAllocationsPut.length > 0) {
      const allocSum = sumAllocations(expenseHeadAllocationsPut);
      const target = Math.round((Number(PAmount) || 0) * 100) / 100;
      if (Math.abs(allocSum - target) > 0.5) {
        return res.status(400).json({
          error: `Expense Head amounts (₹${allocSum.toFixed(2)}) must add up to the payment amount (₹${target.toFixed(2)}).`,
        });
      }
    }

    // Enforce: a payment can only be linked to an Approved Expense Booking.
    if (PExpenseRef) {
      const isEmiRef = /-EMI-\d+$/.test(PExpenseRef);
      let ebCheck;
      if (isEmiRef) {
        ebCheck = await pool
          .request()
          .input("RefNumber", sql.NVarChar(200), PExpenseRef)
          .query(`SELECT eb.EStatus FROM dbo.EmiInstallments ei
                  JOIN dbo.ExpenseBooking eb ON eb.Eid = ei.ExpenseBookingId
                  WHERE ei.RefNumber = @RefNumber`);
      } else {
        ebCheck = await pool
          .request()
          .input("EDocNo", sql.NVarChar(100), PExpenseRef)
          .query("SELECT EStatus FROM dbo.ExpenseBooking WHERE EDocNo = @EDocNo");
      }

      if (!ebCheck.recordset.length) {
        return res
          .status(404)
          .json({ error: "Referenced Expense Booking not found." });
      }

      const ebStatus = ebCheck.recordset[0].EStatus;
      if (ebStatus !== "Approved") {
        return res.status(400).json({
          error: `Cannot update payment: Expense Booking is "${ebStatus}". Only Approved Expense Bookings can be paid.`,
        });
      }
    }

    // TDS (migration 304) — see matching comment on POST /. Resolved and
    // validated once, at creation time, then preserved as-is on every
    // subsequent edit — it used to be re-derived
    // from the linked invoice's *current* state on every PUT, which meant an
    // edit as small as adding a NEFT UTR reference would hard-fail if the
    // invoice's own TDS selection had since been cleared, blocking routine
    // post-transaction edits on an already-approved payment for a reason
    // that has nothing to do with the fields actually being changed.
    const existingLinkRes = await pool.request().input("id", sql.Int, id)
      .query("SELECT TDSId, TDSNature, TDSName, TDSPercentage, TDSAmount FROM dbo.NewPayment WHERE PPaymentID = @id");
    const existingLink = existingLinkRes.recordset[0] || {};
    let tdsSnapshotPut = {
      tdsId: existingLink.TDSId ?? null,
      tdsNature: existingLink.TDSNature ?? null,
      tdsName: existingLink.TDSName ?? null,
      tdsPercentage: existingLink.TDSPercentage ?? null,
      tdsAmount: existingLink.TDSAmount ?? null,
    };
    // A direct payment (no invoice, JV line or merged invoices behind it — a party / Expense Head / contract payment)
    // takes its TDS from the form, the same as on create, whenever the TDS picked, the amount or the party changed.
    // Kept as it was otherwise, so a small edit (a UTR, a remark) never re-runs the TDS check. Without this, a TDS
    // picked while editing was silently dropped and the payment posted its whole amount to the bank.
    const contractIdPut = beforeSnapshot?.ContractId ?? null;
    const isDirectForTds = !(PExpenseRef && !contractIdPut) && !nextJvLineId && nextInvoiceLinks.length === 0 && !oldJvLinks;
    const pickedTdsId = req.body.TDSId ? parseInt(req.body.TDSId, 10) : null;
    const tdsChanged = (pickedTdsId ?? null) !== (existingLink.TDSId ?? null)
      || amountChanged
      || (nextPartyId ?? null) !== (beforeSnapshot?.PPartyId ?? null);
    if (isDirectForTds && "TDSId" in req.body && tdsChanged) {
      try {
        const { resolveTds } = require("../services/tds");
        const { resolvePaymentSupplierHeadId } = require("../services/generalLedger");
        const directPartyId = await resolvePaymentSupplierHeadId(pool, { ContractId: contractIdPut, PExpenseRef: null, PPartyId: nextPartyId });
        const flags = directPartyId
          ? (await pool.request().input("Id", sql.Int, directPartyId).query(
              "SELECT IsTdsApplicable, ISNULL(TdsLimitApplicable, 1) AS TdsLimitApplicable FROM dbo.AccountHeadMaster WHERE LHeadId = @Id")).recordset[0]
          : null;
        tdsSnapshotPut = await resolveTds(pool, sql, {
          partyHeadId: directPartyId,
          tdsApplicableFlag: !!flags?.IsTdsApplicable,
          tdsLimitApplicable: !!flags?.TdsLimitApplicable,
          billAmount: PAmount,
          companyId: await resolvePaymentCompanyId(pool, PCompany),
          finYearId: await resolveFinYearId(pool, PDate),
          selectedTdsId: pickedTdsId,
        });
      } catch (tdsErr) {
        return res.status(tdsErr.status || 400).json({ error: tdsErr.message });
      }
    }

    // Re-resolve the Financial Year whenever the payment date is edited — it
    // always tracks the payment's own PDate, same as on create.
    const pFinYearIdUpdate = await resolveFinYearId(pool, PDate);

    const paymentUpdate = await pool
      .request()
      .input("PPaymentID", sql.Int, id)
      .input("PPaymentName", sql.VarChar, PPaymentName || "")
      .input("PRemarks", sql.NVarChar(1000), PRemarks || null)
      .input("PMode", sql.VarChar, PMode || "")
      .input("PAmount", sql.Decimal(18, 2), PAmount != null ? Number(PAmount) : null)
      .input("PDocType", sql.VarChar, PDocType || "N/A")
      .input("PDate", sql.Date, PDate || null)
      .input("PFinYearId", sql.Int, pFinYearIdUpdate)
      .input("PBankID", sql.Int, normalizeBankId(PBankID))
      .input("PBankName", sql.VarChar, PBankName || (PMode === "Cash" ? "Cash-in-Hand A/c" : null))
      .input("PProject", sql.VarChar, dims.PProject || "")
      .input("PCompany", sql.VarChar, dims.PCompany || "")
      .input("PExpenseRef", sql.NVarChar(100), PExpenseRef || null)
      .input("ParentDocNo", sql.NVarChar(100), parentDocNo || null)
      .input("RootExBDocNo", sql.NVarChar(100), rootExBDocNo || null)
      // Cheque
      .input("PChequeNo", sql.NVarChar(50), PChequeNo || null)
      .input("PChequeLotId", sql.Int, PChequeLotId || null)
      .input("PChequeLotNumber", sql.NVarChar(100), PChequeLotNumber || null)
      .input("PChequeDate", sql.Date, PChequeDate || null)
      .input(
        "PChequeAccountNumber",
        sql.NVarChar(50),
        PChequeAccountNumber || null,
      )
      .input("PChequeIfsc", sql.NVarChar(20), PChequeIfsc || null)
      .input("PIsPostDated", sql.Bit, PIsPostDated ? 1 : 0)
      // Digital
      .input("PNeftNumber", sql.NVarChar(50), PNeftNumber || null)
      .input("PUpiTransactionId", sql.NVarChar(100), PUpiTransactionId || null)
      .input("PRtgsReference", sql.NVarChar(100), PRtgsReference || null)
      .input("PImpsReference", sql.NVarChar(100), PImpsReference || null)
      .input("PCardReference", sql.NVarChar(100), PCardReference || null)
      .input("PCardId", sql.Int, PCardId || null)
      .input("OASkipAutoApply", sql.Bit, oaSkipAutoApply === undefined ? null : (oaSkipAutoApply ? 1 : 0))
      .input("PUpdatedBy", sql.NVarChar(100), userEmail)
      .input("JVLineId", sql.Int, nextJvLineId)
      .input("PPartyId", sql.Int, nextPartyId)
      .input("ExpectedStatus", sql.NVarChar(20), beforeSnapshot?.Status || null)
      .input("TDSId", sql.Int, tdsSnapshotPut.tdsId)
      .input("TDSNature", sql.NVarChar(200), tdsSnapshotPut.tdsNature)
      .input("TDSName", sql.NVarChar(200), tdsSnapshotPut.tdsName)
      .input("TDSPercentage", sql.Decimal(5, 2), tdsSnapshotPut.tdsPercentage)
      .input("TDSAmount", sql.Decimal(18, 2), tdsSnapshotPut.tdsAmount).query(`
        UPDATE dbo.NewPayment SET
          ${wasApproved ? "Status               = 'Pending'," : ""}
          PPaymentName         = @PPaymentName,
          PRemarks             = @PRemarks,
          PMode                = @PMode,
          PAmount              = @PAmount,
          PDocType             = @PDocType,
          PDate                = @PDate,
          PBankID              = @PBankID,
          PBankName            = @PBankName,
          PProject             = @PProject,
          PCompany             = @PCompany,
          PExpenseRef          = @PExpenseRef,
          ${tagChange || amountChanged ? "JVLineId = @JVLineId, PPartyId = @PPartyId," : ""}
          ParentDocNo          = @ParentDocNo,
          RootExBDocNo         = @RootExBDocNo,
          PChequeNo            = @PChequeNo,
          PChequeLotId         = @PChequeLotId,
          PChequeLotNumber     = @PChequeLotNumber,
          PChequeDate          = @PChequeDate,
          PChequeAccountNumber = @PChequeAccountNumber,
          PChequeIfsc          = @PChequeIfsc,
          PIsPostDated         = @PIsPostDated,
          PNeftNumber          = @PNeftNumber,
          PUpiTransactionId    = @PUpiTransactionId,
          PRtgsReference       = @PRtgsReference,
          PImpsReference       = @PImpsReference,
          PCardReference       = @PCardReference,
          PCardId              = @PCardId,
          OASkipAutoApply      = ISNULL(@OASkipAutoApply, OASkipAutoApply),
          TDSId = @TDSId, TDSNature = @TDSNature, TDSName = @TDSName, TDSPercentage = @TDSPercentage, TDSAmount = @TDSAmount
        WHERE PPaymentID = @PPaymentID AND Status = @ExpectedStatus
      `);

    if (!paymentUpdate?.rowsAffected?.[0]) {
      return res.status(409).json({ error: "Payment status changed while it was being edited. Reload the payment and try again." });
    }

    await replaceAllocations(() => pool.request(), sql, "NewPayment", parseInt(id, 10), expenseHeadAllocationsPut);

    if (tagChange) {
      await pool.request().input("id", sql.Int, paymentId).query("DELETE FROM dbo.PaymentJvLineLink WHERE PPaymentID = @id");
      await replaceLinks(() => pool.request(), sql, paymentId, nextInvoiceLinks);
      // The invoices it no longer settles, and the new ones, recompute what is paid.
      const docNos = new Set([...oldInvoiceLinks, ...nextInvoiceLinks].map((l) => l.eDocNo));
      if (beforeSnapshot?.PExpenseRef && beforeSnapshot.PExpenseRef !== PExpenseRef) docNos.add(beforeSnapshot.PExpenseRef);
      for (const docNo of docNos) await _syncBillStatus(pool, docNo);
      await bumpCacheVersion("journal-voucher");
    }

    // Sync bill status since amount may have changed
    const updatedRef = await pool.request().input("id", sql.Int, id)
      .query("SELECT PExpenseRef FROM dbo.NewPayment WHERE PPaymentID = @id");
    if (updatedRef.recordset[0]?.PExpenseRef) {
      await _syncBillStatus(pool,updatedRef.recordset[0].PExpenseRef);
    }
    await bumpCacheVersion("new-payment");
    if (PMode === "Cheque" || PMode === "Post-Dated Cheque") {
      await bumpCacheVersion("pdc-report");
      await bumpCacheVersion("pdc-due-count");
    }

    if (wasApproved && beforeSnapshot) {
      try {
        const afterSnapshot = await snapshotRow(pool, "dbo.NewPayment", "PPaymentID", id);
        await recordAmendment({
          refDocType: "payment",
          refDocId: parseInt(id, 10),
          refDocNo: afterSnapshot?.DocNo || beforeSnapshot.DocNo,
          projectName: afterSnapshot?.PProject || beforeSnapshot.PProject,
          companyName: afterSnapshot?.PCompany || beforeSnapshot.PCompany,
          changedBy: userEmail,
          before: beforeSnapshot,
          after: afterSnapshot,
        });
      } catch (logErr) {
        console.error("Amendment log error (payment):", logErr.message);
      }
    }

    // A corrected, previously-Rejected payment goes straight back into the
    // approval queue on save — no separate "Submit" click. transition()'s
    // Pending branch writes a fresh Level=0 marker, which restarts approval
    // at level 1 regardless of what was approved before the rejection (see
    // approvalService.js's currentCycleCutoffSql).
    let resubmitted = false;
    if (wasRejected) {
      try {
        await transition("payments", id, "Pending", userEmail, req.user?.role);
        resubmitted = true;
      } catch (resubmitErr) {
        console.error("[payments] auto-resubmit after edit failed:", resubmitErr.message);
        return res.status(207).json({
          message: "Payment updated, but could not be re-submitted for approval — submit it manually.",
          resubmitError: resubmitErr.message,
        });
      }
    }

    res.json({
      message: wasApproved
        ? "Payment updated — previous GL posting reversed, sent back for approval"
        : resubmitted
          ? "Payment updated and re-submitted for approval"
          : "Payment updated successfully",
      reopenedForApproval: wasApproved,
      resubmitted,
    });
  } catch (err) {
    if (
      (err.number === 2601 || err.number === 2627) &&
      String(err.message).includes("UX_NewPayment_ChequeLot_ChequeNo")
    ) {
      return res.status(409).json({
        error: "Cheque number already used in another payment. Pick a different cheque.",
      });
    }
    console.error("PAYMENT UPDATE ERROR:", err.message);
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ── DELETE /:id ───────────────────────────────────────────────────────────────
router.delete("/:id", requirePageRight("new-payment", "delete"), async (req, res) => {
  const { id } = req.params;
  try {
    const pool = getPool();

    // ── Guard: matched in BRS ──────────────────────────────────────────────
    // Mirrors expenseBooking.js's BRS guard — a reconciled payment must be
    // un-matched in the BRS before it can be deleted, not silently dropped.
    const brsCheck = await pool.request().input("PPaymentID", sql.Int, id).query(`
      SELECT COUNT(*) AS cnt FROM dbo.BankReconciliation
      WHERE SourceType = 'PAYMENT' AND SourceID = @PPaymentID AND IsMatched = 1
    `);
    if (Number(brsCheck.recordset[0]?.cnt) > 0) {
      return res.status(409).json({
        error: "brs_matched",
        message: "This payment is matched in the Bank Reconciliation Statement. Unmatch/reverse it in the BRS before deleting.",
      });
    }

    // Raised from CRM: a refund / buy-back keeps its payout voucher's id.
    // Deleting is allowed (business choice); an UNPAID voucher's refund /
    // buy-back is sent back to CRM first, exactly as if Finance had rejected
    // it, so a fresh voucher can be raised — otherwise the record pointed at
    // a voucher that no longer existed ("already with Finance" forever).
    // Brokerage needs nothing: its totals are read live from Payments.
    const crmSrc = (await pool.request().input("PPaymentID", sql.Int, id)
      .query("SELECT Status, SourceCrmRefundId, SourceCrmResaleId FROM dbo.NewPayment WHERE PPaymentID = @PPaymentID")).recordset[0];
    let sendBackToCrm = crmSrc && crmSrc.Status !== "Approved" && (crmSrc.SourceCrmRefundId || crmSrc.SourceCrmResaleId);

    const refRow = await pool.request().input("PPaymentID", sql.Int, id)
      .query("SELECT PExpenseRef, PLinkedOAId FROM dbo.NewPayment WHERE PPaymentID = @PPaymentID");
    const expenseRef = refRow.recordset[0]?.PExpenseRef || null;
    const linkedOAId = refRow.recordset[0]?.PLinkedOAId || null;

    // This payment is a synthetic "On Account Adjustment" settlement (see
    // routes/onAccount.js's POST /apply-adjustment) — deleting it already
    // reverts the INVOICE side below via _syncBillStatus (ETotalPaid/
    // ERemainingAmount get recomputed without this row), but the PARTY side
    // needs its own explicit reversal: the OnAccountLedger DEBIT this
    // created must be removed and the amount added back to
    // AccountHeadMaster.OnAccountBalance, or that money is permanently lost
    // from the party's on-account pool.
    // The reversals and the delete run as one unit: a failure part-way used
    // to leave the ledger reversed (or the on-account money restored) with the
    // payment still there — or the other way round.
    const tx = pool.transaction();
    await tx.begin();
    let result;
    try {
    // Serialize deletion with approval and decide CRM recovery from the live,
    // locked row rather than the earlier preflight snapshot.
    const lockedPayment = (await tx.request().input("pid", sql.Int, id).query(`
      SELECT Status, SourceCrmRefundId, SourceCrmResaleId
      FROM dbo.NewPayment WITH (UPDLOCK, HOLDLOCK) WHERE PPaymentID = @pid
    `)).recordset[0];
    if (!lockedPayment) {
      await tx.rollback();
      return res.status(404).json({ error: "Payment not found" });
    }
    if (lockedPayment.SourceCrmRefundId && lockedPayment.Status === "Approved") {
      await tx.rollback();
      return res.status(409).json({
        error: "An approved CRM refund payout cannot be hard-deleted because the cash may have left and its accounting or CRM settlement may already be recorded. Use the authorized reversal and reconciliation workflow.",
      });
    }
    sendBackToCrm = lockedPayment.Status !== "Approved" && (lockedPayment.SourceCrmRefundId || lockedPayment.SourceCrmResaleId);

    if (linkedOAId) {
      const ledgerRow = await tx.request().input("OAId", sql.Int, linkedOAId)
        .query("SELECT PartyId, Amount FROM dbo.OnAccountLedger WHERE OAId = @OAId");
      if (ledgerRow.recordset.length) {
        const { PartyId, Amount } = ledgerRow.recordset[0];
        await tx.request()
          .input("OAId", sql.Int, linkedOAId)
          .input("PartyId", sql.Int, PartyId)
          .input("Amount", sql.Decimal(18, 2), Amount).query(`
            DELETE FROM dbo.OnAccountLedger WHERE OAId = @OAId;
            UPDATE dbo.AccountHeadMaster
              SET OnAccountBalance = ISNULL(OnAccountBalance, 0) + @Amount
              WHERE LHeadId = @PartyId;
          `);
      }
    }

    // Reverse whatever GL this payment posted (cheque clearance, bounce
    // charges, or a loan-repayment leg — see vendorLedger.js's join, which
    // is the exact set of SourceTypes ever keyed to a NewPayment's
    // PPaymentID) before hard-deleting it. Previously skipped, so a deleted
    // payment's GeneralLedgerEntry rows survived with IsReversed=0 forever —
    // every ledger/report reading off that table (Vendor Ledger Report
    // included) kept counting a payment that no longer existed. Same fix
    // already applied to loanSanction.js's DELETE.
    const { reversePostingBySource } = require("../services/generalLedger");
    for (const sourceType of ["NewPayment", "PaymentPosting", "BounceChargePosting", "LoanRepayment"]) {
      await reversePostingBySource(tx, sourceType, id);
    }

    result = await tx
      .request()
      .input("PPaymentID", sql.Int, id)
      .query("DELETE FROM dbo.NewPayment WHERE PPaymentID=@PPaymentID");
    if (!result.rowsAffected[0]) {
      await tx.rollback();
      return res.status(404).json({ error: "Payment not found" });
    }
    if (sendBackToCrm && crmSrc.SourceCrmRefundId) {
      await tx.request().input("rid", sql.Int, crmSrc.SourceCrmRefundId).input("np", sql.Int, id)
        .query(`UPDATE dbo.CrmRefund SET Status = 'Pending', FinanceNewPaymentId = NULL,
                  RejectionNote = N'[Finance] Payout voucher deleted — raise it again', UpdatedAt = SYSDATETIME()
                WHERE Id = @rid AND FinanceNewPaymentId = @np AND Status IN ('FinanceApproved', 'FinancePending')`);
    }
    if (sendBackToCrm && crmSrc.SourceCrmResaleId) {
      await require("../services/crmResaleTransfer").buyBackVoucherRejected(tx, crmSrc.SourceCrmResaleId, Number(id), "Payout voucher deleted — raise it again");
    }
    await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch { /* already rolled back */ }
      throw txErr;
    }
    if (expenseRef) await _syncBillStatus(pool,expenseRef);
    if (linkedOAId) await bumpCacheVersion("on-account");
    if (sendBackToCrm) await bumpCacheVersion(crmSrc.SourceCrmRefundId ? "crm-refunds" : "crm-resales");
    await bumpCacheVersion("new-payment");
    res.json({ message: sendBackToCrm ? "Payment deleted — its CRM record is back with CRM to raise a new voucher" : "Payment deleted successfully" });
  } catch (err) {
    console.error("PAYMENT DELETE ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /:id/submit — Draft → Pending ─────────────────────────────────────────
router.put("/:id/submit", requirePageRight("new-payment", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;

    const result = await transition(
      "payments",
      id,
      "Pending",
      userEmail,
      req.user?.role,
    );
    await Promise.all([
      bumpCacheVersion("new-payment"),
      bumpCacheVersion("brs"),
    ]);
    res.json({ message: "Payment submitted for approval", ...result });
  } catch (err) {
    console.error("Payment submit error:", err.message);
    res.status(400).json({ error: err.message });
  }
});

// ── PUT /:id/approve — Pending → Approved ─────────────────────────────────────
// No requirePageRight gate — transition() is the real authority (role
// whitelist / approval-inbox edit right / named workflow approver); the
// page-right gate used to 403 a named approver before transition() ever
// ran, same bug fixed for journal-voucher.js.
router.put("/:id/approve", async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;

    const pool = getPool();
    const brokerageGate = await pool.request().input("PPaymentID", sql.Int, id).query(`
      SELECT np.PPaymentID, np.PAmount, ISNULL(np.TDSAmount, 0) AS TDSAmount, np.PDate, np.PMode, np.PBankID, np.SourceCrmBrokerageId,
             br.ComputedAmount,
             ISNULL(br.NetPayable, br.ComputedAmount) AS NetPayable,
             (SELECT ISNULL(SUM(Amount),0)
              FROM dbo.CrmBrokerPayment
              WHERE BrokerageId = np.SourceCrmBrokerageId) AS TotalPaid,
             (SELECT ISNULL(SUM(PAmount - ISNULL(TDSAmount, 0)),0)
              FROM dbo.NewPayment np2
              WHERE np2.SourceCrmBrokerageId = np.SourceCrmBrokerageId
                AND np2.PPaymentID <> np.PPaymentID
                AND np2.Status IN ('Draft','Pending','Approved')) AS OtherSubmitted
      FROM dbo.NewPayment np
      LEFT JOIN dbo.CrmBrokerageMaster br ON br.Id = np.SourceCrmBrokerageId
      WHERE np.PPaymentID = @PPaymentID
    `);
    const gateRow = brokerageGate.recordset[0];
    if (gateRow?.SourceCrmBrokerageId) {
      if (!gateRow.PDate || !String(gateRow.PMode || "").trim() || !normalizeBankId(gateRow.PBankID)) {
        return res.status(400).json({
          error: "Complete brokerage payment date, payment mode, and bank before approval.",
        });
      }
      // Cap against NetPayable (gross minus TDS) — Finance only disburses the
      // net amount; using ComputedAmount (gross) would allow over-payment and
      // prevent the record from ever flipping to Paid when TDS is deducted.
      const netPayable = Number(gateRow.NetPayable || gateRow.ComputedAmount || 0);
      const remaining = netPayable - Number(gateRow.TotalPaid || 0) - Number(gateRow.OtherSubmitted || 0);
      // The voucher is gross with its TDS; what reaches the broker is the net.
      if (Number(gateRow.PAmount || 0) - Number(gateRow.TDSAmount || 0) > remaining + 0.01) {
        return res.status(400).json({
          error: `Brokerage payment exceeds the remaining net payable balance of ₹${remaining.toLocaleString("en-IN")}`,
        });
      }
    }

    // Same completeness gate as the brokerage one above, for a CRM Refund
    // payout — this NewPayment is created with PMode/PBankName deliberately
    // blank (see crmRefunds.js finance-approve, "finance to complete payment
    // details") exactly like a brokerage payout, but had no equivalent check
    // here: a refund could be approved with no payment mode recorded at all.
    // One CrmRefund has exactly one payout voucher (FinanceNewPaymentId),
    // so there's no "other submitted tranche" concept to cap against —
    // just confirm this voucher's own amount hasn't drifted from the
    // refund's NetAmount.
    const refundGate = await pool.request().input("PPaymentID", sql.Int, id).query(`
      SELECT np.PPaymentID, np.PAmount, np.PDate, np.PMode, np.PBankID, np.SourceCrmRefundId,
             r.NetAmount, r.RefundNo, r.CustomerAccountNo
      FROM dbo.NewPayment np
      LEFT JOIN dbo.CrmRefund r ON r.Id = np.SourceCrmRefundId
      WHERE np.PPaymentID = @PPaymentID
    `);
    const refundRow = refundGate.recordset[0];
    const buyBackGate = (await pool.request().input("PPaymentID", sql.Int, id).query(`
      SELECT np.PAmount, np.PDate, np.PMode, np.PBankID, np.SourceCrmResaleId, r.AgreedValue
      FROM dbo.NewPayment np JOIN dbo.CrmUnitResale r ON r.Id = np.SourceCrmResaleId
      WHERE np.PPaymentID = @PPaymentID`)).recordset[0];
    if (buyBackGate) {
      if (!buyBackGate.PDate || !String(buyBackGate.PMode || "").trim() || !normalizeBankId(buyBackGate.PBankID)) {
        return res.status(400).json({ error: "Complete the buy-back payment date, payment mode, and bank before approval." });
      }
      if (Math.abs(Number(buyBackGate.PAmount || 0) - Number(buyBackGate.AgreedValue || 0)) > 0.01) {
        return res.status(400).json({ error: `This buy-back voucher must pay the agreed price ₹${Number(buyBackGate.AgreedValue).toLocaleString("en-IN")} (TDS is deducted from it, not from the amount).` });
      }
    }
    if (refundRow?.SourceCrmRefundId) {
      if (!refundRow.PDate || !String(refundRow.PMode || "").trim() || !normalizeBankId(refundRow.PBankID)) {
        return res.status(400).json({
          error: "Complete refund payment date, payment mode, and bank before approval.",
        });
      }
      // A transfer pays into the customer's account — it must be on the refund.
      if (REFUND_TRANSFER_MODES.includes(String(refundRow.PMode).trim()) && !String(refundRow.CustomerAccountNo || "").trim()) {
        return res.status(400).json({
          error: `A ${refundRow.PMode} refund needs the customer's bank account — add it on refund ${refundRow.RefundNo}, or pay by Cheque.`,
        });
      }
      const netAmount = Number(refundRow.NetAmount) || 0;
      if (netAmount > 0 && Math.abs(Number(refundRow.PAmount || 0) - netAmount) > 0.01) {
        return res.status(400).json({
          error: `Refund payment must equal the refund's net amount of ₹${netAmount.toLocaleString("en-IN")}`,
        });
      }
    }

    // A CRM Refund's payout voucher runs its own single-level workflow
    // ("crm-refund-payment") instead of the multi-module Payments bundle —
    // matches Received Payments' single-step approval pattern, per explicit
    // instruction. refundGate above already fetched SourceCrmRefundId.
    const approveModule = refundRow?.SourceCrmRefundId ? "crm-refund-payment" : "payments";
    const result = await transition(
      approveModule,
      id,
      "Approved",
      userEmail,
      req.user?.role,
      null,
      req.user?.userId ?? req.user?.id ?? null,
      refundRow?.SourceCrmRefundId
        ? async (approvalTx) => {
            const live = (await approvalTx.request().input("PPaymentID", sql.Int, id).query(`
              SELECT np.PAmount, np.PDate, np.PMode, np.PBankID,
                     r.NetAmount, r.RefundNo, r.CustomerAccountNo
              FROM dbo.NewPayment np
              JOIN dbo.CrmRefund r ON r.Id = np.SourceCrmRefundId
              WHERE np.PPaymentID = @PPaymentID
            `)).recordset[0];
            if (!live) throw Object.assign(new Error("The linked CRM refund payout no longer exists."), { status: 409 });
            if (!live.PDate || !String(live.PMode || "").trim() || !normalizeBankId(live.PBankID)) {
              throw Object.assign(new Error("Complete refund payment date, payment mode, and bank before approval."), { status: 400 });
            }
            if (REFUND_TRANSFER_MODES.includes(String(live.PMode).trim()) && !String(live.CustomerAccountNo || "").trim()) {
              throw Object.assign(new Error(`A ${live.PMode} refund needs the customer's bank account, or pay by Cheque.`), { status: 400 });
            }
            const liveNet = Number(live.NetAmount) || 0;
            if (!(liveNet > 0) || Math.abs(Number(live.PAmount || 0) - liveNet) > 0.01) {
              throw Object.assign(new Error(`Refund payment must equal the refund's net amount of ₹${liveNet.toLocaleString("en-IN")}.`), { status: 400 });
            }
          }
        : null,
    );
    const manualPayoutNotice = refundRow?.SourceCrmRefundId
      ? "Approval records staff confirmation that the customer was paid manually. CivilierERP did not move funds."
      : null;

    // Sync EMI installment if this payment is for an EMI ref
    try {
      const payRec = await pool
        .request()
        .input("PPaymentID", sql.Int, id)
        .query(
          "SELECT PExpenseRef FROM dbo.NewPayment WHERE PPaymentID = @PPaymentID",
        );
      const expenseRef = payRec.recordset[0]?.PExpenseRef || "";
      if (/-EMI-\d+$/.test(expenseRef)) {
        await pool
          .request()
          .input("RefNumber", sql.NVarChar(200), expenseRef)
          .input("PaidBy", sql.NVarChar(200), userEmail)
          .input("PaidAt", sql.DateTime2, new Date()).query(`
            UPDATE dbo.EmiInstallments
            SET Status = 'Paid', PaidBy = @PaidBy, PaidAt = @PaidAt
            WHERE RefNumber = @RefNumber AND Status != 'Paid'
          `);
        const parentRes = await pool
          .request()
          .input("RefNumber", sql.NVarChar(200), expenseRef).query(`
            SELECT ei.ExpenseBookingId, eb.EEmiData
            FROM dbo.EmiInstallments ei
            JOIN dbo.ExpenseBooking eb ON eb.Eid = ei.ExpenseBookingId
            WHERE ei.RefNumber = @RefNumber
          `);
        if (parentRes.recordset.length) {
          const { ExpenseBookingId, EEmiData } = parentRes.recordset[0];
          const schedRes = await pool
            .request()
            .input("ExpenseBookingId", sql.Int, ExpenseBookingId)
            .query(`SELECT InstallmentNo, DueDate, Amount, Status, RefNumber
                    FROM dbo.EmiInstallments
                    WHERE ExpenseBookingId = @ExpenseBookingId
                    ORDER BY InstallmentNo`);
          let emiData = {};
          try {
            emiData = JSON.parse(EEmiData || "{}");
          } catch {}
          emiData.schedule = schedRes.recordset.map((r) => ({
            installmentNo: r.InstallmentNo,
            dueDate: r.DueDate?.toISOString?.().slice(0, 10) ?? r.DueDate,
            amount: parseFloat(r.Amount),
            status: r.Status,
            refNumber: r.RefNumber,
          }));
          await pool
            .request()
            .input("Eid", sql.Int, ExpenseBookingId)
            .input("EEmiData", sql.NVarChar(sql.MAX), JSON.stringify(emiData))
            .query(
              "UPDATE dbo.ExpenseBooking SET EEmiData = @EEmiData WHERE Eid = @Eid",
            );
          await bumpCacheVersion("expense-booking");
        }
      }
    } catch (emiErr) {
      console.warn("EMI sync on approve failed:", emiErr.message);
    }

    await Promise.all([
      bumpCacheVersion("new-payment"),
      bumpCacheVersion("brs"),
    ]);

    // Sync bill status on approval — fetch full payment record and recalculate
    let crmRefundSyncIssue = null;
    try {
      const approvedPayRec = await pool
        .request()
        .input("PPaymentID", sql.Int, id)
        .query(
          "SELECT PExpenseRef, PAmount, TDSAmount, PDate, PMode, PNeftNumber, PUpiTransactionId, PRtgsReference, PImpsReference, PCardReference, PChequeNo, BounceCharge, DocNo, OASkipAutoApply, PPartyId, PPaymentName, PCompany, PProject, SourceCrmBrokerageId, SourceCrmRefundId, SourceCrmResaleId FROM dbo.NewPayment WHERE PPaymentID = @PPaymentID",
        );
      const approvedRow = approvedPayRec.recordset[0];
      const approvedRef = approvedRow?.PExpenseRef;
      // The money has moved only when the LAST level approves. Before that
      // (a 2-level Payments workflow) nothing downstream may act on it — a
      // buy-back must not close the booking, a refund or brokerage must not
      // read Paid, on-account must not be credited.
      const isFinalApproval = result?.newStatus === "Approved";
      const effectiveRef = approvedRef && /-EMI-\d+$/.test(approvedRef)
        ? approvedRef.replace(/-EMI-\d+$/, "")
        : approvedRef;

      if (effectiveRef) {
        await _syncBillStatus(pool, effectiveRef);
      }

      if (isFinalApproval && approvedRow?.SourceCrmBrokerageId) {
        try {
          const existingBrokerPay = await pool.request()
            .input("pid", sql.Int, id)
            .query("SELECT Id FROM dbo.CrmBrokerPayment WHERE SourceNewPaymentId = @pid");
          if (!existingBrokerPay.recordset.length) {
            await pool.request()
              .input("bid", sql.Int, approvedRow.SourceCrmBrokerageId)
              // Net paid to the broker (the voucher is gross with its TDS).
              .input("amt", sql.Decimal(18,2), Number(approvedRow.PAmount || 0) - Number(approvedRow.TDSAmount || 0))
              .input("dt", sql.Date, approvedRow.PDate ? new Date(approvedRow.PDate) : new Date())
              .input("mode", sql.NVarChar(50), approvedRow.PMode || null)
              .input("ref", sql.NVarChar(200), paymentReferenceForBrokerage(approvedRow))
              .input("notes", sql.NVarChar(sql.MAX), `Finance payment ${approvedRow.DocNo || id} approved`)
              .input("pid", sql.Int, id)
              // req.user?.id is always undefined — the JWT payload's field
              // is userId (see users.js's login route), same bug found and
              // fixed in materialIssues.js's POST / CreatedBy.
              .input("cb", sql.Int, req.user?.userId ?? req.user?.id ?? null)
              .query(`
                INSERT INTO dbo.CrmBrokerPayment
                  (BrokerageId, Amount, PaidDate, PaymentMode, TransactionRef, Notes, SourceNewPaymentId, CreatedBy, CreatedAt)
                VALUES
                  (@bid, @amt, @dt, @mode, @ref, @notes, @pid, @cb, SYSDATETIME())
              `);
          }

          await pool.request()
            .input("bid", sql.Int, approvedRow.SourceCrmBrokerageId)
            .query(`
              UPDATE br SET
                Status = CASE
                  WHEN (SELECT ISNULL(SUM(Amount),0) FROM dbo.CrmBrokerPayment WHERE BrokerageId = br.Id)
                       >= ISNULL(br.NetPayable, br.ComputedAmount)
                  THEN 'Paid' ELSE br.Status END,
                UpdatedAt = SYSDATETIME()
              FROM dbo.CrmBrokerageMaster br
              WHERE br.Id = @bid
            `);
          await bumpCacheVersion("crm-brokerage");
        } catch (brokerErr) {
          console.warn("[new-payment] Brokerage tracking sync failed (non-fatal):", brokerErr.message);
        }
      }

      // CRM Refund payout: this NewPayment IS the customer refund disbursement.
      // Approving it means the cash has moved — mark the CrmRefund Paid, consume
      // its held/on-account source, and post the forfeiture GL leg. Non-fatal.
      if (isFinalApproval && approvedRow?.SourceCrmRefundId) {
        try {
          const { markCrmRefundPaid } = require("./crmRefunds");
          const syncResult = await markCrmRefundPaid(
            pool,
            approvedRow.SourceCrmRefundId,
            id,
            req.user?.email || req.user?.name || null,
          );
          if (syncResult?.ok === false) {
            crmRefundSyncIssue = syncResult.reason || "CRM refund settlement did not complete";
          } else {
            await bumpCacheVersion("crm-refunds");
          }
        } catch (refundErr) {
          console.warn("[new-payment] CRM refund paid-sync failed (non-fatal):", refundErr.message);
          crmRefundSyncIssue = refundErr.message;
        }
      }

      // Buy-back payout: this NewPayment pays the seller — approving it brings
      // the property back to stock (services/crmResaleTransfer.js). Non-fatal.
      if (isFinalApproval && approvedRow?.SourceCrmResaleId) {
        try {
          const { completeBuyBack } = require("../services/crmResaleTransfer");
          await completeBuyBack(pool, approvedRow.SourceCrmResaleId, id, req.user?.userId ?? null, req.user?.email || req.user?.name || null);
          for (const k of ["crm-resales", "crm-bookings", "unit-master"]) await bumpCacheVersion(k);
        } catch (bbErr) {
          console.warn("[new-payment] buy-back completion failed (non-fatal):", bbErr.message);
        }
      }

      // ── On Account hooks: fire on APPROVE (funds have actually moved) ──────
      if (isFinalApproval && approvedRef && !/-EMI-\d+$/.test(approvedRef) && approvedRow) {
        try {
          const { resolvePartyFromRef } = require("../utils/resolvePartyFromRef");
          const partyTypeLabel = { S: "Supplier", V: "Vendor", C: "Contractor", A: "Customer" };
          const party = await resolvePartyFromRef(pool, approvedRef);
          if (party?.partyId) {
            // Read invoice AFTER syncBillStatus so ERemainingAmount is current
            const ebRes = await pool.request()
              .input("EDocNo", sql.NVarChar(100), effectiveRef || approvedRef)
              .query(`SELECT TOP 1 ERemainingAmount, ENetAmount, ECompanyId, TRY_CAST(EProjectName AS INT) AS ProjectId FROM dbo.ExpenseBooking WHERE EDocNo = @EDocNo`);
            if (ebRes.recordset.length) {
              const eb = ebRes.recordset[0];
              const netPayable = parseFloat(eb.ENetAmount ?? 0);
              const payAmt     = parseFloat(approvedRow.PAmount) || 0;
              const bounceAmt  = parseFloat(approvedRow.BounceCharge ?? 0);
              const netPaid    = payAmt - bounceAmt;
              const afterApproval = parseFloat(eb.ERemainingAmount ?? 0); // remaining AFTER this approval
              const finalDocNo = approvedRow.DocNo || "";

              // DEBIT: if invoice still has remaining balance, apply existing OA —
              // unless the payer explicitly asked to keep the balance untouched
              // (OASkipAutoApply, set from the payment form's checkbox).
              if (afterApproval > 0.005 && !approvedRow.OASkipAutoApply) {
                const oaBalRes = await pool.request()
                  .input("PartyId", sql.Int, party.partyId)
                  .query(`SELECT ISNULL(OnAccountBalance, 0) AS bal FROM dbo.AccountHeadMaster WHERE LHeadId=@PartyId`);
                const oaBal = parseFloat(oaBalRes.recordset[0]?.bal ?? 0);
                if (oaBal > 0.005) {
                  const applyAmt = Math.min(oaBal, afterApproval);
                  await pool.request()
                    .input("PartyId",     sql.Int,           party.partyId)
                    .input("PartyType",   sql.NVarChar(20),  partyTypeLabel[party.partyType] ?? party.partyType)
                    .input("TxnDate",     sql.Date,          approvedRow.PDate ? new Date(approvedRow.PDate) : new Date())
                    .input("TxnType",     sql.NVarChar(10),  "DEBIT")
                    .input("Amount",      sql.Decimal(18,2), applyAmt)
                    .input("RefType",     sql.NVarChar(30),  "Invoice")
                    .input("RefDocNo",    sql.NVarChar(100), approvedRef)
                    .input("RefId",       sql.Int,           id)
                    .input("AdjRefDocNo", sql.NVarChar(100), finalDocNo)
                    .input("CompanyId",   sql.Int,           eb.ECompanyId ?? null)
                    .input("ProjectId",   sql.Int,           eb.ProjectId ?? null)
                    .input("Notes",       sql.NVarChar(500), `OA auto-applied ₹${applyAmt.toFixed(2)} to ${approvedRef} via ${finalDocNo}`)
                    .input("CreatedBy",   sql.NVarChar(150), req.user?.email || "system")
                    .query(`
                      INSERT INTO dbo.OnAccountLedger
                        (PartyId,PartyType,TxnDate,TxnType,Amount,RefType,RefDocNo,RefId,AdjRefDocNo,CompanyId,ProjectId,Notes,CreatedBy)
                      VALUES
                        (@PartyId,@PartyType,@TxnDate,@TxnType,@Amount,@RefType,@RefDocNo,@RefId,@AdjRefDocNo,@CompanyId,@ProjectId,@Notes,@CreatedBy);
                      UPDATE dbo.AccountHeadMaster
                        SET OnAccountBalance = OnAccountBalance - @Amount
                        WHERE LHeadId = @PartyId;
                    `);
                  await _syncBillStatus(pool, effectiveRef || approvedRef);
                }
              }

              // CREDIT: if paid amount exceeds net payable, store excess as OA balance
              // pre_remaining = what was owed before this payment = afterApproval + netPaid (capped at netPayable)
              const preRemaining = Math.min(netPayable, afterApproval + netPaid);
              const excess = Math.max(0, netPaid - preRemaining);
              if (excess > 0.005) {
                await pool.request()
                  .input("PartyId",   sql.Int,           party.partyId)
                  .input("PartyType", sql.NVarChar(20),  partyTypeLabel[party.partyType] ?? party.partyType)
                  .input("TxnDate",   sql.Date,          approvedRow.PDate ? new Date(approvedRow.PDate) : new Date())
                  .input("TxnType",   sql.NVarChar(10),  "CREDIT")
                  .input("Amount",    sql.Decimal(18,2), excess)
                  .input("RefType",   sql.NVarChar(30),  "Payment")
                  .input("RefDocNo",  sql.NVarChar(100), finalDocNo)
                  .input("RefId",     sql.Int,           id)
                  .input("CompanyId", sql.Int,           eb.ECompanyId ?? null)
                  .input("ProjectId", sql.Int,           eb.ProjectId ?? null)
                  .input("Notes",     sql.NVarChar(500), `Excess ₹${excess.toFixed(2)} from ${finalDocNo} on invoice ${approvedRef}`)
                  .input("CreatedBy", sql.NVarChar(150), req.user?.email || "system")
                  .query(`
                    INSERT INTO dbo.OnAccountLedger
                      (PartyId,PartyType,TxnDate,TxnType,Amount,RefType,RefDocNo,RefId,CompanyId,ProjectId,Notes,CreatedBy)
                    VALUES
                      (@PartyId,@PartyType,@TxnDate,@TxnType,@Amount,@RefType,@RefDocNo,@RefId,@CompanyId,@ProjectId,@Notes,@CreatedBy);
                    UPDATE dbo.AccountHeadMaster
                      SET OnAccountBalance = OnAccountBalance + @Amount
                      WHERE LHeadId = @PartyId;
                  `);
              }
            }
          }
        } catch (oaErr) {
          console.warn("[OA] On Account hook on approve failed (non-fatal):", oaErr.message);
        }
      } else if (!approvedRef && approvedRow?.PPartyId) {
        // ── Standalone advance / on-account payment (no invoice or contract linked) ──
        // If the Payment Reason (from Payment Reason Master) marks this as an
        // advance / on-account payment, credit it straight to the party's OA
        // balance so it's immediately available in the On A/C Adjustment page.
        try {
          const reasonNorm = (approvedRow.PPaymentName || "").trim().toLowerCase();
          const isAdvanceReason =
            reasonNorm.includes("advance") ||
            reasonNorm.includes("on a/c") ||
            reasonNorm.includes("on ac") ||
            reasonNorm.includes("on-account") ||
            reasonNorm.includes("on account");
          if (isAdvanceReason) {
            const partyRes = await pool.request()
              .input("PartyId", sql.Int, approvedRow.PPartyId)
              .query(`SELECT LHeadType FROM dbo.AccountHeadMaster WHERE LHeadId = @PartyId`);
            if (partyRes.recordset.length) {
              const partyTypeLabel = { S: "Supplier", V: "Vendor", C: "Contractor", A: "Customer" };
              const partyType = partyRes.recordset[0].LHeadType;
              const payAmt = parseFloat(approvedRow.PAmount) || 0;
              const bounceAmt = parseFloat(approvedRow.BounceCharge ?? 0);
              const netPaid = payAmt - bounceAmt;
              const finalDocNo = approvedRow.DocNo || "";
              if (netPaid > 0.005) {
                await pool.request()
                  .input("PartyId",   sql.Int,           approvedRow.PPartyId)
                  .input("PartyType", sql.NVarChar(20),  partyTypeLabel[partyType] ?? partyType)
                  .input("TxnDate",   sql.Date,          approvedRow.PDate ? new Date(approvedRow.PDate) : new Date())
                  .input("TxnType",   sql.NVarChar(10),  "CREDIT")
                  .input("Amount",    sql.Decimal(18,2), netPaid)
                  .input("RefType",   sql.NVarChar(30),  "Payment")
                  .input("RefDocNo",  sql.NVarChar(100), finalDocNo)
                  .input("RefId",     sql.Int,           id)
                  .input("CompanyRaw", sql.NVarChar(200), approvedRow.PCompany || null)
                  .input("ProjectRaw", sql.NVarChar(200), approvedRow.PProject || null)
                  .input("Notes",     sql.NVarChar(500), `Standalone ${approvedRow.PPaymentName} ₹${netPaid} via ${finalDocNo}`)
                  .input("CreatedBy", sql.NVarChar(150), req.user?.email || "system")
                  .query(`
                    INSERT INTO dbo.OnAccountLedger
                      (PartyId,PartyType,TxnDate,TxnType,Amount,RefType,RefDocNo,RefId,CompanyId,ProjectId,Notes,CreatedBy)
                    VALUES
                      (@PartyId,@PartyType,@TxnDate,@TxnType,@Amount,@RefType,@RefDocNo,@RefId,TRY_CAST(@CompanyRaw AS INT),TRY_CAST(@ProjectRaw AS INT),@Notes,@CreatedBy);
                    UPDATE dbo.AccountHeadMaster
                      SET OnAccountBalance = OnAccountBalance + @Amount
                      WHERE LHeadId = @PartyId;
                  `);
              }
            }
          }
        } catch (oaErr) {
          console.warn("[OA] Standalone advance OA hook on approve failed (non-fatal):", oaErr.message);
        }
      }
    } catch (syncErr) {
      console.warn("Bill status sync after approve failed:", syncErr.message);
    }

    if (crmRefundSyncIssue) {
      await bumpCacheVersion("crm-refunds");
      return res.status(202).json({
        message: "The payout voucher was approved, but the linked CRM refund settlement did not complete. Review the refund and reconcile the already-approved payout before retrying.",
        partialFailure: true,
        manualPayoutNotice,
        crmRefundSyncIssue,
        ...result,
      });
    }
    res.json({
      message: refundRow?.SourceCrmRefundId
        ? "Payout voucher approved; CRM records the refund as paid based on staff confirmation. CivilierERP did not move funds."
        : "Payment approved",
      ...(manualPayoutNotice ? { manualPayoutNotice } : {}),
      ...result,
    });
  } catch (err) {
    console.error("Payment approve error:", err.message);
    const status = err.message.includes("not authorized") ? 403 : 400;
    res.status(status).json({ error: err.message });
  }
});

// ── PUT /:id/reject — Pending → Rejected ──────────────────────────────────────
router.put("/:id/reject", async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  const { note } = req.body;
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;

    // Same module split as /:id/approve — a CRM Refund payout voucher uses
    // its own single-level workflow, not the Payments bundle.
    const pool = getPool();
    const src = await pool.request().input("id", sql.Int, id)
      .query("SELECT SourceCrmRefundId, SourceCrmResaleId FROM dbo.NewPayment WHERE PPaymentID = @id");
    const rejectModule = src.recordset[0]?.SourceCrmRefundId ? "crm-refund-payment" : "payments";

    const result = await transition(
      rejectModule,
      id,
      "Rejected",
      userEmail,
      req.user?.role,
      note || null,
      req.user?.userId ?? req.user?.id ?? null,
    );
    // A refund's payout voucher turned down by Finance sends the refund back
    // to CRM with Finance's note (and frees it to raise a fresh voucher) —
    // otherwise it sat 'with Finance' forever on a dead voucher.
    if (src.recordset[0]?.SourceCrmResaleId && result?.newStatus === "Rejected") {
      await require("../services/crmResaleTransfer").buyBackVoucherRejected(pool, src.recordset[0].SourceCrmResaleId, id, note);
      await bumpCacheVersion("crm-resales");
    }
    const refundId = src.recordset[0]?.SourceCrmRefundId;
    if (refundId && result?.newStatus === "Rejected") {
      await pool.request().input("rid", sql.Int, refundId).input("np", sql.Int, id)
        .input("n", sql.NVarChar(500), `[Finance] ${note || "Payout voucher rejected"}`.slice(0, 500))
        .query(`UPDATE dbo.CrmRefund SET Status = 'Pending', FinanceNewPaymentId = NULL, RejectionNote = @n, UpdatedAt = SYSDATETIME()
                WHERE Id = @rid AND FinanceNewPaymentId = @np AND Status IN ('FinanceApproved', 'FinancePending')`);
      await bumpCacheVersion("crm-refunds");
    }
    await Promise.all([
      bumpCacheVersion("new-payment"),
      bumpCacheVersion("brs"),
    ]);
    res.json({ message: "Payment rejected", ...result });
  } catch (err) {
    console.error("Payment reject error:", err.message);
    const status = err.message.includes("not authorized") ? 403 : 400;
    res.status(status).json({ error: err.message });
  }
});

// ── GET /:id — full detail for one payment (Trial Balance Level 3 drill-down) ──
// Must be last so named routes like /cheque-lots aren't captured by this param.
router.get("/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const result = await pool.request().input("id", sql.Int, id).query(`
      SELECT
        np.*,
        COALESCE(pcu.name, np.PCreatedBy)                  AS CreatedByName,
        ISNULL(ec.name, np.PCompany)                       AS PCompanyName,
        COALESCE(ep.name, po_proj.name, np_proj.name, np.PProject) AS PProjectName,
        mproj.Names                                        AS PMergedProjectNames,
        COALESCE(
          CASE
            WHEN eb.ESourceType = 'GRN' THEN grn_sup.LHeadName
            WHEN eb.ESourceType = 'PO'  THEN po_sup.LHeadName
            ELSE grn2_sup.LHeadName
          END,
          party_head.LHeadName
        )                                                  AS PSupplierName,
        COALESCE(
          CASE
            WHEN eb.ESourceType = 'GRN' THEN grn_sup.LHeadContactPerson
            WHEN eb.ESourceType = 'PO'  THEN po_sup.LHeadContactPerson
            ELSE grn2_sup.LHeadContactPerson
          END,
          party_head.LHeadContactPerson
        )                                                  AS PSupplierContact,
        ISNULL(eb.ENetAmount, eb.EAmount)                  AS EBNetPayable,
        CASE
          WHEN eb.ENetAmount IS NOT NULL AND eb.EAmount IS NOT NULL
          THEN ROUND(eb.ENetAmount - eb.EAmount, 2)
          ELSE 0
        END                                                AS TaxAmount,
        ISNULL(eb.EAmount, 0)                              AS TaxableAmount,
        ISNULL(eb.EFinYear, ISNULL(pfy.FName, ''))         AS EBFinYear,
        eb.EDocNo                                          AS RefDoc,
        eb.EDocDate                                        AS EBDocDate,
        eb.ERemarks                                        AS EBDescription,
        cmast.card_number                                  AS PCardNumber,
        cmast.card_network                                 AS PCardNetwork,
        cmast.card_holder_name                             AS PCardHolderName,
        ahm.LHeadName                                      AS BankAccountName
      FROM dbo.NewPayment np
      -- A merged payment's every project (its invoices can span the company's projects).
      OUTER APPLY (
        SELECT STRING_AGG(x.ProjName, ', ') AS Names FROM (
          SELECT DISTINCT COALESCE(lp.name, leb.EProjectName) AS ProjName
          FROM dbo.PaymentExpenseBookingLink pl
          JOIN dbo.ExpenseBooking leb ON leb.Eid = pl.ExpenseBookingId
          LEFT JOIN dbo.enterprise lp ON lp.id = TRY_CAST(leb.EProjectName AS INT)
          WHERE pl.PPaymentID = np.PPaymentID
        ) x
      ) mproj
      LEFT JOIN dbo.ExpenseBooking eb ON eb.EDocNo = np.PExpenseRef
      LEFT JOIN dbo.FinYear pfy ON pfy.FId = np.PFinYearId
      LEFT JOIN dbo.card_master cmast ON cmast.id = np.PCardId
      LEFT JOIN dbo.enterprise ec
        ON ec.id = TRY_CAST(np.PCompany AS INT) AND ec.business_type = 'C'
      LEFT JOIN dbo.enterprise ep
        ON ep.id = TRY_CAST(eb.EProjectName AS INT) AND ep.business_type = 'P'
      LEFT JOIN dbo.PurchaseOrders po
        ON eb.ESourceType = 'PO' AND po.PurchaseOrderID = TRY_CAST(eb.ESourceId AS INT)
      LEFT JOIN dbo.enterprise po_proj
        ON po_proj.id = po.ProjectId AND po_proj.business_type = 'P'
      -- Same direct np.PProject fallback as the list query above, for
      -- CRM-sourced payouts with no ExpenseBooking/PO linkage.
      LEFT JOIN dbo.enterprise np_proj
        ON np_proj.id = TRY_CAST(np.PProject AS INT) AND np_proj.business_type = 'P'
      LEFT JOIN dbo.GoodsReceiptNotes grn_eb
        ON eb.ESourceType = 'GRN' AND grn_eb.GRNID = TRY_CAST(eb.ESourceId AS INT)
      LEFT JOIN dbo.AccountHeadMaster grn_sup ON grn_sup.LHeadId = grn_eb.SupplierID
      LEFT JOIN dbo.AccountHeadMaster po_sup  ON po_sup.LHeadId  = po.SupplierID
      LEFT JOIN dbo.GoodsReceiptNotes grn2
        ON eb.ESourceType NOT IN ('GRN','PO') AND grn2.POID = po.PurchaseOrderID
      LEFT JOIN dbo.AccountHeadMaster grn2_sup ON grn2_sup.LHeadId = grn2.SupplierID
      LEFT JOIN dbo.AccountHeadMaster party_head ON party_head.LHeadId = np.PPartyId
      LEFT JOIN dbo.AccountHeadMaster ahm ON ahm.LHeadName = np.PBankName AND ahm.LHeadType = 'B'
      LEFT JOIN dbo.users pcu ON pcu.email = np.PCreatedBy
      WHERE np.PPaymentID = @id
    `);
    if (!result.recordset.length) return res.status(404).json({ error: "Payment not found" });
    res.json(result.recordset[0]);
  } catch (err) {
    console.error("[new-payment/:id]", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /:id/linked-invoices — merge breakdown for a merged payment ───────────
// Empty array for a normal, single-invoice (or no-invoice) payment — only a
// payment created via "Merge invoices" (migration 501) has any rows here.
router.get("/:id/linked-invoices", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const links = await getLinks(pool, sql, id);
    res.json(links);
  } catch (err) {
    console.error("Payment linked-invoices error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── POST /recalculate-balances — fix stale EBillStatus on all invoices ────────
// One-time utility: recalculates ETotalPaid / ERemainingAmount / EBillStatus for
// every ExpenseBooking that has at least one NewPayment, using the bounce-aware logic.
router.post("/recalculate-balances", async (req, res) => {
  try {
    const pool = getPool();
    const refs = await pool.request().query(`
      SELECT DISTINCT PExpenseRef FROM dbo.NewPayment
      WHERE PExpenseRef IS NOT NULL AND PExpenseRef <> ''
      UNION
      SELECT DISTINCT EDocNo FROM dbo.PaymentExpenseBookingLink
    `);
    // UNION takes its column name from the first SELECT, so every row
    // (PExpenseRef-sourced or EDocNo-sourced) comes back under PExpenseRef.
    const expenseRefs = refs.recordset.map((r) => r.PExpenseRef);
    let updated = 0;
    for (const ref of expenseRefs) {
      try {
        await syncBillStatus(pool, sql, ref);
        updated++;
      } catch (e) {
        console.warn("recalc failed for", ref, e.message);
      }
    }
    return res.json({ ok: true, processed: expenseRefs.length, updated });
  } catch (err) {
    console.error("recalculate-balances error:", err);
    return res.status(500).json({ error: err.message });
  }
});

// ── GET /detail/:id — single payment by PPaymentID (used by ApprovalActions) ──
router.get("/detail/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(404).json({ error: "Not found" });
  try {
    const pool = getPool();
    const result = await pool
      .request()
      .input("PPaymentID", sql.Int, id)
      .query(`
        SELECT np.*, eb.EDocNo AS RefDoc, eb.Eid AS PExpenseId,
          COALESCE(brc_list.IsMatched, 0) AS IsMatched,
          COALESCE(brc_list.IsBounced, 0) AS IsBounced,
          CASE
            WHEN EXISTS (SELECT 1 FROM dbo.NewPayment r2 WHERE r2.ReplacesPaymentId = np.PPaymentID AND r2.Status NOT IN ('Rejected','Deleted')) THEN 'Reissued'
            WHEN np.PIsChequeCancelled = 1 THEN 'Cheque Cancelled'
            WHEN COALESCE(brc_list.IsBounced, 0) = 1 THEN 'Cheque Bounced'
            WHEN COALESCE(brc_list.IsMatched, 0) = 1 AND np.PMode IN ('Cheque','Post-Dated Cheque') THEN 'Cheque Cleared'
            WHEN np.Status = 'Approved' AND np.PMode IN ('Cheque','Post-Dated Cheque') THEN 'Cheque Issued'
            WHEN np.Status = 'Approved' THEN 'Success'
            WHEN np.Status = 'Pending' THEN 'Pending'
            WHEN np.Status = 'Rejected' THEN 'Failed'
            WHEN np.Status = 'Deleted' THEN 'Cancelled'
            ELSE np.Status
          END AS DisplayStatus
        FROM dbo.NewPayment np
        LEFT JOIN dbo.ExpenseBooking eb ON eb.EDocNo = np.PExpenseRef
        LEFT JOIN dbo.BankReconciliation brc_list
          ON brc_list.SourceType = 'PAYMENT' AND brc_list.SourceID = np.PPaymentID
        WHERE np.PPaymentID = @PPaymentID
      `);
    if (!result.recordset.length) return res.status(404).json({ error: "Payment not found" });
    return res.json(result.recordset[0]);
  } catch (err) {
    console.error("[GET /new-payment/:id]", err.message);
    return res.status(500).json({ error: err.message });
  }
});

// ── GET /chain/:expenseRef — all payment attempts for one invoice ─────────────
router.get(/^\/chain\/(.+)$/, async (req, res) => {
  const expenseRef = decodeURIComponent(req.params[0]);
  if (!expenseRef) return res.status(400).json({ error: "Choose the expense booking this is for." });
  try {
    const pool = getPool();
    const result = await pool
      .request()
      .input("ExpenseRef", sql.NVarChar(100), expenseRef)
      .query(`
        SELECT
          np.PPaymentID,
          np.DocNo,
          np.PDate,
          np.PAmount,
          np.PMode,
          np.Status,
          np.PChequeNo,
          np.PChequeLotNumber,
          np.PChequeDate,
          np.PChequeIfsc,
          np.PBankName,
          np.PIsChequeCancelled,
          np.ReplacesPaymentId,
          np.BounceCharge,
          np.PCreatedBy,
          np.PCreatedAt,
          np.PApprovedBy,
          -- BRS state
          COALESCE(brc.IsMatched, 0)  AS IsMatched,
          COALESCE(brc.IsBounced, 0)  AS IsBounced,
          brc.BounceDate,
          brc.BounceReason,
          brc.BounceRemarks,
          -- Chain links
          repl.DocNo        AS ReplacementDocNo,
          repl.PPaymentID   AS ReplacementPaymentId,
          orig.DocNo        AS OriginalDocNo,
          -- Computed display status
          CASE
            WHEN EXISTS (
              SELECT 1 FROM dbo.NewPayment r2
              WHERE r2.ReplacesPaymentId = np.PPaymentID
                AND r2.Status NOT IN ('Rejected', 'Deleted')
            ) THEN 'Reissued'
            WHEN np.PIsChequeCancelled = 1
              THEN 'Cheque Cancelled'
            WHEN COALESCE(brc.IsBounced, 0) = 1
              THEN 'Cheque Bounced'
            WHEN COALESCE(brc.IsMatched, 0) = 1
              AND np.PMode IN ('Cheque', 'Post-Dated Cheque')
              THEN 'Cheque Cleared'
            WHEN np.Status = 'Approved'
              AND np.PMode IN ('Cheque', 'Post-Dated Cheque')
              THEN 'Cheque Issued'
            WHEN np.Status = 'Approved'
              THEN 'Success'
            WHEN np.Status = 'Pending'
              THEN 'Pending'
            WHEN np.Status = 'Rejected'
              THEN 'Failed'
            WHEN np.Status = 'Deleted'
              THEN 'Cancelled'
            ELSE np.Status
          END AS DisplayStatus
        FROM dbo.NewPayment np
        LEFT JOIN dbo.NewPayment repl
          ON  repl.ReplacesPaymentId = np.PPaymentID
          AND repl.Status NOT IN ('Rejected', 'Deleted')
        LEFT JOIN dbo.NewPayment orig
          ON  orig.PPaymentID = np.ReplacesPaymentId
        LEFT JOIN dbo.BankReconciliation brc
          ON  brc.SourceType = 'PAYMENT'
          AND brc.SourceID   = np.PPaymentID
        WHERE np.PExpenseRef = @ExpenseRef
        ORDER BY np.PCreatedAt ASC
      `);

    // Also return the invoice summary from ExpenseBooking
    const ebRes = await pool
      .request()
      .input("EDocNo", sql.NVarChar(100), expenseRef)
      .query(`
        SELECT
          eb.Eid, eb.EDocNo, eb.ENetAmount, eb.EAmount, eb.ESourceType,
          eb.ETotalPaid, eb.ERemainingAmount, eb.EBillStatus,
          ISNULL(eb.TDSAmount, 0) AS TDSAmount,
          eb.ECostCenter,
          COALESCE(proj.name, eb.EProjectName, '') AS ProjectName,
          eb.EName AS PartyName,
          grn.TotalAmount AS GrnTotalAmount
        FROM dbo.ExpenseBooking eb
        LEFT JOIN dbo.enterprise proj ON proj.id = TRY_CAST(eb.EProjectName AS INT)
        LEFT JOIN dbo.GoodsReceiptNotes grn
          ON eb.ESourceType = 'GRN' AND grn.GRNID = TRY_CAST(eb.ESourceId AS INT)
        WHERE eb.EDocNo = @EDocNo
      `);

    res.json({
      invoice: ebRes.recordset[0] ?? null,
      payments: result.recordset,
    });
  } catch (err) {
    console.error("[payment-chain]", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── TDS live preview for an invoice-linked payment (migration 304) ─────────
// Called from the Payment form as soon as an invoice is picked, so the user
// sees exactly what will be inherited/enforced before they save — reuses
// resolveInvoiceLinkedTds directly (not a re-derived copy), so the preview
// can never disagree with what POST/PUT actually do.
router.get("/tds-preview", async (req, res) => {
  const expenseRef = req.query.expenseRef ? String(req.query.expenseRef).trim() : "";
  const companyId = parseInt(req.query.companyId, 10) || null;
  if (!expenseRef) return res.status(400).json({ error: "Choose the expense booking this is for." });
  try {
    const pool = getPool();
    const { resolveInvoiceLinkedTds } = require("../services/tds");
    const finYearId = await resolveFinYearId(pool, req.query.date ? String(req.query.date) : new Date());
    const result = await resolveInvoiceLinkedTds(pool, sql, { expenseRef, companyId, finYearId });
    res.json({ blocked: false, ...result });
  } catch (err) {
    // resolveInvoiceLinkedTds throws (with .status=400) when TDS is due but
    // the invoice was never tagged — surface that as a normal, non-fatal
    // "blocked" preview result rather than an error toast.
    if (err.status === 400) {
      return res.json({ blocked: true, message: err.message, eligible: true, thresholdMet: true, tdsAmount: 0 });
    }
    console.error("TDS preview error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Chain-wide Posting: all payments for an invoice ────────────────────────
router.get(/^\/chain-posting\/(.+)$/, async (req, res) => {
  const expenseRef = decodeURIComponent(req.params[0]);
  if (!expenseRef) return res.status(400).json({ error: "Choose the expense booking this is for." });
  try {
    const pool = getPool();

    // All approved payments for this invoice
    const pmtRes = await pool.request()
      .input("PExpenseRef", sql.NVarChar(100), expenseRef)
      .query(`
        SELECT np.PPaymentID, np.DocNo, np.PDate, np.PAmount,
               ISNULL(np.BounceCharge, 0) AS BounceCharge,
               ISNULL(np.TDSAmount, 0) AS TDSAmount,
               np.PMode, np.Status,
               np.PBankID, np.PBankName,
               bank.LHeadName AS BankLedgerName, bank.LHeadCode AS BankLedgerCode,
               ISNULL(brc.IsBounced, 0) AS IsBounced,
               brc.BounceDate, brc.BounceReason
        FROM dbo.NewPayment np
        LEFT JOIN dbo.AccountHeadMaster bank ON bank.LHeadId = np.PBankID
        LEFT JOIN dbo.BankReconciliation brc
          ON brc.SourceType = 'PAYMENT' AND brc.SourceID = np.PPaymentID
        WHERE np.PExpenseRef = @PExpenseRef AND np.Status = 'Approved'
        ORDER BY np.PDate ASC, np.PPaymentID ASC
      `);

    // Invoice net payable — TDS is withheld at the invoice-posting stage
    // (its own GL liability leg, see routes/expenseBooking.js post-to-gl),
    // never actually paid out to the vendor, so it must not show up here
    // as "still outstanding" cash. invoiceTotal is what the vendor is
    // actually owed in cash: ENetAmount minus the invoice's own TDSAmount.
    const ebRes = await pool.request()
      .input("EDocNo", sql.NVarChar(100), expenseRef)
      .query(`
        SELECT TOP 1 eb.ENetAmount, eb.EAmount, ISNULL(eb.TDSAmount, 0) AS TDSAmount,
               eb.ESourceType, eb.ESourceId, eb.EName,
               grn.SupplierID AS GrnSupplierId, grnSup.LHeadName AS GrnSupplierName
        FROM dbo.ExpenseBooking eb
        LEFT JOIN dbo.GoodsReceiptNotes grn ON eb.ESourceType = 'GRN' AND grn.GRNID = TRY_CAST(eb.ESourceId AS INT)
        LEFT JOIN dbo.AccountHeadMaster grnSup ON grnSup.LHeadId = grn.SupplierID
        WHERE eb.EDocNo = @EDocNo
      `);
    const eb = ebRes.recordset[0];
    const invoiceGross = parseFloat(eb?.ENetAmount ?? eb?.EAmount ?? 0) || 0;
    const invoiceTdsAmount = parseFloat(eb?.TDSAmount ?? 0) || 0;
    const invoiceTotal = Math.max(0, invoiceGross - invoiceTdsAmount);
    // Same party resolution the invoice posting itself narrates against
    // (routes/expenseBooking.js post-to-gl's supplierLabel) — GRN's own
    // SupplierID for GRN-linked invoices, else the booking's own EName —
    // so this chain view shows the real vendor, not a generic system label.
    // Some legacy bookings stored EName as a description ("Payment for X")
    // rather than the bare party name — strip that prefix so only the
    // vendor's name is appended to the one shared Supplier/Creditor head.
    const stripPaymentForPrefix = (name) => (name ? name.replace(/^payment for\s+/i, "").trim() : name);
    const resolvedSupplierName = stripPaymentForPrefix(
      eb?.ESourceType === "GRN" ? (eb.GrnSupplierName || null) : (eb?.EName || null)
    );

    // GL accounts
    const ledRes = await pool.request().query(`
      SELECT LHeadId, LHeadName, LHeadCode FROM dbo.AccountHeadMaster
      WHERE LHeadStatus = 1 AND (
        (LHeadType = 'GL' AND IsSystemGenerated = 1)
        OR LHeadName LIKE '%Bank Charge%'
        OR LHeadName LIKE '%bank charge%'
      )
    `);
    const leds = ledRes.recordset;
    const findLed = (fn) => { const r = leds.find(fn); return r ? { id: r.LHeadId, label: r.LHeadName, code: r.LHeadCode ?? null } : null; };
    const genericSupplierLed = findLed((l) => l.LHeadName.toLowerCase().includes("supplier") || l.LHeadName.toLowerCase().includes("creditor"));
    const supplierLed = resolvedSupplierName
      ? { id: genericSupplierLed?.id ?? null, label: `Supplier/Creditor Payable — ${resolvedSupplierName}`, code: genericSupplierLed?.code ?? null }
      : genericSupplierLed;
    const bankChargesLed = findLed((l) => l.LHeadName.toLowerCase().includes("bank charge"));
    const debitNoteAdjLed = findLed((l) => l.LHeadName.toLowerCase().includes("debit note adjustment"));

    // Check posted status for payment and bounce-charge entries
    const pmtIds = pmtRes.recordset.map((p) => p.PPaymentID);
    const postedMap = {};
    const bouncePostedMap = {};
    if (pmtIds.length) {
      const pIds = pmtIds.join(",");
      const postedRes = await pool.request().query(
        `SELECT SourceId, VoucherNo FROM dbo.GeneralLedgerEntry WHERE SourceType='PaymentPosting' AND SourceId IN (${pIds}) AND IsReversed=0`
      );
      postedRes.recordset.forEach((r) => { postedMap[r.SourceId] = r.VoucherNo; });

      const bPostedRes = await pool.request().query(
        `SELECT SourceId, VoucherNo FROM dbo.GeneralLedgerEntry WHERE SourceType='BounceChargePosting' AND SourceId IN (${pIds}) AND IsReversed=0`
      );
      bPostedRes.recordset.forEach((r) => { bouncePostedMap[r.SourceId] = r.VoucherNo; });
    }

    const toDateStr = (v) => {
      if (!v) return null;
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      return String(v).slice(0, 10);
    };

    const entries = [];
    for (const p of pmtRes.recordset) {
      const bankLed = p.PBankID
        ? { id: p.PBankID, label: p.BankLedgerName || p.PBankName, code: p.BankLedgerCode ?? null }
        : null;
      const pmtAmt = parseFloat(p.PAmount) || 0;
      const bounceCharge = parseFloat(p.BounceCharge) || 0;
      // Every entry in this chain is against expenseRef (invoice-linked),
      // so p.TDSAmount here is only the inherited display snapshot (see
      // resolveInvoiceLinkedTds in services/tds.js) — TDS was already
      // withheld as its own liability leg on the INVOICE posting, never
      // re-split on the payment's own GL entry (postPaymentApproval forces
      // tdsAmount=0 whenever PExpenseRef is set). Match that here so this
      // chain view doesn't show a TDS Payable leg that was never posted.
      const tdsAmount = 0;
      const netAmt = Math.max(0, pmtAmt - bounceCharge);

      // Always include payment entry — isBounced flag controls frontend postability
      entries.push({
        date: toDateStr(p.PDate),
        docNo: p.DocNo,
        pmtId: p.PPaymentID,
        type: "payment",
        amount: netAmt,
        mode: p.PMode,
        isBounced: !!p.IsBounced,
        bounceReason: p.BounceReason ?? null,
        tdsAmount,
        accounts: { supplier: supplierLed, bank: bankLed, tdsPayable: tdsAmount > 0 ? { label: "TDS Payable A/c", code: "TDSPAY" } : null },
        isPosted: !!postedMap[p.PPaymentID],
        jvNo: postedMap[p.PPaymentID] ?? null,
      });

      // Bounce charge: Bank Charges Dr / Bank Cr (on bounce date)
      if (bounceCharge > 0) {
        entries.push({
          date: toDateStr(p.BounceDate) ?? toDateStr(p.PDate),
          docNo: p.DocNo,
          pmtId: p.PPaymentID,
          type: "bounce_charge",
          amount: bounceCharge,
          mode: p.PMode,
          bounceReason: p.BounceReason,
          accounts: { bankCharges: bankChargesLed, bank: bankLed },
          isPosted: !!bouncePostedMap[p.PPaymentID],
          jvNo: bouncePostedMap[p.PPaymentID] ?? null,
        });
      }
    }

    // Debit Notes against this invoice (dbo.DebitNote, see routes/debitNote.js)
    // — value adjustments that INCREASE what's owed, posted immediately on
    // save (no separate approval/posting step exists for them), so they
    // always show up here already posted.
    const DN_PARTY_LABEL = { S: "Supplier", C: "Contractor", A: "Customer", BR: "Broker" };
    const dnRes = await pool.request().input("EDocNoDN", sql.NVarChar(100), expenseRef).query(`
      SELECT dn.id, dn.DocNo, dn.DebitDate, dn.TotalAmount, dn.party_type,
             party.LHeadId AS PartyId, party.LHeadName AS PartyName
      FROM dbo.DebitNote dn
      JOIN dbo.ExpenseBooking eb4 ON eb4.Eid = dn.bill_id
      LEFT JOIN dbo.AccountHeadMaster party ON party.LHeadId = dn.supplier_id
      WHERE eb4.EDocNo = @EDocNoDN AND dn.is_active = 1
      ORDER BY dn.DebitDate ASC, dn.id ASC
    `);
    const dnIds = dnRes.recordset.map((d) => d.id);
    const dnPostedMap = {};
    if (dnIds.length) {
      const dIds = dnIds.join(",");
      const dnPostedRes = await pool.request().query(
        `SELECT SourceId, VoucherNo FROM dbo.GeneralLedgerEntry WHERE SourceType='DebitNoteAdjustment' AND SourceId IN (${dIds}) AND IsReversed=0`
      );
      dnPostedRes.recordset.forEach((r) => { dnPostedMap[r.SourceId] = r.VoucherNo; });
    }
    for (const dn of dnRes.recordset) {
      const partyLed = dn.PartyId
        ? { id: dn.PartyId, label: `${DN_PARTY_LABEL[dn.party_type] ?? dn.party_type} — ${dn.PartyName}`, code: null }
        : null;
      const isDebtor = dn.party_type === "A"; // Customer — increases what THEY owe
      entries.push({
        date: toDateStr(dn.DebitDate),
        docNo: dn.DocNo,
        pmtId: dn.id,
        type: "debit_note",
        amount: parseFloat(dn.TotalAmount) || 0,
        mode: null,
        isBounced: false,
        bounceReason: null,
        tdsAmount: 0,
        accounts: isDebtor
          ? { debitLeg: partyLed, creditLeg: debitNoteAdjLed }
          : { debitLeg: debitNoteAdjLed, creditLeg: partyLed },
        isPosted: !!dnPostedMap[dn.id],
        jvNo: dnPostedMap[dn.id] ?? null,
      });
    }

    // Sort all entries by date ascending
    entries.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || a.pmtId - b.pmtId);

    res.json({ expenseRef, invoiceTotal, entries });
  } catch (err) {
    console.error("Chain posting error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Bounce Charge: post to GL ────────────────────────────────────────────────
router.post("/:id/post-bounce-charge-to-gl", async (req, res) => {
  const pmtId = parseInt(req.params.id, 10);
  if (!pmtId) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const userEmail = req.user?.email || req.user?.upn || "system";
    const { postVoucher } = require("../services/generalLedger");

    const pmtRes = await pool.request().input("PPaymentID", sql.Int, pmtId).query(`
      SELECT np.PPaymentID, np.DocNo, np.PExpenseRef, np.PBankID, np.PBankName,
             ISNULL(np.BounceCharge, 0) AS BounceCharge,
             brc.BounceDate,
             eb.ECompanyId AS CompanyId, TRY_CAST(eb.EProjectName AS INT) AS ProjectId
      FROM dbo.NewPayment np
      LEFT JOIN dbo.ExpenseBooking eb ON eb.EDocNo = np.PExpenseRef
      LEFT JOIN dbo.BankReconciliation brc ON brc.SourceType='PAYMENT' AND brc.SourceID=np.PPaymentID
      WHERE np.PPaymentID = @PPaymentID
    `);
    if (!pmtRes.recordset.length) return res.status(404).json({ error: "Payment not found" });
    const pmt = pmtRes.recordset[0];

    const bounceCharge = parseFloat(pmt.BounceCharge) || 0;
    if (bounceCharge <= 0) return res.status(400).json({ error: "No bounce charge to post." });

    const already = await pool.request().input("SrcId", sql.Int, pmtId)
      .query(`SELECT TOP 1 EntryId FROM dbo.GeneralLedgerEntry WHERE SourceType='BounceChargePosting' AND SourceId=@SrcId AND IsReversed=0`);
    if (already.recordset.length) return res.status(409).json({ error: "Bounce charge already posted." });

    const ledRes = await pool.request().query(`
      SELECT LHeadId, LHeadName FROM dbo.AccountHeadMaster
      WHERE LHeadStatus=1 AND (LHeadName LIKE '%Bank Charge%' OR LHeadName LIKE '%bank charge%')
    `);
    const bankChargesId = ledRes.recordset[0]?.LHeadId;
    if (!bankChargesId) return res.status(422).json({ error: "The Bank Charges ledger isn't set up yet. Ask your accounts admin to set it in System Ledgers, then try again." });

    const bankId = pmt.PBankID ? parseInt(pmt.PBankID, 10) : null;
    if (!bankId) return res.status(422).json({ error: "No bank account on this payment." });

    const narration = `Bounce charge: ${pmt.DocNo}`;
    const legs = [
      { lHeadId: bankChargesId, debit: bounceCharge, credit: 0, narration },
      { lHeadId: bankId,        debit: 0, credit: bounceCharge, narration },
    ];

    // lockNextDocNumber takes a single options object, not positional args —
    // calling it positionally (as this used to) silently failed every time.
    const { lockNextDocNumber, resolveDocTypeId } = require("../utils/docNumberLock");
    const dtId = await resolveDocTypeId(pool, sql, "JV").catch(() => null);
    const finalDocNo = dtId
      ? await lockNextDocNumber(pool, sql, {
          docTypeId: dtId,
          tableName: "JournalVoucher",
          docNoColumn: "JVNo",
          issuedBy: userEmail,
        }).catch(() => null)
      : null;

    await postVoucher(pool, {
      voucherNo: finalDocNo || `JV-BNC${pmtId}`,
      voucherDate: pmt.BounceDate || new Date(),
      sourceType: "BounceChargePosting",
      sourceId: pmtId,
      companyId: pmt.CompanyId ?? null,
      projectId: pmt.ProjectId ?? null,
      createdBy: userEmail,
      legs,
    });

    res.json({ jvNo: finalDocNo, message: "Bounce charge posted." });
  } catch (err) {
    console.error("Bounce charge posting error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Payment Posting: preview ────────────────────────────────────────────────
router.get("/:id/posting", async (req, res) => {
  const pmtId = parseInt(req.params.id, 10);
  if (!pmtId) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();

    // Payment row + bank ledger
    const pmtRes = await pool.request().input("PPaymentID", sql.Int, pmtId).query(`
      SELECT np.PPaymentID, np.DocNo, np.PDate, np.PAmount, np.PMode, np.PExpenseRef,
             np.PBankID, np.PBankName, np.ContractId, np.PPartyId, np.PCompany, np.JVLineId,
             np.TDSId, np.TDSNature, np.TDSName, np.TDSPercentage, np.TDSAmount,
             bank.LHeadName AS BankLedgerName, bank.LHeadCode AS BankLedgerCode,
             np.Status
      FROM dbo.NewPayment np
      LEFT JOIN dbo.AccountHeadMaster bank ON bank.LHeadId = np.PBankID
      WHERE np.PPaymentID = @PPaymentID
    `);
    if (!pmtRes.recordset.length) return res.status(404).json({ error: "Payment not found" });
    const pmt = pmtRes.recordset[0];
    // The form saves names; ids are what the ledger and the cash-in-hand lookup need.
    const ownDims = await normalizePaymentDimensions(pool, { PCompany: pmt.PCompany, PProject: pmt.PProject });

    // Determine payment type: "on-account" if no invoice ref, else "direct"
    const isOnAccount = !pmt.PExpenseRef;

    // Invoice details (if linked)
    let invoiceTotal = parseFloat(pmt.PAmount) || 0;
    let supplierName = null;
    if (!isOnAccount) {
      const ebRes = await pool.request().input("EDocNo", sql.NVarChar(100), pmt.PExpenseRef).query(`
        SELECT TOP 1 eb.ENetAmount, eb.EAmount, eb.ESourceType, eb.ESourceId, eb.EName,
                     grn.TotalAmount AS GrnTotalAmount
        FROM dbo.ExpenseBooking eb
        LEFT JOIN dbo.GoodsReceiptNotes grn ON eb.ESourceType='GRN' AND grn.GRNID=TRY_CAST(eb.ESourceId AS INT)
        WHERE eb.EDocNo = @EDocNo
      `);
      if (ebRes.recordset.length) {
        const eb = ebRes.recordset[0];
        supplierName = eb.EName ? eb.EName.replace(/^payment for\s+/i, "").trim() : eb.EName;
        const grnTotal = eb.ESourceType === "GRN" && parseFloat(eb.GrnTotalAmount) > 0
          ? parseFloat(eb.GrnTotalAmount)
          : parseFloat(eb.ENetAmount || eb.EAmount || 0);
        invoiceTotal = grnTotal || parseFloat(pmt.PAmount) || 0;
      }
    }

    // Supplier/Creditor — this payment's own resolved counter-account
    // (Contract → linked ExpenseBooking's supplier → PPartyId), not a
    // system-generated placeholder (there isn't one; every vendor has
    // their own ledger). The row label stays generic; only the LHeadId
    // determines which specific account the posting actually lands in.
    const { resolvePaymentSupplierHeadId, getCashInHandBankId } = require("../services/generalLedger");
    const resolvedSupplierId = await resolvePaymentSupplierHeadId(pool, pmt);
    // For any payment not resolved via an invoice/ExpenseBooking above —
    // a direct/on-account payment (PPartyId), or one settling a Journal
    // Voucher's credit line (JVLineId, migration 417) — supplierName is
    // still null at this point even though resolvedSupplierId already
    // points at a real, named party. Falling back to "Supplier / Creditor
    // A/c" then showed a generic label on the Payment Chain view instead
    // of the actual party name the money actually posted against (e.g. a
    // salary/wages JV settled by payment, debited straight to the named
    // employee/contractor head, not a generic creditor bucket).
    if (!supplierName && resolvedSupplierId) {
      const headRes = await pool.request().input("Id", sql.Int, resolvedSupplierId).query(`
        SELECT ISNULL(DisplayName, LHeadName) AS name FROM dbo.AccountHeadMaster WHERE LHeadId = @Id
      `);
      supplierName = headRes.recordset[0]?.name ?? null;
    }
    // Mirrors postPaymentApproval in services/generalLedger.js: for an
    // invoice-linked payment, pmt.TDSAmount is only an inherited display
    // snapshot (see resolveInvoiceLinkedTds in services/tds.js) — TDS was
    // already withheld as its own liability leg when the INVOICE was
    // posted, so this payment's own GL split must not re-deduct it. Same
    // for a payment settling a Journal Voucher line (JVLineId) — TDS (if
    // any) was already withheld when the JV itself was posted.
    const tdsAmount = (pmt.PExpenseRef || pmt.JVLineId) ? 0 : Number(pmt.TDSAmount) || 0;

    // Cash-mode payments never carry a PBankID (Payment.tsx disables the
    // Bank field for Cash) — the seeded Cash in Hand bank (migration 418)
    // stands in for the bank/credit leg instead of leaving it unresolved.
    let bankAccount = pmt.PBankID
      ? { id: pmt.PBankID, label: pmt.BankLedgerName || pmt.PBankName, code: pmt.BankLedgerCode ?? null }
      : null;
    if (!bankAccount && pmt.PMode === "Cash") {
      const cashHeadId = await getCashInHandBankId(pool, parseInt(ownDims.PCompany, 10) || null).catch(() => null);
      if (cashHeadId) bankAccount = { id: cashHeadId, label: "Cash in Hand", code: "CASH-IN-HAND" };
    }

    // Paid straight to expense ledger(s) (Direct Expense Payment): those ledgers are the debit side, shown by name.
    const previewAllocations = await require("../services/expenseHeadAllocation").getAllocations(pool, sql, "NewPayment", pmt.PPaymentID);

    const accounts = {
      expenseHeads: previewAllocations.map((a) => ({ id: a.lHeadId, label: a.lHeadName, code: a.lHeadCode ?? null, amount: a.amount })),
      // Plain party name when one resolved — matches how a Journal
      // Voucher's own posting display names its ledgers (e.g. "Pinaki
      // Chandra", not "Supplier/Creditor Payable — Pinaki Chandra"), and
      // is no longer assuming every resolved party is literally a
      // Supplier/Creditor (a JV-settling payment can debit any head, e.g.
      // an employee paid for salary & wages). Only falls back to the
      // generic label when no name could be resolved at all.
      supplier: resolvedSupplierId
        ? { id: resolvedSupplierId, label: supplierName || "Supplier / Creditor A/c", code: null }
        : null,
      bank: bankAccount,
      // TDS (migration 304) — only present when this payment actually
      // deducted TDS; Dr side (supplier/Expense Head) stays at the full
      // amount, the credit side splits into Bank + TDS Payable.
      // credited to TDS Payable A/c
      tdsPayable: tdsAmount > 0 ? await (async () => {
        const { getPaymentTdsHeadId } = require("../services/tds");
        const headId = await getPaymentTdsHeadId(pool, sql, pmt.TDSId);
        const name = headId ? (await pool.request().input("Id", sql.Int, headId)
          .query("SELECT LHeadName, LHeadCode FROM dbo.AccountHeadMaster WHERE LHeadId = @Id")).recordset[0] : null;
        return { id: headId, label: name?.LHeadName || "TDS Payable A/c", code: name?.LHeadCode || "TDSPAY" };
      })() : null,
    };

    // Check if already posted
    const postedRes = await pool.request().input("SrcId", sql.Int, pmtId)
      .query(`SELECT TOP 1 EntryId, VoucherNo FROM dbo.GeneralLedgerEntry WHERE SourceType='PaymentPosting' AND SourceId=@SrcId AND IsReversed=0`);
    const isPosted = postedRes.recordset.length > 0;

    const toDateStr = (v) => {
      if (!v) return null;
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      return String(v).slice(0, 10);
    };

    res.json({
      isOnAccount,
      amount: parseFloat(pmt.PAmount) || 0,
      invoiceTotal,
      paymentMode: pmt.PMode,
      expenseRef: pmt.PExpenseRef,
      supplierName,
      accounts,
      tds: tdsAmount > 0 ? {
        tdsId: pmt.TDSId,
        nature: pmt.TDSNature,
        name: pmt.TDSName,
        percentage: Number(pmt.TDSPercentage) || 0,
        amount: tdsAmount,
      } : null,
      netAmount: (parseFloat(pmt.PAmount) || 0) - tdsAmount,
      isPosted,
      jvNo: isPosted ? postedRes.recordset[0].VoucherNo : null,
      // Payment.tsx's Posting tab renders off `entries[]` (the shape
      // chain-posting/:expenseRef also returns, for invoice-linked
      // payments) — wrapping this single payment the same way lets it
      // reuse that renderer and auto-post effect unchanged instead of
      // needing a second render path for direct payments.
      entries: [
        {
          date: toDateStr(pmt.PDate),
          docNo: pmt.DocNo,
          pmtId: pmt.PPaymentID,
          type: "payment",
          amount: parseFloat(pmt.PAmount) || 0,
          mode: pmt.PMode,
          isBounced: false,
          bounceReason: null,
          tdsAmount,
          accounts,
          isPosted,
          jvNo: isPosted ? postedRes.recordset[0].VoucherNo : null,
        },
      ],
    });
  } catch (err) {
    console.error("Payment posting preview error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Payment Posting: post to GL ─────────────────────────────────────────────
router.post("/:id/post-to-gl", async (req, res) => {
  const pmtId = parseInt(req.params.id, 10);
  if (!pmtId) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const userEmail = req.user?.email || req.user?.upn || "system";
    const { postVoucher, resolvePaymentSupplierHeadId, getGLHeadId, getCashInHandBankId } = require("../services/generalLedger");

    const pmtRes = await pool.request().input("PPaymentID", sql.Int, pmtId).query(`
      SELECT np.PPaymentID, np.DocNo, np.PAmount, np.PMode, np.PExpenseRef, np.PDate,
             np.PBankID, np.PBankName, np.ContractId, np.PPartyId, np.PCompany, np.PProject, np.JVLineId,
             ISNULL(np.TDSAmount, 0) AS TDSAmount, np.TDSId,
             -- A merged payment (migration 501) has no single PExpenseRef to
             -- join ExpenseBooking through — fall back to its first merged
             -- invoice's own Company/Project (every merged invoice shares
             -- the company; a merge may span projects, and then each
             -- supplier leg carries its own invoice's project).
             COALESCE(eb.ECompanyId, ebLink.ECompanyId) AS CompanyId,
             COALESCE(TRY_CAST(eb.EProjectName AS INT), TRY_CAST(ebLink.EProjectName AS INT)) AS ProjectId
      FROM dbo.NewPayment np
      LEFT JOIN dbo.ExpenseBooking eb ON eb.EDocNo = np.PExpenseRef
      OUTER APPLY (
        SELECT TOP 1 eb2.ECompanyId, eb2.EProjectName
        FROM dbo.PaymentExpenseBookingLink pel
        JOIN dbo.ExpenseBooking eb2 ON eb2.Eid = pel.ExpenseBookingId
        WHERE pel.PPaymentID = np.PPaymentID
        ORDER BY pel.LinkId
      ) ebLink
      WHERE np.PPaymentID = @PPaymentID
    `);
    if (!pmtRes.recordset.length) return res.status(404).json({ error: "Payment not found" });
    const pmt = pmtRes.recordset[0];
    // The form saves names; ids are what the ledger and the cash-in-hand lookup need.
    const ownDims = await normalizePaymentDimensions(pool, { PCompany: pmt.PCompany, PProject: pmt.PProject });
    const mergedLinks = await getLinks(pool, sql, pmtId);

    // Already posted?
    const alreadyPosted = await pool.request().input("SrcId", sql.Int, pmtId)
      .query(`SELECT TOP 1 EntryId FROM dbo.GeneralLedgerEntry WHERE SourceType='PaymentPosting' AND SourceId=@SrcId AND IsReversed=0`);
    if (alreadyPosted.recordset.length) return res.status(409).json({ error: "This payment has already been posted to GL." });

    // This route (SourceType='PaymentPosting') is the authoritative posting
    // path for a payment — postPaymentApproval (SourceType='NewPayment',
    // fires automatically on approval) independently guards against
    // re-entry the same way, but neither ever checked for the OTHER's
    // posting, so a payment that auto-posted on approval and was later run
    // through this manual "Post to GL" action got double-posted under two
    // different accounting treatments (same bug class as GRN/GRNPosting and
    // ExpenseBooking/InvoicePosting). Reverse any stale NewPayment posting
    // for this payment before superseding it here, so PaymentPosting always
    // wins going forward.
    const { reversePostingBySource } = require("../services/generalLedger");
    await reversePostingBySource(pool, "NewPayment", pmtId);

    const amount = parseFloat(pmt.PAmount) || 0;
    if (amount <= 0) return res.status(400).json({ error: "No amount to post." });
    // Mirrors postPaymentApproval in services/generalLedger.js: for an
    // invoice-linked payment, pmt.TDSAmount is only an inherited display
    // snapshot (see resolveInvoiceLinkedTds in services/tds.js) — TDS was
    // already withheld as its own liability leg when the INVOICE was
    // posted, so this route's own GL split must not re-deduct it here too.
    // This route previously skipped that guard, so a manual "Post to GL" on
    // an invoice-linked payment double-withheld the TDS amount. Same for a
    // payment settling a Journal Voucher line (JVLineId).
    const tdsAmount = (pmt.PExpenseRef || pmt.JVLineId || mergedLinks.length > 0) ? 0 : parseFloat(pmt.TDSAmount) || 0;
    if (tdsAmount > amount) {
      return res.status(422).json({ error: `TDS amount (₹${tdsAmount}) exceeds the payment amount (₹${amount}) — re-save the payment before posting.` });
    }

    // The payment's own resolved counter-account (Contract → linked
    // ExpenseBooking's supplier → PPartyId) — not a system-generated
    // "supplier"/"creditor" placeholder, which doesn't exist.
    const supplierId = await resolvePaymentSupplierHeadId(pool, pmt);
    // Paid straight to expense ledger(s) (Direct Expense Payment, migration 303): those ledgers are the
    // debit, as postPaymentApproval does; no party to resolve.
    const { getAllocations } = require("../services/expenseHeadAllocation");
    const allocations = await getAllocations(pool, sql, "NewPayment", pmtId);
    const isCash = pmt.PMode === "Cash";
    let bankId = pmt.PBankID ? parseInt(pmt.PBankID, 10) : null;
    // Cash-mode payments never carry a PBankID (Payment.tsx disables the
    // Bank field for Cash) — the seeded Cash in Hand bank (migration 418)
    // stands in for the bank leg instead of hard-failing for lack of one.
    if (!bankId && isCash) {
      // Prefer the payment's own PCompany (always set) over the
      // ExpenseBooking-joined CompanyId above (NULL for a JV/PPartyId
      // payment with no linked invoice) — a cash payment's own company is
      // whose physical cash-in-hand actually shrinks.
      bankId = await getCashInHandBankId(pool, parseInt(ownDims.PCompany, 10) || pmt.CompanyId || null, userEmail).catch(() => null);
    }

    if (!supplierId && allocations.length === 0) return res.status(422).json({ error: "This payment's supplier or party has no ledger account. Set it up in the party's master, then try again." });
    if (!bankId) {
      return res.status(422).json({
        error: isCash ? "Cash-in-Hand system ledger not configured." : "No bank account linked to this payment.",
      });
    }
    let tdsPayableId = null;
    if (tdsAmount > 0) {
      // TDS withheld on the payment is credited to TDS Payable A/c.
      const { getPaymentTdsHeadId } = require("../services/tds");
      tdsPayableId = await getPaymentTdsHeadId(pool, sql, pmt.TDSId);
      if (!tdsPayableId) return res.status(422).json({ error: "The TDS Payable ledger isn't set up yet. Ask your accounts admin to set it in System Ledgers, then try again." });
    }

    // TDS (migration 304) — Dr Supplier/Creditor stays at the full amount;
    // the credit side splits into Bank/Cash-in-Hand (net of TDS) + TDS Payable.
    const narrationRef = pmt.PExpenseRef ? `${pmt.DocNo} (${pmt.PExpenseRef})` : pmt.DocNo;
    const bankNarration = isCash ? "Cash-in-Hand" : `Bank (${pmt.PBankName || pmt.PMode})`;
    // "Merge invoices into one payment" (migration 501) — one Dr-Supplier
    // leg PER merged invoice (so the GL stays traceable to each invoice's
    // own amount) instead of one lump line, same split postPaymentApproval
    // uses when this payment auto-posts on approval instead of through this
    // manual route.
    const legs = [
      ...(allocations.length > 0
        ? allocations.map((a) => ({
            lHeadId: a.lHeadId, debit: a.amount, credit: 0,
            narration: `Payment: ${pmt.DocNo} — ${a.lHeadName}`,
          }))
        : mergedLinks.length > 0
        ? mergedLinks.map((l) => ({
            lHeadId: supplierId, debit: l.allocatedAmount, credit: 0, projectId: l.projectId ?? undefined,
            narration: `Payment: ${pmt.DocNo} (${l.eDocNo}) — Supplier/Creditor`,
          }))
        : [{ lHeadId: supplierId, debit: amount, credit: 0, narration: `Payment: ${narrationRef} — Supplier/Creditor` }]),
      { lHeadId: bankId,     debit: 0, credit: amount - tdsAmount, narration: `Payment: ${narrationRef} — ${bankNarration}` },
      ...(tdsAmount > 0
        ? [{ lHeadId: tdsPayableId, debit: 0, credit: tdsAmount, narration: `Payment: ${narrationRef} — TDS` }]
        : []),
    ];

    // lockNextDocNumber takes a single options object, not positional args —
    // calling it positionally (as this used to) silently failed every time,
    // leaving VoucherNo as undefined and the frontend showing "Posted as ."
    const { lockNextDocNumber, resolveDocTypeId } = require("../utils/docNumberLock");
    const dtId = await resolveDocTypeId(pool, sql, "JV").catch(() => null);
    const finalDocNo = dtId
      ? await lockNextDocNumber(pool, sql, {
          docTypeId: dtId,
          tableName: "JournalVoucher",
          docNoColumn: "JVNo",
          issuedBy: userEmail,
        }).catch(() => null)
      : null;

    await postVoucher(pool, {
      voucherNo: finalDocNo || `JV-PMT${pmtId}`,
      // The payment's own date, not the date it happened to get posted —
      // same fix as Invoice/GRN/Loan posting.
      voucherDate: pmt.PDate,
      sourceType: "PaymentPosting",
      sourceId: pmtId,
      // The company / project of the invoice when there is one; otherwise the ones the payment itself was made under (a
      // payment with no invoice - a partner payment, bank charges - used to be posted with no company or project, so it
      // dropped out of every company-wise Trial Balance).
      companyId: pmt.CompanyId ?? (Number.isFinite(parseInt(ownDims.PCompany, 10)) ? parseInt(ownDims.PCompany, 10) : null),
      projectId: pmt.ProjectId ?? (Number.isFinite(parseInt(ownDims.PProject, 10)) ? parseInt(ownDims.PProject, 10) : null),
      createdBy: userEmail,
      legs,
    });

    res.json({ jvNo: finalDocNo, message: "Posted successfully." });
  } catch (err) {
    console.error("Payment post-to-gl error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
module.exports.syncBillStatus = syncBillStatus;

