import React from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient, useIsFetching } from "@tanstack/react-query";
import { toast } from "sonner";
import { Search } from "lucide-react";
import { KEY, KEY_INK, KEY_LINE, SheetStats } from "@/components/sheet/sheetParts";
import { SHEET_FRAME_CSS, Detail, Skel } from "@/components/sheet/Sheet";
import { TaskDrawer } from "@/components/followup/TaskDrawer";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { usePageRights } from "@/hooks/usePageRights";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import {
  API, PRIORITIES, PRIORITY_COLORS, BUCKET_LABELS, PERFORMANCE_QUERY, startOfDay, formatDate,
  fetchFollowUpBoard, fetchClosedCount, fetchCancelledCount, fetchAssigneeOptions,
  type Bucket, type Priority, type Task,
} from "./dashboard/board";
import { TaskGroup } from "./dashboard/TaskBoard";
import { Performance } from "./dashboard/Performance";

// The Follow-Up dashboard: the live task board (what is due, late, coming up, on hold) and, for those with the task
// performance right, the performance figures that used to be the separate Task Management dashboard.

const FIELD = "w-full mt-1.5 h-9 border border-foreground/40 focus:border-foreground bg-card px-2.5 text-sm text-foreground outline-none";
const FIELD_LABEL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";

const FollowUp: React.FC = () => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  usePageRights("followup-dashboard");
  const performance = usePageRights("task-performance-report");
  const [search, setSearch] = React.useState("");
  const [priorityFilter, setPriorityFilter] = React.useState<Priority | null>(null);
  const [bucketFilter, setBucketFilter] = React.useState<Bucket | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedTaskId, setSelectedTaskId] = React.useState<string | null>(searchParams.get("view"));

  // Collapsed by default — a task's subtasks appear under it once its chevron is clicked.
  const [expandedIds, setExpandedIds] = React.useState<Set<number>>(() => new Set());
  const toggleExpanded = (id: number) =>
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Create Subtask: opened from a row; the parent's Id goes straight through as ParentTaskId, and Department and
  // Case Number are inherited from it. Uses the same POST /api/task-master as Task Master.
  const [subtaskParent, setSubtaskParent] = React.useState<Task | null>(null);
  const [subtaskForm, setSubtaskForm] = React.useState({ subject: "", dueDate: "", assignedTo: "", priority: "Normal" as string });
  const [savingSubtask, setSavingSubtask] = React.useState(false);

  // Its own cache key: these are {value, label} options, while the Performance report and Recurring tasks cache the
  // same endpoint as {id, name} under "task-master-assignable-users". Sharing the key let whichever page loaded
  // first hand the other the wrong shape (the report then crashed on u.name.localeCompare until a refresh).
  const { data: assigneeOptions = [] } = useQuery({ queryKey: ["task-master-assignee-options"], queryFn: fetchAssigneeOptions, staleTime: 5 * 60 * 1000 });

  const openSubtaskDialog = (task: Task) => {
    setSubtaskParent(task);
    setSubtaskForm({ subject: "", dueDate: "", assignedTo: "", priority: "Normal" });
  };

  const handleCreateSubtask = async () => {
    if (!subtaskParent) return;
    if (!subtaskForm.subject.trim()) {
      toast.warning("Subject is required");
      return;
    }
    setSavingSubtask(true);
    try {
      const res = await fetchWithAuth(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          Subject: subtaskForm.subject.trim(),
          DueDate: subtaskForm.dueDate || null,
          AssignedTo: subtaskForm.assignedTo ? parseInt(subtaskForm.assignedTo) : null,
          Priority: subtaskForm.priority,
          Department: subtaskParent.Department || null,
          CaseNumber: subtaskParent.CaseNumber || null,
          ParentTaskId: subtaskParent.Id,
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Couldn't create the subtask.");
      toast.success("Subtask created");
      setExpandedIds((prev) => new Set(prev).add(subtaskParent.Id));
      setSubtaskParent(null);
      await queryClient.invalidateQueries({ queryKey: ["followup-board"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't create the subtask.");
    } finally {
      setSavingSubtask(false);
    }
  };

  // Deep link (e.g. the reminder bell): open the task ?view= names, then drop the param so it doesn't reopen.
  React.useEffect(() => {
    const view = searchParams.get("view");
    if (!view) return;
    setSelectedTaskId(view);
    const next = new URLSearchParams(searchParams);
    next.delete("view");
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { data: tasks = [], isLoading, dataUpdatedAt } = useQuery({ queryKey: ["followup-board"], queryFn: fetchFollowUpBoard, staleTime: 60 * 1000 });
  const { data: closedCount = 0 } = useQuery({ queryKey: ["closed-board-count"], queryFn: fetchClosedCount, staleTime: 60 * 1000 });
  const { data: cancelledCount = 0 } = useQuery({ queryKey: ["cancelled-board-count"], queryFn: fetchCancelledCount, staleTime: 60 * 1000 });
  const fetching = useIsFetching({ queryKey: ["followup-board"] }) + useIsFetching({ queryKey: [PERFORMANCE_QUERY] }) > 0;
  const readAt = dataUpdatedAt ? new Date(dataUpdatedAt) : new Date();

  const reread = () => {
    for (const key of ["followup-board", "closed-board-count", "cancelled-board-count", PERFORMANCE_QUERY]) {
      queryClient.invalidateQueries({ queryKey: [key] });
    }
  };

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (priorityFilter && t.Priority !== priorityFilter) return false;
      if (!q) return true;
      // Every field a task could be looked up by; dates both as stored and as shown.
      const haystack = [
        t.TaskNo, t.Subject, t.Details, t.Department, t.CaseNumber, t.Priority, t.Status,
        t.CaseCompanyName, t.CaseProjectName, t.CaseFinYearName, t.DueDate,
        t.DueDate ? formatDate(t.DueDate) : null,
        t.NextFollowUpAt ? formatDate(t.NextFollowUpAt) : null,
        ...(t.Tags?.map((tag) => tag.Name) ?? []),
      ];
      return haystack.some((field) => field?.toString().toLowerCase().includes(q));
    });
  }, [tasks, search, priorityFilter]);

  // Subtasks sit under their parent, so only top-level tasks are bucketed; a subtask's own due date still shows.
  const childrenByParent = React.useMemo(() => {
    const map = new Map<number, Task[]>();
    for (const t of filtered) {
      if (!t.ParentTaskId) continue;
      map.set(t.ParentTaskId, [...(map.get(t.ParentTaskId) ?? []), t]);
    }
    return map;
  }, [filtered]);

  const buckets = React.useMemo(() => {
    const top = filtered.filter((t) => !t.ParentTaskId && t.DueDate);
    const today = startOfDay(new Date());
    const overdue: Task[] = [];
    const dueToday: Task[] = [];
    const upcoming: Task[] = [];
    for (const t of top.filter((t) => t.Status === "Active")) {
      const due = startOfDay(new Date(t.DueDate as string));
      if (due < today) overdue.push(t);
      else if (due === today) dueToday.push(t);
      else upcoming.push(t);
    }
    const byDue = (a: Task, b: Task) => new Date(a.DueDate as string).getTime() - new Date(b.DueDate as string).getTime();
    return {
      overdue: overdue.sort(byDue),
      dueToday: dueToday.sort(byDue),
      upcoming: upcoming.sort(byDue),
      onHold: top.filter((t) => t.Status === "Hold").sort(byDue),
    };
  }, [filtered]);
  const totalActive = buckets.overdue.length + buckets.dueToday.length + buckets.upcoming.length + buckets.onHold.length;

  const handleStatusChange = async (id: string, status: string, cancelReasonId?: string) => {
    const res = await fetchWithAuth(`${API}/${id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ Status: status, CancelReasonId: cancelReasonId }),
    });
    if (!res.ok) {
      toast.error((await res.json().catch(() => ({}))).error || "Couldn't change the follow-up's status.");
      return;
    }
    toast.success(status === "Cancel" ? "Task cancelled" : `Task marked ${status}`);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["followup-board"] }),
      queryClient.invalidateQueries({ queryKey: ["followup-task", id] }),
      queryClient.invalidateQueries({ queryKey: ["cancelled-board-count"] }),
      queryClient.invalidateQueries({ queryKey: ["closed-board-count"] }),
      queryClient.invalidateQueries({ queryKey: [PERFORMANCE_QUERY] }),
    ]);
  };

  const handlePriorityChange = async (id: number, priority: Priority) => {
    const res = await fetchWithAuth(`${API}/${id}/priority`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ Priority: priority }),
    });
    if (!res.ok) {
      toast.error((await res.json().catch(() => ({}))).error || "Couldn't update the priority.");
      return;
    }
    toast.success(`Priority set to ${priority}`);
    await queryClient.invalidateQueries({ queryKey: ["followup-board"] });
  };

  const handleProgressChange = async (id: number, progress: number) => {
    const res = await fetchWithAuth(`${API}/${id}/progress`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ Progress: progress }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) toast.error(data.error || "Couldn't update the progress.");
    else if (progress === 100) toast.success("Task marked Completed");
    // Refetch either way: on a refusal the bar snaps back to what is actually saved.
    await queryClient.invalidateQueries({ queryKey: ["followup-board"] });
  };

  const rowHandlers = {
    onSelect: setSelectedTaskId,
    onPriorityChange: handlePriorityChange,
    onProgressChange: handleProgressChange,
    onCreateSubtask: openSubtaskDialog,
    childrenByParent,
    expandedIds,
    onToggleExpand: toggleExpanded,
  };
  const pickBucket = (b: Bucket) => setBucketFilter((f) => (f === b ? null : b));

  return (
    <div>
      <style>{SHEET_FRAME_CSS}</style>
      <Breadcrumbs items={["Dashboard", "Follow-Up"]} />
      <div className="sheet-frame sheet-in">
        {/* Title block */}
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "stretch" }}>
          <div style={{ flex: "1 1 320px", padding: "22px 22px 20px", minWidth: 0 }}>
            <p className="label">CivilierERP · Follow-Up</p>
            <h1 className="title" style={{ fontSize: "clamp(28px, 3.4vw, 44px)", margin: "8px 0 0", lineHeight: 1.05 }}>Follow-Up overview</h1>
            <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--ink-2)", maxWidth: "60ch" }}>
              The tasks needing attention, sorted by urgency, and how the work is moving across people, statuses and priorities.
            </p>
          </div>
          <div className="mono titleblock" style={{ flex: "1 1 280px", maxWidth: 380, minWidth: 240, display: "grid", gridTemplateColumns: "1fr 1fr", borderLeft: "1px solid var(--ink)", fontSize: 13 }}>
            <div style={{ gridColumn: "1 / -1", padding: "10px 14px", borderBottom: "1px solid var(--ink)" }}>
              <span className="label" style={{ display: "block", marginBottom: 3 }}>Date</span>
              {readAt.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
            </div>
            <div style={{ padding: "10px 14px", borderRight: "1px solid var(--ink)" }}>
              <span className="label" style={{ display: "block", marginBottom: 3 }}>Read at</span>
              {readAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
            </div>
            <div style={{ padding: "10px 14px", display: "flex", alignItems: "flex-end" }}>
              <button onClick={reread} disabled={fetching} className="label link" style={{ color: "var(--blue)" }}>
                {fetching ? "Reading…" : "Re-read"}
              </button>
            </div>
          </div>
        </div>

        {/* The strip: priority filter and the six counts; the first four filter the board below */}
        <div className="cell">
          <div className="flex flex-wrap items-center gap-2" style={{ marginBottom: 16 }}>
            <span className="label" style={{ marginRight: 4 }}>Priority</span>
            {PRIORITIES.map((p) => {
              const active = priorityFilter === p;
              const color = PRIORITY_COLORS[p];
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPriorityFilter(active ? null : p)}
                  className={`${KEY} h-8 px-3 border ${active ? "" : "border-border text-muted-foreground hover:bg-muted"}`}
                  style={active ? { background: `color-mix(in srgb, ${color} 16%, transparent)`, borderColor: `color-mix(in srgb, ${color} 45%, transparent)`, color } : undefined}
                >
                  {p}
                </button>
              );
            })}
            <div className="relative w-full sm:w-64 sm:ml-auto">
              <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search tasks…"
                aria-label="Search tasks"
                className="w-full h-9 pl-9 pr-3 border border-foreground/40 focus:border-foreground bg-card text-sm text-foreground placeholder:text-muted-foreground/60 outline-none"
              />
            </div>
          </div>
          <SheetStats
            loading={isLoading}
            items={[
              { label: "Due Today", value: buckets.dueToday.length, active: bucketFilter === "dueToday", onClick: () => pickBucket("dueToday") },
              { label: "Overdue", value: buckets.overdue.length, red: buckets.overdue.length > 0, active: bucketFilter === "overdue", onClick: () => pickBucket("overdue") },
              { label: "Upcoming", value: buckets.upcoming.length, active: bucketFilter === "upcoming", onClick: () => pickBucket("upcoming") },
              { label: "On Hold", value: buckets.onHold.length, active: bucketFilter === "onHold", onClick: () => pickBucket("onHold") },
              { label: "Close", value: closedCount, onClick: () => navigate("/followup/close-tasks") },
              { label: "Cancelled", value: cancelledCount, onClick: () => navigate("/followup/cancelled-tasks") },
            ]}
          />
        </div>

        {/* A — the board */}
        <Detail
          tag="A"
          title={bucketFilter ? BUCKET_LABELS[bucketFilter] : "Tasks"}
          note={bucketFilter ? (
            <button type="button" onClick={() => setBucketFilter(null)} className="label link" style={{ color: "var(--blue)" }}>Show all</button>
          ) : `${totalActive} with a due date`}
        >
          {isLoading ? (
            <><Skel h={26} /><Skel h={26} /><Skel h={26} /></>
          ) : totalActive === 0 ? (
            <p style={{ fontSize: 13, color: "var(--graphite)", margin: 0 }}>No active tasks with a due date. Create one from Task Master to see it here.</p>
          ) : bucketFilter && buckets[bucketFilter].length === 0 ? (
            <p style={{ fontSize: 13, color: "var(--graphite)", margin: 0 }}>No {BUCKET_LABELS[bucketFilter].toLowerCase()} tasks right now.</p>
          ) : (
            <div className="space-y-6">
              {(!bucketFilter || bucketFilter === "overdue") && <TaskGroup title="Overdue" red tasks={buckets.overdue} {...rowHandlers} />}
              {(!bucketFilter || bucketFilter === "dueToday") && <TaskGroup title="Today" tasks={buckets.dueToday} {...rowHandlers} />}
              {(!bucketFilter || bucketFilter === "upcoming") && <TaskGroup title="Upcoming" tasks={buckets.upcoming} {...rowHandlers} />}
              {(!bucketFilter || bucketFilter === "onHold") && <TaskGroup title="On Hold" tasks={buckets.onHold} {...rowHandlers} />}
            </div>
          )}
        </Detail>

        {/* B–E — task performance (the former Task Management dashboard) */}
        {performance.canView && <Performance />}
      </div>

      <TaskDrawer taskId={selectedTaskId} onClose={() => setSelectedTaskId(null)} onStatusChange={handleStatusChange} />

      <Dialog open={!!subtaskParent} onOpenChange={(open) => !open && setSubtaskParent(null)}>
        <DialogContent className="rounded-none p-5 gap-4">
          <DialogHeader>
            <DialogTitle className="font-heading">Create subtask{subtaskParent ? ` — under ${subtaskParent.TaskNo}` : ""}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block">
              <span className={FIELD_LABEL}>Subject *</span>
              <input
                type="text"
                autoFocus
                value={subtaskForm.subject}
                onChange={(e) => setSubtaskForm((f) => ({ ...f, subject: e.target.value }))}
                className={FIELD}
                placeholder="What needs to be done?"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className={FIELD_LABEL}>Due date</span>
                <DateInput value={subtaskForm.dueDate} onChange={(e) => setSubtaskForm((f) => ({ ...f, dueDate: e.target.value }))} className={FIELD} />
              </label>
              <label className="block">
                <span className={FIELD_LABEL}>Priority</span>
                <select value={subtaskForm.priority} onChange={(e) => setSubtaskForm((f) => ({ ...f, priority: e.target.value }))} className={FIELD}>
                  {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
            </div>
            <label className="block">
              <span className={FIELD_LABEL}>Assignee</span>
              <SearchableNativeSelect value={subtaskForm.assignedTo} onChange={(e) => setSubtaskForm((f) => ({ ...f, assignedTo: e.target.value }))} className={FIELD}>
                <option value="">Unassigned</option>
                {assigneeOptions.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
              </SearchableNativeSelect>
            </label>
          </div>
          <DialogFooter>
            <button type="button" onClick={() => setSubtaskParent(null)} className={`${KEY_LINE} h-9 px-4`}>Cancel</button>
            <button type="button" onClick={handleCreateSubtask} disabled={savingSubtask} className={`${KEY_INK} h-9 px-4`}>
              {savingSubtask ? "Creating…" : "Create subtask"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default FollowUp;
