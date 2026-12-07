const express = require("express");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { actorId, isSaAdmin, applyLeadScope } = require("../services/saAccess");
const { requireApprover } = require("../middleware/requireApprover");
const { isApproverFor } = require("../services/approvalService");

const APPROVE = requireApprover("sa-lead-transfers", "lead transfers");
const { alertAssignedMany } = require("../services/saMessaging");

const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
router.use(authMiddleware);

// ── GET / ──────────────────────────────────────────────────────────────────
// Admins and lead-transfer approvers (Approval Setup): all requests. TL: only requests they raised.
router.get("/", requirePageRight("sa-lead-transfers", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const request = pool.request();
    let whereClause = "";
    if (!isSaAdmin(req) && !(await isApproverFor("sa-lead-transfers", actorId(req), req.user?.role))) {
      request.input("ActorId", sql.Int, actorId(req));
      whereClause = "WHERE r.RequestedByUserId = @ActorId";
    }

    const result = await request.query(`
      SELECT
        r.Id,
        r.Status,
        r.RequestNotes,
        r.AdminNotes,
        r.CreatedAt,
        r.ResolvedAt,
        fromTL.name  AS FromTeamLeadName,
        fromTL.email AS FromTeamLeadEmail,
        toTL.name    AS ToTeamLeadName,
        toTL.email   AS ToTeamLeadEmail,
        resolver.name AS ResolvedByName,
        r.FromTeamLeadId,
        r.ToTeamLeadId,
        r.RequestedByUserId,
        (SELECT COUNT(*) FROM dbo.SaLeadTransferRequestItem i WHERE i.TransferRequestId = r.Id)          AS TotalLeads,
        (SELECT COUNT(*) FROM dbo.SaLeadTransferRequestItem i WHERE i.TransferRequestId = r.Id AND i.Transferred = 1) AS TransferredLeads
      FROM dbo.SaLeadTransferRequest r
      LEFT JOIN dbo.Users fromTL   ON fromTL.id   = r.FromTeamLeadId
      LEFT JOIN dbo.Users toTL     ON toTL.id     = r.ToTeamLeadId
      LEFT JOIN dbo.Users resolver ON resolver.id = r.ResolvedBy
      ${whereClause}
      ORDER BY r.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error("[sa-lead-transfers] GET error:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ── GET /:id/items ─────────────────────────────────────────────────────────
// Lead list for a specific request
router.get("/:id/items", requirePageRight("sa-lead-transfers", "view"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const actor = actorId(req);
    const reqCheck = await pool.request().input("Id", sql.Int, id)
      .query("SELECT RequestedByUserId, FromTeamLeadId, ToTeamLeadId FROM dbo.SaLeadTransferRequest WHERE Id = @Id");
    if (!reqCheck.recordset.length) return res.status(404).json({ error: "Transfer request not found" });
    const tr = reqCheck.recordset[0];
    const canSeeAll = isSaAdmin(req) || (await isApproverFor("sa-lead-transfers", actor, req.user?.role));
    if (!canSeeAll && tr.RequestedByUserId !== actor && tr.FromTeamLeadId !== actor && tr.ToTeamLeadId !== actor) {
      return res.status(403).json({ error: "Access denied" });
    }
    const result = await pool.request().input("RequestId", sql.Int, id).query(`
        SELECT
          i.Id,
          i.LeadId,
          i.Transferred,
          l.LeadUid,
          l.CustomerName,
          l.Mobile,
          l.Status      AS LeadStatus,
          l.Classification,
          l.AssignedSalespersonId,
          sp.name       AS CurrentSalesperson
        FROM dbo.SaLeadTransferRequestItem i
        JOIN dbo.SaLead l ON l.Id = i.LeadId
        LEFT JOIN dbo.Users sp ON sp.id = l.AssignedSalespersonId
        WHERE i.TransferRequestId = @RequestId
        ORDER BY l.CustomerName
      `);
    res.json(result.recordset);
  } catch (err) {
    console.error("[sa-lead-transfers] GET /:id/items error:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ── POST / ────────────────────────────────────────────────────────────────
// TL submits a transfer request
router.post("/", requirePageRight("sa-lead-transfers", "create"), async (req, res) => {
  const { ToTeamLeadId, LeadIds, RequestNotes } = req.body;

  if (!ToTeamLeadId || !Number.isFinite(parseInt(ToTeamLeadId)))
    return res.status(400).json({ error: "ToTeamLeadId is required" });
  if (!Array.isArray(LeadIds) || LeadIds.length === 0)
    return res.status(400).json({ error: "At least one lead must be selected" });

  const actor = actorId(req);
  const toTlId = parseInt(ToTeamLeadId, 10);
  if (toTlId === actor) {
    return res.status(400).json({ error: "Cannot transfer leads to yourself" });
  }
  const uniqueLeadIds = [...new Set(LeadIds.map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x) && x > 0))];
  if (!uniqueLeadIds.length) {
    return res.status(400).json({ error: "No valid lead IDs provided" });
  }

  try {
    const pool = getPool();
    const tx = pool.transaction();
    await tx.begin();
    try {
      // Verify destination TL exists and has STL role
      const tlCheck = await tx.request()
        .input("ToTLId", sql.Int, parseInt(ToTeamLeadId))
        .query(`
          SELECT u.id FROM dbo.Users u
          JOIN dbo.Role r ON r.RId = u.RoleId
          WHERE u.id = @ToTLId AND r.RName IN ('sales_team_lead','admin','super_admin')
        `);
      if (!tlCheck.recordset.length)
        throw new Error("Destination user is not a team lead");

      // Insert request header
      const headerResult = await tx.request()
        .input("RequestedByUserId", sql.Int, actor)
        .input("FromTeamLeadId", sql.Int, actor)
        .input("ToTeamLeadId", sql.Int, parseInt(ToTeamLeadId))
        .input("RequestNotes", sql.NVarChar(1000), RequestNotes || null)
        .query(`
          INSERT INTO dbo.SaLeadTransferRequest
            (RequestedByUserId, FromTeamLeadId, ToTeamLeadId, Status, RequestNotes, CreatedAt)
          OUTPUT INSERTED.Id
          VALUES (@RequestedByUserId, @FromTeamLeadId, @ToTeamLeadId, 'Pending', @RequestNotes, GETDATE())
        `);
      const newId = headerResult.recordset[0].Id;

      // Insert items (only active, non-closed leads in caller's scope)
      let insertedCount = 0;
      for (const lid of uniqueLeadIds) {
        const ownReq = tx.request().input("lid", sql.Int, lid);
        const ownScope = applyLeadScope(ownReq, req, "l");
        const validLead = await ownReq.query(`
          SELECT 1 AS ok FROM dbo.SaLead l
          WHERE l.Id = @lid AND l.IsActive = 1 AND l.Status NOT IN ('Converted','Booking','Lost') AND ${ownScope}
        `);
        if (!validLead.recordset.length) continue;
        await tx.request()
          .input("TransferRequestId", sql.Int, newId)
          .input("LeadId", sql.Int, lid)
          .query(`
            INSERT INTO dbo.SaLeadTransferRequestItem (TransferRequestId, LeadId)
            VALUES (@TransferRequestId, @LeadId)
          `);
        insertedCount++;
      }
      if (!insertedCount) {
        throw new Error("None of the selected leads are eligible for transfer");
      }

      await tx.commit();
      res.json({ message: "Transfer request submitted", id: newId });
    } catch (innerErr) {
      await tx.rollback();
      throw innerErr;
    }
  } catch (err) {
    console.error("[sa-lead-transfers] POST error:", err.message);
    res.status(400).json({ error: err.message });
  }
});

// ── POST /:id/approve ──────────────────────────────────────────────────────
// A lead-transfer approver (Approval Setup) approves: reassigns all leads to the destination TL
router.post("/:id/approve", requirePageRight("sa-lead-transfers", "edit"), APPROVE, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const { AdminNotes } = req.body;
  const actor = actorId(req);
  const toTlId = parseInt(ToTeamLeadId, 10);
  if (toTlId === actor) {
    return res.status(400).json({ error: "Cannot transfer leads to yourself" });
  }
  const uniqueLeadIds = [...new Set(LeadIds.map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x) && x > 0))];
  if (!uniqueLeadIds.length) {
    return res.status(400).json({ error: "No valid lead IDs provided" });
  }

  try {
    const pool = getPool();
    const tx = pool.transaction();
    await tx.begin();
    try {
      // Fetch request with lock to prevent concurrent double-approval
      const reqResult = await tx.request()
        .input("Id", sql.Int, id)
        .query("SELECT * FROM dbo.SaLeadTransferRequest WITH (UPDLOCK, HOLDLOCK) WHERE Id = @Id");
      if (!reqResult.recordset.length) throw new Error("Request not found");
      const tfReq = reqResult.recordset[0];
      if (tfReq.Status !== "Pending") throw new Error(`Request is already ${tfReq.Status}`);

      // Fetch items
      const items = await tx.request()
        .input("RequestId", sql.Int, id)
        .query("SELECT LeadId FROM dbo.SaLeadTransferRequestItem WHERE TransferRequestId = @RequestId");

      // Reassign each lead to the destination TL and clear the salesperson —
      // the TL re-distributes via the Distribution module. AssignedToUserId
      // doesn't exist anywhere else in the app (saLeads.js, saDashboard.js,
      // and the scope-check helper saAccess.js all read AssignedTeamLeadId/
      // AssignedSalespersonId) — writing it there made approval a no-op:
      // the request flipped to Approved, but the lead never actually moved
      // and stayed invisible to the new TL's scope query. Clearing
      // AssignedSalespersonId also matters: saAccess.js's scope check gives
      // the OLD salesperson access via that column regardless of
      // AssignedTeamLeadId, so leaving it set would keep them seeing a lead
      // that's supposed to be the new TL's to redistribute.
      for (const item of items.recordset) {
        await tx.request()
          .input("LeadId", sql.Int, item.LeadId)
          .input("ToTLId", sql.Int, tfReq.ToTeamLeadId)
          .query(`
            UPDATE dbo.SaLead SET
              AssignedTeamLeadId   = @ToTLId,
              AssignedSalespersonId = NULL,
              UpdatedAt        = GETDATE()
            WHERE Id = @LeadId
          `);

        await tx.request()
          .input("RequestId", sql.Int, id)
          .input("LeadId", sql.Int, item.LeadId)
          .query(`
            UPDATE dbo.SaLeadTransferRequestItem SET Transferred = 1
            WHERE TransferRequestId = @RequestId AND LeadId = @LeadId
          `);
      }

      // Mark request approved
      await tx.request()
        .input("Id", sql.Int, id)
        .input("AdminNotes", sql.NVarChar(1000), AdminNotes || null)
        .input("ResolvedBy", sql.Int, actor)
        .input("ResolvedAt", sql.DateTime2(3), new Date())
        .query(`
          UPDATE dbo.SaLeadTransferRequest SET
            Status     = 'Approved',
            AdminNotes = @AdminNotes,
            ResolvedBy = @ResolvedBy,
            ResolvedAt = @ResolvedAt,
            UpdatedAt  = GETDATE()
          WHERE Id = @Id
        `);

      await tx.commit();
      res.json({ message: `${items.recordset.length} lead(s) transferred successfully` });
      alertAssignedMany(pool, items.recordset.map((i) => ({ leadId: i.LeadId, userId: tfReq.ToTeamLeadId })));
    } catch (innerErr) {
      await tx.rollback();
      throw innerErr;
    }
  } catch (err) {
    console.error("[sa-lead-transfers] POST /approve error:", err.message);
    res.status(400).json({ error: err.message });
  }
});

// ── POST /:id/reject ───────────────────────────────────────────────────────
router.post("/:id/reject", requirePageRight("sa-lead-transfers", "edit"), APPROVE, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid id" });
  const { AdminNotes } = req.body;
  const actor = actorId(req);
  const toTlId = parseInt(ToTeamLeadId, 10);
  if (toTlId === actor) {
    return res.status(400).json({ error: "Cannot transfer leads to yourself" });
  }
  const uniqueLeadIds = [...new Set(LeadIds.map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x) && x > 0))];
  if (!uniqueLeadIds.length) {
    return res.status(400).json({ error: "No valid lead IDs provided" });
  }

  try {
    const pool = getPool();
    const check = await pool.request().input("Id", sql.Int, id)
      .query("SELECT Status FROM dbo.SaLeadTransferRequest WHERE Id = @Id");
    if (!check.recordset.length) return res.status(404).json({ error: "Request not found" });
    if (check.recordset[0].Status !== "Pending")
      return res.status(400).json({ error: `Request is already ${check.recordset[0].Status}` });

    const upd = await pool.request()
      .input("Id", sql.Int, id)
      .input("AdminNotes", sql.NVarChar(1000), AdminNotes || null)
      .input("ResolvedBy", sql.Int, actor)
      .input("ResolvedAt", sql.DateTime2(3), new Date())
      .query(`
        UPDATE dbo.SaLeadTransferRequest SET
          Status     = 'Rejected',
          AdminNotes = @AdminNotes,
          ResolvedBy = @ResolvedBy,
          ResolvedAt = @ResolvedAt,
          UpdatedAt  = GETDATE()
        WHERE Id = @Id AND Status = 'Pending'
      `);
    if (!upd.rowsAffected[0]) return res.status(409).json({ error: "Request was already resolved" });
    res.json({ message: "Transfer request rejected" });
  } catch (err) {
    console.error("[sa-lead-transfers] POST /reject error:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

module.exports = router;
