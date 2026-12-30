import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, CalendarDays, ChartGantt, Check, ChevronLeft, ChevronRight, Columns3, List, Pause, Pencil, Play, Plus, Trash2, Users, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshSa, useAddressFilters } from "@/hooks/useLeadActivities";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { SaTabs } from "@/components/sa/SaTabs";
import { inputCls, isoDay, leadBtn, send } from "@/components/sa/LeadActions";
import { ago, cost, DeleteDialog, each, Fig, fmtDay, FormDialog, grouped, GridBar, GridSelect, plural, RecordGrid, RecordName, RowMenu, rupees, Spark, type GridCol, type GridGroup, type RowAction } from "@/components/sa/saCells";
import { MasterPage, type DataChangeEvent, type FieldDef, type RecordWithId } from "@/components/MasterPage";
import { ExportMenu } from "@/components/ExportMenu";
import { StatusBadge } from "@/components/StatusBadge";
import { DateInput } from "@/components/ui/date-input";
import type { ExportColumn } from "@/lib/export";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { translateError } from "@/lib/translateError";
import { formatINR } from "@/utils/formatCurrency";
import AdSetsPanel from "./SaAdSetMaster";
import AdsPanel from "./SaAdMaster";

// Which money is working: every campaign with what it cost, how far its leads got, and what it needs. Opening one shows
// why, its Finance bills, its ad sets and its ads. Results and advice come from the server (campaignFigures).

const API = "/api/sa/campaigns";

interface Results { Leads: number; Spent: number; Reached: number; Visited: number; Booked: number; Cancelled: number; Lost: number; Poor: number; BookingValue: number; Received: number }
interface Campaign extends Results {
  Id: number; CampaignCode: string; Name: string; Objective?: string; PlatformId: number; PlatformName?: string; StartDate?: string; EndDate?: string;
  Budget: number; Status: string; MarketingManagerId?: number; MarketingManagerName?: string; ProjectId?: number; ProjectName?: string; UnitType?: string;
  IsActive: boolean; TotalAds: number; TotalAdSets: number; ActiveDays?: number; LastLeadAt?: string;
  /** The leads that came, and the bills dated, in the chosen dates. Everything above is of the whole campaign. */
  Period: Results; UndatedSpend: boolean;
  /** Leads of the last 12 weeks, this week last. */
  Weeks: number[];
  Advice: keyof typeof ADVICE | null; AdviceWhy: string | null;
}
const ADVICE = {
  more: { label: "Do more", tone: "bg-emerald-500", cls: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
  promising: { label: "Promising", tone: "bg-sky-500", cls: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400" },
  audience: { label: "Fix the audience", tone: "bg-amber-500", cls: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400" },
  review: { label: "Review or stop", tone: "bg-red-500", cls: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400" },
  early: { label: "Too early to judge", tone: "bg-slate-400", cls: "border-border bg-muted text-muted-foreground" },
};
type AdviceKey = keyof typeof ADVICE;

async function load<T>(url: string, fallback: string): Promise<T> {
  const res = await fetchWithAuth(url);
  if (!res.ok) throw await failure(res, fallback);
  return res.json();
}

// ─── The form ────────────────────────────────────────────────────────────────

type Named = { Id: number; Name: string };
const optionsOf = (url: string) => async () => {
  try { return (await load<Named[]>(url, "")).map((x) => ({ value: String(x.Id), label: x.Name })); } catch { return []; }
};
const unitTypes = async () => {
  try {
    const o = await load<{ kinds: { Name: string }[]; layouts: string[] }>("/api/project-master/unit-options", "");
    return [...new Set([...o.layouts, ...o.kinds.map((k) => k.Name)])].map((v) => ({ value: v, label: v }));
  } catch { return []; }
};
const fields: FieldDef[] = [
  { name: "name", label: "Campaign Name", type: "text", required: true, placeholder: "e.g. Diwali Launch – Silver Woods" },
  { name: "platformId", label: "Platform", type: "select", required: true, asyncOptions: optionsOf(`${API}/platforms`) },
  { name: "campaignCode", label: "Code", type: "text", uppercase: true, placeholder: "Leave blank to auto-assign" },
  { name: "projectId", label: "Project", type: "select", asyncOptions: optionsOf(`${API}/projects`) },
  { name: "unitType", label: "Unit Type", type: "select", asyncOptions: unitTypes },
  { name: "marketingManagerId", label: "Marketing Manager", type: "select", asyncOptions: optionsOf("/api/sa/leads/users") },
  { name: "startDate", label: "Starts On", type: "date" },
  { name: "endDate", label: "Ends On", type: "date" },
  { name: "budget", label: "Budget", type: "number", prefix: "₹" },
  { name: "status", label: "Status", type: "select", options: ["Active", "Paused", "Completed", "Cancelled"], defaultValue: "Active" },
  { name: "objective", label: "Objective", type: "textarea", fullWidth: true, placeholder: "What this campaign should achieve — e.g. 200 site-visit leads for 3BHK units by March" },
];
const day = (v?: string) => (v ? String(v).slice(0, 10) : "");
const toForm = (c: Campaign): RecordWithId => ({
  _id: String(c.Id), name: c.Name, platformId: String(c.PlatformId ?? ""), campaignCode: c.CampaignCode, projectId: c.ProjectId ? String(c.ProjectId) : "",
  unitType: c.UnitType ?? "", marketingManagerId: c.MarketingManagerId ? String(c.MarketingManagerId) : "", startDate: day(c.StartDate), endDate: day(c.EndDate),
  budget: c.Budget ?? 0, status: c.Status, objective: c.Objective ?? "",
});
const toPayload = (r: Record<string, unknown>) => {
  const text = (k: string) => String(r[k] ?? "").trim() || null;
  return {
    CampaignCode: text("campaignCode"), Name: text("name"), PlatformId: Number(r.platformId) || null, ProjectId: Number(r.projectId) || null, UnitType: text("unitType"),
    MarketingManagerId: Number(r.marketingManagerId) || null, StartDate: text("startDate"), EndDate: text("endDate"), Budget: Number(r.budget) || 0,
    Status: text("status") || "Active", Objective: text("objective"),
  };
};
type Start = { projectId?: string; unitType?: string; name?: string };
const CampaignForm: React.FC<{ campaign?: Campaign; start?: Start; onClose: () => void; onAdded: (id: number) => void }> = ({ campaign, start, onClose, onAdded }) => {
  const filled = useMemo(() => fields.map((f) => (start && f.name in start ? { ...f, defaultValue: start[f.name as keyof Start] } : f)).map((f) => {
    // A type used on units or saved earlier is still offered when Setup doesn't list it.
    const kept = start?.unitType || campaign?.UnitType;
    return f.name === "unitType" && kept ? { ...f, asyncOptions: async () => { const o = await unitTypes(); return o.some((x) => x.value === kept) ? o : [{ value: kept, label: kept }, ...o]; } } : f;
  }), [start, campaign]);
  const qc = useQueryClient();
  const rows = useMemo(() => (campaign ? [toForm(campaign)] : []), [campaign]);
  const save = async (event: DataChangeEvent) => {
    let added: number | undefined;
    if (event.action === "add") {
      const res = await fetchWithAuth(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(toPayload(event.record)) });
      if (!res.ok) throw await failure(res, "Couldn't add the campaign.");
      added = (await res.json()).Id;
    }
    if (event.action === "update") await send(`${API}/${event.id}`, "PUT", toPayload(event.record), "Couldn't update the campaign.");
    await refreshSa(qc);
    if (added) onAdded(added);
  };
  return (
    <MasterPage title="Campaign" addWord="New" fields={filled} columns={[]} gridCols={3} hideTable initialData={rows} onDataEvent={save} onFormClose={onClose}
      requestEditId={campaign ? String(campaign.Id) : null} requestEditKey={campaign ? campaign.Id : null} />
  );
};

// ─── Dates ───────────────────────────────────────────────────────────────────

const monthStart = (by = 0) => { const [y, m] = isoDay().split("-").map(Number); return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 10); };
const PERIODS: { key: string; label: string; dates: () => { from: string; to: string } }[] = [
  { key: "", label: "All time", dates: () => ({ from: "", to: "" }) },
  { key: "month", label: "This month", dates: () => ({ from: monthStart(), to: isoDay() }) },
  { key: "last", label: "Last month", dates: () => ({ from: monthStart(-1), to: isoDay(-1, monthStart()) }) },
  { key: "year", label: "This year", dates: () => ({ from: `${isoDay().slice(0, 4)}-01-01`, to: isoDay() }) },
];

// ─── Cells ───────────────────────────────────────────────────────────────────

const isRunning = (c: Campaign) => c.Status === "Active";
const isOver = (c: Campaign) => c.Budget > 0 && c.Spent > c.Budget;

const AdviceTag: React.FC<{ c: Campaign }> = ({ c }) =>
  c.Advice ? <span className={`inline-block rounded border px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${ADVICE[c.Advice].cls}`}>{ADVICE[c.Advice].label}</span> : <StatusBadge status={c.Status} />;

/** A count that opens the leads behind it. */
const Leads: React.FC<{ n: number; c: Campaign; result?: string; dates: string; children?: React.ReactNode }> = ({ n, c, result, dates, children }) => {
  const { canDoAction } = useAuth();
  if (!n || !canDoAction("sa-leads", "view")) return <span className={n ? "" : "text-muted-foreground"}>{children ?? n}</span>;
  return <Link to={`/sales-automation/leads?campaign=${c.Id}${result ? `&result=${result}` : ""}${dates}`} title="Open these leads" onClick={(e) => e.stopPropagation()} className="hover:text-primary hover:underline">{children ?? n}</Link>;
};
const NO_DATE = "This spend was typed on the ads, without a date. Enter it as a Finance bill to see it by date.";
const about = (c: Campaign) => [c.PlatformName, c.ProjectName, c.UnitType].filter(Boolean).join(" · ");
const running = (c: Campaign) => (c.StartDate || c.EndDate ? `${c.StartDate ? fmtDay(c.StartDate) : "…"} – ${c.EndDate ? fmtDay(c.EndDate) : "ongoing"}` : "Not set");
const pct = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 100) : 0);

const exportColumns: ExportColumn[] = [
  { header: "Code", accessor: "CampaignCode" }, { header: "Campaign", accessor: "Name" }, { header: "Platform", accessor: "PlatformName" }, { header: "Project", accessor: "ProjectName" },
  { header: "Unit Type", accessor: "UnitType" }, { header: "Status", accessor: "Status" }, { header: "Budget", accessor: "Budget" }, { header: "Spent", accessor: "Spent" },
  { header: "Leads", accessor: "Leads" }, { header: "Poor Leads", accessor: "Poor" }, { header: "Reached", accessor: "Reached" }, { header: "Visited", accessor: "Visited" },
  { header: "Booked", accessor: "Booked" }, { header: "Cancelled Bookings", accessor: "Cancelled" }, { header: "Booking Value", accessor: "BookingValue" }, { header: "Received", accessor: "Received" },
  { header: "Cost Per Lead", accessor: "PerLead" }, { header: "Cost Per Booking", accessor: "PerBooking" }, { header: "Days Running", accessor: "ActiveDays" },
  { header: "What It Needs", accessor: "Needs" }, { header: "Why", accessor: "AdviceWhy" },
];

// ─── One campaign ────────────────────────────────────────────────────────────

interface Detail { lost: { Reason: string; Leads: number; Poor: number }[]; bills: { Id: number; DocNo?: string; DocDate?: string; Name?: string; Amount: number; Status?: string }[] }

const Bar: React.FC<{ share: number; cls: string; mark?: number | null; markLabel?: string }> = ({ share, cls, mark, markLabel }) => (
  <span className="relative block h-2 rounded-sm bg-muted" title={markLabel}>
    <span className={`block h-2 rounded-sm ${cls}`} style={{ width: `${Math.min(100, share)}%` }} />
    {mark !== null && mark !== undefined && <span className="absolute -top-1 h-4 w-0.5 bg-foreground" style={{ left: `${Math.min(99.5, mark)}%` }} />}
  </span>
);
const Panel: React.FC<{ title: string; note?: string; children: React.ReactNode }> = ({ title, note, children }) => (
  <section className="min-w-0 rounded-lg border border-border bg-card">
    <header className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-border px-4 py-3"><h2 className="text-sm font-semibold">{title}</h2>{note && <p className="text-xs text-muted-foreground">{note}</p>}</header>
    <div className="p-4">{children}</div>
  </section>
);
/** What the campaign is, on one line under its name. */
const Facts: React.FC<{ c: Campaign }> = ({ c }) => (
  <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-lg border border-border bg-card px-4 py-3 sm:grid-cols-3 xl:grid-cols-6">
    {([["Platform", c.PlatformName], ["Project", c.ProjectName], ["Unit type", c.UnitType], ["Dates", running(c)], ["Last lead", c.LastLeadAt ? ago(c.LastLeadAt) : "None yet"], ["Marketing manager", c.MarketingManagerName]] as const).map(([k, v]) => (
      <div key={k} className="min-w-0"><dt className="text-xs text-muted-foreground">{k}</dt><dd className={`text-sm break-words ${v ? "" : "text-muted-foreground"}`}>{v || "Not set"}</dd></div>
    ))}
  </dl>
);
/** How much of the planned days have gone, in percent. Nothing without both dates. */
const daysGone = (c: Campaign) => {
  if (!c.StartDate || !c.EndDate) return null;
  const [a, b] = [Date.parse(c.StartDate), Date.parse(c.EndDate)];
  return b > a ? Math.max(0, Math.min(100, ((Date.now() - a) / (b - a)) * 100)) : null;
};

/** The way from an empty page to leads and costs. Each step is ticked by what is really saved. */
const Steps: React.FC<{ c?: Campaign; onTab?: (t: string) => void; onNew?: () => void; sees: { ads: boolean; bill: boolean } }> = ({ c, onTab, onNew, sees }) => {
  const steps: { title: string; note: string; done: boolean; go?: React.ReactNode }[] = [
    { title: "Create the campaign", note: "Name and platform. Project, unit type and budget help later.", done: !!c, go: onNew && <button type="button" onClick={onNew} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-4 text-xs font-semibold btn-module text-white"><Plus size={14} /> New campaign</button> },
    { title: "Add its ad set", note: "Each ad set has its own lead address.", done: !!c?.TotalAdSets, go: sees.ads && <button type="button" onClick={() => onTab?.("sets")} className={leadBtn}>Open Ad Sets</button> },
    { title: `Paste the lead address into ${c?.PlatformName || "the ad platform"}`, note: "Ticked when the first lead arrives.", done: !!c?.Leads, go: sees.ads && <button type="button" onClick={() => onTab?.("sets")} className={leadBtn}>Get the address</button> },
    { title: "Choose the campaign on its Finance bill", note: "Then its cost per lead and per booking show here.", done: !!c && c.Spent > 0, go: sees.bill && <Link to="/finance/invoice" className={leadBtn}>Open Finance bills</Link> },
  ];
  const now = steps.findIndex((x) => !x.done);
  return (
    <ol className="divide-y divide-border">
      {steps.map((x, i) => (
        <li key={x.title} className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 sm:px-5 ${i === now ? "bg-primary/5" : ""}`}>
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${x.done ? "bg-primary text-primary-foreground" : i === now ? "border-2 border-primary text-primary" : "border border-border text-muted-foreground"}`}>{x.done ? <Check size={16} aria-label="Done" /> : i + 1}</span>
          <span className="min-w-0 flex-1 basis-48"><span className={`block text-sm font-semibold ${x.done || i === now ? "" : "text-muted-foreground"}`}>{x.title}</span><span className="block text-xs text-muted-foreground">{x.note}</span></span>
          {i === now && x.go}
        </li>
      ))}
    </ol>
  );
};
interface Unsold { ProjectId: number; ProjectName: string; UnitType: string; Unsold: number }
/** Unsold units nobody is advertising, each a campaign that can be started from here. */
const Unadvertised: React.FC<{ onPick?: (u: Unsold) => void }> = ({ onPick }) => {
  const [all, setAll] = useState(false);
  const { data = [] } = useQuery<Unsold[]>({ queryKey: ["sa-campaigns", "unadvertised"], queryFn: () => load(`${API}/unadvertised`, ""), staleTime: 60_000 });
  if (!data.length) return null;
  return (
    <section className="rounded-lg border border-border bg-card">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 px-4 pt-4 sm:px-5"><h2 className="text-sm font-semibold">Unsold units with no campaign</h2>{onPick && <p className="text-xs text-muted-foreground">Choose one to start its campaign</p>}</header>
      <div className="grid gap-2.5 p-4 sm:grid-cols-2 sm:px-5 lg:grid-cols-3 xl:grid-cols-4">
        {data.slice(0, all ? undefined : 8).map((u) => {
          const inner = <><span className="min-w-0"><span className="block truncate text-sm font-semibold" title={u.UnitType}>{u.UnitType}</span><span className="block truncate text-xs text-muted-foreground" title={u.ProjectName}>{u.ProjectName}</span></span><span className="text-right"><span className="block text-lg font-semibold leading-tight tabular-nums">{u.Unsold}</span><span className="block text-xs text-muted-foreground">unsold</span></span></>;
          const cls = "flex w-full items-center justify-between gap-3 rounded-lg border border-border px-3.5 py-3 text-left";
          return onPick ? <button key={`${u.ProjectId}-${u.UnitType}`} type="button" onClick={() => onPick(u)} className={`${cls} hover:border-primary hover:bg-primary/5`}>{inner}</button> : <div key={`${u.ProjectId}-${u.UnitType}`} className={cls}>{inner}</div>;
        })}
      </div>
      {data.length > 8 && <button type="button" onClick={() => setAll(!all)} className="mb-4 ml-4 text-xs text-primary hover:underline sm:ml-5">{all ? "Show fewer" : `Show all ${data.length}`}</button>}
    </section>
  );
};

type Average = { lead: number | null; booking: number | null; Reached: number | null; Visited: number | null; Booked: number | null };
const Overview: React.FC<{ c: Campaign; dates: string; when: string; average: Average; detail?: Detail; error: unknown }> = ({ c, dates, when, average, detail, error }) => {
  const p = c.Period;
  const steps = [["Leads", "Leads", ""], ["Reached", "Reached", "Reached"], ["Visited", "Visited", "Visited"], ["Booked", "Booked", "Booked"]] as const;
  const most = Math.max(1, ...(detail?.lost ?? []).map((r) => r.Leads));
  const gone = daysGone(c), used = pct(c.Spent, c.Budget);
  const pace = gone === null ? "" : gone >= 100 ? "Its days are over" : used > gone + 10 ? "Spending faster than planned" : used < gone - 10 ? "Spending slower than planned" : "On pace";
  const money: [string, React.ReactNode, string?][] = [
    ["Cost per lead", cost(each(p.Spent, p.Leads)), average.lead ? `All campaigns ${cost(average.lead)}` : ""],
    ["Cost per booking", cost(each(p.Spent, p.Booked)), average.booking ? `All campaigns ${cost(average.booking)}` : ""],
    ["Booking value", p.BookingValue > 0 ? rupees(p.BookingValue) : "—", ""],
    ["Received", p.Received > 0 ? rupees(p.Received) : "—", p.BookingValue > 0 ? `${pct(p.Received, p.BookingValue)}% of booking value` : ""],
  ];
  return (
    <div className="space-y-4">
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-4 py-3 ${c.Advice ? ADVICE[c.Advice].cls : "border-border bg-card text-muted-foreground"}`}>
        <p className="text-sm font-semibold">{c.Advice ? ADVICE[c.Advice].label : "No advice"}</p>
        <p className="text-sm text-foreground">{c.AdviceWhy ?? "This campaign is not running now."}</p>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-5">
        <div className="space-y-4 lg:col-span-3">
          <Panel title="Leads each week" note={`Last 12 weeks, ${plural(c.Weeks.reduce((n, x) => n + x, 0), "lead")}`}>
            <Spark tall values={c.Weeks} label="Leads each week, this week last" />
            <p className="mt-1.5 flex justify-between text-xs text-muted-foreground"><span>12 weeks ago</span><span>This week: <b className="text-foreground tabular-nums">{c.Weeks[c.Weeks.length - 1]}</b></span></p>
          </Panel>
          <Panel title="From lead to booking" note={when}>
            <ol className="space-y-3.5">
              {steps.map(([label, k, result]) => {
                const mark = k === "Leads" ? null : average[k];
                return (
                  <li key={k} className="grid grid-cols-[4.5rem_minmax(0,1fr)_3rem_3rem] items-center gap-3 text-sm">
                    <span className="text-muted-foreground">{label}</span>
                    <Bar share={pct(p[k], p.Leads)} cls="bg-primary" mark={mark} markLabel={mark === null ? undefined : `All campaigns: ${mark.toFixed(mark < 10 ? 1 : 0)}%`} />
                    <span className="text-right font-semibold tabular-nums"><Leads n={p[k]} c={c} result={result} dates={dates} /></span>
                    <span className="text-right text-xs tabular-nums text-muted-foreground">{p.Leads ? `${pct(p[k], p.Leads)}%` : "—"}</span>
                  </li>
                );
              })}
            </ol>
            {average.Reached !== null && <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><span className="h-3.5 w-0.5 bg-foreground" aria-hidden /> All campaigns together</p>}
            <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 border-t border-border pt-3 text-sm text-muted-foreground">
              <span><Leads n={p.Poor} c={c} result="Poor" dates={dates}><b className={p.Poor ? "text-red-600" : ""}>{p.Poor}</b> poor leads</Leads></span>
              <span><Leads n={p.Lost} c={c} result="Lost" dates={dates}><b className="text-foreground">{p.Lost}</b> lost in all</Leads></span>
              <span><Leads n={p.Cancelled} c={c} result="Cancelled" dates={dates}><b className="text-foreground">{p.Cancelled}</b> cancelled {p.Cancelled === 1 ? "booking" : "bookings"}</Leads></span>
            </p>
          </Panel>
          <Panel title="Why leads were lost" note={c.Lost ? `${c.Lost} of ${plural(c.Leads, "lead")}, all time` : undefined}>
            {error ? <p className="text-sm text-red-600">{(error as Error).message}</p> : !detail?.lost.length ? <p className="text-sm text-muted-foreground">{detail ? "No lost leads." : "Loading…"}</p> : (
              <ul className="space-y-3">
                {detail.lost.map((r) => (
                  <li key={r.Reason} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_3rem] items-center gap-3 text-sm">
                    <span className="break-words">{r.Reason}{r.Poor > 0 && <span className="ml-1.5 text-xs text-red-600">poor</span>}</span>
                    <Bar share={(r.Leads / most) * 100} cls={r.Poor ? "bg-red-500" : "bg-slate-400"} />
                    <span className="text-right font-semibold tabular-nums">{r.Leads}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
        <div className="space-y-4 lg:col-span-2">
          <Panel title="Money" note={when}>
            <p className="flex items-baseline justify-between gap-3"><span className="text-2xl font-semibold tabular-nums" title={formatINR(p.Spent)}>{rupees(p.Spent)}</span><span className="text-xs text-muted-foreground">spent</span></p>
            <div className="mt-3">
              {c.Budget > 0 ? <>
                <Bar share={used} cls={isOver(c) ? "bg-red-500" : "bg-primary"} mark={gone} markLabel={gone === null ? undefined : `${Math.round(gone)}% of its days gone`} />
                <p className={`mt-2 text-xs ${isOver(c) ? "text-red-600" : "text-muted-foreground"}`}>{isOver(c) ? `${rupees(c.Spent - c.Budget)} over the ${rupees(c.Budget)} budget` : `${used}% of the ${rupees(c.Budget)} budget used`}{gone !== null && `, ${Math.round(gone)}% of its days gone`}</p>
                {pace && !isOver(c) && <p className="mt-0.5 text-xs font-medium">{pace}</p>}
              </> : <p className="text-xs text-muted-foreground">No budget set</p>}
              {c.UndatedSpend && <p className="mt-1 text-xs text-amber-600">{NO_DATE}</p>}
            </div>
            <dl className="mt-3 divide-y divide-border border-t border-border">
              {money.map(([k, v, note]) => <div key={k} className="flex items-baseline justify-between gap-3 py-2 text-sm"><dt className="text-muted-foreground">{k}</dt><dd className="text-right"><span className="font-semibold tabular-nums">{v}</span>{note && <span className="block text-xs text-muted-foreground">{note}</span>}</dd></div>)}
            </dl>
          </Panel>
          <Panel title="Objective"><p className={`text-sm whitespace-pre-line break-words ${c.Objective ? "" : "text-muted-foreground"}`}>{c.Objective || "Not set"}</p></Panel>
        </div>
      </div>
    </div>
  );
};
const Bills: React.FC<{ c: Campaign; detail?: Detail }> = ({ c, detail }) => {
  const { canDoAction } = useAuth();
  const [sort, setSort] = useState("-date"); const [page, setPage] = useState(1);
  const sees = canDoAction("expense-booking", "view");
  const bills = detail?.bills ?? [];
  return (
    <section className="overflow-hidden rounded-lg border border-border bg-card">
      <RecordGrid rows={bills} id={(b) => b.Id} sort={sort} onSort={setSort} page={page} onPage={setPage}
        empty={!detail ? "Loading…" : c.Spent > 0 ? "No Finance bill names this campaign. The spend is what was typed on its ads." : "No Finance bill names this campaign yet. Choose it on the bill in Finance."}
        cols={[
          { key: "no", label: "Bill", total: plural(bills.length, "bill"), sort: (b) => b.DocNo ?? "", cell: (b) => (sees ? <Link to={`/finance/invoice?view=${b.Id}`} className="font-semibold text-primary hover:underline">{b.DocNo || "Bill"}</Link> : <span className="font-semibold">{b.DocNo || "Bill"}</span>) },
          { key: "party", label: "Party", sort: (b) => b.Name ?? "", cell: (b) => b.Name ?? "—" },
          { key: "date", label: "Bill date", sort: (b) => b.DocDate ?? null, cell: (b) => fmtDay(b.DocDate) },
          { key: "status", label: "Status", cell: (b) => (b.Status ? <StatusBadge status={b.Status} /> : "—") },
          { key: "amount", label: "Amount", num: true, sort: (b) => Number(b.Amount), total: formatINR(bills.reduce((n, b) => n + Number(b.Amount), 0)), cell: (b) => <b>{formatINR(b.Amount)}</b> },
        ]} />
    </section>
  );
};
const OneCampaign: React.FC<{ c: Campaign; from: string; to: string; when: string; dates: string; tab: string; onTab: (t: string) => void; period: React.ReactNode; average: Average }> = ({ c, from, to, when, dates, tab, onTab, period, average }) => {
  const { canDoAction } = useAuth();
  const { data, error } = useQuery<Detail>({ queryKey: ["sa-campaigns", "detail", c.Id], queryFn: () => load(`${API}/${c.Id}/detail`, "Couldn't load the campaign."), staleTime: 60_000 });
  const ads = canDoAction("sa-ads", "view");
  const tabs = [{ key: "", label: "Overview" }, ...(ads ? [{ key: "sets", label: `Ad Sets (${c.TotalAdSets})` }, { key: "ads", label: `Ads (${c.TotalAds})` }] : []), { key: "bills", label: `Finance Bills${data ? ` (${data.bills.length})` : ""}` }];
  const shown = tabs.some((t) => t.key === tab) ? tab : "";
  return (
    <div className="space-y-4">
      <Facts c={c} />
      <div className="flex flex-wrap-reverse items-end justify-between gap-x-4 gap-y-2 border-b border-border"><SaTabs line tabs={tabs} active={shown} onChange={onTab} />{shown !== "bills" && <div className="pb-2">{period}</div>}</div>
      {shown === "ads" ? <AdsPanel campaignId={String(c.Id)} from={from} to={to} /> : shown === "sets" ? <AdSetsPanel campaignId={String(c.Id)} from={from} to={to} /> : shown === "bills" ? <Bills c={c} detail={data} /> : !c.Leads && (!c.TotalAdSets || !c.Spent) ? <section className="overflow-hidden rounded-lg border border-border bg-card"><header className="border-b border-border px-4 py-3.5 sm:px-5"><h2 className="text-base font-semibold">Get this campaign working</h2></header><Steps c={c} onTab={onTab} sees={{ ads, bill: canDoAction("expense-booking", "view") }} /></section> : <Overview c={c} dates={dates} when={when} average={average} detail={data} error={error} />}
    </div>
  );
};

// ─── Board and timeline ──────────────────────────────────────────────────────

interface ViewProps { rows: Campaign[]; groups: GridGroup[]; groupOf: (c: Campaign) => string; onOpen: (c: Campaign) => void; menu: (c: Campaign) => React.ReactNode }
const Board: React.FC<ViewProps> = ({ rows, groups, groupOf, onOpen, menu }) => {
  const [more, setMore] = useState<Record<string, number>>({});
  return (
    <div className="flex snap-x scroll-px-3 gap-3 overflow-x-auto bg-muted/30 p-3 thin-scroll">
      {grouped(rows, groups, groupOf).map(({ g, rows: list }) => (
        <section key={g.key} className="w-[17rem] shrink-0 snap-start">
          <header className="mb-2 px-1"><h3 className="flex items-center gap-2 text-sm font-semibold">{g.tone && <span className={`h-2.5 w-2.5 rounded-full ${g.tone}`} aria-hidden />}{g.label}<span className="ml-auto font-normal tabular-nums text-muted-foreground">{list.length}</span></h3><p className="min-h-4 text-xs text-muted-foreground">{g.note}</p></header>
          <ul className="space-y-2">
            {list.slice(0, more[g.key] ?? 20).map((c) => (
              <li key={c.Id} onClick={() => onOpen(c)} className="cursor-pointer rounded-lg border border-border bg-card p-3 hover:border-primary">
                <div className="flex items-start justify-between gap-1"><RecordName name={c.Name} sub={about(c)} onOpen={() => onOpen(c)} /><span className="-mr-1.5 -mt-1.5" onClick={(e) => e.stopPropagation()}>{menu(c)}</span></div>
                {c.AdviceWhy && <p className="mt-2 text-xs">{c.AdviceWhy}</p>}
                <div className="mt-3"><Spark values={c.Weeks} label="Leads each week" /></div>
                <dl className="mt-2.5 grid grid-cols-3 gap-2 border-t border-border pt-2 text-sm">
                  {([["Spent", <span key="s" className={isOver(c) ? "text-red-600" : ""}>{rupees(c.Period.Spent)}</span>], ["Leads", c.Period.Leads], ["Booked", c.Period.Booked]] as const).map(([k, v]) => <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>)}
                </dl>
              </li>
            ))}
          </ul>
          {list.length > (more[g.key] ?? 20) && <button type="button" onClick={() => setMore({ ...more, [g.key]: (more[g.key] ?? 20) + 20 })} className="mt-2 w-full text-xs text-primary hover:underline">Show more</button>}
        </section>
      ))}
    </div>
  );
};
const MONTH = 30.4 * 86400000;
const Timeline: React.FC<ViewProps> = ({ rows, groups, groupOf, onOpen }) => {
  const now = Date.now();
  const span = (c: Campaign): [number, number] | null => (c.StartDate ? [Date.parse(c.StartDate), c.EndDate ? Date.parse(c.EndDate) + 86400000 : Math.max(now, Date.parse(c.StartDate)) + MONTH] : null);
  const spans = rows.map(span).filter((x): x is [number, number] => !!x);
  // Up to a year back and half a year ahead, so one old campaign can't squeeze the rest.
  const from = new Date(Math.max(now - 12 * MONTH, Math.min(now - MONTH, ...spans.map((x) => x[0])))), until = new Date(Math.min(now + 6 * MONTH, Math.max(now + MONTH, ...spans.map((x) => x[1]))));
  const start = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1), end = Date.UTC(until.getUTCFullYear(), until.getUTCMonth() + 1, 1);
  const at = (t: number) => Math.max(0, Math.min(100, ((t - start) / (end - start)) * 100));
  const months: number[] = [];
  for (let d = new Date(start); d.getTime() < end; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) months.push(d.getTime());
  const row = "grid grid-cols-[14rem_minmax(0,1fr)]", left = "sticky left-0 z-[2] min-w-0 border-r border-border bg-card px-4";
  return (
    <div className="overflow-x-auto thin-scroll"><div style={{ minWidth: `${14 + months.length * 5}rem` }}>
      <div className={`${row} border-b border-border text-xs text-muted-foreground`}><span className={`${left} py-2.5`}>Campaign</span><span className="relative h-9">{months.map((m) => <span key={m} className="absolute top-2.5 whitespace-nowrap border-l border-border pl-1.5" style={{ left: `${at(m)}%` }}>{new Date(m).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" })}</span>)}</span></div>
      {grouped(rows, groups, groupOf).map(({ g, rows: list }) => (
        <React.Fragment key={g.key}>
          <p className="sticky left-0 flex items-center gap-2 border-b border-border bg-muted/40 px-4 py-2 text-sm font-semibold">{g.tone && <span className={`h-2.5 w-2.5 rounded-full ${g.tone}`} aria-hidden />}{g.label}<span className="font-normal tabular-nums text-muted-foreground">{list.length}</span></p>
          {list.map((c) => {
            const x = span(c), seen = !!x && x[1] > start && x[0] < end;
            return (
              <div key={c.Id} onClick={() => onOpen(c)} className={`${row} cursor-pointer border-b border-border hover:bg-muted/40`}>
                <span className={`${left} py-2.5`}><RecordName name={c.Name} sub={about(c)} onOpen={() => onOpen(c)} /></span>
                <span className="relative block min-h-14">
                  {months.map((m) => <span key={m} className="absolute inset-y-0 border-l border-border/60" style={{ left: `${at(m)}%` }} aria-hidden />)}
                  <span className="absolute inset-y-0 z-[1] w-px bg-red-500" style={{ left: `${at(now)}%` }} title="Today" />
                  {seen ? (
                    <span className={`absolute top-1/2 h-7 -translate-y-1/2 overflow-hidden rounded border border-primary/50 bg-primary/15 ${c.EndDate ? "" : "border-r-0 rounded-r-none"}`} style={{ left: `${at(x[0])}%`, width: `${Math.max(1, at(x[1]) - at(x[0]))}%` }} title={`${running(c)}. ${c.Budget > 0 ? `${pct(c.Spent, c.Budget)}% of budget used` : "No budget set"}`}>
                      <span className={`block h-full ${isOver(c) ? "bg-red-500/40" : "bg-primary/40"}`} style={{ width: `${c.Budget > 0 ? Math.min(100, pct(c.Spent, c.Budget)) : 0}%` }} />
                      <span className="absolute inset-0 truncate px-2 text-xs leading-7">{plural(c.Period.Leads, "lead")}, {plural(c.Period.Booked, "booking")}</span>
                    </span>
                  ) : <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">{x ? running(c) : "No start date"}</span>}
                </span>
              </div>
            );
          })}
        </React.Fragment>
      ))}
      <p className="px-4 py-2.5 text-xs text-muted-foreground">The dark part of a bar is the budget used. The red line is today.</p>
    </div></div>
  );
};

// ─── The page ────────────────────────────────────────────────────────────────

const FIGURES: [key: string, label: string, test: (c: Campaign) => boolean][] = [
  ["Active", "Running", isRunning], ...["Paused", "Completed", "Cancelled"].map((s): [string, string, (c: Campaign) => boolean] => [s, s, (c) => c.Status === s]),
  ["over", "Over budget", isOver], ["none", "Running, no leads yet", (c) => isRunning(c) && !c.Leads],
];
const SaCampaignMaster: React.FC = () => {
  const rights = usePageRights("sa-campaigns");
  const { canDoAction } = useAuth();
  const qc = useQueryClient();
  const { get, change, typed, setTyped } = useAddressFilters();
  const [form, setForm] = useState<{ campaign?: Campaign; start?: Start } | null>(null);
  const [picked, setPicked] = useState<Set<React.Key>>(new Set());
  const [removing, setRemoving] = useState<Campaign | null>(null);
  const [busy, setBusy] = useState(false);

  const custom = get("period") === "dates";
  const period = PERIODS.find((p) => p.key === get("period")) ?? PERIODS[0];
  const { from, to } = custom ? { from: get("from"), to: get("to") } : period.dates();
  const dates = `${from ? `&from=${from}` : ""}${to ? `&to=${to}` : ""}`;
  const { data, error } = useQuery<Campaign[]>({
    queryKey: ["sa-campaigns", from, to], queryFn: () => load(`${API}?${dates.slice(1)}`, "Couldn't load the campaigns."), staleTime: 60_000, placeholderData: keepPreviousData,
  });
  const all = useMemo(() => data ?? [], [data]);
  const open = get("open") ? all.find((c) => String(c.Id) === get("open")) : undefined;
  const tab = get("tab");
  const seesAds = canDoAction("sa-ads", "view");

  const uniq = (k: "PlatformId" | "ProjectId", name: "PlatformName" | "ProjectName") => [...new Map(all.filter((c) => c[k]).map((c) => [String(c[k]), c[name] ?? "—"] as const))];
  const needle = get("q").toLowerCase();
  const base = all.filter((c) => (!get("platformId") || String(c.PlatformId) === get("platformId")) && (!get("project") || String(c.ProjectId) === get("project"))
    && (!needle || `${c.Name} ${c.CampaignCode} ${about(c)}`.toLowerCase().includes(needle)));
  const figured = base.filter(FIGURES.find(([k]) => k === get("figure"))?.[2] ?? (() => true));
  const list = figured.filter((c) => !get("advice") || c.Advice === get("advice"));
  const sum = (rows: Campaign[], k: keyof Results) => rows.reduce((n, c) => n + Number(c.Period[k] ?? 0), 0);
  const total = (k: keyof Results) => sum(list, k);
  const [spent, leads, visited, booked, received, value] = [total("Spent"), total("Leads"), total("Visited"), total("Booked"), total("Received"), total("BookingValue")];
  const average = { lead: each(sum(all, "Spent"), sum(all, "Leads")), booking: each(sum(all, "Spent"), sum(all, "Booked")),
    ...Object.fromEntries((["Reached", "Visited", "Booked"] as const).map((k) => [k, all.length > 1 && sum(all, "Leads") ? (sum(all, k) / sum(all, "Leads")) * 100 : null])) } as Average;
  // Rows under headings: by what they need, unless another heading is chosen.
  const GROUPS: Record<string, [label: string, of: (c: Campaign) => string]> = {
    needs: ["What it needs", (c) => c.Advice ?? "none"], platform: ["Platform", (c) => c.PlatformName ?? ""], project: ["Project", (c) => c.ProjectName ?? ""], status: ["Status", (c) => c.Status],
  };
  const flat = get("group") === "none";
  const by = GROUPS[get("group")] ? get("group") : "needs";
  const groupOf = GROUPS[by][1];
  const note = (rows: Campaign[]) => `${rupees(sum(rows, "Spent"))} spent, ${plural(sum(rows, "Booked"), "booking")}`;
  const groups: GridGroup[] = (by === "needs" ? ["review", "audience", "more", "promising", "early", "none"] : [...new Set(list.map(groupOf))].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))).map((key) => ({
    key, note: note(list.filter((c) => groupOf(c) === key)),
    label: by === "needs" ? ADVICE[key as AdviceKey]?.label ?? "Not running" : key || `No ${by}`, tone: by === "needs" ? ADVICE[key as AdviceKey]?.tone ?? "bg-slate-300" : undefined,
  }));
  // Money in campaigns that need fixing or stopping.
  const stuck = list.filter((c) => c.Advice === "review" || c.Advice === "audience");
  const anyFilter = ["q", "platformId", "project", "figure", "advice"].some((k) => get(k));
  const clear = () => { setTyped(""); change({ q: "", platformId: "", project: "", figure: "", advice: "" }); };
  const when = custom ? (from || to ? `${from ? fmtDay(from) : "The start"} to ${to ? fmtDay(to) : "today"}` : "All time") : period.label;

  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await work(); toast.success(done); await refreshSa(qc); return true; }
    catch (e) { toast.error(translateError((e as Error).message)); return false; }
    finally { setBusy(false); }
  };
  const actions = (c: Campaign): (RowAction | false)[] => [
    rights.canEdit && { label: "Edit", icon: Pencil, onClick: () => setForm({ campaign: c }) },
    rights.canEdit && ["Active", "Paused"].includes(c.Status) && {
      label: isRunning(c) ? "Pause" : "Resume", icon: isRunning(c) ? Pause : Play, title: isRunning(c) ? "Marks it paused here. Pause it on the platform too." : "Marks it running here",
      onClick: () => void act(() => send(`${API}/${c.Id}/status`, "PUT", { Status: isRunning(c) ? "Paused" : "Active" }, "Couldn't change the campaign."), isRunning(c) ? "Campaign paused here" : "Campaign running"),
    },
    rights.canDelete && { label: "Delete", icon: Trash2, danger: true, onClick: () => setRemoving(c) },
  ];
  const periodBar = (
    <div className="flex flex-wrap items-center gap-2">
      <CalendarDays size={14} className="text-muted-foreground" aria-hidden />
      <select value={custom ? "dates" : period.key} aria-label="Dates" className="h-9 rounded-md border border-border bg-background px-2 text-xs font-medium"
        onChange={(e) => change(e.target.value === "dates" ? { period: "dates", from: from || monthStart(), to: to || isoDay() } : { period: e.target.value, from: "", to: "" })}>
        {PERIODS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}<option value="dates">Choose dates</option>
      </select>
      {custom && <>
        <DateInput aria-label="From" value={from} onChange={(e) => change({ from: e.target.value })} className={`${inputCls} w-36`} />
        <DateInput aria-label="To" value={to} onChange={(e) => change({ to: e.target.value })} className={`${inputCls} w-36`} />
      </>}
    </div>
  );
  const shell = (title: React.ReactNode, subtitle: string, action: React.ReactNode, body: React.ReactNode, crumbs = ["Sales Automation", "Campaigns"]) => (
    <SalesAutoShell breadcrumbs={crumbs} title={title} subtitle={subtitle} action={action}>
      {form && <FormDialog title={form.campaign ? "Edit campaign" : "New campaign"} onClose={() => setForm(null)}><CampaignForm campaign={form.campaign} start={form.start} onClose={() => setForm(null)} onAdded={(id) => change({ open: String(id), tab: "" }, false)} /></FormDialog>}
      {body}
      <DeleteDialog name={removing?.Name} busy={busy} onClose={() => setRemoving(null)} note="It leaves this list. Its leads and Finance bills stay. A campaign that still has ads can't be deleted."
        onDelete={async () => { if (await act(() => send(`${API}/${removing!.Id}`, "DELETE", undefined, "Couldn't delete the campaign."), "Campaign deleted")) change({ open: "", tab: "" }); setRemoving(null); }} />
    </SalesAutoShell>
  );

  if (error && !data) return shell("Campaigns", "", null, <p className="text-sm text-red-600">{(error as Error).message}</p>);
  if (!data) return shell("Campaigns", "", null, <p className="text-sm text-muted-foreground">Loading campaigns…</p>);

  if (get("open")) {
    const inOrder = flat ? list : grouped(list, groups, groupOf).flatMap((x) => x.rows); // as the list shows them
    const here = inOrder.findIndex((c) => c.Id === open?.Id);
    const back = <button type="button" onClick={() => change({ open: "", tab: "" })} className={leadBtn}><ArrowLeft size={13} /> All campaigns</button>;
    if (!open) return shell("Campaign", "", back, <p className="text-sm text-muted-foreground">This campaign was deleted or doesn't exist.</p>);
    return shell(<span className="flex flex-wrap items-center gap-2.5">{open.Name}<StatusBadge status={open.Status} /></span>, open.CampaignCode, (
      <div className="flex flex-wrap gap-2">
        {back}
        {here >= 0 && list.length > 1 && <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <button type="button" aria-label="Previous campaign" disabled={!here} onClick={() => change({ open: String(inOrder[here - 1].Id) })} className={leadBtn}><ChevronLeft size={14} /></button><span className="tabular-nums">{here + 1} of {list.length}</span>
          <button type="button" aria-label="Next campaign" disabled={here === list.length - 1} onClick={() => change({ open: String(inOrder[here + 1].Id) })} className={leadBtn}><ChevronRight size={14} /></button></span>}
        {canDoAction("sa-leads", "view") && open.Leads > 0 && <Link to={`/sales-automation/leads?campaign=${open.Id}${dates}`} className={leadBtn}><Users size={13} /> Leads</Link>}
        {actions(open).map((a) => a && <button key={a.label} type="button" disabled={busy} title={a.title} onClick={a.onClick} className={`${leadBtn} ${a.danger ? "text-red-600" : ""}`}><a.icon size={13} /> {a.label}</button>)}
      </div>
    ), <OneCampaign c={open} from={from} to={to} when={when} dates={dates} tab={tab} onTab={(t) => change({ tab: t })} period={periodBar} average={average} />, ["Sales Automation", "Campaigns", open.Name]);
  }

  const toRow = (c: Campaign) => ({ ...c, ...c.Period, PerLead: each(c.Period.Spent, c.Period.Leads) ?? "", PerBooking: each(c.Period.Spent, c.Period.Booked) ?? "", Needs: c.Advice ? ADVICE[c.Advice].label : "" });
  const openIt = (c: Campaign) => change({ open: String(c.Id), tab: "" }, false);
  const cols: GridCol<Campaign>[] = [
    { key: "name", label: "Campaign", sort: (c) => c.Name, total: plural(list.length, "campaign"), cell: (c) => <RecordName name={c.Name} sub={about(c)} onOpen={() => openIt(c)} /> },
    { key: "needs", label: "What it needs", width: "9rem", sort: (c) => (c.Advice ? Object.keys(ADVICE).indexOf(c.Advice) : null), cell: (c) => <span className="block min-w-0" title={c.AdviceWhy ?? undefined}>{(flat || by !== "needs" || !c.Advice) && <AdviceTag c={c} />}{c.AdviceWhy && <span className="mt-0.5 line-clamp-3 text-xs leading-tight">{c.AdviceWhy}</span>}</span> },
    { key: "weeks", label: "12 weeks", width: "5.5rem", cell: (c) => <Spark values={c.Weeks} label="Leads each week" /> },
    { key: "spent", label: "Spent", num: true, width: "6.25rem", sort: (c) => c.Period.Spent, total: rupees(spent), cell: (c) => (
      <Fig sub={c.UndatedSpend ? <span title={NO_DATE}>No dates</span> : c.Budget > 0 ? `${pct(c.Spent, c.Budget)}% of ${rupees(c.Budget)}` : "No budget"}><span className={isOver(c) ? "font-semibold text-red-600" : ""} title={formatINR(c.Period.Spent)}>{rupees(c.Period.Spent)}</span></Fig>) },
    { key: "leads", label: "Leads", num: true, width: "5.25rem", sort: (c) => c.Period.Leads, total: <Fig sub={`${cost(each(spent, leads))} each`}>{leads}</Fig>, cell: (c) => <Fig sub={each(c.Period.Spent, c.Period.Leads) && `${cost(each(c.Period.Spent, c.Period.Leads))} each`}><b><Leads n={c.Period.Leads} c={c} dates={dates} /></b></Fig> },
    { key: "poor", label: "Poor", num: true, width: "3.25rem", sort: (c) => c.Period.Poor, total: total("Poor"), cell: (c) => <Leads n={c.Period.Poor} c={c} result="Poor" dates={dates}><span className={c.Period.Poor ? "text-red-600" : ""}>{c.Period.Poor}</span></Leads> },
    { key: "visited", label: "Visited", num: true, width: "5.5rem", sort: (c) => c.Period.Visited, total: visited, cell: (c) => <Fig sub={<Leads n={c.Period.Reached} c={c} result="Reached" dates={dates}>{c.Period.Reached} reached</Leads>}><Leads n={c.Period.Visited} c={c} result="Visited" dates={dates} /></Fig> },
    { key: "booked", label: "Booked", num: true, width: "5.75rem", sort: (c) => c.Period.Booked, total: <Fig sub={booked > 0 && `${cost(each(spent, booked))} each`}>{booked}</Fig>, cell: (c) => (
      <Fig sub={(each(c.Period.Spent, c.Period.Booked) || c.Period.Cancelled > 0) && <>{each(c.Period.Spent, c.Period.Booked) && <span className="block">{cost(each(c.Period.Spent, c.Period.Booked))} each</span>}{c.Period.Cancelled > 0 && <Leads n={c.Period.Cancelled} c={c} result="Cancelled" dates={dates}>{c.Period.Cancelled} cancelled</Leads>}</>}><b><Leads n={c.Period.Booked} c={c} result="Booked" dates={dates} /></b></Fig>) },
    { key: "received", label: "Received", num: true, width: "4.75rem", sort: (c) => c.Period.Received, total: rupees(received), cell: (c) => (c.Period.Received > 0 ? rupees(c.Period.Received) : <span className="text-muted-foreground">—</span>) },
    { key: "perLead", label: "", sortOnly: true, sort: (c) => each(c.Period.Spent, c.Period.Leads), cell: () => null },
    { key: "perBooking", label: "", sortOnly: true, sort: (c) => each(c.Period.Spent, c.Period.Booked), cell: () => null },
  ];
  const VIEWS = [["", "List", List], ["board", "Board", Columns3], ["timeline", "Timeline", ChartGantt]] as const;
  const view = ["board", "timeline"].includes(get("view")) ? get("view") : "";
  const rowMenu = (c: Campaign) => <RowMenu name={c.Name} actions={actions(c)} />;
  const startFor = (u: Unsold) => setForm({ start: { projectId: String(u.ProjectId), unitType: u.UnitType, name: `${u.ProjectName} – ${u.UnitType}` } });
  const chosen = view ? [] : list.filter((c) => picked.has(c.Id));
  const setAll = async (Status: "Active" | "Paused") => {
    const rows = chosen.filter((c) => c.Status === (Status === "Paused" ? "Active" : "Paused"));
    if (await act(async () => { for (const c of rows) await send(`${API}/${c.Id}/status`, "PUT", { Status }, `Couldn't change ${c.Name}.`); }, `${plural(rows.length, "campaign")} ${Status === "Paused" ? "paused here" : "running"}`)) setPicked(new Set());
  };
  const part = seesAds && (tab === "sets" || tab === "ads") ? tab : "";
  return shell("Campaigns", "Which money is working?", part === "" && all.length > 0 && (
    <div className="flex flex-wrap gap-2">
      <ExportMenu data={list.map(toRow)} columns={exportColumns} title="Campaigns" filename="campaigns" subtitle={when} disabled={!list.length} />
      {rights.canCreate && <button type="button" onClick={() => setForm({})} className="inline-flex items-center gap-1.5 min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white"><Plus size={14} /> New campaign</button>}
    </div>
  ), (
    <div className="space-y-4">
      <div className="flex flex-wrap-reverse items-end justify-between gap-x-4 gap-y-2 border-b border-border">
        <SaTabs line tabs={[{ key: "", label: "Campaigns" }, ...(seesAds ? [{ key: "sets", label: "Ad Sets" }, { key: "ads", label: "Ads" }] : [])]} active={part} onChange={(t) => change({ tab: t, sort: "" })} />
        {all.length > 0 && <div className="flex flex-wrap items-center gap-3 pb-2">
          {part === "" && <div role="group" aria-label="View" className="flex rounded-md border border-border">
                {VIEWS.map(([k, text, Icon]) => <button key={k} type="button" aria-pressed={view === k} onClick={() => change({ view: k })} className={`inline-flex h-9 items-center gap-1.5 border-l border-border px-3 text-xs first:border-l-0 ${view === k ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:text-foreground"}`}><Icon size={14} /> {text}</button>)}
              </div>}
          {periodBar}
        </div>}
      </div>
      {part === "ads" ? <AdsPanel platformId={get("platformId")} platforms={uniq("PlatformId", "PlatformName")} onPlatform={(v) => change({ platformId: v })} from={from} to={to} /> : part === "sets" ? <AdSetsPanel from={from} to={to} /> : !all.length ? <>
        <section className="overflow-hidden rounded-lg border border-border bg-card">
          <header className="border-b border-border px-4 py-4 sm:px-5"><h2 className="text-lg font-semibold">Start your first campaign</h2><p className="text-sm text-muted-foreground">Four steps, then its leads and costs arrive here on their own.</p></header>
          <Steps onNew={rights.canCreate ? () => setForm({}) : undefined} sees={{ ads: seesAds, bill: false }} />
        </section>
        <Unadvertised onPick={rights.canCreate ? startFor : undefined} />
      </> : <>
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3 rounded-lg border border-slate-700 bg-slate-900 px-5 py-4 text-white">
          <div className="min-w-0 flex-1 basis-64">
            <p className="text-lg font-semibold leading-snug">{sum(stuck, "Spent") > 0 ? `${rupees(sum(stuck, "Spent"))} of ${rupees(spent)} is in campaigns to fix or stop` : stuck.length ? `${plural(stuck.length, "campaign")} to fix or stop` : "No campaign needs fixing"}</p>
            <p className="text-sm text-slate-300">{when}, {plural(list.length, "campaign")}{list.filter(isOver).length > 0 && `, ${list.filter(isOver).length} over budget`}</p>
          </div>
          <dl className="grid w-full grid-cols-2 gap-x-7 gap-y-3 sm:flex sm:w-auto">
            {([["Leads", leads.toLocaleString("en-IN"), each(spent, leads) && `${cost(each(spent, leads))} each`], ["Visited", visited, leads > 0 && `${pct(visited, leads)}% of leads`], ["Booked", booked, each(spent, booked) && `${cost(each(spent, booked))} each`], ["Received", rupees(received), value > 0 && `of ${rupees(value)}`]] as const).map(([k, v, sub]) => (
              <div key={k}><dt className="text-xs text-slate-300">{k}</dt><dd className="text-xl font-semibold leading-tight tabular-nums">{v}</dd><dd className="min-h-4 text-xs text-slate-400">{sub}</dd></div>
            ))}
          </dl>
        </div>
        <section className="overflow-hidden rounded-lg border border-border bg-card">
          {chosen.length ? (
            <div className="flex min-h-[3.4rem] flex-wrap items-center gap-2 border-b border-border bg-primary/10 px-4 py-2">
              <p className="mr-2 text-sm font-semibold">{chosen.length} selected</p>
              {rights.canEdit && chosen.some(isRunning) && <button type="button" disabled={busy} className={leadBtn} title="Marks them paused here. Pause them on the platform too." onClick={() => setAll("Paused")}><Pause size={13} /> Pause</button>}
              {rights.canEdit && chosen.some((c) => c.Status === "Paused") && <button type="button" disabled={busy} className={leadBtn} onClick={() => setAll("Active")}><Play size={13} /> Resume</button>}
              <ExportMenu data={chosen.map(toRow)} columns={exportColumns} title="Campaigns" filename="campaigns" subtitle={when} />
              <button type="button" onClick={() => setPicked(new Set())} className="ml-auto inline-flex h-9 items-center gap-1 px-2 text-xs text-primary hover:underline"><X size={13} /> Clear selection</button>
            </div>
          ) : (
            <GridBar search={typed} onSearch={setTyped} placeholder="Search campaigns">
              <GridSelect label="Any status" value={get("figure")} onChange={(v) => change({ figure: v })} options={FIGURES.map(([k, text, test]) => [k, `${text} (${base.filter(test).length})`] as const)} />
              <GridSelect label="Any platform" value={get("platformId")} onChange={(v) => change({ platformId: v })} options={uniq("PlatformId", "PlatformName")} />
              <GridSelect label="Any project" value={get("project")} onChange={(v) => change({ project: v })} options={uniq("ProjectId", "ProjectName")} />
              <GridSelect label="Group by need" value={by === "needs" && !flat ? "" : get("group")} onChange={(v) => change({ group: v })} options={[...Object.entries(GROUPS).filter(([k]) => k !== "needs").map(([k, [text]]) => [k, `Group by ${text.toLowerCase()}`] as const), ...(view ? [] : [["none", "No groups"] as const])]} />
              {!view && <GridSelect label="Newest first" value={["perLead", "perBooking"].includes(get("sort")) ? get("sort") : ""} onChange={(v) => change({ sort: v })} options={[["perLead", "Lowest cost per lead"], ["perBooking", "Lowest cost per booking"]]} />}
              {anyFilter && <button type="button" onClick={clear} className="inline-flex h-9 items-center gap-1 px-2 text-xs text-primary hover:underline"><X size={13} /> Clear</button>}
            </GridBar>
          )}
          {!list.length ? <p className="px-4 py-12 text-center text-sm text-muted-foreground">No campaigns match these filters.</p>
            : view === "board" ? <Board rows={list} groups={groups} groupOf={groupOf} onOpen={openIt} menu={rowMenu} />
              : view === "timeline" ? <Timeline rows={list} groups={groups} groupOf={groupOf} onOpen={openIt} menu={rowMenu} />
                : <RecordGrid rows={list} cols={cols} id={(c) => c.Id} sort={get("sort")} onSort={(v) => change({ sort: v })} page={Number(get("page")) || 1} onPage={(n) => change({ page: n > 1 ? String(n) : "" })} onOpen={openIt} menu={rowMenu} empty=""
                  groups={flat ? undefined : groups} groupOf={groupOf} picked={picked} onPick={setPicked} minWidth="59rem" />}
        </section>
        <Unadvertised onPick={rights.canCreate ? startFor : undefined} />
      </>}
    </div>
  ));
};

export default SaCampaignMaster;
