// Civilier CRM's layout, as Civilier Home's (mobile/maintenance CustomerStack.tsx): a floating, rounded tab bar —
// Home, Bookings, CRM (every other CRM list), Maintenance, each shown only to staff with a right on it — and Menu,
// which pops up the Approval Inbox (TopHeader.tsx NavMenuSheet). Every other
// screen is pushed over the tabs with a round back key.
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Animated, PanResponder, Platform, Text, View, type ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { createBottomTabNavigator, type BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { createNativeStackNavigator, type NativeStackHeaderProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Briefcase, ClipboardList, Home, LayoutGrid, Wrench } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { useKeyboardVisible } from "@/components/KeyboardAvoid";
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
import CrmInvoiceScreen, { InvoiceBillingScreen } from "@/screens/crm/CrmInvoiceScreen";
import CrmResaleScreen, { NewResaleScreen } from "@/screens/crm/CrmResaleScreen";
import CrmMoneyReceiptScreen from "@/screens/crm/CrmMoneyReceiptScreen";
import CrmBrokerageScreen from "@/screens/crm/CrmBrokerageScreen";
import CrmTransferDeedScreen, { OpenTransferDeedScreen } from "@/screens/crm/CrmTransferDeedScreen";
import CrmOwnershipChangeScreen from "@/screens/crm/CrmOwnershipChangeScreen";
import CrmCreditNoteScreen from "@/screens/crm/CrmCreditNoteScreen";
import CrmUnitChangeScreen from "@/screens/crm/CrmUnitChangeScreen";
import CrmLegalMilestoneScreen from "@/screens/crm/CrmLegalMilestoneScreen";
import CrmLoanTrackingScreen from "@/screens/crm/CrmLoanTrackingScreen";
import CrmBookingAmendmentScreen from "@/screens/crm/CrmBookingAmendmentScreen";
import CrmDemandDetailScreen from "@/screens/crm/CrmDemandDetailScreen";
import Customer360Screen from "@/screens/crm/Customer360Screen";
import TicketScreen from "@/screens/crm/TicketScreen";
import { NewTicketScreen, CustomerFormScreen, ApplicationFormScreen, WelcomeChecklistScreen, PossessionScreen, PaymentScreen, WelcomeCallScreen, BankDetailsScreen, OnAccountAdjustScreen, BookingChargesScreen, ParkingAllotmentScreen, OcCcCertificateScreen, AfsQueryPaymentScreen, AfsStartScreen, CustomerImportScreen, GstSimulatorScreen, ReminderSendScreen, ParkingRateScreen, ParkingSlotScreen, TierCalculatorScreen, CrmAutoProjectSetupScreen, BrokerScreen, BlockScreen, UnitScreen, PlotScreen, PaymentPlanScreen } from "@/screens/crm/CrmForms";
import { ParkingSaleScreen } from "@/screens/crm/ParkingSaleScreen";
import { switchParent, registerByKey, useHasCrm } from "@/screens/crm/crmRegisters";
import { GlassScreen, webGlassStyle } from "@/screens/crm/ui";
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
  CrmParkingSale: { applicationId?: number; step?: number } | undefined;
  CrmResaleNew: undefined;
  CrmAfsQueryPayment: { id: number; title?: string };
  CrmAfsStart: { kind: "qp" | "registry" };
  CrmCustomerImport: undefined;
  CrmGstSimulator: undefined;
  CrmTierCalculator: undefined;
  CrmParkingRate: { rate: Record<string, any> };
  CrmParkingSlot: { slot: Record<string, any> };
  CrmReminderSend: { bookingId: number; ruleId?: number };
  CrmOcCcCert: { cert?: Record<string, any>; status?: string; projectId?: number; blockId?: number; issue?: boolean } | undefined;
  CrmCustomerForm: { customerId?: number; lead?: { Id: number; LeadUid?: string; CustomerName?: string; Mobile?: string; AltMobile?: string; Email?: string } } | undefined;
  CrmWelcomeChecklist: { bookingId: number; title?: string };
  CrmPossession: { bookingId: number; title?: string };
  CrmApplicationForm: { applicationId?: number; step?: number; customer?: { Id: number; Name: string }; pick?: { ProjectId: number; UnitId?: number; PlotId?: number; CompanyId?: number } } | undefined;
  CrmWelcomeCall: { bookingId: number; title?: string };
  CrmPayment: { bookingId: number; milestoneId?: number; title?: string };
  CrmAgreement: { bookingId?: number; agreementId?: number; title?: string } | undefined;
  CrmNoc: { bookingId?: number; title?: string } | undefined;
  CrmSaleDeed: { bookingId?: number; deedId?: number; title?: string } | undefined;
  CrmMutation: { bookingId?: number; title?: string } | undefined;
  CrmConstructionUpdates: { projectId: number; projectName?: string };
  CrmOcCcBoard: { projectId: number; title?: string };
  CrmCancellation: { cancellationId: number; title?: string };
  CrmRefund: { refundId: number; title?: string };
  CrmInvoice: { invoiceId: number; title?: string };
  /** The web Invoices page's booking record: billing & invoices for one booking. */
  CrmInvoiceBilling: { bookingId: number; title?: string };
  CrmResale: { resaleId: number; title?: string };
  CrmMoneyReceipt: { receiptId: number; title?: string };
  CrmBrokerage: { brokerageId?: number; title?: string } | undefined;
  CrmTransferDeed: { deedId: number; title?: string };
  CrmTransferDeedOpen: undefined;
  CrmOwnershipChange: { changeId?: number; bookingId?: number; title?: string } | undefined;
  CrmCreditNote: { creditNoteId?: number; title?: string } | undefined;
  CrmUnitChange: { changeId: number; title?: string };
  CrmLegalMilestone: { bookingId: number; title?: string };
  CrmLoanTracking: { bookingId: number; title?: string };
  CrmBookingAmendment: { amendmentId: number; title?: string; amendment?: Record<string, any> };
  CrmDemandDetail: { milestoneId: number; title?: string; demand?: Record<string, any> };
  CrmBroker: { broker: Record<string, any> };
  CrmBlock: { block: Record<string, any> };
  CrmUnit: { unit: Record<string, any> };
  CrmPlot: { plot: Record<string, any> };
  CrmPaymentPlan: { plan: Record<string, any> };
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

/** Floating Meta / Instagram-style glass capsule dock with smooth spring-gliding active pill and touch/mouse sliding across tabs & Menu. */
function FloatingTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const b = useBrand();
  const menus = useShellMenus();
  const kbOpen = useKeyboardVisible();
  const menuCount = useMenuCount();

  const slotCount = state.routes.length + 1;
  const activeSlot = menus.active === "nav" ? state.routes.length : state.index;

  const trackRef = useRef<ComponentRef<typeof View>>(null);
  const trackLeft = useRef(0);
  const [trackW, setTrackW] = useState(0);
  const slotW = trackW > 0 ? trackW / slotCount : 0;

  const capsuleIdx = useRef(new Animated.Value(activeSlot)).current;
  const capsuleVal = useRef(activeSlot);
  const dragScale = useRef(new Animated.Value(1)).current;
  const draggingRef = useRef(false);
  const pressSlotRef = useRef(activeSlot);
  const [hoverSlot, setHoverSlot] = useState<number | null>(null);

  useEffect(() => {
    const id = capsuleIdx.addListener(({ value }) => {
      capsuleVal.current = value;
    });
    return () => capsuleIdx.removeListener(id);
  }, [capsuleIdx]);

  useEffect(() => {
    if (draggingRef.current) return;
    Animated.spring(capsuleIdx, {
      toValue: activeSlot,
      tension: 290,
      friction: 26,
      useNativeDriver: true,
    }).start();
  }, [activeSlot, capsuleIdx]);

  const latest = useRef({ state, navigation, menus, slotCount, slotW, activeSlot });
  latest.current = { state, navigation, menus, slotCount, slotW, activeSlot };

  const clampSlot = (v: number, count: number) => Math.max(0, Math.min(count - 1, v));
  const slotFromRelX = (relX: number, w: number, count: number) =>
    w > 0 ? clampSlot(Math.floor(relX / w), count) : 0;

  const activateSlot = (targetSlot: number) => {
    const cur = latest.current;
    if (targetSlot === cur.state.routes.length) {
      cur.menus.nav();
      return;
    }
    if (cur.menus.active === "nav") cur.menus.nav();
    const targetRoute = cur.state.routes[targetSlot];
    if (!targetRoute) return;
    const e = cur.navigation.emit({ type: "tabPress", target: targetRoute.key, canPreventDefault: true });
    if (cur.state.index !== targetSlot && !e.defaultPrevented) {
      cur.navigation.navigate(targetRoute.name as never);
    }
  };
  const activateRef = useRef(activateSlot);
  activateRef.current = activateSlot;

  const measureTrack = () => {
    const node = trackRef.current as (ComponentRef<typeof View> & { getBoundingClientRect?: () => { left: number } }) | null;
    if (Platform.OS === "web" && node?.getBoundingClientRect) {
      trackLeft.current = node.getBoundingClientRect().left;
      return;
    }
    trackRef.current?.measureInWindow((x: number) => {
      if (Number.isFinite(x)) trackLeft.current = x;
    });
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (evt) => {
        measureTrack();
        const cur = latest.current;
        const pageX = evt.nativeEvent.pageX;
        const locX = evt.nativeEvent.locationX;
        const relX = Number.isFinite(pageX) && trackLeft.current > 0 ? pageX - trackLeft.current : locX;
        const slot = slotFromRelX(relX, cur.slotW, cur.slotCount);
        pressSlotRef.current = slot;
        draggingRef.current = false;
        setHoverSlot(slot);
        Animated.spring(dragScale, { toValue: 1.045, tension: 340, friction: 22, useNativeDriver: true }).start();
      },
      onPanResponderMove: (_evt, g) => {
        const cur = latest.current;
        if (cur.slotW <= 0) return;
        if (!draggingRef.current && Math.abs(g.dx) > 5) {
          draggingRef.current = true;
        }
        if (!draggingRef.current) return;
        const relX = g.moveX - trackLeft.current;
        const frac = Math.max(0, Math.min(cur.slotCount - 1, (relX - cur.slotW / 2) / cur.slotW));
        capsuleIdx.setValue(frac);
        setHoverSlot(clampSlot(Math.round(frac), cur.slotCount));
      },
      onPanResponderRelease: (_evt, g) => {
        const cur = latest.current;
        const wasDragging = draggingRef.current;
        draggingRef.current = false;
        setHoverSlot(null);
        Animated.spring(dragScale, { toValue: 1, tension: 320, friction: 24, useNativeDriver: true }).start();

        const targetSlot = wasDragging && cur.slotW > 0
          ? clampSlot(Math.round(capsuleVal.current), cur.slotCount)
          : Math.abs(g.dy) > 48
            ? cur.activeSlot
            : pressSlotRef.current;

        Animated.spring(capsuleIdx, {
          toValue: targetSlot,
          tension: 290,
          friction: 26,
          useNativeDriver: true,
        }).start();

        if (!wasDragging && Math.abs(g.dy) > 48) return;
        activateRef.current(targetSlot);
      },
      onPanResponderTerminate: () => {
        const cur = latest.current;
        draggingRef.current = false;
        setHoverSlot(null);
        Animated.spring(dragScale, { toValue: 1, tension: 320, friction: 24, useNativeDriver: true }).start();
        Animated.spring(capsuleIdx, {
          toValue: cur.activeSlot,
          tension: 290,
          friction: 26,
          useNativeDriver: true,
        }).start();
      },
    }),
  ).current;

  const dockBg = b.glass
    ? (Platform.OS === "web"
        ? (b.isDark ? "rgba(22,24,32,0.56)" : "rgba(255,255,255,0.60)")
        : (b.isDark ? "rgba(26,28,34,0.88)" : "rgba(255,255,255,0.92)"))
    : (Platform.OS === "web"
        ? (b.isDark ? "rgba(28,28,30,0.92)" : "rgba(255,255,255,0.92)")
        : (b.isDark ? "#1C1C1E" : "#FFFFFF"));
  const webGlass = b.glass && Platform.OS === "web"
    ? ({
        ...webGlassStyle(36, 220),
        backgroundImage: b.isDark
          ? "linear-gradient(180deg, rgba(255,255,255,0.14) 0%, rgba(255,255,255,0.03) 55%, rgba(255,255,255,0.07) 100%)"
          : "linear-gradient(180deg, rgba(255,255,255,0.90) 0%, rgba(255,255,255,0.56) 60%, rgba(255,255,255,0.78) 100%)",
        boxShadow: b.isDark
          ? "0px 18px 46px rgba(0,0,0,0.55), inset 0px 1.5px 0px rgba(255,255,255,0.28), inset 0px -1px 0px rgba(255,255,255,0.07)"
          : "0px 14px 36px rgba(15,23,42,0.14), inset 0px 1.5px 0px rgba(255,255,255,0.98), inset 0px -1px 0px rgba(15,23,42,0.05)",
      } as unknown as ViewStyle)
    : webGlassStyle(26);
  const webTrackStyle = Platform.OS === "web"
    ? ({ cursor: "pointer", userSelect: "none", outlineStyle: "none", touchAction: "pan-y" } as unknown as ViewStyle)
    : undefined;

  const maxIdx = Math.max(1, slotCount - 1);
  const pillTranslateX = slotW > 0
    ? capsuleIdx.interpolate({
        inputRange: [0, maxIdx],
        outputRange: [0, Math.max(0, (slotCount - 1) * slotW)],
      })
    : 0;
  const pillBg = b.glass
    ? (b.isGradient ? `${b.accent}24` : (b.isDark ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.90)"))
    : (b.isDark ? "rgba(255,255,255,0.12)" : b.accentSoft);
  const pillRim = b.isGradient
    ? b.accentBorder
    : b.glass
      ? (b.isDark ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,1)")
      : (b.isDark ? "rgba(255,255,255,0.12)" : b.accentBorder);
  const pillGlassFx: ViewStyle | undefined = Platform.OS === "web"
    ? ({
        backgroundImage: b.isGradient
          ? `linear-gradient(135deg, ${b.accent}38 0%, ${b.accentSecondary}2C 100%)`
          : b.glass
            ? (b.isDark
                ? "linear-gradient(180deg, rgba(255,255,255,0.22) 0%, rgba(255,255,255,0.06) 100%)"
                : "linear-gradient(180deg, rgba(255,255,255,0.98) 0%, rgba(255,255,255,0.80) 100%)")
            : undefined,
        ...(b.glass ? {
          boxShadow: b.isDark
            ? "0px 4px 14px rgba(0,0,0,0.28), inset 0px 1.5px 0px rgba(255,255,255,0.34)"
            : "0px 4px 14px rgba(15,23,42,0.10), inset 0px 1.5px 0px rgba(255,255,255,1)",
        } : {}),
      } as unknown as ViewStyle)
    : undefined;
  const hoverBg = b.isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.045)";

  const webMouseProps = Platform.OS === "web"
    ? ({
        onMouseMove: (e: { clientX?: number; nativeEvent?: { clientX?: number; pageX?: number }; currentTarget?: { getBoundingClientRect?: () => { left: number } } }) => {
          if (draggingRef.current || slotW <= 0) return;
          const rect = e.currentTarget?.getBoundingClientRect?.();
          const cx = e.clientX ?? e.nativeEvent?.clientX ?? e.nativeEvent?.pageX;
          if (rect && typeof cx === "number") {
            trackLeft.current = rect.left;
            setHoverSlot(slotFromRelX(cx - rect.left, slotW, slotCount));
          }
        },
        onMouseLeave: () => {
          if (!draggingRef.current) setHoverSlot(null);
        },
      } as Record<string, unknown>)
    : {};

  const slots = [
    ...state.routes.map((route, i) => {
      const tab = TABS[route.name as keyof typeof TABS];
      return {
        key: route.key,
        label: tab?.label ?? descriptors[route.key].options.title ?? route.name,
        Icon: tab?.icon ?? Home,
        badge: 0,
        index: i,
      };
    }),
    {
      key: "menu",
      label: "Menu",
      Icon: LayoutGrid,
      badge: menuCount,
      index: state.routes.length,
    },
  ];

  const visualActive = draggingRef.current && hoverSlot !== null ? hoverSlot : activeSlot;
  if (Platform.OS !== "web" && kbOpen) return null;

  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 0, paddingBottom: Math.max(insets.bottom, 10) + 6, paddingHorizontal: 16 }}>
      <View style={[{
        width: "100%", maxWidth: 680, alignSelf: "center",
        height: 66, borderRadius: 33, padding: 5,
        backgroundColor: dockBg,
        borderWidth: 1, borderColor: material.panel.borderColor, boxShadow: material.panel.boxShadow,
      }, webGlass]}>
        <View
          ref={trackRef}
          accessibilityRole="tablist"
          onLayout={(e) => {
            setTrackW(e.nativeEvent.layout.width);
            measureTrack();
          }}
          {...panResponder.panHandlers}
          {...webMouseProps}
          style={[{ flex: 1, flexDirection: "row", alignItems: "center", position: "relative" }, webTrackStyle]}
        >
          {/* Subtle rounded hover ghost on desktop/web */}
          {slotW > 0 && hoverSlot !== null && hoverSlot !== activeSlot && !draggingRef.current ? (
            <View
              pointerEvents="none"
              style={{
                position: "absolute", left: hoverSlot * slotW, top: 0, width: slotW, height: 56, borderRadius: 28,
                backgroundColor: hoverBg,
              }}
            />
          ) : null}

          {/* Sliding concentric capsule pill */}
          {slotW > 0 ? (
            <Animated.View
              pointerEvents="none"
              style={[{
                position: "absolute", left: 0, top: 0, width: slotW, height: 56, borderRadius: 28, overflow: "hidden",
                backgroundColor: pillBg,
                borderWidth: 1,
                borderColor: pillRim,
                transform: [{ translateX: pillTranslateX }, { scale: dragScale }],
              }, pillGlassFx]}
            >
              {Platform.OS !== "web" && b.isGradient ? (
                <LinearGradient
                  colors={[`${b.accent}42`, `${b.accentSecondary}36`]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={{ flex: 1 }}
                />
              ) : null}
            </Animated.View>
          ) : null}

          {slots.map(({ key, label, Icon, badge, index }) => {
            const focused = visualActive === index;
            const iconColor = focused ? b.accent : b.textSecondary;
            const textColor = focused ? b.accent : b.textSecondary;
            return (
              <View
                key={key}
                pointerEvents="none"
                accessibilityRole="tab"
                accessibilityState={{ selected: activeSlot === index }}
                accessibilityLabel={label}
                style={{ flex: 1, height: 56, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 }}
              >
                <View style={{ position: "relative", alignItems: "center", justifyContent: "center" }}>
                  <Icon size={20} color={iconColor} strokeWidth={focused ? 2.25 : 1.85} />
                  {badge > 0 ? (
                    <View style={{
                      position: "absolute", top: -5, right: -10, minWidth: 17, height: 17, borderRadius: 9,
                      paddingHorizontal: 4, backgroundColor: "#FF3B30", alignItems: "center", justifyContent: "center",
                      borderWidth: 2, borderColor: b.isDark ? "#1C1C1E" : "#FFFFFF",
                    }}>
                      <Text style={{ color: "#fff", fontSize: 9.5, fontFamily: fonts.heading.semibold }}>{badge > 99 ? "99+" : badge}</Text>
                    </View>
                  ) : null}
                </View>
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.82}
                  style={{
                    marginTop: 3, fontSize: 10.5, letterSpacing: -0.1,
                    fontFamily: focused ? fonts.heading.semibold : fonts.body.medium,
                    color: textColor,
                  }}
                >
                  {label}
                </Text>
              </View>
            );
          })}
        </View>
      </View>
    </View>
  );
}

function Tabs() {
  const { canAccessPage } = useAuth();
  const hasCrm = useHasCrm();
  const hasMaintenance = useHasMaintenance();
  const { startTab } = useTheme();
  const resolvedStartTab =
    (startTab === "Bookings" && !canAccessPage("crm-bookings")) ||
    (startTab === "CRM" && !hasCrm) ||
    (startTab === "Maintenance" && !hasMaintenance)
      ? "Home"
      : startTab;
  const header = (p: unknown) => <TopHeader {...(p as NativeStackHeaderProps)} />;
  return (
    <Tab.Navigator initialRouteName={resolvedStartTab} tabBar={(p) => <FloatingTabBar {...p} />} screenLayout={({ children }) => <GlassScreen>{children}</GlassScreen>} screenOptions={{ header }}>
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
        <Stack.Screen name="Settings" component={SettingsScreen} options={{ headerShown: false, title: "Settings", gestureEnabled: false }} />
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
        <Stack.Screen name="CrmRegister" component={CrmRegisterScreen} options={{ headerShown: false }} />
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
        <Stack.Screen name="CrmGstSimulator" component={GstSimulatorScreen} options={{ title: "GST Rule Simulator" }} />
        <Stack.Screen name="CrmTierCalculator" component={TierCalculatorScreen} options={{ title: "Commission Calculator" }} />
        <Stack.Screen name="CrmParkingRate" component={ParkingRateScreen} options={{ title: "Parking Rate" }} />
        <Stack.Screen name="CrmParkingSlot" component={ParkingSlotScreen} options={{ title: "Parking Slot" }} />
        <Stack.Screen name="CrmReminderSend" component={ReminderSendScreen} options={{ title: "Send a reminder" }} />
        <Stack.Screen name="CrmAfsQueryPayment" component={AfsQueryPaymentScreen} options={({ route }) => ({ title: route.params.title || "AFS Query Payment" })} />
        <Stack.Screen name="CrmAfsStart" component={AfsStartScreen} options={({ route }) => ({ title: route.params.kind === "qp" ? "Start Registration Fee Tracker" : "Start AFS Registry" })} />
        <Stack.Screen name="CrmResaleNew" component={NewResaleScreen} options={{ title: "New resale or buy-back" }} />
        <Stack.Screen name="CrmParkingSale" component={ParkingSaleScreen} options={({ route }) => ({ title: route.params?.applicationId ? "Edit Parking Application" : "Parking Booking & Sale" })} />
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
        <Stack.Screen name="CrmOcCcBoard" component={CrmOcCcBoardScreen} options={({ route }) => ({ title: route.params.title || "Project" })} />
        <Stack.Screen name="CrmCancellation" component={CrmCancellationScreen} options={({ route }) => ({ title: route.params.title || "Cancellation" })} />
        <Stack.Screen name="CrmRefund" component={CrmRefundScreen} options={({ route }) => ({ title: route.params.title || "Refund" })} />
        <Stack.Screen name="CrmInvoice" component={CrmInvoiceScreen} options={({ route }) => ({ title: route.params.title || "Invoice" })} />
        <Stack.Screen name="CrmInvoiceBilling" component={InvoiceBillingScreen} options={({ route }) => ({ title: route.params.title || "Billing & invoices" })} />
        <Stack.Screen name="CrmResale" component={CrmResaleScreen} options={({ route }) => ({ title: route.params.title || "Resale" })} />
        <Stack.Screen name="CrmMoneyReceipt" component={CrmMoneyReceiptScreen} options={({ route }) => ({ title: route.params.title || "Money Receipt" })} />
        <Stack.Screen name="CrmBrokerage" component={CrmBrokerageScreen} options={({ route }) => ({ title: route.params?.title || (route.params?.brokerageId ? "Brokerage" : "Add Broker") })} />
        <Stack.Screen name="CrmTransferDeed" component={CrmTransferDeedScreen} options={({ route }) => ({ title: route.params.title || "Transfer Deed" })} />
        <Stack.Screen name="CrmTransferDeedOpen" component={OpenTransferDeedScreen} options={{ title: "Open Transfer Deed" }} />
        <Stack.Screen name="CrmOwnershipChange" component={CrmOwnershipChangeScreen} options={({ route }) => ({ title: route.params?.title || (route.params?.changeId ? "Ownership Change" : "Record a New Owner") })} />
        <Stack.Screen name="CrmCreditNote" component={CrmCreditNoteScreen} options={({ route }) => ({ title: route.params?.title || "Credit Note" })} />
        <Stack.Screen name="CrmUnitChange" component={CrmUnitChangeScreen} options={({ route }) => ({ title: route.params.title || "Unit Change" })} />
        <Stack.Screen name="CrmLegalMilestone" component={CrmLegalMilestoneScreen} options={({ route }) => ({ title: route.params.title || "Legal Milestones" })} />
        <Stack.Screen name="CrmLoanTracking" component={CrmLoanTrackingScreen} options={({ route }) => ({ title: route.params.title || "Home Loan Tracking" })} />
        <Stack.Screen name="CrmBookingAmendment" component={CrmBookingAmendmentScreen} options={({ route }) => ({ title: route.params.title || "Booking Amendment" })} />
        <Stack.Screen name="CrmDemandDetail" component={CrmDemandDetailScreen} options={({ route }) => ({ headerShown: false, title: route.params.title || "Milestone Demand" })} />
        <Stack.Screen name="CrmPaymentPlan" component={PaymentPlanScreen} options={({ route }) => ({ title: route.params.plan.PlanName || "Payment Plan" })} />
        <Stack.Screen name="CrmPlot" component={PlotScreen} options={({ route }) => ({ title: route.params.plot.PlotName || route.params.plot.PlotNo || "Plot" })} />
        <Stack.Screen name="CrmUnit" component={UnitScreen} options={({ route }) => ({ title: route.params.unit.UnitName || "Unit" })} />
        <Stack.Screen name="CrmBlock" component={BlockScreen} options={({ route }) => ({ title: route.params.block.BlockName || "Block" })} />
        <Stack.Screen name="CrmBroker" component={BrokerScreen} options={({ route }) => ({ title: route.params.broker.LHeadName || "Broker" })} />
        <Stack.Screen name="CrmAutoProjectSetup" component={CrmAutoProjectSetupScreen} options={{ title: "Auto Project Setup" }} />
      </Stack.Navigator>
    </ShellMenusProvider>
  );
}
