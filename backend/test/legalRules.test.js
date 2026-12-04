// Legal business rules (services/legal/legalRules.js): the gates and decisions the Legal module enforces.
const R = require("../services/legal/legalRules");

describe("pre-registration conversion gate", () => {
  const base = { ParcelCode: "PCL/1", Dag: "418", LandTypeId: 1, ConversionRequired: "No", ConversionStage: "Not Applicable", AssessmentStatus: "Approved" };
  test("Bastu / no conversion, approved → clear", () => {
    expect(R.preRegParcelBlockers(base)).toEqual([]);
  });
  test("classification not recorded → blocked", () => {
    expect(R.preRegParcelBlockers({ ...base, LandTypeId: null })).toEqual(["Dag 418: land classification not recorded"]);
  });
  test.each([[null, "not assessed"], ["Under Assessment", "not assessed"], ["Legal Review Required", "needs legal review"]])("requirement %s → blocked (%s)", (req, word) => {
    expect(R.preRegParcelBlockers({ ...base, ConversionRequired: req })[0]).toBe(`Dag 418: conversion applicability ${word}`);
  });
  test("assessment not approved → blocked", () => {
    expect(R.preRegParcelBlockers({ ...base, AssessmentStatus: "Returned" })[0]).toBe("Dag 418: Legal Officer approval of the conversion assessment is returned");
  });
  test("pre-registration conversion: application or order alone does not clear", () => {
    const p = { ...base, ConversionRequired: "Yes", ConversionStage: "Pre-registration" };
    expect(R.preRegParcelBlockers({ ...p, ConversionStatus: "Application Submitted" })[0]).toMatch(/pending \(Application Submitted\)/);
    expect(R.preRegParcelBlockers({ ...p, ConversionStatus: "Order Received", VerificationStatus: "Not Submitted" })).toHaveLength(1);
    expect(R.preRegParcelBlockers({ ...p, ConversionStatus: "Verified", VerificationStatus: "Verified" })).toEqual([]);
  });
  test("conversion permitted after registration, approved → clear", () => {
    expect(R.preRegParcelBlockers({ ...base, ConversionRequired: "Yes", ConversionStage: "Post-registration" })).toEqual([]);
  });
  test("verdict checks every parcel separately and marks each", () => {
    const v = R.preRegVerdict([{ ...base }, { ...base, Dag: "419", LandTypeId: null }]);
    expect(v.ok).toBe(false);
    expect(v.blockers).toEqual(["Dag 419: land classification not recorded"]);
    expect(v.parcels.map((p) => p.gate)).toEqual(["Clear", "Blocked"]);
  });
  test("no parcel at all → blocked", () => {
    expect(R.preRegVerdict([])).toEqual({ ok: false, parcels: [], blockers: ["No land parcel recorded — add the parcels with their classification"] });
  });
});

describe("Land Records Search gate", () => {
  const fig = { openDiscrepancies: 0, exceptions: 0, seriousOpen: 0, mandatoryOpen: 0 };
  test("Hold / Not Recommended always blocks", () => {
    expect(R.searchGateMessage(fig, { Recommendation: "Not Recommended" })).toMatch(/Not Recommended/);
  });
  test("open discrepancy needs a review that recommends proceeding", () => {
    expect(R.searchGateMessage({ ...fig, openDiscrepancies: 1 }, null)).toMatch(/^1 open discrepancy/);
    expect(R.searchGateMessage({ ...fig, openDiscrepancies: 2, exceptions: 1 }, { Recommendation: "Pending Legal Review" })).toMatch(/2 open discrepancies and 1 search exception/);
    expect(R.searchGateMessage({ ...fig, openDiscrepancies: 1 }, { Recommendation: "Proceed with Conditions" })).toBeNull();
  });
  test("nothing open → no gate", () => {
    expect(R.searchGateMessage(fig, null)).toBeNull();
  });
  test("overall status", () => {
    expect(R.searchOverall({ ...fig, mandatoryOpen: 2 }, null)).toBe("Search in progress");
    expect(R.searchOverall({ ...fig, openDiscrepancies: 1 }, null)).toBe("Further verification required");
    expect(R.searchOverall(fig, { Recommendation: "Recommended to Proceed" })).toBe("Recommended to Proceed");
    expect(R.searchOverall(fig, null)).toBe("Search complete — legal review pending");
  });
  test("figures count only mandatory sources as open; discrepancies by status and severity", () => {
    const f = R.searchFigures({
      sources: [{ Status: "Pending", Mandatory: true, Found: 1, NotFound: 2, NotApplicable: 0, Waiting: 0 }, { Status: "Pending", Mandatory: false, Found: 0, NotFound: 0, NotApplicable: 0, Waiting: 1, ExceptionNote: "x" }],
      discrepancies: [{ InvestigationStatus: "Open", Severity: "High" }, { InvestigationStatus: "Resolved", Severity: "Critical" }],
      maps: [{ MatchStatus: "Requires Legal Review" }],
    });
    expect(f).toMatchObject({ totalSources: 2, mandatoryOpen: 1, found: 1, notFound: 2, waiting: 1, exceptions: 1, openDiscrepancies: 1, seriousOpen: 1, mappingPending: 1 });
  });
  test("observations flag area and holder changes and missing surveys", () => {
    const o = R.searchObservations({
      records: { CS: [{ Area: 10, Unit: "Katha", RecordedHolder: "Gopal" }], RS: [], LR: [{ Area: 5, Unit: "Katha", RecordedHolder: "Bimal" }] },
      alternative: [], possession: [{ PossessionType: "Unauthorized Occupation", OccupantName: "S", EndDate: null }], figures: { exceptions: 0 },
    });
    expect(o).toEqual(expect.arrayContaining([expect.stringMatching(/^Land area differs/), expect.stringMatching(/^Recorded holder changes/), "No RS record entered", expect.stringMatching(/^Current possession concern/)]));
  });
});

describe("verification workspace status", () => {
  test("a rejected mandatory activity keeps it open", () => {
    expect(R.nextWorkspaceStatus("In Progress", 1)).toBe("In Progress");
    expect(R.nextWorkspaceStatus("In Progress", 0)).toBe("Ready for Review");
    expect(R.nextWorkspaceStatus("Returned", 2)).toBe("Returned");
  });
  test.each(["Closed", "On Hold", "Verified", "Rejected"])("%s is left as it is", (st) => {
    expect(R.nextWorkspaceStatus(st, 0)).toBeNull();
  });
});

describe("record mapping differences", () => {
  test("holder, area and classification differences are alerts", () => {
    expect(R.recordDifferences({ RecordedHolder: "Haren", Area: 10, Unit: "Katha", LandClass: "Sali" }, { RecordedHolder: "haren ", Area: 5, Unit: "Katha", LandClass: "Bastu" }))
      .toEqual([{ kind: "Area", from: "10 Katha", to: "5 Katha" }, { kind: "Classification", from: "Sali", to: "Bastu" }]);
  });
  test("missing record → no alerts", () => {
    expect(R.recordDifferences(undefined, { RecordedHolder: "X" })).toEqual([]);
  });
});

describe("parcel area reconciliation", () => {
  test("converts record areas to the parcel unit and flags mismatches", () => {
    const r = R.reconcileParcelAreas({ Area: 10, OfferedArea: 5, DeedArea: 5, SurveyedArea: 4.75, OwnershipArea: 5, F: 720, UnitName: "Katha" }, { CS: 7200, RS: 7200, LR: 3600 });
    expect(r.areas).toMatchObject({ "CS record": 10, "RS record": 10, "LR record": 5, Surveyed: 4.75 });
    expect(r.diffPct).toBe(110.53);
    expect(r.flags).toEqual([expect.stringMatching(/^Areas differ by up to 110.53%/), "Surveyed area is less than the offered area"]);
  });
  test("consistent areas → no flags", () => {
    expect(R.reconcileParcelAreas({ Area: 2, OfferedArea: 2, DeedArea: 2, SurveyedArea: 2, F: 720 }, { CS: null, RS: 1440, LR: null }).flags).toEqual([]);
  });
});
