import React, { useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { List, Search, X } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshSa, useAddressFilters, useCampaignNames } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { getStatusLabel } from "@/components/StatusBadge";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { LEAD_CLASSIFICATIONS, LEAD_CLOSED_STATUSES, LEAD_STAGES, stageLabel } from "@/components/sa/leadStages";
import { LeadActionButtons, leadBtn, LeadConfirm, LostDialog, OwnerDialog, ScheduleVisitDialog, send, useSalespeople, VisitResultDialog, type ActionLead } from "@/components/sa/LeadActions";
import { budgetText, dueIn, FigureButton, fmtDay, InterestTag, leadPath, nextCall, plural, rupees, SummaryBand } from "@/components/sa/saCells";

// Every lead under its stage, and moving it on: by dragging the card or with "Move to". Where a lead may go is the
// server's rule (STATUS_TRANSITIONS); a visit asks for its date and a lost lead for the reason.

interface Card extends ActionLead {
  Status: string; Classification?: string; BhkPreference?: string; PropertyType?: string; BudgetMin?: number; BudgetMax?: number; CreatedAt: string;
  AssignedSalespersonId?: number; SalespersonName?: string; TeamLeadName?: string; NextFollowupDate?: string; SaidAt?: string; LostReason?: string;
  StageSince: string; VisitId?: number; VisitDate?: string; VisitTime?: string; LikedUnit?: string;
}
interface Board {
  stages: Record<string, { Leads: number; Budget: number | null; Days: number | null }>;
  figures: Record<string, number>; cards: Card[]; moves: Record<string, string[]>; lostReasons: string[]; quietDays: number; stuckDays: number;
}
const FIGURES = [
  { key: "Quiet", label: "Gone quiet", tone: "text-amber-300" },
  { key: "Overdue", label: "Overdue calls", tone: "text-red-300" },
  { key: "NotGiven", label: "No salesperson", tone: "text-amber-300" },
  { key: "Stuck", label: "Stuck in stage", tone: "text-amber-300" },
];
const MORE = 20;
const selectCls = "min-h-9 min-w-0 rounded-lg border border-border bg-background px-2 text-sm max-sm:flex-1 max-sm:basis-[40%]";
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

const LeadCard: React.FC<{ c: Card; targets: string[]; stuckDays: number; busy: boolean; dragged: boolean; onDrag: (c: Card | null) => void; onMove: (c: Card, to: string) => void }> = ({ c, targets, stuckDays, busy, dragged, onDrag, onMove }) => {
  const closed = LEAD_CLOSED_STATUSES.includes(c.Status);
  const next = nextStep(c);
  const days = daysAt(c);
  const wants = [c.BhkPreference || c.PropertyType, budgetText({ ...c })].filter(Boolean).join(" · ");
  return (
    <li draggable={targets.length > 0 && !busy} onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(c.Id)); onDrag(c); }} onDragEnd={() => onDrag(null)}
      className={`rounded-lg border border-border bg-card p-3 space-y-1 shadow-sm ${targets.length ? "sm:cursor-grab" : ""} ${dragged || busy ? "opacity-40" : ""}`}>
      <div className="flex items-start justify-between gap-2">
        <Link to={leadPath(c.Id)} draggable={false} className="min-w-0 break-words text-sm font-semibold text-foreground hover:text-primary hover:underline">{c.CustomerName || c.LeadUid}</Link>
        {InterestTag(c.Classification)}
      </div>
      <p className="text-xs text-foreground">{wants || "Budget not known"}</p>
      <p className="text-xs">
        {c.SalespersonName ? <span className="text-muted-foreground">{c.SalespersonName}</span> : <span className="text-amber-700 dark:text-amber-300">No salesperson{c.TeamLeadName ? ` (team lead ${c.TeamLeadName})` : ""}</span>}
      </p>
      <p className={`text-xs font-medium ${next.tone}`}>{next.text}{c.LikedUnit && <span className="font-normal text-muted-foreground"> · Liked {c.LikedUnit}</span>}</p>
      {!closed && days > 0 && <p className={`text-xs ${days > stuckDays ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}`}>{plural(days, "day")} in this stage</p>}
      <div className="flex items-center gap-1.5 pt-1">
        <LeadActionButtons lead={c} closed={closed} compact />
        {targets.length > 0 && (
          <select value="" disabled={busy} aria-label={`Move ${c.CustomerName || c.LeadUid} to`} onChange={(e) => e.target.value && onMove(c, e.target.value)} className="min-h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-1.5 text-xs">
            <option value="">Move to</option>
            {targets.map((t) => <option key={t} value={t}>{stageLabel(t)}</option>)}
          </select>
        )}
      </div>
    </li>
  );
};

type Asking = { what: "visit" | "came" | "lost" | "give" | "reopen"; lead: Card; to: string };

const SaLeadPipeline: React.FC = () => {
  usePageRights("sa-leads");
  const qc = useQueryClient();
  const { currentUser, canDoAction } = useAuth();
  const { get, change, typed, setTyped } = useAddressFilters();
  const manager = currentUser?.role !== "sales_person";
  const canEdit = canDoAction("sa-leads", "edit");
  const people = useSalespeople(manager);
  const { data: campaigns = [] } = useCampaignNames();
  const [show, setShow] = useState<Record<string, number>>({});
  const [dragging, setDragging] = useState<Card | null>(null);
  const [over, setOver] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);

  const figure = FIGURES.find((x) => x.key === get("figure"));
  const query = new URLSearchParams(Object.entries({
    q: get("q"), interest: get("interest"), campaign: get("campaign"), whose: manager ? get("whose") : "", figure: figure?.key ?? "",
    show: Object.entries(show).map(([k, n]) => `${k}:${n}`).join(","),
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

  // Giving a lead to someone and booking a visit have rights of their own.
  const targetsOf = (c: Card) => (!canEdit ? [] : (data?.moves[c.Status] ?? []).filter((t) => t !== c.Status).filter((t) =>
    t === "Assigned" ? manager : t === "VisitScheduled" ? canDoAction("sa-site-visits", "create") : true));
  const save = async (lead: Card, to: string) => {
    setBusy(lead.Id);
    try {
      await send(`/api/sa/leads/${lead.Id}`, "PUT", { Status: to }, "Couldn't move the lead.");
      toast.success(`${lead.CustomerName || lead.LeadUid} moved to ${stageLabel(to)}`);
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setBusy(null); }
  };
  const move = (lead: Card, to: string) => {
    if (!targetsOf(lead).includes(to)) return;
    const what = to === "VisitScheduled" ? "visit" : to === "Lost" ? "lost" : to === "Assigned" ? "give" : lead.Status === "Lost" ? "reopen"
      : to === "Visited" && lead.VisitId && canDoAction("sa-site-visits", "edit") ? "came" : null;
    if (what) setAsking({ what, lead, to });
    else save(lead, to);
  };
  const drop = (to: string) => { if (dragging) move(dragging, to); setDragging(null); setOver(""); };

  const f = data?.figures;
  const booked = f?.AllLeads ? (f.Booked / f.AllLeads) * 100 : 0;
  const filter = (patch: Record<string, string>) => { setShow({}); change(patch); };
  const filtered = !!(get("q") || figure || get("interest") || get("campaign") || get("whose"));
  // A phone shows one stage at a time.
  const stage = LEAD_STAGES.some((s) => s.key === get("stage")) ? get("stage") : LEAD_STAGES.find((s) => data?.stages[s.key])?.key ?? "New";
  const allowed = dragging ? targetsOf(dragging) : [];

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Pipeline", "Stage Board"]} title="Stage Board"
      action={
        <div className="flex flex-wrap items-center gap-2">
          <RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />
          <Link to="/sales-automation/leads" className={leadBtn}><List size={13} /> All Leads</Link>
        </div>
      }>
      {f && (
        <SummaryBand title={`${plural(f.OpenLeads, "open lead")}${f.OpenBudget ? `, ${rupees(f.OpenBudget)} budget` : ""}`}
          lines={[f.AllLeads > 0 && (f.Booked ? `${booked < 1 ? "Fewer than 1" : Math.round(booked)} of every 100 leads reach a booking` : "No lead has reached a booking yet")]}>
          {FIGURES.map((x) => (
            <FigureButton key={x.key} value={f[x.key] ?? 0} label={x.label} tone={x.tone} on={figure === x} onClick={() => filter({ figure: figure === x ? "" : x.key })}
              title={x.key === "Quiet" ? `Nobody has spoken to them for ${data.quietDays} days` : x.key === "Stuck" ? `More than ${data.stuckDays} days in one stage` : undefined} />
          ))}
        </SummaryBand>
      )}

      <div className="rounded-xl border border-border bg-card p-3 sm:p-4 flex flex-wrap items-center gap-2">
        <label className="relative flex-1 min-w-[12rem] max-sm:basis-full">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name or mobile" aria-label="Search leads" className="w-full min-h-9 rounded-lg border border-border bg-background pl-8 pr-2 text-sm" />
        </label>
        {manager && (
          <select value={get("whose")} onChange={(e) => filter({ whose: e.target.value })} aria-label="Salesperson" className={selectCls}>
            <option value="">Everyone</option>
            {people.map((u) => <option key={u.Id} value={u.Id}>{u.Name}</option>)}
          </select>
        )}
        {campaigns.length > 0 && (
          <select value={get("campaign")} onChange={(e) => filter({ campaign: e.target.value })} aria-label="Campaign" className={selectCls}>
            <option value="">Any campaign</option>
            {campaigns.map((c) => <option key={c.Id} value={c.Id}>{c.Name}</option>)}
          </select>
        )}
        <select value={get("interest")} onChange={(e) => filter({ interest: e.target.value })} aria-label="Interest" className={selectCls}>
          <option value="">Any interest</option>
          {LEAD_CLASSIFICATIONS.map((c) => <option key={c} value={c}>{getStatusLabel(c)}</option>)}
        </select>
        {filtered && <button type="button" onClick={() => { setTyped(""); filter({ q: "", figure: "", interest: "", campaign: "", whose: "" }); }} className="inline-flex items-center gap-1 min-h-9 px-2 text-xs text-primary hover:underline"><X size={13} /> Clear</button>}
      </div>

      {error && !data ? <p className="rounded-xl border border-border bg-card p-6 text-sm text-red-600">{(error as Error).message}</p>
        : isLoading || !data ? <p className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">Loading…</p> : (
          <>
            <div className="sm:hidden"><select value={stage} onChange={(e) => change({ stage: e.target.value })} aria-label="Stage" className="w-full min-h-11 rounded-lg border border-border bg-background px-3 text-sm font-medium">
              {LEAD_STAGES.map((s) => <option key={s.key} value={s.key}>{s.label} ({data.stages[s.key]?.Leads ?? 0})</option>)}
            </select></div>
            <div className="relative flex items-start gap-3 sm:overflow-x-auto pb-2 thin-scroll">
              {LEAD_STAGES.map((s) => {
                const sum = data.stages[s.key];
                const cards = data.cards.filter((c) => c.Status === s.key);
                const left = (sum?.Leads ?? 0) - cards.length;
                const can = allowed.includes(s.key);
                return (
                  <section key={s.key} aria-label={s.label}
                    onDragOver={(e) => { if (can) { e.preventDefault(); if (over !== s.key) setOver(s.key); } }}
                    onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(""); }}
                    onDrop={(e) => { e.preventDefault(); drop(s.key); }}
                    className={`w-full sm:w-[17rem] shrink-0 rounded-xl border bg-muted/40 ${stage === s.key ? "" : "max-sm:hidden"} ${can ? (over === s.key ? "border-primary bg-primary/10" : "border-primary border-dashed") : "border-border"} ${dragging && !can && dragging.Status !== s.key ? "opacity-50" : ""}`}>
                    <header className="rounded-t-xl border-t-4 px-3 pt-2 pb-2.5" style={{ borderTopColor: s.hex }}>
                      <h2 className="flex items-baseline justify-between gap-2 text-sm font-semibold text-foreground"><span>{s.label}</span><span className="tabular-nums">{sum?.Leads ?? 0}</span></h2>
                      <p className="text-xs text-muted-foreground">
                        {sum ? [sum.Budget ? `${rupees(sum.Budget)} budget` : "Budget not known", !LEAD_CLOSED_STATUSES.includes(s.key) && sum.Days !== null && `${plural(Math.round(sum.Days), "day")} on average`].filter(Boolean).join(" · ") : "No leads"}
                      </p>
                    </header>
                    {cards.length > 0 && (
                      <ul className="relative space-y-2 px-2 pb-2 sm:max-h-[calc(100vh-16rem)] sm:min-h-[12rem] sm:overflow-y-auto thin-scroll">
                        {cards.map((c) => <LeadCard key={c.Id} c={c} targets={targetsOf(c)} stuckDays={data.stuckDays} busy={busy === c.Id} dragged={dragging?.Id === c.Id} onDrag={(x) => { setDragging(x); setOver(""); }} onMove={move} />)}
                        {left > 0 && (cards.length < 200
                          ? <li><button type="button" disabled={isFetching} onClick={() => setShow((x) => ({ ...x, [s.key]: cards.length + MORE }))} className={`${leadBtn} w-full justify-center disabled:opacity-40`}>Show more ({left})</button></li>
                          : <li><Link to={`/sales-automation/leads?stage=${s.key}`} className={`${leadBtn} w-full justify-center`}>See all {sum!.Leads} in All Leads</Link></li>)}
                      </ul>
                    )}
                    {!cards.length && <p className="px-3 pb-3 text-xs text-muted-foreground sm:min-h-[6rem]">{can ? "Drop here" : filtered ? "No leads match." : s.hint}</p>}
                  </section>
                );
              })}
            </div>
          </>
        )}

      {asking?.what === "visit" && <ScheduleVisitDialog lead={asking.lead} onClose={() => setAsking(null)} />}
      {asking?.what === "came" && <VisitResultDialog visitId={asking.lead.VisitId!} came onClose={() => setAsking(null)} />}
      {asking?.what === "lost" && <LostDialog lead={asking.lead} reasons={data?.lostReasons ?? []} onClose={() => setAsking(null)} />}
      {asking?.what === "give" && <OwnerDialog leads={[asking.lead]} onClose={() => setAsking(null)} />}
      {asking?.what === "reopen" && <LeadConfirm title="Reopen Lead" lead={asking.lead} onClose={() => setAsking(null)} onConfirm={() => { const a = asking; setAsking(null); save(a.lead, a.to); }} />}
    </SalesAutoShell>
  );
};

export default SaLeadPipeline;
