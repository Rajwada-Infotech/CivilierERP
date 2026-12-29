// Follow-Up dashboard: the task board's types, date wording and feeds. Kept apart from the components so Fast Refresh
// can hot-swap them (a file mixing components with other exports reloads the page instead).
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { fmtDate as fmtDateWith } from "@/lib/format";

export const API = "/api/task-master";
/** Query key of the task performance figures (sections B–E), so the page's Re-read can refresh them too. */
export const PERFORMANCE_QUERY = "task-dashboard-report";
export const PRIORITIES = ["Very Important", "Important", "Normal"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const PRIORITY_COLORS: Record<Priority, string> = {
  "Very Important": "hsl(var(--destructive))",
  Important: "hsl(var(--foreground))",
  Normal: "hsl(var(--primary))",
};

export const BUCKET_LABELS = {
  dueToday: "Due Today",
  overdue: "Overdue",
  upcoming: "Upcoming",
  onHold: "On Hold",
} as const;
export type Bucket = keyof typeof BUCKET_LABELS;

export interface Task {
  Id: number;
  TaskNo: string;
  Subject: string;
  Details: string | null;
  Department: string | null;
  DueDate: string | null;
  CaseNumber: string | null;
  Priority: string;
  Status: string;
  CaseCompanyName: string | null;
  CaseProjectName: string | null;
  CaseFinYearName: string | null;
  NextFollowUpAt: string | null;
  ParentTaskId: number | null;
  ParentTaskNo: string | null;
  ParentTaskSubject: string | null;
  Tags: { Id: number; Name: string }[];
  Progress: number;
  EffectiveProgress: number;
  HasChildren: boolean;
}

/** Active and Held tasks — Follow-Up's own feed, refetched whenever a task changes. */
export async function fetchFollowUpBoard(): Promise<Task[]> {
  const res = await fetchWithAuth(`${API}/followup-board`);
  if (!res.ok) throw await failure(res, "Couldn't load the tasks.");
  return res.json().catch(() => []);
}

// Closed and Cancelled tasks live outside the board (their own pages); fetched here only for the strip's counts.
async function countOf(path: string): Promise<number> {
  const res = await fetchWithAuth(`${API}/${path}`);
  if (!res.ok) return 0;
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) ? rows.length : 0;
}
export const fetchClosedCount = () => countOf("closed-board");
export const fetchCancelledCount = () => countOf("cancelled-board");

/** The Assignee list in the Create Subtask dialog — the same one Task Master's quick-add uses. */
export async function fetchAssigneeOptions(): Promise<{ value: string; label: string }[]> {
  const res = await fetchWithAuth(`${API}/assignable-users`);
  if (!res.ok) return [];
  const data: { id: number; name: string }[] = await res.json().catch(() => []);
  return data.map((u) => ({ value: String(u.id), label: u.name }));
}

export function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function formatDate(date: string): string {
  return fmtDateWith(date, { locale: undefined });
}

export function dueLabel(dueDate: string | null): string {
  if (!dueDate) return "";
  const diffDays = Math.round((startOfDay(new Date(dueDate)) - startOfDay(new Date())) / 86400000);
  const dateStr = formatDate(dueDate);
  if (diffDays < 0) return `${Math.abs(diffDays)}d overdue · ${dateStr}`;
  if (diffDays === 0) return `Due Today · ${dateStr}`;
  if (diffDays === 1) return `Due Tomorrow · ${dateStr}`;
  return `Due in ${diffDays}d · ${dateStr}`;
}
