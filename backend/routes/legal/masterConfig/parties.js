"use strict";
// Legal lists — Parties. Moved unchanged from masterConfig.js; assembled there in this order.
const { ACTIVE, PAN, EMAIL, PHONE, person } = require("./shared");

module.exports = {
  // ── Parties ─────────────────────────────────────────────────────────────────────────────────────
  buyer: person("Buyer", "Buyer", "Buyers of land: identity, PAN / Aadhaar and their land record documents."),
  seller: person("Seller", "Seller", "Sellers of land: identity, PAN / Aadhaar and their title documents."),
  owner: person("Owner", "Owner", "Recorded owners of land parcels, picked on the Land master."),
  customer: person("Customer", "Legal Customer", "Customers a land deal is for, with their identity and documents. Separate from the Sales / CRM customers."),
  witness: person("Witness", "Witness", "Witnesses to deeds, with their identity proof.", { landDocs: false }),
  // Legal rule library (migration 652): how each automatic due-diligence flag is graded and whether it blocks.
  // To be validated by a qualified West Bengal property lawyer before relying on it.
  "legal-rule": {
    title: "Legal Rules", group: "Approvals", pageKey: "legal-rule-master", table: "LegalRuleConfig", pk: "RuleId", adminOnly: true, noDelete: true,
    desc: "Automatic due-diligence flags: risk level, whether they block processing, the law they rest on, and whether a lawyer has validated them.",
    label: "RuleName", orderBy: "RuleName",
    unique: [["RuleKey"], "This rule already exists"],
    fields: [
      { name: "RuleKey", label: "Rule key", type: "text", required: true, max: 40, hidden: true },
      { name: "RuleName", label: "Rule", type: "text", required: true, max: 200 },
      { name: "RiskLevel", label: "Risk level", type: "select", required: true, options: ["Low", "Medium", "High", "Critical"] },
      { name: "IsBlocking", label: "Blocks processing (restriction / case / attachment rules)", type: "bit", default: false },
      { name: "LawRef", label: "Law / section", type: "text", max: 300 },
      { name: "LegalFramework", label: "Legal framework", type: "text", max: 150 },
      { name: "LegalProvision", label: "Legal provision", type: "text", max: 300 },
      { name: "PropertyType", label: "Applicable property type", type: "text", max: 100 },
      { name: "Jurisdiction", label: "Applicable location / jurisdiction", type: "text", max: 150 },
      { name: "CaseType", label: "Applicable case type", type: "text", max: 150 },
      { name: "EffectiveDate", label: "Effective date", type: "date" },
      { name: "ExpiryDate", label: "Expiry date", type: "date", after: "EffectiveDate" },
      { name: "RuleVersion", label: "Rule version", type: "text", required: true, max: 20, default: "1" },
      { name: "RuleStatus", label: "Status", type: "select", required: true, options: ["Draft", "Under Review", "Approved", "Active", "Superseded", "Disabled"], default: "Active" },
      { name: "ApprovedBy", label: "Approved by", type: "ref", ref: "user" },
      { name: "ApprovalDate", label: "Approval date", type: "date" },
      { name: "LawyerValidated", label: "Validated by a lawyer", type: "bit", default: false },
      { name: "Notes", label: "Notes", type: "textarea", max: 1000 },
      ACTIVE,
    ],
  },
  // Succession share suggestion rules (migration 653) — a suggestion for comparison only, never a decision.
  "succession-rule": {
    title: "Succession Rules", group: "Approvals", pageKey: "legal-rule-master", table: "LegalSuccessionRule", pk: "RuleId", adminOnly: true,
    desc: "Rules the inheritance share suggestion uses. Starter rules are NOT validated — a property lawyer must check each before relying on it.",
    label: "Law + ' · ' + HeirRole + ' · ' + Condition", orderBy: "Law, HeirRole, Condition",
    unique: [["Law", "HeirRole", "Condition"], "This rule already exists"],
    fields: [
      { name: "Law", label: "Applicable law", type: "select", required: true, options: ["Hindu Succession Act, 1956", "Muslim law (Hanafi)", "Muslim law (Shia)", "Indian Succession Act, 1925", "Will / Probate", "Other"] },
      { name: "HeirRole", label: "Heir", type: "select", required: true, options: ["Widow", "Wife", "Husband", "Son", "Daughter", "Mother", "Father", "Child of predeceased son", "Child of predeceased daughter", "Brother", "Sister", "Other"] },
      { name: "Condition", label: "When", type: "select", required: true, options: ["Always", "Children present", "No children", "Son present", "No son"], default: "Always" },
      { name: "ShareType", label: "Share type", type: "select", required: true, options: ["Fixed", "Equal", "Residue", "Branch"] },
      { name: "ShareValue", label: "Share (Fixed: 1/8 or 1/2|2/3 · Residue: weight)", type: "text", max: 20 },
      { name: "LawRef", label: "Law / section", type: "text", max: 300 },
      { name: "LawyerValidated", label: "Validated by a lawyer", type: "bit", default: false },
      { name: "Notes", label: "Notes", type: "textarea", max: 1000 },
      ACTIVE,
    ],
  },
  "law-reference": {
    title: "Law Reference Library", group: "Approvals", pageKey: "legal-rule-master", table: "LegalLawReference", pk: "LawId",
    desc: "Acts and rules the legal checks rest on, with sections, applicability and last amendment.",
    label: "ActName", orderBy: "ActName",
    unique: [["ActName"], "This act is already listed"],
    fields: [
      { name: "ActName", label: "Act / rule", type: "text", required: true, max: 200 },
      { name: "Sections", label: "Relevant sections", type: "text", max: 500 },
      { name: "Applicability", label: "Applicability", type: "textarea", max: 1000 },
      { name: "LastAmendedOn", label: "Last amended on", type: "date" },
      { name: "SourceUrl", label: "Source (e.g. India Code)", type: "text", max: 500 },
      ACTIVE,
    ],
  },
  advocate: {
    title: "Advocate", group: "Parties", pageKey: "legal-advocate-master", table: "LegalAdvocate", pk: "AdvocateId",
    desc: "Advocates and lawyers who draft, vet and register deeds for the company.",
    label: "AdvocateName", orderBy: "AdvocateName",
    unique: [["EnrolmentNo"], "An advocate with this enrolment number already exists"],
    fields: [
      { name: "AdvocateName", label: "Advocate name", type: "text", required: true, max: 200 },
      { name: "EnrolmentNo", label: "Bar enrolment number", type: "text", required: true, max: 40, upper: true },
      { name: "BarCouncil", label: "Bar council", type: "text", required: true, max: 150, default: "Bar Council of West Bengal" },
      { name: "Practice", label: "Practice area", type: "select", options: ["Property / Conveyancing", "Civil", "Revenue / Land Reforms", "Corporate", "Other"], default: "Property / Conveyancing" },
      { name: "CourtOfPractice", label: "Court / office of practice", type: "text", max: 150 },
      PAN,
      PHONE,
      EMAIL,
      { name: "Address", label: "Chamber address", type: "textarea", max: 500 },
      { name: "EnrolmentFileId", label: "Enrolment certificate", type: "file" },
      { name: "FeeTerms", label: "Fee terms", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
};
