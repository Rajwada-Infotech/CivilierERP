// Shared by Recurring Tasks (managers) and My Updates (assignees): the entry's mark, its photo, the sheet's keys.
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SheetMark } from "@/components/sheet/Sheet";
import { getEntryPhoto, type RecurringEntry } from "@/api/followupRecurringApi";

export const RULE = "1px solid hsl(var(--foreground))";
export const RULE_SOFT = "1px solid hsl(var(--foreground) / 0.15)";
export const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
export const KEY_INK = `${KEY} bg-foreground text-card border border-foreground`;
export const KEY_LINE = `${KEY} border border-foreground text-foreground hover:bg-primary/10`;
export const INP = "w-full h-9 border border-foreground/40 focus:border-foreground bg-card px-2.5 text-sm text-foreground outline-none";
export const TH = "px-3 py-2.5 text-left font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
export const DIALOG = "rounded-none p-5 gap-4";

/** Pending is hatched (waiting on the assignee), Updated solid, Not updated (reported, with a reason) and Missing red;
 * a corrected Missing says so. */
export function EntryMark({ e }: { e: Pick<RecurringEntry, "status" | "correctedAt" | "missedMarkedAt"> }) {
  if (e.status === "Updated") return <SheetMark text={e.missedMarkedAt ? "Updated · corrected" : "Updated"} tone="done" />;
  if (e.status === "NotUpdated") return <SheetMark text="Not updated" tone="stopped" />;
  if (e.status === "Missing") return <SheetMark text={e.correctedAt ? "Missing · corrected" : "Missing"} tone="stopped" />;
  return <SheetMark text="Pending" tone="waiting" />;
}

export const fmtWhen = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—";
export const fmtDay = (ymd: string | null) =>
  ymd ? new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—";

/** When the period ends, in words: "ends today", "ends Sun, 7 Dec". */
export function endsIn(e: Pick<RecurringEntry, "periodEnd">, today: string) {
  if (e.periodEnd === today) return "ends today";
  return `ends ${new Date(`${e.periodEnd}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}`;
}

/** The live photo of an entry, fetched when opened. */
export function PhotoDialog({ entry, onClose }: { entry: RecurringEntry | null; onClose: () => void }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["followup-recurring-photo", entry?.id],
    queryFn: () => getEntryPhoto(entry!.id),
    enabled: !!entry,
    staleTime: 10 * 60_000,
  });
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`max-w-2xl ${DIALOG}`} style={{ border: RULE }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-[0.75rem] font-bold uppercase tracking-[0.14em]">
            {entry?.title} · {entry?.periodLabel}
          </DialogTitle>
        </DialogHeader>
        <div className="bg-black flex items-center justify-center min-h-[240px]" style={{ border: RULE }}>
          {isLoading ? <span className="text-sm text-white/70">Loading…</span>
            : isError || !data ? <span className="text-sm text-white/70">The photo couldn't be loaded.</span>
            : <img src={data} alt="Live photo" className="max-w-full max-h-[70vh] object-contain" />}
        </div>
        {entry?.updateText && <p className="text-sm whitespace-pre-line">{entry.updateText}</p>}
        <p className="text-[0.6875rem] text-muted-foreground">Taken with the camera at the update · posted {fmtWhen(entry?.submittedAt ?? null)}</p>
      </DialogContent>
    </Dialog>
  );
}
