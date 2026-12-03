// Shared helper for the CrmBookingAmendmentRequest queue — used by
// crmExtraCharges.js and crmParking.js whenever isLegalWorkStarted() gates a
// direct edit, and by crmBookingAmendments.js when an approver later applies
// the queued change for real.
const { sql } = require("../db");

async function createAmendmentRequest(pool, { bookingId, changeType, action, targetId, proposedChange, reason, requestedBy }) {
  if (targetId != null) {
    const dup = await pool.request()
      .input("bid", sql.Int, bookingId)
      .input("ct", sql.NVarChar(30), changeType)
      .input("tid", sql.Int, targetId)
      .query(`
        SELECT TOP 1 Id, Action FROM dbo.CrmBookingAmendmentRequest
        WHERE BookingId = @bid AND ChangeType = @ct AND TargetId = @tid AND Status = 'Pending'
      `);
    if (dup.recordset.length) {
      throw Object.assign(new Error(`A pending amendment (${dup.recordset[0].Action}) is already awaiting approval for this item.`), { status: 409 });
    }
  }
  const slotId = proposedChange?.ParkingSlotId != null && proposedChange.ParkingSlotId !== ""
    ? parseInt(proposedChange.ParkingSlotId, 10)
    : null;
  if (changeType === "ParkingAllotment" && action === "Add" && Number.isInteger(slotId) && slotId > 0) {
    const slotDup = await pool.request()
      .input("sid", sql.Int, slotId)
      .query(`
        SELECT TOP 1 Id FROM dbo.CrmBookingAmendmentRequest
        WHERE ChangeType = 'ParkingAllotment' AND Action = 'Add' AND Status = 'Pending'
          AND TRY_CAST(JSON_VALUE(ProposedChange, '$.ParkingSlotId') AS INT) = @sid
      `);
    if (slotDup.recordset.length) {
      throw Object.assign(new Error("Another pending parking amendment already claims this parking slot."), { status: 409 });
    }
  }
  const result = await pool.request()
    .input("bid", sql.Int, bookingId)
    .input("ct", sql.NVarChar(30), changeType)
    .input("act", sql.NVarChar(20), action)
    .input("tid", sql.Int, targetId != null ? targetId : null)
    .input("pc", sql.NVarChar(sql.MAX), JSON.stringify(proposedChange || {}))
    .input("reason", sql.NVarChar(500), reason)
    .input("rb", sql.Int, requestedBy)
    .query(`
      INSERT INTO dbo.CrmBookingAmendmentRequest
        (BookingId, ChangeType, Action, TargetId, ProposedChange, Reason, Status, RequestedBy, RequestedAt)
      OUTPUT INSERTED.Id
      VALUES (@bid, @ct, @act, @tid, @pc, @reason, 'Pending', @rb, SYSDATETIME())
    `);
  return result.recordset[0].Id;
}

module.exports = { createAmendmentRequest };
