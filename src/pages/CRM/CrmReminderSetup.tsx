// CRM -> Setup -> Reminder Setup: operational control center for automated reminders, live delivery queue,
// send logs, daily breakdown, and booking pauses.
import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BellRing,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Eye,
  FileSpreadsheet,
  FileText,
  History,
  Layers,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  X,
} from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import {
  CrmAppPage,
  CrmRowMenu,
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GRID_INPUT,
  GridSearch,
  GridTabs,
  GridToneMark,
} from "@/components/crm/CrmDataTable";
import { DateInput } from "@/components/ui/date-input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { usePageRights } from "@/hooks/usePageRights";
import { exportToXlsx } from "@/lib/export";
import { translateError } from "@/lib/translateError";
import { cn } from "@/lib/utils";
import {
  API,
  channelLabel,
  communicatorRoute,
  describeHours,
  describeRoutineSchedule,
  fmtDay,
  fmtTime,
  getJson,
  legacyRuleToRoutines,
  NUM,
  PAGE_KEY,
  recipientSummary,
  reminderHealth,
  sendApi,
  statusLabel,
  statusTone,
  VALID_TABS,
  type InitialPause,
  type Meta,
  type Options,
  type Rule,
  type SchedulerStatus,
  type TabKey,
} from "./reminders/types";
import { RuleStudio } from "./reminders/RuleStudio";
import { ConditionStudio } from "./reminders/ConditionStudio";
import {
  BookingReminders,
  CaseBookingPickerDialog,
  ConfirmDialog,
  PauseDialog,
  RuleHistoryModal,
  SendReminderDialog,
} from "./reminders/Dialogs";

export { BookingReminders, SendReminderDialog };

const Th: React.FC<{ children?: React.ReactNode; right?: boolean }> = ({ children, right }) => (
  <th
    className={cn(
      "px-3.5 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground whitespace-nowrap bg-muted/40 border-b border-border",
      right ? "text-right" : "text-left",
    )}
  >
    {children}
  </th>
);

const EmptyRow: React.FC<{ cols: number; text: string }> = ({ cols, text }) => (
  <tr>
    <td colSpan={cols} className="px-4 py-12 text-center text-xs text-muted-foreground">
      {text}
    </td>
  </tr>
);

const QueryErrorBanner: React.FC<{ error: unknown; onRetry: () => void }> = ({ error, onRetry }) => (
  <div className="rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive flex flex-wrap items-center justify-between gap-2">
    <span>{translateError((error as Error)?.message || "Could not load data.")}</span>
    <button type="button" onClick={onRetry} className={cn(GRID_BTN, "h-7 px-2.5")}>
      <RefreshCw size={12} /> Retry
    </button>
  </div>
);

const CrmReminderSetup: React.FC = () => {
  const rights = usePageRights(PAGE_KEY);
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab") as TabKey | null;
  const activeTab: TabKey = rawTab && VALID_TABS.has(rawTab) ? rawTab : "plans";

  const [days, setDays] = useState(30);
  const [dailyProject, setDailyProject] = useState("");
  const [pauseHistoryOnly, setPauseHistoryOnly] = useState(false);
  const [pauseSearch, setPauseSearch] = useState("");
  const [planSearch, setPlanSearch] = useState("");
  const [planState, setPlanState] = useState<"all" | "on" | "off" | "preview">("all");
  const [planSit, setPlanSit] = useState("");
  const [planProject, setPlanProject] = useState("");
  const [dialog, setDialog] = useState<
    | { kind: "rule"; rule?: Rule; duplicate?: boolean }
    | { kind: "pause"; initial?: InitialPause }
    | { kind: "confirm"; rule: Pick<Rule, "Id" | "Name"> & { IsActive?: boolean }; action: "run" | "on" | "check"; fromSave?: boolean }
    | { kind: "history"; rule: Pick<Rule, "Id" | "Name"> }
    | { kind: "pick-booking"; rule?: Rule }
    | { kind: "send"; bookingId: number; ruleId?: number | null }
    | null
  >(null);
  const [showConditions, setShowConditions] = useState(false);
  const [lastConditionKey, setLastConditionKey] = useState<string | null>(null);

  const [logFilter, setLogFilter] = useState({ ruleId: "", projectId: "", status: "", channel: "", from: "", to: "", q: "", page: 1 });
  const [liveFilter, setLiveFilter] = useState({ ruleId: "", projectId: "", problemsOnly: false, escalatedOnly: false, q: "", page: 1 });
  const [running, setRunning] = useState<number | "all" | null>(null);
  const [resendingBatch, setResendingBatch] = useState(false);

  const setTab = (tab: TabKey) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("tab", tab);
        return next;
      },
      { replace: true },
    );
  };

  const { data: meta } = useQuery<Meta>({ queryKey: [PAGE_KEY, "meta"], queryFn: () => getJson(`${API}/situations`), staleTime: 300_000 });
  const { data: options } = useQuery<Options>({ queryKey: [PAGE_KEY, "options"], queryFn: () => getJson(`${API}/options`), staleTime: 300_000 });
  const schedulerQ = useQuery<SchedulerStatus>({
    queryKey: [PAGE_KEY, "scheduler"],
    queryFn: () => getJson(`${API}/scheduler`),
    refetchInterval: 60_000,
    retry: false,
  });
  const rulesQ = useQuery<{ rules: Rule[] }>({ queryKey: [PAGE_KEY, "rules"], queryFn: () => getJson(`${API}/rules`) });
  const dailyQ = useQuery<{ rows: any[]; today?: string }>({
    queryKey: [PAGE_KEY, "daily", days, dailyProject],
    queryFn: () => getJson(`${API}/daily?days=${days}${dailyProject ? `&projectId=${dailyProject}` : ""}`),
  });
  const pausesQ = useQuery<{ rows: any[] }>({ queryKey: [PAGE_KEY, "pauses"], queryFn: () => getJson(`${API}/pauses`) });

  const logQs = useMemo(() => {
    const p = new URLSearchParams({ page: String(logFilter.page), pageSize: "50" });
    (["ruleId", "projectId", "status", "channel", "from", "to", "q"] as const).forEach((k) => logFilter[k] && p.set(k, logFilter[k]));
    return p.toString();
  }, [logFilter]);
  const logQ = useQuery<{ rows: any[]; total: number; page: number; pageSize: number }>({
    queryKey: [PAGE_KEY, "log", logQs],
    queryFn: () => getJson(`${API}/log?${logQs}`),
  });

  const liveQs = useMemo(() => {
    const p = new URLSearchParams({ page: String(liveFilter.page), pageSize: "50" });
    if (liveFilter.ruleId) p.set("ruleId", liveFilter.ruleId);
    if (liveFilter.projectId) p.set("projectId", liveFilter.projectId);
    if (liveFilter.q) p.set("q", liveFilter.q);
    if (liveFilter.problemsOnly) p.set("problemsOnly", "1");
    if (liveFilter.escalatedOnly) p.set("escalatedOnly", "1");
    return p.toString();
  }, [liveFilter]);
  const liveQ = useQuery<{ rows: any[]; total: number; pageSize: number; today: string }>({
    queryKey: [PAGE_KEY, "live", liveQs],
    queryFn: () => getJson(`${API}/live?${liveQs}`),
  });

  const rules = rulesQ.data?.rules || [];
  const refreshAll = () => qc.invalidateQueries({ queryKey: [PAGE_KEY] });

  const toggle = async (r: Rule) => {
    if (!r.IsActive) {
      setDialog({ kind: "confirm", rule: r, action: "on" });
      return;
    }
    try {
      await sendApi(`${API}/rules/${r.Id}/active`, "PATCH", { IsActive: false });
      toast.success("Reminder switched off");
      refreshAll();
    } catch (e: any) {
      toast.error(translateError(e.message));
    }
  };

  const runNow = async (ruleId?: number, bypassHours = false) => {
    setRunning(ruleId ?? "all");
    try {
      const d = await sendApi(`${API}/run`, "POST", { ...(ruleId ? { ruleId } : {}), ...(bypassHours ? { bypassHours: true } : {}) });
      const rows: any[] = d.summary || [];
      const sent = rows.reduce((a, x) => a + (x.sent || 0), 0);
      const failed = rows.find((x) => x.error);
      if (failed) toast.error(`${failed.rule}: ${failed.error}`);
      else if (sent) toast.success(`${sent} reminder${sent === 1 ? "" : "s"} sent`);
      else if (rows.some((x) => x.outsideHours && x.due)) toast.message("Outside send hours: deliveries wait until the window opens.");
      else toast.success("Nothing was due");
      refreshAll();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setRunning(null);
    }
  };

  const resend = async (id: number) => {
    try {
      const d = await sendApi(`${API}/log/${id}/resend`, "POST");
      if (d.status === "Sent") toast.success("Reminder sent again");
      else toast.error(d.detail || "The reminder still couldn't be sent.");
      refreshAll();
    } catch (e: any) {
      toast.error(translateError(e.message));
    }
  };

  const resendFailedBatch = async () => {
    setResendingBatch(true);
    try {
      const d = await sendApi(`${API}/log/resend-failed`, "POST", {
        ruleId: logFilter.ruleId || null,
        projectId: logFilter.projectId || null,
        channel: logFilter.channel || null,
        from: logFilter.from || null,
        to: logFilter.to || null,
        q: logFilter.q || null,
      });
      if (!d.attempted) toast.message("No open failed or not-sent reminders to retry.");
      else toast.success(`Retried ${d.attempted}: ${d.sent} sent${d.failed ? `, ${d.failed} failed` : ""}${d.skipped ? `, ${d.skipped} skipped` : ""}`);
      refreshAll();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setResendingBatch(false);
    }
  };

  const endPause = async (id: number) => {
    try {
      await sendApi(`${API}/pauses/${id}/end`, "PUT");
      toast.success("Reminders resumed");
      refreshAll();
    } catch (e: any) {
      toast.error(translateError(e.message));
    }
  };

  const daily = dailyQ.data?.rows || [];
  const today = dailyQ.data?.today || new Date().toLocaleDateString("en-CA");
  const sum = (rows: any[], k: string) => rows.reduce((a, r) => a + Number(r[k] || 0), 0);
  const todayRows = daily.filter((r) => String(r.Day).slice(0, 10) === today);
  const todaySent = sum(todayRows, "Sent");
  const allPauses = pausesQ.data?.rows || [];
  const livePauses = allPauses.filter((p) => p.IsLive).length;
  const shownPauses = useMemo(() => {
    const base = pauseHistoryOnly ? allPauses : allPauses.filter((p) => p.IsLive);
    const q = pauseSearch.trim().toLowerCase();
    if (!q) return base;
    return base.filter((p) =>
      `${p.BookingNo || ""} ${p.ApplicantName || ""} ${p.RuleName || "All reminders"} ${p.Reason || ""}`.toLowerCase().includes(q),
    );
  }, [allPauses, pauseHistoryOnly, pauseSearch]);
  const totalOpenProblems = rules.reduce((a, r) => a + Number(r.OpenProblems || 0), 0);
  const scopedOpenProblems = logFilter.ruleId
    ? Number(rules.find((r) => String(r.Id) === logFilter.ruleId)?.OpenProblems || 0)
    : totalOpenProblems;
  const activeRulesCount = rules.filter((r) => r.IsActive).length;
  const needsPreviewCount = rules.filter((r) => !r.IsActive && r.NeedsPreview).length;

  const exportLiveExcel = async () => {
    try {
      const p = new URLSearchParams({ page: "1", pageSize: "1000", export: "1" });
      if (liveFilter.ruleId) p.set("ruleId", liveFilter.ruleId);
      if (liveFilter.projectId) p.set("projectId", liveFilter.projectId);
      if (liveFilter.q) p.set("q", liveFilter.q);
      if (liveFilter.problemsOnly) p.set("problemsOnly", "1");
      if (liveFilter.escalatedOnly) p.set("escalatedOnly", "1");
      const d = await getJson(`${API}/live?${p.toString()}`);
      exportToXlsx(
        d.rows || [],
        [
          { header: "Booking No", accessor: "BookingNo" },
          { header: "Customer", accessor: "ApplicantName" },
          { header: "Project", accessor: "ProjectName" },
          { header: "Unit", accessor: "UnitNo" },
          { header: "Reminder", accessor: "RuleName" },
          { header: "Reminder No", accessor: "ReminderNo" },
          { header: "Sent", accessor: "RemindersSent" },
          { header: "Problems", accessor: "Problems" },
          { header: "Status", accessor: (r: any) => (r.IsPaused ? "Paused" : r.SentToday ? "Sent today" : "Pending") },
          { header: "Started", accessor: (r: any) => fmtDay(r.FirstAt) },
          { header: "Last Sent", accessor: (r: any) => fmtTime(r.LastAt) },
        ],
        "crm-reminders-live-queue",
        "Live Queue",
      );
    } catch (e: any) {
      toast.error(translateError(e.message));
    }
  };

  const exportLogExcel = async () => {
    try {
      const p = new URLSearchParams({ page: "1", pageSize: "1000", export: "1" });
      (["ruleId", "projectId", "status", "channel", "from", "to", "q"] as const).forEach((k) => logFilter[k] && p.set(k, logFilter[k]));
      const d = await getJson(`${API}/log?${p.toString()}`);
      exportToXlsx(
        d.rows || [],
        [
          { header: "Sent At", accessor: (r: any) => fmtTime(r.SentAt) },
          { header: "Booking No", accessor: "BookingNo" },
          { header: "Customer", accessor: "ApplicantName" },
          { header: "Reminder", accessor: "RuleName" },
          {
            header: "Stage",
            accessor: (r: any) =>
              r.Stage === "Escalate"
                ? "Escalation"
                : /^R\d+$/.test(r.Stage || "")
                  ? `Schedule ${r.Stage.slice(1)}`
                  : "Reminder",
          },
          { header: "Occurrence", accessor: "Occurrence" },
          { header: "Channel", accessor: (r: any) => channelLabel(meta, r.Channel) },
          { header: "Recipient", accessor: (r: any) => r.UserName || (String(r.Recipient).startsWith("booking:") ? "The customer" : r.Recipient) },
          { header: "Status", accessor: (r: any) => statusLabel(meta, r.Status) },
          { header: "Detail", accessor: "Detail" },
        ],
        "crm-reminders-sent-history",
        "Sent History",
      );
    } catch (e: any) {
      toast.error(translateError(e.message));
    }
  };

  const sentPeriod = sum(daily, "Sent");
  const notSentPeriod = sum(daily, "NotSent");
  const failedPeriod = sum(daily, "Failed");
  const totalAttemptsPeriod = sentPeriod + notSentPeriod + failedPeriod;
  const deliveryRate = totalAttemptsPeriod > 0 ? `${((sentPeriod / totalAttemptsPeriod) * 100).toFixed(1)}%` : "—";

  const filteredRules = useMemo(() => {
    const q = planSearch.trim().toLowerCase();
    return rules.filter((r) => {
      if (planState === "on" && !r.IsActive) return false;
      if (planState === "off" && r.IsActive) return false;
      if (planState === "preview" && !(!r.IsActive && r.NeedsPreview)) return false;
      if (planSit && r.Situation !== planSit) return false;
      if (planProject && String(r.ProjectId || "") !== planProject) return false;
      if (q && !`${r.Name} ${r.SituationLabel} ${r.ProjectName || "All projects"} ${r.Notes || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rules, planSearch, planState, planSit, planProject]);

  const byDay = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const r of daily) {
      const d = String(r.Day).slice(0, 10);
      m.set(d, [...(m.get(d) || []), r]);
    }
    return [...m.entries()];
  }, [daily]);

  const TABS: { key: TabKey; label: string; count?: number | null }[] = [
    { key: "plans", label: "Reminder Plans", count: rules.length },
    { key: "live", label: "Bookings Being Reminded", count: liveQ.data?.total ?? 0 },
    { key: "log", label: "Sent History", count: logQ.data?.total ?? 0 },
    { key: "daily", label: "Daily Summary", count: byDay.length },
    { key: "pauses", label: "Paused", count: livePauses },
  ];

  return (
    <div className="space-y-4">
      <Breadcrumbs items={["CRM", "Setup", "Reminder Setup"]} />

      <CrmAppPage
        icon={BellRing}
        section="CRM · Setup"
        title="Reminder Setup"
        subtitle="Set up automatic reminders for pending payments, agreements, and follow-ups — who gets notified, after how many days, and on what schedule."
        actions={
          dialog?.kind === "rule" ? undefined : (
          <>
            {meta && (() => {
              const staffSet = new Set(meta.channels?.Staff || []);
              const custSet = new Set(meta.channels?.Customer || []);
              const uniqueChs = [...new Set([...staffSet, ...custSet])].map((ch) => {
                const route = communicatorRoute(meta, ch);
                const forStaff = staffSet.has(ch);
                const forCust = custSet.has(ch);
                const scopeLabel = forStaff && forCust ? "Team & Customer" : forStaff ? "Team Only" : "Customer Only";
                return { ch, name: channelLabel(meta, ch), ok: route ? !!meta.ready?.[ch]?.ready : true, route, scopeLabel };
              });
              const builtIn = uniqueChs.filter((x) => !x.route);
              const external = uniqueChs.filter((x) => !!x.route);
              const readyCount = uniqueChs.filter((x) => x.ok).length;
              const allReady = readyCount === uniqueChs.length;
              return (
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className={cn(
                        GRID_BTN,
                        "whitespace-nowrap",
                        !allReady && "border-amber-500/40 bg-amber-500/[0.06] text-amber-800 dark:text-amber-300 hover:bg-amber-500/10",
                      )}
                      title="View delivery channel connection status"
                    >
                      <span className={cn("h-2 w-2 rounded-full shrink-0", allReady ? "bg-emerald-500" : "bg-amber-500")} />
                      <span>Channels</span>
                      <span className={cn(NUM, "text-[11px] opacity-80")}>{readyCount}/{uniqueChs.length}</span>
                      <ChevronDown size={13} className="opacity-60" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-80 rounded-xl border border-border bg-popover p-4 shadow-lg space-y-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-foreground">Delivery Channels</p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">Connection status across internal apps &amp; gateways.</p>
                      </div>
                      <span className={cn(NUM, "whitespace-nowrap shrink-0 text-[11px] font-semibold rounded-full bg-muted px-2.5 py-0.5 text-foreground")}>
                        {readyCount}/{uniqueChs.length} ready
                      </span>
                    </div>

                    {builtIn.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Built-in Channels</p>
                        <div className="divide-y divide-border rounded-lg border border-border overflow-hidden bg-card">
                          {builtIn.map((item) => (
                            <div key={item.ch} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="h-2 w-2 rounded-full shrink-0 bg-emerald-500" />
                                <span className="font-medium text-foreground truncate">{item.name}</span>
                              </div>
                              <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">Ready</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {external.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">External Gateways (Communicator)</p>
                        <div className="divide-y divide-border rounded-lg border border-border overflow-hidden bg-card">
                          {external.map((item) => (
                            <div key={item.ch} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className={cn("h-2 w-2 rounded-full shrink-0", item.ok ? "bg-emerald-500" : "bg-amber-500")} />
                                <div className="min-w-0">
                                  <p className="font-medium text-foreground truncate">{item.name}</p>
                                  <p className="text-[10px] text-muted-foreground">{item.scopeLabel}</p>
                                </div>
                              </div>
                              {item.ok ? (
                                <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">Connected</span>
                              ) : (
                                <Link to={item.route} className="text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:underline whitespace-nowrap">
                                  Configure →
                                </Link>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </PopoverContent>
                </Popover>
              );
            })()}
            {meta && !options?.projectScoped && (
              <button
                type="button"
                onClick={() => setShowConditions(true)}
                className={GRID_BTN}
                title="View, customize, or create dynamic CRM trigger cases"
              >
                <Layers size={13} />
                <span>Cases</span>
                <span className={cn(NUM, "text-[11px] text-muted-foreground")}>{meta.situations.length}</span>
              </button>
            )}
            <button type="button" onClick={refreshAll} disabled={rulesQ.isFetching} className={GRID_BTN}>
              <RefreshCw className={cn("h-3.5 w-3.5", rulesQ.isFetching && "animate-spin")} />
              Refresh
            </button>
            {rights.canCreate && meta && options && (
              <button
                type="button"
                onClick={() => {
                  setLastConditionKey(null);
                  setDialog({ kind: "rule" });
                }}
                className={GRID_BTN_BRAND}
              >
                <Plus size={14} />
                New Reminder Plan
              </button>
            )}
          </>
          )
        }
      >
        {dialog?.kind === "rule" && meta && options ? (
          <RuleStudio
            meta={meta}
            options={options}
            allRules={rules}
            rule={dialog.rule}
            duplicate={dialog.duplicate}
            lastConditionKey={lastConditionKey}
            onManageConditions={() => setShowConditions(true)}
            onSendBooking={(bookingId, ruleId) => setDialog({ kind: "send", bookingId, ruleId: ruleId ?? dialog.rule?.Id ?? null })}
            onRunNow={(ruleId) => {
              const target = rules.find((r) => r.Id === ruleId);
              if (target) setDialog({ kind: "confirm", rule: target, action: "run" });
            }}
            onClose={() => {
              setLastConditionKey(null);
              setDialog(null);
            }}
            onSaved={() => {
              setLastConditionKey(null);
              refreshAll();
              setDialog(null);
            }}
          />
        ) : (
        <>
        {/* Live Auto-Scheduler Status Strip */}
        <div className="rounded-xl border border-border bg-card px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-sm">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold",
                schedulerQ.data?.active !== false
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-border bg-muted text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  schedulerQ.data?.running
                    ? "bg-primary animate-pulse"
                    : schedulerQ.data?.active !== false
                      ? "bg-emerald-500"
                      : "bg-muted-foreground/50",
                )}
              />
              {schedulerQ.data?.running
                ? "Auto-Scheduler Running…"
                : schedulerQ.data?.active !== false
                  ? `Auto-Scheduler Active (every ${Math.max(1, Math.round((schedulerQ.data?.intervalMs ?? 3600000) / 60000))} mins)`
                  : "Auto-Scheduler Standby"}
            </span>
            {schedulerQ.data?.lastRunAt && (
              <span className="text-muted-foreground">
                Last run: <span className="font-medium text-foreground">{fmtTime(schedulerQ.data.lastRunAt)}</span>
                {schedulerQ.data.lastRunTrigger ? ` (${schedulerQ.data.lastRunTrigger === "auto" ? "Auto" : "Manual"})` : ""}
                {schedulerQ.data.lastSummary ? ` · ${schedulerQ.data.lastSummary.sent} sent` : ""}
              </span>
            )}
            {schedulerQ.data?.nextRunAt && schedulerQ.data.active && (
              <span className="text-muted-foreground hidden md:inline">
                · Next auto run: <span className="font-medium text-foreground">{fmtTime(schedulerQ.data.nextRunAt)}</span>
              </span>
            )}
          </div>
          {rights.canEdit && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setDialog({ kind: "pick-booking" })}
                className={cn(GRID_BTN, "h-8 px-3")}
              >
                <Send size={12} /> Send Manually to Customer
              </button>
              {activeRulesCount > 0 && !options?.projectScoped && (
                <button
                  type="button"
                  onClick={() => runNow()}
                  disabled={running != null}
                  className={cn(GRID_BTN, "h-8 px-3")}
                >
                  <Play size={12} /> {running === "all" ? "Running…" : "Run Auto-Scheduler Now"}
                </button>
              )}
            </div>
          )}
        </div>
        {/* 4 Interactive Summary KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => {
              setTab("plans");
              setPlanState("all");
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              activeTab === "plans" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Active Plans</span>
              <span className="h-8 w-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {rulesQ.isLoading ? "…" : `${activeRulesCount} / ${rules.length}`}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {needsPreviewCount > 0 ? `${needsPreviewCount} awaiting preview` : "Runs automatically every hour"}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setTab("daily")}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              activeTab === "daily" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Delivered Today</span>
              <span className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <Send size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {dailyQ.isLoading ? "…" : todaySent.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {(() => {
                  const n = todayRows.length ? new Set(todayRows.map((r) => r.RuleId)).size : 0;
                  return `${n} ${n === 1 ? "plan" : "plans"} triggered today`;
                })()}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setLogFilter((x) => ({ ...x, status: failedPeriod + notSentPeriod > 0 ? "Problems" : "", page: 1 }));
              setTab("log");
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              activeTab === "log" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Delivery Rate ({days}d)</span>
              <span
                className={cn(
                  "h-8 w-8 rounded-lg flex items-center justify-center",
                  failedPeriod > 0 ? "bg-destructive/10 text-destructive" : "bg-blue-500/10 text-blue-600 dark:text-blue-400",
                )}
              >
                <Activity size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight", failedPeriod > 0 ? "text-destructive" : "text-foreground", NUM)}>
                {dailyQ.isLoading ? "…" : deliveryRate}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {sentPeriod.toLocaleString("en-IN")} sent · {notSentPeriod + failedPeriod} missed/failed
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setLiveFilter((x) => ({ ...x, problemsOnly: totalOpenProblems > 0, page: 1 }));
              setTab("live");
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              activeTab === "live" || activeTab === "pauses" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Reminding · Paused</span>
              <span
                className={cn(
                  "h-8 w-8 rounded-lg flex items-center justify-center",
                  totalOpenProblems > 0 ? "bg-destructive/10 text-destructive" : "bg-amber-500/10 text-amber-600 dark:text-amber-400",
                )}
              >
                {totalOpenProblems > 0 ? <ShieldAlert size={15} /> : <Clock size={15} />}
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight", totalOpenProblems > 0 ? "text-destructive" : "text-foreground", NUM)}>
                {liveQ.isLoading ? "…" : `${(liveQ.data?.total ?? 0).toLocaleString("en-IN")} · ${livePauses.toLocaleString("en-IN")}`}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {totalOpenProblems > 0
                  ? `${totalOpenProblems} open ${totalOpenProblems === 1 ? "problem" : "problems"}`
                  : "All open deliveries healthy"}
              </p>
            </div>
          </button>
        </div>

        {rulesQ.isError && (
          <div className="rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive">
            {(rulesQ.error as Error)?.message}
          </div>
        )}

        {/* Main Workspace Card */}
        <div className={cn(GRID_CARD, "p-4 space-y-4")}>
          <GridTabs tabs={TABS} active={activeTab} onChange={setTab} label="Reminder workspace tabs" />

          {/* TAB 1: REMINDER PLANS */}
          {activeTab === "plans" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                  <GridSearch value={planSearch} onChange={setPlanSearch} placeholder="Search reminder plans…" />
                  <select className={cn(GRID_INPUT, "w-36")} value={planState} onChange={(e) => setPlanState(e.target.value as any)}>
                    <option value="all">All statuses</option>
                    <option value="on">Active (On)</option>
                    <option value="off">Switched Off</option>
                    <option value="preview">Needs preview</option>
                  </select>
                  {meta?.situations && (
                    <select className={cn(GRID_INPUT, "w-56")} value={planSit} onChange={(e) => setPlanSit(e.target.value)}>
                      <option value="">All trigger events</option>
                      {meta.situations.map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  )}
                  {(options?.projects?.length || 0) > 1 && (
                    <select className={cn(GRID_INPUT, "w-44")} value={planProject} onChange={(e) => setPlanProject(e.target.value)}>
                      <option value="">All projects</option>
                      {options?.projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {(planSearch || planState !== "all" || planSit || planProject) && (
                    <button
                      type="button"
                      onClick={() => {
                        setPlanSearch("");
                        setPlanState("all");
                        setPlanSit("");
                        setPlanProject("");
                      }}
                      className={GRID_BTN}
                    >
                      <X size={12} /> Clear
                    </button>
                  )}
                </div>
                <span className={cn("text-xs text-muted-foreground", NUM)}>
                  Showing {filteredRules.length} of {rules.length}
                </span>
              </div>

              {!filteredRules.length && (
                <div className="rounded-xl border border-dashed border-border py-12 text-center text-xs text-muted-foreground">
                  {rulesQ.isLoading
                    ? "Loading reminder plans…"
                    : rules.length
                      ? "No reminder plan matches your filter."
                      : "No reminder plan yet. Click New Reminder Plan above."}
                </div>
              )}

              <div className="rounded-xl border border-border bg-card divide-y divide-border overflow-hidden">
                {filteredRules.map((r) => {
                  const issues = reminderHealth(r, meta?.ready, meta, options);
                  const hoursText = describeHours(r.SendFrom, r.SendUntil);
                  const ruleSit = meta?.situations.find((s) => s.key === r.Situation);
                  const routines = legacyRuleToRoutines(r);

                  return (
                    <div key={r.Id} className="p-4 sm:p-5 hover:bg-muted/20 transition-colors space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          {rights.canEdit ? (
                            <button
                              type="button"
                              onClick={() => toggle(r)}
                              title={r.IsActive ? "Click to turn off" : "Click to turn on"}
                              className={cn(
                                "mt-0.5 shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                                r.IsActive
                                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                  : "border-border bg-muted text-muted-foreground hover:text-foreground",
                              )}
                            >
                              <span className={cn("h-2 w-2 rounded-full", r.IsActive ? "bg-emerald-500" : "bg-muted-foreground/50")} />
                              {r.IsActive ? "On" : "Off"}
                            </button>
                          ) : (
                            <GridToneMark text={r.IsActive ? "On" : "Off"} tone={r.IsActive ? "done" : "draft"} />
                          )}

                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-sm font-semibold text-foreground">{r.Name}</h3>
                              <span className="text-xs text-muted-foreground">· {r.ProjectName || "All projects"}</span>
                              {!r.IsActive && r.NeedsPreview && (
                                <GridToneMark text="Preview pending" tone="waiting" />
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              <span className="font-medium text-foreground">When:</span> {r.SituationLabel}
                              {hoursText ? ` · ${hoursText}` : " · Anytime"}
                              {r.Notes ? ` · ${r.Notes}` : ""}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setDialog({ kind: "confirm", rule: r, action: "check" })}
                            className={cn(GRID_BTN, "h-8 px-3")}
                            title="See which bookings match right now without sending anything"
                          >
                            <Eye size={12} /> Preview Matches
                          </button>
                          {rights.canEdit && r.IsActive && (
                            <button
                              type="button"
                              onClick={() => setDialog({ kind: "confirm", rule: r, action: "run" })}
                              disabled={running === r.Id}
                              className={cn(GRID_BTN, "h-8 px-3")}
                              title="Run automatic reminders due right now for this plan"
                            >
                              <Play size={12} /> {running === r.Id ? "Sending…" : "Send Due Now"}
                            </button>
                          )}
                          {rights.canEdit && (
                            <button
                              type="button"
                              onClick={() => setDialog({ kind: "pick-booking", rule: r })}
                              className={cn(GRID_BTN, "h-8 px-3")}
                              title="Pick any customer matching this case and send a manual reminder right now"
                            >
                              <Send size={12} /> Send Manually
                            </button>
                          )}
                          {rights.canEdit && meta && options && (
                            <button
                              type="button"
                              onClick={() => {
                                setLastConditionKey(null);
                                setDialog({ kind: "rule", rule: r });
                              }}
                              className={cn(GRID_BTN_BRAND, "h-8 px-3")}
                            >
                              <Pencil size={12} /> Edit
                            </button>
                          )}
                          <CrmRowMenu
                            items={[
                              ...(rights.canEdit && r.IsActive
                                ? [{ label: running === r.Id ? "Running…" : "Send Due Now", icon: Play, onClick: () => setDialog({ kind: "confirm", rule: r, action: "run" }) }]
                                : []),
                              ...(rights.canCreate && meta && options
                                ? [{
                                    label: "Duplicate Plan",
                                    icon: Copy,
                                    onClick: () => {
                                      setLastConditionKey(null);
                                      setDialog({ kind: "rule", rule: r, duplicate: true });
                                    },
                                  }]
                                : []),
                              { label: "Change History", icon: History, onClick: () => setDialog({ kind: "history", rule: r }) },
                              {
                                label: "Bookings Being Reminded",
                                icon: Clock,
                                onClick: () => {
                                  setLiveFilter({ ruleId: String(r.Id), projectId: "", problemsOnly: false, escalatedOnly: false, q: "", page: 1 });
                                  setTab("live");
                                },
                              },
                              {
                                label: "Sent History",
                                icon: FileText,
                                onClick: () => {
                                  setLogFilter({ ruleId: String(r.Id), projectId: "", status: "", channel: "", from: "", to: "", q: "", page: 1 });
                                  setTab("log");
                                },
                              },
                            ]}
                          />
                        </div>
                      </div>

                      {issues.length > 0 && (
                        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
                          <AlertTriangle size={13} className="shrink-0" />
                          <span>{issues[0]}{issues.length > 1 ? ` (+${issues.length - 1} more)` : ""}</span>
                        </div>
                      )}

                      {/* Clean Single-Line Routine Flow */}
                      <div className="pl-0 sm:pl-14 space-y-1.5">
                        {routines.map((rt, idx) => {
                          const showC = rt.TargetType === "Customer" || rt.TargetType === "Both";
                          const showS = rt.TargetType === "UsersRoles" || rt.TargetType === "Both";
                          const who: string[] = [];
                          if (showC) who.push("Customer");
                          if (showS) {
                            for (const k of rt.ConnectedRoles) {
                              who.push(meta?.connectedContacts?.find((c) => c.key === k)?.label || k);
                            }
                            for (const rid of rt.RoleIds) {
                              const rl = options?.roles.find((x) => x.id === rid);
                              if (rl) who.push(`${rl.name} Role`);
                            }
                            for (const uid of rt.UserIds) {
                              const us = options?.users.find((x) => x.id === uid);
                              if (us) who.push(us.name);
                            }
                          }
                          const chText = rt.Channels.filter(
                            (c) => c.IsActive && ((c.Audience === "Customer" && showC) || (c.Audience === "Staff" && showS)),
                          )
                            .map((c) => (c.Audience === "Customer" ? channelLabel(meta, c.Channel) : `Team ${channelLabel(meta, c.Channel)}`))
                            .join(", ");

                          return (
                            <div
                              key={idx}
                              className={cn(
                                "flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg border border-border/70 bg-muted/20 px-3 py-1.5 text-xs",
                                rt.IsActive === false && "opacity-60",
                              )}
                            >
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <span
                                  className={cn(
                                    "inline-flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold shrink-0",
                                    rt.IsActive === false ? "bg-muted text-muted-foreground border border-border" : "bg-foreground text-card",
                                  )}
                                >
                                  {idx + 1}
                                </span>
                                <span className="font-semibold text-foreground">{who.join(", ") || recipientSummary(r, "Remind", meta)}</span>
                                {rt.IsActive === false && <GridToneMark text="Off" tone="draft" />}
                                <span className="text-muted-foreground">· {describeRoutineSchedule(rt, meta, ruleSit)}</span>
                              </div>
                              <span className="text-[11px] font-medium text-primary shrink-0">{chText || "No channels"}</span>
                            </div>
                          );
                        })}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-muted-foreground">
                          <div className="flex items-center gap-3">
                            {(r.LiveBookings || 0) > 0 ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setLiveFilter({ ruleId: String(r.Id), projectId: "", problemsOnly: false, escalatedOnly: false, q: "", page: 1 });
                                  setTab("live");
                                }}
                                className="font-semibold text-primary hover:underline inline-flex items-center gap-1"
                              >
                                {r.LiveBookings} active {r.LiveBookings === 1 ? "booking" : "bookings"} being reminded →
                              </button>
                            ) : (
                              <span>{r.IsActive ? "Active · waiting for matching bookings" : "Currently off"}</span>
                            )}
                            {(r.OpenProblems || 0) > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setLiveFilter({ ruleId: String(r.Id), projectId: "", problemsOnly: true, escalatedOnly: false, q: "", page: 1 });
                                  setTab("live");
                                }}
                                className="text-destructive font-semibold hover:underline inline-flex items-center gap-1"
                              >
                                {r.OpenProblems} failed {r.OpenProblems === 1 ? "delivery" : "deliveries"} →
                              </button>
                            )}
                          </div>
                          <span className={NUM}>
                            {r.Activity.Sent30.toLocaleString("en-IN")} sent (30d)
                            {r.Activity.LastSentAt ? ` · last ${fmtTime(r.Activity.LastSentAt)}` : ""}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 2: LIVE QUEUE */}
          {activeTab === "live" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Bookings Being Reminded</h3>
                  <p className="text-xs text-muted-foreground">
                    Bookings currently pending with at least one logged reminder. Leaves automatically once resolved.
                  </p>
                </div>
                {(liveQ.data?.rows || []).length > 0 && (
                  <button type="button" onClick={exportLiveExcel} className={GRID_BTN}>
                    <FileSpreadsheet size={13} /> Export Excel
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <GridSearch
                  value={liveFilter.q}
                  onChange={(v) => setLiveFilter((x) => ({ ...x, q: v, page: 1 }))}
                  placeholder="Booking, customer, project, unit…"
                />
                <select
                  className={cn(GRID_INPUT, "w-56")}
                  value={liveFilter.ruleId}
                  onChange={(e) => setLiveFilter((x) => ({ ...x, ruleId: e.target.value, page: 1 }))}
                >
                  <option value="">All reminders</option>
                  {rules.map((r) => (
                    <option key={r.Id} value={r.Id}>
                      {r.Name}
                    </option>
                  ))}
                </select>
                {(options?.projects?.length || 0) > 1 && (
                  <select
                    className={cn(GRID_INPUT, "w-44")}
                    value={liveFilter.projectId}
                    onChange={(e) => setLiveFilter((x) => ({ ...x, projectId: e.target.value, page: 1 }))}
                  >
                    <option value="">All projects</option>
                    {options?.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
                <label className="inline-flex items-center gap-1.5 text-xs h-8 px-3 rounded-lg border border-border bg-card cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={liveFilter.problemsOnly}
                    onChange={(e) => setLiveFilter((x) => ({ ...x, problemsOnly: e.target.checked, page: 1 }))}
                  />
                  Problems only
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs h-8 px-3 rounded-lg border border-border bg-card cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={liveFilter.escalatedOnly}
                    onChange={(e) => setLiveFilter((x) => ({ ...x, escalatedOnly: e.target.checked, page: 1 }))}
                  />
                  Escalated only
                </label>
                {(liveFilter.q || liveFilter.ruleId || liveFilter.projectId || liveFilter.problemsOnly || liveFilter.escalatedOnly) && (
                  <button
                    type="button"
                    onClick={() => setLiveFilter({ ruleId: "", projectId: "", problemsOnly: false, escalatedOnly: false, q: "", page: 1 })}
                    className={GRID_BTN}
                  >
                    <X size={12} /> Clear
                  </button>
                )}
              </div>

              {liveQ.isError && <QueryErrorBanner error={liveQ.error} onRetry={() => liveQ.refetch()} />}

              <div className="rounded-lg border border-border overflow-x-auto bg-card">
                <table className="w-full text-xs">
                  <thead>
                    <tr>
                      <Th>Booking</Th>
                      <Th>Reminder</Th>
                      <Th right>Reminder No.</Th>
                      <Th right>Sent</Th>
                      <Th>Started</Th>
                      <Th>Last Sent</Th>
                      <Th>Today</Th>
                      <Th right>Actions</Th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {!(liveQ.data?.rows || []).length && (
                      <EmptyRow cols={8} text={liveQ.isLoading ? "Loading…" : "No booking matches these filters."} />
                    )}
                    {(liveQ.data?.rows || []).map((x) => (
                      <tr key={`${x.RuleId}-${x.EntityKey}`} className="hover:bg-muted/30 transition-colors">
                        <td className="px-3.5 py-2.5">
                          <div className="flex items-center gap-2">
                            <Link to={`/crm/bookings?view=${x.BookingId}`} className={cn(NUM, "font-semibold hover:underline text-primary")}>
                              {x.BookingNo}
                            </Link>
                            {x.IsPaused && <GridToneMark text="Paused" tone="waiting" />}
                          </div>
                          <p className="text-muted-foreground capitalize mt-0.5">
                            {String(x.ApplicantName || "").toLowerCase()} · {x.ProjectName} {x.UnitNo}
                          </p>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <span className="font-medium text-foreground">{x.RuleName}</span>
                          {x.Escalated && <p className="text-destructive font-medium mt-0.5">Escalated</p>}
                        </td>
                        <td className={cn("px-3.5 py-2.5 text-right font-semibold", NUM)}>{x.ReminderNo ?? "—"}</td>
                        <td className={cn("px-3.5 py-2.5 text-right", NUM)}>
                          {x.RemindersSent}
                          {x.Problems > 0 && <p className="text-destructive font-sans">{x.Problems} not sent</p>}
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap text-muted-foreground">{fmtDay(x.FirstAt)}</td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap text-muted-foreground">{fmtTime(x.LastAt)}</td>
                        <td className="px-3.5 py-2.5">
                          <GridToneMark text={x.SentToday ? "Sent" : "Not yet"} tone={x.SentToday ? "done" : "waiting"} />
                        </td>
                        <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {rights.canEdit && (
                              <button type="button" onClick={() => setDialog({ kind: "send", bookingId: x.BookingId })} className={cn(GRID_BTN, "h-7 px-2")}>
                                <Send size={11} /> Send
                              </button>
                            )}
                            {rights.canEdit && !x.IsPaused && (
                              <button
                                type="button"
                                onClick={() =>
                                  setDialog({
                                    kind: "pause",
                                    initial: {
                                      bookingId: x.BookingId,
                                      bookingNo: x.BookingNo,
                                      customer: x.ApplicantName,
                                      projectId: x.ProjectId,
                                      ruleId: x.RuleId,
                                    },
                                  })
                                }
                                className={cn(GRID_BTN, "h-7 px-2")}
                              >
                                <Pause size={11} /> Pause
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setLogFilter({ ruleId: String(x.RuleId), projectId: "", status: "", channel: "", from: "", to: "", q: x.BookingNo, page: 1 });
                                setTab("log");
                              }}
                              className={cn(GRID_BTN, "h-7 px-2")}
                            >
                              <FileText size={11} /> History
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {(liveQ.data?.total || 0) > (liveQ.data?.pageSize || 50) && (
                <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
                  <span className={NUM}>
                    {(liveFilter.page - 1) * 50 + 1}–{Math.min(liveFilter.page * 50, liveQ.data?.total || 0)} of {liveQ.data?.total}
                  </span>
                  <button
                    type="button"
                    className={GRID_BTN}
                    disabled={liveFilter.page <= 1}
                    onClick={() => setLiveFilter((x) => ({ ...x, page: x.page - 1 }))}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    className={GRID_BTN}
                    disabled={liveFilter.page * 50 >= (liveQ.data?.total || 0)}
                    onClick={() => setLiveFilter((x) => ({ ...x, page: x.page + 1 }))}
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: SEND LOG */}
          {activeTab === "log" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Sent History</h3>
                  <p className="text-xs text-muted-foreground">
                    Full delivery audit trail, newest first. Customer SMS, WhatsApp and e-mail also appear on the booking's Customer 360 timeline.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {(logQ.data?.rows || []).length > 0 && (
                    <button type="button" onClick={exportLogExcel} className={GRID_BTN}>
                      <FileSpreadsheet size={13} /> Export Excel
                    </button>
                  )}
                  {rights.canEdit && scopedOpenProblems > 0 && (
                    <button type="button" disabled={resendingBatch} onClick={resendFailedBatch} className={GRID_BTN_BRAND}>
                      <RotateCcw size={13} />
                      {resendingBatch ? "Retrying…" : "Retry Open Failed"}
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <GridSearch
                  value={logFilter.q}
                  onChange={(v) => setLogFilter((x) => ({ ...x, q: v, page: 1 }))}
                  placeholder="Booking, customer, phone or text…"
                />
                <select
                  className={cn(GRID_INPUT, "w-48")}
                  value={logFilter.ruleId}
                  onChange={(e) => setLogFilter((x) => ({ ...x, ruleId: e.target.value, page: 1 }))}
                >
                  <option value="">All reminders</option>
                  {rules.map((r) => (
                    <option key={r.Id} value={r.Id}>
                      {r.Name}
                    </option>
                  ))}
                </select>
                {(options?.projects?.length || 0) > 1 && (
                  <select
                    className={cn(GRID_INPUT, "w-44")}
                    value={logFilter.projectId}
                    onChange={(e) => setLogFilter((x) => ({ ...x, projectId: e.target.value, page: 1 }))}
                  >
                    <option value="">All projects</option>
                    {options?.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  className={cn(GRID_INPUT, "w-40")}
                  value={logFilter.channel}
                  onChange={(e) => setLogFilter((x) => ({ ...x, channel: e.target.value, page: 1 }))}
                >
                  <option value="">All channels</option>
                  {[...new Set([...(meta?.channels?.Staff || []), ...(meta?.channels?.Customer || [])])].map((k) => (
                    <option key={k} value={k}>
                      {channelLabel(meta, k)}
                    </option>
                  ))}
                </select>
                <select
                  className={cn(GRID_INPUT, "w-44")}
                  value={logFilter.status}
                  onChange={(e) => setLogFilter((x) => ({ ...x, status: e.target.value, page: 1 }))}
                >
                  <option value="">Any status</option>
                  <option value="Problems">Problems (Failed + Not sent)</option>
                  {Object.keys(meta?.statusMeta || { Sent: 1, NotSent: 1, Failed: 1, Pending: 1 }).map((k) => (
                    <option key={k} value={k}>
                      {statusLabel(meta, k)}
                    </option>
                  ))}
                </select>
                <DateInput
                  className={cn(GRID_INPUT, "w-36")}
                  value={logFilter.from}
                  onChange={(e) => setLogFilter((x) => ({ ...x, from: e.target.value, page: 1 }))}
                  aria-label="From date"
                />
                <span className="text-xs text-muted-foreground">to</span>
                <DateInput
                  className={cn(GRID_INPUT, "w-36")}
                  value={logFilter.to}
                  onChange={(e) => setLogFilter((x) => ({ ...x, to: e.target.value, page: 1 }))}
                  aria-label="To date"
                />
                {(logFilter.q || logFilter.ruleId || logFilter.projectId || logFilter.channel || logFilter.status || logFilter.from || logFilter.to) && (
                  <button
                    type="button"
                    onClick={() => setLogFilter({ ruleId: "", projectId: "", status: "", channel: "", from: "", to: "", q: "", page: 1 })}
                    className={GRID_BTN}
                  >
                    <X size={12} /> Clear
                  </button>
                )}
              </div>

              {logQ.isError && <QueryErrorBanner error={logQ.error} onRetry={() => logQ.refetch()} />}

              <div className="rounded-lg border border-border overflow-x-auto bg-card">
                <table className="w-full text-xs">
                  <thead>
                    <tr>
                      <Th>When</Th>
                      <Th>Booking</Th>
                      <Th>Reminder</Th>
                      <Th>To</Th>
                      <Th>Message</Th>
                      <Th>Status</Th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {!(logQ.data?.rows || []).length && (
                      <EmptyRow cols={6} text={logQ.isLoading ? "Loading…" : "Nothing sent matching these filters."} />
                    )}
                    {(logQ.data?.rows || []).map((l) => (
                      <tr key={l.Id} className="align-top hover:bg-muted/30 transition-colors">
                        <td className="px-3.5 py-2.5 whitespace-nowrap text-muted-foreground">{fmtTime(l.SentAt)}</td>
                        <td className="px-3.5 py-2.5">
                          {l.BookingId ? (
                            <Link to={`/crm/bookings?view=${l.BookingId}`} className={cn(NUM, "font-semibold hover:underline text-primary")}>
                              {l.BookingNo}
                            </Link>
                          ) : (
                            <span className={cn(NUM, "font-semibold text-foreground")}>{l.BookingNo}</span>
                          )}
                          <p className="text-muted-foreground capitalize mt-0.5">{String(l.ApplicantName || "").toLowerCase()}</p>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <span className="font-medium text-foreground">{l.RuleName}</span>
                          <p className="text-muted-foreground mt-0.5">
                            {l.Stage === "Escalate"
                              ? "Escalation"
                              : /^R\d+$/.test(l.Stage || "")
                                ? `Schedule ${l.Stage.slice(1)} · Reminder ${l.Occurrence}`
                                : `Reminder ${l.Occurrence}`}
                            {l.ClearedAt ? ` · resolved ${fmtDay(l.ClearedAt)}` : ""}
                          </p>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <span className="font-medium text-foreground">
                            {l.Audience === "Staff" ? "Team" : "Customer"} · {channelLabel(meta, l.Channel)}
                          </span>
                          <p className="text-muted-foreground mt-0.5">
                            {l.UserName || (String(l.Recipient).startsWith("booking:") ? "The customer" : l.Recipient)}
                          </p>
                        </td>
                        <td className="px-3.5 py-2.5 max-w-[26rem]">
                          {l.Title && <p className="font-medium text-foreground">{l.Title}</p>}
                          <p className="text-muted-foreground mt-0.5">{l.Body}</p>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <GridToneMark text={statusLabel(meta, l.Status)} tone={statusTone(meta, l.Status)} />
                          {l.Detail && <p className="text-muted-foreground mt-1">{l.Detail}</p>}
                          {l.Attempts > 1 && <p className="text-muted-foreground mt-0.5">{l.Attempts} attempts</p>}
                          {rights.canEdit && ["Failed", "NotSent"].includes(l.Status) && !l.ClearedAt && (
                            l.Channel === "WhatsApp" && l.HasWhatsAppTemplate ? (
                              l.BookingId ? (
                                <button type="button" onClick={() => setDialog({ kind: "send", bookingId: l.BookingId })} className={cn(GRID_BTN, "h-6 px-2 mt-1.5")}>
                                  Send Manually
                                </button>
                              ) : null
                            ) : (
                              <button type="button" onClick={() => resend(l.Id)} className={cn(GRID_BTN, "h-6 px-2 mt-1.5")}>
                                Send Again
                              </button>
                            )
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {(logQ.data?.total || 0) > (logQ.data?.pageSize || 50) && (
                <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
                  <span className={NUM}>
                    {(logFilter.page - 1) * 50 + 1}–{Math.min(logFilter.page * 50, logQ.data?.total || 0)} of {logQ.data?.total}
                  </span>
                  <button
                    type="button"
                    className={GRID_BTN}
                    disabled={logFilter.page <= 1}
                    onClick={() => setLogFilter((x) => ({ ...x, page: x.page - 1 }))}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    className={GRID_BTN}
                    disabled={logFilter.page * 50 >= (logQ.data?.total || 0)}
                    onClick={() => setLogFilter((x) => ({ ...x, page: x.page + 1 }))}
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: DAY BY DAY */}
          {activeTab === "daily" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Day-by-Day Delivery Breakdown</h3>
                  <p className="text-xs text-muted-foreground">Daily delivery volume grouped by business day, reminder plan, and channel.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {daily.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        exportToXlsx(
                          daily,
                          [
                            { header: "Day", accessor: (r: any) => fmtDay(String(r.Day).slice(0, 10)) },
                            { header: "Reminder", accessor: "RuleName" },
                            { header: "Audience", accessor: "Audience" },
                            { header: "Channel", accessor: (r: any) => channelLabel(meta, r.Channel) },
                            { header: "Sent", accessor: "Sent" },
                            { header: "Not Sent", accessor: "NotSent" },
                            { header: "Failed", accessor: "Failed" },
                            { header: "Bookings", accessor: "Bookings" },
                          ],
                          `crm-reminders-daily-${days}d`,
                          "Day by Day",
                        )
                      }
                      className={GRID_BTN}
                    >
                      <FileSpreadsheet size={13} /> Export Excel
                    </button>
                  )}
                  {(options?.projects?.length || 0) > 1 && (
                    <select className={cn(GRID_INPUT, "w-44")} value={dailyProject} onChange={(e) => setDailyProject(e.target.value)}>
                      <option value="">All projects</option>
                      {options?.projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <select className={cn(GRID_INPUT, "w-36")} value={days} onChange={(e) => setDays(Number(e.target.value))}>
                    {[7, 30, 90, 365].map((d) => (
                      <option key={d} value={d}>
                        Last {d} days
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {dailyQ.isError && <QueryErrorBanner error={dailyQ.error} onRetry={() => dailyQ.refetch()} />}

              <div className="rounded-lg border border-border overflow-x-auto bg-card">
                <table className="w-full text-xs">
                  <thead>
                    <tr>
                      <Th>Day</Th>
                      <Th>Reminder</Th>
                      <Th>Channel</Th>
                      <Th right>Sent</Th>
                      <Th right>Not Sent</Th>
                      <Th right>Failed</Th>
                      <Th right>Bookings</Th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {!byDay.length && (
                      <EmptyRow cols={7} text={dailyQ.isLoading ? "Loading…" : `No reminders in the last ${days} days.`} />
                    )}
                    {byDay.map(([d, rows]) => (
                      <React.Fragment key={d}>
                        {rows.map((r, i) => (
                          <tr key={`${d}-${i}`} className="hover:bg-muted/20">
                            <td className={cn("px-3.5 py-2 whitespace-nowrap", i === 0 ? "font-semibold text-foreground" : "text-transparent")}>
                              {fmtDay(d)}
                            </td>
                            <td className="px-3.5 py-2">{r.RuleName}</td>
                            <td className="px-3.5 py-2">{channelLabel(meta, r.Channel)}</td>
                            <td className={cn("px-3.5 py-2 text-right", NUM)}>{r.Sent}</td>
                            <td className={cn("px-3.5 py-2 text-right", NUM, !r.NotSent && "text-muted-foreground")}>{r.NotSent}</td>
                            <td className={cn("px-3.5 py-2 text-right", NUM, r.Failed ? "text-destructive font-semibold" : "text-muted-foreground")}>
                              {r.Failed}
                            </td>
                            <td className={cn("px-3.5 py-2 text-right", NUM)}>{r.Bookings}</td>
                          </tr>
                        ))}
                        <tr className="bg-muted/35 font-semibold">
                          <td className="px-3.5 py-2" />
                          <td className="px-3.5 py-2" colSpan={2}>
                            Day total
                          </td>
                          <td className={cn("px-3.5 py-2 text-right", NUM)}>{sum(rows, "Sent")}</td>
                          <td className={cn("px-3.5 py-2 text-right", NUM)}>{sum(rows, "NotSent")}</td>
                          <td className={cn("px-3.5 py-2 text-right", NUM)}>{sum(rows, "Failed")}</td>
                          <td className="px-3.5 py-2" />
                        </tr>
                      </React.Fragment>
                    ))}
                  </tbody>
                  {byDay.length > 1 && (
                    <tfoot>
                      <tr className="bg-muted/60 font-semibold border-t border-border">
                        <td className="px-3.5 py-2.5" colSpan={3}>
                          Period total ({days} days)
                        </td>
                        <td className={cn("px-3.5 py-2.5 text-right", NUM)}>{sentPeriod}</td>
                        <td className={cn("px-3.5 py-2.5 text-right", NUM)}>{notSentPeriod}</td>
                        <td className={cn("px-3.5 py-2.5 text-right", NUM, failedPeriod > 0 && "text-destructive")}>{failedPeriod}</td>
                        <td className="px-3.5 py-2.5" />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
          )}

          {/* TAB 5: PAUSED BOOKINGS */}
          {activeTab === "pauses" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Paused Bookings</h3>
                  <p className="text-xs text-muted-foreground">Bookings whose automatic reminders are temporarily on hold.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <GridSearch value={pauseSearch} onChange={setPauseSearch} placeholder="Booking, customer or reason…" />
                  {shownPauses.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        exportToXlsx(
                          shownPauses,
                          [
                            { header: "Booking No", accessor: "BookingNo" },
                            { header: "Customer", accessor: "ApplicantName" },
                            { header: "Reminders", accessor: (r: any) => r.RuleName || "All reminders" },
                            { header: "Reason", accessor: "Reason" },
                            { header: "Paused Until", accessor: (r: any) => (r.PausedUntil ? fmtDay(r.PausedUntil) : "Until resumed") },
                            { header: "Paused At", accessor: (r: any) => fmtTime(r.PausedAt) },
                            { header: "Paused By", accessor: "PausedByName" },
                            { header: "Status", accessor: (r: any) => (r.IsLive ? "Paused" : r.EndedAt ? "Resumed" : "Ended") },
                          ],
                          "crm-reminders-pauses",
                          "Paused Bookings",
                        )
                      }
                      className={GRID_BTN}
                    >
                      <FileSpreadsheet size={13} /> Export Excel
                    </button>
                  )}
                  <label className="inline-flex items-center gap-1.5 text-xs h-8 px-3 rounded-lg border border-border bg-card cursor-pointer select-none">
                    <input type="checkbox" checked={pauseHistoryOnly} onChange={(e) => setPauseHistoryOnly(e.target.checked)} />
                    Show ended pauses
                  </label>
                  {rights.canEdit && (
                    <button type="button" onClick={() => setDialog({ kind: "pause" })} className={GRID_BTN_BRAND}>
                      <Pause size={13} /> Pause a Booking
                    </button>
                  )}
                </div>
              </div>

              {pausesQ.isError && <QueryErrorBanner error={pausesQ.error} onRetry={() => pausesQ.refetch()} />}

              <div className="rounded-lg border border-border overflow-x-auto bg-card">
                <table className="w-full text-xs">
                  <thead>
                    <tr>
                      <Th>Booking</Th>
                      <Th>Reminders</Th>
                      <Th>Reason</Th>
                      <Th>Until</Th>
                      <Th>Paused</Th>
                      <Th>Status</Th>
                      <Th right />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {!shownPauses.length && (
                      <EmptyRow
                        cols={7}
                        text={pausesQ.isLoading ? "Loading…" : pauseSearch ? "No pauses match your search." : pauseHistoryOnly ? "No pause records yet." : "No booking is currently paused."}
                      />
                    )}
                    {shownPauses.map((p) => (
                      <tr key={p.Id} className="hover:bg-muted/30 transition-colors">
                        <td className="px-3.5 py-2.5">
                          <Link to={`/crm/bookings?view=${p.BookingId}`} className={cn(NUM, "font-semibold hover:underline text-primary")}>
                            {p.BookingNo}
                          </Link>
                          <p className="text-muted-foreground capitalize mt-0.5">{String(p.ApplicantName || "").toLowerCase()}</p>
                        </td>
                        <td className="px-3.5 py-2.5">{p.RuleName || "All reminders"}</td>
                        <td className="px-3.5 py-2.5 max-w-[22rem] text-muted-foreground">{p.Reason}</td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">{p.PausedUntil ? fmtDay(p.PausedUntil) : "Until resumed"}</td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          {fmtDay(p.PausedAt)}
                          <p className="text-muted-foreground">{p.PausedByName || ""}</p>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <GridToneMark
                            text={p.IsLive ? "Paused" : p.EndedAt ? `Resumed ${fmtDay(p.EndedAt)}` : "Ended"}
                            tone={p.IsLive ? "waiting" : "draft"}
                          />
                        </td>
                        <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                          {rights.canEdit && p.IsLive && (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setDialog({
                                    kind: "pause",
                                    initial: {
                                      id: p.Id,
                                      bookingId: p.BookingId,
                                      bookingNo: p.BookingNo,
                                      customer: p.ApplicantName,
                                      projectId: p.ProjectId,
                                      ruleId: p.RuleId,
                                      reason: p.Reason,
                                      pausedUntil: p.PausedUntil,
                                    },
                                  })
                                }
                                className={cn(GRID_BTN, "h-7 px-2.5")}
                              >
                                <Pencil size={11} /> Edit
                              </button>
                              <button type="button" onClick={() => endPause(p.Id)} className={cn(GRID_BTN, "h-7 px-2.5")}>
                                Resume
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
        </>
        )}
      </CrmAppPage>

      {showConditions && meta && (
        <ConditionStudio
          meta={meta}
          canEdit={rights.canEdit}
          canCreate={rights.canCreate}
          canDelete={rights.canDelete}
          onClose={() => setShowConditions(false)}
          onSaved={(savedKey) => {
            if (savedKey) setLastConditionKey(savedKey);
            refreshAll();
          }}
        />
      )}
      {dialog?.kind === "confirm" && (
        <ConfirmDialog
          rule={dialog.rule}
          action={dialog.action}
          meta={meta}
          onSendBooking={rights.canEdit ? (bookingId) => setDialog({ kind: "send", bookingId, ruleId: dialog.rule.Id }) : undefined}
          onClose={() => {
            if (dialog.fromSave) toast.warning("Saved as Off — click Turn On after reviewing its preview to start sending.");
            setDialog(null);
          }}
          onConfirm={
            dialog.action === "check" && (!rights.canEdit || dialog.rule.IsActive)
              ? undefined
              : async (opts) => {
                  if (dialog.action === "run") {
                    setDialog(null);
                    await runNow(dialog.rule.Id, !!opts?.bypassHours);
                    return;
                  }
                  try {
                    await sendApi(`${API}/check`, "POST", { ruleId: dialog.rule.Id, authorize: true });
                    await sendApi(`${API}/rules/${dialog.rule.Id}/active`, "PATCH", { IsActive: true });
                    toast.success("Reminder plan turned on");
                    setDialog(null);
                    refreshAll();
                  } catch (e: any) {
                    toast.error(translateError(e.message));
                  }
                }
          }
        />
      )}
      {dialog?.kind === "history" && (
        <RuleHistoryModal
          rule={dialog.rule}
          canEdit={rights.canEdit}
          onClose={() => setDialog(null)}
          onRestored={refreshAll}
        />
      )}
      {dialog?.kind === "pause" && (
        <PauseDialog
          rules={rules}
          today={today}
          initial={dialog.initial}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            refreshAll();
          }}
        />
      )}
      {dialog?.kind === "pick-booking" && (
        <CaseBookingPickerDialog
          rule={dialog.rule}
          onPick={(bookingId, ruleId) => setDialog({ kind: "send", bookingId, ruleId: ruleId ?? null })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "send" && (
        <SendReminderDialog
          bookingId={dialog.bookingId}
          initialRuleId={dialog.ruleId}
          onClose={() => {
            setDialog(null);
            refreshAll();
          }}
        />
      )}
    </div>
  );
};

export default CrmReminderSetup;
