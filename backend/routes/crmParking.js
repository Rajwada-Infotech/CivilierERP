const express = require("express");
const { round2, sumMoney, unitPrice } = require("../services/bookingUnits");
const { parseId } = require("../middleware/validateRequest");
const { CrmStatus } = require("../constants/crmStatuses");
const router = express.Router();
// Project access: a restricted user gets 403 on records outside their projects.
{ const { crmProjectGuards, crmViaBookingSql } = require("../services/projectScope"); crmProjectGuards(router, crmViaBookingSql("CrmParkingAllotment", { withApplication: true })); }
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { actorId } = require("../services/saAccess");
const { logCrmAudit } = require("../services/crmAudit");
const { guardAndConvertHold, placeHoldIfNeeded, releaseHold } = require("../services/crmHoldService");
const { getNextDocNumber } = require("../services/docNumber");
const { postCrmParkingPaymentToGL } = require("../services/crmLedger");
const { recordGLPosting } = require("../services/approvalService");
const { recalculateRemainingMilestones, isLegalWorkStarted, isSaleDeedRegistered, isBookingPastFirstApproval, requireActiveBooking, isBookingFullySettled, syncParkingPaymentStatus, requireNotMidApproval, assertWelcomeChecklistUnlocked } = require("../services/crmWorkflowGuards");
const { createAmendmentRequest } = require("../services/crmAmendments");
const { recalculateBookingGst, getHsnRate, resolveUnitParkingHsn, gstOn } = require("../services/crmGst");
const { bumpCacheVersion } = require("../redis");
const { sortNatural } = require("../utils/routeHelpers");

function invalidateParkingMasterCaches() {
  bumpCacheVersion("parking-slot-master").catch(() => {});
  bumpCacheVersion("parking-master").catch(() => {});
}

router.use(apiRateLimit);
router.use(authMiddleware);

// Recomputes CrmBooking.ParkingTotal/ExtraChargesTotal/GrandTotal AND the
// fixed HSN-driven GST (which re-prices every active parking allotment to
// the resolved Unit+Parking bracket rate — see crmGst.js) from the live
// allotment/extra-charge rows — never trust an incrementally maintained
// running total, always re-derive from source rows so it can't drift. Only
// meaningful for unit-linked allotments (BookingId set) — a standalone
// parking-only sale has no CrmBooking to roll into.
async function rollupBookingTotals(pool, bookingId) {
  if (bookingId == null) return;
  const gst = await recalculateBookingGst(pool, bookingId);

  // GrandTotal just moved — every not-yet-settled milestone's ₹/% needs to
  // be re-derived against the new (truly final, post-repricing) total, or
  // the payment schedule silently stops adding up to what the customer
  // actually owes. Must run AFTER recalculateBookingGst, not before — it
  // reprices parking and can itself move GrandTotal again.
  await recalculateRemainingMilestones(pool, bookingId);

  return gst ? { parkingTotal: gst.parkingTotal, extraTotal: gst.extraChargesTotal, grandTotal: gst.grandTotal } : { parkingTotal: 0, extraTotal: 0, grandTotal: 0 };
}

// A slot can only ever back one active allotment at a time — same rule as a
// unit only ever having one active (non-Cancelled/Rejected) booking.
//
// `db` must be the active transaction (tx.request()), NOT the bare pool.
// The WITH (UPDLOCK, ROWLOCK) hint turns the availability check into a
// lock-acquisition step: the first concurrent request acquires an exclusive
// lock on the matched row (or a key-range lock when no row exists yet),
// blocking any second concurrent request from passing the same check until
// the first transaction commits. Without this, two simultaneous requests
// for the same slot can both read 0 rows and both proceed to INSERT —
// the exact race that was already fixed for Unit bookings in
// services/crmEntityCreation.js (see the UPDLOCK comment there).
async function assertSlotAvailable(db, parkingSlotId) {
  if (parkingSlotId === null || parkingSlotId === undefined) return;
  const existing = await db.request().input("sid", sql.Int, parkingSlotId)
    .query("SELECT Id FROM dbo.CrmParkingAllotment WITH (UPDLOCK, ROWLOCK) WHERE ParkingSlotId = @sid AND IsActive = 1");
  if (existing.recordset.length) {
    const err = new Error("This parking slot is already allotted");
    err.status = 409;
    throw err;
  }
}

function parkingError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// Server-side enforcement of "slot-wise, always" for every ParkingType —
// quantity-only sales (no ParkingSlotId) are no longer supported at all,
// including for a type with zero ParkingSlot rows entered yet. Previously
// that zero-inventory case was silently allowed to sell by count as a
// fallback; that let staff sell "phantom" parking with no slot on record
// before Ops had even set up the physical inventory. Now a type with no
// slots simply cannot be sold until slots exist — GET /available already
// reports HasSlots: false for that case, which the wizard and the
// standalone Parking Booking screen use to grey the option out entirely
// (see CrmApplication.tsx ParkingSelectionStep and CrmParkingBooking.tsx)
// before a request ever reaches this check.
function assertSlotSelected(parkingType, parkingSlotId) {
  if (parkingSlotId !== null && parkingSlotId !== undefined) return;
  throw parkingError(`${parkingType} parking must be sold against a specific slot — none is available to select.`);
}

// Resolves the rate card row a given (already-picked) slot belongs to —
// ParkingMaster is unique per (ProjectId, BlockId, ParkingType), so this is
// deterministic. Used when converting an Application-stage hold into a real
// allotment, where the caller only has the slot (not the ParkingMasterId the
// original picker sent, since a hold row carries no such field).
async function resolveParkingRateForSlot(pool, parkingSlotId) {
  const slot = await pool.request().input("sid", sql.Int, parkingSlotId)
    .query("SELECT ProjectId, BlockId, ParkingType FROM dbo.ParkingSlot WHERE Id = @sid AND IsActive = 1");
  if (!slot.recordset.length) return null;
  const { ProjectId, BlockId, ParkingType } = slot.recordset[0];
  const rate = await pool.request()
    .input("pid", sql.Int, ProjectId).input("bid", sql.Int, BlockId).input("pt", sql.NVarChar(50), ParkingType)
    .query(`
      SELECT TOP 1 Id, Charge, GstRate FROM dbo.ParkingMaster
      WHERE ProjectId = @pid AND ParkingType = @pt AND IsActive = 1 AND (BlockId = @bid OR BlockId IS NULL)
      ORDER BY CASE WHEN BlockId = @bid THEN 0 ELSE 1 END
    `);
  return rate.recordset[0] || null;
}

// ParkingMaster is LEFT JOIN — unrated allotments (NeedsRate flow) store
// ParkingMasterId = NULL, so an INNER JOIN would silently exclude them.
// ParkingType falls back to the slot's own type for those rows.
const ALLOTMENT_SELECT = `
  SELECT pa.*,
         COALESCE(p.ParkingType, s.ParkingType) AS CurrentParkingType,
         COALESCE(p.ProjectId,   s.ProjectId)   AS ProjectId,
         COALESCE(p.BlockId,     s.BlockId)      AS BlockId,
         proj.name AS ProjectName,
         blk.BlockName,
         s.SlotNo, a.ApplicationNo, a.ApplicantName, a.Mobile,
         CAST(ISNULL(a.IsParkingOnly, 0) AS BIT) AS AppIsParkingOnly,
         b.BookingNo, b.Status AS BookingStatus, b.WorkflowStage AS BookingWorkflowStage,
         CAST(ISNULL(b.IsParkingOnly, 0) AS BIT) AS BookingIsParkingOnly,
         b.GrandTotal AS BookingGrandTotal,
         -- Plus unswept On Account balance — under the current "everything
         -- holds in On Account until an explicit sweep" rule, AmountPaid
         -- alone would under-report real cash received against the booking.
         ISNULL((SELECT SUM(AmountPaid) FROM dbo.CrmPaymentMilestone WHERE BookingId = b.Id), 0)
           + ISNULL((SELECT SUM(CASE WHEN ISNULL(Status, '') NOT IN ('Bounced', 'Held', 'Void', 'Cancelled', 'Refunded') AND Amount > ISNULL(AppliedAmount,0)
               THEN Amount - ISNULL(AppliedAmount,0) ELSE 0 END) FROM dbo.CrmOnAccountPayment WHERE BookingId = b.Id), 0) AS BookingTotalPaid
  FROM dbo.CrmParkingAllotment pa
  LEFT JOIN dbo.ParkingMaster p ON p.Id = pa.ParkingMasterId
  LEFT JOIN dbo.ParkingSlot s ON s.Id = pa.ParkingSlotId
  LEFT JOIN dbo.enterprise proj ON proj.id = COALESCE(p.ProjectId, s.ProjectId) AND proj.business_type = 'P'
  LEFT JOIN dbo.BlockMaster blk ON blk.Id = COALESCE(p.BlockId, s.BlockId)
  LEFT JOIN dbo.CrmApplication a ON a.Id = pa.ApplicationId
  LEFT JOIN dbo.CrmBooking b ON b.Id = pa.BookingId
`;

// Add/Edit/Release applied for real — called directly from the route
// handlers below when legal work hasn't started yet (or the allotment is a
// standalone sale, which never has an Agreement to gate on), and again from
// crmBookingAmendments.js when an approver signs off on a queued request.

// Land is sold without parking; parking belongs to a built unit.
const PLOT_SALE_NO_PARKING = "A plot sale has no parking — parking can only be added to a unit booking.";

async function applyAddParking(pool, bookingId, b, actorUserId) {
  if ((b.ParkingMasterId === undefined || b.ParkingMasterId === null || b.ParkingMasterId === "") && !b.ParkingType) throw parkingError("ParkingMasterId or ParkingType is required");
  const qty = b.Quantity != null && b.Quantity !== "" ? parseInt(b.Quantity) : 1;
  if (!Number.isFinite(qty) || qty < 1) throw parkingError("Quantity must be at least 1");

  const activeErr = await requireActiveBooking(pool, bookingId);
  if (activeErr) throw parkingError(activeErr);
  const midApprovalAdd = await requireNotMidApproval(pool, bookingId);
  if (midApprovalAdd) throw parkingError(midApprovalAdd);
  const checklistLockAdd = await assertWelcomeChecklistUnlocked(pool, bookingId);
  if (checklistLockAdd) throw parkingError(checklistLockAdd);
  if (await isSaleDeedRegistered(pool, bookingId)) {
    throw parkingError("The Sale Deed for this booking has been registered with the government. Parking allotments in a registered Sale Deed are a legal property right and cannot be modified through the ERP. Any changes require a Deed of Rectification at the Sub-Registrar's office.", 409);
  }

  const booking = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT Id, BookingNo, ApplicationId, ProjectId FROM dbo.CrmBooking WHERE Id = @bid AND IsActive = 1");
  if (!booking.recordset.length) throw parkingError("Booking not found", 404);
  const plotSale = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT TOP 1 1 AS x FROM dbo.CrmBookingPlot WHERE BookingId = @bid");
  if (plotSale.recordset.length) throw parkingError(PLOT_SALE_NO_PARKING);

  let ParkingType, GstRate, Charge;

  if (b.ParkingMasterId !== undefined && b.ParkingMasterId !== null && b.ParkingMasterId !== "") {
    const rate = await pool.request().input("pmid", sql.Int, parseInt(b.ParkingMasterId))
      .query("SELECT Charge, GstRate, ParkingType, ProjectId FROM dbo.ParkingMaster WHERE Id = @pmid AND IsActive = 1");
    if (!rate.recordset.length) throw parkingError("Selected parking rate is not active");
    if (rate.recordset[0].ProjectId !== booking.recordset[0].ProjectId) {
      throw parkingError("This booking is for a different project than the selected parking rate/slot");
    }
    ParkingType = rate.recordset[0].ParkingType;
    GstRate = rate.recordset[0].GstRate;
    // Staff can override the Parking Rate Master's default figure for a genuine
    // one-off negotiated price — falls back to the master rate when omitted.
    Charge = rate.recordset[0].Charge;
    if (b.RateOverride != null && b.RateOverride !== "") {
      const override = parseFloat(b.RateOverride);
      if (!Number.isFinite(override) || override <= 0) throw parkingError("Rate override must be a positive number");
      Charge = override;
    }
  } else {
    // Unrated type — no ParkingMaster row; caller supplies ParkingType + Charge directly.
    if (b.Charge == null || parseFloat(b.Charge) <= 0) throw parkingError("A price is required for unrated parking types");
    ParkingType = b.ParkingType;
    Charge = parseFloat(b.Charge);
    GstRate = b.GstRate != null && b.GstRate !== "" ? parseFloat(b.GstRate) : 0;
  }

  const parkingSlotId = b.ParkingSlotId !== undefined && b.ParkingSlotId !== null && b.ParkingSlotId !== "" ? parseInt(b.ParkingSlotId) : null;
  assertSlotSelected(ParkingType, parkingSlotId);


  const slot = await pool.request().input("sid", sql.Int, parkingSlotId)
    .query("SELECT SlotNo FROM dbo.ParkingSlot WHERE Id = @sid AND IsActive = 1");
  if (!slot.recordset.length) throw parkingError("Selected parking slot is not active");
  const slotNo = slot.recordset[0].SlotNo;

  const lineAmount = round2(Charge * qty);
  const gstAmount = gstOn(lineAmount, GstRate);
  const totalAmount = round2(lineAmount + gstAmount);

  // ── BEGIN ATOMIC SECTION ────────────────────────────────────────────────
  // assertSlotAvailable, guardAndConvertHold, and the INSERT all run inside
  // a single transaction so they are fully atomic:
  //   • assertSlotAvailable (UPDLOCK) locks the slot against concurrent sales.
  //   • guardAndConvertHold converts this application's hold on the same tx
  //     connection — if the INSERT subsequently fails/rolls back, the hold
  //     conversion rolls back too, leaving the slot still held and retryable.
  //     Previously guardAndConvertHold ran outside the tx: a failed INSERT
  //     would permanently orphan the conversion (hold gone, slot unallotted).
  //
  // Callers can pass either a plain pool (the normal case — this function
  // opens and owns its own transaction below) or an already-open Transaction
  // (e.g. crmBookingAmendments.js's approve route, which needs this INSERT
  // to commit/rollback together with its own Status='Approved' write). An
  // mssql Transaction has no .transaction() factory — only ConnectionPool
  // does — so that's the reliable way to tell which was handed in.
  const ownsTransaction = typeof pool.transaction === "function";
  const tx = ownsTransaction ? pool.transaction() : pool;
  if (ownsTransaction) await tx.begin();
  let allotmentId;
  try {
    await assertSlotAvailable(tx, parkingSlotId);
    await guardAndConvertHold(tx, "Parking", parkingSlotId, booking.recordset[0].ApplicationId);

    const result = await tx.request()
      .input("bid",  sql.Int, bookingId)
      .input("aid",  sql.Int, booking.recordset[0].ApplicationId)
      .input("pmid", sql.Int, b.ParkingMasterId !== undefined && b.ParkingMasterId !== null && b.ParkingMasterId !== "" ? parseInt(b.ParkingMasterId) : null)
      .input("sid",  sql.Int, parkingSlotId)
      .input("slot", sql.NVarChar(50), slotNo)
      .input("qty",  sql.Int, qty)
      .input("rate", sql.Decimal(18, 2), Charge)
      .input("gstr", sql.Decimal(5, 2), GstRate)
      .input("gsta", sql.Decimal(18, 2), gstAmount)
      .input("tot",  sql.Decimal(18, 2), totalAmount)
      .input("note", sql.NVarChar(sql.MAX), b.Notes || null)
      .input("cb",   sql.Int, actorUserId)
      .query(`
        INSERT INTO dbo.CrmParkingAllotment
          (BookingId, ApplicationId, ParkingMasterId, ParkingSlotId, ParkingSlotNo, Quantity, RateSnapshot, GstRateSnapshot, GstAmount, TotalAmount, PaymentStatus, Notes, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@bid, @aid, @pmid, @sid, @slot, @qty, @rate, @gstr, @gsta, @tot, 'Pending', @note, @cb, SYSDATETIME())
      `);
    allotmentId = result.recordset[0].Id;
    if (ownsTransaction) await tx.commit();
  } catch (txErr) {
    if (ownsTransaction) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
    }
    throw txErr;
  }
  // ── END ATOMIC SECTION ──────────────────────────────────────────────────

  // No longer gets a dedicated milestone of its own — its ₹ value folds
  // straight into the shared %-based milestones via rollupBookingTotals's
  // recalculateRemainingMilestones call below, spreading proportionally
  // across whatever's still open (already-Paid/Waived stages are left
  // untouched). PaymentStatus is now a synced read of the booking-wide
  // settled state (isBookingFullySettled) rather than tracked per-sale —
  // see crmWorkflowGuards.js.
  await rollupBookingTotals(pool, bookingId);
  await syncParkingPaymentStatus(pool, bookingId);
  // The roll-up reprices the allotment to the booking's own Unit+Parking GST
  // (0 when exempt / land) — report that figure, not the pre-roll-up one.
  const repriced = await pool.request().input("id", sql.Int, allotmentId)
    .query("SELECT TotalAmount FROM dbo.CrmParkingAllotment WHERE Id = @id");
  const finalAmount = Number(repriced.recordset[0]?.TotalAmount ?? totalAmount);
  await logCrmAudit(pool, "Booking", bookingId, actorUserId, [
    { field: "ParkingAllotment", oldVal: null, newVal: `${ParkingType} x${qty} = ₹${finalAmount}` },
  ]);

  return { id: allotmentId, TotalAmount: finalAmount };
}

async function applyEditParking(pool, id, b) {
  const row = await pool.request().input("id", sql.Int, id)
    .query("SELECT BookingId, ApplicationId, Quantity, PaymentStatus, RateSnapshot, GstRateSnapshot FROM dbo.CrmParkingAllotment WHERE Id = @id AND IsActive = 1");
  if (!row.recordset.length) throw parkingError("Allotment not found", 404);
  const { BookingId, ApplicationId, Quantity: existingQty, PaymentStatus, RateSnapshot, GstRateSnapshot } = row.recordset[0];
  const qty = b.Quantity != null && b.Quantity !== "" ? parseInt(b.Quantity) : Number(existingQty || 1);
  if (!qty || qty < 1) throw parkingError("Quantity must be at least 1");
  if (PaymentStatus === CrmStatus.PAID) throw parkingError("This parking sale has already been paid and cannot be edited", 409);
  if (BookingId == null && ApplicationId != null) await require("../services/crmUnitChangeGuards").assertUnitChangeApplicationEditable(pool, ApplicationId);
  if (BookingId != null) {
    const activeErr = await requireActiveBooking(pool, BookingId);
    if (activeErr) throw parkingError(activeErr);
    const midApprovalEdit = await requireNotMidApproval(pool, BookingId);
    if (midApprovalEdit) throw parkingError(midApprovalEdit);
    const checklistLockEdit = await assertWelcomeChecklistUnlocked(pool, BookingId);
    if (checklistLockEdit) throw parkingError(checklistLockEdit);
    if (await isSaleDeedRegistered(pool, BookingId)) {
      throw parkingError("The Sale Deed for this booking has been registered with the government. Parking allotments in a registered Sale Deed are a legal property right and cannot be modified through the ERP. Any changes require a Deed of Rectification at the Sub-Registrar's office.", 409);
    }
  }

  const milestone = BookingId != null
    ? await pool.request().input("paid", sql.Int, id)
        .query("SELECT TOP 1 Id, Status FROM dbo.CrmPaymentMilestone WHERE ParkingAllotmentId = @paid ORDER BY Id DESC")
    : { recordset: [] };
  if (milestone.recordset.length && milestone.recordset[0].Status === CrmStatus.PAID) {
    throw parkingError("This parking charge has already been paid and cannot be edited", 409);
  }

  // If the caller supplies a RateOverride, validate it and use it as the new
  // effective per-unit rate; otherwise fall back to the existing RateSnapshot.
  let effectiveRate = Number(RateSnapshot);
  let newRateSnapshot = null; // null means "no change to RateSnapshot column"
  if (b.RateOverride != null && b.RateOverride !== "") {
    const override = parseFloat(b.RateOverride);
    if (isNaN(override) || override < 0) throw parkingError("RateOverride must be a non-negative number");
    effectiveRate = override;
    newRateSnapshot = override;
  }

  const lineAmount = round2(effectiveRate * qty);
  const gstAmount = gstOn(lineAmount, GstRateSnapshot);
  const totalAmount = round2(lineAmount + gstAmount);

  await pool.request()
    .input("id",   sql.Int, id)
    .input("qty",  sql.Int, qty)
    .input("rate", sql.Decimal(18, 2), newRateSnapshot)
    .input("gsta", sql.Decimal(18, 2), gstAmount)
    .input("tot",  sql.Decimal(18, 2), totalAmount)
    .input("note", sql.NVarChar(sql.MAX), b.Notes !== undefined ? (b.Notes || null) : undefined)
    .query(`
      UPDATE dbo.CrmParkingAllotment SET
        Quantity = @qty,
        RateSnapshot = ISNULL(@rate, RateSnapshot),
        GstAmount = @gsta, TotalAmount = @tot,
        Notes = ISNULL(@note, Notes)
      WHERE Id = @id
    `);

  if (milestone.recordset.length) {
    await pool.request()
      .input("mid", sql.Int, milestone.recordset[0].Id)
      .input("amt", sql.Decimal(18, 2), totalAmount)
      .query(`UPDATE dbo.CrmPaymentMilestone SET AmountDue = @amt, UpdatedAt = SYSDATETIME() WHERE Id = @mid`);
  }

  if (BookingId != null) {
    await rollupBookingTotals(pool, BookingId);
    await syncParkingPaymentStatus(pool, BookingId);
    // Repriced by the roll-up to the booking's own GST — report that.
    const repriced = await pool.request().input("id", sql.Int, id)
      .query("SELECT TotalAmount FROM dbo.CrmParkingAllotment WHERE Id = @id");
    return { TotalAmount: Number(repriced.recordset[0]?.TotalAmount ?? totalAmount), RateSnapshot: effectiveRate };
  }
  return { TotalAmount: totalAmount, RateSnapshot: effectiveRate };
}

async function shouldQueueParkingAmendment(pool, bookingId) {
  // Queue an amendment only when the Agreement is Executed or Registered
  // (physically signed). Before that — even at DirectorApproval/Confirmed
  // workflow stages — parking changes are still in flux and must flow through
  // directly without an approval queue.
  return isLegalWorkStarted(pool, bookingId);
}


// actorUserId/reason are optional so the internal cancellation-cascade
// callers below (releaseAllParkingForApplication) keep working unchanged —
// but the DELETE /:id route always supplies both, since a super_admin-only,
// audit-logged release is the whole point of that endpoint.
// force=true is used only by the amendment-approval path (post-Agreement,
// pre-Sale-Deed-Registration). It bypasses the "already paid" guards because
// an admin has explicitly reviewed and approved this change. If the parking's
// milestone was already paid, it is removed and the credit amount is returned
// so the caller can surface it to the accounts team for refund processing.
async function applyReleaseParking(pool, id, actorUserId = null, reason = null, force = false) {
  const row = await pool.request().input("id", sql.Int, id)
    .query("SELECT BookingId, PaymentStatus FROM dbo.CrmParkingAllotment WHERE Id = @id AND IsActive = 1");
  if (!row.recordset.length) throw parkingError("Allotment not found", 404);
  const { BookingId, PaymentStatus } = row.recordset[0];

  if (BookingId == null) {
    if (!force && PaymentStatus === CrmStatus.PAID) {
      throw parkingError("This parking sale has already been paid and cannot be released", 409);
    }
    await pool.request().input("id", sql.Int, id)
      .query("UPDATE dbo.CrmParkingAllotment SET IsActive = 0 WHERE Id = @id");
    if (actorUserId) {
      await logCrmAudit(pool, "ParkingAllotment", id, actorUserId, [
        { field: "Released", oldVal: CrmStatus.ACTIVE, newVal: reason ? `Released — ${reason}` : "Released" },
      ]);
    }
    return {};
  }

  const activeErr = await requireActiveBooking(pool, BookingId);
  if (activeErr) throw parkingError(activeErr);
  const midApprovalRelease = await requireNotMidApproval(pool, BookingId);
  if (midApprovalRelease) throw parkingError(midApprovalRelease);
  const checklistLockRelease = await assertWelcomeChecklistUnlocked(pool, BookingId);
  if (checklistLockRelease) throw parkingError(checklistLockRelease);
  if (await isSaleDeedRegistered(pool, BookingId)) {
    throw parkingError("The Sale Deed for this booking has been registered with the government. Parking allotments in a registered Sale Deed are a legal property right and cannot be modified through the ERP. Any changes require a Deed of Rectification at the Sub-Registrar's office.", 409);
  }

  // Legacy shape: a dedicated milestone still exists for this sale — keep
  // using its own Status, same as before. New-shape sales (no linked
  // milestone) fall back to the booking-wide settled check instead, since
  // their value has no isolated "paid" point of its own once blended.
  const milestone = await pool.request().input("paid", sql.Int, id)
    .query("SELECT TOP 1 Id, Status, AmountDue AS Amount FROM dbo.CrmPaymentMilestone WHERE ParkingAllotmentId = @paid ORDER BY Id DESC");

  let creditAmount = 0;

  if (milestone.recordset.length) {
    if (!force && milestone.recordset[0].Status === CrmStatus.PAID) {
      throw parkingError("This parking charge has already been paid and cannot be released", 409);
    }
    // force path: milestone was paid — record the credit amount for the
    // caller to surface to the accounts team, then remove the milestone so
    // the booking total is recalculated without it.
    if (milestone.recordset[0].Status === CrmStatus.PAID) {
      creditAmount = Number(milestone.recordset[0].Amount || 0);
    }
    await pool.request().input("mid", sql.Int, milestone.recordset[0].Id)
      .query("DELETE FROM dbo.CrmPaymentMilestone WHERE Id = @mid");
  } else if (!force && await isBookingFullySettled(pool, BookingId)) {
    throw parkingError("This booking is fully paid off — parking can no longer be released", 409);
  }

  if (!force) {
    const bkRow = await pool.request().input("bid", sql.Int, BookingId).input("id", sql.Int, id).query(`
      SELECT CAST(ISNULL(b.IsParkingOnly, 0) AS BIT) AS IsParkingOnly,
             (SELECT COUNT(*) FROM dbo.CrmParkingAllotment pa WHERE pa.BookingId = @bid AND pa.IsActive = 1 AND pa.Id <> @id) AS RemainingSlots
      FROM dbo.CrmBooking b WHERE b.Id = @bid
    `);
    if (bkRow.recordset[0]?.IsParkingOnly && Number(bkRow.recordset[0]?.RemainingSlots || 0) === 0) {
      throw parkingError("A parking-only booking must keep at least one parking slot — cancel the booking instead if all slots are being released.", 400);
    }
  }

  await pool.request().input("id", sql.Int, id)
    .query("UPDATE dbo.CrmParkingAllotment SET IsActive = 0 WHERE Id = @id");

  await rollupBookingTotals(pool, BookingId);
  await syncParkingPaymentStatus(pool, BookingId);
  if (actorUserId) {
    await logCrmAudit(pool, "Booking", BookingId, actorUserId, [
      { field: "ParkingAllotment", oldVal: CrmStatus.ACTIVE, newVal: reason ? `Released — ${reason}` : "Released" },
    ]);
  }
  return creditAmount > 0 ? { creditAmount, creditNote: `Parking released post-Agreement — ₹${creditAmount.toLocaleString("en-IN")} overpaid. Refund to be processed by accounts team.` } : {};
}

// Cancellation-time release — unlike applyReleaseParking() above, this is
// NOT blocked by an already-Paid milestone: a cancelled booking's slot must
// come back to available inventory regardless of what was already collected
// (that money is accounted for separately in the cancellation's refund
// figures). A Paid milestone is left standing as the historical payment
// record; only a still-open one is removed, same as the normal release path.
// Called from crmCancellations.js right after a cancellation is approved —
// this is the fix for parking slots staying permanently stuck "unavailable"
// on a booking that's already dead.
async function releaseAllParkingForBooking(pool, bookingId) {
  const rows = await pool.request().input("bid", sql.Int, bookingId)
    .query("SELECT Id FROM dbo.CrmParkingAllotment WHERE BookingId = @bid AND IsActive = 1");
  for (const row of rows.recordset) {
    await pool.request().input("id", sql.Int, row.Id)
      .query("UPDATE dbo.CrmParkingAllotment SET IsActive = 0 WHERE Id = @id");
    // Every open milestone of the slot, not just the first one returned
    // (a Paid one stays as the payment record).
    const milestones = await pool.request().input("paid", sql.Int, row.Id)
      .query("SELECT Id, Status FROM dbo.CrmPaymentMilestone WHERE ParkingAllotmentId = @paid");
    for (const ms of milestones.recordset) {
      if (ms.Status === CrmStatus.PAID) continue;
      await pool.request().input("mid", sql.Int, ms.Id)
        .query("DELETE FROM dbo.CrmPaymentMilestone WHERE Id = @mid");
    }
  }
  // Recalculate booking totals so GrandTotal and remaining milestones reflect
  // the released parking — important for accurate refund figures in the
  // cancellation UI and for audit records.
  if (rows.recordset.length > 0) {
    await rollupBookingTotals(pool, bookingId);
  }
  return { released: rows.recordset.length };
}

// Called from crmApplications.js's Cancel/Reject actions — the Application-
// stage equivalent of releaseAllParkingForBooking() above. Without this,
// cancelling or rejecting an Application released the picked Unit's hold
// (crmHoldService.js) but left any standalone parking slot picked during the
// wizard's Attachments step (a real, permanent CrmParkingAllotment row —
// see POST /standalone below) permanently stuck as "Booked" in the parking
// matrix forever, since nothing ever deactivated it. In practice this only
// ever finds BookingId-IS-NULL rows: the calling routes already refuse to
// cancel/reject an Application that has an active Booking, so anything
// still ApplicationId-linked with a real BookingId at this point is already-
// dead history under a Cancelled/Rejected Booking, cleaned up when that
// Booking itself was cancelled. Reuses applyReleaseParking() per row so the
// existing Paid-guard and milestone cleanup stay identical to every other
// release path — a still-Paid standalone sale is left standing (logged, not
// silently wiped) rather than blocking the whole Application cancellation.
async function releaseAllParkingForApplication(pool, applicationId) {
  const rows = await pool.request().input("aid", sql.Int, applicationId)
    .query("SELECT Id FROM dbo.CrmParkingAllotment WHERE ApplicationId = @aid AND IsActive = 1");
  let released = 0;
  for (const row of rows.recordset) {
    try {
      await applyReleaseParking(pool, row.Id);
      released++;
    } catch (e) {
      console.error("[crm-parking] releaseAllParkingForApplication failed for allotment", row.Id, e.message);
    }
  }
  return { released };
}

// GET / — every parking allotment system-wide (both unit-linked and
// standalone sales) for the dedicated Parking Booking page. Optional
// ?status= filters by PaymentStatus.
router.get("/", requirePageRight("crm-parking-booking", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { status } = req.query;
    const companyId = req.query.companyId ? parseInt(req.query.companyId, 10) : null;
    const projectId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
    const blockId = req.query.blockId ? parseInt(req.query.blockId, 10) : null;
    const req0 = pool.request();
    const conds = ["pa.IsActive = 1"];
    if (status) { req0.input("st", sql.NVarChar(20), status); conds.push("pa.PaymentStatus = @st"); }
    // Not paginated — Pending/Paid totals are computed client-side from the
    // full set (see CrmParkingBooking.tsx), same reasoning as CrmDemands.
    // Company resolved via either linkage a row can carry (its Application
    // directly, or via its Booking); Project/Block use the already-COALESCEd
    // ParkingMaster/ParkingSlot values (re-expressed here since a WHERE
    // clause can't reference a SELECT-list alias at the same query level).
    if (companyId) { req0.input("companyId", sql.Int, companyId); conds.push("(a.CompanyId = @companyId OR b.CompanyId = @companyId)"); }
    if (projectId) { req0.input("projectId", sql.Int, projectId); conds.push("COALESCE(p.ProjectId, s.ProjectId) = @projectId"); }
    if (req.projectScope) conds.push(require("../services/projectScope").projectPredicate(req.projectScope, "COALESCE(p.ProjectId, s.ProjectId)", "").trim());
    if (blockId) { req0.input("blockId", sql.Int, blockId); conds.push("COALESCE(p.BlockId, s.BlockId) = @blockId"); }
    const result = await req0.query(`${ALLOTMENT_SELECT} WHERE ${conds.join(" AND ")} ORDER BY pa.CreatedAt DESC`);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-parking] GET / error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /available — every parking rate applicable to a Project(+Block), each
// with the slots that are ACTUALLY free right now: not already a real
// CrmParkingAllotment anywhere in the system, and not sitting under anyone's
// still-Active CrmInventoryHold (any application's — not just the caller's
// own). This is the fix for the Application wizard's old client-side
// approach, which only ever excluded ITS OWN application's picks (from GET
// /application/:applicationId) and so showed every other application's
// booked/held slots as if they were still free. Types sold by count rather
// than a fixed slot (e.g. "Open") come back with HasSlots: false and no cap.
//
// Registered BEFORE GET /:bookingId deliberately — same single-segment
// greedy-match issue documented on POST /standalone above ("/available"
// would otherwise be parsed as a bookingId).
router.get("/available", requireAnyPageRight(["crm-bookings", "crm-parking-booking", "crm-applications"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const projectId = parseInt(req.query.projectId);
    const blockId = req.query.blockId ? parseInt(req.query.blockId) : null;
    // applicationId (optional): the application asking. A slot allotted to a booking is still free for the
    // application of an open unit change from that booking (the buyer can keep it; crmHoldService.assertEntityNotTaken).
    const applicationId = req.query.applicationId ? parseInt(req.query.applicationId) || null : null;
    const { PROPERTY_CHANGE_CLOSED_SQL } = require("../constants/crmStatuses");
    const takenSlotsSql = `
          SELECT pa.ParkingSlotId FROM dbo.CrmParkingAllotment pa WHERE pa.IsActive = 1 AND pa.ParkingSlotId IS NOT NULL
            ${applicationId ? `AND NOT EXISTS (SELECT 1 FROM dbo.CrmPropertyChangeRequest r WHERE r.TargetApplicationId = ${applicationId}
              AND r.SourceBookingId = pa.BookingId AND r.Status NOT IN ${PROPERTY_CHANGE_CLOSED_SQL})` : ""}
          UNION
          SELECT EntityId FROM dbo.CrmInventoryHold WHERE EntityType = 'Parking' AND Status = '${CrmStatus.ACTIVE}' AND HoldUntil >= SYSDATETIME()`;
    if (!projectId) return res.status(400).json({ error: "projectId is required" });
    if (!require("../services/projectScope").projectAllowed(req.projectScope, projectId)) {
      return res.status(403).json({ error: "You don't have access to this project" });
    }

    const rates = await pool.request()
      .input("pid", sql.Int, projectId).input("bid", sql.Int, blockId)
      .query(`
        WITH RankedRates AS (
          SELECT pm.Id, pm.ParkingType, pm.Charge, pm.GstRate, pm.BlockId, bm.BlockName,
            ROW_NUMBER() OVER(
              PARTITION BY pm.ParkingType, CASE WHEN @bid IS NULL THEN ISNULL(pm.BlockId, 0) ELSE 0 END
              ORDER BY CASE WHEN pm.BlockId = @bid THEN 0 WHEN pm.BlockId IS NULL THEN 1 ELSE 2 END, pm.Id DESC
            ) as rn
          FROM dbo.ParkingMaster pm
          LEFT JOIN dbo.BlockMaster bm ON bm.Id = pm.BlockId
          WHERE pm.ProjectId = @pid AND pm.IsActive = 1
            AND (@bid IS NULL OR pm.BlockId = @bid OR pm.BlockId IS NULL)
        )
        SELECT Id, ParkingType, Charge, GstRate, BlockId, BlockName
        FROM RankedRates
        WHERE rn = 1
        ORDER BY ParkingType, CASE WHEN BlockId IS NULL THEN 0 ELSE 1 END, BlockName
      `);

    const slots = await pool.request()
      .input("pid", sql.Int, projectId).input("bid", sql.Int, blockId)
      .query(`
        SELECT s.Id, s.SlotNo, s.ParkingType, s.BlockId
        FROM dbo.ParkingSlot s
        WHERE s.ProjectId = @pid AND s.IsActive = 1 AND (@bid IS NULL OR s.BlockId IS NULL OR s.BlockId = @bid)
        AND s.Id NOT IN (${takenSlotsSql})
        ORDER BY s.SlotNo
      `);

    const naturalAllSlots = sortNatural(slots.recordset, "SlotNo");
    const slotsByType = new Map();
    for (const s of naturalAllSlots) {
      if (!slotsByType.has(s.ParkingType)) slotsByType.set(s.ParkingType, []);
      slotsByType.get(s.ParkingType).push({ Id: s.Id, SlotNo: s.SlotNo, BlockId: s.BlockId });
    }

    const slotsAnyBlock = await pool.request().input("pid", sql.Int, projectId)
      .query(`
        SELECT s.ParkingType, COUNT(*) AS FreeCount
        FROM dbo.ParkingSlot s
        WHERE s.ProjectId = @pid AND s.IsActive = 1
        AND s.Id NOT IN (${takenSlotsSql})
        GROUP BY s.ParkingType
      `);
    const freeCountByType = new Map(slotsAnyBlock.recordset.map((r) => [r.ParkingType, r.FreeCount]));

    const anySlotOfType = await pool.request().input("pid", sql.Int, projectId).query(`
      SELECT DISTINCT ParkingType FROM dbo.ParkingSlot WHERE ProjectId = @pid AND IsActive = 1
    `);
    const typesWithInventory = new Set(anySlotOfType.recordset.map((r) => r.ParkingType));

    const out = rates.recordset.map((r) => {
      const hasInventory = typesWithInventory.has(r.ParkingType);
      const typeSlots = slotsByType.get(r.ParkingType) || [];
      const blockScoped = (blockId == null && r.BlockId != null
        ? typeSlots.filter((s) => s.BlockId === r.BlockId || s.BlockId == null)
        : typeSlots
      ).map(({ Id, SlotNo }) => ({ Id, SlotNo }));
      const freeAnyBlock = freeCountByType.get(r.ParkingType) || 0;
      return {
        ParkingMasterId: r.Id, ParkingType: r.ParkingType, Charge: r.Charge, GstRate: r.GstRate,
        BlockId: r.BlockId ?? null, BlockName: r.BlockName ?? null,
        HasSlots: hasInventory,
        NoInventory: !hasInventory,
        AvailableSlots: blockScoped,
        SoldOutProjectWide: blockId != null && freeAnyBlock === 0,
        FreeCountProjectWide: freeAnyBlock,
      };
    });

    const ratedTypes = new Set(rates.recordset.map((r) => r.ParkingType));
    const unratedTypesWithInventory = [...typesWithInventory].filter((t) => !ratedTypes.has(t));

    // Include unrated types so staff can still select them and enter a price manually.
    const unratedOut = unratedTypesWithInventory.map((type) => {
      const blockScoped = (slotsByType.get(type) || []).map(({ Id, SlotNo }) => ({ Id, SlotNo }));
      const freeAnyBlock = freeCountByType.get(type) || 0;
      return {
        ParkingMasterId: null, ParkingType: type, Charge: null, GstRate: 0,
        HasSlots: true, NoInventory: false, NeedsRate: true,
        AvailableSlots: blockScoped,
        SoldOutProjectWide: blockId != null && freeAnyBlock === 0,
        FreeCountProjectWide: freeAnyBlock,
      };
    });

    res.json({ rates: [...out, ...unratedOut], unratedTypesWithInventory });
  } catch (e) {
    console.error("[crm-parking] GET /available error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:bookingId — list parking allotments for a booking (unit-linked view)
router.get("/:bookingId", requireAnyPageRight(["crm-bookings", "crm-parking-booking"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = parseId(req.params.bookingId);
    if (bookingId === null) return res.status(400).json({ error: "Invalid bookingId" });
    const result = await pool.request().input("bid", sql.Int, bookingId)
      .query(`${ALLOTMENT_SELECT} WHERE pa.BookingId = @bid AND pa.IsActive = 1 ORDER BY pa.CreatedAt DESC`);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-parking] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /application/:applicationId — every parking allotment a customer
// holds, whether sold alongside a unit booking or bought standalone, PLUS
// any still-Active Application-stage holds on a specific slot that haven't
// converted into a real allotment yet (see POST /standalone below). Both
// shapes are merged into one array — real rows carry Kind: 'Allotment',
// pending picks carry Kind: 'Hold' — so this stays the single "one
// customer, unit + parking together" view the Application wizard's Parking
// step (and takenSlotIds availability check) reads from.
router.get("/application/:applicationId", requireAnyPageRight(["crm-bookings", "crm-parking-booking", "crm-applications"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const applicationId = parseId(req.params.applicationId);
    if (applicationId === null) return res.status(400).json({ error: "Invalid applicationId" });
    const result = await pool.request().input("aid", sql.Int, applicationId)
      .query(`${ALLOTMENT_SELECT} WHERE (pa.ApplicationId = @aid OR pa.BookingId IN (SELECT Id FROM dbo.CrmBooking WHERE ApplicationId = @aid AND IsActive = 1)) AND pa.IsActive = 1 ORDER BY pa.CreatedAt DESC`);
    const allotments = result.recordset.map((r) => ({ ...r, Kind: "Allotment" }));

    const holdRows = await pool.request().input("aid", sql.Int, applicationId).query(`
      SELECT h.Id, h.EntityId AS ParkingSlotId, h.HoldUntil, h.RateOverride, s.SlotNo, s.ParkingType, s.ProjectId, s.BlockId
      FROM dbo.CrmInventoryHold h
      JOIN dbo.ParkingSlot s ON s.Id = h.EntityId
      WHERE h.EntityType = 'Parking' AND h.ApplicationId = @aid AND h.Status = '${CrmStatus.ACTIVE}' AND h.HoldUntil >= SYSDATETIME()
    `);

    // Same fixed bracket rule as recalculateBookingGst (crmGst.js) — Parking
    // has no independent GST rate any more (ParkingMaster.GstRate is a
    // legacy column, pre-detach), it shares whichever rate the combined
    // Unit + Parking (pre-tax) base resolves to. A Hold has no CrmBooking
    // yet to read/reprice, so this preview has to resolve the same bracket
    // itself from the Application's own Unit price plus every currently
    // held/allotted parking base — otherwise a Hold shows the stale 18%
    // independent rate while the wizard's own GST preview (and the real
    // rate the Booking will get) correctly shows 1%/5%.
    const holdLineAmounts = [];
    for (const h of holdRows.recordset) {
      const rate = await resolveParkingRateForSlot(pool, h.ParkingSlotId);
      // A staff-typed RateOverride (see POST /standalone) always wins over
      // the master rate — same "defaults but overridable" figure the real
      // allotment will snapshot once this hold converts at booking creation.
      const lineAmount = h.RateOverride != null ? Number(h.RateOverride) : (rate ? rate.Charge : 0);
      holdLineAmounts.push({ h, lineAmount });
    }

    let unitParkingRate = 0;
    if (holdLineAmounts.length) {
      const appRow = await pool.request().input("aid", sql.Int, applicationId).query(`
        SELECT a.RatePerSqFt, um.AreaSqFt, a.PreferredUnitId
        FROM dbo.CrmApplication a
        LEFT JOIN dbo.UnitMaster um ON um.Id = a.PreferredUnitId
        WHERE a.Id = @aid AND a.IsActive = 1
      `);
      const appR = appRow.recordset[0];
      // The unit's price as everywhere else (unitPrice, to the paisa) — it was rounded to the rupee here, so
      // near the GST band's threshold this check could pick another band than the booking itself.
      const unitTotal = appR ? unitPrice(appR.AreaSqFt, appR.RatePerSqFt) : 0;
      const allotmentBase = sumMoney(allotments, (a) => (Number(a.RateSnapshot) || 0) * (Number(a.Quantity) || 1));
      const holdBase = sumMoney(holdLineAmounts, (x) => x.lineAmount);
      const combinedBase = round2(unitTotal + allotmentBase + holdBase);
      // Through the shared resolver so dbo.CrmGstRule governs here too. This
      // used to compare against UNIT_PARKING_THRESHOLD directly, which meant
      // moving the threshold in the master repriced the booking but not this
      // quote.
      const { getUnitCommercial } = require("../services/projectType");
      const commercial = await getUnitCommercial(pool, appR?.PreferredUnitId ?? null);
      const hsnCode = (await resolveUnitParkingHsn(pool, combinedBase, { commercial })).hsnCode;
      unitParkingRate = await getHsnRate(pool, hsnCode);
    }

    const holds = holdLineAmounts.map(({ h, lineAmount }) => {
      const gstAmount = gstOn(lineAmount, unitParkingRate);
      return {
        Id: h.Id, Kind: "Hold", ParkingSlotId: h.ParkingSlotId, SlotNo: h.SlotNo,
        CurrentParkingType: h.ParkingType, Quantity: 1,
        RateSnapshot: lineAmount, DefaultRate: lineAmount,
        TotalAmount: lineAmount + gstAmount, HoldUntil: h.HoldUntil,
      };
    });

    res.json([...allotments, ...holds]);
  } catch (e) {
    console.error("[crm-parking] GET /application error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /standalone — buy parking only, no unit booking involved at all.
// Registered BEFORE POST /:bookingId deliberately — Express matches routes
// in registration order, and "/:bookingId" is a single-segment param that
// would otherwise greedily match the literal path "/standalone" too.
// The Parking Matrix sells a slot from here too (its "Sell now"), under its own edit right.
router.post("/standalone", requireAnyPageRight(["crm-bookings", "crm-parking-booking", "crm-applications", "crm-parking-matrix"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    if (!b.ApplicationId) return res.status(400).json({ error: "ApplicationId is required — parking must be sold to a real customer/applicant" });
    if ((b.ParkingMasterId === undefined || b.ParkingMasterId === null || b.ParkingMasterId === "") && !b.ParkingType) return res.status(400).json({ error: "ParkingMasterId or ParkingType is required" });
    const qty = b.Quantity != null && b.Quantity !== "" ? parseInt(b.Quantity) : 1;
    if (!Number.isFinite(qty) || qty < 1) return res.status(400).json({ error: "Quantity must be at least 1" });

    const application = await pool.request().input("aid", sql.Int, parseInt(b.ApplicationId))
      .query("SELECT Id, ProjectId, Status FROM dbo.CrmApplication WHERE Id = @aid AND IsActive = 1");
    if (!application.recordset.length) return res.status(404).json({ error: "Application not found" });
    const unitChangeBlock = await require("../services/crmUnitChangeGuards").unitChangeApplicationEditBlock(pool, b.ApplicationId);
    if (unitChangeBlock) return res.status(409).json({ error: unitChangeBlock });
    if (!require("../services/projectScope").projectAllowed(req.projectScope, application.recordset[0].ProjectId)) {
      return res.status(403).json({ error: "You don't have access to this project" });
    }
    const plotApp = await pool.request().input("aid", sql.Int, parseInt(b.ApplicationId))
      .query("SELECT TOP 1 1 AS x FROM dbo.CrmApplicationPlot WHERE ApplicationId = @aid AND Status = N'Active'");
    if (plotApp.recordset.length) return res.status(400).json({ error: PLOT_SALE_NO_PARKING });

    let ParkingType, Charge, GstRate;

    if (b.ParkingMasterId) {
      const rate = await pool.request().input("pmid", sql.Int, parseInt(b.ParkingMasterId))
        .query("SELECT Charge, GstRate, ParkingType, ProjectId FROM dbo.ParkingMaster WHERE Id = @pmid AND IsActive = 1");
      if (!rate.recordset.length) return res.status(400).json({ error: "Selected parking rate is not active" });
      if (rate.recordset[0].ProjectId !== application.recordset[0].ProjectId) {
        return res.status(400).json({ error: "This Application is for a different project than the selected parking rate/slot" });
      }
      ParkingType = rate.recordset[0].ParkingType;
      GstRate = rate.recordset[0].GstRate;
      // Defaults to the Parking Rate Master's own figure — staff can type a
      // different amount for a genuine one-off negotiated price.
      Charge = rate.recordset[0].Charge;
      if (b.RateOverride != null && b.RateOverride !== "") {
        const override = parseFloat(b.RateOverride);
        if (!Number.isFinite(override) || override <= 0) return res.status(400).json({ error: "Rate override must be a positive number" });
        Charge = override;
      }
    } else {
      // Unrated parking type — no ParkingMaster row exists yet; price is mandatory.
      if (b.RateOverride == null || b.RateOverride === "") {
        return res.status(400).json({ error: "A price is required for parking types without a configured rate" });
      }
      const override = parseFloat(b.RateOverride);
      if (!Number.isFinite(override) || override <= 0) return res.status(400).json({ error: "Price must be a positive number" });
      ParkingType = b.ParkingType;
      Charge = override;
      GstRate = 0;
    }

    const parkingSlotId = b.ParkingSlotId !== undefined && b.ParkingSlotId !== null && b.ParkingSlotId !== "" ? parseInt(b.ParkingSlotId) : null;
    assertSlotSelected(ParkingType, parkingSlotId);

    const lineAmount = round2(Charge * qty);
    const gstAmount = gstOn(lineAmount, GstRate);
    const totalAmount = round2(lineAmount + gstAmount);

    const slot = await pool.request().input("sid", sql.Int, parkingSlotId)
      .query("SELECT SlotNo FROM dbo.ParkingSlot WHERE Id = @sid AND IsActive = 1");
    if (!slot.recordset.length) return res.status(400).json({ error: "Selected parking slot is not active" });
    const slotNo = slot.recordset[0].SlotNo;

    if (!b.Immediate) {
      if (![CrmStatus.DRAFT, CrmStatus.PENDING, CrmStatus.REJECTED].includes(application.recordset[0].Status)) {
        return res.status(400).json({
          error: `Cannot change this application's parking selection once it is ${application.recordset[0].Status} — this is locked after approval.`,
        });
      }

      const hold = await placeHoldIfNeeded(pool, {
        entityType: "Parking", entityId: parkingSlotId, applicationId: parseInt(b.ApplicationId),
        reason: "Application — parking slot selected", userId: actorId(req),
      });

      // placeHold's own INSERT is shared with Unit holds (no rate concept
      // there), so the override is stamped on afterward rather than
      // threaded through it — has to survive on the hold row until the
      // Booking is created, where crmEntityCreation.js reads it back to
      // carry the same figure into the real CrmParkingAllotment.
      if (b.RateOverride != null && b.RateOverride !== "") {
        await pool.request().input("id", sql.Int, hold.id).input("ov", sql.Decimal(18, 2), Charge)
          .query("UPDATE dbo.CrmInventoryHold SET RateOverride = @ov WHERE Id = @id");
      }

      await logCrmAudit(pool, "Application", parseInt(b.ApplicationId), actorId(req), [
        { field: "ParkingHold", oldVal: null, newVal: `${ParkingType} ${slotNo} held until ${hold.holdUntil}` },
      ]);

      await require("../services/crmApplicationChecklist").resetVerifiedItems(pool, { applicationId: parseInt(b.ApplicationId) }, ["ParkingExtraCharges"], `parking ${ParkingType} ${slotNo} added`);
      return res.status(201).json({
        success: true, hold: true, id: hold.id, holdUntil: hold.holdUntil,
        SlotNo: slotNo, TotalAmount: totalAmount,
      });
    }

    // ── BEGIN ATOMIC SECTION ──────────────────────────────────────────────
    // assertSlotAvailable (UPDLOCK), guardAndConvertHold, and the INSERT all
    // run on the same transaction connection:
    //   • assertSlotAvailable locks the slot against concurrent sales.
    //   • guardAndConvertHold converts this application's hold atomically —
    //     if the INSERT fails, the conversion rolls back, leaving the slot
    //     still held and the application able to retry cleanly.
    const tx = pool.transaction();
    await tx.begin();
    let newId;
    try {
      await assertSlotAvailable(tx, parkingSlotId);
      await guardAndConvertHold(tx, "Parking", parkingSlotId, parseInt(b.ApplicationId));

      const result = await tx.request()
        .input("aid",  sql.Int, parseInt(b.ApplicationId))
        .input("pmid", sql.Int, b.ParkingMasterId !== undefined && b.ParkingMasterId !== null && b.ParkingMasterId !== "" ? parseInt(b.ParkingMasterId) : null)
        .input("sid",  sql.Int, parkingSlotId)
        .input("slot", sql.NVarChar(50), slotNo)
        .input("qty",  sql.Int, qty)
        .input("rate", sql.Decimal(18, 2), Charge)
        .input("gstr", sql.Decimal(5, 2), GstRate)
        .input("gsta", sql.Decimal(18, 2), gstAmount)
        .input("tot",  sql.Decimal(18, 2), totalAmount)
        .input("note", sql.NVarChar(sql.MAX), b.Notes || null)
        .input("cb",   sql.Int, actorId(req))
        .query(`
          INSERT INTO dbo.CrmParkingAllotment
            (BookingId, ApplicationId, ParkingMasterId, ParkingSlotId, ParkingSlotNo, Quantity, RateSnapshot, GstRateSnapshot, GstAmount, TotalAmount, PaymentStatus, Notes, CreatedBy, CreatedAt)
          OUTPUT INSERTED.Id
          VALUES (NULL, @aid, @pmid, @sid, @slot, @qty, @rate, @gstr, @gsta, @tot, 'Pending', @note, @cb, SYSDATETIME())
        `);
      newId = result.recordset[0].Id;
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }
    // ── END ATOMIC SECTION ────────────────────────────────────────────────

    await logCrmAudit(pool, "Application", parseInt(b.ApplicationId), actorId(req), [
      { field: "StandaloneParkingAllotment", oldVal: null, newVal: `${ParkingType} x${qty} = ₹${totalAmount}` },
    ]);

    invalidateParkingMasterCaches();
    res.status(201).json({ success: true, id: newId, TotalAmount: totalAmount });
  } catch (e) {
    console.error("[crm-parking] POST /standalone error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// PUT /hold/:holdId — update negotiated RateOverride on an Application-stage parking hold.
router.put("/hold/:holdId", requireAnyPageRight(["crm-bookings", "crm-parking-booking", "crm-applications"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const holdId = parseId(req.params.holdId);
    if (holdId === null) return res.status(400).json({ error: "Invalid holdId" });
    const row = await pool.request().input("id", sql.Int, holdId)
      .query("SELECT EntityType, EntityId, ApplicationId FROM dbo.CrmInventoryHold WHERE Id = @id AND Status = 'Active'");
    if (!row.recordset.length || row.recordset[0].EntityType !== "Parking") {
      return res.status(404).json({ error: "Active parking hold not found" });
    }
    const appId = row.recordset[0].ApplicationId;
    if (appId) {
      const unitChangeBlock = await require("../services/crmUnitChangeGuards").unitChangeApplicationEditBlock(pool, appId);
      if (unitChangeBlock) return res.status(409).json({ error: unitChangeBlock });
      const app = await pool.request().input("aid", sql.Int, appId)
        .query("SELECT Status FROM dbo.CrmApplication WHERE Id = @aid AND IsActive = 1");
      if (app.recordset.length && ![CrmStatus.DRAFT, CrmStatus.PENDING, CrmStatus.REJECTED].includes(app.recordset[0].Status)) {
        return res.status(400).json({
          error: `Cannot change this application's parking selection once it is ${app.recordset[0].Status} — this is locked after approval.`,
        });
      }
    }
    const rawRate = req.body?.RateOverride;
    let rateOverride = null;
    if (rawRate !== undefined && rawRate !== null && rawRate !== "") {
      const n = Number(rawRate);
      if (!Number.isFinite(n) || n <= 0) return res.status(400).json({ error: "RateOverride must be a positive number" });
      rateOverride = Math.round(n * 100) / 100;
    } else {
      const masterRate = await resolveParkingRateForSlot(pool, row.recordset[0].EntityId);
      if (!masterRate) return res.status(400).json({ error: "This parking type has no master rate — enter a positive rate" });
    }
    await pool.request().input("id", sql.Int, holdId).input("rate", sql.Decimal(18, 2), rateOverride)
      .query("UPDATE dbo.CrmInventoryHold SET RateOverride = @rate WHERE Id = @id AND Status = 'Active'");
    if (appId) {
      await require("../services/crmApplicationChecklist").resetVerifiedItems(pool, { applicationId: appId }, ["ParkingExtraCharges"], "parking rate updated");
    }
    invalidateParkingMasterCaches();
    res.json({ success: true, RateOverride: rateOverride });
  } catch (e) {
    console.error("[crm-parking] PUT /hold error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// DELETE /hold/:holdId — release an Application-stage parking hold.
router.delete("/hold/:holdId", requireAnyPageRight(["crm-bookings", "crm-parking-booking", "crm-applications"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const holdId = parseId(req.params.holdId);
    if (holdId === null) return res.status(400).json({ error: "Invalid holdId" });
    const row = await pool.request().input("id", sql.Int, holdId)
      .query("SELECT EntityType, ApplicationId FROM dbo.CrmInventoryHold WHERE Id = @id AND Status = 'Active'");
    if (!row.recordset.length || row.recordset[0].EntityType !== "Parking") {
      return res.status(404).json({ error: "Active parking hold not found" });
    }
    if (row.recordset[0].ApplicationId) {
      const unitChangeBlock = await require("../services/crmUnitChangeGuards").unitChangeApplicationEditBlock(pool, row.recordset[0].ApplicationId);
      if (unitChangeBlock) return res.status(409).json({ error: unitChangeBlock });
      const app = await pool.request().input("aid", sql.Int, row.recordset[0].ApplicationId)
        .query("SELECT Status FROM dbo.CrmApplication WHERE Id = @aid AND IsActive = 1");
      if (app.recordset.length && ![CrmStatus.DRAFT, CrmStatus.PENDING, CrmStatus.REJECTED].includes(app.recordset[0].Status)) {
        return res.status(400).json({
          error: `Cannot change this application's parking selection once it is ${app.recordset[0].Status} — this is locked after approval.`,
        });
      }
    }
    await releaseHold(pool, holdId, actorId(req));
    await require("../services/crmApplicationChecklist").resetVerifiedItems(pool, { applicationId: row.recordset[0].ApplicationId }, ["ParkingExtraCharges"], "parking removed");
    invalidateParkingMasterCaches();
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-parking] DELETE /hold error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// POST /:bookingId — allot parking alongside a unit booking.
router.post("/:bookingId", requireAnyPageRight(["crm-bookings", "crm-parking-booking"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = parseId(req.params.bookingId);
    if (bookingId === null) return res.status(400).json({ error: "Invalid bookingId" });
    const b = req.body;

    const activeErr = await requireActiveBooking(pool, bookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    const midApproval = await requireNotMidApproval(pool, bookingId);
    if (midApproval) return res.status(400).json({ error: midApproval });

    if (await isSaleDeedRegistered(pool, bookingId))
      return res.status(409).json({ error: "The Sale Deed for this booking has been registered with the government. Parking allotments in a registered Sale Deed are a legal property right and cannot be modified through the ERP. Any changes require a Deed of Rectification at the Sub-Registrar's office." });

    if (await shouldQueueParkingAmendment(pool, bookingId)) {
      if (!b.Reason?.trim()) return res.status(400).json({ error: "A reason is required to request this change — legal documents are already under verification for this booking" });
      const slotRow = b.ParkingSlotId ? (await pool.request().input("sid", sql.Int, parseInt(b.ParkingSlotId, 10)).query("SELECT SlotNo FROM dbo.ParkingSlot WHERE Id = @sid")).recordset[0] : null;
      const pmRow = b.ParkingMasterId ? (await pool.request().input("pmid", sql.Int, parseInt(b.ParkingMasterId, 10)).query("SELECT ParkingType, Charge FROM dbo.ParkingMaster WHERE Id = @pmid")).recordset[0] : null;
      const requestId = await createAmendmentRequest(pool, {
        bookingId, changeType: "ParkingAllotment", action: "Add", targetId: null,
        proposedChange: {
          ...b,
          ...(slotRow?.SlotNo ? { SlotNo: slotRow.SlotNo } : {}),
          ...(pmRow?.ParkingType && !b.ParkingType ? { ParkingType: pmRow.ParkingType } : {}),
          ...(pmRow?.Charge != null && !b.RateOverride && !b.Charge ? { Rate: pmRow.Charge } : {}),
        },
        reason: b.Reason.trim(), requestedBy: actorId(req),
      });
      return res.status(202).json({ pending: true, requestId, message: "Legal documents are already under verification — this change needs approval before it applies." });
    }

    // applyAddParking owns its own transaction internally (see the function
    // for why — slot-lock atomicity), so a plain pool is correct here.
    const result = await applyAddParking(pool, bookingId, b, actorId(req));
    invalidateParkingMasterCaches();
    res.status(201).json({ success: true, ...result });
  } catch (e) {
    console.error("[crm-parking] POST error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// PUT /:id — edit an existing allotment's quantity.
router.put("/:id", requireAnyPageRight(["crm-bookings", "crm-parking-booking", "crm-applications"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body || {};

    const existing = await pool.request().input("id", sql.Int, id).query(`
      SELECT pa.BookingId, pa.ApplicationId, pa.ParkingSlotNo, pa.Quantity, pa.TotalAmount, pm.ParkingType
      FROM dbo.CrmParkingAllotment pa LEFT JOIN dbo.ParkingMaster pm ON pm.Id = pa.ParkingMasterId
      WHERE pa.Id = @id AND pa.IsActive = 1`);
    if (!existing.recordset.length) return res.status(404).json({ error: "Allotment not found" });
    const bookingId = existing.recordset[0].BookingId;
    if (bookingId == null && existing.recordset[0].ApplicationId != null) {
      const unitChangeBlock = await require("../services/crmUnitChangeGuards").unitChangeApplicationEditBlock(pool, existing.recordset[0].ApplicationId);
      if (unitChangeBlock) return res.status(409).json({ error: unitChangeBlock });
    }

    if (bookingId != null) {
      const activeErr = await requireActiveBooking(pool, bookingId);
      if (activeErr) return res.status(400).json({ error: activeErr });
      const midApproval = await requireNotMidApproval(pool, bookingId);
      if (midApproval) return res.status(400).json({ error: midApproval });
    }

    if (bookingId != null && await isSaleDeedRegistered(pool, bookingId))
      return res.status(409).json({ error: "The Sale Deed for this booking has been registered with the government. Parking allotments in a registered Sale Deed are a legal property right and cannot be modified through the ERP. Any changes require a Deed of Rectification at the Sub-Registrar's office." });

    if (bookingId != null && await shouldQueueParkingAmendment(pool, bookingId)) {
      if (!b.Reason?.trim()) return res.status(400).json({ error: "A reason is required to request this change — legal documents are already under verification for this booking" });
      const cur = existing.recordset[0];
      const requestId = await createAmendmentRequest(pool, {
        bookingId, changeType: "ParkingAllotment", action: "Edit", targetId: id,
        proposedChange: { ...b, TargetSlotNo: cur.ParkingSlotNo, TargetParkingType: cur.ParkingType, TargetTotalAmount: cur.TotalAmount }, reason: b.Reason.trim(), requestedBy: actorId(req),
      });
      return res.status(202).json({ pending: true, requestId, message: "Legal documents are already under verification — this change needs approval before it applies." });
    }

    // applyEditParking does UPDATE allotment + (optional) milestone UPDATE +
    // rollupBookingTotals + syncParkingPaymentStatus — wrapped so a failure
    // partway through can't leave the allotment's new quantity/rate out of
    // sync with the booking's rolled-up totals or payment-status flag.
    const tx = pool.transaction();
    try {
      await tx.begin();
      const result = await applyEditParking(tx, id, b);
      await tx.commit();
      invalidateParkingMasterCaches();
      res.json({ success: true, ...result });
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }
  } catch (e) {
    console.error("[crm-parking] PUT error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// PUT /:id/mark-paid — record payment for a standalone parking sale only.
router.put("/:id/mark-paid", requireAnyPageRight(["crm-bookings", "crm-parking-booking"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body || {};
    const row = await pool.request().input("id", sql.Int, id)
      .query("SELECT BookingId, ApplicationId, PaymentStatus FROM dbo.CrmParkingAllotment WHERE Id = @id AND IsActive = 1");
    if (!row.recordset.length) return res.status(404).json({ error: "Allotment not found" });
    if (row.recordset[0].BookingId != null) {
      return res.status(400).json({ error: "This parking sale is linked to a booking — record payment through the booking's payment schedule instead" });
    }
    if (row.recordset[0].ApplicationId != null) {
      const unitChangeBlock = await require("../services/crmUnitChangeGuards").unitChangeApplicationEditBlock(pool, row.recordset[0].ApplicationId);
      if (unitChangeBlock) return res.status(409).json({ error: unitChangeBlock });
    }
    if (row.recordset[0].PaymentStatus === CrmStatus.PAID) {
      return res.status(409).json({ error: "This parking sale is already marked paid" });
    }

    const receiptNo = await getNextDocNumber(pool, "PARK", "PARK");
    const upd = await pool.request()
      .input("id", sql.Int, id)
      .input("no", sql.NVarChar(30), receiptNo)
      .input("mode", sql.NVarChar(50), b.PaymentMode || null)
      .input("dt", sql.Date, b.ReceivedDate || null)
      .query(`
        UPDATE dbo.CrmParkingAllotment SET
          PaymentStatus = '${CrmStatus.PAID}', ReceiptNo = @no, PaymentMode = @mode,
          PaymentReceivedDate = ISNULL(@dt, CAST(SYSDATETIME() AS DATE))
        WHERE Id = @id AND ISNULL(PaymentStatus, '') <> '${CrmStatus.PAID}'
      `);
    // A second click racing the first: keep the first receipt.
    if (!upd.rowsAffected[0]) return res.status(409).json({ error: "This parking sale is already marked paid" });

    const actorEmail = req.user?.name || req.user?.email || "system";
    try {
      const outcome = await postCrmParkingPaymentToGL(pool, id, actorEmail);
      await recordGLPosting("crm-parking-payment", id, outcome, actorEmail);
    } catch (glErr) {
      console.error("[crm-parking] GL posting failed:", glErr.message);
      await recordGLPosting("crm-parking-payment", id, { failed: true, reason: glErr.message }, actorEmail);
    }

    invalidateParkingMasterCaches();
    res.json({ success: true, status: CrmStatus.PAID, ReceiptNo: receiptNo });
  } catch (e) {
    console.error("[crm-parking] mark-paid error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /:id — release a parking allotment (soft delete).
//
// Restricted to super_admin at the API level — not just hidden in the UI.
// requireAnyPageRight alone is held by ordinary Sales/CRM staff, so without
// this server-side check anyone with edit rights could call this endpoint
// directly and bypass the frontend gate entirely.
//
// Reason is required only when routing through the amendment queue (agreement
// Executed/Registered). For direct releases (normal booking workflow) it is
// optional — recorded in the audit trail when supplied, silent when not.
// Who may release is set in Approval Setup (CRM Parking Release, migration 638): super admin always, everyone else when
// the entry names their role or them.
router.delete("/:id", async (req, res) => {
  try {
    if (!(await require("../services/approvalService").isApproverFor("crm-parking-release", req.user?.userId ?? req.user?.id, req.user?.role))) {
      return res.status(403).json({ error: "You are not named in Approval Setup (CRM Parking Release) to release a parking slot." });
    }
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const reason = (req.query.reason || req.body?.Reason || "").trim();

    const row = await pool.request().input("id", sql.Int, id).query(`
      SELECT pa.BookingId, pa.ApplicationId, pa.ParkingSlotNo, pa.Quantity, pa.TotalAmount, pm.ParkingType
      FROM dbo.CrmParkingAllotment pa LEFT JOIN dbo.ParkingMaster pm ON pm.Id = pa.ParkingMasterId
      WHERE pa.Id = @id AND pa.IsActive = 1`);
    if (!row.recordset.length) return res.status(404).json({ error: "Allotment not found" });
    const bookingId = row.recordset[0].BookingId;
    if (bookingId == null && row.recordset[0].ApplicationId != null) {
      const unitChangeBlock = await require("../services/crmUnitChangeGuards").unitChangeApplicationEditBlock(pool, row.recordset[0].ApplicationId);
      if (unitChangeBlock) return res.status(409).json({ error: unitChangeBlock });
    }

    if (bookingId != null) {
      const activeErr = await requireActiveBooking(pool, bookingId);
      if (activeErr) return res.status(400).json({ error: activeErr });
      const midApproval = await requireNotMidApproval(pool, bookingId);
      if (midApproval) return res.status(400).json({ error: midApproval });
    }

    if (bookingId != null && await isSaleDeedRegistered(pool, bookingId))
      return res.status(409).json({ error: "The Sale Deed for this booking has been registered with the government. Parking allotments in a registered Sale Deed are a legal property right and cannot be modified through the ERP. Any changes require a Deed of Rectification at the Sub-Registrar's office." });

    if (bookingId != null && await shouldQueueParkingAmendment(pool, bookingId)) {
      if (!reason) return res.status(400).json({ error: "A reason is required — the Agreement is executed and this change must go through the amendment queue" });
      const cur = row.recordset[0];
      const requestId = await createAmendmentRequest(pool, {
        bookingId, changeType: "ParkingAllotment", action: "Release", targetId: id,
        proposedChange: { TargetSlotNo: cur.ParkingSlotNo, TargetParkingType: cur.ParkingType, Quantity: cur.Quantity, TargetTotalAmount: cur.TotalAmount }, reason, requestedBy: actorId(req),
      });
      return res.status(202).json({ pending: true, requestId, message: "Legal documents are already under verification — this change needs approval before it applies." });
    }

    // applyReleaseParking does UPDATE allotment + (optional) milestone DELETE
    // + rollupBookingTotals + syncParkingPaymentStatus + audit log — same
    // atomicity concern as PUT above.
    const tx = pool.transaction();
    try {
      await tx.begin();
      const result = await applyReleaseParking(tx, id, actorId(req), reason);
      await tx.commit();
      invalidateParkingMasterCaches();
      res.json({ success: true, ...result });
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }
  } catch (e) {
    console.error("[crm-parking] DELETE error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

module.exports = router;
module.exports.rollupBookingTotals = rollupBookingTotals;
module.exports.applyAddParking = applyAddParking;
module.exports.applyEditParking = applyEditParking;
module.exports.applyReleaseParking = applyReleaseParking;
module.exports.releaseAllParkingForBooking = releaseAllParkingForBooking;
module.exports.releaseAllParkingForApplication = releaseAllParkingForApplication;
