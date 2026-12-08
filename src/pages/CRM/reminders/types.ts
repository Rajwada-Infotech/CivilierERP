import { fetchWithAuth } from "@/lib/fetchWithAuth";

export const API = "/api/crm/reminders";
export const PAGE_KEY = "crm-reminder-setup";
export const NUM = "font-heading tabular-nums";

export type TabKey = "plans" | "live" | "log" | "daily" | "pauses";
export const VALID_TABS = new Set<TabKey>(["plans", "live", "log", "daily", "pauses"]);

export type RuleOperator =
  | "eq"
  | "neq"
  | "in"
  | "notIn"
  | "isNull"
  | "isNotNull"
  | "gt"
  | "lt"
  | "gte"
  | "lte"
  | "isTrue"
  | "isFalse";

export type ConditionRule = {
  field: string;
  op: RuleOperator;
  value?: string | string[];
};

export type ConditionConfig = {
  entity: string;
  matchMode: "matching_records" | "missing_or_match" | "payment_coverage";
  milestoneScope?: "first" | "all" | "demand" | "extra";
  groupBy?: "record" | "booking";
  latestOnly?: boolean;
  contactOwnerField?: "booking" | "entity";
  bookingStatusIn?: string[];
  dateAnchors?: Record<string, string>;
  rules?: ConditionRule[];
  completedRules?: ConditionRule[];
};

export type ChannelTemplate = { title?: string; body: string };

export type Situation = {
  key: string;
  label: string;
  category?: string;
  description: string;
  starts: string[];
  startLabels?: Record<string, string>;
  fields: string[];
  defaultTemplates?: Record<string, ChannelTemplate>;
  sampleFacts?: Record<string, string | number>;
  customerScreen?: string;
  portalTarget?: string;
  notifyType?: string;
  refType?: string;
  conditionConfig?: ConditionConfig | null;
  sortOrder?: number;
  isActive?: boolean;
  isSystem?: boolean;
};

export type EntityColumn = { name: string; type: string };
export type EntityMeta = {
  key: string;
  label: string;
  table: string;
  supportsPaymentCoverage: boolean;
  customerScreen: string;
  portalTarget: string;
  refType: string;
  fields: string[];
  dateColumns: { key: string; label: string }[];
  columns: EntityColumn[];
};

export type ChannelMetaEntry = {
  label: string;
  audience: "Staff" | "Customer";
  supportsTitle?: boolean;
  route?: string;
};

export type StatusTone = "done" | "waiting" | "stopped" | "draft";
export type StatusMetaEntry = { label: string; tone: StatusTone };

export type Ready = Record<string, { ready: boolean; missing: string[]; saved: boolean; active: boolean }>;

export type ConnectedContactOption = { key: string; label: string; description: string };

export type Meta = {
  situations: Situation[];
  entities?: EntityMeta[];
  channels: Record<"Staff" | "Customer", string[]>;
  channelMeta?: Record<string, ChannelMetaEntry>;
  connectedContacts?: ConnectedContactOption[];
  stages: string[];
  limits: { offset: number; repeat: number; max: number; escalate: number };
  statusMeta?: Record<string, StatusMetaEntry>;
  sampleFacts?: Record<string, string | number>;
  startLabels?: Record<string, string>;
  ready?: Ready;
};

export type Check = {
  pending: number;
  due: number;
  toSend: number;
  alreadySent: number;
  bookings: number;
  byChannel: Record<string, number>;
  withinHours: boolean;
  hours: { from: string | null; until: string | null };
  matchedPreview?: {
    bookingId: number;
    bookingNo: string;
    customer: string;
    project?: string | null;
    unit?: string | null;
    amount?: string | null;
    milestone?: string | null;
    daysElapsed?: number | null;
  }[];
  samples: {
    bookingNo: string;
    customer: string;
    stage: string;
    occurrence: number;
    audience: string;
    channel: string;
    recipient: string;
    title: string | null;
    body: string;
  }[];
};

export type Options = {
  roles: { id: number; name: string; users: number; emailUsers?: number; mobileUsers?: number }[];
  users: { id: number; name: string; role: string | null; email?: string | null; mobile?: string | null }[];
  projects: { id: number; name: string }[];
  projectScoped?: boolean;
  me?: { id: number; name: string; email: string; mobile: string } | null;
};

export type Recipient = {
  Stage: string;
  RoleId: number | null;
  UserId: number | null;
  RoleName?: string;
  UserName?: string;
  ActiveUsers?: number | null;
  UserActive?: boolean | null;
};

export type Channel = {
  Audience: "Staff" | "Customer";
  Channel: string;
  Title: string | null;
  Body: string;
  TemplateName: string | null;
  TemplateLanguage: string | null;
  IsActive: boolean;
};

export type Routine = {
  Id?: number;
  SortOrder?: number;
  Label: string;
  TargetType: "Customer" | "UsersRoles" | "Both";
  ConnectedRoles: string[];
  RoleIds: number[];
  UserIds: number[];
  StartFrom: string;
  OffsetDays: number;
  RepeatEveryDays: number | null;
  MaxTimes: number | null;
  UpToDays: number | null;
  Channels: Channel[];
  IsActive: boolean;
};

export type Rule = {
  Id: number;
  Name: string;
  Situation: string;
  SituationLabel: string;
  ProjectId: number | null;
  ProjectName: string | null;
  StartFrom: string;
  OffsetDays: number;
  RepeatEveryDays: number | null;
  MaxTimes: number | null;
  EscalateAfterDays: number | null;
  NotifyBookingOwner: boolean;
  ConnectedRoles?: string[];
  Notes: string | null;
  IsActive: boolean;
  SendFrom: string | null;
  SendUntil: string | null;
  Recipients: Recipient[];
  Channels: Channel[];
  Routines?: Routine[];
  Activity: { Sends30: number; Sent30: number; LastSentAt: string | null };
  LiveBookings?: number;
  OpenProblems?: number;
  NeedsPreview?: boolean;
};

export type RecentSend = {
  At: string;
  Kind: "Automatic" | "By hand";
  Name: string | null;
  Detail: string | null;
  ByName: string | null;
  Today: boolean;
};

export type SchedulerStatus = {
  active: boolean;
  running: boolean;
  intervalMs: number;
  startedAt: string | null;
  lastRunAt: string | null;
  lastRunTrigger: "auto" | "manual" | null;
  lastDurationMs: number | null;
  nextRunAt: string | null;
  lastSummary: {
    rulesEvaluated: number;
    pending: number;
    due: number;
    sent: number;
    errors: number;
  } | null;
};

export type InitialPause = {
  id?: number;
  bookingId: number;
  bookingNo: string;
  customer: string;
  projectId?: number | null;
  ruleId?: number | null;
  reason?: string;
  pausedUntil?: string | null;
};

// Metadata helpers reading directly from server/DB config (zero hardcoded UI tables).
export const channelLabel = (meta: Meta | undefined, ch: string) => meta?.channelMeta?.[ch]?.label || ch;
export const channelHasTitle = (meta: Meta | undefined, ch: string) => meta?.channelMeta?.[ch]?.supportsTitle ?? true;
export const communicatorRoute = (meta: Meta | undefined, ch: string) => meta?.channelMeta?.[ch]?.route || "";
export const startLabel = (meta: Meta | undefined, sit: Situation | undefined, key: string) =>
  sit?.startLabels?.[key] || meta?.startLabels?.[key] || key.replace(/([A-Z])/g, " $1").trim().toLowerCase();
export const statusLabel = (meta: Meta | undefined, st: string) => meta?.statusMeta?.[st]?.label || st;
export const statusTone = (meta: Meta | undefined, st: string): StatusTone => meta?.statusMeta?.[st]?.tone || "draft";
export const defaultTemplateFor = (
  sit: Situation | undefined,
  ch: string,
  audience?: "Staff" | "Customer",
): ChannelTemplate | undefined => {
  const tpls = sit?.defaultTemplates;
  if (!tpls) return undefined;
  if (audience && tpls[`${audience}:${ch}`]) return tpls[`${audience}:${ch}`];
  if (audience === "Staff") return tpls.Bell || tpls[`Staff:Bell`];
  return tpls[ch] || tpls[`Customer:${ch}`];
};
export const sampleFactsFor = (meta: Meta | undefined, sit: Situation | undefined): Record<string, string | number> => ({
  ...(meta?.sampleFacts || {}),
  ...(sit?.sampleFacts || {}),
});

export const getJson = async (url: string) => {
  const r = await fetchWithAuth(url);
  const d = await r.json().catch(() => null);
  if (!r.ok) {
    const err = new Error(d?.error || `Couldn't load (${r.status}).`) as Error & { status?: number };
    err.status = r.status;
    throw err;
  }
  return d;
};

export const sendApi = async (
  url: string,
  method: string,
  body?: unknown,
  opts?: { skipRefresh?: boolean; skipActivityLog?: boolean },
) => {
  const r = await fetchWithAuth(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    ...opts,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(
      d.error || `The server couldn't complete this (code ${r.status}). Please try again.`,
    ) as Error & { status?: number };
    err.status = r.status;
    throw err;
  }
  return d;
};

export const fmtDay = (d?: string | null) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
export const fmtTime = (d?: string | null) =>
  d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
export const fill = (text: string, facts: Record<string, unknown>) =>
  text.replace(/\{(\w+)\}/g, (all, k) => (facts[k] != null && facts[k] !== "" ? String(facts[k]) : all));

export const smsParts = (t: string) => {
  // eslint-disable-next-line no-control-regex -- any non-ASCII character, on purpose
  const uni = /[^\x00-\x7F]/.test(t);
  const one = uni ? 70 : 160;
  const many = uni ? 67 : 153;
  return t.length <= one ? 1 : Math.ceil(t.length / many);
};

export function describeWhen(
  r: Pick<Rule, "OffsetDays" | "StartFrom" | "RepeatEveryDays" | "MaxTimes">,
  meta?: Meta,
  sit?: Situation,
) {
  const start = startLabel(meta, sit, r.StartFrom);
  const first =
    r.OffsetDays === 0
      ? `On the ${start}`
      : `${Math.abs(r.OffsetDays)} day${Math.abs(r.OffsetDays) === 1 ? "" : "s"} ${r.OffsetDays > 0 ? "after" : "before"} ${start}`;
  const every = r.RepeatEveryDays === 1 ? "daily" : `every ${r.RepeatEveryDays} days`;
  const repeat = r.RepeatEveryDays
    ? `, then ${every}${r.MaxTimes ? ` (max ${r.MaxTimes}×)` : " while pending"}`
    : ", once";
  return first + repeat;
}

export function describeHours(from?: string | null, until?: string | null) {
  if (!from && !until) return null;
  if (from && until) return `${from}–${until} IST`;
  return from ? `From ${from} IST` : `Until ${until} IST`;
}

export function ruleConnectedRoles(rule: Pick<Rule, "NotifyBookingOwner" | "ConnectedRoles">): string[] {
  const set = new Set((rule.ConnectedRoles || []).map(String).filter(Boolean));
  if (rule.NotifyBookingOwner) set.add("BookingOwner");
  return [...set];
}

export function recipientSummary(rule: Rule, stage: "Remind" | "Escalate" = "Remind", meta?: Meta) {
  const selected = rule.Recipients.filter((x) => x.Stage === stage)
    .map((x) => (x.RoleName ? `${x.RoleName} role` : x.UserName))
    .filter(Boolean);
  if (stage === "Remind") {
    const conn = ruleConnectedRoles(rule).map((k) => meta?.connectedContacts?.find((c) => c.key === k)?.label || (k === "BookingOwner" ? "Assigned Salesperson" : k));
    return [...conn, ...selected].filter(Boolean).join(", ") || "Customer only / none selected";
  }
  return selected.join(", ");
}

export function reminderHealth(rule: Rule, _ready?: Ready, _meta?: Meta, options?: Options): string[] {
  const out: string[] = [];
  if (Array.isArray(rule.Routines) && rule.Routines.length > 0) {
    const activeRoutines = rule.Routines.filter((rt) => rt.IsActive !== false);
    if (!activeRoutines.length) {
      out.push("Every schedule in this plan is switched off.");
      return out;
    }
    for (const rt of activeRoutines) {
      const showCust = rt.TargetType === "Customer" || rt.TargetType === "Both";
      const showStaff = rt.TargetType === "UsersRoles" || rt.TargetType === "Both";
      const activeCh = (rt.Channels || []).filter(
        (c) => c.IsActive && ((c.Audience === "Customer" && showCust) || (c.Audience === "Staff" && showStaff)),
      );
      if (!activeCh.length) out.push(`${rt.Label}: turn on at least one channel.`);
      if (showStaff && !(rt.ConnectedRoles?.length) && !(rt.RoleIds?.length) && !(rt.UserIds?.length)) {
        out.push(`${rt.Label}: Staff channel is on, but no CRM role, user, or connected contact is selected.`);
      }
      if (showStaff && options) {
        for (const rid of rt.RoleIds || []) {
          const role = options.roles.find((r) => r.id === rid);
          if (role && role.users === 0) out.push(`${rt.Label}: The ${role.name} role has no active users.`);
        }
      }
    }
    return [...new Set(out)];
  }
  const staffOn = rule.Channels.filter((x) => x.Audience === "Staff" && x.IsActive);
  const customerOn = rule.Channels.filter((x) => x.Audience === "Customer" && x.IsActive);
  if (!staffOn.length && !customerOn.length) out.push("Nobody receives this plan: turn on a staff or customer channel.");
  if (staffOn.length && !ruleConnectedRoles(rule).length && !rule.Recipients.some((x) => x.Stage === "Remind")) {
    out.push("Staff channel is on, but no CRM role, user, or connected contact is selected.");
  }
  for (const r of rule.Recipients) {
    if (r.RoleId != null && r.ActiveUsers === 0) out.push(`The ${r.RoleName} role has no active users.`);
    if (r.UserId != null && r.UserActive === false) out.push(`${r.UserName} is no longer an active user.`);
  }
  return [...new Set(out)];
}

export const FIELD_LABELS: Record<string, string> = {
  CustomerName: "Customer Name",
  BookingNo: "Booking No",
  Project: "Project",
  Unit: "Unit / Plot",
  Amount: "Pending Amount",
  DueDate: "Due Date",
  BookingDate: "Booking Date",
  AgreementDueDate: "Agreement Due Date",
  StartDate: "Reference Date",
  DaysSinceStart: "Days Elapsed",
  ReminderNo: "Reminder #",
  Milestone: "Milestone Name",
  MilestoneCount: "Overdue Count",
  ReferenceNo: "Document / Ref No",
  ItemLabel: "Item / Subject",
  TicketNo: "Ticket No",
  DocumentName: "Document Name",
  SlaDueDate: "SLA Due Date",
  PossessionDate: "Possession Date",
};

export const fieldFriendlyLabel = (f: string) =>
  FIELD_LABELS[f] || f.replace(/([a-z])([A-Z])/g, "$1 $2");

export function computeFireDays(
  offsetDays: number,
  repeatEveryDays: number | null,
  upToDays: number | null,
  maxTimes: number | null,
): { days: number[]; dates: string[]; truncated: boolean; stopText: string } {
  const days: number[] = [];
  const off = Number.isFinite(offsetDays) ? offsetDays : 0;
  if (!repeatEveryDays) {
    days.push(off);
  } else {
    const step = Math.max(1, repeatEveryDays);
    const hardCap = maxTimes ? Math.min(maxTimes, 10) : 6;
    for (let i = 0; i < 100; i++) {
      const d = off + i * step;
      if (upToDays != null && d > upToDays) break;
      if (maxTimes != null && i >= maxTimes) break;
      days.push(d);
      if (days.length >= hardCap) break;
    }
  }
  const now = new Date();
  const fmt = (delta: number) => {
    const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + delta);
    return dt.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  };
  const dates = days.map(fmt);
  const step = Math.max(1, repeatEveryDays || 1);
  const hasMore =
    !!repeatEveryDays &&
    (upToDays != null ? off + days.length * step <= upToDays : true) &&
    (maxTimes != null ? days.length < maxTimes : true) &&
    days.length >= (maxTimes ? Math.min(maxTimes, 10) : 6);
  const dayTag = (d: number) => (d < 0 ? `${Math.abs(d)}d before` : `Day ${d}`);
  const stopParts: string[] = [];
  if (!repeatEveryDays) {
    stopParts.push("Sent once");
  } else {
    if (upToDays != null) stopParts.push(`stops after ${dayTag(upToDays)} (${fmt(upToDays)})`);
    if (maxTimes != null) stopParts.push(`max ${maxTimes}×`);
    if (!stopParts.length) stopParts.push("until paid or resolved");
  }
  return { days, dates, truncated: hasMore, stopText: stopParts.join(" or ") };
}

export function describeRoutineSchedule(
  rt: Pick<Routine, "StartFrom" | "OffsetDays" | "RepeatEveryDays" | "MaxTimes" | "UpToDays">,
  meta?: Meta,
  sit?: Situation,
) {
  const base = describeWhen(rt, meta, sit);
  if (rt.UpToDays == null) return base;
  const upLabel = rt.UpToDays < 0 ? `${Math.abs(rt.UpToDays)}d before` : `Day ${rt.UpToDays}`;
  return `${base} · stops after ${upLabel}`;
}

export function audienceContactCheck(rt: Routine, options?: Options, ready?: Ready, meta?: Meta): string[] {
  const notes: string[] = [];
  const showCust = rt.TargetType === "Customer" || rt.TargetType === "Both";
  const showStaff = rt.TargetType === "UsersRoles" || rt.TargetType === "Both";
  const activeCh = rt.Channels.filter(
    (c) => c.IsActive && ((c.Audience === "Customer" && showCust) || (c.Audience === "Staff" && showStaff)),
  );
  for (const c of activeCh) {
    if (ready?.[c.Channel] && !ready[c.Channel].ready) {
      notes.push(`${channelLabel(meta, c.Channel)} provider is not configured in Communicator yet.`);
    }
  }
  if (showStaff && options) {
    if (showStaff && rt.ConnectedRoles.includes("ChannelPartner") && !activeCh.some((c) => c.Audience === "Staff" && ["Email", "SMS", "WhatsApp"].includes(c.Channel))) {
      notes.push("Channel Partner is notified via Team E-mail, SMS, or WhatsApp only (not Staff Bell).");
    }
    for (const rid of rt.RoleIds) {
      const role = options.roles.find((r) => r.id === rid);
      if (role && role.users === 0) notes.push(`Role "${role.name}" currently has 0 active users.`);
      if (role && activeCh.some((c) => c.Audience === "Staff" && c.Channel === "Email") && role.emailUsers === 0) {
        notes.push(`Nobody in role "${role.name}" has an email address on file.`);
      }
      if (
        role &&
        activeCh.some((c) => c.Audience === "Staff" && (c.Channel === "SMS" || c.Channel === "WhatsApp")) &&
        role.mobileUsers === 0
      ) {
        notes.push(`Nobody in role "${role.name}" has a mobile/WhatsApp number on file.`);
      }
    }
    for (const uid of rt.UserIds) {
      const u = options.users.find((x) => x.id === uid);
      if (!u) continue;
      if (activeCh.some((c) => c.Audience === "Staff" && c.Channel === "Email") && !u.email) {
        notes.push(`${u.name} has no email address for Email alerts.`);
      }
      if (
        activeCh.some((c) => c.Audience === "Staff" && (c.Channel === "SMS" || c.Channel === "WhatsApp")) &&
        !u.mobile
      ) {
        notes.push(`${u.name} has no mobile number for SMS / WhatsApp alerts.`);
      }
    }
  }
  return [...new Set(notes)];
}

export function legacyRuleToRoutines(r: Rule): Routine[] {
  if (Array.isArray(r.Routines) && r.Routines.length > 0) return r.Routines;
  const custCh = r.Channels.filter((c) => c.Audience === "Customer" && c.IsActive);
  const staffCh = r.Channels.filter((c) => c.Audience === "Staff" && c.IsActive);
  const remRoles = r.Recipients.filter((x) => x.Stage === "Remind" && x.RoleId != null).map((x) => x.RoleId as number);
  const remUsers = r.Recipients.filter((x) => x.Stage === "Remind" && x.UserId != null).map((x) => x.UserId as number);
  const remConn = ruleConnectedRoles(r);

  const list: Routine[] = [];
  if (custCh.length > 0 && staffCh.length > 0) {
    list.push({
      SortOrder: 1,
      Label: "Customer Reminder",
      TargetType: "Customer",
      ConnectedRoles: [],
      RoleIds: [],
      UserIds: [],
      StartFrom: r.StartFrom,
      OffsetDays: r.OffsetDays,
      RepeatEveryDays: r.RepeatEveryDays,
      MaxTimes: r.MaxTimes,
      UpToDays: null,
      Channels: custCh.map((c) => ({ ...c })),
      IsActive: true,
    });
    list.push({
      SortOrder: 2,
      Label: "CRM Team Reminder",
      TargetType: "UsersRoles",
      ConnectedRoles: remConn,
      RoleIds: remRoles,
      UserIds: remUsers,
      StartFrom: r.StartFrom,
      OffsetDays: r.OffsetDays,
      RepeatEveryDays: r.RepeatEveryDays,
      MaxTimes: r.MaxTimes,
      UpToDays: null,
      Channels: staffCh.map((c) => ({ ...c })),
      IsActive: true,
    });
  } else {
    const isStaffOnly = staffCh.length > 0;
    list.push({
      SortOrder: 1,
      Label: isStaffOnly ? "CRM Team Reminder" : "Customer Reminder",
      TargetType: isStaffOnly ? "UsersRoles" : "Customer",
      ConnectedRoles: isStaffOnly ? remConn : [],
      RoleIds: isStaffOnly ? remRoles : [],
      UserIds: isStaffOnly ? remUsers : [],
      StartFrom: r.StartFrom,
      OffsetDays: r.OffsetDays,
      RepeatEveryDays: r.RepeatEveryDays,
      MaxTimes: r.MaxTimes,
      UpToDays: null,
      Channels: (isStaffOnly ? staffCh : custCh).map((c) => ({ ...c })),
      IsActive: true,
    });
  }

  const escRoles = r.Recipients.filter((x) => x.Stage === "Escalate" && x.RoleId != null).map((x) => x.RoleId as number);
  const escUsers = r.Recipients.filter((x) => x.Stage === "Escalate" && x.UserId != null).map((x) => x.UserId as number);
  if (r.EscalateAfterDays != null && (escRoles.length > 0 || escUsers.length > 0) && staffCh.length > 0) {
    list.push({
      SortOrder: list.length + 1,
      Label: "Escalation Follow-up",
      TargetType: "UsersRoles",
      ConnectedRoles: [],
      RoleIds: escRoles,
      UserIds: escUsers,
      StartFrom: r.StartFrom,
      OffsetDays: r.EscalateAfterDays,
      RepeatEveryDays: null,
      MaxTimes: 1,
      UpToDays: null,
      Channels: staffCh.map((c) => ({ ...c })),
      IsActive: true,
    });
  }
  return list;
}

export const recentLine = (r: RecentSend, meta?: Meta) =>
  `${fmtTime(r.At)} · ${r.Kind === "By hand" ? `by hand${r.ByName ? ` (${r.ByName})` : ""}` : `${r.Name || "automatic"} · ${channelLabel(meta, r.Detail || "")}`}`;
