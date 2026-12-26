import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/employee-loan";
export interface LoanRow {
  LoanId: number; EmployeeId: number; EmployeeCode: string; EmployeeName: string; LoanType: "Loan" | "Advance"; Amount: number; GivenOn: string; RecoverFrom: string;
  Installment: number; Status: "Pending" | "Approved" | "Rejected"; IsPaused: boolean; Remarks: string | null; DecidedByName: string | null; DecidedAt: string | null;
  Recovered: number; Outstanding: number; Planned: number;
}
export interface LoanDetail extends LoanRow {
  recoveries: { RecoveryId: number; Amount: number; OnDate: string; Note: string | null; CreatedByName: string | null; PeriodMonth: number | null; PeriodYear: number | null; RunStatus: string | null }[];
  history: { LogId: number; Action: string; Note: string | null; ByName: string | null; At: string }[];
}
export interface LoanInput { employeeId: number; loanType: string; amount: number; installment: number; givenOn: string; recoverFrom: string; remarks: string }

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetchWithAuth(`${BASE}${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch((): null => null);
  if (!res.ok) throw new Error(data?.error || "Couldn't complete this. Try again.");
  return data as T;
}
type Done = Promise<{ message: string }>;
export const getLoans = () => call<LoanRow[]>("");
export const getLoan = (id: number) => call<LoanDetail>(`/${id}`);
export const saveLoan = (id: number | null, body: LoanInput): Done => call(id ? `/${id}` : "", id ? "PUT" : "POST", body);
export const changeRecovery = (id: number, body: { installment: number; isPaused: boolean; reason: string }): Done => call(`/${id}`, "PUT", body);
export const decideLoan = (id: number, action: "approve" | "reject", note?: string): Done => call(`/${id}/decide`, "POST", { action, note });
export const repayLoan = (id: number, body: { amount: number; onDate: string; note: string }): Done => call(`/${id}/repay`, "POST", body);
export const deleteLoan = (id: number): Done => call(`/${id}`, "DELETE");
