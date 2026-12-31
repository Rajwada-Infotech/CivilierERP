import React from "react";
import { Link } from "react-router-dom";
import { fmtIstIso } from "@/lib/istTime";
import { formatCompactINR, formatINR } from "@/utils/formatCurrency";
import { ArrowDown, ArrowUp, CalendarDays, ChevronLeft, ChevronRight, MoreVertical, Search } from "lucide-react";
import { DateInput } from "@/components/ui/date-input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { getStatusClasses, getStatusLabel, StatusBadge } from "@/components/StatusBadge";
import type { RecordWithId } from "@/components/MasterPage";
import { LEAD_CLOSED_STATUSES, LEAD_STAGES, stageLabel } from "@/components/sa/leadStages";

// Shared cell/value renderers for Sales Automation masters (Ads, Campaigns,
// ...) so every SA list formats money, ROI and status the same way.

export const fmtPct = (n: number) => `${n.toFixed(1)}%`;

/** ₹ amount, or a dash when there is nothing to show. */
export const moneyText = (v: unknown) => (Number(v) > 0 ? formatINR(v) : "—");

export const MoneyCell = (v: unknown) => <span className="tabular-nums">{moneyText(v)}</span>;

/** For MasterPage viewConfig `render`. */
export const MoneyView = (v: unknown) => <p className="text-sm tabular-nums">{moneyText(v)}</p>;

export const PctView = (v: unknown) => <p className="text-sm tabular-nums">{fmtPct(Number(v ?? 0))}</p>;

export const CountCell = (v: unknown) => <span className="font-semibold tabular-nums">{Number(v ?? 0)}</span>;

export const RoiCell = (v: unknown) => {
  const n = Number(v ?? 0);
  return (
    <span className={`font-semibold tabular-nums ${n > 0 ? "text-emerald-600" : n < 0 ? "text-red-500" : "text-muted-foreground"}`}>
      {n ? fmtPct(n) : "—"}
    </span>
  );
};

/** Status badge, with "Inactive" beside it when the record is switched off. */
export const StatusCell = (v: unknown, row?: RecordWithId) => (
  <span className="inline-flex items-center gap-1.5">
    <StatusBadge status={String(v || "Active")} />
    {row?.isActive === false && <span className="text-[0.6875rem] text-muted-foreground">Inactive</span>}
  </span>
);

/** A lead's stage as its LEAD_STAGES label and colour (e.g. "Visit Scheduled"). */
export const StageCell = (v: unknown) => {
  const s = LEAD_STAGES.find((x) => x.key === v);
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap">
      <span className="w-2 h-2 rounded-full shrink-0" style={{ background: s?.hex ?? "#94a3b8" }} />
      {stageLabel(v)}
    </span>
  );
};

export const CodeCell =(v: unknown) => <span className="font-mono text-xs text-muted-foreground">{String(v || "—")}</span>;

const DAY = 24 * 60 * 60 * 1000;
const startOfToday = () => new Date(new Date().toDateString()).getTime();
/** Whole days from today to the reminder (negative = overdue), or null. */
export const dueIn = (d: unknown) => (d ? Math.round((new Date(String(d).slice(0, 10)).setHours(0, 0, 0, 0) - startOfToday()) / DAY) : null);
export const fmtDay = (d: unknown) =>
  d ? new Date(String(d)).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
/** When a reminder, visit or task falls: "3 days overdue", "Due today", "Due 04 Jan 2027". */
export const dueText = (d: unknown) => {
  const days = dueIn(d);
  if (days === null) return "No date set";
  if (days < 0) return `${-days} day${days === -1 ? "" : "s"} overdue`;
  return days === 0 ? "Due today" : days === 1 ? "Due tomorrow" : `Due ${fmtDay(String(d).slice(0, 10))}`;
};

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Whole days since a saved moment, by India's days (0 = today). */
export const daysAgo = (at: unknown) => Math.max(0, -(dueIn(at && fmtIstIso(String(at))) ?? 0));
/** The same in words: "today", "yesterday", "5 days ago". */
export const ago = (at: unknown) => { const n = daysAgo(at); return n === 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`; };
export const rupees = (v: unknown) => `₹${formatCompactINR(Number(v))}`;
/** A lead's budget: "₹60 L – ₹75 L", one figure when both ends are the same, or nothing. */
export const budgetText = (l: Record<string, unknown>) => [...new Set([l.BudgetMin, l.BudgetMax].filter((v) => Number(v) > 0).map(rupees))].join(" – ");
/** What was said on a call. Its summary starts with the outcome, which is dropped when there is more to read. */
export const saidWords = (summary?: string, outcome?: string) => (outcome && summary?.startsWith(`${outcome} — `) ? summary.slice(outcome.length + 3) : summary);

/** "3Months" as "3 Months". */
export const spaced = (v: string) => getStatusLabel(v).replace(/([a-z\d])([A-Z])/g, "$1 $2");

/** When to call a lead of GET /api/sa/leads/list, and the last thing the customer said or when the lead came. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const nextCall = (l: Record<string, any>) => {
  const days = dueIn(l.NextFollowupDate);
  const note = l.SaidAt ? saidWords(l.Said, l.SaidOutcome) || l.SaidOutcome || `Last call ${ago(l.SaidAt)}` : `Came ${ago(l.CreatedAt)}`;
  if (LEAD_CLOSED_STATUSES.includes(l.Status)) return { text: "", tone: "", note };
  if (days !== null) return { note, text: days < 0 ? `${plural(-days, "day")} overdue` : days === 0 ? "Today" : days === 1 ? "Tomorrow" : fmtDay(l.NextFollowupDate), tone: days < 0 ? "text-red-600" : days === 0 ? "text-amber-600" : "text-foreground" };
  if (l.SaidAt) return { note, text: "No date set", tone: "text-amber-600" };
  return daysAgo(l.CreatedAt) === 0 ? { text: "Came today", tone: "text-amber-600", note: "Never contacted" } : { text: "Never contacted", tone: "text-red-600", note };
};

/** Where a lead's own page is. */
export const leadPath = (id: unknown) => `/sales-automation/leads/${id}`;

/** The dark band on top of a page: what stands here now, and the figures that filter the list below. */
export const SummaryBand: React.FC<{ title: string; lines: (string | false | null | undefined)[]; children: React.ReactNode }> = ({ title, lines, children }) => (
  <div className="rounded-xl bg-slate-900 text-white border border-slate-700 p-4 sm:p-5 flex flex-wrap items-center gap-x-8 gap-y-4">
    <div>
      <p className="text-lg font-semibold">{title}</p>
      {lines.filter(Boolean).map((line) => <p key={String(line)} className="text-sm text-slate-300">{line}</p>)}
    </div>
    <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 w-full sm:w-auto sm:flex-1 lg:justify-end">{children}</div>
  </div>
);
export const FigureButton: React.FC<{ value: number | string; label: string; tone?: string; on: boolean; title?: string; onClick: () => void }> = ({ value, label, tone = "text-white", on, title, onClick }) => (
  <button type="button" aria-pressed={on} title={title} onClick={onClick} className={`text-left rounded-lg px-3 py-2 border ${on ? "border-white bg-slate-800" : "border-slate-700 hover:bg-slate-800"}`}>
    <span className={`block text-xl font-semibold tabular-nums ${value ? tone : "text-slate-400"}`}>{value}</span>
    <span className="block text-xs text-slate-300">{label}</span>
  </button>
);
/** "1–25 of 94" with previous and next, when there is more than one page. */
export const Pager: React.FC<{ page: number; size: number; total: number; onPage: (page: number) => void }> = ({ page, size, total, onPage }) => {
  if (total <= size && page === 1) return null;
  const btn = "inline-flex items-center justify-center min-h-9 px-2 rounded-lg border border-border text-foreground hover:bg-muted disabled:opacity-40";
  return (
    <div className="flex items-center justify-between gap-2 px-4 py-2.5 text-xs text-muted-foreground">
      <span className="tabular-nums">{Math.min((page - 1) * size + 1, total)}–{Math.min(page * size, total)} of {total}</span>
      <span className="flex gap-1.5">
        <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)} className={btn}><ChevronLeft size={14} /></button>
        <button type="button" aria-label="Next page" disabled={page * size >= total} onClick={() => onPage(page + 1)} className={btn}><ChevronRight size={14} /></button>
      </span>
    </div>
  );
};
export const InterestTag = (v?: string) => (v ? <span className={`shrink-0 rounded-md border px-1.5 py-px text-[0.6875rem] font-medium whitespace-nowrap ${getStatusClasses(v)}`}>{getStatusLabel(v)}</span> : null);

/** Record name with an optional muted second line. `to` makes the name a link (a lead: `leadPath(id)`). */
export const TitleCell = (title: unknown, sub?: unknown, to?: string) => (
  <div className="min-w-0">
    <div className="font-medium text-foreground truncate">
      {to ? <Link to={to} className="hover:text-primary hover:underline">{String(title)}</Link> : String(title)}
    </div>
    {sub ? <div className="text-xs text-muted-foreground truncate max-w-[16rem]">{String(sub)}</div> : null}
  </div>
);

// ─── Lists of records: campaigns, ad sets, ads ───────────────────────────────

/** What one lead or booking cost, or nothing to divide. */
export const each = (money: number, n: number) => (n > 0 && money > 0 ? money / n : null);
/** To the rupee while small, since "₹1k" would hide the difference between two campaigns. */
export const cost = (n: number | null) => (n === null ? "—" : n < 100000 ? `₹${Math.round(n).toLocaleString("en-IN")}` : rupees(n));

export interface GridCol<T> {
  key: string; label: string; cell: (row: T) => React.ReactNode;
  /** What the column sorts by. A row with nothing (null) always comes last. */
  sort?: (row: T) => number | string | null;
  /** The figure under the column, for every row of the list. */
  total?: React.ReactNode;
  num?: boolean; width?: string;
  /** Not a column: only something the list can be sorted by. */
  sortOnly?: boolean;
}
export interface GridGroup { key: string; label: string; note?: React.ReactNode; tone?: string }
/** The rows of each group, in the order of the groups. */
export const grouped = <T,>(rows: T[], groups: GridGroup[], of: (row: T) => string) => groups.map((g) => ({ g, rows: rows.filter((r) => of(r) === g.key) })).filter((x) => x.rows.length);
/** A list of records. The first column names the record, stays in view when the table scrolls, and opens it. On a phone
 *  each record is a card. `sort` is a column's key, with "-" for highest first. */
export function RecordGrid<T>({ rows, cols: all, id, sort, onSort, page, onPage, onOpen, menu, empty, size = 25, groups, groupOf, picked, onPick, minWidth = "57rem" }: {
  rows: T[]; cols: GridCol<T>[]; id: (row: T) => React.Key; sort: string; onSort: (sort: string) => void; page: number; onPage: (page: number) => void;
  onOpen?: (row: T) => void; menu?: (row: T) => React.ReactNode; empty: string; size?: number; minWidth?: string;
  /** Rows under headings that fold. */
  groups?: GridGroup[]; groupOf?: (row: T) => string;
  /** Rows ticked, to act on together. */
  picked?: Set<React.Key>; onPick?: (ids: Set<React.Key>) => void;
}) {
  const [folded, setFolded] = React.useState<string[]>([]);
  const key = sort.replace(/^-/, ""), down = sort.startsWith("-");
  const by = all.find((c) => c.key === key)?.sort;
  const sorted = by ? [...rows].sort((a, b) => {
    const x = by(a), y = by(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    const n = typeof x === "string" ? x.localeCompare(String(y)) : x - Number(y);
    return down ? -n : n;
  }) : rows;
  const parts = groups && groupOf ? grouped(sorted, groups, groupOf) : [{ g: null, rows: sorted }];
  const isFolded = (g: GridGroup | null) => !!g && folded.includes(g.key);
  const inOrder = parts.flatMap((x) => (isFolded(x.g) ? [] : x.rows));
  const at = Math.max(1, Math.min(page, Math.ceil(inOrder.length / size) || 1));
  const visible = new Set(inOrder.slice((at - 1) * size, at * size));
  const shownParts = parts.map((x) => ({ ...x, shown: isFolded(x.g) ? [] : x.rows.filter((r) => visible.has(r)) })).filter((x) => x.shown.length || isFolded(x.g));
  const cols = all.filter((c) => !c.sortOnly);
  const [first, ...rest] = cols;
  const sortBy = (c: GridCol<T>) => onSort(key !== c.key ? (c.num ? `-${c.key}` : c.key) : down === !!c.num ? (c.num ? c.key : `-${c.key}`) : "");
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  const pinned = "sticky left-0 z-[1] bg-card";
  const tick = (r: T) => { const next = new Set(picked); if (!next.delete(id(r))) next.add(id(r)); onPick?.(next); };
  const allPicked = !!picked && rows.every((r) => picked.has(id(r)));
  const box = (r: T) => onPick && <input type="checkbox" aria-label="Select" checked={!!picked?.has(id(r))} onClick={stop} onChange={() => tick(r)} className="mt-1 h-4 w-4 shrink-0 accent-[hsl(var(--primary))]" />;
  const nameCell = (r: T) => <span className="flex min-w-0 items-start gap-2.5">{box(r)}<span className="min-w-0 flex-1">{first.cell(r)}</span></span>;
  const heading = (g: GridGroup, n: number) => (
    <button type="button" aria-expanded={!isFolded(g)} onClick={() => setFolded((f) => (f.includes(g.key) ? f.filter((k) => k !== g.key) : [...f, g.key]))} className="flex w-full flex-wrap items-center gap-x-2.5 gap-y-0.5 text-left text-sm">
      <ChevronRight size={14} className={`text-muted-foreground transition-transform ${isFolded(g) ? "" : "rotate-90"}`} />
      {g.tone && <span className={`h-2.5 w-2.5 rounded-full ${g.tone}`} aria-hidden />}
      <span className="font-semibold">{g.label}</span><span className="tabular-nums text-muted-foreground">{n}</span>{g.note && <span className="text-xs text-muted-foreground">{g.note}</span>}
    </button>
  );
  if (!rows.length) return <p className="px-4 py-12 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="[container-type:inline-size]">
      <div className="hidden overflow-x-auto thin-scroll [@container_(min-width:44rem)]:block">
        <table className="w-full table-fixed text-[0.8125rem]" style={{ minWidth }}>
          <colgroup>{cols.map((c) => <col key={c.key} style={{ width: c.width }} />)}{menu && <col style={{ width: "2.5rem" }} />}</colgroup>
          <thead>
            <tr className="border-b border-border">
              {cols.map((c, i) => (
                <th key={c.key} scope="col" aria-sort={key === c.key ? (down ? "descending" : "ascending") : undefined} className={`px-2 first:pl-4 last:pr-4 py-2.5 text-xs font-medium text-muted-foreground ${c.num ? "text-right" : "text-left"} ${i ? "" : pinned}`}>
                  {!i && onPick && <input type="checkbox" aria-label="Select all" checked={allPicked} onChange={() => onPick(allPicked ? new Set() : new Set(rows.map(id)))} className="mr-2.5 h-4 w-4 align-middle accent-[hsl(var(--primary))]" />}
                  {c.sort ? <button type="button" onClick={() => sortBy(c)} className={`inline-flex items-center gap-1 whitespace-nowrap hover:text-foreground ${key === c.key ? "font-semibold text-foreground" : ""}`}>{c.label}{key === c.key && (down ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}</button> : c.label}
                </th>
              ))}
              {menu && <th aria-label="Actions" />}
            </tr>
          </thead>
          <tbody>
            {shownParts.map((x) => <React.Fragment key={x.g?.key ?? "all"}>
              {x.g && <tr className="border-b border-border bg-muted/40"><td colSpan={cols.length + (menu ? 1 : 0)} className="px-4 py-2">{heading(x.g, x.rows.length)}</td></tr>}
              {x.shown.map((r) => (
              <tr key={id(r)} onClick={() => onOpen?.(r)} className={`border-b border-border last:border-b-0 ${picked?.has(id(r)) ? "bg-primary/5" : ""} ${onOpen ? "cursor-pointer hover:bg-muted/40" : ""}`}>
                {cols.map((c, i) => <td key={c.key} className={`h-[3.75rem] overflow-hidden px-2 first:pl-4 last:pr-4 py-2 align-middle ${c.num ? "text-right tabular-nums" : ""} ${i ? "" : pinned}`}>{i ? c.cell(r) : nameCell(r)}</td>)}
                {menu && <td className="pr-1 text-right" onClick={stop}>{menu(r)}</td>}
              </tr>
              ))}</React.Fragment>)}
          </tbody>
          {rows.length > 1 && cols.some((c) => c.total !== undefined) && (
            <tfoot><tr className="border-t-2 border-border font-semibold">
              {cols.map((c, i) => <td key={c.key} className={`whitespace-nowrap px-2 first:pl-4 last:pr-4 py-2.5 ${c.num ? "text-right tabular-nums" : ""} ${i ? "" : pinned}`}>{c.total}</td>)}{menu && <td />}
            </tr></tfoot>
          )}
        </table>
      </div>
      <ul className="divide-y divide-border [@container_(min-width:44rem)]:hidden">
        {shownParts.flatMap((x) => [x.g && <li key={`g-${x.g.key}`} className="bg-muted/40 px-4 py-2.5">{heading(x.g, x.rows.length)}</li>, ...x.shown.map((r) => (
          <li key={id(r)} onClick={() => onOpen?.(r)} className={`px-4 py-3.5 ${onOpen ? "cursor-pointer" : ""}`}>
            <div className="flex items-start justify-between gap-2"><div className="min-w-0 flex-1">{nameCell(r)}</div>{menu && <div onClick={stop}>{menu(r)}</div>}</div>
            {rest.filter((c) => !c.num).map((c) => <div key={c.key} className="mt-2">{c.cell(r)}</div>)}
            <dl className="mt-3 grid grid-cols-3 gap-x-3 gap-y-2.5 text-sm">
              {rest.filter((c) => c.num).map((c) => <div key={c.key} className="min-w-0"><dt className="text-[0.6875rem] text-muted-foreground">{c.label}</dt><dd className="tabular-nums">{c.cell(r)}</dd></div>)}
            </dl>
          </li>
        ))])}
      </ul>
      {inOrder.length > size && <div className="border-t border-border"><Pager page={at} size={size} total={inOrder.length} onPage={onPage} /></div>}
    </div>
  );
}
/** A figure of a row, with a small second line under it. */
export const Fig: React.FC<{ sub?: React.ReactNode; children: React.ReactNode }> = ({ sub, children }) => (
  <span className="block whitespace-nowrap">{children}{sub ? <span className="block truncate text-xs font-normal text-muted-foreground">{sub}</span> : null}</span>
);
/** The name of a record and what it belongs to. */
export const RecordName: React.FC<{ name: string; sub?: string; onOpen?: () => void }> = ({ name, sub, onOpen }) => (
  <span className="block min-w-0">
    {onOpen ? <button type="button" title={name} onClick={(e) => { e.stopPropagation(); onOpen(); }} className="line-clamp-2 max-w-full break-words text-left text-sm font-semibold leading-tight text-primary hover:underline">{name}</button> : <span className="line-clamp-2 break-words text-sm font-semibold leading-tight" title={name}>{name}</span>}
    {sub && <span className="block truncate text-xs text-muted-foreground" title={sub}>{sub}</span>}
  </span>
);

export interface RowAction { label: string; icon: React.ElementType; onClick: () => void; danger?: boolean; title?: string }
/** What can be done to one record, behind its three dots. */
export const RowMenu: React.FC<{ name: string; actions: (RowAction | false)[] }> = ({ name, actions }) => {
  const list = actions.filter((a): a is RowAction => !!a);
  if (!list.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={`Actions for ${name}`} className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><MoreVertical size={16} /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        {list.map(({ label, icon: Icon, onClick, danger, title }) => <DropdownMenuItem key={label} title={title} onSelect={onClick} className={`gap-2 ${danger ? "text-red-600 focus:text-red-600" : ""}`}><Icon size={14} /> {label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** The line over a list: search, filters, and what can be done with the list. */
export const GridBar: React.FC<{ search: string; onSearch: (v: string) => void; placeholder: string; actions?: React.ReactNode; children?: React.ReactNode }> = ({ search, onSearch, placeholder, actions, children }) => (
  <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5 sm:px-4">
    <label className="relative w-full sm:w-64">
      <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
      <input type="search" value={search} onChange={(e) => onSearch(e.target.value)} placeholder={placeholder} aria-label={placeholder} className="h-9 w-full rounded-md border border-border bg-background pl-8 pr-2 text-sm" />
    </label>
    {children}
    {actions && <div className="flex flex-wrap items-center gap-2 sm:ml-auto">{actions}</div>}
  </div>
);
export const GridSelect: React.FC<{ label: string; value: string; onChange: (v: string) => void; options: (readonly [value: string, label: string])[] }> = ({ label, value, onChange, options }) => (
  <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className={`h-9 min-w-0 max-w-[11rem] rounded-md border bg-background px-2 text-xs ${value ? "border-primary font-medium text-primary" : "border-border"}`}>
    <option value="">{label}</option>
    {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
  </select>
);
// The dates a list's figures are of, kept in the address as `period` (and `from`, `to` when chosen by hand). `usual` is
// the period a page opens with, and has no key there.
type Get = (key: string) => string;
type Change = (patch: Record<string, string>) => void;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const monthDay = (by: number, date: number) => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth() + by, date)); };
const dayBy = (by: number) => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth(), d.getDate() + by)); };
const PERIODS: { key: string; label: string; daily?: boolean; dates: () => { from: string; to: string } }[] = [
  { key: "all", label: "All time", dates: () => ({ from: "", to: "" }) },
  { key: "today", label: "Today", daily: true, dates: () => ({ from: dayBy(0), to: dayBy(0) }) },
  { key: "yesterday", label: "Yesterday", daily: true, dates: () => ({ from: dayBy(-1), to: dayBy(-1) }) },
  { key: "week", label: "This week", daily: true, dates: () => ({ from: dayBy(-((new Date().getDay() + 6) % 7)), to: dayBy(0) }) },
  { key: "month", label: "This month", dates: () => ({ from: monthDay(0, 1), to: iso(new Date()) }) },
  { key: "last", label: "Last month", dates: () => ({ from: monthDay(-1, 1), to: monthDay(0, 0) }) },
  { key: "year", label: "This year", dates: () => ({ from: `${new Date().getFullYear()}-01-01`, to: iso(new Date()) }) },
];
export const periodOf = (get: Get, usual: string) => {
  const custom = get("period") === "dates";
  const period = PERIODS.find((p) => p.key === (get("period") || usual)) ?? PERIODS.find((p) => p.key === usual)!;
  const { from, to } = custom ? { from: get("from"), to: get("to") } : period.dates();
  return {
    custom, key: custom ? "dates" : period.key, from, to, dates: `${from ? `&from=${from}` : ""}${to ? `&to=${to}` : ""}`,
    when: !custom ? period.label : from || to ? `${from ? fmtDay(from) : "The start"} to ${to ? fmtDay(to) : "today"}` : "All time",
  };
};
/** `daily` adds today, yesterday and this week, for work done day by day. */
export const PeriodPicker: React.FC<{ get: Get; change: Change; usual: string; daily?: boolean }> = ({ get, change, usual, daily }) => {
  const { custom, key, from, to } = periodOf(get, usual);
  const date = "w-36 text-sm border border-border rounded px-2 py-1.5 bg-background";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <CalendarDays size={14} className="text-muted-foreground" aria-hidden />
      <select value={key} aria-label="Dates" className="h-9 rounded-md border border-border bg-background px-2 text-xs font-medium"
        onChange={(e) => change(e.target.value === "dates" ? { period: "dates", from: from || monthDay(0, 1), to: to || iso(new Date()) } : { period: e.target.value === usual ? "" : e.target.value, from: "", to: "" })}>
        {PERIODS.filter((p) => daily || !p.daily).map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}<option value="dates">Choose dates</option>
      </select>
      {custom && <>
        <DateInput aria-label="From" value={from} onChange={(e) => change({ from: e.target.value })} className={date} />
        <DateInput aria-label="To" value={to} onChange={(e) => change({ to: e.target.value })} className={date} />
      </>}
    </div>
  );
};
/** A form over the page, so the list behind it stays where it was. */
export const FormDialog: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => (
  <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
    <DialogContent hideCloseButton className="w-[calc(100vw-1.5rem)] max-w-4xl max-h-[90vh] gap-0 overflow-y-auto p-0 sm:p-0">
      <DialogTitle className="sr-only">{title}</DialogTitle><DialogDescription className="sr-only">{title}</DialogDescription>
      <div className="[&>div>div]:rounded-none [&>div>div]:border-0">{children}</div>
    </DialogContent>
  </Dialog>
);
export const DeleteDialog: React.FC<{ name?: string; note: string; busy: boolean; onClose: () => void; onDelete: () => void }> = ({ name, note, busy, onClose, onDelete }) => (
  <AlertDialog open={!!name} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
    <AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>Delete {name}?</AlertDialogTitle><AlertDialogDescription>{note}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
        <AlertDialogAction disabled={busy} className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={(e) => { e.preventDefault(); onDelete(); }}>Delete</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);
/** Return on the money spent, to the whole percent. */
export const Return: React.FC<{ spent: number; value: number }> = ({ spent, value }) => {
  const n = roiOf(spent, value);
  return n === null ? <span className="text-muted-foreground">—</span> : <span className={`font-semibold ${n >= 0 ? "text-emerald-600" : "text-red-600"}`}>{Math.round(n).toLocaleString("en-IN")}%</span>;
};
export const roiOf = (spent: number, value: number) => (spent > 0 ? ((value - spent) / spent) * 100 : null);
/** Small bars of a count over the weeks, the last one now. */
export const Spark: React.FC<{ values: number[]; label: string; tall?: boolean }> = ({ values, label, tall }) => {
  const top = Math.max(1, ...values);
  return (
    <span role="img" aria-label={`${label}: ${values.join(", ")}`} title={`${label}: ${values.join(", ")}`} className={`flex w-full items-end ${tall ? "h-28 gap-1.5" : "h-7 gap-0.5"}`}>
      {values.map((v, i) => <span key={i} className={`flex-1 rounded-t-sm ${v ? (i === values.length - 1 ? "bg-primary" : "bg-primary/50") : "bg-muted"}`} style={{ height: v ? `${Math.max(8, (v / top) * 100)}%` : "2px" }} />)}
    </span>
  );
};

// What a campaign needs (campaignAdvice in backend/routes/saCampaigns.js), most to least wanted.
export const ADVICE = {
  more: { label: "Do more", tone: "bg-emerald-500", cls: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
  promising: { label: "Promising", tone: "bg-sky-500", cls: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400" },
  audience: { label: "Fix the audience", tone: "bg-amber-500", cls: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400" },
  review: { label: "Review or stop", tone: "bg-red-500", cls: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400" },
  early: { label: "Too early to judge", tone: "bg-slate-400", cls: "border-border bg-muted text-muted-foreground" },
};
