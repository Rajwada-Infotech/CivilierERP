const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { CAMPAIGN_SPEND_SQL, SA_LEAD_BOOKED, SA_LEAD_CONVERTED } = require("../constants/saStatuses");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { isSaAdmin, isSaTeamLead, actorId, applyLeadScope, applyWorkScope, applyReportScope, ownFiguresOnly } = require("../services/saAccess");

router.use(authMiddleware);

function dateRangeFilter(req, column) {
  // Validate date format before interpolating to prevent SQL injection
  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
  const clauses = [];
  if (req.query.from && ISO_DATE.test(req.query.from)) clauses.push(`${column} >= '${req.query.from}'`);
  if (req.query.to && ISO_DATE.test(req.query.to)) clauses.push(`${column} < DATEADD(DAY, 1, '${req.query.to}')`); // the whole of the last day
  return clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
}

// What marketing spent, and what it returned, is for the people who run it: a salesperson or team lead gets no rows.
const spendReport = (req, res, next) => (ownFiguresOnly(req) ? res.json([]) : next());

// 1. Lead Source Report — every lead once: by its platform, else by how they came (walk-in, referral …).
router.get("/lead-source", requireAnyPageRight(["sa-reports", "sa-leads"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const filter = dateRangeFilter(req, "l.CreatedAt");
    const extra = filter ? filter.replace("WHERE ", "AND ") : "";
    const scopeReq = pool.request();
    const scope = applyReportScope(scopeReq, req);
    const r = await scopeReq.query(`
      WITH source AS (
        SELECT Name FROM dbo.SaSocialMediaPlatform
        UNION
        SELECT ISNULL(NULLIF(SourceType, ''), '—') FROM dbo.SaLead WHERE IsActive = 1 AND PlatformId IS NULL
      ),
      l AS (
        SELECT l.Id, l.CrmBookingId, l.Status, COALESCE(p.Name, NULLIF(l.SourceType, ''), '—') AS Source
        FROM dbo.SaLead l
        LEFT JOIN dbo.SaSocialMediaPlatform p ON p.Id = l.PlatformId
        WHERE l.IsActive = 1 AND ${scope} ${extra}
      )
      SELECT s.Name AS Platform, COUNT(l.Id) AS TotalLeads,
        SUM(CASE WHEN l.CrmBookingId IS NOT NULL THEN 1 ELSE 0 END) AS Bookings,
        SUM(CASE WHEN l.Status = 'Lost' THEN 1 ELSE 0 END) AS Lost
      FROM source s
      LEFT JOIN l ON l.Source = s.Name
      GROUP BY s.Name
      ORDER BY TotalLeads DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 2. Campaign Performance Report
router.get("/campaign-performance", requireAnyPageRight(["sa-reports", "sa-campaigns"], "view"), spendReport, async (req, res) => {
  try {
    const pool = getPool();
    const r = await pool.request().query(`
      WITH ad_stats AS (${CAMPAIGN_SPEND_SQL}),
      lead_stats AS (
        SELECT
          l.CampaignId,
          COUNT(*) AS TotalLeads,
          SUM(CASE WHEN l.CrmBookingId IS NOT NULL THEN 1 ELSE 0 END) AS Bookings
        FROM dbo.SaLead l
        WHERE l.IsActive = 1
        GROUP BY l.CampaignId
      )
      SELECT c.Id, c.CampaignCode, c.Name, c.Budget, c.Status,
        ISNULL(a.TotalAds, 0) AS TotalAds,
        ISNULL(l.TotalLeads, 0) AS TotalLeads,
        ISNULL(a.CostSpent, 0) AS CostSpent,
        ISNULL(l.Bookings, 0) AS Bookings,
        CASE WHEN ISNULL(l.TotalLeads, 0) > 0
          THEN CAST(ISNULL(l.Bookings, 0) AS FLOAT) / l.TotalLeads * 100
          ELSE 0 END AS ConversionPct
      FROM dbo.SaCampaign c
      LEFT JOIN ad_stats a ON a.CampaignId = c.Id
      LEFT JOIN lead_stats l ON l.CampaignId = c.Id
      ORDER BY TotalLeads DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 3. Advertisement Performance Report
router.get("/ad-performance", requireAnyPageRight(["sa-reports", "sa-ads"], "view"), spendReport, async (req, res) => {
  try {
    const pool = getPool();
    const r = await pool.request().query(`
      WITH lead_stats AS (
        SELECT
          l.AdId,
          COUNT(*) AS LeadsGenerated,
          SUM(CASE WHEN l.CrmBookingId IS NOT NULL THEN 1 ELSE 0 END) AS Bookings,
          SUM(COALESCE(fb.TotalValue, fb.BookingAmount, 0)) AS RevenueGenerated
        FROM dbo.SaLead l
        LEFT JOIN dbo.CrmBooking fb
          ON fb.Id = l.CrmBookingId
         AND ISNULL(fb.IsActive, 1) = 1
        WHERE l.IsActive = 1
        GROUP BY l.AdId
      )
      SELECT a.Id, a.Name, a.Status, a.Budget,
        ISNULL(a.Spent, 0) AS Spent,
        c.Name AS CampaignName,
        ISNULL(l.LeadsGenerated, 0) AS LeadsGenerated,
        ISNULL(l.Bookings, 0) AS Bookings,
        CASE WHEN ISNULL(l.LeadsGenerated, 0) > 0
          THEN CAST(ISNULL(a.Spent, 0) AS FLOAT) / l.LeadsGenerated END AS CostPerLead,
        CASE WHEN ISNULL(l.LeadsGenerated, 0) > 0
          THEN CAST(ISNULL(l.Bookings, 0) AS FLOAT) / l.LeadsGenerated * 100
          ELSE 0 END AS ConversionRate,
        ISNULL(l.RevenueGenerated, 0) AS RevenueGenerated,
        CASE WHEN ISNULL(a.Spent, 0) > 0
          THEN (ISNULL(l.RevenueGenerated, 0) - ISNULL(a.Spent, 0))
            / ISNULL(a.Spent, 0) * 100
          ELSE 0 END AS RoiPercent
      FROM dbo.SaAd a
      LEFT JOIN dbo.SaCampaign c ON a.CampaignId = c.Id
      LEFT JOIN lead_stats l ON l.AdId = a.Id
      ORDER BY LeadsGenerated DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 3b. Daily leads and cost per ad: every day the ad ran in the dates (the last 30 days when none are given), also the
// days that brought no lead, since they cost money too. Cost is the ad's own Daily Spend.
router.get("/daily-ad-performance", requireAnyPageRight(["sa-reports", "sa-ads"], "view"), spendReport, async (req, res) => {
  try {
    const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || "") ? v : null);
    const r = await getPool().request().input("from", sql.Date, day(req.query.from)).input("to", sql.Date, day(req.query.to)).query(`
      DECLARE @last DATE = CASE WHEN @to < CAST(SYSDATETIME() AS DATE) THEN @to ELSE CAST(SYSDATETIME() AS DATE) END;
      DECLARE @first DATE = ISNULL(@from, DATEADD(DAY, -30, @last));
      WITH days AS (SELECT @first AS D WHERE @first <= @last UNION ALL SELECT DATEADD(DAY, 1, D) FROM days WHERE D < @last),
      came AS (SELECT l.AdId, CAST(l.CreatedAt AS DATE) AS D, COUNT(*) AS Leads FROM dbo.SaLead l
        WHERE l.IsActive = 1 AND l.AdId IS NOT NULL AND l.CreatedAt >= @first AND l.CreatedAt < DATEADD(DAY, 1, @last) GROUP BY l.AdId, CAST(l.CreatedAt AS DATE))
      SELECT days.D AS ReportDate, a.Id AS AdId, a.Name AS AdName, c.Name AS CampaignName, ISNULL(came.Leads, 0) AS DailyReach,
        CASE WHEN ran.Yes = 1 THEN ISNULL(a.DailySpend, 0) ELSE 0 END AS DailyCost,
        CASE WHEN came.Leads > 0 AND ran.Yes = 1 THEN ISNULL(a.DailySpend, 0) / came.Leads END AS CostPerLead
      FROM days CROSS JOIN dbo.SaAd a
      LEFT JOIN dbo.SaCampaign c ON c.Id = a.CampaignId
      LEFT JOIN came ON came.AdId = a.Id AND came.D = days.D
      OUTER APPLY (SELECT CASE WHEN days.D >= COALESCE(a.RunningSince, a.ScheduledStartAt, CAST(a.CreatedAt AS DATE))
        AND (a.Status = 'Active' OR days.D <= CAST(ISNULL(a.UpdatedAt, a.CreatedAt) AS DATE)) AND (a.ScheduledEndAt IS NULL OR days.D <= CAST(a.ScheduledEndAt AS DATE)) THEN 1 ELSE 0 END AS Yes) ran
      WHERE a.IsActive = 1 AND (came.Leads > 0 OR (ran.Yes = 1 AND a.DailySpend > 0))
      ORDER BY days.D DESC, DailyReach DESC, a.Name
      OPTION (MAXRECURSION 5000)`);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: "Couldn't load the report." }); }
});

// 4. Cost Per Lead Report
router.get("/cost-per-lead", requireAnyPageRight(["sa-reports", "sa-campaigns"], "view"), spendReport, async (req, res) => {
  try {
    const pool = getPool();
    const r = await pool.request().query(`
      WITH campaign_spend AS (${CAMPAIGN_SPEND_SQL}),
      campaign_leads AS (
        SELECT CampaignId, COUNT(*) AS TotalLeads
        FROM dbo.SaLead
        WHERE IsActive = 1
        GROUP BY CampaignId
      )
      SELECT c.Name AS CampaignName, c.CampaignCode,
        ISNULL(s.CostSpent, 0) AS TotalSpent,
        ISNULL(l.TotalLeads, 0) AS TotalLeads,
        CASE WHEN l.TotalLeads > 0 THEN ISNULL(s.CostSpent, 0) / l.TotalLeads END AS CostPerLead
      FROM dbo.SaCampaign c
      LEFT JOIN campaign_spend s ON s.CampaignId = c.Id
      LEFT JOIN campaign_leads l ON l.CampaignId = c.Id
      ORDER BY CASE WHEN l.TotalLeads > 0 THEN 0 ELSE 1 END, CostPerLead
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 5. Sales Performance Report
router.get("/sales-performance", requireAnyPageRight(["sa-reports", "sa-leads"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const filter = dateRangeFilter(req, "l.CreatedAt");
    const whereClause = filter ? filter.replace("WHERE ", "AND ") : "";
    // CallsMade/SiteVisits were joined with no date predicate at all, so
    // they always showed each user's all-time totals regardless of the
    // requested range while LeadsHandled was correctly windowed — a
    // narrow-range report showed lifetime call/visit counts next to a
    // correctly-scoped lead count. Every logged call, from any
    // page, is in SaLeadActivity. SaSiteVisit has no "actually occurred" timestamp,
    // only PreferredDate — same column the team-leader-performance report
    // below already uses for this exact purpose.
    const callFilter = dateRangeFilter(req, "c.CreatedAt");
    const callClause = callFilter ? callFilter.replace("WHERE ", "AND ") : "";
    const visitFilter = dateRangeFilter(req, "v.PreferredDate");
    const visitClause = visitFilter ? visitFilter.replace("WHERE ", "AND ") : "";

    const r2 = pool.request();
    let userScope = "";
    if (!isSaAdmin(req)) {
      const uid = actorId(req);
      if (!uid) return res.json([]);
      r2.input("ActorUserId", sql.Int, uid);
      if (isSaTeamLead(req)) {
        // TL sees their own salespersons only
        userScope = "AND u.id IN (SELECT MemberUserId FROM dbo.SaSalesTeam WHERE TeamLeadUserId = @ActorUserId AND IsActive = 1)";
      } else {
        // salesperson sees only themselves
        userScope = "AND u.id = @ActorUserId";
      }
    }

    const r = await r2.query(`
      SELECT u.id AS UserId, u.name AS SalespersonName,
        COUNT(DISTINCT l.Id) AS LeadsHandled,
        (SELECT COUNT(*) FROM dbo.SaLeadActivity c WHERE c.CreatedBy = u.id AND c.ActivityType = 'Call' ${callClause}) AS CallsMade,
        COUNT(DISTINCT v.Id) AS SiteVisits,
        COUNT(DISTINCT CASE WHEN l.CrmBookingId IS NOT NULL THEN l.Id END) AS Bookings
      FROM dbo.Users u
      JOIN dbo.Role ur ON ur.RId = u.RoleId
      LEFT JOIN dbo.SaLead l ON l.AssignedSalespersonId = u.id AND l.IsActive = 1 ${whereClause}
      LEFT JOIN dbo.SaSiteVisit v ON v.ExecutiveId = u.id AND v.IsActive = 1 ${visitClause}
      -- Every salesperson, and anyone else who had a lead or a visit in the dates.
      WHERE ((LOWER(ur.RName) = 'sales_person' AND u.discontinue = 0) OR l.Id IS NOT NULL OR v.Id IS NOT NULL) ${userScope}
      GROUP BY u.id, u.name
      ORDER BY Bookings DESC, LeadsHandled DESC, u.name
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 6. Team Leader Performance Report (admin + marketing_head only)
router.get("/team-leader-performance", requireAnyPageRight(["sa-reports", "sa-lead-distribution"], "view"), async (req, res) => {
  // Only admins and marketing_head see all TLs; TL sees only themselves; SP sees nothing here.
  if (!isSaAdmin(req) && !isSaTeamLead(req)) return res.json([]);
  try {
    const pool = getPool();
    const filter = dateRangeFilter(req, "l.CreatedAt");
    const whereClause = filter ? filter.replace("WHERE ", "AND ") : "";

    const r2 = pool.request();
    let userScope = "";
    if (!isSaAdmin(req)) {
      const uid = actorId(req);
      if (!uid) return res.json([]);
      r2.input("ActorUserId", sql.Int, uid);
      userScope = "AND u.id = @ActorUserId";
    }

    const r = await r2.query(`
      SELECT u.id AS UserId, u.name AS TeamLeadName,
        COUNT(DISTINCT l.Id) AS LeadsReceived,
        SUM(CASE WHEN l.AssignedSalespersonId IS NOT NULL THEN 1 ELSE 0 END) AS LeadsDistributed,
        SUM(CASE WHEN l.AssignedSalespersonId IS NULL THEN 1 ELSE 0 END) AS PendingDistribution,
        SUM(CASE WHEN l.CrmBookingId IS NOT NULL THEN 1 ELSE 0 END) AS TeamBookings
      FROM dbo.Users u
      INNER JOIN dbo.SaLead l ON l.AssignedTeamLeadId = u.id AND l.IsActive = 1 ${whereClause}
      WHERE 1=1 ${userScope}
      GROUP BY u.id, u.name
      ORDER BY TeamBookings DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 7. Executive Performance Report (site-visit executives)
router.get("/executive-performance", requireAnyPageRight(["sa-reports", "sa-site-visits"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const filter = dateRangeFilter(req, "v.PreferredDate");
    const extra = filter ? filter.replace("WHERE ", "AND ") : "";
    const scopeReq = pool.request();
    const scope = applyReportScope(scopeReq, req, "v.ExecutiveId");
    const r = await scopeReq.query(`
      SELECT u.id AS UserId, u.name AS ExecutiveName,
        COUNT(v.Id) AS VisitsAssigned,
        SUM(CASE WHEN v.Status = 'Completed' THEN 1 ELSE 0 END) AS VisitsCompleted,
        SUM(CASE WHEN v.Status = 'NoShow' THEN 1 ELSE 0 END) AS VisitsNoShow,
        SUM(CASE WHEN v.Status = 'Cancelled' THEN 1 ELSE 0 END) AS VisitsCancelled
      FROM dbo.Users u
      INNER JOIN dbo.SaSiteVisit v ON v.ExecutiveId = u.id
      INNER JOIN dbo.SaLead l ON l.Id = v.LeadId
      WHERE v.IsActive = 1 AND ${scope} ${extra}
      GROUP BY u.id, u.name
      ORDER BY VisitsCompleted DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 8. Inquiry Status Report
router.get("/inquiry-status", requireAnyPageRight(["sa-reports", "sa-inquiry"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const filter = dateRangeFilter(req, "l.CreatedAt");
    const extra = filter ? filter.replace("WHERE ", "AND ") : "";
    const scopeReq = pool.request();
    const scopeClause = applyLeadScope(scopeReq, req, "l");
    const r = await scopeReq.query(`
      SELECT l.Status, COUNT(*) AS Cnt
      FROM dbo.SaLead l
      WHERE l.IsActive = 1 AND ${scopeClause} ${extra}
      GROUP BY l.Status
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: "Internal server error" }); }
});

// 9. Site Visit Report
router.get("/site-visit", requireAnyPageRight(["sa-reports", "sa-site-visits"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const filter = dateRangeFilter(req, "v.PreferredDate");
    const extra = filter ? filter.replace("WHERE ", "AND ") : "";
    const scopeReq = pool.request();
    const scopeClause = applyWorkScope(scopeReq, req, "v.ExecutiveId");
    const r = await scopeReq.query(`
      SELECT v.Id, l.CustomerName, l.Mobile, v.ProjectName, ex.name AS ExecutiveName, v.PreferredDate, v.Status
      FROM dbo.SaSiteVisit v
      JOIN dbo.SaLead l ON v.LeadId = l.Id
      LEFT JOIN dbo.Users ex ON v.ExecutiveId = ex.id
      WHERE v.IsActive = 1 AND ${scopeClause} ${extra}
      ORDER BY v.PreferredDate DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: "Internal server error" }); }
});

// 10. Booking Conversion Report
router.get("/booking-conversion", requireAnyPageRight(["sa-reports", "sa-leads"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const filter = dateRangeFilter(req, "l.CreatedAt");
    const extra = filter ? filter.replace("WHERE ", "AND ") : "";
    const scopeReq = pool.request();
    const scope = applyReportScope(scopeReq, req);
    const r = await scopeReq.query(`
      SELECT c.Name AS CampaignName, c.CampaignCode,
        COUNT(l.Id) AS TotalLeads,
        -- Went on a visit: a visit was completed, or the lead has reached Visited or beyond.
        SUM(CASE WHEN visit.Done = 1 OR l.Status IN ('Visited', '${SA_LEAD_CONVERTED}', '${SA_LEAD_BOOKED}') THEN 1 ELSE 0 END) AS Visited,
        SUM(CASE WHEN l.CrmBookingId IS NOT NULL THEN 1 ELSE 0 END) AS Booked,
        CASE WHEN COUNT(l.Id) > 0
          THEN CAST(SUM(CASE WHEN l.CrmBookingId IS NOT NULL THEN 1 ELSE 0 END) AS FLOAT) / COUNT(l.Id) * 100
          ELSE 0 END AS ConversionPct
      FROM dbo.SaCampaign c
      LEFT JOIN dbo.SaLead l ON l.CampaignId = c.Id AND l.IsActive = 1 AND ${scope} ${extra}
      OUTER APPLY (SELECT TOP 1 1 AS Done FROM dbo.SaSiteVisit v WHERE v.LeadId = l.Id AND v.IsActive = 1 AND v.Status = 'Completed') visit
      GROUP BY c.Name, c.CampaignCode
      ORDER BY ConversionPct DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Why leads were lost, by the day each was last marked Lost. After a visit: they had seen the project first.
router.get("/lost-reasons", requireAnyPageRight(["sa-reports", "sa-leads"], "view"), async (req, res) => {
  try {
    const filter = dateRangeFilter(req, "lost.LostAt");
    const r = getPool().request();
    const scope = applyReportScope(r, req);
    const rows = await r.query(`
      SELECT ISNULL(l.LostReason, 'No reason saved') AS Reason, COUNT(*) AS LostLeads,
        SUM(ISNULL(visit.Done, 0)) AS LostAfterVisit,
        SUM(CASE WHEN l.ContactAgainOn IS NOT NULL THEN 1 ELSE 0 END) AS ToContactAgainCount
      FROM dbo.SaLead l
      CROSS APPLY (SELECT ISNULL((SELECT MAX(x.ChangedAt) FROM dbo.SaLeadAudit x WHERE x.LeadId = l.Id AND x.Field = 'Status' AND x.NewValue = 'Lost'), ISNULL(l.UpdatedAt, l.CreatedAt)) AS LostAt) lost
      OUTER APPLY (SELECT TOP 1 1 AS Done FROM dbo.SaSiteVisit v WHERE v.LeadId = l.Id AND v.IsActive = 1 AND v.Status = 'Completed') visit
      WHERE l.IsActive = 1 AND l.Status = 'Lost' AND ${scope} ${filter.replace("WHERE", "AND")}
      GROUP BY ISNULL(l.LostReason, 'No reason saved')
      ORDER BY LostLeads DESC, Reason`);
    res.json(rows.recordset);
  } catch (err) { res.status(500).json({ error: "Couldn't load the report." }); }
});

// Units customers were shown, and what they thought. Booked: by one of those customers.
router.get("/units-shown", requireAnyPageRight(["sa-reports", "sa-leads"], "view"), async (req, res) => {
  try {
    const filter = dateRangeFilter(req, "ISNULL(s.ShownOn, CAST(s.CreatedAt AS DATE))");
    const r = getPool().request();
    const scope = applyReportScope(r, req);
    const rows = await r.query(`
      SELECT u.UnitName, blk.BlockName, pr.name AS ProjectName, COUNT(*) AS ShownCount,
        SUM(CASE WHEN s.Reaction = 'Liked' THEN 1 ELSE 0 END) AS LikedCount,
        SUM(CASE WHEN s.Reaction = 'NotLiked' THEN 1 ELSE 0 END) AS NotLikedCount,
        MAX(CASE WHEN bk.UnitId = u.Id THEN 1 ELSE 0 END) AS Booked,
        MIN(s.OfferedPrice) AS LowestOffered, MAX(s.OfferedPrice) AS HighestOffered
      FROM dbo.SaLeadUnit s
      JOIN dbo.SaLead l ON l.Id = s.LeadId AND l.IsActive = 1
      JOIN dbo.UnitMaster u ON u.Id = s.UnitId
      LEFT JOIN dbo.BlockMaster blk ON blk.Id = u.BlockId LEFT JOIN dbo.enterprise pr ON pr.id = u.ProjectId
      LEFT JOIN dbo.CrmBooking bk ON bk.Id = l.CrmBookingId
      WHERE s.IsActive = 1 AND ${scope} ${filter.replace("WHERE", "AND")}
      GROUP BY u.Id, u.UnitName, blk.BlockName, pr.name
      ORDER BY LikedCount DESC, ShownCount DESC, u.UnitName`);
    res.json(rows.recordset);
  } catch (err) { res.status(500).json({ error: "Couldn't load the report." }); }
});

// 11. Marketing ROI Report
router.get("/marketing-roi", requireAnyPageRight(["sa-reports", "sa-campaigns"], "view"), spendReport, async (req, res) => {
  try {
    const pool = getPool();
    const r = await pool.request().query(`
      WITH campaign_spend AS (${CAMPAIGN_SPEND_SQL}),
      campaign_leads AS (
        SELECT
          l.CampaignId,
          COUNT(*) AS TotalLeads,
          SUM(CASE WHEN l.CrmBookingId IS NOT NULL THEN 1 ELSE 0 END) AS Bookings,
          SUM(COALESCE(fb.TotalValue, fb.BookingAmount, 0)) AS RevenueGenerated
        FROM dbo.SaLead l
        LEFT JOIN dbo.CrmBooking fb
          ON fb.Id = l.CrmBookingId
         AND ISNULL(fb.IsActive, 1) = 1
        WHERE l.IsActive = 1
        GROUP BY l.CampaignId
      )
      SELECT c.Name AS CampaignName, c.CampaignCode, c.Budget,
        ISNULL(s.CostSpent, 0) AS TotalSpent,
        ISNULL(l.TotalLeads, 0) AS TotalLeads,
        ISNULL(l.Bookings, 0) AS Bookings,
        ISNULL(l.RevenueGenerated, 0) AS RevenueGenerated,
        CASE WHEN ISNULL(s.CostSpent, 0) > 0
          THEN (ISNULL(l.RevenueGenerated, 0) - ISNULL(s.CostSpent, 0)) / ISNULL(s.CostSpent, 0) * 100
          ELSE 0 END AS RoiPercent
      FROM dbo.SaCampaign c
      LEFT JOIN campaign_spend s ON s.CampaignId = c.Id
      LEFT JOIN campaign_leads l ON l.CampaignId = c.Id
      ORDER BY RoiPercent DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;