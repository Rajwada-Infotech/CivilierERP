import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/candidate-master";

export interface CandidateRow {
  CandidateId: number;
  CandidateCode: string;
  CandidateName: string;
  Contact: string | null;
  Email: string | null;
  Qualification: string | null;
  Experience: string | null;
  ExpectedSalary: number | null;
  CurrentSalary: number | null;
  NoticePeriod: string | null;
  ResumeFileName: string | null;
  ResumeBase64: string | null;
  InterviewStatus: string | null;
  Remarks: string | null;
  IsActive: boolean;
  CreatedBy: string | null;
  CreatedAt: string;
  UpdatedBy: string | null;
  UpdatedAt: string | null;
}

export interface CandidatePayload {
  CandidateCode: string;
  CandidateName: string;
  Contact?: string | null;
  Email?: string | null;
  Qualification?: string | null;
  Experience?: string | null;
  ExpectedSalary?: number | null;
  CurrentSalary?: number | null;
  NoticePeriod?: string | null;
  ResumeFileName?: string | null;
  ResumeBase64?: string | null;
  InterviewStatus?: string | null;
  Remarks?: string | null;
  IsActive?: boolean;
}

async function handle<T = unknown>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data as T;
}

export const getCandidates = async (): Promise<CandidateRow[]> => {
  const res = await fetchWithAuth(BASE);
  return handle(res);
};

export const addCandidate = async (payload: CandidatePayload) => {
  const res = await fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handle<{ message: string }>(res);
};

export const updateCandidate = async (id: number, payload: CandidatePayload) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handle<{ message: string }>(res);
};

export interface CandidateImportRow { rowNo: number; cells: Record<string, string> }
export interface CandidateImportResult {
  dryRun: boolean;
  imported: number;
  summary: { total: number; valid: number; invalid: number; skipped?: number };
  results: { rowNo: number; name: string; errors: string[]; skipped?: boolean }[];
}

/** dryRun = true only checks the rows; false saves them all (nothing is saved if any row is invalid). */
export const importCandidates = async (rows: CandidateImportRow[], dryRun: boolean) => {
  const res = await fetchWithAuth(`${BASE}/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rows, dryRun }),
  });
  return handle<CandidateImportResult>(res);
};

export type InterviewResult = "Selected" | "Rejected" | "On Hold";

export const updateCandidateInterviewStatus = async (id: number, status: InterviewResult) => {
  const res = await fetchWithAuth(`${BASE}/${id}/interview-status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ InterviewStatus: status }),
  });
  return handle<{ message: string }>(res);
};

export const deleteCandidate = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" });
  return handle<{ message: string }>(res);
};

/** A Google Sheet (shared "Anyone with the link") as a CSV file, read through the server. */
export const fetchCandidateGoogleSheet = async (url: string): Promise<File> => {
  const res = await fetchWithAuth(`${BASE}/google-sheet`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  if (!res.ok) {
    const b = await res.json().catch(() => ({}));
    throw new Error(b?.error || "Couldn't open that Google Sheet");
  }
  return new File([await res.text()], "Google Sheet.csv", { type: "text/csv" });
};

export interface CandidateSheetSync {
  ready: boolean;
  sheetUrl?: string;
  autoSync?: boolean;
  lastSyncAt?: string | null;
  lastAdded?: number | null;
  lastSkipped?: number | null;
  lastFailed?: number | null;
  lastError?: string | null;
  problems?: { rowNo: number; name: string; errors: string[] }[];
  updatedByName?: string | null;
  everyMinutes?: number;
}
export const getCandidateSheetSync = async () => handle<CandidateSheetSync>(await fetchWithAuth(`${BASE}/sheet-sync`));
export const saveCandidateSheetSync = async (body: { sheetUrl: string; autoSync: boolean }) =>
  handle<CandidateSheetSync>(await fetchWithAuth(`${BASE}/sheet-sync`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
export const runCandidateSheetSync = async () =>
  handle<CandidateSheetSync>(await fetchWithAuth(`${BASE}/sheet-sync/run`, { method: "POST" }));
