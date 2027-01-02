// Follow-up · Recurring Tasks (managers): set up tasks that recur Daily / Weekly / Monthly for one person, nest them
// (a task can sit under a parent task, and the list shows sub-tasks under it), follow each task's history (Updated,
// Not updated with its reason, and Missing entries in date order), and keep the missed-entry log. A Missing entry is never
// removed; an authorised user corrects it, with a reason, and it stays in the history as corrected.
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, History, Image as ImageIcon, MessagesSquare, PenSquare, Plus, RefreshCw, Send } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { FollowupShell } from "@/components/followup/FollowupShell";
import { SheetMark } from "@/components/sheet/Sheet";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { SearchableSelect } from "@/components/SearchableSelect";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import {
  FREQUENCIES, correctMissing, createRecurringTask, getMissedLog, getRecurringTasks, getTaskEntries, updateRecurringTask,
  type Frequency, type RecurringEntry, type RecurringTask,
} from "@/api/followupRecurringApi";
import { RecurringReminderInput, emptyReminder, reminderBody, reminderProblem, type ReminderValue } from "./recurring/RecurringReminderInput";
import { EntryMark, PhotoDialog } from "./recurring/parts";
import { HistoryDialog as TaskStoryDialog, TransferDialog } from "./recurring/TaskDialogs";
import { DIALOG, INP, KEY_INK, KEY_LINE, LBL, RULE, RULE_SOFT, TH, fmtDay, fmtWhen } from "./recurring/sheet";

const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

async function fetchUsers(): Promise<{ id: number; name: string }[]> {
  const r = await fetchWithAuth("/api/task-master/assignable-users");
  return r.ok ? r.json() : [];
}

// ── Set up / edit a task ─────────────────────────────────────────────────────
interface Form { title: string; description: string; frequency: Frequency; assigneeId: string; parentTaskId: string; startDate: string; endDate: string; isActive: boolean; reminder: ReminderValue }
const emptyForm = (): Form => ({ title: "", description: "", frequency: "Daily", assigneeId: "", parentTaskId: "", startDate: istToday(), endDate: "", isActive: true, reminder: emptyReminder() });

/** The ids of a task and every task under it, at any depth (none of them can be its parent). */
function selfAndBelow(all: RecurringTask[], id: number): Set<number> {
  const out = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of all) if (t.parentTaskId != null && out.has(t.parentTaskId) && !out.has(t.id)) { out.add(t.id); grew = true; }
  }
  return out;
}

export function TaskDialog({ open, task, onClose, onSaved }: { open: boolean; task: RecurringTask | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<Form>(emptyForm());
  const [busy, setBusy] = useState(false);
  const { data: users = [] } = useQuery({ queryKey: ["task-master-assignable-users"], queryFn: fetchUsers, staleTime: 5 * 60_000, enabled: open });
  const { data: allTasks = [] } = useQuery({ queryKey: ["followup-recurring-tasks", "all"], queryFn: () => getRecurringTasks({}), staleTime: 30_000, enabled: open });
  const parentOptions = useMemo(() => {
    const blocked = task ? selfAndBelow(allTasks, task.id) : new Set<number>();
    return allTasks.filter((t) => !blocked.has(t.id)).map((t) => ({ value: String(t.id), label: t.parentTitle ? `${t.title} (under ${t.parentTitle})` : t.title }));
  }, [allTasks, task]);
  const [openedFor, setOpenedFor] = useState<number | "new" | null>(null);
  const key = open ? (task?.id ?? "new") : null;
  if (key !== openedFor) {
    setOpenedFor(key);
    if (key !== null) setForm(task ? {
      title: task.title, description: task.description, frequency: task.frequency, assigneeId: String(task.assigneeId),
      parentTaskId: task.parentTaskId != null ? String(task.parentTaskId) : "",
      startDate: task.startDate, endDate: task.endDate ?? "", isActive: task.isActive,
      reminder: { time: task.reminderTime ?? "", day: task.reminderDay != null ? String(task.reminderDay) : "" },
    } : emptyForm());
  }
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    if (!form.title.trim()) return void toast.error("Give the task a title.");
    if (!form.assigneeId) return void toast.error("Choose who the task is assigned to.");
    if (!form.startDate) return void toast.error("Choose the start date.");
    if (form.endDate && form.endDate < form.startDate) return void toast.error("The end date is before the start date.");
    const reminderError = reminderProblem(form.frequency, form.reminder);
    if (reminderError) return void toast.error(reminderError);
    setBusy(true);
    try {
      const body = {
        title: form.title.trim(), description: form.description.trim(), assigneeId: Number(form.assigneeId),
        parentTaskId: form.parentTaskId ? Number(form.parentTaskId) : null, endDate: form.endDate || null,
        ...reminderBody(form.frequency, form.reminder),
      };
      if (task) await updateRecurringTask(task.id, { ...body, frequency: form.frequency, isActive: form.isActive });
      else await createRecurringTask({ ...body, frequency: form.frequency, startDate: form.startDate });
      toast.success(task ? "Task saved" : "Task set up — its first update is open");
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save the task");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className={`max-w-lg max-h-[92vh] overflow-y-auto thin-scroll ${DIALOG}`} style={{ border: RULE }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-[0.75rem] font-bold uppercase tracking-[0.14em]">{task ? "Edit recurring task" : "New recurring task"}</DialogTitle>
          <DialogDescription className="text-xs">One update with a live photo is due from the assignee every period.</DialogDescription>
        </DialogHeader>
        <label className="block space-y-1"><span className={`block ${LBL}`}>Title *</span>
          <input className={INP} value={form.title} maxLength={200} onChange={(e) => set("title", e.target.value)} /></label>
        <label className="block space-y-1"><span className={`block ${LBL}`}>Description</span>
          <textarea rows={3} maxLength={2000} value={form.description} onChange={(e) => set("description", e.target.value)}
            className="w-full border border-foreground/40 focus:border-foreground bg-card px-2.5 py-2 text-sm text-foreground outline-none resize-none" /></label>
        <div className="space-y-1"><span className={`block ${LBL}`}>Frequency *</span>
          <div className="inline-flex" style={{ border: RULE }}>
            {FREQUENCIES.map((f, i) => (
              <button key={f} type="button"
                // A weekday (1–7) and a day of the month (1–31) mean different things: a new frequency clears the reminder's day.
                onClick={() => setForm((cur) => (cur.frequency === f ? cur : { ...cur, frequency: f, reminder: { ...cur.reminder, day: "" } }))}
                className={`h-9 px-4 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] ${form.frequency === f ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground"}`}
                style={{ borderLeft: i ? RULE : undefined }}>{f}</button>
            ))}
          </div>
          <p className="text-[0.6875rem] text-muted-foreground">Daily: every day · Weekly: Monday to Sunday · Monthly: the calendar month (India time).</p>
          {task && form.frequency !== task.frequency && (
            <p className="text-[0.6875rem] text-foreground">
              Changing from {task.frequency} to {form.frequency}: the {task.frequency.toLowerCase()} period open now finishes as it is, and {form.frequency.toLowerCase()} periods
              start right after it. Past periods stay as they were. (A task with nothing posted yet switches straight away.)
            </p>
          )}
        </div>
        <div className="space-y-1"><span className={`block ${LBL}`}>Reminder</span>
          <RecurringReminderInput frequency={form.frequency} value={form.reminder} onChange={(v) => set("reminder", v)} />
        </div>
        <div className="space-y-1"><span className={`block ${LBL}`}>Assigned to *</span>
          <SearchableSelect sheet value={form.assigneeId} onChange={(v) => set("assigneeId", v)} placeholder="Choose a person"
            searchPlaceholder="Search people…" options={users.map((u) => ({ value: String(u.id), label: u.name }))} />
          {task && <p className="text-[0.6875rem] text-muted-foreground">A new assignee takes over the update that is open now.</p>}
        </div>
        <div className="space-y-1"><span className={`block ${LBL}`}>Parent task</span>
          <SearchableSelect sheet value={form.parentTaskId} onChange={(v) => set("parentTaskId", v)} placeholder="None — a top-level task"
            searchPlaceholder="Search tasks…" options={[{ value: "", label: "None — a top-level task" }, ...parentOptions]} />
          <p className="text-[0.6875rem] text-muted-foreground">Put this task under another to plan related checks together.</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1"><span className={`block ${LBL}`}>Start date *</span>
            {task ? <p className="text-sm tabular-nums">{fmtDay(task.startDate)}</p>
              : <DateInput value={form.startDate} onChange={(e) => set("startDate", e.target.value)} />}
          </div>
          <div className="space-y-1"><span className={`block ${LBL}`}>End date</span>
            <DateInput value={form.endDate} clearable onChange={(e) => set("endDate", e.target.value)} />
          </div>
        </div>
        {task && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.isActive} onChange={(e) => set("isActive", e.target.checked)} />
            Active <span className="text-[0.6875rem] text-muted-foreground">— stopping it withdraws the open update; Missing entries stay</span>
          </label>
        )}
        <div className="flex justify-end gap-2 pt-3" style={{ borderTop: RULE }}>
          <button className={`${KEY_LINE} h-9 px-4`} disabled={busy} onClick={onClose}>Cancel</button>
          <button className={`${KEY_INK} h-9 px-4`} disabled={busy} onClick={save}>{busy ? "Saving…" : task ? "Save" : "Set up"}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Correct a Missing entry ──────────────────────────────────────────────────
export function CorrectDialog({ entry, onClose, onDone }: { entry: RecurringEntry | null; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [markUpdated, setMarkUpdated] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!entry) return;
    if (!note.trim()) return void toast.error("Give the reason for the correction.");
    setBusy(true);
    try {
      await correctMissing(entry.id, note.trim(), markUpdated);
      toast.success("Correction saved");
      setNote(""); setMarkUpdated(false);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save the correction");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className={`max-w-md ${DIALOG}`} style={{ border: RULE }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-[0.75rem] font-bold uppercase tracking-[0.14em]">Correct a missed entry</DialogTitle>
          <DialogDescription className="text-xs">{entry?.title} · {entry?.assigneeName} · {entry?.periodLabel}</DialogDescription>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">The entry stays in the history as missed and corrected, with your name, the time and the reason.</p>
        <label className="block space-y-1"><span className={`block ${LBL}`}>Reason *</span>
          <textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)}
            className="w-full border border-foreground/40 focus:border-foreground bg-card px-2.5 py-2 text-sm text-foreground outline-none resize-none" /></label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={markUpdated} onChange={(e) => setMarkUpdated(e.target.checked)} />
          <span>Count it as updated <span className="block text-[0.6875rem] text-muted-foreground">The update was given another way (a call, a site visit).</span></span>
        </label>
        <div className="flex justify-end gap-2 pt-3" style={{ borderTop: RULE }}>
          <button className={`${KEY_LINE} h-9 px-4`} disabled={busy} onClick={onClose}>Cancel</button>
          <button className={`${KEY_INK} h-9 px-4`} disabled={busy || !note.trim()} onClick={save}>{busy ? "Saving…" : "Save correction"}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── An entry list (history / missed log) ─────────────────────────────────────
export function EntryTable({ entries, showTask, canEdit, onPhoto, onCorrect }: {
  entries: RecurringEntry[]; showTask: boolean; canEdit: boolean; onPhoto: (e: RecurringEntry) => void; onCorrect: (e: RecurringEntry) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr style={{ borderBottom: RULE }}>
          <th className={TH}>Period</th>
          {showTask && <><th className={TH}>Task</th><th className={TH}>Assignee</th></>}
          <th className={TH}>State</th><th className={TH}>Update / correction</th><th className={TH}>When</th><th className={TH} />
        </tr></thead>
        <tbody>
          {entries.length === 0 ? (
            <tr><td colSpan={showTask ? 7 : 5} className="px-3 py-8 text-center text-muted-foreground">Nothing here.</td></tr>
          ) : entries.map((e) => (
            <tr key={e.id} className="align-top" style={{ borderBottom: RULE_SOFT, borderLeft: e.status === "Missing" && !e.correctedAt ? "3px solid hsl(var(--destructive))" : undefined }}>
              <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">{e.periodLabel}<div className="text-[0.6875rem] text-muted-foreground">{e.frequency}</div></td>
              {showTask && <><td className="px-3 py-2.5"><div className="font-medium">{e.title}</div>{e.parentTitle && <div className="text-[0.6875rem] text-muted-foreground">Under {e.parentTitle}</div>}</td><td className="px-3 py-2.5">{e.assigneeName || "—"}</td></>}
              <td className="px-3 py-2.5"><EntryMark e={e} /></td>
              <td className="px-3 py-2.5 max-w-[340px]">
                {e.updateText && <p className="line-clamp-2">{e.status === "NotUpdated" ? <span className="text-muted-foreground">Reason: </span> : null}{e.updateText}</p>}
                {e.correctedAt && <p className="text-[0.6875rem] text-muted-foreground mt-0.5">Corrected by {e.correctedByName || "—"} on {fmtWhen(e.correctedAt)}: {e.correctionNote}</p>}
                {!e.updateText && !e.correctedAt && <span className="text-muted-foreground">—</span>}
              </td>
              <td className="px-3 py-2.5 whitespace-nowrap text-xs text-muted-foreground">
                {e.submittedAt ? `${e.status === "NotUpdated" ? "Reported" : "Posted"} ${fmtWhen(e.submittedAt)}` : e.missedMarkedAt ? `Marked missing ${fmtWhen(e.missedMarkedAt)}` : "Open"}
              </td>
              <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-1.5">
                {e.hasPhoto && <button className={`${KEY_LINE} h-7 px-2`} onClick={() => onPhoto(e)}><ImageIcon size={11} /> Photo</button>}
                {canEdit && e.status === "Missing" && !e.correctedAt && <button className={`${KEY_LINE} h-7 px-2`} onClick={() => onCorrect(e)}>Correct</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function HistoryDialog({ task, canEdit, onClose, onPhoto, onCorrect }: {
  task: RecurringTask | null; canEdit: boolean; onClose: () => void; onPhoto: (e: RecurringEntry) => void; onCorrect: (e: RecurringEntry) => void;
}) {
  const { data = [], isLoading } = useQuery({
    queryKey: ["followup-recurring-entries", task?.id], queryFn: () => getTaskEntries(task!.id), enabled: !!task, staleTime: 15_000,
  });
  const newestFirst = useMemo(() => [...data].reverse(), [data]);
  return (
    <Dialog open={!!task} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`max-w-4xl max-h-[92vh] overflow-y-auto thin-scroll ${DIALOG}`} style={{ border: RULE }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-base font-bold">{task?.title}</DialogTitle>
          <DialogDescription className="text-xs">{task?.parentTitle ? `Under ${task.parentTitle} · ` : ""}{task?.frequency} · {task?.assigneeName} · from {fmtDay(task?.startDate ?? null)}{task?.endDate ? ` to ${fmtDay(task.endDate)}` : ""}</DialogDescription>
        </DialogHeader>
        {task?.description && <p className="text-sm whitespace-pre-line">{task.description}</p>}
        <div style={{ border: RULE }}>
          {isLoading ? <p className="px-4 py-8 text-center text-sm text-muted-foreground">Loading…</p>
            : <EntryTable entries={newestFirst} showTask={false} canEdit={canEdit} onPhoto={onPhoto} onCorrect={onCorrect} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── The page ─────────────────────────────────────────────────────────────────
/** Shown as Follow-Up › Tasks to someone with the Recurring Tasks right but not Task Master's. */
export default function RecurringTasks() {
  const qc = useQueryClient();
  const rights = usePageRights("followup-recurring-tasks");
  const [tab, setTab] = useState<"tasks" | "missed">("tasks");
  const [search, setSearch] = useState("");
  const [frequency, setFrequency] = useState("");
  const [active, setActive] = useState("1");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [editing, setEditing] = useState<RecurringTask | null>(null);
  const [creating, setCreating] = useState(false);
  const [historyOf, setHistoryOf] = useState<RecurringTask | null>(null);
  const [photoOf, setPhotoOf] = useState<RecurringEntry | null>(null);
  const [correcting, setCorrecting] = useState<RecurringEntry | null>(null);
  // The task's story (transfers and follow-ups) and the transfer form.
  const [storyOf, setStoryOf] = useState<number | null>(null);
  const [transferOf, setTransferOf] = useState<RecurringTask | null>(null);

  const tasksQ = useQuery({
    queryKey: ["followup-recurring-tasks", search, frequency, active],
    queryFn: () => getRecurringTasks({ search, frequency, active }), staleTime: 30_000, enabled: tab === "tasks",
  });
  const missedQ = useQuery({
    queryKey: ["followup-recurring-missed", frequency, from, to],
    queryFn: () => getMissedLog({ frequency, from, to }), staleTime: 30_000, enabled: tab === "missed",
  });
  const tasks = useMemo(() => tasksQ.data ?? [], [tasksQ.data]);
  // Sub-tasks under their parent; a task whose parent isn't in this list (filtered out) stands at the top level and
  // names its parent.
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const rows = useMemo(() => {
    const ids = new Set(tasks.map((t) => t.id));
    const kids = new Map<number, RecurringTask[]>();
    const roots: RecurringTask[] = [];
    for (const t of tasks) {
      if (t.parentTaskId != null && ids.has(t.parentTaskId)) {
        if (!kids.has(t.parentTaskId)) kids.set(t.parentTaskId, []);
        kids.get(t.parentTaskId)!.push(t);
      } else roots.push(t);
    }
    const out: Array<{ task: RecurringTask; depth: number; childCount: number }> = [];
    const seen = new Set<number>();
    const walk = (t: RecurringTask, depth: number) => {
      if (seen.has(t.id)) return;
      seen.add(t.id);
      const children = kids.get(t.id) ?? [];
      out.push({ task: t, depth, childCount: children.length });
      if (!collapsed.has(t.id)) children.forEach((c) => walk(c, depth + 1));
    };
    roots.forEach((r) => walk(r, 0));
    return out;
  }, [tasks, collapsed]);
  const toggleCollapse = (id: number) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const totals = useMemo(() => tasks.reduce((s, t) => ({
    active: s.active + (t.isActive ? 1 : 0),
    dueNow: s.dueNow + (t.current?.status === "Pending" ? 1 : 0),
    notUpdated: s.notUpdated + t.counts.notUpdated,
    missing: s.missing + t.counts.missing,
  }), { active: 0, dueNow: 0, notUpdated: 0, missing: 0 }), [tasks]);

  const refresh = () => ["followup-recurring-tasks", "followup-recurring-missed", "followup-recurring-entries", "followup-recurring-my"]
    .forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const fetching = tab === "tasks" ? tasksQ.isFetching : missedQ.isFetching;

  return (
    <>
      <Breadcrumbs items={["Dashboard", "Follow-Up", "Tasks"]} />
      <FollowupShell
        title="Recurring Tasks"
        subtitle="Tasks that recur daily, weekly or monthly: one update with a live photo each period (or the reason it wasn't done), a missed period logged."
        action={
          <div className="flex items-center gap-2">
            <button onClick={refresh} disabled={fetching} className={`${KEY_LINE} h-9 w-9`} title="Refresh"><RefreshCw size={13} className={fetching ? "animate-spin" : ""} /></button>
            {rights.canCreate && <button onClick={() => setCreating(true)} className={`${KEY_INK} h-9 px-4`}><Plus size={13} /> New task</button>}
          </div>
        }
      >
        <div className="space-y-5">
          <div className="bg-card" style={{ border: RULE }}>
            <div className="statrow four" style={{ padding: "16px 16px 18px" }}>
              {[
                { label: "Active tasks", value: totals.active, note: `${tasks.length} in this list` },
                { label: "Due now", value: totals.dueNow, note: "Current period not yet updated" },
                { label: "Not updated", value: totals.notUpdated, note: "Periods reported not done, with a reason", red: totals.notUpdated > 0 },
                { label: "Missing", value: totals.missing, note: "Periods ended without an update", red: totals.missing > 0, go: () => setTab("missed") },
              ].map((x) => (
                <div key={x.label}>
                  {x.go ? <button onClick={x.go} className="label link">{x.label}</button> : <span className="label">{x.label}</span>}
                  <p className="figure" style={{ fontSize: "clamp(18px, 2vw, 26px)", marginTop: 9, color: x.red ? "var(--red)" : undefined }}>{tasksQ.isLoading ? "…" : x.value}</p>
                  <p style={{ fontSize: 11.5, color: "var(--graphite)", marginTop: 6 }}>{x.note}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-stretch bg-card overflow-x-auto" style={{ border: RULE }}>
            {([["tasks", "Tasks"], ["missed", "Missed log"]] as const).map(([k, l]) => (
              <button key={k} onClick={() => setTab(k)} style={{ borderRight: RULE_SOFT }}
                className={`px-4 h-11 font-heading text-[0.6875rem] font-semibold uppercase tracking-[0.1em] shrink-0 ${tab === k ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground hover:bg-primary/5"}`}>{l}</button>
            ))}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            {tab === "tasks" && (
              <label className="space-y-1 w-full sm:w-64"><span className={`block ${LBL}`}>Search</span>
                <input className={INP} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Task or person" /></label>
            )}
            <label className="space-y-1"><span className={`block ${LBL}`}>Frequency</span>
              <select className={`${INP} w-40`} value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                <option value="">All</option>{FREQUENCIES.map((f) => <option key={f}>{f}</option>)}
              </select></label>
            {tab === "tasks" ? (
              <label className="space-y-1"><span className={`block ${LBL}`}>Show</span>
                <select className={`${INP} w-36`} value={active} onChange={(e) => setActive(e.target.value)}>
                  <option value="1">Active</option><option value="0">Stopped</option><option value="">All</option>
                </select></label>
            ) : (
              <>
                <div className="space-y-1 w-40"><span className={`block ${LBL}`}>From</span><DateInput value={from} clearable onChange={(e) => setFrom(e.target.value)} /></div>
                <div className="space-y-1 w-40"><span className={`block ${LBL}`}>To</span><DateInput value={to} clearable onChange={(e) => setTo(e.target.value)} /></div>
              </>
            )}
          </div>

          {tab === "tasks" ? (
            <div className="bg-card overflow-x-auto" style={{ border: RULE }}>
              {tasksQ.isError ? <p className="py-12 text-center text-sm text-destructive">{(tasksQ.error as Error)?.message}</p>
                : tasksQ.isLoading ? <p className="py-12 text-center text-sm text-muted-foreground">Loading…</p> : (
                <table className="w-full text-sm">
                  <thead><tr style={{ borderBottom: RULE }}>
                    <th className={`${TH} min-w-[15rem]`}>Task</th><th className={TH}>Frequency</th><th className={TH}>Assigned to</th><th className={TH}>Runs</th>
                    <th className={TH}>Now</th><th className={`${TH} text-right`}>Updated</th><th className={`${TH} text-right`}>Not updated</th>
                    <th className={`${TH} text-right`}>Missing</th><th className={TH} />
                  </tr></thead>
                  <tbody>
                    {tasks.length === 0 ? (
                      <tr><td colSpan={9} className="px-3 py-10 text-center text-muted-foreground">
                        No recurring tasks{rights.canCreate ? <> — <button className="underline" onClick={() => setCreating(true)}>set up the first</button></> : ""}.
                      </td></tr>
                    ) : rows.map(({ task: t, depth, childCount }) => (
                      <tr key={t.id} className={`align-top ${t.isActive ? "" : "text-muted-foreground"}`} style={{ borderBottom: RULE_SOFT }}>
                        <td className="px-3 py-2.5">
                          <div className="flex items-start gap-1.5" style={{ paddingLeft: depth * 20 }}>
                            {childCount > 0 ? (
                              <button type="button" onClick={() => toggleCollapse(t.id)} className="mt-0.5 shrink-0 text-foreground"
                                aria-label={collapsed.has(t.id) ? "Show sub-tasks" : "Hide sub-tasks"}>
                                {collapsed.has(t.id) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                              </button>
                            ) : <span className="w-3.5 shrink-0" />}
                            <div className="min-w-0">
                              <div className="font-medium">{t.title}</div>
                              {t.description && <div className="text-[0.6875rem] text-muted-foreground line-clamp-1 max-w-[280px]">{t.description}</div>}
                              {childCount > 0 && <div className="text-[0.6875rem] text-muted-foreground">{childCount} sub-task{childCount === 1 ? "" : "s"}</div>}
                              {depth === 0 && t.parentTitle && <div className="text-[0.6875rem] text-muted-foreground">Under {t.parentTitle}</div>}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">{t.frequency}</td>
                        <td className="px-3 py-2.5">{t.assigneeName || "—"}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-xs tabular-nums">{fmtDay(t.startDate)}{t.endDate ? ` – ${fmtDay(t.endDate)}` : " onward"}{!t.isActive && <div><SheetMark text="Stopped" tone="draft" /></div>}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap">{t.current ? <><EntryMark e={{ status: t.current.status, correctedAt: null, missedMarkedAt: null }} /><div className="text-[0.6875rem] text-muted-foreground mt-1">{t.current.label}</div></> : <span className="text-muted-foreground">—</span>}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{t.counts.updated}</td>
                        <td className={`px-3 py-2.5 text-right tabular-nums ${t.counts.notUpdated ? "text-destructive" : ""}`}>{t.counts.notUpdated}</td>
                        <td className={`px-3 py-2.5 text-right tabular-nums ${t.counts.missing ? "text-destructive font-semibold" : ""}`}>{t.counts.missing}</td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-1.5">
                          <button className={`${KEY_LINE} h-7 px-2`} onClick={() => setHistoryOf(t)}><History size={11} /> History</button>
                          <button className={`${KEY_LINE} h-7 px-2`} onClick={() => setStoryOf(t.id)} title="Transfers and follow-ups"><MessagesSquare size={11} /> Follow-ups</button>
                          {rights.canEdit && t.isActive && <button className={`${KEY_LINE} h-7 px-2`} onClick={() => setTransferOf(t)}><Send size={11} /> Transfer</button>}
                          {rights.canEdit && <button className={`${KEY_LINE} h-7 px-2`} onClick={() => setEditing(t)}><PenSquare size={11} /> Edit</button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ) : (
            <div className="bg-card" style={{ border: RULE }}>
              {missedQ.isError ? <p className="py-12 text-center text-sm text-destructive">{(missedQ.error as Error)?.message}</p>
                : missedQ.isLoading ? <p className="py-12 text-center text-sm text-muted-foreground">Loading…</p>
                : <EntryTable entries={missedQ.data ?? []} showTask canEdit={rights.canEdit} onPhoto={setPhotoOf} onCorrect={setCorrecting} />}
            </div>
          )}
        </div>
      </FollowupShell>

      <TaskDialog open={creating || !!editing} task={editing} onClose={() => { setCreating(false); setEditing(null); }}
        onSaved={() => { setCreating(false); setEditing(null); refresh(); }} />
      <HistoryDialog task={historyOf} canEdit={rights.canEdit} onClose={() => setHistoryOf(null)} onPhoto={setPhotoOf} onCorrect={setCorrecting} />
      <TaskStoryDialog taskId={storyOf} onClose={() => setStoryOf(null)} />
      <TransferDialog task={transferOf} onClose={() => setTransferOf(null)} onDone={() => { setTransferOf(null); refresh(); }} />
      <PhotoDialog entry={photoOf} onClose={() => setPhotoOf(null)} />
      <CorrectDialog entry={correcting} onClose={() => setCorrecting(null)} onDone={() => { setCorrecting(null); refresh(); }} />
    </>
  );
}
