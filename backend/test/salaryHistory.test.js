process.env.NODE_ENV = "test";
// The salary of a date, a month with a raise inside it, and arrears for locked months.
jest.mock("../db", () => ({ sql: { Int: 0, Date: 0 }, getPool: () => null }));
jest.mock("../services/payrollEmployment", () => ({ ...jest.requireActual("../services/payrollEmployment"), hasColumns: async () => true }));
const h = require("../services/salaryHistory");
const emp = { EmployeeId: 5, CTCAmount: 60000, CTCFrequency: "Monthly", SalaryStructureCode: "STD" };
const rev = (from, OldCTC, NewCTC, DecidedAt = "2026-12-20T00:00:00Z") => ({ from, OldCTC, NewCTC, OldFrequency: "Monthly", NewFrequency: "Monthly", OldStructureCode: "STD", NewStructureCode: "STD", DecidedAt });
const line = (id, HeadCode, HeadType, o) => ({ DeductionAdditionId: id, HeadCode, HeadName: HeadCode, HeadType, HeadActive: true, IsActive: true, IsBalancing: false, IncludeInGross: HeadType === "Earning", IncludeInCTC: HeadType !== "Deduction", IncludeInNet: true, RoundingRule: "None", ...o });
const engineLines = [
  line(1, "BASIC", "Earning", { CalculationType: "Formula", Formula: "CTC * 50%" }), line(2, "SPL", "Earning", { CalculationType: "Fixed", Amount: 0, IsBalancing: true }),
  line(3, "PF", "Deduction", { CalculationType: "Percentage", CalculationBase: "BASIC", Percentage: 12 }), line(4, "PT", "Deduction", { CalculationType: "Fixed", Amount: 200 }),
];
const find = async (code) => (code === "STD" ? { structure: { SalaryStructureId: 1, CTCFrequency: "Monthly" }, engineLines } : null);
const nov = { PeriodYear: 2026, PeriodMonth: 11 }, whole = { from: "2026-11-01", to: "2026-11-30" };
const amounts = (r) => Object.fromEntries(r.calc.lines.map((l) => [l.HeadCode, l.Amount]));

test("salary on a date: before, on and after a revision; future ones don't count yet", () => {
  const revs = [rev("2026-11-16", 30000, 45000), rev("2027-01-01", 45000, 60000)];
  expect(["2026-11-15", "2026-11-16", "2026-12-31", "2027-01-01"].map((d) => h.salaryOn(emp, revs, d).ctc)).toEqual([30000, 45000, 45000, 60000]);
  expect(h.salaryOn(emp, undefined, "2020-01-01").ctc).toBe(60000);
});
test("no revision in the month: same as before", async () => {
  const r = await h.forMonth(find, { ...emp, CTCAmount: 30000 }, undefined, nov, whole);
  expect(amounts(r)).toEqual({ BASIC: 15000, SPL: 15000, PF: 1800, PT: 200 });
  expect(r.changes).toEqual([]);
});
test("raise on the 16th: half the month each; fixed PT once", async () => {
  const r = await h.forMonth(find, emp, [rev("2026-11-16", 30000, 60000)], nov, whole);
  expect(amounts(r)).toEqual({ BASIC: 22500, SPL: 22500, PF: 2700, PT: 200 });
  expect(r.calc.totals).toMatchObject({ GrossSalary: 45000, TotalEmployeeDeduction: 2900, NetSalary: 42100, FullMonthGross: 45000, TotalCTC: 45000 });
  expect(r).toMatchObject({ ctc: 60000, changes: ["2026-11-16"] });
});
test("joined on the 11th, raise on the 21st", async () => {
  const r = await h.forMonth(find, emp, [rev("2026-11-21", 30000, 60000)], nov, { from: "2026-11-11", to: "2026-11-30" });
  expect(r.calc.totals.GrossSalary).toBe(30000); // 10 days at 1,000 + 10 days at 2,000
});
test("a structure that isn't active gives a reason", async () => {
  expect((await h.forMonth(find, { ...emp, SalaryStructureCode: "OLD" }, undefined, nov, whole)).error).toMatch(/No active Salary Structure version found for code "OLD"/);
});

describe("arrears", () => {
  const month = (o) => ({ PeriodYear: 2026, PeriodMonth: 11, ProcessedAt: "2026-12-01T00:00:00Z", FullMonthGross: 30000, PaidFrom: null, PaidTo: null, Net: 28000, Overtime: 0, Cut: 0, Given: 0, ...o });
  const run = { PayrollRunId: 9, PeriodYear: 2026, PeriodMonth: 12 };
  const get = (revs, rows) => { const rq = { input: () => rq, query: async () => ({ recordset: rows }) }; return h.arrears({ request: () => rq }, find, emp, revs, run); };
  test("raise approved after the month was paid", async () => { expect(await get([rev("2026-11-01", 30000, 60000)], [month()])).toEqual([{ year: 2026, month: 11, amount: 28200 }]); });
  test("overtime and attendance deductions follow the new rate", async () => { expect((await get([rev("2026-11-01", 30000, 60000)], [month({ Overtime: 1000, Cut: 3000 })]))[0].amount).toBe(26200); });
  test("already given in another run: nothing more", async () => { expect(await get([rev("2026-11-01", 30000, 60000)], [month({ Given: 28200 })])).toEqual([]); });
  test("approved before that month was processed, or from a later month: none", async () => {
    expect(await get([rev("2026-11-01", 30000, 60000, "2026-11-20T00:00:00Z")], [month({ Net: 1 })])).toEqual([]);
    expect(await get([rev("2026-12-01", 30000, 60000)], [month()])).toEqual([]);
  });
  test("a decrease is recovered", async () => {
    const [a] = await get([rev("2026-11-16", 30000, 15000)], [month()]);
    expect(a.amount).toBe(-7050);
    expect(h.arrearLine(a)).toEqual({ HeadCode: "ARR-2026-11", HeadName: "Recovery of excess salary for Nov 2026", Amount: 7050, type: "Deduction" });
  });
});
