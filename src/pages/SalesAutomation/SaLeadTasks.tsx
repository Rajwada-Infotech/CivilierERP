import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarClock, Check, Pencil, Phone, Plus, RotateCcw, UserPlus, X, XCircle } from "lucide-react";
import type { ExportColumn } from "@/lib/export";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { useAuth } from "@/contexts/AuthContext";
import { refreshSa, useAddressFilters } from "@/hooks/useLeadActivities";
import { ExportMenu } from "@/components/ExportMenu";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { getStatusLabel } from "@/components/StatusBadge";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { forEachLead, inputCls, Labelled, leadBtn, LeadConfirm, RescheduleDialog, send, TASK_PRIORITIES, TaskDialog, TASKS, taskTime, useSalesUsers, type LeadTask } from "@/components/sa/LeadActions";
import { dueIn, FigureButton, fmtDay, GridBar, GridSelect, InterestTag, leadPath, Pager, plural, RowMenu, StageCell, SummaryBand } from "@/components/sa/saCells";

// What was promised to a customer besides a call or a visit, by when it is due.

interface TaskList { rows: LeadTask[]; total: number; figures: Record<string, number> }
async function load<T = TaskList>(query: string): Promise<T> {
  const res = await fetchWithAuth(`${TASKS}?${query}`);
  if (!res.ok) throw await failure(res, "Couldn't load the lead tasks.");
  return res.json();
}

// The keys are the server's (TASK_FIGURES in backend/routes/saLeadTasks.js).
const FIGURES = [
  { key: "Overdue", label: "Overdue", tone: "text-red-300" },
  { key: "Today", label: "Due today", tone: "text-amber-300" },
  { key: "Later", label: "Later", tone: "text-white" },
  { key: "NoDate", label: "No date", tone: "text-white" },
  { key: "DoneWeek", label: "Done this week", tone: "text-emerald-300" },
];
const SECTIONS: Record<string, string> = { Overdue: "Overdue", Today: "Today", Later: "Later", NoDate: "No date", Done: "Done", Cancelled: "Cancelled" };
const WHOSE = [["", "Everyone's"], ["mine", "Given to me"], ["given", "Given by me"]];
const PAGE = 25;
const card = "rounded-xl border border-border bg-card";

const isOpen = (t: LeadTask) => t.Status !== "Done" && t.Status !== "Cancelled";
const clock = (t: LeadTask) => {
  const time = taskTime(t.DueDate);
  return time && new Date(`2000-01-01T${time}`).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
};
const dayAndTime = (t: LeadTask) => (t.DueDate ? [fmtDay(String(t.DueDate).slice(0, 10)), clock(t)].filter(Boolean).join(", ") : "");
const whenText = (t: LeadTask) =>
  t.Status === "Done" ? (t.CompletedAt ? `Done ${fmtDay(t.CompletedAt)}` : "Done") : t.Status === "Cancelled" ? "Cancelled"
  : t.Section === "Overdue" ? `${plural(-(dueIn(t.DueDate) ?? 0), "day")} overdue` : t.Section === "Today" ? clock(t) || "Any time today" : dayAndTime(t) || "No date";
const giver = (t: LeadTask) => (t.CreatedBy && t.CreatedBy !== t.AssignedTo ? t.CreatedByName : "");

const exportColumns: ExportColumn[] = [
  { header: "Task", accessor: "Title" }, { header: "Notes", accessor: "Description" }, { header: "Lead ID", accessor: "LeadUid" }, { header: "Customer", accessor: "CustomerName" },
  { header: "Mobile", accessor: "Mobile" }, { header: "Stage", accessor: "LeadStatus" }, { header: "Assigned to", accessor: "AssigneeName" }, { header: "Given by", accessor: "CreatedByName" },
  { header: "Due", accessor: "DueDate" }, { header: "Priority", accessor: "Priority" }, { header: "Status", accessor: "Status" }, { header: "Done on", accessor: "CompletedAt" },
];
const toRecord = (t: LeadTask) => ({ ...t, DueDate: dayAndTime(t), LeadStatus: getStatusLabel(t.LeadStatus), Status: getStatusLabel(t.Status), CompletedAt: t.CompletedAt ? fmtDay(t.CompletedAt) : "" });

/** Marks tasks done, with what came of them, or gives them to someone else. */
const TasksDialog: React.FC<{ what: "done" | "give"; tasks: LeadTask[]; onClose: () => void; onDone: () => void }> = ({ what, tasks, onClose, onDone }) => {
  const qc = useQueryClient();
  const { data: users = [] } = useSalesUsers(what === "give");
  const [note, setNote] = useState("");
  const [to, setTo] = useState("");
  const [saving, setSaving] = useState(false);
  const only = tasks.length === 1 ? tasks[0] : null;
  const person = users.find((u) => String(u.Id) === to);
  const done = what === "done";
  const save = async () => {
    setSaving(true);
    const r = await forEachLead(tasks, (t) => send(`${TASKS}/${t.Id}`, "PUT", done ? { Status: "Done", Note: note } : { AssignedTo: person!.Id }, "Couldn't update the task."));
    setSaving(false);
    if (r.done) toast.success(done ? (only ? "Task completed" : `${plural(r.done, "task")} completed`) : `${only ? "Task" : plural(r.done, "task")} given to ${person!.Name}`);
    if (r.failed) toast.error(only ? translateError(r.error) : `${plural(r.failed, "task")} not updated. ${translateError(r.error)}`);
    if (r.done) { onDone(); onClose(); }
    await refreshSa(qc);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle className="font-heading text-base">{done ? "Done: what came of it?" : "Give to someone else"}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground break-words">{only ? [only.Title, only.CustomerName].filter(Boolean).join(" · ") : `${tasks.length} tasks selected`}</p>
        {done ? (
          <Labelled text="Note (optional) · kept in the lead's history"><textarea autoFocus rows={3} value={note} onChange={(e) => setNote(e.target.value)} className={`${inputCls} resize-none`} /></Labelled>
        ) : (
          <Labelled text="Assign to">
            <SearchableNativeSelect value={to} onChange={(e) => setTo(e.target.value)} className={inputCls}>
              <option value="">Choose a person</option>
              {users.filter((u) => u.Id !== only?.AssignedTo).map((u) => <option key={u.Id} value={String(u.Id)}>{u.Name}</option>)}
            </SearchableNativeSelect>
          </Labelled>
        )}
        <div className="flex justify-end gap-2 pt-2 border-t border-border">
          <button type="button" onClick={onClose} className={leadBtn}>Close</button>
          <button type="button" onClick={save} disabled={saving || (!done && !person)} className="min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40">{saving ? "Saving…" : done ? "Mark done" : "Save"}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

type What = "done" | "give" | "move" | "edit" | "cancel" | "new";

const SaLeadTasks: React.FC = () => {
  const qc = useQueryClient();
  const { get, change, typed, setTyped } = useAddressFilters();
  const { currentUser, canDoAction } = useAuth();
  const canCreate = canDoAction("sa-lead-tasks", "create");
  const canEdit = canDoAction("sa-lead-tasks", "edit");
  const seesLeads = canDoAction("sa-leads", "view");
  const manager = currentUser?.role !== "sales_person";
  const { data: users = [] } = useSalesUsers(manager);

  const figure = FIGURES.find((f) => f.key === get("figure"));
  const status = figure ? "" : get("status");
  const page = Math.max(Number(get("page")) || 1, 1);
  const query = new URLSearchParams(Object.entries({
    q: get("q"), whose: get("whose"), person: manager ? get("person") : "", priority: get("priority"), figure: figure?.key ?? "", status,
  }).filter(([, v]) => v)).toString();
  const { data, error, isLoading, isFetching, isPlaceholderData, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["sa-lead-tasks", query, page], queryFn: () => load(`${query}&page=${page}&pageSize=${PAGE}`), staleTime: 30_000, placeholderData: keepPreviousData,
  });
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const f = data?.figures;

  // The last task of a page was closed: go to the page before.
  useEffect(() => {
    if (data && !isFetching && !isPlaceholderData && !rows.length && page > 1) change({ page: total ? String(Math.ceil(total / PAGE)) : "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, isFetching, isPlaceholderData]);

  const [picked, setPicked] = useState<number[]>([]);
  useEffect(() => setPicked([]), [query, page]);
  const [dialog, setDialog] = useState<{ what: What; tasks: LeadTask[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const selected = rows.filter((t) => isOpen(t) && picked.includes(t.Id));
  const close = () => setDialog(null);

  const setStatus = async (t: LeadTask, Status: string, done: string) => {
    setBusy(true);
    try { await send(`${TASKS}/${t.Id}`, "PUT", { Status }, "Couldn't update the task."); toast.success(done); await refreshSa(qc); }
    catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setBusy(false); }
  };
  const filtered = !!(get("q") || get("whose") || (manager && get("person")) || get("priority") || figure || status);
  const clear = () => { setTyped(""); change({ q: "", whose: "", person: "", priority: "", figure: "", status: "" }); };
  const sections = Object.keys(SECTIONS).map((key) => ({ key, rows: rows.filter((t) => t.Section === key) })).filter((s) => s.rows.length);

  const row = (t: LeadTask) => {
    const open = isOpen(t);
    const name = t.CustomerName || t.LeadUid || "Lead";
    const late = t.Section === "Overdue";
    const urgent = open && t.Priority === "Urgent";
    return (
      <li key={t.Id} className={`flex gap-3 px-4 py-3 ${picked.includes(t.Id) ? "bg-primary/5" : ""}`}>
        {canEdit && open && <input type="checkbox" checked={picked.includes(t.Id)} onChange={() => setPicked((p) => (p.includes(t.Id) ? p.filter((id) => id !== t.Id) : [...p, t.Id]))} aria-label={`Select ${t.Title}`} className="mt-1 h-4 w-4 shrink-0 accent-primary" />}
        <div className="min-w-0 flex-1 grid gap-x-4 gap-y-1.5 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1.3fr)_minmax(0,0.8fr)] items-start">
          <div className="min-w-0">
            <p className={`text-sm font-medium break-words ${open ? "text-foreground" : "text-muted-foreground"}`}>{t.Title}</p>
            {t.Description && <p className="text-xs text-muted-foreground break-words line-clamp-2" title={t.Description}>{t.Description}</p>}
          </div>
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              {seesLeads ? <Link to={leadPath(t.LeadId)} className="font-medium text-foreground hover:text-primary hover:underline">{name}</Link> : <span className="font-medium text-foreground">{name}</span>}
              {InterestTag(t.Classification)}
            </p>
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">{t.Mobile && <span className="tabular-nums">{t.Mobile}</span>}{StageCell(t.LeadStatus)}</p>
          </div>
          <div className="min-w-0 text-sm">
            <span className="text-foreground">{t.AssigneeName || "Nobody"}</span>
            {giver(t) && <span className="text-xs text-muted-foreground md:block max-md:ml-1.5">from {giver(t)}</span>}
          </div>
          <div className="md:hidden">{when(t, late, urgent)}</div>
          <div className="md:hidden">{buttons(t, open)}</div>
        </div>
        <div className="hidden md:flex w-52 shrink-0 flex-col items-end gap-1.5">{when(t, late, urgent)}{buttons(t, open)}</div>
      </li>
    );
  };
  const when = (t: LeadTask, late: boolean, urgent: boolean) => (
    <p title={dayAndTime(t)} className={`text-xs font-medium ${late ? "text-red-600" : t.Section === "Today" ? "text-amber-600" : "text-muted-foreground"}`}>
      {whenText(t)}{t.Priority !== "Normal" && <span className={urgent ? "text-red-600" : ""}> · {t.Priority}</span>}
    </p>
  );
  const buttons = (t: LeadTask, open: boolean) => (
    <div className="flex items-center gap-1.5">
      {canEdit && (open ? (
        <>
          <button type="button" onClick={() => setDialog({ what: "done", tasks: [t] })} className={`${leadBtn} !border-emerald-500/40 text-emerald-700 dark:text-emerald-400`}><Check size={13} /> Done</button>
          <button type="button" onClick={() => setDialog({ what: "move", tasks: [t] })} className={leadBtn}><CalendarClock size={13} /> Move</button>
        </>
      ) : <button type="button" disabled={busy} onClick={() => setStatus(t, "Pending", "Task updated")} className={`${leadBtn} disabled:opacity-40`}><RotateCcw size={13} /> Reopen</button>)}
      <RowMenu name={t.Title} actions={[
        canEdit && { label: "Edit task", icon: Pencil, onClick: () => setDialog({ what: "edit", tasks: [t] }) },
        canEdit && open && { label: "Give to someone else", icon: UserPlus, onClick: () => setDialog({ what: "give", tasks: [t] }) },
        !!t.Mobile && { label: "Call the lead", icon: Phone, onClick: () => { window.location.href = `tel:${t.Mobile}`; } },
        canEdit && open && { label: "Cancel task", icon: XCircle, danger: true, onClick: () => setDialog({ what: "cancel", tasks: [t] }) },
      ]} />
    </div>
  );

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Engagement", "Tasks"]} title="Tasks" subtitle="What was promised to a customer besides a call or a visit."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />
          <ExportMenu data={rows.map(toRecord)} fetchData={async () => (await load<{ rows: LeadTask[] }>(`${query}&all=1`)).rows.map(toRecord)} columns={exportColumns} title="Tasks" filename="lead-tasks" disabled={!total} />
          {canCreate && <button type="button" onClick={() => setDialog({ what: "new", tasks: [] })} className="inline-flex items-center gap-1.5 min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white"><Plus size={14} /> New task</button>}
        </div>
      }>
      {f && (
        <SummaryBand title={f.Overdue + f.Today ? `${plural(f.Overdue + f.Today, "task")} to do now` : "Nothing due now"} lines={[]}>
          {FIGURES.map((x) => <FigureButton key={x.key} value={f[x.key] ?? 0} label={x.label} tone={x.tone} on={figure === x} onClick={() => change({ figure: figure === x ? "" : x.key, status: "" })} />)}
        </SummaryBand>
      )}

      <section className={`${card} overflow-hidden`}>
        <GridBar search={typed} onSearch={setTyped} placeholder="Search task or lead">
          <div className="flex rounded-md border border-border overflow-hidden">
            {WHOSE.map(([k, label]) => (
              <button key={k} type="button" aria-pressed={get("whose") === k} onClick={() => change({ whose: k })}
                className={`h-9 px-3 text-xs font-medium border-r last:border-r-0 border-border ${get("whose") === k ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted"}`}>{label}</button>
            ))}
          </div>
          {manager && <GridSelect label="Person: All" value={get("person")} onChange={(v) => change({ person: v })} options={users.map((u) => [String(u.Id), u.Name] as const)} />}
          <GridSelect label="Priority: All" value={get("priority")} onChange={(v) => change({ priority: v })} options={[...TASK_PRIORITIES].reverse().map((p) => [p, p] as const)} />
          <GridSelect label="Open tasks" value={status} onChange={(v) => change({ status: v, figure: "" })} options={[["Done", "Done"], ["Cancelled", "Cancelled"], ["all", "All tasks"]]} />
          {filtered && <button type="button" onClick={clear} className="inline-flex items-center gap-1 h-9 px-2 text-xs text-primary hover:underline"><X size={13} /> Clear</button>}
        </GridBar>

        {selected.length > 0 && (
          <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-border bg-primary/10 backdrop-blur px-4 py-2">
            <span className="mr-2 text-sm font-medium text-foreground">{plural(selected.length, "task")} selected</span>
            <button type="button" onClick={() => setDialog({ what: "done", tasks: selected })} className={`${leadBtn} bg-card`}><Check size={13} /> Mark done</button>
            <button type="button" onClick={() => setDialog({ what: "move", tasks: selected })} className={`${leadBtn} bg-card`}><CalendarClock size={13} /> Move</button>
            <button type="button" onClick={() => setDialog({ what: "give", tasks: selected })} className={`${leadBtn} bg-card`}><UserPlus size={13} /> Give to someone else</button>
            <button type="button" onClick={() => setPicked([])} className="ml-auto text-xs text-primary hover:underline">Clear</button>
          </div>
        )}

        {error && !data ? <p className="p-6 text-sm text-red-600">{(error as Error).message}</p>
          : isLoading ? <p className="p-6 text-sm text-muted-foreground">Loading tasks…</p>
          : !rows.length ? <p className="p-6 text-center text-sm text-muted-foreground">{filtered ? "No tasks match." : "No open tasks."}</p>
          : sections.map((s) => {
            const ids = s.rows.filter(isOpen).map((t) => t.Id);
            const every = ids.length > 0 && ids.every((id) => picked.includes(id));
            return (
              <div key={s.key}>
                <h2 className={`flex items-center gap-3 border-b border-border px-4 py-2 text-sm font-semibold ${s.key === "Overdue" ? "bg-red-500/5 text-red-700 dark:text-red-300" : "bg-muted/40 text-foreground"}`}>
                  {canEdit && ids.length > 0 && <input type="checkbox" checked={every} onChange={() => setPicked((p) => (every ? p.filter((id) => !ids.includes(id)) : [...new Set([...p, ...ids])]))} aria-label={`Select all shown under ${SECTIONS[s.key]}`} className="h-4 w-4 accent-primary" />}
                  <span>{SECTIONS[s.key]} <span className="font-normal tabular-nums text-muted-foreground">· {figure?.key === "DoneWeek" ? total : f?.[s.key] ?? s.rows.length}</span></span>
                </h2>
                <ul className="divide-y divide-border border-b border-border">{s.rows.map(row)}</ul>
              </div>
            );
          })}
        <Pager page={page} size={PAGE} total={total} onPage={(p) => change({ page: p > 1 ? String(p) : "" })} />
      </section>

      {dialog?.what === "new" && <TaskDialog onClose={close} />}
      {dialog?.what === "edit" && <TaskDialog task={dialog.tasks[0]} onClose={close} />}
      {(dialog?.what === "done" || dialog?.what === "give") && <TasksDialog what={dialog.what} tasks={dialog.tasks} onClose={close} onDone={() => setPicked([])} />}
      {dialog?.what === "move" && <RescheduleDialog items={dialog.tasks.map((t) => ({ kind: "task", id: t.Id, lead: { Id: t.LeadId, CustomerName: t.CustomerName, LeadUid: t.LeadUid, Mobile: t.Mobile }, time: taskTime(t.DueDate) }))} onClose={close} onDone={() => setPicked([])} />}
      {dialog?.what === "cancel" && <LeadConfirm title="Cancel task" lead={{ CustomerName: dialog.tasks[0].Title, Mobile: dialog.tasks[0].CustomerName }} onClose={close} onConfirm={() => { const t = dialog.tasks[0]; close(); setStatus(t, "Cancelled", "Task cancelled"); }} />}
    </SalesAutoShell>
  );
};

export default SaLeadTasks;
