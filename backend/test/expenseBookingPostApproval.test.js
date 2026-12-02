process.env.NODE_ENV = "test";

const express = require("express");
const request = require("supertest");

const mockState = {
  allowPostApproval: false,
  reverseCalled: false,
  recordStatus: "Approved",
};

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/routePermission", () => ({
  checkPermissionForMethod: () => (_req, _res, next) => next(),
}));
jest.mock("../middleware/requirePageRight", () => ({
  requirePageRight: () => (_req, _res, next) => next(),
}));
jest.mock("../middleware/permissions", () => ({
  resolveAllowPostApproval: jest.fn(async () => mockState.allowPostApproval),
}));
jest.mock("../services/projectScope", () => ({
  projectPredicate: () => "",
  projectParamGuard: () => (_req, _res, next) => next(),
  ebResolvedProjectSql: () => "NULL",
  assertProjectRawAllowed: async () => true,
}));
jest.mock("../services/projectVisibility", () => ({
  assertProjectVisibleToCompany: async () => {},
}));
jest.mock("../services/approvalService", () => ({
  transition: jest.fn(async () => {}),
  getRecordStatus: jest.fn(async () => mockState.recordStatus),
}));
jest.mock("../services/amendmentLog", () => ({
  snapshotRow: jest.fn(async () => ({ EAmount: 100 })),
  recordAmendment: jest.fn(async () => {}),
}));
jest.mock("../services/generalLedger", () => ({
  reversePostingBySource: jest.fn(async () => {
    mockState.reverseCalled = true;
  }),
}));
jest.mock("../services/tds", () => ({
  calculateTds: () => 0,
  computeAdvanceTdsCover: async () => ({ blocked: false, covered: 0, tdsAmount: 0 }),
}));
jest.mock("../utils/materialChainGuard", () => ({
  downstreamOfExpenseBooking: async () => null,
}));
jest.mock("../utils/syncBillStatus", () => ({
  syncBillStatus: async () => {},
}));
jest.mock("../redis", () => ({
  bumpCacheVersion: async () => {},
}));
jest.mock("../db", () => {
  const sql = require("mssql");
  const makeRequest = () => {
    const req = {
      input: () => req,
      query: async (text) => {
        if (/COL_LENGTH/i.test(text)) return { recordset: [{ colLen: null }] };
        if (/UPDATE dbo\.ExpenseBooking/i.test(text)) {
          return { recordset: [{ Eid: 1 }], rowsAffected: [1] };
        }
        return { recordset: [], rowsAffected: [1] };
      },
    };
    return req;
  };
  return {
    sql,
    getPool: () => ({ request: makeRequest }),
  };
});

const router = require("../routes/expenseBooking");
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { userId: 7, id: 7, role: "accountant", roleId: 5, email: "acc@test.com" };
  next();
});
app.use("/api/expense-booking", router);

describe("PUT /api/expense-booking/:id — Post Approval enforcement", () => {
  beforeEach(() => {
    mockState.allowPostApproval = false;
    mockState.reverseCalled = false;
    mockState.recordStatus = "Approved";
  });

  const validBody = {
    EDocumentType: "Expense",
    EDocDate: "2026-12-01",
    ECompanyId: 1,
    EName: "Vendor A",
    EAmount: 1000,
    ENetAmount: 1000,
  };

  it("blocks editing an Approved Expense Booking with 403 and does not reverse GL when post-approval is denied", async () => {
    const res = await request(app).put("/api/expense-booking/1").send(validBody);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/post approval/i);
    expect(mockState.reverseCalled).toBe(false);
  });

  it("proceeds to reverse GL and update when post-approval is granted", async () => {
    mockState.allowPostApproval = true;
    const res = await request(app).put("/api/expense-booking/1").send(validBody);
    expect(mockState.reverseCalled).toBe(true);
    expect(res.status).not.toBe(403);
  });
});
