const { sql } = require("../db");
const { DEAD_BOOKING_STATUSES } = require("../constants/crmStatuses");

async function findCrmBrokerageConflict(pool, bookingId) {
  if (!bookingId) return null;
  const result = await pool.request()
    .input("bid", sql.Int, bookingId)
    .query(`
      SELECT TOP 1 Id, BrokerName, Status
      FROM dbo.CrmBrokerageMaster
      WHERE BookingId = @bid
      ORDER BY CreatedAt DESC, Id DESC
    `);
  return result.recordset[0] || null;
}

async function assertNoChannelPartnerBrokerageConflict(pool, bookingId, channelPartnerId, cpAmount) {
  const hasChannelPartnerPayout = !!channelPartnerId || Number(cpAmount || 0) > 0;
  if (!hasChannelPartnerPayout) return;

  const conflict = await findCrmBrokerageConflict(pool, bookingId);
  if (!conflict) return;

  const broker = conflict.BrokerName ? ` for broker ${conflict.BrokerName}` : "";
  const error = new Error(`CRM brokerage already exists for this booking${broker}; use the CRM brokerage Finance-payment flow instead of SA channel-partner commission.`);
  error.statusCode = 409;
  error.conflict = {
    crmBrokerageId: conflict.Id,
    brokerName: conflict.BrokerName || null,
    status: conflict.Status || null,
  };
  throw error;
}

// ── Commission rules ──────────────────────────────────────────────────────────────────────────────────────────────
// A booking that earns nothing. Transferred is left out: the buyer resold the unit, so our own sale stands.
const NO_COMMISSION_BOOKING_SQL = `(${DEAD_BOOKING_STATUSES.filter((s) => s !== "Transferred").map((s) => `N'${s}'`).join(", ")})`;
// What the rate applies to: the booking's price before GST.
const commissionValueSql = (b = "b.") => `(ISNULL(${b}GrandTotal, ISNULL(${b}TotalValue, 0)) - ISNULL(${b}TotalGstAmount, 0))`;

// The rates a sale earns, as columns SpRate and TlRate of `r`: the salesperson's own, else their team's, else the
// company's. `person` and `lead` are the user ids as SQL.
const ratesSql = (person, lead) => `
  OUTER APPLY (SELECT TOP 1 t.Id FROM dbo.SaTeam t WHERE t.IsActive = 1 AND (t.TeamLeadUserId = ${lead}
      OR EXISTS (SELECT 1 FROM dbo.SaSalesTeam m WHERE m.TeamId = t.Id AND m.IsActive = 1 AND m.MemberUserId = ${person}))
    ORDER BY CASE WHEN EXISTS (SELECT 1 FROM dbo.SaSalesTeam m WHERE m.TeamId = t.Id AND m.IsActive = 1 AND m.MemberUserId = ${person}) THEN 0 ELSE 1 END, t.Id) team
  LEFT JOIN dbo.SaCommissionRate own ON own.UserId = ${person}
  LEFT JOIN dbo.SaCommissionRate tm ON tm.TeamId = team.Id
  LEFT JOIN dbo.SaCommissionRate co ON co.TeamId IS NULL AND co.UserId IS NULL
  CROSS APPLY (SELECT COALESCE(own.SpRate, tm.SpRate, co.SpRate) AS SpRate, COALESCE(own.TlRate, tm.TlRate, co.TlRate) AS TlRate) r`;

// Who earns on a lead (`l`), as columns PersonId and LeadId of `who`: whoever holds it. A team lead who sells it
// themself earns both shares.
const EARNERS_SQL = `
  OUTER APPLY (SELECT TOP 1 m.TeamLeadUserId FROM dbo.SaSalesTeam m WHERE m.MemberUserId = l.AssignedSalespersonId AND m.IsActive = 1) mine
  CROSS APPLY (SELECT ISNULL(l.AssignedSalespersonId, l.AssignedTeamLeadId) AS PersonId, ISNULL(l.AssignedTeamLeadId, mine.TeamLeadUserId) AS LeadId) who`;

// What each level should have earned by now, next to its lines. A commission that is cancelled, or whose booking is
// dead, should have earned nothing. Older commissions (FollowsBooking = 0) keep their typed amounts unless cancelled.
const DUE_SQL = `
  SELECT c.Id AS CommissionId, v.Level, v.UserId, v.Rate, own.OpenId, own.OpenAmount, own.OpenUser, own.OpenRate, due.Amount - own.Paid AS Want
  FROM dbo.SaCommission c
  LEFT JOIN dbo.CrmBooking b ON b.Id = c.BookingId
  CROSS APPLY (VALUES (N'Salesperson', c.SalespersonId, c.SpRate), (N'TeamLead', c.TeamLeadId, c.TlRate)) v(Level, UserId, Rate)
  CROSS APPLY (SELECT CASE WHEN c.CancelledAt IS NOT NULL OR v.UserId IS NULL OR b.Id IS NULL OR b.IsActive = 0 OR b.Status IN ${NO_COMMISSION_BOOKING_SQL} THEN 0
      ELSE ROUND(${commissionValueSql()} * ISNULL(v.Rate, 0) / 100, 2) END AS Amount) due
  CROSS APPLY (SELECT ISNULL(SUM(CASE WHEN s.Status = 'Paid' THEN s.Amount END), 0) AS Paid,
      MAX(CASE WHEN s.Status IN ('Pending', 'Approved') THEN s.Id END) AS OpenId, MAX(CASE WHEN s.Status IN ('Pending', 'Approved') THEN s.Amount END) AS OpenAmount,
      MAX(CASE WHEN s.Status IN ('Pending', 'Approved') THEN s.UserId END) AS OpenUser, MAX(CASE WHEN s.Status IN ('Pending', 'Approved') THEN s.Rate END) AS OpenRate
    FROM dbo.SaCommissionShare s WHERE s.CommissionId = c.Id AND s.Level = v.Level) own
  WHERE (c.FollowsBooking = 1 OR c.CancelledAt IS NOT NULL) AND (@only IS NULL OR c.Id = @only)
    AND (due.Amount - own.Paid <> ISNULL(own.OpenAmount, 0) OR (own.OpenId IS NOT NULL AND (ISNULL(own.OpenUser, 0) <> ISNULL(v.UserId, 0) OR ISNULL(own.OpenRate, 0) <> ISNULL(v.Rate, 0))))`;
// A unit change closes the old booking and carries the sale on in a new one: the commission goes with it.
const MOVED_SQL = `
  FROM dbo.SaCommission c JOIN dbo.CrmBooking b ON b.Id = c.BookingId AND b.Status = N'UnitChanged'
  JOIN dbo.CrmPropertyChangeRequest q ON q.Id = b.ClosedByUnitChangeId AND q.TargetBookingId IS NOT NULL
  WHERE c.FollowsBooking = 1 AND c.CancelledAt IS NULL AND (@only IS NULL OR c.Id = @only)
    AND NOT EXISTS (SELECT 1 FROM dbo.SaCommission o WHERE o.BookingId = q.TargetBookingId AND o.CancelledAt IS NULL)`;

/** Brings the shares in line with their bookings: a new price, a unit change, a cancellation. A line not yet paid is
 *  corrected (and needs approval again); a paid one never changes, the difference becomes a line of its own, negative
 *  when it is to be recovered. Nothing is written when nothing differs. */
async function syncCommissions(pool, commissionId = null) {
  await pool.request().input("only", sql.Int, commissionId).query(`
    SET NOCOUNT ON;
    IF EXISTS (SELECT 1 ${MOVED_SQL}) OR EXISTS (${DUE_SQL})
    BEGIN
      SET XACT_ABORT ON;
      BEGIN TRAN;
      EXEC sp_getapplock @Resource = 'sa-commission-sync', @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 15000;
      UPDATE c SET BookingId = q.TargetBookingId, UpdatedAt = SYSDATETIME() ${MOVED_SQL};
      DECLARE @due TABLE (CommissionId INT, Level NVARCHAR(20), UserId INT, Rate DECIMAL(5,2), OpenId INT, OpenAmount DECIMAL(18,2), OpenUser INT, OpenRate DECIMAL(5,2), Want DECIMAL(18,2));
      INSERT INTO @due ${DUE_SQL};
      UPDATE s SET Status = 'Cancelled', UpdatedAt = SYSDATETIME()
      FROM dbo.SaCommissionShare s JOIN @due d ON d.OpenId = s.Id WHERE d.Want = 0 AND s.Status IN ('Pending', 'Approved');
      UPDATE s SET Amount = d.Want, UserId = d.UserId, Rate = d.Rate, Status = CASE WHEN d.Want < 0 THEN 'Approved' ELSE 'Pending' END,
        ApprovedBy = NULL, ApprovedAt = NULL, UpdatedAt = SYSDATETIME()
      FROM dbo.SaCommissionShare s JOIN @due d ON d.OpenId = s.Id WHERE d.Want <> 0 AND s.Status IN ('Pending', 'Approved');
      INSERT INTO dbo.SaCommissionShare (CommissionId, Level, UserId, Rate, Amount, Status)
      SELECT CommissionId, Level, UserId, Rate, Want, CASE WHEN Want < 0 THEN 'Approved' ELSE 'Pending' END FROM @due WHERE OpenId IS NULL AND Want <> 0;
      UPDATE c SET BookingValue = ${commissionValueSql()} FROM dbo.SaCommission c JOIN dbo.CrmBooking b ON b.Id = c.BookingId
      WHERE c.Id IN (SELECT CommissionId FROM @due) AND c.FollowsBooking = 1;
      COMMIT;
    END`);
}

/** A new booking that came from a lead gets its commission, waiting for approval. Nothing is made when no rate is set,
 *  or for the new booking of a unit change (the old commission moves there). Never stops the booking. */
async function commissionForBooking(pool, bookingId, actor) {
  try {
    const made = await pool.request().input("bid", sql.Int, bookingId).input("by", sql.Int, actor || null).query(`
      DECLARE @new TABLE (Id INT);
      INSERT INTO dbo.SaCommission (LeadId, BookingId, SalespersonId, TeamLeadId, BookingValue, SpRate, TlRate, FollowsBooking, CreatedBy)
      OUTPUT INSERTED.Id INTO @new
      SELECT TOP 1 l.Id, b.Id, who.PersonId, who.LeadId, ${commissionValueSql()}, r.SpRate, r.TlRate, 1, @by
      FROM dbo.CrmBooking b JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId JOIN dbo.SaLead l ON l.Id = a.LeadId
      ${EARNERS_SQL} ${ratesSql("who.PersonId", "who.LeadId")}
      WHERE b.Id = @bid AND who.PersonId IS NOT NULL AND (ISNULL(r.SpRate, 0) > 0 OR ISNULL(r.TlRate, 0) > 0)
        AND NOT EXISTS (SELECT 1 FROM dbo.SaCommission c WHERE c.BookingId = b.Id AND c.CancelledAt IS NULL)
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmPropertyChangeRequest q WHERE q.TargetApplicationId = a.Id);
      SELECT Id FROM @new;`);
    if (made.recordset[0]) await syncCommissions(pool, made.recordset[0].Id);
  } catch (e) {
    console.error("[sa-commissions] commission for booking", bookingId, "not made:", e.message);
  }
}

module.exports = {
  findCrmBrokerageConflict,
  assertNoChannelPartnerBrokerageConflict,
  NO_COMMISSION_BOOKING_SQL, commissionValueSql, ratesSql, EARNERS_SQL, syncCommissions, commissionForBooking,
};
