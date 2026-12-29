import React from "react";
import { Link } from "react-router-dom";
import { formatCompactINR, formatINR } from "@/utils/formatCurrency";
import { getStatusLabel, StatusBadge } from "@/components/StatusBadge";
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

/** Record name with an optional muted second line. `to` makes the name a link (a lead: `leadPath(id)`). */
export const TitleCell = (title: unknown, sub?: unknown, to?: string) => (
  <div className="min-w-0">
    <div className="font-medium text-foreground truncate">
      {to ? <Link to={to} className="hover:text-primary hover:underline">{String(title)}</Link> : String(title)}
    </div>
    {sub ? <div className="text-xs text-muted-foreground truncate max-w-[16rem]">{String(sub)}</div> : null}
  </div>
);
