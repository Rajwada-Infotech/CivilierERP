import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BellRing,
  CalendarClock,
  Check as CheckIcon,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  Mail,
  MessageSquare,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Trash2,
  UserCheck,
  UsersRound,
  X,
} from "lucide-react";
import { SearchableSelect } from "@/components/SearchableSelect";
import {
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_INPUT,
  GridFormField,
  GridToneMark,
} from "@/components/crm/CrmDataTable";
import { translateError } from "@/lib/translateError";
import { cn } from "@/lib/utils";
import { CheckPanel } from "./CheckPanel";
import {
  API,
  audienceContactCheck,
  channelHasTitle,
  channelLabel,
  computeFireDays,
  defaultTemplateFor,
  describeHours,
  describeRoutineSchedule,
  fieldFriendlyLabel,
  fill,
  legacyRuleToRoutines,
  NUM,
  sampleFactsFor,
  sendApi,
  smsParts,
  startLabel,
  type Channel,
  type Check,
  type Meta,
  type Options,
  type Routine,
  type Rule,
  type Situation,
} from "./types";

function channelIcon(ch: string) {
  switch (ch) {
    case "Bell":
      return BellRing;
    case "SMS":
    case "App":
      return Smartphone;
    case "Email":
      return Mail;
    default:
      return MessageSquare;
  }
}

function defaultChannelDraft(
  sit: Situation | undefined,
  aud: "Staff" | "Customer",
  ch: string,
  meta: Meta,
  active: boolean,
): Channel {
  const tpl = defaultTemplateFor(sit, ch, aud);
  const fields = sit?.fields || [];
  const custToken = fields.includes("CustomerName") ? "{CustomerName}" : "Customer";
  const bkgToken = fields.includes("BookingNo") ? "{BookingNo}" : "";
  const daysToken = fields.includes("DaysSinceStart") ? " ({DaysSinceStart} days)" : "";
  const header = [custToken, bkgToken].filter(Boolean).join(" · ");
  const fallbackBody =
    aud === "Staff"
      ? `${header}${header ? " — " : ""}${sit?.label || "pending follow-up"}${daysToken}.`
      : `Dear ${custToken}${bkgToken ? `, reminder for ${bkgToken}` : ""}: ${sit?.label || "action pending"}.`;
  return {
    Audience: aud,
    Channel: ch,
    Title: channelHasTitle(meta, ch) ? tpl?.title || sit?.label || "Reminder" : null,
    Body: tpl?.body || fallbackBody,
    TemplateName: null,
    TemplateLanguage: null,
    IsActive: active,
  };
}

function createBlankRoutine(
  meta: Meta,
  sit: Situation | undefined,
  index: number,
): Routine {
  const startFrom = sit?.starts?.[0] || "BookingDate";
  const custChannels = meta.channels.Customer || [];
  const staffChannels = meta.channels.Staff || [];
  const defaultCustCh = custChannels[0];
  const channels: Channel[] = [
    ...custChannels.map((ch) => defaultChannelDraft(sit, "Customer", ch, meta, ch === defaultCustCh)),
    ...staffChannels.map((ch) => defaultChannelDraft(sit, "Staff", ch, meta, false)),
  ];
  return {
    SortOrder: index + 1,
    Label: `Schedule ${index + 1}`,
    TargetType: "Customer",
    ConnectedRoles: [],
    RoleIds: [],
    UserIds: [],
    StartFrom: startFrom,
    OffsetDays: 0,
    RepeatEveryDays: null,
    MaxTimes: null,
    UpToDays: null,
    Channels: channels,
    IsActive: true,
  };
}

function hydrateRoutineChannels(rt: Routine, meta: Meta, sit: Situation | undefined): Routine {
  const existing = new Map(rt.Channels.map((c) => [`${c.Audience}:${c.Channel}`, c]));
  const full: Channel[] = [];
  for (const aud of ["Customer", "Staff"] as const) {
    for (const ch of meta.channels[aud] || []) {
      const found = existing.get(`${aud}:${ch}`);
      full.push(found ? { ...found } : defaultChannelDraft(sit, aud, ch, meta, false));
    }
  }
  return { ...rt, Channels: full };
}

function recipientBadgesForRoutine(rt: Routine, meta: Meta, options: Options): string[] {
  const out: string[] = [];
  if (rt.TargetType === "Customer" || rt.TargetType === "Both") out.push("Booking Customer");
  if (rt.TargetType === "UsersRoles" || rt.TargetType === "Both") {
    for (const k of rt.ConnectedRoles) {
      out.push(meta.connectedContacts?.find((c) => c.key === k)?.label || k);
    }
    for (const rid of rt.RoleIds) {
      const r = options.roles.find((x) => x.id === rid);
      if (r) out.push(`${r.name} Role (${r.users})`);
    }
    for (const uid of rt.UserIds) {
      const u = options.users.find((x) => x.id === uid);
      if (u) out.push(u.name);
    }
  }
  return out;
}

function FormStep({
  number,
  title,
  subtitle,
  done,
  isLast = false,
  children,
}: {
  number: number;
  title: string;
  subtitle?: string;
  done?: boolean;
  isLast?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-4">
      <div className="flex flex-col items-center flex-shrink-0">
        <div
          className={cn(
            "w-8 h-8 rounded-full border-2 text-xs font-bold flex items-center justify-center transition-colors",
            done
              ? "border-emerald-600 bg-emerald-600 text-white"
              : "border-foreground bg-card text-foreground",
          )}
        >
          {done ? <CheckIcon size={14} /> : number}
        </div>
        {!isLast && <div className="w-px flex-1 bg-border mt-2 mb-2 min-h-[24px]" />}
      </div>
      <div className={cn("flex-1 min-w-0", !isLast ? "pb-8" : "pb-2")}>
        <div className="mb-3.5">
          <div className="text-sm font-semibold text-foreground">{title}</div>
          {subtitle && <div className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{subtitle}</div>}
        </div>
        {children}
      </div>
    </div>
  );
}

// ── Plain-English Guided Routine Editor (A -> B -> C) ────────────────────────────────────────────────────────────

const RoutineRowEditor: React.FC<{
  index: number;
  isNew?: boolean;
  initial: Routine;
  meta: Meta;
  options: Options;
  situation: Situation | undefined;
  ruleStartFrom: string;
  liveFacts?: Record<string, string | number> | null;
  onConfirm: (next: Routine) => void;
  onCancel: () => void;
}> = ({ index, isNew, initial, meta, options, situation, ruleStartFrom, liveFacts, onConfirm, onCancel }) => {
  const [draft, setDraft] = useState<Routine>(() => hydrateRoutineChannels(initial, meta, situation));
  const [userSearch, setUserSearch] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const labelRef = useRef<HTMLInputElement>(null);

  // Beginner-friendly positive timing state (mapped 1:1 to OffsetDays / RepeatEveryDays / UpToDays / MaxTimes)
  const [startMode, setStartMode] = useState<"same" | "after" | "before">(() =>
    initial.OffsetDays > 0 ? "after" : initial.OffsetDays < 0 ? "before" : "same",
  );
  const [startDaysAbs, setStartDaysAbs] = useState<number>(() => Math.max(1, Math.abs(initial.OffsetDays || 1)));
  const [repeatMode, setRepeatMode] = useState<"once" | "repeat">(() =>
    initial.RepeatEveryDays != null ? "repeat" : "once",
  );
  const [stopMode, setStopMode] = useState<"resolved" | "day">(() =>
    initial.UpToDays != null ? "day" : "resolved",
  );
  const [showAdvancedCap, setShowAdvancedCap] = useState<boolean>(() => initial.MaxTimes != null);

  useEffect(() => {
    labelRef.current?.focus();
  }, []);

  const prevSitKeyRef = useRef<string | undefined>(situation?.key);
  useEffect(() => {
    if (!situation?.key || prevSitKeyRef.current === situation.key) return;
    prevSitKeyRef.current = situation.key;
    const allowed = new Set(situation.fields || []);
    const stripTags = (txt: string) =>
      txt.replace(/\{(\w+)\}/g, (all, k) => (allowed.size === 0 || allowed.has(k) ? all : k));
    setDraft((prev) => ({
      ...prev,
      StartFrom: situation.starts.includes(prev.StartFrom) ? prev.StartFrom : situation.starts[0] || ruleStartFrom,
      Channels: prev.Channels.map((c) => {
        const nextDef = defaultChannelDraft(situation, c.Audience, c.Channel, meta, c.IsActive);
        return {
          ...c,
          Title: c.Title ? stripTags(c.Title) : nextDef.Title,
          Body: stripTags(c.Body) || nextDef.Body,
        };
      }),
    }));
  }, [situation, meta, ruleStartFrom]);

  const applyStartTiming = (mode: "same" | "after" | "before", absVal: number) => {
    setStartMode(mode);
    const clean = Math.min(meta.limits.offset, Math.max(1, Math.round(absVal || 1)));
    setStartDaysAbs(clean);
    const signedOffset = mode === "same" ? 0 : mode === "after" ? clean : -clean;
    setDraft((prev) => ({ ...prev, OffsetDays: signedOffset }));
  };

  const applyRepeatMode = (mode: "once" | "repeat") => {
    setRepeatMode(mode);
    if (mode === "once") setShowAdvancedCap(false);
    setDraft((prev) => ({
      ...prev,
      RepeatEveryDays: mode === "once" ? null : Math.max(1, prev.RepeatEveryDays || 1),
      ...(mode === "once" ? { MaxTimes: null, UpToDays: null } : {}),
    }));
    if (mode === "once") setStopMode("resolved");
  };

  const applyStopMode = (mode: "resolved" | "day") => {
    setStopMode(mode);
    setDraft((prev) => ({
      ...prev,
      UpToDays: mode === "resolved" ? null : prev.UpToDays != null ? prev.UpToDays : Math.max(0, prev.OffsetDays),
    }));
  };

  const facts = useMemo(
    () => ({ ...sampleFactsFor(meta, situation), ...(liveFacts || {}) }),
    [meta, situation, liveFacts],
  );
  const showCustomer = draft.TargetType === "Customer" || draft.TargetType === "Both";
  const showStaff = draft.TargetType === "UsersRoles" || draft.TargetType === "Both";

  const activeChannels = useMemo(
    () =>
      draft.Channels.filter((c) => {
        if (!c.IsActive) return false;
        if (c.Audience === "Customer" && !showCustomer) return false;
        if (c.Audience === "Staff" && !showStaff) return false;
        return true;
      }),
    [draft.Channels, showCustomer, showStaff],
  );

  const [focusedCh, setFocusedCh] = useState<string>(() => {
    const first = activeChannels[0];
    return first ? `${first.Audience}:${first.Channel}` : "";
  });

  const resolvedFocus = useMemo(() => {
    const found = activeChannels.find((c) => `${c.Audience}:${c.Channel}` === focusedCh);
    return found || activeChannels[0] || null;
  }, [activeChannels, focusedCh]);

  const schedulePreview = useMemo(
    () => computeFireDays(draft.OffsetDays, draft.RepeatEveryDays, draft.UpToDays, draft.MaxTimes),
    [draft.OffsetDays, draft.RepeatEveryDays, draft.UpToDays, draft.MaxTimes],
  );

  const warnings = useMemo(
    () => audienceContactCheck({ ...draft, Channels: activeChannels }, options, meta.ready, meta),
    [draft, activeChannels, options, meta],
  );

  const setTargetType = (t: Routine["TargetType"]) => {
    setDraft((prev) => {
      const nextChannels = prev.Channels.map((c) => ({ ...c }));
      const hasCustOn = nextChannels.some((c) => c.Audience === "Customer" && c.IsActive);
      const hasStaffOn = nextChannels.some((c) => c.Audience === "Staff" && c.IsActive);
      if ((t === "Customer" || t === "Both") && !hasCustOn) {
        const firstCust = nextChannels.find((c) => c.Audience === "Customer");
        if (firstCust) firstCust.IsActive = true;
      }
      if ((t === "UsersRoles" || t === "Both") && !hasStaffOn) {
        const firstStaff = nextChannels.find((c) => c.Audience === "Staff");
        if (firstStaff) firstStaff.IsActive = true;
      }
      return {
        ...prev,
        TargetType: t,
        Channels: nextChannels,
      };
    });
  };

  const toggleArr = <T extends string | number>(arr: T[], val: T): T[] =>
    arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val];

  const toggleChannel = (aud: "Staff" | "Customer", ch: string) => {
    const key = `${aud}:${ch}`;
    setDraft((prev) => {
      const next = prev.Channels.map((c) =>
        c.Audience === aud && c.Channel === ch ? { ...c, IsActive: !c.IsActive } : c,
      );
      const toggled = next.find((c) => c.Audience === aud && c.Channel === ch);
      if (toggled?.IsActive) setFocusedCh(key);
      return { ...prev, Channels: next };
    });
  };

  const patchChannel = (aud: "Staff" | "Customer", ch: string, patch: Partial<Channel>) => {
    setDraft((prev) => ({
      ...prev,
      Channels: prev.Channels.map((c) => (c.Audience === aud && c.Channel === ch ? { ...c, ...patch } : c)),
    }));
  };

  const appendField = (field: string) => {
    if (!resolvedFocus) return;
    const tag = `{${field}}`;
    const body = resolvedFocus.Body
      ? `${resolvedFocus.Body}${resolvedFocus.Body.endsWith(" ") ? "" : " "}${tag}`
      : tag;
    patchChannel(resolvedFocus.Audience, resolvedFocus.Channel, { Body: body });
  };

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return options.users.filter(
      (u) => !q || u.name.toLowerCase().includes(q) || (u.role || "").toLowerCase().includes(q),
    );
  }, [options.users, userSearch]);

  const validateAndConfirm = () => {
    if (!draft.Label.trim()) {
      setErr("Please enter a short name for this schedule (e.g. Customer reminder or Salesperson daily follow-up).");
      labelRef.current?.focus();
      return;
    }
    if (draft.UpToDays != null && draft.UpToDays < draft.OffsetDays) {
      setErr(`Stop day (${draft.UpToDays}) cannot be earlier than start day (${draft.OffsetDays}).`);
      return;
    }
    if (showStaff && draft.ConnectedRoles.length === 0 && draft.RoleIds.length === 0 && draft.UserIds.length === 0) {
      setErr("Please tick at least one team contact, role, or person to notify.");
      return;
    }
    if (activeChannels.length === 0) {
      setErr("Please select at least one way to send the message (e.g. Customer App or Staff Bell).");
      return;
    }
    for (const c of activeChannels) {
      if (!c.Body.trim()) {
        setErr(`Please write the message text for ${c.Audience === "Customer" ? "Customer" : "Team"} ${channelLabel(meta, c.Channel)}.`);
        return;
      }
      if (c.Channel === "WhatsApp" && c.TemplateName && !c.TemplateLanguage) {
        setErr("Please enter the WhatsApp template language code (e.g. en).");
        return;
      }
    }
    setErr(null);
    onConfirm({
      ...draft,
      Label: draft.Label.trim(),
      Channels: activeChannels.map((c) => ({ ...c, IsActive: true })),
    });
  };

  const whoPreviewText = useMemo(() => {
    const list = recipientBadgesForRoutine(draft, meta, options);
    return list.length ? list.join(", ") : showStaff ? "chosen team" : "Booking Customer";
  }, [draft, meta, options, showStaff]);

  const plainSentence = useMemo(() => {
    const startRef = startLabel(meta, situation, draft.StartFrom || ruleStartFrom);
    const whenStart =
      draft.OffsetDays === 0
        ? `on the ${startRef}`
        : draft.OffsetDays > 0
          ? `${draft.OffsetDays} day${draft.OffsetDays === 1 ? "" : "s"} after ${startRef}`
          : `${Math.abs(draft.OffsetDays)} day${Math.abs(draft.OffsetDays) === 1 ? "" : "s"} before ${startRef}`;
    const howOften = !draft.RepeatEveryDays
      ? "sent once"
      : draft.RepeatEveryDays === 1
        ? "repeated every day"
        : `repeated every ${draft.RepeatEveryDays} days`;
    const untilWhen =
      draft.UpToDays != null
        ? `stopping after Day ${draft.UpToDays}`
        : "until the case is resolved";
    const chNames = activeChannels.map((c) => channelLabel(meta, c.Channel)).join(", ") || "no channel selected yet";
    return `Will notify ${whoPreviewText} via ${chNames}, starting ${whenStart}, ${howOften}, ${untilWhen}.`;
  }, [whoPreviewText, activeChannels, meta, situation, draft.StartFrom, draft.OffsetDays, draft.RepeatEveryDays, draft.UpToDays, ruleStartFrom]);

  return (
    <div className="flex items-stretch gap-3">
      <div className="flex flex-col items-center w-8 shrink-0">
        {index > 0 && <div className="w-px h-2.5 bg-foreground/30" />}
        <div className="w-8 h-8 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center shrink-0">
          {index + 1}
        </div>
        <div className="w-px flex-1 bg-border mt-1" />
      </div>

      <div className="flex-1 rounded-xl border-2 border-primary/50 bg-card p-5 space-y-5 shadow-sm mb-2">
        {/* Top Row: Friendly Heading + Schedule Name + Pause Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-border">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-primary">
              {isNew ? `Setting up Schedule #${index + 1}` : `Editing Schedule #${index + 1}`}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Follow A → B → C below to pick who gets this reminder, when, and what it says.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDraft((d) => ({ ...d, IsActive: d.IsActive === false }))}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
                draft.IsActive !== false
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-border bg-muted text-muted-foreground",
              )}
            >
              <span className={cn("h-2 w-2 rounded-full", draft.IsActive !== false ? "bg-emerald-500" : "bg-muted-foreground/50")} />
              {draft.IsActive !== false ? "Active" : "Paused"}
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="text-muted-foreground hover:text-foreground p-1 rounded"
              title="Close editor"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Sub-Step A: Who Should Receive This? */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-foreground">A · Give it a name &amp; choose who receives it</p>
            <input
              ref={labelRef}
              value={draft.Label}
              onChange={(e) => setDraft({ ...draft, Label: e.target.value })}
              placeholder="Schedule name (e.g. Customer reminder)"
              aria-label="Schedule name"
              className={cn(GRID_INPUT, "h-8 text-xs w-full sm:w-64")}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {(
              [
                {
                  id: "Customer",
                  title: "Customer Only",
                  desc: "Reminds only the customer about their booking or payment",
                  icon: UserCheck,
                },
                {
                  id: "UsersRoles",
                  title: "Tagged Team, Roles & Users",
                  desc: "Reminds assigned team members, roles, or chosen staff",
                  icon: UsersRound,
                },
                {
                  id: "Both",
                  title: "Customer + Tagged Team",
                  desc: "Reminds both the customer and your team at the same time",
                  icon: Sparkles,
                },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const selected = draft.TargetType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTargetType(opt.id)}
                  className={cn(
                    "text-left rounded-xl border-2 p-3 transition-all",
                    selected
                      ? "border-primary bg-primary/[0.06]"
                      : "border-border bg-background hover:border-foreground/30",
                  )}
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <Icon size={14} className={selected ? "text-primary" : "text-muted-foreground"} />
                    {opt.title}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">{opt.desc}</p>
                </button>
              );
            })}
          </div>

          {showStaff && (
            <div className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-2.5">
              <p className="text-[11px] text-muted-foreground">
                Pick one or more staff groups below (automatically resolves the right person per booking):
              </p>
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                <div>
                  <p className="text-xs font-semibold text-foreground mb-1.5">Tagged on This Booking</p>
                  <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                    {(meta.connectedContacts || []).map((cc) => {
                      const active = draft.ConnectedRoles.includes(cc.key);
                      return (
                        <label
                          key={cc.key}
                          className={cn(
                            "flex items-start gap-2 rounded-lg border px-2.5 py-2 cursor-pointer text-xs bg-card",
                            active ? "border-primary bg-primary/[0.06]" : "border-border hover:bg-muted/30",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={active}
                            onChange={() => setDraft((d) => ({ ...d, ConnectedRoles: toggleArr(d.ConnectedRoles, cc.key) }))}
                            className="mt-0.5"
                          />
                          <div className="min-w-0">
                            <p className="font-medium text-foreground">{cc.label}</p>
                            <p className="text-[10px] text-muted-foreground leading-snug">{cc.description}</p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <p className="text-xs font-semibold text-foreground mb-1.5">Whole Team Roles</p>
                  <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                    {options.roles.map((r) => {
                      const active = draft.RoleIds.includes(r.id);
                      return (
                        <label
                          key={r.id}
                          className={cn(
                            "flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 cursor-pointer text-xs bg-card",
                            active ? "border-primary bg-primary/[0.06]" : "border-border hover:bg-muted/30",
                          )}
                        >
                          <span className="flex items-center gap-2 font-medium text-foreground truncate">
                            <input
                              type="checkbox"
                              checked={active}
                              onChange={() => setDraft((d) => ({ ...d, RoleIds: toggleArr(d.RoleIds, r.id) }))}
                            />
                            <span className="truncate">{r.name}</span>
                          </span>
                          <span className="text-[10px] text-muted-foreground shrink-0">
                            {r.users} {r.users === 1 ? "person" : "people"}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <p className="text-xs font-semibold text-foreground">Specific People ({draft.UserIds.length})</p>
                    <div className="relative w-32">
                      <Search size={10} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
                      <input
                        value={userSearch}
                        onChange={(e) => setUserSearch(e.target.value)}
                        placeholder="Search name…"
                        className={cn(GRID_INPUT, "h-6 pl-6 text-[11px] bg-card")}
                      />
                    </div>
                  </div>
                  <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                    {filteredUsers.map((u) => {
                      const active = draft.UserIds.includes(u.id);
                      return (
                        <label
                          key={u.id}
                          className={cn(
                            "flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 cursor-pointer text-xs bg-card",
                            active ? "border-primary bg-primary/[0.06]" : "border-border hover:bg-muted/30",
                          )}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={active}
                              onChange={() => setDraft((d) => ({ ...d, UserIds: toggleArr(d.UserIds, u.id) }))}
                            />
                            <span className="truncate font-medium text-foreground">{u.name}</span>
                          </span>
                          <span className="inline-flex items-center gap-1 shrink-0" title={`Email: ${u.email || "None"} · Mobile: ${u.mobile || "None"}`}>
                            <Mail size={10} className={u.email ? "text-emerald-600" : "text-muted-foreground/30"} />
                            <Phone size={10} className={u.mobile ? "text-emerald-600" : "text-muted-foreground/30"} />
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Sub-Step B: Natural-Language Timing Builder */}
        <div className="space-y-3">
          <p className="text-xs font-semibold text-foreground">B · When should it start, how often, and when should it stop?</p>

          <div className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-3.5 text-xs">
            {/* Row 1: When to start */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-foreground w-28 shrink-0">1. Start sending:</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "same", label: "On the same day" },
                    { id: "after", label: "After X days" },
                    { id: "before", label: "Before X days" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => applyStartTiming(m.id, startDaysAbs)}
                    className={cn(
                      "rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                      startMode === m.id
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-card text-foreground hover:border-foreground/40",
                    )}
                  >
                    {m.label}
                  </button>
                ))}
                {startMode !== "same" && (
                  <div className="inline-flex items-center gap-1.5 ml-1">
                    <input
                      type="number"
                      min={1}
                      max={meta.limits.offset}
                      aria-label="Number of days"
                      value={startDaysAbs}
                      onChange={(e) => applyStartTiming(startMode, parseInt(e.target.value || "1", 10) || 1)}
                      className={cn(GRID_INPUT, "h-8 w-16 text-xs bg-card text-center font-semibold")}
                    />
                    <span className="text-muted-foreground">days {startMode}</span>
                  </div>
                )}
                <span className="text-muted-foreground">the</span>
                <select
                  aria-label="Count days from"
                  value={draft.StartFrom || ruleStartFrom}
                  onChange={(e) => setDraft({ ...draft, StartFrom: e.target.value })}
                  className={cn(GRID_INPUT, "h-8 w-auto pr-7 text-xs bg-card font-medium")}
                >
                  {(situation?.starts || [ruleStartFrom]).map((s) => (
                    <option key={s} value={s}>
                      {startLabel(meta, situation, s)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Row 2: How often */}
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border/60">
              <span className="font-semibold text-foreground w-28 shrink-0">2. Repeat:</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => applyRepeatMode("once")}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                    repeatMode === "once"
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card text-foreground hover:border-foreground/40",
                  )}
                >
                  Send just once
                </button>
                <button
                  type="button"
                  onClick={() => applyRepeatMode("repeat")}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                    repeatMode === "repeat"
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card text-foreground hover:border-foreground/40",
                  )}
                >
                  Repeat every few days
                </button>
                {repeatMode === "repeat" && (
                  <div className="inline-flex items-center gap-1.5 ml-1">
                    <span className="text-muted-foreground">every</span>
                    <input
                      type="number"
                      min={1}
                      max={meta.limits.repeat}
                      aria-label="Repeat every days"
                      value={draft.RepeatEveryDays ?? 1}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          RepeatEveryDays: Math.max(1, parseInt(e.target.value || "1", 10) || 1),
                        })
                      }
                      className={cn(GRID_INPUT, "h-8 w-16 text-xs bg-card text-center font-semibold")}
                    />
                    <span className="text-muted-foreground">day(s) (1 = daily, 3 = every 3 days)</span>
                  </div>
                )}
              </div>
            </div>

            {/* Row 3: When to stop */}
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border/60">
              <span className="font-semibold text-foreground w-28 shrink-0">3. Stop after:</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => applyStopMode("resolved")}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                    stopMode === "resolved"
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card text-foreground hover:border-foreground/40",
                  )}
                >
                  Keep reminding until solved / paid
                </button>
                <button
                  type="button"
                  onClick={() => applyStopMode("day")}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                    stopMode === "day"
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card text-foreground hover:border-foreground/40",
                  )}
                >
                  Stop after a specific day
                </button>
                {stopMode === "day" && (
                  <div className="inline-flex items-center gap-1.5 ml-1">
                    <span className="text-muted-foreground">Day</span>
                    <input
                      type="number"
                      min={-meta.limits.offset}
                      max={meta.limits.offset}
                      aria-label="Stop after day"
                      value={draft.UpToDays ?? 0}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          UpToDays: e.target.value === "" ? null : parseInt(e.target.value, 10) || 0,
                        })
                      }
                      className={cn(GRID_INPUT, "h-8 w-20 text-xs bg-card text-center font-semibold")}
                    />
                  </div>
                )}
                {!showAdvancedCap ? (
                  <button
                    type="button"
                    onClick={() => setShowAdvancedCap(true)}
                    className="text-[11px] text-primary hover:underline ml-2"
                  >
                    + Limit max messages
                  </button>
                ) : (
                  <div className="inline-flex items-center gap-1.5 ml-2">
                    <span className="text-muted-foreground">· Max messages:</span>
                    <input
                      type="number"
                      min={1}
                      max={meta.limits.max}
                      placeholder="Any"
                      aria-label="Maximum messages"
                      value={draft.MaxTimes ?? ""}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          MaxTimes: e.target.value === "" ? null : Math.max(1, parseInt(e.target.value, 10) || 1),
                        })
                      }
                      className={cn(GRID_INPUT, "h-8 w-16 text-xs bg-card text-center")}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Plain-English Live Summary Box */}
            <div className="rounded-lg border border-primary/25 bg-primary/[0.05] px-3.5 py-2.5 flex flex-col gap-1">
              <div className="flex items-start gap-2 text-xs text-foreground">
                <CalendarClock size={14} className="text-primary shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium">{plainSentence}</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Example dates starting today: <span className="font-medium text-foreground">{schedulePreview.dates.join(" → ")}{schedulePreview.truncated ? " …" : ""}</span>
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Sub-Step C: Channels & Message Text */}
        <div className="space-y-3">
          <p className="text-xs font-semibold text-foreground">C · Where to send &amp; what the message says</p>
          <div className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {(["Customer", "Staff"] as const)
                .filter((aud) => (aud === "Customer" ? showCustomer : showStaff))
                .map((aud) => (
                  <div key={aud} className="space-y-1.5">
                    <p className="text-[11px] font-medium text-muted-foreground">
                      {aud === "Customer" ? "Send to Customer via:" : "Send to Team via:"}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {(meta.channels[aud] || []).map((ch) => {
                        const row = draft.Channels.find((c) => c.Audience === aud && c.Channel === ch);
                        const on = !!row?.IsActive;
                        const Icon = channelIcon(ch);
                        const notReady = meta.ready?.[ch] && !meta.ready[ch].ready;
                        return (
                          <button
                            key={`${aud}:${ch}`}
                            type="button"
                            onClick={() => toggleChannel(aud, ch)}
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium bg-card transition-colors",
                              on
                                ? "border-primary bg-primary/10 text-primary"
                                : "border-border text-muted-foreground hover:text-foreground",
                            )}
                          >
                            <Icon size={13} />
                            <span>{channelLabel(meta, ch)}</span>
                            {on && <CheckIcon size={11} />}
                            {notReady && (
                              <span
                                className={cn("h-1.5 w-1.5 rounded-full bg-amber-500")}
                                title="Not connected yet in Communicator Setup"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
            </div>

            {warnings.length > 0 && (
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300 space-y-0.5">
                {warnings.map((w) => (
                  <p key={w} className="flex items-center gap-1.5">
                    <AlertTriangle size={12} className="shrink-0" />
                    <span>{w}</span>
                  </p>
                ))}
              </div>
            )}

            {activeChannels.length > 0 && resolvedFocus && (
              <div className="pt-2.5 border-t border-border space-y-2.5">
                {activeChannels.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-muted-foreground mr-1">Edit text for:</span>
                    {activeChannels.map((c) => {
                      const key = `${c.Audience}:${c.Channel}`;
                      const isCur = resolvedFocus.Audience === c.Audience && resolvedFocus.Channel === c.Channel;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setFocusedCh(key)}
                          className={cn(
                            "rounded-lg border px-2.5 py-1 text-xs font-medium",
                            isCur
                              ? "border-foreground bg-foreground text-card"
                              : "border-border bg-card text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {c.Audience === "Customer" ? "Customer" : "Team"} · {channelLabel(meta, c.Channel)}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-start">
                  <div className="lg:col-span-7 space-y-2.5">
                    {channelHasTitle(meta, resolvedFocus.Channel) && (
                      <GridFormField label="Heading / Subject">
                        <input
                          value={resolvedFocus.Title || ""}
                          onChange={(e) =>
                            patchChannel(resolvedFocus.Audience, resolvedFocus.Channel, { Title: e.target.value })
                          }
                          className={cn(GRID_INPUT, "h-8 text-xs bg-card")}
                          maxLength={200}
                        />
                      </GridFormField>
                    )}

                    <GridFormField
                      label="Message Text"
                      hint={
                        resolvedFocus.Channel === "SMS"
                          ? (() => {
                              const credits = smsParts(resolvedFocus.Body);
                              return `${resolvedFocus.Body.length} chars (${credits} SMS credit${credits === 1 ? "" : "s"})`;
                            })()
                          : `${resolvedFocus.Body.length}/1000`
                      }
                    >
                      <textarea
                        rows={3}
                        value={resolvedFocus.Body}
                        onChange={(e) =>
                          patchChannel(resolvedFocus.Audience, resolvedFocus.Channel, { Body: e.target.value })
                        }
                        maxLength={1000}
                        className={cn(GRID_INPUT, "h-auto py-2 text-xs bg-card")}
                      />
                    </GridFormField>

                    <div className="space-y-1">
                      <p className="text-[11px] text-muted-foreground">Click any detail below to insert it automatically:</p>
                      <div className="flex flex-wrap gap-1">
                        {(situation?.fields || []).map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => appendField(f)}
                            className="rounded border border-border bg-card px-2 py-0.5 text-[11px] text-foreground hover:border-primary hover:text-primary"
                          >
                            + {fieldFriendlyLabel(f)}
                          </button>
                        ))}
                      </div>
                    </div>

                    {resolvedFocus.Channel === "WhatsApp" && (
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          value={resolvedFocus.TemplateName || ""}
                          onChange={(e) =>
                            patchChannel(resolvedFocus.Audience, resolvedFocus.Channel, {
                              TemplateName: e.target.value || null,
                            })
                          }
                          placeholder="WhatsApp template name (optional)"
                          className={cn(GRID_INPUT, "h-8 text-xs bg-card")}
                        />
                        <input
                          value={resolvedFocus.TemplateLanguage || ""}
                          onChange={(e) =>
                            patchChannel(resolvedFocus.Audience, resolvedFocus.Channel, {
                              TemplateLanguage: e.target.value || null,
                            })
                          }
                          placeholder="Language code (e.g. en)"
                          className={cn(GRID_INPUT, "h-8 text-xs bg-card")}
                        />
                      </div>
                    )}
                  </div>

                  <div className="lg:col-span-5 rounded-xl border border-border bg-card p-3.5 space-y-1.5 shadow-sm">
                    <span className="text-[11px] font-semibold text-primary flex items-center gap-1.5">
                      <Eye size={12} />
                      {liveFacts ? `What they will read (e.g. ${liveFacts.BookingNo})` : "Example of what they will read"}
                    </span>
                    {resolvedFocus.Title && (
                      <p className="text-xs font-semibold text-foreground">{fill(resolvedFocus.Title, facts)}</p>
                    )}
                    <p className="text-xs text-muted-foreground whitespace-pre-line leading-relaxed">{fill(resolvedFocus.Body, facts)}</p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {err && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive font-medium">
            {err}
          </div>
        )}

        <div className="flex items-center gap-2 pt-1">
          <button type="button" onClick={validateAndConfirm} className={GRID_BTN_BRAND}>
            <CheckIcon size={13} /> Done
          </button>
          <button type="button" onClick={onCancel} className={GRID_BTN}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};

// ── Single Centralized Step-by-Step Rule Setup (matching ApprovalSetup simplicity) ─────────────────────────────

export const RuleStudio: React.FC<{
  meta: Meta;
  options: Options;
  allRules: Rule[];
  rule?: Rule;
  duplicate?: boolean;
  lastConditionKey?: string | null;
  onManageConditions?: () => void;
  onSendBooking?: (bookingId: number, ruleId?: number | null) => void;
  onRunNow?: (ruleId: number) => void;
  onClose: () => void;
  onSaved: (saved: Rule & { requiresPreview?: boolean; activated?: boolean }) => void;
}> = ({ meta, options, rule, duplicate, lastConditionKey, onManageConditions, onSendBooking, onRunNow, onClose, onSaved }) => {
  const initialSitKey = rule?.Situation || meta.situations[0]?.key || "";
  const initialSit = meta.situations.find((s) => s.key === initialSitKey) || meta.situations[0];

  const [name, setName] = useState(() => (rule ? `${rule.Name}${duplicate ? " (copy)" : ""}` : ""));
  const [situationKey, setSituationKey] = useState(initialSitKey);
  const [projectId, setProjectId] = useState(rule?.ProjectId != null ? String(rule.ProjectId) : "");
  const [notes, setNotes] = useState(rule?.Notes || "");
  const [useSendWindow, setUseSendWindow] = useState(!!(rule?.SendFrom || rule?.SendUntil));
  const [sendFrom, setSendFrom] = useState(rule?.SendFrom || "09:00");
  const [sendUntil, setSendUntil] = useState(rule?.SendUntil || "19:00");
  const [catFilter, setCatFilter] = useState<string>("all");

  const [routines, setRoutines] = useState<Routine[]>(() =>
    rule ? legacyRuleToRoutines(rule) : [createBlankRoutine(meta, initialSit, 0)],
  );
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [addingNew, setAddingNew] = useState(false);

  const [check, setCheck] = useState<Check | null>(null);
  const [checking, setChecking] = useState(false);
  const [showLiveMatches, setShowLiveMatches] = useState(false);
  const [showFullCheck, setShowFullCheck] = useState(false);
  const [testingMe, setTestingMe] = useState(false);
  const [saving, setSaving] = useState(false);
  const [persistedId, setPersistedId] = useState<number | null>(() => (!duplicate && rule?.Id ? rule.Id : null));

  const sit = useMemo(
    () => meta.situations.find((s) => s.key === situationKey) || meta.situations[0],
    [meta.situations, situationKey],
  );
  const defaultStartFrom = sit?.starts?.[0] || "BookingDate";

  const categories = useMemo(
    () => ["all", ...new Set(meta.situations.map((s) => s.category || "General"))],
    [meta.situations],
  );

  const situationOptions = useMemo(() => {
    const list =
      catFilter === "all"
        ? meta.situations
        : meta.situations.filter((s) => (s.category || "General") === catFilter);
    return list.map((s) => ({
      value: s.key,
      label: s.category && catFilter === "all" ? `${s.label} · ${s.category}` : s.label,
    }));
  }, [meta.situations, catFilter]);

  const handleSituationChange = (nextKey: string) => {
    const prevSit = sit;
    setSituationKey(nextKey);
    setCheck(null);
    const nextSit = meta.situations.find((s) => s.key === nextKey);
    const nextStart = nextSit?.starts?.[0] || "BookingDate";
    if (!rule && (!name.trim() || meta.situations.some((s) => s.label === name.trim())) && nextSit) {
      setName(nextSit.label);
    }
    const allowedFields = new Set(nextSit?.fields || []);
    const stripInvalidTags = (text: string) =>
      text.replace(/\{(\w+)\}/g, (all, k) => (allowedFields.size === 0 || allowedFields.has(k) ? all : k));
    let strippedAny = false;
    setRoutines((prev) =>
      prev.map((rt) => ({
        ...rt,
        StartFrom: nextSit?.starts?.includes(rt.StartFrom) ? rt.StartFrom : nextStart,
        Channels: rt.Channels.map((c) => {
          const oldDef = defaultChannelDraft(prevSit, c.Audience, c.Channel, meta, c.IsActive);
          const nextDef = defaultChannelDraft(nextSit, c.Audience, c.Channel, meta, c.IsActive);
          const isUnmodified = c.Body === oldDef.Body && (c.Title || "") === (oldDef.Title || "");
          if (isUnmodified) {
            return { ...c, Title: nextDef.Title, Body: nextDef.Body };
          }
          const cleanBody = stripInvalidTags(c.Body);
          const cleanTitle = c.Title ? stripInvalidTags(c.Title) : c.Title;
          if (cleanBody !== c.Body || cleanTitle !== c.Title) strippedAny = true;
          return { ...c, Title: cleanTitle, Body: cleanBody };
        }),
      })),
    );
    if (strippedAny) {
      toast.message("Updated message wording to match fields available in this case.");
    }
  };

  const prevLastCondRef = useRef<string | null | undefined>(lastConditionKey);
  useEffect(() => {
    if (prevLastCondRef.current === lastConditionKey) return;
    prevLastCondRef.current = lastConditionKey;
    if (!lastConditionKey) return;
    const found = meta.situations.find((s) => s.key === lastConditionKey);
    if (found) {
      setCatFilter("all");
      handleSituationChange(found.key);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastConditionKey, meta.situations]);

  const buildPayload = (forDraftCheck = false, requestedActive = true) => ({
    Id: persistedId ?? undefined,
    Name: name.trim() || (forDraftCheck ? sit?.label || "Preview Check" : ""),
    Situation: situationKey,
    StartFrom: (routines.find((rt) => rt.IsActive !== false) || routines[0])?.StartFrom || defaultStartFrom,
    ProjectId: projectId ? Number(projectId) : null,
    SendFrom: useSendWindow ? sendFrom : "",
    SendUntil: useSendWindow ? sendUntil : "",
    Notes: notes.trim() || null,
    IsActive: requestedActive,
    Routines: routines.map((rt, i) => ({
      SortOrder: i + 1,
      Label: rt.Label,
      TargetType: rt.TargetType,
      ConnectedRoles: rt.TargetType === "Customer" ? [] : rt.ConnectedRoles,
      RoleIds: rt.TargetType === "Customer" ? [] : rt.RoleIds,
      UserIds: rt.TargetType === "Customer" ? [] : rt.UserIds,
      StartFrom: rt.StartFrom || defaultStartFrom,
      OffsetDays: Number(rt.OffsetDays || 0),
      RepeatEveryDays: rt.RepeatEveryDays,
      MaxTimes: rt.MaxTimes,
      UpToDays: rt.UpToDays,
      Channels: rt.Channels.filter((c) => {
        if (!c.IsActive) return false;
        if (c.Audience === "Customer" && rt.TargetType === "UsersRoles") return false;
        if (c.Audience === "Staff" && rt.TargetType === "Customer") return false;
        return true;
      }),
      IsActive: rt.IsActive !== false,
    })),
  });

  const checkSignature = useMemo(
    () =>
      JSON.stringify({
        s: situationKey,
        p: projectId,
        w: useSendWindow ? [sendFrom, sendUntil] : null,
        r: routines.map((rt) => ({
          act: rt.IsActive !== false,
          t: rt.TargetType,
          c: rt.ConnectedRoles,
          ro: rt.RoleIds,
          u: rt.UserIds,
          sf: rt.StartFrom,
          o: rt.OffsetDays,
          rep: rt.RepeatEveryDays,
          m: rt.MaxTimes,
          up: rt.UpToDays,
          ch: rt.Channels.filter((c) => c.IsActive).map((c) => `${c.Audience}:${c.Channel}:${c.Body}:${c.Title}`),
        })),
      }),
    [situationKey, projectId, useSendWindow, sendFrom, sendUntil, routines],
  );

  const runLiveCheck = async (silent = false) => {
    setChecking(true);
    try {
      const res = await sendApi(`${API}/check`, "POST", buildPayload(true, true), { skipRefresh: true, skipActivityLog: true });
      setCheck(res);
    } catch (e: any) {
      if (!silent) toast.error(translateError(e.message));
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (editingIdx !== null || addingNew) return;
    const t = setTimeout(() => {
      runLiveCheck(true);
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkSignature, editingIdx, addingNew]);

  const sendTestToMe = async () => {
    const firstActiveChannels = routines.flatMap((rt) =>
      rt.IsActive === false ? [] : rt.Channels.filter((c) => c.IsActive).map((c) => ({ ...c })),
    );
    if (!firstActiveChannels.length) {
      toast.error("Turn on at least one active channel before sending a test.");
      return;
    }
    setTestingMe(true);
    try {
      const res = await sendApi(`${API}/test-send`, "POST", {
        name: name.trim() || sit?.label || "Reminder test",
        situation: situationKey,
        channels: firstActiveChannels.slice(0, 6),
      }, { skipRefresh: true, skipActivityLog: true });
      const sent = (res.results || []).filter((r: any) => r.status === "Sent").length;
      toast.success(`Test sent on ${sent} channel${sent === 1 ? "" : "s"} to your account.`);
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setTestingMe(false);
    }
  };

  const handleSave = async (activateNow: boolean) => {
    if (!name.trim()) {
      toast.error("Give this reminder plan a name in Step 1.");
      return;
    }
    if (editingIdx !== null || addingNew) {
      toast.warning("Click Done (or Cancel) on the schedule you are editing before saving.");
      return;
    }
    if (routines.length === 0 || !routines.some((rt) => rt.IsActive !== false)) {
      toast.error("Keep at least one active reminder schedule.");
      return;
    }
    setSaving(true);
    try {
      const body = buildPayload(false, activateNow);
      const isEdit = persistedId != null;
      const saved = await sendApi(
        isEdit ? `${API}/rules/${persistedId}` : `${API}/rules`,
        isEdit ? "PUT" : "POST",
        body,
      );
      const targetId: number | null = saved?.id ?? persistedId;
      if (targetId != null && persistedId == null) setPersistedId(targetId);

      let activated = false;
      if (activateNow && targetId != null) {
        try {
          await sendApi(`${API}/check`, "POST", { ruleId: targetId, authorize: true });
          await sendApi(`${API}/rules/${targetId}/active`, "PATCH", { IsActive: true });
          activated = true;
        } catch (actErr: any) {
          toast.warning(`Saved "${body.Name}" as Off, but couldn't switch it on: ${translateError(actErr.message)}`);
        }
      }
      const listRes = await sendApi(`${API}/rules`, "GET").catch(() => null);
      const savedRule =
        listRes?.rules?.find((r: Rule) => r.Id === targetId) ||
        ({
          ...(rule || {}),
          Id: targetId || 0,
          Name: body.Name,
          Situation: body.Situation,
          SituationLabel: sit?.label || body.Situation,
          ProjectId: body.ProjectId,
          StartFrom: body.StartFrom,
          OffsetDays: body.Routines[0]?.OffsetDays ?? 0,
          RepeatEveryDays: body.Routines[0]?.RepeatEveryDays ?? null,
          MaxTimes: body.Routines[0]?.MaxTimes ?? null,
          EscalateAfterDays: null,
          NotifyBookingOwner: false,
          Notes: body.Notes,
          IsActive: activated,
          SendFrom: body.SendFrom || null,
          SendUntil: body.SendUntil || null,
          Recipients: [],
          Channels: body.Routines.flatMap((rt) => rt.Channels),
          Routines: routines,
          Activity: { Sends30: 0, Sent30: 0, LastSentAt: null },
        } as Rule);
      toast.success(activated ? `Reminder "${body.Name}" saved and switched ON` : `Reminder "${body.Name}" saved as Off`);
      onSaved({ ...savedRule, requiresPreview: !activated && !!saved.requiresPreview, activated });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setSaving(false);
    }
  };

  const toggleRoutineActive = (idx: number) => {
    const activeCount = routines.filter((r) => r.IsActive !== false).length;
    const isCurrentlyOn = routines[idx]?.IsActive !== false;
    if (isCurrentlyOn && activeCount <= 1) {
      toast.message("At least one schedule must remain Active in this plan.");
      return;
    }
    setRoutines((prev) => prev.map((rt, i) => (i === idx ? { ...rt, IsActive: !isCurrentlyOn } : rt)));
  };

  const moveRoutine = (idx: number, dir: -1 | 1) => {
    const next = [...routines];
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= next.length) return;
    [next[idx], next[targetIdx]] = [next[targetIdx], next[idx]];
    setRoutines(next);
  };

  const duplicateRoutine = (idx: number) => {
    const src = routines[idx];
    const copy: Routine = {
      ...src,
      Id: undefined,
      Label: `${src.Label} (copy)`,
      Channels: src.Channels.map((c) => ({ ...c })),
      ConnectedRoles: [...src.ConnectedRoles],
      RoleIds: [...src.RoleIds],
      UserIds: [...src.UserIds],
    };
    setRoutines((prev) => [...prev, copy]);
    setEditingIdx(routines.length);
    setAddingNew(false);
  };

  const realSampleFacts = useMemo(() => {
    const first = check?.matchedPreview?.[0];
    if (!first) return null;
    return {
      BookingNo: first.bookingNo,
      CustomerName: first.customer,
      Project: first.project || "",
      Unit: first.unit || "",
      ...(first.amount ? { Amount: first.amount } : {}),
      ...(first.milestone ? { Milestone: first.milestone } : {}),
      ...(first.daysElapsed != null ? { DaysSinceStart: first.daysElapsed } : {}),
    };
  }, [check]);

  const step1Done = !!name.trim();
  const step2Done = !!situationKey;
  const step3Done = routines.some((rt) => rt.IsActive !== false) && editingIdx === null && !addingNew;

  const guidedNextMessage = !step1Done
    ? "Step 1 of 3: Enter a name for this reminder plan"
    : editingIdx !== null || addingNew
      ? "Click Done on the schedule you are editing to continue"
      : !step3Done
        ? "Keep at least one active schedule in Step 3"
        : "All 3 steps complete — ready to save";

  return (
    <div className="rounded-xl border border-foreground/25 bg-card shadow-sm overflow-hidden">
      {/* Header matching ApprovalSetup ConfigForm + Beginner 1-2-3 Step Progress */}
      <div className="px-6 py-4 border-b border-border bg-muted/20 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Reminder Plan Setup</p>
            <h2 className="font-heading text-base font-bold text-foreground">
              {rule ? (duplicate ? `Copy reminder plan: ${rule.Name}` : `Edit reminder plan: ${rule.Name}`) : "Create a new reminder plan"}
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Follow the 3 simple steps below — it takes under a minute.
            </p>
          </div>
          <button type="button" onClick={onClose} className={cn(GRID_BTN, "h-8 px-3.5")}>
            <ArrowLeft size={13} /> Back to Plans
          </button>
        </div>

        {/* Beginner Progress Strip */}
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {[
            { num: 1, label: "Name & Hours", done: step1Done },
            { num: 2, label: "Which Case?", done: step2Done },
            { num: 3, label: "Who & How Often", done: step3Done },
          ].map((st, idx) => (
            <React.Fragment key={st.num}>
              {idx > 0 && <span className="text-muted-foreground/50">→</span>}
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium",
                  st.done
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-border bg-card text-foreground",
                )}
              >
                {st.done ? <CheckIcon size={10} /> : <span className="font-bold">{st.num}.</span>}
                <span>{st.label}</span>
              </span>
            </React.Fragment>
          ))}
        </div>
      </div>

      {/* Centralized Vertical FormSteps 1 -> 2 -> 3 */}
      <div className="p-6">
        {/* STEP 1 */}
        <FormStep
          number={1}
          done={step1Done}
          title="Give this reminder plan a clear name"
          subtitle="Choose a name your team recognizes easily, which project it applies to, and optional office hours."
        >
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 max-w-4xl">
            <GridFormField label="Plan Name" required>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Overdue Payment Reminder"
                className={cn(GRID_INPUT, "h-9 text-xs")}
              />
            </GridFormField>

            <GridFormField label="Applies To Project">
              <SearchableSelect
                value={projectId}
                onChange={setProjectId}
                options={[
                  { value: "", label: "All projects" },
                  ...options.projects.map((p) => ({ value: String(p.id), label: p.name })),
                ]}
                placeholder="All projects"
                searchPlaceholder="Search projects…"
                className="h-9 text-xs"
              />
            </GridFormField>

            <GridFormField label="Note for Team (optional)">
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Short note (optional)"
                className={cn(GRID_INPUT, "h-9 text-xs")}
              />
            </GridFormField>
          </div>

          <div className="flex flex-wrap items-center gap-2 mt-3.5 text-xs">
            <span className="font-medium text-muted-foreground">When can messages go out?</span>
            <button
              type="button"
              onClick={() => setUseSendWindow(false)}
              className={cn(
                "rounded-full border px-3 py-1 text-[11px] font-medium transition-colors",
                !useSendWindow ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              Anytime (day or night)
            </button>
            <button
              type="button"
              onClick={() => setUseSendWindow(true)}
              className={cn(
                "rounded-full border px-3 py-1 text-[11px] font-medium transition-colors",
                useSendWindow ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              Only during office hours
            </button>
            {useSendWindow && (
              <div className="flex items-center gap-1.5">
                <input
                  type="time"
                  value={sendFrom}
                  onChange={(e) => setSendFrom(e.target.value)}
                  className={cn(GRID_INPUT, "h-7 w-24 text-xs")}
                />
                <span>to</span>
                <input
                  type="time"
                  value={sendUntil}
                  onChange={(e) => setSendUntil(e.target.value)}
                  className={cn(GRID_INPUT, "h-7 w-24 text-xs")}
                />
                <span className="text-[11px] text-muted-foreground">(IST)</span>
              </div>
            )}
          </div>
        </FormStep>

        {/* STEP 2 */}
        <FormStep
          number={2}
          done={step2Done}
          title="Which CRM issue should trigger this reminder?"
          subtitle="Pick any booking, payment, legal, or handover situation below — we show how many live bookings match right away."
        >
          <div className="space-y-3 max-w-4xl">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {categories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCatFilter(cat)}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                      catFilter === cat
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-card text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {cat === "all" ? "All categories" : cat}
                  </button>
                ))}
              </div>
              {onManageConditions && (
                <button type="button" onClick={onManageConditions} className={cn(GRID_BTN, "h-7 px-2.5 text-[11px]")}>
                  <Sparkles size={11} /> Manage Custom Cases
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
              <div className="md:col-span-6">
                <SearchableSelect
                  value={situationKey}
                  onChange={handleSituationChange}
                  options={situationOptions}
                  placeholder="Choose what happened…"
                  searchPlaceholder="Search cases…"
                  className="h-9 text-xs"
                />
              </div>
              {sit && (
                <div className="md:col-span-6 rounded-lg border border-border bg-muted/20 px-3.5 py-2.5 text-xs">
                  <p className="font-medium text-foreground">{sit.description}</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Can count days from: {sit.starts.map((s) => startLabel(meta, sit, s)).join(", ")}
                  </p>
                </div>
              )}
            </div>

            {/* Compact Live Match Summary */}
            <div className="rounded-lg border border-border bg-primary/[0.04] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-muted-foreground">Matching right now:</span>
                <span className={cn(NUM, "font-bold text-foreground")}>
                  {checking && !check
                    ? "Checking…"
                    : `${(check?.pending ?? 0).toLocaleString("en-IN")} open ${(check?.pending ?? 0) === 1 ? "booking" : "bookings"}`}
                </span>
                <span className="text-muted-foreground">·</span>
                <span className="text-muted-foreground">Ready to send today:</span>
                <span className={cn(NUM, "font-semibold text-foreground")}>
                  {checking && !check
                    ? "…"
                    : `${(check?.toSend ?? 0).toLocaleString("en-IN")} ${(check?.toSend ?? 0) === 1 ? "message" : "messages"}`}
                </span>
              </div>
              {(check?.matchedPreview?.length || 0) > 0 && (
                <button
                  type="button"
                  onClick={() => setShowLiveMatches((v) => !v)}
                  className="text-[11px] font-semibold text-primary hover:underline inline-flex items-center gap-1"
                >
                  {showLiveMatches
                    ? "Hide matched bookings"
                    : `Inspect ${Math.min(8, check?.pending || 0)} matching ${(check?.pending || 0) === 1 ? "booking" : "bookings"}`}
                  {showLiveMatches ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>
              )}
            </div>

            {showLiveMatches && check?.matchedPreview && check.matchedPreview.length > 0 && (
              <div className="rounded-lg border border-border bg-card divide-y divide-border overflow-hidden text-xs">
                {check.matchedPreview.map((m) => (
                  <div key={m.bookingId} className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <Link to={`/crm/bookings?view=${m.bookingId}`} className={cn(NUM, "font-semibold text-primary hover:underline")}>
                        {m.bookingNo}
                      </Link>
                      <span className="text-foreground"> · {m.customer}</span>
                      {(m.project || m.unit) && (
                        <span className="text-muted-foreground"> · {[m.project, m.unit].filter(Boolean).join(" ")}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                      {m.amount && <span className="font-semibold text-foreground">{m.amount}</span>}
                      {m.daysElapsed != null && <span>Day {m.daysElapsed} elapsed</span>}
                      {onSendBooking && (
                        <button
                          type="button"
                          onClick={() => onSendBooking(m.bookingId, persistedId)}
                          className={cn(GRID_BTN, "h-6 px-2 text-[11px]")}
                        >
                          <Send size={10} /> Send Manually
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </FormStep>

        {/* STEP 3 */}
        <FormStep
          number={3}
          done={step3Done}
          title="Who gets notified, after how many days, and on what schedule?"
          subtitle="Click Edit on the schedule below to set who receives it and how often — or add separate schedules (e.g. one for the customer every 3 days, another daily for the salesperson)."
          isLast
        >
          <div className="space-y-2.5 max-w-4xl">
            {routines.map((rt, idx) => {
              if (editingIdx === idx) {
                return (
                  <RoutineRowEditor
                    key={idx}
                    index={idx}
                    initial={rt}
                    meta={meta}
                    options={options}
                    situation={sit}
                    ruleStartFrom={defaultStartFrom}
                    liveFacts={realSampleFacts}
                    onConfirm={(next) => {
                      setRoutines((prev) => prev.map((x, i) => (i === idx ? next : x)));
                      setEditingIdx(null);
                    }}
                    onCancel={() => setEditingIdx(null)}
                  />
                );
              }

              const who = recipientBadgesForRoutine(rt, meta, options);
              const fire = computeFireDays(rt.OffsetDays, rt.RepeatEveryDays, rt.UpToDays, rt.MaxTimes);
              const showCust = rt.TargetType === "Customer" || rt.TargetType === "Both";
              const showStaff = rt.TargetType === "UsersRoles" || rt.TargetType === "Both";
              const chs = rt.Channels.filter(
                (c) => c.IsActive && ((c.Audience === "Customer" && showCust) || (c.Audience === "Staff" && showStaff)),
              );
              const warnings = audienceContactCheck({ ...rt, Channels: chs }, options, meta.ready, meta);
              const isOn = rt.IsActive !== false;

              return (
                <div key={idx} className="flex items-stretch gap-3">
                  <div className="flex flex-col items-center w-8 shrink-0">
                    {idx > 0 && <div className="w-px h-2.5 bg-foreground/30" />}
                    <div
                      className={cn(
                        "w-8 h-8 rounded-full text-xs font-bold flex items-center justify-center",
                        isOn ? "bg-foreground text-card" : "bg-muted text-muted-foreground border border-border",
                      )}
                    >
                      {idx + 1}
                    </div>
                    {idx < routines.length - 1 && <div className="w-px flex-1 bg-foreground/30 mt-1" />}
                  </div>

                  <div
                    className={cn(
                      "flex-1 rounded-xl border border-border bg-background/70 p-4 hover:border-foreground/35 transition-colors mb-1 space-y-2",
                      !isOn && "opacity-65",
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">{rt.Label}</span>
                          {!isOn && <GridToneMark text="Off" tone="draft" />}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          <strong className="text-foreground">To:</strong> {who.join(", ") || "None"} ·{" "}
                          <strong className="text-foreground">When:</strong> {describeRoutineSchedule(rt, meta, sit)} ·{" "}
                          <strong className="text-foreground">Via:</strong>{" "}
                          {chs.map((c) => `${c.Audience === "Customer" ? "" : "Team "}${channelLabel(meta, c.Channel)}`).join(", ") || "None"}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {isOn
                            ? `Next dates: ${fire.dates.join(" → ")}${fire.truncated ? " …" : ""} (${fire.stopText})`
                            : "This schedule is currently paused"}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleRoutineActive(idx)}
                          className={cn(
                            "h-7 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors",
                            isOn
                              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                              : "border-border bg-muted text-muted-foreground hover:text-foreground",
                          )}
                          title={isOn ? "Pause this schedule" : "Turn this schedule back on"}
                        >
                          {isOn ? "On" : "Off"}
                        </button>
                        {idx > 0 && (
                          <button type="button" onClick={() => moveRoutine(idx, -1)} className={cn(GRID_BTN, "h-7 w-7 px-0")} title="Move up">
                            <ArrowUp size={12} />
                          </button>
                        )}
                        {idx < routines.length - 1 && (
                          <button type="button" onClick={() => moveRoutine(idx, 1)} className={cn(GRID_BTN, "h-7 w-7 px-0")} title="Move down">
                            <ArrowDown size={12} />
                          </button>
                        )}
                        <button type="button" onClick={() => duplicateRoutine(idx)} className={cn(GRID_BTN, "h-7 px-2")} title="Duplicate">
                          <Copy size={11} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAddingNew(false);
                            setEditingIdx(idx);
                          }}
                          className={cn(GRID_BTN, "h-7 px-2.5")}
                        >
                          <Pencil size={11} /> Edit
                        </button>
                        {routines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setRoutines((prev) => prev.filter((_, i) => i !== idx))}
                            className={cn(GRID_BTN, "h-7 w-7 px-0 hover:text-destructive")}
                            title="Delete"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>

                    {warnings.length > 0 && (
                      <div className="rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                        <AlertTriangle size={12} className="shrink-0" />
                        <span>{warnings.join(" · ")}</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {addingNew ? (
              <RoutineRowEditor
                index={routines.length}
                isNew
                initial={createBlankRoutine(meta, sit, routines.length)}
                meta={meta}
                options={options}
                situation={sit}
                ruleStartFrom={defaultStartFrom}
                liveFacts={realSampleFacts}
                onConfirm={(next) => {
                  setRoutines((prev) => [...prev, next]);
                  setAddingNew(false);
                }}
                onCancel={() => setAddingNew(false)}
              />
            ) : editingIdx === null ? (
              <div className="pl-11 pt-1">
                <button
                  type="button"
                  onClick={() => setAddingNew(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-foreground/35 px-3.5 py-2 text-xs font-semibold text-foreground hover:border-primary hover:text-primary"
                >
                  <Plus size={13} /> {routines.length === 0 ? "Add first schedule" : "Add another person or team schedule"}
                </button>
              </div>
            ) : null}

            {/* Expandable Full Live Preview */}
            <div className="pt-4 space-y-2.5 pl-0 sm:pl-11">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    runLiveCheck(false);
                    setShowFullCheck(true);
                  }}
                  disabled={checking}
                  className={cn(GRID_BTN, "h-8 px-3")}
                >
                  <RefreshCw size={12} className={checking ? "animate-spin" : ""} /> Check Who Gets This ({check?.toSend ?? 0} ready)
                </button>
                <button type="button" onClick={sendTestToMe} disabled={testingMe} className={cn(GRID_BTN, "h-8 px-3")}>
                  <Send size={12} /> {testingMe ? "Sending…" : "Test Send to Myself"}
                </button>
                {persistedId != null && rule?.IsActive && onRunNow && (
                  <button
                    type="button"
                    onClick={() => onRunNow(persistedId)}
                    className={cn(GRID_BTN, "h-8 px-3")}
                    title="Run automatic scheduler right now for this plan"
                  >
                    <RefreshCw size={12} /> Send Due Now
                  </button>
                )}
              </div>
              {check && !check.withinHours && check.toSend > 0 && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                  <ShieldAlert size={13} />
                  <span>Scheduled outside working hours ({describeHours(check.hours.from, check.hours.until)}). Messages send once hours open.</span>
                </div>
              )}
              {showFullCheck && check && (
                <div className="rounded-xl border border-border bg-muted/15 p-3.5">
                  <CheckPanel
                    c={check}
                    meta={meta}
                    onSendBooking={onSendBooking ? (bid) => onSendBooking(bid, persistedId) : undefined}
                  />
                </div>
              )}
            </div>
          </div>
        </FormStep>
      </div>

      {/* Footer matching ApprovalSetup with Clear Next-Step Guidance */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t border-border bg-muted/20">
        <div className="text-xs text-muted-foreground flex items-center gap-2">
          <GridToneMark
            tone={step1Done && step3Done ? "done" : "waiting"}
            text={step1Done && step3Done ? "Ready" : "Incomplete"}
          />
          <span>{guidedNextMessage}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onClose} className={cn(GRID_BTN, "h-9 px-4")}>
            Discard
          </button>
          <button type="button" onClick={() => handleSave(false)} disabled={saving} className={cn(GRID_BTN, "h-9 px-4")}>
            Save as Draft (Off)
          </button>
          <button type="button" onClick={() => handleSave(true)} disabled={saving} className={cn(GRID_BTN_BRAND, "h-9 px-5")}>
            <CheckCircle2 size={14} /> {saving ? "Saving…" : "Save & Turn On"}
          </button>
        </div>
      </div>
    </div>
  );
};
