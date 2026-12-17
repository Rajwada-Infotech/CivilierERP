// Attendance Records → HR tools:
//   Week off (manual): mark dates as Week off — or a normal week off as a Working day — for one or many employees.
//   Bulk attendance: add the same In / Out on every working day of a range for many employees, after a preview that
//   lists what is added and what is skipped (week off, holiday, leave, already recorded, before joining, future).
import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HR_FIELD, HR_HEAD, HR_LBL } from "@/components/hrpayroll/HrUi";
import {
  applyBulkAttendance, getHrFilterOptions, getWeekOffOverrides, previewBulkAttendance, removeWeekOffOverride, setWeekOffOverride, type BulkPlan,
} from "@/api/employeeAttendanceApi";
import { todayIstDate } from "@/lib/attendanceFormat";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", weekday: "short" });
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Many employees: search, tick, "all shown". */
function EmployeePicker({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  const { data } = useQuery({ queryKey: ["hr-attendance", "filters"], queryFn: getHrFilterOptions, staleTime: 5 * 60_000 });
  const [q, setQ] = useState("");
  const list = useMemo(() => (data?.employees ?? []).filter((e) => `${e.label} ${e.code}`.toLowerCase().includes(q.trim().toLowerCase())), [data, q]);
  const on = new Set(value);
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className={HR_LBL}>Employees · {value.length} chosen</span>
        <span className="flex gap-3 text-xs">
          <button type="button" className="underline" onClick={() => onChange([...new Set([...value, ...list.map((e) => e.id)])])}>Tick all shown</button>
          <button type="button" className="underline" onClick={() => onChange([])}>Clear</button>
        </span>
      </div>
      <input className={`${HR_FIELD} mt-1`} placeholder="Search name or code" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="mt-1 max-h-44 overflow-y-auto border border-foreground/20 divide-y divide-foreground/10">
        {list.map((e) => (
          <label key={e.id} className="flex items-center gap-2 px-2 py-1.5 text-sm cursor-pointer hover:bg-primary/5">
            <input type="checkbox" checked={on.has(e.id)} onChange={(ev) => onChange(ev.target.checked ? [...value, e.id] : value.filter((x) => x !== e.id))} />
            <span>{e.label}</span><span className="text-xs text-muted-foreground">{e.code}</span>
          </label>
        ))}
        {!list.length && <p className="px-2 py-2 text-xs text-muted-foreground">No employees match.</p>}
      </div>
    </div>
  );
}

export function WeekOffDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const today = todayIstDate();
  const [ids, setIds] = useState<number[]>([]);
  const [kind, setKind] = useState<"Off" | "Working">("Off");
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [wd, setWd] = useState<number[]>([]);
  const [reason, setReason] = useState("");
  const list = useQuery({ queryKey: ["hr-attendance", "week-off"], queryFn: () => getWeekOffOverrides({ from: shift(today, -30), to: shift(today, 90) }) });
  const done = () => { qc.invalidateQueries({ queryKey: ["hr-attendance"] }); };
  const save = useMutation({
    mutationFn: () => setWeekOffOverride({ employeeIds: ids, from, to, weekdays: wd, kind, reason }),
    onSuccess: (r) => {
      toast.success(`${r.set} day(s) saved.${r.skipped.length ? ` ${r.skipped.length} skipped (punched that day).` : ""}`);
      setReason(""); done();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const del = useMutation({ mutationFn: (x: { e: number; d: string }) => removeWeekOffOverride(x.e, x.d), onSuccess: () => { toast.success("Back to the normal week off."); done(); }, onError: (e: Error) => toast.error(e.message) });
  const ok = ids.length > 0 && from && to && to >= from && reason.trim().length >= 3;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sheet-frame max-w-3xl max-h-[90vh] overflow-y-auto" style={{ margin: 0 }}>
        <DialogHeader><DialogTitle className={HR_HEAD}>Week off — set by HR</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground">Wins over the employee's normal (fixed or chosen) week off for those dates. Calendar, absent counts, payroll and leave follow it.</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <EmployeePicker value={ids} onChange={setIds} />
          <div className="space-y-3">
            <div className="flex gap-2">
              {(["Off", "Working"] as const).map((k) => (
                <button key={k} type="button" onClick={() => setKind(k)} className={`flex-1 h-9 text-xs font-semibold border ${kind === k ? "bg-foreground text-card border-foreground" : "border-foreground/40"}`}>
                  {k === "Off" ? "Mark as Week off" : "Mark as Working day"}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label><span className={HR_LBL}>From</span><input type="date" className={`${HR_FIELD} mt-1`} value={from} onChange={(e) => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} /></label>
              <label><span className={HR_LBL}>To</span><input type="date" className={`${HR_FIELD} mt-1`} value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
            </div>
            <div>
              <span className={HR_LBL}>Only these weekdays (none ticked = every date)</span>
              <div className="flex flex-wrap gap-1 mt-1">
                {DOW.map((n, i) => (
                  <button key={n} type="button" onClick={() => setWd(wd.includes(i) ? wd.filter((x) => x !== i) : [...wd, i])}
                    className={`h-8 w-11 text-xs border ${wd.includes(i) ? "bg-foreground text-card border-foreground" : "border-foreground/30"}`}>{n}</button>
                ))}
              </div>
            </div>
            <label className="block"><span className={HR_LBL}>Reason</span>
              <input className={`${HR_FIELD} mt-1`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Worked on Sunday — off moved to Tuesday" /></label>
            <button type="button" disabled={!ok || save.isPending} onClick={() => save.mutate()} className="h-9 px-4 text-xs font-semibold bg-foreground text-card disabled:opacity-40 inline-flex items-center gap-1.5">
              {save.isPending && <Loader2 size={13} className="animate-spin" />} Save for {ids.length} employee(s)
            </button>
          </div>
        </div>
        <div className="mt-4">
          <p className={HR_LBL}>Set by HR — last 30 days and next 90</p>
          {!list.data?.enabled ? <p className="text-xs text-muted-foreground mt-1">{list.isLoading ? "Loading…" : "Not set up on the server yet (migration 773)."}</p> : (
            <div className="overflow-x-auto mt-1"><table className="w-full text-sm min-w-[520px]">
              <tbody className="divide-y divide-foreground/10">
                {list.data.rows.map((r) => (
                  <tr key={`${r.employeeId}:${r.date}`}>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{fmtDay(r.date)}</td>
                    <td className="py-1.5 pr-3">{r.employeeName} <span className="text-xs text-muted-foreground">{r.employeeCode}</span></td>
                    <td className={`py-1.5 pr-3 font-semibold ${r.kind === "Off" ? "text-sky-700 dark:text-sky-400" : "text-emerald-700 dark:text-emerald-400"}`}>{r.kind === "Off" ? "Week off" : "Working day"}</td>
                    <td className="py-1.5 pr-3 text-xs text-muted-foreground">{r.reason}{r.setBy ? ` — ${r.setBy}` : ""}</td>
                    <td className="py-1.5 text-right"><button type="button" title="Remove (back to normal)" onClick={() => del.mutate({ e: r.employeeId, d: r.date })} className="text-destructive"><Trash2 size={14} /></button></td>
                  </tr>
                ))}
                {!list.data.rows.length && <tr><td className="py-2 text-xs text-muted-foreground">None set.</td></tr>}
              </tbody>
            </table></div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function BulkAttendanceDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const today = todayIstDate();
  const [ids, setIds] = useState<number[]>([]);
  const [from, setFrom] = useState(shift(today, -6));
  const [to, setTo] = useState(shift(today, -1));
  const [inT, setInT] = useState("10:00");
  const [outT, setOutT] = useState("19:00");
  const [reason, setReason] = useState("");
  const [plan, setPlan] = useState<BulkPlan | null>(null);
  const body = { employeeIds: ids, from, to, inTime: inT, outTime: outT };
  const preview = useMutation({ mutationFn: () => previewBulkAttendance(body), onSuccess: setPlan, onError: (e: Error) => toast.error(e.message) });
  const apply = useMutation({
    mutationFn: () => applyBulkAttendance({ ...body, reason }),
    onSuccess: (r) => {
      toast.success(`${r.added} day(s) added.${r.failed.length ? ` ${r.failed.length} failed.` : ""}`);
      if (r.failed.length) toast.error(r.failed.slice(0, 3).map((f) => `${f.employeeName} ${f.date}: ${f.why}`).join(" · "));
      qc.invalidateQueries({ queryKey: ["hr-attendance"] });
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const change = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPlan(null); };
  const ok = ids.length > 0 && from && to >= from && inT && outT > inT;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sheet-frame max-w-3xl max-h-[90vh] overflow-y-auto" style={{ margin: 0 }}>
        <DialogHeader><DialogTitle className={HR_HEAD}>Bulk attendance</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground">Adds the same In / Out on every working day of the range. Week offs, holidays, approved leave, days already recorded, days before joining and future days are skipped.</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <EmployeePicker value={ids} onChange={change(setIds)} />
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <label><span className={HR_LBL}>From</span><input type="date" max={today} className={`${HR_FIELD} mt-1`} value={from} onChange={(e) => change(setFrom)(e.target.value)} /></label>
              <label><span className={HR_LBL}>To</span><input type="date" max={today} min={from} className={`${HR_FIELD} mt-1`} value={to} onChange={(e) => change(setTo)(e.target.value)} /></label>
              <label><span className={HR_LBL}>In</span><input type="time" className={`${HR_FIELD} mt-1`} value={inT} onChange={(e) => change(setInT)(e.target.value)} /></label>
              <label><span className={HR_LBL}>Out</span><input type="time" className={`${HR_FIELD} mt-1`} value={outT} onChange={(e) => change(setOutT)(e.target.value)} /></label>
            </div>
            <button type="button" disabled={!ok || preview.isPending} onClick={() => preview.mutate()} className="h-9 px-4 text-xs font-semibold border border-foreground disabled:opacity-40 inline-flex items-center gap-1.5">
              {preview.isPending && <Loader2 size={13} className="animate-spin" />} Preview
            </button>
          </div>
        </div>
        {plan && (
          <div className="mt-4 space-y-3">
            <p className="text-sm"><b>{plan.total}</b> day(s) will be added for {plan.plan.filter((p) => p.add.length).length} employee(s), {plan.inTime}–{plan.outTime}.</p>
            <div className="max-h-64 overflow-y-auto border border-foreground/20 divide-y divide-foreground/10">
              {plan.plan.map((p) => (
                <div key={p.employeeId} className="px-3 py-2 text-xs">
                  <p className="text-sm"><b>{p.employeeName}</b> <span className="text-muted-foreground">{p.employeeCode}</span> · <span className="text-emerald-700 dark:text-emerald-400 font-semibold">{p.add.length} to add</span></p>
                  {p.add.length > 0 && <p className="text-muted-foreground">Adds: {p.add.map(fmtDay).join(", ")}</p>}
                  {p.skip.length > 0 && <p className="text-muted-foreground">Skips: {p.skip.map((s) => `${fmtDay(s.date)} (${s.why})`).join(", ")}</p>}
                </div>
              ))}
            </div>
            <label className="block"><span className={HR_LBL}>Reason (saved on every day)</span>
              <input className={`${HR_FIELD} mt-1`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Attendance app not working 1–7 Dec, manager confirmed" /></label>
            <button type="button" disabled={!plan.total || reason.trim().length < 5 || apply.isPending} onClick={() => apply.mutate()}
              className="h-9 px-4 text-xs font-semibold bg-foreground text-card disabled:opacity-40 inline-flex items-center gap-1.5">
              {apply.isPending && <Loader2 size={13} className="animate-spin" />} Add {plan.total} day(s)
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
