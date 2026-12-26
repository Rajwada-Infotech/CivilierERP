process.env.NODE_ENV = "test";
// Salary Calculation's period: from the day after the last paid salary, up to the chosen date.
const mockState = {};
jest.mock("../db", () => ({ sql: { Int: 0, Date: 0, NVarChar: () => 0 }, getPool: () => null }));
jest.mock("../services/payrollEmployment", () => ({ ...jest.requireActual("../services/payrollEmployment"), hasColumns: async () => true }));
jest.mock("../services/payrollAdjustments", () => ({ ready: async () => true }));
jest.mock("../services/salaryPayments", () => ({ ready: async () => true }));
const { start, months, due } = require("../services/salaryDue");
const pool = { request: () => { const rq = { input: () => rq, query: async (t) => ({ recordset: /FROM dbo\.EmployeeMaster/.test(t) ? [{ EmployeeId: 5, EmployeeName: "A", JoiningDate: mockState.joined }] : mockState.last ? [mockState.last] : [] }) }; return rq; } };
beforeEach(() => Object.assign(mockState, { joined: "2025-01-10", last: { PeriodYear: 2026, PeriodMonth: 11, PaidTo: null, Due: 0 } }));

test("starts the day after the last paid month, or after the last day paid in it", async () => {
  expect(await start(pool, 5)).toMatchObject({ from: "2026-12-01", lastPaid: { upTo: "2026-11-30" } });
  mockState.last.PaidTo = "2026-11-20";
  expect((await start(pool, 5)).from).toBe("2026-11-21");
  mockState.last = { PeriodYear: 2026, PeriodMonth: 12, PaidTo: null, Due: 100 };
  expect(await start(pool, 5)).toMatchObject({ from: "2027-01-01", lastPaid: { due: 100 } });
});
test("a date inside the paid period: nothing to pay, and a chosen start can't reach back into it", async () => {
  expect(await due(pool, 5, { to: "2026-11-15", from: "2026-01-01" })).toMatchObject({ from: "2026-12-01", months: [], message: "Salary is already paid up to 30/11/2026. Choose a later date." });
});
test("never paid: before joining", async () => {
  mockState.last = null;
  expect((await due(pool, 5, { to: "2025-01-05" })).message).toMatch(/had not joined/);
});
test("the period is cut into months", () => {
  expect(months("2026-11-21", "2027-01-05").map((m) => [m.run.PeriodYear, m.run.PeriodMonth, m.from, m.to, m.monthDays])).toEqual([
    [2026, 11, "2026-11-21", "2026-11-30", 30], [2026, 12, "2026-12-01", "2026-12-31", 31], [2027, 1, "2027-01-01", "2027-01-05", 31]]);
  expect(months("2028-02-01", "2028-02-29")).toHaveLength(1);
});
test.each([[{ to: "2026-02-31" }], [{ to: "x" }]])("%j is refused", async (q) => { await expect(due(pool, 5, q)).rejects.toMatchObject({ status: 400 }); });
test("more than 24 months is refused", async () => { mockState.last.PeriodYear = 2020; await expect(due(pool, 5, { to: "2026-12-31" })).rejects.toThrow(/Choose at most 24/); });
