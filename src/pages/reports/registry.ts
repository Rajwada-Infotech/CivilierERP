import { UsersRound, Scale, ClipboardList, IndianRupee, Boxes, Settings2, Megaphone, Cpu, ListChecks, HardHat } from "lucide-react";
import { CIVIL_WORK_DPR_REPORTS } from "@/pages/reports/defs/civilWorkDpr";
import { CORE_REPORTS } from "@/pages/reports/defs/core";
import { FOLLOWUP_REPORTS } from "@/pages/reports/defs/followup";
import { LEGAL_REPORTS } from "@/pages/reports/defs/legal";
import { SALES_CRM_REPORTS } from "@/pages/reports/defs/salesCrm";
import { PAYROLL_REPORTS } from "@/pages/reports/defs/payroll";
import type { ModuleSection, ReportDef } from "@/pages/reports/types";

// Every report (each needs its line in backend/middleware/reportRights.js and its right in dbo.PageDefinitions), assembled from the per-module definition files, and the module sections that group them.
export const ALL_REPORTS: ReportDef[] = [...CORE_REPORTS, ...CIVIL_WORK_DPR_REPORTS, ...SALES_CRM_REPORTS, ...FOLLOWUP_REPORTS, ...LEGAL_REPORTS, ...PAYROLL_REPORTS];

export const REPORT_MAP = new Map(ALL_REPORTS.map((r) => [r.id, r]));

// ── Module sections ───────────────────────────────────────────────────────────

export const MODULE_SECTIONS: ModuleSection[] = [
  {
    id: "finance",
    label: "Finance",
    accent: "#6366f1",
    description: "Payments, receipts, bank reconciliation & ledgers",
    icon: IndianRupee,
    reportIds: [
      "payment-register",
      "payment-reason-report",
      "received-payment",
      "emi-register",
      "pending-payment",
      "expense-register",
      "vendor-ledger-report",
      "bank-report",
      "brs-report",
      "ledger-report",
      "journal-voucher-report",
      "on-account-report",
      "pdc-report",
      "cancelled-cheques-report",
      "tds-report",
    ],
  },
  {
    id: "material",
    label: "Material",
    accent: "#10b981",
    description: "Purchase orders, GRN, stock, issues & work orders",
    icon: Boxes,
    reportIds: [
      "po-register",
      "po-item-register",
      "grn-register",
      "pending-mr-report",
      "issue-register",
      "stock-summary",
      "inter-company-transfer-report",
      "asset-transfer-report",
      "work-order-register",
      "boq-register",
      "work-done",
      "worker-attendance",
      "bounced-cheques",
      "quality-debit-note-report",
    ],
  },
  {
    id: "civilworkdpr",
    label: "Civil Work DPR",
    accent: "#0ea5e9",
    description: "Activity status, overdue work, engineer workload, quality checks, daily updates, attendance & labour",
    icon: HardHat,
    reportIds: [
      "cwd-activity-status",
      "cwd-overdue",
      "cwd-engineer-workload",
      "cwd-quality-checks",
      "cwd-daily-reports",
      "cwd-user-daily-work",
      "cwd-tag-wise",
      "cwd-daily-updates",
      "worker-attendance",
      "cwd-daily-labour",
    ],
  },
  {
    id: "admin",
    label: "Admin",
    accent: "#f59e0b",
    description: "Invoices, suppliers, approval requests & user activity",
    icon: Settings2,
    reportIds: [
      "invoice-register",
      "supplier-report",
      "pending-requests",
      "user-activity",
    ],
  },
  {
    id: "fixed-asset",
    label: "Fixed Asset",
    accent: "#8b5cf6",
    description: "Asset register, tagging, transfers & depreciation setup",
    icon: Cpu,
    reportIds: [
      "fa-depreciation-summary-report",
      "fa-depreciation-history-report",
      "asset-transfer-report",
      "fa-owner-report",
      "fa-maintenance-report",
    ],
  },
  {
    id: "followup",
    label: "Follow-Up",
    accent: "#0d9488",
    description: "Task performance, delays & entry-type/document follow-up activity",
    icon: ListChecks,
    reportIds: [
      "task-performance-report",
      "tag-performance-report",
      "entry-type-doc-followup-report",
    ],
  },
  {
    id: "sales-automation",
    label: "Sales Automation",
    accent: "#d946ef",
    description: "Lead results, sales team, first calls, site visits & lost leads",
    icon: Megaphone,
    // Filled from the server's list (useSalesReports).
    reportIds: [],
  },
  {
    id: "crm",
    label: "CRM",
    accent: "#0891b2",
    description: "Bookings, collections, aging, inventory, legal, handover & after-sales",
    icon: ClipboardList,
    reportIds: [
      "crm-booking-register",
      "crm-payment-collection",
      "crm-receipt-register",
      "crm-overdue-payments",
      "crm-brokerage-report",
      "crm-cancellation-report",
      "crm-booking-status-summary",
      "crm-customer-report",
      "crm-application-funnel",
      "crm-service-tickets",
      "crm-legal-milestones",
      "crm-noc-report",
      "crm-sales-deed-report",
      "crm-handover-report",
      "crm-agreement-report",
      "crm-welcome-call-report",
      "crm-parking-report",
      "crm-possession-notice-report",
      "crm-pre-possession-report",
      "crm-construction-updates",
      "crm-aging-analysis",
      "crm-inventory-status",
    ],
  },
  {
    id: "legal",
    label: "Legal",
    accent: "#7c4a2e",
    description: "Company land: register, ownership, documents, legal cases, loans, sales, deeds, mutation & audit",
    icon: Scale,
    reportIds: LEGAL_REPORTS.map((r) => r.id),
  },
  {
    id: "hr-payroll",
    label: "HR and Payroll",
    accent: "#c026d3",
    description: "Salary register, statements, deductions, loans, payments, revisions & activity log",
    icon: UsersRound,
    reportIds: PAYROLL_REPORTS.map((r) => r.id),
  },
];

/** A report's own right, set on Admin > Rights > Reports (backend/middleware/reportRights.js). */
export const reportRight = (id: string) => `report-${id}`;
/** Where a report is read: the server checks its right there. */
export const reportApi = (id: string) => `/api/reports/run/${id}`;

/** The sections and reports this person may open. The server lists the sales reports (useSalesReports). */
export const sectionsFor = (canAccessPage: (page: string) => boolean, salesReportIds: string[]): ModuleSection[] =>
  MODULE_SECTIONS.map((s) => ({
    ...s,
    reportIds: s.id === "sales-automation" ? salesReportIds : s.reportIds.filter((id) => REPORT_MAP.has(id) && canAccessPage(reportRight(id))),
  })).filter((s) => s.reportIds.length > 0);
