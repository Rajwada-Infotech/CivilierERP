process.env.NODE_ENV = "test";

const express = require("express");
const request = require("supertest");

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../db", () => {
  const sql = require("mssql");
  const makeRequest = () => {
    const req = {
      input: () => req,
      query: async () => ({ recordset: [] }),
    };
    return req;
  };
  return {
    sql,
    getPool: () => ({ request: makeRequest }),
  };
});

const approvalInboxRouter = require("../routes/approvalInbox");
const app = express();
app.use((req, _res, next) => {
  req.user = { userId: 42, id: 42, role: "engineer", roleId: 4, email: "eng@test.com" };
  req.projectScope = { isRestricted: false, projectIds: [] };
  next();
});
app.use("/api/approval-inbox", approvalInboxRouter);

describe("approvalInbox route gating vs graceful /count fallback", () => {
  it("GET /api/approval-inbox returns 403 when user lacks approval-inbox view right", async () => {
    const res = await request(app).get("/api/approval-inbox");
    expect(res.status).toBe(403);
  });

  it("GET /api/approval-inbox/count returns 200 { count: 0 } when user lacks approval-inbox view right", async () => {
    const res = await request(app).get("/api/approval-inbox/count");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ count: 0 });
  });
});
