// Follow-Up › Appraisal › Performance Report. Two tabs, each behind its own right:
//  · Recurring tasks (followup-recurring-report): one row per task and the person who held its periods, each with its
//    own grid of periods by the task's frequency: Completed, Partially completed, Not worked, or neutral (open, not
//    scheduled, held by someone else). A transferred task has a row for each holder, with the hand-over marked on both,
//    so each period counts for one person. Filtered and paged on the server (GET /api/followup-recurring/performance).
//  · One-off tasks (task-performance-report): the Task Master's Task Performance Report.
// The route stays /followup/recurring-report (page key followup-recurring-report); ?tab=tasks opens the second tab.
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Download, History, RefreshCw } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { FollowupShell } from "@/components/followup/FollowupShell";
import { DateInput } from "@/components/ui/date-input";
import { SearchableSelect } from "@/components/SearchableSelect";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { exportToCsv } from "@/lib/export";
import { FREQUENCIES, getPerformanceReport, type PerfRow, type RecurringEntry, type RecurringTransfer } from "@/api/followupRecurringApi";
import { INP, KEY_LINE, LBL, RULE, RULE_SOFT } from "./recurring/sheet";
import { FollowUpDialog, HistoryDialog } from "./recurring/TaskDialogs";
import { OccurrenceGrid, PerfLegend } from "./performance/OccurrenceGrid";
import { addDays, cellsFor, completionOf, fmtDay, type Cell } from "./performance/grid";
import TaskPerformanceReport from "./TaskPerformanceReport";

const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const RANGES = [[4, "4 weeks"], [13, "13 weeks"], [26, "26 weeks"], [52, "52 weeks"]] as const;

async function fetchUsers(): Promise<{ id: number; name: string }[]> {
  const r = await fetchWithAuth("/api/task-master/assignable-users");
  return r.ok ? r.json() : [];
}

function Count({ n, label, red }: { n: number; label: string; red?: boolean }) {
  return <span className={`tabular-nums ${red && n > 0 ? "text-destructive font-semibold" : ""}`}>{n} {label}</span>;
}

/** One holder's row: the task, their counts and completion, the grid, and the hand-overs either side. */
function PerfRowView({ row, cells, transfers, from, onOpen, onHistory }: {
  row: PerfRow; cells: Cell[]; transfers: RecurringTransfer[]; from: string;
  onOpen: (row: PerfRow, c: Cell) => void; onHistory: (taskId: number) => void;
}) {
  const pct = completionOf(row.counts);
  const ins = transfers.filter((t) => t.toUserId === row.holderId);
  const outs = transfers.filter((t) => t.fromUserId === row.holderId);
  const holdsNow = row.currentAssigneeId === row.holderId && row.isActive;
  const via = (t: RecurringTransfer) => `${fmtDay(t.effectiveFrom)}${t.kind === "Reassign" ? ` · reassigned by ${t.byName ?? "a manager"}` : ""}${t.reason ? ` · ${t.reason}` : ""}`;
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-3 px-4 py-3.5" style={{ borderBottom: RULE_SOFT }}>
      <div className="w-[300px] shrink-0 space-y-1">
        <p className="text-sm font-semibold leading-snug">{row.title}</p>
        <p className="text-[0.6875rem] text-muted-foreground">
          {row.parentTitle ? `Under ${row.parentTitle} · ` : ""}{row.frequency} · <span className="text-foreground font-medium">{row.holderName ?? "—"}</span>
          {holdsNow ? " · holds it now" : !row.isActive ? " · stopped" : ` · now with ${row.currentAssigneeName ?? "—"}`}
        </p>
        <div className="flex items-baseline gap-3 pt-1">
          <span className="font-heading text-xl font-bold tabular-nums">{pct == null ? "—" : `${pct}%`}</span>
          <span className="text-[0.6875rem] text-muted-foreground">completed of closed periods</span>
        </div>
        <p className="flex flex-wrap gap-x-2.5 text-[0.6875rem]">
          <Count n={row.counts.completed} label="completed" />
          <Count n={row.counts.partial} label="partial" />
          <Count n={row.counts.notWorked} label="not worked" red />
          {row.counts.open > 0 && <Count n={row.counts.open} label="open" />}
          <span className="text-muted-foreground tabular-nums">· {row.counts.followUps} follow-ups</span>
        </p>
        <button className={`${KEY_LINE} h-7 px-2 mt-1`} onClick={() => onHistory(row.taskId)}><History size={11} /> History</button>
      </div>
      <div className="flex-1 min-w-0 space-y-2">
        <div className="overflow-x-auto thin-scroll pb-1">
          <OccurrenceGrid cells={cells} frequency={row.frequency} from={from} holderName={row.holderName}
            transfers={transfers} onOpen={(c) => onOpen(row, c)} />
        </div>
        {(ins.length > 0 || outs.length > 0) && (
          <ul className="space-y-1 text-[0.6875rem]">
            {ins.map((t) => (
              <li key={`i${t.id}`} className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold">Transferred from {t.fromName ?? "—"}</span>
                <span className="text-muted-foreground line-clamp-1 max-w-[640px]" title={t.reason ?? undefined}>{via(t)}</span>
                <button className="underline decoration-dashed underline-offset-2" onClick={() => onHistory(row.taskId)}>Open inherited history</button>
              </li>
            ))}
            {outs.map((t) => (
              <li key={`o${t.id}`} className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold">Transferred to {t.toName ?? "—"}</span>
                <span className="text-muted-foreground line-clamp-1 max-w-[640px]" title={t.reason ?? undefined}>{via(t)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function RecurringPerformance({ canExport }: { canExport: boolean }) {
  const [to, setTo] = useState(istToday);
  const [from, setFrom] = useState(() => addDays(istToday(), -181));
  const [assigneeId, setAssigneeId] = useState("");
  const [frequency, setFrequency] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [opened, setOpened] = useState<RecurringEntry | null>(null);
  const [historyOf, setHistoryOf] = useState<number | null>(null);

  const q = useQuery({
    queryKey: ["followup-recurring-performance", from, to, assigneeId, frequency, search, page],
    queryFn: () => getPerformanceReport({ from, to, assigneeId, frequency, search, page }),
    enabled: !!from && !!to,
    placeholderData: keepPreviousData,
  });
  const { data: users = [] } = useQuery({ queryKey: ["task-master-assignable-users"], queryFn: fetchUsers, staleTime: 5 * 60_000 });
  const data = q.data;
  const people = useMemo(() => users.map((u) => ({ value: String(u.id), label: u.name })).sort((a, b) => a.label.localeCompare(b.label)), [users]);
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };
  const setRange = (weeks: number) => { const t = istToday(); setTo(t); setFrom(addDays(t, -(weeks * 7 - 1))); setPage(1); };

  const rows = useMemo(() => (data?.rows ?? []).map((row) => {
    const entries = data!.entriesByTask[row.taskId] ?? [];
    const transfers = data!.transfersByTask[row.taskId] ?? [];
    return { row, transfers, cells: cellsFor(row, entries, transfers, data!.from, data!.to) };
  }), [data]);
  const pct = data ? completionOf(data.totals) : null;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  const open = (row: PerfRow, c: Cell) => {
    if (!c.entry) return;
    setOpened({
      id: c.entry.id, taskId: row.taskId, title: row.title, parentTitle: row.parentTitle, frequency: row.frequency,
      assigneeId: c.entry.assigneeId, assigneeName: c.entry.assigneeName, periodStart: c.start, periodEnd: c.end, periodLabel: c.entry.label,
      status: c.entry.status, updateText: null, hasPhoto: false, submittedAt: c.entry.submittedAt, missedMarkedAt: null, correctedAt: null,
      correctedByName: null, correctionNote: null, progress: c.entry.progress, followUpCount: c.entry.followUpCount,
      lastFollowUpAt: c.entry.lastFollowUpAt, lastNote: c.entry.lastNote,
    });
  };

  // The page's rows, as shown (a row per task and holder).
  const exportCsv = () => {
    if (!data) return;
    exportToCsv(rows.map(({ row, transfers }) => ({
      task: row.title, parent: row.parentTitle ?? "", frequency: row.frequency, person: row.holderName ?? "",
      completion: completionOf(row.counts) ?? "", completed: row.counts.completed, partial: row.counts.partial,
      notWorked: row.counts.notWorked, open: row.counts.open, followUps: row.counts.followUps,
      transfers: transfers.filter((t) => t.fromUserId === row.holderId || t.toUserId === row.holderId)
        .map((t) => `${t.fromName} → ${t.toName} ${t.effectiveFrom}`).join("; "),
    })), [
      { header: "Task", accessor: "task" }, { header: "Parent task", accessor: "parent" }, { header: "Frequency", accessor: "frequency" },
      { header: "Person", accessor: "person" }, { header: "Completion %", accessor: "completion" }, { header: "Completed", accessor: "completed" },
      { header: "Partially completed", accessor: "partial" }, { header: "Not worked", accessor: "notWorked" }, { header: "Open", accessor: "open" },
      { header: "Follow-ups", accessor: "followUps" }, { header: "Transfers", accessor: "transfers" },
    ], `performance-report-${data.from}-to-${data.to}-p${data.page}`);
  };

  return (
    <div className="space-y-5">
      <div className="bg-card" style={{ border: RULE }}>
        <div className="statrow six" style={{ padding: "16px 16px 18px" }}>
          {[
            { label: "Tasks", value: data?.totals.tasks ?? 0, note: `${data?.totals.people ?? 0} people held them` },
            { label: "Completion", value: pct == null ? "—" : `${pct}%`, note: "Completed of closed periods" },
            { label: "Completed", value: data?.totals.completed ?? 0, note: "Updated with the photo" },
            { label: "Partially completed", value: data?.totals.partial ?? 0, note: "Follow-ups, no final update" },
            { label: "Not worked", value: data?.totals.notWorked ?? 0, note: "Closed with nothing done", red: (data?.totals.notWorked ?? 0) > 0 },
            { label: "Follow-ups", value: data?.totals.followUps ?? 0, note: `${data?.totals.open ?? 0} periods still open` },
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
        <div className="space-y-1 w-40"><span className={`block ${LBL}`}>From</span><DateInput value={from} onChange={(e) => e.target.value && reset(setFrom)(e.target.value)} /></div>
        <div className="space-y-1 w-40"><span className={`block ${LBL}`}>To</span><DateInput value={to} onChange={(e) => e.target.value && reset(setTo)(e.target.value)} /></div>
        <div className="flex" style={{ border: RULE }}>
          {RANGES.map(([n, l]) => (
            <button key={n} type="button" onClick={() => setRange(n)} style={{ borderRight: RULE_SOFT }}
              className="px-3 h-9 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-muted-foreground hover:text-foreground hover:bg-primary/5">{l}</button>
          ))}
        </div>
        <div className="space-y-1 w-56"><span className={`block ${LBL}`}>Person</span>
          <SearchableSelect sheet value={assigneeId} onChange={reset(setAssigneeId)} placeholder="Everyone" searchPlaceholder="Search people…"
            options={[{ value: "", label: "Everyone" }, ...people]} /></div>
        <label className="space-y-1"><span className={`block ${LBL}`}>Frequency</span>
          <select className={`${INP} w-36`} value={frequency} onChange={(e) => reset(setFrequency)(e.target.value)}>
            <option value="">All</option>{FREQUENCIES.map((f) => <option key={f}>{f}</option>)}
          </select></label>
        <label className="space-y-1 w-56"><span className={`block ${LBL}`}>Task</span>
          <input className={INP} value={search} onChange={(e) => reset(setSearch)(e.target.value)} placeholder="Search task titles…" /></label>
      </div>

      <section className="bg-card" style={{ border: RULE }}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5" style={{ borderBottom: RULE }}>
          <PerfLegend />
          <div className="flex gap-1.5">
            <button onClick={() => q.refetch()} disabled={q.isFetching} className={`${KEY_LINE} h-8 w-8`} title="Refresh"><RefreshCw size={12} className={q.isFetching ? "animate-spin" : ""} /></button>
            {canExport && <button onClick={exportCsv} disabled={!rows.length} className={`${KEY_LINE} h-8 px-3`}><Download size={12} /> Export CSV</button>}
          </div>
        </div>
        {q.isError ? <p className="py-12 text-center text-sm text-destructive">{(q.error as Error)?.message}</p>
          : !data ? <p className="py-12 text-center text-sm text-muted-foreground">Loading…</p>
          : rows.length === 0 ? <p className="py-12 text-center text-sm text-muted-foreground">No recurring task has a period in this range.</p>
          : rows.map(({ row, cells, transfers }) => (
            <PerfRowView key={`${row.taskId}-${row.holderId}`} row={row} cells={cells} transfers={transfers} from={data.from}
              onOpen={open} onHistory={setHistoryOf} />
          ))}
        {data && data.total > 0 && (
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs text-muted-foreground">
            <span className="tabular-nums">Rows {(data.page - 1) * data.pageSize + 1}–{Math.min(data.page * data.pageSize, data.total)} of {data.total} · {fmtDay(data.from)} – {fmtDay(data.to)}</span>
            <div className="flex gap-1.5">
              <button className={`${KEY_LINE} h-8 px-3`} disabled={page <= 1 || q.isFetching} onClick={() => setPage((p) => p - 1)}><ArrowLeft size={12} /> Previous</button>
              <button className={`${KEY_LINE} h-8 px-3`} disabled={page >= pages || q.isFetching} onClick={() => setPage((p) => p + 1)}>Next <ArrowRight size={12} /></button>
            </div>
          </div>
        )}
      </section>

      <FollowUpDialog entry={opened} canAdd={false} onClose={() => setOpened(null)} onDone={() => undefined} />
      <HistoryDialog taskId={historyOf} onClose={() => setHistoryOf(null)} />
    </div>
  );
}

export default function PerformanceReport() {
  const recurring = usePageRights("followup-recurring-report");
  const oneOff = usePageRights("task-performance-report");
  const [sp, setSp] = useSearchParams();
  const tabs = [
    ...(recurring.canView ? [["recurring", "Recurring tasks"] as const] : []),
    ...(oneOff.canView ? [["tasks", "One-off tasks"] as const] : []),
  ];
  const asked = sp.get("tab") === "tasks" ? "tasks" : "recurring";
  const tab = tabs.some(([k]) => k === asked) ? asked : tabs[0]?.[0];

  return (
    <>
      <Breadcrumbs items={["Dashboard", "Follow-Up", "Appraisal", "Performance Report"]} />
      <FollowupShell
        title="Performance Report"
        subtitle="How each person kept up their tasks: every recurring task's periods (completed, partly done or not worked, with hand-overs marked) and the one-off tasks' completion and delays."
      >
        <div className="space-y-5">
          {tabs.length > 1 && (
            <div className="flex items-stretch bg-card overflow-x-auto" style={{ border: RULE }}>
              {tabs.map(([k, l]) => (
                <button key={k} onClick={() => setSp((p) => { if (k === "tasks") p.set("tab", "tasks"); else p.delete("tab"); return p; }, { replace: true })} style={{ borderRight: RULE_SOFT }}
                  className={`px-4 h-11 font-heading text-[0.6875rem] font-semibold uppercase tracking-[0.1em] shrink-0 ${tab === k ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground hover:bg-primary/5"}`}>{l}</button>
              ))}
            </div>
          )}
          {tab === "recurring" ? <RecurringPerformance canExport={recurring.canExport} />
            : tab === "tasks" ? <TaskPerformanceReport embedded /> : null}
        </div>
      </FollowupShell>
    </>
  );
}
