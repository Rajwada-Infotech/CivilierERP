process.env.NODE_ENV = "test";

const express = require("express");
const request = require("supertest");

const mockState = {
  dupeFound: false,
  rowsAffected: 1,
  terms: [
    { TermID: 1, TermName: "Booking 10%", ValueType: "percent", TermValue: 10, CreditDays: 0, IsActive: 1 },
  ],
};

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/cache", () => ({
  cache: () => (_req, _res, next) => next(),
}));
jest.mock("../redis", () => ({
  bumpCacheVersion: jest.fn(async () => {}),
}));
jest.mock("../services/unitLayout", () => ({
  bumpFlatMasterCaches: jest.fn(async () => {}),
}));
jest.mock("../middleware/requirePageRight", () => ({
  requirePageRight: () => (_req, _res, next) => next(),
}));
jest.mock("../db", () => {
  const sql = require("mssql");
  const makeRequest = () => {
    const req = {
      input: () => req,
      query: async (text) => {
        if (/FROM sys\.columns/i.test(text)) return { recordset: [{ found: 1 }] };
        if (/SELECT TermID FROM dbo\.PaymentTermMaster WHERE LOWER/i.test(text)) {
          return { recordset: mockState.dupeFound ? [{ TermID: 99 }] : [] };
        }
        if (/SELECT TermID, TermName, ValueType, TermValue FROM dbo\.PaymentTermMaster/i.test(text)) {
          return { recordset: mockState.terms };
        }
        if (/UPDATE dbo\.PaymentTermMaster[\s\S]*WHERE TermID IN/i.test(text)) {
          return { recordset: [], rowsAffected: [mockState.rowsAffected] };
        }
        if (/UPDATE dbo\.PaymentTermMaster[\s\S]*SET IsActive = @IsActive/i.test(text)) {
          return { recordset: [], rowsAffected: [mockState.rowsAffected] };
        }
        return { recordset: mockState.terms, rowsAffected: [1] };
      },
    };
    return req;
  };
  return { sql, getPool: () => ({ request: makeRequest }) };
});

const router = require("../routes/paymentPlanMaster");
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { userId: 1, role: "admin" };
  next();
});
app.use("/api/payment-plan-master", router);

describe("paymentPlanMaster routes — validation, duplicate guard & status toggles", () => {
  beforeEach(() => {
    mockState.dupeFound = false;
    mockState.rowsAffected = 1;
  });

  it("POST rejects percent > 100 and duplicate TermName", async () => {
    const tooHigh = await request(app)
      .post("/api/payment-plan-master")
      .send({ TermName: "Over 100", ValueType: "percent", TermValue: 120 });
    expect(tooHigh.status).toBe(400);

    mockState.dupeFound = true;
    const dupe = await request(app)
      .post("/api/payment-plan-master")
      .send({ TermName: "Booking 10%", ValueType: "percent", TermValue: 10 });
    expect(dupe.status).toBe(409);
  });

  it("PATCH /bulk-status and /:id/status update term status atomically", async () => {
    mockState.rowsAffected = 2;
    const bulk = await request(app)
      .patch("/api/payment-plan-master/bulk-status")
      .send({ Ids: [1, 2], IsActive: false });
    expect(bulk.status).toBe(200);
    expect(bulk.body).toEqual({ message: "2 terms deactivated", updatedCount: 2, IsActive: false });

    mockState.rowsAffected = 1;
    const single = await request(app)
      .patch("/api/payment-plan-master/1/status")
      .send({ IsActive: true });
    expect(single.status).toBe(200);
    expect(single.body).toEqual({ message: "Term activated", IsActive: true });
  });
});
