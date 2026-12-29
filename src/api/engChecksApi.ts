import { fetchWithAuth } from "@/lib/fetchWithAuth";

// Engineering checks (backend/routes/engChecks.js, migration 795): quality checks done on an approved BOQ's activity
// lines — Check Master (the checks), the activity setup (which checks, in order, per unit or whole line), the Checking
// page (units and their checks), material used per unit, and the read-only summary Civil Work DPR shows.
const BASE = "/api/eng-checks";

async function handle<T = unknown>(res: Response): Promise<T> {
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    // no JSON body — fall back to the status below
  }
  if (!res.ok) throw new Error(data?.error || data?.message || `HTTP ${res.status}`);
  return data as T;
}
const send = (url: string, method: string, body?: unknown) =>
  fetchWithAuth(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).then((r) => handle<any>(r));

// ── Definitions ──────────────────────────────────────────────────────────────────────────────────────────────────────
export type FieldKind = "number" | "text" | "date" | "choice" | "passfail";
export interface CheckField {
  key: string;
  label: string;
  kind: FieldKind;
  unit?: string;
  options?: string[];
  required: boolean;
}
export interface CheckFileSlot {
  key: string;
  label: string;
  accept: "image" | "any";
  required: boolean;
}
export interface CheckType {
  id: number;
  name: string;
  description: string | null;
  fields: CheckField[];
  files: CheckFileSlot[];
  isActive: boolean;
  activityCount: number;
  checkCount: number;
}
export type CheckTypeInput = Pick<CheckType, "name" | "description" | "fields" | "files" | "isActive">;

export const FIELD_KIND_LABEL: Record<FieldKind, string> = {
  number: "Number",
  text: "Text",
  date: "Date",
  choice: "Choice",
  passfail: "Pass / Fail",
};

export const getCheckTypes = (): Promise<CheckType[]> => fetchWithAuth(`${BASE}/types`).then((r) => handle<CheckType[]>(r));
export const addCheckType = (body: CheckTypeInput) => send(`${BASE}/types`, "POST", body);
export const updateCheckType = (id: number, body: CheckTypeInput) => send(`${BASE}/types/${id}`, "PUT", body);
export const deleteCheckType = (id: number) => send(`${BASE}/types/${id}`, "DELETE");

// ── Activity setup ───────────────────────────────────────────────────────────────────────────────────────────────────
export interface ActivityCheckLink {
  linkId: number;
  checkTypeId: number;
  sortOrder: number;
  name: string;
  isActive: boolean;
  readings: number;
  fileSlots: number;
}
export interface ActivityCheckSetup {
  unitName: string | null;
  checks: ActivityCheckLink[];
}
export const getActivityChecks = (activityId: number): Promise<ActivityCheckSetup> =>
  fetchWithAuth(`${BASE}/activity/${activityId}`).then((r) => handle<ActivityCheckSetup>(r));
export const saveActivityChecks = (activityId: number, unitName: string | null, checkTypeIds: number[]) =>
  send(`${BASE}/activity/${activityId}`, "PUT", { unitName, checkTypeIds });

// ── Checking ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface BoqLineSummary {
  activityId: number;
  activityName: string;
  quantity: number;
  uom: string | null;
  unitName: string | null;
  checkTypes: number;
  units: number;
  approved: number;
  pending: number;
  rejected: number;
}
export interface CheckBoq {
  boqId: number;
  boqNo: string;
  boqDate: string | null;
  projectId: number;
  projectName: string | null;
  blockName: string | null;
  floorNo: string | null;
  lines: BoqLineSummary[];
}
export const getCheckBoqs = (): Promise<CheckBoq[]> => fetchWithAuth(`${BASE}/boqs`).then((r) => handle<CheckBoq[]>(r));

export type CheckStatus = "Draft" | "Pending" | "Approved" | "Rejected";
export interface UnitCheckCell {
  id: number;
  status: CheckStatus;
  outcome: "Rejected" | "Revision" | null;
  checkDate: string;
  fileCount: number;
}
export interface LineCheck {
  linkId: number;
  checkTypeId: number;
  sortOrder: number;
  name: string;
  isActive: boolean;
  fields: CheckField[];
  files: CheckFileSlot[];
}
export interface CheckUnit {
  id: number;
  unitNo: number;
  label: string;
  /** The BOQ breakdown type this unit belongs to, and its number within it; null when made from the line quantity. */
  type: string | null;
  typeNo: number | null;
  beyondBoq: boolean;
  materialCount: number;
  checks: Record<number, UnitCheckCell>;
}
export interface LineDetail {
  boq: { boqId: number; boqNo: string; boqDate: string | null; status: string; projectId: number; projectName: string | null; blockName: string | null; floorNo: string | null };
  line: { activityId: number; activityName: string; quantity: number; uom: string | null; unitName: string | null; breakdown: { type: string; count: number }[] };
  checks: LineCheck[];
  units: CheckUnit[];
  note: string | null;
}
export const getLine = (boqId: number, activityId: number): Promise<LineDetail> =>
  fetchWithAuth(`${BASE}/boq/${boqId}/line/${activityId}`).then((r) => handle<LineDetail>(r));

export type CheckValues = Record<string, string | number>;
export interface CheckFile {
  id: number;
  slotKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedBy: string | null;
  uploadedAt: string;
}
export interface CheckHistory {
  level: number;
  by: string | null;
  status: string;
  note: string | null;
  at: string;
}
export interface CheckRecord {
  id: number;
  unitId: number;
  checkTypeId: number;
  values: CheckValues;
  checkDate: string;
  remarks: string | null;
  status: CheckStatus;
  outcome: "Rejected" | "Revision" | null;
  createdBy: string | null;
  createdAt: string;
  updatedBy: string | null;
  updatedAt: string | null;
  files: CheckFile[];
  history: CheckHistory[];
}
export interface CheckInput {
  checkDate: string;
  values: CheckValues;
  remarks: string | null;
}
export const getCheck = (id: number): Promise<CheckRecord> => fetchWithAuth(`${BASE}/checks/${id}`).then((r) => handle<CheckRecord>(r));
export const createCheck = (unitId: number, checkTypeId: number, body: CheckInput): Promise<{ id: number }> =>
  send(`${BASE}/checks`, "POST", { unitId, checkTypeId, ...body });
export const updateCheck = (id: number, body: CheckInput) => send(`${BASE}/checks/${id}`, "PUT", body);
export const deleteCheck = (id: number) => send(`${BASE}/checks/${id}`, "DELETE");
export const submitCheck = (id: number) => send(`${BASE}/checks/${id}/submit`, "PUT", {});
export const approveCheck = (id: number) => send(`${BASE}/${id}/approve`, "PUT", {});
export const rejectCheck = (id: number, note: string) => send(`${BASE}/${id}/reject`, "PUT", { note });
export const reviseCheck = (id: number, note: string) => send(`${BASE}/${id}/revision`, "PUT", { note });

export const uploadCheckFile = (id: number, slotKey: string, file: File) => {
  const form = new FormData();
  form.append("slotKey", slotKey);
  form.append("file", file);
  return fetchWithAuth(`${BASE}/checks/${id}/files`, { method: "POST", body: form }).then((r) => handle<{ id: number }>(r));
};
export const deleteCheckFile = (fileId: number) => send(`${BASE}/files/${fileId}`, "DELETE");
/** The file's bytes as an object URL (the route needs the sign-in header, so a plain <img src> can't load it). */
export const checkFileUrl = async (fileId: number): Promise<string> => {
  const res = await fetchWithAuth(`${BASE}/files/${fileId}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return URL.createObjectURL(await res.blob());
};

// ── Material (reference only) ────────────────────────────────────────────────────────────────────────────────────────
export interface UnitMaterial {
  id: number;
  itemId: string;
  itemName: string;
  uom: string | null;
  quantity: number;
  issueItemId: number | null;
  issueNo: string | null;
  issueDate: string | null;
  remarks: string | null;
  createdBy: string | null;
  createdAt: string;
}
export interface PlannedMaterial {
  itemId: string;
  itemName: string;
  uom: string | null;
  planned: number;
  recorded: number;
}
export interface IssueLine {
  issueItemId: number;
  itemId: string;
  quantity: number;
  uom: string | null;
  issueNo: string | null;
  issueDate: string | null;
}
export interface UnitMaterials {
  unit: { id: number; label: string };
  materials: UnitMaterial[];
  planned: PlannedMaterial[];
  issues: IssueLine[];
}
export const getUnitMaterials = (unitId: number): Promise<UnitMaterials> =>
  fetchWithAuth(`${BASE}/units/${unitId}/materials`).then((r) => handle<UnitMaterials>(r));
export const addUnitMaterial = (unitId: number, body: { itemId: string; quantity: number; issueItemId: number | null; remarks: string | null }) =>
  send(`${BASE}/units/${unitId}/materials`, "POST", body);
export const deleteUnitMaterial = (id: number) => send(`${BASE}/materials/${id}`, "DELETE");

// ── Civil Work DPR summary ───────────────────────────────────────────────────────────────────────────────────────────
export interface CheckSummaryLine {
  boqId: number;
  boqNo: string;
  projectName: string | null;
  blockName: string | null;
  floorNo: string | null;
  activityId: number;
  activityName: string;
  units: number;
  checks: { checkTypeId: number; name: string; approved: number; pending: number; sentBack: number }[];
}
export const getCheckSummary = (projectId?: number | null, blockId?: number | null, floorNo?: string | number | null): Promise<CheckSummaryLine[]> => {
  const q = new URLSearchParams();
  if (projectId) q.set("projectId", String(projectId));
  if (blockId) q.set("blockId", String(blockId));
  if (floorNo !== undefined && floorNo !== null && floorNo !== "") q.set("floorNo", String(floorNo));
  return fetchWithAuth(`${BASE}/summary?${q}`).then((r) => handle<CheckSummaryLine[]>(r));
};

/** A unit's check in words for its cell: what state it is in, and whether it can be started yet. */
export function cellState(cell: UnitCheckCell | undefined, prevApproved: boolean): { word: string; tone: "done" | "waiting" | "moving" | "stopped" | "draft" | "none" } {
  if (cell) {
    if (cell.status === "Approved") return { word: "Approved", tone: "done" };
    if (cell.status === "Pending") return { word: "Pending", tone: "waiting" };
    if (cell.status === "Rejected") return { word: cell.outcome === "Revision" ? "Revision" : "Rejected", tone: "stopped" };
    return { word: "Draft", tone: "moving" };
  }
  return prevApproved ? { word: "Open", tone: "draft" } : { word: "Locked", tone: "none" };
}

// ── Work Types (migration 796) ───────────────────────────────────────────────────────────────────────────────────────
/** A type an activity's BOQ line can be broken down into ("Pile 600 mm dia, 17 m"). */
export interface WorkType {
  id: number;
  activityId: number;
  activityName: string | null;
  name: string;
  description: string | null;
  isActive: boolean;
}
export type WorkTypeInput = Pick<WorkType, "activityId" | "name" | "description" | "isActive">;
export const getWorkTypes = (activityId?: number): Promise<WorkType[]> =>
  fetchWithAuth(`${BASE}/work-types${activityId ? `?activityId=${activityId}` : ""}`).then((r) => handle<WorkType[]>(r));
export const addWorkType = (body: WorkTypeInput) => send(`${BASE}/work-types`, "POST", body);
export const updateWorkType = (id: number, body: WorkTypeInput) => send(`${BASE}/work-types/${id}`, "PUT", body);
export const deleteWorkType = (id: number) => send(`${BASE}/work-types/${id}`, "DELETE");
