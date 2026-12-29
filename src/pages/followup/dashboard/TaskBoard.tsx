import React from "react";
import { Check, ChevronRight, ChevronDown, CornerDownRight, ListPlus } from "lucide-react";
import { KEY_LINE } from "@/components/sheet/sheetParts";
import { ProgressBar } from "@/components/followup/ProgressBar";
import { PRIORITIES, PRIORITY_COLORS, dueLabel, formatDate, type Priority, type Task } from "./board";

interface RowHandlers {
  onSelect: (id: string) => void;
  onPriorityChange: (id: number, priority: Priority) => void;
  onProgressChange: (id: number, progress: number) => void;
  onCreateSubtask: (task: Task) => void;
  childrenByParent: Map<number, Task[]>;
  expandedIds: Set<number>;
  onToggleExpand: (id: number) => void;
}

const TH = "px-2 py-2.5 text-left font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground whitespace-nowrap";

// One task as a table row. A Held task isn't "overdue" in the actionable sense — it's paused — so only an Active one
// gets the red edge and red due wording.
const TaskRow: React.FC<{ task: Task; depth: number; childCount: number; expanded: boolean } & RowHandlers> = ({
  task, depth, childCount, expanded, onSelect, onPriorityChange, onProgressChange, onCreateSubtask, onToggleExpand,
}) => {
  const overdue = task.Status === "Active" && dueLabel(task.DueDate).includes("overdue");
  const isChild = depth > 0;
  const hasChildren = childCount > 0;
  const open = () => onSelect(String(task.Id));

  return (
    <tr
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      }}
      className={`cursor-pointer transition-colors hover:bg-primary/[0.06] ${isChild ? "bg-foreground/[0.025]" : ""}`}
      style={{ borderBottom: "1px solid hsl(var(--foreground) / 0.12)" }}
    >
      <td className="pl-3 pr-2 py-2.5 align-top relative">
        <span className="absolute left-0 top-0 bottom-0 w-0.5" style={{ background: overdue ? "hsl(var(--destructive))" : "transparent" }} />
        <div className="flex items-start gap-1.5" style={{ paddingLeft: depth * 18 }}>
          {hasChildren ? (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onToggleExpand(task.Id); }}
              className="mt-0.5 p-0.5 -m-0.5 text-muted-foreground hover:text-foreground shrink-0"
              title={expanded ? "Collapse subtasks" : "Expand subtasks"}
            >
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span className="sr-only">{childCount} subtasks</span>
            </button>
          ) : isChild ? (
            <CornerDownRight size={11} className="mt-1 text-muted-foreground shrink-0" />
          ) : (
            <span className="w-[13px] shrink-0" />
          )}
          <div className="min-w-0">
            <span className="flex items-center gap-1 font-heading tabular-nums text-[0.625rem] text-muted-foreground uppercase tracking-[0.1em]">
              {task.TaskNo || "—"}
              {hasChildren && <span className="normal-case tracking-normal">({childCount})</span>}
            </span>
            <p className={`font-semibold text-foreground truncate ${isChild ? "text-xs" : "text-sm"}`}>{task.Subject}</p>
            {task.CaseProjectName && <p className="text-[0.6875rem] text-muted-foreground truncate">{task.CaseProjectName}</p>}
            {task.Tags?.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-1">
                {task.Tags.map((tag) => (
                  <span
                    key={tag.Id}
                    className="inline-flex items-center font-heading font-semibold uppercase tracking-[0.08em] truncate max-w-[110px] text-[0.5rem] px-1.5 py-0.5 border border-foreground/40 text-foreground"
                    title={tag.Name}
                  >
                    {tag.Name}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </td>
      <td className={`px-2 py-2.5 align-top text-xs font-medium whitespace-nowrap tabular-nums ${overdue ? "text-destructive" : "text-muted-foreground"}`}>
        {dueLabel(task.DueDate) || "—"}
      </td>
      <td className="px-2 py-2.5 align-top text-xs whitespace-nowrap tabular-nums text-muted-foreground">
        {task.NextFollowUpAt ? formatDate(task.NextFollowUpAt) : "—"}
      </td>
      <td className="px-2 py-2.5 align-top" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-1 flex-wrap max-w-[230px]">
          {PRIORITIES.map((p) => {
            const color = PRIORITY_COLORS[p];
            const checked = task.Priority === p;
            return (
              <button
                key={p}
                type="button"
                onClick={() => onPriorityChange(task.Id, p)}
                title={p}
                className="inline-flex items-center gap-1 font-heading font-semibold uppercase tracking-[0.06em] border text-[0.5rem] px-1.5 py-0.5 transition-colors"
                style={{
                  borderColor: checked ? color : "hsl(var(--foreground) / 0.25)",
                  color: checked ? color : "hsl(var(--muted-foreground))",
                  background: checked ? `color-mix(in srgb, ${color} 10%, transparent)` : "transparent",
                }}
              >
                <span className="border w-2.5 h-2.5 flex items-center justify-center shrink-0" style={{ borderColor: color, background: checked ? color : "transparent" }}>
                  {checked && <Check size={7} color="hsl(var(--card))" strokeWidth={3} />}
                </span>
                {p}
              </button>
            );
          })}
        </div>
      </td>
      <td className="px-2 py-2.5 align-top text-xs text-muted-foreground whitespace-nowrap">
        {task.Status}
        {task.CaseNumber && <div className="tabular-nums text-[0.625rem] mt-0.5">{task.CaseNumber}</div>}
      </td>
      <td className="px-2 py-2.5 align-top w-[150px]" onClick={(e) => e.stopPropagation()}>
        <ProgressBar value={task.EffectiveProgress ?? task.Progress ?? 0} onCommit={(v) => onProgressChange(task.Id, v)} disabled={task.HasChildren} size="sm" />
      </td>
      <td className="pl-2 pr-3 py-2.5 align-top text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
        <button type="button" onClick={() => onCreateSubtask(task)} className={`${KEY_LINE} h-8 px-3`} title="Create a subtask under this follow-up">
          <ListPlus size={12} /> Subtask
        </button>
      </td>
    </tr>
  );
};

// A task and, when expanded, its subtasks right below it, so a subtree stays together in the table.
const TaskRowNode: React.FC<{ task: Task; depth: number } & RowHandlers> = ({ task, depth, ...h }) => {
  const children = h.childrenByParent.get(task.Id) ?? [];
  const expanded = h.expandedIds.has(task.Id);
  return (
    <>
      <TaskRow task={task} depth={depth} childCount={children.length} expanded={expanded} {...h} />
      {expanded && children.map((c) => <TaskRowNode key={c.Id} task={c} depth={depth + 1} {...h} />)}
    </>
  );
};

/** One bucket of the board (Overdue, Today, Upcoming, On Hold): its heading and its table. Nothing when empty. */
export const TaskGroup: React.FC<{ title: string; tasks: Task[]; red?: boolean } & RowHandlers> = ({ title, tasks, red, ...h }) => {
  if (tasks.length === 0) return null;
  return (
    <div>
      <div className="flex items-center gap-2.5 mb-2.5">
        <span className="label" style={{ color: red ? "var(--red)" : "var(--ink)" }}>{title}</span>
        <span className="label">{tasks.length}</span>
        <span style={{ flex: 1, height: 1, background: "var(--rule-soft)" }} />
      </div>
      <div className="overflow-x-auto" style={{ border: "1px solid var(--ink)" }}>
        <table className="w-full min-w-[860px]">
          <thead>
            <tr style={{ borderBottom: "1px solid var(--ink)" }}>
              <th className={`${TH} pl-3`}>Task</th>
              <th className={TH}>Due</th>
              <th className={TH}>Next follow-up</th>
              <th className={TH}>Priority</th>
              <th className={TH}>Status</th>
              <th className={TH}>Progress</th>
              <th className={`${TH} pr-3 text-right`}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => <TaskRowNode key={t.Id} task={t} depth={0} {...h} />)}
          </tbody>
        </table>
      </div>
    </div>
  );
};
