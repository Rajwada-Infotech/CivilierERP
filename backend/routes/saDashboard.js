const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { parseId } = require("../middleware/validateRequest");
const { applyLeadScope, applyWorkScope, myLeadSql, actorId, isSaAdmin, isSaAdminUser, isSuperAdminOnly, isSaTeamLead, isSalesPerson, ownFiguresOnly } = require("../services/saAccess");
const { DEAD_BOOKING_SQL } = require("../constants/crmStatuses");
const { campaignFigures } = require("./saCampaigns");
const { monthTargets, readLimits, thisMonth } = require("./saTeams");
const { INDIA_TODAY_SQL, INDIA_MONTH_SQL, dayStartSql, indiaAtSql, indiaDaySql, utcAtSql, CAMPAIGN_SPEND_SQL, CLOSED_LEAD_SQL, GOING_COLD_SQL, LEAD_RESULT_SQL, NOT_CALLED_SQL, SA_LIMITS, STAGE_SINCE_SQL, STUCK_SQL, followupActivitySql, LATEST_FOLLOWUP_SQL, openVisitSql, overdueTaskSql, TALKED_SQL, undatedLeadSql } = require("../constants/saStatuses");
router.use(authMiddleware);

// GET /marketing — the Home screen's two Sales Automation tiles.
router.get("/marketing", requirePageRight("sa-campaigns", "view"), async (req, res) => {
  try {
    const r = await getPool().request().query(`
      WITH spend AS (${CAMPAIGN_SPEND_SQL}), r AS (${LEAD_RESULT_SQL})
      SELECT ISNULL((SELECT SUM(CostSpent) FROM spend), 0) AS marketingSpend, ISNULL((SELECT SUM(Booked) FROM r), 0) AS bookingsGenerated`);
    res.json(r.recordset[0]);
  } catch (err) {
    console.error("[sa-dashboard/marketing] error:", err.message);
    res.status(500).json({ error: "Couldn't load the marketing figures." });
  }
});

// The dashboard counts its months and days in India, whatever time zone the server runs in.
const TREND_MONTHS = 12;
const isoDate = (d) => d.toISOString().slice(0, 10);
const sumOf = (list, key) => list.reduce((n, x) => n + Number(x[key] || 0), 0);

/** The dates the dashboard compares: this month so far, the same days of last month, the days Setup says to look back, the last months. */
function dashboardDates(month = thisMonth(), today = isoDate(new Date(Date.now() + 330 * 60000)), backDays = SA_LIMITS.dashboardDays.value) {
  const [y, m, d] = today.split("-").map(Number);
  const monthDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lastDays = new Date(Date.UTC(y, m - 1, 0)).getUTCDate();
  return {
    today, day: d, monthDays, monthStart: `${month}-01`,
    lastStart: isoDate(new Date(Date.UTC(y, m - 2, 1))),
    // On the month's last day the whole of last month is compared, however many days it had.
    lastEnd: isoDate(new Date(Date.UTC(y, m - 2, d === monthDays ? lastDays : Math.min(d, lastDays)))),
    backStart: isoDate(new Date(Date.UTC(y, m - 1, d - backDays + 1))),
    trendStart: isoDate(new Date(Date.UTC(y, m - TREND_MONTHS, 1))),
  };
}

/** This month's targets and people as the signed-in person may see them: everyone's, a team lead's own team, or their own. */
function targetsFor(req, data) {
  const me = actorId(req);
  const total = (list) => Object.fromEntries(["Bookings", "Value"].map((k) => [k, list.some((x) => x?.[k] != null) ? sumOf(list.filter(Boolean), k) : null]));
  if (isSaAdmin(req)) return { target: total([...data.teams.map((t) => t.Target), ...data.noTeam.map((p) => p.Target)]), teams: data.teams, noTeam: data.noTeam };
  if (isSaTeamLead(req)) {
    const teams = data.teams.filter((t) => t.TeamLeadUserId === me);
    return { target: total(teams.map((t) => t.Target)), teams, noTeam: [] };
  }
  const own = [...data.teams.flatMap((t) => t.members), ...data.noTeam].find((p) => p.Id === me);
  return { target: total([own?.Target]), teams: null, noTeam: [] };
}

// GET /overview — everything on the dashboard but what is waiting and the campaigns: this month against its target and
// last month, how far the last 90 days' leads got, open leads by stage, the team, 12 months, and why leads were lost.
router.get("/overview", requirePageRight("sa-leads", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const limits = await readLimits(pool);
    const dates = dashboardDates(undefined, undefined, limits.dashboardDays);
    // Every request needs its own inputs. `givenTo`: the column naming who a visit was given to, so it counts for them too.
    const q = (text, givenTo) => {
      const r = pool.request();
      for (const k of ["monthStart", "lastStart", "lastEnd", "backStart", "trendStart"]) r.input(k, sql.Date, dates[k]);
      return r.query(text(givenTo ? applyWorkScope(r, req, givenTo) : applyLeadScope(r, req, "l"))).then((x) => x.recordset);
    };
    // The leads this person may see, with how far each got.
    const results = (scope) => `r AS (SELECT x.* FROM (${LEAD_RESULT_SQL}) x WHERE EXISTS (SELECT 1 FROM dbo.SaLead l WHERE l.Id = x.Id AND ${scope}))`;
    const count = (cond, as, value = 1) => `ISNULL(SUM(CASE WHEN ${cond} THEN ${value} ELSE 0 END), 0) AS ${as}`;
    const cameInLast = `CreatedAt >= ${dayStartSql("@lastStart")} AND CreatedAt < ${dayStartSql("DATEADD(DAY, 1, @lastEnd)")}`;
    const inLast = (col) => `${col} >= @lastStart AND ${col} < DATEADD(DAY, 1, @lastEnd)`;
    const manager = isSaAdmin(req) || isSaTeamLead(req);

    const [[sums], [visits], stages, interest, trend, booked, lost, targets, work, byPerson] = await Promise.all([
      q((scope) => `WITH ${results(scope)}
        SELECT ${count(`CreatedAt >= ${dayStartSql("@monthStart")}`, "NewLeads")}, ${count(cameInLast, "LastLeads")},
          ${count("Booked = 1 AND BookingDate >= @monthStart", "Booked")}, ${count(`Booked = 1 AND ${inLast("BookingDate")}`, "LastBooked")},
          ${count("Booked = 1 AND BookingDate >= @monthStart", "BookingValue", "BookingValue")}, ${count(`Booked = 1 AND ${inLast("BookingDate")}`, "LastValue", "BookingValue")},
          ${count("Booked = 1 AND BookingDate >= @monthStart", "Received", "Received")},
          ${count(`CreatedAt >= ${dayStartSql("@backStart")}`, "Leads")}, ${["Reached", "Visited", "Booked"].map((k) => count(`CreatedAt >= ${dayStartSql("@backStart")} AND ${k} = 1`, `F_${k}`)).join(", ")}
        FROM r`),
      q((scope) => `SELECT ${count("v.PreferredDate >= @monthStart", "Visits")}, ${count(inLast("v.PreferredDate"), "LastVisits")}
        FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId
        WHERE v.IsActive = 1 AND l.IsActive = 1 AND v.Status = 'Completed' AND v.PreferredDate <= ${INDIA_TODAY_SQL} AND ${scope}`, "v.ExecutiveId"),
      q((scope) => `SELECT l.Status, COUNT(*) AS Leads, ${count("flag.Stuck = 1", "Stuck")}
        FROM dbo.SaLead l ${STAGE_SINCE_SQL} OUTER APPLY (SELECT CASE WHEN ${STUCK_SQL} THEN 1 END AS Stuck) flag WHERE l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND ${scope} GROUP BY l.Status`),
      q((scope) => `SELECT l.Classification, COUNT(*) AS Leads FROM dbo.SaLead l
        WHERE l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND ${scope} GROUP BY l.Classification`),
      q((scope) => `SELECT CONVERT(CHAR(7), ${indiaAtSql("l.CreatedAt")}, 126) AS Month, COUNT(*) AS Leads FROM dbo.SaLead l
        WHERE l.IsActive = 1 AND l.CreatedAt >= ${dayStartSql("@trendStart")} AND ${scope} GROUP BY CONVERT(CHAR(7), ${indiaAtSql("l.CreatedAt")}, 126)`),
      q((scope) => `WITH ${results(scope)}
        SELECT CONVERT(CHAR(7), BookingDate, 126) AS Month, COUNT(*) AS Booked FROM r
        WHERE Booked = 1 AND BookingDate >= @trendStart GROUP BY CONVERT(CHAR(7), BookingDate, 126)`),
      q((scope) => `SELECT l.LostReason AS Reason, COUNT(*) AS Leads FROM dbo.SaLead l ${STAGE_SINCE_SQL}
        WHERE l.IsActive = 1 AND l.Status = 'Lost' AND stage.Since >= ${dayStartSql("@backStart")} AND ${scope} GROUP BY l.LostReason ORDER BY COUNT(*) DESC`),
      monthTargets(pool, thisMonth()),
      // Leads by the salesperson and team lead they are with, as the bookings against a target are counted.
      manager ? q((scope) => `SELECT l.AssignedSalespersonId AS UserId, l.AssignedTeamLeadId AS LeadId, ${count(`l.CreatedAt >= ${dayStartSql("@monthStart")}`, "NewLeads")},
          ${count(`l.Status NOT IN ${CLOSED_LEAD_SQL} AND last.NextFollowupDate < ${INDIA_TODAY_SQL}`, "Overdue")}
        FROM dbo.SaLead l ${LATEST_FOLLOWUP_SQL} WHERE l.IsActive = 1 AND ${scope} GROUP BY l.AssignedSalespersonId, l.AssignedTeamLeadId`) : [],
      manager ? q(() => `SELECT x.UserId, SUM(x.Calls) AS Calls, SUM(x.Visits) AS Visits FROM (
          SELECT a.CreatedBy AS UserId, COUNT(*) AS Calls, 0 AS Visits FROM dbo.SaLeadActivity a WHERE a.ActivityType = 'Call' AND a.CreatedAt >= ${dayStartSql("@monthStart")} GROUP BY a.CreatedBy
          UNION ALL
          SELECT ISNULL(v.ExecutiveId, l.AssignedSalespersonId), 0, COUNT(*) FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId
          WHERE v.IsActive = 1 AND l.IsActive = 1 AND v.Status = 'Completed' AND v.PreferredDate >= @monthStart AND v.PreferredDate <= ${INDIA_TODAY_SQL}
          GROUP BY ISNULL(v.ExecutiveId, l.AssignedSalespersonId)) x GROUP BY x.UserId`) : [],
    ]);

    const { target, teams, noTeam } = targetsFor(req, targets);
    const row = (x, leads, ids) => {
      const mine = work.filter(leads);
      const did = byPerson.filter((p) => ids.includes(p.UserId));
      return { Target: x.Target?.Bookings ?? null, Booked: x.Booked, Value: x.BookedValue, NewLeads: sumOf(mine, "NewLeads"), Overdue: sumOf(mine, "Overdue"), Calls: sumOf(did, "Calls"), Visits: sumOf(did, "Visits") };
    };
    const person = (p) => ({ Id: p.Id, Name: p.Name || p.Email, ...row(p, (w) => w.UserId === p.Id, [p.Id]) });
    const { NewLeads, LastLeads, Booked, LastBooked, BookingValue, LastValue, Received, Leads, F_Reached, F_Visited, F_Booked } = sums;
    res.json({
      dates, backDays: limits.dashboardDays, stuckDays: limits.stuckDays, target,
      month: { Booked, LastBooked, BookingValue, LastValue, Received, NewLeads, LastLeads, ...visits },
      results: { Leads, Reached: F_Reached, Visited: F_Visited, Booked: F_Booked },
      stages: Object.fromEntries(stages.map(({ Status, ...s }) => [Status, s])),
      interest: Object.fromEntries(interest.map((i) => [i.Classification || "none", i.Leads])),
      trend: Array.from({ length: TREND_MONTHS }, (_, i) => {
        const [y, m] = dates.trendStart.split("-").map(Number);
        const Month = isoDate(new Date(Date.UTC(y, m - 1 + i, 1))).slice(0, 7);
        return { Month, Leads: trend.find((t) => t.Month === Month)?.Leads ?? 0, Booked: booked.find((t) => t.Month === Month)?.Booked ?? 0 };
      }),
      lost: lost.map((l) => ({ Reason: l.Reason || null, Leads: l.Leads })),
      // A team's calls and visits include its team lead's own.
      team: teams && {
        teams: teams.map((t) => ({ Id: t.Id, Name: t.Name, LeadId: t.TeamLeadUserId, ...row(t, (w) => w.LeadId === t.TeamLeadUserId, [t.TeamLeadUserId, ...t.members.map((p) => p.Id)]), people: t.members.map(person) })),
        noTeam: noTeam.map(person),
      },
    });
  } catch (err) {
    console.error("[sa-dashboard/overview] error:", err.message);
    res.status(500).json({ error: "Couldn't load the dashboard." });
  }
});

// GET /campaigns — this month's spend, and the running campaigns whose advice asks for something, the most urgent first.
// The figures are the Campaigns page's own for "This month". Salespeople and team leads see no campaign money.
const ADVICE_ORDER = ["review", "audience", "more"];
router.get("/campaigns", requireAnyPageRight(["sa-campaigns", "sa-ads"], "view"), async (req, res) => {
  try {
    if (ownFiguresOnly(req)) return res.json(null);
    const { monthStart, today } = dashboardDates();
    const all = await campaignFigures(getPool(), { from: monthStart, to: today });
    const advice = all.filter((c) => ADVICE_ORDER.includes(c.Advice)).sort((a, b) => ADVICE_ORDER.indexOf(a.Advice) - ADVICE_ORDER.indexOf(b.Advice) || b.Spent - a.Spent);
    const month = all.map((c) => c.Period);
    res.json({
      Running: all.filter((c) => c.Status === "Active").length, Spent: sumOf(month, "Spent"), Leads: sumOf(month, "Leads"), Booked: sumOf(month, "Booked"),
      Undated: all.filter((c) => c.UndatedSpend).length,
      advice: advice.slice(0, 3).map(({ Id, Name, Advice, AdviceWhy }) => ({ Id, Name, Advice, AdviceWhy })), more: Math.max(0, advice.length - 3),
    });
  } catch (err) {
    console.error("[sa-dashboard/campaigns] error:", err.message);
    res.status(500).json({ error: "Couldn't load the campaigns." });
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

    const [toDistribute, notCalled, goingCold, followupsOverdue, visitsToday, tasksOverdue, transfersPending, limits] = await Promise.all([
      // New, or with a team lead but no salesperson yet.
      count((scope) => `SELECT COUNT(*) AS Cnt FROM dbo.SaLead l WHERE l.IsActive = 1 AND ${scope}
        AND (l.Status = 'New' OR (l.Status = 'Assigned' AND l.AssignedSalespersonId IS NULL))`),
      count((scope) => `SELECT COUNT(*) AS Cnt FROM dbo.SaLead l WHERE l.IsActive = 1 AND ${scope} AND ${NOT_CALLED_SQL}`),
      count((scope) => `SELECT COUNT(*) AS Cnt FROM dbo.SaLead l ${LATEST_FOLLOWUP_SQL}
        WHERE l.IsActive = 1 AND ${scope} AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND ${GOING_COLD_SQL}`),
      // The lead's latest activity set a follow-up date that has passed —
      // older activities are superseded by newer ones, so only the latest counts.
      count((scope) => `SELECT COUNT(*) AS Cnt FROM dbo.SaLead l
        CROSS APPLY (SELECT TOP 1 a.NextFollowupDate FROM dbo.SaLeadActivity a WHERE a.LeadId = l.Id AND ${followupActivitySql("a.")} ORDER BY a.CreatedAt DESC) last
        WHERE l.IsActive = 1 AND ${scope} AND l.Status NOT IN ${CLOSED_LEAD_SQL}
          AND last.NextFollowupDate < ${INDIA_TODAY_SQL}`),
      count((scope) => `SELECT COUNT(*) AS Cnt FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId
        WHERE v.IsActive = 1 AND ${scope} AND v.PreferredDate = ${INDIA_TODAY_SQL}
          AND ${openVisitSql("v.")}`, "v.ExecutiveId"),
      count((scope) => `SELECT COUNT(*) AS Cnt FROM dbo.SaLeadTask t JOIN dbo.SaLead l ON l.Id = t.LeadId
        WHERE l.IsActive = 1 AND ${scope} AND ${overdueTaskSql()}`, "t.AssignedTo"),
      // Approvals are SA-admin work and have no lead scope — null hides them for everyone else.
      admin ? pool.request().query(`SELECT COUNT(*) AS Cnt FROM dbo.SaLeadTransferRequest WHERE Status = 'Pending'`).then((r) => r.recordset[0].Cnt) : null,
      readLimits(pool),
    ]);

    res.json({ toDistribute, notCalled, goingCold, followupsOverdue, visitsToday, tasksOverdue, transfersPending, notCalledDays: limits.notCalledDays, coldDays: limits.coldDays });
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
const TODAY = INDIA_TODAY_SQL;
const MONTH = INDIA_MONTH_SQL;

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
        l.BudgetMin, l.BudgetMax, l.PropertyType, l.BhkPreference, l.PreferredLocation, ${utcAtSql("l.CreatedAt")} AS CreatedAt,
        c.Name AS CampaignName, p.Name AS PlatformName, l.SourceType,
        last.NextFollowupDate, said.Summary AS Said, said.Outcome AS SaidOutcome, ${utcAtSql("said.CreatedAt")} AS SaidAt,
        CASE WHEN ${GOING_COLD_SQL} THEN 1 ELSE 0 END AS GoingCold
      FROM dbo.SaLead l
      LEFT JOIN dbo.SaCampaign c ON c.Id = l.CampaignId
      LEFT JOIN dbo.SaSocialMediaPlatform p ON p.Id = l.PlatformId
      ${LATEST_FOLLOWUP_SQL}
      WHERE l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND ${mine}
        AND (last.NextFollowupDate < DATEADD(DAY, 7, ${TODAY}) OR ${undatedLeadSql("l.", "last.")} OR ${GOING_COLD_SQL})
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
        (SELECT COUNT(*) FROM dbo.SaLeadActivity a WHERE a.CreatedBy = @MeUserId AND a.ActivityType = 'Call' AND a.CreatedAt >= ${dayStartSql(TODAY)}) AS Calls,
        (SELECT COUNT(DISTINCT a.LeadId) FROM dbo.SaLeadActivity a WHERE a.CreatedBy = @MeUserId AND a.${TALKED_SQL} AND a.CreatedAt >= ${dayStartSql(TODAY)}) AS LeadsContacted,
        (SELECT COUNT(*) FROM dbo.SaLeadActivity a WHERE a.CreatedBy = @MeUserId AND a.ActivityType IN ('SMS', 'Email', 'WhatsApp') AND a.CreatedAt >= ${dayStartSql(TODAY)}) AS Messages,
        (SELECT COUNT(*) FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId WHERE v.IsActive = 1 AND v.Status = 'Completed' AND v.UpdatedAt >= ${dayStartSql(TODAY)}
           AND (v.ExecutiveId = @MeUserId OR (v.ExecutiveId IS NULL AND ${mine}))) AS Visits,
        (SELECT COUNT(*) FROM dbo.SaLeadTask t WHERE t.AssignedTo = @MeUserId AND t.Status = 'Done' AND t.CompletedAt >= ${dayStartSql(TODAY)}) AS Tasks`),
    q((mine) => `
      SELECT
        (SELECT COUNT(*) FROM dbo.SaLeadActivity a WHERE a.CreatedBy = @MeUserId AND a.ActivityType = 'Call' AND a.CreatedAt >= ${dayStartSql(MONTH)}) AS Calls,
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
        ${utcAtSql("l.CreatedAt")} AS CreatedAt, c.Name AS CampaignName, p.Name AS PlatformName, l.SourceType, COUNT(*) OVER () AS Total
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
          SUM(ISNULL(flag.Cold, 0)) AS GoingCold,
          COUNT(*) AS OpenLeads
        FROM dbo.SaLead l ${LATEST_FOLLOWUP_SQL} OUTER APPLY (SELECT CASE WHEN ${GOING_COLD_SQL} THEN 1 END AS Cold) flag
        WHERE l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND l.AssignedSalespersonId IS NOT NULL
        GROUP BY l.AssignedSalespersonId
      )
      SELECT u.id AS Id, u.name AS Name, u.email AS Email, m.TeamLeadUserId AS LeadId, ISNULL(w.LongestOverdue, 0) AS LongestOverdue,
        ISNULL(w.Overdue, 0) AS Overdue, ISNULL(w.DueToday, 0) AS DueToday, ISNULL(w.NotCalled, 0) AS NotCalled,
        ISNULL(w.GoingCold, 0) AS GoingCold, ISNULL(w.OpenLeads, 0) AS OpenLeads,
        (SELECT COUNT(*) FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId WHERE l.IsActive = 1 AND ${openVisitSql("v.")} AND v.PreferredDate = ${TODAY}
          AND (v.ExecutiveId = u.id OR (v.ExecutiveId IS NULL AND l.AssignedSalespersonId = u.id))) AS VisitsToday,
        (SELECT COUNT(*) FROM dbo.SaLeadActivity a WHERE a.CreatedBy = u.id AND a.ActivityType = 'Call' AND a.CreatedAt >= ${dayStartSql(TODAY)}) AS CallsDone,
        (SELECT COUNT(*) FROM dbo.SaSiteVisit v WHERE v.ExecutiveId = u.id AND v.IsActive = 1 AND v.Status = 'Completed' AND v.UpdatedAt >= ${dayStartSql(TODAY)}) AS VisitsDone,
        (SELECT COUNT(*) FROM dbo.SaLeadTask t WHERE t.AssignedTo = u.id AND t.Status = 'Done' AND t.CompletedAt >= ${dayStartSql(TODAY)}) AS TasksDone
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
      OUTER APPLY (SELECT COUNT(*) AS Waiting, ${utcAtSql("MIN(l.CreatedAt)")} AS OldestWaiting FROM dbo.SaLead l
        WHERE l.IsActive = 1 AND l.Status = 'Assigned' AND l.AssignedTeamLeadId = u.id AND l.AssignedSalespersonId IS NULL) w
      WHERE tm.Name IS NOT NULL OR (r.RName = 'sales_team_lead' AND u.discontinue = 0)
      ORDER BY u.name, u.email`) : [],
    // Approvals and campaign spend are SA-admin work, as on the dashboard.
    head ? q(`
      SELECT 'transfers' AS Kind, COUNT(*) AS Cnt, ${utcAtSql("MIN(CreatedAt)")} AS Oldest, CAST(NULL AS DECIMAL(18, 2)) AS Amount FROM dbo.SaLeadTransferRequest WHERE Status = 'Pending'`) : [],
    head ? q(`
      WITH spend AS (${CAMPAIGN_SPEND_SQL})
      SELECT TOP 8 c.Id, c.Name, p.Name AS PlatformName, s.CostSpent, x.Leads, x.LeadsToday,
        CASE WHEN x.Leads > 0 THEN s.CostSpent / x.Leads END AS CostPerLead
      FROM dbo.SaCampaign c
      LEFT JOIN dbo.SaSocialMediaPlatform p ON p.Id = c.PlatformId
      LEFT JOIN spend s ON s.CampaignId = c.Id
      OUTER APPLY (SELECT COUNT(*) AS Leads, SUM(CASE WHEN ${indiaDaySql("l.CreatedAt")} = ${TODAY} THEN 1 ELSE 0 END) AS LeadsToday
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

module.exports = Object.assign(router, { dashboardDates, targetsFor });
