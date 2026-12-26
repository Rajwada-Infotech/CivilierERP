const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { applyLeadScope, applyWorkScope, isSaAdmin } = require("../services/saAccess");
const { CAMPAIGN_SPEND_SQL, CLOSED_LEAD_SQL, countedInvoiceSql, followupActivitySql } = require("../constants/saStatuses");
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