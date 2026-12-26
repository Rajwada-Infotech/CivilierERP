import { useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, ShieldQuestion } from "lucide-react";
import { restoreCancelledActivity, ASSIGNMENT_STATUS_META, type ReportedAssignment, type AssignmentStatus } from "@/api/dependencyActivityAssignmentApi";

// ── Restore (Cancelled only, super_admin only) ──────────────────────────
// Bringing a Cancelled activity back is a rare, deliberate override — kept
// out of the plain status dropdown (that badge stays terminal once
// Cancelled) and behind an explicit confirm step here, only reachable
// after opening this modal and reviewing the activity's full detail. The
// target (APPROVED, or a fresh attempt back at Allocated with the bar at 0)
// is decided server-side from PreCancelStatus, but shown here up front so the
// confirm step isn't a guess — see restoreCancelledActivity's own comment.
export function RestoreCancelledButton({ row, onClose }: { row: ReportedAssignment; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const restoreTo: AssignmentStatus = row.preCancelStatus === "APPROVED" ? "APPROVED" : "ALLOCATED";

  const restore = useMutation({
    mutationFn: () => restoreCancelledActivity(row.rungId),
    onSuccess: (res) => {
      toast.success(`Restored — back to ${ASSIGNMENT_STATUS_META[res.status].label}.`);
      [
        "civilworkdpr-activity-reporting", "civilworkdpr-work-done-saved-flow", "dependency-activity-assignment",
        "civilworkdpr-work-done-dependency-detail", "activity-attempts", "activity-progress-log", "qc-queue",
      ].forEach((k) => queryClient.invalidateQueries({ queryKey: [k] }));
      setConfirmOpen(false);
      onClose();
    },
    onError: (err: any) => toast.error(err?.message || "Couldn't restore this activity."),
  });

  return (
    <>
      <button
        type="button"
        onClick={() => setConfirmOpen(true)}
        className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[0.6875rem] font-heading font-bold uppercase tracking-wide border border-foreground text-foreground hover:bg-primary/10 transition-colors"
        title="Restore this Cancelled activity"
      >
        <ShieldQuestion size={12} /> Restore
      </button>

      {confirmOpen &&
        createPortal(
          <div className="fixed inset-0 z-[80] bg-black/70 flex items-center justify-center p-4" onClick={() => setConfirmOpen(false)}>
            <div
              className="sheet-frame w-full max-w-sm bg-card p-5 space-y-4"
              style={{ margin: 0, border: "1.5px solid hsl(var(--foreground))" }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                  <ShieldQuestion size={16} className="text-foreground" />
                </div>
                <div>
                  <p className="text-sm font-heading font-semibold text-foreground">Restore this activity?</p>
                  <p className="text-xs text-muted-foreground">{row.activityName}</p>
                </div>
              </div>
              <p className="text-xs text-foreground bg-muted/30 border border-border rounded-lg px-3 py-2.5">
                It will move from <span className="font-semibold">Cancelled</span> back to{" "}
                <span className="font-semibold">{ASSIGNMENT_STATUS_META[restoreTo].label}</span>
                {restoreTo === "ALLOCATED" &&
                  " with Work Done reset to 0% — it hadn't been approved yet, so it starts over: reported up to Completed again, then Quality Check and Approval. The cancelled attempt stays in its history"}.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmOpen(false)}
                  className="px-4 py-2 rounded-lg border border-border text-sm hover:bg-muted transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={restore.isPending}
                  onClick={() => restore.mutate()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-foreground text-card disabled:opacity-50 transition-colors"
                >
                  {restore.isPending && <Loader2 size={14} className="animate-spin" />}
                  Restore
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
