process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "brokerage-test-secret";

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
  req.user = { id: 10, name: "CRM User" };
  next();
});
jest.mock("../middleware/requirePageRight", () => ({
  requirePageRight: () => (_req, _res, next) => next(),
  requireAnyPageRight: () => (_req, _res, next) => next(),
}));
jest.mock("../services/projectScope", () => ({
  crmProjectGuards: (router) => {
    router.use((req, _res, next) => {
      req.projectScope = mockProjectScope;
      next();
    });
  },
  crmViaBookingSql: () => "",
  projectPredicate: (_scope, col) => `(${col} IN (1, 2))`,
}));

const router = require("../routes/crmBrokerage");

function createApp() {
  const app = express();
  app.use(express.json());
  app.use("/crm/brokerage", router);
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

describe("crmBrokerage routes", () => {
  beforeEach(() => {
    mockPoolImpl = null;
    mockProjectScope = null;
  });

  test("GET / paginated uses COALESCE(um.BlockId, b.BlockId) across rows, count, and statusCounts", async () => {
    const capturedQueries = [];
    mockProjectScope = { projectIds: [1, 2] };
    mockPoolImpl = {
      request() {
        const inputs = {};
        const chain = {
          input(n, _t, v) { inputs[n] = v; return chain; },
          query: async (sql) => {
            capturedQueries.push({ sql, inputs });
            if (sql.includes("SELECT COUNT(*) AS total")) {
              return { recordset: [{ total: 2 }] };
            }
            if (sql.includes("GROUP BY br.Status")) {
              return {
                recordset: [
                  { Status: "Pending", IsLocked: false, n: 1, net: 50000 },
                  { Status: "Pending", IsLocked: true, n: 1, net: 75000 },
                ],
              };
            }
            return {
              recordset: [
                {
                  Id: 11,
                  BookingId: 21,
                  BookingNo: "BKG-2026-00021",
                  ApplicationId: 88,
                  ProjectName: "ROYAL GARDEN",
                  BrokerName: "ABC Realty",
                  Status: "Pending",
                  IsLocked: 0,
                  NetPayable: 50000,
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
      url: "/crm/brokerage?page=1&pageSize=25&blockId=5&projectId=1",
    });

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.rows[0].ApplicationId).toBe(88);
    expect(res.body.rows[0].ProjectName).toBe("ROYAL GARDEN");
    expect(res.body.counts).toEqual({ All: 2, Pending: 2 });
    expect(res.body.statusCounts).toEqual({
      Pending: { count: 1, net: 50000 },
      Locked: { count: 1, net: 75000 },
    });
    expect(capturedQueries).toHaveLength(3);
    for (const q of capturedQueries) {
      expect(q.sql).toContain("COALESCE(um.BlockId, b.BlockId) = @blockId");
      expect(q.sql).toContain("LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId");
      expect(q.sql).toContain("(b.ProjectId IN (1, 2))");
    }
  });
});
