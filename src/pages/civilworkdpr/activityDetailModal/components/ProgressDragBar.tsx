import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Save, TrendingUp, History, Lock } from "lucide-react";
import { updateAssignmentDetail, getProgressLog, type ReportedAssignment, type AssignmentStatus } from "@/api/dependencyActivityAssignmentApi";
import { fmtIstDateTime } from "@/lib/istTime";

// ── Progress bar ─────────────────────────────────────────────────────────
// Docked below the tabbed content, inside the modal — a draggable
// percent-done bar. Dragging only moves the thumb visually now; nothing
// reaches the server until the engineer explicitly clicks Save, which also
// logs the change (who, when, from/to %) to the history list right below
// the bar — every past save is visible there, newest first. Two rules,
// both enforced here AND server-side (dependencyActivityAssignment.js's
// PATCH /:rungId/status — never trust the client alone for either):
//  - One-way ratchet: it can only move forward. Dragging to 45% means the
//    bar can go on to 50 but never back down to 40 — the track itself is
//    clamped so the thumb physically can't be pulled below the last saved
//    value, not just rejected on release.
//  - Locked once Completed: reaching 100% bundles status: "COMPLETED" into
//    the same Save request (what sends the activity to Quality Check), and
//    from then on the whole bar is frozen — no more dragging at all,
//    forward or back. A mistaken 100% now goes through QC sending it back
//    for rework (a fresh attempt), not a drag on this same bar.
export function ProgressDragBar({ row }: { row: ReportedAssignment }) {
  const queryClient = useQueryClient();
  const trackRef = useRef<HTMLDivElement>(null);
  const saved = row.progressPercent ?? 0;
  const locked = row.status === "COMPLETED";
  const [percent, setPercent] = useState(saved);
  const [dragging, setDragging] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const dirty = percent !== saved;

  useEffect(() => {
    if (!dragging) setPercent(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.rungId, saved]);

  const { data: log = [], isLoading: logLoading } = useQuery({
    queryKey: ["activity-progress-log", row.rungId],
    queryFn: () => getProgressLog(row.rungId),
    enabled: showLog,
  });

  const mutation = useMutation({
    mutationFn: (patch: { progressPercent: number; status?: AssignmentStatus }) =>
      updateAssignmentDetail(row.rungId, patch),
    onSuccess: (_res, patch) => {
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-activity-reporting"] });
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-work-done-saved-flow"] });
      queryClient.invalidateQueries({ queryKey: ["qc-queue"] });
      queryClient.invalidateQueries({ queryKey: ["activity-progress-log", row.rungId] });
      if (patch.status === "COMPLETED") toast.success("Activity completed — sent to Quality Check.");
      else toast.success("Progress saved");
    },
    onError: (err: any) => {
      toast.error(err?.message || "Couldn't save the progress.");
      setPercent(saved);
    },
  });

  // Clamped to [saved, 100] — the floor is the last saved value (the
  // ratchet), never 0, so the drag itself can't go backward.
  const percentFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return percent;
    const rect = el.getBoundingClientRect();
    const ratio = (clientX - rect.left) / rect.width;
    return Math.max(saved, Math.min(100, Math.round(ratio * 100)));
  };

  const commit = (next: number) => {
    if (next === saved) return;
    const patch: { progressPercent: number; status?: AssignmentStatus } = { progressPercent: next };
    if (next === 100 && row.status !== "COMPLETED") patch.status = "COMPLETED";
    mutation.mutate(patch);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (locked) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    setPercent(percentFromClientX(e.clientX));
  };
  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || locked) return;
    setPercent(percentFromClientX(e.clientX));
  };
  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || locked) return;
    setDragging(false);
    setPercent(percentFromClientX(e.clientX));
  };

  return (
    <div className="px-4 py-3 border-t border-border shrink-0 bg-muted/10">
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-[0.625rem] font-heading font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
          <TrendingUp size={11} /> Work Done
          {locked && <Lock size={10} className="text-muted-foreground/70" />}
        </span>
        <span className="text-xs font-heading font-bold text-foreground tabular-nums flex items-center gap-1">
          {mutation.isPending && <Loader2 size={10} className="animate-spin text-muted-foreground" />}
          {percent}%
        </span>
      </div>
      <div
        ref={trackRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        title={locked ? "Locked — this activity is Completed" : undefined}
        className={`relative h-3 rounded-full bg-muted touch-none select-none ${locked ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`}
      >
        <div
          className="absolute inset-y-0 left-0 bg-foreground"
          style={{ width: `${percent}%`, transition: dragging ? "none" : "width 150ms ease-out" }}
        />
        <div
          className="absolute top-1/2 w-4 h-4 rounded-full bg-card border-2 border-foreground -translate-y-1/2 -translate-x-1/2"
          style={{ left: `${percent}%`, transition: dragging ? "none" : "left 150ms ease-out" }}
        />
      </div>

      {/* Milestone shortcuts: set the bar to a fixed figure, then Save as usual. Below the saved value they're off
          (the bar never goes backward). */}
      {!locked && (
        <div className="flex flex-wrap justify-end gap-1.5 mt-2.5">
          {[5, 10, 25, 50, 100].map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setPercent(m)}
              disabled={m < saved || mutation.isPending}
              className={`h-7 px-2.5 rounded border text-[0.6875rem] font-heading font-semibold tabular-nums transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                percent === m ? "bg-foreground text-card border-foreground" : "bg-card text-foreground border-border hover:bg-muted"
              }`}
            >
              {m}%
            </button>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between mt-2.5">
        <button
          type="button"
          onClick={() => setShowLog((v) => !v)}
          className="flex items-center gap-1 text-[0.625rem] font-medium text-muted-foreground hover:text-foreground transition-colors"
        >
          <History size={10} /> {showLog ? "Hide" : "Show"} update log
        </button>
        {!locked && dirty && (
          <button
            type="button"
            onClick={() => commit(percent)}
            disabled={mutation.isPending}
            className="flex items-center gap-1.5 px-3 py-1 bg-foreground text-card text-[0.6875rem] font-heading font-semibold disabled:opacity-60 transition-colors"
          >
            {mutation.isPending ? <Loader2 size={11} className="animate-spin" /> : <Save size={11} />}
            Save
          </button>
        )}
      </div>

      {showLog && (
        <div className="mt-2 rounded-lg border border-border bg-background/60 max-h-40 overflow-y-auto">
          {logLoading ? (
            <p className="text-[0.6875rem] text-muted-foreground text-center py-3">Loading…</p>
          ) : log.length === 0 ? (
            <p className="text-[0.6875rem] text-muted-foreground text-center py-3">No updates logged yet.</p>
          ) : (
            <div className="divide-y divide-border/60">
              {log.map((entry) => (
                <div key={entry.id} className="px-3 py-1.5 text-[0.6875rem]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {entry.fromProgressPercent != null && entry.toProgressPercent != null
                        ? `${entry.fromProgressPercent}% → ${entry.toProgressPercent}%`
                        : entry.remarks
                          ? "Remarks updated"
                          : "Updated"}
                    </span>
                    <span className="text-muted-foreground shrink-0">
                      {fmtIstDateTime(entry.loggedAt, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </div>
                  {entry.remarks && (
                    <p className="text-foreground/90 whitespace-pre-wrap break-words mt-0.5">{entry.remarks}</p>
                  )}
                  <p className="text-muted-foreground/80 truncate">{entry.loggedBy || "—"}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
