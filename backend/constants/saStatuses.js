// Shared SA (Sales Automation) lead-status vocabulary. Single source of
// truth for saLeads.js's own transition enforcement and for anything else
// (e.g. saHandoff.js's convertLead) that needs to know which statuses a
// lead can move through or has qualified past — kept out of saLeads.js
// itself to avoid a circular require (saLeads.js requires saHandoff.js,
// which needs this too).

// Allowed transitions per status. Mostly forward; a cancelled visit goes back to follow-up, and a Lost
// lead can be picked up again when the customer comes back.
const STATUS_TRANSITIONS = {
  New: ["New", "Assigned", "Contacted", "VisitScheduled", "Lost"],
  Assigned: ["Assigned", "Contacted", "VisitScheduled", "Lost"],
  Contacted: ["Contacted", "FollowUp", "VisitScheduled", "Lost"],
  FollowUp: ["FollowUp", "VisitScheduled", "Lost"],
  VisitScheduled: ["VisitScheduled", "Visited", "FollowUp", "Lost"],
  Visited: ["Visited", "FollowUp", "Lost"],
  Converted: ["Converted"],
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

// Which marketing invoices count toward campaign/ad spend (and so CPL/ROI):
// everything except cancelled payments and rejected approvals. `a` is the
// table alias with its dot ("i.") or "" for an unaliased query.
const countedInvoiceSql = (a = "") =>
  `${a}PaymentStatus <> 'Cancelled' AND ${a}ApprovalStatus <> 'Rejected'`;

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
// The Stage Board's flags: nobody has spoken to an open lead for this many days, or it has stayed this long at one stage.
const QUIET_DAYS = 7;
const STUCK_DAYS = 14;

// Call outcomes where nobody was spoken to.
const MISSED_CALLS_SQL = "('Not Answered', 'Busy', 'Switched Off')";

// Why a lead was lost. The one list: the server checks it and sends it to the lead page.
const LOST_REASONS = ["Price too high", "Bought elsewhere", "Location", "Loan refused", "Not reachable", "Plan postponed", "Other"];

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
  `ISNULL(${date}, CASE WHEN ${outcome} IN ${MISSED_CALLS_SQL} THEN DATEADD(DAY, 1, CAST(SYSDATETIME() AS DATE)) END)`;

// A lead task's due time is kept as the clock time that was picked (3:00 pm is stored as 15:00), whatever time zone the
// server runs in. A date alone is kept as midnight.
const taskDueAt = (v) => (v ? new Date(/T/.test(v) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(v) ? `${v}Z` : v) : null);
// An open task whose day has passed in India: the same day rule as calls and visits. `t` is dbo.SaLeadTask.
const overdueTaskSql = (t = "t.") =>
  `${t}DueDate < CAST(DATEADD(MINUTE, 330, SYSUTCDATETIME()) AS DATE) AND ${t}Status NOT IN ('Done', 'Cancelled')`;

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
          AND NOT EXISTS (SELECT 1 FROM dbo.SaSiteVisit uv WHERE uv.LeadId = ${l}Id AND ${openVisitSql("uv.")} AND uv.PreferredDate >= CAST(SYSDATETIME() AS DATE)))`;

// Spend per campaign: every campaign with its ad count and CostSpent. Invoices for its ads, plus invoices for the
// campaign that name no ad. An ad's typed "Manual Spend" counts only when neither the ad nor its campaign has an
// invoice, as the ad form says. The one definition for the campaign list, the reports and the dashboard.
const CAMPAIGN_SPEND_SQL = `
  SELECT
    c.Id AS CampaignId,
    COUNT(a.Id) AS TotalAds,
    ISNULL(MAX(own.InvoiceSpend), 0)
      + SUM(COALESCE(inv.InvoiceSpend, CASE WHEN own.InvoiceSpend IS NULL THEN a.Spent END, 0)) AS CostSpent
  FROM dbo.SaCampaign c
  LEFT JOIN dbo.SaAd a ON a.CampaignId = c.Id
  OUTER APPLY (
    SELECT SUM(i.TotalAmount) AS InvoiceSpend FROM dbo.SaMarketingInvoice i
    WHERE i.CampaignId = c.Id AND i.AdId IS NULL AND i.IsActive = 1 AND ${countedInvoiceSql("i.")}
  ) own
  OUTER APPLY (
    SELECT SUM(i.TotalAmount) AS InvoiceSpend FROM dbo.SaMarketingInvoice i
    WHERE i.AdId = a.Id AND i.IsActive = 1 AND ${countedInvoiceSql("i.")}
  ) inv
  GROUP BY c.Id
`;

module.exports = { MISSED_CALLS_SQL, LOST_REASONS, UNIT_REACTIONS, stageChangeSql, AFTER_CONTACT_SQL, CAMPAIGN_SPEND_SQL, followupActivitySql, TALKED_SQL, LATEST_FOLLOWUP_SQL, STAGE_SINCE_SQL, QUIET_DAYS, STUCK_DAYS, nextFollowupSql, taskDueAt, overdueTaskSql, openVisitSql, VISIT_STATUSES, CLOSED_VISIT_STATUSES, CALLED_OFF_VISIT_STATUSES, undatedLeadSql, countedInvoiceSql, CLOSED_LEAD_STATUSES, CLOSED_LEAD_SQL, distributableStatus, STATUS_TRANSITIONS, QUALIFIED_FOR_CONVERSION, readyForCrmSql, SA_LEAD_BOOKED, SA_LEAD_CONVERTED, statusesThatCanMoveTo };
