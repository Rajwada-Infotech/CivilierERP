import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MoneyRecive } from "iconsax-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrEmpty, HrError, HrSkeleton, HrStatStrip, hrCard, HR_FIELD, HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE, KEY_RED, TONE } from "@/components/sheet/sheetParts";
import { SheetMark, type MarkTone } from "@/components/sheet/Sheet";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { usePageRights } from "@/hooks/usePageRights";
import { getEmployeeOptions } from "@/api/employeeMasterApi";
import { changeRecovery, decideLoan, deleteLoan, getLoan, getLoans, repayLoan, saveLoan, type LoanDetail, type LoanRow } from "@/api/employeeLoanApi";
import { fmtRupees as inr } from "@/lib/format";

const day = (s: string) => new Date(s).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const month = (s: string) => new Date(s).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const stateOf = (l: LoanRow): [string, MarkTone] =>
  l.Status !== "Approved" ? [l.Status, "draft"] : Number(l.Outstanding) <= 0 ? ["Recovered", "done"] : l.IsPaused ? ["Paused", "draft"] : ["Recovering", "moving"];
const Field = ({ label, children }: { label: string; children: React.ReactNode }) => <label className="block min-w-0"><span className={`block ${HR_LBL} mb-1.5`}>{label}</span>{children}</label>;

/** New loan / advance, or a correction before it is approved. */
function LoanForm({ loan, busy, onSave, onCancel }: { loan: LoanRow | null; busy: boolean; onSave: (b: Parameters<typeof saveLoan>[1]) => void; onCancel: () => void }) {
  const staff = useQuery({ queryKey: ["employee-options"], queryFn: getEmployeeOptions, staleTime: 60_000 });
  const [f, setF] = useState({
    employeeId: loan ? String(loan.EmployeeId) : "", loanType: loan?.LoanType ?? "Advance", amount: loan ? String(loan.Amount) : "", installment: loan ? String(loan.Installment) : "",
    givenOn: loan?.GivenOn.slice(0, 10) ?? today(), recoverFrom: loan?.RecoverFrom.slice(0, 7) ?? today().slice(0, 7), remarks: loan?.Remarks ?? "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const amount = Number(f.amount), inst = Number(f.installment);
  const ok = f.employeeId && amount > 0 && inst > 0 && inst <= amount && f.givenOn && f.recoverFrom;
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (ok) onSave({ employeeId: Number(f.employeeId), loanType: f.loanType, amount, installment: inst, givenOn: f.givenOn, recoverFrom: f.recoverFrom, remarks: f.remarks }); }}>
      <Field label="Employee">
        <SearchableNativeSelect value={f.employeeId} onChange={set("employeeId")} className={HR_FIELD} searchPlaceholder="Search employee…">
          <option value="">Select…</option>
          {loan && !staff.data?.some((s) => s.id === loan.EmployeeId) && <option value={String(loan.EmployeeId)}>{loan.EmployeeName} ({loan.EmployeeCode})</option>}
          {(staff.data ?? []).map((s) => <option key={s.id} value={String(s.id)}>{s.label} ({s.code})</option>)}
        </SearchableNativeSelect>
      </Field>
      <Field label="Type"><select value={f.loanType} onChange={set("loanType")} className={HR_FIELD}><option value="Advance">Salary advance</option><option value="Loan">Loan</option></select></Field>
      <Field label="Amount (₹)"><input type="number" min={1} step="0.01" value={f.amount} onChange={set("amount")} className={HR_FIELD} /></Field>
      <Field label="Monthly installment (₹)"><input type="number" min={1} step="0.01" value={f.installment} onChange={set("installment")} className={HR_FIELD} /></Field>
      <Field label="Given on"><DateInput value={f.givenOn} onChange={set("givenOn")} className={HR_FIELD} /></Field>
      <Field label="Recover from (month)"><input type="month" value={f.recoverFrom} onChange={set("recoverFrom")} className={HR_FIELD} /></Field>
      <div className="sm:col-span-2"><Field label="Remarks"><input value={f.remarks} maxLength={500} onChange={set("remarks")} className={HR_FIELD} /></Field></div>
      <p className="text-xs text-muted-foreground sm:col-span-2">{ok ? `Recovered in ${Math.ceil(amount / inst)} month(s). No interest is added.` : "No interest is added."}</p>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <button type="button" disabled={busy} onClick={onCancel} className={`${KEY_LINE} h-9 px-3`}>Cancel</button>
        <button type="submit" disabled={!ok || busy} className={`${KEY_INK} h-9 px-4`}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}

function LoanDetailView({ loan, canEdit, canDelete, canApprove, busy, act, onEdit }: {
  loan: LoanDetail; canEdit: boolean; canDelete: boolean; canApprove: boolean; busy: boolean; act: (fn: () => Promise<{ message: string }>, close?: boolean) => void; onEdit: () => void;
}) {
  const [mode, setMode] = useState<"" | "reject" | "recovery" | "repay" | "delete">("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [paused, setPaused] = useState(loan.IsPaused);
  const [onDate, setOnDate] = useState(today());
  const open = (m: typeof mode) => { setMode(m); setNote(""); setPaused(loan.IsPaused); setAmount(m === "recovery" ? String(loan.Installment) : ""); };
  const live = loan.Status === "Approved" && Number(loan.Outstanding) > 0;
  const submit = () => {
    if (mode === "reject") act(() => decideLoan(loan.LoanId, "reject", note));
    if (mode === "recovery") act(() => changeRecovery(loan.LoanId, { installment: Number(amount), isPaused: paused, reason: note }));
    if (mode === "repay") act(() => repayLoan(loan.LoanId, { amount: Number(amount), onDate, note }));
    if (mode === "delete") act(() => deleteLoan(loan.LoanId), true);
  };
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {([["Amount", inr(loan.Amount)], ["Paid back", inr(loan.Recovered)], ["Left", inr(loan.Outstanding)], ["Each month", `${inr(loan.Installment)}${loan.IsPaused ? " (paused)" : ""}`], ["Given on", day(loan.GivenOn)], ["Recover from", month(loan.RecoverFrom)], ["In open payroll", inr(loan.Planned)], [loan.Status, loan.DecidedByName || "—"]] as const).map(([l, v]) => (
          <div key={l}><dt className={HR_LBL}>{l}</dt><dd className={`mt-0.5 font-semibold ${HR_NUM}`}>{v}</dd></div>
        ))}
      </dl>
      {loan.Remarks && <p className="text-muted-foreground">{loan.Remarks}</p>}
      {mode === "" ? (
        <div className="flex flex-wrap gap-2">
          {canApprove && loan.Status === "Pending" && <><button disabled={busy} onClick={() => act(() => decideLoan(loan.LoanId, "approve"))} className={`${KEY_INK} h-9 px-4`}>Approve</button><button disabled={busy} onClick={() => open("reject")} className={`${KEY_RED} h-9 px-3`}>Reject</button></>}
          {canEdit && loan.Status !== "Approved" && <button disabled={busy} onClick={onEdit} className={`${KEY_LINE} h-9 px-3`}>Edit</button>}
          {canEdit && live && <><button onClick={() => open("recovery")} className={`${KEY_LINE} h-9 px-3`}>Change recovery</button><button onClick={() => open("repay")} className={`${KEY_LINE} h-9 px-3`}>Record repayment</button></>}
          {canDelete && loan.Status !== "Approved" && <button onClick={() => open("delete")} className={`${KEY_RED} h-9 px-3`}>Delete</button>}
        </div>
      ) : (
        <div className="space-y-3 border p-3">
          <p className="font-semibold">{{ reject: "Reject", recovery: "Change recovery", repay: "Money paid back directly", delete: "Delete this record? This can't be undone." }[mode]}</p>
          {(mode === "recovery" || mode === "repay") && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={mode === "repay" ? "Amount (₹)" : "Monthly installment (₹)"}><input type="number" min={1} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className={HR_FIELD} /></Field>
              {mode === "repay" ? <Field label="Paid back on"><DateInput value={onDate} onChange={(e) => setOnDate(e.target.value)} className={HR_FIELD} /></Field>
                : <label className="flex items-center gap-2 sm:pt-6"><input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} />Pause recovery</label>}
            </div>
          )}
          {mode !== "delete" && <Field label={mode === "repay" ? "How it was paid back" : "Reason"}><input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} className={HR_FIELD} /></Field>}
          <div className="flex justify-end gap-2">
            <button disabled={busy} onClick={() => setMode("")} className={`${KEY_LINE} h-9 px-3`}>Cancel</button>
            <button disabled={busy || (mode !== "delete" && !note.trim()) || ((mode === "recovery" || mode === "repay") && !(Number(amount) > 0))} onClick={submit} className={`${mode === "delete" || mode === "reject" ? KEY_RED : KEY_INK} h-9 px-4`}>{busy ? "Working…" : mode === "delete" ? "Delete" : mode === "reject" ? "Reject" : "Save"}</button>
          </div>
        </div>
      )}
      <div>
        <p className={HR_LBL}>Recoveries</p>
        {loan.recoveries.length === 0 ? <p className="mt-1 text-muted-foreground">None yet.</p> : (
          <ul className="mt-1 divide-y border">
            {loan.recoveries.map((r) => (
              <li key={r.RecoveryId} className="flex justify-between gap-3 px-3 py-2">
                <span>{r.PeriodMonth ? `Payroll ${r.PeriodMonth}/${r.PeriodYear}${r.RunStatus === "Locked" ? "" : ` (${r.RunStatus?.toLowerCase()}, not final)`}` : `Paid back on ${day(r.OnDate)}`}{r.Note && <span className="text-muted-foreground"> · {r.Note}</span>}</span>
                <span className={`font-semibold ${HR_NUM}`}>{inr(r.Amount)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">History ({loan.history.length})</summary>
        <ul className="mt-1 space-y-0.5 pl-4">{loan.history.map((h) => <li key={h.LogId}>{new Date(h.At).toLocaleString("en-IN")} · {h.Action}{h.ByName && ` by ${h.ByName}`}{h.Note && ` — ${h.Note}`}</li>)}</ul>
      </details>
    </div>
  );
}

export default function EmployeeLoans() {
  const rights = usePageRights("employee-loan");
  const approver = usePageRights("payroll-approval");
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["employee-loan"], queryFn: getLoans });
  const [openId, setOpenId] = useState<number | null>(null);
  const [form, setForm] = useState<LoanRow | "new" | null>(null);
  const [find, setFind] = useState("");
  const detail = useQuery({ queryKey: ["employee-loan", openId], queryFn: () => getLoan(openId!), enabled: openId !== null });
  // Never sent twice: the app repeats failed saves by default, and a repeated money entry could be recorded twice.
  const m = useMutation({
    retry: false,
    mutationFn: (x: { fn: () => Promise<{ message: string }>; close?: boolean }) => x.fn(),
    onSuccess: (r, x) => { toast.success(r.message); setForm(null); if (x.close) setOpenId(null); qc.invalidateQueries({ queryKey: ["employee-loan"], refetchType: "active" }); qc.invalidateQueries({ queryKey: ["payroll-run-checks"] }); },
    onError: (e: Error) => { toast.error(e.message); },
  });
  const rows = q.data ?? [];
  const live = rows.filter((r) => r.Status === "Approved" && Number(r.Outstanding) > 0);
  const text = find.trim().toLowerCase();
  const shown = rows.filter((r) => !text || `${r.EmployeeName} ${r.EmployeeCode} ${r.LoanId}`.toLowerCase().includes(text));

  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Loans & Advances"]} />
      <HrPayrollShell title="Loans & Advances" subtitle="Money given to employees, recovered each month from their salary" icon={MoneyRecive}
        action={rights.canCreate ? <button onClick={() => setForm("new")} className={`${KEY_INK} h-9 px-4`}>New loan or advance</button> : undefined}>
        {q.isLoading ? <HrSkeleton rows={2} /> : q.isError ? <HrError text={(q.error as Error).message} /> : (
          <div className="space-y-5">
            <HrStatStrip items={[
              { label: "Waiting for approval", value: rows.filter((r) => r.Status === "Pending").length },
              { label: "Being recovered", value: live.length },
              { label: "Still to recover", value: inr(live.reduce((t, r) => t + Number(r.Outstanding), 0)), tone: TONE.blue },
            ]} />
            <div className={hrCard}>
              {rows.length === 0 ? <HrEmpty icon={MoneyRecive} title="No loans or advances yet" text="Add one, get it approved, and Payroll Run deducts the installment every month." /> : (
                <>
                  <div className="px-5 py-2.5" style={{ borderBottom: HR_RULE }}><input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search employee name, code or number…" aria-label="Search loans" className={`${HR_FIELD} sm:w-72`} /></div>
                  <div className="divide-y divide-foreground/15">
                    {shown.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">Nothing matches the search.</p>}
                    {shown.map((r) => {
                      const [label, tone] = stateOf(r);
                      return (
                        <button key={r.LoanId} type="button" onClick={() => setOpenId(r.LoanId)} className="flex w-full flex-wrap items-center gap-x-5 gap-y-1.5 px-5 py-3 text-left hover:bg-primary/5">
                          <span className="w-full sm:w-auto sm:flex-1"><span className="block text-sm font-semibold">{r.EmployeeName}</span><span className={`block text-xs text-muted-foreground ${HR_NUM}`}>{r.EmployeeCode} · {r.LoanType === "Advance" ? "Salary advance" : "Loan"} no. {r.LoanId}</span></span>
                          <span className="text-sm"><span className={`block font-semibold ${HR_NUM}`}>{inr(r.Outstanding)} left</span><span className={`block text-xs text-muted-foreground ${HR_NUM}`}>of {inr(r.Amount)} · {inr(r.Installment)} a month</span></span>
                          <span className="w-28"><SheetMark text={label} tone={tone} /></span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </HrPayrollShell>

      <Dialog open={form !== null} onOpenChange={(v) => { if (!v && !m.isPending) setForm(null); }}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{form === "new" ? "New loan or advance" : "Edit"}</DialogTitle><DialogDescription>It needs approval before anything is deducted from salary.</DialogDescription></DialogHeader>
          {form && <LoanForm loan={form === "new" ? null : form} busy={m.isPending} onCancel={() => setForm(null)} onSave={(b) => m.mutate({ fn: () => saveLoan(form === "new" ? null : form.LoanId, b) })} />}
        </DialogContent>
      </Dialog>
      <Dialog open={openId !== null && form === null} onOpenChange={(v) => { if (!v && !m.isPending) setOpenId(null); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{detail.data ? detail.data.EmployeeName : "Loan"}</DialogTitle><DialogDescription>{detail.data ? `${detail.data.LoanType === "Advance" ? "Salary advance" : "Loan"} no. ${detail.data.LoanId}` : "Loading…"}</DialogDescription></DialogHeader>
          {detail.isError && <p className="text-sm text-destructive">{(detail.error as Error).message}</p>}
          {detail.data && <LoanDetailView key={`${detail.data.LoanId}-${detail.dataUpdatedAt}`} loan={detail.data} canEdit={rights.canEdit} canDelete={rights.canDelete} canApprove={approver.canEdit} busy={m.isPending} act={(fn, close) => m.mutate({ fn, close })} onEdit={() => setForm(detail.data!)} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
