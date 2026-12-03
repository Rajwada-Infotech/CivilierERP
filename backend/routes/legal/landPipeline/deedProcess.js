"use strict";

const { pageable } = require("../paging");
const { getPool, sql } = require("../../../db");
const { requirePageRight, hasAnyPageAction } = require("../../../middleware/requirePageRight");
const { canAct, ownWork } = require("../approvalAuthority");
const { writeAudit, nextCodeSql, codePrefix } = require("../legalAudit");
const express = require("express");
const projectGuard = require("../projectGuard");
const { LAND_PAGE, idParam, text, isoDate, deedReady, DEED_STAGES, DEED_AUTO } = require("./shared");

// Final verification → Deed Process.
const router = express.Router();
router.param("id", projectGuard.landParam("auto"));

// ── Final verification → Deed Process ───────────────────────────────────────────────────────────────────────────
// No per-section ticks and no L1/L2 approval. When the land's data entry is complete, a verifier (Setup → Approval
// Control; never the user who entered the land) opens one page with every detail and document, sets the timeline
// (deed to be done by) and clicks "Deed Process". The land then shows on the Deed Process page for the deed department.


/** What is still missing before final verification (empty list = data entry complete). */
async function missingForFinal(pool, id) {
  const { diligenceGate } = require("../dueDiligence");
  const r = (await pool.request().input("Id", sql.Int, id).query(`
    SELECT l.DistrictId, l.MouzaId, l.Area,
      (SELECT COUNT(*) FROM dbo.LegalOwnershipRecord WHERE LandId = @Id AND IsActive = 1 AND ValidTo IS NULL) AS owners,
      (SELECT COUNT(*) FROM dbo.LegalLandRsRecord WHERE LandId = @Id AND IsActive = 1)
        + (SELECT COUNT(*) FROM dbo.LegalLandLrRecord WHERE LandId = @Id AND IsActive = 1) AS records,
      (SELECT COUNT(*) FROM dbo.LegalLandDocument WHERE LandId = @Id AND IsActive = 1) AS documents
    FROM dbo.LegalLand l WHERE l.LandId = @Id AND l.IsActive = 1`)).recordset[0];
  if (!r) return null;
  const miss = [];
  if (!r.DistrictId || !r.MouzaId || !r.Area) miss.push("Basic Information (district, mouza and area)");
  if (!r.owners) miss.push("Ownership History (current owners)");
  if (!r.records) miss.push("Land Records (an RS or LR record)");
  if (!r.documents) miss.push("Documents (at least one)");
  // Legal due diligence (Due Diligence tab): every area checked, risk assessed, legal clearance where needed.
  (await diligenceGate(pool, id)).forEach((b) => miss.push(`Due diligence — ${b}`));
  return miss;
}

const IN_DEED = (w) => ["Deed Process", "Deed Completed", "Deed Registration", "Registered"].includes(w);

// GET /:id/final-status — readiness, and the deed process if already sent.
router.get("/:id/final-status", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid land id" });
  try {
    const pool = getPool();
    const missing = await missingForFinal(pool, id);
    if (!missing) return res.status(404).json({ error: "Land not found" });
    const ready = await deedReady(pool);
    const l = (await pool.request().input("Id", sql.Int, id).query(`
      SELECT LandCode, CreatedBy, IsOnHold, IsCancelled, WorkflowStatus
             ${ready ? ", FinalVerifiedAt, CONVERT(char(10), DeedTargetDate, 23) AS DeedTargetDate, (SELECT name FROM dbo.users WHERE id = l.FinalVerifiedBy) AS FinalVerifiedByName" : ""}
      FROM dbo.LegalLand l WHERE LandId = @Id`)).recordset[0];
    const canVerify = await canAct(req, "Verifier", LAND_PAGE);
    const own = ownWork(req, l.CreatedBy, "this land");
    // Changes made after verification (shown to the verifier for re-verification).
    let changed = null;
    if ((await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedChangedAt') AS c")).recordset[0].c) {
      const c = (await pool.request().input("Id", sql.Int, id).query(`
        SELECT DeedChangedAt, DeedChangedBy, (SELECT name FROM dbo.users WHERE id = l.DeedChangedBy) AS ByName FROM dbo.LegalLand l WHERE LandId = @Id;
        SELECT TOP 50 a.CreatedAt, a.Action, a.EntityType, u.name AS UserName
        FROM dbo.LegalRecordAudit a LEFT JOIN dbo.users u ON u.id = a.UserId
        WHERE a.LandId = @Id AND a.CreatedAt > ISNULL((SELECT ISNULL(DeedReverifiedAt, FinalVerifiedAt) FROM dbo.LegalLand WHERE LandId = @Id), '1900-01-01')
          AND a.Action NOT IN (N'Land verified — sent to Deed Process', N'Deed timeline changed', N'Deed stage changed', N'Deed completed', N'Deed reopened', N'Deed copy uploaded', N'Deed copy removed', N'Deed changes re-verified')
        ORDER BY a.CreatedAt DESC`)).recordsets;
      if (c[0][0]?.DeedChangedAt) changed = { at: c[0][0].DeedChangedAt, by: c[0][0].ByName, items: c[1] };
    }
    res.json({ changed,
      missing, ready: missing.length === 0, inDeedProcess: IN_DEED(l.WorkflowStatus), workflowStatus: l.WorkflowStatus,
      verifiedAt: l.FinalVerifiedAt ?? null, verifiedBy: l.FinalVerifiedByName ?? null, targetDate: l.DeedTargetDate ?? null,
      canVerify: canVerify && !own,
      blockedReason: !canVerify ? "Only a Verifier (Setup → Approval Control) can do the final verification" : own || (l.IsCancelled ? "This land is cancelled" : l.IsOnHold ? "This land is on hold" : null),
    });
  } catch (err) {
    console.error("[legal-land] final-status:", err.message);
    res.status(500).json({ error: "Couldn't load the verification status" });
  }
});

// POST /:id/final-verify { targetDate } — verified, sent to the deed department with its timeline.
router.post("/:id/final-verify", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid land id" });
  const target = isoDate(req.body?.targetDate);
  if (!target) return res.status(400).json({ error: "Set the timeline (deed to be done by)" });
  const pool = getPool();
  try {
    if (!(await deedReady(pool))) return res.status(503).json({ error: "Deed Process is not set up yet (migration 641)" });
    const l = (await pool.request().input("Id", sql.Int, id).query(
      "SELECT LandCode, CreatedBy, IsOnHold, IsCancelled, WorkflowStatus FROM dbo.LegalLand WHERE LandId = @Id AND IsActive = 1")).recordset[0];
    if (!l) return res.status(404).json({ error: "Land not found" });
    if (!(await canAct(req, "Verifier", LAND_PAGE))) return res.status(403).json({ error: "Only a Verifier (Setup → Approval Control) can do the final verification" });
    const own = ownWork(req, l.CreatedBy, "this land");
    if (own) return res.status(409).json({ error: own });
    if (l.IsCancelled) return res.status(409).json({ error: `${l.LandCode} is cancelled` });
    if (l.IsOnHold) return res.status(409).json({ error: `${l.LandCode} is on hold — resume it first` });
    if (IN_DEED(l.WorkflowStatus)) return res.status(409).json({ error: `${l.LandCode} is already in Deed Process` });
    const missing = await missingForFinal(pool, id);
    if (missing.length) return res.status(409).json({ error: `Complete the data entry first: ${missing.join(", ")}` });
    await pool.request().input("Id", sql.Int, id).input("U", sql.Int, req.user?.userId || null).input("T", sql.Date, target).query(`
      UPDATE dbo.LegalLand SET VerificationStatus = N'Verified', WorkflowStatus = N'Deed Process', DeedTargetDate = @T,
             L1Status = N'Pending', L1ReviewerId = NULL, L1ReviewedAt = NULL, L1Remarks = NULL,
             L2Status = N'Pending', L2ApproverId = NULL, L2ApprovedAt = NULL, L2Remarks = NULL,
             FinalVerifiedBy = @U, FinalVerifiedAt = SYSUTCDATETIME(), UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME()
      WHERE LandId = @Id`);
    await writeAudit(pool, req, { action: "Land verified — sent to Deed Process", entityType: "Land Property", entityId: id, landId: id, newValue: { targetDate: target } });
    res.json({ message: `${l.LandCode} verified and sent to Deed Process` });
  } catch (err) {
    console.error("[legal-land] final-verify:", err.message);
    res.status(500).json({ error: "Couldn't verify the land" });
  }
});

// GET /deed-process/list — lands sent to the deed department.
router.get("/deed-process/list", requirePageRight(LAND_PAGE, "view"), pageable("lands", { kinds: {
  process: (l) => l.WorkflowStatus === "Deed Process",
  reverify: (l) => l.WorkflowStatus === "Deed Process" && !!l.DeedChangedAt,
  // Deed approval: only lands whose deed work is done and sent for final approval.
  approve: (l) => l.WorkflowStatus === "Deed Process" && !!l.DeedApprovalRequestedAt && l.L2Status !== "Approved",
  l1: (l) => l.WorkflowStatus === "Deed Process" && !l.DeedChangedAt && l.L2Status !== "Approved",
  overdue: (l) => l.WorkflowStatus === "Deed Process" && !!l.DeedTargetDate && !l.DeedCompletedAt && String(l.DeedTargetDate).slice(0, 10) < new Date().toISOString().slice(0, 10),
} }), async (req, res) => {
  try {
    const pool = getPool();
    if (!(await deedReady(pool))) return res.json({ lands: [], canEditTimeline: false });
    const copy = !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedFileId') AS c")).recordset[0].c;
    const chg = !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedChangedAt') AS c")).recordset[0].c;
    const appr = !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedApprovalStatus') AS c")).recordset[0].c;
    const req2 = !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedApprovalRequestedAt') AS c")).recordset[0].c;
    const stage = !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedStage') AS c")).recordset[0].c;
    const r = await pool.request().query(`
      SELECT l.LandId, l.LandCode, l.LandName, l.ProjectId, l.WorkflowStatus, d.DistrictName, m.MouzaName, l.FinalVerifiedAt,
             CONVERT(char(10), l.DeedTargetDate, 23) AS DeedTargetDate, l.DeedCompletedAt,
             ISNULL(l.L1Status, N'Pending') AS L1Status, (SELECT name FROM dbo.users WHERE id = l.L1ReviewerId) AS L1By,
             ISNULL(l.L2Status, N'Pending') AS L2Status,
             ${appr ? "l.DeedApprovalNote," : ""}
             ${req2 ? "l.DeedApprovalRequestedAt, (SELECT name FROM dbo.users WHERE id = l.DeedApprovalRequestedBy) AS DeedApprovalRequestedByName," : ""}
             ${chg ? "l.DeedChangedAt, (SELECT name FROM dbo.users WHERE id = l.DeedChangedBy) AS DeedChangedByName," : ""}
             ${copy ? "l.DeedFileId, (SELECT FileName FROM dbo.LegalMasterFile f WHERE f.FileId = l.DeedFileId) AS DeedFileName," : ""}
             ${stage ? "l.DeedStage, l.DeedDrafterId, (SELECT name FROM dbo.users WHERE id = l.DeedDrafterId) AS DeedDrafterName," : ""}
             (SELECT name FROM dbo.users WHERE id = l.FinalVerifiedBy) AS VerifiedBy
      FROM dbo.LegalLand l
      LEFT JOIN dbo.LegalDistrict d ON d.DistrictId = l.DistrictId
      LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId
      WHERE l.IsActive = 1 AND l.WorkflowStatus IN (N'Deed Process', N'Deed Completed')
      ORDER BY CASE WHEN l.WorkflowStatus = N'Deed Process' THEN 0 ELSE 1 END, l.DeedTargetDate`);
    res.json({ lands: r.recordset, deedStages: DEED_STAGES, deedAutoStages: DEED_AUTO, canEditTimeline: await canAct(req, "Verifier", LAND_PAGE),
      canApprove: await canAct(req, "Approver", LAND_PAGE), canRequest: await hasAnyPageAction(req, LAND_PAGE, ["edit"]) });
  } catch (err) {
    console.error("[legal-land] deed-process list:", err.message);
    res.status(500).json({ error: "Couldn't load the Deed Process list" });
  }
});

// PUT /:id/deed-process { targetDate?, completed? } — the verifier changes the timeline; the deed department
// (land edit right) marks the deed done.
router.put("/:id/deed-process", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid land id" });
  const pool = getPool();
  try {
    const l = (await pool.request().input("Id", sql.Int, id).query("SELECT LandCode, WorkflowStatus FROM dbo.LegalLand WHERE LandId = @Id AND IsActive = 1")).recordset[0];
    if (!l) return res.status(404).json({ error: "Land not found" });
    if (!IN_DEED(l.WorkflowStatus)) return res.status(409).json({ error: `${l.LandCode} is not in Deed Process` });
    if (req.body?.targetDate !== undefined) {
      const target = isoDate(req.body.targetDate);
      if (!target) return res.status(400).json({ error: "Give a valid timeline date" });
      if (!(await canAct(req, "Verifier", LAND_PAGE))) return res.status(403).json({ error: "Only a Verifier can change the timeline" });
      await pool.request().input("Id", sql.Int, id).input("T", sql.Date, target).input("U", sql.Int, req.user?.userId || null)
        .query("UPDATE dbo.LegalLand SET DeedTargetDate = @T, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Id");
      await writeAudit(pool, req, { action: "Deed timeline changed", entityType: "Land Property", entityId: id, landId: id, newValue: { targetDate: target } });
      return res.json({ message: "Timeline saved" });
    }
    if (req.body?.deedStage !== undefined || req.body?.drafterId !== undefined) {
      if (!(await hasAnyPageAction(req, LAND_PAGE, ["edit"]))) return res.status(403).json({ error: "You cannot update the deed stage" });
      if (!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedStage') AS c")).recordset[0].c) return res.status(503).json({ error: "Deed stage is not set up yet (migration 717)" });
      const stage = req.body.deedStage == null || req.body.deedStage === "" ? null : String(req.body.deedStage);
      if (stage && !DEED_STAGES.includes(stage)) return res.status(400).json({ error: DEED_AUTO.includes(stage) ? `${stage} is set by the approval / registration itself` : "Unknown deed stage" });
      if (stage === "Cancelled / Not Proceeded" && !String(req.body?.reason || "").trim()) return res.status(400).json({ error: "Give the reason the deed is not proceeding" });
      const drafter = req.body.drafterId == null || req.body.drafterId === "" ? null : idParam(req.body.drafterId);
      await pool.request().input("Id", sql.Int, id).input("S", sql.NVarChar(30), stage).input("D", sql.Int, drafter).input("U", sql.Int, req.user?.userId || null)
        .query("UPDATE dbo.LegalLand SET DeedStage = @S, DeedDrafterId = @D, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Id");
      await writeAudit(pool, req, { action: "Deed stage changed", entityType: "Land Property", entityId: id, landId: id, newValue: { stage, drafter }, remarks: req.body?.reason ? String(req.body.reason).slice(0, 500) : undefined });
      if (drafter) await require("../../../services/legalNotify").notify(pool, { users: [drafter], except: req.user?.userId, type: "legal_deed_drafting", title: `Deed drafting: ${l.LandCode}`, body: `Stage: ${stage ?? "Not Started"}. Open Legal → Deed Process.`, refId: id });
      return res.json({ message: `${l.LandCode}: deed stage saved` });
    }
    if (req.body?.deedFileId !== undefined) {
      if (!(await hasAnyPageAction(req, LAND_PAGE, ["edit"]))) return res.status(403).json({ error: "You cannot upload the deed copy" });
      if (!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedFileId') AS c")).recordset[0].c) return res.status(503).json({ error: "Deed copy is not set up yet (migration 644)" });
      const fileId = req.body.deedFileId === null ? null : idParam(req.body.deedFileId);
      if (req.body.deedFileId !== null && !fileId) return res.status(400).json({ error: "Invalid file" });
      if (fileId && !(await pool.request().input("F", sql.Int, fileId).query("SELECT 1 AS x FROM dbo.LegalMasterFile WHERE FileId = @F")).recordset[0]) return res.status(400).json({ error: "File not found" });
      await pool.request().input("Id", sql.Int, id).input("F", sql.Int, fileId).input("U", sql.Int, req.user?.userId || null)
        .query("UPDATE dbo.LegalLand SET DeedFileId = @F, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Id");
      // Every deed copy is kept: it is also a version of the land's "Deed copy" document (a replaced copy stays as an
      // older version, with who uploaded it and when).
      if (fileId) await keepDeedCopyVersion(pool, id, fileId, req.user?.userId || null).catch((e) => console.error("[legal-land] deed copy version:", e.message));
      await writeAudit(pool, req, { action: fileId ? "Deed copy uploaded" : "Deed copy removed", entityType: "Land Property", entityId: id, landId: id, newValue: { fileId } });
      return res.json({ message: fileId ? `${l.LandCode}: deed copy saved` : `${l.LandCode}: deed copy removed` });
    }
    if (typeof req.body?.completed === "boolean") {
      if (!(await hasAnyPageAction(req, LAND_PAGE, ["edit"]))) return res.status(403).json({ error: "You cannot update the deed status" });
      const done = req.body.completed;
      if (done) {
        const c = (await pool.request().input("Id", sql.Int, id).query(
          "IF COL_LENGTH('dbo.LegalLand', 'DeedChangedAt') IS NOT NULL EXEC sp_executesql N'SELECT DeedChangedAt AS c FROM dbo.LegalLand WHERE LandId = @I', N'@I INT', @I = @Id; ELSE SELECT NULL AS c")).recordset[0];
        if (c?.c) return res.status(409).json({ error: `${l.LandCode} was changed — send the changes for verification and get the new version approved first` });
      }
      await pool.request().input("Id", sql.Int, id).input("W", sql.NVarChar(60), done ? "Deed Completed" : "Deed Process").input("U", sql.Int, req.user?.userId || null)
        .query(`UPDATE dbo.LegalLand SET WorkflowStatus = @W, DeedCompletedAt = ${done ? "SYSUTCDATETIME()" : "NULL"}, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Id`);
      await writeAudit(pool, req, { action: done ? "Deed completed" : "Deed reopened", entityType: "Land Property", entityId: id, landId: id });
      return res.json({ message: done ? `${l.LandCode}: deed completed` : `${l.LandCode}: back in Deed Process` });
    }
    res.status(400).json({ error: "Nothing to change" });
  } catch (err) {
    console.error("[legal-land] deed-process save:", err.message);
    res.status(500).json({ error: "Couldn't save" });
  }
});

// POST /:id/deed-process/reverify — the verifier has checked the changes made after verification; clears the flag.
router.post("/:id/deed-process/reverify", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid land id" });
  const pool = getPool();
  try {
    if (!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedChangedAt') AS c")).recordset[0].c) return res.status(503).json({ error: "Re-verification is not set up yet (migration 645)" });
    if (!(await canAct(req, "Verifier", LAND_PAGE))) return res.status(403).json({ error: "Only a Verifier (Setup → Approval Control) can re-verify" });
    const l = (await pool.request().input("Id", sql.Int, id).query("SELECT LandCode, DeedChangedAt, DeedChangedBy FROM dbo.LegalLand WHERE LandId = @Id AND IsActive = 1")).recordset[0];
    if (!l) return res.status(404).json({ error: "Land not found" });
    if (!l.DeedChangedAt) return res.status(409).json({ error: "Nothing changed since verification" });
    const own = ownWork(req, l.DeedChangedBy, "these changes");
    if (own) return res.status(409).json({ error: own });
    await pool.request().input("Id", sql.Int, id).input("U", sql.Int, req.user?.userId || null).query(
      "UPDATE dbo.LegalLand SET DeedChangedAt = NULL, DeedChangedBy = NULL, DeedReverifiedAt = SYSUTCDATETIME(), DeedReverifiedBy = @U WHERE LandId = @Id");
    await writeAudit(pool, req, { action: "Deed changes re-verified", entityType: "Land Property", entityId: id, landId: id });
    res.json({ message: `${l.LandCode}: changes verified` });
  } catch (err) {
    console.error("[legal-land] reverify:", err.message);
    res.status(500).json({ error: "Couldn't re-verify" });
  }
});

/** The deed copy as a versioned document of the land ("Deed copy", Registration section). */
async function keepDeedCopyVersion(pool, landId, fileId, userId) {
  const type = (await pool.request().query(`SELECT TOP 1 DocTypeId FROM dbo.LegalDocumentType WHERE DocTypeName LIKE N'%Deed%' ORDER BY CASE WHEN DocTypeName LIKE N'%Sale Deed%' THEN 0 ELSE 1 END, DocTypeId`)).recordset[0]?.DocTypeId;
  if (!type) return;
  let doc = (await pool.request().input("L", sql.Int, landId).query("SELECT TOP 1 DocumentId, CurrentVersionNo FROM dbo.LegalLandDocument WHERE LandId = @L AND Title = N'Deed copy (Deed Process)' AND IsActive = 1")).recordset[0];
  if (!doc) {
    const ins = await pool.request().input("Prefix", sql.NVarChar(20), codePrefix("DOC")).input("L", sql.Int, landId).input("T", sql.Int, type).input("U", sql.Int, userId)
      .query(`INSERT INTO dbo.LegalLandDocument (DocumentCode, LandId, DocTypeId, RelatedSection, Title, CurrentVersionNo, Remarks, CreatedBy)
              OUTPUT INSERTED.DocumentId
              SELECT ${nextCodeSql("LegalLandDocument", "DocumentCode", "@Prefix")}, @L, @T, N'Registration', N'Deed copy (Deed Process)', 0, N'Kept by Deed Process', @U`);
    doc = { DocumentId: ins.recordset[0].DocumentId, CurrentVersionNo: 0 };
  }
  const n = Number(doc.CurrentVersionNo || 0) + 1;
  await pool.request().input("D", sql.Int, doc.DocumentId).input("N", sql.Int, n).input("F", sql.Int, fileId).input("U", sql.Int, userId)
    .query(`INSERT INTO dbo.LegalLandDocumentVersion (DocumentId, VersionNo, FileId, UploadedBy, ReviewStatus) VALUES (@D, @N, @F, @U, N'Pending');
            UPDATE dbo.LegalLandDocument SET CurrentVersionNo = @N WHERE DocumentId = @D;`);
}

// POST /:id/deed-process/request-approval — the deed team has completed the deed details: send for final approval.
router.post("/:id/deed-process/request-approval", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid land id" });
  const pool = getPool();
  try {
    if (!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedApprovalRequestedAt') AS c")).recordset[0].c) return res.status(503).json({ error: "Not set up yet (migration 702)" });
    const l = (await pool.request().input("Id", sql.Int, id).query(
      "SELECT LandCode, WorkflowStatus, DeedFileId, DeedChangedAt, DeedApprovalRequestedAt FROM dbo.LegalLand WHERE LandId = @Id AND IsActive = 1")).recordset[0];
    if (!l) return res.status(404).json({ error: "Land not found" });
    if (l.WorkflowStatus !== "Deed Process") return res.status(409).json({ error: `${l.LandCode} is not in Deed Process` });
    if (l.DeedApprovalRequestedAt) return res.status(409).json({ error: "Already sent for final approval" });
    if (!l.DeedFileId) return res.status(409).json({ error: "Upload the deed copy first" });
    if (l.DeedChangedAt) return res.status(409).json({ error: `${l.LandCode} was changed — send the changes for verification and get the new version approved first` });
    // Every document the land's checklist marks Required must be uploaded (or marked not applicable) before final approval.
    const req2 = await require("../landDocuments").requiredDocuments(pool, id).catch(() => null);
    const miss = (req2?.items || []).filter((x) => /required|mandatory/i.test(String(x.requirement || "")) && ["Missing", "Rejected", "Reattachment Required"].includes(x.state)).map((x) => x.docTypeName);
    if (miss.length) return res.status(409).json({ error: `Required documents missing: ${miss.join(", ")} — upload them first` });
    await pool.request().input("Id", sql.Int, id).input("U", sql.Int, req.user?.userId || null)
      .query("UPDATE dbo.LegalLand SET DeedApprovalRequestedAt = SYSUTCDATETIME(), DeedApprovalRequestedBy = @U, L1Status = N'Pending' WHERE LandId = @Id");
    await writeAudit(pool, req, { action: "Deed sent for final approval", entityType: "Land Property", entityId: id, landId: id });
    await require("../../../services/legalNotify").notify(pool, { roles: ["Approver"], except: req.user?.userId, type: "legal_deed_approval", title: `Deed approval pending: ${l.LandCode}`, body: "Deed Process done. Open Legal → Approvals → Deed approval.", refId: id });
    res.json({ message: `${l.LandCode}: sent for final approval` });
  } catch (err) {
    console.error("[legal-land] request deed approval:", err.message);
    res.status(500).json({ error: "Couldn't send" });
  }
});

// POST /:id/deed-process/approve { action: "Approve"|"Reject"|"Hold", remarks }
// One approval on the Deed Process page (Approver in Setup → Approval Control). Approve needs the deed copy and no
// unverified change, and moves the land to Deed Registration. Reject / Hold keep it in Deed Process with the reason.
router.post("/:id/deed-process/approve", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  const action = req.body?.action;
  const remarks = text(req.body?.remarks, 1000);
  if (!id || !["Approve", "Reject", "Hold"].includes(action)) return res.status(400).json({ error: "Invalid request" });
  if (!remarks) return res.status(400).json({ error: action === "Approve" ? "Write the approval remarks" : "Give the reason" });
  const pool = getPool();
  try {
    if (!(await canAct(req, "Approver", LAND_PAGE))) return res.status(403).json({ error: "Only an Approver (Setup → Approval Control) can do this" });
    const cols = (await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedFileId') AS a, COL_LENGTH('dbo.LegalLand', 'DeedChangedAt') AS b, COL_LENGTH('dbo.LegalLand', 'DeedApprovalNote') AS c, COL_LENGTH('dbo.LegalLand', 'DeedApprovalRequestedAt') AS d")).recordset[0];
    const l = (await pool.request().input("Id", sql.Int, id).query(`
      SELECT LandCode, CreatedBy, WorkflowStatus${cols.d ? ", DeedApprovalRequestedAt" : ""}
             ${cols.a ? ", DeedFileId" : ""} ${cols.b ? ", DeedChangedAt" : ""}
      FROM dbo.LegalLand WHERE LandId = @Id AND IsActive = 1`)).recordset[0];
    if (!l) return res.status(404).json({ error: "Land not found" });
    if (l.WorkflowStatus !== "Deed Process") return res.status(409).json({ error: `${l.LandCode} is not in Deed Process` });
    if (cols.d && !l.DeedApprovalRequestedAt) return res.status(409).json({ error: `${l.LandCode} has not been sent for final approval yet` });
    const own = ownWork(req, l.CreatedBy, "this land");
    if (own) return res.status(409).json({ error: own });
    if (action === "Approve") {
      if (l.DeedChangedAt) return res.status(409).json({ error: `${l.LandCode} was changed — send the changes for verification and get the new version approved first` });
      if (cols.a && !l.DeedFileId) return res.status(409).json({ error: "Upload the deed copy before approval" });
      const stops = await require("../dueDiligence").processingBlockers(pool, id);
      if (stops.length) return res.status(409).json({ error: `Cannot approve: ${stops.join("; ")}` });
      // Pre-registration compliance gate (land classification & conversion), parcel by parcel, before Deed Registration.
      const gate = await require("../landIntel").preRegGate(pool, id).catch(() => ({ ok: true, blockers: [] }));
      if (!gate.ok) return res.status(409).json({ error: `Registration is blocked. ${gate.blockers.join("; ")}.` });
    }
    const userId = req.user?.userId || null;
    const note = cols.c ? ", DeedApprovalNote = @R" : "";
    const q = pool.request().input("Id", sql.Int, id).input("U", sql.Int, userId).input("R", sql.NVarChar(1000), remarks);
    let message;
    if (action === "Approve") {
      // L1 and L2 columns both record the one approval, so older reports keep reading "Approved".
      await q.query(`UPDATE dbo.LegalLand SET L1Status = N'Approved', L1ReviewerId = @U, L1ReviewedAt = SYSUTCDATETIME(), L1Remarks = @R,
                     L2Status = N'Approved', L2ApproverId = @U, L2ApprovedAt = SYSUTCDATETIME(), L2Remarks = @R${note},
                     WorkflowStatus = N'Deed Registration', DeedStage = N'Submitted for Registration', UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Id`);
      message = `${l.LandCode}: approved — moved to Deed Registration`;
    } else {
      const st = action === "Hold" ? "On Hold" : "Rejected";
      await q.input("S", sql.NVarChar(30), st).query(`UPDATE dbo.LegalLand SET L1Status = @S, L1ReviewerId = @U, L1ReviewedAt = SYSUTCDATETIME(), L1Remarks = @R,
                     L2Status = N'Pending'${note}${action === "Reject" && cols.d ? ", DeedApprovalRequestedAt = NULL, DeedApprovalRequestedBy = NULL" : ""}, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Id`);
      message = `${l.LandCode}: ${action === "Hold" ? "on hold" : "rejected"}`;
    }
    { const flow = require("../landFlow"); await flow.logDecision(pool, id, "Deed approval", action, { reason: remarks, userId: req.user?.userId || null }); }
    await writeAudit(pool, req, { action: `Deed ${action === "Approve" ? "approved" : action === "Reject" ? "rejected" : "on hold"}`, entityType: "Land Property", entityId: id, landId: id, remarks });
    res.json({ message });
  } catch (err) {
    console.error("[legal-land] deed approve:", err.message);
    res.status(500).json({ error: "Couldn't save" });
  }
});


module.exports = router;
