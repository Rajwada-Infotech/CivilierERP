// Follow-Up › Appraisal › Performance Report: every task in one list, behind two rights.
//  · Recurring tasks (followup-recurring-report): one row per task and the person who held its periods, each with its
//    own grid of periods by the task's frequency: Completed, Partially completed, Not worked, or neutral (open, not
//    scheduled, held by someone else). A transferred task has a row for each holder, with the hand-over marked on both,
//    so each period counts for one person. Filtered and paged on the server (GET /api/followup-recurring/performance).
//  · One-time tasks (task-performance-report): the Task Master's tasks open at any point in the range, each with its
//    dates, progress and delay (GET /api/task-performance-report), listed after the recurring rows.
// Both share the filters, the totals, the pages and the export. Frequency "One-time" shows only the one-time tasks.
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, ArrowRightLeft, Download, History, RefreshCw } from "lucide-react";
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
import { TRANSFER, addDays, weekStart, cellsFor, completionOf, fmtDay, type Cell } from "./performance/grid";

const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const RANGES = [[4, "4 weeks"], [13, "13 weeks"], [26, "26 weeks"], [52, "52 weeks"]] as const;

/** A one-time task as the Task Performance Report returns it (the fields this page uses). */
interface OneOffRow {
  Id: number; TaskNo: string | null; Subject: string; ProjectName: string | null; FollowerName: string | null;
  TaskStartDate: string | null; TaskDueDate: string | null; TaskCompletionDate: string | null;
  FollowUpAttendCount: number; Status: string; Priority: string; DelayDays: number | null; EffectiveProgress: number;
}

/** One-time tasks assigned to the person (or anyone) and open at any point from `from` to `to`; cancelled ones left out. */
async function fetchOneOff(from: string, to: string, assigneeId: string): Promise<OneOffRow[]> {
  const ps = new URLSearchParams({ endDate: to });
  if (assigneeId) ps.set("followerId", assigneeId);
  const r = await fetchWithAuth(`/api/task-performance-report?${ps}`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "Couldn't load the one-time tasks.");
  return (Array.isArray(data) ? data as OneOffRow[] : [])
    .filter((t) => t.Status !== "Cancel" && (t.Status !== "Closed" || !t.TaskCompletionDate || t.TaskCompletionDate.slice(0, 10) >= from));
}

const ymd = (v: string | null) => (v ? v.slice(0, 10) : null);
const oneOffLate = (t: OneOffRow) => (t.DelayDays ?? 0) > 0;
const oneOffState = (t: OneOffRow) =>
  t.Status === "Closed" ? (oneOffLate(t) ? `Done ${t.DelayDays}d late` : "Done on time")
    : oneOffLate(t) ? `${t.DelayDays}d overdue` : t.Status === "Hold" ? "On hold" : "In progress";

async function fetchUsers(): Promise<{ id: number; name: string }[]> {
  const r = await fetchWithAuth("/api/task-master/assignable-users");
  return r.ok ? r.json() : [];
}

function Count({ n, label, red }: { n: number; label: string; red?: boolean }) {
  return <span className={`tabular-nums ${red && n > 0 ? "text-destructive font-semibold" : ""}`}>{n} {label}</span>;
}

/** A task's hand-overs, oldest first. With holderId, only those to or from that person, told from their side. */
function TransferList({ transfers, holderId, holderName, onHistory }: {
  transfers: RecurringTransfer[]; holderId?: number | null; holderName?: string | null; onHistory: () => void;
}) {
  if (!transfers.length) return null;
  return (
    <ul className="space-y-1.5">
      {[...transfers].sort((x, y) => x.effectiveFrom.localeCompare(y.effectiveFrom) || x.id - y.id).map((t) => {
        const into = holderId == null || t.toUserId === holderId;
        return (
          <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-2.5 pr-3 py-1.5 text-xs"
            style={{ borderLeft: `3px solid ${TRANSFER}`, background: `${TRANSFER}14` }}>
            <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: TRANSFER }}>
              <ArrowRightLeft size={13} />
              {holderId == null ? <>{t.fromName ?? "—"} <ArrowRight size={12} /> {t.toName ?? "—"}</>
                : into ? <>{t.fromName ?? "—"} <ArrowRight size={12} /> {holderName ?? "—"}</> : <>{holderName ?? "—"} <ArrowRight size={12} /> {t.toName ?? "—"}</>}
            </span>
            <span className="font-medium tabular-nums">{fmtDay(t.effectiveFrom)}</span>
            {t.kind === "Reassign" && <span className="text-muted-foreground">reassigned by {t.byName ?? "a manager"}</span>}
            {t.reason && <span className="text-muted-foreground line-clamp-1 max-w-[560px]" title={t.reason}>“{t.reason}”</span>}
            {holderId != null && into && <button className="ml-auto underline decoration-dashed underline-offset-2 font-medium" onClick={onHistory}>Open inherited history</button>}
          </li>
        );
      })}
    </ul>
  );
}

/** One holder's row: the task, their counts and completion, the grid, and the hand-overs either side. */
function PerfRowView({ row, cells, transfers, from, onOpen, onHistory, nested = false }: {
  row: PerfRow; cells: Cell[]; transfers: RecurringTransfer[]; from: string;
  onOpen: (row: PerfRow, c: Cell) => void; onHistory: (taskId: number) => void;
  /** Under its task's heading (a transferred task): the person leads, and the task's heading carries the hand-overs. */
  nested?: boolean;
}) {
  const pct = completionOf(row.counts);
  const ins = transfers.filter((t) => t.toUserId === row.holderId);
  const outs = transfers.filter((t) => t.fromUserId === row.holderId);
  const holdsNow = row.currentAssigneeId === row.holderId && row.isActive;
  return (
    <div className={`flex flex-wrap gap-x-6 gap-y-3 py-3.5 ${nested ? "pl-4 pr-4 ml-6" : "px-4"}`}
      style={nested ? { borderLeft: `2px solid ${TRANSFER}`, borderBottom: RULE_SOFT } : { borderBottom: RULE_SOFT }}>
      <div className={`${nested ? "w-[274px]" : "w-[300px]"} shrink-0 space-y-1`}>
        {nested ? (
          <p className="text-sm font-semibold leading-snug">{row.holderName ?? "—"}
            <span className="ml-2 text-[0.6875rem] font-normal text-muted-foreground">{holdsNow ? "holds it now" : !row.isActive ? "stopped" : "handed it on"}</span>
          </p>
        ) : <p className="text-sm font-semibold leading-snug">{row.title}</p>}
        {!nested && <p className="text-[0.6875rem] text-muted-foreground">
          {row.parentTitle ? `Under ${row.parentTitle} · ` : ""}{row.frequency} · <span className="text-foreground font-medium">{row.holderName ?? "—"}</span>
          {holdsNow ? " · holds it now" : !row.isActive ? " · stopped" : ` · now with ${row.currentAssigneeName ?? "—"}`}
        </p>}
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
        {!nested && <button className={`${KEY_LINE} h-7 px-2 mt-1`} onClick={() => onHistory(row.taskId)}><History size={11} /> History</button>}
      </div>
      <div className="flex-1 min-w-0 space-y-2">
        <div className="overflow-x-auto thin-scroll pb-1">
          <OccurrenceGrid cells={cells} frequency={row.frequency} from={from} holderName={row.holderName}
            transfers={transfers} onOpen={(c) => onOpen(row, c)} />
        </div>
        {!nested && <TransferList transfers={[...ins, ...outs]} holderName={row.holderName} holderId={row.holderId} onHistory={() => onHistory(row.taskId)} />}
      </div>
    </div>
  );
}

/** A transferred task: its heading once (the task, its hand-overs, its history), then a branch per person who held it. */
function TaskGroupView({ items, from, onOpen, onHistory }: {
  items: { row: PerfRow; cells: Cell[]; transfers: RecurringTransfer[] }[]; from: string;
  onOpen: (row: PerfRow, c: Cell) => void; onHistory: (taskId: number) => void;
}) {
  const { row, transfers } = items[0];
  return (
    <div style={{ borderBottom: RULE_SOFT }}>
      <div className="flex flex-wrap items-start gap-x-6 gap-y-2 px-4 pt-3.5 pb-2.5">
        <div className="w-[300px] shrink-0 space-y-1">
          <p className="text-sm font-semibold leading-snug">{row.title}</p>
          <p className="text-[0.6875rem] text-muted-foreground">
            {row.parentTitle ? `Under ${row.parentTitle} · ` : ""}{row.frequency} · {items.length} people held it ·{" "}
            {row.isActive ? <>now with <span className="text-foreground font-medium">{row.currentAssigneeName ?? "—"}</span></> : "stopped"}
          </p>
          <button className={`${KEY_LINE} h-7 px-2 mt-1`} onClick={() => onHistory(row.taskId)}><History size={11} /> History</button>
        </div>
        <div className="flex-1 min-w-0"><TransferList transfers={transfers} onHistory={() => onHistory(row.taskId)} /></div>
      </div>
      <div className="pb-1">
        {items.map((x) => (
          <PerfRowView key={x.row.holderId ?? 0} nested row={x.row} cells={x.cells} transfers={x.transfers} from={from} onOpen={onOpen} onHistory={onHistory} />
        ))}
      </div>
    </div>
  );
}

/** A one-time task drawn in the recurring grid's language, a cell a week across the range: worked on (partly done),
 *  done (completed), past its due date (not worked), this week while open (open), and nothing outside its life. */
function oneOffCells(t: OneOffRow, from: string, to: string): Cell[] {
  const start = ymd(t.TaskStartDate) ?? from;
  const due = ymd(t.TaskDueDate);
  const done = t.Status === "Closed" ? ymd(t.TaskCompletionDate) : null;
  const today = istToday();
  const end = done ?? today;
  const cells: Cell[] = [];
  for (let ws = weekStart(from); ws <= to; ws = addDays(ws, 7)) {
    const we = addDays(ws, 6);
    let kind: Cell["kind"] = "none";
    if (we >= start && ws <= end) {
      if (done && done >= ws && done <= we) kind = "completed";
      else if (!done && today >= ws && today <= we) kind = due && due < ws ? "notWorked" : "open";
      else kind = due && ws > due ? "notWorked" : "partial";
    }
    cells.push({ start: ws, end: we, kind, entry: null, marker: null });
  }
  return cells;
}

/** A one-time task's row, laid out like a recurring one: the task and its figures, then its weeks as a grid strip. */
function OneOffRowView({ t, from, to }: { t: OneOffRow; from: string; to: string }) {
  const late = oneOffLate(t);
  const cells = useMemo(() => oneOffCells(t, from, to), [t, from, to]);
  const due = ymd(t.TaskDueDate);
  const done = ymd(t.TaskCompletionDate);
  const start = ymd(t.TaskStartDate);
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-3 px-4 py-3.5" style={{ borderBottom: RULE_SOFT }}>
      <div className="w-[300px] shrink-0 space-y-1">
        <p className="text-sm font-semibold leading-snug">{t.Subject}</p>
        <p className="text-[0.6875rem] text-muted-foreground">
          One-time · <span className="text-foreground font-medium">{t.FollowerName ?? "Unassigned"}</span>
          {t.TaskNo ? ` · ${t.TaskNo}` : ""}{t.ProjectName ? ` · ${t.ProjectName}` : ""}
        </p>
        <div className="flex items-baseline gap-3 pt-1">
          <span className="font-heading text-xl font-bold tabular-nums">{t.EffectiveProgress}%</span>
          <span className="text-[0.6875rem] text-muted-foreground">progress</span>
        </div>
        <p className="flex flex-wrap gap-x-2.5 text-[0.6875rem]">
          <span className={late ? "text-destructive font-semibold" : ""}>{oneOffState(t)}</span>
          <span>{t.Priority}</span>
          <span className="text-muted-foreground tabular-nums">· {t.FollowUpAttendCount} follow-ups</span>
        </p>
      </div>
      <div className="flex-1 min-w-0 space-y-2">
        <div className="overflow-x-auto thin-scroll pb-1">
          <OccurrenceGrid cells={cells} frequency="Weekly" from={from} holderName={t.FollowerName} transfers={[]} onOpen={() => undefined} />
        </div>
        <p className="flex flex-wrap items-center gap-x-2 text-[0.6875rem] text-muted-foreground tabular-nums">
          <span>Assigned <span className="text-foreground font-medium">{start ? fmtDay(start) : "—"}</span></span>
          <ArrowRight size={11} />
          <span>due <span className={`font-medium ${late && !done ? "text-destructive" : "text-foreground"}`}>{due ? fmtDay(due) : "no date"}</span></span>
          <ArrowRight size={11} />
          <span>{done ? <>done <span className={`font-medium ${late ? "text-destructive" : "text-foreground"}`}>{fmtDay(done)}</span></> : "not done yet"}</span>
        </p>
      </div>
    </div>
  );
}

function Performance({ recurringView, oneOffView, canExport }: { recurringView: boolean; oneOffView: boolean; canExport: boolean }) {
  const [to, setTo] = useState(istToday);
  const [from, setFrom] = useState(() => addDays(istToday(), -181));
  const [assigneeId, setAssigneeId] = useState("");
  const [sp] = useSearchParams();
  const [frequency, setFrequency] = useState(() => sp.get("frequency") ?? "");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [opened, setOpened] = useState<RecurringEntry | null>(null);
  const [historyOf, setHistoryOf] = useState<number | null>(null);

  const q = useQuery({
    queryKey: ["followup-recurring-performance", from, to, assigneeId, frequency, search, page],
    queryFn: () => getPerformanceReport({ from, to, assigneeId, frequency, search, page }),
    enabled: recurringView && !!from && !!to && frequency !== "One-time",
    placeholderData: keepPreviousData,
  });
  const showOneOff = oneOffView && (frequency === "" || frequency === "One-time");
  const oq = useQuery({
    queryKey: ["task-performance-oneoff", from, to, assigneeId],
    queryFn: () => fetchOneOff(from, to, assigneeId),
    enabled: showOneOff && !!from && !!to,
    placeholderData: keepPreviousData,
  });
  const oneOffAll = useMemo(() => {
    if (!showOneOff) return [];
    const s = search.trim().toLowerCase();
    return (oq.data ?? []).filter((t) => !s || t.Subject.toLowerCase().includes(s) || (t.TaskNo ?? "").toLowerCase().includes(s))
      .sort((a, b) => a.Subject.localeCompare(b.Subject));
  }, [oq.data, showOneOff, search]);
  const { data: users = [] } = useQuery({ queryKey: ["task-master-assignable-users"], queryFn: fetchUsers, staleTime: 5 * 60_000 });
  // Recurring rows come first (paged on the server), then the one-time ones; a page that straddles both gets some of each.
  const recurringOn = recurringView && frequency !== "One-time";
  const data = recurringOn ? q.data : undefined;
  const pageSize = data?.pageSize ?? 25;
  const rTotal = data?.total ?? 0;
  const pageStart = (page - 1) * pageSize;
  const oneOffRows = oneOffAll.slice(Math.max(0, pageStart - rTotal), Math.max(0, pageStart + pageSize - rTotal));
  const total = rTotal + oneOffAll.length;
  const loading = (recurringOn && q.isLoading) || (showOneOff && oq.isLoading);
  const fetching = q.isFetching || oq.isFetching;
  const error = (recurringOn && q.isError ? q.error : null) ?? (showOneOff && oq.isError ? oq.error : null);
  const oneOffDone = oneOffAll.filter((t) => t.Status === "Closed");
  const oneOffOnTime = oneOffDone.filter((t) => !oneOffLate(t)).length;
  const oneOffOverdue = oneOffAll.filter((t) => t.Status !== "Closed" && oneOffLate(t)).length;
  const people = useMemo(() => users.map((u) => ({ value: String(u.id), label: u.name })).sort((a, b) => a.label.localeCompare(b.label)), [users]);
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };
  const setRange = (weeks: number) => { const t = istToday(); setTo(t); setFrom(addDays(t, -(weeks * 7 - 1))); setPage(1); };

  const rows = useMemo(() => (data?.rows ?? []).map((row) => {
    const entries = data!.entriesByTask[row.taskId] ?? [];
    const transfers = data!.transfersByTask[row.taskId] ?? [];
    return { row, transfers, cells: cellsFor(row, entries, transfers, data!.from, data!.to) };
  }), [data]);
  // A task's holders come together from the server (ordered by when each took it), so consecutive rows group.
  const groups = useMemo(() => {
    const out: (typeof rows)[] = [];
    for (const r of rows) {
      const last = out[out.length - 1];
      if (last && last[0].row.taskId === r.row.taskId) last.push(r); else out.push([r]);
    }
    return out;
  }, [rows]);
  const pct = data ? completionOf(data.totals) : null;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const rangeFrom = data?.from ?? from;
  const rangeTo = data?.to ?? to;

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
    exportToCsv([...rows.map(({ row, transfers }) => ({
      task: row.title, parent: row.parentTitle ?? "", frequency: row.frequency, person: row.holderName ?? "", state: "",
      assigned: "", due: "", done: "",
      completion: completionOf(row.counts) ?? "", completed: row.counts.completed, partial: row.counts.partial,
      notWorked: row.counts.notWorked, open: row.counts.open, followUps: row.counts.followUps,
      transfers: transfers.filter((t) => t.fromUserId === row.holderId || t.toUserId === row.holderId)
        .map((t) => `${t.fromName} → ${t.toName} ${t.effectiveFrom}`).join("; "),
    })), ...oneOffRows.map((t) => ({
      task: t.TaskNo ? `${t.TaskNo} ${t.Subject}` : t.Subject, parent: "", frequency: "One-time", person: t.FollowerName ?? "",
      state: oneOffState(t), assigned: ymd(t.TaskStartDate) ?? "", due: ymd(t.TaskDueDate) ?? "", done: ymd(t.TaskCompletionDate) ?? "",
      completion: t.EffectiveProgress, completed: "", partial: "", notWorked: "", open: "", followUps: t.FollowUpAttendCount, transfers: "",
    }))], [
      { header: "Task", accessor: "task" }, { header: "Parent task", accessor: "parent" }, { header: "Frequency", accessor: "frequency" },
      { header: "Person", accessor: "person" }, { header: "State (one-time)", accessor: "state" }, { header: "Assigned", accessor: "assigned" },
      { header: "Due", accessor: "due" }, { header: "Done", accessor: "done" }, { header: "Completion / progress %", accessor: "completion" }, { header: "Completed", accessor: "completed" },
      { header: "Partially completed", accessor: "partial" }, { header: "Not worked", accessor: "notWorked" }, { header: "Open", accessor: "open" },
      { header: "Follow-ups", accessor: "followUps" }, { header: "Transfers", accessor: "transfers" },
    ], `performance-report-${rangeFrom}-to-${rangeTo}-p${page}`);
  };

  return (
    <div className="space-y-5">
      <div className="bg-card" style={{ border: RULE }}>
        <div className="statrow six" style={{ padding: "16px 16px 18px" }}>
          {[
            { label: "Tasks", value: (data?.totals.tasks ?? 0) + oneOffAll.length, note: `${data?.totals.tasks ?? 0} recurring · ${oneOffAll.length} one-time` },
            { label: "Recurring completion", value: pct == null ? "—" : `${pct}%`, note: `${data?.totals.completed ?? 0} completed, ${data?.totals.partial ?? 0} partial of closed periods` },
            { label: "Periods not worked", value: data?.totals.notWorked ?? 0, note: "Closed with nothing done", red: (data?.totals.notWorked ?? 0) > 0 },
            { label: "One-time done on time", value: oneOffDone.length ? `${oneOffOnTime}/${oneOffDone.length}` : "—", note: `${oneOffDone.length} of ${oneOffAll.length} done` },
            { label: "One-time overdue", value: oneOffOverdue, note: "Open past the due date", red: oneOffOverdue > 0 },
            { label: "Follow-ups", value: (data?.totals.followUps ?? 0) + oneOffAll.reduce((n, t) => n + t.FollowUpAttendCount, 0), note: `${data?.totals.open ?? 0} periods still open` },
          ].map((x) => (
            <div key={x.label}>
              <span className="label">{x.label}</span>
              <p className="figure" style={{ fontSize: "clamp(18px, 2vw, 26px)", marginTop: 9, color: x.red ? "var(--red)" : undefined }}>{loading ? "…" : x.value}</p>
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
            <option value="">All</option>
            {oneOffView && <option>One-time</option>}
            {recurringView && FREQUENCIES.map((f) => <option key={f}>{f}</option>)}
          </select></label>
        <label className="space-y-1 w-56"><span className={`block ${LBL}`}>Task</span>
          <input className={INP} value={search} onChange={(e) => reset(setSearch)(e.target.value)} placeholder="Search task titles…" /></label>
      </div>

      <section className="bg-card" style={{ border: RULE }}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5" style={{ borderBottom: RULE }}>
          <PerfLegend />
          <div className="flex gap-1.5">
            <button onClick={() => { if (recurringOn) q.refetch(); if (showOneOff) oq.refetch(); }} disabled={fetching} className={`${KEY_LINE} h-8 w-8`} title="Refresh"><RefreshCw size={12} className={fetching ? "animate-spin" : ""} /></button>
            {canExport && <button onClick={exportCsv} disabled={!rows.length && !oneOffRows.length} className={`${KEY_LINE} h-8 px-3`}><Download size={12} /> Export CSV</button>}
          </div>
        </div>
        {error ? <p className="py-12 text-center text-sm text-destructive">{(error as Error)?.message}</p>
          : loading ? <p className="py-12 text-center text-sm text-muted-foreground">Loading…</p>
          : total === 0 ? <p className="py-12 text-center text-sm text-muted-foreground">No task in this range.</p>
          : <>
            {groups.map((g) => g.length === 1
              ? <PerfRowView key={`${g[0].row.taskId}-${g[0].row.holderId}`} row={g[0].row} cells={g[0].cells} transfers={g[0].transfers} from={rangeFrom}
                  onOpen={open} onHistory={setHistoryOf} />
              : <TaskGroupView key={`g${g[0].row.taskId}`} items={g} from={rangeFrom} onOpen={open} onHistory={setHistoryOf} />)}
            {oneOffRows.map((t) => <OneOffRowView key={`t${t.Id}`} t={t} from={rangeFrom} to={rangeTo} />)}
          </>}
        {total > 0 && (
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs text-muted-foreground">
            <span className="tabular-nums">Rows {pageStart + 1}–{Math.min(pageStart + pageSize, total)} of {total} · {fmtDay(rangeFrom)} – {fmtDay(rangeTo)}</span>
            <div className="flex gap-1.5">
              <button className={`${KEY_LINE} h-8 px-3`} disabled={page <= 1 || fetching} onClick={() => setPage((p) => p - 1)}><ArrowLeft size={12} /> Previous</button>
              <button className={`${KEY_LINE} h-8 px-3`} disabled={page >= pages || fetching} onClick={() => setPage((p) => p + 1)}>Next <ArrowRight size={12} /></button>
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
  const report = usePageRights("report-task-performance-report"); // given in Reports Rights
  return (
    <>
      <Breadcrumbs items={["Dashboard", "Follow-Up", "Appraisal", "Performance Report"]} />
      <FollowupShell
        title="Performance Report"
        subtitle="How each person kept up their tasks, recurring and one-time in one list: each recurring task's periods (completed, partly done or not worked, with hand-overs marked) and each one-time task's dates, progress and delay."
      >
        <Performance recurringView={recurring.canView} oneOffView={oneOff.canView || report.canView} canExport={recurring.canExport || oneOff.canExport || report.canExport} />
      </FollowupShell>
    </>
  );
}
