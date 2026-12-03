"use strict";
// Legal lists — Land records: enquiries, enquiry records, land, RS / LR registers. Moved unchanged from masterConfig.js; assembled there in this order.
const { dagClash, LAND_CLASSES, SOURCE_METHODS, RECORD_STATUSES, ACTIVE, LAND_DOC, LAND_ID, landChild, enquiryOpen, syncEnquiryPlots, person, finYears } = require("./shared");

module.exports = {
  // ── Land records ────────────────────────────────────────────────────────────────────────────────
  mouza: {
    title: "Mouza", group: "Land records", pageKey: "legal-mouza-master", table: "LegalMouza", pk: "MouzaId",
    desc: "The officially recognised revenue village a land parcel sits in.",
    label: "MouzaName + ' (J.L. ' + ISNULL(JLNo, '-') + ')'", orderBy: "District, MouzaName",
    // The deed screens still read the text columns, so they follow the picks.
    derived: [
      { name: "District", from: "DistrictId", column: "DistrictName" },
      { name: "SubDivision", from: "SubDivisionId", column: "SubDivisionName" },
      { name: "Block", from: "BlockId", column: "BlockName" },
      { name: "PoliceStation", from: "PoliceStationId", column: "StationName" },
    ],
    unique: [["MouzaName", "JLNo", "District"], "This Mouza and J.L. number already exist in this district"],
    fields: [
      { name: "MouzaName", label: "Mouza name", type: "text", required: true, max: 150 },
      { name: "JLNo", label: "J.L. number", type: "text", required: true, max: 30 },
      { name: "DistrictId", label: "District", type: "ref", ref: "district", required: true },
      { name: "SubDivisionId", label: "Sub-division", type: "ref", ref: "sub-division", filterBy: "DistrictId" },
      { name: "BlockId", label: "Block", type: "ref", ref: "block", filterBy: "DistrictId" },
      { name: "PoliceStationId", label: "Police station", type: "ref", ref: "police-station", filterBy: "DistrictId" },
      { name: "Pincode", label: "Pincode", type: "text", max: 10, pattern: "^[0-9]{6}$", patternMsg: "Pincode must be 6 digits" },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  "rs-khatian": {
    title: "RS Khatian", group: "Land records", pageKey: "legal-rs-khatian-master", table: "LegalRsKhatian", pk: "RsKhatianId",
    desc: "Revisional Survey Record of Rights (Khatian): the account number of a landholder's records.",
    label: "'Khatian ' + KhatianNo + ISNULL(' - ' + HolderName, '')", orderBy: "MouzaId, KhatianNo",
    unique: [["MouzaId", "KhatianNo"], "This RS Khatian number already exists in this Mouza"],
    // Read-only: the land properties whose RS / LR records use this entry.
    extras: [{ name: "UsedByLands", label: "Used by land", sql: "(SELECT STRING_AGG(l.LandCode, ', ') FROM (SELECT DISTINCT x.LandId FROM dbo.LegalLandRsRecord x WHERE x.RsKhatianId = t.RsKhatianId AND x.IsActive = 1) u JOIN dbo.LegalLand l ON l.LandId = u.LandId)" }],
    fields: [
      { name: "MouzaId", label: "Mouza", type: "ref", ref: "mouza", required: true },
      { name: "KhatianNo", label: "RS Khatian number", type: "text", required: true, max: 30 },
      { name: "HolderName", label: "Recorded holder", type: "text", required: true, max: 200 },
      { name: "GuardianName", label: "Father / husband name", type: "text", max: 200 },
      { name: "HolderAddress", label: "Holder address", type: "textarea", max: 500 },
      { name: "Share", label: "Share (e.g. 1/2, 0.25)", type: "text", max: 30 },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  "rs-plot": {
    title: "RS Plot", group: "Land records", pageKey: "legal-rs-plot-master", table: "LegalRsPlot", pk: "RsPlotId",
    desc: "Revisional Survey plot (Dag) numbers, with their Khatian, land class, area and project.",
    label: "'RS Dag ' + PlotNo", orderBy: "MouzaId, PlotNo",
    unique: [["MouzaId", "PlotNo"], "This RS plot number already exists in this Mouza"],
    // Read-only: the land properties whose RS / LR records use this entry.
    extras: [{ name: "UsedByLands", label: "Used by land", sql: "(SELECT STRING_AGG(l.LandCode, ', ') FROM (SELECT DISTINCT x.LandId FROM dbo.LegalLandRsRecord x WHERE x.RsPlotId = t.RsPlotId AND x.IsActive = 1) u JOIN dbo.LegalLand l ON l.LandId = u.LandId)" }],
    fields: [
      { name: "MouzaId", label: "Mouza", type: "ref", ref: "mouza", required: true },
      { name: "PlotNo", label: "RS plot (Dag) number", type: "text", required: true, max: 30 },
      { name: "RsKhatianId", label: "RS Khatian", type: "ref", ref: "rs-khatian", filterBy: "MouzaId" },
      { name: "LandClass", label: "Land class", type: "select", options: LAND_CLASSES },
      { name: "Area", label: "Area", type: "decimal" },
      { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", requiredWith: "Area" },
      { name: "ProjectId", label: "Project", type: "ref", ref: "project" },
      { name: "ParcelStatus", label: "Parcel status", type: "select", options: ["Identified", "Under Negotiation", "Agreement Done", "Registered", "Mutated", "Dropped"], default: "Identified" },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  "lr-ror": {
    title: "LR Record of Rights", group: "Land records", pageKey: "legal-lr-ror-master", table: "LegalLrRor", pk: "LrRorId",
    desc: "Land Reforms Record of Rights (Parcha): the official record of the holder and the parcel.",
    label: "'LR Khatian ' + LrKhatianNo + ' / Dag ' + LrPlotNo", orderBy: "MouzaId, LrKhatianNo, LrPlotNo",
    unique: [["MouzaId", "LrKhatianNo", "LrPlotNo"], "This LR Khatian and plot are already recorded in this Mouza"],
    // Read-only: the land properties whose RS / LR records use this entry.
    extras: [{ name: "UsedByLands", label: "Used by land", sql: "(SELECT STRING_AGG(l.LandCode, ', ') FROM (SELECT DISTINCT x.LandId FROM dbo.LegalLandLrRecord x WHERE x.LrRorId = t.LrRorId AND x.IsActive = 1) u JOIN dbo.LegalLand l ON l.LandId = u.LandId)" }],
    fields: [
      { name: "MouzaId", label: "Mouza", type: "ref", ref: "mouza", required: true },
      { name: "LrKhatianNo", label: "LR Khatian number", type: "text", required: true, max: 30 },
      { name: "LrPlotNo", label: "LR plot (Dag) number", type: "text", required: true, max: 30 },
      { name: "RsPlotId", label: "Matching RS plot", type: "ref", ref: "rs-plot", filterBy: "MouzaId", fill: { LandClass: "LandClass", Area: "Area", AreaUnitId: "AreaUnitId" } },
      { name: "HolderName", label: "Recorded holder", type: "text", required: true, max: 200 },
      { name: "GuardianName", label: "Father / husband name", type: "text", max: 200 },
      { name: "LandClass", label: "Land class", type: "select", options: LAND_CLASSES },
      { name: "Area", label: "Area", type: "decimal" },
      { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", requiredWith: "Area" },
      { name: "Share", label: "Share", type: "text", max: 30 },
      { name: "RorDate", label: "RoR date (as on)", type: "date" },
      { name: "CopyType", label: "Copy type", type: "select", options: ["Certified Copy", "Online / Digital", "Photocopy", "Not Obtained"] },
      { name: "Source", label: "Record source (office / portal)", type: "text", max: 200 },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  "area-unit": {
    title: "Area Unit", group: "Land records", pageKey: "legal-area-unit-master", table: "LegalAreaUnit", pk: "AreaUnitId",
    desc: "Land area units and their conversion to square feet, for consistent area reporting.",
    label: "UnitName", orderBy: "SqFtFactor",
    unique: [["UnitCode"], "This unit code already exists"],
    fields: [
      { name: "UnitCode", label: "Unit code", type: "text", required: true, max: 20, upper: true },
      { name: "UnitName", label: "Unit name", type: "text", required: true, max: 60 },
      { name: "SqFtFactor", label: "Square feet in one unit", type: "decimal", required: true, min: 0.000001 },
      { name: "DecimalPlaces", label: "Decimal places", type: "int", min: 0, max: 6, default: 4 },
      ACTIVE,
    ],
  },

  "land-type": {
    title: "Land Type", group: "Land records", pageKey: "legal-land-type-master", table: "LegalLandType", pk: "LandTypeId",
    desc: "Land classification master (Bastu, Shali, Doba, Danga, Pukur…): whether a conversion assessment is needed and the default requirement — suggestions only; the Legal Officer decides each parcel.",
    label: "LandTypeName", orderBy: "LandTypeName",
    unique: [["LandTypeCode"], "This land type code already exists"],
    fields: [
      { name: "LandTypeCode", label: "Land type code", type: "text", required: true, max: 20, upper: true },
      { name: "LandTypeName", label: "Land type", type: "text", required: true, max: 100 },
      { name: "ConversionNeeded", label: "Needs conversion before building", type: "bit", default: false },
      // Pre-registration classification assessment (configurable — the Legal Officer still decides each parcel).
      { name: "ConversionAssessmentRequired", label: "Conversion assessment required", type: "bit", default: true },
      { name: "DefaultConversionRequirement", label: "Default conversion requirement", type: "select", required: true,
        options: ["Not required", "Assess case by case", "Usually required before registration", "Usually permitted after registration"], default: "Assess case by case" },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 500 },
      { name: "Description", label: "Description", type: "textarea", max: 500 },
      ACTIVE,
    ],
  },
  land: {
    title: "Land Property", group: "Land Management", pageKey: "legal-land-master", table: "LegalLand", pk: "LandId",
    desc: "The central company record of a land property: identifiers, area, boundaries, possession, and all historical records.",
    label: "LandCode + ' - ' + LandName", orderBy: "LandCode",
    unique: [["LandCode"], "This Land ID already exists"],
    noDelete: true,
    extras: [
      { name: "CurrentOwners", label: "Current owner(s)", sql: "(SELECT STRING_AGG(ISNULL(o.OwnerName, p.FullName), ', ') FROM dbo.LegalOwnershipRecord o LEFT JOIN dbo.LegalPerson p ON p.PersonId = o.PersonId WHERE o.LandId = t.LandId AND o.IsActive = 1 AND o.ValidTo IS NULL)" },
      // The user who raised the enquiry this land came from (New Acquisition land only), with a WhatsApp link.
      { name: "EnquiryBy", label: "Entry by", sql: "(SELECT u.name FROM dbo.LegalLandEnquiry e JOIN dbo.users u ON u.id = e.CreatedBy WHERE e.EnquiryId = t.EnquiryId)",
        whatsapp: "(SELECT u.WhatsAppNo FROM dbo.LegalLandEnquiry e JOIN dbo.users u ON u.id = e.CreatedBy WHERE e.EnquiryId = t.EnquiryId)",
        userId: "(SELECT e.CreatedBy FROM dbo.LegalLandEnquiry e WHERE e.EnquiryId = t.EnquiryId)" },
      // A registered land opens for editing while an approved amendment is open (migration 702).
      { name: "AmendmentOpen", label: "Amendment open", hidden: true, sql: "(SELECT COUNT(*) FROM dbo.LegalLandAmendment a WHERE a.LandId = t.LandId AND a.Status = N'Open')" },
    ],
    // The same Mouza and Dag number twice is almost always the same land entered twice.
    // The same Mouza and Dag is the same land — in any project, as a land or an open enquiry.
    check: async (pool, values, id) => dagClash(pool, values.MouzaId, [["RS", values.RsDagNo], ["LR", values.LrDagNo]], { landId: id || 0, enquiryId: values.EnquiryId || 0 }),
    fields: [
      { name: "LandCode", label: "Land ID", type: "text", max: 30, auto: "LND" },
      { name: "LandName", label: "Land title / name", type: "text", required: true, max: 200 },
      { name: "EntryType", label: "Entry type", type: "select", required: true, options: ["New Acquisition", "Existing / Backlog"], default: "New Acquisition" },
      { name: "DistrictId", label: "District", type: "ref", ref: "district", required: true },
      { name: "SubDivisionId", label: "Sub-division", type: "ref", ref: "sub-division", filterBy: "DistrictId" },
      { name: "BlockId", label: "Block", type: "ref", ref: "block", filterBy: "DistrictId" },
      { name: "VillageId", label: "Village", type: "ref", ref: "village", filterBy: "DistrictId", fill: { PoliceStationId: "PoliceStationId", MunicipalityId: "MunicipalityId", MouzaId: "MouzaId", BlockId: "BlockId" } },
      { name: "MouzaId", label: "Mouza", type: "ref", ref: "mouza", required: true, filterBy: "DistrictId", blankOk: true },
      { name: "PoliceStationId", label: "Police station", type: "ref", ref: "police-station", filterBy: "DistrictId" },
      { name: "MunicipalityId", label: "Municipality / local body", type: "ref", ref: "municipality", filterBy: "DistrictId" },
      { name: "RsDagNo", label: "RS Dag / Plot number", type: "text", max: 60 },
      { name: "LrDagNo", label: "LR Dag / Plot number", type: "text", max: 60 },
      { name: "RsKhatianNo", label: "RS Khatian number", type: "text", max: 60 },
      { name: "LrKhatianNo", label: "LR Khatian number", type: "text", max: 60 },
      { name: "Area", label: "Total land area", type: "decimal", required: true, min: 0.000001 },
      { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", required: true },
      { name: "LandTypeId", label: "Land classification", type: "ref", ref: "land-type" },
      { name: "LocationTypeId", label: "Location type", type: "ref", ref: "location-type" },
      // Project: not in this form — only approved land is mapped, on Land & Projects (PUT /api/legal/land/:id/project).
      { name: "LandStatus", label: "Land status", type: "select", required: true, options: ["Owned", "Active", "Identified", "Under Negotiation", "Agreement Done", "Registered", "Mutated", "In Dispute", "On Hold", "Disposed / Transferred", "Inactive"], default: "Owned" },
      { name: "PossessionStatus", label: "Possession status", type: "select", options: ["In Possession", "Partly in Possession", "Not in Possession", "Disputed", "Unknown"], default: "In Possession" },
      { name: "VerificationStatus", label: "Verification status", type: "select", system: true, options: ["Draft", "Verified", "Rejected"], default: "Draft" },
      { name: "L1Status", label: "Approval status", type: "select", system: true, options: ["Pending", "Approved", "Returned"], default: "Pending" },
      { name: "L2Status", label: "Final approval status", type: "select", system: true, options: ["Pending", "Approved", "Returned", "Rejected"], default: "Pending" },
      { name: "AcquisitionType", label: "Acquisition type", type: "select", options: ["Purchase", "Gift", "Inheritance", "Transfer", "Other"], default: "Purchase" },
      // When it was acquired (history) — the date it was entered here is kept separately (Created).
      { name: "AcquisitionDate", label: "Acquisition date (if known)", type: "date" },
      { name: "AcquisitionDateApprox", label: "Acquisition date is approximate", type: "bit", default: false },
      { name: "ChecklistTemplateId", label: "Document checklist", type: "ref", ref: "checklist-template" },
      { name: "LocationAddress", label: "Land location (full address)", type: "textarea", max: 1000 },
      { name: "NorthBoundary", label: "North boundary", type: "text", max: 300 },
      { name: "SouthBoundary", label: "South boundary", type: "text", max: 300 },
      { name: "EastBoundary", label: "East boundary", type: "text", max: 300 },
      { name: "WestBoundary", label: "West boundary", type: "text", max: 300 },
      { name: "GpsLatitude", label: "GPS latitude", type: "decimal", signed: true, min: -90, maxValue: 90 },
      { name: "GpsLongitude", label: "GPS longitude", type: "decimal", signed: true, min: -180, maxValue: 180 },
      { name: "MapFileId", label: "Land map", type: "file" },
      ...LAND_DOC,
      { name: "Remarks", label: "Internal remarks", type: "textarea", max: 1000 },
      ACTIVE,
    ],
    afterWrite: async (pool, req, row, before) => {
      // The land is the record once an enquiry is converted: keep the enquiry's location (district, mouza, GPS)
      // showing what the land now says, so the two lists never disagree.
      if (row.EnquiryId) {
        await pool.request().input("Enq", row.EnquiryId).input("D", row.DistrictId).input("M", row.MouzaId)
          .input("Lat", row.GpsLatitude).input("Lng", row.GpsLongitude)
          .query("UPDATE dbo.LegalLandEnquiry SET DistrictId = @D, MouzaId = @M, GpsLatitude = @Lat, GpsLongitude = @Lng WHERE EnquiryId = @Enq");
      }
      if (!before) {
        await pool.request().input("Id", row.LandId).query(`
          UPDATE dbo.LegalLand
          SET VerificationStatus = N'Draft',
              L1Status = N'Pending',
              L2Status = N'Pending',
              WorkflowStatus = N'Draft (Verification Pending)'
          WHERE LandId = @Id
        `);
      } else {
        const coreCols = ["LandName", "DistrictId", "MouzaId", "Area", "AreaUnitId", "RsDagNo", "LrDagNo", "RsKhatianNo", "LrKhatianNo", "LocationAddress", "AcquisitionDate", "NorthBoundary", "SouthBoundary", "EastBoundary", "WestBoundary"];
        const modifiedCore = coreCols.some((k) => String(before[k] ?? "") !== String(row[k] ?? ""));
        if (modifiedCore) {
          await pool.request().input("Id", row.LandId).query(`
            UPDATE dbo.LegalLand
            SET VerificationStatus = N'Draft',
                L1Status = N'Pending',
                L2Status = N'Pending',
                WorkflowStatus = N'Draft (Re-Verification Required)'
            WHERE LandId = @Id AND ISNULL(WorkflowStatus, N'') NOT IN (N'Deed Process', N'Deed Completed', N'Deed Registration', N'Registered')
          `);
        }
      }
    },
  },
  "land-photo": landChild("Land Photo", "LegalLandPhoto", "PhotoId", "Photographs of the land property — as many as needed.", {
    label: "r.Caption", orderBy: "TakenOn, PhotoId",
    fields: [
      LAND_ID,
      { name: "Caption", label: "Caption", type: "text", required: true, max: 200 },
      { name: "PhotoFileId", label: "Photo", type: "file", required: true },
      { name: "TakenOn", label: "Taken on", type: "date" },
      { name: "Remarks", label: "Remarks", type: "textarea", max: 500 },
      ACTIVE,
    ],
  }),
  "land-enquiry": {
    title: "Land Enquiry", group: "Land Management", pageKey: "legal-land-enquiry", table: "LegalLandEnquiry", pk: "EnquiryId",
    // The entry user must have a WhatsApp number, so others can reach them about this enquiry.
    needsWhatsApp: true,
    desc: "A new land opportunity, before the full property record. Convert it to create the Land ID.",
    label: "EnquiryNo + ' - ' + LandLocation", orderBy: "EnquiryDate DESC, EnquiryId DESC",
    unique: [["EnquiryNo"], "This enquiry number already exists"],
    noDelete: true, superAdminDelete: true,
    extras: [
      { name: "LandCode", label: "Land conversion", sql: "(SELECT l.LandCode FROM dbo.LegalLand l WHERE l.LandId = t.LandId)" },
      // Earlier rejected enquiries for the same plot (Mouza + RS or LR Dag), in any project.
      { name: "RejectedBefore", label: "Rejected before", hidden: true, sql: "(SELECT STRING_AGG(r.EnquiryNo, N', ') FROM dbo.LegalLandEnquiry r WHERE r.EnquiryId <> t.EnquiryId AND r.EnquiryStatus = N'Rejected' AND r.MouzaId = t.MouzaId AND ((t.RsDagNo IS NOT NULL AND r.RsDagNo = t.RsDagNo) OR (t.LrDagNo IS NOT NULL AND r.LrDagNo = t.LrDagNo)))" },
      // Deed Registry Search: offices still open (the enquiry's actions open once every office's search is complete).
      { name: "OfficesPending", label: "Deed search offices open", sql: "(SELECT COUNT(*) FROM dbo.LegalEnquiryOfficeSearch x WHERE x.EnquiryId = t.EnquiryId AND x.Status = N'Pending' AND x.Mandatory = 1)" },
      { name: "OfficesTotal", label: "Deed search offices", sql: "(SELECT COUNT(*) FROM dbo.LegalEnquiryOfficeSearch x WHERE x.EnquiryId = t.EnquiryId)" },
      // Office types that apply to the enquiry's state: 0 means the setup is missing; more means its timelines just need creating.
      { name: "OfficeTypesForState", label: "Office types for the state", hidden: true, sql: "(SELECT COUNT(*) FROM dbo.LegalRegistrationOfficeType ot LEFT JOIN dbo.LegalDistrict dd ON dd.DistrictId = t.DistrictId WHERE ot.IsActive = 1 AND ot.OnEnquiry = 1 AND (ot.StateName IS NULL OR ot.StateName = dd.State))" },
      { name: "OfficesOverdue", label: "Deed search offices overdue", sql: "(SELECT COUNT(*) FROM dbo.LegalEnquiryOfficeSearch x WHERE x.EnquiryId = t.EnquiryId AND t.EnquiryStatus <> N'Rejected' AND x.Status = N'Pending' AND x.DueDate < CAST(GETDATE() AS DATE))" },
      // Who raised the enquiry, with a WhatsApp link so anyone can talk to them about it.
      { name: "EnquiryBy", label: "Entry by", after: "EnquiryNo", sql: "(SELECT u.name FROM dbo.users u WHERE u.id = t.CreatedBy)",
        whatsapp: "(SELECT u.WhatsAppNo FROM dbo.users u WHERE u.id = t.CreatedBy)", userId: "t.CreatedBy" },
    ],
    // Deed Registry Search timelines start here: one per office type (ADSR, DSR, RA Calcutta, BLRO), due = enquiry date
    // + that office's time limit.
    afterWrite: async (pool, req, row, before) => {
      await require("../enquirySearch").ensureOfficeTimelines(pool, row.EnquiryId);
      // Every enquiry has at least one parcel (spec 3.2A): the first is built from the enquiry's own references.
      await pool.request().input("E", row.EnquiryId).input("U", req?.user?.userId ?? null).query(`
        IF OBJECT_ID('dbo.LegalLandParcel', 'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dbo.LegalLandParcel WHERE EnquiryId = @E)
          INSERT INTO dbo.LegalLandParcel (ParcelCode, EnquiryId, DistrictId, MouzaId, JLNo, RsDagNo, LrDagNo, RsKhatianNo, LrKhatianNo, Area, AreaUnitId, OfferedArea, DeedArea, OfferedOwner, Source, CreatedBy)
          SELECT LEFT(N'PCL/' + e.EnquiryNo + N'/1', 40), e.EnquiryId, e.DistrictId, e.MouzaId, e.JLNo, LEFT(e.RsDagNo, 100), LEFT(e.LrDagNo, 100), LEFT(e.RsKhatianNo, 100), LEFT(e.LrKhatianNo, 100),
            e.ApproxArea, e.AreaUnitId, e.ApproxArea, e.DeedArea, LEFT(e.ContactPerson, 300), N'From the enquiry', @U
          FROM dbo.LegalLandEnquiry e WHERE e.EnquiryId = @E AND e.EnquiryNo IS NOT NULL`);
      // A new enquiry: the legal team (verifiers) hears of it.
      if (!before) await require("../../../services/legalNotify").notify(pool, { roles: ["Verifier"], except: req?.user?.userId, type: "legal_enquiry_new",
        title: `New land enquiry: ${row.EnquiryNo ?? ""}`, body: `${row.LandLocation ?? ""} — deed registry search starts now.`.slice(0, 300), refId: row.EnquiryId, refType: "legal_enquiry" });
    },
    // The same plot raised twice (in any project): blocked while the other is a land or an open enquiry. A rejected
    // enquiry for the plot does not block a new one; it shows as "Rejected before" on the list.
    check: async (pool, values, id) => dagClash(pool, values.MouzaId, [["RS", values.RsDagNo], ["LR", values.LrDagNo]], { enquiryId: id || 0 }),
    guard: async (pool, id, values) => {
      const r = await pool.request().input("Id", id).query("SELECT EnquiryStatus, (SELECT LandCode FROM dbo.LegalLand l WHERE l.LandId = e.LandId) AS LandCode FROM dbo.LegalLandEnquiry e WHERE EnquiryId = @Id");
      const row = r.recordset[0];
      if (row?.EnquiryStatus === "Converted to Land Record") return `This enquiry is already converted to ${row.LandCode || "a land record"}; update the land property instead`;
      if (values.EnquiryStatus === "Converted to Land Record") return "Use Land Conversion to convert an enquiry";
      return null;
    },
    fields: [
      // Picked first: every enquiry belongs to a project (Land Enquiries is opened per project).
      { name: "ProjectId", label: "Project", type: "ref", ref: "project", required: true },
      { name: "EnquiryNo", label: "Enquiry number", type: "text", max: 30, auto: "ENQ" },
      // Recorded as the save date by itself (not in the form).
      { name: "EnquiryDate", label: "Enquiry date", type: "date", system: true, default: "today" },
      // April–March, picked by the user (back years allowed). Land Conversion numbers the Land ID with it: <district code>/<no>/<financial year>.
      { name: "FinYear", label: "Financial year", type: "select", required: true,
        // Current year first, then back years (old enquiries are entered late). Worked out on each request.
        get options() { return finYears(); }, get default() { return finYears()[0]; } },
      { name: "EnquirySourceId", label: "Enquiry source", type: "ref", ref: "enquiry-source", required: true },
      { name: "LandLocation", label: "Land location", type: "text", required: true, max: 300 },
      { name: "DistrictId", label: "District", type: "ref", ref: "district", required: true },
      { name: "MouzaId", label: "Mouza", type: "ref", ref: "mouza", required: true, filterBy: "DistrictId", blankOk: true, fill: { JLNo: "JLNo" } },
      { name: "JLNo", label: "J.L. number", type: "text", max: 30 },
      // Plot references, typed in the form (several comma-separated). Adding RS / LR records under the enquiry keeps
      // them in step with those records. Shown in the list, used by search and by the same-plot check.
      { name: "RsDagNo", label: "RS Dag / Plot number", type: "text", max: 400 },
      { name: "LrDagNo", label: "LR Dag / Plot number", type: "text", max: 400 },
      { name: "RsKhatianNo", label: "RS Khatian number", type: "text", max: 400 },
      { name: "LrKhatianNo", label: "LR Khatian number", type: "text", max: 400 },
      { name: "GpsLatitude", label: "GPS latitude", type: "decimal", signed: true, min: -90, maxValue: 90 },
      { name: "GpsLongitude", label: "GPS longitude", type: "decimal", signed: true, min: -180, maxValue: 180 },
      { name: "ApproxArea", label: "Total area", type: "decimal" },
      { name: "DeedArea", label: "Deed area", type: "decimal" },
      { name: "AreaUnitId", label: "Area unit", type: "ref", ref: "area-unit", requiredWith: "ApproxArea" },
      { name: "ContactPerson", label: "Seller / contact person", type: "text", max: 200 },
      { name: "ContactNumber", label: "Contact number", type: "text", max: 15, pattern: "^[+]?[0-9 -]{8,15}$", patternMsg: "Enter a valid phone number" },
      { name: "ExpectedPrice", label: "Price (₹)", type: "decimal" },
      // Always the user who raises the enquiry (set on save, not picked); shown as "Enquiry by" with their WhatsApp.
      { name: "AssignedUserId", label: "Assigned employee", type: "ref", ref: "user", hidden: true, self: true },
      // "Converted to Land Record" is set only by Convert to land (and such an enquiry is read-only), so it is not offered here.
      { name: "EnquiryStatus", label: "Enquiry status", type: "select", required: true, options: ["New", "Under Review", "Interested", "Rejected", "On Hold"], default: "New" },
      // Spec 3.2C: when to act next, and why it was last put on hold / rejected (set by Hold / Reject with the reason).
      { name: "NextActionDate", label: "Next action date", type: "date" },
      { name: "StatusReason", label: "Hold / rejection reason", type: "text", max: 500, system: true },
      { name: "InitialDocFileId", label: "Initial document", type: "file" },
      { name: "InitialNotes", label: "Initial notes", type: "textarea", max: 2000 },
      ACTIVE,
    ],
  },
  // An enquiry's RS and LR records (several Dags per enquiry). Saving one refreshes the enquiry's Dag / Khatian summary;
  // Land Conversion copies them to the land's RS / LR records.
  "enquiry-rs-record": {
    title: "Enquiry RS Record", group: "Land Management", pageKey: "legal-land-enquiry", table: "LegalEnquiryRsRecord", pk: "RsRecordId", parent: "EnquiryId",
    desc: "Revisional Survey Khatian / Dag of this enquiry land.",
    label: "'RS Kh ' + RsKhatianNo + ' / Dag ' + RsDagNo", orderBy: "RsKhatianNo, RsDagNo",
    unique: [["EnquiryId", "RsKhatianNo", "RsDagNo"], "This RS Khatian and Dag are already on this enquiry"],
    check: async (pool, values, id) => (await enquiryOpen(pool, values, id)) || dagClash(pool, values.MouzaId, [["RS", values.RsDagNo]], { enquiryId: values.EnquiryId }), afterWrite: syncEnquiryPlots, afterDelete: syncEnquiryPlots,
    fields: [
      { name: "EnquiryId", label: "Enquiry", type: "ref", ref: "land-enquiry", required: true },
      { name: "ParcelId", label: "Parcel", type: "ref", ref: "enquiry-parcel", filterBy: "EnquiryId" },
      { name: "MouzaId", label: "Mouza", type: "ref", ref: "mouza" },
      { name: "RsKhatianNo", label: "RS Khatian number", type: "text", required: true, max: 30 },
      { name: "RsDagNo", label: "RS Dag number", type: "text", required: true, max: 30 },
      { name: "JLNo", label: "J.L. number", type: "text", max: 30 },
      { name: "PrevCsDagNo", label: "Previous CS Dag (as shown on the RS record)", type: "text", max: 60 },
      { name: "PrevCsKhatianNo", label: "Previous CS Khatian", type: "text", max: 60 },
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
  // CS (Cadastral Survey) records of the enquiry land — the oldest survey.
  "enquiry-cs-record": {
    title: "Enquiry CS Record", group: "Land Management", pageKey: "legal-land-enquiry", table: "LegalEnquiryCsRecord", pk: "CsRecordId", parent: "EnquiryId",
    desc: "Cadastral Survey Khatian / Dag of this enquiry land.",
    label: "'CS Kh ' + CsKhatianNo + ' / Dag ' + CsDagNo", orderBy: "CsKhatianNo, CsDagNo",
    unique: [["EnquiryId", "CsKhatianNo", "CsDagNo"], "This CS Khatian and Dag are already on this enquiry"],
    check: async (pool, values, id) => enquiryOpen(pool, values, id),
    fields: [
      { name: "EnquiryId", label: "Enquiry", type: "ref", ref: "land-enquiry", required: true },
      { name: "ParcelId", label: "Parcel", type: "ref", ref: "enquiry-parcel", filterBy: "EnquiryId" },
      { name: "MouzaId", label: "Mouza", type: "ref", ref: "mouza" },
      { name: "CsKhatianNo", label: "CS Khatian number", type: "text", required: true, max: 30 },
      { name: "CsDagNo", label: "CS Dag number", type: "text", required: true, max: 30 },
      { name: "JLNo", label: "J.L. number", type: "text", max: 30 },
      { name: "RecordedHolder", label: "Recorded holder / raiyat", type: "text", max: 200 },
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
};
