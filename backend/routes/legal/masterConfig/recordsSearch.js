"use strict";
// Legal lists — Land Records Search investigation (discrepancies, alternative history, possession, legal review) and parcels. Moved unchanged from masterConfig.js; assembled there in this order.
const { dagClash, SOURCE_METHODS, RECORD_STATUSES, ACTIVE, VERIFICATION, REVIEW, enquiryOpen, syncEnquiryPlots, person } = require("./shared");

module.exports = {
  // ── Land Records Search, phases 2–3: per enquiry, frozen once converted (enquiryOpen). None of these prove ownership. ──
  "enquiry-discrepancy": {
    title: "Discrepancy & Observation", group: "Land Management", pageKey: "legal-land-enquiry", table: "LegalLandDiscrepancy", pk: "DiscrepancyId", parent: "EnquiryId",
    desc: "Differences between records to investigate — an alert, not proof of a defective title.",
    label: "DiscrepancyType + ISNULL(' · ' + RelatedRecord, '')", orderBy: "CreatedAt DESC",
    check: async (pool, values, id) => enquiryOpen(pool, values, id),
    fields: [
      { name: "EnquiryId", label: "Enquiry", type: "ref", ref: "land-enquiry", required: true },
      { name: "DiscrepancyType", label: "Discrepancy type", type: "select", required: true, options: ["Holder name change", "Dag number change", "Khatian number change", "Area difference",
        "Partial transfer indicator", "Missing intermediate record", "Conflicting land description", "Classification change", "Other"] },
      { name: "RelatedRecord", label: "Related record", type: "text", max: 200 },
      { name: "PreviousInfo", label: "Previous information", type: "text", max: 500 },
      { name: "CurrentInfo", label: "Current information", type: "text", max: 500 },
      { name: "Severity", label: "Severity", type: "select", required: true, options: ["Low", "Medium", "High", "Critical"], default: "Medium" },
      { name: "InvestigationStatus", label: "Investigation status", type: "select", required: true, options: ["Open", "Under Investigation", "Resolved", "Unresolved", "Referred to Legal Team"], default: "Open" },
      { name: "AssignedUserId", label: "Assigned to", type: "ref", ref: "user" },
      { name: "Description", label: "Description", type: "textarea", max: 2000 },
      { name: "EvidenceFileId", label: "Supporting evidence", type: "file" },
      { name: "ResolutionRemarks", label: "Resolution remarks", type: "textarea", max: 2000 },
      ACTIVE,
    ],
  },
  "enquiry-alt-history": {
    title: "Alternative Land History", group: "Land Management", pageKey: "legal-land-enquiry", table: "LegalLandAltHistory", pk: "AltId", parent: "EnquiryId",
    desc: "Patta, lease, settlement, tenancy and other claims — information and claims, not proof of ownership.",
    label: "Category + ISNULL(' · ' + ReferenceNo, '')", orderBy: "RelevantDate, AltId",
    check: async (pool, values, id) => enquiryOpen(pool, values, id),
    fields: [
      { name: "EnquiryId", label: "Enquiry", type: "ref", ref: "land-enquiry", required: true },
      { name: "Category", label: "Category", type: "select", required: true, options: ["Government land / settlement", "Private land / other acquisition", "Tenancy / occupancy", "Disputed / possession claim", "Other"] },
      { name: "SubcategoryId", label: "Subcategory", type: "ref", ref: "alt-land-subcategory" },
      { name: "ReferenceNo", label: "Reference number (patta, lease, order…)", type: "text", max: 100 },
      { name: "HolderClaimant", label: "Original holder / claimant", type: "text", max: 200 },
      { name: "IssuingAuthority", label: "Issuing authority", type: "text", max: 200 },
      { name: "RelevantDate", label: "Relevant date", type: "date" },
      { name: "ValidFrom", label: "Valid from (lease)", type: "date" },
      { name: "ValidTo", label: "Valid to / expiry", type: "date" },
      { name: "PermittedUse", label: "Permitted land use", type: "text", max: 200 },
      { name: "Area", label: "Land area", type: "decimal" },
      { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", requiredWith: "Area" },
      { name: "DagKhatianRef", label: "Dag / Khatian reference", type: "text", max: 200 },
      { name: "Source", label: "Source", type: "text", max: 200 },
      { name: "VerificationStatus", label: "Verification status", type: "select", required: true, options: ["Pending", "Verified", "Disputed", "Rejected", "Unable to Verify"], default: "Pending" },
      { name: "DocFileId", label: "Supporting document", type: "file" },
      { name: "Conditions", label: "Conditions", type: "textarea", max: 1000 },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 2000 },
      ACTIVE,
    ],
  },
  "enquiry-possession": {
    title: "Possession History", group: "Land Management", pageKey: "legal-land-enquiry", table: "LegalLandPossession", pk: "PossessionId", parent: "EnquiryId",
    desc: "Who actually occupies the land — separate from recorded ownership.",
    label: "OccupantName + ' · ' + PossessionType", orderBy: "StartDate, PossessionId",
    check: async (pool, values, id) => enquiryOpen(pool, values, id),
    fields: [
      { name: "EnquiryId", label: "Enquiry", type: "ref", ref: "land-enquiry", required: true },
      { name: "OccupantName", label: "Occupant", type: "text", required: true, max: 200 },
      { name: "PossessionType", label: "Possession type", type: "select", required: true, options: ["Owner Occupied", "Tenant Occupied", "Lease Occupied", "Bargadar / Sharecropper",
        "Government Occupation", "Unauthorized Occupation", "Disputed Possession", "Unknown"] },
      { name: "StartDate", label: "Possession from", type: "date" },
      { name: "EndDate", label: "Possession to (blank = still)", type: "date" },
      { name: "Purpose", label: "Occupation purpose", type: "text", max: 200 },
      { name: "DagKhatianRef", label: "Dag / Khatian reference", type: "text", max: 200 },
      { name: "AreaOccupied", label: "Area occupied", type: "decimal" },
      { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", requiredWith: "AreaOccupied" },
      { name: "Source", label: "Source (inspection, statement…)", type: "text", max: 200 },
      { name: "VerificationStatus", label: "Verification status", type: "select", required: true, options: ["Pending", "Verified", "Disputed", "Unable to Verify"], default: "Pending" },
      { name: "DocFileId", label: "Supporting document", type: "file" },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 2000 },
      ACTIVE,
    ],
  },
  // The legal review before Land Conversion; every review is kept and the latest one counts (conversion gate).
  "enquiry-search-review": {
    title: "Legal Review & Risk", group: "Land Management", pageKey: "legal-land-enquiry", table: "LegalLandSearchReview", pk: "ReviewId", parent: "EnquiryId",
    desc: "The legal officer's assessment of the search and recommendation.",
    label: "Recommendation + ' · ' + RiskLevel", orderBy: "ReviewDate DESC, ReviewId DESC",
    check: async (pool, values, id) => enquiryOpen(pool, values, id),
    fields: [
      { name: "EnquiryId", label: "Enquiry", type: "ref", ref: "land-enquiry", required: true },
      ...["OverallSearchStatus|Overall search", "OwnershipChainStatus|Ownership chain", "RecordMatchingStatus|Record matching", "RegistryDeedStatus|Registry deed review",
        "PossessionStatus|Possession review", "DiscrepancyStatus|Discrepancies"].map((x) => {
        const [name, l] = x.split("|");
        return { name, label: l, type: "select", options: ["Not Started", "In Progress", "Satisfactory", "Concerns Found", "Not Applicable"] };
      }),
      { name: "RiskLevel", label: "Legal risk level", type: "select", required: true, options: ["Low", "Medium", "High", "Critical", "Pending Assessment"], default: "Pending Assessment" },
      { name: "Recommendation", label: "Final recommendation", type: "select", required: true,
        options: ["Recommended to Proceed", "Proceed with Conditions", "Hold for Further Investigation", "Not Recommended", "Pending Legal Review"], default: "Pending Legal Review" },
      { name: "Remarks", label: "Legal officer remarks / reason", type: "textarea", required: true, max: 4000 },
      { name: "Conditions", label: "Conditions (when proceeding with conditions)", type: "textarea", max: 2000 },
      { name: "EvidenceFileId", label: "Supporting evidence", type: "file" },
      { name: "ReviewedBy", label: "Reviewer", type: "ref", ref: "user", hidden: true, self: true },
      { name: "ReviewDate", label: "Review date", type: "date", system: true, default: "today" },
      ACTIVE,
    ],
  },
  "enquiry-lr-record": {
    title: "Enquiry LR Record", group: "Land Management", pageKey: "legal-land-enquiry", table: "LegalEnquiryLrRecord", pk: "LrRecordId", parent: "EnquiryId",
    desc: "Land Reforms Khatian / Dag (RoR) of this enquiry land.",
    label: "'LR Kh ' + LrKhatianNo + ' / Dag ' + LrDagNo", orderBy: "LrKhatianNo, LrDagNo",
    unique: [["EnquiryId", "LrKhatianNo", "LrDagNo"], "This LR Khatian and Dag are already on this enquiry"],
    check: async (pool, values, id) => (await enquiryOpen(pool, values, id)) || dagClash(pool, values.MouzaId, [["LR", values.LrDagNo]], { enquiryId: values.EnquiryId }), afterWrite: syncEnquiryPlots, afterDelete: syncEnquiryPlots,
    fields: [
      { name: "EnquiryId", label: "Enquiry", type: "ref", ref: "land-enquiry", required: true },
      { name: "ParcelId", label: "Parcel", type: "ref", ref: "enquiry-parcel", filterBy: "EnquiryId" },
      { name: "MouzaId", label: "Mouza", type: "ref", ref: "mouza" },
      { name: "LrKhatianNo", label: "LR Khatian number", type: "text", required: true, max: 30 },
      { name: "LrDagNo", label: "LR Dag number", type: "text", required: true, max: 30 },
      { name: "JLNo", label: "J.L. number", type: "text", max: 30 },
      { name: "MatchingRsRecordId", label: "Matching RS record (optional)", type: "ref", ref: "enquiry-rs-record", filterBy: "EnquiryId" },
      { name: "PrevRsDagNo", label: "Previous RS Dag (as shown on the LR record)", type: "text", max: 60 },
      { name: "PrevRsKhatianNo", label: "Previous RS Khatian", type: "text", max: 60 },
      { name: "RecordedHolder", label: "Recorded holder", type: "text", max: 200 },
      { name: "GuardianName", label: "Father / husband name", type: "text", max: 200 },
      { name: "LandClass", label: "Land classification", type: "text", max: 100 },
      { name: "RecordYear", label: "Record year / publication", type: "int", min: 1800, maxValue: 2100 },
      { name: "RecordOffice", label: "Record office", type: "text", max: 200 },
      { name: "SourceMethod", label: "Source", type: "select", options: SOURCE_METHODS },
      { name: "SourceRef", label: "Source reference", type: "text", max: 200 },
      { name: "RecordStatus", label: "Record status", type: "select", required: true, options: RECORD_STATUSES, default: "Found" },
      { name: "DocFileId", label: "Record copy", type: "file" },
      { name: "Area", label: "Area", type: "decimal" },
      { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", requiredWith: "Area" },
      { name: "Share", label: "Share", type: "text", max: 30 },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
      ACTIVE,
    ],
  },
  // One land property's RS and LR records and its parties (opened from the property's page).
  "land-rs-record": {
    // The same Mouza + Dag on another land or an open enquiry (any project) is the same land.
    check: async (pool, values) => dagClash(pool, values.MouzaId, [["RS", values.RsDagNo]], { landId: values.LandId, enquiryId: (await pool.request().input("L", values.LandId || 0).query("SELECT EnquiryId FROM dbo.LegalLand WHERE LandId = @L")).recordset[0]?.EnquiryId || 0 }),
    title: "RS Record", group: "Land Management", pageKey: "legal-land-master", table: "LegalLandRsRecord", pk: "RsRecordId", parent: "LandId", review: REVIEW,
    afterWrite: async (pool, _req, row) => {
      await pool.request().input("Id", row.RsRecordId).query(`
        UPDATE r SET RsKhatianId = k.RsKhatianId, RsPlotId = p.RsPlotId,
          RecordedHolder = ISNULL(r.RecordedHolder, k.HolderName), Share = ISNULL(r.Share, k.Share),
          Area = ISNULL(r.Area, p.Area), AreaUnitId = CASE WHEN r.Area IS NULL THEN p.AreaUnitId ELSE r.AreaUnitId END
        FROM dbo.LegalLandRsRecord r
        OUTER APPLY (SELECT TOP 1 * FROM dbo.LegalRsKhatian x WHERE x.MouzaId = r.MouzaId AND x.KhatianNo = r.RsKhatianNo) k
        OUTER APPLY (SELECT TOP 1 * FROM dbo.LegalRsPlot x WHERE x.MouzaId = r.MouzaId AND x.PlotNo = r.RsDagNo) p
        WHERE r.RsRecordId = @Id`);
    },
    desc: "Revisional Survey Khatian / Dag references of this land.",
    label: "'RS Kh ' + RsKhatianNo + ' / Dag ' + RsDagNo", orderBy: "RsKhatianNo, RsDagNo",
    unique: [["LandId", "MouzaId", "RsKhatianNo", "RsDagNo"], "This RS Khatian and Dag are already recorded for this land"],
    fields: [
      { name: "LandId", label: "Land property", type: "ref", ref: "land", required: true },
      { name: "MouzaId", label: "Mouza", type: "ref", ref: "mouza", required: true },
      // Links to the RS registers are not asked for: on save the Khatian / Dag typed below is matched to the register
      // (same mouza) and linked, and an empty holder / area / share is filled from it.
      { name: "RsKhatianId", label: "RS Khatian (register)", type: "ref", ref: "rs-khatian", hidden: true, system: true },
      { name: "RsPlotId", label: "RS plot (register)", type: "ref", ref: "rs-plot", hidden: true, system: true },
      { name: "RsKhatianNo", label: "RS Khatian number", type: "text", required: true, max: 30 },
      { name: "RsDagNo", label: "RS Dag number", type: "text", required: true, max: 30 },
      { name: "RecordedHolder", label: "Recorded holder", type: "text", max: 200 },
      { name: "LandTypeId", label: "Land classification", type: "ref", ref: "land-type" },
      { name: "Area", label: "Area", type: "decimal" },
      { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", requiredWith: "Area" },
      { name: "Share", label: "Share", type: "text", max: 30 },
      { name: "RecordDate", label: "RS record date", type: "date" },
      { name: "CopyTypeId", label: "Copy type", type: "ref", ref: "copy-type" },
      { name: "Source", label: "Record source (office / portal)", type: "text", max: 200 },
      { name: "DocFileId", label: "RS record copy (porcha)", type: "file" },
      VERIFICATION,
      { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
      ACTIVE,
    ],
  },
  "land-lr-record": {
    // The same Mouza + Dag on another land or an open enquiry (any project) is the same land.
    check: async (pool, values) => dagClash(pool, values.MouzaId, [["LR", values.LrDagNo]], { landId: values.LandId, enquiryId: (await pool.request().input("L", values.LandId || 0).query("SELECT EnquiryId FROM dbo.LegalLand WHERE LandId = @L")).recordset[0]?.EnquiryId || 0 }),
    title: "LR Record of Rights", group: "Land Management", pageKey: "legal-land-master", table: "LegalLandLrRecord", pk: "LrRecordId", parent: "LandId", review: REVIEW,
    afterWrite: async (pool, _req, row) => {
      await pool.request().input("Id", row.LrRecordId).query(`
        UPDATE r SET LrRorId = o.LrRorId, RecordedHolder = ISNULL(r.RecordedHolder, o.HolderName), GuardianName = ISNULL(r.GuardianName, o.GuardianName),
          Share = ISNULL(r.Share, o.Share), RorDate = ISNULL(r.RorDate, o.RorDate),
          Area = ISNULL(r.Area, o.Area), AreaUnitId = CASE WHEN r.Area IS NULL THEN o.AreaUnitId ELSE r.AreaUnitId END
        FROM dbo.LegalLandLrRecord r
        OUTER APPLY (SELECT TOP 1 * FROM dbo.LegalLrRor x WHERE x.MouzaId = r.MouzaId AND x.LrKhatianNo = r.LrKhatianNo AND x.LrPlotNo = r.LrDagNo) o
        WHERE r.LrRecordId = @Id`);
    },
    desc: "Land Reforms Khatian / Dag (RoR) references of this land, optionally matched to an RS record.",
    label: "'LR Kh ' + LrKhatianNo + ' / Dag ' + LrDagNo", orderBy: "LrKhatianNo, LrDagNo",
    unique: [["LandId", "MouzaId", "LrKhatianNo", "LrDagNo"], "This LR Khatian and Dag are already recorded for this land"],
    fields: [
      { name: "LandId", label: "Land property", type: "ref", ref: "land", required: true },
      { name: "MouzaId", label: "Mouza", type: "ref", ref: "mouza", required: true },
      // Matched to the LR RoR register on save (like the RS record), not picked.
      { name: "LrRorId", label: "LR RoR (register)", type: "ref", ref: "lr-ror", hidden: true, system: true },
      { name: "LrKhatianNo", label: "LR Khatian number", type: "text", required: true, max: 30 },
      { name: "LrDagNo", label: "LR Dag number", type: "text", required: true, max: 30 },
      // Optional: an LR plot need not carry the RS number, and the two numbers are never assumed equal.
      { name: "MatchingRsRecordId", label: "Matching RS plot (optional)", type: "ref", ref: "land-rs-record", filterBy: "LandId" },
      { name: "RecordedHolder", label: "Recorded holder", type: "text", max: 200 },
      { name: "GuardianName", label: "Father / husband name", type: "text", max: 200 },
      { name: "LandTypeId", label: "Land classification", type: "ref", ref: "land-type" },
      { name: "Area", label: "Area", type: "decimal" },
      { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", requiredWith: "Area" },
      { name: "Share", label: "Share", type: "text", max: 30 },
      { name: "RorDate", label: "RoR date (as on)", type: "date" },
      { name: "CopyTypeId", label: "Copy type", type: "ref", ref: "copy-type" },
      { name: "Source", label: "Record source (office / portal)", type: "text", max: 200 },
      { name: "DocFileId", label: "LR RoR copy", type: "file" },
      VERIFICATION,
      { name: "Remarks", label: "Remarks", type: "textarea", max: 1000 },
      ACTIVE,
    ],
  },
  "land-party": {
    title: "Land Party", group: "Land Management", pageKey: "legal-land-master", table: "LegalLandParty", pk: "LandPartyId", parent: "LandId",
    desc: "Owners, joint owners, heirs, sellers, buyers and signatories of this land, from the Party masters.",
    label: "(SELECT FullName FROM dbo.LegalPerson p WHERE p.PersonId = r.PersonId) + ' (' + LandRole + ')'", orderBy: "LandRole, LandPartyId",
    unique: [["LandId", "PersonId", "LandRole"], "This person is already linked to this land in this role"],
    fields: [
      { name: "LandId", label: "Land property", type: "ref", ref: "land", required: true },
      { name: "PersonId", label: "Party", type: "ref", ref: "person", required: true },
      { name: "LandRole", label: "Role on this land", type: "select", required: true, options: ["Owner", "Joint Owner", "Legal Heir", "Previous Owner", "Seller", "Buyer", "Representative", "Authorized Signatory"], default: "Owner" },
      { name: "RelationshipTypeId", label: "Relationship", type: "ref", ref: "relationship-type" },
      { name: "SharePct", label: "Ownership share (%)", type: "decimal", maxValue: 100 },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
};
