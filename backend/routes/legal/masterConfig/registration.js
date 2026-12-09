"use strict";
// Legal lists — Registration offices and types. Moved unchanged from masterConfig.js; assembled there in this order.
const { ACTIVE } = require("./shared");

module.exports = {
  // ── Registration ────────────────────────────────────────────────────────────────────────────────
  // Office types (ADSR, DSR, Sub-Registrar…) per state: each has its deed-search time limit and first year. Types
  // marked "On every enquiry" get a search timeline on each new enquiry in that state (blank state = all of India).
  "registration-office-type": {
    title: "Registration Office Type", group: "Registration", pageKey: "legal-registration-office-type-master", table: "LegalRegistrationOfficeType", pk: "OfficeTypeId",
    desc: "Search sources for Land Records Search, state by state: survey records (CS / RS / LR), deed registry offices, land record offices (BL&LRO) and others, each with its period and time limit.",
    label: "TypeName + ISNULL(' (' + StateName + ')', '')", orderBy: "StateName, SortOrder, TypeName",
    unique: [["TypeName", "StateName"], "This office type already exists for this state"],
    fields: [
      { name: "TypeName", label: "Office type", type: "text", required: true, max: 60 },
      { name: "Code", label: "Code", type: "text", max: 20, upper: true },
      // Survey records are record versions (CS / RS / LR); registry offices hold registered deeds; BL&LRO is a land record office.
      { name: "SourceKind", label: "Source type", type: "select", required: true, options: ["Survey record", "Registry office", "Land record office", "Other"], default: "Registry office" },
      { name: "StateName", label: "State (blank = all India)", type: "text", max: 100 },
      { name: "DistrictId", label: "Only for district (optional)", type: "ref", ref: "district" },
      { name: "SlaDays", label: "Search time limit (days)", type: "int", required: true, min: 1, maxValue: 365, default: 7 },
      { name: "FromYear", label: "Search from year", type: "int", required: true, min: 1800, maxValue: 2100, default: 1956 },
      { name: "ToYear", label: "Search to year (blank = current year)", type: "int", min: 1800, maxValue: 2100 },
      { name: "OnEnquiry", label: "Timeline on every new enquiry", type: "bit", default: true },
      { name: "IsMandatory", label: "Mandatory before Land Conversion", type: "bit", default: true },
      { name: "Description", label: "Full name / notes", type: "textarea", max: 500 },
      { name: "SortOrder", label: "Display order", type: "int", min: 0, default: 0 },
      ACTIVE,
    ],
  },
  "registration-office": {
    title: "Deed Registration Office", group: "Registration", pageKey: "legal-registration-office-master", table: "LegalRegistrationOffice", pk: "OfficeId",
    desc: "Government offices where deeds and other registrable documents are registered.",
    label: "OfficeName", orderBy: "District, OfficeName",
    // State and District text follow the picked district (older screens read the text columns).
    derived: [
      { name: "District", from: "DistrictId", column: "DistrictName" },
      { name: "State", from: "DistrictId", column: "State" },
      { name: "OfficeType", from: "OfficeTypeId", column: "TypeName" },
    ],
    unique: [["OfficeCode"], "This office code already exists"],
    fields: [
      { name: "OfficeCode", label: "Office code", type: "text", required: true, max: 30, upper: true },
      { name: "OfficeName", label: "Official name", type: "text", required: true, max: 200 },
      // From Setup → Registration Office Type; the type's name is kept in OfficeType for older screens.
      { name: "OfficeTypeId", label: "Office type", type: "ref", ref: "registration-office-type", required: true },
      { name: "DistrictId", label: "District", type: "ref", ref: "district", required: true },
      { name: "Jurisdiction", label: "Jurisdiction (blocks / areas it covers)", type: "textarea", max: 500 },
      { name: "Address", label: "Address", type: "textarea", max: 500 },
      { name: "Phone", label: "Phone", type: "text", max: 30 },
      { name: "Email", label: "Email", type: "text", max: 150, pattern: "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", patternMsg: "Enter a valid email" },
      ACTIVE,
    ],
  },
  "portal-link": {
    title: "Government Site Links", group: "Land records", pageKey: "legal-portal-link-master", table: "LegalPortalLink", pk: "LinkId",
    desc: "Official government sites (Banglarbhumi, WB Registration…) shown on Land Enquiry and Land Profile. Links not tested for 90 days are flagged.",
    label: "LinkLabel", orderBy: "ServiceType, LinkLabel",
    fields: [
      { name: "ServiceType", label: "Service", type: "select", required: true, options: ["Deed Search", "Certified Copy", "Deed Registration", "Market Value", "Land Record / RoR", "Mutation", "Other"] },
      { name: "LinkLabel", label: "Site name (e.g. Banglarbhumi)", type: "text", required: true, max: 150 },
      { name: "Url", label: "Official URL", type: "url", required: true, max: 500 },
      { name: "LastTestedDate", label: "Last tested on", type: "date" },
      { name: "VerifiedBy", label: "Verified by", type: "ref", ref: "user", hidden: true, self: "always" },
      { name: "FallbackInstructions", label: "If the portal is down", type: "textarea", max: 1000 },
      { name: "OfficeId", label: "Only for this registration office (optional — leave blank for all)", type: "ref", ref: "registration-office" },
      ACTIVE,
    ],
  },
  "deed-type": {
    title: "Deed Type", group: "Registration", pageKey: "legal-deed-type-master", table: "LegalDeedType", pk: "DeedTypeId",
    desc: "Controlled deed categories, so every deed is classified the same way.",
    label: "DeedTypeName", orderBy: "DeedTypeName",
    unique: [["DeedTypeCode"], "This deed type code already exists"],
    fields: [
      { name: "DeedTypeCode", label: "Deed type code", type: "text", required: true, max: 20, upper: true },
      { name: "DeedTypeName", label: "Official / display name", type: "text", required: true, max: 150 },
      { name: "TransactionType", label: "Transaction type", type: "select", required: true, options: ["Purchase", "Sale", "Gift", "Exchange", "Lease", "Mortgage", "Power of Attorney", "Partition", "Development Agreement", "Rectification", "Other"] },
      { name: "Description", label: "Description", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  "task-type": {
    title: "Registration Task Type", group: "Registration", pageKey: "legal-task-type-master", table: "LegalTaskType", pk: "TaskTypeId",
    desc: "A registration process: its deed type, document checklist and approval route.",
    label: "TaskTypeName", orderBy: "TaskTypeName",
    unique: [["TaskTypeCode"], "This task type code already exists"],
    fields: [
      { name: "TaskTypeCode", label: "Task type code", type: "text", required: true, max: 20, upper: true },
      { name: "TaskTypeName", label: "Task type name", type: "text", required: true, max: 150 },
      { name: "DeedTypeId", label: "Deed type", type: "ref", ref: "deed-type", required: true },
      { name: "ChecklistTemplateId", label: "Default checklist", type: "ref", ref: "checklist-template", required: true, filterBy: "DeedTypeId", blankOk: true, fill: { Jurisdiction: "Jurisdiction" } },
      { name: "WorkflowId", label: "Approval workflow", type: "ref", ref: "approval-workflow", required: true },
      { name: "Jurisdiction", label: "Jurisdiction", type: "text", max: 150 },
      { name: "Description", label: "Description", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },

};
