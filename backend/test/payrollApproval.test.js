process.env.NODE_ENV = "test";
// Payroll approval and extra pay: who may approve, what is refused in each status, and how overtime is priced. DB and rights are faked.
const mockState = {};
jest.mock("../middleware/permissions", () => ({ getEffectivePagePermissions: async () => mockState.rights }));
jest.mock("../middleware/apiRateLimit", () => (q, s, n) => n());
jest.mock("../redis", () => ({ bumpCacheVersion: async () => {} }));
jest.mock("../db", () => {
  class Request {
    input() { return this; }
    query(t) {
      if (/UPDATE dbo\.PayrollRun SET|UPDATE i SET|INSERT INTO dbo\.PayrollRunLog/.test(t)) { mockState.writes.push(t); return Promise.resolve({ recordset: [], rowsAffected: [1] }); }
      if (/OBJECT_ID|COL_LENGTH/.test(t)) return Promise.resolve({ recordset: [{ t: 1, c: 1 }] });
      if (/HrPolicySetting/.test(t)) return Promise.resolve({ recordset: mockState.secondPerson ? [{ SettingKey: "payrollSecondPerson", Value: "1" }] : [] });
      if (/FROM dbo\.PayrollRun WITH/.test(t)) return Promise.resolve({ recordset: [{ Status: mockState.status, ProcessedBy: 7 }] });
      if (/Status, RunType, ParentRunId FROM dbo\.PayrollRun/.test(t)) return Promise.resolve({ recordset: [{ PayrollRunId: 9, CompanyId: null, PeriodMonth: 11, PeriodYear: 2026, Status: mockState.status, RunType: "Regular", ParentRunId: null }] });
      if (/PerDayBasis, WorkHoursPerDay FROM dbo\.PayrollRun/.test(t)) return Promise.resolve({ recordset: [{ PayrollRunId: 9, CompanyId: null, PeriodMonth: 11, PeriodYear: 2026, Status: mockState.status, ProcessedAt: mockState.processedAt, PerDayBasis: "30", WorkHoursPerDay: 8 }] });
      if (/pre\.CTCUsed, e\.CTCAmount/.test(t)) return Promise.resolve({ recordset: [{ EmployeeId: 5, EmployeeName: "A", CTCUsed: 100, CTCAmount: 100, MonthlyCTCUsed: 100, TotalCTC: 100, GrossSalary: 100, FullMonthGross: 100, NetSalary: mockState.net, BankAccountNumber: "1" }] });
      return Promise.resolve({ recordset: [] });
    }
  }
  const tx = { begin: async () => {}, commit: async () => { mockState.commits++; }, rollback: async () => {}, request: () => new Request() };
  return { sql: { ...jest.requireActual("mssql"), Request }, getPool: () => ({ request: () => new Request(), transaction: () => tx }) };
});
const express = require("express"), http = require("http");
const extras = require("../services/payrollExtras");
const { rates } = require("../services/payrollDeductions");
const right = (page, ...actions) => ({ page, actions });
let server;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use((q, s, n) => { q.user = { userId: 7, role: "staff", roleId: 3 }; n(); });
  app.use(require("../routes/payrollRun"));
  server = http.createServer(app).listen(0, done);
});
afterAll((done) => { server.closeAllConnections(); server.close(() => done()); });
beforeEach(() => Object.assign(mockState, { rights: [right("payroll-run", "view", "create", "edit", "delete"), right("payroll-approval", "view", "edit")], status: "Processed", net: 50, processedAt: new Date("2026-12-02T05:00:00Z"), secondPerson: false, writes: [], commits: 0 }));
const call = async (path, body = {}, method = "POST") => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/9/${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { code: r.status, body: await r.json() };
};

test("approve writes the status and the history", async () => {
  expect((await call("approve")).code).toBe(200);
  expect(mockState.writes).toHaveLength(2);
  expect(mockState.commits).toBe(1);
});
test.each([["approve", "Processed"], ["send-back", "Approved"]])("%s needs the Payroll Approval right", async (path, status) => {
  Object.assign(mockState, { status, rights: [right("payroll-run", "view", "create", "edit", "delete")] });
  expect((await call(path, { reason: "x" })).code).toBe(403);
  expect(mockState.writes).toHaveLength(0);
});
test.each([["approve", "Draft"], ["approve", "Approved"], ["approve", "Locked"], ["lock", "Processed"], ["lock", "Draft"], ["lock", "Locked"], ["send-back", "Processed"], ["send-back", "Locked"], ["process", "Approved"], ["process", "Locked"]])("%s is refused on a %s run", async (path, status) => {
  mockState.status = status;
  expect((await call(path, { reason: "x" })).code).toBe(400);
  expect(mockState.writes).toHaveLength(0);
});
test("lock after approval; send back needs a reason", async () => {
  mockState.status = "Approved";
  expect((await call("send-back", { reason: " " })).code).toBe(400);
  expect((await call("send-back", { reason: "Wrong CTC" })).code).toBe(200);
  expect((await call("lock")).code).toBe(200);
});
test("net pay below zero stops the approval", async () => {
  mockState.net = -5;
  const r = await call("approve");
  expect(r.code).toBe(409);
  expect(r.body.error).toMatch(/Net pay is below zero/);
  expect(mockState.writes).toHaveLength(0);
});
test("processed before the month ended: process again first", async () => {
  mockState.processedAt = new Date("2026-11-30T10:00:00Z"); // 30 Nov, 3:30 pm IST
  const r = await call("approve");
  expect(r.code).toBe(409);
  expect(r.body.error).toMatch(/Processed on 30\/11\/2026, before the month ended/);
  mockState.processedAt = new Date("2026-11-30T19:00:00Z"); // 1 Dec, 12:30 am IST
  expect((await call("approve")).code).toBe(200);
});
test("second-person setting: the processor can't approve", async () => {
  mockState.secondPerson = true;
  expect((await call("approve")).code).toBe(403);
});

describe("extra pay", () => {
  const run = { PeriodYear: 2026, PeriodMonth: 11, PerDayBasis: "30", WorkHoursPerDay: 8 };
  const ot = (Hours, Multiplier) => extras.price(run, rates(run, 24000), { Kind: "Overtime", SourceId: 1, Hours, Multiplier });
  test("overtime = hours × hourly rate × multiplier", () => { expect(ot(2, 1.5).Amount).toBe(300); expect(ot(0.5, 2).Amount).toBe(100); });
  test("payslip lines: overtime in one line, incentives one by one", () => {
    const inc = extras.price(run, rates(run, 24000), { Kind: "Incentive", SourceId: 4, Amount: 500, DocumentNo: "INC-00004", IncentiveType: "Sales" });
    const all = [ot(2, 1.5), ot(1, 1.5), inc];
    expect(extras.lines(all)).toEqual([{ HeadCode: "OVERTIME", HeadName: "Overtime (3 h)", Amount: 450 }, { HeadCode: "INC-00004", HeadName: "Sales incentive (INC-00004)", Amount: 500 }]);
    expect(extras.total(all)).toBe(950);
  });
});

describe("adjustments and supplementary runs", () => {
  test.each([["adjustments", "Approved"], ["adjustments", "Locked"], ["supplementary", "Processed"], ["supplementary", "Draft"]])("%s is refused on a %s regular run", async (path, status) => {
    mockState.status = status;
    expect((await call(path, { employeeId: 5, kind: "Earning", title: "Bonus", amount: 10, reason: "x" })).code).toBe(400);
    expect(mockState.writes).toHaveLength(0);
  });
  test.each([[{ employeeId: "x" }], [{ kind: "Gift" }], [{ title: " " }], [{ amount: 0 }], [{ amount: -5 }], [{ reason: "" }], [{ kind: "Salary" }]])("adjustment %j is refused", async (o) => {
    expect((await call("adjustments", { employeeId: 5, kind: "Earning", title: "Bonus", amount: 10, reason: "x", ...o })).code).toBe(400);
    expect(mockState.writes).toHaveLength(0);
  });
  test("adjusting needs Edit on Payroll Run", async () => {
    mockState.rights = [right("payroll-run", "view")];
    expect((await call("adjustments", {})).code).toBe(403);
    expect((await call("supplementary")).code).toBe(403);
  });
  test("payslip lines leave out the salary marker; a top-up carries no salary", () => {
    const { lines, topUp } = require("../services/payrollAdjustments");
    expect(lines([{ AdjustmentId: 1, Kind: "Salary", Title: "s", Amount: null }, { AdjustmentId: 2, Kind: "Deduction", Title: "Fine", Amount: "10.50" }])).toEqual([{ HeadCode: "ADJ-2", HeadName: "Fine", Amount: 10.5, type: "Deduction" }]);
    expect(topUp({ EmployeeId: 5, EmployeeName: "A", FullMonthGross: 300 })).toMatchObject({ topUp: true, ctc: null, found: [], calc: { lines: [], totals: { GrossSalary: 0, NetSalary: 0, FullMonthGross: 300 } } });
  });
});
