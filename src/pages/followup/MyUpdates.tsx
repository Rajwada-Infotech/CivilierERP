// Follow-up · My Updates: the signed-in person's recurring-task updates. Each Daily / Weekly / Monthly task owes one
// update per period, posted with a live photo before the period ends, or a "Not updated" report with the reason (the
// update can still follow while the period is open); a period that ends with neither is logged as Missing.
// ?entry=<id> (the bell's link) opens that update to post it.
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Camera, History, Image as ImageIcon, MessageSquarePlus, RefreshCw, Send } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { FollowupShell } from "@/components/followup/FollowupShell";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LiveCamera } from "@/components/LiveCamera";
import { getMyUpdates, reportNotUpdated, submitUpdate, type RecurringEntry } from "@/api/followupRecurringApi";
import { EntryMark, PhotoDialog } from "./recurring/parts";
import { FollowUpDialog, HistoryDialog, TransferDialog, TransferLine } from "./recurring/TaskDialogs";
import { TRANSFER } from "./performance/grid";
import { DIALOG, KEY_INK, KEY_LINE, LBL, RULE, RULE_SOFT, TH, endsIn, fmtWhen } from "./recurring/sheet";

function PostDialog({ entry, today, onClose, onDone }: { entry: RecurringEntry | null; today: string; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Already reported Not updated: only the update itself can follow.
  const canReport = entry?.status === "Pending";
  const [mode, setMode] = useState<"update" | "not">("update");
  useEffect(() => { setText(""); setPhoto(null); setMode("update"); }, [entry?.id]);
  const notUpdated = mode === "not" && canReport;

  const post = async () => {
    if (!entry) return;
    if (!text.trim()) return void toast.error(notUpdated ? "Give the reason it wasn't done." : "Write the update (progress or remarks).");
    if (!notUpdated && !photo) return void toast.error("Take the live photo.");
    setBusy(true);
    try {
      if (notUpdated) await reportNotUpdated(entry.id, text.trim());
      else await submitUpdate(entry.id, text.trim(), photo!);
      toast.success(notUpdated ? "Reported as not updated" : "Update posted");
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't post the update");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className={`max-w-lg max-h-[92vh] overflow-y-auto thin-scroll ${DIALOG}`} style={{ border: RULE }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-base font-bold">{entry?.title}</DialogTitle>
          <DialogDescription className="text-xs">
            {entry?.parentTitle ? `Under ${entry.parentTitle} · ` : ""}{entry?.frequency} update · {entry?.periodLabel}{entry ? ` · ${endsIn(entry, today)}` : ""}
          </DialogDescription>
        </DialogHeader>
        {entry?.status === "NotUpdated" && (
          <p className="text-xs text-muted-foreground">Reported not updated: {entry.updateText}. You can still post the update before the period ends.</p>
        )}
        {canReport && (
          <div className="inline-flex w-fit" style={{ border: RULE }}>
            {([["update", "Updated"], ["not", "Not updated"]] as const).map(([k, l], i) => (
              <button key={k} type="button" onClick={() => setMode(k)} disabled={busy}
                className={`h-9 px-4 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] ${mode === k ? (k === "not" ? "bg-destructive text-destructive-foreground" : "bg-foreground text-card") : "text-muted-foreground hover:text-foreground"}`}
                style={{ borderLeft: i ? RULE : undefined }}>{l}</button>
            ))}
          </div>
        )}
        <label className="block space-y-1">
          <span className={`block ${LBL}`}>{notUpdated ? "Reason *" : "Update *"}</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={2000}
            placeholder={notUpdated ? "Why it wasn't done this period" : "Progress or remarks for this period"}
            className="w-full border border-foreground/40 focus:border-foreground bg-card px-2.5 py-2 text-sm text-foreground outline-none resize-none" />
        </label>
        {!notUpdated && (
          <div className="space-y-1">
            <span className={`block ${LBL}`}>Live photo *</span>
            {entry && <LiveCamera value={photo} onChange={setPhoto} />}
            <p className="text-[0.6875rem] text-muted-foreground">Taken with the camera now; a photo from the gallery can't be used.</p>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-3" style={{ borderTop: RULE }}>
          <button className={`${KEY_LINE} h-9 px-4`} disabled={busy} onClick={onClose}>Cancel</button>
          <button className={`${KEY_INK} h-9 px-4`} disabled={busy || !text.trim() || (!notUpdated && !photo)} onClick={post}>
            {!notUpdated && <Camera size={13} />} {busy ? "Posting…" : notUpdated ? "Report not updated" : "Post update"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function MyUpdates() {
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({ queryKey: ["followup-recurring-my"], queryFn: getMyUpdates, staleTime: 30_000 });
  const pending = useMemo(() => data?.pending ?? [], [data]);
  const history = useMemo(() => data?.history ?? [], [data]);
  const today = data?.today ?? new Date().toISOString().slice(0, 10);
  const [posting, setPosting] = useState<RecurringEntry | null>(null);
  const [photoOf, setPhotoOf] = useState<RecurringEntry | null>(null);
  const [followUpOf, setFollowUpOf] = useState<RecurringEntry | null>(null);
  const [transferOf, setTransferOf] = useState<RecurringEntry | null>(null);
  const [historyOf, setHistoryOf] = useState<number | null>(null);
  const transfers = useMemo(() => data?.transfers ?? [], [data]);
  // The latest hand-over to me of each task I hold now: shown on its row with the reason.
  const cameFrom = useMemo(() => {
    const m = new Map<number, (typeof transfers)[number]>();
    for (const t of transfers) if (!m.has(t.taskId) && pending.some((e) => e.taskId === t.taskId && e.assigneeId === t.toUserId)) m.set(t.taskId, t);
    return m;
  }, [transfers, pending]);

  // The bell's link: open that update if it is still to post.
  const linked = Number(sp.get("entry")) || null;
  useEffect(() => {
    if (!linked || !data) return;
    const e = pending.find((x) => x.id === linked);
    if (e) setPosting(e);
    else if (history.some((x) => x.id === linked)) toast.info("That update is already posted or its period has ended.");
    setSp((p) => { p.delete("entry"); return p; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked, data]);

  const dueNow = useMemo(() => pending.filter((e) => e.status === "Pending"), [pending]);
  const counts = useMemo(() => ({
    updated: history.filter((e) => e.status === "Updated").length,
    notUpdated: history.filter((e) => e.status === "NotUpdated").length,
    missing: history.filter((e) => e.status === "Missing").length,
  }), [history]);

  const done = () => {
    setPosting(null);
    setTransferOf(null);
    void qc.invalidateQueries({ queryKey: ["followup-recurring-my"] });
    void qc.invalidateQueries({ queryKey: ["followup-recurring-history"] });
    void qc.invalidateQueries({ queryKey: ["reminders"] });
  };

  return (
    <>
      <Breadcrumbs items={["Dashboard", "Follow-Up", "My Updates"]} />
      <FollowupShell
        title="My Updates"
        subtitle="Your recurring tasks: one update with a live photo every day, week or month, or the reason it wasn't done, before the period ends."
        action={<button onClick={() => refetch()} disabled={isFetching} className={`${KEY_LINE} h-9 w-9`} title="Refresh"><RefreshCw size={13} className={isFetching ? "animate-spin" : ""} /></button>}
      >
        <div className="space-y-5">
          <div className="bg-card" style={{ border: RULE }}>
            <div className="statrow four" style={{ padding: "16px 16px 18px" }}>
              {[
                { label: "Due now", value: dueNow.length, note: dueNow.some((e) => e.periodEnd === today) ? "Some end today" : "Post before each period ends", red: dueNow.some((e) => e.periodEnd === today) },
                { label: "Updated", value: counts.updated, note: "In your recent history" },
                { label: "Not updated", value: counts.notUpdated + pending.length - dueNow.length, note: "Reported with a reason", red: counts.notUpdated + pending.length - dueNow.length > 0 },
                { label: "Missing", value: counts.missing, note: "Periods that ended without an update", red: counts.missing > 0 },
              ].map((x) => (
                <div key={x.label}>
                  <span className="label">{x.label}</span>
                  <p className="figure" style={{ fontSize: "clamp(18px, 2vw, 26px)", marginTop: 9, color: x.red ? "var(--red)" : undefined }}>{isLoading ? "…" : x.value}</p>
                  <p style={{ fontSize: 11.5, color: "var(--graphite)", marginTop: 6 }}>{x.note}</p>
                </div>
              ))}
            </div>
          </div>

          {isError ? (
            <p className="py-12 text-center text-sm text-destructive">{(error as Error)?.message}</p>
          ) : (
            <>
              <section className="bg-card" style={{ border: RULE }}>
                <div className="px-4 py-2.5" style={{ borderBottom: RULE }}>
                  <span className="font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em]">Due now</span>
                </div>
                {isLoading ? <p className="px-4 py-8 text-center text-sm text-muted-foreground">Loading…</p>
                  : pending.length === 0 ? <p className="px-4 py-8 text-center text-sm text-muted-foreground">Nothing to post — every open period is updated.</p>
                  : pending.map((e) => (
                    <div key={e.id} className="px-4 py-3 flex flex-wrap items-center gap-3" style={{ borderBottom: RULE_SOFT, borderLeft: e.periodEnd === today ? "3px solid hsl(var(--destructive))" : undefined }}>
                      <div className="flex-1 min-w-[200px]">
                        <p className="text-sm font-semibold">{e.title}</p>
                        <p className="text-[0.6875rem] text-muted-foreground mt-0.5">{e.parentTitle ? `Under ${e.parentTitle} · ` : ""}{e.frequency} · {e.periodLabel} · <span className={e.periodEnd === today ? "text-destructive font-semibold" : ""}>{endsIn(e, today)}</span></p>
                        {e.status === "NotUpdated" && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-2"><EntryMark e={e} /><span className="text-xs text-muted-foreground line-clamp-1">{e.updateText}</span></div>
                        )}
                        <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[0.6875rem] text-muted-foreground">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="block h-1.5 w-14 border border-foreground"><span className="block h-full bg-foreground" style={{ width: `${e.progress}%` }} /></span>
                            <span className="tabular-nums">{e.progress}%</span>
                          </span>
                          <span>{e.followUpCount} follow-up{e.followUpCount === 1 ? "" : "s"}{e.lastNote ? ` · last: ${e.lastNote}` : ""}</span>
                        </div>
                        {cameFrom.get(e.taskId) && (
                          <p className="mt-1.5 pl-2 py-1 text-[0.6875rem]" style={{ borderLeft: `3px solid ${TRANSFER}`, background: `${TRANSFER}14` }}>
                            <span className="font-semibold" style={{ color: TRANSFER }}>Transferred from {cameFrom.get(e.taskId)!.fromName}</span>
                            {cameFrom.get(e.taskId)!.reason && <span className="text-muted-foreground"> · {cameFrom.get(e.taskId)!.reason}</span>}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button className={`${KEY_LINE} h-9 px-3`} onClick={() => setHistoryOf(e.taskId)} title="Every period, transfer and follow-up of this task"><History size={13} /> History</button>
                        <button className={`${KEY_LINE} h-9 px-3`} onClick={() => setTransferOf(e)} title="Hand this task to someone it is waiting on"><Send size={13} /> Transfer</button>
                        <button className={`${KEY_LINE} h-9 px-3`} onClick={() => setFollowUpOf(e)}><MessageSquarePlus size={13} /> Follow up</button>
                        <button className={`${KEY_INK} h-9 px-4`} onClick={() => setPosting(e)}><Camera size={13} /> Post update</button>
                      </div>
                    </div>
                  ))}
              </section>

              {transfers.length > 0 && (
                <section className="bg-card" style={{ border: RULE }}>
                  <div className="px-4 py-2.5" style={{ borderBottom: RULE }}>
                    <span className="font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em]">Transfers · last 90 days</span>
                  </div>
                  <div className="px-4">
                    {transfers.map((t) => (
                      <div key={t.id} className="flex items-start gap-3">
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-semibold pt-2.5">{t.taskTitle}</p>
                          <TransferLine t={t} />
                        </div>
                        <button className={`${KEY_LINE} h-8 px-3 mt-2.5`} onClick={() => setHistoryOf(t.taskId)}><History size={12} /> History</button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <section className="bg-card" style={{ border: RULE }}>
                <div className="px-4 py-2.5" style={{ borderBottom: RULE }}>
                  <span className="font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em]">History</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead><tr style={{ borderBottom: RULE }}>
                      <th className={TH}>Period</th><th className={TH}>Task</th><th className={TH}>State</th>
                      <th className={TH}>Update</th><th className={TH}>When</th><th className={TH} />
                    </tr></thead>
                    <tbody>
                      {history.length === 0 ? (
                        <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">No updates yet.</td></tr>
                      ) : history.map((e) => (
                        <tr key={e.id} className="align-top" style={{ borderBottom: RULE_SOFT }}>
                          <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">{e.periodLabel}</td>
                          <td className="px-3 py-2.5"><div className="font-medium">{e.title}</div><div className="text-[0.6875rem] text-muted-foreground">{e.parentTitle ? `Under ${e.parentTitle} · ` : ""}{e.frequency}</div></td>
                          <td className="px-3 py-2.5"><EntryMark e={e} /></td>
                          <td className="px-3 py-2.5 max-w-[320px]">
                            <p className="line-clamp-2">{e.updateText || (e.correctionNote ? <span className="text-muted-foreground">Corrected: {e.correctionNote}</span> : "—")}</p>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap text-xs text-muted-foreground">{fmtWhen(e.status === "Missing" ? e.missedMarkedAt : e.submittedAt)}</td>
                          <td className="px-3 py-2.5 text-right">
                            <div className="flex justify-end gap-1.5">
                              {e.followUpCount > 0 && <button className={`${KEY_LINE} h-7 px-2`} onClick={() => setFollowUpOf(e)}>{e.followUpCount} follow-up{e.followUpCount === 1 ? "" : "s"}</button>}
                              <button className={`${KEY_LINE} h-7 px-2`} onClick={() => setHistoryOf(e.taskId)}><History size={11} /> History</button>
                              {e.hasPhoto && <button className={`${KEY_LINE} h-7 px-2`} onClick={() => setPhotoOf(e)}><ImageIcon size={11} /> Photo</button>}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      </FollowupShell>

      <PostDialog entry={posting} today={today} onClose={() => setPosting(null)} onDone={done} />
      <PhotoDialog entry={photoOf} onClose={() => setPhotoOf(null)} />
      <FollowUpDialog entry={followUpOf} canAdd={!!followUpOf && pending.some((x) => x.id === followUpOf.id)} onClose={() => setFollowUpOf(null)} onDone={done} />
      <TransferDialog task={transferOf ? { id: transferOf.taskId, title: transferOf.title, assigneeId: transferOf.assigneeId, assigneeName: transferOf.assigneeName } : null}
        onClose={() => setTransferOf(null)} onDone={done} />
      <HistoryDialog taskId={historyOf} onClose={() => setHistoryOf(null)} />
    </>
  );
}
