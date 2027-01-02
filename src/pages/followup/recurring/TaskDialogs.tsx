// Recurring tasks: an occurrence's follow-ups, transferring a task, and a task's whole history (who held it, every
// hand-over with its reason, every follow-up). Shared by My Updates, Recurring Tasks and the Performance Report.
import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, ArrowRightLeft, Image as ImageIcon, Send } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import {
  addFollowUp, getEntryFollowUps, getFollowUpPhoto, getTaskHistory, transferTask,
  type RecurringEntry, type RecurringFollowUp, type RecurringTransfer,
} from "@/api/followupRecurringApi";
import { EntryMark } from "./parts";
import { DIALOG, INP, KEY_INK, KEY_LINE, LBL, MAX_REASON_WORDS, RULE, RULE_SOFT, TH, fmtDay, fmtWhen, wordCount } from "./sheet";
import { TRANSFER } from "../performance/grid";

const TEXTAREA = "w-full border border-foreground/40 focus:border-foreground bg-card px-2.5 py-2 text-sm text-foreground outline-none resize-none";

/** A progress figure with its bar. */
function Progress({ value }: { value: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="block h-1.5 w-16 border border-foreground shrink-0"><span className="block h-full bg-foreground" style={{ width: `${value}%` }} /></span>
      <span className="text-xs tabular-nums">{value}%</span>
    </span>
  );
}

function FollowUpList({ items, showPeriod }: { items: RecurringFollowUp[]; showPeriod?: boolean }) {
  const [photoOf, setPhotoOf] = useState<RecurringFollowUp | null>(null);
  const photo = useQuery({ queryKey: ["followup-recurring-followup-photo", photoOf?.id], queryFn: () => getFollowUpPhoto(photoOf!.id), enabled: !!photoOf, staleTime: Infinity });
  if (items.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">No follow-ups yet.</p>;
  return (
    <>
    <Dialog open={!!photoOf} onOpenChange={(o) => !o && setPhotoOf(null)}>
      <DialogContent className={`max-w-2xl ${DIALOG}`} style={{ border: RULE }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-sm font-bold">Photo · {photoOf?.progress}%</DialogTitle>
          <DialogDescription className="text-xs">{photoOf?.userName ?? "—"} · {photoOf ? fmtWhen(photoOf.createdAt) : ""}</DialogDescription>
        </DialogHeader>
        {photo.isLoading ? <div className="h-64 bg-muted/40 animate-pulse" />
          : photo.data ? <img src={photo.data} alt="Photo saved with the progress" className="w-full max-h-[70vh] object-contain border border-foreground/20" />
          : <p className="text-sm text-muted-foreground">Couldn't load the photo.</p>}
      </DialogContent>
    </Dialog>
    <ol>
      {items.map((f) => (
        <li key={f.id} className="py-2.5" style={{ borderBottom: RULE_SOFT }}>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-sm font-semibold">{f.userName ?? "—"}</span>
            <span className="text-[0.6875rem] text-muted-foreground tabular-nums">{fmtWhen(f.createdAt)}</span>
            {showPeriod && f.periodLabel && <span className="text-[0.6875rem] text-muted-foreground">· {f.periodLabel}</span>}
            <span className="ml-auto"><Progress value={f.progress} /></span>
          </div>
          <p className="text-sm mt-1 whitespace-pre-wrap break-words">{f.note}</p>
          {f.hasPhoto && (
            <button type="button" onClick={() => setPhotoOf(f)} className={`${KEY_LINE} h-7 px-2 mt-1.5`}><ImageIcon size={12} /> Photo</button>
          )}
        </li>
      ))}
    </ol>
    </>
  );
}

/**
 * One occurrence's follow-ups, newest first, 50 at a time; its current assignee can add another (a note and the
 * progress it now stands at) while the period is open.
 */
export function FollowUpDialog({ entry, canAdd, onClose, onDone }: { entry: RecurringEntry | null; canAdd: boolean; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setNote(""); setProgress(entry?.progress ?? 0); }, [entry?.id, entry?.progress]);

  const q = useInfiniteQuery({
    queryKey: ["followup-recurring-followups", entry?.id],
    queryFn: ({ pageParam }) => getEntryFollowUps(entry!.id, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.nextBeforeId,
    enabled: !!entry,
  });
  const items = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);

  const save = async () => {
    if (!entry) return;
    if (!note.trim()) return void toast.error("Write the follow-up.");
    setBusy(true);
    try {
      await addFollowUp(entry.id, note.trim(), progress);
      toast.success("Follow-up added");
      setNote("");
      await q.refetch();
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't add the follow-up");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className={`max-w-xl max-h-[92vh] overflow-y-auto thin-scroll ${DIALOG}`} style={{ border: RULE }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-base font-bold">Follow-ups · {entry?.title}</DialogTitle>
          <DialogDescription className="text-xs">
            {entry?.frequency} · {entry?.periodLabel} · held by {entry?.assigneeName ?? "—"} · {entry?.followUpCount ?? 0} follow-up{entry?.followUpCount === 1 ? "" : "s"}
          </DialogDescription>
        </DialogHeader>
        {canAdd ? (
          <div className="space-y-3 pb-4" style={{ borderBottom: RULE }}>
            <label className="block space-y-1">
              <span className={`block ${LBL}`}>Follow-up *</span>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} className={TEXTAREA}
                placeholder="What was done, what is waiting on whom" />
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <span className={LBL}>Progress</span>
              <input type="range" min={0} max={100} step={5} value={progress} onChange={(e) => setProgress(Number(e.target.value))}
                className="flex-1 min-w-[160px] accent-foreground" aria-label="Progress" />
              <input type="number" min={0} max={100} value={progress} aria-label="Progress per cent"
                onChange={(e) => setProgress(Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))))} className={`${INP} !w-20 text-right tabular-nums`} />
              <span className="text-sm">%</span>
              <button className={`${KEY_INK} h-9 px-4 ml-auto`} disabled={busy || !note.trim()} onClick={save}>{busy ? "Saving…" : "Add follow-up"}</button>
            </div>
            <p className="text-[0.6875rem] text-muted-foreground">Post the update with the live photo when the period's work is done; that completes it.</p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground pb-3" style={{ borderBottom: RULE }}>The progress saved for this period, newest first. The assignee adds progress with Update on My Updates.</p>
        )}
        {q.isLoading ? <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
          : q.isError ? <p className="py-6 text-center text-sm text-destructive">{(q.error as Error).message}</p>
          : <FollowUpList items={items} />}
        {q.hasNextPage && (
          <button className={`${KEY_LINE} h-8 px-3 self-start`} disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {q.isFetchingNextPage ? "Loading…" : "Older follow-ups"}
          </button>
        )}
      </DialogContent>
    </Dialog>
  );
}

async function fetchPeople(): Promise<{ id: number; name: string }[]> {
  const r = await fetchWithAuth("/api/task-master/assignable-users");
  return r.ok ? r.json() : [];
}

/**
 * Transfer a task to someone else, with the reason (at most 100 words; counted as you type). Its open occurrence
 * moves with every follow-up and the progress; finished ones stay with whoever held them.
 */
export function TransferDialog({ task, onClose, onDone }: { task: { id: number; title: string; assigneeId: number; assigneeName?: string | null } | null; onClose: () => void; onDone: () => void }) {
  const [toUserId, setToUserId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setToUserId(""); setReason(""); }, [task?.id]);
  // Active users only (the list leaves out discontinued ones); not the person who holds it now.
  const { data: people = [] } = useQuery({ queryKey: ["recurring-transfer-people"], queryFn: fetchPeople, staleTime: 5 * 60_000, enabled: !!task });
  const choices = people.filter((p) => p.id !== task?.assigneeId);
  const words = wordCount(reason);
  const over = words > MAX_REASON_WORDS;

  const save = async () => {
    if (!task) return;
    if (!toUserId) return void toast.error("Choose who to transfer the task to.");
    if (!reason.trim()) return void toast.error("Give the reason for the transfer.");
    if (over) return void toast.error(`Keep the reason to ${MAX_REASON_WORDS} words.`);
    setBusy(true);
    try {
      await transferTask(task.id, Number(toUserId), reason.trim());
      toast.success(`Transferred to ${people.find((p) => String(p.id) === toUserId)?.name ?? "them"}`);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't transfer the task");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!task} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className={`max-w-lg ${DIALOG}`} style={{ border: RULE }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-base font-bold">Transfer · {task?.title}</DialogTitle>
          <DialogDescription className="text-xs">
            For a task that is waiting on someone else. They take over the current and future periods, with every follow-up
            and the progress so far; finished periods stay with {task?.assigneeName ?? "the current assignee"}.
          </DialogDescription>
        </DialogHeader>
        <label className="block space-y-1">
          <span className={`block ${LBL}`}>Transfer to *</span>
          <SearchableNativeSelect value={toUserId} onChange={(e) => setToUserId(e.target.value)} className={INP}>
            <option value="">Choose a person…</option>
            {choices.map((p) => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
          </SearchableNativeSelect>
        </label>
        <label className="block space-y-1">
          <span className="flex items-baseline justify-between">
            <span className={LBL}>Reason *</span>
            <span className={`text-[0.6875rem] tabular-nums ${over ? "text-destructive font-semibold" : "text-muted-foreground"}`} aria-live="polite">
              {words} / {MAX_REASON_WORDS} words
            </span>
          </span>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={4} maxLength={1000} className={TEXTAREA}
            aria-invalid={over} placeholder="What it depends on, and what they need to do" />
          {over && <span className="block text-[0.6875rem] text-destructive">Shorten it by {words - MAX_REASON_WORDS} word{words - MAX_REASON_WORDS === 1 ? "" : "s"}.</span>}
        </label>
        <div className="flex justify-end gap-2 pt-3" style={{ borderTop: RULE }}>
          <button className={`${KEY_LINE} h-9 px-4`} disabled={busy} onClick={onClose}>Cancel</button>
          <button className={`${KEY_INK} h-9 px-4`} disabled={busy || !toUserId || !reason.trim() || over} onClick={save}>
            <Send size={13} /> {busy ? "Transferring…" : "Transfer"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** "A → B" with the date, the reason, and who did it when it wasn't the person handing over. */
export function TransferLine({ t }: { t: RecurringTransfer }) {
  return (
    <div className="my-2 pl-2.5 pr-3 py-2" style={{ borderLeft: `3px solid ${TRANSFER}`, background: `${TRANSFER}14` }}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: TRANSFER }}>
          <ArrowRightLeft size={13} />{t.fromName ?? "—"} <ArrowRight size={12} /> {t.toName ?? "—"}
        </span>
        <span className="text-[0.6875rem] text-muted-foreground">
          {fmtWhen(t.at)} · from {fmtDay(t.effectiveFrom)}
          {t.kind === "Reassign" ? ` · reassigned by ${t.byName ?? "a manager"}` : t.byName && t.byName !== t.fromName ? ` · by ${t.byName}` : ""}
        </span>
      </div>
      {t.reason && <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap break-words">{t.reason}</p>}
    </div>
  );
}

/** The task's whole story: the chain of hand-overs, each period (who held it, its state, progress, follow-ups) and every follow-up. */
export function HistoryDialog({ taskId, onClose }: { taskId: number | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [openEntry, setOpenEntry] = useState<RecurringEntry | null>(null);
  const q = useInfiniteQuery({
    queryKey: ["followup-recurring-history", taskId],
    queryFn: ({ pageParam }) => getTaskHistory(taskId!, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.followUps.nextBeforeId,
    enabled: taskId != null,
  });
  const first = q.data?.pages[0];
  const followUps = useMemo(() => q.data?.pages.flatMap((p) => p.followUps.items) ?? [], [q.data]);
  const t = first?.task;

  return (
    <Dialog open={taskId != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`max-w-3xl max-h-[92vh] overflow-y-auto thin-scroll ${DIALOG}`} style={{ border: RULE }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-base font-bold">History · {t?.title ?? "…"}</DialogTitle>
          <DialogDescription className="text-xs">
            {t ? `${t.frequency} · with ${t.assigneeName ?? "—"} now${t.isMine ? " (you)" : " · read only"} · since ${fmtDay(t.startDate)}${t.endDate ? ` until ${fmtDay(t.endDate)}` : ""}` : "Loading…"}
          </DialogDescription>
        </DialogHeader>
        {q.isError && <p className="text-sm text-destructive">{(q.error as Error).message}</p>}
        {first && (
          <>
            <section>
              <span className={LBL}>Transfers · {first.transfers.length}</span>
              {first.transfers.length === 0 ? <p className="text-sm text-muted-foreground py-2">Never transferred.</p>
                : first.transfers.map((x) => <TransferLine key={x.id} t={x} />)}
            </section>
            <section>
              <span className={LBL}>Periods</span>
              <div className="overflow-x-auto mt-1" style={{ border: RULE }}>
                <table className="w-full text-sm">
                  <thead><tr style={{ borderBottom: RULE }}>
                    <th className={TH}>Period</th><th className={TH}>Held by</th><th className={TH}>State</th><th className={TH}>Progress</th><th className={TH}>Follow-ups</th>
                  </tr></thead>
                  <tbody>
                    {(first.entries ?? []).map((e) => (
                      <tr key={e.id} style={{ borderBottom: RULE_SOFT }}>
                        <td className="px-3 py-2 whitespace-nowrap tabular-nums">{e.periodLabel}</td>
                        <td className="px-3 py-2">{e.assigneeName ?? "—"}</td>
                        <td className="px-3 py-2"><EntryMark e={e} /></td>
                        <td className="px-3 py-2"><Progress value={e.progress} /></td>
                        <td className="px-3 py-2">
                          {e.followUpCount > 0
                            ? <button className="underline decoration-dashed underline-offset-2 text-xs" onClick={() => setOpenEntry(e)}>{e.followUpCount}</button>
                            : <span className="text-xs text-muted-foreground">0</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
            <section>
              <span className={LBL}>Follow-ups, newest first</span>
              <FollowUpList items={followUps} showPeriod />
              {q.hasNextPage && (
                <button className={`${KEY_LINE} h-8 px-3 mt-2`} disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                  {q.isFetchingNextPage ? "Loading…" : "Older follow-ups"}
                </button>
              )}
            </section>
          </>
        )}
      </DialogContent>
      <FollowUpDialog entry={openEntry} canAdd={false} onClose={() => setOpenEntry(null)}
        onDone={() => void qc.invalidateQueries({ queryKey: ["followup-recurring-history", taskId] })} />
    </Dialog>
  );
}
