// Follow-up recurring tasks (backend/routes/followupRecurring.js). A task recurs Daily / Weekly / Monthly; each period
// has one entry, Pending until its assignee posts an update with a live photo, Missing if the period ends first.
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";

const BASE = "/api/followup-recurring";

export type Frequency = "Daily" | "Weekly" | "Monthly";
export const FREQUENCIES: Frequency[] = ["Daily", "Weekly", "Monthly"];
export type EntryStatus = "Pending" | "Updated" | "NotUpdated" | "Missing";

export interface RecurringEntry {
  id: number;
  taskId: number;
  title: string;
  /** The task's parent, when it is a sub-task. */
  parentTitle: string | null;
  frequency: Frequency;
  assigneeId: number;
  assigneeName: string | null;
  periodStart: string;
  periodEnd: string;
  periodLabel: string;
  status: EntryStatus;
  /** The update, or for NotUpdated the reason. */
  updateText: string | null;
  hasPhoto: boolean;
  submittedAt: string | null;
  missedMarkedAt: string | null;
  correctedAt: string | null;
  correctedByName: string | null;
  correctionNote: string | null;
  /** The latest follow-up's progress (100 once updated), how many follow-ups, and the last one's note. */
  progress: number;
  followUpCount: number;
  lastFollowUpAt: string | null;
  lastNote: string | null;
}

/** One follow-up on an occurrence; never changed once written. */
export interface RecurringFollowUp {
  id: number;
  entryId: number;
  userId: number;
  userName: string | null;
  note: string;
  progress: number;
  createdAt: string;
  /** A live photo was saved with it (GET /followups/:id/photo). */
  hasPhoto?: boolean;
  /** Set in a task's history (which spans occurrences). */
  periodStart?: string | null;
  periodLabel?: string | null;
}

/** A hand-over of a task: the assignee's own Transfer (with a reason), or a Reassign in the Recurring Tasks form. */
export interface RecurringTransfer {
  id: number;
  taskId: number;
  taskTitle: string | null;
  fromUserId: number;
  fromName: string | null;
  toUserId: number;
  toName: string | null;
  byName: string | null;
  at: string;
  /** The first period that changed hands. */
  effectiveFrom: string;
  reason: string | null;
  kind: "Transfer" | "Reassign";
}

export interface Page<T> { items: T[]; nextBeforeId: number | null }

export interface TaskHistory {
  today: string;
  task: {
    id: number; title: string; description: string | null; frequency: Frequency; assigneeId: number; assigneeName: string | null;
    startDate: string; endDate: string | null; isActive: boolean; isMine: boolean;
  };
  transfers: RecurringTransfer[];
  /** The first page only. */
  entries?: RecurringEntry[];
  followUps: Page<RecurringFollowUp>;
}

export interface RecurringTask {
  id: number;
  title: string;
  description: string;
  frequency: Frequency;
  assigneeId: number;
  assigneeName: string | null;
  parentTaskId: number | null;
  parentTitle: string | null;
  startDate: string;
  endDate: string | null;
  isActive: boolean;
  createdAt: string;
  createdByName: string | null;
  /** Its own reminder: "HH:mm" (India time) and, for Weekly, 1 = Monday … 7 = Sunday; for Monthly, 1–31. */
  reminderTime: string | null;
  reminderDay: number | null;
  counts: { updated: number; notUpdated: number; missing: number; pending: number };
  current: { id: number; status: EntryStatus; label: string } | null;
}

/** A repeating task's number: RTK + its id to six digits, the same way the database numbers one-off tasks
 * (TSK000001 from theirs), so every repeating task has one from the moment it exists. */
export const recurringTaskNo = (id: number) => `RTK${String(id).padStart(6, "0")}`;

export interface TaskInput {
  title: string;
  description: string;
  frequency?: Frequency;
  assigneeId: number;
  parentTaskId: number | null;
  startDate?: string;
  endDate: string | null;
  isActive?: boolean;
  reminderTime?: string | null;
  reminderDay?: number | null;
}

async function json<T>(res: Response, fallback: string): Promise<T> {
  if (!res.ok) throw await failure(res, fallback);
  return res.json();
}
const send = (url: string, method: string, body: unknown) =>
  fetchWithAuth(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// ── Mine ──
export const getMyUpdates = async (): Promise<{ today: string; pending: RecurringEntry[]; history: RecurringEntry[]; transfers: RecurringTransfer[] }> =>
  json(await fetchWithAuth(`${BASE}/my`), "Couldn't load your updates");
export const getEntry = async (id: number): Promise<RecurringEntry & { today: string }> =>
  json(await fetchWithAuth(`${BASE}/entries/${id}`), "Couldn't load the update");
export const getEntryPhoto = async (id: number): Promise<string> =>
  (await json<{ photo: string }>(await fetchWithAuth(`${BASE}/entries/${id}/photo`), "Couldn't load the photo")).photo;
export const submitUpdate = async (id: number, text: string, photo: string): Promise<void> => {
  await json(await send(`${BASE}/entries/${id}/update`, "POST", { text, photo }), "Couldn't post the update");
};
/** Reports the period not done, with the reason (no photo). */
export const reportNotUpdated = async (id: number, reason: string): Promise<void> => {
  await json(await send(`${BASE}/entries/${id}/update`, "POST", { text: reason, notUpdated: true }), "Couldn't report it");
};

// ── Follow-ups, transfers, history ──
const pageQs = (beforeId?: number | null, limit = 50) => `limit=${limit}${beforeId ? `&beforeId=${beforeId}` : ""}`;
export const getEntryFollowUps = async (entryId: number, beforeId?: number | null): Promise<Page<RecurringFollowUp>> =>
  json(await fetchWithAuth(`${BASE}/entries/${entryId}/followups?${pageQs(beforeId)}`), "Couldn't load the follow-ups");
export const addFollowUp = async (entryId: number, note: string, progress: number, photo: string | null = null): Promise<void> => {
  await json(await send(`${BASE}/entries/${entryId}/followups`, "POST", { note, progress, photo }), "Couldn't add the follow-up");
};
export const getFollowUpPhoto = async (id: number): Promise<string> =>
  (await json<{ photo: string }>(await fetchWithAuth(`${BASE}/followups/${id}/photo`), "Couldn't load the photo")).photo;
export const getTaskHistory = async (taskId: number, beforeId?: number | null): Promise<TaskHistory> =>
  json(await fetchWithAuth(`${BASE}/tasks/${taskId}/history?${pageQs(beforeId)}`), "Couldn't load the task's history");
export const transferTask = async (taskId: number, toUserId: number, reason: string): Promise<void> => {
  await json(await send(`${BASE}/tasks/${taskId}/transfer`, "POST", { toUserId, reason }), "Couldn't transfer the task");
};
export const getRecurringTransfers = async (): Promise<RecurringTransfer[]> =>
  json(await fetchWithAuth(`${BASE}/transfers`), "Couldn't load the transfers");

// ── Managers ──
export const getRecurringTasks = async (q: { search?: string; frequency?: string; active?: string } = {}): Promise<RecurringTask[]> => {
  const qs = new URLSearchParams();
  if (q.search) qs.set("search", q.search);
  if (q.frequency) qs.set("frequency", q.frequency);
  if (q.active) qs.set("active", q.active);
  return json(await fetchWithAuth(`${BASE}/tasks?${qs}`), "Couldn't load the recurring tasks");
};
export const createRecurringTask = async (t: TaskInput): Promise<{ id: number }> =>
  json(await send(`${BASE}/tasks`, "POST", t), "Couldn't create the task");
export const updateRecurringTask = async (id: number, t: TaskInput): Promise<void> => {
  await json(await send(`${BASE}/tasks/${id}`, "PUT", t), "Couldn't save the task");
};
export const deleteRecurringTask = async (id: number): Promise<void> => {
  await json(await fetchWithAuth(`${BASE}/tasks/${id}`, { method: "DELETE" }), "Couldn't delete the task");
};
export const getTaskEntries = async (id: number): Promise<RecurringEntry[]> =>
  json(await fetchWithAuth(`${BASE}/tasks/${id}/entries`), "Couldn't load the task's history");
export const getMissedLog = async (q: { frequency?: string; from?: string; to?: string } = {}): Promise<RecurringEntry[]> => {
  const qs = new URLSearchParams();
  if (q.frequency) qs.set("frequency", q.frequency);
  if (q.from) qs.set("from", q.from);
  if (q.to) qs.set("to", q.to);
  return json(await fetchWithAuth(`${BASE}/missed?${qs}`), "Couldn't load the missed log");
};
export const correctMissing = async (id: number, note: string, markUpdated: boolean): Promise<void> => {
  await json(await send(`${BASE}/entries/${id}/correct`, "PUT", { note, markUpdated }), "Couldn't save the correction");
};

// ── Performance Report (Follow-Up › Appraisal › Performance Report) ──
/** completed = updated; partial = closed with follow-ups or progress but no update; notWorked = closed with neither. */
export type PerfState = "completed" | "partial" | "notWorked" | "open";
export interface PerfCounts { completed: number; partial: number; notWorked: number; open: number; followUps: number }
export interface PerfEntry {
  id: number; start: string; end: string; label: string; state: PerfState; status: EntryStatus;
  assigneeId: number; assigneeName: string | null; progress: number; followUpCount: number;
  lastNote: string | null; lastFollowUpAt: string | null; submittedAt: string | null;
}
/** A task and one person who held its periods in the range. */
export interface PerfRow {
  taskId: number; title: string; frequency: Frequency; parentTitle: string | null;
  holderId: number; holderName: string | null; currentAssigneeId: number; currentAssigneeName: string | null;
  startDate: string; endDate: string | null; isActive: boolean; firstStart: string; lastStart: string; counts: PerfCounts;
}
export interface PerformanceReport {
  from: string; to: string; today: string; page: number; pageSize: number; total: number;
  totals: PerfCounts & { tasks: number; people: number };
  rows: PerfRow[];
  entriesByTask: Record<string, PerfEntry[]>;
  transfersByTask: Record<string, RecurringTransfer[]>;
}
export const getPerformanceReport = async (q: { from: string; to: string; assigneeId?: string; frequency?: string; search?: string; page?: number }): Promise<PerformanceReport> => {
  const qs = new URLSearchParams({ from: q.from, to: q.to, page: String(q.page ?? 1) });
  if (q.assigneeId) qs.set("assigneeId", q.assigneeId);
  if (q.frequency) qs.set("frequency", q.frequency);
  if (q.search) qs.set("search", q.search);
  return json(await fetchWithAuth(`${BASE}/performance?${qs}`), "Couldn't load the Performance Report");
};
