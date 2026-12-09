"use strict";
// Legal lists — Workflow setup. Moved unchanged from masterConfig.js; assembled there in this order.
const { ACTIVE } = require("./shared");

module.exports = {
  // ── Workflow ────────────────────────────────────────────────────────────────────────────────────
  // Who verifies and who approves at L1 / L2 — the super admin's control panel (see approvalAuthority.js).
  "approval-authority": {
    title: "Approval Control", group: "Workflow", pageKey: "legal-approval-authority-master", table: "LegalApprovalAuthority", pk: "AuthorityId",
    desc: "Which users verify records and documents, which user approves lands in Deed Process, who gives legal clearance and who approves amendments. Only an administrator can change it.",
    label: "Stage + ' - ' + (SELECT name FROM dbo.users WHERE id = r.ApproverId)", orderBy: "Stage, ApproverId", adminOnly: true,
    unique: [["Stage", "ApproverId"], "This user already has this approval role"],
    fields: [
      { name: "Stage", label: "Approval role", type: "select", required: true, options: ["Verifier", "Approver", "Land Approver", "Legal Reviewer", "Legal Officer", "Amendment Approver", "Legal Admin", "Search Executive", "Auditor"] },
      // Several users can be picked when adding (one row each); a row is edited one user at a time.
      { name: "ApproverId", label: "Users", type: "ref", ref: "user", required: true, multi: true },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  // Shown on the Approval Control page: a route's SLA and escalation. Who approves is set per user in
  // Approval Control, and maker-checker is always on, so the old role / separation fields are not asked for.
  "approval-workflow": {
    adminOnly: true,
    title: "Approval Route & SLA", group: "Workflow", pageKey: "legal-approval-authority-master", table: "LegalApprovalWorkflow", pk: "WorkflowId",
    desc: "Each approval route used by a registration task: days allowed at L1 and L2, and who it escalates to when late.",
    label: "WorkflowName", orderBy: "WorkflowName",
    unique: [["WorkflowName"], "A route with this name already exists"],
    fields: [
      { name: "WorkflowName", label: "Route name", type: "text", required: true, max: 150 },
      { name: "L1SlaDays", label: "L1 SLA (days)", type: "int", required: true, min: 1, default: 2 },
      { name: "L2SlaDays", label: "L2 SLA (days)", type: "int", required: true, min: 1, default: 2 },
      { name: "EscalationRoleId", label: "Escalate to role", type: "ref", ref: "role" },
      { name: "EffectiveFrom", label: "Effective from", type: "date", required: true },
      { name: "EffectiveTo", label: "Effective to", type: "date", after: "EffectiveFrom" },
      { name: "AllowDelegation", label: "Approvers may delegate", type: "bit", default: false },
      ACTIVE,
    ],
  },
  "status-reason": {
    title: "Status & Reason", group: "Workflow", pageKey: "legal-status-reason-master", table: "LegalStatusReason", pk: "ReasonId",
    desc: "Status codes and the reasons used for missing documents, returns, rejections and holds.",
    label: "ReasonLabel", orderBy: "Category, SortOrder, ReasonLabel",
    unique: [["Category", "ReasonCode"], "This code already exists in this category"],
    fields: [
      { name: "Category", label: "Category", type: "select", required: true, options: ["Task Status", "Missing Document", "Return", "Rejection", "Cancellation", "On Hold", "Discrepancy", "Waiver"] },
      { name: "ReasonCode", label: "Reason code", type: "text", required: true, max: 40, upper: true },
      { name: "ReasonLabel", label: "Reason shown to users", type: "text", required: true, max: 150 },
      { name: "SortOrder", label: "Display order", type: "int", min: 0, default: 0 },
      { name: "Description", label: "Meaning", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  "reminder-sla": {
    adminOnly: true,
    title: "Reminder & SLA", group: "Workflow", pageKey: "legal-reminder-sla-master", table: "LegalReminderSla", pk: "ReminderId",
    desc: "How often a pending status is followed up and when it escalates, and to whom.",
    label: "AppliesTo", orderBy: "AppliesTo",
    unique: [["AppliesTo"], "A reminder rule for this status already exists"],
    fields: [
      { name: "AppliesTo", label: "Applies to", type: "select", required: true, options: ["Search Pending", "Awaiting Registered Deed", "Pending Documents", "L1 Pending", "L1 Returned", "L2 Pending", "L2 Returned", "On Hold"] },
      { name: "RemindEveryDays", label: "Remind every (days)", type: "int", required: true, min: 1, default: 2 },
      { name: "EscalateAfterDays", label: "Escalate after (days)", type: "int", required: true, min: 1, default: 7 },
      { name: "RecipientRoleId", label: "Remind role (blank = task owner)", type: "ref", ref: "role" },
      { name: "EscalationRoleId", label: "Escalate to role", type: "ref", ref: "role" },
      { name: "WorkingDaysOnly", label: "Count working days only", type: "bit", default: true },
      ACTIVE,
    ],
  },

  // Legal verification workspace (V2): the activity list, what each waits for, and the reminder days.
  "verification-activity": {
    adminOnly: true, legalAdmin: true,
    title: "Verification Activities", group: "Workflow", pageKey: "legal-verification-activity-master", table: "LegalActivityTemplate", pk: "TemplateId",
    desc: "The legal verification checklist every new workspace starts with: duration, department and whether it is mandatory.",
    label: "ActivityName", orderBy: "ActivityNo",
    unique: [["ActivityNo"], "An activity with this number already exists"],
    fields: [
      { name: "ActivityNo", label: "No.", type: "int", required: true, min: 1 },
      { name: "ActivityCode", label: "Code", type: "text", required: true, max: 20, upper: true },
      { name: "ActivityName", label: "Activity", type: "text", required: true, max: 150 },
      { name: "Category", label: "Category", type: "select", options: ["Record Search", "Record Verification", "Document Collection", "Ownership Investigation", "Field Investigation", "Legal Compliance", "Court / Dispute Investigation"] },
      { name: "Department", label: "Department", type: "text", max: 80 },
      { name: "DefaultDays", label: "Expected duration (days)", type: "int", min: 0 },
      { name: "Stage", label: "Stage", type: "select", required: true, options: ["Verification", "Post-registration"], default: "Verification" },
      { name: "IsMandatory", label: "Mandatory before legal review", type: "bit", default: true },
      { name: "Description", label: "Notes", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  "activity-dependency": {
    adminOnly: true, legalAdmin: true,
    title: "Activity Dependencies", group: "Workflow", pageKey: "legal-activity-dependency-master", table: "LegalActivityDependency", pk: "DependencyId",
    desc: "An activity cannot be completed until the activities it depends on are completed (or overridden with a reason).",
    label: "TemplateId", orderBy: "TemplateId",
    unique: [["TemplateId", "DependsOnTemplateId"], "This dependency already exists"],
    fields: [
      { name: "TemplateId", label: "Activity", type: "ref", ref: "verification-activity", required: true },
      { name: "DependsOnTemplateId", label: "Waits for", type: "ref", ref: "verification-activity", required: true },
      { name: "IsMandatory", label: "Blocks completion", type: "bit", default: true },
      { name: "Remarks", label: "Why", type: "text", max: 300 },
      ACTIVE,
    ],
  },
  "activity-reminder": {
    adminOnly: true, legalAdmin: true,
    title: "Activity Reminder Days", group: "Workflow", pageKey: "legal-activity-reminder-master", table: "LegalActivityReminderRule", pk: "RuleId",
    desc: "Days before an activity's due date when its assignee is reminded (0 = on the due date). Overdue activities are reminded daily.",
    label: "DaysBefore", orderBy: "DaysBefore",
    unique: [["DaysBefore"], "A reminder for this many days already exists"],
    fields: [
      { name: "DaysBefore", label: "Days before due date", type: "int", required: true, min: 0, max: 90 },
      ACTIVE,
    ],
  },

};
