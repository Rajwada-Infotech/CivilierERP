// Shared by Recurring Tasks (managers), My Updates (assignees) and the Performance Report: the entry's mark and its photo.
// The sheet's keys and date helpers are in sheet.ts.
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SheetMark } from "@/components/sheet/Sheet";
import { getEntryPhoto, type RecurringEntry } from "@/api/followupRecurringApi";
import { DIALOG, RULE, fmtWhen } from "./sheet";

/** Pending is hatched (waiting on the assignee), Updated solid, Not updated (reported, with a reason) and Missing red;
 * a corrected Missing says so. */
export function EntryMark({ e }: { e: Pick<RecurringEntry, "status" | "correctedAt" | "missedMarkedAt"> }) {
  if (e.status === "Updated") return <SheetMark text={e.missedMarkedAt ? "Updated · corrected" : "Updated"} tone="done" />;
  if (e.status === "NotUpdated") return <SheetMark text="Not updated" tone="stopped" />;
  if (e.status === "Missing") return <SheetMark text={e.correctedAt ? "Missing · corrected" : "Missing"} tone="stopped" />;
  return <SheetMark text="Pending" tone="waiting" />;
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
