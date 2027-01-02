const express = require("express");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { actorId, isSaAdmin, applyLeadScope, salesKindFinder } = require("../services/saAccess");
const { hasFullAccess } = require("../middleware/role");
const { requireApprover } = require("../middleware/requireApprover");
const { isApproverFor } = require("../services/approvalService");
const { INDIA_MONTH_SQL, dayStartSql, utcAtSql, CLOSED_LEAD_SQL, LATEST_FOLLOWUP_SQL, distributableStatus, openVisitSql, stageChangeSql } = require("../constants/saStatuses");

const APPROVE = requireApprover("sa-lead-transfers", "lead transfers");
const { alertAssignedMany } = require("../services/saMessaging");

const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
router.use(authMiddleware);

// ── GET / ──────────────────────────────────────────────────────────────────
// One page of requests, with how many there are of each status and what a request changes: the open leads of both teams now,
// and how many would move. Admins and lead-transfer approvers (Approval Setup): all requests. TL: only requests they raised.
const STATUSES = ["Pending", "Approved", "Rejected"];
const MONTH = dayStartSql(INDIA_MONTH_SQL);
router.get("/", requirePageRight("sa-lead-transfers", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const seesAll = isSaAdmin(req) || (await isApproverFor("sa-lead-transfers", actorId(req), req.user?.role));
    const mine = (r) => (seesAll ? "1=1" : (r.input("ActorId", sql.Int, actorId(req)), "r.RequestedByUserId = @ActorId"));
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;
    const size = Math.min(Math.max(parseInt(req.query.pageSize) || 10, 1), 100);
    const month = req.query.month === "1" && status && status !== "Pending";
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const [rowsReq, sumReq] = [pool.request(), pool.request()];
    if (status) rowsReq.input("Status", sql.NVarChar(20), status);
    const openOf = (lead) => `(SELECT COUNT(*) FROM dbo.SaLead l WHERE l.IsActive = 1 AND l.AssignedTeamLeadId = ${lead} AND l.Status NOT IN ${CLOSED_LEAD_SQL})`;
    const leadsOf = (where = "") => `(SELECT COUNT(*) FROM dbo.SaLeadTransferRequestItem i JOIN dbo.SaLead l ON l.Id = i.LeadId WHERE i.TransferRequestId = r.Id${where})`;
    const [rows, sums] = await Promise.all([
      rowsReq.query(`
        SELECT r.Id, r.Status, r.RequestNotes, r.AdminNotes, ${utcAtSql("r.CreatedAt")} AS CreatedAt, ${utcAtSql("r.ResolvedAt")} AS ResolvedAt, r.FromTeamLeadId, r.ToTeamLeadId, r.RequestedByUserId,
          fromTL.name AS FromTeamLeadName, toTL.name AS ToTeamLeadName, resolver.name AS ResolvedByName,
          ${leadsOf()} AS TotalLeads, ${leadsOf(" AND i.Transferred = 1")} AS TransferredLeads,
          CASE WHEN r.Status = 'Pending' THEN ${leadsOf(` AND l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL}`)} END AS CanMove,
          CASE WHEN r.Status = 'Pending' THEN ${leadsOf(` AND l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND l.AssignedTeamLeadId = r.FromTeamLeadId`)} END AS LeavingFrom,
          CASE WHEN r.Status = 'Pending' THEN ${leadsOf(` AND l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND ISNULL(l.AssignedTeamLeadId, 0) <> r.ToTeamLeadId`)} END AS JoiningTo,
          CASE WHEN r.Status = 'Pending' THEN ${openOf("r.FromTeamLeadId")} END AS FromOpen, CASE WHEN r.Status = 'Pending' THEN ${openOf("r.ToTeamLeadId")} END AS ToOpen
        FROM dbo.SaLeadTransferRequest r
        LEFT JOIN dbo.Users fromTL ON fromTL.id = r.FromTeamLeadId
        LEFT JOIN dbo.Users toTL ON toTL.id = r.ToTeamLeadId
        LEFT JOIN dbo.Users resolver ON resolver.id = r.ResolvedBy
        WHERE ${mine(rowsReq)} ${status ? "AND r.Status = @Status" : ""} ${month ? `AND r.ResolvedAt >= ${MONTH}` : ""}
        ORDER BY CASE WHEN r.Status = 'Pending' THEN 0 ELSE 1 END, CASE WHEN r.Status = 'Pending' THEN r.CreatedAt END, r.CreatedAt DESC, r.Id DESC
        OFFSET ${(page - 1) * size} ROWS FETCH NEXT ${size} ROWS ONLY`),
      sumReq.query(`
        SELECT COUNT(*) AS Total, ${STATUSES.map((x) => `ISNULL(SUM(CASE WHEN r.Status = '${x}' THEN 1 ELSE 0 END), 0) AS ${x}`).join(", ")},
          ${["Approved", "Rejected"].map((x) => `ISNULL(SUM(CASE WHEN r.Status = '${x}' AND r.ResolvedAt >= ${MONTH} THEN 1 ELSE 0 END), 0) AS ${x}Month`).join(", ")},
          ${utcAtSql("MIN(CASE WHEN r.Status = 'Pending' THEN r.CreatedAt END)")} AS Oldest,
          ISNULL(SUM(CASE WHEN r.Status = 'Pending' THEN n.Leads END), 0) AS PendingLeads
        FROM dbo.SaLeadTransferRequest r
        OUTER APPLY (SELECT COUNT(*) AS Leads FROM dbo.SaLeadTransferRequestItem i WHERE i.TransferRequestId = r.Id) n
        WHERE ${mine(sumReq)}`),
    ]);
    const figures = sums.recordset[0] ?? {};
    res.json({ rows: rows.recordset, total: (status ? figures[month ? `${status}Month` : status] : figures.Total) ?? 0, figures });
  } catch (err) {
    console.error("[sa-lead-transfers] GET error:", err.message);
    res.status(500).json({ error: "Couldn't load the transfer requests." });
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
      return res.status(403).json({ error: "Only the people in this transfer (who asked, and both team leads), its approvers and admins can see it." });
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
          l.AssignedSalespersonId, l.BudgetMin, l.BudgetMax, l.BhkPreference, l.PropertyType,
          sp.name       AS CurrentSalesperson,
          CASE WHEN l.Status NOT IN ${CLOSED_LEAD_SQL} THEN last.NextFollowupDate END AS NextFollowupDate, v.PreferredDate AS VisitDate
        FROM dbo.SaLeadTransferRequestItem i
        JOIN dbo.SaLead l ON l.Id = i.LeadId
        ${LATEST_FOLLOWUP_SQL}
        OUTER APPLY (SELECT TOP 1 sv.PreferredDate FROM dbo.SaSiteVisit sv WHERE sv.LeadId = l.Id AND ${openVisitSql("sv.")} ORDER BY sv.PreferredDate) v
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
      // The destination must be a team lead, or an admin.
      const tlCheck = await tx.request()
        .input("ToTLId", sql.Int, parseInt(ToTeamLeadId))
        .query(`
          SELECT u.id AS Id, r.RName AS Role FROM dbo.Users u
          JOIN dbo.Role r ON r.RId = u.RoleId
          WHERE u.id = @ToTLId
        `);
      const to = tlCheck.recordset[0];
      if (!to || !(hasFullAccess(to.Role) || (await salesKindFinder())(to.Id, to.Role) === "lead"))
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
      // The status goes back to Assigned (as saTeams.js does when a member's
      // leads are released): Distribution only lists Assigned leads, so one
      // already Contacted would otherwise sit with nobody. A lead that was
      // converted, booked or lost since the request stays as it is.
      const moved = [];
      for (const item of items.recordset) {
        const upd = await tx.request()
          .input("LeadId", sql.Int, item.LeadId)
          .input("ToTLId", sql.Int, tfReq.ToTeamLeadId)
          .input("Status", sql.NVarChar(30), distributableStatus(2))
          .input("lid", sql.Int, item.LeadId)
          .input("by", sql.Int, actor)
          .query(`
            SET NOCOUNT ON;
            ${stageChangeSql("@Status", "@by", `l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL}`)}
            SET NOCOUNT OFF;
            UPDATE dbo.SaLead SET
              AssignedTeamLeadId   = @ToTLId,
              AssignedSalespersonId = NULL,
              Status           = @Status,
              UpdatedAt        = GETDATE()
            WHERE Id = @LeadId AND IsActive = 1 AND Status NOT IN ${CLOSED_LEAD_SQL}
          `);
        if (!upd.rowsAffected[0]) continue;
        moved.push(item);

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
        .query(`
          UPDATE dbo.SaLeadTransferRequest SET
            Status     = 'Approved',
            AdminNotes = @AdminNotes,
            ResolvedBy = @ResolvedBy,
            ResolvedAt = SYSDATETIME(),
            UpdatedAt  = GETDATE()
          WHERE Id = @Id
        `);

      await tx.commit();
      res.json({ message: `${moved.length} lead(s) transferred successfully` });
      alertAssignedMany(pool, moved.map((i) => ({ leadId: i.LeadId, userId: tfReq.ToTeamLeadId })));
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
      .query(`
        UPDATE dbo.SaLeadTransferRequest SET
          Status     = 'Rejected',
          AdminNotes = @AdminNotes,
          ResolvedBy = @ResolvedBy,
          ResolvedAt = SYSDATETIME(),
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
