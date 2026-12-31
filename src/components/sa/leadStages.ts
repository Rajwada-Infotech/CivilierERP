// The one list of SaLead.Status values, in lifecycle order. Backend
// transitions live in STATUS_TRANSITIONS (backend/constants/saStatuses.js) — keep
// the keys in step with that. Used by the Pipeline board, the Lead/Inquiry
// status pickers and the dashboard workflow strip.

export interface LeadStage {
  key: string;
  label: string;
  hint: string;
  /** What moves a lead on from here, as the Stage Board tells it. */
  next: string;
  /** Where staff act on leads at this stage. */
  path: string;
  /** Hex colour for the dashboard strip. */
  hex: string;
  /** Tailwind classes for the Pipeline board column. */
  boardClass: string;
}

export const LEAD_STAGES: LeadStage[] = [
  { key: "New",            label: "New",             hint: "Awaiting a rep", next: "Give it to a salesperson.",        path: "/sales-automation/distribution",    hex: "#64748b", boardClass: "border-slate-400 bg-slate-50 dark:bg-slate-900/30" },
  { key: "Assigned",       label: "Assigned",        hint: "Not yet called", next: "Make the first call.",        path: "/sales-automation/leads",           hex: "#3b82f6", boardClass: "border-blue-400 bg-blue-50 dark:bg-blue-900/20" },
  { key: "Contacted",      label: "Contacted",       hint: "First call done", next: "Agree the next call, or a site visit.",       path: "/sales-automation/lead-activities", hex: "#eab308", boardClass: "border-yellow-400 bg-yellow-50 dark:bg-yellow-900/20" },
  { key: "FollowUp",       label: "Follow Up",       hint: "Calls in progress", next: "Keep calling until they visit or say no.",     path: "/sales-automation/calls",           hex: "#f97316", boardClass: "border-orange-400 bg-orange-50 dark:bg-orange-900/20" },
  { key: "VisitScheduled", label: "Visit Scheduled", hint: "Site visit booked", next: "After the visit, record if they came.",     path: "/sales-automation/site-visits",     hex: "#a855f7", boardClass: "border-purple-400 bg-purple-50 dark:bg-purple-900/20" },
  { key: "Visited",        label: "Visited",         hint: "Ready to close", next: "Send to CRM when they want to book.",        path: "/sales-automation/site-visits",     hex: "#6366f1", boardClass: "border-indigo-400 bg-indigo-50 dark:bg-indigo-900/20" },
  { key: "Converted",      label: "Converted",       hint: "In CRM leads pool", next: "CRM makes the application and booking.",     path: "/crm/leads",                        hex: "#14b8a6", boardClass: "border-teal-400 bg-teal-50 dark:bg-teal-900/20" },
  { key: "Booking",        label: "Booking",         hint: "CRM booking made", next: "Sale made. Nothing left to do here.",      path: "/sales-automation/pipeline",        hex: "#22c55e", boardClass: "border-green-400 bg-green-50 dark:bg-green-900/20" },
  { key: "Lost",           label: "Lost",            hint: "Dropped out", next: "Reopen it if they come back.",           path: "/sales-automation/leads",           hex: "#ef4444", boardClass: "border-red-400 bg-red-50 dark:bg-red-900/20" },
];

export const LEAD_STATUS_KEYS = LEAD_STAGES.map((s) => s.key);

// Leads finished with in SA — keep in step with CLOSED_LEAD_STATUSES in
// backend/constants/saStatuses.js.
export const LEAD_CLOSED_STATUSES = ["Booking", "Converted", "Lost"];

// Only a site visit and "Send to CRM" lead here, so a new lead can't start there (services/saLeadCreate.js refuses it).
export const LEAD_START_KEYS = LEAD_STATUS_KEYS.filter((k) => !["Converted", "Booking"].includes(k));

export const stageLabel = (s: unknown) => LEAD_STAGES.find((x) => x.key === s)?.label ?? String(s ?? "—");

// SaLead.SourceType values — how a lead came.
export const LEAD_SOURCES: { value: string; label: string }[] = [
  { value: "Ad", label: "Ad" },
  { value: "WalkIn", label: "Walk-in" },
  { value: "Referral", label: "Referral" },
  { value: "PortalInquiry", label: "Portal Inquiry" },
  { value: "ColdCall", label: "Cold Call" },
  { value: "Website", label: "Website" },
  { value: "EventLead", label: "Event" },
  { value: "Other", label: "Other" },
];
export const sourceLabel = (s: unknown) => LEAD_SOURCES.find((x) => x.value === s)?.label ?? String(s || "—");

// SaLead.Classification values — how interested the customer is. Labels and
// colours come from StatusBadge (getStatusLabel / getStatusClasses).
export const LEAD_CLASSIFICATIONS = ["Hot", "Warm", "Cold", "NotInterested", "CallBackLater"];

// SaDistributionRule.Method values — how a rule shares out the leads.
export const RULE_METHODS: Record<string, { label: string; hint: string; cls: string }> = {
  RoundRobin: { label: "Take turns", hint: "Each new lead goes to the next member in order.", cls: "bg-blue-500/10 text-blue-600" },
  Weighted: { label: "Weighted", hint: "Members get leads in proportion to their weight (2 gets twice as many as 1).", cls: "bg-purple-500/10 text-purple-600" },
  Manual: { label: "Manual", hint: "Nothing is assigned automatically — leads wait on the Distribution page.", cls: "bg-muted text-muted-foreground" },
};
export interface DistributionRule {
  Id: number; Level: number; ScopeType: string; ScopeId?: number; Method: string; IsActive: boolean;
  ScopeCampaignName?: string; ScopeTeamLeadName?: string; members: { UserId: number; UserName: string; Weight: number }[];
}
/** Whose leads a rule is for. */
export const ruleScope = (r: Pick<DistributionRule, "ScopeType" | "ScopeId" | "ScopeCampaignName" | "ScopeTeamLeadName">) =>
  r.ScopeType === "Global" ? "All leads" : r.ScopeType === "Campaign" ? `Campaign: ${r.ScopeCampaignName || r.ScopeId}` : `Team lead: ${r.ScopeTeamLeadName || r.ScopeId}`;
