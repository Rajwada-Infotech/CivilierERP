import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/payroll-run";

export type PayrollRunStatus = "Draft" | "Processed" | "Locked";

export interface PayrollRunRow {
  PayrollRunId: number;
  CompanyId: number | null;
  CompanyName: string | null;
  PeriodMonth: number;
  PeriodYear: number;
  Status: PayrollRunStatus;
  ProcessedAt: string | null;
  CreatedAt: string;
  EmployeeCount: number;
}

export interface PayrollRunEmployeeRow {
  PayrollRunEmployeeId: number;
  EmployeeId: number;
  EmployeeCode: string;
  EmployeeName: string;
  SalaryStructureId: number | null;
  SalaryStructureName: string | null;
  CTCUsed: number;
  MonthlyCTCUsed: number;
  GrossSalary: number;
  TotalEmployeeDeduction: number;
  NetSalary: number;
  TotalEmployerContribution: number;
  TotalCTC: number;
  ComputedAt: string;
  AttendanceDeduction?: number;
  DeductionReasons?: number;
  DeductionsSelected?: number;
}

export interface PayrollRunDetail extends PayrollRunRow {
  Employees: PayrollRunEmployeeRow[];
}

export interface PayslipLine {
  HeadName: string;
  HeadCode: string;
  ComponentType: string;
  Amount: number;
  IncludeInGross: boolean;
  IncludeInCTC: boolean;
  IncludeInNet: boolean;
  Taxable: boolean;
}

export interface PayslipResult {
  Run: PayrollRunRow;
  Employee: { EmployeeId: number; EmployeeCode: string; EmployeeName: string; Designation: string | null; Department: string | null };
  SalaryStructureName: string | null;
  CTCUsed: number;
  MonthlyCTCUsed: number;
  Earnings: PayslipLine[];
  Deductions: PayslipLine[];
  EmployerContributions: PayslipLine[];
  Informational: PayslipLine[];
  GrossSalary: number;
  TotalEmployeeDeduction: number;
  NetSalary: number;
  TotalEmployerContribution: number;
  TotalCTC: number;
}

async function handle<T = unknown>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data as T;
}

export const getPayrollRuns = async (): Promise<PayrollRunRow[]> => {
  const res = await fetchWithAuth(BASE);
  return handle(res);
};

/** The run with one page of its employees (search by name / code) and totals over all of them. */
export const getPayrollRunPage = async (id: number, page: number, pageSize: number, q: string): Promise<PayrollRunDetail & {
  EmployeeTotal: number; EmployeeCount: number; Page: number; PageSize: number; Totals: { gross: number; ded: number; net: number; ctc: number } }> =>
  handle(await fetchWithAuth(`${BASE}/${id}?page=${page}&pageSize=${pageSize}${q ? `&q=${encodeURIComponent(q)}` : ""}`));
export const getPayrollRun = async (id: number): Promise<PayrollRunDetail> => {
  const res = await fetchWithAuth(`${BASE}/${id}`);
  return handle(res);
};

export const createPayrollRun = async (payload: { CompanyId: number | null; PeriodMonth: number; PeriodYear: number }) => {
  const res = await fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handle<{ message: string; id: number }>(res);
};

export const processPayrollRun = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}/process`, { method: "POST" });
  return handle<{ message: string; processed: number; skipped: { EmployeeId: number; EmployeeName: string; reason: string }[] }>(res);
};

export const lockPayrollRun = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}/lock`, { method: "POST" });
  return handle<{ message: string }>(res);
};

export const getPayslip = async (runId: number, employeeId: number): Promise<PayslipResult> => {
  const res = await fetchWithAuth(`${BASE}/${runId}/employee/${employeeId}/payslip`);
  return handle(res);
};

export const deletePayrollRun = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" });
  return handle<{ message: string }>(res);
};

// ─── Attendance & leave deductions (employee-wise, chosen by HR) ─────────────
export type DeductionCategory = "UnpaidLeave" | "Absent" | "HalfDay" | "Sandwich" | "ExcessBreak" | "AutoPunchOut" | "Late" | "Other";
export interface DeductionItem {
  id: number; category: DeductionCategory; title: string; days: number; minutes: number; amount: number;
  overrideAmount: number | null; overrideReason: string | null; selected: boolean; effective: number;
  detail: Record<string, any> | null; remarks: string | null;
}
export interface EmployeeDeductions {
  run: { id: number; month: number; year: number; status: PayrollRunStatus; perDayBasis: "MonthDays" | "30" | "26"; workHoursPerDay: number };
  employee: { id: number; name: string; code: string };
  rates: { basisDays: number; daysInMonth: number; perDay: number; perMinute: number };
  items: DeductionItem[];
  summary: { gross: number; structureDeduction: number; unpaidLeave: number; absent: number; halfDay: number; sandwich: number; excessBreak: number; autoPunchOut?: number; other: number; attendanceDeduction: number; totalDeduction: number; net: number };
}
export interface DeductionAudit { AuditId: number; Category: string | null; Action: string; OldValue: string | null; NewValue: string | null; Reason: string | null; ChangedByName: string | null; ChangedAt: string }
const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
export const getEmployeeDeductions = async (runId: number, employeeId: number) =>
  handle<EmployeeDeductions>(await fetchWithAuth(`${BASE}/${runId}/employee/${employeeId}/deductions`));
export const refreshEmployeeDeductions = async (runId: number, employeeId: number) =>
  handle<EmployeeDeductions>(await fetchWithAuth(`${BASE}/${runId}/employee/${employeeId}/deductions/refresh`, json("POST")));
export const updateDeduction = async (runId: number, deductionId: number, body: { selected?: boolean; overrideAmount?: number | null; overrideReason?: string }) =>
  handle<EmployeeDeductions>(await fetchWithAuth(`${BASE}/${runId}/deductions/${deductionId}`, json("PATCH", body)));
export const addOtherDeduction = async (runId: number, employeeId: number, body: { reason: string; remarks: string; amount: number; details?: string }) =>
  handle<EmployeeDeductions>(await fetchWithAuth(`${BASE}/${runId}/employee/${employeeId}/deductions/other`, json("POST", body)));
export const removeOtherDeduction = async (runId: number, deductionId: number, reason: string) =>
  handle<EmployeeDeductions>(await fetchWithAuth(`${BASE}/${runId}/deductions/${deductionId}`, json("DELETE", { reason })));
export const setDeductionBasis = async (runId: number, body: { perDayBasis: string; workHoursPerDay: number }) =>
  handle<{ perDayBasis: string; workHoursPerDay: number }>(await fetchWithAuth(`${BASE}/${runId}/deduction-settings`, json("PUT", body)));
export const getDeductionAudit = async (runId: number, employeeId: number) =>
  handle<DeductionAudit[]>(await fetchWithAuth(`${BASE}/${runId}/employee/${employeeId}/deductions/audit`));
