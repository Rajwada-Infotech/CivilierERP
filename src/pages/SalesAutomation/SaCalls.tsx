import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Building2, ChevronLeft, ChevronRight, Phone, Search, Send } from "lucide-react";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { useAuth } from "@/contexts/AuthContext";
import { fetchLeadList, refreshSa, useAddressFilters } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { getStatusClasses, getStatusLabel } from "@/components/StatusBadge";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { LeadActionButtons, leadBtn, LeadCallForm, MatchingUnitsDialog, MessageDialog, useSalespeople, type ActionLead } from "@/components/sa/LeadActions";
import { LEAD_CLOSED_STATUSES, LEAD_STAGES } from "@/components/sa/leadStages";
import { budgetText, fmtDay, leadPath, nextCall, plural, spaced, StageCell } from "@/components/sa/saCells";
import { LeadHistory, type HistoryRow } from "@/pages/SalesAutomation/SaLeadPage";

// Who to call, one after another: the list, the customer, and one form that saves the call and opens the next person.
// "To call" is the overdue, today's, the never contacted and those left without a date; "All leads" finds anyone else.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Lead = ActionLead & Record<string, any>;
interface LeadList { rows: Lead[]; total: number; stages: Record<string, number>; figures: Record<string, number | null> }

// The keys are the server's (LEAD_FIGURES in backend/routes/saLeads.js). Together they are everyone to call.
const FIGURES = [
  { key: "Overdue", label: "Overdue", tone: "text-red-300" },
  { key: "Today", label: "Today", tone: "text-amber-300" },
  { key: "NewCall", label: "Never contacted", tone: "text-red-300" },
  { key: "NoDate", label: "No date set", tone: "text-white" },
];
const PAGE = 25;
const card = "rounded-xl border border-border bg-card";
const wideScreen = () => window.matchMedia("(min-width: 1024px)").matches;
const nameOf = (l: Lead) => l.CustomerName || l.LeadUid || "Lead";
const wantsOf = (l: Lead) => [l.BhkPreference, l.PropertyType, l.PreferredLocation].filter(Boolean).join(" · ");

const Name: React.FC<{ l: Lead; big?: boolean }> = ({ l, big }) => (
  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
    <span className={`font-semibold text-foreground ${big ? "text-lg" : "text-sm"}`}>{nameOf(l)}</span>
    {l.Classification && <span className={`rounded-md border px-1.5 py-px text-[0.6875rem] font-medium whitespace-nowrap ${getStatusClasses(l.Classification)}`}>{getStatusLabel(l.Classification)}</span>}
  </span>
);

/** The customer, the call form and what happened before. */
const Customer: React.FC<{ id: number; listed?: Lead; onNext: () => void; onSkip: () => void; onLogged: () => void }> = ({ id, listed, onNext, onSkip, onLogged }) => {
  const { canDoAction } = useAuth();
  const [open, setOpen] = useState<"message" | "units" | null>(null);
  // Read by itself: once called, a lead leaves the list but stays open here.
  const { data, error } = useQuery({
    queryKey: ["sa-lead-list", "one", id],
    queryFn: async () => (await fetchLeadList<{ rows: Lead[] }>(`all=1&lead=${id}`)).rows[0] ?? null,
    placeholderData: listed,
  });
  const history = useQuery<HistoryRow[]>({
    queryKey: ["sa-lead", id, "history"],
    queryFn: async () => {
      const res = await fetchWithAuth(`/api/sa/leads/${id}/history`);
      if (!res.ok) throw await failure(res, "Couldn't load the lead.");
      return res.json();
    },
  });
  if (error || data === null) return <p className={`${card} p-6 text-sm text-red-600`}>{(error as Error | null)?.message ?? "This lead is not among your leads."}</p>;
  if (!data) return <p className={`${card} p-6 text-sm text-muted-foreground`}>Loading…</p>;
  const l = data;
  const n = nextCall(l);
  const closed = LEAD_CLOSED_STATUSES.includes(l.Status);
  const seesLeads = canDoAction("sa-leads", "view");
  const facts = ([
    ["Budget", budgetText(l) || "Not known"], ["Wants", wantsOf(l)], ["Buying when", l.PurchaseTimeline && spaced(l.PurchaseTimeline)],
    ["Came from", [l.CampaignName, l.PlatformName].filter(Boolean).join(" · ")], ["Received", (l.DateGenerated || l.CreatedAt) && fmtDay(l.DateGenerated || l.CreatedAt)],
    ["Other mobile", l.AltMobile], ["Email", l.Email],
  ] as [string, string | undefined][]).filter(([, v]) => v);
  return (
    <div className="space-y-4">
      <section className={`${card} p-4 space-y-3`}>
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div className="min-w-0 space-y-1">
            {seesLeads ? <Link to={leadPath(id)} title="Open the lead" className="block hover:underline"><Name l={l} big /></Link> : <Name l={l} big />}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">{StageCell(l.Status)}<span>{l.SalespersonName || "Not given out"}</span><span>{l.LeadUid}</span></div>
          </div>
          {l.Mobile && <a href={`tel:${l.Mobile}`} className="text-lg font-semibold tabular-nums text-foreground hover:text-primary">{l.Mobile}</a>}
        </div>
        <dl className="flex flex-wrap gap-x-8 gap-y-2">
          {facts.map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="text-sm font-medium text-foreground break-words">{v}</dd></div>)}
        </dl>
        <p className="border-l-2 border-amber-500 pl-3 text-sm">
          {n.text && <span className={`font-medium ${n.tone}`}>{n.text}. </span>}
          {l.SaidAt ? <><span className="text-muted-foreground">Last call, {fmtDay(l.SaidAt)}: </span>{n.note}</> : l.CustomerRemarks ? "" : n.note}
          {l.CustomerRemarks && <span className="block"><span className="text-muted-foreground">Enquiry: </span>{l.CustomerRemarks}</span>}
        </p>
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-1.5">
          <LeadActionButtons lead={l} closed={closed} noLog />
          {l.BhkPreference && !closed && seesLeads && <button type="button" onClick={() => setOpen("units")} className={leadBtn}><Building2 size={13} /> Matching units</button>}
          {canDoAction("sa-lead-activities", "create") && <button type="button" onClick={() => setOpen("message")} className={leadBtn}><Send size={13} /> Message</button>}
        </div>
      </section>
      <section className={`${card} p-4 space-y-3`}>
        <h2 className="text-sm font-semibold text-foreground">What happened?</h2>
        <LeadCallForm key={id} leadId={id} interest={l.Classification} onLogged={onLogged} onNext={onNext} onSkip={onSkip} />
      </section>
      {history.error ? <p className="text-sm text-red-600">{(history.error as Error).message}</p> : <LeadHistory key={id} rows={history.data ?? []} />}
      {open === "message" && <MessageDialog leads={[l]} onClose={() => setOpen(null)} />}
      {open === "units" && <MatchingUnitsDialog lead={l} wants={[wantsOf(l), budgetText(l)].filter(Boolean).join(" · ")} onClose={() => setOpen(null)} />}
    </div>
  );
};

const SaCalls: React.FC = () => {
  const qc = useQueryClient();
  const { get, change, typed, setTyped } = useAddressFilters();
  const { currentUser, canDoAction } = useAuth();
  // A manager can go through one salesperson's list; the figures follow.
  const salespeople = useSalespeople(currentUser?.role !== "sales_person" && canDoAction("sa-leads", "view"));
  const whose = salespeople.find((u) => String(u.Id) === get("salesperson"));
  const everyone = get("show") === "all";
  const page = Math.max(Number(get("page")) || 1, 1);
  const leadId = Number(get("lead")) || null;
  const query = new URLSearchParams(Object.entries({
    figure: everyone ? "" : FIGURES.some((f) => f.key === get("figure")) ? get("figure") : "ToCall",
    q: get("q"), whose: get("salesperson"), stage: everyone ? get("stage") : "", sort: everyone ? "newest" : "next",
  }).filter(([, v]) => v)).toString();
  const { data, error, isLoading, isFetching, isPlaceholderData, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["sa-lead-list", "calls", query, page],
    queryFn: () => fetchLeadList<LeadList>(`${query}&page=${page}&pageSize=${PAGE}`),
    staleTime: 30_000, placeholderData: keepPreviousData,
  });
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const pages = Math.max(Math.ceil(total / PAGE), 1);
  const f = data?.figures;
  const settled = !!data && !isFetching && !isPlaceholderData;

  // Going through the list: who was called or skipped, so the next person is always someone new.
  const seen = useRef(new Set<number>());
  const [moving, setMoving] = useState(false);
  const [finished, setFinished] = useState(false);
  const [round, setRound] = useState({ logged: 0, skipped: 0 });
  const top = useRef<HTMLDivElement>(null);
  const startOver = () => { seen.current = new Set(); setMoving(false); setFinished(false); setRound({ logged: 0, skipped: 0 }); };
  const show = (patch: Record<string, string>) => { startOver(); change({ lead: "", ...patch }); };
  const openLead = (id: number, replace = true) => {
    setFinished(false);
    change({ lead: String(id), page: get("page") }, replace);
    if (!wideScreen()) window.scrollTo({ top: 0 });
    else if ((top.current?.getBoundingClientRect().top ?? 0) < 0) top.current?.scrollIntoView();
  };
  const goNext = async (called: boolean) => {
    // Moving on from someone already called is not skipping them.
    const skipped = !called && !!leadId && !seen.current.has(leadId);
    if (leadId) seen.current.add(leadId);
    if (skipped) setRound((r) => ({ ...r, skipped: r.skipped + 1 }));
    const at = rows.findIndex((l) => l.Id === leadId);
    const next = rows.slice(at + 1).find((l) => !seen.current.has(l.Id));
    if (next) return openLead(next.Id);
    // End of the page. A call just saved has moved the list up, so read it again before looking further.
    if (called) await refreshSa(qc);
    setMoving(true);
  };
  useEffect(() => {
    if (!settled) return;
    if (!rows.length && page > 1) { change({ page: pages > 1 ? String(pages) : "", lead: get("lead") }); return; }
    if (moving) {
      const next = rows.find((l) => !seen.current.has(l.Id));
      if (next) { setMoving(false); openLead(next.Id); }
      else if (page < pages) change({ page: String(page + 1) });
      else { setMoving(false); setFinished(true); change({ lead: "", page: get("page") }); }
    } else if (!leadId && !finished && rows.length && wideScreen()) openLead(rows[0].Id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, data, moving, page, leadId, finished]);

  const at = rows.findIndex((l) => l.Id === leadId);
  const tab = (on: boolean) => `inline-flex items-center justify-center gap-1.5 min-h-9 flex-1 px-2.5 rounded-lg text-xs border ${on ? "bg-primary/10 border-primary/30 text-primary font-medium" : "border-border text-foreground hover:bg-muted"}`;

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Engagement", "Calls"]} title="Calls"
      action={<RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />}>
      {f && (
        <div className={`rounded-xl bg-slate-900 text-white border border-slate-700 p-4 sm:p-5 flex-wrap items-center gap-x-8 gap-y-4 ${leadId ? "hidden lg:flex" : "flex"}`}>
          <div>
            <p className="text-lg font-semibold">{f.ToCall ? `${plural(f.ToCall, "person", "people")} to call` : "Nobody left to call"}</p>
            <p className="text-sm text-slate-300">{plural(f.CallsDone ?? 0, "call")} done today{whose && ` by ${whose.Name}`}</p>
          </div>
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 w-full sm:w-auto sm:flex-1 lg:justify-end">
            {FIGURES.map((x) => {
              const on = !everyone && get("figure") === x.key;
              return (
                <button key={x.key} type="button" aria-pressed={on} onClick={() => show({ show: "", stage: "", figure: on ? "" : x.key })}
                  className={`text-left rounded-lg px-3 py-2 border ${on ? "border-white bg-slate-800" : "border-slate-700 hover:bg-slate-800"}`}>
                  <span className={`block text-xl font-semibold tabular-nums ${f[x.key] ? x.tone : "text-slate-400"}`}>{f[x.key] ?? 0}</span>
                  <span className="block text-xs text-slate-300">{x.label}</span>
                </button>
              );
            })}
          </div>
          {rows.length > 0 && !everyone && (
            <button type="button" onClick={() => openLead(rows[0].Id, false)} className="lg:hidden w-full inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-lg bg-emerald-500 text-slate-950 text-sm font-semibold hover:bg-emerald-400"><Phone size={15} /> Start calling</button>
          )}
        </div>
      )}

      <div ref={top} className="grid gap-4 lg:grid-cols-[19rem_minmax(0,1fr)] items-start scroll-mt-20">
        <section aria-label="Leads" className={`${card} overflow-hidden lg:sticky lg:top-4 ${leadId ? "hidden lg:block" : ""}`}>
          <div className="p-3 space-y-2 border-b border-border">
            <label className="relative block">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input type="search" value={typed} onChange={(e) => { setTyped(e.target.value); startOver(); }} placeholder="Name, mobile or lead ID" aria-label="Search leads" className="w-full min-h-9 rounded-lg border border-border bg-background pl-8 pr-2 text-sm" />
            </label>
            <div className="flex gap-1.5">
              <button type="button" aria-pressed={!everyone} onClick={() => show({ show: "", figure: "", stage: "" })} className={tab(!everyone)}>To call <span className="tabular-nums opacity-70">{f?.ToCall ?? ""}</span></button>
              <button type="button" aria-pressed={everyone} onClick={() => show({ show: "all", figure: "" })} className={tab(everyone)}>All leads <span className="tabular-nums opacity-70">{f?.AllLeads ?? ""}</span></button>
            </div>
            {salespeople.length > 0 && (
              <select value={get("salesperson")} onChange={(e) => show({ salesperson: e.target.value })} aria-label="Salesperson" className="w-full min-h-9 rounded-lg border border-border bg-background px-2 text-sm">
                <option value="">Any salesperson</option>
                {salespeople.map((u) => <option key={u.Id} value={u.Id}>{u.Name}{u.TeamLeadName ? ` (${u.TeamLeadName})` : ""}</option>)}
              </select>
            )}
            {everyone && (
              <select value={get("stage")} onChange={(e) => show({ stage: e.target.value })} aria-label="Stage" className="w-full min-h-9 rounded-lg border border-border bg-background px-2 text-sm">
                <option value="">All stages</option>
                {LEAD_STAGES.map((s) => <option key={s.key} value={s.key}>{s.label} ({data?.stages[s.key] ?? 0})</option>)}
              </select>
            )}
          </div>
          {error && !data ? <p className="p-4 text-sm text-red-600">{(error as Error).message}</p>
            : isLoading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p>
            : !rows.length ? <p className="p-4 text-sm text-muted-foreground">{get("q") || get("figure") || get("stage") ? "No leads match." : everyone ? "No leads yet." : "Nobody left to call."}</p>
            : (
              <ul className="divide-y divide-border lg:max-h-[calc(100vh-17rem)] lg:overflow-y-auto thin-scroll">
                {rows.map((l) => {
                  const n = nextCall(l);
                  return (
                    <li key={l.Id}>
                      <button type="button" aria-current={l.Id === leadId} onClick={() => openLead(l.Id, !!leadId)} className={`w-full text-left px-3.5 py-3 space-y-0.5 ${l.Id === leadId ? "bg-primary/10" : "hover:bg-muted"}`}>
                        <Name l={l} />
                        <span className="block text-xs">{n.text ? <span className={`font-medium ${n.tone}`}>{n.text}</span> : StageCell(l.Status)}</span>
                        <span className="block text-xs text-muted-foreground">{[budgetText(l), l.BhkPreference || l.PropertyType].filter(Boolean).join(" · ") || "Budget not known"}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          {total > PAGE && (
            <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
              <span className="tabular-nums">{(page - 1) * PAGE + 1}–{Math.min(page * PAGE, total)} of {total}</span>
              <span className="flex gap-1.5">
                <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => change({ page: page > 2 ? String(page - 1) : "", lead: "" })} className={`${leadBtn} !px-2 disabled:opacity-40`}><ChevronLeft size={14} /></button>
                <button type="button" aria-label="Next page" disabled={page >= pages} onClick={() => change({ page: String(page + 1), lead: "" })} className={`${leadBtn} !px-2 disabled:opacity-40`}><ChevronRight size={14} /></button>
              </span>
            </div>
          )}
        </section>

        <div className={`min-w-0 ${leadId || finished ? "" : "hidden lg:block"}`}>
          {leadId ? (
            <>
              <div className="lg:hidden mb-3 flex items-center justify-between text-sm text-muted-foreground">
                <button type="button" onClick={() => change({ lead: "", page: get("page") })} className="inline-flex items-center gap-1.5 min-h-11 pr-3 text-primary"><ArrowLeft size={15} /> List</button>
                {at >= 0 && <span className="tabular-nums">{(page - 1) * PAGE + at + 1} of {total}</span>}
              </div>
              <Customer id={leadId} listed={rows[at]} onNext={() => goNext(true)} onSkip={() => goNext(false)}
                onLogged={() => { seen.current.add(leadId); setRound((r) => ({ ...r, logged: r.logged + 1 })); }} />
            </>
          ) : finished ? (
            <section className={`${card} p-6 text-center space-y-3`}>
              <p className="text-base font-semibold text-foreground">That was the last one</p>
              <p className="text-sm text-muted-foreground">{plural(round.logged, "call")} logged, {round.skipped} skipped.</p>
              {total > 0 && <button type="button" onClick={() => { startOver(); change({ lead: "" }); }} className={leadBtn}>Start from the top</button>}
            </section>
          ) : (
            <p className={`${card} p-6 text-center text-sm text-muted-foreground`}>{isLoading ? "Loading…" : "Pick a lead on the left to call and log what they said."}</p>
          )}
        </div>
      </div>
    </SalesAutoShell>
  );
};

export default SaCalls;
