process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "villa-offers-test-secret";

const express = require("express");
const { EventEmitter } = require("events");

let mockPoolImpl = null;
let mockProjectScope = null;

jest.mock("../db", () => {
  const type = () => "type";
  class MockTransaction {
    constructor(pool) { this._pool = pool; }
    async begin() {}
    async commit() {}
    async rollback() {}
    request() { return (this._pool || mockPoolImpl).request(); }
  }
  const sql = new Proxy({}, {
    get: (_t, k) => (k === "Transaction" ? MockTransaction : Object.assign(type, { toString: () => String(k) })),
  });
  return {
    sql,
    getPool: () => mockPoolImpl,
    connectDB: async () => {},
    closeDB: async () => {},
    isDbReady: async () => true,
    queryWithRetry: async (pool, fn) => fn(pool.request()),
  };
});

jest.mock("../config/env", () => ({ loadEnv: jest.fn(), envPath: "" }));
jest.mock("../logger", () => {
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return logger;
});
jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/auth", () => (req, _res, next) => {
  req.user = { userId: 7, id: 7, email: "crm@civilier.test", role: "sales", name: "CRM" };
  req.projectScope = mockProjectScope;
  next();
});
jest.mock("../middleware/requirePageRight", () => {
  const real = jest.requireActual("../middleware/requirePageRight");
  const pass = () => (_req, _res, next) => next();
  return { ...real, requirePageRight: pass, requireAnyPageRight: pass, requireAnyPageAction: pass };
});
jest.mock("../redis", () => ({
  bumpCacheVersion: jest.fn(async () => {}),
  redisGet: jest.fn(async () => null),
  redisSet: jest.fn(async () => {}),
  redisGetStrict: jest.fn(async () => null),
  pfaddActiveUser: jest.fn(async () => {}),
  localVersionCache: { invalidate: jest.fn(), get: jest.fn(async () => null), set: jest.fn() },
  permissionCache: { get: jest.fn(async () => null) },
}));

const crmBookingsRouter = require("../routes/crmBookings");
const { propertyOfBooking, assertVillaBuyerOwnsLand, directSaleLandValue, VillaLandError } = require("../services/villaLand");

function makeDb(handler) {
  const queries = [];
  const makeReq = () => {
    const inputs = {};
    const req = {
      input(name, _t, val) { inputs[name] = val; return req; },
      async query(text) {
        queries.push({ text, inputs: { ...inputs } });
        const out = await handler(text, { ...inputs }, queries);
        return out || { recordset: [], rowsAffected: [0] };
      },
    };
    return req;
  };
  return { queries, request: makeReq };
}

function invokeGet(app, url) {
  return new Promise((resolve, reject) => {
    const req = Object.assign(new EventEmitter(), {
      url,
      originalUrl: url,
      method: "GET",
      headers: {},
      resume() { return this; },
    });
    let statusCode = 200;
    let settled = false;
    const headers = {};
    const res = {
      statusCode: 200,
      locals: {},
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      getHeader(k) { return headers[k.toLowerCase()]; },
      removeHeader(k) { delete headers[k.toLowerCase()]; },
      status(code) { statusCode = code; this.statusCode = code; return this; },
      json(data) { if (!settled) { settled = true; resolve({ status: statusCode, body: data }); } return this; },
      send(data) { if (!settled) { settled = true; resolve({ status: statusCode, body: data }); } return this; },
      end(data) { if (!settled) { settled = true; resolve({ status: statusCode, body: data }); } },
    };
    app.handle(req, res, (err) => {
      if (err) reject(err);
      else if (!settled) { settled = true; resolve({ status: statusCode, body: null }); }
    });
  });
}

describe("GET /api/crm/bookings/villa-offers & villaLand", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockProjectScope = null;
  });

  it("rejects invalid projectId with 400 and honors projectScope + natural sort order", async () => {
    mockPoolImpl = makeDb(() => ({
      recordset: [
        { UnitId: 10, ProjectName: "Silver Woods", UnitName: "SLV/A/P-10", LandDue: 0 },
        { UnitId: 2, ProjectName: "Silver Woods", UnitName: "SLV/A/P-2", LandDue: 6655000 },
      ],
    }));

    const app = express();
    app.use("/api/crm/bookings", crmBookingsRouter);

    expect((await invokeGet(app, "/api/crm/bookings/villa-offers?projectId=bad")).status).toBe(400);

    mockProjectScope = [3, 9];
    const ok = await invokeGet(app, "/api/crm/bookings/villa-offers?projectId=3");
    expect(ok.status).toBe(200);
    expect(ok.body.map((r) => r.UnitName)).toEqual(["SLV/A/P-2", "SLV/A/P-10"]);

    const q = mockPoolImpl.queries[0];
    expect(q.inputs.pid).toBe(3);
    expect(q.text).toContain("u.ProjectId IN (3,9)");
    expect(q.text).toContain("u.ProjectId = @pid");
    // Multi-unit booking/application, active hold, partial/split plot ownership, pending cancellation, and open unit-change guards
    expect(q.text).toContain("dbo.CrmBookingUnit bu");
    expect(q.text).toContain("dbo.CrmApplicationUnit au");
    expect(q.text).toContain("dbo.CrmInventoryHold uh");
    expect(q.text).toContain("a_req.CustomerId = a.CustomerId");
    expect(q.text).toContain("dbo.CrmCancellation cxl");
    expect(q.text).toContain("dbo.CrmPropertyChangeRequest pcr");
    expect(q.text).toContain("CASE WHEN m.AmountDue > ISNULL(m.AmountPaid, 0)");
  });

  it("propertyOfBooking puts land milestones before villa milestones and clamps overpaid rows cleanly", async () => {
    const db = makeDb((q) => {
      if (q.includes("WITH me AS")) {
        return {
          recordset: [
            { Id: 200, BookingNo: "BKG-VILLA", UnitNo: "SLV/A/P-1", TotalValue: 5000000, Status: "Approved", IsLand: 0 },
            { Id: 100, BookingNo: "BKG-LAND", UnitNo: "P-1", TotalValue: 2000000, Status: "Approved", IsLand: 1 },
          ],
        };
      }
      if (q.includes("FROM dbo.CrmPaymentMilestone m")) {
        return {
          recordset: [
            { Id: 2, BookingId: 200, MilestoneNo: 1, MilestoneName: "Booking", AmountDue: 500000, AmountPaid: 0, Status: "Pending" },
            { Id: 1, BookingId: 100, MilestoneNo: 1, MilestoneName: "Allotment", AmountDue: 2000000, AmountPaid: 1500000, Status: "Pending" },
          ],
        };
      }
      return { recordset: [] };
    });

    const out = await propertyOfBooking(db, 200);
    expect(out.combined).toBe(true);
    expect(out.bookings.map((b) => b.BookingNo)).toEqual(["BKG-LAND", "BKG-VILLA"]);
    expect(out.schedule.map((m) => m.Part)).toEqual(["Land", "Villa"]);
    expect(out.schedule[0].Label).toContain("Land balance");
    expect(out.totals).toEqual({ price: 7000000, paid: 1500000, due: 1000000 });
  });

  it("assertVillaBuyerOwnsLand and directSaleLandValue guard split owners and compute unsold land", async () => {
    const dbSplitOwners = makeDb(() => ({
      recordset: [
        { UnitId: 5, UnitName: "V-5", PlotId: 1, CustomerId: 10, CustomerName: "Buyer A" },
        { UnitId: 5, UnitName: "V-5", PlotId: 2, CustomerId: 20, CustomerName: "Buyer B" },
      ],
    }));
    await expect(assertVillaBuyerOwnsLand(dbSplitOwners, [5], 10)).rejects.toBeInstanceOf(VillaLandError);

    const dbLand = makeDb(() => ({ recordset: [{ Land: 123456.789 }] }));
    await expect(directSaleLandValue(dbLand, [5])).resolves.toBe(123456.79);
  });
});
