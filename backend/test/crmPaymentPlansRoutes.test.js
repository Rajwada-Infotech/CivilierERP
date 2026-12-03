process.env.NODE_ENV = "test";

const express = require("express");
const request = require("supertest");

const mockState = {
  rowsAffected: 1,
  listRows: [
    {
      Id: 11,
      PlanName: "CLP",
      Description: "Construction Linked",
      BookingAmount: 100000,
      IsActive: 1,
      ItemCount: 3,
      TotalPercent: 100,
      BlockCount: 2,
      UnitCount: 4,
      ActiveBookingCount: 1,
      TotalBookingCount: 2,
      OpenApplicationCount: 0,
      ProjectsJson: JSON.stringify([{ ProjectId: 10, ProjectName: "Skyline" }]),
      ProjectIds: "10",
    },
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
jest.mock("../redis", () => ({
  bumpCacheVersion: jest.fn(async () => {}),
}));
jest.mock("../services/unitLayout", () => ({
  bumpFlatMasterCaches: jest.fn(async () => {}),
}));
jest.mock("../services/projectScope", () => ({
  projectPredicate: () => "",
  projectAllowed: () => true,
}));
jest.mock("../services/saAccess", () => ({
  actorId: () => 1,
}));
jest.mock("../db", () => {
  const sql = require("mssql");
  const makeRequest = () => {
    const req = {
      input: () => req,
      query: async (text) => {
        if (/FROM dbo\.CrmPaymentPlanTemplate p/i.test(text)) {
          return { recordset: mockState.listRows };
        }
        if (/FROM dbo\.CrmPaymentPlanTemplateItem i/i.test(text)) {
          return {
            recordset: [
              { MilestoneNo: 1, MilestoneMasterId: null, MilestoneName: "Booking", Percent: 0, LiveMilestoneName: null },
              { MilestoneNo: 2, MilestoneMasterId: 5, MilestoneName: "Old Plinth", Percent: 100, LiveMilestoneName: "Plinth" },
            ],
          };
        }
        if (/FROM dbo\.CrmBlockPaymentPlan bpp/i.test(text)) {
          return { recordset: [{ BlockId: 5, BlockName: "Tower A", ProjectId: 10, ProjectName: "Skyline" }] };
        }
        if (/FROM dbo\.CrmUnitPaymentPlan upp/i.test(text)) {
          return { recordset: [{ UnitId: 101, UnitName: "A-101", FloorNo: 1, BlockName: "Tower A", ProjectName: "Skyline" }] };
        }
        if (/FROM dbo\.CrmBooking bk/i.test(text)) {
          return { recordset: [{ Id: 88, BookingNo: "BK-88", Status: "Approved", UnitNo: "A-101", ProjectName: "Skyline" }] };
        }
        if (/FROM dbo\.CrmApplication WHERE PaymentPlanId = @id/i.test(text)) {
          return { recordset: [{ Cnt: 0 }] };
        }
        if (/UPDATE dbo\.CrmPaymentPlanTemplate/i.test(text)) {
          return { recordset: [], rowsAffected: [mockState.rowsAffected] };
        }
        return { recordset: [], rowsAffected: [1] };
      },
    };
    return req;
  };
  return { sql, getPool: () => ({ request: makeRequest }) };
});

const router = require("../routes/crmPaymentPlans");
const app = express();
app.use(express.json());
app.use("/api/crm/payment-plans", router);

describe("crmPaymentPlans routes — cascade metrics, status toggles & inspector", () => {
  beforeEach(() => {
    mockState.rowsAffected = 1;
  });

  it("GET /api/crm/payment-plans returns cascade & booking counts", async () => {
    const res = await request(app).get("/api/crm/payment-plans?showAll=true");
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({
      Id: 11,
      PlanName: "CLP",
      BlockCount: 2,
      UnitCount: 4,
      ActiveBookingCount: 1,
    });
  });

  it("PATCH /api/crm/payment-plans/:id/status toggles active state cleanly", async () => {
    const bad = await request(app).patch("/api/crm/payment-plans/11/status").send({ IsActive: "no" });
    expect(bad.status).toBe(400);

    const ok = await request(app).patch("/api/crm/payment-plans/11/status").send({ IsActive: false });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ message: "Plan deactivated", IsActive: false });

    mockState.rowsAffected = 0;
    const missing = await request(app).patch("/api/crm/payment-plans/999/status").send({ IsActive: true });
    expect(missing.status).toBe(404);
  });

  it("PATCH /api/crm/payment-plans/bulk-status updates batch atomically", async () => {
    mockState.rowsAffected = 2;
    const res = await request(app).patch("/api/crm/payment-plans/bulk-status").send({ Ids: [11, 12], IsActive: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: "2 plans activated", updatedCount: 2, IsActive: true });
  });

  it("GET /api/crm/payment-plans/:id/inspector returns 360 cascade & deleteBlocker", async () => {
    const res = await request(app).get("/api/crm/payment-plans/11/inspector");
    expect(res.status).toBe(200);
    expect(res.body.items[1].MilestoneName).toBe("Plinth");
    expect(res.body.cascade.blocks).toHaveLength(1);
    expect(res.body.cascade.units).toHaveLength(1);
    expect(res.body.usage.recentBookings).toHaveLength(1);
    expect(res.body.deleteBlocker).toBe("1 active booking(s) use this plan");
  });
});
