import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/leave-record";

export type LeaveType = "Casual" | "Sick" | "Earned" | "Unpaid" | "Comp Off";
export type LeaveStatus = "Pending" | "Approved" | "Rejected";

export interface LeaveRow {
  LeaveId: number;
  EmployeeId: number;
  EmployeeCode: string;
  EmployeeName: string;
  LeaveType: LeaveType;
  FromDate: string;
  ToDate: string;
  TotalDays: number;
  IsHalfDay?: boolean;
  // How the leave rules charge this application (approved / pending days only).
  ChargedDays?: number;
  PaidDays?: number;
  UnpaidDays?: number;
  SandwichDays?: number;
  SandwichDates?: string[];
  OverLimitDays?: number;
  OverLimitDates?: string[];
  MonthlyLimit?: number;
  Reason: string | null;
  Status: LeaveStatus;
  HrRemarks?: string | null;
  IsActive: boolean;
  CreatedAt: string;
  UpdatedAt: string | null;
}

export interface LeavePayload {
  EmployeeId: number;
  LeaveType: LeaveType;
  FromDate: string;
  ToDate: string;
  IsHalfDay?: boolean;
  Reason?: string | null;
  Status?: LeaveStatus;
  HrRemarks?: string | null;
  IsActive?: boolean;
}

async function handle<T = unknown>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data as T;
}

/** One page of leave applications (server-side search / sort / Active-Inactive). */
export interface LeavePage { rows: LeaveRow[]; total: number; page: number; pageSize: number; counts: { active: number; inactive: number; all: number } }
export const getLeavePage = async (p: { page: number; search: string; status: string; sortKey: string | null; sortDir: string }): Promise<LeavePage> => {
  const q = new URLSearchParams({ page: String(p.page), pageSize: "20", status: p.status, ...(p.search ? { q: p.search } : {}), ...(p.sortKey ? { sort: p.sortKey, dir: p.sortDir } : {}) });
  return handle(await fetchWithAuth(`${BASE}?${q.toString()}`));
};
export const getLeaveRecords = async (): Promise<LeaveRow[]> => {
  const res = await fetchWithAuth(BASE);
  return handle(res);
};

export const addLeaveRecord = async (payload: LeavePayload) => {
  const res = await fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handle<{ message: string }>(res);
};

export const updateLeaveRecord = async (id: number, payload: LeavePayload) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handle<{ message: string }>(res);
};

export const deleteLeaveRecord = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" });
  return handle<{ message: string }>(res);
};

export interface LeaveSettings { monthlyLimitDays: number; serviceMonthsBefore: number }
export const getLeaveSettings = async (): Promise<LeaveSettings> => handle<LeaveSettings>(await fetchWithAuth(`${BASE}/settings`));
export const saveLeaveSettings = async (body: LeaveSettings): Promise<LeaveSettings> =>
  handle<LeaveSettings>(await fetchWithAuth(`${BASE}/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
