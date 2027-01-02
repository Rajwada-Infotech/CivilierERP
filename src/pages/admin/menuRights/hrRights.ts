// HR & Payroll in Menu Rights: its pages under the names and sections of the HR menu, what each tick really allows,
// and ready-made sets. Only ticks that a screen or the server checks are offered. A new HR page: add it here too
// (hrRights.test.ts fails when a page of the HR menu is missing or named differently).
import type { PagePermission } from "@/api/userApi";
import type { PageAction, PageDef } from "./config";

export const HR_MODULE = "HR and Payroll";

interface HrPage {
  key: string;
  label: string;
  section: "Dashboards" | "Attendance" | "Payroll" | "HR" | "Setup";
  note: string;
  /** What each offered tick allows. */
  can: Partial<Record<PageAction, string>>;
  /** Useless without View on at least one of these pages. */
  needs?: string[];
  /** Salaries or other pay figures are visible on it. */
  pay?: boolean;
}

const record = (what: string): HrPage["can"] => ({ view: `See ${what}`, create: `Add ${what}`, edit: `Change ${what}`, delete: `Delete ${what}` });

export const HR_PAGES: HrPage[] = [
  { key: "hr-payroll-dashboard", label: "Dashboard", section: "Dashboards", note: "HR figures and who is present or absent today", can: { view: "Open the HR dashboard" } },

  { key: "employee-attendance", label: "Attendance Calendar", section: "Attendance", note: "Month calendar. Own days only, unless Punch Details is also given", can: { view: "Open the calendar", create: "Record their own punches" } },
  { key: "attendance-leave-overtime", label: "Attendance Records", section: "Attendance", note: "Attendance, leave and overtime records, and the requests employees send", can: { view: "See the records and requests", create: "Add attendance, leave or overtime", edit: "Change records and leave rules, approve or refuse requests", delete: "Delete records" } },
  { key: "hr-attendance-management", label: "Punch Details", section: "Attendance", note: "Everyone's punches, photos, movement and breaks, inside Attendance Records", can: { view: "See punches, photos and movement", edit: "Correct punches, bulk attendance, week offs, movement decisions", export: "Download attendance" }, needs: ["attendance-leave-overtime"] },

  { key: "salary-calculation", label: "Salary Calculation", section: "Payroll", note: "Salary due to an employee up to a date. Nothing is saved", can: { view: "Calculate and see salary due" }, needs: ["employee-master"], pay: true },
  { key: "salary-revision", label: "Salary Revisions", section: "Payroll", note: "Increments and other changes of salary", can: { view: "See revisions", create: "Ask for a revision", edit: "Cancel a revision" }, pay: true },
  { key: "incentive", label: "Incentives", section: "Payroll", note: "Incentives paid to employees", can: record("incentives"), pay: true },
  { key: "employee-loan", label: "Loans & Advances", section: "Payroll", note: "Loans, advances and how they are recovered", can: { view: "See loans", create: "Add a loan or advance", edit: "Change recovery, enter repayments", delete: "Delete a loan" }, pay: true },
  { key: "payroll-run", label: "Payroll Run", section: "Payroll", note: "Monthly payroll and payslips", can: { view: "See runs and payslips", create: "Create, process and lock runs", edit: "Attendance deductions and adjustments", delete: "Delete a run" }, pay: true },
  { key: "payroll-approval", label: "Payroll Approval", section: "Payroll", note: "Approving payroll runs, loans and salary revisions", can: { edit: "Approve or send back" }, needs: ["payroll-run", "employee-loan", "salary-revision"] },
  { key: "salary-payment", label: "Salary Payments", section: "Payroll", note: "Marking approved salaries as paid", can: { view: "See payments", create: "Mark salaries as paid", edit: "Undo a payment", export: "Download the bank sheet" }, pay: true },
  { key: "payroll-reports", label: "Payroll Reports", section: "Payroll", note: "The link to the payroll reports. Which reports show is set in Reports Rights", can: { view: "Open the payroll section of Reports" }, pay: true },

  { key: "interview", label: "Interviews", section: "HR", note: "Interview schedule and results", can: record("interviews") },
  { key: "offer-letter-joining", label: "Offers & Joining", section: "HR", note: "Offer letters and joining", can: { view: "See offers", create: "Make an offer", edit: "Change offers, joining and the letter text", delete: "Delete an offer" }, pay: true },
  { key: "appointment-letter", label: "Appointment Letters", section: "HR", note: "Appointment letters of employees", can: { view: "See letters", create: "Generate a letter", edit: "Change the letter text and design" }, pay: true },
  { key: "employee-requests", label: "Employee Requests", section: "HR", note: "Profile changes, claims and resignations sent by employees", can: { view: "See requests", edit: "Approve or refuse requests" } },
  { key: "employee-portal-access", label: "Employee Portal", section: "HR", note: "Sign-in of employees to the portal and app", can: { view: "See who has access, open an employee's portal", create: "Turn sign-in on or off, reset passwords", edit: "Leave policy, leave days, break rules, face photos" } },
  { key: "employee-notice", label: "Notice Board", section: "HR", note: "Notices shown to employees", can: record("notices") },

  { key: "employee-master", label: "Employees", section: "Setup", note: "Employee records, documents and salary break-up", can: { view: "See employees", create: "Add an employee", edit: "Change details, documents and face photos", delete: "Delete an employee", export: "Download the list" }, pay: true },
  { key: "designation-master", label: "Designations", section: "Setup", note: "Job titles", can: record("designations") },
  { key: "candidate-master", label: "Candidates", section: "Setup", note: "People who applied", can: { view: "See candidates", create: "Add or import candidates", edit: "Change candidates", delete: "Delete candidates" } },
  { key: "shift-master", label: "Shifts", section: "Setup", note: "Working hours", can: record("shifts") },
  { key: "grace-time-master", label: "Grace Time", section: "Setup", note: "Minutes allowed for a late punch", can: record("grace times") },
  { key: "snap-type-master", label: "Snap Types", section: "Setup", note: "Types of gap in a working day", can: record("snap types") },
  { key: "hr-policy-settings", label: "HR Policy Settings", section: "Setup", note: "Rules used for attendance and payroll", can: { view: "See the rules", edit: "Change the rules" } },
  { key: "work-location-master", label: "Work Location", section: "Setup", note: "Places where employees may punch", can: record("work locations") },
  { key: "holiday-master", label: "Holidays", section: "Setup", note: "Holiday list", can: record("holidays") },
  { key: "deduction-addition-master", label: "Deductions & Additions", section: "Setup", note: "Salary heads", can: record("salary heads") },
  { key: "salary-structure", label: "Salary Structures", section: "Setup", note: "How a salary is split", can: { view: "See structures", create: "Add, copy, activate or deactivate", edit: "Change a structure", delete: "Delete a structure" }, pay: true },
];

const BY_KEY = new Map(HR_PAGES.map((p) => [p.key, p]));
export const hrPage = (key: string) => BY_KEY.get(key.toLowerCase());

// Named so the three HR sections sit together, in the order of the menu.
const GROUP: Record<HrPage["section"], string> = {
  Dashboards: "Dashboards", Setup: "Setup", Attendance: `${HR_MODULE} 1`, Payroll: `${HR_MODULE} 2`, HR: `${HR_MODULE} 3`,
};

/** The page list from the server, with the HR & Payroll pages named, grouped and ordered as in the HR menu. */
export function withHrPages(defs: PageDef[]): PageDef[] {
  const at = defs.findIndex((d) => hrPage(d.key));
  if (at < 0) return defs;
  const stored = new Map(defs.map((d) => [d.key.toLowerCase(), d]));
  const hr = HR_PAGES.flatMap((p): PageDef[] => {
    const d = stored.get(p.key);
    return d ? [{ ...d, label: p.label, storedLabel: d.label, group: GROUP[p.section], section: p.section, actions: d.actions.filter((a) => p.can[a]) }] : [];
  });
  const rest = (list: PageDef[]) => list.filter((d) => !hrPage(d.key));
  return [...rest(defs.slice(0, at)), ...hr, ...rest(defs.slice(at))];
}

/** An HR page's actions after one tick is changed: nothing works without View, so it comes and goes with the rest. */
export function hrToggle(key: string, current: PageAction[], action: PageAction): PageAction[] {
  const can = hrPage(key)?.can ?? {};
  if (!current.includes(action)) return [...new Set<PageAction>([...(can.view ? ["view" as const] : []), ...current, action])];
  const left = action === "view" ? [] : current.filter((a) => a !== action);
  return left.some((a) => can[a]) ? left : [];
}

/** The page whose View is missing for this one to work, when it is given. */
export function hrMissing(key: string, has: (page: string, action: PageAction) => boolean): HrPage | null {
  const p = hrPage(key);
  if (!p?.needs || !Object.keys(p.can).some((a) => has(key, a as PageAction))) return null;
  return p.needs.some((n) => has(n, "view")) ? null : hrPage(p.needs[0]) ?? null;
}

// ── Ready-made sets ──────────────────────────────────────────────────────────
// A letter for each tick: View, Add (create), Edit, Delete, eXport.
const LETTER: Record<string, PageAction> = { v: "view", c: "create", e: "edit", d: "delete", x: "export" };

export const HR_SETS: { label: string; note: string; pages: Record<string, string> }[] = [
  {
    label: "HR staff", note: "Attendance, hiring and employee records. No payroll pages",
    pages: {
      "hr-payroll-dashboard": "v", "employee-attendance": "v", "attendance-leave-overtime": "vce", "hr-attendance-management": "vex",
      interview: "vce", "offer-letter-joining": "vce", "appointment-letter": "vce", "employee-requests": "ve", "employee-portal-access": "vce", "employee-notice": "vce",
      "employee-master": "vcex", "designation-master": "vce", "candidate-master": "vce", "shift-master": "v", "grace-time-master": "v", "snap-type-master": "v",
      "hr-policy-settings": "v", "work-location-master": "v", "holiday-master": "vce",
    },
  },
  {
    label: "Payroll staff", note: "Prepares and pays salaries. Cannot approve",
    pages: {
      "hr-payroll-dashboard": "v", "employee-attendance": "v", "attendance-leave-overtime": "v", "hr-attendance-management": "vx",
      "salary-calculation": "v", "salary-revision": "vce", incentive: "vce", "employee-loan": "vce", "payroll-run": "vce", "salary-payment": "vcex", "payroll-reports": "v",
      "employee-master": "v", "holiday-master": "v", "hr-policy-settings": "v", "deduction-addition-master": "vce", "salary-structure": "vce",
    },
  },
  {
    label: "Payroll approver", note: "Sees payroll and approves it. Cannot prepare it",
    pages: { "hr-payroll-dashboard": "v", "salary-revision": "v", "employee-loan": "v", "payroll-run": "v", "payroll-approval": "e", "salary-payment": "v", "payroll-reports": "v" },
  },
  { label: "View only", note: "Sees every HR & Payroll page, including salaries. Changes nothing", pages: Object.fromEntries(HR_PAGES.filter((p) => p.can.view).map((p) => [p.key, "v"])) },
  { label: "No access", note: "Removes every HR & Payroll page", pages: {} },
];

/** The permissions with a set applied. Only HR & Payroll pages change. */
export function applyHrSet(permissions: PagePermission[], set: (typeof HR_SETS)[number], defs: PageDef[]): PagePermission[] {
  const others = permissions.filter((p) => !hrPage(String(p.page)));
  const given = defs.filter((d) => set.pages[d.key]).map((d) => ({
    page: d.key as PagePermission["page"],
    actions: [...set.pages[d.key]].map((l) => LETTER[l]).filter((a) => d.actions.includes(a)),
  }));
  return [...others, ...given];
}
