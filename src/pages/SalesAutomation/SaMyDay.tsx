import React, { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, Building2, CalendarClock, CheckCircle2, ChevronRight, ClipboardList, MapPin, Phone, PhoneMissed, Send } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { formatCompactINR } from "@/utils/formatCurrency";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshLeadActivity } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusBadge } from "@/components/StatusBadge";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { isoDay, LeadActionButtons, leadBtn, LeadCallForm, logMissedCall, MessageDialog, RescheduleDialog, type ActionLead, type Movable } from "@/components/sa/LeadActions";
import { LEAD_CLOSED_STATUSES, LEAD_STAGES, sourceLabel } from "@/components/sa/leadStages";
import { dueIn, dueText, fmtDay, leadPath, StageCell } from "@/components/sa/saCells";

// One person's day by where they stand (GET /api/sa/dashboard/my-day): the head sees teams, opens a team lead and sees
// that team, opens a salesperson and sees their calls, visits and tasks. Everyone starts at their own level and can only
// go down. A section or figure with nothing in it isn't shown.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;
type DayLead = ActionLead & { Email?: string };
interface Day {
  person: { Id: number; Name: string; Email?: string; LeadId?: number; LeadName?: string; level: "head" | "admin" | "lead" | "salesperson" | "other" }; isMe: boolean;
  admins: { Id: number; Name: string; Email: string }[];
  leads: Row[]; visits: Row[]; tasks: Row[];
  done: { Calls: number; LeadsContacted: number; Messages: number; Visits: number; Tasks: number };
  month: { Calls: number; Visits: number; Bookings: number; BookingValue: number };
  stages: Record<string, number>;
  manager: null | { level: 1 | 2; toAssign: Row[]; toAssignTotal: number; people: Row[]; teams: Row[]; noOwner: Row[]; approvals: { Kind: string; Cnt: number; Oldest: string; Amount: number | null }[]; campaigns: Row[] };
}
interface Item extends Movable {
  key: string; lead: DayLead; days: number | null; fresh: boolean; cold: boolean; closed: boolean;
  what?: string; wants: string; from?: string; said?: string; bhk?: string; budget?: number; classification?: string; stage?: string;
}

const MY_DAY = "sa-my-day";
const useDay = (who: string | null) => useQuery<Day>({
  queryKey: [MY_DAY, who ?? "me"],
  staleTime: 30_000,
  queryFn: async () => {
    const res = await fetchWithAuth(`/api/sa/dashboard/my-day${who ? `?who=${who}` : ""}`);
    if (!res.ok) throw await failure(res, "Couldn't load the day.");
    return res.json();
  },
});

const rupees = (v: unknown) => `₹${formatCompactINR(v)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const budgetText = (r: Row) => [...new Set([r.BudgetMin, r.BudgetMax].filter((v) => Number(v) > 0).map(rupees))].join(" – ");
const wantsText = (r: Row) => [r.BhkPreference, r.PropertyType, r.PreferredLocation, budgetText(r)].filter(Boolean).join(" · ");
const fromText = (r: Row) => [r.CampaignName, r.PlatformName || (r.SourceType ? sourceLabel(r.SourceType) : "")].filter(Boolean).join(", ");
const ago = (d: unknown) => { const n = -(dueIn(d) ?? 0); return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`; };

const base = (r: Row, date: unknown) => ({
  lead: { Id: r.LeadId, CustomerName: r.CustomerName, LeadUid: r.LeadUid, Mobile: r.Mobile, Email: r.Email },
  days: dueIn(date), fresh: false, cold: false, wants: wantsText(r), classification: r.Classification,
  closed: LEAD_CLOSED_STATUSES.includes(r.LeadStatus), bhk: r.BhkPreference, budget: r.BudgetMax,
});
const toItems = (d: Day): Item[] => {
  const toAssign = new Set(d.manager?.toAssign.map((l) => l.Id));
  return [
    ...d.leads.filter((r) => !toAssign.has(r.LeadId)).map((r): Item => {
      // A logged call's summary starts with its outcome; drop it when there is more to read.
      const words = r.SaidOutcome && r.Said?.startsWith(`${r.SaidOutcome} — `) ? r.Said.slice(r.SaidOutcome.length + 3) : r.Said;
      return { ...base(r, r.NextFollowupDate), key: `lead-${r.LeadId}`, kind: "lead", id: r.LeadId, fresh: !r.SaidAt, cold: !!r.GoingCold, stage: r.Status, from: fromText(r), said: r.SaidAt ? `Last call ${ago(r.SaidAt)}: ${words || r.SaidOutcome || "no note"}` : undefined };
    }),
    ...d.visits.map((r): Item => ({ ...base(r, r.PreferredDate), key: `visit-${r.Id}`, kind: "visit", id: r.Id, time: r.PreferredTime ?? "", what: ["Site visit", r.ProjectName, r.PickupRequired && "Pickup needed"].filter(Boolean).join(" · "), said: r.CustomerNotes })),
    ...d.tasks.map((r): Item => ({ ...base(r, r.DueDate), key: `task-${r.Id}`, kind: "task", id: r.Id, what: r.Title, said: r.Description })),
  ];
};

const card = "rounded-xl border border-border bg-card";
const Section: React.FC<{ title: string; count?: number; tone?: string; action?: React.ReactNode; children: React.ReactNode }> = ({ title, count, tone, action, children }) => (
  <section className={card}>
    <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-border">
      <h2 className={`text-sm font-semibold ${tone ?? "text-foreground"}`}>{title}{count !== undefined && <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">{count}</span>}</h2>
      {action}
    </header>
    {children}
  </section>
);
const Figures: React.FC<{ rows: [string, React.ReactNode][] }> = ({ rows }) => (
  <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-3 p-4">
    {rows.map(([k, v]) => <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="text-lg font-semibold tabular-nums text-foreground">{v}</dd></div>)}
  </dl>
);

const MatchingUnits: React.FC<{ item: Item; onClose: () => void }> = ({ item, onClose }) => {
  const { data, isLoading, error } = useQuery<{ total: number; units: Row[] }>({
    queryKey: ["sa-matching-units", item.bhk, item.budget],
    queryFn: async () => {
      const res = await fetchWithAuth(`/api/unit-matrix/matching?bhk=${encodeURIComponent(item.bhk!)}${item.budget ? `&budget=${item.budget}` : ""}`);
      if (!res.ok) throw await failure(res, "Couldn't load the matching units.");
      return res.json();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle className="font-heading text-base">Matching units</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">{item.lead.CustomerName} · {item.wants}</p>
        {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p>
          : error ? <p className="text-sm text-red-600">{(error as Error).message}</p>
          : !data?.units.length ? <p className="text-sm text-muted-foreground">No available unit matches.</p>
          : (
            <>
              <ul className="divide-y divide-border rounded-lg border border-border">
                {data.units.map((u) => (
                  <li key={u.Id} className="flex items-start justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{u.UnitName} · {u.ProjectName}</p>
                      <p className="text-xs text-muted-foreground">{[u.BlockName, u.FloorNo != null && `Floor ${u.FloorNo}`, u.UnitType, u.AreaSqFt > 0 && `${Number(u.AreaSqFt).toLocaleString("en-IN")} sq ft`].filter(Boolean).join(" · ")}</p>
                    </div>
                    <span className="shrink-0 text-sm font-medium tabular-nums">{u.Price ? rupees(u.Price) : <span className="text-xs font-normal text-muted-foreground">Rate not set</span>}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">Showing {data.units.length} of {data.total}. Prices are area × rate, before GST and charges.</p>
              <Link to="/crm/unit-matrix" className="text-xs text-primary hover:underline">Open Unit Matrix</Link>
            </>
          )}
      </DialogContent>
    </Dialog>
  );
};

const ItemRow: React.FC<{ i: Item; picked?: boolean; onPick?: () => void }> = ({ i, picked, onPick }) => {
  const { canDoAction } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState<"move" | "message" | "units" | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await work(); toast.success(done); await refreshLeadActivity(qc, i.lead.Id); }
    catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setBusy(false); }
  };
  const finish = () => run(async () => {
    const [url, Status, wrong] = i.kind === "task" ? [`/api/sa/lead-tasks/${i.id}`, "Done", "Couldn't update the task."] : [`/api/sa/site-visits/${i.id}`, "Completed", "Couldn't update the site visit."];
    const res = await fetchWithAuth(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ Status }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || wrong);
  }, i.kind === "task" ? "Task completed" : `${i.lead.CustomerName}: visit marked as visited`);
  const right = { lead: "sa-lead-activities", visit: "sa-site-visits", task: "sa-lead-tasks" } as const;
  const canMove = canDoAction(right[i.kind], i.kind === "lead" ? "create" : "edit");
  const late = i.fresh || (i.days !== null && i.days < 0);
  return (
    <li className="px-4 py-3 flex gap-3">
      {onPick && <input type="checkbox" checked={!!picked} onChange={onPick} aria-label={`Select ${i.lead.CustomerName}`} className="mt-1 h-4 w-4 shrink-0 accent-primary" />}
      {!onPick && <span className="mt-1 h-4 w-4 shrink-0 text-muted-foreground">{i.kind === "visit" ? <MapPin size={15} /> : i.kind === "task" ? <ClipboardList size={15} /> : null}</span>}
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {i.kind === "visit" && i.time && <span className="text-sm font-semibold tabular-nums">{i.time.slice(0, 5)}</span>}
          <Link to={leadPath(i.lead.Id)} className="text-sm font-semibold text-foreground hover:text-primary hover:underline">{i.lead.CustomerName || i.lead.LeadUid}</Link>
          {i.classification && <StatusBadge status={i.classification} />}
          {i.stage && StageCell(i.stage)}
          <span className={`inline-flex items-center gap-1 text-xs font-medium ${late ? "text-red-600" : i.days === 0 ? "text-amber-600" : "text-muted-foreground"}`}>
            <CalendarClock size={12} /> {i.fresh && i.days === null ? "Never contacted" : i.days === null ? "No date set" : dueText(isoDay(i.days))}
          </span>
        </div>
        {i.what && <p className="text-sm text-foreground">{i.what}</p>}
        {(i.wants || i.from) && <p className="text-xs text-muted-foreground">{[i.wants, i.from && `From ${i.from}`].filter(Boolean).join(" · ")}</p>}
        {i.said && <p className="text-sm text-foreground/80 line-clamp-2">{i.said}</p>}
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-1.5 pt-1.5">
          {i.kind !== "lead" && canDoAction(right[i.kind], "edit") && (
            <button type="button" disabled={busy} onClick={finish} className={`${leadBtn} disabled:opacity-40`}><CheckCircle2 size={13} /> {i.kind === "task" ? "Mark done" : "Visited"}</button>
          )}
          <LeadActionButtons lead={i.lead} closed={i.closed || i.kind === "visit"} />
          {i.kind === "lead" && i.lead.Mobile && canDoAction("sa-inquiry", "create") && (
            <button type="button" disabled={busy} title="Logs the call and brings the lead back tomorrow" onClick={() => run(() => logMissedCall(i.lead.Id, "Not Answered"), "Logged. Back on the list tomorrow.")} className={`${leadBtn} disabled:opacity-40`}><PhoneMissed size={13} /> Not answered</button>
          )}
          {canMove && <button type="button" onClick={() => setOpen("move")} className={leadBtn}><CalendarClock size={13} /> Reschedule</button>}
          {canDoAction("sa-lead-activities", "create") && <button type="button" onClick={() => setOpen("message")} className={leadBtn}><Send size={13} /> Message</button>}
          {i.bhk && !i.closed && canDoAction("crm-unit-matrix", "view") && <button type="button" onClick={() => setOpen("units")} className={leadBtn}><Building2 size={13} /> Matching units</button>}
        </div>
      </div>
      {open === "move" && <RescheduleDialog items={[i]} onClose={() => setOpen(null)} />}
      {open === "message" && <MessageDialog leads={[i.lead]} onClose={() => setOpen(null)} />}
      {open === "units" && <MatchingUnits item={i} onClose={() => setOpen(null)} />}
    </li>
  );
};

/** Goes through the calls one after another: call, log it, next. The list is fixed when it starts. */
const CallRun: React.FC<{ items: Item[]; onClose: () => void }> = ({ items, onClose }) => {
  const [list] = useState(items);
  const [at, setAt] = useState(0);
  const [logged, setLogged] = useState(0);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const i = list[at];
  const next = (done: boolean) => { if (done) setLogged((n) => n + 1); setAt((n) => n + 1); };
  const missed = async (outcome: "Not Answered" | "Busy") => {
    setBusy(true);
    try { await logMissedCall(i.lead.Id, outcome); next(true); await refreshLeadActivity(qc, i.lead.Id); }
    catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle className="font-heading text-base">{i ? `Call ${at + 1} of ${list.length}` : "All calls done"}</DialogTitle></DialogHeader>
        {!i ? (
          <div className="space-y-3">
            <p className="text-sm text-foreground">{plural(logged, "call")} logged, {list.length - logged} skipped.</p>
            <button type="button" onClick={onClose} className={leadBtn}>Close</button>
          </div>
        ) : (
          <div className="space-y-4" key={i.key}>
            <div className="h-1.5 rounded-full bg-muted overflow-hidden"><div className="h-full bg-emerald-500" style={{ width: `${(at / list.length) * 100}%` }} /></div>
            <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1">
              <div className="flex flex-wrap items-center gap-2"><p className="text-base font-semibold">{i.lead.CustomerName}</p>{i.classification && <StatusBadge status={i.classification} />}</div>
              {i.lead.Mobile && <a href={`tel:${i.lead.Mobile}`} className="inline-flex items-center gap-1.5 text-lg font-semibold tabular-nums text-primary hover:underline"><Phone size={16} /> {i.lead.Mobile}</a>}
              {i.wants && <p className="text-sm text-muted-foreground">{i.wants}</p>}
              <p className="text-sm">{i.said ?? "Never contacted"}</p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" disabled={busy} onClick={() => missed("Not Answered")} className={`${leadBtn} disabled:opacity-40`}><PhoneMissed size={13} /> Not answered</button>
              <button type="button" disabled={busy} onClick={() => missed("Busy")} className={`${leadBtn} disabled:opacity-40`}>Busy</button>
              <button type="button" onClick={() => next(false)} className={`${leadBtn} ml-auto`}>Skip <ArrowRight size={13} /></button>
            </div>
            <LeadCallForm leadId={i.lead.Id} onLogged={() => next(true)} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

const AssignLeads: React.FC<{ m: NonNullable<Day["manager"]> }> = ({ m }) => {
  const { canDoAction } = useAuth();
  const qc = useQueryClient();
  const [picked, setPicked] = useState<number[]>([]);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const canAssign = canDoAction("sa-lead-distribution", "create");
  // The head gives leads to team leads, a team lead to their own salespeople; whoever holds the fewest comes first.
  const people = (m.level === 1 ? m.teams.filter((t) => t.LeadActive) : m.people).slice().sort((a, b) => a.OpenLeads - b.OpenLeads);
  const ids = m.toAssign.map((l) => l.Id as number);
  const all = picked.length === ids.length;
  const assign = async () => {
    setBusy(true);
    try {
      const res = await fetchWithAuth("/api/sa/lead-distribution/distribute", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ level: m.level, method: "Manual", leadIds: picked, assignments: [{ userId: Number(to), leadIdList: picked }] }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't assign the leads.");
      toast.success(`${plural(data.distributed, "lead")} assigned to ${people.find((p) => p.Id === Number(to))?.Name}`);
      if (data.skipped) toast.warning(`${plural(data.skipped, "lead")} had already moved on and ${data.skipped === 1 ? "was" : "were"} skipped`);
      setPicked([]);
      await refreshLeadActivity(qc, 0);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setBusy(false); }
  };
  return (
    <Section title={m.level === 1 ? "Leads with no team lead" : "Leads to assign"} count={m.toAssignTotal} tone="text-amber-700"
      action={canAssign && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setPicked(all ? [] : ids)} className={leadBtn}>{all ? "Clear" : "Select all"}</button>
          <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="Assign to" className="min-h-9 rounded-lg border border-border bg-background px-2 text-xs">
            <option value="">Assign to…</option>
            {people.map((p) => <option key={p.Id} value={p.Id}>{p.Name} ({p.OpenLeads} open)</option>)}
          </select>
          <button type="button" disabled={busy || !to || !picked.length} onClick={assign} className="min-h-9 px-3 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40">Assign {picked.length || ""}</button>
        </div>
      )}>
      <ul className="divide-y divide-border max-h-80 overflow-y-auto">
        {m.toAssign.map((l) => (
          <li key={l.Id} className="px-4 py-2.5 flex items-start gap-3">
            {canAssign && <input type="checkbox" checked={picked.includes(l.Id)} onChange={() => setPicked((p) => (p.includes(l.Id) ? p.filter((x) => x !== l.Id) : [...p, l.Id]))} aria-label={`Select ${l.CustomerName}`} className="mt-1 h-4 w-4 accent-primary" />}
            <div className="min-w-0 flex-1">
              <Link to={leadPath(l.Id)} className="text-sm font-medium hover:text-primary hover:underline">{l.CustomerName || l.LeadUid}</Link>
              <p className="text-xs text-muted-foreground">{[l.Mobile, wantsText(l), fromText(l) && `From ${fromText(l)}`].filter(Boolean).join(" · ")}</p>
            </div>
            <span className="shrink-0 text-xs text-muted-foreground">Came {ago(l.CreatedAt)}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
};

const APPROVALS: Record<string, { label: string; to: string }> = {
  transfers: { label: "Lead transfers", to: "/sales-automation/lead-transfers" },
  commissions: { label: "Commissions", to: "/sales-automation/commissions" },
  invoices: { label: "Marketing invoices", to: "/sales-automation/invoices" },
};

/** Why a salesperson or a team needs looking at, worst first; empty when they are on track. */
const reasonsOf = (t: Row) => [
  t.LeadActive === false && "Team lead no longer active",
  t.People === 0 && "No salespeople in the team",
  t.Waiting > 0 && `${plural(t.Waiting, "lead")} waiting for a salesperson, oldest came ${ago(t.OldestWaiting)}`,
  t.Overdue > 0 && `${plural(t.Overdue, "overdue call")}, the oldest by ${plural(t.LongestOverdue, "day")}`,
  t.NotCalled > 0 && `${t.NotCalled} never contacted`,
  t.GoingCold > 0 && `${t.GoingCold} going cold`,
  // By the afternoon, calls due and none made is worth a word.
  t.CallsDone === 0 && t.Overdue + t.DueToday > 0 && new Date().getHours() >= 13 && "No calls made today",
].filter(Boolean) as string[];

/** The next level down: teams for the head, salespeople for a team lead. Those needing attention come first. */
const Below: React.FC<{ title: string; rows: Row[]; onOpen: (id: number) => void }> = ({ title, rows, onOpen }) => {
  const sorted = rows.map((r) => ({ r, why: reasonsOf(r) }))
    .sort((a, b) => Number(a.r.LeadActive === false ? 0 : 1) - Number(b.r.LeadActive === false ? 0 : 1) || Number(!a.why.length) - Number(!b.why.length) || b.r.LongestOverdue - a.r.LongestOverdue || b.r.Overdue - a.r.Overdue);
  const behind = sorted.filter((x) => x.why.length).length;
  return (
    <Section title={title} count={rows.length} action={<span className={`text-xs ${behind ? "text-red-600" : "text-emerald-600"}`}>{behind ? `${behind} need${behind === 1 ? "s" : ""} attention` : rows.some((r) => r.OpenLeads) ? "All on track" : ""}</span>}>
      <ul className="divide-y divide-border">
        {sorted.map(({ r, why }) => {
          const done = [r.CallsDone && plural(r.CallsDone, "call"), r.VisitsDone && plural(r.VisitsDone, "visit"), r.TasksDone && plural(r.TasksDone, "task")].filter(Boolean).join(", ");
          return (
            <li key={r.Id} className="px-4 py-3 flex flex-col lg:flex-row lg:items-center gap-x-6 gap-y-2">
              <div className="min-w-0 lg:w-64 lg:shrink-0">
                <p className="text-sm font-semibold text-foreground">{r.TeamName ?? r.Name}</p>
                <p className="text-xs text-muted-foreground break-words">{r.TeamName ? `${r.Name} · ${r.Email}` : r.Email}</p>
              </div>
              <div className="min-w-0 flex-1 space-y-0.5">
                {why.length ? <p className="text-sm text-red-600">{why.join(" · ")}</p>
                  : <p className="text-sm text-muted-foreground">{r.OpenLeads ? "On track" : "No open leads"}</p>}
                <p className="text-xs text-muted-foreground">{[r.People > 0 && plural(r.People, "salesperson", "salespeople"), r.OpenLeads > 0 && plural(r.OpenLeads, "open lead"), r.DueToday > 0 && `${plural(r.DueToday, "call")} due today`, r.VisitsToday > 0 && `${plural(r.VisitsToday, "visit")} today`, done && `Done today: ${done}`].filter(Boolean).join(" · ")}</p>
              </div>
              <button type="button" onClick={() => onOpen(r.Id)} className={`${leadBtn} self-start lg:self-center shrink-0`}>Open <ArrowRight size={13} /></button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
};

/** Open leads whose salesperson can't work them. They stay unseen until someone gives them away again. */
const NoOwner: React.FC<{ rows: Row[] }> = ({ rows }) => (
  <Section title="Leads nobody is working" count={rows.reduce((n, r) => n + r.Leads, 0)} tone="text-red-600" action={<Link to="/sales-automation/leads" className={leadBtn}>All Leads</Link>}>
    <ul className="divide-y divide-border">
      {rows.map((r) => (
        <li key={r.Id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0"><p className="text-sm font-medium">{r.Name}</p><p className="text-xs text-muted-foreground break-words">{r.Email}</p></div>
          <p className="text-sm"><span className="font-semibold tabular-nums">{plural(r.Leads, "open lead")}</span> <span className="text-red-600">· {r.Active ? "Not in the team" : "No longer active"}</span></p>
        </li>
      ))}
    </ul>
  </Section>
);

const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; };

const SaMyDay: React.FC = () => {
  usePageRights("sa-leads");
  const { canDoAction } = useAuth();
  const [params, setParams] = useSearchParams();
  const who = params.get("who");
  const mine = useDay(null);
  const other = useDay(who);
  const day = who ? other : mine;
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<"all" | Item["kind"]>("all");
  const [picked, setPicked] = useState<string[]>([]);
  const [open, setOpen] = useState<"run" | "move" | "message" | null>(null);

  const openDay = (id: number | "") => { setParams(id ? { who: String(id) } : {}); setPicked([]); };
  const d = day.data;
  const top = mine.data;
  const under = top?.manager;
  const today = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const action = (
    <div className="flex flex-wrap items-center gap-2">
      {top && under && under.people.length + under.teams.length + top.admins.length > 0 && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">Showing
          <select value={who ?? ""} onChange={(e) => openDay(e.target.value ? Number(e.target.value) : "")} className="min-h-9 max-w-[16rem] rounded-lg border border-border bg-background px-2 text-sm text-foreground">
            <option value="">{top.person.Name} (me)</option>
            {top.admins.length > 0 && <optgroup label="Admins">{top.admins.map((a) => <option key={a.Id} value={a.Id}>{a.Name} · {a.Email}</option>)}</optgroup>}
            {under.teams.length === 0 ? under.people.map((p) => <option key={p.Id} value={p.Id}>{p.Name} · {p.Email}</option>)
              : under.teams.map((t) => (
                <optgroup key={t.Id} label={t.TeamName ?? t.Name}>
                  {t.LeadActive && <option value={t.Id}>{t.Name} (team lead)</option>}
                  {under.people.filter((p) => p.LeadId === t.Id).map((p) => <option key={p.Id} value={p.Id}>{p.Name} · {p.Email}</option>)}
                </optgroup>
              ))}
          </select>
        </label>
      )}
      <RefreshButton dataUpdatedAt={day.dataUpdatedAt} isFetching={day.isFetching} onRefresh={() => day.refetch()} />
    </div>
  );
  if (!d) return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "My Day"]} title="My Day" subtitle={today} action={action}>
      <p className={`text-sm ${day.error ? "text-red-600" : "text-muted-foreground"}`}>{day.error ? (day.error as Error).message : "Loading…"}</p>
    </SalesAutoShell>
  );

  const items = toItems(d);
  const m = d.manager;
  const needle = search.trim().toLowerCase();
  const shown = items.filter((i) => (kind === "all" || i.kind === kind) && (!needle || `${i.lead.CustomerName} ${i.lead.Mobile} ${i.lead.LeadUid}`.toLowerCase().includes(needle)));
  const isLate = (i: Item) => i.days !== null && i.days < 0;
  const isToday = (i: Item) => i.days === 0 || (i.days === null && i.fresh);
  const clock = (i: Item) => (i.kind === "visit" ? i.time?.slice(0, 5) || "24" : i.fresh ? "00" : "25");
  const sort = {
    // Hot leads first, then the longest overdue.
    late: (a: Item, b: Item) => Number(b.classification === "Hot") - Number(a.classification === "Hot") || a.days! - b.days!,
    // New enquiries first, then visits by the clock, then everything that can be done at any time.
    today: (a: Item, b: Item) => clock(a).localeCompare(clock(b)),
  };
  const sections: { title: string; tone?: string; list: Item[] }[] = [
    { title: "Overdue", tone: "text-red-600", list: shown.filter(isLate).sort(sort.late) },
    { title: "Today", list: shown.filter(isToday).sort(sort.today) },
    { title: "Going cold", tone: "text-amber-700", list: shown.filter((i) => i.cold && !isLate(i) && !isToday(i)) },
    { title: "No date set", list: shown.filter((i) => i.days === null && !i.fresh && !i.cold) },
  ].filter((s) => s.list.length);
  const calls = [...items.filter((i) => i.kind === "lead" && isLate(i)).sort(sort.late), ...items.filter((i) => i.kind === "lead" && isToday(i)).sort(sort.today)].filter((i) => i.lead.Mobile);
  const week = Array.from({ length: 6 }, (_, n) => ({ days: n + 1, list: shown.filter((i) => i.days === n + 1).sort(sort.today) }));
  const selected = items.filter((i) => picked.includes(i.key));
  const pick = (key: string) => setPicked((p) => (p.includes(key) ? p.filter((x) => x !== key) : [...p, key]));

  const count = (k: Item["kind"], test: (i: Item) => boolean) => items.filter((i) => i.kind === k && test(i)).length;
  const lateCalls = count("lead", isLate);
  const due = items.filter((i) => isLate(i) || isToday(i)).length;
  const doneToday = d.done.LeadsContacted + d.done.Visits + d.done.Tasks;
  const approvals = m?.approvals.reduce((n, a) => n + a.Cnt, 0) ?? 0;
  // The next level down, and its figures added up.
  const below = m ? (m.level === 1 ? m.teams : m.people) : [];
  const sum = (key: string) => below.reduce((n, t) => n + (t[key] ?? 0), 0);
  const waiting = m?.level === 1 ? sum("Waiting") : 0;
  const stuck = m?.noOwner.reduce((n, r) => n + r.Leads, 0) ?? 0;
  const whose = m?.level === 1 ? "All teams'" : "Team's";
  const figures = ([
    ["Approvals", approvals, true], ["Leads to assign", m?.toAssignTotal ?? 0, true], ["Waiting with team leads", waiting, true], ["Leads nobody is working", stuck, true],
    [`${whose} overdue calls`, sum("Overdue"), true], [`${whose} calls today`, sum("DueToday")], [`${whose} visits today`, sum("VisitsToday")],
    ["Overdue calls", lateCalls, true], ["Calls today", count("lead", isToday)], ["Site visits", count("visit", (i) => isLate(i) || isToday(i))], ["Tasks", count("task", (i) => isLate(i) || isToday(i))],
  ] as [string, number, boolean?][]).filter(([, n]) => n > 0);
  const worst = [...below].sort((a, b) => b.LongestOverdue - a.LongestOverdue || b.Overdue - a.Overdue)[0];
  const hint = [
    approvals ? `${plural(approvals, "approval")} waiting.` : "",
    stuck ? `${plural(stuck, "lead")} nobody is working.` : "",
    m?.toAssignTotal ? `${plural(m.toAssignTotal, "lead")} to assign.` : "",
    worst?.Overdue ? `${worst.TeamName ?? worst.Name} has calls overdue by ${plural(worst.LongestOverdue, "day")}.` : "",
    lateCalls ? `${plural(lateCalls, "overdue call")}. Start with ${calls[0]?.lead.CustomerName ?? "the oldest"}.` : "",
  ].filter(Boolean).slice(0, 2).join(" ") || (due ? `${due} to do today.` : "Nothing is overdue.");
  // Where this person stands, from the signed-in user down.
  const trail = d.isMe ? [] : [
    { id: "" as const, name: top?.person.level === "head" ? "All teams" : "My team" },
    ...(top?.person.level === "head" && d.person.LeadId && d.person.LeadName ? [{ id: d.person.LeadId, name: d.person.LeadName }] : []),
  ];
  const stages = LEAD_STAGES.filter((s) => d.stages[s.key] && !LEAD_CLOSED_STATUSES.includes(s.key));
  const most = Math.max(1, ...stages.map((s) => d.stages[s.key]));

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "My Day"]} title={d.isMe ? "My Day" : `${d.person.Name}'s day`} subtitle={today} action={action}>
      <div className="rounded-xl bg-slate-900 text-white border border-slate-700 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            {trail.length > 0 && (
              <nav aria-label="Level" className="mb-1 flex flex-wrap items-center gap-1 text-xs text-slate-300">
                {trail.map((t) => <React.Fragment key={t.name}><button type="button" onClick={() => openDay(t.id)} className="underline-offset-2 hover:text-white hover:underline">{t.name}</button><ChevronRight size={12} /></React.Fragment>)}
                <span className="text-white">{d.person.Name}</span>
              </nav>
            )}
            <p className="text-lg font-semibold">{d.isMe ? `${greeting()}, ${d.person.Name}` : d.person.Name}</p>
            {!d.isMe && <p className="text-xs text-slate-400">{[{ lead: "Team lead", admin: "Admin", salesperson: "Salesperson", head: "", other: "" }[d.person.level], d.person.Email].filter(Boolean).join(" · ")}</p>}
            <p className="text-sm text-slate-300">{hint}</p>
          </div>
          {d.isMe && calls.length > 0 && canDoAction("sa-inquiry", "create") && (
            <button type="button" onClick={() => setOpen("run")} className="inline-flex items-center gap-2 min-h-10 px-4 rounded-lg bg-emerald-500 text-slate-950 text-sm font-semibold hover:bg-emerald-400"><Phone size={15} /> Start calling ({calls.length})</button>
          )}
        </div>
        {figures.length > 0 && <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-4">
          {figures.map(([k, n, warn]) => <div key={k}><dd className={`text-2xl font-semibold tabular-nums ${warn && n ? "text-red-300" : ""}`}>{n}</dd><dt className="text-xs text-slate-300">{k}</dt></div>)}
        </dl>}
        {doneToday + due > 0 && (
          <div className="mt-4 flex items-center gap-3 text-xs text-slate-300">
            <div className="flex-1 h-1.5 rounded-full bg-slate-700 overflow-hidden"><div className="h-full bg-emerald-400" style={{ width: `${(doneToday / (doneToday + due)) * 100}%` }} /></div>
            {doneToday} of {doneToday + due} done
          </div>
        )}
      </div>

      {m && m.approvals.length > 0 && (
        <Section title="Waiting for your approval" count={approvals} tone="text-amber-700">
          <ul className="divide-y divide-border">
            {m.approvals.map((a) => (
              <li key={a.Kind} className="px-4 py-3 flex items-center justify-between gap-3">
                <div><p className="text-sm font-medium">{APPROVALS[a.Kind].label} <span className="tabular-nums text-muted-foreground">{a.Cnt}</span></p>
                  <p className="text-xs text-muted-foreground">{[a.Amount && `${rupees(a.Amount)} in all`, `Oldest from ${ago(a.Oldest)}`].filter(Boolean).join(" · ")}</p></div>
                <Link to={APPROVALS[a.Kind].to} className={leadBtn}>Review</Link>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {m && m.toAssign.length > 0 && <AssignLeads m={m} />}
      {m && m.noOwner.length > 0 && <NoOwner rows={m.noOwner} />}
      {below.length > 0 && <Below title={m?.level === 1 ? "Teams" : "Salespeople"} rows={below} onOpen={openDay} />}

      {items.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {([["all", "All"], ["lead", "Calls"], ["visit", "Visits"], ["task", "Tasks"]] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
              className={`min-h-9 px-3 rounded-lg border text-xs font-medium ${kind === k ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground hover:bg-muted"}`}>
              {label} <span className="tabular-nums">{k === "all" ? items.length : count(k, () => true)}</span>
            </button>
          ))}
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or mobile" aria-label="Search name or mobile" className="min-h-9 flex-1 min-w-[12rem] rounded-lg border border-border bg-background px-3 text-sm" />
        </div>
      )}
      {selected.length > 0 && (
        <div className="sticky top-16 z-20 rounded-xl border border-primary/40 bg-background p-3 flex flex-wrap items-center gap-2 shadow-sm">
          <span className="text-sm font-medium mr-auto">{plural(selected.length, "lead")} selected</span>
          <button type="button" onClick={() => setOpen("move")} className={leadBtn}><CalendarClock size={13} /> Reschedule</button>
          <button type="button" onClick={() => setOpen("message")} className={leadBtn}><Send size={13} /> Message</button>
          <button type="button" onClick={() => setPicked([])} className={leadBtn}>Clear</button>
        </div>
      )}
      {sections.map((s) => (
        <Section key={s.title} title={s.title} count={s.list.length} tone={s.tone}>
          <ul className="divide-y divide-border">{s.list.map((i) => <ItemRow key={i.key} i={i} picked={picked.includes(i.key)} onPick={i.kind === "lead" && canDoAction("sa-lead-activities", "create") ? () => pick(i.key) : undefined} />)}</ul>
        </Section>
      ))}
      {items.length > 0 && !shown.length && <p className="text-sm text-muted-foreground">Nothing matches.</p>}
      {!due && !m?.toAssign.length && !approvals && !stuck && !sum("OpenLeads") && !waiting && (
        <div className={`${card} p-8 text-center`}>
          <CheckCircle2 size={22} className="mx-auto mb-2 text-emerald-600" />
          <p className="text-sm font-medium text-foreground">No calls, visits or tasks are due today.</p>
          <p className="text-sm text-muted-foreground mt-1">A lead shows here once it is assigned, or when its follow-up, visit or task is due.</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Link to="/sales-automation/leads" className={leadBtn}>All Leads</Link>
            {m && <Link to="/sales-automation/teams" className={leadBtn}>Teams</Link>}
            {m && canDoAction("sa-distribution-rules", "view") && <Link to="/sales-automation/distribution-rules" className={leadBtn}>Distribution Rules</Link>}
          </div>
        </div>
      )}

      {week.some((w) => w.list.length) && (
        <Section title="Next 6 days">
          <div className="grid grid-cols-1 sm:grid-cols-3 xl:grid-cols-6 gap-px bg-border rounded-b-xl overflow-hidden">
            {week.map((w) => {
              const date = new Date(`${isoDay(w.days)}T00:00:00`);
              return (
                <div key={w.days} className="bg-card p-3 min-h-[6rem]">
                  <p className="text-xs font-semibold text-foreground">{w.days === 1 ? "Tomorrow" : date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}</p>
                  {w.list.length === 0 ? <p className="mt-1.5 text-xs text-muted-foreground">Free</p> : (
                    <ul className="mt-1.5 space-y-1.5">
                      {w.list.map((i) => (
                        <li key={i.key} className="flex items-start gap-1.5 text-xs">
                          {i.kind === "visit" ? <MapPin size={12} className="mt-0.5 shrink-0 text-emerald-600" /> : i.kind === "task" ? <ClipboardList size={12} className="mt-0.5 shrink-0 text-amber-600" /> : <Phone size={12} className="mt-0.5 shrink-0 text-primary" />}
                          <Link to={leadPath(i.lead.Id)} className="min-w-0 break-words hover:text-primary hover:underline">{i.kind === "visit" && i.time ? `${i.time.slice(0, 5)} ` : ""}{i.lead.CustomerName}</Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </Section>
      )}

      {m && m.campaigns.length > 0 && (
        <Section title="Campaigns running" count={m.campaigns.length}>
          <ul className="divide-y divide-border">
            {m.campaigns.map((c) => (
              <li key={c.Id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <div><p className="text-sm font-medium">{c.Name}</p>{c.PlatformName && <p className="text-xs text-muted-foreground">{c.PlatformName}</p>}</div>
                <p className="text-xs text-muted-foreground tabular-nums"><span className="font-semibold text-foreground">{c.LeadsToday ?? 0}</span> today · {c.Leads} leads · {rupees(c.CostSpent ?? 0)} spent{c.CostPerLead ? ` · ${rupees(c.CostPerLead)} per lead` : ""}</p>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(!m || items.length > 0 || stages.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Section title="Done today"><Figures rows={[["Calls made", d.done.Calls], ["Messages sent", d.done.Messages], ["Visits completed", d.done.Visits], ["Tasks completed", d.done.Tasks]]} /></Section>
          <Section title="This month"><Figures rows={[["Calls made", d.month.Calls], ["Visits completed", d.month.Visits], ["Bookings", d.month.Bookings], ["Booking value", rupees(d.month.BookingValue)]]} /></Section>
          {stages.length > 0 && (
            <div className="lg:col-span-2">
              <Section title={d.isMe ? "My pipeline" : "Pipeline"} count={stages.reduce((n, s) => n + d.stages[s.key], 0)}>
                <dl className="p-4 space-y-2">
                  {stages.map((s) => (
                    <div key={s.key} className="grid grid-cols-[7rem_minmax(0,1fr)_2rem] items-center gap-3 text-xs">
                      <dt className="text-foreground">{s.label}</dt>
                      <div className="h-2 rounded-full bg-muted overflow-hidden"><div className="h-full rounded-full" style={{ width: `${(d.stages[s.key] / most) * 100}%`, background: s.hex }} /></div>
                      <dd className="text-right font-semibold tabular-nums">{d.stages[s.key]}</dd>
                    </div>
                  ))}
                </dl>
              </Section>
            </div>
          )}
        </div>
      )}

      {open === "run" && <CallRun items={calls} onClose={() => setOpen(null)} />}
      {open === "move" && <RescheduleDialog items={selected} onClose={() => setOpen(null)} onDone={() => setPicked([])} />}
      {open === "message" && <MessageDialog leads={selected.map((i) => i.lead)} onClose={() => setOpen(null)} onDone={() => setPicked([])} />}
    </SalesAutoShell>
  );
};

export default SaMyDay;
