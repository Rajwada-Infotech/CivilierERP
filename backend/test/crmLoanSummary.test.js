process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "loan-summary-test-secret";

const express = require("express");
const { EventEmitter } = require("events");

let mockPoolImpl = null;
let mockProjectScope = null;

jest.mock("../db", () => {
  const type = () => "type";
  const sql = new Proxy({}, {
    get: (_t, k) => Object.assign(type, { toString: () => String(k) }),
  });
  return {
    sql,
    getPool: () => mockPoolImpl,
    connectDB: async () => {},
    closeDB: async () => {},
    isDbReady: async () => true,
  };
});

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/auth", () => (req, _res, next) => {
  req.user = { id: 10, name: "Finance User" };
  next();
});
jest.mock("../middleware/requirePageRight", () => ({
  requirePageRight: () => (_req, _res, next) => next(),
}));
jest.mock("../services/projectScope", () => ({
  crmProjectGuards: (router) => {
    router.use((req, _res, next) => {
      req.projectScope = mockProjectScope;
      next();
    });
  },
  projectPredicate: (_scope, col) => `(${col} IN (1, 2))`,
}));

const router = require("../routes/crmLoanSummary");

function createApp() {
  const app = express();
  app.use(express.json());
  app.use("/crm/loan-summary", router);
  return app;
}

function invokeApp(app, { method = "GET", url = "/" } = {}) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url, "http://localhost");
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.originalUrl = url;
    req.headers = { "content-type": "application/json" };
    req.query = Object.fromEntries(parsedUrl.searchParams.entries());
    req.params = {};
    req.socket = { remoteAddress: "127.0.0.1" };
    req.connection = req.socket;

    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = {};
    res.status = (c) => { res.statusCode = c; return res; };
    res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
    res.getHeader = (k) => res.headers[k.toLowerCase()];
    res.removeHeader = (k) => { delete res.headers[k.toLowerCase()]; };
    res.json = (obj) => { resolve({ status: res.statusCode, body: obj }); return res; };
    res.send = (c) => { resolve({ status: res.statusCode, body: c }); return res; };
    res.end = () => { resolve({ status: res.statusCode, body: null }); return res; };

    app.handle(req, res, (err) => {
      if (err) reject(err);
      else resolve({ status: 404, body: null });
    });
  });
}

describe("crmLoanSummary routes", () => {
  beforeEach(() => {
    mockPoolImpl = null;
    mockProjectScope = null;
  });

  test("GET / filters COALESCE(um.BlockId, b.BlockId), applies projectScope, and returns ApplicationId + ProjectName", async () => {
    let capturedSql = "";
    let capturedInputs = {};
    mockProjectScope = { projectIds: [1, 2] };
    mockPoolImpl = {
      request() {
        const inputs = {};
        const chain = {
          input(n, _t, v) { inputs[n] = v; return chain; },
          query: async (sql) => {
            capturedSql = sql;
            capturedInputs = inputs;
            return {
              recordset: [
                {
                  BookingId: 21,
                  BookingNo: "BKG-2026-00021",
                  ApplicationId: 99,
                  ProjectId: 1,
                  ProjectName: "ROYAL GARDEN",
                  UnitNo: "RG/A1/104",
                  SanctionStatus: "Disbursed",
                  LoanAmount: 4500000,
                  DisbursedAmount: 4500000,
                },
              ],
            };
          },
        };
        return chain;
      },
    };

    const app = createApp();
    const res = await invokeApp(app, {
      url: "/crm/loan-summary?companyId=3&projectId=1&blockId=4",
    });

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].ApplicationId).toBe(99);
    expect(res.body[0].ProjectName).toBe("ROYAL GARDEN");
    expect(capturedInputs).toEqual({ companyId: 3, projectId: 1, blockId: 4 });
    expect(capturedSql).toContain("COALESCE(um.BlockId, b.BlockId) = @blockId");
    expect(capturedSql).toContain("b.ApplicationId");
    expect(capturedSql).toContain("COALESCE(bn.ProjectName, b.ProjectName) AS ProjectName");
    expect(capturedSql).toContain("(b.ProjectId IN (1, 2))");
  });
});
