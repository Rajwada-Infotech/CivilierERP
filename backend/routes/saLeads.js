const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight, hasAnyPageAction } = require("../middleware/requirePageRight");
const { convertLead } = require("../services/saHandoff");
const { applyLeadScope, applyHelperScope, actorId, isSaAdmin, isSaAdminUser, salesKindFinder, withOwner } = require("../services/saAccess");
const { alertAssigned } = require("../services/saMessaging");
const { createLead } = require("../services/saLeadCreate");
const { normalizeMobile, normalizeEmail, budgetError, columnSetter } = require("../validation/saLeadValidation");

// Lead details a person can empty on the form: sent blank, they are cleared. Not sent at all, they are kept.
const CLEARABLE = ["AltMobile", "Email", "CustomerRemarks", "Classification", "BudgetMin", "BudgetMax", "PropertyType", "BhkPreference", "PreferredLocation", "PurchaseTimeline"];

router.use(authMiddleware);

const { validateSourceChain } = require("../services/sourceChain");

const { INDIA_TODAY_SQL, dayStartSql, indiaDaySql, utcAtSql, LIVE_BOOKING_SQL, GOING_COLD_SQL, NOT_CALLED_SQL, LEAD_RESULTS, STATUS_TRANSITIONS, CLOSED_LEAD_STATUSES, CLOSED_LEAD_SQL, LOST_REASONS, MISSED_CALLS_SQL, UNIT_REACTIONS, SA_LEAD_CONVERTED, LATEST_FOLLOWUP_SQL, STAGE_SINCE_SQL, QUIET_SQL, STUCK_SQL, SA_LIMITS, limitSql, LEAD_SOURCE_SQL, LEAD_HOME_SQL, LEAD_PROJECT_SQL, FIRST_CALL_SQL, followupActivitySql, openVisitSql, undatedLeadSql, readyForCrmSql, leadApplicationSql } = require("../constants/saStatuses");
const { bookingReceivedSql } = require("../constants/crmStatuses");
const { projectPredicate } = require("../services/projectScope");
const { findFreeUnits, FREE_UNIT_SQL } = require("./unitMatrix");

// Computed lead score (0-100).
const LEAD_SCORE_SQL = `(
      CASE l.Classification WHEN 'Hot' THEN 30 WHEN 'Warm' THEN 20 WHEN 'Cold' THEN 5 ELSE 0 END +
      CASE l.Status
        WHEN 'VisitScheduled' THEN 20 WHEN 'Visited' THEN 20 WHEN 'Converted' THEN 20
        WHEN 'FollowUp' THEN 20 WHEN 'Booking' THEN 30
        WHEN 'Contacted' THEN 10 WHEN 'Assigned' THEN 5 ELSE 0 END +
      CASE WHEN l.PurchaseTimeline IN ('Immediate','3Months') THEN 15 ELSE 0 END +
      CASE WHEN l.BudgetMax IS NOT NULL THEN 10 ELSE 0 END +
      CASE WHEN l.LastActivityAt >= DATEADD(DAY, -7, SYSDATETIME()) THEN 15 ELSE 0 END
    )`;

// A lead as every screen shows it. (The raw ad payload stays in the table: nothing displays it.)
const LEAD_SELECT = `
  SELECT
    l.Id, l.LeadUid, l.CustomerName, l.Mobile, l.AltMobile, l.Email,
    l.DateGenerated, l.Status, l.Classification, l.CustomerRemarks,
    l.AssignedTeamLeadId, l.AssignedSalespersonId,
    l.FollowupCustomerId, l.BookingId, l.CrmApplicationId, l.CrmBookingId, l.IsActive, ${utcAtSql("l.CreatedAt")} AS CreatedAt,
    l.PlatformId, l.CampaignId, l.AdId, l.AdSetId,
    l.ExternalCampaignId, l.ExternalAdSetId, l.ExternalAdId,
    l.ExternalLeadId, l.LeadFormName, l.SourceCampaignName, l.SourceAdName,
    l.SourcePlacement, l.LeadCaptureUrl, l.UtmSource, l.UtmMedium,
    l.UtmCampaign, l.UtmContent, l.UtmTerm, l.CapturedAt,
    -- CRM preference fields
    l.SourceType, l.ChannelPartnerId, l.BudgetMin, l.BudgetMax,
    l.PropertyType, l.BhkPreference, l.PreferredLocation, l.PurchaseTimeline,
    l.LastActivityAt, l.LostReason, l.ContactAgainOn,
    CASE WHEN ${readyForCrmSql("l.")} THEN 1 ELSE 0 END AS ReadyForCrm,
    CASE WHEN EXISTS (SELECT 1 ${leadApplicationSql()}) THEN 1 ELSE 0 END AS InCrmApplication,
    cp.Name AS ChannelPartnerName,
    p.Name AS PlatformName,
    c.Name AS CampaignName,
    a.Name AS AdName,
    ads.Name AS AdSetName,
    tl.name AS TeamLeadName,
    sp.name AS SalespersonName,
    ${LEAD_SCORE_SQL} AS LeadScore
  FROM dbo.SaLead l
  LEFT JOIN dbo.SaSocialMediaPlatform p  ON l.PlatformId      = p.Id
  LEFT JOIN dbo.SaCampaign c             ON l.CampaignId      = c.Id
  LEFT JOIN dbo.SaAd a                   ON l.AdId            = a.Id
  LEFT JOIN dbo.SaAdSet ads              ON l.AdSetId         = ads.Id
  LEFT JOIN dbo.Users tl                 ON l.AssignedTeamLeadId   = tl.id
  LEFT JOIN dbo.Users sp                 ON l.AssignedSalespersonId = sp.id
  LEFT JOIN dbo.SaChannelPartner cp      ON l.ChannelPartnerId = cp.Id
`;

// GET / — list all leads (row-level scoped). Empty fields are left out of each row: with thousands of leads they
// were most of what was sent.
router.get("/", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const req0 = pool.request();
    const scope = applyLeadScope(req0, req, "l");
    const conds = [scope];
    if (req.query.status) { req0.input("st", sql.NVarChar(30), req.query.status); conds.push("l.Status = @st"); }
    const where = conds.join(" AND ");
    const result = await req0.query(`
      ${LEAD_SELECT}
      WHERE l.IsActive = 1 AND ${where}
      ORDER BY l.CreatedAt DESC
    `);
    res.json(result.recordset.map((l) => Object.fromEntries(Object.entries(l).filter(([, v]) => v !== null && v !== ""))));
  } catch (e) {
    console.error("[sa-leads] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// All Leads: the figures above the list. Each counts open leads, and pressing it lists exactly those.
const OPEN = `l.Status NOT IN ${CLOSED_LEAD_SQL}`;
const DAY_SQL = INDIA_TODAY_SQL;
const LEAD_FIGURES = {
  Overdue: `${OPEN} AND last.NextFollowupDate < ${DAY_SQL}`,
  Today: `${OPEN} AND last.NextFollowupDate = ${DAY_SQL}`,
  Never: `${OPEN} AND said.CreatedAt IS NULL`,
  Hot: `${OPEN} AND l.Classification = 'Hot'`,
  NotGiven: `${OPEN} AND l.AssignedSalespersonId IS NULL`,
  Ready: `${readyForCrmSql("l.")} AND l.CrmApplicationId IS NULL`,
  // Calls: who to call now. ToCall is the overdue, today's, the never contacted and those left without a date together.
  ToCall: `${OPEN} AND (last.NextFollowupDate <= ${DAY_SQL} OR ${undatedLeadSql()})`,
  NewCall: `${OPEN} AND said.CreatedAt IS NULL AND ${undatedLeadSql()}`,
  NoDate: `${OPEN} AND said.CreatedAt IS NOT NULL AND ${undatedLeadSql()}`,
  // What the Dashboard's figures open.
  OpenLeads: OPEN,
  GoingCold: `${OPEN} AND ${GOING_COLD_SQL}`,
  NotCalled: NOT_CALLED_SQL,
};
const LEAD_IN_CRM = { app: "l.CrmApplicationId IS NOT NULL", booked: "l.CrmBookingId IS NOT NULL" };
// A lead nobody has called yet is due from the day it came, unless it is not interested; a finished one comes last.
const LEAD_SORTS = {
  next: `CASE WHEN ${OPEN} THEN 0 ELSE 1 END, ISNULL(last.NextFollowupDate, CASE WHEN said.CreatedAt IS NULL AND ISNULL(l.Classification, '') <> 'NotInterested' THEN ${indiaDaySql("l.CreatedAt")} ELSE '9999-12-31' END), l.CreatedAt`,
  newest: "l.CreatedAt DESC",
  score: `${LEAD_SCORE_SQL} DESC, l.CreatedAt DESC`,
  budget: "ISNULL(l.BudgetMax, l.BudgetMin) DESC, l.CreatedAt DESC",
  name: "l.CustomerName",
};

// Calls reads leads too, and is opened with the Inquiry or the Follow-Up right.
const readLeads = requireAnyPageRight(["sa-leads", "sa-inquiry", "sa-followups"], "view");

const text = (v) => (typeof v === "string" ? v.trim() : "");
const own = (map, key) => (Object.prototype.hasOwnProperty.call(map, text(key)) ? map[text(key)] : null);
/** The filters All Leads, Calls and the Stage Board share. Every request needs its own inputs, so each is given one. */
function leadFilter(req, figures = LEAD_FIGURES, q = req.query) {
  const whose = parseId(q.whose);
  const ofWhom = (request) => (whose === null ? "1=1" : (request.input("whose", sql.Int, whose), "l.AssignedSalespersonId = @whose"));
  const conditions = (request) => {
    const conds = ["l.IsActive = 1", applyLeadScope(request, req, "l"), ofWhom(request)];
    const search = text(q.q);
    if (search) {
      request.input("q", sql.NVarChar(200), search);
      conds.push("CHARINDEX(@q, CONCAT_WS(' ', l.CustomerName, l.Mobile, l.AltMobile, l.LeadUid)) > 0");
    }
    if (text(q.interest) === "none") conds.push("l.Classification IS NULL");
    else if (text(q.interest)) { request.input("interest", sql.NVarChar(30), text(q.interest)); conds.push("l.Classification = @interest"); }
    for (const [key, column] of [["salesperson", "l.AssignedSalespersonId"], ["team", "l.AssignedTeamLeadId"], ["campaign", "l.CampaignId"], ["adset", "l.AdSetId"], ["ad", "l.AdId"], ["partner", "l.ChannelPartnerId"], ["lead", "l.Id"]]) {
      const id = text(q[key]).includes(",") ? null : parseId(q[key]);
      if (id !== null) { request.input(key, sql.Int, id); conds.push(`${column} = @${key}`); }
    }
    // A lead's budget range, or the one end it has, meets the range asked for.
    const money = (key, cond) => { const n = Number(text(q[key])); if (text(q[key]) && Number.isFinite(n)) { request.input(key, sql.Decimal(18, 2), n); conds.push(cond); } };
    money("budgetFrom", "ISNULL(l.BudgetMax, l.BudgetMin) > @budgetFrom");
    money("budgetTo", "ISNULL(l.BudgetMin, l.BudgetMax) <= @budgetTo");
    if (text(q.reason)) { request.input("reason", sql.NVarChar(100), text(q.reason)); conds.push(text(q.reason) === "none" ? "l.LostReason IS NULL" : "l.LostReason = @reason"); }
    // "none": the leads that have none.
    for (const [key, column] of [["source", LEAD_SOURCE_SQL], ["home", LEAD_HOME_SQL]]) {
      if (text(q[key])) { request.input(key, sql.NVarChar(100), text(q[key]) === "none" ? "" : text(q[key])); conds.push(`${column} = @${key}`); }
    }
    for (const [key, column] of [["campaign", "l.CampaignId"], ["ad", "l.AdId"], ["partner", "l.ChannelPartnerId"]]) if (text(q[key]) === "none") conds.push(`${column} IS NULL`);
    // Several partners, as Channel Partners' totals open them.
    if (/^\d+(,\d+)+$/.test(text(q.partner))) { request.input("partners", sql.NVarChar(sql.MAX), `[${text(q.partner)}]`); conds.push("l.ChannelPartnerId IN (SELECT TRY_CAST(value AS INT) FROM OPENJSON(@partners))"); }
    if (parseId(q.project) !== null) { request.input("project", sql.Int, parseId(q.project)); conds.push(LEAD_PROJECT_SQL); }
    if (text(q.firstCall)) { request.input("firstCall", sql.NVarChar(10), text(q.firstCall)); conds.push(`EXISTS (SELECT 1 FROM (SELECT 1 AS One) z ${FIRST_CALL_SQL} WHERE called.Band = @firstCall)`); }
    // The day the lead came, was booked (its live booking) or was lost; both ends counted.
    const booking = (cond) => `EXISTS (SELECT 1 FROM dbo.CrmBooking bk WHERE bk.Id = l.CrmBookingId AND ${LIVE_BOOKING_SQL} AND bk.BookingDate ${cond})`;
    const lost = (cond) => `l.Status = 'Lost' AND EXISTS (SELECT 1 FROM (SELECT 1 AS One) z ${STAGE_SINCE_SQL} WHERE stage.Since ${cond})`;
    for (const [key, cond] of [["from", `l.CreatedAt >= ${dayStartSql("@from")}`], ["to", `l.CreatedAt < ${dayStartSql("DATEADD(DAY, 1, @to)")}`],
      ["bookedFrom", booking(">= @bookedFrom")], ["bookedTo", booking("< DATEADD(DAY, 1, @bookedTo)")],
      ["lostFrom", lost(`>= ${dayStartSql("@lostFrom")}`)], ["lostTo", lost(`< ${dayStartSql("DATEADD(DAY, 1, @lostTo)")}`)]]) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(text(q[key]))) { request.input(key, sql.Date, text(q[key])); conds.push(cond); }
    }
    // `result` is how far the lead got: what the figures on Campaigns, Reports and the Dashboard open.
    for (const cond of [own(figures, q.figure), own(LEAD_IN_CRM, q.crm), own(LEAD_RESULTS, q.result)]) if (cond) conds.push(`(${cond})`);
    return conds;
  };
  return { conditions, ofWhom };
}

/** The leads found, in that order, as every screen shows them: what was found out about each is added, empty fields left out. */
async function leadRows(pool, found) {
  if (!found.length) return [];
  const leads = (await pool.request().input("ids", sql.NVarChar(sql.MAX), JSON.stringify(found.map((r) => r.Id)))
    .query(`${LEAD_SELECT} WHERE l.Id IN (SELECT CAST(value AS INT) FROM OPENJSON(@ids))`)).recordset;
  const byId = new Map(leads.map((l) => [l.Id, l]));
  return found.filter((r) => byId.has(r.Id)).map((r) => {
    const lead = byId.get(r.Id);
    const due = CLOSED_LEAD_STATUSES.includes(lead.Status) ? null : r.NextFollowupDate;
    return Object.fromEntries(Object.entries({ ...lead, ...r, NextFollowupDate: due }).filter(([, v]) => v !== null && v !== ""));
  });
}

// GET /list — one page of All Leads or Calls, with the filters, the figures above it and how many leads are at each stage.
// `all=1` gives every matching lead (export), `lead` just that one. Stage counts follow every filter except the stage itself.
// `whose` narrows everything to one salesperson, the figures and the calls done today too (Calls).
router.get("/list", readLeads, async (req, res) => {
  try {
    const q = req.query;
    const pool = getPool();
    const { conditions: filtered, ofWhom } = leadFilter(req);
    const whose = parseId(q.whose);

    const all = q.all === "1";
    const pageSize = Math.min(Math.max(parseInt(q.pageSize) || 25, 1), 200);
    const page = Math.max(parseInt(q.page) || 1, 1);
    const pageReq = pool.request();
    const conds = filtered(pageReq);
    if (text(q.stage)) { pageReq.input("stage", sql.NVarChar(30), text(q.stage)); conds.push("l.Status = @stage"); }
    const stageReq = pool.request();
    const stageConds = filtered(stageReq);
    const sumReq = pool.request().input("me", sql.Int, actorId(req));
    const counted = { AllLeads: "1=1", ...LEAD_FIGURES, InCrm: LEAD_IN_CRM.app, Booked: LEAD_IN_CRM.booked };
    const sumScope = applyLeadScope(sumReq, req, "l");
    const sumOf = ofWhom(sumReq);
    const [found, stages, sums] = await Promise.all([
      pageReq.query(`
        SELECT l.Id, last.NextFollowupDate, said.Summary AS Said, said.Outcome AS SaidOutcome, ${utcAtSql("said.CreatedAt")} AS SaidAt
        FROM dbo.SaLead l ${LATEST_FOLLOWUP_SQL}
        WHERE ${conds.join(" AND ")}
        ORDER BY ${own(LEAD_SORTS, q.sort) || LEAD_SORTS.next}, l.Id
        ${all ? "" : `OFFSET ${(page - 1) * pageSize} ROWS FETCH NEXT ${pageSize} ROWS ONLY`}`),
      all ? null : stageReq.query(`
        SELECT l.Status, COUNT(*) AS Leads FROM dbo.SaLead l ${LATEST_FOLLOWUP_SQL} WHERE ${stageConds.join(" AND ")} GROUP BY l.Status`),
      all ? null : sumReq.query(`
        SELECT (SELECT COUNT(*) FROM dbo.SaLeadActivity a ${whose === null ? "WHERE a.CreatedBy = @me" : `JOIN dbo.SaLead l ON l.Id = a.LeadId WHERE a.CreatedBy = @whose AND ${sumScope}`} AND a.ActivityType = 'Call' AND a.CreatedAt >= ${dayStartSql(DAY_SQL)}) AS CallsDone,
          SUM(x.OpenBudget) AS OpenBudget, ${Object.keys(counted).map((k) => `ISNULL(SUM(x.${k}), 0) AS ${k}`).join(", ")}
        FROM (SELECT CASE WHEN ${OPEN} THEN ISNULL(l.BudgetMax, l.BudgetMin) END AS OpenBudget,
            ${Object.entries(counted).map(([k, cond]) => `CASE WHEN ${cond} THEN 1 ELSE 0 END AS ${k}`).join(", ")}
          FROM dbo.SaLead l ${LATEST_FOLLOWUP_SQL} WHERE l.IsActive = 1 AND ${sumScope} AND ${sumOf}) x`),
    ]);
    const rows = await leadRows(pool, found.recordset);
    if (all) return res.json({ rows });
    const byStage = Object.fromEntries(stages.recordset.map((s) => [s.Status, s.Leads]));
    const everyStage = stages.recordset.reduce((n, s) => n + s.Leads, 0);
    res.json({ rows, total: text(q.stage) ? byStage[text(q.stage)] || 0 : everyStage, everyStage, stages: byStage, figures: sums.recordset[0] });
  } catch (e) {
    console.error("[sa-leads] GET /list error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /board — the Stage Board: how many leads and how much budget each stage holds, how long they stay, its flags, and the
// first cards of every stage. `show` asks for more of some ("FollowUp:30"). `moves` is where a lead may be taken by hand.
const CARDS = 10;
const BOARD_FIGURES = {
  ...LEAD_FIGURES,
  Quiet: `${OPEN} AND ${QUIET_SQL}`,
  Stuck: `${OPEN} AND ${STUCK_SQL}`,
};
const BOARD_COUNTS = Object.fromEntries(["Quiet", "Overdue", "NotGiven", "Stuck"].map((k) => [k, BOARD_FIGURES[k]]));
router.get("/board", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { conditions } = leadFilter(req, BOARD_FIGURES);
    const { conditions: unflagged } = leadFilter(req, BOARD_FIGURES, { ...req.query, figure: "" });
    const more = text(req.query.show).split(",").map((x) => x.split(":")).filter(([k, n]) => Object.keys(STATUS_TRANSITIONS).includes(k) && parseId(n) !== null)
      .map(([k, n]) => `WHEN '${k}' THEN ${Math.min(parseId(n), 200)}`).join(" ");
    const [cardReq, stageReq, sumReq] = [pool.request(), pool.request(), pool.request()];
    const FROM = `FROM dbo.SaLead l ${LATEST_FOLLOWUP_SQL} ${STAGE_SINCE_SQL}`;
    const [cards, stages, sums] = await Promise.all([
      cardReq.query(`
        SELECT x.*, v.Id AS VisitId, v.PreferredDate AS VisitDate, v.PreferredTime AS VisitTime, un.UnitName AS LikedUnit
        FROM (SELECT l.Id, l.Status, last.NextFollowupDate, said.Summary AS Said, said.Outcome AS SaidOutcome, ${utcAtSql("said.CreatedAt")} AS SaidAt, ${utcAtSql("stage.Since")} AS StageSince,
            ROW_NUMBER() OVER (PARTITION BY l.Status ORDER BY CASE WHEN ${OPEN} THEN NULL ELSE stage.Since END DESC, ${LEAD_SORTS.next}, l.Id) AS Place
          ${FROM} WHERE ${conditions(cardReq).join(" AND ")}) x
        OUTER APPLY (SELECT TOP 1 sv.Id, sv.PreferredDate, sv.PreferredTime FROM dbo.SaSiteVisit sv WHERE sv.LeadId = x.Id AND ${openVisitSql("sv.")} ORDER BY sv.PreferredDate, sv.PreferredTime) v
        OUTER APPLY (SELECT TOP 1 u.UnitName FROM dbo.SaLeadUnit su JOIN dbo.UnitMaster u ON u.Id = su.UnitId WHERE su.LeadId = x.Id AND su.IsActive = 1 AND su.Reaction = 'Liked' ORDER BY su.Id DESC) un
        WHERE x.Place <= ${more ? `CASE x.Status ${more} ELSE ${CARDS} END` : CARDS}
        ORDER BY x.Status, x.Place`),
      stageReq.query(`
        SELECT x.Status, COUNT(*) AS Leads, SUM(x.Budget) AS Budget, AVG(CAST(x.Days AS FLOAT)) AS Days
        FROM (SELECT l.Status, ISNULL(l.BudgetMax, l.BudgetMin) AS Budget, DATEDIFF(DAY, ${indiaDaySql("stage.Since")}, ${DAY_SQL}) AS Days ${FROM} WHERE ${conditions(stageReq).join(" AND ")}) x
        GROUP BY x.Status`),
      sumReq.query(`
        SELECT ${limitSql("coldDays")} AS quietDays, ${limitSql("stuckDays")} AS stuckDays, COUNT(*) AS AllLeads, ISNULL(SUM(x.IsOpen), 0) AS OpenLeads, SUM(CASE WHEN x.IsOpen = 1 THEN x.Budget END) AS OpenBudget, ISNULL(SUM(x.Booked), 0) AS Booked,
          ${Object.keys(BOARD_COUNTS).map((k) => `ISNULL(SUM(x.${k}), 0) AS ${k}`).join(", ")}
        FROM (SELECT ISNULL(l.BudgetMax, l.BudgetMin) AS Budget, CASE WHEN ${OPEN} THEN 1 ELSE 0 END AS IsOpen, CASE WHEN l.Status = 'Booking' THEN 1 ELSE 0 END AS Booked,
            ${Object.entries(BOARD_COUNTS).map(([k, cond]) => `CASE WHEN ${cond} THEN 1 ELSE 0 END AS ${k}`).join(", ")}
          ${FROM} WHERE ${unflagged(sumReq).join(" AND ")}) x`),
    ]);
    const { quietDays = SA_LIMITS.coldDays.value, stuckDays = SA_LIMITS.stuckDays.value, ...figures } = sums.recordset[0] ?? {};
    res.json({
      stages: Object.fromEntries(stages.recordset.map(({ Status, ...s }) => [Status, s])), figures, cards: await leadRows(pool, cards.recordset),
      moves: STATUS_TRANSITIONS, lostReasons: LOST_REASONS, quietDays, stuckDays,
    });
  } catch (e) {
    console.error("[sa-leads] GET /board error:", e.message);
    res.status(500).json({ error: "Couldn't load the board." });
  }
});

// GET /me — what the signed-in person is in sales (Approval Setup switches), so the pages offer what the server accepts.
router.get("/me", (req, res) => res.json({ SalesKind: req.salesKind ?? null }));

// GET /users — dropdown for assigning leads: who runs sales, leads a team or works leads (Approval Setup switches). CRM Bookings' "Assigned To", Welcome Calls' "Called by"
// and Handover's "Key handed by" read it too, so a CRM user without Sales Automation's right still gets the list.
router.get("/users", requireAnyPageRight(["sa-leads", "crm-bookings", "crm-welcome-calls", "crm-handover", "crm-service-tickets"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const r = await pool.request().query(`
      SELECT u.id AS Id, u.name AS Name, ro.RName AS role, u.email AS Email, tl.id AS TeamLeadId, tl.name AS TeamLeadName
      FROM dbo.Users u
      JOIN dbo.Role ro ON ro.RId = u.RoleId
      OUTER APPLY (SELECT TOP 1 TeamLeadUserId FROM dbo.SaSalesTeam WHERE MemberUserId = u.id AND IsActive = 1) m
      LEFT JOIN dbo.Users tl ON tl.id = m.TeamLeadUserId
      WHERE u.discontinue = 0
      ORDER BY u.name
    `);
    const kindOf = await salesKindFinder();
    const users = r.recordset.map((u) => ({ ...u, SalesKind: kindOf(u.Id, u.role) }));
    const runs = await Promise.all(users.map((u) => u.SalesKind || isSaAdminUser(u.Id, u.role)));
    res.json(users.filter((_, n) => runs[n]));
  } catch (e) {
    console.error("[sa-leads] GET /users error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST / — create lead
// Manual entry (this endpoint) previously had no dedup check at all — only
// the ad-platform import path (saAds.js POST /:id/import-leads) checked for
// existing leads, and even that was scoped per-ad so the same phone number
// still created a new row per different ad/campaign. A phone number is
// meant to be the effective key against duplicates system-wide, so this
// checks across ALL active leads regardless of source, and points the
// caller at the existing lead instead of silently creating a twin record.
router.post("/", requirePageRight("sa-leads", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const r = await createLead(pool, await withOwner(pool, req, req.body), actorId(req));
    if (r.error) return res.status(r.status).json({ error: r.error, ...(r.existingLeadId ? { existingLeadId: r.existingLeadId } : {}) });
    res.status(201).json({ success: true, LeadUid: r.uid });
  } catch (e) {
    console.error("[sa-leads] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});


// PUT /:id — update lead (with audit trail + notifications)
router.put("/:id", requirePageRight("sa-leads", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = { ...req.body };
    const leadId = parseId(req.params.id);
    if (leadId === null) return res.status(400).json({ error: "Invalid id" });
    const actor = actorId(req);

    // Fetch current state for transition validation + audit comparison
    const currentResult = await pool.request()
      .input("id", sql.Int, leadId)
      .query(`
        SELECT LeadUid, Status, Classification, CustomerName, Mobile, AltMobile, Email, DateGenerated,
               AssignedTeamLeadId, AssignedSalespersonId, CustomerRemarks,
               SourceType, ChannelPartnerId, BudgetMin, BudgetMax, PropertyType,
               BhkPreference, PreferredLocation, PurchaseTimeline,
               PlatformId, CampaignId, AdId, ExternalLeadId, LeadFormName,
               SourceCampaignName, SourceAdName, SourcePlacement, LeadCaptureUrl,
               UtmSource, UtmMedium, UtmCampaign, UtmContent, UtmTerm, CapturedAt, LostReason, ContactAgainOn
        FROM dbo.SaLead WHERE Id = @id AND IsActive = 1
      `);
    if (!currentResult.recordset.length) {
      return res.status(404).json({ error: "Lead not found" });
    }
    const old = currentResult.recordset[0];

    // Scope check — non-admins can only edit leads within their own scope
    if (!isSaAdmin(req)) {
      const scopeReq = pool.request();
      const scope = applyLeadScope(scopeReq, req, "l");
      const scopeCheck = await scopeReq.input("lid", sql.Int, leadId)
        .query(`SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @lid AND l.IsActive = 1 AND ${scope}`);
      if (!scopeCheck.recordset.length) return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });
    }

    // Kept the way a new lead's are, so "+91 98765 43210" is still found as the same number below.
    // An old value that wouldn't pass today may stay; a new one has to.
    for (const [key, check] of [["Mobile", normalizeMobile], ["AltMobile", (v) => normalizeMobile(v, "Other Mobile")], ["Email", normalizeEmail]]) {
      const r = check(b[key]);
      if (r.error && String(b[key]) !== String(old[key] ?? "")) return res.status(400).json({ error: r.error });
      b[key] = r.value || b[key];
    }
    const budgetOf = (key) => (b[key] === undefined ? old[key] : b[key]);
    const badBudget = budgetError(budgetOf("BudgetMin"), budgetOf("BudgetMax"));
    if (badBudget && ["BudgetMin", "BudgetMax"].some((k) => Number(budgetOf(k)) !== Number(old[k]))) return res.status(400).json({ error: badBudget });
    // Given an owner, a New lead is no longer waiting to be given out.
    if (old.Status === "New" && (b.Status || "New") === "New" && (b.AssignedTeamLeadId || b.AssignedSalespersonId)) b.Status = "Assigned";
    const { cleared, set } = columnSetter(b, CLEARABLE);

    // Validate status transition
    if (b.Status && b.Status !== old.Status) {
      const allowed = STATUS_TRANSITIONS[old.Status] || [];
      if (!allowed.includes(b.Status)) {
        return res.status(400).json({ error: `Cannot transition lead from '${old.Status}' to '${b.Status}'` });
      }
    }

    // Taken back from CRM: only while CRM has no live application for it. A cancelled one is let go below, so the lead
    // can be sent again.
    const takenBack = old.Status === SA_LEAD_CONVERTED && !!b.Status && b.Status !== old.Status;
    if (takenBack) {
      const used = await pool.request().input("id", sql.Int, leadId)
        .query(`SELECT CASE WHEN EXISTS (SELECT 1 ${leadApplicationSql()}) THEN 1 ELSE 0 END AS InUse FROM dbo.SaLead l WHERE l.Id = @id`);
      if (used.recordset[0]?.InUse) return res.status(409).json({ error: "This lead has already been used for another application" });
    }

    // Why it was lost and when to contact the customer again: optional, and only for a Lost lead. Losing a lead afresh
    // starts them afresh; on one already Lost, what isn't sent is kept.
    const lost = (b.Status || old.Status) === "Lost";
    if (lost && b.LostReason && !LOST_REASONS.includes(b.LostReason)) return res.status(400).json({ error: "Choose a reason from the list" });
    const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
    const lostValue = (key) => (!lost ? old[key] : b[key] !== undefined ? b[key] || null : old.Status === "Lost" ? old[key] : null);
    const lostReason = lostValue("LostReason") ?? null;
    if (lost && b.ContactAgainOn && Number.isNaN(Date.parse(b.ContactAgainOn))) return res.status(400).json({ error: "Choose a valid date" });
    const contactAgain = day(lostValue("ContactAgainOn"));

    const sourceError = await validateSourceChain(pool, {
      PlatformId: b.PlatformId,
      CampaignId: b.CampaignId,
      AdId: b.AdId,
    });
    if (sourceError) return res.status(400).json({ error: sourceError });

    // Same dedup POST / already does — this route never had it, so editing
    // a lead's Mobile to match another active lead's number went through
    // silently with no 409, unlike creating a lead with that same number.
    if (b.Mobile && b.Mobile !== old.Mobile) {
      const dup = await pool.request().input("mob", sql.NVarChar(20), b.Mobile).input("id", sql.Int, leadId)
        .query("SELECT TOP 1 Id, LeadUid, CustomerName, Status FROM dbo.SaLead WHERE Mobile = @mob AND IsActive = 1 AND Id <> @id ORDER BY CreatedAt DESC");
      if (dup.recordset.length) {
        return res.status(409).json({
          error: `A lead with this mobile number already exists: ${dup.recordset[0].LeadUid} (${dup.recordset[0].CustomerName || "no name"}, ${dup.recordset[0].Status})`,
          existingLeadId: dup.recordset[0].Id,
        });
      }
    }

    // Effective values actually being written — @x falls back to the
    // existing column via ISNULL below whenever the caller omits a field,
    // instead of the old behavior of writing a bare NULL over it. The audit
    // trail below compares against these same effective values (not the
    // raw request body), so a partial PUT no longer logs a false "changed
    // to blank" for every field it didn't touch.
    await pool.request()
      .input("id",  sql.Int,           leadId)
      .input("cn",  sql.NVarChar(200), b.CustomerName || null)
      .input("mob", sql.NVarChar(20),  b.Mobile || null)
      .input("alt", sql.NVarChar(20),  b.AltMobile || null)
      .input("em",  sql.NVarChar(200), b.Email || null)
      .input("pid", sql.Int,           b.PlatformId || null)
      .input("cid", sql.Int,           b.CampaignId || null)
      .input("aid", sql.Int,           b.AdId || null)
      .input("dg",  sql.Date,          b.DateGenerated || null)
      .input("rem", sql.NVarChar(sql.MAX), b.CustomerRemarks || null)
      .input("st",  sql.NVarChar(30),  b.Status !== undefined ? b.Status : old.Status)
      .input("cl",  sql.NVarChar(30),  b.Classification || null)
      .input("tl",  sql.Int,           b.AssignedTeamLeadId || null)
      .input("sp",  sql.Int,           b.AssignedSalespersonId || null)
      .input("srcType", sql.NVarChar(30), b.SourceType || null)
      .input("cpid", sql.Int, b.ChannelPartnerId || null)
      .input("bmin", sql.Decimal(18, 2), b.BudgetMin != null && b.BudgetMin !== "" ? parseFloat(b.BudgetMin) : null)
      .input("bmax", sql.Decimal(18, 2), b.BudgetMax != null && b.BudgetMax !== "" ? parseFloat(b.BudgetMax) : null)
      .input("ptype", sql.NVarChar(50), b.PropertyType || null)
      .input("bhk", sql.NVarChar(30), b.BhkPreference || null)
      .input("loc", sql.NVarChar(200), b.PreferredLocation || null)
      .input("timeline", sql.NVarChar(30), b.PurchaseTimeline || null)
      .input("externalLeadId", sql.NVarChar(200), b.ExternalLeadId || null)
      .input("leadFormName", sql.NVarChar(200), b.LeadFormName || null)
      .input("sourceCampaignName", sql.NVarChar(200), b.SourceCampaignName || null)
      .input("sourceAdName", sql.NVarChar(200), b.SourceAdName || null)
      .input("sourcePlacement", sql.NVarChar(200), b.SourcePlacement || null)
      .input("leadCaptureUrl", sql.NVarChar(2000), b.LeadCaptureUrl || null)
      .input("utmSource", sql.NVarChar(100), b.UtmSource || null)
      .input("utmMedium", sql.NVarChar(100), b.UtmMedium || null)
      .input("utmCampaign", sql.NVarChar(200), b.UtmCampaign || null)
      .input("utmContent", sql.NVarChar(200), b.UtmContent || null)
      .input("utmTerm", sql.NVarChar(200), b.UtmTerm || null)
      .input("capturedAt", sql.DateTime2(3), b.CapturedAt || null)
      .input("lostReason", sql.NVarChar(50), lostReason)
      .input("contactAgain", sql.Date, contactAgain)
      .input("ub",  sql.Int,           actor)
      .query(`
        UPDATE dbo.SaLead SET
          LostReason = @lostReason, ContactAgainOn = @contactAgain,${takenBack ? " CrmApplicationId = NULL," : ""}
          CustomerName = ISNULL(@cn, CustomerName), Mobile = ISNULL(@mob, Mobile),
          ${set("AltMobile", "@alt")}, ${set("Email", "@em")},
          PlatformId = ISNULL(@pid, PlatformId), CampaignId = ISNULL(@cid, CampaignId), AdId = ISNULL(@aid, AdId),
          DateGenerated = ISNULL(@dg, DateGenerated),
          ${set("CustomerRemarks", "@rem")}, Status = @st, ${set("Classification", "@cl")},
          AssignedTeamLeadId = ISNULL(@tl, AssignedTeamLeadId), AssignedSalespersonId = ISNULL(@sp, AssignedSalespersonId),
          SourceType = ISNULL(@srcType, SourceType), ChannelPartnerId = ISNULL(@cpid, ChannelPartnerId),
          ${set("BudgetMin", "@bmin")}, ${set("BudgetMax", "@bmax")}, ${set("PropertyType", "@ptype")},
          ${set("BhkPreference", "@bhk")}, ${set("PreferredLocation", "@loc")},
          ${set("PurchaseTimeline", "@timeline")},
          ExternalLeadId = ISNULL(@externalLeadId, ExternalLeadId), LeadFormName = ISNULL(@leadFormName, LeadFormName),
          SourceCampaignName = ISNULL(@sourceCampaignName, SourceCampaignName), SourceAdName = ISNULL(@sourceAdName, SourceAdName),
          SourcePlacement = ISNULL(@sourcePlacement, SourcePlacement), LeadCaptureUrl = ISNULL(@leadCaptureUrl, LeadCaptureUrl),
          UtmSource = ISNULL(@utmSource, UtmSource), UtmMedium = ISNULL(@utmMedium, UtmMedium), UtmCampaign = ISNULL(@utmCampaign, UtmCampaign),
          UtmContent = ISNULL(@utmContent, UtmContent), UtmTerm = ISNULL(@utmTerm, UtmTerm), CapturedAt = ISNULL(@capturedAt, CapturedAt),
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);

    // Audit: compare old vs the EFFECTIVE new value (falls back to old when
    // the caller omitted the field) — not the raw request body, which is
    // what previously logged a false "changed to blank" for every field a
    // partial PUT didn't include.
    const eff = (key) => (cleared.has(key) ? null : b[key] !== undefined && b[key] !== null && b[key] !== "" ? b[key] : old[key]);
    const auditFields = [
      { field: "Status",               oldVal: old.Status,               newVal: b.Status !== undefined ? b.Status : old.Status },
      { field: "Classification",       oldVal: old.Classification,       newVal: eff("Classification") },
      { field: "AssignedTeamLeadId",   oldVal: old.AssignedTeamLeadId,   newVal: eff("AssignedTeamLeadId") },
      { field: "AssignedSalespersonId",oldVal: old.AssignedSalespersonId,newVal: eff("AssignedSalespersonId") },
      { field: "CustomerRemarks",      oldVal: old.CustomerRemarks,      newVal: eff("CustomerRemarks") },
      { field: "SourceType",           oldVal: old.SourceType,           newVal: eff("SourceType") },
      { field: "ChannelPartnerId",     oldVal: old.ChannelPartnerId,     newVal: eff("ChannelPartnerId") },
      { field: "BudgetMin",            oldVal: old.BudgetMin,            newVal: eff("BudgetMin") },
      { field: "BudgetMax",            oldVal: old.BudgetMax,            newVal: eff("BudgetMax") },
      { field: "PropertyType",         oldVal: old.PropertyType,         newVal: eff("PropertyType") },
      { field: "BhkPreference",        oldVal: old.BhkPreference,        newVal: eff("BhkPreference") },
      { field: "PreferredLocation",    oldVal: old.PreferredLocation,    newVal: eff("PreferredLocation") },
      { field: "PurchaseTimeline",     oldVal: old.PurchaseTimeline,     newVal: eff("PurchaseTimeline") },
      { field: "PlatformId",           oldVal: old.PlatformId,           newVal: eff("PlatformId") },
      { field: "CampaignId",           oldVal: old.CampaignId,           newVal: eff("CampaignId") },
      { field: "AdId",                 oldVal: old.AdId,                 newVal: eff("AdId") },
      { field: "ExternalLeadId",       oldVal: old.ExternalLeadId,       newVal: eff("ExternalLeadId") },
      { field: "LeadFormName",         oldVal: old.LeadFormName,         newVal: eff("LeadFormName") },
      { field: "SourceCampaignName",   oldVal: old.SourceCampaignName,   newVal: eff("SourceCampaignName") },
      { field: "SourceAdName",         oldVal: old.SourceAdName,         newVal: eff("SourceAdName") },
      { field: "SourcePlacement",      oldVal: old.SourcePlacement,      newVal: eff("SourcePlacement") },
      { field: "LeadCaptureUrl",       oldVal: old.LeadCaptureUrl,       newVal: eff("LeadCaptureUrl") },
      { field: "UtmSource",            oldVal: old.UtmSource,            newVal: eff("UtmSource") },
      { field: "UtmMedium",            oldVal: old.UtmMedium,            newVal: eff("UtmMedium") },
      { field: "UtmCampaign",          oldVal: old.UtmCampaign,          newVal: eff("UtmCampaign") },
      { field: "UtmContent",           oldVal: old.UtmContent,           newVal: eff("UtmContent") },
      { field: "UtmTerm",              oldVal: old.UtmTerm,              newVal: eff("UtmTerm") },
      { field: "CapturedAt",           oldVal: old.CapturedAt,           newVal: eff("CapturedAt") },
      { field: "LostReason",           oldVal: old.LostReason,           newVal: lostReason },
      { field: "ContactAgainOn",       oldVal: day(old.ContactAgainOn),  newVal: contactAgain },
    ];
    for (const af of auditFields) {
      const o = af.oldVal == null ? "" : String(af.oldVal);
      const n = af.newVal == null ? "" : String(af.newVal);
      if (o !== n) {
        await pool.request()
          .input("LeadId",   sql.Int,           leadId)
          .input("Field",    sql.NVarChar(50),  af.field)
          .input("OldValue", sql.NVarChar(500), o || null)
          .input("NewValue", sql.NVarChar(500), n || null)
          .input("ChangedBy",sql.Int,           actor)
          .query(`
            INSERT INTO dbo.SaLeadAudit (LeadId, Field, OldValue, NewValue, ChangedBy)
            VALUES (@LeadId, @Field, @OldValue, @NewValue, @ChangedBy)
          `);
      }
    }

    // A lost lead's coming visits are called off. One whose day has passed stays, to say whether they came.
    if (b.Status === "Lost" && old.Status !== "Lost") {
      await pool.request().input("id", sql.Int, leadId).input("by", sql.Int, actor).query(`
        UPDATE dbo.SaSiteVisit SET Status = 'Cancelled', UpdatedBy = @by, UpdatedAt = SYSDATETIME()
        WHERE LeadId = @id AND ${openVisitSql()} AND (PreferredDate IS NULL OR PreferredDate >= ${INDIA_TODAY_SQL})`);
    }

    // Notify new TL when AssignedTeamLeadId changes
    const newTl = b.AssignedTeamLeadId ? parseInt(b.AssignedTeamLeadId) : null;
    if (newTl && String(newTl) !== String(old.AssignedTeamLeadId ?? "")) {
      alertAssigned(pool, leadId, newTl);
    }

    // Notify new SP when AssignedSalespersonId changes
    const newSp = b.AssignedSalespersonId ? parseInt(b.AssignedSalespersonId) : null;
    if (newSp && String(newSp) !== String(old.AssignedSalespersonId ?? "")) {
      alertAssigned(pool, leadId, newSp);
    }

    res.json({ success: true });
  } catch (e) {
    if (e.number === 2601 || e.number === 2627) return res.status(409).json({ error: "A lead with this mobile number already exists." });
    console.error("[sa-leads] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:id — one lead for its own page. CanManage: it is theirs (or their team's), not only a visit or task on it.
router.get("/:id", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const leadReq = pool.request().input("id", sql.Int, id);
    const helper = applyHelperScope(leadReq, req);
    const lead = (await leadReq.query(`${LEAD_SELECT} WHERE l.Id = @id AND l.IsActive = 1 AND ${helper}`)).recordset[0];
    if (!lead) return res.status(404).json({ error: "This lead was not found among your team's leads: it may have been deleted, or it belongs to another team." });
    const moreReq = pool.request().input("id", sql.Int, id);
    const scope = applyLeadScope(moreReq, req, "l");
    const more = (await moreReq.query(`
      SELECT CASE WHEN ${scope} THEN 1 ELSE 0 END AS Mine,
        (SELECT TOP 1 a.NextFollowupDate FROM dbo.SaLeadActivity a WHERE a.LeadId = l.Id AND ${followupActivitySql("a.")} ORDER BY a.CreatedAt DESC) AS NextFollowupDate
      FROM dbo.SaLead l WHERE l.Id = @id`)).recordset[0];
    res.json({ ...lead, CanManage: more.Mine === 1, NextFollowupDate: CLOSED_LEAD_STATUSES.includes(lead.Status) ? null : more.NextFollowupDate });
  } catch (e) {
    console.error("[sa-leads] GET /:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:id/history — everything that happened on a lead, newest first: calls and messages, visits, tasks, who it was
// given to, and changes. Title is what it was; Field / OldValue / NewValue only on a change.
router.get("/:id/history", readLeads, async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const checkReq = pool.request().input("id", sql.Int, id);
    const helper = applyHelperScope(checkReq, req);
    const ok = await checkReq.query(`SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @id AND l.IsActive = 1 AND ${helper}`);
    if (!ok.recordset.length) return res.status(404).json({ error: "This lead was not found among your team's leads: it may have been deleted, or it belongs to another team." });
    // A change stores ids; show the names they stand for.
    const named = (value) => `CASE
      WHEN x.Field IN ('AssignedTeamLeadId', 'AssignedSalespersonId') THEN (SELECT name FROM dbo.Users WHERE id = TRY_CAST(${value} AS INT))
      WHEN x.Field = 'PlatformId' THEN (SELECT Name FROM dbo.SaSocialMediaPlatform WHERE Id = TRY_CAST(${value} AS INT))
      WHEN x.Field = 'CampaignId' THEN (SELECT Name FROM dbo.SaCampaign WHERE Id = TRY_CAST(${value} AS INT))
      WHEN x.Field = 'AdId' THEN (SELECT Name FROM dbo.SaAd WHERE Id = TRY_CAST(${value} AS INT))
      WHEN x.Field = 'ChannelPartnerId' THEN (SELECT Name FROM dbo.SaChannelPartner WHERE Id = TRY_CAST(${value} AS INT))
      ELSE ${value} END`;
    const q = (text) => pool.request().input("id", sql.Int, id).query(text).then((r) => r.recordset);
    const [activities, visits, tasks, given, changes] = await Promise.all([
      q(`SELECT 'activity' AS Kind, a.Id, ${utcAtSql("a.CreatedAt")} AS At, u.name AS ByName, a.ActivityType AS Title, a.Outcome, a.Summary AS Detail,
           a.DurationSeconds, a.NextFollowupDate AS DueDate
         FROM dbo.SaLeadActivity a LEFT JOIN dbo.Users u ON u.id = a.CreatedBy WHERE a.LeadId = @id`),
      q(`SELECT 'visit' AS Kind, v.Id, ${utcAtSql("v.CreatedAt")} AS At, u.name AS ByName, v.ProjectName AS Title, v.Status, v.CustomerNotes AS Detail,
           v.PreferredDate AS DueDate, v.PreferredTime AS DueTime, ex.name AS ForName
         FROM dbo.SaSiteVisit v LEFT JOIN dbo.Users u ON u.id = v.CreatedBy LEFT JOIN dbo.Users ex ON ex.id = v.ExecutiveId
         WHERE v.LeadId = @id AND v.IsActive = 1`),
      q(`SELECT 'task' AS Kind, t.Id, ${utcAtSql("t.CreatedAt")} AS At, u.name AS ByName, t.Title, t.Status, t.Description AS Detail, t.DueDate, f.name AS ForName
         FROM dbo.SaLeadTask t LEFT JOIN dbo.Users u ON u.id = t.CreatedBy LEFT JOIN dbo.Users f ON f.id = t.AssignedTo WHERE t.LeadId = @id`),
      q(`SELECT 'given' AS Kind, d.Id, ${utcAtSql("d.DistributedAt")} AS At, u.name AS ByName, t.name AS ForName
         FROM dbo.SaLeadDistribution d LEFT JOIN dbo.Users u ON u.id = d.DistributedBy LEFT JOIN dbo.Users t ON t.id = d.ToUserId WHERE d.LeadId = @id`),
      q(`SELECT 'change' AS Kind, x.Id, ${utcAtSql("x.ChangedAt")} AS At, u.name AS ByName, x.Field, ${named("x.OldValue")} AS OldValue, ${named("x.NewValue")} AS NewValue
         FROM dbo.SaLeadAudit x LEFT JOIN dbo.Users u ON u.id = x.ChangedBy WHERE x.LeadId = @id`),
    ]);
    res.json([...activities, ...visits, ...tasks, ...given, ...changes].sort((a, b) => new Date(b.At) - new Date(a.At)));
  } catch (e) {
    console.error("[sa-leads] GET /:id/history error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:id/audit — audit trail for a lead
router.get("/:id/audit", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const leadId = parseId(req.params.id);
    if (leadId === null) return res.status(400).json({ error: "Invalid id" });
    // Verify caller has scope access to this lead before returning its audit trail
    if (!isSaAdmin(req)) {
      const scopeReq = pool.request();
      const scope = applyLeadScope(scopeReq, req, "l");
      const check = await scopeReq.input("lid", sql.Int, leadId)
        .query(`SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @lid AND l.IsActive = 1 AND ${scope}`);
      if (!check.recordset.length) return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });
    }
    const result = await pool.request()
      .input("id", sql.Int, leadId)
      .query(`
        SELECT a.Id, a.LeadId, a.Field, a.OldValue, a.NewValue,
               a.ChangedAt, u.name AS ChangedByName
        FROM dbo.SaLeadAudit a
        LEFT JOIN dbo.Users u ON u.id = a.ChangedBy
        WHERE a.LeadId = @id
        ORDER BY a.ChangedAt DESC
      `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[sa-leads] GET audit error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /:id — soft delete
// A lead/enquiry is a permanent record — editable, never deletable, even by
// admins. Route kept (rather than removed) so any existing caller gets a
// clear, explicit rejection instead of a 404.
// The lead, if this person may open its page: theirs, their team's, or one they were given a visit or task on.
async function openLead(pool, req, id) {
  const r = pool.request().input("id", sql.Int, id);
  const scope = applyHelperScope(r, req);
  return (await r.query(`SELECT l.Id, l.Status, l.BhkPreference, l.BudgetMax, l.CrmApplicationId, l.CrmBookingId FROM dbo.SaLead l WHERE l.Id = @id AND l.IsActive = 1 AND ${scope}`)).recordset[0];
}
const NOT_YOURS = "This lead was not found among your team's leads: it may have been deleted, or it belongs to another team.";

// GET /:id/journey — everything the lead's page shows beyond the lead itself: when it reached each stage, what was
// learnt while selling, what comes next, and how the sale goes on in CRM.
router.get("/:id/journey", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const lead = await openLead(pool, req, id);
    if (!lead) return res.status(404).json({ error: NOT_YOURS });
    const inCrm = lead.Status === SA_LEAD_CONVERTED || !!(lead.CrmApplicationId || lead.CrmBookingId);
    // Amounts follow each person's own CRM rights; the rest see how far it has come.
    const seesMoney = inCrm && (await hasAnyPageAction(req, "crm-bookings", ["view"]));
    const q = (text) => pool.request().input("id", sql.Int, id).input("me", sql.Int, actorId(req)).query(text).then((r) => r.recordset);
    const placeReq = pool.request().input("id", sql.Int, id);
    const mine = applyLeadScope(placeReq, req, "l");
    const [stages, units, people, concerns, visits, tasks, figures, said, crm, place] = await Promise.all([
      // The date noted when the stage changed, else the first thing that shows it was reached (older leads).
      q(`SELECT ${["New", "Assigned", "Contacted", "FollowUp", "VisitScheduled", "Visited", "Converted", "Booking", "Lost"].map((s) => `${utcAtSql(`j.${s}`)} AS ${s}`).join(", ")} FROM (SELECT l.CreatedAt AS New,
           ISNULL(a.Assigned, (SELECT MIN(DistributedAt) FROM dbo.SaLeadDistribution WHERE LeadId = l.Id)) AS Assigned,
           ISNULL(a.Contacted, (SELECT MIN(CreatedAt) FROM dbo.SaLeadActivity WHERE LeadId = l.Id AND ActivityType IN ('Call', 'Meeting', 'SiteVisit'))) AS Contacted,
           a.FollowUp,
           ISNULL(a.VisitScheduled, (SELECT MIN(CreatedAt) FROM dbo.SaSiteVisit WHERE LeadId = l.Id AND IsActive = 1)) AS VisitScheduled,
           ISNULL(a.Visited, (SELECT MIN(ISNULL(UpdatedAt, CreatedAt)) FROM dbo.SaSiteVisit WHERE LeadId = l.Id AND IsActive = 1 AND Status = 'Completed')) AS Visited,
           ISNULL(a.Converted, (SELECT CreatedAt FROM dbo.CrmApplication WHERE Id = l.CrmApplicationId)) AS Converted,
           (SELECT CreatedAt FROM dbo.CrmBooking WHERE Id = l.CrmBookingId) AS Booking, a.Lost
         FROM dbo.SaLead l
         OUTER APPLY (SELECT ${["Assigned", "Contacted", "FollowUp", "VisitScheduled", "Visited", "Converted", "Lost"].map((s) => `MAX(CASE WHEN x.NewValue = '${s}' THEN x.ChangedAt END) AS ${s}`).join(", ")}
           FROM dbo.SaLeadAudit x WHERE x.LeadId = l.Id AND x.Field = 'Status') a
         WHERE l.Id = @id) j`),
      q(`SELECT s.Id, s.UnitId, s.ShownOn, s.Reaction, s.OfferedPrice, s.Remarks, u.UnitName, u.FloorNo, u.UnitType, u.AreaSqFt, blk.BlockName, pr.name AS ProjectName,
           CASE WHEN own.Id IS NOT NULL THEN 'Booked' WHEN ${FREE_UNIT_SQL} THEN 'Free' ELSE 'Gone' END AS Availability
         FROM dbo.SaLeadUnit s JOIN dbo.UnitMaster u ON u.Id = s.UnitId
         LEFT JOIN dbo.BlockMaster blk ON blk.Id = u.BlockId LEFT JOIN dbo.enterprise pr ON pr.id = u.ProjectId
         LEFT JOIN dbo.CrmBooking own ON own.Id = (SELECT CrmBookingId FROM dbo.SaLead WHERE Id = @id) AND own.UnitId = u.Id
         WHERE s.LeadId = @id AND s.IsActive = 1 ORDER BY ISNULL(s.ShownOn, ${indiaDaySql("s.CreatedAt")}) DESC, s.Id DESC`),
      q("SELECT Id, Name, Relation, Mobile, VisitedOn FROM dbo.SaLeadPerson WHERE LeadId = @id AND IsActive = 1 ORDER BY Id"),
      q("SELECT Id, Concern, SettledOn, CreatedAt FROM dbo.SaLeadConcern WHERE LeadId = @id AND IsActive = 1 ORDER BY CASE WHEN SettledOn IS NULL THEN 0 ELSE 1 END, Id"),
      q(`SELECT v.Id, v.ProjectName, v.PreferredDate, v.PreferredTime, v.PickupRequired, v.CustomerNotes, v.Status, ex.name AS ExecutiveName
         FROM dbo.SaSiteVisit v LEFT JOIN dbo.Users ex ON ex.id = v.ExecutiveId WHERE v.LeadId = @id AND ${openVisitSql("v.")} ORDER BY v.PreferredDate, v.PreferredTime`),
      q(`SELECT t.Id, t.Title, t.DueDate, t.Priority, u.name AS AssignedToName FROM dbo.SaLeadTask t LEFT JOIN dbo.Users u ON u.id = t.AssignedTo
         WHERE t.LeadId = @id AND t.Status NOT IN ('Done', 'Cancelled') ORDER BY CASE WHEN t.DueDate IS NULL THEN 1 ELSE 0 END, t.DueDate`),
      q(`SELECT
           (SELECT COUNT(*) FROM dbo.SaLeadActivity WHERE LeadId = @id AND ActivityType = 'Call') AS Calls,
           (SELECT COUNT(*) FROM dbo.SaLeadActivity WHERE LeadId = @id AND ActivityType = 'Call' AND ISNULL(Outcome, '') NOT IN ${MISSED_CALLS_SQL}) AS Answered,
           (SELECT COUNT(*) FROM dbo.SaSiteVisit WHERE LeadId = @id AND IsActive = 1 AND Status = 'Completed') AS VisitsDone`),
      q(`SELECT TOP 1 a.Summary, a.Outcome, ${utcAtSql("a.CreatedAt")} AS CreatedAt, u.name AS ByName FROM dbo.SaLeadActivity a LEFT JOIN dbo.Users u ON u.id = a.CreatedBy
         WHERE a.LeadId = @id AND a.ActivityType IN ('Call', 'Meeting', 'SiteVisit') AND ISNULL(a.Outcome, '') NOT IN ${MISSED_CALLS_SQL} AND ISNULL(a.Summary, '') <> '' ORDER BY a.CreatedAt DESC`),
      !inCrm ? [] : q(`SELECT a.Id AS ApplicationId, a.ApplicationNo, a.Status AS ApplicationStatus, a.CreatedAt AS AppliedAt,
           b.Id AS BookingId, b.BookingNo, b.BookingDate, b.Status AS BookingStatus, b.WorkflowStage, b.RejectedFromStage, b.StageRemarks,
           b.ProjectName, b.BlockName, b.UnitNo, CASE WHEN p.Received > 0 THEN 1 ELSE 0 END AS MoneyReceived
           ${seesMoney ? ", ISNULL(b.GrandTotal, b.TotalValue) AS BookingValue, p.Received" : ""}
         FROM dbo.SaLead l LEFT JOIN dbo.CrmApplication a ON a.Id = l.CrmApplicationId LEFT JOIN dbo.CrmBooking b ON b.Id = l.CrmBookingId
         OUTER APPLY (SELECT ${bookingReceivedSql("b.")} AS Received) p WHERE l.Id = @id`),
      // Where it stands among this person's open leads, in the order All Leads lists them.
      placeReq.query(`SELECT * FROM (
           SELECT l.Id, ROW_NUMBER() OVER (ORDER BY l.CreatedAt DESC, l.Id DESC) AS Position, COUNT(*) OVER () AS Total,
             LAG(l.Id) OVER (ORDER BY l.CreatedAt DESC, l.Id DESC) AS PrevId, LEAD(l.Id) OVER (ORDER BY l.CreatedAt DESC, l.Id DESC) AS NextId
           FROM dbo.SaLead l WHERE l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND ${mine}) x WHERE x.Id = @id`).then((r) => r.recordset),
    ]);
    res.json({
      stages: stages[0] ?? {}, units, people, concerns, visits, tasks, figures: figures[0] ?? {}, said: said[0] ?? null,
      crm: inCrm ? crm[0] ?? {} : null, place: place[0] ?? null, lostReasons: LOST_REASONS,
    });
  } catch (e) {
    console.error("[sa-leads] GET /:id/journey error:", e.message);
    res.status(500).json({ error: "Couldn't load the lead." });
  }
});

// GET /:id/free-units?q= — units that can still be sold and suit this lead, or that match the typed words. Under the
// lead's own right: a salesperson works from here and holds no Unit Matrix right.
router.get("/:id/free-units", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const lead = await openLead(getPool(), req, id);
    if (!lead) return res.status(404).json({ error: NOT_YOURS });
    const q = String(req.query.q || "").trim();
    res.json((await findFreeUnits(req.projectScope, { bhk: lead.BhkPreference, budget: lead.BudgetMax, q, top: q ? 20 : 6 })) ?? { total: 0, units: [] });
  } catch (e) {
    console.error("[sa-leads] GET /:id/free-units error:", e.message);
    res.status(500).json({ error: "Couldn't load the units." });
  }
});

// What is learnt while selling: units shown, who decides, what holds the customer back. One set of routes for the three.
const textUpTo = (max) => ({ type: sql.NVarChar(max), read: (v) => ({ value: String(v ?? "").trim().slice(0, max) || null }) });
const date = { type: sql.Date, read: (v) => (!v ? { value: null } : Number.isNaN(Date.parse(v)) ? { error: "Choose a valid date" } : { value: v }) };
const LEARNT = {
  units: {
    table: "SaLeadUnit", field: "UnitShown", need: "UnitId", needText: "Choose the unit",
    columns: {
      UnitId: { type: sql.Int, fixed: true, read: (v) => ({ value: parseId(v) }) },
      ShownOn: date,
      Reaction: { type: sql.NVarChar(20), read: (v) => (v && !UNIT_REACTIONS.includes(v) ? { error: "Choose what the customer thought from the list" } : { value: v || null }) },
      OfferedPrice: { type: sql.Decimal(18, 2), read: (v) => (v === "" || v == null ? { value: null } : Number(v) > 0 && Number(v) < 1e13 ? { value: Number(v) } : { error: "Enter a price above 0" }) },
      Remarks: textUpTo(500),
    },
    label: "(SELECT CONCAT(u.UnitName, N' · ' + CASE r.Reaction WHEN 'NotLiked' THEN 'Not liked' ELSE r.Reaction END, CASE WHEN r.OfferedPrice IS NOT NULL THEN CONCAT(N' · ₹', FORMAT(r.OfferedPrice, 'N0', 'en-IN')) END) FROM dbo.UnitMaster u WHERE u.Id = r.UnitId)",
  },
  people: {
    table: "SaLeadPerson", field: "WhoDecides", need: "Name", needText: "Enter the person's name",
    columns: { Name: textUpTo(200), Relation: textUpTo(50), Mobile: { type: sql.NVarChar(20), read: (v) => (v ? normalizeMobile(v) : { value: null }) }, VisitedOn: date },
    label: "CONCAT(r.Name, CASE WHEN r.Relation IS NOT NULL THEN CONCAT(' (', r.Relation, ')') END, CASE WHEN r.VisitedOn IS NOT NULL THEN N' · visited' END)",
  },
  concerns: {
    table: "SaLeadConcern", field: "HoldingBack", need: "Concern", needText: "Enter what is holding the customer back",
    columns: { Concern: textUpTo(300), SettledOn: date },
    label: "CONCAT(r.Concern, CASE WHEN r.SettledOn IS NOT NULL THEN N' · settled' ELSE N' · open' END)",
  },
};

async function saveLearnt(req, res) {
  const kind = Object.hasOwn(LEARNT, req.params.kind) ? LEARNT[req.params.kind] : null;
  if (!kind) return res.status(404).json({ error: "Not found" });
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    const rowId = req.params.rowId === undefined ? null : parseId(req.params.rowId);
    if (id === null || (req.params.rowId !== undefined && rowId === null)) return res.status(400).json({ error: "Invalid id" });
    if (!(await openLead(pool, req, id))) return res.status(404).json({ error: NOT_YOURS });

    const r = pool.request().input("id", sql.Int, id).input("row", sql.Int, rowId).input("by", sql.Int, actorId(req)).input("field", sql.NVarChar(50), kind.field);
    const removing = req.method === "DELETE";
    const sent = [];
    if (!removing) {
      for (const [name, col] of Object.entries(kind.columns)) {
        if (req.body?.[name] === undefined || (rowId && col.fixed)) continue;
        const v = col.read(req.body[name]);
        if (v.error) return res.status(400).json({ error: v.error });
        r.input(name, col.type, v.value ?? null);
        sent.push(name);
        if (name === kind.need && !v.value) return res.status(400).json({ error: kind.needText });
      }
      if (!rowId && !sent.includes(kind.need)) return res.status(400).json({ error: kind.needText });
      if (!sent.length) return res.status(400).json({ error: "Nothing to save" });
      if (!rowId && kind === LEARNT.units) {
        const unit = await pool.request().input("u", sql.Int, parseId(req.body.UnitId)).query(`SELECT u.Id FROM dbo.UnitMaster u WHERE u.Id = @u AND u.IsActive = 1${projectPredicate(req.projectScope, "u.ProjectId")}`);
        if (!unit.recordset.length) return res.status(400).json({ error: kind.needText });
      }
    }
    const now = `(SELECT LEFT(${kind.label}, 500) FROM dbo.${kind.table} r WHERE r.Id = @row)`;
    const saved = await r.query(`
      DECLARE @before NVARCHAR(500) = ${now}, @n INT;
      ${rowId === null
        ? `INSERT INTO dbo.${kind.table} (LeadId, CreatedBy, ${sent.join(", ")}) VALUES (@id, @by, ${sent.map((n) => `@${n}`).join(", ")});
      SET @n = @@ROWCOUNT; SET @row = SCOPE_IDENTITY();`
        : `UPDATE dbo.${kind.table} SET ${removing ? "IsActive = 0" : sent.map((n) => `${n} = @${n}`).join(", ")}, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE Id = @row AND LeadId = @id AND IsActive = 1;
      SET @n = @@ROWCOUNT;`}
      IF @n > 0 INSERT INTO dbo.SaLeadAudit (LeadId, Field, OldValue, NewValue, ChangedBy) VALUES (@id, @field, @before, ${removing ? "NULL" : now}, @by);
      SELECT @n AS Saved, @row AS Id;`);
    if (!saved.recordset?.[0]?.Saved) return res.status(404).json({ error: "This was already removed. Refresh the page." });
    res.status(rowId === null ? 201 : 200).json({ success: true, Id: saved.recordset[0].Id });
  } catch (e) {
    if (e.number === 2601 || e.number === 2627) return res.status(409).json({ error: "This unit is already in the list." });
    console.error("[sa-leads] save learnt error:", e.message);
    res.status(500).json({ error: "Couldn't save." });
  }
}
router.post("/:id/learnt/:kind", requirePageRight("sa-leads", "edit"), saveLearnt);
router.put("/:id/learnt/:kind/:rowId", requirePageRight("sa-leads", "edit"), saveLearnt);
router.delete("/:id/learnt/:kind/:rowId", requirePageRight("sa-leads", "edit"), saveLearnt);

router.delete("/:id", requirePageRight("sa-leads", "view"), async (req, res) => {
  res.status(403).json({ error: "Leads cannot be deleted — this is a permanent record. Edit its status/classification instead." });
});

// PUT /:id/convert — marks the lead Converted, putting it in the CRM Leads
// pool. Does NOT create a CrmApplication (see saHandoff.js convertLead) —
// that only happens when CRM staff explicitly pick this lead in the New
// Application flow. Route kept at the old /promote-followup path too
// (below) as a compatibility alias in case anything else still calls it.
router.put("/:id/convert", requirePageRight("sa-leads", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const scopeReq = pool.request().input("id", sql.Int, id);
    const scope = applyLeadScope(scopeReq, req, "l");
    const owned = await scopeReq.query(`SELECT Id FROM dbo.SaLead l WHERE l.Id = @id AND (${scope})`);
    if (!owned.recordset.length) return res.status(403).json({ error: "This lead is not assigned to you" });

    const result = await convertLead(pool, id, actorId(req));
    if (result.alreadyConverted) return res.json({ message: "Already converted" });
    res.json({ success: true, message: "Lead converted — now available in the CRM Leads pool" });
  } catch (e) {
    console.error("[sa-leads] convert error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});
router.post("/:id/promote-followup", requirePageRight("sa-leads", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const scopeReq = pool.request().input("id", sql.Int, id);
    const scope = applyLeadScope(scopeReq, req, "l");
    const owned = await scopeReq.query(`SELECT Id FROM dbo.SaLead l WHERE l.Id = @id AND (${scope})`);
    if (!owned.recordset.length) return res.status(403).json({ error: "This lead is not assigned to you" });

    const result = await convertLead(pool, id, actorId(req));
    if (result.alreadyConverted) return res.json({ message: "Already converted" });
    res.json({ success: true, message: "Lead converted — now available in the CRM Leads pool" });
  } catch (e) {
    console.error("[sa-leads] convert error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

module.exports = router;
