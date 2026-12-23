// RN client for the Civil Work DPR module. Same backend routes the web app's
// src/pages/civilworkdpr/** uses — no backend changes:
//   GET /api/civilworkdpr-dashboard             overview counts + 14-day trend
//   GET /api/dependency-activity-assignment     every allocated activity (current attempt)
import { fetchWithAuth } from "@/services/fetchWithAuth";

async function getJson<T>(url: string, fallback: string): Promise<T> {
  const res = await fetchWithAuth(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || fallback);
  }
  return res.json();
}

export type AssignmentStatus =
  | "PENDING"
  | "ALLOCATED"
  | "IN_PROGRESS"
  | "HOLD"
  | "CANCELLED"
  | "APPROVED"
  | "REWORK"
  | "COMPLETED";

export interface CwdDashboard {
  activities: { totalCount: number; activeCount: number };
  allocations: { totalCount: number; projectCount: number; workerCount: number; todayCount: number; newCount: number };
  labour: { skilledToday: number; unskilledToday: number; totalToday: number; crewsToday: number };
  assignedWork: {
    totalCount: number;
    todayCount: number;
    pendingCount: number;
    inProgressCount: number;
    completedCount: number;
    holdCount: number;
    cancelledCount: number;
    approvedCount: number;
    reworkCount: number;
  };
  assignmentTimeline: { date: string; assigned: number; completed: number }[];
  asOf: string;
  /** The live picture: only each activity's current attempt. */
  current: { total: number; byStatus: Partial<Record<AssignmentStatus, number>>; active: number; completionRate: number };
  insights: {
    overdue: number;
    dueSoon: number;
    avgProgress: number | null;
    doneThisWeek: number;
    doneLastWeek: number;
    awaitingQc: number;
    awaitingApproval: number;
  };
  projects: { name: string; total: number; done: number; inProgress: number; overdue: number; avgProgress: number }[];
  overdueList: {
    rungId: number;
    activityName: string | null;
    projectName: string | null;
    scopePath: string | null;
    status: AssignmentStatus;
    endDate: string | null;
    daysOverdue: number;
    progressPercent: number;
    engineerNames: string | null;
  }[];
  engineerLoad: { name: string; active: number; overdue: number }[];
}

export const getCwdDashboard = (): Promise<CwdDashboard> =>
  getJson("/api/civilworkdpr-dashboard", "Couldn't load the dashboard.");

/** Activity Priority picked on the Work Allocation form, mildest first. */
export const ASSIGNMENT_PRIORITIES = ["Low", "High", "Urgent", "Very Urgent"] as const;
export type AssignmentPriority = (typeof ASSIGNMENT_PRIORITIES)[number];

export interface ActivityAssignment {
  assignmentId: number;
  rungId: number;
  sequenceNo: number | null;
  activityName: string | null;
  status: AssignmentStatus;
  /** Set when an activity was put back In Progress after a hold ("Resumed"). */
  resumedAt?: string | null;
  progressPercent: number | null;
  attemptNo: number | null;
  projectName: string | null;
  scopePath: string | null;
  engineerNames: string | null;
  startDate: string | null;
  days: number | null;
  endDate: string | null;
  labourSourceName?: string | null;
  updatedAt: string | null;
  /** The dependency chain this activity sits in. */
  dependencyMasterId?: number;
  alias?: string | null;
  workType?: "INTERNAL" | "EXTERNAL" | string;
  projectId?: number | null;
  towerName?: string | null;
  floor?: string | null;
  flatName?: string | null;
  roomId?: number | null;
  roomName?: string | null;
  /** A villa room's own floor (part of its Auto Name). */
  storey?: string | null;
  priority?: AssignmentPriority | null;
  /** The activity's tag: the one set in Activity Reporting, else its Activity Master default. */
  tagId?: number | null;
  tagName?: string | null;
  /** Latest Quality Check decision, if any. */
  qcStatus?: "APPROVED" | "REWORK" | null;
  qcNames?: string | null;
}

export interface ActivityQuery {
  /** A status, or "OVERDUE" / "DUE_SOON" (the dashboard's definitions) or "QC_PENDING" (Completed, not yet
   *  passed by Quality Check) — filtered on the server. */
  filter?: string;
  search?: string;
  page?: number;
  limit?: number;
}

/** One page of activities, newest first. Filtering and searching happen on the server, so the phone
 *  only ever downloads the slice it is showing. */
export const getActivityAssignments = ({ filter = "ALL", search = "", page = 1, limit = 25 }: ActivityQuery = {}): Promise<ActivityAssignment[]> => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (filter === "OVERDUE") qs.set("overdue", "1");
  else if (filter === "DUE_SOON") qs.set("dueSoon", "1");
  else if (filter === "QC_PENDING") { qs.set("status", "COMPLETED"); qs.set("qcPending", "1"); }
  else if (filter !== "ALL") qs.set("status", filter);
  if (search.trim()) qs.set("search", search.trim());
  return getJson(`/api/dependency-activity-assignment?${qs}`, "Couldn't load the activities.");
};

/** Exactly one activity's row (current attempt) — for the detail screen, so it never loads the whole list. */
export const getActivityAssignment = async (rungId: number): Promise<ActivityAssignment | null> =>
  (await getJson<ActivityAssignment[]>(`/api/dependency-activity-assignment?rungId=${rungId}&limit=1`, "Couldn't load the activity."))[0] ?? null;

// ── One activity: the allocation, its checkpoints, and the actions on it ──────────────────────────

export interface RungCheckpoint {
  id?: number;
  fieldName: string;
  isChecked: boolean;
  /** Rework attempt: Quality Check rated this Poor last time and it isn't ticked again yet. */
  needsRework?: boolean;
  checkpointId?: number | null;
  sortOrder?: number;
  /** Can't be ticked until this many days after the start date. */
  minWaitDays?: number | null;
  /** Flagged "daily" in Work Checkpoint Master: one photo update per day. */
  isDaily?: boolean;
  updateCount?: number;
}

export interface RungDetail {
  rungId: number;
  daysOfCompletion?: number | null;
  candidateItems: { itemId: string; itemName: string; itemCode?: string | null; uom: string | null }[];
  assignment: {
    engineerIds: number[];
    qcUserIds: number[];
    startDate: string | null;
    days: number | null;
    endDate: string | null;
    labourSource: string | null;
    materialSource: string | null;
    labourSourceName?: string | null;
    materialSourceName?: string | null;
    labourContractorId?: number | null;
    materialContractorId?: number | null;
    approvalLevels?: unknown[];
    description: string | null;
    remarks: string | null;
    priority?: AssignmentPriority | null;
    materials: { itemId: string; quantity: number }[];
    checkpoints: RungCheckpoint[];
    qcStatus?: { decision: "APPROVED" | "REWORK"; qcBy: string | null } | null;
  } | null;
}

// ── Room blueprint (the reference drawing) + this activity's markup on it ─────────────────────────
export interface RoomBlueprint { fileName: string; mimeType: string; dataBase64: string }
export interface BlueprintAnnotation { thumbnailBase64: string | null; version: number; updatedBy: string | null; updatedAt: string | null; layoutDrawingId?: number | null }

/** null when no blueprint has been uploaded for the room. */
export const getRoomBlueprint = async (roomId: number): Promise<RoomBlueprint | null> => {
  const res = await fetchWithAuth(`/api/room-master/${roomId}/blueprint`);
  if (res.status === 404) return null;
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || "Couldn't load the blueprint");
  }
  return res.json();
};
// Layout Drawings (web Setup › Layout Drawings): every drawing covering a room, closest first — room, unit, floor of
// its block, floor of every block, block, project.
export type LayoutLevel = "project" | "block" | "floor" | "unit" | "room";
export interface LayoutDrawing { id: number; level: LayoutLevel; scopeLabel: string; fileName: string; mimeType: string; uploadedAt: string }
export interface LayoutDrawingFile extends LayoutDrawing { dataBase64: string }
export const getRoomLayouts = (roomId: number): Promise<LayoutDrawing[]> =>
  getJson(`/api/dpr-layout-drawings/room/${roomId}`, "Couldn't load the room's drawings");
/** The drawing as a picture: the server turns a PDF into a PNG of its first page. */
export const getLayoutFile = (id: number): Promise<LayoutDrawingFile> =>
  getJson(`/api/dpr-layout-drawings/${id}/file?as=image`, "Couldn't load the drawing");

export const getBlueprintAnnotation = (rungId: number, roomId: number, context: "allocation" | "reporting" = "allocation"): Promise<BlueprintAnnotation | null> =>
  getJson(`/api/dependency-activity-assignment/${rungId}/blueprint-annotation?roomId=${roomId}&context=${context}`, "Couldn't load the blueprint markup");

export const getRungDetail = (rungId: number): Promise<RungDetail> =>
  getJson(`/api/dependency-activity-assignment/${rungId}`, "Couldn't load the activity.");

export interface ProgressLogEntry {
  id: number;
  fromProgressPercent: number | null;
  toProgressPercent: number | null;
  remarks: string | null;
  loggedBy: string | null;
  loggedAt: string;
}

export const getProgressLog = (rungId: number): Promise<ProgressLogEntry[]> =>
  getJson(`/api/dependency-activity-assignment/${rungId}/progress-log`, "Couldn't load the update log.");

async function send<T>(method: string, url: string, body: unknown, fallback: string): Promise<T> {
  const res = await fetchWithAuth(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || fallback);
  }
  return res.json().catch(() => ({})) as Promise<T>;
}

/** Status, remarks and progress share one endpoint; send only what changed. `append` makes a remark a new entry. */
export const updateAssignment = (
  rungId: number,
  patch: { status?: AssignmentStatus; remarks?: string; append?: boolean; progressPercent?: number },
) => send("PATCH", `/api/dependency-activity-assignment/${rungId}/status`, patch, "Couldn't save the activity status.");

export type QcRating = "POOR" | "GOOD" | "EXCELLENT";

export const submitQcDecision = (
  rungId: number,
  payload: { decision: "APPROVED" | "REWORK"; remarks?: string; checks: { checkpointId: number; rating: QcRating; note?: string }[] },
) => send("POST", `/api/dependency-activity-assignment/qc/${rungId}/decision`, payload, "Couldn't submit the Quality Check.");

// ── "Complete within N days" — same rule as the web app (calendar days, start date = day 1, holds stay on the clock) ──
const MS_DAY = 86_400_000;
const utc = (s: string) => {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};
export function timelineMessage(a: Pick<ActivityAssignment, "startDate" | "days" | "endDate" | "status">, now = new Date()): string | null {
  if (a.status !== "IN_PROGRESS" || !a.startDate) return null;
  const total = a.days && a.days > 0 ? a.days : a.endDate ? Math.round((utc(a.endDate) - utc(a.startDate)) / MS_DAY) + 1 : null;
  if (total == null) return null;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const dayNo = Math.round((utc(today) - utc(a.startDate)) / MS_DAY) + 1;
  if (dayNo < 1) return null;
  const left = total - dayNo;
  if (left > 1) return `Complete within ${left} days`;
  if (left === 1) return "Complete within 1 day";
  if (left === 0) return "Due today";
  return `${-left} day${left === -1 ? "" : "s"} overdue`;
}

// ── Work Reporting: the Project > Block > Floor > Unit > Room tree ───────────────────────────────

export interface ScopeRoom {
  projectId: number;
  projectName: string | null;
  towerId: number;
  towerName: string | null;
  floor: string;
  flatId: number;
  flatName: string | null;
  roomId: number | null;
  roomName: string | null;
  activityCount: number;
}
export interface ScopeSummary {
  statusCounts: Partial<Record<AssignmentStatus, number>>;
  total: number;
  rooms: ScopeRoom[];
}

/** Status-tile counts and one row per room (with its activity count) — two cheap GROUP BYs on the server;
 *  the activities themselves load per room, on demand. */
export const getScopeSummary = ({ status, search, projectId }: { status?: string; search?: string; projectId?: number } = {}): Promise<ScopeSummary> => {
  const qs = new URLSearchParams();
  if (projectId) qs.set("projectId", String(projectId));
  if (status && status !== "ALL") qs.set("status", status);
  if (search) qs.set("search", search);
  return getJson(`/api/dependency-activity-assignment/scope-summary?${qs}`, "Couldn't load the work reporting.");
};

export const getScopeProjects = (): Promise<{ id: number; name: string | null }[]> =>
  getJson("/api/dependency-activity-assignment/scope-summary/projects", "Couldn't load the projects.");

/** The activities inside one room (roomId null = the "No room" bucket of that project). */
export const getRoomActivities = ({ roomId, projectId, status }: { roomId: number | null; projectId: number; status?: string }): Promise<ActivityAssignment[]> => {
  const qs = new URLSearchParams({ roomId: roomId === null ? "null" : String(roomId), projectId: String(projectId), limit: "300" });
  if (status && status !== "ALL") qs.set("status", status);
  return getJson(`/api/dependency-activity-assignment?${qs}`, "Failed to load the room's activities");
};

// ── Checkpoints: tick, and the daily photo updates ───────────────────────────────────────────────

/** Ticking is saved through the allocation endpoint, which replaces the whole assignment — so everything
 *  that was loaded is sent back unchanged with only the checkpoints altered. */
export const saveCheckpoints = (rungId: number, a: NonNullable<RungDetail["assignment"]>, checkpoints: RungCheckpoint[]) =>
  send("POST", `/api/dependency-activity-assignment/${rungId}`, {
    engineerIds: a.engineerIds,
    qcUserIds: a.qcUserIds,
    approvalLevels: a.approvalLevels ?? [],
    startDate: a.startDate,
    days: a.days,
    endDate: a.endDate,
    labourSource: a.labourSource,
    materialSource: a.materialSource,
    labourContractorId: a.labourContractorId,
    materialContractorId: a.materialContractorId,
    description: a.description,
    remarks: a.remarks,
    materials: a.materials,
    checkpoints,
  }, "Couldn't save the checkpoint.");

export interface CheckpointUpdate {
  id: number;
  /** YYYY-MM-DD */
  date: string;
  hasPhoto: boolean;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  /** HH:mm the update was last logged (server clock). */
  loggedTime?: string | null;
}

export const getCheckpointUpdates = (checkpointId: number): Promise<CheckpointUpdate[]> =>
  getJson(`/api/dependency-activity-assignment/checkpoint/${checkpointId}/updates`, "Couldn't load the updates.");

async function upload<T>(url: string, form: FormData, fallback: string): Promise<T> {
  const res = await fetchWithAuth(url, { method: "POST", body: form });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || fallback);
  }
  return res.json().catch(() => ({})) as Promise<T>;
}

/** A picked/captured image as a multipart part (React Native's file-by-uri form). */
const filePart = (uri: string, name: string, type = "image/jpeg") => ({ uri, name, type }) as unknown as Blob;

/** Log (or replace) the update for one date. */
export const saveCheckpointUpdate = (checkpointId: number, input: { date: string; photoUri?: string; note?: string }) => {
  const form = new FormData();
  form.append("date", input.date);
  if (input.note) form.append("note", input.note);
  if (input.photoUri) form.append("photo", filePart(input.photoUri, `checkpoint-${input.date}.jpg`));
  return upload<{ success: boolean; id: number; replaced: boolean }>(`/api/dependency-activity-assignment/checkpoint/${checkpointId}/updates`, form, "Couldn't save the update.");
};

export const deleteCheckpointUpdate = (id: number) =>
  send("DELETE", `/api/dependency-activity-assignment/checkpoint-update/${id}`, undefined, "Couldn't remove the update.");

// ── Photos (Before / After) ─────────────────────────────────────────────────────────────────────

export type PhotoPhase = "before" | "after";
export interface ActivityPhotoMeta {
  id: number;
  phase: PhotoPhase;
  fileName: string;
  mimeType: string;
  note: string | null;
  capturedBy: string | null;
  capturedAt: string;
  logDate: string | null;
}
export interface ActivityPhotos { before: ActivityPhotoMeta[]; after: ActivityPhotoMeta[] }

export const CARRIED_FORWARD_NOTE = "Carried forward from previous After";

export const getActivityPhotos = (rungId: number, date?: string): Promise<ActivityPhotos> =>
  getJson(`/api/dependency-activity-assignment/${rungId}/photos${date ? `?date=${date}` : ""}`, "Couldn't load the photos.");

/** Day 1's After photos become day 2's Before (server-side, idempotent). */
export const carryForwardPhotos = (rungId: number) =>
  send<{ carried: number }>("POST", `/api/dependency-activity-assignment/${rungId}/photos/carry-forward`, {}, "Couldn't carry the photos forward.");

export const getActivityPhoto = (rungId: number, photoId: number): Promise<{ fileName: string; mimeType: string; dataBase64: string }> =>
  getJson(`/api/dependency-activity-assignment/${rungId}/photos/${photoId}`, "Couldn't load the photo.");

export const uploadActivityPhoto = (rungId: number, phase: PhotoPhase, uri: string, note?: string) => {
  const form = new FormData();
  form.append("file", filePart(uri, `${phase}-${Date.now()}.jpg`));
  form.append("phase", phase);
  if (note) form.append("note", note);
  return upload<{ id: number }>(`/api/dependency-activity-assignment/${rungId}/photos`, form, "Upload failed");
};

export const deleteActivityPhoto = (rungId: number, photoId: number) =>
  send("DELETE", `/api/dependency-activity-assignment/${rungId}/photos/${photoId}`, undefined, "Couldn't delete the photo.");

// ── Daily log, history ───────────────────────────────────────────────────────────────────────────

export interface DailyLogEntry {
  id: number;
  logDate: string;
  progressPercent: number | null;
  remarks: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
  photoCount: number;
}
export const getDailyLog = (rungId: number): Promise<DailyLogEntry[]> =>
  getJson(`/api/dependency-activity-assignment/${rungId}/daily-log`, "Couldn't load the daily log.");
export const deleteDailyLogEntry = (rungId: number, logId: number) =>
  send("DELETE", `/api/dependency-activity-assignment/${rungId}/daily-log/${logId}`, undefined, "Couldn't delete the entry.");

export interface AssignmentAttempt {
  assignmentId: number;
  attemptNo: number;
  isCurrent: boolean;
  status: AssignmentStatus;
  startDate: string | null;
  endDate: string | null;
  reworkReason: string | null;
  reworkSource: "QC" | "APPROVAL" | null;
  engineerNames: string | null;
}
export const getAssignmentAttempts = (rungId: number): Promise<AssignmentAttempt[]> =>
  getJson(`/api/dependency-activity-assignment/${rungId}/attempts`, "Couldn't load the history.");

// ── Attendance ───────────────────────────────────────────────────────────────────────────────────

export type AttendanceStatus = "P" | "A" | "H";
export interface AttendanceRow {
  workerId: number;
  workerName: string;
  skillType: string;
  contractorName: string | null;
  /** null = never saved for this day (the "Present" shown is only a default). */
  attendanceId?: number | null;
  status: AttendanceStatus | null;
}
export interface WorkerResult { id: number; name: string; skillType: string; contractorName: string | null }

export const getAttendance = (rungId: number, date: string): Promise<AttendanceRow[]> =>
  getJson(`/api/worker-attendance/attendance?rungId=${rungId}&date=${date}`, "Couldn't load the attendance.");
export const saveAttendance = (rungId: number, date: string, entries: { workerId: number; status: AttendanceStatus }[]) =>
  send("POST", "/api/worker-attendance/attendance", { rungId, date, entries }, "Couldn't save the attendance.");
export const removeFromRoster = (rungId: number, workerId: number) =>
  send("DELETE", `/api/worker-attendance/roster/${rungId}/${workerId}`, undefined, "Couldn't remove the worker.");
export const addToRoster = (rungId: number, workerIds: number[]) =>
  send("POST", `/api/worker-attendance/roster/${rungId}`, { workerIds }, "Couldn't add the workers.");
export const searchWorkers = (search: string): Promise<WorkerResult[]> =>
  getJson(`/api/worker-attendance/workers${search ? `?search=${encodeURIComponent(search)}` : ""}`, "Couldn't search the workers.");

// Attendance page (same endpoints as the web's src/api/workerAttendanceApi.ts + enterpriseApi.ts).
export interface AttendanceActivityOption {
  rungId: number;
  sequenceNo: number;
  activityName: string;
  alias: string;
  projectId: number;
  towerName: string | null;
  floor: string | null;
  flatName: string | null;
  roomName: string | null;
  label: string;
  rosterCount: number;
}
export interface AttendanceReportRow {
  id: number;
  date: string;
  status: AttendanceStatus;
  workerId: number;
  workerName: string;
  contractorName: string | null;
  activityId: number;
  activityLabel: string;
  projectName: string | null;
}
export interface WorkerCalendar {
  worker: { id: number; name: string; companyName: string | null };
  days: { id: number; date: string; status: AttendanceStatus; remarks: string | null; activityLabel: string | null; projectName: string | null }[];
}

export const getEnterpriseCompanies = (): Promise<{ id: number; label: string }[]> =>
  getJson("/api/enterprises/options?business_type=C", "Couldn't load the companies.");
/** Projects, optionally only those belonging/tagged to one company (server-side, incl. ProjectCompanies tags). */
export const getEnterpriseProjects = (companyId?: number | null): Promise<{ id: number; label: string }[]> =>
  getJson(`/api/enterprises/options?business_type=P${companyId ? `&enterprise_id=${companyId}` : ""}`, "Couldn't load the projects.");
/** Contractor account heads — for registering a new worker. */
export const getContractorOptions = async (): Promise<{ id: number; label: string }[]> => {
  const body = await getJson<unknown>("/api/account-head/options?type=C", "Couldn't load the contractors.").catch(() => []);
  return Array.isArray(body) ? body : [];
};
export const createWorker = (payload: { name: string; contractorId: number; aadhaarNo: string }): Promise<{ id: number; existed: boolean }> =>
  send("POST", "/api/worker-attendance/workers", payload, "Couldn't register the worker.");
export const getAttendanceActivities = (projectId: number): Promise<AttendanceActivityOption[]> =>
  getJson(`/api/worker-attendance/activities?projectId=${projectId}`, "Couldn't load the activities.");
export const getAttendanceReport = (f: { companyId?: number; projectId?: number; dateFrom?: string } = {}): Promise<AttendanceReportRow[]> => {
  const qs = new URLSearchParams();
  if (f.companyId) qs.set("companyId", String(f.companyId));
  if (f.projectId) qs.set("projectId", String(f.projectId));
  if (f.dateFrom) qs.set("dateFrom", f.dateFrom);
  return getJson(`/api/worker-attendance/report?${qs}`, "Couldn't load the attendance log.");
};
export const getWorkerCalendar = (workerId: number, month: string): Promise<WorkerCalendar> =>
  getJson(`/api/worker-attendance/workers/${workerId}/calendar?month=${month}`, "Couldn't load the attendance record.");

// ── Amendment (activities sent back for rework) ──────────────────────────────────────────────────

export interface AmendmentRecord {
  assignmentId: number;
  rungId: number;
  attemptNo: number;
  status: AssignmentStatus;
  reworkReason: string | null;
  reworkSource: "QC" | "APPROVAL" | null;
  updatedAt: string;
  sequenceNo: number;
  activityName: string;
  alias: string;
  workType: "INTERNAL" | "EXTERNAL";
  projectName: string | null;
  scopePath: string;
  flatName?: string | null;
  roomName?: string | null;
  storey?: string | null;
  engineerNames: string | null;
  currentStatus: AssignmentStatus | null;
  currentAttemptNo: number | null;
}
export const getAmendments = (): Promise<AmendmentRecord[]> =>
  getJson("/api/dependency-activity-assignment/amendments", "Couldn't load the amendments.");

// ── Comments ─────────────────────────────────────────────────────────────────────────────────────

export interface ActivityComment {
  id: number | null;
  clientId: string | null;
  authorUserId: number;
  authorName: string;
  body: string;
  createdAt: string;
}
/** The newest page, or (with afterId) everything newer than that id. Polled — the phone doesn't hold a socket. */
export const getComments = (rungId: number, afterId?: number): Promise<{ messages: ActivityComment[]; hasMore: boolean }> =>
  getJson(`/api/activity-comments/${rungId}${afterId ? `?afterId=${afterId}` : ""}`, "Couldn't load the comments.");
export const postComment = (rungId: number, body: string, clientId: string) =>
  send<{ message: ActivityComment }>("POST", `/api/activity-comments/${rungId}`, { body, clientId }, "Couldn't send.");

// ── Quality Check history ────────────────────────────────────────────────────────────────────────

export interface QcHistoryEntry {
  id: number;
  decision: "APPROVED" | "REWORK";
  remarks: string | null;
  qcAt: string;
  qcBy: string | null;
  checks: { fieldName: string; passed: boolean; rating: QcRating | null; note: string | null }[];
}
export const getQcHistory = (rungId: number): Promise<QcHistoryEntry[]> =>
  getJson(`/api/dependency-activity-assignment/qc/${rungId}/history`, "Couldn't load the Quality Check history.");

// ── Work Allocation ──────────────────────────────────────────────────────────────────────────────

export interface Person { id: number; name: string }
export interface Contractor { id: number; name: string }
export interface ApprovalLevel { id: string; label: string; userIds: number[]; mode: "all" | "any" }
export type SourceType = "CONTRACTOR" | "DEVELOPER";

export const getEngineers = (): Promise<Person[]> =>
  getJson("/api/dependency-activity-assignment/engineers", "Couldn't load the people.");
export const getProjectContractors = (projectId: number): Promise<Contractor[]> =>
  getJson(`/api/dependency-activity-assignment/contractors?projectId=${projectId}`, "Couldn't load the contractors.");

export interface AllocationPayload {
  engineerIds: number[];
  qcUserIds: number[];
  approvalLevels: ApprovalLevel[];
  startDate: string | null;
  days: number | null;
  endDate: string | null;
  labourSource: SourceType | null;
  materialSource: SourceType | null;
  labourContractorId: number | null;
  materialContractorId: number | null;
  description: string | null;
  remarks: string | null;
  priority: AssignmentPriority | null;
  materials: { itemId: string; quantity: number }[];
  checkpoints: RungCheckpoint[];
}
export const saveAllocation = (rungId: number, payload: AllocationPayload) =>
  send("POST", `/api/dependency-activity-assignment/${rungId}`, payload, "Couldn't save the allocation.");

// ── Dependency Management: chains, project by project ───────────────────────────────────────────

export interface DependencyChain {
  id: number;
  alias: string;
  workType: "INTERNAL" | "EXTERNAL" | string;
  projectId: number;
  projectName: string | null;
  scopePath: string;
  activityCount: number;
}

/** One project's chains, paged; the activities of a chain load separately when it is opened. */
export const getDependencyChains = ({ projectId, search, page = 1, limit = 30 }: { projectId: number; search?: string; page?: number; limit?: number }): Promise<DependencyChain[]> => {
  const qs = new URLSearchParams({ projectId: String(projectId), page: String(page), limit: String(limit), withActivities: "0" });
  if (search) qs.set("search", search);
  return getJson(`/api/dependency-master?${qs}`, "Couldn't load the dependency chains.");
};

/** Every activity of one chain, with its current status. */
export const getChainActivities = (dependencyMasterId: number): Promise<ActivityAssignment[]> =>
  getJson(`/api/dependency-activity-assignment?dependencyMasterId=${dependencyMasterId}&limit=300`, "Failed to load the chain's activities");

// ── Work Transfer ────────────────────────────────────────────────────────────────────────────────

export interface TransferCandidate {
  assignmentId: number;
  rungId: number;
  status: AssignmentStatus;
  progressPercent: number;
  startDate: string | null;
  endDate: string | null;
  activityName: string;
  projectId: number;
  projectName: string | null;
  scopePath: string;
  engineerNames: string | null;
}

export interface TransferPage {
  rows: TransferCandidate[];
  total: number;
  /** Counts across ALL of the engineer's transferable work (ignores the project/search filter). */
  projects: { id: number; name: string | null; count: number }[];
}

/** One page of the activities an engineer still holds (Allocated / In Progress / Hold / Rework) — finished work can't move. */
export const getTransferCandidates = ({ engineerId, page, limit = 40, projectId, search }: { engineerId: number; page: number; limit?: number; projectId?: number | null; search?: string }): Promise<TransferPage> => {
  const qs = new URLSearchParams({ engineerId: String(engineerId), page: String(page), limit: String(limit) });
  if (projectId) qs.set("projectId", String(projectId));
  if (search) qs.set("search", search);
  return getJson(`/api/dependency-activity-assignment/transfer/candidates?${qs}`, "Failed to load the engineer's activities");
};

/** Every id matching the current filter, for "Select all" (the list only holds the pages loaded so far). */
export const getTransferCandidateIds = async ({ engineerId, projectId, search }: { engineerId: number; projectId?: number | null; search?: string }): Promise<number[]> => {
  const qs = new URLSearchParams({ engineerId: String(engineerId) });
  if (projectId) qs.set("projectId", String(projectId));
  if (search) qs.set("search", search);
  return (await getJson<{ ids: number[] }>(`/api/dependency-activity-assignment/transfer/candidates/ids?${qs}`, "Couldn't select all.")).ids;
};

export const transferWork = (payload: { fromEngineerId: number; toEngineerId: number; assignmentIds: number[]; remarks?: string }) =>
  send<{ success: boolean; transferred: number }>("POST", "/api/dependency-activity-assignment/transfer", payload, "Transfer failed");

// ── Profile ──────────────────────────────────────────────────────────────────────────────────────

export interface MyProfile { id: number; name: string; email: string; roleName: string | null; created_datetime: string | null }
export const getMyProfile = (userId: string | number): Promise<MyProfile> =>
  getJson(`/api/user-profile/${userId}/profile`, "Couldn't load your profile.");
export const changeMyPassword = (userId: string | number, current_password: string, new_password: string) =>
  send("POST", `/api/user-profile/${userId}/change-password`, { current_password, new_password }, "Couldn't change the password.");

// ── Auto Name lookup: server-side word search over every activity ─────────────────────────────────

/** Activities matching every word of `search` (flat, room, activity, chain, project, engineer) — the same
 *  Auto Name search the web's Work Allocation / Reporting pages use. */
export const searchActivitiesByAutoName = (search: string, limit = 25): Promise<ActivityAssignment[]> =>
  getActivityAssignments({ search, limit });

// ── DPR Tag Master ───────────────────────────────────────────────────────────────────────────────

export interface DprTag { id: number; tagName: string; isActive: boolean; activityCount: number; createdBy?: string | null }
export const getDprTags = (): Promise<DprTag[]> => getJson("/api/dpr-tag-master", "Couldn't load the tags.");
export const createDprTag = (tagName: string) => send<{ id: number }>("POST", "/api/dpr-tag-master", { tagName }, "Couldn't add the tag.");
export const updateDprTag = (id: number, data: { tagName: string; isActive: boolean }) => send("PUT", `/api/dpr-tag-master/${id}`, data, "Couldn't update the tag.");
/** Tag one reported activity. A new name is added to the DPR Tag Master; blank clears the activity's own tag. */
export const setActivityTag = (rungId: number, tagName: string) =>
  send<{ tagId: number | null }>("PUT", `/api/dependency-activity-assignment/${rungId}/tag`, { tagName }, "Couldn't save the tag.");

export const deleteDprTag = async (id: number) => {
  const res = await fetchWithAuth(`/api/dpr-tag-master/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || "Couldn't delete the tag.");
  }
};

// ── Reports: User-Wise Daily Work and Tag-Wise (same endpoints as the web Reports page) ─────────────

export interface DailyWorkRow {
  logId: number;
  tagName?: string | null;
  userId: number;
  userName: string | null;
  logDate: string;
  rungId: number;
  chain: string | null;
  projectName: string | null;
  location: string | null;
  flatName: string | null;
  roomName: string | null;
  storey: string | null;
  activityName: string | null;
  status: AssignmentStatus;
  progressPercent: number | null;
  progressMade: number | null;
  startDate: string | null;
  endDate: string | null;
  attemptNo: number | null;
  qcStatus: "APPROVED" | "REWORK" | null;
}

export interface DailyWorkFilters { projectId?: number[]; userId?: number[]; tagId?: number[]; date?: string; page?: number; limit?: number }

/** One page of the user-wise (`kind` "user") or tag-wise ("tag") daily work report. */
export const getDailyWorkReport = async (kind: "user" | "tag", f: DailyWorkFilters): Promise<{ rows: DailyWorkRow[]; total: number }> => {
  const qs = new URLSearchParams({ page: String(f.page ?? 1), limit: String(f.limit ?? 25) });
  if (f.projectId?.length) qs.set("projectId", f.projectId.join(","));
  if (f.userId?.length) qs.set("userId", f.userId.join(","));
  if (f.tagId?.length) qs.set("tagId", f.tagId.join(","));
  if (f.date) qs.set("date", f.date);
  const body = await getJson<{ data?: DailyWorkRow[]; rows?: DailyWorkRow[]; total?: number } | DailyWorkRow[]>(
    `/api/civilworkdpr-reports/${kind === "tag" ? "tag-wise" : "user-daily-work"}?${qs}`,
    "Couldn't load the report.",
  );
  if (Array.isArray(body)) return { rows: body, total: body.length };
  const rows = body.data ?? body.rows ?? [];
  return { rows, total: body.total ?? rows.length };
};
