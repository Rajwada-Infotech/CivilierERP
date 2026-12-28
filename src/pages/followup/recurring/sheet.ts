// Recurring Tasks, My Updates and the Performance Report: the sheet's keys and the date wording. Kept apart from the
// components in parts.tsx so Fast Refresh can hot-swap those (a file mixing components with other exports reloads).
import type { RecurringEntry } from "@/api/followupRecurringApi";

export const RULE = "1px solid hsl(var(--foreground))";
export const RULE_SOFT = "1px solid hsl(var(--foreground) / 0.15)";
export const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
export const KEY_INK = `${KEY} bg-foreground text-card border border-foreground`;
export const KEY_LINE = `${KEY} border border-foreground text-foreground hover:bg-primary/10`;
export const INP = "w-full h-9 border border-foreground/40 focus:border-foreground bg-card px-2.5 text-sm text-foreground outline-none";
export const TH = "px-3 py-2.5 text-left font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
export const DIALOG = "rounded-none p-5 gap-4";

export const fmtWhen = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—";
export const fmtDay = (ymd: string | null) =>
  ymd ? new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—";

/** When the period ends, in words: "ends today", "ends Sun, 7 Dec". */
export function endsIn(e: Pick<RecurringEntry, "periodEnd">, today: string) {
  if (e.periodEnd === today) return "ends today";
  return `ends ${new Date(`${e.periodEnd}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}`;
}

/** A transfer's reason: at most this many words (the server holds the same rule). */
export const MAX_REASON_WORDS = 100;
/** Words as the server counts them: runs of non-space characters. */
export const wordCount = (s: string) => (s.trim().match(/\S+/g) || []).length;
