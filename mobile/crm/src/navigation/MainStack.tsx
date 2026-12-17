// Civilier CRM's layout, as Civilier Home's (mobile/maintenance CustomerStack.tsx): a floating, rounded tab bar —
// Home, Bookings, CRM (every other CRM list), Maintenance, each shown only to staff with a right on it — and Menu,
// which pops up the Approval Inbox (TopHeader.tsx NavMenuSheet). Every other
// screen is pushed over the tabs with a round back key.
import { Platform, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { createBottomTabNavigator, type BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { createNativeStackNavigator, type NativeStackHeaderProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Briefcase, ClipboardList, Home, LayoutGrid, Wrench } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { fonts } from "@/theme/fonts";
import { useBrand, useTheme } from "@/theme/ThemeContext";
import HomeScreen from "@/screens/dashboard/DashboardScreen";
import MaintenanceScreen, { KeyCustodianScreen, useHasMaintenance } from "@/screens/dashboard/MaintenanceScreen";
import ProfileScreen, { SettingsScreen } from "@/screens/dashboard/ProfileScreen";
import NotificationsScreen from "@/screens/notifications/NotificationsScreen";
import DirectoryScreen from "@/screens/directory/DirectoryScreen";
import CustomerProfileScreen from "@/screens/directory/CustomerProfileScreen";
import BillsScreen from "@/screens/bills/BillsScreen";
import BillViewScreen from "@/screens/bills/BillViewScreen";
import BillFormScreen from "@/screens/bills/BillFormScreen";
import AttendanceScreen from "@/screens/attendance/AttendanceScreen";
import ElectricityScreen from "@/screens/electricity/ElectricityScreen";
import ServiceRequestsScreen from "@/screens/tickets/ServiceRequestsScreen";
import ApprovalInboxScreen from "@/screens/approvals/ApprovalInboxScreen";
import CrmHubScreen from "@/screens/crm/CrmHubScreen";
import CrmRegisterScreen from "@/screens/crm/CrmRegisterScreen";
import UnitMatrixScreen from "@/screens/crm/UnitMatrixScreen";
import ParkingMatrixScreen from "@/screens/crm/ParkingMatrixScreen";
import BookingDetailScreen from "@/screens/crm/BookingDetailScreen";
import CrmBookingNewScreen from "@/screens/crm/CrmBookingNewScreen";
import CrmAgreementScreen from "@/screens/crm/CrmAgreementScreen";
import CrmNocScreen from "@/screens/crm/CrmNocScreen";
import CrmSaleDeedScreen from "@/screens/crm/CrmSaleDeedScreen";
import CrmMutationScreen from "@/screens/crm/CrmMutationScreen";
import CrmConstructionUpdatesScreen from "@/screens/crm/CrmConstructionUpdatesScreen";
import CrmOcCcBoardScreen from "@/screens/crm/CrmOcCcBoardScreen";
import CrmCancellationScreen from "@/screens/crm/CrmCancellationScreen";
import CrmCancellationNewScreen from "@/screens/crm/CrmCancellationNewScreen";
import CrmRefundScreen, { NewRefundScreen } from "@/screens/crm/CrmRefundScreen";
import CrmInvoiceScreen from "@/screens/crm/CrmInvoiceScreen";
import CrmResaleScreen, { NewResaleScreen } from "@/screens/crm/CrmResaleScreen";
import CrmMoneyReceiptScreen from "@/screens/crm/CrmMoneyReceiptScreen";
import CrmBrokerageScreen from "@/screens/crm/CrmBrokerageScreen";
import CrmTransferDeedScreen from "@/screens/crm/CrmTransferDeedScreen";
import CrmOwnershipChangeScreen from "@/screens/crm/CrmOwnershipChangeScreen";
import CrmCreditNoteScreen from "@/screens/crm/CrmCreditNoteScreen";
import CrmUnitChangeScreen from "@/screens/crm/CrmUnitChangeScreen";
import CrmLegalMilestoneScreen from "@/screens/crm/CrmLegalMilestoneScreen";
import CrmLoanTrackingScreen from "@/screens/crm/CrmLoanTrackingScreen";
import CrmBookingAmendmentScreen from "@/screens/crm/CrmBookingAmendmentScreen";
import CrmDemandDetailScreen from "@/screens/crm/CrmDemandDetailScreen";
import Customer360Screen from "@/screens/crm/Customer360Screen";
import TicketScreen from "@/screens/crm/TicketScreen";
import { NewTicketScreen, CustomerFormScreen, ApplicationFormScreen, WelcomeChecklistScreen, PossessionScreen, PaymentScreen, WelcomeCallScreen, BankDetailsScreen, OnAccountAdjustScreen, BookingChargesScreen, ParkingAllotmentScreen, ParkingSaleScreen, OcCcCertificateScreen, AfsQueryPaymentScreen, AfsStartScreen, CustomerImportScreen, CrmAutoProjectSetupScreen, BrokerScreen } from "@/screens/crm/CrmForms";
import { switchParent, registerByKey, useHasCrm } from "@/screens/crm/crmRegisters";
import { GlassScreen, Tap } from "@/screens/crm/ui";
import { material } from "@/theme/colors";
import { ShellMenusProvider, TopHeader, useMenuCount, useShellMenus } from "./TopHeader";

export type TabParamList = {
  Home: undefined;
  Bookings: { register: string };
  CRM: undefined;
  Maintenance: undefined;
};

export type MainStackParamList = {
  Tabs: { screen?: keyof TabParamList } | undefined;
  Notifications: undefined;
  Profile: undefined;
  Settings: undefined;
  Approvals: undefined;
  // Maintenance
  Directory: undefined;
  KeyCustodian: undefined;
  CustomerProfile: { bookingId: number; customerName?: string | null };
  Bills: undefined;
  BillView: { billId: number };
  BillForm: { billId?: number };
  ServiceRequests: undefined;
  Attendance: undefined;
  Electricity: undefined;
  // CRM (screens/crm): any list from crmRegisters.ts, one booking, one customer, one ticket, and the
  // forms that change something (CrmForms.tsx).
  CrmRegister: { register: string };
  CrmUnitMatrix: undefined;
  CrmParkingMatrix: undefined;
  CrmBooking: { bookingId: number; title?: string; focus?: "money" };
  CrmBookingNew: { applicationId?: number } | undefined;
  CrmCustomer: { customerId: number; title?: string };
  CrmTicket: { ticketId: number };
  CrmTicketNew: { bookingId?: number; title?: string } | undefined;
  CrmBankDetails: { bookingId: number; row: Record<string, any> };
  CrmOnAccountAdjust: { deposit: Record<string, any> };
  CrmBookingCharges: { bookingId: number; title?: string };
  CrmRefundNew: undefined;
  CrmCancellationNew: { bookingId?: number } | undefined;
  CrmParkingAllotment: { allotment: Record<string, any> };
  CrmParkingSale: undefined;
  CrmResaleNew: undefined;
  CrmAfsQueryPayment: { id: number; title?: string };
  CrmAfsStart: { kind: "qp" | "registry" };
  CrmCustomerImport: undefined;
  CrmOcCcCert: { cert?: Record<string, any>; status?: string } | undefined;
  CrmCustomerForm: { customerId?: number; lead?: { Id: number; LeadUid?: string; CustomerName?: string; Mobile?: string; AltMobile?: string; Email?: string } } | undefined;
  CrmWelcomeChecklist: { bookingId: number; title?: string };
  CrmPossession: { bookingId: number; title?: string };
  CrmApplicationForm: { applicationId?: number; customer?: { Id: number; Name: string }; pick?: { ProjectId: number; UnitId?: number; PlotId?: number; CompanyId?: number } } | undefined;
  CrmWelcomeCall: { bookingId: number; title?: string };
  CrmPayment: { bookingId: number; milestoneId?: number; title?: string };
  CrmAgreement: { bookingId?: number; agreementId?: number; title?: string } | undefined;
  CrmNoc: { bookingId?: number; title?: string } | undefined;
  CrmSaleDeed: { bookingId?: number; deedId?: number; title?: string } | undefined;
  CrmMutation: { bookingId?: number; title?: string } | undefined;
  CrmConstructionUpdates: { projectId: number; projectName?: string };
  CrmOcCcBoard: undefined;
  CrmCancellation: { cancellationId: number; title?: string };
  CrmRefund: { refundId: number; title?: string };
  CrmInvoice: { invoiceId: number; title?: string };
  CrmResale: { resaleId: number; title?: string };
  CrmMoneyReceipt: { receiptId: number; title?: string };
  CrmBrokerage: { brokerageId?: number; title?: string } | undefined;
  CrmTransferDeed: { deedId: number; title?: string };
  CrmOwnershipChange: { changeId?: number; bookingId?: number; title?: string } | undefined;
  CrmCreditNote: { creditNoteId?: number; title?: string } | undefined;
  CrmUnitChange: { changeId: number; title?: string };
  CrmLegalMilestone: { bookingId: number; title?: string };
  CrmLoanTracking: { bookingId: number; title?: string };
  CrmBookingAmendment: { amendmentId: number; title?: string; amendment?: Record<string, any> };
  CrmDemandDetail: { milestoneId: number; title?: string; demand?: Record<string, any> };
  CrmBroker: { broker: Record<string, any> };
  CrmAutoProjectSetup: undefined;
};

const Stack = createNativeStackNavigator<MainStackParamList>();
const Tab = createBottomTabNavigator<TabParamList>();

const TABS = {
  Home: { label: "Home", icon: Home },
  Bookings: { label: "Bookings", icon: ClipboardList },
  CRM: { label: "CRM", icon: Briefcase },
  Maintenance: { label: "Maintenance", icon: Wrench },
} as const;

/** A floating capsule dock: active tab gets a crisp horizontal LinearGradient stadium pill around its icon (never square). */
function FloatingTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const b = useBrand();
  const menus = useShellMenus();
  // The Menu's badge: approvals waiting + unread notifications (what the Menu opens).
  const menuCount = useMenuCount();
  const dockBg = Platform.OS === "web"
    ? (b.isDark ? "rgba(20,29,60,0.55)" : "rgba(255,255,255,0.62)")
    : (b.isDark ? "rgba(13,20,44,0.94)" : "rgba(255,255,255,0.95)");
  const webGlass = Platform.OS === "web"
    ? ({ backdropFilter: "blur(28px) saturate(190%)", WebkitBackdropFilter: "blur(28px) saturate(190%)" } as Record<string, string>)
    : undefined;
  const item = (key: string, label: string, Icon: typeof Home, focused: boolean, onPress: () => void, badge = 0) => {
    const iconBadge = badge > 0 ? (
      <View style={{
        position: "absolute", top: -5, right: -4, minWidth: 17, height: 17, borderRadius: 9,
        paddingHorizontal: 4, backgroundColor: b.danger, alignItems: "center", justifyContent: "center",
        borderWidth: 2, borderColor: b.isDark ? "#0A1024" : "#FFFFFF",
      }}>
        <Text style={{ color: "#fff", fontSize: 9.5, fontFamily: fonts.heading.semibold }}>{badge > 99 ? "99+" : badge}</Text>
      </View>
    ) : null;
    return (
      <Tap key={key} onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected: focused }} accessibilityLabel={label}
        style={({ pressed }) => ({ flex: 1, alignItems: "center", justifyContent: "center", height: 56, opacity: pressed ? 0.72 : 1 })}>
        {focused ? (
          <View style={{ width: 52, height: 28 }}>
            <LinearGradient
              colors={b.accentGradient}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={{
                width: 52, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center",
                shadowColor: b.accent, shadowOpacity: 0.36, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 4,
              }}
            >
              <Icon size={17} color="#FFFFFF" strokeWidth={2.35} />
            </LinearGradient>
            {iconBadge}
          </View>
        ) : (
          <View style={{ width: 52, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" }}>
            <Icon size={19} color={b.textFaint} strokeWidth={1.9} />
            {iconBadge}
          </View>
        )}
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.82} style={{
          marginTop: 4, fontSize: 10.5, letterSpacing: -0.1,
          fontFamily: focused ? fonts.heading.semibold : fonts.body.medium,
          color: focused ? b.accent : b.textSecondary,
        }}>
          {label}
        </Text>
      </Tap>
    );
  };
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 0, paddingBottom: Math.max(insets.bottom, 10) + 6, paddingHorizontal: 16 }}>
      <View style={[{
        width: "100%", maxWidth: 680, alignSelf: "center",
        flexDirection: "row", alignItems: "center", height: 68, borderRadius: 34, paddingHorizontal: 8,
        backgroundColor: dockBg,
        borderWidth: 1, borderColor: material.panel.borderColor, boxShadow: material.panel.boxShadow,
      }, webGlass as never]}>
        {state.routes.map((route, i) => {
          const focused = menus.active !== "nav" && state.index === i;
          const tab = TABS[route.name as keyof typeof TABS];
          const onPress = () => {
            const e = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
            if (!focused && !e.defaultPrevented) navigation.navigate(route.name as never);
          };
          return item(route.key, tab?.label ?? descriptors[route.key].options.title ?? route.name, tab?.icon ?? Home, focused, onPress);
        })}
        {/* Menu: not a page of its own — it pops up the Quick Menu sheet. */}
        {item("menu", "Menu", LayoutGrid, menus.active === "nav", menus.nav, menuCount)}
      </View>
    </View>
  );
}

function Tabs() {
  const { canAccessPage } = useAuth();
  const hasCrm = useHasCrm();
  const hasMaintenance = useHasMaintenance();
  const { startTab } = useTheme();
  const header = (p: unknown) => <TopHeader {...(p as NativeStackHeaderProps)} />;
  return (
    <Tab.Navigator initialRouteName={startTab} tabBar={(p) => <FloatingTabBar {...p} />} screenLayout={({ children }) => <GlassScreen>{children}</GlassScreen>} screenOptions={{ header }}>
      <Tab.Screen name="Home" component={HomeScreen} options={{ title: "Home", headerShown: false }} />
      {canAccessPage("crm-bookings") ? (
        <Tab.Screen name="Bookings" component={CrmRegisterScreen as never} initialParams={{ register: "bookings" }} options={{ title: "Bookings", headerShown: false }} />
      ) : null}
      {hasCrm ? <Tab.Screen name="CRM" component={CrmHubScreen} options={{ title: "CRM", headerShown: false }} /> : null}
      {hasMaintenance ? <Tab.Screen name="Maintenance" component={MaintenanceScreen} options={{ title: "Maintenance" }} /> : null}
    </Tab.Navigator>
  );
}

export default function MainStack() {
  const b = useBrand();
  return (
    <ShellMenusProvider>
      <Stack.Navigator screenLayout={({ children, route }) => (route.name === "Tabs" ? children : <GlassScreen>{children}</GlassScreen>)} screenOptions={{ header: (props) => <TopHeader {...props} />, contentStyle: { backgroundColor: b.surface } }}>
        <Stack.Screen name="Tabs" component={Tabs} options={{ headerShown: false }} />
        <Stack.Screen name="Notifications" component={NotificationsScreen} options={{ headerShown: false, title: "Notifications" }} />
        <Stack.Screen name="Profile" component={ProfileScreen} options={{ headerShown: false, title: "My profile" }} />
        <Stack.Screen name="Settings" component={SettingsScreen} options={{ headerShown: false, title: "Settings" }} />
        <Stack.Screen name="Approvals" component={ApprovalInboxScreen} options={{ headerShown: false, title: "Approval Inbox" }} />
        <Stack.Screen name="Directory" component={DirectoryScreen} options={{ title: "Customer Directory" }} />
        <Stack.Screen name="KeyCustodian" component={KeyCustodianScreen} options={{ title: "Key Custodian" }} />
        <Stack.Screen name="CustomerProfile" component={CustomerProfileScreen} options={{ title: "Customer Profile" }} />
        <Stack.Screen name="Bills" component={BillsScreen} options={{ title: "Maintenance Bills" }} />
        <Stack.Screen name="BillView" component={BillViewScreen} options={{ title: "Bill" }} />
        <Stack.Screen name="BillForm" component={BillFormScreen} options={({ route }) => ({ title: route.params?.billId ? "Edit Bill" : "Create Bill" })} />
        <Stack.Screen name="ServiceRequests" component={ServiceRequestsScreen} options={{ title: "Service Requests" }} />
        <Stack.Screen name="Attendance" component={AttendanceScreen} options={{ title: "Security Attendance" }} />
        <Stack.Screen name="Electricity" component={ElectricityScreen} options={{ title: "Electricity Maintenance" }} />
        <Stack.Screen name="CrmRegister" component={CrmRegisterScreen} options={({ route }) => ({ headerShown: !registerByKey(route.params.register)?.ledger, title: (switchParent(route.params.register) ?? registerByKey(route.params.register))?.label ?? "CRM" })} />
        <Stack.Screen name="CrmUnitMatrix" component={UnitMatrixScreen} options={{ title: "Unit Matrix" }} />
        <Stack.Screen name="CrmParkingMatrix" component={ParkingMatrixScreen} options={{ title: "Parking Matrix" }} />
        <Stack.Screen name="CrmBooking" component={BookingDetailScreen} options={({ route }) => ({ headerShown: false, title: route.params.title || "Booking" })} />
        <Stack.Screen name="CrmBookingNew" component={CrmBookingNewScreen} options={{ title: "New Booking" }} />
        <Stack.Screen name="CrmCustomer" component={Customer360Screen} options={{ headerShown: false, title: "Customer 360" }} />
        <Stack.Screen name="CrmTicket" component={TicketScreen} options={{ title: "Service Ticket" }} />
        <Stack.Screen name="CrmTicketNew" component={NewTicketScreen} options={{ title: "Raise Service Ticket" }} />
        <Stack.Screen name="CrmApplicationForm" component={ApplicationFormScreen} options={({ route }) => ({ title: route.params?.applicationId ? "Edit Application" : "New Application" })} />
        <Stack.Screen name="CrmPossession" component={PossessionScreen} options={{ title: "Possession & Handover" }} />
        <Stack.Screen name="CrmWelcomeChecklist" component={WelcomeChecklistScreen} options={{ title: "Welcome Checklist" }} />
        <Stack.Screen name="CrmBankDetails" component={BankDetailsScreen} options={{ title: "Bank and KYC" }} />
        <Stack.Screen name="CrmParkingAllotment" component={ParkingAllotmentScreen} options={{ title: "Parking allotment" }} />
        <Stack.Screen name="CrmOcCcCert" component={OcCcCertificateScreen}
          options={({ route }) => ({ title: route.params?.cert ? (route.params.cert.CertType === "CC" ? "Completion Certificate" : route.params.cert.CertType === "OC" ? "Occupancy Certificate" : "Certificate") : "File Application" })} />
        <Stack.Screen name="CrmCustomerImport" component={CustomerImportScreen} options={{ title: "Import customers" }} />
        <Stack.Screen name="CrmAfsQueryPayment" component={AfsQueryPaymentScreen} options={({ route }) => ({ title: route.params.title || "AFS Query Payment" })} />
        <Stack.Screen name="CrmAfsStart" component={AfsStartScreen} options={({ route }) => ({ title: route.params.kind === "qp" ? "Start Registration Fee Tracker" : "Start AFS Registry" })} />
        <Stack.Screen name="CrmResaleNew" component={NewResaleScreen} options={{ title: "New resale or buy-back" }} />
        <Stack.Screen name="CrmParkingSale" component={ParkingSaleScreen} options={{ title: "New standalone parking sale" }} />
        <Stack.Screen name="CrmRefundNew" component={NewRefundScreen} options={{ title: "New Refund" }} />
        <Stack.Screen name="CrmCancellationNew" component={CrmCancellationNewScreen} options={{ title: "Request Cancellation" }} />
        <Stack.Screen name="CrmBookingCharges" component={BookingChargesScreen} options={{ title: "Parking & Extra Charges" }} />
        <Stack.Screen name="CrmOnAccountAdjust" component={OnAccountAdjustScreen}
          options={({ route }) => ({ title: `Adjust ${route.params.deposit.ReceiptNo || `deposit #${route.params.deposit.Id}`}` })} />
        <Stack.Screen name="CrmCustomerForm" component={CustomerFormScreen} options={({ route }) => ({ title: route.params?.customerId ? "Edit Customer" : "New Customer" })} />
        <Stack.Screen name="CrmWelcomeCall" component={WelcomeCallScreen} options={{ title: "Log Welcome Call" }} />
        <Stack.Screen name="CrmPayment" component={PaymentScreen} options={({ route }) => ({ headerShown: false, title: route.params.milestoneId ? "Submit Payment" : "On-account Deposit" })} />
        <Stack.Screen name="CrmAgreement" component={CrmAgreementScreen} options={({ route }) => ({ title: route.params?.title || "Agreement" })} />
        <Stack.Screen name="CrmNoc" component={CrmNocScreen} options={({ route }) => ({ title: route.params?.title || "NOC" })} />
        <Stack.Screen name="CrmSaleDeed" component={CrmSaleDeedScreen} options={({ route }) => ({ title: route.params?.title || "Sale Deed" })} />
        <Stack.Screen name="CrmMutation" component={CrmMutationScreen} options={({ route }) => ({ title: route.params?.title || "Mutation" })} />
        <Stack.Screen name="CrmConstructionUpdates" component={CrmConstructionUpdatesScreen} options={({ route }) => ({ title: route.params.projectName || "Construction Updates" })} />
        <Stack.Screen name="CrmOcCcBoard" component={CrmOcCcBoardScreen} options={{ title: "OC / CC Board" }} />
        <Stack.Screen name="CrmCancellation" component={CrmCancellationScreen} options={({ route }) => ({ title: route.params.title || "Cancellation" })} />
        <Stack.Screen name="CrmRefund" component={CrmRefundScreen} options={({ route }) => ({ title: route.params.title || "Refund" })} />
        <Stack.Screen name="CrmInvoice" component={CrmInvoiceScreen} options={({ route }) => ({ title: route.params.title || "Invoice" })} />
        <Stack.Screen name="CrmResale" component={CrmResaleScreen} options={({ route }) => ({ title: route.params.title || "Resale" })} />
        <Stack.Screen name="CrmMoneyReceipt" component={CrmMoneyReceiptScreen} options={({ route }) => ({ title: route.params.title || "Money Receipt" })} />
        <Stack.Screen name="CrmBrokerage" component={CrmBrokerageScreen} options={({ route }) => ({ title: route.params?.title || (route.params?.brokerageId ? "Brokerage" : "Add Broker") })} />
        <Stack.Screen name="CrmTransferDeed" component={CrmTransferDeedScreen} options={({ route }) => ({ title: route.params.title || "Transfer Deed" })} />
        <Stack.Screen name="CrmOwnershipChange" component={CrmOwnershipChangeScreen} options={({ route }) => ({ title: route.params?.title || (route.params?.changeId ? "Ownership Change" : "Record a New Owner") })} />
        <Stack.Screen name="CrmCreditNote" component={CrmCreditNoteScreen} options={({ route }) => ({ title: route.params?.title || "Credit Note" })} />
        <Stack.Screen name="CrmUnitChange" component={CrmUnitChangeScreen} options={({ route }) => ({ title: route.params.title || "Unit Change" })} />
        <Stack.Screen name="CrmLegalMilestone" component={CrmLegalMilestoneScreen} options={({ route }) => ({ title: route.params.title || "Legal Milestones" })} />
        <Stack.Screen name="CrmLoanTracking" component={CrmLoanTrackingScreen} options={({ route }) => ({ title: route.params.title || "Home Loan Tracking" })} />
        <Stack.Screen name="CrmBookingAmendment" component={CrmBookingAmendmentScreen} options={({ route }) => ({ title: route.params.title || "Booking Amendment" })} />
        <Stack.Screen name="CrmDemandDetail" component={CrmDemandDetailScreen} options={({ route }) => ({ headerShown: false, title: route.params.title || "Milestone Demand" })} />
        <Stack.Screen name="CrmBroker" component={BrokerScreen} options={({ route }) => ({ title: route.params.broker.LHeadName || "Broker" })} />
        <Stack.Screen name="CrmAutoProjectSetup" component={CrmAutoProjectSetupScreen} options={{ title: "Auto Project Setup" }} />
      </Stack.Navigator>
    </ShellMenusProvider>
  );
}
