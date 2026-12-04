"use strict";
// Legal lists — Purchase & sale. Moved unchanged from masterConfig.js; assembled there in this order.
const { ACTIVE, VERIFICATION, REVIEW, LAND_ID, landChild, person } = require("./shared");

module.exports = {
  // ── Phase 4: purchase & sale ──
  "land-transaction": landChild("Purchase / Sale", "LegalLandTransaction", "TransactionId",
    "Purchase and sale transactions of this land. Expenses never change the land value; the balance is value minus verified payments.", {
      label: "r.TransactionNo + ' - ' + r.TxnType + ' - ' + r.BuyerName", orderBy: "TransactionId",
      unique: [["TransactionNo"], "This transaction number already exists"],
      // The same area cannot be sold twice: live sales (not cancelled) may not exceed the land's area.
      check: async (pool, values, id) => {
        if (values.TxnType !== "Sale" || values.TxnStatus === "Cancelled") return null;
        const r = (await pool.request().input("Land", values.LandId).input("Id", id || 0).input("Area", values.TxnArea).input("Unit", values.AreaUnitId).query(`
          SELECT l.Area * lu.SqFtFactor AS landSqft,
                 ISNULL((SELECT SUM(t.TxnArea * tu.SqFtFactor) FROM dbo.LegalLandTransaction t JOIN dbo.LegalAreaUnit tu ON tu.AreaUnitId = t.AreaUnitId
                          WHERE t.LandId = @Land AND t.TxnType = N'Sale' AND t.TxnStatus <> N'Cancelled' AND t.IsActive = 1 AND t.TransactionId <> @Id), 0) AS soldSqft,
                 @Area * (SELECT SqFtFactor FROM dbo.LegalAreaUnit WHERE AreaUnitId = @Unit) AS thisSqft
          FROM dbo.LegalLand l LEFT JOIN dbo.LegalAreaUnit lu ON lu.AreaUnitId = l.AreaUnitId WHERE l.LandId = @Land`)).recordset[0];
        if (!r?.landSqft) return null;
        const left = r.landSqft - r.soldSqft;
        return r.thisSqft > left + 0.01 ? `Only ${Math.max(left, 0).toFixed(0)} sq ft of this land is still unsold; the same area cannot be sold twice` : null;
      },
      fields: [
        LAND_ID,
        { name: "TransactionNo", label: "Transaction number", type: "text", max: 30, auto: "TXN" },
        { name: "TxnType", label: "Purchase or sale", type: "select", required: true, options: ["Purchase", "Sale"], default: "Purchase" },
        { name: "BuyerName", label: "Buyer / company", type: "text", required: true, max: 200 },
        { name: "BuyerId", label: "Buyer (Buyer list)", type: "ref", ref: "person", hidden: true },
        { name: "SellerNames", label: "Seller(s)", type: "text", required: true, max: 500 },
        { name: "TxnArea", label: "Area", type: "decimal", required: true, min: 0.000001 },
        { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", required: true },
        { name: "RatePerUnit", label: "Rate per unit (₹)", type: "decimal" },
        { name: "TotalValue", label: "Total value (₹)", type: "decimal", required: true, min: 0.01 },
        { name: "AdvanceAmount", label: "Advance amount (₹)", type: "decimal" },
        { name: "AgreementDate", label: "Agreement date", type: "date" },
        { name: "ExpectedRegistrationDate", label: "Expected registration date", type: "date" },
        { name: "PaymentTerms", label: "Payment terms", type: "textarea", max: 1000 },
        { name: "BrokerName", label: "Broker", type: "text", max: 200 },
        { name: "BrokerCommission", label: "Broker commission (₹)", type: "decimal" },
        { name: "AdvocateFees", label: "Advocate fees (₹)", type: "decimal" },
        { name: "OtherExpenses", label: "Other expenses (₹)", type: "decimal" },
        { name: "AgreementFileId", label: "Agreement document", type: "file" },
        { name: "TxnStatus", label: "Transaction status", type: "select", required: true, options: ["Draft", "Negotiation", "Agreement Signed", "Payment in Progress", "Registered", "Completed", "Cancelled"], default: "Draft" },
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  payment: landChild("Payment", "LegalPayment", "PaymentId",
    "Each payment or receipt on its own record, verified separately. Editing a verified payment sends it back for verification.", {
      label: "CONVERT(NVARCHAR(10), r.PaymentDate, 105) + ' ₹' + CONVERT(NVARCHAR(30), r.Amount)", orderBy: "PaymentDate, PaymentId", review: REVIEW,
      // The chain: a land bought through the module pays at Deed Registration → Payments (with its balance and date
      // checks); this form is for existing / backlog land's earlier purchase. No payment is dated in the future.
      check: async (pool, values) => {
        if (values.PaymentDate && String(values.PaymentDate).slice(0, 10) > new Date().toISOString().slice(0, 10)) return "A payment cannot be dated in the future";
        const l = (await pool.request().input("L", values.LandId).query("SELECT EntryType FROM dbo.LegalLand WHERE LandId = @L")).recordset[0];
        return l?.EntryType === "New Acquisition" ? "This land is bought through the Legal module — record its payments at Deed Registration → Payments" : null;
      },
      fields: [
        LAND_ID,
        // Optional: payments of older (backlog) purchases are recorded without a purchase entered here.
        { name: "TransactionId", label: "Against purchase / sale (optional)", type: "ref", ref: "land-transaction", filterBy: "LandId" },
        { name: "PaymentDate", label: "Payment date", type: "date", required: true, default: "today" },
        { name: "TxnTypeId", label: "Payment purpose", type: "ref", ref: "txn-type", required: true },
        { name: "Amount", label: "Amount (₹)", type: "decimal", required: true, min: 0.01 },
        { name: "PaymentModeId", label: "Payment mode", type: "ref", ref: "payment-mode", required: true },
        { name: "Payer", label: "Payer", type: "text", max: 200 },
        { name: "Payee", label: "Payee", type: "text", max: 200 },
        { name: "BankRef", label: "Bank / account reference", type: "text", max: 100 },
        { name: "TransactionRef", label: "Transaction ID / cheque no.", type: "text", max: 100 },
        { name: "ReceiptNo", label: "Receipt number", type: "text", max: 60 },
        { name: "ReceiptFileId", label: "Receipt", type: "file" },
        VERIFICATION,
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  expense: landChild("Expense", "LegalExpense", "ExpenseId",
    "Broker, advocate, survey and government expenses — tracked apart from the land value.", {
      label: "CONVERT(NVARCHAR(10), r.ExpenseDate, 105) + ' ₹' + CONVERT(NVARCHAR(30), r.Amount)", orderBy: "ExpenseDate",
      fields: [
        LAND_ID,
        { name: "TransactionId", label: "Purchase / sale", type: "ref", ref: "land-transaction", filterBy: "LandId" },
        { name: "ExpenseTypeId", label: "Expense type", type: "ref", ref: "expense-type", required: true },
        { name: "ExpenseDate", label: "Expense date", type: "date", required: true, default: "today" },
        { name: "Amount", label: "Amount (₹)", type: "decimal", required: true, min: 0.01 },
        { name: "PaidTo", label: "Paid to", type: "text", max: 200 },
        { name: "PaymentModeId", label: "Payment mode", type: "ref", ref: "payment-mode" },
        { name: "ReceiptFileId", label: "Receipt", type: "file" },
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  valuation: landChild("Valuation & Survey", "LegalValuation", "ValuationId",
    "Market and government valuation, from a stated source (never an assumed fixed rate), and the survey findings.", {
      label: "CONVERT(NVARCHAR(10), r.ValuationDate, 105) + ' - ' + r.ValuationSource", orderBy: "ValuationDate", review: REVIEW,
      fields: [
        LAND_ID,
        { name: "ValuationDate", label: "Valuation date", type: "date", required: true },
        { name: "LandArea", label: "Land area", type: "decimal" },
        { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", requiredWith: "LandArea" },
        { name: "MarketRate", label: "Market rate per unit (₹)", type: "decimal" },
        { name: "EstimatedMarketValue", label: "Estimated market value (₹)", type: "decimal" },
        { name: "GovernmentValuation", label: "Government valuation (₹)", type: "decimal" },
        { name: "ValuationSource", label: "Valuation source", type: "text", required: true, max: 300 },
        { name: "ValuationFileId", label: "Valuation report", type: "file" },
        { name: "Surveyor", label: "Surveyor", type: "text", max: 200 },
        { name: "SurveyDate", label: "Survey date", type: "date" },
        { name: "SurveyFileId", label: "Survey report", type: "file" },
        { name: "GpsLatitude", label: "GPS latitude", type: "decimal", signed: true, min: -90, maxValue: 90 },
        { name: "GpsLongitude", label: "GPS longitude", type: "decimal", signed: true, min: -180, maxValue: 180 },
        { name: "BoundaryFindings", label: "Boundary findings", type: "textarea", max: 1000 },
        VERIFICATION,
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  agreement: landChild("Agreement", "LegalAgreement", "AgreementId",
    "The purchase / sale agreement. Signed, Cancelled and Expired are set by a reviewer.", {
      label: "r.AgreementNo + ' - ' + r.AgreementStatus", orderBy: "AgreementDate, AgreementId",
      unique: [["AgreementNo"], "This agreement number already exists"],
      review: { field: "AgreementStatus", by: "ApprovedBy", at: "ApprovedAt", free: ["Draft", "Under Review", "Awaiting Signature"] },
      check: async (_pool, values) =>
        values.AgreementStatus === "Signed" && (values.BuyerSignature !== "Signed" || values.SellerSignature !== "Signed")
          ? "An agreement is Signed only when both the buyer's and the seller's signatures are Signed" : null,
      fields: [
        LAND_ID,
        { name: "AgreementNo", label: "Agreement number", type: "text", max: 30, auto: "AGR" },
        { name: "TransactionId", label: "Purchase / sale", type: "ref", ref: "land-transaction", filterBy: "LandId", required: true, fill: { TotalValue: "TotalValue", AdvanceAmount: "AdvanceAmount", AgreedArea: "TxnArea", AreaUnitId: "AreaUnitId", AgreedRate: "RatePerUnit" } },
        { name: "AgreementType", label: "Agreement type", type: "select", required: true, options: ["Agreement for Sale", "Purchase Agreement", "MoU", "Other"], default: "Agreement for Sale" },
        { name: "AgreedArea", label: "Agreed area", type: "decimal" },
        { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", requiredWith: "AgreedArea" },
        { name: "AgreedRate", label: "Agreed rate (₹)", type: "decimal" },
        { name: "TotalValue", label: "Total agreement value (₹)", type: "decimal", required: true, min: 0.01 },
        { name: "AdvanceAmount", label: "Advance amount (₹)", type: "decimal" },
        { name: "PaymentSchedule", label: "Payment schedule", type: "textarea", max: 1000 },
        { name: "AgreementDate", label: "Agreement date", type: "date", required: true },
        { name: "ExpectedRegistrationDate", label: "Expected registration date", type: "date", after: "AgreementDate" },
        { name: "ExpiryDate", label: "Agreement expiry date", type: "date", after: "AgreementDate" },
        { name: "Terms", label: "Terms & conditions", type: "textarea", max: 2000 },
        { name: "BrokerDetails", label: "Broker details", type: "text", max: 300 },
        { name: "AdvocateId", label: "Advocate", type: "ref", ref: "advocate" },
        { name: "AgreementFileId", label: "Agreement document", type: "file" },
        { name: "BuyerSignature", label: "Buyer signature", type: "select", required: true, options: ["Pending", "Signed"], default: "Pending" },
        { name: "SellerSignature", label: "Seller signature", type: "select", required: true, options: ["Pending", "Signed"], default: "Pending" },
        { name: "AgreementStatus", label: "Agreement status", type: "select", required: true, options: ["Draft", "Under Review", "Awaiting Signature", "Signed", "Cancelled", "Expired"], default: "Draft" },
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  "party-approval": landChild("Buyer & Seller Approval", "LegalPartyApproval", "ApprovalId",
    "Each buyer, seller and co-owner's consent to the agreement, listed separately.", {
      label: "r.PartyName + ' (' + r.PartyRole + ') - ' + r.ConsentStatus", orderBy: "AgreementId, PartyRole",
      unique: [["AgreementId", "PartyName", "PartyRole"], "This party is already listed on this agreement in this role"],
      review: { field: "ConsentStatus", by: "RecordedBy", at: "RecordedAt", free: ["Pending", "Signature Pending"] },
      fields: [
        LAND_ID,
        { name: "AgreementId", label: "Agreement", type: "ref", ref: "agreement", filterBy: "LandId", required: true },
        { name: "PartyName", label: "Party name", type: "text", required: true, max: 200 },
        { name: "PersonId", label: "Party from Seller / Buyer list (optional)", type: "ref", ref: "person", fill: { PartyName: "FullName" } },
        { name: "PartyRole", label: "Role", type: "select", required: true, options: ["Buyer", "Seller", "Co-owner", "Legal Heir", "Authorized Signatory"] },
        { name: "OwnershipSharePct", label: "Ownership share (%)", type: "decimal", maxValue: 100 },
        { name: "ConsentStatus", label: "Consent", type: "select", required: true, options: ["Pending", "Approved", "Rejected", "Signature Pending", "Not Applicable"], default: "Pending" },
        { name: "ApprovalDate", label: "Approval date", type: "date" },
        { name: "SignatureFileId", label: "Signature / consent document", type: "file" },
        { name: "IdVerification", label: "Identity verification", type: "select", required: true, options: ["Pending", "Verified", "Not Verified"], default: "Pending" },
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),

};
