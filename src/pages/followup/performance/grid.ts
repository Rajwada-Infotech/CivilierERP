// Performance Report: the periods a task's grid draws for a range (by its frequency), and what each cell shows for
// one holder. Kept apart from the grid's component for Fast Refresh.
import type { Frequency, PerfEntry, PerfRow, RecurringTransfer } from "@/api/followupRecurringApi";

const d = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
const ymdOf = (x: Date) => x.toISOString().slice(0, 10);
/** Transfers: green, apart from every state's ink / red / grey, in both themes. */
export const TRANSFER = "#16a34a";

export const addDays = (ymd: string, n: number) => { const x = d(ymd); x.setUTCDate(x.getUTCDate() + n); return ymdOf(x); };
/** Monday of the week (periods are Monday–Sunday, as on the server). */
export const weekStart = (ymd: string) => addDays(ymd, -((d(ymd).getUTCDay() + 6) % 7));
const monthStart = (ymd: string) => `${ymd.slice(0, 7)}-01`;
const nextMonth = (ymd: string) => { const x = d(monthStart(ymd)); x.setUTCMonth(x.getUTCMonth() + 1); return ymdOf(x); };

export interface Period { start: string; end: string }

/** Every period of the frequency that overlaps the range. */
export function periodsIn(frequency: Frequency, from: string, to: string): Period[] {
  const out: Period[] = [];
  if (frequency === "Daily") for (let s = from; s <= to; s = addDays(s, 1)) out.push({ start: s, end: s });
  else if (frequency === "Weekly") for (let s = weekStart(from); s <= to; s = addDays(s, 7)) out.push({ start: s, end: addDays(s, 6) });
  else for (let s = monthStart(from); s <= to; s = nextMonth(s)) out.push({ start: s, end: addDays(nextMonth(s), -1) });
  return out;
}

/** What a cell stands for in one holder's grid. */
export type CellKind = PerfEntry["state"] | "other" | "none";
export interface Cell extends Period { kind: CellKind; entry: PerfEntry | null; marker: "in" | "out" | null }

export const KIND_TEXT: Record<CellKind, string> = {
  completed: "Completed",
  partial: "Partially completed",
  notWorked: "Not worked",
  open: "Open (not yet due)",
  other: "Held by someone else",
  none: "Not scheduled",
};

/** The cells of a holder's row: their own periods by state, another holder's as neutral, and nothing scheduled. */
export function cellsFor(row: PerfRow, entries: PerfEntry[], transfers: RecurringTransfer[], from: string, to: string): Cell[] {
  const byStart = new Map(entries.map((e) => [e.start, e]));
  const outAt = new Set(transfers.filter((t) => t.fromUserId === row.holderId).map((t) => t.effectiveFrom));
  const inAt = new Set(transfers.filter((t) => t.toUserId === row.holderId).map((t) => t.effectiveFrom));
  return periodsIn(row.frequency, from, to).map((p) => {
    const e = byStart.get(p.start) ?? null;
    const kind: CellKind = !e ? "none" : e.assigneeId === row.holderId ? e.state : "other";
    const has = (s: Set<string>) => [...s].some((x) => x >= p.start && x <= p.end);
    return { ...p, kind, entry: e, marker: has(inAt) ? "in" : has(outAt) ? "out" : null };
  });
}

/** Completed out of the periods that have closed (or been completed early); null when none has. */
export const completionOf = (c: { completed: number; partial: number; notWorked: number }) => {
  const n = c.completed + c.partial + c.notWorked;
  return n ? Math.round((c.completed / n) * 100) : null;
};

export const fmtDay = (ymd: string) => d(ymd).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const monthShort = (ymd: string) => d(ymd).toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" });
