// Provisional inheritance share calculation (services/inheritanceEngine.js). Exact fractions; anything not configured
// returns "Requires Legal Review". These tests pin the configured cases — the rules still need a lawyer's validation.
const { calculate, Frac } = require("../services/inheritanceEngine");

const base = { FrameworkConfirmedBy: 1, SuccessionType: "Intestate – No Will", DateOfDeath: "2019-12-31", AvailableSharePct: 50 };
const M = (id, n, r, o = {}) => ({ MemberId: id, FullName: n, RelationToDeceased: r, IsAlive: true, RelationshipStatus: "Verified", ...o });
const shares = (r) => Object.fromEntries(r.lines.map((l) => [l.name, l.fractionOfParcel]));

describe("exact fractions", () => {
  test("arithmetic and percentages", () => {
    expect(new Frac(1n, 3n).add(new Frac(1n, 6n)).toString()).toBe("1/2");
    expect(Frac.of("2.5").toString()).toBe("5/2");
    expect(Frac.of("1/8").pct()).toBe(12.5);
  });
});

describe("Hindu Succession Act — male intestate (s.8, s.10)", () => {
  const hsa = { ...base, ApplicableFramework: "Hindu Succession Act, 1956", DeceasedGender: "Male" };
  test("widow, daughter and a pre-deceased son's branch (widow + son)", () => {
    const fam = [M(2, "Rina", "Wife"), M(3, "Puja", "Daughter"),
      M(6, "Ravi", "Son", { IsAlive: false, DateOfDeath: new Date("2012-04-15") }),
      M(7, "Mitu", "Son's widow", { RelatedToMemberId: 6, RelationToRelated: "Wife of" }),
      M(8, "Tuku", "Son's son", { RelatedToMemberId: 6, RelationToRelated: "Son of", IsMinor: true })];
    const r = calculate(hsa, fam);
    expect(r.outcome).toBe("Calculated");
    expect(shares(r)).toEqual({ Rina: "1/6", Puja: "1/6", Mitu: "1/12", Tuku: "1/12" });
    expect(r.total).toBe("1");
  });
  test("several widows share one head", () => {
    const r = calculate({ ...hsa, AvailableSharePct: 100 }, [M(1, "W1", "Wife"), M(2, "W2", "Wife"), M(3, "S", "Son")]);
    expect(shares(r)).toEqual({ W1: "1/4", W2: "1/4", S: "1/2" });
  });
  test("a son who died before the owner (date from the database) is not an heir himself", () => {
    const r = calculate({ ...hsa, AvailableSharePct: 100 }, [M(1, "W", "Wife"), M(2, "Old son", "Son", { IsAlive: false, DateOfDeath: new Date("2001-01-01") })]);
    expect(shares(r)).toEqual({ W: "1" });
  });
  test("coparcenary property → legal review", () => {
    expect(calculate({ ...hsa, NatureOfOwnership: "Mitakshara Coparcenary Property" }, [M(1, "S", "Son")]).outcome).toBe("Requires Legal Review");
  });
  test("no Class I heir → legal review", () => {
    expect(calculate(hsa, [M(1, "B", "Brother")]).outcome).toBe("Requires Legal Review");
  });
});

describe("Hindu Succession Act — female intestate (s.15(1)(a), s.16)", () => {
  test("husband, son and the child of a pre-deceased daughter take equally", () => {
    const r = calculate({ ...base, ApplicableFramework: "Hindu Succession Act, 1956", DeceasedGender: "Female", AvailableShareFraction: "3/5" },
      [M(1, "Prabir", "Husband"), M(2, "Sourav", "Son"), M(3, "Rimi", "Daughter", { IsAlive: false, DateOfDeath: "2015-02-20" }),
        M(4, "Tania", "Daughter's daughter", { RelatedToMemberId: 3, RelationToRelated: "Daughter of" })]);
    expect(shares(r)).toEqual({ Prabir: "1/5", Sourav: "1/5", Tania: "1/5" });
  });
  test("inherited property with no children → legal review (s.15(2))", () => {
    expect(calculate({ ...base, ApplicableFramework: "Hindu Succession Act, 1956", DeceasedGender: "Female", NatureOfOwnership: "Inherited Property" }, [M(1, "H", "Husband")]).outcome)
      .toBe("Requires Legal Review");
  });
});

describe("Muslim Personal Law — Sunni (Hanafi)", () => {
  const mpl = { ...base, ApplicableFramework: "Muslim Personal Law (Shariat)", SchoolOfLaw: "Sunni (Hanafi)", DeceasedGender: "Male", PropertyType: "Non-Agricultural", AvailableSharePct: 100 };
  test("wife 1/8, father 1/6, mother 1/6, residue to son and daughter 2 : 1", () => {
    const r = calculate(mpl, [M(1, "W", "Wife"), M(2, "D", "Daughter"), M(3, "S", "Son"), M(4, "Mo", "Mother"), M(5, "F", "Father")]);
    expect(shares(r)).toEqual({ W: "1/8", F: "1/6", Mo: "1/6", S: "13/36", D: "13/72" });
    expect(r.total).toBe("1");
  });
  test("agricultural land → legal review (Shariat Act 1937 s.2)", () => {
    expect(calculate({ ...mpl, PropertyType: "Agricultural" }, [M(1, "S", "Son")]).reasons.join()).toMatch(/Agricultural land/);
  });
  test("no son, or Shia school → legal review", () => {
    expect(calculate(mpl, [M(1, "D", "Daughter")]).outcome).toBe("Requires Legal Review");
    expect(calculate({ ...mpl, SchoolOfLaw: "Shia" }, [M(1, "S", "Son")]).outcome).toBe("Requires Legal Review");
  });
});

describe("never calculated without the safeguards", () => {
  test.each([
    ["framework not confirmed", { FrameworkConfirmedBy: null }],
    ["will available", { WillAvailable: true }],
    ["available share missing", { AvailableSharePct: null }],
    ["gender missing", { DeceasedGender: null }],
  ])("%s → Requires Legal Review", (_, change) => {
    const r = calculate({ ...base, ApplicableFramework: "Hindu Succession Act, 1956", DeceasedGender: "Male", ...change }, [M(1, "S", "Son")]);
    expect(r.outcome).toBe("Requires Legal Review");
    expect(r.lines).toEqual([]);
  });
  test("a disputed family member stops the calculation", () => {
    const r = calculate({ ...base, ApplicableFramework: "Hindu Succession Act, 1956", DeceasedGender: "Male" }, [M(1, "S", "Son"), M(2, "T", "Other legally relevant relation", { RelationshipStatus: "Disputed" })]);
    expect(r.reasons.join()).toMatch(/Disputed/);
  });
});
