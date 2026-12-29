const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { parseId } = require("../middleware/validateRequest");
const { applyLeadScope, applyWorkScope, myLeadSql, actorId, isSaAdmin, isSaAdminUser, isSuperAdminOnly, isSaTeamLead, isSalesPerson } = require("../services/saAccess");
const { DEAD_BOOKING_SQL } = require("../constants/crmStatuses");
const { CAMPAIGN_SPEND_SQL, CLOSED_LEAD_SQL, countedInvoiceSql, followupActivitySql, openVisitSql, undatedLeadSql } = require("../constants/saStatuses");
router.use(authMiddleware);

// Simple in-memory cache: { key: { data, expiresAt } }
const _cache = {};
const CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes

function cacheGet(key) {
  const entry = _cache[key];
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) { delete _cache[key]; return null; }
  return entry.data;
}
function cacheSet(key, data) {
  _cache[key] = { data, expiresAt: Date.now() + CACHE_TTL_MS };
}

// GET /api/sa/dashboard/marketing
router.get("/marketing", requirePageRight("sa-campaigns", "view"), async (req, res) => {
  try {
    const pool = getPool();

    const totals = await pool.request().query(`
      WITH campaign_spend AS (${CAMPAIGN_SPEND_SQL}),
      -- Every campaign's spend, plus invoices tied to neither a campaign nor an ad.
      ad_spend AS (
        SELECT ISNULL((SELECT SUM(CostSpent) FROM campaign_spend), 0)
          + ISNULL((SELECT SUM(i.TotalAmount) FROM dbo.SaMarketingInvoice i
              WHERE i.CampaignId IS NULL AND i.AdId IS NULL AND i.IsActive = 1 AND ${countedInvoiceSql("i.")}), 0) AS MarketingSpend
      ),
      booking_revenue AS (
        SELECT
          COUNT(*) AS BookingCount,
          SUM(COALESCE(fb.TotalValue, fb.BookingAmount, 0)) AS RevenueGenerated
        FROM dbo.SaLead l
        LEFT JOIN dbo.CrmBooking fb
          ON fb.Id = l.CrmBookingId
         AND ISNULL(fb.IsActive, 1) = 1
        WHERE l.CrmBookingId IS NOT NULL
      )
      SELECT
        (SELECT COUNT(*) FROM dbo.SaCampaign WHERE IsActive = 1) AS TotalCampaigns,
        (SELECT COUNT(*) FROM dbo.SaAd WHERE IsActive = 1 AND Status = 'Active') AS ActiveAds,
        (SELECT COUNT(*) FROM dbo.SaLead WHERE IsActive = 1) AS TotalLeads,
        ISNULL((SELECT MarketingSpend FROM ad_spend), 0) AS MarketingSpend,
        (SELECT ISNULL(SUM(TotalAmount), 0) FROM dbo.SaMarketingInvoice WHERE IsActive = 1 AND PaymentStatus = 'Paid') AS InvoicedPaid,
        ISNULL((SELECT BookingCount FROM booking_revenue), 0) AS BookingCount,
        ISNULL((SELECT RevenueGenerated FROM booking_revenue), 0) AS RevenueGenerated
    `);

    const t = totals.recordset[0];
    const costPerLead = t.TotalLeads > 0 ? (t.MarketingSpend / t.TotalLeads) : 0;
    const roi = t.MarketingSpend > 0 ? ((t.RevenueGenerated - t.MarketingSpend) / t.MarketingSpend) * 100 : 0;

    const bestCampaign = await pool.request().query(`
      SELECT TOP 1 c.Id, c.Name, c.CampaignCode, COUNT(l.Id) AS LeadCount
      FROM dbo.SaCampaign c
      LEFT JOIN dbo.SaLead l ON l.CampaignId = c.Id AND l.IsActive = 1
      WHERE c.IsActive = 1
      GROUP BY c.Id, c.Name, c.CampaignCode
      ORDER BY COUNT(l.Id) DESC
    `);

    const bestAd = await pool.request().query(`
      SELECT TOP 1 a.Id, a.Name, COUNT(l.Id) AS LeadCount
      FROM dbo.SaAd a
      LEFT JOIN dbo.SaLead l ON l.AdId = a.Id AND l.IsActive = 1
      WHERE a.IsActive = 1
      GROUP BY a.Id, a.Name
      ORDER BY COUNT(l.Id) DESC
    `);

    const payload = {
      totalCampaigns: t.TotalCampaigns,
      activeAds: t.ActiveAds,
      totalLeads: t.TotalLeads,
      marketingSpend: t.MarketingSpend,
      costPerLead: Math.round(costPerLead * 100) / 100,
      invoicedPaid: t.InvoicedPaid,
      revenueGenerated: t.RevenueGenerated,
      roi: Math.round(roi * 100) / 100,
      bookingsGenerated: t.BookingCount,
      bestCampaign: bestCampaign.recordset[0] || null,
      bestAd: bestAd.recordset[0] || null,
    };
    res.json(payload);
  } catch (err) {
    console.error("[sa-dashboard/marketing] error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/sa/dashboard/sales
router.get("/sales", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const makeScopedReq = () => {
      const r = pool.request();
      const scope = applyLeadScope(r, req, "l");
      return { r, scope };
    };

    const s1 = makeScopedReq();
    const statusCounts = await s1.r.query(`
      SELECT l.Status, COUNT(*) AS Cnt
      FROM dbo.SaLead l
      WHERE l.IsActive = 1 AND ${s1.scope}
      GROUP BY l.Status
    `);

    const s2 = makeScopedReq();
    const classCounts = await s2.r.query(`
      SELECT l.Classification, COUNT(*) AS Cnt
      FROM dbo.SaLead l
      WHERE l.IsActive = 1 AND l.Classification IS NOT NULL AND ${s2.scope}
      GROUP BY l.Classification
    `);

    const s3 = makeScopedReq();
    const visits = await s3.r.query(`
      SELECT
        SUM(CASE WHEN v.Status IN ('Scheduled','Confirmed','Rescheduled') THEN 1 ELSE 0 END) AS Scheduled,
        SUM(CASE WHEN v.Status = 'Completed' THEN 1 ELSE 0 END) AS Completed
      FROM dbo.SaSiteVisit v
      JOIN dbo.SaLead l ON l.Id = v.LeadId
      WHERE v.IsActive = 1 AND l.IsActive = 1 AND ${s3.scope}
    `);

    const s4 = makeScopedReq();
    const totalLeads = await s4.r.query(`SELECT COUNT(*) AS Cnt FROM dbo.SaLead l WHERE l.IsActive = 1 AND ${s4.scope}`);
    const s5 = makeScopedReq();
    const bookings = await s5.r.query(`SELECT COUNT(*) AS Cnt FROM dbo.SaLead l WHERE l.IsActive = 1 AND l.CrmBookingId IS NOT NULL AND ${s5.scope}`);

    const statusMap = {};
    statusCounts.recordset.forEach((r) => { statusMap[r.Status] = r.Cnt; });
    const classMap = {};
    classCounts.recordset.forEach((r) => { classMap[r.Classification] = r.Cnt; });

    const total = totalLeads.recordset[0].Cnt;
    const bookingCount = bookings.recordset[0].Cnt;
    const conversionPct = total > 0 ? (bookingCount / total) * 100 : 0;

    const salesPayload = {
      totalLeads: total,
      statusCounts: statusMap,
      pendingLeads: statusMap["New"] || 0,
      assignedLeads: statusMap["Assigned"] || 0,
      contactedLeads: statusMap["Contacted"] || 0,
      hotLeads: classMap["Hot"] || 0,
      warmLeads: classMap["Warm"] || 0,
      coldLeads: classMap["Cold"] || 0,
      // Every classification, so the dashboard can show the ones beyond
      // Hot/Warm/Cold (Not Interested, Call Back Later) without new fields.
      classCounts: classMap,
      siteVisitsScheduled: visits.recordset[0].Scheduled || 0,
      siteVisitsCompleted: visits.recordset[0].Completed || 0,
      bookingsGenerated: bookingCount,
      conversionPercentage: Math.round(conversionPct * 100) / 100,
    };
    res.json(salesPayload);
  } catch (err) {
    console.error("[sa-dashboard/sales] error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/sa/dashboard/team-lead
router.get("/team-lead", requirePageRight("sa-lead-distribution", "view"), async (req, res) => {
  const actorUserId = req.user?.userId;
  const actorRole   = req.user?.role;
  const isSP = actorRole === "sales_person";
  const isTL = actorRole === "sales_team_lead";
  try {
    const pool   = getPool();
    const userId = actorUserId ? parseInt(actorUserId) : null;

    // Helper: build a parameterised request with ActorUserId pre-bound when needed.
    const makeReq = () => {
      const r = pool.request();
      if (userId && (isSP || isTL)) r.input("ActorUserId", sql.Int, userId);
      return r;
    };

    // SP scope: own leads only. TL scope: leads assigned to this TL. Admin: all.
    const scopeClause = isSP
      ? "AND AssignedSalespersonId = @ActorUserId"
      : isTL
        ? "AND AssignedTeamLeadId = @ActorUserId"
        : "";

    const received           = await makeReq().query(`SELECT COUNT(*) AS Cnt FROM dbo.SaLead WHERE IsActive = 1 AND AssignedTeamLeadId IS NOT NULL ${scopeClause}`);
    const assignedToSp       = await makeReq().query(`SELECT COUNT(*) AS Cnt FROM dbo.SaLead WHERE IsActive = 1 AND AssignedSalespersonId IS NOT NULL ${scopeClause}`);
    const pendingDistribution = await makeReq().query(`SELECT COUNT(*) AS Cnt FROM dbo.SaLead WHERE IsActive = 1 AND AssignedTeamLeadId IS NOT NULL AND AssignedSalespersonId IS NULL ${scopeClause}`);

    // Per-salesperson performance: TL sees only their own team members.
    const spFilter = isSP
      ? "AND u.id = @ActorUserId"
      : isTL
        ? "AND EXISTS (SELECT 1 FROM dbo.SaSalesTeam st WHERE st.TeamLeadUserId = @ActorUserId AND st.MemberUserId = u.id AND st.IsActive = 1)"
        : "";

    const perPerson = await makeReq().query(`
      SELECT
        u.id AS UserId, u.name AS UserName,
        COUNT(DISTINCT l.Id) AS LeadsAssigned,
        (SELECT COUNT(*) FROM dbo.SaLeadActivity c WHERE c.CreatedBy = u.id AND c.ActivityType = 'Call') AS CallsMade,
        COUNT(DISTINCT v.Id) AS SiteVisits,
        COUNT(DISTINCT CASE WHEN l.CrmBookingId IS NOT NULL THEN l.Id END) AS Bookings
      FROM dbo.Users u
      LEFT JOIN dbo.SaLead l ON l.AssignedSalespersonId = u.id AND l.IsActive = 1
      LEFT JOIN dbo.SaSiteVisit v ON v.ExecutiveId = u.id AND v.IsActive = 1
      WHERE u.id IN (SELECT DISTINCT AssignedSalespersonId FROM dbo.SaLead WHERE AssignedSalespersonId IS NOT NULL)
        ${spFilter}
      GROUP BY u.id, u.name
      ORDER BY LeadsAssigned DESC
    `);

    const tlPayload = {
      leadsReceived: received.recordset[0].Cnt,
      leadsAssigned: assignedToSp.recordset[0].Cnt,
      pendingDistribution: pendingDistribution.recordset[0].Cnt,
      salespersonPerformance: perPerson.recordset.map((r) => ({
        userId: r.UserId,
        userName: r.UserName,
        leadsAssigned: r.LeadsAssigned,
        callsMade: r.CallsMade,
        siteVisits: r.SiteVisits,
        bookings: r.Bookings,
        conversionRate: r.LeadsAssigned > 0 ? Math.round((r.Bookings / r.LeadsAssigned) * 10000) / 100 : 0,
      })),
    };
    res.json(tlPayload);
  } catch (err) {
    console.error("[sa-dashboard/team-lead] error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /attention — what is stuck and needs someone to act, one count each.
// Lead-based counts use the same row scope as the lead pages (a salesperson
// sees their own, a team lead their team's, SA admins all). Not cached: it's
// a to-do list, and a stale count sends people to an empty page.
router.get("/attention", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const admin = isSaAdmin(req);
    // givenTo: the column naming who a visit or task was given to — it counts for them too.
    const count = async (sqlFor, givenTo) => {
      const r = pool.request();
      const scope = givenTo ? applyWorkScope(r, req, givenTo) : applyLeadScope(r, req, "l");
      const out = await r.query(sqlFor(scope));
      return out.recordset[0]?.Cnt || 0;
    };

    const [toDistribute, notCalled, followupsOverdue, visitsToday, tasksOverdue, transfersPending, commissionsPending] = await Promise.all([
      // New, or with a team lead but no salesperson yet.
      count((scope) => `SELECT COUNT(*) AS Cnt FROM dbo.SaLead l WHERE l.IsActive = 1 AND ${scope}
        AND (l.Status = 'New' OR (l.Status = 'Assigned' AND l.AssignedSalespersonId IS NULL))`),
      // With a salesperson for over a day and still never called.
      count((scope) => `SELECT COUNT(*) AS Cnt FROM dbo.SaLead l WHERE l.IsActive = 1 AND ${scope}
        AND l.Status = 'Assigned' AND l.AssignedSalespersonId IS NOT NULL
        AND l.LastActivityAt IS NULL AND l.UpdatedAt < DATEADD(DAY, -1, SYSDATETIME())`),
      // The lead's latest activity set a follow-up date that has passed —
      // older activities are superseded by newer ones, so only the latest counts.
      count((scope) => `SELECT COUNT(*) AS Cnt FROM dbo.SaLead l
        CROSS APPLY (SELECT TOP 1 a.NextFollowupDate FROM dbo.SaLeadActivity a WHERE a.LeadId = l.Id AND ${followupActivitySql("a.")} ORDER BY a.CreatedAt DESC) last
        WHERE l.IsActive = 1 AND ${scope} AND l.Status NOT IN ${CLOSED_LEAD_SQL}
          AND last.NextFollowupDate < CAST(SYSDATETIME() AS DATE)`),
      count((scope) => `SELECT COUNT(*) AS Cnt FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId
        WHERE v.IsActive = 1 AND ${scope} AND v.PreferredDate = CAST(SYSDATETIME() AS DATE)
          AND v.Status NOT IN ('Completed','Cancelled')`, "v.ExecutiveId"),
      count((scope) => `SELECT COUNT(*) AS Cnt FROM dbo.SaLeadTask t JOIN dbo.SaLead l ON l.Id = t.LeadId
        WHERE ${scope} AND t.DueDate < SYSDATETIME() AND t.Status NOT IN ('Done','Cancelled')`, "t.AssignedTo"),
      // Approvals are SA-admin work and have no lead scope — null hides them for everyone else.
      admin ? pool.request().query(`SELECT COUNT(*) AS Cnt FROM dbo.SaLeadTransferRequest WHERE Status = 'Pending'`).then((r) => r.recordset[0].Cnt) : null,
      admin ? pool.request().query(`SELECT COUNT(*) AS Cnt FROM dbo.SaCommission WHERE Status = 'Pending'`).then((r) => r.recordset[0].Cnt) : null,
    ]);

    res.json({ toDistribute, notCalled, followupsOverdue, visitsToday, tasksOverdue, transfersPending, commissionsPending });
  } catch (err) {
    console.error("[sa-dashboard/attention] error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /my-day?who=<userId> — one person's day, by where they stand in Sales Automation's hierarchy:
//   super admin → SA admins (the other full-access roles, Marketing Head) → team leads → their salespeople (dbo.SaSalesTeam).
//   work: the calls, visits and tasks of `who` (the signed-in person when not given), overdue to six days ahead.
//   manager: what `who` answers for. The head: every team in total, New leads, approvals, campaigns. A team lead: each
//   of their salespeople, and leads with no salesperson yet. Nobody else has one.
// You can open yourself and anyone below you, never someone beside or above you.
const TODAY = "CAST(SYSDATETIME() AS DATE)";
const MONTH = "DATEFROMPARTS(YEAR(SYSDATETIME()), MONTH(SYSDATETIME()), 1)";
// A real conversation, as against a note or a message sent.
const TALKED = "ActivityType IN ('Call', 'Meeting', 'SiteVisit')";
const LATEST_FOLLOWUP = `OUTER APPLY (
        SELECT TOP 1 a.NextFollowupDate FROM dbo.SaLeadActivity a
        WHERE a.LeadId = l.Id AND ${followupActivitySql("a.")} ORDER BY a.CreatedAt DESC) last
      OUTER APPLY (
        SELECT TOP 1 t.Summary, t.Outcome, t.CreatedAt FROM dbo.SaLeadActivity t
        WHERE t.LeadId = l.Id AND t.${TALKED} ORDER BY t.CreatedAt DESC) said`;
// Interested, and nobody has spoken to them for a week.
const GOING_COLD = "(l.Classification IN ('Hot', 'Warm') AND ISNULL(said.CreatedAt, l.CreatedAt) < DATEADD(DAY, -7, SYSDATETIME()))";

/** An SA admin who isn't a super admin: below a super admin, beside everyone else who runs Sales Automation. */
const isAdminBelow = async (u) => !isSuperAdminOnly({ user: { role: u.Role } }) && (await isSaAdminUser(u.Id, u.Role));

/** The admins a super admin can open. */
async function adminsBelow(pool) {
  const users = (await pool.request().query(`
    SELECT u.id AS Id, u.name AS Name, u.email AS Email, r.RName AS Role
    FROM dbo.Users u JOIN dbo.Role r ON r.RId = u.RoleId WHERE u.discontinue = 0 ORDER BY u.name, u.email`)).recordset;
  const is = await Promise.all(users.map(isAdminBelow));
  return users.filter((_, n) => is[n]).map(({ Id, Name, Email }) => ({ Id, Name, Email }));
}

/** The person whose day it is and the team lead above them, or null when the signed-in user may not open it. */
async function personBelow(pool, req, who) {
  const r = await pool.request().input("id", sql.Int, who).query(`
    SELECT u.id AS Id, u.name AS Name, u.email AS Email, r.RName AS Role, tl.id AS LeadId, tl.name AS LeadName
    FROM dbo.Users u
    LEFT JOIN dbo.Role r ON r.RId = u.RoleId
    OUTER APPLY (SELECT TOP 1 TeamLeadUserId FROM dbo.SaSalesTeam WHERE MemberUserId = u.id AND IsActive = 1) m
    LEFT JOIN dbo.Users tl ON tl.id = m.TeamLeadUserId
    WHERE u.id = @id`);
  const p = r.recordset[0];
  if (!p) return null;
  const isMe = who === actorId(req);
  const as = { user: { role: p.Role } };
  const level = isMe && isSaAdmin(req) ? "head" : isSaTeamLead(as) ? "lead" : isSalesPerson(as) || p.LeadId ? "salesperson"
    : !isMe && isSuperAdminOnly(req) && (await isAdminBelow(p)) ? "admin" : "other";
  // An admin's day is their own work: what they answer for is already on the super admin's page.
  const below = isSaAdmin(req) ? ["lead", "salesperson", "admin"].includes(level) : isSaTeamLead(req) && p.LeadId === actorId(req);
  return isMe || below ? { Id: p.Id, Name: p.Name, Email: p.Email, LeadId: p.LeadId, LeadName: p.LeadName, level } : null;
}

/** What `who` has to do, and what they have done. */
async function dayOf(pool, who) {
  const q = (text) => { const r = pool.request(); const mine = myLeadSql(r, who); return r.query(text(mine)).then((x) => x.recordset); };
  const [leads, visits, tasks, done, month, stages, again] = await Promise.all([
    q((mine) => `
      SELECT l.Id AS LeadId, l.LeadUid, l.CustomerName, l.Mobile, l.Email, l.Status, l.Classification,
        l.BudgetMin, l.BudgetMax, l.PropertyType, l.BhkPreference, l.PreferredLocation, l.CreatedAt,
        c.Name AS CampaignName, p.Name AS PlatformName, l.SourceType,
        last.NextFollowupDate, said.Summary AS Said, said.Outcome AS SaidOutcome, said.CreatedAt AS SaidAt,
        CASE WHEN ${GOING_COLD} THEN 1 ELSE 0 END AS GoingCold
      FROM dbo.SaLead l
      LEFT JOIN dbo.SaCampaign c ON c.Id = l.CampaignId
      LEFT JOIN dbo.SaSocialMediaPlatform p ON p.Id = l.PlatformId
      ${LATEST_FOLLOWUP}
      WHERE l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND ${mine}
        AND (last.NextFollowupDate < DATEADD(DAY, 7, ${TODAY}) OR ${undatedLeadSql("l.", "last.")} OR ${GOING_COLD})
      ORDER BY last.NextFollowupDate, l.CreatedAt`),
    q((mine) => `
      SELECT v.Id, v.LeadId, v.ProjectName, v.PreferredDate, v.PreferredTime, v.PickupRequired, v.CustomerNotes, v.Status,
        l.LeadUid, l.CustomerName, l.Mobile, l.Email, l.Status AS LeadStatus, l.Classification, l.BudgetMin, l.BudgetMax,
        l.PropertyType, l.BhkPreference, l.PreferredLocation
      FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId
      WHERE l.IsActive = 1 AND ${openVisitSql("v.")} AND (v.ExecutiveId = @MeUserId OR (v.ExecutiveId IS NULL AND ${mine}))
        AND (v.PreferredDate IS NULL OR v.PreferredDate < DATEADD(DAY, 7, ${TODAY}))
      ORDER BY v.PreferredDate, v.PreferredTime`),
    q(() => `
      SELECT t.Id, t.LeadId, t.Title, t.Description, t.DueDate, t.Priority, l.LeadUid, l.CustomerName, l.Mobile, l.Email,
        l.Status AS LeadStatus, l.Classification
      FROM dbo.SaLeadTask t JOIN dbo.SaLead l ON l.Id = t.LeadId
      WHERE l.IsActive = 1 AND t.AssignedTo = @MeUserId AND t.Status NOT IN ('Done', 'Cancelled')
        AND (t.DueDate IS NULL OR t.DueDate < DATEADD(DAY, 7, ${TODAY}))
      ORDER BY t.DueDate`),
    q((mine) => `
      SELECT
        (SELECT COUNT(*) FROM dbo.SaLeadActivity a WHERE a.CreatedBy = @MeUserId AND a.ActivityType = 'Call' AND a.CreatedAt >= ${TODAY}) AS Calls,
        (SELECT COUNT(DISTINCT a.LeadId) FROM dbo.SaLeadActivity a WHERE a.CreatedBy = @MeUserId AND a.${TALKED} AND a.CreatedAt >= ${TODAY}) AS LeadsContacted,
        (SELECT COUNT(*) FROM dbo.SaLeadActivity a WHERE a.CreatedBy = @MeUserId AND a.ActivityType IN ('SMS', 'Email', 'WhatsApp') AND a.CreatedAt >= ${TODAY}) AS Messages,
        (SELECT COUNT(*) FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId WHERE v.IsActive = 1 AND v.Status = 'Completed' AND v.UpdatedAt >= ${TODAY}
           AND (v.ExecutiveId = @MeUserId OR (v.ExecutiveId IS NULL AND ${mine}))) AS Visits,
        (SELECT COUNT(*) FROM dbo.SaLeadTask t WHERE t.AssignedTo = @MeUserId AND t.Status = 'Done' AND t.CompletedAt >= ${TODAY}) AS Tasks`),
    q((mine) => `
      SELECT
        (SELECT COUNT(*) FROM dbo.SaLeadActivity a WHERE a.CreatedBy = @MeUserId AND a.ActivityType = 'Call' AND a.CreatedAt >= ${MONTH}) AS Calls,
        (SELECT COUNT(*) FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId WHERE v.IsActive = 1 AND v.Status = 'Completed' AND v.PreferredDate >= ${MONTH}
           AND (v.ExecutiveId = @MeUserId OR (v.ExecutiveId IS NULL AND ${mine}))) AS Visits,
        b.Bookings, b.BookingValue
      FROM (SELECT COUNT(*) AS Bookings, ISNULL(SUM(COALESCE(bk.TotalValue, bk.BookingAmount, 0)), 0) AS BookingValue
        FROM dbo.SaLead l JOIN dbo.CrmBooking bk ON bk.Id = l.CrmBookingId
        WHERE l.IsActive = 1 AND ${mine} AND bk.IsActive = 1 AND bk.Status NOT IN ${DEAD_BOOKING_SQL} AND bk.BookingDate >= ${MONTH}) b`),
    q((mine) => `SELECT l.Status, COUNT(*) AS Cnt FROM dbo.SaLead l WHERE l.IsActive = 1 AND ${mine} GROUP BY l.Status`),
    // Lost, but the customer said to try again around now.
    q((mine) => `
      SELECT TOP 100 l.Id AS LeadId, l.LeadUid, l.CustomerName, l.Mobile, l.LostReason, l.ContactAgainOn
      FROM dbo.SaLead l WHERE l.IsActive = 1 AND l.Status = 'Lost' AND l.ContactAgainOn <= ${TODAY} AND ${mine} ORDER BY l.ContactAgainOn`),
  ]);
  return { leads, visits, tasks, again, done: done[0], month: month[0], stages: Object.fromEntries(stages.map((s) => [s.Status, s.Cnt])) };
}

const COUNTED = ["OpenLeads", "Overdue", "DueToday", "NotCalled", "GoingCold", "VisitsToday", "CallsDone", "VisitsDone", "TasksDone"];

/** What a manager answers for, besides their own calls: `leadId` for one team lead, null for the head. */
async function managerDay(pool, leadId) {
  const head = leadId === null;
  const q = (text) => pool.request().input("lead", sql.Int, leadId).query(text).then((r) => r.recordset);
  const [toAssign, people, noOwner, leads, approvals, campaigns] = await Promise.all([
    // The head gives New leads to team leads; a team lead gives theirs to salespeople.
    q(`
      SELECT TOP 200 l.Id, l.LeadUid, l.CustomerName, l.Mobile, l.Classification, l.BudgetMin, l.BudgetMax, l.PropertyType, l.BhkPreference,
        l.CreatedAt, c.Name AS CampaignName, p.Name AS PlatformName, l.SourceType, COUNT(*) OVER () AS Total
      FROM dbo.SaLead l
      LEFT JOIN dbo.SaCampaign c ON c.Id = l.CampaignId
      LEFT JOIN dbo.SaSocialMediaPlatform p ON p.Id = l.PlatformId
      WHERE l.IsActive = 1 AND ${head ? "l.Status = 'New'" : "l.Status = 'Assigned' AND l.AssignedTeamLeadId = @lead AND l.AssignedSalespersonId IS NULL"}
      ORDER BY l.CreatedAt`),
    q(`
      WITH work AS (
        SELECT l.AssignedSalespersonId AS Id,
          SUM(CASE WHEN last.NextFollowupDate < ${TODAY} THEN 1 ELSE 0 END) AS Overdue,
          MAX(CASE WHEN last.NextFollowupDate < ${TODAY} THEN DATEDIFF(DAY, last.NextFollowupDate, ${TODAY}) END) AS LongestOverdue,
          SUM(CASE WHEN last.NextFollowupDate = ${TODAY} THEN 1 ELSE 0 END) AS DueToday,
          SUM(CASE WHEN said.CreatedAt IS NULL THEN 1 ELSE 0 END) AS NotCalled,
          SUM(CASE WHEN ${GOING_COLD} THEN 1 ELSE 0 END) AS GoingCold,
          COUNT(*) AS OpenLeads
        FROM dbo.SaLead l ${LATEST_FOLLOWUP}
        WHERE l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND l.AssignedSalespersonId IS NOT NULL
        GROUP BY l.AssignedSalespersonId
      )
      SELECT u.id AS Id, u.name AS Name, u.email AS Email, m.TeamLeadUserId AS LeadId, ISNULL(w.LongestOverdue, 0) AS LongestOverdue,
        ISNULL(w.Overdue, 0) AS Overdue, ISNULL(w.DueToday, 0) AS DueToday, ISNULL(w.NotCalled, 0) AS NotCalled,
        ISNULL(w.GoingCold, 0) AS GoingCold, ISNULL(w.OpenLeads, 0) AS OpenLeads,
        (SELECT COUNT(*) FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId WHERE l.IsActive = 1 AND ${openVisitSql("v.")} AND v.PreferredDate = ${TODAY}
          AND (v.ExecutiveId = u.id OR (v.ExecutiveId IS NULL AND l.AssignedSalespersonId = u.id))) AS VisitsToday,
        (SELECT COUNT(*) FROM dbo.SaLeadActivity a WHERE a.CreatedBy = u.id AND a.ActivityType = 'Call' AND a.CreatedAt >= ${TODAY}) AS CallsDone,
        (SELECT COUNT(*) FROM dbo.SaSiteVisit v WHERE v.ExecutiveId = u.id AND v.IsActive = 1 AND v.Status = 'Completed' AND v.UpdatedAt >= ${TODAY}) AS VisitsDone,
        (SELECT COUNT(*) FROM dbo.SaLeadTask t WHERE t.AssignedTo = u.id AND t.Status = 'Done' AND t.CompletedAt >= ${TODAY}) AS TasksDone
      FROM dbo.SaSalesTeam m
      JOIN dbo.Users u ON u.id = m.MemberUserId AND u.discontinue = 0
      LEFT JOIN work w ON w.Id = u.id
      WHERE m.IsActive = 1 ${head ? "" : "AND m.TeamLeadUserId = @lead"}
      ORDER BY u.name, u.email`),
    // Open leads nobody will work: their salesperson is switched off, or is in no team (for a team lead: not in theirs).
    q(`
      SELECT u.id AS Id, u.name AS Name, u.email AS Email, CASE WHEN u.discontinue = 0 THEN 1 ELSE 0 END AS Active, COUNT(*) AS Leads
      FROM dbo.SaLead l JOIN dbo.Users u ON u.id = l.AssignedSalespersonId
      WHERE l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL} ${head ? "" : "AND l.AssignedTeamLeadId = @lead"}
        AND (u.discontinue = 1 OR NOT EXISTS (SELECT 1 FROM dbo.SaSalesTeam m WHERE m.MemberUserId = u.id AND m.IsActive = 1 ${head ? "" : "AND m.TeamLeadUserId = @lead"}))
      GROUP BY u.id, u.name, u.email, u.discontinue
      ORDER BY COUNT(*) DESC`),
    head ? q(`
      SELECT u.id AS Id, u.name AS Name, u.email AS Email, r.RName AS Role, u.discontinue AS SwitchedOff, tm.Name AS TeamName,
        w.Waiting, w.OldestWaiting
      FROM dbo.Users u
      LEFT JOIN dbo.Role r ON r.RId = u.RoleId
      OUTER APPLY (SELECT TOP 1 s.Name FROM dbo.SaTeam s WHERE s.TeamLeadUserId = u.id AND s.IsActive = 1) tm
      OUTER APPLY (SELECT COUNT(*) AS Waiting, MIN(l.CreatedAt) AS OldestWaiting FROM dbo.SaLead l
        WHERE l.IsActive = 1 AND l.Status = 'Assigned' AND l.AssignedTeamLeadId = u.id AND l.AssignedSalespersonId IS NULL) w
      WHERE tm.Name IS NOT NULL OR (r.RName = 'sales_team_lead' AND u.discontinue = 0)
      ORDER BY u.name, u.email`) : [],
    // Approvals and campaign spend are SA-admin work, as on the dashboard.
    head ? q(`
      SELECT 'transfers' AS Kind, COUNT(*) AS Cnt, MIN(CreatedAt) AS Oldest, CAST(NULL AS DECIMAL(18, 2)) AS Amount FROM dbo.SaLeadTransferRequest WHERE Status = 'Pending'
      UNION ALL
      SELECT 'commissions', COUNT(*), MIN(CreatedAt), SUM(ISNULL(SpAmount, 0) + ISNULL(TlAmount, 0) + ISNULL(CpAmount, 0)) FROM dbo.SaCommission WHERE Status = 'Pending'
      UNION ALL
      SELECT 'invoices', COUNT(*), MIN(CreatedAt), SUM(TotalAmount) FROM dbo.SaMarketingInvoice WHERE IsActive = 1 AND ApprovalStatus = 'Pending' AND PaymentStatus <> 'Cancelled'`) : [],
    head ? q(`
      WITH spend AS (${CAMPAIGN_SPEND_SQL})
      SELECT TOP 8 c.Id, c.Name, p.Name AS PlatformName, s.CostSpent, x.Leads, x.LeadsToday,
        CASE WHEN x.Leads > 0 THEN s.CostSpent / x.Leads END AS CostPerLead
      FROM dbo.SaCampaign c
      LEFT JOIN dbo.SaSocialMediaPlatform p ON p.Id = c.PlatformId
      LEFT JOIN spend s ON s.CampaignId = c.Id
      OUTER APPLY (SELECT COUNT(*) AS Leads, SUM(CASE WHEN CAST(l.CreatedAt AS DATE) = ${TODAY} THEN 1 ELSE 0 END) AS LeadsToday
        FROM dbo.SaLead l WHERE l.CampaignId = c.Id AND l.IsActive = 1) x
      WHERE c.IsActive = 1 AND c.Status = 'Active'
      ORDER BY x.LeadsToday DESC, x.Leads DESC`) : [],
  ]);
  // A team's figures are its people's, added up.
  const teams = leads.map((t) => {
    const mine = people.filter((p) => p.LeadId === t.Id);
    const totals = Object.fromEntries(COUNTED.map((k) => [k, mine.reduce((n, p) => n + p[k], 0)]));
    return {
      Id: t.Id, Name: t.Name, Email: t.Email, TeamName: t.TeamName, Waiting: t.Waiting, OldestWaiting: t.OldestWaiting, People: mine.length,
      // Switched off, or no longer a team lead: nobody runs this team.
      LeadActive: !t.SwitchedOff && isSaTeamLead({ user: { role: t.Role } }),
      LongestOverdue: Math.max(0, ...mine.map((p) => p.LongestOverdue)), ...totals,
    };
  });
  return {
    level: head ? 1 : 2, toAssign, toAssignTotal: toAssign[0]?.Total ?? 0, people, teams, noOwner,
    approvals: approvals.filter((a) => a.Cnt > 0), campaigns,
  };
}

router.get("/my-day", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const who = req.query.who === undefined ? actorId(req) : parseId(req.query.who);
    if (!who) return res.status(400).json({ error: "Invalid person" });
    const person = await personBelow(pool, req, who);
    if (!person) return res.status(403).json({ error: "You can open only your own day and the days of people below you." });
    const [work, manager, admins] = await Promise.all([
      dayOf(pool, who),
      person.level === "head" ? managerDay(pool, null) : person.level === "lead" ? managerDay(pool, who) : null,
      person.level === "head" && isSuperAdminOnly(req) ? adminsBelow(pool) : [],
    ]);
    res.json({ person, isMe: who === actorId(req), ...work, manager, admins });
  } catch (err) {
    console.error("[sa-dashboard/my-day] error:", err.message);
    res.status(500).json({ error: "Couldn't load the day." });
  }
});

// GET /trends — monthly lead counts for the last 6 completed months + current
router.get("/trends", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const r = pool.request();
    const scope = applyLeadScope(r, req, "l");
    const result = await r.query(`
      SELECT
        FORMAT(CAST(ISNULL(l.DateGenerated, l.CreatedAt) AS DATE), 'yyyy-MM') AS Month,
        COUNT(*) AS LeadCount
      FROM dbo.SaLead l
      WHERE l.IsActive = 1 AND ${scope}
        AND CAST(ISNULL(l.DateGenerated, l.CreatedAt) AS DATE)
            >= DATEFROMPARTS(YEAR(DATEADD(MONTH, -5, SYSDATETIME())), MONTH(DATEADD(MONTH, -5, SYSDATETIME())), 1)
      GROUP BY FORMAT(CAST(ISNULL(l.DateGenerated, l.CreatedAt) AS DATE), 'yyyy-MM')
      ORDER BY Month
    `);
    const data = result.recordset.map((r) => ({ month: r.Month, count: r.LeadCount }));
    res.json(data);
  } catch (err) {
    console.error("[sa-dashboard/trends] error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;