"use strict";

const { getPool, sql } = require("../../../db");
const { requirePageRight } = require("../../../middleware/requirePageRight");
const { canAct } = require("../approvalAuthority");
const { writeAudit } = require("../legalAudit");
const express = require("express");
const projectGuard = require("../projectGuard");
const { LAND_PAGE, idParam, text } = require("./shared");
const { recordCompanyTransfer, createPostRegTasks } = require("./postRegistration");

// Registry search and Deed Registration.
const router = express.Router();
router.param("id", projectGuard.landParam("auto"));

// ── Registry search (Deed Registration page) ──────────────────────────────────────────────────────────────────────
const SEARCH_RESULTS = ["Clear — no other deed", "Deed found", "Encumbrance / charge found", "Record not found", "Mismatch in records", "Other"];
const searchReady = async (pool) => !!(await pool.request().query("SELECT OBJECT_ID('dbo.LegalRegistrySearch', 'U') AS t")).recordset[0].t;

// GET /registry-search/lookup?q= — a land by Land ID or enquiry number, with what the search needs.
router.get("/registry-search/lookup", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const q = text(req.query.q, 60);
  if (!q) return res.status(400).json({ error: "Enter a Land ID or enquiry number" });
  try {
    const pool = getPool();
    const l = (await pool.request().input("Q", sql.NVarChar(60), q).query(`
      SELECT TOP 1 l.LandId, l.LandCode, l.LandName, e.EnquiryNo, l.DistrictId, d.DistrictName, m.MouzaName, m.JLNo, l.WorkflowStatus,
             l.RsDagNo, l.RsKhatianNo, l.LrDagNo, l.LrKhatianNo, CAST(l.Area AS FLOAT) AS Area, u.UnitName, l.LocationAddress,
             (SELECT STRING_AGG(o.OwnerName, N', ') FROM dbo.LegalOwnershipRecord o WHERE o.LandId = l.LandId AND o.IsActive = 1 AND o.ValidTo IS NULL) AS Owners
      FROM dbo.LegalLand l
      LEFT JOIN dbo.LegalLandEnquiry e ON e.EnquiryId = l.EnquiryId
      LEFT JOIN dbo.LegalDistrict d ON d.DistrictId = l.DistrictId
      LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId
      LEFT JOIN dbo.LegalAreaUnit u ON u.AreaUnitId = l.AreaUnitId
      WHERE l.IsActive = 1 AND (l.LandCode = @Q OR e.EnquiryNo = @Q)`)).recordset[0];
    if (!l) return res.status(404).json({ error: `No land found for "${q}". An enquiry must be converted to a land first.` });
    // Every RS / LR record of the land (a land can have several plots).
    const recs = (await pool.request().input("Id", sql.Int, l.LandId).query(`
      SELECT N'RS' AS Kind, RsDagNo AS Dag, RsKhatianNo AS Khatian FROM dbo.LegalLandRsRecord WHERE LandId = @Id AND IsActive = 1
      UNION ALL SELECT N'LR', LrDagNo, LrKhatianNo FROM dbo.LegalLandLrRecord WHERE LandId = @Id AND IsActive = 1`)).recordset;
    res.json({ land: l, records: recs, results: SEARCH_RESULTS });
  } catch (err) {
    console.error("[legal-land] registry lookup:", err.message);
    res.status(500).json({ error: "Couldn't find the land" });
  }
});

// GET /:id/registry-search — saved searches of a land.
router.get("/:id/registry-search", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid land id" });
  try {
    const pool = getPool();
    if (!(await searchReady(pool))) return res.json([]);
    const evid = !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalRegistrySearch', 'SourceUrl') AS c")).recordset[0].c;
    const r = await pool.request().input("Id", sql.Int, id).query(`
      SELECT s.SearchId, s.FinYear, o.OfficeName, ${evid ? "s.SourceUrl, s.CheckedAt, s.MatchResult," : ""} s.RsDagNo, s.RsKhatianNo, s.LrDagNo, s.LrKhatianNo, s.SiteName, s.Result, s.DeedNoFound, s.Details,
             s.FileId, (SELECT FileName FROM dbo.LegalMasterFile f WHERE f.FileId = s.FileId) AS FileName, s.CreatedAt,
             (SELECT name FROM dbo.users WHERE id = s.CreatedBy) AS CreatedByName
      FROM dbo.LegalRegistrySearch s LEFT JOIN dbo.LegalRegistrationOffice o ON o.OfficeId = s.OfficeId
      WHERE s.LandId = @Id ORDER BY s.CreatedAt DESC`);
    res.json(r.recordset);
  } catch (err) {
    console.error("[legal-land] registry list:", err.message);
    res.status(500).json({ error: "Couldn't load the searches" });
  }
});

// POST /:id/registry-search — store what was found on the government site.
router.post("/:id/registry-search", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid land id" });
  const b = req.body || {};
  const result = SEARCH_RESULTS.includes(b.result) ? b.result : null;
  if (!result) return res.status(400).json({ error: "Choose what was found" });
  const officeId = b.officeId ? idParam(b.officeId) : null;
  if (!officeId) return res.status(400).json({ error: "Choose the registration office" });
  const fy = text(b.finYear, 20);
  if (!fy || !/^\d{4}-\d{2}$/.test(fy)) return res.status(400).json({ error: "Choose the financial year" });
  if (result !== "Clear — no other deed" && result !== "Record not found" && !text(b.details, 2000)) return res.status(400).json({ error: "Write the details found" });
  const pool = getPool();
  try {
    if (!(await searchReady(pool))) return res.status(503).json({ error: "Registry search is not set up yet (migration 647)" });
    const evid = !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalRegistrySearch', 'SourceUrl') AS c")).recordset[0].c;
    if (!(await pool.request().input("O", sql.Int, officeId).query("SELECT 1 AS x FROM dbo.LegalRegistrationOffice WHERE OfficeId = @O")).recordset[0]) return res.status(400).json({ error: "Registration office not found" });
    // The same search (office, year, RS / LR numbers) with the same result is not saved twice — edit the saved one instead.
    const dup = (await pool.request().input("Id", sql.Int, id).input("O", sql.Int, officeId).input("Fy", sql.NVarChar(20), fy).input("Res", sql.NVarChar(40), result)
      .input("RsD", sql.NVarChar(30), text(b.rsDagNo, 30)).input("RsK", sql.NVarChar(30), text(b.rsKhatianNo, 30))
      .input("LrD", sql.NVarChar(30), text(b.lrDagNo, 30)).input("LrK", sql.NVarChar(30), text(b.lrKhatianNo, 30)).query(`
        SELECT TOP 1 SearchId FROM dbo.LegalRegistrySearch WHERE LandId = @Id AND OfficeId = @O AND FinYear = @Fy AND Result = @Res
          AND ISNULL(RsDagNo, '') = ISNULL(@RsD, '') AND ISNULL(RsKhatianNo, '') = ISNULL(@RsK, '')
          AND ISNULL(LrDagNo, '') = ISNULL(@LrD, '') AND ISNULL(LrKhatianNo, '') = ISNULL(@LrK, '')`)).recordset[0];
    if (dup) return res.status(409).json({ error: "This search is already saved with the same result — edit the saved one instead" });
    const r = await pool.request().input("Id", sql.Int, id).input("O", sql.Int, officeId).input("Fy", sql.NVarChar(20), fy)
      .input("RsD", sql.NVarChar(30), text(b.rsDagNo, 30)).input("RsK", sql.NVarChar(30), text(b.rsKhatianNo, 30))
      .input("LrD", sql.NVarChar(30), text(b.lrDagNo, 30)).input("LrK", sql.NVarChar(30), text(b.lrKhatianNo, 30))
      .input("Site", sql.NVarChar(200), text(b.siteName, 200)).input("Res", sql.NVarChar(40), result)
      .input("Deed", sql.NVarChar(100), text(b.deedNoFound, 100)).input("Det", sql.NVarChar(2000), text(b.details, 2000))
      .input("File", sql.Int, b.fileId ? idParam(b.fileId) : null).input("U", sql.Int, req.user?.userId || null)
      .input("Url", sql.NVarChar(500), /^https?:\/\//i.test(String(b.sourceUrl || "")) ? text(b.sourceUrl, 500) : null)
      .input("Match", sql.NVarChar(40), ["Matches our records", "Partly matches", "Does not match"].includes(b.matchResult) ? b.matchResult : null).query(`
        INSERT INTO dbo.LegalRegistrySearch (LandId, OfficeId, FinYear, RsDagNo, RsKhatianNo, LrDagNo, LrKhatianNo, SiteName, Result, DeedNoFound, Details, FileId, CreatedBy
          ${evid ? ", SourceUrl, CheckedAt, MatchResult" : ""})
        OUTPUT INSERTED.SearchId
        SELECT @Id, @O, @Fy, @RsD, @RsK, @LrD, @LrK, @Site, @Res, @Deed, @Det, @File, @U ${evid ? ", @Url, SYSUTCDATETIME(), @Match" : ""} WHERE EXISTS (SELECT 1 FROM dbo.LegalLand WHERE LandId = @Id AND IsActive = 1)`);
    if (!r.recordset.length) return res.status(404).json({ error: "Land not found" });
    await writeAudit(pool, req, { action: "Registry search recorded", entityType: "Land Property", entityId: id, landId: id, newValue: { result, finYear: fy } });
    res.status(201).json({ message: "Search result saved" });
  } catch (err) {
    console.error("[legal-land] registry save:", err.message);
    res.status(500).json({ error: "Couldn't save" });
  }
});

// POST /:id/deed-registration { action: "apply" } — an Approver applies for registration; who and
// when are kept and the days open are counted from then. { action: "submit", fileId } — after registration, the
// registered deed copy is uploaded and submitted: the land becomes "Registered" and shows in Land & Projects.
router.post("/:id/deed-registration", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  const action = req.body?.action;
  if (!id || !["apply", "submit"].includes(action)) return res.status(400).json({ error: "Invalid request" });
  const pool = getPool();
  try {
    if (!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'RegAppliedAt') AS c")).recordset[0].c) return res.status(503).json({ error: "Deed registration is not set up yet (migration 648)" });
    if (!(await canAct(req, "Approver", LAND_PAGE))) return res.status(403).json({ error: "Only an approver (Setup → Approval Control) can do this" });
    const l = (await pool.request().input("Id", sql.Int, id).query("SELECT LandCode, WorkflowStatus, RegAppliedAt FROM dbo.LegalLand WHERE LandId = @Id AND IsActive = 1")).recordset[0];
    if (!l) return res.status(404).json({ error: "Land not found" });
    if (l.WorkflowStatus !== "Deed Registration") return res.status(409).json({ error: `${l.LandCode} is not waiting for deed registration` });
    const userId = req.user?.userId || null;
    if (action === "apply") {
      if (l.RegAppliedAt) return res.status(409).json({ error: `${l.LandCode} is already applied for registration` });
      await pool.request().input("Id", sql.Int, id).input("U", sql.Int, userId).query(
        "UPDATE dbo.LegalLand SET RegAppliedBy = @U, RegAppliedAt = SYSUTCDATETIME(), UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Id");
      await writeAudit(pool, req, { action: "Applied for deed registration", entityType: "Land Property", entityId: id, landId: id });
      return res.json({ message: `${l.LandCode}: applied for deed registration` });
    }
    if (!l.RegAppliedAt) return res.status(409).json({ error: "Apply for registration first" });
    // Final Registration (date, office, mode) comes before the registered deed is uploaded (migration 659).
    if ((await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'RegFinalDate') AS c")).recordset[0].c) {
      const f = (await pool.request().input("Id", sql.Int, id).query("SELECT RegFinalDate, RegOfficeId, RegModeId FROM dbo.LegalLand WHERE LandId = @Id")).recordset[0];
      if (!f.RegFinalDate || !f.RegOfficeId || !f.RegModeId) return res.status(409).json({ error: "Fill Final Registration (date, office, mode) before submitting the registered deed" });
      // The consideration must be fully paid (migration 666: payments are the land's Payment History).
      if ((await pool.request().query("SELECT OBJECT_ID('dbo.LegalPaymentSchedule','U') AS t")).recordset[0].t) {
        const pay = (await pool.request().input("Id", sql.Int, id).query(`SELECT l.ConsTotalAmount AS Total,
            ISNULL((SELECT SUM(CASE WHEN tt.Name = N'Refund' THEN -p.Amount WHEN tt.Name IN (N'Sale Receipt', N'Expense') THEN 0 ELSE p.Amount END) FROM dbo.LegalPayment p
              LEFT JOIN dbo.LegalLookupValue tt ON tt.LookupId = p.TxnTypeId WHERE p.LandId = l.LandId AND p.IsActive = 1 AND ISNULL(p.PaymentStatus, N'Cleared') = N'Cleared'), 0) AS Paid
          FROM dbo.LegalLand l WHERE l.LandId = @Id`)).recordset[0];
        if (pay.Total == null || Number(pay.Paid) + 0.001 < Number(pay.Total)) return res.status(409).json({ error: "The consideration is not fully paid yet" });
      }
    }
    // Pre-registration compliance gate again at the registration itself (a parcel may have changed since approval).
    const preGate = await require("../landIntel").preRegGate(pool, id).catch(() => ({ ok: true, blockers: [] }));
    if (!preGate.ok) return res.status(409).json({ error: `Registration is blocked. ${preGate.blockers.join("; ")}.` });
    const fileId = idParam(req.body?.fileId);
    if (!fileId) return res.status(400).json({ error: "Upload the registered deed copy" });
    if (!(await pool.request().input("F", sql.Int, fileId).query("SELECT 1 AS x FROM dbo.LegalMasterFile WHERE FileId = @F")).recordset[0]) return res.status(400).json({ error: "File not found" });
    await pool.request().input("Id", sql.Int, id).input("U", sql.Int, userId).input("F", sql.Int, fileId).query(`
      UPDATE dbo.LegalLand SET RegDeedFileId = @F, RegCompletedBy = @U, RegCompletedAt = SYSUTCDATETIME(), WorkflowStatus = N'Registered', DeedStage = N'Registered',
             UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Id`);
    await writeAudit(pool, req, { action: "Deed registered", entityType: "Land Property", entityId: id, landId: id, newValue: { fileId }, documentRef: `File ${fileId}` });
    { const who = (await pool.request().input("Id", sql.Int, id).query("SELECT CreatedBy, FinalVerifiedBy, DeedApprovalRequestedBy FROM dbo.LegalLand WHERE LandId = @Id")).recordset[0] || {};
      await require("../../../services/legalNotify").notify(pool, { roles: ["Approver"], users: [who.CreatedBy, who.FinalVerifiedBy, who.DeedApprovalRequestedBy], except: userId, type: "legal_registered", title: `Registered: ${l.LandCode}`, body: "The deed is registered. Post-registration tasks have started.", refId: id }); }
    // The registered deed also goes on record (Mutation picks it from here).
    await pool.request().input("Id", sql.Int, id).input("U", sql.Int, userId).query(`
      IF COL_LENGTH('dbo.LegalRegisteredDeed', 'DeedId') IS NOT NULL AND COLUMNPROPERTY(OBJECT_ID('dbo.LegalRegisteredDeed'), 'DeedId', 'AllowsNull') = 1
        INSERT INTO dbo.LegalRegisteredDeed (LandId, DeedId, RegisteredDeedNo, RegistrationDate, RegistrationOfficeId, DeedFileId, CertifiedCopyStatus, ApprovalStatus, ApprovedAt, IsActive, CreatedBy)
        SELECT LandId, NULL, ISNULL(RegDeedNo, LandCode), CAST(ISNULL(RegFinalDate, RegCompletedAt) AS DATE), RegOfficeId, RegDeedFileId, N'Not Applied', N'Approved', RegCompletedAt, 1, @U
        FROM dbo.LegalLand WHERE LandId = @Id`).catch((e) => console.error("[legal-land] registered deed row:", e.message));
    // The registration is saved as a new version of the land, with its registration details.
    { const flow = require("../landFlow"); const no = (await pool.request().input("Id", sql.Int, id).query("SELECT RegDeedNo FROM dbo.LegalLand WHERE LandId = @Id")).recordset[0]?.RegDeedNo;
      await flow.snapshotVersion(pool, id, userId, `Deed registered${no ? ` — ${no}` : ""}`).catch((e) => console.error("[legal-land] registration version:", e.message)); }
    await recordCompanyTransfer(pool, req, id, fileId);
    await createPostRegTasks(pool, req, id);
    res.json({ message: `${l.LandCode}: deed registered — now in Land & Projects` });
  } catch (err) {
    console.error("[legal-land] deed registration:", err.message);
    res.status(500).json({ error: "Couldn't save" });
  }
});

// PUT /registry-search/:searchId { result, deedNoFound, details, siteName } — correct a saved search.
// DELETE /registry-search/:searchId — remove a wrong entry. Both need the land edit right.
router.put("/registry-search/:searchId", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const sid = idParam(req.params.searchId);
  const b = req.body || {};
  const result = SEARCH_RESULTS.includes(b.result) ? b.result : null;
  if (!sid || !result) return res.status(400).json({ error: "Choose what was found" });
  if (result !== "Clear — no other deed" && result !== "Record not found" && !text(b.details, 2000)) return res.status(400).json({ error: "Write the details found" });
  try {
    const pool = getPool();
    const r = await pool.request().input("S", sql.Int, sid).input("Res", sql.NVarChar(40), result).input("Deed", sql.NVarChar(100), text(b.deedNoFound, 100))
      .input("Det", sql.NVarChar(2000), text(b.details, 2000)).input("Site", sql.NVarChar(200), text(b.siteName, 200)).query(`
        UPDATE dbo.LegalRegistrySearch SET Result = @Res, DeedNoFound = @Deed, Details = @Det, SiteName = @Site
        OUTPUT DELETED.Result AS oldResult, INSERTED.LandId WHERE SearchId = @S`);
    if (!r.recordset.length) return res.status(404).json({ error: "Search not found" });
    await writeAudit(pool, req, { action: "Registry search edited", entityType: "Land Property", entityId: r.recordset[0].LandId, landId: r.recordset[0].LandId, oldValue: { result: r.recordset[0].oldResult }, newValue: { result } });
    res.json({ message: "Search updated" });
  } catch (err) {
    console.error("[legal-land] registry edit:", err.message);
    res.status(500).json({ error: "Couldn't save" });
  }
});

router.delete("/registry-search/:searchId", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const sid = idParam(req.params.searchId);
  if (!sid) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const r = await pool.request().input("S", sql.Int, sid).query("DELETE FROM dbo.LegalRegistrySearch OUTPUT DELETED.LandId, DELETED.Result, DELETED.FinYear WHERE SearchId = @S");
    if (!r.recordset.length) return res.status(404).json({ error: "Search not found" });
    const d = r.recordset[0];
    await writeAudit(pool, req, { action: "Registry search deleted", entityType: "Land Property", entityId: d.LandId, landId: d.LandId, oldValue: { result: d.Result, finYear: d.FinYear } });
    res.json({ message: "Search deleted" });
  } catch (err) {
    console.error("[legal-land] registry delete:", err.message);
    res.status(500).json({ error: "Couldn't delete" });
  }
});


module.exports = router;
