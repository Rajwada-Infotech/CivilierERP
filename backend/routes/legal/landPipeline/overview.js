"use strict";

const { usersHaveWhatsApp } = require("../../../services/usersWhatsApp");
const { pageable } = require("../paging");
const projectGuard = require("../projectGuard");
const { getPool, sql } = require("../../../db");
const { requirePageRight } = require("../../../middleware/requirePageRight");
const { writeAudit } = require("../legalAudit");
const { DUE_DILIGENCE_CHECKS } = require("../masterConfig");
const express = require("express");
const { LAND_PAGE, LIVE_PHASE, DONE, STATUSES, HOLD_CATEGORIES, idParam, text, requireApprove, loadLand, gates, loadSteps, syncWorkflowStatus, moveStep, deedReady } = require("./shared");

// Dashboard counters, project mapping, pending queue, the land overview and its steps, hold / resume, audit, due diligence, finance.
const router = express.Router();
router.param("id", projectGuard.landParam("auto"));

// ── Routes ────────────────────────────────────────────────────────────────────────────────────────
/** Legal dashboard counters along the whole flow (each part only once its migration has run). */
async function pipelineCounters(pool, sc = (x) => x) {
  const has = (await pool.request().query(`SELECT OBJECT_ID('dbo.LegalDiligenceArea','U') AS dd, OBJECT_ID('dbo.LegalPropertyRestriction','U') AS pr,
    OBJECT_ID('dbo.LegalPostRegTask','U') AS pt, COL_LENGTH('dbo.LegalLand','DeedTargetDate') AS dt`)).recordset[0];
  const PRE = "l.IsActive = 1 AND ISNULL(l.IsCancelled, 0) = 0 AND ISNULL(l.WorkflowStatus, N'') NOT IN (N'Deed Process', N'Deed Completed', N'Deed Registration', N'Registered')";
  const area = (a) => `(SELECT COUNT(*) FROM dbo.LegalLand l WHERE ${PRE} AND NOT EXISTS (SELECT 1 FROM dbo.LegalDiligenceArea x WHERE x.LandId = l.LandId AND x.Area = N'${a}' AND x.Status IN (N'Verified', N'Not Applicable')))`;
  const parts = [
    "(SELECT COUNT(*) FROM dbo.LegalLandEnquiry WHERE IsActive = 1) AS enquiries",
    `(SELECT COUNT(*) FROM dbo.LegalLand l WHERE ${PRE}) AS pendingFinal`,
    "(SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1 AND WorkflowStatus = N'Deed Process' AND ISNULL(L1Status, N'Pending') <> N'Approved') AS pendingL1",
    "(SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1 AND WorkflowStatus = N'Deed Registration') AS pendingRegistration",
    "(SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1 AND WorkflowStatus = N'Registered') AS registered",
  ];
  if (has.dt) parts.push("(SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1 AND WorkflowStatus = N'Deed Process' AND DeedTargetDate < CAST(GETDATE() AS DATE)) AS deedOverdue");
  // Deed Registration lands with an instalment past its due date and not covered by the payments made (migration 666).
  if ((await pool.request().query("SELECT OBJECT_ID('dbo.LegalPaymentSchedule','U') AS t")).recordset[0].t) parts.push(
    `(SELECT COUNT(DISTINCT s.LandId) FROM dbo.LegalPaymentSchedule s JOIN dbo.LegalLand l ON l.LandId = s.LandId AND l.IsActive = 1 AND l.WorkflowStatus = N'Deed Registration'
      WHERE s.DueDate < CAST(GETDATE() AS DATE)
        AND (SELECT SUM(s2.Amount) FROM dbo.LegalPaymentSchedule s2 WHERE s2.LandId = s.LandId AND s2.DueDate <= s.DueDate)
          > ISNULL((SELECT SUM(CASE WHEN tt.Name = N'Refund' THEN -p.Amount WHEN tt.Name IN (N'Sale Receipt', N'Expense') THEN 0 ELSE p.Amount END) FROM dbo.LegalPayment p
                    LEFT JOIN dbo.LegalLookupValue tt ON tt.LookupId = p.TxnTypeId WHERE p.LandId = s.LandId AND p.IsActive = 1), 0)) AS paymentOverdue`);
  if ((await pool.request().query("SELECT OBJECT_ID('dbo.LegalEnquiryOfficeSearch','U') AS t")).recordset[0].t) parts.push(
    "(SELECT COUNT(DISTINCT o.EnquiryId) FROM dbo.LegalEnquiryOfficeSearch o JOIN dbo.LegalLandEnquiry e ON e.EnquiryId = o.EnquiryId WHERE e.IsActive = 1 AND e.LandId IS NULL AND e.EnquiryStatus <> N'Rejected' AND o.Status = N'Pending') AS pendingDeedSearch",
    "(SELECT COUNT(*) FROM dbo.LegalEnquiryOfficeSearch o JOIN dbo.LegalLandEnquiry e ON e.EnquiryId = o.EnquiryId WHERE e.IsActive = 1 AND e.LandId IS NULL AND e.EnquiryStatus <> N'Rejected' AND o.Status = N'Pending' AND o.DueDate < CAST(GETDATE() AS DATE)) AS deedSearchOverdue");
  if (has.dd) parts.push(
    `${area("ownership")} AS pendingOwnership`,
    `(SELECT COUNT(*) FROM dbo.LegalLand l WHERE ${PRE} AND (SELECT COUNT(*) FROM dbo.LegalDiligenceArea x WHERE x.LandId = l.LandId AND x.Status IN (N'Verified', N'Not Applicable')) < 4) AS pendingDiligence`,
    `(SELECT COUNT(*) FROM dbo.LegalLand l WHERE ${PRE} AND EXISTS (SELECT 1 FROM dbo.LegalInheritance i WHERE i.LandId = l.LandId AND i.IsActive = 1)
        AND NOT EXISTS (SELECT 1 FROM dbo.LegalDiligenceArea x WHERE x.LandId = l.LandId AND x.Area = N'inheritance' AND x.Status IN (N'Verified', N'Not Applicable'))) AS pendingInheritance`,
    `(SELECT COUNT(*) FROM dbo.LegalLand l WHERE l.IsActive = 1 AND (SELECT TOP 1 v.Status FROM dbo.LegalReview v WHERE v.LandId = l.LandId ORDER BY v.CreatedAt DESC, v.ReviewId DESC)
        IN (N'Pending', N'Under Review', N'Additional Information Required')) AS pendingReview`,
    `(SELECT COUNT(*) FROM dbo.LegalLand l WHERE l.IsActive = 1 AND (SELECT TOP 1 r.RiskLevel FROM dbo.LegalRiskAssessment r WHERE r.LandId = l.LandId ORDER BY r.AssessedAt DESC, r.RiskId DESC) IN (N'High', N'Critical')) AS highRisk`);
  if (has.pr) parts.push(`(SELECT COUNT(DISTINCT p.LandId) FROM dbo.LegalPropertyRestriction p JOIN dbo.LegalLand l ON l.LandId = p.LandId AND l.IsActive = 1
        WHERE p.IsActive = 1 AND (p.Status = N'Transfer prohibited' OR (p.Status = N'Pending' AND p.PermissionRequired <> N'No'))) AS restricted`);
  if (has.pt) parts.push(`(SELECT COUNT(*) FROM dbo.LegalPostRegTask t JOIN dbo.LegalLand l ON l.LandId = t.LandId AND l.IsActive = 1
        WHERE t.Task = N'Mutation application' AND t.Status <> N'Completed') AS pendingMutation`);
  return (await pool.request().query(sc(`SELECT ${parts.join(",\n")}`))).recordset[0];
}

router.get("/stats", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  // The dashboard follows the project picked at the top (?project=) and the user's own project access.
  const sc = (text) => projectGuard.scopeSqlText(text, String(req.query.project ?? "all"), req.legalScope);
  try {
    const r = await getPool().request().query(sc(`
      SELECT
        (SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1) AS totalLands,
        (SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1 AND ISNULL(VerificationStatus, 'Draft') = 'Draft') AS pendingVerificationLands,
        (SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1 AND L1Status = 'Pending') AS l1PendingLands,
        (SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1 AND L2Status = 'Pending') AS l2PendingLands,
        (SELECT COUNT(*) FROM dbo.LegalLandEnquiry WHERE IsActive = 1 AND EnquiryStatus IN ('New', 'Under Review', 'Interested', 'On Hold')) AS activeEnquiries,
        (SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1 AND EntryType = N'New Acquisition' AND IsOnHold = 0 AND ISNULL(WorkflowStatus, '') <> 'Completed') AS inProgress,
        (SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1 AND IsOnHold = 1) AS onHold,
        (SELECT COUNT(DISTINCT LandId) FROM dbo.LegalWorkflowStepState WHERE Status = 'Pending Verification') AS pendingVerification,
        (SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1 AND EntryType = N'New Acquisition' AND WorkflowStatus = 'Completed') AS completed,
        (SELECT COUNT(*) FROM dbo.LegalLand WHERE IsActive = 1 AND EntryType = N'Existing / Backlog') AS backlogLands,
        (SELECT COUNT(*) FROM dbo.LegalLandTransaction WHERE IsActive = 1 AND TxnType = N'Sale') AS sales,
        (SELECT COUNT(*) FROM dbo.LegalLand WHERE LandStatus IN (N'Disposed / Transferred', N'Inactive') OR IsActive = 0) AS disposed,
        (SELECT COUNT(*) FROM dbo.LegalLandRsRecord WHERE IsActive = 1) AS rsRecords,
        (SELECT COUNT(*) FROM dbo.LegalLandLrRecord WHERE IsActive = 1) AS lrRecords;
      SELECT TOP 8 l.LandId, l.LandCode, l.LandName, l.WorkflowStatus, l.IsOnHold, m.MouzaName, m.JLNo, l.CreatedAt
      FROM dbo.LegalLand l LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId
      WHERE l.IsActive = 1 ORDER BY ISNULL(l.UpdatedAt, l.CreatedAt) DESC;
      -- Waiting for a reviewer: every record whose verification / approval is still open.
      SELECT x.Kind, COUNT(*) AS N FROM (
        SELECT N'Ownership records' AS Kind FROM dbo.LegalOwnershipRecord WHERE IsActive = 1 AND VerificationStatus = N'Pending'
        UNION ALL SELECT N'Ownership transfers' FROM dbo.LegalOwnershipEvent WHERE IsActive = 1 AND VerificationStatus = N'Pending'
        UNION ALL SELECT N'Documents' FROM dbo.LegalLandDocument d JOIN dbo.LegalLandDocumentVersion v ON v.DocumentId = d.DocumentId AND v.VersionNo = d.CurrentVersionNo WHERE d.IsActive = 1 AND v.ReviewStatus = N'Pending'
        UNION ALL SELECT N'Legal opinions' FROM dbo.LegalOpinion WHERE IsActive = 1 AND OpinionStatus = N'Under Review'
        UNION ALL SELECT N'Payments' FROM dbo.LegalPayment WHERE IsActive = 1 AND VerificationStatus = N'Pending'
        UNION ALL SELECT N'Legal records' FROM dbo.LegalLandLegalRecord WHERE IsActive = 1 AND VerificationStatus = N'Pending'
        UNION ALL SELECT N'Land tax receipts' FROM dbo.LegalLandTax WHERE IsActive = 1 AND VerificationStatus = N'Pending'
      ) x GROUP BY x.Kind ORDER BY N DESC;
      -- Land waiting for its record approval (Data Verification → Approval), oldest first.
      SELECT TOP 8 l.LandId, l.LandCode, l.LandName, l.WorkflowStatus,
             CASE WHEN ISNULL(l.VerificationStatus, N'Draft') = N'Verified' THEN N'Approval'
                  ELSE N'Data Verification' END AS Stage,
             ISNULL(l.UpdatedAt, l.CreatedAt) AS Since
      FROM dbo.LegalLand l
      WHERE l.IsActive = 1 AND ISNULL(l.L2Status, N'Pending') NOT IN (N'Approved', N'Rejected')
      ORDER BY ISNULL(l.UpdatedAt, l.CreatedAt);
      SELECT TOP 6 p.PaymentDate, p.Amount, p.TransactionRef, l.LandId, l.LandCode, l.LandName
      FROM dbo.LegalPayment p JOIN dbo.LegalLand l ON l.LandId = p.LandId WHERE p.IsActive = 1 AND p.VerificationStatus <> N'Verified' ORDER BY p.PaymentDate;
      SELECT TOP 6 c.CaseNumber, c.CourtName, c.NextHearingDate, s.Name AS Status, l.LandId, l.LandCode
      FROM dbo.LegalCase c JOIN dbo.LegalLand l ON l.LandId = c.LandId LEFT JOIN dbo.LegalLookupValue s ON s.LookupId = c.LegalStatusId
      WHERE c.IsActive = 1 AND s.Name IN (N'Open', N'Pending', N'Appealed') ORDER BY c.NextHearingDate;
      SELECT TOP 6 e.EventDate, ISNULL(e.PreviousOwnerName, N'—') AS FromName, e.NewOwnerName AS ToName, t.Name AS TransferType, l.LandId, l.LandCode
      FROM dbo.LegalOwnershipEvent e JOIN dbo.LegalLand l ON l.LandId = e.LandId LEFT JOIN dbo.LegalLookupValue t ON t.LookupId = e.TransferTypeId
      WHERE e.IsActive = 1 ORDER BY e.EventDate DESC, e.EventId DESC;
      SELECT
        (SELECT COUNT(DISTINCT d.LandId) FROM dbo.LegalLandDeed d WHERE d.IsActive = 1 AND d.RegistrationStatus NOT IN (N'Successfully Registered', N'Registered Deed Awaiting', N'Completed')) AS pendingRegistration,
        (SELECT COUNT(*) FROM dbo.LegalRegisteredDeed rd WHERE rd.IsActive = 1 AND NOT EXISTS (SELECT 1 FROM dbo.LegalMutation m WHERE m.RegisteredDeedId = rd.RegisteredId AND m.Kind = N'Mutation' AND m.ApplicationStatus = N'Approved')) AS mutationPending;
      SELECT l.LandId, l.LandCode, l.LandName, l.EntryType, l.LandStatus, l.PossessionStatus, l.WorkflowStatus, l.IsOnHold,
             CAST(l.Area AS FLOAT) AS Area, u.UnitName, d.DistrictName, m.MouzaName, m.JLNo,
             ISNULL(l.VerificationStatus, N'Draft') AS VerificationStatus,
             ISNULL(l.L1Status, N'Pending') AS L1Status,
             ISNULL(l.L2Status, N'Pending') AS L2Status,
             l.CreatedAt, ISNULL(l.UpdatedAt, l.CreatedAt) AS LastUpdated
      FROM dbo.LegalLand l
      LEFT JOIN dbo.LegalDistrict d ON d.DistrictId = l.DistrictId
      LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId
      LEFT JOIN dbo.LegalAreaUnit u ON u.AreaUnitId = l.AreaUnitId
      WHERE l.IsActive = 1
      ORDER BY l.LandId DESC;`));
    const [counts, recent, approvals, awaitingApproval, payments, cases, transfers, more, allLands] = r.recordsets;
    // Deed Process: lands whose timeline has passed (highlighted on the dashboard).
    let deedOverdue = [];
    if (await deedReady(getPool())) {
      deedOverdue = (await getPool().request().query(sc(`
        SELECT LandId, LandCode, LandName, CONVERT(char(10), DeedTargetDate, 23) AS DeedTargetDate, DATEDIFF(day, DeedTargetDate, CAST(GETDATE() AS DATE)) AS DaysOver
        FROM dbo.LegalLand WHERE IsActive = 1 AND WorkflowStatus = N'Deed Process' AND DeedTargetDate < CAST(GETDATE() AS DATE)
        ORDER BY DeedTargetDate`))).recordset;
    }
    res.json({ ...counts[0], ...more[0], recent, approvals, awaitingApproval, payments, cases, transfers, allLands, deedOverdue, pipeline: await pipelineCounters(getPool(), sc) });
  } catch (err) {
    console.error("[legal-land] stats:", err.message);
    res.status(500).json({ error: "Couldn't load land statistics" });
  }
});

// GET /api/legal/land/project-map: every company land with the project it serves. Complete = fully approved (L2);
// everything else is under process. Cancelled lands are left out; sold / transferred ones are marked.
router.get("/project-map", requirePageRight(LAND_PAGE, "view"), pageable("lands", { kinds: { unmapped: (l) => !l.ProjectId } }), async (_req, res) => {
  try {
    const pool = getPool();
    const lands = (await pool.request().query(`
      SELECT l.LandId, l.LandCode, l.LandName, l.ProjectId, p.name AS ProjectName, m.MouzaName, d.DistrictName,
             (SELECT TOP 1 e.EnquiryNo FROM dbo.LegalLandEnquiry e WHERE e.LandId = l.LandId) AS EnquiryNo,
             CAST(l.Area AS DECIMAL(18,4)) AS Area, u.UnitName, l.EntryType, l.LandStatus, l.WorkflowStatus,
             l.VerificationStatus, l.L1Status, l.L2Status, l.IsOnHold,
             CAST(1 AS BIT) AS IsComplete,
             (SELECT COUNT(*) FROM dbo.LegalLandDocument x WHERE x.LandId = l.LandId AND x.IsActive = 1) AS Documents,
             (SELECT STRING_AGG(r.OwnerName, ', ') FROM dbo.LegalOwnershipRecord r WHERE r.LandId = l.LandId AND r.IsActive = 1 AND r.ValidTo IS NULL) AS CurrentOwners
      FROM dbo.LegalLand l
      LEFT JOIN dbo.enterprise p ON p.id = l.ProjectId
      LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId LEFT JOIN dbo.LegalDistrict d ON d.DistrictId = l.DistrictId
      LEFT JOIN dbo.LegalAreaUnit u ON u.AreaUnitId = l.AreaUnitId
      -- Only land whose deed is registered (Deed Registration → Submit) shows in Land & Projects.
      WHERE l.IsActive = 1 AND ISNULL(l.IsCancelled, 0) = 0 AND l.WorkflowStatus = N'Registered'
      ORDER BY p.name, l.LandCode`)).recordset;
    const projects = (await pool.request().query("SELECT id, name FROM dbo.enterprise WHERE business_type = 'P' ORDER BY name")).recordset;
    res.json({ lands, projects });
  } catch (err) {
    console.error("[legal-land] project-map:", err.message);
    res.status(500).json({ error: "Couldn't load the land-project map" });
  }
});

// PUT /api/legal/land/:id/project { projectId | null }: put a land under a project, or take it off.
router.put("/:id/project", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const projectId = req.body?.projectId ? parseInt(req.body.projectId, 10) : null;
  if (!id) return res.status(400).json({ error: "Invalid land" });
  try {
    const pool = getPool();
    if (projectId) {
      const ok = await pool.request().input("p", sql.Int, projectId).query("SELECT 1 AS x FROM dbo.enterprise WHERE id = @p AND business_type = 'P'");
      if (!ok.recordset.length) return res.status(400).json({ error: "Project not found" });
    }
    const old = (await pool.request().input("id", sql.Int, id).query(`SELECT ProjectId, L2Status, WorkflowStatus,
        (SELECT TOP 1 e.EnquiryNo FROM dbo.LegalLandEnquiry e WHERE e.LandId = l.LandId AND e.ProjectId IS NOT NULL) AS EnquiryNo
      FROM dbo.LegalLand l WHERE LandId = @id AND IsActive = 1`)).recordset[0];
    if (!old) return res.status(404).json({ error: "Land not found" });
    // Land from an enquiry takes the enquiry's project; change it on the enquiry's project, not here.
    if (old.EnquiryNo) return res.status(409).json({ error: `This land's project comes from enquiry ${old.EnquiryNo}` });
    // Only fully approved land (L2) goes under a project; taking a land off its project is always allowed.
    if (projectId && old.WorkflowStatus !== "Registered") return res.status(400).json({ error: "Only land with a registered deed can be mapped to a project" });
    await pool.request().input("id", sql.Int, id).input("p", sql.Int, projectId).input("u", sql.Int, req.user?.userId || null)
      .query("UPDATE dbo.LegalLand SET ProjectId = @p, UpdatedAt = SYSUTCDATETIME(), UpdatedBy = @u WHERE LandId = @id");
    await writeAudit(pool, req, { action: projectId ? "Land mapped to project" : "Land removed from project", entityType: "Land Property", entityId: id, landId: id, oldValue: { projectId: old.ProjectId }, newValue: { projectId } });
    res.json({ ok: true });
  } catch (err) {
    console.error("[legal-land] set project:", err.message);
    res.status(500).json({ error: "Couldn't change the land's project" });
  }
});

// GET /api/legal/land/pending-queue: All land records waiting for Verification or L1/L2 Approval
router.get("/pending-queue", requirePageRight(LAND_PAGE, "view"), pageable(null, { kinds: { verify: (r) => r.Stage === "Verification Pending" } }), async (_req, res) => {
  try {
    const r = await getPool().request().query(`
      SELECT l.LandId, l.LandCode, l.LandName, l.ProjectId, l.EntryType, l.LandStatus,
             ISNULL(l.VerificationStatus, N'Draft') AS VerificationStatus,
             ISNULL(l.L1Status, N'Pending') AS L1Status,
             ISNULL(l.L2Status, N'Pending') AS L2Status,
             l.WorkflowStatus,
             CAST(l.Area AS FLOAT) AS Area, u.UnitName, d.DistrictName, m.MouzaName, m.JLNo,
             N'Final Verification Pending' AS Stage,
             DATEDIFF(day, ISNULL(l.UpdatedAt, l.CreatedAt), SYSUTCDATETIME()) AS WaitingDays,
             l.CreatedAt, ISNULL(l.UpdatedAt, l.CreatedAt) AS LastUpdated,
             (SELECT name FROM dbo.users WHERE id = l.CreatedBy) AS CreatedByName
      FROM dbo.LegalLand l
      LEFT JOIN dbo.LegalDistrict d ON d.DistrictId = l.DistrictId
      LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId
      LEFT JOIN dbo.LegalAreaUnit u ON u.AreaUnitId = l.AreaUnitId
      WHERE l.IsActive = 1
        AND ISNULL(l.WorkflowStatus, N'') NOT IN (N'Deed Process', N'Deed Completed', N'Deed Registration', N'Registered') AND ISNULL(l.IsCancelled, 0) = 0
      ORDER BY l.UpdatedAt DESC, l.LandId DESC;
    `);
    res.json(r.recordset);
  } catch (err) {
    console.error("[legal-land] pending-queue error:", err.message);
    res.status(500).json({ error: "Couldn't load land approval queue" });
  }
});

// The land's profile overview: identity, current owners and the counts of what is recorded against it.
router.get("/:id/overview", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid land" });
  try {
    const withWa = await usersHaveWhatsApp(getPool());
    const r = await getPool().request().input("Id", sql.Int, id).query(`
      SELECT l.LandId, l.LandCode, l.LandName, l.EntryType, l.LandStatus, l.PossessionStatus, l.WorkflowStatus, l.IsOnHold, l.IsActive,
             l.Area, u.UnitName, l.LocationAddress, l.AcquisitionDate, l.AcquisitionDateApprox, l.AcquisitionType,
             l.RsDagNo, l.LrDagNo, l.RsKhatianNo, l.LrKhatianNo,
             l.NorthBoundary, l.SouthBoundary, l.EastBoundary, l.WestBoundary, l.GpsLatitude, l.GpsLongitude, l.Remarks,
             ISNULL(l.VerificationStatus, N'Draft') AS VerificationStatus,
             ISNULL(l.L1Status, N'Pending') AS L1Status, l.L1ReviewedAt, l.L1Remarks,
             (SELECT name FROM dbo.users WHERE id = l.L1ReviewerId) AS L1ReviewerName,
             ISNULL(l.L2Status, N'Pending') AS L2Status, l.L2ApprovedAt, l.L2Remarks,
             (SELECT name FROM dbo.users WHERE id = l.L2ApproverId) AS L2ApproverName,
             sd.SubDivisionName, b.BlockName, lt.LandTypeName,
             d.DistrictName, m.MouzaName, m.JLNo, l.CreatedAt, ISNULL(l.UpdatedAt, l.CreatedAt) AS LastUpdated,
             (SELECT name FROM dbo.users WHERE id = l.CreatedBy) AS CreatedByName,
             enq.EnquiryNo, enq.EnquiryId, enq.CreatedBy AS EnquiryById, eu.name AS EnquiryByName${withWa ? ", eu.WhatsAppNo AS EnquiryByWhatsApp" : ""}
      FROM dbo.LegalLand l
      LEFT JOIN dbo.LegalLandEnquiry enq ON enq.EnquiryId = l.EnquiryId
      LEFT JOIN dbo.users eu ON eu.id = enq.CreatedBy
      LEFT JOIN dbo.LegalAreaUnit u ON u.AreaUnitId = l.AreaUnitId
      LEFT JOIN dbo.LegalDistrict d ON d.DistrictId = l.DistrictId
      LEFT JOIN dbo.LegalSubDivision sd ON sd.SubDivisionId = l.SubDivisionId
      LEFT JOIN dbo.LegalBlock b ON b.BlockId = l.BlockId
      LEFT JOIN dbo.LegalLandType lt ON lt.LandTypeId = l.LandTypeId
      LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId
      WHERE l.LandId = @Id;
      SELECT ISNULL(o.OwnerName, p.FullName) AS OwnerName, o.SharePct, o.ValidFrom, o.VerificationStatus
      FROM dbo.LegalOwnershipRecord o LEFT JOIN dbo.LegalPerson p ON p.PersonId = o.PersonId
      WHERE o.LandId = @Id AND o.IsActive = 1 AND o.ValidTo IS NULL ORDER BY o.SharePct DESC;
      SELECT
        (SELECT COUNT(*) FROM dbo.LegalOwnershipRecord WHERE LandId = @Id AND IsActive = 1) AS ownershipRecords,
        (SELECT COUNT(*) FROM dbo.LegalOwnershipEvent WHERE LandId = @Id AND IsActive = 1) AS transfers,
        (SELECT COUNT(*) FROM dbo.LegalLandDocument WHERE LandId = @Id AND IsActive = 1) AS documents,
        (SELECT COUNT(*) FROM dbo.LegalLandDocument dd JOIN dbo.LegalLandDocumentVersion v ON v.DocumentId = dd.DocumentId AND v.VersionNo = dd.CurrentVersionNo
           WHERE dd.LandId = @Id AND dd.IsActive = 1 AND v.ReviewStatus <> N'Verified') AS documentsUnverified,
        (SELECT COUNT(*) FROM dbo.LegalCase c LEFT JOIN dbo.LegalLookupValue s ON s.LookupId = c.LegalStatusId
           WHERE c.LandId = @Id AND c.IsActive = 1 AND ISNULL(s.Name, N'') NOT IN (N'Closed', N'Disposed', N'Resolved', N'Dismissed')) AS activeCases,
        (SELECT COUNT(*) FROM dbo.LegalLandLegalRecord WHERE LandId = @Id AND IsActive = 1) AS legalRecords,
        -- The Legal history tab holds both court cases and the other legal records.
        (SELECT COUNT(*) FROM dbo.LegalLandLegalRecord WHERE LandId = @Id AND IsActive = 1)
          + (SELECT COUNT(*) FROM dbo.LegalCase WHERE LandId = @Id AND IsActive = 1) AS legalHistory,
        (SELECT COUNT(*) FROM dbo.LegalMortgage WHERE LandId = @Id AND IsActive = 1
           AND (LoanStatus IN (N'Active', N'Overdue') OR MortgageStatus IN (N'Mortgage Active', N'Loan Outstanding', N'Release Pending'))) AS activeMortgages,
        (SELECT COUNT(*) FROM dbo.LegalMortgage WHERE LandId = @Id AND IsActive = 1) AS mortgages,
        (SELECT COUNT(*) FROM dbo.LegalMutation WHERE LandId = @Id AND IsActive = 1 AND Kind = N'Mutation') AS mutations,
        (SELECT COUNT(*) FROM dbo.LegalPayment WHERE LandId = @Id AND IsActive = 1) AS payments,
        (SELECT COUNT(*) FROM dbo.LegalLandTax WHERE LandId = @Id AND IsActive = 1) AS taxRecords,
        (SELECT COUNT(*) FROM dbo.LegalValuation WHERE LandId = @Id AND IsActive = 1) AS valuations,
        (SELECT COUNT(*) FROM dbo.LegalLandRsRecord WHERE LandId = @Id AND IsActive = 1) + (SELECT COUNT(*) FROM dbo.LegalLandLrRecord WHERE LandId = @Id AND IsActive = 1) AS landRecords,
        -- Everything recorded but still waiting for a verifier (data entered is not data verified).
        (SELECT COUNT(*) FROM dbo.LegalOwnershipRecord WHERE LandId = @Id AND IsActive = 1 AND VerificationStatus <> N'Verified')
          + (SELECT COUNT(*) FROM dbo.LegalOwnershipEvent WHERE LandId = @Id AND IsActive = 1 AND VerificationStatus <> N'Verified')
          + (SELECT COUNT(*) FROM dbo.LegalLandLegalRecord WHERE LandId = @Id AND IsActive = 1 AND VerificationStatus <> N'Verified')
          + (SELECT COUNT(*) FROM dbo.LegalMortgage WHERE LandId = @Id AND IsActive = 1 AND VerificationStatus <> N'Verified') AS awaitingVerification;`);
    const [land] = r.recordsets[0];
    if (!land) return res.status(404).json({ error: "Land not found" });
    res.json({ land, owners: r.recordsets[1], counts: r.recordsets[2][0] });
  } catch (err) {
    console.error("[legal-land] overview:", err.message);
    res.status(500).json({ error: "Couldn't load the land overview" });
  }
});

router.get("/:id", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const land = await loadLand(pool, id);
    if (!land) return res.status(404).json({ error: "Land property not found" });
    const [steps, g, hold] = await Promise.all([
      loadSteps(pool, id),
      gates(pool, land),
      pool.request().input("Id", sql.Int, id).query(`
        SELECT TOP 1 h.HoldId, h.HoldCategory, h.HoldReason, h.HoldDate, h.ExpectedReviewDate, h.Remarks,
               (SELECT name FROM dbo.users WHERE id = h.HeldBy) AS HeldByName
        FROM dbo.LegalHold h WHERE h.LandId = @Id AND h.ResumedAt IS NULL ORDER BY h.HoldId DESC`),
    ]);
    let blockedFrom = null;
    const out = steps.map((s) => {
      const live = s.Phase <= LIVE_PHASE;
      if (!live) return { stepNo: s.StepNo, code: s.StepCode, name: s.StepName, phase: s.Phase, skippable: !!s.IsSkippable, status: s.Status, remarks: s.Remarks, skipReason: s.SkipReason, updatedAt: s.UpdatedAt, updatedBy: s.UpdatedByName, responsible: s.ResponsibleName, live, locked: false, missing: [] };
      const missing = live ? g.need[s.StepCode] || [] : [];
      const locked = blockedFrom !== null;
      if (!DONE.has(s.Status) && blockedFrom === null) blockedFrom = s.StepNo;
      return {
        stepNo: s.StepNo, code: s.StepCode, name: s.StepName, phase: s.Phase, skippable: !!s.IsSkippable,
        status: s.Status, remarks: s.Remarks, skipReason: s.SkipReason, updatedAt: s.UpdatedAt,
        updatedBy: s.UpdatedByName, responsible: s.ResponsibleName, live, locked, missing,
      };
    });
    const done = out.filter((s) => DONE.has(s.status)).length;
    res.json({
      land, hold: hold.recordset[0] || null, steps: out, counts: g.counts, warnings: g.warnings,
      milestones: { ...g.milestones, transactionClosed: out.find((s) => s.code === "CLOSED")?.status === "Completed" },
      progress: Math.round((done / Math.max(out.length, 1)) * 100), holdCategories: HOLD_CATEGORIES,
    });
  } catch (err) {
    console.error("[legal-land] pipeline:", err.message);
    res.status(500).json({ error: "Couldn't load the land pipeline" });
  }
});

router.post("/:id/steps/:code", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const id = idParam(req.params.id);
  const code = String(req.params.code || "").toUpperCase();
  const to = req.body?.status;
  const remarks = text(req.body?.remarks, 1000);
  const skipReason = text(req.body?.skipReason, 500);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  if (!STATUSES.includes(to)) return res.status(400).json({ error: `Status must be one of: ${STATUSES.join(", ")}` });
  if ((to === "Skipped" || to === "Correction Required") && !(await requireApprove(req, res))) return;
  if (to === "Skipped" && (!skipReason || skipReason.length < 5)) return res.status(400).json({ error: "Give the reason for skipping this step" });
  if (to === "Correction Required" && !remarks) return res.status(400).json({ error: "Say what needs correcting" });

  const tx = new sql.Transaction(getPool());
  try {
    await tx.begin();
    const land = await loadLand(tx, id);
    if (!land) { await tx.rollback(); return res.status(404).json({ error: "Land property not found" }); }
    if (land.IsOnHold) { await tx.rollback(); return res.status(409).json({ error: "This land is on hold. Resume it first." }); }
    if (!land.IsActive) { await tx.rollback(); return res.status(409).json({ error: "This land property is inactive" }); }
    if (land.IsCancelled) { await tx.rollback(); return res.status(409).json({ error: "This land's transaction is cancelled; its records are kept read-only" }); }
    // Lock this land's steps so two people cannot move them at once.
    await tx.request().input("Id", sql.Int, id).query("SELECT LandId FROM dbo.LegalLand WITH (UPDLOCK, ROWLOCK) WHERE LandId = @Id");
    const steps = await loadSteps(tx, id);
    const step = steps.find((s) => s.StepCode === code);
    const refuse = async (msg) => { await tx.rollback(); return res.status(409).json({ error: msg }); };
    if (!step) return refuse("Unknown step");
    if (step.Phase > LIVE_PHASE) return refuse(`${step.StepName} opens in a later phase of the Legal module`);
    if (step.Status === to) return refuse(`${step.StepName} is already ${to}`);
    if (to === "Skipped" && !step.IsSkippable) return refuse(`${step.StepName} cannot be skipped`);

    const earlier = steps.filter((s) => s.StepNo < step.StepNo && s.Phase <= LIVE_PHASE && !DONE.has(s.Status));
    if (["In Progress", "Pending Verification", "Completed", "Skipped"].includes(to) && earlier.length) {
      return refuse(`Finish ${earlier[0].StepNo}. ${earlier[0].StepName} first`);
    }
    if (to === "Completed") {
      const { need } = await gates(tx, land);
      const missing = need[code] || [];
      if (missing.length) return refuse(`${step.StepName} cannot be completed yet: ${missing.join("; ")}`);
    }

    await moveStep(tx, req, id, code, step.Status === "Not Started" ? null : step.Status, to, { remarks, skipReason });

    // Reopening a finished step: later finished steps go back for re-verification, with their history kept.
    const reopened = DONE.has(step.Status) && !DONE.has(to);
    const flagged = [];
    if (reopened) {
      for (const later of steps.filter((s) => s.StepNo > step.StepNo && DONE.has(s.Status))) {
        await moveStep(tx, req, id, later.StepCode, later.Status, "Pending Verification", { remarks: `Re-verify: ${step.StepName} was reopened` });
        flagged.push(later.StepName);
      }
    }
    await syncWorkflowStatus(tx, id);
    await writeAudit(tx, req, {
      action: "Workflow step changed", entityType: "Land Property", entityId: id, landId: id,
      oldValue: { step: step.StepName, status: step.Status }, newValue: { step: step.StepName, status: to },
      remarks: skipReason || remarks,
    });
    await tx.commit();
    res.json({ message: `${step.StepName}: ${to}`, reverify: flagged });
  } catch (err) {
    try { await tx.rollback(); } catch { /* already rolled back */ }
    console.error("[legal-land] step:", err.message);
    res.status(500).json({ error: "Couldn't update the step. Please try again." });
  }
});

router.post("/:id/hold", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  if (!(await requireApprove(req, res))) return;
  const category = req.body?.category;
  const reason = text(req.body?.reason, 1000);
  const review = req.body?.expectedReviewDate ? String(req.body.expectedReviewDate).slice(0, 10) : null;
  const fileId = req.body?.fileId ? idParam(req.body.fileId) : null;
  if (!HOLD_CATEGORIES.includes(category)) return res.status(400).json({ error: "Choose a hold category" });
  if (!reason) return res.status(400).json({ error: "Give the hold reason" });
  if (review && (!/^\d{4}-\d{2}-\d{2}$/.test(review) || Number.isNaN(Date.parse(review)))) return res.status(400).json({ error: "Expected review date is not valid" });
  try {
    const pool = getPool();
    const r = await pool.request()
      .input("Id", sql.Int, id).input("Category", sql.NVarChar(60), category).input("Reason", sql.NVarChar(1000), reason)
      .input("Review", sql.Date, review).input("FileId", sql.Int, fileId).input("Remarks", sql.NVarChar(1000), text(req.body?.remarks, 1000))
      .input("UserId", sql.Int, req.user?.userId || null)
      .query(`
        UPDATE dbo.LegalLand SET IsOnHold = 1, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Id AND IsOnHold = 0;
        IF @@ROWCOUNT = 1
          INSERT INTO dbo.LegalHold (LandId, HoldCategory, HoldReason, HoldDate, HeldBy, ExpectedReviewDate, FileId, Remarks)
          OUTPUT INSERTED.HoldId AS id
          VALUES (@Id, @Category, @Reason, CAST(SYSDATETIME() AS DATE), @UserId, @Review, @FileId, @Remarks);`);
    if (!r.recordset?.length) return res.status(409).json({ error: "This land is already on hold, or does not exist" });
    await writeAudit(pool, req, { action: "Land put on hold", entityType: "Land Property", entityId: id, landId: id, newValue: { category, reason, expectedReviewDate: review } });
    res.json({ message: "Land put on hold" });
  } catch (err) {
    console.error("[legal-land] hold:", err.message);
    res.status(500).json({ error: "Couldn't put the land on hold" });
  }
});

router.post("/:id/resume", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  if (!(await requireApprove(req, res))) return;
  const remarks = text(req.body?.remarks, 1000);
  if (!remarks) return res.status(400).json({ error: "Say why the land is resumed" });
  try {
    const pool = getPool();
    const r = await pool.request().input("Id", sql.Int, id).input("Remarks", sql.NVarChar(1000), remarks).input("UserId", sql.Int, req.user?.userId || null)
      .query(`
        UPDATE dbo.LegalLand SET IsOnHold = 0, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Id AND IsOnHold = 1;
        IF @@ROWCOUNT = 1
          UPDATE dbo.LegalHold SET ResumedBy = @UserId, ResumedAt = SYSUTCDATETIME(), ResumeRemarks = @Remarks
          OUTPUT INSERTED.HoldId AS id
          WHERE LandId = @Id AND ResumedAt IS NULL;`);
    if (!r.recordset?.length) return res.status(409).json({ error: "This land is not on hold" });
    await writeAudit(pool, req, { action: "Workflow resumed", entityType: "Land Property", entityId: id, landId: id, remarks });
    res.json({ message: "Land resumed" });
  } catch (err) {
    console.error("[legal-land] resume:", err.message);
    res.status(500).json({ error: "Couldn't resume the land" });
  }
});

router.get("/:id/audit", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const extra = !!(await getPool().request().query("SELECT COL_LENGTH('dbo.LegalRecordAudit', 'UserRole') AS c")).recordset[0].c;
    const r = await getPool().request().input("Id", sql.Int, id).query(`
      SELECT TOP 300 a.EventId, a.Action, a.EntityType, a.EntityId, a.OldValue, a.NewValue, a.Remarks, a.CreatedAt, ${extra ? "a.UserRole, a.DocumentRef," : ""}
             (SELECT name FROM dbo.users WHERE id = a.UserId) AS UserName
      FROM dbo.LegalRecordAudit a WHERE a.LandId = @Id ORDER BY a.EventId DESC`);
    res.json(r.recordset);
  } catch (err) {
    console.error("[legal-land] audit:", err.message);
    res.status(500).json({ error: "Couldn't load the audit trail" });
  }
});

// Adds the due diligence checks this land does not have yet (all Pending), so the reviewer works down one list.
router.post("/:id/due-diligence/init", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const r = await pool.request().input("Id", sql.Int, id).input("UserId", sql.Int, req.user?.userId || null)
      .input("Items", sql.NVarChar(sql.MAX), JSON.stringify(DUE_DILIGENCE_CHECKS))
      .query(`
        INSERT INTO dbo.LegalDueDiligence (LandId, CheckItem, Result, CreatedBy)
        OUTPUT INSERTED.CheckItem
        SELECT @Id, j.value, N'Pending', @UserId FROM OPENJSON(@Items) j
        WHERE EXISTS (SELECT 1 FROM dbo.LegalLand WHERE LandId = @Id)
          AND NOT EXISTS (SELECT 1 FROM dbo.LegalDueDiligence d WHERE d.LandId = @Id AND d.CheckItem = j.value);`);
    if (r.recordset.length) await writeAudit(pool, req, { action: "Due diligence list created", entityType: "Land Property", entityId: id, landId: id, newValue: { added: r.recordset.length } });
    res.json({ message: r.recordset.length ? `${r.recordset.length} check(s) added` : "Every check is already on the list" });
  } catch (err) {
    console.error("[legal-land] dd init:", err.message);
    res.status(500).json({ error: "Couldn't create the checklist" });
  }
});

// The land's money in one place: per purchase / sale, its value, verified and pending payments and balance;
// expenses kept apart. Balance = total value − verified payments.
router.get("/:id/finance", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const r = await getPool().request().input("Id", sql.Int, id).query(`
      SELECT t.TransactionId, t.TransactionNo, t.TxnType, t.BuyerName, t.SellerNames, t.TotalValue, t.AdvanceAmount, t.TxnStatus,
             ISNULL((SELECT SUM(Amount) FROM dbo.LegalPayment p WHERE p.TransactionId = t.TransactionId AND p.IsActive = 1), 0) AS Verified,
             CAST(0 AS DECIMAL(18,2)) AS Unverified
      FROM dbo.LegalLandTransaction t WHERE t.LandId = @Id AND t.IsActive = 1 ORDER BY t.TransactionId;
      SELECT x.Name AS ExpenseType, SUM(e.Amount) AS Amount FROM dbo.LegalExpense e JOIN dbo.LegalLookupValue x ON x.LookupId = e.ExpenseTypeId
      WHERE e.LandId = @Id AND e.IsActive = 1 GROUP BY x.Name ORDER BY x.Name;
      SELECT ISNULL(SUM(Amount), 0) AS Fees FROM dbo.LegalRegPayment WHERE LandId = @Id AND IsActive = 1;`);
    const [txns, expenses, fees] = r.recordsets;
    res.json({ transactions: txns.map((t) => ({ ...t, Balance: Number(t.TotalValue) - Number(t.Verified) })), expenses, registrationFees: fees[0].Fees });
  } catch (err) {
    console.error("[legal-land] finance:", err.message);
    res.status(500).json({ error: "Couldn't load the financial summary" });
  }
});


module.exports = router;
