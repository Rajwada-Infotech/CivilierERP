process.env.NODE_ENV = "test";

const express = require("express");
const request = require("supertest");

const mockState = {
  rowsAffected: 1,
  planUsageCount: 0,
  milestones: [
    { Id: 5, Name: "Plinth", SortOrder: 10, IsActive: 1, PlanCount: 2 },
  ],
};

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/auth", () => (req, _res, next) => {
  req.user = { userId: 1, role: "admin" };
  next();
});
jest.mock("../middleware/requirePageRight", () => ({
  requirePageRight: () => (_req, _res, next) => next(),
  requireAnyPageRight: () => (_req, _res, next) => next(),
}));
jest.mock("../services/saAccess", () => ({
  actorId: () => 1,
}));
jest.mock("../redis", () => ({
  bumpCacheVersion: jest.fn(async () => {}),
}));
jest.mock("../services/unitLayout", () => ({
  bumpFlatMasterCaches: jest.fn(async () => {}),
}));
jest.mock("../db", () => {
  const sql = require("mssql");
  const makeRequest = () => {
    const req = {
      input: () => req,
      query: async (text) => {
        if (/SELECT Id, Name, SortOrder, IsActive FROM dbo\.CrmMilestoneMaster WHERE Id = @id/i.test(text)) {
          return { recordset: [mockState.milestones[0]] };
        }
        if (/FROM dbo\.CrmPaymentPlanTemplateItem i[\s\S]*JOIN dbo\.CrmPaymentPlanTemplate p/i.test(text)) {
          return { recordset: [{ PlanId: 11, PlanName: "CLP", IsActive: 1, SharePercent: 25 }] };
        }
        if (/SELECT COUNT\(\*\) AS Cnt FROM dbo\.CrmPaymentPlanTemplateItem/i.test(text)) {
          return { recordset: [{ Cnt: mockState.planUsageCount }] };
        }
        if (/FROM dbo\.CrmMilestoneMaster m/i.test(text)) {
          return { recordset: mockState.milestones };
        }
        if (/UPDATE dbo\.CrmMilestoneMaster[\s\S]*WHERE Id IN/i.test(text)) {
          return { recordset: [], rowsAffected: [mockState.rowsAffected] };
        }
        if (/UPDATE dbo\.CrmMilestoneMaster/i.test(text)) {
          return { recordset: [], rowsAffected: [mockState.rowsAffected] };
        }
        return { recordset: [{ Id: 6 }], rowsAffected: [1] };
      },
    };
    return req;
  };
  return { sql, getPool: () => ({ request: makeRequest }) };
});

const router = require("../routes/crmMilestoneMaster");
const app = express();
app.use(express.json());
app.use("/api/crm/milestone-master", router);

describe("crmMilestoneMaster routes — reserved Booking guard, status toggles & inspector", () => {
  beforeEach(() => {
    mockState.rowsAffected = 1;
    mockState.planUsageCount = 0;
  });

  it("POST rejects reserved Booking milestone name and creates valid milestone", async () => {
    const reserved = await request(app)
      .post("/api/crm/milestone-master")
      .send({ Name: "Booking", SortOrder: 1, IsActive: true });
    expect(reserved.status).toBe(400);

    const ok = await request(app)
      .post("/api/crm/milestone-master")
      .send({ Name: "Top Slab", SortOrder: 30, IsActive: true });
    expect(ok.status).toBe(201);
    expect(ok.body).toEqual({ success: true, id: 6 });
  });

  it("PATCH /bulk-status and /:id/status toggle status cleanly", async () => {
    mockState.rowsAffected = 2;
    const bulk = await request(app)
      .patch("/api/crm/milestone-master/bulk-status")
      .send({ Ids: [5, 6], IsActive: false });
    expect(bulk.status).toBe(200);
    expect(bulk.body).toEqual({ message: "2 milestones deactivated", updatedCount: 2, IsActive: false });

    mockState.rowsAffected = 1;
    const single = await request(app)
      .patch("/api/crm/milestone-master/5/status")
      .send({ IsActive: true });
    expect(single.status).toBe(200);
    expect(single.body).toEqual({ message: "Milestone activated", IsActive: true });
  });

  it("GET /:id/inspector returns Payment Plan dependencies and DELETE blocks when in use", async () => {
    const insp = await request(app).get("/api/crm/milestone-master/5/inspector");
    expect(insp.status).toBe(200);
    expect(insp.body.plans).toHaveLength(1);
    expect(insp.body.plans[0]).toMatchObject({ PlanName: "CLP", SharePercent: 25 });

    mockState.planUsageCount = 1;
    const blockedDel = await request(app).delete("/api/crm/milestone-master/5");
    expect(blockedDel.status).toBe(409);
  });
});
