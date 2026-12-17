import { fetchWithAuth } from "@/lib/fetchWithAuth";

export interface HrSetting {
  key: string; group: string; label: string; help: string; unit: string; min: number; max: number; default: number;
  value: number; saved: boolean; updatedBy: string | null; updatedAt: string | null;
}
async function call<T>(init?: RequestInit): Promise<T> {
  const res = await fetchWithAuth("/api/hr-policy-settings", init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || "Couldn't load the settings.");
  return data as T;
}
export const getHrSettings = () => call<HrSetting[]>();
export const saveHrSettings = (values: Record<string, number>) =>
  call<HrSetting[]>({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values }) });
