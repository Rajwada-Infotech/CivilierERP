// backend/services/approvalService.js
// Multi-level approval workflow engine.
// Reads the active workflow for a module, enforces level progression,
// writes to ApprovalAuditLog, and updates the record status.

const { getPool, sql } = require("../db");
const {
  postGRNApproval,
  postExpenseBookingApproval,
  postPaymentApproval,
  postJournalVoucherApproval,
  postFundTransferApproval,
  postDebitNoteApproval,
} = require("./generalLedger");
const { notifyTransition } = require("./approvalNotifications");

// Module slug → general ledger poster, called once a record reaches full
// approval (last workflow level). Modules not listed here don't post to the
// ledger (e.g. material requests/issues have no financial impact).
const GL_POSTERS = {
  "goods-receipt": postGRNApproval,
  grn: postGRNApproval,
  "expense-booking": postExpenseBookingApproval,
  payments: postPaymentApproval,
  "crm-refund-payment": postPaymentApproval,
  "journal-voucher": postJournalVoucherApproval,
  "fund-transfer": postFundTransferApproval,
  "debit-note": postDebitNoteApproval,
};

/**
 * Who acts at every step of every approval, in parallel with the people Approval Setup names: the full-access
 * roles (super_admin, admin, dba — the one list in middleware/role.js). The one rule every approval check uses.
 */
const { approvesEveryStep, normalizeRole } = require("../middleware/role");

// Map module slug → { table, pkCol, statusCol }
const MODULE_MAP = {
  "expense-booking": {
    table: "dbo.ExpenseBooking",
    pk: "Eid",
    status: "EStatus",
  },
  "purchase-orders": {
    table: "dbo.PurchaseOrders",
    pk: "PurchaseOrderID",
    status: "Status",
  },
  "work-orders": { table: "dbo.WorkOrderHeader", pk: "Id", status: "Status" },
  boq: { table: "dbo.BOQ", pk: "BoqID", status: "Status" },
  "work-done": { table: "dbo.WorkDone", pk: "ID", status: "Status" },
  grn: { table: "dbo.GoodsReceiptNotes", pk: "GRNID", status: "Status" },
  "goods-receipt": {
    table: "dbo.GoodsReceiptNotes",
    pk: "GRNID",
    status: "Status",
  },
  payments: { table: "dbo.NewPayment", pk: "PPaymentID", status: "Status" },
  // Same table/pk/status as "payments" — a CRM Refund's payout voucher IS a
  // NewPayment row, just routed through its own single-level workflow (see
  // WORKFLOW_ID_MAP below) instead of the multi-module bundle regular
  // Payments (PO/GRN/Expense-sourced) share. newPayment.js's approve/reject
  // routes pick this module string instead of "payments" when the row's
  // SourceCrmRefundId is set.
  "crm-refund-payment": { table: "dbo.NewPayment", pk: "PPaymentID", status: "Status" },
  "material-requests": {
    table: "dbo.MaterialRequests",
    pk: "MRId",
    status: "Status",
  },
  "material-issues": {
    table: "dbo.MaterialIssues",
    pk: "IssueId",
    status: "Status",
  },
  "material-issue-return": {
    table: "dbo.MaterialIssueReturn",
    pk: "ReturnId",
    status: "Status",
  },
  "sale-orders": {
    table: "dbo.SaleOrders",
    pk: "SaleOrderID",
    status: "Status",
  },
  "vehicle-in-out": {
    table: "dbo.VehicleInOut",
    pk: "VehicleInOutID",
    status: "Status",
  },
  "stock-transfers": {
    table: "dbo.StockTransfers",
    pk: "TransferID",
    status: "Status",
  },
  "journal-voucher": {
    table: "dbo.JournalVoucher",
    pk: "JVID",
    status: "Status",
  },
  "inter-company-transfer": {
    table: "dbo.InterCompanyTransfer",
    pk: "ICTId",
    status: "Status",
  },
  "fund-transfer": {
    table: "dbo.FundTransfer",
    pk: "FTId",
    status: "Status",
  },
  "debit-note": {
    table: "dbo.DebitNote",
    pk: "id",
    status: "Status",
  },
  "crm-applications": { table: "dbo.CrmApplication", pk: "Id", status: "Status" },
  "crm-bookings": { table: "dbo.CrmBooking", pk: "Id", status: "Status" },
  // The "approval" on a CrmAgreement is specifically the senior sign-off gate
  // (SeniorApprovalStatus) — the document's own lifecycle (Draft/Executed/
  // Registered/Cancelled) is a separate column and not part of this workflow.
  "crm-agreements": { table: "dbo.CrmAgreement", pk: "Id", status: "SeniorApprovalStatus" },
  // A second, independent gate on the same table: once both sides' proposed
  // dates match, DateApprovalStatus goes to 'Pending' (set directly by
  // crmWorkflowGuards.js's maybeResolveAgreementDate, not via this engine's
  // own "submit" step — the trigger is a system event, not a user action)
  // and needs its own sign-off before AgreementDate is written.
  // CAVEAT: getApprovedLevelCount() below scopes purely by (TableName,
  // RecordId) — there's no Module column on ApprovalAuditLog — so this
  // gate's level count is NOT isolated from crm-agreements' own Senior
  // Approval history on the same CrmAgreement row. Harmless today because
  // this workflow is single-level (nextLevel >= totalLevels(1) is always
  // true, so any authorized approval fully unlocks it regardless of the
  // exact count) — but if this ever becomes genuinely multi-level, give
  // ApprovalAuditLog a Module column and filter by it first.
  "crm-agreement-date": { table: "dbo.CrmAgreement", pk: "Id", status: "DateApprovalStatus" },
  "crm-brokerage": { table: "dbo.CrmBrokerageMaster", pk: "Id", status: "Status" },
  "crm-cancellations": { table: "dbo.CrmCancellation", pk: "Id", status: "Status" },
  "crm-unit-change": { table: "dbo.CrmPropertyChangeRequest", pk: "Id", status: "Status" },
  "crm-refunds": { table: "dbo.CrmRefund", pk: "Id", status: "Status" },
  "crm-resales": { table: "dbo.CrmUnitResale", pk: "Id", status: "Status" },
  // A new owner after conveyance (migration 562), from their registered sale deed.
  "crm-ownership-changes": { table: "dbo.CrmOwnershipChange", pk: "Id", status: "Status" },
  // Credit notes (migrations 565-567): one raised without a refund, and the
  // cancellation of any credit note — two gates on the same row.
  "crm-credit-notes": { table: "dbo.CrmGstNote", pk: "Id", status: "ApprovalStatus" },
  "crm-credit-note-cancel": { table: "dbo.CrmGstNote", pk: "Id", status: "CancelApprovalStatus" },
  // Waiving a payment milestone (migration 624), and reversing a waiver: two gates on the same row.
  "crm-milestone-waiver": { table: "dbo.CrmMilestoneWaiver", pk: "Id", status: "Status" },
  "crm-milestone-waiver-reversal": { table: "dbo.CrmMilestoneWaiver", pk: "Id", status: "ReversalStatus" },
  // A resale / buy-back's transfer deed (migration 560): the Legal Head's
  // sign-off on its papers, and — a second gate on the same row, same
  // single-level ApprovalAuditLog caveat as crm-agreement-date — the
  // signing date every party accepted. Each submission writes its own
  // Level=0 marker, so a deed sent back for a recheck is reviewed afresh.
  "crm-transfer-deeds": { table: "dbo.CrmTransferDeed", pk: "Id", status: "SeniorApprovalStatus" },
  "crm-transfer-deed-date": { table: "dbo.CrmTransferDeed", pk: "Id", status: "DateApprovalStatus" },
  "crm-noc": { table: "dbo.CrmNoc", pk: "Id", status: "Status" },
  contracts: { table: "dbo.Contract", pk: "ContractId", status: "Status" },
  // Same ApprovalAuditLog caveat as crm-agreement-date above: no Module
  // column, so this shares level-count history with any other gate on
  // CrmSalesDeed — harmless since this is single-level too.
  "crm-sales-deed-director": { table: "dbo.CrmSalesDeed", pk: "Id", status: "DirectorApprovalStatus" },
  // Sale Deed's equivalent of crm-agreements' Senior Approval gate, same
  // table as crm-sales-deed-director above (a different column, same
  // single-level caveat applies). This entry was missing entirely — the
  // ApprovalWorkflows config row for it (module "crm-sales-deed-senior")
  // already existed, but transition()/getApprovalStatus() only ever consult
  // this hardcoded map, so every PUT /:id/approve call 400'd with "Unknown
  // module" and the entire Senior Approval step was unreachable regardless
  // of who tried it.
  "crm-sales-deed-senior": { table: "dbo.CrmSalesDeed", pk: "Id", status: "SeniorApprovalStatus" },
  // Amendments to approved documents (services/docAmendment.js). Applied once fully approved — routes/docAmendments.js.
  "doc-amendment": { table: "dbo.DocAmendment", pk: "Id", status: "Status" },
  // Engineering checks on a BOQ line's units (routes/engChecks.js).
  "eng-check": { table: "dbo.EngCheck", pk: "Id", status: "Status" },
};

const MODULE_DOC_LINKS = {
  "expense-booking": "Expense Booking",
  "purchase-orders": "Purchase Order",
  "work-orders": "Work Order",
  boq: "BOQ",
  "work-done": "Work Done",
  grn: "GRN",
  "goods-receipt": "GRN",
  payments: "Payment",
  "crm-refund-payment": "Payment",
  "journal-voucher": "Journal Voucher",
  "inter-company-transfer": "Inter-Company Transfer",
  "fund-transfer": "Fund Transfer",
  "debit-note": "Debit Note",
};

async function validateApprovalModuleMap(log = console) {
  const pool = getPool();
  const missing = [];
  const tableCheck = await pool.request().query(`
    SELECT CASE WHEN OBJECT_ID(N'dbo.TypeOfDoc', N'U') IS NULL THEN 0 ELSE 1 END AS existsFlag
  `);

  if (!tableCheck.recordset[0]?.existsFlag) {
    log.warn(
      { event: "APPROVAL_MODULE_VALIDATION_SKIPPED", table: "dbo.TypeOfDoc" },
      "Approval module startup validation skipped because TypeOfDoc is missing",
    );
    return missing;
  }

  for (const [module, linkLabel] of Object.entries(MODULE_DOC_LINKS)) {
    const result = await pool
      .request()
      .input("LinkLabel", sql.NVarChar(100), `%${linkLabel}%`).query(`
        SELECT TOP 1 TypeOfDocId
        FROM dbo.TypeOfDoc
        WHERE IsActive = 1
          AND links_to LIKE @LinkLabel
      `);

    if (!result.recordset.length) {
      missing.push({ module, expectedLink: linkLabel });
    }
  }

  if (missing.length > 0) {
    log.warn(
      { event: "APPROVAL_MODULE_DOC_TYPE_MISSING", missing },
      "Approval modules are registered without matching active TypeOfDoc links",
    );
  }

  return missing;
}

// Map route-slug (used by transition()/getWorkflow() callers) → the
// workflowId stored in ApprovalWorkflows.modules JSON array by the
// Approval Setup UI (src/pages/admin/ApprovalSetup.tsx MODULE_OPTIONS)
// and read back by the /api/approval-workflows/trail endpoint.
const WORKFLOW_ID_MAP = {
  "doc-amendment": "DocAmendment",
  "expense-booking": "Expenses",
  "purchase-orders": "PurchaseOrders",
  "work-orders": "WorkOrderHeader",
  boq: "BOQ",
  "work-done": "WorkDone",
  grn: "GRN",
  "goods-receipt": "GRN",
  payments: "NewPayment",
  "crm-refund-payment": "CrmRefundPayment",
  "material-requests": "MaterialRequests",
  "material-issues": "MaterialIssues",
  "material-issue-return": "MaterialIssueReturn",
  "sale-orders": "SaleOrder",
  "vehicle-in-out": "VehicleInOut",
  "stock-transfers": "StockTransfer",
  "journal-voucher": "JournalVoucher",
  "inter-company-transfer": "InterCompanyTransfer",
  "fund-transfer": "FundTransfer",
  contracts: "Contract",
  "eng-check": "EngCheck",
};

/**
 * Fetch the active workflow for a module.
 * Returns null if none configured.
 */
// A workflow changes only when Approval Setup is saved, but every approval check read it from the database
// (~330,000 reads). Kept here for WORKFLOW_TTL_MS, dropped at once when Approval Setup saves
// (invalidateWorkflowCache, routes/approvalWorkflows.js); another server instance sees a change within the TTL.
// Each caller gets its own copy, so nothing a caller does to it can reach the next one.
const WORKFLOW_TTL_MS = 15_000;
const workflowCache = new Map();
function invalidateWorkflowCache() { workflowCache.clear(); }

async function getWorkflow(module) {
  const hit = workflowCache.get(module);
  if (hit && Date.now() - hit.at < WORKFLOW_TTL_MS) return hit.value && structuredClone(hit.value);
  const value = await readWorkflow(module);
  workflowCache.set(module, { value, at: Date.now() });
  return value && structuredClone(value);
}

async function readWorkflow(module) {
  const pool = getPool();
  const workflowId = WORKFLOW_ID_MAP[module] || module;
  const result = await pool
    .request()
    .input("WorkflowId", sql.NVarChar(100), workflowId).query(`
      SELECT Id, modules, LevelsData AS LevelsJson
      FROM dbo.ApprovalWorkflows
      WHERE active = 1
      ORDER BY CreatedAt DESC
    `);
  const rows = result.recordset || [];
  const row = rows.find((r) => {
    if (!Object.prototype.hasOwnProperty.call(r, "modules")) return true;
    try {
      const mods = typeof r.modules === "string" ? JSON.parse(r.modules) : r.modules;
      return Array.isArray(mods) && mods.includes(workflowId);
    } catch {
      return false;
    }
  });
  if (!row) return null;

  let levels = [];
  try {
    levels = row.LevelsJson ? JSON.parse(row.LevelsJson) : [];
  } catch {
    levels = [];
  }
  const levelDefs = Array.isArray(levels) ? levels : [];
  return {
    Id: row.Id,
    Levels: levelDefs.length || Number(levels) || 1,
    // Per-level definitions, e.g. [{ id, label, roles?: string[], userIds?: number[] }].
    // Both fields are optional per level — a level with neither is treated as
    // open to anyone who already passed the module's coarse role gate above.
    // This lets modules like CRM Agreements start with a single super_admin-only
    // level and grow into a real named hierarchy purely via data (Approval
    // Setup UI), with no code change needed to add levels or name approvers.
    LevelDefs: levelDefs,
  };
}

/**
 * Fetch the current status of a record.
 */
async function getRecordStatus(
  module,
  id,
  executor = null,
  { lock = false } = {},
) {
  const map = MODULE_MAP[module];
  if (!map) throw new Error(`Unknown module: ${module}`);

  const exec = executor || getPool();
  // UPDLOCK + HOLDLOCK: when called inside the transition() transaction this
  // takes an update lock on the record row and holds it until commit, so two
  // concurrent approve/submit calls on the same record serialize instead of
  // both reading "Pending" and both proceeding (double-approve / double-post).
  const lockHint = lock ? "WITH (UPDLOCK, HOLDLOCK)" : "";
  const result = await exec
    .request()
    .input("Id", sql.Int, id)
    .query(
      `SELECT ${map.status} AS status FROM ${map.table} ${lockHint} WHERE ${map.pk} = @Id`,
    );

  const row = result.recordset[0];
  if (!row) throw new Error(`Record ${id} not found in ${module}`);
  return row.status;
}

/**
 * Update record status.
 */
async function setRecordStatus(module, id, newStatus, pool) {
  const map = MODULE_MAP[module];
  const p = pool ?? getPool();
  await p
    .request()
    .input("Id", sql.Int, id)
    .input("Status", sql.NVarChar(50), newStatus)
    .query(
      `UPDATE ${map.table} SET ${map.status} = @Status WHERE ${map.pk} = @Id`,
    );
}

/**
 * Write an audit log entry.
 */
async function writeAuditLog(
  tableName,
  recordId,
  level,
  role,
  approverEmail,
  actionStatus,
  note,
  executor = null,
  userId = null,
) {
  const exec = executor || getPool();
  await exec
    .request()
    .input("TableName", sql.NVarChar(100), tableName)
    .input("RecordId", sql.Int, recordId)
    .input("Level", sql.Int, level)
    .input("Role", sql.NVarChar(100), role || null)
    .input("ApproverEmail", sql.NVarChar(200), approverEmail || null)
    .input("ActionStatus", sql.NVarChar(50), actionStatus)
    .input("Note", sql.NVarChar(500), note || null)
    .input("UserId", sql.Int, userId ?? null).query(`
      INSERT INTO dbo.ApprovalAuditLog
        (TableName, RecordId, Level, Role, ApproverEmail, ActionStatus, Note, ActionAt, UserId)
      VALUES
        (@TableName, @RecordId, @Level, @Role, @ApproverEmail, @ActionStatus, @Note, SYSDATETIME(), @UserId)
    `);
}

/**
 * Fetch how many levels have been approved so far for a record.
 * NOTE: for a level whose mode is "all", this can return a level as soon as
 * ONE of its required approvers has acted — it's a simple MAX(Level), not
 * mode-aware. Fine for its current use (an advisory "are we near the final
 * level" pre-check in saleOrders.js); transition()'s own approve logic
 * uses the mode-aware resolveCurrentLevel() below instead, never this.
 */
async function getApprovedLevelCount(tableName, recordId, executor = null) {
  const exec = executor || getPool();
  const result = await exec
    .request()
    .input("TableName", sql.NVarChar(100), tableName)
    .input("RecordId", sql.Int, recordId).query(`
      SELECT MAX(Level) AS maxApprovedLevel
      FROM dbo.ApprovalAuditLog
      WHERE TableName = @TableName AND RecordId = @RecordId AND ActionStatus = 'Approved'
    `);
  return result.recordset[0]?.maxApprovedLevel ?? 0;
}

/**
 * Every level-satisfaction check below is scoped to the CURRENT submission
 * cycle only — rows at or after the most recent Level=0 'Pending' marker for
 * this record. Without this, resubmitting a Rejected document (edit → save →
 * re-submit) would have old approvals from BEFORE the rejection still count:
 * a document rejected at level 2 after level 1 was already approved would,
 * on resubmission, skip straight back to level 2 instead of genuinely
 * restarting at level 1 — the edited version was never re-reviewed by level
 * 1's approvers at all. transition()'s "Pending" branch always writes a
 * fresh Level=0 marker on every Draft/Rejected → Pending submit, so this
 * cutoff exists for every record that's ever gone through this engine; a
 * record with no marker at all (pre-dates it) falls back to no cutoff so
 * old history still counts, matching prior behavior.
 */
function currentCycleCutoffSql(tableName, recordId) {
  return `ISNULL((
    SELECT MAX(ActionAt) FROM dbo.ApprovalAuditLog
    WHERE TableName = @TableName AND RecordId = @RecordId AND Level = 0 AND ActionStatus = 'Pending'
  ), '1900-01-01')`;
}

/**
 * Whether a single level is fully satisfied, given its mode:
 *  - "all": every userId in levelDef.userIds has its own distinct Approved
 *    entry at this level. Requires at least one userId to mean anything —
 *    a level with no assigned people can't collect per-person approvals,
 *    so it falls back to "any" (matches pre-existing behavior for such
 *    role-only levels).
 *  - anything else (undefined, "any"): today's original behavior — a
 *    single Approved entry at this level is enough.
 */
/**
 * Whether a specific user has already recorded an approval for this level
 * in the current cycle. Prevents the same user signing off twice on an
 * "everyone must approve" level.
 */
async function hasUserApprovedLevel(tableName, recordId, level, userId, executor = null) {
  const exec = executor || getPool();
  const cutoff = currentCycleCutoffSql(tableName, recordId);
  const result = await exec
    .request()
    .input("TableName", sql.NVarChar(100), tableName)
    .input("RecordId", sql.Int, recordId)
    .input("Level", sql.Int, level)
    .input("UserId", sql.Int, userId).query(`
      SELECT TOP 1 1 AS found FROM dbo.ApprovalAuditLog
      WHERE TableName = @TableName AND RecordId = @RecordId AND Level = @Level
        AND ActionStatus = 'Approved' AND UserId = @UserId
        AND ActionAt >= ${cutoff}
    `);
  return result.recordset.length > 0;
}

// This cycle's approvals of one record (Level >= 1), in one read — the level checks below work on these rows.
async function cycleApprovals(tableName, recordId, executor = null) {
  const exec = executor || getPool();
  const cutoff = currentCycleCutoffSql(tableName, recordId);
  const result = await exec
    .request()
    .input("TableName", sql.NVarChar(100), tableName)
    .input("RecordId", sql.Int, recordId).query(`
      SELECT Level, UserId, Role FROM dbo.ApprovalAuditLog
      WHERE TableName = @TableName AND RecordId = @RecordId AND Level >= 1 AND ActionStatus = 'Approved'
        AND ActionAt >= ${cutoff}
    `);
  return result.recordset;
}

// Whether one level is satisfied, from this cycle's approval rows (see the mode rules above).
function levelSatisfiedBy(rows, level, levelDef) {
  const atLevel = rows.filter((r) => Number(r.Level) === Number(level));
  if (levelDef?.mode === "all" && Array.isArray(levelDef.userIds) && levelDef.userIds.length > 0) {
    // A full-access role's parallel sign-off immediately satisfies any multi-user level
    if (atLevel.some((r) => approvesEveryStep(r.Role))) return true;
    const approvedUserIds = new Set(atLevel.filter((r) => r.UserId != null).map((r) => r.UserId));
    return levelDef.userIds.every((uid) => approvedUserIds.has(uid));
  }
  return atLevel.length > 0;
}

async function isLevelSatisfied(tableName, recordId, level, levelDef, executor = null) {
  return levelSatisfiedBy(await cycleApprovals(tableName, recordId, executor), level, levelDef);
}

/**
 * Walk levels in order from 1 and return the first one not yet satisfied —
 * the level the next approval action should apply to. Returns
 * totalLevels + 1 once every level is satisfied. This is what makes a
 * "everyone must approve" level actually wait for every assigned person
 * instead of completing on the first approval, the way getApprovedLevelCount
 * alone would.
 */
async function resolveCurrentLevel(tableName, recordId, totalLevels, levelDefs, executor = null, opts = {}) {
  // Use pre-fetched batch audit rows when supplied (e.g. Approval Inbox batch pass)
  // to avoid N+1 per-row SQL round-trips; otherwise query this record's cycle.
  const rows =
    totalLevels > 0
      ? Array.isArray(opts?.prefetchedRows)
        ? opts.prefetchedRows
        : await cycleApprovals(tableName, recordId, executor)
      : [];
  for (let level = 1; level <= totalLevels; level++) {
    if (!levelSatisfiedBy(rows, level, levelDefs[level - 1])) return level;
  }
  // Every level reads as approved. For a record that is still Pending this
  // means it was amended after approval: the edit routes flip Status back to
  // Pending directly (no transition()), so no Level=0 'Pending' cycle marker
  // was written and the OLD cycle's approvals still count. Start a fresh cycle
  // now so the amended document restarts at level 1 and can actually be
  // approved or rejected, in every module, instead of erroring "already
  // completed every approval level". Only when the caller says which module.
  if (opts.module && totalLevels > 0) {
    let status = null;
    try {
      status = await getRecordStatus(opts.module, recordId, executor);
    } catch (_) { /* unknown module / row: leave as-is */ }
    if (status === "Pending") {
      await writeAuditLog(
        tableName, recordId, 0, opts.role || null, opts.email || null,
        "Pending", "Amended after approval — sent back for approval", executor, opts.userId ?? null,
      );
      return 1;
    }
  }
  return totalLevels + 1;
}

/**
 * Guard: prevent editing records that are Pending or fully Approved.
 *
 * @param {string} module
 * @param {number} id
 * @param {{ allowPostApproval?: boolean }} [opts] - When true, the Approved
 *   block is skipped (caller has verified a "post-approval" right for this
 *   page — see userHasEffectivePageRight in middleware/permissions.js). The
 *   Pending block always applies regardless — a document mid-approval must
 *   still be rejected first, that's a workflow decision, not a raw edit
 *   permission.
 */
async function guardEdit(module, id, { allowPostApproval = false } = {}) {
  const status = await getRecordStatus(module, parseInt(id, 10));
  if (status === "Pending") {
    throw new Error(
      "Cannot edit a record that is pending approval. Reject it first.",
    );
  }
  if (status === "Approved" && !allowPostApproval) {
    throw new Error("Cannot edit an approved record without the post-approval right on it. Ask your admin to turn it on in Post-approval rights.");
  }
}

/**
 * Edit guard for modules that allow editing a document at ANY stage (Journal Voucher,
 * Fund Transfer): Draft/Rejected as always, Approved with the post-approval right (the
 * edit reverses its posting and sends it back for approval), and — unlike guardEdit() —
 * Pending too, which simply stays Pending. Returns the status the record was in.
 */
async function guardEditAnyStage(module, id, { allowPostApproval = false } = {}) {
  const status = await getRecordStatus(module, parseInt(id, 10));
  if (status === "Approved" && !allowPostApproval) {
    throw new Error("Cannot edit an approved record without the post-approval right on it. Ask your admin to turn it on in Post-approval rights.");
  }
  return status;
}

/**
 * Start a fresh approval cycle for a record that is (still) Pending after an edit: a
 * Level=0 'Pending' marker makes every earlier level's sign-off stop counting, so the
 * edited document is reviewed from level 1 rather than riding on approvals given to the
 * old numbers. (Approved → Pending edits get this automatically from resolveCurrentLevel.)
 */
async function restartApprovalCycle(module, id, userEmail, userRole, note, executor = null, userId = null) {
  const map = MODULE_MAP[module];
  if (!map) throw new Error(`Unknown module: ${module}`);
  const tableName = map.table.replace("dbo.", "");
  await writeAuditLog(
    tableName, parseInt(id, 10), 0, userRole || null, userEmail || null,
    "Pending", note || "Edited while pending — approval restarted", executor, userId,
  );
}

/**
 * Transition a record to a new status.
 * Handles multi-level workflows:
 *  - Draft → Pending   (submit)
 *  - Pending → Approved or Rejected  (per workflow level)
 *
 * @param {string} module
 * @param {number} id
 * @param {string} targetStatus  "Pending" | "Approved" | "Rejected"
 * @param {string} userEmail
 * @param {string} userRole
 * @param {string|null} note
 */
/**
 * Record the outcome of a GL posting attempt into dbo.GLPostingLog so that
 * approved-but-unposted documents are findable (see migration 154). Best
 * effort: never allowed to break the approval flow, but a skip/failure is
 * always surfaced on the console as well. Degrades gracefully if the log
 * table doesn't exist yet (older DB / test env).
 */
async function recordGLPosting(module, recordId, outcome, approverEmail) {
  let status;
  let reason;
  if (!outcome) {
    status = "skipped";
    reason = "poster returned no outcome";
  } else if (outcome.failed) {
    status = "failed";
    reason = outcome.reason;
  } else if (outcome.none) {
    status = "none";
    reason = outcome.reason;
  } else if (outcome.posted) {
    status = "posted";
    reason = outcome.reason || null;
  } else {
    status = "skipped";
    reason = outcome.reason || "unknown";
  }

  if (status === "skipped" || status === "failed") {
    console.error(
      `[generalLedger] ${status} for ${module} #${recordId}: ${reason}`,
    );
  }

  try {
    const pool = getPool();
    await pool
      .request()
      .input("Module", sql.NVarChar(50), module)
      .input("RecordId", sql.Int, recordId)
      .input("Outcome", sql.NVarChar(20), status)
      .input(
        "Reason",
        sql.NVarChar(500),
        reason ? String(reason).slice(0, 500) : null,
      )
      .input("ApproverEmail", sql.NVarChar(200), approverEmail || null).query(`
        INSERT INTO dbo.GLPostingLog (Module, RecordId, Outcome, Reason, ApproverEmail)
        VALUES (@Module, @RecordId, @Outcome, @Reason, @ApproverEmail)
      `);
  } catch (logErr) {
    console.error(
      "[generalLedger] could not record posting outcome for",
      `${module} #${recordId}:`,
      logErr.message,
    );
  }
}

async function transition(
  module,
  id,
  targetStatus,
  userEmail,
  userRole,
  note = null,
  userId = null,
  beforeApprove = null,
  onFullyApproved = null,
  beforeSubmit = null,
  onRejected = null,
  beforeLock = null,
) {
  const map = MODULE_MAP[module];
  if (!map) throw new Error(`Unknown module: ${module}`);

  const tableName = map.table.replace("dbo.", "");

  // ── Authorisation gate (cheap check before opening a transaction) ─────────
  const isApproveOrReject =
    targetStatus === "Approved" || targetStatus === "Rejected";
  if (isApproveOrReject) {
    const workflow = await getWorkflow(module);
    if (!workflow?.LevelDefs?.length) {
      // "not authorized" is kept in every refusal: routes map it to a 403.
      const noWf = new Error("You are not authorized: no approval rule is set up for this in Approval Setup yet — ask an admin to add one.");
      noWf.status = 403;
      throw noWf;
    }
    const totalLevels = workflow.Levels || workflow.LevelDefs.length;
    const currentLevel = await resolveCurrentLevel(tableName, id, totalLevels, workflow.LevelDefs, null, { module, role: userRole, email: userEmail, userId });
    const levelDef = workflow.LevelDefs[currentLevel - 1];
    if (levelDef && !userMatchesLevel(levelDef, userRole, userId)) {
      const authErr = new Error(
        `You are not authorized to approve step ${currentLevel}${levelDef.label ? ` (${levelDef.label})` : ""} — Approval Setup doesn't name your role or you.`,
      );
      authErr.status = 403;
      throw authErr;
    }
    // Whoever raised a request may approve it too — no maker-checker rule.
  }

  // ── Status change + audit write happen atomically under a row lock ────────
  // Reading status, validating the transition, updating status, and writing
  // the audit entry must be one unit: otherwise two concurrent approvers both
  // see "Pending" and both proceed (double-approve, double GL post). The row
  // lock (UPDLOCK/HOLDLOCK in getRecordStatus) serialises them.
  const pool = getPool();
  const tx = new sql.Transaction(pool);
  let result;
  let fullyApproved = false;
  await tx.begin();
  try {
    // A caller may need a parent/entity lock before this service locks its
    // approval row (for example, booking lifecycle before Agreement review).
    if (beforeLock) await beforeLock(tx);
    const currentStatus = await getRecordStatus(module, id, tx, { lock: true });

    if (targetStatus === "Pending") {
      if (!["Draft", "Rejected"].includes(currentStatus)) {
        throw new Error(`Cannot submit from status "${currentStatus}"`);
      }
      // Modules with submission prerequisites can recheck them under the same
      // row lock that changes Draft/Rejected to Pending.
      if (beforeSubmit) await beforeSubmit(tx);
      await setRecordStatus(module, id, "Pending", tx);
      await writeAuditLog(
        tableName,
        id,
        0,
        userRole,
        userEmail,
        "Pending",
        note,
        tx,
      );
      result = { newStatus: "Pending" };
    } else if (targetStatus === "Rejected" && currentStatus === "Rejected") {
      // Let callers safely retry post-rejection cleanup (for example,
      // releasing a CRM credit reservation linked to a rejected Fund
      // Transfer) without appending another approval audit event.
      result = { newStatus: "Rejected", alreadyRejected: true };
    } else if (targetStatus === "Rejected") {
      if (currentStatus !== "Pending") {
        throw new Error(`Cannot reject from status "${currentStatus}"`);
      }
      // Log the rejection at the level it actually happened, not a fixed 0 —
      // this is what lets a badge like ApprovalStatusChain show "who
      // rejected, at which step" without any changes on its side: it
      // already reads per-level ActionStatus, it just never received a
      // Rejected row at a real level before this.
      const workflow = await getWorkflow(module);
      const totalLevels = workflow?.Levels ?? 1;
      const levelDefs = workflow?.LevelDefs ?? [];
      const rejectedAtLevel = await resolveCurrentLevel(tableName, id, totalLevels, levelDefs, tx, { module, role: userRole, email: userEmail, userId });
      await setRecordStatus(module, id, "Rejected", tx);
      await writeAuditLog(
        tableName,
        id,
        rejectedAtLevel > totalLevels ? 0 : rejectedAtLevel,
        userRole,
        userEmail,
        "Rejected",
        note,
        tx,
        userId,
      );
      if (onRejected) await onRejected(tx);
      result = { newStatus: "Rejected", level: rejectedAtLevel > totalLevels ? null : rejectedAtLevel };
    } else if (targetStatus === "Approved") {
      if (currentStatus !== "Pending") {
        throw new Error(`Cannot approve from status "${currentStatus}"`);
      }
      // Callers with state-dependent approval gates can perform their final
      // validation while this transaction holds the record's update lock.
      // This closes the read-then-approve race with concurrent edits.
      if (beforeApprove) await beforeApprove(tx);
      const workflow = await getWorkflow(module);
      const totalLevels = workflow?.Levels ?? 1;
      const levelDefs = workflow?.LevelDefs ?? [];
      // Mode-aware: an "everyone must approve" level stays the current level
      // across multiple approvals until every assigned person has acted —
      // unlike the old approvedSoFar+1, which advanced past a level the
      // instant any single approval landed on it.
      const nextLevel = await resolveCurrentLevel(tableName, id, totalLevels, levelDefs, tx, { module, role: userRole, email: userEmail, userId });
      if (nextLevel > totalLevels) {
        throw new Error("This record has already completed every approval level.");
      }

      // -- Per-level gate --
      // The coarse role check above only confirms the user is *some* kind of
      // approver for this module. If this specific level names roles and/or
      // specific users, narrow to that -- this is what lets a workflow grow
      // into a real hierarchy (different approver per level) purely by
      // editing ApprovalWorkflows.LevelsData, with no code change.
      // A level with neither `roles` nor `userIds` set falls through to the
      // module-wide coarse check only (today's existing behaviour), so this
      // is fully backward compatible with workflows that don't use it yet.
      const levelDef = levelDefs[nextLevel - 1];
      if (levelDef) {
        // Re-checked under the lock: the level may have moved since the gate.
        // Same single rule — the level names the user's role or the user.
        if (!userMatchesLevel(levelDef, userRole, userId)) {
          const levelErr = new Error(
            `You are not authorized to approve level ${nextLevel}${levelDef.label ? ` (${levelDef.label})` : ""} of this workflow.`,
          );
          levelErr.status = 403;
          throw levelErr;
        }
        // On an "everyone must approve" level, one person can't satisfy the
        // requirement twice — without this, the same director re-approving
        // would look like a second, distinct sign-off.
        if (levelDef.mode === "all" && userId != null) {
          const alreadyApproved = await hasUserApprovedLevel(tableName, id, nextLevel, userId, tx);
          if (alreadyApproved) {
            const dupErr = new Error("You have already approved this step.");
            dupErr.status = 409;
            throw dupErr;
          }
        }
      }

      await writeAuditLog(
        tableName,
        id,
        nextLevel,
        userRole,
        userEmail,
        "Approved",
        note,
        tx,
        userId,
      );

      // Re-check: on an "everyone must approve" level, this single approval
      // may not be enough yet — stay Pending at the SAME level until every
      // assigned person has signed off.
      const levelNowSatisfied = await isLevelSatisfied(tableName, id, nextLevel, levelDef, tx);
      if (!levelNowSatisfied) {
        result = {
          newStatus: "Pending",
          level: nextLevel,
          totalLevels,
          waitingOnLevel: true,
        };
      } else if (nextLevel >= totalLevels) {
        await setRecordStatus(module, id, "Approved", tx);
        // What the last approval does, in the same transaction: both happen or neither does.
        if (onFullyApproved) await onFullyApproved(tx);
        fullyApproved = true;
        result = { newStatus: "Approved", level: nextLevel, totalLevels };
      } else {
        result = {
          newStatus: "Pending",
          level: nextLevel,
          totalLevels,
          remainingLevels: totalLevels - nextLevel,
        };
      }
    } else {
      throw new Error(`Unknown target status: ${targetStatus}`);
    }

    await tx.commit();
  } catch (err) {
    try {
      await tx.rollback();
    } catch {
      /* rollback best-effort — original error is what propagates */
    }
    // UQ_CrmBooking_UnitId_Approved (migration 389) is the DB-level backstop
    // for two Pending bookings on the same Unit both reaching Approved —
    // the same race crmHoldService.placeHold() already guards for holds.
    // Translate the raw constraint violation into the same clean, expected
    // message a caller would get from the hold path, instead of a bare SQL
    // "Cannot insert duplicate key" surfacing to the approver.
    if (module === "crm-bookings" && /UQ_CrmBooking_UnitId_Approved/i.test(err.message || "")) {
      const conflictErr = new Error("This unit was just approved on another booking — refresh and re-check availability.");
      conflictErr.status = 409;
      throw conflictErr;
    }
    throw err;
  }

  // ── Ledger posting — intentionally AFTER the status commit ────────────────
  // Posting must never block or roll back the approval (postVoucher has its
  // own transaction). But unlike before, every attempt is now recorded in
  // dbo.GLPostingLog, so a document that ends up Approved without a matching
  // ledger entry is discoverable instead of silently lost.
  if (fullyApproved) {
    const poster = GL_POSTERS[module];
    if (!poster) {
      await recordGLPosting(
        module,
        id,
        { none: true, reason: "no GL poster for module" },
        userEmail,
      );
    } else {
      try {
        const outcome = await poster(getPool(), id, userEmail);
        await recordGLPosting(module, id, outcome, userEmail);
      } catch (glErr) {
        await recordGLPosting(
          module,
          id,
          { failed: true, reason: glErr.message },
          userEmail,
        );
      }
    }
  }

  // Phone pushes ("Approval needed" / "Approved" / "Rejected"). After the commit
  // and strictly best-effort: it never delays or fails the approval itself.
  if (process.env.NODE_ENV !== "test" && !result?.alreadyRejected) {
    void (async () => {
      try {
        const wf = await getWorkflow(module);
        await notifyTransition({
          module,
          tableName,
          id,
          targetStatus,
          result,
          actorUserId: userId,
          levelDefs: wf?.LevelDefs ?? [],
          defaultRoles: [],
        });
      } catch {
        /* notifyTransition already logs; nothing may escape here */
      }
    })();
  }

  return result;
}

/**
 * Approver matching:
 * - The full-access roles (approvesEveryStep) can approve ANY level/approval across all modules in parallel.
 * - Otherwise, a workflow level admits a user when it names their role or names them.
 */
function canonicalWorkflowRole(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return normalizeRole(s).replace(/[\s-]+/g, "_");
}

function userMatchesLevel(levelDef, userRole, userId) {
  if (approvesEveryStep(userRole)) return true;
  const role = canonicalWorkflowRole(userRole);
  const roles = Array.isArray(levelDef?.roles)
    ? levelDef.roles.map((r) => canonicalWorkflowRole(r)).filter(Boolean)
    : [];
  const ids = Array.isArray(levelDef?.userIds) ? levelDef.userIds.map(Number) : [];
  return (role !== "" && roles.includes(role)) || (userId != null && ids.includes(Number(userId)));
}

/**
 * Single-step gates that don't run the full Pending -> Approved cycle
 * (Registry Complete, Mutation Approve, Booking Amendment, Received Payment,
 * Money Receipt, refund finance, the lock overrides...): may this user act?
 * The full-access roles can approve in parallel; otherwise decided by level 1 in Approval Setup.
 */
async function isApproverFor(module, userId, userRole) {
  if (approvesEveryStep(userRole)) return true;
  const workflow = await getWorkflow(module);
  const levelDef = workflow?.LevelDefs?.[0];
  return !!levelDef && userMatchesLevel(levelDef, userRole, userId);
}

/**
 * May this user approve/reject THIS record right now?
 * The full-access roles can approve in parallel whenever the record is actionable (Pending).
 */
async function canUserAct(module, recordId, userRole, userId) {
  if (approvesEveryStep(userRole)) {
    const map = MODULE_MAP[module];
    if (map && recordId != null && recordId !== "") {
      const status = await getRecordStatus(module, Number(recordId)).catch(() => null);
      if (status && status !== "Pending") return false;
    }
    return true;
  }
  const map = MODULE_MAP[module];
  if (!map) return isApproverFor(module, userId, userRole);
  const workflow = await getWorkflow(module);
  if (!workflow?.LevelDefs?.length) return false;
  // No record given: is the user named on any step of this module at all?
  if (recordId == null || recordId === "") {
    return workflow.LevelDefs.some((l) => userMatchesLevel(l, userRole, userId));
  }
  const totalLevels = workflow.Levels || workflow.LevelDefs.length;
  const level = await resolveCurrentLevel(map.table.replace("dbo.", ""), Number(recordId), totalLevels, workflow.LevelDefs);
  const levelDef = workflow.LevelDefs[level - 1];
  return !!levelDef && userMatchesLevel(levelDef, userRole, userId);
}

/**
 * Received Payment's approval steps for one receipt, all from Approval Setup:
 *  - a customer's payment on a CRM booking follows "crm-customer-payment" when that approval has steps
 *    (for example Finance, then Directors): every step in turn, and only the last one approves the payment;
 *  - every other receipt, and a CRM one while "crm-customer-payment" is not set up, follows "received-payment":
 *    its first step approves it outright, as it always has.
 * Returns where the receipt stands: { status, workflowKey, defs, total, level, levelDef } (level = the step that
 * acts next). The steps taken are kept in ApprovalAuditLog under table "ReceivedPayment", in the same per-cycle
 * way as every other module. `restart` (the approve route only): a Pending receipt whose steps all read as done was
 * changed after approval, so its approval starts again from step 1.
 */
const RP_TABLE = "ReceivedPayment";
const CRM_PAYMENT_WORKFLOW = "crm-customer-payment";
async function receivedPaymentStep(recordId, executor = null, { restart = false } = {}) {
  const exec = executor || getPool();
  const rp = (await exec.request().input("id", sql.Int, recordId)
    .query("SELECT RPStatus, CrmBookingId FROM dbo.ReceivedPayment WHERE RPPaymentID = @id")).recordset[0];
  if (!rp) return null;
  const crmFlow = rp.CrmBookingId != null ? await getWorkflow(CRM_PAYMENT_WORKFLOW) : null;
  if (crmFlow?.LevelDefs?.length) {
    const defs = crmFlow.LevelDefs;
    const total = defs.length;
    let level = await resolveCurrentLevel(RP_TABLE, recordId, total, defs, executor);
    if (level > total && rp.RPStatus === "Pending") {
      if (restart) await writeAuditLog(RP_TABLE, recordId, 0, null, null, "Pending", "Changed after approval — approval starts again", executor);
      level = 1;
    }
    return { status: rp.RPStatus, workflowKey: CRM_PAYMENT_WORKFLOW, defs, total, level, levelDef: defs[level - 1] || null };
  }
  const defs = (await getWorkflow("received-payment"))?.LevelDefs || [];
  return { status: rp.RPStatus, workflowKey: "received-payment", defs: defs.slice(0, 1), total: defs.length ? 1 : 0, level: 1, levelDef: defs[0] || null };
}

/** Is this user an approver of received payments at all — named on any step of either approval (or full access)? */
async function isReceivedPaymentApprover(userRole, userId) {
  for (const key of ["received-payment", CRM_PAYMENT_WORKFLOW]) {
    if ((await getWorkflow(key))?.LevelDefs?.some((l) => userMatchesLevel(l, userRole, userId))) return true;
  }
  return approvesEveryStep(userRole);
}

/** A Received Payment was changed while waiting: steps already given no longer count (Finance checks it again). */
const restartReceivedPaymentSteps = (recordId, role, email, userId, executor = null) =>
  writeAuditLog(RP_TABLE, recordId, 0, role || null, email || null, "Pending", "Changed — approval starts again", executor, userId ?? null);

const canPerformCrmGatedAction = (module, userId, userRole) => isApproverFor(module, userId, userRole);

/** The active users one step of an Approval Setup workflow names: its named people and everyone in its roles. */
async function usersNamedInStep(pool, module, stepIndex = 0) {
  const step = (await getWorkflow(module))?.LevelDefs?.[stepIndex];
  const ids = new Set((step?.userIds || []).map(Number).filter(Boolean));
  const roles = (step?.roles || []).map((r) => String(r).toLowerCase());
  if (roles.length) {
    const req0 = pool.request();
    const names = roles.map((r, i) => { req0.input(`r${i}`, sql.NVarChar(100), r); return `@r${i}`; });
    (await req0.query(`SELECT u.id FROM dbo.Users u JOIN dbo.Role r ON r.RId = u.RoleId
      WHERE LOWER(r.RName) IN (${names.join(", ")}) AND u.discontinue = 0`)).recordset.forEach((u) => ids.add(u.id));
  }
  return ids;
}
const canApproveBookingAmendment = (userId, userRole) => isApproverFor("crm-booking-amendment", userId, userRole);

module.exports = {
  transition,
  guardEdit,
  guardEditAnyStage,
  restartApprovalCycle,
  invalidateWorkflowCache,
  levelSatisfiedBy,
  getWorkflow,
  getApprovedLevelCount,
  getRecordStatus,
  validateApprovalModuleMap,
  recordGLPosting,
  writeAuditLog,
  canApproveBookingAmendment,
  approvesEveryStep,
  userMatchesLevel,
  isApproverFor,
  canUserAct,
  receivedPaymentStep,
  isReceivedPaymentApprover,
  restartReceivedPaymentSteps,
  RP_TABLE,
  canPerformCrmGatedAction,
  usersNamedInStep,
  // Canonical module → {table, pk, status} / GL poster maps — the single
  // source of truth for what each module's identity/status column is.
  MODULE_MAP,
  GL_POSTERS,
  // Exported for approvalInbox.js's per-record visibility filter — it needs
  // the exact same "which level, who's allowed" resolution transition()
  // itself uses, not a second, potentially drifting reimplementation.
  WORKFLOW_ID_MAP,
  resolveCurrentLevel,
  isLevelSatisfied,
  hasUserApprovedLevel,
};
