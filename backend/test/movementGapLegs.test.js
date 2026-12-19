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
