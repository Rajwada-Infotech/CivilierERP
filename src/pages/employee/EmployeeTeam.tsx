// My team (for reporting managers): who is in / out / late today, and the team's requests waiting for me —
// leave, attendance corrections, comp-off and missed punch-outs. Approve or reject (a reason to reject).
import { fmtDuration, fmtMinutes } from "@/lib/attendanceFormat"; // eslint-disable-line @typescript-eslint/no-unused-vars
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, X } from "lucide-react";
import { decideTeamApproval, getTeamApprovals, getTeamToday, type TeamApproval, type TeamMember } from "@/api/employeePortalApi";
import { Card, Loading, Note, PageHeader, Stat, fieldCls, fmtTime, isViewOnly, keyInk, keyLine } from "./employeeUi";

const TONE: Record<TeamMember["state"], string> = {
  Working: "bg-emerald-600 text-white", "On snap": "bg-amber-500 text-white", Done: "bg-foreground/70 text-background",
  "Not punched": "bg-red-600 text-white", "On leave": "bg-sky-600 text-white", "Week off": "bg-[#FF9933] text-white", Holiday: "bg-amber-600/80 text-white",
};
const dur = (s?: number | null) => (s == null ? "—" : fmtDuration(s));
const ago = (iso: string | null) => { if (!iso) return null; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`; };
const KIND: Record<TeamApproval["kind"], string> = { leave: "Leave", correction: "Attendance correction", compoff: "Comp-off", punchout: "Missed punch-out" };

function ApprovalRow({ a }: { a: TeamApproval }) {
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const m = useMutation({
    mutationFn: (approve: boolean) => decideTeamApproval(a.kind, a.id, approve, note),
    onSuccess: (r, approve) => { qc.setQueryData(["ep-team-approvals"], r); qc.invalidateQueries({ queryKey: ["ep-team-today"] }); toast.success(approve ? "Approved." : "Rejected."); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <li className="py-3 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm"><b>{a.employeeName}</b> <span className="text-xs text-muted-foreground">· {KIND[a.kind]}</span></p>
          <p className="text-sm">{a.title} <span className="text-muted-foreground">· {a.detail}</span></p>
          {a.reason && <p className="text-xs text-muted-foreground">“{a.reason}”</p>}
        </div>
        {!rejecting && (
          <div className="flex gap-2">
            <button className={keyInk} disabled={m.isPending || isViewOnly()} onClick={() => m.mutate(true)}><Check size={14} /> Approve</button>
            <button className={keyLine} disabled={m.isPending || isViewOnly()} onClick={() => setRejecting(true)}><X size={14} /> Reject</button>
          </div>
        )}
      </div>
      {rejecting && (
        <div className="flex flex-wrap gap-2">
          <input className={`${fieldCls} flex-1 min-w-[200px]`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why reject? (shown to the employee)" />
          <button className={keyInk} disabled={m.isPending || note.trim().length < 3} onClick={() => m.mutate(false)}>Reject</button>
          <button className={keyLine} onClick={() => setRejecting(false)}>Cancel</button>
        </div>
      )}
    </li>
  );
}

export default function EmployeeTeam() {
  const today = useQuery({ queryKey: ["ep-team-today"], queryFn: getTeamToday, refetchInterval: 120_000 });
  const ap = useQuery({ queryKey: ["ep-team-approvals"], queryFn: getTeamApprovals, refetchInterval: 120_000 });
  if (today.isLoading) return <Loading />;
  if (!today.data?.isManager) return <><PageHeader title="My team" /><Note>No one reports to you in Employee Master, so there is no team to show.</Note></>;
  const s = today.data.summary!;
  const items = ap.data?.items ?? [];
  return (
    <>
      <PageHeader title="My team" subtitle="Today's attendance of the people who report to you, and their requests" />
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
        <Stat label="Team" value={s.total} /><Stat label="Working" value={s.working} /><Stat label="Done" value={s.done} />
        <Stat label="Not punched" value={s.notPunched} /><Stat label="On leave" value={s.onLeave} /><Stat label="Late" value={s.late} />
      </div>
      <Card className="mb-6" title={`Waiting for you · ${items.length}`}>
        <div className="px-4">
          {!items.length ? <p className="py-3 text-sm text-muted-foreground">Nothing to decide.</p>
            : <ul className="divide-y divide-foreground/15">{items.map((a) => <ApprovalRow key={`${a.kind}:${a.id}`} a={a} />)}</ul>}
        </div>
      </Card>
      <Card title="Today">
        <div className="overflow-x-auto"><table className="w-full text-sm min-w-[640px]">
          <thead><tr className="text-left text-[0.6875rem] font-bold uppercase tracking-[0.12em] text-muted-foreground border-b border-foreground/30">
            <th className="px-4 py-2">Name</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">In</th><th className="px-4 py-2">Out</th><th className="px-4 py-2 text-right">Worked</th><th className="px-4 py-2">Location</th>
          </tr></thead>
          <tbody className="divide-y divide-foreground/15">
            {today.data.members.map((m) => (
              <tr key={m.employeeId}>
                <td className="px-4 py-2"><b>{m.name}</b><span className="block text-xs text-muted-foreground">{[m.designation, m.code].filter(Boolean).join(" · ")}</span></td>
                <td className="px-4 py-2"><span className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold ${TONE[m.state]}`}>{m.state}</span>
                  {m.note && <span className={`block text-xs ${m.lateMinutes ? "text-red-600 font-semibold" : "text-muted-foreground"}`}>{m.note}</span>}</td>
                <td className="px-4 py-2 tabular-nums">{m.inTime ? fmtTime(m.inTime) : "—"}{m.inPlace && <span className="block text-xs text-muted-foreground">{m.inPlace}</span>}</td>
                <td className="px-4 py-2 tabular-nums">{m.outTime ? fmtTime(m.outTime) : "—"}</td>
                <td className="px-4 py-2 tabular-nums text-right">{dur(m.netSeconds)}</td>
                <td className="px-4 py-2 text-xs text-muted-foreground">{m.state === "Working" || m.state === "On snap" ? (ago(m.lastLocationAt) ? `Last location ${ago(m.lastLocationAt)}` : "No location yet") : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </Card>
    </>
  );
}
