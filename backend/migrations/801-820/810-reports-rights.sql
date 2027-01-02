-- Migration 810: Reports Rights. Every report gets a right of its own (page key "report-<id>", View and Export), set on
-- Admin > Rights > Reports for a role or a person, next to Menu and Widgets. Until now a report followed the page its
-- figures come from, so it could not be given, or held back, on its own.
--
-- Nobody loses a report: a role, or a person with rights of their own, that can open Reports today starts with every
-- report it can open today. Roles without Reports start with none. The starting ticks are written once, with the new
-- rows in PageDefinitions, so running this again changes nothing an admin has set since.
--
-- No GO inside: the temp tables and the "first run" check belong to the whole script.

DECLARE @first BIT = CASE WHEN EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey LIKE 'report-%') THEN 0 ELSE 1 END;

DECLARE @reports TABLE (PageKey NVARCHAR(100) PRIMARY KEY, Label NVARCHAR(200), GroupName NVARCHAR(200), SortOrder INT);
INSERT INTO @reports (PageKey, Label, GroupName, SortOrder) VALUES
  (N'report-payment-register', N'Payment Register', N'Finance', 1000),
  (N'report-payment-reason-report', N'Payment Reason Report', N'Finance', 1005),
  (N'report-received-payment', N'Received Payment', N'Finance', 1010),
  (N'report-emi-register', N'EMI Register', N'Finance', 1015),
  (N'report-pending-payment', N'Pending Payments', N'Finance', 1020),
  (N'report-expense-register', N'Invoice Report', N'Finance', 1025),
  (N'report-vendor-ledger-report', N'Vendor Ledger Report', N'Finance', 1030),
  (N'report-bank-report', N'Bank Report', N'Finance', 1035),
  (N'report-brs-report', N'BRS Report', N'Finance', 1040),
  (N'report-ledger-report', N'Ledger Report', N'Finance', 1045),
  (N'report-journal-voucher-report', N'Journal Voucher', N'Finance', 1050),
  (N'report-cancelled-cheques-report', N'Cancelled Cheques', N'Finance', 1055),
  (N'report-on-account-report', N'On Account', N'Finance', 1060),
  (N'report-pdc-report', N'PDC Report', N'Finance', 1065),
  (N'report-tds-report', N'TDS Report', N'Finance', 1070),
  (N'report-bounced-cheques', N'Bounced Cheques', N'Material', 1075),
  (N'report-inter-company-transfer-report', N'Inter-Company Transfer', N'Material', 1080),
  (N'report-po-register', N'PO Register', N'Material', 1085),
  (N'report-po-item-register', N'PO Item Register', N'Material', 1090),
  (N'report-grn-register', N'GRN Register', N'Material', 1095),
  (N'report-pending-mr-report', N'Pending MR Report', N'Material', 1100),
  (N'report-issue-register', N'Issue Register', N'Material', 1105),
  (N'report-stock-summary', N'Stock Summary', N'Material', 1110),
  (N'report-work-order-register', N'Work Order Register', N'Material', 1115),
  (N'report-boq-register', N'BOQ Register', N'Material', 1120),
  (N'report-work-done', N'Work Done', N'Material', 1125),
  (N'report-quality-debit-note-report', N'Quality Debit Notes', N'Material', 1130),
  (N'report-worker-attendance', N'Worker Attendance', N'Civil Work DPR', 1135),
  (N'report-cwd-activity-status', N'Activity Status', N'Civil Work DPR', 1140),
  (N'report-cwd-overdue', N'Overdue & Due Soon', N'Civil Work DPR', 1145),
  (N'report-cwd-engineer-workload', N'Engineer Workload', N'Civil Work DPR', 1150),
  (N'report-cwd-quality-checks', N'Quality Checks', N'Civil Work DPR', 1155),
  (N'report-cwd-daily-reports', N'Daily Reports', N'Civil Work DPR', 1160),
  (N'report-cwd-user-daily-work', N'User-Wise Daily Work Report', N'Civil Work DPR', 1165),
  (N'report-cwd-tag-wise', N'Tag-Wise Civil Work DPR Report', N'Civil Work DPR', 1170),
  (N'report-cwd-daily-updates', N'Daily Checkpoint Updates', N'Civil Work DPR', 1175),
  (N'report-cwd-daily-labour', N'Daily Labour', N'Civil Work DPR', 1180),
  (N'report-invoice-register', N'Invoice Register', N'Admin', 1185),
  (N'report-supplier-report', N'Supplier Report', N'Admin', 1190),
  (N'report-pending-requests', N'Pending Requests', N'Admin', 1195),
  (N'report-user-activity', N'User Activity', N'Admin', 1200),
  (N'report-asset-transfer-report', N'Asset Transfer Report', N'Fixed Asset', 1205),
  (N'report-fa-depreciation-summary-report', N'Total Depreciation (FA Item Code wise)', N'Fixed Asset', 1210),
  (N'report-fa-depreciation-history-report', N'Monthly Depreciation History', N'Fixed Asset', 1215),
  (N'report-fa-owner-report', N'FA Owner / Custodian (FA Item Code wise)', N'Fixed Asset', 1220),
  (N'report-fa-maintenance-report', N'FA Maintenance & Repair (FA Item Code wise)', N'Fixed Asset', 1225),
  (N'report-task-performance-report', N'Performance Report', N'Follow-Up', 1230),
  (N'report-tag-performance-report', N'Tag Performance Report', N'Follow-Up', 1235),
  (N'report-entry-type-doc-followup-report', N'Entry Type & Document Report', N'Follow-Up', 1240),
  (N'report-sa-lead-results', N'Lead results', N'Sales Automation', 1245),
  (N'report-sa-month-by-month', N'Month by month', N'Sales Automation', 1250),
  (N'report-sa-sales-team', N'Sales team', N'Sales Automation', 1255),
  (N'report-sa-first-call', N'First call', N'Sales Automation', 1260),
  (N'report-sa-site-visits', N'Site visits', N'Sales Automation', 1265),
  (N'report-sa-lost-leads', N'Lost leads', N'Sales Automation', 1270),
  (N'report-sa-units-shown', N'Units shown', N'Sales Automation', 1275),
  (N'report-crm-booking-register', N'Booking Register', N'CRM', 1280),
  (N'report-crm-payment-collection', N'Payment Collection', N'CRM', 1285),
  (N'report-crm-receipt-register', N'Receipt Register', N'CRM', 1290),
  (N'report-crm-overdue-payments', N'Overdue Payments', N'CRM', 1295),
  (N'report-crm-brokerage-report', N'Brokerage Report', N'CRM', 1300),
  (N'report-crm-cancellation-report', N'Cancellation Report', N'CRM', 1305),
  (N'report-crm-booking-status-summary', N'Booking Status Summary', N'CRM', 1310),
  (N'report-crm-customer-report', N'Customer Report', N'CRM', 1315),
  (N'report-crm-application-funnel', N'Application Funnel', N'CRM', 1320),
  (N'report-crm-service-tickets', N'Service Ticket Report', N'CRM', 1325),
  (N'report-crm-legal-milestones', N'Legal Milestone Report', N'CRM', 1330),
  (N'report-crm-noc-report', N'NOC Report', N'CRM', 1335),
  (N'report-crm-sales-deed-report', N'Sales Deed Report', N'CRM', 1340),
  (N'report-crm-handover-report', N'Handover Report', N'CRM', 1345),
  (N'report-crm-agreement-report', N'Agreement Report', N'CRM', 1350),
  (N'report-crm-welcome-call-report', N'Welcome Call Report', N'CRM', 1355),
  (N'report-crm-parking-report', N'Parking Allotment Report', N'CRM', 1360),
  (N'report-crm-possession-notice-report', N'Possession Notice Report', N'CRM', 1365),
  (N'report-crm-pre-possession-report', N'Pre-Possession Inspection', N'CRM', 1370),
  (N'report-crm-construction-updates', N'Construction Update Report', N'CRM', 1375),
  (N'report-crm-aging-analysis', N'Aging Analysis', N'CRM', 1380),
  (N'report-crm-inventory-status', N'Inventory Status', N'CRM', 1385),
  (N'report-legal-land-register', N'Land Property Register', N'Legal', 1390),
  (N'report-legal-project-land', N'Project-wise Land', N'Legal', 1395),
  (N'report-legal-enquiry-register', N'Land Enquiry Register', N'Legal', 1400),
  (N'report-legal-current-ownership', N'Current Ownership', N'Legal', 1405),
  (N'report-legal-ownership-history', N'Complete Ownership History', N'Legal', 1410),
  (N'report-legal-joint-ownership', N'Joint Ownership', N'Legal', 1415),
  (N'report-legal-inheritance', N'Inheritance', N'Legal', 1420),
  (N'report-legal-pending-documents', N'Pending Documents', N'Legal', 1425),
  (N'report-legal-rejected-documents', N'Rejected Documents', N'Legal', 1430),
  (N'report-legal-legal-cases', N'Legal Case Register', N'Legal', 1435),
  (N'report-legal-mortgages', N'Mortgage & Loan Register', N'Legal', 1440),
  (N'report-legal-legal-hold', N'Legal Hold / Dispute', N'Legal', 1445),
  (N'report-legal-purchases', N'Purchase Register', N'Legal', 1450),
  (N'report-legal-sales', N'Sale Register', N'Legal', 1455),
  (N'report-legal-valuations', N'Land Valuation', N'Legal', 1460),
  (N'report-legal-registered-deeds', N'Deed Register', N'Legal', 1465),
  (N'report-legal-mutation-pending', N'Mutation Pending', N'Legal', 1470),
  (N'report-legal-mutation-completed', N'Mutation Completed', N'Legal', 1475),
  (N'report-legal-workflow-status', N'Land Status & Waiting Time', N'Legal', 1480),
  (N'report-legal-audit', N'User Activity / Audit', N'Legal', 1485),
  (N'report-hr-salary-register', N'Salary Register', N'HR and Payroll', 1490),
  (N'report-hr-annual-statement', N'Annual Salary Statement', N'HR and Payroll', 1495),
  (N'report-hr-department-salary', N'Department-wise Salary', N'HR and Payroll', 1500),
  (N'report-hr-company-salary', N'Company-wise Salary', N'HR and Payroll', 1505),
  (N'report-hr-pay-heads', N'Pay Head Summary', N'HR and Payroll', 1510),
  (N'report-hr-employer-contributions', N'Employer Contributions', N'HR and Payroll', 1515),
  (N'report-hr-attendance-deductions', N'Attendance Deductions', N'HR and Payroll', 1520),
  (N'report-hr-loss-of-pay', N'Loss of Pay', N'HR and Payroll', 1525),
  (N'report-hr-overtime-incentives', N'Overtime & Incentives', N'HR and Payroll', 1530),
  (N'report-hr-loans', N'Loans & Advances', N'HR and Payroll', 1535),
  (N'report-hr-salary-payments', N'Salary Payments', N'HR and Payroll', 1540),
  (N'report-hr-pending-payments', N'Pending Salary Payments', N'HR and Payroll', 1545),
  (N'report-hr-salary-revisions', N'Salary Revision History', N'HR and Payroll', 1550),
  (N'report-hr-activity-log', N'Payroll Activity Log', N'HR and Payroll', 1555);

INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
SELECT r.PageKey, r.Label, N'Reports', r.GroupName, N'view,export', r.SortOrder, 1, N'migration-810', GETDATE()
FROM @reports r WHERE NOT EXISTS (SELECT 1 FROM dbo.PageDefinitions d WHERE d.PageKey = r.PageKey);

IF @first = 1
BEGIN
  -- The pages that open each report today, next to the Reports page itself.
  DECLARE @opens TABLE (PageKey NVARCHAR(100), Needs NVARCHAR(100), PRIMARY KEY (PageKey, Needs));
  INSERT INTO @opens (PageKey, Needs) VALUES
  (N'report-payment-register', N'new-payment'),
  (N'report-payment-reason-report', N'new-payment'),
  (N'report-received-payment', N'received-payment'),
  (N'report-emi-register', N'received-payment'),
  (N'report-pending-payment', N'new-payment'),
  (N'report-expense-register', N'expense-booking'),
  (N'report-vendor-ledger-report', N'vendor-ledger'),
  (N'report-bank-report', N'brs'),
  (N'report-brs-report', N'brs'),
  (N'report-ledger-report', N'trial-balance'),
  (N'report-journal-voucher-report', N'reports'),
  (N'report-cancelled-cheques-report', N'cheque-cancellation'),
  (N'report-on-account-report', N'reports'),
  (N'report-pdc-report', N'reports'),
  (N'report-tds-report', N'reports'),
  (N'report-bounced-cheques', N'brs'),
  (N'report-inter-company-transfer-report', N'reports'),
  (N'report-po-register', N'purchase-orders'),
  (N'report-po-item-register', N'purchase-orders'),
  (N'report-grn-register', N'grn-master'),
  (N'report-pending-mr-report', N'reports'),
  (N'report-issue-register', N'reports'),
  (N'report-stock-summary', N'reports'),
  (N'report-work-order-register', N'engineering-work-order'),
  (N'report-work-order-register', N'work-order'),
  (N'report-boq-register', N'boq'),
  (N'report-work-done', N'work-done'),
  (N'report-quality-debit-note-report', N'vehicle-in-out'),
  (N'report-worker-attendance', N'civilworkdpr-worker-attendance'),
  (N'report-cwd-activity-status', N'civilworkdpr-dashboard'),
  (N'report-cwd-activity-status', N'civilworkdpr-activity-reporting'),
  (N'report-cwd-activity-status', N'civilworkdpr-work-done'),
  (N'report-cwd-activity-status', N'civilworkdpr-quality-check'),
  (N'report-cwd-activity-status', N'civilworkdpr-work-transfer'),
  (N'report-cwd-activity-status', N'civilworkdpr-query'),
  (N'report-cwd-overdue', N'civilworkdpr-dashboard'),
  (N'report-cwd-overdue', N'civilworkdpr-activity-reporting'),
  (N'report-cwd-overdue', N'civilworkdpr-work-done'),
  (N'report-cwd-overdue', N'civilworkdpr-quality-check'),
  (N'report-cwd-overdue', N'civilworkdpr-work-transfer'),
  (N'report-cwd-overdue', N'civilworkdpr-query'),
  (N'report-cwd-engineer-workload', N'civilworkdpr-dashboard'),
  (N'report-cwd-engineer-workload', N'civilworkdpr-activity-reporting'),
  (N'report-cwd-engineer-workload', N'civilworkdpr-work-done'),
  (N'report-cwd-engineer-workload', N'civilworkdpr-quality-check'),
  (N'report-cwd-engineer-workload', N'civilworkdpr-work-transfer'),
  (N'report-cwd-engineer-workload', N'civilworkdpr-query'),
  (N'report-cwd-quality-checks', N'civilworkdpr-dashboard'),
  (N'report-cwd-quality-checks', N'civilworkdpr-activity-reporting'),
  (N'report-cwd-quality-checks', N'civilworkdpr-work-done'),
  (N'report-cwd-quality-checks', N'civilworkdpr-quality-check'),
  (N'report-cwd-quality-checks', N'civilworkdpr-work-transfer'),
  (N'report-cwd-quality-checks', N'civilworkdpr-query'),
  (N'report-cwd-daily-reports', N'civilworkdpr-dashboard'),
  (N'report-cwd-daily-reports', N'civilworkdpr-activity-reporting'),
  (N'report-cwd-daily-reports', N'civilworkdpr-work-done'),
  (N'report-cwd-daily-reports', N'civilworkdpr-quality-check'),
  (N'report-cwd-daily-reports', N'civilworkdpr-work-transfer'),
  (N'report-cwd-daily-reports', N'civilworkdpr-query'),
  (N'report-cwd-user-daily-work', N'civilworkdpr-dashboard'),
  (N'report-cwd-user-daily-work', N'civilworkdpr-activity-reporting'),
  (N'report-cwd-user-daily-work', N'civilworkdpr-work-done'),
  (N'report-cwd-user-daily-work', N'civilworkdpr-quality-check'),
  (N'report-cwd-user-daily-work', N'civilworkdpr-work-transfer'),
  (N'report-cwd-user-daily-work', N'civilworkdpr-query'),
  (N'report-cwd-tag-wise', N'civilworkdpr-dashboard'),
  (N'report-cwd-tag-wise', N'civilworkdpr-activity-reporting'),
  (N'report-cwd-tag-wise', N'civilworkdpr-work-done'),
  (N'report-cwd-tag-wise', N'civilworkdpr-quality-check'),
  (N'report-cwd-tag-wise', N'civilworkdpr-work-transfer'),
  (N'report-cwd-tag-wise', N'civilworkdpr-query'),
  (N'report-cwd-daily-updates', N'civilworkdpr-dashboard'),
  (N'report-cwd-daily-updates', N'civilworkdpr-activity-reporting'),
  (N'report-cwd-daily-updates', N'civilworkdpr-work-done'),
  (N'report-cwd-daily-updates', N'civilworkdpr-quality-check'),
  (N'report-cwd-daily-updates', N'civilworkdpr-work-transfer'),
  (N'report-cwd-daily-updates', N'civilworkdpr-query'),
  (N'report-cwd-daily-labour', N'reports'),
  (N'report-invoice-register', N'reports'),
  (N'report-supplier-report', N'reports'),
  (N'report-pending-requests', N'approval-inbox'),
  (N'report-user-activity', N'activity-browser'),
  (N'report-asset-transfer-report', N'asset-transfer'),
  (N'report-fa-depreciation-summary-report', N'fixed-asset-record'),
  (N'report-fa-depreciation-history-report', N'fixed-asset-record'),
  (N'report-fa-owner-report', N'fixed-asset-record'),
  (N'report-fa-owner-report', N'fixed-asset-tagging'),
  (N'report-fa-owner-report', N'fixed-asset-assignment'),
  (N'report-fa-owner-report', N'asset-transfer'),
  (N'report-fa-owner-report', N'fixed-asset-quality-check'),
  (N'report-fa-owner-report', N'fixed-asset-maintenance'),
  (N'report-fa-owner-report', N'fixed-asset-depreciation-generate'),
  (N'report-fa-owner-report', N'fixed-asset-dashboard'),
  (N'report-fa-maintenance-report', N'fixed-asset-maintenance'),
  (N'report-task-performance-report', N'task-performance-report'),
  (N'report-task-performance-report', N'followup-recurring-report'),
  (N'report-tag-performance-report', N'task-performance-report'),
  (N'report-entry-type-doc-followup-report', N'entry-type-doc-followup-report'),
  (N'report-sa-lead-results', N'sa-reports'),
  (N'report-sa-lead-results', N'sa-leads'),
  (N'report-sa-month-by-month', N'sa-reports'),
  (N'report-sa-month-by-month', N'sa-leads'),
  (N'report-sa-sales-team', N'sa-reports'),
  (N'report-sa-sales-team', N'sa-leads'),
  (N'report-sa-first-call', N'sa-reports'),
  (N'report-sa-first-call', N'sa-leads'),
  (N'report-sa-site-visits', N'sa-reports'),
  (N'report-sa-site-visits', N'sa-site-visits'),
  (N'report-sa-lost-leads', N'sa-reports'),
  (N'report-sa-lost-leads', N'sa-leads'),
  (N'report-sa-units-shown', N'sa-reports'),
  (N'report-sa-units-shown', N'sa-leads'),
  (N'report-crm-booking-register', N'crm-bookings'),
  (N'report-crm-payment-collection', N'crm-payments'),
  (N'report-crm-receipt-register', N'crm-payments'),
  (N'report-crm-overdue-payments', N'crm-payments'),
  (N'report-crm-brokerage-report', N'crm-brokerage'),
  (N'report-crm-cancellation-report', N'crm-cancellations'),
  (N'report-crm-booking-status-summary', N'crm-bookings'),
  (N'report-crm-customer-report', N'crm-customers'),
  (N'report-crm-application-funnel', N'crm-applications'),
  (N'report-crm-service-tickets', N'crm-service-tickets'),
  (N'report-crm-legal-milestones', N'crm-legal-milestones'),
  (N'report-crm-noc-report', N'crm-noc'),
  (N'report-crm-sales-deed-report', N'crm-sales-deed'),
  (N'report-crm-handover-report', N'crm-handover'),
  (N'report-crm-agreement-report', N'crm-agreements'),
  (N'report-crm-welcome-call-report', N'crm-welcome-calls'),
  (N'report-crm-parking-report', N'crm-parking-booking'),
  (N'report-crm-possession-notice-report', N'crm-possession-notice'),
  (N'report-crm-pre-possession-report', N'crm-pre-possession'),
  (N'report-crm-construction-updates', N'crm-construction-updates'),
  (N'report-crm-aging-analysis', N'crm-payments'),
  (N'report-crm-inventory-status', N'crm-bookings'),
  (N'report-legal-land-register', N'legal-land-reports'),
  (N'report-legal-project-land', N'legal-land-reports'),
  (N'report-legal-enquiry-register', N'legal-land-reports'),
  (N'report-legal-current-ownership', N'legal-land-reports'),
  (N'report-legal-ownership-history', N'legal-land-reports'),
  (N'report-legal-joint-ownership', N'legal-land-reports'),
  (N'report-legal-inheritance', N'legal-land-reports'),
  (N'report-legal-pending-documents', N'legal-land-reports'),
  (N'report-legal-rejected-documents', N'legal-land-reports'),
  (N'report-legal-legal-cases', N'legal-land-reports'),
  (N'report-legal-mortgages', N'legal-land-reports'),
  (N'report-legal-legal-hold', N'legal-land-reports'),
  (N'report-legal-purchases', N'legal-land-reports'),
  (N'report-legal-sales', N'legal-land-reports'),
  (N'report-legal-valuations', N'legal-land-reports'),
  (N'report-legal-registered-deeds', N'legal-land-reports'),
  (N'report-legal-mutation-pending', N'legal-land-reports'),
  (N'report-legal-mutation-completed', N'legal-land-reports'),
  (N'report-legal-workflow-status', N'legal-land-reports'),
  (N'report-legal-audit', N'legal-land-reports'),
  (N'report-hr-salary-register', N'payroll-reports'),
  (N'report-hr-annual-statement', N'payroll-reports'),
  (N'report-hr-department-salary', N'payroll-reports'),
  (N'report-hr-company-salary', N'payroll-reports'),
  (N'report-hr-pay-heads', N'payroll-reports'),
  (N'report-hr-employer-contributions', N'payroll-reports'),
  (N'report-hr-attendance-deductions', N'payroll-reports'),
  (N'report-hr-loss-of-pay', N'payroll-reports'),
  (N'report-hr-overtime-incentives', N'payroll-reports'),
  (N'report-hr-loans', N'payroll-reports'),
  (N'report-hr-salary-payments', N'payroll-reports'),
  (N'report-hr-pending-payments', N'payroll-reports'),
  (N'report-hr-salary-revisions', N'payroll-reports'),
  (N'report-hr-activity-log', N'payroll-reports');

  -- A role's rights are stored under two kinds of names: the page key itself ("sale order"), or an older module / submodule pair.
  DECLARE @named TABLE (Name NVARCHAR(200), PageKey NVARCHAR(100));
  INSERT INTO @named (Name, PageKey) VALUES
  (N'finance/payments', N'new-payment'), (N'finance/receivedpayments', N'received-payment'), (N'finance/expensebooking', N'expense-booking'),
  (N'finance/transactions', N'trial-balance'), (N'finance/reports', N'reports'), (N'finance/brs', N'brs'),
  (N'material/grn', N'grn-master'), (N'material/purchaseorders', N'purchase-orders'), (N'material/vehicleinout', N'vehicle-in-out'),
  (N'engineering/boq', N'boq'), (N'engineering/workdone', N'work-done'), (N'engineering/workorders', N'engineering-work-order'), (N'engineering/workorders', N'work-order'),
  (N'useractivity/list', N'activity-browser');

  DECLARE @rolePages TABLE (RoleId INT, PageKey NVARCHAR(200));
  INSERT INTO @rolePages (RoleId, PageKey)
  SELECT DISTINCT rr.RoleId, k.PageKey
  FROM dbo.RoleRights rr
  CROSS APPLY (SELECT LOWER(REPLACE(REPLACE(LTRIM(RTRIM(rr.SubModule)), ' ', '-'), '_', '-')) AS PageKey
               UNION SELECT n.PageKey FROM @named n WHERE n.Name = LOWER(REPLACE(rr.Module, ' ', '')) + N'/' + LOWER(REPLACE(rr.SubModule, ' ', ''))) k
  WHERE rr.CanView = 1 AND rr.RoleId IS NOT NULL;

  -- A Marketing Head was shown the Sales and CRM reports only.
  DECLARE @roleReports TABLE (RoleId INT, PageKey NVARCHAR(100), PRIMARY KEY (RoleId, PageKey));
  INSERT INTO @roleReports (RoleId, PageKey)
  SELECT DISTINCT p.RoleId, o.PageKey
  FROM @rolePages p JOIN @rolePages has ON has.RoleId = p.RoleId AND has.PageKey = N'reports'
  JOIN @opens o ON o.Needs = p.PageKey JOIN @reports r ON r.PageKey = o.PageKey JOIN dbo.Role ro ON ro.RId = p.RoleId
  WHERE LOWER(REPLACE(ro.RName, ' ', '_')) <> 'marketing_head' OR r.GroupName IN (N'Sales Automation', N'CRM');

  INSERT INTO dbo.RoleRights (RoleId, Module, SubModule, CanView, CanAdd, CanEdit, CanDelete, CanPrint, CanExport, CanPostApproval)
  SELECT RoleId, REPLACE(PageKey, '-', ' '), REPLACE(PageKey, '-', ' '), 1, 0, 0, 0, 0, 1, 0 FROM @roleReports;

  -- People with rights of their own: a page they have an entry for replaces their role's.
  DECLARE @own TABLE (UserId INT, PageKey NVARCHAR(200), Sees BIT);
  INSERT INTO @own (UserId, PageKey, Sees)
  SELECT u.UserId, LOWER(JSON_VALUE(e.value, '$.page')), MAX(CASE WHEN JSON_QUERY(e.value, '$.actions') LIKE '%"view"%' THEN 1 ELSE 0 END)
  FROM dbo.UserPageRightsJson u CROSS APPLY OPENJSON(CASE WHEN ISJSON(u.RightsJson) = 1 THEN u.RightsJson ELSE N'[]' END) e
  WHERE JSON_VALUE(e.value, '$.page') IS NOT NULL
  GROUP BY u.UserId, LOWER(JSON_VALUE(e.value, '$.page'));

  DECLARE @userPages TABLE (UserId INT, RoleId INT, PageKey NVARCHAR(200));
  INSERT INTO @userPages (UserId, RoleId, PageKey)
  SELECT o.UserId, us.RoleId, o.PageKey FROM @own o JOIN dbo.users us ON us.id = o.UserId WHERE o.Sees = 1
  UNION
  SELECT w.UserId, us.RoleId, p.PageKey
  FROM (SELECT DISTINCT UserId FROM @own) w JOIN dbo.users us ON us.id = w.UserId JOIN @rolePages p ON p.RoleId = us.RoleId
  WHERE NOT EXISTS (SELECT 1 FROM @own o WHERE o.UserId = w.UserId AND o.PageKey = p.PageKey);

  -- Only where the person differs from the role just set: a report more, or one fewer.
  DECLARE @differs TABLE (UserId INT, PageKey NVARCHAR(100), Gets BIT);
  INSERT INTO @differs (UserId, PageKey, Gets)
  SELECT w.UserId, r.PageKey, CASE WHEN g.PageKey IS NULL THEN 0 ELSE 1 END
  FROM (SELECT DISTINCT UserId, RoleId FROM @userPages WHERE PageKey = N'reports') w
  CROSS JOIN @reports r
  LEFT JOIN dbo.Role ro ON ro.RId = w.RoleId
  OUTER APPLY (SELECT TOP 1 o.PageKey FROM @opens o JOIN @userPages p ON p.UserId = w.UserId AND p.PageKey = o.Needs WHERE o.PageKey = r.PageKey
                 AND (LOWER(REPLACE(ISNULL(ro.RName, ''), ' ', '_')) <> 'marketing_head' OR r.GroupName IN (N'Sales Automation', N'CRM'))) g
  LEFT JOIN @roleReports rr ON rr.RoleId = w.RoleId AND rr.PageKey = r.PageKey
  WHERE (g.PageKey IS NULL AND rr.PageKey IS NOT NULL) OR (g.PageKey IS NOT NULL AND rr.PageKey IS NULL);

  UPDATE u SET UpdatedAt = GETDATE(),
    RightsJson = CASE WHEN LTRIM(RTRIM(u.RightsJson)) = N'[]' THEN N'[' ELSE LEFT(RTRIM(u.RightsJson), LEN(RTRIM(u.RightsJson)) - 1) + N',' END + n.Entries + N']'
  FROM dbo.UserPageRightsJson u
  JOIN (SELECT UserId, STRING_AGG(CAST(N'{"page":"' + PageKey + N'","actions":' + CASE WHEN Gets = 1 THEN N'["view","export"]' ELSE N'[]' END + N'}' AS NVARCHAR(MAX)), N',') AS Entries
        FROM @differs GROUP BY UserId) n ON n.UserId = u.UserId
  WHERE ISJSON(u.RightsJson) = 1;
END
