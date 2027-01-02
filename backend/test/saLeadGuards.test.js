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
      const req = { user: { userId: 42, role: "any" }, salesKind: "lead" };
      const req0 = mockRequest();
      const clause = applyLeadScope(req0, req, "l");
      expect(clause).toContain("l.AssignedTeamLeadId = @ActorUserId");
      expect(clause).toContain("SELECT MemberUserId FROM dbo.SaSalesTeam WHERE TeamLeadUserId = @ActorUserId");
      expect(isSaTeamLead(req)).toBe(true);
      expect(isSaAdmin(req)).toBe(false);
    });

    test("sales_person sees only their own assigned leads", () => {
      const req = { user: { userId: 88, role: "any" }, salesKind: "person" };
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

  describe("who sells is set in Approval Setup, never by a role name", () => {
    const load = (levels, users = []) => {
      jest.resetModules();
      const query = async (q) => {
        if (/ApprovalWorkflows/.test(q)) { if (!levels) throw new Error("down"); return { recordset: Object.entries(levels).map(([m, l]) => ({ modules: JSON.stringify([m]), LevelsJson: JSON.stringify([{ id: 1, userIds: [], roles: [], ...l }]) })) }; }
        return { recordset: users };
      };
      const r = { input: () => r, query };
      const pool = { request: () => r };
      jest.doMock("../db", () => ({ sql: require("mssql"), getPool: () => pool }));
      return { ...require("../services/saAccess"), pool };
    };

    test("a role or a person named by a switch counts; nobody else does, whatever their role is called", async () => {
      const find = await load({ "sales-team-lead": { roles: ["Sales Manager"], userIds: [7] }, salesperson: { roles: ["Pre-Sales Executive", "Sales Manager"] } }).salesKindFinder();
      expect(find(1, "Pre-Sales Executive")).toBe("person");
      expect(find(2, "Sales Manager")).toBe("lead"); // named by both
      expect(find(7, "Accountant")).toBe("lead");
      expect([find(3, "sales_person"), find(4, "sales_team_lead"), find(5, undefined)]).toEqual([null, null, null]);
    });

    test("a full-access role passes every switch but sells only when the person is named", async () => {
      const find = await load({ "sales-team-lead": {}, salesperson: { roles: ["admin"], userIds: [9] } }).salesKindFinder();
      expect([find(8, "admin"), find(9, "admin"), find(8, "super_admin")]).toEqual([null, "person", null]);
    });

    test("with no switch nobody sells; when the switches can't be read a person sees only their own", async () => {
      expect((await load({}).salesKindFinder())(1, "sales_person")).toBe(null);
      const a = load(null);
      const req = { user: { userId: 5, role: "sales_person" } };
      const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
      await new Promise((next) => a.attachMarketingHead(req, null, next));
      quiet.mockRestore();
      expect(req.salesKind).toBe("person");
      expect(a.ownFiguresOnly(req)).toBe(true);
    });

    test("the lists hold each active person once, by what the switches say", async () => {
      const a = load({ "sales-team-lead": { userIds: [1] }, salesperson: { roles: ["Pre-Sales Executive"] } },
        [{ Id: 1, Role: "Pre-Sales Executive" }, { Id: 2, Role: "Pre-Sales Executive" }, { Id: 3, Role: "Accountant" }]);
      expect(await a.salesPeople(a.pool)).toMatchObject({ leads: "[1]", people: "[2]" });
    });

    test("no Sales Automation route or screen decides by a sales role name", () => {
      const files = [...["routes", "services"].flatMap((d) => fs.readdirSync(path.join(__dirname, "..", d)).filter((f) => /^sa[A-Z].*\.js$/.test(f)).map((f) => path.join(__dirname, "..", d, f))),
        ...["pages/SalesAutomation", "components/sa"].flatMap((d) => fs.readdirSync(path.join(__dirname, "../../src", d)).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(__dirname, "../../src", d, f)))];
      expect(files.length).toBeGreaterThan(30);
      for (const f of files) expect(fs.readFileSync(f, "utf8")).not.toMatch(/["']sales_(person|team_lead)["']/);
    });
  });

  describe("SA routes have no duplicate apiRateLimit calls", () => {
    const saRoutes = [
      "saAds.js", "saCampaigns.js", "saDashboard.js", "saDistributionRules.js",
      "saInquiry.js", "saLeadActivities.js", "saLeadDistribution.js", "saLeads.js",
      "saLeadTasks.js", "saLeadTransfers.js", "saNotifications.js",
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
    // Approval Setup as migration 809 leaves it.
    const SWITCHED = { "sales-team-lead": "sales_team_lead", salesperson: "sales_person" };
    const switches = () => Object.entries(SWITCHED).map(([m, role]) => ({ modules: JSON.stringify([m]), LevelsJson: JSON.stringify([{ id: 1, userIds: [], roles: [role] }]) }));
    const makeRequest = () => {
      const inputs = {};
      const r = { input: (k, _t, v) => { inputs[k] = v; return r; }, query: async (sql) => { if (/ApprovalWorkflows/.test(sql)) return { recordset: switches() }; calls.push({ sql, inputs }); return answer(sql, inputs) || { recordset: [], rowsAffected: [1] }; } };
      return r;
    };
    const pool = { request: makeRequest, transaction: () => ({ begin: async () => {}, commit: async () => {}, rollback: async () => {}, request: makeRequest }) };
    const alerted = [];
    const app = express();
    beforeAll(() => {
      const pass = (_q, _s, next) => next();
      jest.resetModules();
      jest.doMock("../db", () => ({ sql: require("mssql"), getPool: () => pool }));
      jest.doMock("../middleware/auth", () => (req, _s, next) => { req.user = { userId: 1, role: req.headers["x-role"] || "super_admin" }; require("../services/saAccess").attachMarketingHead(req, _s, next); });
      jest.doMock("../middleware/apiRateLimit", () => pass);
      jest.doMock("../middleware/requirePageRight", () => ({ requirePageRight: () => pass, requireAnyPageRight: () => pass, hasAnyPageAction: async () => false }));
      jest.doMock("../middleware/requireApprover", () => ({ requireApprover: () => pass }));
      jest.doMock("../services/saMessaging", () => ({ alertAssigned: async () => {}, alertAssignedMany: (_p, list) => alerted.push(...list), welcomeLead: () => {} }));
      app.use(express.json());
      app.use("/leads", require("../routes/saLeads"));
      app.use("/distribution", require("../routes/saLeadDistribution"));
      app.use("/transfers", require("../routes/saLeadTransfers"));
      app.use("/visits", require("../routes/saSiteVisits"));
      app.use("/dashboard", require("../routes/saDashboard"));
    });
    beforeEach(() => { calls.length = 0; alerted.length = 0; });
    const lead = { LeadUid: "L1", Status: "Contacted", Mobile: "9000000001", Email: "a@b.com", PropertyType: "Flat", BudgetMin: 100 };
    const leadUpdate = () => calls.find((c) => /UPDATE dbo\.SaLead SET/.test(c.sql));

    test("All Leads: every query keeps to the person's own leads, and an unknown filter or sort is ignored", async () => {
      answer = (q) => (/GROUP BY l\.Status/.test(q) ? { recordset: [{ Status: "New", Leads: 3 }, { Status: "Lost", Leads: 2 }] } : /AS OpenLeads/.test(q) ? { recordset: [{ OpenLeads: 3 }] } : null);
      const res = await request(app).get("/leads/list?q=%25&stage=Lost&figure=constructor&sort=l.Id;DROP&page=3&pageSize=9999&salesperson=abc").set("x-role", "sales_person");
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ total: 2, everyStage: 5, stages: { New: 3, Lost: 2 }, figures: { OpenLeads: 3 } });
      expect(calls).toHaveLength(3);
      for (const c of calls) { expect(c.sql).toContain("l.AssignedSalespersonId = @ActorUserId"); expect(c.sql).not.toMatch(/DROP|constructor/); }
      expect(calls[0].sql).toContain("OFFSET 400 ROWS FETCH NEXT 200 ROWS ONLY");
      expect(calls[0].inputs).toMatchObject({ q: "%", stage: "Lost" });
      expect(calls[1].inputs).not.toHaveProperty("stage");
    });

    test("All Leads: a finished lead shows no next call, and an export has no page limit", async () => {
      answer = (q) => (/OPENJSON/.test(q) ? { recordset: [{ Id: 8, Status: "FollowUp" }, { Id: 7, Status: "Lost", Email: null }] }
        : { recordset: [{ Id: 7, NextFollowupDate: "2026-01-01" }, { Id: 8, NextFollowupDate: "2026-01-02" }] });
      const res = await request(app).get("/leads/list?all=1");
      expect(res.body).toEqual({ rows: [{ Id: 7, Status: "Lost" }, { Id: 8, Status: "FollowUp", NextFollowupDate: "2026-01-02" }] });
      expect(calls[0].sql).not.toMatch(/OFFSET \d/);
    });

    test("Calls: one lead is read within the person's own leads, and who to call includes those left without a date", async () => {
      answer = () => ({ recordset: [] });
      await request(app).get("/leads/list?all=1&lead=7").set("x-role", "sales_person");
      expect(calls[0].inputs).toMatchObject({ lead: 7 });
      expect(calls[0].sql).toContain("l.Id = @lead");
      expect(calls[0].sql).toContain("l.AssignedSalespersonId = @ActorUserId");
      await request(app).get("/leads/list?all=1&figure=ToCall");
      expect(calls[1].sql).toMatch(/last\.NextFollowupDate <= [\s\S]*OR \(last\.NextFollowupDate IS NULL/);
    });

    test("Calls: picking a salesperson narrows the list, the stages and the figures, within the person's own leads", async () => {
      answer = () => ({ recordset: [] });
      await request(app).get("/leads/list?whose=26").set("x-role", "sales_team_lead");
      expect(calls).toHaveLength(3);
      for (const c of calls) {
        expect(c.inputs).toMatchObject({ whose: 26 });
        expect(c.sql).toContain("l.AssignedSalespersonId = @whose");
        expect(c.sql).toContain("@ActorUserId");
      }
    });

    test("Stage Board: every query keeps to the person's own leads, the counts of the flags ignore the chosen flag, and odd input is ignored", async () => {
      answer = (q) => (/AS OpenLeads/.test(q) ? { recordset: [{ OpenLeads: 3, Stuck: 1 }] } : /AVG\(/.test(q) ? { recordset: [{ Status: "New", Leads: 3, Budget: 5, Days: 2 }] } : null);
      const res = await request(app).get("/leads/board?figure=Stuck&show=New:30,constructor:5,Lost:x,Visited:9999").set("x-role", "sales_person");
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ stages: { New: { Leads: 3, Budget: 5, Days: 2 } }, figures: { Stuck: 1 }, stuckDays: 14, moves: { Converted: ["Converted", "FollowUp", "Lost"] } });
      expect(calls).toHaveLength(3);
      for (const c of calls) { expect(c.sql).toContain("l.AssignedSalespersonId = @ActorUserId"); expect(c.sql).not.toContain("constructor"); }
      expect(calls[0].sql).toContain("CASE x.Status WHEN 'New' THEN 30 WHEN 'Visited' THEN 200 ELSE 10 END");
      const where = (c) => c.sql.slice(c.sql.lastIndexOf("WHERE l.IsActive = 1"));
      expect(where(calls[1])).toContain("stage.Since <");
      expect(where(calls[2])).not.toContain("stage.Since <");
    });

    test("Distribution: waiting leads, history and who has room keep to a team lead's own team", async () => {
      answer = () => ({ recordset: [] });
      for (const url of ["/distribution/pending?level=2&page=2", "/distribution", "/distribution/room?level=2"]) {
        calls.length = 0;
        expect((await request(app).get(url).set("x-role", "sales_team_lead")).status).toBe(200);
        for (const c of calls.filter((x) => /dbo\.Sa/.test(x.sql))) expect(c.sql).toMatch(/TeamLeadUserId = @(ActorUserId|me)/);
      }
      await request(app).get("/distribution/pending?level=1&page=2");
      expect(calls.some((c) => c.sql.includes("OFFSET 25 ROWS FETCH NEXT 25 ROWS ONLY"))).toBe(true);
    });

    test("Distribution: a New lead its team lead added themself still becomes Assigned, and the change is noted", async () => {
      answer = (q) => (/WITH \(UPDLOCK/.test(q) ? { recordset: [{ AssignedTeamLeadId: 9, assignedTo: 9 }] } : null);
      const give = (level) => request(app).post("/distribution/distribute").send({ level, method: "Equal", leadIds: [4], assignments: [{ userId: 9, leadIdList: [4] }] });
      expect((await give(1)).body).toMatchObject({ distributed: 1, skipped: 0 });
      expect(leadUpdate().sql).toMatch(/INSERT INTO dbo\.SaLeadAudit[\s\S]*'Assigned'[\s\S]*UPDATE dbo\.SaLead SET AssignedTeamLeadId = @tuid, Status = 'Assigned'/);
      calls.length = 0;
      expect((await give(2)).body).toMatchObject({ distributed: 0 });
      expect(leadUpdate()).toBeUndefined();
    });

    test("Transfers: a team lead gets only the requests they raised, a page at a time", async () => {
      answer = (q) => (/PendingLeads/.test(q) ? { recordset: [{ Total: 12, Pending: 2, Approved: 9, ApprovedMonth: 4 }] } : null);
      const res = await request(app).get("/transfers?status=Approved&month=1&page=2").set("x-role", "sales_person");
      expect(res.body).toMatchObject({ rows: [], total: 4, figures: { Pending: 2 } });
      const read = calls.filter((c) => /SaLeadTransferRequest r/.test(c.sql));
      expect(read).toHaveLength(2);
      for (const c of read) expect(c.sql).toContain("r.RequestedByUserId = @ActorId");
      expect(read[0].sql).toContain("OFFSET 10 ROWS");
    });

    test("a call and any other contact move the lead and keep its interest by one shared rule", () => {
      const read = (f) => fs.readFileSync(path.join(__dirname, "../routes", f), "utf8");
      for (const f of ["saInquiry.js", "saLeadActivities.js"]) {
        expect(read(f)).toContain(".query(AFTER_CONTACT_SQL)");
        expect(read(f)).not.toMatch(/UPDATE dbo\.SaLead\s/);
      }
      const { AFTER_CONTACT_SQL } = require("../constants/saStatuses");
      expect(AFTER_CONTACT_SQL).toContain("WHEN @type = 'Note' THEN l.Status");
      expect(AFTER_CONTACT_SQL).toContain("Classification = ISNULL(@cl, l.Classification)");
    });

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

    test("a lost reason comes from the list, may be left out, and never stops a lead being lost", async () => {
      answer = (q) => (/SELECT LeadUid, Status/.test(q) ? { recordset: [lead] } : null);
      expect((await request(app).put("/leads/7").send({ Status: "Lost", LostReason: "Because" })).status).toBe(400);
      expect(leadUpdate()).toBeUndefined();
      expect((await request(app).put("/leads/7").send({ Status: "Lost" })).status).toBe(200);
      expect((await request(app).put("/leads/7").send({ Status: "Lost", LostReason: "Price too high" })).status).toBe(200);
    });

    test("losing a lead calls off its coming visits, once; other changes leave its visits alone", async () => {
      const calledOff = () => calls.filter((c) => /UPDATE dbo\.SaSiteVisit SET Status = 'Cancelled'/.test(c.sql));
      answer = (q) => (/SELECT LeadUid, Status/.test(q) ? { recordset: [lead] } : null);
      await request(app).put("/leads/7").send({ Status: "Lost" });
      expect(calledOff()).toHaveLength(1);
      expect(calledOff()[0].inputs.id).toBe(7);
      expect(calledOff()[0].sql).toMatch(/PreferredDate >= /);
      await request(app).put("/leads/7").send({ CustomerName: "Asha" });
      answer = (q) => (/SELECT LeadUid, Status/.test(q) ? { recordset: [{ ...lead, Status: "Lost" }] } : null);
      await request(app).put("/leads/7").send({ Status: "Lost", LostReason: "Price too high" });
      expect(calledOff()).toHaveLength(1);
    });

    test("a lead sent to CRM comes back to Sales only while no live application uses it, and can be sent again", async () => {
      const sent = (InUse) => (q) => (/SELECT LeadUid, Status/.test(q) ? { recordset: [{ ...lead, Status: "Converted" }] } : /AS InUse/.test(q) ? { recordset: [{ InUse }] } : null);
      answer = sent(1);
      for (const Status of ["FollowUp", "Lost"]) expect((await request(app).put("/leads/7").send({ Status })).status).toBe(409);
      expect(leadUpdate()).toBeUndefined();
      answer = sent(0);
      for (const Status of ["New", "Visited", "Booking"]) expect((await request(app).put("/leads/7").send({ Status })).status).toBe(400);
      expect((await request(app).put("/leads/7").send({ CustomerRemarks: "x" })).status).toBe(200);
      expect(leadUpdate().sql).not.toContain("CrmApplicationId = NULL");
      calls.length = 0;
      expect((await request(app).put("/leads/7").send({ Status: "FollowUp" })).status).toBe(200);
      expect(leadUpdate().sql).toContain("CrmApplicationId = NULL");
    });

    test("what was learnt is saved only on a lead the person can open, and only for the three known kinds", async () => {
      answer = () => ({ recordset: [], rowsAffected: [0] });
      expect((await request(app).post("/leads/7/learnt/people").set("x-role", "sales_person").send({ Name: "Rohit" })).status).toBe(404);
      expect((await request(app).post("/leads/7/learnt/constructor").send({ Name: "Rohit" })).status).toBe(404);
      expect(calls.some((c) => /INSERT INTO dbo\.SaLeadPerson/.test(c.sql))).toBe(false);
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

    test("only a dated entry or a real conversation decides a lead's follow-up", () => {
      const { followupActivitySql, nextFollowupSql } = require("../constants/saStatuses");
      expect(followupActivitySql("a.")).toBe("(a.NextFollowupDate IS NOT NULL OR a.ActivityType IN ('Call', 'Meeting', 'SiteVisit'))");
      expect(nextFollowupSql("@d", "@o")).toContain("'Not Answered', 'Busy', 'Switched Off'");
      for (const file of ["saDashboard.js", "widgets.js"])
        expect(fs.readFileSync(path.join(__dirname, "..", "routes", file), "utf8")).toContain('followupActivitySql("a.")');
    });

    test("a new lead can't start as Converted or Booked", async () => {
      for (const Status of ["Converted", "Booking"]) {
        answer = () => null;
        const res = await request(app).post("/leads").send({ CustomerName: "A", Mobile: "9000000003", Status });
        expect(res.status).toBe(400);
        expect(calls.some((c) => /INSERT INTO dbo\.SaLead\b/.test(c.sql))).toBe(false);
      }
    });

    test("a wrong mobile, email or budget is refused on edit, but an old one left alone is not", async () => {
      answer = (q) => (/SELECT LeadUid, Status/.test(q) ? { recordset: [{ ...lead, Mobile: "123", BudgetMin: 900, BudgetMax: 100 }] } : null);
      for (const bad of [{ Mobile: "456" }, { Email: "bad" }, { BudgetMin: 800 }]) expect((await request(app).put("/leads/7").send(bad)).status).toBe(400);
      expect((await request(app).put("/leads/7").send({ Mobile: "123", BudgetMin: 900, BudgetMax: 100, CustomerName: "B" })).status).toBe(200);
    });

    test("a lead's own page opens for its people and for someone given a visit or task on it, and nobody else", () => {
      const { applyHelperScope, myLeadSql } = require("../services/saAccess");
      const inputs = {};
      const r = { input: (k, _t, v) => { inputs[k] = v; return r; } };
      const scope = applyHelperScope(r, { user: { userId: 5, role: "any" }, salesKind: "person" });
      expect(scope).toContain("l.AssignedSalespersonId = @ActorUserId");
      expect(scope).toContain("sv.ExecutiveId = @ActorUserId");
      expect(scope).toContain("st.AssignedTo = @ActorUserId");
      expect(applyHelperScope(r, { user: { role: "sales_person" } })).toBe("1=0");
      myLeadSql(r, 5);
      expect(inputs).toEqual({ ActorUserId: 5, MeUserId: 5 });
    });

    test("My Day opens yourself and the people below you, never someone beside or above you", async () => {
      // user 1 is signed in; 5 leads 9; 6 is another team lead; 7 an admin.
      const users = { 1: {}, 5: { Role: "sales_team_lead" }, 6: { Role: "sales_team_lead" }, 7: { Role: "admin" }, 9: { Role: "sales_person", LeadId: 5 } };
      answer = (q, i) => (/AS LeadName/.test(q) ? { recordset: users[i.id] ? [{ Id: i.id, Name: "A", ...users[i.id] }] : [] } : null);
      const day = (role, who) => { users[1].Role = role; return request(app).get(`/dashboard/my-day${who ? `?who=${who}` : ""}`).set("x-role", role); };
      expect((await day("sales_person")).body).toMatchObject({ isMe: true, person: { level: "salesperson" }, manager: null });
      expect((await day("sales_person", 9)).status).toBe(403);
      expect((await day("sales_team_lead")).body).toMatchObject({ person: { level: "lead" }, manager: { level: 2 } });
      expect((await day("sales_team_lead", 9)).status).toBe(403); // 5's salesperson, not theirs
      users[9].LeadId = 1;
      expect((await day("sales_team_lead", 9)).body).toMatchObject({ isMe: false, manager: null });
      expect((await day("sales_team_lead", 6)).status).toBe(403);
      expect((await day("super_admin")).body).toMatchObject({ person: { level: "head" }, manager: { level: 1 } });
      // The head opens a team lead and sees what that team lead answers for.
      expect((await day("super_admin", 5)).body).toMatchObject({ isMe: false, manager: { level: 2 } });
      expect((await day("super_admin", 9)).status).toBe(200);
      // A super admin opens an admin's own work; admins don't open each other, nor anyone a super admin.
      expect((await day("super_admin", 7)).body).toMatchObject({ person: { level: "admin" }, manager: null });
      expect((await day("admin", 7)).status).toBe(403);
      expect((await day("admin", 9)).status).toBe(200);
      expect((await day("admin")).body.admins).toEqual([]);
      users[7].Role = "super_admin";
      expect((await day("super_admin", 7)).status).toBe(403);
      expect((await day("admin", 7)).status).toBe(403);
      expect((await day("super_admin", 404)).status).toBe(403);
      expect((await day("super_admin", "x")).status).toBe(400);
      // Spend and approvals are read for the head only.
      calls.length = 0;
      await day("sales_team_lead"); await day("super_admin", 5);
      expect(calls.some((c) => /CostSpent/.test(c.sql))).toBe(false);
    });

    test("one lead: 404 outside the scope, and an unreadable id is refused", async () => {
      answer = () => null;
      expect((await request(app).get("/leads/7")).status).toBe(404);
      expect((await request(app).get("/leads/7/history")).status).toBe(404);
      expect((await request(app).get("/leads/abc")).status).toBe(400);
    });

    test("the lead list leaves out empty fields and the raw ad payload", async () => {
      answer = (q) => (/ORDER BY l\.CreatedAt DESC/.test(q) ? { recordset: [{ Id: 1, Email: null, UtmTerm: "", LeadScore: 0 }] } : null);
      expect((await request(app).get("/leads")).body).toEqual([{ Id: 1, LeadScore: 0 }]);
      expect(calls.some((c) => /SourcePayload/.test(c.sql))).toBe(false);
    });

    test("an old open visit with no date can still be edited; a date can't be cleared or left out of a new one", async () => {
      const visit = (PreferredDate) => { answer = (q) => (/FROM dbo\.Sa(SiteVisit|Lead)/.test(q) ? { recordset: [{ Id: 9, LeadId: 7, Status: "Scheduled", PreferredDate }] } : null); };
      visit(null);
      expect((await request(app).put("/visits/9").send({ CustomerNotes: "Call first" })).status).toBe(200);
      visit(new Date("2026-01-05"));
      const cleared = await request(app).put("/visits/9").send({ PreferredDate: null });
      expect([cleared.status, cleared.body.error]).toEqual([400, "Choose the visit date"]);
      expect((await request(app).post("/visits").send({ LeadId: 7 })).status).toBe(400);
    });

    test("saving a unit, a person or a concern counts the row it wrote", async () => {
      answer = () => ({ recordset: [{ ok: 1, Id: 5, n: 1 }] });
      for (const [method, url] of [["post", "/leads/7/learnt/concerns"], ["put", "/leads/7/learnt/concerns/5"]]) {
        calls.length = 0;
        await request(app)[method](url).send({ Concern: "Price" });
        expect(calls.some((c) => c.sql.includes("SET @n = @@ROWCOUNT"))).toBe(true);
        for (const c of calls) expect(c.sql).not.toContain(")ROWCOUNT");
      }
    });

    test("site visits: every query keeps to the person's own work, and an unknown figure, status or date is ignored", async () => {
      answer = (q) => (/COUNT\(\*\) AS Total/.test(q) ? { recordset: [{ Total: 2 }] } : null);
      const res = await request(app).get("/visits?figure=constructor&status=x;DROP&from=DROP&week=2026-12-28&whose=9&pageSize=9999&q=%25").set("x-role", "sales_person");
      expect([res.status, res.body.total]).toEqual([200, 2]);
      expect(calls).toHaveLength(5);
      for (const c of calls) { expect(c.sql).toContain("@ActorUserId"); expect(c.sql).toContain("@whose"); expect(c.sql).not.toMatch(/DROP|constructor/); }
    });

    test("how a visit went: didn't come is its own status, sends the lead back to follow-up, and is saved only once", async () => {
      const { openVisitSql } = require("../constants/saStatuses");
      expect(openVisitSql("v.")).toContain("'NoShow'");
      answer = (q) => (/FROM dbo\.SaSiteVisit v/.test(q) ? { recordset: [{ Id: 9, LeadId: 7, PreferredDate: new Date("2026-01-05") }] } : null);
      expect((await request(app).put("/visits/9/result").send({})).status).toBe(400);
      expect((await request(app).put("/visits/9/result").send({ Came: false })).status).toBe(200);
      expect(calls.find((c) => /UPDATE dbo\.SaSiteVisit SET Status = @st/.test(c.sql)).inputs.st).toBe("NoShow");
      expect(calls.find((c) => /INSERT INTO dbo\.SaLeadActivity/.test(c.sql)).inputs).toMatchObject({ type: "SiteVisit", sum: "Didn't come", came: 0 });
      expect((await request(app).put("/visits/9/result").send({ Came: true, Classification: "Hot" })).status).toBe(403);
      const visit = answer;
      answer = (q) => (/UPDATE dbo\.SaSiteVisit SET Status = @st/.test(q) ? { recordset: [], rowsAffected: [0] } : visit(q));
      calls.length = 0;
      expect((await request(app).put("/visits/9/result").send({ Came: true })).status).toBe(409);
      expect(calls.some((c) => /INSERT INTO dbo\.SaLeadActivity/.test(c.sql))).toBe(false);
    });

    test("a cancelled visit and a lost lead can go back to follow-up", () => {
      const { STATUS_TRANSITIONS } = require("../constants/saStatuses");
      for (const from of ["VisitScheduled", "Lost"]) expect(STATUS_TRANSITIONS[from]).toContain("FollowUp");
      for (const from of ["New", "Assigned"]) expect(STATUS_TRANSITIONS[from]).toContain("VisitScheduled");
    });
  });

  describe("Marketing spend, invoices and reports", () => {
    const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

    test("campaign spend has one definition: Finance's bills, else what was typed on the ads", () => {
      const { CAMPAIGN_SPEND_SQL } = require("../constants/saStatuses");
      expect(CAMPAIGN_SPEND_SQL).toContain("COALESCE(bills.Spend, ads.Typed, 0) AS CostSpent");
      expect(CAMPAIGN_SPEND_SQL).toContain("e.SaCampaignId = c.Id AND ISNULL(e.EStatus, '') NOT IN ('Draft', 'Rejected', 'Deleted', 'Cancelled')");
      for (const f of ["saCampaigns.js", "saDashboard.js"]) expect(read(`routes/${f}`)).toContain("AS (${CAMPAIGN_SPEND_SQL})");
      expect(read("routes/saReports.js")).toContain("campaignFigures(pool, { from, to, all: true })");
    });

    test("the dashboard compares the same days of last month, and the whole of it on a month's last day", () => {
      const { dashboardDates } = require("../routes/saDashboard");
      expect(dashboardDates("2026-12", "2026-12-30")).toMatchObject({ day: 30, monthDays: 31, monthStart: "2026-12-01", lastStart: "2026-11-01", lastEnd: "2026-11-30", backStart: "2026-10-02", trendStart: "2026-01-01" });
      expect(dashboardDates("2027-01", "2027-01-15")).toMatchObject({ lastStart: "2026-12-01", lastEnd: "2026-12-15", trendStart: "2026-02-01" });
      expect(dashboardDates("2027-03", "2027-03-30").lastEnd).toBe("2027-02-28");
      expect(dashboardDates("2027-02", "2027-02-28").lastEnd).toBe("2027-01-31");
    });

    test("a salesperson and a team lead get no campaign money on the dashboard", () => {
      expect(read("routes/saDashboard.js")).toMatch(/router\.get\("\/campaigns"[^\n]*\n {2}try \{\n {4}if \(ownFiguresOnly\(req\)\) return res\.json\(null\);/);
    });

    test("a campaign is judged on enough leads and enough time, by the limits of Setup", () => {
      const { campaignAdvice } = require("../routes/saCampaigns");
      const { SA_LIMITS } = require("../constants/saStatuses");
      const limits = Object.fromEntries(Object.entries(SA_LIMITS).map(([k, l]) => [k, l.value]));
      const now = Date.parse("2026-12-29T00:00:00Z");
      const ago = (n) => new Date(now - n * 86400000);
      const c = (x) => campaignAdvice({ Status: "Active", StartDate: ago(90), LastLeadAt: ago(1), Leads: 30, Poor: 0, Visited: 0, Booked: 0, Spent: 1000, ...x }, limits, 500, now).Advice;
      expect(c({ Leads: 19 })).toBe("early");
      expect(c({ Leads: 0, LastLeadAt: null })).toBe("review");
      expect(c({ LastLeadAt: ago(7), Booked: 9 })).toBe("review");
      expect(c({ Poor: 12 })).toBe("audience");
      expect(c({ Booked: 2 })).toBe("more");
      expect(c({ Booked: 1 })).toBe("promising");
      expect(c({ Booked: 1, Spent: 0 })).toBe("promising");
      expect(c({})).toBe("review");
      expect(c({ StartDate: ago(59) })).toBe("early");
      expect(c({ StartDate: ago(59), Visited: 3 })).toBe("promising");
      expect(c({ StartDate: ago(-3), LastLeadAt: null, Leads: 0 })).toBe("early");
      expect(c({ Status: "Paused" })).toBeNull();
    });

    test("poor leads are counted from reasons people can choose", () => {
      const { LOST_REASONS, POOR_LEAD_REASONS } = require("../constants/saStatuses");
      for (const r of POOR_LEAD_REASONS) expect(LOST_REASONS).toContain(r);
    });

    test("a Finance bill keeps its campaign when an edit leaves it out, and null clears it", () => {
      const { expenseBookingUpdateSchema: schema } = require("../validation/expenseBookingSchemas");
      const bill = { EName: "Meta", EAmount: 10 };
      expect(schema.parse(bill).SaCampaignId).toBeUndefined();
      expect(schema.parse({ ...bill, SaCampaignId: null }).SaCampaignId).toBeNull();
      expect(schema.parse({ ...bill, SaCampaignId: "4" }).SaCampaignId).toBe(4);
      expect(read("routes/expenseBooking.js")).toContain('SaCampaignId === undefined ? "" : ", SaCampaignId=@SaCampaignId"');
    });

    test("a report's date range includes the whole last day", () => {
      expect(read("routes/saReports.js")).toContain("< DATEADD(DAY, 1, @to))");
    });

    test("spend reports give a salesperson or team lead no company figures; others see them", () => {
      jest.resetModules();
      const { ownFiguresOnly } = require("../services/saAccess");
      const as = (role, salesKind) => ownFiguresOnly({ user: { userId: 5, role }, salesKind });
      expect([as("any", "person"), as("any", "lead"), as("super_admin", null)]).toEqual([true, true, false]);
      expect(read("routes/saReports.js")).toContain("const seesSpend = !ownFiguresOnly(req) &&");
    });

    test("every limit is in Setup's one list with a usual value inside its range, and a query reads it from there", () => {
      const { SA_LIMITS, limitSql, STUCK_SQL, QUIET_SQL, NOT_CALLED_SQL } = require("../constants/saStatuses");
      for (const l of Object.values(SA_LIMITS)) {
        expect(l.value).toBeGreaterThanOrEqual(l.min);
        expect(l.value).toBeLessThanOrEqual(l.max);
        expect(l.group && l.label && l.note && l.unit).toBeTruthy();
      }
      expect(STUCK_SQL).toContain(limitSql("stuckDays"));
      expect(QUIET_SQL).toContain(limitSql("coldDays"));
      expect(NOT_CALLED_SQL).toContain(limitSql("notCalledDays"));
    });

    test("a partner's bank details go only to those who edit partners, money never to a salesperson, and stopping leaves the broker account", () => {
      const src = read("routes/saChannelPartners.js");
      expect(src).toMatch(/SELECT[\s\S]*cp\.BankDetails[\s\S]*FROM dbo\.SaChannelPartner cp/);
      expect(src).toContain("...(canEdit && { BankDetails })");
      expect(src).toContain("...(money && { BookingValue })");
      expect(src).toContain("const money = !ownFiguresOnly(req)");
      expect(src).toContain("money && hasAnyPageAction(req, \"crm-brokerage\", [\"view\"])");
      expect(src).not.toContain("UPDATE dbo.AccountHeadMaster");
    });

    test("an activity is changed only by who may see it, a sent message never, and what each person did is not for a salesperson", () => {
      const src = read("routes/saLeadActivities.js");
      expect(src.match(/await changeable\(pool, req, id\)/g)).toHaveLength(2);
      expect(src).toContain("if (found.Sent) return res.status(409)");
      expect(src).toContain("if (!isSaAdmin(req) && !isSaTeamLead(req)) return res.status(403)");
      expect(src).toContain('applyWorkScope(request, req, "a.CreatedBy")');
    });

    test("every row of a lead's history gives its time as UTC, whatever clock the database keeps", () => {
      const src = read("routes/saLeads.js");
      const history = src.slice(src.indexOf('router.get("/:id/history"'));
      expect(history.match(/\$\{utcAtSql\("[a-z]\.\w+"\)\} AS At/g)).toHaveLength(5);
      expect(history).not.toMatch(/(CreatedAt|DistributedAt|ChangedAt) AS At/);
      const given = read("routes/saLeadDistribution.js");
      for (const time of ['utcAtSql("d.DistributedAt")} AS DistributedAt', "utcAtSql(WAITING_SINCE[level])} AS WaitingSince", 'utcAtSql("MIN(x.Since)")} AS Oldest']) expect(given).toContain(time);
    });

    test("a day in Sales is India's, not the database server's", () => {
      const files = ["routes", "services"].flatMap((dir) => require("fs").readdirSync(require("path").join(__dirname, "..", dir)).filter((f) => /^sa[A-Z]/.test(f)).map((f) => `${dir}/${f}`));
      expect(files.length).toBeGreaterThan(15);
      for (const file of [...files, "constants/saStatuses.js"]) {
        const src = read(file);
        expect({ file, own: src.match(/CAST\((SYS|GET)DATE(TIME)?\(\) AS DATE\)|(YEAR|MONTH)\(SYSDATETIME|CreatedAt AS DATE\)|(CreatedAt|DistributedAt|CompletedAt|stage\.Since) >= (@(?!since)|\$\{(TODAY|MONTH|DAY_SQL|INDIA))/g) }).toEqual({ file, own: null });
      }
    });

    test("customers are reminded of a visit only between the hours chosen in Limits, never fixed in the code", () => {
      const src = read("services/saSiteVisitReminders.js");
      expect(src).toContain('>= ${limitSql("visitReminderFrom")}');
      expect(src).toContain('< ${limitSql("visitReminderUntil")}');
      expect(require("../constants/saStatuses").SA_LIMITS.visitReminderUntil.after).toBe("visitReminderFrom");
    });

    test("a switched-off user is not picked for a lead", () => {
      expect(read("services/saDistributionEngine.js")).toContain("ISNULL(u.discontinue, 0) = 0");
    });

    test("a task's due time is kept as the clock time picked, whatever zone the server runs in", () => {
      const { taskDueAt } = require("../constants/saStatuses");
      expect(taskDueAt("2026-12-29T15:00").toISOString()).toBe("2026-12-29T15:00:00.000Z");
      expect(taskDueAt("2026-12-29T15:00:00.000Z").toISOString()).toBe("2026-12-29T15:00:00.000Z");
      expect(taskDueAt("2026-12-29").toISOString()).toBe("2026-12-29T00:00:00.000Z");
      expect(taskDueAt("")).toBeNull();
    });

    test("a task marked done keeps its note in the lead history, in the same save, and clears only what was sent", () => {
      const src = fs.readFileSync(path.join(__dirname, "../routes/saLeadTasks.js"), "utf8");
      const put = src.slice(src.indexOf("router.put(\"/:id\""), src.indexOf("router.delete("));
      expect(put).toContain("await tx.begin()");
      expect(put).toContain("INSERT INTO dbo.SaLeadActivity");
      expect(put.indexOf("INSERT INTO dbo.SaLeadActivity")).toBeLessThan(put.indexOf("await tx.commit()"));
      expect(put).toContain("@descSet = 1");
      expect(put).toContain("@dueSet = 1");
    });

    test("a channel partner is credited with live bookings only", () => {
      const src = fs.readFileSync(path.join(__dirname, "../routes/saChannelPartners.js"), "utf8");
      expect(src).toContain("LEAD_RESULT_SQL}");
      expect(src).not.toContain("WHEN l.CrmBookingId IS NOT NULL");
    });

    test("the dashboard and the tasks list count overdue tasks by the same rule", () => {
      const read = (f) => fs.readFileSync(path.join(__dirname, "../routes", f), "utf8");
      for (const f of ["saDashboard.js", "saLeadTasks.js"]) {
        expect(read(f)).toContain("overdueTaskSql()");
        expect(read(f)).not.toContain("DueDate < SYSDATETIME()");
      }
    });
  });
});

describe("A lead sold in CRM", () => {
  const { openLeadOfCustomer, linkLeadToCustomer, markLeadBooked } = require("../services/saHandoff");
  const { leadApplicationSql } = require("../constants/saStatuses");
  const src = (f) => require("fs").readFileSync(require("path").join(__dirname, "..", f), "utf8");
  // A pool that notes each query and answers the lead lookup with `waiting`.
  const fake = (waiting) => {
    const ran = [];
    return { ran, request: () => ({ input() { return this; }, query: async (q) => { ran.push(q); return { recordset: waiting ? [{ Id: waiting }] : [] }; } }) };
  };

  test("a new application takes the customer's lead only while it is Converted and no live application uses it", async () => {
    const db = fake(7);
    expect(await openLeadOfCustomer(db, 1)).toBe(7);
    expect(db.ran[0]).toContain("l.Status = 'Converted'");
    expect(db.ran[0]).toContain(`NOT EXISTS (SELECT 1 ${leadApplicationSql()})`);
    expect(await openLeadOfCustomer(fake(null), 1)).toBeNull();
    expect(src("services/crmEntityCreation.js")).toContain("b.LeadId === undefined && b.CustomerId) b.LeadId = await openLeadOfCustomer(");
  });

  test("a cancelled, expired or deleted application frees the lead, in the code and in the index", () => {
    expect(leadApplicationSql()).toMatch(/a\.IsActive = 1 AND a\.Status NOT IN \(N'Cancelled', N'Expired'\)/);
    expect(src("migrations/801-820/805-crm-application-again-after-cancel.sql")).toMatch(/IsActive = 1 AND Status <> N'Cancelled' AND Status <> N'Expired'/);
  });

  test("a customer with another lead waiting does not take a second one", async () => {
    const busy = fake(7), free = fake(null);
    expect(await linkLeadToCustomer(busy, 1, 8, 1)).toBe(false);
    expect(busy.ran.some((q) => /UPDATE/.test(q))).toBe(false);
    expect(await linkLeadToCustomer(free, 1, 8, 1)).toBe(true);
    expect(free.ran[1]).toContain("UPDATE dbo.CrmCustomer SET LeadId = @lid");
  });

  test("every new booking marks its lead as booked, in the booking's own transaction", async () => {
    const db = fake(null);
    await markLeadBooked(db, 3, 4);
    expect(db.ran[0]).toMatch(/UPDATE dbo\.SaLead SET CrmBookingId = @bid, Status = 'Booking'/);
    expect(src("services/crmEntityCreation.js")).toMatch(/await markLeadBooked\(tx, [^\n]+\n {4}await tx\.commit\(\);/);
  });
});

describe("Lead import reads a file the way people write it", () => {
  const { rowToLead, budgetOf, receivedOn } = require("../routes/saLeadImport");
  const { IMPORT_FIELDS, headingKey, headingsOf } = require("../constants/saLeadImport");

  test("budgets in lakh and crore, ranges and limits", () => {
    expect(budgetOf("50 lakh")).toEqual({ min: 5000000 });
    expect(budgetOf("₹ 50,00,000")).toEqual({ min: 5000000 });
    expect(budgetOf("50_lakhs_-_75_lakhs")).toEqual({ min: 5000000, max: 7500000 });
    expect(budgetOf("50-75 lakh")).toEqual({ min: 5000000, max: 7500000 });
    expect(budgetOf("50 lakh to 1.2 cr")).toEqual({ min: 5000000, max: 12000000 });
    expect(budgetOf("under 1 cr")).toEqual({ max: 10000000 });
    expect(budgetOf("call me")).toBeNull();
  });

  test("a date is day first, and its day is India's", () => {
    expect(receivedOn("05/08/2026").day).toBe("2026-08-05");
    expect(receivedOn("2026-08-15T23:30:00+0000").day).toBe("2026-08-16");
    expect(receivedOn("08/15/2026")).toBeNull();
  });

  test("what can't be read is kept in the remarks, with a warning", () => {
    const heads = ["First", "Last", "Phone", "Budget", "On", "Which floor?"];
    const map = { First: "FirstName", Last: "LastName", Phone: "Mobile", Budget: "BudgetMin", On: "CapturedAt", "Which floor?": "__remarks" };
    const { lead, warnings } = rowToLead(heads, map, ["Asha", "Roy", "p:+919830012345 / 98300 99999", "call me", "08/15/2026", "4th"]);
    expect(lead).toMatchObject({ CustomerName: "Asha Roy", Mobile: "9830012345", AltMobile: "9830099999" });
    expect(lead.CustomerRemarks.split("\n")).toEqual(["Which floor?: 4th", "Budget from: call me", "Received on: 08/15/2026"]);
    expect(warnings).toHaveLength(3);
  });

  test("the template's own headings are recognised, each by one field", () => {
    for (const f of IMPORT_FIELDS) {
      const heading = headingKey(`${f.label}${f.required ? " *" : ""}`);
      expect(IMPORT_FIELDS.find((x) => headingsOf(x).some((h) => headingKey(h) === heading)).key).toBe(f.key);
    }
  });
});
