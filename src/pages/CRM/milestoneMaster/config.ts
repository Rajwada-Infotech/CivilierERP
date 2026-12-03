import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";

export const MILESTONE_API = "/api/crm/milestone-master";

export type MilestoneStatusTab = "all" | "active" | "inactive" | "in_use" | "unused";

export interface RawMilestoneRecord {
  Id: number;
  Name: string;
  SortOrder?: number | null;
  IsActive?: boolean | number | null;
  PlanCount?: number | null;
  CreatedAt?: string | null;
  UpdatedAt?: string | null;
}

export interface MilestoneRow {
  id: number;
  name: string;
  sortOrder: number;
  isActive: boolean;
  planCount: number;
  inUse: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface MilestoneInspectorResponse {
  milestone: { Id: number; Name: string; SortOrder: number; IsActive: boolean | number };
  plans: Array<{ PlanId: number; PlanName: string; IsActive: boolean | number; SharePercent: number }>;
}

export function normalizeMilestones(raw: RawMilestoneRecord[]): MilestoneRow[] {
  return raw.map((m) => {
    const planCount = Number(m.PlanCount ?? 0) || 0;
    return {
      id: m.Id,
      name: m.Name ?? "",
      sortOrder: Number(m.SortOrder ?? 0) || 0,
      isActive: Boolean(m.IsActive),
      planCount,
      inUse: planCount > 0,
      createdAt: m.CreatedAt ?? null,
      updatedAt: m.UpdatedAt ?? null,
    };
  });
}

export async function fetchMilestones(): Promise<RawMilestoneRecord[]> {
  const res = await fetchWithAuth(MILESTONE_API);
  if (!res.ok) throw await failure(res, "Couldn't load the milestones.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function fetchMilestoneInspector(id: number): Promise<MilestoneInspectorResponse> {
  const res = await fetchWithAuth(`${MILESTONE_API}/${id}/inspector`);
  if (!res.ok) throw await failure(res, "Couldn't load milestone plan dependencies.");
  return res.json();
}

export async function createMilestone(payload: { Name: string; SortOrder: number; IsActive: boolean }) {
  const res = await fetchWithAuth(MILESTONE_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't create milestone.");
  return body;
}

export async function updateMilestone(id: number, payload: { Name: string; SortOrder: number; IsActive: boolean }) {
  const res = await fetchWithAuth(`${MILESTONE_API}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update milestone.");
  return body;
}

export async function toggleMilestoneStatus(id: number, isActive: boolean) {
  const res = await fetchWithAuth(`${MILESTONE_API}/${id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ IsActive: isActive }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update milestone status.");
  return body;
}

export async function bulkToggleMilestoneStatus(ids: number[], isActive: boolean) {
  const res = await fetchWithAuth(`${MILESTONE_API}/bulk-status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ Ids: ids, IsActive: isActive }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update milestone statuses.");
  return body;
}

export async function deleteMilestone(id: number) {
  const res = await fetchWithAuth(`${MILESTONE_API}/${id}`, { method: "DELETE" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't delete milestone.");
  return body;
}
