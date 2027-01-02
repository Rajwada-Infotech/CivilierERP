// Shared SA (Sales Automation) lead-status vocabulary. Single source of
// truth for saLeads.js's own transition enforcement and for anything else
// (e.g. saHandoff.js's convertLead) that needs to know which statuses a
// lead can move through or has qualified past — kept out of saLeads.js
// itself to avoid a circular require (saLeads.js requires saHandoff.js,
// which needs this too).

const { DEAD_BOOKING_SQL, bookingReceivedSql } = require("./crmStatuses");

// Allowed transitions per status. Mostly forward; a cancelled visit goes back to follow-up, and a Lost
// lead can be picked up again when the customer comes back.
const STATUS_TRANSITIONS = {
  New: ["New", "Assigned", "Contacted", "VisitScheduled", "Lost"],
  Assigned: ["Assigned", "Contacted", "VisitScheduled", "Lost"],
  Contacted: ["Contacted", "FollowUp", "VisitScheduled", "Lost"],
  FollowUp: ["FollowUp", "VisitScheduled", "Lost"],
  VisitScheduled: ["VisitScheduled", "Visited", "FollowUp", "Lost"],
  Visited: ["Visited", "FollowUp", "Lost"],
  // Back to Sales, while no live CRM application uses the lead (leadApplicationSql).
  Converted: ["Converted", "FollowUp", "Lost"],
  Booking: ["Booking"],
  Lost: ["Lost", "Contacted", "FollowUp"],
};

// The terminal "won" status. CRM writes this onto the SaLead when it creates
// the booking (crmApplications.js) — it must be SA's own value, not CRM's
// 'Booked', or the lead falls out of every SA view and transition rule.
const SA_LEAD_BOOKED = "Booking";

// In the CRM Leads pool (CrmLeads.tsx lists ?status=Converted). Set by
// convertLead, and again when a lead's CRM booking is cancelled or deleted.
const SA_LEAD_CONVERTED = "Converted";

// The statuses a lead must have reached before it's qualified enough for
// SA -> CRM handoff (used by saHandoff.js's convertLead).
const QUALIFIED_FOR_CONVERSION = ["Visited"];
// Ready for CRM: visited, or back in follow-up after a completed visit. `l` is dbo.SaLead. One rule for the handoff
// itself (saHandoff.js) and for where "Send to CRM" is offered (saLeads.js, ReadyForCrm).
const readyForCrmSql = (l = "l.") => `(${l}Status IN ('${QUALIFIED_FOR_CONVERSION.join("', '")}') OR (${l}Status = 'FollowUp'
  AND EXISTS (SELECT 1 FROM dbo.SaSiteVisit rv WHERE rv.LeadId = ${l}Id AND rv.IsActive = 1 AND rv.Status = 'Completed')))`;

// A CRM application that still uses its lead: `a` is dbo.CrmApplication, `l` dbo.SaLead. A cancelled, expired or deleted one
// leaves the lead free for a new application (index UX_CrmApplication_Lead_Live, migration 805, keeps the same rule).
// After a unit change the lead points at the new application, which carries no LeadId of its own.
const leadApplicationSql = (l = "l.") => `FROM dbo.CrmApplication a WHERE (a.LeadId = ${l}Id OR a.Id = ${l}CrmApplicationId)
          AND a.IsActive = 1 AND a.Status NOT IN (N'Cancelled', N'Expired')`;

// Statuses that may move forward to `to` (excluding `to` itself). Used by
// side-effect status changes (e.g. site visits) so they follow the same
// rules as a manual edit — never pulling a lead back or reviving a Lost one.
const statusesThatCanMoveTo = (to) =>
  Object.keys(STATUS_TRANSITIONS).filter((from) => from !== to && STATUS_TRANSITIONS[from].includes(to));

// The only status a lead may have to be distributed at a level: level 1
// (to a team lead) takes New leads, level 2 (to a salesperson) takes
// Assigned ones. Shared by manual and auto distribution so neither can
// pull a lead that has moved on back to Assigned.
const distributableStatus = (level) => (level === 1 ? "New" : "Assigned");

// Leads that are finished with in SA — handed to CRM or dropped. Everything
// else is "open" and still needs someone working it.
const CLOSED_LEAD_STATUSES = [SA_LEAD_BOOKED, SA_LEAD_CONVERTED, "Lost"];
const CLOSED_LEAD_SQL = `(${CLOSED_LEAD_STATUSES.map((s) => `'${s}'`).join(", ")})`;

// The lead activity that decides its follow-up is the latest one that set a date, or was a real conversation
// (a call, a meeting, a visit). A note or a message sent must not hide a follow-up that is due. `a` as above.
const followupActivitySql = (a = "") => `(${a}NextFollowupDate IS NOT NULL OR ${a}ActivityType IN ('Call', 'Meeting', 'SiteVisit'))`;

// A real conversation, as against a note or a message sent.
const TALKED_SQL = "ActivityType IN ('Call', 'Meeting', 'SiteVisit')";
// A lead's next follow-up date (last.NextFollowupDate) and what was last said (said.*). `l` is dbo.SaLead.
const LATEST_FOLLOWUP_SQL = `OUTER APPLY (
        SELECT TOP 1 a.NextFollowupDate FROM dbo.SaLeadActivity a
        WHERE a.LeadId = l.Id AND ${followupActivitySql("a.")} ORDER BY a.CreatedAt DESC) last
      OUTER APPLY (
        SELECT TOP 1 t.Summary, t.Outcome, t.CreatedAt FROM dbo.SaLeadActivity t
        WHERE t.LeadId = l.Id AND t.${TALKED_SQL} ORDER BY t.CreatedAt DESC) said`;

// Since when a lead is at its stage (stage.Since): the date noted when it changed, else the first thing that shows it was
// reached (older leads), else the day it came. `l` is dbo.SaLead.
const STAGE_SINCE_SQL = `OUTER APPLY (
        SELECT COALESCE(
          (SELECT MAX(x.ChangedAt) FROM dbo.SaLeadAudit x WHERE x.LeadId = l.Id AND x.Field = 'Status' AND x.NewValue = l.Status),
          CASE l.Status
            WHEN 'Assigned' THEN (SELECT MIN(d.DistributedAt) FROM dbo.SaLeadDistribution d WHERE d.LeadId = l.Id)
            WHEN 'Contacted' THEN (SELECT MIN(a.CreatedAt) FROM dbo.SaLeadActivity a WHERE a.LeadId = l.Id AND a.${TALKED_SQL})
            WHEN 'VisitScheduled' THEN (SELECT MIN(v.CreatedAt) FROM dbo.SaSiteVisit v WHERE v.LeadId = l.Id AND v.IsActive = 1)
            WHEN 'Visited' THEN (SELECT MIN(ISNULL(v.UpdatedAt, v.CreatedAt)) FROM dbo.SaSiteVisit v WHERE v.LeadId = l.Id AND v.IsActive = 1 AND v.Status = 'Completed') END,
          l.CreatedAt) AS Since) stage`;
// Why a lead was lost. The one list: the server checks it and sends it to the lead page.
const LOST_REASONS = ["Price too high", "Bought elsewhere", "Location", "Loan refused", "Budget too low", "Not reachable", "Wrong number", "Only browsing", "Plan postponed", "Other"];
// Lost for one of these, the lead counts as poor: the advertising reached the wrong person.
const POOR_LEAD_REASONS = ["Wrong number", "Budget too low", "Only browsing", "Not reachable"];

// The limits Sales Automation works with, changed in Setup (dbo.SaSetting); these values until then. The one list: Setup shows
// it as it is, with the group each belongs to. `note` says what a limit changes. Unit "time": an hour of the day in India (10 is
// 10 am, 24 the end of the day); `after` names the time it must be later than.
const SA_LIMITS = {
  minLeads: { group: "Campaign advice", label: "Leads needed before advice", unit: "leads", value: 20, min: 1, max: 10000, note: "A campaign with fewer leads says “Too early to judge”." },
  quietDays: { group: "Campaign advice", label: "Days without a lead", unit: "days", value: 7, min: 1, max: 365, note: "A running campaign with no lead for this long says “Review or stop”." },
  bookingDays: { group: "Campaign advice", label: "Days to wait for the first booking", unit: "days", value: 60, min: 1, max: 1000, note: "A campaign with leads but no booking after this long says “Review or stop”." },
  poorPercent: { group: "Campaign advice", label: "Poor leads", unit: "%", value: 40, min: 1, max: 100, note: `When this share of its leads is poor, a campaign says “Fix the audience”. Poor: lost for ${POOR_LEAD_REASONS.slice(0, -1).join(", ")} or ${POOR_LEAD_REASONS.at(-1)}.` },
  notCalledDays: { group: "Leads", label: "Never called", unit: "days", value: 1, min: 1, max: 60, note: "A lead with a salesperson for longer than this, and still no call, counts as never called." },
  coldDays: { group: "Leads", label: "Going cold", unit: "days", value: 7, min: 1, max: 365, note: "A lead nobody has spoken to for this long has gone quiet; a Hot or Warm one is going cold." },
  stuckDays: { group: "Leads", label: "Stuck in a stage", unit: "days", value: 14, min: 1, max: 365, note: "A lead longer than this in one stage counts as stuck." },
  partnerDays: { group: "Channel partners", label: "Gone quiet", unit: "days", value: 30, min: 1, max: 1000, note: "A partner who has sent no lead for this long has gone quiet." },
  visitReminderFrom: { group: "Site visit reminder", label: "Send from", unit: "time", value: 10, min: 0, max: 23, note: "The customer is reminded the day before the visit, from this time." },
  visitReminderUntil: { group: "Site visit reminder", label: "Send until", unit: "time", value: 20, min: 1, max: 24, after: "visitReminderFrom", note: "No reminder is sent after this time. A visit booked later than this for the next day gets none." },
  dashboardDays: { group: "Dashboard and reports", label: "Days the Dashboard looks back", unit: "days", value: 90, min: 7, max: 1000, note: "Used for “From lead to booking” and “Why leads were lost”." },
  callHours: { group: "Dashboard and reports", label: "Quick first call", unit: "hours", value: 1, min: 1, max: 72, note: "The first group of the First call report." },
  callDays: { group: "Dashboard and reports", label: "Late first call", unit: "days", value: 3, min: 1, max: 60, note: "A first call after this many days counts as later." },
};
/** A limit as SQL, so a query always works with what Setup says. A subquery: it can't stand inside SUM or GROUP BY. */
const limitSql = (key) => `CAST(ISNULL((SELECT Value FROM dbo.SaSetting WHERE SettingKey = '${key}'), ${SA_LIMITS[key].value}) AS INT)`;

// A lead's flags. Quiet: nobody has spoken to it for so many days. Going cold: that, and it is interested. Stuck: too long at
// one stage. Not called: with a salesperson too long without a call. For open leads; `said` and `stage` as above.
const QUIET_SQL = `ISNULL(said.CreatedAt, l.CreatedAt) < DATEADD(DAY, -${limitSql("coldDays")}, SYSDATETIME())`;
const GOING_COLD_SQL = `(l.Classification IN ('Hot', 'Warm') AND ${QUIET_SQL})`;
const STUCK_SQL = `stage.Since < DATEADD(DAY, -${limitSql("stuckDays")}, SYSDATETIME())`;
const NOT_CALLED_SQL = `(l.Status = 'Assigned' AND l.AssignedSalespersonId IS NOT NULL AND l.LastActivityAt IS NULL AND l.UpdatedAt < DATEADD(DAY, -${limitSql("notCalledDays")}, SYSDATETIME()))`;

// Call outcomes where nobody was spoken to.
const MISSED_CALLS_SQL = "('Not Answered', 'Busy', 'Switched Off')";

// What a customer thought of a unit they were shown (dbo.SaLeadUnit.Reaction).
const UNIT_REACTIONS = ["Liked", "Thinking", "NotLiked"];

// Notes a stage change that a page makes by itself, in the lead's history: put it before the UPDATE, in the same batch.
// `to` is the new status as SQL; reads @lid. `l` is dbo.SaLead.
const stageChangeSql = (to, by, where = "1=1") => `
      INSERT INTO dbo.SaLeadAudit (LeadId, Field, OldValue, NewValue, ChangedBy)
      SELECT l.Id, 'Status', l.Status, ${to}, ${by} FROM dbo.SaLead l WHERE l.Id = @lid AND l.Status <> ${to} AND ${where};`;

// Where a lead stands after someone was in touch: a first contact, or a Hot customer who moves on to follow-up. A note
// moves nothing. Saves how interested the customer is with it. Reads @lid, @type, @cl (interest, or null) and @cb.
const AFTER_CONTACT = `CASE
        WHEN @type = 'Note' THEN l.Status
        WHEN @cl = 'Hot' AND l.Status IN ('New', 'Assigned', 'Contacted') THEN 'FollowUp'
        WHEN l.Status IN ('New', 'Assigned') THEN 'Contacted'
        ELSE l.Status END`;
const AFTER_CONTACT_SQL = `
      INSERT INTO dbo.SaLeadAudit (LeadId, Field, OldValue, NewValue, ChangedBy)
      SELECT l.Id, 'Classification', l.Classification, @cl, @cb FROM dbo.SaLead l WHERE l.Id = @lid AND @cl IS NOT NULL AND ISNULL(l.Classification, '') <> @cl;
      ${stageChangeSql(AFTER_CONTACT, "@cb")}
      UPDATE l SET Classification = ISNULL(@cl, l.Classification), Status = ${AFTER_CONTACT}, LastActivityAt = SYSDATETIME(), UpdatedAt = SYSDATETIME()
      FROM dbo.SaLead l WHERE l.Id = @lid`;

// The next follow-up to save with a call: the date given, or tomorrow when nobody picked up.
const nextFollowupSql = (date, outcome) =>
  `ISNULL(${date}, CASE WHEN ${outcome} IN ${MISSED_CALLS_SQL} THEN DATEADD(DAY, 1, ${INDIA_TODAY_SQL}) END)`;

// A lead task's due time is kept as the clock time that was picked (3:00 pm is stored as 15:00), whatever time zone the
// server runs in. A date alone is kept as midnight.
const taskDueAt = (v) => (v ? new Date(/T/.test(v) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(v) ? `${v}Z` : v) : null);
// An open task whose day has passed in India: the same day rule as calls and visits. `t` is dbo.SaLeadTask.
const INDIA_TODAY_SQL = "CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE)";
// A moment saved with SYSDATETIME(), as UTC (which the pages show in India time) or as India's clock: right whether the
// database server's own clock is UTC, as live, or India's.
const utcAtSql = (column) => `DATEADD(MINUTE, -DATEPART(TZ, SYSDATETIMEOFFSET()), ${column})`;
const indiaAtSql = (column) => `DATEADD(MINUTE, 330 - DATEPART(TZ, SYSDATETIMEOFFSET()), ${column})`;
// The moment a day (a date, as SQL) starts in India, by the database server's own clock: what a saved moment is compared with.
const dayStartSql = (day) => `DATEADD(MINUTE, DATEPART(TZ, SYSDATETIMEOFFSET()) - 330, CAST(${day} AS DATETIME2(3)))`;
/** A saved moment in the days @from to @to, both counted; either may be null. */
const inDaysSql = (column) => `(@from IS NULL OR ${column} >= ${dayStartSql("@from")}) AND (@to IS NULL OR ${column} < ${dayStartSql("DATEADD(DAY, 1, @to)")})`;
/** The day a saved moment was in India. */
const indiaDaySql = (column) => `CAST(${indiaAtSql(column)} AS DATE)`;
const INDIA_MONTH_SQL = `DATEADD(DAY, 1 - DAY(${INDIA_TODAY_SQL}), ${INDIA_TODAY_SQL})`;
const openTaskSql = (t = "t.") => `${t}Status NOT IN ('Done', 'Cancelled')`;
const overdueTaskSql = (t = "t.") => `${t}DueDate < ${INDIA_TODAY_SQL} AND ${openTaskSql(t)}`;
// Monday of the week `today` is in: day 0 (1 January 1900) was a Monday.
const mondaySql = (today) => `DATEADD(DAY, -(DATEDIFF(DAY, 0, ${today}) % 7), ${today})`;

// A site visit's statuses, and those that finish it. NoShow: the customer didn't come. Called off: it never happened.
const VISIT_STATUSES = ["Scheduled", "Confirmed", "Rescheduled", "Completed", "Cancelled", "NoShow"];
const CLOSED_VISIT_STATUSES = ["Completed", "Cancelled", "NoShow"];
const CALLED_OFF_VISIT_STATUSES = ["Cancelled", "NoShow"];
// A site visit still to happen. `v` as above.
const openVisitSql = (v = "") => `${v}IsActive = 1 AND ${v}Status NOT IN (${CLOSED_VISIT_STATUSES.map((s) => `'${s}'`).join(", ")})`;

// An open lead nobody has set a next follow-up for (never contacted, or left without a date), so it can't go quiet
// unseen. Left out: New leads still waiting to be given out, the not interested, and those with a visit coming. `l` is
// dbo.SaLead, `last` the activity that decides the follow-up (above).
const undatedLeadSql = (l = "l.", last = "last.") => `(${last}NextFollowupDate IS NULL
          AND (${l}Status <> 'New' OR ${l}AssignedTeamLeadId IS NOT NULL OR ${l}AssignedSalespersonId IS NOT NULL)
          AND ISNULL(${l}Classification, '') <> 'NotInterested'
          AND NOT EXISTS (SELECT 1 FROM dbo.SaSiteVisit uv WHERE uv.LeadId = ${l}Id AND ${openVisitSql("uv.")} AND uv.PreferredDate >= ${INDIA_TODAY_SQL}))`;

// How far a lead got, each as a condition on `l` (dbo.SaLead). The one definition for the campaign list, the reports, the
// dashboard and the lead list those figures open. Reached: somebody spoke to the customer. Booked: a live CRM booking.
// Cancelled: it had one, which was cancelled, and has none now.
const LIVE_BOOKING_SQL = "bk.IsActive = 1 AND bk.Status NOT IN " + DEAD_BOOKING_SQL;
const HAS_BOOKING_SQL = `EXISTS (SELECT 1 FROM dbo.CrmBooking bk WHERE bk.Id = l.CrmBookingId AND ${LIVE_BOOKING_SQL})`;
const VISITED_SQL = `(l.Status IN ('Visited', '${SA_LEAD_CONVERTED}', '${SA_LEAD_BOOKED}')
    OR EXISTS (SELECT 1 FROM dbo.SaSiteVisit rv WHERE rv.LeadId = l.Id AND rv.IsActive = 1 AND rv.Status = 'Completed'))`;
const LEAD_RESULTS = {
  Reached: `(l.Status = 'VisitScheduled' OR ${VISITED_SQL}
    OR EXISTS (SELECT 1 FROM dbo.SaLeadActivity ra WHERE ra.LeadId = l.Id AND ra.${TALKED_SQL} AND ISNULL(ra.Outcome, '') NOT IN ${MISSED_CALLS_SQL}))`,
  Visited: VISITED_SQL,
  Booked: HAS_BOOKING_SQL,
  Cancelled: `(l.CrmApplicationId IS NOT NULL AND NOT ${HAS_BOOKING_SQL}
    AND EXISTS (SELECT 1 FROM dbo.CrmBooking bk WHERE bk.ApplicationId = l.CrmApplicationId AND bk.Status IN ${DEAD_BOOKING_SQL}))`,
  Lost: "l.Status = 'Lost'",
  Poor: `(l.Status = 'Lost' AND l.LostReason IN ('${POOR_LEAD_REASONS.join("', '")}'))`,
};
// Every lead with its results as 0/1, the value of its live booking and the money received on it.
const LEAD_RESULT_SQL = `
  SELECT l.Id, l.CampaignId, l.AdSetId, l.AdId, l.PlatformId, l.SourceType, l.ChannelPartnerId, l.AssignedSalespersonId, l.AssignedTeamLeadId,
    l.BhkPreference, l.PropertyType, l.LostReason, l.Status, l.CreatedAt, b.BookingDate,
    ${Object.entries(LEAD_RESULTS).map(([k, cond]) => `CASE WHEN ${cond} THEN 1 ELSE 0 END AS ${k}`).join(",\n    ")},
    ISNULL(b.BookingValue, 0) AS BookingValue, ISNULL(b.Received, 0) AS Received
  FROM dbo.SaLead l
  OUTER APPLY (SELECT bk.BookingDate, COALESCE(NULLIF(bk.TotalValue, 0), bk.BookingAmount, 0) AS BookingValue, ${bookingReceivedSql("bk.")} AS Received
    FROM dbo.CrmBooking bk WHERE bk.Id = l.CrmBookingId AND ${LIVE_BOOKING_SQL}) b
  WHERE l.IsActive = 1`;

// Where a lead came from: its platform, else how it came (walk-in, referral …), else ''. And the home it wants.
const LEAD_SOURCE_SQL = "COALESCE((SELECT sp.Name FROM dbo.SaSocialMediaPlatform sp WHERE sp.Id = l.PlatformId), NULLIF(l.SourceType, ''), '')";
const LEAD_HOME_SQL = "COALESCE(NULLIF(l.BhkPreference, ''), NULLIF(l.PropertyType, ''), '')";
/** A lead of one project (@project, its id): booked in it, brought by its campaign, or shown it. */
const LEAD_PROJECT_SQL = `(EXISTS (SELECT 1 FROM dbo.CrmBooking bk WHERE bk.Id = l.CrmBookingId AND bk.ProjectId = @project)
    OR EXISTS (SELECT 1 FROM dbo.SaCampaign pc WHERE pc.Id = l.CampaignId AND pc.ProjectId = @project)
    OR EXISTS (SELECT 1 FROM dbo.SaSiteVisit pv JOIN dbo.enterprise pe ON pe.id = @project AND pe.name = pv.ProjectName WHERE pv.LeadId = l.Id AND pv.IsActive = 1))`;
// How soon a lead got its first call (called.Band), by the limits of Setup. A meeting or visit counts as a call.
const FIRST_CALL_SQL = `OUTER APPLY (SELECT CASE WHEN f.At IS NULL THEN 'never'
          WHEN DATEDIFF(MINUTE, l.CreatedAt, f.At) <= 60 * ${limitSql("callHours")} THEN 'quick'
          WHEN ${indiaDaySql("f.At")} = ${indiaDaySql("l.CreatedAt")} THEN 'day'
          WHEN DATEDIFF(DAY, ${indiaDaySql("l.CreatedAt")}, ${indiaDaySql("f.At")}) <= ${limitSql("callDays")} THEN 'days' ELSE 'later' END AS Band
        FROM (SELECT MIN(a.CreatedAt) AS At FROM dbo.SaLeadActivity a WHERE a.LeadId = l.Id AND a.${TALKED_SQL}) f) called`;

// Spend per campaign: every campaign with its ad count and CostSpent. The Finance bills that name the campaign (all but
// drafts, rejected and deleted ones, GST included); with no bill, what was typed as "Manual Spend" on its ads. The one
// definition for the campaign list, the reports and the dashboard.
const CAMPAIGN_BILL_SQL = "ISNULL(e.EStatus, '') NOT IN ('Draft', 'Rejected', 'Deleted', 'Cancelled')";
const CAMPAIGN_SPEND_SQL = `
  SELECT c.Id AS CampaignId, ISNULL(ads.TotalAds, 0) AS TotalAds, COALESCE(bills.Spend, ads.Typed, 0) AS CostSpent
  FROM dbo.SaCampaign c
  OUTER APPLY (SELECT SUM(CASE WHEN a.IsActive = 1 THEN 1 ELSE 0 END) AS TotalAds, SUM(a.Spent) AS Typed FROM dbo.SaAd a WHERE a.CampaignId = c.Id) ads
  OUTER APPLY (SELECT SUM(ISNULL(e.ENetAmount, e.EAmount)) AS Spend FROM dbo.ExpenseBooking e
    WHERE e.SaCampaignId = c.Id AND ${CAMPAIGN_BILL_SQL}) bills
`;

module.exports = { leadApplicationSql, limitSql, QUIET_SQL, STUCK_SQL, LEAD_SOURCE_SQL, LEAD_HOME_SQL, LEAD_PROJECT_SQL, FIRST_CALL_SQL, LIVE_BOOKING_SQL, GOING_COLD_SQL, NOT_CALLED_SQL, MISSED_CALLS_SQL, LOST_REASONS, POOR_LEAD_REASONS, LEAD_RESULTS, LEAD_RESULT_SQL, SA_LIMITS, CAMPAIGN_BILL_SQL, UNIT_REACTIONS, stageChangeSql, AFTER_CONTACT_SQL, CAMPAIGN_SPEND_SQL, followupActivitySql, TALKED_SQL, LATEST_FOLLOWUP_SQL, STAGE_SINCE_SQL, nextFollowupSql, taskDueAt, INDIA_TODAY_SQL, utcAtSql, indiaAtSql, dayStartSql, inDaysSql, indiaDaySql, INDIA_MONTH_SQL, mondaySql, openTaskSql, overdueTaskSql, openVisitSql, VISIT_STATUSES, CLOSED_VISIT_STATUSES, CALLED_OFF_VISIT_STATUSES, undatedLeadSql, CLOSED_LEAD_STATUSES, CLOSED_LEAD_SQL, distributableStatus, STATUS_TRANSITIONS, QUALIFIED_FOR_CONVERSION, readyForCrmSql, SA_LEAD_BOOKED, SA_LEAD_CONVERTED, statusesThatCanMoveTo };
