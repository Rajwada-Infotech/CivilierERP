"use strict";

const { documentGate } = require("../landDocuments");
const { sql } = require("../../../db");
const { hasAnyPageAction } = require("../../../middleware/requirePageRight");
const { DUE_DILIGENCE_CHECKS, FINAL_CHECKS } = require("../masterConfig");

// Shared pieces of the Land Management pipeline (routes/legal/landPipeline/*): constants, the step gates and helpers
// used by more than one section.
const LAND_PAGE = "legal-land-master";
const ENQUIRY_PAGE = "legal-land-enquiry";
// Steps whose screens and gates exist today; later steps arrive phase by phase.
// Steps of later phases (no screen yet) are left out of the "finish earlier steps first" rule, so step 9
// (Phase 3) is not held up by step 8 (Phase 4); they join the rule when their phase is built.
const LIVE_PHASE = 6;
const CHECKS_PER_RECORD = 7;
const DONE = new Set(["Completed", "Skipped"]);
const STATUSES = ["In Progress", "Pending Verification", "Completed", "Correction Required", "Skipped"];
const HOLD_CATEGORIES = ["Legal Dispute", "Ownership Mismatch", "Document Missing", "Mortgage / Loan Issue", "Court Case", "Buyer / Seller Issue", "Financial Issue", "Management Decision", "Other"];
const OWNER_ROLES = ["Owner", "Joint Owner", "Legal Heir"];

const idParam = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const text = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

const requireApprove = async (req, res) => {
  if (await hasAnyPageAction(req, LAND_PAGE, ["approve"])) return true;
  res.status(403).json({ error: "Only a user with approve rights on Land Property can do this" });
  return false;
};

async function loadLand(conn, id) {
  const r = await conn.request().input("Id", sql.Int, id).query(`
    SELECT l.LandId, l.LandCode, l.LandName, l.DistrictId, l.MouzaId, l.Area, l.AreaUnitId, l.EnquiryId,
           l.LandStatus, l.WorkflowStatus, l.IsOnHold, l.IsActive, l.CreatedAt, l.IsCancelled, l.CancelReason, l.CancelledAt, l.EntryType,
           d.DistrictName, m.MouzaName, m.JLNo, u.UnitName, e.EnquiryNo
    FROM dbo.LegalLand l
    LEFT JOIN dbo.LegalDistrict d ON d.DistrictId = l.DistrictId
    LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId
    LEFT JOIN dbo.LegalAreaUnit u ON u.AreaUnitId = l.AreaUnitId
    LEFT JOIN dbo.LegalLandEnquiry e ON e.EnquiryId = l.EnquiryId
    WHERE l.LandId = @Id`);
  return r.recordset[0] || null;
}

/** What each live step still needs before it can be Completed ([] = ready), plus non-blocking warnings. */
async function gates(conn, land) {
  const r = await conn.request().input("Id", sql.Int, land.LandId).query(`
    SELECT lp.LandRole, lp.SharePct, p.FullName, p.Pan, p.Aadhaar
      FROM dbo.LegalLandParty lp JOIN dbo.LegalPerson p ON p.PersonId = lp.PersonId
      WHERE lp.LandId = @Id AND lp.IsActive = 1;
    SELECT 'RS' AS Kind, VerificationStatus FROM dbo.LegalLandRsRecord WHERE LandId = @Id AND IsActive = 1
    UNION ALL SELECT 'LR', VerificationStatus FROM dbo.LegalLandLrRecord WHERE LandId = @Id AND IsActive = 1;`);
  const [parties, records] = r.recordsets;
  const need = { ENQUIRY: [], PROPERTY: [], PARTIES: [], RECORD_MAPPING: [], OWNERSHIP: [], DOCUMENTS: [], CASE_MORTGAGE: [], DUE_DILIGENCE: [], CLEARANCE: [],
    PURCHASE_SALE: [], VALUATION: [], AGREEMENT: [], PARTY_APPROVAL: [], PAYMENT: [],
    DEED_PREP: [], DRAFT_VERIFY: [], STAMP_DUTY: [], APPOINTMENT: [], SRO_REGISTRATION: [], REGISTRATION_RESULT: [], REGISTERED_DEED: [], DEED_APPROVAL: [],
    OWNERSHIP_TRANSFER: [], MUTATION_APPLY: [], MUTATION_RESULT: [], NEW_KHATIAN: [], FINAL_VERIFY: [], SETTLEMENT: [], REGISTER_UPDATE: [], AUDIT_REPORTS: [], CLOSED: [] };
  const warnings = [];

  if (!land.EnquiryId) need.ENQUIRY.push("No enquiry is linked. If the land was entered directly, skip this step with a reason.");

  for (const [col, label] of [["LandName", "Land title"], ["DistrictId", "District"], ["MouzaId", "Mouza"], ["Area", "Total land area"], ["AreaUnitId", "Area unit"]]) {
    if (land[col] === null || land[col] === undefined || land[col] === "") need.PROPERTY.push(`${label} is not entered`);
  }

  const owners = parties.filter((p) => OWNER_ROLES.includes(p.LandRole));
  if (!owners.length) need.PARTIES.push("Link at least one current owner, joint owner or legal heir");
  else if (owners.some((p) => p.SharePct === null)) need.PARTIES.push("Enter each current owner's share");
  else {
    // Shares are never adjusted automatically; an incomplete total stays pending verification.
    const total = owners.reduce((s, p) => s + Number(p.SharePct), 0);
    if (Math.abs(total - 100) > 0.0001) need.PARTIES.push(`Current owners' shares add up to ${Number(total.toFixed(4))}%, not 100%`);
  }
  // A seller is not automatically the legal owner: flag sellers who match no current owner.
  const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  for (const s of parties.filter((p) => p.LandRole === "Seller")) {
    const match = owners.some((o) => (s.Pan && o.Pan === s.Pan) || (s.Aadhaar && o.Aadhaar === s.Aadhaar) || norm(o.FullName) === norm(s.FullName));
    if (!match) warnings.push(`Seller ${s.FullName} does not match any current owner of this land`);
  }

  if (!records.length) need.RECORD_MAPPING.push("Enter at least one RS or LR record");
  const open = records.filter((x) => x.VerificationStatus !== "Verified");
  if (open.length) need.RECORD_MAPPING.push(`${open.length} RS / LR record(s) are not verified yet`);

  // Step 5: the ownership chain — every record, transfer, inheritance and partition verified, current shares
  // adding to 100%, and each ownership record's seven checks reviewed (Verified or Not Applicable).
  const o = (await conn.request().input("Id", sql.Int, land.LandId).query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.LegalOwnershipRecord WHERE LandId = @Id AND IsActive = 1) AS records,
      (SELECT COUNT(*) FROM dbo.LegalOwnershipRecord WHERE LandId = @Id AND IsActive = 1 AND ValidTo IS NULL) AS currentOwners,
      (SELECT SUM(SharePct) FROM dbo.LegalOwnershipRecord WHERE LandId = @Id AND IsActive = 1 AND ValidTo IS NULL) AS currentShare,
      (SELECT COUNT(*) FROM dbo.LegalOwnershipRecord WHERE LandId = @Id AND IsActive = 1 AND VerificationStatus <> 'Verified') AS recordsOpen,
      (SELECT COUNT(*) FROM dbo.LegalOwnershipEvent WHERE LandId = @Id AND IsActive = 1 AND VerificationStatus <> 'Verified') AS eventsOpen,
      (SELECT COUNT(*) FROM dbo.LegalInheritance WHERE LandId = @Id AND IsActive = 1 AND VerificationStatus <> 'Verified') AS inheritOpen,
      (SELECT COUNT(*) FROM dbo.LegalPartition WHERE LandId = @Id AND IsActive = 1 AND VerificationStatus <> 'Verified') AS partitionOpen,
      (SELECT COUNT(*) FROM dbo.LegalOwnershipRecord r WHERE r.LandId = @Id AND r.IsActive = 1 AND
         (SELECT COUNT(*) FROM dbo.LegalOwnershipCheck c WHERE c.RecordId = r.RecordId AND c.IsActive = 1 AND c.Result IN ('Verified', 'Not Applicable')) < ${CHECKS_PER_RECORD}) AS checksOpen,
      (SELECT COUNT(*) FROM dbo.LegalOwnershipCheck WHERE LandId = @Id AND IsActive = 1 AND Result IN ('Rejected', 'Needs Correction', 'Reattachment Required')) AS checksFailed`)).recordset[0];
  if (!o.currentOwners) need.OWNERSHIP.push("Add the current owner(s) as ownership records (no end date)");
  else if (Math.abs(Number(o.currentShare) - 100) > 0.0001) need.OWNERSHIP.push(`Current owners' shares add up to ${Number(Number(o.currentShare).toFixed(4))}%, not 100%`);
  if (o.recordsOpen) need.OWNERSHIP.push(`${o.recordsOpen} ownership record(s) not verified`);
  if (o.eventsOpen) need.OWNERSHIP.push(`${o.eventsOpen} ownership transfer(s) not verified`);
  if (o.inheritOpen) need.OWNERSHIP.push(`${o.inheritOpen} inheritance record(s) not verified`);
  if (o.partitionOpen) need.OWNERSHIP.push(`${o.partitionOpen} partition record(s) not verified`);
  // The seven per-owner checks are no longer required: the verifier ticks the whole Ownership section once (Verified).

  // Step 6: required documents from the land's checklist.
  const docs = await documentGate(conn, land.LandId);
  need.DOCUMENTS.push(...docs.missing);

  // Steps 7, 9, 10: legal verification.
  const lv = (await conn.request().input("Id", sql.Int, land.LandId).query(`
    SELECT CheckType, Result, VerificationStatus FROM dbo.LegalVerificationCheck WHERE LandId = @Id AND IsActive = 1;
    SELECT c.CaseNumber, c.VerificationStatus, s.Name AS CaseStatus FROM dbo.LegalCase c
      LEFT JOIN dbo.LegalLookupValue s ON s.LookupId = c.LegalStatusId WHERE c.LandId = @Id AND c.IsActive = 1;
    SELECT LenderName, MortgageStatus, VerificationStatus FROM dbo.LegalMortgage WHERE LandId = @Id AND IsActive = 1;
    SELECT CheckItem, Result FROM dbo.LegalDueDiligence WHERE LandId = @Id AND IsActive = 1;
    SELECT OpinionNo, FinalOpinion, OpinionStatus FROM dbo.LegalOpinion WHERE LandId = @Id AND IsActive = 1;
    SELECT TOP 1 ClearanceNo, Decision, ConditionsMet FROM dbo.LegalClearance WHERE LandId = @Id AND IsActive = 1 ORDER BY ClearanceId DESC;`)).recordsets;
  const [vchecks, cases, mortgages, dd, opinions, clearance] = lv;

  // Step 7: the encumbrance and court case searches must actually have been done and reviewed;
  // a "Not Found" counts, "Not Checked" and "Search Failed" do not.
  for (const type of ["Encumbrance Search", "Court Case Verification"]) {
    const done = vchecks.filter((c) => c.CheckType === type && !["Not Checked", "Search Failed"].includes(c.Result));
    if (!done.length) need.CASE_MORTGAGE.push(`${type} not done yet (a failed or unchecked search does not count)`);
    else if (!done.some((c) => c.VerificationStatus === "Verified")) need.CASE_MORTGAGE.push(`${type} not verified`);
  }
  const vOpen = vchecks.filter((c) => c.VerificationStatus !== "Verified").length;
  if (vOpen) need.CASE_MORTGAGE.push(`${vOpen} verification check(s) not verified`);
  const cOpen = cases.filter((c) => c.VerificationStatus !== "Verified").length;
  if (cOpen) need.CASE_MORTGAGE.push(`${cOpen} court case record(s) not verified`);
  const mOpen = mortgages.filter((m) => m.VerificationStatus !== "Verified").length;
  if (mOpen) need.CASE_MORTGAGE.push(`${mOpen} mortgage record(s) not verified`);
  // Risks are recorded here and weighed at legal clearance, so they warn rather than block.
  for (const c of cases.filter((x) => ["Open", "Pending", "Appealed"].includes(x.CaseStatus))) warnings.push(`Court case ${c.CaseNumber} is ${String(c.CaseStatus).toLowerCase()}`);
  for (const m of mortgages.filter((x) => ["Mortgage Active", "Loan Outstanding", "Release Pending", "Needs Investigation"].includes(x.MortgageStatus))) warnings.push(`Mortgage with ${m.LenderName}: ${m.MortgageStatus}`);
  for (const c of vchecks.filter((x) => x.Result === "Found - Issue")) warnings.push(`${c.CheckType} found an issue`);

  // Step 9: every due diligence check reviewed, and an approved legal opinion.
  const ddMissing = DUE_DILIGENCE_CHECKS.filter((k) => !dd.some((d) => d.CheckItem === k));
  if (ddMissing.length) need.DUE_DILIGENCE.push(`${ddMissing.length} due diligence check(s) not on the list yet`);
  const ddPending = dd.filter((d) => d.Result === "Pending").length;
  if (ddPending) need.DUE_DILIGENCE.push(`${ddPending} due diligence check(s) still pending`);
  if (!opinions.some((o) => o.OpinionStatus === "Approved")) need.DUE_DILIGENCE.push("No approved legal opinion yet");
  for (const d of dd.filter((x) => x.Result === "Issue Found")) warnings.push(`Due diligence: issue found in ${d.CheckItem}`);

  // Step 10: the latest clearance decision.
  const cl = clearance[0];
  if (!cl) need.CLEARANCE.push("No legal clearance decision recorded");
  else if (cl.Decision === "Cleared with Conditions" && !cl.ConditionsMet) need.CLEARANCE.push(`${cl.ClearanceNo}: cleared with conditions — mark the conditions met (or approved) first`);
  else if (!["Cleared", "Cleared with Conditions"].includes(cl.Decision)) need.CLEARANCE.push(`${cl.ClearanceNo}: ${cl.Decision}`);

  // Phase 4 (steps 8, 11–14) and Phase 5 (steps 15–22).
  const [txns, vals, agreements, approvals, pays, deeds, drafts, dchecks, duties, regPays, appts, attempts, regDeeds] = (await conn.request().input("Id", sql.Int, land.LandId).query(`
    SELECT TransactionId, TransactionNo, TotalValue, AdvanceAmount, TxnStatus FROM dbo.LegalLandTransaction WHERE LandId = @Id AND IsActive = 1 AND TxnStatus <> N'Cancelled' AND TxnType = N'Purchase';
    SELECT VerificationStatus FROM dbo.LegalValuation WHERE LandId = @Id AND IsActive = 1;
    SELECT AgreementId, AgreementNo, AgreementStatus, AdvanceAmount FROM dbo.LegalAgreement WHERE LandId = @Id AND IsActive = 1;
    SELECT AgreementId, PartyRole, ConsentStatus, PartyName FROM dbo.LegalPartyApproval WHERE LandId = @Id AND IsActive = 1;
    SELECT TransactionId, Amount, VerificationStatus FROM dbo.LegalPayment WHERE LandId = @Id AND IsActive = 1;
    SELECT DeedId, DeedCode, RegistrationStatus FROM dbo.LegalLandDeed WHERE LandId = @Id AND IsActive = 1;
    SELECT DraftId, DeedId, VersionNo, ReviewStatus FROM dbo.LegalDeedDraft WHERE LandId = @Id AND IsActive = 1;
    SELECT DraftId, Result FROM dbo.LegalDeedDraftCheck WHERE LandId = @Id AND IsActive = 1;
    SELECT DeedId, TotalPayable, VerificationStatus FROM dbo.LegalStampDuty WHERE LandId = @Id AND IsActive = 1;
    SELECT DeedId, Amount, VerificationStatus FROM dbo.LegalRegPayment WHERE LandId = @Id AND IsActive = 1;
    SELECT AppointmentStatus FROM dbo.LegalRegAppointment WHERE LandId = @Id AND IsActive = 1;
    SELECT AttemptId, Result FROM dbo.LegalRegAttempt WHERE LandId = @Id AND IsActive = 1 ORDER BY AttemptDate, AttemptId;
    SELECT ApprovalStatus FROM dbo.LegalRegisteredDeed WHERE LandId = @Id AND IsActive = 1;`)).recordsets;

  if (!txns.length) need.PURCHASE_SALE.push("Record the purchase or sale transaction");
  if (!vals.some((v) => v.VerificationStatus === "Verified")) need.VALUATION.push("No verified valuation / survey yet");
  const signed = agreements.filter((a) => a.AgreementStatus === "Signed");
  if (!signed.length) need.AGREEMENT.push(agreements.length ? "The agreement is not signed by both sides yet" : "Record the agreement");
  if (signed.length) {
    const ap = approvals.filter((a) => signed.some((g) => g.AgreementId === a.AgreementId));
    if (!ap.some((a) => a.PartyRole === "Buyer") || !ap.some((a) => ["Seller", "Co-owner"].includes(a.PartyRole))) need.PARTY_APPROVAL.push("List every buyer and seller on the signed agreement");
    const open = ap.filter((a) => !["Approved", "Not Applicable"].includes(a.ConsentStatus));
    if (open.length) need.PARTY_APPROVAL.push(`${open.length} party approval(s) still pending or rejected`);
    // Buying the whole land needs every current owner's consent, however many share the same Dag.
    const owners = (await conn.request().input("Id", sql.Int, land.LandId).query(
      "SELECT OwnerName FROM dbo.LegalOwnershipRecord WHERE LandId = @Id AND IsActive = 1 AND ValidTo IS NULL")).recordset;
    const norm = (x) => String(x || "").toLowerCase().replace(/\s+/g, " ").trim();
    const missingOwners = owners.filter((o) => !ap.some((a) => norm(a.PartyName) === norm(o.OwnerName)));
    if (missingOwners.length) need.PARTY_APPROVAL.push(`Not listed on the agreement: ${missingOwners.map((o) => o.OwnerName).join(", ")} (current owner${missingOwners.length > 1 ? "s" : ""})`);
  } else need.PARTY_APPROVAL.push("Waiting for a signed agreement");
  const verifiedPaid = pays.filter((x) => x.VerificationStatus === "Verified").reduce((a, x) => a + Number(x.Amount), 0);
  const advance = Number(signed[0]?.AdvanceAmount ?? txns[0]?.AdvanceAmount ?? 0);
  if (!pays.length) need.PAYMENT.push("No payment recorded");
  else if (verifiedPaid + 0.005 < advance) need.PAYMENT.push(`Verified payments ₹${verifiedPaid.toLocaleString("en-IN")} are below the advance of ₹${advance.toLocaleString("en-IN")}`);
  const pPend = pays.filter((x) => x.VerificationStatus !== "Verified").length;
  if (pPend) need.PAYMENT.push(`${pPend} payment(s) not verified`);

  const deed = deeds[0];
  if (!deed) for (const k of ["DEED_PREP", "DRAFT_VERIFY", "STAMP_DUTY", "APPOINTMENT", "SRO_REGISTRATION", "REGISTRATION_RESULT", "REGISTERED_DEED", "DEED_APPROVAL"]) need[k].push("Prepare the deed first");
  else {
    const myDrafts = drafts.filter((d) => d.DeedId === deed.DeedId).sort((a, b) => b.VersionNo - a.VersionNo);
    if (!myDrafts.length) need.DEED_PREP.push("Upload the deed draft");
    const latest = myDrafts[0];
    if (!latest) need.DRAFT_VERIFY.push("No draft to verify");
    else {
      const ck = dchecks.filter((c) => c.DraftId === latest.DraftId);
      const bad = ck.filter((c) => !["Correct", "Not Applicable"].includes(c.Result)).length;
      if (bad) need.DRAFT_VERIFY.push(`Draft v${latest.VersionNo}: ${bad} check(s) not correct yet`);
      if (latest.ReviewStatus !== "Approved") need.DRAFT_VERIFY.push(`Draft v${latest.VersionNo} is ${latest.ReviewStatus.toLowerCase()}`);
    }
    const duty = duties.filter((d) => d.DeedId === deed.DeedId && d.VerificationStatus === "Verified").pop();
    const paidFees = regPays.filter((p) => p.DeedId === deed.DeedId && p.VerificationStatus === "Verified").reduce((a, p) => a + Number(p.Amount), 0);
    if (!duty) need.STAMP_DUTY.push("No verified stamp duty / fee calculation");
    else if (paidFees + 0.005 < Number(duty.TotalPayable)) need.STAMP_DUTY.push(`Verified fee payments ₹${paidFees.toLocaleString("en-IN")} of ₹${Number(duty.TotalPayable).toLocaleString("en-IN")} payable`);
    if (!appts.some((a) => ["Scheduled", "Rescheduled", "Completed"].includes(a.AppointmentStatus))) need.APPOINTMENT.push("No registration appointment scheduled");
    // An appointment or a payment never makes a registration successful; only a recorded attempt does.
    if (!attempts.length) need.SRO_REGISTRATION.push("Record the registration attempt at the Sub-Registrar office");
    const last = attempts[attempts.length - 1];
    if (!last || last.Result !== "Successful") need.REGISTRATION_RESULT.push(last ? `Last attempt: ${last.Result} — correct and re-submit` : "No registration result yet");
    if (!regDeeds.length) need.REGISTERED_DEED.push("Upload the registered deed");
    if (!regDeeds.some((d) => d.ApprovalStatus === "Approved")) need.DEED_APPROVAL.push("The registered deed is not approved yet");
  }

  // Phase 6 (steps 23–31).
  const [xfer, muts, mrecs, fchecks, settles, snaps] = (await conn.request().input("Id", sql.Int, land.LandId).query(`
    SELECT e.EventId, e.VerificationStatus,
           (SELECT COUNT(*) FROM dbo.LegalOwnershipRecord r WHERE r.EventId = e.EventId AND r.IsActive = 1 AND r.VerificationStatus <> N'Verified') AS RecordsOpen,
           (SELECT COUNT(*) FROM dbo.LegalRegisteredDeed d WHERE d.RegisteredId = e.RegisteredDeedId AND d.ApprovalStatus = N'Approved') AS DeedApproved
      FROM dbo.LegalOwnershipEvent e WHERE e.LandId = @Id AND e.IsActive = 1 AND e.RegisteredDeedId IS NOT NULL;
    SELECT MutationId, ApplicationNo, ApplicationStatus FROM dbo.LegalMutation WHERE LandId = @Id AND IsActive = 1 AND Kind = N'Mutation' ORDER BY MutationId;
    SELECT VerificationStatus FROM dbo.LegalMutationRecord WHERE LandId = @Id AND IsActive = 1;
    SELECT CheckItem, Result FROM dbo.LegalFinalCheck WHERE LandId = @Id AND IsActive = 1;
    SELECT SettlementStatus, ApprovedAt FROM dbo.LegalSettlement WHERE LandId = @Id AND IsActive = 1;
    SELECT MAX(CreatedAt) AS LastSnapshot FROM dbo.LegalLandRegisterSnapshot WHERE LandId = @Id;`)).recordsets;

  if (!xfer.length) need.OWNERSHIP_TRANSFER.push("Record the ownership transfer from the approved registered deed");
  else {
    if (!xfer.some((e) => e.DeedApproved)) need.OWNERSHIP_TRANSFER.push("The transfer's registered deed is not approved");
    if (xfer.some((e) => e.VerificationStatus !== "Verified")) need.OWNERSHIP_TRANSFER.push("The ownership transfer is not verified");
    const open = xfer.reduce((a, e) => a + e.RecordsOpen, 0);
    if (open) need.OWNERSHIP_TRANSFER.push(`${open} ownership record(s) from the transfer not verified`);
  }
  const mut = muts[muts.length - 1];
  if (!mut || ["Not Applied", "Draft"].includes(mut.ApplicationStatus) || !mut.ApplicationNo) need.MUTATION_APPLY.push("Submit the mutation application and record its number");
  // A registered deed does not mean the mutation is complete.
  if (!mut || mut.ApplicationStatus !== "Approved") need.MUTATION_RESULT.push(mut ? `Mutation is ${mut.ApplicationStatus.toLowerCase()} — follow up hearings / objections` : "No mutation yet");
  if (!mrecs.some((r) => r.VerificationStatus === "Verified")) need.NEW_KHATIAN.push("Record and verify the new Khatian / RoR");
  const fMissing = FINAL_CHECKS.filter((k) => !fchecks.some((c) => c.CheckItem === k)).length;
  if (fMissing) need.FINAL_VERIFY.push(`${fMissing} final check(s) not on the list yet`);
  const fOpen = fchecks.filter((c) => !["Confirmed", "Not Applicable"].includes(c.Result)).length;
  if (fOpen) need.FINAL_VERIFY.push(`${fOpen} final check(s) not confirmed`);
  const approvedSettle = settles.filter((x) => x.SettlementStatus === "Approved");
  if (!approvedSettle.length) need.SETTLEMENT.push("Financial settlement not approved");
  const lastSettle = approvedSettle.map((x) => new Date(x.ApprovedAt)).sort((a, b) => b - a)[0];
  const lastSnap = snaps[0]?.LastSnapshot ? new Date(snaps[0].LastSnapshot) : null;
  if (!lastSnap) need.REGISTER_UPDATE.push("Update the land register");
  else if (lastSettle && lastSnap < lastSettle) need.REGISTER_UPDATE.push("The land register was updated before the settlement — update it again");
  if (land.IsOnHold) need.CLOSED.push("The land is on hold");

  const milestones = {
    deedRegistered: regDeeds.some((d) => d.ApprovalStatus === "Approved"),
    mutationCompleted: mut?.ApplicationStatus === "Approved" && mrecs.some((r) => r.VerificationStatus === "Verified"),
    settlementApproved: approvedSettle.length > 0,
  };

  const counts = {
    transactions: txns.length,
    paidVerified: verifiedPaid,
    ownershipRecords: o.records,
    docsRequired: docs.counts.required,
    docsDone: docs.counts.done,
    parties: parties.length,
    owners: owners.length,
    rs: records.filter((x) => x.Kind === "RS").length,
    lr: records.filter((x) => x.Kind === "LR").length,
    recordsVerified: records.length - open.length,
  };
  return { need, warnings, counts, milestones };
}

async function loadSteps(conn, landId) {
  const r = await conn.request().input("Id", sql.Int, landId).query(`
    SELECT s.StepNo, s.StepCode, s.StepName, s.Phase, s.IsSkippable,
           ISNULL(st.Status, 'Not Started') AS Status, st.Remarks, st.SkipReason, st.UpdatedAt,
           (SELECT name FROM dbo.users WHERE id = st.UpdatedBy) AS UpdatedByName,
           (SELECT name FROM dbo.users WHERE id = st.ResponsibleUserId) AS ResponsibleName
    FROM dbo.LegalWorkflowStep s
    LEFT JOIN dbo.LegalWorkflowStepState st ON st.StepCode = s.StepCode AND st.LandId = @Id
    WHERE s.IsActive = 1 ORDER BY s.StepNo`);
  return r.recordset;
}

/** Keeps LegalLand.WorkflowStatus on the first unfinished step's name. */
async function syncWorkflowStatus(conn, landId) {
  await conn.request().input("Id", sql.Int, landId).query(`
    UPDATE dbo.LegalLand SET WorkflowStatus = ISNULL((
      SELECT TOP 1 s.StepName FROM dbo.LegalWorkflowStep s
      LEFT JOIN dbo.LegalWorkflowStepState st ON st.StepCode = s.StepCode AND st.LandId = @Id
      WHERE s.IsActive = 1 AND ISNULL(st.Status, 'Not Started') NOT IN ('Completed', 'Skipped')
      ORDER BY s.StepNo), 'Completed')
    WHERE LandId = @Id`);
}

/** Moves one step and records the change in its history (`from` is null for a step never started). */
async function moveStep(conn, req, landId, code, from, to, { remarks = null, skipReason = null } = {}) {
  await conn.request()
    .input("LandId", sql.Int, landId).input("Code", sql.NVarChar(40), code)
    .input("Prev", sql.NVarChar(30), from).input("Status", sql.NVarChar(30), to)
    .input("Remarks", sql.NVarChar(1000), remarks).input("SkipReason", sql.NVarChar(500), skipReason)
    .input("UserId", sql.Int, req.user?.userId || null)
    .query(`
      MERGE dbo.LegalWorkflowStepState AS t
      USING (SELECT @LandId AS LandId, @Code AS StepCode) AS s ON t.LandId = s.LandId AND t.StepCode = s.StepCode
      WHEN MATCHED THEN UPDATE SET Status = @Status, Remarks = @Remarks, SkipReason = @SkipReason, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (LandId, StepCode, Status, Remarks, SkipReason, ResponsibleUserId, UpdatedBy, UpdatedAt)
        VALUES (@LandId, @Code, @Status, @Remarks, @SkipReason, @UserId, @UserId, SYSUTCDATETIME());
      INSERT INTO dbo.LegalWorkflowStepHistory (LandId, StepCode, PreviousStatus, NewStatus, Remarks, ChangedBy)
        VALUES (@LandId, @Code, @Prev, @Status, ISNULL(@SkipReason, @Remarks), @UserId);`);
}


// ── Acquisition helpers ──────────────────────────────────────────────────────────────────────────
/** The land's current owners with their shares (step 5), for purchase and approvals. */
const currentOwners = async (conn, landId) => (await conn.request().input("Land", sql.Int, landId).query(`
  SELECT OwnerName, OwnerGuardian, PersonId, CAST(SharePct AS FLOAT) AS SharePct FROM dbo.LegalOwnershipRecord
  WHERE LandId = @Land AND IsActive = 1 AND ValidTo IS NULL ORDER BY SharePct DESC, RecordId`)).recordset;
const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);
const deedReady = async (pool) => !!(await pool.request().query("SELECT COL_LENGTH('dbo.LegalLand', 'DeedTargetDate') AS c")).recordset[0].c;
// Set by hand while drafting; Approved / Submitted for Registration / Registered follow the L2 approval and the registration
// (spec 11.2D: draft approval and registration are different events); Cancelled / Not Proceeded closes a deed that will not go ahead.
const DEED_STAGES = ["Not Started", "Drafting", "Under Review", "Clearance Pending", "Ready for Approval", "Cancelled / Not Proceeded"];
const DEED_AUTO = ["Approved", "Submitted for Registration", "Registered"];
const CLEARANCE_KINDS = { LA: "LA (Land Acquisition) clearance", ULC: "ULC (Urban Land Ceiling) clearance" };
// LA & ULC clearance path (migration 712). Done = Approved or Not Applicable; Expired needs a fresh application.
const CLEARANCE_STATUS = ["Not Applied", "Not Applicable", "Application Submitted", "Under Review", "Query Raised", "Query Replied", "Additional Documents Submitted", "Report Received", "Approved", "Rejected", "Expired"];
const clearanceReady = async (pool) => !!(await pool.request().query("SELECT OBJECT_ID('dbo.LegalLandClearance', 'U') AS t")).recordset[0].t;
const CLEARANCE_SELECT = `
  SELECT c.ClearanceId, c.LandId, c.Kind, c.Status, CONVERT(char(10), c.AppliedOn, 23) AS AppliedOn, c.ApplicationNo,
         CONVERT(char(10), c.ObtainedOn, 23) AS ObtainedOn, c.CertificateNo, c.Remarks, c.FileId,
         (SELECT FileName FROM dbo.LegalMasterFile f WHERE f.FileId = c.FileId) AS FileName,
         c.UpdatedAt, (SELECT name FROM dbo.users WHERE id = c.UpdatedBy) AS UpdatedByName
  FROM dbo.LegalLandClearance c`;

module.exports = { LAND_PAGE, ENQUIRY_PAGE, LIVE_PHASE, CHECKS_PER_RECORD, DONE, STATUSES, HOLD_CATEGORIES, OWNER_ROLES, idParam, text, requireApprove, loadLand, gates, loadSteps, syncWorkflowStatus, moveStep, currentOwners, isoDate, deedReady, DEED_STAGES, DEED_AUTO, CLEARANCE_KINDS, CLEARANCE_STATUS, clearanceReady, CLEARANCE_SELECT };
