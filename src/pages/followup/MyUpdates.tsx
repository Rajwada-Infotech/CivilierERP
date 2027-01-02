// Follow-up · My Updates: the signed-in person's recurring-task updates. Each Daily / Weekly / Monthly task owes one
// update per period, posted with a live photo before the period ends, or a "Not updated" report with the reason (the
// update can still follow while the period is open); a period that ends with neither is logged as Missing.
// ?entry=<id> (the bell's link) opens that update to post it.
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { History, Image as ImageIcon, PenLine, RefreshCw, Send, Camera } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { FollowupShell } from "@/components/followup/FollowupShell";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LiveCamera } from "@/components/LiveCamera";
import { addFollowUp, getMyUpdates, reportNotUpdated, submitUpdate, type RecurringEntry } from "@/api/followupRecurringApi";
import { EntryMark, PhotoDialog } from "./recurring/parts";
import { FollowUpDialog, HistoryDialog, TransferDialog, TransferLine } from "./recurring/TaskDialogs";
import { TRANSFER } from "./performance/grid";
import { DIALOG, KEY_INK, KEY_LINE, LBL, RULE, RULE_SOFT, TH, endsIn, fmtWhen } from "./recurring/sheet";

// One dialog for the period's work. Below 100% it saves a progress follow-up (no photo; the period stays open). At
// 100% it asks for the live photo and completes the period. Or it reports the period as not updated, with the reason.
function UpdateDialog({ entry, today, onClose, onDone }: { entry: RecurringEntry | null; today: string; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [wantPhoto, setWantPhoto] = useState(false);
  const [busy, setBusy] = useState(false);
  // Already reported Not updated: only progress and the update itself can follow.
  const canReport = entry?.status === "Pending";
  const [mode, setMode] = useState<"update" | "not">("update");
  useEffect(() => { setText(""); setPhoto(null); setWantPhoto(false); setMode("update"); setProgress(entry?.progress ?? 0); }, [entry?.id, entry?.progress]);
  const notUpdated = mode === "not" && canReport;
  const completing = !notUpdated && progress >= 100;

  const post = async () => {
    if (!entry) return;
    if (!text.trim()) return void toast.error(notUpdated ? "Give the reason it wasn't done." : "Write what was done.");
    if (completing && !photo) return void toast.error("Take the live photo.");
    setBusy(true);
    try {
      if (notUpdated) {
        await reportNotUpdated(entry.id, text.trim());
        toast.success("Reported as not updated");
      } else if (completing) {
        await submitUpdate(entry.id, text.trim(), photo!);
        toast.success("Period completed");
      } else {
        await addFollowUp(entry.id, text.trim(), progress, photo);
        toast.success(`Progress saved: ${progress}%`);
      }
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save the update");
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
          <p className="text-xs text-muted-foreground">Reported not updated: {entry.updateText}. You can still update it before the period ends.</p>
        )}
        {canReport && (
          <div className="inline-flex w-fit" style={{ border: RULE }}>
            {([["update", "Update"], ["not", "Not updated"]] as const).map(([k, l], i) => (
              <button key={k} type="button" onClick={() => setMode(k)} disabled={busy}
                className={`h-9 px-4 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] ${mode === k ? (k === "not" ? "bg-destructive text-destructive-foreground" : "bg-foreground text-card") : "text-muted-foreground hover:text-foreground"}`}
                style={{ borderLeft: i ? RULE : undefined }}>{l}</button>
            ))}
          </div>
        )}
        {!notUpdated && (
          <div className="space-y-2.5">
            <div className="flex items-end justify-between gap-3">
              <span className={LBL}>Progress</span>
              {/* Typed to the exact figure (37, 43 …); the bar and the keys below set it too. */}
              <label className="inline-flex items-baseline gap-0.5 border-b border-foreground/40 focus-within:border-foreground">
                {/* A text box, not type="number": a number box keeps "056" on screen because it equals 56. */}
                <input type="text" inputMode="numeric" maxLength={3} value={String(progress)} disabled={busy} aria-label="Progress per cent"
                  onChange={(e) => { const digits = e.target.value.replace(/\D/g, ""); setProgress(Math.min(100, Number(digits || 0))); }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowUp") { e.preventDefault(); setProgress((p) => Math.min(100, p + 1)); }
                    if (e.key === "ArrowDown") { e.preventDefault(); setProgress((p) => Math.max(0, p - 1)); }
                  }}
                  onFocus={(e) => e.target.select()}
                  className="w-[3.2ch] bg-transparent text-right font-heading text-2xl font-bold tabular-nums leading-none outline-none" />
                <span className="text-sm font-semibold text-muted-foreground">%</span>
              </label>
            </div>
            {/* The bar is the drag target: a transparent range input over a drawn fill, so it keeps the keyboard and the look. */}
            <div className="relative h-4 border border-foreground bg-card focus-within:ring-2 focus-within:ring-foreground/30">
              <div className={`absolute inset-y-0 left-0 ${completing ? "bg-primary" : "bg-foreground"}`} style={{ width: `${progress}%` }} />
              {[25, 50, 75].map((m) => <span key={m} className="absolute inset-y-0 w-px bg-foreground/25" style={{ left: `${m}%` }} />)}
              <input type="range" min={0} max={100} step={1} value={progress} onChange={(e) => setProgress(Number(e.target.value))}
                aria-label="Progress" disabled={busy} className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed" />
            </div>
            <div className="grid grid-cols-5" style={{ border: RULE }}>
              {[0, 25, 50, 75, 100].map((v, i) => (
                <button key={v} type="button" disabled={busy} onClick={() => setProgress(v)}
                  className={`h-8 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] tabular-nums ${progress === v ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground hover:bg-foreground/5"}`}
                  style={{ borderLeft: i ? RULE : undefined }}>{v === 100 ? "Done" : `${v}%`}</button>
              ))}
            </div>
          </div>
        )}
        <label className="block space-y-1">
          <span className={`block ${LBL}`}>{notUpdated ? "Reason *" : completing ? "Update *" : "What was done *"}</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={2000}
            placeholder={notUpdated ? "Why it wasn't done this period" : completing ? "What was completed this period" : "What was done, what is waiting on whom"}
            className="w-full border border-foreground/40 focus:border-foreground bg-card px-2.5 py-2 text-sm text-foreground outline-none resize-none" />
        </label>
        {!notUpdated && (
          <div className="space-y-1">
            <div className="flex items-baseline justify-between gap-3">
              <span className={`block ${LBL}`}>Live photo {completing ? "*" : ""}</span>
              <span className="text-[0.6875rem] text-muted-foreground">{completing ? "Needed to complete the period" : "Optional with progress"}</span>
            </div>
            {/* The camera starts when it shows: at 100% straight away, below that only when asked for. */}
            {completing || wantPhoto || photo ? (
              <>
                {entry && <LiveCamera value={photo} onChange={setPhoto} />}
                <p className="text-[0.6875rem] text-muted-foreground">Taken with the camera now; a photo from the gallery can't be used.</p>
              </>
            ) : (
              <button type="button" disabled={busy} onClick={() => setWantPhoto(true)}
                className="w-full h-20 flex items-center justify-center gap-2 border border-dashed border-foreground/40 bg-muted/30 text-xs font-heading font-semibold uppercase tracking-[0.1em] text-muted-foreground hover:text-foreground hover:border-foreground">
                <Camera size={16} /> Add photo
              </button>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-3" style={{ borderTop: RULE }}>
          <button className={`${KEY_LINE} h-9 px-4`} disabled={busy} onClick={onClose}>Cancel</button>
          <button className={`${KEY_INK} h-9 px-4`} disabled={busy || !text.trim() || (completing && !photo)} onClick={post}>
            {completing && <Camera size={13} />} {busy ? "Saving…" : notUpdated ? "Report not updated" : completing ? "Complete period" : "Save progress"}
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
                          {e.followUpCount > 0 ? (
                            <button type="button" className="underline underline-offset-2 hover:text-foreground text-left" onClick={() => setFollowUpOf(e)} title="See the progress saved so far">
                              {e.followUpCount} follow-up{e.followUpCount === 1 ? "" : "s"}{e.lastNote ? ` · last: ${e.lastNote}` : ""}
                            </button>
                          ) : <span>No progress saved yet</span>}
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
                        <button className={`${KEY_INK} h-9 px-4`} onClick={() => setPosting(e)}><PenLine size={13} /> Update</button>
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

      <UpdateDialog entry={posting} today={today} onClose={() => setPosting(null)} onDone={done} />
      <PhotoDialog entry={photoOf} onClose={() => setPhotoOf(null)} />
      {/* Read only here: progress is added through Update. */}
      <FollowUpDialog entry={followUpOf} canAdd={false} onClose={() => setFollowUpOf(null)} onDone={done} />
      <TransferDialog task={transferOf ? { id: transferOf.taskId, title: transferOf.title, assigneeId: transferOf.assigneeId, assigneeName: transferOf.assigneeName } : null}
        onClose={() => setTransferOf(null)} onDone={done} />
      <HistoryDialog taskId={historyOf} onClose={() => setHistoryOf(null)} />
    </>
  );
}
