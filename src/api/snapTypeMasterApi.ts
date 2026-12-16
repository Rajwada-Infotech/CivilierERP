import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/snap-type-master";

export interface SnapTypeRow {
  SnapType: string;
  CountsAsWork: boolean;
  AllowedMinutes: number | null;
  RequiresNote: boolean;
  IsActive: boolean;
  SortOrder: number;
  TimesUsed: number;
}
export type SnapTypePayload = Omit<SnapTypeRow, "TimesUsed" | "SortOrder"> & { SortOrder?: number | null };

async function handle<T>(res: Response, fallback: string): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || fallback);
  return data as T;
}
const json = (method: string, body?: unknown) => ({ method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

export const getSnapTypes = async () => handle<SnapTypeRow[]>(await fetchWithAuth(BASE), "Couldn't load the snap types.");
export const addSnapType = async (b: SnapTypePayload) => handle<{ message: string }>(await fetchWithAuth(BASE, json("POST", b)), "Couldn't add the snap type.");
export const updateSnapType = async (name: string, b: SnapTypePayload) =>
  handle<{ message: string }>(await fetchWithAuth(`${BASE}/${encodeURIComponent(name)}`, json("PUT", b)), "Couldn't save the snap type.");
export const deleteSnapType = async (name: string) => handle<{ message: string }>(await fetchWithAuth(`${BASE}/${encodeURIComponent(name)}`, json("DELETE")), "Couldn't delete the snap type.");

// Tracking gap / trip reasons: Work = added to working time, Snap = taken off it.
export interface GapReasonRow { ReasonId: number; Reason: string; Category: "Work" | "Snap"; IsActive: boolean; SortOrder: number }
export type GapReasonPayload = Omit<GapReasonRow, "ReasonId" | "SortOrder"> & { SortOrder?: number | null };
export const getGapReasons = async () => handle<GapReasonRow[]>(await fetchWithAuth(`${BASE}/reasons`), "Couldn't load the reasons.");
export const addGapReason = async (b: GapReasonPayload) => handle<{ message: string }>(await fetchWithAuth(`${BASE}/reasons`, json("POST", b)), "Couldn't add the reason.");
export const updateGapReason = async (id: number, b: GapReasonPayload) => handle<{ message: string }>(await fetchWithAuth(`${BASE}/reasons/${id}`, json("PUT", b)), "Couldn't save the reason.");
export const deleteGapReason = async (id: number) => handle<{ message: string }>(await fetchWithAuth(`${BASE}/reasons/${id}`, json("DELETE")), "Couldn't delete the reason.");
