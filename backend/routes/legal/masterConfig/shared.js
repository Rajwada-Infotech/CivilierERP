"use strict";
// Shared field definitions, list builders and rule helpers of the Legal lists (split out of masterConfig.js unchanged).
"use strict";

// Legal module masters: one config entry per master drives the table it reads and writes,
// server-side validation, and the form the Setup page renders (served by GET /api/legal/masters/meta).
//
// Field types: text, textarea, url, int, decimal, date, bit, select (options), ref (another master,
// or "project" / "role" / "user"). `filterBy` on a ref narrows its choices to the chosen parent
// (RS Khatian by Mouza); the server also checks the pair matches. `blankOk` also allows rows whose parent
// is blank (a checklist meant for any deed type). `fill` copies columns of the picked row into empty fields
// of the form ({ FormField: "ColumnOfPickedRow" }): picking an RS plot fills its area and land class.
// `label` on a master is the SQL expression shown wherever another master picks a row from it.
// `file` is an uploaded document (POST /api/legal/masters/files), stored as its LegalMasterFile id.
// `mask: "aadhaar"` keeps the number out of lists and exports (XXXX XXXX 1234); saving the masked value
// back leaves the stored number as it was. `scope` lets several masters share one table, each seeing
// only its own rows (Buyer, Seller, Owner, Customer and Witness are all rows of LegalPerson).
//
// Operational records (Land Management) use the same engine:
//   `auto: "LND"` on a text field generates the next number on add (LND-2026-00001) and is never edited;
//   `parent: "LandId"` lets GET /:master?parent=ID return one land property's rows (its RS / LR records, parties);
//   `derived` keeps an older text column in step with a picked row ({ name: "District", from: "DistrictId", column: "DistrictName" });
//   `noDelete` records are never physically deleted (mark them inactive or cancel them instead);
//   `guard(pool, id, values)` returns an error message to refuse an update (a converted enquiry is read-only);
//   `lookupOnly` masters only feed pickers (no page of their own);
//   `review: { field, by, at, free }` — setting `field` outside `free` (default ["Pending"]) needs the approve
//   right and stamps who / when; `requiredWhen: { field, values }` makes a field required for those values;
//   `afterWrite(pool, req, row, before)` runs after a successful add / update (a clearance putting the land on hold).
//   `where` narrows a master with SQL ({t} = the row's table or alias), e.g. lands already acquired;
//   `system: true` on a field: a workflow status (verification / L1 / L2) — listed, never in the form, never saved from it;
//   `extras: [{ name, label, sql, whatsapp? }]` adds read-only computed columns to the list (alias t is the row); `whatsapp` is
//   SQL for a phone number (users.WhatsAppNo, migration 626) shown as a WhatsApp chat link beside the value;
//   `check(pool, values, id)` returns a message to refuse an add / update on a business rule (id null on add).
// A `label` is evaluated with the master's table aliased as r.
// Decimal fields take `min`, `maxValue` and `signed` (GPS coordinates).


/**
 * The same land entered twice: a plot is the same land when its Mouza and RS Dag (or LR Dag) match — whatever the project.
 * Looks in every land (its main Dag and its RS / LR records) and every open enquiry (not rejected, not converted), in all
 * projects, and returns a message naming the existing one and its project — or null. `self` leaves out the record being
 * saved: { enquiryId } and/or { landId }. Dag fields may hold a list ("433, 434").
 */
const DUPLICATE = "DUPLICATE:";
async function dagClash(pool, mouzaId, dags, self = {}) {
  if (!mouzaId) return null;
  for (const [kind, raw] of dags) {
    for (const dag of String(raw || "").split(/[,;/]/).map((x) => x.trim()).filter(Boolean)) {
      const col = kind === "RS" ? "RsDagNo" : "LrDagNo";
      const rec = kind === "RS" ? "Rs" : "Lr";
      const has = (c) => `(',' + REPLACE(ISNULL(${c}, N''), N' ', N'') + ',') LIKE N'%,' + @D + N',%'`;
      const r = await pool.request().input("M", mouzaId).input("D", dag.replace(/\s/g, "")).input("E", self.enquiryId || 0).input("L", self.landId || 0).query(`
        SELECT TOP 1 * FROM (
          SELECT 1 AS o, l.LandCode AS Ref, N'land' AS Kind, l.WorkflowStatus AS St, p.name AS Project
          FROM dbo.LegalLand l LEFT JOIN dbo.enterprise p ON p.id = l.ProjectId
          WHERE l.IsActive = 1 AND l.LandId <> @L AND (@E = 0 OR ISNULL(l.EnquiryId, 0) <> @E)
            AND ((l.MouzaId = @M AND ${has("l." + col)})
              OR EXISTS (SELECT 1 FROM dbo.LegalLand${rec}Record x WHERE x.LandId = l.LandId AND x.IsActive = 1 AND x.MouzaId = @M AND ${has("x." + col)}))
          UNION ALL
          SELECT 2, e.EnquiryNo, N'enquiry', e.EnquiryStatus, p.name
          FROM dbo.LegalLandEnquiry e LEFT JOIN dbo.enterprise p ON p.id = e.ProjectId
          WHERE e.IsActive = 1 AND e.LandId IS NULL AND e.EnquiryStatus <> N'Rejected' AND e.EnquiryId <> @E
            AND ((e.MouzaId = @M AND ${has("e." + col)})
              OR EXISTS (SELECT 1 FROM dbo.LegalEnquiry${rec}Record x WHERE x.EnquiryId = e.EnquiryId AND x.IsActive = 1 AND x.MouzaId = @M AND ${has("x." + col)}))
        ) z ORDER BY o`);
      const c = r.recordset[0];
      // Not refused outright (spec 3.2B): it may be a data-entry error or a genuinely shared / related parcel — an
      // authorised user (approve right) sees the match and confirms; the confirmation is audited.
      if (c) return `${DUPLICATE}${kind} Dag ${dag} in this Mouza is already on ${c.Kind} ${c.Ref}${c.Project ? ` (project ${c.Project})` : " (no project)"}${c.St ? ` · ${c.St}` : ""}. Open that one if it is the same land; confirm only if this is a different or related parcel.`;
    }
  }
  return null;
}

const LAND_CLASSES = ["Sali", "Suna", "Danga", "Bastu", "Doba", "Pukur", "Bagan", "Khamar", "Karkhana", "Commercial", "Others"];
// Land Records Search: how a record was obtained, and what was found (finding a record is not verifying it).
const SOURCE_METHODS = ["Online portal", "Certified copy", "Office inspection", "Manual entry"];
const RECORD_STATUSES = ["Pending", "Found", "Partially Matched", "Verified", "Not Found", "Disputed", "Unable to Verify"];
// A parcel's classification / conversion answer changed after the Legal Officer decided: back to Pending (audited).
const ASSESS_COLS = ["LandTypeId", "ProposedLandTypeId", "ProposedLandUse", "ConversionRequired", "ConversionStage"];
async function parcelAssessmentReset(pool, req, row, before) {
  if (!row?.ParcelId) return;
  // New parcel / no answer yet: suggest the requirement from the classification's default.
  if (row.LandTypeId && !row.ConversionRequired) {
    await pool.request().input("P", row.ParcelId).query(`UPDATE p SET ConversionRequired = CASE t.DefaultConversionRequirement WHEN N'Not required' THEN N'No' ELSE N'Under Assessment' END,
        ConversionStage = CASE t.DefaultConversionRequirement WHEN N'Not required' THEN N'Not Applicable' WHEN N'Usually required before registration' THEN N'Pre-registration'
          WHEN N'Usually permitted after registration' THEN N'Post-registration' ELSE ConversionStage END
      FROM dbo.LegalLandParcel p JOIN dbo.LegalLandType t ON t.LandTypeId = p.LandTypeId WHERE p.ParcelId = @P`);
  }
  if (!before) return;
  const changed = ASSESS_COLS.filter((c) => String(before[c] ?? "") !== String(row[c] ?? ""));
  if (changed.length && before.AssessmentStatus && before.AssessmentStatus !== "Pending") {
    await pool.request().input("P", row.ParcelId).query("UPDATE dbo.LegalLandParcel SET AssessmentStatus = N'Pending', AssessedBy = NULL, AssessedAt = NULL WHERE ParcelId = @P");
    await require("../legalAudit").writeAudit(pool, req, { action: "Parcel classification changed — assessment back to Pending", entityType: "Land Parcel", entityId: row.ParcelId, landId: row.LandId ?? null,
      oldValue: Object.fromEntries(changed.map((c) => [c, before[c]])), newValue: Object.fromEntries(changed.map((c) => [c, row[c]])) }).catch(() => {});
  }
}
// A pre-registration conversion is recorded only for a parcel of the land whose approved assessment says so; an order needs its copy.
async function preRegConversionCheck(pool, v) {
  const p = (await pool.request().input("P", v.ParcelId).query("SELECT LandId, ConversionRequired, ConversionStage FROM dbo.LegalLandParcel WHERE ParcelId = @P AND IsActive = 1")).recordset[0];
  if (!p || Number(p.LandId) !== Number(v.LandId)) return "Pick a parcel of this land";
  if (!(p.ConversionRequired === "Yes" && p.ConversionStage === "Pre-registration")) return "This parcel is not assessed as needing conversion before registration";
  if (v.ConversionStatus === "Order Received" && (!v.OrderNo || !v.OrderDate || !v.OrderFileId)) return "Order Received needs the order number, order date and the order copy";
  return null;
}
const OWNER_KINDS = ["Individual", "Joint Owner", "Co-owner", "Legal Heir / Successor", "Company / Organisation", "Government", "Trust / Institution"];
const FAMILY_RELATIONS = ["Deceased owner", "Husband", "Wife", "Son", "Daughter", "Father", "Mother", "Brother", "Sister", "Grandfather", "Grandmother", "Grandson",
  "Granddaughter", "Son's widow", "Son's son", "Son's daughter", "Daughter's son", "Daughter's daughter", "Other legally relevant relation"];
const INHERITANCE_FRAMEWORKS = ["Hindu Succession Act, 1956", "Muslim Personal Law (Shariat)", "Indian Succession Act, 1925", "Special Statutory Succession", "Court-Determined Succession",
  "Testamentary Succession", "Other Applicable Law", "Requires Legal Review"];
// A verified ownership event (and its parties) is changed only through an amendment.
const eventLocked = async (pool, eventId) => {
  if (!eventId) return null;
  const e = (await pool.request().input("E", eventId).query("SELECT ApprovalStatus FROM dbo.LegalOwnershipEvent WHERE EventId = @E")).recordset[0];
  return e?.ApprovalStatus === "Verified" ? "This ownership event is verified — change it through an amendment (Land Profile → Amendments)" : null;
};
const inheritanceLocked = async (pool, id) => {
  if (!id) return null;
  const e = (await pool.request().input("I", id).query("SELECT ReviewStatus FROM dbo.LegalInheritance WHERE InheritanceId = @I")).recordset[0];
  return e?.ReviewStatus === "Approved" ? "This inheritance case is approved — reopen it through the case workflow or an amendment" : null;
};
// Same Mouza + Dag on another parcel (another enquiry or land): a possible duplicate — confirmed, never refused.
const parcelClash = async (pool, v, id) => {
  if (!v.MouzaId) return null;
  for (const [kind, col] of [["CS", "CsDagNo"], ["RS", "RsDagNo"], ["LR", "LrDagNo"]]) {
    for (const dag of String(v[col] || "").split(/[,;/]/).map((x) => x.trim()).filter(Boolean)) {
      const hit = (await pool.request().input("M", v.MouzaId).input("D", dag.replace(/\s/g, "")).input("I", id || 0).input("E", v.EnquiryId || 0).input("L", v.LandId || 0).query(`
        SELECT TOP 1 p.ParcelCode, e.EnquiryNo, l.LandCode FROM dbo.LegalLandParcel p LEFT JOIN dbo.LegalLandEnquiry e ON e.EnquiryId = p.EnquiryId LEFT JOIN dbo.LegalLand l ON l.LandId = p.LandId
        WHERE p.IsActive = 1 AND p.ParcelId <> @I AND p.MouzaId = @M AND ISNULL(p.EnquiryId, -1) <> @E AND ISNULL(p.LandId, -1) <> @L
          AND (',' + REPLACE(ISNULL(p.${col}, N''), N' ', N'') + ',') LIKE N'%,' + @D + N',%'`)).recordset[0];
      if (hit) return `${DUPLICATE}${kind} Dag ${dag} in this Mouza is already parcel ${hit.ParcelCode} (${hit.LandCode ?? hit.EnquiryNo ?? ""}). Open that one if it is the same land; confirm only if this is a different or related portion.`;
    }
  }
  return null;
};
const ACTIVE = { name: "IsActive", label: "Status", type: "bit", default: true };
const PAN = { name: "Pan", label: "PAN", type: "text", max: 10, upper: true, pattern: "^[A-Z]{5}[0-9]{4}[A-Z]$", patternMsg: "PAN must look like ABCDE1234F" };
const EMAIL = { name: "Email", label: "Email", type: "text", max: 150, pattern: "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", patternMsg: "Enter a valid email" };
const PHONE = { name: "Phone", label: "Phone", type: "text", max: 15, pattern: "^[+]?[0-9 -]{8,15}$", patternMsg: "Enter a valid phone number" };
const LAND_DOC = [
  { name: "LandDocTypeId", label: "Title document type (deed, porcha, RoR…)", type: "ref", ref: "document-type" },
  { name: "LandDocNo", label: "Title document number", type: "text", max: 60 },
  { name: "LandDocFileId", label: "Title document copy", type: "file" },
];

// Short code / name lists (Ownership Type, Payment Mode…): every one is rows of LegalLookupValue, by Category.
const lookup = (key, title, group, desc) => ({
  title, group, pageKey: `legal-${key}-master`, table: "LegalLookupValue", pk: "LookupId",
  scope: { column: "Category", value: key }, desc,
  label: "Name", orderBy: "SortOrder, Name",
  unique: [["Category", "Name"], `This ${title.toLowerCase()} already exists`],
  fields: [
    { name: "Name", label: title, type: "text", required: true, max: 150 },
    { name: "Code", label: `${title} code`, type: "text", max: 30, upper: true },
    { name: "Description", label: "Meaning / when to use", type: "textarea", max: 500 },
    { name: "SortOrder", label: "Display order in lists", type: "int", min: 0, default: 0 },
    ACTIVE,
  ],
});

// Set only by the verifier's "Verified" tick under the section — shown in lists, never in the entry form.
const VERIFICATION = { name: "VerificationStatus", label: "Verification", type: "select", system: true, hidden: true, options: ["Pending", "Verified", "Rejected", "Needs Correction"], default: "Verified" };
// Rows are no longer verified one by one (the whole land is verified once, at Final verification), so no row review.
const REVIEW = undefined;
const LAND_ID = { name: "LandId", label: "Land property", type: "ref", ref: "land", required: true };
// A land's own records (opened from the land's page): the parent column, the page right and the group.
const landChild = (title, table, pk, desc, rest) => ({
  title, group: "Land Management", pageKey: "legal-land-master", table, pk, parent: "LandId", desc, ...rest,
});
// Post-registration mutation / conversion: tell the employee when it is assigned to them.
const postRegAssigned = async (pool, req, row, before, kind) => {
  if (!row?.AssignedUserId || Number(row.AssignedUserId) === Number(before?.AssignedUserId)) return;
  const l = (await pool.request().input("L", row.LandId).query("SELECT LandCode FROM dbo.LegalLand WHERE LandId = @L")).recordset[0];
  await require("../../../services/legalNotify").notify(pool, { users: [row.AssignedUserId], except: req?.user?.userId, type: "legal_postreg_assigned",
    title: `${kind} assigned: ${l?.LandCode ?? ""}`, body: `${row.ApplicationNo ? `Application ${row.ApplicationNo} · ` : ""}${row.DueDate ? `target ${String(row.DueDate).slice(0, 10)} · ` : ""}Open Legal → Post-registration.`, refId: row.LandId });
};
// Enquiry RS / LR records: a converted enquiry is read-only (its land holds the records now).
const enquiryOpen = async (pool, values) => {
  const e = values?.EnquiryId && (await pool.request().input("E", values.EnquiryId).query("SELECT LandId FROM dbo.LegalLandEnquiry WHERE EnquiryId = @E")).recordset[0];
  return e?.LandId ? "This enquiry is converted — edit the RS / LR records on its land" : null;
};
// Keep the enquiry's Dag / Khatian numbers (list and search) in step with its RS / LR records; with none, the typed numbers stay.
const syncEnquiryPlots = async (pool, _req, row) => {
  const agg = (t, c) => `(SELECT STRING_AGG(v, N', ') FROM (SELECT DISTINCT ${c} AS v FROM dbo.${t} WHERE EnquiryId = e.EnquiryId AND IsActive = 1) x)`;
  await pool.request().input("E", row.EnquiryId).query(`UPDATE e SET
      RsDagNo = ISNULL(${agg("LegalEnquiryRsRecord", "RsDagNo")}, e.RsDagNo), RsKhatianNo = ISNULL(${agg("LegalEnquiryRsRecord", "RsKhatianNo")}, e.RsKhatianNo),
      LrDagNo = ISNULL(${agg("LegalEnquiryLrRecord", "LrDagNo")}, e.LrDagNo), LrKhatianNo = ISNULL(${agg("LegalEnquiryLrRecord", "LrKhatianNo")}, e.LrKhatianNo)
    FROM dbo.LegalLandEnquiry e WHERE e.EnquiryId = @E`);
};
const MORTGAGE_STATUSES = ["No Mortgage Found", "Mortgage Active", "Loan Outstanding", "Loan Closed", "Release Pending", "Release Verified", "Needs Investigation"];
const VERIFICATION_CHECKS = ["Encumbrance Search", "Court Case Verification", "Land Dispute Verification", "Government Acquisition Check",
  "Land Classification Verification", "Boundary Verification", "Co-owner Consent Verification", "Title Search", "Ownership Chain Verification"];
const DUE_DILIGENCE_CHECKS = ["Title Search", "Ownership Chain", "Previous Deed Verification", "Current Owner Verification", "Encumbrance Search",
  "Court Case Verification", "Mortgage Verification", "Government Acquisition Check", "Land Classification Verification", "Boundary Verification",
  "Co-owner Consent", "RS/LR Record Mapping"];
const DEED_STATUSES = ["Not Started", "Drafting", "Draft Under Review", "Awaiting Payment", "Payment Completed", "Appointment Scheduled", "Submitted",
  "Registration Pending", "Correction Required", "Successfully Registered", "Registered Deed Awaiting", "Completed"];
const DRAFT_CHECKS = ["Buyer details correct", "Seller details correct", "Ownership shares correct", "Land area correct", "Mouza and JL Number correct",
  "RS Khatian and Dag correct", "LR Khatian and Dag correct", "Boundary details correct", "Consideration amount correct", "Deed type correct",
  "Registration office correct", "Required attachments available"];
const MUTATION_STATUSES = ["Not Applied", "Draft", "Submitted", "Under Process", "Hearing Scheduled", "Objection Raised", "Correction Required", "Approved", "Rejected"];
const FINAL_CHECKS = ["Registered deed uploaded and approved", "Ownership transfer recorded", "Mutation application status recorded",
  "New Khatian / RoR uploaded where applicable", "Identity and ownership documents verified", "Legal documents verified",
  "Purchase / sale financial records reconciled", "Outstanding blocking issues resolved", "Final checklist completed"];
const OWNERSHIP_CHECKS = ["Identity document checked", "Previous ownership document checked", "Transfer document checked",
  "Relationship document checked", "Ownership share checked", "Date continuity checked", "Current ownership checked"];

// Buyer, Seller, Owner, Customer and Witness: the same person record, kept apart by PersonRole.
const person = (role, title, desc, { landDocs = true } = {}) => ({
  title, group: "Parties", pageKey: `legal-${role.toLowerCase()}-master`, table: "LegalPerson", pk: "PersonId",
  scope: { column: "PersonRole", value: role }, desc,
  label: "FullName + ISNULL(' (' + Pan + ')', '')", orderBy: "FullName",
  unique: [["PersonRole", "Pan"], `A ${title.toLowerCase()} with this PAN or Aadhaar already exists`],
  fields: [
    { name: "FullName", label: "Full name (as on ID)", type: "text", required: true, max: 200 },
    { name: "PartyType", label: "Party type", type: "select", required: true, options: ["Individual", "Company", "Organization"], default: "Individual" },
    { name: "GuardianName", label: "Father / husband / guardian name", type: "text", max: 200 },
    { name: "DateOfBirth", label: "Date of birth", type: "date" },
    { name: "Gender", label: "Gender", type: "select", options: ["Male", "Female", "Other"] },
    PAN,
    { name: "Aadhaar", label: "Aadhaar number", type: "text", max: 14, mask: "aadhaar" },
    PHONE,
    EMAIL,
    { name: "Address", label: "Address", type: "textarea", max: 500 },
    { name: "IdProofFileId", label: "PAN / Aadhaar copy", type: "file" },
    ...(landDocs ? LAND_DOC : []),
    { name: "Remarks", label: "Remarks", type: "textarea", max: 500 },
    ACTIVE,
  ],
});


// Financial years (April–March) as "2026-27": the current one and the ten before it.
function finYears() {
  const d = new Date(); const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return Array.from({ length: 11 }, (_, i) => `${y - i}-${String(y - i + 1).slice(2)}`);
}

module.exports = { DUPLICATE, dagClash, LAND_CLASSES, SOURCE_METHODS, RECORD_STATUSES, ASSESS_COLS, parcelAssessmentReset, preRegConversionCheck, OWNER_KINDS, FAMILY_RELATIONS, INHERITANCE_FRAMEWORKS, eventLocked, inheritanceLocked, parcelClash, ACTIVE, PAN, EMAIL, PHONE, LAND_DOC, lookup, VERIFICATION, REVIEW, LAND_ID, landChild, postRegAssigned, enquiryOpen, syncEnquiryPlots, MORTGAGE_STATUSES, VERIFICATION_CHECKS, DUE_DILIGENCE_CHECKS, DEED_STATUSES, DRAFT_CHECKS, MUTATION_STATUSES, FINAL_CHECKS, OWNERSHIP_CHECKS, person, finYears };
