"use strict";
// Legal lists — Land record, ownership, legal & financial lists. Moved unchanged from masterConfig.js; assembled there in this order.
const { ACTIVE, PAN, lookup } = require("./shared");

module.exports = {
  // ── Land record, ownership, legal & financial lists ────────────────────────────────────────────
  "copy-type": lookup("copy-type", "Document Copy Type", "Land records", "Certified, online, office copy, photocopy…"),
  "alt-land-subcategory": lookup("alt-land-subcategory", "Alternative History Subcategory", "Land records", "Patta, lease, tenancy, claim kinds for Land Records Search"),
  // Final Legal Review checklist (configurable; each review records the version it used).
  "final-review-check": lookup("final-review-check", "Final Review Check", "Workflow", "The points the Legal Reviewer checks in the Final Legal Review"),
  "enquiry-source": lookup("enquiry-source", "Enquiry Source", "Land records", "Where a land enquiry came from"),
  "ownership-type": lookup("ownership-type", "Ownership Type", "Ownership", "Individual, joint, inherited, company…"),
  "relationship-type": lookup("relationship-type", "Relationship Type", "Ownership", "Father, son, wife, legal heir…"),
  "transfer-type": lookup("transfer-type", "Ownership Transfer Type", "Ownership", "Sale, inheritance, gift, partition…"),
  "ownership-status": lookup("ownership-status", "Ownership Status", "Ownership", "Current, previous, disputed, pending"),
  "identity-doc-type": lookup("identity-doc-type", "Identity Document Type", "Ownership", "Aadhaar, PAN, voter ID, passport…"),
  "case-type": lookup("case-type", "Legal Case Type", "Legal & Financial", "Civil, land dispute, acquisition…"),
  "mortgage-type": lookup("mortgage-type", "Mortgage Type", "Legal & Financial", "Bank loan, private loan, charge…"),
  "legal-status": lookup("legal-status", "Legal Status", "Legal & Financial", "Open, pending, resolved, appealed…"),
  "txn-type": lookup("txn-type", "Financial Transaction Type", "Legal & Financial", "Advance, purchase payment, refund…"),
  "expense-type": lookup("expense-type", "Expense Type", "Legal & Financial", "Advocate fee, commission, survey fee…"),
  "payment-mode": lookup("payment-mode", "Payment Mode", "Legal & Financial", "Cash, bank transfer, cheque, UPI…"),
  "fee-type": lookup("fee-type", "Registration Fee Type", "Registration", "Stamp duty, registration, scanning fee…"),
  // Instalment schedule templates: one row per line; lines with the same template name form one template. The lines
  // of a template may not add up to more than 100%.
  "instalment-template": {
    title: "Instalment Schedule Template", group: "Legal & Financial", pageKey: "legal-instalment-template-master", table: "LegalInstalmentTemplate", pk: "LineId",
    desc: "Payment plans for Deed Registration: each line is a % of the consideration, due a number of days after the consideration date.",
    label: "TemplateName + ' · ' + Label", orderBy: "TemplateName, SeqNo",
    unique: [["TemplateName", "SeqNo"], "This line number is already in the template"],
    check: async (pool, values, id) => {
      const r = (await pool.request().input("N", values.TemplateName).input("Id", id ?? 0)
        .query("SELECT ISNULL(SUM(SharePct), 0) AS s FROM dbo.LegalInstalmentTemplate WHERE TemplateName = @N AND IsActive = 1 AND LineId <> @Id")).recordset[0];
      const total = Number(r.s) + (values.IsActive === false || values.IsActive === 0 ? 0 : Number(values.SharePct || 0));
      return total > 100.0001 ? `The lines of "${values.TemplateName}" would add up to ${total}% — at most 100%` : null;
    },
    fields: [
      { name: "TemplateName", label: "Template name", type: "text", required: true, max: 100 },
      { name: "SeqNo", label: "Order", type: "int", required: true, min: 1, default: 1 },
      { name: "Label", label: "Instalment", type: "text", required: true, max: 100 },
      { name: "SharePct", label: "% of consideration", type: "decimal", required: true, min: 0.0001, maxValue: 100 },
      { name: "DueDays", label: "Due — days after consideration date", type: "int", required: true, min: 0, maxValue: 3650, default: 0 },
      { name: "TxnTypeId", label: "Purpose", type: "ref", ref: "txn-type" },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  "registration-mode": lookup("registration-mode", "Registration Mode", "Registration", "Physical at office, e-Registration, commission…"),
  "igr-status": lookup("igr-status", "IGR Status", "Registration", "Where the deed stands on the IGR site: applied, registered, ready, delivered…"),
  "deed-location": lookup("deed-location", "Deed Location", "Registration", "Where the physical deed is: registration office, advocate, company office…"),

};
