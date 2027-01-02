import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlarmClock, ArrowLeft, ArrowUpRight, CalendarClock, CheckCircle2, Hourglass, List, Megaphone, MoonStar, PhoneMissed, Plus, Search, Upload, UserX, X } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshSa, useAddressFilters, useCampaignNames } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { getStatusLabel } from "@/components/StatusBadge";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { LEAD_CLASSIFICATIONS, LEAD_CLOSED_STATUSES, LEAD_STAGES, stageLabel } from "@/components/sa/leadStages";
import { LeadImportDialog } from "@/components/sa/LeadImportDialog";
import { LeadActionButtons, leadBtn, LeadConfirm, logMissedCall, LostDialog, OwnerDialog, RescheduleDialog, ScheduleVisitDialog, send, useSalespeople, VisitResultDialog, type ActionLead } from "@/components/sa/LeadActions";
import { budgetText, dueIn, fmtDay, GridSelect, InterestTag, leadPath, nextCall, plural, rupees } from "@/components/sa/saCells";
import { LeadHistory, type HistoryRow } from "./SaLeadPage";
import { IMPORT_LIST_FIELDS, IMPORT_SOURCE_FIELDS } from "./SaLeadManagement";

// A desk for working through leads: the stages, the leads at one of them, and the open lead with what to do next, where it
// can move and its history. A lead moves with "Move to", or by dragging its row onto a stage. Where it may go is the
// server's rule (STATUS_TRANSITIONS); a visit asks for its date and a lost lead for the reason. A narrow screen shows the
// leads or the open lead, one at a time.

interface Card extends ActionLead {
  Status: string; Classification?: string; ReadyForCrm?: boolean | number; CrmApplicationId?: number; InCrmApplication?: number; BhkPreference?: string; PropertyType?: string; BudgetMin?: number; BudgetMax?: number; CreatedAt: string;
  AssignedSalespersonId?: number; SalespersonName?: string; TeamLeadName?: string; NextFollowupDate?: string; SaidAt?: string; LostReason?: string;
  StageSince: string; VisitId?: number; VisitDate?: string; VisitTime?: string; LikedUnit?: string;
}
interface Board {
  stages: Record<string, { Leads: number; Budget: number | null; Days: number | null }>;
  figures: Record<string, number>; cards: Card[]; moves: Record<string, string[]>; lostReasons: string[]; quietDays: number; stuckDays: number;
}
const WORKING = LEAD_STAGES.filter((s) => !LEAD_CLOSED_STATUSES.includes(s.key));
const FINISHED = LEAD_STAGES.filter((s) => LEAD_CLOSED_STATUSES.includes(s.key));
const FIGURES: { key: string; label: string; icon: React.ElementType; bad?: boolean; why: (b: Board) => string }[] = [
  { key: "Overdue", label: "Overdue calls", icon: AlarmClock, bad: true, why: () => "The day to call them has passed" },
  { key: "NotGiven", label: "No salesperson", icon: UserX, why: () => "Nobody is working on them yet" },
  { key: "Quiet", label: "Gone quiet", icon: MoonStar, why: (b) => `Nobody has spoken to them for ${b.quietDays} days` },
  { key: "Stuck", label: "Stuck in stage", icon: Hourglass, why: (b) => `More than ${b.stuckDays} days in one stage` },
];
const PAGE = 25;
const mainBtn = "inline-flex items-center justify-center gap-1.5 min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white";
const TONES: Record<string, string> = {
  "text-red-600": "bg-red-500/10 text-red-700 dark:text-red-300", "text-amber-600": "bg-amber-500/10 text-amber-800 dark:text-amber-300", "text-emerald-600": "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
};
const wantsOf = (c: Card) => [c.BhkPreference || c.PropertyType, budgetText({ ...c })].filter(Boolean).join(" · ") || "Budget not known";
const daysAt = (c: Card) => Math.max(0, Math.floor((Date.now() - new Date(c.StageSince).getTime()) / 86_400_000));

/** What comes next for a lead: its visit, its next call, or how it ended. */
const nextStep = (c: Card) => {
  if (c.Status === "Converted") return { text: "With CRM", tone: "text-muted-foreground" };
  if (c.Status === "Booking") return { text: "Booked", tone: "text-emerald-600" };
  if (c.Status === "Lost") return { text: c.LostReason || "No reason given", tone: "text-muted-foreground" };
  const n = dueIn(c.VisitDate);
  if (n !== null) {
    const time = c.VisitTime ? ` ${c.VisitTime.slice(0, 5)}` : "";
    return n < 0 ? { text: `Visit ${plural(-n, "day")} overdue`, tone: "text-red-600" }
      : { text: `Visit ${n === 0 ? "today" : n === 1 ? "tomorrow" : fmtDay(c.VisitDate)}${time}`, tone: n === 0 ? "text-amber-600" : "text-foreground" };
  }
  const { text, tone } = nextCall(c);
  const dated = dueIn(c.NextFollowupDate) !== null;
  return { text: dated ? `Call ${/^(Today|Tomorrow)$/.test(text) ? text.toLowerCase() : text}` : text === "No date set" ? "No next call set" : text, tone };
};

/** The open lead: who they are, what is next, what to do about it, where it can move, and everything that happened. */
const OpenLead: React.FC<{
  c: Card; targets: string[]; stuckDays: number; busy: boolean; canGive: boolean; canSend: boolean; onMove: (to: string) => void; onAsk: (what: Asking["what"]) => void; onMissed: () => void; onBack: () => void;
}> = ({ c, targets, stuckDays, busy, canGive, canSend, onMove, onAsk, onMissed, onBack }) => {
  const { canDoAction } = useAuth();
  const canLog = canDoAction("sa-inquiry", "create");
  const closed = LEAD_CLOSED_STATUSES.includes(c.Status);
  const next = nextStep(c);
  const days = daysAt(c);
  const history = useQuery<HistoryRow[]>({
    queryKey: ["sa-lead", c.Id, "history"],
    queryFn: async () => {
      const res = await fetchWithAuth(`/api/sa/leads/${c.Id}/history`);
      if (!res.ok) throw await failure(res, "Couldn't load the history.");
      return res.json();
    },
  });
  // On a narrow screen it takes the place of the list, which may have been scrolled far down.
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!window.matchMedia("(min-width: 1280px)").matches) top.current?.scrollIntoView({ block: "start" }); }, []);
  return (
    <div ref={top} className="scroll-mt-20 space-y-4 p-4 sm:p-5">
      <button type="button" onClick={onBack} className={`${leadBtn} xl:hidden`}><ArrowLeft size={13} /> Back to leads</button>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold text-foreground"><span className="min-w-0 break-words">{c.CustomerName || c.LeadUid}</span>{InterestTag(c.Classification)}</h2>
          <p className="text-sm text-muted-foreground">{[c.Mobile, wantsOf(c)].filter(Boolean).join(" · ")}{c.LikedUnit && ` · Liked ${c.LikedUnit}`}</p>
          <p className="text-sm text-muted-foreground">
            {c.SalespersonName ? `With ${c.SalespersonName}` : <span className="text-amber-700 dark:text-amber-300">No salesperson</span>}{c.TeamLeadName && `, team lead ${c.TeamLeadName}`}
            {canGive && !closed && <button type="button" onClick={() => onAsk("give")} className="ml-2 font-medium text-primary hover:underline">{c.SalespersonName ? "Change" : "Give to a salesperson"}</button>}
          </p>
        </div>
        <Link to={leadPath(c.Id)} className={leadBtn}>Full details <ArrowUpRight size={13} /></Link>
      </div>

      <div className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg px-3 py-2.5 text-sm ${TONES[next.tone] ?? "bg-muted text-foreground"}`}>
        <span className="flex items-center gap-2 font-medium"><CalendarClock size={15} className="shrink-0" /> {next.text}</span>
        {!closed && days > 0 && <span className={`text-xs ${days > stuckDays ? "font-semibold" : ""}`}>{plural(days, "day")} at this stage</span>}
      </div>

      <div className="flex flex-wrap gap-2">
        <LeadActionButtons lead={c} closed={closed} />
        {canLog && !closed && <button type="button" disabled={busy} onClick={onMissed} className={leadBtn}><PhoneMissed size={13} /> Not answered</button>}
        {canLog && !closed && <button type="button" onClick={() => onAsk("later")} className={leadBtn}><CalendarClock size={13} /> Reschedule</button>}
      </div>

      {(targets.length > 0 || canSend) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <span className="text-sm font-semibold text-foreground">Move to</span>
          {LEAD_STAGES.filter((t) => targets.includes(t.key)).map((t) => (
            <button key={t.key} type="button" disabled={busy} onClick={() => onMove(t.key)} className={`${leadBtn} disabled:opacity-40 ${t.key === "Lost" ? "text-red-600" : ""}`}>{t.label}</button>
          ))}
          {canSend && <button type="button" disabled={busy} onClick={() => onAsk("crm")} className={mainBtn}><CheckCircle2 size={13} /> Send to CRM</button>}
        </div>
      )}

      {history.error ? <p className="text-sm text-red-600">{(history.error as Error).message}</p>
        : history.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : <LeadHistory rows={history.data ?? []} />}
    </div>
  );
};

type Asking = { what: "visit" | "came" | "lost" | "give" | "reopen" | "crm" | "later"; lead: Card; to?: string };

const SaLeadPipeline: React.FC = () => {
  usePageRights("sa-leads");
  const qc = useQueryClient();
  const { currentUser, canDoAction } = useAuth();
  const { get, change, typed, setTyped } = useAddressFilters();
  const manager = currentUser?.role !== "sales_person";
  const canEdit = canDoAction("sa-leads", "edit");
  const canCreate = canDoAction("sa-leads", "create");
  const [importing, setImporting] = useState(false);
  const people = useSalespeople(manager);
  const { data: campaigns = [] } = useCampaignNames();
  const [size, setSize] = useState(PAGE);
  const [dragging, setDragging] = useState<Card | null>(null);
  const [over, setOver] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);

  const figure = FIGURES.find((x) => x.key === get("figure"));
  const query = new URLSearchParams(Object.entries({
    q: get("q"), interest: get("interest"), campaign: get("campaign"), whose: manager ? get("whose") : "", figure: figure?.key ?? "",
    show: LEAD_STAGES.map((s) => `${s.key}:${size}`).join(","),
  }).filter(([, v]) => v)).toString();
  const { data, error, isLoading, isFetching, dataUpdatedAt, refetch } = useQuery<Board>({
    queryKey: ["sa-lead-board", query],
    queryFn: async () => {
      const res = await fetchWithAuth(`/api/sa/leads/board?${query}`);
      if (!res.ok) throw await failure(res, "Couldn't load the board.");
      return res.json();
    },
    staleTime: 30_000, placeholderData: keepPreviousData,
  });

  // Giving a lead to someone and booking a visit have rights of their own. One CRM has an application for stays with CRM.
  const targetsOf = (c: Card) => (!canEdit || c.InCrmApplication ? [] : (data?.moves[c.Status] ?? []).filter((t) => t !== c.Status).filter((t) =>
    t === "Assigned" ? manager : t === "VisitScheduled" ? canDoAction("sa-site-visits", "create") : true));
  const run = async (lead: Card, work: () => Promise<unknown>, done: string) => {
    setBusy(lead.Id);
    try {
      await work();
      toast.success(done);
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setBusy(null); }
  };
  const save = (lead: Card, to: string) =>
    run(lead, () => send(`/api/sa/leads/${lead.Id}`, "PUT", { Status: to }, "Couldn't move the lead."), `${lead.CustomerName || lead.LeadUid} moved to ${stageLabel(to)}`);
  const move = (lead: Card, to: string) => {
    if (!targetsOf(lead).includes(to)) return;
    const what = to === "VisitScheduled" ? "visit" : to === "Lost" ? "lost" : to === "Assigned" ? "give" : lead.Status === "Lost" ? "reopen"
      : to === "Visited" && lead.VisitId !== undefined && canDoAction("sa-site-visits", "edit") ? "came" : null;
    if (what) setAsking({ what, lead, to });
    else save(lead, to);
  };
  const drop = (to: string) => { if (dragging) move(dragging, to); setDragging(null); setOver(""); };

  const f = data?.figures;
  const reached = f?.AllLeads && f.Booked ? (f.Booked / f.AllLeads) * 100 : null;
  // A new filter starts at the first stage that has a lead for it.
  const filter = (patch: Record<string, string>) => { setSize(PAGE); change({ stage: "", lead: "", ...patch }); };
  const filtered = !!(get("q") || figure || get("interest") || get("campaign") || get("whose"));
  const none = !!f && !f.AllLeads && !filtered;
  const stage = LEAD_STAGES.find((s) => s.key === get("stage")) ?? LEAD_STAGES.find((s) => data?.stages[s.key]) ?? LEAD_STAGES[0];
  const sum = data?.stages[stage.key];
  const cards = data?.cards.filter((c) => c.Status === stage.key) ?? [];
  const left = (sum?.Leads ?? 0) - cards.length;
  // The lead pressed, or the first of the list. A narrow screen opens one only when it is pressed.
  const pressed = cards.find((c) => String(c.Id) === get("lead"));
  const lead = pressed ?? cards[0];
  const allowed = dragging ? targetsOf(dragging) : [];

  const zone = (key: string) => ({
    onDragOver: (e: React.DragEvent) => { if (allowed.includes(key)) { e.preventDefault(); if (over !== key) setOver(key); } },
    onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(""); },
    onDrop: (e: React.DragEvent) => { e.preventDefault(); drop(key); },
  });
  const stageButton = (s: (typeof LEAD_STAGES)[number]) => (
    <button key={s.key} type="button" aria-pressed={stage.key === s.key} title={s.hint} onClick={() => { setSize(PAGE); change({ stage: s.key, lead: "" }); }} {...zone(s.key)}
      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-1 text-left text-sm transition-colors ${allowed.includes(s.key) ? (over === s.key ? "border-primary bg-primary/15" : "border-dashed border-primary")
        : `border-transparent ${stage.key === s.key ? "bg-primary/10 font-semibold text-primary" : "text-foreground hover:bg-muted"}`} ${dragging && !allowed.includes(s.key) ? "opacity-50" : ""}`}>
      <span>{s.label}</span><span className={`tabular-nums ${data?.stages[s.key] ? "" : "text-muted-foreground"}`}>{data?.stages[s.key]?.Leads ?? 0}</span>
    </button>
  );
  const heading = "px-3 pb-1 text-xs font-medium text-muted-foreground";

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Pipeline", "Stage Board"]} title="Stage Board"
      subtitle={!f || none ? "Follow every lead from the first call to the booking"
        : [`${plural(f.OpenLeads, "open lead")}${f.OpenBudget ? ` worth ${rupees(f.OpenBudget)}` : ""}`, reached === null ? "No booking yet" : `${reached < 1 ? "Fewer than 1" : Math.round(reached)} in 100 leads book`].join("  ·  ")}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />
          <Link to="/sales-automation/leads" className={leadBtn}><List size={13} /> All Leads</Link>
          {canCreate && <button type="button" onClick={() => setImporting(true)} className={leadBtn}><Upload size={13} /> Import</button>}
          {canCreate && <Link to="/sales-automation/leads?addFor=new" className={mainBtn}><Plus size={14} /> Add lead</Link>}
        </div>
      }>
      {error && !data ? <p className="rounded-xl border border-border bg-card p-6 text-sm text-red-600">{(error as Error).message}</p>
        : isLoading || !data ? <p className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">Loading…</p> : (
          <div className="overflow-hidden rounded-xl border border-border bg-card xl:grid xl:h-[calc(100vh-14rem)] xl:min-h-[34rem] xl:grid-cols-[12rem_19rem_minmax(0,1fr)]">
            <nav aria-label="Stages" className="hidden space-y-3 overflow-y-auto border-r border-border p-2 thin-scroll xl:block">
              <div className="space-y-0.5"><p className={heading}>In progress</p>{WORKING.map(stageButton)}</div>
              <div className="space-y-0.5"><p className={heading}>Finished</p>{FINISHED.map(stageButton)}</div>
              {!none && (
                <div className="space-y-0.5">
                  <p className={heading}>Needs attention</p>
                  {FIGURES.map((x) => {
                    const n = data.figures[x.key] ?? 0;
                    return (
                      <button key={x.key} type="button" aria-pressed={figure === x} title={x.why(data)} onClick={() => filter({ figure: figure === x ? "" : x.key })}
                        className={`flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-1 text-left text-sm ${figure === x ? "bg-primary/10 font-semibold text-primary" : "text-foreground hover:bg-muted"}`}>
                        <x.icon size={14} className="shrink-0 text-muted-foreground" /><span className="flex-1">{x.label}</span>
                        <span className={`tabular-nums ${!n ? "text-muted-foreground" : x.bad ? "font-semibold text-red-600" : "font-semibold text-amber-700 dark:text-amber-300"}`}>{n}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </nav>

            {none ? (
              <div className="flex flex-col items-center justify-center gap-4 px-6 py-16 text-center xl:col-span-2">
                <span className="grid h-14 w-14 place-items-center rounded-full bg-primary/10 text-primary"><Upload size={24} /></span>
                <div>
                  <h2 className="text-lg font-semibold text-foreground">No leads yet</h2>
                  <p className="mt-1 max-w-md text-sm text-muted-foreground">Import a list from Excel, Meta, Google Ads or a property portal, or add leads one at a time. Leads from connected ads arrive by themselves.</p>
                </div>
                <div className="flex flex-wrap justify-center gap-2">
                  {canCreate && <button type="button" onClick={() => setImporting(true)} className={mainBtn}><Upload size={13} /> Import leads</button>}
                  {canCreate && <Link to="/sales-automation/leads?addFor=new" className={leadBtn}><Plus size={13} /> Add lead</Link>}
                  <Link to="/sales-automation/campaigns" className={leadBtn}><Megaphone size={13} /> Connect ads</Link>
                </div>
              </div>
            ) : (
              <>
                <section aria-label={`${stage.label} leads`} className={`min-w-0 flex-col border-border xl:flex xl:min-h-0 xl:border-r ${pressed ? "hidden" : "flex"}`}>
                  <div className="space-y-2 border-b border-border p-3">
                    <div className="grid grid-cols-2 gap-2 xl:hidden">
                      <select value={stage.key} onChange={(e) => { setSize(PAGE); change({ stage: e.target.value, lead: "" }); }} aria-label="Stage" className="min-h-11 min-w-0 rounded-md border border-border bg-background px-2 text-sm font-medium">
                        {LEAD_STAGES.map((s) => <option key={s.key} value={s.key}>{s.label} ({data.stages[s.key]?.Leads ?? 0})</option>)}
                      </select>
                      <select value={figure?.key ?? ""} onChange={(e) => filter({ figure: e.target.value })} aria-label="Needs attention" className="min-h-11 min-w-0 rounded-md border border-border bg-background px-2 text-sm">
                        <option value="">Needs attention</option>
                        {FIGURES.map((x) => <option key={x.key} value={x.key}>{x.label} ({data.figures[x.key] ?? 0})</option>)}
                      </select>
                    </div>
                    <label className="relative block">
                      <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                      <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name or mobile" aria-label="Search leads" className="h-9 w-full rounded-md border border-border bg-background pl-8 pr-2 text-sm" />
                    </label>
                    <div className="flex flex-wrap gap-2 [&>select]:flex-1">
                      {manager && <GridSelect label="Everyone" value={get("whose")} onChange={(v) => filter({ whose: v })} options={people.map((u) => [String(u.Id), u.Name] as const)} />}
                      <GridSelect label="Any interest" value={get("interest")} onChange={(v) => filter({ interest: v })} options={LEAD_CLASSIFICATIONS.map((c) => [c, getStatusLabel(c)] as const)} />
                      {campaigns.length > 0 && <GridSelect label="Any campaign" value={get("campaign")} onChange={(v) => filter({ campaign: v })} options={campaigns.map((c) => [String(c.Id), c.Name] as const)} />}
                    </div>
                    <div className="flex items-baseline justify-between gap-2 pt-1">
                      <h2 className="text-sm font-semibold text-foreground">{stage.label} <span className="font-normal text-muted-foreground tabular-nums">{sum?.Leads ?? 0}</span></h2>
                      {filtered && <button type="button" onClick={() => { setTyped(""); filter({ q: "", figure: "", interest: "", campaign: "", whose: "" }); }} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"><X size={12} /> Clear filters</button>}
                    </div>
                    <p className="text-xs text-muted-foreground">{sum ? [sum.Budget && `${rupees(sum.Budget)} budget`, !LEAD_CLOSED_STATUSES.includes(stage.key) && sum.Days !== null && `${plural(Math.round(sum.Days), "day")} on average`].filter(Boolean).join(" · ") || stage.hint : stage.hint}</p>
                  </div>
                  <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto thin-scroll">
                    {cards.map((c) => {
                      const next = nextStep(c);
                      const on = lead?.Id === c.Id;
                      return (
                        <li key={c.Id}>
                          <button type="button" aria-current={on || undefined} onClick={() => change({ lead: String(c.Id), stage: stage.key })}
                            draggable={targetsOf(c).length > 0 && busy !== c.Id} onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(c.Id)); setDragging(c); setOver(""); }} onDragEnd={() => setDragging(null)}
                            className={`w-full space-y-0.5 border-l-[3px] px-3 py-2.5 text-left ${on ? "border-l-transparent xl:border-l-primary xl:bg-primary/10" : "border-l-transparent"} hover:bg-muted ${busy === c.Id || dragging?.Id === c.Id ? "opacity-40" : ""}`}>
                            <span className="flex items-start justify-between gap-2"><span className="min-w-0 break-words text-sm font-medium text-foreground">{c.CustomerName || c.LeadUid}</span>{InterestTag(c.Classification)}</span>
                            <span className="block text-xs text-muted-foreground">{wantsOf(c)}</span>
                            <span className="flex items-baseline justify-between gap-2 text-xs"><span className={`font-medium ${next.tone}`}>{next.text}</span>{manager && <span className="min-w-0 truncate text-muted-foreground">{c.SalespersonName}</span>}</span>
                          </button>
                        </li>
                      );
                    })}
                    {left > 0 && <li className="p-3">{cards.length < 200
                      ? <button type="button" disabled={isFetching} onClick={() => setSize(cards.length + PAGE)} className={`${leadBtn} w-full disabled:opacity-40`}>Show more ({left})</button>
                      : <Link to={`/sales-automation/leads?stage=${stage.key}`} className={`${leadBtn} w-full`}>See all {sum!.Leads} in All Leads</Link>}</li>}
                    {!cards.length && <li className="px-4 py-10 text-center text-sm text-muted-foreground">{filtered ? "No leads match" : "No leads at this stage"}</li>}
                  </ul>
                </section>

                <section aria-label="Open lead" className={`min-w-0 xl:block xl:min-h-0 xl:overflow-y-auto thin-scroll ${pressed ? "" : "hidden"}`}>
                  {lead ? (
                    <OpenLead key={lead.Id} c={lead} targets={targetsOf(lead)} stuckDays={data.stuckDays} busy={busy === lead.Id} canGive={manager && canEdit} canSend={canEdit && !!lead.ReadyForCrm && !lead.CrmApplicationId}
                      onMove={(to) => move(lead, to)} onAsk={(what) => setAsking({ what, lead })} onBack={() => change({ lead: "" })}
                      onMissed={() => run(lead, () => logMissedCall(lead.Id, "Not Answered"), "Saved. Call again tomorrow.")} />
                  ) : <p className="grid h-full place-items-center p-8 text-center text-sm text-muted-foreground">{filtered ? "Change or clear the filters to see leads." : stage.next}</p>}
                </section>
              </>
            )}
          </div>
        )}

      {importing && <LeadImportDialog onClose={() => setImporting(false)} sourceFields={IMPORT_SOURCE_FIELDS} listFields={IMPORT_LIST_FIELDS} canEdit={canEdit} />}
      {asking?.what === "visit" && <ScheduleVisitDialog lead={asking.lead} onClose={() => setAsking(null)} />}
      {asking?.what === "came" && <VisitResultDialog visitId={asking.lead.VisitId!} came onClose={() => setAsking(null)} />}
      {asking?.what === "lost" && <LostDialog lead={asking.lead} reasons={data?.lostReasons ?? []} onClose={() => setAsking(null)} />}
      {asking?.what === "give" && <OwnerDialog leads={[asking.lead]} onClose={() => setAsking(null)} />}
      {asking?.what === "reopen" && <LeadConfirm title="Reopen Lead" lead={asking.lead} onClose={() => setAsking(null)} onConfirm={() => { const a = asking; setAsking(null); save(a.lead, a.to!); }} />}
      {asking?.what === "crm" && <LeadConfirm title="Send to CRM" lead={asking.lead} onClose={() => setAsking(null)} onConfirm={() => { const { lead: l } = asking; setAsking(null); run(l, () => send(`/api/sa/leads/${l.Id}/convert`, "PUT", {}, "Couldn't update the lead."), "Lead sent to CRM"); }} />}
      {asking?.what === "later" && <RescheduleDialog items={[{ kind: "lead", id: asking.lead.Id, lead: asking.lead }]} onClose={() => setAsking(null)} />}
    </SalesAutoShell>
  );
};

export default SaLeadPipeline;
