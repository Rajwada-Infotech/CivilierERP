"use strict";
// Legal lists — Deed & registration. Moved unchanged from masterConfig.js; assembled there in this order.
const { ACTIVE, VERIFICATION, REVIEW, LAND_ID, landChild, DEED_STATUSES, DRAFT_CHECKS } = require("./shared");

module.exports = {
  // ── Phase 5: deed & registration ──
  "land-deed": landChild("Deed", "LegalLandDeed", "DeedId",
    "The deed for this land: type, consideration, writer, advocate and registration office. It is marked registered only from a successful registration.", {
      label: "r.DeedCode + ' - ' + r.RegistrationStatus", orderBy: "DeedId",
      unique: [["DeedCode"], "This deed code already exists"],
      check: async (pool, values, id) => {
        if (!["Successfully Registered", "Registered Deed Awaiting", "Completed"].includes(values.RegistrationStatus)) return null;
        if (!id) return "A new deed cannot start as registered";
        const ok = (await pool.request().input("Id", id).query("SELECT TOP 1 1 AS ok FROM dbo.LegalRegAttempt WHERE DeedId = @Id AND Result = N'Successful' AND IsActive = 1")).recordset[0];
        return ok ? null : "Record a successful registration attempt before marking the deed registered";
      },
      fields: [
        LAND_ID,
        { name: "DeedCode", label: "Deed ID", type: "text", max: 30, auto: "DEED" },
        { name: "TransactionId", label: "Purchase / sale", type: "ref", ref: "land-transaction", filterBy: "LandId", fill: { ConsiderationAmount: "TotalValue" } },
        { name: "DeedTypeId", label: "Deed type", type: "ref", ref: "deed-type", required: true },
        { name: "ConsiderationAmount", label: "Consideration amount (₹)", type: "decimal", required: true, min: 0.01 },
        { name: "LandDescription", label: "Land description (schedule)", type: "textarea", max: 2000 },
        { name: "DeedWriter", label: "Deed writer", type: "text", max: 200 },
        { name: "DeedWriterDueDate", label: "Draft expected by", type: "date" },
        { name: "AdvocateId", label: "Reviewing advocate", type: "ref", ref: "advocate" },
        { name: "RegistrationOfficeId", label: "Registration office", type: "ref", ref: "registration-office", required: true },
        { name: "RegisteredDeedNo", label: "Registered deed number", type: "text", max: 60 },
        { name: "RegistrationStatus", label: "Registration status", type: "select", required: true, options: DEED_STATUSES, default: "Not Started" },
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  "deed-draft": landChild("Deed Draft", "LegalDeedDraft", "DraftId",
    "Every draft version is kept. A correction is a new version; each version gets its own 12-point check.", {
      label: "'Draft v' + CAST(r.VersionNo AS NVARCHAR(10)) + ' - ' + r.ReviewStatus", orderBy: "DeedId, VersionNo",
      unique: [["DeedId", "VersionNo"], "This draft version already exists for this deed"],
      review: { field: "ReviewStatus", by: "ReviewedBy", at: "ReviewedAt" },
      check: async (pool, values, id) => {
        if (values.ReviewStatus !== "Approved") return null;
        if (!id) return "Check the draft before approving it";
        const r = (await pool.request().input("Id", id).query(`SELECT COUNT(*) AS n, SUM(CASE WHEN Result IN (N'Correct', N'Not Applicable') THEN 1 ELSE 0 END) AS ok FROM dbo.LegalDeedDraftCheck WHERE DraftId = @Id AND IsActive = 1`)).recordset[0];
        return r.n < DRAFT_CHECKS.length || r.ok < r.n ? "Every draft check must be Correct or Not Applicable before the draft is approved" : null;
      },
      // A new draft comes with its twelve checks, all Pending.
      afterWrite: async (pool, req, row, before) => {
        if (before) return;
        await pool.request().input("Land", row.LandId).input("Draft", row.DraftId).input("UserId", req.user?.userId || null)
          .input("Items", JSON.stringify(DRAFT_CHECKS))
          .query("INSERT INTO dbo.LegalDeedDraftCheck (LandId, DraftId, CheckItem, Result, CreatedBy) SELECT @Land, @Draft, j.value, N'Pending', @UserId FROM OPENJSON(@Items) j");
      },
      fields: [
        LAND_ID,
        { name: "DeedId", label: "Deed", type: "ref", ref: "land-deed", filterBy: "LandId", required: true },
        { name: "VersionNo", label: "Version", type: "int", required: true, min: 1, default: 1 },
        { name: "DraftDate", label: "Draft date", type: "date", required: true, default: "today" },
        { name: "DraftFileId", label: "Draft document", type: "file", required: true },
        { name: "ChangeNotes", label: "What changed", type: "textarea", max: 1000 },
        { name: "ReviewStatus", label: "Verification", type: "select", required: true, options: ["Pending", "Approved", "Correction Required", "Rejected"], default: "Pending" },
        { name: "ReviewRemarks", label: "Reviewer remarks", type: "textarea", max: 1000, requiredWhen: { field: "ReviewStatus", values: ["Correction Required", "Rejected"] } },
        ACTIVE,
      ],
    }),
  "deed-draft-check": landChild("Draft Check", "LegalDeedDraftCheck", "CheckId",
    "The twelve checks of each draft version.", {
      label: "r.CheckItem", orderBy: "DraftId, CheckId",
      unique: [["DraftId", "CheckItem"], "This check is already on the draft"],
      review: { field: "Result", by: "CheckedBy", at: "CheckedAt" },
      fields: [
        LAND_ID,
        { name: "DraftId", label: "Draft", type: "ref", ref: "deed-draft", filterBy: "LandId", required: true },
        { name: "CheckItem", label: "Check item", type: "select", required: true, options: DRAFT_CHECKS },
        { name: "Result", label: "Check result", type: "select", required: true, options: ["Pending", "Correct", "Incorrect", "Not Applicable"], default: "Pending" },
        { name: "Remarks", label: "Remarks", type: "textarea", max: 500, requiredWhen: { field: "Result", values: ["Incorrect"] } },
        ACTIVE,
      ],
    }),
  "stamp-duty": landChild("Stamp Duty & Fees", "LegalStampDuty", "CalculationId",
    "Stamp duty and registration fee as calculated by an approved source (never a hard-coded rate), with its source and verification.", {
      label: "CONVERT(NVARCHAR(10), r.CalculationDate, 105) + ' ₹' + CONVERT(NVARCHAR(30), r.TotalPayable)", orderBy: "CalculationDate", review: REVIEW,
      fields: [
        LAND_ID,
        { name: "DeedId", label: "Deed", type: "ref", ref: "land-deed", filterBy: "LandId", required: true },
        { name: "GovtMarketValue", label: "Government market value (₹)", type: "decimal" },
        { name: "ConsiderationValue", label: "Consideration value (₹)", type: "decimal" },
        { name: "ValuationBasis", label: "Valuation basis", type: "text", max: 300 },
        { name: "StampDuty", label: "Stamp duty (₹)", type: "decimal" },
        { name: "RegistrationFee", label: "Registration fee (₹)", type: "decimal" },
        { name: "ScanningFee", label: "Scanning fee (₹)", type: "decimal" },
        { name: "OtherCharges", label: "Other government charges (₹)", type: "decimal" },
        { name: "TotalPayable", label: "Total payable (₹)", type: "decimal", required: true, min: 0.01 },
        { name: "CalculationDate", label: "Calculation date", type: "date", required: true, default: "today" },
        { name: "CalculationSource", label: "Calculation source", type: "text", required: true, max: 300 },
        { name: "SupportingFileId", label: "Supporting document", type: "file" },
        VERIFICATION,
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  "reg-payment": landChild("Registration Payment", "LegalRegPayment", "RegPaymentId",
    "Stamp duty, registration and other fees paid for the deed (GRN / challan).", {
      label: "CONVERT(NVARCHAR(10), r.PaymentDate, 105) + ' ₹' + CONVERT(NVARCHAR(30), r.Amount)", orderBy: "PaymentDate", review: REVIEW,
      fields: [
        LAND_ID,
        { name: "DeedId", label: "Deed", type: "ref", ref: "land-deed", filterBy: "LandId", required: true },
        { name: "FeeTypeId", label: "Fee type", type: "ref", ref: "fee-type", required: true },
        { name: "Amount", label: "Amount (₹)", type: "decimal", required: true, min: 0.01 },
        { name: "PaymentDate", label: "Payment date", type: "date", required: true, default: "today" },
        { name: "PaymentRef", label: "Payment reference (GRN / challan)", type: "text", max: 100 },
        { name: "ReceiptFileId", label: "Receipt", type: "file" },
        VERIFICATION,
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  "reg-appointment": landChild("Registration Appointment", "LegalRegAppointment", "AppointmentId",
    "Appointment at the registration office, attendance and witnesses.", {
      label: "CONVERT(NVARCHAR(10), r.AppointmentDate, 105) + ISNULL(' ' + r.AppointmentTime, '') + ' - ' + r.AppointmentStatus", orderBy: "AppointmentDate",
      fields: [
        LAND_ID,
        { name: "DeedId", label: "Deed", type: "ref", ref: "land-deed", filterBy: "LandId", required: true },
        { name: "RegistrationOfficeId", label: "Registration office", type: "ref", ref: "registration-office", required: true },
        { name: "AppointmentDate", label: "Appointment date", type: "date", required: true },
        { name: "AppointmentTime", label: "Time (e.g. 11:30)", type: "text", max: 10, pattern: "^([01]?[0-9]|2[0-3]):[0-5][0-9]$", patternMsg: "Time must look like 11:30" },
        { name: "TokenNo", label: "Registration token number", type: "text", max: 60 },
        { name: "BuyerAttendance", label: "Buyer attendance", type: "select", required: true, options: ["Pending", "Present", "Absent"], default: "Pending" },
        { name: "SellerAttendance", label: "Seller attendance", type: "select", required: true, options: ["Pending", "Present", "Absent"], default: "Pending" },
        { name: "WitnessDetails", label: "Witness details", type: "textarea", max: 1000 },
        { name: "AppointmentStatus", label: "Appointment status", type: "select", required: true, options: ["Scheduled", "Rescheduled", "Completed", "Cancelled", "Missed"], default: "Scheduled" },
        { name: "SlipFileId", label: "Appointment slip", type: "file" },
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  "reg-attempt": landChild("Registration Attempt", "LegalRegAttempt", "AttemptId",
    "Each attempt at the Sub-Registrar office. A failed attempt stays in the history; the next one is a new record.", {
      label: "CONVERT(NVARCHAR(10), r.AttemptDate, 105) + ' - ' + r.Result", orderBy: "AttemptDate, AttemptId",
      // The deed follows the latest attempt: successful → registered with its number; otherwise correction required.
      afterWrite: async (pool, req, row) => {
        const ok = row.Result === "Successful";
        await pool.request().input("Deed", row.DeedId).input("No", row.RegisteredDeedNo).input("UserId", req.user?.userId || null)
          .input("Status", ok ? "Successfully Registered" : row.Result === "Adjourned" ? "Registration Pending" : "Correction Required")
          .query(`UPDATE dbo.LegalLandDeed SET RegistrationStatus = @Status, RegisteredDeedNo = CASE WHEN @Status = N'Successfully Registered' THEN @No ELSE RegisteredDeedNo END,
                  UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() WHERE DeedId = @Deed`);
      },
      fields: [
        LAND_ID,
        { name: "DeedId", label: "Deed", type: "ref", ref: "land-deed", filterBy: "LandId", required: true },
        { name: "AppointmentId", label: "Appointment", type: "ref", ref: "reg-appointment", filterBy: "LandId" },
        { name: "AttemptDate", label: "Attempt date", type: "date", required: true, default: "today" },
        { name: "Result", label: "Registration successful?", type: "select", required: true, options: ["Successful", "Failed", "Correction Required", "Adjourned"] },
        { name: "RegisteredDeedNo", label: "Registered deed number", type: "text", max: 60, requiredWhen: { field: "Result", values: ["Successful"] } },
        { name: "FailureReason", label: "Reason / correction needed", type: "textarea", max: 1000, requiredWhen: { field: "Result", values: ["Failed", "Correction Required", "Adjourned"] } },
        { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
        ACTIVE,
      ],
    }),
  "registered-deed": landChild("Registered Deed", "LegalRegisteredDeed", "RegisteredId",
    "The final registered deed and its approval.", {
      label: "r.RegisteredDeedNo", orderBy: "RegistrationDate",
      review: { field: "ApprovalStatus", by: "ApprovedBy", at: "ApprovedAt" },
      check: async (pool, values) => {
        const ok = (await pool.request().input("Deed", values.DeedId).query("SELECT TOP 1 1 AS ok FROM dbo.LegalRegAttempt WHERE DeedId = @Deed AND Result = N'Successful' AND IsActive = 1")).recordset[0];
        return ok ? null : "Record the successful registration attempt first";
      },
      fields: [
        LAND_ID,
        { name: "DeedId", label: "Deed", type: "ref", ref: "land-deed", filterBy: "LandId", required: true, fill: { RegisteredDeedNo: "RegisteredDeedNo", RegistrationOfficeId: "RegistrationOfficeId" } },
        { name: "RegisteredDeedNo", label: "Registered deed number", type: "text", required: true, max: 60 },
        { name: "RegistrationDate", label: "Registration date", type: "date", required: true },
        { name: "RegistrationOfficeId", label: "Registration office", type: "ref", ref: "registration-office" },
        { name: "DeedFileId", label: "Registered deed (PDF)", type: "file", required: true },
        { name: "ReceiptFileId", label: "Registration receipt", type: "file" },
        { name: "CertifiedCopyStatus", label: "Certified copy", type: "select", required: true, options: ["Not Applied", "Applied", "Received"], default: "Not Applied" },
        { name: "ApprovalStatus", label: "Deed approval", type: "select", required: true, options: ["Pending", "Verified", "Approved", "Correction Required", "Rejected"], default: "Pending" },
        { name: "ApprovalRemarks", label: "Approval remarks", type: "textarea", max: 1000, requiredWhen: { field: "ApprovalStatus", values: ["Correction Required", "Rejected"] } },
        ACTIVE,
      ],
    }),

};
