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
  counts: { updated: number; notUpdated: number; missing: number; pending: number };
  current: { id: number; status: EntryStatus; label: string } | null;
}

export interface TaskInput {
  title: string;
  description: string;
  frequency?: Frequency;
  assigneeId: number;
  parentTaskId: number | null;
  startDate?: string;
  endDate: string | null;
  isActive?: boolean;
}

async function json<T>(res: Response, fallback: string): Promise<T> {
  if (!res.ok) throw await failure(res, fallback);
  return res.json();
}
const send = (url: string, method: string, body: unknown) =>
  fetchWithAuth(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// ── Mine ──
export const getMyUpdates = async (): Promise<{ today: string; pending: RecurringEntry[]; history: RecurringEntry[] }> =>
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

// ── Report (Follow-Up › Recurring Report) ──
export interface ReportCounts { updated: number; notUpdated: number; missing: number; pending: number }
export interface ReportTask {
  id: number;
  title: string;
  frequency: Frequency;
  parentTaskId: number | null;
  parentTitle: string | null;
  assigneeId: number;
  assigneeName: string | null;
  isActive: boolean;
  /** False for a parent shown only to hold its sub-tasks (no period of its own in the range). */
  inRange: boolean;
  entries: RecurringEntry[];
  counts: ReportCounts;
}
export interface RecurringReport {
  from: string;
  to: string;
  today: string;
  tasks: ReportTask[];
  people: { assigneeId: number; assigneeName: string | null; taskCount: number; counts: ReportCounts }[];
}
export const getRecurringReport = async (q: { from?: string; to?: string; assigneeId?: string; frequency?: string } = {}): Promise<RecurringReport> => {
  const qs = new URLSearchParams();
  if (q.from) qs.set("from", q.from);
  if (q.to) qs.set("to", q.to);
  if (q.assigneeId) qs.set("assigneeId", q.assigneeId);
  if (q.frequency) qs.set("frequency", q.frequency);
  return json(await fetchWithAuth(`${BASE}/report?${qs}`), "Couldn't load the report");
};
