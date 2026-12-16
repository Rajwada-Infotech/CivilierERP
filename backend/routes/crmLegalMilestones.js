const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
// Project access: a restricted user gets 403 on records outside their projects.
{ const { crmProjectGuards, crmViaBookingSql } = require("../services/projectScope"); crmProjectGuards(router, crmViaBookingSql("CrmLegalMilestone")); }
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { actorId } = require("../services/saAccess");
const { requireActiveBooking, requireApprovedBooking, recomputeLegalMilestoneCurrentStep, agreementStepConditions, bookingOcCcApplySql } = require("../services/crmWorkflowGuards");
const { applyPagination } = require("../services/crmListPagination");
const { bookingFullyFundedSql } = require("../services/crmPaymentFunding");

router.use(apiRateLimit);
router.use(authMiddleware);

const STEPS = [
  "DocCollection", "LegalReview", "Drafting", "InternalApproval",
  "DocShared", "MutualAgreement", "DirectorMeeting", "FinalExecution",
];

// Every step but DirectorMeeting now auto-ticks from its real-world
// equivalent on the Agreement page (see syncLegalMilestoneStep /
// syncLegalMilestoneFromDocument in crmWorkflowGuards.js) — Status is no
// longer accepted here for those, so this endpoint can't be used to fake a
// step that hasn't actually happened. Due/Notes remain editable for every
// step (scheduling/annotating is still manual for all of them).
const MANUAL_STEPS = new Set(["DirectorMeeting"]);

// The legal workflow spans the full property transaction lifecycle from
// Agreement Signing → AFS Registration (Visit 1) → Sale Deed → Sale Deed
// Registration (Visit 2) → Mutation → NOC. Each module owns its own
// create/update logic on its dedicated page; this page only summarises +
// links out so the team can see the entire journey in one place.
const LM_SELECT = `
  SELECT m.*, b.BookingNo, b.ProjectId, b.Status AS BookingStatus, b.IsFrozen AS BookingIsFrozen,
    COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, COALESCE(bn.ProjectName, b.ProjectName) AS ProjectName, COALESCE(bn.BlockName, b.BlockName) AS BlockName, a.ApplicantName, a.Mobile,
    CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmBookingPlot bp WHERE bp.BookingId = b.Id AND bp.Status = N'Active') THEN 1 ELSE 0 END AS IsPlotBooking,
    CAST(ISNULL(b.IsParkingOnly, 0) AS BIT) AS IsParkingOnly,
    CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmWelcomeCall wc WHERE wc.BookingId = b.Id AND wc.Outcome = 'Welcomed') THEN 1 ELSE 0 END AS WelcomeDone,
    -- Agreement status (Executed / Registered / etc.)
    ag.Id AS AgreementId, ag.Status AS AgreementStatus, ag.AgreementNo,
    -- The agreement's own steps (the Agreement page's: agreement/config.tsx agreementStepStates), read off the record.
    ag.LegalExecutiveId AS AgrLegalExecutiveId, ag.SeniorApprovalStatus AS AgrSeniorStatus, ag.SentToCustomerAt AS AgrSentAt,
    ag.CustomerApprovalStatus AS AgrCustomerStatus, ag.AgreementDate AS AgrDate,
    (SELECT COUNT(*) FROM dbo.CrmAgreementDocument d WHERE d.AgreementId = ag.Id AND d.IsMandatory = 1) AS AgrPapersAsked,
    (SELECT COUNT(*) FROM dbo.CrmAgreementDocument d WHERE d.AgreementId = ag.Id AND d.IsMandatory = 1 AND d.FileBase64 IS NOT NULL) AS AgrPapersIn,
    -- Sub-Registrar Visit 1: Agreement for Sale registration
    aqp.Id AS AfsQPId, aqp.AfsQPNo, aqp.Status AS AfsQPStatus,
    areg.Id AS AfsRegistryId, areg.AfsRegNo, areg.Status AS AfsRegistryStatus,
    -- Sale Deed + full approval sub-states (mirrors crmSalesDeed.js)
    sd.Id AS SalesDeedId, sd.DeedNo, sd.ExecutedBy AS DeedExecutedBy, sd.RegistrationNo AS DeedRegistrationNo,
    sd.LegalExecutiveId AS DeedLegalExecutiveId, sd.SeniorApprovalStatus AS DeedSeniorApprovalStatus,
    sd.SentToCustomerAt AS DeedSentToCustomerAt, sd.CustomerApprovalStatus AS DeedCustomerApprovalStatus,
    sd.DirectorApprovalStatus AS DeedDirectorApprovalStatus,
    sd.StampDuty AS DeedStampDuty, sd.RegistrationFee AS DeedRegistrationFee,
    (SELECT COUNT(*) FROM dbo.CrmSalesDeedDocument d WHERE d.SalesDeedId = sd.Id AND d.IsMandatory = 1) AS DeedDocsRequired,
    (SELECT COUNT(*) FROM dbo.CrmSalesDeedDocument d WHERE d.SalesDeedId = sd.Id AND d.IsMandatory = 1 AND d.Status = 'Verified') AS DeedDocsVerified,
    (SELECT COUNT(*) FROM dbo.CrmSalesDeedDocument d WHERE d.SalesDeedId = sd.Id AND d.IsMandatory = 1 AND d.FileBase64 IS NOT NULL) AS DeedDocsUploaded,
    -- Sub-Registrar Visit 2: Sale Deed registration
    qp.Id AS QueryPaymentId, qp.QPNo, qp.Status AS QueryPaymentStatus,
    reg.Id AS RegistryId, reg.RegNo, reg.Status AS RegistryStatus,
    -- Post-registration formalities
    mut.Id AS MutationId, mut.MutationNo, mut.Status AS MutationStatus,
    bankNoc.Id AS BankNocId, bankNoc.NocNo AS BankNocNo, bankNoc.Status AS BankNocStatus,
    orgNoc.Id AS OrgNocId, orgNoc.NocNo AS OrgNocNo, orgNoc.Status AS OrgNocStatus,
    -- Possession sequence (OC/CC is project/block-level; fetched via vw_CrmBookingOcCc)
    occc.HasReceived AS OcCcReceived, occc.OccSource AS OcCcSource,
    pp.Status AS PrePossessionStatus,
    ISNULL(pp.DocumentationCheck, 0) AS PrePossessionDocCheck,
    ISNULL(pp.QualityInspectionCheck, 0) AS PrePossessionQualityCheck,
    ISNULL(pp.UtilityReadinessCheck, 0) AS PrePossessionUtilityCheck,
    pn.Id AS PossessionNoticeId, pn.NoticeNo AS PossessionNoticeNo, pn.Status AS PossessionNoticeStatus, pn.ResponseDeadline AS NoticeResponseDeadline,
    hov.Id AS HandoverId, hov.Status AS HandoverStatus, hov.OpenSnagCount AS HandoverOpenSnags,
    -- Real-estate category + lifecycle status from Project Master (General
    -- tab Type + Timeline tab Status). Governs RequiresHandoverBeforeDeed
    -- enforced by crmSalesDeed.js POST / (under-construction projects must
    -- finish Handover before preparing Sale Deed).
    proj.entity_type AS ProjectType, proj.status AS ProjectStatus,
    CASE WHEN proj.entity_type = 'UnderConstruction' AND ISNULL(proj.status, '') <> 'Completed' THEN 1 ELSE 0 END AS RequiresHandoverBeforeDeed,
    -- Active home-loan status (mirrors checkLoanProcessingCleared in crmWorkflowGuards.js)
    loan.SanctionStatus AS LoanSanctionStatus, loan.LoanCount,
    -- Mirror the Handover net-funding gate so the legal workflow indicator
    -- cannot disagree with the action page about on-account funds.
    CASE WHEN ${bookingFullyFundedSql("m.BookingId")} THEN 0 ELSE 1 END AS HasOutstandingDues,
    -- No Objection Certificate is a SINGLE step per booking, not two.
    b.FinancingType,
    CASE
      WHEN bankNoc.Id IS NOT NULL AND bankNoc.Status <> 'Rejected' THEN 'Bank'
      WHEN orgNoc.Id  IS NOT NULL AND orgNoc.Status  <> 'Rejected' THEN 'Organisation'
      WHEN b.FinancingType = 'LoanFinanced' OR EXISTS (
        SELECT 1 FROM dbo.CrmLoanDetail ld WHERE ld.BookingId = b.Id
          AND ld.SanctionStatus NOT IN ('NotApplied', 'Rejected', 'Closed')
      ) THEN 'Bank'
      ELSE 'Organisation'
    END AS NocResolvedType
  FROM dbo.CrmLegalMilestone m
  JOIN dbo.CrmBooking b ON b.Id = m.BookingId
  JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
  LEFT JOIN dbo.enterprise proj ON proj.id = b.ProjectId AND proj.business_type = 'P'
  LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId
  OUTER APPLY (
    SELECT TOP 1 Id, AgreementNo, Status, LegalExecutiveId, SeniorApprovalStatus, SentToCustomerAt, CustomerApprovalStatus, AgreementDate
    FROM dbo.CrmAgreement WHERE BookingId = m.BookingId ORDER BY CreatedAt DESC
  ) ag
  OUTER APPLY (
    SELECT TOP 1 Id, AfsQPNo, Status FROM dbo.CrmAfsQueryPayment
    WHERE BookingId = m.BookingId ORDER BY CreatedAt DESC
  ) aqp
  OUTER APPLY (
    SELECT TOP 1 Id, AfsRegNo, Status FROM dbo.CrmAfsRegistry
    WHERE BookingId = m.BookingId ORDER BY CreatedAt DESC
  ) areg
  OUTER APPLY (
    SELECT TOP 1 Id, DeedNo, ExecutedBy, RegistrationNo, LegalExecutiveId, SeniorApprovalStatus, SentToCustomerAt,
           CustomerApprovalStatus, DirectorApprovalStatus, StampDuty, RegistrationFee
    FROM dbo.CrmSalesDeed
    WHERE BookingId = m.BookingId ORDER BY CreatedAt DESC
  ) sd
  OUTER APPLY (
    SELECT TOP 1 Id, QPNo, Status FROM dbo.CrmQueryPayment
    WHERE BookingId = m.BookingId ORDER BY CreatedAt DESC
  ) qp
  OUTER APPLY (
    SELECT TOP 1 Id, RegNo, Status FROM dbo.CrmRegistry
    WHERE BookingId = m.BookingId ORDER BY CreatedAt DESC
  ) reg
  OUTER APPLY (
    SELECT TOP 1 Id, MutationNo, Status FROM dbo.CrmMutation
    WHERE BookingId = m.BookingId ORDER BY CreatedAt DESC
  ) mut
  ${bookingOcCcApplySql("b", "occc")}
  OUTER APPLY (
    SELECT TOP 1 Status, DocumentationCheck, QualityInspectionCheck, UtilityReadinessCheck FROM dbo.CrmPrePossession
    WHERE BookingId = m.BookingId ORDER BY CreatedAt DESC
  ) pp
  OUTER APPLY (
    SELECT TOP 1 Id, NoticeNo, Status, ResponseDeadline FROM dbo.CrmPossessionNotice
    WHERE BookingId = m.BookingId ORDER BY CreatedAt DESC
  ) pn
  OUTER APPLY (
    SELECT TOP 1 h.Id, h.Status,
      CASE WHEN h.Status IN ('Completed', 'Cancelled') THEN 0
           ELSE ISNULL((SELECT COUNT(*) FROM dbo.CrmSnagItem s WHERE s.HandoverId = h.Id AND s.Status IN ('Open', 'InProgress')), 0)
      END AS OpenSnagCount
    FROM dbo.CrmHandover h
    WHERE h.BookingId = m.BookingId ORDER BY CASE WHEN h.Status <> 'Cancelled' THEN 0 ELSE 1 END, h.CreatedAt DESC
  ) hov
  OUTER APPLY (
    SELECT TOP 1 Id, NocNo, Status FROM dbo.CrmNoc
    WHERE BookingId = m.BookingId AND NocType = 'Bank' ORDER BY CreatedAt DESC
  ) bankNoc
  OUTER APPLY (
    SELECT TOP 1 Id, NocNo, Status FROM dbo.CrmNoc
    WHERE BookingId = m.BookingId AND NocType = 'Organisation' ORDER BY CreatedAt DESC
  ) orgNoc
  OUTER APPLY (
    SELECT
      (SELECT TOP 1 l.SanctionStatus FROM dbo.CrmLoanDetail l
       WHERE l.BookingId = b.Id AND ISNULL(l.SanctionStatus, N'') <> N'Closed' ORDER BY l.Id DESC) AS SanctionStatus,
      (SELECT COUNT(*) FROM dbo.CrmLoanDetail l
       WHERE l.BookingId = b.Id AND ISNULL(l.SanctionStatus, N'') <> N'Closed') AS LoanCount
  ) loan
`;

// GET / — all legal milestone trackers
// ── The journey's steps: when each is done and when it is locked ─────────────
// The one place these rules live. The list works them out in SQL (so the gate counts, the "where they are" filter,
// the progress order and the paging run on the server, however many journeys there are), and every row carries the
// result as D_<step> / L_<step> (1 = done / locked), which the page draws from. Columns are LM_SELECT's (alias x).
const S = (col) => `ISNULL(x.${col}, '')`;
// Parentheses are essential when this CASE expression is compared or used in
// an IN predicate inside another CASE expression.
const NOC_STATUS = `(CASE WHEN x.NocResolvedType = 'Bank' THEN ${S("BankNocStatus")} ELSE ${S("OrgNocStatus")} END)`;
// The agreement phase: the agreement's own steps up to execution (services/crmWorkflowGuards.js, the one place they live,
// also read by the Agreement page); its registration is the AFS registration phase.
const AGREEMENT_STEPS = agreementStepConditions({
  legal: "x.AgrLegalExecutiveId", senior: "x.AgrSeniorStatus", sent: "x.AgrSentAt", customer: "x.AgrCustomerStatus",
  date: "x.AgrDate", status: "x.AgreementStatus", papersAsked: "x.AgrPapersAsked", papersIn: "x.AgrPapersIn",
});
const AGREEMENT_DONE = AGREEMENT_STEPS[AGREEMENT_STEPS.length - 1].done;
const AFS_REGISTERED = `${S("AgreementStatus")} = 'Registered'`;
const IS_PARKING_ONLY = `ISNULL(x.IsParkingOnly, 0) = 1`;
const IS_PLOT = `ISNULL(x.IsPlotBooking, 0) = 1`;
// Plots and ready / completed units are handed over without the possession-notice sequence or the readiness checklist;
// they still register the Agreement for Sale (Visit 1) like every unit and plot sale. The same test as
// getProjectSaleGate: a project with no type set is not "ready".
const DIRECT_HANDOVER = `((${IS_PLOT}) OR ${S("ProjectType")} = 'ReadyToMove' OR ${S("ProjectStatus")} = 'Completed')`;
const AFS_APPLICABLE = `(NOT (${IS_PARKING_ONLY}))`;
const POSSESSION_PREP_APPLICABLE = `(NOT (${IS_PARKING_ONLY}) AND NOT (${DIRECT_HANDOVER}))`;
const NOC_APPLICABLE = `(NOT (${IS_PARKING_ONLY}))`;
const OC_NEEDED = `(NOT (${IS_PARKING_ONLY}) AND NOT (${IS_PLOT}))`;
const LOAN_BLOCKED = `(${S("FinancingType")} = 'LoanFinanced' AND ISNULL(x.HasOutstandingDues, 0) = 1 AND ${S("LoanSanctionStatus")} NOT IN ('Sanctioned', 'Disbursed'))`;
const HANDOVER_DONE = `${S("HandoverStatus")} = 'Completed'`;
// Mirrors getProjectSaleGate + crmSalesDeed.js POST /: under-construction projects require Handover Completed before preparing Sale Deed.
const DEED_WAIT_FOR_HANDOVER = `(ISNULL(x.RequiresHandoverBeforeDeed, 0) = 1 AND NOT (${HANDOVER_DONE}))`;
// SQL Server CASE branches return scalar values, not predicate fragments.
// Express the conditional gate as boolean branches so it remains valid inside
// NOT(), AND(), and the generated step-flag CASE expressions.
const AGREEMENT_GATE = `(((${IS_PARKING_ONLY}) AND (${AGREEMENT_DONE})) OR (NOT (${IS_PARKING_ONLY}) AND (${AFS_REGISTERED})))`;
const LM_STAGES = [
  ...AGREEMENT_STEPS.map((st, i) => ({ key: st.key, phase: "agreement", applicable: "1 = 1", done: st.done, locked: i === 0 ? "1 = 0" : `NOT (${AGREEMENT_STEPS[i - 1].done})` })),
  { key: "afsQP", phase: "afsVisit1", applicable: AFS_APPLICABLE, done: `${S("AfsQPStatus")} = 'Confirmed' OR ${AFS_REGISTERED}`, locked: `NOT (${AGREEMENT_DONE})` },
  { key: "afsReg", phase: "afsVisit1", applicable: AFS_APPLICABLE, done: AFS_REGISTERED, locked: `NOT (${AGREEMENT_DONE}) OR (${S("AfsQPStatus")} <> 'Confirmed' AND NOT (${AFS_REGISTERED}))` },
  { key: "noc", phase: "noc", applicable: NOC_APPLICABLE, done: `${NOC_STATUS} = 'Issued'`, locked: `NOT (${AGREEMENT_GATE})` },
  // Project/block certificate: gated behind Visit 1 so Possession doesn't read "In progress" before Agreement is Registered (building sales only).
  { key: "ocCc", phase: "possession", applicable: OC_NEEDED, done: `ISNULL(x.OcCcReceived, 0) = 1`, locked: `NOT (${AGREEMENT_GATE})` },
  { key: "prePossession", phase: "possession", applicable: POSSESSION_PREP_APPLICABLE, done: `${S("PrePossessionStatus")} = 'Ready'`, locked: `NOT (${AFS_REGISTERED}) OR (${OC_NEEDED} AND ISNULL(x.OcCcReceived, 0) <> 1)` },
  { key: "possessionNotice", phase: "possession", applicable: POSSESSION_PREP_APPLICABLE, done: `${S("PossessionNoticeStatus")} = 'Acknowledged'`, locked: `NOT (${AFS_REGISTERED}) OR ${S("PrePossessionStatus")} <> 'Ready' OR (${OC_NEEDED} AND ISNULL(x.OcCcReceived, 0) <> 1)` },
  {
    key: "handover", phase: "possession", applicable: "1 = 1", done: HANDOVER_DONE,
    // Handover's exact backend gates (crmHandover.js POST /): Parking-Only unlocks right after Agreement Executed + Dues Clear + No pending NOC.
    locked: `CASE WHEN ${IS_PARKING_ONLY} THEN CASE WHEN (NOT (${AGREEMENT_DONE}) OR ISNULL(x.HasOutstandingDues, 0) = 1) THEN 1 ELSE 0 END WHEN ${DIRECT_HANDOVER} THEN CASE WHEN (NOT (${AFS_REGISTERED}) OR (${OC_NEEDED} AND ISNULL(x.OcCcReceived, 0) <> 1) OR ${NOC_STATUS} IN ('Pending', 'Approved') OR ISNULL(x.HasOutstandingDues, 0) = 1) THEN 1 ELSE 0 END ELSE CASE WHEN (NOT (${AFS_REGISTERED}) OR ${S("PrePossessionStatus")} <> 'Ready' OR ${S("PossessionNoticeStatus")} <> 'Acknowledged' OR ${NOC_STATUS} IN ('Pending', 'Approved') OR ISNULL(x.HasOutstandingDues, 0) = 1) THEN 1 ELSE 0 END END = 1`,
  },
  // Done once Director Approved; before creation enforces AFS Registered + Loan cleared + Handover (if Under-Construction). Skipped for Parking-Only.
  {
    key: "salesDeed", phase: "saleDeed", applicable: `NOT (${IS_PARKING_ONLY})`, done: `${S("DeedDirectorApprovalStatus")} = 'Approved'`,
    locked: `NOT (${AGREEMENT_GATE}) OR (x.SalesDeedId IS NULL AND (${LOAN_BLOCKED} OR ${DEED_WAIT_FOR_HANDOVER}))`,
  },
  // Visit 2 always waits for Visit 1 (AFS Registered) AND Director Approved Sale Deed. Skipped for Parking-Only.
  { key: "queryPayment", phase: "afsVisit2", applicable: `NOT (${IS_PARKING_ONLY})`, done: `${S("QueryPaymentStatus")} = 'Confirmed'`, locked: `NOT (${AGREEMENT_GATE}) OR x.SalesDeedId IS NULL OR ${S("DeedDirectorApprovalStatus")} <> 'Approved'` },
  { key: "registry", phase: "afsVisit2", applicable: `NOT (${IS_PARKING_ONLY})`, done: `${S("RegistryStatus")} = 'Completed'`, locked: `NOT (${AGREEMENT_GATE}) OR x.SalesDeedId IS NULL OR ${S("QueryPaymentStatus")} <> 'Confirmed'` },
  { key: "mutation", phase: "mutation", applicable: `NOT (${IS_PARKING_ONLY})`, done: `${S("MutationStatus")} = 'Approved'`, locked: `NOT (${AGREEMENT_GATE}) OR ${S("RegistryStatus")} <> 'Completed'` },
];
// Every phase after the agreement opens once the agreement is executed (this page's display only: the pages that own
// each step keep their own checks).
const LM_PHASES = ["agreement", "afsVisit1", "noc", "possession", "saleDeed", "afsVisit2", "mutation"];
const flag = (cond) => `CAST(CASE WHEN ${cond} THEN 1 ELSE 0 END AS INT)`;
const phaseStages = (p) => LM_STAGES.filter((s) => s.phase === p);
/** LM_SELECT (with its WHERE) wrapped so each row also carries every step's flags, each phase's state
 *  (P_<phase>: 2 done, 1 workable now, 0 waiting) and DoneCount; the result's alias is y. */
function withJourneyFlags(innerSql) {
  const stepFlags = LM_STAGES.map((s) => `${flag(s.done)} AS D_${s.key}, ${flag(`NOT (${s.done}) AND (${s.locked})`)} AS L_${s.key}, ${flag(s.applicable)} AS A_${s.key}`).join(",\n      ");
  const phaseCols = LM_PHASES.map((p) => {
    const st = phaseStages(p);
    const allDone = st.map((s) => `(f.A_${s.key} = 0 OR f.D_${s.key} = 1)`).join(" AND ");
    const anyOpen = st.map((s) => `(f.A_${s.key} = 1 AND f.D_${s.key} = 0 AND f.L_${s.key} = 0)`).join(" OR ");
    return `CASE WHEN ${allDone} THEN 2 WHEN ${anyOpen} THEN 1 ELSE 0 END AS P_${p}`;
  }).join(",\n      ");
  const doneCount = LM_STAGES.map((s) => `CASE WHEN f.A_${s.key} = 0 OR f.D_${s.key} = 1 THEN 1 ELSE 0 END`).join(" + ");
  const applicableDoneCount = LM_STAGES.map((s) => `CASE WHEN f.A_${s.key} = 1 AND f.D_${s.key} = 1 THEN 1 ELSE 0 END`).join(" + ");
  const applicableStepCount = LM_STAGES.map((s) => `f.A_${s.key}`).join(" + ");
  return `
    SELECT f.*,
      CASE WHEN ISNULL(f.IsParkingOnly, 0) = 1 THEN 'ParkingOnly'
           WHEN ISNULL(f.IsPlotBooking, 0) = 1 THEN 'Plot'
           WHEN ISNULL(f.ProjectType, '') = 'ReadyToMove' OR ISNULL(f.ProjectStatus, '') = 'Completed' THEN 'ReadyToMove'
           ELSE 'UnderConstruction' END AS LegalTrack,
      ${phaseCols},
      (${applicableDoneCount}) AS DoneCount, (${applicableStepCount}) AS StepCount,
      (${applicableDoneCount}) AS ApplicableDoneCount,
      (${applicableStepCount}) AS ApplicableStepCount
    FROM (
      SELECT x.*,
      ${stepFlags}
      FROM (${innerSql}) x
    ) f`;
}
// The list's "where they are" filter and its orders (y = withJourneyFlags' result).
const LM_FOCUS = {
  all: "1 = 1",
  complete: `y.DoneCount = y.StepCount`,
  ...Object.fromEntries(LM_PHASES.map((p) => [p, `y.P_${p} = 1`])),
};
const LM_ORDER = {
  least: "CAST(y.DoneCount AS FLOAT) / y.StepCount ASC, y.CreatedAt ASC",
  most: "CAST(y.DoneCount AS FLOAT) / y.StepCount DESC, y.CreatedAt DESC",
  name: "y.ApplicantName ASC",
  newest: "y.CreatedAt DESC",
};

router.get("/", requirePageRight("crm-legal-milestones", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { search } = req.query;
    const companyId = req.query.companyId ? parseInt(req.query.companyId, 10) : null;
    const projectId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
    const blockId = req.query.blockId ? parseInt(req.query.blockId, 10) : null;
    // Rows and total share one set of inputs and conditions (the total used to repeat the filters without the project
    // scope, so a restricted user's pages didn't add up).
    const req0 = pool.request();
    const countReq = pool.request();
    const bind = (name, type, value) => { req0.input(name, type, value); countReq.input(name, type, value); };
    const conds = [];
    if (companyId) { bind("companyId", sql.Int, companyId); conds.push("b.CompanyId = @companyId"); }
    if (projectId) { bind("projectId", sql.Int, projectId); conds.push("b.ProjectId = @projectId"); }
    if (req.projectScope) conds.push(require("../services/projectScope").projectPredicate(req.projectScope, "b.ProjectId", "").trim());
    if (blockId) { bind("blockId", sql.Int, blockId); conds.push("b.BlockId = @blockId"); }
    if (search) {
      bind("search", sql.NVarChar(200), `%${search}%`);
      conds.push("(a.ApplicantName LIKE @search OR b.BookingNo LIKE @search)");
    }
    const where = conds.length ? "WHERE " + conds.join(" AND ") : "";
    // um is now joined directly inside LM_SELECT itself (needed there for
    // block-level OC/CC resolution) — this alias just keeps the name used
    // by the WHERE clause below meaningful, no second join needed.
    const SELECT_WITH_BLOCK = LM_SELECT;

    if (!req.query.page) {
      // Every journey (the export), each with its steps' flags like a page of them.
      const result = await req0.query(`SELECT y.* FROM (${withJourneyFlags(`${SELECT_WITH_BLOCK} ${where}`)}) y ORDER BY y.CreatedAt DESC`);
      return res.json(result.recordset);
    }

    // A page of journeys, each with its steps' flags and phases, filtered to where they are and in the asked order;
    // and the summary across every journey under the search and filters (the gates, the counts for each tab).
    const { page, pageSize, offset } = applyPagination(req);
    const focus = Object.hasOwn(LM_FOCUS, req.query.focus) ? req.query.focus : "all";
    const order = Object.hasOwn(LM_ORDER, req.query.order) ? req.query.order : "least";
    const FLAGGED = withJourneyFlags(`${SELECT_WITH_BLOCK} ${where}`);
    req0.input("offset", sql.Int, offset);
    req0.input("pageSize", sql.Int, pageSize);
    const phaseSums = LM_PHASES.map((ph) => `SUM(CASE WHEN y.P_${ph} = 2 THEN 1 ELSE 0 END) AS G_${ph}, SUM(CASE WHEN y.P_${ph} = 1 THEN 1 ELSE 0 END) AS O_${ph}`).join(", ");
    const [result, summaryResult] = await Promise.all([
      req0.query(`SELECT y.* FROM (${FLAGGED}) y WHERE ${LM_FOCUS[focus]} ORDER BY ${LM_ORDER[order]}, y.Id DESC OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`),
      countReq.query(`
        SELECT COUNT(*) AS Total,
               SUM(CASE WHEN y.DoneCount = y.StepCount THEN 1 ELSE 0 END) AS Complete,
               AVG(CAST(y.DoneCount AS FLOAT) / y.StepCount) AS AvgProgress,
               ${phaseSums}
        FROM (${FLAGGED}) y`),
    ]);
    const sm = summaryResult.recordset[0] || {};
    const summary = {
      total: sm.Total || 0, complete: sm.Complete || 0,
      avgProgress: Math.round((sm.AvgProgress || 0) * 100),
      gates: Object.fromEntries(LM_PHASES.map((ph) => [ph, sm[`G_${ph}`] || 0])),
      atPhase: Object.fromEntries(LM_PHASES.map((ph) => [ph, sm[`O_${ph}`] || 0])),
    };
    const total = focus === "all" ? summary.total : focus === "complete" ? summary.complete : summary.atPhase[focus];
    res.json({ rows: result.recordset, total, page, pageSize, summary, phases: LM_PHASES });
  } catch (e) {
    console.error("[crm-legal-milestones] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /eligible-bookings — bookings the "Start Workflow" dialog should offer.
// Mirrors the real POST / gate exactly (requireApprovedBooking + an Agreement
// on file + no tracker yet) so the dialog never lists a booking that then
// fails on submit. A plain "all bookings minus already-tracked" client-side
// filter drifted out of sync with the real gate — Expired/Cancelled/
// not-yet-approved bookings, or ones with no Agreement yet, kept showing up
// and 400ing on click.
router.get("/eligible-bookings", requirePageRight("crm-legal-milestones", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT b.Id, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName, CAST(ISNULL(b.IsParkingOnly, 0) AS BIT) AS IsParkingOnly
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
      JOIN dbo.CrmAgreement agr ON agr.BookingId = b.Id AND agr.Status <> 'Cancelled'
      WHERE b.Status = 'Approved'
        AND b.IsActive = 1
        AND (b.IsFrozen = 0 OR (b.FreezeExpiresAt IS NOT NULL AND b.FreezeExpiresAt < SYSDATETIME()))
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmLegalMilestone WHERE BookingId = b.Id)
      ORDER BY b.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-legal-milestones] GET /eligible-bookings error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /booking/:bookingId
router.get("/booking/:bookingId", requirePageRight("crm-legal-milestones", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().input("bid", sql.Int, parseInt(req.params.bookingId))
      .query(`SELECT y.* FROM (${withJourneyFlags(`${LM_SELECT} WHERE m.BookingId = @bid`)}) y`);
    res.json(result.recordset[0] || null);
  } catch (e) {
    console.error("[crm-legal-milestones] GET /booking/:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST / — start the legal workflow for a booking. Its own steps
// (Drafting, DocShared, MutualAgreement, FinalExecution...) are literally
// about the agreement itself, so it can't exist before agreement
// preparation has actually started — the one structural fact we can assert
// without guessing at which exact CrmAgreement.Status this internal legal
// team process is supposed to align with.
router.post("/", requirePageRight("crm-legal-milestones", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    if (!b.BookingId) return res.status(400).json({ error: "BookingId is required" });
    const bookingId = parseInt(b.BookingId);

    const activeErr = await requireApprovedBooking(pool, bookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    const agr = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT Id FROM dbo.CrmAgreement WHERE BookingId = @bid AND Status <> 'Cancelled'");
    if (!agr.recordset.length) {
      return res.status(400).json({ error: "Legal milestone tracking requires an agreement to exist for this booking first" });
    }

    const milestoneNo = "LGL-" + Date.now().toString(36).toUpperCase().slice(-7);

    const result = await pool.request()
      .input("no",  sql.NVarChar(30), milestoneNo)
      .input("bid", sql.Int,          parseInt(b.BookingId))
      .input("cb",  sql.Int,          actorId(req))
      .query(`
        INSERT INTO dbo.CrmLegalMilestone (MilestoneNo, BookingId, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@no, @bid, @cb, SYSDATETIME())
      `);
    res.status(201).json({ success: true, id: result.recordset[0].Id, MilestoneNo: milestoneNo });
  } catch (e) {
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique"))
      return res.status(409).json({ error: "Legal workflow already started for this booking" });
    console.error("[crm-legal-milestones] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/:step — update a single step (Due/Done/Status/Notes), advances CurrentStep
router.put("/:id/:step", requirePageRight("crm-legal-milestones", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const step = req.params.step;
    if (!STEPS.includes(step)) return res.status(400).json({ error: `Invalid step. Must be one of: ${STEPS.join(", ")}` });
    const b = req.body;

    const cur = await pool.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmLegalMilestone WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Legal milestone tracker not found" });
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    if (b.Status && !MANUAL_STEPS.has(step)) {
      return res.status(400).json({ error: `${step} is auto-synced from the Agreement workflow and can't be marked manually.` });
    }

    const result = await pool.request()
      .input("id",   sql.Int,  id)
      .input("due",  sql.Date, b.Due  || null)
      .input("done", sql.Date, b.Done || null)
      .input("st",   sql.NVarChar(30), b.Status || null)
      .input("note", sql.NVarChar(sql.MAX), b.Notes || null)
      .input("noteSet", sql.Bit, "Notes" in b ? 1 : 0)
      .input("ub",   sql.Int,  actorId(req))
      .query(`
        UPDATE dbo.CrmLegalMilestone SET
          ${step}Due    = ISNULL(@due, ${step}Due),
          ${step}Done   = ISNULL(@done, ${step}Done),
          ${step}Status = ISNULL(@st, ${step}Status),
          ${step}Notes  = CASE WHEN @noteSet = 1 THEN @note ELSE ${step}Notes END,
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);
    if (!result.rowsAffected[0]) return res.status(404).json({ error: "Legal milestone tracker not found" });
    await recomputeLegalMilestoneCurrentStep(pool, id);
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-legal-milestones] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
// The journey with every step's flags (D_/L_), each phase's state (P_<phase>: 2 done, 1 open, 0 waiting) and DoneCount /
// StepCount, for other screens that show a booking's legal progress (the report, Customer 360): one set of rules.
module.exports.journeySql = (where = "") => withJourneyFlags(`${LM_SELECT} ${where}`);
module.exports.LM_PHASES = LM_PHASES;
