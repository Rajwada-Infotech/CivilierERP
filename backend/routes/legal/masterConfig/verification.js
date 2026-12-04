"use strict";
// Legal lists — Legal verification. Moved unchanged from masterConfig.js; assembled there in this order.
const { ACTIVE, VERIFICATION, REVIEW, LAND_ID, landChild, MORTGAGE_STATUSES, VERIFICATION_CHECKS, DUE_DILIGENCE_CHECKS } = require("./shared");

module.exports = {
  // ── Phase 3: legal verification ──
  "legal-case": landChild("Court Case", "LegalCase", "CaseId",
    "Court cases and disputes touching this land: parties, court, status, next hearing and result.", {
      label: "r.CaseNumber + ' - ' + r.CourtName", orderBy: "FilingDate, CaseId", review: REVIEW,
      unique: [["LandId", "CaseNumber"], "This case number is already recorded for this land"],
      fields: [
        LAND_ID,
        { name: "CaseNumber", label: "Case number", type: "text", required: true, max: 80, upper: true },
        { name: "CaseTypeId", label: "Case type", type: "ref", ref: "case-type", required: true },
        { name: "CourtName", label: "Court", type: "text", required: true, max: 200 },
        { name: "FilingDate", label: "Filing date", type: "date" },
        { name: "Plaintiff", label: "Plaintiff", type: "text", max: 500 },
        { name: "Defendant", label: "Defendant", type: "text", max: 500 },
        { name: "CaseSubject", label: "Case subject", type: "textarea", required: true, max: 1000 },
        { name: "AdvocateId", label: "Advocate", type: "ref", ref: "advocate" },
        { name: "LegalStatusId", label: "Case status", type: "ref", ref: "legal-status", required: true },
        { name: "NextHearingDate", label: "Next hearing date", type: "date" },
        { name: "CaseResult", label: "Case result", type: "textarea", max: 1000 },
        { name: "StayType", label: "Stay order / injunction", type: "select", options: ["None", "Stay order", "Injunction", "Stay order & injunction"], default: "None" },
        { name: "StayDetails", label: "Stay / injunction details", type: "textarea", max: 1000 },
        { name: "LawyerRemarks", label: "Lawyer remarks", type: "textarea", max: 1000 },
        { name: "DocFileId", label: "Case documents", type: "file" },
        VERIFICATION,
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  "case-hearing": landChild("Hearing", "LegalCaseHearing", "HearingId",
    "The hearing history of each court case.", {
      label: "CONVERT(NVARCHAR(10), r.HearingDate, 105)", orderBy: "CaseId, HearingDate",
      fields: [
        LAND_ID,
        { name: "CaseId", label: "Court case", type: "ref", ref: "legal-case", filterBy: "LandId", required: true },
        { name: "HearingDate", label: "Hearing date", type: "date", required: true },
        { name: "Purpose", label: "Hearing purpose", type: "text", max: 300 },
        { name: "Outcome", label: "Hearing outcome", type: "textarea", max: 1000 },
        { name: "NextDate", label: "Next hearing date", type: "date", after: "HearingDate" },
        { name: "DocFileId", label: "Order / record", type: "file" },
        { name: "Remarks", label: "Remarks", type: "textarea", max: 500 },
        ACTIVE,
      ],
    }),
  mortgage: landChild("Mortgage & Loan", "LegalMortgage", "MortgageId",
    "Mortgages, loans and charges on this land, and their release.", {
      label: "r.LenderName + ' - ' + r.MortgageStatus", orderBy: "LoanStartDate, MortgageId", review: REVIEW,
      fields: [
        LAND_ID,
        { name: "LenderName", label: "Lender", type: "text", required: true, max: 200 },
        { name: "BorrowerName", label: "Borrower", type: "text", max: 200 },
        { name: "MortgageTypeId", label: "Mortgage type", type: "ref", ref: "mortgage-type", required: true },
        { name: "LoanType", label: "Loan type", type: "text", max: 60 },
        { name: "LoanAccountRef", label: "Loan account reference", type: "text", max: 80 },
        { name: "LoanAmount", label: "Loan amount (₹)", type: "decimal" },
        { name: "OutstandingAmount", label: "Outstanding amount (₹)", type: "decimal" },
        { name: "LoanStartDate", label: "Loan start date", type: "date" },
        { name: "LoanEndDate", label: "Loan end date", type: "date", after: "LoanStartDate" },
        { name: "LoanStatus", label: "Loan status", type: "select", options: ["Active", "Closed", "Overdue", "Unknown"] },
        { name: "LoanClosureDate", label: "Loan closure date", type: "date" },
        { name: "MortgageDeedNo", label: "Mortgage deed number", type: "text", max: 80 },
        { name: "MortgageRegDate", label: "Mortgage registration date", type: "date" },
        { name: "RegistrationDetails", label: "Mortgage registration details", type: "text", max: 500 },
        { name: "ChargeDetails", label: "Security / charge details", type: "text", max: 500 },
        { name: "AgreementFileId", label: "Loan agreement", type: "file" },
        { name: "MortgageDeedFileId", label: "Mortgage deed", type: "file" },
        { name: "BankNocDetails", label: "Bank NOC details", type: "text", max: 500 },
        { name: "ReleaseDocFileId", label: "NOC / release document", type: "file" },
        { name: "ClearanceDate", label: "Mortgage release date", type: "date" },
        { name: "EncumbranceCertFileId", label: "Encumbrance certificate", type: "file" },
        { name: "EncumbranceCertDate", label: "Encumbrance certificate date", type: "date" },
        { name: "AttachmentOrder", label: "Attachment order", type: "select", options: ["None", "Attachment order in force", "Attachment released"], default: "None" },
        { name: "CheckedOn", label: "Verified on", type: "date" },
        { name: "CheckRemarks", label: "Verification remarks", type: "textarea", max: 1000 },
        { name: "MortgageStatus", label: "Mortgage status", type: "select", required: true, options: MORTGAGE_STATUSES, default: "Needs Investigation" },
        VERIFICATION,
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  "verification-check": landChild("Legal Verification Check", "LegalVerificationCheck", "CheckId",
    "Encumbrance, title, acquisition, boundary and other searches. \"Not Found\" is a result; \"Not Checked\" and \"Search Failed\" are not.", {
      label: "r.CheckType + ' - ' + r.Result", orderBy: "CheckType, SearchDate", review: REVIEW,
      fields: [
        LAND_ID,
        { name: "CheckType", label: "Verification type", type: "select", required: true, options: VERIFICATION_CHECKS },
        { name: "SearchDate", label: "Search / verification date", type: "date" },
        { name: "PeriodFrom", label: "Search period from", type: "date" },
        { name: "PeriodTo", label: "Search period to", type: "date", after: "PeriodFrom" },
        { name: "SearchSource", label: "Search source", type: "text", max: 300 },
        { name: "Result", label: "Check result", type: "select", required: true, options: ["Not Checked", "Not Found", "Found - Clear", "Found - Issue", "Search Failed"], default: "Not Checked" },
        { name: "DocFileId", label: "Supporting document", type: "file" },
        VERIFICATION,
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  "due-diligence": landChild("Due Diligence Check", "LegalDueDiligence", "DiligenceId",
    "The legal executive's / advocate's result for each due diligence check.", {
      label: "r.CheckItem + ' - ' + r.Result", orderBy: "DiligenceId",
      unique: [["LandId", "CheckItem"], "This check is already on the list for this land"],
      review: { field: "Result", by: "ReviewedBy", at: "ReviewedAt" },
      fields: [
        LAND_ID,
        { name: "CheckItem", label: "Check item", type: "select", required: true, options: DUE_DILIGENCE_CHECKS },
        { name: "Result", label: "Check result", type: "select", required: true, options: ["Pending", "Clear", "Issue Found"], default: "Pending" },
        { name: "Findings", label: "Findings", type: "textarea", max: 1000, requiredWhen: { field: "Result", values: ["Issue Found"] } },
        { name: "DocFileId", label: "Supporting document", type: "file" },
        ACTIVE,
      ],
    }),
  "advocate-assignment": landChild("Advocate Assignment", "LegalAdvocateAssignment", "AssignmentId",
    "Advocates assigned to this land, for what and by when.", {
      label: "(SELECT a.AdvocateName FROM dbo.LegalAdvocate a WHERE a.AdvocateId = r.AdvocateId) + ' - ' + r.Purpose", orderBy: "AssignedDate",
      fields: [
        LAND_ID,
        { name: "AdvocateId", label: "Advocate", type: "ref", ref: "advocate", required: true },
        { name: "Purpose", label: "Assignment purpose", type: "select", required: true, options: ["Title Verification", "Legal Opinion", "Due Diligence", "Court Case", "Deed Review", "Other"], default: "Legal Opinion" },
        { name: "AssignedDate", label: "Assigned date", type: "date", required: true, default: "today" },
        { name: "DueDate", label: "Due date", type: "date", after: "AssignedDate" },
        { name: "AssignmentStatus", label: "Assignment status", type: "select", required: true, options: ["Assigned", "In Progress", "Completed", "Withdrawn"], default: "Assigned" },
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  "legal-opinion": landChild("Legal Opinion", "LegalOpinion", "OpinionId",
    "The advocate's opinion on title. The system never declares a title valid — an authorised reviewer approves the opinion.", {
      label: "r.OpinionNo + ' - ' + r.FinalOpinion + ' (' + r.OpinionStatus + ')'", orderBy: "OpinionDate, OpinionId",
      unique: [["OpinionNo"], "This opinion number already exists"],
      review: { field: "OpinionStatus", by: "ApprovedBy", at: "ApprovedAt", free: ["Draft", "Under Review"] },
      fields: [
        LAND_ID,
        { name: "OpinionNo", label: "Opinion number", type: "text", max: 30, auto: "OPN" },
        { name: "AdvocateId", label: "Advocate", type: "ref", ref: "advocate", required: true },
        { name: "OpinionDate", label: "Opinion date", type: "date", required: true, default: "today" },
        { name: "ReviewedFrom", label: "Reviewed period from", type: "date" },
        { name: "ReviewedTo", label: "Reviewed period to", type: "date", after: "ReviewedFrom" },
        { name: "Findings", label: "Findings", type: "textarea", required: true, max: 2000 },
        { name: "IdentifiedRisks", label: "Identified risks", type: "textarea", max: 2000 },
        { name: "MissingDocuments", label: "Missing documents", type: "textarea", max: 1000 },
        { name: "Recommendations", label: "Recommendations", type: "textarea", max: 2000 },
        { name: "FinalOpinion", label: "Final opinion", type: "select", required: true, options: ["Title Clear", "Clear with Conditions", "Title Defective", "Further Verification Required"] },
        { name: "Conditions", label: "Conditions", type: "textarea", max: 2000, requiredWhen: { field: "FinalOpinion", values: ["Clear with Conditions"] } },
        { name: "DocFileId", label: "Signed opinion", type: "file" },
        { name: "SignatureRef", label: "Advocate signature / approval reference", type: "text", max: 100 },
        { name: "OpinionStatus", label: "Opinion status", type: "select", required: true, options: ["Draft", "Under Review", "Approved", "Rejected", "Revised"], default: "Draft" },
        ACTIVE,
      ],
    }),
  "legal-clearance": landChild("Legal Clearance", "LegalClearance", "ClearanceId",
    "The clearance decision on an approved opinion. Not Cleared or On Hold puts the land on hold.", {
      label: "r.ClearanceNo + ' - ' + r.Decision", orderBy: "ClearanceId",
      unique: [["ClearanceNo"], "This clearance number already exists"],
      review: { field: "Decision", by: "DecidedBy", at: "DecidedAt", free: ["Pending Decision"] },
      // Not Cleared → legal hold; On Hold → management hold. The land keeps every record while it waits.
      afterWrite: async (pool, req, row, before) => {
        const hold = { "Not Cleared": "Legal Dispute", "On Hold": "Management Decision" }[row.Decision];
        if (!hold || before?.Decision === row.Decision || !row.IsActive) return;
        const r = await pool.request().input("Land", row.LandId).input("Cat", hold).input("UserId", req.user?.userId || null)
          .input("Reason", `Legal clearance ${row.ClearanceNo}: ${row.Decision}${row.BlockingIssues ? ` — ${row.BlockingIssues}` : ""}`.slice(0, 1000))
          .query(`
            UPDATE dbo.LegalLand SET IsOnHold = 1, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Land AND IsOnHold = 0;
            IF @@ROWCOUNT = 1
              INSERT INTO dbo.LegalHold (LandId, HoldCategory, HoldReason, HoldDate, HeldBy)
              OUTPUT INSERTED.HoldId AS id
              VALUES (@Land, @Cat, @Reason, CAST(SYSDATETIME() AS DATE), @UserId);`);
        if (r.recordset?.length) {
          await require("../legalAudit").writeAudit(pool, req, { action: "Land put on hold", entityType: "Land Property", entityId: row.LandId, landId: row.LandId, newValue: { category: hold }, remarks: `From legal clearance ${row.ClearanceNo}` });
        }
      },
      fields: [
        LAND_ID,
        { name: "ClearanceNo", label: "Clearance number", type: "text", max: 30, auto: "CLR" },
        { name: "OpinionId", label: "Legal opinion", type: "ref", ref: "legal-opinion", filterBy: "LandId", required: true },
        { name: "Decision", label: "Decision", type: "select", required: true, options: ["Pending Decision", "Cleared", "Cleared with Conditions", "Not Cleared", "On Hold", "Further Verification Required"], default: "Pending Decision" },
        { name: "Conditions", label: "Conditions", type: "textarea", max: 2000, requiredWhen: { field: "Decision", values: ["Cleared with Conditions"] } },
        { name: "ConditionsMet", label: "All mandatory conditions met / approved", type: "bit", default: false },
        { name: "BlockingIssues", label: "Blocking issues", type: "textarea", max: 2000, requiredWhen: { field: "Decision", values: ["Not Cleared", "Further Verification Required"] } },
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),

};
