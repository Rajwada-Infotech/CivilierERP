import React from "react";
import { Link } from "react-router-dom";
import { formatCompactINR, formatINR } from "@/utils/formatCurrency";
import { ChevronLeft, ChevronRight } from "lucide-react";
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
/** Whole days since: "today", "yesterday", "5 days ago". */
export const ago = (d: unknown) => { const n = -(dueIn(d) ?? 0); return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`; };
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
  return dueIn(l.CreatedAt) === 0 ? { text: "Came today", tone: "text-amber-600", note: "Never contacted" } : { text: "Never contacted", tone: "text-red-600", note };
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
export const FigureButton: React.FC<{ value: number; text?: string; label: string; tone?: string; on: boolean; title?: string; onClick: () => void }> = ({ value, text, label, tone = "text-white", on, title, onClick }) => (
  <button type="button" aria-pressed={on} title={title} onClick={onClick} className={`text-left rounded-lg px-3 py-2 border ${on ? "border-white bg-slate-800" : "border-slate-700 hover:bg-slate-800"}`}>
    <span className={`block text-xl font-semibold tabular-nums ${value ? tone : "text-slate-400"}`}>{text ?? value}</span>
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
