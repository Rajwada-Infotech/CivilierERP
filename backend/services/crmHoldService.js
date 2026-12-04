/**
 * Unified Unit/Parking hold engine — a single place/release/convert API
 * shared by both crmBookings.js (Unit) and crmParking.js (Parking), so the
 * "on hold" rule is enforced identically everywhere instead of being
 * reimplemented per entity type.
 *
 * Holds never auto-expire (by design — see HOLD_UNTIL_SENTINEL below). A
 * hold stays Active until staff releases it, the application it belongs to
 * is rejected/cancelled (releaseAllHoldsForApplication), or it converts into
 * a real booking/allotment (guardAndConvertHold).
 */
const { sql } = require("../db");
const { bumpCacheVersion } = require("../redis");
const { getIo } = require("../socket");

const ENTITY_TYPES = ["Unit", "Parking"];
// HoldUntil/HoldDays are both NOT NULL columns (migration 173) from when
// holds carried a staff-chosen day count. Every "is this still held" query
// across the codebase reads `HoldUntil >= SYSDATETIME()`, so rather than a
// schema change touching ~20 queries, a hold that should never expire is
// simply given a HoldUntil far enough in the future that it never will.
const HOLD_UNTIL_SENTINEL = "9999-12-31";

// Live availability check — same table each entity type's own route already
// queries, kept here so placeHold() can't put a hold on something already
// taken without duplicating that logic.
// applicationId (optional): the application asking. A parking slot allotted to a booking is still free for the
// application of an open unit change from that booking: the buyer keeps the slot, and it moves to the new booking
// when the change is approved (crmEntityCreation.executeUnitChange).
async function assertEntityNotTaken(pool, entityType, entityId, applicationId = null) {
  if (entityType === "Unit") {
    const taken = await pool.request().input("uid", sql.Int, entityId)
      .query("SELECT Id FROM dbo.CrmBooking WHERE UnitId = @uid AND IsActive = 1 AND Status NOT IN " + require("../constants/crmStatuses").DEAD_BOOKING_SQL + " AND (Status = 'Approved' OR ConfirmDeadline IS NULL OR ConfirmDeadline >= SYSDATETIME())");
    if (taken.recordset.length) { const e = new Error("This unit is already booked"); e.status = 409; throw e; }
  } else {
    const { PROPERTY_CHANGE_CLOSED_SQL } = require("../constants/crmStatuses");
    const taken = await pool.request().input("sid", sql.Int, entityId).input("aid", sql.Int, applicationId).query(`
      SELECT pa.Id FROM dbo.CrmParkingAllotment pa WHERE pa.ParkingSlotId = @sid AND pa.IsActive = 1
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmPropertyChangeRequest r WHERE @aid IS NOT NULL AND r.TargetApplicationId = @aid
          AND r.SourceBookingId = pa.BookingId AND r.Status NOT IN ${PROPERTY_CHANGE_CLOSED_SQL})`);
    if (taken.recordset.length) { const e = new Error("This parking slot is already allotted"); e.status = 409; throw e; }
  }
}

async function findActiveHold(pool, entityType, entityId) {
  const r = await pool.request()
    .input("et", sql.NVarChar(20), entityType)
    .input("eid", sql.Int, entityId)
    .query("SELECT * FROM dbo.CrmInventoryHold WHERE EntityType = @et AND EntityId = @eid AND Status = 'Active' AND HoldUntil >= SYSDATETIME()");
  return r.recordset[0] || null;
}

async function placeHold(pool, { entityType, entityId, applicationId, reason, userId, applicationProjectId }) {
  if (!ENTITY_TYPES.includes(entityType)) { const e = new Error("Invalid EntityType"); e.status = 400; throw e; }
  if (entityId == null) { const e = new Error("EntityId is required"); e.status = 400; throw e; }
  if (applicationId == null) { const e = new Error("ApplicationId is required"); e.status = 400; throw e; }

  const app = await pool.request().input("aid", sql.Int, applicationId)
    .query("SELECT Id, ApplicantName, ProjectId FROM dbo.CrmApplication WHERE Id = @aid AND IsActive = 1");
  if (!app.recordset.length) { const e = new Error("Application not found"); e.status = 404; throw e; }

  // The Unit/Parking Matrix's own "Place Hold" dropdown lists every
  // Application system-wide with no project filter — without this check, a
  // hold placed for the wrong customer's Application (a different project
  // entirely) would sail through silently: a genuinely nonsensical, unsynced
  // record where the "who's holding this" data doesn't even belong to the
  // same building the entity is in.
  const entityProject = entityType === "Unit"
    ? await pool.request().input("eid", sql.Int, entityId).query(`SELECT ProjectId, IsActive,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmConstructedAssetKind k WHERE k.Code = UnitKind AND k.IsLand = 1) THEN 1 ELSE 0 END AS IsLand
        FROM dbo.UnitMaster WHERE Id = @eid`)
    : await pool.request().input("eid", sql.Int, entityId).query("SELECT ProjectId FROM dbo.ParkingSlot WHERE Id = @eid");
  if (!entityProject.recordset.length) { const e = new Error(`${entityType} not found`); e.status = 404; throw e; }
  if (entityType === "Unit") {
    const u = entityProject.recordset[0];
    if (!u.IsActive) { const e = new Error("This unit is no longer active"); e.status = 400; throw e; }
    // Land is held as a plot (EntityType 'Plot'), never through its unit row.
    if (u.IsLand) { const e = new Error("This is land — hold it from the plot list"); e.status = 400; throw e; }
    // A villa on plots can only go to whoever owns those plots, so a hold for
    // anyone else would only fail later, at booking.
    const cust = (await pool.request().input("aid", sql.Int, applicationId)
      .query("SELECT CustomerId FROM dbo.CrmApplication WHERE Id = @aid")).recordset[0]?.CustomerId ?? null;
    const { assertVillaBuyerOwnsLand } = require("./villaLand");
    await assertVillaBuyerOwnsLand(pool, [entityId], cust);
  }

  // Callers that are placing this hold as PART OF the same request that's
  // also changing the Application's ProjectId (e.g. crmApplications.js's
  // PUT /:id, saving Project+Unit together) must pass that new ProjectId
  // in explicitly — the SELECT above runs before their own UPDATE commits,
  // so app.recordset[0].ProjectId here is still the OLD value and would
  // false-positive this check against the very project the caller is about
  // to save. applicationProjectId is that caller-supplied effective value;
  // falls back to the DB row for callers not also touching ProjectId (e.g.
  // Booking/Parking creation, submit-time re-hold).
  const effectiveAppProjectId = applicationProjectId !== undefined ? applicationProjectId : app.recordset[0].ProjectId;
  if (entityProject.recordset[0].ProjectId !== effectiveAppProjectId) {
    const e = new Error(`This Application is for a different project than the ${entityType.toLowerCase()} being held`);
    e.status = 400;
    throw e;
  }

  await assertEntityNotTaken(pool, entityType, entityId, applicationId);

  const existing = await findActiveHold(pool, entityType, entityId);
  if (existing) { const e = new Error("This item already has an active hold"); e.status = 409; throw e; }

  // The UQ_CrmInventoryHold_ActiveEntity filtered unique index is the DB-level
  // backstop for the race that the findActiveHold() check above can't close
  // (two concurrent requests both read 0 rows before either INSERT commits).
  // Without this try/catch, the loser gets a raw SQL constraint-violation
  // message surfaced as a generic 500 instead of the same clean 409 the
  // app-layer check already produces for the non-race case.
  let result;
  try {
    result = await pool.request()
      .input("et", sql.NVarChar(20), entityType)
      .input("eid", sql.Int, entityId)
      .input("aid", sql.Int, applicationId)
      .input("until", sql.DateTime2(3), HOLD_UNTIL_SENTINEL)
      .input("reason", sql.NVarChar(500), reason || null)
      .input("cb", sql.Int, userId)
      .query(`
        INSERT INTO dbo.CrmInventoryHold (EntityType, EntityId, ApplicationId, HoldDays, HoldUntil, Reason, Status, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id, INSERTED.HoldUntil
        VALUES (@et, @eid, @aid, 0, @until, @reason, 'Active', @cb, SYSDATETIME())
      `);
  } catch (insertErr) {
    // Re-throw unique-constraint violations as the same clean 409 the
    // app-layer duplicate check above produces — keeps the error contract
    // identical whether the race is caught at the JS or DB level.
    if (insertErr.message && (insertErr.message.includes("UQ_CrmInventoryHold") || insertErr.message.toLowerCase().includes("unique"))) {
      const e = new Error("This item already has an active hold");
      e.status = 409;
      throw e;
    }
    throw insertErr;
  }

  // unitMaster.js's GET / caches LockHoldId/LockBookingNo per unit (server-side,
  // via the cache() middleware) and only ever gets invalidated by Unit Master's
  // own CRUD routes calling bumpCacheVersion("unit-master") — never by a hold
  // actually being placed here. Without this, the unit dropdown/matrix can keep
  // showing a just-held unit as free for the rest of that cache entry's TTL,
  // regardless of any client-side staleTime. Non-blocking: a failed bump just
  // means the cache catches up on its own TTL instead of instantly — it must
  // never fail the hold itself.
  if (entityType === "Unit") {
    bumpCacheVersion("unit-master").catch(() => {});
  } else if (entityType === "Parking") {
    bumpCacheVersion("parking-slot-master").catch(() => {});
    bumpCacheVersion("parking-master").catch(() => {});
  }
  try { getIo().emit("matrix:update", {}); } catch(e) {}
  return { id: result.recordset[0].Id, holdUntil: result.recordset[0].HoldUntil, applicantName: app.recordset[0].ApplicantName };
}

// Wraps placeHold() for automatic (non-staff-initiated) callers — e.g. the
// Application submit flow, which may run again if a Draft/Rejected
// application gets resubmitted. A genuine "already held by someone else"
// conflict still throws (409) so the caller can log it; only "already
// actively held by this SAME application" is treated as a no-op success,
// since re-placing an identical hold isn't an error, it's a re-submit.
async function placeHoldIfNeeded(pool, params) {
  try {
    return await placeHold(pool, params);
  } catch (e) {
    if (e.status === 409 && e.message === "This item already has an active hold") {
      const existing = await findActiveHold(pool, params.entityType, params.entityId);
      if (existing && existing.ApplicationId === params.applicationId) {
        return { id: existing.Id, holdUntil: existing.HoldUntil, alreadyHeld: true };
      }
    }
    throw e;
  }
}

async function releaseHold(pool, holdId, userId) {
  const row = await pool.request().input("id", sql.Int, holdId)
    .query("SELECT Id, Status, EntityType FROM dbo.CrmInventoryHold WHERE Id = @id");
  if (!row.recordset.length) { const e = new Error("Hold not found"); e.status = 404; throw e; }
  if (row.recordset[0].Status !== "Active") { const e = new Error("Only an active hold can be released"); e.status = 400; throw e; }

  await pool.request().input("id", sql.Int, holdId).input("ub", sql.Int, userId)
    .query("UPDATE dbo.CrmInventoryHold SET Status = 'Released', ReleasedBy = @ub, ReleasedAt = SYSDATETIME() WHERE Id = @id");

  // Same reasoning as placeHold's bump above — a released hold means the unit
  // is free again, and the unit-master cache needs to know that immediately,
  // not just whenever someone next edits Unit Master itself.
  if (row.recordset[0].EntityType === "Unit") {
    bumpCacheVersion("unit-master").catch(() => {});
  } else if (row.recordset[0].EntityType === "Parking") {
    bumpCacheVersion("parking-slot-master").catch(() => {});
    bumpCacheVersion("parking-master").catch(() => {});
  }
  try { getIo().emit("matrix:update", {}); } catch(e) {}
}

// Called from booking/parking-allotment creation. If the entity has an
// active hold for the SAME application, it converts (closes cleanly);
// if it's held for a DIFFERENT application, the sale is blocked — this is
// the server-side enforcement backing what the matrix already hides from
// "Available".
async function guardAndConvertHold(pool, entityType, entityId, applicationId) {
  const hold = await findActiveHold(pool, entityType, entityId);
  if (!hold) return;
  if (hold.ApplicationId !== applicationId) {
    const e = new Error(`This ${entityType.toLowerCase()} is on hold for another applicant`);
    e.status = 409;
    throw e;
  }
  await pool.request().input("id", sql.Int, hold.Id)
    .query("UPDATE dbo.CrmInventoryHold SET Status = 'Converted', ReleasedAt = SYSDATETIME() WHERE Id = @id");
  if (entityType === "Unit") {
    bumpCacheVersion("unit-master").catch(() => {});
  } else if (entityType === "Parking") {
    bumpCacheVersion("parking-slot-master").catch(() => {});
    bumpCacheVersion("parking-master").catch(() => {});
  }
  try { getIo().emit("matrix:update", {}); } catch(e) {}
}

// Releases every still-Active hold (Unit and/or Parking) tied to an
// Application — called when the Application itself is rejected/cancelled/
// expired. Holds never auto-expire, so this (plus a manual release) is the
// only way a dead Application's holds ever free the inventory back up.
// Booking cancellation already has its own equivalent cascade
// (crmCancellations.js) for the post-Booking stage; this covers the
// pre-Booking stage, where the Application itself is the only thing that
// was ever holding the entity.
async function releaseAllHoldsForApplication(pool, applicationId, userId) {
  const rows = await pool.request().input("aid", sql.Int, applicationId)
    .query("SELECT Id FROM dbo.CrmInventoryHold WHERE ApplicationId = @aid AND Status = 'Active'");
  for (const row of rows.recordset) {
    try {
      await releaseHold(pool, row.Id, userId);
    } catch (e) {
      // Non-blocking — same partial-failure tolerance as every other
      // cascade release in this codebase (see crmCancellations.js).
      console.error("[crm-hold-service] releaseAllHoldsForApplication failed for hold", row.Id, e.message);
    }
  }
  return { released: rows.recordset.length };
}

module.exports = {
  ENTITY_TYPES, findActiveHold, placeHold, placeHoldIfNeeded, releaseHold,
  guardAndConvertHold, releaseAllHoldsForApplication, assertEntityNotTaken,
};