import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { HrStepHead, hrCard, HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import type { SalaryDue, SalaryDueMonth } from "@/api/employeeMasterApi";
import { DEDUCTION_LABEL } from "@/api/payrollRunApi";
import { fmtRupees as inr } from "@/lib/format";

export const showDay = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const short = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
export const showMonth = (y: number, m: number) => new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const sum = (l: { amount: number }[]) => l.reduce((t, x) => t + x.amount, 0);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

function Row({ label, note, value, bold }: { label: React.ReactNode; note?: string; value: number; bold?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 px-3 py-2 ${bold ? "font-bold" : ""}`}>
      <span className="min-w-0">{label}{note && <span className="block text-xs font-normal text-muted-foreground">{note}</span>}</span>
      <span className={`shrink-0 ${HR_NUM} ${value < 0 ? "text-destructive" : ""}`}>{value < 0 ? "− " : ""}{inr(Math.abs(value))}</span>
    </div>
  );
}

/** Unpaid salary of a period: the total first, then how each month is made up. */
export function SalaryDueView({ data, attendance }: { data: SalaryDue; attendance: boolean }) {
  // Ticked deductions; missed punch-outs start unticked because HR checks them first.
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const months = data.months.filter((m): m is SalaryDueMonth => !("skipped" in m));
  const skipped = data.months.flatMap((m) => ("skipped" in m ? [m] : []));
  const key = (m: SalaryDueMonth, c: string) => `${m.year}-${m.month}-${c}`;
  const isOn = (m: SalaryDueMonth, c: string) => ticks[key(m, c)] ?? c !== "AutoPunchOut";
  const cut = (m: SalaryDueMonth) => (attendance ? sum(m.items.filter((i) => isOn(m, i.category))) : 0);
  const net = (m: SalaryDueMonth) => m.net + sum(m.extras) - sum(m.recoveries) - cut(m);
  const add = (f: (m: SalaryDueMonth) => number) => months.reduce((t, m) => t + f(m), 0);
  const total = add(net), found = add((m) => sum(m.items));
  if (!months.length) return <div className={`${hrCard} p-5 text-sm`}>{data.message ?? skipped[0]?.skipped ?? "Nothing to calculate for these dates."}</div>;
  return (
    <div className="space-y-5">
      <div className={`${hrCard} p-5`}>
        <HrStepHead n={2} title={`${data.employee}: ${showDay(data.from)} to ${showDay(data.to)}`} hint={`${plural(add((m) => m.days), "day")} of unpaid salary${months.length > 1 ? ` in ${months.length} months` : ""}`} />
        <div className="border divide-y text-sm">
          <Row label="Salary earned" value={add((m) => m.gross)} />
          {add((m) => sum(m.extras)) > 0 && <Row label="Overtime, incentives and arrears" value={add((m) => sum(m.extras))} />}
          {add((m) => m.structureDeduction) > 0 && <Row label="Salary structure deductions" value={-add((m) => m.structureDeduction)} />}
          {add((m) => sum(m.recoveries)) > 0 && <Row label="Loan and other recoveries" value={-add((m) => sum(m.recoveries))} />}
          {attendance && <Row label="Attendance deduction" value={-add(cut)} />}
          <Row bold label={`Net salary up to ${showDay(data.to)}`} value={total} />
        </div>
        {!attendance && found > 0 && <p role="status" className="mt-3 text-sm text-destructive">Attendance is not deducted yet: {inr(found)} was found. Press <b>Attendance deduction</b> to include it.</p>}
        <p className="mt-3 text-xs text-muted-foreground">Nothing is saved here. Salaries are paid through Payroll Run.</p>
      </div>

      {months.map((m) => (
        <div key={`${m.year}-${m.month}`} className={`${hrCard} p-5`}>
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pb-3" style={{ borderBottom: HR_RULE }}>
            <h3 className="font-heading text-lg font-bold">{showMonth(m.year, m.month)}</h3>
            <p className="text-sm text-muted-foreground">{m.days === m.monthDays ? `Whole month (${m.days} days)` : `${short(m.from)} to ${short(m.to)}: ${m.days} of ${m.monthDays} days`}</p>
          </div>
          {m.warnings.map((w) => <p key={w} role="alert" className="mb-3 border border-destructive bg-destructive/5 px-3 py-2 text-sm text-destructive">{w}</p>)}
          {m.salaryChanges.length > 0 && <p className="mb-3 text-sm text-muted-foreground">Salary changed on {m.salaryChanges.map(short).join(" and ")}. Each part is at its own rate.</p>}
          <p className="mb-2 text-xs text-muted-foreground">Full month's salary {inr(m.fullGross)} · one day {inr(m.perDay)}</p>
          <div className="border divide-y text-sm">
            {m.lines.filter((l) => l.HeadType === "Earning").map((l) => <Row key={l.DeductionAdditionId} label={l.HeadName} value={l.Amount} />)}
            {m.extras.map((x) => <Row key={x.title} label={x.title} value={x.amount} />)}
            {m.lines.filter((l) => l.HeadType === "Deduction").map((l) => <Row key={l.DeductionAdditionId} label={l.HeadName} value={-l.Amount} />)}
            {m.recoveries.map((x) => <Row key={x.title} label={x.title} value={-x.amount} />)}
            {attendance && m.items.map((i) => (
              <label key={i.category} className="flex cursor-pointer items-start gap-3 px-3 py-2">
                <Checkbox className="mt-0.5" checked={isOn(m, i.category)} onCheckedChange={(v) => setTicks((t) => ({ ...t, [key(m, i.category)]: v === true }))} />
                <span className="min-w-0 flex-1">{DEDUCTION_LABEL[i.category]} · {i.minutes ? `${i.minutes} min` : plural(i.days, "day")}<span className="block text-xs text-muted-foreground">{i.dates.map(short).join(", ")}</span></span>
                <span className={`shrink-0 ${HR_NUM} ${isOn(m, i.category) ? "text-destructive" : "text-muted-foreground line-through"}`}>− {inr(i.amount)}</span>
              </label>
            ))}
            {attendance && m.items.length === 0 && <p className="px-3 py-2 text-muted-foreground">No attendance deduction for these days.</p>}
            <Row bold label="Net salary" value={net(m)} />
          </div>
          {m.employer > 0 && <p className="mt-3 text-xs text-muted-foreground"><span className={HR_LBL}>Paid by the company</span> Employer contributions {inr(m.employer)}, not part of the net salary.</p>}
          {m.extrasWaiting > 0 && <p className="mt-2 text-xs text-destructive">{plural(m.extrasWaiting, "overtime or incentive record")} still waiting for approval, not counted.</p>}
        </div>
      ))}
      {skipped.map((m) => <p key={`${m.year}-${m.month}`} className="text-sm text-muted-foreground">{showMonth(m.year, m.month)}: {m.skipped}</p>)}
    </div>
  );
}
