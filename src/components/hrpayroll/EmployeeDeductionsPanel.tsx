// Payroll Run → one employee's Attendance & Leave Deduction Details. Every reason the system found is a checkbox with
// its dates and explanation; nothing is deducted until HR ticks it. HR can override an amount (reason required), add
// other deductions, and see the full audit history. The salary summary recalculates on every change.
import { fmtMinutes } from "@/lib/attendanceFormat";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CalendarX2, Coffee, History, Layers, LogOut, Pencil, Plus, RefreshCw, Sandwich, SquareSlash, Trash2, Wallet, Clock } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  addOtherDeduction, getDeductionAudit, getEmployeeDeductions, refreshEmployeeDeductions, removeOtherDeduction, setDeductionBasis, updateDeduction,
  type DeductionCategory, type DeductionItem, type EmployeeDeductions,
} from "@/api/payrollRunApi";
import { fmtAmount as fmtAmountWith } from "@/lib/format";

const inr = (n: number) => fmtAmountWith(n, { decimals: 2, emptyAsZero: true });
const dt = (s?: string | null) => (s ? new Date(`${s.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" }) : "—");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const META: Record<DeductionCategory, { label: string; icon: React.ElementType; tone: string }> = {
  UnpaidLeave: { label: "A. Unpaid leave", icon: Wallet, tone: "text-red-600" },
  Absent: { label: "B. Absent days", icon: CalendarX2, tone: "text-red-600" },
  HalfDay: { label: "C. Half-day leave", icon: SquareSlash, tone: "text-amber-600" },
  Sandwich: { label: "D. Sandwich leave", icon: Sandwich, tone: "text-amber-600" },
  ExcessBreak: { label: "E. Excess break time", icon: Coffee, tone: "text-orange-600" },
  AutoPunchOut: { label: "F. Auto punch-out (did not punch out)", icon: LogOut, tone: "text-rose-600" },
  Late: { label: "H. Late In (every 3 late days = half day)", icon: Clock, tone: "text-amber-600" },
  Other: { label: "G. Other deduction", icon: Layers, tone: "text-slate-600" },
};

function Table({ head, rows }: { head: string[]; rows: (React.ReactNode)[][] }) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-xs">
        <thead className="bg-muted/50"><tr>{head.map((h) => <th key={h} className="px-2.5 py-1.5 text-left font-semibold whitespace-nowrap">{h}</th>)}</tr></thead>
        <tbody className="divide-y">{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className="px-2.5 py-1.5 align-top">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** The dates and explanation behind one reason. */
function Details({ item, perDay }: { item: DeductionItem; perDay: number }) {
  const d = item.detail ?? {};
  const dates: any[] = d.dates ?? [];
  switch (item.category) {
    case "UnpaidLeave":
      return (
        <div className="space-y-2">
          <Table head={["Date", "Leave type", "Day", "Application", "Own balance before", "Why unpaid", "Days", "Amount"]}
            rows={dates.map((x) => [dt(x.date), x.leaveType, x.dayType, x.application, x.ownBalanceBefore ?? "—", x.reason, x.days, inr(x.days * perDay)])} />
          {!!d.ownBalance?.length && (
            <p className="text-xs text-muted-foreground">Own leave this year: {d.ownBalance.map((b: any) => `${b.type} ${b.used}/${b.entitled} used, ${b.balance} left`).join(" · ")}</p>
          )}
        </div>
      );
    case "Absent":
      return (
        <div className="space-y-2">
          <Table head={["Date", "Punch In / Out", "Leave application", "Reason", "Days", "Amount"]}
            rows={dates.map((x) => [dt(x.date), x.punch, x.leaveApplication, x.reason || "—", x.days, inr(x.days * perDay)])} />
          {d.note && <p className="text-xs text-muted-foreground">{d.note}</p>}
        </div>
      );
    case "HalfDay":
      return (
        <div className="space-y-2">
          <Table head={["Date", "Leave type", "Status", "Covered by own leave", "Unpaid", "Amount"]}
            rows={dates.map((x) => [dt(x.date), x.leaveType, x.status, `${x.paidFromOwnLeave} d`, `${x.unpaid} d`, inr(x.unpaid * perDay)])} />
          <p className="text-xs text-muted-foreground">{d.note}</p>
        </div>
      );
    case "Sandwich":
      return (
        <div className="space-y-2">
          <Table head={["Off day", "Kind", "Leave before", "Leave after", "Leave type", "Covered by own leave", "Unpaid", "Amount"]}
            rows={dates.map((x) => [dt(x.date), x.kind, `${dt(x.leaveBefore)} (#${x.leaveIdBefore})`, `${dt(x.leaveAfter)} (#${x.leaveIdAfter})`, x.leaveType, `${x.paidFromOwnLeave} d`, `${x.unpaid} d`, inr(x.unpaid * perDay)])} />
          <p className="text-xs text-muted-foreground">{d.totalCharged} extra leave day(s) charged under the sandwich rule. {d.note}</p>
        </div>
      );
    case "ExcessBreak":
      return (
        <div className="space-y-2">
          <Table head={["Date", "Break", "Allowed", "Actual", "Extra", "Amount"]}
            rows={dates.map((x) => [dt(x.date), x.breakType, `${x.allowedMinutes} min`, fmtMinutes(x.actualMinutes), fmtMinutes(x.extraMinutes), inr(x.extraMinutes * d.perMinute)])} />
          <p className="text-xs text-muted-foreground">{d.totalExtraMinutes} extra minutes × {inr(d.perMinute)}/min. {d.note}</p>
        </div>
      );
    case "AutoPunchOut":
      return (
        <div className="space-y-2">
          <Table head={["Date", "In / Out", "Hours", "How Out was set", "Employee's reason", "Days", "Amount"]}
            rows={dates.map((x) => [dt(x.date), <>{x.punch}{x.hrCorrected && <span className="block text-muted-foreground">HR corrected</span>}</>, `${x.hours} h`,
              x.howOutWasSet || "—", x.employeeReason || <span className="text-rose-600">Not given yet</span>, x.days, inr(x.days * perDay)])} />
          {d.note && <p className="text-xs text-muted-foreground">{d.note}</p>}
        </div>
      );
    case "Late":
      return (
        <div className="space-y-2">
          <Table head={["#", "Date", "Punch In", "Shift", "Grace", "Late by", "Days", "Amount"]}
            rows={dates.map((x) => [x.count, dt(x.date), x.punchIn, x.shift, `${x.graceMinutes} min`, fmtMinutes(x.lateMinutes), x.days || "—", x.days ? inr(x.days * perDay) : "—"])} />
          {d.note && <p className="text-xs text-muted-foreground">{d.note}</p>}
        </div>
      );
    default:
      return (
        <div className="text-xs space-y-1">
          <p><b>HR remarks:</b> {item.remarks || "—"}</p>
          {d.supportingDetails && <p><b>Supporting details:</b> {d.supportingDetails}</p>}
        </div>
      );
  }
}

function ReasonCard({ item, perDay, locked, onToggle, onOverride, onRemove, busy }: {
  item: DeductionItem; perDay: number; locked: boolean; busy: boolean;
  onToggle: (v: boolean) => void; onOverride: (amount: number | null, reason: string) => void; onRemove: (reason: string) => void;
}) {
  const m = META[item.category];
  const Icon = m.icon;
  const [edit, setEdit] = useState(false);
  const [amt, setAmt] = useState(String(item.overrideAmount ?? item.amount));
  const [why, setWhy] = useState("");
  const qty = item.category === "ExcessBreak" ? fmtMinutes(item.minutes) : item.category === "Other" ? "—" : `${item.days} day(s)`;
  return (
    <div className={cn("rounded-xl border transition-colors", item.selected ? "border-destructive/60 bg-destructive/[0.04]" : "bg-card")}>
      <label className={cn("flex items-start gap-3 p-4", !locked && "cursor-pointer")}>
        <Checkbox checked={item.selected} disabled={locked || busy} onCheckedChange={(v) => onToggle(v === true)} className="mt-1" aria-label={`Apply ${m.label}`} />
        <div className="flex-1 min-w-0">
          <p className={cn("text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5", m.tone)}><Icon className="h-3.5 w-3.5" />{m.label}</p>
          <p className="font-semibold mt-0.5">{item.title}</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Affected: <b>{qty}</b> · Calculated: <b>{inr(item.amount)}</b>
            {item.overrideAmount != null && <> · <span className="text-orange-600 font-semibold">Overridden to {inr(item.overrideAmount)}</span> — {item.overrideReason}</>}
          </p>
        </div>
        <div className="text-right shrink-0">
          <p className={cn("text-lg font-bold tabular-nums", item.selected ? "text-destructive" : "text-muted-foreground line-through decoration-1")}>{inr(item.effective)}</p>
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{item.selected ? "deducted" : "not applied"}</p>
        </div>
      </label>
      <div className="px-4 pb-4 pl-11 space-y-3">
        <Details item={item} perDay={perDay} />
        {!locked && (
          <div className="flex flex-wrap items-end gap-2">
            {!edit ? (
              <>
                <Button size="sm" variant="outline" onClick={() => setEdit(true)}><Pencil className="h-3.5 w-3.5 mr-1" />Override amount</Button>
                {item.overrideAmount != null && (
                  <Button size="sm" variant="ghost" onClick={() => { const r = window.prompt("Reason for going back to the calculated amount:"); if (r?.trim()) onOverride(null, r.trim()); }}>Use calculated</Button>
                )}
                {item.category === "Other" && (
                  <Button size="sm" variant="ghost" className="text-destructive" onClick={() => { const r = window.prompt("Reason for removing this deduction:"); if (r?.trim()) onRemove(r.trim()); }}>
                    <Trash2 className="h-3.5 w-3.5 mr-1" />Remove
                  </Button>
                )}
              </>
            ) : (
              <>
                <label className="text-xs">Amount (₹)<input type="number" min={0} step="0.01" value={amt} onChange={(e) => setAmt(e.target.value)} className="block mt-1 w-32 rounded-md border bg-background px-2 py-1.5 text-sm" /></label>
                <label className="text-xs flex-1 min-w-[200px]">Reason (required)<input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why this amount?" className="block mt-1 w-full rounded-md border bg-background px-2 py-1.5 text-sm" /></label>
                <Button size="sm" disabled={!why.trim() || amt === "" || busy} onClick={() => { onOverride(Number(amt), why.trim()); setEdit(false); setWhy(""); }}>Save override</Button>
                <Button size="sm" variant="ghost" onClick={() => setEdit(false)}>Cancel</Button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function EmployeeDeductionsPanel({ runId, employeeId, open, onOpenChange, canEdit }: { runId: number; employeeId: number | null; open: boolean; onOpenChange: (v: boolean) => void; canEdit: boolean }) {
  const qc = useQueryClient();
  const key = ["payroll-deductions", runId, employeeId];
  const q = useQuery({ queryKey: key, queryFn: () => getEmployeeDeductions(runId, employeeId!), enabled: open && !!employeeId });
  const audit = useQuery({ queryKey: ["payroll-deductions-audit", runId, employeeId], queryFn: () => getDeductionAudit(runId, employeeId!), enabled: open && !!employeeId });
  const [showAudit, setShowAudit] = useState(false);
  const [other, setOther] = useState({ reason: "", remarks: "", amount: "", details: "" });
  const [addOpen, setAddOpen] = useState(false);

  const done = (data: EmployeeDeductions) => {
    qc.setQueryData(key, data);
    qc.invalidateQueries({ queryKey: ["payroll-deductions-audit", runId, employeeId] });
    qc.invalidateQueries({ queryKey: ["payroll-run"] }); qc.invalidateQueries({ queryKey: ["payroll-run-checks"] });
  };
  // Never sent twice: the app repeats failed saves by default, and a repeated money entry could be recorded twice.
  const m = useMutation({ retry: false, mutationFn: (fn: () => Promise<EmployeeDeductions>) => fn(), onSuccess: done, onError: (e: Error) => toast.error(e.message) });
  const basis = useMutation({
    retry: false,
    mutationFn: (b: { perDayBasis: string; workHoursPerDay: number }) => setDeductionBasis(runId, b),
    onSuccess: () => { toast.success("Per-day basis updated for the whole run"); qc.invalidateQueries({ queryKey: ["payroll-deductions"] }); qc.invalidateQueries({ queryKey: ["payroll-run"] }); qc.invalidateQueries({ queryKey: ["payroll-run-checks"] }); audit.refetch(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const d = q.data;
  const locked = !canEdit || d?.run.status === "Locked" || d?.run.status === "Approved";
  const s = d?.summary;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-3xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Attendance &amp; Leave Deduction Details</SheetTitle>
          <SheetDescription>
            {d ? <>{d.employee.name} ({d.employee.code}) · {MONTHS[d.run.month - 1]} {d.run.year}{d.run.status === "Locked" && " · locked"}</> : "Loading…"}
          </SheetDescription>
        </SheetHeader>

        {q.isError && <p className="mt-4 text-sm text-destructive">{(q.error as Error).message}</p>}
        {d && (
          <div className="mt-5 space-y-5">
            {/* Rate basis */}
            <div className="rounded-xl border bg-muted/30 p-4 flex flex-wrap items-end gap-3">
              <div className="flex-1 min-w-[220px] text-xs text-muted-foreground">
                One day = gross {inr(s!.gross)} ÷ {d.rates.basisDays} = <b className="text-foreground">{inr(d.rates.perDay)}</b>
                {" "}· one minute = {inr(d.rates.perMinute)} ({d.run.workHoursPerDay} h day). Applies to the whole run.
              </div>
              <label className="text-xs">Per-day basis
                <select disabled={locked || basis.isPending} value={d.run.perDayBasis} onChange={(e) => basis.mutate({ perDayBasis: e.target.value, workHoursPerDay: d.run.workHoursPerDay })}
                  className="block mt-1 rounded-md border bg-background px-2 py-1.5 text-sm">
                  <option value="MonthDays">Days in month ({d.rates.daysInMonth})</option><option value="30">30 days</option><option value="26">26 days</option>
                </select>
              </label>
              <label className="text-xs">Work hours / day
                <input type="number" min={1} max={24} step={0.5} disabled={locked || basis.isPending} defaultValue={d.run.workHoursPerDay}
                  onBlur={(e) => Number(e.target.value) !== d.run.workHoursPerDay && basis.mutate({ perDayBasis: d.run.perDayBasis, workHoursPerDay: Number(e.target.value) })}
                  className="block mt-1 w-24 rounded-md border bg-background px-2 py-1.5 text-sm" />
              </label>
              {!locked && <Button size="sm" variant="outline" disabled={m.isPending} onClick={() => m.mutate(() => refreshEmployeeDeductions(runId, d.employee.id))}><RefreshCw className="h-3.5 w-3.5 mr-1" />Re-check attendance</Button>}
            </div>

            {/* Reasons */}
            <div>
              <p className="text-sm font-semibold mb-1">Deduction reasons found <span className="text-muted-foreground font-normal">— tick the ones that apply; only ticked reasons reduce the salary.</span></p>
              {d.items.length === 0 && <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No unpaid leave, absence, half day, sandwich leave or excess break found for this month.</p>}
              <div className="space-y-3 mt-2">
                {d.items.map((it) => (
                  <ReasonCard key={it.id} item={it} perDay={d.rates.perDay} locked={locked} busy={m.isPending}
                    onToggle={(v) => m.mutate(() => updateDeduction(runId, it.id, { selected: v }))}
                    onOverride={(amount, reason) => m.mutate(() => updateDeduction(runId, it.id, { overrideAmount: amount, overrideReason: reason }))}
                    onRemove={(reason) => m.mutate(() => removeOtherDeduction(runId, it.id, reason))} />
                ))}
              </div>
              {!locked && (
                addOpen ? (
                  <div className="mt-3 rounded-xl border p-4 grid gap-2 sm:grid-cols-2">
                    <p className="sm:col-span-2 text-[11px] font-semibold uppercase tracking-wider text-slate-600">F. Other deduction</p>
                    <label className="text-xs">Deduction reason *<input value={other.reason} onChange={(e) => setOther({ ...other, reason: e.target.value })} className="block mt-1 w-full rounded-md border bg-background px-2 py-1.5 text-sm" /></label>
                    <label className="text-xs">Amount (₹) *<input type="number" min={0} step="0.01" value={other.amount} onChange={(e) => setOther({ ...other, amount: e.target.value })} className="block mt-1 w-full rounded-md border bg-background px-2 py-1.5 text-sm" /></label>
                    <label className="text-xs sm:col-span-2">HR remarks *<input value={other.remarks} onChange={(e) => setOther({ ...other, remarks: e.target.value })} className="block mt-1 w-full rounded-md border bg-background px-2 py-1.5 text-sm" /></label>
                    <label className="text-xs sm:col-span-2">Supporting details<textarea rows={2} value={other.details} onChange={(e) => setOther({ ...other, details: e.target.value })} className="block mt-1 w-full rounded-md border bg-background px-2 py-1.5 text-sm" /></label>
                    <div className="sm:col-span-2 flex gap-2">
                      <Button size="sm" disabled={!other.reason.trim() || !other.remarks.trim() || !(Number(other.amount) > 0) || m.isPending}
                        onClick={() => m.mutate(() => addOtherDeduction(runId, d.employee.id, { reason: other.reason.trim(), remarks: other.remarks.trim(), amount: Number(other.amount), details: other.details.trim() }), { onSuccess: () => { setOther({ reason: "", remarks: "", amount: "", details: "" }); setAddOpen(false); } })}>
                        Add deduction
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setAddOpen(false)}>Cancel</Button>
                    </div>
                  </div>
                ) : <Button size="sm" variant="outline" className="mt-3" onClick={() => setAddOpen(true)}><Plus className="h-3.5 w-3.5 mr-1" />Add other deduction</Button>
              )}
            </div>

            {/* Summary */}
            <div className="rounded-xl border overflow-hidden">
              <p className="px-4 py-2.5 bg-muted/50 text-sm font-semibold">Salary calculation summary</p>
              <dl className="divide-y text-sm">
                {([
                  ["Gross salary", s!.gross, ""],
                  ["Salary structure and loan deductions", s!.structureDeduction, "-"],
                  ["Unpaid leave deduction", s!.unpaidLeave, "-"],
                  ["Absent days deduction", s!.absent, "-"],
                  ["Half-day leave deduction", s!.halfDay, "-"],
                  ["Sandwich leave deduction", s!.sandwich, "-"],
                  ["Excess break deduction", s!.excessBreak, "-"],
                  ["Auto punch-out deduction", s!.autoPunchOut ?? 0, "-"],
                  ["Late in deduction", s!.late ?? 0, "-"],
                  ["Other selected deductions", s!.other, "-"],
                ] as const).map(([l, v, sign]) => (
                  <div key={l} className="flex justify-between px-4 py-2"><dt className="text-muted-foreground">{l}</dt><dd className={cn("tabular-nums", sign && v ? "text-destructive" : "")}>{sign && v ? "− " : ""}{inr(v)}</dd></div>
                ))}
                <div className="flex justify-between px-4 py-2 font-semibold"><dt>Total deduction</dt><dd className="tabular-nums text-destructive">− {inr(s!.totalDeduction)}</dd></div>
                <div className="flex justify-between px-4 py-3 bg-primary/5 text-base font-bold"><dt>Final net salary</dt><dd className="tabular-nums">{inr(s!.net)}</dd></div>
              </dl>
            </div>

            {/* Audit */}
            <div>
              <Button size="sm" variant="ghost" onClick={() => setShowAudit((v) => !v)}><History className="h-3.5 w-3.5 mr-1" />{showAudit ? "Hide" : "Show"} change history ({audit.data?.length ?? 0})</Button>
              {showAudit && (
                <div className="mt-2">
                  {!audit.data?.length ? <p className="text-xs text-muted-foreground">No changes yet.</p> : (
                    <Table head={["When", "Who", "Reason type", "Action", "From → To", "Why"]}
                      rows={audit.data.map((a) => [new Date(a.ChangedAt).toLocaleString("en-IN"), a.ChangedByName || "—", a.Category || "—", a.Action, `${a.OldValue ?? "—"} → ${a.NewValue ?? "—"}`, a.Reason || "—"])} />
                  )}
                </div>
              )}
            </div>
            {d.run.status === "Locked" && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><AlertTriangle className="h-3.5 w-3.5" />This run is locked — deductions can no longer be changed.</p>}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
