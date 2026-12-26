import { Profile2User, UserSquare, MoneyRecive, CalendarTick } from "iconsax-react";
import { NavItem } from "./SidebarPrimitives";

// New module - Employee Master is the first real page; Attendance lands
// under its own section as it is built.
export const hrPayrollNavItems: NavItem[] = [
  { label: "Dashboard", icon: Profile2User, path: "/hr-payroll", isDashboard: true },

  // Attendance section
  {
    label: "Attendance",
    icon: CalendarTick,
    children: [
      { label: "Attendance Calendar", path: "/hr-payroll/attendance", pageKey: "employee-attendance" },
      { label: "Attendance Records", path: "/hr-payroll/attendance-leave-overtime", pageKey: "attendance-leave-overtime" },
    ],
  },

  // Payroll section
  {
    label: "Payroll",
    icon: MoneyRecive,
    children: [
      // Employees and Salary Structures are setup records — they live in the Setup dropdown (hrPayrollSetupItems).
      { label: "Salary Calculation", path: "/hr-payroll/salary-calculation", pageKey: "salary-calculation" },
      { label: "Salary Revisions", path: "/hr-payroll/salary-revisions", pageKey: "salary-revision" },
      { label: "Incentives", path: "/hr-payroll/incentive", pageKey: "incentive" },
      { label: "Loans & Advances", path: "/hr-payroll/loans", pageKey: "employee-loan" },
      { label: "Payroll Run", path: "/hr-payroll/payroll-run", pageKey: "payroll-run" },
      { label: "Salary Payments", path: "/hr-payroll/salary-payments", pageKey: "salary-payment" },
      { label: "Payroll Reports", path: "/hr-payroll/reports", pageKey: "payroll-reports" },
    ],
  },

  // HR section
  {
    label: "HR",
    icon: UserSquare,
    children: [
      { label: "Interviews", path: "/hr-payroll/interviews", pageKey: "interview" },
      { label: "Offers & Joining", path: "/hr-payroll/offer-letter-joining", pageKey: "offer-letter-joining" },
      { label: "Appointment Letters", path: "/hr-payroll/appointment-letters", pageKey: "appointment-letter" },
      { label: "Employee Requests", path: "/hr-payroll/employee-requests", pageKey: "employee-requests" },
      { label: "Employee Portal", path: "/hr-payroll/employee-portal-access", pageKey: "employee-portal-access" },
      { label: "Notice Board", path: "/hr-payroll/notice-board", pageKey: "employee-notice" },
    ],
  },
];
