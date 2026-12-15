const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const { CrmStatus, DEAD_BOOKING_SQL, DEAD_BOOKING_STATUSES, CANCELLATION_DROPPED_SQL } = require("../constants/crmStatuses");
const { round2 } = require("../services/bookingUnits");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
router.param("bookingId", require("../services/projectScope").projectParamGuard("SELECT ProjectId FROM dbo.CrmBooking WHERE Id = @id"));
// Project access: a sale deed belongs to its booking's project.
const { projectParamGuard, projectPredicate, assertBookingAllowed } = require("../services/projectScope");
// :id is a different record on the query-payment and registry routes, so each
// is traced to its booking through its own table.
const guardDeed = projectParamGuard("SELECT b.ProjectId FROM dbo.CrmSalesDeed d JOIN dbo.CrmBooking b ON b.Id = d.BookingId WHERE d.Id = @id");
const guardQueryPayment = projectParamGuard("SELECT b.ProjectId FROM dbo.CrmQueryPayment qp JOIN dbo.CrmBooking b ON b.Id = qp.BookingId WHERE qp.Id = @id");
const guardRegistry = projectParamGuard("SELECT b.ProjectId FROM dbo.CrmRegistry r JOIN dbo.CrmBooking b ON b.Id = r.BookingId WHERE r.Id = @id");
router.param("id", (req, res, next, value) => {
  if (req.path.startsWith("/query-payment/")) return guardQueryPayment(req, res, next, value);
  if (req.path.startsWith("/registry/")) return guardRegistry(req, res, next, value);
  return guardDeed(req, res, next, value);
});
// A document or attachment id in the path (the file downloads take nothing else) is traced the same way.
const guardDeedDoc = projectParamGuard("SELECT b.ProjectId FROM dbo.CrmSalesDeedDocument x JOIN dbo.CrmSalesDeed d ON d.Id = x.SalesDeedId JOIN dbo.CrmBooking b ON b.Id = d.BookingId WHERE x.Id = @id");
const guardRegistryDoc = projectParamGuard("SELECT b.ProjectId FROM dbo.CrmRegistryDocument x JOIN dbo.CrmRegistry r ON r.Id = x.RegistryId JOIN dbo.CrmBooking b ON b.Id = r.BookingId WHERE x.Id = @id");
router.param("docId", (req, res, next, value) =>
  (req.path.startsWith("/registry/") ? guardRegistryDoc : guardDeedDoc)(req, res, next, value));
router.param("attachId", projectParamGuard("SELECT b.ProjectId FROM dbo.CrmQueryPaymentAttachments x JOIN dbo.CrmQueryPayment qp ON qp.Id = x.QueryPaymentId JOIN dbo.CrmBooking b ON b.Id = qp.BookingId WHERE x.AttachmentId = @id"));
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { validateBody } = require("../middleware/validateRequest");
const { crmSalesDeedCreateSchema } = require("../validation/crmSalesDeedSchemas");
const { crmRegistryCreateSchema } = require("../validation/crmRegistrySchemas");
const { actorId, requireUserEmail } = require("../services/saAccess");
const { getNextDocNumber } = require("../services/docNumber");
const { logCommunication } = require("../services/crmCommunicationLog");
const { requireActiveBooking, requireApprovedBooking, checkLoanProcessingCleared, maybeAutoCreateLegalMilestone, getProjectSaleGate } = require("../services/crmWorkflowGuards");
const { logCrmAudit } = require("../services/crmAudit");
const { transition: approvalTransition, recordGLPosting, canPerformCrmGatedAction, isApproverFor } = require("../services/approvalService");
const { emitNotification } = require("../services/notify");
// The customer's own phone (Customer Portal): services/pushNotifications.js CUSTOMER_EVENTS.
const { notifyBookingCustomers } = require("../services/pushNotifications");
const { postCrmSalesDeedStatutoryToGL } = require("../services/crmLedger");
const { verifyFileMatchesDeclaredType } = require("../services/fileSignature");
const { applyPagination } = require("../services/crmListPagination");
const { assertBookingProjectScope } = require("../services/assertBookingProjectScope");
const multer = require('multer');

router.use(authMiddleware);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => {
    const allowedTypes = [
      'application/pdf', 'image/jpeg', 'image/png', 'image/webp',
      'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/plain'
    ];
    if (allowedTypes.includes(file.mimetype)) cb(null, true);
    else cb(new Error(`File type ${file.mimetype} not supported`), false);
  }
});
const uploadQP = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } });

// A deed's status, worked out rather than only stored: Overdue turns on today's date. The one rule, in SQL, so the
// list can filter, count and page on it however many deeds there are; `c` names the SQL for each input (columns for a
// row, parameters for a deed not yet saved). Blank text counts as none, as it always did.
/** True when a text column holds something other than blanks (blank counts as none, as it always did). */
const has = (x) => `NULLIF(LTRIM(RTRIM(CAST(${x} AS NVARCHAR(200)))), '') IS NOT NULL`;
function deedStatusSql(c) {
  const today = "CAST(SYSDATETIME() AS DATE)";
  return `CASE
    WHEN ISNULL(${c.storedStatus}, '') = '${CrmStatus.CANCELLED}' THEN '${CrmStatus.CANCELLED}'
    WHEN ISNULL(${c.bookingStatus}, '') = '${CrmStatus.CANCELLED}' THEN '${CrmStatus.CANCELLED}'
    WHEN ${has(c.registrationNo)} THEN '${CrmStatus.REGISTERED}'
    WHEN ${has(c.executedBy)} AND ${c.registrationDeadline} IS NOT NULL AND CAST(${c.registrationDeadline} AS DATE) < ${today} THEN 'Overdue'
    WHEN ${has(c.executedBy)} THEN '${CrmStatus.EXECUTED}'
    WHEN ${c.deedDate} IS NOT NULL AND CAST(${c.deedDate} AS DATE) < ${today} THEN 'Overdue'
    ELSE '${CrmStatus.DRAFT}'
  END`;
}
const DEED_ROW_STATUS = deedStatusSql({
  storedStatus: "d.Status", bookingStatus: "b.Status", registrationNo: "d.RegistrationNo",
  executedBy: "d.ExecutedBy", deedDate: "d.DeedDate", registrationDeadline: "d.RegistrationDeadline",
});
/** The status a deed has with these values (for a save: what its row will say), by the same SQL rule. */
async function deriveDeedStatus(executor, { bookingStatus = null, registrationNo = null, executedBy = null, deedDate = null, registrationDeadline = null, storedStatus = null }) {
  const r = await executor.request()
    .input("s_st", sql.NVarChar(30), storedStatus)
    .input("s_bk", sql.NVarChar(30), bookingStatus)
    .input("s_rn", sql.NVarChar(100), registrationNo || null)
    .input("s_ex", sql.NVarChar(200), executedBy || null)
    .input("s_dd", sql.Date, deedDate || null)
    .input("s_rd", sql.Date, registrationDeadline || null)
    .query(`SELECT ${deedStatusSql({ storedStatus: "@s_st", bookingStatus: "@s_bk", registrationNo: "@s_rn", executedBy: "@s_ex", deedDate: "@s_dd", registrationDeadline: "@s_rd" })} AS S`);
  return r.recordset[0].S;
}
/** A deed row as the pages read it: Status is the worked-out one. */
const withDerivedStatus = (r) => { const { DerivedStatus, ...rest } = r; return { ...rest, Status: DerivedStatus }; };

// ── A deed's steps and what needs someone: the one place these rules live ─────
// Worked out in SQL on every deed row (list, board, insights, record), so they are counted, filtered and paged on the
// server however many deeds there are, and every screen reads the same answer. Columns: d (deed), b (booking),
// qpx / regx / docx (the APPLY blocks in DEED_SELECT), and the derived status.
const DEED_STEPS = [
  { key: "setup", done: "1 = 1", since: "d.CreatedAt" },
  { key: "legal", done: "d.LegalExecutiveId IS NOT NULL", since: "d.CreatedAt" },
  { key: "docs", done: "docx.Required > 0 AND docx.Uploaded >= docx.Required", since: "d.CreatedAt" },
  { key: "senior", done: `ISNULL(d.SeniorApprovalStatus, '') = '${CrmStatus.APPROVED}'`, since: "d.CreatedAt" },
  { key: "customer", done: `ISNULL(d.CustomerApprovalStatus, '') = '${CrmStatus.APPROVED}'`, since: "COALESCE(d.SentToCustomerAt, d.SeniorApprovedAt, d.CreatedAt)" },
  { key: "director", done: `ISNULL(d.DirectorApprovalStatus, '') = '${CrmStatus.APPROVED}'`, since: "COALESCE(d.CustomerApprovedAt, d.CreatedAt)" },
  { key: "stampDuty", done: "ISNULL(qpx.Status, '') = 'Confirmed'", since: "COALESCE(d.DirectorApprovedAt, d.CreatedAt)" },
  { key: "execution", done: `${has("d.ExecutedBy")} OR ${has("d.RegistrationNo")}`, since: "COALESCE(d.DirectorApprovedAt, d.CreatedAt)" },
  { key: "registered", done: has("d.RegistrationNo"), since: "COALESCE(d.UpdatedAt, d.CreatedAt)" },
];
// The step it is on: the first not done, in order (9 = every step done).
const DEED_STEP_INDEX = `CASE ${DEED_STEPS.map((st, i) => `WHEN NOT (${st.done}) THEN ${i}`).join(" ")} ELSE ${DEED_STEPS.length} END`;
const DEED_STEP_SINCE = `CASE ${DEED_STEPS.map((st, i) => `WHEN NOT (${st.done}) THEN ${st.since}`).join(" ")} ELSE NULL END`;
const LIVE = `ISNULL(d.Status, '') <> '${CrmStatus.CANCELLED}' AND ISNULL(b.Status, '') <> '${CrmStatus.CANCELLED}'`;
// What needs someone now, from what is recorded only (no day limits).
const DEED_ALERTS = {
  overdue: `(${DEED_ROW_STATUS}) = 'Overdue'`,
  recheck: `${LIVE} AND ISNULL(d.CustomerApprovalStatus, '') = 'RecheckRequested'`,
  noLegal: `${LIVE} AND d.LegalExecutiveId IS NULL AND NOT (${has("d.ExecutedBy")})`,
  toSend: `${LIVE} AND ISNULL(d.SeniorApprovalStatus, '') = '${CrmStatus.APPROVED}' AND d.SentToCustomerAt IS NULL`,
  director: `${LIVE} AND ISNULL(d.CustomerApprovalStatus, '') = '${CrmStatus.APPROVED}' AND ISNULL(d.DirectorApprovalStatus, '') = '${CrmStatus.PENDING}'`,
  stampDuty: `${LIVE} AND ISNULL(d.DirectorApprovalStatus, '') = '${CrmStatus.APPROVED}' AND ISNULL(qpx.Status, '') <> 'Confirmed' AND NOT (${has("d.ExecutedBy")})`,
  toRegister: `${LIVE} AND ${has("d.ExecutedBy")} AND NOT (${has("d.RegistrationNo")})`,
};
const bit = (cond) => `CAST(CASE WHEN ${cond} THEN 1 ELSE 0 END AS INT)`;

const DEED_SELECT = `
  SELECT d.*, ${DEED_ROW_STATUS} AS DerivedStatus, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo,
         COALESCE(bn.ProjectName, b.ProjectName) AS ProjectName, b.ApplicationId,
         b.TotalValue AS BookingValue, b.Status AS BookingStatus, a.ApplicantName, a.Mobile,
         le.name AS LegalExecutiveName,
         -- Where each deed stands (fees, registry, papers).
         qpx.Status AS ListQpStatus, regx.Status AS ListRegistryStatus,
         docx.Required AS MandatoryDocCount, docx.Uploaded AS MandatoryUploadedCount,
         -- Its steps and what needs someone (DEED_STEPS / DEED_ALERTS above).
         ${DEED_STEPS.map((st) => `${bit(st.done)} AS D_${st.key}`).join(", ")},
         ${DEED_STEP_INDEX} AS StepIndex,
         CASE WHEN ${LIVE} AND NOT (${has("d.RegistrationNo")}) THEN DATEDIFF(day, ${DEED_STEP_SINCE}, SYSDATETIME()) ELSE NULL END AS DaysAtStep,
         ${Object.entries(DEED_ALERTS).map(([k, cond]) => `${bit(cond)} AS A_${k}`).join(", ")}
  FROM dbo.CrmSalesDeed d
  JOIN dbo.CrmBooking b ON b.Id = d.BookingId
  JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
  LEFT JOIN dbo.Users le ON le.id = d.LegalExecutiveId
  OUTER APPLY (SELECT TOP 1 qp.Status FROM dbo.CrmQueryPayment qp WHERE qp.BookingId = d.BookingId ORDER BY qp.Id DESC) qpx
  OUTER APPLY (SELECT TOP 1 r.Status FROM dbo.CrmRegistry r WHERE r.BookingId = d.BookingId
               ORDER BY CASE WHEN r.Status = 'Cancelled' THEN 1 ELSE 0 END, r.Id DESC) regx
  OUTER APPLY (SELECT COUNT(*) AS Required, SUM(CASE WHEN x.FileBase64 IS NOT NULL THEN 1 ELSE 0 END) AS Uploaded
               FROM dbo.CrmSalesDeedDocument x WHERE x.SalesDeedId = d.Id AND x.IsMandatory = 1) docx
`;


async function deedDocumentProgress(pool, deedId) {
  const result = await pool.request().input('id', sql.Int, deedId).query(`
    SELECT COUNT(*) AS Required, SUM(CASE WHEN FileBase64 IS NOT NULL THEN 1 ELSE 0 END) AS Uploaded
    FROM dbo.CrmSalesDeedDocument WHERE SalesDeedId = @id AND IsMandatory = 1
  `);
  const row = result.recordset[0] || { Required: 0, Uploaded: 0 };
  const required = Number(row.Required) || 0;
  const uploaded = Number(row.Uploaded) || 0;
  const percent = required > 0 ? Math.round((uploaded / required) * 100) : 0;
  return { required, uploaded, percent };
}

// Stricter than deedDocumentProgress() above — that one gates Senior Approval
// on documents merely being UPLOADED (mirrors Agreement's own senior-approval
// gate). This one gates actual Execution: every mandatory document must have
// been reviewed and marked Verified by staff, not just present. A file
// sitting unreviewed is not the same fact as someone having actually checked
// it against the original.
async function deedMandatoryDocsVerified(pool, deedId) {
  const result = await pool.request().input('id', sql.Int, deedId).query(`
    SELECT COUNT(*) AS Required, SUM(CASE WHEN Status = 'Verified' THEN 1 ELSE 0 END) AS Verified
    FROM dbo.CrmSalesDeedDocument WHERE SalesDeedId = @id AND IsMandatory = 1
  `);
  const row = result.recordset[0] || { Required: 0, Verified: 0 };
  const required = Number(row.Required) || 0;
  const verified = Number(row.Verified) || 0;
  return { required, verified, allVerified: required > 0 && verified === required };
}

// The three-stage approval chain (Senior → Customer → Director) this module
// already builds correctly, but until now nothing actually required it
// before a deed could be marked Executed via PUT /:id below — the chain ran
// in parallel with reality, not as a gate on it. This is the single
// precondition function Execution must pass; mirrors the combined check in
// crmAgreements.js's PUT /:id/mark-executed.
async function assertDeedReadyForExecution(pool, deedId) {
  const row = await pool.request().input('id', sql.Int, deedId).query(`
    SELECT SeniorApprovalStatus, CustomerApprovalStatus, DirectorApprovalStatus FROM dbo.CrmSalesDeed WHERE Id = @id
  `);
  if (!row.recordset.length) return "Sale deed not found";
  const d = row.recordset[0];
  const missing = [];
  if (d.SeniorApprovalStatus !== 'Approved') missing.push(`Senior Approval (currently ${d.SeniorApprovalStatus || 'not requested'})`);
  if (d.CustomerApprovalStatus !== 'Approved') missing.push(`Customer Approval (currently ${d.CustomerApprovalStatus || 'not sent'})`);
  if (d.DirectorApprovalStatus !== 'Approved') missing.push(`Director Approval (currently ${d.DirectorApprovalStatus || 'not requested'})`);
  if (missing.length) return `Cannot record execution — still pending: ${missing.join(', ')}`;
  // The deed is signed on paid stamp paper: the booking's stamp duty payment for this deed must be confirmed first.
  const qp = await pool.request().input('id', sql.Int, deedId).query(`
    SELECT TOP 1 qp.Status FROM dbo.CrmQueryPayment qp JOIN dbo.CrmSalesDeed d ON d.BookingId = qp.BookingId
    WHERE d.Id = @id AND (qp.SalesDeedId = d.Id OR qp.SalesDeedId IS NULL)
  `);
  if (qp.recordset[0]?.Status !== 'Confirmed') {
    return `Cannot record execution — the stamp duty payment is not confirmed yet (currently ${qp.recordset[0]?.Status || 'not started'})`;
  }

  const docs = await deedMandatoryDocsVerified(pool, deedId);
  if (!docs.allVerified) {
    return docs.required === 0
      ? "Cannot record execution — no mandatory documents have been requested yet"
      : `Cannot record execution — ${docs.verified}/${docs.required} mandatory documents verified (all must be reviewed and Verified, not just uploaded)`;
  }
  return null;
}

// `dbConn` lets a caller pass an in-flight transaction (tx.request() has the
// same shape as pool.request() in mssql) so this write commits atomically
// with whatever else that transaction is doing, instead of on its own
// separate connection.
async function logDeedApprovalHistory(deedId, action, remarks, actorIdVal, actorType = 'Staff', dbConn = null) {
  const pool = dbConn || getPool();
  await pool.request()
    .input('did', sql.Int, deedId)
    .input('act', sql.NVarChar(40), action)
    .input('rem', sql.NVarChar(sql.MAX), remarks || null)
    .input('atype', sql.NVarChar(20), actorType)
    .input('aid', sql.Int, actorIdVal)
    .query(`INSERT INTO dbo.CrmSalesDeedApprovalLog (SalesDeedId, Action, Remarks, ActorType, ActorId, CreatedAt)
            VALUES (@did, @act, @rem, @atype, @aid, SYSDATETIME())`);
}

// Uploading the Sales Deed's documents is a legal/registration act tied to
// an official government record — it must come from the specific Legal
// Executive assigned to THIS deed (PUT /:id/assign-legal), not just anyone
// holding generic crm-sales-deed "edit" rights. Mirrors the ownership-gate
// pattern in crmCustomerBankDetails.js's requireAssignedOrApprover: an
// approver-tier role (or the legal department head) still overrides, the
// same as a locked KYC record.
async function requireAssignedLegalOrApprover(req, res, pool, deedId) {
  // Besides the assigned legal executive, who may upload is set in Approval
  // Setup ("crm-sales-deed-docs").
  if (await isApproverFor("crm-sales-deed-docs", actorId(req), req.user?.role)) return true;

  const row = await pool.request().input("id", sql.Int, deedId)
    .query("SELECT LegalExecutiveId FROM dbo.CrmSalesDeed WHERE Id = @id");
  if (!row.recordset.length) {
    res.status(404).json({ error: "Sale deed not found" });
    return false;
  }
  const legalExecutiveId = row.recordset[0].LegalExecutiveId;
  const actor = actorId(req);
  if (legalExecutiveId != null && actor != null && legalExecutiveId === actor) return true;

  res.status(403).json({
    error: legalExecutiveId == null
      ? "No Legal Executive is assigned to this deed yet — assign one before uploading documents"
      : "This deed is locked to its assigned Legal Executive — only they (or Legal/admin) can upload documents or submit it",
  });
  return false;
}

async function getDeedBookingLockReason(pool, deedId) {
  const result = await pool.request().input('id', sql.Int, deedId).query(`
    SELECT d.Status AS DeedStatus, b.Status AS BookingStatus, b.IsActive AS BookingIsActive
    FROM dbo.CrmSalesDeed d
    JOIN dbo.CrmBooking b ON b.Id = d.BookingId
    WHERE d.Id = @id
  `);
  if (!result.recordset.length) return null;
  const row = result.recordset[0];
  // Cancelled is final: the booking's work goes on in a new deed, never this one.
  if (row.DeedStatus === CrmStatus.CANCELLED) return "the sale deed is cancelled";
  if (row.BookingIsActive === false || ['Cancelled', 'Rejected'].includes(row.BookingStatus)) {
    return `the underlying booking is ${row.BookingStatus || 'inactive'}`;
  }
  if (row.BookingStatus !== 'Approved') {
    return `the underlying booking is not yet Approved (current status: ${row.BookingStatus})`;
  }
  return null;
}

// 1. GET /eligible-bookings
router.get("/eligible-bookings", requirePageRight("crm-sales-deed", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const scope = req.projectScope ? projectPredicate(req.projectScope, "b.ProjectId") : "";
    const result = await pool.request().query(`
      SELECT b.Id, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName,
             ag.Status AS AgreementStatus, ag.AgreementNo,
             proj.entity_type AS ProjectType, proj.status AS ProjectStatus, hov.Status AS HandoverStatus
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
      LEFT JOIN dbo.enterprise proj ON proj.id = b.ProjectId AND proj.business_type = 'P'
      OUTER APPLY (
        SELECT TOP 1 Status, AgreementNo
        FROM dbo.CrmAgreement WHERE BookingId = b.Id ORDER BY CreatedAt DESC
      ) ag
      OUTER APPLY (
        SELECT TOP 1 Status FROM dbo.CrmHandover WHERE BookingId = b.Id ORDER BY CreatedAt DESC
      ) hov
      WHERE b.IsActive = 1
        AND b.Status NOT IN ${DEAD_BOOKING_SQL}
        ${scope}
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmSalesDeed WHERE BookingId = b.Id AND ISNULL(Status, '') <> 'Cancelled')
        AND ag.Status = 'Registered'${projectPredicate(req.projectScope, "b.ProjectId")}
        -- A parking-only booking has no Sale Deed.
        AND ISNULL(b.IsParkingOnly, 0) = 0
        AND (b.ProjectId IS NULL OR proj.entity_type IS NULL
             OR proj.entity_type <> 'UnderConstruction'
             OR proj.status = 'Completed'
             OR hov.Status = 'Completed')
      ORDER BY b.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-sales-deed] eligible-bookings error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 2. GET /
// The list's sortable columns: sortKey → a column of the list row (x).
const DEED_SORT = {
  CreatedAt: "x.CreatedAt",
  DeedNo: "x.DeedNo",
  ApplicantName: "x.ApplicantName",
  BookingNo: "x.BookingNo",
  DeedDate: "x.DeedDate",
  RegistrationDeadline: "x.RegistrationDeadline",
  RegistrationDate: "x.RegistrationDate",
  DeedValue: "x.DeedValue",
  StampDuty: "x.StampDuty",
  Status: "x.DerivedStatus",
  LegalExecutiveName: "x.LegalExecutiveName",
};
const DEED_ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The deeds the user may see under the list's search and filters (not its status tab): the row set (alias x) and a
 *  request maker carrying its inputs. Shared by the list, the insights and the board, so they always agree. */
function deedScope(req, pool) {
    const { search } = req.query;
    const companyId = req.query.companyId ? parseInt(req.query.companyId, 10) : null;
    const projectId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
    const blockId = req.query.blockId ? parseInt(req.query.blockId, 10) : null;
    const inputs = [];
    const conds = [];
    if (req.projectScope) conds.push(projectPredicate(req.projectScope, "b.ProjectId", "").trim());
    if (companyId) { inputs.push(["companyId", sql.Int, companyId]); conds.push("b.CompanyId = @companyId"); }
    if (projectId) { inputs.push(["projectId", sql.Int, projectId]); conds.push("b.ProjectId = @projectId"); }
    if (blockId) { inputs.push(["blockId", sql.Int, blockId]); conds.push("b.BlockId = @blockId"); }
    if (search) {
      inputs.push(["search", sql.NVarChar(200), `%${search}%`]);
      conds.push("(a.ApplicantName LIKE @search OR d.DeedNo LIKE @search OR b.BookingNo LIKE @search)");
    }
    // Requested between two deed dates, either end optional.
    if (DEED_ISO_DATE.test(req.query.dateFrom || "")) { inputs.push(["dateFrom", sql.Date, req.query.dateFrom]); conds.push("d.DeedDate >= @dateFrom"); }
    if (DEED_ISO_DATE.test(req.query.dateTo || "")) { inputs.push(["dateTo", sql.Date, req.query.dateTo]); conds.push("d.DeedDate < DATEADD(day, 1, @dateTo)"); }
    const where = conds.length ? "WHERE " + conds.join(" AND ") : "";
    const newReq = () => { const r = pool.request(); for (const [n, t, v] of inputs) r.input(n, t, v); return r; };
    return { newReq, ROWS: `(${DEED_SELECT} LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId ${where}) x` };
}

router.get("/", requirePageRight("crm-sales-deed", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { status } = req.query;
    // The status is worked out in SQL (DEED_ROW_STATUS), so the filter, the counts, the order and the paging all run
    // on the server.
    const { newReq, ROWS: SCOPE } = deedScope(req, pool);
    // "Needs action" narrows the whole list (its tabs too) to the deeds with that alert.
    const alert = Object.hasOwn(DEED_ALERTS, req.query.alert) ? req.query.alert : null;
    const ROWS = alert ? `(SELECT x.* FROM ${SCOPE} WHERE x.A_${alert} = 1) x` : SCOPE;
    const statusWhere = status ? "WHERE x.DerivedStatus = @st" : "";
    const sortCol = Object.hasOwn(DEED_SORT, req.query.sortKey) ? DEED_SORT[req.query.sortKey] : DEED_SORT.CreatedAt;
    const dir = req.query.sortDir === "asc" ? "ASC" : "DESC";
    const ORDER = `ORDER BY ${sortCol} ${dir}, x.Id DESC`;

    if (!req.query.page) {
      const r0 = newReq(); if (status) r0.input("st", sql.NVarChar(30), status);
      const all = await r0.query(`SELECT x.* FROM ${ROWS} ${statusWhere} ${ORDER}`);
      return res.json(all.recordset.map(withDerivedStatus));
    }

    const { page, pageSize, offset } = applyPagination(req);
    const pageReq = newReq().input("offset", sql.Int, offset).input("pageSize", sql.Int, pageSize);
    if (status) pageReq.input("st", sql.NVarChar(30), status);
    const [pageRes, countRes] = await Promise.all([
      pageReq.query(`SELECT x.* FROM ${ROWS} ${statusWhere} ${ORDER} OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`),
      newReq().query(`SELECT x.DerivedStatus AS Status, COUNT(*) AS n FROM ${ROWS} GROUP BY x.DerivedStatus`),
    ]);
    const statusCounts = Object.fromEntries(countRes.recordset.map((r) => [r.Status, r.n]));
    const total = status ? (statusCounts[status] || 0) : Object.values(statusCounts).reduce((n, c) => n + c, 0);
    res.json({ rows: pageRes.recordset.map(withDerivedStatus), total, page, pageSize, statusCounts });
  } catch (e) {
    console.error("[crm-sales-deed] GET error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /insights — the dashboard over every deed under the list's search and filters, counted on the server: deeds by
// step, what needs action, the legal executives' load, this month, the registration deadlines and the money.
const OPEN = `x.DerivedStatus NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.REGISTERED}')`;
router.get("/insights", requirePageRight("crm-sales-deed", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { newReq, ROWS } = deedScope(req, pool);
    const TODAY = "CAST(SYSDATETIME() AS DATE)";
    // the week's last day (Sunday), whatever the server's first day of the week is
    const WEEK_END = `DATEADD(day, 6 - ((DATEPART(weekday, ${TODAY}) + @@DATEFIRST - 2) % 7), ${TODAY})`;
    const MONTH_END = `EOMONTH(${TODAY})`;
    const inMonth = (col) => `${col} >= DATEFROMPARTS(YEAR(${TODAY}), MONTH(${TODAY}), 1) AND CAST(${col} AS DATE) <= ${MONTH_END}`;
    const DL = "CAST(x.RegistrationDeadline AS DATE)";
    const stepSums = DEED_STEPS.map((_, i) => `SUM(CASE WHEN ${OPEN} AND x.StepIndex = ${i} THEN 1 ELSE 0 END) AS S_${i}`).join(", ");
    const alertSums = Object.keys(DEED_ALERTS).map((k) => `SUM(x.A_${k}) AS A_${k}`).join(", ");
    const live = `x.DerivedStatus <> '${CrmStatus.CANCELLED}'`;
    const [sumRes, loadRes, dueRes, longRes] = await Promise.all([
      newReq().query(`
        SELECT COUNT(*) AS Total,
               SUM(CASE WHEN x.DerivedStatus = '${CrmStatus.REGISTERED}' THEN 1 ELSE 0 END) AS Registered,
               SUM(CASE WHEN ${OPEN} THEN 1 ELSE 0 END) AS OpenCount,
               AVG(CASE WHEN ${OPEN} THEN CAST(x.DaysAtStep AS FLOAT) END) AS AvgDays,
               ${stepSums}, ${alertSums},
               SUM(CASE WHEN ${inMonth("x.CreatedAt")} THEN 1 ELSE 0 END) AS MadeThisMonth,
               SUM(CASE WHEN x.DeedDate IS NOT NULL AND ${inMonth("x.DeedDate")} THEN 1 ELSE 0 END) AS DeedDatesThisMonth,
               SUM(CASE WHEN x.RegistrationDate IS NOT NULL AND ${inMonth("x.RegistrationDate")} THEN 1 ELSE 0 END) AS RegisteredThisMonth,
               SUM(CASE WHEN ${OPEN} AND x.RegistrationDeadline IS NOT NULL AND ${DL} < ${TODAY} THEN 1 ELSE 0 END) AS DueOverdue,
               SUM(CASE WHEN ${OPEN} AND x.RegistrationDeadline IS NOT NULL AND ${DL} >= ${TODAY} AND ${DL} <= ${WEEK_END} THEN 1 ELSE 0 END) AS DueThisWeek,
               SUM(CASE WHEN ${OPEN} AND x.RegistrationDeadline IS NOT NULL AND ${DL} > ${WEEK_END} AND ${DL} <= ${MONTH_END} THEN 1 ELSE 0 END) AS DueThisMonth,
               SUM(CASE WHEN ${OPEN} AND x.RegistrationDeadline IS NOT NULL AND ${DL} > ${MONTH_END} THEN 1 ELSE 0 END) AS DueLater,
               SUM(CASE WHEN ${OPEN} AND x.RegistrationDeadline IS NULL THEN 1 ELSE 0 END) AS DueNotSet,
               SUM(CASE WHEN ${live} THEN ISNULL(x.DeedValue, 0) ELSE 0 END) AS DeedValue,
               SUM(CASE WHEN ${live} THEN ISNULL(x.StampDuty, 0) ELSE 0 END) AS StampDuty,
               SUM(CASE WHEN ${live} THEN ISNULL(x.RegistrationFee, 0) ELSE 0 END) AS RegistrationFee,
               SUM(CASE WHEN ${live} THEN ISNULL(x.StampDutyCredit, 0) ELSE 0 END) AS StampDutyCredit
        FROM ${ROWS}`),
      newReq().query(`
        SELECT ISNULL(x.LegalExecutiveName, '') AS Name, COUNT(*) AS OpenCount, MAX(x.DaysAtStep) AS OldestDays
        FROM ${ROWS} WHERE ${OPEN} GROUP BY ISNULL(x.LegalExecutiveName, '') ORDER BY COUNT(*) DESC`),
      newReq().query(`
        SELECT TOP 8 x.Id, x.DeedNo, x.ApplicantName, x.RegistrationDeadline, x.DerivedStatus AS Status
        FROM ${ROWS} WHERE ${OPEN} AND x.RegistrationDeadline IS NOT NULL ORDER BY x.RegistrationDeadline ASC, x.Id`),
      newReq().query(`
        SELECT TOP 5 x.Id, x.DeedNo, x.ApplicantName, x.StepIndex, x.DaysAtStep
        FROM ${ROWS} WHERE ${OPEN} AND x.DaysAtStep IS NOT NULL ORDER BY x.DaysAtStep DESC, x.Id`),
    ]);
    const m = sumRes.recordset[0] || {};
    const n = (v) => Number(v) || 0;
    res.json({
      total: n(m.Total), registered: n(m.Registered), open: n(m.OpenCount),
      avgDaysAtStep: m.AvgDays == null ? null : Math.round(m.AvgDays),
      byStep: DEED_STEPS.map((_, i) => n(m[`S_${i}`])),
      alerts: Object.fromEntries(Object.keys(DEED_ALERTS).map((k) => [k, n(m[`A_${k}`])])),
      thisMonth: { made: n(m.MadeThisMonth), deedDates: n(m.DeedDatesThisMonth), registered: n(m.RegisteredThisMonth) },
      deadlines: { overdue: n(m.DueOverdue), thisWeek: n(m.DueThisWeek), thisMonth: n(m.DueThisMonth), later: n(m.DueLater), notSet: n(m.DueNotSet), upcoming: dueRes.recordset },
      money: {
        deedValue: round2(n(m.DeedValue)), stampDuty: round2(n(m.StampDuty)), registrationFee: round2(n(m.RegistrationFee)),
        stampDutyCredit: round2(n(m.StampDutyCredit)),
        // what the buyer pays the government: stamp duty and fee, less the AFS stamp duty already paid
        netPayable: round2(n(m.StampDuty) + n(m.RegistrationFee) - n(m.StampDutyCredit)),
      },
      workload: loadRes.recordset.map((r) => ({ name: r.Name || null, open: n(r.OpenCount), oldestDays: r.OldestDays })),
      longest: longRes.recordset,
    });
  } catch (e) {
    console.error("[crm-sales-deed] GET /insights error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /board?limit= — every open deed placed on the step it is on, longest waiting first: each column brings its count
// and its first `limit` cards, so the board stays light however many deeds there are.
router.get("/board", requirePageRight("crm-sales-deed", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { newReq, ROWS } = deedScope(req, pool);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 30));
    const [cardRes, countRes] = await Promise.all([
      newReq().input("limit", sql.Int, limit).query(`
        SELECT y.* FROM (
          SELECT x.Id, x.DeedNo, x.ApplicantName, x.BookingId, x.ApplicationId, x.BookingNo, x.UnitNo, x.ProjectName,
                 x.LegalExecutiveName, x.StepIndex, x.DaysAtStep, x.RegistrationDeadline, x.DerivedStatus AS Status,
                 x.MandatoryDocCount, x.MandatoryUploadedCount, ${Object.keys(DEED_ALERTS).map((k) => `x.A_${k}`).join(", ")},
                 ROW_NUMBER() OVER (PARTITION BY x.StepIndex ORDER BY x.DaysAtStep DESC, x.Id) AS Rn
          FROM ${ROWS} WHERE ${OPEN}
        ) y WHERE y.Rn <= @limit ORDER BY y.StepIndex, y.Rn`),
      newReq().query(`SELECT x.StepIndex, COUNT(*) AS n FROM ${ROWS} WHERE ${OPEN} GROUP BY x.StepIndex`),
    ]);
    const counts = Object.fromEntries(countRes.recordset.map((r) => [r.StepIndex, r.n]));
    res.json({
      limit,
      columns: DEED_STEPS.map((st, i) => ({ index: i, key: st.key, count: counts[i] || 0, cards: cardRes.recordset.filter((c) => c.StepIndex === i) })),
    });
  } catch (e) {
    console.error("[crm-sales-deed] GET /board error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /booking/:bookingId/deed — the booking's current deed (a live one before a cancelled one), or null.

router.get("/booking/:bookingId/deed", requirePageRight("crm-sales-deed", "view"), async (req, res) => {
  try {
    const bookingId = parseId(req.params.bookingId);
    if (bookingId === null) return res.status(400).json({ error: "Invalid bookingId" });
    const r = await getPool().request().input("bid", sql.Int, bookingId).query(`
      SELECT TOP 1 Id FROM dbo.CrmSalesDeed WHERE BookingId = @bid
      ORDER BY CASE WHEN ISNULL(Status, '') = 'Cancelled' THEN 1 ELSE 0 END, CreatedAt DESC
    `);
    res.json(r.recordset[0] || null);
  } catch (e) {
    console.error("[crm-sales-deed] GET /booking/:id/deed error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 3. GET /booking/:bookingId/context
router.get("/booking/:bookingId/context", requirePageRight("crm-sales-deed", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = parseId(req.params.bookingId);
    if (bookingId === null) return res.status(400).json({ error: "Invalid bookingId" });

    const booking = await pool.request().input("bid", sql.Int, bookingId).query(`
      SELECT b.Id, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo,
             b.Status AS BookingStatus, b.FinancingType, a.ApplicantName, a.Mobile,
             ISNULL(b.GrandTotal, b.TotalValue) AS GrandTotal
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
      WHERE b.Id = @bid
    `);
    if (!booking.recordset.length) return res.status(404).json({ error: "Booking not found" });

    const agreement = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT TOP 1 Id, AgreementNo, Status, AfsStampDuty, AfsRegistrationFee FROM dbo.CrmAgreement WHERE BookingId = @bid ORDER BY CreatedAt DESC");

    const loanDetail = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT BankName, LoanAccountNo, LoanAmount, SanctionStatus FROM dbo.CrmLoanDetail WHERE BookingId = @bid");

    const loanBlockReason = await checkLoanProcessingCleared(pool, bookingId);

    const existingDeed = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT Id, DeedNo FROM dbo.CrmSalesDeed WHERE BookingId = @bid AND ISNULL(Status, '') <> 'Cancelled'");

    const queryPayment = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT TOP 1 Id AS QPId, QPNo, Status AS QPStatus, ConfirmedAmount FROM dbo.CrmQueryPayment WHERE BookingId = @bid");

    const registry = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT TOP 1 Id AS RegistryId, RegNo, Status AS RegistryStatus, ScheduledDate FROM dbo.CrmRegistry WHERE BookingId = @bid ORDER BY CASE WHEN Status = 'Cancelled' THEN 1 ELSE 0 END, Id DESC");

    const gate = await getProjectSaleGate(pool, bookingId);

    const handover = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT TOP 1 Status FROM dbo.CrmHandover WHERE BookingId = @bid ORDER BY CreatedAt DESC");

    const qp = queryPayment.recordset[0] || null;
    const reg = registry.recordset[0] || null;
    res.json({
      booking: booking.recordset[0],
      agreement: agreement.recordset[0] || null,
      loanDetail: loanDetail.recordset[0] || null,
      loanBlockReason,
      existingDeed: existingDeed.recordset[0] || null,
      registryStatus: reg?.RegistryStatus || null,
      registryNo: reg?.RegNo || null,
      registryScheduledDate: reg?.ScheduledDate || null,
      queryPaymentStatus: qp?.QPStatus || null,
      queryPaymentNo: qp?.QPNo || null,
      queryPaymentConfirmedAmount: qp?.ConfirmedAmount || null,
      handoverStatus: handover.recordset[0]?.Status || null,
      projectType: gate.projectType,
      projectStatus: gate.projectStatus,
      requiresHandoverBeforeDeed: gate.requiresHandoverBeforeDeed,
    });
  } catch (e) {
    console.error("[crm-sales-deed] context error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// ── Registry sub-resource ───────────────────────────────────────────────────
// Registry tracks the ACT of registering the deed at the Sub-Registrar
// Office — appointment, attendance, the registration particulars once it
// actually happens, supporting documents (receipt/challan, stamped copy),
// and a full audit trail. Physically merged into this router (moved from
// the former crmRegistry.js / GET,POST,PUT /api/crm/registry/*) so Sale Deed
// and Registry are one API surface backing one page — every route body,
// SQL query, transaction and permission/approval gate below is unchanged
// from crmRegistry.js, only the mount path moved (now /registry/* under
// /api/crm/sales-deed instead of its own /api/crm/registry router). The
// underlying CrmRegistry table, its FKs, GL postings and the "crm-registry"
// page-right/approval-gate keys are untouched so the other backend modules
// that read them (crmBookings, crmMutation, crmLegalMilestones,
// crmAgreements, crmAfsRegistry, crmDashboard, crmPortal) keep working as-is.
const REG_SELECT = `
  SELECT r.*, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName, a.Mobile,
         sd.DeedNo, sd.DeedValue, sd.StampDuty AS DeedStampDuty, sd.RegistrationFee AS DeedRegistrationFee,
         qp.QPNo, qp.ConfirmedAmount AS QPConfirmedAmount, qp.Status AS QPStatus
  FROM dbo.CrmRegistry r
  JOIN dbo.CrmBooking b ON b.Id = r.BookingId
  JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
  LEFT JOIN dbo.CrmSalesDeed sd ON sd.Id = r.SalesDeedId
  OUTER APPLY (SELECT TOP 1 QPNo, ConfirmedAmount, Status FROM dbo.CrmQueryPayment WHERE BookingId = r.BookingId ORDER BY CreatedAt DESC) qp
`;

const REG_MANDATORY_DOC_TEMPLATE = [
  { type: "ExecutedDeed",     label: "Original Executed Sale Deed" },
  { type: "IdentityProofs",   label: "Identity Proofs — Buyer & Seller (PAN/Aadhaar)" },
  { type: "RegistrationReceipt", label: "Registration Receipt / Challan" },
];

async function logRegistryHistory(registryId, action, remarks, actorIdVal, actorType = 'Staff', executor = null) {
  const pool = executor || getPool();
  await pool.request()
    .input('rid', sql.Int, registryId)
    .input('act', sql.NVarChar(40), action)
    .input('rem', sql.NVarChar(sql.MAX), remarks || null)
    .input('atype', sql.NVarChar(20), actorType)
    .input('aid', sql.Int, actorIdVal)
    .query(`INSERT INTO dbo.CrmRegistryLog (RegistryId, Action, Remarks, ActorType, ActorId, CreatedAt)
            VALUES (@rid, @act, @rem, @atype, @aid, SYSDATETIME())`);
}

router.get("/registry", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { status, search } = req.query;
    const companyId = req.query.companyId ? parseInt(req.query.companyId, 10) : null;
    const projectId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
    const blockId = req.query.blockId ? parseInt(req.query.blockId, 10) : null;
    const req0 = pool.request();
    const where = [];
    if (req.projectScope) where.push(projectPredicate(req.projectScope, "b.ProjectId", "").trim());
    if (status) { req0.input("st", sql.NVarChar(20), status); where.push("r.Status = @st"); }
    if (companyId) { req0.input("companyId", sql.Int, companyId); where.push("b.CompanyId = @companyId"); }
    if (projectId) { req0.input("projectId", sql.Int, projectId); where.push("b.ProjectId = @projectId"); }
    if (blockId) { req0.input("blockId", sql.Int, blockId); where.push("b.BlockId = @blockId"); }
    if (search) {
      req0.input("search", sql.NVarChar(200), `%${search}%`);
      where.push("(a.ApplicantName LIKE @search OR b.BookingNo LIKE @search)");
    }
    const whereClause = where.length ? "WHERE " + where.join(" AND ") : "";
    const SELECT_WITH_BLOCK = `${REG_SELECT} LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId`;

    if (!req.query.page) {
      const result = await req0.query(`${SELECT_WITH_BLOCK} ${whereClause} ORDER BY r.CreatedAt DESC`);
      return res.json(result.recordset);
    }

    const { page, pageSize, offset } = applyPagination(req);
    req0.input("offset", sql.Int, offset);
    req0.input("pageSize", sql.Int, pageSize);
    const [result, countResult] = await Promise.all([
      req0.query(`${SELECT_WITH_BLOCK} ${whereClause} ORDER BY r.CreatedAt DESC OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`),
      (() => {
        const countReq = pool.request()
          .input("st2", sql.NVarChar(20), status || null)
          .input("companyId2", sql.Int, companyId)
          .input("projectId2", sql.Int, projectId)
          .input("blockId2", sql.Int, blockId)
          .input("search2", sql.NVarChar(200), search ? `%${search}%` : null);
        let scopeClause = "";
        if (req.projectScope) scopeClause = require("../services/projectScope").projectPredicate(req.projectScope, "b.ProjectId");
        return countReq.query(`
          SELECT COUNT(*) AS total
          FROM dbo.CrmRegistry r
          JOIN dbo.CrmBooking b ON b.Id = r.BookingId
          JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
          LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId
          WHERE (@st2 IS NULL OR r.Status = @st2)
            AND (@companyId2 IS NULL OR b.CompanyId = @companyId2)
            AND (@projectId2 IS NULL OR b.ProjectId = @projectId2)
            AND (@blockId2 IS NULL OR b.BlockId = @blockId2)
            AND (@search2 IS NULL OR (a.ApplicantName LIKE @search2 OR b.BookingNo LIKE @search2))
            ${scopeClause}
        `);
      })(),
    ]);
    res.json({ rows: result.recordset, total: countResult.recordset[0].total, page, pageSize });
  } catch (e) {
    console.error("[crm-sales-deed/registry] GET error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

router.get("/registry/booking/:bookingId", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = parseId(req.params.bookingId);
    if (bookingId === null) return res.status(400).json({ error: "Invalid bookingId" });
    const result = await pool.request().input("bid", sql.Int, bookingId)
      .query(`${REG_SELECT} WHERE r.BookingId = @bid ORDER BY CASE WHEN r.Status = 'Cancelled' THEN 1 ELSE 0 END, r.Id DESC`);
    // the current registry: a live / completed one before a cancelled one (migration 573)
    res.json(result.recordset[0] || null);
  } catch (e) {
    console.error("[crm-sales-deed/registry] GET /booking/:id error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /registry/eligible-bookings — bookings whose Query Payment is Confirmed
// and don't have a Registry tracker yet.
router.get("/registry/eligible-bookings", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const scope = req.projectScope ? projectPredicate(req.projectScope, "b.ProjectId") : "";
    const result = await pool.request().query(`
      SELECT b.Id, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName,
             qp.QPNo, sd.DeedNo
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
      JOIN dbo.CrmQueryPayment qp ON qp.BookingId = b.Id AND qp.Status = 'Confirmed'
      LEFT JOIN dbo.CrmSalesDeed sd ON sd.Id = qp.SalesDeedId
      WHERE b.Status <> 'Cancelled'
        ${scope}
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmRegistry WHERE BookingId = b.Id AND Status <> 'Cancelled')
      ORDER BY b.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-sales-deed/registry] eligible-bookings error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /registry/:id — full detail: the tracker row, its documents and its history.
router.get("/registry/:id", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const [regRes, docRes, logRes] = await Promise.all([
      pool.request().input('id', sql.Int, id).query(`${REG_SELECT} WHERE r.Id = @id`),
      pool.request().input('id', sql.Int, id).query(`
        SELECT x.Id, x.DocumentType, x.Label, x.IsMandatory, x.Status, x.FileName, x.MimeType, x.FileSize,
               x.UploadedAt, x.UploadedByType, x.Remarks, x.CreatedAt,
               CASE WHEN x.Status IN ('Verified', 'Rejected') THEN rv.name END AS ReviewedByName,
               CASE WHEN x.Status IN ('Verified', 'Rejected') THEN x.UpdatedAt END AS ReviewedAt,
               CASE WHEN x.FileBase64 IS NOT NULL THEN 1 ELSE 0 END AS HasFile
        FROM dbo.CrmRegistryDocument x LEFT JOIN dbo.Users rv ON rv.id = x.UpdatedBy
        WHERE x.RegistryId = @id ORDER BY x.CreatedAt
      `),
      pool.request().input('id', sql.Int, id).query(`
        SELECT l.*, u.name AS ActorName
        FROM dbo.CrmRegistryLog l
        LEFT JOIN dbo.Users u ON u.id = l.ActorId
        WHERE l.RegistryId = @id ORDER BY l.CreatedAt DESC
      `),
    ]);
    if (!regRes.recordset[0]) return res.status(404).json({ error: "Registry not found" });
    res.json({ registry: regRes.recordset[0], documents: docRes.recordset, history: logRes.recordset });
  } catch (e) {
    console.error("[crm-sales-deed/registry] GET /:id error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST /registry — start Registry tracking for a booking. Gated on Query
// Payment being Confirmed — the customer must have actually paid the
// government before the deed can go to the Sub-Registrar Office.
router.post("/registry", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "create"), validateBody(crmRegistryCreateSchema), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    if (!b.BookingId) return res.status(400).json({ error: "BookingId is required" });
    const bookingId = parseInt(b.BookingId, 10);
    if (!(await assertBookingAllowed(req, res, bookingId))) return;

    const allowed = await assertBookingProjectScope(req, res, bookingId);
    if (allowed === false) return;

    const activeErr = await requireActiveBooking(pool, bookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    const qp = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT Id, Status, SalesDeedId FROM dbo.CrmQueryPayment WHERE BookingId = @bid");
    if (!qp.recordset.length || qp.recordset[0].Status !== "Confirmed") {
      return res.status(400).json({ error: "The Deed Registry needs the Deed Registration Fees confirmed first: the customer must pay the government before the deed is registered" });
    }

    const deed = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT TOP 1 Id FROM dbo.CrmSalesDeed WHERE BookingId = @bid AND ISNULL(Status, '') <> 'Cancelled' ORDER BY CreatedAt DESC");
    const salesDeedId = deed.recordset[0]?.Id != null ? deed.recordset[0].Id : null;
    if (salesDeedId == null) {
      return res.status(400).json({ error: "A live Sale Deed is required before starting its Registry" });
    }
    if (Number(qp.recordset[0].SalesDeedId) !== Number(salesDeedId)) {
      return res.status(409).json({ error: "The confirmed payment belongs to a different deed; refresh the query payment for the current Sale Deed" });
    }

    // The Sale Deed almost certainly already has its own executed copy on
    // file (verified, during the Sale Deed workflow) — Registry re-asking
    // staff to upload the exact same PDF a second time is duplicate work.
    // Pull it across directly when it exists, verified, so Registry starts
    // with real synced data instead of another blank request.
    let syncedExecutedDeed = null;

    const regNo = await getNextDocNumber(pool, "REG", "REG");
    // The registry and its mandatory-document checklist are saved together:
    // a registry left with no checklist rows passed the completion check
    // ("all mandatory documents verified" with none required) and could be
    // completed without the registration receipt.
    const tx = pool.transaction();
    await tx.begin();
    let registryId;
    try {
    const booking = (await tx.request().input("bid", sql.Int, bookingId).query(`
      SELECT Id, Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
    `)).recordset[0];
    if (!booking || !booking.IsActive || DEAD_BOOKING_STATUSES.includes(booking.Status)) {
      throw Object.assign(new Error("Cannot start Registry because the booking is no longer active"), { status: 409 });
    }
    const currentDeed = (await tx.request().input("did", sql.Int, salesDeedId).input("bid", sql.Int, bookingId).query(`
      SELECT Id, Status, DirectorApprovalStatus, StampDuty, RegistrationFee, StampDutyCredit FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK)
      WHERE Id = @did AND BookingId = @bid
    `)).recordset[0];
    if (!currentDeed || currentDeed.Status === CrmStatus.CANCELLED || currentDeed.DirectorApprovalStatus !== CrmStatus.APPROVED) {
      throw Object.assign(new Error("The approved live Sale Deed changed; reload before starting Registry"), { status: 409 });
    }
    const currentPayment = (await tx.request().input("qpid", sql.Int, qp.recordset[0].Id).input("bid", sql.Int, bookingId).query(`
      SELECT Status, SalesDeedId, ConfirmedAmount FROM dbo.CrmQueryPayment WITH (UPDLOCK, HOLDLOCK)
      WHERE Id = @qpid AND BookingId = @bid
    `)).recordset[0];
    if (!currentPayment || currentPayment.Status !== "Confirmed" || Number(currentPayment.SalesDeedId) !== Number(currentDeed.Id)) {
      throw Object.assign(new Error("The confirmed payment no longer matches the live Sale Deed"), { status: 409 });
    }
    const requiredAmount = Number(currentDeed.StampDuty || 0) + Number(currentDeed.RegistrationFee || 0) - Number(currentDeed.StampDutyCredit || 0);
    if (!Number.isFinite(requiredAmount) || requiredAmount <= 0 || Number(currentPayment.ConfirmedAmount || 0) + 0.009 < requiredAmount) {
      throw Object.assign(new Error("The confirmed payment does not cover the current Sale Deed's net payable amount; update and reconfirm the payment first"), { status: 400 });
    }
    const executedDoc = (await tx.request().input("sdid", sql.Int, currentDeed.Id).query(`
      SELECT TOP 1 FileName, MimeType, FileSize, FileBase64
      FROM dbo.CrmSalesDeedDocument WITH (UPDLOCK, HOLDLOCK)
      WHERE SalesDeedId = @sdid AND DocumentType = 'ExecutedDeed' AND Status = 'Verified' AND FileBase64 IS NOT NULL
      ORDER BY UpdatedAt DESC
    `)).recordset[0];
    syncedExecutedDeed = executedDoc || null;
    const result = await tx.request()
      .input("no",   sql.NVarChar(30), regNo)
      .input("bid",  sql.Int, bookingId)
      .input("sdid", sql.Int, currentDeed.Id)
      .input("cb",   sql.Int, actorId(req))
      .query(`
        INSERT INTO dbo.CrmRegistry (RegNo, BookingId, SalesDeedId, Status, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@no, @bid, @sdid, 'Pending', @cb, SYSDATETIME())
      `);
    registryId = result.recordset[0].Id;

    // Seed the full realistic mandatory-document checklist up front. ExecutedDeed
    // is inserted pre-filled and pre-verified when it was already synced above.
    for (const doc of REG_MANDATORY_DOC_TEMPLATE) {
      const synced = doc.type === 'ExecutedDeed' ? syncedExecutedDeed : null;
      await tx.request()
        .input('rid', sql.Int, registryId)
        .input('dt', sql.NVarChar(50), doc.type)
        .input('lbl', sql.NVarChar(255), doc.label)
        .input('cb', sql.Int, actorId(req))
        .input('st', sql.NVarChar(30), synced ? 'Verified' : 'Requested')
        .input('fn', sql.NVarChar(255), synced?.FileName || null)
        .input('mt', sql.NVarChar(100), synced?.MimeType || null)
        .input('fs', sql.Int, synced?.FileSize || null)
        .input('b64', sql.NVarChar(sql.MAX), synced?.FileBase64 || null)
        .input('rem', sql.NVarChar(sql.MAX), synced ? 'Synced automatically from the Sale Deed\'s verified executed copy.' : null)
        .query(`
          INSERT INTO dbo.CrmRegistryDocument
            (RegistryId, DocumentType, Label, IsMandatory, Status, FileName, MimeType, FileSize, FileBase64,
             UploadedByType, UploadedAt, RequestedBy, RequestedAt, Remarks, CreatedBy, CreatedAt)
          VALUES (@rid, @dt, @lbl, 1, @st, @fn, @mt, @fs, @b64,
             CASE WHEN @b64 IS NOT NULL THEN 'System' ELSE NULL END, CASE WHEN @b64 IS NOT NULL THEN SYSDATETIME() ELSE NULL END,
             @cb, SYSDATETIME(), @rem, @cb, SYSDATETIME())
        `);
    }

    await logRegistryHistory(registryId, 'Started', syncedExecutedDeed ? 'Executed Deed copy synced automatically from the Sale Deed.' : null, actorId(req), 'Staff', tx);
    await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw txErr;
    }

    res.status(201).json({ success: true, id: registryId, RegNo: regNo });
  } catch (e) {
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique"))
      return res.status(409).json({ error: "This booking already has a registry in progress or completed — a new one can be started only after cancelling it" });
    console.error("[crm-sales-deed/registry] POST error:", e.message);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /registry/:id/schedule — record (or set for the first time) the
// appointment date at the Sub-Registrar Office.
router.put("/registry/:id/schedule", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body;
    if (!b.ScheduledDate) return res.status(400).json({ error: "ScheduledDate is required" });

    const cur = await pool.request().input("id", sql.Int, id).query("SELECT BookingId, Status FROM dbo.CrmRegistry WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Registry not found" });
    if (["Completed", "Cancelled"].includes(cur.recordset[0].Status)) return res.status(400).json({ error: `Cannot schedule — registry is already ${cur.recordset[0].Status}` });
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    if (!b.AppointmentOffice?.trim()) return res.status(400).json({ error: "The Sub-Registrar Office is required to schedule an appointment" });

    const tx = pool.transaction();
    await tx.begin();
    try {
      const booking = (await tx.request().input("bid", sql.Int, cur.recordset[0].BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || DEAD_BOOKING_STATUSES.includes(booking.Status)) {
        throw Object.assign(new Error("Cannot schedule because the booking is no longer active"), { status: 409 });
      }
      const registry = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status FROM dbo.CrmRegistry WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!registry || ["Completed", "Cancelled"].includes(registry.Status)) {
        throw Object.assign(new Error("Registry is already completed or cancelled"), { status: 409 });
      }
      const scheduled = await tx.request()
        .input("id", sql.Int, id).input("dt", sql.Date, b.ScheduledDate)
        .input("tm", sql.NVarChar(20), b.AppointmentTime || null)
        .input("off", sql.NVarChar(255), b.AppointmentOffice.trim())
        .input("rem", sql.NVarChar(sql.MAX), b.Remarks || null).input("ub", sql.Int, actorId(req))
        .query(`UPDATE dbo.CrmRegistry SET Status = 'Scheduled', ScheduledDate = @dt, AppointmentTime = @tm,
          AppointmentOffice = @off, Remarks = ISNULL(@rem, Remarks), UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @id AND Status NOT IN ('Completed', 'Cancelled')`);
      if (!scheduled.rowsAffected?.some((count) => count > 0)) throw Object.assign(new Error("The registry status changed; reload before scheduling"), { status: 409 });
      await logRegistryHistory(id, 'Scheduled', b.Remarks || `Appointment set for ${b.ScheduledDate}${b.AppointmentTime ? ` at ${b.AppointmentTime}` : ''} — ${b.AppointmentOffice.trim()}`, actorId(req), 'Staff', tx);
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-sales-deed/registry] PUT /:id/schedule error:", e.message);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /registry/:id/reschedule
router.put("/registry/:id/reschedule", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body;
    if (!b.ScheduledDate) return res.status(400).json({ error: "New ScheduledDate is required" });
    if (!b.Reason?.trim()) return res.status(400).json({ error: "A reason for rescheduling is required" });

    const cur = await pool.request().input("id", sql.Int, id).query("SELECT BookingId, Status, ScheduledDate FROM dbo.CrmRegistry WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Registry not found" });
    if (cur.recordset[0].Status !== "Scheduled") return res.status(400).json({ error: "Only a Scheduled appointment can be rescheduled" });
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    const tx = pool.transaction();
    await tx.begin();
    try {
      const booking = (await tx.request().input("bid", sql.Int, cur.recordset[0].BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || DEAD_BOOKING_STATUSES.includes(booking.Status)) {
        throw Object.assign(new Error("Cannot reschedule because the booking is no longer active"), { status: 409 });
      }
      const registry = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status, ScheduledDate FROM dbo.CrmRegistry WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!registry || registry.Status !== "Scheduled") {
        throw Object.assign(new Error("Only a Scheduled appointment can be rescheduled"), { status: 409 });
      }
      const oldDate = registry.ScheduledDate ? String(registry.ScheduledDate).slice(0, 10) : "unscheduled";
      const rescheduled = await tx.request()
        .input("id", sql.Int, id).input("dt", sql.Date, b.ScheduledDate)
        .input("tm", sql.NVarChar(20), b.AppointmentTime || null)
        .input("off", sql.NVarChar(255), b.AppointmentOffice || null).input("ub", sql.Int, actorId(req))
        .query(`UPDATE dbo.CrmRegistry SET ScheduledDate = @dt, AppointmentTime = ISNULL(@tm, AppointmentTime),
          AppointmentOffice = ISNULL(@off, AppointmentOffice), RescheduleCount = RescheduleCount + 1,
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME() WHERE Id = @id AND Status = 'Scheduled'`);
      if (!rescheduled.rowsAffected?.some((count) => count > 0)) throw Object.assign(new Error("The registry status changed; reload before rescheduling"), { status: 409 });
      await logRegistryHistory(id, 'Rescheduled', `${b.Reason.trim()} (moved from ${oldDate} to ${b.ScheduledDate})`, actorId(req), 'Staff', tx);
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-sales-deed/registry] PUT /:id/reschedule error:", e.message);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /registry/:id/complete — the deed has actually been registered at the
// office. Captures the real registration particulars here and mirrors
// RegistrationNo/BookNo/PartNo/SubRegistrarOffice/RegistrationDate onto
// CrmSalesDeed, which is what unlocks the Sale Deed's own "Registered" step.
router.put("/registry/:id/complete", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body;
    if (!b.RegistrationNo?.trim()) return res.status(400).json({ error: "Registration No. is required" });
    if (typeof b.BuyerAttended !== "boolean" || typeof b.SellerAttended !== "boolean") {
      return res.status(400).json({ error: "BuyerAttended and SellerAttended must be booleans" });
    }
    if (b.BuyerAttended !== true || b.SellerAttended !== true) {
      return res.status(400).json({ error: "Both buyer and seller/builder representative attendance must be confirmed before completing" });
    }
    if (!b.WitnessNames?.trim()) return res.status(400).json({ error: "Witness names are required — the Registration Act requires two identifying witnesses" });

    const cur = await pool.request().input("id", sql.Int, id).query("SELECT BookingId, SalesDeedId, Status FROM dbo.CrmRegistry WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Registry not found" });
    if (cur.recordset[0].Status === "Completed") return res.status(400).json({ error: "Already completed" });
    if (cur.recordset[0].Status !== "Scheduled") {
      return res.status(400).json({ error: "Registry must be Scheduled (appointment date recorded) before it can be marked Completed" });
    }
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    if (!(await canPerformCrmGatedAction("crm-registry-complete", actorId(req), req.user?.role)))
      return res.status(403).json({ error: "You are not authorised to complete a registry — requires Legal Head or CRM Administrator" });

    const completedDate = b.CompletedDate || new Date().toISOString().slice(0, 10);
    const regDate = b.RegistrationDate || completedDate;

    // Terminal, one-way transition that also mirrors onto CrmSalesDeed and
    // writes history + communication log — wrapped so a failure partway
    // through can never leave the Registry Completed while the linked Sale
    // Deed still shows unregistered, or vice versa.
    const tx = pool.transaction();
    await tx.begin();
    try {
      const booking = (await tx.request().input("bid", sql.Int, cur.recordset[0].BookingId).query(`
        SELECT Id, Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || DEAD_BOOKING_STATUSES.includes(booking.Status)) {
        throw Object.assign(new Error("Cannot complete registry because the booking is no longer active"), { status: 409 });
      }
      const pendingCancellation = (await tx.request().input("bid", sql.Int, booking.Id).query(`
        SELECT TOP 1 CancellationNo FROM dbo.CrmCancellation
        WHERE BookingId = @bid AND Status NOT IN ${CANCELLATION_DROPPED_SQL}
      `)).recordset[0];
      if (pendingCancellation) {
        throw Object.assign(new Error(`Cannot complete registry while cancellation ${pendingCancellation.CancellationNo} is open; resolve it first.`), { status: 409 });
      }
      const currentRegistry = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status FROM dbo.CrmRegistry WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!currentRegistry || currentRegistry.Status !== "Scheduled") {
        throw Object.assign(new Error("Registry is no longer scheduled; reload before completing it."), { status: 409 });
      }
      // Recheck and lock the mandatory checklist in the completion transaction.
      // Reviews cannot invalidate it between this gate and the terminal update.
      const docs = await tx.request().input("id", sql.Int, id).query(`
        SELECT COUNT(*) AS Required, SUM(CASE WHEN Status = 'Verified' THEN 1 ELSE 0 END) AS Verified
        FROM dbo.CrmRegistryDocument WITH (UPDLOCK, HOLDLOCK)
        WHERE RegistryId = @id AND IsMandatory = 1
      `);
      const { Required, Verified } = docs.recordset[0];
      if (Number(Required) === 0 || Number(Verified) < Number(Required)) {
        throw Object.assign(new Error(`${Verified || 0}/${Required} mandatory documents verified — the registration receipt must be uploaded and verified before completing`), { status: 400 });
      }
      const completed = await tx.request()
        .input("id", sql.Int, id)
        .input("dt", sql.Date, completedDate)
        .input("regno", sql.NVarChar(100), b.RegistrationNo.trim())
        .input("bookno", sql.NVarChar(100), b.BookNo || null)
        .input("partno", sql.NVarChar(100), b.PartNo || null)
        .input("sro", sql.NVarChar(255), b.SubRegistrarOffice || null)
        .input("regdt", sql.Date, regDate)
        .input("wit", sql.NVarChar(500), b.WitnessNames.trim())
        .input("rem", sql.NVarChar(sql.MAX), b.Remarks || null)
        .input("ub", sql.Int, actorId(req))
        .query(`
          UPDATE dbo.CrmRegistry SET
            Status = 'Completed', CompletedDate = @dt,
            RegistrationNo = @regno, BookNo = @bookno, PartNo = @partno,
            SubRegistrarOffice = @sro, RegistrationDate = @regdt,
            WitnessNames = @wit, BuyerAttended = 1, SellerAttended = 1,
            Remarks = ISNULL(@rem, Remarks), UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @id
        `);
      if (!completed.rowsAffected?.some((count) => count > 0)) {
        throw Object.assign(new Error("The registry changed while completing; reload and try again"), { status: 409 });
      }

      if (cur.recordset[0].SalesDeedId != null) {
        await tx.request()
          .input("id", sql.Int, cur.recordset[0].SalesDeedId)
          .input("regno", sql.NVarChar(100), b.RegistrationNo.trim())
          .input("bookno", sql.NVarChar(100), b.BookNo || null)
          .input("partno", sql.NVarChar(100), b.PartNo || null)
          .input("sro", sql.NVarChar(255), b.SubRegistrarOffice || null)
          .input("regdt", sql.Date, regDate)
          .query(`
            UPDATE dbo.CrmSalesDeed SET
              RegistrationNo = ISNULL(RegistrationNo, @regno),
              BookNo = ISNULL(BookNo, @bookno),
              PartNo = ISNULL(PartNo, @partno),
              SubRegistrarOffice = ISNULL(SubRegistrarOffice, @sro),
              RegistrationDate = ISNULL(RegistrationDate, @regdt),
              Status = 'Registered'
            WHERE Id = @id
          `);
        // No .catch here: a failure must roll the registry back with it (it
        // used to be swallowed, committing a Completed registry over a sale
        // deed still unregistered).
      }

      await logRegistryHistory(id, 'Completed', `Reg No. ${b.RegistrationNo.trim()}${b.SubRegistrarOffice ? ` at ${b.SubRegistrarOffice}` : ''}`, actorId(req), 'Staff', tx);

      await logCommunication(tx, {
        bookingId: cur.recordset[0].BookingId, direction: "Outbound",
        subject: "Deed registered at Sub-Registrar Office",
        summary: `Registry completed — Reg No. ${b.RegistrationNo.trim()}.`,
        createdBy: actorId(req),
      });

      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }

    // The deed is Registered now: post its stamp duty / registration fee to
    // the ledger. This used to run only from the deed's own edit route, which
    // never fires once the registry has set the registration number — so
    // deeds registered here got no statutory posting. Idempotent; never fatal.
    if (cur.recordset[0].SalesDeedId != null) {
      const who = req.user?.name || req.user?.email || "system";
      try {
        const outcome = await postCrmSalesDeedStatutoryToGL(pool, cur.recordset[0].SalesDeedId, who);
        await recordGLPosting("crm-sales-deed", cur.recordset[0].SalesDeedId, outcome, who);
      } catch (glErr) {
        console.error("[crm-sales-deed/registry] statutory GL posting failed:", glErr.message);
        await recordGLPosting("crm-sales-deed", cur.recordset[0].SalesDeedId, { failed: true, reason: glErr.message }, who).catch(() => {});
      }
    }

    res.json({ success: true });
  } catch (e) {
    console.error("[crm-sales-deed/registry] PUT /:id/complete error:", e.message);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /registry/:id/cancel
router.put("/registry/:id/cancel", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const reason = req.body?.Reason;
    if (!reason?.trim()) return res.status(400).json({ error: "A reason is required to cancel" });

    const cur = await pool.request().input("id", sql.Int, id).query("SELECT Status FROM dbo.CrmRegistry WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Registry not found" });
    if (["Completed", "Cancelled"].includes(cur.recordset[0].Status)) {
      return res.status(400).json({ error: `Cannot cancel a registry that is already ${cur.recordset[0].Status}` });
    }
    if (!(await canPerformCrmGatedAction("crm-registry-cancel", actorId(req), req.user?.role)))
      return res.status(403).json({ error: "You are not authorised to cancel a registry" });

    const tx = pool.transaction();
    await tx.begin();
    try {
      const cancelled = await tx.request()
        .input("id", sql.Int, id)
        .input("rea", sql.NVarChar(sql.MAX), reason.trim())
        .input("ub", sql.Int, actorId(req))
        .query(`
          UPDATE dbo.CrmRegistry SET Status = 'Cancelled', CancelledReason = @rea, CancelledAt = SYSDATETIME(),
            CancelledBy = @ub, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @id AND Status NOT IN ('Completed', 'Cancelled')
        `);
      if (!cancelled.rowsAffected?.some((count) => count > 0)) {
        throw Object.assign(new Error("The registry status changed; reload before cancelling"), { status: 409 });
      }
      await logRegistryHistory(id, 'Cancelled', reason.trim(), actorId(req), 'Staff', tx);
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-sales-deed/registry] PUT /:id/cancel error:", e.message);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST /registry/:id/documents/upload
router.post("/registry/:id/documents/upload", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "edit"), upload.array('files'), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const { DocumentType = 'Other', Label, IsMandatory = 0, Remarks } = req.body;

    for (const file of req.files || []) {
      const sigErr = verifyFileMatchesDeclaredType(file);
      if (sigErr) return res.status(400).json({ error: `${file.originalname}: ${sigErr}` });
    }

    const tx = pool.transaction();
    await tx.begin();
    try {
      const ref = (await tx.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmRegistry WHERE Id = @id")).recordset[0];
      if (!ref) throw Object.assign(new Error("Registry not found"), { status: 404 });
      const booking = (await tx.request().input("bid", sql.Int, ref.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || DEAD_BOOKING_STATUSES.includes(booking.Status)) {
        throw Object.assign(new Error("Cannot modify documents because the booking is no longer active"), { status: 409 });
      }
      const reg = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status FROM dbo.CrmRegistry WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!reg || ["Completed", "Cancelled"].includes(reg.Status)) {
        throw Object.assign(new Error("Cannot modify documents for a completed or cancelled registry"), { status: 409 });
      }
      for (const file of req.files || []) {
      const b64 = file.buffer.toString('base64');
      const reqCheck = await tx.request()
        .input("rid", sql.Int, id)
        .input("dt", sql.NVarChar(50), DocumentType)
        .query("SELECT TOP 1 Id FROM dbo.CrmRegistryDocument WITH (UPDLOCK, HOLDLOCK) WHERE RegistryId = @rid AND DocumentType = @dt AND Status IN ('Requested', 'Rejected') AND IsMandatory = 1 ORDER BY CreatedAt ASC");

      if (reqCheck.recordset.length > 0) {
        const uploaded = await tx.request()
          .input("docid", sql.Int, reqCheck.recordset[0].Id)
          .input("rid", sql.Int, id)
          .input("b64", sql.NVarChar(sql.MAX), b64)
          .input("fn", sql.NVarChar(255), file.originalname)
          .input("mt", sql.NVarChar(100), file.mimetype)
          .input("fs", sql.Int, file.size)
          .input("rem", sql.NVarChar(sql.MAX), Remarks || null)
          .input("ub", sql.Int, actorId(req))
          .query(`
            UPDATE dbo.CrmRegistryDocument SET
              FileBase64 = @b64, FileName = @fn, MimeType = @mt, FileSize = @fs,
              Status = 'Uploaded', UploadedByType = 'Staff', UploadedAt = SYSDATETIME(),
              Remarks = ISNULL(@rem, Remarks), UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
            WHERE Id = @docid AND RegistryId = @rid AND EXISTS (
              SELECT 1 FROM dbo.CrmRegistry r WHERE r.Id = @rid AND r.Status NOT IN ('Completed', 'Cancelled')
            )
          `);
        if (!uploaded.rowsAffected?.some((count) => count > 0)) {
          throw Object.assign(new Error("The registry has changed; reload before uploading documents"), { status: 409 });
        }
      } else {
        const inserted = await tx.request()
          .input("rid", sql.Int, id)
          .input("dt", sql.NVarChar(50), DocumentType)
          .input("lbl", sql.NVarChar(255), Label || file.originalname)
          .input("ism", sql.Bit, parseInt(IsMandatory, 10) || 0)
          .input("fn", sql.NVarChar(255), file.originalname)
          .input("mt", sql.NVarChar(100), file.mimetype)
          .input("fs", sql.Int, file.size)
          .input("b64", sql.NVarChar(sql.MAX), b64)
          .input("rem", sql.NVarChar(sql.MAX), Remarks || null)
          .input("cb", sql.Int, actorId(req))
          .query(`
            INSERT INTO dbo.CrmRegistryDocument
              (RegistryId, DocumentType, Label, IsMandatory, Status, FileName, MimeType, FileSize, FileBase64,
               UploadedByType, UploadedAt, Remarks, CreatedBy, CreatedAt)
            SELECT @rid, @dt, @lbl, @ism, 'Uploaded', @fn, @mt, @fs, @b64,
               'Staff', SYSDATETIME(), @rem, @cb, SYSDATETIME()
            WHERE EXISTS (SELECT 1 FROM dbo.CrmRegistry r WHERE r.Id = @rid AND r.Status NOT IN ('Completed', 'Cancelled'))
          `);
        if (!inserted.rowsAffected?.some((count) => count > 0)) {
          throw Object.assign(new Error("The registry has changed; reload before uploading documents"), { status: 409 });
        }
      }
    }
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-sales-deed/registry] documents/upload error:", e.message);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST /registry/:id/documents/request
router.post("/registry/:id/documents/request", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const { DocumentType, Label, IsMandatory = true } = req.body;
    if (!DocumentType?.trim()) return res.status(400).json({ error: "DocumentType is required" });
    if (typeof IsMandatory !== "boolean") return res.status(400).json({ error: "IsMandatory must be a boolean" });

    const tx = pool.transaction();
    await tx.begin();
    try {
      const ref = (await tx.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmRegistry WHERE Id = @id")).recordset[0];
      if (!ref) throw Object.assign(new Error("Registry not found"), { status: 404 });
      const booking = (await tx.request().input("bid", sql.Int, ref.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || DEAD_BOOKING_STATUSES.includes(booking.Status)) {
        throw Object.assign(new Error("Cannot request documents because the booking is no longer active"), { status: 409 });
      }
      const reg = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status FROM dbo.CrmRegistry WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!reg || ["Completed", "Cancelled"].includes(reg.Status)) {
        throw Object.assign(new Error("Cannot request documents for a completed or cancelled registry"), { status: 409 });
      }
      const dup = await tx.request().input("rid", sql.Int, id).input("dt", sql.NVarChar(50), DocumentType.trim())
        .query("SELECT TOP 1 Id FROM dbo.CrmRegistryDocument WITH (UPDLOCK, HOLDLOCK) WHERE RegistryId = @rid AND DocumentType = @dt AND Status IN ('Requested', 'Uploaded')");
      if (dup.recordset.length) throw Object.assign(new Error(`A ${DocumentType} request is already open`), { status: 409 });
      const inserted = await tx.request()
        .input('rid', sql.Int, id).input('dt', sql.NVarChar(50), DocumentType.trim())
        .input('lbl', sql.NVarChar(255), Label?.trim() || DocumentType.trim())
        .input('ism', sql.Bit, IsMandatory ? 1 : 0).input('cb', sql.Int, actorId(req))
        .query(`INSERT INTO dbo.CrmRegistryDocument
          (RegistryId, DocumentType, Label, IsMandatory, Status, RequestedBy, RequestedAt, CreatedBy, CreatedAt)
          SELECT @rid, @dt, @lbl, @ism, 'Requested', @cb, SYSDATETIME(), @cb, SYSDATETIME()
          WHERE EXISTS (SELECT 1 FROM dbo.CrmRegistry r WHERE r.Id = @rid AND r.Status NOT IN ('Completed', 'Cancelled'))`);
      if (!inserted.rowsAffected?.some((count) => count > 0)) throw Object.assign(new Error("The registry has changed; reload before requesting documents"), { status: 409 });
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /registry/:id/documents/:docId — review a document (Verify/Reject).
router.put("/registry/:id/documents/:docId", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const registryId = parseId(req.params.id);
    if (registryId === null) return res.status(400).json({ error: "Invalid registry id" });
    const docId = parseId(req.params.docId);
    if (docId === null) return res.status(400).json({ error: "Invalid docId" });
    const { Status, Remarks } = req.body;

    if (Status !== undefined && !["Verified", "Rejected"].includes(Status)) {
      return res.status(400).json({ error: "Status must be Verified or Rejected" });
    }
    if (Status === "Rejected" && !Remarks?.trim()) {
      return res.status(400).json({ error: "Remarks are required when rejecting a document" });
    }

    const tx = pool.transaction();
    await tx.begin();
    try {
      const ref = (await tx.request().input("rid", sql.Int, registryId).query("SELECT BookingId FROM dbo.CrmRegistry WHERE Id = @rid")).recordset[0];
      if (!ref) throw Object.assign(new Error("Registry not found"), { status: 404 });
      const booking = (await tx.request().input("bid", sql.Int, ref.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || DEAD_BOOKING_STATUSES.includes(booking.Status)) {
        throw Object.assign(new Error("Cannot review documents because the booking is no longer active"), { status: 409 });
      }
      const registry = (await tx.request().input("rid", sql.Int, registryId).query(`
        SELECT Status FROM dbo.CrmRegistry WITH (UPDLOCK, HOLDLOCK) WHERE Id = @rid
      `)).recordset[0];
      if (!registry || ["Completed", "Cancelled"].includes(registry.Status)) {
        throw Object.assign(new Error("Cannot modify documents for a completed or cancelled registry"), { status: 409 });
      }
      const current = (await tx.request().input("docid", sql.Int, docId).input("rid", sql.Int, registryId).query(`
        SELECT FileBase64 FROM dbo.CrmRegistryDocument WITH (UPDLOCK, HOLDLOCK)
        WHERE Id = @docid AND RegistryId = @rid
      `)).recordset[0];
      if (!current) throw Object.assign(new Error("Registry document not found"), { status: 404 });
      if (Status === "Verified" && !current.FileBase64) {
        throw Object.assign(new Error("Upload the file before verifying this document."), { status: 400 });
      }
      const reviewed = await tx.request()
        .input("docid", sql.Int, docId).input("rid", sql.Int, registryId)
        .input("st", sql.NVarChar(30), Status).input("rem", sql.NVarChar(sql.MAX), Remarks)
        .input("ub", sql.Int, actorId(req))
        .query(`UPDATE dbo.CrmRegistryDocument
          SET Status = ISNULL(@st, Status), Remarks = ISNULL(@rem, Remarks), UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @docid AND RegistryId = @rid AND (ISNULL(@st, '') <> 'Verified' OR FileBase64 IS NOT NULL)
            AND EXISTS (SELECT 1 FROM dbo.CrmRegistry r WHERE r.Id = @rid AND r.Status NOT IN ('Completed', 'Cancelled'))`);
      if (!reviewed.rowsAffected?.some((count) => count > 0)) throw Object.assign(new Error("The registry or document changed; reload and try again"), { status: 409 });
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /registry/documents/file/:docId
router.get("/registry/documents/file/:docId", requireAnyPageRight(["crm-registry", "crm-sales-deed"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const doc = await pool.request().input("docid", sql.Int, parseInt(req.params.docId, 10)).query(`
      SELECT FileName, MimeType, FileBase64 FROM dbo.CrmRegistryDocument WHERE Id = @docid
    `);
    if (!doc.recordset.length || !doc.recordset[0].FileBase64) return res.status(404).send("File not found");
    const row = doc.recordset[0];
    const buffer = Buffer.from(row.FileBase64, 'base64');
    res.setHeader('Content-Type', row.MimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${row.FileName || 'document'}"`);
    res.send(buffer);
  } catch (e) {
    res.status(500).send(e.message);
  }
});
// ── End Registry sub-resource ───────────────────────────────────────────────

// ── Query Payment sub-resource ──────────────────────────────────────────────
// Query Payment tracks whether the stamp duty / registration fee amount has
// been communicated to the customer and, later, whether they've actually
// paid it to the government — a prerequisite for Registry above. Physically
// merged into this router (moved from the former crmQueryPayment.js /
// /api/crm/query-payment/*), mounted at /query-payment/*. Route bodies are
// unchanged from crmQueryPayment.js — only the mount path moved — so the
// "crm-query-payment" page-right/approval-gate keys and the CrmQueryPayment
// table (read by crmBookings, crmPortal, crmLegalMilestones, approvalService)
// stay untouched.
const MAX_QP_FILE_BYTES = 4 * 1024 * 1024;

// Files arrive as base64 in the JSON body (not multipart) for /info and
// /confirm — decoded here back into the exact bytes the client staged.
function decodeBase64QPFile(f, label) {
  if (!f || !f.base64 || !f.fileName) throw new Error(`${label}: fileName and base64 are required`);
  const buffer = Buffer.from(f.base64, "base64");
  if (!buffer.length) throw new Error(`${label}: file is empty`);
  if (buffer.length > MAX_QP_FILE_BYTES) throw new Error(`${label}: ${f.fileName} is too large (max ${(MAX_QP_FILE_BYTES / 1024 / 1024).toFixed(0)}MB)`);
  const mimeType = f.mimeType || "application/octet-stream";
  const sigErr = verifyFileMatchesDeclaredType({ buffer, mimetype: mimeType });
  if (sigErr) throw new Error(`${label}: ${sigErr}`);
  return { fileName: f.fileName, mimeType, buffer };
}

// Amount is never stored on this table — it's read live from the Sales
// Deed's own StampDuty + RegistrationFee fields, which stay the single
// source of truth for what the deed actually costs to register.
const QP_SELECT = `
  SELECT qp.*, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName, a.Mobile,
         sd.DeedNo, sd.StampDuty, sd.RegistrationFee, sd.StampDutyCredit,
         ISNULL(sd.StampDuty, 0) + ISNULL(sd.RegistrationFee, 0) AS GrossAmount,
         ISNULL(sd.StampDuty, 0) + ISNULL(sd.RegistrationFee, 0) - ISNULL(sd.StampDutyCredit, 0) AS RequiredAmount
  FROM dbo.CrmQueryPayment qp
  JOIN dbo.CrmBooking b ON b.Id = qp.BookingId
  JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
  LEFT JOIN dbo.CrmSalesDeed sd ON sd.Id = qp.SalesDeedId
`;

router.get("/query-payment", requireAnyPageRight(["crm-query-payment", "crm-sales-deed"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { status } = req.query;
    const companyId = req.query.companyId ? parseInt(req.query.companyId, 10) : null;
    const projectId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
    const blockId = req.query.blockId ? parseInt(req.query.blockId, 10) : null;
    const req0 = pool.request();
    const where = [];
    if (req.projectScope) where.push(projectPredicate(req.projectScope, "b.ProjectId", "").trim());
    if (status) { req0.input("st", sql.NVarChar(20), status); where.push("qp.Status = @st"); }
    if (companyId) { req0.input("companyId", sql.Int, companyId); where.push("b.CompanyId = @companyId"); }
    if (projectId) { req0.input("projectId", sql.Int, projectId); where.push("b.ProjectId = @projectId"); }
    if (blockId) { req0.input("blockId", sql.Int, blockId); where.push("b.BlockId = @blockId"); }
    const result = await req0.query(`${QP_SELECT} LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY qp.CreatedAt DESC`);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-sales-deed/query-payment] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.get("/query-payment/booking/:bookingId", requireAnyPageRight(["crm-query-payment", "crm-sales-deed"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = parseId(req.params.bookingId);
    if (bookingId === null) return res.status(400).json({ error: "Invalid bookingId" });
    const result = await pool.request().input("bid", sql.Int, bookingId)
      .query(`${QP_SELECT} WHERE qp.BookingId = @bid`);
    res.json(result.recordset[0] || null);
  } catch (e) {
    console.error("[crm-sales-deed/query-payment] GET /booking/:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /query-payment/eligible-bookings — MUST be registered before
// GET /query-payment/:id (Express matches in registration order).
router.get("/query-payment/eligible-bookings", requireAnyPageRight(["crm-query-payment", "crm-sales-deed"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const scope = req.projectScope ? projectPredicate(req.projectScope, "b.ProjectId") : "";
    const result = await pool.request().query(`
      SELECT b.Id, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName,
             sd.DeedNo, sd.Id AS SalesDeedId
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
      JOIN dbo.CrmSalesDeed sd ON sd.BookingId = b.Id AND sd.DirectorApprovalStatus = 'Approved'
      WHERE b.Status <> 'Cancelled'
        ${scope}
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmQueryPayment WHERE BookingId = b.Id)
      ORDER BY b.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-sales-deed/query-payment] eligible-bookings error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.get("/query-payment/:id", requireAnyPageRight(["crm-query-payment", "crm-sales-deed"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const result = await pool.request().input("id", sql.Int, id).query(`${QP_SELECT} WHERE qp.Id = @id`);
    if (!result.recordset.length) return res.status(404).json({ error: "Deed registration fees not found" });

    const attachments = await pool.request().input("id", sql.Int, id).query(`
      SELECT AttachmentId, DocType, FileName, MimeType, FileSize, UploadedBy, UploadedAt
      FROM dbo.CrmQueryPaymentAttachments WHERE QueryPaymentId = @id ORDER BY UploadedAt DESC
    `);
    res.json({ ...result.recordset[0], attachments: attachments.recordset });
  } catch (e) {
    console.error("[crm-sales-deed/query-payment] GET /:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /query-payment — start tracking. Gated on a Sales Deed existing and
// Director Approved (that's where the finalised amount comes from).
router.post("/query-payment", requireAnyPageRight(["crm-query-payment", "crm-sales-deed"], "create"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    if (!b.BookingId) return res.status(400).json({ error: "BookingId is required" });
    const bookingId = parseId(b.BookingId);
    if (bookingId === null) return res.status(400).json({ error: "Invalid BookingId" });
    if (!(await assertBookingAllowed(req, res, bookingId))) return;

    const allowed = await assertBookingProjectScope(req, res, bookingId);
    if (allowed === false) return;

    const tx = pool.transaction();
    await tx.begin();
    try {
      // The booking locked for this start, then the shared rule (approved, active, not frozen) read under that lock.
      await tx.request().input("bid", sql.Int, bookingId).query("SELECT Id FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid");
      const activeErr = await requireApprovedBooking(tx, bookingId);
      if (activeErr) {
        await tx.rollback();
        return res.status(400).json({ error: activeErr });
      }
      const deedResult = await tx.request().input("bid", sql.Int, bookingId).query(`
        SELECT TOP 1 Id, Status, DirectorApprovalStatus, StampDuty, RegistrationFee
        FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK)
        WHERE BookingId = @bid AND ISNULL(Status, '') <> 'Cancelled' ORDER BY CreatedAt DESC
      `);
      if (!deedResult.recordset.length) {
        await tx.rollback();
        return res.status(400).json({ error: "Deed registration fees need a Sale Deed for this booking first: its stamp duty and fee come from there" });
      }
      const deed = deedResult.recordset[0];
      if (deed.DirectorApprovalStatus !== "Approved") {
        await tx.rollback();
        return res.status(400).json({ error: "Deed registration fees can start once the director approves the Sale Deed, so the stamp duty is final" });
      }
      if ((Number(deed.StampDuty) || 0) + (Number(deed.RegistrationFee) || 0) <= 0) {
        await tx.rollback();
        return res.status(400).json({ error: "This Sale Deed has no stamp duty or registration fee yet: enter them on the Sale Deed first" });
      }
      const existing = await tx.request().input("bid", sql.Int, bookingId).query(`
        SELECT TOP 1 Id FROM dbo.CrmQueryPayment WITH (UPDLOCK, HOLDLOCK) WHERE BookingId = @bid
      `);
      if (existing.recordset.length) {
        await tx.rollback();
        return res.status(409).json({ error: "Deed registration fees are already started for this booking" });
      }
      const qpNo = await getNextDocNumber(tx, "QP", "QP");
      const result = await tx.request()
        .input("no", sql.NVarChar(30), qpNo)
        .input("bid", sql.Int, bookingId)
        .input("sdid", sql.Int, deed.Id)
        .input("cb", sql.Int, actorId(req))
        .query(`
          INSERT INTO dbo.CrmQueryPayment (QPNo, BookingId, SalesDeedId, Status, CreatedBy, CreatedAt)
          OUTPUT INSERTED.Id
          VALUES (@no, @bid, @sdid, 'Pending', @cb, SYSDATETIME())
        `);
      await tx.commit();
      res.status(201).json({ success: true, id: result.recordset[0].Id, QPNo: qpNo });
    } catch (txErr) {
      await tx.rollback().catch(() => {});
      throw txErr;
    }
  } catch (e) {
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique"))
      return res.status(409).json({ error: "Deed registration fees are already started for this booking" });
    console.error("[crm-sales-deed/query-payment] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /query-payment/:id — update Remarks while Status is still Pending.
router.put("/query-payment/:id", requireAnyPageRight(["crm-query-payment", "crm-sales-deed"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body;
    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT BookingId, Status FROM dbo.CrmQueryPayment WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Deed registration fees not found" });
    const row = cur.recordset[0];

    const activeErr = await requireApprovedBooking(pool, row.BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    if (row.Status !== CrmStatus.PENDING) {
      return res.status(400).json({ error: "Remarks can no longer be edited once the paperwork has been sent to the customer" });
    }
    const updated = await pool.request()
      .input("id",  sql.Int,               id)
      .input("rem", sql.NVarChar(sql.MAX),  b.Remarks !== undefined ? (b.Remarks || null) : null)
      .input("ub",  sql.Int,               actorId(req))
      .query(`
        UPDATE dbo.CrmQueryPayment SET
          Remarks   = ISNULL(@rem, Remarks),
          UpdatedBy = @ub,
          UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND Status = '${CrmStatus.PENDING}'
      `);
    if (!updated.rowsAffected?.some((count) => count > 0)) {
      return res.status(409).json({ error: "Payment details were sent to the customer; remarks can no longer be changed" });
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-sales-deed/query-payment] PUT /:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /query-payment/:id/info — upload paperwork for the customer, flip
// Status -> InfoSent.
// The stamp duty amount is final only once the director has approved the deed: telling the customer, or confirming
// the payment, waits for that (the same rule that starts the payment), and for a live deed.
async function queryPaymentDeedHold(pool, qpId) {
  const r = await pool.request().input("id", sql.Int, qpId).query(`
    SELECT d.Id, d.Status, d.DirectorApprovalStatus FROM dbo.CrmQueryPayment qp
    LEFT JOIN dbo.CrmSalesDeed d ON d.Id = qp.SalesDeedId WHERE qp.Id = @id
  `);
  const d = r.recordset[0];
  if (!d?.Id) return "This stamp duty payment has no sale deed";
  if (d.Status === CrmStatus.CANCELLED) return "The sale deed is cancelled: the payment moves to the new deed once it is made";
  if (d.DirectorApprovalStatus !== CrmStatus.APPROVED) return "The director must approve the sale deed first: the stamp duty amount is final only then";
  return null;
}

router.post("/query-payment/:id/info", requireAnyPageRight(["crm-query-payment", "crm-sales-deed"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT BookingId, SalesDeedId, Status FROM dbo.CrmQueryPayment WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Deed registration fees not found" });
    const row = cur.recordset[0];
    const activeErr = await requireApprovedBooking(pool, row.BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    const deedHold = await queryPaymentDeedHold(pool, id);
    if (deedHold) return res.status(400).json({ error: deedHold });

    const rawFiles = Array.isArray(req.body.files) ? req.body.files : [];
    if (!rawFiles.length) return res.status(400).json({ error: "At least one file is required" });
    let files;
    try {
      files = rawFiles.map((f, i) => decodeBase64QPFile(f, `File ${i + 1}`));
    } catch (decodeErr) {
      return res.status(400).json({ error: decodeErr.message });
    }

    const actor = actorId(req);
    const tx = pool.transaction();
    await tx.begin();
    try {
      const currentBooking = (await tx.request().input("bid", sql.Int, row.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!currentBooking || !currentBooking.IsActive || currentBooking.Status !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("The booking is no longer active and approved; reload before sending payment information"), { status: 409 });
      }
      const currentDeed = (await tx.request().input("did", sql.Int, row.SalesDeedId).query(`
        SELECT Status, DirectorApprovalStatus FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @did
      `)).recordset[0];
      if (!currentDeed || currentDeed.Status === CrmStatus.CANCELLED || currentDeed.DirectorApprovalStatus !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("The Sale Deed changed or is no longer approved; reload before sending payment information"), { status: 409 });
      }
      const current = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status FROM dbo.CrmQueryPayment WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!current || current.Status !== row.Status || ![CrmStatus.PENDING, "InfoSent"].includes(current.Status)) {
        throw Object.assign(new Error("Payment status changed; reload before sending customer information"), { status: 409 });
      }
      for (const file of files) {
        await tx.request()
          .input("qpid", sql.Int, id)
          .input("dtype", sql.NVarChar(20), "Info")
          .input("fname", sql.NVarChar(255), file.fileName)
          .input("mtype", sql.NVarChar(100), file.mimeType)
          .input("fsize", sql.Int, file.buffer.length)
          .input("fdata", sql.VarBinary(sql.MAX), file.buffer)
          .input("ub", sql.Int, actor)
          .query(`
            INSERT INTO dbo.CrmQueryPaymentAttachments (QueryPaymentId, DocType, FileName, MimeType, FileSize, FileData, UploadedBy)
            VALUES (@qpid, @dtype, @fname, @mtype, @fsize, @fdata, @ub)
          `);
      }

      if (row.Status === CrmStatus.PENDING) {
        const sent = await tx.request().input("id", sql.Int, id).input("ub", sql.Int, actor).query(`
          UPDATE dbo.CrmQueryPayment SET Status = 'InfoSent', InfoSentAt = SYSDATETIME(), InfoSentBy = @ub, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @id AND Status = '${CrmStatus.PENDING}'
        `);
        if (!sent.rowsAffected?.some((count) => count > 0)) {
          throw Object.assign(new Error("Payment was already sent to the customer; reload before sending again"), { status: 409 });
        }
      }

      await logCommunication(tx, {
        bookingId: row.BookingId, direction: "Outbound",
        subject: "Stamp duty / registration payment details sent to customer",
        summary: "Required government payment amount and paperwork shared with the customer via portal.",
        createdBy: actor,
      });

      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }
    notifyBookingCustomers(row.BookingId, "govtPaymentInfo");

    res.json({ success: true, count: files.length });
  } catch (e) {
    console.error("[crm-sales-deed/query-payment] POST /:id/info error:", e.message);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: e.message });
  }
});

// POST /query-payment/:id/confirm — staff confirms the customer has paid.
router.post("/query-payment/:id/confirm", requireAnyPageRight(["crm-query-payment", "crm-sales-deed"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body;

    const cur = await pool.request().input("id", sql.Int, id).query(`
      SELECT qp.BookingId, qp.Status, qp.SalesDeedId,
             ISNULL(sd.StampDuty, 0) + ISNULL(sd.RegistrationFee, 0) - ISNULL(sd.StampDutyCredit, 0) AS RequiredAmount
      FROM dbo.CrmQueryPayment qp LEFT JOIN dbo.CrmSalesDeed sd ON sd.Id = qp.SalesDeedId
      WHERE qp.Id = @id
    `);
    if (!cur.recordset.length) return res.status(404).json({ error: "Deed registration fees not found" });
    const row = cur.recordset[0];
    if (row.Status === "Confirmed") return res.status(400).json({ error: "Already confirmed" });
    if (row.Status !== "InfoSent") {
      return res.status(400).json({ error: "Payment details must be sent to the customer before confirming — the customer must know what they paid and why" });
    }
    const activeErr = await requireApprovedBooking(pool, row.BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    const deedHold = await queryPaymentDeedHold(pool, id);
    if (deedHold) return res.status(400).json({ error: deedHold });
    if (!(await canPerformCrmGatedAction("crm-query-payment-confirm", actorId(req), req.user?.role)))
      return res.status(403).json({ error: "You are not authorised to confirm query payment — requires Legal Head or CRM Administrator" });

    // Staff attest the customer paid the government: the receipt and the amount are required.
    if (!b.proof) return res.status(400).json({ error: "Attach the payment proof (challan / receipt) the customer paid to the Sub-Registrar" });
    const confirmedAmount = Number(b.ConfirmedAmount);
    if (!Number.isFinite(confirmedAmount) || confirmedAmount <= 0) return res.status(400).json({ error: "Enter the amount the customer paid" });
    const requiredAmount = Number(row.RequiredAmount);
    if (!Number.isFinite(requiredAmount) || requiredAmount <= 0) {
      return res.status(400).json({ error: "The approved Sale Deed has no valid net payable amount" });
    }
    if (confirmedAmount + 0.009 < requiredAmount) {
      return res.status(400).json({ error: `Confirmed payment must cover the net payable amount of ₹${requiredAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` });
    }
    let proof = null;
    if (b.proof) {
      try {
        proof = decodeBase64QPFile(b.proof, "Proof");
      } catch (decodeErr) {
        return res.status(400).json({ error: decodeErr.message });
      }
    }

    const actor = actorId(req);
    const tx = pool.transaction();
    await tx.begin();
    try {
      const currentBooking = (await tx.request().input("bid", sql.Int, row.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!currentBooking || !currentBooking.IsActive || currentBooking.Status !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("The booking is no longer active and approved; reload before confirming payment"), { status: 409 });
      }
      const currentDeed = (await tx.request().input("did", sql.Int, row.SalesDeedId).query(`
        SELECT Id, Status, DirectorApprovalStatus, StampDuty, RegistrationFee, StampDutyCredit
        FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @did
      `)).recordset[0];
      if (!currentDeed || currentDeed.Status === CrmStatus.CANCELLED || currentDeed.DirectorApprovalStatus !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("The Sale Deed changed or is no longer approved; reload before confirming payment"), { status: 409 });
      }
      const currentRequired = Number(currentDeed.StampDuty || 0) + Number(currentDeed.RegistrationFee || 0) - Number(currentDeed.StampDutyCredit || 0);
      if (!Number.isFinite(currentRequired) || currentRequired <= 0 || confirmedAmount + 0.009 < currentRequired) {
        throw Object.assign(new Error("Confirmed payment no longer covers the Sale Deed's current net payable amount"), { status: 409 });
      }
      const currentPayment = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status FROM dbo.CrmQueryPayment WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!currentPayment || currentPayment.Status !== "InfoSent") {
        throw Object.assign(new Error("Payment status changed; reload before confirming"), { status: 409 });
      }
      if (proof) {
        await tx.request()
          .input("qpid", sql.Int, id)
          .input("dtype", sql.NVarChar(20), "Proof")
          .input("fname", sql.NVarChar(255), proof.fileName)
          .input("mtype", sql.NVarChar(100), proof.mimeType)
          .input("fsize", sql.Int, proof.buffer.length)
          .input("fdata", sql.VarBinary(sql.MAX), proof.buffer)
          .input("ub", sql.Int, actor)
          .query(`
            INSERT INTO dbo.CrmQueryPaymentAttachments (QueryPaymentId, DocType, FileName, MimeType, FileSize, FileData, UploadedBy)
            VALUES (@qpid, @dtype, @fname, @mtype, @fsize, @fdata, @ub)
          `);
      }

      const confirmation = await tx.request()
        .input("id", sql.Int, id)
        .input("amt", sql.Decimal(18,2), confirmedAmount)
        .input("rem", sql.NVarChar(sql.MAX), b.Remarks || null)
        .input("ub", sql.Int, actor)
        .query(`
          UPDATE dbo.CrmQueryPayment SET
            Status = 'Confirmed', ConfirmedAt = SYSDATETIME(), ConfirmedBy = @ub,
            ConfirmedAmount = @amt, Remarks = ISNULL(@rem, Remarks),
            UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @id AND Status = 'InfoSent' AND @amt >= (
            SELECT ISNULL(sd.StampDuty, 0) + ISNULL(sd.RegistrationFee, 0) - ISNULL(sd.StampDutyCredit, 0)
            FROM dbo.CrmQueryPayment qp LEFT JOIN dbo.CrmSalesDeed sd ON sd.Id = qp.SalesDeedId
            WHERE qp.Id = @id
          )
        `);
      if (!confirmation.rowsAffected?.some((count) => count > 0)) {
        throw Object.assign(new Error("Payment status changed; reload before confirming"), { status: 409 });
      }

      await logCommunication(tx, {
        bookingId: row.BookingId, direction: "Inbound",
        subject: "Government payment confirmed",
        summary: "Staff confirmed the customer has remitted stamp duty / registration fee to the Sub-Registrar Office.",
        createdBy: actor,
      });

      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }

    res.json({ success: true });
  } catch (e) {
    console.error("[crm-sales-deed/query-payment] POST /:id/confirm error:", e.message);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: e.message });
  }
});

// ─── Staff proxy: upload proof on behalf of a non-portal customer ────────────
const PROXY_METHODS_QP = ["Phone", "InPerson", "Email", "WhatsApp", "Other"];

router.post("/query-payment/:id/proxy-proof",
  requireAnyPageRight(["crm-query-payment", "crm-sales-deed"], "edit"),
  uploadQP.single("file"),
  async (req, res) => {
    try {
      const pool  = getPool();
      const id    = parseId(req.params.id);
      if (id === null) return res.status(400).json({ error: "Invalid query payment id" });
      const actor = actorId(req);
      const { ProxyMethod, ProxyRemarks } = req.body;

      if (!req.file) return res.status(400).json({ error: "No file uploaded" });
      const sigErr = verifyFileMatchesDeclaredType(req.file);
      if (sigErr) return res.status(400).json({ error: sigErr });
      if (!ProxyMethod || !PROXY_METHODS_QP.includes(ProxyMethod)) {
        return res.status(400).json({ error: `ProxyMethod is required. Must be one of: ${PROXY_METHODS_QP.join(", ")}` });
      }
      if (!ProxyRemarks?.trim()) return res.status(400).json({ error: "ProxyRemarks are required" });

      const cur = await pool.request().input("id", sql.Int, id)
        .query("SELECT Status, QPNo, BookingId, SalesDeedId FROM dbo.CrmQueryPayment WHERE Id = @id");
      if (!cur.recordset.length) return res.status(404).json({ error: "Query payment not found" });
      const qp = cur.recordset[0];
      if (qp.Status === "Confirmed") return res.status(400).json({ error: "Payment already confirmed" });

      const proxyNote = `[Proof submitted on behalf of customer via ${ProxyMethod}] ${ProxyRemarks.trim()}`;

      const tx = pool.transaction();
      await tx.begin();
      try {
        const booking = (await tx.request().input("bid", sql.Int, qp.BookingId).query(`
          SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
        `)).recordset[0];
        if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
          throw Object.assign(new Error("The booking is no longer active and approved; reload before uploading proof"), { status: 409 });
        }
        const deed = (await tx.request().input("did", sql.Int, qp.SalesDeedId).query(`
          SELECT Status, DirectorApprovalStatus FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @did
        `)).recordset[0];
        if (!deed || deed.Status === CrmStatus.CANCELLED || deed.DirectorApprovalStatus !== CrmStatus.APPROVED) {
          throw Object.assign(new Error("The Sale Deed changed or is no longer approved; reload before uploading proof"), { status: 409 });
        }
        const current = (await tx.request().input("id", sql.Int, id).query(`
          SELECT Status FROM dbo.CrmQueryPayment WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
        `)).recordset[0];
        if (!current || current.Status !== "InfoSent") {
          throw Object.assign(new Error("Payment details must be sent to the customer before uploading proof; reload the record"), { status: 409 });
        }
        await tx.request()
          .input("id",    sql.Int,           id)
          .input("dtype", sql.NVarChar(20),  "Proof")
          .input("fname", sql.NVarChar(255), req.file.originalname)
          .input("mime",  sql.NVarChar(100), req.file.mimetype)
          .input("fsize", sql.Int,           req.file.size)
          .input("fdata", sql.VarBinary(sql.MAX), req.file.buffer)
          .input("ub",    sql.Int,           actor)
          .query(`
            INSERT INTO dbo.CrmQueryPaymentAttachments
              (QueryPaymentId, DocType, FileName, MimeType, FileSize, FileData, UploadedBy, UploadedAt)
            VALUES (@id, @dtype, @fname, @mime, @fsize, @fdata, @ub, SYSDATETIME())
          `);

        await logCommunication(tx, {
          bookingId: qp.BookingId, direction: "Inbound",
          subject: `Payment proof uploaded for ${qp.QPNo} (via ${ProxyMethod})`,
          summary: proxyNote,
        });

        await tx.commit();
      } catch (txErr) {
        try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
        throw txErr;
      }

      res.json({ success: true });
    } catch (e) {
      console.error("[crm-sales-deed/query-payment] proxy-proof error:", e.message);
      if (e.status) return res.status(e.status).json({ error: e.message });
      res.status(500).json({ error: e.message });
    }
  }
);

router.get("/query-payment/attachment/:attachId", requireAnyPageRight(["crm-query-payment", "crm-sales-deed"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const attachId = parseId(req.params.attachId);
    if (attachId === null) return res.status(400).json({ error: "Invalid attachId" });
    const result = await pool.request().input("id", sql.Int, attachId)
      .query("SELECT FileName, MimeType, FileData FROM dbo.CrmQueryPaymentAttachments WHERE AttachmentId = @id");
    const attachment = result.recordset[0];
    if (!attachment) return res.status(404).json({ error: "Attachment not found" });
    res.setHeader("Content-Type", attachment.MimeType || "application/octet-stream");
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(attachment.FileName)}"`);
    res.send(attachment.FileData);
  } catch (e) {
    console.error("[crm-sales-deed/query-payment] GET attachment error:", e.message);
    res.status(500).json({ error: e.message });
  }
});
// ── End Query Payment sub-resource ──────────────────────────────────────────

// 4. GET /:id
router.get("/:id", requirePageRight("crm-sales-deed", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const [deedRes, docRes, logRes] = await Promise.all([
      pool.request().input('id', sql.Int, id).query(`${DEED_SELECT} WHERE d.Id = @id`),
      pool.request().input('id', sql.Int, id).query(`
        SELECT x.Id, x.DocumentType, x.Label, x.IsMandatory, x.Status, x.FileName, x.MimeType,
               x.FileSize, x.UploadedAt, x.UploadedByType, x.Remarks, x.VersionNo, x.CreatedAt,
               CASE WHEN x.Status IN ('Verified', 'Rejected') THEN rv.name END AS ReviewedByName,
               CASE WHEN x.Status IN ('Verified', 'Rejected') THEN x.UpdatedAt END AS ReviewedAt,
               CASE WHEN x.FileBase64 IS NOT NULL THEN 1 ELSE 0 END AS HasFile
        FROM dbo.CrmSalesDeedDocument x LEFT JOIN dbo.Users rv ON rv.id = x.UpdatedBy
        WHERE x.SalesDeedId = @id ORDER BY x.CreatedAt
      `),
      pool.request().input('id', sql.Int, id).query(`
        SELECT l.*, u.name AS ActorName
        FROM dbo.CrmSalesDeedApprovalLog l
        LEFT JOIN dbo.Users u ON u.id = l.ActorId
        WHERE l.SalesDeedId = @id ORDER BY l.CreatedAt DESC
      `),
    ]);
    if (!deedRes.recordset[0]) return res.status(404).json({ error: 'Sale deed not found' });
    const deed = withDerivedStatus(deedRes.recordset[0]);
    res.json({ deed, documents: docRes.recordset, approvalLog: logRes.recordset });
  } catch (e) {
    console.error("[crm-sales-deed] GET /:id error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 5. GET /:id/revisions
router.get("/:id/revisions", requirePageRight("crm-sales-deed", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().input("id", sql.Int, parseInt(req.params.id, 10))
      .query(`SELECT * FROM dbo.CrmSalesDeedRevision WHERE SalesDeedId = @id ORDER BY VersionNo DESC`);
    res.json(result.recordset);
  } catch (e) {
    console.error("[unexpected error]", e);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 6. PUT /:id/assign-legal
router.put("/:id/assign-legal", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const { LegalExecutiveId } = req.body;
    const legalId = LegalExecutiveId == null || LegalExecutiveId === "" ? null : parseId(LegalExecutiveId);
    if (LegalExecutiveId != null && LegalExecutiveId !== "" && legalId === null) return res.status(400).json({ error: "Invalid LegalExecutiveId" });
    const lock = await getDeedBookingLockReason(pool, id);
    if (lock) return res.status(400).json({ error: `Cannot assign legal executive because ${lock}` });

    const tx = pool.transaction();
    await tx.begin();
    try {
      const deedRef = (await tx.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmSalesDeed WHERE Id = @id")).recordset[0];
      if (!deedRef) {
        await tx.rollback();
        return res.status(404).json({ error: "Sale deed not found" });
      }
      const booking = (await tx.request().input("bid", sql.Int, deedRef.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
        await tx.rollback();
        return res.status(409).json({ error: "The booking is no longer active and approved" });
      }
      const deed = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status, SeniorApprovalStatus, LegalExecutiveId
        FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      // A legal executive can be re-assigned at any stage (someone leaves, work is moved): it changes who works the
      // deed, not the deed, so its approvals stand. Only a cancelled deed is finished with.
      if (!deed || deed.Status === CrmStatus.CANCELLED) {
        await tx.rollback();
        return res.status(409).json({ error: "A cancelled deed cannot be reassigned" });
      }
      let who = null;
      if (legalId != null) {
        // The same people the Legal Executive picker offers (users.js GET /legal-executives).
        const roles = require("./users").LEGAL_EXECUTIVE_ROLES;
        const ur = tx.request().input("uid", sql.Int, legalId);
        roles.forEach((role, i) => ur.input(`role${i}`, sql.NVarChar(50), role));
        const user = (await ur.query(`
          SELECT u.name FROM dbo.Users u WITH (HOLDLOCK)
          JOIN dbo.Role r ON r.RId = u.RoleId
          WHERE u.id = @uid AND ISNULL(u.discontinue, 0) = 0
            AND r.RName IN (${roles.map((_, i) => `@role${i}`).join(",")})
        `)).recordset[0];
        if (!user) {
          await tx.rollback();
          return res.status(400).json({ error: "Choose an active Legal Executive" });
        }
        who = user.name;
      }
      const updated = await tx.request()
        .input("id", sql.Int, id)
        .input("leid", sql.Int, legalId)
        .input("ub", sql.Int, actorId(req))
        .input("expected", sql.Int, deed.LegalExecutiveId)
        .query(`
          UPDATE dbo.CrmSalesDeed SET LegalExecutiveId = @leid, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @id AND ISNULL(LegalExecutiveId, 0) = ISNULL(@expected, 0)
            AND ISNULL(Status, '') <> '${CrmStatus.CANCELLED}'
        `);
      if (!updated.rowsAffected?.some((count) => count > 0)) {
        throw Object.assign(new Error("The deed changed while updating legal assignment; reload and try again"), { status: 409 });
      }
      await logDeedApprovalHistory(id, 'LegalAssigned', who || (legalId ? null : 'Unassigned'), actorId(req), 'Staff', tx);
      await tx.commit();
    } catch (txErr) {
      await tx.rollback().catch(() => {});
      throw txErr;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    res.status(e.status || 500).json({ error: e.status ? e.message : "An internal error occurred. Please try again later." });
  }
});

// The deed's figures are what the customer and the director sign off and what the stamp duty payment is drawn from:
// they can't be blank when it goes for senior approval (asked at submit and again at approval).
function deedFiguresMissing(deed) {
  if (!(Number(deed.DeedValue) > 0)) return "Enter the Deed Value on the Sale Deed first";
  if (!(Number(deed.StampDuty) > 0) && !(Number(deed.RegistrationFee) > 0)) return "Enter the Stamp Duty and/or Registration Fee on the Sale Deed first";
  return null;
}

// 7. PUT /:id/submit
router.put("/:id/submit", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const canSubmitAsApprover = await isApproverFor("crm-sales-deed-docs", actorId(req), req.user?.role);
    if (!(await requireAssignedLegalOrApprover(req, res, pool, id))) return;
    const lock = await getDeedBookingLockReason(pool, id);
    if (lock) return res.status(400).json({ error: `Cannot submit deed because ${lock}` });
    
    const tx = pool.transaction();
    await tx.begin();
    try {
      const deedRef = (await tx.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmSalesDeed WHERE Id = @id")).recordset[0];
      if (!deedRef) {
        await tx.rollback();
        return res.status(404).json({ error: "Deed not found" });
      }
      const booking = (await tx.request().input("bid", sql.Int, deedRef.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
        await tx.rollback();
        return res.status(409).json({ error: "The booking is no longer active and approved" });
      }
      const deed = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status, SeniorApprovalStatus, DeedValue, StampDuty, RegistrationFee, LegalExecutiveId
        FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!deed) {
        await tx.rollback();
        return res.status(404).json({ error: "Deed not found" });
      }
      if (!canSubmitAsApprover && Number(deed.LegalExecutiveId) !== Number(actorId(req))) {
        await tx.rollback();
        return res.status(409).json({ error: "Legal assignment changed; only the assigned Legal Executive can submit this deed" });
      }
      if ([CrmStatus.CANCELLED, CrmStatus.REGISTERED].includes(deed.Status)) {
        await tx.rollback();
        return res.status(409).json({ error: "A cancelled or registered deed cannot be submitted for approval" });
      }
      const figures = deedFiguresMissing(deed);
      if (figures) {
        await tx.rollback();
        return res.status(400).json({ error: figures });
      }
      if (![null, "Rejected"].includes(deed.SeniorApprovalStatus)) {
        await tx.rollback();
        return res.status(409).json({ error: `Cannot submit — current status is ${deed.SeniorApprovalStatus}` });
      }
      const submitted = await tx.request().input("id", sql.Int, id)
        .input("ub", sql.Int, actorId(req))
        .input("expected", sql.NVarChar(30), deed.SeniorApprovalStatus)
        .query(`
          UPDATE dbo.CrmSalesDeed SET SeniorApprovalStatus = 'Pending', UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @id AND ISNULL(SeniorApprovalStatus, '') = ISNULL(@expected, '')
            AND Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.REGISTERED}')
        `);
      if (!submitted.rowsAffected?.some((count) => count > 0)) {
        throw Object.assign(new Error("The deed changed while submitting; reload and try again"), { status: 409 });
      }
      await logDeedApprovalHistory(id, 'Submitted', null, actorId(req), 'Staff', tx);
      await tx.commit();
    } catch (txErr) {
      await tx.rollback().catch(() => {});
      throw txErr;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    res.status(e.status || 500).json({ error: e.status ? e.message : "An internal error occurred. Please try again later." });
  }
});

// 8. PUT /:id/approve (Senior Approval)
router.put("/:id/approve", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const deedRow = await pool.request().input('id', sql.Int, id).query(`
      SELECT d.*, b.AssignedTo, b.BookingNo, a.ApplicantName
      FROM dbo.CrmSalesDeed d
      JOIN dbo.CrmBooking b ON b.Id = d.BookingId
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      WHERE d.Id = @id
    `);
    if (!deedRow.recordset.length) return res.status(404).json({ error: "Sale deed not found" });
    const deed = deedRow.recordset[0];

    const lock = await getDeedBookingLockReason(pool, id);
    if (lock) return res.status(400).json({ error: `Cannot approve deed because ${lock}` });

    if (!deed.LegalExecutiveId) return res.status(400).json({ error: "A Legal Executive must be assigned before approval" });
    const figures = deedFiguresMissing(deed);
    if (figures) return res.status(400).json({ error: figures });
    
    const prog = await deedDocumentProgress(pool, id);
    if (prog.required === 0) return res.status(400).json({ error: "No mandatory documents requested yet" });
    if (prog.percent < 100) return res.status(400).json({ error: `${prog.percent}% complete — all mandatory docs must be uploaded before approval` });

    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;

    // Approval status, final prerequisites, customer dispatch, and audit entries share one transaction.
    const transitionResult = await approvalTransition(
      "crm-sales-deed-senior", id, 'Approved', userEmail, req.user?.role, req.body?.Remarks, actorId(req),
      async (approvalTx) => {
        const currentDeed = (await approvalTx.request().input("id", sql.Int, id).query(`
          SELECT LegalExecutiveId, DeedValue, StampDuty, RegistrationFee, StampDutyCredit
          FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
        `)).recordset[0];
        if (!currentDeed?.LegalExecutiveId) {
          throw Object.assign(new Error("A Legal Executive must still be assigned before approval"), { status: 409 });
        }
        const currentFiguresMissing = deedFiguresMissing(currentDeed);
        if (currentFiguresMissing) throw Object.assign(new Error(currentFiguresMissing), { status: 409 });
        const progress = (await approvalTx.request().input("id", sql.Int, id).query(`
          SELECT COUNT(*) AS Required, SUM(CASE WHEN FileBase64 IS NOT NULL THEN 1 ELSE 0 END) AS Uploaded
          FROM dbo.CrmSalesDeedDocument WITH (UPDLOCK, HOLDLOCK)
          WHERE SalesDeedId = @id AND IsMandatory = 1
        `)).recordset[0];
        const required = Number(progress?.Required) || 0;
        const uploaded = Number(progress?.Uploaded) || 0;
        if (required === 0 || uploaded < required) {
          throw Object.assign(new Error(required === 0 ? "No mandatory documents requested yet" : `${Math.round((uploaded / required) * 100)}% complete — all mandatory documents must be uploaded before approval`), { status: 409 });
        }
      },
      async (approvalTx) => {
        await approvalTx.request().input("id", sql.Int, id)
          .input("ub", sql.Int, actorId(req))
          .input("rem", sql.NVarChar(sql.MAX), req.body?.Remarks || null)
          .query(`
            UPDATE dbo.CrmSalesDeed SET
              SeniorApprovedBy = @ub, SeniorApprovedAt = SYSDATETIME(), SeniorApprovalRemarks = @rem,
              SentToCustomerAt = SYSDATETIME(), CustomerApprovalStatus = 'Pending', CustomerApprovedAt = NULL,
              UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
            WHERE Id = @id AND SeniorApprovalStatus = '${CrmStatus.APPROVED}'
          `);
        await logDeedApprovalHistory(id, 'SeniorApprove', req.body?.Remarks, actorId(req), 'Staff', approvalTx);
        await logDeedApprovalHistory(id, 'SendToCustomer', 'Auto-sent to customer upon senior approval', actorId(req), 'System', approvalTx);
        await logCommunication(approvalTx, {
          bookingId: deed.BookingId, direction: 'Outbound',
          subject: `Sales deed ${deed.DeedNo} approved and sent to customer`,
          summary: 'Senior approval complete. Sales deed sent to customer for review.',
          createdBy: actorId(req),
        });
      },
    );
    // A rule with more than one level answers 'Pending' until its LAST level
    // signs. Marking the deed Approved and sending it to the customer here
    // used to skip every level after the first (as the director approval,
    // the agreement approvals and the cancellation approval already avoid).
    if (transitionResult.newStatus !== "Approved") {
      return res.json({ success: true, ...transitionResult, status: transitionResult.newStatus, message: "Approved at this level — waiting for the next approver" });
    }

    if (deed.AssignedTo) {
      try {
        await emitNotification(pool, deed.AssignedTo, 'crm_sales_deed_senior_approved',
          'Sales Deed Senior Approved',
          `${deed.DeedNo} (${deed.BookingNo}) is senior-approved and sent to customer.`,
          id, 'crm_sales_deed');
      } catch (notifErr) { console.error("[crm-sales-deed] approve emitNotification failed:", notifErr.message); }
    }
    notifyBookingCustomers(deed.BookingId, "salesDeedShared", { no: deed.DeedNo });

    res.json({ success: true, ...transitionResult, status: transitionResult.newStatus });
  } catch (e) {
    res.status(e.status || (e.message.includes("not authorized") ? 403 : 400)).json({ error: e.message });
  }
});

// A rejection, by the senior or the director, sends the deed back to the legal executive: the figures as they were are
// kept as a revision, the version goes up, the customer's review starts again and every mandatory paper goes back to
// Requested so it is genuinely reworked. `setSql` says what the rejecting step records on the deed.
async function sendDeedBackToLegal(tx, deed, { remarks, by, setSql, action }) {
  await tx.request()
    .input("did", sql.Int, deed.Id)
    .input("vn", sql.Int, deed.VersionNo)
    .input("dv", sql.Decimal(18,2), deed.DeedValue)
    .input("sd", sql.Decimal(18,2), deed.StampDuty)
    .input("rf", sql.Decimal(18,2), deed.RegistrationFee)
    .input("sdc", sql.Decimal(18,2), deed.StampDutyCredit)
    .input("sro", sql.NVarChar(255), deed.SubRegistrarOffice)
    .input("notes", sql.NVarChar(sql.MAX), deed.Notes)
    .input("rea", sql.NVarChar(sql.MAX), remarks)
    .input("cb", sql.Int, by)
    .query(`
      INSERT INTO dbo.CrmSalesDeedRevision (SalesDeedId, VersionNo, DeedValue, StampDuty, RegistrationFee, StampDutyCredit, SubRegistrarOffice, Notes, Reason, CreatedBy, CreatedAt)
      VALUES (@did, @vn, @dv, @sd, @rf, @sdc, @sro, @notes, @rea, @cb, SYSDATETIME())
    `);
  await tx.request().input("id", sql.Int, deed.Id).input("ub", sql.Int, by).input("rem", sql.NVarChar(sql.MAX), remarks).query(`
    UPDATE dbo.CrmSalesDeed SET
      ${setSql},
      SentToCustomerAt = NULL, CustomerApprovalStatus = 'Pending', CustomerApprovedAt = NULL,
      VersionNo = VersionNo + 1,
      UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
    WHERE Id = @id
  `);
  await tx.request().input("id", sql.Int, deed.Id).input("ub", sql.Int, by).query(`
    UPDATE dbo.CrmSalesDeedDocument SET
      Status = 'Requested', FileBase64 = NULL, FileName = NULL, MimeType = NULL, FileSize = NULL,
      UploadedByType = NULL, UploadedAt = NULL, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
    WHERE SalesDeedId = @id AND IsMandatory = 1
  `);
  await logDeedApprovalHistory(deed.Id, action, remarks, by, 'Staff', tx);
}

// 9. PUT /:id/reject (Senior Rejection)
router.put("/:id/reject", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const remarks = req.body?.Remarks;
    if (!remarks?.trim()) return res.status(400).json({ error: "Rejection remarks are required" });

    const lock = await getDeedBookingLockReason(pool, id);
    if (lock) return res.status(400).json({ error: `Cannot reject deed because ${lock}` });

    const deedRow = await pool.request().input('id', sql.Int, id).query(`SELECT * FROM dbo.CrmSalesDeed WHERE Id = @id`);
    if (!deedRow.recordset.length) return res.status(404).json({ error: "Deed not found" });
    const deed = deedRow.recordset[0];

    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;

    const transitionResult = await approvalTransition(
      "crm-sales-deed-senior", id, 'Rejected', userEmail, req.user?.role, remarks, actorId(req),
      undefined, undefined, undefined,
      async (approvalTx) => {
        const current = (await approvalTx.request().input("id", sql.Int, id).query(`
          SELECT * FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
        `)).recordset[0];
        if (!current || [CrmStatus.CANCELLED, CrmStatus.REGISTERED].includes(current.Status)) {
          throw Object.assign(new Error("The deed is no longer eligible for rejection"), { status: 409 });
        }
        const payment = (await approvalTx.request().input("bid", sql.Int, current.BookingId).input("id", sql.Int, id).query(`
          SELECT TOP 1 Status FROM dbo.CrmQueryPayment WITH (UPDLOCK, HOLDLOCK)
          WHERE BookingId = @bid AND (SalesDeedId = @id OR SalesDeedId IS NULL)
        `)).recordset[0];
        if (payment?.Status === "Confirmed") {
          throw Object.assign(new Error("The stamp duty payment is confirmed: the deed cannot be sent back"), { status: 409 });
        }
        await sendDeedBackToLegal(approvalTx, current, { remarks, by: actorId(req), action: 'SeniorReject',
          setSql: "SeniorApprovalStatus = 'Rejected', SeniorApprovalRemarks = @rem" });
      },
    );
    res.json({ success: true, status: transitionResult.newStatus });
  } catch (e) {
    res.status(e.status || (e.message.includes("not authorized") ? 403 : 400)).json({ error: e.message });
  }
});

// PUT /:id/rework — send the deed back to the legal executive to correct it (decided 2026-11-10: any time until
// execution, while the stamp duty payment is not confirmed). For a mistake found after approval (the customer's
// recheck, wrong or missing figures): like a rejection, a new version, the papers reworked and senior, customer and
// director again. A payment started but not confirmed goes back to Pending, so the customer is told the corrected amount.
router.put("/:id/rework", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const cur = await pool.request().input("id", sql.Int, id).query(`
      SELECT d.*, qp.Status AS QpStatus FROM dbo.CrmSalesDeed d
      OUTER APPLY (SELECT TOP 1 q.Status FROM dbo.CrmQueryPayment q WHERE q.BookingId = d.BookingId AND (q.SalesDeedId = d.Id OR q.SalesDeedId IS NULL)) qp
      WHERE d.Id = @id`);
    if (!cur.recordset.length) return res.status(404).json({ error: "Sale deed not found" });
    const deed = cur.recordset[0];
    const lock = await getDeedBookingLockReason(pool, id);
    if (lock) return res.status(400).json({ error: `Cannot send the deed back because ${lock}` });
    if (String(deed.ExecutedBy ?? "").trim() || String(deed.RegistrationNo ?? "").trim()) return res.status(400).json({ error: "The deed is already executed: it can no longer be sent back" });
    if (deed.QpStatus === "Confirmed") return res.status(400).json({ error: "The stamp duty payment is confirmed: the deed can no longer be sent back" });
    if (deed.SeniorApprovalStatus !== CrmStatus.APPROVED) {
      return res.status(400).json({ error: "The deed is still with legal and the senior review: correct it there (the senior can reject a pending review)" });
    }
    const recheck = deed.CustomerApprovalStatus === "RecheckRequested";
    const remarks = (req.body?.Remarks || "").trim() || (recheck ? `Customer's recheck: ${deed.CustomerRecheckRemarks || "changes asked"}` : "");
    if (!remarks) return res.status(400).json({ error: "Say what must be corrected" });
    const tx = pool.transaction();
    await tx.begin();
    try {
      const booking = (await tx.request().input("bid", sql.Int, deed.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("The booking is no longer active and approved; reload before sending the deed back"), { status: 409 });
      }
      // Use the common booking -> deed -> payment lock order. A confirmation
      // that wins first must stop rework; rework that wins first makes a
      // stale confirmation fail.
      const lockedDeed = (await tx.request().input("id", sql.Int, id).query(`
        SELECT * FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!lockedDeed || lockedDeed.SeniorApprovalStatus !== CrmStatus.APPROVED ||
          String(lockedDeed.ExecutedBy ?? "").trim() || String(lockedDeed.RegistrationNo ?? "").trim()) {
        throw Object.assign(new Error("The deed state changed; reload before sending it back"), { status: 409 });
      }
      const lockedPayment = (await tx.request().input("bid", sql.Int, deed.BookingId).input("id", sql.Int, id).query(`
        SELECT TOP 1 Id, Status FROM dbo.CrmQueryPayment WITH (UPDLOCK, HOLDLOCK)
        WHERE BookingId = @bid AND (SalesDeedId = @id OR SalesDeedId IS NULL)
      `)).recordset[0];
      if (lockedPayment?.Status === "Confirmed") {
        throw Object.assign(new Error("The stamp duty payment is confirmed: the deed can no longer be sent back"), { status: 409 });
      }
      await sendDeedBackToLegal(tx, lockedDeed, { remarks, by: actorId(req), action: "SentBackToLegal",
        setSql: `SeniorApprovalStatus = NULL, SeniorApprovedBy = NULL, SeniorApprovedAt = NULL, SeniorApprovalRemarks = NULL,
                 DirectorApprovalStatus = DEFAULT, -- not asked yet (the customer's approval asks the director again)
                 DirectorApprovedBy = NULL, DirectorApprovedAt = NULL` });
      await tx.request().input("id", sql.Int, id).input("bid", sql.Int, deed.BookingId).input("ub", sql.Int, actorId(req)).query(`
        UPDATE dbo.CrmQueryPayment SET Status = 'Pending', UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE BookingId = @bid AND (SalesDeedId = @id OR SalesDeedId IS NULL) AND Status <> 'Confirmed'`);
      await tx.commit();
    } catch (txErr) {
      await tx.rollback().catch(() => {});
      throw txErr;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-sales-deed] rework error:", e.message);
    res.status(e.status || 500).json({ error: e.status ? e.message : "An internal error occurred. Please try again later." });
  }
});

// 10. PUT /:id/send-to-customer
router.put("/:id/send-to-customer", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const deed = await pool.request().input("id", sql.Int, id).query(`
      SELECT d.Id, d.Status, d.SeniorApprovalStatus, d.CustomerApprovalStatus, ag.Status AS AgreementStatus, d.BookingId
      FROM dbo.CrmSalesDeed d
      -- The deed's own agreement, or (a deed saved without the link) the booking's latest, as New Sale Deed picks it.
      OUTER APPLY (SELECT TOP 1 g.Status FROM dbo.CrmAgreement g WHERE g.BookingId = d.BookingId
                   ORDER BY CASE WHEN g.Id = d.AgreementId THEN 0 ELSE 1 END, g.CreatedAt DESC) ag
      WHERE d.Id = @id
    `);
    if (!deed.recordset.length) return res.status(404).json({ error: "Sale deed not found" });
    const row = deed.recordset[0];
    
    const lock = await getDeedBookingLockReason(pool, id);
    if (lock) return res.status(400).json({ error: `Cannot send deed because ${lock}` });

    if (row.SeniorApprovalStatus !== 'Approved') {
      return res.status(400).json({ error: 'Deed must receive senior approval before it can be sent to the customer' });
    }
    if (!["Executed", "Registered"].includes(row.AgreementStatus)) {
      return res.status(400).json({ error: "Agreement must be at least Executed before sending the sales deed to the customer" });
    }
    if (row.Status === CrmStatus.REGISTERED) {
      return res.status(400).json({ error: "Registered sales deed cannot be resent for customer approval" });
    }
    if (row.CustomerApprovalStatus === CrmStatus.APPROVED) {
      return res.status(400).json({ error: "The customer has already approved this deed: to change it, send it back to legal" });
    }

    const tx = pool.transaction();
    await tx.begin();
    try {
      const currentBooking = (await tx.request().input("bid", sql.Int, row.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!currentBooking || !currentBooking.IsActive || currentBooking.Status !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("The booking is no longer active and approved; reload before sending the deed"), { status: 409 });
      }
      const current = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Id, Status, SeniorApprovalStatus, CustomerApprovalStatus, AgreementId, BookingId
        FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!current || current.Status === CrmStatus.REGISTERED || current.Status === CrmStatus.CANCELLED ||
          current.SeniorApprovalStatus !== CrmStatus.APPROVED || current.CustomerApprovalStatus === CrmStatus.APPROVED) {
        throw Object.assign(new Error("The deed state changed; reload before sending it to the customer"), { status: 409 });
      }
      const currentAgreement = (await tx.request().input("bid", sql.Int, current.BookingId).input("agid", sql.Int, current.AgreementId).query(`
        SELECT TOP 1 Status FROM dbo.CrmAgreement WITH (UPDLOCK, HOLDLOCK)
        WHERE BookingId = @bid
        ORDER BY CASE WHEN Id = @agid THEN 0 ELSE 1 END, CreatedAt DESC
      `)).recordset[0];
      if (!currentAgreement || ![CrmStatus.EXECUTED, CrmStatus.REGISTERED].includes(currentAgreement.Status)) {
        throw Object.assign(new Error("The Agreement must remain Executed or Registered before customer review"), { status: 409 });
      }
      const sent = await tx.request()
      .input("id", sql.Int, id)
      .input("ub", sql.Int, actorId(req))
      .query(`
        UPDATE dbo.CrmSalesDeed SET
          SentToCustomerAt = SYSDATETIME(),
          CustomerApprovalStatus = '${CrmStatus.PENDING}',
          CustomerApprovedAt = NULL,
          CustomerRecheckRemarks = NULL,
          UpdatedBy = @ub,
          UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND SeniorApprovalStatus = '${CrmStatus.APPROVED}'
          AND Status NOT IN ('${CrmStatus.REGISTERED}', '${CrmStatus.CANCELLED}')
          AND ISNULL(CustomerApprovalStatus, '') <> '${CrmStatus.APPROVED}'
      `);
      if (!sent.rowsAffected?.some((count) => count > 0)) {
        throw Object.assign(new Error("The deed state changed; reload before sending it to the customer"), { status: 409 });
      }
      await logDeedApprovalHistory(id, 'SendToCustomer', null, actorId(req), 'Staff', tx);
      await tx.commit();
    } catch (txErr) {
      await tx.rollback().catch(() => {});
      throw txErr;
    }
    notifyBookingCustomers(row.BookingId, "salesDeedShared", {});

    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    res.status(e.status || 500).json({ error: e.status ? e.message : "An internal error occurred. Please try again later." });
  }
});

// 11. PUT /:id/director/approve
router.put("/:id/director/approve", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool0 = getPool();
    const deedBooking = await pool0.request().input("id", sql.Int, id).query("SELECT BookingId, CustomerApprovalStatus, SeniorApprovalStatus FROM dbo.CrmSalesDeed WHERE Id = @id");
    if (!deedBooking.recordset.length) return res.status(404).json({ error: "Sale deed not found" });
    const row = deedBooking.recordset[0];
    const lock0 = await getDeedBookingLockReason(pool0, id);
    if (lock0) return res.status(400).json({ error: `Cannot approve deed because ${lock0}` });

    if (row.SeniorApprovalStatus !== 'Approved') {
      return res.status(400).json({ error: "Senior approval must be obtained before director approval" });
    }
    if (row.CustomerApprovalStatus !== CrmStatus.APPROVED) {
      return res.status(400).json({ error: `Customer must approve the sales deed before director approval (current status: ${row.CustomerApprovalStatus || "not sent"})` });
    }

    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const remarks = req.body?.Remarks || null;
    const result = await approvalTransition(
      "crm-sales-deed-director", id, CrmStatus.APPROVED, userEmail, req.user?.role, remarks, actorId(req),
      async (approvalTx) => {
        const current = (await approvalTx.request().input("id", sql.Int, id).query(`
          SELECT Status, SeniorApprovalStatus, CustomerApprovalStatus
          FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
        `)).recordset[0];
        if (!current || [CrmStatus.CANCELLED, CrmStatus.REGISTERED].includes(current.Status) ||
            current.SeniorApprovalStatus !== CrmStatus.APPROVED || current.CustomerApprovalStatus !== CrmStatus.APPROVED) {
          throw Object.assign(new Error("Senior and customer approvals must still be current before director approval"), { status: 409 });
        }
      },
      async (approvalTx) => {
        await approvalTx.request()
          .input("id", sql.Int, id)
          .input("ab", sql.Int, actorId(req))
          .input("rem", sql.NVarChar(sql.MAX), remarks)
          .query(`
            UPDATE dbo.CrmSalesDeed SET
              DirectorApprovedBy = @ab, DirectorApprovedAt = SYSDATETIME(), DirectorApprovalRemarks = @rem
            WHERE Id = @id AND DirectorApprovalStatus = '${CrmStatus.APPROVED}'
          `);
        const info = await approvalTx.request().input("id", sql.Int, id).query(`
          SELECT d.DeedNo, d.BookingId, b.AssignedTo, b.BookingNo
          FROM dbo.CrmSalesDeed d
          JOIN dbo.CrmBooking b ON b.Id = d.BookingId WHERE d.Id = @id
        `);
        const infoRow = info.recordset[0];
        await logCommunication(approvalTx, {
          bookingId: infoRow?.BookingId, direction: "Outbound",
          subject: `Sales deed ${infoRow?.DeedNo} director-approved`,
          summary: "Director approval complete — handover can now proceed.",
          createdBy: actorId(req),
        });
        await logDeedApprovalHistory(id, 'DirectorApprove', remarks, actorId(req), 'Staff', approvalTx);
      },
    );
    if (result.newStatus === CrmStatus.APPROVED) {
      const info = await pool0.request().input("id", sql.Int, id).query(`
        SELECT d.DeedNo, b.AssignedTo, b.BookingNo
        FROM dbo.CrmSalesDeed d JOIN dbo.CrmBooking b ON b.Id = d.BookingId WHERE d.Id = @id
      `);
      const infoRow = info.recordset[0];
      if (infoRow?.AssignedTo) {
        try {
          await emitNotification(pool0, infoRow.AssignedTo, "crm_sales_deed_director_approved",
            "Sales Deed Director-Approved",
            `${infoRow.DeedNo} (${infoRow.BookingNo}) has been director-approved — handover can now be scheduled.`,
            id, "crm_sales_deed");
        } catch (notifyErr) { console.error("[crm-sales-deed] director approval notification failed:", notifyErr.message); }
      }
    }
    res.json({ success: true, status: result.newStatus, ...result });
  } catch (e) {
    res.status(e.status || (e.message.includes("not authorized") ? 403 : 400)).json({ error: e.message });
  }
});

// 12. PUT /:id/director/reject
router.put("/:id/director/reject", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool0 = getPool();
    const deedRow = await pool0.request().input("id", sql.Int, id).query("SELECT * FROM dbo.CrmSalesDeed WHERE Id = @id");
    if (!deedRow.recordset.length) return res.status(404).json({ error: "Sale deed not found" });
    const deed = deedRow.recordset[0];
    const lock = await getDeedBookingLockReason(pool0, id);
    if (lock) return res.status(400).json({ error: `Cannot reject deed because ${lock}` });

    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const remarks = (req.body?.Remarks || "").trim();
    if (!remarks) return res.status(400).json({ error: "Rejection remarks are required: the deed goes back to legal to correct" });
    const result = await approvalTransition(
      "crm-sales-deed-director", id, CrmStatus.REJECTED, userEmail, req.user?.role, remarks, actorId(req),
      undefined, undefined, undefined,
      async (approvalTx) => {
        const current = (await approvalTx.request().input("id", sql.Int, id).query(`
          SELECT * FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
        `)).recordset[0];
        if (!current || [CrmStatus.CANCELLED, CrmStatus.REGISTERED].includes(current.Status) ||
            current.SeniorApprovalStatus !== CrmStatus.APPROVED || current.CustomerApprovalStatus !== CrmStatus.APPROVED) {
          throw Object.assign(new Error("The deed must still be live with Senior and customer approval before director rejection"), { status: 409 });
        }
        await sendDeedBackToLegal(approvalTx, current, { remarks, by: actorId(req), action: 'DirectorReject',
          setSql: "DirectorApprovalRemarks = @rem, SeniorApprovalStatus = NULL, SeniorApprovedBy = NULL, SeniorApprovedAt = NULL, SeniorApprovalRemarks = NULL" });
      },
    );
    res.json({ success: true, status: result.newStatus });
  } catch (e) {
    res.status(e.status || (e.message.includes("not authorized") ? 403 : 400)).json({ error: e.message });
  }
});

// 13. PUT /:id
router.put("/:id", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });

    const cur = await pool.request().input("id", sql.Int, id).query(`
      SELECT d.Status, d.RegistrationNo, d.ExecutedBy, d.DeedDate, d.RegistrationDeadline, d.BookingId, d.DeedNo, d.SentToCustomerAt,
             d.BookNo, d.PartNo, d.RegistrationDate, d.SubRegistrarOffice,
             d.DocCollectionDone, d.DeedDraftingDone, d.InternalApprovalDone, d.DirectorApprovalStatus, d.SeniorApprovalStatus, d.CustomerApprovalStatus,
             b.Status AS BookingStatus,
             CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmRegistry r WHERE r.SalesDeedId = d.Id AND r.Status = 'Completed') THEN 1 ELSE 0 END AS RegistryCompleted
      FROM dbo.CrmSalesDeed d JOIN dbo.CrmBooking b ON b.Id = d.BookingId
      WHERE d.Id = @id
    `);
    if (!cur.recordset.length) return res.status(404).json({ error: "Sale deed not found" });
    const row = cur.recordset[0];

    if (b.ExecutedBy !== undefined && b.ExecutedBy != null && !String(b.ExecutedBy).trim()) {
      return res.status(400).json({ error: "ExecutedBy must name the person who signed the deed" });
    }

    const activeErr = await requireApprovedBooking(pool, row.BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    if (row.Status === CrmStatus.CANCELLED) return res.status(400).json({ error: "The sale deed is cancelled: it can no longer be changed." });

    const CORE_FIELDS = ["DeedValue", "StampDuty", "RegistrationFee", "StampDutyCredit", "SubRegistrarOffice", "DeedDate"];
    const editingCoreFields = CORE_FIELDS.some((k) => b[k] !== undefined);
    if (editingCoreFields && row.SentToCustomerAt) {
      return res.status(400).json({ error: "Deed Value, Stamp Duty, Registration Fee, Stamp Duty Credit, Sub-Registrar Office and Deed Date can no longer be edited once the deed has been sent to the customer for approval." });
    }

    const registrationFields = ["RegistrationNo", "BookNo", "PartNo", "RegistrationDate", "SubRegistrarOffice"];
    if (row.RegistryCompleted || row.Status === CrmStatus.REGISTERED || row.RegistrationNo) {
      const normalize = (field, value) => {
        if (value == null || value === "") return null;
        if (field === "RegistrationDate") {
          const d = new Date(value);
          return Number.isNaN(d.getTime()) ? String(value) : d.toISOString().slice(0, 10);
        }
        return String(value).trim();
      };
      const changedRegistrationField = registrationFields.find((field) =>
        b[field] !== undefined && normalize(field, b[field]) !== normalize(field, row[field])
      );
      if (changedRegistrationField) {
        return res.status(409).json({ error: "Registration particulars come from the completed Registry and cannot be changed here" });
      }
    }

    // Execution is the deed's own signing event — the Senior → Customer →
    // Director approval chain exists specifically to clear it for that, so
    // it can't be reachable by just typing a name into ExecutedBy. Only
    // checked the first time it's set (row.ExecutedBy was empty) — an
    // already-Executed deed's ExecutedBy can still be corrected via ISNULL
    // below without re-litigating approvals that already happened.
    if (b.ExecutedBy && !row.ExecutedBy) {
      const execErr = await assertDeedReadyForExecution(pool, id);
      if (execErr) return res.status(400).json({ error: execErr });
    }

    if (b.RegistrationNo && !row.RegistrationNo) {
      const registry = await pool.request().input("bid", sql.Int, row.BookingId)
        .query("SELECT TOP 1 Status FROM dbo.CrmRegistry WHERE BookingId = @bid ORDER BY CASE WHEN Status = 'Cancelled' THEN 1 ELSE 0 END, Id DESC");
      if (!registry.recordset.length || registry.recordset[0].Status !== "Completed") {
        return res.status(400).json({ error: "Registration number can't be recorded until Registry is marked Completed (Query Payment must be Confirmed first)" });
      }
      if (row.DirectorApprovalStatus !== CrmStatus.APPROVED) {
        return res.status(400).json({ error: "Director must approve the sales deed before the registration number can be recorded" });
      }
    }

    const newRegDeadline = b.RegistrationDeadline !== undefined ? (b.RegistrationDeadline || null) : row.RegistrationDeadline;
    const newStatus = await deriveDeedStatus(pool, {
      storedStatus: row.Status,
      bookingStatus: row.BookingStatus,
      registrationNo: b.RegistrationNo || row.RegistrationNo,
      executedBy: b.ExecutedBy || row.ExecutedBy,
      deedDate: b.DeedDate || row.DeedDate,
      registrationDeadline: newRegDeadline,
    });

    // The main field update and the conditional "just executed → notify
    // customer" update below both touch this same row and must land
    // together: a failure between them previously could leave a deed
    // marked Executed with SentToCustomerAt still NULL, silently stranding
    // it — Customer Approval would never trigger and nothing would ever
    // surface that gap to staff.
    const tx = pool.transaction();
    await tx.begin();
    let sentToCustomerNow = false;
    try {
      const deedUpdate = await tx.request()
      .input("id",    sql.Int,  id)
      .input("expectedStatus", sql.NVarChar(30), row.Status || "")
      .input("expectedSenior", sql.NVarChar(30), row.SeniorApprovalStatus || "")
      .input("expectedCustomer", sql.NVarChar(30), row.CustomerApprovalStatus || "")
      .input("expectedDirector", sql.NVarChar(30), row.DirectorApprovalStatus || "")
      .input("expectedExecutedBy", sql.NVarChar(200), row.ExecutedBy || "")
      .input("expectedRegistrationNo", sql.NVarChar(100), row.RegistrationNo || "")
      .input("expectedSent", sql.Bit, row.SentToCustomerAt ? 1 : 0)
      .input("regno", sql.NVarChar(100), b.RegistrationNo || null)
      .input("bookno",sql.NVarChar(100), b.BookNo || null)
      .input("partno",sql.NVarChar(100), b.PartNo || null)
      .input("regdt", sql.Date, b.RegistrationDate || null)
      .input("posdt", sql.Date, b.PossessionDate || null)
      .input("regdl", sql.Date, b.RegistrationDeadline !== undefined ? (b.RegistrationDeadline || null) : row.RegistrationDeadline)
      .input("exby",  sql.NVarChar(200), b.ExecutedBy || null)
      .input("st",    sql.NVarChar(30), newStatus)
      .input("note",  sql.NVarChar(sql.MAX), b.Notes || null)
      .input("noteSet", sql.Bit, "Notes" in b ? 1 : 0)
      .input("dval",    sql.Decimal(18,2), b.DeedValue != null && b.DeedValue !== "" ? parseFloat(b.DeedValue) : null)
      .input("stamp",   sql.Decimal(18,2), b.StampDuty != null && b.StampDuty !== "" ? parseFloat(b.StampDuty) : null)
      .input("regfee",  sql.Decimal(18,2), b.RegistrationFee != null && b.RegistrationFee !== "" ? parseFloat(b.RegistrationFee) : null)
      .input("credit",  sql.Decimal(18,2), b.StampDutyCredit != null && b.StampDutyCredit !== "" ? parseFloat(b.StampDutyCredit) : null)
      .input("sro",     sql.NVarChar(255), b.SubRegistrarOffice || null)
      .input("ddt",     sql.Date, b.DeedDate || null)
      .input("dcdone",  sql.Bit, b.DocCollectionDone !== undefined ? (b.DocCollectionDone ? 1 : 0) : null)
      .input("dcdate",  sql.Date, b.DocCollectionDate !== undefined ? (b.DocCollectionDate || null) : null)
      .input("dcnotes", sql.NVarChar(sql.MAX), b.DocCollectionNotes !== undefined ? (b.DocCollectionNotes || null) : null)
      .input("dddone",  sql.Bit, b.DeedDraftingDone !== undefined ? (b.DeedDraftingDone ? 1 : 0) : null)
      .input("dddate",  sql.Date, b.DeedDraftingDate !== undefined ? (b.DeedDraftingDate || null) : null)
      .input("ddnotes", sql.NVarChar(sql.MAX), b.DeedDraftingNotes !== undefined ? (b.DeedDraftingNotes || null) : null)
      .input("iadone",  sql.Bit, b.InternalApprovalDone !== undefined ? (b.InternalApprovalDone ? 1 : 0) : null)
      .input("iadate",  sql.Date, b.InternalApprovalDate !== undefined ? (b.InternalApprovalDate || null) : null)
      .input("ianotes", sql.NVarChar(sql.MAX), b.InternalApprovalNotes !== undefined ? (b.InternalApprovalNotes || null) : null)
      .input("idx2dt",  sql.Date, b.Index2ReceivedDate !== undefined ? (b.Index2ReceivedDate || null) : null)
      .input("ub",      sql.Int,  actorId(req))
      .query(`
        UPDATE dbo.CrmSalesDeed SET
          RegistrationNo = ISNULL(@regno, RegistrationNo), BookNo = ISNULL(@bookno, BookNo),
          PartNo = ISNULL(@partno, PartNo), RegistrationDate = ISNULL(@regdt, RegistrationDate),
          PossessionDate = ISNULL(@posdt, PossessionDate), ExecutedBy = ISNULL(@exby, ExecutedBy),
          RegistrationDeadline = @regdl,
          DeedValue = ISNULL(@dval, DeedValue), StampDuty = ISNULL(@stamp, StampDuty),
          RegistrationFee = ISNULL(@regfee, RegistrationFee),
          StampDutyCredit = ISNULL(@credit, StampDutyCredit),
          SubRegistrarOffice = ISNULL(@sro, SubRegistrarOffice),
          DeedDate = ISNULL(@ddt, DeedDate),
          DocCollectionDone  = CASE WHEN @dcdone  IS NOT NULL THEN @dcdone  ELSE DocCollectionDone  END,
          DocCollectionDate  = CASE WHEN @dcdone  IS NOT NULL THEN @dcdate  ELSE DocCollectionDate  END,
          DocCollectionNotes = CASE WHEN @dcdone  IS NOT NULL THEN @dcnotes ELSE DocCollectionNotes END,
          DeedDraftingDone   = CASE WHEN @dddone  IS NOT NULL THEN @dddone  ELSE DeedDraftingDone   END,
          DeedDraftingDate   = CASE WHEN @dddone  IS NOT NULL THEN @dddate  ELSE DeedDraftingDate   END,
          DeedDraftingNotes  = CASE WHEN @dddone  IS NOT NULL THEN @ddnotes ELSE DeedDraftingNotes  END,
          InternalApprovalDone  = CASE WHEN @iadone IS NOT NULL THEN @iadone  ELSE InternalApprovalDone  END,
          InternalApprovalDate  = CASE WHEN @iadone IS NOT NULL THEN @iadate  ELSE InternalApprovalDate  END,
          InternalApprovalNotes = CASE WHEN @iadone IS NOT NULL THEN @ianotes ELSE InternalApprovalNotes END,
          Index2ReceivedDate = CASE WHEN @idx2dt IS NOT NULL THEN @idx2dt ELSE Index2ReceivedDate END,
          Status = @st, Notes = CASE WHEN @noteSet = 1 THEN @note ELSE Notes END, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
          AND ISNULL(Status, '') = @expectedStatus
          AND ISNULL(SeniorApprovalStatus, '') = @expectedSenior
          AND ISNULL(CustomerApprovalStatus, '') = @expectedCustomer
          AND ISNULL(DirectorApprovalStatus, '') = @expectedDirector
          AND ISNULL(ExecutedBy, '') = @expectedExecutedBy
          AND ISNULL(RegistrationNo, '') = @expectedRegistrationNo
          AND ((@expectedSent = 0 AND SentToCustomerAt IS NULL) OR (@expectedSent = 1 AND SentToCustomerAt IS NOT NULL))
      `);
      if (!deedUpdate.rowsAffected?.some((count) => count > 0)) {
        throw Object.assign(new Error("The deed changed while you were editing it; reload and reapply your changes"), { status: 409 });
      }

    const executedByJustSet = !row.ExecutedBy && b.ExecutedBy;
    const executedByCorrected = !!row.ExecutedBy && !!b.ExecutedBy
      && String(row.ExecutedBy).trim() !== String(b.ExecutedBy).trim();
    if (executedByJustSet) {
      const sent = await tx.request().input("id", sql.Int, id).query("SELECT SentToCustomerAt FROM dbo.CrmSalesDeed WHERE Id = @id");
      if (!sent.recordset[0].SentToCustomerAt) {
        await tx.request().input("id", sql.Int, id).query(`
          UPDATE dbo.CrmSalesDeed SET SentToCustomerAt = SYSDATETIME(), CustomerApprovalStatus = '${CrmStatus.PENDING}', CustomerApprovedAt = NULL
          WHERE Id = @id
        `);
        sentToCustomerNow = true;
      }
    }

      if (executedByJustSet) {
        await logDeedApprovalHistory(id, 'Executed', `Executed by ${String(b.ExecutedBy).trim()}`, actorId(req), 'Staff', tx);
      } else if (executedByCorrected) {
        await logDeedApprovalHistory(id, 'Execution corrected', `ExecutedBy corrected from "${String(row.ExecutedBy).trim()}" to "${String(b.ExecutedBy).trim()}"`, actorId(req), 'Staff', tx);
      }
      await tx.commit();
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw err;
    }

    // Side effects only, run after commit — never allowed to undo the field
    // update that already landed above.
    if (sentToCustomerNow) {
      try {
        await logCommunication(pool, {
          bookingId: row.BookingId, direction: "Outbound",
          subject: `Sales deed ${row.DeedNo} sent to customer`,
          summary: "Sales deed executed and shared with the customer via portal, awaiting their approval.",
          createdBy: actorId(req),
        });
        notifyBookingCustomers(row.BookingId, "salesDeedShared", { no: row.DeedNo });
      } catch (commErr) { console.error("[crm-sales-deed] executed logCommunication failed:", commErr.message); }
    }

    if (newStatus === CrmStatus.REGISTERED && !row.RegistrationNo) {
      try {
        const outcome = await postCrmSalesDeedStatutoryToGL(pool, id, req.user?.name || req.user?.email || "system");
        await recordGLPosting("crm-sales-deed", id, outcome, req.user?.name || req.user?.email || "system");
      } catch (glErr) {
        console.error("[crm-sales-deed] GL posting failed:", glErr.message);
        await recordGLPosting("crm-sales-deed", id, { failed: true, reason: glErr.message }, req.user?.name || req.user?.email || "system");
      }
    }

    res.json({ success: true, status: newStatus });
  } catch (e) {
    console.error("[unexpected error]", e);
    res.status(e.status || 500).json({ error: e.status ? e.message : "An internal error occurred. Please try again later." });
  }
});

// 14. POST /:id/documents/upload
router.post("/:id/documents/upload", requirePageRight("crm-sales-deed", "edit"), upload.array('files'), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const { DocumentType = 'Other', Label, IsMandatory = 0, Remarks } = req.body;
    // A cancelled deed or a closed booking first, with its own reason (rechecked under lock below).
    const lock = await getDeedBookingLockReason(pool, id);
    if (lock) return res.status(400).json({ error: `Cannot upload documents because ${lock}` });
    if (!(await requireAssignedLegalOrApprover(req, res, pool, id))) return;

    // Validate every file's actual bytes before writing any of them — a
    // signature failure on file 3 of 5 must not leave files 1-2 already
    // committed while the request as a whole reports an error.
    for (const file of req.files) {
      const sigErr = verifyFileMatchesDeclaredType(file);
      if (sigErr) return res.status(400).json({ error: `${file.originalname}: ${sigErr}` });
    }

    // Same all-or-nothing concern the pre-validation loop above already
    // documents for signature failures — but that only covers application-
    // level validation, not a genuine DB error mid-loop, which would still
    // leave earlier files in this batch committed with no rollback. Wrapped
    // so a failure on any file rolls the whole upload back.
    const tx = pool.transaction();
    await tx.begin();
    try {
      const deedRef = (await tx.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmSalesDeed WHERE Id = @id")).recordset[0];
      if (!deedRef) throw Object.assign(new Error("Deed not found"), { status: 404 });
      const booking = (await tx.request().input("bid", sql.Int, deedRef.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("Cannot upload documents because the booking is no longer active and approved"), { status: 409 });
      }
      const deed = (await tx.request().input("id", sql.Int, id).query(`
        SELECT VersionNo, Status, SeniorApprovalStatus, LegalExecutiveId FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!deed) throw Object.assign(new Error("Deed not found"), { status: 404 });
      const isApprover = await isApproverFor("crm-sales-deed-docs", actorId(req), req.user?.role);
      if (!isApprover && deed.LegalExecutiveId !== actorId(req)) {
        throw Object.assign(new Error("Only the assigned Legal Executive may upload documents"), { status: 403 });
      }
      if (deed.SeniorApprovalStatus === CrmStatus.APPROVED || [CrmStatus.CANCELLED, CrmStatus.EXECUTED, CrmStatus.REGISTERED].includes(deed.Status)) {
        throw Object.assign(new Error("The deed has advanced; send it back to Legal before changing its documents"), { status: 409 });
      }
      const vn = deed.VersionNo || 1;
      for (const file of req.files) {
        const b64 = file.buffer.toString('base64');
        const reqCheck = await tx.request()
          .input("did", sql.Int, id)
          .input("dt", sql.NVarChar(50), DocumentType)
          .query("SELECT TOP 1 Id FROM dbo.CrmSalesDeedDocument WITH (UPDLOCK, HOLDLOCK) WHERE SalesDeedId = @did AND DocumentType = @dt AND Status IN ('Requested', 'Rejected') AND IsMandatory = 1 ORDER BY CreatedAt ASC");

        // Fulfilling any pending mandatory request for this DocumentType, not
        // just a hardcoded 'DeedDraft' — the old check meant a mandatory
        // request for e.g. NOC or PowerOfAttorney (or a second DeedDraft
        // request after rejection) could never actually be fulfilled by this
        // endpoint; it would silently create an unrelated non-mandatory row
        // instead, permanently orphaning the real requirement.
        if (reqCheck.recordset.length > 0) {
          const reqDocId = reqCheck.recordset[0].Id;
          const updated = await tx.request()
            .input("docid", sql.Int, reqDocId)
            .input("did", sql.Int, id)
            .input("b64", sql.NVarChar(sql.MAX), b64)
            .input("fn", sql.NVarChar(255), file.originalname)
            .input("mt", sql.NVarChar(100), file.mimetype)
            .input("fs", sql.Int, file.size)
            .input("rem", sql.NVarChar(sql.MAX), Remarks || null)
            .input("ub", sql.Int, actorId(req))
            .query(`
              UPDATE dbo.CrmSalesDeedDocument SET
                FileBase64 = @b64, FileName = @fn, MimeType = @mt, FileSize = @fs,
                Status = 'Uploaded', UploadedByType = 'Staff', UploadedAt = SYSDATETIME(),
                Remarks = ISNULL(@rem, Remarks), UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
              WHERE Id = @docid AND EXISTS (
                SELECT 1 FROM dbo.CrmSalesDeed d WHERE d.Id = @did AND ISNULL(d.SeniorApprovalStatus, '') <> '${CrmStatus.APPROVED}'
                  AND d.Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.EXECUTED}', '${CrmStatus.REGISTERED}')
              )
            `);
          if (!updated.rowsAffected?.some((count) => count > 0)) {
            throw Object.assign(new Error("The deed advanced during upload; reload before changing its documents"), { status: 409 });
          }
        } else {
          const inserted = await tx.request()
            .input("did", sql.Int, id)
            .input("dt", sql.NVarChar(50), DocumentType)
            .input("lbl", sql.NVarChar(255), Label || file.originalname)
            .input("ism", sql.Bit, parseInt(IsMandatory, 10) || 0)
            .input("fn", sql.NVarChar(255), file.originalname)
            .input("mt", sql.NVarChar(100), file.mimetype)
            .input("fs", sql.Int, file.size)
            .input("b64", sql.NVarChar(sql.MAX), b64)
            .input("rem", sql.NVarChar(sql.MAX), Remarks || null)
            .input("vn", sql.Int, vn)
            .input("cb", sql.Int, actorId(req))
            .query(`
              INSERT INTO dbo.CrmSalesDeedDocument
                (SalesDeedId, DocumentType, Label, IsMandatory, Status, FileName, MimeType, FileSize, FileBase64,
                 UploadedByType, UploadedAt, Remarks, VersionNo, CreatedBy, CreatedAt)
              SELECT @did, @dt, @lbl, @ism, 'Uploaded', @fn, @mt, @fs, @b64,
                 'Staff', SYSDATETIME(), @rem, @vn, @cb, SYSDATETIME()
              WHERE EXISTS (SELECT 1 FROM dbo.CrmSalesDeed d WHERE d.Id = @did
                AND ISNULL(d.SeniorApprovalStatus, '') <> '${CrmStatus.APPROVED}'
                AND d.Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.EXECUTED}', '${CrmStatus.REGISTERED}'))
            `);
          if (!inserted.rowsAffected?.some((count) => count > 0)) {
            throw Object.assign(new Error("The deed advanced during upload; reload before changing its documents"), { status: 409 });
          }
        }
      }
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 14b. POST /:id/documents/request
// Creates a mandatory (or, if explicitly false, optional) document
// requirement dynamically — the one thing this module was missing. Until
// now the ONLY mandatory document a deed could ever have was the single
// 'DeedDraft' row auto-seeded at creation (see POST / below); if that row
// was ever consumed some other way, or a second/different mandatory
// document became necessary (a rejection needing a fresh copy, a NOC, a
// Power of Attorney), there was no way to ask for one — Senior Approval
// would permanently report "no mandatory documents requested yet" with no
// recovery path in the UI. Mirrors Agreement's own document-request flow.
router.post("/:id/documents/request", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const { DocumentType, Label, IsMandatory = true } = req.body;
    if (!DocumentType?.trim()) return res.status(400).json({ error: "DocumentType is required" });
    // A cancelled deed or a closed booking first, with its own reason (rechecked under lock below).
    const lock = await getDeedBookingLockReason(pool, id);
    if (lock) return res.status(400).json({ error: `Cannot request documents because ${lock}` });

    const tx = pool.transaction();
    await tx.begin();
    try {
      const deedRef = (await tx.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmSalesDeed WHERE Id = @id")).recordset[0];
      if (!deedRef) throw Object.assign(new Error("Deed not found"), { status: 404 });
      const booking = (await tx.request().input("bid", sql.Int, deedRef.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("Cannot request documents because the booking is no longer active and approved"), { status: 409 });
      }
      const deed = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status, SeniorApprovalStatus FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!deed) throw Object.assign(new Error("Deed not found"), { status: 404 });
      if (deed.SeniorApprovalStatus === CrmStatus.APPROVED || [CrmStatus.CANCELLED, CrmStatus.EXECUTED, CrmStatus.REGISTERED].includes(deed.Status)) {
        throw Object.assign(new Error("The deed has advanced; send it back to Legal before changing its document requirements"), { status: 409 });
      }
      const dup = await tx.request().input("did", sql.Int, id).input("dt", sql.NVarChar(50), DocumentType.trim())
        .query("SELECT TOP 1 Id FROM dbo.CrmSalesDeedDocument WITH (UPDLOCK, HOLDLOCK) WHERE SalesDeedId = @did AND DocumentType = @dt AND Status IN ('Requested', 'Uploaded')");
      if (dup.recordset.length) throw Object.assign(new Error(`A ${DocumentType} request is already open for this deed`), { status: 409 });
      const inserted = await tx.request()
        .input('did', sql.Int, id)
        .input('dt', sql.NVarChar(50), DocumentType.trim())
        .input('lbl', sql.NVarChar(255), Label?.trim() || DocumentType.trim())
        .input('ism', sql.Bit, IsMandatory ? 1 : 0)
        .input('cb', sql.Int, actorId(req))
        .query(`
          INSERT INTO dbo.CrmSalesDeedDocument (SalesDeedId, DocumentType, Label, IsMandatory, Status, RequestedBy, RequestedAt, VersionNo, CreatedBy, CreatedAt)
          SELECT @did, @dt, @lbl, @ism, 'Requested', @cb, SYSDATETIME(), 1, @cb, SYSDATETIME()
          WHERE EXISTS (SELECT 1 FROM dbo.CrmSalesDeed d WHERE d.Id = @did
            AND ISNULL(d.SeniorApprovalStatus, '') <> '${CrmStatus.APPROVED}'
            AND d.Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.EXECUTED}', '${CrmStatus.REGISTERED}'))
        `);
      if (!inserted.rowsAffected?.some((count) => count > 0)) throw Object.assign(new Error("The deed has advanced; reload before requesting documents"), { status: 409 });
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 15. POST /:id/documents/:docId/attach
router.post("/:id/documents/:docId/attach", requirePageRight("crm-sales-deed", "edit"), upload.single('file'), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const docId = parseId(req.params.docId);
    if (docId === null) return res.status(400).json({ error: "Invalid docId" });
    if (!(await requireAssignedLegalOrApprover(req, res, pool, id))) return;
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    const sigErr = verifyFileMatchesDeclaredType(req.file);
    if (sigErr) return res.status(400).json({ error: sigErr });

    const b64 = req.file.buffer.toString('base64');
    const tx = pool.transaction();
    await tx.begin();
    try {
      const deedRef = (await tx.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmSalesDeed WHERE Id = @id")).recordset[0];
      if (!deedRef) throw Object.assign(new Error("Sale deed not found"), { status: 404 });
      const booking = (await tx.request().input("bid", sql.Int, deedRef.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("The underlying booking is no longer active and approved"), { status: 409 });
      }
      const deed = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status, SeniorApprovalStatus, LegalExecutiveId FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!deed) throw Object.assign(new Error("Sale deed not found"), { status: 404 });
      const isApprover = await isApproverFor("crm-sales-deed-docs", actorId(req), req.user?.role);
      if (!isApprover && deed.LegalExecutiveId !== actorId(req)) {
        throw Object.assign(new Error("Only the assigned Legal Executive may upload documents"), { status: 403 });
      }
      if (deed.SeniorApprovalStatus === CrmStatus.APPROVED || [CrmStatus.CANCELLED, CrmStatus.EXECUTED, CrmStatus.REGISTERED].includes(deed.Status)) {
        throw Object.assign(new Error("The deed has advanced; send it back to Legal before replacing a document"), { status: 409 });
      }
      const doc = (await tx.request().input("docid", sql.Int, docId).input("did", sql.Int, id).query(`
        SELECT Id FROM dbo.CrmSalesDeedDocument WITH (UPDLOCK, HOLDLOCK) WHERE Id = @docid AND SalesDeedId = @did
      `)).recordset[0];
      if (!doc) throw Object.assign(new Error("Document not found"), { status: 404 });
      const attached = await tx.request()
        .input("docid", sql.Int, docId).input("did", sql.Int, id)
        .input("fn", sql.NVarChar(255), req.file.originalname)
        .input("mt", sql.NVarChar(100), req.file.mimetype)
        .input("fs", sql.Int, req.file.size).input("b64", sql.NVarChar(sql.MAX), b64)
        .input("ub", sql.Int, actorId(req))
        .query(`UPDATE dbo.CrmSalesDeedDocument SET
          FileBase64 = @b64, FileName = @fn, MimeType = @mt, FileSize = @fs,
          Status = 'Uploaded', UploadedByType = 'Staff', UploadedAt = SYSDATETIME(),
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @docid AND SalesDeedId = @did AND EXISTS (
            SELECT 1 FROM dbo.CrmSalesDeed d WHERE d.Id = @did
              AND ISNULL(d.SeniorApprovalStatus, '') <> '${CrmStatus.APPROVED}'
              AND d.Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.EXECUTED}', '${CrmStatus.REGISTERED}'))`);
      if (!attached.rowsAffected?.some((count) => count > 0)) throw Object.assign(new Error("The deed has advanced; reload before replacing a document"), { status: 409 });
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 16. GET /documents/file/:docId
// Route-audit finding: this had no permission gate at all beyond the
// blanket router.use(authMiddleware) — any authenticated user anywhere in
// the app, regardless of role or module rights, could iterate docId and
// download any Sale Deed document, unlike every sibling GET route in this
// file. Requires the same "view" right the rest of the module already does.
router.get("/documents/file/:docId", requirePageRight("crm-sales-deed", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const doc = await pool.request().input("docid", sql.Int, parseInt(req.params.docId, 10)).query(`
      SELECT FileName, MimeType, FileBase64 FROM dbo.CrmSalesDeedDocument WHERE Id = @docid
    `);
    if (!doc.recordset.length || !doc.recordset[0].FileBase64) return res.status(404).send("File not found");
    const row = doc.recordset[0];
    const buffer = Buffer.from(row.FileBase64, 'base64');
    res.setHeader('Content-Type', row.MimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${row.FileName || 'document'}"`);
    res.send(buffer);
  } catch (e) {
    res.status(500).send(e.message);
  }
});

// 17. PUT /:id/documents/:docId
// Review a document — the one action that turns "a file exists" into "staff
// actually checked it", which Execution now genuinely depends on
// (assertDeedReadyForExecution above). Validated the same way Agreement's
// equivalent review endpoint is: only a real reviewed state is accepted,
// rejecting requires saying why, and a deed already Executed/Registered
// can't have its documents silently re-reviewed after the fact.
router.put("/:id/documents/:docId", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const docId = parseId(req.params.docId);
    if (docId === null) return res.status(400).json({ error: "Invalid docId" });
    const { Status, Remarks } = req.body;

    if (Status !== undefined && !["Verified", "Rejected"].includes(Status)) {
      return res.status(400).json({ error: "Status must be Verified or Rejected" });
    }
    if (Status === "Rejected" && !Remarks?.trim()) {
      return res.status(400).json({ error: "Remarks are required when rejecting a document" });
    }
    // A cancelled deed or a closed booking first, with its own reason (rechecked under lock below).
    const lock = await getDeedBookingLockReason(pool, id);
    if (lock) return res.status(400).json({ error: `Cannot review documents because ${lock}` });

    const tx = pool.transaction();
    await tx.begin();
    try {
      const deedRef = (await tx.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmSalesDeed WHERE Id = @id")).recordset[0];
      if (!deedRef) {
        await tx.rollback();
        return res.status(404).json({ error: "Deed not found" });
      }
      const booking = (await tx.request().input("bid", sql.Int, deedRef.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
        await tx.rollback();
        return res.status(409).json({ error: "The booking is no longer active and approved" });
      }
      const deed = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status, SeniorApprovalStatus FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!deed) {
        await tx.rollback();
        return res.status(404).json({ error: "Deed not found" });
      }
      if (deed.Status === CrmStatus.CANCELLED) {
        await tx.rollback();
        return res.status(409).json({ error: "The sale deed is cancelled" });
      }
      if (Status !== undefined && ["Executed", "Registered"].includes(deed.Status)) {
        await tx.rollback();
        return res.status(409).json({ error: "Documents can no longer be reviewed once the deed has been Executed" });
      }
      if (Status === "Rejected" && deed.SeniorApprovalStatus === CrmStatus.APPROVED) {
        await tx.rollback();
        return res.status(409).json({ error: "The deed has Senior Approval; use the deed rework action before rejecting its documents" });
      }
      const document = (await tx.request().input("docid", sql.Int, docId).input("id", sql.Int, id).query(`
        SELECT FileBase64 FROM dbo.CrmSalesDeedDocument WITH (UPDLOCK, HOLDLOCK)
        WHERE Id = @docid AND SalesDeedId = @id
      `)).recordset[0];
      if (!document) {
        await tx.rollback();
        return res.status(404).json({ error: "Document not found on this deed" });
      }
      if (Status === "Verified" && !document.FileBase64) {
        await tx.rollback();
        return res.status(400).json({ error: "Upload the file before verifying this document." });
      }
      const reviewed = await tx.request()
        .input("docid", sql.Int, docId)
        .input("id", sql.Int, id)
        .input("st", sql.NVarChar(30), Status)
        .input("rem", sql.NVarChar(sql.MAX), Remarks)
        .input("ub", sql.Int, actorId(req))
        .query(`
          UPDATE dbo.CrmSalesDeedDocument SET
            Status = ISNULL(@st, Status), Remarks = ISNULL(@rem, Remarks), UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @docid AND SalesDeedId = @id
            AND EXISTS (SELECT 1 FROM dbo.CrmSalesDeed d WHERE d.Id = @id
              AND ISNULL(d.SeniorApprovalStatus, '') <> '${CrmStatus.APPROVED}'
              AND d.Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.REGISTERED}', 'Executed'))
            AND (ISNULL(@st, '') <> 'Verified' OR FileBase64 IS NOT NULL)
        `);
      if (!reviewed.rowsAffected?.some((count) => count > 0)) {
        throw Object.assign(new Error("The deed or document changed; reload before reviewing"), { status: 409 });
      }
      await tx.commit();
    } catch (txErr) {
      await tx.rollback().catch(() => {});
      throw txErr;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 18. DELETE /:id/documents/:docId
router.delete("/:id/documents/:docId", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const docId = parseId(req.params.docId);
    if (docId === null) return res.status(400).json({ error: "Invalid docId" });
    
    const tx = pool.transaction();
    await tx.begin();
    try {
      const deedRef = (await tx.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmSalesDeed WHERE Id = @id")).recordset[0];
      if (!deedRef) throw Object.assign(new Error("Deed not found"), { status: 404 });
      const booking = (await tx.request().input("bid", sql.Int, deedRef.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("Cannot delete documents because the underlying booking is no longer active and approved"), { status: 409 });
      }
      const deed = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status, SeniorApprovalStatus FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!deed) throw Object.assign(new Error("Deed not found"), { status: 404 });
      if (deed.SeniorApprovalStatus === CrmStatus.APPROVED || [CrmStatus.CANCELLED, CrmStatus.EXECUTED, CrmStatus.REGISTERED].includes(deed.Status)) {
        throw Object.assign(new Error("Cannot delete documents after senior approval or deed execution"), { status: 409 });
      }
      const doc = (await tx.request().input("docid", sql.Int, docId).input("id", sql.Int, id).query(`
        SELECT IsMandatory, Status FROM dbo.CrmSalesDeedDocument WITH (UPDLOCK, HOLDLOCK)
        WHERE Id = @docid AND SalesDeedId = @id
      `)).recordset[0];
      if (!doc) throw Object.assign(new Error("Document not found on this deed"), { status: 404 });
      if (doc.IsMandatory && doc.Status === "Requested") {
        throw Object.assign(new Error("Cannot delete a mandatory document request"), { status: 400 });
      }
      if (doc.IsMandatory) {
        await tx.request().input("docid", sql.Int, docId).input("did", sql.Int, id).input("ub", sql.Int, actorId(req)).query(`
          UPDATE dbo.CrmSalesDeedDocument SET FileBase64 = NULL, FileName = NULL, MimeType = NULL, FileSize = NULL,
            Status = 'Requested', UploadedByType = NULL, UploadedAt = NULL, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @docid AND SalesDeedId = @did AND EXISTS (
            SELECT 1 FROM dbo.CrmSalesDeed d WHERE d.Id = @did
              AND ISNULL(d.SeniorApprovalStatus, '') <> '${CrmStatus.APPROVED}'
              AND d.Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.EXECUTED}', '${CrmStatus.REGISTERED}'))
        `);
      } else {
        await tx.request().input("docid", sql.Int, docId).input("did", sql.Int, id).query(`
          DELETE dbo.CrmSalesDeedDocument WHERE Id = @docid AND SalesDeedId = @did
            AND EXISTS (SELECT 1 FROM dbo.CrmSalesDeed d WHERE d.Id = @did
              AND ISNULL(d.SeniorApprovalStatus, '') <> '${CrmStatus.APPROVED}'
              AND d.Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.EXECUTED}', '${CrmStatus.REGISTERED}'))
        `);
      }
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 19. POST /
router.post("/", requirePageRight("crm-sales-deed", "create"), validateBody(crmSalesDeedCreateSchema), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    if (!b.BookingId) return res.status(400).json({ error: "BookingId is required" });
    const bookingId = parseInt(b.BookingId, 10);
    if (!(await assertBookingAllowed(req, res, bookingId))) return;

    const allowed = await assertBookingProjectScope(req, res, bookingId);
    if (allowed === false) return;

    const activeErr = await requireApprovedBooking(pool, bookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    const agreement = await pool.request().input("bid", sql.Int, bookingId).query(`
      SELECT TOP 1 Id, Status
      FROM dbo.CrmAgreement
      WHERE BookingId = @bid
      ORDER BY CreatedAt DESC
    `);
    if (!agreement.recordset.length || agreement.recordset[0].Status !== CrmStatus.REGISTERED) {
      return res.status(400).json({ error: "Sale Deed requires the Agreement for Sale to be Registered first" });
    }
    if (b.AgreementId != null && b.AgreementId !== "" && Number(b.AgreementId) !== Number(agreement.recordset[0].Id)) {
      return res.status(400).json({ error: "The selected Agreement for Sale does not match this booking's registered agreement" });
    }

    const loanErr = await checkLoanProcessingCleared(pool, bookingId);
    if (loanErr) return res.status(400).json({ error: loanErr });

    const gate = await getProjectSaleGate(pool, bookingId);
    if (gate.requiresHandoverBeforeDeed) {
      const handover = await pool.request().input("bid", sql.Int, bookingId)
        .query("SELECT TOP 1 Status FROM dbo.CrmHandover WHERE BookingId = @bid ORDER BY CreatedAt DESC");
      if (!handover.recordset.length || handover.recordset[0].Status !== "Completed") {
        return res.status(400).json({ error: "For under-construction properties, physical possession (Handover) must be completed before the Sale Deed is prepared" });
      }
    }

    const deedNo = await getNextDocNumber(pool, "DEED", "DEED");
    const initialStatus = await deriveDeedStatus(pool, { deedDate: b.DeedDate || null, registrationDeadline: b.RegistrationDeadline || null });

    // The Deed row and its mandatory DeedDraft document placeholder are one
    // creation event — wrapped so a failure between them can't leave a deed
    // with no mandatory-document row, which would then never gate execution
    // (see PUT /:id's own execution-readiness check).
    const tx = pool.transaction();
    await tx.begin();
    let deedId;
    try {
      const result = await tx.request()
        .input("no",      sql.NVarChar(30),      deedNo)
        .input("bid",     sql.Int,               bookingId)
        .input("agid",    sql.Int,               agreement.recordset[0].Id)
        .input("val",     sql.Decimal(18,2),     b.DeedValue != null && b.DeedValue !== "" ? parseFloat(b.DeedValue) : null)
        .input("stamp",   sql.Decimal(18,2),     b.StampDuty != null && b.StampDuty !== "" ? parseFloat(b.StampDuty) : null)
        .input("regfee",  sql.Decimal(18,2),     b.RegistrationFee != null && b.RegistrationFee !== "" ? parseFloat(b.RegistrationFee) : null)
        .input("credit",  sql.Decimal(18,2),     b.StampDutyCredit != null && b.StampDutyCredit !== "" ? parseFloat(b.StampDutyCredit) : null)
        .input("sro",     sql.NVarChar(255),     b.SubRegistrarOffice || null)
        .input("dt",      sql.Date,              b.DeedDate || null)
        .input("regdl",   sql.Date,              b.RegistrationDeadline || null)
        // ExecutedBy is never accepted here — it's the deed's actual signing
        // event, which the Senior → Customer → Director approval chain exists
        // specifically to clear first (see assertDeedReadyForExecution above).
        // Accepting it at creation would let a deed reach "Executed" the
        // instant it's created, before any approval — the exact bypass this
        // whole gate exists to close. It can only ever be set afterward,
        // through the gated PUT /:id path.
        .input("exby",    sql.NVarChar(200),     null)
        .input("wit",     sql.NVarChar(500),     b.WitnessNames || null)
        .input("note",    sql.NVarChar(sql.MAX), b.Notes || null)
        .input("cb",      sql.Int,               actorId(req))
        .input("st",      sql.NVarChar(30),      initialStatus)

        .query(`
          INSERT INTO dbo.CrmSalesDeed
            (DeedNo, BookingId, AgreementId, DeedValue, StampDuty, RegistrationFee, StampDutyCredit, SubRegistrarOffice, DeedDate, RegistrationDeadline, ExecutedBy, WitnessNames, Status, Notes, CreatedBy, CreatedAt)
          OUTPUT INSERTED.Id
          VALUES (@no, @bid, @agid, @val, @stamp, @regfee, @credit, @sro, @dt, @regdl, @exby, @wit, @st, @note, @cb, SYSDATETIME())
        `);

      deedId = result.recordset[0].Id;

      await tx.request()
        .input('did', sql.Int, deedId)
        .input('cb', sql.Int, actorId(req))
        .query(`
          INSERT INTO dbo.CrmSalesDeedDocument
            (SalesDeedId, DocumentType, Label, IsMandatory, Status, RequestedBy, RequestedAt, VersionNo, CreatedBy, CreatedAt)
          VALUES (@did, 'DeedDraft', 'Sale Deed Draft (Physical Legal Document)', 1, 'Requested', @cb, SYSDATETIME(), 1, @cb, SYSDATETIME())
        `);

      // Stamp duty payment is one per booking. When a cancelled deed is redone, the payment moves to the new deed (its
      // figures are the new deed's). One not yet confirmed starts again, so the customer is told the new amount; a
      // confirmed amount carries forward only when it covers the replacement deed's net payable.
      await tx.request().input("bid", sql.Int, bookingId).input("did", sql.Int, deedId).input("ub", sql.Int, actorId(req)).query(`
        UPDATE qp SET SalesDeedId = @did,
               Status = CASE WHEN covered.KeepConfirmed = 1 THEN qp.Status ELSE 'Pending' END,
               ConfirmedAt = CASE WHEN covered.KeepConfirmed = 1 THEN qp.ConfirmedAt ELSE NULL END,
               ConfirmedBy = CASE WHEN covered.KeepConfirmed = 1 THEN qp.ConfirmedBy ELSE NULL END,
               ConfirmedAmount = CASE WHEN covered.KeepConfirmed = 1 THEN qp.ConfirmedAmount ELSE NULL END,
               UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        FROM dbo.CrmQueryPayment qp
        CROSS APPLY (
          SELECT CASE WHEN qp.Status = 'Confirmed' AND ISNULL(qp.ConfirmedAmount, 0) >= (
            SELECT ISNULL(d.StampDuty, 0) + ISNULL(d.RegistrationFee, 0) - ISNULL(d.StampDutyCredit, 0)
            FROM dbo.CrmSalesDeed d WHERE d.Id = @did
          ) THEN 1 ELSE 0 END AS KeepConfirmed
        ) covered
        WHERE qp.BookingId = @bid
          AND (qp.SalesDeedId IS NULL OR EXISTS (SELECT 1 FROM dbo.CrmSalesDeed o WHERE o.Id = qp.SalesDeedId AND o.Status = 'Cancelled'))
      `);

      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }

    try {
      await maybeAutoCreateLegalMilestone(pool, bookingId, actorId(req));
    } catch (e) {
      console.error("[crm-sales-deed] legal milestone auto-start failed:", e.message);
    }

    res.status(201).json({ success: true, id: deedId, DeedNo: deedNo });
  } catch (e) {
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique"))
      return res.status(409).json({ error: "A sale deed already exists for this booking" });
    console.error("[crm-sales-deed] POST error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 20. PUT /:id/proxy-customer-approve
const PROXY_METHODS_SD = ["Phone", "InPerson", "Email", "WhatsApp", "Other"];
router.put("/:id/proxy-customer-approve", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool  = getPool();
    const id    = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const { ProxyMethod, ProxyRemarks } = req.body;

    if (!ProxyMethod || !PROXY_METHODS_SD.includes(ProxyMethod)) {
      return res.status(400).json({ error: `ProxyMethod is required. Must be one of: ${PROXY_METHODS_SD.join(", ")}` });
    }
    if (!ProxyRemarks?.trim()) return res.status(400).json({ error: "ProxyRemarks are required" });

    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, SeniorApprovalStatus, CustomerApprovalStatus, SentToCustomerAt, DeedNo, BookingId FROM dbo.CrmSalesDeed WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Sales deed not found" });
    const row = cur.recordset[0];
    const lock = await getDeedBookingLockReason(pool, id);
    if (lock) return res.status(400).json({ error: `Cannot record the customer's response because ${lock}` });
    if ([CrmStatus.CANCELLED, CrmStatus.REGISTERED].includes(row.Status) || row.SeniorApprovalStatus !== CrmStatus.APPROVED) {
      return res.status(409).json({ error: "The deed is no longer awaiting a customer response" });
    }
    if (!row.SentToCustomerAt) return res.status(400).json({ error: "Sales deed has not been sent to the customer yet" });
    if (row.CustomerApprovalStatus === CrmStatus.APPROVED) return res.status(400).json({ error: "Sales deed already approved" });

    const tx = pool.transaction();
    await tx.begin();
    try {
      const booking = (await tx.request().input("bid", sql.Int, row.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("The booking is no longer active and approved"), { status: 409 });
      }
      const current = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status, SeniorApprovalStatus, CustomerApprovalStatus, SentToCustomerAt
        FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!current || [CrmStatus.CANCELLED, CrmStatus.REGISTERED].includes(current.Status)
        || current.SeniorApprovalStatus !== CrmStatus.APPROVED || !current.SentToCustomerAt
        || current.CustomerApprovalStatus === CrmStatus.APPROVED) {
        throw Object.assign(new Error("The deed is no longer awaiting a customer response"), { status: 409 });
      }
      const decision = await tx.request().input("id", sql.Int, id)
        .input("expected", sql.NVarChar(30), current.CustomerApprovalStatus).query(`
        UPDATE dbo.CrmSalesDeed SET
          CustomerApprovalStatus = '${CrmStatus.APPROVED}',
          CustomerApprovedAt = SYSDATETIME(),
          CustomerRecheckRemarks = NULL,
          DirectorApprovalStatus = '${CrmStatus.PENDING}'
        WHERE Id = @id AND CustomerApprovalStatus = @expected AND SentToCustomerAt IS NOT NULL
          AND SeniorApprovalStatus = '${CrmStatus.APPROVED}' AND Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.REGISTERED}')
      `);
      if (!decision.rowsAffected?.some((count) => count > 0)) {
        throw Object.assign(new Error("The customer's response changed; reload before recording approval"), { status: 409 });
      }

      await logCommunication(tx, {
        bookingId: row.BookingId, direction: "Inbound",
        subject: `Customer approved sales deed ${row.DeedNo} (via ${ProxyMethod})`,
        summary: `Staff recorded customer approval on their behalf via ${ProxyMethod}. ${ProxyRemarks.trim()}`,
      });
      await logDeedApprovalHistory(id, 'CustomerApprove', `Recorded by staff (${ProxyMethod}): ${ProxyRemarks.trim()}`, actorId(req), 'Staff', tx);
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }

    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 21. PUT /:id/proxy-customer-recheck
router.put("/:id/proxy-customer-recheck", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool  = getPool();
    const id    = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const { ProxyMethod, ProxyRemarks } = req.body;

    if (!ProxyMethod || !PROXY_METHODS_SD.includes(ProxyMethod)) {
      return res.status(400).json({ error: `ProxyMethod is required. Must be one of: ${PROXY_METHODS_SD.join(", ")}` });
    }
    if (!ProxyRemarks?.trim()) return res.status(400).json({ error: "ProxyRemarks (customer's concern) are required for a recheck" });

    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, SeniorApprovalStatus, CustomerApprovalStatus, SentToCustomerAt, DeedNo, BookingId FROM dbo.CrmSalesDeed WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Sales deed not found" });
    const row = cur.recordset[0];
    const lock = await getDeedBookingLockReason(pool, id);
    if (lock) return res.status(400).json({ error: `Cannot record the customer's response because ${lock}` });
    if ([CrmStatus.CANCELLED, CrmStatus.REGISTERED].includes(row.Status) || row.SeniorApprovalStatus !== CrmStatus.APPROVED) {
      return res.status(409).json({ error: "The deed is no longer awaiting a customer response" });
    }
    if (!row.SentToCustomerAt) return res.status(400).json({ error: "Sales deed has not been sent to the customer yet" });
    if (row.CustomerApprovalStatus === CrmStatus.APPROVED) return res.status(400).json({ error: "Sales deed already approved — cannot record a recheck" });

    const tx = pool.transaction();
    await tx.begin();
    try {
      const booking = (await tx.request().input("bid", sql.Int, row.BookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
        throw Object.assign(new Error("The booking is no longer active and approved"), { status: 409 });
      }
      const current = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Status, SeniorApprovalStatus, CustomerApprovalStatus, SentToCustomerAt
        FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!current || [CrmStatus.CANCELLED, CrmStatus.REGISTERED].includes(current.Status)
        || current.SeniorApprovalStatus !== CrmStatus.APPROVED || !current.SentToCustomerAt
        || current.CustomerApprovalStatus === CrmStatus.APPROVED) {
        throw Object.assign(new Error("The deed is no longer awaiting a customer response"), { status: 409 });
      }
      const decision = await tx.request().input("id", sql.Int, id)
        .input("expected", sql.NVarChar(30), current.CustomerApprovalStatus)
        .input("rem", sql.NVarChar(sql.MAX), ProxyRemarks.trim()).query(`
        UPDATE dbo.CrmSalesDeed SET
          CustomerApprovalStatus = 'RecheckRequested',
          CustomerApprovedAt = NULL,
          CustomerRecheckRemarks = @rem
        WHERE Id = @id AND CustomerApprovalStatus = @expected AND SentToCustomerAt IS NOT NULL
          AND SeniorApprovalStatus = '${CrmStatus.APPROVED}' AND Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.REGISTERED}')
      `);
      if (!decision.rowsAffected?.some((count) => count > 0)) {
        throw Object.assign(new Error("The customer's response changed; reload before recording a recheck"), { status: 409 });
      }

      await logCommunication(tx, {
        bookingId: row.BookingId, direction: "Inbound",
        subject: `Customer requested recheck on sales deed ${row.DeedNo} (via ${ProxyMethod})`,
        summary: `Staff recorded customer recheck request via ${ProxyMethod}. Concern: ${ProxyRemarks.trim()}`,
      });
      await logDeedApprovalHistory(id, 'CustomerRecheck', `Recorded by staff (${ProxyMethod}): ${ProxyRemarks.trim()}`, actorId(req), 'Staff', tx);
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }

    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// 22. PUT /:id/cancel
router.put("/:id/cancel", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });

    const cur = await pool.request().input("id", sql.Int, id).query(`SELECT Status, BookingId FROM dbo.CrmSalesDeed WHERE Id = @id`);
    if (!cur.recordset.length) return res.status(404).json({ error: "Deed not found" });

    const currentStatus = cur.recordset[0].Status;
    if (['Registered', 'Cancelled'].includes(currentStatus)) {
      return res.status(400).json({ error: `Cannot cancel a deed in status '${currentStatus}'` });
    }

    // The deed's open registry appointment goes with it (decided 2026-10-14):
    // left open, completing it later marked the CANCELLED deed Registered.
    const tx = pool.transaction();
    await tx.begin();
    let closedRegistries = [];
    try {
      const booking = (await tx.request().input("bid", sql.Int, cur.recordset[0].BookingId).query(`
        SELECT Id, Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      // A deed can always be cancelled, also once its booking is closed: closing a booking does not close its deed,
      // and a deed left live on a dead booking would otherwise stay open for good.
      if (!booking) throw Object.assign(new Error("Booking not found"), { status: 404 });
      const currentDeedResult = await tx.request().input("id", sql.Int, id).input("bid", sql.Int, booking.Id).query(`
        SELECT Status FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id AND BookingId = @bid
      `);
      const currentDeed = currentDeedResult.recordset[0];
      if (!currentDeed || ["Registered", "Cancelled"].includes(currentDeed.Status)) {
        throw Object.assign(new Error(`Cannot cancel a deed in status '${currentDeed?.Status || "missing"}'`), { status: 409 });
      }
      const cancelled = await tx.request()
        .input("id", sql.Int, id)
        .input("ub", sql.Int, actorId(req))
        .query(`UPDATE dbo.CrmSalesDeed SET Status = 'Cancelled', UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
                WHERE Id = @id AND Status NOT IN ('Registered', 'Cancelled')`);
      if (!cancelled.rowsAffected?.some((count) => count > 0)) {
        throw Object.assign(new Error("The deed status changed; reload before cancelling"), { status: 409 });
      }
      closedRegistries = (await tx.request().input("id", sql.Int, id).input("ub", sql.Int, actorId(req))
        .query(`UPDATE dbo.CrmRegistry SET Status = 'Cancelled', CancelledReason = N'Sale deed cancelled', CancelledAt = SYSDATETIME(),
                  CancelledBy = @ub, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
                OUTPUT INSERTED.Id
                WHERE SalesDeedId = @id AND Status NOT IN ('Completed', 'Cancelled')`)).recordset.map((r) => r.Id);
      for (const rid of closedRegistries) await logRegistryHistory(rid, 'Cancelled', 'Sale deed cancelled', actorId(req), 'Staff', tx);
      await logDeedApprovalHistory(id, 'Cancelled', 'Sale deed cancelled by staff', actorId(req), 'Staff', tx);
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw txErr;
    }

    res.json({ success: true, status: 'Cancelled', registriesCancelled: closedRegistries.length });
  } catch (e) {
    console.error("[crm-sales-deed] cancel error:", e.message);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /documents/all — cross-deed document register (mirrors crmAgreements.js GET /documents/all).
// Shows every CrmSalesDeedDocument across all deeds so a documents clerk can work from one
// register instead of opening each deed individually. Filterable by Status and DocumentType.
router.get("/documents/all", requirePageRight("crm-sales-deed", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { status, documentType } = req.query;
    const req0 = pool.request();
    const conds = [];
    if (status) { req0.input("st", sql.NVarChar(30), status); conds.push("d.Status = @st"); }
    if (documentType) { req0.input("dt", sql.NVarChar(100), documentType); conds.push("d.DocumentType = @dt"); }
    if (req.projectScope) conds.push(projectPredicate(req.projectScope, "b.ProjectId", "").trim());
    const where = conds.length ? "WHERE " + conds.join(" AND ") : "";
    const result = await req0.query(`
      SELECT
        d.Id, d.SalesDeedId, d.DocumentType, d.Label, d.IsMandatory,
        d.FileName, CASE WHEN d.FileBase64 IS NOT NULL THEN 1 ELSE 0 END AS HasFile,
        d.FileSize, d.MimeType, d.Status, d.Remarks, d.CreatedAt,
        sd.DeedNo, sd.Status AS DeedStatus,
        sd.SeniorApprovalStatus, sd.CustomerApprovalStatus, sd.DirectorApprovalStatus,
        sd.LegalExecutiveId, le.name AS LegalExecutiveName,
        b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName
      FROM dbo.CrmSalesDeedDocument d
      JOIN dbo.CrmSalesDeed sd ON sd.Id = d.SalesDeedId
      JOIN dbo.CrmBooking b ON b.Id = sd.BookingId
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
      LEFT JOIN dbo.Users le ON le.id = sd.LegalExecutiveId
      ${where}
      ORDER BY d.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-sales-deed] GET documents/all error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /documents/:docId/audit — review history for a single deed document
// (mirrors crmAgreements.js GET /documents/:docId/audit).
router.get("/documents/:docId/audit", requirePageRight("crm-sales-deed", "view"), async (req, res) => {
  try {
    const docId = parseId(req.params.docId);
    if (docId === null) return res.status(400).json({ error: "Invalid docId" });
    const result = await getPool().request().input("id", sql.Int, docId).query(`
      SELECT al.Id, al.Field, al.OldValue, al.NewValue, al.ChangedAt, al.ChangedBy, u.name AS ChangedByName
      FROM dbo.CrmAuditLog al
      LEFT JOIN dbo.Users u ON u.id = al.ChangedBy
      WHERE al.EntityType = 'SalesDeedDocument' AND al.EntityId = @id
      ORDER BY al.ChangedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-sales-deed] GET documents/:docId/audit error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /documents/bulk-review — review multiple documents from across different deeds
// in one call (mirrors crmAgreements.js PUT /documents/bulk-review). Each document is
// validated independently so one bad row never blocks the rest; the response reports
// exactly which ids succeeded and which were skipped and why.
router.put("/documents/bulk-review", requirePageRight("crm-sales-deed", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const actor = actorId(req);
    const { docIds, status, remarks } = req.body || {};
    if (!Array.isArray(docIds) || !docIds.length) return res.status(400).json({ error: "docIds is required" });
    if (!["Verified", "Rejected"].includes(status)) return res.status(400).json({ error: "status must be Verified or Rejected" });
    if (status === "Rejected" && !String(remarks || "").trim()) return res.status(400).json({ error: "Remarks are required to reject" });

    const results = { succeeded: [], skipped: [] };
    const scope = req.projectScope ? projectPredicate(req.projectScope, "b.ProjectId", "AND") : "";
    for (const rawId of docIds) {
      const docId = parseId(rawId);
      if (docId === null) {
        results.skipped.push({ docId: rawId, reason: "Invalid document id" });
        continue;
      }
      try {
        const rowTx = pool.transaction();
        await rowTx.begin();
        try {
          const ref = (await rowTx.request().input("id", sql.Int, docId).query(`
            SELECT d.SalesDeedId, sd.BookingId, b.ProjectId
            FROM dbo.CrmSalesDeedDocument d
            JOIN dbo.CrmSalesDeed sd ON sd.Id = d.SalesDeedId
            JOIN dbo.CrmBooking b ON b.Id = sd.BookingId
            WHERE d.Id = @id ${scope}
          `)).recordset[0];
          if (!ref) throw Object.assign(new Error("Document not found"), { skip: true });
          const booking = (await rowTx.request().input("bid", sql.Int, ref.BookingId).query(`
            SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
          `)).recordset[0];
          if (!booking || !booking.IsActive || booking.Status !== CrmStatus.APPROVED) {
            throw Object.assign(new Error("Locked: the underlying booking is no longer active and approved"), { skip: true });
          }
          const deed = (await rowTx.request().input("did", sql.Int, ref.SalesDeedId).query(`
            SELECT Status, SeniorApprovalStatus FROM dbo.CrmSalesDeed WITH (UPDLOCK, HOLDLOCK) WHERE Id = @did
          `)).recordset[0];
          if (!deed || deed.Status === CrmStatus.CANCELLED) {
            throw Object.assign(new Error("Locked: the sale deed is cancelled or missing"), { skip: true });
          }
          if (deed.SeniorApprovalStatus === CrmStatus.APPROVED) {
            throw Object.assign(new Error("Locked: send the deed back to Legal before reviewing documents"), { skip: true });
          }
          if ([CrmStatus.EXECUTED, CrmStatus.REGISTERED].includes(deed.Status)) {
            throw Object.assign(new Error("Cannot review documents on an Executed/Registered deed"), { skip: true });
          }
          const row = (await rowTx.request().input("id", sql.Int, docId).query(`
            SELECT Status, FileBase64 FROM dbo.CrmSalesDeedDocument WITH (UPDLOCK, HOLDLOCK)
            WHERE Id = @id AND SalesDeedId = ${ref.SalesDeedId}
          `)).recordset[0];
          if (!row) throw Object.assign(new Error("Document not found"), { skip: true });
          if (status === "Verified" && !row.FileBase64) {
            throw Object.assign(new Error("Not uploaded yet"), { skip: true });
          }
          const updated = await rowTx.request()
            .input("id", sql.Int, docId)
            .input("st", sql.NVarChar(30), status)
            .input("rem", sql.NVarChar(sql.MAX), remarks || null)
            .input("ub", sql.Int, actor)
            .query(`UPDATE dbo.CrmSalesDeedDocument SET Status = @st, Remarks = ISNULL(@rem, Remarks), UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
              WHERE Id = @id AND SalesDeedId = ${ref.SalesDeedId} AND (@st <> 'Verified' OR FileBase64 IS NOT NULL)
                AND EXISTS (SELECT 1 FROM dbo.CrmSalesDeed d WHERE d.Id = ${ref.SalesDeedId}
                  AND ISNULL(d.SeniorApprovalStatus, '') <> '${CrmStatus.APPROVED}'
                  AND d.Status NOT IN ('${CrmStatus.CANCELLED}', '${CrmStatus.EXECUTED}', '${CrmStatus.REGISTERED}'))`);
          if (!updated.rowsAffected?.some((count) => count > 0)) {
            throw Object.assign(new Error("Deed or document changed; reload before reviewing"), { skip: true });
          }

          if (status !== row.Status) {
            await logCrmAudit(rowTx, "SalesDeedDocument", docId, actor, [{ field: "Status", oldVal: row.Status, newVal: status }]);
          }
          await rowTx.commit();
        } catch (rowTxErr) {
          try { await rowTx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
          throw rowTxErr;
        }
        results.succeeded.push(docId);
      } catch (innerErr) {
        results.skipped.push({ docId, reason: innerErr.message || "Review failed" });
      }
    }
    res.json(results);
  } catch (e) {
    console.error("[crm-sales-deed] PUT documents/bulk-review error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

module.exports = router;
