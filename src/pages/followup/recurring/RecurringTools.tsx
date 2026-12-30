// Follow-Up › Tasks: the recurring tasks' dialogs, opened from their rows in the one task list (edit, periods,
// follow-ups, transfer) and from the page's Missed log button.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { FREQUENCIES, getMissedLog, type RecurringEntry, type RecurringTask } from "@/api/followupRecurringApi";
import { CorrectDialog, EntryTable, HistoryDialog, TaskDialog } from "../RecurringTasks";
import { PhotoDialog } from "./parts";
import { HistoryDialog as StoryDialog, TransferDialog } from "./TaskDialogs";
import { DIALOG, INP, LBL, RULE } from "./sheet";

export type RecurringAction =
  | { kind: "edit" | "periods" | "transfer"; task: RecurringTask }
  | { kind: "story"; taskId: number }
  | { kind: "missed" }
  | null;

/** Every recurring task that ended a period without an update, with the reason it may be corrected. */
function MissedLogDialog({ open, canEdit, onClose, onPhoto, onCorrect }: {
  open: boolean; canEdit: boolean; onClose: () => void; onPhoto: (e: RecurringEntry) => void; onCorrect: (e: RecurringEntry) => void;
}) {
  const [frequency, setFrequency] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const q = useQuery({
    queryKey: ["followup-recurring-missed", frequency, from, to],
    queryFn: () => getMissedLog({ frequency, from, to }), staleTime: 30_000, enabled: open,
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`max-w-5xl max-h-[92vh] overflow-y-auto thin-scroll ${DIALOG}`} style={{ border: RULE }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-base font-bold">Missed log</DialogTitle>
          <DialogDescription className="text-xs">Recurring task periods that ended without an update. A correction is kept beside the original.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1"><span className={`block ${LBL}`}>Frequency</span>
            <select className={`${INP} w-36`} value={frequency} onChange={(e) => setFrequency(e.target.value)}>
              <option value="">All</option>{FREQUENCIES.map((f) => <option key={f}>{f}</option>)}
            </select></label>
          <div className="space-y-1 w-40"><span className={`block ${LBL}`}>From</span><DateInput value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="space-y-1 w-40"><span className={`block ${LBL}`}>To</span><DateInput value={to} onChange={(e) => setTo(e.target.value)} /></div>
        </div>
        <div style={{ border: RULE }}>
          {q.isError ? <p className="py-10 text-center text-sm text-destructive">{(q.error as Error).message}</p>
            : q.isLoading ? <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>
            : <EntryTable entries={q.data ?? []} showTask canEdit={canEdit} onPhoto={onPhoto} onCorrect={onCorrect} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function RecurringTools({ action, canEdit, onClose }: { action: RecurringAction; canEdit: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [photoOf, setPhotoOf] = useState<RecurringEntry | null>(null);
  const [correcting, setCorrecting] = useState<RecurringEntry | null>(null);
  const refresh = () => ["followup-recurring-tasks", "followup-recurring-missed", "followup-recurring-entries", "followup-recurring-my", "followup-recurring-history"]
    .forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const done = () => { onClose(); refresh(); };

  return (
    <>
      <TaskDialog open={action?.kind === "edit"} task={action?.kind === "edit" ? action.task : null} onClose={onClose} onSaved={done} />
      <HistoryDialog task={action?.kind === "periods" ? action.task : null} canEdit={canEdit} onClose={onClose} onPhoto={setPhotoOf} onCorrect={setCorrecting} />
      <StoryDialog taskId={action?.kind === "story" ? action.taskId : null} onClose={onClose} />
      <TransferDialog task={action?.kind === "transfer" ? action.task : null} onClose={onClose} onDone={done} />
      <MissedLogDialog open={action?.kind === "missed"} canEdit={canEdit} onClose={onClose} onPhoto={setPhotoOf} onCorrect={setCorrecting} />
      <PhotoDialog entry={photoOf} onClose={() => setPhotoOf(null)} />
      <CorrectDialog entry={correcting} onClose={() => setCorrecting(null)} onDone={() => { setCorrecting(null); refresh(); }} />
    </>
  );
}
