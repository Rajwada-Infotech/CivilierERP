import "@/hooks/useOverlayBackClose"; // listens for Back before the router does
import React, { Suspense, lazy, useState, useEffect } from "react";
import { RouteErrorBoundary } from "./components/ErrorBoundary";
import { QueryClientProvider } from "@tanstack/react-query";
import Loader from "./components/Loader";
import { Toaster } from "@/components/ui/sonner";
import { SystemUpdateBanner } from "./components/SystemUpdateBanner";
import { NewBuildWatcher } from "./components/NewBuildWatcher";
import { MaintenanceWatcher } from "./components/MaintenanceWatcher";
import { AccessDeniedPopup } from "./components/AccessDeniedPopup";
import {
  BrowserRouter as Router,
  Routes,
  Route,
  Navigate,
  useLocation,
  useSearchParams,
  useParams,
} from "react-router-dom";

// Login and NotFound load on demand: both use framer-motion, which would otherwise download with the
// landing page. The landing page prefetches Login while it sits idle (src/pages/Landing.tsx).
const Login = lazy(() => import("./pages/Login"));
const NotFound = lazy(() => import("./pages/NotFound"));
import { withCountUp } from "@/components/CountUpFigures";
const DownloadAndroidApp = lazy(() => import("./pages/DownloadAndroidApp"));
import Landing from "./pages/Landing";
import Maintenance from "./pages/Maintenance";

// Layout — lazy-loaded so its own dependencies (notification dropdowns,
// widgets, etc. — pulling in radix/charts/jspdf-adjacent code) aren't part
// of the eager entry bundle every route pays for, including public routes
// like Landing/Login that never render it at all.
const AppLayout = lazy(() =>
  import("./components/layout/AppLayout").then((m) => ({ default: m.AppLayout })),
);

// Contexts
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import { LOGIN_HANDOVER_KEY, PRIVILEGED_ROLES, isPrivilegedRole } from "@/contexts/auth.utils";
import { HandoverCurtain } from "@/components/HandoverCurtain";
import { ModuleProvider } from "./contexts/ModuleContext";
import { ThemeProvider } from "./contexts/ThemeContext";
import { TaskProvider } from "./contexts/TaskContext";
import { FinYearProvider } from "./contexts/FinYearContext";
import { HsnProvider } from "./contexts/HsnContext";
import { TdsProvider } from "./contexts/TdsContext";
import { BillingTermsProvider } from "./contexts/BillingTermsContext";
import { useActivityBrowser } from "./contexts/ActivityBrowserContext";
import { ActivityBrowserProvider } from "./contexts/ActivityBrowserContext";

// Query Client
import { queryClient } from "./lib/queryClient";
import { useModuleUsageTracker } from "./hooks/useModuleUsageTracker";
import { legalMasterByKey } from "./pages/legal/legalMasters";

// ─── Page Skeleton (inline route-transition loader) ───────────────────────────
function PageSkeleton() {
  return (
    <div className="p-6 space-y-5 animate-pulse">
      {/* Breadcrumb line */}
      <div className="h-4 w-48 rounded-md bg-muted" />
      {/* Page title */}
      <div className="h-6 w-64 rounded-md bg-muted" />
      {/* Card block */}
      <div className="rounded-xl border border-border bg-card/60 p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="space-y-2">
              <div className="h-3 w-24 rounded bg-muted" />
              <div className="h-9 w-full rounded-lg bg-muted" />
            </div>
          ))}
        </div>
        <div className="flex gap-2 pt-2 border-t border-border">
          <div className="h-9 w-20 rounded-lg bg-muted" />
          <div className="h-9 w-20 rounded-lg bg-muted" />
        </div>
      </div>
      {/* Table block */}
      <div className="rounded-xl border border-border bg-card/60 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-border">
          <div className="h-4 w-32 rounded bg-muted" />
        </div>
        <div className="divide-y divide-border">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-4 px-5 py-3.5">
              <div className="h-4 w-1/4 rounded bg-muted" />
              <div className="h-4 w-1/5 rounded bg-muted" />
              <div className="h-4 w-1/6 rounded bg-muted" />
              <div className="h-4 w-1/6 rounded bg-muted ml-auto" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─── Lazy Pages ───────────────────────────────────────────────────────────────
// Ticket Pages
const TicketDashboard = withCountUp(lazy(() => import("@/pages/ticket/TicketDashboard")));
const CreateTicket = lazy(() => import("@/pages/ticket/CreateTicket"));
const MyTickets = lazy(() => import("@/pages/ticket/MyTickets"));
const PendingTickets = lazy(() => import("@/pages/ticket/PendingTickets"));
const ResolvedTickets = lazy(() => import("@/pages/ticket/ResolvedTickets"));

// Customer Portal
const CustomerPortal = lazy(() => import("@/pages/customer/CustomerPortal"));
const CustomerLayout = lazy(() =>
  import("@/components/layout/CustomerLayout").then((m) => ({
    default: m.CustomerLayout,
  })),
);

// Supplier Portal
const SupplierLayout = lazy(() =>
  import("@/components/layout/SupplierLayout").then((m) => ({
    default: m.SupplierLayout,
  })),
);

// Main Pages
const FinanceDashboard = withCountUp(lazy(() => import("./pages/finance/FinanceDashboard")));
const Reports = lazy(() => import("./pages/Reports"));
const Widgets = lazy(() => import("./pages/Widgets"));
const CommandCenter = lazy(() => import("./pages/CommandCenter"));
const Tasks = lazy(() => import("./pages/Tasks"));
const Transactions = lazy(() => import("./pages/finance/Transactions"));
const Payment = lazy(() => import("./pages/finance/Payment"));
const Brs = lazy(() => import("./pages/finance/Brs"));
const ChequeCancellation = lazy(() => import("./pages/finance/ChequeCancellation"));
const Records = lazy(() => import("./pages/records/Records"));
const LoanDashboard = withCountUp(lazy(() => import("./pages/loan/LoanDashboard")));
const LoanSanction = lazy(() => import("./pages/loan/LoanSanction"));
const LegalDashboard = withCountUp(lazy(() => import("./pages/legal/LegalDashboard")));
const LegalMasterPage = lazy(() => import("./pages/legal/LegalMasterPage"));
const LegalRegistrationSearchPage = lazy(() => import("./pages/legal/LegalRegistrationSearchPage"));
const LegalDeedListPage = lazy(() => import("./pages/legal/LegalDeedListPage"));
const LegalDeedDetailPage = lazy(() => import("./pages/legal/LegalDeedDetailPage"));
const LegalApprovalsInboxPage = lazy(() => import("./pages/legal/LegalApprovalsInboxPage"));
const LegalActiveLandPage = lazy(() => import("./pages/legal/LegalActiveLandPage"));
const LegalPendingQueuePage = lazy(() => import("./pages/legal/LegalPendingQueuePage"));
const LandEnquiryPage = lazy(() => import("./pages/legal/land/LandEnquiryPage"));
const LandDeedRegistrationPage = lazy(() => import("./pages/legal/land/LandDeedRegistrationPage"));
const LandRecordsSearchPage = lazy(() => import("./pages/legal/land/LandRecordsSearchPage"));
const LandPropertyListPage = lazy(() => import("./pages/legal/land/LandPropertyListPage"));
const LandReportsPage = lazy(() => import("./pages/legal/land/LandReportsPage"));
const LandDetailsPage = lazy(() => import("./pages/legal/land/LandDetailsPage"));
const LandDeedProcessPage = lazy(() => import("./pages/legal/land/LandDeedProcessPage"));
const LandPostRegistrationPage = lazy(() => import("./pages/legal/land/LandPostRegistrationPage"));
const LegalVerificationListPage = lazy(() => import("./pages/legal/land/LegalVerificationListPage"));
const LegalVerificationWorkspacePage = lazy(() => import("./pages/legal/land/LegalVerificationWorkspacePage"));
const LegalMyTasksPage = lazy(() => import("./pages/legal/land/LegalMyTasksPage"));
const LegalVerificationReportsPage = lazy(() => import("./pages/legal/land/LegalVerificationReportsPage"));
const LandClearancePage = lazy(() => import("./pages/legal/land/LandClearancePage"));
const LandPreRegistrationPage = lazy(() => import("./pages/legal/land/LandPreRegistrationPage"));
const LegalFlowChartPage = lazy(() => import("./pages/legal/land/LegalFlowChartPage"));
const LandProfilePage = lazy(() => import("./pages/legal/land/LandProfilePage"));
const LandSalesPage = lazy(() => import("./pages/legal/land/LandSalesPage"));
const LandProjectMapPage = lazy(() => import("./pages/legal/land/LandProjectMapPage"));
const LandRecordRegisterPage = lazy(() => import("./pages/legal/land/LandRecordRegisterPage"));
const MaintenanceDashboard = withCountUp(lazy(() => import("./pages/maintenance/MaintenanceDashboard")));
const HrPayrollDashboard = withCountUp(lazy(() => import("./pages/hrpayroll/HrPayrollDashboard")));
const EmployeeMaster = lazy(() => import("./pages/hrpayroll/EmployeeMaster"));
const DesignationMaster = lazy(() => import("./pages/hrpayroll/DesignationMaster"));
const CandidateMaster = lazy(() => import("./pages/hrpayroll/CandidateMaster"));
const ShiftMaster = lazy(() => import("./pages/hrpayroll/ShiftMaster"));
const GraceTimeMaster = lazy(() => import("./pages/hrpayroll/GraceTimeMaster"));
const SnapTypeMaster = lazy(() => import("./pages/hrpayroll/SnapTypeMaster"));
const HrPolicySettings = lazy(() => import("./pages/hrpayroll/HrPolicySettings"));
const WorkLocationMaster = lazy(() => import("./pages/hrpayroll/WorkLocationMaster"));
const HolidayMaster = lazy(() => import("./pages/hrpayroll/HolidayMaster"));
const DeductionAdditionMaster = lazy(() => import("./pages/hrpayroll/DeductionAdditionMaster"));
const SalaryStructure = lazy(() => import("./pages/hrpayroll/SalaryStructure"));
const PayrollRun = lazy(() => import("./pages/hrpayroll/PayrollRun"));
const Payslip = lazy(() => import("./pages/hrpayroll/Payslip"));
const AttendanceLeaveOvertime = lazy(() => import("./pages/hrpayroll/AttendanceLeaveOvertime"));
const SalaryCalculation = lazy(() => import("./pages/hrpayroll/SalaryCalculation"));
const IncentiveMaster = lazy(() => import("./pages/hrpayroll/IncentiveMaster"));
const SalaryRevisions = lazy(() => import("./pages/hrpayroll/SalaryRevisions"));
const EmployeeLoans = lazy(() => import("./pages/hrpayroll/EmployeeLoans"));
const SalaryPayments = lazy(() => import("./pages/hrpayroll/SalaryPayments"));
const Interview = lazy(() => import("./pages/hrpayroll/Interview"));
const OfferLetterJoining = lazy(() => import("./pages/hrpayroll/OfferLetterJoining"));
const AppointmentLetter = lazy(() => import("./pages/hrpayroll/AppointmentLetter"));
const EmployeeRequests = lazy(() => import("./pages/hrpayroll/EmployeeRequests"));
const AttendanceDayPage = lazy(() => import("./pages/hrpayroll/AttendanceDayPage"));
const MaintenanceDirectory = lazy(() => import("./pages/maintenance/MaintenanceDirectory"));
const CustomerMaintenanceProfile = lazy(() => import("./pages/maintenance/CustomerMaintenanceProfile"));
const MaintenanceBills = lazy(() => import("./pages/maintenance/MaintenanceBills"));
const SecurityAttendance = lazy(() => import("./pages/maintenance/SecurityAttendance"));
const SecurityGates = lazy(() => import("./pages/maintenance/security/SecurityGates"));
const SecurityGuards = lazy(() => import("./pages/maintenance/security/SecurityGuards"));
const SecurityResidents = lazy(() => import("./pages/maintenance/security/SecurityResidents"));
const SecurityLive = lazy(() => import("./pages/maintenance/security/SecurityLive"));
const SecurityAds = lazy(() => import("./pages/maintenance/security/SecurityAds"));
const SecurityGeofences = lazy(() => import("./pages/maintenance/security/SecurityGeofences"));
const ElectricityMaintenance = lazy(() => import("./pages/maintenance/ElectricityMaintenance"));
const MaintenanceServiceRequests = lazy(() => import("./pages/maintenance/MaintenanceServiceRequests"));
const KeyCustodian = lazy(() => import("./pages/maintenance/KeyCustodian"));
const MeterReadingMaster = lazy(() => import("./pages/masters/MeterReadingMaster"));
const ElectricityProviderMaster = lazy(() => import("./pages/masters/ElectricityProviderMaster"));
const ElectricityTariffMaster = lazy(() => import("./pages/masters/ElectricityTariffMaster"));
const ChargeHeadMaster = lazy(() => import("./pages/masters/ChargeHeadMaster"));
const CivilWorkDprDashboard = withCountUp(lazy(
  () => import("./pages/civilworkdpr/CivilWorkDprDashboard"),
));
const CivilWorkDprWorkDone = lazy(
  () => import("./pages/civilworkdpr/WorkDone"),
);
const CivilWorkDprActivityReporting = lazy(
  () => import("./pages/civilworkdpr/ActivityReporting"),
);
const CivilWorkDprQualityCheck = lazy(
  () => import("./pages/civilworkdpr/QualityCheck"),
);
const CivilWorkDprAmendment = lazy(
  () => import("./pages/civilworkdpr/Amendment"),
);
const CivilWorkDprWorkTransfer = lazy(
  () => import("./pages/civilworkdpr/WorkTransfer"),
);
const CivilWorkDprQuery = lazy(() => import("./pages/civilworkdpr/Query"));
const DprTagMaster = lazy(() => import("./pages/civilworkdpr/DprTagMaster"));
const FloorMaster = lazy(() => import("./pages/civilworkdpr/FloorMaster"));
const LayoutDrawings = lazy(() => import("./pages/civilworkdpr/LayoutDrawings"));
const RoomCategoryMaster = lazy(
  () => import("./pages/civilworkdpr/RoomCategoryMaster"),
);
const RoomCompositionBuilder = lazy(
  () => import("./pages/civilworkdpr/RoomCompositionBuilder"),
);
const RoomMaster = lazy(() => import("./pages/civilworkdpr/RoomMaster"));
const WorkCheckpointMaster = lazy(
  () => import("./pages/civilworkdpr/WorkCheckpointMaster"),
);
const DependencyTracker = lazy(
  () => import("./pages/civilworkdpr/DependencyTracker"),
);
const WorkerAttendance = lazy(
  () => import("./pages/civilworkdpr/WorkerAttendance"),
);
const ReceivedPayment = lazy(() => import("./pages/finance/ReceivedPayment"));
const TrialBalance = lazy(() => import("./pages/finance/TrialBalance"));
const BalanceSheet = lazy(() => import("./pages/finance/BalanceSheet"));
const ProfitAndLoss = lazy(() => import("./pages/finance/ProfitAndLoss"));
const YearEndClose = lazy(() => import("./pages/finance/YearEndClose"));
const BalanceEnquiry = lazy(() => import("./pages/finance/BalanceEnquiry"));
const VendorLedgerReport = lazy(() => import("./pages/finance/VendorLedgerReport"));
const JournalVoucher = lazy(() => import("./pages/finance/JournalVoucher"));
const FinanceAmendment = lazy(() => import("./pages/finance/FinanceAmendment"));
const FundTransfer = lazy(() => import("./pages/finance/FundTransfer"));
const FinanceContract = lazy(() => import("./pages/finance/Contract"));
const OnAccountReport = lazy(() => import("./pages/finance/OnAccountReport"));
const OnAccountAdjustment = lazy(() => import("./pages/finance/OnAccountAdjustment"));

// Task Detail
const TaskDetail = lazy(() => import("./pages/tasks/TaskDetail"));

// Masters
const ContractorMaster = lazy(() => import("./pages/masters/ContractorMaster"));
const SupplierMaster = lazy(() => import("./pages/masters/SupplierMaster"));
const CustomerMaster = lazy(() => import("./pages/masters/CustomerMaster"));
const DependencyMaster = lazy(() => import("./pages/masters/DependencyMaster/DependencyMasterPage"));
const DependencyMasterFormPage = lazy(() => import("./pages/masters/DependencyMaster/DependencyMasterFormPage"));
const UnitMaster = lazy(() => import("./pages/admin/masters/UnitMaster"));
const BlockMaster = lazy(() => import("./pages/admin/masters/BlockMaster"));
const PaymentPlanMaster = lazy(
  () => import("./pages/admin/masters/PaymentPlanMaster"),
);
const ParkingMaster = lazy(() => import("./pages/admin/masters/ParkingMaster"));
const ExtraChargeMaster = lazy(
  () => import("./pages/admin/masters/ExtraChargeMaster"),
);
const TagMaster = lazy(
  () => import("./pages/admin/masters/TagMaster"),
);
const CancelTemplateMaster = lazy(
  () => import("./pages/admin/masters/CancelTemplateMaster"),
);
const CrmResales = lazy(() => import("./pages/CRM/CrmResales"));
const CrmResaleCase = lazy(() => import("./pages/CRM/CrmResaleCase"));
const CrmTransferDeeds = lazy(() => import("./pages/CRM/CrmTransferDeeds"));
const CrmOwnershipChanges = lazy(() => import("./pages/CRM/CrmOwnershipChanges"));
const DepartmentMaster = lazy(
  () => import("./pages/admin/masters/DepartmentMaster"),
);
const FollowupTasks = lazy(() => import("./pages/followup/Tasks"));
const UnitMatrixPage = lazy(() => import("./pages/CRM/CrmUnitMatrix"));
const ParkingMatrixPage = lazy(() => import("./pages/CRM/CrmParkingMatrix"));
const CrmParkingBookingPage = lazy(() => import("./pages/CRM/CrmParkingBooking"));
const BankMaster = lazy(() => import("./pages/masters/BankMaster"));
const PartnerMaster = lazy(() => import("./pages/masters/PartnerMaster"));
const ExpensesMaster = lazy(() => import("./pages/masters/ExpensesMaster"));
const ItemMaster = lazy(() => import("./pages/masters/ItemMaster"));
const ItemGroupMaster = lazy(() => import("./pages/masters/ItemGroupMaster"));
const HsnMaster = lazy(() => import("./pages/masters/HsnMaster"));
const FinancialYearMaster = lazy(
  () => import("./pages/masters/FinancialYearMaster"),
);
const ChequeMaster = lazy(() => import("./pages/masters/ChequeMaster"));
const GRN = lazy(() => import("./pages/material/GRN"));
const FixedAssetDashboard = withCountUp(lazy(() => import("./pages/fixedAsset/FixedAssetDashboard")));
const FixedAssetRecord = lazy(() => import("./pages/fixedAsset/FixedAssetRecord"));
const FixedAssetTagging = lazy(() => import("./pages/fixedAsset/FixedAssetTagging"));
const FixedAssetDepreciationTagStickers = lazy(() => import("./pages/fixedAsset/FixedAssetDepreciationTagStickers"));
const FixedAssetInventoryImport = lazy(() => import("./pages/fixedAsset/FixedAssetInventoryImport"));
const FixedAssetAssignment = lazy(() => import("./pages/fixedAsset/FixedAssetAssignment"));
const AssetTransfer = lazy(() => import("./pages/fixedAsset/AssetTransfer"));
const FixedAssetQualityCheck = lazy(() => import("./pages/fixedAsset/FixedAssetQualityCheck"));
const FixedAssetMaintenance = lazy(() => import("./pages/fixedAsset/FixedAssetMaintenance"));
const EmployeeAttendance = lazy(() => import("./pages/hrpayroll/EmployeeAttendance"));
const FixedAssetDepreciationGenerate = lazy(() => import("./pages/fixedAsset/FixedAssetDepreciationGenerate"));
const IDTemplateMaster = lazy(() => import("./pages/fixedAsset/IDTemplateMaster"));
const ShortClose = lazy(() => import("./pages/material/ShortClose"));
const DepreciationSetup = lazy(() => import("./pages/fixedAsset/DepreciationSetup"));
const VehicleInOut = lazy(() => import("./pages/material/VehicleInOut"));
const MaterialDashboard = lazy(
  () => import("./pages/material/MaterialDashboard"),
);
const MaterialExpenseBookingMaster = lazy(
  () => import("./pages/material/MaterialExpenseBooking"),
);
const WorkOrderMaster = lazy(
  () => import("./pages/engineering/WorkOrderMaster"),
);
const PurchaseOrderMaster = lazy(
  () => import("./pages/material/PurchaseOrderMaster"),
);
const QuotationPage = lazy(() => import("./pages/material/Quotation"));
const L1ChartPage = lazy(() => import("./pages/material/L1Chart"));
const SupplierDashboard = withCountUp(lazy(() => import("./pages/supplier/SupplierDashboard")));
const SupplierLanding = lazy(() => import("./pages/supplier/SupplierLanding"));
const SupplierLogin = lazy(() => import("./pages/supplier/SupplierLogin"));
// Employee Portal (employees sign in with an Employee Portal login that HR enables)
const EmployeeLayout = lazy(() => import("@/components/layout/EmployeeLayout").then((m) => ({ default: m.EmployeeLayout })));
const EmployeeLogin = lazy(() => import("./pages/employee/EmployeeLogin"));
const EmployeeView = lazy(() => import("./pages/employee/EmployeeView"));
const EmployeeDashboard = lazy(() => import("./pages/employee/EmployeeDashboard"));
const EmployeeSalary = lazy(() => import("./pages/employee/EmployeeSalary"));
const EmployeePayslips = lazy(() => import("./pages/employee/EmployeePayslips"));
const EmployeePortalAttendance = lazy(() => import("./pages/employee/EmployeeAttendance"));
const EmployeeLeave = lazy(() => import("./pages/employee/EmployeeLeave"));
const EmployeeHolidays = lazy(() => import("./pages/employee/EmployeeHolidays"));
const EmployeeSelfService = lazy(() => import("./pages/employee/EmployeeSelfService"));
const EmployeeTeam = lazy(() => import("./pages/employee/EmployeeTeam"));
const EmployeeLoginHistory = lazy(() => import("./pages/employee/EmployeeLoginHistory"));
const EmployeePortalAccess = lazy(() => import("./pages/hrpayroll/EmployeePortalAccess"));
const NoticeBoardPage = lazy(() => import("./pages/hrpayroll/NoticeBoardPage"));
const EmployeeNotices = lazy(() => import("./pages/employee/EmployeeNotices"));
const SupplierQuotationDetail = lazy(
  () => import("./pages/supplier/SupplierQuotationDetail"),
);
const SupplierCatalog = lazy(() => import("./pages/supplier/SupplierCatalog"));
const SupplierCompanyProfile = lazy(() => import("./pages/supplier/SupplierCompanyProfile"));
const SupplierNotifications = lazy(() => import("./pages/supplier/SupplierNotifications"));
const SupplierCreditNotes = lazy(() => import("./pages/supplier/SupplierCreditNotes"));
const CardMaster = lazy(() => import("./pages/masters/CardMaster"));
const TdsMaster = lazy(() => import("./pages/masters/TdsMaster"));
const AccountGroupMaster = lazy(
  () => import("./pages/masters/AccountGroupMaster"),
);
const NamedEntryTypeMaster = lazy(
  () => import("./pages/masters/NamedEntryTypeMaster"),
);
const TypeOfDocMaster = lazy(() => import("./pages/masters/TypeOfDocMaster"));
const ActivityMaster = lazy(() => import("./pages/masters/ActivityMaster"));
const EngineeringActivityMaster = lazy(() => import("./pages/masters/EngineeringActivityMaster"));
const EquipmentMaster = lazy(() => import("./pages/masters/EquipmentMaster"));
const DebitNoteMaster = lazy(() => import("./pages/masters/DebitNoteMaster"));
const BillingTermsMaster = lazy(
  () => import("./pages/masters/BillingTermsMaster"),
);
const RoleMaster = lazy(() => import("./pages/masters/RoleMaster"));
const MenuMasterPage = lazy(() => import("./pages/admin/masters/MenuMaster"));
const Home = lazy(() => import("./pages/Home"));
const TCMaster = lazy(() => import("./pages/material/T&CMaster"));
const UnitOfMeasurementMaster = lazy(
  () => import("./pages/material/UnitOfMeasurementMaster"),
);
const InventoryMaster = lazy(() => import("./pages/material/InventoryMaster"));
const Stock = lazy(() => import("./pages/material/Stock"));
const StockTransfer = lazy(() => import("./pages/material/StockTransfer"));
const StockUpdate = lazy(() => import("./pages/material/StockUpdate"));
const SaleOrder = lazy(() => import("./pages/sales/SaleOrder"));
const SalesPayment = lazy(() => import("./pages/sales/Payment"));
const SaleInvoice = lazy(() => import("./pages/sales/SaleInvoice"));
const SalesDashboard = withCountUp(lazy(() => import("./pages/sales/SalesDashboard")));
const EnterpriseMasterPage = lazy(
  () => import("./pages/admin/masters/EnterpriseMaster"),
);
const BOQ = lazy(() => import("./pages/engineering/BOQ"));
const EngineeringChecking = lazy(() => import("./pages/engineering/Checking"));
const EngineeringCheckMaster = lazy(() => import("./pages/engineering/CheckMaster"));
const EngineeringWorkTypes = lazy(() => import("./pages/engineering/WorkTypes"));
const DailyProgressReport = lazy(
  () => import("./pages/engineering/DailyProgressReport"),
);

// Admin Pages
const AdminDashboard = withCountUp(lazy(() => import("./pages/admin/AdminDashboard")));
const AdminTicketPanel = lazy(() => import("./pages/admin/AdminTicketPanel"));
const TicketResolution = lazy(() => import("./pages/ticket/TicketResolution"));
const Users = lazy(() => import("./pages/Users"));
const MenuRights = lazy(() => import("./pages/admin/MenuRights"));
const WidgetRights = lazy(() => import("./pages/admin/WidgetsRights"));
const WidgetCatalogAdmin = lazy(
  () => import("./pages/admin/WidgetCatalogAdmin"),
);
const ContractorCategoryAdmin = lazy(
  () => import("./pages/admin/masters/ContractorCategoryAdmin"),
);
const PageDefinitionsAdmin = lazy(
  () => import("./pages/admin/masters/PageDefinitionsAdmin"),
);
const IntegrationChannelsAdmin = lazy(
  () => import("./pages/admin/masters/IntegrationChannelsAdmin"),
);
const GodownAdmin = lazy(() => import("./pages/admin/masters/GodownAdmin"));
const FinYearRights = lazy(() => import("./pages/admin/FinYearRights"));
const ApprovalSetup = lazy(() => import("./pages/admin/ApprovalSetup"));
const PostApprovalRights = lazy(
  () => import("./pages/admin/PostApprovalRights"),
);
const ProjectAccess = lazy(() => import("./pages/admin/ProjectAccess"));
const ApprovalInbox = lazy(() => import("./pages/admin/ApprovalInbox"));

const ApiIntegrationPage = lazy(() => import("./pages/admin/ApiIntegration"));
const SignaturePage = lazy(() => import("./pages/admin/Signature"));
const ApkManagerPage = lazy(() => import("./pages/admin/ApkManager"));
const AppErrorLog = lazy(() => import("./pages/admin/appErrors/AppErrorLog"));
const SystemMaintenancePage = lazy(() => import("./pages/admin/SystemMaintenance"));
const ScriptConsolePage = lazy(() => import("./pages/admin/ScriptConsole"));
const SuperAdminProfile = lazy(() => import("./pages/admin/SuperAdminProfile"));
const AdminProfile = lazy(() => import("./pages/admin/AdminProfile"));
const DBAProfile = lazy(() => import("./pages/dba/DBAProfile"));
const MetricsDashboard = withCountUp(lazy(() => import("./pages/admin/MetricsDashboard")));
const PasswordResetPage = lazy(
  () => import("./pages/admin/security/PasswordReset"),
);
const ActivityBrowserPage = lazy(
  () => import("./pages/admin/Activitybrowser/ActivityBrowserHome"),
);

// Admin Masters
const ProjectMaster = lazy(() => import("./pages/admin/masters/ProjectMaster"));
const CompanyMaster = lazy(() => import("./pages/admin/masters/CompanyMaster"));

// Communicator Setup
const SmsSetup = lazy(() => import("./pages/admin/Communicator/SmsSetup"));
const EmailSetup = lazy(() => import("./pages/admin/Communicator/EmailSetup"));
const WhatsAppSetup = lazy(
  () => import("./pages/admin/Communicator/WhatsAppSetup"),
);
const GeneralLedgerMaster = lazy(
  () => import("./pages/masters/GeneralLedgerMaster"),
);
const CostCenterMaster = lazy(
  () => import("./pages/masters/CostCenterMaster"),
);
const PaymentTermMaster = lazy(
  () => import("./pages/masters/PaymentTermMaster"),
);
const ProfitCenterMaster = lazy(
  () => import("./pages/masters/ProfitCenterMaster"),
);
const ReturnReasonMaster = lazy(
  () => import("./pages/masters/ReturnReasonMaster"),
);
const PaymentReasonMaster = lazy(
  () => import("./pages/masters/PaymentReasonMaster"),
);

// New hierarchy pages
const SuperAdminDashboard = withCountUp(lazy(
  () => import("./pages/superadmin/SuperAdminDashboard"),
));
const AdminControlPanel = lazy(() => import("./pages/admin/AdminControlPanel"));
const UserProfilePage = lazy(() => import("./pages/user/UserProfile"));
const DBADashboard = withCountUp(lazy(() => import("./pages/dba/DBADashboard")));
const ControlPanel = lazy(() => import("./pages/dba/ControlPanel"));
const AdsManager = lazy(() => import("./pages/dba/AdsManager"));
const FollowUp = lazy(() => import("./pages/followup/FollowUp"));
const ClosedTasks = lazy(() => import("./pages/followup/ClosedTasks"));
const CancelledTasks = lazy(() => import("./pages/followup/CancelledTasks"));
const TaskTransfer = lazy(() => import("./pages/followup/TaskTransfer"));
const RecurringReport = lazy(() => import("./pages/followup/RecurringReport"));
const MyUpdates = lazy(() => import("./pages/followup/MyUpdates"));
const TagPerformanceReport = lazy(() => import("./pages/followup/TagPerformanceReport"));
const EntryTypeDocFollowUpReport = lazy(() => import("./pages/followup/EntryTypeDocFollowUpReport"));
const SaSocialMediaMaster = lazy(() => import("./pages/SalesAutomation/SaSocialMediaMaster"));
const SaCampaignMaster = lazy(() => import("./pages/SalesAutomation/SaCampaignMaster"));
const SaLeadManagement = lazy(() => import("./pages/SalesAutomation/SaLeadManagement"));
const SaLeadPipeline = lazy(() => import("./pages/SalesAutomation/SaLeadPipeline"));
const SaChannelPartners = lazy(() => import("./pages/SalesAutomation/SaChannelPartners"));
const SaLeadActivities = lazy(() => import("./pages/SalesAutomation/SaLeadActivities"));
const SaMyDay = lazy(() => import("./pages/SalesAutomation/SaMyDay"));
const SaLeadPage = lazy(() => import("./pages/SalesAutomation/SaLeadPage"));
const SaCalls = lazy(() => import("./pages/SalesAutomation/SaCalls"));
const SaLeadTasks = lazy(() => import("./pages/SalesAutomation/SaLeadTasks"));
const SaLeadDistribution = lazy(() => import("./pages/SalesAutomation/SaLeadDistribution"));
const SaSiteVisits = lazy(() => import("./pages/SalesAutomation/SaSiteVisits"));
const SaDashboard = withCountUp(lazy(() => import("./pages/SalesAutomation/SaDashboard")));
const SaReports = lazy(() => import("./pages/SalesAutomation/SaReports"));
const SaTeamManagement = lazy(() => import("./pages/SalesAutomation/SaTeamManagement"));
const SaLeadTransfers = lazy(() => import("./pages/SalesAutomation/SaLeadTransfers"));
const SaDistributionRules = lazy(() => import("./pages/SalesAutomation/SaDistributionRules"));
// ── CRM Module ────────────────────────────────────────────────────────────────
const CrmCustomers         = lazy(() => import("./pages/CRM/CrmCustomers"));
const CrmApplication       = lazy(() => import("./pages/CRM/CrmApplication"));
// Dedicated Level-1 verification screen — see ApprovalInbox.tsx's
// "crm-applications" navPath and CrmApplication.tsx's "Open Verification"
// button, both of which now link here instead of the old inline checklist.
const CrmBooking           = lazy(() => import("./pages/CRM/CrmBooking"));
const CrmUnitChanges       = lazy(() => import("./pages/CRM/CrmUnitChanges"));
const CrmWelcomeCall       = lazy(() => import("./pages/CRM/CrmWelcomeCall"));
// The Agreement workspace now merges the old Agreement Papers, AFS Query
// Payment and AFS Registry pages in as tabs — the standalone routes below
// redirect into it (?tab=…). See CrmAgreement.tsx.
const CrmAgreement         = lazy(() => import("./pages/CRM/CrmAgreement"));
const CrmPaymentMilestones = lazy(() => import("./pages/CRM/CrmPaymentMilestones"));
const CrmDemands           = lazy(() => import("./pages/CRM/CrmDemands"));
const CrmMoneyReceipts     = lazy(() => import("./pages/CRM/CrmMoneyReceipts"));
const CrmOnAccount         = lazy(() => import("./pages/CRM/CrmOnAccount"));
const CrmInvoices          = lazy(() => import("./pages/CRM/CrmInvoices"));
const CrmPossession        = lazy(() => import("./pages/CRM/CrmPossession"));
const CrmServiceTickets    = lazy(() => import("./pages/CRM/CrmServiceTickets"));
const CrmCancellations     = lazy(() => import("./pages/CRM/CrmCancellations"));
const CrmRefunds           = lazy(() => import("./pages/CRM/CrmRefunds"));
const CrmCreditNotes       = lazy(() => import("./pages/CRM/CrmCreditNotes"));
const CrmCustomer360       = lazy(() => import("./pages/CRM/CrmCustomer360"));
const CrmLoanTracking      = lazy(() => import("./pages/CRM/CrmLoanTracking"));
const CrmLegalMilestones   = lazy(() => import("./pages/CRM/CrmLegalMilestones"));
const CrmNoc               = lazy(() => import("./pages/CRM/CrmNoc"));
const CrmSalesDeed         = lazy(() => import("./pages/CRM/CrmSalesDeed"));
const CrmLeads             = lazy(() => import("./pages/CRM/CrmLeads"));
const CrmOcCc              = lazy(() => import("./pages/CRM/CrmOcCc"));
const CrmMutation          = lazy(() => import("./pages/CRM/CrmMutation"));
const CrmConstructionUpdates = lazy(() => import("./pages/CRM/CrmConstructionUpdates"));
const CrmDashboard         = withCountUp(lazy(() => import("./pages/CRM/CrmDashboard")));
const CrmCustomerBankDetails = lazy(() => import("./pages/CRM/CrmCustomerBankDetails"));
const CrmBookingAmendments = lazy(() => import("./pages/CRM/CrmBookingAmendments"));
const CrmBrokerage         = lazy(() => import("./pages/CRM/CrmBrokerage"));
const CrmPaymentPlans      = lazy(() => import("./pages/CRM/CrmPaymentPlans"));
const CrmProjectAutoSetup  = lazy(() => import("./pages/CRM/CrmProjectAutoSetup"));
const CrmPlotMaster        = lazy(() => import("./pages/CRM/CrmPlotMaster"));
const CrmGstRuleMaster = lazy(() => import("./pages/CRM/CrmGstRuleMaster"));
const CrmReminderSetup = lazy(() => import("./pages/CRM/CrmReminderSetup"));
const CrmBrokerMaster      = lazy(() => import("./pages/CRM/CrmBrokerMaster"));
const PortalLogin          = lazy(() => import("./pages/CrmCustomerPortal/PortalLogin"));
const PortalChangePassword = lazy(() => import("./pages/CrmCustomerPortal/PortalChangePassword"));
const PortalLayout         = lazy(() => import("./pages/CrmCustomerPortal/PortalLayout"));
const PortalOverview       = lazy(() => import("./pages/CrmCustomerPortal/PortalOverview"));
const PortalBooking        = lazy(() => import("./pages/CrmCustomerPortal/PortalBooking"));
const PortalAgreement      = lazy(() => import("./pages/CrmCustomerPortal/PortalAgreement"));
const PortalPayments       = lazy(() => import("./pages/CrmCustomerPortal/PortalPayments"));
const PortalConstruction   = lazy(() => import("./pages/CrmCustomerPortal/PortalConstruction"));
const PortalTickets        = lazy(() => import("./pages/CrmCustomerPortal/PortalTickets"));
const PortalActivity       = lazy(() => import("./pages/CrmCustomerPortal/PortalActivity"));
const PortalProfile        = lazy(() => import("./pages/CrmCustomerPortal/PortalProfile"));
const PortalTransferDeed   = lazy(() => import("./pages/CrmCustomerPortal/PortalTransferDeed"));
const Issues = lazy(() => import("./pages/material/Issues"));
const IssueReturn = lazy(() => import("./pages/material/IssueReturn"));
const MaterialRequestPage = lazy(
  () => import("./pages/material/MaterialRequest"),
);
const MaterialAmendment = lazy(() => import("./pages/material/MaterialAmendment"));
const RemindersManager = lazy(() => import("./pages/dba/RemindersManager"));

const PaymentLogs = lazy(() => import("./pages/dba/PaymentLogs"));
const GLPostingFailures = lazy(() => import("./pages/dba/GLPostingFailures"));

// Engineering Pages
const EngineeringDashboard = withCountUp(lazy(
  () => import("./pages/engineering/EngineeringDashboard"),
));
const WorkDone = lazy(() => import("./pages/engineering/WorkDone"));
const EngineeringAmendment = lazy(() => import("./pages/engineering/EngineeringAmendment"));

// ─── Auth Guard ───────────────────────────────────────────────────────────────
function RequireAuth({ children }: { children: React.ReactNode }) {
  const { currentUser } = useAuth();
  const location = useLocation();
  if (!currentUser) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }
  return <>{children}</>;
}

// ─── Role Guard ───────────────────────────────────────────────────────────────
function RequireRole({
  children,
  allowed,
  alsoIf = false,
}: {
  children: React.ReactNode;
  allowed: string[];
  /** Lets the person in even when their role is not listed (a page right that stands in for the role). */
  alsoIf?: boolean;
}) {
  const { currentUser } = useAuth();
  if (!currentUser || (!allowed.includes(currentUser.role) && !alsoIf)) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

// ─── Employee Portal route ────────────────────────────────────────────────────
// Only an Employee Portal login belongs here; anyone else is sent to the main app.
function EmployeePortalRoute({ children }: { children: React.ReactNode }) {
  return (
    <RequireAuth>
      <RequireRole allowed={["employee portal"]}>
        <Suspense fallback={<PageSkeleton />}>
          <EmployeeLayout>
            <RouteErrorBoundary>
              <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
            </RouteErrorBoundary>
          </EmployeeLayout>
        </Suspense>
      </RequireRole>
    </RequireAuth>
  );
}

// ─── Admin Protected Route ────────────────────────────────────────────────────
function ProtectedProviders({ children }: { children: React.ReactNode }) {
  useModuleUsageTracker();
  return (
    <FinYearProvider>
      <HsnProvider>
        <TdsProvider>
          <BillingTermsProvider>
            <TaskProvider>{children}</TaskProvider>
          </BillingTermsProvider>
        </TdsProvider>
      </HsnProvider>
    </FinYearProvider>
  );
}

const ADMIN_ROLES = PRIVILEGED_ROLES;

// Admin pages are for admin-tier roles. Any other role can open an Admin page too when that page is ticked for it in
// Menu Rights - give the route its `pageKey` for that. A route with no pageKey stays admin-tier only.
function AdminRoute({ children, pageKey, pageKeys }: { children: React.ReactNode; pageKey?: string; pageKeys?: string[] }) {
  const { canAccessPage } = useAuth();
  const keys = pageKeys?.length ? pageKeys : pageKey ? [pageKey] : [];
  return (
    <RequireAuth>
      <RequireRole allowed={[...ADMIN_ROLES]} alsoIf={keys.some((k) => canAccessPage(k as any))}>
        <ProtectedProviders>
          <Suspense fallback={<PageSkeleton />}>
            <AppLayout>
              <RouteErrorBoundary>
                <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
              </RouteErrorBoundary>
            </AppLayout>
          </Suspense>
        </ProtectedProviders>
      </RequireRole>
    </RequireAuth>
  );
}

// ─── Approval Inbox Route — admin-tier OR users with explicit approval-inbox right ─
function ApprovalInboxGuard({ children }: { children: React.ReactNode }) {
  const { currentUser, canAccessPage } = useAuth();
  if (
    !currentUser ||
    (!isPrivilegedRole(currentUser.role) &&
      !canAccessPage("approval-inbox"))
  ) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

function ApprovalInboxRoute({ children }: { children: React.ReactNode }) {
  return (
    <RequireAuth>
      <ApprovalInboxGuard>
        <ProtectedProviders>
          <Suspense fallback={<PageSkeleton />}>
            <AppLayout>
              <RouteErrorBoundary>
                <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
              </RouteErrorBoundary>
            </AppLayout>
          </Suspense>
        </ProtectedProviders>
      </ApprovalInboxGuard>
    </RequireAuth>
  );
}

// ─── Super Admin Only Route ───────────────────────────────────────────────────
function SuperAdminRoute({ children }: { children: React.ReactNode }) {
  return (
    <RequireAuth>
      <RequireRole allowed={["super_admin"]}>
        <ProtectedProviders>
          <Suspense fallback={<PageSkeleton />}>
            <AppLayout>
              <RouteErrorBoundary>
                <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
              </RouteErrorBoundary>
            </AppLayout>
          </Suspense>
        </ProtectedProviders>
      </RequireRole>
    </RequireAuth>
  );
}

// ─── Page-level Rights Guard ──────────────────────────────────────────────────
// Wraps a route and checks canAccessPage(pageKey) before rendering.
// Privileged roles (super_admin, admin, dba) always pass.
// Regular users are redirected to home with an "Access Denied" flash if denied.
function PageGuard({
  pageKey,
  pageKeys,
  children,
}: {
  pageKey?: string;
  pageKeys?: string[];
  children: React.ReactNode;
}) {
  const { currentUser, canAccessPage } = useAuth();
  const role = currentUser?.role ?? "";
  const privileged = isPrivilegedRole(role);
  const allowedKeys = pageKeys?.length ? pageKeys : pageKey ? [pageKey] : [];
  if (!privileged && allowedKeys.length > 0 && !allowedKeys.some((k) => canAccessPage(k as any))) {
    return <Navigate to="/home" replace state={{ denied: allowedKeys[0] }} />;
  }
  return <>{children}</>;
}

// ─── Protected Route ──────────────────────────────────────────────────────────
// /legal/setup/:master — one route for every Legal Setup master, gated by that master's own page right.
function LegalMasterRoute() {
  const { master } = useParams();
  const entry = legalMasterByKey(master);
  if (!entry) return <Navigate to="/legal" replace />;
  return (
    <ProtectedRoute pageKey={entry.pageKey}>
      {/* key: switching master resets the form instead of carrying the last one's state over */}
      <LegalMasterPage key={entry.key} entry={entry} />
    </ProtectedRoute>
  );
}

function ProtectedRoute({
  children,
  pageKey,
  pageKeys,
}: {
  children: React.ReactNode;
  pageKey?: string;
  pageKeys?: string[];
}) {
  return (
    <RequireAuth>
      <ProtectedProviders>
        <Suspense fallback={<PageSkeleton />}>
          <AppLayout>
            <RouteErrorBoundary>
              <Suspense fallback={<PageSkeleton />}>
                {pageKey || pageKeys?.length ? (
                  <PageGuard pageKey={pageKey} pageKeys={pageKeys}>{children}</PageGuard>
                ) : (
                  children
                )}
              </Suspense>
            </RouteErrorBoundary>
          </AppLayout>
        </Suspense>
      </ProtectedProviders>
    </RequireAuth>
  );
}

// The old Invoice address. Links arrive with ?view=<id> (Linked Documents, Trial Balance, reminders), and a plain redirect dropped it.
const InvoiceRedirect = () => {
  const { search } = useLocation();
  return <Navigate to={`/finance/invoice${search}`} replace />;
};

// Ad Sets and Ads are now inside Campaigns. Old links keep their campaign or platform.
function CampaignsRedirect({ tab }: { tab: "sets" | "ads" }) {
  const [sp] = useSearchParams();
  const next = new URLSearchParams({ tab });
  if (sp.get("campaignId")) next.set("open", sp.get("campaignId")!);
  if (sp.get("platformId")) next.set("platformId", sp.get("platformId")!);
  return <Navigate to={`/sales-automation/campaigns?${next}`} replace />;
}

// Redirects an old standalone pre-sale/AFS route into the merged Agreement
// workspace, keeping ?bookingId= and forcing the right ?tab=.
function AgreementTabRedirect({ tab }: { tab: string }) {
  const [sp] = useSearchParams();
  const bookingId = sp.get("bookingId");
  const qs = new URLSearchParams();
  if (bookingId) qs.set("bookingId", bookingId);
  qs.set("tab", tab);
  return <Navigate to={`/crm/agreements?${qs.toString()}`} replace />;
}

// Registry and Query Payment were both merged into the Sale Deed page as
// their own dedicated tabs ("Registry" / "Query Payment") — redirect old
// standalone links to the matching tab, keeping ?bookingId=.
function SalesDeedTabRedirect({ tab }: { tab: string }) {
  const [sp] = useSearchParams();
  const bookingId = sp.get("bookingId");
  const qs = new URLSearchParams();
  if (bookingId) qs.set("bookingId", bookingId);
  qs.set("tab", tab);
  return <Navigate to={`/crm/sales-deed?${qs.toString()}`} replace />;
}

// ─── Auth Session Bridge ──────────────────────────────────────────────────────
function AuthSessionBridge({ children }: { children: React.ReactNode }) {
  const { recordLogin, recordLogout } = useActivityBrowser();
  return (
    <AuthProvider recordLogin={recordLogin} recordLogout={recordLogout}>
      {children}
    </AuthProvider>
  );
}

// ─── App Routes ───────────────────────────────────────────────────────────────
function AppRoutes() {
  const { currentUser } = useAuth();
  const { pathname } = useLocation();
  // An Employee Portal login only has the portal -- anywhere else goes back to it.
  if (currentUser?.role === "employee portal" && !pathname.startsWith("/employee") && pathname !== "/download-android-app") {
    return <Navigate to="/employee" replace />;
  }
  return (
    <Routes>
      {/* CRM CUSTOMER PORTAL — separate token-based auth, not the staff ERP session */}
      <Route path="/crm-client-portal/login" element={<Suspense fallback={<PageSkeleton />}><PortalLogin /></Suspense>} />
      <Route path="/crm-client-portal/change-password" element={<Suspense fallback={<PageSkeleton />}><PortalChangePassword /></Suspense>} />
      <Route path="/crm-client-portal" element={<Suspense fallback={<PageSkeleton />}><PortalLayout /></Suspense>}>
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<PortalOverview />} />
        <Route path="booking" element={<PortalBooking />} />
        <Route path="agreement" element={<PortalAgreement />} />
        <Route path="payments" element={<PortalPayments />} />
        <Route path="construction" element={<PortalConstruction />} />
        <Route path="tickets" element={<PortalTickets />} />
        <Route path="activity" element={<PortalActivity />} />
        <Route path="profile" element={<PortalProfile />} />
        <Route path="transfer-deed" element={<PortalTransferDeed />} />
      </Route>

      {/* Public — reachable without logging in, so the QR/link can be shared freely */}
      <Route path="/download-android-app" element={<DownloadAndroidApp />} />

      {/* AUTH */}
      {/* A signed-in user is sent on, except during the sign-in page's own handover moment (it navigates itself). */}
      <Route
        path="/login"
        element={
          currentUser && !sessionStorage.getItem(LOGIN_HANDOVER_KEY)
            ? currentUser.role === "supplier"
              ? <Navigate to="/supplier" replace />
              : currentUser.role === "employee portal"
              ? <Navigate to="/employee" replace />
              : currentUser.role === "customer"
                ? <Navigate to={`/customer-portal/${currentUser.id}`} replace />
                : currentUser.role === "dba"
                  ? <Navigate to={`/dba/${currentUser.id}`} replace />
                  : <Navigate to="/" replace />
            : <Suspense fallback={<Loader />}><Login /></Suspense>
        }
      />

      {/* MAIN */}
      <Route
        path="/home/:userName?"
        element={
          currentUser?.role === "supplier"
            ? <Navigate to="/supplier" replace />
            : <ProtectedRoute><Home /></ProtectedRoute>
        }
      />
      <Route
        path="/"
        element={
          currentUser ? (
            <ProtectedRoute>
              <Home />
            </ProtectedRoute>
          ) : (
            <Landing />
          )
        }
      />
      <Route
        path="/finance"
        element={
          <ProtectedRoute pageKey="finance-dashboard">
            <FinanceDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/transactions"
        element={
          <ProtectedRoute pageKey="transactions">
            <Transactions />
          </ProtectedRoute>
        }
      />
      <Route
        path="/trial-balance"
        element={
          <ProtectedRoute pageKey="trial-balance">
            <TrialBalance />
          </ProtectedRoute>
        }
      />
      <Route
        path="/balance-sheet"
        element={
          <ProtectedRoute pageKey="balance-sheet">
            <BalanceSheet />
          </ProtectedRoute>
        }
      />
      <Route
        path="/profit-and-loss"
        element={
          <ProtectedRoute pageKey="profit-and-loss">
            <ProfitAndLoss />
          </ProtectedRoute>
        }
      />
      <Route
        path="/finance/balance-enquiry"
        element={
          <ProtectedRoute pageKey="balance-enquiry">
            <BalanceEnquiry />
          </ProtectedRoute>
        }
      />
      <Route
        path="/finance/vendor-ledger"
        element={
          <ProtectedRoute pageKey="vendor-ledger">
            <VendorLedgerReport />
          </ProtectedRoute>
        }
      />
      <Route
        path="/finance/year-end-close"
        element={
          <ProtectedRoute pageKey="year-end-close">
            <YearEndClose />
          </ProtectedRoute>
        }
      />
      <Route
        path="/on-account-report"
        element={
          <ProtectedRoute pageKey="on-account-report">
            <OnAccountReport />
          </ProtectedRoute>
        }
      />
      <Route
        path="/on-account-adjustment"
        element={
          <ProtectedRoute pageKey="on-account-adjustment">
            <OnAccountAdjustment />
          </ProtectedRoute>
        }
      />
      <Route
        path="/reports"
        element={
          <ProtectedRoute pageKey="reports">
            <Reports />
          </ProtectedRoute>
        }
      />
      <Route
        path="/widgets"
        element={
          <ProtectedRoute pageKey="widgets">
            <Widgets />
          </ProtectedRoute>
        }
      />
      <Route
        path="/command-center"
        element={
          <ProtectedRoute pageKey="command-center">
            <CommandCenter />
          </ProtectedRoute>
        }
      />
      <Route
        path="/tasks"
        element={
          <ProtectedRoute pageKey="tasks">
            <Tasks />
          </ProtectedRoute>
        }
      />
      <Route
        path="/tasks/:id"
        element={
          <ProtectedRoute pageKey="tasks">
            <TaskDetail />
          </ProtectedRoute>
        }
      />
      <Route
        path="/payments"
        element={
          <ProtectedRoute pageKey="new-payment">
            <Payment />
          </ProtectedRoute>
        }
      />
      <Route
        path="/received-payments"
        element={
          <ProtectedRoute pageKey="received-payment">
            <ReceivedPayment />
          </ProtectedRoute>
        }
      />
      <Route
        path="/journal-voucher"
        element={
          <ProtectedRoute pageKey="journal-voucher">
            <JournalVoucher />
          </ProtectedRoute>
        }
      />
      <Route
        path="/finance-amendment"
        element={
          <ProtectedRoute pageKey="finance-amendment">
            <FinanceAmendment />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fund-transfer"
        element={
          <ProtectedRoute pageKey="fund-transfer">
            <FundTransfer />
          </ProtectedRoute>
        }
      />
      <Route
        path="/finance/contracts"
        element={
          <ProtectedRoute pageKey="finance-contracts">
            <FinanceContract />
          </ProtectedRoute>
        }
      />
      <Route
        path="/brs"
        element={
          <ProtectedRoute pageKey="brs">
            <Brs />
          </ProtectedRoute>
        }
      />
      <Route
        path="/finance/cheque-cancellation"
        element={
          <ProtectedRoute pageKey="cheque-cancellation">
            <ChequeCancellation />
          </ProtectedRoute>
        }
      />
      <Route
        path="/records"
        element={
          <ProtectedRoute pageKey="records">
            <Records />
          </ProtectedRoute>
        }
      />
      <Route
        path="/loan"
        element={
          <ProtectedRoute pageKey="loan-dashboard">
            <LoanDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/loan/sanction"
        element={
          <ProtectedRoute pageKey="loan-sanction">
            <LoanSanction />
          </ProtectedRoute>
        }
      />
      <Route
        path="/legal"
        element={
          <ProtectedRoute pageKey="legal-dashboard">
            <LegalDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/legal/search"
        element={
          <ProtectedRoute pageKey="legal-registration-search">
            <LegalRegistrationSearchPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/legal/deeds"
        element={
          <ProtectedRoute pageKey="legal-deed-registrations">
            <LegalDeedListPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/legal/deeds/:id"
        element={
          <ProtectedRoute pageKey="legal-deed-registrations">
            <LegalDeedDetailPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/legal/approvals"
        element={
          <ProtectedRoute pageKey="legal-approvals">
            <LegalApprovalsInboxPage />
          </ProtectedRoute>
        }
      />
      <Route path="/legal/deed-registration" element={<ProtectedRoute pageKey="legal-approvals"><LandDeedRegistrationPage /></ProtectedRoute>} />
      <Route
        path="/legal/active-land"
        element={
          <ProtectedRoute pageKey="legal-deed-registrations">
            <LegalActiveLandPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/legal/pending-queue"
        element={
          <ProtectedRoute pageKey="legal-pending-queue">
            <LegalPendingQueuePage />
          </ProtectedRoute>
        }
      />
      {/* Company Land Record Management System: Central Land Register and complete Land Details profile */}
      <Route path="/legal/land/enquiries" element={<ProtectedRoute pageKey="legal-land-enquiry"><LandEnquiryPage /></ProtectedRoute>} />
      <Route path="/legal/land/deed-search" element={<ProtectedRoute pageKey="legal-land-enquiry"><LandRecordsSearchPage /></ProtectedRoute>} />
      <Route path="/legal/land/records-search" element={<ProtectedRoute pageKey="legal-land-enquiry"><LandRecordsSearchPage /></ProtectedRoute>} />
      <Route path="/legal/land/verification" element={<ProtectedRoute pageKey="legal-land-enquiry"><LegalVerificationListPage /></ProtectedRoute>} />
      <Route path="/legal/land/verification/:id" element={<ProtectedRoute pageKey="legal-land-enquiry"><LegalVerificationWorkspacePage /></ProtectedRoute>} />
      <Route path="/legal/my-tasks" element={<ProtectedRoute pageKey="legal-land-enquiry"><LegalMyTasksPage /></ProtectedRoute>} />
      <Route path="/legal/verification/reports" element={<ProtectedRoute pageKey="legal-land-enquiry"><LegalVerificationReportsPage /></ProtectedRoute>} />
      <Route path="/legal/land/properties" element={<ProtectedRoute pageKey="legal-land-master"><LandPropertyListPage /></ProtectedRoute>} />
      <Route path="/legal/land/properties/:id" element={<ProtectedRoute pageKey="legal-land-master"><LandProfilePage /></ProtectedRoute>} />
      <Route path="/legal/land/properties/:id/profile" element={<ProtectedRoute pageKey="legal-land-master"><LandProfilePage /></ProtectedRoute>} />
      <Route path="/legal/land/properties/:id/details" element={<ProtectedRoute pageKey="legal-land-master"><LandDetailsPage /></ProtectedRoute>} />
      <Route path="/legal/land/properties/:id/final-verify" element={<ProtectedRoute pageKey="legal-land-master"><LandDetailsPage verify /></ProtectedRoute>} />
      <Route path="/legal/land/deed-process" element={<ProtectedRoute pageKey="legal-land-master"><LandDeedProcessPage /></ProtectedRoute>} />
      <Route path="/legal/land/la-ulc" element={<ProtectedRoute pageKey="legal-land-master"><LandClearancePage /></ProtectedRoute>} />
      <Route path="/legal/land/pre-registration" element={<ProtectedRoute pageKey="legal-land-master"><LandPreRegistrationPage /></ProtectedRoute>} />
      <Route path="/legal/flow-chart" element={<ProtectedRoute pageKey="legal-land-master"><LegalFlowChartPage /></ProtectedRoute>} />
      <Route path="/legal/versions" element={<ProtectedRoute pageKey="legal-land-master"><LegalFlowChartPage /></ProtectedRoute>} />
      <Route path="/legal/land/post-registration" element={<ProtectedRoute pageKey="legal-land-master"><LandPostRegistrationPage /></ProtectedRoute>} />
      <Route path="/legal/land/post-registration/:id" element={<ProtectedRoute pageKey="legal-land-master"><LandDetailsPage from="post-registration" /></ProtectedRoute>} />
      <Route path="/legal/land/deed-process/:id" element={<ProtectedRoute pageKey="legal-land-master"><LandDetailsPage from="deed-process" /></ProtectedRoute>} />
      <Route path="/legal/deed-registration/:id" element={<ProtectedRoute pageKey="legal-approvals"><LandDetailsPage from="deed-registration" /></ProtectedRoute>} />
      <Route path="/legal/land/register-existing" element={<Navigate to="/legal/land/properties" replace />} />
      <Route path="/legal/land/projects" element={<ProtectedRoute pageKey="legal-land-master"><LandProjectMapPage /></ProtectedRoute>} />
      <Route path="/legal/land/sales" element={<ProtectedRoute pageKey="legal-land-master"><LandSalesPage /></ProtectedRoute>} />
      <Route path="/legal/land/properties/:id/sales" element={<ProtectedRoute pageKey="legal-land-master"><LandSalesPage /></ProtectedRoute>} />
      <Route path="/legal/land/reports" element={<ProtectedRoute pageKey="legal-land-reports"><LandReportsPage /></ProtectedRoute>} />
      <Route path="/legal/land/rs-register" element={<ProtectedRoute pageKey="legal-land-master"><LandRecordRegisterPage kind="rs" /></ProtectedRoute>} />
      <Route path="/legal/land/lr-register" element={<ProtectedRoute pageKey="legal-land-master"><LandRecordRegisterPage kind="lr" /></ProtectedRoute>} />
      {/* Every Legal Setup master; the route checks the master's own page right. */}
      <Route path="/legal/setup/:master" element={<LegalMasterRoute />} />
      <Route
        path="/maintenance"
        element={
          <ProtectedRoute pageKey="maintenance-dashboard">
            <MaintenanceDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll"
        element={
          <ProtectedRoute pageKey="hr-payroll-dashboard">
            <HrPayrollDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/employees"
        element={
          <ProtectedRoute pageKey="employee-master">
            <EmployeeMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/setup/designation-master"
        element={
          <ProtectedRoute pageKey="designation-master">
            <DesignationMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/setup/candidate-master"
        element={
          <ProtectedRoute pageKey="candidate-master">
            <CandidateMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/setup/shift-master"
        element={
          <ProtectedRoute pageKey="shift-master">
            <ShiftMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/setup/grace-time-master"
        element={
          <ProtectedRoute pageKey="grace-time-master">
            <GraceTimeMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/setup/hr-policy"
        element={
          <ProtectedRoute pageKey="hr-policy-settings">
            <HrPolicySettings />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/setup/snap-types"
        element={
          <ProtectedRoute pageKey="snap-type-master">
            <SnapTypeMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/setup/work-location-master"
        element={
          <ProtectedRoute pageKey="work-location-master">
            <WorkLocationMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/setup/deduction-addition-master"
        element={
          <ProtectedRoute pageKey="deduction-addition-master">
            <DeductionAdditionMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/setup/salary-structure"
        element={
          <ProtectedRoute pageKey="salary-structure">
            <SalaryStructure />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/payroll-run"
        element={
          <ProtectedRoute pageKey="payroll-run">
            <PayrollRun />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/payroll-run/:runId/payslip/:employeeId"
        element={
          <ProtectedRoute pageKey="payroll-run">
            <Payslip />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/attendance"
        element={
          <ProtectedRoute pageKey="employee-attendance">
            <EmployeeAttendance />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/hr-attendance"
        element={
          <Navigate to="/hr-payroll/attendance-leave-overtime?tab=punches" replace />
        }
      />
      <Route
        path="/hr-payroll/daily-attendance"
        element={
          <Navigate to="/hr-payroll/attendance-leave-overtime?tab=punches" replace />
        }
      />
      <Route path="/hr-payroll/notice-board" element={<ProtectedRoute pageKey="employee-notice"><NoticeBoardPage /></ProtectedRoute>} />
      <Route
        path="/hr-payroll/employee-portal-access"
        element={
          <ProtectedRoute pageKey="employee-portal-access">
            <EmployeePortalAccess />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/attendance-leave-overtime"
        element={
          <ProtectedRoute pageKey="attendance-leave-overtime">
            <AttendanceLeaveOvertime />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/salary-calculation"
        element={
          <ProtectedRoute pageKey="salary-calculation">
            <SalaryCalculation />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/reports"
        element={
          <ProtectedRoute pageKey="payroll-reports">
            <Navigate to="/reports?section=hr-payroll" replace />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/salary-revisions"
        element={
          <ProtectedRoute pageKey="salary-revision">
            <SalaryRevisions />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/loans"
        element={
          <ProtectedRoute pageKey="employee-loan">
            <EmployeeLoans />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/salary-payments"
        element={
          <ProtectedRoute pageKey="salary-payment">
            <SalaryPayments />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/incentive"
        element={
          <ProtectedRoute pageKey="incentive">
            <IncentiveMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/setup/holiday-master"
        element={
          <ProtectedRoute pageKey="holiday-master">
            <HolidayMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/interviews"
        element={
          <ProtectedRoute pageKey="interview">
            <Interview />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/offer-letter-joining"
        element={
          <ProtectedRoute pageKey="offer-letter-joining">
            <OfferLetterJoining />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/appointment-letters"
        element={
          <ProtectedRoute pageKey="appointment-letter">
            <AppointmentLetter />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/attendance-day/:id"
        element={
          <ProtectedRoute pageKey="attendance-leave-overtime">
            <AttendanceDayPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/hr-payroll/employee-requests"
        element={
          <ProtectedRoute pageKey="employee-requests">
            <EmployeeRequests />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/directory"
        element={
          <ProtectedRoute pageKey="maintenance-directory">
            <MaintenanceDirectory />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/customer/:bookingId"
        element={
          <ProtectedRoute pageKey="maintenance-directory">
            <CustomerMaintenanceProfile />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/bills"
        element={
          <ProtectedRoute pageKey="maintenance-bills">
            <MaintenanceBills />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/security-attendance"
        element={
          <ProtectedRoute pageKey="maintenance-security-attendance">
            <SecurityAttendance />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/security-gates"
        element={
          <ProtectedRoute pageKey="security-gates">
            <SecurityGates />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/security-guards"
        element={
          <ProtectedRoute pageKey="security-guards">
            <SecurityGuards />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/residents"
        element={
          <ProtectedRoute pageKey="security-residents">
            <SecurityResidents />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/ads"
        element={
          <SuperAdminRoute>
            <SecurityAds />
          </SuperAdminRoute>
        }
      />
      <Route
        path="/maintenance/security-live"
        element={
          <ProtectedRoute pageKey="security-live">
            <SecurityLive />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/geofences"
        element={
          <ProtectedRoute pageKey="security-geofences">
            <SecurityGeofences />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/key-custodian"
        element={
          <ProtectedRoute pageKey="maintenance-key-custodian">
            <KeyCustodian />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/electricity"
        element={
          <ProtectedRoute pageKey="maintenance-electricity">
            <ElectricityMaintenance />
          </ProtectedRoute>
        }
      />
      <Route
        path="/maintenance/service-requests"
        element={
          <ProtectedRoute pageKey="crm-service-tickets">
            <MaintenanceServiceRequests />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/meter-reading"
        element={
          <ProtectedRoute pageKey="meter-reading-master">
            <MeterReadingMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/electricity-provider"
        element={
          <ProtectedRoute pageKey="electricity-provider-master">
            <ElectricityProviderMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/electricity-tariff"
        element={
          <ProtectedRoute pageKey="electricity-tariff-master">
            <ElectricityTariffMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/charge-head"
        element={
          <ProtectedRoute pageKey="charge-head-master">
            <ChargeHeadMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr"
        element={
          <ProtectedRoute pageKey="civilworkdpr-dashboard">
            <CivilWorkDprDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/work-allocation"
        element={
          <ProtectedRoute pageKey="civilworkdpr-work-done">
            <CivilWorkDprWorkDone />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/activity-reporting"
        element={
          <ProtectedRoute pageKey="civilworkdpr-activity-reporting">
            <CivilWorkDprActivityReporting />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/quality-check"
        element={
          <ProtectedRoute pageKey="civilworkdpr-quality-check">
            <CivilWorkDprQualityCheck />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/work-transfer"
        element={
          <ProtectedRoute pageKey="civilworkdpr-work-transfer">
            <CivilWorkDprWorkTransfer />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/amendment"
        element={
          <ProtectedRoute pageKey="civilworkdpr-amendment">
            <CivilWorkDprAmendment />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/query"
        element={
          <ProtectedRoute pageKey="civilworkdpr-query">
            <CivilWorkDprQuery />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/dpr-tag-master"
        element={
          <ProtectedRoute pageKey="dpr-tag-master">
            <DprTagMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/floor-master"
        element={
          <ProtectedRoute pageKey="dpr-floor-master">
            <FloorMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/layout-drawings"
        element={
          <ProtectedRoute pageKey="dpr-layout-drawings">
            <LayoutDrawings />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/room-category-master"
        element={
          <ProtectedRoute pageKey="room-category-master">
            <RoomCategoryMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/room-composition"
        element={
          <ProtectedRoute pageKey="room-composition-builder">
            <RoomCompositionBuilder />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/room-master"
        element={
          <ProtectedRoute pageKey="civilworkdpr-room-master">
            <RoomMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/work-checkpoint-master"
        element={
          <ProtectedRoute pageKey="work-checkpoint-master">
            <WorkCheckpointMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/dependency"
        element={
          <ProtectedRoute pageKey="civilworkdpr-dependency">
            <DependencyTracker />
          </ProtectedRoute>
        }
      />
      <Route
        path="/civilworkdpr/worker-attendance"
        element={
          <ProtectedRoute pageKey="civilworkdpr-worker-attendance">
            <WorkerAttendance />
          </ProtectedRoute>
        }
      />
      <Route
        path="/followup"
        element={
          <ProtectedRoute pageKey="followup-dashboard">
            <FollowUp />
          </ProtectedRoute>
        }
      />
      {/* Recurring tasks are in the one list at Follow-Up › Tasks. */}
      <Route path="/followup/recurring-tasks" element={<Navigate to="/followup/setup/task-master" replace />} />
      <Route
        path="/followup/recurring-report"
        element={
          <ProtectedRoute pageKeys={["followup-recurring-report", "task-performance-report", "report-task-performance-report"]}>
            <RecurringReport />
          </ProtectedRoute>
        }
      />
      {/* Everyone signed in: a person's own recurring-task updates (the bell links here). */}
      <Route
        path="/followup/my-updates"
        element={
          <ProtectedRoute>
            <MyUpdates />
          </ProtectedRoute>
        }
      />
      <Route
        path="/followup/close-tasks"
        element={
          <ProtectedRoute pageKey="followup-close-tasks">
            <ClosedTasks />
          </ProtectedRoute>
        }
      />
      <Route
        path="/followup/cancelled-tasks"
        element={
          <ProtectedRoute pageKey="followup-cancelled-tasks">
            <CancelledTasks />
          </ProtectedRoute>
        }
      />
      <Route
        path="/followup/task-transfer"
        element={
          <ProtectedRoute pageKey="followup-task-transfer">
            <TaskTransfer />
          </ProtectedRoute>
        }
      />
      {/* The Task Performance Report is part of the Performance Report (its one-time tasks). */}
      <Route path="/followup/task-performance-report" element={<Navigate to="/followup/recurring-report?frequency=One-time" replace />} />
      {/* The Task Management dashboard is now part of the Follow-Up dashboard. */}
      <Route path="/followup/task-dashboard" element={<Navigate to="/followup" replace />} />
      <Route
        path="/followup/tag-performance-report"
        element={
          <ProtectedRoute pageKeys={["task-performance-report", "report-tag-performance-report"]}>
            <TagPerformanceReport />
          </ProtectedRoute>
        }
      />
      <Route
        path="/followup/entry-type-doc-followup-report"
        element={
          <ProtectedRoute pageKeys={["entry-type-doc-followup-report", "report-entry-type-doc-followup-report"]}>
            <EntryTypeDocFollowUpReport />
          </ProtectedRoute>
        }
      />

      {/* MASTERS */}
      <Route
        path="/masters/contractors"
        element={
          <ProtectedRoute pageKey="contractor-master">
            <ContractorMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/suppliers"
        element={
          <ProtectedRoute pageKey="supplier-master">
            <SupplierMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/customers"
        element={
          <ProtectedRoute pageKey="customer-master">
            <CustomerMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/banks"
        element={
          <ProtectedRoute pageKey="bank-master">
            <BankMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/partners"
        element={
          <ProtectedRoute pageKey="partner-master">
            <PartnerMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/expenses"
        element={
          <ProtectedRoute pageKey="expenses-master">
            <ExpensesMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/items"
        element={
          <ProtectedRoute pageKey="item-master">
            <ItemMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/item-groups"
        element={
          <ProtectedRoute pageKey="item-group">
            <ItemGroupMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/hsn"
        element={
          <ProtectedRoute pageKey="hsn-master">
            <HsnMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/financial-year"
        element={
          <ProtectedRoute pageKey="financial-year-master">
            <FinancialYearMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/cheque"
        element={
          <ProtectedRoute pageKey="cheque-master">
            <ChequeMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material"
        element={
          <ProtectedRoute pageKey="material-dashboard">
            <MaterialDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/grn"
        element={
          <ProtectedRoute pageKey="grn-master">
            <GRN />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/vehicle-in-out"
        element={
          <ProtectedRoute pageKey="vehicle-in-out">
            <VehicleInOut />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/short-close"
        element={
          <ProtectedRoute pageKey="short-close">
            <ShortClose />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset"
        element={
          <ProtectedRoute pageKey="fixed-asset-dashboard">
            <FixedAssetDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset/record"
        element={
          <ProtectedRoute pageKey="fixed-asset-record">
            <FixedAssetRecord />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset/tagging"
        element={
          <ProtectedRoute pageKey="fixed-asset-tagging">
            <FixedAssetTagging />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset/depreciation-tag-stickers"
        element={
          <ProtectedRoute pageKey="fixed-asset-tagging">
            <FixedAssetDepreciationTagStickers />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset/transfer"
        element={
          <ProtectedRoute pageKey="asset-transfer">
            <AssetTransfer />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset/inventory-import"
        element={
          <ProtectedRoute pageKey="fixed-asset-inventory-import">
            <FixedAssetInventoryImport />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset/assignment"
        element={
          <ProtectedRoute pageKey="fixed-asset-assignment">
            <FixedAssetAssignment />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset/quality-check"
        element={
          <ProtectedRoute pageKey="fixed-asset-quality-check">
            <FixedAssetQualityCheck />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset/maintenance"
        element={
          <ProtectedRoute pageKey="fixed-asset-maintenance">
            <FixedAssetMaintenance />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset/depreciation-generate"
        element={
          <ProtectedRoute pageKey="fixed-asset-depreciation-generate">
            <FixedAssetDepreciationGenerate />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset/id-template-master"
        element={
          <ProtectedRoute pageKey="id-template-master">
            <IDTemplateMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/fixed-asset/depreciation-setup"
        element={
          <ProtectedRoute pageKey="depreciation-setup">
            <DepreciationSetup />
          </ProtectedRoute>
        }
      />
      <Route
        path="/finance/invoice"
        element={
          <ProtectedRoute pageKey="expense-booking">
            <MaterialExpenseBookingMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/expense-booking"
        element={<InvoiceRedirect />}
      />
      <Route
        path="/material/debit-note"
        element={
          <ProtectedRoute pageKey="debit-note">
            <DebitNoteMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/boq"
        element={
          <ProtectedRoute pageKey="boq">
            <BOQ />
          </ProtectedRoute>
        }
      />

      <Route
        path="/material/work-order"
        element={
          <ProtectedRoute pageKey="engineering-work-order">
            <WorkOrderMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/material-request"
        element={
          <ProtectedRoute pageKey="material-request">
            <MaterialRequestPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/amendment"
        element={
          <ProtectedRoute pageKey="material-amendment">
            <MaterialAmendment />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/issues"
        element={
          <ProtectedRoute pageKey="material-issues">
            <Issues />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/issue-return"
        element={
          <ProtectedRoute pageKey="material-issue-return">
            <IssueReturn />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/purchase-order"
        element={
          <ProtectedRoute pageKey="purchase-orders">
            <PurchaseOrderMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/quotation"
        element={
          <ProtectedRoute pageKey="quotation">
            <QuotationPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/l1-chart"
        element={
          <ProtectedRoute pageKey="l1-chart">
            <L1ChartPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/t-c-master"
        element={
          <ProtectedRoute pageKey="t-c-master">
            <TCMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/inventory-master"
        element={
          <ProtectedRoute pageKey="inventory-master">
            <InventoryMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/stock"
        element={
          <ProtectedRoute pageKey="stock-ledger">
            <Stock />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/stock-update"
        element={
          <ProtectedRoute pageKey="stock-update">
            <StockUpdate />
          </ProtectedRoute>
        }
      />
      <Route
        path="/sales/stock-update"
        element={
          <ProtectedRoute pageKey="sales-stock-update">
            <StockUpdate module="Sales" pageKey="sales-stock-update" />
          </ProtectedRoute>
        }
      />
      <Route
        path="/material/stock-transfer"
        element={
          <ProtectedRoute pageKey="stock-transfers">
            <StockTransfer />
          </ProtectedRoute>
        }
      />

      {/* SALES */}
      <Route
        path="/sales"
        element={
          <ProtectedRoute pageKey="sales-dashboard">
            <SalesDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/sales/sale-order"
        element={
          <ProtectedRoute pageKey="sale-order">
            <SaleOrder />
          </ProtectedRoute>
        }
      />
      <Route
        path="/sales/sale-invoice"
        element={
          <ProtectedRoute pageKey="sale-invoice">
            <SaleInvoice />
          </ProtectedRoute>
        }
      />
      <Route
        path="/sales/payment"
        element={
          <ProtectedRoute pageKey="sales-payment">
            <SalesPayment />
          </ProtectedRoute>
        }
      />

      {/* ENGINEERING */}
      <Route
        path="/engineering"
        element={
          <ProtectedRoute pageKey="engineering-dashboard">
            <EngineeringDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/ticket"
        element={
          <ProtectedRoute pageKey="ticket-dashboard">
            <TicketDashboard />
          </ProtectedRoute>
        }
      />

      <Route
        path="/ticket/create"
        element={
          <ProtectedRoute pageKey="tickets">
            <CreateTicket />
          </ProtectedRoute>
        }
      />

      <Route
        path="/ticket/my-tickets"
        element={
          <ProtectedRoute pageKey="tickets">
            <MyTickets />
          </ProtectedRoute>
        }
      />

      <Route
        path="/ticket/pending"
        element={
          <AdminRoute>
            <PendingTickets />
          </AdminRoute>
        }
      />

      <Route
        path="/ticket/resolved"
        element={
          <ProtectedRoute pageKey="tickets">
            <ResolvedTickets />
          </ProtectedRoute>
        }
      />
      <Route
        path="/engineering/work-done"
        element={
          <ProtectedRoute pageKey="work-done">
            <WorkDone />
          </ProtectedRoute>
        }
      />
      {/* Engineering-namespaced aliases so the module stays on Engineering */}
      <Route
        path="/engineering/work-order"
        element={
          <ProtectedRoute pageKey="engineering-work-order">
            <WorkOrderMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/engineering/boq"
        element={
          <ProtectedRoute pageKey="boq">
            <BOQ />
          </ProtectedRoute>
        }
      />
      <Route
        path="/engineering/checking"
        element={
          <ProtectedRoute pageKey="engineering-checking">
            <EngineeringChecking />
          </ProtectedRoute>
        }
      />
      <Route
        path="/engineering/check-master"
        element={
          <ProtectedRoute pageKey="engineering-check-master">
            <EngineeringCheckMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/engineering/work-types"
        element={
          <ProtectedRoute pageKey="engineering-work-types">
            <EngineeringWorkTypes />
          </ProtectedRoute>
        }
      />
      <Route
        path="/engineering/dpr"
        element={
          <ProtectedRoute pageKey="dpr">
            <DailyProgressReport />
          </ProtectedRoute>
        }
      />
      <Route
        path="/engineering/amendment"
        element={
          <ProtectedRoute pageKey="engineering-amendment">
            <EngineeringAmendment />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/card"
        element={
          <ProtectedRoute pageKey="card-master">
            <CardMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/tds"
        element={
          <ProtectedRoute pageKey="tds-master">
            <TdsMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/account-group"
        element={
          <ProtectedRoute pageKey="account-head">
            <AccountGroupMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/named-entry-type"
        element={
          <ProtectedRoute pageKey="named-entry-type">
            <NamedEntryTypeMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/type-of-doc"
        element={
          <ProtectedRoute pageKey="type-of-doc">
            <TypeOfDocMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/activity"
        element={
          <ProtectedRoute pageKey="activity-master">
            <ActivityMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/engineering-activity"
        element={
          <ProtectedRoute pageKey="engineering-activity-master">
            <EngineeringActivityMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/equipment"
        element={
          <ProtectedRoute pageKey="equipment-master">
            <EquipmentMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/dependency"
        element={
          <ProtectedRoute pageKey="dependency-master">
            <DependencyMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/dependency/new"
        element={
          <ProtectedRoute pageKey="dependency-master">
            <DependencyMasterFormPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/dependency/:id/edit"
        element={
          <ProtectedRoute pageKey="dependency-master">
            <DependencyMasterFormPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/general-ledger"
        element={
          <ProtectedRoute pageKey="general-ledger">
            <GeneralLedgerMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/cost-center"
        element={
          <ProtectedRoute pageKey="cost-center">
            <CostCenterMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/payment-terms"
        element={
          <ProtectedRoute pageKey="payment-terms">
            <PaymentTermMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/profit-center"
        element={
          <ProtectedRoute pageKey="profit-center">
            <ProfitCenterMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/return-reason"
        element={
          <ProtectedRoute pageKey="return-reason-master">
            <ReturnReasonMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/payment-reason"
        element={
          <ProtectedRoute pageKey="payment-reason-master">
            <PaymentReasonMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/debit-note"
        element={
          <ProtectedRoute pageKey="debit-note">
            <DebitNoteMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/billing-terms"
        element={
          <ProtectedRoute pageKey="billing-terms">
            <BillingTermsMaster />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/masters/role-master"
        element={
          <AdminRoute pageKey="roles">
            <RoleMaster />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/masters/menu-types"
        element={
          <AdminRoute pageKey="menu-type">
            <MenuMasterPage />
          </AdminRoute>
        }
      />
      <Route
        path="/masters/business-unit"
        element={
          <ProtectedRoute pageKey="business-unit-master">
            <EnterpriseMasterPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/masters/unit-measurement"
        element={
          <ProtectedRoute pageKey="unit-of-measurement">
            <UnitOfMeasurementMaster />
          </ProtectedRoute>
        }
      />

      {/* USER */}
      <Route
        path="/user/profile"
        element={
          <ProtectedRoute pageKey="user-profile">
            <UserProfilePage />
          </ProtectedRoute>
        }
      />

      {/* DBA CONSOLE */}
      {/* Static paths declared before the dynamic :userId? route below —
          this used to rely on React Router's path-ranking to disambiguate
          /dba/control-panel etc. from /dba/:userId?. Declaring statics
          first removes that dependency so route order can't silently
          break this if these routes are ever moved into a nested <Route>. */}
      <Route
        path="/dba/control-panel"
        element={
          <ProtectedRoute pageKey="dba-control-panel">
            <ControlPanel />
          </ProtectedRoute>
        }
      />
      <Route
        path="/dba/ads"
        element={
          <ProtectedRoute pageKey="dba-ads">
            <AdsManager />
          </ProtectedRoute>
        }
      />
      <Route
        path="/dba/reminders"
        element={
          <ProtectedRoute pageKey="dba-reminders">
            <RemindersManager />
          </ProtectedRoute>
        }
      />
      <Route
        path="/dba/payment-logs"
        element={
          <ProtectedRoute pageKey="dba-payment-logs">
            <PaymentLogs />
          </ProtectedRoute>
        }
      />
      <Route
        path="/dba/gl-posting-failures"
        element={
          <ProtectedRoute pageKey="dba-gl-posting-failures">
            <GLPostingFailures />
          </ProtectedRoute>
        }
      />
      <Route
        path="/dba/:userId?"
        element={
          <ProtectedRoute pageKey="dba-dashboard">
            <DBADashboard />
          </ProtectedRoute>
        }
      />

      {/* ADMIN — bare /admin redirects to home */}
      <Route
        path="/admin"
        element={
          <AdminRoute pageKey="admin-dashboard">
            <AdminDashboard />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/dashboard/:userId?"
        element={
          <AdminRoute pageKey="admin-dashboard">
            <AdminDashboard />
          </AdminRoute>
        }
      />
      <Route
        path="/users"
        element={
          <AdminRoute pageKey="users">
            <Users />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/rights/menu"
        element={
          <AdminRoute pageKey="menu-rights">
            <MenuRights key="menu" />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/rights/reports"
        element={
          <AdminRoute pageKey="menu-rights">
            <MenuRights key="reports" reports />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/rights/widgets"
        element={
          <AdminRoute pageKey="widgets-rights">
            <WidgetRights />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/widget-catalog"
        element={
          <AdminRoute pageKey="widget-catalog">
            <WidgetCatalogAdmin />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/page-definitions"
        element={
          <AdminRoute pageKey="page-definitions">
            <PageDefinitionsAdmin />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/masters/integration-channels"
        element={
          <AdminRoute pageKey="integration-channels">
            <IntegrationChannelsAdmin />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/masters/contractor-categories"
        element={
          <AdminRoute pageKey="contractor-category">
            <ContractorCategoryAdmin />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/masters/godowns"
        element={
          <AdminRoute pageKey="godown-master">
            <GodownAdmin />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/rights/fin-year"
        element={
          <AdminRoute pageKey="fin-year-rights">
            <FinYearRights />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/approval/setup"
        element={
          <AdminRoute pageKey="approval-setup">
            <ApprovalSetup />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/approval/post-rights"
        element={
          <AdminRoute pageKey="post-approval-rights">
            <PostApprovalRights />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/rights/project-access"
        element={
          <AdminRoute pageKey="project-access">
            <ProjectAccess />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/approval/inbox"
        element={
          <ApprovalInboxRoute>
            <ApprovalInbox />
          </ApprovalInboxRoute>
        }
      />
      <Route
        path="/admin/api-integration"
        element={
          <AdminRoute pageKey="api-integration">
            <ApiIntegrationPage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/signature"
        element={
          <AdminRoute pageKey="admin-signatures">
            <SignaturePage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/system-maintenance"
        element={
          <SuperAdminRoute>
            <SystemMaintenancePage />
          </SuperAdminRoute>
        }
      />
      <Route
        path="/admin/script-console"
        element={
          <SuperAdminRoute>
            <ScriptConsolePage />
          </SuperAdminRoute>
        }
      />
      <Route
        path="/admin/apk-manager"
        element={
          <AdminRoute>
            <ApkManagerPage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/app-error-log"
        element={
          <AdminRoute>
            <AppErrorLog />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/profile"
        element={
          <AdminRoute>
            <AdminProfile />
          </AdminRoute>
        }
      />
      <Route
        path="/superadmin/profile"
        element={
          <AdminRoute>
            <SuperAdminProfile />
          </AdminRoute>
        }
      />
      <Route
        path="/dba/profile"
        element={
          <AdminRoute>
            <DBAProfile />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/masters/business-unit"
        element={
          <AdminRoute pageKey="business-unit-master">
            <EnterpriseMasterPage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/masters/project"
        element={
          <AdminRoute pageKeys={["project-master", "project-type-master"]}>
            <ProjectMaster />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/masters/company"
        element={
          <AdminRoute pageKey="company-master">
            <CompanyMaster />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/security/password-reset"
        element={
          <AdminRoute pageKey="password-reset">
            <PasswordResetPage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/activity-browser"
        element={
          <AdminRoute pageKey="activity-browser">
            <ActivityBrowserPage />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/communicator/sms-setup"
        element={
          <AdminRoute pageKey="sms-setup">
            <SmsSetup />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/communicator/email-setup"
        element={
          <AdminRoute pageKey="email-setup">
            <EmailSetup />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/communicator/whatsapp-setup"
        element={
          <AdminRoute pageKey="whatsapp-setup">
            <WhatsAppSetup />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/metrics"
        element={
          <AdminRoute pageKey="metrics-dashboard">
            <MetricsDashboard />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/control-panel"
        element={
          <AdminRoute pageKey="admin-control-panel">
            <AdminControlPanel />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/tickets"
        element={
          <AdminRoute>
            <AdminTicketPanel />
          </AdminRoute>
        }
      />
      <Route
        path="/admin/tickets/resolution"
        element={
          <AdminRoute>
            <TicketResolution />
          </AdminRoute>
        }
      />

      {/* SUPER ADMIN */}
      <Route
        path="/superadmin"
        element={
          <SuperAdminRoute>
            <SuperAdminDashboard />
          </SuperAdminRoute>
        }
      />

      {/* Retire legacy /customer-portal — redirect to CRM client portal */}
      <Route path="/customer-portal" element={<Navigate to="/crm-client-portal" replace />} />
      <Route path="/customer-portal/*" element={<Navigate to="/crm-client-portal" replace />} />

      {/* CUSTOMER PORTAL */}
      <Route
        path="/customer-portal/:userId?"
        element={
          <RequireAuth>
            <RequireRole allowed={["customer"]}>
              <CustomerLayout>
                <RouteErrorBoundary>
                  <Suspense fallback={<PageSkeleton />}>
                    <CustomerPortal />
                  </Suspense>
                </RouteErrorBoundary>
              </CustomerLayout>
            </RequireRole>
          </RequireAuth>
        }
      />

      {/* SUPPLIER HOME — requires auth (supplier sees their portal here) */}
      <Route
        path="/supplier"
        element={
          <RequireAuth>
            <SupplierLayout>
              <RouteErrorBoundary>
                <Suspense fallback={<PageSkeleton />}>
                  <SupplierLanding />
                </Suspense>
              </RouteErrorBoundary>
            </SupplierLayout>
          </RequireAuth>
        }
      />
      {/* SUPPLIER sub-pages — accessible to suppliers directly */}
      <Route
        path="/supplier/catalog"
        element={
          <RequireAuth>
            <SupplierLayout>
              <RouteErrorBoundary>
                <Suspense fallback={<PageSkeleton />}>
                  <SupplierCatalog />
                </Suspense>
              </RouteErrorBoundary>
            </SupplierLayout>
          </RequireAuth>
        }
      />
      <Route
        path="/supplier/quotation/:qtId"
        element={
          <RequireAuth>
            <SupplierLayout>
              <RouteErrorBoundary>
                <Suspense fallback={<PageSkeleton />}>
                  <SupplierQuotationDetail />
                </Suspense>
              </RouteErrorBoundary>
            </SupplierLayout>
          </RequireAuth>
        }
      />
      <Route
        path="/supplier/profile"
        element={
          <RequireAuth>
            <SupplierLayout>
              <RouteErrorBoundary>
                <Suspense fallback={<PageSkeleton />}>
                  <SupplierCompanyProfile />
                </Suspense>
              </RouteErrorBoundary>
            </SupplierLayout>
          </RequireAuth>
        }
      />
      <Route
        path="/supplier/notifications"
        element={
          <RequireAuth>
            <SupplierLayout>
              <RouteErrorBoundary>
                <Suspense fallback={<PageSkeleton />}>
                  <SupplierNotifications />
                </Suspense>
              </RouteErrorBoundary>
            </SupplierLayout>
          </RequireAuth>
        }
      />
      <Route
        path="/supplier/credit-notes"
        element={
          <RequireAuth>
            <SupplierLayout>
              <RouteErrorBoundary>
                <Suspense fallback={<PageSkeleton />}>
                  <SupplierCreditNotes />
                </Suspense>
              </RouteErrorBoundary>
            </SupplierLayout>
          </RequireAuth>
        }
      />
      {/* EMPLOYEE PORTAL */}
      <Route
        path="/employee-login"
        element={
          currentUser
            ? <Navigate to={currentUser.role === "employee portal" ? "/employee" : "/"} replace />
            : <Suspense fallback={<PageSkeleton />}><EmployeeLogin /></Suspense>
        }
      />
      <Route path="/employee-view" element={<Suspense fallback={<PageSkeleton />}><EmployeeView /></Suspense>} />
      <Route path="/employee" element={<EmployeePortalRoute><EmployeeDashboard /></EmployeePortalRoute>} />
      <Route path="/employee/salary" element={<EmployeePortalRoute><EmployeeSalary /></EmployeePortalRoute>} />
      <Route path="/employee/payslips" element={<EmployeePortalRoute><EmployeePayslips /></EmployeePortalRoute>} />
      <Route path="/employee/attendance" element={<EmployeePortalRoute><EmployeePortalAttendance /></EmployeePortalRoute>} />
      <Route path="/employee/leave" element={<EmployeePortalRoute><EmployeeLeave /></EmployeePortalRoute>} />
      <Route path="/employee/holidays" element={<EmployeePortalRoute><EmployeeHolidays /></EmployeePortalRoute>} />
      <Route path="/employee/requests" element={<EmployeePortalRoute><EmployeeSelfService /></EmployeePortalRoute>} />
      <Route path="/employee/team" element={<EmployeePortalRoute><EmployeeTeam /></EmployeePortalRoute>} />
      <Route path="/employee/notices" element={<EmployeePortalRoute><EmployeeNotices /></EmployeePortalRoute>} />
      <Route path="/employee/login-history" element={<EmployeePortalRoute><EmployeeLoginHistory /></EmployeePortalRoute>} />

      <Route
        path="/supplier-login"
        element={
          currentUser
            ? <Navigate to="/supplier" replace />
            : <Suspense fallback={<PageSkeleton />}><SupplierLogin /></Suspense>
        }
      />

      {/* SUPPLIER PORTAL — admin/super_admin monitoring view only */}
      <Route
        path="/supplier-portal/:userId?"
        element={
          <RequireAuth>
            <RequireRole allowed={[...PRIVILEGED_ROLES]}>
              <SupplierLayout>
                <RouteErrorBoundary>
                  <Suspense fallback={<PageSkeleton />}>
                    <SupplierDashboard />
                  </Suspense>
                </RouteErrorBoundary>
              </SupplierLayout>
            </RequireRole>
          </RequireAuth>
        }
      />
      <Route
        path="/supplier-portal/:userId/quotation/:qtId"
        element={
          <RequireAuth>
            <RequireRole allowed={[...PRIVILEGED_ROLES]}>
              <SupplierLayout>
                <RouteErrorBoundary>
                  <Suspense fallback={<PageSkeleton />}>
                    <SupplierQuotationDetail />
                  </Suspense>
                </RouteErrorBoundary>
              </SupplierLayout>
            </RequireRole>
          </RequireAuth>
        }
      />
      <Route
        path="/supplier-portal/:userId/catalog"
        element={
          <RequireAuth>
            <RequireRole allowed={[...PRIVILEGED_ROLES]}>
              <SupplierLayout>
                <RouteErrorBoundary>
                  <Suspense fallback={<PageSkeleton />}>
                    <SupplierCatalog />
                  </Suspense>
                </RouteErrorBoundary>
              </SupplierLayout>
            </RequireRole>
          </RequireAuth>
        }
      />

      {/* MAINTENANCE & 404 - /maintenance itself is the building-maintenance module, so the page that everyone is held on has its own path */}
      <Route path="/system-maintenance" element={<Maintenance />} />
      <Route path="/sales-automation/social-media" element={<ProtectedRoute pageKey="sa-social-media"><SaSocialMediaMaster /></ProtectedRoute>} />
      <Route path="/sales-automation/campaigns" element={<ProtectedRoute pageKeys={["sa-campaigns", "sa-ads"]}><SaCampaignMaster /></ProtectedRoute>} />
      <Route path="/sales-automation/ads" element={<CampaignsRedirect tab="ads" />} />
      <Route path="/sales-automation/ad-sets" element={<CampaignsRedirect tab="sets" />} />
      <Route path="/sales-automation/leads" element={<ProtectedRoute pageKey="sa-leads"><SaLeadManagement /></ProtectedRoute>} />
      <Route path="/sales-automation/leads/:id" element={<ProtectedRoute pageKey="sa-leads"><SaLeadPage /></ProtectedRoute>} />
      <Route path="/sales-automation/my-day" element={<ProtectedRoute pageKey="sa-leads"><SaMyDay /></ProtectedRoute>} />
      <Route path="/sales-automation/pipeline" element={<ProtectedRoute pageKey="sa-leads"><SaLeadPipeline /></ProtectedRoute>} />
      <Route path="/sales-automation/channel-partners" element={<ProtectedRoute pageKey="sa-channel-partners"><SaChannelPartners /></ProtectedRoute>} />
      <Route path="/sales-automation/lead-activities" element={<ProtectedRoute pageKey="sa-lead-activities"><SaLeadActivities /></ProtectedRoute>} />
      <Route path="/sales-automation/calls" element={<ProtectedRoute pageKeys={["sa-inquiry", "sa-followups"]}><SaCalls /></ProtectedRoute>} />
      {/* The two pages Calls took the place of */}
      <Route path="/sales-automation/followups" element={<Navigate to="/sales-automation/calls" replace />} />
      <Route path="/sales-automation/inquiry" element={<Navigate to="/sales-automation/calls" replace />} />
      <Route path="/sales-automation/lead-tasks" element={<ProtectedRoute pageKey="sa-lead-tasks"><SaLeadTasks /></ProtectedRoute>} />
      <Route path="/sales-automation/distribution" element={<ProtectedRoute pageKey="sa-lead-distribution"><SaLeadDistribution /></ProtectedRoute>} />
      <Route path="/sales-automation/site-visits" element={<ProtectedRoute pageKey="sa-site-visits"><SaSiteVisits /></ProtectedRoute>} />
      <Route path="/sales-automation" element={<ProtectedRoute pageKey="sa-leads"><SaDashboard /></ProtectedRoute>} />
      {/* Old dashboard URLs (incl. the former 3 separate dashboards) -> the module root */}
      <Route path="/sales-automation/dashboard/*" element={<Navigate to="/sales-automation" replace />} />
      <Route path="/sales-automation/reports" element={<ProtectedRoute pageKey="sa-reports"><SaReports /></ProtectedRoute>} />
      <Route path="/sales-automation/teams" element={<ProtectedRoute pageKey="sa-teams"><SaTeamManagement /></ProtectedRoute>} />
      <Route path="/sales-automation/lead-transfers" element={<ProtectedRoute pageKey="sa-lead-transfers"><SaLeadTransfers /></ProtectedRoute>} />
      <Route path="/sales-automation/distribution-rules" element={<ProtectedRoute pageKey="sa-distribution-rules"><SaDistributionRules /></ProtectedRoute>} />
      {/* SA Role Master retired - it duplicated the generic Admin > Menu Rights
          page (role-level + per-user permissions for every sa-* page already
          lived there too, via dbo.PageDefinitions' Module='Sales Automation').
          Redirect any old link/bookmark to the one real permission editor. */}
      <Route path="/sales-automation/role-master" element={<Navigate to="/admin/rights/menu" replace />} />
      {/* ── CRM Module ─────────────────────────────────────────────────────────── */}
      <Route path="/crm/customers"       element={<ProtectedRoute pageKey="crm-customers"><CrmCustomers /></ProtectedRoute>} />
      <Route path="/crm/applications"    element={<ProtectedRoute pageKey="crm-applications"><CrmApplication /></ProtectedRoute>} />
      <Route path="/crm/bookings"        element={<ProtectedRoute pageKey="crm-bookings"><CrmBooking /></ProtectedRoute>} />
      <Route path="/crm/unit-changes" element={<ProtectedRoute pageKey="crm-bookings"><CrmUnitChanges /></ProtectedRoute>} />
      <Route path="/crm/booking-amendments" element={<ProtectedRoute pageKey="crm-bookings"><CrmBookingAmendments /></ProtectedRoute>} />
      <Route path="/crm/welcome-calls"   element={<ProtectedRoute pageKey="crm-welcome-calls"><CrmWelcomeCall /></ProtectedRoute>} />
      <Route path="/crm/agreements"      element={<ProtectedRoute pageKey="crm-agreements"><CrmAgreement /></ProtectedRoute>} />
      {/* Merged into the Agreement workspace — redirect old links */}
      <Route path="/crm/agreement-papers" element={<ProtectedRoute pageKey="crm-agreements"><AgreementTabRedirect tab="papers" /></ProtectedRoute>} />
      {/* Allotment Letter removed from the CRM workflow — send stale links to the
          Agreement workspace (keeping ?bookingId= so a per-booking link still lands right) */}
      <Route path="/crm/allotment-letter" element={<AgreementTabRedirect tab="overview" />} />
      <Route path="/crm/payments"         element={<ProtectedRoute pageKey="crm-payments"><CrmPaymentMilestones /></ProtectedRoute>} />
      <Route path="/crm/demands"          element={<ProtectedRoute pageKey="crm-payments"><CrmDemands /></ProtectedRoute>} />
      <Route path="/crm/money-receipts"   element={<ProtectedRoute pageKey="crm-money-receipts"><CrmMoneyReceipts /></ProtectedRoute>} />
      <Route path="/crm/on-account"       element={<ProtectedRoute pageKey="crm-payments"><CrmOnAccount /></ProtectedRoute>} />
      <Route path="/crm/invoices"         element={<ProtectedRoute pageKey="crm-invoices"><CrmInvoices /></ProtectedRoute>} />
      <Route path="/crm/possession" element={<ProtectedRoute pageKey="crm-possession"><CrmPossession /></ProtectedRoute>} />
      {/* The three pages it replaced: their links keep working. */}
      <Route path="/crm/handover" element={<ProtectedRoute pageKey="crm-possession"><CrmPossession /></ProtectedRoute>} />
      <Route path="/crm/service-tickets"  element={<ProtectedRoute pageKey="crm-service-tickets"><CrmServiceTickets /></ProtectedRoute>} />
      <Route path="/crm/cancellations"    element={<ProtectedRoute pageKey="crm-cancellations"><CrmCancellations /></ProtectedRoute>} />
      <Route path="/crm/refunds"          element={<ProtectedRoute pageKey="crm-refunds"><CrmRefunds /></ProtectedRoute>} />
      <Route path="/crm/credit-notes"     element={<ProtectedRoute pageKey="crm-refunds"><CrmCreditNotes /></ProtectedRoute>} />
      <Route path="/crm/customer-360"     element={<ProtectedRoute pageKey="crm-customer-360"><CrmCustomer360 /></ProtectedRoute>} />
      <Route path="/crm/loan-details"     element={<ProtectedRoute pageKey="crm-loan-details"><CrmLoanTracking /></ProtectedRoute>} />
      <Route path="/crm/dashboard"             element={<ProtectedRoute pageKey="crm-dashboard"><CrmDashboard /></ProtectedRoute>} />
      <Route path="/crm/leads"                 element={<ProtectedRoute pageKey="crm-leads"><CrmLeads /></ProtectedRoute>} />
      <Route path="/crm/legal-milestones"      element={<ProtectedRoute pageKey="crm-legal-milestones"><CrmLegalMilestones /></ProtectedRoute>} />
      <Route path="/crm/noc"                   element={<ProtectedRoute pageKey="crm-noc"><CrmNoc /></ProtectedRoute>} />
      <Route path="/crm/sales-deed"            element={<ProtectedRoute pageKey="crm-sales-deed"><CrmSalesDeed /></ProtectedRoute>} />
      {/* Merged into the Agreement workspace — redirect old links */}
      <Route path="/crm/afs-query-payment"     element={<ProtectedRoute pageKey="crm-afs-query-payment"><AgreementTabRedirect tab="afs-payment" /></ProtectedRoute>} />
      <Route path="/crm/afs-registry"         element={<ProtectedRoute pageKey="crm-afs-registry"><AgreementTabRedirect tab="afs-registry" /></ProtectedRoute>} />
      {/* Merged into the Sale Deed page's "Registration" tab — redirect old links */}
      <Route path="/crm/query-payment"         element={<ProtectedRoute pageKey="crm-query-payment"><SalesDeedTabRedirect tab="Query Payment" /></ProtectedRoute>} />
      <Route path="/crm/registry"              element={<ProtectedRoute pageKey="crm-registry"><SalesDeedTabRedirect tab="Registry" /></ProtectedRoute>} />
      <Route path="/crm/mutation"              element={<ProtectedRoute pageKey="crm-mutation"><CrmMutation /></ProtectedRoute>} />
      <Route path="/crm/oc-cc"                 element={<ProtectedRoute pageKey="crm-oc-cc"><CrmOcCc /></ProtectedRoute>} />
      <Route path="/crm/pre-possession" element={<ProtectedRoute pageKey="crm-possession"><CrmPossession /></ProtectedRoute>} />
      <Route path="/crm/possession-notice" element={<ProtectedRoute pageKey="crm-possession"><CrmPossession /></ProtectedRoute>} />
      <Route path="/crm/construction-updates"  element={<ProtectedRoute pageKey="crm-construction-updates"><CrmConstructionUpdates /></ProtectedRoute>} />
      {/* Communication Log page removed — stale links land on Bookings */}
      <Route path="/crm/communication"         element={<Navigate to="/crm/bookings" replace />} />
      <Route path="/crm/customer-bank-details" element={<ProtectedRoute pageKey="crm-customer-bank-details"><CrmCustomerBankDetails /></ProtectedRoute>} />
      <Route path="/crm/unit-matrix"    element={<ProtectedRoute pageKey="crm-unit-matrix"><UnitMatrixPage /></ProtectedRoute>} />
      <Route path="/crm/parking-matrix" element={<ProtectedRoute pageKey="crm-parking-matrix"><ParkingMatrixPage /></ProtectedRoute>} />
      <Route path="/crm/brokerage"             element={<ProtectedRoute pageKey="crm-brokerage"><CrmBrokerage /></ProtectedRoute>} />
      <Route path="/crm/payment-plans"         element={<ProtectedRoute pageKeys={["crm-payment-plans", "crm-milestone-master"]}><CrmPaymentPlans /></ProtectedRoute>} />
      <Route path="/crm/setup/auto-project-setup" element={<ProtectedRoute pageKey="crm-auto-project-setup"><CrmProjectAutoSetup /></ProtectedRoute>} />
      <Route path="/crm/setup/plot-master" element={<ProtectedRoute pageKey="crm-auto-project-setup"><CrmPlotMaster /></ProtectedRoute>} />
      {/* These masters are shared with the Follow-Up module (same
          component/data, same pageKey gating) — registered again under
          /crm/setup/* so the CRM Setup menu can link straight to them
          without the URL prefix flipping the whole app into Follow-Up
          chrome (ModuleContext derives activeModule from the path prefix;
          see the Setup-menu-to-CRM-module migration earlier in this
          project's history for the original version of this bug). */}
      <Route path="/crm/setup/unit-master"         element={<ProtectedRoute pageKey="followup-unit-master"><UnitMaster /></ProtectedRoute>} />
      <Route path="/crm/setup/block-master"        element={<ProtectedRoute pageKey="followup-block-master"><BlockMaster /></ProtectedRoute>} />
      <Route path="/crm/setup/payment-plan-master" element={<ProtectedRoute pageKey="payment-plan-master"><PaymentPlanMaster /></ProtectedRoute>} />
      <Route path="/crm/setup/parking-master"      element={<ProtectedRoute pageKeys={["followup-parking-master", "followup-parking-slot-master"]}><ParkingMaster /></ProtectedRoute>} />
      <Route path="/crm/setup/parking-slot-master" element={<ProtectedRoute pageKeys={["followup-parking-slot-master", "followup-parking-master"]}><Navigate to="/crm/setup/parking-master?tab=slots" replace /></ProtectedRoute>} />
      <Route path="/crm/setup/extra-charge-master" element={<ProtectedRoute pageKey="followup-extra-charge-master"><ExtraChargeMaster /></ProtectedRoute>} />
      <Route path="/crm/resales" element={<ProtectedRoute pageKey="crm-resales"><CrmResales /></ProtectedRoute>} />
      <Route path="/crm/resales/:id" element={<ProtectedRoute pageKey="crm-resales"><CrmResaleCase /></ProtectedRoute>} />
      <Route path="/crm/transfer-deeds" element={<ProtectedRoute pageKey="crm-transfer-deeds"><CrmTransferDeeds /></ProtectedRoute>} />
      <Route path="/crm/ownership-changes" element={<ProtectedRoute pageKey="crm-ownership-changes"><CrmOwnershipChanges /></ProtectedRoute>} />
      <Route path="/masters/project-type-master" element={<ProtectedRoute pageKeys={["project-type-master", "project-master"]}><Navigate to="/admin/masters/project?tab=types" replace /></ProtectedRoute>} />
      <Route path="/followup/setup/department-master" element={<ProtectedRoute pageKey="followup-department-master"><DepartmentMaster /></ProtectedRoute>} />
      <Route path="/followup/setup/tag-master" element={<ProtectedRoute pageKey="followup-tag-master"><TagMaster /></ProtectedRoute>} />
      <Route path="/followup/setup/cancel-template" element={<ProtectedRoute pageKey="followup-cancel-template-master"><CancelTemplateMaster /></ProtectedRoute>} />
      <Route path="/followup/setup/task-master" element={<ProtectedRoute pageKeys={["task-master", "followup-recurring-tasks"]}><FollowupTasks /></ProtectedRoute>} />
      <Route path="/crm/milestone-master"      element={<ProtectedRoute pageKeys={["crm-milestone-master", "crm-payment-plans"]}><Navigate to="/crm/payment-plans?tab=milestones" replace /></ProtectedRoute>} />
      <Route path="/crm/brokerage-rate-tiers"  element={<ProtectedRoute pageKeys={["crm-brokerage-rate-tiers", "broker-master"]}><Navigate to="/masters/brokers?tab=tiers" replace /></ProtectedRoute>} />
      <Route path="/crm/setup/gst-rules"       element={<ProtectedRoute pageKey="crm-gst-rule-master"><CrmGstRuleMaster /></ProtectedRoute>} />
      <Route path="/crm/setup/reminders"       element={<ProtectedRoute pageKey="crm-reminder-setup"><CrmReminderSetup /></ProtectedRoute>} />
      <Route path="/masters/brokers"           element={<ProtectedRoute pageKeys={["broker-master", "crm-brokerage-rate-tiers"]}><CrmBrokerMaster /></ProtectedRoute>} />
      <Route path="/crm/broker-payments"       element={<ProtectedRoute pageKey="crm-brokerage"><Navigate to="/crm/brokerage" replace /></ProtectedRoute>} />
      <Route path="/crm/parking-booking"       element={<ProtectedRoute pageKey="crm-parking-booking"><CrmParkingBookingPage /></ProtectedRoute>} />
      <Route path="*" element={<Suspense fallback={<Loader />}><NotFound /></Suspense>} />
    </Routes>
  );
}

// ─── App Root ─────────────────────────────────────────────────────────────────
function App() {
  const [initialLoading, setInitialLoading] = useState(true);

  useEffect(() => {
    const timer = setTimeout(() => setInitialLoading(false), 500);
    return () => clearTimeout(timer);
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <Toaster position="top-right" closeButton />
      <AccessDeniedPopup />
      <SystemUpdateBanner />
      <NewBuildWatcher />
      {/* ActivityBrowserProvider is always mounted so AuthSessionBridge is always inside it.
          The initialLoading gate moved inside the tree to avoid provider context being missing
          during hot-module-reload or React strict-mode double-renders. */}
      <ActivityBrowserProvider>
        <AuthSessionBridge>
          {initialLoading ? <Loader /> : null}
          {initialLoading ? null : (
            <Router>
              <ModuleProvider>
                <ThemeProvider>
                  <AppRoutes />
                  <MaintenanceWatcher />
                  {/* The welcome that wipes across after signing in and uncovers the dashboard. */}
                  <HandoverCurtain />
                </ThemeProvider>
              </ModuleProvider>
            </Router>
          )}
        </AuthSessionBridge>
      </ActivityBrowserProvider>
    </QueryClientProvider>
  );
}

export default App;
