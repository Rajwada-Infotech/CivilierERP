// Unified Quiet-Luxury TopHeader, Notification Concierge Drawer, Unit Switcher & Estate Vault Sheet.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentRef, type PropsWithChildren, type RefObject } from "react";
import { Animated, BackHandler, Easing, Platform, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { BlurTargetView, BlurView } from "expo-blur";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackHeaderProps } from "@react-navigation/native-stack";
import { useQuery } from "@tanstack/react-query";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  Bell, BellRing, Building2, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight,
  FileSignature, FileText, LogOut, Radio, Receipt, Settings, ShieldCheck, UserRound, type LucideIcon,
} from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { isPastDue, portal } from "@/api/customerPortalApi";
import { useCustomer } from "@/customer/CustomerContext";
import { useNeedsYou } from "@/customer/todo";
import { AccentAvatar, ConfirmSheet, GlassSheen, Tap, ago, displayName, webGlassStyle } from "@/customer/ui";
import { LogoRing } from "@/components/LogoRing";
import { fonts } from "@/theme/fonts";
import { contrastInk, useBrand } from "@/theme/ThemeContext";
import { material } from "@/theme/colors";
import { openCustomerScreen } from "./navigationRef";

export const PROPERTY_PAGES = new Set([
  "CustomerHome",
  "CustomerPayments",
  "CustomerBills",
  "CustomerRequests",
  "CustomerConstruction",
  "CustomerDocuments",
  "CustomerActivity",
]);

interface MenuNavRect {
  route: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface AccountMenuCtxValue {
  account: () => void;
  nav: () => void;
  openNav: () => void;
  closeMenus: () => void;
  navOpen: boolean;
  property: () => void;
  alerts: () => void;
  alertCount: number;
  hoveredNavRoute: string | null;
  onDragMenuMove: (px: number, py: number) => void;
  onDragMenuEnd: (px: number, py: number) => boolean;
  registerMenuTileRect: (route: string, rect: MenuNavRect | null) => void;
}

const AccountMenuCtx = createContext<AccountMenuCtxValue>({
  account: () => undefined,
  nav: () => undefined,
  openNav: () => undefined,
  closeMenus: () => undefined,
  navOpen: false,
  property: () => undefined,
  alerts: () => undefined,
  alertCount: 0,
  hoveredNavRoute: null,
  onDragMenuMove: () => undefined,
  onDragMenuEnd: () => false,
  registerMenuTileRect: () => undefined,
});

export function useAccountMenu() {
  return useContext(AccountMenuCtx);
}

export function AccountMenuProvider({ children }: PropsWithChildren) {
  const target = useRef<ComponentRef<typeof View>>(null);
  const [open, setOpen] = useState<"account" | "nav" | "property" | "alerts" | null>(null);
  const [hoveredNavRoute, setHoveredNavRoute] = useState<string | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const tileRects = useRef<Map<string, MenuNavRect>>(new Map());
  const { logout } = useAuth();
  const close = useCallback(() => {
    setOpen(null);
    setHoveredNavRoute(null);
  }, []);
  const alerts = useAlerts();

  const registerMenuTileRect = useCallback((route: string, rect: MenuNavRect | null) => {
    if (rect) tileRects.current.set(route, rect);
    else tileRects.current.delete(route);
  }, []);

  const hitTestTile = useCallback((px: number, py: number): string | null => {
    for (const [route, r] of tileRects.current.entries()) {
      if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) {
        return route;
      }
    }
    return null;
  }, []);

  const onDragMenuMove = useCallback((px: number, py: number) => {
    setHoveredNavRoute(hitTestTile(px, py));
  }, [hitTestTile]);

  const onDragMenuEnd = useCallback((px: number, py: number) => {
    const hit = hitTestTile(px, py);
    setHoveredNavRoute(null);
    if (hit) {
      setOpen(null);
      openCustomerScreen(hit, hit === "CustomerActivity" ? { tab: "approvals" } : undefined);
      return true;
    }
    return false;
  }, [hitTestTile]);

  return (
    <AccountMenuCtx.Provider
      value={{
        account: () => setOpen((p) => (p === "account" ? null : "account")),
        nav: () => setOpen((p) => (p === "nav" ? null : "nav")),
        openNav: () => setOpen("nav"),
        closeMenus: close,
        navOpen: open === "nav",
        property: () => setOpen((p) => (p === "property" ? null : "property")),
        alerts: () => setOpen((p) => (p === "alerts" ? null : "alerts")),
        alertCount: alerts.count,
        hoveredNavRoute,
        onDragMenuMove,
        onDragMenuEnd,
        registerMenuTileRect,
      }}
    >
      <BlurTargetView ref={target} style={{ flex: 1 }}>{children}</BlurTargetView>
      <NotificationsMenu open={open === "alerts"} onClose={close} target={target} alerts={alerts} />
      <AccountMenu
        open={open === "account"}
        onClose={close}
        target={target}
        onRequestSignOut={() => {
          close();
          setConfirmLogout(true);
        }}
      />
      <EstateVaultSheet open={open === "nav"} onClose={close} target={target} />
      <PropertyPicker open={open === "property"} onClose={close} target={target} />
      <ConfirmSheet
        open={confirmLogout}
        title="Sign out"
        message="You'll need your registered mobile number and password to sign back in."
        confirmLabel="Sign Out"
        destructive
        onClose={() => setConfirmLogout(false)}
        onConfirm={() => {
          setConfirmLogout(false);
          void logout();
        }}
      />
    </AccountMenuCtx.Provider>
  );
}

const SEEN_KEY = "civ_customer_updates_seen_at";
function useAlerts() {
  const { appId } = useCustomer();
  const needs = useNeedsYou();
  const feed = useQuery({ queryKey: ["portal-activity", appId], queryFn: () => portal.activity(appId as number), enabled: appId != null });
  const [seenAt, setSeenAt] = useState<number | null>(null);
  useEffect(() => {
    AsyncStorage.getItem(SEEN_KEY).then((v) => setSeenAt(v ? Number(v) : 0)).catch(() => setSeenAt(0));
  }, []);
  const updates = [...(feed.data || [])].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()).slice(0, 5);
  const isNew = (at: string) => seenAt != null && new Date(at).getTime() > seenAt;
  const markSeen = useCallback(() => {
    const now = Date.now();
    setSeenAt(now);
    AsyncStorage.setItem(SEEN_KEY, String(now)).catch(() => undefined);
  }, []);
  const todo = needs.data || [];
  return { todo, updates, isNew, markSeen, loading: needs.isLoading, count: todo.length + updates.filter((u) => isNew(u.at)).length };
}

function sheetGlass(b: ReturnType<typeof useBrand>) {
  return {
    edge: b.glass
      ? b.isDark ? "rgba(255,255,255,0.26)" : "rgba(255,255,255,0.92)"
      : b.border,
    fill: b.isDark
      ? b.glass ? "rgba(16, 20, 32, 0.48)" : "#14151A"
      : b.glass ? "rgba(255, 255, 255, 0.58)" : "#FFFFFF",
  };
}

function NotificationsMenu({ open, onClose, target, alerts }: {
  open: boolean; onClose: () => void; target: RefObject<ComponentRef<typeof View> | null>; alerts: ReturnType<typeof useAlerts>;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { apps, homes, appId, setAppId } = useCustomer();
  const t = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(false);
  const [newAt, setNewAt] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (open) {
      setShown(true);
      setNewAt(new Set(alerts.updates.filter((u) => alerts.isNew(u.at)).map((u) => u.at)));
    }
    Animated.spring(t, { toValue: open ? 1 : 0, useNativeDriver: true, tension: 260, friction: 24 })
      .start(() => { if (!open) setShown(false); });
    if (!open && shown) alerts.markSeen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, t]);

  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
    return () => sub.remove();
  }, [open, onClose]);

  if (!shown) return null;

  const nameOf = (id: number | null) => {
    const a = id == null ? null : (apps.data || []).find((x) => x.ApplicationId === id);
    return a ? [a.UnitNo || a.ApplicationNo, displayName(a.ProjectName || a.InterestedProject)].filter(Boolean).join(" · ") : "";
  };
  const act = (x: (typeof alerts.todo)[number]) => {
    if (x.applicationId && x.applicationId !== appId) setAppId(x.applicationId);
    onClose();
    openCustomerScreen(x.route);
  };
  const go = (route: string, params?: object) => { onClose(); openCustomerScreen(route, params); };
  const g = sheetGlass(b);
  const heading = (text: string) => (
    <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, letterSpacing: 0.4, textTransform: "uppercase", color: b.textSecondary, paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4 }}>{text}</Text>
  );

  return (
    <View pointerEvents={open ? "box-none" : "none"} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 60 }}>
      <Animated.View pointerEvents={open ? "auto" : "none"} style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.32)", opacity: t }, webGlassStyle("scrim")]}>
        <Tap style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close notifications" />
      </Animated.View>
      <Animated.View style={{
        position: "absolute", top: insets.top + 58, right: 14, width: Math.min(348, width - 28),
        opacity: t, transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }, { scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] }) }],
        borderRadius: 24, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 24, shadowOffset: { width: 0, height: 12 }, elevation: 14,
      }}>
        <View style={[{ borderRadius: 24, overflow: "hidden", borderWidth: 1, borderColor: g.edge }, webGlassStyle("panel")]}>
          {Platform.OS !== "web" ? (
            <BlurView intensity={65} tint={b.isDark ? "dark" : "light"} blurMethod="dimezisBlurViewSdk31Plus" blurTarget={target}
              style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
          ) : null}
          <View style={{ backgroundColor: g.fill }}>
            <GlassSheen noBlur />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 13 }}>
              <BellRing size={18} color={b.accent} />
              <Text style={{ flex: 1, fontSize: 15.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Notifications</Text>
              {alerts.todo.length > 0 ? (
                <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: b.accentSoft }}>
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.accent }}>{alerts.todo.length} action</Text>
                </View>
              ) : null}
            </View>
            <View style={{ height: 1, backgroundColor: b.border, marginHorizontal: 14 }} />
            <ScrollView style={{ maxHeight: height * 0.62 }} contentContainerStyle={{ padding: 6 }}>
              {alerts.todo.length ? heading("Needs your attention") : null}
              {alerts.todo.map((x) => (
                <Tap key={`${x.applicationId}-${x.kind}-${x.label}`} onPress={() => act(x)} accessibilityRole="menuitem"
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 10, paddingVertical: 11, borderRadius: 14,
                    backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, marginTop: 6, backgroundColor: x.urgent ? b.danger : b.accent }} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.medium, color: b.textPrimary }}>{x.label}</Text>
                    {x.sub ? <Text style={{ fontSize: 12.5, lineHeight: 17, fontFamily: fonts.body.regular, color: b.textSecondary }}>{x.sub}</Text> : null}
                    {homes.length > 1 && nameOf(x.applicationId) ? (
                      <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.accent }}>{nameOf(x.applicationId)}</Text>
                    ) : null}
                  </View>
                  <ChevronRight size={17} color={b.textFaint} style={{ marginTop: 2 }} />
                </Tap>
              ))}
              {!alerts.todo.length && !alerts.loading ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 12 }}>
                  <CheckCircle2 size={18} color={b.success} />
                  <Text style={{ flex: 1, fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary }}>Nothing needs you right now</Text>
                </View>
              ) : null}

              {alerts.updates.length ? (
                <>
                  <View style={{ height: 1, backgroundColor: b.border, marginHorizontal: 8, marginVertical: 4 }} />
                  {heading(homes.length > 1 && appId != null ? `Recent updates · ${nameOf(appId)}` : "Recent updates")}
                  {alerts.updates.map((u, i) => (
                    <View key={`${u.at}-${i}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 10, paddingVertical: 9 }}>
                      <Radio size={16} color={newAt.has(u.at) ? b.accent : b.textFaint} style={{ marginTop: 2 }} />
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text numberOfLines={2} style={{ fontSize: 14, fontFamily: newAt.has(u.at) ? fonts.body.semibold : fonts.body.regular, color: b.textPrimary }}>{u.title}</Text>
                        <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                          {[newAt.has(u.at) ? "New" : null, ago(u.at), u.detail].filter(Boolean).join(" · ")}
                        </Text>
                      </View>
                    </View>
                  ))}
                </>
              ) : null}
            </ScrollView>
            <View style={{ height: 1, backgroundColor: b.border, marginHorizontal: 14 }} />
            <Tap onPress={() => go("CustomerActivity", { tab: "history" })} accessibilityRole="menuitem"
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 13,
                backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
              <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.accent }}>See all updates</Text>
              <ChevronRight size={16} color={b.accent} />
            </Tap>
          </View>
        </View>
      </Animated.View>
    </View>
  );
}

function PropertyPicker({ open, onClose, target }: { open: boolean; onClose: () => void; target: RefObject<ComponentRef<typeof View> | null> }) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const { homes, app, appId, setAppId } = useCustomer();
  const needs = useNeedsYou();
  const t = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (open) setShown(true);
    Animated.spring(t, { toValue: open ? 1 : 0, useNativeDriver: true, tension: 260, friction: 24 })
      .start(() => { if (!open) setShown(false); });
  }, [open, t]);
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
    return () => sub.remove();
  }, [open, onClose]);
  if (!shown) return null;

  const list = app?.Lifecycle === "Past" ? [...homes, app] : homes;
  const countFor = (id: number) => (needs.data || []).filter((x) => x.applicationId === id).length;
  const g = sheetGlass(b);

  return (
    <View pointerEvents={open ? "box-none" : "none"} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 60 }}>
      <Animated.View pointerEvents={open ? "auto" : "none"} style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.32)", opacity: t }, webGlassStyle("scrim")]}>
        <Tap style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close property list" />
      </Animated.View>
      <Animated.View style={{
        position: "absolute", top: insets.top + 60, left: 14, right: 14,
        opacity: t, transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }],
        borderRadius: 24, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 24, shadowOffset: { width: 0, height: 12 }, elevation: 14,
      }}>
        <View style={[{ borderRadius: 24, overflow: "hidden", borderWidth: 1, borderColor: g.edge }, webGlassStyle("panel")]}>
          {Platform.OS !== "web" ? (
            <BlurView intensity={65} tint={b.isDark ? "dark" : "light"} blurMethod="dimezisBlurViewSdk31Plus" blurTarget={target}
              style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
          ) : null}
          <View style={{ backgroundColor: g.fill, padding: 8 }}>
            <GlassSheen noBlur />
            <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, letterSpacing: 0.4, textTransform: "uppercase", color: b.textSecondary, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 6 }}>
              Show this page for
            </Text>
            {list.map((a) => {
              const on = a.ApplicationId === appId;
              const n = countFor(a.ApplicationId);
              return (
                <Tap key={a.ApplicationId} onPress={() => { setAppId(a.ApplicationId); onClose(); }} accessibilityRole="menuitem" accessibilityState={{ selected: on }}
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 11, borderRadius: 16,
                    backgroundColor: on ? b.accentSoft : pressed ? b.surfaceGlass : "transparent" })}>
                  <Building2 size={19} color={on ? b.accent : b.textSecondary} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{a.UnitNo || a.ApplicationNo}</Text>
                    <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                      {[displayName(a.ProjectName || a.InterestedProject), a.StateLabel, a.IsCoApplicant ? "Joint applicant" : null].filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                  {n ? (
                    <View style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: b.accent, alignItems: "center", justifyContent: "center" }}>
                      <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 11.5, color: b.accentInk }}>{n}</Text>
                    </View>
                  ) : null}
                  {on ? <Check size={18} color={b.accent} /> : null}
                </Tap>
              );
            })}
          </View>
        </View>
      </Animated.View>
    </View>
  );
}

interface VaultItem {
  route: string;
  label: string;
  icon: LucideIcon;
  badge?: number;
  urgent?: boolean;
}

function VaultTile({
  it,
  hovered,
  open,
  onPress,
  registerRect,
}: {
  it: VaultItem;
  hovered: boolean;
  open: boolean;
  onPress: () => void;
  registerRect: (route: string, rect: MenuNavRect | null) => void;
}) {
  const b = useBrand();
  const tileRef = useRef<ComponentRef<typeof View>>(null);
  const pop = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.spring(pop, {
      toValue: hovered ? 1 : 0,
      useNativeDriver: true,
      tension: 300,
      friction: 20,
    }).start();
  }, [hovered, pop]);

  const measure = useCallback(() => {
    tileRef.current?.measureInWindow?.((x, y, w, h) => {
      if (w > 0 && h > 0) registerRect(it.route, { route: it.route, x, y, w, h });
    });
  }, [it.route, registerRect]);

  useEffect(() => {
    if (!open) return;
    const t1 = setTimeout(measure, 80);
    const t2 = setTimeout(measure, 240);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [open, measure]);

  useEffect(() => () => registerRect(it.route, null), [it.route, registerRect]);

  const iconBg = hovered
    ? b.accent
    : it.urgent
      ? b.dangerSoft
      : b.isDark
        ? "rgba(255,255,255,0.08)"
        : "rgba(15,23,42,0.05)";
  const iconBorder = hovered
    ? b.accent
    : it.urgent
      ? `${b.danger}45`
      : b.glass
        ? (b.isDark ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.88)")
        : b.border;
  const iconFg = hovered ? b.accentInk : it.urgent ? b.danger : b.accent;
  const badgeBg = it.urgent ? b.danger : b.accent;

  return (
    <View
      ref={tileRef}
      onLayout={() => setTimeout(measure, 40)}
      style={{ width: "20%", padding: 3 }}
    >
      <Animated.View
        style={{
          transform: [
            { scale: pop.interpolate({ inputRange: [0, 1], outputRange: [1, 1.09] }) },
            { translateY: pop.interpolate({ inputRange: [0, 1], outputRange: [0, -3] }) },
          ],
        }}
      >
        <Tap
          onPress={onPress}
          accessibilityRole="menuitem"
          accessibilityLabel={it.label}
          style={({ pressed }) => ({
            alignItems: "center",
            justifyContent: "center",
            paddingVertical: 7,
            paddingHorizontal: 2,
            borderRadius: 16,
            backgroundColor: hovered
              ? b.accentSoft
              : pressed
                ? b.surfaceGlass
                : "transparent",
          })}
        >
          <View style={{ position: "relative" }}>
            <View
              style={{
                width: 48,
                height: 48,
                borderRadius: 16,
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
                backgroundColor: iconBg,
                borderWidth: 1,
                borderColor: iconBorder,
                shadowColor: hovered ? b.accent : "#000",
                shadowOpacity: hovered ? 0.34 : b.isDark ? 0.22 : 0.06,
                shadowRadius: hovered ? 10 : 6,
                shadowOffset: { width: 0, height: hovered ? 4 : 2 },
              }}
            >
              {b.glass && !hovered ? (
                <View
                  pointerEvents="none"
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 8,
                    right: 8,
                    height: 1,
                    backgroundColor: b.isDark ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.92)",
                  }}
                />
              ) : null}
              <it.icon size={20} color={iconFg} strokeWidth={hovered ? 2.2 : 1.8} />
            </View>
            {it.badge && it.badge > 0 ? (
              <View
                style={{
                  position: "absolute",
                  top: -4,
                  right: -5,
                  minWidth: 18,
                  height: 18,
                  borderRadius: 9,
                  paddingHorizontal: 4,
                  backgroundColor: badgeBg,
                  borderWidth: 1.5,
                  borderColor: b.isDark ? "#121520" : "#FFFFFF",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text style={{ color: contrastInk(badgeBg), fontSize: 10, fontFamily: fonts.heading.bold }}>
                  {it.badge}
                </Text>
              </View>
            ) : null}
          </View>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.76}
            style={{
              marginTop: 6,
              fontSize: 11,
              letterSpacing: -0.1,
              textAlign: "center",
              fontFamily: hovered ? fonts.heading.semibold : fonts.body.medium,
              color: hovered ? b.accent : b.textPrimary,
            }}
          >
            {it.label}
          </Text>
        </Tap>
      </Animated.View>
    </View>
  );
}

function EstateVaultSheet({
  open,
  onClose,
  target,
}: {
  open: boolean;
  onClose: () => void;
  target: RefObject<ComponentRef<typeof View> | null>;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const { appId } = useCustomer();
  const needs = useNeedsYou(appId);
  const { hoveredNavRoute, registerMenuTileRect } = useAccountMenu();
  const deeds = useQuery({ queryKey: ["portal-transfer-deeds"], queryFn: portal.transferDeeds, enabled: open });
  const maint = useQuery({
    queryKey: ["portal-maint-bills", appId],
    queryFn: () => portal.maintenanceBills(appId as number),
    enabled: open && appId != null,
  });
  const t = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (open) setShown(true);
    Animated.spring(t, { toValue: open ? 1 : 0, useNativeDriver: true, tension: 260, friction: 24 })
      .start(() => { if (!open) setShown(false); });
  }, [open, t]);
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
    return () => sub.remove();
  }, [open, onClose]);
  if (!shown) return null;

  const deedTodo = (deeds.data || []).reduce((n, v) => n + v.todo, 0);
  const overdueBills = (maint.data || []).filter((x) => x.Status === "Active" && isPastDue(x.DueDate)).length;
  const docTodo = (needs.data || []).filter((x) => x.target === "documents").length;
  const approvalTodo = (needs.data || []).filter((x) =>
    ["agreementReview", "agreementDate", "salesDeedReview", "possessionNotice", "transferDeed"].includes(x.kind),
  ).length;
  const go = (route: string, params?: object) => { onClose(); openCustomerScreen(route, params); };
  const g = sheetGlass(b);
  const dockTopClear = Math.max(insets.bottom, 10) + 6 + 64 + 6;
  const bottom = dockTopClear + 10;

  // Only destinations not already reachable in TopHeader (Profile/Settings/Switch) or Bottom Dock (Home/Progress/Payments/Help)
  const tiles: VaultItem[] = [
    { route: "CustomerBooking", label: "Booking", icon: Building2 },
    { route: "CustomerDocuments", label: "Papers", icon: FileText, badge: docTodo, urgent: docTodo > 0 },
    { route: "CustomerBills", label: "Bills", icon: Receipt, badge: overdueBills, urgent: overdueBills > 0 },
    { route: "CustomerTransferDeed", label: "Deed", icon: FileSignature, badge: deedTodo, urgent: deedTodo > 0 },
    { route: "CustomerActivity", label: "Approvals", icon: ShieldCheck, badge: approvalTodo, urgent: approvalTodo > 0 },
  ];

  return (
    <View pointerEvents={open ? "box-none" : "none"} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 55 }}>
      {/* Leave the bottom dock uncovered so More & tabs stay directly tappable */}
      <Animated.View pointerEvents={open ? "auto" : "none"} style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: dockTopClear, backgroundColor: "rgba(0,0,0,0.40)", opacity: t }, webGlassStyle("scrim")]}>
        <Tap style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close menu" />
      </Animated.View>
      <Animated.View style={{
        position: "absolute", left: 14, right: 14, bottom,
        maxWidth: 480, alignSelf: "center",
        opacity: t,
        transform: [
          { translateY: t.interpolate({ inputRange: [0, 1], outputRange: [20, 0] }) },
          { scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] }) },
        ],
        borderRadius: 28, shadowColor: "#000", shadowOpacity: 0.36, shadowRadius: 28, shadowOffset: { width: 0, height: 14 }, elevation: 16,
      }}>
        <View style={[{ borderRadius: 28, overflow: "hidden", borderWidth: 1, borderColor: g.edge }, webGlassStyle("panel")]}>
          {Platform.OS !== "web" ? (
            <BlurView intensity={68} tint={b.isDark ? "dark" : "light"} blurMethod="dimezisBlurViewSdk31Plus" blurTarget={target}
              style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
          ) : null}
          <View style={{ backgroundColor: g.fill }}>
            <GlassSheen />
            {/* Single-Row 5-Icon Liquid Glass Bar */}
            <View style={{ flexDirection: "row", paddingHorizontal: 6, paddingVertical: 9 }}>
              {tiles.map((it) => (
                <VaultTile
                  key={it.route}
                  it={it}
                  hovered={hoveredNavRoute === it.route}
                  open={open}
                  onPress={() => go(it.route, it.route === "CustomerActivity" ? { tab: "approvals" } : undefined)}
                  registerRect={registerMenuTileRect}
                />
              ))}
            </View>
          </View>
        </View>
      </Animated.View>
    </View>
  );
}

function AccountMenu({ open, onClose, target, onRequestSignOut }: {
  open: boolean; onClose: () => void; target: RefObject<ComponentRef<typeof View> | null>; onRequestSignOut: () => void;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const { currentUser } = useAuth();
  const { me } = useCustomer();
  const t = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (open) setShown(true);
    Animated.spring(t, { toValue: open ? 1 : 0, useNativeDriver: true, tension: 260, friction: 24 })
      .start(() => { if (!open) setShown(false); });
  }, [open, t]);
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
    return () => sub.remove();
  }, [open, onClose]);
  if (!shown) return null;

  const name = displayName(me.data?.Name || currentUser?.name) || "Customer";
  const contact = me.data?.Email || me.data?.Mobile || "";
  const go = (route: string) => { onClose(); openCustomerScreen(route); };
  const items: { key: string; label: string; icon: LucideIcon; onPress: () => void; danger?: boolean }[] = [
    { key: "profile", label: "My profile", icon: UserRound, onPress: () => go("CustomerProfile") },
    { key: "settings", label: "Settings", icon: Settings, onPress: () => go("CustomerSettings") },
    { key: "logout", label: "Sign out", icon: LogOut, danger: true, onPress: onRequestSignOut },
  ];
  const g = sheetGlass(b);

  return (
    <View pointerEvents={open ? "box-none" : "none"} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 60 }}>
      <Animated.View pointerEvents={open ? "auto" : "none"} style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.28)", opacity: t }, webGlassStyle("scrim")]}>
        <Tap style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close menu" />
      </Animated.View>
      <Animated.View style={{
        position: "absolute", top: insets.top + 58, right: 14, width: 256,
        opacity: t, transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }, { scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] }) }],
        borderRadius: 24, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 24, shadowOffset: { width: 0, height: 12 }, elevation: 14,
      }}>
        <View style={[{ borderRadius: 24, overflow: "hidden", borderWidth: 1, borderColor: g.edge }, webGlassStyle("panel")]}>
          {Platform.OS !== "web" ? (
            <BlurView intensity={65} tint={b.isDark ? "dark" : "light"} blurMethod="dimezisBlurViewSdk31Plus" blurTarget={target}
              style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
          ) : null}
          <View style={{ backgroundColor: g.fill }}>
            <GlassSheen noBlur />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14 }}>
              <AccentAvatar text={currentUser?.initials ?? "U"} size={40} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{name}</Text>
                {contact ? <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{contact}</Text> : null}
              </View>
            </View>
            <View style={{ height: 1, backgroundColor: b.border, marginHorizontal: 14 }} />
            <View style={{ padding: 6 }}>
              {items.map((it) => (
                <Tap key={it.key} onPress={it.onPress} accessibilityRole="menuitem"
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 11, borderRadius: 14,
                    backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
                  <it.icon size={18} color={it.danger ? b.danger : b.accent} />
                  <Text style={{ flex: 1, fontSize: 15, fontFamily: fonts.body.medium, color: it.danger ? b.danger : b.textPrimary }}>{it.label}</Text>
                </Tap>
              ))}
            </View>
          </View>
        </View>
      </Animated.View>
    </View>
  );
}

// ── Common TopHeader ──────────────────────────────────────────────────────────
export function TopHeader({ navigation, route, options, back }: NativeStackHeaderProps) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const { currentUser } = useAuth();
  const { homes, app } = useCustomer();
  const menus = useAccountMenu();
  const showPropertyPill = PROPERTY_PAGES.has(route.name) && (homes.length > 1 || app?.Lifecycle === "Past");
  const isHome = route.name === "CustomerHome";
  const title = (options.title as string) || route.name;
  const subLabel = [app?.UnitNo || app?.ApplicationNo, displayName(app?.ProjectName || app?.InterestedProject)]
    .filter(Boolean)
    .join(" · ");

  return (
    <View style={[{
      paddingTop: insets.top,
      backgroundColor: b.chrome,
      borderBottomWidth: 1,
      borderBottomColor: b.border,
    }, b.glass ? material.panel : null]}>
      {b.glass && Platform.OS === "ios" ? (
        <BlurView
          intensity={58}
          tint={b.isDark ? "dark" : "light"}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
        />
      ) : null}
      <GlassSheen />
      <View style={{ height: 54, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", gap: 10 }}>
        {back ? (
          <Tap
            onPress={() => navigation.goBack()}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={({ pressed }) => ({
              width: 36, height: 36, borderRadius: 18,
              backgroundColor: b.surfaceGlass, borderWidth: 1, borderColor: b.border,
              alignItems: "center", justifyContent: "center", opacity: pressed ? 0.65 : 1,
            })}
          >
            <ChevronLeft size={20} color={b.textPrimary} />
          </Tap>
        ) : isHome ? (
          <LogoRing size={32} />
        ) : null}

        <View style={{ flex: 1, minWidth: 0, justifyContent: "center", gap: 1 }}>
          <Text numberOfLines={1} style={{ fontSize: 16.5, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: b.textPrimary }}>
            {isHome ? "Civilier Home" : title}
          </Text>
          {showPropertyPill ? (
            <Tap
              onPress={menus.property}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel="Switch property"
              style={({ pressed }) => ({
                flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start",
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <Text numberOfLines={1} style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.accent }}>
                {subLabel || "Select property"}
              </Text>
              <ChevronDown size={12} color={b.accent} />
            </Tap>
          ) : subLabel ? (
            <Text numberOfLines={1} style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
              {subLabel}
            </Text>
          ) : null}
        </View>

        <Tap
          onPress={menus.alerts}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Notifications"
          style={({ pressed }) => ({
            width: 38, height: 38, borderRadius: 19,
            backgroundColor: b.surfaceGlass, borderWidth: 1, borderColor: b.border,
            alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1,
          })}
        >
          <Bell size={18} color={b.textPrimary} />
          {menus.alertCount > 0 ? (
            <View style={{
              position: "absolute", top: -3, right: -3, minWidth: 17, height: 17, borderRadius: 9,
              paddingHorizontal: 4, backgroundColor: b.danger, alignItems: "center", justifyContent: "center",
              borderWidth: 2, borderColor: b.isDark ? "#0A0B0E" : "#FFFFFF",
            }}>
              <Text style={{ color: contrastInk(b.danger), fontSize: 9.5, fontFamily: fonts.heading.semibold }}>
                {menus.alertCount > 99 ? "99+" : menus.alertCount}
              </Text>
            </View>
          ) : null}
        </Tap>

        <Tap
          onPress={menus.account}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Account menu"
          style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}
        >
          <AccentAvatar text={currentUser?.initials ?? "U"} size={36} />
        </Tap>
      </View>
    </View>
  );
}
