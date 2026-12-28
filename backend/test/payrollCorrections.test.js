process.env.NODE_ENV = "test";
jest.mock("../db", () => ({ sql: {}, getPool: () => null }));
const { calculateStructure, ctcMismatch } = require("../lib/formulaEngine");
const { employment } = require("../services/payrollEmployment");

let id = 0;
const line = (HeadCode, HeadType, o) => ({
  DeductionAdditionId: ++id, HeadCode, HeadName: HeadCode, HeadType, HeadActive: true, IsActive: true, IsBalancing: false, CalculationType: "Formula",
  IncludeInGross: HeadType === "Earning", IncludeInCTC: HeadType !== "Deduction", RoundingRule: "None", ...o,
});
const fixed = (code, type, Amount, o) => line(code, type, { CalculationType: "Fixed", Amount, ...o });
const amounts = (r) => Object.fromEntries(r.lines.map((l) => [l.HeadCode, l.Amount]));
const usual = () => [
  line("ESI", "Deduction", { Formula: "GROSS * 0.75%" }), // listed first on purpose
  line("BASIC", "Earning", { Formula: "CTC * 50%" }),
  line("HRA", "Earning", { Formula: "BASIC * 40%" }),
  line("SPL", "Earning", { IsBalancing: true, CalculationType: "Fixed", Amount: 0 }),
  line("PF", "Deduction", { CalculationType: "Percentage", CalculationBase: "BASIC", Percentage: 12 }),
  fixed("PT", "Deduction", 110),
];

describe("formula totals", () => {
  test("GROSS includes the balancing head and doesn't depend on the line order", () => {
    const r = calculateStructure(usual(), 12000, "Monthly", "Monthly");
    expect(r.errors).toEqual([]);
    expect(amounts(r)).toEqual({ ESI: 90, BASIC: 6000, HRA: 2400, SPL: 3600, PF: 720, PT: 110 });
    expect(r.totals).toMatchObject({ GrossSalary: 12000, NetSalary: 11080, CTCVariance: 0 });
  });
  test("every total has a value", () => {
    const info = ["GROSS", "NET", "TOTAL_EARNINGS", "TOTAL_DEDUCTION", "TOTAL_EMPLOYER_CONTRIBUTION"].map((w) => line(`I_${w}`, "Informational", { Formula: w, IncludeInCTC: false }));
    const r = calculateStructure([...info, fixed("BASIC", "Earning", 1000), fixed("PT", "Deduction", 100), fixed("EPF", "Employer Contribution", 120)], 1120, "Monthly", "Monthly");
    expect(amounts(r)).toMatchObject({ I_GROSS: 1000, I_NET: 900, I_TOTAL_EARNINGS: 1000, I_TOTAL_DEDUCTION: 100, I_TOTAL_EMPLOYER_CONTRIBUTION: 120 });
  });
  test("a head can't be worked out from a total that includes it", () => {
    const r = calculateStructure([fixed("BASIC", "Earning", 1000), line("SPL", "Earning", { Formula: "GROSS - BASIC" })], 2000, "Monthly", "Monthly");
    expect(r.valid).toBe(false);
    expect(r.errors[0].message).toMatch(/SPL: can't be calculated from GROSS/);
  });
  test("circular formulas are still refused", () => {
    const r = calculateStructure([line("A", "Earning", { Formula: "B" }), line("B", "Earning", { Formula: "A" })], 2000, "Monthly", "Monthly");
    expect(r.errors.map((e) => e.message).join()).toMatch(/Circular dependency/);
  });
});

describe("CTC check", () => {
  test("₹15,000 fixed Basic against a ₹12,000 CTC", () => {
    const m = ctcMismatch(calculateStructure([fixed("BASIC", "Earning", 15000)], 12000, "Monthly", "Monthly"), "Monthly");
    expect(m.over).toBe(true);
    expect(m.message).toMatch(/₹15,000 but the CTC is ₹12,000 \(₹3,000 more\)/);
  });
  test("matching, and less than the CTC", () => {
    expect(ctcMismatch(calculateStructure(usual(), 12000, "Monthly", "Monthly"), "Monthly")).toBeNull();
    expect(ctcMismatch(calculateStructure([fixed("BASIC", "Earning", 9000)], 12000, "Monthly", "Monthly"), "Monthly").over).toBe(false);
  });
});

describe("part of a month", () => {
  test("earnings scale once; % deductions follow; fixed ones don't; full gross and variance stay full-month", () => {
    const r = calculateStructure(usual(), 12000, "Monthly", "Monthly", { proration: 0.5 });
    expect(amounts(r)).toEqual({ ESI: 45, BASIC: 3000, HRA: 1200, SPL: 1800, PF: 360, PT: 110 });
    expect(r.totals).toMatchObject({ GrossSalary: 6000, FullMonthGross: 12000, CTCVariance: 0 });
  });
  const run = { PeriodYear: 2026, PeriodMonth: 12 };
  const e = (o) => employment(run, { IsActive: true, JoiningDate: null, LastWorkingDay: null, ...o });
  test("joined, left, both, whole month", () => {
    expect(e({})).toMatchObject({ include: true, days: 31, factor: 1 });
    expect(e({ JoiningDate: "2026-12-22" })).toMatchObject({ from: "2026-12-22", days: 10 });
    expect(e({ LastWorkingDay: "2026-12-10", IsActive: false })).toMatchObject({ include: true, to: "2026-12-10", days: 10 });
    expect(e({ JoiningDate: "2026-12-05", LastWorkingDay: "2026-12-05" }).days).toBe(1);
    expect(e({ JoiningDate: "2026-12-31" }).days).toBe(1);
  });
  test("not in this month", () => {
    expect(e({ JoiningDate: "2027-01-01" }).include).toBe(false);
    expect(e({ LastWorkingDay: "2026-11-30" }).include).toBe(false);
    expect(e({ IsActive: false }).include).toBe(false);
  });
  test("joined again after an earlier resignation", () => {
    expect(e({ JoiningDate: "2026-12-01", LastWorkingDay: "2025-06-30" })).toMatchObject({ include: true, days: 31 });
  });
});
