process.env.NODE_ENV = "test";

const express = require("express");
const request = require("supertest");

const mockState = {
  rowsAffected: 1,
  lockReason: null,
  hardBlockers: null,
  listRows: [
    {
      Id: 5,
      ProjectId: 10,
      ProjectName: "Skyline",
      BlockName: "Tower A",
      IsActive: 1,
      UnitCount: 8,
      BookedUnits: 2,
      HeldUnits: 1,
      AvailableUnits: 5,
      ParkingSlotCount: 4,
      AllottedParkingCount: 1,
      FloorCount: 4,
      SpecCount: 1,
      SpecUnitTypeCount: 2,
      InheritedPlanNames: "CLP",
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
}));
jest.mock("../services/projectScope", () => ({
  setupScopeGuard: () => {},
  projectPredicate: () => "",
  crmProjectGuards: () => {},
  crmViaBookingSql: () => "",
}));
jest.mock("../services/crmEntityCreation", () => ({
  getApplicablePaymentPlans: async () => [{ Id: 11, PlanName: "CLP", BookingAmount: 100000 }],
}));
jest.mock("../services/crmHierarchyLocks", () => ({
  getBlockLockReason: jest.fn(async () => mockState.lockReason),
  getBlockHardDeleteBlockers: jest.fn(async () => mockState.hardBlockers),
  deleteGuardMessage: (_kind, label, reason) => `Cannot delete ${label} because it ${reason}`,
}));
jest.mock("../services/unitLayout", () => ({
  resolveLayoutType: async () => null,
  bumpFlatMasterCaches: jest.fn(async () => {}),
  removeOverridesFor: jest.fn(async () => {}),
}));
jest.mock("../services/typeGuard", () => ({
  typeImpact: jest.fn(async () => ""),
  layoutConflict: jest.fn(async () => mockState.layoutClash ?? null),
}));
jest.mock("../db", () => {
  const sql = require("mssql");
  const makeRequest = () => {
    const req = {
      input: () => req,
      query: async (text) => {
        if (/SELECT Id, ProjectId, ProjectTypeId FROM dbo\.BlockMaster WHERE Id = @Id/i.test(text)) {
          return { recordset: [{ Id: 5, ProjectId: 10, ProjectTypeId: null }] };
        }
        if (/UPDATE dbo\.BlockMaster[\s\S]*WHERE Id IN/i.test(text)) {
          return { recordset: [], rowsAffected: [mockState.bulkUpdated ?? 2] };
        }
        if (/WHERE b\.Id = @bid/i.test(text)) {
          return {
            recordset: [
              {
                Id: 5,
                ProjectId: 10,
                ProjectName: "Skyline",
                BlockName: "Tower A",
                IsActive: 1,
                ProjectTypeId: null,
                ProjectTypeName: "High-Rise",
                TypeName: "High-Rise",
              },
            ],
          };
        }
        if (/FROM dbo\.BlockMaster b/i.test(text)) {
          return { recordset: mockState.listRows };
        }
        if (/FROM dbo\.UnitMaster u/i.test(text)) {
          return {
            recordset: [
              {
                Id: 101,
                UnitName: "A-101",
                FloorNo: 1,
                UnitType: "2 BHK",
                UnitKind: "Residential",
                IsActive: 1,
                SuperBuiltUpAreaSqFt: 1200,
                CarpetAreaSqFt: 900,
                RatePerSqFt: 5500,
                BookingNo: null,
                HoldId: null,
                ApplicationNo: null,
              },
              {
                Id: 102,
                UnitName: "A-102",
                FloorNo: 1,
                UnitType: "2 BHK",
                UnitKind: "Residential",
                IsActive: 1,
                SuperBuiltUpAreaSqFt: 1200,
                CarpetAreaSqFt: 900,
                RatePerSqFt: 5500,
                BookingNo: "BK-10",
                HoldId: null,
                ApplicationNo: null,
              },
            ],
          };
        }
        if (/FROM dbo\.ParkingSlot ps/i.test(text)) {
          return { recordset: [{ Total: 4, Allotted: 1 }] };
        }
        if (/SELECT DISTINCT FloorNo FROM dbo\.UnitMaster/i.test(text)) {
          return { recordset: [{ FloorNo: 1 }, { FloorNo: 2 }] };
        }
        if (/AS FloorSetupCount/i.test(text)) {
          return {
            recordset: [
              { FloorSetupCount: 2, UnitTemplateCount: 3, ParkingTemplateCount: 1, ActiveRoomCount: 0 },
            ],
          };
        }
        if (/UPDATE dbo\.BlockMaster[\s\S]*SET IsActive = @IsActive/i.test(text)) {
          return { recordset: [], rowsAffected: [mockState.rowsAffected] };
        }
        return { recordset: [], rowsAffected: [1] };
      },
    };
    return req;
  };
  return { sql, getPool: () => ({ request: makeRequest }) };
});

const blockRouter = require("../routes/blockMaster");
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { userId: 1, role: "admin" };
  next();
});
app.use("/api/block-master", blockRouter);

describe("blockMaster routes — enriched list, inspector, move guard & PATCH /:id/status", () => {
  beforeEach(() => {
    mockState.rowsAffected = 1;
    mockState.lockReason = null;
    mockState.hardBlockers = null;
  });

  it("GET /api/block-master returns live availability, parking, floor & spec aggregates", async () => {
    const res = await request(app).get("/api/block-master");
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({
      Id: 5,
      BlockName: "Tower A",
      UnitCount: 8,
      BookedUnits: 2,
      HeldUnits: 1,
      AvailableUnits: 5,
      ParkingSlotCount: 4,
      AllottedParkingCount: 1,
      FloorCount: 4,
      SpecCount: 1,
      SpecUnitTypeCount: 2,
      InheritedPlanNames: "CLP",
    });
  });

  it("PUT /api/block-master/:id blocks moving a block across projects with 409 when locked", async () => {
    mockState.lockReason = "has active units (2)";
    const res = await request(app)
      .put("/api/block-master/5")
      .send({ ProjectId: 20, BlockName: "Tower A", IsActive: true });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Cannot move this block to another project/i);
  });

  it("GET /api/block-master/:id/inspector returns 360 telemetry & unit summary", async () => {
    mockState.lockReason = "has active units (2)";
    const res = await request(app).get("/api/block-master/5/inspector");
    expect(res.status).toBe(200);
    expect(res.body.units.summary).toMatchObject({
      totalActive: 2,
      available: 1,
      booked: 1,
      held: 0,
    });
    expect(res.body.parking).toEqual({ total: 4, allotted: 1, available: 3 });
    expect(res.body.floors).toEqual([1, 2]);
    expect(res.body.effectivePlans.source).toBe("global");
    expect(res.body.dependencies.lockReason).toBe("has active units (2)");
  });

  it("PATCH /api/block-master/:id/status validates IsActive boolean and updates status", async () => {
    const bad = await request(app).patch("/api/block-master/5/status").send({ IsActive: "yes" });
    expect(bad.status).toBe(400);

    const ok = await request(app).patch("/api/block-master/5/status").send({ IsActive: false });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ message: "Block deactivated", IsActive: false });

    mockState.rowsAffected = 0;
    const missing = await request(app).patch("/api/block-master/999/status").send({ IsActive: true });
    expect(missing.status).toBe(404);
  });

  it("PATCH /api/block-master/bulk-status validates Ids/IsActive and updates atomically", async () => {
    const empty = await request(app).patch("/api/block-master/bulk-status").send({ Ids: [], IsActive: true });
    expect(empty.status).toBe(400);

    mockState.bulkUpdated = 2;
    const ok = await request(app).patch("/api/block-master/bulk-status").send({ Ids: [5, 6], IsActive: false });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ message: "2 blocks deactivated", updatedCount: 2, IsActive: false });
  });

  it("PUT /api/block-master/:id blocks incompatible ProjectTypeId via typeGuard", async () => {
    mockState.layoutClash = "Block Tower A already has floors";
    const blocked = await request(app)
      .put("/api/block-master/5")
      .send({ ProjectId: 10, BlockName: "Tower A", ProjectTypeId: 3, IsActive: true });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toMatch(/already has floors/i);
    mockState.layoutClash = null;
  });
});
