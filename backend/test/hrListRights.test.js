process.env.NODE_ENV = "test";
// Reading the HR lists needs View on a page that shows them. DB and rights are faked.
const mockState = { rights: [] };
jest.mock("../middleware/permissions", () => ({ getEffectivePagePermissions: async () => mockState.rights }));
jest.mock("../middleware/apiRateLimit", () => (q, s, n) => n());
jest.mock("../middleware/cache", () => ({ cache: () => (q, s, n) => n() }));
jest.mock("../db", () => {
  const r = { input: () => r, query: async () => ({ recordset: [], recordsets: [[]], rowsAffected: [0] }) };
  return { sql: jest.requireActual("mssql"), getPool: () => ({ request: () => r }) };
});
const express = require("express");

const ALO = ["attendance-leave-overtime"];
const LISTS = [
  ["incentiveRecord", "GET", "/", ["incentive"]],
  ["salaryStructure", "GET", "/", ["salary-structure"]],
  ["salaryStructure", "GET", "/families", ["salary-structure", "employee-master"]],
  ["salaryStructure", "POST", "/validate", ["salary-structure"]],
  ["salaryStructure", "POST", "/calculate", ["salary-structure"]],
  ["offerLetter", "GET", "/", ["offer-letter-joining"]],
  ["offerLetter", "GET", "/template", ["offer-letter-joining"]],
  ["offerLetter", "GET", "/unlinked-employees", ["employee-master"]],
  ["candidateMaster", "GET", "/", ["candidate-master", "interview", "offer-letter-joining"]],
  ["interview", "GET", "/", ["interview"]],
  ["leaveRecord", "GET", "/", ALO],
  ["leaveRecord", "GET", "/settings", ALO],
  ["overtimeRecord", "GET", "/", ALO],
  ["attendanceRecord", "GET", "/", ALO],
];

let server;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use((q, s, n) => { q.user = { userId: 7, role: "staff", roleId: 3, name: "Staff" }; n(); });
  for (const f of new Set(LISTS.map((l) => l[0]))) app.use(`/${f}`, require(`../routes/${f}`));
  server = app.listen(0, () => done());
});
afterAll((done) => { server.close(done); });
beforeEach(() => { jest.spyOn(console, "error").mockImplementation(() => {}); });

const call = async (file, method, path, rights) => {
  mockState.rights = rights;
  const r = await fetch(`http://127.0.0.1:${server.address().port}/${file}${path}`, { method, headers: { "Content-Type": "application/json" }, body: method === "POST" ? "{}" : undefined });
  return r.status;
};

test.each(LISTS)("%s %s %s", async (file, method, path, pages) => {
  expect(await call(file, method, path, [])).toBe(403);
  expect(await call(file, method, path, [{ page: "hr-payroll-dashboard", actions: ["view"] }])).toBe(403);
  for (const page of pages) expect(await call(file, method, path, [{ page, actions: ["view"] }])).not.toBe(403);
});
