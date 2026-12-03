process.env.NODE_ENV = "test";

const express = require("express");
const request = require("supertest");

const mockState = {
  lockReason: null,
  hardBlockers: null,
  blockMatchesProject: true,
  rowsAffected: 1,
  listRows: [
    {
      Id: 101,
      ProjectId: 10,
      ProjectName: "Skyline",
      BlockId: 5,
      BlockName: "Tower A",
      UnitName: "A-101",
      FloorNo: 1,
      UnitType: "2 BHK",
      UnitKind: "FLAT",
      UnitKindName: "Flat",
      IsActive: 1,
      LockApplicationNo: "APP-77",
      InheritedPlanNames: "CLP",
      InheritedPlanSource: "block",
      RoomCount: 4,
    },
  ],
};

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/cache", () => ({
  cache: () => (_req, _res, next) => next(),
}));
jest.mock("../redis", () => ({
  bumpCacheVersion: jest.fn(async () => {}),
}));
jest.mock("../middleware/requirePageRight", () => ({
  requirePageRight: () => (_req, _res, next) => next(),
  requireAnyPageRight: () => (_req, _res, next) => next(),
}));
jest.mock("../utils/auditLog", () => ({
  logAudit: jest.fn(async () => {}),
}));
jest.mock("../services/projectScope", () => ({
  setupScopeGuard: () => {},
  projectPredicate: () => "",
}));
jest.mock("../services/crmHierarchyLocks", () => ({
  getUnitLockReason: jest.fn(async () => mockState.lockReason),
  getUnitHardDeleteBlockers: jest.fn(async () => mockState.hardBlockers),
}));
jest.mock("../services/crmEntityCreation", () => ({
  getApplicablePaymentPlans: async () => [{ Id: 11, PlanName: "CLP" }],
}));
jest.mock("../services/unitLayout", () => ({
  LayoutValidationError: class extends Error {},
  resolveUnitTypeInput: async () => ({ layoutTypeId: 1, unitType: "2 BHK" }),
  syncUnitRooms: async () => null,
  removeUnitRoomsForDelete: async () => null,
  removeOverridesFor: async () => {},
  moveUnitOverrides: async () => {},
  bumpFlatMasterCaches: jest.fn(async () => {}),
}));
jest.mock("../db", () => {
  const sql = require("mssql");
  const makeRequest = () => {
    const req = {
      input: () => req,
      query: async (text) => {
        if (/SELECT Id FROM dbo\.BlockMaster WHERE Id = @bid AND ProjectId = @pid/i.test(text)) {
          return { recordset: mockState.blockMatchesProject ? [{ Id: 5 }] : [] };
        }
        if (/WHERE u\.Id = @uid/i.test(text)) {
          return {
            recordset: [
              {
                Id: 101,
                ProjectId: 10,
                BlockId: 5,
                UnitName: "A-101",
                FloorNo: 1,
                UnitType: "2 BHK",
                UnitKind: "FLAT",
                UnitKindName: "Flat",
                IsCommercial: 0,
                IsActive: 1,
                ProjectName: "Skyline",
                BlockName: "Tower A",
                SpecCarpetAreaSqFt: 900,
                SpecSuperBuiltUpAreaSqFt: 1300,
                SpecBaseRatePerSqFt: 6000,
              },
            ],
          };
        }
        if (/FROM dbo\.UnitMaster u/i.test(text)) {
          return { recordset: mockState.listRows };
        }
        if (/FROM dbo\.RoomMaster r/i.test(text)) {
          return {
            recordset: [
              { Id: 1, RoomName: "Bedroom 1", Floor: "1", IsActive: 1, HasWork: 1 },
              { Id: 2, RoomName: "Hall Room", Floor: "1", IsActive: 1, HasWork: 0 },
            ],
          };
        }
        if (/AS TotalChains/i.test(text)) {
          return { recordset: [{ TotalChains: 3 }] };
        }
        if (/SELECT Id FROM dbo\.UnitMaster[\s\S]*WHERE Id IN/i.test(text)) {
          return { recordset: mockState.authorizedRows ?? [{ Id: 101 }, { Id: 102 }] };
        }
        if (/UPDATE dbo\.UnitMaster[\s\S]*SET IsActive = @IsActive/i.test(text)) {
          return { recordset: [], rowsAffected: [mockState.rowsAffected] };
        }
        return { recordset: [], rowsAffected: [1] };
      },
    };
    return req;
  };
  return { sql, getPool: () => ({ request: makeRequest }) };
});

const unitRouter = require("../routes/unitMaster");
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { userId: 1, role: "admin" };
  next();
});
app.use("/api/unit-master", unitRouter);

describe("unitMaster routes — sync, inspector, lock-guarded status & bulk status", () => {
  beforeEach(() => {
    mockState.lockReason = null;
    mockState.hardBlockers = null;
    mockState.blockMatchesProject = true;
    mockState.rowsAffected = 1;
  });

  it("GET /api/unit-master returns application lock, inherited plans & room count", async () => {
    const res = await request(app).get("/api/unit-master");
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({
      Id: 101,
      UnitName: "A-101",
      LockApplicationNo: "APP-77",
      InheritedPlanNames: "CLP",
      RoomCount: 4,
    });
  });

  it("POST /api/unit-master rejects mismatched Block -> Project or blank UnitName", async () => {
    const emptyName = await request(app)
      .post("/api/unit-master")
      .send({ ProjectId: 10, BlockId: 5, UnitName: "  ", FloorNo: 1 });
    expect(emptyName.status).toBe(400);

    mockState.blockMatchesProject = false;
    const mismatch = await request(app)
      .post("/api/unit-master")
      .send({ ProjectId: 10, BlockId: 99, UnitName: "A-105", FloorNo: 1 });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error).toMatch(/does not belong/i);
  });

  it("PATCH /api/unit-master/:id/status refuses deactivation with 409 when locked", async () => {
    mockState.lockReason = "has an active booking (BK-101)";
    const locked = await request(app).patch("/api/unit-master/101/status").send({ IsActive: false });
    expect(locked.status).toBe(409);

    mockState.lockReason = null;
    const ok = await request(app).patch("/api/unit-master/101/status").send({ IsActive: false });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ message: "Unit deactivated", IsActive: false });
  });

  it("PATCH /api/unit-master/bulk-status updates batches atomically unless locked", async () => {
    mockState.lockReason = "is currently on hold";
    mockState.authorizedRows = [{ Id: 101 }];
    const blocked = await request(app).patch("/api/unit-master/bulk-status").send({ Ids: [101], IsActive: false });
    expect(blocked.status).toBe(409);

    // Out-of-scope units return 404 even if locked
    mockState.authorizedRows = [];
    const outOfScope = await request(app).patch("/api/unit-master/bulk-status").send({ Ids: [999], IsActive: false });
    expect(outOfScope.status).toBe(404);

    mockState.authorizedRows = [{ Id: 101 }, { Id: 102 }];
    mockState.lockReason = null;
    mockState.rowsAffected = 2;
    const ok = await request(app).patch("/api/unit-master/bulk-status").send({ Ids: [101, 102], IsActive: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ message: "2 units activated", updatedCount: 2, IsActive: true });
  });

  it("GET /api/unit-master/:id/inspector returns rooms, DPR chain count & pricing matrix", async () => {
    const res = await request(app).get("/api/unit-master/101/inspector");
    expect(res.status).toBe(200);
    expect(res.body.areasAndPricing.indicativeBaseValue).toBe(7_800_000);
    expect(res.body.rooms).toMatchObject({ totalActive: 2, withWork: 1 });
    expect(res.body.dprChainCount).toBe(3);
  });
});
