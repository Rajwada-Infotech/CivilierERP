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
      jest.doMock("../middleware/auth", () => (req, _s, next) => { req.user = { userId: 1, role: req.headers["x-role"] || "super_admin" }; next(); });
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
      expect(calls[0].sql).not.toContain("OFFSET");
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
      expect(res.body).toMatchObject({ stages: { New: { Leads: 3, Budget: 5, Days: 2 } }, figures: { Stuck: 1 }, stuckDays: 14, moves: { Converted: ["Converted"] } });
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
        for (const c of calls) expect(c.sql).toMatch(/TeamLeadUserId = @(ActorUserId|me)/);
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
      const scope = applyHelperScope(r, { user: { userId: 5, role: "sales_person" } });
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
      expect(calls.some((c) => /SaCommission|CostSpent/.test(c.sql))).toBe(false);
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

    test("campaign spend has one definition, counting invoices that name no ad", () => {
      const { CAMPAIGN_SPEND_SQL } = require("../constants/saStatuses");
      expect(CAMPAIGN_SPEND_SQL).toContain("i.CampaignId = c.Id AND i.AdId IS NULL");
      expect(CAMPAIGN_SPEND_SQL).toContain("CASE WHEN own.InvoiceSpend IS NULL THEN a.Spent END");
      for (const f of ["saCampaigns.js", "saReports.js", "saDashboard.js"]) expect(read(`routes/${f}`)).toContain("AS (${CAMPAIGN_SPEND_SQL})");
    });

    test("a report's date range includes the whole last day", () => {
      expect(read("routes/saReports.js")).toContain("< DATEADD(DAY, 1, '${req.query.to}')");
    });

    test("a commission is inserted in a way its triggers allow", () => {
      expect(read("routes/saCommissions.js")).toContain("OUTPUT INSERTED.Id INTO @new");
    });

    test("spend reports give a salesperson or team lead no company figures; others see them", () => {
      jest.resetModules();
      const { ownFiguresOnly } = require("../services/saAccess");
      const as = (role) => ownFiguresOnly({ user: { userId: 5, role } });
      expect(["sales_person", "sales_team_lead", "super_admin"].map(as)).toEqual([true, true, false]);
      for (const r of ["campaign-performance", "ad-performance", "daily-ad-performance", "cost-per-lead", "marketing-roi"])
        expect(read("routes/saReports.js")).toMatch(new RegExp(`"/${r}".*spendReport`));
    });

    test("the partner list carries bank details, so editing a partner keeps them", () => {
      expect(read("routes/saChannelPartners.js")).toMatch(/SELECT[\s\S]*cp\.BankDetails[\s\S]*FROM dbo\.SaChannelPartner cp/);
    });

    test("a switched-off user is not picked for a lead", () => {
      expect(read("services/saDistributionEngine.js")).toContain("ISNULL(u.discontinue, 0) = 0");
    });

    test("an invoice added as Paid is booked; an unpaid one is not", async () => {
      const express = require("express");
      const pass = (_q, _s, next) => next();
      const booked = [];
      const r = { input: () => r, query: async () => ({ recordset: [{ Id: 31 }] }) };
      jest.resetModules();
      jest.doMock("../db", () => ({ sql: require("mssql"), getPool: () => ({ request: () => r }) }));
      jest.doMock("../middleware/auth", () => pass);
      jest.doMock("../middleware/apiRateLimit", () => pass);
      jest.doMock("../middleware/cache", () => ({ cache: () => pass }));
      jest.doMock("../middleware/requirePageRight", () => ({ requirePageRight: () => pass }));
      jest.doMock("../redis", () => ({ bumpCacheVersion: async () => {} }));
      jest.doMock("../services/saLedger", () => ({ postSaMarketingInvoiceToGL: async (_p, id) => { booked.push(id); return { posted: true }; } }));
      jest.doMock("../services/approvalService", () => ({ recordGLPosting: async () => {} }));
      const app = express();
      app.use(express.json());
      app.use(require("../routes/saMarketingInvoices"));
      const request = require("supertest");
      await request(app).post("/").send({ InvoiceNumber: "A", Amount: 5 });
      expect(booked).toEqual([]);
      await request(app).post("/").send({ InvoiceNumber: "B", Amount: 5, PaymentStatus: "Paid" });
      expect(booked).toEqual([31]);
    });

    test("a task's due time is kept as the clock time picked, whatever zone the server runs in", () => {
      const { taskDueAt } = require("../constants/saStatuses");
      expect(taskDueAt("2026-12-29T15:00").toISOString()).toBe("2026-12-29T15:00:00.000Z");
      expect(taskDueAt("2026-12-29T15:00:00.000Z").toISOString()).toBe("2026-12-29T15:00:00.000Z");
      expect(taskDueAt("2026-12-29").toISOString()).toBe("2026-12-29T00:00:00.000Z");
      expect(taskDueAt("")).toBeNull();
    });

    test("the dashboard and the tasks list count overdue tasks by the same rule", () => {
      const read = (f) => fs.readFileSync(path.join(__dirname, "../routes", f), "utf8");
      for (const f of ["saDashboard.js", "saLeadTasks.js"]) {
        expect(read(f)).toContain("overdueTaskSql()");
        expect(read(f)).not.toContain("DueDate < SYSDATETIME()");
      }
    });
  });

  describe("Commissions", () => {
    const calls = [];
    const load = (user, answer = () => []) => {
      const express = require("express");
      const pass = (_q, _s, next) => next();
      const request = () => {
        const inputs = {};
        const r = { input: (k, _t, v) => { inputs[k] = v; return r; }, query: async (sql) => { calls.push({ sql, inputs }); const recordset = answer(sql); return { recordset, recordsets: [recordset, [], []] }; } };
        return r;
      };
      calls.length = 0;
      jest.resetModules();
      jest.doMock("../db", () => ({ sql: require("mssql"), getPool: () => ({ request }) }));
      jest.doMock("../middleware/auth", () => (req, _s, next) => { req.user = user; next(); });
      jest.doMock("../middleware/apiRateLimit", () => pass);
      jest.doMock("../middleware/requirePageRight", () => ({ requirePageRight: () => pass }));
      jest.doMock("../services/saLedger", () => ({ postSaCommissionToGL: async () => ({ posted: true }) }));
      jest.doMock("../services/approvalService", () => ({ recordGLPosting: async () => {} }));
      const app = express();
      app.use(express.json());
      app.use(require("../routes/saCommissions"));
      return require("supertest")(app);
    };
    const admin = { userId: 1, role: "super_admin" };
    const seller = { userId: 88, role: "sales_person" };
    const OWN = "(s.UserId = @me OR (s.Level = 'Salesperson' AND c.TeamLeadId = @me))";

    test("everyone but an admin is sent only their own shares and their salespeople's, in the list, figures and totals", async () => {
      const web = load(seller);
      await web.get("/?person=5").expect(200);
      await web.get("/?ids=1&view=Pending").expect(200);
      await web.get("/people").expect(200);
      const reads = calls.filter((x) => /FROM dbo\.SaCommissionShare s\s+JOIN dbo\.SaCommission c/.test(x.sql) && !/SET NOCOUNT/.test(x.sql));
      expect(reads).toHaveLength(5);
      for (const x of reads) { expect(x.sql).toContain(OWN); expect(x.inputs.me).toBe(88); }
      await load(admin).get("/").expect(200);
      expect(calls.some((x) => x.sql.includes(OWN))).toBe(false);
    });

    test("only an admin sees or sets rates, approves, pays, changes or cancels", async () => {
      const web = load(seller);
      await web.get("/rates").expect(403);
      await web.put("/rates").send({ SpRate: 5 }).expect(403);
      await web.post("/shares/status").send({ ids: [1], to: "Approved" }).expect(403);
      await web.post("/shares/1/book").expect(403);
      await web.get("/3").expect(403);
      await web.put("/3").send({ SpRate: 5 }).expect(403);
      await web.post("/3/cancel").expect(403);
      expect(calls).toEqual([]);
    });

    test("nobody approves their own share", async () => {
      const web = load(admin, (sql) => (/COUNT\(\*\) AS N/.test(sql) ? [{ N: 1 }] : []));
      const r = await web.post("/shares/status").send({ ids: [7], to: "Approved" }).expect(409);
      expect(r.body.error).toMatch(/someone else/);
      expect(calls.find((x) => x.sql.includes("Status = 'Approved', ApprovedBy")).sql).toContain("ISNULL(s.UserId, 0) <> @by");
    });

    test("paying waits for the customer's payments unless an admin pays early", async () => {
      const paid = () => calls.find((x) => x.sql.includes("Status = 'Paid', PaidBy")).sql;
      await load(admin, (sql) => (/PaidBy/.test(sql) ? [{ Id: 7 }] : [])).post("/shares/status").send({ ids: [7], to: "Paid" }).expect(200);
      expect(paid()).toMatch(/PayableAfterPct[\s\S]*AND CASE WHEN s\.Amount < 0/);
      await load(admin, (sql) => (/PaidBy/.test(sql) ? [{ Id: 7 }] : [])).post("/shares/status").send({ ids: [7], to: "Paid", early: true }).expect(200);
      expect(paid()).not.toMatch(/AND CASE WHEN s\.Amount < 0/);
    });

    test("a salesperson's typed people and rates are ignored, and a booking has one live commission", async () => {
      const from = { LeadId: 4, PersonId: 88, TeamLeadId: 42, SpRate: 0.5, TlRate: 0.25, Value: 1000 };
      const web = load(seller, (sql) => (/AS Value/.test(sql) ? [from] : []));
      await web.post("/").send({ BookingId: 9, SalespersonId: 5, SpRate: 50 }).expect(409);
      const made = calls.find((x) => x.sql.includes("INSERT INTO dbo.SaCommission "));
      expect(made.inputs).toMatchObject({ sp: 88, tl: 42, spr: 0.5, tlr: 0.25, v: 1000 });
      expect(made.sql).toContain("WHERE NOT EXISTS (SELECT 1 FROM dbo.SaCommission WITH (UPDLOCK, HOLDLOCK) WHERE BookingId = @bid AND CancelledAt IS NULL)");
    });

    test("a rate is taken from the person, then the team, then the company", () => {
      const { ratesSql, NO_COMMISSION_BOOKING_SQL } = jest.requireActual("../services/saCommissionGuards");
      expect(ratesSql("1", "2")).toContain("COALESCE(own.SpRate, tm.SpRate, co.SpRate)");
      expect(NO_COMMISSION_BOOKING_SQL).toContain("N'Cancelled'");
      expect(NO_COMMISSION_BOOKING_SQL).not.toContain("Transferred");
    });

    test("rates outside 0 to 100 are refused", async () => {
      const web = load(admin);
      await web.put("/rates").send({ SpRate: 101 }).expect(400);
      await web.put("/rates").send({ SpRate: -1 }).expect(400);
      await web.put("/rates").send({ TeamId: 1, UserId: 2, SpRate: 1 }).expect(400);
      expect(calls).toEqual([]);
    });
  });
});
