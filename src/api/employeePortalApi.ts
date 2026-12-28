// Employee Portal (the signed-in employee's own data) and the HR-side Employee Portal Access screen.
import type { Office } from "@/lib/bestFix";
import { fetchWithAuth } from "@/lib/fetchWithAuth";

const PORTAL = "/api/employee-portal";
const ADMIN = "/api/employee-portal-admin";

async function handle<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string })?.error || `HTTP ${res.status}`);
  return data as T;
}
const get = <T,>(url: string) => fetchWithAuth(url).then((r) => handle<T>(r));
const send = <T,>(url: string, method: string, body?: unknown) =>
  fetchWithAuth(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => handle<T>(r));

// ── Employee side ────────────────────────────────────────────────────────────
export interface PortalProfile {
  EmployeeId: number; EmployeeCode: string; EmployeeName: string; Email: string | null; Mobile: string | null;
  Department: string | null; Designation: string | null; BranchLocation: string | null; EmploymentType: string | null;
  JoiningDate: string | null; CompanyName: string | null; Photo: string | null; OnProbation?: boolean; ProbationUntil?: string | null; NoticeDays?: number;
}
export interface PayslipLine { HeadName: string; HeadCode: string; ComponentType: string; Amount: number }
export interface PayslipSummary { RunType?: string; PayrollRunId: number; PeriodMonth: number; PeriodYear: number; GrossSalary: number; TotalEmployeeDeduction: number; NetSalary: number }
export interface Payslip {
  Employee: { EmployeeCode: string; EmployeeName: string; Designation: string | null; Department: string | null; CompanyName: string | null; JoiningDate: string | null; BankName: string | null; BankAccountNumber: string | null };
  PayrollRunId: number; PeriodMonth: number; PeriodYear: number; SalaryStructureName: string | null;
  Earnings: PayslipLine[]; Deductions: PayslipLine[];
  GrossSalary: number; TotalEmployeeDeduction: number; NetSalary: number;
}
export interface SalaryDetails { CTCAmount: number | null; CTCFrequency: string | null; SalaryStructureName: string | null; Latest: Payslip | null; History: PayslipSummary[] }
export interface LoginHistoryRow { LoginHistoryId: string; LoginAt: string; Success: boolean; FailureReason: string | null; IpAddress: string | null; UserAgent: string | null; Portal: string | null }
export interface Holiday { HolidayId: number; HolidayName: string; HolidayDate: string }
export interface AttendanceDay { LateMinutes?: number; EarlyOutMinutes?: number; BreakMinutes?: number; OfficialMinutes?: number; ExtraMinutes?: number; Date: string; Status: string | null; CheckIn: string | null; CheckOut: string | null; CheckInText?: string | null; CheckOutText?: string | null; Hours: number | null; Note: string | null }
export interface AttendanceMonth { Month: string; Summary: { Present: number; Absent: number; Incomplete?: number; HalfDay: number; OnLeave: number; Holiday: number; WeekOff: number; BreakMinutes: number; ExtraMinutes: number; LateDays?: number; LateMinutes?: number; EarlyOutDays?: number }; Days: AttendanceDay[]; WeekOffOverrides?: Record<string, "Off" | "Working"> }
export interface LeaveBalance { LeaveType: string; Entitled: number | null; Used: number; Pending: number; Balance: number | null; UnpaidOverBalance?: number }
export interface LeaveApplication { LeaveId: number; LeaveType: string; FromDate: string; ToDate: string; TotalDays: number; Reason: string | null; Status: string; HrRemarks: string | null; CreatedAt: string; IsHalfDay?: boolean }

export const getPortalProfile = () => get<PortalProfile>(`${PORTAL}/me`);
export const getPortalSalary = () => get<SalaryDetails>(`${PORTAL}/salary`);
export const getPortalPayslips = () => get<PayslipSummary[]>(`${PORTAL}/payslips`);
export const getPortalPayslip = (runId: number) => get<Payslip>(`${PORTAL}/payslips/${runId}`);
export const getPortalLoginHistory = () => get<LoginHistoryRow[]>(`${PORTAL}/login-history`);
export const getPortalHolidays = (year: number) => get<Holiday[]>(`${PORTAL}/holidays?year=${year}`);
export const getPortalAttendance = (month: string) => get<AttendanceMonth>(`${PORTAL}/attendance?month=${month}`);
export const getPortalAttendanceRange = (from: string, to: string) => get<AttendanceMonth>(`${PORTAL}/attendance?from=${from}&to=${to}`);
export interface PunchLocation { lat: number; lng: number; accuracyM: number | null }
export interface PunchBreak {
  breakId: number; no: number; start: string; end: string | null; seconds: number | null; open: boolean;
  type: string; note: string | null; deduct: boolean; allowedSeconds: number | null; overSeconds: number;
}
export interface BreakType { type: string; deduct: boolean; allowedMinutes: number | null; requiresNote: boolean }
export interface PunchState {
  serverNow: string; today: string; state: "NOT_STARTED" | "WORKING" | "ON_BREAK" | "COMPLETED";
  allowed: { in: boolean; out: boolean; breakStart: boolean; breakStop: boolean };
  current: {
    attendanceId: number; inTime: string; outTime: string | null; status: string;
    inLocation: PunchLocation | null; outLocation: PunchLocation | null; hasInPhoto: boolean; hasOutPhoto: boolean;
    breaks: PunchBreak[]; breakSeconds: number; officialSeconds: number; extraSeconds: number; totalSeconds: number | null; netSeconds: number | null;
    live: { sessionSeconds: number; breakSeconds: number; netSeconds: number } | null;
    shift?: { in: string; out: string; graceMinutes: number } | null; lateMinutes?: number | null; earlyOutMinutes?: number | null;
  } | null;
  myShift?: { name: string; in: string; out: string; graceMinutes: number } | null;
  lastLocationAt?: string | null;
  /** An earlier day the server punched out at 11:59 PM (not punched out): its reason is required before Punch In. */
  missedPunchOut?: MissedPunchOut | null;
  /** Today is the employee's chosen flexible week off: Punch In needs it moved to a later day or given up first. */
  weekOffToday?: { date: string; weekStart: string } | null;
}
export interface MissedPunchOut { attendanceId: number; date: string; inTime: string; outTime: string | null; note: string | null }
export const portalMissedOutReason = (attendanceId: number, reason: string) =>
  send<PunchState>(`${PORTAL}/attendance/missed-out-reason`, "POST", { attendanceId, reason });
export interface PunchEvidence { photo: string; latitude: number; longitude: number; accuracy: number | null; locationAt?: string; locationAgeSeconds?: number; readings?: number; platform?: string; appVersion?: string }
export interface PunchOutRequest { requestId: number; attendanceId: number; date: string; requestedOut: string; reason: string; status: "Pending" | "Approved" | "Rejected"; requestedAt: string; decidedAt: string | null; decidedByName: string | null; decisionNote: string | null }
export interface MissedPunchOutDay { attendanceId: number; date: string; inTime: string; inTimeIst: string; request: PunchOutRequest | null }
export const getPortalMissedPunchOuts = () => get<{ enabled: boolean; days: MissedPunchOutDay[] }>(`${PORTAL}/attendance/punch-out-requests`);
export const requestPortalPunchOut = (attendanceId: number, outTime: string, reason: string) =>
  send<{ enabled: boolean; days: MissedPunchOutDay[] }>(`${PORTAL}/attendance/punch-out-request`, "POST", { attendanceId, outTime, reason });
export interface WeekOffWeek { weekStart: string; weekEnd: string; chosen: string | null; days: string[]; locked?: boolean }
export interface WeekOffState { flexible: boolean; defaultDays: number[]; today?: string; weeks: WeekOffWeek[]; blocked?: Record<string, string> }
export const getPortalWeekOff = () => get<WeekOffState>(`${PORTAL}/week-off`);
export const setPortalWeekOff = (date: string) => send<WeekOffState>(`${PORTAL}/week-off`, "POST", { date });
/** Give up a week's week off (this week or next) that hasn't passed. */
export const clearPortalWeekOff = (weekStart: string) => send<WeekOffState>(`${PORTAL}/week-off?weekStart=${weekStart}`, "DELETE");
export interface DayMovement {
  movementId: number; kind: "Outside" | "Visit" | "LocationOff" | "TrackingLost" | "Travel"; legLabel?: string | null; timeUnknown?: boolean; fromPlace?: string | null; toPlace?: string | null; locationName: string | null;
  start: string; end: string | null; seconds: number | null; hasVisit: boolean; reason: string | null; skipped: boolean;
}
export const getPortalDayMovement = (date: string) => get<{ date: string; movements: DayMovement[] }>(`${PORTAL}/attendance/day?date=${date}`);
export const getPortalPunchState = () => get<PunchState>(`${PORTAL}/attendance/today`);
export const getPortalBreakTypes = () => get<BreakType[]>(`${PORTAL}/attendance/break-types`);
export const portalBreakStart = (type: string, note: string) => send<PunchState>(`${PORTAL}/attendance/break-start`, "POST", { type, note });
export const portalBreakStop = () => send<PunchState>(`${PORTAL}/attendance/break-stop`, "POST");
// A punch first gets a single-use challenge from the server, then sends it with the photo + location; the server checks
// the work-location geofence and the face before recording the punch.
export const getPunchOffices = (kind: "in" | "out") => get<Office[]>(`${PORTAL}/attendance/punch-offices?kind=${kind}`);
/** Asks the server about a reading that isn't inside an office (or reports that the browser has none); refusals are kept for HR. */
export const checkPunchLocation = (kind: "in" | "out", body: Partial<PunchEvidence> & { code?: string }) =>
  send<{ ok: boolean; code?: string; message?: string }>(`${PORTAL}/attendance/location-check`, "POST", { kind, ...body });
export const portalPunch = async (kind: "in" | "out", evidence: PunchEvidence) => {
  const { nonce } = await send<{ nonce: string }>(`${PORTAL}/attendance/challenge`, "POST", { kind });
  return send<PunchState>(`${PORTAL}/attendance/${kind}`, "POST", { ...evidence, nonce });
};
export const getPortalLeaveBalances = (year: number) => get<{ Year: number; Balances: LeaveBalance[] }>(`${PORTAL}/leave/balances?year=${year}`);
export const getPortalLeaves = () => get<LeaveApplication[]>(`${PORTAL}/leave`);
export const applyPortalLeave = (body: { LeaveType: string; FromDate: string; ToDate: string; Reason: string; IsHalfDay?: boolean }) =>
  send<{ message: string; LeaveId: number; TotalDays: number }>(`${PORTAL}/leave`, "POST", body);
export const withdrawPortalLeave = (id: number) => send<{ message: string }>(`${PORTAL}/leave/${id}`, "DELETE");

// ── HR side ──────────────────────────────────────────────────────────────────
export type PortalAccess = "none" | "active" | "disabled" | "other";
export interface PortalEmployee {
  EmployeeId: number; EmployeeCode: string; EmployeeName: string; Email: string | null; Department: string | null; Designation: string | null;
  Access: PortalAccess; UserRole: string | null; LastLoginAt: string | null;
}
export interface LeavePolicyRow { LeaveType: string; DaysPerYear: number }
export interface EntitlementRow { LeaveType: string; PolicyDays: number; OverrideDays: number | null }

export const getPortalEmployees = () => get<PortalEmployee[]>(`${ADMIN}/employees`);
export const enablePortalAccess = (id: number, password: string) => send<{ message: string }>(`${ADMIN}/employees/${id}/enable`, "POST", { password });
export const resetPortalPassword = (id: number, password: string) => send<{ message: string }>(`${ADMIN}/employees/${id}/reset-password`, "POST", { password });
export const disablePortalAccess = (id: number) => send<{ message: string }>(`${ADMIN}/employees/${id}/disable`, "POST");
export const getLeavePolicy = () => get<LeavePolicyRow[]>(`${ADMIN}/leave-policy`);
export const saveLeavePolicy = (items: LeavePolicyRow[]) => send<{ message: string }>(`${ADMIN}/leave-policy`, "PUT", { items });
export interface BreakRule { BreakType: string; DeductFromWork: boolean; AllowedMinutes: number | null; RequiresNote: boolean; IsActive: boolean }
export const getBreakRules = () => get<BreakRule[]>(`${ADMIN}/break-types`);
export const saveBreakRules = (items: { BreakType: string; AllowedMinutes: number | null; DeductFromWork: boolean; IsActive: boolean }[]) =>
  send<{ message: string }>(`${ADMIN}/break-types`, "PUT", { items });
export const getEntitlements = (id: number, year: number) => get<{ Year: number; Items: EntitlementRow[] }>(`${ADMIN}/employees/${id}/entitlements?year=${year}`);
export const saveEntitlements = (id: number, year: number, items: { LeaveType: string; Days: number | null }[]) =>
  send<{ message: string }>(`${ADMIN}/employees/${id}/entitlements`, "PUT", { year, items });

// ── View an employee's portal as HR / Super Admin (read-only, no password) ───
export interface ViewSession { token: string; user: Record<string, unknown>; viewer: string; employeeName: string }
export const createViewSession = (employeeId: number) => send<ViewSession>(`${ADMIN}/employees/${employeeId}/view-session`, "POST");

/**
 * Opens the employee's portal in a NEW tab. The new tab is handed a short-lived view-only session by message (never in the
 * URL), so the viewer's own ERP session in this tab is untouched. The tab must be opened inside the click, before the
 * request, or the browser blocks it as a pop-up.
 */
export async function openEmployeePortalView(employeeId: number): Promise<void> {
  const w = window.open("/employee-view", "_blank");
  if (!w) throw new Error("Your browser blocked the new tab. Allow pop-ups for this site and try again.");
  try {
    const session = await createViewSession(employeeId);
    const give = (e: MessageEvent) => {
      if (e.source !== w || e.origin !== window.location.origin || e.data?.type !== "ep-view-ready") return;
      w.postMessage({ type: "ep-view-session", ...session }, window.location.origin);
      window.removeEventListener("message", give);
    };
    window.addEventListener("message", give);
    setTimeout(() => window.removeEventListener("message", give), 60_000);
  } catch (e) {
    w.close();
    throw e;
  }
}

// ── Pending box: trips outside / tracking gaps waiting for the employee's reason ──
export interface PendingGap { movementId: number; kind: "Outside" | "LocationOff" | "TrackingLost"; leftAt: string; returnedAt: string | null }
export interface GapReason { reason: string; category: "Work" | "Snap" }
export const getPortalPendingGaps = () => get<{ pending: PendingGap[] }>(`${PORTAL}/attendance/movement/pending`);
export const getPortalGapReasons = () => get<{ reasons: GapReason[] }>(`${PORTAL}/attendance/movement/reasons`);
export const givePortalGapReason = (id: number, reason: string) => send<{ pending: PendingGap[] }>(`${PORTAL}/attendance/movement/${id}/reason`, "POST", { reason });

// ── Attendance correction and comp-off requests (migration 771) ──
export interface CorrectionRequest {
  requestId: number; date: string; kind: "MissedDay" | "WrongTime"; currentIn: string | null; currentOut: string | null;
  requestedIn: string; requestedOut: string | null; reason: string; status: "Pending" | "Approved" | "Rejected";
  requestedAt: string; decidedByName: string | null; decisionNote: string | null;
}
export interface CompOffDay { date: string; kind: string; inTime: string; outTime: string; hours: number }
export interface CompOffRequestRow { requestId: number; workDate: string; days: number; reason: string; status: "Pending" | "Approved" | "Rejected"; decisionNote: string | null; hours: number | null }
export const getPortalCorrections = () => get<{ enabled: boolean; requests: CorrectionRequest[] }>(`${PORTAL}/attendance/corrections`);
export const sendPortalCorrection = (b: { date: string; inTime: string; outTime: string; reason: string }) =>
  send<{ enabled: boolean; requests: CorrectionRequest[] }>(`${PORTAL}/attendance/corrections`, "POST", b);
export const getPortalCompOff = () => get<{ enabled: boolean; eligible: CompOffDay[]; requests: CompOffRequestRow[] }>(`${PORTAL}/attendance/comp-off`);
export const sendPortalCompOff = (b: { date: string; days: number; reason: string }) =>
  send<{ enabled: boolean; eligible: CompOffDay[]; requests: CompOffRequestRow[] }>(`${PORTAL}/attendance/comp-off`, "POST", b);

// ── Self-service (migration 772): documents, profile change, expense claims, resignation ──
export interface PortalDocument { key: string; title: string; number: string; date: string }
export interface ProfileField { field: string; label: string }
export interface MyProfileChange { requestId: number; changes: { field: string; label: string; old: string | null; new: string }[]; reason: string | null; status: string; requestedAt: string; decisionNote: string | null }
export interface MyClaim { claimId: number; claimNo: string; expenseDate: string; category: string; amount: number; description: string; status: string; approvedAmount: number | null; decisionNote: string | null; paidRef: string | null; paidAt: string | null }
export interface MyResignation { resignationId: number; reason: string; requestedLastDay: string; status: string; submittedAt: string; acceptedLastDay: string | null; decisionNote: string | null }
export const getPortalDocuments = () => get<{ documents: PortalDocument[] }>(`${PORTAL}/documents`);
export const getPortalAppointmentLetter = () => get<{ letterNo: string; letterDate: string; html: string }>(`${PORTAL}/documents/appointment-letter`);
export const getPortalProfileChange = () => get<{ enabled: boolean; current: Record<string, string | null>; fields: ProfileField[]; requests: MyProfileChange[] }>(`${PORTAL}/profile-change`);
export const sendPortalProfileChange = (b: { changes: Record<string, string>; reason: string; proof?: string | null }) =>
  send<{ enabled: boolean; current: Record<string, string | null>; fields: ProfileField[]; requests: MyProfileChange[] }>(`${PORTAL}/profile-change`, "POST", b);
export const getPortalClaims = () => get<{ enabled: boolean; categories: string[]; claims: MyClaim[] }>(`${PORTAL}/expense-claims`);
export const sendPortalClaim = (b: { date: string; category: string; amount: number; description: string; receipt: string }) =>
  send<{ enabled: boolean; categories: string[]; claims: MyClaim[] }>(`${PORTAL}/expense-claims`, "POST", b);
export const withdrawPortalClaim = (id: number) => send<{ enabled: boolean; categories: string[]; claims: MyClaim[] }>(`${PORTAL}/expense-claims/${id}/withdraw`, "POST");
export const getPortalResignation = () => get<{ enabled: boolean; current: MyResignation | null; history: MyResignation[]; noticeDays?: number; onProbation?: boolean; probationUntil?: string | null }>(`${PORTAL}/resignation`);
export const sendPortalResignation = (b: { reason: string; lastDay: string }) => send<{ enabled: boolean; current: MyResignation | null; history: MyResignation[] }>(`${PORTAL}/resignation`, "POST", b);
export const withdrawPortalResignation = () => send<{ enabled: boolean; current: MyResignation | null; history: MyResignation[] }>(`${PORTAL}/resignation/withdraw`, "POST");

// ── My team (reporting manager) ──
export interface TeamMember {
  employeeId: number; code: string; name: string; designation: string | null; department: string | null; hasPhoto: boolean;
  state: "Working" | "On snap" | "Done" | "Not punched" | "On leave" | "Week off" | "Holiday"; note: string | null;
  inTime: string | null; outTime: string | null; lateMinutes: number | null; netSeconds: number | null; inPlace: string | null; lastLocationAt: string | null;
}
export interface TeamToday { isManager: boolean; date: string; members: TeamMember[]; summary?: { total: number; working: number; done: number; notPunched: number; onLeave: number; off: number; late: number } }
export interface TeamApproval { kind: "leave" | "correction" | "compoff" | "punchout"; id: number; employeeId: number; employeeName: string; title: string; detail: string; reason: string | null; at: string }
export const getIsManager = () => get<{ isManager: boolean }>(`${PORTAL}/team`);
export const getTeamToday = () => get<TeamToday>(`${PORTAL}/team/today`);
export const getTeamApprovals = () => get<{ isManager: boolean; items: TeamApproval[] }>(`${PORTAL}/team/approvals`);
export const decideTeamApproval = (kind: string, id: number, approve: boolean, note: string) =>
  send<{ isManager: boolean; items: TeamApproval[] }>(`${PORTAL}/team/approvals/${kind}/${id}`, "POST", { approve, note });

// ── This phone's settings, as the app reported them (migration 777) ──
export interface PhoneStatusView {
  platform: string | null; manufacturer: string | null; model: string | null; appVersion: string | null; batteryOptimized: boolean | null;
  backgroundLocation: boolean | null; preciseLocation: boolean | null; notifications: boolean | null; locationServices: boolean | null; updatedAt: string | null;
}
export interface MyPhone { enabled: boolean; status: PhoneStatusView | null; problems: string[]; gaps: { gaps: number; minutes: number; lastAt: string | null }; days: number }
export const getMyPhone = () => get<MyPhone>(`${PORTAL}/device-status`);

// ── HR: sign-in attempts to the Employee Portal / app (wrong e-mail, wrong password, access off …) ──
export interface SignInAttempt {
  id: number; at: string; email: string | null; portal: string | null; success: boolean; reason: string | null; ip: string | null;
  device: string | null; employeeId: number | null; employeeCode: string | null; employeeName: string | null;
}
export const getSignInAttempts = (days = 7, all = false, q = "", page = 1, pageSize = 20) =>
  get<{ rows: SignInAttempt[]; total: number; page: number; pageSize: number }>(
    `${ADMIN}/sign-in-attempts?days=${days}${all ? "&all=1" : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}&page=${page}&pageSize=${pageSize}`);
