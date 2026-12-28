import { fetchWithAuth } from "@/lib/fetchWithAuth";

export interface PayrollFigureRow {
  Year: number; Month: number; CompanyId: number | null; Company: string; Department: string; Employees: number;
  Gross: number; Deductions: number; Attendance: number; Net: number; Employer: number; Overtime: number; Incentives: number; Paid: number;
}
export interface PayrollFigures { rows: PayrollFigureRow[]; waiting: { runs: number; loans: number; revisions: number } }
/** The last 12 locked months by company and department, for the HR dashboard. */
export const getPayrollFigures = async (): Promise<PayrollFigures> => {
  const res = await fetchWithAuth("/api/payroll-reports/summary");
  const data = await res.json().catch((): null => null);
  if (!res.ok) throw new Error(data?.error || "Couldn't load the payroll figures.");
  return data;
};
