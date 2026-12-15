const { sql } = require("../db");
const { round2, sumMoney } = require("./bookingUnits");
const { getNextDocNumber } = require("./docNumber");
const { emitNotification } = require("./notify");
const { generateInvoicePdf } = require("./invoicePdf");
const { isMilestoneOneCoveredByOnAccount } = require("./crmOnAccountCoverage");
const { onAccountWithAvailableSql, bookingFullyFundedSql } = require("./crmPaymentFunding");

// Server-side backstop for "a cancelled booking must be released from every
// workflow action, not just hidden from dropdowns" — a stale client-side
// list, a deep link, or a direct API call could otherwise still reach a
// create/action endpoint for a booking that's already Cancelled/Rejected.
// Every lifecycle POST (Legal Milestone, NOC, Sales Deed, Pre-Possession,
// Possession Notice, Brokerage, Handover, Welcome Call, Bank Details,
// Service Tickets, Payments) calls this first and 400s with the message
// below if it fails. Returns null when the booking is fine to act on.
// While a booking sits with its approvers, its price must not move under them —
// the same lock PUT /crm/bookings/:id applies to rate / value. Parking and extra
// charges change the total too, so they wait until it's back in Review (or
// approved: adding parking to a confirmed sale is normal and allowed).
// Frees a dead booking's inventory: its unit / plot allocation lines (and the
// application's plot lines) leave 'Active'. Those tables carry active-only
// unique indexes and booking creation checks them — a line left Active locks
// the unit / plot against every future buyer even though the booking itself
// is Cancelled / Expired. Every path that ends a booking must call this.
async function releaseBookingInventoryLines(executor, bookingId, lineStatus = "Cancelled") {
  await executor.request().input("bid", sql.Int, bookingId).input("st", sql.NVarChar(30), lineStatus).query(`
    UPDATE dbo.CrmBookingUnit SET Status = @st WHERE BookingId = @bid AND Status = N'Active';
    UPDATE dbo.CrmBookingPlot SET Status = @st WHERE BookingId = @bid AND Status = N'Active';
    UPDATE ap SET Status = @st
    FROM dbo.CrmApplicationPlot ap JOIN dbo.CrmBooking b ON b.ApplicationId = ap.ApplicationId
    WHERE b.Id = @bid AND ap.Status = N'Active';
    -- The application's unit line too: one Active line per unit is enforced
    -- (UX_CrmApplicationUnit_ActiveUnit), so leaving it Active kept a
    -- cancelled flat or villa from ever being applied for again.
    UPDATE au SET Status = @st
    FROM dbo.CrmApplicationUnit au JOIN dbo.CrmBooking b ON b.ApplicationId = au.ApplicationId
    WHERE b.Id = @bid AND au.Status = N'Active';
  `);
}

async function requireNotMidApproval(pool, bookingId) {
  const r = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT WorkflowStage FROM dbo.CrmBooking WHERE Id = @bid");
  const stage = r.recordset[0]?.WorkflowStage;
  if (stage === "MarketingHeadApproval" || stage === "DirectorApproval") {
    return `This booking is in ${stage} — reject it back to Review before changing its parking or extra charges, so the new total is approved.`;
  }
  return null;
}

async function requireActiveBooking(pool, bookingId) {
  const row = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT Status, IsActive, IsFrozen, FreezeReason, FreezeExpiresAt FROM dbo.CrmBooking WHERE Id = @bid");
  if (!row.recordset.length) return "Booking not found";
  const b = row.recordset[0];
  if (!b.IsActive) return "This booking is no longer active";
  if (b.Status === "Transferred") {
    return "This booking was transferred to a new owner by a resale — no further workflow actions are allowed on it";
  }
  // Every dead status (Cancelled, Rejected, Expired, Transferred) — one list, constants/crmStatuses.js.
  if (require("../constants/crmStatuses").DEAD_BOOKING_STATUSES.includes(b.Status)) {
    return `This booking has been ${b.Status} — no further workflow actions are allowed on it`;
  }
  if (b.IsFrozen) {
    // Auto-lift the freeze if its expiry has passed — fire-and-forget, don't
    // block the request on the UPDATE completing.
    if (b.FreezeExpiresAt && new Date(b.FreezeExpiresAt) < new Date()) {
      pool.request().input("bid", sql.Int, bookingId).query(
        "UPDATE dbo.CrmBooking SET IsFrozen=0, FrozenAt=NULL, FrozenBy=NULL, FreezeReason=NULL, FreezeExpiresAt=NULL, UpdatedAt=SYSDATETIME() WHERE Id=@bid"
      ).catch(() => {});
      return null;
    }
    return `Booking is currently frozen${b.FreezeReason ? ": " + b.FreezeReason : ""}. Contact an admin to unfreeze before making changes.`;
  }
  return null;
}

// Stricter variant of requireActiveBooking — also asserts Status = 'Approved'.
// Used for workflow actions that only make sense after admin has fully approved
// the booking (Welcome Call, Legal Milestone creation, etc.). A booking that is
// still Pending has not been signed off yet and should not progress into post-
// booking workflows.
async function requireApprovedBooking(pool, bookingId) {
  const row = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT Status, IsActive, IsFrozen, FreezeReason, FreezeExpiresAt FROM dbo.CrmBooking WHERE Id = @bid");
  if (!row.recordset.length) return "Booking not found";
  const b = row.recordset[0];
  if (!b.IsActive) return "This booking is no longer active";
  if (["Cancelled", "Rejected"].includes(b.Status)) {
    return `This booking has been ${b.Status} — no further workflow actions are allowed on it`;
  }
  if (b.Status !== "Approved") {
    return `Booking must be fully approved before this action (current status: ${b.Status})`;
  }
  if (b.IsFrozen) {
    if (b.FreezeExpiresAt && new Date(b.FreezeExpiresAt) < new Date()) {
      pool.request().input("bid", sql.Int, bookingId).query(
        "UPDATE dbo.CrmBooking SET IsFrozen=0, FrozenAt=NULL, FrozenBy=NULL, FreezeReason=NULL, FreezeExpiresAt=NULL, UpdatedAt=SYSDATETIME() WHERE Id=@bid"
      ).catch(() => {});
      return null;
    }
    return `Booking is currently frozen${b.FreezeReason ? ": " + b.FreezeReason : ""}. Contact an admin to unfreeze before making changes.`;
  }
  return null;
}

// Gate for Unit/Parking/Extra-Charge edits: once the booking's Agreement has
// at least one uploaded document, the numbers may already be baked into a
// document someone is reviewing/signing, so a direct edit is no longer safe
// — it needs to go through the CrmBookingAmendmentRequest approval queue
// instead (see crmExtraCharges.js / crmParking.js).
//
// Deliberately NOT keyed on CrmAgreement.Status: that column only ever
// holds 'Draft' until the very end of the approval chain (mark-executed
// flips it to 'Executed') — it stays 'Draft' through document upload,
// senior approval, and customer approval, so gating on it would never
// trigger during the actual verification window this is meant to protect.
// SeniorApprovalStatus was considered too but defaults to 'Pending' at row
// creation (before any document exists), so it can't distinguish "freshly
// auto-created, nothing uploaded yet" from "under review" either. A real
// uploaded document is the first unambiguous sign legal work has begun.
async function isLegalWorkStarted(pool, bookingId) {
  // Amendment reason is only required once the Agreement is physically
  // executed (signed by all parties) or registered at the Sub-Registrar.
  // Before that point — even if agreement documents are being prepared —
  // parking and extra-charge values are still in flux and the team must
  // be able to adjust them freely without an amendment queue.
  const row = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT COUNT(*) AS Cnt
    FROM dbo.CrmAgreement
    WHERE BookingId = @bid AND Status IN ('Executed', 'Registered')
  `);
  return row.recordset[0].Cnt > 0;
}

// Returns true when the Sale Deed for this booking has been registered at
// the Sub-Registrar's office (Status = 'Registered'). Once registered, the
// parking and extra-charge details in it are a government-recorded property
// right — they cannot be modified through the ERP. Any change requires a
// Deed of Rectification executed and registered at the Sub-Registrar.
async function isSaleDeedRegistered(pool, bookingId) {
  const row = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT COUNT(*) AS Cnt
    FROM dbo.CrmSalesDeed
    WHERE BookingId = @bid AND Status = 'Registered'
  `);
  return row.recordset[0].Cnt > 0;
}

async function isBookingPastFirstApproval(pool, bookingId) {
  const row = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT Status, WorkflowStage, MarketingHeadApprovedAt
    FROM dbo.CrmBooking
    WHERE Id = @bid
  `);
  const b = row.recordset[0];
  if (!b) return false;
  return b.Status === "Approved"
    || ["DirectorApproval", "Confirmed"].includes(b.WorkflowStage)
    || b.MarketingHeadApprovedAt != null;
}

async function getBookingWorkflowContext(pool, bookingId) {
  const booking = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT
      b.Id, b.BookingNo, b.ApplicationId, b.UnitId, ISNULL(b.IsParkingOnly, 0) AS IsParkingOnly, b.Status, b.IsActive, b.AssignedTo,
      CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmBookingPlot bp WHERE bp.BookingId = b.Id AND bp.Status = N'Active') THEN 1 ELSE 0 END AS IsPlotBooking,
      b.FinancingType,
      a.Email, a.Mobile
    FROM dbo.CrmBooking b
    JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
    WHERE b.Id = @bid
  `);

  return booking.recordset[0] || null;
}

async function validateAgreementPreparationPrerequisites(pool, bookingId) {
  const errors = [];
  const booking = await getBookingWorkflowContext(pool, bookingId);

  // Booking must actually be admin-approved (not merely "not Cancelled") —
  // a Pending or Rejected booking has no business entering agreement prep.
  if (!booking || !booking.IsActive || booking.Status !== "Approved") {
    return { ok: false, errors: [`Booking must be Approved before agreement preparation (current status: ${booking?.Status ?? "not found"})`] };
  }

  // A plot sale holds its plots in CrmBookingPlot, a parking-only sale its slots: neither has a unit.
  if (!booking.UnitId && !booking.IsPlotBooking && !booking.IsParkingOnly) {
    errors.push("Booking must be linked to a Unit Master unit");
  }
  // Neither Email nor Mobile is required here any more (business decision).
  // Both used to be mandatory purely because they double as the portal
  // login's username (Email) and initial password (Mobile). A customer
  // missing either now simply never gets a portal account provisioned —
  // ensurePortalUser in crmPortalProvision.js already checks both
  // (`if (!row.Mobile)` / `if (!row.Email)`) and returns a clean
  // "cannot provision portal login" result instead of failing — the same
  // way they already can't receive SMS/email notifications without one.
  // That's a narrower, more accurate consequence than blocking the entire
  // Agreement over a field that has nothing to do with the legal contract
  // itself.

  const welcome = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT TOP 1 Id
    FROM dbo.CrmWelcomeCall
    WHERE BookingId = @bid AND Outcome = 'Welcomed'
    ORDER BY CallDate DESC, CreatedAt DESC
  `);
  if (!welcome.recordset.length) {
    errors.push("Welcome call must be completed with outcome Welcomed");
  }

  // Bank/KYC fields (bank details, PAN, Aadhaar, occupation) are never
  // mandatory (business decision 2026-09-15) — Agreement prep no longer
  // requires a CrmCustomerBankDetail row to exist or be filled in.

  // Real money in hand, not just an auto-synced receipt that's assumed to
  // have landed — the auto-sync at booking creation (crmEntityCreation.js)
  // is best-effort and can silently fail (missing bank, DB hiccup), so this
  // is checked independently rather than trusted from booking creation alone.
  const milestone1 = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT TOP 1 Id, AmountDue, AmountPaid, Status FROM dbo.CrmPaymentMilestone
    WHERE BookingId = @bid AND MilestoneNo = 1 AND ExtraChargeId IS NULL AND ParkingAllotmentId IS NULL
    ORDER BY Id
  `);
  // Real ledger settlement (Status='Paid') only happens via the automatic
  // full-booking sweep (autoApplyOnAccountIfFullyFunded in crmPayments.js) —
  // money sits on-account, untouched, until the WHOLE booking is funded.
  // But this gate is about workflow eligibility, not accounting: the
  // customer's money is genuinely, verifiably in hand the moment on-account
  // covers Milestone 1's own amount, so Agreement prep unlocks on that
  // virtual coverage rather than waiting for the (possibly much later)
  // full-booking auto-sweep to physically mark it Paid.
  if (!milestone1.recordset.length || (milestone1.recordset[0].Status !== "Paid" && !(await isMilestoneOneCoveredByOnAccount(pool, bookingId)))) {
    const totalsRow = await pool.request().input("bid", sql.Int, bookingId).query(`
      SELECT ISNULL(SUM(oa.AvailableAmount), 0) AS TotalReceived FROM ${onAccountWithAvailableSql("oa")}
      WHERE oa.BookingId = @bid
    `);
    const totalReceived = (Number(milestone1.recordset[0]?.AmountPaid) || 0)
      + (Number(totalsRow.recordset[0]?.TotalReceived) || 0);
    const m1Due = Number(milestone1.recordset[0]?.AmountDue) || 0;
    if (m1Due > 0 && totalReceived < m1Due) {
      const shortfall = Math.round((m1Due - totalReceived) * 100) / 100;
      errors.push(`Booking Amount (Milestone 1) must be paid before agreement preparation — ₹${shortfall.toLocaleString("en-IN")} more is needed (₹${totalReceived.toLocaleString("en-IN")} received on-account of the ₹${m1Due.toLocaleString("en-IN")} due)`);
    } else {
      errors.push("Booking Amount (Milestone 1) must be paid before agreement preparation — a data inconsistency is blocking this; contact support");
    }
  }

  // FinancingType is also a Bank/KYC-form field and, per the same decision,
  // is not mandatory for Agreement prep either.

  return { ok: errors.length === 0, errors, booking };
}

/**
 * Auto-advance step: the moment the last agreement-prep prerequisite lands
 * (welcome call completed AND customer bank/PAN/Aadhaar details
 * saved, in either order), automatically create the Draft agreement shell
 * and provision the customer portal login — instead of waiting for a staff
 * member to remember to click "New Agreement". Never fabricates a step: it
 * only fires once every real prerequisite is independently true, and is a
 * no-op if an agreement already exists for the booking (UNIQUE BookingId).
 * Call sites: crmWelcomeCalls.js (after Outcome='Welcomed') and
 * crmCustomerBankDetails.js (after details saved).
 */
/** Catch-up: every approved booking with no agreement whose prerequisites are all met gets it now. Returns how many. */
async function startReadyAgreements(pool) {
  const rows = (await pool.request().query(`
    SELECT b.Id FROM dbo.CrmBooking b
    WHERE b.IsActive = 1 AND b.Status = N'Approved'
      AND NOT EXISTS (SELECT 1 FROM dbo.CrmAgreement g WHERE g.BookingId = b.Id AND g.Status <> 'Cancelled')`)).recordset;
  let started = 0;
  for (const { Id } of rows) {
    try { if (await maybeAutoCreateAgreement(pool, Id, null)) started++; }
    catch (e) { console.error(`[startReadyAgreements] booking ${Id}:`, e.message); }
  }
  return started;
}

async function maybeAutoCreateAgreement(pool, bookingId, actorUserId) {
  const existing = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT Id FROM dbo.CrmAgreement WHERE BookingId = @bid AND Status <> 'Cancelled'");
  if (existing.recordset.length) return null;

  const prereq = await validateAgreementPreparationPrerequisites(pool, bookingId);
  if (!prereq.ok) return null;

  const detail = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT PanNo, AadhaarNo FROM dbo.CrmCustomerBankDetail WHERE BookingId = @bid");
  const customerDetails = detail.recordset[0] || {};

  // Legal Name was never being seeded even though the applicant's real name
  // is already on file — pulled in here the same way PAN/Aadhaar already
  // were, so a Draft agreement never opens with a blank identity a customer
  // would see reflected back at them as "—".
  const applicant = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT a.ApplicantName FROM dbo.CrmApplication a JOIN dbo.CrmBooking b ON b.ApplicationId = a.Id WHERE b.Id = @bid
  `);
  const legalName = applicant.recordset[0]?.ApplicantName || null;

  const wc = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT TOP 1 PreferredAgreementDate FROM dbo.CrmWelcomeCall WHERE BookingId = @bid ORDER BY CreatedAt DESC
  `);
  const preferredDate = wc.recordset[0]?.PreferredAgreementDate || null;

  const agNo = await getNextDocNumber(pool, "AGR", "AGR");
  let result;
  try {
    result = await pool.request()
      .input("agno", sql.NVarChar(50), agNo)
      .input("bid",  sql.Int, bookingId)
      .input("lname",sql.NVarChar(200), legalName)
      .input("pan",  sql.NVarChar(20), customerDetails.PanNo || null)
      .input("aadh", sql.NVarChar(20), customerDetails.AadhaarNo || null)
      .input("pd",   sql.Date,         preferredDate)
      .input("cb",   sql.Int, actorUserId || null)
      .query(`
        INSERT INTO dbo.CrmAgreement
          (AgreementNo, BookingId, LegalName, PanNo, AadhaarNo, Status, Notes, ProposedDate, ProposedDateStatus, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@agno, @bid, @lname, @pan, @aadh, 'Draft', 'Auto-created — all agreement-prep prerequisites met', @pd, CASE WHEN @pd IS NOT NULL THEN 'PendingCustomerReview' ELSE NULL END, @cb, SYSDATETIME())
      `);
    
    if (preferredDate) {
      await pool.request()
        .input("agid", sql.Int, result.recordset[0].Id)
        .input("pd",   sql.Date, preferredDate)
        .input("cb",   sql.Int, actorUserId || null)
        .query(`
          INSERT INTO dbo.CrmAgreementDateHistory (AgreementId, ProposedBy, ProposedDate, CreatedBy, CreatedAt)
          VALUES (@agid, 'Company', @pd, @cb, SYSDATETIME())
        `);
    }
  } catch (e) {
    // Race: welcome-call logging and bank-detail saving can both complete
    // the last prerequisite at nearly the same time and both reach here.
    // The loser hits the UNIQUE(BookingId) constraint — that's expected and
    // fine (the winner already created the agreement), not a real failure
    // of whatever the caller was actually trying to save.
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique")) return null;
    throw e;
  }
  const agreementId = result.recordset[0].Id;

  // Standing document request: a customer's own identity proof is useful KYC
  // paperwork to have on file, not just the PAN/Aadhaar numbers typed in
  // during the welcome call. Requested here (Status='Requested', no file
  // yet), open for upload immediately (see GET /agreement/documents' own
  // early-access carve-out in crmPortal.js) — no need to wait for the
  // agreement to be shared. Deliberately NOT mandatory: the real gate on
  // Agreement Followup / Senior Approval is the actual legal Sale Agreement
  // paper the Legal Executive prepares and uploads, not this KYC document.
  await pool.request()
    .input("agid", sql.Int, agreementId)
    .input("cb", sql.Int, actorUserId || null)
    .query(`
      INSERT INTO dbo.CrmAgreementDocument
        (AgreementId, DocumentType, Label, IsMandatory, Status, UploadedByType, RequestedBy, RequestedAt, VersionNo, CreatedBy, CreatedAt)
      VALUES (@agid, 'IdentityProof', 'Identity Proof (PAN / Aadhaar copy)', 0, 'Requested', 'Customer', @cb, SYSDATETIME(), 1, @cb, SYSDATETIME())
    `);

  // The actual legal paperwork — the real Sale Agreement document the
  // Legal Executive drafts outside this software (law/legal paperwork) and
  // then uploads here — was never being requested at all, only the
  // customer's KYC identity proof above. That made "Agreement Followup"
  // track the wrong thing entirely: a booking's KYC status, not whether the
  // actual legal contract exists. UploadedByType is left NULL (not
  // 'Customer') since this one is staff/Legal-Executive-uploaded, not
  // requested from the customer.
  await pool.request()
    .input("agid", sql.Int, agreementId)
    .input("cb", sql.Int, actorUserId || null)
    .query(`
      INSERT INTO dbo.CrmAgreementDocument
        (AgreementId, DocumentType, Label, IsMandatory, Status, RequestedBy, RequestedAt, VersionNo, CreatedBy, CreatedAt)
      VALUES (@agid, 'SaleAgreement', 'Sale Agreement (Legal Paperwork)', 1, 'Requested', @cb, SYSDATETIME(), 1, @cb, SYSDATETIME())
    `);

  // Legal Milestone tracking used to require a staff member to remember to
  // click "Start Workflow" for every booking after its agreement appeared —
  // easy to forget, and the 8-step legal process (drafting, internal
  // approval, etc.) is really just internal follow-up on the agreement that
  // was just auto-created above, not a separate decision anyone needs to
  // make. Auto-started here, right alongside the agreement itself, the same
  // way the SaleAgreement document request is. Guarded separately (like
  // portal provisioning below) so a failure here can't turn into a 500 on
  // whatever action actually triggered agreement creation.
  try {
    await maybeAutoCreateLegalMilestone(pool, bookingId, actorUserId);
  } catch (e) {
    console.error("[maybeAutoCreateAgreement] legal milestone auto-start failed:", e.message);
  }

  // Portal is provisioned at booking confirmation (crmBookingStageService.js)
  // — no duplicate call needed here.

  if (prereq.booking.AssignedTo) {
    await emitNotification(pool, prereq.booking.AssignedTo, "crm_agreement_ready",
      "Agreement Ready for Legal Details",
      `${agNo} auto-created for booking ${prereq.booking.BookingNo} — welcome call and customer details are complete. Add legal name/address to proceed.`,
      agreementId, "crm_agreement");
  }

  return { id: agreementId, AgreementNo: agNo };
}

/**
 * Auto-start the Legal Milestone tracker for a booking the instant it has
 * an agreement OR a sale deed — mirrors POST /api/crm/legal-milestones' own
 * rule and its MilestoneNo scheme. The sale-deed trigger exists because a
 * Ready-to-Move booking never gets an Agreement at all (the developer
 * executes the Sale Deed directly — see crmSalesDeed.js POST /) and without
 * it this tracker, and the whole Legal Journey Overview page, would never
 * show that booking at all — NOC/Possession/Mutation would have no visible
 * home for staff to track from. No-op if a tracker already exists for this
 * booking (UNIQUE BookingId) or neither an agreement nor a deed exists yet.
 * Idempotent/race-safe like the sibling maybeAutoCreate* helpers — safe to
 * call from multiple trigger points.
 */
async function maybeAutoCreateLegalMilestone(pool, bookingId, actorUserId) {
  const existing = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT Id FROM dbo.CrmLegalMilestone WHERE BookingId = @bid");
  if (existing.recordset.length) return null;

  const agr = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT Id FROM dbo.CrmAgreement WHERE BookingId = @bid AND Status <> 'Cancelled'");
  if (!agr.recordset.length) {
    const deed = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT Id FROM dbo.CrmSalesDeed WHERE BookingId = @bid");
    if (!deed.recordset.length) return null;
  }

  const milestoneNo = "LGL-" + Date.now().toString(36).toUpperCase().slice(-7);
  try {
    const result = await pool.request()
      .input("no",  sql.NVarChar(30), milestoneNo)
      .input("bid", sql.Int, bookingId)
      .input("cb",  sql.Int, actorUserId || null)
      .query(`
        INSERT INTO dbo.CrmLegalMilestone (MilestoneNo, BookingId, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@no, @bid, @cb, SYSDATETIME())
      `);
    return { id: result.recordset[0].Id, MilestoneNo: milestoneNo };
  } catch (e) {
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique")) return null;
    throw e;
  }
}

/**
 * Shared project-status lookup — used only to decide whether Handover must
 * complete BEFORE a Sale Deed can be created (crmSalesDeed.js POST /).
 *
 * CORRECTION: an earlier version of this helper also let "Ready-to-Move"
 * (or a project Timeline Status of "Completed") skip the Agreement for Sale
 * / AFS Registration requirement entirely, on the theory that ownership
 * legally vests on the Sale Deed rather than the Agreement (Supreme Court
 * dicta on s.54 TPA 1882). That was wrong for this business: an Agreement
 * for Sale, registered at the Sub-Registrar (AFS), is REQUIRED for every
 * booking regardless of the project's construction state — no exception.
 * Legal theory about when title *could* validly transfer doesn't override
 * how this company actually runs a sale. Do not resurrect that bypass here
 * or in any of Sale Deed / NOC / Pre-Possession / Handover.
 *
 * What legitimately still varies by project state is only physical
 * possession timing: a project already complete (explicitly tagged
 * "ReadyToMove", or its Timeline Status has reached "Completed") doesn't
 * need Handover to finish before the Sale Deed is drafted, because the unit
 * is already built and keys can go out same-day as registration. A project
 * still tagged "UnderConstruction" (and not yet Completed) does need
 * Handover to finish first. Every other gate in the app (Agreement
 * Registered, AFS Query Payment, NOC, Pre-Possession) is unaffected by this
 * and must stay identical for both.
 */
/** SQL twin of getProjectSaleGate's skipsPossessionPreparation, for lists: parking-only, plot and ready /
 *  completed-project bookings are handed over without a pre-possession check or possession notice. Says nothing about
 *  the agreement: only parking-only (b.IsParkingOnly) is let off registering it. */
function directTrackSql(alias = "b") {
  return `(ISNULL(${alias}.IsParkingOnly, 0) = 1
    OR EXISTS (SELECT 1 FROM dbo.CrmBookingPlot dtp WHERE dtp.BookingId = ${alias}.Id AND dtp.Status = N'Active')
    OR EXISTS (SELECT 1 FROM dbo.enterprise dte WHERE dte.id = ${alias}.ProjectId AND dte.business_type = 'P'
               AND (dte.entity_type = 'ReadyToMove' OR dte.status = 'Completed')))`;
}
async function getProjectSaleGate(pool, bookingId) {
  const row = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT TOP 1 proj.entity_type AS ProjectType, proj.status AS ProjectStatus,
      ISNULL(b.IsParkingOnly, 0) AS IsParkingOnly,
      CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmBookingPlot bp WHERE bp.BookingId = b.Id AND bp.Status = N'Active') THEN 1 ELSE 0 END AS IsPlotBooking
    FROM dbo.CrmBooking b
    LEFT JOIN dbo.enterprise proj ON proj.id = b.ProjectId AND proj.business_type = 'P'
    WHERE b.Id = @bid
  `);
  const r = row.recordset[0] || {};
  const projectType = r.ProjectType || null;
  const projectStatus = r.ProjectStatus || null;
  const isParkingOnly = !!r.IsParkingOnly;
  const isPlotBooking = !!r.IsPlotBooking;
  const isPhysicallyComplete = projectType === "ReadyToMove" || projectStatus === "Completed";
  return {
    projectType,
    projectStatus,
    isParkingOnly,
    isPlotBooking,
    isPhysicallyComplete,
    legalTrack: isParkingOnly ? "ParkingOnly" : isPlotBooking ? "Plot" : isPhysicallyComplete ? "ReadyToMove" : "UnderConstruction",
    // Every unit and plot sale registers its Agreement for Sale, whatever the
    // project's state (see the note above); parking is an allotment sale.
    skipsAfsVisit1: isParkingOnly,
    skipsPossessionPreparation: isParkingOnly || isPlotBooking || isPhysicallyComplete,
    requiresSaleDeed: !isParkingOnly,
    requiresMutation: !isParkingOnly,
    requiresOcCc: !isParkingOnly && !isPlotBooking,
    // Only meaningful for the Handover-before-Sale-Deed gate.
    requiresHandoverBeforeDeed: projectType === "UnderConstruction" && !isPhysicallyComplete,
  };
}

/**
 * Auto-advance step: the moment Handover is Completed AND the Agreement is
 * Registered (in either order), automatically create the sales deed shell —
 * instead of waiting for staff to notice both conditions landed. No-op if a
 * deed already exists for the booking (UNIQUE BookingId) or either
 * prerequisite is still outstanding. (Sale Deed/Conveyance Deed is executed
 * AFTER possession handover in the under-construction workflow, not before —
 * see commit 566b6cbb.)
 * Real call site: crmHandover.js (after a Handover's status transitions to
 * Completed). Also called from crmPayments.js (after a milestone becomes
 * Paid or is waived) — a holdover from when milestone-settlement was the
 * trigger; harmless no-op there now since Handover/Agreement are checked
 * fresh on every call, but Handover completion is the only path that can
 * actually flip this from no-op to creating the deed.
 */
// Every sale deed starts with its one mandatory document requested — the
// DeedDraft, as the manual create (POST /crm/sales-deed) already seeds — the same way an agreement starts with its Sale Agreement
// request. Without it senior approval refused ("No mandatory documents
// requested yet") with nothing telling staff to add one.
async function requestStandingSaleDeedDocument(executor, deedId, actorUserId) {
  await executor.request().input("did", sql.Int, deedId).input("cb", sql.Int, actorUserId || null).query(`
    IF NOT EXISTS (SELECT 1 FROM dbo.CrmSalesDeedDocument WHERE SalesDeedId = @did AND IsMandatory = 1)
      INSERT INTO dbo.CrmSalesDeedDocument (SalesDeedId, DocumentType, Label, IsMandatory, Status, RequestedBy, RequestedAt, VersionNo, CreatedBy, CreatedAt)
      VALUES (@did, N'DeedDraft', N'Sale Deed Draft (Physical Legal Document)', 1, N'Requested', @cb, SYSDATETIME(), 1, @cb, SYSDATETIME())`);
}

async function maybeAutoCreateSalesDeed(pool, bookingId, actorUserId) {
  const existing = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT Id FROM dbo.CrmSalesDeed WHERE BookingId = @bid AND ISNULL(Status, '') <> 'Cancelled'");
  if (existing.recordset.length) return null;

  const gate = await getProjectSaleGate(pool, bookingId);
  if (!gate.requiresSaleDeed) return null;

  // Sale Deed is prepared after possession handover in the under-construction
  // workflow — agreement alone is not sufficient. Handover must be Completed
  // before the Sale Deed shell is created.
  const handover = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT TOP 1 Status FROM dbo.CrmHandover WHERE BookingId = @bid ORDER BY CreatedAt DESC");
  if (!handover.recordset.length || handover.recordset[0].Status !== "Completed") return null;

  const agreement = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT TOP 1 Id, Status FROM dbo.CrmAgreement WHERE BookingId = @bid ORDER BY CreatedAt DESC
  `);
  const agreementStatus = agreement.recordset[0]?.Status;
  // The same agreement rule as POST /crm/sales-deed.
  if (agreementStatus !== "Registered") return null;

  // Do not auto-create a Sales Deed if the loan financing is unresolved —
  // the deed would precede loan confirmation, creating a legal/accounting conflict.
  const loanErr = await checkLoanProcessingCleared(pool, bookingId);
  if (loanErr) {
    console.warn(`[crm-workflow] maybeAutoCreateSalesDeed skipped for booking ${bookingId}: ${loanErr}`);
    return null;
  }

  const booking = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT BookingNo, AssignedTo FROM dbo.CrmBooking WHERE Id = @bid");
  const bookingRow = booking.recordset[0];
  if (!bookingRow) return null;

  const deedNo = await getNextDocNumber(pool, "DEED", "DEED");
  let deedId;
  try {
    const result = await pool.request()
      .input("no",   sql.NVarChar(30), deedNo)
      .input("bid",  sql.Int, bookingId)
      .input("agid", sql.Int, agreement.recordset[0].Id)
      .input("note", sql.NVarChar(sql.MAX), `Auto-created — handover completed and AFS ${agreementStatus.toLowerCase()}`)
      .input("cb",   sql.Int, actorUserId || null)
      .query(`
        INSERT INTO dbo.CrmSalesDeed (DeedNo, BookingId, AgreementId, Status, Notes, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@no, @bid, @agid, 'Draft', @note, @cb, SYSDATETIME())
      `);
    deedId = result.recordset[0].Id;
    await requestStandingSaleDeedDocument(pool, deedId, actorUserId);
  } catch (e) {
    // Same race guard as every sibling maybeAutoCreate* in this file
    // (maybeAutoCreateAgreement, maybeAutoCreateLegalMilestone) — this one
    // was missing it. Two near-simultaneous triggers (Handover completion
    // and the milestone-settlement holdover call, see comment above) can
    // both pass the `existing` check above before either INSERTs; the
    // UNIQUE constraint on CrmSalesDeed.BookingId still prevents an actual
    // duplicate row, but without this catch the loser surfaced as a raw,
    // unhandled 500 instead of a clean no-op.
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique")) return null;
    throw e;
  }

  if (bookingRow.AssignedTo) {
    await emitNotification(pool, bookingRow.AssignedTo, "crm_sales_deed_ready",
      "Sales Deed Ready",
      `${deedNo} auto-created for booking ${bookingRow.BookingNo} — handover is complete. Fill in deed value, stamp duty, and registration details to proceed.`,
      deedId, "crm_sales_deed");
  }

  return { id: deedId, DeedNo: deedNo };
}

/**
 * Auto-advance step: the moment every payment milestone is Paid/Waived —
 * the "ON POSSESSION (LAST PAYMENT STAGE)" point in the workflow spec —
 * automatically generate the Possession invoice, instead of waiting for
 * staff to notice and click "Generate Invoice" manually. Idempotent: no-op
 * if a Possession invoice already exists for this booking. Fires alongside
 * maybeAutoCreateSalesDeed at every call site — both share the exact same
 * trigger condition (all milestones settled).
 */
// Auto-generation of Possession and Agreement invoices was removed — every
// invoice is now manual-only from the dedicated Invoice page, gated on the
// relevant Demand having been raised. See routes/crmInvoices.js.

// --- Single-field agreement-date negotiation loop -------------------------
// Replaces the old two-column (ProposedDateByCompany / ProposedDateByCustomer)
// design. One live field, ProposedDate, plus ProposedDateStatus tracking
// whose turn it is:
//   null                  -> nothing proposed yet, either side may open
//   PendingCustomerReview -> company just acted, waiting on customer
//   PendingCompanyReview  -> customer just acted, waiting on company
//   Matched               -> both sides landed on the same date
// Matched still does NOT write AgreementDate directly — same as the old
// design, it only opens the independent super_admin sign-off gate
// (DateApprovalStatus='Pending'). Only finalizeAgreementDate(), fired from
// the actual PUT /:id/date/approve endpoint once that sign-off completes,
// ever writes AgreementDate.

function agreementDateError(message, status) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// Propose a brand-new date, or revise the currently-pending one, from one
// side. `proposedBy` is 'Company' or 'Customer' — whichever side is taking
// this action right now. Enforces turn-taking: a side may act when nothing
// is pending yet (opening move) or when the status shows it's waiting on
// THEM to respond — never while waiting on the other side. Writes
// CrmAgreementDateHistory exactly as before (unchanged shape/consumers).
async function proposeAgreementDate(pool, agreementId, proposedBy, proposedDate, actorUserId) {
  // Same guard crmTransferDeed.js's proposeDate already enforces for its
  // sibling date-negotiation flow — this one never had it, so a backdated
  // date could sail through to CrmAgreementDateHistory with only a human
  // super_admin sign-off at finalizeAgreementDate left to catch it.
  if (proposedDate && String(proposedDate).slice(0, 10) < new Date().toISOString().slice(0, 10)) {
    throw agreementDateError("The agreement date can't be in the past", 400);
  }
  // UPDLOCK+HOLDLOCK: this turn-taking check is reachable from at least
  // four independent entry points on the same agreement (staff propose/
  // accept, staff proxy-propose/proxy-accept, and the customer portal's own
  // propose/accept) — two racing at once (e.g. staff proxy-accepts the
  // instant the customer independently accepts via the portal) could both
  // read the same "my turn" state before either write lands, producing two
  // CrmAgreementDateHistory rows and leaving ProposedDateStatus pointed at
  // the wrong side's turn. The lock only actually holds if the caller has
  // this running inside a transaction (every caller does, or is fixed to,
  // per this session's callers of proposeAgreementDate/acceptAgreementDate).
  const row = await pool.request().input("id", sql.Int, agreementId).query(`
    SELECT AgreementDate, DateApprovalStatus, ProposedDateStatus
    FROM dbo.CrmAgreement WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
  `);
  const ag = row.recordset[0];
  if (!ag) throw agreementDateError("Agreement not found", 404);
  if (ag.AgreementDate) throw agreementDateError("The agreement date is already confirmed", 400);
  if (ag.DateApprovalStatus === "Pending") throw agreementDateError("A proposed date is already awaiting approval", 400);

  const myTurnStatus = proposedBy === "Company" ? "PendingCompanyReview" : "PendingCustomerReview";
  if (ag.ProposedDateStatus && ag.ProposedDateStatus !== myTurnStatus) {
    throw agreementDateError("Waiting on the other side to respond to the current proposal", 400);
  }

  await pool.request()
    .input("agid", sql.Int, agreementId)
    .input("by",   sql.NVarChar(20), proposedBy)
    .input("pd",   sql.Date, proposedDate)
    .input("cb",   sql.Int, actorUserId || null)
    .query(`
      INSERT INTO dbo.CrmAgreementDateHistory (AgreementId, ProposedBy, ProposedDate, CreatedBy, CreatedAt)
      VALUES (@agid, @by, @pd, @cb, SYSDATETIME())
    `);

  const nextStatus = proposedBy === "Company" ? "PendingCustomerReview" : "PendingCompanyReview";
  await pool.request()
    .input("id", sql.Int, agreementId)
    .input("pd", sql.Date, proposedDate)
    .input("st", sql.NVarChar(30), nextStatus)
    .query(`
      UPDATE dbo.CrmAgreement SET ProposedDate = @pd, ProposedDateStatus = @st
      WHERE Id = @id
    `);

  return { status: nextStatus };
}

// The side it's currently waiting on accepts ProposedDate as-is (no
// re-typing the same date to force a "match"). Moves straight to 'Matched'
// and opens the super_admin sign-off gate, same as a same-date match did
// under the old two-column design. Returns true if this call is the one
// that just opened that gate.
async function acceptAgreementDate(pool, agreementId, acceptedBy) {
  // Same UPDLOCK+HOLDLOCK reasoning as proposeAgreementDate above.
  const row = await pool.request().input("id", sql.Int, agreementId).query(`
    SELECT AgreementDate, DateApprovalStatus, ProposedDate, ProposedDateStatus
    FROM dbo.CrmAgreement WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id
  `);
  const ag = row.recordset[0];
  if (!ag) throw agreementDateError("Agreement not found", 404);
  if (ag.AgreementDate) throw agreementDateError("The agreement date is already confirmed", 400);
  if (ag.DateApprovalStatus === "Pending") throw agreementDateError("A proposed date is already awaiting approval", 400);
  if (!ag.ProposedDate) throw agreementDateError("No proposed date to accept", 400);

  const myTurnStatus = acceptedBy === "Company" ? "PendingCompanyReview" : "PendingCustomerReview";
  if (ag.ProposedDateStatus !== myTurnStatus) {
    throw agreementDateError("It's not your turn to accept — the other side hasn't reviewed the current proposal yet", 400);
  }

  // Directly to 'Pending', not via approvalService.transition() — this is a
  // system event (an accept), not a user clicking "submit", and the
  // engine's own "Pending" transition expects a submitting user/role.
  await pool.request().input("id", sql.Int, agreementId)
    .query("UPDATE dbo.CrmAgreement SET ProposedDateStatus = 'Matched', DateApprovalStatus = 'Pending' WHERE Id = @id");
  // The date approval shares the agreement's approval log (same table) and
  // was set Pending without a "sent for approval" marker — so the agreement's
  // own earlier approvals counted toward the date approval's levels. A fresh
  // cycle marker makes it start at level 1, like every other submission.
  await require("./approvalService").restartApprovalCycle("crm-agreement-date", agreementId, null, null,
    `Agreement date accepted by the ${acceptedBy === "Company" ? "company" : "customer"} — sent for date approval`, pool);

  await pool.request()
    .input("agid", sql.Int, agreementId)
    .query(`
      INSERT INTO dbo.CrmAgreementApprovalLog (AgreementId, Action, ActorType, CreatedAt)
      VALUES (@agid, 'AgreementDateSubmittedForApproval', 'System', SYSDATETIME())
    `);

  return true;
}

// Fired from PUT /:id/date/approve once approvalService.transition() has
// confirmed the sign-off — actually writes AgreementDate and, per the
// workflow's APPROVAL FROM BOTH END -> DATE OF AGREEMENT -> MILESTONE
// chain, gives the "Agreement" payment milestone its due date for the
// first time (it had none until an agreement date genuinely existed).
async function finalizeAgreementDate(pool, agreementId) {
  const row = await pool.request().input("id", sql.Int, agreementId).query(`
    SELECT BookingId, ProposedDate FROM dbo.CrmAgreement WHERE Id = @id
  `);
  const ag = row.recordset[0];
  if (!ag) return null;

  const updated = await pool.request()
    .input("id", sql.Int, agreementId)
    .input("adt", sql.Date, ag.ProposedDate)
    .query(`UPDATE dbo.CrmAgreement SET AgreementDate = @adt
      WHERE Id = @id AND DateApprovalStatus = 'Approved' AND ProposedDateStatus = 'Matched'
        AND AgreementDate IS NULL AND ProposedDate IS NOT NULL`);
  if (!updated.rowsAffected?.some((count) => count > 0)) {
    throw Object.assign(new Error("The agreed date changed; refresh and try again"), { status: 409 });
  }

  await pool.request()
    .input("agid", sql.Int, agreementId)
    .query(`
      INSERT INTO dbo.CrmAgreementApprovalLog (AgreementId, Action, ActorType, CreatedAt)
      VALUES (@agid, 'AgreementDateConfirmed', 'System', SYSDATETIME())
    `);

  await pool.request()
    .input("bid", sql.Int, ag.BookingId)
    .input("adt", sql.Date, ag.ProposedDate)
    .query(`
      UPDATE dbo.CrmPaymentMilestone SET DueDate = @adt
      WHERE BookingId = @bid AND MilestoneName = 'Agreement' AND DueDate IS NULL AND Status = 'Pending'
    `);

  return ag.ProposedDate;
}

// PUT /:id/date/reject hard-resets the whole negotiation to NULL/NULL —
// confirmed behavior, matching what the old two-column design did.
async function resetAgreementDateNegotiation(pool, agreementId) {
  await pool.request().input("id", sql.Int, agreementId).query(`
    UPDATE dbo.CrmAgreement SET
      DateApprovalStatus = 'NotRequired', ProposedDate = NULL, ProposedDateStatus = NULL
    WHERE Id = @id
  `);
}

// Same 8-step whitelist as crmLegalMilestones.js's PUT /:id/:step — kept in
// sync manually (small, stable list) rather than requiring a cross-file
// import for a single array.
const LEGAL_MILESTONE_STEPS = [
  "DocCollection", "LegalReview", "Drafting", "InternalApproval",
  "DocShared", "MutualAgreement", "DirectorMeeting", "FinalExecution",
];

/**
 * Auto-tick a Legal Milestone step the instant its real-world equivalent
 * happens elsewhere in the Agreement lifecycle, instead of requiring staff
 * to separately click "Mark Complete" on the Legal Milestones page for
 * something that already just happened on the Agreement page. Every step
 * but one is wired to an unambiguous single source of truth:
 *   DocCollection     -> customer's Identity Proof document Verified
 *   LegalReview       -> Legal Executive assigned to the agreement (this
 *                        step is labeled "Legal Executive Assigned" in the
 *                        UI now — "Legal Review" never had a real trigger
 *                        of its own; assignment is the closest real event
 *                        and is the thing that actually gates the rest of
 *                        the workflow)
 *   Drafting          -> the Sale Agreement document itself uploaded
 *   InternalApproval  -> Agreement senior-approved
 *   DocShared         -> Agreement sent to customer
 *   MutualAgreement   -> Customer approved the agreement
 *   FinalExecution    -> Agreement marked Executed
 * DirectorMeeting has no digital equivalent — an in-person meeting leaves
 * no trace in this system — and stays manual-only (via the existing PUT
 * /:id/:step endpoint, still available for every step including this one).
 * No-op if the legal workflow hasn't been started for this booking yet, or
 * if the step is already Completed (idempotent — safe to call from
 * multiple trigger points, e.g. both /:id/approve's auto-send and
 * /:id/send-to-customer can fire DocShared).
 */
async function syncLegalMilestoneStep(pool, bookingId, step, actorUserId) {
  if (!LEGAL_MILESTONE_STEPS.includes(step)) return;

  const lm = await pool.request().input("bid", sql.Int, bookingId)
    .query(`SELECT Id, ${step}Status FROM dbo.CrmLegalMilestone WHERE BookingId = @bid`);
  if (!lm.recordset.length) return;
  const row = lm.recordset[0];
  if (row[`${step}Status`] === "Completed") return;

  await pool.request()
    .input("id", sql.Int, row.Id)
    .input("ub", sql.Int, actorUserId || null)
    .query(`
      UPDATE dbo.CrmLegalMilestone SET
        ${step}Done   = ISNULL(${step}Done, CAST(SYSDATETIME() AS DATE)),
        ${step}Status = 'Completed',
        ${step}Notes  = ISNULL(${step}Notes, 'Auto-synced from Agreement workflow'),
        UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
      WHERE Id = @id
    `);
  await recomputeLegalMilestoneCurrentStep(pool, row.Id);
}

/**
 * CurrentStep used to be advanced incrementally — "if CurrentStep equals
 * this step's own position, bump it by one" — which silently assumed every
 * step completes strictly in LEGAL_MILESTONE_STEPS order. In reality each
 * step is triggered by its own independent real-world event (Legal
 * Executive assignment, document upload, senior approval, customer
 * approval, execution...), and DocCollection specifically depends on the
 * customer's Identity Proof being verified — a non-mandatory document that
 * often never happens. The result: steps 2-8 could all show Completed while
 * CurrentStep stayed stuck at 1 forever, because the increment logic only
 * ever fires relative to whatever CurrentStep already was, and out-of-order
 * completion breaks that chain permanently.
 *
 * Recomputing CurrentStep from scratch — the position of the first
 * still-incomplete step — is correct regardless of completion order, and
 * is idempotent/safe to call after every single step update (manual or
 * auto-synced).
 *
 * Before computing CurrentStep, this also backfills any earlier step that
 * got skipped over. Two of the 8 steps' own trigger events can genuinely
 * never fire even on a booking that sails all the way to FinalExecution:
 *   - DocCollection's trigger (Identity Proof Verified) is deliberately
 *     NOT mandatory — see maybeAutoCreateAgreement()'s own comment: "the
 *     real gate ... is the actual Sale Agreement paper ... not this KYC
 *     document." Plenty of real agreements never collect/verify it.
 *   - LegalReview's trigger only fired on a later (re)assignment PUT, not
 *     when LegalExecutiveId was supplied directly at Agreement creation —
 *     a real gap, separately closed in crmAgreements.js POST /, but this
 *     still needs to self-heal any tracker that was already caught by it.
 * Either way, once a LATER step in the sequence is genuinely Completed, an
 * EARLIER one still sitting Pending cannot mean "not yet happened" — it can
 * only mean its own auto-sync trigger was skipped or missed. Left alone,
 * that permanently freezes CurrentStep at the first such gap, showing e.g.
 * "Document Collection pending" on a booking whose Agreement is already
 * fully Registered. Closing the gap here — the single place CurrentStep is
 * (re)computed — fixes every existing stuck tracker the next time anything
 * touches it, and stops new ones from ever freezing the same way.
 */
async function recomputeLegalMilestoneCurrentStep(pool, legalMilestoneId) {
  const stepStatusCols = LEGAL_MILESTONE_STEPS.map((s) => `${s}Status`).join(", ");
  const cur = await pool.request().input("id", sql.Int, legalMilestoneId)
    .query(`SELECT ${stepStatusCols} FROM dbo.CrmLegalMilestone WHERE Id = @id`);
  const row = cur.recordset[0];
  if (row) {
    const lastDoneIdx = LEGAL_MILESTONE_STEPS.reduce(
      (acc, s, i) => (row[`${s}Status`] === "Completed" ? i : acc), -1
    );
    const toBackfill = LEGAL_MILESTONE_STEPS
      .slice(0, lastDoneIdx)
      .filter((s) => row[`${s}Status`] !== "Completed");
    if (toBackfill.length) {
      const setClauses = toBackfill.map((s) =>
        `${s}Done = ISNULL(${s}Done, CAST(SYSDATETIME() AS DATE)), ` +
        `${s}Status = 'Completed', ` +
        `${s}Notes = ISNULL(${s}Notes, 'Auto-completed — a later step was already done, so this one must have happened too')`
      ).join(", ");
      await pool.request().input("id", sql.Int, legalMilestoneId)
        .query(`UPDATE dbo.CrmLegalMilestone SET ${setClauses} WHERE Id = @id`);
    }
  }

  const caseWhens = LEGAL_MILESTONE_STEPS
    .map((step, i) => `WHEN ${step}Status <> 'Completed' THEN ${i + 1}`)
    .join("\n        ");
  await pool.request().input("id", sql.Int, legalMilestoneId).query(`
    UPDATE dbo.CrmLegalMilestone SET
      CurrentStep = CASE
        ${caseWhens}
        ELSE ${LEGAL_MILESTONE_STEPS.length + 1}
      END,
      OverallStatus = CASE WHEN FinalExecutionStatus = 'Completed' THEN 'Completed' ELSE OverallStatus END
    WHERE Id = @id
  `);
}

/**
 * DocCollection and Drafting are both triggered by a CrmAgreementDocument
 * change (Verified / Uploaded respectively), and every document-touching
 * route already has the docId in hand but not always the BookingId — this
 * looks both up in one join and fires the right step, so call sites don't
 * each have to duplicate the DocumentType/Status matching logic. Safe to
 * call after ANY document status change; it's a no-op for document types
 * or statuses that don't map to a milestone step.
 */
async function syncLegalMilestoneFromDocument(pool, docId, actorUserId) {
  const row = await pool.request().input("id", sql.Int, docId).query(`
    SELECT d.DocumentType, d.Status, ag.BookingId
    FROM dbo.CrmAgreementDocument d
    JOIN dbo.CrmAgreement ag ON ag.Id = d.AgreementId
    WHERE d.Id = @id
  `);
  if (!row.recordset.length) return;
  const { DocumentType, Status, BookingId } = row.recordset[0];
  if (DocumentType === "IdentityProof" && Status === "Verified") {
    await syncLegalMilestoneStep(pool, BookingId, "DocCollection", actorUserId);
  } else if (DocumentType === "SaleAgreement" && ["Uploaded", "Submitted", "Verified"].includes(Status)) {
    await syncLegalMilestoneStep(pool, BookingId, "Drafting", actorUserId);
  }
}

// Redistributes the ₹ (and %) of every NOT-yet-settled milestone on a
// booking so they still sum to the booking's authoritative GrandTotal,
// while preserving each open milestone's relative weight. Two independent
// call sites feed this:
//   1. The booking's GrandTotal itself changes (rate correction, extra
//      charges, parking) — every open milestone is fair game.
//   2. Staff manually overrides one specific milestone's AmountDue — that
//      milestone is held fixed at its new value (fixedMilestoneId); only
//      the OTHER open ones get redistributed around it.
//   3. Milestone #1 (the booking amount) is fixed at whatever the customer
//      actually booked with — a real ₹ figure, not a plan percentage — right
//      when the schedule is first generated (generateMilestonesForBooking).
// Paid/Waived milestones are never touched — money already collected or
// formally waived can't retroactively change. Legacy milestones with no
// stored Percent (created before that column existed) fall back to the
// booking's actual Payment Plan Template's own percentages (matched by
// MilestoneNo) so a resync reproduces the plan's real shape (e.g.
// 10/15/20/20/15/15) instead of flattening everything into an even split.
// A genuine even split is the last-resort fallback only when no plan item
// exists either (booking has no PaymentPlanId, or it's a free-form schedule).
//
// Percent is deliberately stored as each open milestone's share of
// remainingTarget (grandTotal minus whatever's already settled), not of the
// original grandTotal — every settlement "restarts" the percentage basis
// onto what's actually still owed, so e.g. a booking amount of ₹5L against a
// ₹50L total leaves the remaining milestones' percentages summing to 100%
// of the ₹45L left, not 100% of the original ₹50L.
async function recalculateRemainingMilestones(poolOrTx, bookingId, { fixedMilestoneId } = {}) {
  const bkRes = await poolOrTx.request().input("bid", sql.Int, bookingId)
    .query("SELECT GrandTotal, TotalValue, PaymentPlanId FROM dbo.CrmBooking WHERE Id = @bid");
  const booking = bkRes.recordset[0];
  const grandTotal = Number(booking?.GrandTotal || booking?.TotalValue || 0);
  if (!grandTotal) return;

  const msRes = await poolOrTx.request().input("bid", sql.Int, bookingId)
    .query("SELECT Id, MilestoneNo, AmountDue, AmountPaid, [Percent], Status, ExtraChargeId, ParkingAllotmentId FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid ORDER BY MilestoneNo");
  const rows = msRes.recordset;
  if (!rows.length) return;

  let planPercentByNo = {};
  if (booking?.PaymentPlanId) {
    const planRes = await poolOrTx.request().input("pid", sql.Int, booking.PaymentPlanId)
      .query("SELECT MilestoneNo, [Percent] FROM dbo.CrmPaymentPlanTemplateItem WHERE PlanTemplateId = @pid");
    for (const r of planRes.recordset) planPercentByNo[r.MilestoneNo] = Number(r.Percent);
  }

  // Extra-charge/parking milestones are fixed line items (their AmountDue
  // comes straight from the charge itself), not %-based schedule steps —
  // treat them the same as Paid/Waived: excluded from the proportional pool
  // entirely, contributing their own AmountDue to settledTotal so the
  // %-based milestones redistribute onto what's actually left over.
  // Any milestone with real money already recorded against it (AmountPaid >
  // 0) must never have its AmountDue moved by a later redistribution, even
  // if its Status hasn't reached "Paid" yet.
  //
  // MilestoneNo 1 (the real ₹ Booking Amount) is ALWAYS excluded, not just
  // when Paid/AmountPaid>0 — this used to rely solely on the transient
  // fixedMilestoneId argument, which only protects it for the ONE call site
  // that passes it (generateMilestonesForBooking at creation, resync-
  // schedule on demand). Every OTHER trigger of this function — adding/
  // editing/releasing Parking or an Extra Charge, which now fold their value
  // into this same proportional pool instead of getting their own dedicated
  // milestone — calls it with no fixedMilestoneId at all. A freshly created,
  // still-unpaid Milestone 1 doesn't match any of the other isSettled
  // conditions either, so it was getting silently swept into the %-based
  // pool and reproportioned the moment Parking was added during booking
  // creation — a real, reproduced bug (₹20,000 became ₹20,386.14 the instant
  // a parking slot was attached, before the customer had paid anything).
  // Milestone 1 is a deliberate flat figure the customer agreed to, never a
  // percentage-of-total step the way Milestones 2+ are, so it must stay
  // fixed unconditionally — the only path allowed to change it is resync-
  // schedule's own explicit UPDATE, which runs before this function anyway.
  const isSettled = (r) =>
    ["Paid", "Waived"].includes(r.Status) || r.Id === fixedMilestoneId ||
    r.ExtraChargeId != null || r.ParkingAllotmentId != null ||
    Number(r.AmountPaid || 0) > 0 || Number(r.MilestoneNo) === 1;
  const settled = rows.filter(isSettled);
  const open = rows.filter((r) => !isSettled(r));
  if (!open.length) {
    // A one-row schedule (a plot sale paid in full, see landSaleSchedule) has
    // nothing else to absorb a change of total, so its single row follows
    // the total itself — unless money has already been recorded against it.
    const schedule = rows.filter((r) => r.ExtraChargeId == null && r.ParkingAllotmentId == null);
    const only = schedule.length === 1 ? schedule[0] : null;
    if (only && !["Paid", "Waived"].includes(only.Status) && !(Number(only.AmountPaid || 0) > 0)) {
      const fixedOthers = sumMoney(rows.filter((r) => r.Id !== only.Id), (r) => r.AmountDue);
      const amt = Math.max(0, Math.round((grandTotal - fixedOthers) * 100) / 100);
      await poolOrTx.request().input("id", sql.Int, only.Id).input("amt", sql.Decimal(18, 2), amt)
        .input("pct", sql.Decimal(5, 2), Math.round((amt / grandTotal) * 10000) / 100)
        .query("UPDATE dbo.CrmPaymentMilestone SET AmountDue = @amt, [Percent] = @pct, UpdatedAt = SYSDATETIME() WHERE Id = @id");
    }
    return;
  }

  const settledTotal = sumMoney(settled, (r) => r.AmountDue);
  const remainingTarget = Math.max(0, round2(grandTotal - settledTotal));
  // Weight priority per milestone: its own stored Percent (preserves any
  // prior redistribution or manual override) > the Payment Plan Template's
  // percentage for that milestone number > an even share as the last resort.
  const rawWeight = (r) => {
    if (r.Percent != null && Number(r.Percent) > 0) return Number(r.Percent);
    if (planPercentByNo[r.MilestoneNo] != null) return planPercentByNo[r.MilestoneNo];
    return null;
  };
  const weights = open.map(rawWeight);
  const knownSum = weights.reduce((s, w) => s + (w || 0), 0);
  const evenShare = knownSum > 0 ? knownSum / open.length : 100 / open.length;
  const resolvedWeights = weights.map((w) => w != null ? w : evenShare);
  const openPercentSum = resolvedWeights.reduce((s, w) => s + w, 0);
  // Shared split (bookingUnits.apportion): each open step's share by weight,
  // the last absorbing the rounding so the schedule sums exactly to Grand
  // Total — the same split the application form previews (planSchedule).
  const amounts = require("./bookingUnits").apportion(remainingTarget, openPercentSum > 0 ? resolvedWeights : open.map(() => 1));

  for (let i = 0; i < open.length; i++) {
    const r = open[i];
    const finalAmount = Math.max(0, amounts[i]);
    const percent = remainingTarget > 0 ? Math.round((finalAmount / remainingTarget) * 10000) / 100 : 0;

    await poolOrTx.request()
      .input("id", sql.Int, r.Id)
      .input("amt", sql.Decimal(18, 2), finalAmount)
      .input("pct", sql.Decimal(5, 2), percent)
      .query(`UPDATE dbo.CrmPaymentMilestone SET AmountDue = @amt, [Percent] = @pct, UpdatedAt = SYSDATETIME() WHERE Id = @id`);
  }
}

// Parking/Extra Charges added to a booking now fold their ₹ value straight
// into the shared %-based milestones (via recalculateRemainingMilestones)
// instead of getting a dedicated milestone of their own — see crmParking.js/
// crmExtraCharges.js. Once blended that way, a payment against e.g.
// "Foundation" is part-unit/part-parking/part-extra-charge; there's no way
// to isolate "which rupee paid for the parking slot specifically". The only
// honest, unambiguous answer is booking-wide: nothing riding on the shared
// total can be considered settled until the WHOLE total is — so this is the
// single source of truth for "has this charge been paid" wherever a charge
// has no dedicated milestone of its own (edit-lock, release-lock, matrix
// display). Bookings that still have a legacy dedicated milestone (created
// before this change) keep using that milestone's own Status instead — see
// the ParkingAllotmentId/ExtraChargeId lookup each caller does first.
async function isBookingFullySettled(pool, bookingId) {
  // Count milestones that are neither Paid nor Waived — zero means fully
  // settled. Using a count (same gate as maybeAutoCreateSalesDeed) instead
  // of SUM(AmountPaid) >= GrandTotal so that Waived milestones (AmountPaid=0
  // but excluded from the obligation) don't permanently prevent settlement.
  const r = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT
      COUNT(*) AS Total,
      SUM(CASE WHEN Status IN ('Paid', 'Waived') THEN 1 ELSE 0 END) AS SettledCount
    FROM dbo.CrmPaymentMilestone
    WHERE BookingId = @bid
  `);
  const row = r.recordset[0];
  if (!row || !row.Total) return false;
  return Number(row.Total) === Number(row.SettledCount);
}

// Keeps CrmParkingAllotment.PaymentStatus (the column the Parking Matrix /
// Parking Booking pages actually read) in sync with the derived booking-wide
// settled state above. Only touches BookingId-linked rows — standalone
// parking sales (BookingId IS NULL) manage their own PaymentStatus via a
// direct mark-paid action and have no milestone/blended-total concept at
// all, see migration 219.
async function syncParkingPaymentStatus(pool, bookingId) {
  const settled = await isBookingFullySettled(pool, bookingId);
  await pool.request()
    .input("bid", sql.Int, bookingId)
    .input("st", sql.NVarChar(20), settled ? "Paid" : "Pending")
    .query(`UPDATE dbo.CrmParkingAllotment SET PaymentStatus = @st WHERE BookingId = @bid AND IsActive = 1`);
}

// Admin-editable commission tiers (dbo.CrmBrokerageRateTier — see
// crmBrokerageRateTiers.js) — used only as a fallback default when the
// Application/Booking didn't carry an explicit BrokerageRatePercent
// override. Was previously a hardcoded 2%-under-1Cr / 1%-at-1Cr+ pair of JS
// constants; now a real, queryable master so the thresholds/rates can
// change without a code deploy. Falls back to the same 2% default the old
// constants used if no active tier matches (misconfigured/empty table) —
// never silently computes a 0%/null rate.
async function tierBrokeragePercent(pool, dealValue) {
  const value = Number(dealValue) || 0;
  const result = await pool.request().input("val", sql.Decimal(18, 2), value).query(`
    SELECT TOP 1 RatePercent
    FROM dbo.CrmBrokerageRateTier
    WHERE IsActive = 1 AND MinDealValue <= @val AND (MaxDealValue IS NULL OR MaxDealValue > @val)
    ORDER BY MinDealValue DESC
  `);
  return result.recordset[0]?.RatePercent != null ? Number(result.recordset[0].RatePercent) : 2;
}

/**
 * Auto-advance step: the moment a booking's first payment milestone is fully
 * Paid, a broker selected at Application/Booking stage automatically gets
 * one or more CrmBrokerageMaster tranche rows, shaped by the booking's own
 * BrokeragePaymentPlan (OneTime/TwoPart/AgreementOnly — see
 * buildBrokerageTranches below), not tied to the customer's own payment
 * milestone schedule. ComputedAmount is the broker's real commission rate
 * applied to the deal value (unit + parking + extras, GST excluded).
 * TwoPart/AgreementOnly tranches gated on the Agreement start locked and are
 * released by maybeUnlockBrokerageOnAgreementExecuted once it's Executed.
 * Idempotent: no-op if the booking has no BrokerId, or brokerage rows
 * already exist for it (still available as crmBrokerage.js POST / for
 * bookings that never had a broker picked up front).
 * Call site: createReceiptForMilestone in crmPayments.js, gated additionally
 * on this being Milestone #1 specifically — the other auto-advance guards in
 * this file react to "all milestones settled", not milestone 1 alone, so
 * this can't reuse their trigger condition.
 */
// BrokeragePaymentPlan on CrmBooking decides how the commission is split
// into payable tranches — replaces the old always-one-tranche-per-milestone
// behavior, which both mis-scoped the total (see totalBrokerageAmount
// below) and paid brokers on a schedule nobody actually asked for.
//   'OneTime'       - single tranche, unlocked immediately (same trigger
//                      point as always: Milestone #1 / booking amount paid).
//   'TwoPart'       - half unlocked immediately (booking amount paid),
//                      other half locked until the Agreement is Executed.
//   'AgreementOnly' - single tranche, locked until the Agreement is
//                      Executed (created now so it's visible/tracked, but
//                      not payable until then).
function buildBrokerageTranches(plan, totalAmount, agreementExecuted) {
  if (plan === "TwoPart") {
    const first = round2(totalAmount / 2);
    const second = round2(totalAmount - first);
    return [
      { label: "Booking", amount: first, gate: "Booking", locked: false },
      { label: "Agreement", amount: second, gate: "Agreement", locked: !agreementExecuted },
    ];
  }
  if (plan === "AgreementOnly") {
    return [{ label: "Agreement", amount: round2(totalAmount), gate: "Agreement", locked: !agreementExecuted }];
  }
  // OneTime (default, and fallback for any unrecognized value)
  return [{ label: "Full", amount: round2(totalAmount), gate: "Booking", locked: false }];
}

async function maybeAutoCreateBrokerage(pool, bookingId, actorUserId) {
  const booking = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT BrokerId, BrokerageRatePercent, BrokeragePaymentPlan, TotalValue,
           ParkingTotal, ExtraChargesTotal, AssignedTo, BookingNo
    FROM dbo.CrmBooking WHERE Id = @bid
  `);
  const bk = booking.recordset[0];
  if (!bk || !bk.BrokerId) return null;

  const existing = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT Id FROM dbo.CrmBrokerageMaster WHERE BookingId = @bid");
  if (existing.recordset.length) return null;

  const broker = await pool.request().input("brid", sql.Int, bk.BrokerId)
    .query("SELECT LHeadId, LHeadName, LHeadPhone FROM dbo.AccountHeadMaster WHERE LHeadId = @brid AND LHeadType = 'BR'");
  if (!broker.recordset.length) return null;
  const brk = broker.recordset[0];

  // Commission is rate% of the whole deal the broker actually closed —
  // unit price + parking + extras — but NOT GrandTotal, because GrandTotal
  // also folds in GST, and GST is a statutory pass-through the seller
  // collects on the government's behalf, not revenue the broker should be
  // cut in on. (TotalValue alone previously under-counted the deal by
  // leaving parking/extras out entirely — see booking 41, where the old
  // per-milestone schedule's real total was TotalValue + ParkingTotal,
  // confirmed against CrmPaymentMilestone.AmountDue sums.)
  const dealValue = sumMoney([bk.TotalValue, bk.ParkingTotal, bk.ExtraChargesTotal]);
  const totalPercent = bk.BrokerageRatePercent != null ? Number(bk.BrokerageRatePercent) : await tierBrokeragePercent(pool, dealValue);
  const totalBrokerageAmount = Math.round(dealValue * totalPercent) / 100;
  if (totalBrokerageAmount <= 0) return null;

  const plan = ["OneTime", "TwoPart", "AgreementOnly"].includes(bk.BrokeragePaymentPlan)
    ? bk.BrokeragePaymentPlan : "OneTime";

  // Only relevant for TwoPart's second half / AgreementOnly — a booking
  // that's fast-tracked and already has an Executed/Registered agreement by
  // the time Milestone #1 clears shouldn't sit needlessly locked.
  const agr = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT TOP 1 Status FROM dbo.CrmAgreement WHERE BookingId = @bid ORDER BY CASE WHEN Status = 'Cancelled' THEN 1 ELSE 0 END, Id DESC");
  const agreementExecuted = ["Executed", "Registered"].includes(agr.recordset[0]?.Status);

  const tranches = buildBrokerageTranches(plan, totalBrokerageAmount, agreementExecuted);

  // All-or-nothing: a failure partway through used to leave whatever
  // tranches had already been inserted sitting in the DB as a permanent,
  // incomplete (and confusing) partial schedule — exactly the kind of
  // silent data corruption a broker-payout calculation can never tolerate.
  // A single transaction makes a mid-loop failure roll back cleanly instead.
  let ids;
  const tx = new sql.Transaction(pool);
  try {
    await tx.begin();
    ids = [];
    for (const t of tranches) {
      const result = await new sql.Request(tx)
        .input("bid",   sql.Int,           bookingId)
        .input("brid",  sql.Int,           brk.LHeadId)
        .input("name",  sql.NVarChar(200), brk.LHeadName)
        .input("con",   sql.NVarChar(20),  brk.LHeadPhone || null)
        .input("rt",    sql.NVarChar(20),  "Percentage")
        .input("rv",    sql.Decimal(18,2), totalPercent)
        .input("camt",  sql.Decimal(18,2), t.amount)
        .input("tranche", sql.NVarChar(30), t.label)
        .input("gate",  sql.NVarChar(20),  t.gate)
        .input("lock",  sql.Bit,           t.locked ? 1 : 0)
        .input("notes", sql.NVarChar(sql.MAX), `Auto-created — ${plan} plan, ${t.label} tranche`)
        .input("cb",    sql.Int,           actorUserId || null)
        .query(`
          INSERT INTO dbo.CrmBrokerageMaster
            (BookingId, BrokerId, BrokerName, BrokerContact, RateType, RateValue, ComputedAmount, NetPayable, TrancheLabel, UnlockGate, IsLocked, Status, Notes, CreatedBy, CreatedAt)
          OUTPUT INSERTED.Id
          VALUES (@bid, @brid, @name, @con, @rt, @rv, @camt, @camt, @tranche, @gate, @lock, 'Pending', @notes, @cb, SYSDATETIME())
        `);
      ids.push(result.recordset[0].Id);
    }
    await tx.commit();
  } catch (e) {
    try { await tx.rollback(); } catch { /* transaction may already be aborted */ }
    // Race with another milestone-paid trigger reaching here concurrently —
    // same UNIQUE(BookingId)-loses-the-race pattern as maybeAutoCreateAgreement.
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique")) return null;
    throw e;
  }

  if (bk.AssignedTo) {
    await emitNotification(pool, bk.AssignedTo, "crm_brokerage_ready",
      "Brokerage Schedule Created",
      `Brokerage (${plan}) auto-created for booking ${bk.BookingNo} — ${ids.length} tranche(s) for broker ${brk.LHeadName}.`,
      ids[0], "crm_brokerage");
  }

  return { ids };
}

/**
 * Unlocks the Agreement-gated brokerage tranche(s) — TwoPart's second half,
 * or AgreementOnly's single tranche — the moment a booking's Agreement is
 * marked Executed. No-op if there's no such row (OneTime plan, no broker,
 * or the tranche is already unlocked).
 * Call site: wherever CrmAgreement.Status transitions to 'Executed'
 * (mark-executed route in crmAgreement.js).
 */
async function maybeUnlockBrokerageOnAgreementExecuted(pool, bookingId) {
  await pool.request().input("bid", sql.Int, bookingId).query(`
    UPDATE dbo.CrmBrokerageMaster SET IsLocked = 0
    WHERE BookingId = @bid AND UnlockGate = 'Agreement' AND IsLocked = 1
  `);
}

// Auto-generation of the Booking invoice was removed — it's now manual-only
// from the dedicated Invoice page, gated on the Booking milestone's Demand
// having been raised. See routes/crmInvoices.js.

/**
 * Loan Processing gate — this stage only exists at all for a booking that
 * has actually been marked Loan-Financed. Self-funded bookings, and
 * bookings where financing type hasn't been declared yet, never had a loan
 * to process in the first place, so they clear immediately — declaring
 * financing type is not itself a prerequisite for the Deed. Only once a
 * booking is explicitly Loan-Financed does it need the loan to actually be
 * Sanctioned or Disbursed before the Deed (and everything after it: Query
 * Payment, Registry) can proceed. Returns null when cleared, or a
 * human-readable reason string when not.
 */
async function checkLoanProcessingCleared(pool, bookingId) {
  const result = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT b.FinancingType,
           -- the booking's live loan, newest first (a closed one — e.g. a
           -- previous owner's, after a resale — never counts)
           (SELECT TOP 1 l.SanctionStatus FROM dbo.CrmLoanDetail l
             WHERE l.BookingId = b.Id AND ISNULL(l.SanctionStatus, N'') <> N'Closed' ORDER BY l.Id DESC) AS SanctionStatus,
           (SELECT COUNT(*) FROM dbo.CrmLoanDetail l
             WHERE l.BookingId = b.Id AND ISNULL(l.SanctionStatus, N'') <> N'Closed') AS LoanCount,
           -- the full price already paid (verified money) — the same "dues cleared" rule as Handover / Possession
           CAST(CASE WHEN ${bookingFullyFundedSql("b.Id")} THEN 1 ELSE 0 END AS BIT) AS FullyFunded
    FROM dbo.CrmBooking b
    WHERE b.Id = @bid
  `);
  const row = result.recordset[0];
  if (!row) return "Booking not found";
  if (row.FinancingType !== "LoanFinanced") return null;
  // The loan only exists to pay the price: once the buyer has paid it in full, there is nothing left for the bank to
  // fund, so the loan no longer holds the booking back.
  if (row.FullyFunded) return null;
  if (!Number(row.LoanCount)) {
    return "This booking is marked Loan financed, but no loan is recorded — add it on the Loan Tracking page (it must be Sanctioned or Disbursed), or set the financing type to Self funded on Customer Bank Details if the buyer isn't taking a loan.";
  }
  if (!["Sanctioned", "Disbursed"].includes(row.SanctionStatus)) {
    return `Loan must be Sanctioned or Disbursed before this stage can proceed (currently '${row.SanctionStatus || "Not Applied"}') — update it on the Loan Tracking page.`;
  }
  return null;
}

/**
 * No Objection Certificate is a SINGLE step per booking, not two independent
 * ones — the bank's NOC (releasing its charge on the unit) and the
 * developer's NOC (confirming no outstanding dues) serve the same purpose
 * in this business's actual process: clearing the booking to proceed to
 * Possession/Handover. A booking gets exactly one, never both — which one
 * is decided by how the booking is financed, not by free user choice.
 *
 * Resolution order:
 *   1. If a non-Rejected CrmNoc row already exists for this booking, that
 *      row's type IS the answer — real work already happened under it, so
 *      the resolution must never contradict data already on file (this is
 *      also what protects a booking whose financing was recorded loosely,
 *      e.g. a stray/incomplete CrmLoanDetail row, from having its already-
 *      requested NOC hidden or mismatched).
 *   2. Otherwise, derive it the same way IsLoanFinanced is derived
 *      everywhere else in the legal chain: FinancingType = 'LoanFinanced',
 *      OR an active loan on file (CrmLoanDetail with SanctionStatus NOT IN
 *      ('NotApplied','Rejected') — a rejected/never-applied loan record
 *      leaves no real lender charge to clear) → 'Bank'; otherwise
 *      'Organisation'.
 *
 * Returns { nocType: 'Bank'|'Organisation', isLoanFinanced: boolean }.
 */
async function resolveNocType(pool, bookingId) {
  const row = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT TOP 1 n.NocType
    FROM dbo.CrmNoc n
    WHERE n.BookingId = @bid AND n.Status <> 'Rejected'
    ORDER BY n.CreatedAt DESC
  `);
  if (row.recordset.length) {
    return { nocType: row.recordset[0].NocType, isLoanFinanced: row.recordset[0].NocType === "Bank" };
  }
  const b = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT
      CASE WHEN b.FinancingType = 'LoanFinanced' OR EXISTS (
        SELECT 1 FROM dbo.CrmLoanDetail ld WHERE ld.BookingId = b.Id
          AND ld.SanctionStatus NOT IN ('NotApplied', 'Rejected', 'Closed')
      ) THEN 1 ELSE 0 END AS IsLoanFinanced
    FROM dbo.CrmBooking b WHERE b.Id = @bid
  `);
  const isLoanFinanced = b.recordset[0]?.IsLoanFinanced === 1;
  return { nocType: isLoanFinanced ? "Bank" : "Organisation", isLoanFinanced };
}

/**
 * Resolves whether a booking's OC/CC (Occupancy/Completion Certificate)
 * gate is cleared — the single place every consumer (Pre-Possession,
 * Possession Notice, Legal Milestones, and the GST exemption check) should
 * call instead of hand-rolling the same lookup, so they can never drift out
 * of sync with each other (mirrors resolveNocType above).
 *
 * CrmOccupancyCertificate can now hold either a project-wide blanket row
 * (BlockId IS NULL) or a block-specific row (see migration 447) — a large
 * project can have some finished, ready-to-move blocks and others still
 * under construction, and each needs its own OC/CC status rather than one
 * blanket flag for the whole project. A block's own cert is authoritative
 * over the project's blanket one: if Block A has its own Received OC, that
 * booking is cleared even if the project's overall blanket row is still
 * Applied — a finished block doesn't have to wait for the rest of a large
 * project to catch up.
 *
 * certType: pass 'OC' | 'CC' | 'OC+CC' to check one specific type, or omit
 * (null) to check "any of OC/CC/OC+CC is Received" — used by the GST
 * exemption check, where either certificate satisfies Schedule III Entry 5
 * (whichever of OC or CC came first).
 *
 * Returns { received, source: 'block'|'project'|null, receivedDate, certType, certRow }.
 */
// A sent possession notice past its response date (a CrmPossessionNotice aliased n).
const NOTICE_RESPONSE_OVERDUE_SQL = "n.Status = 'Sent' AND n.ResponseDeadline < CAST(SYSDATETIME() AS DATE)";
const OC_CC_NOT_ISSUED = "the Occupancy or Completion Certificate for this unit's project or block has not been issued yet";
function bookingOcCcApplySql(alias = "b", outAlias = "occc") {
  return `OUTER APPLY (
    SELECT
      CASE
        WHEN ISNULL(v.BlockCount, 0) > 0 THEN v.Received
        WHEN ISNULL(pk.BlockCount, 0) > 0 THEN CASE WHEN pk.CoveredCount = pk.BlockCount THEN 1 ELSE 0 END
        ELSE ISNULL(v.Received, 0)
      END AS HasReceived,
      CASE
        WHEN ISNULL(v.BlockCount, 0) > 0 THEN v.ReceivedDate
        WHEN ISNULL(pk.BlockCount, 0) > 0 THEN CASE WHEN pk.CoveredCount = pk.BlockCount THEN pk.LastDate END
        ELSE v.ReceivedDate
      END AS ReceivedDate,
      CASE
        WHEN ISNULL(v.BlockCount, 0) > 0 THEN v.Source
        WHEN ISNULL(pk.BlockCount, 0) > 0 THEN 'block'
        ELSE v.Source
      END AS OccSource
    FROM dbo.vw_CrmBookingOcCc v
    OUTER APPLY (
      SELECT COUNT(*) AS BlockCount, SUM(ISNULL(bv.Covered, 0)) AS CoveredCount, MAX(bv.CoveredDate) AS LastDate
      FROM (
        SELECT ps.BlockId
        FROM dbo.CrmParkingAllotment pa
        JOIN dbo.ParkingSlot ps ON ps.Id = pa.ParkingSlotId
        WHERE pa.BookingId = ${alias}.Id AND pa.IsActive = 1 AND ps.BlockId IS NOT NULL
        UNION
        SELECT ${alias}.BlockId
        WHERE ${alias}.UnitId IS NULL AND ${alias}.BlockId IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM dbo.CrmParkingAllotment pa2
            JOIN dbo.ParkingSlot ps2 ON ps2.Id = pa2.ParkingSlotId
            WHERE pa2.BookingId = ${alias}.Id AND pa2.IsActive = 1 AND ps2.BlockId IS NOT NULL
          )
      ) pblocks
      LEFT JOIN dbo.vw_CrmBlockOcCc bv ON bv.BlockId = pblocks.BlockId
    ) pk
    WHERE v.BookingId = ${alias}.Id
  ) ${outAlias}`;
}
async function resolveOcCcGate(pool, bookingId, certType = null) {
  // One rule: vw_CrmBookingOcCc for unit/plot blocks + inline parking-slot
  // block check via bookingOcCcApplySql so parking-only bookings resolve against
  // their slot block's certificate immediately even before view migration 752.
  const r = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT occc.HasReceived AS Received, occc.ReceivedDate, occc.OccSource AS Source
    FROM dbo.CrmBooking b
    ${bookingOcCcApplySql("b", "occc")}
    WHERE b.Id = @bid
  `);
  const row = r.recordset[0];
  if (!row || row.Received !== 1) return { received: false, source: null, receivedDate: null, certType: null, certRow: null };
  return { received: true, source: row.Source, receivedDate: row.ReceivedDate, certType: null, certRow: null };
}

// A locked Welcome Call checklist asserts specific facts were verified with
// the customer — including, via its conditional items, that parking/extra
// charges/co-applicant details are confirmed. Mutating any of those after
// the checklist is Submitted/locked would leave it silently claiming
// "verified" for a fact nobody re-checked. Shared by crmCoApplicant.js,
// crmParking.js, and crmExtraCharges.js so every module with a dedicated
// checklist item gets the same re-validation, not just the first one fixed.
async function assertWelcomeChecklistUnlocked(pool, bookingId) {
  const r = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT IsLocked FROM dbo.CrmWelcomeCallSubmission WHERE BookingId = @bid");
  if (r.recordset[0]?.IsLocked) {
    return "The welcome call verification checklist for this booking is already submitted and locked. Reopen it on the Welcome Calls page before making this change.";
  }
  return null;
}

// Pre-Possession's status, from its three checks and whether the booking is fully funded. The one rule for saving a
// check and for the refresh below.
const prePossessionStatusSql = ({ funded, doc, qc, util }) => `CASE
    WHEN ${funded} AND ${doc} = 1 AND ${qc} = 1 AND ${util} = 1 THEN 'Ready'
    WHEN ${funded} OR ${doc} = 1 OR ${qc} = 1 OR ${util} = 1 THEN 'InProgress'
    ELSE 'Pending' END`;

// Money moves after the last time someone saved the checklist, so the saved status can be out of date. Brought up to
// date at every gate that reads it, and hourly. Blocked is an operator's decision and is left alone.
async function refreshPrePossessionStatus(executor, bookingId = null) {
  const live = prePossessionStatusSql({ funded: bookingFullyFundedSql("p.BookingId"), doc: "p.DocumentationCheck", qc: "p.QualityInspectionCheck", util: "p.UtilityReadinessCheck" });
  const r = await executor.request().input("bid", sql.Int, bookingId).query(`
    UPDATE p SET Status = x.Live, UpdatedAt = SYSDATETIME()
    FROM dbo.CrmPrePossession p
    JOIN dbo.CrmBooking b ON b.Id = p.BookingId
    CROSS APPLY (SELECT ${live} AS Live) x
    WHERE p.Status <> N'Blocked' AND p.Status <> x.Live AND b.IsActive = 1 AND (@bid IS NULL OR p.BookingId = @bid)`);
  return r.rowsAffected?.[0] || 0;
}


// ── The agreement's steps: when each is done ─────────────────────────────────
// The one place these rules live. The Agreement page (its bar, list and next step) and the Legal Milestones journey
// both read the flags built here (D_<key> = 1 when done); each screen passes the column names it has. A step opens once
// the one before it is done; an executed agreement has every step up to execution done, whatever an older record lacks.
const AGREEMENT_STEP_KEYS = ["agrInit", "agrLegal", "agrPapers", "agrSenior", "agrSent", "agrCustomer", "agrDate", "agrExecuted"];
/** c: { legal, senior, sent, customer, date, status, papersAsked, papersIn } — SQL expressions for those values.
 *  Returns [{ key, done }] (SQL conditions) for the steps up to execution, in order. */
function agreementStepConditions(c) {
  const executed = `ISNULL(${c.status}, '') IN ('Executed', 'Registered')`;
  const senior = `ISNULL(${c.senior}, '') = 'Approved'`;
  const own = {
    agrInit: "1 = 1",
    agrLegal: `${c.legal} IS NOT NULL`,
    agrPapers: `(ISNULL(${c.papersAsked}, 0) > 0 AND ISNULL(${c.papersIn}, 0) = ISNULL(${c.papersAsked}, 0)) OR ${senior}`,
    agrSenior: senior,
    agrSent: `${c.sent} IS NOT NULL`,
    agrCustomer: `ISNULL(${c.customer}, '') = 'Approved'`,
    agrDate: `${c.date} IS NOT NULL`,
    agrExecuted: executed,
  };
  return AGREEMENT_STEP_KEYS.map((key) => ({ key, done: `(${own[key]}) OR ${executed}` }));
}
/** The same steps as SELECT columns (D_<key>, 1 = done), plus D_agrRegistered for the Agreement page's last step. */
function agreementStepFlagsSql(c) {
  const flag = (cond) => `CAST(CASE WHEN ${cond} THEN 1 ELSE 0 END AS INT)`;
  return [...agreementStepConditions(c).map((st) => `${flag(st.done)} AS D_${st.key}`),
    `${flag(`ISNULL(${c.status}, '') = 'Registered'`)} AS D_agrRegistered`].join(",\n    ");
}

module.exports = { AGREEMENT_STEP_KEYS, agreementStepConditions, agreementStepFlagsSql, NOTICE_RESPONSE_OVERDUE_SQL, OC_CC_NOT_ISSUED, bookingOcCcApplySql, directTrackSql, prePossessionStatusSql, refreshPrePossessionStatus, requireNotMidApproval, releaseBookingInventoryLines,
  assertWelcomeChecklistUnlocked,
  resolveNocType,
  resolveOcCcGate,
  validateAgreementPreparationPrerequisites,
  maybeAutoCreateAgreement,
  startReadyAgreements,
  maybeAutoCreateLegalMilestone,
  maybeAutoCreateSalesDeed, requestStandingSaleDeedDocument,
  getProjectSaleGate,
  maybeAutoCreateBrokerage,
  maybeUnlockBrokerageOnAgreementExecuted,
  proposeAgreementDate,
  acceptAgreementDate,
  finalizeAgreementDate,
  resetAgreementDateNegotiation,
  syncLegalMilestoneStep,
  syncLegalMilestoneFromDocument,
  recomputeLegalMilestoneCurrentStep,
  checkLoanProcessingCleared,
  requireActiveBooking,
  requireApprovedBooking,
  recalculateRemainingMilestones,
  isLegalWorkStarted,
  isSaleDeedRegistered,
  isBookingPastFirstApproval,
  isBookingFullySettled,
  syncParkingPaymentStatus,
};
