import { fetchWithAuth } from "@/lib/fetchWithAuth";
import type { SalaryBreakupLine, SalaryBreakupTotals } from "@/api/employeeMasterApi";

const BASE = "/api/salary-revision";
export const REVISION_KINDS = ["Increment", "Promotion", "Correction", "Structure change", "Decrease"] as const;
export type Frequency = "Monthly" | "Annual";
export interface RevisionRow {
  RevisionId: number; EmployeeId: number; EmployeeCode: string; EmployeeName: string; Kind: string; EffectiveFrom: string;
  OldCTC: number; OldFrequency: Frequency; OldStructureCode: string; NewCTC: number; NewFrequency: Frequency; NewStructureCode: string;
  Reason: string; Status: "Pending" | "Approved" | "Rejected" | "Cancelled"; CreatedByName: string | null; CreatedAt: string;
  DecidedByName: string | null; DecidedAt: string | null; DecisionNote: string | null; YearlyChange: number; Percent: number | null;
}
export interface RevisionOptions {
  employees: { id: number; name: string; code: string; ctc: number; frequency: Frequency; structure: string; since: string | null }[];
  structures: { Code: string; Name: string }[];
}
export interface RevisionInput { employeeId: number; kind: string; effectiveFrom: string; ctc: number; frequency: string; structure: string; reason: string }
interface Side { ctc: number; frequency: Frequency; code: string; error?: string; lines?: SalaryBreakupLine[]; totals?: SalaryBreakupTotals; structure?: string; warnings?: string[] }
export interface RevisionPreview { old: Side; new: Side; change: { YearlyChange: number; Percent: number | null }; arrears: { year: number; month: number; amount: number }[] }

async function call<T>(path: string, body?: unknown, skipRefresh = false): Promise<T> {
  const res = await fetchWithAuth(`${BASE}${path}`, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), skipRefresh, skipActivityLog: skipRefresh });
  const data = await res.json().catch((): null => null);
  if (!res.ok) throw new Error(data?.error || "Couldn't complete this. Try again.");
  return data as T;
}
type Done = Promise<{ message: string }>;
export const getRevisions = () => call<RevisionRow[]>("");
export const getRevisionOptions = () => call<RevisionOptions>("/options");
export const previewRevision = (body: RevisionInput) => call<RevisionPreview>("/preview", body, true);
export const createRevision = (body: RevisionInput): Done => call("", body);
export const decideRevision = (id: number, action: "approve" | "reject", note = ""): Done => call(`/${id}/decide`, { action, note });
export const cancelRevision = (id: number, note: string): Done => call(`/${id}/cancel`, { note });
