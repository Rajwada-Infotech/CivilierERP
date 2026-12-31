const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const logger = require("../logger");
const { getPool, sql } = require("../db");
const { projectPredicate, ebResolvedProjectSql, paymentProjectSql } = require("../services/projectScope");
const { enrichInboxRows, addCreatorNames } = require("../services/inboxEnrichment");
const { requirePageRight, hasAnyPageAction } = require("../middleware/requirePageRight");
const {
  MODULE_MAP,
  getWorkflow,
  resolveCurrentLevel,
  isApproverFor,
  receivedPaymentStep,
  RP_TABLE,
} = require("../services/approvalService");
const { approvesEveryStep, normalizeRole } = require("../middleware/role");


// ── Per-record visibility filter ────────────────────────────────────────────
// Before this, GET / returned every Pending row in the system to anyone
// holding "approval-inbox: view" — a Material Request waiting on its named
// Level-2 approvers (say, two specific people picked in Approval Setup) was
// just as visible to everyone else with that page right, with nothing
// showing which level it was actually on or who was meant to act next.
//
// This mirrors transition()'s own per-level gate (approvalService.js) so a
// record shows up for:
//  - admin / super_admin (oversight — they can always see everything),
//  - whoever is actually allowed to act on the level it's CURRENTLY on: the
//    role(s)/specific user(s) named on that level in Approval Setup, or —
//    for a level left uncustomised, or a module with no workflow configured
//    at all — the module's existing default approver set (today's fallback
//    behaviour, unchanged), or
//  - anyone named on ANY OTHER level of the same workflow — see the
//    isNamedOnWorkflow fallback below for why.
//
// currentLevel is computed live, on every request, by replaying this
// record's ApprovalAuditLog against the workflow's CURRENT LevelDefs — there
// is no stored snapshot of "what the workflow looked like when this record
// was submitted". So when Approval Setup is edited (a level's named people
// change, a level is added/removed, etc.) after older Pending records were
// already partway through approval, those records' *existing* audit rows —
// recorded under the OLD level layout — get replayed against the NEW one.
// That can land currentLevel on a level nobody currently reads as "them"
// (their audit entry now satisfies a level they were never really acting as
// under today's config), or even past the last level entirely, even though
// the record's DB Status is still genuinely Pending. Only non-admin viewers
// ever hit this path (admins bypass it above), so the mismatch is invisible
// until someone who isn't admin/super_admin — a director, say — reports
// their inbox is missing older items while new ones (submitted after the
// reconfiguration, with clean audit history) show up fine. That's exactly
// this bug: found 2026-09-22 after report of directors (Prashant, Parvin,
// Bikash) not seeing older Pending MR/PO/JV/etc entries.
//
// Fix: don't gate visibility on ONLY the (possibly stale) resolved level —
// anyone named anywhere in the module's workflow is one of its legitimate
// approvers and should still be able to see a record that's stuck or
// mis-resolved, even if they can't act on it from the wrong level. The
// actual approve/reject gate in transition() is untouched and still checks
// the real current level — this only widens what shows up in the list.
// Same rule as approvalService.userMatchesLevel: a level names the viewer's
// role or the viewer. A level naming nobody admits nobody.
function canonicalWorkflowRole(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return normalizeRole(s).replace(/[\s-]+/g, "_");
}

function isNamedOnLevel(levelDef, role, viewerUserId) {
  if (approvesEveryStep(role)) return true;
  const userSlug = canonicalWorkflowRole(role);
  const roles = Array.isArray(levelDef?.roles)
    ? levelDef.roles.map((r) => canonicalWorkflowRole(r)).filter(Boolean)
    : [];
  const ids = Array.isArray(levelDef?.userIds) ? levelDef.userIds.map(Number) : [];
  return (userSlug !== "" && roles.includes(userSlug)) || (viewerUserId != null && ids.includes(Number(viewerUserId)));
}

// A Civil Work DPR activity's own approval levels (ApprovalLevelsJson) and the first one not yet satisfied.
// null when the activity has no current assignment or no levels.
const BATCH_IN_SIZE = 400;
const BATCH_CONCURRENCY = 6;
const RP_TABLE_NAME = RP_TABLE || "ReceivedPayment";

async function runWithConcurrency(tasks, limit = BATCH_CONCURRENCY) {
  const queue = [...tasks];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length > 0) {
      const task = queue.shift();
      if (task) await task();
    }
  });
  await Promise.all(workers);
}

function isDprLevelSatisfied(level, approvalsForAssignment) {
  const userIds = Array.isArray(level?.userIds) ? level.userIds : [];
  const approvedIds = new Set(
    approvalsForAssignment.filter((x) => x.levelId === level.id).map((x) => Number(x.approverUserId)),
  );
  if (level?.mode === "any") return userIds.some((id) => approvedIds.has(Number(id)));
  return userIds.length > 0 && userIds.every((id) => approvedIds.has(Number(id)));
}

async function dprApprovalLevels(rungId) {
  const pool = getPool();
  const a = await pool.request().input("rungId", sql.Int, rungId).query(
    "SELECT Id, ApprovalLevelsJson FROM dbo.DependencyActivityAssignment WHERE DependencyMasterActivityId = @rungId AND IsCurrent = 1",
  );
  if (!a.recordset.length) return null;
  let levels = [];
  try { levels = JSON.parse(a.recordset[0].ApprovalLevelsJson || "[]"); } catch { levels = []; }
  if (!Array.isArray(levels) || !levels.length) return null;

  const approvalsRes = await pool.request().input("aid", sql.Int, a.recordset[0].Id).query(
    "SELECT LevelId AS levelId, ApproverUserId AS approverUserId FROM dbo.DependencyActivityApproval WHERE AssignmentId = @aid",
  );
  const approvals = approvalsRes.recordset || [];
  const index = levels.findIndex((l) => !isDprLevelSatisfied(l, approvals));
  return { levels, index, currentLevel: index >= 0 ? levels[index] : null };
}

async function batchLoadDprLevels(rungIds, includeProgress) {
  const map = new Map();
  const uniqueRungs = [...new Set(rungIds.filter((n) => Number.isInteger(n) && n > 0))];
  if (!uniqueRungs.length) return map;

  try {
    const pool = getPool();
    const assignments = [];
    for (let i = 0; i < uniqueRungs.length; i += BATCH_IN_SIZE) {
      const chunk = uniqueRungs.slice(i, i + BATCH_IN_SIZE);
      const res = await pool.request().query(`
        SELECT Id, DependencyMasterActivityId AS RungId, ApprovalLevelsJson
        FROM dbo.DependencyActivityAssignment
        WHERE DependencyMasterActivityId IN (${chunk.join(",")}) AND IsCurrent = 1
      `);
      for (const row of res.recordset || []) assignments.push(row);
    }
    if (!assignments.length) return map;

    const assignmentIds = [...new Set(assignments.map((a) => Number(a.Id)).filter((n) => Number.isInteger(n) && n > 0))];
    const approvalsByAid = new Map();
    for (let i = 0; i < assignmentIds.length; i += BATCH_IN_SIZE) {
      const chunk = assignmentIds.slice(i, i + BATCH_IN_SIZE);
      const res = await pool.request().query(`
        SELECT ap.AssignmentId, ap.LevelId AS levelId, ap.ApproverUserId AS approverUserId${includeProgress ? ", ap.ApprovedAt, u.name AS ByName" : ""}
        FROM dbo.DependencyActivityApproval ap${includeProgress ? " LEFT JOIN dbo.users u ON u.id = ap.ApproverUserId" : ""}
        WHERE ap.AssignmentId IN (${chunk.join(",")})${includeProgress ? " ORDER BY ap.ApprovedAt" : ""}
      `);
      for (const row of res.recordset || []) {
        const list = approvalsByAid.get(Number(row.AssignmentId)) || [];
        list.push(row);
        approvalsByAid.set(Number(row.AssignmentId), list);
      }
    }

    for (const row of assignments) {
      let levels = [];
      try { levels = JSON.parse(row.ApprovalLevelsJson || "[]"); } catch { levels = []; }
      if (!Array.isArray(levels) || !levels.length) continue;
      const approvals = approvalsByAid.get(Number(row.Id)) || [];
      const index = levels.findIndex((l) => !isDprLevelSatisfied(l, approvals));
      const total = levels.length;
      const dprSteps = includeProgress
        ? approvals.map((x) => {
            const idx = levels.findIndex((l) => l.id === x.levelId);
            return {
              level: idx + 1,
              label: idx === total - 1 ? "Final" : `Step ${idx + 1}`,
              status: "Approved",
              by: x.ByName || null,
              at: x.ApprovedAt,
            };
          })
        : null;
      map.set(Number(row.RungId), {
        levels,
        index,
        currentLevel: index >= 0 ? levels[index] : null,
        dprSteps,
      });
    }
  } catch (err) {
    logger.warn({ err: err.message }, "approval-inbox: batch DPR lookup fell back cleanly");
    return null;
  }
  return map;
}

async function batchLoadAuditLogs(tableIdsMap, includeProgress) {
  const auditMap = new Map();
  const loadedTables = new Set();
  if (!tableIdsMap.size) return { auditMap, loadedTables };

  const pool = getPool();
  const tasks = [];
  for (const [tableName, idSet] of tableIdsMap) {
    const uniqueIds = [...idSet].filter((n) => Number.isInteger(n) && n > 0);
    if (!uniqueIds.length) continue;
    const safeTable = String(tableName).replace(/'/g, "''");
    tasks.push(async () => {
      try {
        for (let i = 0; i < uniqueIds.length; i += BATCH_IN_SIZE) {
          const chunk = uniqueIds.slice(i, i + BATCH_IN_SIZE);
          const idList = chunk.join(",");
          const res = await pool.request().query(`
            ;WITH Cutoffs AS (
              SELECT RecordId, MAX(ActionAt) AS CutoffAt
              FROM dbo.ApprovalAuditLog
              WHERE TableName = N'${safeTable}' AND RecordId IN (${idList})
                AND Level = 0 AND ActionStatus = 'Pending'
              GROUP BY RecordId
            )
            SELECT a.RecordId, a.Level, a.UserId, a.Role, a.ActionStatus${includeProgress ? ", a.ActionAt, COALESCE(u.name, a.ApproverEmail) AS ByName" : ""}
            FROM dbo.ApprovalAuditLog a
            LEFT JOIN Cutoffs c ON c.RecordId = a.RecordId${includeProgress ? "\n            LEFT JOIN dbo.users u ON u.id = a.UserId OR (a.UserId IS NULL AND u.email = a.ApproverEmail)" : ""}
            WHERE a.TableName = N'${safeTable}'
              AND a.RecordId IN (${idList})
              AND a.Level >= 1
              AND a.ActionStatus IN (${includeProgress ? "'Approved', 'Rejected'" : "'Approved'"})
              AND a.ActionAt >= ISNULL(c.CutoffAt, '1900-01-01')
            ${includeProgress ? "ORDER BY a.RecordId, a.ActionAt" : ""}
          `);
          for (const r of res.recordset || []) {
            const key = `${tableName}:${Number(r.RecordId)}`;
            let bucket = auditMap.get(key);
            if (!bucket) {
              bucket = { approvedRows: [], stepRows: [] };
              auditMap.set(key, bucket);
            }
            if (r.ActionStatus === "Approved") bucket.approvedRows.push(r);
            if (includeProgress) bucket.stepRows.push(r);
          }
        }
        loadedTables.add(tableName);
      } catch (err) {
        logger.warn({ tableName, err: err.message }, "approval-inbox: batch audit log lookup fell back cleanly");
      }
    });
  }
  await runWithConcurrency(tasks, BATCH_CONCURRENCY);
  return { auditMap, loadedTables };
}

async function batchLoadReceivedPayments(rpIds, workflowCache, auditMap, loadedTables) {
  const rpMap = new Map();
  const uniqueIds = [...new Set(rpIds.filter((n) => Number.isInteger(n) && n > 0))];
  if (!uniqueIds.length) return rpMap;

  try {
    const pool = getPool();
    const crmFlow = workflowCache.get("crm-customer-payment");
    const rpDefs = workflowCache.get("received-payment")?.LevelDefs || [];
    const tableLoaded = loadedTables.has(RP_TABLE_NAME);

    for (let i = 0; i < uniqueIds.length; i += BATCH_IN_SIZE) {
      const chunk = uniqueIds.slice(i, i + BATCH_IN_SIZE);
      const res = await pool.request().query(`
        SELECT RPPaymentID, RPStatus, CrmBookingId
        FROM dbo.ReceivedPayment
        WHERE RPPaymentID IN (${chunk.join(",")})
      `);
      for (const rp of res.recordset || []) {
        const recordId = Number(rp.RPPaymentID);
        if (rp.CrmBookingId != null && crmFlow?.LevelDefs?.length) {
          const defs = crmFlow.LevelDefs;
          const total = defs.length;
          const prefetchedRows = tableLoaded ? (auditMap.get(`${RP_TABLE_NAME}:${recordId}`)?.approvedRows ?? []) : undefined;
          let level = await resolveCurrentLevel(RP_TABLE_NAME, recordId, total, defs, null, { prefetchedRows });
          if (level > total && rp.RPStatus === "Pending") level = 1;
          rpMap.set(recordId, { status: rp.RPStatus, workflowKey: "crm-customer-payment", defs, total, level, levelDef: defs[level - 1] || null });
        } else {
          rpMap.set(recordId, {
            status: rp.RPStatus,
            workflowKey: "received-payment",
            defs: rpDefs.slice(0, 1),
            total: rpDefs.length ? 1 : 0,
            level: 1,
            levelDef: rpDefs[0] || null,
          });
        }
      }
    }
  } catch (err) {
    logger.warn({ err: err.message }, "approval-inbox: batch received-payment lookup fell back cleanly");
    return null;
  }
  return rpMap;
}

// Returns { visible, canAct, currentLevel?, totalLevels? } rather than a
// plain boolean — canAct=false means "shown for awareness (named somewhere
// on this workflow) but this isn't their level yet, so a click on Approve
// will correctly 403 from transition()'s own per-level gate". The inbox UI
// uses this to label those rows instead of presenting a live-looking
// Approve button that's guaranteed to fail. Real production example this
// was built against: a 2-level Material Request rule (Level 1: Super
// Admin/Amit, Level 2: Super Admin/Bikash/Parvin) where only 1 of 9 Pending
// MRs had been approved past Level 1 — before this, Level-2-only approvers
// correctly couldn't act on the other 8 yet, but also couldn't see them
// coming, which read as "the inbox is missing records" (2026-09-22).
// The full-access roles (super_admin, admin, dba) have parallel approval rights for every approval across all
// modules: they see every pending item and can act on it at whatever step it is.
async function isVisibleToViewer(item, viewerRole, viewerUserId, workflowCache, batchCtx = null) {
  const role = (viewerRole || "").toLowerCase();
  if (approvesEveryStep(role)) {
    if (batchCtx && !batchCtx.includeProgress) return { visible: true, canAct: true };
    if (batchCtx) {
      if (item.Module === "received-payment") {
        const rpId = parseInt(item.RecordId, 10);
        const step = batchCtx.rpMap?.get(rpId) || (await receivedPaymentStep(rpId).catch(() => null));
        return { visible: true, canAct: true, currentLevel: step?.level, totalLevels: step?.total, rpStep: step };
      }
      return { visible: true, canAct: true };
    }
  }
  const r = await whoMayAct(item, viewerRole, viewerUserId, workflowCache, batchCtx);
  if (approvesEveryStep(role)) return { ...r, visible: true, canAct: true };
  return r;
}

async function whoMayAct(item, viewerRole, viewerUserId, workflowCache, batchCtx = null) {
  const role = (viewerRole || "").toLowerCase();

  // Work Allocation's per-engineer confirmation isn't a document approval by
  // a manager — it's one specific engineer confirming their own task
  // assignment. Visible ONLY to that engineer (matched by userId), never by
  // role or Approval Setup workflow — there's no meaningful way to "name" a
  // whichever-engineer-happens-to-be-on-this-row approver in Approval Setup.
  if (item.Module === "work-allocation-engineer") {
    const isSA = approvesEveryStep(role);
    const visible = isSA || (viewerUserId != null && Number(item.AssigneeUserId) === Number(viewerUserId));
    return { visible, canAct: visible };
  }

  // Civil Work DPR's per-assignment Approval Setup (ApprovalLevelsJson,
  // dependencyActivityAssignment.js) is its own separate, per-record
  // workflow — not a dbo.ApprovalWorkflows entry, so it's not in MODULE_MAP
  // and gets the same kind of special-cased, self-contained visibility
  // check as work-allocation-engineer above rather than going through
  // resolveCurrentLevel. Visible to whoever is named anywhere on the
  // activity's levels (read-only if it's not their turn yet, matching the
  // "isNamedOnWorkflow" fallback below); actionable only for the level
  // that's actually next in line.
  if (item.Module === "civilworkdpr-approval") {
    const isSA = approvesEveryStep(role);
    const rungId = parseInt(item.RecordId, 10);
    if (!Number.isFinite(rungId)) return { visible: false, canAct: false };
    if (isSA) return { visible: true, canAct: true };
    if (viewerUserId == null) return { visible: false, canAct: false };
    try {
      const dpr = batchCtx?.dprMap
        ? batchCtx.dprMap.get(rungId) ?? null
        : await dprApprovalLevels(rungId);
      if (!dpr) return { visible: false, canAct: false };
      const { levels, currentLevel } = dpr;
      if (!currentLevel) return { visible: false, canAct: false }; // fully cleared — shouldn't normally still appear

      const currentIds = Array.isArray(currentLevel.userIds) ? currentLevel.userIds.map(Number) : [];
      const named = currentIds.includes(Number(viewerUserId));
      const namedAnywhere = levels.some(
        (l) => Array.isArray(l?.userIds) && l.userIds.map(Number).includes(Number(viewerUserId))
      );
      return { visible: named || namedAnywhere, canAct: named };
    } catch (err) {
      logger.warn({ rungId, err: err.message }, "approval-inbox: civilworkdpr-approval visibility check failed");
      return { visible: false, canAct: false };
    }
  }

  // Received Payment: the receipt's own steps (a CRM customer payment may have several — Finance, then Directors;
  // approvalService.js receivedPaymentStep). Acts on its current step; seen coming by anyone named on a later one.
  if (item.Module === "received-payment") {
    const rpId = parseInt(item.RecordId, 10);
    const step = batchCtx?.rpMap
      ? batchCtx.rpMap.get(rpId) ?? null
      : await receivedPaymentStep(rpId).catch(() => null);
    if (!step?.levelDef) return { visible: false, canAct: false };
    const canAct = isNamedOnLevel(step.levelDef, role, viewerUserId);
    const named = canAct || step.defs.some((l) => isNamedOnLevel(l, role, viewerUserId));
    return { visible: named, canAct, currentLevel: step.level, totalLevels: step.total, rpStep: step };
  }

  const map = MODULE_MAP[item.Module];

  // Other gates outside the level engine (crm-booking-amendment...) are single-step: level 1 in Approval Setup.
  if (!map) {
    let ok;
    if (batchCtx?.approverForCache?.has(item.Module)) {
      ok = batchCtx.approverForCache.get(item.Module);
    } else {
      ok = await isApproverFor(item.Module, viewerUserId, role);
      batchCtx?.approverForCache?.set(item.Module, ok);
    }
    return { visible: ok, canAct: ok };
  }

  // No workflow in Approval Setup: nobody may act on it.
  const workflow = workflowCache.get(item.Module);
  if (!workflow || !workflow.LevelDefs?.length) return { visible: false, canAct: false };

  const isNamedOnWorkflow = workflow.LevelDefs.some(
    (l) => isNamedOnLevel(l, role, viewerUserId),
  );

  const tableName = map.table.replace("dbo.", "");
  const recordId = parseInt(item.RecordId, 10);
  const totalLevels = workflow.Levels || workflow.LevelDefs.length;
  const prefetchedRows = batchCtx?.loadedTables?.has(tableName)
    ? (batchCtx.auditMap.get(`${tableName}:${recordId}`)?.approvedRows ?? [])
    : undefined;
  const currentLevel = await resolveCurrentLevel(tableName, recordId, totalLevels, workflow.LevelDefs, null, {
    module: item.Module,
    prefetchedRows,
  });
  if (currentLevel > totalLevels) {
    // Audit history reads as "fully approved" but the aggregator only ever
    // selects Pending rows — a genuine Status/computed-level mismatch (see
    // comment above), not "nothing to show". Surface it to this module's
    // named approvers rather than silently dropping it for everyone.
    if (isNamedOnWorkflow) {
      logger.warn(
        { module: item.Module, recordId, currentLevel, totalLevels, viewerUserId },
        "approval-inbox: Pending record resolved past its final level — stale audit history vs current workflow config",
      );
    }
    return { visible: isNamedOnWorkflow, canAct: false, currentLevel, totalLevels };
  }

  const levelDef = workflow.LevelDefs[currentLevel - 1];
  const matched = !!levelDef && isNamedOnLevel(levelDef, role, viewerUserId);
  if (matched) return { visible: true, canAct: true, currentLevel, totalLevels };

  // Not a match on the level it currently resolved to, but this viewer IS
  // named somewhere else on the same workflow (normal staged-approval
  // waiting, OR the stale-audit mismatch described above). Show it — read-
  // only from their vantage point; transition() still enforces the real
  // current level for the actual approve/reject action — rather than let it
  // vanish for one of this module's own approvers.
  return { visible: isNamedOnWorkflow, canAct: false, currentLevel, totalLevels };
}

const levelLabel = (defs, level, total) => defs?.[level - 1]?.label || (level === total ? "Final Level" : `Level ${level}`);

// Where a record stands in its approval workflow, for the inbox row:
//   stage — the step a Pending record is waiting on, { level, total, label } ("Pending · Final Level");
//   steps — the decisions taken so far in this approval cycle, one per approver: { level, label, status, by, at }.
// Every module with an Approval Setup workflow (and a Civil Work DPR activity's own levels) gets it, one step or
// many. Uses the level visibility already worked out when it can; admins skip that check, so it's resolved here.
async function approvalProgress(item, visibility, workflowCache, batchCtx = null) {
  try {
    const recordId = parseInt(item.RecordId, 10);
    if (item.Module === "civilworkdpr-approval") {
      const dpr = batchCtx?.dprMap
        ? batchCtx.dprMap.get(recordId) ?? null
        : await dprApprovalLevels(recordId);
      if (!dpr) return null;
      const total = dpr.levels.length;
      const dprLabel = (i) => (i === total - 1 ? "Final" : `Step ${i + 1}`);
      let steps = dpr.dprSteps;
      if (!steps) {
        const done = await getPool().request().input("rungId", sql.Int, recordId).query(`
          SELECT ap.LevelId, ap.ApprovedAt, u.name AS ByName
          FROM dbo.DependencyActivityApproval ap
          JOIN dbo.DependencyActivityAssignment daa ON daa.Id = ap.AssignmentId AND daa.IsCurrent = 1
          LEFT JOIN dbo.users u ON u.id = ap.ApproverUserId
          WHERE daa.DependencyMasterActivityId = @rungId
          ORDER BY ap.ApprovedAt`);
        steps = done.recordset.map((x) => {
          const i = dpr.levels.findIndex((l) => l.id === x.LevelId);
          return { level: i + 1, label: dprLabel(i), status: "Approved", by: x.ByName || null, at: x.ApprovedAt };
        });
      }
      const stage = item.Status === "Pending" && dpr.index >= 0 ? { level: dpr.index + 1, total, label: dprLabel(dpr.index) } : null;
      return stage || steps.length ? { stage, steps } : null;
    }

    // A received payment with more than one step (approvalService.js receivedPaymentStep) shows its steps too.
    const rpStep = item.Module === "received-payment"
      ? visibility.rpStep || (batchCtx?.rpMap ? batchCtx.rpMap.get(recordId) ?? null : await receivedPaymentStep(recordId).catch(() => null))
      : null;
    if (item.Module === "received-payment" && !(rpStep?.total > 1)) return null;
    const map = rpStep ? { table: RP_TABLE_NAME } : MODULE_MAP[item.Module];
    const workflow = rpStep ? { LevelDefs: rpStep.defs, Levels: rpStep.total } : workflowCache.get(item.Module);
    if (!map || !workflow?.LevelDefs?.length) return null;
    const total = workflow.Levels || workflow.LevelDefs.length;
    const tableName = map.table.replace("dbo.", "");
    const prefetchedRows = batchCtx?.loadedTables?.has(tableName)
      ? (batchCtx.auditMap.get(`${tableName}:${recordId}`)?.approvedRows ?? [])
      : undefined;

    let stage = null;
    if (item.Status === "Pending") {
      const level = rpStep?.level ?? visibility.currentLevel
        ?? (await resolveCurrentLevel(tableName, recordId, total, workflow.LevelDefs, null, {
          module: item.Module,
          prefetchedRows,
        }));
      if (level && level <= total) stage = { level, total, label: levelLabel(workflow.LevelDefs, level, total) };
    }

    // This cycle's decisions: everything after the last "sent for approval" marker (Level 0, Pending).
    let stepRows;
    if (batchCtx?.loadedTables?.has(tableName)) {
      stepRows = batchCtx.auditMap.get(`${tableName}:${recordId}`)?.stepRows ?? [];
    } else {
      const log = await getPool().request()
        .input("TableName", sql.NVarChar(100), tableName)
        .input("RecordId", sql.Int, recordId)
        .query(`
          SELECT a.Level, a.ActionStatus, a.ActionAt, COALESCE(u.name, a.ApproverEmail) AS ByName
          FROM dbo.ApprovalAuditLog a
          LEFT JOIN dbo.users u ON u.id = a.UserId OR (a.UserId IS NULL AND u.email = a.ApproverEmail)
          WHERE a.TableName = @TableName AND a.RecordId = @RecordId AND a.Level >= 1
            AND a.ActionStatus IN ('Approved', 'Rejected')
            AND a.ActionAt >= ISNULL((SELECT MAX(c.ActionAt) FROM dbo.ApprovalAuditLog c
                                      WHERE c.TableName = @TableName AND c.RecordId = @RecordId AND c.Level = 0 AND c.ActionStatus = 'Pending'), '1900-01-01')
          ORDER BY a.ActionAt`);
      stepRows = log.recordset;
    }
    const steps = stepRows.map((x) => ({
      level: x.Level, label: levelLabel(workflow.LevelDefs, x.Level, total), status: x.ActionStatus, by: x.ByName || null, at: x.ActionAt,
    }));
    return stage || steps.length ? { stage, steps } : null;
  } catch (err) {
    logger.warn({ module: item.Module, recordId: item.RecordId, err: err.message }, "approval-inbox: could not work out the approval progress");
    return null;
  }
}

async function filterVisibleToViewer(items, req, opts = {}) {
  if (!items?.length) return [];
  const includeProgress = opts?.includeProgress !== false;
  const viewerRole = req.user?.role;
  const viewerUserId = req.user?.userId ?? req.user?.id ?? null;

  // Admin-tier badge counts: every row is always visible to full-access roles, so skip workflow/audit loading.
  if (approvesEveryStep(viewerRole) && !includeProgress) {
    return items.map((item) => ({ ...item }));
  }

  // Resolve each distinct module's workflow once, sequentially, before batching per-record DB reads.
  const workflowCache = new Map();
  const distinctModules = new Set(items.map((i) => i.Module));
  if (distinctModules.has("received-payment")) {
    distinctModules.add("crm-customer-payment");
  }
  for (const mod of distinctModules) {
    workflowCache.set(mod, await getWorkflow(mod));
  }

  // Set-based batch prefetch across all rows (~2–6 SQL round-trips instead of O(N) per-row queries).
  const dprIds = [];
  const rpIds = [];
  const tableIdsMap = new Map();
  for (const item of items) {
    const id = parseInt(item.RecordId, 10);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (item.Module === "civilworkdpr-approval") {
      dprIds.push(id);
      continue;
    }
    if (item.Module === "received-payment") {
      rpIds.push(id);
      const crmFlow = workflowCache.get("crm-customer-payment");
      if (crmFlow?.LevelDefs?.length) {
        let set = tableIdsMap.get(RP_TABLE_NAME);
        if (!set) { set = new Set(); tableIdsMap.set(RP_TABLE_NAME, set); }
        set.add(id);
      }
      continue;
    }
    const map = MODULE_MAP[item.Module];
    if (!map) continue;
    if (!workflowCache.get(item.Module)?.LevelDefs?.length) continue;
    const tableName = map.table.replace("dbo.", "");
    let set = tableIdsMap.get(tableName);
    if (!set) { set = new Set(); tableIdsMap.set(tableName, set); }
    set.add(id);
  }

  const [dprMap, auditBundle] = await Promise.all([
    batchLoadDprLevels(dprIds, includeProgress),
    batchLoadAuditLogs(tableIdsMap, includeProgress),
  ]);
  const rpMap = rpIds.length
    ? await batchLoadReceivedPayments(rpIds, workflowCache, auditBundle.auditMap, auditBundle.loadedTables)
    : null;

  const batchCtx = {
    includeProgress,
    dprMap,
    rpMap,
    auditMap: auditBundle.auditMap,
    loadedTables: auditBundle.loadedTables,
    approverForCache: new Map(),
  };

  const results = await Promise.all(
    items.map((item) => isVisibleToViewer(item, viewerRole, viewerUserId, workflowCache, batchCtx)),
  );
  const progress = includeProgress
    ? await Promise.all(items.map((item, i) => (results[i].visible ? approvalProgress(item, results[i], workflowCache, batchCtx) : null)))
    : null;

  const out = [];
  items.forEach((item, i) => {
    const r = results[i];
    if (!r.visible) return;
    const row = r.canAct === false ? { ...item, _canAct: false, _currentLevel: r.currentLevel, _totalLevels: r.totalLevels } : { ...item };
    if (progress?.[i]?.stage) row._stage = progress[i].stage;
    if (progress?.[i]?.steps?.length) row._steps = progress[i].steps;
    out.push(row);
  });
  return out;
}

// Note: GET / applies requirePageRight("approval-inbox", "view") directly so that
// GET /count can return `{ count: 0 }` gracefully via hasAnyPageAction without
// hitting a 403 before its own handler runs.

// NULL placeholders so every UNION ALL branch has the same column count.
// Only the expense-booking branch populates GrnTotalAmount, GrnBasicAmount,
// and BillingTermsData; only journal-voucher populates JournalVoucherSummary;
// only work-allocation-engineer (dead — see its own isVisibleToViewer
// comment) and civilworkdpr-approval populate RungId; nothing currently
// populates AssigneeUserId. ProjectName is overridden per-module below
// (via .replace() on this constant, same pattern as the two variants right
// after it) wherever that module's table actually resolves to a project —
// purchase-orders, work-orders, goods-receipt, expense-booking,
// material-requests, vehicle-in-out, material-issues,
// material-issue-return, debit-note; everything else (payments, CRM
// modules, ...) has no single project to show and stays NULL here.
const NULL_EXTRA = `
  CAST(NULL AS DECIMAL(18,2)) AS GrnTotalAmount,
  CAST(NULL AS DECIMAL(18,2)) AS GrnBasicAmount,
  CAST(NULL AS NVARCHAR(MAX)) AS BillingTermsData,
  CAST(NULL AS NVARCHAR(100)) AS SourceTransferDocNo,
  CAST(NULL AS NVARCHAR(255)) AS FromGodownName,
  CAST(NULL AS NVARCHAR(255)) AS ToGodownName,
  CAST(NULL AS NVARCHAR(MAX)) AS JournalVoucherSummary,
  CAST(NULL AS INT) AS AssigneeUserId,
  CAST(NULL AS INT) AS RungId,
  CAST(0 AS BIT) AS NeedsReview,
  CAST(NULL AS NVARCHAR(255)) AS ProjectName,`;

// Swaps in a real ProjectName expression for a module whose table (or a
// table it already joins) resolves to a project — see NULL_EXTRA's own
// comment above.
const withProjectName = (base, expr) =>
  base.replace(
    "CAST(NULL AS NVARCHAR(255)) AS ProjectName,",
    `${expr} AS ProjectName,`,
  );

// A payment row's person and project, read from the payment itself (the row is queried unaliased, so NewPayment.* qualifies):
// the party it pays, else its invoice's supplier, a merged invoice's, its contract's party, else the expense ledgers it is
// paid straight to. Its company is filled by the common layer (services/inboxEnrichment.js).
const PAYMENT_PAYEE_SQL = `COALESCE(
  (SELECT TOP 1 ISNULL(ph.DisplayName, ph.LHeadName) FROM dbo.AccountHeadMaster ph WHERE ph.LHeadId = NewPayment.PPartyId),
  (SELECT TOP 1 pe1.EName FROM dbo.ExpenseBooking pe1 WHERE pe1.EDocNo = NewPayment.PExpenseRef),
  (SELECT TOP 1 pe2.EName FROM dbo.PaymentExpenseBookingLink pel JOIN dbo.ExpenseBooking pe2 ON pe2.Eid = pel.ExpenseBookingId
    WHERE pel.PPaymentID = NewPayment.PPaymentID ORDER BY pel.LinkId),
  (SELECT TOP 1 ISNULL(pc.DisplayName, pc.LHeadName) FROM dbo.Contract ct JOIN dbo.AccountHeadMaster pc ON pc.LHeadId = ct.ContactPartyId
    WHERE ct.ContractId = NewPayment.ContractId),
  STUFF((SELECT N', ' + ah.LHeadName FROM dbo.ExpenseHeadAllocation ea JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = ea.LHeadId
    WHERE ea.SourceType = N'NewPayment' AND ea.SourceId = NewPayment.PPaymentID ORDER BY ea.AllocationId
    FOR XML PATH(''), TYPE).value('.', 'NVARCHAR(MAX)'), 1, 2, N''))`;
const PAYMENT_PROJECT_LABEL_SQL = `(SELECT TOP 1 pj.name FROM dbo.enterprise pj WHERE pj.id = ${paymentProjectSql("NewPayment")})`;

// Received Payment variant: a CRM payment (CrmBookingId set) is entered in
// CRM WITHOUT a deposit bank — Accounts fills the bank on the Received
// Payment page first. Until then it can't be approved (receivedPayment.js
// PUT /:id/approve refuses), so the inbox shows "Review" instead of Approve.
const NULL_EXTRA_RECEIVED_PAYMENT = NULL_EXTRA.replace(
  "CAST(0 AS BIT) AS NeedsReview",
  "CAST(CASE WHEN CrmBookingId IS NOT NULL AND RPDepositBankId IS NULL THEN 1 ELSE 0 END AS BIT) AS NeedsReview",
);

// Populates RungId with the real rung id instead of NULL — the only field
// this module's row needs beyond the shared shape, since its Reference
// already carries the activity's name/chain.
const NULL_EXTRA_CIVILWORKDPR_APPROVAL = NULL_EXTRA.replace(
  "CAST(NULL AS INT) AS RungId,",
  "daa.DependencyMasterActivityId AS RungId,",
);

// Builds the per-module SELECT list (optionally scoped to one module) shared
// by both GET / (the full inbox) and GET /count (the badge) — a single
// source of truth for "what counts as pending" so the two can never drift,
// and so the badge count can be run through the exact same per-viewer
// visibility filter as the list itself instead of a separate raw aggregate.
function buildInboxQueries(module, projectScope = null) {
  const queries = [];
  const pp = (col) => projectPredicate(projectScope, col);
  const scopeIds = projectScope ? projectScope.map(Number).filter(Number.isFinite).join(",") || "NULL" : "";
  // Stock transfers have no project of their own: visible when either godown belongs to an allowed project.
  const godownScope = (a) =>
    projectScope
      ? ` AND EXISTS (SELECT 1 FROM dbo.Godowns sg WHERE sg.GodownID IN (${a}.FromGodownID, ${a}.ToGodownID) AND sg.ProjectID IN (${scopeIds}))`
      : "";
  const ictScope = (a) =>
    projectScope ? ` AND (${a}.SenderProjectId IN (${scopeIds}) OR ${a}.ReceiverProjectId IN (${scopeIds}))` : "";

  if (!module || module === "purchase-orders") {
      queries.push(`
        SELECT
          'purchase-orders'                    AS Module,
          'Purchase Order'                     AS ModuleLabel,
          CAST(PurchaseOrderID AS NVARCHAR)    AS RecordId,
          PurchaseOrderNo                      AS Reference,
          PODate                               AS RecordDate,
          dbo.PurchaseOrders.CreatedAt AS CreatedAt,
          dbo.PurchaseOrders.Status,
          CAST(NULL AS NVARCHAR)               AS ContractorName,
          CAST(NULL AS NVARCHAR)               AS SupplierName,
          TotalAmount                          AS Amount,
          ${withProjectName(NULL_EXTRA, "pr_po.name")}
          CAST(CreatedBy AS NVARCHAR(255))     AS CreatedBy,
          ISNULL(CAST(ApprovedBy AS NVARCHAR(255)), '')  AS ApprovedBy,
          ISNULL(CAST(ApprovedAt AS NVARCHAR), '')       AS ApprovedAt,
          ISNULL(CAST(RejectedBy AS NVARCHAR(255)), '')  AS RejectedBy,
          ISNULL(CAST(RejectionNote AS NVARCHAR(MAX)), '') AS RejectionNote,
          UpdatedAt                            AS LastModified
        FROM dbo.PurchaseOrders
        LEFT JOIN dbo.enterprise pr_po ON pr_po.id = dbo.PurchaseOrders.ProjectId
        WHERE dbo.PurchaseOrders.Status = 'Pending'${pp("dbo.PurchaseOrders.ProjectId")}
      `);
    }

    // Amendments to approved documents (routes/docAmendments.js): the amended document's number and its new value.
    // The reason and the before / after are read from GET /api/doc-amendments/:id by the review panel.
    if (!module || module === "doc-amendment") {
      queries.push(`
        SELECT
          'doc-amendment'                      AS Module,
          'Amendment'                          AS ModuleLabel,
          CAST(da.Id AS NVARCHAR)              AS RecordId,
          CONCAT(da.DocNo, N' · amendment')    AS Reference,
          da.RequestedAt                       AS RecordDate,
          da.Status,
          CAST(NULL AS NVARCHAR)               AS ContractorName,
          CAST(NULL AS NVARCHAR)               AS SupplierName,
          da.NewValue                          AS Amount,
          ${withProjectName(NULL_EXTRA, "pr_da.name")}
          CAST(da.RequestedBy AS NVARCHAR(255)) AS CreatedBy,
          ''                                   AS ApprovedBy,
          ''                                   AS ApprovedAt,
          ''                                   AS RejectedBy,
          ''                                   AS RejectionNote,
          da.RequestedAt                       AS LastModified
        FROM dbo.DocAmendment da
        LEFT JOIN dbo.enterprise pr_da ON pr_da.id = da.ProjectId
        WHERE da.Status = 'Pending'${pp("da.ProjectId")}
      `);
    }

    if (!module || module === "work-orders") {
      queries.push(`
        SELECT
          'work-orders'                        AS Module,
          'Work Order'                         AS ModuleLabel,
          CAST(dbo.WorkOrderHeader.Id AS NVARCHAR)     AS RecordId,
          DocumentNumber                       AS Reference,
          DocumentDate                         AS RecordDate,
          dbo.WorkOrderHeader.CreatedAt AS CreatedAt,
          dbo.WorkOrderHeader.Status,
          CAST(NULL AS NVARCHAR)               AS ContractorName,
          CAST(NULL AS NVARCHAR)               AS SupplierName,
          TotalAmount                          AS Amount,
          ${withProjectName(NULL_EXTRA, "pr_wo.name")}
          CAST(CreatedBy AS NVARCHAR(255))     AS CreatedBy,
          ISNULL(CAST(ApprovedBy AS NVARCHAR(255)), '')  AS ApprovedBy,
          ISNULL(CAST(ApprovedAt AS NVARCHAR), '')       AS ApprovedAt,
          ISNULL(CAST(RejectedBy AS NVARCHAR(255)), '')  AS RejectedBy,
          ISNULL(CAST(RejectionNote AS NVARCHAR(MAX)), '') AS RejectionNote,
          UpdatedAt                            AS LastModified
        FROM dbo.WorkOrderHeader
        LEFT JOIN dbo.enterprise pr_wo ON pr_wo.id = dbo.WorkOrderHeader.ProjectId
        WHERE dbo.WorkOrderHeader.Status = 'Pending'${pp("dbo.WorkOrderHeader.ProjectId")}
      `);
    }

    if (!module || module === "payments") {
      queries.push(`
        SELECT
          'payments'                           AS Module,
          'Payment'                            AS ModuleLabel,
          CAST(PPaymentID AS NVARCHAR)         AS RecordId,
          -- CRM Refund / Brokerage payouts (SourceCrmRefundId / SourceCrmBrokerageId)
          -- were showing the generic "CRM Refund"/"CRM Brokerage" name here instead
          -- of the actual voucher DocNo every other module in this inbox uses.
          ISNULL(DocNo, PPaymentName)          AS Reference,
          PDate                                AS RecordDate,
          PCreatedAt AS CreatedAt,
          ISNULL(Status, 'Draft')              AS Status,
          CAST(NULL AS NVARCHAR)               AS ContractorName,
          CAST(${PAYMENT_PAYEE_SQL} AS NVARCHAR(255)) AS SupplierName,
          PAmount                              AS Amount,
          ${withProjectName(NULL_EXTRA, PAYMENT_PROJECT_LABEL_SQL)}
          CAST(PCreatedBy AS NVARCHAR(255))    AS CreatedBy,
          ISNULL(CAST(PApprovedBy AS NVARCHAR(255)), '') AS ApprovedBy,
          ''                                   AS ApprovedAt,
          ''                                   AS RejectedBy,
          ''                                   AS RejectionNote,
          CAST(NULL AS DATETIME2)              AS LastModified
        FROM dbo.NewPayment
        WHERE Status = 'Pending' AND SourceCrmRefundId IS NULL${pp(paymentProjectSql("NewPayment"))}
      `);
    }

    // A CRM Refund's payout voucher is the same dbo.NewPayment row shape as
    // any other payment, but runs its own single-level workflow ("crm-refund-
    // payment" — see approvalService.js) instead of the multi-module Payments
    // bundle. Split into its own query block (same table, own Module tag) so
    // the level/role/visibility computation below resolves the workflow that
    // actually governs it — same pattern as crm-refunds vs crm-refunds-finance.
    if (!module || module === "crm-refund-payment") {
      queries.push(`
        SELECT
          'crm-refund-payment'                 AS Module,
          'Refund payment'                     AS ModuleLabel,
          CAST(PPaymentID AS NVARCHAR)         AS RecordId,
          ISNULL(DocNo, PPaymentName)          AS Reference,
          PDate                                AS RecordDate,
          PCreatedAt AS CreatedAt,
          ISNULL(Status, 'Draft')              AS Status,
          CAST(NULL AS NVARCHAR)               AS ContractorName,
          CAST(${PAYMENT_PAYEE_SQL} AS NVARCHAR(255)) AS SupplierName,
          PAmount                              AS Amount,
          ${withProjectName(NULL_EXTRA, PAYMENT_PROJECT_LABEL_SQL)}
          CAST(PCreatedBy AS NVARCHAR(255))    AS CreatedBy,
          ISNULL(CAST(PApprovedBy AS NVARCHAR(255)), '') AS ApprovedBy,
          ''                                   AS ApprovedAt,
          ''                                   AS RejectedBy,
          ''                                   AS RejectionNote,
          CAST(NULL AS DATETIME2)              AS LastModified
        FROM dbo.NewPayment
        WHERE Status = 'Pending' AND SourceCrmRefundId IS NOT NULL${pp(paymentProjectSql("NewPayment"))}
      `);
    }

    if (!module || module === "received-payment") {
      queries.push(`
        SELECT
          'received-payment'                              AS Module,
          'Received Payment'                              AS ModuleLabel,
          CAST(RPPaymentID AS NVARCHAR)                   AS RecordId,
          ISNULL(RPDocNo, CONCAT('REC/', CAST(RPPaymentID AS NVARCHAR))) AS Reference,
          RPDocDate                                       AS RecordDate,
          RPCreatedAt AS CreatedAt,
          ISNULL(RPStatus, 'Draft')                       AS Status,
          CAST(NULL AS NVARCHAR)                           AS ContractorName,
          -- A CRM payment names its booking and what it's for (a milestone, or On Account).
          ISNULL(RPCustomerName, RPReceivedFrom)
            + ISNULL(' · ' + (SELECT cb.BookingNo FROM dbo.CrmBooking cb WHERE cb.Id = CrmBookingId)
              + ISNULL(' · ' + (SELECT cm.MilestoneName FROM dbo.CrmPaymentMilestone cm WHERE cm.Id = CrmMilestoneId), ' · On Account'), '') AS SupplierName,
          RPAmount                                        AS Amount,
          ${NULL_EXTRA_RECEIVED_PAYMENT}
          -- Tells a CRM customer's payment from any other receipt (the CRM app lists only the former).
          CrmBookingId,
          CAST(RPCreatedBy AS NVARCHAR(255))              AS CreatedBy,
          ISNULL(CAST(RPApprovedBy AS NVARCHAR(255)), '') AS ApprovedBy,
          ISNULL(CAST(RPApprovedAt AS NVARCHAR), '')      AS ApprovedAt,
          ISNULL(CAST(RPRejectedBy AS NVARCHAR(255)), '') AS RejectedBy,
          ISNULL(CAST(RPRejectionNote AS NVARCHAR(MAX)), '') AS RejectionNote,
          RPUpdatedAt                                     AS LastModified
        FROM dbo.ReceivedPayment
        WHERE RPStatus = 'Pending'${pp("RPProjectId")}
      `);
    }

    if (!module || module === "goods-receipt") {
      queries.push(`
        SELECT
          'goods-receipt'                           AS Module,
          'GRN'                                     AS ModuleLabel,
          CAST(grn.GRNID AS NVARCHAR)               AS RecordId,
          ISNULL(grn.DocNo, grn.GRNNo)              AS Reference,
          grn.GRNDate                               AS RecordDate,
          grn.CreatedDate AS CreatedAt,
          ISNULL(grn.Status, 'Draft')               AS Status,
          CAST(NULL AS NVARCHAR)                     AS ContractorName,
          s.LHeadName                               AS SupplierName,
          grn.TotalAmount                           AS Amount,
          CAST(NULL AS DECIMAL(18,2))               AS GrnTotalAmount,
          CAST(NULL AS DECIMAL(18,2))               AS GrnBasicAmount,
          CAST(NULL AS NVARCHAR(MAX))               AS BillingTermsData,
          grn.SourceTransferDocNo                   AS SourceTransferDocNo,
          fg.GodownName                             AS FromGodownName,
          tg.GodownName                             AS ToGodownName,
          CAST(NULL AS NVARCHAR(MAX))               AS JournalVoucherSummary,
          CAST(NULL AS INT)                         AS AssigneeUserId,
          CAST(NULL AS INT)                         AS RungId,
          CAST(0 AS BIT)                         AS NeedsReview,
          grnpr.name                                AS ProjectName,
          CAST(ISNULL(po.PurchaseOrderNo, '') AS NVARCHAR(255)) AS CreatedBy,
          ISNULL(aud.ApprovedBy, '')                AS ApprovedBy,
          ISNULL(CAST(aud.ApprovedAt AS NVARCHAR), '') AS ApprovedAt,
          ISNULL(aud.RejectedBy, '')                AS RejectedBy,
          ISNULL(aud.RejectionNote, '')             AS RejectionNote,
          grn.UpdatedAt                             AS LastModified
        FROM dbo.GoodsReceiptNotes grn
        LEFT JOIN dbo.AccountHeadMaster s ON s.LHeadId = grn.SupplierID
        LEFT JOIN dbo.PurchaseOrders po ON po.PurchaseOrderID = grn.POID
        LEFT JOIN dbo.enterprise grnpr ON grnpr.id = po.ProjectId
        LEFT JOIN dbo.StockTransfers st ON st.TransferID = grn.SourceTransferID
        LEFT JOIN dbo.Godowns fg ON fg.GodownID = st.FromGodownID
        LEFT JOIN dbo.Godowns tg ON tg.GodownID = st.ToGodownID
        -- Latest approval and latest rejection per GRN, read in one pass. Four correlated TOP 1 subqueries here
        -- cost SQL Server ~1s to compile, which stalled the first inbox load after every plan-cache flush.
        LEFT JOIN (
          SELECT RecordId,
            MAX(CASE WHEN ActionStatus = 'Approved' AND rn = 1 THEN ApproverEmail END) AS ApprovedBy,
            MAX(CASE WHEN ActionStatus = 'Approved' AND rn = 1 THEN ActionAt END)      AS ApprovedAt,
            MAX(CASE WHEN ActionStatus = 'Rejected' AND rn = 1 THEN ApproverEmail END) AS RejectedBy,
            MAX(CASE WHEN ActionStatus = 'Rejected' AND rn = 1 THEN Note END)          AS RejectionNote
          FROM (
            SELECT RecordId, ActionStatus, ApproverEmail, ActionAt, Note,
              ROW_NUMBER() OVER (PARTITION BY RecordId, ActionStatus ORDER BY ActionAt DESC) AS rn
            FROM dbo.ApprovalAuditLog
            WHERE TableName = 'dbo.GoodsReceiptNotes' AND ActionStatus IN ('Approved', 'Rejected')
          ) a
          GROUP BY RecordId
        ) aud ON aud.RecordId = grn.GRNID
        WHERE grn.Status = 'Pending'${pp("po.ProjectId")}
      `);
    }

    if (!module || module === "expense-booking") {
      queries.push(`
        SELECT
          'expense-booking'        AS Module,
          'Expense Booking'        AS ModuleLabel,
          CAST(eb.Eid AS NVARCHAR) AS RecordId,
          ISNULL(eb.EDocNo, CONCAT('EB#', CAST(eb.Eid AS NVARCHAR))) AS Reference,
          eb.EDocDate              AS RecordDate,
          eb.ECreatedAt AS CreatedAt,
          ISNULL(eb.EStatus, 'Draft') AS Status,
          CAST(NULL AS NVARCHAR)   AS ContractorName,
          CASE
            WHEN eb.ESourceType = 'GRN' AND grn_eb.GRNID IS NOT NULL THEN ISNULL(ahm_eb.LHeadName, eb.EName)
            ELSE eb.EName
          END                      AS SupplierName,
          ISNULL(eb.ENetAmount, eb.EAmount) AS Amount,
          -- Live GRN total (incl GST) for GRN-linked bookings; NULL otherwise.
          -- Multi-GRN combined invoices (ELinkedGrnIds set — see
          -- backend/services/invoiceLinking.js) have no single source GRN to
          -- pull a live total from; grn_eb only ever joins the primary/first
          -- one, so recomputing from it alone understates the real total.
          -- For those, leave this NULL so the frontend falls back to the
          -- already-correct combined Amount above (same guard as GET /:id
          -- in expenseBooking.js).
          CASE
            WHEN eb.ESourceType = 'GRN' AND eb.ELinkedGrnIds IS NULL AND grn_eb.TotalAmount IS NOT NULL AND grn_eb.TotalAmount > 0
            THEN grn_eb.TotalAmount
            ELSE NULL
          END                      AS GrnTotalAmount,
          -- Stored basic/taxable amount (pre-GST) — required by
          -- computeGrnNetWithTerms to correctly recompute GST after
          -- pre-GST billing terms shift the base. Without this the frontend
          -- defaults to a base of 0 and the recomputed net collapses to ₹0.
          eb.EAmount               AS GrnBasicAmount,
          -- Billing terms JSON so the frontend can apply them on top of GrnTotalAmount.
          eb.EBillingTermsData     AS BillingTermsData,
          CAST(NULL AS NVARCHAR(100)) AS SourceTransferDocNo,
          CAST(NULL AS NVARCHAR(255)) AS FromGodownName,
          CAST(NULL AS NVARCHAR(255)) AS ToGodownName,
          CAST(NULL AS NVARCHAR(MAX)) AS JournalVoucherSummary,
          CAST(NULL AS INT)           AS AssigneeUserId,
          CAST(NULL AS INT)           AS RungId,
          CAST(0 AS BIT)                         AS NeedsReview,
          ebpr.name                   AS ProjectName,
          CAST(ISNULL(u_created.name, CAST(eb.ECreatedBy AS NVARCHAR(255))) AS NVARCHAR(255))  AS CreatedBy,
          CAST(ISNULL(u_approved.name, '') AS NVARCHAR(255))                                    AS ApprovedBy,
          ''                       AS ApprovedAt,
          ''                       AS RejectedBy,
          ''                       AS RejectionNote,
          eb.EUpdatedAt            AS LastModified
        FROM dbo.ExpenseBooking eb
        LEFT JOIN dbo.GoodsReceiptNotes grn_eb
          ON eb.ESourceType = 'GRN' AND grn_eb.GRNID = TRY_CAST(eb.ESourceId AS INT)
        LEFT JOIN dbo.AccountHeadMaster ahm_eb
          ON ahm_eb.LHeadId = grn_eb.SupplierID
        LEFT JOIN dbo.users u_created  ON u_created.id = eb.ECreatedBy
        LEFT JOIN dbo.users u_approved ON u_approved.id = eb.EApprovedBy
        LEFT JOIN dbo.enterprise ebpr ON ebpr.id = TRY_CAST(eb.EProjectName AS INT)
        WHERE eb.EStatus = 'Pending'${pp(ebResolvedProjectSql("eb"))}
          AND NOT (
            ISNULL(eb.ESourceType, '') = 'GRN'
            AND ISNULL(eb.ERemarks, '') LIKE 'Auto-created for remaining items from GRN%'
          )
      `);
    }

    if (!module || module === "work-done") {
      queries.push(`
        SELECT
          'work-done'                          AS Module,
          'Work Done'                          AS ModuleLabel,
          CAST(wd.ID AS NVARCHAR)              AS RecordId,
          wd.DocNo                             AS Reference,
          wd.DocDate                           AS RecordDate,
          wd.CreatedAt AS CreatedAt,
          ISNULL(wd.Status, 'Draft')           AS Status,
          CAST(NULL AS NVARCHAR)               AS ContractorName,
          CAST(NULL AS NVARCHAR)               AS SupplierName,
          CAST(NULL AS DECIMAL(18,2))          AS Amount,
          ${NULL_EXTRA}
          CAST(wd.CreatedBy AS NVARCHAR(255))  AS CreatedBy,
          ''                                   AS ApprovedBy,
          ''                                   AS ApprovedAt,
          ''                                   AS RejectedBy,
          ISNULL(CAST(wd.Remarks AS NVARCHAR(MAX)), '') AS RejectionNote,
          wd.UpdatedAt                         AS LastModified
        FROM dbo.WorkDone wd
        WHERE ISNULL(wd.Status, 'Draft') = 'Pending'${pp("wd.ProjectId")}
      `);
    }

    if (!module || module === "boq") {
      queries.push(`
        SELECT
          'boq'                                AS Module,
          'BOQ'                                AS ModuleLabel,
          CAST(b.BoqID AS NVARCHAR)            AS RecordId,
          COALESCE(b.DocNo, b.BoqNo)           AS Reference,
          b.BoqDate                            AS RecordDate,
          b.CreatedAt AS CreatedAt,
          ISNULL(b.Status, 'Draft')            AS Status,
          CAST(pr.name AS NVARCHAR(255))       AS ContractorName,
          CAST(CONCAT(
            COALESCE(pr.name, ''),
            CASE WHEN pr.name IS NOT NULL AND co.name IS NOT NULL THEN ' / ' ELSE '' END,
            COALESCE(co.name, '')
          ) AS NVARCHAR(512))                  AS SupplierName,
          b.TotalAmount                        AS Amount,
          ${NULL_EXTRA}
          CAST(b.CreatedBy AS NVARCHAR(255))   AS CreatedBy,
          ''                                   AS ApprovedBy,
          ''                                   AS ApprovedAt,
          ISNULL((
            SELECT TOP 1 ApproverEmail
            FROM dbo.ApprovalAuditLog
            WHERE TableName = 'dbo.BOQ' AND RecordId = b.BoqID AND ActionStatus = 'Rejected'
            ORDER BY ActionAt DESC
          ), '')                               AS RejectedBy,
          -- The reviewer's reason for rejecting, NOT the document's own Remarks (those show under Details).
          ISNULL((
            SELECT TOP 1 CAST(Note AS NVARCHAR(MAX))
            FROM dbo.ApprovalAuditLog
            WHERE TableName = 'dbo.BOQ' AND RecordId = b.BoqID AND ActionStatus = 'Rejected'
            ORDER BY ActionAt DESC
          ), '')                               AS RejectionNote,
          ISNULL(b.UpdatedAt, b.CreatedAt)     AS LastModified
        FROM dbo.BOQ b
        LEFT JOIN dbo.enterprise co ON co.id = b.CompanyId
        LEFT JOIN dbo.enterprise pr ON pr.id = b.ProjectId
        WHERE ISNULL(b.Status, 'Draft') = 'Pending'${pp("b.ProjectId")}
      `);
    }

    // Engineering checks on a BOQ line's units (routes/engChecks.js): "BOQ-12 · Pile 3 · Cage Length".
    if (!module || module === "eng-check") {
      queries.push(`
        SELECT
          'eng-check'                          AS Module,
          -- The row reads "Cage Length · Pile 3" over "DEMO-BOQ-01 · PILING01 · Pile 600 mm dia, 17 m".
          CAST(CONCAT(t.Name, ' · ',
            CASE WHEN u.UnitType IS NULL THEN u.UnitLabel ELSE CONCAT(COALESCE(cs.UnitName, 'No.'), ' ', u.TypeNo) END
          ) AS NVARCHAR(255))                  AS ModuleLabel,
          CAST(c.Id AS NVARCHAR)               AS RecordId,
          CAST(CONCAT(COALESCE(b.DocNo, b.BoqNo, CONCAT('BOQ#', b.BoqID)), ' · ', COALESCE(am.activity_name, 'Activity'),
            CASE WHEN u.UnitType IS NOT NULL THEN CONCAT(' · ', u.UnitType) ELSE '' END) AS NVARCHAR(255)) AS Reference,
          c.CheckDate                          AS RecordDate,
          c.CreatedAt AS CreatedAt,
          c.Status                             AS Status,
          CAST(pr.name AS NVARCHAR(255))       AS ContractorName,
          CAST(CONCAT(
            COALESCE(pr.name, ''),
            CASE WHEN pr.name IS NOT NULL AND co.name IS NOT NULL THEN ' / ' ELSE '' END,
            COALESCE(co.name, '')
          ) AS NVARCHAR(512))                  AS SupplierName,
          CAST(NULL AS DECIMAL(18,2))          AS Amount,
          ${withProjectName(NULL_EXTRA, "pr.name")}
          CAST(c.CreatedBy AS NVARCHAR(255))   AS CreatedBy,
          ''                                   AS ApprovedBy,
          ''                                   AS ApprovedAt,
          ISNULL((
            SELECT TOP 1 ApproverEmail FROM dbo.ApprovalAuditLog
            WHERE TableName = 'EngCheck' AND RecordId = c.Id AND ActionStatus = 'Rejected' ORDER BY ActionAt DESC
          ), '')                               AS RejectedBy,
          -- The last send-back's reason (a resubmitted check), not the check's own remarks.
          ISNULL((
            SELECT TOP 1 CAST(Note AS NVARCHAR(MAX)) FROM dbo.ApprovalAuditLog
            WHERE TableName = 'EngCheck' AND RecordId = c.Id AND ActionStatus = 'Rejected' ORDER BY ActionAt DESC
          ), '')                               AS RejectionNote,
          ISNULL(c.UpdatedAt, c.CreatedAt)     AS LastModified
        FROM dbo.EngCheck c
        JOIN dbo.EngCheckUnit u ON u.Id = c.UnitId
        JOIN dbo.EngCheckType t ON t.Id = c.CheckTypeId
        JOIN dbo.BOQ b ON b.BoqID = u.BoqID
        LEFT JOIN dbo.EngActivityCheckSetup cs ON cs.ActivityId = u.ActivityId
        LEFT JOIN dbo.EngineeringActivityMaster am ON am.id = u.ActivityId
        LEFT JOIN dbo.enterprise co ON co.id = b.CompanyId
        LEFT JOIN dbo.enterprise pr ON pr.id = b.ProjectId
        WHERE c.Status = 'Pending'${pp("b.ProjectId")}
      `);
    }

    if (!module || module === "material-requests") {
      queries.push(`
        SELECT
          'material-requests'                  AS Module,
          'Material Request'                   AS ModuleLabel,
          CAST(mr.MRId AS NVARCHAR)             AS RecordId,
          ISNULL(mr.DocNo, CONCAT('MR#', CAST(mr.MRId AS NVARCHAR))) AS Reference,
          mr.RequestDate                       AS RecordDate,
          mr.CreatedAt AS CreatedAt,
          mr.Status,
          CAST(pr.name AS NVARCHAR(255))        AS ContractorName,
          CAST(CONCAT(
            COALESCE(pr.name, ''),
            CASE WHEN pr.name IS NOT NULL AND co.name IS NOT NULL THEN ' / ' ELSE '' END,
            COALESCE(co.name, '')
          ) AS NVARCHAR(512))                   AS SupplierName,
          CAST(NULL AS DECIMAL(18,2))          AS Amount,
          ${withProjectName(NULL_EXTRA, "pr.name")}
          CAST(mr.CreatedBy AS NVARCHAR(255))   AS CreatedBy,
          ''                                   AS ApprovedBy,
          ''                                   AS ApprovedAt,
          ''                                   AS RejectedBy,
          ''                                   AS RejectionNote,
          mr.UpdatedAt                          AS LastModified
        FROM dbo.MaterialRequests mr
        LEFT JOIN dbo.enterprise co ON co.id = mr.CompanyId
        LEFT JOIN dbo.enterprise pr ON pr.id = mr.ProjectId
        WHERE mr.Status = 'Pending'${pp("mr.ProjectId")}
      `);
    }

    if (!module || module === "stock-transfers") {
      queries.push(`
        SELECT
          'stock-transfers'                    AS Module,
          'Stock Transfer'                     AS ModuleLabel,
          CAST(st.TransferID AS NVARCHAR)      AS RecordId,
          st.DocNo                             AS Reference,
          st.TransferDate                      AS RecordDate,
          st.CreatedAt AS CreatedAt,
          st.Status,
          CAST(fg.GodownName AS NVARCHAR(255)) AS ContractorName,
          CAST(CONCAT(
            COALESCE(fg.GodownName, ''), N' → ', COALESCE(tg.GodownName, '')
          ) AS NVARCHAR(512))                  AS SupplierName,
          CAST(NULL AS DECIMAL(18,2))          AS Amount,
          ${NULL_EXTRA}
          CAST(st.CreatedBy AS NVARCHAR(255))  AS CreatedBy,
          ''                                   AS ApprovedBy,
          ''                                   AS ApprovedAt,
          ''                                   AS RejectedBy,
          ISNULL(CAST(st.Remarks AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(st.UpdatedAt, st.CreatedAt)   AS LastModified
        FROM dbo.StockTransfers st
        LEFT JOIN dbo.Godowns fg ON fg.GodownID = st.FromGodownID
        LEFT JOIN dbo.Godowns tg ON tg.GodownID = st.ToGodownID
        WHERE st.Status = 'Pending'${godownScope("st")}
      `);
    }

    if (!module || module === "vehicle-in-out") {
      queries.push(`
        SELECT
          'vehicle-in-out'                       AS Module,
          'Vehicle In/Out'                       AS ModuleLabel,
          CAST(v.VehicleInOutID AS NVARCHAR)     AS RecordId,
          ISNULL(v.DocNo, CONCAT('VEH#', CAST(v.VehicleInOutID AS NVARCHAR))) AS Reference,
          v.DocDate                              AS RecordDate,
          v.CreatedAt AS CreatedAt,
          v.Status,
          CAST(NULL AS NVARCHAR)                 AS ContractorName,
          ISNULL(v.SupplierName, v.VehicleNo)    AS SupplierName,
          CAST(NULL AS DECIMAL(18,2))            AS Amount,
          ${withProjectName(NULL_EXTRA, "vpr.name")}
          CAST(v.CreatedBy AS NVARCHAR(255))     AS CreatedBy,
          ''                                     AS ApprovedBy,
          ''                                     AS ApprovedAt,
          ''                                     AS RejectedBy,
          ''                                     AS RejectionNote,
          v.UpdatedAt                            AS LastModified
        FROM dbo.VehicleInOut v
        LEFT JOIN dbo.enterprise vpr ON vpr.id = v.ProjectID
        WHERE v.Status = 'Pending'${pp("v.ProjectID")}
      `);
    }

    if (!module || module === "material-issues") {
      queries.push(`
        SELECT
          'material-issues'                                              AS Module,
          'Material Issue'                                               AS ModuleLabel,
          CAST(mi.IssueId AS NVARCHAR)                                   AS RecordId,
          ISNULL(mi.DocNo, ISNULL(mi.IssueNo, CONCAT('ISS#', CAST(mi.IssueId AS NVARCHAR)))) AS Reference,
          mi.Date                                                        AS RecordDate,
          mi.CreatedAt AS CreatedAt,
          ISNULL(mi.Status, 'Pending')                                   AS Status,
          CAST(NULL AS NVARCHAR)                                         AS ContractorName,
          ISNULL(mi.IssuedTo, ISNULL(p.name, mi.Reason))                AS SupplierName,
          CAST(NULL AS DECIMAL(18,2))                                    AS Amount,
          ${withProjectName(NULL_EXTRA, "p.name")}
          CAST(mi.CreatedBy AS NVARCHAR(255))                            AS CreatedBy,
          ''                                                             AS ApprovedBy,
          ''                                                             AS ApprovedAt,
          ''                                                             AS RejectedBy,
          ''                                                             AS RejectionNote,
          ISNULL(mi.UpdatedAt, mi.CreatedAt)                            AS LastModified
        FROM dbo.MaterialIssues mi
        LEFT JOIN dbo.enterprise p ON p.id = mi.ProjectId
        WHERE ISNULL(mi.Status, 'Pending') = 'Pending'${pp("mi.ProjectId")}
      `);
    }

    if (!module || module === "material-issue-return") {
      queries.push(`
        SELECT
          'material-issue-return'                                        AS Module,
          'Material Issue Return'                                        AS ModuleLabel,
          CAST(ir.ReturnId AS NVARCHAR)                                   AS RecordId,
          ISNULL(ir.DocNo, CONCAT('IRN#', CAST(ir.ReturnId AS NVARCHAR))) AS Reference,
          ir.ReturnDate                                                   AS RecordDate,
          ir.CreatedAt AS CreatedAt,
          ISNULL(ir.Status, 'Pending')                                    AS Status,
          CAST(NULL AS NVARCHAR)                                         AS ContractorName,
          ISNULL(mi.DocNo, ISNULL(p.name, ir.Reason))                    AS SupplierName,
          CAST(NULL AS DECIMAL(18,2))                                     AS Amount,
          ${withProjectName(NULL_EXTRA, "p.name")}
          CAST(ir.CreatedBy AS NVARCHAR(255))                             AS CreatedBy,
          ''                                                              AS ApprovedBy,
          ''                                                              AS ApprovedAt,
          ''                                                              AS RejectedBy,
          ''                                                              AS RejectionNote,
          ISNULL(ir.UpdatedAt, ir.CreatedAt)                             AS LastModified
        FROM dbo.MaterialIssueReturn ir
        LEFT JOIN dbo.MaterialIssues mi ON mi.IssueId = ir.IssueId
        LEFT JOIN dbo.enterprise p ON p.id = ir.ProjectId
        WHERE ISNULL(ir.Status, 'Pending') = 'Pending'${pp("ir.ProjectId")}
      `);
    }

    if (!module || module === "sale-orders") {
      queries.push(`
        SELECT
          'sale-orders'                              AS Module,
          'Sale Order'                                AS ModuleLabel,
          CAST(so.SaleOrderID AS NVARCHAR)            AS RecordId,
          so.DocNo                                    AS Reference,
          so.OrderDate                                AS RecordDate,
          so.CreatedAt AS CreatedAt,
          ISNULL(so.Status, 'Draft')                  AS Status,
          fc.name                                      AS ContractorName,
          COALESCE(buyer.LHeadName, tc.name)           AS SupplierName,
          so.TotalAmount                               AS Amount,
          CAST(NULL AS DECIMAL(18,2))                  AS GrnTotalAmount,
          CAST(NULL AS DECIMAL(18,2))                  AS GrnBasicAmount,
          CAST(NULL AS NVARCHAR(MAX))                  AS BillingTermsData,
          CAST(NULL AS NVARCHAR(100))                  AS SourceTransferDocNo,
          fg.GodownName                                 AS FromGodownName,
          tg.GodownName                                 AS ToGodownName,
          CAST(NULL AS NVARCHAR(MAX))                  AS JournalVoucherSummary,
          CAST(NULL AS INT)                            AS AssigneeUserId,
          CAST(NULL AS INT)                            AS RungId,
          CAST(0 AS BIT)                         AS NeedsReview,
          CAST(NULL AS NVARCHAR(255))                  AS ProjectName,
          CAST(so.CreatedBy AS NVARCHAR(255))          AS CreatedBy,
          ISNULL((
            SELECT TOP 1 ApproverEmail
            FROM dbo.ApprovalAuditLog
            WHERE TableName = 'SaleOrders'
              AND RecordId = so.SaleOrderID
              AND ActionStatus = 'Approved'
            ORDER BY ActionAt DESC
          ), '')                                       AS ApprovedBy,
          ISNULL(CAST((
            SELECT TOP 1 ActionAt
            FROM dbo.ApprovalAuditLog
            WHERE TableName = 'SaleOrders'
              AND RecordId = so.SaleOrderID
              AND ActionStatus = 'Approved'
            ORDER BY ActionAt DESC
          ) AS NVARCHAR), '')                          AS ApprovedAt,
          ISNULL((
            SELECT TOP 1 ApproverEmail
            FROM dbo.ApprovalAuditLog
            WHERE TableName = 'SaleOrders'
              AND RecordId = so.SaleOrderID
              AND ActionStatus = 'Rejected'
            ORDER BY ActionAt DESC
          ), '')                                       AS RejectedBy,
          ISNULL((
            SELECT TOP 1 Note
            FROM dbo.ApprovalAuditLog
            WHERE TableName = 'SaleOrders'
              AND RecordId = so.SaleOrderID
              AND ActionStatus = 'Rejected'
            ORDER BY ActionAt DESC
          ), '')                                       AS RejectionNote,
          ISNULL(so.UpdatedAt, so.CreatedAt)           AS LastModified
        FROM dbo.SaleOrders so
        JOIN dbo.enterprise fc ON fc.id = so.FromCompanyID
        JOIN dbo.Godowns fg ON fg.GodownID = so.FromGodownID
        -- A sale to a buyer has no To side (older transfer orders do).
        LEFT JOIN dbo.enterprise tc ON tc.id = so.ToCompanyID
        LEFT JOIN dbo.Godowns tg ON tg.GodownID = so.ToGodownID
        LEFT JOIN dbo.AccountHeadMaster buyer ON buyer.LHeadId = so.BuyerLHeadId
        WHERE so.Status = 'Pending'
      `);
    }

    if (!module || module === "journal-voucher") {
      queries.push(`
        SELECT
          'journal-voucher'                     AS Module,
          'Journal Voucher'                     AS ModuleLabel,
          CAST(jv.JVID AS NVARCHAR)             AS RecordId,
          ISNULL(jv.JVNo, CONCAT('JV#', CAST(jv.JVID AS NVARCHAR))) AS Reference,
          jv.JVDate                             AS RecordDate,
          jv.CreatedAt AS CreatedAt,
          jv.Status,
          CAST(NULL AS NVARCHAR)                AS ContractorName,
          CAST(NULL AS NVARCHAR)                AS SupplierName,
          (SELECT SUM(DebitAmount) FROM dbo.JournalVoucherLines WHERE JVID = jv.JVID) AS Amount,
          CAST(NULL AS DECIMAL(18,2))           AS GrnTotalAmount,
          CAST(NULL AS DECIMAL(18,2))           AS GrnBasicAmount,
          CAST(NULL AS NVARCHAR(MAX))           AS BillingTermsData,
          CAST(NULL AS NVARCHAR(100))           AS SourceTransferDocNo,
          CAST(NULL AS NVARCHAR(255))           AS FromGodownName,
          CAST(NULL AS NVARCHAR(255))           AS ToGodownName,
          -- One "AccountHead Dr/Cr ₹Amount" segment per line, so the inbox
          -- row can show exactly which heads this JV moves money between
          -- without a second round trip — same account-head join every other
          -- JV screen already uses (journalVoucher.js), just aggregated here.
          (
            SELECT STRING_AGG(
              CONCAT(
                ISNULL(ahm.DisplayName, ahm.LHeadName),
                CASE WHEN l.DebitAmount IS NOT NULL THEN ' Dr ' ELSE ' Cr ' END,
                FORMAT(ISNULL(l.DebitAmount, l.CreditAmount), 'N2')
              ),
              ' | '
            ) WITHIN GROUP (ORDER BY l.SortOrder)
            FROM dbo.JournalVoucherLines l
            JOIN dbo.AccountHeadMaster ahm ON ahm.LHeadId = l.LHeadId
            WHERE l.JVID = jv.JVID
          )                                    AS JournalVoucherSummary,
          CAST(NULL AS INT)                     AS AssigneeUserId,
          CAST(NULL AS INT)                     AS RungId,
          CAST(0 AS BIT)                         AS NeedsReview,
          CAST(NULL AS NVARCHAR(255))           AS ProjectName,
          CAST(jv.CreatedBy AS NVARCHAR(255))   AS CreatedBy,
          ''                                    AS ApprovedBy,
          ''                                    AS ApprovedAt,
          ''                                    AS RejectedBy,
          -- JournalVoucher has no RejectionNote column of its own (rejection
          -- reasons live in ApprovalAuditLog, not surfaced here) — this used
          -- to read jv.Narration instead, which meant every pending JV's own
          -- narration/description showed up mislabeled as a "Rejection Note"
          -- in the inbox, even though it was never rejected.
          ''                                    AS RejectionNote,
          ISNULL(jv.UpdatedAt, jv.CreatedAt)    AS LastModified
        FROM dbo.JournalVoucher jv
        WHERE jv.Status = 'Pending'${pp("jv.ProjectId")}
      `);
    }

    if (!module || module === "inter-company-transfer") {
      queries.push(`
        SELECT
          'inter-company-transfer'              AS Module,
          'Inter-Company Transfer'              AS ModuleLabel,
          CAST(ict.ICTId AS NVARCHAR)           AS RecordId,
          ISNULL(ict.DocNo, CONCAT('ICT#', CAST(ict.ICTId AS NVARCHAR))) AS Reference,
          ict.TransferDate                      AS RecordDate,
          ict.CreatedAt AS CreatedAt,
          ict.Status,
          sp.name                               AS ContractorName,
          rp.name                               AS SupplierName,
          ISNULL(ict.TotalAmountInclGst, ict.TotalAmount) AS Amount,
          ${NULL_EXTRA}
          CAST(ict.CreatedBy AS NVARCHAR(255))  AS CreatedBy,
          ''                                     AS ApprovedBy,
          ''                                     AS ApprovedAt,
          ''                                     AS RejectedBy,
          ISNULL(CAST(ict.Remarks AS NVARCHAR(MAX)), '') AS RejectionNote,
          ict.CreatedAt                          AS LastModified
        FROM dbo.InterCompanyTransfer ict
        LEFT JOIN dbo.enterprise sp ON sp.id = ict.SenderProjectId
        LEFT JOIN dbo.enterprise rp ON rp.id = ict.ReceiverProjectId
        WHERE ict.Status = 'Pending'${ictScope("ict")}
      `);
    }


    if (!module || module === "fund-transfer") {
      queries.push(`
        SELECT
          'fund-transfer'                        AS Module,
          'Fund Transfer'                        AS ModuleLabel,
          CAST(ft.FTId AS NVARCHAR)              AS RecordId,
          ISNULL(ft.DocNo, CONCAT('FT#', CAST(ft.FTId AS NVARCHAR))) AS Reference,
          ft.TransferDate                        AS RecordDate,
          ft.CreatedAt AS CreatedAt,
          ft.Status,
          sc.name                                AS ContractorName,
          dc.name                                AS SupplierName,
          ft.Amount                              AS Amount,
          ${NULL_EXTRA}
          CAST(ft.CreatedBy AS NVARCHAR(255))    AS CreatedBy,
          ''                                      AS ApprovedBy,
          ''                                      AS ApprovedAt,
          ''                                      AS RejectedBy,
          -- Was ft.Narration — the transfer's own free-text description, not
          -- a rejection reason, so every pending (never-rejected) transfer's
          -- narration showed up mislabeled as a "Rejection Note" in the
          -- inbox. Same bug class already fixed for journal-voucher below;
          -- actual rejection reasons live in ApprovalAuditLog like every
          -- other module here.
          ISNULL((
            SELECT TOP 1 Note
            FROM dbo.ApprovalAuditLog
            WHERE TableName = 'FundTransfer'
              AND RecordId = ft.FTId
              AND ActionStatus = 'Rejected'
            ORDER BY ActionAt DESC
          ), '')                                  AS RejectionNote,
          ft.CreatedAt                            AS LastModified
        FROM dbo.FundTransfer ft
        LEFT JOIN dbo.enterprise sc ON sc.id = ft.SourceCompanyId
        LEFT JOIN dbo.enterprise dc ON dc.id = ft.DestinationCompanyId
        WHERE ft.Status = 'Pending'
      `);
    }

    // NOTE: "work-allocation-engineer" used to populate here — one Approval
    // Inbox row per assigned engineer, per assignment, for that engineer to
    // individually confirm their own task (dbo.DependencyActivityEngineer's
    // Approved flag). Removed: assigning engineers now starts work
    // immediately (see dependencyActivityAssignment.js's POST /:rungId), and
    // who gets to approve the finished work is instead a per-assignment
    // list (ApprovalLevelsJson, set on that same assignment) — enforced
    // wherever that approve action itself lives (Work Reporting), not
    // surfaced through this shared inbox.

    // Applications no longer have their own approve/reject cycle — they
    // stay Pending permanently once Submitted, and all real review/approval
    // happens on the Booking that's auto-created for them instead (see
    // crmApplications.js PUT /:id/submit, crmBookings.js, and
    // crmBookingStageService.js). An Application row here would have no
    // valid action left to take (its approve/reject/checklist routes were
    // retired) and would never clear, so it's deliberately excluded now.

    if (!module || module === "crm-bookings") {
      queries.push(`
        SELECT
          'crm-bookings'                        AS Module,
          'CRM Booking'                         AS ModuleLabel,
          CAST(b.Id AS NVARCHAR)                AS RecordId,
          b.BookingNo                           AS Reference,
          b.CreatedAt                           AS RecordDate,
          b.Status,
          CAST(NULL AS NVARCHAR)                AS ContractorName,
          a.ApplicantName                       AS SupplierName,
          b.GrandTotal                          AS Amount,
          ${NULL_EXTRA}
          ${require("../services/crmBookingStageService").sendBackTargetsSql("b.WorkflowStage")} AS SendBackTo,
          CAST(b.CreatedBy AS NVARCHAR(255))    AS CreatedBy,
          ''                                    AS ApprovedBy,
          ''                                    AS ApprovedAt,
          ''                                    AS RejectedBy,
          ''                                    AS RejectionNote,
          ISNULL(b.UpdatedAt, b.CreatedAt)      AS LastModified
        FROM dbo.CrmBooking b
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        WHERE b.Status = 'Pending' AND b.IsActive = 1 AND b.ReadyForApprovalAt IS NOT NULL${pp("b.ProjectId")}
      `);
    }

    if (!module || module === "crm-agreements") {
      queries.push(`
        SELECT
          'crm-agreements'                      AS Module,
          'CRM Agreement (Senior Approval)'     AS ModuleLabel,
          CAST(ag.Id AS NVARCHAR)               AS RecordId,
          ag.AgreementNo                        AS Reference,
          ag.CreatedAt                          AS RecordDate,
          ag.SeniorApprovalStatus               AS Status,
          CAST(NULL AS NVARCHAR)                AS ContractorName,
          a.ApplicantName                       AS SupplierName,
          b.TotalValue                          AS Amount,
          ${NULL_EXTRA}
          CAST(ag.CreatedBy AS NVARCHAR(255))   AS CreatedBy,
          ''                                    AS ApprovedBy,
          ''                                    AS ApprovedAt,
          ''                                    AS RejectedBy,
          ISNULL(CAST(ag.SeniorApprovalRemarks AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(ag.UpdatedAt, ag.CreatedAt)    AS LastModified
        FROM dbo.CrmAgreement ag
        JOIN dbo.CrmBooking b     ON b.Id = ag.BookingId
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        WHERE ag.SeniorApprovalStatus = 'Pending'${pp("b.ProjectId")}
      `);
    }

    if (!module || module === "crm-agreement-date") {
      queries.push(`
        SELECT
          'crm-agreement-date'                  AS Module,
          'CRM Agreement (Date Approval)'       AS ModuleLabel,
          CAST(ag.Id AS NVARCHAR)               AS RecordId,
          ag.AgreementNo                        AS Reference,
          ag.CreatedAt                          AS RecordDate,
          ag.DateApprovalStatus                 AS Status,
          CAST(NULL AS NVARCHAR)                AS ContractorName,
          a.ApplicantName                       AS SupplierName,
          b.TotalValue                          AS Amount,
          ${NULL_EXTRA}
          CAST(ag.CreatedBy AS NVARCHAR(255))   AS CreatedBy,
          ''                                    AS ApprovedBy,
          ''                                    AS ApprovedAt,
          ''                                    AS RejectedBy,
          CONCAT('Proposed: ', CONVERT(NVARCHAR(10), ag.ProposedDateByCompany, 23)) AS RejectionNote,
          ISNULL(ag.UpdatedAt, ag.CreatedAt)    AS LastModified
        FROM dbo.CrmAgreement ag
        JOIN dbo.CrmBooking b     ON b.Id = ag.BookingId
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        WHERE ag.DateApprovalStatus = 'Pending'${pp("b.ProjectId")}
      `);
    }

    // A resale / buy-back's transfer deed: the Legal Head's sign-off and its
    // signing date (services/crmTransferDeed.js).
    if (!module || module === "crm-transfer-deeds" || module === "crm-transfer-deed-date") {
      for (const [mod, label, col] of [["crm-transfer-deeds", "Transfer Deed (Legal Head)", "SeniorApprovalStatus"], ["crm-transfer-deed-date", "Transfer Deed (Date Approval)", "DateApprovalStatus"]]) {
        if (module && module !== mod) continue;
        queries.push(`
          SELECT
            '${mod}'                              AS Module,
            '${label}'                            AS ModuleLabel,
            CAST(d.Id AS NVARCHAR)                AS RecordId,
            CONCAT(d.DeedNo, ' · ', ${require("../services/crmResaleTransfer").resalePropertySql("r", "b")}) AS Reference,
            d.CreatedAt                           AS RecordDate,
            d.${col}                              AS Status,
            CAST(NULL AS NVARCHAR)                AS ContractorName,
            CONCAT(fc.CustomerName, CASE WHEN d.DeedType = N'Assignment' THEN CONCAT(N' → ', tc.CustomerName) ELSE N' → us' END) AS SupplierName,
            r.AgreedValue                         AS Amount,
            ${withProjectName(NULL_EXTRA, "pr_td.name")}
            ISNULL(CAST(cu.name AS NVARCHAR(255)), '') AS CreatedBy,
            ''                                    AS ApprovedBy,
            ''                                    AS ApprovedAt,
            ''                                    AS RejectedBy,
            ${col === "DateApprovalStatus" ? "CONCAT('Signing date: ', CONVERT(NVARCHAR(10), d.ProposedDate, 23))" : "CAST(ISNULL(d.SeniorRemarks, '') AS NVARCHAR(MAX))"} AS RejectionNote,
            ISNULL(d.UpdatedAt, d.CreatedAt)      AS LastModified
          FROM dbo.CrmTransferDeed d
          JOIN dbo.CrmUnitResale r ON r.Id = d.ResaleId
          JOIN dbo.CrmBooking b ON b.Id = d.BookingId
          LEFT JOIN dbo.CrmCustomer fc ON fc.Id = r.FromCustomerId
          LEFT JOIN dbo.CrmCustomer tc ON tc.Id = r.ToCustomerId
          LEFT JOIN dbo.Users cu ON cu.id = d.CreatedBy
          LEFT JOIN dbo.enterprise pr_td ON pr_td.id = b.ProjectId
          WHERE d.IsActive = 1 AND d.${col} = 'Pending'${pp("b.ProjectId")}
        `);
      }
    }

    // Sale deed approvals: the senior review and the director's sign-off, one query shape (the step's own columns).
    for (const st of [
      { key: "crm-sales-deed-senior", label: "CRM Sales Deed (Senior)", status: "SeniorApprovalStatus", remarks: "SeniorApprovalRemarks" },
      { key: "crm-sales-deed-director", label: "CRM Sales Deed (Director)", status: "DirectorApprovalStatus", remarks: "DirectorApprovalRemarks" },
    ]) {
      if (module && module !== st.key) continue;
      queries.push(`
        SELECT
          '${st.key}'                           AS Module,
          '${st.label}'                         AS ModuleLabel,
          CAST(d.Id AS NVARCHAR)                AS RecordId,
          d.DeedNo                              AS Reference,
          d.CreatedAt                           AS RecordDate,
          d.${st.status}                        AS Status,
          CAST(NULL AS NVARCHAR)                AS ContractorName,
          a.ApplicantName                       AS SupplierName,
          d.DeedValue                           AS Amount,
          ${NULL_EXTRA}
          CAST(d.CreatedBy AS NVARCHAR(255))    AS CreatedBy,
          ''                                    AS ApprovedBy,
          ''                                    AS ApprovedAt,
          ''                                    AS RejectedBy,
          ISNULL(CAST(d.${st.remarks} AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(d.UpdatedAt, d.CreatedAt)      AS LastModified
        FROM dbo.CrmSalesDeed d
        JOIN dbo.CrmBooking b     ON b.Id = d.BookingId
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        WHERE d.${st.status} = 'Pending' AND ISNULL(d.Status, '') <> 'Cancelled'${pp("b.ProjectId")}
      `);
    }

    if (!module || module === "crm-brokerage") {
      queries.push(`
        SELECT
          'crm-brokerage'                       AS Module,
          'CRM Brokerage'                       AS ModuleLabel,
          CAST(br.Id AS NVARCHAR)               AS RecordId,
          b.BookingNo                           AS Reference,
          br.CreatedAt                          AS RecordDate,
          br.Status,
          br.BrokerName                         AS ContractorName,
          a.ApplicantName                       AS SupplierName,
          br.ComputedAmount                     AS Amount,
          ${NULL_EXTRA}
          CAST(br.CreatedBy AS NVARCHAR(255))   AS CreatedBy,
          ''                                    AS ApprovedBy,
          ''                                    AS ApprovedAt,
          ''                                    AS RejectedBy,
          ISNULL(CAST(br.Notes AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(br.UpdatedAt, br.CreatedAt)    AS LastModified
        FROM dbo.CrmBrokerageMaster br
        JOIN dbo.CrmBooking b     ON b.Id = br.BookingId
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        WHERE br.Status = 'Pending' AND br.IsLocked = 0${pp("b.ProjectId")}
      `);
    }

    if (!module || module === "crm-cancellations") {
      queries.push(`
        SELECT
          'crm-cancellations'                   AS Module,
          'CRM Cancellation & Refund'           AS ModuleLabel,
          CAST(c.Id AS NVARCHAR)                AS RecordId,
          c.CancellationNo                      AS Reference,
          c.CreatedAt                           AS RecordDate,
          c.Status,
          CAST(NULL AS NVARCHAR)                AS ContractorName,
          a.ApplicantName                       AS SupplierName,
          c.RefundAmount                        AS Amount,
          ${NULL_EXTRA}
          CAST(c.RequestedBy AS NVARCHAR(255))  AS CreatedBy,
          ''                                    AS ApprovedBy,
          ''                                    AS ApprovedAt,
          ''                                    AS RejectedBy,
          ISNULL(CAST(c.Reason AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(c.UpdatedAt, c.CreatedAt)      AS LastModified
        FROM dbo.CrmCancellation c
        JOIN dbo.CrmBooking b     ON b.Id = c.BookingId
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        WHERE c.Status = 'Pending'${pp("b.ProjectId")}
      `);
    }

    if (!module || module === "crm-unit-change") {
      queries.push(`
        SELECT
          'crm-unit-change'                     AS Module,
          'CRM Unit Change'                     AS ModuleLabel,
          CAST(r.Id AS NVARCHAR)                AS RecordId,
          r.RequestNo                           AS Reference,
          r.CreatedAt                           AS RecordDate,
          r.Status,
          CAST(NULL AS NVARCHAR)                AS ContractorName,
          a.ApplicantName                       AS SupplierName,
          r.TargetEstimateAtRequest             AS Amount,
          ${NULL_EXTRA}
          CAST(r.CreatedBy AS NVARCHAR(255))    AS CreatedBy,
          ''                                    AS ApprovedBy,
          ''                                    AS ApprovedAt,
          ''                                    AS RejectedBy,
          ISNULL(CAST(r.Reason AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(r.UpdatedAt, r.CreatedAt)      AS LastModified
        FROM dbo.CrmPropertyChangeRequest r
        JOIN dbo.CrmApplication a ON a.Id = r.SourceApplicationId
        WHERE r.Status = 'Pending'${pp("r.SourceProjectId")}
      `);
    }

    if (!module || module === "crm-noc") {
      queries.push(`
        SELECT
          'crm-noc'                             AS Module,
          'CRM NOC'                             AS ModuleLabel,
          CAST(n.Id AS NVARCHAR)                AS RecordId,
          n.NocNo                               AS Reference,
          n.CreatedAt                           AS RecordDate,
          n.Status,
          CAST(NULL AS NVARCHAR)                AS ContractorName,
          a.ApplicantName                       AS SupplierName,
          n.LoanAmount                          AS Amount,
          ${NULL_EXTRA}
          CAST(n.CreatedBy AS NVARCHAR(255))    AS CreatedBy,
          ''                                    AS ApprovedBy,
          ''                                    AS ApprovedAt,
          ''                                    AS RejectedBy,
          ISNULL(CAST(n.Reason AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(n.UpdatedAt, n.CreatedAt)      AS LastModified
        FROM dbo.CrmNoc n
        JOIN dbo.CrmBooking b     ON b.Id = n.BookingId
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        WHERE n.Status = 'Pending'${pp("b.ProjectId")}
      `);
    }

    if (!module || module === "debit-note") {
      queries.push(`
        SELECT
          'debit-note'                          AS Module,
          'Debit Note'                          AS ModuleLabel,
          CAST(dn.id AS NVARCHAR)               AS RecordId,
          ISNULL(dn.DocNo, CONCAT('DN#', CAST(dn.id AS NVARCHAR))) AS Reference,
          dn.DebitDate                          AS RecordDate,
          dn.created_at AS CreatedAt,
          ISNULL(dn.Status, 'Draft')             AS Status,
          CAST(NULL AS NVARCHAR)                AS ContractorName,
          CONCAT(ISNULL(party.LHeadName, ''), ' — ', ISNULL(eb.EDocNo, '')) AS SupplierName,
          dn.TotalAmount                        AS Amount,
          ${withProjectName(NULL_EXTRA, "dnpr.name")}
          CAST(ISNULL(u.name, CAST(dn.created_by AS NVARCHAR(255))) AS NVARCHAR(255)) AS CreatedBy,
          ''                                    AS ApprovedBy,
          ''                                    AS ApprovedAt,
          ''                                    AS RejectedBy,
          ISNULL(CAST(dn.Reason AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(dn.updated_at, dn.created_at)  AS LastModified
        FROM dbo.DebitNote dn
        LEFT JOIN dbo.AccountHeadMaster party ON party.LHeadId = dn.supplier_id
        LEFT JOIN dbo.ExpenseBooking eb ON eb.Eid = dn.bill_id
        LEFT JOIN dbo.users u ON u.id = dn.created_by
        LEFT JOIN dbo.enterprise dnpr ON dnpr.id = TRY_CAST(eb.EProjectName AS INT)
        WHERE ISNULL(dn.Status, 'Draft') = 'Pending' AND dn.is_active = 1${pp(ebResolvedProjectSql("eb"))}
      `);
    }

    if (!module || module === "contracts") {
      queries.push(`
        SELECT
          'contracts'                           AS Module,
          'Contract'                            AS ModuleLabel,
          CAST(c.ContractId AS NVARCHAR)        AS RecordId,
          ISNULL(c.DocNo, CONCAT('CON#', CAST(c.ContractId AS NVARCHAR))) AS Reference,
          c.DocDate                             AS RecordDate,
          c.CreatedAt AS CreatedAt,
          c.Status,
          CAST(NULL AS NVARCHAR)                AS ContractorName,
          c.ContactPerson                       AS SupplierName,
          c.ContractAmount                      AS Amount,
          ${NULL_EXTRA}
          CAST(c.CreatedBy AS NVARCHAR(255))    AS CreatedBy,
          ''                                    AS ApprovedBy,
          ''                                    AS ApprovedAt,
          ''                                    AS RejectedBy,
          ISNULL(CAST(c.Remarks AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(c.UpdatedAt, c.CreatedAt)      AS LastModified
        FROM dbo.Contract c
        WHERE c.Status = 'Pending'${pp("c.ProjectId")}
      `);
    }

    if (!module || module === "crm-booking-amendment") {
      queries.push(`
        SELECT
          'crm-booking-amendment'               AS Module,
          'Booking Amendment'                   AS ModuleLabel,
          CAST(r.Id AS NVARCHAR)                AS RecordId,
          CONCAT(b.BookingNo, ' – ', r.ChangeType, ' ', r.Action) AS Reference,
          r.RequestedAt                         AS RecordDate,
          r.Status,
          CAST(NULL AS NVARCHAR)                AS ContractorName,
          a.ApplicantName                       AS SupplierName,
          CAST(NULL AS DECIMAL(18,2))           AS Amount,
          ${NULL_EXTRA}
          ISNULL(CAST(u_req.name AS NVARCHAR(255)), CAST(r.RequestedBy AS NVARCHAR(255))) AS CreatedBy,
          ISNULL(CAST(u_rev.name AS NVARCHAR(255)), '') AS ApprovedBy,
          ISNULL(CAST(r.ReviewedAt AS NVARCHAR), '')    AS ApprovedAt,
          ''                                    AS RejectedBy,
          ISNULL(CAST(r.ReviewNotes AS NVARCHAR(MAX)), '') AS RejectionNote,
          r.RequestedAt                         AS LastModified
        FROM dbo.CrmBookingAmendmentRequest r
        JOIN dbo.CrmBooking b     ON b.Id = r.BookingId
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        LEFT JOIN dbo.Users u_req ON u_req.id = r.RequestedBy
        LEFT JOIN dbo.Users u_rev ON u_rev.id = r.ReviewedBy
        WHERE r.Status = 'Pending'${pp("b.ProjectId")}
      `);
    }

    // Was missing entirely — CrmRefund already has a real Pending/Approve/
    // Reject cycle (see crmRefunds.js PUT /:id/approve) using the same
    // shared approvalService.js transition() every other CRM module here
    // uses, but never got a branch in this aggregator, so refunds only ever
    // surfaced via CrmRefunds.tsx's own inline ApprovalActions — invisible
    // to the centralized cross-module inbox every sibling CRM module
    // (cancellations, agreements, brokerage, NOC, booking amendments) is in.
    if (!module || module === "crm-refunds") {
      queries.push(`
        SELECT
          'crm-refunds'                          AS Module,
          'CRM Refund'                           AS ModuleLabel,
          CAST(r.Id AS NVARCHAR)                 AS RecordId,
          r.RefundNo                             AS Reference,
          r.CreatedAt                            AS RecordDate,
          r.Status,
          CAST(NULL AS NVARCHAR)                 AS ContractorName,
          cu.CustomerName                        AS SupplierName,
          r.NetAmount                            AS Amount,
          ${withProjectName(NULL_EXTRA, "pr_rf.name")}
          ISNULL(CAST(rq.name AS NVARCHAR(255)), CAST(r.RequestedBy AS NVARCHAR(255))) AS CreatedBy,
          ISNULL(CAST(ap.name AS NVARCHAR(255)), '') AS ApprovedBy,
          ISNULL(CAST(r.ApprovedAt AS NVARCHAR), '') AS ApprovedAt,
          ''                                      AS RejectedBy,
          ISNULL(CAST(r.RejectionNote AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(r.UpdatedAt, r.CreatedAt)        AS LastModified
        FROM dbo.CrmRefund r
        JOIN dbo.CrmCustomer cu ON cu.Id = r.CustomerId
        LEFT JOIN dbo.Users rq ON rq.id = r.RequestedBy
        LEFT JOIN dbo.Users ap ON ap.id = r.ApprovedBy
        LEFT JOIN dbo.enterprise pr_rf ON pr_rf.id = r.ProjectId
        WHERE r.Status = 'Pending'${pp("COALESCE(r.ProjectId, (SELECT b2.ProjectId FROM dbo.CrmBooking b2 WHERE b2.Id = r.BookingId))")}
      `);
    }

    // Resale (to another buyer) or buy-back (to us) of a sold property.
    if (!module || module === "crm-resales") {
      queries.push(`
        SELECT
          'crm-resales'                          AS Module,
          CASE WHEN r.Kind = N'BuyBack' THEN 'Property Buy-back' ELSE 'Property Resale' END AS ModuleLabel,
          CAST(r.Id AS NVARCHAR)                 AS RecordId,
          CONCAT(CASE WHEN r.Kind = N'BuyBack' THEN 'BUYBACK-' ELSE 'RESALE-' END, r.Id, ' · ', ${require("../services/crmResaleTransfer").resalePropertySql("r", "b")}) AS Reference,
          r.CreatedAt                            AS RecordDate,
          r.Status,
          CAST(tc.CustomerName AS NVARCHAR(255)) AS ContractorName,
          fc.CustomerName                        AS SupplierName,
          r.AgreedValue                          AS Amount,
          ${NULL_EXTRA}
          ISNULL(CAST(rq.name AS NVARCHAR(255)), CAST(r.CreatedBy AS NVARCHAR(255))) AS CreatedBy,
          ''                                     AS ApprovedBy,
          ''                                     AS ApprovedAt,
          ''                                     AS RejectedBy,
          ISNULL(CAST(r.RejectionNote AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(r.UpdatedAt, r.CreatedAt)       AS LastModified
        FROM dbo.CrmUnitResale r
        LEFT JOIN dbo.CrmBooking b  ON b.Id = r.FromBookingId
        LEFT JOIN dbo.CrmCustomer fc ON fc.Id = r.FromCustomerId
        LEFT JOIN dbo.CrmCustomer tc ON tc.Id = r.ToCustomerId
        LEFT JOIN dbo.Users rq ON rq.id = r.CreatedBy
        WHERE r.IsActive = 1 AND r.Status = 'Pending' AND r.BookingIds IS NOT NULL${pp("b.ProjectId")}
      `);
    }

    // Credit notes: one raised without a refund (an invoice reduced), and the
    // cancellation of any credit note.
    for (const [mod, label, col, ref] of [
      ["crm-credit-notes", "Credit Note (invoice reduced)", "ApprovalStatus", "CONCAT('Credit note on ', n.AgainstRef, ' · ', ISNULL(b.UnitNo, b.BookingNo))"],
      ["crm-credit-note-cancel", "Credit Note — Cancellation", "CancelApprovalStatus", "CONCAT('Cancel ', ISNULL(n.DocNo, 'certificate'), ' · ', ISNULL(b.UnitNo, b.BookingNo))"],
    ]) {
      if (module && module !== mod) continue;
      queries.push(`
        SELECT
          '${mod}'                               AS Module,
          '${label}'                             AS ModuleLabel,
          CAST(n.Id AS NVARCHAR)                 AS RecordId,
          ${ref} AS Reference,
          n.CreatedAt                            AS RecordDate,
          n.${col}                               AS Status,
          CAST(c.CustomerName AS NVARCHAR(255))  AS ContractorName,
          CAST(n.ReasonType AS NVARCHAR(255))    AS SupplierName,
          n.TotalAmount                          AS Amount,
          ${NULL_EXTRA}
          ISNULL(CAST(rq.name AS NVARCHAR(255)), CAST(n.CreatedBy AS NVARCHAR(255))) AS CreatedBy,
          ''                                     AS ApprovedBy,
          ''                                     AS ApprovedAt,
          ''                                     AS RejectedBy,
          ISNULL(CAST(n.RejectionNote AS NVARCHAR(MAX)), '') AS RejectionNote,
          n.CreatedAt                            AS LastModified
        FROM dbo.CrmGstNote n
        JOIN dbo.CrmBooking b ON b.Id = n.BookingId
        LEFT JOIN dbo.CrmCustomer c ON c.Id = n.CustomerId
        LEFT JOIN dbo.Users rq ON rq.id = ${mod === "crm-credit-notes" ? "n.RequestedById" : "n.CancelRequestedById"}
        WHERE n.${col} = 'Pending'${pp("b.ProjectId")}
      `);
    }

    // A milestone waiver, and the reversal of one.
    for (const [mod, label, col, why, by] of [
      ["crm-milestone-waiver", "Milestone Waiver", "Status", "w.Reason", "w.RequestedById"],
      ["crm-milestone-waiver-reversal", "Milestone Waiver — Reversal", "ReversalStatus", "w.ReversalReason", "w.ReversalRequestedById"],
    ]) {
      if (module && module !== mod) continue;
      queries.push(`
        SELECT
          '${mod}'                               AS Module,
          '${label}'                             AS ModuleLabel,
          CAST(w.Id AS NVARCHAR)                 AS RecordId,
          CONCAT(b.BookingNo, ' · ', m.MilestoneName) AS Reference,
          w.CreatedAt                            AS RecordDate,
          w.${col}                               AS Status,
          CAST(a.ApplicantName AS NVARCHAR(255)) AS ContractorName,
          CAST(${why} AS NVARCHAR(255))          AS SupplierName,
          w.Amount                               AS Amount,
          ${NULL_EXTRA}
          ISNULL(CAST(rq.name AS NVARCHAR(255)), '') AS CreatedBy,
          ''                                     AS ApprovedBy,
          ''                                     AS ApprovedAt,
          ''                                     AS RejectedBy,
          ''                                     AS RejectionNote,
          w.CreatedAt                            AS LastModified
        FROM dbo.CrmMilestoneWaiver w
        JOIN dbo.CrmPaymentMilestone m ON m.Id = w.MilestoneId
        JOIN dbo.CrmBooking b ON b.Id = w.BookingId
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        LEFT JOIN dbo.Users rq ON rq.id = ${by}
        WHERE w.${col} = 'Pending'${pp("b.ProjectId")}
      `);
    }

    // A new owner of a conveyed property, recorded from their registered sale deed.
    if (!module || module === "crm-ownership-changes") {
      queries.push(`
        SELECT
          'crm-ownership-changes'                AS Module,
          'Ownership Change'                     AS ModuleLabel,
          CAST(o.Id AS NVARCHAR)                 AS RecordId,
          CONCAT(o.ChangeNo, ' · ', ISNULL(b.UnitNo, b.BookingNo)) AS Reference,
          o.CreatedAt                            AS RecordDate,
          o.Status,
          CAST(tc.CustomerName AS NVARCHAR(255)) AS ContractorName,
          fc.CustomerName                        AS SupplierName,
          o.ConsiderationValue                   AS Amount,
          ${NULL_EXTRA}
          ISNULL(CAST(rq.name AS NVARCHAR(255)), CAST(o.CreatedBy AS NVARCHAR(255))) AS CreatedBy,
          ''                                     AS ApprovedBy,
          ''                                     AS ApprovedAt,
          ''                                     AS RejectedBy,
          ISNULL(CAST(o.RejectionNote AS NVARCHAR(MAX)), '') AS RejectionNote,
          ISNULL(o.UpdatedAt, o.CreatedAt)       AS LastModified
        FROM dbo.CrmOwnershipChange o
        LEFT JOIN dbo.CrmBooking b  ON b.Id = o.BookingId
        LEFT JOIN dbo.CrmCustomer fc ON fc.Id = o.FromCustomerId
        LEFT JOIN dbo.CrmCustomer tc ON tc.Id = o.ToCustomerId
        LEFT JOIN dbo.Users rq ON rq.id = o.CreatedBy
        WHERE o.IsActive = 1 AND o.Status = 'Pending'${pp("b.ProjectId")}
      `);
    }

    // A refund has ONE Finance step: CRM approval raises its payout voucher,
    // which Finance approves in Payments (module crm-refund-payment above).
    // The separate 'crm-refunds-finance' tier listed here before was a second
    // Finance sign-off on the same money, so it is no longer shown.

    // Civil Work DPR's per-assignment Approval Setup — an activity that's
    // Completed and already passed Quality Check, now waiting on whichever
    // levels were configured for it in Work Allocation (ApprovalLevelsJson,
    // dependencyActivityAssignment.js). Status is always reported as the
    // literal 'Pending' here regardless of the row's real DB status — from
    // this inbox's perspective "awaiting this workflow" is all that matters,
    // same as every other module's own Pending filter. RecordId is the
    // RUNG id (not the assignment id) since that's what
    // dependencyActivityAssignment.js's approve/reject routes key on.
    // isVisibleToViewer above (not MODULE_MAP/resolveCurrentLevel) decides
    // who actually sees each row — this query intentionally returns every
    // candidate regardless of viewer.
    if (!module || module === "civilworkdpr-approval") {
      queries.push(`
        SELECT
          'civilworkdpr-approval'                        AS Module,
          'Activity Approval'                            AS ModuleLabel,
          CAST(daa.DependencyMasterActivityId AS NVARCHAR) AS RecordId,
          CONCAT(dm.Alias, ' — ', am.activity_name)      AS Reference,
          daa.UpdatedAt                                  AS RecordDate,
          'Pending'                                      AS Status,
          CAST(NULL AS NVARCHAR)                         AS ContractorName,
          -- Feeds the row list's "Party" column and the review panel's
          -- "Party" field — the engineer(s) actually doing the work reads
          -- far more usefully there than daa.CreatedBy, which for an older
          -- activity is often a migration/backfill script, not a person.
          (
            SELECT STRING_AGG(u.name, ', ') WITHIN GROUP (ORDER BY u.name)
            FROM dbo.DependencyActivityEngineer dae
            JOIN dbo.users u ON u.id = dae.EngineerId
            WHERE dae.AssignmentId = daa.Id
          )                                               AS SupplierName,
          CAST(NULL AS DECIMAL(18,2))                    AS Amount,
          ${withProjectName(NULL_EXTRA_CIVILWORKDPR_APPROVAL, "ep.name")}
          -- Shown in the row where other modules show an amount: an activity
          -- has no amount, its name is what tells rows apart.
          am.activity_name                               AS ActivityName,
          CAST(daa.CreatedBy AS NVARCHAR(255))           AS CreatedBy,
          ''                                              AS ApprovedBy,
          ''                                              AS ApprovedAt,
          ''                                              AS RejectedBy,
          ''                                              AS RejectionNote,
          daa.UpdatedAt                                  AS LastModified
        FROM dbo.DependencyActivityAssignment daa
        JOIN dbo.DependencyMasterActivity dma ON dma.Id = daa.DependencyMasterActivityId
        JOIN dbo.DependencyMaster dm ON dm.Id = dma.DependencyMasterId
        JOIN dbo.ActivityMaster am ON am.id = dma.ActivityId
        LEFT JOIN dbo.enterprise ep ON ep.id = dm.ProjectId AND ep.business_type = 'P'
        WHERE daa.IsCurrent = 1${projectPredicate(projectScope, "dm.ProjectId")}
          AND daa.Status = 'COMPLETED'
          -- No longer requires ApprovalLevelsJson to be configured — a
          -- Completed, QC-passed activity with no approval setup still
          -- needs an explicit approval (handleApproveLevel's no-levels
          -- branch, super_admin only) before it can show Approved, so it
          -- belongs in this inbox too. isVisibleToViewer's own
          -- civilworkdpr-approval check still hides these from anyone but
          -- super_admin when there are no named levels to be on.
          AND (
            SELECT TOP 1 qc.Decision FROM dbo.DependencyActivityQc qc
            WHERE qc.AssignmentId = daa.Id ORDER BY qc.QcAt DESC, qc.Id DESC
          ) = 'APPROVED'
      `);
    }

  return queries;
}

// One request per module, merged here, instead of one 30-way UNION ALL: with the project filters added, SQL Server's
// plan for the combined statement took over a minute, while each module on its own answers in milliseconds.
// One batch on one connection: the ~37 module queries (they take no parameters) used to run in parallel, each
// on its own connection — more than the pool's 30, so every badge refresh held the whole pool and queued the
// rest of the page behind it. Run as one batch they take about the same time, warm.
async function runInboxQueries(pool, queries) {
  const { recordsets } = await pool.request().query(queries.join(";\n"));
  const time = (r) => (r.LastModified ? new Date(r.LastModified).getTime() || 0 : 0);
  return recordsets.flat().sort((x, y) => time(y) - time(x));
}

router.get("/", requirePageRight("approval-inbox", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const queries = buildInboxQueries(req.query.module, req.projectScope);
    if (queries.length === 0) return res.json([]);

    const rows = await runInboxQueries(pool, queries);

    // Every row gets the common person / company / project, then keeps what is special to its own document type.
    const out = await addCreatorNames(pool, await enrichInboxRows(pool, await filterVisibleToViewer(rows, req)));
    // A unit change carries its whole decision in one line (the row's summary, as a journal voucher's does).
    const uc = out.filter((r) => r.Module === "crm-unit-change");
    if (uc.length) {
      const sums = await require("../services/crmEntityCreation").unitChangeSummaries(pool, uc.map((r) => r.RecordId)).catch(() => new Map());
      uc.forEach((r) => { r.JournalVoucherSummary = sums.get(Number(r.RecordId)) || null; });
    }
    res.json(out);
  } catch (err) {
    logger.error({ err, requestId: req.id }, "approval-inbox error");
    res.status(500).json({
      error:
        process.env.NODE_ENV === "development"
          ? err.message
          : "Internal Server Error",
    });
  }
});

// GET /api/approval-inbox/count — lightweight badge count.
// Runs the exact same query + visibility filter as GET / and returns just
// the length — previously a separate raw SQL aggregate that counted every
// Pending row system-wide, which meant the badge (unlike the list once
// filterVisibleToViewer landed there) still showed a count that included
// records the viewer had no part in and couldn't act on.
router.get("/count", async (req, res) => {
  try {
    if (!(await hasAnyPageAction(req, "approval-inbox", ["view"]))) {
      return res.json({ count: 0 });
    }
    const pool = getPool();
    const queries = buildInboxQueries(undefined, req.projectScope);
    if (queries.length === 0) return res.json({ count: 0 });

    const rows = await runInboxQueries(pool, queries);
    const visible = await filterVisibleToViewer(rows, req, { includeProgress: false });
    res.json({ count: visible.length });
  } catch (err) {
    logger.error({ err, requestId: req.id }, "approval-inbox count error");
    res.json({ count: 0 });
  }
});

module.exports = router;
// Exported for testing only — see backend/test/approvalInboxVisibility.test.js.
module.exports.isVisibleToViewer = isVisibleToViewer;
module.exports.isNamedOnLevel = isNamedOnLevel;
module.exports.filterVisibleToViewer = filterVisibleToViewer;

