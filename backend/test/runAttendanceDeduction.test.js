process.env.NODE_ENV = "test";
// The "Attendance deduction" button (whole run): who may press it, and when it is refused. DB and rights are faked.
const mockState = { rights: [], status: "Processed", writes: [], commits: 0, rollbacks: 0 };
jest.mock("../middleware/permissions", () => ({ getEffectivePagePermissions: async () => mockState.rights }));
jest.mock("../middleware/apiRateLimit", () => (q, s, n) => n());
jest.mock("../db", () => {
  class Request {
    input() { return this; }
    query(t) {
      if (/UPDATE d SET/.test(t)) { mockState.writes.push(t); return Promise.resolve({ recordset: [{ employees: 2, amount: 300 }] }); }
      if (/FROM dbo\.PayrollRun WITH/.test(t)) return Promise.resolve({ recordset: mockState.status ? [{ Status: mockState.status }] : [] });
      return Promise.resolve({ recordset: [] });
    }
  }
  const tx = { begin: async () => {}, commit: async () => { mockState.commits++; }, rollback: async () => { mockState.rollbacks++; }, request: () => new Request() };
  return { sql: { ...jest.requireActual("mssql"), Request }, getPool: () => ({ request: () => new Request(), transaction: () => tx }) };
});
const express = require("express"), http = require("http");
let server;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use((q, s, n) => { q.user = { userId: 7, role: "staff", roleId: 3 }; n(); });
  app.use(require("../routes/payrollRun"));
  server = http.createServer(app).listen(0, done);
});
afterAll((done) => { server.closeAllConnections(); server.close(() => done()); });
beforeEach(() => Object.assign(mockState, { rights: [{ page: "payroll-run", actions: ["view", "edit"] }], status: "Processed", writes: [], commits: 0, rollbacks: 0 }));
const post = async (body) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/9/attendance-deductions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { code: r.status, body: await r.json() };
};
const apply = { action: "apply", categories: ["Absent", "Late"] };

test("applies on a processed run", async () => {
  expect(await post(apply)).toEqual({ code: 200, body: { employees: 2, amount: 300, belowZero: [] } });
  expect(mockState).toMatchObject({ commits: 1, rollbacks: 0 });
});
test("view right only: refused", async () => {
  mockState.rights = [{ page: "payroll-run", actions: ["view"] }];
  expect((await post(apply)).code).toBe(403);
  expect(mockState.writes).toHaveLength(0);
});
test.each([["Locked", 400], ["Approved", 400], ["Draft", 400], [null, 404]])("run is %s: refused, nothing written", async (status, code) => {
  mockState.status = status;
  expect((await post(apply)).code).toBe(code);
  expect(mockState).toMatchObject({ writes: [], commits: 0, rollbacks: 1 });
});
test.each([[{ action: "apply", categories: [] }], [{ action: "apply", categories: ["Other"] }], [{ action: "apply", categories: ["x') --"] }], [{ action: "apply", categories: "Absent" }], [{ categories: ["Absent"] }]])("bad request %j", async (body) => {
  expect((await post(body)).code).toBe(400);
  expect(mockState.writes).toHaveLength(0);
});
