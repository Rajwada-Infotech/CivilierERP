import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { HR_FIELD, HR_LBL, HR_NUM } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE } from "@/components/sheet/sheetParts";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { addAdjustment, getAdjustments, removeAdjustment, type AdjustmentKind, type RunAdjustments } from "@/api/payrollRunApi";
import { fmtRupees as inr } from "@/lib/format";

const LBL = `block ${HR_LBL} mb-1.5`;

/** Earnings and deductions added by hand to an open run; in a supplementary run also the employees the month missed. */
export function RunAdjustmentsDialog({ runId, onClose }: { runId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const key = ["payroll-adjustments", runId];
  const q = useQuery({ queryKey: key, queryFn: () => getAdjustments(runId) });
  const blank = { employeeId: "", kind: "Earning" as AdjustmentKind, title: "", amount: "", reason: "" };
  const [f, setF] = useState(blank);
  const m = useMutation({
    retry: false, // a repeated save could add the same amount twice
    mutationFn: (fn: () => Promise<RunAdjustments>) => fn(),
    onSuccess: (data) => {
      qc.setQueryData(key, data);
      setF(blank);
      toast.success("Saved. Process the run again to use it.");
      for (const k of ["payroll-run", "payroll-run-detail", "payroll-run-checks"]) qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (e: Error) => { toast.error(e.message); q.refetch(); },
  });
  const d = q.data;
  const extra = d?.runType === "Supplementary";
  const salary = f.kind === "Salary";
  const added = new Map((d?.items ?? []).filter((i) => i.Kind === "Salary").map((i) => [i.EmployeeId, i.EmployeeName]));
  const people = salary ? (d?.missed ?? []).filter((e) => !added.has(e.id)) : [...(d?.staff ?? []), ...[...added].map(([id, name]) => ({ id, name }))];
  const ok = f.employeeId && f.reason.trim() && (salary || (f.title.trim() && Number(f.amount) > 0));

  return (
    <Dialog open onOpenChange={(v) => { if (!v && !m.isPending) onClose(); }}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{extra ? "What this run pays" : "Adjustments"}</DialogTitle>
          <DialogDescription>
            {extra ? "Overtime and incentives approved after the month was locked are found by Process. Add missed employees and other amounts here."
              : "One-off earnings and deductions for this payroll. Each needs a reason and shows on the payslip."}
          </DialogDescription>
        </DialogHeader>
        {q.isLoading && <p className="py-4 text-sm text-muted-foreground">Loading…</p>}
        {q.isError && <p className="text-sm text-destructive">{(q.error as Error).message}</p>}
        {d && (
          <>
            {d.items.length > 0 && (
              <ul className="divide-y border text-sm">
                {d.items.map((i) => (
                  <li key={i.AdjustmentId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                    <span className="min-w-0 flex-1 basis-40"><span className="block font-semibold">{i.EmployeeName}</span><span className="block text-xs text-muted-foreground">{i.Title} · {i.Reason}{i.CreatedByName && ` · ${i.CreatedByName}`}</span></span>
                    <span className={`font-semibold ${HR_NUM} ${i.Kind === "Deduction" ? "text-destructive" : ""}`}>{i.Amount == null ? "Full salary" : `${i.Kind === "Deduction" ? "− " : ""}${inr(i.Amount)}`}</span>
                    <button type="button" disabled={m.isPending} onClick={() => m.mutate(() => removeAdjustment(runId, i.AdjustmentId))} className={`${KEY_LINE} h-8 px-3`}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
            <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (ok) m.mutate(() => addAdjustment(runId, { employeeId: Number(f.employeeId), kind: f.kind, title: f.title.trim(), amount: salary ? null : Number(f.amount), reason: f.reason.trim() })); }}>
              <label><span className={LBL}>Add</span>
                <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as AdjustmentKind, employeeId: "" })} className={HR_FIELD}>
                  <option value="Earning">Earning</option><option value="Deduction">Deduction</option>{extra && <option value="Salary">Missed employee's salary</option>}
                </select>
              </label>
              <label className="min-w-0"><span className={LBL}>Employee</span>
                <SearchableNativeSelect value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })} className={HR_FIELD} searchPlaceholder="Search employee…">
                  <option value="">Select…</option>{people.map((e) => <option key={e.id} value={String(e.id)}>{e.name}</option>)}
                </SearchableNativeSelect>
              </label>
              {salary && people.length === 0 && <p className="text-xs text-muted-foreground sm:col-span-2">Everyone with a CTC and salary structure is already paid for this month.</p>}
              {!salary && <>
                <label><span className={LBL}>What for (on the payslip)</span><input value={f.title} maxLength={100} onChange={(e) => setF({ ...f, title: e.target.value })} className={HR_FIELD} /></label>
                <label><span className={LBL}>Amount (₹)</span><input type="number" min={0.01} step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} className={HR_FIELD} /></label>
              </>}
              <label className="sm:col-span-2"><span className={LBL}>Reason</span><input value={f.reason} maxLength={500} onChange={(e) => setF({ ...f, reason: e.target.value })} className={HR_FIELD} /></label>
              <div className="flex flex-wrap items-center justify-end gap-2 sm:col-span-2">
                <button type="button" disabled={m.isPending} onClick={onClose} className={`${KEY_LINE} h-9 px-3`}>Close</button>
                <button type="submit" disabled={!ok || m.isPending} className={`${KEY_INK} h-9 px-4`}>{m.isPending ? "Saving…" : "Add"}</button>
              </div>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
