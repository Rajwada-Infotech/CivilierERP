// Days punched In but never punched Out (last 60 days). They are "Incomplete" and not counted as attendance
// until HR / Admin approves a punch-out request — sent from here with the Out time and a reason.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { getPortalMissedPunchOuts, requestPortalPunchOut, type MissedPunchOutDay } from "@/api/employeePortalApi";
import { Card, Mark, fieldCls, fmtDate, isViewOnly, keyInk, keyLine, labelCls } from "./employeeUi";

export default function MissedPunchOuts() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["ep-missed-out"], queryFn: getPortalMissedPunchOuts, staleTime: 60_000 });
  const [open, setOpen] = useState<MissedPunchOutDay | null>(null);
  const [time, setTime] = useState("18:00");
  const [reason, setReason] = useState("");
  const send = useMutation({
    mutationFn: () => requestPortalPunchOut(open!.attendanceId, time, reason),
    onSuccess: () => {
      toast.success("Request sent to HR.");
      setOpen(null); setReason("");
      qc.invalidateQueries({ queryKey: ["ep-missed-out"] });
      qc.invalidateQueries({ queryKey: ["ep-attendance"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const days = data?.enabled ? data.days : [];
  if (!days.length) return null;

  return (
    <Card className="mb-6 border-orange-500/60" title="Punch out missing" right={<AlertTriangle size={16} className="text-orange-600" />}>
      <div className="px-4 py-3">
      <p className="text-sm text-muted-foreground mb-3">
        These days have no punch out, so they are <b className="text-orange-700 dark:text-orange-300">not counted</b> as attendance.
        Send HR the time you left; the day counts once it is approved.
      </p>
      <ul className="divide-y divide-foreground/15">
        {days.map((d) => (
          <li key={d.attendanceId} className="py-2.5 flex flex-wrap items-center gap-3 justify-between">
            <span className="text-sm">
              <b>{fmtDate(d.date)}</b> <span className="text-muted-foreground">· In {d.inTimeIst}</span>
              {d.request && (
                <span className="ml-2">
                  <Mark text={d.request.status} /> <span className="text-muted-foreground text-xs">Out {d.request.requestedOut}
                    {d.request.status === "Rejected" && d.request.decisionNote ? ` — ${d.request.decisionNote}` : ""}</span>
                </span>
              )}
            </span>
            {(!d.request || d.request.status === "Rejected") && (
              <button className={keyLine} disabled={isViewOnly()} onClick={() => { setOpen(d); setTime("18:00"); setReason(""); }}>
                {d.request ? "Request again" : "Request punch out"}
              </button>
            )}
          </li>
        ))}
      </ul>
      </div>

      {open && (
        <div className="mt-4 p-4 border border-foreground/30 space-y-3">
          <p className="text-sm font-semibold">{fmtDate(open.date)} · In {open.inTimeIst}</p>
          <label className="block">
            <span className={labelCls}>Out time</span>
            <input type="time" className={`${fieldCls} mt-1 w-40`} value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
          <label className="block">
            <span className={labelCls}>Reason</span>
            <textarea className={`${fieldCls} mt-1 w-full min-h-[70px]`} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Phone battery died, left office at 6 pm" />
          </label>
          <div className="flex gap-2">
            <button className={keyInk} disabled={send.isPending || reason.trim().length < 5 || !time} onClick={() => send.mutate()}>Send to HR</button>
            <button className={keyLine} onClick={() => setOpen(null)}>Cancel</button>
          </div>
        </div>
      )}
    </Card>
  );
}
