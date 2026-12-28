process.env.NODE_ENV = "test";
// Payroll reports: who may read them, refused input, the paging contract of the Reports screen, and the total row.
const mockState = {};
jest.mock("../middleware/permissions", () => ({ getEffectivePagePermissions: async () => mockState.rights }));
jest.mock("../middleware/apiRateLimit", () => (q, s, n) => n());
jest.mock("../db", () => {
  class Request {
    constructor() { this.in = {}; }
    input(n, t, v) { this.in[n] = v; return this; }
    query(t) {
      if (/COL_LENGTH/.test(t)) return Promise.resolve({ recordset: [{ c: 1 }] });
      if (/FROM dbo\.FinYear/.test(t)) return Promise.resolve({ recordset: this.in.Id === 1 ? [{ FStartDate: "2026-04-01", FEndDate: "2027-03-31" }] : [] });
      if (/PageDefinitions/.test(t)) return Promise.resolve({ recordset: [] });
      mockState.asked.push({ text: t, in: this.in });
      return Promise.resolve({ recordset: [{ Employee: "A", Gross: 100.1, Net: 90, Amount: 5 }, { Employee: "B", Gross: 200.2, Net: 180, Amount: 7 }] });
    }
  }
  return { sql: { ...jest.requireActual("mssql"), Request }, getPool: () => ({ request: () => new Request() }) };
});
const express = require("express"), http = require("http");
const { REPORTS } = require("../services/payrollReports");
let server;
beforeAll((done) => {
  const app = express();
  app.use((q, s, n) => { q.user = { userId: 7, role: "staff", roleId: 3 }; n(); });
  app.use(require("../routes/payrollReports"));
  server = http.createServer(app).listen(0, done);
});
afterAll((done) => { server.closeAllConnections(); server.close(() => done()); });
beforeEach(() => Object.assign(mockState, { rights: [{ page: "payroll-reports", actions: ["view"] }], asked: [] }));
const get = async (path) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/${path}`); return { code: r.status, body: await r.json() }; };

test.each(["summary", "salary-register"])("%s needs the Payroll Reports right", async (p) => {
  mockState.rights = [{ page: "reports", actions: ["view"] }, { page: "hr-payroll-dashboard", actions: ["view"] }];
  expect((await get(p)).code).toBe(403);
  expect(mockState.asked).toHaveLength(0);
});
test.each(Object.keys(REPORTS))("%s: everything on page 1, nothing after it", async (id) => {
  const r = await get(id);
  expect(r).toMatchObject({ code: 200, body: { page: 1, totalPages: 1, total: r.body.data.length } });
  expect((await get(`${id}?page=2`)).body.data).toEqual([]);
});
test("the last row adds up the amounts", async () => {
  const { data } = (await get("salary-register")).body;
  expect(data).toHaveLength(3);
  expect(data[2]).toMatchObject({ Employee: "TOTAL", Gross: 300.3, Net: 270 });
});
test("one day, a range and a financial year become dates; values are parameters, never SQL text", async () => {
  await get("salary-register?dateFrom=2026-10-15&companyId=23");
  await get("salary-register?dateFrom=2026-04-01&dateTo=2026-09-30");
  await get("salary-register?finYearId=1");
  expect(mockState.asked.map((q) => [q.in.F, q.in.T, q.in.C])).toEqual([["2026-10-15", "2026-10-15", 23], ["2026-04-01", "2026-09-30", null], ["2026-04-01", "2027-03-31", null]]);
  expect(mockState.asked.every((q) => !q.text.includes("2026-"))).toBe(true);
});
test.each([["nope", 404], ["constructor", 404], ["loans?dateFrom=2026-02-31", 400], ["loans?dateFrom=x'--", 400], ["loans?companyId=1;x", 400], ["loans?finYearId=9", 404]])("%s is refused", async (p, code) => {
  expect((await get(p)).code).toBe(code);
  expect(mockState.asked).toHaveLength(0);
});
