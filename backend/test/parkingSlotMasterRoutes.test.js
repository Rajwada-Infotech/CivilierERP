const express = require("express");
const request = require("supertest");

const mockQuery = jest.fn();
const mockInput = jest.fn();
const mockTxBegin = jest.fn(() => Promise.resolve());
const mockTxCommit = jest.fn(() => Promise.resolve());
const mockTxRollback = jest.fn(() => Promise.resolve());

const makeReq = () => ({
  input: (...args) => {
    mockInput(...args);
    return makeReq();
  },
  query: (...args) => mockQuery(...args),
});

const mockPool = {
  request: makeReq,
  transaction: () => ({
    begin: mockTxBegin,
    commit: mockTxCommit,
    rollback: mockTxRollback,
    request: makeReq,
  }),
};

jest.mock("../db", () => ({
  getPool: () => mockPool,
  sql: {
    Int: "Int",
    Bit: "Bit",
    NVarChar: () => "NVarChar",
  },
}));

const mockGetLockReason = jest.fn();
const mockGetHardBlockers = jest.fn();

jest.mock("../services/crmHierarchyLocks", () => ({
  getParkingSlotLockReason: (...args) => mockGetLockReason(...args),
  getParkingSlotHardDeleteBlockers: (...args) => mockGetHardBlockers(...args),
}));

jest.mock("../middleware/apiRateLimit", () => (req, res, next) => next());
jest.mock("../middleware/cache", () => ({ cache: () => (req, res, next) => next() }));
jest.mock("../middleware/requirePageRight", () => ({ requireAnyPageRight: () => (req, res, next) => next() }));
jest.mock("../redis", () => ({ bumpCacheVersion: jest.fn(() => Promise.resolve()) }));
jest.mock("../services/unitLayout", () => ({ bumpFlatMasterCaches: jest.fn(() => Promise.resolve()) }));
jest.mock("../services/projectScope", () => ({
  setupScopeGuard: () => {},
  projectPredicate: (_scope, col) => `${col} IN (10)`,
}));

const parkingSlotMasterRouter = require("../routes/parkingSlotMaster");

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId: 7 };
    next();
  });
  app.use("/api/parking-slot-master", parkingSlotMasterRouter);
  return app;
}

describe("parkingSlotMaster routes", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockInput.mockReset();
    mockGetLockReason.mockReset();
    mockGetHardBlockers.mockReset();
    mockTxBegin.mockClear();
    mockTxCommit.mockClear();
    mockTxRollback.mockClear();
  });

  it("GET / returns slots with applicable rate and lock metadata", async () => {
    mockQuery.mockResolvedValueOnce({
      recordset: [
        {
          Id: 1,
          ProjectId: 10,
          ProjectName: "Skyline",
          CompanyId: 1,
          BlockId: 2,
          BlockName: "Tower A",
          SlotNo: "P-101",
          ParkingType: "Open",
          IsActive: 1,
          ApplicableRateId: 4,
          ApplicableCharge: 200000,
          ApplicableGstRate: 18,
          IsBlockRateOverride: 0,
        },
      ],
    });
    const res = await request(makeApp()).get("/api/parking-slot-master");
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].ApplicableRateId).toBe(4);
  });

  it("GET /:id/inspector returns slot, applicableRate, and allotments", async () => {
    mockQuery
      .mockResolvedValueOnce({
        recordset: [{ Id: 11, ProjectId: 10, ProjectName: "Skyline", BlockId: 2, BlockName: "Tower A", SlotNo: "P-101", ParkingType: "Open", IsActive: 1 }],
      })
      .mockResolvedValueOnce({
        recordset: [{ Id: 4, Charge: 200000, GstRate: 18, IsActive: 1, IsBlockOverride: 0 }],
      })
      .mockResolvedValueOnce({
        recordset: [{ Id: 9, BookingId: 3, BookingNo: "BK-3", BookingStatus: "Confirmed", ApplicantName: "Riya", IsActive: 1, TotalAmount: 236000 }],
      });

    const res = await request(makeApp()).get("/api/parking-slot-master/11/inspector");
    expect(res.status).toBe(200);
    expect(res.body.slot.SlotNo).toBe("P-101");
    expect(res.body.applicableRate.Charge).toBe(200000);
    expect(res.body.allotments).toHaveLength(1);
  });

  it("POST / validates SlotNo and creates slot", async () => {
    const bad = await request(makeApp())
      .post("/api/parking-slot-master")
      .send({ ProjectId: 10, SlotNo: "", ParkingType: "Open" });
    expect(bad.status).toBe(400);

    mockQuery
      .mockResolvedValueOnce({ recordset: [] })
      .mockResolvedValueOnce({ recordset: [{ Id: 30 }] });

    const ok = await request(makeApp())
      .post("/api/parking-slot-master")
      .send({ ProjectId: 10, BlockId: null, SlotNo: "P-105", ParkingType: "Open", IsActive: true });
    expect(ok.status).toBe(200);
    expect(ok.body.id).toBe(30);
  });

  it("PATCH /bulk-status updates unlocked slots", async () => {
    mockQuery.mockResolvedValueOnce({ rowsAffected: [2] });
    const res = await request(makeApp())
      .patch("/api/parking-slot-master/bulk-status")
      .send({ ids: [1, 2, 3], isActive: false });
    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(2);
    expect(res.body.skippedLocked).toBe(1);
  });

  it("PATCH /:id/status blocks locked slot", async () => {
    mockQuery.mockResolvedValueOnce({ recordset: [{ SlotNo: "P-101" }] });
    mockGetLockReason.mockResolvedValueOnce("is booked (BK-10)");
    const res = await request(makeApp())
      .patch("/api/parking-slot-master/1/status")
      .send({ isActive: false });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/booked/i);
  });

  it("POST /bulk creates missing slots and skips existing active ones", async () => {
    mockQuery
      .mockResolvedValueOnce({
        recordset: [{ Id: 1, SlotNo: "P-01", IsActive: 1 }],
      })
      .mockResolvedValueOnce({ rowsAffected: [1] });

    const res = await request(makeApp())
      .post("/api/parking-slot-master/bulk")
      .send({ ProjectId: 10, BlockId: null, ParkingType: "Open", SlotNumbers: ["P-01", "P-02"], IsActive: true });

    expect(res.status).toBe(200);
    expect(res.body.createdCount).toBe(1);
    expect(res.body.skippedExisting).toBe(1);
  });

  it("PATCH /bulk-assign updates BlockId and ParkingType on unlocked slots", async () => {
    mockQuery
      .mockResolvedValueOnce({ recordset: [{ Id: 5, ProjectId: 10 }] })
      .mockResolvedValueOnce({ rowsAffected: [2] });

    const res = await request(makeApp())
      .patch("/api/parking-slot-master/bulk-assign")
      .send({ ids: [1, 2], BlockId: 5, ParkingType: "Covered" });

    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(2);
    expect(res.body.skipped).toBe(0);
  });

  it("DELETE /:id blocks slot with historical allotments", async () => {
    mockQuery.mockResolvedValueOnce({ recordset: [{ SlotNo: "P-101" }] });
    mockGetLockReason.mockResolvedValueOnce(null);
    mockGetHardBlockers.mockResolvedValueOnce("has historical allotment records");
    const res = await request(makeApp()).delete("/api/parking-slot-master/1");
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/historical/i);
  });
});
