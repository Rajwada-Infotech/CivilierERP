// Customer navigation shell: Liquid Glass capsule dock with ultra-smooth touch-slide tracking +
// slide-up drag selection across the All Sections drawer + unified TopHeader.
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Animated, PanResponder, Platform, Text, View, type ViewStyle } from "react-native";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import { createBottomTabNavigator, type BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { createNativeStackNavigator, type NativeStackHeaderProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Compass, Home, LayoutGrid, LifeBuoy, Wallet, type LucideIcon } from "lucide-react-native";
import { CustomerProvider } from "@/customer/CustomerContext";
import { useKeyboardVisible } from "@/components/KeyboardAvoid";
import { useBrand } from "@/theme/ThemeContext";
import { material } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { GlassSheen } from "@/customer/ui";
import CustomerHomeScreen from "@/screens/customer/HomeScreen";
import CustomerPaymentsScreen from "@/screens/customer/PaymentsScreen";
import CustomerBillsScreen from "@/screens/customer/BillsScreen";
import CustomerRequestsScreen from "@/screens/customer/RequestsScreen";
import CustomerBookingScreen from "@/screens/customer/BookingScreen";
import CustomerConstructionScreen from "@/screens/customer/ConstructionScreen";
import CustomerDocumentsScreen from "@/screens/customer/DocumentsScreen";
import CustomerTransferDeedScreen from "@/screens/customer/TransferDeedScreen";
import CustomerActivityScreen from "@/screens/customer/ActivityScreen";
import CustomerBillScreen from "@/screens/customer/BillScreen";
import CustomerSettingsScreen from "@/screens/customer/SettingsScreen";
import CustomerProfileScreen from "@/screens/customer/ProfileScreen";
import { AccountMenuProvider, TopHeader, useAccountMenu } from "./TopHeader";
import { registerCustomerTabs } from "./navigationRef";

export type CustomerTabParamList = {
  CustomerHome: undefined;
  CustomerConstruction: undefined;
  CustomerPayments: undefined;
  CustomerRequests: undefined;
};

export type CustomerStackParamList = CustomerTabParamList & {
  CustomerTabs: { screen?: keyof CustomerTabParamList } | undefined;
  CustomerBills: undefined;
  CustomerBooking: undefined;
  CustomerDocuments: undefined;
  CustomerTransferDeed: undefined;
  CustomerActivity: { tab?: "approvals" | "history" } | undefined;
  CustomerBill: { billId: number };
  CustomerSettings: undefined;
  CustomerProfile: undefined;
};

const Stack = createNativeStackNavigator<CustomerStackParamList>();
const Tab = createBottomTabNavigator<CustomerTabParamList>();

const TABS: {
  name: keyof CustomerTabParamList;
  label: string;
  title: string;
  icon: LucideIcon;
  component: React.ComponentType;
}[] = [
  { name: "CustomerHome", label: "Home", title: "Civilier Home", icon: Home, component: CustomerHomeScreen },
  { name: "CustomerConstruction", label: "Progress", title: "Construction", icon: Compass, component: CustomerConstructionScreen },
  { name: "CustomerPayments", label: "Payments", title: "Payments", icon: Wallet, component: CustomerPaymentsScreen },
  { name: "CustomerRequests", label: "Help", title: "Help & Support", icon: LifeBuoy, component: CustomerRequestsScreen },
];

registerCustomerTabs(TABS.map((t) => t.name));

type DockSlot = {
  key: string;
  label: string;
  Icon: LucideIcon;
  index: number;
  kind: "tab" | "vault";
  tabName?: keyof CustomerTabParamList;
  tabIndex?: number;
};

const clampSlot = (i: number, n: number) => Math.max(0, Math.min(n - 1, i));

function ArchitecturalDock({ state, navigation }: BottomTabBarProps) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const menus = useAccountMenu();
  const kbVisible = useKeyboardVisible();

  const slots: DockSlot[] = [
    ...TABS.map((t, i) => ({
      key: t.name,
      label: t.label,
      Icon: t.icon,
      index: i,
      kind: "tab" as const,
      tabName: t.name,
      tabIndex: i,
    })),
    { key: "Vault", label: "More", Icon: LayoutGrid, index: TABS.length, kind: "vault" },
  ];

  const moreIdx = TABS.length;
  const activeSlot = menus.navOpen ? moreIdx : state.index;
  const [trackW, setTrackW] = useState(0);
  const trackRef = useRef<ComponentRef<typeof View>>(null);
  const trackLeftRef = useRef(0);
  const slotW = trackW > 0 ? trackW / slots.length : 0;

  const pillX = useRef(new Animated.Value(0)).current;
  const dragScale = useRef(new Animated.Value(1)).current;
  const draggingRef = useRef(false);
  const pressSlotRef = useRef(0);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [hoverSlot, setHoverSlot] = useState<number | null>(null);

  const stateRef = useRef({ activeSlot, slotW, trackW, slots, state, navigation, menus });
  stateRef.current = { activeSlot, slotW, trackW, slots, state, navigation, menus };

  const measureTrack = () => {
    trackRef.current?.measureInWindow?.((x) => {
      if (Number.isFinite(x)) trackLeftRef.current = x;
    });
  };

  useEffect(() => {
    if (slotW <= 0 || draggingRef.current) return;
    Animated.spring(pillX, {
      toValue: activeSlot * slotW,
      useNativeDriver: true,
      tension: 220,
      friction: 22,
    }).start();
  }, [activeSlot, slotW, pillX]);

  const slotAtX = (localX: number) => {
    const { slotW: w, slots: s } = stateRef.current;
    if (w <= 0) return stateRef.current.activeSlot;
    return clampSlot(Math.floor(localX / w), s.length);
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        const cur = stateRef.current;
        if (cur.slotW <= 0 || cur.trackW <= 0) return;
        measureTrack();
        const px = e.nativeEvent.pageX;
        const localX = trackLeftRef.current > 0 ? px - trackLeftRef.current : e.nativeEvent.locationX;
        const clampedX = Math.max(0, Math.min(cur.trackW - 1, localX));
        const idx = slotAtX(clampedX);
        pressSlotRef.current = idx;
        draggingRef.current = false;
        setDragIdx(idx);
        Animated.spring(dragScale, {
          toValue: 1.05,
          useNativeDriver: true,
          tension: 280,
          friction: 20,
        }).start();
      },
      onPanResponderMove: (e, g) => {
        const cur = stateRef.current;
        if (cur.slotW <= 0 || cur.trackW <= 0) return;
        const movedHoriz = Math.abs(g.dx) > 4;
        const movedUpFromMore = pressSlotRef.current === moreIdx && g.dy < -8;
        if (!draggingRef.current && (movedHoriz || movedUpFromMore)) {
          draggingRef.current = true;
          if (pressSlotRef.current === moreIdx) cur.menus.openNav();
        }
        if (!draggingRef.current) return;

        const pageX = g.moveX || e.nativeEvent.pageX;
        const pageY = g.moveY || e.nativeEvent.pageY;
        const localX = Math.max(0, Math.min(cur.trackW - 1, pageX - trackLeftRef.current));
        const pillPos = Math.max(0, Math.min(cur.slotW * (cur.slots.length - 1), localX - cur.slotW / 2));
        pillX.setValue(pillPos);

        const idx = slotAtX(localX);
        setDragIdx((prev) => (prev === idx ? prev : idx));
        if (cur.slots[idx]?.kind === "vault") {
          if (!cur.menus.navOpen) cur.menus.openNav();
          cur.menus.onDragMenuMove(pageX, pageY);
        } else if (cur.menus.navOpen) {
          cur.menus.onDragMenuMove(pageX, pageY);
        }
      },
      onPanResponderRelease: (e, g) => {
        const cur = stateRef.current;
        const wasDragging = draggingRef.current;
        draggingRef.current = false;
        setDragIdx(null);
        Animated.spring(dragScale, {
          toValue: 1,
          useNativeDriver: true,
          tension: 240,
          friction: 22,
        }).start();

        const pageX = g.moveX || e.nativeEvent.pageX;
        const pageY = g.moveY || e.nativeEvent.pageY;

        if (wasDragging && cur.menus.navOpen && cur.menus.onDragMenuEnd(pageX, pageY)) {
          return;
        }

        let targetSlot = pressSlotRef.current;
        if (wasDragging && cur.slotW > 0 && cur.trackW > 0) {
          const localX = trackLeftRef.current > 0 ? pageX - trackLeftRef.current : e.nativeEvent.locationX;
          targetSlot = slotAtX(Math.max(0, Math.min(cur.trackW - 1, localX)));
        }

        const chosen = cur.slots[targetSlot];
        if (!chosen) return;

        if (chosen.kind === "vault") {
          if (wasDragging) cur.menus.openNav();
          else cur.menus.nav();
          if (cur.slotW > 0) {
            Animated.spring(pillX, {
              toValue: targetSlot * cur.slotW,
              useNativeDriver: true,
              tension: 220,
              friction: 22,
            }).start();
          }
          return;
        }

        if (cur.menus.navOpen) cur.menus.closeMenus();
        const targetRoute = chosen.tabIndex != null ? cur.state.routes[chosen.tabIndex] : undefined;
        if (targetRoute) {
          const ev = cur.navigation.emit({ type: "tabPress", target: targetRoute.key, canPreventDefault: true });
          if (cur.state.index !== chosen.tabIndex && !ev.defaultPrevented) {
            cur.navigation.navigate(targetRoute.name as never);
          }
        }
        if (cur.slotW > 0) {
          Animated.spring(pillX, {
            toValue: targetSlot * cur.slotW,
            useNativeDriver: true,
            tension: 220,
            friction: 22,
          }).start();
        }
      },
      onPanResponderTerminate: () => {
        const cur = stateRef.current;
        draggingRef.current = false;
        setDragIdx(null);
        Animated.spring(dragScale, { toValue: 1, useNativeDriver: true, tension: 240, friction: 22 }).start();
        if (cur.slotW > 0) {
          Animated.spring(pillX, {
            toValue: cur.activeSlot * cur.slotW,
            useNativeDriver: true,
            tension: 220,
            friction: 22,
          }).start();
        }
      },
    }),
  ).current;

  if (kbVisible && Platform.OS !== "web") return null;

  const dockBg = b.isDark
    ? b.glass ? "rgba(18, 22, 34, 0.72)" : "#14151A"
    : b.glass ? "rgba(255, 255, 255, 0.78)" : "#FFFFFF";
  const pillBg = b.isGradient
    ? "transparent"
    : b.isDark ? "rgba(255,255,255,0.12)" : b.accentSoft;
  const hoverBg = b.isDark ? "rgba(255,255,255,0.06)" : "rgba(15,23,42,0.05)";
  const visualActive = dragIdx ?? activeSlot;
  const webGlass: ViewStyle | null = b.glass ? material.panel : null;
  const pillGlassFx: ViewStyle | null =
    Platform.OS === "web" && b.isGradient
      ? ({ backgroundImage: `linear-gradient(135deg, ${b.accent}42, ${b.accentSecondary}38)` } as unknown as ViewStyle)
      : null;
  const webTrackStyle = Platform.OS === "web" ? ({ cursor: "pointer", userSelect: "none" } as unknown as ViewStyle) : undefined;
  const webMouseProps = Platform.OS === "web"
    ? ({
        onMouseMove: (e: { nativeEvent: { locationX?: number } }) => {
          if (slotW > 0 && e.nativeEvent.locationX != null) setHoverSlot(slotAtX(e.nativeEvent.locationX));
        },
        onMouseLeave: () => setHoverSlot(null),
      } as object)
    : {};

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: 14,
        right: 14,
        bottom: Math.max(insets.bottom, 10) + 6,
        zIndex: 65,
      }}
    >
      <View
        style={[
          {
            width: "100%",
            maxWidth: 680,
            alignSelf: "center",
            height: 64,
            borderRadius: 32,
            padding: 5,
            overflow: "hidden",
            backgroundColor: dockBg,
            borderWidth: 1,
            borderColor: b.glass ? (b.isDark ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.92)") : b.border,
            shadowColor: "#000",
            shadowOpacity: b.isDark ? 0.40 : 0.12,
            shadowRadius: 22,
            shadowOffset: { width: 0, height: 10 },
            elevation: b.glass ? 0 : 12,
          },
          webGlass,
        ]}
      >
        {b.glass && Platform.OS === "ios" ? (
          <BlurView
            intensity={64}
            tint={b.isDark ? "dark" : "light"}
            style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          />
        ) : null}
        <GlassSheen noBlur />

        <View
          ref={trackRef}
          accessibilityRole="tablist"
          onLayout={(e) => {
            setTrackW(e.nativeEvent.layout.width);
            setTimeout(measureTrack, 40);
          }}
          {...panResponder.panHandlers}
          {...webMouseProps}
          style={[{ flex: 1, flexDirection: "row", alignItems: "center", position: "relative" }, webTrackStyle]}
        >
          {slotW > 0 && hoverSlot !== null && hoverSlot !== activeSlot && !draggingRef.current ? (
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                left: hoverSlot * slotW,
                top: 0,
                width: slotW,
                height: 54,
                borderRadius: 27,
                backgroundColor: hoverBg,
              }}
            />
          ) : null}

          {/* Sliding Liquid Glass capsule selector */}
          {slotW > 0 ? (
            <Animated.View
              pointerEvents="none"
              style={[
                {
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: slotW,
                  height: 54,
                  borderRadius: 27,
                  overflow: "hidden",
                  backgroundColor: pillBg,
                  borderWidth: 1,
                  borderColor: b.accentBorder,
                  transform: [{ translateX: pillX }, { scale: dragScale }],
                },
                pillGlassFx,
              ]}
            >
              {Platform.OS !== "web" && b.isGradient ? (
                <LinearGradient
                  colors={[`${b.accent}42`, `${b.accentSecondary}36`]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
                />
              ) : null}
              {b.glass ? (
                <View
                  pointerEvents="none"
                  style={{
                    position: "absolute", top: 0, left: 10, right: 10, height: 1,
                    backgroundColor: b.isDark ? "rgba(255,255,255,0.34)" : "rgba(255,255,255,0.94)",
                  }}
                />
              ) : null}
            </Animated.View>
          ) : null}

          {slots.map(({ key, label, Icon, index }) => {
            const focused = visualActive === index;
            const fg = focused ? b.accent : b.textSecondary;
            return (
              <View
                key={key}
                pointerEvents="none"
                accessibilityRole="tab"
                accessibilityState={{ selected: activeSlot === index }}
                accessibilityLabel={label}
                style={{ flex: 1, height: 54, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 }}
              >
                <Icon size={19} color={fg} strokeWidth={focused ? 2.25 : 1.75} />
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.82}
                  style={{
                    marginTop: 2.5,
                    fontSize: 10.5,
                    letterSpacing: -0.1,
                    fontFamily: focused ? fonts.heading.semibold : fonts.body.medium,
                    color: fg,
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

function CustomerTabs() {
  return (
    <Tab.Navigator
      tabBar={(props) => <ArchitecturalDock {...props} />}
      screenOptions={{
        header: (props) => <TopHeader {...(props as unknown as NativeStackHeaderProps)} />,
        headerTransparent: true,
        animation: "shift",
      }}
    >
      {TABS.map((t) => (
        <Tab.Screen
          key={t.name}
          name={t.name}
          component={t.component}
          options={{
            title: t.title,
            tabBarLabel: t.label,
            tabBarIcon: ({ color, size }) => <t.icon color={color} size={size} />,
          }}
        />
      ))}
    </Tab.Navigator>
  );
}

export default function CustomerStack() {
  return (
    <CustomerProvider>
      <AccountMenuProvider>
        <Stack.Navigator
          screenOptions={{
            header: (props) => <TopHeader {...props} />,
            headerTransparent: true,
            contentStyle: { backgroundColor: "transparent" },
            animation: "ios_from_right",
          }}
        >
          <Stack.Screen name="CustomerTabs" component={CustomerTabs} options={{ headerShown: false }} />
          <Stack.Screen name="CustomerBills" component={CustomerBillsScreen} options={{ title: "Bills & Electricity" }} />
          <Stack.Screen name="CustomerBooking" component={CustomerBookingScreen} options={{ title: "My Bookings" }} />
          <Stack.Screen name="CustomerDocuments" component={CustomerDocumentsScreen} options={{ title: "Agreement & Papers" }} />
          <Stack.Screen name="CustomerTransferDeed" component={CustomerTransferDeedScreen} options={{ title: "Transfer Deed" }} />
          <Stack.Screen name="CustomerActivity" component={CustomerActivityScreen} options={{ title: "Updates & Approvals" }} />
          <Stack.Screen name="CustomerBill" component={CustomerBillScreen} options={{ title: "Maintenance Bill" }} />
          <Stack.Screen name="CustomerSettings" component={CustomerSettingsScreen} options={{ title: "Settings", gestureEnabled: false }} />
          <Stack.Screen name="CustomerProfile" component={CustomerProfileScreen} options={{ title: "My Profile" }} />
        </Stack.Navigator>
      </AccountMenuProvider>
    </CustomerProvider>
  );
}
