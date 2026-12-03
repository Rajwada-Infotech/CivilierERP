process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "bank-details-test-secret";

const express = require("express");
const { EventEmitter } = require("events");

let mockPoolImpl = null;
let mockUser = { id: 10, name: "CRM Exec" };
let mockApprover = false;
let mockProjectScope = null;
let mockLegalStarted = false;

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
    queryWithRetry: async (pool, fn) => fn(pool.request()),
  };
});

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());

jest.mock("../middleware/auth", () => (req, _res, next) => {
  req.user = mockUser;
  next();
});

jest.mock("../middleware/requirePageRight", () => ({
  requirePageRight: () => (_req, _res, next) => next(),
  requireAnyPageRight: () => (_req, _res, next) => next(),
}));

jest.mock("../services/approvalService", () => ({
  isApproverFor: async () => mockApprover,
}));

jest.mock("../services/crmWorkflowGuards", () => ({
  maybeAutoCreateAgreement: async () => null,
  requireApprovedBooking: async () => ({ ok: true }),
  isLegalWorkStarted: async () => mockLegalStarted,
}));

jest.mock("../services/crmOnAccountCoverage", () => ({
  isMilestoneOneCoveredByOnAccount: async () => false,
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

const router = require("../routes/crmCustomerBankDetails");

function createApp() {
  const app = express();
  app.use(express.json());
  app.use("/crm/customer-bank-details", router);
  return app;
}

function invokeApp(app, { method = "GET", url = "/", body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    const parsedUrl = new URL(url, "http://localhost");
    req.method = method;
    req.url = url;
    req.originalUrl = url;
    req.headers = { "content-type": "application/json", ...headers };
    req.body = body;
    req.query = Object.fromEntries(parsedUrl.searchParams.entries());
    req.params = {};
    req.socket = { remoteAddress: "127.0.0.1" };
    req.connection = req.socket;

    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = {};
    let payload = "";

    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
    res.setHeader = (k, v) => {
      res.headers[k.toLowerCase()] = v;
    };
    res.getHeader = (k) => res.headers[k.toLowerCase()];
    res.removeHeader = (k) => {
      delete res.headers[k.toLowerCase()];
    };
    res.json = (obj) => {
      payload = JSON.stringify(obj);
      res.headers["content-type"] = "application/json";
      resolve({ status: res.statusCode, body: obj, text: payload });
      return res;
    };
    res.send = (chunk) => {
      payload = typeof chunk === "string" ? chunk : String(chunk ?? "");
      try {
        resolve({ status: res.statusCode, body: JSON.parse(payload), text: payload });
      } catch {
        resolve({ status: res.statusCode, body: payload, text: payload });
      }
      return res;
    };
    res.end = (chunk) => {
      if (chunk !== undefined) return res.send(chunk);
      resolve({ status: res.statusCode, body: payload, text: payload });
      return res;
    };

    app.handle(req, res, (err) => {
      if (err) reject(err);
      else resolve({ status: 404, body: null, text: "" });
    });
  });
}

function makePool(queryImpl) {
  return {
    request() {
      const inputs = {};
      const chain = {
        input(name, _type, val) {
          inputs[name] = val;
          return chain;
        },
        query: async (sql) => queryImpl(sql, inputs),
      };
      return chain;
    },
  };
}

describe("crmCustomerBankDetails routes", () => {
  beforeEach(() => {
    mockUser = { id: 10, name: "CRM Exec" };
    mockApprover = false;
    mockProjectScope = null;
    mockLegalStarted = false;
    mockPoolImpl = null;
  });

  test("GET / uses COALESCE(um.BlockId, b.BlockId) and selects ApplicationId", async () => {
    let capturedSql = "";
    let capturedInputs = {};
    mockProjectScope = { projectIds: [1, 2] };
    mockPoolImpl = makePool(async (sql, inputs) => {
      capturedSql = sql;
      capturedInputs = inputs;
      return {
        recordset: [
          {
            BookingId: 5,
            BookingNo: "BKG-2026-00005",
            ApplicationId: 88,
            ProjectId: 1,
            ApplicantName: "RAHUL SHARMA",
            IsComplete: 1,
          },
        ],
      };
    });

    const app = createApp();
    const res = await invokeApp(app, {
      method: "GET",
      url: "/crm/customer-bank-details?companyId=2&projectId=1&blockId=7",
    });

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].ApplicationId).toBe(88);
    expect(capturedInputs).toEqual({ companyId: 2, projectId: 1, blockId: 7 });
    expect(capturedSql).toContain("COALESCE(um.BlockId, b.BlockId) = @blockId");
    expect(capturedSql).toContain("b.ApplicationId");
    expect(capturedSql).toContain("(b.ProjectId IN (1, 2))");
  });

  test("GET /booking/:bookingId returns Milestone 1 gate flags and customer prefill", async () => {
    mockPoolImpl = makePool(async (sql) => {
      if (sql.includes("SELECT b.FinancingType")) {
        return {
          recordset: [{ FinancingType: "LoanFinanced", Milestone1Status: "Paid", Milestone1Id: 1 }],
        };
      }
      if (sql.includes("FROM dbo.CrmCustomerBankDetail")) {
        return { recordset: [] };
      }
      if (sql.includes("JOIN dbo.CrmCustomer c")) {
        return {
          recordset: [
            {
              PanNo: "XXXXX1234F",
              AccountHolderName: "Anita Roy",
              AadhaarNo: "XXXXXXXX9012",
              Occupation: "Salaried",
              AnnualIncome: 1200000,
            },
          ],
        };
      }
      return { recordset: [] };
    });

    const app = createApp();
    const res = await invokeApp(app, {
      method: "GET",
      url: "/crm/customer-bank-details/booking/12",
    });

    expect(res.status).toBe(200);
    expect(res.body.FinancingType).toBe("LoanFinanced");
    expect(res.body.AccountHolderName).toBe("Anita Roy");
    expect(res.body._prefilledFrom).toBe("customer");
  });

  test("PUT /booking/:bookingId rejects unassigned non-approver with 403", async () => {
    mockUser = { id: 99, name: "Other User" };
    mockApprover = false;
    mockPoolImpl = makePool(async (sql) => {
      if (sql.includes("SELECT AssignedTo, FinancingType FROM dbo.CrmBooking")) {
        return { recordset: [{ AssignedTo: 10, FinancingType: "SelfFunded" }] };
      }
      return { recordset: [] };
    });

    const app = createApp();
    const res = await invokeApp(app, {
      method: "PUT",
      url: "/crm/customer-bank-details/booking/12",
      body: { BankName: "SBI" },
    });

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/assigned/i);
  });

  test("PUT /booking/:bookingId rejects invalid FinancingType with 400", async () => {
    mockApprover = true;
    mockPoolImpl = makePool(async (sql) => {
      if (sql.includes("SELECT AssignedTo, FinancingType FROM dbo.CrmBooking")) {
        return { recordset: [{ AssignedTo: 10, FinancingType: "SelfFunded" }] };
      }
      return { recordset: [] };
    });

    const app = createApp();
    const res = await invokeApp(app, {
      method: "PUT",
      url: "/crm/customer-bank-details/booking/12",
      body: { FinancingType: "CashOnly" },
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/FinancingType/i);
  });

  test("PUT /booking/:bookingId allows FinancingType change when legal work started, but blocks KYC edit", async () => {
    mockApprover = true;
    mockLegalStarted = true;
    let updatedFinancing = false;
    mockPoolImpl = makePool(async (sql) => {
      if (sql.includes("SELECT AssignedTo, FinancingType FROM dbo.CrmBooking")) {
        return { recordset: [{ AssignedTo: 10, FinancingType: "SelfFunded" }] };
      }
      if (sql.includes("UPDATE dbo.CrmBooking SET FinancingType")) {
        updatedFinancing = true;
        return { rowsAffected: [1] };
      }
      return { recordset: [] };
    });

    const app = createApp();
    const resFt = await invokeApp(app, {
      method: "PUT",
      url: "/crm/customer-bank-details/booking/12",
      body: { FinancingType: "LoanFinanced" },
    });
    expect(updatedFinancing).toBe(true);
    expect(resFt.status).toBe(200);

    const resKyc = await invokeApp(app, {
      method: "PUT",
      url: "/crm/customer-bank-details/booking/12",
      body: { BankName: "ICICI Bank" },
    });
    expect(resKyc.status).toBe(400);
    expect(resKyc.body.error).toMatch(/documents uploaded/i);
  });
});
