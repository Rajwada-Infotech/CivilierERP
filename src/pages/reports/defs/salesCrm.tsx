import { useQuery } from "@tanstack/react-query";
import { BarChart3, ArrowDownToLine, BookOpen, ClipboardList, FileBarChart2, Users, Clock, GitPullRequest, Banknote, Wrench, Receipt, AlertCircle, FileText, IndianRupee, Boxes, Warehouse, XCircle, Megaphone, PhoneCall, MapPinned, Percent } from "lucide-react";
import { cost, fmtPct } from "@/components/sa/saCells";
import { sourceLabel } from "@/components/sa/leadStages";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { formatINR } from "@/utils/formatCurrency";
import { fmt } from "@/pages/reports/format";
import type { ReportDef } from "@/pages/reports/types";

// ── Sales Automation: the list, names and columns come from the server (backend/routes/saReports.js), for the Sales Reports
// page and the main Reports section alike.
export interface SalesColumn { key: string; label: string; type: "text" | "int" | "money" | "cost" | "pct"; words?: "source"; top?: boolean; open?: { page: "leads" | "visits"; at: Record<string, string>; dates: [string, string] } }
export interface SalesReport { key: string; label: string; note: string; person: boolean; project: boolean; groups: { key: string; label: string }[]; columns: SalesColumn[] }
interface SalesReportList {
  reports: SalesReport[]; people: { Id: number; Name: string }[]; projects: { Id: number; Name: string }[];
  periods: { key: string; label: string; from: string; to: string; usual?: boolean }[];
}
export const SALES_REPORTS_API = "/api/sa/reports";

export const useSalesReports = () =>
  useQuery<SalesReportList>({
    queryKey: ["sa-reports"],
    queryFn: async () => {
      const res = await fetchWithAuth(`${SALES_REPORTS_API}/`);
      if (!res.ok) throw await failure(res, "Couldn't load the reports.");
      return res.json();
    },
    staleTime: 5 * 60_000,
  });

/** One figure as it is shown; `exact` for a file: the whole amount. */
export const salesCell = (c: SalesColumn, row: Record<string, unknown>, exact = false): string => {
  const v = row[c.key];
  if (v === null || v === undefined || v === "") return "—";
  if (c.type === "text") return c.words === "source" ? sourceLabel(v) : String(v);
  const n = Number(v);
  if (c.type === "pct") return fmtPct(n);
  if (c.type === "int") return n.toLocaleString("en-IN");
  return n > 0 ? (exact ? formatINR(n) : cost(n)) : "—";
};

/** A sales report as an entry of the main Reports section. */
export const salesReportDef = (r: SalesReport): ReportDef => ({
  id: `sa-${r.key}`, label: r.label, description: r.note, icon: Megaphone, color: "#d946ef", apiPath: `${SALES_REPORTS_API}/${r.key}`,
  filterConfig: { companyParam: null, finYearParam: null, singleDateParam: null, dateFromParam: "from", dateToParam: "to", projectParam: r.project ? "project" : null, dataKey: "rows" },
  columns: r.columns.map((c) => ({ header: c.label, accessor: (row) => salesCell(c, row, true) })),
});

// CRM reports. Part of the one report list assembled in ../registry.ts.
export const SALES_CRM_REPORTS: ReportDef[] = [
  {
    id: "crm-booking-register",
    label: "Booking Register",
    description: "All bookings with customer, unit & value",
    icon: ClipboardList,
    color: "#0ea5e9",
    apiPath: "/api/crm/reports/booking-register",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: "from", dateToParam: "to" },
    columns: [
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Mobile", accessor: "Mobile" },
      { header: "Project", accessor: "ProjectName" },
      { header: "Unit", accessor: "UnitNo" },
      { header: "Unit Type", accessor: "UnitType" },
      { header: "Area (Sq Ft)", accessor: "AreaSqFt" },
      { header: "Total Value", accessor: (r) => fmt(r.TotalValue as number) },
      { header: "Booking Amt", accessor: (r) => fmt(r.BookingAmount as number) },
      { header: "Status", accessor: "Status" },
      { header: "Booking Date", accessor: (r) => (r.BookingDate ? String(r.BookingDate).slice(0, 10) : "—") },
    ],
  },
  {
    id: "crm-payment-collection",
    label: "Payment Collection",
    description: "Milestone due, paid & outstanding balance",
    icon: IndianRupee,
    color: "#0284c7",
    apiPath: "/api/crm/reports/payment-collection",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: "from", dateToParam: "to" },
    columns: [
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Milestone", accessor: "MilestoneName" },
      { header: "Due Date", accessor: (r) => (r.DueDate ? String(r.DueDate).slice(0, 10) : "—") },
      { header: "Amount Due", accessor: (r) => fmt(r.AmountDue as number) },
      { header: "Amount Paid", accessor: (r) => fmt(r.AmountPaid as number) },
      { header: "Balance", accessor: (r) => fmt(r.Balance as number) },
      { header: "Status", accessor: "Status" },
    ],
  },
  {
    id: "crm-receipt-register",
    label: "Receipt Register",
    description: "Payments actually received against milestones",
    icon: Banknote,
    color: "#0369a1",
    apiPath: "/api/crm/reports/receipt-register",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: "from", dateToParam: "to" },
    columns: [
      { header: "Receipt No", accessor: "ReceiptNo" },
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Milestone", accessor: "MilestoneName" },
      { header: "Amount", accessor: (r) => fmt(r.Amount as number) },
      { header: "Received Date", accessor: (r) => (r.ReceivedDate ? String(r.ReceivedDate).slice(0, 10) : "—") },
      { header: "Mode", accessor: "PaymentMode" },
      { header: "Txn Ref", accessor: (r) => (r.TransactionRef ?? "—") as string },
      // Customer's own bank (money FROM) vs the company account it landed in
      // (money TO) — two different things, so both are named explicitly.
      { header: "Customer Bank", accessor: (r) => (r.CustomerBank ?? "—") as string },
      { header: "Deposit Bank", accessor: (r) => (r.DepositBank ?? "—") as string },
    ],
  },
  {
    id: "crm-overdue-payments",
    label: "Overdue Payments",
    description: "Pending milestones past their due date",
    icon: AlertCircle,
    color: "#dc2626",
    apiPath: "/api/crm/reports/overdue-payments",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: null, dateToParam: null },
    columns: [
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Mobile", accessor: "Mobile" },
      { header: "Milestone", accessor: "MilestoneName" },
      { header: "Due Date", accessor: (r) => (r.DueDate ? String(r.DueDate).slice(0, 10) : "—") },
      { header: "Overdue Amt", accessor: (r) => fmt(r.OverdueAmount as number) },
      { header: "Days Overdue", accessor: "DaysOverdue" },
    ],
  },
  {
    id: "crm-brokerage-report",
    label: "Brokerage Report",
    description: "Broker commission computed vs paid",
    icon: Percent,
    color: "#0891b2",
    apiPath: "/api/crm/reports/brokerage-report",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: "from", dateToParam: "to" },
    columns: [
      { header: "Broker", accessor: "BrokerName" },
      { header: "Firm", accessor: (r) => (r.BrokerFirm ?? "—") as string },
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Rate Type", accessor: "RateType" },
      { header: "Rate Value", accessor: "RateValue" },
      { header: "Computed Amt", accessor: (r) => fmt(r.ComputedAmount as number) },
      { header: "Total Paid", accessor: (r) => fmt(r.TotalPaid as number) },
      { header: "Balance", accessor: (r) => fmt(r.Balance as number) },
      { header: "Status", accessor: "Status" },
    ],
  },
  {
    id: "crm-cancellation-report",
    label: "Cancellation Report",
    description: "Refunds & deductions on cancelled bookings",
    icon: XCircle,
    color: "#e11d48",
    apiPath: "/api/crm/reports/cancellation-report",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: "from", dateToParam: "to" },
    columns: [
      { header: "Cancellation No", accessor: "CancellationNo" },
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Reason", accessor: "Reason" },
      { header: "Paid Till Date", accessor: (r) => fmt(r.AmountPaidTillDate as number) },
      { header: "Deduction %", accessor: "DeductionPercent" },
      { header: "Deduction Amt", accessor: (r) => fmt(r.DeductionAmount as number) },
      { header: "Refund Amt", accessor: (r) => fmt(r.RefundAmount as number) },
      { header: "Status", accessor: "Status" },
    ],
  },
  {
    id: "crm-booking-status-summary",
    label: "Booking Status Summary",
    description: "Booking funnel counts & value by status",
    icon: BarChart3,
    color: "#0e7490",
    apiPath: "/api/crm/reports/booking-status-summary",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: null, dateToParam: null },
    columns: [
      { header: "Status", accessor: "Status" },
      { header: "Count", accessor: "Count" },
      { header: "Total Value", accessor: (r) => fmt(r.TotalValue as number) },
    ],
  },
  {
    id: "crm-customer-report",
    label: "Customer Report",
    description: "Customer master with booking counts",
    icon: Users,
    color: "#155e75",
    apiPath: "/api/crm/reports/customer-report",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: "from", dateToParam: "to" },
    columns: [
      { header: "Customer No", accessor: "CustomerNo" },
      { header: "Name", accessor: "CustomerName" },
      { header: "Mobile", accessor: "Mobile" },
      { header: "Email", accessor: (r) => (r.Email ?? "—") as string },
      { header: "Total Bookings", accessor: "TotalBookings" },
      { header: "Created", accessor: (r) => (r.CreatedDate ? String(r.CreatedDate).slice(0, 10) : "—") },
    ],
  },
  {
    id: "crm-application-funnel",
    label: "Application Funnel",
    description: "Lead-to-booking conversion by application status",
    icon: GitPullRequest,
    color: "#0d9488",
    apiPath: "/api/crm/reports/application-funnel",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: "from", dateToParam: "to" },
    columns: [
      { header: "Status", accessor: "Status" },
      { header: "Count", accessor: "Count" },
      { header: "Converted (Booked)", accessor: "Converted" },
    ],
  },
  {
    id: "crm-service-tickets",
    label: "Service Ticket Report",
    description: "Support tickets, SLA due dates & resolution",
    icon: PhoneCall,
    color: "#059669",
    apiPath: "/api/crm/reports/service-tickets",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: "from", dateToParam: "to" },
    columns: [
      { header: "Ticket No", accessor: "TicketNo" },
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Category", accessor: "Category" },
      { header: "Priority", accessor: "Priority" },
      { header: "Subject", accessor: "Subject" },
      { header: "Status", accessor: "Status" },
      { header: "SLA Due", accessor: (r) => (r.SlaDueDate ? String(r.SlaDueDate).slice(0, 10) : "—") },
      { header: "Created", accessor: (r) => (r.CreatedDate ? String(r.CreatedDate).slice(0, 10) : "—") },
    ],
  },
  {
    id: "crm-legal-milestones",
    label: "Legal Milestone Report",
    description: "Each booking's legal journey: agreement, both Sub-Registrar visits, NOC, possession, sale deed and mutation",
    icon: BookOpen,
    color: "#047857",
    apiPath: "/api/crm/reports/legal-milestones",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: null, dateToParam: null },
    columns: [
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Project / Unit", accessor: (r) => [r.ProjectName, r.UnitNo].filter(Boolean).join(" / ") || "—" },
      { header: "Agreement", accessor: (r) => [r.AgreementNo, r.AgreementStatus].filter(Boolean).join(" · ") || "—" },
      { header: "Steps Done", accessor: (r) => `${r.StepsDone} of ${r.StepsTotal}` },
      { header: "Phases Done", accessor: (r) => `${r.PhasesDone} of ${r.PhasesTotal}` },
      { header: "Journey", accessor: "JourneyStatus" },
      { header: "Started", accessor: (r) => (r.CreatedDate ? String(r.CreatedDate).slice(0, 10) : "—") },
      { header: "Updated", accessor: (r) => (r.LastUpdated ? String(r.LastUpdated).slice(0, 10) : "—") },
    ],
  },
  {
    id: "crm-noc-report",
    label: "NOC Report",
    description: "Bank & organisation no-objection certificates",
    icon: FileText,
    color: "#065f46",
    apiPath: "/api/crm/reports/noc-report",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: "from", dateToParam: "to" },
    columns: [
      { header: "NOC No", accessor: "NocNo" },
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Type", accessor: "NocType" },
      { header: "NOC Date", accessor: (r) => (r.NocDate ? String(r.NocDate).slice(0, 10) : "—") },
      { header: "Bank", accessor: (r) => (r.BankName ?? "—") as string },
      { header: "Loan Amount", accessor: (r) => (r.LoanAmount != null ? fmt(r.LoanAmount as number) : "—") },
      { header: "Status", accessor: "Status" },
    ],
  },
  {
    id: "crm-sales-deed-report",
    label: "Sales Deed Report",
    description: "Deed execution & registration status",
    icon: FileBarChart2,
    color: "#134e4a",
    apiPath: "/api/crm/reports/sales-deed-report",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: null, dateToParam: null },
    columns: [
      { header: "Deed No", accessor: "DeedNo" },
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Deed Value", accessor: (r) => fmt(r.DeedValue as number) },
      { header: "Stamp Duty", accessor: (r) => fmt(r.StampDuty as number) },
      { header: "Reg. Fee", accessor: (r) => fmt(r.RegistrationFee as number) },
      { header: "Deed Date", accessor: (r) => (r.DeedDate ? String(r.DeedDate).slice(0, 10) : "—") },
      { header: "Reg. No", accessor: (r) => (r.RegistrationNo ?? "—") as string },
      { header: "Status", accessor: "Status" },
    ],
  },
  {
    id: "crm-handover-report",
    label: "Handover Report",
    description: "Key handover scheduling & completion",
    icon: ArrowDownToLine,
    color: "#0f766e",
    apiPath: "/api/crm/reports/handover-report",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: null, dateToParam: null },
    columns: [
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Scheduled Date", accessor: (r) => (r.ScheduledDate ? String(r.ScheduledDate).slice(0, 10) : "—") },
      { header: "Actual Date", accessor: (r) => (r.ActualHandoverDate ? String(r.ActualHandoverDate).slice(0, 10) : "—") },
      { header: "Status", accessor: "Status" },
      { header: "Dues Cleared", accessor: (r) => (r.FinalDuesCleared ? "Yes" : "No") },
      { header: "Acknowledged", accessor: (r) => (r.CustomerAcknowledged ? "Yes" : "No") },
    ],
  },
  {
    id: "crm-agreement-report",
    label: "Agreement Report",
    description: "Sale agreement drafting & approval status",
    icon: ClipboardList,
    color: "#115e59",
    apiPath: "/api/crm/reports/agreement-report",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: null, dateToParam: null },
    columns: [
      { header: "Agreement No", accessor: "AgreementNo" },
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Agreement Date", accessor: (r) => (r.AgreementDate ? String(r.AgreementDate).slice(0, 10) : "—") },
      { header: "Status", accessor: "Status" },
      { header: "Senior Approval", accessor: "SeniorApprovalStatus" },
      { header: "Customer Approval", accessor: "CustomerApprovalStatus" },
    ],
  },
  {
    id: "crm-welcome-call-report",
    label: "Welcome Call Report",
    description: "Post-booking onboarding call outcomes",
    icon: PhoneCall,
    color: "#0e7490",
    apiPath: "/api/crm/reports/welcome-call-report",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: "from", dateToParam: "to" },
    columns: [
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Call Date", accessor: (r) => (r.CallDate ? String(r.CallDate).slice(0, 10) : "—") },
      { header: "Outcome", accessor: "Outcome" },
      { header: "Next Call", accessor: (r) => (r.NextCallDate ? String(r.NextCallDate).slice(0, 10) : "—") },
      { header: "Payment Plan Confirmed", accessor: (r) => (r.PaymentPlanConfirmed ? "Yes" : "No") },
    ],
  },
  {
    id: "crm-parking-report",
    label: "Parking Allotment Report",
    description: "Parking slot sales & payment status",
    icon: Warehouse,
    color: "#155e75",
    apiPath: "/api/crm/reports/parking-report",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: null, dateToParam: null },
    columns: [
      { header: "Booking No", accessor: (r) => (r.BookingNo ?? "—") as string },
      { header: "Applicant", accessor: (r) => (r.ApplicantName ?? "—") as string },
      { header: "Slot No", accessor: "ParkingSlotNo" },
      { header: "Qty", accessor: "Quantity" },
      { header: "Total Amount", accessor: (r) => fmt(r.TotalAmount as number) },
      { header: "Payment Status", accessor: "PaymentStatus" },
      { header: "Created", accessor: (r) => (r.CreatedDate ? String(r.CreatedDate).slice(0, 10) : "—") },
    ],
  },
  {
    id: "crm-possession-notice-report",
    label: "Possession Notice Report",
    description: "Possession offer notices & response deadlines",
    icon: MapPinned,
    color: "#0369a1",
    apiPath: "/api/crm/reports/possession-notice-report",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: null, dateToParam: null },
    columns: [
      { header: "Notice No", accessor: "NoticeNo" },
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Offered Date", accessor: (r) => (r.OfferedDate ? String(r.OfferedDate).slice(0, 10) : "—") },
      { header: "Response Deadline", accessor: (r) => (r.ResponseDeadline ? String(r.ResponseDeadline).slice(0, 10) : "—") },
      { header: "Delivery Mode", accessor: "DeliveryMode" },
      { header: "Status", accessor: "Status" },
    ],
  },
  {
    id: "crm-pre-possession-report",
    label: "Pre-Possession Inspection",
    description: "Unit inspection scheduling before handover",
    icon: MapPinned,
    color: "#0c4a6e",
    apiPath: "/api/crm/reports/pre-possession-report",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: null, dateToParam: null },
    columns: [
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Scheduled Inspection", accessor: (r) => (r.ScheduledInspectionDate ? String(r.ScheduledInspectionDate).slice(0, 10) : "—") },
      { header: "Status", accessor: "Status" },
      { header: "Created", accessor: (r) => (r.CreatedDate ? String(r.CreatedDate).slice(0, 10) : "—") },
    ],
  },
  {
    id: "crm-construction-updates",
    label: "Construction Update Report",
    description: "Project-wise construction progress log",
    icon: Wrench,
    color: "#164e63",
    apiPath: "/api/crm/reports/construction-updates",
    filterConfig: { companyParam: null, finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: "from", dateToParam: "to" },
    columns: [
      { header: "Project", accessor: "ProjectName" },
      { header: "Update Date", accessor: (r) => (r.UpdateDate ? String(r.UpdateDate).slice(0, 10) : "—") },
      { header: "% Complete", accessor: (r) => (r.PercentComplete != null ? `${r.PercentComplete}%` : "—") },
      { header: "Stage", accessor: "Stage" },
      { header: "Summary", accessor: (r) => (r.Summary ?? "—") as string },
    ],
  },
  {
    id: "crm-aging-analysis",
    label: "Aging Analysis",
    description: "Overdue balances bucketed 0–30 / 31–60 / 61–90 / 90+ days",
    icon: Clock,
    color: "#b45309",
    apiPath: "/api/crm/reports/aging-analysis",
    filterConfig: { companyParam: "companyId", finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: null, dateToParam: null },
    columns: [
      { header: "Booking No", accessor: "BookingNo" },
      { header: "Project", accessor: "ProjectName" },
      { header: "Applicant", accessor: "ApplicantName" },
      { header: "Mobile", accessor: "Mobile" },
      { header: "Milestone", accessor: "MilestoneName" },
      { header: "Due Date", accessor: (r) => (r.DueDate ? String(r.DueDate).slice(0, 10) : "—") },
      { header: "Balance", accessor: (r) => fmt(r.Balance as number) },
      { header: "Days Overdue", accessor: "DaysOverdue" },
      { header: "Aging Bucket", accessor: "AgingBucket" },
    ],
  },
  {
    id: "crm-inventory-status",
    label: "Inventory Status",
    description: "Units total, booked & available per project and unit type",
    icon: Boxes,
    color: "#0e7490",
    apiPath: "/api/crm/reports/inventory-status",
    filterConfig: { companyParam: null, finYearParam: null, projectParam: "projectId", singleDateParam: null, dateFromParam: null, dateToParam: null },
    columns: [
      { header: "Project", accessor: "ProjectName" },
      { header: "Unit Type", accessor: "UnitType" },
      { header: "Total Units", accessor: "TotalUnits" },
      { header: "Booked Units", accessor: "BookedUnits" },
      { header: "Available Units", accessor: "AvailableUnits" },
    ],
  },
];
