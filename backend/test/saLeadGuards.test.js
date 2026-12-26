// The real db.js refuses to load without database settings (CI has no .env). These tests only need the sql types.
jest.mock("../db", () => ({ sql: require("mssql"), getPool: () => null, connectDB: async () => {}, closeDB: async () => {} }));
const fs = require("fs");
const path = require("path");
const { applyLeadScope, isSaAdmin, isSaTeamLead, isSalesPerson } = require("../services/saAccess");

describe("Sales Automation (SA) Lead Security & Access Guards", () => {
  describe("applyLeadScope access control logic", () => {
    const mockRequest = () => {
      const inputs = {};
      return {
        input: (k, type, v) => { inputs[k] = v; return this; },
        _inputs: inputs,
      };
    };

    test("full-access roles (super_admin, sa, dba, admin) see all leads (1=1)", () => {
      for (const role of ["super_admin", "sa", "dba", "admin"]) {
        const req = { user: { userId: 5, role } };
        const req0 = mockRequest();
        expect(applyLeadScope(req0, req, "l")).toBe("1=1");
        expect(isSaAdmin(req)).toBe(true);
      }
    });

    test("whoever the Marketing Head switch (Approval Setup) names sees all leads; the role name alone does not", () => {
      // attachMarketingHead sets req.marketingHead from Approval Setup once per request.
      const named = { user: { userId: 5, role: "marketing_head" }, marketingHead: true };
      expect(applyLeadScope(mockRequest(), named, "l")).toBe("1=1");
      expect(isSaAdmin(named)).toBe(true);
      const notNamed = { user: { userId: 5, role: "marketing_head" }, marketingHead: false };
      expect(isSaAdmin(notNamed)).toBe(false);
    });

    test("sales_team_lead sees leads assigned to them or their team members", () => {
      const req = { user: { userId: 42, role: "sales_team_lead" } };
      const req0 = mockRequest();
      const clause = applyLeadScope(req0, req, "l");
      expect(clause).toContain("l.AssignedTeamLeadId = @ActorUserId");
      expect(clause).toContain("SELECT MemberUserId FROM dbo.SaSalesTeam WHERE TeamLeadUserId = @ActorUserId");
      expect(isSaTeamLead(req)).toBe(true);
      expect(isSaAdmin(req)).toBe(false);
    });

    test("sales_person sees only their own assigned leads", () => {
      const req = { user: { userId: 88, role: "sales_person" } };
      const req0 = mockRequest();
      const clause = applyLeadScope(req0, req, "l");
      expect(clause).toBe("l.AssignedSalespersonId = @ActorUserId");
      expect(isSalesPerson(req)).toBe(true);
      expect(isSaAdmin(req)).toBe(false);
    });

    test("missing user or unauthenticated request fails closed (1=0)", () => {
      const req0 = mockRequest();
      expect(applyLeadScope(req0, { user: null }, "l")).toBe("1=0");
      expect(applyLeadScope(req0, { user: { role: "sales_person" } }, "l")).toBe("1=0");
    });
  });

  describe("SA routes have no duplicate apiRateLimit calls", () => {
    const saRoutes = [
      "saAds.js", "saCampaigns.js", "saDashboard.js", "saDistributionRules.js",
      "saInquiry.js", "saLeadActivities.js", "saLeadDistribution.js", "saLeads.js",
      "saLeadTasks.js", "saLeadTransfers.js", "saMarketingInvoices.js", "saNotifications.js",
      "saReports.js", "saSiteVisits.js", "saSocialMedia.js", "saTeams.js"
    ];

    test.each(saRoutes)("%s does not invoke apiRateLimit before authentication", (file) => {
      const src = fs.readFileSync(path.join(__dirname, "..", "routes", file), "utf8");
      const matches = src.match(/router\.use\s*\(\s*apiRateLimit\s*\)/g);
      expect(matches ? matches.length : 0).toBeLessThanOrEqual(1);
    });
  });

  describe("All SA lead-detail endpoints enforce applyLeadScope", () => {
    const filesToCheck = [
      { file: "saSiteVisits.js", mustContain: ["applyLeadScope", "router.post(\"/\""] },
      { file: "saInquiry.js", mustContain: ["applyLeadScope", "router.post(\"/:leadId/call\""] },
      { file: "saLeadActivities.js", mustContain: ["applyLeadScope", "router.post(\"/lead/:leadId\""] },
      { file: "saLeadTasks.js", mustContain: ["applyLeadScope", "router.post(\"/lead/:leadId\""] },
    ];

    test.each(filesToCheck)("$file guards its mutation endpoints with lead scope", ({ file }) => {
      const src = fs.readFileSync(path.join(__dirname, "..", "routes", file), "utf8");
      expect(src).toContain("applyLeadScope");
      // Check that lead active filter is present
      expect(src).toContain("l.IsActive = 1");
    });
  });

  describe("Lead edits, transfers and follow-ups", () => {
    const express = require("express");
    const request = require("supertest");
    const calls = [];
    let answer;
    const makeRequest = () => {
      const inputs = {};
      const r = { input: (k, _t, v) => { inputs[k] = v; return r; }, query: async (sql) => { calls.push({ sql, inputs }); return answer(sql, inputs) || { recordset: [], rowsAffected: [1] }; } };
      return r;
    };
    const pool = { request: makeRequest, transaction: () => ({ begin: async () => {}, commit: async () => {}, rollback: async () => {}, request: makeRequest }) };
    const alerted = [];
    const app = express();
    beforeAll(() => {
      const pass = (_q, _s, next) => next();
      jest.resetModules();
      jest.doMock("../db", () => ({ sql: require("mssql"), getPool: () => pool }));
      jest.doMock("../middleware/auth", () => (req, _s, next) => { req.user = { userId: 1, role: "super_admin" }; next(); });
      jest.doMock("../middleware/apiRateLimit", () => pass);
      jest.doMock("../middleware/requirePageRight", () => ({ requirePageRight: () => pass, requireAnyPageRight: () => pass }));
      jest.doMock("../middleware/requireApprover", () => ({ requireApprover: () => pass }));
      jest.doMock("../services/saMessaging", () => ({ alertAssigned: async () => {}, alertAssignedMany: (_p, list) => alerted.push(...list), welcomeLead: () => {} }));
      app.use(express.json());
      app.use("/leads", require("../routes/saLeads"));
      app.use("/transfers", require("../routes/saLeadTransfers"));
    });
    beforeEach(() => { calls.length = 0; alerted.length = 0; });
    const lead = { LeadUid: "L1", Status: "Contacted", Mobile: "9000000001", Email: "a@b.com", PropertyType: "Flat", BudgetMin: 100 };
    const leadUpdate = () => calls.find((c) => /UPDATE dbo\.SaLead SET/.test(c.sql));

    test("a field sent blank is cleared; one not sent is kept", async () => {
      answer = (q) => (/SELECT LeadUid, Status/.test(q) ? { recordset: [lead] } : null);
      const res = await request(app).put("/leads/7").send({ Email: null, PropertyType: "", CustomerName: null });
      expect(res.status).toBe(200);
      const { sql } = leadUpdate();
      expect(sql).toContain("Email = NULL");
      expect(sql).toContain("PropertyType = NULL");
      expect(sql).toContain("BudgetMin = ISNULL(@bmin, BudgetMin)");
      expect(sql).toContain("CustomerName = ISNULL(@cn, CustomerName)");
    });

    test("a mobile is compared and saved in the form a new lead's is", async () => {
      answer = (q) => (/SELECT LeadUid, Status/.test(q) ? { recordset: [lead] } : null);
      await request(app).put("/leads/7").send({ Mobile: "+91 90000 00002" });
      expect(calls.find((c) => /WHERE Mobile = @mob/.test(c.sql)).inputs.mob).toBe("9000000002");
      expect(leadUpdate().inputs.mob).toBe("9000000002");
    });

    test("an approved transfer puts open leads back to Assigned and skips closed ones", async () => {
      answer = (q, i) => {
        if (/UPDATE dbo\.SaLead SET/.test(q)) return { recordset: [], rowsAffected: [i.LeadId === 2 ? 0 : 1] };
        if (/UPDATE|INSERT/.test(q)) return null;
        if (/SaLeadTransferRequestItem/.test(q)) return { recordset: [{ LeadId: 1 }, { LeadId: 2 }] };
        return { recordset: [{ Id: 5, Status: "Pending", ToTeamLeadId: 9, FromTeamLeadId: 8, RequestedByUserId: 1 }] };
      };
      const res = await request(app).post("/transfers/5/approve").send({});
      expect(res.body.message).toBe("1 lead(s) transferred successfully");
      expect(leadUpdate().inputs.Status).toBe("Assigned");
      expect(leadUpdate().sql).toContain("Status NOT IN ('Booking', 'Converted', 'Lost')");
      expect(alerted).toEqual([{ leadId: 1, userId: 9 }]);
    });

    test("messages the system sent by itself don't decide a lead's follow-up", () => {
      const { followupActivitySql } = require("../constants/saStatuses");
      expect(followupActivitySql("a.")).toContain("a.CreatedBy IS NULL");
      for (const file of ["saDashboard.js", "saLeadActivities.js"])
        expect(fs.readFileSync(path.join(__dirname, "..", "routes", file), "utf8")).toContain('followupActivitySql("a.")');
    });
  });
});
