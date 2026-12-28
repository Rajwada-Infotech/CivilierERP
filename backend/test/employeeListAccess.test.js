process.env.NODE_ENV = "test";
// GET /api/employee-master: who may read the list, and what they see. DB, cache and rights are faked.
const mockState = { rights: [] };
jest.mock("../middleware/permissions", () => ({ getEffectivePagePermissions: async () => mockState.rights }));
jest.mock("../middleware/cache", () => ({ cache: () => (q, s, n) => n() }));
jest.mock("../middleware/apiRateLimit", () => (q, s, n) => n());
jest.mock("../redis", () => ({ bumpCacheVersion: async () => {} }));
jest.mock("../db", () => {
  const row = { EmployeeId: 5, EmployeeName: "A", CTCAmount: 12000, PAN: "ABCDE1234F", Aadhaar: "1", BankAccountNumber: "99", BankIFSC: "", UAN: null, Address: "x", Mobile: "9", IsActive: true };
  class Request { input() { return this; } query(t) { return Promise.resolve({ recordset: /PageDefinitions/.test(t) ? [] : /COL_LENGTH|OBJECT_ID/.test(t) && !/EmployeeName/.test(t) ? [{}] : [{ ...row }] }); } }
  return { sql: { ...jest.requireActual("mssql"), Request }, getPool: () => ({ request: () => new Request() }) };
});
const express = require("express"), http = require("http");
let server;
beforeAll((done) => {
  const app = express();
  app.use((q, s, n) => { q.user = { userId: 7, role: "staff", roleId: 3 }; n(); });
  app.use(require("../routes/employeeMaster"));
  server = http.createServer(app).listen(0, done);
});
afterAll((done) => { server.closeAllConnections(); server.close(() => done()); });
const get = async (page) => { mockState.rights = page ? [{ page, actions: ["view"] }] : []; const r = await fetch(`http://127.0.0.1:${server.address().port}/`); return { code: r.status, body: await r.json() }; };

test("no right: refused", async () => { expect((await get(null)).code).toBe(403); expect((await get("item-master")).code).toBe(403); });
test("Employee Master right: everything", async () => {
  const r = await get("employee-master");
  expect(r.code).toBe(200);
  expect(r.body[0]).toMatchObject({ PAN: "ABCDE1234F", BankAccountNumber: "99", Address: "x" });
});
test.each(["hr-payroll-dashboard", "salary-calculation"])("%s: numbers hidden, personal details left out", async (page) => {
  const r = await get(page);
  expect(r.body[0]).toMatchObject({ EmployeeName: "A", CTCAmount: 12000, PAN: "Hidden", Aadhaar: "Hidden", BankAccountNumber: "Hidden", BankIFSC: null, UAN: null, Address: null, Mobile: null });
});
