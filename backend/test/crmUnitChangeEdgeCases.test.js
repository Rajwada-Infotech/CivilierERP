process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "unit-change-edge-cases-secret";

const express = require("express");
const { EventEmitter } = require("events");

let mockPoolImpl = null;
const mockTxState = { commits: 0, rollbacks: 0 };

jest.mock("../db", () => {
  const type = () => "type";
  class MockTransaction {
    constructor(pool) {
      this._pool = pool;
    }
    async begin() {}
    async commit() { mockTxState.commits += 1; }
    async rollback() { mockTxState.rollbacks += 1; }
    request() {
      return (this._pool || mockPoolImpl).request();
    }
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
jest.mock("../requestLogger", () => (req, _res, next) => {
  req.id = "uc-edge-test";
  req.log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  next();
});
jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/auth", () => (req, _res, next) => {
  req.user = req.user || { userId: 7, id: 7, email: "director@civilier.test", role: "super_admin", name: "Director" };
  next();
});
jest.mock("../middleware/requirePageRight", () => {
  const real = jest.requireActual("../middleware/requirePageRight");
  const pass = () => (_req, _res, next) => next();
  return { ...real, requirePageRight: pass, requireAnyPageRight: pass, requireAnyPageAction: pass };
});
jest.mock("../middleware/role", () => ({
  ...jest.requireActual("../middleware/role"),
  approvesEveryStep: () => true,
  isSuperAdminOnly: () => true,
}));
jest.mock("../middleware/permissions", () => ({
  resolveAllowPostApproval: jest.fn(async () => true),
}));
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

const mockTransition = jest.fn();
jest.mock("../services/approvalService", () => ({
  transition: (...a) => mockTransition(...a),
  guardEdit: jest.fn(async () => null),
  guardEditAnyStage: jest.fn(async () => null),
  restartApprovalCycle: jest.fn(async () => {}),
  getRecordStatus: jest.fn(async () => "Pending"),
  getWorkflow: jest.fn(async () => null),
  userMatchesLevel: jest.fn(() => true),
}));

jest.mock("../services/generalLedger", () => ({
  postFundTransferApproval: jest.fn(async () => {}),
  hasCompleteFundTransferPosting: jest.fn(async () => true),
  reversePostingBySource: jest.fn(async () => {}),
}));

const mockUnapplyBookingAllocations = jest.fn(async () => 0);
jest.mock("../services/crmOnAccountCoverage", () => ({
  unapplyBookingAllocations: (...a) => mockUnapplyBookingAllocations(...a),
  syncBookingPaidTotals: jest.fn(async () => {}),
}));

const mockSyncOnAccountLedger = jest.fn(async () => {});
jest.mock("../services/crmLedger", () => ({
  syncCrmOnAccountLedger: (...a) => mockSyncOnAccountLedger(...a),
  settleUnitChargesAndReceipt: jest.fn(async () => {}),
  closeCrmBooking: jest.fn(async () => {}),
}));

const {
  unitChangeApplicationEditBlock,
  assertUnitChangeApplicationEditable,
} = require("../services/crmUnitChangeGuards");
const {
  copyBuyerDetails,
  bounceAfterUnitChange,
  forwardIfUnitChanged,
  executeUnitChange,
} = require("../services/crmEntityCreation");
const crmBookingsRouter = require("../routes/crmBookings");
const { submitUnitChangeApplication } = crmBookingsRouter;
const crmApplicationsRouter = require("../routes/crmApplications");
const fundTransferRouter = require("../routes/fundTransfer");

function makeDb(handler) {
  const queries = [];
  const makeReq = () => {
    const inputs = {};
    const req = {
      input(name, _t, val) {
        inputs[name] = val;
        return req;
      },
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
        async begin() {},
        async commit() { mockTxState.commits += 1; },
        async rollback() { mockTxState.rollbacks += 1; },
        request: makeReq,
      };
    },
  };
}

describe("Unit Change Edge Cases", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTxState.commits = 0;
    mockTxState.rollbacks = 0;
  });

  describe("crmUnitChangeGuards", () => {
    it("allows edits when application has no active unit change", async () => {
      const pool = makeDb(() => ({ recordset: [] }));
      await expect(unitChangeApplicationEditBlock(pool, 10)).resolves.toBeNull();
      await expect(assertUnitChangeApplicationEditable(pool, 10)).resolves.toBeUndefined();
    });

    it("blocks edits with 409 when unit change is Pending / MovingMoney / Failed", async () => {
      const pool = makeDb(() => ({
        recordset: [{ RequestNo: "UC-2026-00012", Status: "Pending" }],
      }));
      await expect(unitChangeApplicationEditBlock(pool, 10)).resolves.toMatch(/UC-2026-00012 is Pending/);
      await expect(assertUnitChangeApplicationEditable(pool, 10)).rejects.toMatchObject({ status: 409 });
    });
  });

  describe("crmEntityCreation.copyBuyerDetails", () => {
    it("copies CrmBookingAttachment rows (without IsActive or ApplicationId) alongside co-applicants", async () => {
      const pool = makeDb((q, inputs) => {
        if (q.includes("sys.columns")) {
          if (inputs.t === "CrmBookingAttachment") {
            return {
              recordset: [
                { name: "Id" },
                { name: "BookingId" },
                { name: "Label" },
                { name: "FileName" },
                { name: "StoredName" },
                { name: "FileSize" },
                { name: "MimeType" },
                { name: "FileBase64" },
                { name: "UploadedBy" },
                { name: "UploadedAt" },
              ],
            };
          }
          if (inputs.t === "CrmCoApplicant") {
            return {
              recordset: [
                { name: "Id" },
                { name: "BookingId" },
                { name: "ApplicationId" },
                { name: "Name" },
                { name: "IsActive" },
              ],
            };
          }
          return { recordset: [] };
        }
        return { recordset: [] };
      });

      await copyBuyerDetails(pool, { fromBookingId: 101, toBookingId: 202, toApplicationId: 303 });

      const attInsert = pool.queries.find((x) => x.text.includes("INSERT INTO dbo.[CrmBookingAttachment]"));
      expect(attInsert).toBeDefined();
      expect(attInsert.text).toContain("[Label], [FileName], [StoredName], [FileSize], [MimeType], [FileBase64], [UploadedBy], [UploadedAt]");
      expect(attInsert.text).not.toContain("IsActive");
      expect(attInsert.inputs).toEqual({ from: 101, to: 202, app: 303 });

      // Stage 1 (Draft application): toBookingId omitted -> copies ApplicationId tables (CrmCoApplicant)
      await copyBuyerDetails(pool, { fromBookingId: 101, toApplicationId: 303 });
      const coInsert = pool.queries.find((x) => x.text.includes("INSERT INTO dbo.[CrmCoApplicant]"));
      expect(coInsert).toBeDefined();
      expect(coInsert.text).toContain("AND ISNULL(IsActive, 1) = 1");
      expect(coInsert.inputs).toEqual({ from: 101, to: null, app: 303 });
    });
  });

  describe("crmEntityCreation.bounceAfterUnitChange", () => {
    it("cancels PendingTransfer & pending FundTransfer and deducts held credit when a cheque bounces mid-MovingMoney", async () => {
      const tx = makeDb((q) => {
        if (q.includes("ClosedByUnitChangeId")) {
          return { recordset: [{ Id: 55, RequestNo: "UC-2026-00055", TargetBookingId: 888 }] };
        }
        if (q.includes("AS ToMove")) {
          // Cross-company PendingTransfer claimed all 500,000, so free ToMove = 0
          return { recordset: [{ HeldId: 700, ToMove: 0 }] };
        }
        if (q.includes("FROM dbo.CrmRebookingTransfer t") && q.includes("t.Status = 'PendingTransfer'")) {
          return {
            recordset: [{ Id: 91, Amount: 500000, HeldOnAccountId: 700, FundTransferId: 401 }],
          };
        }
        return { recordset: [], rowsAffected: [1] };
      });

      const out = await bounceAfterUnitChange(tx, {
        bookingId: 111,
        amount: 100000,
        note: "CHQ-8899 Dishonoured",
        actorEmail: "finance@civilier.test",
      });

      expect(out).toEqual({ targetBookingId: 888, notTakenBack: 0 });
      const rtReject = tx.queries.find((x) => x.text.includes("UPDATE dbo.CrmRebookingTransfer SET Status = 'Rejected'"));
      expect(rtReject).toBeDefined();
      expect(rtReject.inputs.tid).toBe(91);

      const ftReject = tx.queries.find((x) => x.text.includes("UPDATE dbo.FundTransfer SET Status = 'Rejected'"));
      expect(ftReject).toBeDefined();
      expect(ftReject.inputs.ftId).toBe(401);

      const heldDeduct = tx.queries.find((x) => x.text.includes("UPDATE dbo.CrmOnAccountPayment SET Amount = Amount - @c"));
      expect(heldDeduct).toBeDefined();
      expect(heldDeduct.inputs).toEqual({ id: 700, c: 100000 });
      expect(mockUnapplyBookingAllocations).not.toHaveBeenCalled();
    });

    it("unwinds allocations on target booking when money had already moved", async () => {
      mockUnapplyBookingAllocations.mockResolvedValueOnce({ allocs: [{ OnAccountPaymentId: 901 }] });
      const tx = makeDb((q) => {
        if (q.includes("ClosedByUnitChangeId")) {
          return { recordset: [{ Id: 56, RequestNo: "UC-2026-00056", TargetBookingId: 889 }] };
        }
        if (q.includes("AS ToMove")) return { recordset: [] };
        if (q.includes("t.Status = 'PendingTransfer'")) return { recordset: [] };
        if (q.includes("t.Status = 'Applied'")) {
          return { recordset: [{ Id: 901, Free: 250000 }] };
        }
        return { recordset: [], rowsAffected: [1] };
      });

      const out = await bounceAfterUnitChange(tx, {
        bookingId: 112,
        amount: 100000,
        note: "Cheque return",
        actorEmail: "accounts@civilier.test",
      });

      expect(mockUnapplyBookingAllocations).toHaveBeenCalledWith(tx, 889, expect.objectContaining({ note: "Cheque return" }));
      expect(mockSyncOnAccountLedger).toHaveBeenCalledWith(tx, 901, "accounts@civilier.test", "Cheque return", { onlyDown: false });
      expect(out).toEqual({ targetBookingId: 889, notTakenBack: 0 });
    });
  });

  describe("crmEntityCreation.forwardIfUnitChanged", () => {
    it("returns false for normal bookings", async () => {
      const tx = makeDb(() => ({ recordset: [] }));
      await expect(forwardIfUnitChanged(tx, { bookingId: 10, receiptId: 1, amount: 5000 })).resolves.toBe(false);
    });

    it("forwards post-unit-change clearing into held credit for active UnitChanged booking", async () => {
      const tx = makeDb((q) => {
        if (q.includes("ClosedByUnitChangeId")) return { recordset: [{ Id: 60, RequestNo: "UC-2026-00060" }] };
        if (q.includes("CrmOnAccountPayment")) return { recordset: [{ Id: 777 }] };
        return { recordset: [], rowsAffected: [1] };
      });
      const res = await forwardIfUnitChanged(tx, { bookingId: 10, receiptId: 22, amount: 25000, actorUserId: 7 });
      expect(res).toBe(true);
      expect(tx.queries.some((x) => x.text.includes("MovedAmount = MovedAmount + @m"))).toBe(true);
    });
  });

  describe("crmBookings.submitUnitChangeApplication", () => {
    function makeSubmitPool({
      ucRow = {
        Id: 50,
        RequestNo: "UC-2026-00050",
        Status: "Draft",
        SourceBookingId: 100,
        SourceCustomerId: 10,
        ApplicantName: "Rohan Das",
        CustomerId: 10,
        PreferredUnitId: 202,
        RatePerSqFt: 5500,
        PaymentPlanId: 4,
      },
      plotCount = 0,
      unitCount = 1,
      sourceProjectId = 1,
      targetProjectId = 2,
      targetCompanyId = 1,
      unitTakenByBooking = false,
    } = {}) {
      return makeDb((q) => {
        if (q.includes("FROM dbo.CrmPropertyChangeRequest r") && q.includes("WHERE r.TargetApplicationId = @aid")) {
          return { recordset: ucRow ? [ucRow] : [] };
        }
        if (q.includes("AS PlotCount") && q.includes("AS UnitCount")) {
          return { recordset: [{ PlotCount: plotCount, UnitCount: unitCount }] };
        }
        if (q.includes("AS Settled") && q.includes("AS OnAccount")) {
          return { recordset: [{ Settled: 500000, OnAccount: 0, WithFinance: 0, NotSentToFinance: 0 }] };
        }
        if (q.includes("AS IsPlot") && q.includes("AS Units")) {
          return { recordset: [{ IsPlot: 0, Units: 1, OpenCancellation: null }] };
        }
        // unitChangeContext queries
        if (q.includes("FROM dbo.CrmBooking") && q.includes("IsFrozen") && !q.includes("JOIN")) {
          return { recordset: [{ Status: "Approved", IsActive: true, IsFrozen: false }] };
        }
        if (q.includes("FROM dbo.CrmPaymentPlanTemplate WHERE Id = @pid")) {
          return { recordset: [{ PlanName: "Standard Plan", BookingAmount: 100000 }] };
        }
        if (q.includes("FROM dbo.CrmProjectBank")) {
          return { recordset: [{ S: 1, T: 1 }] };
        }
        if (q.includes("FROM dbo.CrmBooking b") && q.includes("b.BookingNo")) {
          return {
            recordset: [{
              Id: 100,
              BookingNo: "BKG-2026-00100",
              Status: "Approved",
              IsActive: true,
              IsFrozen: false,
              UnitId: 201,
              UnitNo: "A-101",
              BlockName: "Block A",
              ProjectId: sourceProjectId,
              ProjectName: "Phase 1",
              CompanyId: 1,
              CompanyName: "Co 1",
              GrandTotal: 6000000,
              PaidAmount: 1000000,
              CustomerId: 10,
              ApplicantName: "Rohan Das",
              PaymentPlanId: 4,
              DeedStatus: null,
            }],
          };
        }
        if (q.includes("FROM dbo.UnitMaster u") && q.includes("enterprise p")) {
          return {
            recordset: [{
              Id: 202,
              UnitName: "B-202",
              UnitKind: "Flat",
              ProjectId: targetProjectId,
              ProjectName: "Phase 2",
              CompanyId: targetCompanyId,
              CompanyName: "Co 1",
              BlockName: "Block B",
              AreaSqFt: 1200,
              BaseRatePerSqFt: 5500,
              BasePrice: 6600000,
              GstPercent: 5,
              PlanUnitId: 202,
            }],
          };
        }
        if (q.includes("AS Taken")) {
          return { recordset: unitTakenByBooking ? [{ Taken: 1 }] : [] };
        }
        if (q.includes("CrmPropertyChangeRequest") && q.includes("TargetUnitId = @uid")) {
          return { recordset: [] };
        }
        if (/COUNT\([^)]*\)\s+AS\s+Cnt/i.test(q)) {
          return { recordset: [{ Cnt: 0 }] };
        }
        return { recordset: [] };
      });
    }

    it("returns null when application is not linked to an active unit change", async () => {
      const pool = makeSubmitPool({ ucRow: null });
      await expect(submitUnitChangeApplication(pool, 300, { user: { userId: 7 } })).resolves.toBeNull();
    });

    it("refuses with 409 if the applicant was swapped to a different buyer", async () => {
      const pool = makeSubmitPool({
        ucRow: {
          Id: 50, RequestNo: "UC-2026-00050", Status: "Draft", SourceBookingId: 100,
          SourceCustomerId: 10, ApplicantName: "Rohan Das", CustomerId: 99, PreferredUnitId: 202, RatePerSqFt: 5500, PaymentPlanId: 4,
        },
      });
      await expect(submitUnitChangeApplication(pool, 300, { user: { userId: 7 } })).rejects.toMatchObject({
        status: 409,
        message: expect.stringMatching(/Ownership Change/i),
      });
    });

    it("refuses with 409 if plots or multiple units are attached to the unit-change application", async () => {
      const poolWithPlot = makeSubmitPool({ plotCount: 1, unitCount: 0 });
      await expect(submitUnitChangeApplication(poolWithPlot, 300, { user: { userId: 7 } })).rejects.toMatchObject({
        status: 409,
        message: expect.stringMatching(/single constructed unit/i),
      });

      const poolMultiUnit = makeSubmitPool({ plotCount: 0, unitCount: 2 });
      await expect(submitUnitChangeApplication(poolMultiUnit, 300, { user: { userId: 7 } })).rejects.toMatchObject({
        status: 409,
        message: expect.stringMatching(/single constructed unit/i),
      });
    });

    it("refuses with 403 when projectScope excludes either the source booking project or target unit project", async () => {
      const pool = makeSubmitPool({ sourceProjectId: 1, targetProjectId: 2 });
      const denySource = { user: { userId: 7 }, projectScope: [2] };
      await expect(submitUnitChangeApplication(pool, 300, denySource)).rejects.toMatchObject({
        status: 403,
        message: expect.stringMatching(/current booking's project/i),
      });

      const denyTarget = { user: { userId: 7 }, projectScope: [1] };
      let targetErr = null;
      try {
        await submitUnitChangeApplication(pool, 300, denyTarget);
      } catch (e) {
        targetErr = e;
      }
      expect(targetErr).toBeTruthy();
      expect(targetErr.status).toBe(403);
      expect(targetErr.message).toMatch(/new unit's project/i);
    });

    it("refuses with 409 when target unit already has an active booking", async () => {
      const pool = makeSubmitPool({ sourceProjectId: 1, targetProjectId: 1, unitTakenByBooking: true });
      await expect(submitUnitChangeApplication(pool, 300, { user: { userId: 7 } })).rejects.toMatchObject({
        status: 409,
        message: expect.stringMatching(/already booked or held/i),
      });
    });
  });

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
        json(data) {
          if (!settled) { settled = true; resolve({ status: statusCode, body: data }); }
          return this;
        },
        send(data) {
          if (!settled) { settled = true; resolve({ status: statusCode, body: data }); }
          return this;
        },
        end(data) {
          if (!settled) { settled = true; resolve({ status: statusCode, body: data }); }
        },
      };
      app.handle(req, res, (err) => {
        if (err) reject(err);
        else if (!settled) { settled = true; resolve({ status: statusCode, body: null }); }
      });
    });
  }

  describe("Route guards: PUT /api/crm/applications/:id & PUT /api/finance/fund-transfers/:id/reject & GET /unit-changes", () => {
    it("blocks switching a Draft unit-change application to plots or multi-units with 409", async () => {
      mockPoolImpl = makeDb((q) => {
        if (q.includes("FROM dbo.CrmApplication WHERE Id = @id")) {
          return { recordset: [{ Id: 300, PreferredUnitId: 202, Status: "Draft", ProjectId: 1, CompanyId: 1, PaymentPlanId: 4, DepositBankId: null, CustomerId: 10 }] };
        }
        if (q.includes("Status NOT IN ('Completed', 'Rejected', 'Withdrawn')")) {
          return { recordset: [] };
        }
        if (q.includes("TargetApplicationId = @id AND Status = 'Draft'")) {
          return { recordset: [{ RequestNo: "UC-2026-00050" }] };
        }
        return { recordset: [] };
      });

      const app = express();
      app.use("/api/crm/applications", crmApplicationsRouter);

      const resPlots = await invokeApp(app, "PUT", "/api/crm/applications/300", { PreferredPlotIds: [5] });
      expect(resPlots.status).toBe(409);
      expect(resPlots.body.error).toMatch(/UC-2026-00050/);

      const resMulti = await invokeApp(app, "PUT", "/api/crm/applications/300", { PreferredUnitIds: [202, 203] });
      expect(resMulti.status).toBe(409);
      expect(resMulti.body.error).toMatch(/UC-2026-00050/);
    });

    it("writes Finance rejection note onto linked CrmPropertyChangeRequest when rejecting a Fund Transfer", async () => {
      mockTransition.mockResolvedValueOnce({ newStatus: "Rejected" });
      mockPoolImpl = makeDb(() => ({ recordset: [], rowsAffected: [1] }));

      const app = express();
      app.use("/api/finance/fund-transfers", fundTransferRouter);

      const res = await invokeApp(app, "PUT", "/api/finance/fund-transfers/77/reject", { note: "Wrong destination bank ledger" });

      expect(res.status).toBe(200);
      const rejectQuery = mockPoolImpl.queries.find((x) => x.text.includes("UPDATE pcr SET Note = LEFT(@n, 500)"));
      expect(rejectQuery).toBeDefined();
      expect(rejectQuery.inputs.ft).toBe(77);
      expect(rejectQuery.inputs.n).toContain("Wrong destination bank ledger");
      expect(mockBumpCache).toHaveBeenCalledWith("crm-refunds", "crm-bookings");
    });

    it("applies allowlisted sortKey/sortDir and safe fallback on GET /api/crm/bookings/unit-changes", async () => {
      mockPoolImpl = makeDb((q) => {
        if (q.includes("SELECT COUNT_BIG(1) AS Total")) return { recordset: [{ Total: 0 }] };
        return { recordset: [] };
      });

      const app = express();
      app.use("/api/crm/bookings", crmBookingsRouter);

      const resCustomer = await invokeApp(app, "GET", "/api/crm/bookings/unit-changes?status=Open&sortKey=customer&sortDir=asc");
      expect(resCustomer.status).toBe(200);
      const listQ1 = mockPoolImpl.queries.find((x) => x.text.includes("OFFSET @offset ROWS") && x.text.includes("sa.ApplicantName ASC"));
      expect(listQ1).toBeDefined();

      const resBadKey = await invokeApp(app, "GET", "/api/crm/bookings/unit-changes?status=Open&sortKey=DROP_TABLE&sortDir=sideways");
      expect(resBadKey.status).toBe(200);
      const listQ2 = mockPoolImpl.queries.filter((x) => x.text.includes("OFFSET @offset ROWS")).pop();
      expect(listQ2.text).toContain("ORDER BY ISNULL(r.UpdatedAt, r.CreatedAt) DESC, r.Id DESC");
    });
  });

  describe("crmEntityCreation.executeUnitChange retry idempotency", () => {
    it("reuses existing active TargetApplicationId booking on retry without creating a duplicate", async () => {
      const pool = makeDb((q) => {
        if (q.includes("FROM dbo.CrmPropertyChangeRequest r") && q.includes("WHERE r.Id = @rid")) {
          return {
            recordset: [{
              Id: 80,
              RequestNo: "UC-2026-00080",
              Status: "Failed",
              SourceBookingId: 100,
              SourceBookingNo: "BKG-OLD",
              SourceBookingStatus: "UnitChanged",
              SourceAssignedTo: 7,
              TargetApplicationId: 300,
              TargetApplicationStatus: "Converted",
              TargetUnitId: 202,
              RatePerSqFt: 5500,
              PaymentPlanId: 4,
              Reason: "Need higher floor",
              TargetBookingId: null,
            }],
          };
        }
        if (q.includes("FROM dbo.CrmBooking") && q.includes("WHERE ApplicationId = @aid")) {
          return { recordset: [{ id: 955, BookingNo: "BKG-NEW-955" }] };
        }
        if (q.includes("sys.columns") || q.includes("CrmApplicationParkingHold") || q.includes("CrmParkingAllotment")) return { recordset: [] };
        if (q.includes("TargetBookingId, Status FROM dbo.CrmPropertyChangeRequest")) {
          return { recordset: [{ Id: 80, TargetBookingId: 955, Status: "Completed" }] };
        }
        if (q.includes("SELECT TOP 1 oa.Id AS HeldId") && q.includes("AS ToMove")) return { recordset: [] };
        return { recordset: [{ BookingNo: "BKG-NEW-955" }], rowsAffected: [1] };
      });

      await executeUnitChange(pool, 80, { actorUserId: 7, userEmail: "director@civilier.test", userRole: "super_admin" }).catch(() => {});

      expect(mockTransition).not.toHaveBeenCalled();
      const linkUpdate = pool.queries.find((x) => x.text.includes("SET TargetBookingId = @bid") && x.inputs.rid === 80);
      expect(linkUpdate).toBeDefined();
      expect(linkUpdate.inputs.bid).toBe(955);
      expect(pool.queries.some((x) => /INSERT INTO dbo\.\[?CrmBooking\]?[\s(]/i.test(x.text))).toBe(false);
    });
  });
});
