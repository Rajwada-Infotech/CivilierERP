import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { HrStepHead, hrCard, HR_NUM } from "@/components/hrpayroll/HrUi";
import type { AttendancePreview } from "@/api/employeeMasterApi";
import { DEDUCTION_LABEL, partMonthLabel } from "@/api/payrollRunApi";
import { fmtRupees as inr } from "@/lib/format";

const day = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });

/** What attendance & leave would take off one employee's month. Ticks only change the figures shown here. */
export function AttendancePreviewCard({ data, step }: { data: AttendancePreview; step: number }) {
  const [off, setOff] = useState<string[]>(["AutoPunchOut"]); // HR checks missed punch-outs first
  const cut = data.items.filter((i) => !off.includes(i.category)).reduce((t, i) => t + i.amount, 0);
  const extra = data.extras.reduce((t, x) => t + x.amount, 0);
  const loans = data.recoveries.reduce((t, x) => t + x.amount, 0);
  const net = data.net + extra - cut - loans;
  const month = new Date(Date.UTC(data.year, data.month - 1, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  const part = partMonthLabel(data.paidFrom, data.paidTo);
  return (
    <div className={`${hrCard} p-5`}>
      <HrStepHead n={step} title={`Month's salary — ${month}`} hint={[`One day = ${inr(data.perDay)}`, part, data.salaryChanges.length ? `Salary changed on ${data.salaryChanges.map(day).join(" and ")}` : null].filter(Boolean).join(" · ")} />
      {data.items.length === 0 ? (
        <p className="border border-dashed p-5 text-center text-sm text-muted-foreground">No attendance deduction for this month.</p>
      ) : (
        <div className="border divide-y">
          {data.items.map((i) => (
            <label key={i.category} className="flex cursor-pointer items-start gap-3 px-3 py-2.5">
              <Checkbox className="mt-0.5" checked={!off.includes(i.category)} onCheckedChange={(v) => setOff(v === true ? off.filter((c) => c !== i.category) : [...off, i.category])} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{DEDUCTION_LABEL[i.category]} <span className="font-normal text-muted-foreground">· {i.minutes ? `${i.minutes} min` : `${i.days} day${i.days === 1 ? "" : "s"}`}</span></span>
                <span className="block text-xs text-muted-foreground">{i.dates.map(day).join(", ")}</span>
              </span>
              <span className={`text-sm font-semibold ${HR_NUM}`}>{inr(i.amount)}</span>
            </label>
          ))}
        </div>
      )}
      <dl className="mt-4 border divide-y text-sm">
        {([["Salary for the month", data.gross], ...data.extras.map((x) => [x.title, x.amount] as const), ["Salary structure deductions", -data.structureDeduction], ["Attendance deduction", -cut], ...data.recoveries.map((x) => [x.title, -x.amount] as const)] as [string, number][]).map(([l, v], i) => (
          <div key={i} className="flex justify-between px-3 py-2"><dt className="text-muted-foreground">{l}</dt><dd className={`${HR_NUM} ${v < 0 ? "text-destructive" : ""}`}>{v < 0 ? "− " : ""}{inr(Math.abs(v))}</dd></div>
        ))}
        <div className="flex justify-between px-3 py-2.5 font-bold"><dt>Net salary</dt><dd className={`${HR_NUM} ${net < 0 ? "text-destructive" : ""}`}>{net < 0 ? "− " : ""}{inr(Math.abs(net))}</dd></div>
      </dl>
      {data.extrasWaiting > 0 && <p className="mt-3 text-xs text-destructive">{data.extrasWaiting} overtime / incentive record{data.extrasWaiting === 1 ? " is" : "s are"} still pending approval and not counted.</p>}
      <p className="mt-3 text-xs text-muted-foreground">Preview only — nothing is saved. To really deduct, use <b>Attendance deduction</b> in Payroll Run.</p>
    </div>
  );
}
