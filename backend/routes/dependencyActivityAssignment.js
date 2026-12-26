const express = require("express");
const { isSuperAdmin: isSuperAdminRole } = require("../middleware/role");
const { approvesEveryStep } = require("../middleware/role");
const router = express.Router();

// ── "Auto Name" search ───────────────────────────────────────────────────────
// An activity's Auto Name is "<flat>, <room> and <activity>" (e.g. "NS/n1/101, Hall Room and
// 2.1 Column and Beam Fiver net Fix"). Searching splits what was typed into words (dropping the
// joining "and") and requires EVERY word to match somewhere in the activity, flat, room, tower,
// project, chain alias (or, where asked, an engineer's name) — so a whole Auto Name or any pieces of
// it, in any order, finds the activity. A single word behaves exactly as the old search did.
function searchTokens(search) {
  return String(search || "").toLowerCase().split(/[\s,>]+/).filter((t) => t && t !== "and").slice(0, 8);
}
function bindSearchTokens(request, tokens) {
  tokens.forEach((t, i) => request.input(`st${i}`, sql.NVarChar(200), `%${t.replace(/[[\]%_]/g, (c) => `[${c}]`)}%`));
}
// SQL (no leading AND) matching every token; `withEngineer` also lets a token match an engineer's name.
function tokenSearchCond(tokens, withEngineer) {
  return tokens
    .map((_, i) => `(
        am.activity_name LIKE @st${i} OR dm.Alias LIKE @st${i} OR ep.name LIKE @st${i} OR
        bm.BlockName LIKE @st${i} OR um.UnitName LIKE @st${i} OR rm.RoomName LIKE @st${i}${
          withEngineer
            ? ` OR EXISTS (SELECT 1 FROM dbo.DependencyActivityEngineer sdae JOIN dbo.users su ON su.id = sdae.EngineerId
                WHERE sdae.AssignmentId = daa.Id AND su.name LIKE @st${i})`
            : ""
        }
      )`)
    .join(" AND ");
}

const multer = require("multer");
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { projectPredicate, projectAllowed } = require("../services/projectScope");
const { invalidateThread } = require("../services/activityThread");
const { layoutStackForRoom } = require("../services/layoutDrawings");
const { findOrCreateTag } = require("./dprTagMaster");
const { bumpCacheVersion } = require("../redis");
const { makeColumnProbe } = require("../services/columnProbe");
const { cache } = require("../middleware/cache");
// ResumedAt arrives with migration 536; this code must keep working on a server that hasn't run it.
const hasResumedAt = makeColumnProbe("dbo.DependencyActivityAssignment", "ResumedAt");

// ── Project scoping ──────────────────────────────────────────────────────────
// A rung / checkpoint / checkpoint-update belongs to the project of its
// Dependency chain (dbo.DependencyMaster.ProjectId). A restricted user is
// refused anything outside their assigned projects.
const RUNG_TO_PROJECT = `
  FROM dbo.DependencyMasterActivity dma
  JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId`;
const projectGuard = (sqlText) => async (req, res, next, value) => {
  if (!req.projectScope) return next();
  const id = parseInt(value, 10);
  if (!Number.isFinite(id)) return next();
  try {
    const r = await getPool().request().input("id", sql.Int, id).query(sqlText);
    if (r.recordset.length && !projectAllowed(req.projectScope, r.recordset[0].ProjectId)) {
      return res.status(403).json({ error: "You don't have access to this project." });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
router.param("rungId", projectGuard(`SELECT dm.ProjectId ${RUNG_TO_PROJECT} WHERE dma.Id = @id`));
// A retired chain (its room / unit removed, or a villa conversion undone) takes
// no more work: allocating, reporting or approving a step on it would record
// progress against something that no longer exists. Reading it stays allowed.
router.param("rungId", async (req, res, next, value) => {
  if (req.method === "GET") return next();
  const id = parseInt(value, 10);
  if (!Number.isFinite(id)) return next();
  try {
    const r = await getPool().request().input("id", sql.Int, id).query(`SELECT dm.IsActive, dm.Alias ${RUNG_TO_PROJECT} WHERE dma.Id = @id`);
    if (r.recordset.length && !r.recordset[0].IsActive) {
      return res.status(409).json({ error: `"${r.recordset[0].Alias}" has been retired — no more work can be recorded on it.` });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
const CHECKPOINT_TO_PROJECT = `
  FROM dbo.DependencyActivityCheckpoint cp
  JOIN dbo.DependencyActivityAssignment daa ON daa.Id = cp.AssignmentId
  JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
  JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId`;
router.param("cpId", projectGuard(`SELECT dm.ProjectId ${CHECKPOINT_TO_PROJECT} WHERE cp.Id = @id`));
// Only /checkpoint-update/:id uses :id in this router.
router.param("id", projectGuard(`SELECT dm.ProjectId ${CHECKPOINT_TO_PROJECT}
  JOIN dbo.DependencyActivityCheckpointUpdate cu ON cu.AssignmentCheckpointId = cp.Id WHERE cu.Id = @id`));
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const PHOTO_MIME_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif"]);
const PHOTO_PHASES = new Set(["before", "after"]);

// Same definitions as the Civil Work DPR dashboard's counts (civilworkdprDashboard.js).
const OVERDUE_COND = "daa.Status IN ('ALLOCATED','IN_PROGRESS','HOLD','REWORK') AND daa.EndDate BETWEEN '2000-01-01' AND DATEADD(DAY, -1, CAST(GETDATE() AS DATE))";
const AWAITING_APPROVAL_COND = "daa.Status = 'COMPLETED' AND EXISTS (SELECT 1 FROM dbo.DependencyActivityQc qca WHERE qca.AssignmentId = daa.Id AND qca.Decision = 'APPROVED')";
const AWAITING_QC_COND = "daa.Status = 'COMPLETED' AND NOT EXISTS (SELECT 1 FROM dbo.DependencyActivityQc qca WHERE qca.AssignmentId = daa.Id AND qca.Decision = 'APPROVED')";
// Not checked yet though the activity's own end date has passed (QC has no due date of its own).
const QC_OVERDUE_COND = `${AWAITING_QC_COND} AND daa.EndDate BETWEEN '2000-01-01' AND DATEADD(DAY, -1, CAST(GETDATE() AS DATE))`;
const STATUS_VALUES = new Set(["PENDING", "ALLOCATED", "IN_PROGRESS", "HOLD", "CANCELLED", "APPROVED", "REWORK", "COMPLETED"]);
const SOURCE_VALUES = new Set(["CONTRACTOR", "DEVELOPER"]);

// A chain's rungs are strictly linear (dependencyMaster.js's own header
// comment) — a rung may be allocated only once every rung before it
// (by SequenceNo, same DependencyMasterId) is done. Reporting is not gated. "Done" means
// Completed, Approved, or Cancelled (a cancelled predecessor can't block
// the chain forever). Returns a user-facing error string, or null when
// the rung is clear to proceed (no predecessor, or chain not found).
const DONE_PREDECESSOR_STATUSES = ["COMPLETED", "APPROVED", "CANCELLED"];
async function predecessorBlockReason(pool, rungId) {
  const row = (await pool.request().input("rungId", sql.Int, rungId).query(`
    SELECT dma.DependencyMasterId, dma.SequenceNo FROM dbo.DependencyMasterActivity dma WHERE dma.Id = @rungId
  `)).recordset[0];
  if (!row) return null;
  const pred = (await pool.request().input("chainId", sql.Int, row.DependencyMasterId).input("seq", sql.Int, row.SequenceNo).query(`
    SELECT TOP 1 pdma.Id, am.activity_name AS activityName, ISNULL(pdaa.Status, 'PENDING') AS status
    FROM dbo.DependencyMasterActivity pdma
    LEFT JOIN dbo.DependencyActivityAssignment pdaa ON pdaa.DependencyMasterActivityId = pdma.Id AND pdaa.IsCurrent = 1
    LEFT JOIN dbo.ActivityMaster am ON am.Id = pdma.ActivityId
    WHERE pdma.DependencyMasterId = @chainId AND pdma.SequenceNo < @seq AND pdma.SequenceNo >= 0
    ORDER BY pdma.SequenceNo DESC
  `)).recordset[0];
  if (!pred || DONE_PREDECESSOR_STATUSES.includes(pred.status)) return null;
  return `${pred.activityName || "The previous step"} must be completed first (currently ${pred.status})`;
}
// Activity Priority set on the Work Allocation form (dbo.DependencyActivityAssignment.Priority; NULL = none).
const PRIORITY_VALUES = new Set(["Low", "High", "Urgent", "Very Urgent"]);

// Rework forks a brand-new assignment attempt instead of mutating the
// rejected one in place (see migration 488's own comment) — the redo goes
// through the exact same Work Allocation -> Reporting -> QC -> Approval
// pipeline as a fresh activity, while the rejected attempt is kept,
// untouched, as history. Called from inside an already-open transaction
// by both the QC decision route (QC's own REWORK decision) and POST
// /:rungId/approval/reject (an approver rejecting a Completed, QC-passed
// activity instead of clearing it).
async function forkAssignmentForRework(tx, oldAssignmentId, rungId, reason, source, actor) {
  const old = (await new sql.Request(tx).input("id", sql.Int, oldAssignmentId).query(`
    SELECT AttemptNo, LabourSource, MaterialSource, LabourContractorId, MaterialContractorId,
           Description, ApprovalLevelsJson, Priority
    FROM dbo.DependencyActivityAssignment WHERE Id = @id
  `)).recordset[0];

  // Freeze the rejected attempt as history — no longer the current one,
  // and marked with why/how it was sent back.
  await new sql.Request(tx)
    .input("id", sql.Int, oldAssignmentId)
    .input("reason", sql.NVarChar(1000), reason || null)
    .input("source", sql.NVarChar(20), source)
    .input("by", sql.NVarChar(200), actor)
    .query(`
      UPDATE dbo.DependencyActivityAssignment
      SET IsCurrent = 0, ReworkReason = @reason, ReworkSource = @source, UpdatedBy = @by, UpdatedAt = SYSDATETIME()
      WHERE Id = @id
    `);

  // The new attempt starts the whole Work Allocation cycle over — PENDING,
  // no progress, no dates — but keeps whatever describes the WORK itself
  // (labour/material source, description, the approval setup) so Work
  // Allocation opens pre-filled rather than blank.
  const ins = await new sql.Request(tx)
    .input("rungId", sql.Int, rungId)
    .input("attemptNo", sql.Int, (old?.AttemptNo || 1) + 1)
    .input("reworkFrom", sql.Int, oldAssignmentId)
    .input("labourSource", sql.NVarChar(20), old?.LabourSource || null)
    .input("materialSource", sql.NVarChar(20), old?.MaterialSource || null)
    .input("labourContractorId", sql.Int, old?.LabourContractorId ?? null)
    .input("materialContractorId", sql.Int, old?.MaterialContractorId ?? null)
    .input("description", sql.NVarChar(500), old?.Description || null)
    .input("approvalLevelsJson", sql.NVarChar(sql.MAX), old?.ApprovalLevelsJson || "[]")
    .input("priority", sql.NVarChar(20), old?.Priority || null)
    .input("by", sql.NVarChar(200), actor)
    .query(`
      INSERT INTO dbo.DependencyActivityAssignment
        (DependencyMasterActivityId, Status, AttemptNo, ReworkFromAssignmentId,
         LabourSource, MaterialSource, LabourContractorId, MaterialContractorId,
         Description, ApprovalLevelsJson, Priority, CreatedBy)
      OUTPUT INSERTED.Id AS id
      VALUES (@rungId, 'PENDING', @attemptNo, @reworkFrom,
              @labourSource, @materialSource, @labourContractorId, @materialContractorId,
              @description, @approvalLevelsJson, @priority, @by)
    `);
  const newAssignmentId = ins.recordset[0].id;

  // Carry forward materials, engineers and QC assignees — the redo is the
  // same scope of work, same people responsible, just a fresh attempt at
  // it. Work Allocation opens pre-filled and can still be changed there.
  await new sql.Request(tx).input("old", sql.Int, oldAssignmentId).input("new", sql.Int, newAssignmentId).query(`
    INSERT INTO dbo.DependencyActivityMaterial (AssignmentId, ItemId, Quantity)
    SELECT @new, ItemId, Quantity FROM dbo.DependencyActivityMaterial WHERE AssignmentId = @old
  `);
  await new sql.Request(tx).input("old", sql.Int, oldAssignmentId).input("new", sql.Int, newAssignmentId).query(`
    INSERT INTO dbo.DependencyActivityEngineer (AssignmentId, EngineerId)
    SELECT @new, EngineerId FROM dbo.DependencyActivityEngineer WHERE AssignmentId = @old
  `);
  await new sql.Request(tx).input("old", sql.Int, oldAssignmentId).input("new", sql.Int, newAssignmentId).query(`
    INSERT INTO dbo.DependencyActivityQcAssignee (AssignmentId, QcUserId)
    SELECT @new, QcUserId FROM dbo.DependencyActivityQcAssignee WHERE AssignmentId = @old
  `);
  // Sent back by Quality Check: the checkpoints that passed (Good / Excellent) stay ticked on the
  // new attempt; only the ones rated Poor were un-ticked (by the QC decision, just before this) and
  // are the ones to redo — Work Allocation flags those. A rework from an Approval rejection has no
  // per-checkpoint verdict, so that attempt re-seeds its checklist fresh from the template instead.
  if (source === "QC") {
    await new sql.Request(tx).input("old", sql.Int, oldAssignmentId).input("new", sql.Int, newAssignmentId).query(`
      INSERT INTO dbo.DependencyActivityCheckpoint
        (AssignmentId, CheckpointId, FieldName, SortOrder, MinWaitDays, IsDaily, IsChecked, CheckedAt, CheckedBy)
      SELECT @new, c.CheckpointId, c.FieldName, c.SortOrder, c.MinWaitDays, c.IsDaily,
             -- ticked if it was, or if Quality Check passed it (Good / Excellent); a Poor one is not
             CASE WHEN c.IsChecked = 1 OR EXISTS (
                    SELECT 1 FROM dbo.DependencyActivityQcCheck ck
                    WHERE ck.AssignmentCheckpointId = c.Id AND ck.Passed = 1
                      AND ck.QcId = (SELECT TOP 1 q.Id FROM dbo.DependencyActivityQc q WHERE q.AssignmentId = @old ORDER BY q.QcAt DESC, q.Id DESC)
                  ) THEN 1 ELSE 0 END,
             c.CheckedAt, c.CheckedBy
      FROM dbo.DependencyActivityCheckpoint c WHERE c.AssignmentId = @old
    `);
  }

  // Restored after a cancel: the work is the same allocation, started over — same checklist with
  // nothing ticked, the planned dates kept, and back at Allocated (Pending if nobody is on it) with
  // the bar at 0, so it is reported up to Completed again and then goes through QC / Approval afresh.
  if (source === "RESTORE") {
    await new sql.Request(tx).input("old", sql.Int, oldAssignmentId).input("new", sql.Int, newAssignmentId).query(`
      INSERT INTO dbo.DependencyActivityCheckpoint
        (AssignmentId, CheckpointId, FieldName, SortOrder, MinWaitDays, IsDaily, IsChecked)
      SELECT @new, c.CheckpointId, c.FieldName, c.SortOrder, c.MinWaitDays, c.IsDaily, 0
      FROM dbo.DependencyActivityCheckpoint c WHERE c.AssignmentId = @old;

      UPDATE n SET
        StartDate = o.StartDate, EndDate = o.EndDate, Days = o.Days,
        Status = CASE WHEN EXISTS (SELECT 1 FROM dbo.DependencyActivityEngineer e WHERE e.AssignmentId = @new)
                      THEN 'ALLOCATED' ELSE 'PENDING' END
      FROM dbo.DependencyActivityAssignment n
      JOIN dbo.DependencyActivityAssignment o ON o.Id = @old
      WHERE n.Id = @new;
    `);
  }

  return newAssignmentId;
}

// GET / — every rung that has been assigned an engineer/material at least
// once. Two callers share this: the Activity Reporting page (full list,
// across every chain) and Work Reporting's own "Link Dependency" card,
// which passes ?dependencyMasterId= to show just the saved flow for the
// chain currently picked there — so the gate accepts either page's view
// right rather than only Reporting's.
//
// This used to have no cap at all — every IsCurrent = 1 row, unconditionally,
// each one also running 4 correlated subqueries (engineer/QC names, QC
// status, materials). Fine at a few hundred rows; a full scan + per-row
// subquery fan-out over everything the system has ever logged gets
// materially slower every day as more activities accumulate, independent
// of any one page load's filters. Added:
//   - projectId / fromDate / toDate — optional, additive filters so a
//     caller that DOES know its scope (Reporting's own project picker, a
//     future "today's log" view) can narrow the DB-side work, not just
//     filter client-side after the fact.
//   - page/limit — real OFFSET/FETCH pagination. Defaults to the most
//     recently touched rows (see DEFAULT_LIMIT below) when the caller
//     doesn't ask for a specific page, so even an unscoped call is bounded
//     instead of unconditionally returning the entire table — this is the
//     actual fix for the unbounded-growth problem; the filters above are
//     for callers that can do better than "most recent N".
// Response shape is unchanged (a plain array) for every existing caller —
// MAX_LIMIT just keeps a malicious/misconfigured limit from asking for the
// whole table in one page.
// Current dev data is ~214 rows total, so 2000 keeps today's unscoped
// callers (Reporting's full list) behaving exactly as before — this is a
// ceiling against unbounded future growth, not a page size tuned for
// today's volume. Revisit downward once Reporting gets its own
// project/date picker wired to the filters above and can ask for a
// properly scoped page instead of "everything, capped".
const DEFAULT_LIMIT = 2000;
const MAX_LIMIT = 5000;
router.get(
  "/",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done", "civilworkdpr-quality-check"], "view"),
  async (req, res) => {
  const dependencyMasterId = req.query.dependencyMasterId ? parseInt(req.query.dependencyMasterId, 10) : null;
  // "null" is a sentinel from the ScopeLocationTree leaf fetch for the
  // "No room" bucket — those rungs have no RoomId at all, so `= @roomId`
  // would never match them (SQL NULL comparisons are never true).
  const roomIdParam = req.query.roomId != null ? String(req.query.roomId) : null;
  const roomIdIsNull = roomIdParam === "null";
  const roomId = roomIdParam && !roomIdIsNull ? parseInt(roomIdParam, 10) : null;
  const statusFilter = req.query.status ? String(req.query.status).toUpperCase() : null;
  const projectId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
  const fromDate = req.query.fromDate ? String(req.query.fromDate) : null;
  const toDate = req.query.toDate ? String(req.query.toDate) : null;
  // Narrowing for the mobile app, so it can page small slices instead of pulling everything:
  //   search  — activity, project, chain, block/unit/room, or an engineer's name
  //   qcPending — Completed activities still waiting for a Quality Check pass
  //   overdue / dueSoon — same definitions as the Civil Work DPR dashboard's counts
  //   rungId  — exactly one activity (its current attempt)
  const search = req.query.search ? String(req.query.search).trim().slice(0, 100) : null;
  //   sort=project — by project name (A–Z, none last), newest first within each project (Quality Check);
  //   otherwise newest first overall
  const byProject = req.query.sort === "project";
  const overdueOnly = req.query.overdue === "1";
  const dueSoonOnly = req.query.dueSoon === "1";
  // Completed and passed by Quality Check, waiting for an approver.
  const awaitingApprovalOnly = req.query.awaitingApproval === "1";
  // Completed, not yet passed by Quality Check — all of it, or only what is past its end date.
  const awaitingQcOnly = req.query.awaitingQc === "1";
  const qcOverdueOnly = req.query.qcOverdue === "1";
  // Quality Check's queue: Completed work that hasn't already passed QC (a passed one is waiting on approval).
  const qcPending = req.query.qcPending === "1";
  const rungIdFilter = req.query.rungId ? parseInt(req.query.rungId, 10) : null;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(req.query.limit, 10) || DEFAULT_LIMIT));
  const offset = (page - 1) * limit;
  try {
    const pool = await getPool();
    const request = pool.request();
    // Always the current attempt — a reworked rung can have older,
    // superseded assignment rows sitting alongside it (see migration 488),
    // and every list/tile/queue in the app should only ever see the live one.
    // Retired chains take no more work, so they leave the work lists too —
    // unless one specific chain is asked for, which still shows its history.
    const conds = ["daa.IsCurrent = 1"];
    if (Number.isFinite(dependencyMasterId)) {
      request.input("dependencyMasterId", sql.Int, dependencyMasterId);
      conds.push("dm.Id = @dependencyMasterId");
    } else if (!Number.isFinite(rungIdFilter)) {
      conds.push("dm.IsActive = 1");
    }
    if (roomIdIsNull) {
      conds.push("dm.RoomId IS NULL");
    } else if (Number.isFinite(roomId)) {
      // Scopes a single room's worth of activities — this is the fetch
      // Reporting's own ScopeLocationTree leaf now does on-demand when a
      // room node is expanded, instead of ever pulling every activity in
      // the system up front (see /scope-summary below, which is what
      // actually builds the tree and its counts).
      request.input("roomId", sql.Int, roomId);
      conds.push("dm.RoomId = @roomId");
    }
    if (statusFilter && STATUS_VALUES.has(statusFilter)) {
      request.input("statusFilter", sql.NVarChar(20), statusFilter);
      conds.push("daa.Status = @statusFilter");
    }
    if (Number.isFinite(projectId)) {
      request.input("projectId", sql.Int, projectId);
      conds.push("dm.ProjectId = @projectId");
    }
    if (Number.isFinite(rungIdFilter)) {
      request.input("rungIdFilter", sql.Int, rungIdFilter);
      conds.push("daa.DependencyMasterActivityId = @rungIdFilter");
    }
    const tokens = search ? searchTokens(search) : [];
    if (tokens.length) {
      bindSearchTokens(request, tokens);
      conds.push(`(${tokenSearchCond(tokens, true)})`);
    }
    if (qcPending) {
      conds.push("ISNULL((SELECT TOP 1 qcp.Decision FROM dbo.DependencyActivityQc qcp WHERE qcp.AssignmentId = daa.Id ORDER BY qcp.QcAt DESC, qcp.Id DESC), '') <> 'APPROVED'");
    }
    if (awaitingApprovalOnly) conds.push(AWAITING_APPROVAL_COND);
    if (awaitingQcOnly) conds.push(AWAITING_QC_COND);
    if (qcOverdueOnly) conds.push(QC_OVERDUE_COND);
    if (overdueOnly) {
      conds.push(OVERDUE_COND);
    } else if (dueSoonOnly) {
      conds.push("daa.Status IN ('ALLOCATED','IN_PROGRESS','HOLD') AND daa.EndDate >= CAST(GETDATE() AS DATE) AND daa.EndDate <= DATEADD(DAY, 2, CAST(GETDATE() AS DATE))");
    }
    if (req.projectScope) conds.push(projectPredicate(req.projectScope, "dm.ProjectId", "").trim());
    if (fromDate && !Number.isNaN(Date.parse(fromDate))) {
      request.input("fromDate", sql.Date, fromDate);
      conds.push("daa.UpdatedAt >= @fromDate");
    }
    if (toDate && !Number.isNaN(Date.parse(toDate))) {
      request.input("toDate", sql.Date, toDate);
      conds.push("daa.UpdatedAt < DATEADD(DAY, 1, @toDate)");
    }
    request.input("limit", sql.Int, limit);
    request.input("offset", sql.Int, offset);
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const resumedExpr = (await hasResumedAt(pool)) ? "daa.ResumedAt" : "CAST(NULL AS DATETIME2)";
    // Two steps. First the page's rows — only the joins the filters and the search need — then the details
    // (names, materials, QC, photo count, each a sub-query) for just those rows. In one step the details were
    // worked out for every candidate row before the page was cut: a search took 11 seconds and read
    // ~10 million pages, on ~340,000 current activities.
    const r = await request.query(`
      WITH pageRows AS (
        SELECT daa.Id, daa.UpdatedAt, ep.name AS ProjectName
        FROM dbo.DependencyActivityAssignment daa
        JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
        JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
        JOIN dbo.ActivityMaster am ON am.id = dma.ActivityId
        LEFT JOIN dbo.enterprise  ep ON ep.id = dm.ProjectId AND ep.business_type = 'P'
        LEFT JOIN dbo.BlockMaster bm ON bm.Id = dm.TowerId
        LEFT JOIN dbo.UnitMaster  um ON um.Id = dm.FlatId
        LEFT JOIN dbo.RoomMaster  rm ON rm.Id = dm.RoomId
        ${where}
        ORDER BY ${byProject ? "CASE WHEN ep.name IS NULL THEN 1 ELSE 0 END, ep.name, " : ""}daa.UpdatedAt DESC, daa.Id DESC
        OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
      )
      SELECT
        daa.Id AS assignmentId,
        daa.DependencyMasterActivityId AS rungId,
        ${resumedExpr} AS resumedAt,
        daa.StartDate AS startDate,
        daa.Days AS days,
        daa.EndDate AS endDate,
        daa.FirstReportedAt AS firstReportedAt,
        daa.LabourSource AS labourSource,
        daa.MaterialSource AS materialSource,
        -- Who that actually is: the project's developer company, or the named contractor.
        CASE daa.LabourSource WHEN 'CONTRACTOR' THEN lc.LHeadName WHEN 'DEVELOPER' THEN dev.name END AS labourSourceName,
        CASE daa.MaterialSource WHEN 'CONTRACTOR' THEN mc.LHeadName WHEN 'DEVELOPER' THEN dev.name END AS materialSourceName,
        daa.Description AS description,
        daa.Remarks AS remarks,
        daa.Priority AS priority,
        COALESCE(dma.TagId, am.TagId) AS tagId,
        (SELECT t.TagName FROM dbo.DprTagMaster t WHERE t.Id = COALESCE(dma.TagId, am.TagId)) AS tagName,
        daa.Status AS status,
        daa.PreCancelStatus AS preCancelStatus,
        daa.ProgressPercent AS progressPercent,
        daa.AttemptNo AS attemptNo,
        daa.ReworkFromAssignmentId AS reworkFromAssignmentId,
        daa.ReworkReason AS reworkReason,
        daa.ReworkSource AS reworkSource,
        daa.UpdatedAt AS updatedAt,
        dma.SequenceNo AS sequenceNo,
        dma.ActivityId AS activityId, am.activity_name AS activityName,
        dm.Id AS dependencyMasterId, dm.Alias AS alias, dm.WorkType AS workType,
        dm.ProjectId AS projectId, ep.name AS projectName,
        dm.TowerId AS towerId, bm.BlockName AS towerName,
        dm.Floor AS floor,
        dm.FlatId AS flatId, um.UnitName AS flatName,
        dm.RoomId AS roomId, rm.RoomName AS roomName, rm.Storey AS storey,
        -- The row's photo badge reads this, instead of each row downloading every photo just to count them.
        (SELECT COUNT(*) FROM dbo.ActivityPhoto ph WHERE ph.DependencyMasterActivityId = dma.Id) AS photoCount,
        CONCAT(
          ISNULL(bm.BlockName, '—'), CASE WHEN dm.Floor = 'G' OR TRY_CAST(dm.Floor AS INT) IS NOT NULL THEN ' > Floor ' ELSE ' > ' END, dm.Floor,
          ' > ', ISNULL(um.UnitName, '—'), ' > ',
            CASE WHEN rm.Storey = 'G' THEN 'Ground floor · ' WHEN rm.Storey = 'B' THEN 'Basement · ' WHEN UPPER(rm.Storey) = 'ROOF' THEN 'Roof terrace · ' WHEN TRY_CAST(rm.Storey AS INT) IS NOT NULL THEN CONCAT('Floor ', rm.Storey, ' · ') WHEN rm.Storey IS NOT NULL THEN CONCAT(rm.Storey, ' · ') ELSE '' END, ISNULL(rm.RoomName, '—')
        ) AS scopePath,
        (
          SELECT STRING_AGG(u.name, ', ') WITHIN GROUP (ORDER BY u.name)
          FROM dbo.DependencyActivityEngineer dae
          JOIN dbo.users u ON u.id = dae.EngineerId
          WHERE dae.AssignmentId = daa.Id
        ) AS engineerNames,
        (
          SELECT STRING_AGG(u.name, ', ') WITHIN GROUP (ORDER BY u.name)
          FROM dbo.DependencyActivityQcAssignee daq
          JOIN dbo.users u ON u.id = daq.QcUserId
          WHERE daq.AssignmentId = daa.Id
        ) AS qcNames,
        (
          SELECT TOP 1 qc.Decision
          FROM dbo.DependencyActivityQc qc
          WHERE qc.AssignmentId = daa.Id
          ORDER BY qc.QcAt DESC, qc.Id DESC
        ) AS qcStatus,
        (
          SELECT img.M_Name AS name, dammat.Quantity AS quantity, img.M_UOM AS uom
          FROM dbo.DependencyActivityMaterial dammat
          JOIN dbo.Item_Master_Group img ON img.M_Id = dammat.ItemId
          WHERE dammat.AssignmentId = daa.Id
          ORDER BY img.M_Name ASC
          FOR JSON PATH
        ) AS materialsJson
      FROM pageRows p
      JOIN dbo.DependencyActivityAssignment daa ON daa.Id = p.Id
      JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
      JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
      JOIN dbo.ActivityMaster am ON am.id = dma.ActivityId
      LEFT JOIN dbo.enterprise  ep ON ep.id = dm.ProjectId AND ep.business_type = 'P'
      LEFT JOIN dbo.enterprise  dev ON dev.id = ep.company_id
      LEFT JOIN dbo.AccountHeadMaster lc ON lc.LHeadId = daa.LabourContractorId
      LEFT JOIN dbo.AccountHeadMaster mc ON mc.LHeadId = daa.MaterialContractorId
      LEFT JOIN dbo.BlockMaster bm ON bm.Id = dm.TowerId
      LEFT JOIN dbo.UnitMaster  um ON um.Id = dm.FlatId
      LEFT JOIN dbo.RoomMaster  rm ON rm.Id = dm.RoomId
      ORDER BY ${byProject ? "CASE WHEN p.ProjectName IS NULL THEN 1 ELSE 0 END, p.ProjectName, " : ""}p.UpdatedAt DESC, p.Id DESC
    `);
    const rows = r.recordset.map(({ materialsJson, ...row }) => ({
      ...row,
      materials: materialsJson ? JSON.parse(materialsJson) : [],
    }));
    res.json(rows);
  } catch (err) {
    console.error("[dependency-activity-assignment] GET / error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /scope-summary — what Activity Reporting's Project > Tower > Floor >
// Unit > Room tree (ScopeLocationTree) and its status-tile counts are
// actually built from. The tree used to be a purely client-side rollup
// over GET /'s full result — every single activity in the system,
// unconditionally, fetched up front just so the tree had something to
// count. At production's actual scale (342,000+ current rows) that's not
// "slow", it's "never finishes rendering a browser tab": a full scan with
// 4 correlated subqueries per row, followed by shipping and JSON-parsing
// the whole thing client-side.
//
// This endpoint does the exact same grouping SQL already does far better
// than JS ever could — two GROUP BYs, neither touching the per-row
// correlated subqueries (engineer/QC names, materials) GET / pays for:
//   - statusCounts: one row per Status, for the tile badges. Respects
//     `search` (so searching narrows the tile counts too, matching the old
//     client-side behaviour) but deliberately ignores `status` itself —
//     that's the dimension the tiles switch between, so showing it
//     pre-filtered to whichever tile is already selected would be circular.
//   - rooms: one row per (project, tower, floor, unit, room), with
//     activityCount — exactly the granularity ScopeLocationTree needs to
//     build every level above it (a room's count rolls up into its unit's,
//     floor's, tower's, project's). Respects both `status` and `search`,
//     and `overdue=1` / `awaitingApproval=1` / `awaitingQc=1` / `qcOverdue=1`
//     (the dashboard's counts that aren't a status of their own).
// Actual per-activity detail (engineer, dates, materials, QC/approval
// state) is fetched separately, on demand, by GET /?roomId=... the moment
// a room node is actually expanded — never for a room nobody opened.
router.get(
  "/scope-summary",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done", "civilworkdpr-quality-check"], "view"),
  // The same counts for everyone with the same project access (the cache keys by it), read again after any
  // save. Uncached it ran ~8,400 times — recounted after every progress update, by every open Reporting page.
  cache("dependency-activity-scope", 120, { shared: true, dropOnAnyWrite: true }),
  async (req, res) => {
    const statusFilter = req.query.status ? String(req.query.status).toUpperCase() : null;
    const search = req.query.search ? String(req.query.search).trim() : null;
    const projectFilterId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
    const extraCond =
      (req.query.overdue === "1" ? ` AND ${OVERDUE_COND}` : "") +
      (req.query.awaitingApproval === "1" ? ` AND ${AWAITING_APPROVAL_COND}` : "") +
      (req.query.awaitingQc === "1" ? ` AND ${AWAITING_QC_COND}` : "") +
      (req.query.qcOverdue === "1" ? ` AND ${QC_OVERDUE_COND}` : "");
    try {
      const pool = await getPool();

      const projectCond = Number.isFinite(projectFilterId) ? " AND dm.ProjectId = @projectFilterId" : "";
      const tokens = search ? searchTokens(search) : [];
      const searchCond = tokens.length ? ` AND ${tokenSearchCond(tokens, false)}` : "";

      const countsReq = pool.request();
      if (tokens.length) bindSearchTokens(countsReq, tokens);
      if (projectCond) countsReq.input("projectFilterId", sql.Int, projectFilterId);
      // Started now, awaited below: the status counts and the room list are
      // independent aggregates over the same tables, so they run in parallel
      // instead of one after the other (the search made this the slow call).
      const countsPromise = countsReq.query(`
        SELECT daa.Status AS status, COUNT(*) AS count,
          COUNT(CASE WHEN ${OVERDUE_COND} THEN 1 END) AS overdue,
          COUNT(CASE WHEN daa.Status = 'COMPLETED' AND qca.AssignmentId IS NOT NULL THEN 1 END) AS awaitingApproval,
          COUNT(CASE WHEN daa.Status = 'COMPLETED' AND qca.AssignmentId IS NULL THEN 1 END) AS awaitingQc,
          COUNT(CASE WHEN daa.Status = 'COMPLETED' AND qca.AssignmentId IS NULL AND daa.EndDate BETWEEN '2000-01-01' AND DATEADD(DAY, -1, CAST(GETDATE() AS DATE)) THEN 1 END) AS qcOverdue
        FROM dbo.DependencyActivityAssignment daa
        LEFT JOIN (SELECT DISTINCT AssignmentId FROM dbo.DependencyActivityQc WHERE Decision = 'APPROVED') qca ON qca.AssignmentId = daa.Id
        JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
        JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
        JOIN dbo.ActivityMaster am ON am.id = dma.ActivityId
        LEFT JOIN dbo.enterprise  ep ON ep.id = dm.ProjectId AND ep.business_type = 'P'
        LEFT JOIN dbo.BlockMaster bm ON bm.Id = dm.TowerId
        LEFT JOIN dbo.UnitMaster  um ON um.Id = dm.FlatId
        LEFT JOIN dbo.RoomMaster  rm ON rm.Id = dm.RoomId
        WHERE daa.IsCurrent = 1 AND dm.IsActive = 1${searchCond}${projectCond}${projectPredicate(req.projectScope, "dm.ProjectId")}
        GROUP BY daa.Status
      `);
      const roomsReq = pool.request();
      if (tokens.length) bindSearchTokens(roomsReq, tokens);
      if (projectCond) roomsReq.input("projectFilterId", sql.Int, projectFilterId);
      if (statusFilter && STATUS_VALUES.has(statusFilter)) roomsReq.input("statusFilter", sql.NVarChar(20), statusFilter);
      const roomsPromise = roomsReq.query(`
        SELECT
          dm.ProjectId AS projectId, ep.name AS projectName,
          dm.TowerId AS towerId, bm.BlockName AS towerName,
          dm.Floor AS floor,
          dm.FlatId AS flatId, um.UnitName AS flatName,
          dm.RoomId AS roomId, rm.RoomName AS roomName, rm.Storey AS storey,
          COUNT(*) AS activityCount
        FROM dbo.DependencyActivityAssignment daa
        JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
        JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
        JOIN dbo.ActivityMaster am ON am.id = dma.ActivityId
        LEFT JOIN dbo.enterprise  ep ON ep.id = dm.ProjectId AND ep.business_type = 'P'
        LEFT JOIN dbo.BlockMaster bm ON bm.Id = dm.TowerId
        LEFT JOIN dbo.UnitMaster  um ON um.Id = dm.FlatId
        LEFT JOIN dbo.RoomMaster  rm ON rm.Id = dm.RoomId
        WHERE daa.IsCurrent = 1 AND dm.IsActive = 1${searchCond}${projectCond}${projectPredicate(req.projectScope, "dm.ProjectId")}
          ${statusFilter && STATUS_VALUES.has(statusFilter) ? "AND daa.Status = @statusFilter" : ""}${extraCond}
        GROUP BY dm.ProjectId, ep.name, dm.TowerId, bm.BlockName, dm.Floor, dm.FlatId, um.UnitName, dm.RoomId, rm.RoomName, rm.Storey
      `);

      const [countsRes, roomsRes] = await Promise.all([countsPromise, roomsPromise]);
      const statusCounts = {};
      let total = 0;
      let overdue = 0;
      let awaitingApproval = 0;
      let awaitingQc = 0;
      let qcOverdue = 0;
      for (const row of countsRes.recordset) {
        statusCounts[row.status] = row.count;
        total += row.count;
        overdue += row.overdue;
        awaitingApproval += row.awaitingApproval;
        awaitingQc += row.awaitingQc;
        qcOverdue += row.qcOverdue;
      }

      res.json({ statusCounts, overdue, awaitingApproval, awaitingQc, qcOverdue, total, rooms: roomsRes.recordset });
    } catch (err) {
      console.error("[dependency-activity-assignment] GET /scope-summary error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// GET /scope-summary/projects — the project dropdown's options: every project
// the caller has a current activity in. Its own cheap call (a project has far
// fewer chains than there are assignments, and EXISTS stops at the first
// hit) so it never runs on each filter change, only once per page visit.
router.get(
  "/scope-summary/projects",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done", "civilworkdpr-quality-check"], "view"),
  async (req, res) => {
    try {
      const pool = await getPool();
      const r = await pool.request().query(`
        SELECT ep.id AS id, ep.name AS name
        FROM dbo.enterprise ep
        WHERE ep.business_type = 'P'
          AND EXISTS (
            SELECT 1
            FROM dbo.DependencyMaster dm
            JOIN dbo.DependencyMasterActivity dma ON dma.DependencyMasterId = dm.Id
            JOIN dbo.DependencyActivityAssignment daa ON daa.DependencyMasterActivityId = dma.Id AND daa.IsCurrent = 1
            WHERE dm.ProjectId = ep.id AND dm.IsActive = 1
          )${projectPredicate(req.projectScope, "ep.id")}
        ORDER BY ep.name
      `);
      res.json(r.recordset);
    } catch (err) {
      console.error("[dependency-activity-assignment] GET /scope-summary/projects error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// GET /amendments — Civil Work DPR's Amendment page: every superseded
// assignment attempt (IsCurrent = 0) across every chain, newest first.
// Such a row exists because it was reworked (see migration 488's
// fork-on-rework design) or because a Cancelled activity was restored and
// started over (ReworkSource = 'RESTORE', migration 577) — those aren't
// rework, so they're left out and this is exactly "every reworked activity". currentStatus/currentAttemptNo describe whatever attempt
// eventually replaced it, so this reads as a log ("attempt 2 was sent
// back for rework by QC on this date; attempt 3 is now In Progress"), not
// just a pile of orphaned rows.
router.get(
  "/amendments",
  authMiddleware,
  requirePageRight("civilworkdpr-amendment", "view"),
  async (req, res) => {
    try {
      const pool = await getPool();
      const r = await pool.request().query(`
        SELECT
          daa.Id AS assignmentId,
          daa.DependencyMasterActivityId AS rungId,
          daa.AttemptNo AS attemptNo,
          daa.Status AS status,
          daa.ReworkReason AS reworkReason,
          daa.ReworkSource AS reworkSource,
          daa.StartDate AS startDate,
          daa.EndDate AS endDate,
          daa.UpdatedAt AS updatedAt,
          dma.SequenceNo AS sequenceNo,
          am.activity_name AS activityName,
          dm.Id AS dependencyMasterId, dm.Alias AS alias, dm.WorkType AS workType,
          dm.ProjectId AS projectId, ep.name AS projectName,
          dm.TowerId AS towerId, bm.BlockName AS towerName,
          dm.Floor AS floor,
          dm.FlatId AS flatId, um.UnitName AS flatName,
          dm.RoomId AS roomId, rm.RoomName AS roomName, rm.Storey AS storey,
          CONCAT(
            ISNULL(bm.BlockName, '—'), CASE WHEN dm.Floor = 'G' OR TRY_CAST(dm.Floor AS INT) IS NOT NULL THEN ' > Floor ' ELSE ' > ' END, dm.Floor,
            ' > ', ISNULL(um.UnitName, '—'), ' > ',
            CASE WHEN rm.Storey = 'G' THEN 'Ground floor · ' WHEN rm.Storey = 'B' THEN 'Basement · ' WHEN UPPER(rm.Storey) = 'ROOF' THEN 'Roof terrace · ' WHEN TRY_CAST(rm.Storey AS INT) IS NOT NULL THEN CONCAT('Floor ', rm.Storey, ' · ') WHEN rm.Storey IS NOT NULL THEN CONCAT(rm.Storey, ' · ') ELSE '' END, ISNULL(rm.RoomName, '—')
          ) AS scopePath,
          (
            SELECT STRING_AGG(u.name, ', ') WITHIN GROUP (ORDER BY u.name)
            FROM dbo.DependencyActivityEngineer dae
            JOIN dbo.users u ON u.id = dae.EngineerId
            WHERE dae.AssignmentId = daa.Id
          ) AS engineerNames,
          cur.Status AS currentStatus,
          cur.AttemptNo AS currentAttemptNo
        FROM dbo.DependencyActivityAssignment daa
        JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
        JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
        JOIN dbo.ActivityMaster am ON am.id = dma.ActivityId
        LEFT JOIN dbo.enterprise  ep ON ep.id = dm.ProjectId AND ep.business_type = 'P'
        LEFT JOIN dbo.BlockMaster bm ON bm.Id = dm.TowerId
        LEFT JOIN dbo.UnitMaster  um ON um.Id = dm.FlatId
        LEFT JOIN dbo.RoomMaster  rm ON rm.Id = dm.RoomId
        LEFT JOIN dbo.DependencyActivityAssignment cur
          ON cur.DependencyMasterActivityId = daa.DependencyMasterActivityId AND cur.IsCurrent = 1
        WHERE daa.IsCurrent = 0 AND ISNULL(daa.ReworkSource, '') <> 'RESTORE'${projectPredicate(req.projectScope, "dm.ProjectId")}
        ORDER BY daa.UpdatedAt DESC
      `);
      res.json(r.recordset);
    } catch (err) {
      console.error("[dependency-activity-assignment] GET /amendments error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// ── Work Transfer ────────────────────────────────────────────────────────────
// Move activities from one engineer to another. Only work still sitting with
// the engineer is transferable — once it's Completed/Approved/Cancelled
// there's nothing left for a new engineer to do.
const TRANSFERABLE_STATUSES = ["ALLOCATED", "IN_PROGRESS", "HOLD", "REWORK"];

// Shared by the paged list and by "select all". Joins from the engineer's own index entries
// (migration 541), so cost follows what THEY hold, not the size of the table.
const transferFilters = (req, request) => {
  const projectId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
  const search = req.query.search ? String(req.query.search).trim().slice(0, 100) : "";
  let cond = "";
  if (Number.isFinite(projectId)) {
    request.input("projectId", sql.Int, projectId);
    cond += " AND dm.ProjectId = @projectId";
  }
  // One exact activity (a report row opened in Work Transfer).
  const rungId = req.query.rungId ? parseInt(req.query.rungId, 10) : null;
  if (Number.isFinite(rungId)) {
    request.input("rungFilter", sql.Int, rungId);
    cond += " AND dma.Id = @rungFilter";
  }
  const tokens = search ? searchTokens(search) : [];
  if (tokens.length) {
    bindSearchTokens(request, tokens);
    cond += ` AND ${tokenSearchCond(tokens, false)}`;
  }
  return cond;
};
const TRANSFER_FROM = `
  FROM dbo.DependencyActivityEngineer dae
  JOIN dbo.DependencyActivityAssignment daa ON daa.Id = dae.AssignmentId
  JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
  JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
  JOIN dbo.ActivityMaster am ON am.id = dma.ActivityId
  LEFT JOIN dbo.enterprise  ep ON ep.id = dm.ProjectId AND ep.business_type = 'P'
  LEFT JOIN dbo.BlockMaster bm ON bm.Id = dm.TowerId
  LEFT JOIN dbo.UnitMaster  um ON um.Id = dm.FlatId
  LEFT JOIN dbo.RoomMaster  rm ON rm.Id = dm.RoomId`;

// GET /transfer/candidates/ids?engineerId=&projectId=&search= — every matching assignment id (for "select all").
router.get(
  "/transfer/candidates/ids",
  authMiddleware,
  requirePageRight("civilworkdpr-work-transfer", "view"),
  async (req, res) => {
    const engineerId = parseInt(req.query.engineerId, 10);
    if (!Number.isFinite(engineerId)) return res.status(400).json({ error: "engineerId is required" });
    try {
      const pool = await getPool();
      const request = pool.request().input("engineerId", sql.Int, engineerId);
      const cond = transferFilters(req, request);
      const r = await request.query(`
        SELECT TOP 2000 daa.Id AS id
        ${TRANSFER_FROM}
        WHERE dae.EngineerId = @engineerId AND daa.IsCurrent = 1 AND dm.IsActive = 1
          AND daa.Status IN (${TRANSFERABLE_STATUSES.map((s) => `'${s}'`).join(", ")})${cond}${projectPredicate(req.projectScope, "dm.ProjectId")}
        ORDER BY daa.Id
      `);
      res.json({ ids: r.recordset.map((x) => x.id) });
    } catch (err) {
      console.error("[dependency-activity-assignment] GET /transfer/candidates/ids error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// GET /transfer/candidates?engineerId=&projectId= — current activities the
// given engineer holds that can still be transferred. With ?page= (and optional
// limit / search) it is paged and returns { rows, total, projects } instead of the whole array.
router.get(
  "/transfer/candidates",
  authMiddleware,
  requirePageRight("civilworkdpr-work-transfer", "view"),
  async (req, res) => {
    const engineerId = parseInt(req.query.engineerId, 10);
    if (!Number.isFinite(engineerId)) return res.status(400).json({ error: "engineerId is required" });
    const projectId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
    if (req.query.page != null) {
      try {
        const pool = await getPool();
        const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
        const offset = (Math.max(1, parseInt(req.query.page, 10) || 1) - 1) * limit;
        const statuses = TRANSFERABLE_STATUSES.map((s) => `'${s}'`).join(", ");
        const scope = projectPredicate(req.projectScope, "dm.ProjectId");
        const base = `WHERE dae.EngineerId = @engineerId AND daa.IsCurrent = 1 AND dm.IsActive = 1 AND daa.Status IN (${statuses})${scope}`;

        const listReq = pool.request().input("engineerId", sql.Int, engineerId);
        const cond = transferFilters(req, listReq);
        listReq.input("offset", sql.Int, offset).input("limit", sql.Int, limit);
        // Page first (ids only), then fetch details and engineer names for just those rows.
        const pageRes = await listReq.query(`
          SELECT daa.Id AS assignmentId
          ${TRANSFER_FROM}
          ${base}${cond}
          ORDER BY ep.name, dm.ProjectId, dm.Id, dma.SequenceNo, daa.Id
          OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
        `);
        const totalReq = pool.request().input("engineerId", sql.Int, engineerId);
        const totalCond = transferFilters(req, totalReq);
        const totalPromise = totalReq.query(`SELECT COUNT(*) AS total ${TRANSFER_FROM} ${base}${totalCond}`);
        // Project chips: counts across ALL of the engineer's transferable work (ignores the project/search filter).
        const projPromise = pool.request().input("engineerId", sql.Int, engineerId).query(`
          SELECT dm.ProjectId AS id, MAX(ep.name) AS name, COUNT(*) AS count
          ${TRANSFER_FROM}
          ${base}
          GROUP BY dm.ProjectId
          ORDER BY MAX(ep.name)
        `);
        const ids = pageRes.recordset.map((x) => Number(x.assignmentId));
        let rows = [];
        if (ids.length) {
          const detail = await pool.request().query(`
            SELECT
              daa.Id AS assignmentId, daa.DependencyMasterActivityId AS rungId, daa.Status AS status,
              daa.ProgressPercent AS progressPercent, daa.StartDate AS startDate, daa.EndDate AS endDate,
              am.activity_name AS activityName, dm.ProjectId AS projectId, ep.name AS projectName,
              CONCAT(
                ISNULL(bm.BlockName, '—'), CASE WHEN dm.Floor = 'G' OR TRY_CAST(dm.Floor AS INT) IS NOT NULL THEN ' > Floor ' ELSE ' > Plot ' END, dm.Floor,
                ' > ', ISNULL(um.UnitName, '—'), ' > ', ISNULL(rm.RoomName, '—')
              ) AS scopePath,
              (
                SELECT STRING_AGG(u.name, ', ') WITHIN GROUP (ORDER BY u.name)
                FROM dbo.DependencyActivityEngineer d2 JOIN dbo.users u ON u.id = d2.EngineerId
                WHERE d2.AssignmentId = daa.Id
              ) AS engineerNames
            FROM dbo.DependencyActivityAssignment daa
            JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
            JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
            JOIN dbo.ActivityMaster am ON am.id = dma.ActivityId
            LEFT JOIN dbo.enterprise  ep ON ep.id = dm.ProjectId AND ep.business_type = 'P'
            LEFT JOIN dbo.BlockMaster bm ON bm.Id = dm.TowerId
            LEFT JOIN dbo.UnitMaster  um ON um.Id = dm.FlatId
            LEFT JOIN dbo.RoomMaster  rm ON rm.Id = dm.RoomId
            WHERE daa.Id IN (${ids.join(",")})
          `);
          const byId = new Map(detail.recordset.map((x) => [Number(x.assignmentId), x]));
          rows = ids.map((id) => byId.get(id)).filter(Boolean);
        }
        const [totalRes, projRes] = await Promise.all([totalPromise, projPromise]);
        return res.json({ rows, total: totalRes.recordset[0].total, projects: projRes.recordset });
      } catch (err) {
        console.error("[dependency-activity-assignment] GET /transfer/candidates (paged) error:", err.message);
        return res.status(500).json({ error: err.message });
      }
    }
    try {
      const pool = await getPool();
      const request = pool.request().input("engineerId", sql.Int, engineerId);
      let projectCond = "";
      if (Number.isFinite(projectId)) {
        request.input("projectId", sql.Int, projectId);
        projectCond = " AND dm.ProjectId = @projectId";
      }
      const r = await request.query(`
        SELECT
          daa.Id AS assignmentId,
          daa.DependencyMasterActivityId AS rungId,
          daa.Status AS status,
          daa.ProgressPercent AS progressPercent,
          daa.StartDate AS startDate,
          daa.EndDate AS endDate,
          am.activity_name AS activityName,
          dm.ProjectId AS projectId, ep.name AS projectName,
          CONCAT(
            ISNULL(bm.BlockName, '—'), CASE WHEN dm.Floor = 'G' OR TRY_CAST(dm.Floor AS INT) IS NOT NULL THEN ' > Floor ' ELSE ' > ' END, dm.Floor,
            ' > ', ISNULL(um.UnitName, '—'), ' > ',
            CASE WHEN rm.Storey = 'G' THEN 'Ground floor · ' WHEN rm.Storey = 'B' THEN 'Basement · ' WHEN UPPER(rm.Storey) = 'ROOF' THEN 'Roof terrace · ' WHEN TRY_CAST(rm.Storey AS INT) IS NOT NULL THEN CONCAT('Floor ', rm.Storey, ' · ') WHEN rm.Storey IS NOT NULL THEN CONCAT(rm.Storey, ' · ') ELSE '' END, ISNULL(rm.RoomName, '—')
          ) AS scopePath,
          (
            SELECT STRING_AGG(u.name, ', ') WITHIN GROUP (ORDER BY u.name)
            FROM dbo.DependencyActivityEngineer d2
            JOIN dbo.users u ON u.id = d2.EngineerId
            WHERE d2.AssignmentId = daa.Id
          ) AS engineerNames
        FROM dbo.DependencyActivityAssignment daa
        JOIN dbo.DependencyActivityEngineer dae ON dae.AssignmentId = daa.Id AND dae.EngineerId = @engineerId
        JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
        JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
        JOIN dbo.ActivityMaster am ON am.id = dma.ActivityId
        LEFT JOIN dbo.enterprise  ep ON ep.id = dm.ProjectId AND ep.business_type = 'P'
        LEFT JOIN dbo.BlockMaster bm ON bm.Id = dm.TowerId
        LEFT JOIN dbo.UnitMaster  um ON um.Id = dm.FlatId
        LEFT JOIN dbo.RoomMaster  rm ON rm.Id = dm.RoomId
        WHERE daa.IsCurrent = 1 AND dm.IsActive = 1
          AND daa.Status IN (${TRANSFERABLE_STATUSES.map((s) => `'${s}'`).join(", ")})${projectCond}${projectPredicate(req.projectScope, "dm.ProjectId")}
        ORDER BY ep.name, dm.ProjectId, scopePath, am.activity_name
      `);
      res.json(r.recordset);
    } catch (err) {
      console.error("[dependency-activity-assignment] GET /transfer/candidates error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// POST /transfer — body { fromEngineerId, toEngineerId, assignmentIds: number[], remarks? }.
// All-or-nothing: if any selected activity is no longer transferable (status
// moved on, engineer already changed, outside the caller's project scope) the
// whole batch is refused so a bulk transfer never half-applies. The new
// engineer starts unconfirmed (Approved = 0), same as a fresh allocation; if
// they were already on the activity the old engineer is just removed.
router.post(
  "/transfer",
  authMiddleware,
  requirePageRight("civilworkdpr-work-transfer", "edit"),
  async (req, res) => {
    const fromEngineerId = parseInt(req.body?.fromEngineerId, 10);
    const toEngineerId = parseInt(req.body?.toEngineerId, 10);
    const assignmentIds = [...new Set((Array.isArray(req.body?.assignmentIds) ? req.body.assignmentIds : [])
      .map((v) => parseInt(v, 10)).filter(Number.isFinite))];
    const remarks = req.body?.remarks ? String(req.body.remarks).trim().slice(0, 500) : null;
    if (!Number.isFinite(fromEngineerId) || !Number.isFinite(toEngineerId)) {
      return res.status(400).json({ error: "Pick both the engineer to transfer from and to." });
    }
    if (fromEngineerId === toEngineerId) {
      return res.status(400).json({ error: "From and To engineer must be different." });
    }
    if (!assignmentIds.length) return res.status(400).json({ error: "Select at least one activity to transfer." });
    if (assignmentIds.length > 2000) return res.status(400).json({ error: "Too many activities in one transfer (max 2000)." });
    const actor = req.user?.email || req.user?.name || "system";

    const pool = await getPool();
    const tx = new sql.Transaction(pool);
    try {
      const toUser = await pool.request().input("id", sql.Int, toEngineerId)
        .query("SELECT id FROM dbo.users WHERE id = @id AND ISNULL(discontinue, 0) = 0");
      if (!toUser.recordset.length) return res.status(400).json({ error: "The engineer to transfer to is not an active user." });

      const idList = assignmentIds.join(",");
      const rows = (await pool.request().input("fromId", sql.Int, fromEngineerId).query(`
        SELECT daa.Id AS assignmentId, daa.Status AS status, daa.IsCurrent AS isCurrent, dm.ProjectId AS projectId
        FROM dbo.DependencyActivityAssignment daa
        JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
        JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
        JOIN dbo.DependencyActivityEngineer dae ON dae.AssignmentId = daa.Id AND dae.EngineerId = @fromId
        WHERE daa.Id IN (${idList})
      `)).recordset;
      const byId = new Map(rows.map((r) => [Number(r.assignmentId), r]));
      for (const id of assignmentIds) {
        const r = byId.get(id);
        if (!r) return res.status(409).json({ error: "An activity in your selection is no longer assigned to the From engineer. Reload and try again." });
        if (!r.isCurrent || !TRANSFERABLE_STATUSES.includes(r.status)) {
          return res.status(409).json({ error: "An activity in your selection has moved on and can't be transferred any more. Reload and try again." });
        }
        if (!projectAllowed(req.projectScope, r.projectId)) {
          return res.status(403).json({ error: "You don't have access to one of the selected activities' projects." });
        }
      }

      await tx.begin();
      for (const id of assignmentIds) {
        const rq = () => new sql.Request(tx).input("aid", sql.Int, id)
          .input("fromId", sql.Int, fromEngineerId).input("toId", sql.Int, toEngineerId);
        const already = await rq().query(
          "SELECT 1 AS found FROM dbo.DependencyActivityEngineer WHERE AssignmentId = @aid AND EngineerId = @toId",
        );
        if (already.recordset.length) {
          await rq().query("DELETE FROM dbo.DependencyActivityEngineer WHERE AssignmentId = @aid AND EngineerId = @fromId");
        } else {
          await rq().query(`
            UPDATE dbo.DependencyActivityEngineer
            SET EngineerId = @toId, Approved = 0, ApprovedAt = NULL
            WHERE AssignmentId = @aid AND EngineerId = @fromId
          `);
        }
        await rq().input("remarks", sql.NVarChar(500), remarks).input("by", sql.NVarChar(200), actor).query(`
          INSERT INTO dbo.DependencyActivityTransferLog (AssignmentId, FromEngineerId, ToEngineerId, Remarks, TransferredBy)
          VALUES (@aid, @fromId, @toId, @remarks, @by)
        `);
      }
      await tx.commit();
      res.json({ success: true, transferred: assignmentIds.length });
    } catch (err) {
      try { await tx.rollback(); } catch (_) { /* not begun or already rolled back */ }
      console.error("[dependency-activity-assignment] POST /transfer error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// ── Quality Check ────────────────────────────────────────────────────────────
// QC inspects a Completed activity (work dragged to 100% in Reporting),
// signs off its checklist and either Approves it or sends it back for
// Rework. Goes through its own endpoint (not the generic status PATCH)
// because Completed can't otherwise move anywhere by hand; QC's
// Approved/Rework is the one sanctioned way out.

// GET /qc/:rungId/history: every past QC decision on this activity.
router.get(
  "/qc/:rungId/history",
  authMiddleware,
  requirePageRight("civilworkdpr-quality-check", "view"),
  async (req, res) => {
    const rungId = parseInt(req.params.rungId, 10);
    if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
    try {
      const pool = await getPool();
      const q = await pool.request().input("rungId", sql.Int, rungId).query(`
        SELECT qc.Id AS id, qc.Decision AS decision, qc.Remarks AS remarks, qc.QcAt AS qcAt,
               COALESCE(u.name, qc.QcBy) AS qcBy
        FROM dbo.DependencyActivityQc qc
        JOIN dbo.DependencyActivityAssignment daa ON daa.Id = qc.AssignmentId
        LEFT JOIN dbo.users u ON u.email = qc.QcBy
        WHERE daa.DependencyMasterActivityId = @rungId
        ORDER BY qc.QcAt DESC, qc.Id DESC
      `);
      const ids = q.recordset.map((r) => r.id);
      let checks = [];
      if (ids.length) {
        const c = await pool.request().query(`
          SELECT QcId AS qcId, FieldName AS fieldName, Passed AS passed, Rating AS rating, Note AS note
          FROM dbo.DependencyActivityQcCheck WHERE QcId IN (${ids.join(",")}) ORDER BY Id
        `);
        checks = c.recordset.map((r) => ({ ...r, passed: !!r.passed }));
      }
      res.json(q.recordset.map((r) => ({ ...r, checks: checks.filter((c) => c.qcId === r.id) })));
    } catch (err) {
      console.error("[dependency-activity-assignment] GET /qc/:rungId/history error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// POST /qc/:rungId/decision. Body { decision: 'APPROVED'|'REWORK', remarks,
// checks: [{ checkpointId, rating: 'POOR'|'GOOD'|'EXCELLENT', note }] }.
// Each checkpoint is rated rather than a plain pass/fail toggle — Poor
// always fails it, Good/Excellent always pass it (derived server-side, not
// trusted from the client). Approving requires every checkpoint rated Good
// or Excellent; sending back for rework requires a remark, and un-ticks
// whichever checkpoints came back Poor so the engineer has to redo them.
router.post(
  "/qc/:rungId/decision",
  authMiddleware,
  requirePageRight("civilworkdpr-quality-check", "edit"),
  async (req, res) => {
    const rungId = parseInt(req.params.rungId, 10);
    if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
    const decision = String(req.body?.decision || "").toUpperCase();
    if (decision !== "APPROVED" && decision !== "REWORK") {
      return res.status(400).json({ error: "decision must be APPROVED or REWORK" });
    }
    const remarks = String(req.body?.remarks || "").trim().slice(0, 1000);
    const checks = Array.isArray(req.body?.checks) ? req.body.checks : [];
    if (decision === "REWORK" && remarks.length < 3) {
      return res.status(400).json({ error: "Add a remark explaining what needs rework." });
    }
    const actor = req.user?.email || req.user?.name || "system";

    const pool = await getPool();
    const tx = new sql.Transaction(pool);
    try {
      const a = await pool.request().input("rungId", sql.Int, rungId).query(
        "SELECT Id, Status FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1",
      );
      if (!a.recordset.length) return res.status(404).json({ error: "No assignment found for this activity." });
      const assignmentId = a.recordset[0].Id;
      if (a.recordset[0].Status !== "COMPLETED") {
        return res.status(400).json({ error: "Only a Completed activity (work dragged to 100%) can be quality-checked." });
      }

      // When Work Allocation named QC people for this activity, only they
      // (or a super_admin) may decide it. No one named = anyone with the QC
      // page's edit right, as before.
      const qcNamed = await pool.request().input("aid", sql.Int, assignmentId).query(
        "SELECT QcUserId FROM dbo.DependencyActivityQcAssignee WHERE AssignmentId = @aid",
      );
      if (qcNamed.recordset.length && !isSuperAdminRole(req.user?.role)) {
        const viewerId = Number(req.user?.userId ?? req.user?.id);
        if (!qcNamed.recordset.some((r) => Number(r.QcUserId) === viewerId)) {
          return res.status(403).json({ error: "You're not named as a QC reviewer for this activity." });
        }
      }

      const cp = await pool.request().input("aid", sql.Int, assignmentId).query(
        "SELECT Id, FieldName FROM dbo.DependencyActivityCheckpoint WHERE AssignmentId = @aid ORDER BY SortOrder, Id",
      );
      const byId = new Map(cp.recordset.map((c) => [Number(c.Id), c]));
      const RATINGS = new Set(["POOR", "GOOD", "EXCELLENT"]);
      const verdict = new Map();
      for (const c of checks) {
        const id = Number(c.checkpointId);
        if (!byId.has(id)) continue;
        const rating = RATINGS.has(String(c.rating || "").toUpperCase()) ? String(c.rating).toUpperCase() : null;
        // Passed is derived from the rating, not trusted from the client —
        // Poor always fails a checkpoint, Good/Excellent always pass it.
        const passed = rating ? rating !== "POOR" : !!c.passed;
        verdict.set(id, { rating, passed, note: c.note ? String(c.note).slice(0, 500) : null });
      }
      const missing = cp.recordset.filter((c) => !verdict.get(Number(c.Id))?.passed);
      if (decision === "APPROVED" && missing.length) {
        return res.status(400).json({
          error: `Every checkpoint must be rated Good or Excellent before approval. Still open: ${missing.map((m) => m.FieldName).join(", ")}.`,
        });
      }

      await tx.begin();
      const ins = await new sql.Request(tx)
        .input("aid", sql.Int, assignmentId)
        .input("decision", sql.NVarChar(10), decision)
        .input("remarks", sql.NVarChar(1000), remarks || null)
        .input("by", sql.NVarChar(200), actor).query(`
          INSERT INTO dbo.DependencyActivityQc (AssignmentId, Decision, Remarks, QcBy)
          OUTPUT INSERTED.Id VALUES (@aid, @decision, @remarks, @by)
        `);
      const qcId = ins.recordset[0].Id;

      for (const c of cp.recordset) {
        const v = verdict.get(Number(c.Id));
        if (!v) continue;
        await new sql.Request(tx)
          .input("qcId", sql.Int, qcId)
          .input("cpId", sql.Int, c.Id)
          .input("field", sql.NVarChar(200), c.FieldName)
          .input("passed", sql.Bit, v.passed ? 1 : 0)
          .input("rating", sql.NVarChar(10), v.rating)
          .input("note", sql.NVarChar(500), v.note).query(`
            INSERT INTO dbo.DependencyActivityQcCheck (QcId, AssignmentCheckpointId, FieldName, Passed, Rating, Note)
            VALUES (@qcId, @cpId, @field, @passed, @rating, @note)
          `);
        if (decision === "REWORK" && !v.passed) {
          await new sql.Request(tx).input("cpId", sql.Int, c.Id)
            .query("UPDATE dbo.DependencyActivityCheckpoint SET IsChecked = 0 WHERE Id = @cpId");
        }
      }

      // Passing QC never finalizes the activity by itself — it only ever
      // reaches Completed ("QC Passed"), awaiting a distinct Approve action
      // (see handleApproveLevel below) before it can ever show Approved.
      // That's true even with no approval levels configured — previously
      // that case skipped straight to APPROVED here, which meant the
      // Approved badge could appear the instant QC passed, with no actual
      // approval having happened. handleApproveLevel below now handles the
      // no-levels case too (super_admin approves it directly), so there's
      // always a real approval step to wait on.
      const finalStatus = decision === "APPROVED" ? "COMPLETED" : decision;
      await new sql.Request(tx)
        .input("aid", sql.Int, assignmentId)
        .input("status", sql.NVarChar(20), finalStatus)
        .input("by", sql.NVarChar(200), actor).query(`
          UPDATE dbo.DependencyActivityAssignment
          SET Status = @status, UpdatedBy = @by, UpdatedAt = SYSDATETIME()
          WHERE Id = @aid
        `);

      // A Rework decision forks a brand-new attempt right away — the
      // redo goes through Work Allocation again from a fresh PENDING
      // state, while this rejected attempt is kept as history (see
      // forkAssignmentForRework's own comment and migration 488).
      let reworkAssignmentId = null;
      if (finalStatus === "REWORK") {
        reworkAssignmentId = await forkAssignmentForRework(tx, assignmentId, rungId, remarks, "QC", actor);
      }

      await tx.commit();
      res.json({
        success: true,
        status: finalStatus,
        qcId,
        awaitingApproval: finalStatus === "COMPLETED" && decision === "APPROVED",
        reworkAssignmentId,
      });
    } catch (err) {
      try { await tx.rollback(); } catch (_) { /* not begun or already rolled back */ }
      console.error("[dependency-activity-assignment] POST /qc/:rungId/decision error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// ── Approval workflow ───────────────────────────────────────────────────────
// Enforces the per-assignment ApprovalLevelsJson config (Work Allocation's
// mini Approval Setup) once QC has passed a Completed activity. Levels
// clear strictly in order; a level with mode "all" needs every named
// userId to approve it, mode "any" needs just one. super_admin can clear
// any level regardless of who's named. Shared level-satisfaction logic
// between the two routes below (kept inline rather than factored out — the
// two call sites are the entire surface that needs it).
// Approving or rejecting is only meaningful once QC has passed — Completed
// alone just means work hit 100%, which happens before QC.
async function qcHasPassed(pool, assignmentId) {
  const r = await pool.request().input("aid", sql.Int, assignmentId).query(
    "SELECT TOP 1 Decision FROM dbo.DependencyActivityQc WHERE AssignmentId = @aid ORDER BY QcAt DESC, Id DESC",
  );
  return r.recordset[0]?.Decision === "APPROVED";
}
function satisfiedLevel(level, approvals) {
  const approvedIds = new Set(
    approvals.filter((x) => x.levelId === level.id).map((x) => Number(x.approverUserId)),
  );
  if (level.mode === "any") return level.userIds.some((id) => approvedIds.has(Number(id)));
  return level.userIds.length > 0 && level.userIds.every((id) => approvedIds.has(Number(id)));
}
function firstUnsatisfiedLevelIndex(levels, approvals) {
  for (let i = 0; i < levels.length; i++) {
    if (!satisfiedLevel(levels[i], approvals)) return i;
  }
  return null;
}

// GET /:rungId/approval — the workflow's current state: each level, who's
// cleared it so far, which level is next, and whether the viewer can act
// on it right now.
router.get(
  "/:rungId/approval",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "view"),
  async (req, res) => {
    const rungId = parseInt(req.params.rungId, 10);
    if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
    try {
      const pool = await getPool();
      const a = await pool.request().input("rungId", sql.Int, rungId).query(
        "SELECT Id, Status, ApprovalLevelsJson FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1",
      );
      if (!a.recordset.length) return res.status(404).json({ error: "No assignment found for this activity." });
      const assignmentId = a.recordset[0].Id;
      const status = a.recordset[0].Status;
      let levels = [];
      try { levels = JSON.parse(a.recordset[0].ApprovalLevelsJson || "[]"); } catch { levels = []; }

      const approvalsRes = await pool.request().input("aid", sql.Int, assignmentId).query(`
        SELECT da.LevelId AS levelId, da.ApproverUserId AS approverUserId, u.name AS approverName, da.ApprovedAt AS approvedAt
        FROM dbo.DependencyActivityApproval da
        LEFT JOIN dbo.users u ON u.id = da.ApproverUserId
        WHERE da.AssignmentId = @aid
        ORDER BY da.ApprovedAt ASC
      `);
      const approvals = approvalsRes.recordset;
      const currentLevelIndex = firstUnsatisfiedLevelIndex(levels, approvals);
      const currentLevel = currentLevelIndex != null ? levels[currentLevelIndex] : null;

      const viewerUserId = req.user?.userId ?? req.user?.id ?? null;
      const isSuperAdmin = approvesEveryStep(req.user?.role); // full-access roles: every approval step, in parallel
      const alreadyActed = currentLevel
        ? approvals.some((x) => x.levelId === currentLevel.id && Number(x.approverUserId) === Number(viewerUserId))
        : false;
      // No levels configured at all is its own case — there's no
      // currentLevel to check the viewer against, so only a super_admin can
      // clear this implicit single step (see handleApproveLevel).
      const canApprove =
        status === "COMPLETED" &&
        (levels.length === 0
          ? isSuperAdmin
          : currentLevel != null &&
            !alreadyActed &&
            (isSuperAdmin || currentLevel.userIds.map(Number).includes(Number(viewerUserId))));

      res.json({
        status,
        levels: levels.map((l, i) => ({ ...l, satisfied: satisfiedLevel(l, approvals), current: i === currentLevelIndex })),
        approvals,
        currentLevelIndex,
        canApprove,
      });
    } catch (err) {
      console.error("[dependency-activity-assignment] GET /:rungId/approval error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// Shared by both the dedicated POST /:rungId/approval/approve route (used
// by ActivityDetailModal's own Approval tab) and the plain PUT
// /:rungId/approve alias (used by the shared Approval Inbox's generic
// ApprovalActions component, which always calls PUT .../<id>/approve) —
// same action, two entry points. The viewer clears whichever level is
// next in line; once the last level clears, the activity finally becomes
// APPROVED (it stayed Completed up to this point — see the QC decision
// route above).
async function handleApproveLevel(req, res) {
  const rungId = parseInt(req.params.rungId, 10);
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
  const viewerUserId = req.user?.userId ?? req.user?.id ?? null;
  const isSuperAdmin = approvesEveryStep(req.user?.role); // full-access roles: every approval step, in parallel
  if (!viewerUserId) return res.status(401).json({ error: "Not authenticated" });

  try {
    const pool = await getPool();
    const a = await pool.request().input("rungId", sql.Int, rungId).query(
      "SELECT Id, Status, ApprovalLevelsJson FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1",
    );
    if (!a.recordset.length) return res.status(404).json({ error: "No assignment found for this activity." });
    const assignmentId = a.recordset[0].Id;
    if (a.recordset[0].Status !== "COMPLETED") {
      return res.status(400).json({ error: "Only a Completed, QC-passed activity is awaiting approval." });
    }
    if (!(await qcHasPassed(pool, assignmentId))) {
      return res.status(400).json({ error: "Quality Check hasn't passed yet — this activity can't be approved before it." });
    }
    let levels = [];
    try { levels = JSON.parse(a.recordset[0].ApprovalLevelsJson || "[]"); } catch { levels = []; }

    // No approval setup configured — QC passing still only reached
    // Completed (see the QC decision route above), so it's still awaiting
    // one explicit approval. With no named approvers to fall back on, only
    // a super_admin can clear this implicit single step.
    if (!levels.length) {
      if (!isSuperAdmin) {
        return res.status(403).json({
          error: "No approval setup is configured for this activity — only a super_admin can approve it directly.",
        });
      }
      await pool.request()
        .input("aid", sql.Int, assignmentId)
        .input("by", sql.NVarChar(200), req.user?.email || req.user?.name || "system")
        .query(`
          UPDATE dbo.DependencyActivityAssignment
          SET Status = 'APPROVED', UpdatedBy = @by, UpdatedAt = SYSDATETIME()
          WHERE Id = @aid
        `);
      return res.json({ success: true, fullyApproved: true, newStatus: "Approved", level: 1, totalLevels: 0 });
    }

    const approvalsRes = await pool.request().input("aid", sql.Int, assignmentId).query(
      "SELECT LevelId AS levelId, ApproverUserId AS approverUserId FROM dbo.DependencyActivityApproval WHERE AssignmentId = @aid",
    );
    const approvals = approvalsRes.recordset;
    const currentLevelIndex = firstUnsatisfiedLevelIndex(levels, approvals);
    if (currentLevelIndex == null) {
      return res.status(400).json({ error: "This activity has already cleared every approval level." });
    }
    const currentLevel = levels[currentLevelIndex];
    if (!isSuperAdmin && !currentLevel.userIds.map(Number).includes(Number(viewerUserId))) {
      return res.status(403).json({ error: "You're not named as an approver for this step." });
    }
    const already = approvals.some((x) => x.levelId === currentLevel.id && Number(x.approverUserId) === Number(viewerUserId));
    if (already) return res.status(400).json({ error: "You've already approved this step." });

    try {
      await pool.request()
        .input("aid", sql.Int, assignmentId)
        .input("levelId", sql.NVarChar(50), currentLevel.id)
        .input("levelIndex", sql.Int, currentLevelIndex)
        .input("userId", sql.Int, viewerUserId)
        .query(`
          INSERT INTO dbo.DependencyActivityApproval (AssignmentId, LevelId, LevelIndex, ApproverUserId)
          VALUES (@aid, @levelId, @levelIndex, @userId)
        `);
    } catch (insErr) {
      // UX_DependencyActivityApproval_Assignment_Level_User — a double-click
      // or concurrent retry by the same approver.
      if (insErr.number === 2627 || insErr.number === 2601) {
        return res.status(400).json({ error: "You've already approved this step." });
      }
      throw insErr;
    }

    // NOT just "was this the last level by position" — a mode "all" level
    // with several named users isn't actually cleared until every one of
    // them has approved, so this has to re-check real satisfaction
    // (including the approval just inserted above), not just where the
    // level sits in the array. Getting this wrong meant a 3-approver "all"
    // level flipped the whole activity to APPROVED after just the FIRST
    // of three signoffs, the moment that level happened to be the last one
    // configured.
    // Re-read AFTER our insert instead of appending to the list read before
    // it: two approvers clearing the last "all" level at the same moment each
    // used a stale list that lacked the other's row, so neither saw the level
    // satisfied and the activity stuck at Completed. Each insert precedes its
    // own re-read, so at least one of them sees both rows.
    const approvalsAfter = (await pool.request().input("aid", sql.Int, assignmentId).query(
      "SELECT LevelId AS levelId, ApproverUserId AS approverUserId FROM dbo.DependencyActivityApproval WHERE AssignmentId = @aid",
    )).recordset;
    const fullyApproved = firstUnsatisfiedLevelIndex(levels, approvalsAfter) == null;
    if (fullyApproved) {
      await pool.request()
        .input("aid", sql.Int, assignmentId)
        .input("by", sql.NVarChar(200), req.user?.email || req.user?.name || "system")
        .query(`
          UPDATE dbo.DependencyActivityAssignment
          SET Status = 'APPROVED', UpdatedBy = @by, UpdatedAt = SYSDATETIME()
          WHERE Id = @aid
        `);
    }
    // newStatus/level/totalLevels match what the shared ApprovalActions
    // component (src/components/ApprovalActions.tsx) looks for to show its
    // "Level X of Y approved — awaiting further approval" toast instead of
    // a flat "approved" one.
    res.json({
      success: true,
      fullyApproved,
      newStatus: fullyApproved ? "Approved" : "Pending",
      level: currentLevelIndex + 1,
      totalLevels: levels.length,
    });
  } catch (err) {
    console.error("[dependency-activity-assignment] approve level error:", err.message);
    res.status(500).json({ error: err.message });
  }
}

// Shared by POST /:rungId/approval/reject (ActivityDetailModal's Approval
// tab) and the plain PUT /:rungId/reject alias (Approval Inbox's
// ApprovalActions, which always calls PUT .../<id>/reject with a body of
// { note, Remarks } — every field spelling this component's callers use
// across the codebase is accepted here). Requires a remark (same rule as
// QC's own REWORK decision) and forks a brand-new attempt exactly like
// that route does — this rejected one is kept as history, the redo starts
// over from PENDING in Work Allocation.
async function handleRejectLevel(req, res) {
  const rungId = parseInt(req.params.rungId, 10);
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
  const viewerUserId = req.user?.userId ?? req.user?.id ?? null;
  const isSuperAdmin = approvesEveryStep(req.user?.role); // full-access roles: every approval step, in parallel
  if (!viewerUserId) return res.status(401).json({ error: "Not authenticated" });
  const remarks = String(req.body?.remarks || req.body?.Remarks || req.body?.note || "").trim().slice(0, 1000);
  if (remarks.length < 3) {
    return res.status(400).json({ error: "Add a remark explaining what needs rework." });
  }

  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  try {
    const a = await pool.request().input("rungId", sql.Int, rungId).query(
      "SELECT Id, Status, ApprovalLevelsJson FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1",
    );
    if (!a.recordset.length) return res.status(404).json({ error: "No assignment found for this activity." });
    const assignmentId = a.recordset[0].Id;
    if (a.recordset[0].Status !== "COMPLETED") {
      return res.status(400).json({ error: "Only a Completed, QC-passed activity is awaiting approval." });
    }
    if (!(await qcHasPassed(pool, assignmentId))) {
      return res.status(400).json({ error: "Quality Check hasn't passed yet — send it back from Quality Check instead." });
    }
    let levels = [];
    try { levels = JSON.parse(a.recordset[0].ApprovalLevelsJson || "[]"); } catch { levels = []; }

    // No approval setup configured — mirrors handleApproveLevel's own
    // no-levels branch: only a super_admin can act on this implicit single
    // step (no named approver to reject to besides them).
    if (!levels.length && !isSuperAdmin) {
      return res.status(403).json({
        error: "No approval setup is configured for this activity — only a super_admin can act on it directly.",
      });
    }

    if (levels.length) {
      const approvalsRes = await pool.request().input("aid", sql.Int, assignmentId).query(
        "SELECT LevelId AS levelId, ApproverUserId AS approverUserId FROM dbo.DependencyActivityApproval WHERE AssignmentId = @aid",
      );
      const approvals = approvalsRes.recordset;
      const currentLevelIndex = firstUnsatisfiedLevelIndex(levels, approvals);
      if (currentLevelIndex == null) {
        return res.status(400).json({ error: "This activity has already cleared every approval level." });
      }
      const currentLevel = levels[currentLevelIndex];
      if (!isSuperAdmin && !currentLevel.userIds.map(Number).includes(Number(viewerUserId))) {
        return res.status(403).json({ error: "You're not named as an approver for this step." });
      }
    }

    const actor = req.user?.email || req.user?.name || "system";
    await tx.begin();
    // Status goes straight to REWORK — unlike QC's own decision, there's
    // no per-checkpoint verdict to record here, just the one remark
    // explaining the rejection.
    await new sql.Request(tx)
      .input("aid", sql.Int, assignmentId)
      .input("by", sql.NVarChar(200), actor)
      .query(`
        UPDATE dbo.DependencyActivityAssignment
        SET Status = 'REWORK', UpdatedBy = @by, UpdatedAt = SYSDATETIME()
        WHERE Id = @aid
      `);
    const reworkAssignmentId = await forkAssignmentForRework(tx, assignmentId, rungId, remarks, "APPROVAL", actor);
    await tx.commit();
    res.json({ success: true, reworkAssignmentId });
  } catch (err) {
    try { await tx.rollback(); } catch (_) { /* not begun or already rolled back */ }
    console.error("[dependency-activity-assignment] reject level error:", err.message);
    res.status(500).json({ error: err.message });
  }
}

// No requireAnyPageRight gate here — deliberately, same precedent as e.g.
// fundTransfer.js's PUT /:id/approve (just authenticateToken): the real
// authorization is the handler's own check (super_admin OR named on the
// activity's current approval level), not a generic Civil Work DPR page
// right. A named approver acting purely through the shared Approval Inbox
// (a director, say, who has no reason to hold "edit" on
// civilworkdpr-activity-reporting/work-done) must still be able to act on
// an activity that specifically names them — gating on those page rights
// here would 403 exactly the people this workflow is meant to let approve.
router.post("/:rungId/approval/approve", authMiddleware, handleApproveLevel);
router.post("/:rungId/approval/reject", authMiddleware, handleRejectLevel);
// Plain PUT aliases at the shared Approval Inbox's default path shape
// (${endpoint}/${recordId}/${action}) — see ApprovalInbox.tsx's
// MODULE_CONFIG["civilworkdpr-approval"] entry and ApprovalActions.tsx.
router.put("/:rungId/approve", authMiddleware, handleApproveLevel);
router.put("/:rungId/reject", authMiddleware, handleRejectLevel);

// GET /approvals/pending-count — how many Completed, QC-passed activities
// are sitting at a level the viewer can act on right now (named on that
// level, or super_admin). Polled by the sidebar for the Reporting nav
// item's badge — same "poll a small count endpoint" shape as the Approval
// Inbox badge (approvalInbox.js's own /count), just scoped to this
// separate per-assignment workflow instead of the module-wide one.
router.get(
  "/approvals/pending-count",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "view"),
  async (req, res) => {
    const viewerUserId = req.user?.userId ?? req.user?.id ?? null;
    const isSuperAdmin = approvesEveryStep(req.user?.role); // full-access roles: every approval step, in parallel
    if (!viewerUserId) return res.json({ count: 0 });
    try {
      const pool = await getPool();
      const candidates = await pool.request().query(`
        SELECT daa.Id AS assignmentId, daa.ApprovalLevelsJson AS approvalLevelsJson
        FROM dbo.DependencyActivityAssignment daa
        JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
        JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
        WHERE daa.Status = 'COMPLETED'
          AND daa.IsCurrent = 1${projectPredicate(req.projectScope, "dm.ProjectId")}
          AND (
            SELECT TOP 1 qc.Decision FROM dbo.DependencyActivityQc qc
            WHERE qc.AssignmentId = daa.Id ORDER BY qc.QcAt DESC, qc.Id DESC
          ) = 'APPROVED'
      `);
      if (!candidates.recordset.length) return res.json({ count: 0 });

      const ids = candidates.recordset.map((c) => c.assignmentId);
      const approvalsRes = await pool.request().query(`
        SELECT AssignmentId AS assignmentId, LevelId AS levelId, ApproverUserId AS approverUserId
        FROM dbo.DependencyActivityApproval WHERE AssignmentId IN (${ids.join(",")})
      `);
      const approvalsByAssignment = new Map();
      for (const a of approvalsRes.recordset) {
        if (!approvalsByAssignment.has(a.assignmentId)) approvalsByAssignment.set(a.assignmentId, []);
        approvalsByAssignment.get(a.assignmentId).push(a);
      }

      let count = 0;
      for (const c of candidates.recordset) {
        let levels = [];
        try { levels = JSON.parse(c.approvalLevelsJson || "[]"); } catch { levels = []; }
        // No levels configured — only a super_admin can act on this
        // implicit single step (see handleApproveLevel's no-levels branch).
        if (!levels.length) {
          if (isSuperAdmin) count++;
          continue;
        }
        const approvals = approvalsByAssignment.get(c.assignmentId) || [];
        const currentLevelIndex = firstUnsatisfiedLevelIndex(levels, approvals);
        if (currentLevelIndex == null) continue;
        const currentLevel = levels[currentLevelIndex];
        const alreadyActed = approvals.some(
          (x) => x.levelId === currentLevel.id && Number(x.approverUserId) === Number(viewerUserId),
        );
        if (alreadyActed) continue;
        if (isSuperAdmin || currentLevel.userIds.map(Number).includes(Number(viewerUserId))) count++;
      }
      res.json({ count });
    } catch (err) {
      console.error("[dependency-activity-assignment] GET /approvals/pending-count error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// PATCH /:rungId/status — move a rung between report statuses, and/or
// update its Remarks (the Activity Detail modal's Remarks textarea saves
// on blur independently of the status dropdown) and/or its ProgressPercent
// (the modal's draggable progress bar, saved on drag-release) — all three
// are independent, so at least one must be present but none are required
// together.
//
// Manual status moves are just In Progress <-> Hold (mirrors
// allowedNextStatuses() in the frontend's dependencyActivityAssignmentApi.ts
// — keep the two in sync). Completed is reachable only bundled with
// progressPercent === 100 in this same request (the drag bar sends both
// together) — never chosen on its own. Rework's one way out is manually
// re-opening to In Progress. Approved/Cancelled are no longer settable
// here at all — Approved/Rework come only from the QC decision route
// above.
//
// ProgressPercent is a one-way ratchet — it can only increase, never
// decrease (dragging to 45% then means the bar can go to 50 but not back
// to 40), and once the activity is Completed it's locked outright: no
// further ProgressPercent change is accepted at all, forward or back. A
// mistaken 100% now has to go through QC sending it back for rework (a
// fresh attempt, not editing this one), not a drag on the same bar.
// PUT /:rungId/priority — change the Priority of the activity's current allocation (the same column the Work Allocation
// form saves), so Reporting and Work Allocation always agree. null / blank clears it.
router.put(
  "/:rungId/priority",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "edit"),
  async (req, res) => {
    const rungId = parseInt(req.params.rungId, 10);
    if (!Number.isInteger(rungId)) return res.status(400).json({ error: "Invalid activity" });
    const priority = req.body?.priority || null;
    if (priority && !PRIORITY_VALUES.has(priority)) {
      return res.status(400).json({ error: `priority must be one of: ${[...PRIORITY_VALUES].join(", ")}` });
    }
    try {
      const pool = await getPool();
      const r = await pool.request()
        .input("rungId", sql.Int, rungId)
        .input("priority", sql.NVarChar(20), priority)
        .input("by", sql.NVarChar(200), req.user?.email || req.user?.name || "system")
        .query(`UPDATE dbo.DependencyActivityAssignment SET Priority = @priority, UpdatedBy = @by, UpdatedAt = SYSDATETIME()
                WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1`);
      if (!r.rowsAffected[0]) return res.status(404).json({ error: "This activity has no allocation yet" });
      res.json({ priority });
    } catch (err) {
      console.error("[dependency-activity-assignment] PUT /:rungId/priority error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// PUT /:rungId/tag — tag this reported activity (a new name is saved to the DPR Tag Master; blank clears it, and the
// activity falls back to its Activity Master tag).
router.put(
  "/:rungId/tag",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "edit"),
  async (req, res) => {
    const rungId = parseInt(req.params.rungId, 10);
    if (!Number.isInteger(rungId)) return res.status(400).json({ error: "Invalid activity" });
    try {
      const pool = await getPool();
      const tagId = await findOrCreateTag(pool, req.body?.tagName, req.user?.email || req.user?.name);
      const r = await pool.request()
        .input("rungId", sql.Int, rungId)
        .input("tagId", sql.Int, tagId)
        .query("UPDATE dbo.DependencyMasterActivity SET TagId = @tagId WHERE Id = @rungId");
      if (!r.rowsAffected[0]) return res.status(404).json({ error: "Activity not found" });
      await bumpCacheVersion("dpr-tag-master");
      res.json({ message: "Tag saved", tagId });
    } catch (err) {
      console.error("[dependency-activity-assignment] PUT /:rungId/tag error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

router.patch(
  "/:rungId/status",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "edit"),
  async (req, res) => {
  const rungId = parseInt(req.params.rungId, 10);
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });

  const hasStatus = req.body?.status !== undefined;
  const hasRemarks = req.body?.remarks !== undefined;
  const hasProgress = req.body?.progressPercent !== undefined;
  if (!hasStatus && !hasRemarks && !hasProgress) {
    return res.status(400).json({ error: "status, remarks or progressPercent is required" });
  }

  const status = hasStatus ? String(req.body.status).toUpperCase() : null;
  if (hasStatus && !STATUS_VALUES.has(status)) {
    return res.status(400).json({ error: `status must be one of: ${[...STATUS_VALUES].join(", ")}` });
  }
  const remarks = hasRemarks ? String(req.body.remarks || "").slice(0, 1000) : null;
  // append: this is one more remark, not an edit of the earlier one — the day's logbook
  // entry keeps every remark of the day instead of being overwritten by the last.
  const appendRemark = hasRemarks && req.body?.append === true && !!remarks.trim();
  const progressPercent = hasProgress ? parseInt(req.body.progressPercent, 10) : null;
  if (hasProgress && (!Number.isFinite(progressPercent) || progressPercent < 0 || progressPercent > 100)) {
    return res.status(400).json({ error: "progressPercent must be an integer between 0 and 100" });
  }

  const actor = req.user?.email || req.user?.name || "system";

  try {
    const pool = await getPool();

    const MANUAL_STATUSES = new Set(["IN_PROGRESS", "HOLD"]);
    let current = null;
    let currentProgress = null;
    let assignmentId = null;
    if (hasStatus || hasProgress || hasRemarks) {
      const cur = await pool.request().input("rungId", sql.Int, rungId).query(
        "SELECT Id, Status, ProgressPercent FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1",
      );
      assignmentId = cur.recordset[0]?.Id ?? null;
      current = cur.recordset[0]?.Status;
      currentProgress = cur.recordset[0]?.ProgressPercent;
    }

    // Work is reported by the engineer it was given to — a step nobody was
    // assigned can't be started or progressed (cancelling it still can).
    if ((hasProgress || (hasStatus && status !== "CANCELLED")) && assignmentId != null) {
      const eng = (await pool.request().input("aid", sql.Int, assignmentId)
        .query("SELECT COUNT(*) AS n FROM dbo.DependencyActivityEngineer WHERE AssignmentId = @aid")).recordset[0].n;
      if (!eng) return res.status(400).json({ error: "Assign an engineer to this step first — nobody has been given this work yet." });
    }

    // Reporting is not tied to the chain's order: work on site happens in whatever order it happens, so any
    // allocated rung can be reported on whether or not the rungs before it are done.

    if (hasProgress) {
      if (current === "COMPLETED") {
        return res.status(400).json({ error: "Work Done is locked once an activity is Completed." });
      }
      if (currentProgress != null && progressPercent < currentProgress) {
        return res.status(400).json({ error: "Work Done can only move forward, not backward." });
      }
    }

    // An assigned engineer's activity sits at Allocated (or, for legacy
    // rows, Pending) until they actually report progress for the first
    // time — this is that moment, whether it lands on IN_PROGRESS via
    // autoStatus below or jumps straight to COMPLETED (drag-to-100% bundles
    // status: "COMPLETED" into this same request — see the COMPLETED
    // branch further down). FirstReportedAt captures the actual date work
    // began, as opposed to StartDate's merely tentative plan — set once and
    // never overwritten, so (FirstReportedAt - StartDate) is how many days
    // late (or early/on-time, if <= 0) the activity actually started.
    const isFirstReport = hasProgress && (current === "PENDING" || current === "ALLOCATED");
    let autoStatus = null;
    if (isFirstReport && !hasStatus) {
      autoStatus = "IN_PROGRESS";
    }

    if (hasStatus) {
      if (current && current !== status) {
        if (current === "CANCELLED") {
          return res.status(400).json({ error: "A Cancelled activity can't be changed." });
        } else if (status === "CANCELLED") {
          // Allowed from any stage, per explicit instruction — Cancel is
          // the one manual move with no forward-only restriction. What it
          // was right before is snapshotted below (PreCancelStatus) so a
          // super_admin restoring it later (see POST /:rungId/restore)
          // knows whether to put it back at APPROVED or IN_PROGRESS.
        } else if (status === "COMPLETED") {
          if (!(hasProgress && progressPercent === 100)) {
            return res.status(400).json({ error: "Completed is set automatically when work reaches 100%." });
          }
          // PENDING/ALLOCATED is allowed here too — an engineer's very
          // first report can go straight to 100% in one drag, bundling
          // progressPercent and status together (see the comment on this
          // route) before autoStatus above ever gets a chance to land it
          // on IN_PROGRESS first.
          if (!MANUAL_STATUSES.has(current) && current !== "PENDING" && current !== "ALLOCATED") {
            return res.status(400).json({ error: "Only an In Progress or Hold activity can be completed." });
          }
        } else if (current === "REWORK" && status === "IN_PROGRESS") {
          // Allowed — manually re-opening a reworked activity to redo it.
        } else if (!MANUAL_STATUSES.has(status)) {
          return res.status(400).json({ error: "Status can only be manually set to In Progress or Hold." });
        } else if (!MANUAL_STATUSES.has(current) && current !== "PENDING" && current !== "ALLOCATED") {
          return res.status(400).json({ error: "This activity's status can no longer be changed manually." });
        }
      }
    }
    const effectiveStatus = hasStatus ? status : autoStatus;
    const setClauses = [];
    if (effectiveStatus) setClauses.push("Status = @status");
    if (hasRemarks) setClauses.push("Remarks = @remarks");
    if (hasProgress) setClauses.push("ProgressPercent = @progressPercent");
    if (isFirstReport) setClauses.push("FirstReportedAt = CAST(SYSDATETIME() AS DATE)");
    // Put back In Progress after a hold = Resumed; going on hold again clears it.
    if (hasStatus && (await hasResumedAt(pool))) {
      if (current === "HOLD" && status === "IN_PROGRESS") setClauses.push("ResumedAt = SYSDATETIME()");
      else if (status === "HOLD") setClauses.push("ResumedAt = NULL");
    }
    const capturingPreCancel = hasStatus && status === "CANCELLED" && current && current !== "CANCELLED";
    if (capturingPreCancel) setClauses.push("PreCancelStatus = @preCancelStatus");
    const request = pool.request()
      .input("rungId", sql.Int, rungId)
      .input("updatedBy", sql.NVarChar(200), actor);
    if (effectiveStatus) request.input("status", sql.NVarChar(20), effectiveStatus);
    if (hasRemarks) request.input("remarks", sql.NVarChar(1000), remarks);
    if (hasProgress) request.input("progressPercent", sql.Int, progressPercent);
    if (capturingPreCancel) request.input("preCancelStatus", sql.NVarChar(20), current);

    const result = await request.query(`
      UPDATE dbo.DependencyActivityAssignment
      SET ${setClauses.join(", ")}, UpdatedBy = @updatedBy, UpdatedAt = SYSDATETIME()
      WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1
    `);
    if (!result.rowsAffected[0]) {
      return res.status(404).json({ error: "No assignment found for this rung" });
    }

    // Audit trail for Work Reporting — who touched the progress bar or
    // Remarks, and when. Status-only moves (Hold/Cancel from the dropdown)
    // aren't logged here; those already show up in the rework/QC history.
    if (hasProgress || hasRemarks) {
      await pool.request()
        .input("assignmentId", sql.Int, assignmentId)
        .input("fromProgress", sql.Int, hasProgress ? currentProgress : null)
        .input("toProgress", sql.Int, hasProgress ? progressPercent : null)
        .input("remarks", sql.NVarChar(1000), hasRemarks ? remarks : null)
        .input("statusAfter", sql.NVarChar(20), effectiveStatus || current)
        .input("loggedBy", sql.NVarChar(200), actor)
        .query(`
          INSERT INTO dbo.DependencyActivityProgressLog
            (AssignmentId, FromProgressPercent, ToProgressPercent, Remarks, StatusAfter, LoggedBy)
          VALUES
            (@assignmentId, @fromProgress, @toProgress, @remarks, @statusAfter, @loggedBy)
        `);
    }

    // Logbook: today's entry — reuses this same route's own validation
    // (ratchet, Completed-lock, first-report) rather than a parallel write
    // path, so DependencyActivityDailyLog always mirrors exactly what this
    // request just committed to the live assignment. Only ever written for
    // TODAY (never backdated, never a future date) — "today's entry" is
    // the one actively editable thing; once the day passes, whatever got
    // saved here is that day's permanent record, and tomorrow's edits
    // start a fresh row rather than overwriting it. A Remarks-only save
    // still needs the current ProgressPercent to persist alongside it (and
    // vice versa) since a day's row is one whole snapshot, not two
    // independently-optional halves.
    if (hasProgress || hasRemarks) {
      const finalRes = await pool.request().input("rungId", sql.Int, rungId).query(
        "SELECT ProgressPercent, Remarks FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1",
      );
      const final = finalRes.recordset[0] || {};
      await pool.request()
        .input("rungId", sql.Int, rungId)
        .input("progressPercent", sql.Int, final.ProgressPercent ?? null)
        .input("remarks", sql.NVarChar(1000), final.Remarks ?? null)
        .input("append", sql.Bit, appendRemark ? 1 : 0)
        .input("by", sql.NVarChar(200), actor).query(`
          MERGE dbo.DependencyActivityDailyLog AS target
          USING (VALUES (@rungId, CAST(SYSDATETIME() AS DATE))) AS src (RungId, LogDate)
            ON target.DependencyMasterActivityId = src.RungId AND target.LogDate = src.LogDate
          WHEN MATCHED THEN
            UPDATE SET ProgressPercent = @progressPercent,
                       Remarks = CASE WHEN @append = 1 AND ISNULL(target.Remarks, N'') <> N''
                                      THEN RIGHT(target.Remarks + NCHAR(10) + @remarks, 1000)
                                      ELSE @remarks END,
                       UpdatedBy = @by, UpdatedAt = SYSDATETIME()
          WHEN NOT MATCHED THEN
            INSERT (DependencyMasterActivityId, LogDate, ProgressPercent, Remarks, CreatedBy)
            VALUES (src.RungId, src.LogDate, @progressPercent, @remarks, @by);
        `);
    }

    // Dates the allocation left blank are worked out from the reporting itself, never over what someone entered:
    //   Start date - the first day work was reported (FirstReportedAt; the same day the logbook's first entry has).
    //   End date   - the day it reaches 100% - the same day as the start, or later; never before the start.
    //   Days       - start to end, counting both days (the same count the allocation form uses).
    let dates = null;
    if (hasProgress && progressPercent > 0) {
      const d = await pool.request()
        .input("rungId", sql.Int, rungId)
        .input("done", sql.Bit, progressPercent === 100 ? 1 : 0).query(`
          DECLARE @today DATE = CAST(SYSDATETIME() AS DATE);
          UPDATE dbo.DependencyActivityAssignment
            SET StartDate = COALESCE(FirstReportedAt, @today)
            WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1 AND StartDate IS NULL;
          IF @done = 1
            UPDATE dbo.DependencyActivityAssignment
              SET EndDate = CASE WHEN StartDate > @today THEN StartDate ELSE @today END
              WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1 AND EndDate IS NULL AND StartDate IS NOT NULL;
          UPDATE dbo.DependencyActivityAssignment
            SET Days = DATEDIFF(DAY, StartDate, EndDate) + 1
            WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1 AND Days IS NULL
              AND StartDate IS NOT NULL AND EndDate IS NOT NULL AND EndDate >= StartDate;
          SELECT CONVERT(VARCHAR(10), StartDate, 23) AS startDate, CONVERT(VARCHAR(10), EndDate, 23) AS endDate, Days AS days
            FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1;
        `);
      dates = d.recordset[0] || null;
    }

    res.json({ success: true, status: effectiveStatus, remarks, progressPercent, ...(dates ? { startDate: dates.startDate, endDate: dates.endDate, days: dates.days } : {}) });
  } catch (err) {
    console.error("[dependency-activity-assignment] PATCH /:rungId/status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /:rungId/progress-log — Work Reporting's audit trail: every past
// progress-bar/Remarks update on this rung's CURRENT attempt, newest
// first, with who made it and when. Read-only — nothing here is acted on.
router.get(
  "/:rungId/progress-log",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "view"),
  async (req, res) => {
    const rungId = parseInt(req.params.rungId, 10);
    if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
    try {
      const pool = await getPool();
      const r = await pool.request().input("rungId", sql.Int, rungId).query(`
        SELECT pl.Id AS id, pl.FromProgressPercent AS fromProgressPercent,
               pl.ToProgressPercent AS toProgressPercent, pl.Remarks AS remarks,
               pl.StatusAfter AS statusAfter, pl.LoggedBy AS loggedBy, pl.LoggedAt AS loggedAt
        FROM dbo.DependencyActivityProgressLog pl
        JOIN dbo.DependencyActivityAssignment daa ON daa.Id = pl.AssignmentId
        WHERE daa.DependencyMasterActivityId = @rungId AND daa.IsCurrent = 1
        ORDER BY pl.LoggedAt DESC, pl.Id DESC
      `);
      res.json(r.recordset);
    } catch (err) {
      console.error("[dependency-activity-assignment] GET /:rungId/progress-log error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// GET /:rungId/daily-log — the actual logbook: one row per day this
// activity was ever reported on (see the PATCH /:rungId/status MERGE that
// writes these), each a permanent snapshot of that day's Progress% and
// Remarks, plus how many photos were taken that day. Newest first;
// read-only — a day's row is only ever written by that same day's own
// PATCH, never edited retroactively from here.
router.get(
  "/:rungId/daily-log",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "view"),
  async (req, res) => {
    const rungId = parseInt(req.params.rungId, 10);
    if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
    try {
      const pool = await getPool();
      const r = await pool.request().input("rungId", sql.Int, rungId).query(`
        SELECT dl.Id AS id, dl.LogDate AS logDate, dl.ProgressPercent AS progressPercent,
               dl.Remarks AS remarks, dl.CreatedBy AS createdBy, dl.UpdatedBy AS updatedBy,
               dl.UpdatedAt AS updatedAt,
               (SELECT COUNT(*) FROM dbo.ActivityPhoto ap WHERE ap.DependencyMasterActivityId = @rungId AND ap.LogDate = dl.LogDate) AS photoCount
        FROM dbo.DependencyActivityDailyLog dl
        WHERE dl.DependencyMasterActivityId = @rungId
        ORDER BY dl.LogDate DESC
      `);
      res.json(r.recordset);
    } catch (err) {
      console.error("[dependency-activity-assignment] GET /:rungId/daily-log error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// DELETE /:rungId/daily-log/:logId — removes one logbook day. Only the
// log row goes; the live assignment's progress/remarks and that day's
// photos are untouched.
router.delete(
  "/:rungId/daily-log/:logId",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "edit"),
  async (req, res) => {
    const rungId = parseInt(req.params.rungId, 10);
    const logId = parseInt(req.params.logId, 10);
    if (!Number.isFinite(rungId) || !Number.isFinite(logId)) return res.status(400).json({ error: "Invalid id" });
    try {
      const pool = await getPool();
      const r = await pool.request()
        .input("rungId", sql.Int, rungId)
        .input("logId", sql.Int, logId)
        .query("DELETE FROM dbo.DependencyActivityDailyLog WHERE Id = @logId AND DependencyMasterActivityId = @rungId");
      if (!r.rowsAffected[0]) return res.status(404).json({ error: "Daily log entry not found" });
      res.json({ success: true });
    } catch (err) {
      console.error("[dependency-activity-assignment] DELETE /:rungId/daily-log/:logId error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// POST /:rungId/restore — bring a Cancelled activity back. super_admin
// only, deliberately checked by role directly rather than a page right —
// this is meant to be a rare, deliberate override, not something granted
// out via Menu Rights. Restores to APPROVED if that's genuinely what it
// was before being cancelled (PreCancelStatus, captured by the status
// PATCH above). Anything else — it was never actually approved — starts
// over: the cancelled attempt is kept as history and a fresh one is forked
// (forkAssignmentForRework, source RESTORE) at Allocated with the bar at 0,
// so it is reported again from zero and goes through QC/Approval afresh,
// rather than resuming with the old Work Done (and any old QC pass) still on it.
router.post("/:rungId/restore", authMiddleware, async (req, res) => {
  if (!isSuperAdminRole(req.user?.role)) {
    return res.status(403).json({ error: "Only a super admin can restore a Cancelled activity." });
  }
  const rungId = parseInt(req.params.rungId, 10);
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });

  try {
    const pool = await getPool();
    const cur = await pool.request().input("rungId", sql.Int, rungId).query(
      "SELECT Id, Status, PreCancelStatus FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1",
    );
    if (!cur.recordset.length) return res.status(404).json({ error: "No assignment found for this rung" });
    if (cur.recordset[0].Status !== "CANCELLED") {
      return res.status(400).json({ error: "Only a Cancelled activity can be restored." });
    }
    const actor = req.user?.email || req.user?.name || "system";

    if (cur.recordset[0].PreCancelStatus === "APPROVED") {
      await pool.request()
        .input("id", sql.Int, cur.recordset[0].Id)
        .input("by", sql.NVarChar(200), actor)
        .query(`
          UPDATE dbo.DependencyActivityAssignment
          SET Status = 'APPROVED', PreCancelStatus = NULL, UpdatedBy = @by, UpdatedAt = SYSDATETIME()
          WHERE Id = @id
        `);
      return res.json({ success: true, status: "APPROVED" });
    }

    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const newId = await forkAssignmentForRework(tx, cur.recordset[0].Id, rungId, "Cancelled, then restored — started over", "RESTORE", actor);
      const st = (await new sql.Request(tx).input("id", sql.Int, newId)
        .query("SELECT Status FROM dbo.DependencyActivityAssignment WHERE Id = @id")).recordset[0].Status;
      await tx.commit();
      res.json({ success: true, status: st, assignmentId: newId });
    } catch (e) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw e;
    }
  } catch (err) {
    console.error("[dependency-activity-assignment] POST /:rungId/restore error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /:rungId/attempts — every assignment attempt ever made against this
// rung, oldest first, each with engineer/QC names and whatever
// ReworkReason/ReworkSource explains why it was superseded (see migration
// 488). The "keep the history of the reworked task" view — surfaced as a
// small history list in the Activity Detail modal once a rung has more
// than one attempt.
router.get(
  "/:rungId/attempts",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done", "civilworkdpr-quality-check"], "view"),
  async (req, res) => {
    const rungId = parseInt(req.params.rungId, 10);
    if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
    try {
      const pool = await getPool();
      const r = await pool.request().input("rungId", sql.Int, rungId).query(`
        SELECT
          daa.Id AS assignmentId, daa.AttemptNo AS attemptNo, daa.IsCurrent AS isCurrent,
          daa.Status AS status, daa.StartDate AS startDate, daa.EndDate AS endDate,
          daa.ReworkFromAssignmentId AS reworkFromAssignmentId,
          daa.ReworkReason AS reworkReason, daa.ReworkSource AS reworkSource,
          daa.CreatedAt AS createdAt, daa.UpdatedAt AS updatedAt,
          (
            SELECT STRING_AGG(u.name, ', ') WITHIN GROUP (ORDER BY u.name)
            FROM dbo.DependencyActivityEngineer dae
            JOIN dbo.users u ON u.id = dae.EngineerId
            WHERE dae.AssignmentId = daa.Id
          ) AS engineerNames
        FROM dbo.DependencyActivityAssignment daa
        WHERE daa.DependencyMasterActivityId = @rungId
        ORDER BY daa.AttemptNo ASC, daa.Id ASC
      `);
      res.json(r.recordset.map((row) => ({ ...row, isCurrent: !!row.isCurrent })));
    } catch (err) {
      console.error("[dependency-activity-assignment] GET /:rungId/attempts error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// NOTE: this used to be PUT /engineer-approval/:id/confirm — each assigned
// engineer individually confirming their own task, surfaced as an Approval
// Inbox entry per engineer, gating ALLOCATED -> IN_PROGRESS. Removed:
// assigning engineers now starts work immediately (see the auto status
// transition in POST /:rungId above), and approval of the finished work is
// instead scoped per-assignment via ApprovalLevelsJson (set in that same
// route) — enforced wherever the actual approve action lives (Work
// Reporting), not here. dbo.DependencyActivityEngineer's Approved/ApprovedAt
// columns are left in place but no longer written to by anything.

// GET /engineers — active users, for the "Engineer Assign" picker on Work
// Reporting's per-rung assignment popup. Deliberately NOT gated behind
// PRIVILEGED_ROLES (see users.js GET /) — any authenticated Civil Work DPR
// user needs to be able to assign an engineer, same open-list precedent as
// GET /legal-executives in users.js.
router.get("/engineers", authMiddleware, async (req, res) => {
  try {
    const pool = await getPool();
    const r = await pool.request().query(`
      -- Staff only: a login linked to a supplier / contractor / customer
      -- account (LinkedLHeadId) is an external portal user, never site staff.
      SELECT id, name FROM dbo.users WHERE ISNULL(discontinue, 0) = 0 AND LinkedLHeadId IS NULL ORDER BY name ASC
    `);
    res.json(r.recordset);
  } catch (err) {
    console.error("[dependency-activity-assignment] GET /engineers error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /contractors?projectId= — contractors for the "Labour/Material Given
// By" pickers, sourced from Contractor Master (dbo.AccountHeadMaster WHERE
// LHeadType='C'). Prefers contractors already allocated to this project
// (dbo.ContractorAllocation) so the list stays project-relevant where that
// data exists, but falls back to the full Contractor Master roster when the
// project has no allocations yet — an empty dropdown because nobody's
// gotten around to recording an allocation is worse than an unscoped list.
router.get("/contractors", authMiddleware, async (req, res) => {
  const projectId = parseInt(req.query.projectId, 10);
  if (!Number.isFinite(projectId)) return res.status(400).json({ error: "projectId is required" });
  try {
    const pool = await getPool();
    const scoped = await pool.request().input("projectId", sql.Int, projectId).query(`
      SELECT DISTINCT ahm.LHeadId AS id, ahm.LHeadName AS name
      FROM dbo.ContractorAllocation ca
      JOIN dbo.AccountHeadMaster ahm ON ahm.LHeadId = ca.ContractorLHeadId
      WHERE ca.ProjectId = @projectId AND ISNULL(ahm.LHeadStatus, 1) = 1
      ORDER BY ahm.LHeadName ASC
    `);
    if (scoped.recordset.length) return res.json(scoped.recordset);

    const all = await pool.request().query(`
      SELECT LHeadId AS id, LHeadName AS name
      FROM dbo.AccountHeadMaster
      WHERE LHeadType = 'C' AND ISNULL(LHeadStatus, 1) = 1
      ORDER BY LHeadName ASC
    `);
    res.json(all.recordset);
  } catch (err) {
    console.error("[dependency-activity-assignment] GET /contractors error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /:rungId — the existing assignment (if any) for one
// DependencyMasterActivity row, plus the candidate material list sourced
// from that rung's own ActivityItems links (Activity Master's "linked
// items" tab), so the popup can render quantity inputs for exactly the
// items the activity actually uses.
router.get("/:rungId", authMiddleware, async (req, res) => {
  const rungId = parseInt(req.params.rungId, 10);
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });

  try {
    const pool = await getPool();

    const rungRes = await pool.request().input("rungId", sql.Int, rungId).query(`
      SELECT dma.Id, dma.ActivityId FROM dbo.DependencyMasterActivity dma WHERE dma.Id = @rungId
    `);
    if (!rungRes.recordset.length) return res.status(404).json({ error: "Activity rung not found" });
    const activityId = rungRes.recordset[0].ActivityId;

    // "Days of Completion" from the Activity Master — the default for this allocation's Days.
    // (Column arrives with migration 533; a server that hasn't applied it just has no default.)
    let daysOfCompletion = null;
    try {
      const dayRes = await pool.request().input("activityId", sql.Int, activityId)
        .query("SELECT days_of_completion FROM dbo.ActivityMaster WHERE id = @activityId");
      daysOfCompletion = dayRes.recordset[0]?.days_of_completion ?? null;
    } catch (_) { /* column not there yet */ }

    const itemsRes = await pool.request().input("activityId", sql.Int, activityId).query(`
      SELECT img.M_Id AS itemId, img.M_Name AS itemName, img.M_code AS itemCode, img.M_UOM AS uom
      FROM dbo.ActivityItems ai
      JOIN dbo.Item_Master_Group img ON img.M_Id = ai.ItemId
      WHERE ai.ActivityId = @activityId
      ORDER BY img.M_Name ASC
    `);

    const assignRes = await pool.request().input("rungId", sql.Int, rungId).query(`
      SELECT
        Id AS assignmentId, StartDate AS startDate, Days AS days, EndDate AS endDate,
        LabourSource AS labourSource, MaterialSource AS materialSource,
        LabourContractorId AS labourContractorId, MaterialContractorId AS materialContractorId,
        Description AS description, Remarks AS remarks, Priority AS priority, ApprovalLevelsJson AS approvalLevelsJson,
        ReworkFromAssignmentId AS reworkFromAssignmentId
      FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1
    `);
    const assignment = assignRes.recordset[0] || null;

    // Whose labour / material it is, by name: the project's developer company, or the named
    // contractor — so a reviewer sees a company, not just "Developer".
    let labourSourceName = null;
    let materialSourceName = null;
    let qcStatus = null;
    if (assignment) {
      const devRes = await pool.request().input("rungId", sql.Int, rungId).query(`
        SELECT c.name AS developerName
        FROM dbo.DependencyMasterActivity dma
        JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
        LEFT JOIN dbo.enterprise p ON p.id = dm.ProjectId
        LEFT JOIN dbo.enterprise c ON c.id = p.company_id
        WHERE dma.Id = @rungId
      `);
      const developerName = devRes.recordset[0]?.developerName ?? null;
      const contractorIds = [assignment.labourContractorId, assignment.materialContractorId].filter((v) => v != null);
      const contractorName = new Map();
      if (contractorIds.length) {
        const cr = await pool.request().query(
          `SELECT LHeadId AS id, LHeadName AS name FROM dbo.AccountHeadMaster WHERE LHeadId IN (${contractorIds.map((v) => parseInt(v, 10)).join(",")})`,
        );
        cr.recordset.forEach((r) => contractorName.set(r.id, r.name));
      }
      const nameFor = (source, contractorId) =>
        source === "DEVELOPER" ? developerName : source === "CONTRACTOR" ? contractorName.get(contractorId) ?? null : null;
      labourSourceName = nameFor(assignment.labourSource, assignment.labourContractorId);
      materialSourceName = nameFor(assignment.materialSource, assignment.materialContractorId);

      // QC: the latest decision on THIS attempt, if any (none yet = not reviewed).
      const qcRes = await pool.request().input("assignmentId", sql.Int, assignment.assignmentId).query(`
        SELECT TOP 1 qc.Id AS id, qc.Decision AS decision, qc.Remarks AS remarks, qc.QcAt AS qcAt,
               COALESCE(u.name, qc.QcBy) AS qcBy
        FROM dbo.DependencyActivityQc qc
        LEFT JOIN dbo.users u ON u.email = qc.QcBy
        WHERE qc.AssignmentId = @assignmentId
        ORDER BY qc.QcAt DESC, qc.Id DESC
      `);
      qcStatus = qcRes.recordset[0] || null;
      if (qcStatus) {
        // Each checkpoint's rating (Poor / Good / Excellent) from that same decision.
        const checksRes = await pool.request().input("qcId", sql.Int, qcStatus.id).query(`
          SELECT FieldName AS fieldName, Passed AS passed, Rating AS rating, Note AS note
          FROM dbo.DependencyActivityQcCheck WHERE QcId = @qcId ORDER BY Id
        `);
        qcStatus = { ...qcStatus, checks: checksRes.recordset.map((c) => ({ ...c, passed: !!c.passed })) };
        delete qcStatus.id;
      }
    }

    let materials = [];
    let engineerIds = [];
    let qcUserIds = [];
    let checkpoints = [];
    let approvalLevels = [];
    if (assignment) {
      const matRes = await pool.request().input("assignmentId", sql.Int, assignment.assignmentId).query(`
        SELECT ItemId AS itemId, Quantity AS quantity
        FROM dbo.DependencyActivityMaterial WHERE AssignmentId = @assignmentId
      `);
      materials = matRes.recordset;

      const engRes = await pool.request().input("assignmentId", sql.Int, assignment.assignmentId).query(`
        SELECT EngineerId AS engineerId FROM dbo.DependencyActivityEngineer WHERE AssignmentId = @assignmentId
      `);
      engineerIds = engRes.recordset.map((r) => r.engineerId);

      const qcRes = await pool.request().input("assignmentId", sql.Int, assignment.assignmentId).query(`
        SELECT QcUserId AS qcUserId FROM dbo.DependencyActivityQcAssignee WHERE AssignmentId = @assignmentId
      `);
      qcUserIds = qcRes.recordset.map((r) => r.qcUserId);

      try {
        approvalLevels = assignment.approvalLevelsJson ? JSON.parse(assignment.approvalLevelsJson) : [];
      } catch {
        approvalLevels = [];
      }

      // Auto-seed this assignment's checklist from the activity's configured
      // template (Activity Master, dbo.ActivityCheckpointTemplate, migration
      // 469) the first time it's viewed with none yet — replaces the old
      // "Add Checkpoints" manual picker that used to live in this same
      // modal. Only fires when truly empty so a legacy assignment that
      // already had checkpoints picked by hand (or a template added to
      // later) is never silently rewritten.
      const existingCp = await pool.request().input("assignmentId", sql.Int, assignment.assignmentId)
        .query(`SELECT TOP 1 1 AS found FROM dbo.DependencyActivityCheckpoint WHERE AssignmentId = @assignmentId`);
      if (existingCp.recordset.length === 0) {
        const templateRes = await pool.request().input("activityId", sql.Int, activityId).query(`
          SELECT t.SortOrder AS sortOrder, c.Id AS checkpointId, c.FieldName AS fieldName,
                 c.MinWaitDays AS minWaitDays, CAST(c.IsDaily AS BIT) AS isDaily
          FROM dbo.ActivityCheckpointTemplate t
          JOIN dbo.ActivityCheckpoint c ON c.Id = t.CheckpointId
          WHERE t.ActivityId = @activityId
          ORDER BY t.SortOrder ASC, t.Id ASC
        `);
        for (const row of templateRes.recordset) {
          await pool.request()
            .input("assignmentId", sql.Int, assignment.assignmentId)
            .input("checkpointId", sql.Int, row.checkpointId)
            .input("fieldName", sql.NVarChar(200), row.fieldName)
            .input("sortOrder", sql.Int, row.sortOrder)
            .input("minWaitDays", sql.Int, row.minWaitDays)
            .input("isDaily", sql.Bit, row.isDaily ? 1 : 0)
            .query(`
              INSERT INTO dbo.DependencyActivityCheckpoint
                (AssignmentId, CheckpointId, FieldName, SortOrder, MinWaitDays, IsDaily, IsChecked)
              VALUES (@assignmentId, @checkpointId, @fieldName, @sortOrder, @minWaitDays, @isDaily, 0)
            `);
        }
      }

      const cpRes = await pool.request().input("assignmentId", sql.Int, assignment.assignmentId).query(`
        SELECT c.Id AS id, c.CheckpointId AS checkpointId, c.FieldName AS fieldName, c.SortOrder AS sortOrder,
               c.IsChecked AS isChecked, c.MinWaitDays AS minWaitDays, CAST(c.IsDaily AS BIT) AS isDaily,
               (SELECT COUNT(*) FROM dbo.DependencyActivityCheckpointUpdate u WHERE u.AssignmentCheckpointId = c.Id) AS updateCount
        FROM dbo.DependencyActivityCheckpoint c WHERE c.AssignmentId = @assignmentId
        ORDER BY c.SortOrder ASC, c.Id ASC
      `);
      // On a rework attempt, the checkpoints Quality Check rated Poor last time (and that aren't
      // ticked again yet) are the ones to redo — flagged so the screens can make them blink.
      const reworkFields = new Set();
      if (assignment.reworkFromAssignmentId) {
        const rw = await pool.request().input("old", sql.Int, assignment.reworkFromAssignmentId).query(`
          SELECT ck.FieldName AS fieldName
          FROM dbo.DependencyActivityQcCheck ck
          WHERE ck.Rating = 'POOR'
            AND ck.QcId = (SELECT TOP 1 Id FROM dbo.DependencyActivityQc WHERE AssignmentId = @old ORDER BY QcAt DESC, Id DESC)
        `);
        rw.recordset.forEach((r) => reworkFields.add(r.fieldName));
      }
      checkpoints = cpRes.recordset.map((c) => ({
        ...c,
        isChecked: !!c.isChecked,
        isDaily: !!c.isDaily,
        needsRework: !c.isChecked && reworkFields.has(c.fieldName),
      }));
    }

    res.json({
      rungId,
      activityId,
      daysOfCompletion,
      candidateItems: itemsRes.recordset,
      assignment: assignment
        ? {
            engineerIds,
            qcUserIds,
            approvalLevels,
            startDate: assignment.startDate,
            days: assignment.days,
            endDate: assignment.endDate,
            labourSource: assignment.labourSource,
            materialSource: assignment.materialSource,
            labourContractorId: assignment.labourContractorId,
            materialContractorId: assignment.materialContractorId,
            labourSourceName,
            materialSourceName,
            qcStatus,
            description: assignment.description,
            remarks: assignment.remarks,
            priority: assignment.priority ?? null,
            materials,
            checkpoints,
          }
        : null,
    });
  } catch (err) {
    console.error("[dependency-activity-assignment] GET /:rungId error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Labour / Material Given By: who supplied it, from when (migration 695) ─────────────────────────────────────
// One row per period a source supplied the activity's labour or material. The first source starts on the allocation's
// start date; a different source saved later ends the open period today and starts the new one today. Per rung, so it
// runs on across rework attempts (which carry the same source forward).
const todayYmd = () => {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000); // the site's day (IST), not the server's UTC date
  return d.toISOString().slice(0, 10);
};
async function syncSourceLog(pool, rungId, kind, source, contractorId, startDate, actor) {
  const rows = (await pool.request().input("r", sql.Int, rungId).input("k", sql.NVarChar(10), kind).query(`
    SELECT Id, Source, ContractorId, StartedOn, EndedOn FROM dbo.DependencyAssignmentSourceLog
    WHERE RungId = @r AND Kind = @k ORDER BY StartedOn, Id
  `)).recordset;
  const open = rows.find((x) => x.EndedOn == null) || null;
  const cid = source === "CONTRACTOR" && Number.isFinite(contractorId) ? contractorId : null;
  const today = todayYmd();
  if (!source) {
    // Source cleared: the open period ends today.
    if (open) {
      await pool.request().input("id", sql.Int, open.Id).input("d", sql.Date, today).input("by", sql.NVarChar(200), actor)
        .query("UPDATE dbo.DependencyAssignmentSourceLog SET EndedOn = @d, EndedBy = @by WHERE Id = @id");
    }
    return;
  }
  const same = open && open.Source === source && (open.ContractorId ?? null) === cid;
  if (same) {
    // Still the first source: it follows the allocation's start date when that is changed.
    if (rows.length === 1 && startDate) {
      await pool.request().input("id", sql.Int, open.Id).input("d", sql.Date, startDate)
        .query("UPDATE dbo.DependencyAssignmentSourceLog SET StartedOn = @d WHERE Id = @id");
    }
    return;
  }
  // A new source: the open period ends today and the new one starts today — or, for the very first source, on the
  // allocation's start date.
  if (open) {
    await pool.request().input("id", sql.Int, open.Id).input("d", sql.Date, today).input("by", sql.NVarChar(200), actor)
      .query("UPDATE dbo.DependencyAssignmentSourceLog SET EndedOn = @d, EndedBy = @by WHERE Id = @id");
  }
  const startsOn = rows.length === 0 ? (startDate || today) : today;
  await pool.request()
    .input("r", sql.Int, rungId).input("k", sql.NVarChar(10), kind).input("s", sql.NVarChar(20), source)
    .input("c", sql.Int, cid).input("d", sql.Date, startsOn).input("by", sql.NVarChar(200), actor)
    .query(`INSERT INTO dbo.DependencyAssignmentSourceLog (RungId, Kind, Source, ContractorId, StartedOn, CreatedBy)
            VALUES (@r, @k, @s, @c, @d, @by)`);
}

// GET /:rungId/source-log — every labour / material source period of this activity, newest first, with the
// contractor's name and how many days it supplied (to today for the current one).
router.get("/:rungId/source-log", authMiddleware, async (req, res) => {
  const rungId = parseInt(req.params.rungId, 10);
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
  try {
    const pool = await getPool();
    const rows = (await pool.request().input("r", sql.Int, rungId).input("t", sql.Date, todayYmd()).query(`
      SELECT l.Id, l.Kind, l.Source, l.ContractorId, ah.LHeadName AS ContractorName,
             CONVERT(VARCHAR(10), l.StartedOn, 23) AS StartedOn, CONVERT(VARCHAR(10), l.EndedOn, 23) AS EndedOn,
             l.CreatedBy, l.EndedBy,
             CASE WHEN l.StartedOn > ISNULL(l.EndedOn, @t) THEN 0 ELSE DATEDIFF(DAY, l.StartedOn, ISNULL(l.EndedOn, @t)) + 1 END AS Days
      FROM dbo.DependencyAssignmentSourceLog l
      LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = l.ContractorId
      WHERE l.RungId = @r
      ORDER BY l.Kind, l.StartedOn DESC, l.Id DESC
    `)).recordset;
    res.json(rows.map((x) => ({
      id: x.Id, kind: x.Kind, source: x.Source, contractorId: x.ContractorId, contractorName: x.ContractorName || null,
      startedOn: x.StartedOn, endedOn: x.EndedOn, days: x.Days, current: x.EndedOn == null,
      createdBy: x.CreatedBy, endedBy: x.EndedBy,
    })));
  } catch (err) {
    console.error("[dependency-activity-assignment] GET /:rungId/source-log error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /:rungId — upsert the assignment for one rung: engineers, start
// date/duration/end date, labour & material source, description, remarks,
// and a material+quantity list. Engineers and materials are always replaced
// wholesale (delete + reinsert) rather than diffed — both lists are short,
// so this is simpler and avoids partial-update bugs.
router.post("/:rungId", authMiddleware, requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "edit"), async (req, res) => {
  const rungId = parseInt(req.params.rungId, 10);
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });

  const {
    engineerIds, qcUserIds, approvalLevels, startDate, days, endDate, labourSource, materialSource,
    labourContractorId, materialContractorId, description, remarks, materials, checkpoints, priority,
  } = req.body;

  // Only gate the moment this rung is actually being STARTED (still
  // Pending and engineers are being put on it) — a later edit to an
  // already-allocated/in-progress rung's materials/dates/remarks isn't
  // re-blocked just because some earlier rung is now, separately, not done.
  if (Array.isArray(engineerIds) && engineerIds.length) {
    const poolForCheck = await getPool();
    const curStatus = (await poolForCheck.request().input("rungId", sql.Int, rungId)
      .query("SELECT Status FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1"))
      .recordset[0]?.Status ?? "PENDING";
    if (curStatus === "PENDING") {
      const blockReason = await predecessorBlockReason(poolForCheck, rungId);
      if (blockReason) return res.status(400).json({ error: blockReason });
    }
  }

  if (engineerIds != null && !Array.isArray(engineerIds)) {
    return res.status(400).json({ error: "engineerIds must be an array" });
  }
  if (qcUserIds != null && !Array.isArray(qcUserIds)) {
    return res.status(400).json({ error: "qcUserIds must be an array" });
  }
  if (!Array.isArray(materials)) return res.status(400).json({ error: "materials must be an array" });
  // Engineers, QC checkers and approvers are staff — never an external portal
  // login (a supplier / contractor / customer account user).
  {
    const picked = [...(engineerIds || []), ...(qcUserIds || []),
      ...(Array.isArray(approvalLevels) ? approvalLevels.flatMap((l) => (Array.isArray(l?.userIds) ? l.userIds : [])) : [])]
      .map(Number).filter(Number.isInteger);
    if (picked.length) {
      const ext = (await (await getPool()).request().query(
        `SELECT name FROM dbo.users WHERE id IN (${[...new Set(picked)].join(",")}) AND (LinkedLHeadId IS NOT NULL OR ISNULL(discontinue, 0) = 1)`)).recordset;
      if (ext.length) return res.status(400).json({ error: `${ext.map((u) => u.name).join(", ")} can't be put on site work — only active staff (not supplier / contractor / customer logins)` });
    }
  }
  if (checkpoints != null && !Array.isArray(checkpoints)) {
    return res.status(400).json({ error: "checkpoints must be an array" });
  }
  // Each level: { id, label, userIds: number[], mode: "all" | "any" }. Kept
  // loose (not schema-validated field by field) — same trust level the
  // client-supplied checkpoints/materials arrays already get on this route.
  // Always sent by the modal (defaults to []), same as materials/checkpoints
  // — not a "send undefined to preserve" field.
  if (approvalLevels != null && !Array.isArray(approvalLevels)) {
    return res.status(400).json({ error: "approvalLevels must be an array" });
  }
  const approvalLevelsJson = JSON.stringify(
    (approvalLevels || [])
      .map((lvl, i) => ({
        id: lvl?.id || `level-${i + 1}`,
        label: String(lvl?.label || `Level ${i + 1}`).slice(0, 200),
        userIds: Array.isArray(lvl?.userIds) ? lvl.userIds.map((v) => parseInt(v, 10)).filter(Number.isFinite) : [],
        mode: lvl?.mode === "any" ? "any" : "all",
      }))
      .filter((lvl) => lvl.userIds.length > 0),
  );

  // A checkpoint with a MinWaitDays snapshot can't honestly be checked off
  // until that many days have passed since the activity's own start date
  // — enforced here (not just in the UI) since this route is the only
  // place checkpoint state is actually persisted.
  if (Array.isArray(checkpoints)) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (const row of checkpoints) {
      const minWaitDays = Number.isFinite(row.minWaitDays) ? row.minWaitDays : null;
      if (!row.isChecked || !minWaitDays || minWaitDays <= 0) continue;
      if (!startDate) {
        return res.status(400).json({ error: `"${row.fieldName}" needs a start date set before it can be checked off.` });
      }
      const eligible = new Date(startDate);
      eligible.setDate(eligible.getDate() + minWaitDays);
      eligible.setHours(0, 0, 0, 0);
      if (today < eligible) {
        const daysLeft = Math.ceil((eligible.getTime() - today.getTime()) / 86400000);
        return res.status(400).json({
          error: `"${row.fieldName}" can't be checked off yet — needs ${minWaitDays} day(s) after the start date (${daysLeft} day(s) left).`,
        });
      }
    }
  }
  if (labourSource && !SOURCE_VALUES.has(labourSource)) {
    return res.status(400).json({ error: `labourSource must be one of: ${[...SOURCE_VALUES].join(", ")}` });
  }
  if (materialSource && !SOURCE_VALUES.has(materialSource)) {
    return res.status(400).json({ error: `materialSource must be one of: ${[...SOURCE_VALUES].join(", ")}` });
  }
  if (priority && !PRIORITY_VALUES.has(priority)) {
    return res.status(400).json({ error: `priority must be one of: ${[...PRIORITY_VALUES].join(", ")}` });
  }

  const actor = req.user?.email || req.user?.name || "system";

  try {
    const pool = await getPool();

    const rungCheck = await pool.request().input("rungId", sql.Int, rungId)
      .query(`SELECT Id FROM dbo.DependencyMasterActivity WHERE Id = @rungId`);
    if (!rungCheck.recordset.length) return res.status(404).json({ error: "Activity rung not found" });

    const existing = await pool.request().input("rungId", sql.Int, rungId)
      .query(`SELECT Id FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1`);

    const fieldInputs = (request) =>
      request
        .input("startDate", sql.Date, startDate || null)
        .input("days", sql.Int, Number.isFinite(days) ? days : null)
        .input("endDate", sql.Date, endDate || null)
        .input("labourSource", sql.NVarChar(20), labourSource || null)
        .input("materialSource", sql.NVarChar(20), materialSource || null)
        .input("labourContractorId", sql.Int, Number.isFinite(labourContractorId) ? labourContractorId : null)
        .input("materialContractorId", sql.Int, Number.isFinite(materialContractorId) ? materialContractorId : null)
        .input("description", sql.NVarChar(500), description || null)
        .input("remarks", sql.NVarChar(1000), remarks || null)
        .input("priority", sql.NVarChar(20), priority || null)
        .input("approvalLevelsJson", sql.NVarChar(sql.MAX), approvalLevelsJson);

    let assignmentId;
    if (existing.recordset.length) {
      assignmentId = existing.recordset[0].Id;
      await fieldInputs(pool.request())
        .input("id", sql.Int, assignmentId)
        .input("updatedBy", sql.NVarChar(200), actor)
        .query(`
          UPDATE dbo.DependencyActivityAssignment
          SET StartDate = @startDate, Days = @days, EndDate = @endDate,
              LabourSource = @labourSource, MaterialSource = @materialSource,
              LabourContractorId = @labourContractorId, MaterialContractorId = @materialContractorId,
              Description = @description, Remarks = @remarks, Priority = @priority, ApprovalLevelsJson = @approvalLevelsJson,
              UpdatedBy = @updatedBy, UpdatedAt = SYSDATETIME()
          WHERE Id = @id
        `);
    } else {
      const inserted = await fieldInputs(pool.request())
        .input("rungId", sql.Int, rungId)
        .input("createdBy", sql.NVarChar(200), actor)
        .query(`
          INSERT INTO dbo.DependencyActivityAssignment
            (DependencyMasterActivityId, StartDate, Days, EndDate, LabourSource, MaterialSource,
             LabourContractorId, MaterialContractorId, Description, Remarks, Priority, ApprovalLevelsJson, CreatedBy)
          OUTPUT INSERTED.Id AS id
          VALUES (@rungId, @startDate, @days, @endDate, @labourSource, @materialSource,
                  @labourContractorId, @materialContractorId, @description, @remarks, @priority, @approvalLevelsJson, @createdBy)
        `);
      assignmentId = inserted.recordset[0].id;
    }

    await pool.request().input("assignmentId", sql.Int, assignmentId)
      .query(`DELETE FROM dbo.DependencyActivityMaterial WHERE AssignmentId = @assignmentId`);
    for (const row of materials) {
      const itemId = row.itemId;
      const quantity = parseFloat(row.quantity);
      if (!itemId || !Number.isFinite(quantity) || quantity <= 0) continue;
      await pool.request()
        .input("assignmentId", sql.Int, assignmentId)
        .input("itemId", sql.UniqueIdentifier, itemId)
        .input("quantity", sql.Decimal(18, 2), quantity)
        .query(`
          INSERT INTO dbo.DependencyActivityMaterial (AssignmentId, ItemId, Quantity)
          VALUES (@assignmentId, @itemId, @quantity)
        `);
    }

    // Reconciled by EngineerId, not deleted and re-inserted — an engineer
    // who's already confirmed their assignment (Approved=1) must keep that
    // flag across an unrelated edit (dates, remarks, another engineer added)
    // instead of silently being asked to reconfirm every time the admin
    // saves. Only engineers actually added/removed touch a row.
    const keptEngineerIds = new Set(
      (engineerIds || []).map((v) => parseInt(v, 10)).filter(Number.isFinite),
    );
    const existingEngineers = (await pool.request().input("assignmentId", sql.Int, assignmentId)
      .query(`SELECT EngineerId FROM dbo.DependencyActivityEngineer WHERE AssignmentId = @assignmentId`))
      .recordset.map((r) => Number(r.EngineerId));
    const existingEngineerSet = new Set(existingEngineers);
    for (const engineerId of existingEngineers) {
      if (keptEngineerIds.has(engineerId)) continue;
      await pool.request()
        .input("assignmentId", sql.Int, assignmentId)
        .input("engineerId", sql.Int, engineerId)
        .query(`DELETE FROM dbo.DependencyActivityEngineer WHERE AssignmentId = @assignmentId AND EngineerId = @engineerId`);
    }
    for (const engineerId of keptEngineerIds) {
      if (existingEngineerSet.has(engineerId)) continue;
      await pool.request()
        .input("assignmentId", sql.Int, assignmentId)
        .input("engineerId", sql.Int, engineerId)
        .query(`
          INSERT INTO dbo.DependencyActivityEngineer (AssignmentId, EngineerId)
          VALUES (@assignmentId, @engineerId)
        `);
    }

    // Who supplies the labour and the material, from when: a changed source starts its own period today.
    await syncSourceLog(pool, rungId, "LABOUR", labourSource || null, labourContractorId, startDate || null, actor);
    await syncSourceLog(pool, rungId, "MATERIAL", materialSource || null, materialContractorId, startDate || null, actor);

    // QC assignees — who will perform the quality check on this activity.
    // Simple delete-then-reinsert (unlike engineers above): there's no
    // per-QC "confirmed" flag to preserve, just a plain list.
    const keptQcUserIds = new Set(
      (qcUserIds || []).map((v) => parseInt(v, 10)).filter(Number.isFinite),
    );
    await pool.request().input("assignmentId", sql.Int, assignmentId)
      .query(`DELETE FROM dbo.DependencyActivityQcAssignee WHERE AssignmentId = @assignmentId`);
    for (const qcUserId of keptQcUserIds) {
      await pool.request()
        .input("assignmentId", sql.Int, assignmentId)
        .input("qcUserId", sql.Int, qcUserId)
        .query(`
          INSERT INTO dbo.DependencyActivityQcAssignee (AssignmentId, QcUserId)
          VALUES (@assignmentId, @qcUserId)
        `);
    }

    // Auto status transition, driven purely by whether anyone's assigned:
    // PENDING (nobody assigned) -> ALLOCATED (assigned, waiting on them to
    // actually start) -> IN_PROGRESS only once they report progress for
    // the first time (see the PATCH /:rungId/status autoStatus branch
    // above — that's the sole place IN_PROGRESS gets set now). Only
    // touches PENDING/ALLOCATED/IN_PROGRESS — once work has moved further
    // along (Hold/Approved/Rework/Completed), adding/removing an engineer
    // here never regresses it. Unassigning everyone before any report was
    // ever logged (still ALLOCATED, or a legacy still-PENDING row) drops
    // it back to PENDING; unassigning after work has actually started
    // (IN_PROGRESS) also drops back to PENDING — same as before.
    const currentStatusRow = (await pool.request().input("id", sql.Int, assignmentId)
      .query(`SELECT Status FROM dbo.DependencyActivityAssignment WHERE Id = @id`)).recordset[0];
    const currentStatus = currentStatusRow?.Status;
    let nextStatus = null;
    if (keptEngineerIds.size > 0 && currentStatus === "PENDING") nextStatus = "ALLOCATED";
    else if (keptEngineerIds.size === 0 && (currentStatus === "ALLOCATED" || currentStatus === "IN_PROGRESS")) nextStatus = "PENDING";
    if (nextStatus) {
      await pool.request().input("id", sql.Int, assignmentId).input("status", sql.NVarChar(20), nextStatus)
        .query(`UPDATE dbo.DependencyActivityAssignment SET Status = @status WHERE Id = @id`);
    }

    // Checkpoints are reconciled by id rather than deleted and re-inserted: a daily
    // checkpoint's per-date updates (photos) hang off its row, and rebuilding the
    // rows on every save would wipe them. Rows the client still lists keep their
    // id (and updates); new ones are inserted; ones it dropped are deleted.
    const savedCps = (await pool.request().input("assignmentId", sql.Int, assignmentId)
      .query(`SELECT Id, IsChecked FROM dbo.DependencyActivityCheckpoint WHERE AssignmentId = @assignmentId`)).recordset;
    const savedCpById = new Map(savedCps.map((r) => [Number(r.Id), r]));
    const keepCpIds = new Set();
    let cpSort = 0;
    for (const row of checkpoints || []) {
      const fieldName = String(row.fieldName || "").trim();
      if (!fieldName) continue;
      cpSort += 10;
      const rowId = Number(row.id);
      const saved = Number.isFinite(rowId) ? savedCpById.get(rowId) : null;
      if (saved && !keepCpIds.has(rowId)) {
        keepCpIds.add(rowId);
        const wasChecked = !!saved.IsChecked;
        await pool.request()
          .input("id", sql.Int, rowId)
          .input("sortOrder", sql.Int, cpSort)
          .input("isChecked", sql.Bit, !!row.isChecked)
          // Keep the original who/when when it stays checked; stamp fresh only on a new check.
          .input("stamp", sql.Bit, !!row.isChecked && !wasChecked)
          .input("checkedBy", sql.NVarChar(200), actor)
          .query(`
            UPDATE dbo.DependencyActivityCheckpoint
            SET SortOrder = @sortOrder,
                IsChecked = @isChecked,
                CheckedAt = CASE WHEN @isChecked = 0 THEN NULL WHEN @stamp = 1 THEN SYSDATETIME() ELSE CheckedAt END,
                CheckedBy = CASE WHEN @isChecked = 0 THEN NULL WHEN @stamp = 1 THEN @checkedBy ELSE CheckedBy END
            WHERE Id = @id
          `);
      } else {
        // The master decides whether it's a daily checkpoint — never trust the client for that.
        let isDaily = false;
        if (Number.isFinite(row.checkpointId)) {
          const m = await pool.request().input("cid", sql.Int, row.checkpointId)
            .query(`SELECT IsDaily FROM dbo.ActivityCheckpoint WHERE Id = @cid`);
          isDaily = !!m.recordset[0]?.IsDaily;
        }
        const ins = await pool.request()
          .input("assignmentId", sql.Int, assignmentId)
          .input("checkpointId", sql.Int, Number.isFinite(row.checkpointId) ? row.checkpointId : null)
          .input("fieldName", sql.NVarChar(200), fieldName)
          .input("sortOrder", sql.Int, cpSort)
          .input("minWaitDays", sql.Int, Number.isFinite(row.minWaitDays) ? row.minWaitDays : null)
          .input("isDaily", sql.Bit, isDaily)
          .input("isChecked", sql.Bit, !!row.isChecked)
          .input("checkedAt", sql.DateTime2, row.isChecked ? new Date() : null)
          .input("checkedBy", sql.NVarChar(200), row.isChecked ? actor : null)
          .query(`
            INSERT INTO dbo.DependencyActivityCheckpoint
              (AssignmentId, CheckpointId, FieldName, SortOrder, MinWaitDays, IsDaily, IsChecked, CheckedAt, CheckedBy)
            OUTPUT INSERTED.Id AS id
            VALUES (@assignmentId, @checkpointId, @fieldName, @sortOrder, @minWaitDays, @isDaily, @isChecked, @checkedAt, @checkedBy)
          `);
        keepCpIds.add(ins.recordset[0].id);
      }
    }
    for (const r of savedCps) {
      if (keepCpIds.has(Number(r.Id))) continue;
      await pool.request().input("id", sql.Int, r.Id)
        .query(`DELETE FROM dbo.DependencyActivityCheckpoint WHERE Id = @id`);
    }

    invalidateThread(rungId); // engineers / approvers may have changed
    res.json({ success: true, assignmentId });
  } catch (err) {
    console.error("[dependency-activity-assignment] POST /:rungId error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Daily checkpoint updates ────────────────────────────────────────────────
// A checkpoint flagged IsDaily (Work Checkpoint Master) gets one update per date:
// a live-camera photo and/or a note. Saved straight away (not with the big
// assignment save) because each is an event, not a form field.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isRealDate = (d) => DATE_RE.test(d) && !Number.isNaN(new Date(d + "T00:00:00Z").getTime());

// GET /checkpoint/:cpId/updates — the dates that have an update (no binary).
// loggedTime is always IST (UTC+5:30), whatever timezone the SQL server runs in.
router.get("/checkpoint/:cpId/updates", authMiddleware, async (req, res) => {
  const cpId = parseInt(req.params.cpId, 10);
  if (!Number.isFinite(cpId)) return res.status(400).json({ error: "Invalid checkpoint id" });
  try {
    const pool = await getPool();
    const r = await pool.request().input("cpId", sql.Int, cpId).query(`
      SELECT Id AS id, CONVERT(VARCHAR(10), UpdateDate, 23) AS date,
             CAST(CASE WHEN Photo IS NULL THEN 0 ELSE 1 END AS BIT) AS hasPhoto,
             Note AS note, CreatedBy AS createdBy, CreatedAt AS createdAt,
             CONVERT(VARCHAR(5), DATEADD(MINUTE, 330 - DATEDIFF(MINUTE, SYSUTCDATETIME(), SYSDATETIME()), COALESCE(UpdatedAt, CreatedAt)), 108) AS loggedTime
      FROM dbo.DependencyActivityCheckpointUpdate
      WHERE AssignmentCheckpointId = @cpId
      ORDER BY UpdateDate DESC
    `);
    res.json(r.recordset);
  } catch (err) {
    console.error("[checkpoint-updates] GET error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /checkpoint/:cpId/updates — log (or replace) the update for one date.
// multipart: date (YYYY-MM-DD), note (optional), photo (optional file).
// Adding a day's update needs Edit on Reporting / Work Done (it had only a sign-in check).
router.post("/checkpoint/:cpId/updates", authMiddleware, requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "edit"), upload.single("photo"), async (req, res) => {
  const cpId = parseInt(req.params.cpId, 10);
  if (!Number.isFinite(cpId)) return res.status(400).json({ error: "Invalid checkpoint id" });
  const date = String(req.body?.date || "");
  if (!isRealDate(date)) return res.status(400).json({ error: "date must be YYYY-MM-DD" });
  const note = String(req.body?.note || "").trim().slice(0, 500) || null;
  const photo = req.file || null;
  if (photo && !/^image\//i.test(photo.mimetype)) return res.status(400).json({ error: "The update photo must be an image" });

  // A daily update can only be logged for today (one day of slack either side for timezone
  // differences between the browser and the server).
  const lo = new Date();
  lo.setUTCDate(lo.getUTCDate() - 1);
  const hi = new Date();
  hi.setUTCDate(hi.getUTCDate() + 1);
  if (date < lo.toISOString().slice(0, 10) || date > hi.toISOString().slice(0, 10)) {
    return res.status(400).json({ error: "A daily update can only be logged for today" });
  }

  const actor = req.user?.email || req.user?.name || "system";
  try {
    const pool = await getPool();
    const cp = await pool.request().input("cpId", sql.Int, cpId).query(`
      SELECT c.Id, c.IsDaily, c.FieldName, CONVERT(VARCHAR(10), a.StartDate, 23) AS startDate
      FROM dbo.DependencyActivityCheckpoint c
      JOIN dbo.DependencyActivityAssignment a ON a.Id = c.AssignmentId
      WHERE c.Id = @cpId
    `);
    if (!cp.recordset.length) return res.status(404).json({ error: "Checkpoint not found — save the assignment first" });
    const row = cp.recordset[0];
    if (!row.IsDaily) return res.status(400).json({ error: `"${row.FieldName}" isn't a daily-update checkpoint` });
    if (row.startDate && date < row.startDate) {
      return res.status(400).json({ error: `That date is before the activity's start date (${row.startDate}).` });
    }

    const existing = await pool.request().input("cpId", sql.Int, cpId).input("date", sql.Date, date)
      .query(`SELECT Id, Photo FROM dbo.DependencyActivityCheckpointUpdate WHERE AssignmentCheckpointId = @cpId AND UpdateDate = @date`);

    if (existing.recordset.length) {
      const id = existing.recordset[0].Id;
      await pool.request()
        .input("id", sql.Int, id)
        .input("note", sql.NVarChar(500), note)
        .input("hasNewPhoto", sql.Bit, !!photo)
        .input("photo", sql.VarBinary(sql.MAX), photo ? photo.buffer : null)
        .input("mime", sql.NVarChar(100), photo ? photo.mimetype : null)
        .input("by", sql.NVarChar(200), actor)
        .query(`
          UPDATE dbo.DependencyActivityCheckpointUpdate
          SET Note = COALESCE(@note, Note),
              Photo = CASE WHEN @hasNewPhoto = 1 THEN @photo ELSE Photo END,
              PhotoMime = CASE WHEN @hasNewPhoto = 1 THEN @mime ELSE PhotoMime END,
              UpdatedBy = @by, UpdatedAt = SYSDATETIME()
          WHERE Id = @id
        `);
      return res.json({ success: true, id, replaced: true });
    }

    if (!photo && !note) return res.status(400).json({ error: "Add a photo or a note for this day" });
    const ins = await pool.request()
      .input("cpId", sql.Int, cpId)
      .input("date", sql.Date, date)
      .input("photo", sql.VarBinary(sql.MAX), photo ? photo.buffer : null)
      .input("mime", sql.NVarChar(100), photo ? photo.mimetype : null)
      .input("note", sql.NVarChar(500), note)
      .input("by", sql.NVarChar(200), actor)
      .query(`
        INSERT INTO dbo.DependencyActivityCheckpointUpdate (AssignmentCheckpointId, UpdateDate, Photo, PhotoMime, Note, CreatedBy)
        OUTPUT INSERTED.Id AS id
        VALUES (@cpId, @date, @photo, @mime, @note, @by)
      `);
    res.status(201).json({ success: true, id: ins.recordset[0].id, replaced: false });
  } catch (err) {
    console.error("[checkpoint-updates] POST error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /checkpoint-update/:id/photo — stream the day's photo.
router.get("/checkpoint-update/:id/photo", authMiddleware, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = await getPool();
    const r = await pool.request().input("id", sql.Int, id)
      .query(`SELECT Photo, PhotoMime FROM dbo.DependencyActivityCheckpointUpdate WHERE Id = @id`);
    const row = r.recordset[0];
    if (!row || !row.Photo) return res.status(404).json({ error: "No photo for this update" });
    res.setHeader("Content-Type", row.PhotoMime || "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.send(row.Photo);
  } catch (err) {
    console.error("[checkpoint-updates] photo error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /checkpoint-update/:id — remove one day's update.
// Removing one needs Delete on Reporting / Work Done (it had only a sign-in check, so anyone signed in could).
router.delete("/checkpoint-update/:id", authMiddleware, requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = await getPool();
    const r = await pool.request().input("id", sql.Int, id)
      .query(`DELETE FROM dbo.DependencyActivityCheckpointUpdate WHERE Id = @id`);
    if (!r.rowsAffected[0]) return res.status(404).json({ error: "Update not found" });
    res.json({ success: true });
  } catch (err) {
    console.error("[checkpoint-updates] DELETE error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Blueprint Annotation Workflow ───────────────────────────────────────────
// Scoped per (rung, room) — two activities in the same chain that share a
// room's blueprint each get their own independent markup. The blueprint
// itself lives on dbo.RoomMaster (see roomMaster.js's own /:id/blueprint);
// this only stores what got drawn on top of it for one specific rung.

const ANNOTATION_CONTEXTS = new Set(["allocation", "reporting"]);

// GET /:rungId/blueprint-annotation?roomId=...&context=allocation|reporting
// — the saved annotation for this rung+room+context, or null if nothing's
// been drawn yet. context defaults to "allocation" so an older client that
// never sends it still gets the original (pre-Part-B) layer.
router.get("/:rungId/blueprint-annotation", authMiddleware, async (req, res) => {
  const rungId = parseInt(req.params.rungId, 10);
  const roomId = parseInt(req.query.roomId, 10);
  const context = ANNOTATION_CONTEXTS.has(req.query.context) ? req.query.context : "allocation";
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
  if (!Number.isFinite(roomId)) return res.status(400).json({ error: "roomId is required" });

  try {
    const pool = await getPool();
    const result = await pool.request()
      .input("rungId", sql.Int, rungId)
      .input("roomId", sql.Int, roomId)
      .input("context", sql.NVarChar(20), context).query(`
        SELECT ShapesJson AS shapesJson, ThumbnailBase64 AS thumbnailBase64, Version AS version,
               UpdatedBy AS updatedBy, UpdatedAt AS updatedAt, LayoutDrawingId AS layoutDrawingId
        FROM dbo.ActivityBlueprintAnnotation
        WHERE DependencyMasterActivityId = @rungId AND RoomId = @roomId AND Context = @context
      `);
    res.json(result.recordset[0] || null);
  } catch (err) {
    console.error("[dependency-activity-assignment] GET /:rungId/blueprint-annotation error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /:rungId/blueprint-annotation — upsert. body: { roomId, context,
// shapesJson, thumbnail, version }. version is the value the client loaded
// (0/absent for a brand-new annotation) — a mismatch against what's
// actually stored means someone else saved over this rung+context's markup
// in the meantime, so the save is rejected as a conflict rather than
// silently clobbering it. Allocation and reporting are separate rows (see
// migration 346) — saving one never touches the other's version or shapes.
router.put("/:rungId/blueprint-annotation", authMiddleware, requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "edit"), async (req, res) => {
  const rungId = parseInt(req.params.rungId, 10);
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });

  const { roomId, shapesJson, thumbnail, version } = req.body;
  const context = ANNOTATION_CONTEXTS.has(req.body.context) ? req.body.context : "allocation";
  const roomIdNum = parseInt(roomId, 10);
  if (!Number.isFinite(roomIdNum)) return res.status(400).json({ error: "roomId is required" });
  if (typeof shapesJson !== "string") return res.status(400).json({ error: "shapesJson must be a JSON string" });

  const actor = req.user?.email || req.user?.name || "system";

  try {
    const pool = await getPool();

    const rungCheck = await pool.request().input("rungId", sql.Int, rungId)
      .query(`SELECT Id FROM dbo.DependencyMasterActivity WHERE Id = @rungId`);
    if (!rungCheck.recordset.length) return res.status(404).json({ error: "Activity rung not found" });

    const existing = await pool.request()
      .input("rungId", sql.Int, rungId)
      .input("roomId", sql.Int, roomIdNum)
      .input("context", sql.NVarChar(20), context)
      .query(`SELECT Id, Version, LayoutDrawingId FROM dbo.ActivityBlueprintAnnotation WHERE DependencyMasterActivityId = @rungId AND RoomId = @roomId AND Context = @context`);
    const current = existing.recordset[0];

    // The layout drawing the markup is drawn on (migration 781): the one the editor had open, which must be one that
    // covers this room, or the one this markup is already on (it may have been replaced since). A client that doesn't send it keeps the saved one, or for new markup the room's closest one.
    const stack = await layoutStackForRoom(pool, roomIdNum);
    let layoutDrawingId;
    if (req.body.layoutDrawingId != null && req.body.layoutDrawingId !== "") {
      layoutDrawingId = parseInt(req.body.layoutDrawingId, 10);
      if (layoutDrawingId !== current?.LayoutDrawingId && !stack.some((d) => d.id === layoutDrawingId)) {
        return res.status(409).json({ error: "That layout drawing no longer covers this room. Reload the drawing and draw again." });
      }
    } else if (!current) {
      layoutDrawingId = stack[0]?.id ?? null;
    }

    if (current && Number(version) !== current.Version) {
      return res.status(409).json({
        error: "This blueprint was annotated by someone else since you opened it. Reload and re-apply your markup.",
      });
    }

    if (current) {
      // Archive what's about to be overwritten (migration 353) — the
      // Activity Detail modal's revision scrubber pages back through these
      // rows, since dbo.ActivityBlueprintAnnotation itself only ever holds
      // the current state.
      await pool.request()
        .input("AnnotationId", sql.Int, current.Id)
        .query(`
          INSERT INTO dbo.ActivityBlueprintAnnotationHistory
            (AnnotationId, Version, ShapesJson, ThumbnailBase64, UpdatedBy, UpdatedAt)
          SELECT Id, Version, ShapesJson, ThumbnailBase64, UpdatedBy, UpdatedAt
          FROM dbo.ActivityBlueprintAnnotation WHERE Id = @AnnotationId
        `);

      await pool.request()
        .input("Id", sql.Int, current.Id)
        .input("ShapesJson", sql.NVarChar(sql.MAX), shapesJson)
        .input("Thumbnail", sql.NVarChar(sql.MAX), thumbnail || null)
        .input("Version", sql.Int, current.Version + 1)
        .input("LayoutDrawingId", sql.Int, layoutDrawingId ?? null)
        .input("UpdatedBy", sql.NVarChar(200), actor).query(`
          UPDATE dbo.ActivityBlueprintAnnotation SET
            ShapesJson = @ShapesJson, ThumbnailBase64 = @Thumbnail,
            Version = @Version, UpdatedBy = @UpdatedBy, UpdatedAt = SYSDATETIME()
            ${layoutDrawingId !== undefined ? ", LayoutDrawingId = @LayoutDrawingId" : ""}
          WHERE Id = @Id
        `);
      return res.json({ success: true, version: current.Version + 1 });
    }

    await pool.request()
      .input("rungId", sql.Int, rungId)
      .input("roomId", sql.Int, roomIdNum)
      .input("context", sql.NVarChar(20), context)
      .input("ShapesJson", sql.NVarChar(sql.MAX), shapesJson)
      .input("Thumbnail", sql.NVarChar(sql.MAX), thumbnail || null)
      .input("LayoutDrawingId", sql.Int, layoutDrawingId ?? null)
      .input("UpdatedBy", sql.NVarChar(200), actor).query(`
        INSERT INTO dbo.ActivityBlueprintAnnotation
          (DependencyMasterActivityId, RoomId, Context, ShapesJson, ThumbnailBase64, Version, UpdatedBy, UpdatedAt, LayoutDrawingId)
        VALUES (@rungId, @roomId, @context, @ShapesJson, @Thumbnail, 1, @UpdatedBy, SYSDATETIME(), @LayoutDrawingId)
      `);
    res.json({ success: true, version: 1 });
  } catch (err) {
    console.error("[dependency-activity-assignment] PUT /:rungId/blueprint-annotation error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /:rungId/blueprint-annotation/history?roomId=&context= — every past
// revision (migration 353) plus the current one, oldest first, thumbnail
// only (no ShapesJson — the scrubber just displays each revision's
// pre-rendered PNG rather than re-driving a Konva stage per step).
router.get("/:rungId/blueprint-annotation/history", authMiddleware, async (req, res) => {
  const rungId = parseInt(req.params.rungId, 10);
  const roomId = parseInt(req.query.roomId, 10);
  const context = ANNOTATION_CONTEXTS.has(req.query.context) ? req.query.context : "allocation";
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
  if (!Number.isFinite(roomId)) return res.status(400).json({ error: "roomId is required" });

  try {
    const pool = await getPool();
    const result = await pool.request()
      .input("rungId", sql.Int, rungId)
      .input("roomId", sql.Int, roomId)
      .input("context", sql.NVarChar(20), context).query(`
        SELECT h.Version AS version, h.ThumbnailBase64 AS thumbnailBase64,
               h.UpdatedBy AS updatedBy, h.UpdatedAt AS updatedAt
        FROM dbo.ActivityBlueprintAnnotation a
        JOIN dbo.ActivityBlueprintAnnotationHistory h ON h.AnnotationId = a.Id
        WHERE a.DependencyMasterActivityId = @rungId AND a.RoomId = @roomId AND a.Context = @context
        UNION ALL
        SELECT a.Version AS version, a.ThumbnailBase64 AS thumbnailBase64,
               a.UpdatedBy AS updatedBy, a.UpdatedAt AS updatedAt
        FROM dbo.ActivityBlueprintAnnotation a
        WHERE a.DependencyMasterActivityId = @rungId AND a.RoomId = @roomId AND a.Context = @context
        ORDER BY version ASC
      `);
    res.json(result.recordset);
  } catch (err) {
    console.error("[dependency-activity-assignment] GET /:rungId/blueprint-annotation/history error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Before/After Photo Capture (Part C) ─────────────────────────────────────
// Replaces the reporting-context blueprint markup as how a field engineer
// actually updates a work report — a handful of camera photos per phase,
// not a drawing. See migration 348.

// GET /:rungId/photos — grouped { before: [...], after: [...] }, metadata
// only (no FileData — keeps the list light even with several large photos).
router.get("/:rungId/photos", authMiddleware, async (req, res) => {
  const rungId = parseInt(req.params.rungId, 10);
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
  // Optional day filter for the Daily Log tab — omit to keep the existing
  // "every photo ever taken for this activity" behavior every other caller
  // (the aggregate photo-count badge, Quality Check) already relies on.
  const date = typeof req.query.date === "string" && DATE_RE.test(req.query.date) ? req.query.date : null;
  try {
    const pool = await getPool();
    const request = pool.request().input("rungId", sql.Int, rungId);
    if (date) request.input("date", sql.Date, date);
    const result = await request.query(`
      SELECT Id AS id, Phase AS phase, FileName AS fileName, MimeType AS mimeType,
             Note AS note, CapturedBy AS capturedBy, CapturedAt AS capturedAt, LogDate AS logDate
      FROM dbo.ActivityPhoto
      WHERE DependencyMasterActivityId = @rungId ${date ? "AND LogDate = @date" : ""}
      ORDER BY CapturedAt DESC
    `);
    const before = result.recordset.filter((p) => p.phase === "before");
    const after = result.recordset.filter((p) => p.phase === "after");
    res.json({ before, after });
  } catch (err) {
    console.error("[dependency-activity-assignment] GET /:rungId/photos error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /:rungId/photos/carry-forward — day 1's After photos become day 2's Before.
// Done here, in one INSERT…SELECT, rather than by the browser downloading and re-uploading
// each photo: it happens whenever anyone opens the Photos tab or shoots a photo on a new
// day, with no dependence on the right screen being opened first. Idempotent — once a
// Before newer than that last After exists (the carried copy, or one the engineer took),
// nothing more is added. Only After photos from an EARLIER day are carried; same-day
// photos stay as shot.
const CARRIED_FORWARD_NOTE = "Carried forward from previous After";
router.post(
  "/:rungId/photos/carry-forward",
  authMiddleware,
  requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done", "civilworkdpr-quality-check"], "edit"),
  async (req, res) => {
    const rungId = parseInt(req.params.rungId, 10);
    if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
    try {
      const pool = await getPool();
      const r = await pool.request()
        .input("rungId", sql.Int, rungId)
        .input("note", sql.NVarChar(500), CARRIED_FORWARD_NOTE)
        .input("by", sql.NVarChar(200), "system").query(`
          DECLARE @today DATE = CAST(SYSDATETIME() AS DATE);
          DECLARE @n INT = 0;
          DECLARE @lastDay DATE = (
            SELECT MAX(COALESCE(LogDate, CAST(CapturedAt AS DATE))) FROM dbo.ActivityPhoto
            WHERE DependencyMasterActivityId = @rungId AND Phase = 'after'
              AND COALESCE(LogDate, CAST(CapturedAt AS DATE)) < @today);
          IF @lastDay IS NOT NULL
          BEGIN
            DECLARE @lastAt DATETIME2 = (
              SELECT MAX(CapturedAt) FROM dbo.ActivityPhoto
              WHERE DependencyMasterActivityId = @rungId AND Phase = 'after'
                AND COALESCE(LogDate, CAST(CapturedAt AS DATE)) = @lastDay);
            IF NOT EXISTS (SELECT 1 FROM dbo.ActivityPhoto
                           WHERE DependencyMasterActivityId = @rungId AND Phase = 'before' AND CapturedAt >= @lastAt)
            BEGIN
              INSERT INTO dbo.ActivityPhoto
                (DependencyMasterActivityId, Phase, FileName, MimeType, FileData, Note, CapturedBy, CapturedAt, LogDate)
              SELECT DependencyMasterActivityId, 'before', FileName, MimeType, FileData, @note, @by, SYSDATETIME(), @today
              FROM dbo.ActivityPhoto
              WHERE DependencyMasterActivityId = @rungId AND Phase = 'after'
                AND COALESCE(LogDate, CAST(CapturedAt AS DATE)) = @lastDay;
              SET @n = @@ROWCOUNT;
            END
          END
          SELECT @n AS carried;
        `);
      const carried = r.recordset[0]?.carried ?? 0;
      // Opening the Photos tab calls this every time; only a carry that copied photos is anyone's change.
      if (!carried) res.locals.noChange = true;
      else res.locals.activityMessage = `Carried ${carried} After photo${carried === 1 ? "" : "s"} forward as today's Before`;
      res.json({ carried });
    } catch (err) {
      console.error("[dependency-activity-assignment] POST /:rungId/photos/carry-forward error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// GET /:rungId/photos/:photoId — one photo's base64 data, always reached
// through fetchWithAuth (never a bare <img src>) for the same auth-token
// reason documented on room-master's /:id/blueprint endpoint.
router.get("/:rungId/photos/:photoId", authMiddleware, async (req, res) => {
  const rungId = parseInt(req.params.rungId, 10);
  const photoId = parseInt(req.params.photoId, 10);
  if (!Number.isFinite(rungId) || !Number.isFinite(photoId)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input("rungId", sql.Int, rungId)
      .input("photoId", sql.Int, photoId).query(`
        SELECT FileName AS fileName, MimeType AS mimeType, FileData AS dataBase64
        FROM dbo.ActivityPhoto
        WHERE DependencyMasterActivityId = @rungId AND Id = @photoId
      `);
    const row = result.recordset[0];
    if (!row) return res.status(404).json({ error: "Photo not found" });
    res.json(row);
  } catch (err) {
    console.error("[dependency-activity-assignment] GET /:rungId/photos/:photoId error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /:rungId/photos — upload one photo. multipart body: file, phase
// ('before'|'after'), note (optional).
router.post("/:rungId/photos", authMiddleware, requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done", "civilworkdpr-quality-check"], "edit"), upload.single("file"), async (req, res) => {
  const rungId = parseInt(req.params.rungId, 10);
  if (!Number.isFinite(rungId)) return res.status(400).json({ error: "Invalid rungId" });
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });
  if (!PHOTO_MIME_TYPES.has(req.file.mimetype)) {
    return res.status(400).json({ error: "Photo must be a JPG, PNG, WEBP, or HEIC image" });
  }
  const phase = PHOTO_PHASES.has(req.body.phase) ? req.body.phase : null;
  if (!phase) return res.status(400).json({ error: "phase must be 'before' or 'after'" });

  const actor = req.user?.email || req.user?.name || "system";

  try {
    const pool = await getPool();
    const rungCheck = await pool.request().input("rungId", sql.Int, rungId)
      .query(`SELECT Id FROM dbo.DependencyMasterActivity WHERE Id = @rungId`);
    if (!rungCheck.recordset.length) return res.status(404).json({ error: "Activity rung not found" });

    const insertRes = await pool.request()
      .input("rungId", sql.Int, rungId)
      .input("Phase", sql.NVarChar(10), phase)
      .input("FileName", sql.NVarChar(255), req.file.originalname)
      .input("MimeType", sql.NVarChar(100), req.file.mimetype)
      .input("FileData", sql.NVarChar(sql.MAX), req.file.buffer.toString("base64"))
      .input("Note", sql.NVarChar(500), req.body.note ? String(req.body.note).slice(0, 500) : null)
      .input("CapturedBy", sql.NVarChar(200), actor).query(`
        INSERT INTO dbo.ActivityPhoto
          (DependencyMasterActivityId, Phase, FileName, MimeType, FileData, Note, CapturedBy, CapturedAt, LogDate)
        OUTPUT INSERTED.Id
        VALUES (@rungId, @Phase, @FileName, @MimeType, @FileData, @Note, @CapturedBy, SYSDATETIME(), CAST(SYSDATETIME() AS DATE))
      `);
    res.status(201).json({ id: insertRes.recordset[0].Id });
  } catch (err) {
    console.error("[dependency-activity-assignment] POST /:rungId/photos error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /:rungId/photos/:photoId
// Deleting a photo needs Delete on Reporting / Work Done. It had only a sign-in check, so anyone signed in
// could delete photos (the button showed for everyone too); photos are removed outright, not archived.
router.delete("/:rungId/photos/:photoId", authMiddleware, requireAnyPageRight(["civilworkdpr-activity-reporting", "civilworkdpr-work-done"], "delete"), async (req, res) => {
  const rungId = parseInt(req.params.rungId, 10);
  const photoId = parseInt(req.params.photoId, 10);
  if (!Number.isFinite(rungId) || !Number.isFinite(photoId)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input("rungId", sql.Int, rungId)
      .input("photoId", sql.Int, photoId)
      .query(`DELETE FROM dbo.ActivityPhoto WHERE DependencyMasterActivityId = @rungId AND Id = @photoId`);
    if (!result.rowsAffected[0]) return res.status(404).json({ error: "Photo not found" });
    res.json({ success: true });
  } catch (err) {
    console.error("[dependency-activity-assignment] DELETE /:rungId/photos/:photoId error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
