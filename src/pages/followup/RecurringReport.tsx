// Follow-Up › Recurring Report: every recurring task (sub-tasks under their parent) against the days of a date range,
// each period a cell marked Updated / Not updated / Missing / Pending — open one for the update, the reason or the photo.
// Totals per task and per person, and a CSV export. Read-only; GET /api/followup-recurring/report.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, RefreshCw } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { FollowupShell } from "@/components/followup/FollowupShell";
import { DateInput } from "@/components/ui/date-input";
import { SearchableSelect } from "@/components/SearchableSelect";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { exportToCsv } from "@/lib/export";
import { FREQUENCIES, getRecurringReport } from "@/api/followupRecurringApi";
import { INP, KEY_LINE, LBL, RULE, RULE_SOFT, TH } from "./recurring/sheet";
import { Legend, ReportGrid } from "./recurringReport/components/ReportGrid";
import { onTime } from "./recurringReport/days";

const PAGE = "followup-recurring-report";
const STATE_TEXT: Record<string, string> = { Updated: "Updated", NotUpdated: "Not updated", Missing: "Missing", Pending: "Pending" };

const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const shift = (ymd: string, n: number) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

async function fetchUsers(): Promise<{ id: number; name: string }[]> {
  const r = await fetchWithAuth("/api/task-master/assignable-users");
  return r.ok ? r.json() : [];
}

export default function RecurringReport() {
  const rights = usePageRights(PAGE);
  const [to, setTo] = useState(istToday);
  const [from, setFrom] = useState(() => shift(istToday(), -13));
  const [assigneeId, setAssigneeId] = useState("");
  const [frequency, setFrequency] = useState("");
  const [view, setView] = useState<"grid" | "people">("grid");

  const q = useQuery({
    queryKey: ["followup-recurring-report", from, to, assigneeId, frequency],
    queryFn: () => getRecurringReport({ from, to, assigneeId, frequency }),
    enabled: !!from && !!to,
  });
  const { data: users = [] } = useQuery({ queryKey: ["task-master-assignable-users"], queryFn: fetchUsers, staleTime: 5 * 60_000 });
  const data = q.data;

  const people = useMemo(() => {
    const m = new Map(users.map((u) => [String(u.id), u.name]));
    for (const p of data?.people ?? []) if (!m.has(String(p.assigneeId))) m.set(String(p.assigneeId), p.assigneeName ?? `#${p.assigneeId}`);
    return [...m.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [users, data]);

  const totals = useMemo(() => (data?.tasks ?? []).reduce((s, t) => ({
    tasks: s.tasks + (t.inRange ? 1 : 0),
    updated: s.updated + t.counts.updated,
    notUpdated: s.notUpdated + t.counts.notUpdated,
    missing: s.missing + t.counts.missing,
    pending: s.pending + t.counts.pending,
  }), { tasks: 0, updated: 0, notUpdated: 0, missing: 0, pending: 0 }), [data]);

  const setRange = (days: number) => { const t = istToday(); setTo(t); setFrom(shift(t, -(days - 1))); };

  const exportCsv = () => {
    if (!data) return;
    const rows = data.tasks.flatMap((t) => t.entries.map((e) => ({
      period: e.periodLabel, start: e.periodStart, end: e.periodEnd, task: t.title, parent: t.parentTitle ?? "",
      frequency: t.frequency, assignee: e.assigneeName ?? "", state: STATE_TEXT[e.status] ?? e.status,
      text: e.updateText ?? "", posted: e.submittedAt ?? "", correction: e.correctionNote ?? "",
    }))).sort((a, b) => a.start.localeCompare(b.start) || a.task.localeCompare(b.task));
    exportToCsv(rows, [
      { header: "Period", accessor: "period" }, { header: "Start", accessor: "start" }, { header: "End", accessor: "end" },
      { header: "Task", accessor: "task" }, { header: "Parent task", accessor: "parent" }, { header: "Frequency", accessor: "frequency" },
      { header: "Assigned to", accessor: "assignee" }, { header: "State", accessor: "state" },
      { header: "Update / reason", accessor: "text" }, { header: "Posted", accessor: "posted" }, { header: "Correction", accessor: "correction" },
    ], `recurring-report-${data.from}-to-${data.to}`);
  };

  return (
    <>
      <Breadcrumbs items={["Dashboard", "Follow-Up", "Recurring Report"]} />
      <FollowupShell
        title="Recurring Report"
        subtitle="Each recurring task, day by day: updated, not updated with the reason, missing or still open — with totals per task and per person."
        action={
          <div className="flex items-center gap-2">
            <button onClick={() => q.refetch()} disabled={q.isFetching} className={`${KEY_LINE} h-9 w-9`} title="Refresh"><RefreshCw size={13} className={q.isFetching ? "animate-spin" : ""} /></button>
            {rights.canExport && <button onClick={exportCsv} disabled={!data} className={`${KEY_LINE} h-9 px-4`}><Download size={13} /> Export CSV</button>}
          </div>
        }
      >
        <div className="space-y-5">
          <div className="bg-card" style={{ border: RULE }}>
            <div className="statrow five" style={{ padding: "16px 16px 18px" }}>
              {[
                { label: "Tasks", value: totals.tasks, note: "With a period in the range" },
                { label: "Updated", value: totals.updated, note: `${onTime(totals)} of closed periods` },
                { label: "Not updated", value: totals.notUpdated, note: "Reported with a reason", red: totals.notUpdated > 0 },
                { label: "Missing", value: totals.missing, note: "Ended without an update", red: totals.missing > 0 },
                { label: "Pending", value: totals.pending, note: "Still open" },
              ].map((x) => (
                <div key={x.label}>
                  <span className="label">{x.label}</span>
                  <p className="figure" style={{ fontSize: "clamp(18px, 2vw, 26px)", marginTop: 9, color: x.red ? "var(--red)" : undefined }}>{q.isLoading ? "…" : x.value}</p>
                  <p style={{ fontSize: 11.5, color: "var(--graphite)", marginTop: 6 }}>{x.note}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1 w-40"><span className={`block ${LBL}`}>From</span><DateInput value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></div>
            <div className="space-y-1 w-40"><span className={`block ${LBL}`}>To</span><DateInput value={to} onChange={(e) => e.target.value && setTo(e.target.value)} /></div>
            <div className="flex" style={{ border: RULE }}>
              {[[7, "7 days"], [14, "14 days"], [30, "30 days"]].map(([n, l]) => (
                <button key={n} type="button" onClick={() => setRange(n as number)} style={{ borderRight: RULE_SOFT }}
                  className="px-3 h-9 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-muted-foreground hover:text-foreground hover:bg-primary/5">{l}</button>
              ))}
            </div>
            <div className="space-y-1 w-56"><span className={`block ${LBL}`}>Assigned to</span>
              <SearchableSelect sheet value={assigneeId} onChange={setAssigneeId} placeholder="Everyone" searchPlaceholder="Search people…"
                options={[{ value: "", label: "Everyone" }, ...people]} /></div>
            <label className="space-y-1"><span className={`block ${LBL}`}>Frequency</span>
              <select className={`${INP} w-36`} value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                <option value="">All</option>{FREQUENCIES.map((f) => <option key={f}>{f}</option>)}
              </select></label>
          </div>

          <div className="flex items-stretch bg-card overflow-x-auto" style={{ border: RULE }}>
            {([["grid", "By day"], ["people", "By person"]] as const).map(([k, l]) => (
              <button key={k} onClick={() => setView(k)} style={{ borderRight: RULE_SOFT }}
                className={`px-4 h-11 font-heading text-[0.6875rem] font-semibold uppercase tracking-[0.1em] shrink-0 ${view === k ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground hover:bg-primary/5"}`}>{l}</button>
            ))}
          </div>

          <div className="bg-card" style={{ border: RULE }}>
            {q.isError ? <p className="py-12 text-center text-sm text-destructive">{(q.error as Error)?.message}</p>
              : q.isLoading || !data ? <p className="py-12 text-center text-sm text-muted-foreground">Loading…</p>
              : data.tasks.length === 0 ? <p className="py-12 text-center text-sm text-muted-foreground">No recurring task has a period in this range.</p>
              : view === "grid" ? (
                <>
                  <div className="px-3 py-2.5" style={{ borderBottom: RULE_SOFT }}><Legend /></div>
                  <ReportGrid tasks={data.tasks} from={data.from} to={data.to} today={data.today} />
                </>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead><tr style={{ borderBottom: RULE }}>
                      <th className={TH}>Person</th><th className={`${TH} text-right`}>Tasks</th><th className={`${TH} text-right`}>Updated</th>
                      <th className={`${TH} text-right`}>Not updated</th><th className={`${TH} text-right`}>Missing</th>
                      <th className={`${TH} text-right`}>Pending</th><th className={`${TH} text-right`}>On time</th>
                    </tr></thead>
                    <tbody>
                      {data.people.map((p) => (
                        <tr key={p.assigneeId} style={{ borderBottom: RULE_SOFT }}>
                          <td className="px-3 py-2.5">
                            <button className="font-medium hover:underline text-left" onClick={() => { setAssigneeId(String(p.assigneeId)); setView("grid"); }}>{p.assigneeName ?? "—"}</button>
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{p.taskCount}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{p.counts.updated}</td>
                          <td className={`px-3 py-2.5 text-right tabular-nums ${p.counts.notUpdated ? "text-destructive" : ""}`}>{p.counts.notUpdated}</td>
                          <td className={`px-3 py-2.5 text-right tabular-nums ${p.counts.missing ? "text-destructive font-semibold" : ""}`}>{p.counts.missing}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{p.counts.pending}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums font-semibold">{onTime(p.counts)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="px-3 py-2 text-[0.6875rem] text-muted-foreground">On time: periods updated, out of those that have closed or been reported. Pick a person to see their days.</p>
                </div>
              )}
          </div>
        </div>
      </FollowupShell>
    </>
  );
}
