import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/appointment-letter";

export interface AppointmentEmployee {
  EmployeeId: number;
  EmployeeCode: string;
  EmployeeName: string;
  Address: string | null;
  Designation: string | null;
  Department: string | null;
  JoiningDate: string;
  ConfirmationDate: string | null;
  EmploymentType: string | null;
  CTCAmount: number | null;
  CTCFrequency: string | null;
  CompanyName: string | null;
  ReportingManager: string | null;
  WorkLocation: string | null;
  MonthsDone: number;
  LetterNo: string | null;
  LetterDate: string | null;
  GeneratedBy: string | null;
  GeneratedAt: string | null;
}

async function handle<T>(res: Response, fallback: string): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || fallback);
  return data as T;
}

export const getAppointmentEmployees = async () => handle<AppointmentEmployee[]>(await fetchWithAuth(`${BASE}/eligible`), "Couldn't load the employees.");
export const getAppointmentTemplate = async () => handle<{ Body: string }>(await fetchWithAuth(`${BASE}/template`), "Couldn't load the letter text.");
export const saveAppointmentTemplate = async (Body: string) =>
  handle<{ message: string }>(await fetchWithAuth(`${BASE}/template`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ Body }) }), "Couldn't save the letter text.");
export const generateAppointmentLetter = async (employeeId: number) =>
  handle<{ LetterNo: string; LetterDate: string; isNew: boolean }>(await fetchWithAuth(`${BASE}/${employeeId}/generate`, { method: "POST" }), "Couldn't generate the letter.");
