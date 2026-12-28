import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MoneySend } from "iconsax-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrEmpty, HrError, HrSkeleton, HrStatStrip, hrCard, HR_FIELD, HR_HEAD, HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE, KEY_RED, TONE } from "@/components/sheet/sheetParts";
import { SheetMark } from "@/components/sheet/Sheet";
import { Checkbox } from "@/components/ui/checkbox";
import { DateInput } from "@/components/ui/date-input";
import { usePageRights } from "@/hooks/usePageRights";
import { getBankSheet, getPayRun, getPayRuns, paySalaries, PAY_METHODS, reversePayment, type PayEmployee } from "@/api/salaryPaymentApi";
import { buildWorkbook, downloadBlob } from "@/lib/xlsxBook";
import { fmtRupees as inr } from "@/lib/format";

const monthName = (m: number, y: number) => new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
/** The month, saying so when it is an extra run. */
const runName = (r: { PeriodMonth: number; PeriodYear: number; RunType?: string }) => `${monthName(r.PeriodMonth, r.PeriodYear)}${r.RunType === "Supplementary" ? " supplementary" : ""}`;
const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const LBL = `block ${HR_LBL} mb-1.5`;

function RunPayments({ runId }: { runId: number }) {
  const rights = usePageRights("salary-payment");
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["salary-payment", runId], queryFn: () => getPayRun(runId) });
  const [picked, setPicked] = useState<Record<number, string>>({}); // employee → amount to pay
  const [pay, setPay] = useState({ paidOn: today(), method: "NEFT", reference: "", remarks: "" });
  const [undo, setUndo] = useState<{ id: number; reason: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["salary-payment"] });

  const waiting = (q.data?.employees ?? []).filter((e) => Number(e.Due) > 0);
  const chosen = waiting.filter((e) => picked[e.EmployeeId] !== undefined);
  const bad = chosen.some((e) => !(Number(picked[e.EmployeeId]) > 0) || Number(picked[e.EmployeeId]) > Number(e.Due));
  const total = chosen.reduce((t, e) => t + (Number(picked[e.EmployeeId]) || 0), 0);
  const all = waiting.length > 0 && chosen.length === waiting.length;
  const pick = (list: PayEmployee[], on: boolean) => setPicked((p) => { const n = { ...p }; for (const e of list) if (on) n[e.EmployeeId] ??= String(e.Due); else delete n[e.EmployeeId]; return n; });

  // Never sent twice: the app repeats failed saves by default, and a repeated money entry could be recorded twice.
  const m = useMutation({
    retry: false,
    mutationFn: () => paySalaries(runId, { ...pay, items: chosen.map((e) => ({ employeeId: e.EmployeeId, amount: Number(picked[e.EmployeeId]), due: Number(e.Due) })) }),
    onSuccess: (r) => { toast.success(`${inr(r.amount)} recorded for ${r.employees} employee(s)`); setPicked({}); setPay((p) => ({ ...p, reference: "", remarks: "" })); refresh(); },
    onError: (e: Error) => { toast.error(e.message); setPicked({}); refresh(); },
  });
  const rev = useMutation({ retry: false, mutationFn: (x: { id: number; reason: string }) => reversePayment(x.id, x.reason), onSuccess: (r) => { toast.success(r.message); setUndo(null); refresh(); }, onError: (e: Error) => { toast.error(e.message); refresh(); } });

  const download = async () => {
    setSaving(true);
    try {
      const s = await getBankSheet(runId);
      if (!s.rows.length) return void toast.error("Nobody with bank details is still due.");
      const text = (v: string | null) => ({ v: v ?? "", s: "text" as const });
      const blob = await buildWorkbook([{
        name: "Bank transfer", widths: [14, 30, 26, 24, 16, 14], freezeBelowRow: 2,
        rows: [["Employee code", "Beneficiary name", "Bank", "Account number", "IFSC", "Amount"].map((v) => ({ v, s: "header" as const })), ...s.rows.map((r) => [text(r.code), text(r.name), text(r.bank), text(r.account), text(r.ifsc), r.amount])],
      }]);
      downloadBlob(blob, `Salary ${runName(s.run)} bank transfer.xlsx`);
      if (s.missing.length) toast.warning(`Left out, no account number or IFSC: ${s.missing.slice(0, 5).join(", ")}${s.missing.length > 5 ? ` and ${s.missing.length - 5} more` : ""}`, { duration: 12000 });
    } catch (e) { toast.error((e as Error).message); } finally { setSaving(false); }
  };

  if (q.isLoading) return <HrSkeleton rows={2} />;
  if (q.isError || !q.data) return <HrError text={(q.error as Error)?.message || "Couldn't load the payments."} />;
  return (
    <div className="space-y-5">
      <div className={hrCard}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5" style={{ borderBottom: HR_RULE }}>
          <h3 className={HR_HEAD}>{runName(q.data.run)} — {q.data.run.CompanyName || "All Companies"}</h3>
          {rights.canExport && waiting.length > 0 && <button type="button" disabled={saving} onClick={download} className={`${KEY_LINE} h-9 px-3`}>{saving ? "Preparing…" : "Bank sheet (Excel)"}</button>}
        </div>
        {rights.canCreate && waiting.length > 0 && <label className="flex items-center gap-3 px-5 py-2.5 text-sm" style={{ borderBottom: HR_RULE }}><Checkbox checked={all} onCheckedChange={(v) => pick(waiting, v === true)} />Select everyone still due ({waiting.length})</label>}
        <div className="divide-y divide-foreground/15">
          {q.data.employees.map((e) => {
            const on = picked[e.EmployeeId] !== undefined, isDue = Number(e.Due) > 0;
            return (
              <div key={e.EmployeeId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-2.5 text-sm">
                {rights.canCreate && <Checkbox aria-label={`Pay ${e.EmployeeName}`} disabled={!isDue} checked={on} onCheckedChange={(v) => pick([e], v === true)} />}
                <div className="min-w-0 flex-1 basis-40"><p className="font-semibold">{e.EmployeeName}</p><p className={`text-xs text-muted-foreground ${HR_NUM}`}>{e.EmployeeCode} · {e.BankReady ? `${e.BankName || "Bank"} ${e.Account}` : <span className="text-destructive">No bank details</span>}</p></div>
                <div className={`text-right ${HR_NUM}`}><p className="font-semibold">{inr(e.Net)}</p><p className="text-xs text-muted-foreground">Paid {inr(e.Paid)}</p></div>
                {on ? <input type="number" min={0.01} max={Number(e.Due)} step="0.01" aria-label={`Amount for ${e.EmployeeName}`} value={picked[e.EmployeeId]} onChange={(ev) => setPicked((p) => ({ ...p, [e.EmployeeId]: ev.target.value }))} className={`${HR_FIELD} ml-auto !w-32 text-right`} />
                  : <span className="ml-auto w-32 text-right">{isDue ? <span className={`font-semibold text-destructive ${HR_NUM}`}>{inr(e.Due)} due</span> : <SheetMark text="Paid" tone="done" />}</span>}
              </div>
            );
          })}
        </div>
        {chosen.length > 0 && (
          <div className="grid gap-3 px-5 py-4 sm:grid-cols-2 lg:grid-cols-4" style={{ borderTop: HR_RULE }}>
            <label><span className={LBL}>Paid on</span><DateInput value={pay.paidOn} onChange={(e) => setPay({ ...pay, paidOn: e.target.value })} className={HR_FIELD} /></label>
            <label><span className={LBL}>Paid by</span><select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })} className={HR_FIELD}>{PAY_METHODS.map((x) => <option key={x}>{x}</option>)}</select></label>
            <label><span className={LBL}>Reference{pay.method === "Cash" ? " (optional)" : ""}</span><input value={pay.reference} maxLength={100} onChange={(e) => setPay({ ...pay, reference: e.target.value })} placeholder="UTR or cheque number" className={HR_FIELD} /></label>
            <label><span className={LBL}>Remarks</span><input value={pay.remarks} maxLength={500} onChange={(e) => setPay({ ...pay, remarks: e.target.value })} className={HR_FIELD} /></label>
            <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-4">
              <p className="text-xs text-muted-foreground">This only records the payment. It doesn't send money or post to accounts.</p>
              <button type="button" disabled={bad || m.isPending || q.isFetching || !pay.paidOn || (pay.method !== "Cash" && !pay.reference.trim())} onClick={() => m.mutate()} className={`${KEY_INK} h-9 px-4`}>{m.isPending ? "Saving…" : `Record ${inr(total)} for ${chosen.length}`}</button>
            </div>
          </div>
        )}
      </div>
      {q.data.payments.length > 0 && (
        <div className={hrCard}>
          <h3 className={`${HR_HEAD} px-5 py-3.5`} style={{ borderBottom: HR_RULE }}>Payments ({q.data.payments.length})</h3>
          <div className="max-h-[32rem] divide-y divide-foreground/15 overflow-y-auto">
            {q.data.payments.map((p) => (
              <div key={p.PaymentId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-2.5 text-sm">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="font-semibold">{p.EmployeeName}</p>
                  <p className="text-xs text-muted-foreground">{p.PaidOn.slice(0, 10).split("-").reverse().join("/")} · {p.Method}{p.Reference && ` · ${p.Reference}`}{p.Remarks && ` · ${p.Remarks}`}{p.CreatedByName && ` · by ${p.CreatedByName}`}</p>
                  {p.ReversedAt && <p className="text-xs text-destructive">Reversed{p.ReversedByName && ` by ${p.ReversedByName}`}: {p.ReverseReason}</p>}
                </div>
                <span className={`font-semibold ${HR_NUM} ${p.ReversedAt ? "text-muted-foreground line-through" : ""}`}>{inr(p.Amount)}</span>
                {rights.canEdit && !p.ReversedAt && undo?.id !== p.PaymentId && <button type="button" onClick={() => setUndo({ id: p.PaymentId, reason: "" })} className={`${KEY_LINE} h-8 px-3`}>Reverse</button>}
                {undo?.id === p.PaymentId && (
                  <div className="flex w-full flex-wrap gap-2">
                    <input autoFocus value={undo.reason} maxLength={500} onChange={(e) => setUndo({ ...undo, reason: e.target.value })} placeholder="Why? For example: the bank returned it" aria-label="Reason for reversing" className={`${HR_FIELD} min-w-[12rem] flex-1 !w-auto`} />
                    <button type="button" disabled={!undo.reason.trim() || rev.isPending} onClick={() => rev.mutate(undo)} className={`${KEY_RED} h-9 px-3`}>Reverse payment</button>
                    <button type="button" onClick={() => setUndo(null)} className={`${KEY_LINE} h-9 px-3`}>Cancel</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default function SalaryPayments() {
  const q = useQuery({ queryKey: ["salary-payment"], queryFn: getPayRuns });
  const [runId, setRunId] = useState<number | null>(null);
  const runs = q.data ?? [];
  const open = runId ?? runs[0]?.PayrollRunId ?? null;
  const net = runs.reduce((t, r) => t + Number(r.Net), 0), paid = runs.reduce((t, r) => t + Number(r.Paid), 0);
  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Salary Payments"]} />
      <HrPayrollShell title="Salary Payments" subtitle="Record what has been paid against each locked payroll" icon={MoneySend}>
        {q.isLoading ? <HrSkeleton rows={2} /> : q.isError ? <HrError text={(q.error as Error).message} /> : runs.length === 0 ? (
          <div className={hrCard}><HrEmpty icon={MoneySend} title="No locked payroll yet" text="Approve and lock a payroll run first. Its salaries then appear here to be paid." /></div>
        ) : (
          <div className="space-y-5">
            <HrStatStrip items={[{ label: "Salaries locked", value: inr(net) }, { label: "Paid", value: inr(paid), tone: TONE.blue }, { label: "Still due", value: inr(net - paid), tone: TONE.red }]} />
            <label className="block max-w-xl"><span className={LBL}>Payroll</span>
              <select value={open ?? ""} onChange={(e) => setRunId(Number(e.target.value))} className={HR_FIELD}>
                {runs.map((r) => <option key={r.PayrollRunId} value={r.PayrollRunId}>{runName(r)} — {r.CompanyName || "All Companies"} — {r.Waiting ? `${r.Waiting} of ${r.Employees} still due` : "all paid"}</option>)}
              </select>
            </label>
            {open !== null && <RunPayments key={open} runId={open} />}
          </div>
        )}
      </HrPayrollShell>
    </>
  );
}
