import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/employee-attendance";

export type AttendanceStatus = "Working" | "On Break" | "Present" | "Incomplete";
export type AttendanceFlag = "MISSING_OUT" | "OPEN_BREAK";

export interface AttendanceBreak {
  breakId: number;
  no: number;
  start: string;
  end: string | null;
  seconds: number | null;
  open: boolean;
  hrEdited: boolean;
  /** Why the break was taken (Break / Meeting at other office / Other reason), its note, whether it comes off working time, the allowance and the time beyond it. */
  type?: string;
  note?: string | null;
  deduct?: boolean;
  allowedSeconds?: number | null;
  overSeconds?: number;
}

export interface AttendanceRecord {
  attendanceId: number;
  employeeId: number;
  employeeCode: string | null;
  employeeName: string | null;
  companyId: number | null;
  companyName: string | null;
  department: string | null;
  projectId: number | null;
  projectName: string | null;
  /** Indian calendar date of the In Time, YYYY-MM-DD. */
  attendanceDate: string;
  inTime: string;
  outTime: string | null;
  breakCount: number;
  breaks: AttendanceBreak[];
  /** Break time that comes off working time (a Meeting at other office counts as work and is in officialSeconds). */
  breakSeconds: number;
  officialSeconds?: number;
  /** Time beyond the allowed minutes, summed over the day's breaks. */
  extraSeconds?: number;
  /** Out − In; null until Out Time is recorded. */
  totalSeconds: number | null;
  /** Total − breaks; null until Out Time is recorded. */
  netSeconds: number | null;
  status: AttendanceStatus;
  flags: AttendanceFlag[];
  hrEdited: boolean;
  /** Device location and live photo captured at an Employee Portal punch (null for other punches). */
  inLocation?: { lat: number; lng: number; accuracyM: number | null } | null;
  outLocation?: { lat: number; lng: number; accuracyM: number | null } | null;
  /** Location switched off, or a trip outside with no reason, on this day — highlighted for HR. */
  movementAlerts?: number;
  /** Work Location matched at the punch (or set by HR), with the distance from its point in metres. */
  inWorkLocation?: { id: number; name: string | null; distanceM: number | null } | null;
  outWorkLocation?: { id: number; name: string | null; distanceM: number | null } | null;
  hasInPhoto?: boolean;
  hasOutPhoto?: boolean;
  live: { sessionSeconds: number; breakSeconds: number; netSeconds: number } | null;
}

/** One on-duty trip: left the own work locations (Outside) or was at another office (Visit). */
/** One GPS point the app sent, as the server judged it (audit). */
export interface LocationPointAudit {
  pointId: number; lat: number; lng: number; accuracyM: number | null; at: string; locationName: string | null; distanceM: number | null; radiusM: number | null;
  result: "Inside" | "Outside" | "Uncertain" | "Office" | "LowAccuracy" | "Jump" | "Ignored"; note: string | null; movementId: number | null;
}
export interface AttendanceMovement {
  movementId: number;
  kind: "Outside" | "Visit" | "LocationOff";
  locationId: number | null;
  locationName: string | null;
  start: string;
  end: string | null;
  seconds: number | null;
  hasVisit: boolean;
  /** Why the trip was confirmed (readings, distances, accuracy). */
  confirmNote?: string | null;
  /** A very short trip treated as GPS drift — not asked, not an alert. */
  autoDismissed?: boolean;
  dismissNote?: string | null;
  reason: string | null;
  skipped?: boolean;
  alert?: boolean;
}

export type MyState = "NOT_STARTED" | "WORKING" | "ON_BREAK" | "COMPLETED";

export interface MyAttendance {
  employee: { id: number; code: string; name: string; companyName: string | null; department: string | null; designation: string | null };
  serverNow: string;
  today: string;
  state: MyState;
  allowed: { in: boolean; out: boolean; breakStart: boolean; breakStop: boolean };
  current: AttendanceRecord | null;
  history: AttendanceRecord[];
}

export interface AuditEntry {
  AuditId: number;
  Action: string;
  Detail: string | null;
  Reason: string | null;
  ChangedBy: string;
  ChangedAt: string;
}

export interface HrFilterOptions {
  companies: { id: number; label: string }[];
  departments: string[];
  projects: { id: number; label: string }[];
  employees: { id: number; label: string; code: string }[];
}

export interface HrFilters {
  from?: string;
  to?: string;
  employeeId?: number;
  companyId?: number;
  department?: string;
  projectId?: number;
  status?: string;
}

export interface EmployeeSummary {
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  companyName: string | null;
  department: string | null;
  days: number;
  completeDays: number;
  incompleteDays: number;
  breakCount: number;
  breakSeconds: number;
  officialSeconds?: number;
  extraSeconds?: number;
  totalSeconds: number;
  netSeconds: number;
}

export interface AttendanceSummary {
  employees: EmployeeSummary[];
  totals: { employees: number; days: number; completeDays: number; incompleteDays: number; breakCount: number; breakSeconds: number; officialSeconds?: number; extraSeconds?: number; totalSeconds: number; netSeconds: number };
}

export interface NotMarkedEmployee {
  EmployeeId: number;
  EmployeeCode: string;
  EmployeeName: string;
  CompanyName: string | null;
  Department: string | null;
}

async function parse<T>(res: Response, fallback: string): Promise<T> {
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || fallback);
  }
  return res.json();
}

const post = (path: string, body?: unknown, method = "POST") =>
  fetchWithAuth(`${BASE}${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

const qs = (f: HrFilters & { date?: string }) => {
  const p = new URLSearchParams();
  Object.entries(f).forEach(([k, v]) => { if (v !== undefined && v !== "" && v !== null) p.set(k, String(v)); });
  return p.toString();
};

// ── Employee self-service ──
export const getMyAttendance = async () => parse<MyAttendance>(await fetchWithAuth(`${BASE}/me`), "Couldn't load your attendance.");
export const clockIn = async (projectId?: number) => parse<MyAttendance>(await post("/me/in", { projectId }), "Could not record In Time");
export const clockOut = async () => parse<MyAttendance>(await post("/me/out"), "Could not record Out Time");
export const startBreak = async () => parse<MyAttendance>(await post("/me/break-start"), "Could not start the break");
export const stopBreak = async () => parse<MyAttendance>(await post("/me/break-stop"), "Could not stop the break");

// ── HR ──
export const getHrFilterOptions = async () => parse<HrFilterOptions>(await fetchWithAuth(`${BASE}/hr/filters`), "Couldn't load the filters.");
export const getHrRecords = async (f: HrFilters) => parse<AttendanceRecord[]>(await fetchWithAuth(`${BASE}/hr/records?${qs(f)}`), "Couldn't load the attendance.");
export const getHrSummary = async (f: HrFilters) => parse<AttendanceSummary>(await fetchWithAuth(`${BASE}/hr/summary?${qs(f)}`), "Couldn't load the summary.");
export const getNotMarked = async (f: HrFilters & { date: string }) => parse<NotMarkedEmployee[]>(await fetchWithAuth(`${BASE}/hr/not-marked?${qs(f)}`), "Couldn't load the employees.");
export const getHrRecord = async (id: number) =>
  parse<{ record: AttendanceRecord; audit: AuditEntry[]; movements?: AttendanceMovement[]; points?: LocationPointAudit[] }>(await fetchWithAuth(`${BASE}/hr/records/${id}`), "Couldn't load the record.");

export const getHrPunchPhoto = async (id: number, which: "in" | "out") =>
  parse<{ photo: string | null }>(await fetchWithAuth(`${BASE}/hr/records/${id}/photo/${which}`), "Couldn't load the photo.");

type Corrected = { record: AttendanceRecord; audit: AuditEntry[] };
export const hrUpdateRecord = async (id: number, body: { inTime?: string; outTime?: string | null; inLocationId?: number | null; outLocationId?: number | null; reason: string }) =>
  parse<Corrected>(await post(`/hr/records/${id}`, body, "PUT"), "Could not save the correction");
export const hrAddBreak = async (id: number, body: { start: string; end?: string | null; reason: string }) =>
  parse<Corrected>(await post(`/hr/records/${id}/breaks`, body), "Could not add the break");
export const hrUpdateBreak = async (breakId: number, body: { start?: string; end?: string | null; reason: string }) =>
  parse<Corrected>(await post(`/hr/breaks/${breakId}`, body, "PUT"), "Could not save the break");
export const hrDeleteRecord = async (id: number, reason: string) =>
  parse<{ message: string }>(await post(`/hr/records/${id}`, { reason }, "DELETE"), "Could not delete the record");
export const hrDeleteBreak = async (breakId: number, reason: string) =>
  parse<Corrected>(await post(`/hr/breaks/${breakId}`, { reason }, "DELETE"), "Could not delete the break");
