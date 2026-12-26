import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { KEY_INK, KEY_LINE } from "@/components/sheet/sheetParts";
import { HR_NUM } from "@/components/hrpayroll/HrUi";
import { applyRunDeductions, DEDUCTION_LABEL, getRunDeductions, type DeductionCategory } from "@/api/payrollRunApi";
import { fmtRupees as inr } from "@/lib/format";

const people = (n: number) => `${n} employee${n === 1 ? "" : "s"}`;

/** Deduct every attendance & leave reason found in a processed run, for all its employees at once. */
export function RunDeductionsDialog({ runId, onClose }: { runId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["payroll-run-deductions", runId], queryFn: () => getRunDeductions(runId), staleTime: 0, gcTime: 0 });
  // Missed punch-outs start unticked: HR checks those days first.
  const [ticks, setTicks] = useState<Partial<Record<DeductionCategory, boolean>>>({});
  const isOn = (c: DeductionCategory) => ticks[c] ?? c !== "AutoPunchOut";

  const kinds = q.data?.categories ?? [];
  const chosen = kinds.filter((k) => k.employees > 0 && isOn(k.category));
  const total = chosen.reduce((t, k) => t + k.amount, 0);
  const undoable = kinds.filter((k) => k.undoable > 0);
  const leftOut = kinds.reduce((t, k) => t + k.leftOut, 0);

  // Never sent twice: the app repeats failed saves by default, and a repeated money entry could be recorded twice.
  const m = useMutation({
    retry: false,
    mutationFn: (body: { action: "apply" | "undo"; categories: DeductionCategory[] }) => applyRunDeductions(runId, body),
    onSuccess: (r, body) => {
      toast.success(body.action === "apply" ? `${inr(r.amount)} deducted from ${people(r.employees)}` : `${inr(r.amount)} given back to ${people(r.employees)}`);
      if (r.belowZero.length) toast.warning(`Net pay is below zero: ${r.belowZero.slice(0, 5).join(", ")}${r.belowZero.length > 5 ? ` and ${r.belowZero.length - 5} more` : ""}. Check before locking.`, { duration: 15000 });
      for (const k of ["payroll-run", "payroll-run-detail", "payroll-run-checks", "payroll-deductions", "payroll-deductions-audit"]) qc.invalidateQueries({ queryKey: [k] });
      onClose();
    },
    onError: (e: Error) => { toast.error(e.message); q.refetch(); },
  });

  return (
    <Dialog open onOpenChange={(v) => { if (!v && !m.isPending) onClose(); }}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Attendance deduction</DialogTitle>
          <DialogDescription>Deducts the ticked reasons from everyone in this run. Amounts are from the last Process{q.data?.processedAt && ` (${new Date(q.data.processedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })})`} — process again if attendance has changed since.</DialogDescription>
        </DialogHeader>

        {q.isLoading && <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>}
        {q.isError && <p className="text-sm text-destructive">{(q.error as Error).message}</p>}
        {q.data && kinds.length === 0 && <p className="border border-dashed p-6 text-center text-sm text-muted-foreground">The last Process found nothing to deduct: no absence, unpaid leave, late day or extra break.</p>}

        {kinds.length > 0 && (
          <div className="border divide-y">
            {kinds.map((k) => (
              <label key={k.category} className={`flex items-start gap-3 px-3 py-2.5 ${k.employees ? "cursor-pointer" : ""}`}>
                <Checkbox className="mt-0.5" checked={k.employees > 0 && isOn(k.category)} disabled={!k.employees || m.isPending} onCheckedChange={(v) => setTicks({ ...ticks, [k.category]: v === true })} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{DEDUCTION_LABEL[k.category]}</span>
                  <span className="block text-xs text-muted-foreground">
                    {k.employees ? `${people(k.employees)} · ${k.minutes ? `${k.minutes} min` : `${k.days} day${k.days === 1 ? "" : "s"}`}` : "Nothing more to deduct"}
                    {k.appliedEmployees > 0 && ` · already deducted ${inr(k.appliedAmount)} from ${k.appliedEmployees}`}
                  </span>
                  {k.category === "AutoPunchOut" && k.employees > 0 && <span className="block text-xs text-destructive">Check these days with the employee before ticking.</span>}
                </span>
                {k.employees > 0 && <span className={`text-sm font-semibold ${HR_NUM}`}>{inr(k.amount)}</span>}
              </label>
            ))}
          </div>
        )}
        {leftOut > 0 && <p className="text-xs text-muted-foreground">{leftOut} item{leftOut === 1 ? "" : "s"} HR unticked for a single employee will stay undeducted.</p>}

        <div className="flex flex-wrap items-center justify-end gap-2">
          {undoable.length > 0 && (
            <button type="button" disabled={m.isPending} onClick={() => m.mutate({ action: "undo", categories: undoable.map((k) => k.category) })} className={`${KEY_LINE} h-9 px-3 mr-auto`} title="Takes back only what this button deducted">Undo deduction</button>
          )}
          <button type="button" disabled={m.isPending} onClick={onClose} className={`${KEY_LINE} h-9 px-3`}>Close</button>
          <button type="button" disabled={!chosen.length || m.isPending || q.isFetching} onClick={() => m.mutate({ action: "apply", categories: chosen.map((k) => k.category) })} className={`${KEY_INK} h-9 px-4`}>
            {m.isPending ? "Working…" : chosen.length ? `Deduct ${inr(total)}` : "Deduct"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
