import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bestFix, distanceM, GPS, isEnough, isFresh, isInside, type Fix, type Office } from "./bestFix";

// Luxuria Phase 2 as it is on live, and the desk where its staff punch every day (about 24 m from the pin).
const office: Office = { name: "Office", lat: 22.421963, lng: 88.404092, radius: 50 };
const at = (metresEast: number, accuracy: number | null, t = 0): Fix => ({ latitude: 22.421963, longitude: 88.404092 + metresEast / 102_785, accuracy, at: t });

describe("choosing a GPS reading", () => {
  it("measures distance", () => { expect(Math.round(distanceM(office.lat, office.lng, 22.42188, 88.4043))).toBe(23); expect(isInside(at(49, 10), [office])).toBe(true); expect(isInside(at(52, 10), [office])).toBe(false); });
  it("stops at once on a good reading inside", () => { expect(isEnough([at(24, 13)], [office])).toBe(true); });
  it("a rough reading inside needs a second one; a very rough one is never enough early", () => {
    expect(isEnough([at(24, 40)], [office])).toBe(false);
    expect(isEnough([at(24, 40), at(20, 38, 2000)], [office])).toBe(true);
    expect(isEnough([at(24, 80), at(20, 80, 2000)], [office])).toBe(false);
  });
  it("outside: keeps reading, up to five", () => {
    const first = at(169, 30);
    expect(isEnough([first], [office])).toBe(false);
    expect(isEnough([first, first, first, first], [office])).toBe(false);
    expect(isEnough([first, first, first, first, first], [office])).toBe(true);
  });
  it("a wrong first reading is replaced by an accurate one", () => { const l = [at(169, 60), at(24, 12, 2500)]; expect(isEnough(l, [office])).toBe(true); expect(bestFix(l)).toBe(l[1]); });
  it("never picks a rough reading because it is inside", () => { const l = [at(169, 10), at(20, 70, 2000)]; expect(isInside(bestFix(l)!, [office])).toBe(false); expect(isEnough(l, [office])).toBe(false); });
  it("two about as accurate: the later", () => { const l = [at(24, 12), at(30, 15, 3000)]; expect(bestFix(l)).toBe(l[1]); });
  it("old readings don't count; a wrong phone clock still works", () => {
    const now = 1_000_000_000;
    expect(isFresh(at(0, 5, now - 4000), null, now)).toBe(true);
    expect(isFresh(at(0, 5, now - 60_000), null, now)).toBe(false);
    expect(isFresh(at(0, 5, now - 58_000), at(0, 5, now - 60_000), now)).toBe(true);
    expect(isFresh(at(0, 5, now), at(0, 5, now), now)).toBe(false); // the same reading again
  });
  it("no reading, or no office list", () => { expect(bestFix([])).toBeNull(); expect(isEnough([], [office])).toBe(false); expect(isEnough([at(9999, 15)], [])).toBe(true); });
  it("limits", () => { expect(GPS).toMatchObject({ maxReadings: 5, maxMs: 20_000, maxAgeMs: 5_000, goodM: 20 }); });
  it("the app uses the same file", () => { expect(readFileSync("mobile/employee/src/utils/bestFix.ts", "utf8")).toBe(readFileSync("src/lib/bestFix.ts", "utf8")); });
});
