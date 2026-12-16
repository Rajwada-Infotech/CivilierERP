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
