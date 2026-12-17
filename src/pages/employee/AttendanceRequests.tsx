// My Attendance: ask HR to add a day I forgot to punch or correct a wrong In / Out time, and ask for comp-off for a
// week off / holiday I worked. HR decides on Attendance Records; the answer comes as a notification.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Clock4 } from "lucide-react";
import { toast } from "sonner";
import { getPortalCompOff, getPortalCorrections, sendPortalCompOff, sendPortalCorrection, type CompOffDay } from "@/api/employeePortalApi";
import { Card, Mark, fieldCls, fmtDate, isViewOnly, keyInk, keyLine, labelCls } from "./employeeUi";

const yesterday = () => new Date(Date.now() + 330 * 60_000 - 86_400_000).toISOString().slice(0, 10);
const minDay = () => new Date(Date.now() + 330 * 60_000 - 60 * 86_400_000).toISOString().slice(0, 10);

export function CorrectionRequests() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["ep-corrections"], queryFn: getPortalCorrections, staleTime: 60_000 });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ date: yesterday(), inTime: "10:00", outTime: "19:00", reason: "" });
  const send = useMutation({
    mutationFn: () => sendPortalCorrection(f),
    onSuccess: (r) => { qc.setQueryData(["ep-corrections"], r); toast.success("Sent to HR."); setOpen(false); setF((x) => ({ ...x, reason: "" })); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (data && !data.enabled) return null;
  const rows = data?.requests ?? [];
  return (
    <Card className="mb-6" title="Correct my attendance" right={<Clock4 size={16} className="text-muted-foreground" />}>
      <div className="px-4 py-3 space-y-3">
        <p className="text-sm text-muted-foreground">Forgot to punch on a day you worked, or the In / Out time is wrong? Ask HR — the last 60 days.</p>
        {!open && <button className={keyLine} disabled={isViewOnly()} onClick={() => setOpen(true)}>Request a correction</button>}
        {open && (
          <div className="p-4 border border-foreground/30 grid grid-cols-1 sm:grid-cols-4 gap-3">
            <label className="block"><span className={labelCls}>Date</span>
              <input type="date" className={`${fieldCls} mt-1 w-full`} min={minDay()} max={yesterday()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
            <label className="block"><span className={labelCls}>In time</span>
              <input type="time" className={`${fieldCls} mt-1 w-full`} value={f.inTime} onChange={(e) => setF({ ...f, inTime: e.target.value })} /></label>
            <label className="block"><span className={labelCls}>Out time</span>
              <input type="time" className={`${fieldCls} mt-1 w-full`} value={f.outTime} onChange={(e) => setF({ ...f, outTime: e.target.value })} /></label>
            <label className="block sm:col-span-4"><span className={labelCls}>Reason</span>
              <textarea className={`${fieldCls} mt-1 w-full min-h-[64px]`} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })}
                placeholder="e.g. Phone battery died — I was at the office 10 am to 7 pm" /></label>
            <div className="sm:col-span-4 flex gap-2">
              <button className={keyInk} disabled={send.isPending || f.reason.trim().length < 5 || !f.date || !f.inTime} onClick={() => send.mutate()}>Send to HR</button>
              <button className={keyLine} onClick={() => setOpen(false)}>Cancel</button>
            </div>
          </div>
        )}
        {rows.length > 0 && (
          <ul className="divide-y divide-foreground/15">
            {rows.map((r) => (
              <li key={r.requestId} className="py-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1">
                <b>{fmtDate(r.date)}</b>
                <span className="tabular-nums">{r.requestedIn} – {r.requestedOut ?? "—"}</span>
                <span className="text-muted-foreground">{r.kind === "MissedDay" ? "forgot to punch" : `was ${r.currentIn ?? "—"} – ${r.currentOut ?? "—"}`}</span>
                <Mark text={r.status} />
                {r.status === "Rejected" && r.decisionNote && <span className="text-xs text-muted-foreground">HR: {r.decisionNote}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

export function CompOffRequests() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["ep-comp-off"], queryFn: getPortalCompOff, staleTime: 60_000 });
  const [open, setOpen] = useState<CompOffDay | null>(null);
  const [days, setDays] = useState(1);
  const [reason, setReason] = useState("");
  const send = useMutation({
    mutationFn: () => sendPortalCompOff({ date: open!.date, days, reason }),
    onSuccess: (r) => { qc.setQueryData(["ep-comp-off"], r); toast.success("Comp-off request sent to HR."); setOpen(null); setReason(""); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!data?.enabled || (!data.eligible.length && !data.requests.length)) return null;
  return (
    <Card className="mb-6" title="Comp-off" right={<CalendarPlus size={16} className="text-muted-foreground" />}>
      <div className="px-4 py-3 space-y-3">
        <p className="text-sm text-muted-foreground">You worked on these week offs / holidays. Ask for comp-off — once HR approves, it's added to your leave as <b>Comp Off</b>.</p>
        {data.eligible.length > 0 && (
          <ul className="divide-y divide-foreground/15">
            {data.eligible.map((d) => (
              <li key={d.date} className="py-2 text-sm flex flex-wrap items-center justify-between gap-3">
                <span><b>{fmtDate(d.date)}</b> <span className="text-muted-foreground">· {d.kind} · {d.inTime} – {d.outTime} ({d.hours} h)</span></span>
                <button className={keyLine} disabled={isViewOnly()} onClick={() => { setOpen(d); setDays(d.hours >= 4 ? 1 : 0.5); setReason(""); }}>Ask for comp-off</button>
              </li>
            ))}
          </ul>
        )}
        {open && (
          <div className="p-4 border border-foreground/30 space-y-3">
            <p className="text-sm font-semibold">{fmtDate(open.date)} · {open.kind} · {open.hours} h worked</p>
            <div className="flex gap-2">
              {[1, 0.5].map((n) => (
                <button key={n} type="button" onClick={() => setDays(n)} className={`h-9 px-4 text-sm border ${days === n ? "bg-foreground text-background border-foreground" : "border-foreground/30"}`}>
                  {n === 1 ? "Full day" : "Half day"}
                </button>
              ))}
            </div>
            <textarea className={`${fieldCls} w-full min-h-[64px]`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What work did you do that day?" />
            <div className="flex gap-2">
              <button className={keyInk} disabled={send.isPending || reason.trim().length < 5} onClick={() => send.mutate()}>Send to HR</button>
              <button className={keyLine} onClick={() => setOpen(null)}>Cancel</button>
            </div>
          </div>
        )}
        {data.requests.length > 0 && (
          <ul className="divide-y divide-foreground/15">
            {data.requests.map((r) => (
              <li key={r.requestId} className="py-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1">
                <b>{fmtDate(r.workDate)}</b><span>{r.days === 1 ? "Full day" : "Half day"}</span><Mark text={r.status} />
                {r.status === "Rejected" && r.decisionNote && <span className="text-xs text-muted-foreground">HR: {r.decisionNote}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
