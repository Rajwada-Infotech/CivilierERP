"use strict";

const { pageable } = require("../paging");
const { getPool, sql } = require("../../../db");
const { requirePageRight } = require("../../../middleware/requirePageRight");
const { writeAudit } = require("../legalAudit");
const express = require("express");
const projectGuard = require("../projectGuard");
const { LAND_PAGE, idParam, text, isoDate, CLEARANCE_KINDS, CLEARANCE_STATUS, clearanceReady, CLEARANCE_SELECT } = require("./shared");

// LA (Land Acquisition) & ULC (Urban Land Ceiling) clearance.
const router = express.Router();
router.param("id", projectGuard.landParam("auto"));

// ── LA (Land Acquisition) & ULC (Urban Land Ceiling) clearance ─────────────────────────────────────────────────
// Tracked per land: Apply (date + application no.) → Obtain (date + certificate no.) or Reject. The certificate copy is
// attached at Post-Registration once the clearance is obtained. Every change is written to the audit trail.
const clearanceRows = async (pool, landId) => {
  const rows = (await pool.request().input("Id", sql.Int, landId).query(`${CLEARANCE_SELECT} WHERE c.LandId = @Id`)).recordset;
  // Expiry date and the step history (migration 712), when present.
  const extra = await pool.request().input("Id", sql.Int, landId).query(`
    IF COL_LENGTH('dbo.LegalLandClearance', 'ExpiryDate') IS NOT NULL
      EXEC sp_executesql N'SELECT Kind, CONVERT(char(10), ExpiryDate, 23) AS ExpiryDate FROM dbo.LegalLandClearance WHERE LandId = @I', N'@I INT', @I = @Id;
    ELSE SELECT CAST(NULL AS NVARCHAR(10)) AS Kind, NULL AS ExpiryDate WHERE 1 = 0;
    IF OBJECT_ID('dbo.LegalLandClearanceEvent','U') IS NOT NULL
      SELECT e.Kind, e.Status, CONVERT(char(10), e.EventDate, 23) AS EventDate, e.RefNo, e.Remarks, e.FileId, e.CreatedAt, u.name AS ByName
      FROM dbo.LegalLandClearanceEvent e LEFT JOIN dbo.users u ON u.id = e.CreatedBy WHERE e.LandId = @Id ORDER BY e.EventId;
    ELSE SELECT CAST(NULL AS NVARCHAR(10)) AS Kind WHERE 1 = 0;`).catch(() => ({ recordsets: [[], []] }));
  const [exp, events] = [extra.recordsets[0] || [], extra.recordsets[1] || []];
  return Object.keys(CLEARANCE_KINDS).map((k) => rows.find((r) => r.Kind === k) || { ClearanceId: null, LandId: landId, Kind: k, Status: "Not Applied" })
    .map((r) => ({ ...r, Label: CLEARANCE_KINDS[r.Kind], ExpiryDate: exp.find((x) => x.Kind === r.Kind)?.ExpiryDate ?? null,
      Events: events.filter((x) => x.Kind === r.Kind) }));
};

// GET /clearance/list — pipeline step between Deed Process and Deed Registration: every land from Deed Process on.
router.get("/clearance/list", requirePageRight(LAND_PAGE, "view"), pageable("lands"), async (_req, res) => {
  try {
    const pool = getPool();
    if (!(await clearanceReady(pool))) return res.json({ lands: [], statuses: CLEARANCE_STATUS });
    const lands = (await pool.request().query(`
      SELECT l.LandId, l.LandCode, l.LandName, l.ProjectId, l.WorkflowStatus, d.DistrictName, m.MouzaName
      FROM dbo.LegalLand l LEFT JOIN dbo.LegalDistrict d ON d.DistrictId = l.DistrictId LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId
      WHERE l.IsActive = 1 AND l.WorkflowStatus IN (N'Deed Process', N'Deed Completed', N'Registered')
      ORDER BY CASE l.WorkflowStatus WHEN N'Deed Process' THEN 0 WHEN N'Deed Completed' THEN 1 ELSE 2 END, l.LandCode`)).recordset;
    const rows = (await pool.request().query(CLEARANCE_SELECT)).recordset;
    res.json({ statuses: CLEARANCE_STATUS, lands: lands.map((l) => ({ ...l,
      clearances: Object.keys(CLEARANCE_KINDS).map((k) => ({ Kind: k, Label: CLEARANCE_KINDS[k], Status: "Not Applied", LandId: l.LandId, ...rows.find((c) => c.LandId === l.LandId && c.Kind === k) })) })) });
  } catch (err) {
    console.error("[legal-land] clearance list:", err.message);
    res.status(500).json({ error: "Couldn't load LA / ULC clearance" });
  }
});

// GET /:id/clearance — the land's LA and ULC clearance.
router.get("/:id/clearance", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const landId = idParam(req.params.id);
  if (!landId) return res.status(400).json({ error: "Invalid land" });
  try {
    const pool = getPool();
    if (!(await clearanceReady(pool))) return res.json({ items: [], statuses: CLEARANCE_STATUS });
    res.json({ items: await clearanceRows(pool, landId), statuses: CLEARANCE_STATUS });
  } catch (err) {
    console.error("[legal-land] clearance get:", err.message);
    res.status(500).json({ error: "Couldn't load LA / ULC clearance" });
  }
});

// POST /:id/clearance/:kind { action: apply | progress | obtain | reject | attach, date, refNo, remarks, fileId }
router.post("/:id/clearance/:kind", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const landId = idParam(req.params.id);
  const kind = String(req.params.kind || "").toUpperCase();
  const b = req.body || {};
  if (!landId || !CLEARANCE_KINDS[kind]) return res.status(400).json({ error: "Invalid clearance" });
  const date = isoDate(b.date);
  const refNo = text(b.refNo, 100);
  const remarks = text(b.remarks, 1000);
  const fileId = b.fileId ? idParam(b.fileId) : null;
  try {
    const pool = getPool();
    if (!(await clearanceReady(pool))) return res.status(409).json({ error: "LA / ULC clearance is not set up on this database yet" });
    const prev = (await clearanceRows(pool, landId)).find((r) => r.Kind === kind);
    let set;
    const st = prev.Status;
    const act = { progress: "review", obtain: "approve" }[b.action] || b.action; // older names
    const expiry = isoDate(b.expiryDate);
    switch (act) {
      case "na":
        if (!remarks) return res.status(400).json({ error: "Write why it is not applicable" });
        set = { Status: "Not Applicable" };
        break;
      case "apply":
        if (!date) return res.status(400).json({ error: "Enter the application date" });
        if (!["Not Applied", "Rejected", "Expired", "Not Applicable"].includes(st)) return res.status(409).json({ error: `Already ${st.toLowerCase()}` });
        set = { Status: "Application Submitted", AppliedOn: date, ApplicationNo: refNo ?? null, ObtainedOn: null, CertificateNo: null, ExpiryDate: null };
        break;
      case "review":
        if (!["Application Submitted", "Query Replied"].includes(st)) return res.status(409).json({ error: "Only a submitted application (or a replied query) goes under review" });
        set = { Status: "Under Review" };
        break;
      case "query":
        if (!["Application Submitted", "Under Review", "Query Replied"].includes(st)) return res.status(409).json({ error: "Apply first" });
        if (!remarks) return res.status(400).json({ error: "Write the query raised by the office" });
        set = { Status: "Query Raised" };
        break;
      case "reply":
        if (st !== "Query Raised") return res.status(409).json({ error: "No query is open" });
        if (!remarks) return res.status(400).json({ error: "Write what was replied" });
        set = { Status: "Query Replied" };
        break;
      case "approve":
        if (!["Application Submitted", "Under Review", "Query Replied"].includes(st)) return res.status(409).json({ error: "Apply first" });
        if (!date) return res.status(400).json({ error: "Enter the approval date" });
        if (prev.AppliedOn && date < prev.AppliedOn) return res.status(400).json({ error: "Approval date can't be before the application date" });
        if (expiry && expiry <= date) return res.status(400).json({ error: "Expiry must be after the approval date" });
        set = { Status: "Approved", ObtainedOn: date, CertificateNo: refNo ?? prev.CertificateNo ?? null, ExpiryDate: expiry ?? null };
        break;
      case "reject":
        if (!remarks) return res.status(400).json({ error: "Write the reason" });
        set = { Status: "Rejected" };
        break;
      case "expire":
        if (st !== "Approved") return res.status(409).json({ error: "Only an approved clearance can expire" });
        set = { Status: "Expired" };
        break;
      case "attach":
        if (st !== "Approved") return res.status(409).json({ error: "Attach the certificate once the clearance is approved" });
        if (!fileId) return res.status(400).json({ error: "Choose the file" });
        set = {};
        break;
      default:
        return res.status(400).json({ error: "Invalid action" });
    }
    const r = pool.request().input("Id", sql.Int, landId).input("K", sql.NVarChar(10), kind)
      .input("S", sql.NVarChar(30), set.Status ?? prev.Status)
      .input("A", sql.Date, "AppliedOn" in set ? set.AppliedOn : prev.AppliedOn ?? null)
      .input("An", sql.NVarChar(100), "ApplicationNo" in set ? set.ApplicationNo : prev.ApplicationNo ?? null)
      .input("O", sql.Date, "ObtainedOn" in set ? set.ObtainedOn : prev.ObtainedOn ?? null)
      .input("Cn", sql.NVarChar(100), "CertificateNo" in set ? set.CertificateNo : prev.CertificateNo ?? null)
      .input("R", sql.NVarChar(1000), remarks ?? prev.Remarks ?? null)
      .input("F", sql.Int, fileId ?? prev.FileId ?? null)
      .input("X", sql.Date, "ExpiryDate" in set ? set.ExpiryDate : prev.ExpiryDate ?? null)
      .input("U", sql.Int, req.user?.userId || null);
    const hasX = !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLandClearance', 'ExpiryDate') AS c")).recordset[0].c;
    await r.query(`
      IF NOT EXISTS (SELECT 1 FROM dbo.LegalLand WHERE LandId = @Id AND IsActive = 1) THROW 50001, 'Land not found', 1;
      MERGE dbo.LegalLandClearance AS t USING (SELECT @Id AS LandId, @K AS Kind) AS s ON t.LandId = s.LandId AND t.Kind = s.Kind
      WHEN MATCHED THEN UPDATE SET Status = @S, AppliedOn = @A, ApplicationNo = @An, ObtainedOn = @O, CertificateNo = @Cn, Remarks = @R, FileId = @F${hasX ? ", ExpiryDate = @X" : ""}, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (LandId, Kind, Status, AppliedOn, ApplicationNo, ObtainedOn, CertificateNo, Remarks, FileId, UpdatedBy, UpdatedAt)
        VALUES (@Id, @K, @S, @A, @An, @O, @Cn, @R, @F, @U, SYSUTCDATETIME());`);
    // Every step is kept as its own event (the clearance row holds only the latest state).
    await pool.request().input("L", sql.Int, landId).input("K", sql.NVarChar(10), kind).input("S", sql.NVarChar(30), set.Status ?? `${st} · certificate`)
      .input("D", sql.Date, date ?? null).input("Rf", sql.NVarChar(100), refNo ?? null).input("Rm", sql.NVarChar(1000), remarks ?? null).input("F", sql.Int, fileId ?? null).input("U", sql.Int, req.user?.userId || null)
      .query("IF OBJECT_ID('dbo.LegalLandClearanceEvent','U') IS NOT NULL INSERT INTO dbo.LegalLandClearanceEvent (LandId, Kind, Status, EventDate, RefNo, Remarks, FileId, CreatedBy) VALUES (@L, @K, @S, @D, @Rf, @Rm, @F, @U)");
    const verb = { na: "marked not applicable", apply: "application submitted", review: "under review", query: "query raised", reply: "query replied", approve: "approved", reject: "rejected", expire: "expired", attach: "certificate attached" }[act];
    await writeAudit(pool, req, { action: `${kind} clearance ${verb}`, entityType: "Land Property", entityId: landId, landId,
      oldValue: { status: prev.Status }, newValue: { status: set.Status ?? prev.Status, date, refNo }, remarks, documentRef: fileId ? `File ${fileId}` : null });
    { const who = (await pool.request().input("Id", sql.Int, landId).query("SELECT LandCode, CreatedBy, FinalVerifiedBy, DeedApprovalRequestedBy FROM dbo.LegalLand WHERE LandId = @Id")).recordset[0] || {};
      await require("../../../services/legalNotify").notify(pool, { users: [who.CreatedBy, who.FinalVerifiedBy, who.DeedApprovalRequestedBy], except: req.user?.userId, type: "legal_clearance", title: `${kind} clearance ${verb}: ${who.LandCode ?? ""}`, body: remarks ? String(remarks).slice(0, 300) : `${kind} clearance is now ${set.Status ?? prev.Status}.`, refId: landId }); }
    res.json({ message: `${kind} clearance ${verb}`, items: await clearanceRows(pool, landId) });
  } catch (err) {
    if (err.number === 50001) return res.status(404).json({ error: "Land not found" });
    console.error("[legal-land] clearance save:", err.message);
    res.status(500).json({ error: "Couldn't save" });
  }
});


module.exports = router;
