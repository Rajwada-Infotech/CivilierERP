import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/appointment-letter";

export interface AppointmentEmployee {
  EmployeeId: number;
  CompanyId: number | null;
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
/** Look of the letter (letterhead, colour, font, signatory, footer). */
export interface LetterDesign {
  style: "band" | "classic" | "minimal";
  accent: string;
  font: "serif" | "sans";
  showLogo: boolean;
  showDetails: boolean;
  title: string;
  signatoryName: string;
  signatoryTitle: string;
  showAcceptance: boolean;
  footer: string;
  watermark: boolean;
}
export const DEFAULT_DESIGN: LetterDesign = {
  style: "band", accent: "#1f4e5f", font: "serif", showLogo: true, showDetails: true, title: "Appointment Letter",
  signatoryName: "", signatoryTitle: "Authorised Signatory", showAcceptance: true, footer: "", watermark: false,
};
export interface Letterhead { name: string; logo: string | null; address: string; phone: string | null; email: string | null; website: string | null; cin: string | null; gst: string | null }

export const getAppointmentTemplate = async () => handle<{ Body: string; Design: Partial<LetterDesign> | null }>(await fetchWithAuth(`${BASE}/template`), "Couldn't load the letter text.");
export const saveAppointmentTemplate = async (Body: string, Design: LetterDesign) =>
  handle<{ message: string }>(await fetchWithAuth(`${BASE}/template`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ Body, Design }) }), "Couldn't save the letter.");
export const getLetterCompanies = async () => handle<{ CompanyId: number; CompanyName: string }[]>(await fetchWithAuth(`${BASE}/companies`), "Couldn't load the companies.");
export const getLetterhead = async (companyId: number) => handle<Letterhead>(await fetchWithAuth(`${BASE}/letterhead/${companyId}`), "Couldn't load the company letterhead.");
export const generateAppointmentLetter = async (employeeId: number) =>
  handle<{ LetterNo: string; LetterDate: string; isNew: boolean }>(await fetchWithAuth(`${BASE}/${employeeId}/generate`, { method: "POST" }), "Couldn't generate the letter.");
