const express = require("express");
const request = require("supertest");

const mockQuery = jest.fn();
const mockInput = jest.fn();
const mockRequest = {
  input: (...args) => {
    mockInput(...args);
    return mockRequest;
  },
  query: (...args) => mockQuery(...args),
};

jest.mock("../db", () => ({
  getPool: () => ({ request: () => mockRequest }),
  sql: {
    Int: "Int",
    Bit: "Bit",
    Decimal: () => "Decimal",
    NVarChar: () => "NVarChar",
  },
}));

jest.mock("../middleware/apiRateLimit", () => (req, res, next) => next());
jest.mock("../middleware/cache", () => ({ cache: () => (req, res, next) => next() }));
jest.mock("../middleware/requirePageRight", () => ({ requirePageRight: () => (req, res, next) => next() }));
jest.mock("../redis", () => ({ bumpCacheVersion: jest.fn(() => Promise.resolve()) }));
jest.mock("../services/unitLayout", () => ({ bumpFlatMasterCaches: jest.fn(() => Promise.resolve()) }));
jest.mock("../services/projectScope", () => ({
  setupScopeGuard: () => {},
  projectPredicate: (scope, col) => `${col} IN (10)`,
}));

const parkingMasterRouter = require("../routes/parkingMaster");

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId: 7 };
    next();
  });
  app.use("/api/parking-master", parkingMasterRouter);
  return app;
}

describe("parkingMaster routes", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockInput.mockReset();
  });

  it("GET /types returns canonical parking types", async () => {
    const res = await request(makeApp()).get("/api/parking-master/types");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toContain("Open");
  });

  it("GET / returns parking rates with slot and allotment counts", async () => {
    mockQuery.mockResolvedValueOnce({
      recordset: [
        {
          Id: 1,
          ProjectId: 10,
          ProjectName: "Skyline",
          CompanyId: 1,
          BlockId: null,
          BlockName: null,
          ParkingType: "Open",
          Charge: 200000,
          GstRate: 18,
          IsActive: 1,
          IsBlockOverride: 0,
          ActiveSlotCount: 15,
          ActiveAllotmentCount: 2,
          TotalAllotmentCount: 3,
          InUse: 1,
        },
      ],
    });
    const res = await request(makeApp()).get("/api/parking-master");
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].ActiveSlotCount).toBe(15);
    expect(res.body[0].ActiveAllotmentCount).toBe(2);
  });

  it("GET /:id/inspector returns rate, fallback/overrides, slots, and allotments", async () => {
    mockQuery
      .mockResolvedValueOnce({
        recordset: [{ Id: 5, ProjectId: 10, ProjectName: "Skyline", BlockId: 2, BlockName: "Tower A", ParkingType: "Covered", Charge: 300000, GstRate: 18, IsActive: 1, IsBlockOverride: 1 }],
      })
      .mockResolvedValueOnce({
        recordset: [{ Id: 1, Charge: 250000, GstRate: 18, IsActive: 1 }],
      })
      .mockResolvedValueOnce({
        recordset: [{ Id: 9, SlotNo: "P-101", BlockId: 2, BlockName: "Tower A", IsActive: 1, IsAllotted: 0 }],
      })
      .mockResolvedValueOnce({
        recordset: [{ Id: 4, BookingId: 12, SlotNo: "P-101", BookingNo: "BK-12", BookingStatus: "Confirmed", ApplicantName: "Asha", IsActive: 1, TotalAmount: 354000 }],
      });

    const res = await request(makeApp()).get("/api/parking-master/5/inspector");
    expect(res.status).toBe(200);
    expect(res.body.rate.Id).toBe(5);
    expect(res.body.projectFallback.Charge).toBe(250000);
    expect(res.body.slots).toHaveLength(1);
    expect(res.body.allotments).toHaveLength(1);
  });

  it("POST / validates negative Charge and rejects invalid payload", async () => {
    const res = await request(makeApp())
      .post("/api/parking-master")
      .send({ ProjectId: 10, ParkingType: "Open", Charge: -50, GstRate: 18 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/non-negative/i);
  });

  it("POST / creates a new parking rate and bumps caches", async () => {
    mockQuery
      .mockResolvedValueOnce({ recordset: [] })
      .mockResolvedValueOnce({ recordset: [{ Id: 22 }] });

    const res = await request(makeApp())
      .post("/api/parking-master")
      .send({ ProjectId: 10, BlockId: null, ParkingType: "Open", Charge: 180000, GstRate: 18, IsActive: true });

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(22);
  });

  it("PATCH /bulk-status updates multiple rates", async () => {
    mockQuery.mockResolvedValueOnce({ rowsAffected: [2] });
    const res = await request(makeApp())
      .patch("/api/parking-master/bulk-status")
      .send({ ids: [1, 2], isActive: false });

    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(2);
  });

  it("DELETE /:id blocks deletion when rate is in use", async () => {
    mockQuery.mockResolvedValueOnce({ recordset: [{ Cnt: 2 }] });
    const res = await request(makeApp()).delete("/api/parking-master/1");
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/allotted/i);
  });
});
