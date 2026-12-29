// backend/services/saLedger.js
//
// Connects Sales Automation commission payouts to the core Finance GL.
// Mirrors crmLedger.js's pattern exactly: a poster function guarded by
// hasPosting() for idempotency, never allowed to block the business action
// it's attached to. Before this, SaCommission.Status = 'Paid' was a dead-end
// status flag — no AP/GL entry, no traceable disbursement.

const { sql } = require("../db");
const { getGLHeadId, postVoucher, hasPosting } = require("./generalLedger");
const { CRM_COLLECTIONS_ACCOUNT } = require("./crmLedger");

const SA_COMMISSION_EXPENSE_ACCOUNT = "Sales Commission Expense";
const SA_ADVERTISING_EXPENSE_ACCOUNT = "Advertising & Marketing Expense";
const PROVISIONAL_CREDIT_ACCOUNT = "Provisional Credit Available";

/**
 * One person's commission being paid, or recovered (a negative amount: the booking was cancelled or its price fell
 * after the payment).
 *   paid:      Dr Sales Commission Expense, Cr CRM Collections A/c (the same cash proxy as CRM brokerage payouts)
 *   recovered: the other way round
 */
async function postSaCommissionToGL(pool, shareId, userEmail) {
  if (await hasPosting(pool, "SaCommissionShare", shareId))
    return { posted: true, reason: "already posted (idempotent)" };

  const row = (await pool.request().input("id", sql.Int, shareId).query(`
    SELECT s.Id, s.CommissionId, s.Level, s.Amount, s.PaidAt, u.name AS PersonName, c.FollowsBooking, b.CompanyId, b.ProjectId
    FROM dbo.SaCommissionShare s
    JOIN dbo.SaCommission c ON c.Id = s.CommissionId
    LEFT JOIN dbo.Users u ON u.id = s.UserId
    LEFT JOIN dbo.CrmBooking b ON b.Id = c.BookingId
    WHERE s.Id = @id`)).recordset[0];
  if (!row) return { posted: false, reason: `Commission share ${shareId} not found` };
  // Paid before each person had a line of their own: one voucher covered the whole commission.
  if (!row.FollowsBooking && (await hasPosting(pool, "SaCommission", row.CommissionId)))
    return { posted: true, reason: "already posted with its commission" };
  const amount = Math.round((Number(row.Amount) || 0) * 100) / 100;
  if (!amount) return { none: true, reason: `Commission share ${shareId} has no amount to pay` };

  const expense = await getGLHeadId(pool, SA_COMMISSION_EXPENSE_ACCOUNT);
  const collections = await getGLHeadId(pool, CRM_COLLECTIONS_ACCOUNT);
  const docNo = `SACOMM-${row.CommissionId}-${shareId}`;
  const what = `${docNo} — commission ${amount > 0 ? "paid to" : "recovered from"} ${row.PersonName || (row.Level === "TeamLead" ? "team lead" : "salesperson")}`;
  const [debit, credit] = amount > 0 ? [expense, collections] : [collections, expense];
  await postVoucher(pool, {
    voucherNo: docNo,
    voucherDate: row.PaidAt || new Date(),
    sourceType: "SaCommissionShare",
    sourceId: shareId,
    companyId: row.CompanyId ?? null,
    projectId: row.ProjectId ?? null,
    createdBy: userEmail,
    legs: [{ lHeadId: debit, debit: Math.abs(amount), narration: what }, { lHeadId: credit, credit: Math.abs(amount), narration: what }],
  });
  return { posted: true };
}

/**
 * A marketing/ad-platform vendor invoice being paid — real cash paid to an
 * external vendor for ad spend. Previously PaymentStatus was just a free
 * field on SaMarketingInvoice with no AP/GL linkage at all.
 *   Dr Advertising & Marketing Expense ... base spend, company incurs the cost
 *   Dr Provisional Credit Available ...... GST on the invoice (input tax
 *                                           credit — same account GRN/Expense
 *                                           Booking already use, not folded
 *                                           into the expense line)
 *   Cr CRM Collections A/c ................ cash leaves
 */
async function postSaMarketingInvoiceToGL(pool, invoiceId, userEmail) {
  if (await hasPosting(pool, "SaMarketingInvoice", invoiceId))
    return { posted: true, reason: "already posted (idempotent)" };

  const r = await pool.request().input("id", sql.Int, invoiceId).query(`
    SELECT i.Id, i.InvoiceNumber, i.VendorName, i.InvoiceDate, i.Amount, i.GstAmount, i.TotalAmount
    FROM dbo.SaMarketingInvoice i
    WHERE i.Id = @id
  `);
  const row = r.recordset[0];
  if (!row) return { posted: false, reason: `SaMarketingInvoice ${invoiceId} not found` };

  const baseAmount = Number(row.Amount) || 0;
  const gstAmount = Number(row.GstAmount) || 0;
  const total = Math.round((baseAmount + gstAmount) * 100) / 100;
  if (total <= 0) return { none: true, reason: `Invoice ${invoiceId} has no amount to pay` };

  const expenseHeadId = await getGLHeadId(pool, SA_ADVERTISING_EXPENSE_ACCOUNT);
  const collectionsHeadId = await getGLHeadId(pool, CRM_COLLECTIONS_ACCOUNT);
  const docNo = row.InvoiceNumber || `SAINV-${invoiceId}`;

  const legs = [
    { lHeadId: expenseHeadId, debit: baseAmount, narration: `${docNo} — ad spend paid to ${row.VendorName || "vendor"}` },
  ];
  if (gstAmount > 0) {
    const creditHeadId = await getGLHeadId(pool, PROVISIONAL_CREDIT_ACCOUNT);
    legs.push({ lHeadId: creditHeadId, debit: gstAmount, narration: `${docNo} — GST input credit` });
  }
  legs.push({ lHeadId: collectionsHeadId, credit: total, narration: `${docNo} — marketing invoice paid (${row.VendorName || "vendor"})` });

  await postVoucher(pool, {
    voucherNo: docNo,
    voucherDate: row.InvoiceDate || new Date(),
    sourceType: "SaMarketingInvoice",
    sourceId: invoiceId,
    companyId: null,
    projectId: null,
    createdBy: userEmail,
    legs,
  });
  return { posted: true };
}

module.exports = {
  SA_COMMISSION_EXPENSE_ACCOUNT,
  SA_ADVERTISING_EXPENSE_ACCOUNT,
  postSaCommissionToGL,
  postSaMarketingInvoiceToGL,
};
