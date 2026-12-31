import React, { useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Search, Settings2, X } from "lucide-react";
import { fmtIstDateTime, fmtIstIso } from "@/lib/istTime";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshSa, useAddressFilters, useCampaignNames } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { RULE_METHODS, ruleScope, sourceLabel, type DistributionRule } from "@/components/sa/leadStages";
import { leadBtn, send, useSalesUsers } from "@/components/sa/LeadActions";
import { ago, budgetText, dueIn, FigureButton, InterestTag, leadPath, Pager, plural, SummaryBand } from "@/components/sa/saCells";

// Leads waiting to be given out, to whom, and what became of those given: New leads go to team leads (level 1), a team
// lead's leads to salespeople (level 2). A split stays inside each lead's own team.

const API = "/api/sa/lead-distribution";
const RULES_API = "/api/sa/distribution-rules";
const PAGE = 25;
const HISTORY = 10;
const card = "rounded-xl border border-border bg-card";
const selectCls = "min-h-9 min-w-0 rounded-lg border border-border bg-background px-2 text-sm max-sm:flex-1 max-sm:basis-[40%]";

interface Waiting {
  Id: number; LeadUid?: string; CustomerName?: string; Mobile?: string; Classification?: string; BudgetMin?: number; BudgetMax?: number; BhkPreference?: string; PropertyType?: string;
  PreferredLocation?: string; SourceType?: string; CampaignName?: string; PlatformName?: string; WaitingSince: string; AssignedTeamLeadId?: number; TeamLeadName?: string;
}
interface LevelSum { Leads: number; OverDay: number; Oldest: string | null }
interface WaitingList { rows: Waiting[]; total: number; levels: Record<1 | 2, LevelSum>; givenToday: number }
interface Person { Id: number; Name: string; TeamLeadId?: number; TeamLeadName?: string; OpenLeads: number; Overdue: number; Today: number }
interface Given { Id: number; LeadId: number; LeadUid?: string; CustomerName?: string; ToUserName?: string; ByName?: string; SalespersonName?: string; Level: 1 | 2; Method: string; DistributedAt: string; StillTheirs: number; CalledAt?: string }

async function load<T>(url: string, fallback: string): Promise<T> {
  const res = await fetchWithAuth(url);
  if (!res.ok) throw await failure(res, fallback);
  return res.json();
}

type Method = "Equal" | "Percentage" | "Manual";
const METHODS: { key: Method; label: string; hint: string }[] = [
  { key: "Equal", label: "Evenly", hint: "Splits the ticked leads evenly between the ticked people." },
  { key: "Percentage", label: "By share", hint: "Give each person a share. The shares of a team must add up to 100%." },
  { key: "Manual", label: "Pick each", hint: "Pick who gets each lead in the list." },
];

/**
 * Who gets which of the ticked leads. One function for both the preview and
 * the request, so what you see is what is sent. Percentage uses
 * largest-remainder rounding so every ticked lead is assigned exactly once
 * (rounding each share on its own could drop or double-count leads).
 */
function computeAssignments(
  method: Method, leadIds: number[], users: { Id: number }[],
  percentages: Record<number, number>, manual: Record<number, number>,
): { userId: number; leadIdList: number[] }[] {
  if (!leadIds.length) return [];
  if (method === "Manual") {
    const byUser = new Map<number, number[]>();
    leadIds.forEach((id) => {
      const uid = manual[id];
      if (uid) byUser.set(uid, [...(byUser.get(uid) ?? []), id]);
    });
    return [...byUser].map(([userId, leadIdList]) => ({ userId, leadIdList }));
  }
  let counts: number[];
  if (method === "Equal") {
    if (!users.length) return [];
    const per = Math.floor(leadIds.length / users.length), extra = leadIds.length % users.length;
    counts = users.map((_, i) => per + (i < extra ? 1 : 0));
  } else {
    const exact = users.map((u) => ((percentages[u.Id] || 0) / 100) * leadIds.length);
    counts = exact.map(Math.floor);
    let left = leadIds.length - counts.reduce((s, n) => s + n, 0);
    exact.map((x, i) => ({ i, r: x - Math.floor(x) })).sort((a, b) => b.r - a.r)
      .forEach(({ i }) => { if (left > 0 && (percentages[users[i].Id] || 0) > 0) { counts[i]++; left--; } });
  }
  const out: { userId: number; leadIdList: number[] }[] = [];
  let idx = 0;
  users.forEach((u, i) => {
    if (counts[i] > 0) { out.push({ userId: u.Id, leadIdList: leadIds.slice(idx, idx + counts[i]) }); idx += counts[i]; }
  });
  return out;
}

const waited = (since: string) => { const n = -(dueIn(fmtIstIso(since)) ?? 0); return n <= 0 ? "since today" : n === 1 ? "since yesterday" : plural(n, "day"); };

/** What was given out, newest first, and whether the customer has been called since. */
const History: React.FC<{ people: Person[] }> = ({ people }) => {
  const { canDoAction } = useAuth();
  const [page, setPage] = useState(1);
  const [to, setTo] = useState("");
  const { data, error, isLoading } = useQuery({
    queryKey: ["sa-dist-history", page, to],
    queryFn: () => load<{ rows: Given[]; total: number }>(`${API}?page=${page}&pageSize=${HISTORY}${to ? `&to=${to}` : ""}`, "Couldn't load the distribution history."),
    staleTime: 30_000, placeholderData: keepPreviousData,
  });
  const became = (g: Given) =>
    g.CalledAt ? { text: "Called", tone: "text-emerald-600" }
      : !g.StillTheirs ? { text: g.SalespersonName ? `Now with ${g.SalespersonName}` : "Moved on", tone: "text-muted-foreground" }
      : g.Level === 1 && !g.SalespersonName ? { text: "No salesperson yet", tone: "text-amber-700 dark:text-amber-300" }
      : { text: "Not called yet", tone: "text-amber-700 dark:text-amber-300" };
  return (
    <section className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <h2 className="text-sm font-semibold text-foreground">Given out</h2>
        <select value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} aria-label="Given to" className="min-h-9 min-w-0 rounded-lg border border-border bg-background px-2 text-xs">
          <option value="">Everyone</option>
          {people.map((p) => <option key={p.Id} value={p.Id}>{p.Name}</option>)}
        </select>
      </div>
      {error && !data ? <p className="p-4 text-sm text-red-600">{(error as Error).message}</p> : isLoading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p>
        : !data?.rows.length ? <p className="p-4 text-sm text-muted-foreground">Nothing given out yet.</p> : (
          <ul className="divide-y divide-border">
            {data.rows.map((g) => {
              const b = became(g);
              const name = g.CustomerName || g.LeadUid;
              return (
                <li key={g.Id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-4 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm text-foreground">{canDoAction("sa-leads", "view") ? <Link to={leadPath(g.LeadId)} className="font-medium hover:text-primary hover:underline">{name}</Link> : <span className="font-medium">{name}</span>} to {g.ToUserName || "a former user"}</p>
                    <p className="text-xs text-muted-foreground">{[g.Method === "Auto" ? "By rule" : g.ByName && `By ${g.ByName}`, fmtIstDateTime(g.DistributedAt)].filter(Boolean).join(" · ")}</p>
                  </div>
                  <span className={`text-xs font-medium ${b.tone}`}>{b.text}</span>
                </li>
              );
            })}
          </ul>
        )}
      <Pager page={page} size={HISTORY} total={data?.total ?? 0} onPage={setPage} />
    </section>
  );
};

/** The rules that give out leads by themselves, switched on and off here; members are changed on their own page. */
const Rules: React.FC = () => {
  const qc = useQueryClient();
  const { canDoAction } = useAuth();
  const canSwitch = canDoAction("sa-distribution-rules", "create") && canDoAction("sa-lead-distribution", "edit");
  const [busy, setBusy] = useState<number | null>(null);
  const { data: rules, error } = useQuery({ queryKey: ["sa-distribution-rules"], queryFn: () => load<DistributionRule[]>(RULES_API, "Couldn't load the rules."), staleTime: 30_000 });
  const toggle = async (r: DistributionRule) => {
    setBusy(r.Id);
    try {
      await send(`${RULES_API}/${r.Id}`, "PUT", { Method: r.Method, IsActive: !r.IsActive }, "Couldn't change the rule.");
      toast.success(r.IsActive ? "Rule turned off" : "Rule turned on");
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setBusy(null); }
  };
  return (
    <section className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <h2 className="text-sm font-semibold text-foreground">Rules that run by themselves</h2>
        {canDoAction("sa-distribution-rules", "view") && <Link to="/sales-automation/distribution-rules" className={leadBtn}><Settings2 size={13} /> Edit rules</Link>}
      </div>
      {error && !rules ? <p className="p-4 text-sm text-red-600">{(error as Error).message}</p> : !rules ? <p className="p-4 text-sm text-muted-foreground">Loading…</p>
        : !rules.length ? <p className="p-4 text-sm text-muted-foreground">No rules yet. Leads wait here until someone gives them out.</p> : (
          <ul className="divide-y divide-border max-h-96 overflow-y-auto thin-scroll">
            {[...rules].sort((a, b) => Number(b.IsActive) - Number(a.IsActive) || a.Level - b.Level).map((r) => (
              <li key={r.Id} className="flex items-start justify-between gap-3 px-4 py-2.5">
                <div className={`min-w-0 ${r.IsActive ? "" : "opacity-60"}`}>
                  <p className="text-sm font-medium text-foreground">{ruleScope(r)}</p>
                  <p className="text-xs text-muted-foreground">
                    {r.Level === 1 ? "To team leads" : "To salespeople"} · <span title={RULE_METHODS[r.Method]?.hint}>{RULE_METHODS[r.Method]?.label ?? r.Method}</span>
                    {" · "}{r.members.length ? r.members.map((m) => (r.Method === "Weighted" ? `${m.UserName} ×${m.Weight}` : m.UserName)).join(", ") : "No members"}
                  </p>
                </div>
                {canSwitch ? (
                  <button type="button" role="switch" aria-checked={r.IsActive} aria-label={`${ruleScope(r)}, ${r.Level === 1 ? "to team leads" : "to salespeople"}`} disabled={busy === r.Id} onClick={() => toggle(r)}
                    className={`shrink-0 min-h-9 px-3 rounded-lg border text-xs font-medium disabled:opacity-40 ${r.IsActive ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "border-border text-muted-foreground hover:bg-muted"}`}>{r.IsActive ? "On" : "Off"}</button>
                ) : <span className="shrink-0 text-xs text-muted-foreground">{r.IsActive ? "On" : "Off"}</span>}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
};

const SaLeadDistribution: React.FC = () => {
  usePageRights("sa-lead-distribution");
  const qc = useQueryClient();
  const { currentUser, canDoAction } = useAuth();
  const canGive = canDoAction("sa-lead-distribution", "create");
  const { get, change, typed, setTyped } = useAddressFilters();
  // A team lead starts with their own leads that have no salesperson yet.
  const level: 1 | 2 = (get("level") || (currentUser?.role === "sales_team_lead" ? "2" : "1")) === "2" ? 2 : 1;
  const overDay = get("overDay") === "1";
  const page = Math.max(Number(get("page")) || 1, 1);
  const [method, setMethod] = useState<Method>("Equal");
  // The ticked leads with their team lead, in the order they are shared out.
  const [ticked, setTicked] = useState<Map<number, number | null>>(new Map());
  const [manual, setManual] = useState<Record<number, number>>({});
  const [shares, setShares] = useState<Record<number, number>>({});
  const [leftOut, setLeftOut] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);

  const query = new URLSearchParams(Object.entries({ level: String(level), q: get("q"), campaign: get("campaign"), team: level === 2 ? get("team") : "", overDay: overDay ? "1" : "" }).filter(([, v]) => v)).toString();
  const { data, error, isLoading, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["sa-pending-leads", query, page],
    queryFn: () => load<WaitingList>(`${API}/pending?${query}&page=${page}&pageSize=${PAGE}`, "Couldn't load the waiting leads."),
    staleTime: 30_000, placeholderData: keepPreviousData,
  });
  const room = useQuery({ queryKey: ["sa-distribution-room", level], queryFn: () => load<Person[]>(`${API}/room?level=${level}`, "Couldn't load who has room."), staleTime: 30_000 });
  const { data: campaigns = [] } = useCampaignNames();
  const { data: users = [] } = useSalesUsers(level === 1 && method === "Manual");
  const people = room.data ?? [];
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const teams = [...new Map(people.filter((p) => p.TeamLeadId).map((p) => [p.TeamLeadId!, p.TeamLeadName ?? ""])).entries()];
  const team = level === 2 && get("team") ? Number(get("team")) : null;
  const shown = people.filter((p) => !team || p.TeamLeadId === team);
  // Splits go to team leads only; an admin can still be picked for a single lead.
  const admins = level === 1 && method === "Manual" ? users.filter((u) => ["admin", "super_admin"].includes(u.role)) : [];
  const nameOf = (id: number) => [...people, ...admins].find((p) => p.Id === id)?.Name ?? "Someone";

  // At level 2 each team's leads are shared inside that team.
  const ids = [...ticked.keys()];
  const groups = (level === 1 || method === "Manual" ? [null] : [...new Set(ticked.values())]).map((t) => ({
    team: t, ids: t === null ? ids : ids.filter((id) => ticked.get(id) === t),
    people: people.filter((p) => (t === null || p.TeamLeadId === t) && (method !== "Equal" || !leftOut.includes(p.Id))),
  }));
  const plan = groups.flatMap((g) => computeAssignments(method, g.ids, g.people, shares, manual));
  const planned = plan.reduce((n, a) => n + a.leadIdList.length, 0);
  const gets = new Map(plan.map((a) => [a.userId, a.leadIdList.length]));
  const sumOf = (list: { Id: number }[]) => list.reduce((n, p) => n + (shares[p.Id] || 0), 0);
  const teamName = (t: number | null) => (t === null ? "" : teams.find(([id]) => id === t)?.[1] ?? "This team");
  const empty = groups.find((g) => !g.people.length);
  const offShare = method === "Percentage" ? groups.find((g) => sumOf(g.people) !== 100) : undefined;
  const blocker = !ids.length ? "Tick the leads to give out."
    : method !== "Manual" && empty ? (empty.team === null ? "Tick who should get them." : `${teamName(empty.team)}: tick who should get them.`)
    : offShare ? `${offShare.team === null ? "The shares add" : `${teamName(offShare.team)}: the shares add`} up to ${sumOf(offShare.people)}%. They must add up to 100%.`
    : method === "Manual" && planned < ids.length ? `Pick who gets ${plural(ids.length - planned, "more lead", "more leads")}.` : null;

  const reset = () => { setTicked(new Map()); setManual({}); };
  const filter = (patch: Record<string, string>) => change(patch);
  const goLevel = (l: 1 | 2, over = false) => { if (l !== level) { reset(); setShares({}); setLeftOut([]); } filter({ level: String(l), team: l === level ? get("team") : "", overDay: over ? "1" : "" }); };
  const tick = (l: Waiting, on = !ticked.has(l.Id)) => setTicked((m) => { const n = new Map(m); if (on) n.set(l.Id, l.AssignedTeamLeadId ?? null); else n.delete(l.Id); return n; });
  const pageTicked = rows.length > 0 && rows.every((l) => ticked.has(l.Id));
  const tickPage = () => setTicked((m) => { const n = new Map(m); rows.forEach((l) => (pageTicked ? n.delete(l.Id) : n.set(l.Id, l.AssignedTeamLeadId ?? null))); return n; });
  const tickAll = async () => {
    setBusy(true);
    try {
      const all = await load<{ leads: { Id: number; AssignedTeamLeadId: number | null }[] }>(`${API}/pending?${query}&ids=1`, "Couldn't load the waiting leads.");
      setTicked(new Map(all.leads.map((l) => [l.Id, l.AssignedTeamLeadId])));
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setBusy(false); }
  };
  const post = async (url: string, body: unknown, done: (d: Record<string, number>) => void) => {
    setBusy(true);
    try {
      const res = await fetchWithAuth(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Couldn't give out the leads.");
      done(d);
      reset();
      if (page > 1) change({ page: "" });
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setBusy(false); }
  };
  // Only the leads in the plan are sent.
  const give = () => post(`${API}/distribute`, { leadIds: plan.flatMap((a) => a.leadIdList), assignments: plan, method, level }, (d) => {
    toast.success(`${plural(d.distributed, "lead")} given out`);
    if (d.skipped) toast.warning(`${plural(d.skipped, "lead")} had already moved on and ${d.skipped === 1 ? "was" : "were"} skipped`);
  });
  const useRules = () => post(`${RULES_API}/run-now/${level}`, {}, (d) => {
    if (d.distributedCount) toast.success(`${d.distributedCount} of ${plural(d.eligibleCount, "lead")} given out by the rules`);
    else toast.info("No rule that is on covers these leads.");
  });

  const lv = data?.levels;
  const waitingAll = lv ? lv[1].Leads + lv[2].Leads : 0;
  const oldest = lv && [lv[1].Oldest, lv[2].Oldest].filter(Boolean).sort()[0];
  const most = Math.max(1, ...shown.map((p) => p.OpenLeads + (gets.get(p.Id) ?? 0)));
  const filtered = !!(get("q") || get("campaign") || team || overDay);

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Leads", "Distribution"]} title="Lead Distribution"
      action={<RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={() => { refetch(); room.refetch(); }} />}>
      {lv && (
        <SummaryBand title={waitingAll ? `${plural(waitingAll, "lead")} waiting to be given out` : "No leads waiting"}
          lines={[[oldest && `Oldest has waited ${waited(oldest)}`, `${data!.givenToday} given out today`].filter(Boolean).join(". ") + "."]}>
          <FigureButton value={lv[1].Leads} label="To team leads" on={level === 1 && !overDay} onClick={() => goLevel(1)} />
          <FigureButton value={lv[2].Leads} label="To salespeople" on={level === 2 && !overDay} onClick={() => goLevel(2)} />
          <FigureButton value={lv[level].OverDay} label="Waiting over a day" tone="text-amber-300" on={overDay} onClick={() => goLevel(level, !overDay)} />
        </SummaryBand>
      )}

      <div className="grid gap-4 items-start lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <section className={`${card} min-w-0 overflow-hidden`}>
          <div className="space-y-3 border-b border-border p-3 sm:p-4">
            <h2 className="text-sm font-semibold text-foreground">{level === 1 ? "New leads, to give to a team lead" : "Leads with no salesperson yet"}</h2>
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative flex-1 min-w-[12rem] max-sm:basis-full">
                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name or mobile" aria-label="Search waiting leads" className="w-full min-h-9 rounded-lg border border-border bg-background pl-8 pr-2 text-sm" />
              </label>
              {campaigns.length > 0 && (
                <select value={get("campaign")} onChange={(e) => filter({ campaign: e.target.value })} aria-label="Campaign" className={selectCls}>
                  <option value="">Any campaign</option>
                  {campaigns.map((c) => <option key={c.Id} value={c.Id}>{c.Name}</option>)}
                </select>
              )}
              {level === 2 && teams.length > 1 && (
                <select value={get("team")} onChange={(e) => { reset(); filter({ team: e.target.value }); }} aria-label="Team" className={selectCls}>
                  <option value="">Every team</option>
                  {teams.map(([id, name]) => <option key={id} value={id}>{name}'s team</option>)}
                </select>
              )}
              {filtered && <button type="button" onClick={() => { setTyped(""); filter({ q: "", campaign: "", team: "", overDay: "" }); }} className="inline-flex items-center gap-1 min-h-9 px-2 text-xs text-primary hover:underline"><X size={13} /> Clear</button>}
            </div>
            {canGive && total > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex rounded-lg border border-border overflow-hidden" role="group" aria-label="How to split">
                  {METHODS.map((m) => (
                    <button key={m.key} type="button" aria-pressed={method === m.key} title={m.hint} onClick={() => setMethod(m.key)}
                      className={`min-h-9 px-3 text-xs font-medium border-r last:border-r-0 border-border ${method === m.key ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted"}`}>{m.label}</button>
                  ))}
                </div>
                <button type="button" disabled={busy} onClick={useRules} title="Gives out every waiting lead here by the rules that are on" className={`${leadBtn} disabled:opacity-40`}>Use rules</button>
                <span className="text-xs text-muted-foreground">{METHODS.find((m) => m.key === method)!.hint}</span>
              </div>
            )}
          </div>
          {canGive && rows.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border bg-muted/40 px-4 py-2 text-xs text-foreground">
              <label className="flex items-center gap-2 min-h-7"><input type="checkbox" checked={pageTicked} onChange={tickPage} className="h-4 w-4 accent-primary" /> {rows.length === total ? "Tick all" : "Tick this page"}</label>
              {total > rows.length && ids.length < total && <button type="button" disabled={busy} onClick={tickAll} className="text-primary hover:underline disabled:opacity-40">Tick all {total}</button>}
              {ids.length > 0 && <span className="text-muted-foreground">{ids.length} ticked <button type="button" onClick={reset} className="ml-1 text-primary hover:underline">Clear</button></span>}
            </div>
          )}
          {error && !data ? <p className="p-4 text-sm text-red-600">{(error as Error).message}</p>
            : isLoading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p>
            : !rows.length ? <p className="p-6 text-center text-sm text-muted-foreground">{filtered ? "No leads match." : level === 1 ? "Every new lead has a team lead." : "Every lead has a salesperson."}</p> : (
              <ul className="divide-y divide-border">
                {rows.map((l) => {
                  const name = l.CustomerName || l.LeadUid || "Lead";
                  const late = Date.now() - new Date(l.WaitingSince).getTime() > 86_400_000;
                  return (
                    <li key={l.Id} className={`flex items-start gap-3 px-4 py-3 ${ticked.has(l.Id) ? "bg-primary/5" : ""}`}>
                      {canGive && <input type="checkbox" checked={ticked.has(l.Id)} onChange={() => tick(l)} aria-label={`Tick ${name}`} className="mt-0.5 h-4 w-4 shrink-0 accent-primary" />}
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          {canDoAction("sa-leads", "view") ? <Link to={leadPath(l.Id)} className="text-sm font-semibold text-foreground hover:text-primary hover:underline">{name}</Link> : <span className="text-sm font-semibold text-foreground">{name}</span>}
                          {InterestTag(l.Classification)}
                        </div>
                        <p className="text-sm text-foreground">{[l.BhkPreference || l.PropertyType, budgetText({ ...l }), l.PreferredLocation].filter(Boolean).join(" · ") || "Budget not known"}</p>
                        <p className="text-xs text-muted-foreground">{[l.Mobile, l.CampaignName || l.PlatformName || sourceLabel(l.SourceType), l.TeamLeadName && `Team lead ${l.TeamLeadName}`].filter(Boolean).join(" · ")}</p>
                        {canGive && method === "Manual" && (
                          <select value={manual[l.Id] ?? ""} aria-label={`Give ${name} to`} className="mt-1 min-h-9 w-full sm:w-64 rounded-lg border border-border bg-background px-2 text-xs"
                            onChange={(e) => { const to = Number(e.target.value); setManual((m) => ({ ...m, [l.Id]: to })); tick(l, !!to); }}>
                            <option value="">Give to</option>
                            {level === 1 ? people.map((p) => <option key={p.Id} value={p.Id}>{p.Name} ({p.OpenLeads} open)</option>)
                              : teams.map(([id, t]) => <optgroup key={id} label={`${t}'s team`}>{people.filter((p) => p.TeamLeadId === id).map((p) => <option key={p.Id} value={p.Id}>{p.Name} ({p.OpenLeads} open)</option>)}</optgroup>)}
                            {admins.length > 0 && <optgroup label="Admins">{admins.map((u) => <option key={u.Id} value={u.Id}>{u.Name}</option>)}</optgroup>}
                          </select>
                        )}
                      </div>
                      <span title={fmtIstDateTime(l.WaitingSince)} className={`shrink-0 text-right text-xs ${late ? "font-medium text-amber-700 dark:text-amber-300" : "text-muted-foreground"}`}>{level === 1 ? "Came" : "Given"} {ago(fmtIstIso(l.WaitingSince))}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          <Pager page={page} size={PAGE} total={total} onPage={(p) => change({ page: p > 1 ? String(p) : "" })} />
        </section>

        <section className={`${card} min-w-0 overflow-hidden lg:sticky lg:top-4`}>
          <div className="border-b border-border px-4 py-2.5">
            <h2 className="text-sm font-semibold text-foreground">Who has room</h2>
            <p className="text-xs text-muted-foreground">Open leads now, fewest first</p>
          </div>
          {room.error && !room.data ? <p className="p-4 text-sm text-red-600">{(room.error as Error).message}</p>
            : room.isLoading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p>
            : !shown.length ? <p className="p-4 text-sm text-muted-foreground">{level === 1 ? "No team leads yet." : "No salespeople yet."}</p> : (
              <ul className="divide-y divide-border lg:max-h-[calc(100vh-18rem)] overflow-y-auto thin-scroll">
                {shown.map((p) => {
                  const n = gets.get(p.Id) ?? 0;
                  return (
                    <li key={p.Id} className="px-4 py-2.5 space-y-1.5">
                      <div className="flex items-center gap-2">
                        {canGive && method === "Equal" && <input type="checkbox" checked={!leftOut.includes(p.Id)} onChange={() => setLeftOut((x) => (x.includes(p.Id) ? x.filter((i) => i !== p.Id) : [...x, p.Id]))} aria-label={`Include ${p.Name}`} className="h-4 w-4 shrink-0 accent-primary" />}
                        <span className="min-w-0 flex-1 break-words text-sm font-medium text-foreground">{p.Name}</span>
                        {canGive && method === "Percentage" && (
                          <label className="flex items-center gap-1 text-xs text-muted-foreground"><input type="number" min={0} max={100} value={shares[p.Id] || ""} placeholder="0" aria-label={`Share for ${p.Name}`} onChange={(e) => setShares((x) => ({ ...x, [p.Id]: Math.min(100, Math.max(0, parseInt(e.target.value) || 0)) }))} className="min-h-9 w-14 rounded-lg border border-border bg-background px-2 text-right text-xs" /> %</label>
                        )}
                        <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">{p.OpenLeads}{n > 0 && <span className="text-emerald-600"> +{n}</span>}</span>
                      </div>
                      <div className="flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                        <span className="bg-slate-500" style={{ width: `${(p.OpenLeads / most) * 100}%` }} />
                        <span className="bg-emerald-500" style={{ width: `${(n / most) * 100}%` }} />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {p.Today} given today{p.Overdue > 0 && <span className="text-red-600"> · {plural(p.Overdue, "overdue call")}</span>}{level === 2 && !team && teams.length > 1 && p.TeamLeadName && ` · ${p.TeamLeadName}'s team`}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
          {canGive && (
            <div className="space-y-2 border-t border-border bg-card p-3 max-lg:sticky max-lg:bottom-0">
              <p className="text-xs text-muted-foreground">{blocker ?? plan.map((a) => `${nameOf(a.userId)}: ${a.leadIdList.length}`).join(" · ")}</p>
              <button type="button" onClick={give} disabled={!!blocker || busy} className="w-full min-h-10 rounded-lg px-4 text-sm font-semibold btn-module text-white disabled:opacity-40">{busy ? "Working…" : planned && !blocker ? `Give out ${plural(planned, "lead")}` : "Give out leads"}</button>
            </div>
          )}
        </section>
      </div>

      <div className="grid gap-4 items-start lg:grid-cols-2">
        <Rules />
        <History key={level} people={people} />
      </div>
    </SalesAutoShell>
  );
};

export default SaLeadDistribution;
