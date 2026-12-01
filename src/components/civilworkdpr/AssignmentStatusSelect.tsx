import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  allowedNextStatuses,
  ASSIGNMENT_STATUS_META,
  updateAssignmentStatus,
  type AssignmentStatus,
} from "@/api/dependencyActivityAssignmentApi";

// Shared between the Reporting page's table and Work Allocation's own
// "Saved Flow" list — a rung's status is editable from wherever it's
// visible, not just from Reporting, so this always invalidates both pages'
// query keys regardless of which one it was clicked from.
// An In Progress activity that was put back after a hold reads "Resumed" (still In Progress underneath).
const RESUMED_META = { label: "Resumed", className: "!rounded-none border border-foreground text-foreground" };

export function AssignmentStatusSelect({
  rungId,
  status,
  resumed = false,
}: {
  rungId: number;
  status: AssignmentStatus;
  resumed?: boolean;
}) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (next: AssignmentStatus) => updateAssignmentStatus(rungId, next),
    onSuccess: () => {
      toast.success("Assignment status updated");
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-activity-reporting"] });
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-work-done-saved-flow"] });
    },
    onError: (err: any) => toast.error(err?.message || "Couldn't change this assignment's status."),
  });
  const showResumed = resumed && status === "IN_PROGRESS";
  const meta = showResumed ? RESUMED_META : ASSIGNMENT_STATUS_META[status];
  const labelFor = (s: AssignmentStatus) => (s === "IN_PROGRESS" && showResumed ? RESUMED_META.label : ASSIGNMENT_STATUS_META[s].label);
  // The current status must be one of the <option>s, otherwise the browser shows the first
  // option instead (an Allocated activity would read "In Progress" before any work is reported).
  const next = allowedNextStatuses(status);
  const options = next.includes(status) ? next : [status, ...next];

  // Nothing to toggle to — Completed/Approved/Cancelled are no longer
  // manually reachable from here (Completed comes from the progress bar,
  // Rework from a QC or approval decision, Approved only from an explicit
  // approval action afterwards), so this reads as a plain badge.
  if (options.length <= 1) {
    return (
      <span
        className={`inline-block font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] px-1.5 py-0.5 whitespace-nowrap ${meta.className}`}
      >
        {meta.label}
      </span>
    );
  }

  return (
    <select
      value={status}
      disabled={mutation.isPending}
      onChange={(e) => mutation.mutate(e.target.value as AssignmentStatus)}
      className={`sheet-select font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] px-1.5 py-0.5 bg-card cursor-pointer focus:outline-none disabled:opacity-50 ${meta.className}`}
    >
      {options.map((s) => (
        <option key={s} value={s}>
          {labelFor(s)}
        </option>
      ))}
    </select>
  );
}
