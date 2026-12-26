import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/salary-payment";
export const PAY_METHODS = ["Bank transfer", "NEFT", "RTGS", "IMPS", "UPI", "Cheque", "Cash"] as const;
export interface PayRun { PayrollRunId: number; CompanyName: string | null; PeriodMonth: number; PeriodYear: number; RunType?: string; Employees: number; Net: number; Paid: number; Waiting: number }
export interface PayEmployee { EmployeeId: number; EmployeeCode: string; EmployeeName: string; BankName: string | null; Account: string | null; BankReady: boolean; Net: number; Paid: number; Due: number }
export interface PaymentRow {
  PaymentId: number; EmployeeId: number; EmployeeName: string; Amount: number; PaidOn: string; Method: string; Reference: string | null; Remarks: string | null;
  CreatedByName: string | null; ReversedAt: string | null; ReversedByName: string | null; ReverseReason: string | null;
}
export interface BankSheet { run: { PeriodMonth: number; PeriodYear: number; RunType?: string; CompanyName: string | null }; rows: { code: string; name: string; bank: string | null; account: string; ifsc: string; amount: number }[]; missing: string[] }

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetchWithAuth(`${BASE}${path}`, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch((): null => null);
  if (!res.ok) throw new Error(data?.error || "Couldn't complete this. Try again.");
  return data as T;
}
export const getPayRuns = () => call<PayRun[]>("/runs");
export const getPayRun = (id: number) => call<{ run: PayRun; employees: PayEmployee[]; payments: PaymentRow[] }>(`/runs/${id}`);
export const getBankSheet = (id: number) => call<BankSheet>(`/runs/${id}/bank-sheet`);
export const paySalaries = (id: number, body: { paidOn: string; method: string; reference: string; remarks: string; items: { employeeId: number; amount: number; due: number }[] }) =>
  call<{ employees: number; amount: number }>(`/runs/${id}/pay`, body);
export const reversePayment = (id: number, reason: string) => call<{ message: string }>(`/payments/${id}/reverse`, { reason });
