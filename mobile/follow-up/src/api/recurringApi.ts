// Follow-up recurring tasks: the assignee's side (backend/routes/followupRecurring.js). Each Daily / Weekly / Monthly
// task owes one update per period, posted with a live photo before the period ends, or a "Not updated" report with the
// reason (the update can still follow while the period is open); otherwise it is logged Missing.
import { fetchWithAuth } from "@/services/fetchWithAuth";

export type Frequency = "Daily" | "Weekly" | "Monthly";
export type EntryStatus = "Pending" | "Updated" | "NotUpdated" | "Missing";

export interface RecurringEntry {
  id: number;
  taskId: number;
  title: string;
  /** The task's parent, when it is a sub-task. */
  parentTitle?: string | null;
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

export interface MyUpdates {
  today: string;
  pending: RecurringEntry[];
  history: RecurringEntry[];
}

const BASE = "/api/followup-recurring";

async function read<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data as { error?: string } | null)?.error || `HTTP ${res.status}`);
  return data as T;
}

export const getMyUpdates = async () => read<MyUpdates>(await fetchWithAuth(`${BASE}/my`));

export const getEntry = async (id: number) => read<RecurringEntry & { today: string }>(await fetchWithAuth(`${BASE}/entries/${id}`));

export const getEntryPhoto = async (id: number) =>
  (await read<{ photo: string | null }>(await fetchWithAuth(`${BASE}/entries/${id}/photo`))).photo;

/** photo: a data:image/jpeg;base64 URI taken with the camera just now. */
export const submitUpdate = async (id: number, text: string, photo: string) =>
  read<{ ok: boolean }>(
    await fetchWithAuth(`${BASE}/entries/${id}/update`, { method: "POST", body: JSON.stringify({ text, photo }) }),
  );

/** Reports the period not done, with the reason (no photo). */
export const reportNotUpdated = async (id: number, reason: string) =>
  read<{ ok: boolean }>(
    await fetchWithAuth(`${BASE}/entries/${id}/update`, { method: "POST", body: JSON.stringify({ text: reason, notUpdated: true }) }),
  );
