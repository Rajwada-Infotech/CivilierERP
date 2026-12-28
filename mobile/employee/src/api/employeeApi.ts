// The existing Employee Portal API (backend/routes/employeePortal.js, /api/employee-portal). The backend finds the
// employee from the signed-in login; the app never sends an employee id.
import type { Office } from "@/utils/bestFix";
import { fetchWithAuth } from "@/services/fetchWithAuth";

const BASE = "/api/employee-portal";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetchWithAuth(`${BASE}${path}`, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || "The server didn't accept this request. Please try again.");
  return body as T;
}
const post = (body?: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body ?? {}) });

export interface Me {
  EmployeeId: number; EmployeeCode: string; EmployeeName: string; Email: string; Mobile: string | null;
  Department: string | null; Designation: string | null; BranchLocation: string | null; EmploymentType: string | null;
  JoiningDate: string | null; CompanyName: string | null; Photo: string | null; OnProbation?: boolean; ProbationUntil?: string | null; NoticeDays?: number;
}

export interface BreakRow {
  breakId: number; no: number; start: string; end: string | null; seconds: number | null; open: boolean;
  type: string; note: string | null; deduct: boolean; allowedSeconds?: number | null; overSeconds: number;
}
export interface AttendanceRec {
  attendanceId: number; attendanceDate: string; inTime: string; outTime: string | null;
  breaks: BreakRow[]; breakSeconds: number; officialSeconds: number; extraSeconds: number;
  totalSeconds: number | null; netSeconds: number | null; status: string; flags: string[];
  inLocation: { lat: number; lng: number; accuracyM: number | null } | null;
  outLocation: { lat: number; lng: number; accuracyM: number | null } | null;
  live: { sessionSeconds: number; breakSeconds: number; netSeconds: number } | null;
  shift?: { in: string; out: string; graceMinutes: number } | null;
  lateMinutes?: number | null;
  earlyOutMinutes?: number | null;
}
export type PunchState = "NOT_STARTED" | "WORKING" | "ON_BREAK" | "COMPLETED";
export interface TodayState {
  employee: { id: number; code: string; name: string; companyName: string | null; department: string | null; designation: string | null };
  serverNow: string; today: string; state: PunchState;
  allowed: { in: boolean; out: boolean; breakStart: boolean; breakStop: boolean };
  current: AttendanceRec | null;
  history: AttendanceRec[];
  /** An earlier day the server punched out at 11:59 PM (not punched out): its reason is required before Punch In. */
  missedPunchOut?: MissedPunchOut | null;
  /** Today is the employee's chosen flexible week off: Punch In needs it moved to a later day or given up first. */
  weekOffToday?: { date: string; weekStart: string } | null;
  /** The employee's shift (Employee Master) — shown before Punch In too. */
  myShift?: { name: string; in: string; out: string; graceMinutes: number } | null;
  /** When the server last received this day's location (tracking indicator). */
  lastLocationAt?: string | null;
}
export interface MissedPunchOut { attendanceId: number; date: string; inTime: string; outTime: string | null; note: string | null }
export interface BreakType { type: string; deduct: boolean; allowedMinutes: number | null; requiresNote: boolean }
/** The GPS reading chosen for a punch. takenAt = this phone's clock when it was chosen, to say how old it is when sent. */
export interface Reading { latitude: number; longitude: number; accuracy: number | null; locationAt: string; takenAt: number; readings: number; platform: string; appVersion: string }
export interface Evidence extends Reading { photo: string }
export type LocationProblem = "GPS_OFF" | "PERMISSION" | "PRECISE_OFF" | "TIMEOUT" | "WEAK_GPS" | "UNSURE" | "OUTSIDE" | "NO_OFFICE" | "STALE";
const aged = ({ takenAt, ...r }: Reading) => ({ ...r, locationAgeSeconds: Math.round((Date.now() - takenAt) / 1000) });

export interface MonthDay {
  Date: string; Status: string | null; CheckIn: string | null; CheckOut: string | null; Hours: number | null; Note: string | null;
  CheckInText?: string | null; CheckOutText?: string | null; BreakMinutes?: number; OfficialMinutes?: number; ExtraMinutes?: number;
  LateMinutes?: number; EarlyOutMinutes?: number;
}
export interface MonthAttendance {
  Month: string;
  Summary: { Present: number; Absent: number; Incomplete?: number; HalfDay: number; OnLeave: number; Holiday: number; WeekOff: number; BreakMinutes: number; ExtraMinutes: number; LateDays?: number; LateMinutes?: number; EarlyOutDays?: number };
  Days: MonthDay[];
}

export interface OfficeVisit { date: string; office: string; start: string; end: string | null; minutes: number | null }

export type LeaveType = "Casual" | "Sick" | "Earned" | "Unpaid" | "Comp Off";
export interface LeaveBalance { LeaveType: LeaveType; Entitled: number | null; Used: number; Pending: number; Balance: number | null; UnpaidOverBalance?: number }
export interface LeaveRow {
  LeaveId: number; LeaveType: LeaveType; FromDate: string; ToDate: string; TotalDays: number; IsHalfDay?: boolean; Reason: string | null;
  Status: "Pending" | "Approved" | "Rejected" | string; HrRemarks: string | null; CreatedAt: string;
}

export interface PayRow { PayrollRunId: number; PeriodMonth: number; PeriodYear: number; GrossSalary: number; TotalEmployeeDeduction: number; NetSalary: number }
export interface PayLine { HeadName: string; HeadCode: string | null; ComponentType: string; Amount: number }
export interface Payslip {
  Employee: { EmployeeCode: string; EmployeeName: string; Designation: string | null; Department: string | null; CompanyName: string | null; JoiningDate: string | null; BankName: string | null; BankAccountNumber: string | null };
  PayrollRunId: number; PeriodMonth: number; PeriodYear: number; SalaryStructureName: string | null;
  Earnings: PayLine[]; Deductions: PayLine[]; GrossSalary: number; TotalEmployeeDeduction: number; NetSalary: number;
}
export interface Salary { CTCAmount: number | null; CTCFrequency: string | null; SalaryStructureName: string | null; Latest: Payslip | null; History: PayRow[] }

export interface Holiday { HolidayId: number; HolidayName: string; HolidayDate: string }
export interface LoginRow { LoginHistoryId: number; LoginAt: string; Success: boolean; FailureReason: string | null; IpAddress: string | null; UserAgent: string | null; Portal: string | null }

const challenge = (kind: "in" | "out") => call<{ nonce: string }>("/attendance/challenge", post({ kind }));

export interface FaceSelf { required: boolean; exempt: boolean; configured: boolean; state: "None" | "Pending" | "Active" | "Rejected" | "Revoked";
  activeSince: string | null; pendingSince: string | null; rejectReason: string | null }

export interface Notice { NoticeId: number; Title: string; Body: string; Priority: string; IsPinned: boolean; PublishFrom: string; ExpiresOn: string | null; PostedBy: string | null; ForWhom: string | null; IsRead: boolean }

export interface MovementPending { movementId: number; kind: "Outside" | "LocationOff" | "TrackingLost"; leftAt: string; returnedAt: string | null }
export interface CorrectionRequest {
  requestId: number; date: string; kind: "MissedDay" | "WrongTime"; currentIn: string | null; currentOut: string | null;
  requestedIn: string; requestedOut: string | null; reason: string; status: "Pending" | "Approved" | "Rejected"; decisionNote: string | null;
}
export interface CompOffDay { date: string; kind: string; inTime: string; outTime: string; hours: number }
export interface CompOffRow { requestId: number; workDate: string; days: number; reason: string; status: "Pending" | "Approved" | "Rejected"; decisionNote: string | null }
export interface ProfileChangeState {
  enabled: boolean; current: Record<string, string | null>; fields: { field: string; label: string }[];
  requests: { requestId: number; changes: { field: string; label: string; new: string }[]; status: string; requestedAt: string; decisionNote: string | null }[];
}
export interface ClaimRow { claimId: number; claimNo: string; expenseDate: string; category: string; amount: number; description: string; status: string; approvedAmount: number | null; decisionNote: string | null; paidRef: string | null }
export interface ClaimsState { enabled: boolean; categories: string[]; claims: ClaimRow[] }
export interface ResignationRow { resignationId: number; reason: string; requestedLastDay: string; status: string; submittedAt: string; acceptedLastDay: string | null; decisionNote: string | null }
export interface ResignationState { enabled: boolean; current: ResignationRow | null; history: ResignationRow[]; noticeDays?: number; onProbation?: boolean; probationUntil?: string | null }
export interface TeamMember {
  employeeId: number; code: string; name: string; designation: string | null; state: string; note: string | null;
  inTime: string | null; outTime: string | null; lateMinutes: number | null; netSeconds: number | null; inPlace: string | null; lastLocationAt: string | null;
}
export interface TeamToday { isManager: boolean; date: string; members: TeamMember[]; summary?: { total: number; working: number; done: number; notPunched: number; onLeave: number; off: number; late: number } }
export interface TeamApproval { kind: "leave" | "correction" | "compoff" | "punchout"; id: number; employeeName: string; title: string; detail: string; reason: string | null; at: string }
export interface LocationPoint { lat: number; lng: number; acc: number | null; at: string }

export const api = {
  // needFix: the server could not decide from this reading (poor accuracy, GPS jump, near the office edge, or an exit
  // not yet confirmed) — take another reading shortly.
  sendLocation: (points: LocationPoint[], platform?: string) => call<{ tracking: boolean; needFix?: boolean; moveM?: number; fences?: { id: number; lat: number; lng: number; r: number }[]; pending: MovementPending[] }>("/attendance/location", post({ points, platform })),
  trackingEvent: (event: "started" | "stopped" | "permission_denied" | "start_failed" | "closed_by_server", detail?: string) =>
    call<{ ok: boolean }>("/attendance/tracking-event", post({ event, detail: detail?.slice(0, 200), at: new Date().toISOString() })),
  locationStatus: (enabled: boolean) => call<{ tracking: boolean; moveM?: number; pending: MovementPending[] }>("/attendance/location-status", post({ enabled, at: new Date().toISOString() })),
  movementSkip: (id: number) => call<{ pending: MovementPending[] }>(`/attendance/movement/${id}/skip`, post()),
  movementPending: () => call<{ pending: MovementPending[] }>("/attendance/movement/pending"),
  movementReasons: () => call<{ reasons: { reason: string; category: "Work" | "Snap" }[] }>("/attendance/movement/reasons"),
  movementReason: (id: number, reason: string, siteId?: number) => call<{ pending: MovementPending[] }>(`/attendance/movement/${id}/reason`, post({ reason, siteId })),
  sites: () => call<{ id: number; name: string }[]>("/attendance/sites"),
  notices: () => call<Notice[]>("/notices"),
  readNotice: (id: number) => call<{ ok: boolean }>(`/notices/${id}/read`, post()),
  face: () => call<FaceSelf>("/face"),
  faceEnroll: (photos: string[]) => call<{ message: string }>("/face/enroll", post({ photos, consent: true })),
  me: () => call<Me>("/me"),
  today: () => call<TodayState>("/attendance/today"),
  breakTypes: () => call<BreakType[]>("/attendance/break-types"),
  // Each punch: a single-use challenge first, then photo + location + challenge. The server checks the work-location
  // geofence and verifies the face against the one HR registered in Employee Master.
  punchOffices: (kind: "in" | "out") => call<Office[]>(`/attendance/punch-offices?kind=${kind}`),
  locationCheck: (kind: "in" | "out", r: Reading) => call<{ ok: boolean; code?: LocationProblem; message?: string }>("/attendance/location-check", post({ kind, ...aged(r) })),
  locationProblem: (kind: "in" | "out", code: LocationProblem, phone: { platform: string; appVersion: string }) => call<{ ok: boolean }>("/attendance/location-check", post({ kind, code, ...phone })),
  punchIn: async (e: Evidence) => call<TodayState>("/attendance/in", post({ photo: e.photo, ...aged(e), nonce: (await challenge("in")).nonce })),
  punchOut: async (e: Evidence) => call<TodayState>("/attendance/out", post({ photo: e.photo, ...aged(e), nonce: (await challenge("out")).nonce })),
  missedOutReason: (attendanceId: number, reason: string) => call<TodayState>("/attendance/missed-out-reason", post({ attendanceId, reason })),
  breakStart: (type: string, note?: string) => call<TodayState>("/attendance/break-start", post({ type, note })),
  breakStop: () => call<TodayState>("/attendance/break-stop", post()),
  month: (month: string) => call<MonthAttendance>(`/attendance?month=${month}`),
  corrections: () => call<{ enabled: boolean; requests: CorrectionRequest[] }>("/attendance/corrections"),
  sendCorrection: (b: { date: string; inTime: string; outTime: string; reason: string }) => call<{ enabled: boolean; requests: CorrectionRequest[] }>("/attendance/corrections", post(b)),
  compOff: () => call<{ enabled: boolean; eligible: CompOffDay[]; requests: CompOffRow[] }>("/attendance/comp-off"),
  sendCompOff: (b: { date: string; days: number; reason: string }) => call<{ enabled: boolean; eligible: CompOffDay[]; requests: CompOffRow[] }>("/attendance/comp-off", post(b)),
  documents: () => call<{ documents: { key: string; title: string; number: string; date: string }[] }>("/documents"),
  appointmentLetter: () => call<{ letterNo: string; letterDate: string; html: string }>("/documents/appointment-letter"),
  profileChange: () => call<ProfileChangeState>("/profile-change"),
  sendProfileChange: (b: { changes: Record<string, string>; reason: string; proof?: string | null }) => call<ProfileChangeState>("/profile-change", post(b)),
  claims: () => call<ClaimsState>("/expense-claims"),
  sendClaim: (b: { date: string; category: string; amount: number; description: string; receipt: string }) => call<ClaimsState>("/expense-claims", post(b)),
  withdrawClaim: (id: number) => call<ClaimsState>(`/expense-claims/${id}/withdraw`, post()),
  resignation: () => call<ResignationState>("/resignation"),
  sendResignation: (b: { reason: string; lastDay: string }) => call<ResignationState>("/resignation", post(b)),
  withdrawResignation: () => call<ResignationState>("/resignation/withdraw", post()),
  isManager: () => call<{ isManager: boolean }>("/team"),
  teamToday: () => call<TeamToday>("/team/today"),
  teamApprovals: () => call<{ isManager: boolean; items: TeamApproval[] }>("/team/approvals"),
  decideTeam: (kind: string, id: number, approve: boolean, note: string) => call<{ isManager: boolean; items: TeamApproval[] }>(`/team/approvals/${kind}/${id}`, post({ approve, note })),
  missedPunchOuts: () => call<{ enabled: boolean; days: MissedPunchOutDay[] }>("/attendance/punch-out-requests"),
  requestPunchOut: (attendanceId: number, outTime: string, reason: string) =>
    call<{ enabled: boolean; days: MissedPunchOutDay[] }>("/attendance/punch-out-request", post({ attendanceId, outTime, reason })),
  visits: (month: string) => call<{ visits: OfficeVisit[] }>(`/attendance/visits?month=${month}`),
  balances: (year: number) => call<{ Year: number; Balances: LeaveBalance[] }>(`/leave/balances?year=${year}`),
  leaves: () => call<LeaveRow[]>("/leave"),
  applyLeave: (b: { LeaveType: LeaveType; FromDate: string; ToDate: string; Reason: string; IsHalfDay?: boolean }) => call<{ message: string }>("/leave", post(b)),
  withdrawLeave: (id: number) => call<{ message: string }>(`/leave/${id}`, { method: "DELETE" }),
  salary: () => call<Salary>("/salary"),
  payslips: () => call<PayRow[]>("/payslips"),
  payslip: (runId: number) => call<Payslip>(`/payslips/${runId}`),
  holidays: (year: number) => call<Holiday[]>(`/holidays?year=${year}`),
  dayMovement: (date: string) => call<{ date: string; movements: DayMovement[] }>(`/attendance/day?date=${date}`),
  weekOff: () => call<WeekOffState>("/week-off"),
  setWeekOff: (date: string) => call<WeekOffState>("/week-off", post({ date })),
  /** Give up a week's week off (this week or next) that hasn't passed. */
  clearWeekOff: (weekStart: string) => call<WeekOffState>(`/week-off?weekStart=${weekStart}`, { method: "DELETE" }),
  loginHistory: () => call<LoginRow[]>("/login-history"),
};

export interface MissedPunchOutDay {
  attendanceId: number; date: string; inTime: string; inTimeIst: string;
  request: { requestId: number; requestedOut: string; reason: string; status: "Pending" | "Approved" | "Rejected"; decisionNote: string | null } | null;
}

export interface WeekOffWeek { weekStart: string; weekEnd: string; chosen: string | null; days: string[]; locked?: boolean }
export interface WeekOffState { flexible: boolean; defaultDays: number[]; today?: string; weeks: WeekOffWeek[]; blocked?: Record<string, string> }
export interface DayMovement {
  movementId: number; kind: "Outside" | "Visit" | "LocationOff" | "TrackingLost" | "Travel"; legLabel?: string | null; fromPlace?: string | null; toPlace?: string | null; locationName: string | null;
  start: string; end: string | null; seconds: number | null; hasVisit: boolean; reason: string | null; skipped: boolean;
}
