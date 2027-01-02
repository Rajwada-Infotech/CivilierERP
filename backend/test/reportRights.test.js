process.env.NODE_ENV = "test";
// Reports Rights: a report's own right opens that report at /api/reports/run/<id>, and nothing else. DB and rights are faked.
const mockState = { rights: [] };
jest.mock("../db", () => ({ sql: require("mssql"), getPool: () => { throw new Error("no database in this test"); } })); // the real one needs settings CI doesn't have
jest.mock("../middleware/permissions", () => ({ ...jest.requireActual("../middleware/permissions"), getEffectivePagePermissions: async () => mockState.rights }));
const express = require("express");
const { REPORTS, reportRight, runReport } = require("../middleware/reportRights");
const { requirePageRight, requireAnyPageRight, hasAnyPageAction } = require("../middleware/requirePageRight");

let server;
beforeAll((done) => {
  const app = express();
  app.use((q, s, n) => { q.user = { userId: 7, role: "staff", roleId: 3 }; n(); });
  app.use("/api", runReport);
  // Stands for every list behind a report: asks for a page's right, and says what it was asked.
  app.use("/api", requirePageRight("some-page", "view"), requireAnyPageRight(["other-page"], "view"), async (q, s) => s.json({ at: q.baseUrl + q.path, query: q.query, extra: await hasAnyPageAction(q, "crm-spend", ["view"]) }));
  server = app.listen(0, () => done());
});
afterAll((done) => { server.close(done); });

const get = async (path, rights, method = "GET") => {
  mockState.rights = rights.map((page) => ({ page, actions: ["view"] }));
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method });
  return { status: r.status, body: await r.json() };
};

test("every report needs its own right, and it is enough", async () => {
  for (const [id, report] of Object.entries(REPORTS)) {
    const others = Object.keys(REPORTS).filter((x) => x !== id).map(reportRight);
    expect((await get(`/reports/run/${id}`, ["reports", "some-page", "other-page", ...others])).status).toBe(403);
    const { status, body } = await get(`/reports/run/${id}?q=a%26b`, [reportRight(id)]);
    expect([id, status, body.at, body.query]).toEqual([id, 200, report.path, { q: "a&b", ...report.only }]);
    expect(body.extra).toBe(false); // other rights stay as they are: no spending, own figures only
  }
});

test("a report's limits can't be asked away, and its right doesn't open the page", async () => {
  const right = [reportRight("pending-payment")];
  expect((await get("/reports/run/pending-payment?status=Approved&status=Paid", right)).body.query).toEqual({ status: "Pending" });
  expect((await get("/new-payment", right)).status).toBe(403);
});

test("only the addresses a report reads, and only reading", async () => {
  const right = [reportRight("vendor-ledger-report"), reportRight("payment-register")];
  expect((await get("/reports/run/vendor-ledger-report/12/summary?from=2026-04-01", right)).body).toMatchObject({ at: "/api/vendor-ledger/12/summary", query: { from: "2026-04-01" } });
  for (const at of ["/all-transactions", "/search", "/12/transactions"]) expect((await get(`/reports/run/vendor-ledger-report${at}`, right)).body.at).toBe(`/api/vendor-ledger${at}`);
  expect((await get("/reports/run/vendor-ledger-report/12/other", right)).status).toBe(404);
  expect((await get("/reports/run/payment-register/12", right)).status).toBe(404);
  expect((await get("/reports/run/payment-register", right, "POST")).status).toBe(404);
  for (const id of ["nothing", "constructor", "__proto__"]) expect((await get(`/reports/run/${id}`, right)).status).not.toBe(200);
});
