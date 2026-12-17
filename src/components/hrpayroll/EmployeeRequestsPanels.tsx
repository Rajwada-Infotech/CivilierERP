// Attendance Records: employees' attendance correction requests ("forgot to punch" / "wrong time") and comp-off
// requests (worked on a week off / holiday). Approve applies it (correction → the day is created / corrected as an HR
// edit with audit; comp-off → Comp Off leave is credited); reject needs a reason. Shown only when something waits.
import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Check, Clock4, X } from "lucide-react";
import { toast } from "sonner";
import {
  decideCompOffRequest, decideCorrectionRequest, getCompOffRequests, getCorrectionRequests,
  type HrCompOffRequest, type HrCorrectionRequest,
} from "@/api/attendanceRecordApi";
import { HR_FIELD, HR_LBL } from "./HrUi";

const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", weekday: "short" });
const sent = (d: string) => new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const btnOk = "h-8 px-3 text-xs font-semibold inline-flex items-center gap-1 bg-emerald-600 text-white disabled:opacity-50";
const btnNo = "h-8 px-3 text-xs font-semibold inline-flex items-center gap-1 border border-destructive text-destructive disabled:opacity-50";

function Shell({ icon, title, note, children }: { icon: React.ReactNode; title: string; note: string; children: React.ReactNode }) {
  return (
    <div className="mb-4 bg-card border border-sky-600/60">
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 bg-sky-500/10 border-b border-sky-600/30">
        {icon}<span className="text-sm font-semibold">{title}</span><span className="text-xs text-muted-foreground">{note}</span>
      </div>
      {children}
    </div>
  );
}

function RejectBar({ label, busy, onReject, onCancel }: { label: string; busy: boolean; onReject: (note: string) => void; onCancel: () => void }) {
  const [note, setNote] = React.useState("");
  return (
    <div className="p-4 border-t border-sky-600/30 flex flex-wrap items-end gap-3">
      <label className="flex-1 min-w-[240px]">
        <span className={HR_LBL}>{label}</span>
        <input className={`${HR_FIELD} mt-1`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason shown to the employee" />
      </label>
      <button type="button" disabled={busy || note.trim().length < 3} onClick={() => onReject(note)} className="h-9 px-4 text-xs font-semibold bg-destructive text-white disabled:opacity-50">Reject request</button>
      <button type="button" onClick={onCancel} className="h-9 px-4 text-xs font-semibold border border-foreground">Cancel</button>
    </div>
  );
}

export function CorrectionRequestsPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["correction-requests"], queryFn: () => getCorrectionRequests("Pending"), staleTime: 30_000 });
  const [rejecting, setRejecting] = React.useState<HrCorrectionRequest | null>(null);
  const decide = useMutation({
    mutationFn: ({ id, approve, note }: { id: number; approve: boolean; note: string }) => decideCorrectionRequest(id, approve, note),
    onSuccess: (_d, v) => {
      toast.success(v.approve ? "Approved — the day is recorded." : "Rejected.");
      setRejecting(null);
      qc.invalidateQueries({ queryKey: ["correction-requests"] });
      qc.invalidateQueries({ queryKey: ["hr-attendance"] });
      qc.invalidateQueries({ queryKey: ["attendance-record"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const rows = data?.enabled ? data.requests : [];
  if (!rows.length) return null;
  return (
    <Shell icon={<Clock4 size={15} className="text-sky-700" />} title={`Attendance correction requests · ${rows.length} waiting`}
      note="Approve to record the day as an HR correction (audited).">
      <div className="overflow-x-auto"><table className="w-full text-sm min-w-[760px]">
        <thead><tr className="text-left">{["Employee", "Date", "Request", "Now", "Asked", "Reason", "Sent", ""].map((h) => <th key={h} className={`${HR_LBL} px-3 py-2`}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-foreground/10">
          {rows.map((r) => (
            <tr key={r.requestId}>
              <td className="px-3 py-2"><b>{r.employeeName}</b> <span className="text-xs text-muted-foreground">{r.employeeCode}{r.companyName ? ` · ${r.companyName}` : ""}</span></td>
              <td className="px-3 py-2 whitespace-nowrap">{day(r.date)}</td>
              <td className="px-3 py-2 whitespace-nowrap">{r.kind === "MissedDay" ? "Forgot to punch" : "Wrong time"}</td>
              <td className="px-3 py-2 tabular-nums text-muted-foreground whitespace-nowrap">{r.currentIn ? `${r.currentIn} – ${r.currentOut ?? "no out"}` : "No punch"}</td>
              <td className="px-3 py-2 tabular-nums font-semibold whitespace-nowrap">{r.requestedIn} – {r.requestedOut ?? (r.currentOut ?? "—")}</td>
              <td className="px-3 py-2 max-w-[22rem]">{r.reason}</td>
              <td className="px-3 py-2 text-xs text-muted-foreground whitespace-nowrap">{sent(r.requestedAt)}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap">
                {canEdit ? (
                  <span className="inline-flex gap-2">
                    <button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.requestId, approve: true, note: "" })} className={btnOk}><Check size={13} /> Approve</button>
                    <button type="button" disabled={decide.isPending} onClick={() => setRejecting(r)} className={btnNo}><X size={13} /> Reject</button>
                  </span>
                ) : <span className="text-xs text-muted-foreground">View only</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {rejecting && <RejectBar key={rejecting.requestId} label={`Why reject ${rejecting.employeeName}'s request for ${day(rejecting.date)}?`} busy={decide.isPending}
        onReject={(note) => decide.mutate({ id: rejecting.requestId, approve: false, note })} onCancel={() => setRejecting(null)} />}
    </Shell>
  );
}

export function CompOffRequestsPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["comp-off-requests"], queryFn: () => getCompOffRequests("Pending"), staleTime: 30_000 });
  const [rejecting, setRejecting] = React.useState<HrCompOffRequest | null>(null);
  const [days, setDays] = React.useState<Record<number, number>>({});
  const decide = useMutation({
    mutationFn: ({ id, approve, note, d }: { id: number; approve: boolean; note: string; d?: number }) => decideCompOffRequest(id, approve, note, d),
    onSuccess: (_d, v) => {
      toast.success(v.approve ? "Approved — Comp Off leave credited." : "Rejected.");
      setRejecting(null);
      qc.invalidateQueries({ queryKey: ["comp-off-requests"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const rows = data?.enabled ? data.requests : [];
  if (!rows.length) return null;
  return (
    <Shell icon={<CalendarPlus size={15} className="text-sky-700" />} title={`Comp-off requests · ${rows.length} waiting`}
      note="Worked on a week off / holiday. Approve credits Comp Off leave the employee can apply for.">
      <div className="overflow-x-auto"><table className="w-full text-sm min-w-[720px]">
        <thead><tr className="text-left">{["Employee", "Worked on", "Punch", "Asked", "Work done", "Sent", ""].map((h) => <th key={h} className={`${HR_LBL} px-3 py-2`}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-foreground/10">
          {rows.map((r) => {
            const d = days[r.requestId] ?? r.days;
            return (
              <tr key={r.requestId}>
                <td className="px-3 py-2"><b>{r.employeeName}</b> <span className="text-xs text-muted-foreground">{r.employeeCode}{r.companyName ? ` · ${r.companyName}` : ""}</span></td>
                <td className="px-3 py-2 whitespace-nowrap">{day(r.workDate)}</td>
                <td className="px-3 py-2 tabular-nums whitespace-nowrap">{r.inTime ? `${r.inTime} – ${r.outTime ?? "—"}` : "—"}{r.hours != null ? <span className="text-xs text-muted-foreground"> · {r.hours} h</span> : null}</td>
                <td className="px-3 py-2">
                  {canEdit ? (
                    <select className="h-8 px-2 text-xs border border-foreground/30 bg-card" value={d} onChange={(e) => setDays((x) => ({ ...x, [r.requestId]: Number(e.target.value) }))} aria-label="Days to credit">
                      <option value={1}>Full day</option><option value={0.5}>Half day</option>
                    </select>
                  ) : r.days === 1 ? "Full day" : "Half day"}
                </td>
                <td className="px-3 py-2 max-w-[20rem]">{r.reason}</td>
                <td className="px-3 py-2 text-xs text-muted-foreground whitespace-nowrap">{sent(r.requestedAt)}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap">
                  {canEdit ? (
                    <span className="inline-flex gap-2">
                      <button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.requestId, approve: true, note: "", d })} className={btnOk}><Check size={13} /> Approve</button>
                      <button type="button" disabled={decide.isPending} onClick={() => setRejecting(r)} className={btnNo}><X size={13} /> Reject</button>
                    </span>
                  ) : <span className="text-xs text-muted-foreground">View only</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
      {rejecting && <RejectBar key={rejecting.requestId} label={`Why reject ${rejecting.employeeName}'s comp-off for ${day(rejecting.workDate)}?`} busy={decide.isPending}
        onReject={(note) => decide.mutate({ id: rejecting.requestId, approve: false, note })} onCancel={() => setRejecting(null)} />}
    </Shell>
  );
}
