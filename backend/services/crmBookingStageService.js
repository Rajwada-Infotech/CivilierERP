// backend/services/crmBookingStageService.js
//
// The Booking stage machine for the new two-level approval workflow.
//
//   Stage 'Review'                 -> staff data-entry review (confirm
//                                     unit/plan boxes + booking amount
//                                     payment) then Submit for Approval.
//   Stage 'MarketingHeadApproval'  -> marketing_head / admin / super_admin
//   Stage 'DirectorApproval'       -> director / admin / super_admin
//   Stage 'Confirmed'              -> Status becomes 'Approved'; the
//                                     existing downstream flow (Welcome
//                                     Call, Bank Details, Agreement,
//                                     Payments) proceeds exactly as before.
//
// Every transition is logged to dbo.CrmBookingStageLog for a full audit
// trail. A reject at ANY stage is never terminal: it bounces the booking
// back exactly one stage (Director -> Marketing Head, Marketing Head ->
// Review) with a MANDATORY remark. The remark is stored on the booking
// (StageRemarks + RejectedFromStage/By/At) so the page at the bounced-to
// stage can show it highlighted. The booking can only ever be terminally
// cancelled through the real Cancellation Request flow / SLA expiry —
// never through this reject.
//
// The two approval levels are driven by dbo.ApprovalWorkflows
// (module 'crm-bookings', seeded by migration 308, editable from
// Admin > Approval Setup). approvalService.transition() already enforces
// per-level role/user gates from that table's LevelsData — we only orchestrate
// the stage field + log + remarks here and let that engine stamp the audit
// trail in ApprovalAuditLog exactly like every other approve in the app.
const { sql } = require("../db");
const { transition: approvalTransition } = require("./approvalService");
const { ensureChecklistRows } = require("./crmApplicationChecklist");
const { ensurePortalUser } = require("./crmPortalProvision");

const STAGE_REVIEW = "Review";
const STAGE_MARKETING = "MarketingHeadApproval";
const STAGE_DIRECTOR = "DirectorApproval";
const STAGE_CONFIRMED = "Confirmed";

const WORKFLOW_STAGES = [STAGE_REVIEW, STAGE_MARKETING, STAGE_DIRECTOR, STAGE_CONFIRMED];

// Who may act at each stage comes only from Approval Setup: the
// "crm-bookings" workflow's Level 1 is Marketing Head, Level 2 is Director,
// and a user may act at a stage when that level names their role or them.
const STAGE_LEVEL = { MarketingHeadApproval: 1, DirectorApproval: 2 };
// The booking flow has two approval stages, so Approval Setup must define
// at least that many levels (a structural need of this flow, not a setting).
const MIN_APPROVAL_LEVELS = Object.keys(STAGE_LEVEL).length;

// Human labels for UI badges / banners / logs.
const STAGE_LABELS = {
  [STAGE_REVIEW]: "Review",
  [STAGE_MARKETING]: "Marketing Head Approval",
  [STAGE_DIRECTOR]: "Director Approval",
  [STAGE_CONFIRMED]: "Confirmed",
};

function stageLabel(stage) {
  return STAGE_LABELS[stage] || stage || "—";
}

// Stage ordering for the "bounce back exactly one stage" logic.
const STAGE_ORDER = {};
WORKFLOW_STAGES.forEach((s, i) => { STAGE_ORDER[s] = i; });

function assertValidStage(stage) {
  if (!STAGE_ORDER.hasOwnProperty(stage)) {
    const e = new Error(`Unknown workflow stage: ${stage}`);
    e.status = 400;
    throw e;
  }
}

async function getBookingStageRow(pool, bookingId) {
  const r = await pool.request()
    .input("bid", sql.Int, bookingId)
    .query(`
      SELECT Id, BookingNo, Status, IsActive, WorkflowStage, StageRemarks, RejectedFromStage,
             RejectedBy, RejectedAt, MarketingHeadApprovedAt, MarketingHeadApprovedBy,
             DirectorApprovedAt, DirectorApprovedBy, ConfirmedAt, ConfirmedBy, ApplicationId
      FROM dbo.CrmBooking
      WHERE Id = @bid
    `);
  return r.recordset[0] || null;
}

async function logStageAction(pool, bookingId, stage, action, remarks, actorUserId) {
  await pool.request()
    .input("bid", sql.Int, bookingId)
    .input("stg", sql.NVarChar(40), stage)
    .input("act", sql.NVarChar(60), action)
    .input("rem", sql.NVarChar(sql.MAX), remarks || null)
    .input("aby", sql.Int, actorUserId)
    .query(`
      INSERT INTO dbo.CrmBookingStageLog (BookingId, Stage, [Action], Remarks, ActorId, CreatedAt)
      VALUES (@bid, @stg, @act, @rem, @aby, SYSDATETIME())
    `);
}

// Read the full stage state for the booking detail page.
async function getStageState(pool, bookingId, viewer = null) {
  const row = await getBookingStageRow(pool, bookingId);
  if (!row) return null;

  const history = await pool.request()
    .input("bid", sql.Int, bookingId)
    .query(`
      SELECT l.*, u.name AS ActorName
      FROM dbo.CrmBookingStageLog l
      LEFT JOIN dbo.Users u ON u.id = l.ActorId
      WHERE l.BookingId = @bid
      ORDER BY l.CreatedAt DESC, l.Id DESC
    `);

  return {
    WorkflowStage: row.WorkflowStage,
    StageRemarks: row.StageRemarks,
    RejectedFromStage: row.RejectedFromStage,
    RejectedBy: row.RejectedBy,
    RejectedAt: row.RejectedAt,
    // Where a send-back from here may go (default first) — SEND_BACK_TARGETS.
    SendBackTo: SEND_BACK_TARGETS[row.WorkflowStage] || [],
    MarketingHeadApprovedAt: row.MarketingHeadApprovedAt,
    MarketingHeadApprovedBy: row.MarketingHeadApprovedBy,
    DirectorApprovedAt: row.DirectorApprovedAt,
    DirectorApprovedBy: row.DirectorApprovedBy,
    ConfirmedAt: row.ConfirmedAt,
    ConfirmedBy: row.ConfirmedBy,
    // Whether the viewer may approve / reject at the current stage — decided
    // here from Approval Setup so the booking page holds no role list.
    CanActOnStage: viewer && STAGE_LEVEL[row.WorkflowStage]
      ? await canApproveStage(viewer.role, row.WorkflowStage, viewer.userId)
      : false,
    history: history.recordset,
  };
}

// May this user act at the given stage? The full-access roles act in parallel (approvalService approvesEveryStep);
// otherwise decided by the crm-bookings workflow in Approval Setup.
async function canApproveStage(role, stage, userId = null) {
  const { getWorkflow, userMatchesLevel } = require("./approvalService");
  const { approvesEveryStep } = require("../middleware/role");
  if (approvesEveryStep(role)) return true;
  const level = STAGE_LEVEL[stage];
  if (!level) return false;
  const wf = await getWorkflow("crm-bookings").catch(() => null);
  const def = wf?.LevelDefs?.[level - 1];
  return !!def && userMatchesLevel(def, role, userId);
}

// Shared guard: a booking must be live (not Cancelled/Rejected) and
// sitting at an approval stage that matches what the actor expects.
async function requireActiveStage(pool, bookingId, stage) {
  const row = await getBookingStageRow(pool, bookingId);
  if (!row) {
    const e = new Error("Booking not found");
    e.status = 404;
    throw e;
  }
  if (row.Status === "Cancelled" || row.Status === "Rejected" || row.IsActive === false || row.IsActive === 0) {
    const e = new Error(`This booking has been ${row.Status} — no further workflow actions are allowed`);
    e.status = 400;
    throw e;
  }
  if (row.WorkflowStage !== stage) {
    const e = new Error(`Booking is currently at '${stageLabel(row.WorkflowStage)}' — not '${stageLabel(stage)}'`);
    e.status = 409;
    throw e;
  }
  return row;
}

// Staff "Submit for Approval" — Review -> MarketingHeadApproval. Every
// data-review checklist item (CHECKLIST_ITEMS in crmApplicationChecklist.js)
// must be Checked. ProjectUnitRate and
// PaymentPlanAmounts being Checked already IS "Unit/Rate/Value confirmed"
// and "Payment Plan confirmed" — the old separate
// UnitReviewConfirmed/PlanReviewConfirmed columns asserted the exact same
// two facts a second time, via their own confirm-unit/confirm-plan routes,
// kept in sync only because the frontend fired both calls on one click.
// That second system is gone; the checklist is now the only place either
// fact is recorded. Stamps ReadyForApprovalAt so the Approval Inbox lists it.
async function submitForApproval(pool, bookingId, userEmail, userRole, userId) {
  const row = await requireActiveStage(pool, bookingId, STAGE_REVIEW);
  if (!row) throw Object.assign(new Error("Booking not found"), { status: 404 });

  const checklistItems = await ensureChecklistRows(pool, row.ApplicationId, 1);
  const uncheckedCount = checklistItems.filter((it) => it.CheckStatus !== "Checked").length;
  if (uncheckedCount > 0) {
    const e = new Error(`Complete the data review checklist first — ${uncheckedCount} item(s) still not checked`);
    e.status = 400;
    throw e;
  }

  const readiness = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT b.Status, b.TotalValue, b.GrandTotal, b.ParkingTotal, ISNULL(b.IsParkingOnly, 0) AS IsParkingOnly
    FROM dbo.CrmBooking b
    WHERE b.Id = @bid
  `);
  const chk = readiness.recordset[0];
  if (!chk) throw Object.assign(new Error("Booking not found"), { status: 404 });

  if (chk.Status === "Approved") {
    return { ok: true, noop: true, stage: STAGE_CONFIRMED };
  }
  // Same rule as checkBookingApprovalReadiness (crmBookings.js): never into approval at ₹0.
  const bookingValue = chk.IsParkingOnly ? Number(chk.GrandTotal || chk.ParkingTotal || 0) : Number(chk.TotalValue || 0);
  if (!(bookingValue > 0)) {
    throw Object.assign(new Error(chk.IsParkingOnly
      ? "Parking total is ₹0 — configure or enter a parking rate before sending for approval"
      : "Total value is ₹0 — set the rate (and the unit's saleable area) before sending for approval"), { status: 400 });
  }

  const tx = pool.transaction();
  await tx.begin();
  try {
    // Re-checked under the booking's lock: a double click (or two verifiers)
    // must send it only once — the second finds it already sent — and an item
    // flagged in the same moment must still stop it.
    const locked = (await tx.request().input("bid", sql.Int, bookingId).query(`
      SELECT WorkflowStage, Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid`)).recordset[0];
    if (!locked || !locked.IsActive || require("../constants/crmStatuses").DEAD_BOOKING_STATUSES.includes(locked.Status)) {
      throw Object.assign(new Error("This booking is no longer active"), { status: 400 });
    }
    if (locked.WorkflowStage !== STAGE_REVIEW) {
      throw Object.assign(new Error(`Booking has already been sent — it is at '${stageLabel(locked.WorkflowStage)}'`), { status: 409 });
    }
    // Only the items that apply (ensureChecklistRows above) — a row left from
    // data since removed (e.g. parking taken off) is not on the checklist and
    // must not stop the send.
    const lockReq = tx.request().input("aid", sql.Int, row.ApplicationId);
    const keyParams = checklistItems.map((it, i) => { lockReq.input(`k${i}`, sql.NVarChar(50), it.ItemKey); return `@k${i}`; });
    const open = keyParams.length ? (await lockReq.query(`
      SELECT COUNT(*) AS N FROM dbo.CrmApplicationVerificationChecklist WITH (UPDLOCK, HOLDLOCK)
      WHERE ApplicationId = @aid AND Level = 1 AND CheckStatus <> 'Checked' AND ItemKey IN (${keyParams.join(", ")})`)).recordset[0].N : 0;
    if (open > 0) {
      throw Object.assign(new Error(`Complete the data review checklist first — ${open} item(s) still not checked`), { status: 400 });
    }
    await tx.request().input("bid", sql.Int, bookingId)
      .query(`
        UPDATE dbo.CrmBooking SET
          WorkflowStage = 'MarketingHeadApproval',
          ReadyForApprovalAt = SYSDATETIME(),
          StageRemarks = NULL, RejectedFromStage = NULL, RejectedBy = NULL, RejectedAt = NULL,
          UpdatedAt = SYSDATETIME()
        WHERE Id = @bid
      `);
    await logStageAction(tx, bookingId, STAGE_MARKETING, "SubmittedForApproval", null, userId);
    await tx.commit();
  } catch (txErr) {
    try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
    throw txErr;
  }

  return {
    ok: true,
    stage: STAGE_MARKETING,
    label: stageLabel(STAGE_MARKETING),
    remark: null,
  };
}

async function approveStageRequest(pool, bookingId, stage, userEmail, userRole, userId) {
  if (stage === STAGE_CONFIRMED) {
    const e = new Error("This booking is already confirmed — there is nothing left to approve");
    e.status = 409;
    throw e;
  }
  const row = await requireActiveStage(pool, bookingId, stage);
  if (!(await canApproveStage(userRole, stage, userId))) {
    const e = new Error(`You are not authorized to approve at the '${stageLabel(stage)}' stage`);
    e.status = 403;
    throw e;
  }

  // Refuse BEFORE anything is recorded when Approval Setup has fewer levels
  // than the booking flow needs. approvalTransition treats a missing
  // workflow as one level and would flip Status to Approved on the first
  // click (how production bookings 1/4/5 were approved on 22-25 Sep 2026,
  // before the crm-bookings workflow existed).
  const workflow = await require("./approvalService").getWorkflow("crm-bookings").catch(() => null);
  const configuredLevels = workflow ? (workflow.Levels || workflow.LevelDefs?.length || 0) : 0;
  if (configuredLevels < MIN_APPROVAL_LEVELS) {
    const e = new Error(
      `Booking approval needs ${MIN_APPROVAL_LEVELS} levels in Approval Setup (Marketing Head, then Director); `
      + `it has ${configuredLevels}. Ask an admin to set it up before approving.`,
    );
    e.status = 409;
    throw e;
  }

  // Let the generic engine advance the ApprovalAuditLog level (level 1 for
  // Marketing Head, level 2 for Director) and enforce the seeded
  // ApprovalWorkflows LevelData. On the final level it flips Status to
  // Approved — which is exactly our "Confirmed".
  const result = await approvalTransition("crm-bookings", bookingId, "Approved", userEmail, userRole, null, userId);

  const confirmedNow = result.level >= result.totalLevels && result.totalLevels >= MIN_APPROVAL_LEVELS;
  // nextStage is derived from the level approvalTransition ACTUALLY just
  // recorded (result.level), never from the `stage` parameter this request
  // started with. Those can disagree: approvalTransition holds its own
  // UPDLOCK/HOLDLOCK on this booking's ApprovalAuditLog rows, so two
  // concurrent approve calls (a double-click, a network retry, or — since
  // admin/super_admin are valid approvers at BOTH levels — the same admin
  // genuinely clicking Approve twice in quick succession) are correctly
  // serialized THERE. But `stage` was read before this function's own
  // requireActiveStage call, with no lock — the second call's `stage` can
  // still say 'MarketingHeadApproval' even though the first call already
  // advanced WorkflowStage to 'DirectorApproval' and this second call's
  // approvalTransition just recorded level 2 (Director). Computing
  // nextStage from `stage` in that case would advance WorkflowStage
  // backward to 'DirectorApproval' while Status is already 'Approved' — a
  // contradictory record that also skips the confirmedNow side effects
  // (portal provisioning, pending-MR sweep) below. Keying off result.level
  // instead makes this call correctly recognize itself as the confirming
  // action whenever it actually was one, regardless of what `stage` says.
  const nextStage = confirmedNow ? STAGE_CONFIRMED : STAGE_DIRECTOR;

  // approvalTransition (above) owns its own internal transaction/locking and
  // must run on the plain pool first — same established rule as every other
  // approve/reject route in this codebase. The stage-advance UPDATE and its
  // CrmBookingStageLog entry are wrapped together so a failure between them
  // can't leave a booking's WorkflowStage advanced (or Confirmed) with no
  // trace of it in the stage log.
  const actionWord = confirmedNow ? "Confirmed" : "StageApproved";
  // Same reasoning as nextStage above — which level was just recorded
  // (result.level), not which stage this request started at (`stage`),
  // decides which approval timestamp/actor this call stamps. The ISNULL
  // guards in the UPDATE already make this idempotent against a genuine
  // re-run, but keying off the wrong level here would mis-attribute a
  // Director approval as a repeat Marketing Head stamp (or vice versa) in
  // exactly the race this whole function is now hardened against.
  const isMarketingLevel = result.level === 1;
  const isDirectorLevel = result.level >= MIN_APPROVAL_LEVELS;
  const tx = pool.transaction();
  await tx.begin();
  try {
    // Still live? A delete (or cancellation) can commit between this
    // request's first read and the approval above — then the approval must
    // not stand: the throw runs the compensation below (Status back,
    // approval row removed).
    const live = (await tx.request().input("bid", sql.Int, bookingId).query(`
      SELECT IsActive, Status FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid`)).recordset[0];
    if (!live || !live.IsActive || require("../constants/crmStatuses").DEAD_BOOKING_STATUSES.includes(live.Status)) {
      throw Object.assign(new Error("This booking was deleted or cancelled while it was being approved — nothing was approved"), { status: 409 });
    }
    await tx.request()
      .input("bid", sql.Int, bookingId)
      .input("stg", sql.NVarChar(40), nextStage)
      .input("mhAt", sql.DateTime2, isMarketingLevel ? new Date() : null)
      .input("mhBy", sql.Int, isMarketingLevel ? userId : null)
      .input("drAt", sql.DateTime2, isDirectorLevel ? new Date() : null)
      .input("drBy", sql.Int, isDirectorLevel ? userId : null)
      .input("cfAt", sql.DateTime2, confirmedNow ? new Date() : null)
      .input("cfBy", sql.Int, confirmedNow ? userId : null)
      .query(`
        UPDATE dbo.CrmBooking SET
          WorkflowStage = @stg,
          ReadyForApprovalAt = CASE WHEN @stg = 'DirectorApproval' THEN SYSDATETIME() ELSE NULL END,
          StageRemarks = NULL, RejectedFromStage = NULL, RejectedBy = NULL, RejectedAt = NULL,
          MarketingHeadApprovedAt = ISNULL(MarketingHeadApprovedAt, @mhAt),
          MarketingHeadApprovedBy = ISNULL(MarketingHeadApprovedBy, @mhBy),
          DirectorApprovedAt = ISNULL(DirectorApprovedAt, @drAt),
          DirectorApprovedBy = ISNULL(DirectorApprovedBy, @drBy),
          ConfirmedAt = ISNULL(ConfirmedAt, @cfAt),
          ConfirmedBy = ISNULL(ConfirmedBy, @cfBy),
          UpdatedAt = SYSDATETIME()
        WHERE Id = @bid
      `);

    await logStageAction(tx, bookingId, nextStage, actionWord, null, userId);
    await tx.commit();
  } catch (txErr) {
    try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
    // approvalTransition already committed on its own transaction before this stage
    // update opened. If this stage update transaction fails, compensate by walking
    // booking Status back to 'Pending' (if it reached 'Approved') and removing the
    // orphaned ApprovalAuditLog entry so the booking does not sit in a contradictory state.
    try {
      if (confirmedNow) {
        await pool.request().input("bid", sql.Int, bookingId).query(
          "UPDATE dbo.CrmBooking SET Status = 'Pending', UpdatedAt = SYSDATETIME() WHERE Id = @bid AND Status = 'Approved'"
        );
      }
      await pool.request()
        .input("bid", sql.Int, bookingId)
        .query(`
          DELETE FROM dbo.ApprovalAuditLog
          WHERE Id IN (
            SELECT TOP 1 Id FROM dbo.ApprovalAuditLog
            WHERE TableName = 'CrmBooking' AND RecordId = @bid AND ActionStatus = 'Approved'
            ORDER BY ActionAt DESC, Id DESC
          )
        `);
    } catch (compErr) {
      console.error("[crm-booking-stage] approve compensation failed:", compErr.message);
    }
    throw txErr;
  }

  // Portal provisioning fires the instant booking is confirmed — the customer
  // gets access to track their application, upload documents, and view
  // invoices right away, not only after the agreement is auto-created later.
  // Guarded separately so a portal hiccup never blocks the approval itself.
  let portalInfo = null;
  if (confirmedNow) {
    try {
      const appRow = await pool.request().input("bid", sql.Int, bookingId)
        .query("SELECT ApplicationId FROM dbo.CrmBooking WHERE Id = @bid");
      const applicationId = appRow.recordset[0]?.ApplicationId;
      if (applicationId) {
        portalInfo = await ensurePortalUser(pool, applicationId);
      }
    } catch (e) {
      console.error("[crmBookingStageService] portal provisioning on confirm failed:", e.message);
      portalInfo = { created: false, error: e.message };
    }

    // Auto-process any Pending MRs that were blocked by WorkflowStage !== 'Confirmed'.
    // When the approver tried to approve the MR before the Director approved the booking,
    // it threw and the MR stayed Pending with ReceivedPaymentId = NULL — Finance never
    // got a row to approve, so milestone AmountPaid was never updated. Now that the
    // booking is Confirmed, sweep those MRs through sendMoneyReceiptToFinance so the
    // ReceivedPayment row lands in Finance's queue automatically.
    try {
      const { sendMoneyReceiptToFinance, createMoneyReceiptAfterDataReview } = require("./crmMoneyReceiptWorkflow");
      const pendingMrs = await pool.request().input("bid", sql.Int, bookingId)
        .query("SELECT Id FROM dbo.CrmMoneyReceipt WHERE BookingId = @bid AND Status = 'Pending' AND ReceivedPaymentId IS NULL");
      for (const mr of pendingMrs.recordset) {
        try {
          await sendMoneyReceiptToFinance(pool, mr.Id, userId, userEmail);
        } catch (mrErr) {
          console.error("[crmBookingStageService] auto-approve pending MR", mr.Id, "on confirm failed:", mrErr.message);
        }
      }
      // Safety net: if no MR exists at all (auto-creation failed silently on
      // Confirm & Book and no Pending rows were found above), create one now.
      // assertDataReviewComplete skips the checklist for past-Review bookings
      // (already verified at submitForApproval), so this always clears unless
      // the booking amount is zero or PDF generation is broken — logged, never fatal.
      const mrExists = await pool.request().input("bid", sql.Int, bookingId)
        .query("SELECT TOP 1 Id FROM dbo.CrmMoneyReceipt WHERE BookingId = @bid AND Status <> 'Bounced'");
      if (!mrExists.recordset.length) {
        try {
          await createMoneyReceiptAfterDataReview(pool, bookingId, userId);
        } catch (createErr) {
          console.error("[crmBookingStageService] safety-net MR creation on confirm failed:", createErr.message);
        }
      }
    } catch (e) {
      console.error("[crmBookingStageService] pending MR sweep on confirm failed:", e.message);
    }
  }

  return {
    ok: true,
    stage: nextStage,
    label: stageLabel(nextStage),
    level: result.level,
    totalLevels: result.totalLevels,
    confirmed: confirmedNow,
    portal: portalInfo,
  };
}

// Reject bounces exactly one stage back — never cancels. A remark is
// mandatory (the whole point is to tell the preparer what to fix). The
// LevelData remains untouched (the stage never clears), so a re-approve
// after correction works cleanly.
// Where a send-back from each stage may go. One step back by default; the
// Director may also send it straight to Data Review when the application
// itself needs correcting. Either way every approval after that point is
// cleared, so the booking runs the whole chain again from there.
const SEND_BACK_TARGETS = {
  [STAGE_MARKETING]: [STAGE_REVIEW],
  [STAGE_DIRECTOR]: [STAGE_MARKETING, STAGE_REVIEW],
};

// The same targets as a SQL column (comma-separated, default first) for list queries.
function sendBackTargetsSql(stageColumn) {
  const whens = Object.entries(SEND_BACK_TARGETS).map(([from, to]) => `WHEN N'${from}' THEN N'${to.join(",")}'`).join(" ");
  return `CASE ${stageColumn} ${whens} END`;
}

async function rejectStageRequest(pool, bookingId, stage, userEmail, userRole, userId, remark, { toStage = null } = {}) {
  if (stage === STAGE_CONFIRMED) {
    const e = new Error("This booking is already confirmed — it can't be sent back; cancel or amend it instead");
    e.status = 409;
    throw e;
  }
  const row = await requireActiveStage(pool, bookingId, stage);
  if (!row) throw Object.assign(new Error("Booking not found"), { status: 404 });
  if (!remark || !String(remark).trim()) {
    const e = new Error("A remark is required so the preparer knows what to fix");
    e.status = 400;
    throw e;
  }
  if (!(await canApproveStage(userRole, stage, userId))) {
    const e = new Error(`You are not authorized to reject at the '${stageLabel(stage)}' stage`);
    e.status = 403;
    throw e;
  }

  const targets = SEND_BACK_TARGETS[stage] || [];
  if (toStage && !targets.includes(toStage)) {
    throw Object.assign(new Error(`From '${stageLabel(stage)}' a booking can be sent back to: ${targets.map(stageLabel).join(" or ")}`), { status: 400 });
  }
  const prevStage = toStage || targets[0] || STAGE_REVIEW;

  // The stage bounce-back, its stage-log entry, and the approval-level reset
  // (clear stale Approved rows + record the BouncedBack action) are one
  // event — wrapped so a failure partway through can never leave a stale
  // Approved ApprovalAuditLog row standing after a bounce, which would let a
  // later re-approval silently skip a level it should have required again.
  const resetFromLevel = prevStage === STAGE_MARKETING ? 1 : 0;
  const tx = pool.transaction();
  await tx.begin();
  try {
    // Re-verify WorkflowStage under lock, inside this same transaction,
    // immediately before acting — the requireActiveStage call above read it
    // with no lock at all, so a concurrent approve on this same booking
    // (which DOES take a real UPDLOCK/HOLDLOCK via approvalTransition) could
    // have already advanced WorkflowStage in the gap between that read and
    // this transaction starting. Without this re-check, a reject acting on
    // stale stage info would bounce WorkflowStage backward over a genuinely
    // newer approval and DELETE the ApprovalAuditLog row that approval just
    // wrote — silently erasing a committed approval instead of rejecting
    // the state the rejecter actually saw.
    const lockRow = await tx.request().input("bid", sql.Int, bookingId).query(`
      SELECT WorkflowStage, Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
    `);
    const current = lockRow.recordset[0];
    if (!current) throw Object.assign(new Error("Booking not found"), { status: 404 });
    if (current.Status === "Cancelled" || current.Status === "Rejected" || current.IsActive === false) {
      throw Object.assign(new Error(`This booking has been ${current.Status} — no further workflow actions are allowed`), { status: 400 });
    }
    if (current.WorkflowStage !== stage) {
      throw Object.assign(
        new Error(`Booking has already moved to '${stageLabel(current.WorkflowStage)}' — refresh and try again`),
        { status: 409 },
      );
    }

    await tx.request()
      .input("bid", sql.Int, bookingId)
      .input("stg", sql.NVarChar(40), prevStage)
      .input("rem", sql.NVarChar(sql.MAX), String(remark).trim())
      .input("rejFrom", sql.NVarChar(40), stage)
      .input("rejBy", sql.Int, userId)
      .input("rejAt", sql.DateTime2, new Date())
      .query(`
        UPDATE dbo.CrmBooking SET
          WorkflowStage = @stg,
          StageRemarks = @rem,
          RejectedFromStage = @rejFrom,
          RejectedBy = @rejBy,
          RejectedAt = @rejAt,
          -- Bouncing to Review means staff must re-submit via ready-for-approval
          -- (which re-stamps this) — clear it so it drops out of the Approval
          -- Inbox until then. Bouncing to MarketingHeadApproval means the
          -- booking is ALREADY sitting at an approval stage awaiting Marketing
          -- Head again — re-stamp now, don't null it, or it silently vanishes
          -- from their Approval Inbox query (which requires IS NOT NULL).
          ReadyForApprovalAt = CASE WHEN @stg = 'Review' THEN NULL ELSE SYSDATETIME() END,
          -- Always clear the Marketing Head stamp on any reject: resetFromLevel
          -- above always deletes the level-1 (Marketing) ApprovalAuditLog row
          -- regardless of which stage we're bouncing to, so a re-approval is
          -- always required and this stamp must be free to be re-set fresh
          -- (approveStageRequest uses ISNULL(...), so a stale non-null value
          -- here would otherwise survive the next real approval untouched).
          MarketingHeadApprovedAt = NULL,
          MarketingHeadApprovedBy = NULL,
          UpdatedAt = SYSDATETIME()
        WHERE Id = @bid
      `);
    await logStageAction(tx, bookingId, prevStage, "BouncedBackForCorrection", String(remark).trim(), userId);

    // A bounce is not a terminal rejection. Clear any approved levels at/after
    // the bounced-to point so the loop restarts cleanly when the preparer
    // resubmits. This is especially important for Director -> Marketing Head:
    // the old level-1 ApprovalAuditLog row must not make the next Marketing
    // click count as Director approval.
    await tx.request()
      .input("bid", sql.Int, bookingId)
      .input("lvl", sql.Int, resetFromLevel)
      .query(`
        DELETE FROM dbo.ApprovalAuditLog
        WHERE TableName = 'CrmBooking'
          AND RecordId = @bid
          AND ActionStatus = 'Approved'
          AND Level >= @lvl
      `);

    await tx.request()
      .input("bid", sql.Int, bookingId)
      .input("lvl", sql.Int, resetFromLevel)
      .input("role", sql.NVarChar(100), userRole || null)
      .input("email", sql.NVarChar(200), userEmail || null)
      .input("note", sql.NVarChar(500), String(remark).trim())
      .query(`
        INSERT INTO dbo.ApprovalAuditLog
          (TableName, RecordId, Level, Role, ApproverEmail, ActionStatus, Note, ActionAt)
        VALUES
          ('CrmBooking', @bid, @lvl, @role, @email, 'BouncedBack', @note, SYSDATETIME())
      `);

    await tx.commit();
  } catch (txErr) {
    try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
    throw txErr;
  }

  return {
    ok: true,
    stage: prevStage,
    label: stageLabel(prevStage),
  };
}

module.exports = {
  logStageAction,
  STAGE_REVIEW,
  STAGE_MARKETING,
  STAGE_DIRECTOR,
  STAGE_CONFIRMED,
  WORKFLOW_STAGES,
  STAGE_LABELS,
  SEND_BACK_TARGETS,
  sendBackTargetsSql,
  stageLabel,
  getStageState,
  submitForApproval,
  approveStageRequest,
  rejectStageRequest,
  canApproveStage,
};

