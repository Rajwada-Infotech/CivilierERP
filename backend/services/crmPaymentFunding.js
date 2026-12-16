const { sql } = require("../db");
const { REFUND_CLOSED_SQL } = require("../constants/crmStatuses");

function onAccountAvailableSql(alias = "o") {
  const remaining = `${alias}.Amount - ISNULL(${alias}.AppliedAmount, 0)`;
  const reserved = `ISNULL((SELECT SUM(r.GrossAmount) FROM dbo.CrmRefund r
      WHERE r.SourceOnAccountId = ${alias}.Id AND r.Status NOT IN ${REFUND_CLOSED_SQL}), 0)
    + ISNULL((SELECT SUM(t.Amount) FROM dbo.CrmRebookingTransfer t
      WHERE t.HeldOnAccountId = ${alias}.Id AND t.Status NOT IN ('Rejected', 'Applied')), 0)`;
  return `CASE
    WHEN ISNULL(${alias}.Status, '') IN ('Bounced', 'Held', 'Void', 'Cancelled', 'Refunded') THEN 0
    WHEN ${remaining} - (${reserved}) > 0 THEN ${remaining} - (${reserved})
    ELSE 0 END`;
}

// onAccountAvailableSql() contains subqueries, and SQL Server refuses a
// subquery inside SUM(). Anything that totals available on-account money
// selects FROM this instead and SUMs `${alias}.AvailableAmount`.
function onAccountWithAvailableSql(alias = "o") {
  return `(SELECT ${alias}.*, ${onAccountAvailableSql(alias)} AS AvailableAmount
    FROM dbo.CrmOnAccountPayment ${alias}) ${alias}`;
}

// Money entered for a booking that Finance has not been handed yet: its Money Receipts still waiting to go (they go when
// the Director approves the booking), or, before any receipt exists, the token typed on the application.
function recordedMoneySql(bookingIdExpr) {
  return `(SELECT CASE WHEN COUNT(_mr.Id) = 0
      THEN (SELECT CASE WHEN _bkf.TokenType = N'Amount' THEN ISNULL(_bkf.TokenValue, 0) ELSE 0 END FROM dbo.CrmBooking _bkf WHERE _bkf.Id = ${bookingIdExpr})
      ELSE ISNULL(SUM(CASE WHEN _mr.Status = N'Pending' AND _mr.ReceivedPaymentId IS NULL THEN _mr.Amount ELSE 0 END), 0) END
    FROM dbo.CrmMoneyReceipt _mr WHERE _mr.BookingId = ${bookingIdExpr})`;
}

// SQL twin of getBookingFunding for larger list queries. The caller supplies
// a trusted booking-id expression (for example `b.Id` or `@bid`).
function bookingFullyFundedSql(bookingIdExpr) {
  return `COALESCE((SELECT SUM(CASE WHEN _pmf1.Status = 'Waived' THEN 0 ELSE ISNULL(_pmf1.AmountDue, 0) END)
      FROM dbo.CrmPaymentMilestone _pmf1 WHERE _pmf1.BookingId = ${bookingIdExpr}),
      (SELECT ISNULL(NULLIF(_bbf.GrandTotal, 0), _bbf.TotalValue) FROM dbo.CrmBooking _bbf WHERE _bbf.Id = ${bookingIdExpr}), 0)
    <= ISNULL((SELECT SUM(ISNULL(_pmf2.AmountPaid, 0)) FROM dbo.CrmPaymentMilestone _pmf2
      WHERE _pmf2.BookingId = ${bookingIdExpr}), 0)
      + ISNULL((SELECT SUM(_oaf.AvailableAmount)
        FROM ${onAccountWithAvailableSql("_oaf")} WHERE _oaf.BookingId = ${bookingIdExpr}), 0) + 0.009`;
}

// What a booking must fund and what has funded it, as APPLY clauses on a dbo.CrmBooking alias (fm.RequiredAmount,
// fm.MilestonePaid, fo.OnAccountAvailable). Applied deposits are already represented in milestone AmountPaid, so the
// available side only includes each valid deposit's unapplied remainder.
function bookingFundingApplySql(alias = "b") {
  return `OUTER APPLY (SELECT CASE WHEN COUNT(m.Id) = 0
        THEN ISNULL(NULLIF(${alias}.GrandTotal, 0), ${alias}.TotalValue)
        ELSE ISNULL(SUM(CASE WHEN m.Status = 'Waived' THEN 0 ELSE ISNULL(m.AmountDue, 0) END), 0)
      END AS RequiredAmount,
      ISNULL(SUM(ISNULL(m.AmountPaid, 0)), 0) AS MilestonePaid
    FROM dbo.CrmPaymentMilestone m WHERE m.BookingId = ${alias}.Id) fm
    OUTER APPLY (SELECT ISNULL(SUM(o.AvailableAmount), 0) AS OnAccountAvailable
      FROM ${onAccountWithAvailableSql("o")} WHERE o.BookingId = ${alias}.Id) fo`;
}

async function getBookingFunding(pool, bookingId) {
  const result = await pool.request().input("bid", sql.Int, bookingId).query(`
    SELECT fm.RequiredAmount, fm.MilestonePaid, fo.OnAccountAvailable
    FROM dbo.CrmBooking b
    ${bookingFundingApplySql("b")}
    WHERE b.Id = @bid
  `);
  const row = result.recordset[0] || {};
  const requiredAmount = Math.max(0, Number(row.RequiredAmount) || 0);
  const milestonePaid = Math.max(0, Number(row.MilestonePaid) || 0);
  const onAccountAvailable = Math.max(0, Number(row.OnAccountAvailable) || 0);
  const totalFunded = milestonePaid + onAccountAvailable;
  return {
    requiredAmount,
    milestonePaid,
    onAccountAvailable,
    totalFunded,
    shortfall: Math.max(0, Math.round((requiredAmount - totalFunded) * 100) / 100),
  };
}

// A booking's Held credit (a cancelled booking's money set aside, dbo.CrmOnAccountPayment Status 'Held') that is still
// free: what is left of each held row after the refunds and re-booking transfers that claim it. One SQL expression for
// every screen and check that shows or uses it; param is the booking id parameter, e.g. "@bid".
function heldCreditAvailableSql(param) {
  const { REFUND_CLOSED_SQL } = require("../constants/crmStatuses");
  const free = `oa.Amount - ISNULL(oa.AppliedAmount, 0)
          - ISNULL((SELECT SUM(r.GrossAmount) FROM dbo.CrmRefund r WHERE r.SourceOnAccountId = oa.Id AND r.Status NOT IN ${REFUND_CLOSED_SQL}), 0)
          - ISNULL((SELECT SUM(t.Amount) FROM dbo.CrmRebookingTransfer t WHERE t.HeldOnAccountId = oa.Id AND t.Status NOT IN ('Rejected', 'Applied')), 0)`;
  return `ISNULL((SELECT SUM(CASE WHEN ${free} > 0 THEN ${free} ELSE 0 END)
          FROM dbo.CrmOnAccountPayment oa WHERE oa.BookingId = ${param} AND oa.Status = 'Held'), 0)`;
}

module.exports = { heldCreditAvailableSql, getBookingFunding, bookingFundingApplySql, bookingFullyFundedSql, onAccountAvailableSql, recordedMoneySql, onAccountWithAvailableSql };
