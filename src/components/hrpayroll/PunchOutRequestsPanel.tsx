// Attendance Records: employees' requests to record a missed punch out. Approve records the Out time (the day then
// counts as Present); reject needs a reason. Only shown when there is something to decide.
import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, X } from "lucide-react";
import { toast } from "sonner";
import { decidePunchOutRequest, getPunchOutRequests, type HrPunchOutRequest } from "@/api/attendanceRecordApi";
import { HR_FIELD, HR_LBL } from "./HrUi";

const ist = (d: string | null) => (d ? new Date(d).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—");
const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

export function PunchOutRequestsPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["punch-out-requests"], queryFn: () => getPunchOutRequests("Pending"), staleTime: 30_000 });
  const [rejecting, setRejecting] = React.useState<HrPunchOutRequest | null>(null);
  const [note, setNote] = React.useState("");
  const decide = useMutation({
    mutationFn: ({ id, approve, note }: { id: number; approve: boolean; note: string }) => decidePunchOutRequest(id, approve, note),
    onSuccess: (_d, v) => {
      toast.success(v.approve ? "Approved — Out time recorded." : "Rejected.");
      setRejecting(null); setNote("");
      qc.invalidateQueries({ queryKey: ["punch-out-requests"] });
      qc.invalidateQueries({ queryKey: ["attendance-record"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const rows = data?.enabled ? data.requests : [];
  if (!rows.length) return null;

  return (
    <div className="mb-4 bg-card border border-orange-500/70">
      <div className="flex items-center gap-2 px-4 py-2.5 bg-orange-500/10 border-b border-orange-500/40">
        <AlertTriangle size={15} className="text-orange-600" />
        <span className="text-sm font-semibold">Punch-out requests · {rows.length} waiting</span>
        <span className="text-xs text-muted-foreground">These days are Incomplete (not counted) until approved.</span>
      </div>
      <div className="overflow-x-auto"><table className="w-full text-sm">
        <thead><tr className="text-left">{["Employee", "Date", "In", "Asked Out", "Reason", "Sent", ""].map((h) => <th key={h} className={`${HR_LBL} px-3 py-2`}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-foreground/10">
          {rows.map((r) => (
            <tr key={r.requestId}>
              <td className="px-3 py-2"><b>{r.employeeName}</b> <span className="text-xs text-muted-foreground">{r.employeeCode}{r.companyName ? ` · ${r.companyName}` : ""}</span></td>
              <td className="px-3 py-2 whitespace-nowrap">{day(r.date)}</td>
              <td className="px-3 py-2 tabular-nums">{ist(r.inTime)}</td>
              <td className="px-3 py-2 tabular-nums font-semibold">{r.requestedOut}</td>
              <td className="px-3 py-2 max-w-[22rem]">{r.reason}</td>
              <td className="px-3 py-2 text-xs text-muted-foreground whitespace-nowrap">{new Date(r.requestedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap">
                {canEdit ? (
                  <span className="inline-flex gap-2">
                    <button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.requestId, approve: true, note: "" })}
                      className="h-8 px-3 text-xs font-semibold inline-flex items-center gap-1 bg-emerald-600 text-white disabled:opacity-50"><Check size={13} /> Approve</button>
                    <button type="button" disabled={decide.isPending} onClick={() => { setRejecting(r); setNote(""); }}
                      className="h-8 px-3 text-xs font-semibold inline-flex items-center gap-1 border border-destructive text-destructive disabled:opacity-50"><X size={13} /> Reject</button>
                  </span>
                ) : <span className="text-xs text-muted-foreground">View only</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {rejecting && (
        <div className="p-4 border-t border-orange-500/40 flex flex-wrap items-end gap-3">
          <label className="flex-1 min-w-[240px]">
            <span className={HR_LBL}>Why reject {rejecting.employeeName}'s request for {day(rejecting.date)}?</span>
            <input className={`${HR_FIELD} mt-1`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason shown to the employee" />
          </label>
          <button type="button" disabled={decide.isPending || note.trim().length < 3} onClick={() => decide.mutate({ id: rejecting.requestId, approve: false, note })}
            className="h-9 px-4 text-xs font-semibold bg-destructive text-white disabled:opacity-50">Reject request</button>
          <button type="button" onClick={() => setRejecting(null)} className="h-9 px-4 text-xs font-semibold border border-foreground">Cancel</button>
        </div>
      )}
    </div>
  );
}
