import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/employee-requests";

export interface ProfileChange { field: string; label: string; old: string | null; new: string }
export interface HrProfileRequest {
  requestId: number; employeeId: number; employeeName: string | null; employeeCode: string | null; changes: ProfileChange[]; reason: string | null;
  hasProof: boolean; status: string; requestedAt: string; decidedAt: string | null; decidedByName: string | null; decisionNote: string | null;
}
export interface HrClaim {
  claimId: number; claimNo: string; employeeId: number; employeeName: string | null; employeeCode: string | null; companyName: string | null;
  expenseDate: string; category: string; amount: number; description: string; hasReceipt: boolean; status: string; approvedAmount: number | null;
  requestedAt: string; decidedAt: string | null; decidedByName: string | null; decisionNote: string | null; paidAt: string | null; paidByName: string | null; paidRef: string | null;
}
export interface HrResignation {
  resignationId: number; employeeId: number; employeeName: string | null; employeeCode: string | null; companyName: string | null; department: string | null;
  designation: string | null; joiningDate: string | null; reason: string; requestedLastDay: string; status: string; submittedAt: string;
  acceptedLastDay: string | null; decidedAt: string | null; decidedByName: string | null; decisionNote: string | null;
}
export interface HrRequests { enabled: boolean; profile: HrProfileRequest[]; claims: HrClaim[]; resignations: HrResignation[] }

async function call<T>(url: string, init?: RequestInit, fallback = "Request failed."): Promise<T> {
  const res = await fetchWithAuth(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string })?.error || fallback);
  return data as T;
}
const patch = (body: unknown): RequestInit => ({ method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** One page of one tab's list (`kind`); `totals` has every tab's count. */
export const getEmployeeRequests = (status = "Pending", kind = "profile", page = 1, pageSize = 20) =>
  call<HrRequests & { totals: Record<"profile" | "claims" | "resignations", number>; total: number; page: number; pageSize: number }>(
    `${BASE}?status=${encodeURIComponent(status)}&kind=${kind}&page=${page}&pageSize=${pageSize}`, undefined, "Couldn't load the requests.");
export const getRequestImage = (kind: "receipt" | "proof", id: number) => call<{ image: string }>(`${BASE}/image/${kind}/${id}`, undefined, "Couldn't load the photo.");
export const decideProfileRequest = (id: number, approve: boolean, note: string) => call(`${BASE}/profile/${id}`, patch({ approve, note }), "Couldn't save the decision.");
export const decideClaim = (id: number, action: "approve" | "reject" | "paid", body: { note?: string; amount?: number; ref?: string }) =>
  call(`${BASE}/claims/${id}`, patch({ action, ...body }), "Couldn't save the decision.");
export const decideResignation = (id: number, accept: boolean, body: { note?: string; lastDay?: string }) =>
  call(`${BASE}/resignations/${id}`, patch({ accept, ...body }), "Couldn't save the decision.");
