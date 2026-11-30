process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "booking-amendments-edge-secret";

const express = require("express");
const { EventEmitter } = require("events");

let mockPoolImpl = null;
const mockTxState = { begins: 0, commits: 0, rollbacks: 0 };

jest.mock("../db", () => {
  const type = () => "type";
  class MockTransaction {
    constructor(pool) { this._pool = pool; }
    async begin() { mockTxState.begins += 1; }
    async commit() { mockTxState.commits += 1; }
    async rollback() { mockTxState.rollbacks += 1; }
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

let mockUser = { userId: 7, id: 7, email: "director@civilier.test", role: "super_admin", name: "Director" };
jest.mock("../middleware/auth", () => (req, _res, next) => {
  req.user = { ...mockUser };
  next();
});

let mockHasEditRight = true;
jest.mock("../middleware/requirePageRight", () => {
  const real = jest.requireActual("../middleware/requirePageRight");
  const pass = () => (_req, _res, next) => next();
  return {
    ...real,
    requirePageRight: pass,
    requireAnyPageRight: pass,
    requireAnyPageAction: pass,
    hasAnyPageAction: jest.fn(async () => mockHasEditRight),
  };
});

const mockBumpCache = jest.fn(async () => {});
jest.mock("../redis", () => ({
  bumpCacheVersion: (...a) => mockBumpCache(...a),
  redisGet: jest.fn(async () => null),
  redisSet: jest.fn(async () => {}),
  redisGetStrict: jest.fn(async () => null),
  pfaddActiveUser: jest.fn(async () => {}),
  localVersionCache: { invalidate: jest.fn(), get: jest.fn(async () => null), set: jest.fn() },
  permissionCache: { get: jest.fn(async () => null) },
}));

let mockCanApprove = true;
jest.mock("../services/approvalService", () => ({
  canApproveBookingAmendment: jest.fn(async () => mockCanApprove),
  isApproverFor: jest.fn(async () => mockCanApprove),
  transition: jest.fn(async () => ({ newStatus: "Approved" })),
  guardEdit: jest.fn(async () => null),
  guardEditAnyStage: jest.fn(async () => null),
}));

const mockEmitNotification = jest.fn(async () => {});
jest.mock("../services/notify", () => ({
  emitNotification: (...a) => mockEmitNotification(...a),
}));

const mockExtraApply = {
  applyAddExtraCharge: jest.fn(async () => ({ id: 11, TotalAmount: 11800 })),
  applyEditExtraCharge: jest.fn(async () => ({ TotalAmount: 23600 })),
  applyReleaseExtraCharge: jest.fn(async () => ({})),
};
jest.mock("../routes/crmExtraCharges", () => mockExtraApply);

const mockParkingApply = {
  applyAddParking: jest.fn(async () => ({ id: 21, TotalAmount: 250000 })),
  applyEditParking: jest.fn(async () => ({ TotalAmount: 300000 })),
  applyReleaseParking: jest.fn(async () => ({ creditAmount: 50000, creditNote: "Parking released post-Agreement — ₹50,000 overpaid." })),
};
jest.mock("../routes/crmParking", () => mockParkingApply);

jest.mock("../services/crmCoApplicantCustomer", () => ({
  linkCoApplicantToCustomer: jest.fn(async () => {}),
  resolveCoApplicantCustomer: jest.fn(async () => null),
}));

const { createAmendmentRequest } = require("../services/crmAmendments");
const crmAmendmentsRouter = require("../routes/crmBookingAmendments");
const crmCoApplicantRouter = require("../routes/crmCoApplicant");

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
  return {
    queries,
    request: makeReq,
    transaction() {
      return {
        async begin() { mockTxState.begins += 1; },
        async commit() { mockTxState.commits += 1; },
        async rollback() { mockTxState.rollbacks += 1; },
        request: makeReq,
      };
    },
  };
}

function invokeApp(app, method, url, body = {}) {
  return new Promise((resolve, reject) => {
    const req = Object.assign(new EventEmitter(), {
      url,
      originalUrl: url,
      method: method.toUpperCase(),
      headers: { "content-type": "application/json" },
      body,
      _body: true,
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

describe("Booking Amendments & Edge Cases", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTxState.begins = 0;
    mockTxState.commits = 0;
    mockTxState.rollbacks = 0;
    mockCanApprove = true;
    mockHasEditRight = true;
    mockUser = { userId: 7, id: 7, email: "director@civilier.test", role: "super_admin", name: "Director" };
  });

  describe("crmAmendments.createAmendmentRequest", () => {
    it("queues a valid amendment request and blocks duplicate pending target edits", async () => {
      const okPool = makeDb((q) => {
        if (q.includes("OUTPUT INSERTED.Id")) return { recordset: [{ Id: 501 }] };
        return { recordset: [] };
      });
      await expect(createAmendmentRequest(okPool, {
        bookingId: 10,
        changeType: "ExtraCharge",
        action: "Edit",
        targetId: 44,
        proposedChange: { Description: "Clubhouse", Amount: 50000 },
        reason: "Revised price",
        requestedBy: 7,
      })).resolves.toBe(501);

      const dupPool = makeDb((q) => {
        if (q.includes("TargetId = @tid AND Status = 'Pending'")) return { recordset: [{ Id: 501, Action: "Edit" }] };
        return { recordset: [] };
      });
      await expect(createAmendmentRequest(dupPool, {
        bookingId: 10,
        changeType: "ExtraCharge",
        action: "Release",
        targetId: 44,
        proposedChange: {},
        reason: "Remove",
        requestedBy: 7,
      })).rejects.toMatchObject({ status: 409 });
    });

    it("blocks two Pending ParkingAllotment Add requests claiming the same ParkingSlotId", async () => {
      const slotDupPool = makeDb((q) => {
        if (q.includes("JSON_VALUE(ProposedChange, '$.ParkingSlotId')")) return { recordset: [{ Id: 612 }] };
        return { recordset: [] };
      });
      await expect(createAmendmentRequest(slotDupPool, {
        bookingId: 20,
        changeType: "ParkingAllotment",
        action: "Add",
        targetId: null,
        proposedChange: { ParkingSlotId: 88, ParkingMasterId: 3 },
        reason: "Need covered slot",
        requestedBy: 7,
      })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already claims this parking slot/i) });
    });
  });

  describe("GET /api/crm/booking-amendments & GET /:id", () => {
    it("supports paginated sortKey/sortDir, search across Reason/UnitNo, COALESCE blockId, and rejects invalid dates with 400", async () => {
      mockPoolImpl = makeDb((q) => {
        if (q.includes("GROUP BY r.Status")) return { recordset: [{ Status: "Pending", C: 2 }, { Status: "Approved", C: 1 }] };
        if (q.includes("OFFSET @offset ROWS")) {
          return { recordset: [{ Id: 1, BookingNo: "BKG-1", ChangeType: "ExtraCharge", Action: "Add", Status: "Pending" }] };
        }
        return { recordset: [] };
      });

      const app = express();
      app.use("/api/crm/booking-amendments", crmAmendmentsRouter);

      const res = await invokeApp(app, "GET", "/api/crm/booking-amendments?page=1&pageSize=25&status=Pending&sortKey=ChangeType&sortDir=asc&blockId=5&search=clubhouse");
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(2);
      expect(res.body.statusCounts).toEqual({ Pending: 2, Approved: 1 });
      const listQ = mockPoolImpl.queries.find((x) => x.text.includes("OFFSET @offset ROWS"));
      expect(listQ.text).toContain("COALESCE(um.BlockId, b.BlockId) = @blockId");
      expect(listQ.text).toContain("ORDER BY r.ChangeType ASC, r.Id DESC");

      const badDate = await invokeApp(app, "GET", "/api/crm/booking-amendments?page=1&from=not-a-date");
      expect(badDate.status).toBe(400);
    });

    it("returns 404 for missing /:id and single record when present", async () => {
      mockPoolImpl = makeDb((q, inputs) => {
        if (q.includes("WHERE r.Id = @id")) {
          return inputs.id === 99 ? { recordset: [{ Id: 99, BookingNo: "BKG-99" }] } : { recordset: [] };
        }
        return { recordset: [] };
      });
      const app = express();
      app.use("/api/crm/booking-amendments", crmAmendmentsRouter);

      expect((await invokeApp(app, "GET", "/api/crm/booking-amendments/404")).status).toBe(404);
      const ok = await invokeApp(app, "GET", "/api/crm/booking-amendments/99");
      expect(ok.status).toBe(200);
      expect(ok.body.BookingNo).toBe("BKG-99");
    });
  });

  describe("PUT /api/crm/booking-amendments/:id/approve & reject & withdraw", () => {
    it("enforces approver right, handles 409 concurrent lock race, replays Parking Release force=true, and notifies legal, requester, and credit", async () => {
      const app = express();
      app.use("/api/crm/booking-amendments", crmAmendmentsRouter);

      mockCanApprove = false;
      expect((await invokeApp(app, "PUT", "/api/crm/booking-amendments/10/approve")).status).toBe(403);

      mockCanApprove = true;
      mockPoolImpl = makeDb((q) => {
        if (q.includes("SELECT * FROM dbo.CrmBookingAmendmentRequest WHERE Id = @id")) {
          return {
            recordset: [{
              Id: 10, BookingId: 50, ChangeType: "ParkingAllotment", Action: "Release", TargetId: 71,
              ProposedChange: "{}", Reason: "Customer returned slot", Status: "Pending", RequestedBy: 19,
            }],
          };
        }
        if (q.includes("WITH (UPDLOCK, HOLDLOCK)")) return { recordset: [{ Status: "Approved" }] };
        return { recordset: [] };
      });
      const raced = await invokeApp(app, "PUT", "/api/crm/booking-amendments/10/approve");
      expect(raced.status).toBe(409);
      expect(mockTxState.rollbacks).toBe(1);

      mockPoolImpl = makeDb((q) => {
        if (q.includes("SELECT * FROM dbo.CrmBookingAmendmentRequest WHERE Id = @id")) {
          return {
            recordset: [{
              Id: 10, BookingId: 50, ChangeType: "ParkingAllotment", Action: "Release", TargetId: 71,
              ProposedChange: "{}", Reason: "Customer returned slot", Status: "Pending", RequestedBy: 19,
            }],
          };
        }
        if (q.includes("WITH (UPDLOCK, HOLDLOCK)")) return { recordset: [{ Status: "Pending" }] };
        if (q.includes("FROM dbo.CrmAgreement")) return { recordset: [{ Id: 8, AgreementNo: "AGR-8", LegalExecutiveId: 22 }] };
        return { recordset: [], rowsAffected: [1] };
      });
      const ok = await invokeApp(app, "PUT", "/api/crm/booking-amendments/10/approve", { Notes: "Approved by Director" });
      expect(ok.status).toBe(200);
      expect(ok.body.creditAmount).toBe(50000);
      expect(mockParkingApply.applyReleaseParking).toHaveBeenCalledWith(expect.anything(), 71, 7, "Customer returned slot", true);
      expect(mockTxState.commits).toBe(1);
      expect(mockBumpCache).toHaveBeenCalledWith("crm-bookings", "crm-applications");
      expect(mockEmitNotification).toHaveBeenCalledWith(expect.anything(), 22, "crm_booking_amendment_approved", expect.any(String), expect.any(String), 8, "crm_agreement");
      expect(mockEmitNotification).toHaveBeenCalledWith(expect.anything(), 19, "crm_booking_amendment_approved_requester", expect.any(String), expect.any(String), 10, "crm_booking_amendment");
      expect(mockEmitNotification).toHaveBeenCalledWith(expect.anything(), 7, "crm_booking_amendment_credit", expect.any(String), expect.any(String), 50, "crm_booking");
    });

    it("reads Remarks/note on PUT /:id/reject (ApprovalInbox compatibility) and preserves Audit + notification", async () => {
      mockPoolImpl = makeDb((q) => {
        if (q.includes("SELECT Status, RequestedBy FROM dbo.CrmBookingAmendmentRequest")) {
          return { recordset: [{ Status: "Pending", RequestedBy: 19 }] };
        }
        return { recordset: [], rowsAffected: [1] };
      });
      const app = express();
      app.use("/api/crm/booking-amendments", crmAmendmentsRouter);

      const res = await invokeApp(app, "PUT", "/api/crm/booking-amendments/15/reject", {
        note: "Not agreed by management",
        Remarks: "Not agreed by management",
      });
      expect(res.status).toBe(200);
      const updQ = mockPoolImpl.queries.find((x) => x.text.includes("UPDATE dbo.CrmBookingAmendmentRequest SET"));
      expect(updQ.inputs.notes).toBe("Not agreed by management");
      expect(mockEmitNotification).toHaveBeenCalledWith(
        expect.anything(), 19, "crm_booking_amendment_rejected", expect.any(String), expect.stringContaining("Not agreed by management"), 15, "crm_booking_amendment",
      );
    });

    it("allows requester to withdraw a Pending amendment and blocks non-requester without booking edit right", async () => {
      mockPoolImpl = makeDb((q) => {
        if (q.includes("SELECT Status, RequestedBy FROM dbo.CrmBookingAmendmentRequest")) {
          return { recordset: [{ Status: "Pending", RequestedBy: 7 }] };
        }
        return { recordset: [], rowsAffected: [1] };
      });
      const app = express();
      app.use("/api/crm/booking-amendments", crmAmendmentsRouter);

      mockUser = { userId: 99, id: 99, role: "sales", email: "other@civilier.test" };
      mockHasEditRight = false;
      expect((await invokeApp(app, "PUT", "/api/crm/booking-amendments/18/withdraw", { note: "Mistake" })).status).toBe(403);

      mockUser = { userId: 7, id: 7, role: "sales", email: "req@civilier.test" };
      const ok = await invokeApp(app, "PUT", "/api/crm/booking-amendments/18/withdraw", { note: "Raised by mistake" });
      expect(ok.status).toBe(200);
      const updQ = mockPoolImpl.queries.find((x) => x.text.includes("UPDATE dbo.CrmBookingAmendmentRequest SET"));
      expect(updQ.inputs.notes).toContain("Withdrawn by requester: Raised by mistake");
    });
  });

  describe("crmCoApplicant Sale Deed Registered & DELETE ?reason guards", () => {
    it("refuses CoApplicant POST/PUT/DELETE with 409 when Sale Deed is Registered", async () => {
      mockPoolImpl = makeDb((q) => {
        if (q.includes("SELECT BookingId, ApplicationId")) {
          return { recordset: [{ BookingId: 50, ApplicationId: 100, Name: "Anita Roy", Relation: "Spouse", Mobile: "9999999999" }] };
        }
        if (q.includes("FROM dbo.CrmBooking WHERE Id = @bid")) {
          return { recordset: [{ Status: "Approved", IsActive: true, IsFrozen: false }] };
        }
        if (q.includes("FROM dbo.CrmSalesDeed")) {
          return { recordset: [{ Cnt: 1 }] };
        }
        return { recordset: [{ Cnt: 0 }] };
      });
      const app = express();
      app.use("/api/crm/co-applicants", crmCoApplicantRouter);

      expect((await invokeApp(app, "POST", "/api/crm/co-applicants/booking/50", { Name: "Anita Roy" })).status).toBe(409);
      expect((await invokeApp(app, "PUT", "/api/crm/co-applicants/12", { Name: "Anita Roy" })).status).toBe(409);
      expect((await invokeApp(app, "DELETE", "/api/crm/co-applicants/12?reason=Change")).status).toBe(409);
    });

    it("queues CoApplicant Remove amendment from DELETE ?reason query param with target snapshot", async () => {
      mockPoolImpl = makeDb((q) => {
        if (q.includes("SELECT BookingId, ApplicationId")) {
          return { recordset: [{ BookingId: 50, ApplicationId: 100, Name: "Anita Roy", Relation: "Spouse", Mobile: "9999999999" }] };
        }
        if (q.includes("FROM dbo.CrmBooking WHERE Id = @bid")) {
          return { recordset: [{ Status: "Approved", IsActive: true, IsFrozen: false }] };
        }
        if (q.includes("FROM dbo.CrmSalesDeed")) return { recordset: [{ Cnt: 0 }] };
        if (q.includes("FROM dbo.CrmAgreement")) return { recordset: [{ Cnt: 1 }] };
        if (q.includes("OUTPUT INSERTED.Id")) return { recordset: [{ Id: 707 }] };
        if (q.includes("AS Cnt")) return { recordset: [{ Cnt: 0 }] };
        return { recordset: [] };
      });
      const app = express();
      app.use("/api/crm/co-applicants", crmCoApplicantRouter);

      const res = await invokeApp(app, "DELETE", "/api/crm/co-applicants/12?reason=Co-applicant%20withdrew");
      expect(res.status).toBe(202);
      expect(res.body.pending).toBe(true);
      expect(res.body.requestId).toBe(707);
      const insQ = mockPoolImpl.queries.find((x) => x.text.includes("INSERT INTO dbo.CrmBookingAmendmentRequest"));
      expect(JSON.parse(insQ.inputs.pc)).toMatchObject({ TargetName: "Anita Roy", TargetRelation: "Spouse" });
    });
  });
});
