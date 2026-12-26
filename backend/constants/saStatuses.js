// Shared SA (Sales Automation) lead-status vocabulary. Single source of
// truth for saLeads.js's own transition enforcement and for anything else
// (e.g. saHandoff.js's convertLead) that needs to know which statuses a
// lead can move through or has qualified past — kept out of saLeads.js
// itself to avoid a circular require (saLeads.js requires saHandoff.js,
// which needs this too).

// Allowed forward transitions per status.
const STATUS_TRANSITIONS = {
  New: ["New", "Assigned", "Contacted", "Lost"],
  Assigned: ["Assigned", "Contacted", "Lost"],
  Contacted: ["Contacted", "FollowUp", "VisitScheduled", "Lost"],
  FollowUp: ["FollowUp", "VisitScheduled", "Lost"],
  VisitScheduled: ["VisitScheduled", "Visited", "Lost"],
  Visited: ["Visited", "FollowUp", "Lost"],
  Converted: ["Converted"],
  Booking: ["Booking"],
  Lost: ["Lost"],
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

// The lead activity that decides its follow-up is the latest one — except a message the system sent by itself
// (a site-visit reminder), which is nobody's follow-up and must not hide one that is due. `a` as above.
const followupActivitySql = (a = "") => `NOT (${a}CreatedBy IS NULL AND ISNULL(${a}Direction, '') = 'Outbound' AND ISNULL(${a}Outcome, '') = 'Sent')`;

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

module.exports = { CAMPAIGN_SPEND_SQL, followupActivitySql, countedInvoiceSql, CLOSED_LEAD_STATUSES, CLOSED_LEAD_SQL, distributableStatus, STATUS_TRANSITIONS, QUALIFIED_FOR_CONVERSION, SA_LEAD_BOOKED, SA_LEAD_CONVERTED, statusesThatCanMoveTo };
