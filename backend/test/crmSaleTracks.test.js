process.env.NODE_ENV = "test";

// Which steps each kind of sale has: parking-only, plot, ready / completed project, under construction, no type set.
const mockDb = { gate: {}, agreement: "Executed", inserts: [] };
const mockPool = {
  request() {
    const r = {
      input() { return r; },
      async query(q) {
        if (/AS ProjectType, proj\.status AS ProjectStatus/.test(q)) return { recordset: [mockDb.gate] };
        if (/INSERT INTO dbo\.CrmSalesDeed /.test(q)) { mockDb.inserts.push(q); return { recordset: [{ Id: 9 }] }; }
        if (/SELECT b\.FinancingType/.test(q)) return { recordset: [{ FinancingType: "SelfFunded" }] };
        if (/FROM dbo\.CrmHandover/.test(q)) return { recordset: [{ Status: "Completed" }] };
        if (/FROM dbo\.CrmAgreement/.test(q)) return { recordset: [{ Id: 1, Status: mockDb.agreement }] };
        if (/SELECT BookingNo, AssignedTo/.test(q)) return { recordset: [{ BookingNo: "BKG-1", AssignedTo: null }] };
        return { recordset: [], rowsAffected: [0] };
      },
    };
    return r;
  },
};
jest.mock("../db", () => ({ sql: require("mssql"), getPool: () => mockPool }));
jest.mock("../redis", () => new Proxy({}, { get: () => async () => null }));
jest.mock("../socket", () => ({ getIo: () => null }));
const mockSent = [];
jest.mock("../services/messageProviders", () => ({ PROVIDER_CHANNEL: { SMS: "sms", WhatsApp: "wa", Email: "email" }, send: async (channel, m) => { mockSent.push({ channel, ...m }); return { ok: true }; } }));
jest.mock("../services/docNumber", () => ({ getNextDocNumber: async () => "DEED-1" }));

const { getProjectSaleGate, maybeAutoCreateSalesDeed } = require("../services/crmWorkflowGuards");

const parking = { ProjectType: "UnderConstruction", IsParkingOnly: 1, IsPlotBooking: 0 };
const plot = { ProjectType: "UnderConstruction", IsParkingOnly: 0, IsPlotBooking: 1 };
const ready = { ProjectType: "ReadyToMove", IsParkingOnly: 0, IsPlotBooking: 0 };
const building = { ProjectType: "UnderConstruction", IsParkingOnly: 0, IsPlotBooking: 0 };
const noType = { ProjectType: null, IsParkingOnly: 0, IsPlotBooking: 0 };

beforeEach(() => { mockDb.inserts.length = 0; mockDb.agreement = "Executed"; });

test.each([
  // name, gate, skips registration, skips possession check and notice, has mutation
  ["parking-only", parking, true, true, false], ["plot", plot, false, true, true], ["ready project", ready, false, true, true],
  ["under construction", building, false, false, true], ["no project type", noType, false, false, true],
])("%s: its legal steps", async (_n, gate, skipsAfsVisit1, skipsPossessionPreparation, requiresMutation) => {
  mockDb.gate = gate;
  expect(await getProjectSaleGate(mockPool, 5)).toMatchObject({ skipsAfsVisit1, skipsPossessionPreparation, requiresMutation });
});

describe("the sale deed made when a handover completes", () => {
  const made = async (gate, agreement) => {
    mockDb.gate = gate; mockDb.agreement = agreement;
    await maybeAutoCreateSalesDeed(mockPool, 5, 7);
    return mockDb.inserts.length;
  };
  test("never for parking-only, even with a registered agreement", async () => expect(await made(parking, "Registered")).toBe(0));
  test.each([["plot", plot], ["ready unit", ready]])("a %s needs its agreement registered", async (_n, gate) => {
    expect(await made(gate, "Executed")).toBe(0);
    expect(await made(gate, "Registered")).toBe(1);
  });
  test("a building unit still needs it registered", async () => expect(await made(building, "Executed")).toBe(0));
  test("a registered building unit gets one", async () => expect(await made(building, "Registered")).toBe(1));
});

describe("starting an agreement: what the booking must be linked to", () => {
  const { validateAgreementPreparationPrerequisites } = require("../services/crmWorkflowGuards");
  const errorsFor = async (booking) => {
    const pool = { request() { const r = { input: () => r, query: async (q) => ({ recordset: /FROM dbo\.CrmBooking b\s+JOIN dbo\.CrmApplication/.test(q) ? [booking] : [] }) }; return r; } };
    return (await validateAgreementPreparationPrerequisites(pool, 1)).errors.join(" ");
  };
  const approved = { Id: 1, IsActive: true, Status: "Approved", UnitId: null, IsParkingOnly: 0, IsPlotBooking: 0 };
  test("a plot sale needs no unit", async () => expect(await errorsFor({ ...approved, IsPlotBooking: 1 })).not.toMatch(/Unit Master/));
  test("nor does parking-only", async () => expect(await errorsFor({ ...approved, IsParkingOnly: 1 })).not.toMatch(/Unit Master/));
  test("any other sale does", async () => expect(await errorsFor(approved)).toMatch(/Unit Master/));
});

// These tables have a Status and no IsActive column: filtering on it fails every time the query runs.
test("no query filters on an IsActive column its table does not have", () => {
  const fs = require("fs"), path = require("path");
  const bad = /dbo\.(CrmApplicationPlot|CrmApplicationUnit|CrmBookingPlot|CrmBookingUnit|CrmAgreement|CrmSalesDeed|CrmHandover|CrmNoc|CrmInventoryHold)\s+WHERE\s+[^`"()]*(?<![.\w])IsActive\b/;
  const hits = ["routes", "services"].flatMap((d) => fs.readdirSync(path.join(__dirname, "..", d)).filter((f) => /^crm.*\.js$/.test(f))
    .filter((f) => bad.test(fs.readFileSync(path.join(__dirname, "..", d, f), "utf8"))));
  expect(hits).toEqual([]);
});

describe("booking confirmed message names what was bought", () => {
  const { triggerBookingConfirmed } = require("../services/communicationTriggers");
  const textFor = async (row) => {
    mockSent.length = 0;
    const base = { BookingNo: "BKG-1", ApplicantName: "A", Mobile: "9", Email: "a@example.invalid", ProjectName: "P", IsParkingOnly: false, IsPlotBooking: 0 };
    const pool = { request() { const r = { input: () => r, query: async (q) => ({ recordset: /FROM dbo\.CrmBooking b/.test(q) ? [{ ...base, ...row }] : [] }) }; return r; } };
    await triggerBookingConfirmed(pool, 1);
    expect(mockSent.map((m) => m.channel)).toEqual(["sms", "wa", "email"]);
    return mockSent[0].text;
  };
  test("unit: as before", async () => expect(await textFor({ PropertyName: "A/101" })).toContain("booking BKG-1 for unit A/101 in P"));
  test("plots", async () => expect(await textFor({ PropertyName: "P-2, P-1", IsPlotBooking: 1 })).toContain("for plot P-2, P-1 in P"));
  test("parking-only", async () => expect(await textFor({ PropertyName: "Parking · A/P11", IsParkingOnly: true })).toContain("for parking A/P11 in P"));
  test("parking-only with no slot number", async () => expect(await textFor({ PropertyName: "Parking", IsParkingOnly: true })).toContain("for parking in P"));
});
