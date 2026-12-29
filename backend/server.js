require("./config/env").loadEnv();

const isDev = process.env.NODE_ENV === "development";
const isTest = process.env.NODE_ENV === "test";

const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const compression = require("compression");

const { connectDB, closeDB } = require("./db");
const { startCrmSlaEngine } = require("./services/crmSlaEngine");
const { startFollowupReminderEngine } = require("./services/fixedAssetFollowupReminders");
const { startSiteVisitReminderEngine } = require("./services/saSiteVisitReminders");
const { startAutoDepreciationEngine } = require("./services/fixedAssetAutoDepreciation");
const { startPoPaymentReminderEngine } = require("./services/poPaymentReminders");
const { startSecurityResidentSyncEngine } = require("./services/securityResidentSync");
const { startVisitorSweepEngine } = require("./services/securityVisitors");
const { startTrackingSweepEngine } = require("./services/securityTracking");
const { startDueDemandEngine } = require("./services/crmDemandScheduler");
const { startCrmReminderEngine, stopCrmReminderEngine } = require("./services/crmReminderEngine");
const authMiddleware = require("./middleware/auth");
const { attachRateLimitUser, rateLimitKey, loginRateLimitKey } = require("./middleware/rateLimitIdentity");
const { attachProjectScope } = require("./services/projectScope");
const rateLimit = require("express-rate-limit");
const { RedisStore } = require("rate-limit-redis");

const logger = require("./logger");
const requestLogger = require("./requestLogger");
const {
  addRequestTiming,
  requestTimeout,
} = require("./middleware/requestObservability");

const { safeLoadRoutes, printRoutesSummary } = require("./utils/loadRoutes");
const http = require("http");
const { initSocket } = require("./socket");
const { isOriginAllowed } = require("./config/origins");
const { validateApprovalModuleMap } = require("./services/approvalService");

// ─── Crash visibility ───────────────────────────────────────────────────────
// Node has no default handler for these, so without one an uncaught error in
// a fire-and-forget async call (a socket handler, a cron job, a .catch()-less
// promise anywhere in the app) kills the entire process with only whatever
// happened to be on stdout at that moment — often nothing, if stdout isn't
// being captured by whatever runs `node server.js` on the live server. Log
// first so the failure is diagnosable, then let Node exit as it already
// would (this does not change crash-vs-continue behavior, only visibility).
if (!isTest) {
  process.on("unhandledRejection", (reason) => {
    logger.error(
      { event: "UNHANDLED_REJECTION", err: reason instanceof Error ? reason.stack : reason },
      "Unhandled promise rejection — process will exit",
    );
  });
  process.on("uncaughtException", (err) => {
    logger.error(
      { event: "UNCAUGHT_EXCEPTION", err: err?.stack || err },
      "Uncaught exception — process will exit",
    );
    process.exit(1);
  });
}

const {
  getRedis,
  noteRedisFailure,
  closeRedis,
  redisZScore,
  incrGlobalRequests,
  pfaddActiveUser,
  getSystemMetrics,
  trackHourLoad,
  getPredictedRPM,
  getDynamicLimit,
} = require("./redis");

// ─── Banner ──────────────────────────────────────────────────────────────────
function printBanner(port) {
  if (!isDev) return;

  // ANSI helpers — raw codes work even when chalk/picocolors suppress colour
  const R  = "\x1b[0m";
  const b  = (s) => `\x1b[1m${s}${R}`;
  const dim = (s) => `\x1b[2m${s}${R}`;
  const violet = (s) => `\x1b[38;5;135m${s}${R}`;
  const indigo = (s) => `\x1b[38;5;105m${s}${R}`;
  const cyan   = (s) => `\x1b[38;5;87m${s}${R}`;
  const green  = (s) => `\x1b[38;5;120m${s}${R}`;
  const amber  = (s) => `\x1b[38;5;221m${s}${R}`;
  const slate  = (s) => `\x1b[38;5;246m${s}${R}`;

  const env     = process.env.NODE_ENV || "development";
  const node    = process.version;
  const time    = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true });
  const memMB   = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
  const pid     = process.pid;
  const routes  = ALL_ROUTES.length;
  const envColor = env === "production" ? amber : green;

  // Visual width (printable chars only, not ANSI escapes)
  const W = 52;
  const pad = (s, len) => {
    // strip ANSI for length calc
    const plain = s.replace(/\x1b\[[0-9;]*m/g, "");
    return s + " ".repeat(Math.max(0, len - plain.length));
  };

  const border = indigo("╭" + "─".repeat(W) + "╮");
  const sep    = indigo("├" + "─".repeat(W) + "┤");
  const foot   = indigo("╰" + "─".repeat(W) + "╯");
  const bar    = (content) => `${indigo("│")} ${pad(content, W - 2)} ${indigo("│")}`;
  const kv     = (icon, label, val) =>
    bar(`${slate(icon)}  ${dim(label.padEnd(6))}  ${val}`);

  const lines = [
    "",
    border,
    bar(""),
    bar(`  ${b(violet("◆  CivilierERP"))}  ${slate("API Server")}`),
    bar(`     ${dim("Rajwada Infotech  ·  v1.0.0")}`),
    bar(""),
    sep,
    bar(""),
    kv("→", "URL",  cyan(`http://localhost:${port}`)),
    kv("⬡", "ENV",  envColor(env)),
    kv("◎", "NODE", slate(node)),
    kv("⊙", "PID",  slate(String(pid))),
    kv("◈", "MEM",  slate(`${memMB} MB`)),
    kv("⏱", "TIME", slate(time)),
    kv("⊞", "ROUTES", slate(`${routes} registered`)),
    bar(""),
    foot,
    "",
  ];

  process.stdout.write(lines.join("\n") + "\n");
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function makeStore(prefix) {
  const store = new RedisStore({
    prefix,
    sendCommand: (...args) =>
      getRedis()
        .then((client) => client.call(...args))
        .catch((err) => {
          if (err?.code !== "REDIS_COOL_OFF") noteRedisFailure(err);
          throw err;
        }),
  });
  // The store loads its scripts as soon as it is made; with Redis down at start-up those loads fail with no one
  // waiting on them (an unhandled rejection). It loads them again on first use, so the failures can be dropped here.
  store.incrementScriptSha?.catch?.(() => {});
  store.getScriptSha?.catch?.(() => {});
  return store;
}

function isLocalRequest(req) {
  const ip = req.ip || req.socket?.remoteAddress || "";
  return (
    ip === "::1" ||
    ip === "127.0.0.1" ||
    ip === "::ffff:127.0.0.1" ||
    ip.includes("127.0.0.1")
  );
}

// ─── Routes ──────────────────────────────────────────────────────────────────
const ALL_ROUTES = [
  { path: "/api/amendments", file: "./routes/amendmentLog" },
  { path: "/api/doc-amendments", file: "./routes/docAmendments" },
  { path: "/api/audit-trail", file: "./routes/auditTrail" },
  { path: "/api/roles", file: "./routes/roles" },
  { path: "/api/user-rights", file: "./routes/userRights" },
  { path: "/api/user-widget-rights", file: "./routes/userWidgetRights" },
  { path: "/api/user-project-access", file: "./routes/userProjectAccess" },
  { path: "/api/activity-comments", file: "./routes/activityComments" },
  { path: "/api/account-group", file: "./routes/accountGroup" },
  { path: "/api/account-head", file: "./routes/accountHeadMaster" },
  { path: "/api/activity-master", file: "./routes/activityMaster" },
  { path: "/api/dpr-tag-master", file: "./routes/dprTagMaster" },
  { path: "/api/dpr-floor-master", file: "./routes/dprFloorMaster" },
  { path: "/api/dpr-layout-drawings", file: "./routes/dprLayoutDrawings" },
  { path: "/api/engineering-activity-master", file: "./routes/engineeringActivityMaster" },
  { path: "/api/equipment-master", file: "./routes/equipmentMaster" },
  { path: "/api/bank-master", file: "./routes/bankMaster" },
  { path: "/api/partner-master", file: "./routes/partnerMaster" },
  { path: "/api/billing-terms", file: "./routes/billingTerms" },
  { path: "/api/card-master", file: "./routes/cardMaster" },
  { path: "/api/cheque-master", file: "./routes/chequeMaster" },
  { path: "/api/return-reason-master", file: "./routes/returnReasonMaster" },
  { path: "/api/payment-reason-master", file: "./routes/paymentReasonMaster" },
  { path: "/api/loan-sanction", file: "./routes/loanSanction" },
  { path: "/api/cost-center", file: "./routes/costCenter" },
  { path: "/api/employee-master", file: "./routes/employeeMaster" },
  { path: "/api/designation-master", file: "./routes/designationMaster" },
  { path: "/api/candidate-master", file: "./routes/candidateMaster" },
  { path: "/api/shift-master", file: "./routes/shiftMaster" },
  { path: "/api/legal/masters", file: "./routes/legal/legalMasters" },
  { path: "/api/legal/land", file: "./routes/legal/landPipeline" },
  { path: "/api/legal/land-docs", file: "./routes/legal/landDocuments" },
  { path: "/api/legal/land-reports", file: "./routes/legal/landReports" },
  { path: "/api/legal/portal-api", file: "./routes/legal/portalApi" },
  { path: "/api/legal/diligence", file: "./routes/legal/dueDiligence" },
  { path: "/api/legal/enquiry-search", file: "./routes/legal/enquirySearch" },
  { path: "/api/legal/deed-reg", file: "./routes/legal/deedRegistration" },
  { path: "/api/legal/flow", file: "./routes/legal/landFlow" },
  { path: "/api/legal/reminders", file: "./routes/legal/legalReminders" },
  { path: "/api/legal/verification-reports", file: "./routes/legal/verificationReports" },
  { path: "/api/legal/verification", file: "./routes/legal/verification" },
  { path: "/api/legal/amendments", file: "./routes/legal/landAmendment" },
  { path: "/api/legal/intel", file: "./routes/legal/landIntel" },
  { path: "/api/legal", file: "./routes/legal/legalOperations" },
  { path: "/api/grace-time-master", file: "./routes/graceTimeMaster" },
  { path: "/api/snap-type-master", file: "./routes/snapTypeMaster" },
  { path: "/api/employee-requests", file: "./routes/employeeRequests" },
  { path: "/api/hr-policy-settings", file: "./routes/hrPolicySettings" },
  { path: "/api/app-error-log", file: "./routes/clientErrorLog" },
  { path: "/api/work-location-master", file: "./routes/workLocationMaster" },
  { path: "/api/holiday-master", file: "./routes/holidayMaster" },
  { path: "/api/deduction-addition-master", file: "./routes/deductionAdditionMaster" },
  { path: "/api/salary-structure", file: "./routes/salaryStructure" },
  { path: "/api/payroll-run", file: "./routes/payrollRun" },
  { path: "/api/attendance-record", file: "./routes/attendanceRecord" },
  { path: "/api/employee-attendance", file: "./routes/employeeAttendance" },
  { path: "/api/leave-record", file: "./routes/leaveRecord" },
  { path: "/api/employee-portal-admin", file: "./routes/employeePortalAdmin" },
  { path: "/api/employee-notices", file: "./routes/employeeNotice" },
  { path: "/api/overtime-record", file: "./routes/overtimeRecord" },
  { path: "/api/incentive-record", file: "./routes/incentiveRecord" },
  { path: "/api/payroll-reports", file: "./routes/payrollReports" },
  { path: "/api/salary-revision", file: "./routes/salaryRevision" },
  { path: "/api/employee-loan", file: "./routes/employeeLoan" },
  { path: "/api/salary-payment", file: "./routes/salaryPayment" },
  { path: "/api/interviews", file: "./routes/interview" },
  { path: "/api/offer-letter", file: "./routes/offerLetter" },
  { path: "/api/appointment-letter", file: "./routes/appointmentLetter" },
  { path: "/api/payment-terms", file: "./routes/vendorPaymentTerm" },
  { path: "/api/profit-center", file: "./routes/profitCenter" },
  { path: "/api/document-type", file: "./routes/document-type" },
  { path: "/api/doc-selector", file: "./routes/docSelector" },
  { path: "/api/doc-search", file: "./routes/docSearch" },
  { path: "/api/push-devices", file: "./routes/pushDevices" },
  { path: "/api/dependency-bulk-assign", file: "./routes/dependencyBulkAssign" },
  { path: "/api/fin-year", file: "./routes/finYear" },
  { path: "/api/general-ledger", file: "./routes/generalLedger" },
  { path: "/api/hsn", file: "./routes/hsn" },
  { path: "/api/charge-head", file: "./routes/chargeHead" },
  { path: "/api/maintenance", file: "./routes/maintenance" },
  { path: "/api/maintenance-bills", file: "./routes/maintenanceBill" },
  { path: "/api/maintenance-key-custodian", file: "./routes/maintenanceKeyCustodian" },
  { path: "/api/security-attendance", file: "./routes/securityAttendance" },
  // Civilier Security app (mobile/security-intercom): guard / security admin / resident, by role name.
  { path: "/api/security", file: "./routes/securityIntercom" },
  // Maintenance → Ads (super admins only): video ads for the Civilier Security app's residents.
  { path: "/api/security-ads", file: "./routes/securityAds" },
  { path: "/api/electricity-maintenance", file: "./routes/electricityMaintenance" },
  { path: "/api/item-groups", file: "./routes/itemGroup" },
  { path: "/api/item-master", file: "./routes/itemMaster" },
  { path: "/api/tds-master", file: "./routes/tdsMaster" },
  { path: "/api/enterprises", file: "./routes/enterprise" },
  { path: "/api/entry-type", file: "./routes/entryType" },
  { path: "/api/expense-booking", file: "./routes/expenseBooking" },
  { path: "/api/material-chain", file: "./routes/materialChain" },
  { path: "/api/new-payment", file: "./routes/newPayment" },
  { path: "/api/on-account", file: "./routes/onAccount" },
  { path: "/api/received-payment", file: "./routes/receivedPayment" },
  { path: "/api/journal-voucher", file: "./routes/journalVoucher" },
  { path: "/api/fund-transfer", file: "./routes/fundTransfer" },
  { path: "/api/contract", file: "./routes/contract" },
  { path: "/api/reports/journal-voucher", file: "./routes/journalVoucherReports" },
  { path: "/api/purchase-orders", file: "./routes/purchaseOrders" },
  { path: "/api/customer-sale-orders", file: "./routes/customerSaleOrders" },
  { path: "/api/sale-invoices", file: "./routes/saleInvoices" },
  { path: "/api/sales-dashboard", file: "./routes/salesDashboard" },
  { path: "/api/tenants", file: "./routes/tenants" },
  { path: "/api/work-orders", file: "./routes/workOrder" },
  { path: "/api/user-profile", file: "./routes/userProfile" },
  { path: "/api/uom-master", file: "./routes/uomMaster" },
  { path: "/api/item-uom-alternates", file: "./routes/itemUomAlternates" },
  { path: "/api/debit-note", file: "./routes/debitNote" },
  { path: "/api/tc-master", file: "./routes/tcMaster" },
  { path: "/api/transactions", file: "./routes/transactions" },
  { path: "/api/trial-balance", file: "./routes/trialBalance" },
  { path: "/api/financial-statements", file: "./routes/financialStatements" },
  { path: "/api/year-end-close", file: "./routes/yearEndClose" },
  { path: "/api/balance-enquiry", file: "./routes/balanceEnquiry" },
  { path: "/api/vendor-ledger", file: "./routes/vendorLedger" },
  { path: "/api/grns", file: "./routes/grns" },
  { path: "/api/vehicle-in-out", file: "./routes/vehicleInOut" },
  { path: "/api/quality-debit-note", file: "./routes/qualityRejectionDebitNote" },
  { path: "/api/stock-ledger", file: "./routes/stockLedger" },
  { path: "/api/inventory-master", file: "./routes/inventoryMaster" },
  { path: "/api/brs", file: "./routes/brs" },
  { path: "/api/cheque-cancellation", file: "./routes/chequeCancellation" },
  { path: "/api/reports", file: "./routes/reports" },
  { path: "/api/reports/pdc", file: "./routes/pdcReport" },
  { path: "/api/finance-dashboard", file: "./routes/financeDashboard" },
  { path: "/api/material-dashboard", file: "./routes/materialDashboard" },
  { path: "/api/civilworkdpr-dashboard", file: "./routes/civilworkdprDashboard" },
  { path: "/api/engineering", file: "./routes/engineering" },
  { path: "/api/material-issues", file: "./routes/materialIssues" },
  { path: "/api/material-issue-returns", file: "./routes/issueReturn" },
  { path: "/api/material-requests", file: "./routes/materialRequests" },
  { path: "/api/short-close", file: "./routes/shortClose" },
  { path: "/api/quotations", file: "./routes/quotations" },
  { path: "/api/admin-dashboard", file: "./routes/adminDashboard" },
  { path: "/api/user-activity", file: "./routes/userActivity" },
  { path: "/api/contractor-category", file: "./routes/contractorCategory" },
  { path: "/api/dependency", file: "./routes/dependency" },
  { path: "/api/dependency-master", file: "./routes/dependencyMaster" },
  { path: "/api/dependency-activity-assignment", file: "./routes/dependencyActivityAssignment" },
  { path: "/api/civilworkdpr-reports", file: "./routes/civilWorkDprReports" },
  { path: "/api/depreciation-setup", file: "./routes/depreciationSetup" },
  { path: "/api/fixed-assets",       file: "./routes/fixedAssets" },
  { path: "/api/fixed-asset-tagging", file: "./routes/fixedAssetTagging" },
  { path: "/api/fixed-asset-inventory-import", file: "./routes/fixedAssetInventoryImport" },
  { path: "/api/fixed-asset-assignment", file: "./routes/fixedAssetAssignment" },
  { path: "/api/asset-transfer", file: "./routes/assetTransfer" },
  { path: "/api/fixed-asset-quality-check", file: "./routes/fixedAssetQualityCheck" },
  { path: "/api/fixed-asset-maintenance", file: "./routes/fixedAssetMaintenance" },
  { path: "/api/fixed-asset-depreciation-generate", file: "./routes/fixedAssetDepreciationGenerate" },
  { path: "/api/home", file: "./routes/homeActivity" },
  { path: "/api/id-template-master", file: "./routes/idTemplateMaster" },
  { path: "/api/work-progress", file: "./routes/workProgress" },
  { path: "/api/daily-labour", file: "./routes/dailyLabour" },
  { path: "/api/worker-attendance", file: "./routes/workerAttendance" },
  { path: "/api/activity-items", file: "./routes/activityItems" },
  { path: "/api/engineering-activity-items", file: "./routes/engineeringActivityItems" },
  { path: "/api/approval-workflows", file: "./routes/approvalWorkflows" },
  { path: "/api/approval-inbox", file: "./routes/approvalInbox" },
  { path: "/api/script-console", file: "./routes/scriptConsole" },
  { path: "/api/tasks", file: "./routes/tasks" },
  { path: "/api/widgets", file: "./routes/widgets" },
  { path: "/api/widgets/metrics", file: "./routes/widgetMetrics" },
  { path: "/api/tenant-reminders", file: "./routes/tenantReminders" },
  { path: "/api/reminders", file: "./routes/tenantReminders" },
  { path: "/api/applicants", file: "./routes/applicants" },
  { path: "/api/company-master", file: "./routes/companyMaster" },
  { path: "/api/project-master", file: "./routes/projectMaster" },
  { path: "/api/project-type-master", file: "./routes/projectTypeMaster" },
  { path: "/api/crm-gst-rule", file: "./routes/crmGstRule" },
  { path: "/api/crm-naming-pattern", file: "./routes/crmNamingPattern" },
  { path: "/api/plot-facing-master", file: "./routes/plotFacingMaster" },
  { path: "/api/villa-type-master", file: "./routes/villaTypeMaster" },
  { path: "/api/block-master", file: "./routes/blockMaster" },
  { path: "/api/unit-master", file: "./routes/unitMaster" },
  { path: "/api/plot-master", file: "./routes/plotMaster" },
  { path: "/api/room-master", file: "./routes/roomMaster" },
  { path: "/api/unit-layout-overrides", file: "./routes/unitLayoutOverride" },
  { path: "/api/room-category-master", file: "./routes/roomCategoryMaster" },
  { path: "/api/activity-checkpoint", file: "./routes/activityCheckpoint" },
  { path: "/api/unit-bhk-config", file: "./routes/unitBhkConfig" },
  { path: "/api/payment-plan-master", file: "./routes/paymentPlanMaster" },
  { path: "/api/parking-master", file: "./routes/parkingMaster" },
  { path: "/api/parking-slot-master", file: "./routes/parkingSlotMaster" },
  { path: "/api/extra-charge-master", file: "./routes/extraChargeMaster" },
  { path: "/api/department-master", file: "./routes/departmentMaster" },
  { path: "/api/tag-master", file: "./routes/tagMaster" },
  { path: "/api/cancel-template-master", file: "./routes/cancelTemplateMaster" },
  { path: "/api/task-master", file: "./routes/taskMaster" },
  { path: "/api/task-transfer", file: "./routes/taskTransfer" },
  { path: "/api/task-performance-report", file: "./routes/taskPerformanceReport" },
  { path: "/api/followup-recurring", file: "./routes/followupRecurring" },
  { path: "/api/entry-type-doc-followup-report", file: "./routes/entryTypeDocFollowUpReport" },
  { path: "/api/unit-matrix", file: "./routes/unitMatrix" },
  { path: "/api/parking-matrix", file: "./routes/parkingMatrix" },
  { path: "/api/business", file: "./routes/businessRoutes" },
  { path: "/api/tickets", file: "./routes/ticketRoutes" },
  { path: "/api/records", file: "./routes/recordsRoutes" },
  { path: "/api/personal-vault", file: "./routes/personalVault" },
  { path: "/api/signatures", file: "./routes/signatures" },
  { path: "/api/communicator", file: "./routes/communicator" },
  { path: "/api/integrations/partner-keys", file: "./routes/partnerApiKeys" },
  { path: "/api/system/metrics", file: "./routes/systemMetrics" },
  { path: "/api/menu-master", file: "./routes/menuMaster" },
  { path: "/api/menu-type", file: "./routes/menuType" },
  // Backward-compatible plural alias; frontend uses /api/menu-type.
  { path: "/api/menu-types", file: "./routes/menuType" },
  { path: "/api/typeofdoc", file: "./routes/typeofdoc" },
  { path: "/api/boq", file: "./routes/boq" },
  { path: "/api/eng-checks", file: "./routes/engChecks" },
  { path: "/api/engineering/dpr", file: "./routes/dpr" },
  { path: "/api/godowns", file: "./routes/godowns" },
  { path: "/api/stock-transfers", file: "./routes/stockTransfers" },
  { path: "/api/stock-updates", file: "./routes/stockUpdates" },
  { path: "/api/inter-company-transfer", file: "./routes/interCompanyTransfer" },
  { path: "/api/sale-orders", file: "./routes/saleOrders" },
  { path: "/api/widget-catalog", file: "./routes/widgetCatalogAdmin" },
  { path: "/api/page-definitions", file: "./routes/pageDefinitions" },
  { path: "/api/lookups", file: "./routes/lookups" },
  { path: "/api/sa/social-media", file: "./routes/saSocialMedia" },
  { path: "/api/sa/campaigns", file: "./routes/saCampaigns" },
  { path: "/api/sa/ads", file: "./routes/saAds" },
  { path: "/api/sa/ad-sets", file: "./routes/saAdSets" },
  { path: "/api/sa/leads", file: "./routes/saLeads" },
  { path: "/api/sa/lead-import", file: "./routes/saLeadImport" },
  { path: "/api/sa/channel-partners", file: "./routes/saChannelPartners" },
  { path: "/api/sa/lead-activities", file: "./routes/saLeadActivities" },
  { path: "/api/sa/lead-tasks", file: "./routes/saLeadTasks" },
  { path: "/api/sa/lead-distribution", file: "./routes/saLeadDistribution" },
  { path: "/api/sa/inquiry", file: "./routes/saInquiry" },
  { path: "/api/sa/site-visits", file: "./routes/saSiteVisits" },
  { path: "/api/sa/marketing-invoices", file: "./routes/saMarketingInvoices" },
  { path: "/api/sa/commissions", file: "./routes/saCommissions" },
  { path: "/api/sa/dashboard", file: "./routes/saDashboard" },
  { path: "/api/sa/reports", file: "./routes/saReports" },
  { path: "/api/sa/distribution-rules", file: "./routes/saDistributionRules" },
  { path: "/api/sa/teams", file: "./routes/saTeams" },
  { path: "/api/sa/lead-transfers", file: "./routes/saLeadTransfers" },
  { path: "/api/sa/notifications", file: "./routes/saNotifications" },
  // ── CRM Module ──────────────────────────────────────────────────────────────
  { path: "/api/crm/customers",      file: "./routes/crmCustomers"      },
  { path: "/api/crm/leads",          file: "./routes/crmLeads"          },
  { path: "/api/crm/applications",   file: "./routes/crmApplications"   },
  { path: "/api/crm/bookings",       file: "./routes/crmBookings"       },
  { path: "/api/crm/loan-summary",   file: "./routes/crmLoanSummary"    },
  { path: "/api/crm/welcome-calls",     file: "./routes/crmWelcomeCalls"     },
  { path: "/api/crm/welcome-checklist", file: "./routes/crmWelcomeChecklist" },
  { path: "/api/crm/co-applicants",  file: "./routes/crmCoApplicant"    },
  { path: "/api/crm/booking-documents", file: "./routes/crmBookingDocuments" },
  { path: "/api/crm/agreements",     file: "./routes/crmAgreements"     },
  { path: "/api/crm/payments",       file: "./routes/crmPayments"       },
  { path: "/api/crm/money-receipts", file: "./routes/crmMoneyReceipts"  },
  { path: "/api/crm/invoices",       file: "./routes/crmInvoices"       },
  { path: "/api/crm/handover",       file: "./routes/crmHandover"       },
  { path: "/api/crm/service-tickets",file: "./routes/crmServiceTickets" },
  { path: "/api/crm/cancellations",  file: "./routes/crmCancellations"  },
  { path: "/api/crm/refunds",        file: "./routes/crmRefunds"        },
  { path: "/api/crm/resales",        file: "./routes/crmResales"        },
  { path: "/api/crm/transfer-deeds",   file: "./routes/crmTransferDeeds"  },
  { path: "/api/crm/ownership-changes", file: "./routes/crmOwnershipChanges" },
  { path: "/api/crm/customer-360",   file: "./routes/crmCustomer360"    },
  { path: "/api/crm/oc-cc",                file: "./routes/crmOcCc"               },
  { path: "/api/crm/legal-milestones",     file: "./routes/crmLegalMilestones"     },
  { path: "/api/crm/noc",                  file: "./routes/crmNoc"                 },
  { path: "/api/crm/sales-deed",           file: "./routes/crmSalesDeed"           },
  { path: "/api/crm/afs-query-payment",    file: "./routes/crmAfsQueryPayment"     },
  { path: "/api/crm/afs-registry",        file: "./routes/crmAfsRegistry"         },
  { path: "/api/crm/mutation",             file: "./routes/crmMutation"            },
  { path: "/api/crm/pre-possession",       file: "./routes/crmPrePossession"       },
  { path: "/api/crm/possession-notice",    file: "./routes/crmPossessionNotice"    },
  { path: "/api/crm/construction-updates", file: "./routes/crmConstructionUpdates" },
  { path: "/api/crm/dashboard",            file: "./routes/crmDashboard"           },
  { path: "/api/crm/booking-statement",    file: "./routes/crmBookingStatement"    },
  { path: "/api/crm/reports",              file: "./routes/crmReports"             },
  { path: "/api/crm/customer-bank-details",file: "./routes/crmCustomerBankDetails" },
  { path: "/api/crm/brokerage",            file: "./routes/crmBrokerage"           },
  { path: "/api/crm/brokerage-rate-tiers", file: "./routes/crmBrokerageRateTiers"  },
  { path: "/api/crm/payment-plans",        file: "./routes/crmPaymentPlans"        },
  { path: "/api/crm/project-banks",        file: "./routes/crmProjectBanks"        },
  { path: "/api/crm/milestone-master",     file: "./routes/crmMilestoneMaster"     },
  { path: "/api/crm/parking",              file: "./routes/crmParking"             },
  { path: "/api/crm/project-auto-setup",   file: "./routes/crmProjectAutoSetup"    },
  { path: "/api/crm/holds",                file: "./routes/crmHolds"               },
  { path: "/api/crm/extra-charges",        file: "./routes/crmExtraCharges"        },
  { path: "/api/crm/booking-amendments",   file: "./routes/crmBookingAmendments"   },
  { path: "/api/crm/sla-engine",           file: "./routes/crmSlaEngine"           },
  { path: "/api/crm/reminders",            file: "./routes/crmReminders"           },
  // /api/crm-portal is registered earlier, before the blanket authMiddleware
  // wall (see above) — it must NOT also be registered here.
];

// ─── createApp ───────────────────────────────────────────────────────────────
async function createApp() {
  const app = express();
  app.locals.startupTime = new Date().toISOString();

  // Exactly one reverse proxy hop sits in front of this process: the nginx
  // container. nginx forwards the real client/ALB IP via X-Forwarded-For,
  // so trust 1 hop — not `true`, which would trust any spoofed header from
  // anywhere and defeat rate limiting and IP-based checks below.
  // TRUST_PROXY_HOPS: how many proxies sit in front of this process. 1 today (nginx); set it to 2 when an
  // AWS load balancer is added in front of nginx, so req.ip is the visitor's address the ALB passed on.
  // Express counts back from the right of X-Forwarded-For, so a visitor sending their own header can't
  // pick the address that gets recorded.
  app.set("trust proxy", Math.max(1, parseInt(process.env.TRUST_PROXY_HOPS || "1", 10) || 1));

  app.disable("x-powered-by");
  // The terminal monitor (npm run monitor): its local-only feed, mounted ahead of the request logger, timeout and
  // compression so the live stream is neither cut off nor buffered; then the tap that hands it every request.
  app.use("/internal/monitor", require("./routes/internalMonitor"));
  app.use(require("./middleware/activityTap"));
  app.use(requestLogger);
  app.use(addRequestTiming);
  app.use(requestTimeout());

  app.use((req, res, next) => {
    res.setHeader("X-Request-Id", req.id || "test");
    next();
  });

  app.use(express.json({
    limit: "10mb",
    // Meta signs its lead deliveries over the exact bytes sent — keep them for that check only.
    verify: (req, _res, buf) => {
      if (/^\/api\/public\/integrations\/(meta-leads|ad-set-leads)\//.test(req.originalUrl)) req.rawBody = buf;
    },
  }));
  app.use(express.urlencoded({ extended: true, limit: "10mb" }));
  // A failed request answers in plain words: what couldn't be done and what to do next (middleware/validateRequest.js).
  app.use("/api", require("./middleware/validateRequest").plainServerErrors);
  // Any successful write anywhere (staff or customer portal) drops every { dropOnAnyWrite } cache — see
  // middleware/writeInvalidator.js.
  app.use("/api", require("./middleware/writeInvalidator").writeInvalidator);
  // Every successful write by a signed-in user, with the record and the values, into the Activity Browser.
  app.use("/api", require("./middleware/activityAudit").activityAudit);

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        if (isOriginAllowed(origin)) {
          callback(null, true);
        } else {
          logger.warn(`[BLOCK] CORS rejected: ${origin}`);
          callback(new Error("Not allowed by CORS"));
        }
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "X-Requested-With",
        "X-Request-Id",
        "X-Page",
        "X-Session-Id",
        "X-Client", // which mobile app sent it (mobile/*/src/services/appSession.ts)
        "X-Skip-Activity-Log",
        "X-Fresh",
      ],
      // A look-up POST's reply says it saved nothing (middleware/activityAudit.js).
      exposedHeaders: ["X-Changes-Nothing"],
      optionsSuccessStatus: 204,
    }),
  );

  app.use(compression());

  // Ticket attachments are served through /api/tickets/file/:filename after auth.
  // Do not expose backend/uploads/tickets statically.

  // Global request tracking
  if (!isTest) {
    app.use((req, res, next) => {
      incrGlobalRequests().catch(() => {});
      trackHourLoad().catch(() => {});
      next();
    });
  }

  // ── Rate limiters ─────────────────────────────────────────────────────────
  // Registered inside createApp() so they apply in ALL environments,
  // including the Vercel serverless entry point (api/index.js) which calls
  // createApp() directly and never goes through startServer().
  if (!isTest) {
    // Per account: 20 attempts / 15 min at one email address (see loginRateLimitKey for why not per IP).
    const loginLimiter = rateLimit({
      windowMs: 15 * 60 * 1000,
      // The Security app's guards sign in on shared gate phones at every shift change: more room per address there.
      max: (req) => (req.get("X-Client") === "mobile-security-intercom" ? 100 : 20),
      message: { error: "Too many login attempts. Try again later." },
      store: makeStore("rl:login:"),
      // Redis down: let the request through rather than fail it with a 500 (see makeStore).
      passOnStoreError: true,
      keyGenerator: loginRateLimitKey,
      skip: (req) => isDev && isLocalRequest(req),
      validate: false,
      standardHeaders: true,
      legacyHeaders: false,
    });
    // Per IP, much higher: one machine trying many accounts. Everyone behind one address (an office, or this
    // server's Docker gateway) shares it, so it must allow a whole company signing in together.
    const loginIpLimiter = rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 600,
      message: { error: "Too many login attempts. Try again later." },
      store: makeStore("rl:login-ip:"),
      // Redis down: let the request through rather than fail it with a 500 (see makeStore).
      passOnStoreError: true,
      skip: (req) => isDev && isLocalRequest(req),
      validate: false,
      standardHeaders: true,
      legacyHeaders: false,
    });

    // Cache the dynamic limit for 10 s to avoid 3 Redis round-trips on every
    // request. Without this, page load fires ~15 concurrent requests and each
    // one awaits redisZScore + getSystemMetrics + getPredictedRPM, causing
    // 2-3 s queuing before the route handler even starts.
    // Per person: the limit depends on that person's engagement score, so it is cached per user (a single shared value
    // gave everyone the limit of whoever was looked up last). The system load part is shared and cached on its own.
    const _limitCache = new Map(); // userId -> { limit, at }
    let _load = { rpm: 0, memoryUsage: 0, at: 0 };
    async function getDynamicLimitCached(userId) {
      const now = Date.now();
      const hit = _limitCache.get(userId);
      if (hit && now - hit.at < 10_000) return hit.limit;
      try {
        if (now - _load.at >= 10_000) {
          const metrics = await getSystemMetrics();
          const predictedRPM = await getPredictedRPM();
          _load = { rpm: predictedRPM || metrics.rpm, memoryUsage: metrics.memoryUsage, at: now };
        }
        const score = Number((await redisZScore("engagement:score", userId)) || 0);
        const limit = getDynamicLimit(score, _load.rpm, _load.memoryUsage);
        _limitCache.set(userId, { limit, at: now });
        if (_limitCache.size > 5000) _limitCache.delete(_limitCache.keys().next().value);
        return limit;
      } catch {
        return hit?.limit ?? 500;
      }
    }

    // The limiter runs before authentication, so req.user does not exist yet: the person is identified from a
    // verified token by attachRateLimitUser (see middleware/rateLimitIdentity.js) and gets a bucket of their own.
    const apiLimiter = rateLimit({
      windowMs: 60 * 1000,
      max: async (req) => {
        // The Civilier Security app (guards on shift, residents waiting at the gate) keeps live screens open all day:
        // a much higher ceiling per person, and for its sign-in screen at the shared address.
        if (req.get("X-Client") === "mobile-security-intercom") return req.rateLimitUserId == null && req.rateLimitPortalId == null ? 5000 : 3000;
        if (req.rateLimitUserId == null) return 1000;
        try {
          return await getDynamicLimitCached(req.rateLimitUserId);
        } catch (err) {
          logger.warn(
            { event: "RATE_LIMIT_FALLBACK", err },
            "Using default limit due to Redis issue",
          );
          return 500;
        }
      },
      store: makeStore("rl:api:"),
      // Redis down: let the request through rather than fail it with a 500 (see makeStore).
      passOnStoreError: true,
      // Inside app.use("/api", ...) req.path has the "/api" stripped ("/user-activity"), so this must read the full URL -
      // comparing req.path with "/api/user-activity" never matched, and every logged action cost a second request.
      skip: (req) => req.originalUrl.startsWith("/api/user-activity"),
      keyGenerator: rateLimitKey,
      validate: false,
      standardHeaders: true,
      legacyHeaders: false,
    });

    app.use("/api/users/login", loginIpLimiter, loginLimiter);
    app.use("/api/users/device-login", loginIpLimiter, loginLimiter);
    app.use("/api", attachRateLimitUser);
    app.use("/api", apiLimiter);
  }

  // Maintenance switch (Admin > System Maintenance): while on, only a super admin gets past this.
  app.use("/api", require("./middleware/maintenanceGate").maintenanceGate);

  app.get("/", (req, res) => res.send("CivilierERP API running"));
  app.use("/health", require("./routes/health"));
  app.use("/api/users", require("./routes/users"));
  app.use("/api/public-stats", require("./routes/publicStats"));
  // Version number is not sensitive — served publicly so the Login/Landing
  // footers (pre-auth) can show the real DB-driven version, not "…".
  app.use("/api/app-version", require("./routes/appVersion"));
  // "New: X just launched" badge on the Login page — public/pre-auth for
  // the same reason as app-version above.
  app.use("/api/feature-announcement", require("./routes/featureAnnouncement"));
  // Maintenance status is public (the Maintenance page polls it); changing it needs a super admin token.
  app.use("/api/system-maintenance", require("./routes/systemMaintenance"));
  // APK Manager. Registered here, before the blanket staff auth wall, because
  // GET /latest is called by the mobile apps on launch (possibly before login)
  // to check for an update. Every other route in the file carries its own
  // authenticateToken + requirePageRight, so publishing/listing stays gated.
  app.use("/api/app-releases", require("./routes/appReleases"));
  // Customer portal manages its own auth entirely (public /login using the
  // separate CrmCustomerPortalUser table + JWT, then portalAuth for
  // everything past that) — same reason /api/users is registered here
  // rather than below. Registered before the blanket staff authMiddleware
  // so a customer who has never held a staff session can actually reach
  // /login; it used to sit in ALL_ROUTES below the wall, so every request —
  // including login itself — was rejected with "No token provided" before
  // crmPortal.js's own router ever ran.
  app.use("/api/crm-portal", require("./routes/crmPortal"));
  // Civilier Security app for residents: the customer-portal sign-in (its own auth), so it sits before the staff wall too.
  app.use("/api/security-portal", require("./routes/securityPortal"));
  // Channel partners' systems push leads with an API key (Admin → Integrations),
  // never a staff login — so it sits before the staff auth wall like the portal.
  app.use("/api/public/partner-leads", require("./routes/publicPartnerLeads"));
  // Meta / Google call these: the "Connect" sign-in callback and instant Meta lead-form leads.
  app.use("/api/public/integrations", require("./routes/publicIntegrations"));

  // Active user tracking — runs after auth on all /api routes
  app.use("/api", authMiddleware, (req, res, next) => {
    if (req.user?.userId) {
      pfaddActiveUser(req.user.userId).catch(() => {});
    }
    next();
  });

  // Per-user project scoping (req.projectScope: null = unrestricted).
  app.use("/api", attachProjectScope);
  // The Marketing Head switch (Approval Setup), read once per request: req.marketingHead.
  app.use("/api", require("./services/saAccess").attachMarketingHead);
  // HR & Payroll and Legal: names saved and shown in Title Case.
  { const names = require("./middleware/titleCaseNames"); app.use(names.PATHS, names.middleware); }

  // CRM paged lists: served from Redis on repeat (per user + scope), dropped on any successful write.
  {
    const { crmListCache } = require("./middleware/crmListCache");
    app.use("/api/crm", crmListCache);
  }

  if (!isTest) logger.info("[ROUTES] Loading routes...");

  const routeResults = await safeLoadRoutes(app, ALL_ROUTES, {
    baseDir: __dirname,
    logger,
    failFast: false,
    verbose: isDev,
  });

  // DBA route — role-gated, loaded separately
  try {
    app.use(
      "/api/dba",
      authMiddleware,
      require("./middleware/role")("dba", "admin", "director", "super_admin"),
      require("./routes/dba"),
    );
    routeResults.loaded.push("dba");
  } catch (err) {
    logger.error(`[ERR] Route failed [dba]: ${err.message}`);
    routeResults.failed.push({ label: "dba", error: err.message });
  }

  // Supplier Portal route — role-gated to the external "supplier" role only
  try {
    app.use(
      "/api/supplier-portal",
      authMiddleware,
      require("./middleware/role")("supplier"),
      require("./routes/supplierPortal"),
    );
    routeResults.loaded.push("supplier-portal");
  } catch (err) {
    logger.error(`[ERR] Route failed [supplier-portal]: ${err.message}`);
    routeResults.failed.push({ label: "supplier-portal", error: err.message });
  }

  // Employee Portal — the employee's own data, limited to the "employee" role
  try {
    app.use(
      "/api/employee-portal",
      authMiddleware,
      require("./middleware/role")("employee portal"),
      require("./routes/employeePortal"),
    );
    routeResults.loaded.push("employee-portal");
  } catch (err) {
    logger.error(`[ERR] Route failed [employee-portal]: ${err.message}`);
    routeResults.failed.push({ label: "employee-portal", error: err.message });
  }

  if (!isTest) {
    printRoutesSummary(routeResults, logger);
    logger.info(`[OK] Routes loaded: ${routeResults.loaded.length}`);
  }

  // An address no route answers: a sentence the screens can show, not Express's "Cannot GET …" HTML page.
  app.use("/api", (req, res) => {
    res.status(404).json({ error: "This page or record isn't available — it may have been moved or removed. Refresh the page and try again." });
  });

  // ── Global error handler ──────────────────────────────────────────────────
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const statusCode = err.status || err.statusCode || 500;

    req.log?.error(
      {
        err,
        requestId: req.id,
        method: req.method,
        url: req.originalUrl || req.url,
        userId: req.user?.userId,
      },
      `Unhandled error ${statusCode} on ${req.method} ${req.url}`,
    );

    if (isDev) {
      process.stderr.write(
        `\n[ERROR] ${req.method} ${req.originalUrl} => ${statusCode}: ${err.message}\n`,
      );
    }

    res.err = err; // Let pino-http surface the real error
    require("./services/activityFeed").recordError({
      source: "handler",
      level: "error",
      msg: err.message,
      stack: String(err.stack || "").split("\n").slice(1, 4).map((l) => l.trim()).join(" | "),
      status: statusCode,
      method: req.method,
      path: (req.originalUrl || req.url || "").split("?")[0],
      user: req.user?.email || null,
      id: req.id,
    });

    res.status(statusCode).json({
      success: false,
      error: "Internal Server Error",
      message: isDev ? err.message : "Something went wrong",
      requestId: req.id,
    });
  });

  return app;
}

// ─── startServer ─────────────────────────────────────────────────────────────
async function startServer() {
  try {
    logger.info("[DB] Connecting to database...");
    await connectDB();

    validateApprovalModuleMap(logger).catch((err) => {
      logger.warn(
        { event: "APPROVAL_MODULE_VALIDATION_FAILED", err },
        "Approval module startup validation failed",
      );
    });

    const worker = require("./worker");
    await worker.startWorker();

    logger.info("[OK] Database connected");

    const app = await createApp();
    const PORT = process.env.PORT || 5000;
    const httpServer = http.createServer(app);

    initSocket(httpServer);

    const server = httpServer.listen(PORT, () => {
      printBanner(PORT);
      logger.info(`[START] Server ready on port ${PORT}`);
      startCrmSlaEngine();
      startFollowupReminderEngine();
      startSiteVisitReminderEngine();
      startAutoDepreciationEngine();
      startPoPaymentReminderEngine();
      startSecurityResidentSyncEngine();
      startVisitorSweepEngine();
      startTrackingSweepEngine();
      startDueDemandEngine();
      startCrmReminderEngine();
      require("./services/punchOutRequests").startIncompleteSweep();
      require("./services/attendanceMovement").startTrackingLostSweep();
      require("./services/autoPunchOut").startAutoPunchOutSweep();
      require("./services/salaryHistory").startSync();
      require("./services/attendanceRetention").startAttendanceRetention();
      require("./services/probation").startProbationReminders();
      require("./services/candidateSheetSync").startSheetSync();
    });

    setupGracefulShutdown(server, worker);

    return app;
  } catch (err) {
    logger.error(`[FATAL] Server failed to start: ${err.message}`);
    process.exit(1);
  }
}

// ─── Graceful shutdown ────────────────────────────────────────────────────────
function setupGracefulShutdown(server, worker) {
  let shuttingDown = false;

  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;

    logger.warn(
      { event: "SHUTDOWN_START", signal },
      "Graceful shutdown started",
    );

    const forceExitTimer = setTimeout(
      () => {
        logger.fatal(
          { event: "SHUTDOWN_FORCE_EXIT", signal },
          "Graceful shutdown timed out",
        );
        process.exit(1);
      },
      Number(process.env.SHUTDOWN_TIMEOUT_MS || 10000),
    );
    forceExitTimer.unref();

    server.close(async (err) => {
      if (err) {
        logger.error(
          { event: "HTTP_SERVER_CLOSE_ERROR", err },
          "HTTP close failed",
        );
      }

      try {
        stopCrmReminderEngine();
        worker?.stopWorker?.();
        await closeRedis();
        await closeDB();
        logger.info(
          { event: "SHUTDOWN_DONE", signal },
          "Graceful shutdown complete",
        );
        process.exit(err ? 1 : 0);
      } catch (closeErr) {
        logger.error(
          { event: "SHUTDOWN_CLOSE_ERROR", err: closeErr },
          "Graceful shutdown failed",
        );
        process.exit(1);
      }
    });
  }

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

// ─── Exports ──────────────────────────────────────────────────────────────────
module.exports = { startServer, createApp };

if (!isTest) {
  startServer();
}
