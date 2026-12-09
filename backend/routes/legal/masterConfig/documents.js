"use strict";
// Legal lists — Documents. Moved unchanged from masterConfig.js; assembled there in this order.
const { ACTIVE } = require("./shared");

module.exports = {
  // ── Documents ───────────────────────────────────────────────────────────────────────────────────
  "document-type": {
    title: "Legal Document Type", group: "Documents", pageKey: "legal-document-type-master", table: "LegalDocumentType", pk: "DocTypeId",
    desc: "The catalogue of evidence a deed file can hold, with sensitivity and retention.",
    label: "DocTypeName", orderBy: "Category, DocTypeName",
    unique: [["DocTypeCode"], "This document type code already exists"],
    fields: [
      { name: "DocTypeCode", label: "Document type code", type: "text", required: true, max: 20, upper: true },
      { name: "DocTypeName", label: "Document type name", type: "text", required: true, max: 150 },
      { name: "Category", label: "Category", type: "select", required: true, options: ["Draft", "Identity", "Tax", "Title", "Land Record", "Revenue", "Payment", "Photograph", "Registration", "Legal", "Survey", "Loan & Mortgage", "Other"] },
      { name: "Sensitivity", label: "Sensitivity", type: "select", required: true, options: ["Internal", "Confidential", "Personal Data"], default: "Internal" },
      { name: "RetentionClass", label: "Retention", type: "select", required: true, options: ["Permanent", "10 Years", "8 Years", "5 Years"], default: "Permanent" },
      { name: "ExpiryDays", label: "Valid for (days, blank = no expiry)", type: "int", min: 1 },
      { name: "Description", label: "Description", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  "checklist-template": {
    title: "Document Checklist Template", group: "Documents", pageKey: "legal-checklist-template-master", table: "LegalChecklistTemplate", pk: "TemplateId",
    desc: "Versioned sets of required documents for a deed type. Items are added in Checklist Items.",
    label: "TemplateName + ' v' + CAST(VersionNo AS NVARCHAR(10))", orderBy: "TemplateName, VersionNo DESC",
    unique: [["TemplateName", "VersionNo"], "This template version already exists"],
    fields: [
      { name: "TemplateName", label: "Template name", type: "text", required: true, max: 150 },
      { name: "VersionNo", label: "Version", type: "int", required: true, min: 1, default: 1 },
      { name: "DeedTypeId", label: "Deed type (blank = any)", type: "ref", ref: "deed-type" },
      { name: "Jurisdiction", label: "Jurisdiction", type: "text", max: 150 },
      { name: "EffectiveFrom", label: "Effective from", type: "date", required: true },
      { name: "EffectiveTo", label: "Effective to", type: "date", after: "EffectiveFrom" },
      { name: "ApprovedBy", label: "Approved by (legal / compliance)", type: "ref", ref: "user", hidden: true, self: "always" },
      { name: "Remarks", label: "Conditions / remarks", type: "textarea", max: 1000 },
      ACTIVE,
    ],
  },
  "checklist-item": {
    title: "Checklist Item", group: "Documents", pageKey: "legal-checklist-item-master", table: "LegalChecklistItem", pk: "ItemId",
    desc: "Each document a template asks for: required or not, the stage it is needed at, N/A and waiver rules.",
    label: "CAST(SortOrder AS NVARCHAR(10))", orderBy: "TemplateId, SortOrder",
    unique: [["TemplateId", "DocTypeId"], "This document is already on this template"],
    fields: [
      { name: "TemplateId", label: "Checklist template", type: "ref", ref: "checklist-template", required: true },
      { name: "DocTypeId", label: "Document type", type: "ref", ref: "document-type", required: true },
      { name: "Requirement", label: "Requirement", type: "select", required: true, options: ["Required", "Conditional", "Optional"], default: "Required" },
      { name: "StageNeeded", label: "Needed by", type: "select", required: true, options: ["Search", "Deed Details", "Before L1", "Before L2", "Closure"], default: "Before L1" },
      { name: "SortOrder", label: "Display order", type: "int", required: true, min: 1, default: 1 },
      { name: "ReminderDays", label: "Remind every (days)", type: "int", min: 1 },
      { name: "AllowNA", label: "Can be marked N/A (with reason)", type: "bit", default: true },
      { name: "Waivable", label: "Can be waived by an approver", type: "bit", default: false },
      { name: "Instructions", label: "Instructions", type: "textarea", max: 1000 },
      ACTIVE,
    ],
  },

};
