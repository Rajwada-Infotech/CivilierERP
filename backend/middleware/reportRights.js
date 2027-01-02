// Reports Rights: each report on the Reports page has a right of its own, "report-<id>" (View, Export), set on
// Admin > Rights > Reports for a role or a person. It gives that report's figures only. The page the figures also
// belong to keeps its own right in Menu Rights, and neither gives the other.
//
// The Reports page asks for a report at /api/reports/run/<id>. The report's right is checked here, then the request goes
// on to the list below that already serves it, which no longer asks for its page's right (REPORT_CALL). Everything else
// in that list still applies: the person's projects, and a salesperson's own figures.
const { requirePageRight } = require("./requirePageRight");
const { REPORT_CALL } = require("./permissions");

// `only`: what the report is limited to, whatever is asked. `also`: the other addresses a report reads, under its path.
// A new report: add it here, to src/pages/reports/defs, and to dbo.PageDefinitions (registry.test.tsx checks all three).
const REPORTS = {
  // Finance
  "payment-register": { path: "/api/new-payment" },
  "payment-reason-report": { path: "/api/payment-reason-master/report" },
  "received-payment": { path: "/api/received-payment" },
  "emi-register": { path: "/api/received-payment", only: { isEmi: "1" } },
  "pending-payment": { path: "/api/new-payment", only: { status: "Pending" } },
  "expense-register": { path: "/api/expense-booking" },
  "vendor-ledger-report": { path: "/api/vendor-ledger", also: /^\/(all-transactions|search|\d+\/(summary|transactions))$/ },
  "bank-report": { path: "/api/brs" },
  "brs-report": { path: "/api/brs" },
  "ledger-report": { path: "/api/general-ledger/transactions" },
  "journal-voucher-report": { path: "/api/reports/journal-voucher/list" },
  "cancelled-cheques-report": { path: "/api/cheque-cancellation" },
  "on-account-report": { path: "/api/on-account/report" },
  "pdc-report": { path: "/api/reports/pdc" },
  "tds-report": { path: "/api/reports/tds" },
  // Material
  "bounced-cheques": { path: "/api/brs", only: { status: "bounced", hideDummyBank: "true" } },
  "inter-company-transfer-report": { path: "/api/inter-company-transfer" },
  "po-register": { path: "/api/purchase-orders" },
  "po-item-register": { path: "/api/purchase-orders/item-register" },
  "grn-register": { path: "/api/grns/register" },
  "pending-mr-report": { path: "/api/material-requests/pending-report" },
  "issue-register": { path: "/api/material-issues" },
  "stock-summary": { path: "/api/inventory-master" },
  "work-order-register": { path: "/api/work-orders" },
  "boq-register": { path: "/api/boq" },
  "work-done": { path: "/api/engineering/work-done" },
  "quality-debit-note-report": { path: "/api/quality-debit-note" },
  // Civil Work DPR
  "worker-attendance": { path: "/api/worker-attendance/report" },
  "cwd-activity-status": { path: "/api/civilworkdpr-reports/activity-status" },
  "cwd-overdue": { path: "/api/civilworkdpr-reports/overdue" },
  "cwd-engineer-workload": { path: "/api/civilworkdpr-reports/engineer-workload" },
  "cwd-quality-checks": { path: "/api/civilworkdpr-reports/quality-checks" },
  "cwd-daily-reports": { path: "/api/civilworkdpr-reports/daily-reports" },
  "cwd-user-daily-work": { path: "/api/civilworkdpr-reports/user-daily-work" },
  "cwd-tag-wise": { path: "/api/civilworkdpr-reports/tag-wise" },
  "cwd-daily-updates": { path: "/api/civilworkdpr-reports/daily-updates" },
  "cwd-daily-labour": { path: "/api/daily-labour" },
  // Admin
  "invoice-register": { path: "/api/reports/invoice-register" },
  "supplier-report": { path: "/api/enterprises", only: { business_type: "S" } },
  "pending-requests": { path: "/api/approval-inbox" },
  "user-activity": { path: "/api/user-activity" },
  // Fixed Asset
  "asset-transfer-report": { path: "/api/asset-transfer" },
  "fa-depreciation-summary-report": { path: "/api/fixed-assets/depreciation-summary" },
  "fa-depreciation-history-report": { path: "/api/fixed-assets/depreciation-history" },
  "fa-owner-report": { path: "/api/fixed-assets" },
  "fa-maintenance-report": { path: "/api/fixed-asset-maintenance" },
  // Follow-Up
  // Sales Automation
  "sa-lead-results": { path: "/api/sa/reports/lead-results" },
  "sa-month-by-month": { path: "/api/sa/reports/month-by-month" },
  "sa-sales-team": { path: "/api/sa/reports/sales-team" },
  "sa-first-call": { path: "/api/sa/reports/first-call" },
  "sa-site-visits": { path: "/api/sa/reports/site-visits" },
  "sa-lost-leads": { path: "/api/sa/reports/lost-leads" },
  "sa-units-shown": { path: "/api/sa/reports/units-shown" },
  // CRM
  "crm-booking-register": { path: "/api/crm/reports/booking-register" },
  "crm-payment-collection": { path: "/api/crm/reports/payment-collection" },
  "crm-receipt-register": { path: "/api/crm/reports/receipt-register" },
  "crm-overdue-payments": { path: "/api/crm/reports/overdue-payments" },
  "crm-brokerage-report": { path: "/api/crm/reports/brokerage-report" },
  "crm-cancellation-report": { path: "/api/crm/reports/cancellation-report" },
  "crm-booking-status-summary": { path: "/api/crm/reports/booking-status-summary" },
  "crm-customer-report": { path: "/api/crm/reports/customer-report" },
  "crm-application-funnel": { path: "/api/crm/reports/application-funnel" },
  "crm-service-tickets": { path: "/api/crm/reports/service-tickets" },
  "crm-legal-milestones": { path: "/api/crm/reports/legal-milestones" },
  "crm-noc-report": { path: "/api/crm/reports/noc-report" },
  "crm-sales-deed-report": { path: "/api/crm/reports/sales-deed-report" },
  "crm-handover-report": { path: "/api/crm/reports/handover-report" },
  "crm-agreement-report": { path: "/api/crm/reports/agreement-report" },
  "crm-welcome-call-report": { path: "/api/crm/reports/welcome-call-report" },
  "crm-parking-report": { path: "/api/crm/reports/parking-report" },
  "crm-possession-notice-report": { path: "/api/crm/reports/possession-notice-report" },
  "crm-pre-possession-report": { path: "/api/crm/reports/pre-possession-report" },
  "crm-construction-updates": { path: "/api/crm/reports/construction-updates" },
  "crm-aging-analysis": { path: "/api/crm/reports/aging-analysis" },
  "crm-inventory-status": { path: "/api/crm/reports/inventory-status" },
  // Legal
  "legal-land-register": { path: "/api/legal/land-reports/land-register" },
  "legal-project-land": { path: "/api/legal/land-reports/project-land" },
  "legal-enquiry-register": { path: "/api/legal/land-reports/enquiry-register" },
  "legal-current-ownership": { path: "/api/legal/land-reports/current-ownership" },
  "legal-ownership-history": { path: "/api/legal/land-reports/ownership-history" },
  "legal-joint-ownership": { path: "/api/legal/land-reports/joint-ownership" },
  "legal-inheritance": { path: "/api/legal/land-reports/inheritance" },
  "legal-pending-documents": { path: "/api/legal/land-reports/pending-documents" },
  "legal-rejected-documents": { path: "/api/legal/land-reports/rejected-documents" },
  "legal-legal-cases": { path: "/api/legal/land-reports/legal-cases" },
  "legal-mortgages": { path: "/api/legal/land-reports/mortgages" },
  "legal-legal-hold": { path: "/api/legal/land-reports/legal-hold" },
  "legal-purchases": { path: "/api/legal/land-reports/purchases" },
  "legal-sales": { path: "/api/legal/land-reports/sales" },
  "legal-valuations": { path: "/api/legal/land-reports/valuations" },
  "legal-registered-deeds": { path: "/api/legal/land-reports/registered-deeds" },
  "legal-mutation-pending": { path: "/api/legal/land-reports/mutation-pending" },
  "legal-mutation-completed": { path: "/api/legal/land-reports/mutation-completed" },
  "legal-workflow-status": { path: "/api/legal/land-reports/workflow-status" },
  "legal-audit": { path: "/api/legal/land-reports/audit" },
  // HR and Payroll
  "hr-salary-register": { path: "/api/payroll-reports/salary-register" },
  "hr-annual-statement": { path: "/api/payroll-reports/annual-statement" },
  "hr-department-salary": { path: "/api/payroll-reports/department-salary" },
  "hr-company-salary": { path: "/api/payroll-reports/company-salary" },
  "hr-pay-heads": { path: "/api/payroll-reports/pay-heads" },
  "hr-employer-contributions": { path: "/api/payroll-reports/employer-contributions" },
  "hr-attendance-deductions": { path: "/api/payroll-reports/attendance-deductions" },
  "hr-loss-of-pay": { path: "/api/payroll-reports/loss-of-pay" },
  "hr-overtime-incentives": { path: "/api/payroll-reports/overtime-incentives" },
  "hr-loans": { path: "/api/payroll-reports/loans" },
  "hr-salary-payments": { path: "/api/payroll-reports/salary-payments" },
  "hr-pending-payments": { path: "/api/payroll-reports/pending-payments" },
  "hr-salary-revisions": { path: "/api/payroll-reports/salary-revisions" },
  "hr-activity-log": { path: "/api/payroll-reports/activity-log" },
};

const reportRight = (id) => `report-${id}`;

/** Mounted on /api, before the routes: turns /reports/run/<id> into the report's own list once its right is checked. */
function runReport(req, res, next) {
  const asked = /^\/reports\/run\/([a-z0-9-]+)(\/[a-z0-9/-]+)?\/?$/i.exec(req.path);
  if (!asked) return next();
  const [, id, rest = ""] = asked;
  const report = Object.hasOwn(REPORTS, id) ? REPORTS[id] : null;
  if (!report || req.method !== "GET" || (rest && !report.also?.test(rest))) return res.status(404).json({ error: "There is no such report." });
  return requirePageRight(reportRight(id), "view")(req, res, (err) => {
    if (err) return next(err);
    const query = new URLSearchParams(req.url.split("?")[1] || "");
    for (const [name, value] of Object.entries(report.only ?? {})) query.set(name, value);
    req[REPORT_CALL] = true;
    req.url = `${report.path.slice("/api".length)}${rest}?${query}`;
    return next();
  });
}

module.exports = { REPORTS, reportRight, runReport };
