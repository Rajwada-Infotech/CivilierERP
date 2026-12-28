import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { HR_LBL, HR_FIELD, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE } from "@/components/sheet/sheetParts";
import { approvePayrollRun, getRunChecks, sendBackPayrollRun, type PayrollRunStatus, type RunCheck } from "@/api/payrollRunApi";

const DONE = { Processed: "Processed", Adjusted: "Adjusted", Approved: "Approved", SentBack: "Sent back", Locked: "Locked" } as const;

function Check({ c }: { c: RunCheck }) {
  const stop = c.level === "stop";
  const title = <><b className={stop ? "text-destructive" : "text-foreground"}>{stop ? "Must fix" : "Check"}:</b> {c.title}{c.count > 0 && ` (${c.count})`}</>;
  if (!c.lines.length) return <p className="py-1 text-sm">{title}</p>;
  return (
    <details className="py-1 text-sm">
      <summary className="cursor-pointer">{title}</summary>
      <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto pl-5 text-xs text-muted-foreground">{c.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
    </details>
  );
}

/** What to look at before a processed run is approved, the Approve / Send back buttons, and who did what. */
export function RunApproval({ runId, status, canApprove, onDone }: { runId: number; status: PayrollRunStatus; canApprove: boolean; onDone: () => Promise<unknown> }) {
  const q = useQuery({ queryKey: ["payroll-run-checks", runId, status], queryFn: () => getRunChecks(runId), staleTime: 0 });
  const [back, setBack] = useState<string | null>(null); // the reason, while sending back
  // Never sent twice: the app repeats failed saves by default, and a repeated money entry could be recorded twice.
  const m = useMutation({
    retry: false,
    mutationFn: (fn: () => Promise<{ message: string }>) => fn(),
    onSuccess: async (r) => { toast.success(r.message); setBack(null); await onDone(); },
    onError: (e: Error) => { toast.error(e.message); q.refetch(); },
  });
  const checks = status === "Locked" ? [] : q.data?.checks ?? [];
  const stops = checks.filter((c) => c.level === "stop").length;
  const history = q.data?.history ?? [];

  return (
    <div className="px-5 py-3" style={{ borderBottom: HR_RULE }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          {status !== "Locked" && <p className={HR_LBL}>Checks before approval</p>}
          {q.isLoading && <p className="py-1 text-sm text-muted-foreground">Checking…</p>}
          {q.isError && <p className="py-1 text-sm text-destructive">{(q.error as Error).message}</p>}
          {q.data && status !== "Locked" && !checks.length && <p className="py-1 text-sm">Nothing to check.</p>}
          {checks.map((c) => <Check key={c.title} c={c} />)}
        </div>
        {canApprove && status === "Processed" && (
          <button type="button" disabled={!q.data || q.isFetching || stops > 0 || m.isPending} title={stops ? "Correct the items marked Must fix first" : undefined}
            onClick={() => m.mutate(() => approvePayrollRun(runId))} className={`${KEY_INK} h-9 px-4`}>{m.isPending ? "Working…" : "Approve payroll"}</button>
        )}
        {canApprove && status === "Approved" && back === null && (
          <button type="button" onClick={() => setBack("")} className={`${KEY_LINE} h-9 px-4`}>Send back</button>
        )}
      </div>
      {back !== null && status === "Approved" && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input autoFocus value={back} maxLength={500} onChange={(e) => setBack(e.target.value)} placeholder="Why is it sent back?" aria-label="Reason for sending back" className={`${HR_FIELD} min-w-[14rem] flex-1`} />
          <button type="button" disabled={!back.trim() || m.isPending} onClick={() => m.mutate(() => sendBackPayrollRun(runId, back.trim()))} className={`${KEY_INK} h-9 px-4`}>Send back</button>
          <button type="button" disabled={m.isPending} onClick={() => setBack(null)} className={`${KEY_LINE} h-9 px-3`}>Cancel</button>
        </div>
      )}
      {history.length > 0 && (
        <details className="mt-1 text-xs text-muted-foreground">
          <summary className="cursor-pointer">History ({history.length})</summary>
          <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto pl-5">
            {history.map((h) => <li key={h.LogId}>{new Date(h.At).toLocaleString("en-IN")} · {DONE[h.Action] ?? h.Action}{h.ByName && ` by ${h.ByName}`}{h.Note && ` — ${h.Note}`}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}
