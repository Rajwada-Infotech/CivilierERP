const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const { unitPrice, rateSqlType, sumMoney, round2 } = require("../services/bookingUnits");
const { MILESTONE_COVER_APPLY, COVER_IS_OVERDUE_SQL, COVER_MISSING_SQL, sentBackFilterSql } = require("../services/crmAttentionConditions");
const { returnLeadToPool } = require("../services/saHandoff");
const { CrmStatus, DEAD_BOOKING_STATUSES, CANCELLATION_DROPPED_SQL, REFUND_CLOSED_SQL, PROPERTY_CHANGE_CLOSED_SQL } = require("../constants/crmStatuses");
const multer = require("multer");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
// Project access (dbo.UserProjectAccess / RoleProjectAccess): a restricted user
// gets 403 on any booking outside their projects. Lists filter the same way.
const { projectParamGuard, projectPredicate, projectAllowed } = require("../services/projectScope");
router.param("id", projectParamGuard("SELECT ProjectId FROM dbo.CrmBooking WHERE Id = @id"));
// A unit change request (:rid) by its old booking's project; its handlers also check the new booking's project
// (loadUnitChangeForAction), since a request spans two projects.
router.param("rid", projectParamGuard("SELECT SourceProjectId AS ProjectId FROM dbo.CrmPropertyChangeRequest WHERE Id = @id"));
const { getPool, sql } = require("../db");
const { getRedis } = require("../redis");
const { triggerBookingConfirmed } = require("../services/communicationTriggers");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const allowRoles = require("../middleware/role");
const { actorId, requireUserEmail, isSaAdmin, MARKETING_HEAD_MODULE } = require("../services/saAccess");
const { usersNamedInStep } = require("../services/approvalService");
const { FULL_ACCESS_ROLES } = require("../middleware/role");
const { applyPagination } = require("../services/crmListPagination");
const { logCrmAudit } = require("../services/crmAudit");
const { emitNotification } = require("../services/notify");
const { getIo } = require("../socket");
const { bumpCacheVersion } = require("../redis");
const { guardAndConvertHold, placeHoldIfNeeded } = require("../services/crmHoldService");
const { getNextDocNumber } = require("../services/docNumber");
const { requireActiveBooking, recalculateRemainingMilestones, resolveNocType, getProjectSaleGate, resolveOcCcGate } = require("../services/crmWorkflowGuards");
const { generateInvoicePdf, getInvoicePdfBuffer } = require("../services/invoicePdf");
const { normalizeRole } = require("../middleware/role");
const { recalculateBookingGst } = require("../services/crmGst");
const { verifyFileMatchesDeclaredType } = require("../services/fileSignature");
const { postCrmInvoiceToGL } = require("../services/crmLedger");
const { recordGLPosting, getWorkflow } = require("../services/approvalService");
// Bookings land in Pending on creation and only ever reach Approved/Rejected
// through this shared engine — gated to admin/super_admin/marketing_head via
// the Admin Approval Inbox, same as every other CRM approval flow.
const { transition: approvalTransition } = require("../services/approvalService");
const { createCrmApplicationRecord, createCrmBookingRecord, CrmCreationError, generateMilestonesForBooking, resolveApplicationPaymentPlan, reallocateBookingLines, rebuildLandSchedule } = require("../services/crmEntityCreation");
const { logStatusChange, advanceApplicationStatus } = require("../services/crmApplicationWorkflow");
const { getBookingFunding, onAccountWithAvailableSql } = require("../services/crmPaymentFunding");
const { requireApprover } = require("../middleware/requireApprover");
const { sortNatural } = require("../utils/routeHelpers");
// Data Review (checklist + Verify & Send for Approval): whoever Approval Setup names for
// "crm-booking-verification", or a super admin. Fixing a flagged item (resubmit) stays with Edit.
const VERIFY = requireApprover("crm-booking-verification", "a booking's data review");

// Keep the fixed Booking Amount line aligned with CrmBooking.BookingAmount.
// recalculateRemainingMilestones intentionally excludes Milestone 1, so this
// explicit update must happen before redistributing the later installments.
async function syncBookingAmountMilestone(poolOrTx, bookingId) {
  const booking = (await poolOrTx.request().input("bid", sql.Int, bookingId).query(`
    SELECT BookingAmount, ISNULL(NULLIF(GrandTotal, 0), TotalValue) AS GrandTotal
    FROM dbo.CrmBooking WHERE Id = @bid
  `)).recordset[0];
  const amount = Number(booking?.BookingAmount || 0);
  const grandTotal = Number(booking?.GrandTotal || 0);
  const milestone = (await poolOrTx.request().input("bid", sql.Int, bookingId).query(`
    SELECT TOP 1 Id, AmountPaid, Status
    FROM dbo.CrmPaymentMilestone
    WHERE BookingId = @bid AND MilestoneNo = 1
      AND ExtraChargeId IS NULL AND ParkingAllotmentId IS NULL
    ORDER BY Id
  `)).recordset[0];
  if (!milestone || milestone.Status === "Waived") return false;

  const amountDue = Math.max(amount, Number(milestone.AmountPaid || 0));
  const percent = grandTotal > 0 ? Math.round((amountDue / grandTotal) * 10000) / 100 : 0;
  await poolOrTx.request()
    .input("id", sql.Int, milestone.Id)
    .input("amount", sql.Decimal(18, 2), amountDue)
    .input("percent", sql.Decimal(5, 2), percent)
    .query(`
      UPDATE dbo.CrmPaymentMilestone SET
        AmountDue = @amount,
        [Percent] = @percent,
        Status = CASE WHEN AmountPaid >= @amount THEN '${CrmStatus.PAID}' ELSE '${CrmStatus.PENDING}' END,
        DemandStatus = CASE WHEN AmountPaid >= @amount THEN '${CrmStatus.PAID}' ELSE '${CrmStatus.PENDING}' END,
        DemandNo = CASE WHEN AmountPaid >= @amount THEN DemandNo ELSE NULL END,
        DemandRaisedOn = CASE WHEN AmountPaid >= @amount THEN DemandRaisedOn ELSE NULL END,
        DemandNotes = CASE WHEN AmountPaid >= @amount THEN DemandNotes ELSE NULL END,
        DemandRaisedAt = CASE WHEN AmountPaid >= @amount THEN DemandRaisedAt ELSE NULL END,
        PaidDate = CASE WHEN AmountPaid >= @amount THEN PaidDate ELSE NULL END,
        UpdatedAt = SYSDATETIME()
      WHERE Id = @id
    `);
  return milestone.Id;
}
const {
  getStageState,
  submitForApproval,
  approveStageRequest,
  rejectStageRequest,
  stageLabel,
  STAGE_REVIEW,
  STAGE_CONFIRMED,
} = require("../services/crmBookingStageService");
// The merged Data Review checklist (formerly the Application's own Level-1
// gate) — see the "Data Review checklist" comment block below for why this
// now lives here instead.
const { ensureChecklistRows, checkItem, uncheckItem, flagItem, resubmitItem, CHECKLIST_ITEMS } = require("../services/crmApplicationChecklist");
const { createMoneyReceiptAfterDataReview, refreshUnsentMoneyReceipt } = require("../services/crmMoneyReceiptWorkflow");

router.use(authMiddleware);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, cb) => {
    const ALLOWED = [
      "application/pdf", "image/jpeg", "image/png", "image/webp",
      "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "text/plain",
    ];
    if (ALLOWED.includes(file.mimetype)) return cb(null, true);
    cb(new Error("File type not allowed"));
  },
});

const bookingDownstreamSql = `
  SELECT
    (SELECT COUNT(*) FROM dbo.CrmWelcomeCall WHERE BookingId = @bid) AS WelcomeCalls,
    (SELECT COUNT(*) FROM dbo.CrmAgreement WHERE BookingId = @bid) AS Agreements,
    (SELECT COUNT(*) FROM dbo.CrmLegalMilestone WHERE BookingId = @bid) AS LegalMilestones,
    (SELECT COUNT(*) FROM dbo.CrmSalesDeed WHERE BookingId = @bid) AS SalesDeeds,
    (SELECT COUNT(*) FROM dbo.CrmLoanDetail WHERE BookingId = @bid AND SanctionStatus NOT IN ('NotApplied', 'Rejected', 'Closed')) AS ActiveLoans,
    (SELECT COUNT(*) FROM dbo.CrmNoc WHERE BookingId = @bid AND Status NOT IN ('Rejected')) AS Nocs,
    (SELECT COUNT(*) FROM dbo.CrmPrePossession WHERE BookingId = @bid) AS PrePossession,
    (SELECT COUNT(*) FROM dbo.CrmPossessionNotice WHERE BookingId = @bid) AS PossessionNotices,
    (SELECT COUNT(*) FROM dbo.CrmHandover WHERE BookingId = @bid) AS Handovers,
    (SELECT COUNT(*) FROM dbo.CrmServiceTicket WHERE BookingId = @bid) AS ServiceTickets,
    (SELECT COUNT(*) FROM dbo.CrmQueryPayment WHERE BookingId = @bid) AS QueryPayments,
    (SELECT COUNT(*) FROM dbo.CrmRegistry WHERE BookingId = @bid) AS RegistryRecords,
    (SELECT COUNT(*) FROM dbo.CrmInvoice WHERE BookingId = @bid AND Status <> 'Void') AS Invoices,
    -- A money receipt still Pending (no Finance payment made from it) does not
    -- block: deleting the booking cancels it (softDeleteBooking).
    (SELECT COUNT(*) FROM dbo.CrmMoneyReceipt WHERE BookingId = @bid AND Status <> 'Rejected'
       AND NOT (Status = 'Pending' AND ReceivedPaymentId IS NULL)) AS MoneyReceipts,
    (SELECT COUNT(*) FROM dbo.CrmOnAccountPayment WHERE BookingId = @bid) AS OnAccountPayments,
    (SELECT COUNT(*) FROM dbo.CrmPaymentReceipt r JOIN dbo.CrmPaymentMilestone m ON m.Id = r.MilestoneId WHERE m.BookingId = @bid) AS PaymentReceipts,
    (SELECT COUNT(*) FROM dbo.ReceivedPayment rp
      WHERE (rp.CrmBookingId = @bid OR rp.CrmMilestoneId IN (SELECT Id FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid))
        AND ISNULL(rp.RPStatus, '') <> 'Rejected') AS ReceivedPayments,
    (SELECT COUNT(*) FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid AND (AmountPaid > 0 OR Status IN ('Paid', 'Waived'))) AS PaidMilestones,
    (SELECT COUNT(*) FROM dbo.CrmCancellation WHERE BookingId = @bid AND Status IN ('Pending', 'FinancePending')) AS ActiveCancellations,
    (SELECT COUNT(*) FROM dbo.CrmBookingAmendmentRequest WHERE BookingId = @bid AND Status = 'Pending') AS PendingAmendments
`;

// Returns true (and sends a 409) when the booking is frozen, so callers can
// do: if (await assertNotFrozen(pool, id, res)) return;
async function assertNotFrozen(pool, id, res) {
  const r = await pool.request().input("id", sql.Int, id)
    .query("SELECT IsFrozen, FreezeReason, FreezeExpiresAt FROM dbo.CrmBooking WHERE Id = @id");
  const b = r.recordset[0];
  if (!b?.IsFrozen) return false;
  // Auto-lift if the freeze expiry has passed — same logic as requireActiveBooking.
  if (b.FreezeExpiresAt && new Date(b.FreezeExpiresAt) < new Date()) {
    pool.request().input("id", sql.Int, id).query(
      "UPDATE dbo.CrmBooking SET IsFrozen=0, FrozenAt=NULL, FrozenBy=NULL, FreezeReason=NULL, FreezeExpiresAt=NULL, UpdatedAt=SYSDATETIME() WHERE Id=@id"
    ).catch(() => {});
    return false;
  }
  res.status(409).json({
    error: `Booking is currently frozen${b.FreezeReason ? ": " + b.FreezeReason : ""}. Contact an admin to unfreeze before making changes.`,
  });
  return true;
}

// Flow-progress flags (HasWelcomeCall / BankDetailsComplete / Agreement*)
// drive the list page's single "next step" action — the UI is never allowed
// to jump ahead to a later step than the record has actually reached.
const BOOKING_SELECT = `
  SELECT
    b.Id, b.BookingNo, b.ApplicationId, b.UnitId, b.ProjectId,
    (SELECT COUNT(*) FROM dbo.CrmBookingUnit bu WHERE bu.BookingId = b.Id AND bu.Status = N'Active') AS ActiveUnitCount,
    -- A plot (land) sale: no parking, no flat areas, no GST. Every screen
    -- that shows a booking reads this one flag instead of guessing.
    CAST(CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmBookingPlot bpx WHERE bpx.BookingId = b.Id) THEN 1 ELSE 0 END AS BIT) AS IsPlotSale,
    CAST(ISNULL(b.IsParkingOnly, 0) AS BIT) AS IsParkingOnly,
    -- Display names: always read from master tables so a rename in Block/Project
    -- Master is immediately reflected on every booking without a data migration.
    -- The stored snapshot column is the COALESCE fallback for legacy rows only.
    COALESCE(proj.name,     b.ProjectName) AS ProjectName,
    proj.entity_type AS ProjectType,
    b.CompanyId,
    COALESCE(um.UnitName,   b.UnitNo)    AS UnitNo,
    COALESCE(blk.BlockName, b.BlockName) AS BlockName,
    -- A plot booking has no UnitId, so um is NULL; fall back to the block
    -- the booking itself carries (migration 519).
    COALESCE(um.BlockId, b.BlockId) AS BlockId,
    b.FloorName,
    COALESCE(um.UnitType,   b.UnitType, (SELECT TOP 1 k.Name FROM dbo.CrmConstructedAssetKind k WHERE k.Code = um.UnitKind))  AS UnitType,
    b.AreaSqFt,
    b.CarpetAreaSqFt, b.BuiltUpAreaSqFt, b.SuperBuiltUpAreaSqFt, b.OpenTerraceAreaSqFt,
    b.RatePerSqFt, b.TotalValue, b.BookingAmount, b.TokenType, b.TokenValue,
    -- What approvers need to judge the price: the unit's list rate, how far
    -- the offered rate is below it, and whether a typed total departs from
    -- rate x area (a lump sum that no longer matches the rate shown).
    um.RatePerSqFt AS ListRatePerSqFt,
    CASE WHEN um.RatePerSqFt > 0 AND b.RatePerSqFt IS NOT NULL
         THEN CAST(ROUND((um.RatePerSqFt - b.RatePerSqFt) * 100.0 / um.RatePerSqFt, 2) AS DECIMAL(9,2)) END AS DiscountPercent,
    CAST(CASE WHEN b.RatePerSqFt > 0 AND b.AreaSqFt > 0
              AND ABS(ISNULL(b.TotalValue, 0) - ROUND(b.AreaSqFt * b.RatePerSqFt, 0)) > 1 THEN 1 ELSE 0 END AS BIT) AS TotalDiffersFromRate,
    b.PaymentPlanId, b.BookingDate, b.HsnCode,
    b.PaymentMode, b.AssignedTo, b.Status, b.Notes, b.IsActive,
    b.ParkingTotal, b.ExtraChargesTotal, b.GrandTotal,
    b.UnitParkingGstRate, b.UnitGstAmount, b.ParkingGstAmount, b.UnitParkingGstAmount, b.ExtraWorkGstAmount, b.TotalGstAmount,
    b.ReadyForApprovalAt, b.WorkflowStage, b.StageRemarks, b.RejectedFromStage,
    b.RejectedBy, b.RejectedAt, b.MarketingHeadApprovedAt, b.MarketingHeadApprovedBy,
    b.DirectorApprovedAt, b.DirectorApprovedBy, b.ConfirmedAt, b.ConfirmedBy,
    b.CreatedAt, b.UpdatedAt,
    b.IsFrozen, b.FrozenAt, b.FrozenBy, b.FreezeReason, b.FreezeExpiresAt,
    a.ApplicationNo, a.ApplicantName, a.Mobile, a.Email, a.LeadId,
    u.name  AS AssigneeName,
    cu.name AS CreatedByName,
    pp.PlanName AS PaymentPlanName,
    comp.name AS CompanyName,
    -- Must match the outcome the real prerequisite gate requires
    -- (validateAgreementPreparationPrerequisites in crmWorkflowGuards.js,
    -- and crmWelcomeCalls.js's own status check) -- a logged call with any
    -- other outcome (NotReachable/Busy/VoiceMail/SwitchedOff/RequestedCallback)
    -- must NOT be treated as the step being done, or the Bookings page tells
    -- staff to move on to Bank Details while Agreement auto-create stays
    -- silently blocked behind an outcome they were never told to fix.
    CAST(CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmWelcomeCall wc WHERE wc.BookingId = b.Id AND wc.Outcome = 'Welcomed') THEN 1 ELSE 0 END AS BIT) AS HasWelcomeCall,
    CAST(CASE WHEN EXISTS (
      SELECT 1 FROM dbo.CrmCustomerBankDetail bd WHERE bd.BookingId = b.Id
        AND NULLIF(LTRIM(RTRIM(ISNULL(bd.BankName, ''))), '') IS NOT NULL
        AND NULLIF(LTRIM(RTRIM(ISNULL(bd.AccountNo, ''))), '') IS NOT NULL
        AND NULLIF(LTRIM(RTRIM(ISNULL(bd.IfscCode, ''))), '') IS NOT NULL
        AND NULLIF(LTRIM(RTRIM(ISNULL(bd.AccountHolderName, ''))), '') IS NOT NULL
        AND NULLIF(LTRIM(RTRIM(ISNULL(bd.PanNo, ''))), '') IS NOT NULL
        AND NULLIF(LTRIM(RTRIM(ISNULL(bd.AadhaarNo, ''))), '') IS NOT NULL
        AND NULLIF(LTRIM(RTRIM(ISNULL(bd.Occupation, ''))), '') IS NOT NULL
    ) THEN 1 ELSE 0 END AS BIT) AS BankDetailsComplete,
    -- The list's "next step" chip must not offer Agreement before Milestone 1
    -- (Booking Amount) is actually Paid — validateAgreementPreparationPrerequisites
    -- (crmWorkflowGuards.js) hard-blocks agreement prep on exactly this.
    (SELECT TOP 1 Status FROM dbo.CrmPaymentMilestone WHERE BookingId = b.Id AND MilestoneNo = 1 AND ExtraChargeId IS NULL AND ParkingAllotmentId IS NULL ORDER BY Id) AS Milestone1Status,
    -- The real ledger sweep (Status='Paid') only fires automatically once the
    -- WHOLE booking is funded, but the customer's money for Milestone 1 is
    -- genuinely in hand the moment on-account covers its own amount — the
    -- same virtual-coverage check validateAgreementPreparationPrerequisites
    -- uses, so the chip and the actual gate never disagree.
    CAST(CASE WHEN EXISTS (
       SELECT 1 FROM dbo.CrmPaymentMilestone m1 WHERE m1.BookingId = b.Id AND m1.MilestoneNo = 1 AND m1.ExtraChargeId IS NULL AND m1.ParkingAllotmentId IS NULL
         AND (m1.Status IN ('${CrmStatus.PAID}', 'Waived')
              OR ISNULL(m1.AmountPaid, 0) + ISNULL((SELECT SUM(oa.AvailableAmount) FROM ${onAccountWithAvailableSql("oa")}
                WHERE oa.BookingId = b.Id), 0) >= ISNULL(m1.AmountDue, 0))
     ) THEN 1 ELSE 0 END AS BIT) AS Milestone1VirtuallyCovered,
    ag.Id AS AgreementId, ag.SeniorApprovalStatus, ag.CustomerApprovalStatus,
    ag.AgreementDate, ag.DateApprovalStatus, ag.Status AS AgreementStatus,
    ag.AfsStampDuty, ag.AfsRegistrationFee,
    (SELECT COUNT(*) FROM dbo.CrmPaymentMilestone m WHERE m.BookingId = b.Id AND m.Status = '${CrmStatus.PENDING}') AS PendingMilestoneCount,
    (SELECT ISNULL(SUM(AmountPaid),0) FROM dbo.CrmPaymentMilestone WHERE BookingId = b.Id) AS TotalCleared,
    -- Every CRM payment now lands in CrmOnAccountPayment first (see
    -- applyCrmMilestonePaymentApproval / applyCrmOnAccountPaymentApproval in
    -- crmPayments.js) — this is the single source of truth for "held, not
    -- yet applied to a milestone." CrmMoneyReceipt (a separate, older
    -- receipt-document table) used to be added on top of this figure, but
    -- every approved payment now gets BOTH a CrmMoneyReceipt row AND a
    -- CrmOnAccountPayment row for the exact same money — adding them
    -- double-counted every on-account deposit (confirmed: booking 77 showed
    -- ₹20,000 on-account for a real ₹10,000 deposit).
    (SELECT ISNULL(SUM(oa.AvailableAmount),0) FROM ${onAccountWithAvailableSql("oa")}
      WHERE oa.BookingId = b.Id) AS ApprovedOnAccount,
    -- Post-agreement lifecycle flags — mirror GET /:id/lifecycle's own gates
    -- exactly (agRegistered/sdDone/hoDone/regDone/mutDone there) so this
    -- list's "next step" chip stops falsely declaring "All Steps Complete"
    -- the moment payments+agreement clear, when NOC/Handover/Sale Deed/
    -- Registry/Mutation haven't even started yet.
    CAST(CASE WHEN ag.Status = '${CrmStatus.REGISTERED}' THEN 1 ELSE 0 END AS BIT) AS AgreementRegistered,
    CAST(CASE WHEN lastNoc.LastNocStatus = 'Issued' THEN 1 ELSE 0 END AS BIT) AS NocIssued,
    CAST(CASE WHEN ho.HandoverStatus = 'Completed' THEN 1 ELSE 0 END AS BIT) AS HandoverDone,
    CAST(CASE WHEN sd.DirectorApprovalStatus = '${CrmStatus.APPROVED}' THEN 1 ELSE 0 END AS BIT) AS SalesDeedDone,
    sd.DeedStatus,
    CAST(CASE WHEN reg.RegistryStatus = 'Completed' THEN 1 ELSE 0 END AS BIT) AS RegistryDone,
    CAST(CASE WHEN mut.MutationStatus = 'Approved' THEN 1 ELSE 0 END AS BIT) AS MutationDone
  FROM dbo.CrmBooking b
  JOIN  dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.UnitMaster um   ON um.Id   = b.UnitId
  LEFT JOIN dbo.BlockMaster blk ON blk.Id  = COALESCE(um.BlockId, b.BlockId)
  LEFT JOIN dbo.enterprise  proj ON proj.id = b.ProjectId AND proj.business_type = 'P'
  LEFT JOIN dbo.Users u  ON u.id  = b.AssignedTo
  LEFT JOIN dbo.Users cu ON cu.id = b.CreatedBy
  LEFT JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = b.PaymentPlanId
  LEFT JOIN dbo.enterprise comp ON comp.id = b.CompanyId AND comp.business_type = 'C'
  OUTER APPLY (
    SELECT TOP 1 Id, SeniorApprovalStatus, CustomerApprovalStatus,
                 AgreementDate, DateApprovalStatus, Status,
                 AfsStampDuty, AfsRegistrationFee
    FROM dbo.CrmAgreement
    WHERE BookingId = b.Id ORDER BY CreatedAt DESC
  ) ag
  OUTER APPLY (
    SELECT TOP 1 Status AS DeedStatus, DirectorApprovalStatus
    FROM dbo.CrmSalesDeed
    WHERE BookingId = b.Id ORDER BY CreatedAt DESC
  ) sd
  -- Same "last non-Rejected NOC, else resolve by loan financing" logic as
  -- resolveNocType() in crmWorkflowGuards.js — kept in sync deliberately so
  -- this chip and the real NOC-type gate never disagree.
  OUTER APPLY (
    SELECT TOP 1 NocType AS LastNocType, Status AS LastNocStatus
    FROM dbo.CrmNoc WHERE BookingId = b.Id AND Status <> 'Rejected' ORDER BY CreatedAt DESC
  ) lastNoc
  OUTER APPLY (
    SELECT TOP 1 Status AS HandoverStatus FROM dbo.CrmHandover WHERE BookingId = b.Id ORDER BY CreatedAt DESC
  ) ho
  OUTER APPLY (
    SELECT TOP 1 Status AS RegistryStatus FROM dbo.CrmRegistry WHERE BookingId = b.Id ORDER BY CreatedAt DESC
  ) reg
  OUTER APPLY (
    SELECT TOP 1 Status AS MutationStatus FROM dbo.CrmMutation WHERE BookingId = b.Id ORDER BY CreatedAt DESC
  ) mut
`;

// GET / — all bookings. By default, Cancelled/Rejected bookings are
// excluded — every "select a booking" dropdown across the CRM (Legal
// Milestones, NOC, Sales Deed, Pre-Possession, Possession Notice, Payments,
// Service Tickets, Brokerage, Communication Log, Handover) calls this with
// no params and previously kept offering cancelled bookings as if they were
// still live. The main Bookings management page (which needs to show and
// filter to Cancelled/Rejected for record-keeping) passes
// ?includeCancelled=1 to opt back in; an explicit ?status=X always wins.
// The booking pickers on the finance and legal pages read this list, so their rights read it too (it used to need the
// Bookings page's own right, and those pickers came up empty without it).
const BOOKING_PICKER_RIGHTS = ["crm-bookings", "crm-payments", "crm-money-receipts", "crm-invoices", "crm-refunds",
  "crm-loan-details", "crm-brokerage", "crm-parking-booking", "crm-customer-bank-details", "crm-afs-query-payment", "crm-afs-registry"];
// The columns the bookings list sorts by (?sortKey=), each a fixed expression — never the raw parameter.
const BOOKING_SORT = {
  CreatedAt: "b.CreatedAt",
  BookingNo: "b.BookingNo",
  BookingDate: "b.BookingDate",
  Customer: "a.ApplicantName",
  Status: "b.Status",
  Value: "b.GrandTotal",
};

router.get("/", requireAnyPageRight(BOOKING_PICKER_RIGHTS, "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { status, applicationId, includeCancelled, deleted, search } = req.query;
    const companyId = req.query.companyId ? parseInt(req.query.companyId, 10) : null;
    const projectId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
    const blockId = req.query.blockId ? parseInt(req.query.blockId, 10) : null;
    // Rows, total and per-status counts share one set of inputs and conditions (the total used to repeat the
    // filters without the project scope, so a restricted user's pages didn't add up).
    const reqs = [pool.request(), pool.request(), pool.request()];
    const req0 = reqs[0];
    const bind = (name, type, value) => reqs.forEach((r) => r.input(name, type, value));
    const showDeleted = deleted === "1" || deleted === "true";
    const conds = [showDeleted ? "b.IsActive = 0" : "b.IsActive = 1"];
    if (req.projectScope) conds.push(projectPredicate(req.projectScope, "b.ProjectId", "").trim());
    if (applicationId) { bind("appId", sql.Int, parseInt(applicationId)); conds.push("b.ApplicationId = @appId"); }
    if (companyId) { bind("companyId", sql.Int, companyId); conds.push("b.CompanyId = @companyId"); }
    if (projectId) { bind("projectId", sql.Int, projectId); conds.push("b.ProjectId = @projectId"); }
    if (blockId) { bind("blockId", sql.Int, blockId); conds.push("b.BlockId = @blockId"); }
    if (req.query.isParkingOnly === "1" || req.query.isParkingOnly === "true") {
      conds.push("ISNULL(b.IsParkingOnly, 0) = 1");
    }
    if (search) {
      bind("search", sql.NVarChar(200), `%${search}%`);
      conds.push("(a.ApplicantName LIKE @search OR a.Mobile LIKE @search OR b.BookingNo LIKE @search OR COALESCE(um.UnitName, b.UnitNo) LIKE @search)");
    }
    // The status counts cover every status under the other filters, so the figures don't change with the status pick.
    const countsWhere = `WHERE ${conds.join(" AND ")}`;
    const sentBackCond = status ? sentBackFilterSql(status, "b.Id", "BookingId") : null;
    if (sentBackCond) {
      // "Sent back" / "Resubmitted" — the shared rule, not a status column.
      conds.push(sentBackCond);
    } else if (status) {
      bind("st", sql.NVarChar(30), status);
      conds.push("b.Status = @st");
    } else if (!includeCancelled) {
      conds.push(`b.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}`);
    }
    const where = `WHERE ${conds.join(" AND ")}`;

    if (!req.query.page) {
      const result = await req0.query(`${BOOKING_SELECT} ${where} ORDER BY b.CreatedAt DESC`);
      return res.json(result.recordset);
    }

    const { page, pageSize, offset } = applyPagination(req);
    req0.input("offset", sql.Int, offset);
    req0.input("pageSize", sql.Int, pageSize);
    const FROM = `FROM dbo.CrmBooking b JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId`;
    // Sorted by a column the list offers (?sortKey=&sortDir=), newest first by default.
    const sortCol = Object.hasOwn(BOOKING_SORT, req.query.sortKey) ? BOOKING_SORT[req.query.sortKey] : BOOKING_SORT.CreatedAt;
    const ORDER = `ORDER BY ${sortCol} ${req.query.sortDir === "asc" ? "ASC" : "DESC"}, b.Id DESC`;
    const [result, countResult, statusResult] = await Promise.all([
      req0.query(`${BOOKING_SELECT} ${where} ${ORDER} OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`),
      reqs[1].query(`SELECT COUNT(*) AS total ${FROM} ${where}`),
      reqs[2].query(`SELECT b.Status, COUNT(*) AS n, SUM(CASE WHEN b.IsFrozen = 1 THEN 1 ELSE 0 END) AS frozen ${FROM} ${countsWhere} GROUP BY b.Status`),
    ]);
    const statusCounts = Object.fromEntries(statusResult.recordset.map((r) => [r.Status, r.n]));
    const frozen = statusResult.recordset.reduce((s, r) => s + (r.frozen || 0), 0);
    res.json({ rows: result.recordset, total: countResult.recordset[0].total, page, pageSize, statusCounts, frozen });
  } catch (e) {
    console.error("[crm-bookings] GET error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// Villa ready — offer to plot owner: villas built on SOLD plots whose owner
// has neither booked nor applied for the villa yet. Each row is one decision
// for CRM: the owner buys the villa, sells the plot back, or resells it.
router.get("/villa-offers", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const request = pool.request();
    const conds = ["u.IsActive = 1"];
    if (req.projectScope) conds.push(projectPredicate(req.projectScope, "u.ProjectId", "").trim());
    if (req.query.projectId != null) {
      const pid = parseId(req.query.projectId);
      if (pid === null) return res.status(400).json({ error: "Invalid projectId" });
      request.input("pid", sql.Int, pid);
      conds.push("u.ProjectId = @pid");
    }
    const live = (alias) => `${alias}.IsActive = 1 AND ${alias}.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}`;
    const liveAppStatuses = `(N'Rejected', N'Cancelled', N'Expired', N'Converted')`;
    const rows = (await request.query(`
      SELECT DISTINCT u.Id AS UnitId, u.UnitName, u.ProjectId, u.BlockId, COALESCE(lb.CompanyId, e.company_id) AS CompanyId, e.name AS ProjectName, vt.Code AS VillaTypeCode, vt.Name AS VillaTypeName,
             (SELECT STRING_AGG(x.PlotName, N', ') FROM (
                SELECT DISTINCT p2.PlotName
                FROM dbo.PlotMaster p2
                JOIN dbo.CrmBookingPlot bp2 ON bp2.PlotId = p2.Id AND bp2.Status = N'Active' AND bp2.BookingId = lb.Id
                WHERE p2.ConvertedUnitId = u.Id AND p2.IsActive = 1
              ) x) AS PlotName,
             lb.Id AS LandBookingId, lb.BookingNo AS LandBookingNo, a.CustomerId, c.CustomerName, c.Mobile,
             -- What the owner still owes on the plot booking: its unpaid milestones less the money already held on
             -- account for it (the same available on-account figure the payment pages and resale cases count).
             (SELECT CASE WHEN d.Due > oa.Held THEN d.Due - oa.Held ELSE 0 END
                FROM (SELECT ISNULL(SUM(CASE WHEN m.AmountDue > ISNULL(m.AmountPaid, 0) THEN m.AmountDue - ISNULL(m.AmountPaid, 0) ELSE 0 END), 0) AS Due FROM dbo.CrmPaymentMilestone m
                       WHERE m.BookingId = lb.Id AND m.Status NOT IN (N'Paid', N'Waived')) d
                CROSS JOIN (SELECT ISNULL(SUM(o.AvailableAmount), 0) AS Held FROM ${onAccountWithAvailableSql("o")}
                       WHERE o.BookingId = lb.Id) oa) AS LandDue
      FROM dbo.UnitMaster u
      JOIN dbo.PlotMaster p ON p.ConvertedUnitId = u.Id AND p.IsActive = 1
      JOIN dbo.CrmBookingPlot bp ON bp.PlotId = p.Id AND bp.Status = N'Active'
      JOIN dbo.CrmBooking lb ON lb.Id = bp.BookingId AND ${live("lb")}
      JOIN dbo.CrmApplication a ON a.Id = lb.ApplicationId
      LEFT JOIN dbo.CrmCustomer c ON c.Id = a.CustomerId
      LEFT JOIN dbo.enterprise e ON e.id = u.ProjectId
      LEFT JOIN dbo.VillaTypeMaster vt ON vt.Id = u.VillaTypeId
      WHERE ${conds.join(" AND ")}
        -- Not already claimed by any direct or multi-unit booking, application, or active unit hold.
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmBooking vb WHERE vb.UnitId = u.Id AND ${live("vb")})
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmBookingUnit bu JOIN dbo.CrmBooking vb2 ON vb2.Id = bu.BookingId
                         WHERE bu.UnitId = u.Id AND bu.Status = N'Active' AND ${live("vb2")})
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmApplication va WHERE va.PreferredUnitId = u.Id AND va.IsActive = 1
                          AND va.Status NOT IN ${liveAppStatuses})
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmApplicationUnit au JOIN dbo.CrmApplication va2 ON va2.Id = au.ApplicationId
                         WHERE au.UnitId = u.Id AND au.Status = N'Active' AND va2.IsActive = 1 AND va2.Status NOT IN ${liveAppStatuses})
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmInventoryHold uh
                         WHERE uh.EntityType = N'Unit' AND uh.EntityId = u.Id AND uh.Status = N'Active'
                           AND uh.HoldUntil >= SYSDATETIME())
        -- Every active source plot under this villa must be held by the same plot owner (assertVillaBuyerOwnsLand).
        AND NOT EXISTS (
          SELECT 1 FROM dbo.PlotMaster p_req
          WHERE p_req.ConvertedUnitId = u.Id AND p_req.IsActive = 1
            AND NOT EXISTS (
              SELECT 1 FROM dbo.CrmBookingPlot bp_req
              JOIN dbo.CrmBooking lb_req ON lb_req.Id = bp_req.BookingId AND ${live("lb_req")}
              JOIN dbo.CrmApplication a_req ON a_req.Id = lb_req.ApplicationId
              WHERE bp_req.PlotId = p_req.Id AND bp_req.Status = N'Active' AND a_req.CustomerId = a.CustomerId
            )
        )
        -- Do not offer a villa whose plot booking is currently pending cancellation or unit change.
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmCancellation cxl WHERE cxl.BookingId = lb.Id AND cxl.Status = N'Pending')
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmPropertyChangeRequest pcr
                         WHERE (pcr.SourceBookingId = lb.Id OR pcr.TargetBookingId = lb.Id)
                           AND pcr.Status NOT IN ${require("../constants/crmStatuses").PROPERTY_CHANGE_CLOSED_SQL})
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmUnitResale r
                          LEFT JOIN dbo.PlotMaster rp ON rp.Id = r.PlotId AND rp.IsActive = 1
                         WHERE r.IsActive = 1 AND r.Status NOT IN (N'Completed', N'Cancelled')
                           -- a case on this villa's plot, or on the plot booking itself: the whole booking, or
                           -- (a part sale, CrmUnitResale.PlotIds) one of the plots this villa is built on
                           AND (rp.ConvertedUnitId = u.Id OR (r.FromBookingId = lb.Id AND (r.PlotIds IS NULL
                             OR EXISTS (SELECT 1 FROM dbo.PlotMaster vp WHERE vp.ConvertedUnitId = u.Id AND vp.IsActive = 1
                                          AND N',' + REPLACE(r.PlotIds, N' ', N'') + N',' LIKE N'%,' + CAST(vp.Id AS NVARCHAR(20)) + N',%')))))
      ORDER BY e.name, u.UnitName`)).recordset;
    res.json(sortNatural(rows, "ProjectName", "UnitName"));
  } catch (e) {
    console.error("[crm-bookings] GET villa-offers error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /:id — single booking with milestones, welcome calls, agreement,
// full customer record (Details tab needs "all means all" — every KYC/
// contact/co-applicant field, not just the denormalized name/mobile on the
// booking itself), and a payment summary.
// The Invoices page opens a booking's payment plan to invoice it, so its right reads a booking too.
// ── Unit Change ─────────────────────────────────────────────────────────────────────────────────────────────────────
// One flow for moving a buyer to another unit, in this project or another one: raise a request here, it is approved in
// Approval Setup ("CRM Unit Change"), and the approval carries it out (crmEntityCreation.executeUnitChange): the old
// booking closes as UnitChanged, a new booking opens on the new unit for the same buyer, and every rupee received moves
// to it in full. The new unit is held for the request while it waits.
const UNIT_CHANGE_MODULE = "crm-unit-change";
const { UnitChangeStatus } = require("../constants/crmStatuses");
const userEmailOf = (req) => req.user?.email || req.user?.name || String(actorId(req));

// Who hears about a unit change: the approvers of the level it waits at when it is raised (and when a level approves),
// and the person who raised it when it is approved, completed, stopped, rejected. Best effort: a message that can't be
// sent never stops the change itself.
async function notifyUnitChange(pool, requestId, event, { level = 0 } = {}) {
  try {
    const r = (await pool.request().input("rid", sql.Int, requestId).query(`
      SELECT r.Id, r.RequestNo, r.Status, r.Note, r.CreatedBy, a.ApplicantName, sb.BookingNo, tu.UnitName, tb.BookingNo AS TargetBookingNo
      FROM dbo.CrmPropertyChangeRequest r JOIN dbo.CrmApplication a ON a.Id = r.SourceApplicationId
      JOIN dbo.CrmBooking sb ON sb.Id = r.SourceBookingId LEFT JOIN dbo.CrmBooking tb ON tb.Id = r.TargetBookingId
      LEFT JOIN dbo.UnitMaster tu ON tu.Id = r.TargetUnitId WHERE r.Id = @rid`)).recordset[0];
    if (!r) return;
    const who = `${r.ApplicantName} (${r.BookingNo} → ${r.UnitName})`;
    const text = {
      raised: ["Unit change to approve", `${r.RequestNo}: ${r.ApplicantName} (${r.BookingNo}) is waiting for your approval. ${
        (await require("../services/crmEntityCreation").unitChangeSummaries(pool, [r.Id])).get(r.Id) || ""}`],
      completed: ["Unit change done", `${r.RequestNo}: ${who} — approved; the sale carries on in ${r.TargetBookingNo} and the money has moved.`],
      moving: ["Unit change approved", `${r.RequestNo}: ${who} — approved; new booking ${r.TargetBookingNo} is open, the money moves once Finance approves the Fund Transfer.`],
      failed: ["Unit change stopped part-way", `${r.RequestNo}: ${who} — approved, but it stopped: ${r.Note || "see the request"}. Press Retry once fixed.`],
      rejected: ["Unit change rejected", `${r.RequestNo}: ${who} — rejected: ${r.Note || ""}`],
    }[event];
    if (!text) return;
    const to = event === "raised"
      ? [...(await require("../services/approvalService").usersNamedInStep(pool, UNIT_CHANGE_MODULE, level))]
      : [r.CreatedBy].filter(Boolean);
    for (const uid of new Set(to)) await emitNotification(pool, uid, `crm_unit_change_${event}`, text[0], text[1], r.Id, "crm_unit_change");
  } catch (e) { console.error("[crm-bookings] unit-change notification failed:", e.message); }
}

// A unit nobody else holds: no live booking or booking line on it, no application line, no hold. One rule for the
// single-unit check below and for the list of units free to move to. exceptApp: the unit change's own application,
// whose line and hold on the unit don't count against it.
const unitFreeSql = (u, exceptApp = null) => `NOT EXISTS (SELECT 1 FROM dbo.CrmBooking b WHERE b.UnitId = ${u}.Id AND b.IsActive = 1
      AND b.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
      AND (b.Status = 'Approved' OR b.ConfirmDeadline IS NULL OR b.ConfirmDeadline >= SYSDATETIME()))
  AND NOT EXISTS (SELECT 1 FROM dbo.CrmBookingUnit x WHERE x.UnitId = ${u}.Id AND x.Status = N'Active')
  AND NOT EXISTS (SELECT 1 FROM dbo.CrmApplicationUnit x WHERE x.UnitId = ${u}.Id AND x.Status = N'Active'${exceptApp ? ` AND x.ApplicationId <> ${Number(exceptApp)}` : ""})
  AND NOT EXISTS (SELECT 1 FROM dbo.CrmInventoryHold h WHERE h.EntityType = N'Unit' AND h.EntityId = ${u}.Id AND h.Status = N'Active' AND h.HoldUntil >= SYSDATETIME()${exceptApp ? ` AND h.ApplicationId <> ${Number(exceptApp)}` : ""})`;

// Everything a unit change needs to know about a booking and a new unit, and what stops it. Read by the preview and by
// raising a request, so both say the same thing.
// applicationId / requestId: the unit change's own application and request, once it has them (submitting it).
async function unitChangeContext(pool, bookingId, targetUnitId, { typedRate = null, paymentPlanId = null, applicationId = null, requestId = null } = {}) {
  const source = (await pool.request().input("id", sql.Int, bookingId).query(`
    SELECT b.Id, b.BookingNo, b.ApplicationId, b.UnitId, b.ProjectId, b.CompanyId, b.Status, b.WorkflowStage, b.IsActive,
           b.RatePerSqFt, b.TotalValue, b.GrandTotal, b.ParkingTotal, b.ExtraChargesTotal, b.TotalGstAmount, b.AssignedTo, b.UnitNo, b.ProjectName,
           b.BlockName, b.UnitType, b.AreaSqFt, b.CarpetAreaSqFt, b.BookingAmount, b.BookingDate, b.PaymentPlanId,
           (SELECT TOP 1 pp.PlanName FROM dbo.CrmPaymentPlanTemplate pp WHERE pp.Id = b.PaymentPlanId) AS PlanName,
           (SELECT TOP 1 g.Status FROM dbo.CrmAgreement g WHERE g.BookingId = b.Id ORDER BY CASE WHEN g.Status = 'Cancelled' THEN 1 ELSE 0 END, g.Id DESC) AS AgreementStatus,
           (SELECT TOP 1 d.Status FROM dbo.CrmSalesDeed d WHERE d.BookingId = b.Id ORDER BY d.Id DESC) AS DeedStatus,
           a.CustomerId, a.ApplicantName, a.Mobile, a.AltMobile, a.Email, a.PropertyType, a.BhkPreference, a.Source,
           a.PlatformId, a.CampaignId, a.AdId, a.ChannelPartnerId, a.BrokerId, a.BrokerageRatePercent, a.BrokeragePaymentPlan, a.Notes
    FROM dbo.CrmBooking b JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
    WHERE b.Id = @id AND b.IsActive = 1`)).recordset[0];
  if (!source) throw Object.assign(new Error("Booking not found"), { status: 404 });
  const target = targetUnitId == null ? null : (await pool.request().input("uid", sql.Int, targetUnitId).query(`
    SELECT u.Id, u.UnitName, u.ProjectId, u.AreaSqFt, u.CarpetAreaSqFt, u.FloorNo, u.RatePerSqFt, u.BlockId, u.UnitKind, u.IsActive,
           p.name AS ProjectName, p.company_id AS CompanyId, blk.BlockName, COALESCE(u.UnitType, k.Name) AS UnitType,
           CASE WHEN k.IsLand = 1 THEN 1 ELSE 0 END AS IsLand
    FROM dbo.UnitMaster u
    LEFT JOIN dbo.enterprise p ON p.id = u.ProjectId AND p.business_type = 'P'
    LEFT JOIN dbo.BlockMaster blk ON blk.Id = u.BlockId
    LEFT JOIN dbo.CrmConstructedAssetKind k ON k.Code = u.UnitKind
    WHERE u.Id = @uid AND u.IsActive = 1`)).recordset[0];
  if (targetUnitId != null && !target) throw Object.assign(new Error("The new unit is not found or not active"), { status: 404 });

  // What stops a change, in the order staff can act on it.
  const blockers = [];
  const { requireActiveBooking, isLegalWorkStarted, isSaleDeedRegistered } = require("../services/crmWorkflowGuards");
  const activeErr = await requireActiveBooking(pool, bookingId);
  if (activeErr) blockers.push(activeErr);
  if (await isSaleDeedRegistered(pool, bookingId)) blockers.push("The Sale Deed is registered: a Deed of Rectification at the Sub-Registrar is needed instead.");
  else if (await isLegalWorkStarted(pool, bookingId)) blockers.push("The Agreement for Sale is signed and names this unit: cancel the agreement first.");
  const shape = (await pool.request().input("id", sql.Int, bookingId).query(`
    SELECT CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmBookingPlot WHERE BookingId = @id AND Status = N'Active') THEN 1 ELSE 0 END AS IsPlot,
           (SELECT COUNT(*) FROM dbo.CrmBookingUnit WHERE BookingId = @id AND Status = N'Active') AS Units,
           (SELECT TOP 1 CancellationNo FROM dbo.CrmCancellation WHERE BookingId = @id AND Status NOT IN ${CANCELLATION_DROPPED_SQL}) AS OpenCancellation`)).recordset[0];
  if (shape.IsPlot) blockers.push("This is a plot sale: plots move through the plot transfer, not a unit change.");
  if (Number(shape.Units) > 1) blockers.push("This booking has more than one unit: a unit change moves a single-unit booking.");
  if (shape.OpenCancellation) blockers.push(`Cancellation ${shape.OpenCancellation} is open on this booking: withdraw or finish it first.`);
  const open = await require("../services/crmEntityCreation").openUnitChangeOn(pool, bookingId);
  if (open && Number(open.Id) !== Number(requestId)) blockers.push(`Unit change ${open.RequestNo} is already open on this booking.`);

  let rate = null, plans = [], planId = null, planError = null, isCrossProject = false, isCrossCompany = false;
  if (target) {
    if (target.IsLand) blockers.push("The new unit is land: plots move through the plot transfer.");
    if (Number(target.Id) === Number(source.UnitId)) blockers.push("The new unit is the booking's own unit.");
    if (!(Number(target.AreaSqFt) > 0)) blockers.push(`${target.UnitName} has no saleable area: set it in Unit Master first.`);
    const { bookingTypeViolation, loadLandKinds, loadCommercialKinds } = require("../services/projectType");
    const typeError = await bookingTypeViolation(pool, [target], { isPlotBooking: false, landKinds: await loadLandKinds(pool), commercialKinds: await loadCommercialKinds(pool) });
    if (typeError) blockers.push(typeError);
    const taken = (await pool.request().input("uid", sql.Int, target.Id).query(`
      SELECT 1 AS Taken FROM dbo.UnitMaster u WHERE u.Id = @uid AND NOT (${unitFreeSql("u", applicationId)})`)).recordset;
    if (taken.length) blockers.push(`${target.UnitName} is already booked or held.`);
    const svc = require("../services/crmEntityCreation");
    try { rate = svc.unitChangeRate({ typedRate, unitRate: target.RatePerSqFt, bookingRate: source.RatePerSqFt }); }
    catch (e) { blockers.push(e.message); }
    if (!(rate > 0)) blockers.push(`${target.UnitName} has no rate: enter the rate per sq ft.`);
    plans = await svc.getApplicablePaymentPlans(pool, { unitId: target.Id, blockId: target.BlockId, projectId: target.ProjectId });
    try { planId = await resolveApplicationPaymentPlan(pool, { preferredUnitId: target.Id, paymentPlanId: paymentPlanId || null }); }
    catch (e) { planError = e.message; }
    isCrossProject = Number(target.ProjectId) !== Number(source.ProjectId);
    isCrossCompany = Number(target.CompanyId) !== Number(source.CompanyId);
    if (isCrossCompany) {
      // The money moves through a Fund Transfer between the two projects' tagged company banks (crmRefunds.js
      // startRebookingTransfer): checked here, so an approval never stops after the old booking is closed.
      const banks = (await pool.request().input("sp", sql.Int, source.ProjectId).input("tp", sql.Int, target.ProjectId).query(`
        SELECT (SELECT COUNT(*) FROM dbo.CrmProjectBank WHERE ProjectId = @sp AND IsActive = 1) S,
               (SELECT COUNT(*) FROM dbo.CrmProjectBank WHERE ProjectId = @tp AND IsActive = 1) T`)).recordset[0];
      const missing = [!banks.S ? source.ProjectName || "this project" : null, !banks.T ? target.ProjectName : null].filter(Boolean);
      if (missing.length) blockers.push(`The new unit belongs to another company: tag a company bank on ${missing.join(" and ")} (Project Bank) so the money can move.`);
    }
  }

  // The parking and extra charges: the old booking's, and (once it exists) what the new application has picked in the
  // application wizard. Each one is kept (on both), dropped (only on the old booking) or added (only on the new one).
  // Before the application exists, what it will start with: the old booking's slots in the new unit's project, and
  // every extra charge.
  const oldParking = (await pool.request().input("id", sql.Int, bookingId).query(`
    SELECT pa.Id, pa.ParkingSlotId, pa.ParkingSlotNo, pa.Quantity, pa.RateSnapshot, pa.TotalAmount - ISNULL(pa.GstAmount, 0) AS BaseAmount,
           pm.ParkingType, s.ProjectId AS SlotProjectId
    FROM dbo.CrmParkingAllotment pa LEFT JOIN dbo.ParkingMaster pm ON pm.Id = pa.ParkingMasterId LEFT JOIN dbo.ParkingSlot s ON s.Id = pa.ParkingSlotId
    WHERE pa.BookingId = @id AND pa.IsActive = 1 ORDER BY pa.Id`)).recordset;
  const oldCharges = (await pool.request().input("id", sql.Int, bookingId).query(`
    SELECT Id, ExtraChargeMasterId, Description, Amount FROM dbo.CrmExtraCharge WHERE BookingId = @id AND IsActive = 1 ORDER BY Id`)).recordset;
  const parkingLabel = (type, slotNo, qty = 1) => [type || "Parking", slotNo].filter(Boolean).join(" · ") + (qty > 1 ? ` × ${qty}` : "");
  const items = [];
  if (applicationId) {
    const holds = (await pool.request().input("aid", sql.Int, applicationId).query(`
      SELECT h.EntityId AS SlotId, h.RateOverride FROM dbo.CrmInventoryHold h
      WHERE h.EntityType = N'Parking' AND h.ApplicationId = @aid AND h.Status = N'Active' ORDER BY h.Id`)).recordset;
    const { slotParkingRate } = require("../services/crmEntityCreation");
    for (const h of holds) {
      const { slot, master } = await slotParkingRate(pool, h.SlotId);
      if (!slot) continue;
      // A slot belongs to its project: one held in another project (the application's unit was changed to another
      // project in the wizard) can't go on the new booking.
      if (target && Number(slot.ProjectId) !== Number(target.ProjectId)) {
        blockers.push(`Parking slot ${slot.SlotNo} is in another project than ${target.UnitName}: remove it in the application's Parking step.`);
        continue;
      }
      const kept = oldParking.some((p) => Number(p.ParkingSlotId) === Number(h.SlotId));
      items.push({ kind: "Parking", label: parkingLabel(slot.ParkingType, slot.SlotNo), base: Number(h.RateOverride ?? master?.Charge ?? 0), change: kept ? "kept" : "added" });
    }
    for (const p of oldParking) {
      if (!holds.some((h) => Number(h.SlotId) === Number(p.ParkingSlotId))) items.push({ kind: "Parking", label: parkingLabel(p.ParkingType, p.ParkingSlotNo, p.Quantity), base: Number(p.BaseAmount || 0), change: "dropped" });
    }
    const appCharges = (await pool.request().input("aid", sql.Int, applicationId).query(`
      SELECT ExtraChargeMasterId, Description, Amount FROM dbo.CrmExtraCharge WHERE ApplicationId = @aid AND BookingId IS NULL AND IsActive = 1 ORDER BY Id`)).recordset;
    const unmatched = [...oldCharges];
    for (const c of appCharges) {
      const i = unmatched.findIndex((o) => Number(o.ExtraChargeMasterId ?? 0) === Number(c.ExtraChargeMasterId ?? 0) && o.Description === c.Description && Math.abs(Number(o.Amount) - Number(c.Amount)) < 0.01);
      if (i >= 0) unmatched.splice(i, 1);
      items.push({ kind: "ExtraCharge", label: c.Description, base: Number(c.Amount || 0), change: i >= 0 ? "kept" : "added" });
    }
    for (const o of unmatched) items.push({ kind: "ExtraCharge", label: o.Description, base: Number(o.Amount || 0), change: "dropped" });
  } else {
    for (const p of oldParking) {
      const carries = target && Number(p.SlotProjectId) === Number(target.ProjectId);
      items.push({ kind: "Parking", label: parkingLabel(p.ParkingType, p.ParkingSlotNo, p.Quantity), base: Number(p.BaseAmount || 0), change: carries ? "kept" : "dropped" });
    }
    for (const c of oldCharges) items.push({ kind: "ExtraCharge", label: c.Description, base: Number(c.Amount || 0), change: "kept" });
  }
  items.forEach((x) => { x.amount = round2(x.base); });

  // The money on the booking, by where it is. Received = verified by Finance (settled on milestones or on account).
  const money = (await pool.request().input("id", sql.Int, bookingId).query(`
    SELECT
      ISNULL((SELECT SUM(m.AmountPaid) FROM dbo.CrmPaymentMilestone m WHERE m.BookingId = @id), 0) AS Settled,
      ISNULL((SELECT SUM(oa.AvailableAmount) FROM ${onAccountWithAvailableSql("oa")} WHERE oa.BookingId = @id), 0) AS OnAccount,
      ISNULL((SELECT SUM(rp.RPAmount) FROM dbo.ReceivedPayment rp WHERE rp.CrmBookingId = @id AND rp.RPStatus = '${CrmStatus.PENDING}'), 0) AS WithFinance,
      ISNULL((SELECT SUM(mr.Amount) FROM dbo.CrmMoneyReceipt mr WHERE mr.BookingId = @id AND mr.Status = N'Pending' AND mr.ReceivedPaymentId IS NULL), 0) AS NotSentToFinance`)).recordset[0];
  money.Received = round2(Number(money.Settled) + Number(money.OnAccount));

  // The new booking's price with GST, worked out by the same quote the application form uses (crmPriceQuote), with the
  // parking and extra charges it will have. Compared with everything received (GST included: money sits on account
  // until the whole price, GST included, is in).
  const unitPriceNew = target && rate > 0 && Number(target.AreaSqFt) > 0 ? unitPrice(Number(target.AreaSqFt), rate) : null;
  const live = items.filter((x) => x.change !== "dropped");
  const quote = unitPriceNew == null ? null : await require("../services/crmPriceQuote").quoteSale(pool, {
    unitIds: [target.Id], ratePerSqFt: rate, paymentPlanId: planId, customerId: source.CustomerId,
    parkingBases: live.filter((x) => x.kind === "Parking").map((x) => x.base),
    extraAmounts: live.filter((x) => x.kind === "ExtraCharge").map((x) => x.base),
  });
  // The new booking takes its Booking Amount from the plan (createCrmBookingRecord), which can't exceed the price.
  if (planId && unitPriceNew != null) {
    const plan = (await pool.request().input("pid", sql.Int, planId).query("SELECT PlanName, BookingAmount FROM dbo.CrmPaymentPlanTemplate WHERE Id = @pid")).recordset[0];
    if (plan?.BookingAmount == null) blockers.push(`Payment plan "${plan?.PlanName || planId}" has no booking amount: set it in Payment Plan Master first.`);
    else if (Number(plan.BookingAmount) > unitPriceNew + 0.009) blockers.push(`The booking amount of plan "${plan.PlanName}" (₹${Number(plan.BookingAmount).toLocaleString("en-IN")}) is more than the new unit's price: choose another plan or rate.`);
  }
  // What travels with the sale to the new booking (crmEntityCreation.copyBuyerDetails and the brokerage move).
  const travels = (await pool.request().input("id", sql.Int, bookingId).query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.CrmCoApplicant WHERE BookingId = @id AND ISNULL(IsActive, 1) = 1) AS CoApplicants,
      (SELECT STRING_AGG(Name, ', ') FROM dbo.CrmCoApplicant WHERE BookingId = @id AND ISNULL(IsActive, 1) = 1) AS CoApplicantNames,
      (SELECT COUNT(*) FROM dbo.CrmBookingDocument WHERE BookingId = @id) AS Documents,
      (SELECT COUNT(*) FROM dbo.CrmCustomerBankDetail WHERE BookingId = @id) AS BankDetails,
      (SELECT TOP 1 BankName FROM dbo.CrmLoanDetail WHERE BookingId = @id ORDER BY Id DESC) AS LoanBank,
      (SELECT TOP 1 BrokerName FROM dbo.CrmBrokerageMaster WHERE BookingId = @id AND Status <> '${CrmStatus.VOIDED}' ORDER BY Id) AS BrokerName,
      ISNULL((SELECT SUM(ComputedAmount) FROM dbo.CrmBrokerageMaster WHERE BookingId = @id AND Status <> '${CrmStatus.VOIDED}'), 0) AS BrokerageTotal,
      ISNULL((SELECT SUM(ComputedAmount) FROM dbo.CrmBrokerageMaster WHERE BookingId = @id AND Status = '${CrmStatus.PAID}'), 0) AS BrokeragePaid`)).recordset[0];
  // The old booking's live invoices: each is credited in full on approval (crmGstNotes.creditForUnitChange).
  const invoices = (await require("../services/crmGstNotes").unitChangeInvoices(pool, bookingId))
    .map((i) => ({ invoiceNo: i.InvoiceNo, invoiceDate: i.InvoiceDate, type: i.InvoiceType, amount: i.Open, deadline: i.deadline, timeBarred: i.barred }));
  return { source, target, rate, plans, planId, planError, isCrossProject, isCrossCompany, items, oldParking, oldCharges, money, unitPriceNew, quote, invoices, travels, blockers };
}

// GET /:id/unit-change-units?projectId= — the units free to move to in a project (this booking's own by default): each
// with the rate it would take (crmEntityCreation.unitChangeRate) and its unit value before GST (bookingUnits.unitPrice),
// and the booking's own unit value to compare against. Land is left out (plots move through the plot transfer).
router.get("/:id/unit-change-units", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid booking id" });
    const bk = (await pool.request().input("id", sql.Int, id).query(
      "SELECT UnitId, ProjectId, RatePerSqFt, TotalValue FROM dbo.CrmBooking WHERE Id = @id AND IsActive = 1")).recordset[0];
    if (!bk) return res.status(404).json({ error: "Booking not found" });
    const projectId = req.query.projectId ? parseId(req.query.projectId) : bk.ProjectId;
    if (!projectAllowed(req.projectScope, projectId)) return res.status(403).json({ error: "You don't have access to this project" });
    const landKinds = [...(await require("../services/projectType").loadLandKinds(pool))];
    const rows = (await pool.request().input("pid", sql.Int, projectId).input("own", sql.Int, bk.UnitId ?? 0).query(`
      SELECT u.Id, u.UnitName, u.UnitType, u.UnitKind, u.FloorNo, u.AreaSqFt, u.RatePerSqFt, blk.BlockName
      FROM dbo.UnitMaster u LEFT JOIN dbo.BlockMaster blk ON blk.Id = u.BlockId
      WHERE u.ProjectId = @pid AND u.IsActive = 1 AND u.Id <> @own AND u.AreaSqFt > 0 AND ${unitFreeSql("u")}
      ORDER BY blk.BlockName, u.FloorNo, u.UnitName`)).recordset
      .filter((u) => !landKinds.includes(String(u.UnitKind || "").toUpperCase()));
    const { unitChangeRate } = require("../services/crmEntityCreation");
    res.json({
      projectId, currentUnitValue: bk.TotalValue,
      units: sortNatural(rows, "BlockName", "FloorNo", "UnitName").map((u) => {
        const rate = unitChangeRate({ unitRate: u.RatePerSqFt, bookingRate: bk.RatePerSqFt });
        return { id: u.Id, unitNo: u.UnitName, blockName: u.BlockName, unitType: u.UnitType, floorNo: u.FloorNo, areaSqFt: u.AreaSqFt,
          ratePerSqFt: rate, ownRate: u.RatePerSqFt != null && Number(u.RatePerSqFt) > 0,
          unitValue: rate > 0 ? unitPrice(Number(u.AreaSqFt), rate) : null };
      }),
    });
  } catch (e) {
    console.error("[crm-bookings] unit-change-units error:", e.message);
    res.status(e.status || 500).json({ error: e.status ? e.message : "Couldn't load the units" });
  }
});

// GET /:id/unit-change-options?unitId= — the preview on the Change Unit card: the new unit at its rate, the parking and
// extra charges the application will start with, the money, and what stops it. open: a request already open on the
// booking (a Draft one is continued in its application).
router.get("/:id/unit-change-options", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid booking id" });
    const unitId = req.query.unitId ? parseId(req.query.unitId) : null;
    const ctx = await unitChangeContext(pool, id, unitId, {});
    const open = await require("../services/crmEntityCreation").openUnitChangeOn(pool, id);
    const openRow = open ? (await pool.request().input("rid", sql.Int, open.Id)
      .query("SELECT Id, RequestNo, Status, TargetApplicationId, SourceBookingId FROM dbo.CrmPropertyChangeRequest WHERE Id = @rid")).recordset[0] : null;
    if (ctx.target && !projectAllowed(req.projectScope, ctx.target.ProjectId)) return res.status(403).json({ error: "You don't have access to the new unit's project" });
    res.json({
      blockers: ctx.blockers, plans: ctx.plans, planId: ctx.planId, planError: ctx.planError, items: ctx.items, money: ctx.money, invoices: ctx.invoices,
      open: openRow && Number(openRow.SourceBookingId) === id
        ? { id: openRow.Id, requestNo: openRow.RequestNo, status: openRow.Status, applicationId: openRow.TargetApplicationId } : null,
      current: { bookingNo: ctx.source.BookingNo, customerName: ctx.source.ApplicantName, mobile: ctx.source.Mobile,
        unitNo: ctx.source.UnitNo, blockName: ctx.source.BlockName, unitType: ctx.source.UnitType, projectName: ctx.source.ProjectName,
        areaSqFt: ctx.source.AreaSqFt, carpetAreaSqFt: ctx.source.CarpetAreaSqFt, ratePerSqFt: ctx.source.RatePerSqFt,
        totalValue: ctx.source.TotalValue, parkingTotal: ctx.source.ParkingTotal, extraChargesTotal: ctx.source.ExtraChargesTotal,
        gstAmount: ctx.source.TotalGstAmount, grandTotal: ctx.source.GrandTotal, bookingAmount: ctx.source.BookingAmount,
        bookingDate: ctx.source.BookingDate, planName: ctx.source.PlanName, status: ctx.source.Status, stage: ctx.source.WorkflowStage,
        agreementStatus: ctx.source.AgreementStatus, deedStatus: ctx.source.DeedStatus,
        due: Math.max(0, round2(Number(ctx.source.GrandTotal || 0) - Number(ctx.money.Received || 0))) },
      travels: ctx.travels,
      next: ctx.target ? { unitId: ctx.target.Id, unitNo: ctx.target.UnitName, blockName: ctx.target.BlockName, blockId: ctx.target.BlockId, projectId: ctx.target.ProjectId,
        projectName: ctx.target.ProjectName, areaSqFt: ctx.target.AreaSqFt, unitRate: ctx.target.RatePerSqFt, ratePerSqFt: ctx.rate,
        unitType: ctx.target.UnitType, floorNo: ctx.target.FloorNo, carpetAreaSqFt: ctx.target.CarpetAreaSqFt,
        planName: ctx.plans.find((x) => Number(x.Id) === Number(ctx.planId))?.PlanName ?? null,
        planBookingAmount: ctx.plans.find((x) => Number(x.Id) === Number(ctx.planId))?.BookingAmount ?? null,
        parkingTotal: ctx.quote?.parkingTotal ?? 0, extraChargesTotal: ctx.quote?.extraChargesTotal ?? 0, gstRate: ctx.quote?.gstRate ?? null,
        schedule: ctx.quote?.schedule ?? [],
        unitPrice: ctx.unitPriceNew, gstAmount: ctx.quote?.totalGstAmount ?? null, grandTotal: ctx.quote?.grandTotal ?? null,
        balance: ctx.quote ? round2(ctx.quote.grandTotal - ctx.money.Received) : null,
        isCrossProject: ctx.isCrossProject, isCrossCompany: ctx.isCrossCompany } : null,
      canApprove: await require("../services/approvalService").isApproverFor(UNIT_CHANGE_MODULE, req.user?.userId ?? req.user?.id, req.user?.role),
    });
  } catch (e) {
    console.error("[crm-bookings] unit-change-options error:", e.message);
    res.status(e.status || 500).json({ error: e.status ? e.message : "Couldn't load the unit change details" });
  }
});

// The figures a request keeps as they stood when it was started / sent for approval, from unitChangeContext.
const unitChangeSnapshotInputs = (r, ctx) => {
  const m = ctx.money;
  return r.input("addons", sql.NVarChar(sql.MAX), JSON.stringify(ctx.items.map(({ kind, label, amount, change }) => ({ kind, label, amount, change }))))
    .input("rate", rateSqlType(), ctx.rate).input("plan", sql.Int, ctx.planId)
    .input("srcTotal", sql.Decimal(18, 2), ctx.source.GrandTotal ?? null)
    .input("estimate", sql.Decimal(18, 2), ctx.quote?.grandTotal ?? null)
    .input("cleared", sql.Decimal(18, 2), m.Settled).input("available", sql.Decimal(18, 2), m.OnAccount)
    .input("pendingFinance", sql.Decimal(18, 2), m.WithFinance).input("pendingCrm", sql.Decimal(18, 2), m.NotSentToFinance)
    .input("due", sql.Decimal(18, 2), Math.max(0, round2(Number(ctx.source.GrandTotal || 0) - m.Received)));
};

// POST /:id/unit-change { TargetUnitId, Reason } — start a unit change. The request opens as a Draft and the buyer's
// application for the new unit is made (a draft, the new unit held for it), filled from the booking: the same buyer,
// broker and lead source, the new unit's rate and plan, the booking's parking slots in the new unit's project (held,
// at the price they were sold at) and its extra charges. The application is finished in the application wizard
// (rate, plan, parking, charges, like any sale); submitting it sends the request for approval. Nothing else changes
// until then.
router.post("/:id/unit-change", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  const pool = getPool();
  let requestId = null, createdApp = null, targetUnitName = null;
  try {
    const id = parseId(req.params.id);
    const b = req.body || {};
    const targetUnitId = parseId(b.TargetUnitId);
    const reason = String(b.Reason || "").trim();
    if (id === null || targetUnitId === null) return res.status(400).json({ error: "Choose the new unit" });
    if (!reason) return res.status(400).json({ error: "Enter the reason for the unit change" });
    if (reason.length > 1000) return res.status(400).json({ error: "The reason can be up to 1,000 characters" });
    if (await assertNotFrozen(pool, id, res)) return;
    let ctx = await unitChangeContext(pool, id, targetUnitId, {});
    if (!projectAllowed(req.projectScope, ctx.source.ProjectId) || !projectAllowed(req.projectScope, ctx.target.ProjectId)) {
      return res.status(403).json({ error: "You don't have access to the source or destination project" });
    }
    if (ctx.blockers.length) return res.status(409).json({ error: ctx.blockers[0], blockers: ctx.blockers });
    const requestNo = await getNextDocNumber(pool, "UCR", "UCR");

    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request().input("id", sql.Int, id).query("SELECT Id FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id");
      const open = await require("../services/crmEntityCreation").openUnitChangeOn(tx, id);
      if (open) throw Object.assign(new Error(`Unit change ${open.RequestNo} is already open on this booking.`), { status: 409 });
      // Refresh every preflight value while holding the source-booking lock. The request snapshot and the
      // application created below must describe the state that actually passed the final availability checks.
      ctx = await unitChangeContext(tx, id, targetUnitId, {});
      if (ctx.blockers.length) throw Object.assign(new Error(ctx.blockers[0]), { status: 409, blockers: ctx.blockers });
      if (!projectAllowed(req.projectScope, ctx.source.ProjectId) || !projectAllowed(req.projectScope, ctx.target.ProjectId)) {
        throw Object.assign(new Error("You don't have access to the source or destination project"), { status: 403 });
      }
      requestId = (await unitChangeSnapshotInputs(tx.request(), ctx)
        .input("no", sql.NVarChar(30), requestNo)
        .input("sb", sql.Int, id).input("sa", sql.Int, ctx.source.ApplicationId).input("su", sql.Int, ctx.source.UnitId)
        .input("tu", sql.Int, ctx.target.Id).input("sp", sql.Int, ctx.source.ProjectId).input("tp", sql.Int, ctx.target.ProjectId)
        .input("sc", sql.Int, ctx.source.CompanyId).input("tc", sql.Int, ctx.target.CompanyId)
        .input("reason", sql.NVarChar(1000), reason).input("actor", sql.Int, actorId(req))
        .query(`INSERT INTO dbo.CrmPropertyChangeRequest
          (RequestNo, SourceBookingId, SourceApplicationId, SourceUnitId, TargetUnitId, SourceProjectId, TargetProjectId, SourceCompanyId, TargetCompanyId,
           RatePerSqFt, PaymentPlanId, AddOnsJson, SourceGrandTotalAtRequest, TargetEstimateAtRequest, ClearedAtRequest, AvailableCreditAtRequest,
           HeldCreditAtRequest, PendingFinanceAtRequest, PendingCrmReceiptAtRequest, ContractualDueAtRequest, Reason, Status, CreatedBy, CreatedAt)
          OUTPUT INSERTED.Id
          VALUES (@no, @sb, @sa, @su, @tu, @sp, @tp, @sc, @tc, @rate, @plan, @addons, @srcTotal, @estimate, @cleared, @available,
                  0, @pendingFinance, @pendingCrm, @due, @reason, N'${UnitChangeStatus.DRAFT}', @actor, SYSDATETIME())`)).recordset[0].Id;
      // Keep the request and every dependent application row in one transaction. A process exit cannot leave an
      // open Draft request with no application or an application/hold orphaned from its request.
      const s = ctx.source, t = ctx.target;
      targetUnitName = t.UnitName;
      createdApp = await createCrmApplicationRecord(tx, {
        LeadId: null, CustomerId: s.CustomerId, ApplicantName: s.ApplicantName, Mobile: s.Mobile, AltMobile: s.AltMobile, Email: s.Email,
        ProjectId: t.ProjectId, CompanyId: t.CompanyId, PreferredUnitId: t.Id, InterestedProject: t.ProjectName, InterestedUnit: t.UnitName,
        PropertyType: s.PropertyType, BhkPreference: s.BhkPreference,
        Source: require("../services/crmEntityCreation").SOURCE_TYPES.includes(s.Source) ? s.Source : "Other",
        PlatformId: s.PlatformId, CampaignId: s.CampaignId, AdId: s.AdId, ChannelPartnerId: s.ChannelPartnerId,
        BrokerId: s.BrokerId, BrokerageRatePercent: s.BrokerageRatePercent, BrokeragePaymentPlan: s.BrokeragePaymentPlan,
        RatePerSqFt: ctx.rate, PaymentPlanId: ctx.planId, AssignedTo: s.AssignedTo, ReferredByApplicationId: s.ApplicationId,
        Notes: [`Unit change ${requestNo} from booking ${s.BookingNo}`, reason].join("\n\n"),
      }, actorId(req));
      await tx.request().input("rid", sql.Int, requestId).input("aid", sql.Int, createdApp.id)
        .query("UPDATE dbo.CrmPropertyChangeRequest SET TargetApplicationId = @aid, UpdatedAt = SYSDATETIME() WHERE Id = @rid");
      await placeHoldIfNeeded(tx, { entityType: "Unit", entityId: t.Id, applicationId: createdApp.id, reason: `Unit change ${requestNo}`, userId: actorId(req) });
      // The booking's parking slots in the new unit's project: held for the application at the price they were sold at
      // (they move to the new booking on approval). Its extra charges: added to the application at the same amount.
      for (const p of ctx.oldParking) {
        if (!p.ParkingSlotId || Number(p.SlotProjectId) !== Number(t.ProjectId)) continue;
        const hold = await placeHoldIfNeeded(tx, { entityType: "Parking", entityId: p.ParkingSlotId, applicationId: createdApp.id, reason: `Unit change ${requestNo}`, userId: actorId(req) });
        if (hold?.id && p.RateSnapshot != null) {
          await tx.request().input("hid", sql.Int, hold.id).input("r", sql.Decimal(18, 2), p.RateSnapshot)
            .query("UPDATE dbo.CrmInventoryHold SET RateOverride = @r WHERE Id = @hid");
        }
      }
      // The buyer's co-applicants, KYC documents and bank details: on the application, to check in the wizard.
      await require("../services/crmEntityCreation").copyBuyerDetails(tx, { fromBookingId: id, toApplicationId: createdApp.id });
      for (const c of ctx.oldCharges) {
        await require("./crmExtraCharges").applyAddExtraChargeToApplication(tx, createdApp.id, {
          ExtraChargeMasterId: c.ExtraChargeMasterId, Description: c.Description, Amount: c.Amount,
        }, actorId(req));
      }
      await tx.commit();
    } catch (e) { try { await tx.rollback(); } catch { /* already rolled back */ } throw e; }
    await bumpCacheVersion("crm-bookings").catch(() => {});
    await bumpCacheVersion("unit-master").catch(() => {});
    await bumpCacheVersion("parking-slot-master").catch(() => {});
    await bumpCacheVersion("parking-master").catch(() => {});
    try { getIo().emit("matrix:update", {}); } catch { /* realtime refresh is best-effort */ }
    res.status(201).json({ success: true, id: requestId, requestNo, applicationId: createdApp.id,
      message: `Unit change ${requestNo} started. ${targetUnitName} is held for it: finish the application and submit it for approval.` });
  } catch (e) {
    console.error("[crm-bookings] unit-change start error:", e.message);
    res.status(e.status || 500).json({ error: e.status ? e.message : "Couldn't start the unit change" });
  }
});

// Submitting a unit change's application (crmApplications.js PUT /:id/submit) sends the request for its approval
// instead of making a booking: the figures are taken again from the application as filled in (unit, rate, plan,
// parking, extra charges). Returns null when the application belongs to no draft unit change. Throws with a status
// for what stops it.
async function submitUnitChangeApplication(pool, applicationId, req) {
  const row = (await pool.request().input("aid", sql.Int, applicationId).query(`
    SELECT TOP 1 r.Id, r.RequestNo, r.Status, r.SourceBookingId, sa.CustomerId AS SourceCustomerId, sa.ApplicantName,
           a.CustomerId, a.PreferredUnitId, a.RatePerSqFt, a.PaymentPlanId
    FROM dbo.CrmPropertyChangeRequest r JOIN dbo.CrmApplication sa ON sa.Id = r.SourceApplicationId
    JOIN dbo.CrmApplication a ON a.Id = r.TargetApplicationId
    WHERE r.TargetApplicationId = @aid AND r.Status NOT IN ${PROPERTY_CHANGE_CLOSED_SQL}
    ORDER BY r.Id DESC`)).recordset[0];
  if (!row) return null;
  const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
  // Already sent: it is the approvers' now (and never becomes a booking through the application).
  if (row.Status !== UnitChangeStatus.DRAFT) throw fail(409, `Unit change ${row.RequestNo} is already sent (${row.Status}): it opens the new booking when it is approved.`);
  if (Number(row.CustomerId) !== Number(row.SourceCustomerId)) {
    throw fail(409, `A unit change keeps the same buyer (${row.ApplicantName}): put them back on the application. A new buyer is an Ownership Change.`);
  }
  if (!row.PreferredUnitId) throw fail(409, "Pick the new unit on the application.");
  const invCheck = (await pool.request().input("aid", sql.Int, applicationId).query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.CrmApplicationPlot WHERE ApplicationId = @aid AND Status = N'Active') AS PlotCount,
      (SELECT COUNT(*) FROM dbo.CrmApplicationUnit WHERE ApplicationId = @aid AND Status = N'Active') AS UnitCount`)).recordset[0];
  if (Number(invCheck?.PlotCount) > 0 || Number(invCheck?.UnitCount) > 1) {
    throw fail(409, `Unit change ${row.RequestNo} supports a single constructed unit only — remove extra units or plots before submitting.`);
  }
  const ctx = await unitChangeContext(pool, row.SourceBookingId, row.PreferredUnitId, {
    typedRate: row.RatePerSqFt, paymentPlanId: row.PaymentPlanId, applicationId, requestId: row.Id });
  if (!projectAllowed(req.projectScope, ctx.source.ProjectId)) throw fail(403, "You don't have access to the current booking's project");
  if (!projectAllowed(req.projectScope, ctx.target.ProjectId)) throw fail(403, "You don't have access to the new unit's project");
  if (ctx.blockers.length) throw fail(409, ctx.blockers[0], { blockers: ctx.blockers });
  if (!ctx.planId) throw fail(409, `Choose the payment plan for the new unit${ctx.planError ? `: ${ctx.planError}` : ""}`);
  const upd = await unitChangeSnapshotInputs(pool.request(), ctx)
    .input("rid", sql.Int, row.Id).input("tu", sql.Int, ctx.target.Id).input("tp", sql.Int, ctx.target.ProjectId)
    .input("tc", sql.Int, ctx.target.CompanyId).input("u", sql.Int, actorId(req))
    .query(`UPDATE dbo.CrmPropertyChangeRequest SET TargetUnitId = @tu, TargetProjectId = @tp, TargetCompanyId = @tc,
              RatePerSqFt = @rate, PaymentPlanId = @plan, AddOnsJson = @addons, SourceGrandTotalAtRequest = @srcTotal,
              TargetEstimateAtRequest = @estimate, ClearedAtRequest = @cleared, AvailableCreditAtRequest = @available,
              PendingFinanceAtRequest = @pendingFinance, PendingCrmReceiptAtRequest = @pendingCrm, ContractualDueAtRequest = @due,
              Status = N'${UnitChangeStatus.PENDING}', UpdatedBy = @u, UpdatedAt = SYSDATETIME()
            WHERE Id = @rid AND Status = N'${UnitChangeStatus.DRAFT}'`);
  if (!upd.rowsAffected[0]) throw fail(409, `Unit change ${row.RequestNo} is no longer a draft.`);
  await bumpCacheVersion("crm-bookings").catch(() => {});
  await notifyUnitChange(pool, row.Id, "raised");
  return { id: row.Id, requestNo: row.RequestNo, message: `Unit change ${row.RequestNo} sent for approval.` };
}

// The request columns every screen reads, with names for its bookings, units and projects.
const UNIT_CHANGE_SELECT = `
  SELECT r.Id, r.RequestNo, r.Status, r.Reason, r.Note, r.RatePerSqFt, r.PaymentPlanId, r.AddOnsJson,
         r.SourceBookingId, r.TargetBookingId, r.SourceApplicationId, r.TargetApplicationId, r.SourceUnitId, r.TargetUnitId,
         r.SourceProjectId, r.TargetProjectId, r.SourceCompanyId, r.TargetCompanyId,
         r.SourceGrandTotalAtRequest, r.TargetEstimateAtRequest, r.ClearedAtRequest, r.AvailableCreditAtRequest,
         r.PendingFinanceAtRequest, r.PendingCrmReceiptAtRequest, r.ContractualDueAtRequest,
         r.MovedAmount, r.CreditCarriedAmount, r.ApprovedAt, r.CreatedAt, r.UpdatedAt, r.CompletedAt,
         sb.BookingNo AS SourceBookingNo, sb.Status AS SourceBookingStatus, tb.BookingNo AS TargetBookingNo, tb.Status AS TargetBookingStatus,
         sa.ApplicantName AS CustomerName, sa.Mobile, ta.ApplicationNo AS TargetApplicationNo,
         su.UnitName AS SourceUnitName, tu.UnitName AS TargetUnitName, tu.AreaSqFt AS TargetAreaSqFt,
         sp.name AS SourceProjectName, tp.name AS TargetProjectName, pl.PlanName AS PaymentPlanName,
         cu.name AS CreatedByName, au.name AS ApprovedByName,
         ISNULL(mv.ToMove, 0) AS MoneyStillToMove, ftx.FundTransferDocNo
  FROM dbo.CrmPropertyChangeRequest r
  JOIN dbo.CrmBooking sb ON sb.Id = r.SourceBookingId
  JOIN dbo.CrmApplication sa ON sa.Id = r.SourceApplicationId
  LEFT JOIN dbo.CrmBooking tb ON tb.Id = r.TargetBookingId
  LEFT JOIN dbo.CrmApplication ta ON ta.Id = r.TargetApplicationId
  LEFT JOIN dbo.UnitMaster su ON su.Id = r.SourceUnitId
  LEFT JOIN dbo.UnitMaster tu ON tu.Id = r.TargetUnitId
  LEFT JOIN dbo.enterprise sp ON sp.id = r.SourceProjectId
  LEFT JOIN dbo.enterprise tp ON tp.id = r.TargetProjectId
  LEFT JOIN dbo.CrmPaymentPlanTemplate pl ON pl.Id = r.PaymentPlanId
  LEFT JOIN dbo.Users cu ON cu.id = r.CreatedBy
  LEFT JOIN dbo.Users au ON au.id = r.ApprovedBy
  OUTER APPLY (
    SELECT SUM(oa.Amount - ISNULL(oa.AppliedAmount, 0)) AS ToMove
    FROM dbo.CrmOnAccountPayment oa WHERE oa.HeldSourceType = N'UnitChange' AND oa.HeldSourceRefId = r.Id AND oa.Status = 'Held'
  ) mv
  OUTER APPLY (
    SELECT TOP 1 ft.DocNo AS FundTransferDocNo
    FROM dbo.CrmRebookingTransfer t
    JOIN dbo.CrmOnAccountPayment oa ON oa.Id = t.HeldOnAccountId
    JOIN dbo.FundTransfer ft ON ft.FTId = t.FundTransferId
    WHERE oa.HeldSourceType = N'UnitChange' AND oa.HeldSourceRefId = r.Id AND t.Status NOT IN ('Rejected', 'Applied')
    ORDER BY t.Id DESC
  ) ftx`;
// A user sees a request when either booking is in a project they may work in; the other side's details are hidden.
function redactUnitChange(req, row) {
  if (!row) return row;
  if (!projectAllowed(req.projectScope, row.SourceProjectId)) Object.assign(row, { SourceBookingId: null, SourceBookingNo: null, SourceUnitName: null, SourceProjectName: null,
    SourceGrandTotalAtRequest: null, ClearedAtRequest: null, AvailableCreditAtRequest: null, PendingFinanceAtRequest: null, PendingCrmReceiptAtRequest: null, ContractualDueAtRequest: null });
  if (!projectAllowed(req.projectScope, row.TargetProjectId)) Object.assign(row, { TargetBookingId: null, TargetBookingNo: null, TargetUnitName: null, TargetProjectName: null, TargetEstimateAtRequest: null });
  return row;
}
const unitChangeScope = (req) => {
  const ids = req.projectScope?.map(Number).filter(Number.isFinite);
  if (!ids) return "";
  const list = ids.length ? ids.join(",") : "NULL";
  return `AND (r.SourceProjectId IN (${list}) OR r.TargetProjectId IN (${list}))`;
};

// GET /unit-changes?status=Open|All|<status>&search=&page=&pageSize= — every request, newest first.
router.get("/unit-changes", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(10, parseInt(req.query.pageSize, 10) || 25));
    const asked = String(req.query.status || "Open");
    const status = ["Open", "All", ...Object.values(UnitChangeStatus)].includes(asked) ? asked : "Open";
    const search = String(req.query.search || "").trim().slice(0, 120);
    const where = `WHERE 1 = 1 ${unitChangeScope(req)}
      ${status === "Open" ? `AND r.Status NOT IN ${PROPERTY_CHANGE_CLOSED_SQL}` : status === "All" ? "" : "AND r.Status = @status"}
      AND (@search IS NULL OR r.RequestNo LIKE @search OR r.Reason LIKE @search OR sb.BookingNo LIKE @search OR tb.BookingNo LIKE @search
        OR sa.ApplicantName LIKE @search OR sa.Mobile LIKE @search OR sp.name LIKE @search OR tp.name LIKE @search
        OR su.UnitName LIKE @search OR tu.UnitName LIKE @search)`;
    const sortDir = String(req.query.sortDir || "").toLowerCase() === "asc" ? "ASC" : "DESC";
    const sortExpr = {
      customer: "sa.ApplicantName",
      from: "sb.BookingNo",
      to: "COALESCE(tb.BookingNo, tu.UnitName)",
      status: "r.Status",
      received: "r.ClearedAtRequest",
      estimate: "r.TargetEstimateAtRequest",
      raised: "r.CreatedAt",
    }[String(req.query.sortKey || "")] || "ISNULL(r.UpdatedAt, r.CreatedAt)";
    const bind = (r) => r.input("status", sql.NVarChar(40), status).input("search", sql.NVarChar(250), search ? `%${search}%` : null)
      .input("offset", sql.Int, (page - 1) * pageSize).input("pageSize", sql.Int, pageSize);
    const [rows, count, tally] = await Promise.all([
      bind(pool.request()).query(`${UNIT_CHANGE_SELECT} ${where} ORDER BY ${sortExpr} ${sortDir}, r.Id ${sortDir} OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`),
      bind(pool.request()).query(`SELECT COUNT_BIG(1) AS Total FROM (${UNIT_CHANGE_SELECT} ${where}) x`),
      pool.request().query(`SELECT r.Status, COUNT(*) AS N FROM dbo.CrmPropertyChangeRequest r WHERE 1 = 1 ${unitChangeScope(req)} GROUP BY r.Status`),
    ]);
    res.json({ rows: rows.recordset.map((x) => redactUnitChange(req, x)), total: Number(count.recordset[0]?.Total || 0), page, pageSize,
      counts: Object.fromEntries(tally.recordset.map((t) => [t.Status, t.N])) });
  } catch (e) {
    console.error("[crm-bookings] unit-changes list error:", e.message);
    res.status(500).json({ error: "Couldn't load unit changes" });
  }
});

// GET /:id/unit-change — the latest request on a booking (as its old or new booking), for the booking page.
router.get("/:id/unit-change", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid booking id" });
    const row = (await getPool().request().input("id", sql.Int, id)
      .query(`${UNIT_CHANGE_SELECT} WHERE r.SourceBookingId = @id OR r.TargetBookingId = @id ORDER BY r.Id DESC OFFSET 0 ROWS FETCH NEXT 1 ROWS ONLY`)).recordset[0] || null;
    res.json(redactUnitChange(req, row));
  } catch (e) {
    console.error("[crm-bookings] unit-change get error:", e.message);
    res.status(500).json({ error: "Couldn't load the unit change" });
  }
});

// The request routes need the request's own projects checked (router.param("id") guards only booking ids).
async function loadUnitChangeForAction(req, res) {
  const rid = parseId(req.params.rid);
  if (rid === null) { res.status(400).json({ error: "Invalid unit change id" }); return null; }
  const row = (await getPool().request().input("rid", sql.Int, rid).query(`${UNIT_CHANGE_SELECT} WHERE r.Id = @rid`)).recordset[0];
  if (!row) { res.status(404).json({ error: "Unit change not found" }); return null; }
  if (!projectAllowed(req.projectScope, row.SourceProjectId) || !projectAllowed(req.projectScope, row.TargetProjectId)) {
    res.status(403).json({ error: "You don't have access to both projects of this unit change" }); return null;
  }
  return row;
}

// Undoes what a request that will not go ahead holds: the new unit's hold and the draft application.
async function dropUnitChangeDraft(pool, row, actor, note) {
  if (!row.TargetApplicationId) return;
  await require("../services/crmHoldService").releaseAllHoldsForApplication(pool, row.TargetApplicationId, actor).catch(() => {});
  await advanceApplicationStatus(pool, row.TargetApplicationId, CrmStatus.CANCELLED, "Manual", note, actor, { force: true }).catch(() => {});
}

// GET /unit-changes/:rid — one request with its approval trail.
router.get("/unit-changes/:rid", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const row = await loadUnitChangeForAction(req, res);
    if (!row) return;
    const creditNotes = (await getPool().request().input("b", sql.Int, row.SourceBookingId ?? 0).query(`
      SELECT Id, DocNo, Status, AgainstRef, TotalAmount, GstAmount, DocDate, DeadlineDate FROM dbo.CrmGstNote
      WHERE BookingId = @b AND Source = N'UnitChange' AND Status <> N'Cancelled' ORDER BY Id`)).recordset;
    const pendingInvoices = [UnitChangeStatus.DRAFT, UnitChangeStatus.PENDING].includes(row.Status) && row.SourceBookingId
      ? (await require("../services/crmGstNotes").unitChangeInvoices(getPool(), row.SourceBookingId)).map((i) => ({ invoiceNo: i.InvoiceNo, amount: i.Open, timeBarred: i.barred, deadline: i.deadline }))
      : [];
    res.json({ ...row, creditNotes, pendingInvoices, canApprove: await require("../services/approvalService").isApproverFor(UNIT_CHANGE_MODULE, req.user?.userId ?? req.user?.id, req.user?.role) });
  } catch (e) {
    console.error("[crm-bookings] unit-change detail error:", e.message);
    res.status(500).json({ error: "Couldn't load the unit change" });
  }
});

// PUT /unit-changes/:rid/approve — Approval Setup decides who may (approvalTransition checks the level). The last
// level's approval carries the change out at once.
router.put("/unit-changes/:rid/approve", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const row = await loadUnitChangeForAction(req, res);
    if (!row) return;
    if (row.Status !== UnitChangeStatus.PENDING) return res.status(409).json({ error: `This unit change is ${row.Status}` });
    const pool = getPool();
    const result = await approvalTransition(UNIT_CHANGE_MODULE, row.Id, CrmStatus.APPROVED, userEmailOf(req), req.user?.role, req.body?.note || null, req.user?.userId ?? null);
    if (result.newStatus !== CrmStatus.APPROVED) {
      await notifyUnitChange(pool, row.Id, "raised", { level: Number(result.level) || 0 });
      return res.json({ success: true, status: result.newStatus, level: result.level, message: "Approved at your level: it goes to the next approver." });
    }
    await pool.request().input("rid", sql.Int, row.Id).input("u", sql.Int, actorId(req))
      .query("UPDATE dbo.CrmPropertyChangeRequest SET ApprovedBy = @u, ApprovedAt = SYSDATETIME(), UpdatedBy = @u, UpdatedAt = SYSDATETIME() WHERE Id = @rid");
    try {
      const done = await require("../services/crmEntityCreation").executeUnitChange(pool, row.Id, { actorUserId: actorId(req), userEmail: userEmailOf(req), userRole: req.user?.role });
      await notifyUnitChange(pool, row.Id, done.Status === UnitChangeStatus.COMPLETED ? "completed" : "moving");
      res.json({ success: true, status: done.Status, targetBookingId: done.TargetBookingId,
        message: done.Status === UnitChangeStatus.COMPLETED ? "Approved: the new booking is open and the money has moved to it."
          : "Approved: the new booking is open. The money moves once Finance approves the Fund Transfer." });
    } catch (e) {
      await notifyUnitChange(pool, row.Id, "failed");
      res.status(202).json({ success: true, status: UnitChangeStatus.FAILED, error: e.message, message: `Approved, but it stopped part-way: ${e.message}. Fix it and press Retry.` });
    }
  } catch (e) {
    console.error("[crm-bookings] unit-change approve error:", e.message);
    res.status(e.status || (/not authorized/i.test(e.message) ? 403 : 500)).json({ error: e.message });
  }
});

// PUT /unit-changes/:rid/reject { note } — the request ends; the new unit's hold and draft application go.
router.put("/unit-changes/:rid/reject", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const row = await loadUnitChangeForAction(req, res);
    if (!row) return;
    const note = String(req.body?.note || "").trim();
    if (!note) return res.status(400).json({ error: "Enter why the unit change is rejected" });
    if (row.Status !== UnitChangeStatus.PENDING) return res.status(409).json({ error: `This unit change is ${row.Status}` });
    const pool = getPool();
    await approvalTransition(UNIT_CHANGE_MODULE, row.Id, CrmStatus.REJECTED, userEmailOf(req), req.user?.role, note, req.user?.userId ?? null);
    await pool.request().input("rid", sql.Int, row.Id).input("n", sql.NVarChar(1000), note).input("u", sql.Int, actorId(req))
      .query("UPDATE dbo.CrmPropertyChangeRequest SET Note = @n, UpdatedBy = @u, UpdatedAt = SYSDATETIME() WHERE Id = @rid");
    await dropUnitChangeDraft(pool, row, actorId(req), `Unit change ${row.RequestNo} rejected`);
    await notifyUnitChange(pool, row.Id, "rejected");
    res.json({ success: true, message: `Unit change ${row.RequestNo} rejected` });
  } catch (e) {
    console.error("[crm-bookings] unit-change reject error:", e.message);
    res.status(e.status || (/not authorized/i.test(e.message) ? 403 : 500)).json({ error: e.message });
  }
});

// PUT /unit-changes/:rid/withdraw { reason } — taken back before approval by someone who may edit bookings.
router.put("/unit-changes/:rid/withdraw", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  try {
    const row = await loadUnitChangeForAction(req, res);
    if (!row) return;
    const reason = String(req.body?.reason || "").trim();
    if (!reason) return res.status(400).json({ error: "Enter why the unit change is withdrawn" });
    const pool = getPool();
    const upd = await pool.request().input("rid", sql.Int, row.Id).input("n", sql.NVarChar(1000), reason).input("u", sql.Int, actorId(req))
      .query(`UPDATE dbo.CrmPropertyChangeRequest SET Status = N'${UnitChangeStatus.WITHDRAWN}', Note = @n, UpdatedBy = @u, UpdatedAt = SYSDATETIME()
              WHERE Id = @rid AND (Status IN (N'${UnitChangeStatus.DRAFT}', N'${UnitChangeStatus.PENDING}') OR (Status = N'${UnitChangeStatus.FAILED}' AND TargetBookingId IS NULL))`);
    if (!upd.rowsAffected[0]) return res.status(409).json({ error: `This unit change is ${row.Status}: only a draft, one waiting for approval, or one stopped before its new booking opened can be withdrawn` });
    // In its approval history, so the trail doesn't still read "waiting for an approver".
    await require("../services/approvalService").writeAuditLog("CrmPropertyChangeRequest", row.Id, 0, req.user?.role, userEmailOf(req), "Withdrawn", reason.slice(0, 500), null, actorId(req));
    await dropUnitChangeDraft(pool, row, actorId(req), `Unit change ${row.RequestNo} withdrawn`);
    res.json({ success: true, message: `Unit change ${row.RequestNo} withdrawn` });
  } catch (e) {
    console.error("[crm-bookings] unit-change withdraw error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// PUT /unit-changes/:rid/retry — an approved change that stopped part-way picks up where it stopped.
router.put("/unit-changes/:rid/retry", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const row = await loadUnitChangeForAction(req, res);
    if (!row) return;
    if (!(await require("../services/approvalService").isApproverFor(UNIT_CHANGE_MODULE, req.user?.userId ?? req.user?.id, req.user?.role))) {
      return res.status(403).json({ error: "You are not named in Approval Setup (CRM Unit Change)" });
    }
    const pool = getPool();
    if (row.Status === UnitChangeStatus.MOVING_MONEY) {
      await require("../services/crmEntityCreation").moveUnitChangeCredit(pool, row.Id, { actorUserId: actorId(req), userEmail: userEmailOf(req), userRole: req.user?.role });
    } else {
      await require("../services/crmEntityCreation").executeUnitChange(pool, row.Id, { actorUserId: actorId(req), userEmail: userEmailOf(req), userRole: req.user?.role });
    }
    const after = (await pool.request().input("rid", sql.Int, row.Id).query("SELECT Status FROM dbo.CrmPropertyChangeRequest WHERE Id = @rid")).recordset[0];
    res.json({ success: true, status: after?.Status });
  } catch (e) {
    console.error("[crm-bookings] unit-change retry error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.get("/:id", requireAnyPageRight(["crm-bookings", "crm-invoices"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const [bkRes, milRes, wcRes, agRes, custRes, coAppRes, plotRes] = await Promise.all([
      pool.request().input("id", sql.Int, id).query(`${BOOKING_SELECT} WHERE b.Id = @id`),
      pool.request().input("id", sql.Int, id).query(`
        SELECT m.*,
               (SELECT ISNULL(SUM(rp.RPAmount), 0) FROM dbo.ReceivedPayment rp
                WHERE rp.CrmMilestoneId = m.Id AND rp.RPStatus = '${CrmStatus.PENDING}') AS PendingVerificationAmount,
               ${COVER_IS_OVERDUE_SQL} AS IsOverdue, ${COVER_MISSING_SQL} AS Missing
        FROM dbo.CrmPaymentMilestone m ${MILESTONE_COVER_APPLY} WHERE m.BookingId = @id ORDER BY m.MilestoneNo
      `),
      pool.request().input("id", sql.Int, id).query(
        `SELECT wc.*, u.name AS CalledByName FROM dbo.CrmWelcomeCall wc LEFT JOIN dbo.Users u ON u.id = wc.CalledBy WHERE wc.BookingId = @id ORDER BY wc.CreatedAt DESC`),
      pool.request().input("id", sql.Int, id).query(
        `SELECT ag.*, (SELECT COUNT(*) FROM dbo.CrmAgreementDocument d WHERE d.AgreementId = ag.Id) AS DocumentCount FROM dbo.CrmAgreement ag WHERE ag.BookingId = @id`),
      pool.request().input("id", sql.Int, id).query(`
        SELECT c.*
        FROM dbo.CrmCustomer c
        JOIN dbo.CrmApplication a ON a.CustomerId = c.Id
        JOIN dbo.CrmBooking b ON b.ApplicationId = a.Id
        WHERE b.Id = @id
      `),
      // The per-booking CrmCoApplicant table (not CrmCustomer's inline
      // CoApplicant* fields) is the authoritative source once a booking
      // exists — createCrmBookingRecord() seeds a row here from the
      // customer's intake-time co-applicant data, and Welcome Call's
      // checklist already counts against this table. Booking Details
      // should show the same list, not the intake-time snapshot.
      pool.request().input("id", sql.Int, id).query(
        `SELECT * FROM dbo.CrmCoApplicant WHERE BookingId = @id AND IsActive = 1 ORDER BY CreatedAt`),
      // The plots on a plot sale, one row each (empty for a unit booking).
      pool.request().input("id", sql.Int, id).query(`
        SELECT bp.PlotId, p.PlotName, p.PlotNo, p.SurveyNo, p.Facing, f.Name AS FacingName, p.IsCornerPlot,
               p.PlotWidthFt, p.PlotDepthFt, p.RoadWidthFt, bp.AreaSqFt, bp.RatePerSqFt, bp.PremiumAmount,
               bp.AllocatedValue, bp.Status, bp.IsPrimary
        FROM dbo.CrmBookingPlot bp
        JOIN dbo.PlotMaster p ON p.Id = bp.PlotId
        LEFT JOIN dbo.PlotFacingMaster f ON f.Code = p.Facing
        WHERE bp.BookingId = @id
        ORDER BY CASE WHEN bp.Status = N'Active' THEN 0 ELSE 1 END, bp.IsPrimary DESC, p.PlotName`),
    ]);
    if (!bkRes.recordset[0]) return res.status(404).json({ error: "Booking not found" });
    const milestones = milRes.recordset;
    const totalDue = sumMoney(milestones, (m) => m.AmountDue);
    const totalPaid = sumMoney(milestones, (m) => m.AmountPaid);
    const stageState = await getStageState(pool, id, { role: req.user?.role, userId: req.user?.userId ?? null });
    res.json({
      booking: bkRes.recordset[0],
      milestones,
      welcomeCalls: wcRes.recordset,
      agreement: agRes.recordset[0] || null,
      customer: custRes.recordset[0] || null,
      coApplicants: coAppRes.recordset,
      plots: plotRes.recordset,
      paymentSummary: { totalDue, totalPaid, balance: totalDue - totalPaid },
      stageState,
    });
  } catch (e) {
    console.error("[crm-bookings] GET /:id error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST / — create booking from an application. Unit selection is mandatory —
// the customer's chosen unit must exist in dbo.UnitMaster and must not
// already be attached to another active CRM booking. Delegates to the
// shared creation service (backend/services/crmEntityCreation.js) — the
// exact same function backend/services/saHandoff.js calls for the Sales
// Automation -> CRM handoff, so a booking created either way goes through
// identical Unit Master validation, milestone generation, and hold
// conversion — no second, drifting copy of this logic.
router.post("/", requirePageRight("crm-bookings", "create"), async (req, res) => {
  // Validate the request body up-front so downstream code never sees garbage.
  const { bookingCreateSchema } = require("../validation/crmBookingSchemas");
  const parse = bookingCreateSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ error: parse.error.issues[0]?.message || "Invalid request" });
  try {
    const pool = getPool();
    // If this booking is being created from an application, verify the
    // application has been submitted (Pending). Draft = wizard not complete.
    if (req.body.ApplicationId) {
      const appRow = await pool.request()
        .input("aid", sql.Int, parseInt(req.body.ApplicationId))
        .query("SELECT Status FROM dbo.CrmApplication WHERE Id = @aid AND IsActive = 1");
      if (!appRow.recordset.length) return res.status(404).json({ error: "Application not found" });
      const appStatus = appRow.recordset[0].Status;
      if (appStatus !== "Pending") {
        return res.status(400).json({
          error: `Cannot create a booking for a ${appStatus} application — the application must be submitted first`,
        });
      }
    }
    const { id: bookingId, BookingNo: bookingNo, tokenWarning } = await createCrmBookingRecord(pool, req.body, actorId(req));
    res.status(201).json({ success: true, id: bookingId, BookingNo: bookingNo, tokenWarning });
  } catch (e) {
    if (e instanceof CrmCreationError) return res.status(e.status).json({ error: e.message });
    console.error("[crm-bookings] POST error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});


// PUT /:id — update booking. Status is never accepted here — it starts
// 'Pending' at creation and only moves via /submit, /approve, /reject above,
// or becomes 'Cancelled' via the CrmCancellation approval cascade in
// crmCancellations.js. UnitType and AreaSqFt are also never accepted here —
// both are inherited once from Unit Master at creation and the unit itself
// never changes on an existing booking.
router.put("/:id", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    if (await assertNotFrozen(pool, id, res)) return;
    const rate  = b.RatePerSqFt != null ? parseFloat(b.RatePerSqFt) : null;
    const actor = actorId(req);

    const old = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, WorkflowStage, ReadyForApprovalAt, AssignedTo, AreaSqFt, PaymentPlanId, CompanyId, ProjectId, UnitId, TotalValue, BookingAmount, ParkingTotal, GrandTotal, ISNULL(IsParkingOnly, 0) AS IsParkingOnly FROM dbo.CrmBooking WHERE Id = @id AND IsActive = 1");
    if (!old.recordset.length) return res.status(404).json({ error: "Booking not found" });
    const oldRow = old.recordset[0];

    // Block financial field edits once the booking has entered the approval pipeline.
    // The approver must see exactly the figures they approved — silent mid-approval changes
    // would mean the approval is for different numbers than what was submitted.
    const APPROVAL_STAGES = ["MarketingHeadApproval", "DirectorApproval", "Confirmed"];
    const inApproval = APPROVAL_STAGES.includes(oldRow.WorkflowStage) || oldRow.ReadyForApprovalAt != null;
    const financialFields = ["RatePerSqFt", "TotalValue", "BookingAmount", "PaymentPlanId"];
    if (inApproval && financialFields.some(f => b[f] !== undefined)) {
      return res.status(400).json({ error: oldRow.WorkflowStage === "Confirmed"
        ? "This booking is approved — its rate, value, booking amount and payment plan are final. Cancel and re-book to change them."
        : `Financial fields (rate, value, booking amount, payment plan) cannot be changed once the booking is in ${oldRow.WorkflowStage || "the approval pipeline"}. Reject it back to Review first.` });
    }

    const existingArea = oldRow.AreaSqFt;

    const total = b.TotalValue != null ? parseFloat(b.TotalValue)
                : (existingArea && rate ? unitPrice(existingArea, rate) : null);

    // Changing the payment plan on a booking that already has milestone
    // history is NOT a cosmetic FK swap — the actual payment schedule
    // (amounts, due dates) was generated from the OLD plan and, unless
    // regenerated, silently keeps running on it while the record now claims
    // to be on the new one. Blocked once any real payment exists (nothing
    // to safely regenerate against); regenerated from scratch otherwise so
    // the schedule actually matches what's now selected — matching what
    // booking creation itself would have produced.
    // CrmPaymentPlanTemplate has a real row at Id 0 — `b.PaymentPlanId ?
    // parseInt(...) : null` would treat that as "no plan", so this checks
    // for null/undefined/"" explicitly instead of truthiness.
    const hasPlanId = (v) => v !== null && v !== undefined && v !== "";
    const newPlanId = b.PaymentPlanId !== undefined ? (hasPlanId(b.PaymentPlanId) ? parseInt(b.PaymentPlanId) : null) : undefined;
    const planIsChanging = newPlanId !== undefined && newPlanId !== oldRow.PaymentPlanId;
    let selectedPlanBookingAmount = null;
    if (planIsChanging && hasPlanId(newPlanId)) {
      const plotLine = await pool.request().input("bid", sql.Int, id)
        .query("SELECT TOP 1 1 AS x FROM dbo.CrmBookingPlot WHERE BookingId = @bid");
      if (plotLine.recordset.length) {
        return res.status(400).json({ error: "A plot sale has no payment plan — its schedule is the Booking Amount and the balance." });
      }
    }
    if (planIsChanging) {
      if (hasPlanId(newPlanId)) {
        // Same tag-based resolver Application/Booking creation use — the new
        // plan must be one of the unit's CrmUnitPaymentPlan tags (or the
        // unit has no tags, in which case any active plan is acceptable).
        try {
          if (oldRow.IsParkingOnly) {
            const pChk = await pool.request().input("pid", sql.Int, newPlanId)
              .query("SELECT Id FROM dbo.CrmPaymentPlanTemplate WHERE Id = @pid AND IsActive = 1");
            if (!pChk.recordset.length) return res.status(400).json({ error: "Selected Payment Plan does not exist or is inactive" });
          } else {
            await resolveApplicationPaymentPlan(pool, { preferredUnitId: oldRow.UnitId, paymentPlanId: newPlanId });
          }
        } catch (e) {
          return res.status(e.status || 400).json({ error: e.message });
        }
        const planAmountResult = await pool.request().input("pid", sql.Int, newPlanId)
          .query("SELECT BookingAmount FROM dbo.CrmPaymentPlanTemplate WHERE Id = @pid");
        selectedPlanBookingAmount = planAmountResult.recordset[0]?.BookingAmount ?? null;
      }
      const paid = await pool.request().input("bid", sql.Int, id).query(`
        SELECT COUNT(*) AS Cnt FROM dbo.CrmPaymentMilestone
        WHERE BookingId = @bid AND (AmountPaid > 0 OR Status IN ('${CrmStatus.PAID}', 'Waived'))
      `);
      if (paid.recordset[0]?.Cnt > 0) {
        return res.status(400).json({ error: "Cannot change payment plan — payments have already been recorded against the existing schedule" });
      }
    }

    // A plan's configured Booking Amount is the fixed first milestone for a
    // unit booking. Keep the booking header and the regenerated schedule in
    // sync when the plan changes, unless the request explicitly overrides it.
    // A selected unit plan owns its fixed Booking Amount. An explicit value
    // may correct an existing booking, but it cannot override a newly chosen
    // plan and then disagree with generateMilestonesForBooking.
    const effectiveBookingAmount = planIsChanging && newPlanId != null && selectedPlanBookingAmount != null
      ? Number(selectedPlanBookingAmount)
      : b.BookingAmount != null ? parseFloat(b.BookingAmount) : null;
    if (effectiveBookingAmount != null) {
      const effectiveTotal = oldRow.IsParkingOnly
        ? Number(oldRow.GrandTotal || oldRow.ParkingTotal || 0)
        : (total ?? Number(oldRow.TotalValue || 0));
      if (!Number.isFinite(effectiveBookingAmount) || effectiveBookingAmount < 0) {
        return res.status(400).json({ error: "Booking Amount must be a valid non-negative number" });
      }
      if (effectiveBookingAmount > effectiveTotal) {
        return res.status(400).json({ error: "Booking Amount cannot be more than the booking value" });
      }
    }

    // The booking field UPDATE, GST recalc, and (on a plan switch) the full
    // delete-and-regenerate of the payment schedule are one financial event
    // — wrapped so a failure partway through can never leave a booking on a
    // new PaymentPlanId/TotalValue with its old milestones deleted and no
    // replacement schedule generated (a booking with zero payment schedule).
    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request()
        .input("id",    sql.Int,           id)
        .input("pid",   sql.Int,           b.ProjectId   ? parseInt(b.ProjectId) : null)
        .input("pname", sql.NVarChar(200), b.ProjectName || null)
        .input("unit",  sql.NVarChar(100), b.UnitNo || null)
        .input("blk",   sql.NVarChar(100), b.BlockName   || null)
        .input("flr",   sql.NVarChar(100), b.FloorName   || null)
        .input("rate",  rateSqlType(), rate)
        .input("tot",   sql.Decimal(18,2), total)
        .input("bamt",  sql.Decimal(18,2), effectiveBookingAmount)
        .input("bdate", sql.Date,          b.BookingDate || null)
        .input("pmode", sql.NVarChar(50),  b.PaymentMode  || null)
        .input("asgn",  sql.Int,           b.AssignedTo   ? parseInt(b.AssignedTo) : null)
        .input("ppid",  sql.Int,           hasPlanId(b.PaymentPlanId) ? parseInt(b.PaymentPlanId) : null)
        .input("ppSet", sql.Bit,           b.PaymentPlanId !== undefined ? 1 : 0)
        .input("note",  sql.NVarChar(sql.MAX), b.Notes || null)
        .input("blkSet", sql.Bit, "BlockName" in b ? 1 : 0)
        .input("flrSet", sql.Bit, "FloorName" in b ? 1 : 0)
        .input("noteSet", sql.Bit, "Notes" in b ? 1 : 0)
        .input("ub",    sql.Int,           actorId(req))
        .query(`
          UPDATE dbo.CrmBooking SET
            ProjectId = ISNULL(@pid, ProjectId), ProjectName = ISNULL(@pname, ProjectName),
            UnitNo = ISNULL(@unit, UnitNo), -- Only overwrite what the save sent (a partial save kept wiping these).
            BlockName = CASE WHEN @blkSet = 1 THEN @blk ELSE BlockName END,
            FloorName = CASE WHEN @flrSet = 1 THEN @flr ELSE FloorName END,
            RatePerSqFt = ISNULL(@rate, RatePerSqFt),
            TotalValue = ISNULL(@tot, TotalValue),
            BookingAmount = ISNULL(@bamt, BookingAmount),
            BookingDate = ISNULL(@bdate, BookingDate), PaymentMode = ISNULL(@pmode, PaymentMode),
            AssignedTo = ISNULL(@asgn, AssignedTo),
            PaymentPlanId = CASE WHEN @ppSet = 1 THEN @ppid ELSE PaymentPlanId END,
            -- HsnCode is no longer settable here — it's fully auto-resolved by
            -- recalculateBookingGst below (Unit+Parking value decides 1% vs
            -- 5%), never a manual per-booking input. See migration 283.
            -- GrandTotal tracks TotalValue changes without disturbing the
            -- already-rolled-up Parking/ExtraCharges totals.
            GrandTotal = ISNULL(@tot, TotalValue) + ParkingTotal + ExtraChargesTotal,
            Notes = CASE WHEN @noteSet = 1 THEN @note ELSE Notes END, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @id AND IsActive = 1
        `);

      // The line values must follow a new total before anything reads them
      // (the GST recalculation just below splits land from built by them).
      if (total != null && Number(total) !== Number(oldRow.TotalValue)) {
        await reallocateBookingLines(tx, id, total);
      }

      // TotalValue may have just moved — Unit+Parking could have crossed the
      // Rs. 45L GST bracket.
      await recalculateBookingGst(tx, id);

      await logCrmAudit(tx, "Booking", id, actor, [
        { field: "AssignedTo", oldVal: oldRow.AssignedTo, newVal: b.AssignedTo },
      ]);

      const totalChanged = total != null && Number(total) !== Number(oldRow.TotalValue);
      const bookingAmountChanged = effectiveBookingAmount != null && Number(effectiveBookingAmount) !== Number(oldRow.BookingAmount || 0);
      const land = (totalChanged || bookingAmountChanged) ? await rebuildLandSchedule(tx, id, actor) : { rebuilt: false };
      if (land.rebuilt) {
        // Plot sale: schedule re-derived from the new value / Booking Amount.
      } else if (land.reason === "money is already recorded against the schedule") {
        // Never reshape a plot schedule money has already landed on.
        if (totalChanged) await recalculateRemainingMilestones(tx, id);
      } else if (planIsChanging) {
        await tx.request().input("bid", sql.Int, id).query("DELETE FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid");
        const effectiveTotal = oldRow.IsParkingOnly
          ? Number(oldRow.GrandTotal || oldRow.ParkingTotal || 0)
          : (total ?? oldRow.TotalValue);
        await generateMilestonesForBooking(tx, id, effectiveTotal, newPlanId, b.BookingDate || null, actor,
          effectiveBookingAmount != null ? effectiveBookingAmount : oldRow.BookingAmount, { isParkingOnly: !!oldRow.IsParkingOnly });
      } else if ((totalChanged || bookingAmountChanged) && !(await tx.request().input("bid", sql.Int, id)
          .query("SELECT TOP 1 1 AS x FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid")).recordset.length) {
        // No schedule at all (e.g. it was booked before it had a price) — the
        // new price gets the schedule booking creation would have made.
        const cur = (await tx.request().input("bid", sql.Int, id)
          .query("SELECT PaymentPlanId, BookingAmount, BookingDate, TotalValue, ParkingTotal, GrandTotal, ISNULL(IsParkingOnly, 0) AS IsParkingOnly FROM dbo.CrmBooking WHERE Id = @bid")).recordset[0];
        const curTotal = cur?.IsParkingOnly ? Number(cur.GrandTotal || cur.ParkingTotal || 0) : Number(total ?? cur?.TotalValue ?? 0);
        await generateMilestonesForBooking(tx, id, curTotal, cur.PaymentPlanId, cur.BookingDate, actor, Number(cur.BookingAmount || 0), { isParkingOnly: !!cur?.IsParkingOnly });
      } else if (total != null && total !== oldRow.TotalValue) {
        // TotalValue moved (rate correction) without a plan switch — the
        // existing schedule's ₹/% no longer add up to what's actually owed.
        // A plan switch already regenerates the whole schedule from scratch
        // above, so this only fires on the "same plan, new total" path.
        await recalculateRemainingMilestones(tx, id);
      }

      if (bookingAmountChanged && !planIsChanging && !land.rebuilt && land.reason !== "money is already recorded against the schedule") {
        const effectivePlanId = newPlanId !== undefined ? newPlanId : oldRow.PaymentPlanId;
        let rebuiltParkingSchedule = false;
        if (oldRow.IsParkingOnly && effectivePlanId == null) {
          const locked = (await tx.request().input("bid", sql.Int, id).query(`
            SELECT COUNT(*) AS n FROM dbo.CrmPaymentMilestone
            WHERE BookingId = @bid AND ExtraChargeId IS NULL AND ParkingAllotmentId IS NULL
              AND (ISNULL(AmountPaid, 0) > 0 OR Status IN ('${CrmStatus.PAID}', 'Waived'))
          `)).recordset[0]?.n || 0;
          if (!locked) {
            await tx.request().input("bid", sql.Int, id)
              .query("DELETE FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid AND ExtraChargeId IS NULL AND ParkingAllotmentId IS NULL");
            const curBk = (await tx.request().input("bid", sql.Int, id)
              .query("SELECT GrandTotal, ParkingTotal, BookingAmount, BookingDate FROM dbo.CrmBooking WHERE Id = @bid")).recordset[0];
            const pTotal = Number(curBk?.GrandTotal || curBk?.ParkingTotal || 0);
            await generateMilestonesForBooking(tx, id, pTotal, null, curBk?.BookingDate, actor, Number(curBk?.BookingAmount || 0), { isParkingOnly: true });
            rebuiltParkingSchedule = true;
          }
        }
        if (!rebuiltParkingSchedule) {
          const fixedMilestoneId = await syncBookingAmountMilestone(tx, id);
          if (fixedMilestoneId) await recalculateRemainingMilestones(tx, id, { fixedMilestoneId });
        }
      }

      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }

    res.json({ success: true, milestonesRegenerated: planIsChanging });
  } catch (e) {
    console.error("[crm-bookings] PUT error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});


// GET /:id/unit-change-log — history of unit changes for a booking
// One property: a plot and the villa built on it, held by the same customer,
// shown as one schedule (land balance first) with one total price / paid / due.
router.get("/:id/property", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const property = await require("../services/villaLand").propertyOfBooking(getPool(), id);
    if (!property.bookings.length) return res.status(404).json({ error: "Booking not found" });
    res.json(property);
  } catch (e) {
    console.error("[crm-bookings] GET property error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

router.get("/:id/unit-change-log", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const result = await pool.request().input("bid", sql.Int, id).query(`
      SELECT l.*, ou.UnitName AS OldUnitName, nu.UnitName AS NewUnitName, u.name AS ChangedByName
      FROM dbo.CrmUnitChangeLog l
      LEFT JOIN dbo.UnitMaster ou ON ou.Id = l.OldUnitId
      LEFT JOIN dbo.UnitMaster nu ON nu.Id = l.NewUnitId
      LEFT JOIN dbo.Users u ON u.id = l.ChangedBy
      WHERE l.BookingId = @bid
      ORDER BY l.ChangedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-bookings] GET unit-change-log error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /:id/submit — re-submit a Rejected booking for approval. New bookings
// already land in Pending on creation, so this only matters for the
// Rejected -> Pending resubmit path (ApprovalActions renders Submit there).
router.put("/:id/submit", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const pool = getPool();
    if (await assertNotFrozen(pool, id, res)) return;
    const result = await approvalTransition("crm-bookings", id, CrmStatus.PENDING, userEmail, req.user?.role);
    res.json({ success: true, status: result.newStatus });
  } catch (e) {
    console.error("[crm-bookings] submit error:", e.message);
    res.status(e.status || 400).json({ error: e.message });
  }
});

// Shared readiness gate: both this route's own pre-check and
// submitForApproval() (crmBookingStageService.js, the actual authoritative
// gate that performs the transition) must agree on what "ready" means.
//
// Previously this checked booking.UnitReviewConfirmed/PlanReviewConfirmed —
// two standalone self-confirm fields with their own confirm-unit/confirm-plan
// routes — SEPARATELY from the Data Review checklist's own ProjectUnitRate/
// PaymentPlanAmounts items, even though both were asserting the same two
// facts. submitForApproval() already hard-requires the entire 7-item
// checklist checked before it will do anything, which already guarantees
// ProjectUnitRate and PaymentPlanAmounts are Checked — so the separate
// Unit/Plan booleans were pure redundant bookkeeping being kept in sync by
// firing two API calls per click on the frontend. Checking the checklist
// directly here removes the second, parallel system entirely: one source of
// truth (the checklist), one action per fact.
async function checkBookingApprovalReadiness(pool, id) {
  const row = await pool.request().input("id", sql.Int, id).query(`
    SELECT b.ApplicationId, b.TotalValue, b.GrandTotal, b.ParkingTotal, ISNULL(b.IsParkingOnly, 0) AS IsParkingOnly
    FROM dbo.CrmBooking b
    WHERE b.Id = @id
  `);
  if (!row.recordset.length) return { notFound: true, missing: [] };
  const chk = row.recordset[0];

  const checklistItems = await ensureChecklistRows(pool, chk.ApplicationId, 1);
  const uncheckedCount = checklistItems.filter((it) => it.CheckStatus !== "Checked").length;

  const missing = [];
  if (uncheckedCount > 0) missing.push(`Data Review Checklist (${uncheckedCount} item(s) unchecked)`);
  // A booking can start at ₹0 (e.g. a plot with no rate yet, or a unit with
  // no saleable area), but it can never be approved at ₹0 — a ticked
  // checklist alone mustn't let a zero-value sale through.
  const bookingValue = chk.IsParkingOnly ? Number(chk.GrandTotal || chk.ParkingTotal || 0) : Number(chk.TotalValue || 0);
  if (!(bookingValue > 0)) missing.push(chk.IsParkingOnly ? "Parking total is ₹0 — configure or enter a parking rate" : "Total value is ₹0 — set the rate (and the unit's saleable area)");
  return { notFound: false, missing };
}

// The Unit/Rate/Total-Value and Payment-Plan self-confirm mechanism
// (confirm-unit/revert-unit/confirm-plan/revert-plan) has been removed.
// Those two facts are now asserted exactly once, by the Data Review
// checklist's own ProjectUnitRate/PaymentPlanAmounts items (see
// checkBookingApprovalReadiness above and renderChecklistItem in
// CrmBookingDetail.tsx) — not by a second, parallel set of booking columns
// kept in sync from the frontend. UnitReviewConfirmed/PlanReviewConfirmed
// columns are left in place on dbo.CrmBooking (no migration, no data loss)
// but nothing reads or writes them anymore.


// Who Approval Setup names for one step of a workflow (its roles and named
// people), each once — the people told when a booking reaches that step.
const usersForApprovalStep = usersNamedInStep;

// Tells whoever a booking now waits on — never the person who just acted.
async function notifyBookingTurn(pool, bookingId, userIds, actor, type, title, body) {
  for (const uid of userIds) {
    if (!uid || uid === actor) continue;
    await emitNotification(pool, uid, type, title, body, bookingId, "crm_booking");
  }
}

// PUT /:id/ready-for-approval — staff-facing "Book" action. Re-runs the
// exact same readiness gate PUT /:id/approve enforces, so a booking can
// never be marked "ready" and then be surprised by a rejection for the same
// missing item. Stamps ReadyForApprovalAt (which the Admin Approval Inbox
// now requires before it will even list a Pending booking — see
// approvalInbox.js), and notifies every
// admin/super_admin/marketing_head that a booking is waiting on them.
router.put("/:id/ready-for-approval", requirePageRight("crm-bookings", "edit"), VERIFY, async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    if (await assertNotFrozen(pool, id, res)) return;
    const activeErr = await requireActiveBooking(pool, id);
    if (activeErr) return res.status(400).json({ error: activeErr });

    const readiness = await checkBookingApprovalReadiness(pool, id);
    if (readiness.notFound) return res.status(404).json({ error: "Booking not found" });
    if (readiness.missing.length) {
      return res.status(400).json({ error: `Cannot submit for approval — confirm ${readiness.missing.join(" and ")} first` });
    }
    // A booking goes for approval only with a price and a payment schedule.
    const sched = (await pool.request().input("id", sql.Int, id).query(`
      SELECT b.TotalValue, b.GrandTotal, b.ParkingTotal, ISNULL(b.IsParkingOnly, 0) AS IsParkingOnly,
             (SELECT COUNT(*) FROM dbo.CrmPaymentMilestone m WHERE m.BookingId = b.Id) AS Milestones
      FROM dbo.CrmBooking b WHERE b.Id = @id`)).recordset[0];
    const schedValue = sched?.IsParkingOnly ? Number(sched?.GrandTotal || sched?.ParkingTotal || 0) : Number(sched?.TotalValue || 0);
    if (!(schedValue > 0)) return res.status(400).json({ error: "Cannot submit for approval — this booking has no price. Set the rate first." });
    if (!sched.Milestones) return res.status(400).json({ error: "Cannot submit for approval — this booking has no payment schedule. Re-save its rate / payment plan to create one." });

    const actor = actorId(req);
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const stageResult = await submitForApproval(pool, id, userEmail, req.user?.role, actor);

    // Money Receipt only ever becomes real once the booking has actually
    // been submitted for approval here — not the instant the Data Review
    // checklist happens to be fully ticked, which can sit there for a
    // while before staff actually hit Confirm & Book. submitForApproval
    // above already hard-requires the checklist complete, so this is
    // strictly the later of the two gates.
    let mrWarning = null;
    try {
      // Sent again after a send-back: the receipt still waiting (not yet with
      // Finance) is redrawn from the booking as it is now — its token, mode
      // and cheque / transaction details may have been corrected meanwhile.
      await refreshUnsentMoneyReceipt(pool, id);
      await createMoneyReceiptAfterDataReview(pool, id, actor);
    } catch (mrErr) {
      console.error("[crm-bookings] auto money receipt creation on submit-for-approval failed:", mrErr.message);
      mrWarning = mrErr.message;
    }

    const booking = await pool.request().input("id", sql.Int, id).query("SELECT BookingNo FROM dbo.CrmBooking WHERE Id = @id");
    const bookingNo = booking.recordset[0]?.BookingNo;
    // Told: the full-access users and the Marketing Head switch's people (Approval Setup), plus below whoever the
    // booking's first approval step names. No role names here.
    const fullReq = pool.request();
    const fullNames = FULL_ACCESS_ROLES.map((r, i) => { fullReq.input(`f${i}`, sql.NVarChar(100), r); return `@f${i}`; });
    const admins = await fullReq.query(`
      SELECT u.id FROM dbo.Users u
      JOIN dbo.Role r ON r.RId = u.RoleId
      WHERE LOWER(r.RName) IN (${fullNames.join(", ")}) AND u.discontinue = 0
    `);
    admins.recordset.push(...[...(await usersNamedInStep(pool, MARKETING_HEAD_MODULE, 0))].map((uid) => ({ id: uid })));
    // In parallel: whoever Approval Setup names for the booking's first approval step
    // (its roles or named people) is told too — each person once.
    const notify = new Set([...admins.recordset.map((a) => a.id), ...(await usersForApprovalStep(pool, "crm-bookings", 0))]);
    await notifyBookingTurn(pool, id, notify, null, "crm_booking_ready_for_approval",
      "Booking Ready for Approval", `Booking ${bookingNo} has cleared its checklist and is ready for approval.`);

    res.json({ success: true, ...stageResult, mrWarning });
  } catch (e) {
    console.error("[crm-bookings] ready-for-approval error:", e.message);
    const status = e.status && typeof e.status === "number" && e.status >= 400 && e.status < 600 ? e.status : 500;
    res.status(status).json({ error: e.message || "An internal error occurred. Please try again later." });
  }
});

// POST /:id/trigger-money-receipt — recovery action for bookings where the
// auto-created Money Receipt was silently dropped (PDF error, missing amount,
// etc.) on Confirm & Book, and the booking has since moved past Review.
// Only usable when no non-Bounced MR exists (skipIfExists handles duplicates).
router.post("/:id/trigger-money-receipt", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const activeErr = await requireActiveBooking(pool, id);
    if (activeErr) return res.status(400).json({ error: activeErr });
    const result = await createMoneyReceiptAfterDataReview(pool, id, actorId(req));
    if (!result) return res.status(400).json({ error: "Amount must be greater than 0" });
    res.status(result.existing ? 200 : 201).json({ success: true, ...result });
  } catch (e) {
    console.error("[crm-bookings] trigger-money-receipt error:", e.message);
    res.status(e.status || 400).json({ error: e.message });
  }
});

async function getBookingApplicationId(pool, bookingId) {
  const r = await pool.request().input("id", sql.Int, bookingId)
    .query("SELECT ApplicationId, Status AS BookingStatus FROM dbo.CrmBooking WHERE Id = @id");
  return r.recordset[0] || null;
}

// ── Data Review checklist (the merged, former Level-1 Application check) ──
// The same 7 items that used to gate the Application's own separate
// Approve now live here instead, on the Booking, as the actual content of
// the "Review" workflow stage — a different-department reviewer confirms
// KYC/Project-Unit-Rate/Payment-Plan/Bank-Deposit/Broker/Source/Documents
// against the real data, item by item, before the booking can be Submitted
// for Approval (see submitForApproval in crmBookingStageService.js, which
// also requires this checklist fully checked). Stored at Level=1 in the
// shared table (dbo.CrmApplicationVerificationChecklist), keyed by the
// booking's own ApplicationId. Gated on WorkflowStage='Review' rather than
// Status='Pending' — Status stays 'Pending' for the entire Review ->
// MarketingHeadApproval -> DirectorApproval pipeline now, only WorkflowStage
// actually tracks where a booking is.

// GET /:id/checklist — current Data Review checklist state for this booking.
router.get("/:id/checklist", requirePageRight("crm-bookings", "view"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const bk = await getBookingApplicationId(pool, id);
    if (!bk) return res.status(404).json({ error: "Booking not found" });

    const items = await ensureChecklistRows(pool, bk.ApplicationId, 1);
    const allChecked = items.length > 0 && items.every((it) => it.CheckStatus === "Checked");
    const hasOpenRecheck = items.some((it) => it.CheckStatus === "NeedsRecheck");
    res.json({ items, allChecked, hasOpenRecheck, bookingStatus: bk.BookingStatus });
  } catch (e) {
    console.error("[crm-bookings] GET checklist error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /:id/checklist/:itemKey/check — reviewer ticks one item. Only valid
// while the Booking is at the Review stage. remarks optional (confirming note).
router.put("/:id/checklist/:itemKey/check", requirePageRight("crm-bookings", "edit"), VERIFY, async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  const { itemKey } = req.params;
  try {
    const pool = getPool();
    if (await assertNotFrozen(pool, id, res)) return;
    const actor = actorId(req);
    const bk = await getBookingApplicationId(pool, id);
    if (!bk) return res.status(404).json({ error: "Booking not found" });
    const stage = await getStageState(pool, id);
    if (stage?.WorkflowStage !== "Review") {
      return res.status(400).json({ error: `Checklist can only be verified while the booking is at the Review stage — current stage: ${stageLabel(stage?.WorkflowStage)}` });
    }

    await ensureChecklistRows(pool, bk.ApplicationId, 1);
    const item = await checkItem(pool, bk.ApplicationId, itemKey, { actor, remarks: req.body?.remarks, level: 1 });

    const items = await ensureChecklistRows(pool, bk.ApplicationId, 1);
    const allChecked = items.every((it) => it.CheckStatus === "Checked");
    // Money Receipt is NOT created here anymore — the checklist being fully
    // checked is only half the gate. It's created once the booking is
    // actually submitted for approval (PUT /:id/ready-for-approval, "Confirm
    // & Book"), which itself requires this same checklist complete first.
    // See createMoneyReceiptAfterDataReview's call site there.

    res.json({ success: true, item, allChecked });
  } catch (e) {
    console.error("[crm-bookings] checklist check error:", e.message);
    res.status(e.status || 400).json({ error: e.message });
  }
});

// PUT /:id/checklist/:itemKey/uncheck — reviewer retracts their own check.
router.put("/:id/checklist/:itemKey/uncheck", requirePageRight("crm-bookings", "edit"), VERIFY, async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  const { itemKey } = req.params;
  try {
    const pool = getPool();
    if (await assertNotFrozen(pool, id, res)) return;
    const actor = actorId(req);
    const bk = await getBookingApplicationId(pool, id);
    if (!bk) return res.status(404).json({ error: "Booking not found" });
    const stage = await getStageState(pool, id);
    if (stage?.WorkflowStage !== "Review") {
      return res.status(400).json({ error: `Checklist can only be verified while the booking is at the Review stage — current stage: ${stageLabel(stage?.WorkflowStage)}` });
    }

    await ensureChecklistRows(pool, bk.ApplicationId, 1);
    const item = await uncheckItem(pool, bk.ApplicationId, itemKey, { actor, level: 1 });
    res.json({ success: true, item });
  } catch (e) {
    console.error("[crm-bookings] checklist uncheck error:", e.message);
    res.status(e.status || 400).json({ error: e.message });
  }
});

// PUT /:id/checklist/:itemKey/flag — reviewer flags one item as wrong.
// Remark mandatory. Logged to CrmApplicationStatusLog (against the
// booking's own ApplicationId) so it's visible in the same Status History
// panel other flags already show up in.
router.put("/:id/checklist/:itemKey/flag", requirePageRight("crm-bookings", "edit"), VERIFY, async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  const { itemKey } = req.params;
  try {
    if (!req.body?.remarks?.trim()) {
      return res.status(400).json({ error: "A remark is required so the preparer knows what to fix on this item" });
    }
    const pool = getPool();
    if (await assertNotFrozen(pool, id, res)) return;
    const actor = actorId(req);
    const bk = await getBookingApplicationId(pool, id);
    if (!bk) return res.status(404).json({ error: "Booking not found" });
    const stage = await getStageState(pool, id);
    if (stage?.WorkflowStage !== "Review") {
      return res.status(400).json({ error: `Checklist can only be verified while the booking is at the Review stage — current stage: ${stageLabel(stage?.WorkflowStage)}` });
    }

    await ensureChecklistRows(pool, bk.ApplicationId, 1);
    const remark = req.body.remarks.trim();
    const item = await flagItem(pool, bk.ApplicationId, itemKey, { actor, remarks: remark, level: 1 });

    const itemDef = CHECKLIST_ITEMS.find((c) => c.key === itemKey);
    await logStatusChange(pool, bk.ApplicationId, CrmStatus.PENDING, CrmStatus.PENDING, "DataReviewRecheck", `${itemDef?.label || itemKey}: ${remark}`, actor);

    res.json({ success: true, item });
  } catch (e) {
    console.error("[crm-bookings] checklist flag error:", e.message);
    res.status(e.status || 400).json({ error: e.message });
  }
});

// PUT /:id/checklist/:itemKey/resubmit — preparer-side: "I've fixed what
// was flagged." Only valid on an item currently NeedsRecheck, only while
// the Booking is still at the Review stage.
router.put("/:id/checklist/:itemKey/resubmit", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  const { itemKey } = req.params;
  try {
    const pool = getPool();
    if (await assertNotFrozen(pool, id, res)) return;
    const actor = actorId(req);
    const bk = await getBookingApplicationId(pool, id);
    if (!bk) return res.status(404).json({ error: "Booking not found" });
    const stage = await getStageState(pool, id);
    if (stage?.WorkflowStage !== "Review") {
      return res.status(400).json({ error: `Checklist can only be revised while the booking is at the Review stage — current stage: ${stageLabel(stage?.WorkflowStage)}` });
    }

    const item = await resubmitItem(pool, bk.ApplicationId, itemKey, { actor, level: 1 });

    const itemDef = CHECKLIST_ITEMS.find((c) => c.key === itemKey);
    await logStatusChange(pool, bk.ApplicationId, CrmStatus.PENDING, CrmStatus.PENDING, "DataReviewRevised", `${itemDef?.label || itemKey}: marked as revised, awaiting recheck`, actor);

    res.json({ success: true, item });
  } catch (e) {
    console.error("[crm-bookings] checklist resubmit error:", e.message);
    res.status(e.status || 400).json({ error: e.message });
  }
});

// PUT /:id/approve — staged Booking approval. Review -> Marketing Head ->
// Director -> Confirmed. The old separate Level-2 checklist approval is no
// longer a gate; its review logic now lives in the booking page checklist.
router.put("/:id/approve", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;

    const pool0 = getPool();
    if (await assertNotFrozen(pool0, id, res)) return;
    const stageRow = await getStageState(pool0, id);
    const stage = stageRow?.WorkflowStage;
    const result = await approveStageRequest(pool0, id, stage, userEmail, req.user?.role, actorId(req));

    // Auto-flow: an approved booking's very next step is the welcome call —
    // push that to the assigned salesperson instead of waiting for them to
    // notice the booking list changed.
    if (result.confirmed) {
      const pool = pool0;
      const row = await pool.request().input("id", sql.Int, id)
        .query("SELECT BookingNo, AssignedTo FROM dbo.CrmBooking WHERE Id = @id");
      const booking = row.recordset[0];
      if (booking?.AssignedTo) {
        await emitNotification(pool, booking.AssignedTo, "crm_welcome_call_due",
          "Welcome Call Due",
          `Booking ${booking.BookingNo} is approved — make the welcome call to proceed.`,
          id, "crm_booking");
      }
      // A12: Trigger automated customer communication (SMS/WhatsApp/Email).
      // This used to sit inside the `if (booking?.AssignedTo)` block above —
      // triggerBookingConfirmed() only ever reads the applicant's own
      // Mobile/Email (verified in services/communicationTriggers.js), it has
      // no dependency on the booking having an assigned salesperson. Nesting
      // it there meant any booking approved before a salesperson got
      // assigned silently never sent the customer their booking-confirmed
      // SMS/WhatsApp/Email at all.
      // Not awaited: real providers can take seconds, and approval shouldn't wait on them.
      triggerBookingConfirmed(pool, id).catch(() => {});
    } else {
      // Approved at Marketing Head: the Director's turn — tell them.
      try {
        const bk = (await pool0.request().input("id", sql.Int, id).query("SELECT BookingNo FROM dbo.CrmBooking WHERE Id = @id")).recordset[0];
        await notifyBookingTurn(pool0, id, await usersForApprovalStep(pool0, "crm-bookings", 1), actorId(req), "crm_booking_ready_for_approval",
          "Booking waiting for Director approval", `Booking ${bk?.BookingNo || ""} is approved by the Marketing Head and waits for your approval.`);
      } catch (nErr) { console.error("[crm-bookings] director notification failed:", nErr.message); }
    }

    res.json({ success: true, status: result.confirmed ? "Approved" : "Pending", ...result });
  } catch (e) {
    console.error("[crm-bookings] approve error:", e.message);
    res.status(e.status || (e.message.includes("not authorized") ? 403 : 400)).json({ error: e.message });
  }
});

// PUT /:id/reject — mandatory remarks; bounces back one stage, never cancels.
router.put("/:id/reject", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const pool = getPool();
    if (await assertNotFrozen(pool, id, res)) return;
    const stageRow = await getStageState(pool, id);
    const result = await rejectStageRequest(pool, id, stageRow?.WorkflowStage, userEmail, req.user?.role, actorId(req), req.body?.note || req.body?.remarks,
      { toStage: req.body?.toStage || null });
    // Sent back: tell whoever it now waits on, with the reason.
    try {
      const bk = (await pool.request().input("id", sql.Int, id).query(`
        SELECT b.BookingNo, b.AssignedTo, a.CreatedBy AS AppCreatedBy
        FROM dbo.CrmBooking b LEFT JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId WHERE b.Id = @id`)).recordset[0] || {};
      const remark = String(req.body?.note || req.body?.remarks || "").trim();
      const from = stageLabel(stageRow?.WorkflowStage);
      const toReview = result.stage === "Review";
      const who = toReview
        // Back to Data Review: the preparer corrects it, the verifier re-checks.
        ? new Set([bk.AssignedTo, bk.AppCreatedBy, ...(await usersForApprovalStep(pool, "crm-booking-verification", 0))].filter(Boolean))
        // Back to Marketing Head: theirs to approve again or send further back.
        : await usersForApprovalStep(pool, "crm-bookings", 0);
      await notifyBookingTurn(pool, id, who, actorId(req), "crm_booking_sent_back",
        `Booking sent back — ${from}`,
        `Booking ${bk.BookingNo || ""} was sent back from ${from}: "${remark.slice(0, 200)}". ${toReview ? "Correct the application, then verify and send it again." : "Approve again, or send it back to Data Review."}`);
    } catch (nErr) { console.error("[crm-bookings] send-back notification failed:", nErr.message); }
    res.json({ success: true, status: CrmStatus.PENDING, ...result });
  } catch (e) {
    console.error("[crm-bookings] reject error:", e.message);
    res.status(e.status || (e.message.includes("not authorized") ? 403 : 400)).json({ error: e.message });
  }
});

// POST /:id/freeze — admin-only. Puts a hard lock on the booking preventing any
// staff-driven status change (submit for approval, document generation, etc.).
// Used for: legal disputes, court injunctions, developer-initiated project holds.
// FreezeExpiresAt is required — freezes must not be open-ended.
router.post("/:id/freeze", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  const { reason, expiresAt } = req.body || {};
  if (!reason || !reason.trim()) return res.status(400).json({ error: "reason is required to freeze a booking" });
  if (!expiresAt) return res.status(400).json({ error: "expiresAt is required — freezes must have an expiry date" });
  try {
    const pool = getPool();
    const check = await pool.request().input("id", sql.Int, id)
      .query("SELECT Id, BookingNo, IsFrozen FROM dbo.CrmBooking WHERE Id = @id AND IsActive = 1");
    if (!check.recordset.length) return res.status(404).json({ error: "Booking not found" });
    if (check.recordset[0].IsFrozen) return res.status(409).json({ error: "Booking is already frozen" });

    await pool.request()
      .input("id",  sql.Int,       id)
      .input("by",  sql.Int,       actorId(req))
      .input("rsn", sql.NVarChar(500), reason.trim())
      .input("exp", sql.DateTime2, new Date(expiresAt))
      .query(`
        UPDATE dbo.CrmBooking SET
          IsFrozen = 1, FrozenAt = SYSDATETIME(),
          FrozenBy = @by, FreezeReason = @rsn, FreezeExpiresAt = @exp,
          UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);
    await logCrmAudit(pool, "Booking", id, actorId(req), [
      { field: "IsFrozen", oldVal: 0, newVal: 1 },
      { field: "FreezeReason", oldVal: null, newVal: reason.trim() },
    ]);
    res.json({ success: true, message: `Booking ${check.recordset[0].BookingNo} frozen until ${expiresAt}` });
  } catch (e) {
    console.error("[crm-bookings] freeze error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// DELETE /:id/freeze (unfreeze) — admin-only. Clears the freeze lock.
router.delete("/:id/freeze", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const check = await pool.request().input("id", sql.Int, id)
      .query("SELECT Id, BookingNo, IsFrozen FROM dbo.CrmBooking WHERE Id = @id");
    if (!check.recordset.length) return res.status(404).json({ error: "Booking not found" });
    if (!check.recordset[0].IsFrozen) return res.status(409).json({ error: "Booking is not frozen" });

    await pool.request().input("id", sql.Int, id).query(`
      UPDATE dbo.CrmBooking SET
        IsFrozen = 0, FrozenAt = NULL,
        FrozenBy = NULL, FreezeReason = NULL, FreezeExpiresAt = NULL,
        UpdatedAt = SYSDATETIME()
      WHERE Id = @id
    `);
    await logCrmAudit(pool, "Booking", id, actorId(req), [
      { field: "IsFrozen", oldVal: 1, newVal: 0 },
    ]);
    res.json({ success: true, message: `Booking ${check.recordset[0].BookingNo} unfrozen` });
  } catch (e) {
    console.error("[crm-bookings] unfreeze error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// DELETE /:id - admin cleanup only. This is intentionally not the business
// cancellation flow: once a booking has entered approval or downstream
// execution, staff must use Cancellation Request so refunds, parking, legal
// records, and audit steps are handled explicitly.
// Soft-deletes a booking (IsActive = 0, nothing erased) and releases what it
// held. Allowed until the booking is fully approved and while no money or legal
// record hangs off it. Shared by DELETE /:id here and the application delete
// (routes/crmApplications.js), which removes a not-yet-approved booking first.
// Throws an Error with .status on refusal.
const isBookingFullyApproved = (b) => b.Status === CrmStatus.APPROVED || !!b.DirectorApprovedAt || !!b.ConfirmedAt;
async function softDeleteBooking(pool, id, actor) {
    const rowRes = await pool.request().input("id", sql.Int, id).query(`
      SELECT Id, BookingNo, ApplicationId, UnitId, Status, IsActive, WorkflowStage,
             ReadyForApprovalAt, MarketingHeadApprovedAt, DirectorApprovedAt, ConfirmedAt
      FROM dbo.CrmBooking
      WHERE Id = @id AND IsActive = 1
    `);
    const booking = rowRes.recordset[0];
    if (!booking) throw Object.assign(new Error("Booking not found"), { status: 404 });

    const isCancelled = booking.Status === "Cancelled";
    const progressedReasons = [];

    if (!isCancelled) {
      // For active bookings, redirect to the cancellation workflow if already progressed.
      // Deletable at any point before FULL approval (Data Review, Marketing Head,
      // Director pending); once fully approved it goes through Cancellation.
      if (isBookingFullyApproved(booking)) progressedReasons.push("booking is fully approved");
    }

    // Cancelled bookings: only legal/financial records are permanent — operational
    // records (handover, NOC, welcome call, etc.) are cleaned up on permanent delete.
    // Active bookings: the full downstream check applies to redirect to cancellation.
    const downstreamSql = isCancelled ? `
      SELECT
        (SELECT COUNT(*) FROM dbo.CrmAgreement WHERE BookingId = @bid) AS Agreements,
        (SELECT COUNT(*) FROM dbo.CrmSalesDeed WHERE BookingId = @bid) AS SalesDeeds,
        (SELECT COUNT(*) FROM dbo.CrmInvoice WHERE BookingId = @bid AND Status NOT IN ('Void','Rejected')) AS Invoices,
        (SELECT COUNT(*) FROM dbo.CrmMoneyReceipt WHERE BookingId = @bid AND Status <> 'Rejected') AS MoneyReceipts,
        (SELECT COUNT(*) FROM dbo.CrmOnAccountPayment WHERE BookingId = @bid) AS OnAccountPayments,
        (SELECT COUNT(*) FROM dbo.CrmPaymentReceipt r
          JOIN dbo.CrmPaymentMilestone m ON m.Id = r.MilestoneId WHERE m.BookingId = @bid) AS PaymentReceipts,
        (SELECT COUNT(*) FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid
          AND (AmountPaid > 0 OR Status IN ('Paid', 'Waived'))) AS PaidMilestones,
        (SELECT COUNT(*) FROM dbo.ReceivedPayment rp
          WHERE (rp.CrmBookingId = @bid OR rp.CrmMilestoneId IN
            (SELECT Id FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid))
            AND ISNULL(rp.RPStatus,'') <> 'Rejected') AS ReceivedPayments
    ` : bookingDownstreamSql;

    const downstream = await pool.request().input("bid", sql.Int, id).query(downstreamSql);
    const d = downstream.recordset[0] || {};
    for (const [label, count] of Object.entries(d)) {
      if (Number(count) > 0) progressedReasons.push(label);
    }
    if (progressedReasons.length) {
      throw Object.assign(new Error(isCancelled
          ? `Cannot remove booking ${booking.BookingNo} — it has legal or financial records (${progressedReasons.join(", ")}) that form a permanent audit trail and cannot be deleted.`
          : `Cannot delete booking ${booking.BookingNo} because it has progressed: ${progressedReasons.join(", ")}. Use Cancellation Request instead.`), { status: 400 });
    }

    // Same rule as cancellation: the land under a booked villa can't be let go.
    const villaOnLand = await require("../services/villaLand").villaBookedOnLandOf(pool, id);
    if (villaOnLand) {
      throw Object.assign(new Error(`Villa booking ${villaOnLand} stands on this plot — cancel the villa booking first.`), { status: 409 });
    }

    const tx = pool.transaction();
    await tx.begin();
    let releasedHoldTypes = [];
    try {
      const lockedBooking = (await tx.request().input("id", sql.Int, id).query(`
        SELECT Id, Status, IsActive FROM dbo.CrmBooking WITH (XLOCK, HOLDLOCK) WHERE Id = @id
      `)).recordset[0];
      if (!lockedBooking || lockedBooking.IsActive !== booking.IsActive || lockedBooking.Status !== booking.Status) {
        throw Object.assign(new Error("Booking changed while deletion was being prepared; reload and try again."), { status: 409 });
      }
      // Recheck the full preflight under the booking lock. Payment and
      // workflow writers that serialize on this booking must finish first;
      // if any permanent/progressed child committed while preflight ran, do
      // not deactivate its parent and leave the audit trail orphaned.
      const lockedDownstream = (await tx.request().input("bid", sql.Int, id).query(downstreamSql)).recordset[0] || {};
      const lockedProgress = Object.entries(lockedDownstream).filter(([, count]) => Number(count) > 0).map(([name]) => name);
      if (lockedProgress.length) {
        throw Object.assign(new Error(`Booking gained dependent records while deletion was being prepared (${lockedProgress.join(", ")}); reload and use the appropriate workflow.`), { status: 409 });
      }
      const lockedVillaOnLand = await require("../services/villaLand").villaBookedOnLandOf(tx, id);
      if (lockedVillaOnLand) {
        throw Object.assign(new Error(`Villa booking ${lockedVillaOnLand} stands on this plot — cancel the villa booking first.`), { status: 409 });
      }
      const openResale = (await tx.request().input("bid", sql.Int, id).query(`
        SELECT TOP 1 Id FROM dbo.CrmUnitResale
        WHERE IsActive = 1 AND Status IN ('Draft', 'Pending', 'Approved')
          AND (FromBookingId = @bid OR CHARINDEX(',' + CAST(@bid AS VARCHAR(20)) + ',', ',' + ISNULL(BookingIds, '') + ',') > 0)
      `)).recordset[0];
      if (openResale) {
        throw Object.assign(new Error(`Cannot delete this booking while resale/buy-back case #${openResale.Id} is open.`), { status: 409 });
      }
      const openCancellation = (await tx.request().input("bid", sql.Int, id).query(`
        SELECT TOP 1 CancellationNo FROM dbo.CrmCancellation
        WHERE BookingId = @bid AND Status NOT IN ${CANCELLATION_DROPPED_SQL}
      `)).recordset[0];
      if (openCancellation) {
        throw Object.assign(new Error(`Cannot delete this booking while cancellation ${openCancellation.CancellationNo} is open.`), { status: 409 });
      }
      await tx.request()
      .input("id", sql.Int, id)
      .input("ub", sql.Int, actor)
      .query(`
        UPDATE dbo.CrmBooking
        SET IsActive = 0, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);

      // Plot and unit allocation rows use active-only unique indexes. Retiring
      // the header alone would leave the sold inventory unavailable forever.
      await tx.request().input("bid", sql.Int, id).input("aid", sql.Int, booking.ApplicationId).query(`
        UPDATE dbo.CrmBookingPlot SET Status = N'Cancelled'
        WHERE BookingId = @bid AND Status = N'Active';
        UPDATE dbo.CrmBookingUnit SET Status = N'Cancelled'
        WHERE BookingId = @bid AND Status = N'Active';
        UPDATE dbo.CrmApplicationPlot SET Status = N'Cancelled'
        WHERE ApplicationId = @aid AND Status = N'Active';
      `);

    // Revert Application-stage rows so the application can be corrected and
    // re-booked without stale child rows remaining pinned to the deleted booking.
    // Parking allotments are fully deactivated (IsActive = 0) rather than just
    // orphaned (BookingId = NULL) — a NULL-BookingId row with IsActive = 1
    // permanently blocks the slot in the availability matrix for everyone.
      await tx.request().input("bid", sql.Int, id).input("aid", sql.Int, booking.ApplicationId).query(`
      UPDATE dbo.CrmCustomerBankDetail SET BookingId = NULL WHERE BookingId = @bid AND ApplicationId = @aid;
      UPDATE dbo.CrmBookingDocument SET BookingId = NULL WHERE BookingId = @bid AND ApplicationId = @aid;
      UPDATE dbo.CrmParkingAllotment SET BookingId = NULL, IsActive = 0 WHERE BookingId = @bid AND ApplicationId = @aid;
      UPDATE dbo.CrmCoApplicant SET BookingId = NULL WHERE BookingId = @bid AND ApplicationId = @aid;
      UPDATE dbo.CrmExtraCharge SET BookingId = NULL WHERE BookingId = @bid AND ApplicationId = @aid;
      UPDATE dbo.CrmCommunicationLog SET BookingId = NULL WHERE BookingId = @bid AND ApplicationId = @aid;
      UPDATE dbo.ReceivedPayment SET CrmBookingId = NULL, CrmMilestoneId = NULL
      WHERE (CrmBookingId = @bid OR CrmMilestoneId IN (SELECT Id FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid))
        AND ISNULL(RPStatus, '') = 'Rejected';
    `);
    await returnLeadToPool(tx, id);
    // The deleted booking keeps its own history: payment schedule, welcome
    // call, attachments and amendment requests stay on the (inactive) booking
    // — CRM records are never hard-deleted. Every screen reads live bookings
    // only (IsActive = 1), and a re-booking is a new booking with its own rows.

    // Void any pending brokerage tranches — orphaned Pending tranches would
    // inflate the brokerage liability reports and confuse clawback tracking
    // if the application is later re-booked with fresh brokerage.
      // A money receipt still waiting for approval goes with the booking:
      // closed as Rejected (the terminal state every money query already
      // skips), with the reason in its remarks. Approved money never reaches
      // here — it blocks the delete above.
      await tx.request().input("bid", sql.Int, id).query(`
        UPDATE dbo.CrmMoneyReceipt
        SET Status = 'Rejected', UpdatedAt = SYSDATETIME(),
            Remarks = LEFT(ISNULL(Remarks + ' | ', '') + N'Cancelled — booking deleted before approval', 500)
        WHERE BookingId = @bid AND Status = 'Pending' AND ReceivedPaymentId IS NULL
      `);
      await tx.request().input("bid", sql.Int, id).query(`
      UPDATE dbo.CrmBrokerageMaster
      SET Status = 'Voided', UpdatedAt = SYSDATETIME(),
          Notes = ISNULL(Notes, '') + char(10) + 'Auto-voided — booking deleted by admin.'
      WHERE BookingId = @bid AND Status = 'Pending'
    `);

      // Keep the parent application in step with the booking in this same
      // transaction; a post-commit best-effort sync could leave it live if
      // the application update failed after the booking was retired.
      if (!isCancelled) {
        await advanceApplicationStatus(tx, booking.ApplicationId, CrmStatus.CANCELLED,
          "BookingAdminDelete", "Booking deleted by admin", actor, { force: true });
        const appNow = (await tx.request().input("aid", sql.Int, booking.ApplicationId)
          .query("SELECT Status FROM dbo.CrmApplication WHERE Id = @aid")).recordset[0];
        if (appNow && appNow.Status === CrmStatus.CANCELLED) {
          releasedHoldTypes = (await tx.request().input("aid", sql.Int, booking.ApplicationId).input("ub", sql.Int, actor).query(`
            UPDATE dbo.CrmInventoryHold
            SET Status = 'Released', ReleasedBy = @ub, ReleasedAt = SYSDATETIME()
            OUTPUT INSERTED.EntityType
            WHERE ApplicationId = @aid AND Status = 'Active'
          `)).recordset.map((r) => r.EntityType);
        } else if (booking.UnitId) {
          await placeHoldIfNeeded(tx, {
            entityType: "Unit",
            entityId: booking.UnitId,
            applicationId: booking.ApplicationId,
            reason: "Booking deleted by admin - application reverted to pre-booking hold",
            userId: actor,
          });
        }
      }

      await logCrmAudit(tx, "Booking", id, actor, [
        { field: "IsActive", oldVal: 1, newVal: 0 },
      ]);

      await tx.commit();
    } catch (txErr) {
      await tx.rollback().catch(() => {});
      throw txErr;
    }

    // Mirror the Booking's deletion onto its parent Application so it's not
    // left looking like a live/converted deal with no Booking behind it —
    // and, for any legacy row still sitting at Status='Approved' from before
    // that ever stopped being set (see crmApplicationWorkflow.js's module
    // docstring), so it can be cancelled through the normal UI again
    // instead of being stuck (APPLICATION_TRANSITIONS['Approved'] = []).
    // For cancelled bookings these steps were already executed when the
    // cancellation was approved — skip to avoid double-sync and ghost holds.
    if (!isCancelled) {
      // A cancelled application can't hold inventory — release whatever it
      // still holds instead of re-holding the unit for nobody. Only a live
      // application gets the unit held while it's corrected and re-booked.
      if (releasedHoldTypes.includes("Unit")) bumpCacheVersion("unit-master").catch(() => {});
      if (releasedHoldTypes.includes("Parking")) {
        bumpCacheVersion("parking-slot-master").catch(() => {});
        bumpCacheVersion("parking-master").catch(() => {});
      }
      if (releasedHoldTypes.length) { try { getIo().emit("matrix:update", {}); } catch {} }
    }

  return { BookingNo: booking.BookingNo };
}

router.delete("/:id", requirePageRight("crm-bookings", "delete"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const { BookingNo } = await softDeleteBooking(getPool(), id, actorId(req));
    res.json({ success: true, message: `Booking ${BookingNo} deleted` });
  } catch (e) {
    console.error("[crm-bookings] DELETE error:", e.message);
    if (e.status) return res.status(e.status).json({ error: e.message });
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// DELETE /:id/permanent — retired. CRM records are never hard-deleted: a
// booking, its cancellation request and its handover history are the audit
// trail of a sale, even a cancelled one. Cancel or soft-delete instead
// (DELETE /:id), which keeps every row. Answered explicitly so an old client
// gets a clear reason rather than a 404.
router.delete("/:id/permanent", requirePageRight("crm-bookings", "delete"), (_req, res) => {
  res.status(410).json({ error: "Permanent deletion of bookings is disabled — CRM records are kept for the audit trail. Cancel or delete the booking instead; it stays in the deleted list." });
});

// GET /:id/loan — home loan / bank coordination detail for a booking.
// DisbursedAmount is no longer a manually-typed column — it's computed live
// from real money: CrmPaymentReceipt rows (via CrmPaymentMilestone.BookingId)
// plus CrmOnAccountPayment rows (BookingId direct), both filtered to
// PaymentMode = 'Home Loan' (the real mode value used by CrmPaymentMilestones.tsx's
// PAY_MODES list). A manual figure that can silently drift from receipts is
// worse than no figure at all.
router.get("/:id/loan", requirePageRight("crm-loan-details", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const result = await pool.request().input("bid", sql.Int, id)
      .query("SELECT * FROM dbo.CrmLoanDetail WHERE BookingId = @bid");

    const received = await pool.request().input("bid", sql.Int, id).query(`
      SELECT
        ISNULL((SELECT SUM(r.Amount) FROM dbo.CrmPaymentReceipt r
                JOIN dbo.CrmPaymentMilestone m ON m.Id = r.MilestoneId
                WHERE m.BookingId = @bid AND r.PaymentMode = 'Home Loan'), 0)
        +
        ISNULL((SELECT SUM(CASE WHEN ISNULL(o.Status, '') NOT IN ('Bounced', 'Held', 'Void', 'Cancelled', 'Refunded') THEN o.Amount ELSE 0 END) FROM dbo.CrmOnAccountPayment o
                WHERE o.BookingId = @bid AND o.PaymentMode = 'Home Loan'), 0)
        AS DisbursedAmount
    `);

    const row = result.recordset[0] || null;
    res.json({
      ...(row || { BookingId: id }),
      DisbursedAmount: received.recordset[0].DisbursedAmount,
      HasLoanRecord: !!row,
    });
  } catch (e) {
    console.error("[crm-bookings] GET /:id/loan error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /:id/loan — upsert loan detail for a booking. DisbursedAmount is
// intentionally not accepted here — it's computed on GET, never stored.
router.put("/:id/loan", requirePageRight("crm-loan-details", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body;
    const actor = actorId(req);

    if (await assertNotFrozen(pool, id, res)) return;

    const existing = await pool.request().input("bid", sql.Int, id)
      .query("SELECT Id FROM dbo.CrmLoanDetail WHERE BookingId = @bid");

    if (existing.recordset.length) {
      await pool.request()
        .input("bid",   sql.Int,           id)
        .input("bank",  sql.NVarChar(200), b.BankName    || null)
        .input("branch",sql.NVarChar(200), b.BranchName  || null)
        .input("amt",   sql.Decimal(18,2), b.LoanAmount != null && b.LoanAmount !== "" ? parseFloat(b.LoanAmount) : null)
        .input("st",    sql.NVarChar(30),  b.SanctionStatus || null)
        .input("sdate", sql.Date,          b.SanctionDate   || null)
        .input("acc",   sql.NVarChar(100), b.LoanAccountNo || null)
        .input("rm",    sql.NVarChar(200), b.RmName || null)
        .input("rmc",   sql.NVarChar(20),  b.RmContact || null)
        .input("notes", sql.NVarChar(sql.MAX), b.Notes || null)
        .input("notesSet", sql.Bit, "Notes" in b ? 1 : 0)
        .input("ub",    sql.Int,           actor)
        .query(`
          UPDATE dbo.CrmLoanDetail SET
            BankName = ISNULL(@bank, BankName), BranchName = ISNULL(@branch, BranchName),
            LoanAmount = ISNULL(@amt, LoanAmount), SanctionStatus = ISNULL(@st, SanctionStatus),
            SanctionDate = ISNULL(@sdate, SanctionDate),
            LoanAccountNo = ISNULL(@acc, LoanAccountNo), RmName = ISNULL(@rm, RmName), RmContact = ISNULL(@rmc, RmContact),
            Notes = CASE WHEN @notesSet = 1 THEN @notes ELSE Notes END, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE BookingId = @bid
        `);
    } else {
      await pool.request()
        .input("bid",   sql.Int,           id)
        .input("bank",  sql.NVarChar(200), b.BankName    || null)
        .input("branch",sql.NVarChar(200), b.BranchName  || null)
        .input("amt",   sql.Decimal(18,2), b.LoanAmount != null && b.LoanAmount !== "" ? parseFloat(b.LoanAmount) : null)
        .input("st",    sql.NVarChar(30),  b.SanctionStatus || "NotApplied")
        .input("sdate", sql.Date,          b.SanctionDate   || null)
        .input("acc",   sql.NVarChar(100), b.LoanAccountNo || null)
        .input("rm",    sql.NVarChar(200), b.RmName || null)
        .input("rmc",   sql.NVarChar(20),  b.RmContact || null)
        .input("notes", sql.NVarChar(sql.MAX), b.Notes || null)
        .input("cb",    sql.Int,           actor)
        .query(`
          INSERT INTO dbo.CrmLoanDetail
            (BookingId, BankName, BranchName, LoanAmount, SanctionStatus, SanctionDate, LoanAccountNo, RmName, RmContact, Notes, CreatedBy, CreatedAt)
          VALUES (@bid, @bank, @branch, @amt, @st, @sdate, @acc, @rm, @rmc, @notes, @cb, SYSDATETIME())
        `);
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-bookings] PUT /:id/loan error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// ── Invoice tab ──────────────────────────────────────────────────────────────

// A CrmCustomer set to Non-Invoice (the default — migration 420) must never
// get an invoice generated for them, from any trigger: manual (POST
// /:id/invoices), the bulk-generate action, or the milestone helper both of
// those ultimately call. Checked here, once, off the same
// Booking -> Application -> Customer chain every other per-booking customer
// lookup in this file already walks. Returns a user-facing error string (not
// throwing) so callers can `return`/`throw` it in whichever shape their own
// error handling expects, same convention as requireActiveBooking.
async function requireInvoiceableCustomer(pool, bookingId) {
  const r = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT c.InvoiceMode
    FROM dbo.CrmBooking b
    JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
    LEFT JOIN dbo.CrmCustomer c ON c.Id = a.CustomerId
    WHERE b.Id = @bid
  `);
  const mode = r.recordset[0]?.InvoiceMode;
  // No linked CrmCustomer at all (legacy/edge-case data) falls back to
  // NOT blocking — this gate only ever tightens behavior for customers that
  // explicitly opted into Non-Invoice, it never invents a new restriction
  // for records this feature doesn't know about.
  if (mode === "NonInvoice") {
    return "This customer is set to Non-Invoice — they get one final invoice for the grand total once everything is paid (Generate final invoice), not milestone invoices. Change it on the Customer's record (CRM → Customers) if this is incorrect.";
  }
  // A booking already invoiced in full (its final invoice, e.g. issued while
  // the customer was Non-Invoice) can't be invoiced again milestone by milestone.
  const fin = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT TOP 1 InvoiceNo FROM dbo.CrmInvoice WHERE BookingId = @bid AND InvoiceType = 'Final' AND Status <> 'Void'");
  if (fin.recordset.length) {
    return `This booking already has its final invoice (${fin.recordset[0].InvoiceNo}) for the grand total — void it first if milestone invoices are needed instead.`;
  }
  return null;
}

// GET /:id/invoices — every invoice generated for this booking
// Invoicing from the Invoices page: these take its right as well as the Booking page's.
router.get("/:id/invoices", requireAnyPageRight(["crm-bookings", "crm-invoices"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const result = await pool.request().input("id", sql.Int, id).query(`
      SELECT inv.*, cu.name AS CreatedByName
      FROM dbo.CrmInvoice inv
      LEFT JOIN dbo.Users cu ON cu.id = inv.CreatedBy
      WHERE inv.BookingId = @id
      ORDER BY inv.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-bookings] GET /:id/invoices error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST /:id/invoices — generate a real, permanently-numbered invoice.
// Visible to the customer in their portal immediately (no separate "send"
// step — an invoice is a record of a real transaction, not a draft that
// needs sign-off like the Agreement/Sales Deed documents).
router.post("/:id/invoices", requireAnyPageRight(["crm-bookings", "crm-invoices"], "edit"), async (req, res) => {
  const _diagStep = { step: "init" };
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body;
    const type = b.InvoiceType || "Maintenance";
    _diagStep.step = "activeCheck"; _diagStep.type = type; _diagStep.body = b;

    const activeErr = await requireActiveBooking(pool, id);
    if (activeErr) return res.status(400).json({ error: activeErr });

    const invoiceableErr = await requireInvoiceableCustomer(pool, id);
    if (invoiceableErr) return res.status(400).json({ error: invoiceableErr });

    const allowedManualTypes = new Set(["Maintenance", "Other", "OnAccount"]);
    if (!allowedManualTypes.has(type)) {
      // Milestone / Booking-amount invoices are generated exclusively from the
      // CRM Invoices page (via POST /bookings/invoices/bulk-generate →
      // generateMilestoneInvoiceForBooking), once the milestone's Demand has
      // been raised. The Booking page no longer generates invoices at all —
      // it only raises Demands. This closes the old bypass path where the
      // Booking-detail page POSTed InvoiceType:"Milestone" here directly and
      // the two pages disagreed about who owned the Booking-amount invoice.
      if (type === "Milestone" || type === "Booking") {
        return res.status(409).json({ error: "Milestone invoices are generated from the CRM Invoices page after the demand is raised." });
      }
      return res.status(400).json({ error: "Invoice type is not supported for manual generation" });
    }

    // "Milestone" invoices (Foundation, Superstructure, Slab Casting,
    // Plastering, On Possession, parking/extra-charge line items — every
    // real payment after Booking) stay manual-trigger by design, but the
    // amount/date are always pulled from the milestone's own real payment
    // data, never typed freehand — that's what keeps them "synced" instead
    // of just another disconnected ad-hoc entry. MilestoneId's unique index
    // (migration 268) guarantees a milestone can never be invoiced twice.
    let milestoneId = null;
    let milestoneSnapshot = null;
    let onAccountPaymentId = null;
    let amount, invoiceDate, description;
    if (type === "OnAccount") {
      // On-account deposits (dbo.CrmOnAccountPayment — money received in
      // excess of what's currently due, auto-parked and later auto-applied
      // to future milestones) are real cash received and must not go
      // un-invoiced. Amount is the deposit's own full Amount (what was
      // actually received), not AppliedAmount — an invoice documents money
      // received, independent of how it's later allocated across
      // milestones. OnAccountPaymentId's unique index (migration 288)
      // guarantees a deposit can never be invoiced twice.
      onAccountPaymentId = parseInt(b.OnAccountPaymentId);
      if (!onAccountPaymentId) return res.status(400).json({ error: "OnAccountPaymentId is required for an OnAccount invoice" });
      const oa = await pool.request().input("oid", sql.Int, onAccountPaymentId).input("bid", sql.Int, id).query(`
        SELECT Id, ReceiptNo, Amount, ReceivedDate, PaymentMode FROM dbo.CrmOnAccountPayment WHERE Id = @oid AND BookingId = @bid
      `);
      const oaRow = oa.recordset[0];
      if (!oaRow) return res.status(404).json({ error: "On-account payment not found on this booking" });
      const already = await pool.request().input("oid", sql.Int, onAccountPaymentId).query("SELECT Id FROM dbo.CrmInvoice WHERE OnAccountPaymentId = @oid AND Status <> 'Void'");
      if (already.recordset.length) return res.status(400).json({ error: `On-account payment "${oaRow.ReceiptNo}" already has an invoice` });
      amount = Number(oaRow.Amount);
      invoiceDate = oaRow.ReceivedDate;
      description = b.Description || `On-account payment received — ${oaRow.ReceiptNo}`;
    } else if (type === "Milestone" || type === "Booking") {
      milestoneId = parseInt(b.MilestoneId);
      if (!milestoneId) return res.status(400).json({ error: "MilestoneId is required for a Milestone/Booking invoice" });
      const m = await pool.request().input("mid", sql.Int, milestoneId).input("bid", sql.Int, id).query(`
        SELECT Id, MilestoneNo, MilestoneName, AmountDue, AmountPaid, Status, PaidDate, DemandStatus, DemandRaisedOn FROM dbo.CrmPaymentMilestone WHERE Id = @mid AND BookingId = @bid
      `);
      const mRow = m.recordset[0];
      if (!mRow) return res.status(404).json({ error: "Milestone not found on this booking" });
      milestoneSnapshot = mRow;
      if (mRow.DemandStatus === CrmStatus.PENDING) {
        return res.status(400).json({ error: `A demand must be raised for "${mRow.MilestoneName}" (from the Demands page) before its invoice can be generated` });
      }
      // Business requirement: the whole booking must be 100% collected before
      // ANY of its milestones can be invoiced — money is held as a pure
      // liability (Advance from Customer) until the full flat/parking value
      // is in hand, and only then does invoicing recognise it as income
      // (Sale of Flat/Parking — see postCrmInvoiceToGL in crmLedger.js).
      // Deliberately checked against the booking's total, not this one
      // milestone's own AmountDue/AmountPaid.
      const funding = await getBookingFunding(pool, id);
      if (funding.totalFunded + 0.005 < funding.requiredAmount) {
        const shortfall = funding.shortfall;
        return res.status(400).json({
          error: `This booking must be fully paid before any invoice can be generated — ₹${shortfall.toLocaleString("en-IN")} still outstanding.`,
        });
      }
      _diagStep.step = "dupCheck"; _diagStep.mid = milestoneId;
      const already = await pool.request().input("mid", sql.Int, milestoneId).query("SELECT Id FROM dbo.CrmInvoice WHERE MilestoneId = @mid AND Status <> 'Void'");
      if (already.recordset.length) return res.status(400).json({ error: `"${mRow.MilestoneName}" already has an invoice` });
      amount = Number(mRow.AmountDue);
      invoiceDate = null; // the day it is generated, like every other invoice
      description = b.Description || `${mRow.MilestoneName} — invoice`;
      _diagStep.step = "dupCheckPassed"; _diagStep.amount = amount;
    } else {
      amount = parseFloat(b.Amount);
      if (!amount || amount <= 0) return res.status(400).json({ error: "Amount must be greater than 0" });
      invoiceDate = b.InvoiceDate || null;
      description = b.Description || null;

      // Maintenance/Other invoices aren't tied to a milestone, so there's no
      // MilestoneId to anchor a uniqueness check on the way "Milestone" does
      // above. The billing period (calendar month of InvoiceDate) is the
      // next best anchor — one Maintenance/Other invoice per booking per
      // month, blocking accidental double-generation while still allowing
      // legitimate repeat billing (e.g. next quarter's maintenance) once the
      // period rolls over. Checked here for a fast, clear error message, and
      // enforced again at the DB level (migration 270's unique index on
      // BookingId/InvoiceType/BillingPeriod) so it can never be raced by two
      // near-simultaneous requests.
      const effectiveDate = invoiceDate ? new Date(invoiceDate) : new Date();
      const periodYear = effectiveDate.getFullYear();
      const periodMonth = effectiveDate.getMonth() + 1;
      const dup = await pool.request()
        .input("bid", sql.Int, id)
        .input("type", sql.NVarChar(30), type)
        .input("yr", sql.Int, periodYear)
        .input("mo", sql.Int, periodMonth)
        .query(`
          SELECT TOP 1 Id, InvoiceNo FROM dbo.CrmInvoice
          WHERE BookingId = @bid AND InvoiceType = @type AND Status <> 'Void'
            AND YEAR(InvoiceDate) = @yr AND MONTH(InvoiceDate) = @mo
        `);
      if (dup.recordset.length) {
        const monthLabel = effectiveDate.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
        return res.status(400).json({
          error: `A ${type} invoice (${dup.recordset[0].InvoiceNo}) already exists for ${monthLabel} on this booking — only one ${type} invoice is allowed per billing period`,
        });
      }
    }

    // Customisable numbering — three ways to land on an InvoiceNo, in order
    // of precedence:
    //  1. CustomInvoiceNo — the exact, full number typed by staff (a
    //     migrated legacy number, a one-off promised reference). Bypasses
    //     CrmDocNumberSequence entirely — never consumes a counter slot, so
    //     it can't desync auto-numbering for any other invoice.
    //  2. InvoicePrefix — staff supply only the prefix (a project's own
    //     pre-printed stationery series, e.g. "TSTRSD" instead of "INV");
    //     the number after it still auto-increments, through the exact same
    //     race-safe getNextDocNumber() sequence every other doc type in this
    //     app already uses — just keyed to this prefix's own row instead of
    //     "INV". Sanitized to A-Z0-9 only so it stays a safe DocType key.
    //  3. Neither — the standard INV-YYYY-NNNNN series (unchanged default).
    // InvoiceNo's own UNIQUE constraint (migration 185) is still the real,
    // race-safe guard against a collision in every case.
    const customNo = String(b.CustomInvoiceNo || "").trim();
    const rawPrefix = String(b.InvoicePrefix || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    let invoiceNo;
    if (customNo) {
      if (customNo.length > 30) return res.status(400).json({ error: "Custom invoice number must be 30 characters or fewer" });
      const clash = await pool.request().input("no", sql.NVarChar(30), customNo).query("SELECT Id FROM dbo.CrmInvoice WHERE InvoiceNo = @no");
      if (clash.recordset.length) return res.status(400).json({ error: `Invoice number "${customNo}" is already in use` });
      invoiceNo = customNo;
    } else if (rawPrefix) {
      if (rawPrefix.length > 10) return res.status(400).json({ error: "Invoice prefix must be 10 characters or fewer" });
      invoiceNo = await getNextDocNumber(pool, rawPrefix, rawPrefix);
    } else {
      _diagStep.step = "getNextDocNumber";
      invoiceNo = await getNextDocNumber(pool, "INV", "INV");
    }
    _diagStep.step = "insert"; _diagStep.invoiceNo = invoiceNo;
    const invoiceTx = new sql.Transaction(pool);
    await invoiceTx.begin();
    let result;
    try {
      // Match the unit-change lock order. A milestone invoice and a schedule
      // rebuild cannot race into a dangling invoice-to-milestone reference.
      await invoiceTx.request().input("bid", sql.Int, id)
        .query("SELECT Id FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid");
      if (milestoneId != null) {
        const liveMilestone = await invoiceTx.request().input("mid", sql.Int, milestoneId).input("bid", sql.Int, id)
          .query("SELECT Id, MilestoneName, AmountDue FROM dbo.CrmPaymentMilestone WITH (UPDLOCK, HOLDLOCK) WHERE Id = @mid AND BookingId = @bid");
        const liveMilestoneRow = liveMilestone.recordset[0];
        if (!liveMilestoneRow || liveMilestoneRow.MilestoneName !== milestoneSnapshot?.MilestoneName
          || Number(liveMilestoneRow.AmountDue) !== Number(milestoneSnapshot?.AmountDue)) {
          throw Object.assign(new Error("This payment milestone changed while the invoice was being prepared. Refresh and try again."), { status: 409 });
        }
      }
      result = await invoiceTx.request()
        .input("no",   sql.NVarChar(30),  invoiceNo)
        .input("bid",  sql.Int,           id)
        .input("type", sql.NVarChar(30),  type)
        .input("amt",  sql.Decimal(18,2), amount)
        .input("dt",   sql.Date,          invoiceDate)
        .input("desc", sql.NVarChar(500), description)
        .input("cb",   sql.Int,           actorId(req))
        .input("mid",  sql.Int,           milestoneId)
        .input("oaid", sql.Int,           onAccountPaymentId)
        .query(`
          INSERT INTO dbo.CrmInvoice (InvoiceNo, BookingId, InvoiceType, Amount, InvoiceDate, Description, CreatedBy, CreatedAt, MilestoneId, OnAccountPaymentId)
          OUTPUT INSERTED.Id
          VALUES (@no, @bid, @type, @amt, ISNULL(@dt, CAST(SYSDATETIME() AS DATE)), @desc, @cb, SYSDATETIME(), @mid, @oaid)
        `);
      await invoiceTx.commit();
    } catch (invoiceErr) {
      try { await invoiceTx.rollback(); } catch {}
      throw invoiceErr;
    }
    _diagStep.step = "pdfGen";
    const invoiceId = result.recordset[0].Id;
    // Best-effort, same request — the invoice record itself is the source of
    // truth and must not fail to create just because PDF rendering hit a
    // problem; generateInvoicePdf writes the base64 straight onto the row,
    // and the download route regenerates + re-persists on demand if it's
    // ever missing, so a rendering failure here is recoverable, not data loss.
    try {
      await generateInvoicePdf(pool, invoiceId);
    } catch (pdfErr) {
      console.error("[crm-bookings] invoice PDF generation failed:", pdfErr.message);
    }
    // Income recognition — only for the flat/parking sale itself
    // (Milestone/Booking types), never Maintenance/Other/OnAccount, which
    // aren't part of the sale price. Never blocks the invoice response —
    // same try/catch + recordGLPosting pattern used across every other CRM
    // money event (see crmParking.js/crmPayments.js/crmRefunds.js).
    if (type === "Milestone" || type === "Booking") {
      const actorEmail = req.user?.name || req.user?.email || "system";
      try {
        const outcome = await postCrmInvoiceToGL(pool, invoiceId, actorEmail);
        await recordGLPosting("crm-invoice", invoiceId, outcome, actorEmail);
      } catch (glErr) {
        console.error("[crm-bookings] invoice GL posting failed:", glErr.message);
        await recordGLPosting("crm-invoice", invoiceId, { failed: true, reason: glErr.message }, actorEmail);
      }
    }
    res.status(201).json({ success: true, id: invoiceId, InvoiceNo: invoiceNo });
  } catch (e) {
    // Two near-simultaneous requests can both pass the app-level duplicate
    // check above and then race into the INSERT — the unique indexes
    // (migration 268 for MilestoneId, 270 for BookingId/InvoiceType/
    // BillingPeriod, 288 for OnAccountPaymentId) are the real backstop and
    // will reject the second one. Surface that as the same clear 400
    // instead of a raw SQL 500.
    if (e.number === 2601 || e.number === 2627) {
      return res.status(400).json({ error: "An invoice already exists for this milestone, on-account payment, or billing period — it can't be generated twice" });
    }
    if (e.number === 207) {
      console.error("[crm-bookings] POST /:id/invoices schema error (run pending migrations): ", e.message);
      return res.status(500).json({ error: "Database schema is out of date — ask your administrator to run: node migrate.js up" });
    }
    console.error("[crm-bookings] POST /:id/invoices error at step=%s sqlNum=%s:", _diagStep.step, e.number, e.message, "| ctx:", JSON.stringify(_diagStep));
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// Shared by POST /bookings/invoices/bulk-generate below. Deliberately a
// narrower re-implementation of the "Milestone"/"Booking" branch of
// POST /:id/invoices above (same validation, same amount/date sourcing,
// same standard INV-YYYY-NNNNN numbering) rather than a refactor of that
// route into calling this — the single-invoice route also supports
// CustomInvoiceNo/InvoicePrefix and several other manual-entry types
// (Maintenance/Other/OnAccount) that bulk-generation has no use for;
// making it depend on this narrower helper would risk regressing a
// route that already works, for no benefit bulk-generation actually needs.
// Runs on its own transaction per milestone so one row's failure in a batch
// can never partially apply (insert without commit, etc.) — the caller loops
// this per-row, matching the same independent-per-row pattern already used
// by crmAgreements.js/crmSalesDeed.js's PUT /documents/bulk-review.
async function generateMilestoneInvoiceForBooking(pool, bookingId, milestoneId, actorUserId) {
  const activeErr = await requireActiveBooking(pool, bookingId);
  if (activeErr) { const e = new Error(activeErr); e.status = 400; throw e; }

  const invoiceableErr = await requireInvoiceableCustomer(pool, bookingId);
  if (invoiceableErr) { const e = new Error(invoiceableErr); e.status = 400; throw e; }

  const m = await pool.request().input("mid", sql.Int, milestoneId).input("bid", sql.Int, bookingId).query(`
    SELECT Id, MilestoneName, AmountDue, Status, DemandStatus FROM dbo.CrmPaymentMilestone WHERE Id = @mid AND BookingId = @bid
  `);
  const mRow = m.recordset[0];
  if (!mRow) { const e = new Error("Milestone not found on this booking"); e.status = 404; throw e; }
  // The list may have been opened before the waiver was approved.
  if (mRow.Status === "Waived") { const e = new Error(`"${mRow.MilestoneName}" has been waived, so there is nothing to invoice`); e.status = 400; throw e; }
  if (mRow.DemandStatus === CrmStatus.PENDING) {
    const e = new Error(`A demand must be raised for "${mRow.MilestoneName}" before its invoice can be generated`);
    e.status = 400; throw e;
  }
  // Same whole-booking-must-be-fully-paid gate as POST /:id/invoices — see
  // that route's comment for the business rationale. Duplicated here rather
  // than shared because this function and that route were already two
  // independent invoice-creation implementations before this change.
  const funding = await getBookingFunding(pool, bookingId);
  if (funding.totalFunded + 0.005 < funding.requiredAmount) {
    const shortfall = funding.shortfall;
    const e = new Error(`This booking must be fully paid before any invoice can be generated — ₹${shortfall.toLocaleString("en-IN")} still outstanding.`);
    e.status = 400; throw e;
  }
  const already = await pool.request().input("mid", sql.Int, milestoneId).query("SELECT Id FROM dbo.CrmInvoice WHERE MilestoneId = @mid AND Status <> 'Void'");
  if (already.recordset.length) { const e = new Error(`"${mRow.MilestoneName}" already has an invoice`); e.status = 400; throw e; }

  const amount = Number(mRow.AmountDue);
  const invoiceDate = null; // the day it is generated, like the Final invoice: never into an earlier month
  const description = `${mRow.MilestoneName} — invoice`;
  const invoiceNo = await getNextDocNumber(pool, "INV", "INV");

  const tx = pool.transaction();
  await tx.begin();
  let invoiceId;
  try {
    // Serialize with unit/schedule changes, then reject a stale invoice quote
    // if the milestone changed while invoice prerequisites were being checked.
    await tx.request().input("bid", sql.Int, bookingId)
      .query("SELECT Id FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid");
    const live = await tx.request().input("mid", sql.Int, milestoneId).input("bid", sql.Int, bookingId)
      .query("SELECT Id, MilestoneName, AmountDue, Status, DemandStatus FROM dbo.CrmPaymentMilestone WITH (UPDLOCK, HOLDLOCK) WHERE Id = @mid AND BookingId = @bid");
    const liveRow = live.recordset[0];
    if (!liveRow || liveRow.MilestoneName !== mRow.MilestoneName || Number(liveRow.AmountDue) !== amount
      || liveRow.Status !== mRow.Status || liveRow.DemandStatus !== mRow.DemandStatus) {
      const e = new Error("This payment milestone changed while the invoice was being prepared. Refresh and try again.");
      e.status = 409;
      throw e;
    }
    const liveFunding = await getBookingFunding(tx, bookingId);
    if (liveFunding.totalFunded + 0.005 < liveFunding.requiredAmount) {
      const e = new Error("The booking balance changed while the invoice was being prepared. Refresh and resolve the balance before retrying.");
      e.status = 409;
      throw e;
    }
    const result = await tx.request()
      .input("no",   sql.NVarChar(30),  invoiceNo)
      .input("bid",  sql.Int,           bookingId)
      .input("type", sql.NVarChar(30),  "Milestone")
      .input("amt",  sql.Decimal(18,2), amount)
      .input("dt",   sql.Date,          invoiceDate)
      .input("desc", sql.NVarChar(500), description)
      .input("cb",   sql.Int,           actorUserId)
      .input("mid",  sql.Int,           milestoneId)
      .query(`
        INSERT INTO dbo.CrmInvoice (InvoiceNo, BookingId, InvoiceType, Amount, InvoiceDate, Description, CreatedBy, CreatedAt, MilestoneId)
        OUTPUT INSERTED.Id
        VALUES (@no, @bid, @type, @amt, ISNULL(@dt, CAST(SYSDATETIME() AS DATE)), @desc, @cb, SYSDATETIME(), @mid)
      `);
    invoiceId = result.recordset[0].Id;
    await tx.commit();
  } catch (txErr) {
    try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
    if (txErr.number === 2601 || txErr.number === 2627) {
      const e = new Error(`"${mRow.MilestoneName}" already has an invoice`); e.status = 400; throw e;
    }
    throw txErr;
  }

  try {
    await generateInvoicePdf(pool, invoiceId);
  } catch (pdfErr) {
    console.error("[crm-bookings] bulk invoice PDF generation failed:", pdfErr.message);
  }

  // Same income recognition as POST /:id/invoices — see postCrmInvoiceToGL's
  // own comment. This helper only ever creates "Milestone" invoices (hardcoded
  // above), so no type check is needed the way the single-invoice route has.
  {
    const emailRow = await pool.request().input("uid", sql.Int, actorUserId).query("SELECT email FROM dbo.users WHERE id = @uid");
    const actorEmail = emailRow.recordset[0]?.email || "system";
    try {
      const outcome = await postCrmInvoiceToGL(pool, invoiceId, actorEmail);
      await recordGLPosting("crm-invoice", invoiceId, outcome, actorEmail);
    } catch (glErr) {
      console.error("[crm-bookings] bulk invoice GL posting failed:", glErr.message);
      await recordGLPosting("crm-invoice", invoiceId, { failed: true, reason: glErr.message }, actorEmail);
    }
  }

  return { id: invoiceId, InvoiceNo: invoiceNo, MilestoneName: mRow.MilestoneName };
}

// ── Final invoice (Non-Invoice customers) ──────────────────────────────────
// Two invoicing modes, set per customer (CrmCustomer.InvoiceMode):
//   Invoice     one invoice per milestone (bulk-generate above)
//   NonInvoice  no milestone invoices; ONE final invoice for the booking's
//               grand total, generated only once everything is paid
// One live Final invoice per booking (a voided one can be re-issued).
async function invoiceModeOf(pool, bookingId) {
  const r = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT c.InvoiceMode FROM dbo.CrmBooking b
    JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
    LEFT JOIN dbo.CrmCustomer c ON c.Id = a.CustomerId
    WHERE b.Id = @bid`);
  return r.recordset[0]?.InvoiceMode || null;
}

// A discount has to be recorded on the invoice to stay out of the taxable value (CGST Act s.15(3)(a)): the final invoice
// says what was agreed, what was waived and on which milestones.
async function finalInvoiceDescription(pool, bookingId, bk, invoiceAmount) {
  const w = (await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT m.MilestoneName, m.AmountDue, ISNULL(m.AmountPaid, 0) AS AmountPaid FROM dbo.CrmPaymentMilestone m
    WHERE m.BookingId = @bid AND m.Status = 'Waived' ORDER BY m.MilestoneNo, m.Id`)).recordset;
  if (!w.length) return `Final invoice for ${bk.BookingNo}`;
  const waived = sumMoney(w, (m) => Number(m.AmountDue) - Number(m.AmountPaid));
  const rs = (n) => Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `Final invoice for ${bk.BookingNo}. Agreed price Rs. ${rs(round2(Number(invoiceAmount) + waived))} less discount of Rs. ${rs(waived)} (${w.map((m) => m.MilestoneName).join(", ")} waived).`;
}

async function generateFinalInvoiceForBooking(pool, bookingId, actorUserId) {
  const activeErr = await requireActiveBooking(pool, bookingId);
  if (activeErr) { const e = new Error(activeErr); e.status = 400; throw e; }
  if ((await invoiceModeOf(pool, bookingId)) !== "NonInvoice") {
    const e = new Error("This customer is invoiced per milestone — generate the milestone invoices instead of a final invoice");
    e.status = 400; throw e;
  }
  const bk = (await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT bk.BookingNo, bk.GrandTotal,
           (SELECT COUNT(*) FROM dbo.CrmPaymentMilestone WHERE BookingId = bk.Id AND Status NOT IN ('Paid', 'Waived')) AS OpenMilestones
    FROM dbo.CrmBooking bk WHERE bk.Id = @bid`)).recordset[0];
  const grandTotal = Number(bk?.GrandTotal || 0);
  if (!(grandTotal > 0)) { const e = new Error("This booking has no grand total to invoice"); e.status = 400; throw e; }
  const funding = await getBookingFunding(pool, bookingId);
  const invoiceAmount = funding.requiredAmount;
  if (!(invoiceAmount > 0)) { const e = new Error("All booking milestone dues have been waived; there is no amount to invoice"); e.status = 400; throw e; }
  if (funding.totalFunded + 0.005 < funding.requiredAmount || bk.OpenMilestones > 0) {
    const shortfall = funding.shortfall;
    const e = new Error(`The final invoice is generated once everything is paid — ₹${shortfall.toLocaleString("en-IN")} still outstanding${bk.OpenMilestones ? ` (${bk.OpenMilestones} milestone(s) open)` : ""}.`);
    e.status = 400; throw e;
  }
  const already = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT TOP 1 InvoiceNo FROM dbo.CrmInvoice WHERE BookingId = @bid AND InvoiceType = 'Final' AND Status <> 'Void'");
  if (already.recordset.length) { const e = new Error(`This booking already has its final invoice (${already.recordset[0].InvoiceNo})`); e.status = 409; throw e; }
  // Milestone invoices already issued would be invoiced (and their income booked) twice.
  const ms = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT COUNT(*) AS n FROM dbo.CrmInvoice WHERE BookingId = @bid AND InvoiceType IN ('Milestone', 'Booking') AND Status <> 'Void'");
  if (ms.recordset[0].n > 0) {
    const e = new Error(`${ms.recordset[0].n} milestone invoice(s) are already issued for this booking — void them before issuing one final invoice, so nothing is invoiced twice`);
    e.status = 409; throw e;
  }

  const invoiceNo = await getNextDocNumber(pool, "INV", "INV");
  const result = await pool.request()
    .input("no", sql.NVarChar(30), invoiceNo).input("bid", sql.Int, bookingId)
    .input("amt", sql.Decimal(18, 2), invoiceAmount)
    .input("desc", sql.NVarChar(500), (await finalInvoiceDescription(pool, bookingId, bk, invoiceAmount)).slice(0, 500))
    .input("cb", sql.Int, actorUserId)
    .query(`INSERT INTO dbo.CrmInvoice (InvoiceNo, BookingId, InvoiceType, Amount, InvoiceDate, Description, CreatedBy, CreatedAt)
            OUTPUT INSERTED.Id
            VALUES (@no, @bid, N'Final', @amt, CAST(SYSDATETIME() AS DATE), @desc, @cb, SYSDATETIME())`);
  const invoiceId = result.recordset[0].Id;
  try { await generateInvoicePdf(pool, invoiceId); } catch (pdfErr) { console.error("[crm-bookings] final invoice PDF failed:", pdfErr.message); }
  const emailRow = await pool.request().input("uid", sql.Int, actorUserId).query("SELECT email FROM dbo.users WHERE id = @uid");
  const actorEmail = emailRow.recordset[0]?.email || "system";
  try {
    const outcome = await postCrmInvoiceToGL(pool, invoiceId, actorEmail);
    await recordGLPosting("crm-invoice", invoiceId, outcome, actorEmail);
  } catch (glErr) {
    console.error("[crm-bookings] final invoice GL posting failed:", glErr.message);
    await recordGLPosting("crm-invoice", invoiceId, { failed: true, reason: glErr.message }, actorEmail);
  }
  return { id: invoiceId, InvoiceNo: invoiceNo, Amount: invoiceAmount };
}

// POST /:id/invoices/final — the one final invoice of a Non-Invoice booking.
router.post("/:id/invoices/final", requireAnyPageRight(["crm-bookings", "crm-invoices"], "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const out = await generateFinalInvoiceForBooking(getPool(), id, actorId(req));
    res.status(201).json({ success: true, ...out, message: `Final invoice ${out.InvoiceNo} generated` });
  } catch (e) {
    if (e.number === 2601 || e.number === 2627) return res.status(409).json({ error: "This booking already has its final invoice" });
    res.status(e.status || 500).json({ error: e.status ? e.message : "Couldn't generate the final invoice" });
  }
});

// POST /bookings/invoices/bulk-generate — generate invoices for several
// ready milestones (possibly across different bookings) in one call, for
// the Invoices page's bulk-select action. Each row is processed
// independently — one bad row (already invoiced, demand not raised since
// the list was loaded, booking no longer active) doesn't block the rest;
// same "keep going, report what happened" shape as crmAgreements.js's
// PUT /documents/bulk-review.
router.post("/invoices/bulk-generate", requireAnyPageRight(["crm-bookings", "crm-invoices"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!items.length) return res.status(400).json({ error: "items is required" });
    if (items.length > 200) return res.status(400).json({ error: "Cannot process more than 200 at once" });

    const actor = actorId(req);
    const results = { succeeded: [], skipped: [] };
    for (const item of items) {
      const bookingId = parseInt(item?.bookingId, 10);
      const milestoneId = parseInt(item?.milestoneId, 10);
      if (!bookingId || !milestoneId) {
        results.skipped.push({ bookingId: item?.bookingId, milestoneId: item?.milestoneId, reason: "Invalid bookingId/milestoneId" });
        continue;
      }
      // Ids come from the body, so the per-route project guard never sees them.
      if (req.projectScope) {
        const pr = await pool.request().input("bid", sql.Int, bookingId).query("SELECT ProjectId FROM dbo.CrmBooking WHERE Id = @bid");
        if (!projectAllowed(req.projectScope, pr.recordset[0]?.ProjectId)) {
          results.skipped.push({ bookingId, milestoneId, reason: "Booking is outside your projects" });
          continue;
        }
      }
      try {
        const outcome = await generateMilestoneInvoiceForBooking(pool, bookingId, milestoneId, actor);
        results.succeeded.push({ bookingId, milestoneId, ...outcome });
      } catch (itemErr) {
        results.skipped.push({ bookingId, milestoneId, reason: itemErr.message });
      }
    }
    res.json(results);
  } catch (e) {
    console.error("[crm-bookings] POST /invoices/bulk-generate error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /:id/invoices/:invoiceId/pdf — stream the invoice PDF straight from
// the CrmInvoice row's stored base64. Regenerates + re-persists it on the
// fly if the row predates the PdfBase64 column (getInvoicePdfBuffer handles
// that) instead of 404ing on a real, existing invoice.
router.get("/:id/invoices/:invoiceId/pdf", requireAnyPageRight(["crm-bookings", "crm-invoices"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = parseId(req.params.id);
    if (bookingId === null) return res.status(400).json({ error: "Invalid id" });
    const invoiceId = parseId(req.params.invoiceId);
    if (invoiceId === null) return res.status(400).json({ error: "Invalid invoiceId" });
    const row = await pool.request().input("iid", sql.Int, invoiceId).input("bid", sql.Int, bookingId)
      .query("SELECT InvoiceNo FROM dbo.CrmInvoice WHERE Id = @iid AND BookingId = @bid");
    if (!row.recordset.length) return res.status(404).json({ error: "Invoice not found" });
    const invoiceNo = row.recordset[0].InvoiceNo;
    const buffer = await getInvoicePdfBuffer(pool, invoiceId);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${invoiceNo}.pdf"`);
    res.send(buffer);
  } catch (e) {
    console.error("[crm-bookings] GET /:id/invoices/:invoiceId/pdf error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// Invoices are otherwise write-once (no UPDATE/DELETE route exists) — Void
// is the one, audited correction path: it never deletes the row (InvoiceNo
// stays on record for audit trail, matching this app's no-hard-delete
// convention elsewhere in CRM), but it does free the invoice's MilestoneId /
// OnAccountPaymentId / BillingPeriod slot (migration 325's re-scoped unique
// indexes + the Status <> 'Void' guards above) so a corrected invoice can be
// generated in its place. Gated tighter than plain "crm-bookings edit" —
// it is a financial-document correction, not routine booking editing.
// Who may void is set in Approval Setup (CRM Invoice Void, migration 638): super admin always, everyone else when the
// entry names their role or them. The screen shows the Void button by the same check (can-act).
router.put("/:id/invoices/:invoiceId/void", requireAnyPageRight(["crm-bookings", "crm-invoices"], "edit"), async (req, res) => {
  try {
    if (!(await require("../services/approvalService").isApproverFor("crm-invoice-void", req.user?.userId ?? req.user?.id, req.user?.role))) {
      return res.status(403).json({ error: "You are not named in Approval Setup (CRM Invoice Void) to void an invoice." });
    }
    const pool = getPool();
    const bookingId = parseId(req.params.id);
    if (bookingId === null) return res.status(400).json({ error: "Invalid id" });
    const invoiceId = parseId(req.params.invoiceId);
    if (invoiceId === null) return res.status(400).json({ error: "Invalid invoiceId" });
    const reason = String(req.body?.reason || req.body?.Reason || "").trim();
    if (!reason) return res.status(400).json({ error: "A reason is required to void an invoice" });

    const cur = await pool.request().input("iid", sql.Int, invoiceId).input("bid", sql.Int, bookingId).query(`
      SELECT Id, InvoiceNo, Status FROM dbo.CrmInvoice WHERE Id = @iid AND BookingId = @bid
    `);
    const row = cur.recordset[0];
    if (!row) return res.status(404).json({ error: "Invoice not found" });
    if (row.Status === "Void") return res.status(400).json({ error: `"${row.InvoiceNo}" is already void` });
    // A credit note reduces this invoice: voiding it would leave the credit
    // note pointing at nothing (and the GST return out of step).
    const cn = (await pool.request().input("iid", sql.Int, invoiceId).query(`
      SELECT TOP 1 ISNULL(DocNo, N'a credit note being approved') AS No FROM dbo.CrmGstNote
      WHERE InvoiceId = @iid AND Status IN (N'Issued', N'TimeBarred', N'Draft', N'Pending', N'Rejected')`)).recordset[0];
    if (cn) return res.status(409).json({ error: `"${row.InvoiceNo}" has ${cn.No} against it — cancel that first (Finance → Credit Notes)` });

    // The void, its ledger reversal and the cached PDF go together: the
    // invoice's posting (advance released to income) used to stay live, so a
    // void + re-issue booked the income twice; the cached PDF kept saying
    // GENERATED.
    const tx = pool.transaction();
    await tx.begin();
    try {
      const upd = await tx.request()
        .input("iid", sql.Int, invoiceId)
        .input("by", sql.Int, actorId(req))
        .input("reason", sql.NVarChar(500), reason)
        .query(`
          UPDATE dbo.CrmInvoice SET
            Status = 'Void', VoidedBy = @by, VoidedAt = SYSDATETIME(), VoidReason = @reason, PdfBase64 = NULL
          WHERE Id = @iid AND Status <> 'Void'
        `);
      if (!upd.rowsAffected[0]) { await tx.rollback(); return res.status(400).json({ error: `"${row.InvoiceNo}" is already void` }); }
      await require("../services/generalLedger").reversePostingBySource(tx, "CrmInvoice", invoiceId);
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw txErr;
    }
    await logCrmAudit(pool, "CrmInvoice", invoiceId, actorId(req), [
      { field: "Status", oldVal: row.Status, newVal: "Void" },
      { field: "VoidReason", oldVal: null, newVal: reason },
    ]);

    res.json({ success: true, InvoiceNo: row.InvoiceNo });
  } catch (e) {
    console.error("[crm-bookings] PUT /:id/invoices/:invoiceId/void error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST /:id/resync-schedule — retroactive fix for bookings whose payment
// schedule was generated before Milestone #1 tracked the booking's real
// BookingAmount (it used to be sized off the payment plan's own fixed %,
// which could badly mismatch what the customer actually booked with — see
// generateMilestonesForBooking). Pulls Milestone #1's AmountDue/Percent into
// line with the booking's real BookingAmount, then redistributes every other
// still-open milestone across (GrandTotal - BookingAmount), preserving their
// relative weighting to each other — the exact same math new bookings get at
// creation time, just re-run on demand for one already created. Safe/
// idempotent: a no-op if Milestone #1 already matches, and never touches a
// Waived milestone or reduces AmountDue below what's already been collected.
router.post("/:id/resync-schedule", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });

    const activeErr = await requireActiveBooking(pool, id);
    if (activeErr) return res.status(400).json({ error: activeErr });

    // A plot sale's schedule is derived from its value and Booking Amount,
    // so resync = rebuild (refused once money is recorded against it).
    const land = await rebuildLandSchedule(pool, id, actorId(req));
    if (land.rebuilt) return res.json({ success: true, changed: true });
    if (land.reason !== "not a plot sale") return res.status(400).json({ error: `The schedule can't be rebuilt — ${land.reason}.` });

    const bk = await pool.request().input("id", sql.Int, id)
      .query("SELECT BookingAmount, GrandTotal, TotalValue, PaymentPlanId, BookingDate, ISNULL(IsParkingOnly, 0) AS IsParkingOnly FROM dbo.CrmBooking WHERE Id = @id");
    if (!bk.recordset.length) return res.status(404).json({ error: "Booking not found" });
    const booking = bk.recordset[0];
    const bookingAmount = Number(booking.BookingAmount || 0);
    if (!bookingAmount) return res.status(400).json({ error: "This booking has no BookingAmount recorded — nothing to resync against" });
    const grandTotal = Number(booking.GrandTotal || booking.TotalValue || 0);
    if (!grandTotal) return res.status(400).json({ error: "This booking has no total value set" });
    if (bookingAmount > grandTotal) return res.status(400).json({ error: "Booking Amount cannot exceed the booking total" });

    if (booking.IsParkingOnly && booking.PaymentPlanId == null) {
      const locked = await pool.request().input("bid", sql.Int, id).query(`
        SELECT COUNT(*) AS Cnt FROM dbo.CrmPaymentMilestone
        WHERE BookingId = @bid AND ParkingAllotmentId IS NULL AND ExtraChargeId IS NULL
          AND (ISNULL(AmountPaid, 0) > 0 OR Status IN (N'${CrmStatus.PAID}', N'Waived') OR DemandNo IS NOT NULL)
      `);
      if ((locked.recordset[0]?.Cnt || 0) === 0) {
        const tx = pool.transaction();
        await tx.begin();
        try {
          await tx.request().input("bid", sql.Int, id)
            .query("DELETE FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid AND ParkingAllotmentId IS NULL AND ExtraChargeId IS NULL");
          await generateMilestonesForBooking(tx, id, grandTotal, null, booking.BookingDate, actorId(req), bookingAmount, { isParkingOnly: true });
          await tx.commit();
        } catch (txErr) {
          try { await tx.rollback(); } catch (_) { /* transaction may already be closed */ }
          throw txErr;
        }
        return res.json({ success: true, changed: true, generated: true });
      }
    }

    const m1Res = await pool.request().input("bid", sql.Int, id)
      .query("SELECT TOP 1 Id, AmountDue, AmountPaid, Status FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid AND MilestoneNo = 1 AND ExtraChargeId IS NULL AND ParkingAllotmentId IS NULL ORDER BY Id");
    if (!m1Res.recordset.length) {
      const existingCount = (await pool.request().input("bid", sql.Int, id)
        .query("SELECT COUNT(*) AS Cnt FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid")).recordset[0]?.Cnt || 0;
      if (existingCount > 0) {
        return res.status(409).json({ error: "This booking has milestone rows but no core Booking Amount milestone. The existing schedule needs review before it can be safely rebuilt." });
      }
      const tx = pool.transaction();
      await tx.begin();
      try {
        await generateMilestonesForBooking(tx, id, grandTotal, booking.PaymentPlanId, booking.BookingDate, actorId(req), bookingAmount, { isParkingOnly: !!booking.IsParkingOnly });
        await tx.commit();
      } catch (txErr) {
        try { await tx.rollback(); } catch (_) { /* transaction may already be closed */ }
        throw txErr;
      }
      return res.json({ success: true, changed: true, generated: true });
    }
    const m1 = m1Res.recordset[0];
    if (m1.Status === "Waived") return res.status(400).json({ error: "Milestone 1 has been waived — nothing to resync" });

    if (Math.abs(Number(m1.AmountDue) - bookingAmount) < 1) {
      return res.json({ success: true, changed: false, message: "Milestone 1 already matches the booking amount — nothing to do" });
    }

    const newAmountDue = Math.max(bookingAmount, Number(m1.AmountPaid || 0));
    const newPercent = Math.round((newAmountDue / grandTotal) * 10000) / 100;
    const tx = pool.transaction();
    await tx.begin();
    try {
    await tx.request()
      .input("id", sql.Int, m1.Id)
      .input("amt", sql.Decimal(18, 2), newAmountDue)
      .input("pct", sql.Decimal(5, 2), newPercent)
      .query(`
        UPDATE dbo.CrmPaymentMilestone SET
          AmountDue = @amt,
          [Percent] = @pct,
          -- Bug fixed here: previously "WHEN Status = '${CrmStatus.PAID}' THEN Status"
          -- kept a milestone frozen as Paid forever once it first reached
          -- that status, even after resync raised AmountDue past what was
          -- actually collected (e.g. a stale schedule undercounted the real
          -- Booking Amount by a few hundred rupees, so "fully paid against
          -- the wrong number" no longer means fully paid). Re-evaluate
          -- honestly against the just-updated amount every time instead —
          -- never silently mask a real shortfall.
          Status = CASE WHEN AmountPaid >= @amt THEN '${CrmStatus.PAID}' ELSE '${CrmStatus.PENDING}' END,
          DemandStatus = CASE WHEN AmountPaid >= @amt THEN '${CrmStatus.PAID}' ELSE '${CrmStatus.PENDING}' END,
          DemandNo = CASE WHEN AmountPaid >= @amt THEN DemandNo ELSE NULL END,
          DemandRaisedOn = CASE WHEN AmountPaid >= @amt THEN DemandRaisedOn ELSE NULL END,
          DemandNotes = CASE WHEN AmountPaid >= @amt THEN DemandNotes ELSE NULL END,
          DemandRaisedAt = CASE WHEN AmountPaid >= @amt THEN DemandRaisedAt ELSE NULL END,
          UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);

    await recalculateRemainingMilestones(tx, id, { fixedMilestoneId: m1.Id });
    await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* transaction may already be closed */ }
      throw txErr;
    }

    res.json({ success: true, changed: true });
  } catch (e) {
    console.error("[crm-bookings] POST /:id/resync-schedule error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// ── Attachments tab ──────────────────────────────────────────────────────────

// GET /:id/attachments — every file attached to this booking
router.get("/:id/attachments", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    // Return both booking-level attachments AND application-level KYC documents
    // (uploaded during the Application wizard) in one unified list, so staff
    // see everything in one place without re-uploading.
    const result = await pool.request().input("id", sql.Int, id).query(`
      SELECT a.Id, a.Label, a.FileName, a.FileSize, a.MimeType,
             a.UploadedAt AS CreatedAt, u.name AS UploaderName,
             'booking' AS Source, NULL AS DocumentType
      FROM dbo.CrmBookingAttachment a
      LEFT JOIN dbo.Users u ON u.id = a.UploadedBy
      WHERE a.BookingId = @id

      UNION ALL

      SELECT d.Id, d.DocumentType AS Label, d.FileName, d.FileSize, d.MimeType,
             d.CreatedAt, cu.name AS UploaderName,
             'application' AS Source, d.DocumentType
      FROM dbo.CrmBookingDocument d
      LEFT JOIN dbo.Users cu ON cu.id = d.CreatedBy
      WHERE d.BookingId = @id
         OR (d.ApplicationId = (
              SELECT ApplicationId FROM dbo.CrmBooking WHERE Id = @id AND IsActive = 1
            ) AND d.BookingId IS NULL)

      ORDER BY CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-bookings] GET /:id/attachments error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST /:id/attachments — upload one or more files
router.post("/:id/attachments", requirePageRight("crm-bookings", "edit"), upload.array("files", 10), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: "No files uploaded" });
    for (const file of files) {
      const sigErr = verifyFileMatchesDeclaredType(file);
      if (sigErr) return res.status(400).json({ error: `${file.originalname}: ${sigErr}` });
    }

    const statusCheck = await pool.request().input("id", sql.Int, id).query("SELECT Status FROM dbo.CrmBooking WHERE Id = @id");
    if ([CrmStatus.CANCELLED,CrmStatus.REJECTED].includes(statusCheck.recordset[0]?.Status)) return res.status(400).json({ error: "Attachments cannot be added to a cancelled or rejected booking." });

    const inserted = [];
    for (const file of files) {
      const result = await pool.request()
        .input("bid",   sql.Int,           id)
        .input("label", sql.NVarChar(200), req.body.Label || null)
        .input("fname", sql.NVarChar(300), file.originalname)
        // StoredName is still required by the table (migration 287 kept it when files moved into FileBase64): a unique
        // name per upload, the file itself is in FileBase64.
        .input("sname", sql.NVarChar(300), `${require("crypto").randomUUID()}${require("path").extname(file.originalname || "").slice(0, 20)}`)
        .input("fb64",  sql.NVarChar(sql.MAX), file.buffer.toString("base64"))
        .input("fsize", sql.Int,           file.size)
        .input("mime",  sql.NVarChar(150), file.mimetype)
        .input("cb",    sql.Int,           actorId(req))
        .query(`
          INSERT INTO dbo.CrmBookingAttachment (BookingId, Label, FileName, StoredName, FileBase64, FileSize, MimeType, UploadedBy, UploadedAt)
          OUTPUT INSERTED.Id
          VALUES (@bid, @label, @fname, @sname, @fb64, @fsize, @mime, @cb, SYSDATETIME())
        `);
      inserted.push(result.recordset[0].Id);
    }
    res.status(201).json({ success: true, ids: inserted });
  } catch (e) {
    console.error("[crm-bookings] POST /:id/attachments error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /:id/attachments/file/:attId — download/preview a stored file
router.get("/:id/attachments/file/:attId", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = parseId(req.params.id);
    if (bookingId === null) return res.status(400).json({ error: "Invalid id" });
    const attId = parseId(req.params.attId);
    if (attId === null) return res.status(400).json({ error: "Invalid attId" });
    const result = await pool.request().input("id", sql.Int, attId).input("bid", sql.Int, bookingId)
      .query("SELECT FileBase64, FileName, MimeType FROM dbo.CrmBookingAttachment WHERE Id = @id AND BookingId = @bid");
    if (!result.recordset.length || !result.recordset[0].FileBase64) return res.status(404).json({ error: "Attachment not found" });
    const row = result.recordset[0];
    res.setHeader("Content-Type", row.MimeType || "application/octet-stream");
    res.setHeader("Content-Disposition", `inline; filename="${row.FileName.replace(/"/g, "")}"`);
    res.send(Buffer.from(row.FileBase64, "base64"));
  } catch (e) {
    console.error("[crm-bookings] GET /:id/attachments/file/:attId error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// DELETE /:id/attachments/:attId
router.delete("/:id/attachments/:attId", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = parseId(req.params.id);
    if (bookingId === null) return res.status(400).json({ error: "Invalid id" });
    const attId = parseId(req.params.attId);
    if (attId === null) return res.status(400).json({ error: "Invalid attId" });
    const statusCheck = await pool.request().input("id", sql.Int, bookingId).query("SELECT Status FROM dbo.CrmBooking WHERE Id = @id");
    if ([CrmStatus.CANCELLED,CrmStatus.REJECTED].includes(statusCheck.recordset[0]?.Status)) return res.status(400).json({ error: "Attachments cannot be removed from a cancelled or rejected booking." });

    const result = await pool.request().input("id", sql.Int, attId).input("bid", sql.Int, bookingId)
      .query("SELECT Id FROM dbo.CrmBookingAttachment WHERE Id = @id AND BookingId = @bid");
    if (!result.recordset.length) return res.status(404).json({ error: "Attachment not found" });
    await pool.request().input("id", sql.Int, attId).query("DELETE FROM dbo.CrmBookingAttachment WHERE Id = @id");
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-bookings] DELETE /:id/attachments/:attId error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /:id/portal-status — staff-facing: shows whether the customer portal
// account has been provisioned for this booking's customer: the mobile number
// they sign in with and how their first password is made (crmPortalProvision.js),
// so support staff can help a customer who forgot it. Only meaningful once the
// booking is Confirmed, but readable at any stage.
router.get("/:id/portal-status", requirePageRight("crm-bookings", "view"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();

    // Query 1: booking + customer — always safe (no portal table join)
    const bkgResult = await pool.request().input("bid", sql.Int, id).query(`
      SELECT
        b.Status        AS BookingStatus,
        b.WorkflowStage,
        b.ConfirmedAt,
        b.ApplicationId,
        a.CustomerId,
        c.CustomerName,
        c.Email         AS CustomerEmail,
        c.Mobile        AS CustomerMobile
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.CrmCustomer c ON c.Id = a.CustomerId
      WHERE b.Id = @bid AND b.IsActive = 1
    `);
    if (!bkgResult.recordset.length) return res.status(404).json({ error: "Booking not found" });
    const bkgRow = bkgResult.recordset[0];

    // Query 2: portal user lookup — may fail if migration 254 not yet applied;
    // degrade gracefully so the frontend still gets the booking stage.
    let portalRow = null;
    try {
      // Try CustomerId-keyed lookup (post-migration-254 schema)
      let pResult = null;
      if (bkgRow.CustomerId) {
        pResult = await pool.request().input("cid", sql.Int, bkgRow.CustomerId).query(`
          SELECT Id, Email, IsActive, MustChangePassword, CreatedAt, LastLoginAt
          FROM dbo.CrmCustomerPortalUser
          WHERE CustomerId = @cid
        `);
      }
      // Fall back to ApplicationId-keyed lookup (pre-migration-254 rows)
      if ((!pResult || !pResult.recordset.length) && bkgRow.ApplicationId) {
        pResult = await pool.request().input("aid", sql.Int, bkgRow.ApplicationId).query(`
          SELECT Id, Email, IsActive, MustChangePassword, CreatedAt, LastLoginAt
          FROM dbo.CrmCustomerPortalUser
          WHERE ApplicationId = @aid
        `);
      }
      if (pResult && pResult.recordset.length) portalRow = pResult.recordset[0];
    } catch (pe) {
      // Column missing (migration not run) or other transient issue — log and continue
      console.warn("[crm-bookings] portal user lookup failed (non-fatal):", pe.message);
    }

    const { normalizeMobile, defaultPortalPassword, DEFAULT_PASSWORD_RULE } = require("../services/crmPortalProvision");
    res.json({
      hasPortal: !!portalRow,
      portalUserId: portalRow ? portalRow.Id : null,
      customerId: bkgRow.CustomerId || null,
      // What the customer signs in with, and how their first password is made
      loginMobile: normalizeMobile(bkgRow.CustomerMobile),
      passwordRule: DEFAULT_PASSWORD_RULE,
      // While the customer is still on it, the first password itself (made from the name and mobile staff already see),
      // so staff can tell them exactly what to type. Never shown once they set their own.
      firstPassword: portalRow && portalRow.MustChangePassword ? defaultPortalPassword(bkgRow.CustomerName, bkgRow.CustomerMobile) : null,
      lastLoginAt: portalRow ? portalRow.LastLoginAt || null : null,
      email: portalRow ? portalRow.Email : (bkgRow.CustomerEmail || null),
      isActive: portalRow ? !!portalRow.IsActive : false,
      mustChangePassword: portalRow ? !!portalRow.MustChangePassword : false,
      portalCreatedAt: portalRow ? portalRow.CreatedAt : null,
      customerName: bkgRow.CustomerName || null,
      bookingStatus: bkgRow.BookingStatus,
      workflowStage: bkgRow.WorkflowStage,
      confirmedAt: bkgRow.ConfirmedAt || null,
    });
  } catch (e) {
    console.error("[crm-bookings] GET /:id/portal-status error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST /:id/provision-portal — idempotent recovery route. The portal is
// normally auto-provisioned at booking confirmation, but if that failed
// (e.g. customer had no 10-digit mobile on file at that moment and it was added later),
// staff can trigger it here without re-running the full approval flow.
router.post("/:id/provision-portal", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const bkg = await pool.request().input("bid", sql.Int, id)
      .query("SELECT ApplicationId, WorkflowStage FROM dbo.CrmBooking WHERE Id = @bid AND IsActive = 1");
    if (!bkg.recordset.length) return res.status(404).json({ error: "Booking not found" });
    const { ApplicationId, WorkflowStage } = bkg.recordset[0];
    if (WorkflowStage !== "Confirmed") {
      return res.status(400).json({ error: "Portal can only be provisioned once the booking is fully confirmed" });
    }
    const { ensurePortalUser } = require("../services/crmPortalProvision");
    const result = await ensurePortalUser(pool, ApplicationId);
    // ensurePortalUser signals a real failure (e.g. no mobile on file — now
    // a normal, expected state since Mobile is optional) via
    // { created: false, error } — but { created: false, id } is ALSO the
    // legitimate idempotent "portal already exists" case, so the check has
    // to be specifically on `error`, not on `created`. This route always
    // returned 200 { success: true, ... } regardless of which one it was,
    // so the frontend's `if (!r.ok)` check never fired and staff saw a
    // false "provisioned successfully" toast for a customer whose portal
    // was never actually created.
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    res.json({ success: true, ...result });
  } catch (e) {
    console.error("[crm-bookings] POST /:id/provision-portal error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// Helper shared by deactivate + reactivate below
async function setBookingPortalActive(pool, bookingId, isActive) {
  // Look up portal user via booking → application → customer (CustomerId-keyed first, then ApplicationId fallback)
  const bkg = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT b.ApplicationId, a.CustomerId FROM dbo.CrmBooking b
    JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
    WHERE b.Id = @bid AND b.IsActive = 1
  `);
  if (!bkg.recordset.length) return { error: "Booking not found", status: 404 };
  const { ApplicationId, CustomerId } = bkg.recordset[0];

  let portalUserId = null;
  if (CustomerId != null) {
    try {
      const r = await pool.request().input("cid", sql.Int, CustomerId)
        .query("SELECT Id FROM dbo.CrmCustomerPortalUser WHERE CustomerId = @cid");
      if (r.recordset.length) portalUserId = r.recordset[0].Id;
    } catch (_) {}
  }
  if (portalUserId == null && ApplicationId != null) {
    try {
      const r = await pool.request().input("aid", sql.Int, ApplicationId)
        .query("SELECT Id FROM dbo.CrmCustomerPortalUser WHERE ApplicationId = @aid");
      if (r.recordset.length) portalUserId = r.recordset[0].Id;
    } catch (_) {}
  }
  if (portalUserId == null) return { error: "No portal account exists for this customer yet", status: 404 };
  // Invalidate any existing session before either deactivation or reactivation.
  // The generation check in crmPortalAuth is immediate and also avoids the
  // short stale-active window in crmPortal's in-memory account-status cache.
  const redis = await getRedis();
  await redis.incr(`crm-portal:session-version:${portalUserId}`);
  await pool.request().input("id", sql.Int, portalUserId).input("act", sql.Bit, isActive ? 1 : 0)
    .query("UPDATE dbo.CrmCustomerPortalUser SET IsActive = @act WHERE Id = @id");
  return { ok: true };
}

router.put("/:id/portal/deactivate", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const result = await setBookingPortalActive(getPool(), id, false);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-bookings] portal deactivate error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

router.put("/:id/portal/reactivate", requirePageRight("crm-bookings", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const result = await setBookingPortalActive(getPool(), id, true);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-bookings] portal reactivate error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /:id/lifecycle — structured step-by-step lifecycle state for one booking.
// Powers the BookingLifecycleBar component in CrmBookingDetail.
// Step order and gates here MUST match what each feature route's POST / actually
// requires — verified against crmPrePossession.js, crmHandover.js, crmSalesDeed.js,
// crmQueryPayment.js, crmRegistry.js, crmMutation.js, crmNoc.js.
router.get("/:id/lifecycle", requirePageRight("crm-bookings", "view"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid booking id" });
  try {
    const pool = getPool();

    const [bkRes, wcRes, agRes, lmRes, ppRes, pnRes, hoRes, sdRes, orgNocRes, bankNocRes, qpRes, regRes, mutRes] = await Promise.all([
      // booking itself
      pool.request().input("id", sql.Int, id)
        .query("SELECT Id, BookingNo, Status, BookingDate, ApplicationId, WorkflowStage, ISNULL(IsParkingOnly, 0) AS IsParkingOnly FROM dbo.CrmBooking WHERE Id = @id"),
      // welcome call — any 'Welcomed' outcome
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 CallDate, Outcome FROM dbo.CrmWelcomeCall WHERE BookingId = @id AND Outcome = 'Welcomed' ORDER BY CallDate DESC"),
      // agreement
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 Id, Status, AgreementDate, CreatedAt FROM dbo.CrmAgreement WHERE BookingId = @id ORDER BY CreatedAt DESC"),
      // legal milestones — parallel bookkeeping, no strict status gate
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 Id, CurrentStep, OverallStatus, CreatedAt FROM dbo.CrmLegalMilestone WHERE BookingId = @id ORDER BY CreatedAt DESC"),
      // pre-possession — real gate: Agreement.Status = 'Registered' (crmPrePossession.js POST /)
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 Id, Status, CreatedAt FROM dbo.CrmPrePossession WHERE BookingId = @id ORDER BY CreatedAt DESC"),
      // possession notice — real gate: PrePossession.Status = 'Ready'
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 Id, Status, OfferedDate, CreatedAt FROM dbo.CrmPossessionNotice WHERE BookingId = @id ORDER BY CreatedAt DESC"),
      // handover — real gate: Agreement Registered AND Possession Notice Acknowledged (crmHandover.js POST /)
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 Id, Status, ActualHandoverDate, CreatedAt FROM dbo.CrmHandover WHERE BookingId = @id ORDER BY CreatedAt DESC"),
      // sales deed — real gate: Handover Completed + Agreement Registered + Loan Processing
      // cleared (crmSalesDeed.js POST /). Its own comment: "AFS registered → possession
      // → handover → Sale Deed drafted → registered."
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 Id, CustomerApprovalStatus, DirectorApprovalStatus, RegistrationNo, CreatedAt FROM dbo.CrmSalesDeed WHERE BookingId = @id ORDER BY CreatedAt DESC"),
      // Org NOC — real gate: Agreement exists (any status). Separated from Bank NOC
      // because their gates and timing in the real workflow are completely different:
      // Org NOC can be requested as soon as an agreement exists (well before handover);
      // Bank NOC requires a Sale Deed. A single combined lookup can't represent both
      // without misleading one of them.
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 Id, Status, CreatedAt FROM dbo.CrmNoc WHERE BookingId = @id AND NocType = 'Organisation' ORDER BY CreatedAt DESC"),
      // Bank NOC — real gate: Sale Deed exists (crmNoc.js POST / Bank branch)
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 Id, Status, CreatedAt FROM dbo.CrmNoc WHERE BookingId = @id AND NocType = 'Bank' ORDER BY CreatedAt DESC"),
      // query payment — real gate: Sale Deed exists (crmQueryPayment.js POST /)
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 Id, Status, CreatedAt FROM dbo.CrmQueryPayment WHERE BookingId = @id ORDER BY CreatedAt DESC"),
      // registry — real gate: QueryPayment.Status = 'Confirmed' (crmRegistry.js POST /)
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 Id, Status, ScheduledDate, CompletedDate, CreatedAt FROM dbo.CrmRegistry WHERE BookingId = @id ORDER BY CreatedAt DESC"),
      // mutation — real gate: Registry.Status = 'Completed' (crmMutation.js POST /).
      // Was missing entirely from the old lifecycle — chain silently ended at Registry.
      pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 Id, Status, CreatedAt FROM dbo.CrmMutation WHERE BookingId = @id ORDER BY CreatedAt DESC"),
    ]);

    if (!bkRes.recordset.length) return res.status(404).json({ error: "Booking not found" });

    const bk      = bkRes.recordset[0];
    const wc      = wcRes.recordset[0];
    const ag      = agRes.recordset[0];
    const lm      = lmRes.recordset[0];
    const pp      = ppRes.recordset[0];
    const pn      = pnRes.recordset[0];
    const ho      = hoRes.recordset[0];
    const sd      = sdRes.recordset[0];
    const orgNoc  = orgNocRes.recordset[0];
    const bankNoc = bankNocRes.recordset[0];
    const qp      = qpRes.recordset[0];
    const reg     = regRes.recordset[0];
    const mut     = mutRes.recordset[0];

    // agDone (Executed-or-Registered) — used for Legal Milestones gate only.
    // agRegistered is the strict gate Pre-Possession and Handover actually require.
    const agDone       = ag  && [CrmStatus.EXECUTED, CrmStatus.REGISTERED].includes(ag.Status);
    const agRegistered = ag  && ag.Status === CrmStatus.REGISTERED;
    const isParkingOnly = !!bk.IsParkingOnly;
    // An Executed agreement is not done until it is Registered: AFS stamp
    // duty paid (AFS Query Payment Confirmed) -> Sub-Registrar visit
    // (AFS Registry Completed) -> mark Registered. Say which one it waits on.
    let agWaitingOn = null;
    if (ag && ag.Status === CrmStatus.EXECUTED) {
      const afs = (await pool.request().input("id", sql.Int, id).query(`
        SELECT (SELECT TOP 1 Status FROM dbo.CrmAfsQueryPayment WHERE BookingId = @id ORDER BY CreatedAt DESC) AS QP,
               (SELECT TOP 1 Status FROM dbo.CrmAfsRegistry WHERE BookingId = @id ORDER BY CreatedAt DESC) AS Reg`)).recordset[0] || {};
      agWaitingOn = afs.QP !== "Confirmed" ? "Executed — next: AFS stamp duty payment (AFS Query Payment) to be confirmed"
        : afs.Reg !== "Completed" ? "Executed — next: Sub-Registrar visit (AFS Registry) to be completed"
        : "Executed — next: mark the Agreement Registered";
    }
    // Sale Deed "done" = director approved (full approval chain completed).
    const sdDone  = sd  && sd.DirectorApprovalStatus === CrmStatus.APPROVED;
    const qpDone  = qp  && qp.Status === "Confirmed";
    const ppDone  = pp  && pp.Status === "Ready";
    const pnDone  = pn  && pn.Status === "Acknowledged";
    const hoDone  = ho  && ho.Status === "Completed";
    const regDone = reg && reg.Status === "Completed";
    const mutDone = mut && mut.Status === "Approved";

    // Possession sub-steps (Pre-Possession + Possession Notice) are tracked on
    // their dedicated pages; here we show one "Handover" chip whose gate reflects
    // the full sequence: Agreement Registered → Pre-Possession → Possession Notice
    // → Handover. Active once Agreement is Registered; done only when Handover is Completed.
    const possessionDone   = hoDone;
    const possessionInProgress = pp || pn || ho;

    const { nocType: resolvedNocType } = await resolveNocType(pool, id);
    const activeNoc = resolvedNocType === "Bank" ? bankNoc : orgNoc;
    const saleGate = await getProjectSaleGate(pool, id);
    const needHandoverBeforeDeed = saleGate.requiresHandoverBeforeDeed;
    const directHandover = saleGate.skipsPossessionPreparation && !saleGate.isParkingOnly;
    const agreementGateDone = saleGate.skipsAfsVisit1 ? agDone : agRegistered;
    const ocCcGate = saleGate.requiresOcCc ? await resolveOcCcGate(pool, id) : { received: true };
    const possessionActive = agreementGateDone && ocCcGate.received;

    const d = (v) => v ? String(v).slice(0, 10) : null;

    // The booking is done only once its approval chain is through (Data Review
    // -> Marketing Head -> Director -> Confirmed); until then the stage it sits
    // at is the step everyone is waiting on.
    const bkStage = bk.WorkflowStage || STAGE_REVIEW;
    const bkConfirmed = bk.Status === CrmStatus.APPROVED || bkStage === STAGE_CONFIRMED;
    // A closed booking (cancelled, transferred...) has nothing open.
    const closed = DEAD_BOOKING_STATUSES.includes(bk.Status);

    // Minimal high-level lifecycle — 9 stages.
    // Sub-step detail (Legal Milestones, Pre-Possession, Possession Notice,
    // Query Payment) lives on each step's own dedicated page; the bar here
    // shows only the major milestones so it stays readable at a glance.
    const steps = [
      {
        key: "application",
        label: "Application",
        status: "done",
        date: d(bk.BookingDate),
        link: bk.ApplicationId ? `/crm/applications?id=${bk.ApplicationId}` : null,
        blockedBy: null,
      },
      {
        key: "booking",
        label: "Booking",
        status: bkConfirmed ? "done" : "active",
        date: d(bk.BookingDate),
        link: `/crm/bookings?view=${id}`,
        blockedBy: null,
        stage: bkConfirmed || closed ? null : stageLabel(bkStage),
        todo: bkConfirmed || closed ? null
          : bkStage === STAGE_REVIEW ? `${stageLabel(bkStage)}: verify every tab of this booking, then send it for approval`
          : `Waiting for ${stageLabel(bkStage)}`,
      },
      {
        key: "welcome_call",
        label: "Welcome Call",
        status: wc ? "done" : "active",
        date: wc ? d(wc.CallDate) : null,
        link: `/crm/welcome-calls?bookingId=${id}`,
        blockedBy: null,
        todo: wc ? null : "Call the buyer and log the welcome call",
      },
      {
        // For Parking-Only deals, Executed Agreement unlocks slot handover (Visit 1 Sub-Registrar registration is not required).
        key: "agreement",
        label: isParkingOnly ? "Allotment / Agreement" : "Agreement",
        status: agreementGateDone ? "done" : ag ? "active" : wc ? "active" : "locked",
        date: agreementGateDone ? d(ag.AgreementDate || ag.CreatedAt) : ag ? d(ag.CreatedAt) : null,
        link: `/crm/agreements?bookingId=${id}`,
        blockedBy: wc ? (isParkingOnly ? null : agWaitingOn) : "Welcome Call must be completed first",
        todo: agreementGateDone || !wc ? null : (!isParkingOnly && agWaitingOn) || (ag ? `Agreement is ${ag.Status} — continue it on the Agreement page` : "Prepare the agreement"),
      },
      ...(!isParkingOnly ? [{
        key: "noc",
        // Handover waits for an NOC only when one was requested, so a booking
        // handed over with none never needed one — shown done, not open forever.
        label: !activeNoc && possessionDone ? "NOC (not needed)" : resolvedNocType === "Bank" ? "Bank NOC" : "NOC",
        status: activeNoc && activeNoc.Status === "Issued" ? "done"
               : activeNoc ? "active"
               : possessionDone ? "done"
               : agreementGateDone ? "active"
               : "locked",
        date: activeNoc ? d(activeNoc.CreatedAt) : null,
        link: `/crm/noc?bookingId=${id}`,
        blockedBy: agreementGateDone ? null : "Agreement must be Registered first",
        todo: !agreementGateDone || (activeNoc && activeNoc.Status === "Issued") || (!activeNoc && possessionDone) ? null
          : activeNoc ? `NOC is ${activeNoc.Status}` : "Request the NOC",
      }] : []),
      {
        // Single "Handover" chip covers: Pre-Possession inspection → Possession
        // Notice → Handover (or direct Slot Handover for Parking-Only).
        key: "handover",
        label: isParkingOnly ? "Slot Handover" : "Handover",
        status: possessionDone ? "done"
               : possessionInProgress ? "active"
               : possessionActive ? "active"
               : "locked",
        date: ho ? d(ho.ActualHandoverDate || ho.CreatedAt)
             : pn ? d(pn.OfferedDate || pn.CreatedAt)
             : pp ? d(pp.CreatedAt) : null,
        link: `/crm/possession?bookingId=${id}`,
        // Say which possession step the handover is waiting on.
        blockedBy: !agreementGateDone ? (saleGate.skipsAfsVisit1 ? "Agreement must be Executed first" : "Agreement must be Registered first")
          : !ocCcGate.received ? "Handover requires the applicable OC / CC to be received first"
          : possessionDone ? null
          : isParkingOnly ? (!ho ? "Next: schedule the parking slot handover" : `Next: complete the slot handover (it is ${ho.Status})`)
          : directHandover ? (!ho ? "Next: schedule the direct handover" : `Next: complete the handover (it is ${ho.Status})`)
          : !pp || pp.Status !== "Ready" ? "Next: pre-possession check to be Ready (documents, quality inspection, utilities, dues)"
          : !pn ? "Next: send the possession notice"
          : pn.Status !== "Acknowledged" ? `Next: the customer to acknowledge the possession notice (it is ${pn.Status})`
          : !ho ? "Next: schedule the handover"
          : `Next: complete the handover (it is ${ho.Status}) — snags resolved, keys handed, dues confirmed`,
      },
      ...(!isParkingOnly ? [{
        key: "sales_deed",
        label: "Sale Deed",
        status: sdDone ? "done" : sd ? "active" : (agreementGateDone && (!needHandoverBeforeDeed || hoDone)) ? "active" : "locked",
        date: sd ? d(sd.CreatedAt) : null,
        link: `/crm/sales-deed?bookingId=${id}`,
        blockedBy: !agreementGateDone
          ? "Agreement must be Registered first"
          : (needHandoverBeforeDeed && !hoDone) ? "Handover must be Completed first" : null,
        todo: sdDone || !agreementGateDone || (needHandoverBeforeDeed && !hoDone) ? null : sd ? "Sale deed is waiting for approval" : "Draft the sale deed",
      },
      {
        // Single "Registry" chip covers: Query Payment → Registry appointment
        // → completion — both are now tabs on the Sale Deed page itself.
        key: "registry",
        label: "Registry",
        status: regDone ? "done"
               : reg ? "active"
               : qpDone ? "active"
               : qp ? "active"
               : sd ? "active"
               : "locked",
        date: reg ? d(reg.CompletedDate || reg.ScheduledDate || reg.CreatedAt)
             : qp ? d(qp.CreatedAt) : null,
        link: `/crm/sales-deed?bookingId=${id}&tab=${(qp && !reg) ? "Query+Payment" : "Registry"}`,
        blockedBy: sd ? null : "Sale Deed must be created first",
      },
      ...(saleGate.requiresMutation ? [{
        key: "mutation",
        label: "Mutation",
        status: mutDone ? "done" : mut ? "active" : regDone ? "active" : "locked",
        date: mut ? d(mut.CreatedAt) : null,
        link: `/crm/mutation?bookingId=${id}`,
        blockedBy: regDone ? null : "Registry must be Completed first",
        todo: !regDone || mutDone ? null : mut ? `Mutation is ${mut.Status}` : "Apply for mutation",
      }] : []),
      ] : []),
    ];

    // The step that needs attention now: the first one still open, in order.
    const current = closed ? null : steps.find((s) => s.status === "active")?.key || null;
    res.json({ BookingId: id, BookingNo: bk.BookingNo, steps, current, closed });
  } catch (e) {
    console.error("[crm-bookings] lifecycle error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

module.exports = router;
module.exports.softDeleteBooking = softDeleteBooking;
module.exports.isBookingFullyApproved = isBookingFullyApproved;
module.exports.finalInvoiceDescription = finalInvoiceDescription;
module.exports.generateMilestoneInvoiceForBooking = generateMilestoneInvoiceForBooking;
module.exports.submitUnitChangeApplication = submitUnitChangeApplication;
