import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/employee-attendance";

export type AttendanceStatus = "Working" | "On Break" | "Present" | "Incomplete";
export type AttendanceFlag = "MISSING_OUT" | "OPEN_BREAK";

export interface AttendanceBreak {
  breakId: number;
  /** Added from movement (outside office / location off), not a break the employee took; breakId is negative. */
  fromMovement?: boolean;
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
  /** Tracking interruptions HR hasn't reviewed: neither break nor paid work. */
  unverifiedSeconds?: number;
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
  /** Not punched out: the server closed the day at 11:59 PM with the last time GPS saw the employee at work. */
  autoOut?: AutoPunchOut | null;
  live: { sessionSeconds: number; breakSeconds: number; netSeconds: number } | null;
  shift?: { id: number | null; in: string; out: string; graceMinutes: number } | null;
  lateMinutes?: number | null;
  earlyOutMinutes?: number | null;
  beyondShiftMinutes?: number | null;
}

export interface AutoPunchOut {
  /** When the server punched the day out. */
  at: string;
  /** How the Out time was chosen (left the office at …, last reading at …). */
  note: string | null;
  /** The employee's reason, asked before their next Punch In (null until given). */
  reason: string | null;
  reasonAt: string | null;
}

/** One on-duty trip: left the own work locations (Outside) or was at another office (Visit). */
/** One GPS point the app sent, as the server judged it (audit). */
export interface LocationPointAudit {
  pointId: number; lat: number; lng: number; accuracyM: number | null; at: string; locationName: string | null; distanceM: number | null; radiusM: number | null;
  result: "Inside" | "Outside" | "Uncertain" | "Office" | "LowAccuracy" | "Jump" | "Ignored"; note: string | null; movementId: number | null;
}
export interface AttendanceMovement {
  movementId: number;
  kind: "Outside" | "Visit" | "LocationOff" | "TrackingLost" | "Travel"; legLabel?: string | null; timeUnknown?: boolean; /** Travel shown from the last time the employee was seen, no reading on the way. */ leftAfter?: boolean; fromPlace?: string | null; toPlace?: string | null;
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
  /** Location disabled / tracking stopped: not a confirmed break — HR reviews it (migration 758). */
  interruption?: boolean;
  cause?: string | null;
  review?: { decision: "Work" | "Break"; reason: string | null; by: string | null; at: string | null } | null;
  lastBefore?: { lat: number; lng: number; at: string; place: string | null } | null;
  firstAfter?: { lat: number; lng: number; at: string; place: string | null } | null;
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
  holidayDays?: number;
  weekOffDays?: number;
  leaveDays?: number;
  absentDays?: number;
  /** Days the server punched out because the employee didn't. */
  autoOutDays?: number;
  lateDays?: number;
  lateMinutes?: number;
  earlyOutDays?: number;
  earlyOutMinutes?: number;
  beyondShiftMinutes?: number;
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
export const clockIn = async (projectId?: number) => parse<MyAttendance>(await post("/me/in", { projectId }), "Couldn't record In Time");
export const clockOut = async () => parse<MyAttendance>(await post("/me/out"), "Couldn't record Out Time");
export const startBreak = async () => parse<MyAttendance>(await post("/me/break-start"), "Couldn't start the break");
export const stopBreak = async () => parse<MyAttendance>(await post("/me/break-stop"), "Couldn't stop the break");

// ── HR ──
export const getHrFilterOptions = async () => parse<HrFilterOptions>(await fetchWithAuth(`${BASE}/hr/filters`), "Couldn't load the filters.");
export const getHrRecords = async (f: HrFilters) => parse<AttendanceRecord[]>(await fetchWithAuth(`${BASE}/hr/records?${qs(f)}`), "Couldn't load the attendance.");
export interface PageQ { page: number; pageSize: number; q?: string; sort?: string | null; dir?: "asc" | "desc" }
const pq = (p: PageQ) => `&page=${p.page}&pageSize=${p.pageSize}${p.q ? `&q=${encodeURIComponent(p.q)}` : ""}${p.sort ? `&sort=${p.sort}&dir=${p.dir ?? "asc"}` : ""}`;
/** One page of attendance days (server-side), with the day flags counted over the whole range. */
export const getHrRecordsPage = async (f: HrFilters, p: PageQ) =>
  parse<{ rows: AttendanceRecord[]; total: number; page: number; pageSize: number; counts: { flagged: number; autoOut: number; movementAlerts: number } }>(
    await fetchWithAuth(`${BASE}/hr/records?${qs(f)}${pq(p)}`), "Couldn't load the attendance.");
/** The employee summary with one page of employees (server-side); totals cover the whole range. */
export const getHrSummaryPage = async (f: HrFilters, p: PageQ) =>
  parse<AttendanceSummary & { total: number; page: number; pageSize: number }>(await fetchWithAuth(`${BASE}/hr/summary?${qs(f)}${pq(p)}`), "Couldn't load the summary.");
export const getHrSummary = async (f: HrFilters) => parse<AttendanceSummary>(await fetchWithAuth(`${BASE}/hr/summary?${qs(f)}`), "Couldn't load the summary.");
export const getNotMarked = async (f: HrFilters & { date: string }) => parse<NotMarkedEmployee[]>(await fetchWithAuth(`${BASE}/hr/not-marked?${qs(f)}`), "Couldn't load the employees.");
export type DayState = "Present" | "Absent" | "Leave" | "Week off" | "Holiday";
export interface DayRollRow {
  employeeId: number; employeeCode: string | null; employeeName: string; companyName: string | null; department: string | null;
  state: DayState; note: string | null; attendanceId: number | null; inTime: string | null; outTime: string | null;
}
/** Every active employee on one day, once: the dashboard's figures and the Present / Absent list. */
export const getDayRoll = async (f: { date: string; companyId?: number; department?: string }) =>
  parse<{ date: string; total: number; counts: Record<DayState, number>; rows: DayRollRow[] }>(await fetchWithAuth(`${BASE}/hr/day-roll?${qs(f)}`), "Couldn't load who is present.");
export const getHrRecord = async (id: number) =>
  parse<{ record: AttendanceRecord; audit: AuditEntry[]; movements?: AttendanceMovement[]; points?: LocationPointAudit[] }>(await fetchWithAuth(`${BASE}/hr/records/${id}`), "Couldn't load the record.");

export const getHrDayRecordId = async (employeeId: number, date: string) =>
  parse<{ id: number | null }>(await fetchWithAuth(`${BASE}/hr/day-record/${encodeURIComponent(employeeId)}/${encodeURIComponent(date)}`), "Couldn't find the punch record.");

export const getHrPunchPhoto = async (id: number, which: "in" | "out") =>
  parse<{ photo: string | null }>(await fetchWithAuth(`${BASE}/hr/records/${id}/photo/${which}`), "Couldn't load the photo.");

type Corrected = { record: AttendanceRecord; audit: AuditEntry[] };
export const hrCreateRecord = async (body: { employeeId: number; inTime: string; outTime?: string | null; inLocationId?: number | null; outLocationId?: number | null; reason: string }) =>
  parse<Corrected>(await post(`/hr/records`, body), "Couldn't add the attendance");
export const hrReviewInterruption = async (movementId: number, body: { decision: "Work" | "Break"; reason: string }) =>
  parse<Corrected>(await post(`/hr/movements/${movementId}/review`, body, "PUT"), "Couldn't save the review");
export const hrUpdateRecord = async (id: number, body: { inTime?: string; outTime?: string | null; inLocationId?: number | null; outLocationId?: number | null; reason: string }) =>
  parse<Corrected>(await post(`/hr/records/${id}`, body, "PUT"), "Couldn't save the correction");
export const hrAddBreak = async (id: number, body: { start: string; end?: string | null; reason: string }) =>
  parse<Corrected>(await post(`/hr/records/${id}/breaks`, body), "Couldn't add the break");
export const hrUpdateBreak = async (breakId: number, body: { start?: string; end?: string | null; reason: string }) =>
  parse<Corrected>(await post(`/hr/breaks/${breakId}`, body, "PUT"), "Couldn't save the break");
export const hrDeleteRecord = async (id: number, reason: string) =>
  parse<{ message: string }>(await post(`/hr/records/${id}`, { reason }, "DELETE"), "Couldn't delete the record");
export const hrDeleteBreak = async (breakId: number, reason: string) =>
  parse<Corrected>(await post(`/hr/breaks/${breakId}`, { reason }, "DELETE"), "Couldn't delete the break");

// ─── Attendance calendar (My Attendance page) ───────────────────────────────
export type CalendarStatus = "Present" | "Half Day" | "Incomplete" | "Leave" | "Absent" | "Holiday" | "Week Off" | null;
export interface CalendarDay { date: string; status: CalendarStatus; note: string | null; leave?: { type: string; halfDay: boolean; sandwich: boolean; unpaid: number; overLimit: boolean } | null; inTime: string | null; outTime: string | null; hours: number | null; attendanceId?: number | null }
export interface AttendanceCalendar {
  employee: { id: number; name: string; code: string; company: string | null; joiningDate: string | null; weekOffDays: number[]; flexibleWeekOff?: boolean; weekOffSet: boolean };
  from: string; to: string; days: CalendarDay[];
  summary: { overLimit?: number; unpaidLeave?: number; present: number; halfDay: number; leave: number; absent: number; incomplete?: number; holiday: number; weekOff: number };
}
export interface CalendarOptions { companies: { id: number; label: string }[]; employees: { id: number; label: string; code: string; companyId: number | null; department: string | null; designation: string | null }[] }
export const getCalendarOptions = async () => parse<CalendarOptions>(await fetchWithAuth(`${BASE}/calendar/options`), "Couldn't load the employees.");
export const getAttendanceCalendar = async (employeeId: number, from: string, to: string) =>
  parse<AttendanceCalendar>(await fetchWithAuth(`${BASE}/calendar/${employeeId}?from=${from}&to=${to}`), "Couldn't load the attendance.");

// ── HR: manual week off (migration 773) and bulk attendance ──
export interface WeekOffOverride { employeeId: number; employeeCode: string; employeeName: string; date: string; kind: "Off" | "Working"; reason: string | null; setBy: string | null; setAt: string }
export interface BulkPlan {
  inTime: string; outTime: string; from: string; to: string; total: number;
  plan: { employeeId: number; employeeCode: string; employeeName: string; add: string[]; skip: { date: string; why: string }[] }[];
}
const jsonPost = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const getWeekOffOverrides = async (q: { from?: string; to?: string } = {}) =>
  parse<{ enabled: boolean; rows: WeekOffOverride[] }>(await fetchWithAuth(`${BASE}/hr/week-off?${new URLSearchParams(q as Record<string, string>).toString()}`), "Couldn't load week offs.");
export const setWeekOffOverride = async (b: { employeeIds: number[]; dates?: string[]; from?: string; to?: string; weekdays?: number[]; kind: "Off" | "Working" | "CompOff"; reason: string }) =>
  parse<{ set: number; skipped: { employeeName: string | null; date: string; why: string }[] }>(await fetchWithAuth(`${BASE}/hr/week-off`, jsonPost(b)), "Couldn't save the week off.");
export const removeWeekOffOverride = async (employeeId: number, date: string) =>
  parse<{ ok: boolean }>(await fetchWithAuth(`${BASE}/hr/week-off/${employeeId}/${date}`, { method: "DELETE" }), "Couldn't remove it.");
export const previewBulkAttendance = async (b: { employeeIds: number[]; from: string; to: string; inTime: string; outTime: string }) =>
  parse<BulkPlan>(await fetchWithAuth(`${BASE}/hr/bulk/preview`, jsonPost(b)), "Couldn't prepare the preview.");
export const applyBulkAttendance = async (b: { employeeIds: number[]; from: string; to: string; inTime: string; outTime: string; reason: string }) =>
  parse<{ added: number; failed: { employeeName: string; date: string; why: string }[] }>(await fetchWithAuth(`${BASE}/hr/bulk/apply`, jsonPost(b)), "Couldn't add the attendance.");

export interface EmployeeOffDay { date: string; status: "Week off" | "Holiday" | "Leave" | "Absent"; note: string | null; setByHr?: boolean }
export const getEmployeeOffDays = async (employeeId: number, from: string, to: string) =>
  parse<{ days: EmployeeOffDay[] }>(await fetchWithAuth(`${BASE}/hr/employee-days/${encodeURIComponent(String(employeeId))}?from=${from}&to=${to}`), "Couldn't load the days.");

// ── Phone health (migration 777): tracking gaps and phone settings per employee ──
export interface PhoneHealthRow {
  employeeId: number; code: string; name: string; department: string | null; gaps: number; minutes: number; lastAt: string | null;
  status: { platform: string | null; manufacturer: string | null; model: string | null; appVersion: string | null; batteryOptimized: boolean | null;
    backgroundLocation: boolean | null; preciseLocation: boolean | null; notifications: boolean | null; locationServices: boolean | null; updatedAt: string | null } | null;
  problems: string[];
}
export const getPhoneHealth = async (days = 30, page = 1, pageSize = 20) =>
  parse<{ enabled: boolean; days: number; rows: PhoneHealthRow[]; total: number; page: number; pageSize: number; summary: { bad: number } }>(
    await fetchWithAuth(`${BASE}/hr/phone-health?days=${days}&page=${page}&pageSize=${pageSize}`), "Couldn't load phone health.");

// ── Punch attempts: every try to punch, accepted or refused ──
export interface PunchAttempt {
  id: number; employeeId: number; name: string; employeeCode: string | null; kind: "in" | "out"; accepted: boolean; code: string | null; reason: string | null;
  locationId: number | null; office: string | null; distanceM: number | null; accuracyM: number | null; lat: number | null; lng: number | null; officeLat: number | null; officeLng: number | null; radiusM: number | null;
  locationAt: string | null; readings: number | null; platform: string | null; appVersion: string | null; at: string; day: string;
  reviewedAt: string | null; reviewedBy: string | null; reviewNote: string | null; attendanceId: number | null; dayIn: string | null; dayOut: string | null;
}
export const getPunchAttempts = async (params: Record<string, string>) =>
  parse<{ enabled: boolean; rows: PunchAttempt[]; total: number; refused: number; page: number; pageSize: number }>(await fetchWithAuth(`${BASE}/hr/punch-attempts?${new URLSearchParams(params)}`), "Couldn't load the punch attempts.");
export const reviewPunchAttempt = async (id: number, note: string) =>
  parse<{ message: string }>(await fetchWithAuth(`${BASE}/hr/punch-attempts/${id}/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note }) }), "Couldn't save the review.");

/** One employee-day without a punch. marked = the status HR gave the day; needsAction = nothing explains it yet. */
export interface NoPunchRow {
  date: string; employeeId: number; employeeCode: string | null; employeeName: string; companyName: string | null; department: string | null;
  state: DayState; note: string | null; marked: string | null; needsAction: boolean;
}
export const getNoPunchDays = async (f: HrFilters) => parse<NoPunchRow[]>(await fetchWithAuth(`${BASE}/hr/no-punch?${qs(f)}`), "Couldn't load the days without a punch.");
