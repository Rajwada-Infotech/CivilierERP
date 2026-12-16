process.env.NODE_ENV = "test";

// Demands: figures limited to the user's projects and overdue by the one on-account rule. Receipts: the status shown.
const mockQueries = [];

jest.mock("../db", () => ({
  sql: require("mssql"),
  getPool: () => ({
    request() {
      const r = {
        input() { return r; },
        async query(q) {
          mockQueries.push(q);
          if (/AS OverdueShort/.test(q) && !/OFFSET @offset/.test(q)) {
            return { recordset: [
              { AmountDue: 100, AmountPaid: 0, DemandStatus: "Demanded", IsOverdue: 1, OverdueShort: 30 },
              { AmountDue: 200, AmountPaid: 0, DemandStatus: "Pending", IsOverdue: 0, OverdueShort: 0 },
            ] };
          }
          return { recordset: [] };
        },
      };
      return r;
    },
  }),
}));
jest.mock("../redis", () => new Proxy({}, { get: () => async () => null }));
jest.mock("../socket", () => ({ getIo: () => null }));
jest.mock("../middleware/auth", () => (req, _res, next) => { req.user = { userId: 7, id: 7, role: "sales", email: "a@b.c" }; next(); });
jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/requirePageRight", () => {
  const pass = () => (req, _res, next) => { req.projectScope = [16]; next(); };
  return { requirePageRight: pass, requireAnyPageRight: pass };
});

const express = require("express");
const request = require("supertest");
const router = require("../routes/crmPayments");
const { deriveStatus } = require("../services/moneyReceiptPdf");

const app = express();
app.use(express.json());
app.use("/", router);

beforeEach(() => { mockQueries.length = 0; });

describe("the Demands page", () => {
  const load = () => request(app).get("/demands?page=1&pageSize=25");
  const summaryQuery = () => mockQueries.find((q) => /AS OverdueShort/.test(q) && !/OFFSET @offset/.test(q));

  test("the counts and amounts stay inside the user's projects, like the list", async () => {
    await load();
    expect(mockQueries.find((q) => /OFFSET @offset/.test(q))).toContain("b.ProjectId IN (16)");
    expect(summaryQuery()).toContain("b.ProjectId IN (16)");
  });

  test("overdue counts only the money still missing, not the milestone's whole amount", async () => {
    const r = await load();
    expect(r.body.summary).toMatchObject({ overdueCount: 1, overdueAmount: 30, demandedAmount: 100, pendingAmount: 200 });
    expect(r.body.total).toBe(2);
  });

  test("money held on account is part of the overdue test", async () => {
    await load();
    expect(summaryQuery()).toMatch(/CROSS APPLY \(SELECT[\s\S]*AS Upto[\s\S]*AS MoneyIn\) cov/);
    expect(summaryQuery()).toContain("cov.Upto > cov.MoneyIn + 0.009");
  });
});

describe("Demands: sorting, Raise all and Undo", () => {
  const listQuery = () => mockQueries.find((q) => /OFFSET @offset/.test(q));

  test.each(["ApplicantName", "BookingNo", "MilestoneName", "DueDate", "AmountDue", "DemandNo", "Balance"])("sorting by %s names no column twice", async (key) => {
    await request(app).get(`/demands?page=1&pageSize=25&sortKey=${key}&sortDir=desc`);
    const cols = listQuery().match(/ORDER BY ([^\n]*?) OFFSET/s)?.[1] ?? listQuery().split("ORDER BY ").pop().split("OFFSET")[0];
    expect(cols.match(/b\.BookingNo/g)).toHaveLength(1);
    if (key === "BookingNo") expect(cols).toContain("b.BookingNo DESC");
    if (key === "Balance") expect(cols).toContain("cov.Upto");
  });

  test("Raise all takes the page's filters, or none, and only milestones that are due", async () => {
    for (const body of [{}, { projectId: "16" }, { companyId: "1", milestoneName: "Slab" }, { projectName: "" }]) {
      expect((await request(app).post("/demands/bulk").send(body)).status).toBe(200);
    }
    for (const q of mockQueries.filter((x) => /SELECT m\.Id, m\.BookingId/.test(x))) {
      expect(q).toContain("m.DueDate IS NULL OR m.DueDate <= CAST(SYSDATETIME() AS DATE)");
      expect(q).toContain("b.ProjectId IN (16)");
    }
  });

  test("each demand carries its receipts and its live invoice, and is found by either number", async () => {
    await request(app).get("/demands?page=1&pageSize=25&search=INV-1");
    const q = listQuery();
    expect(q).toContain("AS ReceiptNos");
    expect(q).toMatch(/i\.Status <> 'Void' AND \(i\.MilestoneId = m\.Id OR i\.InvoiceType = 'Final'\)/);
    expect(q).toContain("r.ReceiptNo LIKE @q");
    expect(q).toContain("i.InvoiceNo LIKE @q");
  });

  test("the hourly run leaves a demand that was undone by hand", async () => {
    await require("../services/crmDemandScheduler").runDueDemandCheck();
    expect(mockQueries.find((q) => /m\.DueDate IS NOT NULL/.test(q))).toContain("m.DemandUndoneAt IS NULL");
  });
});

describe("the status a money receipt shows", () => {
  test.each([
    ["Pending", null, "Pending"],
    ["Pending", "Pending", "Pending"],
    ["Pending", "Approved", "Approved"],
    ["Pending", "Rejected", "Bounced"],
    ["Approved", "Approved", "Approved"],
    ["Approved", null, "Approved"],
    ["Approved", "Rejected", "Bounced"], // Finance rejected it: that money never came in
    ["Bounced", "Approved", "Bounced"], // Finance approved it, then the cheque failed
  ])("receipt %s, Finance %s: %s", (mr, rp, shown) => {
    expect(deriveStatus(mr, rp)).toBe(shown);
  });
});
