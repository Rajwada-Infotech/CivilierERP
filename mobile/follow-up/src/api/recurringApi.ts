// Follow-up recurring tasks: the assignee's side (backend/routes/followupRecurring.js). Each Daily / Weekly / Monthly
// task owes one update per period, posted with a live photo before the period ends; otherwise it is logged Missing.
import { fetchWithAuth } from "@/services/fetchWithAuth";

export type Frequency = "Daily" | "Weekly" | "Monthly";
export type EntryStatus = "Pending" | "Updated" | "Missing";

export interface RecurringEntry {
  id: number;
  taskId: number;
  title: string;
  frequency: Frequency;
  assigneeId: number;
  assigneeName: string | null;
  periodStart: string;
  periodEnd: string;
  periodLabel: string;
  status: EntryStatus;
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
