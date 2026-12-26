import type { DeductionCategory } from "@/api/payrollRunApi";
import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/employee-master";

export interface EmployeeRow {
  EmployeeId: number;
  EmployeeCode: string;
  EmployeeName: string;
  PhotoBase64: string | null;
  DateOfBirth: string | null;
  Gender: string | null;
  Mobile: string | null;
  Email: string | null;
  Address: string | null;
  EmergencyContactName: string | null;
  EmergencyContactPhone: string | null;
  JoiningDate: string | null;
  ConfirmationDate: string | null;
  CompanyId: number | null;
  CompanyName: string | null;
  Department: string | null;
  Designation: string | null;
  BranchLocation: string | null;
  /** Comma-separated ids and the matching names of every Work Location the employee is tagged to. */
  WorkLocationIds: string | null;
  VisitLocationIds: string | null;
  VisitLocationNames: string | null;
  WorkLocationNames: string | null;
  ReportingManagerId: number | null;
  ReportingManagerName: string | null;
  OnProbation?: boolean;
  ProbationUntil?: string | null;
  EmploymentType: string | null;
  WeekOffDays?: string | null;
  FlexibleWeekOff?: boolean | null;
  PunchOutAtVisit?: boolean | null;
  ShiftId?: number | null;
  GradeLevel: string | null;
  CostCenterId: number | null;
  CostCenterName: string | null;
  CandidateId: number | null;
  CandidateCode: string | null;
  CandidateName: string | null;
  BankName: string | null;
  BankAccountNumber: string | null;
  BankIFSC: string | null;
  PAN: string | null;
  Aadhaar: string | null;
  UAN: string | null;
  ESICNumber: string | null;
  PFNumber: string | null;
  NomineeName: string | null;
  NomineeRelationship: string | null;
  NomineeContact: string | null;
  CTCAmount: number | null;
  CTCFrequency: "Annual" | "Monthly" | null;
  SalaryStructureCode: string | null;
  IsActive: boolean;
  DocumentCount: number;
  FaceStatus?: string | null;
  CreatedBy: string | null;
  CreatedAt: string;
  UpdatedBy: string | null;
  UpdatedAt: string | null;
}

export interface EmployeePayload {
  EmployeeCode: string;
  EmployeeName: string;
  PhotoBase64?: string | null;
  DateOfBirth?: string | null;
  Gender?: string | null;
  Mobile?: string | null;
  Email?: string | null;
  Address?: string | null;
  EmergencyContactName?: string | null;
  EmergencyContactPhone?: string | null;
  JoiningDate?: string | null;
  ConfirmationDate?: string | null;
  CompanyId?: number | null;
  Department?: string | null;
  Designation?: string | null;
  BranchLocation?: string | null;
  WorkLocationIds?: number[];
  VisitLocationIds?: number[];
  ReportingManagerId?: number | null;
  EmploymentType?: string | null;
  WeekOffDays?: number[];
  FlexibleWeekOff?: boolean;
  PunchOutAtVisit?: boolean;
  ShiftId?: number | null;
  GradeLevel?: string | null;
  CostCenterId?: number | null;
  CandidateId?: number | null;
  BankName?: string | null;
  BankAccountNumber?: string | null;
  BankIFSC?: string | null;
  PAN?: string | null;
  Aadhaar?: string | null;
  UAN?: string | null;
  ESICNumber?: string | null;
  PFNumber?: string | null;
  NomineeName?: string | null;
  NomineeRelationship?: string | null;
  NomineeContact?: string | null;
  CTCAmount?: number | null;
  CTCFrequency?: "Annual" | "Monthly" | null;
  SalaryStructureCode?: string | null;
  IsActive?: boolean;
}

export interface EmployeeDocument {
  AttachmentId: number;
  EmployeeId: number;
  DocType: string;
  FileName: string;
  MimeType: string;
  FileSize: number;
  UploadedBy: string | null;
  UploadedAt: string;
}

async function handle<T = unknown>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data as T;
}

/** One page of employees (server-side search / company / Active-Inactive / sort) with the stats strip and company counts. */
export interface EmployeePage {
  rows: EmployeeRow[]; total: number; page: number; pageSize: number; counts: { active: number; inactive: number; all: number };
  stats: { total: number; active: number; inactive: number; departments: number; withCtc: number }; companies: [string, number][];
}
export const getEmployeesPage = async (p: { page: number; search: string; status: string; sortKey: string | null; sortDir: string }, company: string): Promise<EmployeePage> => {
  const q = new URLSearchParams({ page: String(p.page), pageSize: "20", status: p.status, ...(p.search ? { q: p.search } : {}),
    ...(p.sortKey ? { sort: p.sortKey, dir: p.sortDir } : {}), ...(company ? { company } : {}) });
  return handle(await fetchWithAuth(`${BASE}?${q.toString()}`));
};
export const getEmployees = async (): Promise<EmployeeRow[]> => {
  const res = await fetchWithAuth(BASE);
  return handle(res);
};

export const getEmployeeOptions = async (): Promise<
  { id: number; label: string; code: string }[]
> => {
  const res = await fetchWithAuth(`${BASE}/options`);
  return handle(res);
};

/** The Employee ID the next employee of this company will get (company prefix + number, e.g. DELREA001). Preview only. */
export const getNextEmployeeCode = async (companyId: string | number): Promise<{ code: string }> => {
  const res = await fetchWithAuth(`${BASE}/next-code?companyId=${encodeURIComponent(String(companyId))}`);
  return handle(res);
};

export const addEmployee = async (payload: EmployeePayload) => {
  const res = await fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handle<{ message: string; id: number; code?: string }>(res);
};

export const updateEmployee = async (id: number, payload: EmployeePayload) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handle<{ message: string }>(res);
};

export const deleteEmployee = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" });
  return handle<{ message: string }>(res);
};

export const getEmployeeDocuments = (employeeId: number) =>
  fetchWithAuth(`${BASE}/${employeeId}/documents`).then((r) =>
    handle<EmployeeDocument[]>(r),
  );

export const uploadEmployeeDocument = (
  employeeId: number,
  file: File,
  docType: string,
) => {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("docType", docType);
  return fetchWithAuth(`${BASE}/${employeeId}/documents`, {
    method: "POST",
    body: formData,
  }).then((r) => handle<{ attachmentId: number; fileName: string }>(r));
};

export const deleteEmployeeDocument = (attachmentId: number) =>
  fetchWithAuth(`${BASE}/document/${attachmentId}`, { method: "DELETE" }).then(
    (r) => handle<{ message: string }>(r),
  );

export const employeeDocumentUrl = (attachmentId: number) =>
  `${BASE}/document/${attachmentId}`;

export interface EmployeeCompanyOption {
  id: number;
  label: string;
}

// Same /api/enterprises/options?business_type=C source Bank/Card/Cheque
// Master already use for their Company pickers.
export const getEmployeeCompanyOptions = async (): Promise<EmployeeCompanyOption[]> => {
  const res = await fetchWithAuth("/api/enterprises/options?business_type=C");
  return handle(res);
};

export interface SalaryBreakupLine {
  DeductionAdditionId: number;
  HeadCode: string;
  HeadName: string;
  HeadType: string;
  Calculation: string;
  Amount: number;
}

export interface SalaryBreakupTotals {
  AnnualCTC: number;
  MonthlyCTC: number;
  GrossSalary: number;
  TotalEmployeeDeduction: number;
  NetSalary: number;
  TotalEmployerContribution: number;
  TotalCTC: number;
}

export interface SalaryBreakupResult {
  EmployeeId: number;
  EmployeeName: string;
  SalaryStructureId: number;
  SalaryStructureName: string;
  SalaryStructureVersion: number;
  valid: boolean;
  errors: { message: string }[];
  /** The structure doesn't add up to the CTC (over = pays more). */
  warnings?: { over: boolean; message: string }[];
  lines: SalaryBreakupLine[];
  totals: SalaryBreakupTotals | null;
}

// Spec 6's "Employee Salary Details" -- ad-hoc calculated breakup for one
// employee using their own CTC + assigned Salary Structure, no payroll
// run required.
export const getEmployeeSalaryBreakup = async (employeeId: number, asOfDate?: string): Promise<SalaryBreakupResult> => {
  const qs = asOfDate ? `?asOfDate=${encodeURIComponent(asOfDate)}` : "";
  const res = await fetchWithAuth(`${BASE}/${employeeId}/salary-breakup${qs}`);
  return handle(res);
};

// ── Face registration (HR) ───────────────────────────────────────────────────
export interface FaceTemplateRow { FaceTemplateId: number; Status: string; Source?: string; ProfileScore?: number | null; HasReviewPhoto?: boolean; DecidedAt?: string | null; DecidedByName?: string | null; SampleCount: number; QualityScore: number | null; ModelVersion: string; EnrolledAt: string;
  RevokedAt: string | null; RevokeReason: string | null; EnrolledByName: string | null; RevokedByName: string | null }
export interface FaceCheckRow { Purpose: string; Result: string; Stage: string | null; Score: number | null; Reason: string | null; DistanceM: number | null; AccuracyM: number | null; LocationName: string | null; CreatedAt: string }
export interface FaceStatus { configured: boolean; faceRequired: boolean; geofenceRequired: boolean; active: FaceTemplateRow | null; pending: FaceTemplateRow | null; history: FaceTemplateRow[];
  recent: FaceCheckRow[]; locations: { LocationName: string; RadiusMeters: number }[]; exempt: boolean; exemptReason: string | null }
async function faceCall<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetchWithAuth(`${BASE}${path}`, init ? { ...init, headers: { "Content-Type": "application/json" } } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  return data as T;
}
export const getFaceStatus = (id: number) => faceCall<FaceStatus>(`/${id}/face`);
export const enrollFace = (id: number, photos: string[]) => faceCall<{ message: string }>(`/${id}/face/enroll`, { method: "POST", body: JSON.stringify({ photos, consent: true }) });
export const revokeFace = (id: number, reason: string) => faceCall<{ message: string }>(`/${id}/face/revoke`, { method: "POST", body: JSON.stringify({ reason }) });
export const setFaceExempt = (id: number, exempt: boolean, reason: string) => faceCall<{ message: string }>(`/${id}/face/exempt`, { method: "PUT", body: JSON.stringify({ exempt, reason }) });
export const getFaceReviewPhoto = (id: number, tid: number) => faceCall<{ photo: string }>(`/${id}/face/review-photo/${tid}`);
export const approveFace = (id: number, templateId: number) => faceCall<{ message: string }>(`/${id}/face/approve`, { method: "POST", body: JSON.stringify({ templateId }) });
export const rejectFace = (id: number, templateId: number, reason: string) => faceCall<{ message: string }>(`/${id}/face/reject`, { method: "POST", body: JSON.stringify({ templateId, reason }) });

// ── Where the employee is now (Super Admin only) ──
export interface EmployeeLiveLocation {
  status: "Not on duty" | "On duty" | "Punched out";
  message?: string;
  punchIn?: string | null; punchOut?: string | null;
  location?: { lat: number; lng: number; accuracyM: number | null; at: string; source: string; result?: string; nearest?: string | null; distanceM?: number | null };
}
export async function getEmployeeLiveLocation(id: number): Promise<EmployeeLiveLocation> {
  const res = await fetchWithAuth(`/api/employee-master/${id}/live-location`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || "Couldn't load the location.");
  return data as EmployeeLiveLocation;
}

// Salary earned since the last paid one, up to a date, month by month (nothing is saved).
export interface SalaryDueStart { lastPaid: { year: number; month: number; upTo: string; due: number | null } | null; joined: string | null; from: string | null }
export interface SalaryDueMonth {
  year: number; month: number; from: string; to: string; days: number; monthDays: number; ctc: number; fullGross: number; perDay: number;
  lines: SalaryBreakupLine[]; gross: number; structureDeduction: number; net: number; employer: number;
  warnings: string[]; salaryChanges: string[]; extrasWaiting: number;
  extras: { title: string; amount: number }[]; recoveries: { title: string; amount: number }[];
  items: { category: DeductionCategory; days: number; minutes: number; amount: number; dates: string[] }[];
}
export interface SalaryDue extends Omit<SalaryDueStart, "from"> {
  employee: string; from: string; to: string; message?: string; months: (SalaryDueMonth | { year: number; month: number; from: string; to: string; skipped: string })[];
}
const dueCall = async <T>(employeeId: number, params: Record<string, string>): Promise<T> => {
  const res = await fetchWithAuth(`${BASE}/${employeeId}/salary-due?${new URLSearchParams(params)}`);
  const data = await res.json().catch((): null => null);
  if (!res.ok) throw new Error(data?.error || "Couldn't calculate the salary.");
  return data;
};
export const getSalaryDueStart = (employeeId: number) => dueCall<SalaryDueStart>(employeeId, { start: "1" });
export const getSalaryDue = (employeeId: number, to: string, from?: string) => dueCall<SalaryDue>(employeeId, from ? { to, from } : { to });
