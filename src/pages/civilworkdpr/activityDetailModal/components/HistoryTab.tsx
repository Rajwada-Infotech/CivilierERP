import { useQuery } from "@tanstack/react-query";
import { Loader2, RotateCcw, Check } from "lucide-react";
import { getAssignmentAttempts, ASSIGNMENT_STATUS_META } from "@/api/dependencyActivityAssignmentApi";

// ── History tab ──────────────────────────────────────────────────────────
// Every past attempt at this rung — only shown once there's more than one
// (a rework fork happened via QC or an Approval rejection). Read-only:
// this is the "keep the history of the reworked task" record, not
// something acted on here.
export const REWORK_SOURCE_LABEL: Record<string, string> = { QC: "Quality Check", APPROVAL: "Approval" };
export const RESTORE_SOURCE = "RESTORE";

export function HistoryTab({ rungId }: { rungId: number }) {
  const { data: attempts = [], isLoading } = useQuery({
    queryKey: ["activity-attempts", rungId],
    queryFn: () => getAssignmentAttempts(rungId),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-10 text-muted-foreground gap-2">
        <Loader2 size={16} className="animate-spin" /> Loading history…
      </div>
    );
  }

  return (
    <div className="space-y-0">
      {attempts.map((a, i) => (
        <div key={a.assignmentId} className="flex items-start gap-3">
          <div className="flex flex-col items-center shrink-0">
            <div
              className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                a.isCurrent ? "bg-foreground border-foreground text-card" : "bg-background border-border text-transparent"
              }`}
            >
              {a.isCurrent && <Check size={11} strokeWidth={3} />}
            </div>
            {i < attempts.length - 1 && <div className="w-0.5 flex-1 min-h-[18px] bg-border" />}
          </div>
          <div className="flex-1 min-w-0 pb-4 pt-0.5">
            <span className="text-sm flex items-center gap-1.5 flex-wrap text-foreground font-medium">
              Attempt {a.attemptNo}
              {a.isCurrent && (
                <span className="inline-flex items-center gap-1 text-[0.625rem] font-medium text-foreground bg-primary/10 px-1.5 py-0.5 rounded-full">
                  Current
                </span>
              )}
              <span className="text-xs font-normal text-muted-foreground">
                · {ASSIGNMENT_STATUS_META[a.status]?.label ?? a.status}
              </span>
            </span>
            <p className="text-xs text-muted-foreground mt-0.5">
              {a.engineerNames || "No engineer"}
              {a.startDate ? ` · Started ${new Date(a.startDate).toLocaleDateString("en-IN")}` : ""}
            </p>
            {a.reworkReason && (
              <p className="text-xs mt-1.5 flex items-start gap-1.5 text-foreground">
                <RotateCcw size={11} className="shrink-0 mt-0.5" />
                <span>
                  {a.reworkSource === RESTORE_SOURCE
                    ? a.reworkReason
                    : <>Sent back for rework via {REWORK_SOURCE_LABEL[a.reworkSource || ""] || "unknown"}: {a.reworkReason}</>}
                </span>
              </p>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
