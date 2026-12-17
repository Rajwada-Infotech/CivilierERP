import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/attendance-record";

export type AttendanceStatus = "Present" | "Absent" | "Half Day" | "On Leave" | "Holiday" | "Week Off" | "Incomplete";

export interface AttendanceRow {
  AttendanceId: number;
  EmployeeId: number;
  EmployeeCode: string;
  EmployeeName: string;
  CompanyName?: string | null;
  AttendanceDate: string;
  Status: AttendanceStatus;
  CheckIn: string | null;
  CheckOut: string | null;
  Remarks: string | null;
  IsActive: boolean;
  Source?: "Punch" | "Manual" | null;
  CreatedAt: string;
  UpdatedAt: string | null;
}

export interface PunchLocation { lat: number; lng: number; accuracyM: number | null }
export interface PunchEvidence {
  inTime: string | null; outTime: string | null;
  inLocation: PunchLocation | null; outLocation: PunchLocation | null;
  inPhoto: string | null; outPhoto: string | null;
  inFaceScore?: number | null; outFaceScore?: number | null; needsReview?: boolean; reviewReason?: string | null;
  checks?: { Purpose: string; Result: string; Stage: string | null; Score: number | null; Reason: string | null; DistanceM: number | null; LocationName: string | null; CreatedAt: string }[];
  breaks: { type: string; note: string | null; start: string; end: string | null; seconds: number | null; deduct: boolean; allowedSeconds: number | null; overSeconds: number }[];
  breakSeconds: number; officialSeconds: number; extraSeconds: number; totalSeconds: number | null; netSeconds: number | null;
}
/** The punch (times, device location, live photo) behind one Attendance Record, or null for a day entered by hand. */
export const getAttendancePunch = async (id: number): Promise<PunchEvidence | null> => {
  const res = await fetchWithAuth(`${BASE}/${id}/punch`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string })?.error || "Couldn't load the punch details.");
  return (data as { punch: PunchEvidence | null }).punch;
};

export interface AttendancePayload {
  EmployeeId: number;
  AttendanceDate: string;
  Status: AttendanceStatus;
  CheckIn?: string | null;
  CheckOut?: string | null;
  Remarks?: string | null;
  IsActive?: boolean;
}

async function handle<T = unknown>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data as T;
}

export const getAttendanceRecords = async (): Promise<AttendanceRow[]> => {
  const res = await fetchWithAuth(BASE);
  return handle(res);
};

export const addAttendanceRecord = async (payload: AttendancePayload) => {
  const res = await fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handle<{ message: string }>(res);
};

export const updateAttendanceRecord = async (id: number, payload: AttendancePayload) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handle<{ message: string }>(res);
};

export const deleteAttendanceRecord = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" });
  return handle<{ message: string }>(res);
};

// ── Punch-out requests (missed Out) ──
export interface HrPunchOutRequest {
  requestId: number; attendanceId: number; employeeId: number; employeeName: string | null; employeeCode: string | null; companyName: string | null;
  date: string; inTime: string | null; requestedOutTime: string; requestedOut: string; reason: string; status: "Pending" | "Approved" | "Rejected";
  requestedAt: string; decidedAt: string | null; decidedByName: string | null; decisionNote: string | null;
}
export const getPunchOutRequests = async (status = "Pending"): Promise<{ enabled: boolean; requests: HrPunchOutRequest[] }> => {
  const res = await fetchWithAuth(`${BASE}/punch-out-requests?status=${encodeURIComponent(status)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string })?.error || "Couldn't load punch-out requests.");
  return data as { enabled: boolean; requests: HrPunchOutRequest[] };
};
export const decidePunchOutRequest = async (id: number, approve: boolean, note: string) => {
  const res = await fetchWithAuth(`${BASE}/punch-out-requests/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approve, note }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string })?.error || "Couldn't save the decision.");
  return data;
};

// ── Attendance correction and comp-off requests (migration 771) ──
export interface HrCorrectionRequest {
  requestId: number; employeeId: number; employeeName: string | null; employeeCode: string | null; companyName: string | null;
  date: string; kind: "MissedDay" | "WrongTime"; attendanceId: number | null; currentIn: string | null; currentOut: string | null;
  requestedIn: string; requestedOut: string | null; reason: string; status: "Pending" | "Approved" | "Rejected";
  requestedAt: string; decidedAt: string | null; decidedByName: string | null; decisionNote: string | null;
}
export interface HrCompOffRequest {
  requestId: number; employeeId: number; employeeName: string | null; employeeCode: string | null; companyName: string | null;
  workDate: string; days: number; reason: string; status: "Pending" | "Approved" | "Rejected"; inTime: string | null; outTime: string | null; hours: number | null;
  requestedAt: string; decidedAt: string | null; decidedByName: string | null; decisionNote: string | null;
}
async function reqJson<T>(url: string, init?: RequestInit, fallback = "Request failed."): Promise<T> {
  const res = await fetchWithAuth(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string })?.error || fallback);
  return data as T;
}
const patch = (body: unknown): RequestInit => ({ method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const getCorrectionRequests = (status = "Pending") =>
  reqJson<{ enabled: boolean; requests: HrCorrectionRequest[] }>(`${BASE}/correction-requests?status=${encodeURIComponent(status)}`, undefined, "Couldn't load correction requests.");
export const decideCorrectionRequest = (id: number, approve: boolean, note: string) =>
  reqJson(`${BASE}/correction-requests/${id}`, patch({ approve, note }), "Couldn't save the decision.");
export const getCompOffRequests = (status = "Pending") =>
  reqJson<{ enabled: boolean; requests: HrCompOffRequest[] }>(`${BASE}/comp-off-requests?status=${encodeURIComponent(status)}`, undefined, "Couldn't load comp-off requests.");
export const decideCompOffRequest = (id: number, approve: boolean, note: string, days?: number) =>
  reqJson(`${BASE}/comp-off-requests/${id}`, patch({ approve, note, days }), "Couldn't save the decision.");
