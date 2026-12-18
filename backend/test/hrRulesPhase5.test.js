/**
 * HR / attendance rules added in the employee-app phases: probation dates and notice, HR policy settings
 * (defaults, saved values, limits), shift late / early / after-shift, and trips split into travel legs.
 * Pure functions — the DB is faked (settings come from an in-memory table).
 */
const mockRows = { HrPolicySetting: [] };
jest.mock("../db", () => {
  const real = require("mssql");
  const req = () => ({
    input() { return this; },
    query: async (text) => {
      if (/OBJECT_ID\('dbo.HrPolicySetting'/.test(text)) return { recordset: [{ t: 1 }] };
      if (/FROM dbo.HrPolicySetting/.test(text)) return { recordset: mockRows.HrPolicySetting };
      return { recordset: [], rowsAffected: [0] };
    },
  });
  return { sql: real, getPool: () => ({ request: req }) };
});

const settings = require("../services/hrSettings");
const probation = require("../services/probation");
const { shiftFigures } = require("../services/employeeAttendance");
const { splitTrips } = require("../services/attendanceMovement");

beforeEach(async () => { mockRows.HrPolicySetting = []; await settings.refresh(); });

describe("HR policy settings", () => {
  test("defaults when nothing is saved", () => {
    expect(settings.get("probationMonths")).toBe(6);
    expect(settings.get("noticeProbationDays")).toBe(15);
    expect(settings.get("noticeDays")).toBe(30);
    expect(settings.get("lateDaysPerHalfDay")).toBe(3);
    expect(settings.get("trackingGapMinutes")).toBe(30);
  });
  test("a saved value wins; an out-of-range one falls back to the default", async () => {
    mockRows.HrPolicySetting = [{ SettingKey: "probationMonths", Value: "3" }, { SettingKey: "lateDaysPerHalfDay", Value: "999" }];
    await settings.refresh();
    expect(settings.get("probationMonths")).toBe(3);
    expect(settings.get("lateDaysPerHalfDay")).toBe(3);
  });
  test("unknown key throws", () => { expect(() => settings.get("nope")).toThrow(); });
});

describe("probation", () => {
  test("ends the day before joining + 6 months", () => {
    expect(probation.probationEnd("2026-10-01", null)).toBe("2027-03-31");
  });
  test("an earlier Confirmation Date ends it the day before; a later one doesn't extend it", () => {
    expect(probation.probationEnd("2026-07-15", "2026-10-01")).toBe("2026-09-30");
    expect(probation.probationEnd("2026-07-15", "2027-06-01")).toBe("2027-01-14");
  });
  test("status: on probation → 15 days notice; confirmed → 30", () => {
    expect(probation.status({ JoiningDate: "2026-10-01" }, "2026-12-18")).toEqual({ onProbation: true, until: "2027-03-31", noticeDays: 15 });
    expect(probation.status({ JoiningDate: "2026-01-15" }, "2026-12-18")).toEqual({ onProbation: false, until: "2026-07-14", noticeDays: 30 });
  });
  test("no joining date, or probation set to 0 months → never on probation", async () => {
    expect(probation.status({ JoiningDate: null }).onProbation).toBe(false);
    mockRows.HrPolicySetting = [{ SettingKey: "probationMonths", Value: "0" }];
    await settings.refresh();
    expect(probation.probationEnd("2026-10-01", null)).toBeNull();
  });
});

describe("shift late / early / after shift", () => {
  const rec = (date, inT, outT, si = "10:00", so = "19:00", g = 10, outDate = date) => ({
    AttendanceDate: date, ShiftId: 1, ShiftIn: si, ShiftOut: so, GraceMinutes: g,
    _in: new Date(`${date}T${inT}:00+05:30`), _out: outT ? new Date(`${outDate}T${outT}:00+05:30`) : null,
  });
  const f = (r) => shiftFigures(r, r._in, r._out);
  test("within grace is not late", () => { expect(f(rec("2026-12-01", "10:08", "19:00")).lateMinutes).toBe(0); });
  test("late and early are counted from the shift times", () => {
    const x = f(rec("2026-12-01", "10:25", "18:40"));
    expect([x.lateMinutes, x.earlyOutMinutes, x.beyondShiftMinutes]).toEqual([25, 20, 0]);
  });
  test("after-shift time", () => { expect(f(rec("2026-12-01", "09:55", "20:30")).beyondShiftMinutes).toBe(90); });
  test("night shift ends the next day", () => {
    const x = f(rec("2026-12-01", "22:20", "05:30", "22:00", "06:00", 10, "2026-12-02"));
    expect([x.lateMinutes, x.earlyOutMinutes]).toEqual([20, 30]);
  });
  test("no shift → nothing marked", () => {
    const r = rec("2026-12-01", "11:00", "19:00"); r.ShiftIn = null;
    expect(f(r).shift).toBeNull();
  });
});

describe("trip shown as travel legs", () => {
  const T = (h) => `2026-12-17T${h}:00.000Z`;
  const trip = (end) => ({ movementId: 5, kind: "Outside", start: T("08:10"), end, lastBefore: { place: "Head Office" }, firstAfter: end ? { place: "Head Office" } : null });
  const visit = (id, name, s, e) => ({ movementId: id, kind: "Visit", locationName: name, start: T(s), end: e ? T(e) : null });
  test("travel → visit → travel → visit (still there)", () => {
    const out = splitTrips([trip(null), visit(6, "Luxuria", "08:27", "09:45"), visit(7, "Royal Garden", "10:05", null)]);
    expect(out.map((m) => m.legLabel || m.locationName)).toEqual(["Travel to Luxuria", "Luxuria", "Travel to Royal Garden", "Royal Garden"]);
  });
  test("back at the office closes with a travel-back leg", () => {
    const out = splitTrips([trip(T("11:00")), visit(6, "Luxuria", "08:27", "09:45")]);
    expect(out.map((m) => m.legLabel || m.locationName)).toEqual(["Travel to Luxuria", "Luxuria", "Travel back to Head Office"]);
    expect(out[2].seconds).toBe(75 * 60);
  });
  test("a trip with no office visit stays one Outside row", () => {
    const out = splitTrips([trip(T("09:00"))]);
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe("Outside");
  });
});
