import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, CalendarClock, CalendarPlus, Check, ChevronLeft, ChevronRight, Pencil, PhoneCall, Search, UserX, X, XCircle } from "lucide-react";
import type { ExportColumn } from "@/lib/export";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { useAuth } from "@/contexts/AuthContext";
import { refreshSa, useAddressFilters } from "@/hooks/useLeadActivities";
import { ExportMenu } from "@/components/ExportMenu";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { DateInput } from "@/components/ui/date-input";
import { getStatusClasses, getStatusLabel, StatusBadge } from "@/components/StatusBadge";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { isoDay, isVisitOpen, LeadActionButtons, LeadConfirm, leadBtn, RescheduleDialog, ScheduleVisitDialog, send, useSalesUsers, useVisitProjects, VISIT_STATUSES, VisitResultForm, type SiteVisit } from "@/components/sa/LeadActions";
import { budgetText, dueIn, leadPath, plural } from "@/components/sa/saCells";

// Who is visiting and when: what is overdue, the day, the week, and one form for how a visit went.

const API = "/api/sa/site-visits";
interface VisitList {
  rows: SiteVisit[]; total: number; figures: Record<string, number>; days: Record<string, number>;
  next: { CustomerName?: string; PreferredTime?: string; ProjectName?: string } | null;
}
async function load<T = VisitList>(query: string): Promise<T> {
  const res = await fetchWithAuth(`${API}?${query}`);
  if (!res.ok) throw await failure(res, "Couldn't load the site visits.");
  return res.json();
}

// The keys are the server's (VISIT_FIGURES in backend/routes/saSiteVisits.js).
const FIGURES = [
  { key: "Overdue", label: "Overdue", title: "Overdue: did they come?", tone: "text-red-300" },
  { key: "ToConfirm", label: "To confirm", title: "Still to be confirmed", tone: "text-amber-300" },
  { key: "Pickup", label: "Pickup needed", title: "Pickup needed", tone: "text-amber-300" },
  { key: "Week", label: "This week", title: "This week", tone: "text-white" },
  { key: "NoDate", label: "No date set", title: "No date set", tone: "text-amber-300", onlyIfAny: true },
];
const VIEWS = [["", "Day"], ["week", "Week"], ["all", "All visits"]];
const PAGE = 25;
const FIRST_OVERDUE = 3;
const card = "rounded-xl border border-border bg-card";
const selectCls = "min-h-9 min-w-0 rounded-lg border border-border bg-background px-2 text-sm";

const dayOf = (d: unknown) => (d ? String(d).slice(0, 10) : "");
const mondayOf = (day: string) => isoDay(-((new Date(`${day}T00:00`).getDay() + 6) % 7), day);
const words = (day: string, o: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00`).toLocaleDateString("en-IN", o);
const longDay = (day: string) => {
  if (!day) return "No date set";
  const n = dueIn(day);
  const text = words(day, { weekday: "long", day: "numeric", month: "long", ...(day.slice(0, 4) === isoDay().slice(0, 4) ? {} : { year: "numeric" }) });
  return n === 0 ? `Today, ${text}` : n === 1 ? `Tomorrow, ${text}` : n === -1 ? `Yesterday, ${text}` : text;
};

const exportColumns: ExportColumn[] = [
  { header: "Lead ID", accessor: "LeadUid" }, { header: "Customer", accessor: "CustomerName" }, { header: "Mobile", accessor: "Mobile" },
  { header: "Project", accessor: "ProjectName" }, { header: "Preferred Date", accessor: "PreferredDate" }, { header: "Preferred Time", accessor: "PreferredTime" },
  { header: "Executive", accessor: "ExecutiveName" }, { header: "Salesperson", accessor: "SalespersonName" }, { header: "Pickup Required", accessor: "PickupRequired" },
  { header: "Customer Notes", accessor: "CustomerNotes" }, { header: "Status", accessor: "Status" },
];
const toRecord = (v: SiteVisit) => ({ ...v, PreferredDate: dayOf(v.PreferredDate), PickupRequired: v.PickupRequired ? "Yes" : "No", Status: getStatusLabel(v.Status) });

type Act = (v: SiteVisit, what: "came" | "noshow" | "move" | "edit" | "cancel" | "confirm") => void;

/** One visit: when, who, what they want, who shows it, and what can be done with it now. */
const VisitRow: React.FC<{ v: SiteVisit; showDay?: boolean; current: boolean; busy: boolean; act: Act }> = ({ v, showDay, current, busy, act }) => {
  const { canDoAction } = useAuth();
  const canEdit = canDoAction("sa-site-visits", "edit");
  const open = isVisitOpen(v);
  const n = dueIn(v.PreferredDate);
  const late = open && n !== null && n < 0;
  const wants = [v.BhkPreference || v.PropertyType, budgetText({ ...v })].filter(Boolean).join(" · ");
  const name = v.CustomerName || v.LeadUid || "Lead";
  return (
    <li className={`flex flex-col sm:flex-row gap-x-4 gap-y-1 px-4 py-3 ${current ? "bg-primary/10" : ""}`}>
      <div className="flex sm:block items-baseline gap-2 sm:w-20 shrink-0">
        <span className="block text-base font-semibold tabular-nums text-foreground">{v.PreferredTime?.slice(0, 5) || <span className="text-xs font-normal text-muted-foreground">No time set</span>}</span>
        {showDay && v.PreferredDate && <span className={`block text-xs ${late ? "text-red-600 font-medium" : "text-muted-foreground"}`}>{late ? `${plural(-n!, "day")} ago` : words(dayOf(v.PreferredDate), { day: "2-digit", month: "short" })}</span>}
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {canDoAction("sa-leads", "view") ? <Link to={leadPath(v.LeadId)} className="text-sm font-semibold text-foreground hover:text-primary hover:underline">{name}</Link> : <span className="text-sm font-semibold text-foreground">{name}</span>}
          {v.Classification && <span className={`rounded-md border px-1.5 py-px text-[0.6875rem] font-medium whitespace-nowrap ${getStatusClasses(v.Classification)}`}>{getStatusLabel(v.Classification)}</span>}
          {open && v.Status !== "Confirmed" ? !late && <span className="rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 py-px text-[0.6875rem] font-medium text-amber-700 dark:text-amber-300">To confirm</span> : <StatusBadge status={v.Status} />}
        </div>
        <p className="text-sm text-foreground">{[v.ProjectName || "No project chosen", wants].filter(Boolean).join(" · ")}</p>
        <p className="text-xs text-muted-foreground">
          {v.ExecutiveName ? `With ${v.ExecutiveName}` : <span className={open ? "text-amber-700 dark:text-amber-300" : ""}>Nobody assigned to show it{v.SalespersonName ? ` (salesperson ${v.SalespersonName})` : ""}</span>}
          {v.PickupRequired && <span className="font-medium text-foreground"> · Pickup needed</span>}
        </p>
        {v.CustomerNotes && <p className="text-xs text-muted-foreground line-clamp-2">{v.CustomerNotes}</p>}
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-1.5 pt-1.5">
          {canEdit && open && (
            <>
              <button type="button" onClick={() => act(v, "came")} className={`${leadBtn} !border-emerald-500/40 text-emerald-700 dark:text-emerald-400`}><Check size={13} /> Came</button>
              {n !== null && n <= 0 && <button type="button" onClick={() => act(v, "noshow")} className={leadBtn}><UserX size={13} /> Didn't come</button>}
              {!late && v.Status !== "Confirmed" && <button type="button" disabled={busy} onClick={() => act(v, "confirm")} className={`${leadBtn} disabled:opacity-40`}><PhoneCall size={13} /> Confirmed</button>}
            </>
          )}
          <LeadActionButtons lead={{ Id: v.LeadId, CustomerName: v.CustomerName, LeadUid: v.LeadUid, Mobile: v.Mobile }} closed noLog />
          {canEdit && open && <button type="button" onClick={() => act(v, "move")} className={leadBtn}><CalendarClock size={13} /> Reschedule</button>}
          {canEdit && <button type="button" onClick={() => act(v, "edit")} className={leadBtn}><Pencil size={13} /> Edit</button>}
          {canEdit && open && <button type="button" onClick={() => act(v, "cancel")} className={leadBtn}><XCircle size={13} /> Cancel visit</button>}
        </div>
      </div>
    </li>
  );
};

const SaSiteVisits: React.FC = () => {
  const qc = useQueryClient();
  const { get, change, typed, setTyped } = useAddressFilters();
  const { currentUser, canDoAction } = useAuth();
  const canCreate = canDoAction("sa-site-visits", "create");
  const manager = currentUser?.role !== "sales_person";
  const { data: users = [] } = useSalesUsers(manager);
  const { data: projects } = useVisitProjects();

  const today = isoDay();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(get("day")) && !Number.isNaN(Date.parse(get("day"))) ? get("day") : today;
  const monday = mondayOf(day);
  const week = Array.from({ length: 7 }, (_, i) => isoDay(i, monday));
  const view = VIEWS.some(([k]) => k === get("view")) ? get("view") : "";
  const figure = FIGURES.find((x) => x.key === get("figure"));
  // A figure or a search looks through every visit; otherwise the chosen day or week is shown.
  const everywhere = !!figure || !!get("q") || view === "all";
  const page = Math.max(Number(get("page")) || 1, 1);
  const visitId = Number(get("visit")) || null;
  const only = { project: get("project"), whose: manager ? get("whose") : "" };
  const toQuery = (o: Record<string, string>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();
  const query = toQuery({
    ...only, q: get("q"), figure: figure?.key ?? "", status: view === "all" && !figure ? get("status") : "",
    // The Dashboard opens All visits with the dates it counted.
    ...(everywhere ? { sort: figure ? "" : "newest", ...(view === "all" && !figure ? { from: get("from"), to: get("to") } : {}) } : view === "week" ? { from: week[0], to: week[6] } : { from: day, to: day }),
  });
  const { data, error, isLoading, isFetching, isPlaceholderData, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["sa-site-visits", query, monday, page],
    queryFn: () => load(`${query}&week=${monday}&page=${page}&pageSize=${PAGE}`),
    staleTime: 30_000, placeholderData: keepPreviousData,
  });
  const showLate = !everywhere && view === "" && day === today;
  const late = useQuery({
    queryKey: ["sa-site-visits", "overdue", only.project, only.whose],
    queryFn: () => load<VisitList>(`${toQuery({ ...only, figure: "Overdue" })}&pageSize=${FIRST_OVERDUE}`),
    enabled: showLate, staleTime: 30_000,
  });
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const pages = Math.max(Math.ceil(total / PAGE), 1);
  const f = data?.figures;
  const lateRows = showLate ? late.data?.rows ?? [] : [];

  // The last visit of a page was closed: go to the page before.
  useEffect(() => {
    if (data && !isFetching && !isPlaceholderData && !rows.length && page > 1) change({ page: pages > 1 ? String(pages) : "", visit: get("visit") });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, isFetching, isPlaceholderData]);

  const [dialog, setDialog] = useState<{ what: "new" | "move" | "edit" | "cancel"; v?: SiteVisit } | null>(null);
  const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const setStatus = async (v: SiteVisit, Status: string, done: string) => {
    setBusy(true);
    try {
      await send(`${API}/${v.Id}`, "PUT", { Status }, "Couldn't update the visit.");
      toast.success(`${v.CustomerName}: ${done}`);
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setBusy(false); }
  };
  const act: Act = (v, what) => {
    if (what === "confirm") return void setStatus(v, "Confirmed", "visit confirmed");
    if (what === "move" || what === "edit" || what === "cancel") return setDialog({ what, v });
    change({ visit: String(v.Id), came: what === "noshow" ? "no" : "", page: get("page") }, false);
  };
  const closePanel = () => change({ visit: "", came: "", page: get("page") });
  // The form is beside the list on a computer and takes its place on a phone; either way it must be in sight.
  useEffect(() => { if (visitId && (panel.current?.getBoundingClientRect().top ?? 0) < 0) panel.current?.scrollIntoView(); }, [visitId]);

  const show = (patch: Record<string, string>) => change({ visit: "", came: "", ...patch });
  const clear = () => { setTyped(""); show({ q: "", figure: "", status: "", project: "", whose: "", from: "", to: "" }); };
  const filtered = !!(get("q") || get("from") || get("to") || figure || get("status") || only.project || only.whose);
  const current = [...rows, ...lateRows].find((v) => v.Id === visitId);

  const groups: { day: string; rows: SiteVisit[] }[] = [];
  rows.forEach((v) => {
    const d = dayOf(v.PreferredDate);
    if (groups[groups.length - 1]?.day === d) groups[groups.length - 1].rows.push(v);
    else groups.push({ day: d, rows: [v] });
  });
  const list = (visits: SiteVisit[], showDay = false) => (
    <ul className="divide-y divide-border">{visits.map((v) => <VisitRow key={v.Id} v={v} showDay={showDay} current={v.Id === visitId} busy={busy} act={act} />)}</ul>
  );
  const left = f?.TodayLeft ?? 0;
  const come = (f?.MonthCame ?? 0) + (f?.MonthNoShow ?? 0);

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Engagement", "Site Visits"]} title="Site Visits"
      action={
        <div className="flex flex-wrap items-center gap-2">
          <RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={() => { refetch(); if (showLate) late.refetch(); }} />
          <ExportMenu data={rows.map(toRecord)} fetchData={async () => (await load<{ rows: SiteVisit[] }>(`${query}&all=1`)).rows.map(toRecord)} columns={exportColumns} title="Site Visits" filename="site-visits" disabled={!total} />
          {canCreate && <button type="button" onClick={() => setDialog({ what: "new" })} className="inline-flex items-center gap-1.5 min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white"><CalendarPlus size={14} /> Schedule visit</button>}
        </div>
      }>
      {f && (
        <div className={`rounded-xl bg-slate-900 text-white border border-slate-700 p-4 sm:p-5 flex-wrap items-center gap-x-8 gap-y-4 ${visitId ? "hidden lg:flex" : "flex"}`}>
          <div>
            <p className="text-lg font-semibold">{f.Today ? `${plural(f.Today, "visit")} today` : "No visits today"}</p>
            <p className="text-sm text-slate-300">
              {data?.next ? `Next: ${[`${data.next.CustomerName} at ${data.next.PreferredTime?.slice(0, 5)}`, data.next.ProjectName].filter(Boolean).join(", ")}` : left ? `${left} still to be marked` : f.Today ? "All of today's visits are marked" : ""}
            </p>
            {come > 0 && <p className="text-xs text-slate-400 mt-1">This month: {f.MonthCame} came, {f.MonthNoShow} didn't come</p>}
          </div>
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 w-full sm:w-auto sm:flex-1 lg:justify-end">
            {FIGURES.filter((x) => !x.onlyIfAny || f[x.key] > 0 || figure === x).map((x) => (
              <button key={x.key} type="button" aria-pressed={figure === x} onClick={() => show({ figure: figure === x ? "" : x.key })}
                className={`text-left rounded-lg px-3 py-2 border ${figure === x ? "border-white bg-slate-800" : "border-slate-700 hover:bg-slate-800"}`}>
                <span className={`block text-xl font-semibold tabular-nums ${f[x.key] ? x.tone : "text-slate-400"}`}>{f[x.key] ?? 0}</span>
                <span className="block text-xs text-slate-300">{x.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={`${card} p-3 sm:p-4 space-y-3 ${visitId ? "hidden lg:block" : ""}`}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-border overflow-hidden">
            {VIEWS.map(([k, label]) => (
              <button key={k} type="button" aria-pressed={!figure && view === k} onClick={() => show({ view: k, figure: "", status: "", from: "", to: "" })}
                className={`min-h-9 px-3 text-xs font-medium border-r last:border-r-0 border-border ${!figure && view === k ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted"}`}>{label}</button>
            ))}
          </div>
          <label className="relative flex-1 min-w-[12rem] max-sm:basis-full">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name, mobile or lead ID" aria-label="Search visits" className="w-full min-h-9 rounded-lg border border-border bg-background pl-8 pr-2 text-sm" />
          </label>
          <select value={get("project")} onChange={(e) => show({ project: e.target.value })} aria-label="Project" className={`${selectCls} max-sm:flex-1 max-sm:basis-[40%]`}>
            <option value="">All projects</option>
            {(projects?.used ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          {manager && (
            <select value={get("whose")} onChange={(e) => show({ whose: e.target.value })} aria-label="Person" className={`${selectCls} max-sm:flex-1 max-sm:basis-[40%]`}>
              <option value="">Everyone</option>
              <option value="none">Nobody assigned</option>
              {users.map((u) => <option key={u.Id} value={u.Id}>{u.Name}</option>)}
            </select>
          )}
          {view === "all" && !figure && (
            <select value={get("status")} onChange={(e) => show({ status: e.target.value })} aria-label="Status" className={`${selectCls} max-sm:flex-1 max-sm:basis-[40%]`}>
              <option value="">Any status</option>
              {VISIT_STATUSES.map((s) => <option key={s} value={s}>{getStatusLabel(s)}</option>)}
            </select>
          )}
          {filtered && <button type="button" onClick={clear} className="inline-flex items-center gap-1 min-h-9 px-2 text-xs text-primary hover:underline"><X size={13} /> Clear</button>}
        </div>
        {!everywhere && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-foreground">{words(week[0], { day: "numeric", month: "short" })} – {words(week[6], { day: "numeric", month: "short", year: "numeric" })}</span>
              <span className="flex items-center gap-1.5">
                <button type="button" aria-label="Previous week" onClick={() => show({ day: isoDay(-7, day) })} className={`${leadBtn} !px-2`}><ChevronLeft size={14} /></button>
                <button type="button" disabled={day === today} onClick={() => show({ day: "" })} className={`${leadBtn} disabled:opacity-40`}>Today</button>
                <button type="button" aria-label="Next week" onClick={() => show({ day: isoDay(7, day) })} className={`${leadBtn} !px-2`}><ChevronRight size={14} /></button>
                <span className="w-36"><DateInput aria-label="Go to a date" value={day} onChange={(e) => e.target.value && show({ day: e.target.value })} className="w-full min-h-9 rounded-lg border border-border bg-background px-2 text-xs" /></span>
              </span>
            </div>
            <div className="grid grid-cols-7 gap-1 sm:gap-2">
              {week.map((d) => {
                const count = isPlaceholderData ? undefined : data?.days[d] ?? 0;
                const on = view === "" && d === day;
                return (
                  <button key={d} type="button" aria-pressed={on} aria-label={`${longDay(d)}: ${plural(count ?? 0, "visit")}`} onClick={() => show({ view: "", day: d === today ? "" : d })}
                    className={`rounded-lg border px-1 py-2 text-center ${on ? "border-primary bg-primary/10" : "border-border hover:bg-muted"}`}>
                    <span className={`block text-xs ${d === today ? "font-semibold text-primary" : "text-muted-foreground"}`}>{words(d, { weekday: "short" })}</span>
                    <span className="block text-base font-semibold tabular-nums text-foreground">{Number(d.slice(8))}</span>
                    <span className={`block text-xs tabular-nums ${count ? "font-medium text-foreground" : "text-muted-foreground"}`}>{count === undefined ? "…" : count || "–"}<span className="max-sm:hidden">{count ? (count === 1 ? " visit" : " visits") : ""}</span></span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className={`grid gap-4 items-start ${visitId ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]" : ""}`}>
        <div className={`min-w-0 space-y-4 ${visitId ? "hidden lg:block" : ""}`}>
          {error && !data ? <p className={`${card} p-6 text-sm text-red-600`}>{(error as Error).message}</p>
            : isLoading ? <p className={`${card} p-6 text-sm text-muted-foreground`}>Loading…</p> : (
              <>
                {lateRows.length > 0 && (
                  <section className={`${card} overflow-hidden !border-red-500/40`}>
                    <h2 className="flex items-center justify-between gap-3 border-b border-border bg-red-500/5 px-4 py-2.5 text-sm font-semibold text-red-700 dark:text-red-300">
                      <span>{FIGURES[0].title}</span>
                      {(late.data?.total ?? 0) > lateRows.length && <button type="button" onClick={() => show({ figure: "Overdue" })} className="text-xs font-medium underline underline-offset-2">Show all {late.data!.total}</button>}
                    </h2>
                    {list(lateRows, true)}
                  </section>
                )}
                {figure && <h2 className="text-sm font-semibold text-foreground">{figure.title} <span className="font-normal text-muted-foreground">({total})</span></h2>}
                {!rows.length ? (
                  <section className={`${card} p-6 text-center space-y-3`}>
                    <p className="text-sm text-muted-foreground">{filtered ? "No visits match." : view === "all" ? "No visits yet." : view === "week" ? "No visits this week." : `${longDay(day)}: no visits.`}</p>
                    {filtered ? <button type="button" onClick={clear} className={leadBtn}>Clear filters</button>
                      : canCreate && !(view === "" && day < today) && <button type="button" onClick={() => setDialog({ what: "new" })} className={leadBtn}><CalendarPlus size={13} /> Schedule visit</button>}
                  </section>
                ) : groups.map((g) => (
                  <section key={g.day || "none"} className={`${card} overflow-hidden`}>
                    <h2 className="flex items-center justify-between gap-3 border-b border-border bg-muted/40 px-4 py-2.5 text-sm font-semibold text-foreground">
                      <span>{longDay(g.day)}</span>
                      {!everywhere && data?.days[g.day] !== undefined && <span className="text-xs font-normal text-muted-foreground">{plural(data.days[g.day], "visit")}</span>}
                    </h2>
                    {list(g.rows)}
                  </section>
                ))}
                {total > PAGE && (
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="tabular-nums">{(page - 1) * PAGE + 1}–{Math.min(page * PAGE, total)} of {total}</span>
                    <span className="flex gap-1.5">
                      <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => show({ page: page > 2 ? String(page - 1) : "" })} className={`${leadBtn} !px-2 disabled:opacity-40`}><ChevronLeft size={14} /></button>
                      <button type="button" aria-label="Next page" disabled={page >= pages} onClick={() => show({ page: String(page + 1) })} className={`${leadBtn} !px-2 disabled:opacity-40`}><ChevronRight size={14} /></button>
                    </span>
                  </div>
                )}
              </>
            )}
        </div>

        {visitId && (
          <div ref={panel} className="min-w-0 scroll-mt-20 lg:sticky lg:top-4">
            <button type="button" onClick={closePanel} className="lg:hidden inline-flex items-center gap-1.5 min-h-11 pr-3 text-sm text-primary"><ArrowLeft size={15} /> List</button>
            <section className={`${card} p-4 space-y-4 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-foreground">How did the visit go?</h2>
                  {current && <p className="text-sm text-muted-foreground">{[current.CustomerName, current.ProjectName, dayOf(current.PreferredDate) && words(dayOf(current.PreferredDate), { day: "numeric", month: "short" }), current.PreferredTime?.slice(0, 5)].filter(Boolean).join(" · ")}</p>}
                </div>
                <button type="button" aria-label="Close" onClick={closePanel} className={`${leadBtn} !px-2 max-lg:hidden`}><X size={14} /></button>
              </div>
              <VisitResultForm key={`${visitId}${get("came")}`} visitId={visitId} came={get("came") !== "no"} onSaved={closePanel} />
            </section>
          </div>
        )}
      </div>

      {dialog?.what === "new" && <ScheduleVisitDialog day={view === "" && !everywhere && day > today ? day : undefined} project={get("project")} onClose={() => setDialog(null)} />}
      {dialog?.what === "edit" && <ScheduleVisitDialog visit={dialog.v} onClose={() => setDialog(null)} />}
      {dialog?.what === "cancel" && <LeadConfirm title="Cancel visit" lead={dialog.v!} onClose={() => setDialog(null)} onConfirm={() => { const v = dialog.v!; setDialog(null); setStatus(v, "Cancelled", "visit cancelled"); }} />}
      {dialog?.what === "move" && <RescheduleDialog items={[{ kind: "visit", id: dialog.v!.Id, lead: { Id: dialog.v!.LeadId, CustomerName: dialog.v!.CustomerName }, time: dialog.v!.PreferredTime }]} onClose={() => setDialog(null)} />}
    </SalesAutoShell>
  );
};

export default SaSiteVisits;
