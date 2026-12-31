// Travel legs that touch a tracking gap have an unknown time (not 0 s); legs with readings keep their duration.
jest.mock("../db", () => ({ sql: {}, getPool: () => null }));
const { splitTrips } = require("../services/attendanceMovement");

const T = (hm) => `2026-12-18T${hm}:00.000Z`;
const row = (o) => ({ movementId: 1, kind: "Outside", locationName: null, start: T("09:00"), end: null, lastBefore: { place: "Head Office" }, firstAfter: { place: "Head Office" }, ...o });

test("leg right after a tracking gap is time unknown", () => {
  const out = splitTrips([
    row({ movementId: 5, kind: "TrackingLost", start: T("09:53"), end: T("10:55") }),
    row({ movementId: 6, start: T("10:55"), end: T("11:46") }),
    row({ movementId: 7, kind: "Visit", locationName: "Royal Garden", start: T("10:55"), end: T("11:44") }),
  ]);
  const legs = out.filter((m) => m.kind === "Travel");
  expect(legs[0].timeUnknown).toBe(true);
  expect(legs[0].seconds).toBeNull();
  expect(legs[0].legLabel).toMatch(/time unknown/);
  expect(legs[1].timeUnknown).toBe(false);
  expect(legs[1].seconds).toBe(120);
});

test("legs with no gap nearby keep their times", () => {
  const out = splitTrips([
    row({ movementId: 6, start: T("10:00"), end: T("11:00") }),
    row({ movementId: 7, kind: "Visit", locationName: "Empories", start: T("10:20"), end: T("10:40") }),
  ]);
  const legs = out.filter((m) => m.kind === "Travel");
  expect(legs.map((l) => l.seconds)).toEqual([1200, 1200]);
});

test("the same trip and visit saved three times is shown once, ending at the earliest end", () => {
  const trip = (id, end) => row({ movementId: id, start: T("08:15"), end: T(end), hasVisit: true, lastBefore: { place: "Phase 2" }, firstAfter: { place: "Phase 1" } });
  const visit = (id, end) => row({ movementId: id, kind: "Visit", locationId: 9, locationName: "Head Office", start: T("08:20"), end: T(end) });
  const out = splitTrips([trip(1, "08:35"), trip(2, "08:38"), trip(3, "08:33"), visit(4, "08:27"), visit(5, "08:25")]);
  expect(out.map((m) => [m.kind, m.start, m.end])).toEqual([
    ["Travel", T("08:15"), T("08:20")], ["Visit", T("08:20"), T("08:25")], ["Travel", T("08:25"), T("08:33")],
  ]);
});

test("two real visits to one office, and separate trips with no visit, all stay", () => {
  const out = splitTrips([
    row({ movementId: 1, start: T("08:00"), end: T("10:00") }),
    row({ movementId: 2, kind: "Visit", locationId: 9, locationName: "A", start: T("08:10"), end: T("08:20") }),
    row({ movementId: 3, kind: "Visit", locationId: 9, locationName: "A", start: T("09:00"), end: T("09:30") }),
    row({ movementId: 4, start: T("11:00"), end: T("11:20") }),
    row({ movementId: 5, start: T("11:01"), end: T("11:22") }),
  ]);
  expect(out.filter((m) => m.kind === "Visit")).toHaveLength(2);
  expect(out.filter((m) => m.kind === "Outside")).toHaveLength(2);
});

test("one employee's uploads run in turn, also after a failure; other employees don't wait", async () => {
  const { inTurn } = require("../services/attendanceMovement");
  const log = [];
  const job = (n, ms, fail) => async () => { log.push(`${n}+`); await new Promise((r) => setTimeout(r, ms)); log.push(`${n}-`); if (fail) throw new Error("x"); return n; };
  const a = inTurn(1, job("a", 30, true)), b = inTurn(1, job("b", 1)), c = inTurn(2, job("c", 1));
  await expect(a).rejects.toThrow("x");
  expect(await b).toBe("b"); await c;
  expect(log.indexOf("b+")).toBeGreaterThan(log.indexOf("a-"));
  expect(log.indexOf("c-")).toBeLessThan(log.indexOf("a-"));
});

describe("the trip's first reading is already inside the other office", () => {
  const trip = (o) => row({ movementId: 1, start: T("10:48"), end: T("11:51"), lastBefore: { place: "Head Office" }, firstAfter: { place: "Phase 2" }, leftFrom: { place: "Phase 2", at: T("10:29") }, ...o });
  const visit = row({ movementId: 2, kind: "Visit", locationId: 9, locationName: "Head Office", start: T("10:48"), end: T("11:01") });
  test("travel runs from the place and time last seen, not from the office to itself", () => {
    const [leg] = splitTrips([trip(), visit]);
    expect(leg).toMatchObject({ kind: "Travel", fromPlace: "Phase 2", toPlace: "Head Office", start: T("10:29"), end: T("10:48"), seconds: 19 * 60, leftAfter: true, timeUnknown: false });
  });
  test("a tracking gap on the way: time unknown, start not guessed", () => {
    const leg = splitTrips([trip(), visit, row({ movementId: 3, kind: "TrackingLost", start: T("10:32"), end: T("10:40") })]).find((m) => m.kind === "Travel");
    expect(leg).toMatchObject({ start: T("10:48"), seconds: null, timeUnknown: true, leftAfter: false });
  });
  test("nothing known before it: no travel from the office to itself", () => {
    expect(splitTrips([trip({ leftFrom: null }), visit])[0].kind).toBe("Visit");
  });
});
