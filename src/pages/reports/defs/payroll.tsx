import { Banknote, Building2, CalendarX2, ClipboardList, Clock, FileText, HandCoins, History, Layers, TrendingUp, Users, Wallet, WalletCards } from "lucide-react";
import type { ExportColumn } from "@/lib/export";
import { fmt } from "@/pages/reports/format";
import type { ReportDef } from "@/pages/reports/types";

// HR and Payroll reports (backend/services/payrollReports.js). Amounts stay plain numbers so Excel can add them up.
const text = (header: string, key: string): ExportColumn => ({ header, accessor: (r) => (r[key] == null || r[key] === "" ? "" : String(r[key])) });
const money = (header: string, key: string): ExportColumn => ({ header, accessor: (r) => (r[key] == null ? "" : fmt(Number(r[key]))) });
const num = (header: string, key: string): ExportColumn => ({ header, accessor: (r) => (r[key] == null ? "" : String(Number(r[key]))) });
const date = (header: string, key: string): ExportColumn => ({ header, accessor: (r) => (r[key] ? String(r[key]).slice(0, 10) : "") });
const time = (header: string, key: string): ExportColumn => ({ header, accessor: (r) => (r[key] ? new Date(String(r[key])).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "") });

const who = [text("Month", "Month"), text("Company", "Company"), text("Code", "Code"), text("Employee", "Employee"), text("Department", "Department")];
const report = (id: string, label: string, description: string, icon: React.ElementType, columns: ExportColumn[]): ReportDef => ({
  id: `hr-${id}`, pageKeys: ["payroll-reports"], label, description, icon, columns, color: "#c026d3", apiPath: `/api/payroll-reports/${id}`, filterConfig: { finYearParam: "finYearId" },
});
const totals = [num("Employees", "Employees"), money("Gross", "Gross"), money("Deductions", "Deductions"), money("Net Pay", "Net"), money("Employer Contribution", "Employer"), money("Total Cost", "Cost")];

export const PAYROLL_REPORTS: ReportDef[] = [
  report("salary-register", "Salary Register", "Every employee in each payroll: days, earnings, deductions and net pay. Includes payrolls not locked yet, with their status", ClipboardList, [
    ...who, num("Employed Days", "PaidDays"), num("Unpaid Days", "UnpaidDays"), money("Monthly CTC", "MonthlyCTC"), money("Gross", "Gross"), money("of which Overtime", "Overtime"), money("of which Incentives", "Incentives"), money("Arrears (− recovered)", "Arrears"),
    money("Attendance Deduction", "AttendanceCut"), money("Loan Recovery", "LoanCut"), money("Other Deductions", "OtherCut"), money("Total Deductions", "Deductions"), money("Net Pay", "Net"), money("Employer Contribution", "Employer"), text("Status", "Status")]),
  report("annual-statement", "Annual Salary Statement", "One line per employee for the chosen financial year or dates", FileText, [
    text("Code", "Code"), text("Employee", "Employee"), text("PAN", "PAN"), num("Months Paid", "Months"), text("From", "FirstMonth"), text("To", "LastMonth"), money("Gross", "Gross"), money("Deductions", "Deductions"), money("Net Pay", "Net"), money("Employer Contribution", "Employer")]),
  report("department-salary", "Department-wise Salary", "Salary cost of each department, month by month", Users, [text("Month", "Month"), text("Department", "Department"), ...totals]),
  report("company-salary", "Company-wise Salary", "Salary cost of each company, month by month", Building2, [text("Month", "Month"), text("Company", "Company"), ...totals]),
  report("pay-heads", "Pay Head Summary", "Total of every salary head each month, including PF, ESI, Professional Tax and TDS when the structure has them", Layers, [
    text("Month", "Month"), text("Head", "Head"), text("Code", "Code"), text("Type", "Type"), num("Employees", "Employees"), money("Amount", "Amount")]),
  report("employer-contributions", "Employer Contributions", "Employer PF, ESI and other contributions for each employee", HandCoins, [...who, text("Head", "Head"), money("Amount", "Amount")]),
  report("attendance-deductions", "Attendance Deductions", "Each deduction taken for absence, unpaid leave, late days and breaks, with any amount HR changed", CalendarX2, [
    ...who, text("Kind", "Kind"), text("Detail", "Detail"), num("Days", "Days"), num("Minutes", "Minutes"), money("Calculated", "Calculated"), money("Deducted", "Amount"), text("Reason", "Reason")]),
  report("loss-of-pay", "Loss of Pay", "Unpaid days of each employee in a month", CalendarX2, [...who, num("Employed Days", "EmployedDays"), num("Unpaid Days", "UnpaidDays"), num("Paid Days", "PaidDays"), money("Deducted", "Cut")]),
  report("overtime-incentives", "Overtime & Incentives", "Every overtime and incentive record paid through payroll", Clock, [
    ...who, text("Kind", "Kind"), date("Date", "OnDate"), text("Detail", "Detail"), num("Hours", "Hours"), money("Hourly Rate", "HourlyRate"), num("Multiplier", "Multiplier"), money("Amount", "Amount")]),
  report("loans", "Loans & Advances", "Approved loans and advances with what is recovered and what is left today (dates = given on)", Wallet, [
    num("No.", "No"), text("Company", "Company"), text("Code", "Code"), text("Employee", "Employee"), text("Type", "Type"), date("Given On", "GivenOn"), money("Amount", "Amount"), money("Installment", "Installment"), money("Recovered", "Recovered"), money("Left", "Remaining"), text("State", "State")]),
  report("salary-payments", "Salary Payments", "Payments recorded, without reversed ones (dates = paid on)", Banknote, [
    date("Paid On", "PaidOn"), text("Salary Month", "Month"), text("Company", "Company"), text("Code", "Code"), text("Employee", "Employee"), text("Method", "Method"), text("Reference", "Reference"), money("Amount", "Amount"), text("Recorded By", "RecordedBy")]),
  report("pending-payments", "Pending Salary Payments", "Locked salaries not fully paid yet", WalletCards, [...who, money("Net Pay", "Net"), money("Paid", "Paid"), money("Due", "Remaining"), text("Bank Details", "Bank")]),
  report("salary-revisions", "Salary Revision History", "Approved changes of CTC and salary structure (dates = applies from)", TrendingUp, [
    date("Applies From", "EffectiveFrom"), text("Company", "Company"), text("Code", "Code"), text("Employee", "Employee"), text("Kind", "Kind"), money("Old Yearly CTC", "OldYear"), money("New Yearly CTC", "NewYear"), num("Change %", "Percent"), text("Old Structure", "OldStructure"), text("New Structure", "NewStructure"), text("Reason", "Reason"), text("Approved By", "ApprovedBy"), date("Approved On", "ApprovedOn")]),
  report("activity-log", "Payroll Activity Log", "Who processed, approved, locked, changed, paid or reversed what, and when", History, [
    time("When", "At"), text("Where", "Area"), text("Employee", "Employee"), text("Action", "Action"), text("Detail", "Detail"), text("By", "ByName")]),
];
