// The app's header and its pop-ups — Civilier Home's (mobile/maintenance src/navigation/TopHeader.tsx):
//   TopHeader          the logo (on a tab) or a round back key (on a page), the screen's name, the bell (unread CRM
//                      notifications + Maintenance alerts) and the person's initials (the account menu);
//   NotificationsMenu  the bell's drop-down: the latest CRM notifications (tap one to open what it is about) and the
//                      Maintenance alerts, "Mark all read", and the way to all of them;
//   AccountMenu        a glass card from the initials (Civilier Home's): who is signed in, My profile, Settings (the
//                      theme is set there), Sign out;
//   NavMenuSheet       the tab bar's Menu: the Approval Inbox, Customer 360, Service Tickets and Construction Updates
//                      (crmRegisters.ts MENU_LISTS) — each for staff with a right on it.
// Nothing is offered twice on one screen: notifications are the bell's, the account pages the avatar's.
// ShellMenusProvider holds which pop-up is open; useShellMenus() opens one (the tab bar's Menu key uses `nav`).
import { createContext, useContext, useEffect, useRef, useState, type ComponentRef, type PropsWithChildren, type RefObject } from "react";
import { Animated, BackHandler, Easing, Image, Linking, PanResponder, Platform, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions, type ViewStyle } from "react-native";
import { BlurTargetView, BlurView } from "expo-blur";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackHeaderProps } from "@react-navigation/native-stack";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Bell, BellRing, Blocks, CheckCircle2, ChevronLeft, ChevronRight, Clock, Compass, ExternalLink, Inbox, LogOut, Search, Settings, UserRound, X, type LucideIcon } from "lucide-react-native";
import { useMaintenanceAlerts } from "@/hooks/useMaintenanceAlerts";
import { MENU_LISTS, SETUP_SECTIONS, registerByKey } from "@/screens/crm/crmRegisters";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { API_BASE_URL } from "@/utils/apiBase";
import { fetchInbox } from "@/api/approvalInboxApi";
import { useAuth } from "@/auth/AuthContext";
import { fonts } from "@/theme/fonts";
import { material } from "@/theme/colors";
import { useBrand } from "@/theme/ThemeContext";
import { AccentAvatar, Tap, webGlassStyle } from "@/screens/crm/ui";
import { KeyboardAvoid, KeyboardScrollView } from "@/components/KeyboardAvoid";
import { fmtRelative, useBellCount, useCrmNotifications, useNotificationActions } from "@/screens/notifications/NotificationsScreen";
import { navigate } from "./navigationRef";

export const initialsOf = (name?: string) => (name ?? "?").split(" ").filter(Boolean).map((n) => n[0]).join("").toUpperCase().slice(0, 2);
export const roleText = (r?: string) => (r || "").split("_").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

/** The signed-in person's photo, when they have one (My profile). */
export function useMyPhoto() {
  const { currentUser } = useAuth();
  const id = currentUser?.id;
  return useQuery({
    queryKey: ["user-profile", id],
    enabled: !!id,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const r = await fetchWithAuth(`/api/user-profile/${id}/profile`);
      return r.ok ? (await r.json()) as { avatar_url?: string | null } : null;
    },
  }).data?.avatar_url;
}

/** Approvals waiting for this person — the inbox's own list (same query key), so the counts and the inbox agree. */
export function useApprovalsWaiting() {
  const { canAccessPage } = useAuth();
  const q = useQuery({ queryKey: ["approval-inbox"], queryFn: fetchInbox, enabled: canAccessPage("approval-inbox"), staleTime: 30_000 });
  return (q.data ?? []).filter((i) => i._canAct !== false).length;
}
/** The Menu key's badge: approvals waiting (what the Menu opens has waiting). */
export function useMenuCount() {
  return useApprovalsWaiting();
}

const noop = () => undefined;
type MenuKind = "account" | "nav" | "alerts" | "setup" | null;
const MenusCtx = createContext<{ active: MenuKind; account: (side?: "left" | "right") => void; nav: () => void; alerts: () => void; setup: () => void }>({ active: null, account: noop, nav: noop, alerts: noop, setup: noop });
/** Opens the pop-ups: `account` (the initials' menu), `nav` (the tab bar's Menu), `alerts` (the bell's drop-down),
 * `setup` (the CRM tab's Setup drawer). */
export const useShellMenus = () => useContext(MenusCtx);

/** Wraps the signed-in screens so the pop-ups sit over them as frosted glass (Android blurs a BlurTargetView). */
export function ShellMenusProvider({ children }: PropsWithChildren) {
  const target = useRef<ComponentRef<typeof View>>(null);
  const [open, setOpen] = useState<MenuKind>(null);
  // The account card hangs under the initials: right on every header, left on Home's.
  const [side, setSide] = useState<"left" | "right">("right");
  const close = () => setOpen(null);
  return (
    <MenusCtx.Provider value={{
      active: open,
      account: (s) => { setSide(s ?? "right"); setOpen((cur) => (cur === "account" ? null : "account")); },
      nav: () => setOpen((cur) => (cur === "nav" ? null : "nav")),
      alerts: () => setOpen((cur) => (cur === "alerts" ? null : "alerts")),
      setup: () => setOpen((cur) => (cur === "setup" ? null : "setup")),
    }}>
      <BlurTargetView ref={target} style={{ flex: 1 }}>{children}</BlurTargetView>
      <NotificationsMenu open={open === "alerts"} onClose={close} target={target} />
      <AccountMenu open={open === "account"} onClose={close} target={target} side={side} />
      <NavMenuSheet open={open === "nav"} onClose={close} target={target} />
      <SetupDrawer open={open === "setup"} onClose={close} target={target} />
    </MenusCtx.Provider>
  );
}

export type SetupRow = { key: string; label: string; about: string; icon: LucideIcon; web?: boolean; open: () => void };

export const SETUP_THEMES: Record<string, { tint: string; bgLight: string; bgDark: string }> = {
  "setup-project-types": { tint: "#5856D6", bgLight: "#EEF2FF", bgDark: "rgba(99,102,241,0.18)" },
  "setup-blocks":        { tint: "#0099B8", bgLight: "#ECFEFF", bgDark: "rgba(6,182,212,0.18)" },
  "setup-units":         { tint: "#FF9500", bgLight: "#FFF7ED", bgDark: "rgba(249,115,22,0.18)" },
  "setup-plots":         { tint: "#28A745", bgLight: "#ECFDF5", bgDark: "rgba(16,185,129,0.18)" },
  "setup-payment-plans": { tint: "#248A3D", bgLight: "#ECFDF5", bgDark: "rgba(5,150,105,0.18)" },
  "setup-milestones":    { tint: "#0D9488", bgLight: "#F0FDFA", bgDark: "rgba(13,148,136,0.18)" },
  "setup-gst-rules":     { tint: "#D97706", bgLight: "#FEF3C7", bgDark: "rgba(217,119,6,0.18)" },
  "setup-extra-charges": { tint: "#FF2D55", bgLight: "#FFE4E6", bgDark: "rgba(225,29,72,0.18)" },
  "setup-parking-rates": { tint: "#007AFF", bgLight: "#EFF6FF", bgDark: "rgba(37,99,235,0.18)" },
  "setup-parking-slots": { tint: "#0284C7", bgLight: "#E0F2FE", bgDark: "rgba(2,132,199,0.18)" },
  "setup-brokerage-tiers": { tint: "#AF52DE", bgLight: "#FCE7F3", bgDark: "rgba(190,24,93,0.18)" },
  "CrmAutoProjectSetup": { tint: "#AF52DE", bgLight: "#F3E8FF", bgDark: "rgba(168,85,247,0.18)" },
  "brokers":            { tint: "#C26D00", bgLight: "#FEF3C7", bgDark: "rgba(180,83,9,0.18)" },
};

/** The setup items this person has a right on, by section (crmRegisters.ts SETUP_SECTIONS); empty sections left out. */
export function useSetupSections() {
  const { canAccessPage } = useAuth();
  return SETUP_SECTIONS.map((s) => ({
    title: s.title,
    rows: s.items.flatMap((it): SetupRow[] => {
      if ("nav" in it) {
        return it.pages.some((p) => canAccessPage(p))
          ? [{ key: it.nav, label: it.label, about: it.about, icon: it.icon, open: () => navigate(it.nav as never) }] : [];
      }
      if ("web" in it) {
        return it.pages.some((p) => canAccessPage(p))
          ? [{ key: it.web, label: it.label, about: it.about, icon: it.icon, web: true, open: () => { void Linking.openURL(`${API_BASE_URL}${it.web}`); } }] : [];
      }
      const r = registerByKey(it.register);
      return r && r.pages.some((p) => canAccessPage(p))
        ? [{ key: r.key, label: it.label ?? r.label, about: r.about, icon: r.icon, open: () => navigate("CrmRegister", { register: r.key }) }] : [];
    }),
  })).filter((s) => s.rows.length);
}

const roundKey = (b: ReturnType<typeof useBrand>) => [
  {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: b.surfaceCard,
    borderWidth: 1,
    borderColor: b.border,
    alignItems: "center", justifyContent: "center",
    ...(b.glass ? {
      boxShadow: b.isDark
        ? "0px 4px 12px rgba(0,0,0,0.34), inset 0px 1.5px 0px rgba(255,255,255,0.22)"
        : "0px 4px 12px rgba(15,23,42,0.06), inset 0px 1.5px 0px rgba(255,255,255,0.96)",
    } : {}),
  } as const,
  b.glass ? webGlassStyle(22, 210) : undefined,
] as const;

/** Standard 36px circular action button for the common top navbar. */
export function HeaderKey({ icon: Icon, label, onPress, count = 0, disabled = false }: {
  icon: LucideIcon; label: string; onPress: () => void; count?: number; disabled?: boolean;
}) {
  const b = useBrand();
  return (
    <Tap onPress={onPress} disabled={disabled} accessibilityState={{ disabled }} accessibilityRole="button" accessibilityLabel={count ? `${label}, ${count} on` : label} hitSlop={6}
      style={({ pressed }) => [{
        width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center",
        backgroundColor: count ? b.accentSoft : b.surfaceCard,
        borderWidth: 1,
        borderColor: count ? b.accentBorder : b.border,
        ...(b.glass ? {
          boxShadow: b.isDark
            ? "0px 4px 12px rgba(0,0,0,0.34), inset 0px 1.5px 0px rgba(255,255,255,0.22)"
            : "0px 4px 12px rgba(15,23,42,0.06), inset 0px 1.5px 0px rgba(255,255,255,0.96)",
        } : {}),
        opacity: disabled ? 0.4 : pressed ? 0.72 : 1,
        transform: [{ scale: pressed ? 0.93 : 1 }],
      }, b.glass ? webGlassStyle(22, 210) : undefined]}>
      <Icon size={17} color={count ? b.accent : b.textPrimary} />
    </Tap>
  );
}

/** The bell with how many are new; opens the notifications drop-down. */
export function BellKey() {
  const b = useBrand();
  const menus = useShellMenus();
  const bell = useBellCount();
  return (
    <Tap onPress={menus.alerts} accessibilityRole="button" hitSlop={6}
      accessibilityLabel={bell ? `Notifications, ${bell} new` : "Notifications"}
      style={({ pressed }) => [...roundKey(b), { opacity: pressed ? 0.72 : 1, transform: [{ scale: pressed ? 0.93 : 1 }] }]}>
      <Bell size={17} color={b.textPrimary} />
      {bell > 0 ? (
        <View style={{ position: "absolute", top: -4, right: -4, minWidth: 17, height: 17, borderRadius: 9, paddingHorizontal: 4,
          backgroundColor: "#FF3B30", alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: b.surface }}>
          <Text style={{ color: "#fff", fontSize: 9.5, fontFamily: fonts.heading.semibold }}>{bell > 9 ? "9+" : bell}</Text>
        </View>
      ) : null}
    </Tap>
  );
}

/** Account avatar button in the common top navbar; opens the Account menu. */
export function AccountKey() {
  const { currentUser } = useAuth();
  const menus = useShellMenus();
  const photo = useMyPhoto();
  return (
    <Tap onPress={() => menus.account("right")} accessibilityRole="button" accessibilityLabel="Open account menu" hitSlop={6}
      style={({ pressed }) => ({ borderRadius: 18, opacity: pressed ? 0.8 : 1 })}>
      <AccentAvatar text={initialsOf(currentUser?.name)} size={36} uri={photo} />
    </Tap>
  );
}

export interface CommonHeaderProps {
  title: string;
  subtitle?: React.ReactNode;
  showBack?: boolean;
  onBack?: () => void;
  rightActions?: React.ReactNode;
  searchBar?: React.ReactNode;
  tabsBar?: React.ReactNode;
  hideBell?: boolean;
  hideAccount?: boolean;
}

/** One unified top navbar shared across all tabs and pushed screens. */
export function CommonHeader({
  title, subtitle, showBack = true, onBack, rightActions, searchBar, tabsBar, hideBell, hideAccount,
}: CommonHeaderProps) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const round = roundKey(b);
  const canGoBack = showBack && !!onBack;
  return (
    <View style={[{ paddingTop: insets.top, borderBottomWidth: 1, borderBottomColor: b.border, backgroundColor: b.chrome }, b.glass ? webGlassStyle(32, 210) : undefined]}>
      <View style={{ width: "100%", maxWidth: 680, alignSelf: "center" }}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 10, minHeight: 56, paddingVertical: 6 }}>
          {canGoBack ? (
            <Tap onPress={onBack} hitSlop={8} accessibilityRole="button" accessibilityLabel="Back"
              style={({ pressed }) => [...round, { opacity: pressed ? 0.72 : 1, transform: [{ scale: pressed ? 0.93 : 1 }] }]}>
              <ChevronLeft size={19} color={b.textPrimary} />
            </Tap>
          ) : (
            <View style={{
              width: 36, height: 36, borderRadius: 11, backgroundColor: b.surfaceCard,
              borderWidth: 1, borderColor: b.border, alignItems: "center", justifyContent: "center",
            }}>
              <Image source={require("../../assets/branding/Civilier.png")} style={{ width: 24, height: 24 }} resizeMode="contain" />
            </View>
          )}
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} accessibilityRole="header" style={{ fontSize: 17, lineHeight: 22, fontFamily: fonts.heading.semibold, color: b.textPrimary, letterSpacing: -0.3 }}>
              {title}
            </Text>
            {subtitle != null ? (
              typeof subtitle === "string" ? (
                <Text numberOfLines={1} style={{ fontSize: 12.5, lineHeight: 16, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                  {subtitle}
                </Text>
              ) : subtitle
            ) : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            {rightActions}
            {hideBell ? null : <BellKey />}
            {hideAccount ? null : <AccountKey />}
          </View>
        </View>
        {searchBar ? <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>{searchBar}</View> : null}
        {tabsBar}
      </View>
    </View>
  );
}

export function TopHeader({ navigation, options, route, back }: NativeStackHeaderProps) {
  const b = useBrand();
  const menus = useShellMenus();
  const setupSections = useSetupSections();
  const setupOnTab = route.name === "CRM" && setupSections.length > 0;
  const title = typeof options.title === "string" ? options.title : route.name;
  return (
    <CommonHeader
      title={title}
      showBack={!!back}
      onBack={back ? () => navigation.goBack() : undefined}
      rightActions={
        setupOnTab ? (
          <Tap onPress={menus.setup} accessibilityRole="button" accessibilityLabel="Open CRM setup" hitSlop={6}
            style={({ pressed }) => [{
              flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 11, height: 36, borderRadius: 18,
              backgroundColor: b.accentSoft, borderWidth: 1, borderColor: b.accentBorder, opacity: pressed ? 0.75 : 1,
              ...(b.glass ? { boxShadow: "inset 0px 1px 0px rgba(255,255,255,0.22)" } : {}),
            }, b.glass ? webGlassStyle(20, 210) : undefined]}>
            <Blocks size={14} color={b.accent} />
            <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.accent }}>Setup</Text>
          </Tap>
        ) : undefined
      }
    />
  );
}

/** Fade + slide for a pop-up; hardware back closes it. */
function usePopup(open: boolean, onClose: () => void) {
  const t = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (open) setShown(true);
    Animated.timing(t, { toValue: open ? 1 : 0, duration: open ? 220 : 150, easing: Easing.out(Easing.cubic), useNativeDriver: true })
      .start(() => { if (!open) setShown(false); });
  }, [open, t]);
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
    return () => sub.remove();
  }, [open, onClose]);
  return { t, shown };
}

function Glass({ target, radius, children }: { target: RefObject<ComponentRef<typeof View> | null>; radius: number; children: React.ReactNode }) {
  const b = useBrand();
  // See-through only where the blur works: the web, and Android 12 up (blurMethod below).
  const blurs = Platform.OS !== "android" || Number(Platform.Version) >= 31;
  const fill = b.glass
    ? (!blurs ? (b.isDark ? "#1C1C1E" : "#FFFFFF") : b.isDark ? "rgba(24,24,30,0.72)" : "rgba(255,255,255,0.76)")
    : (!blurs ? (b.isDark ? "#1C1C1E" : "#FFFFFF") : b.isDark ? "rgba(28,28,30,0.92)" : "rgba(255,255,255,0.94)");
  return (
    <View style={{ ...material.panel, borderRadius: radius, overflow: "hidden", backgroundColor: fill }}>
      {Platform.OS !== "web" ? (
        <BlurView intensity={b.glass ? 82 : 70} tint={b.isDark ? "dark" : "light"} blurMethod="dimezisBlurViewSdk31Plus" blurTarget={target}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
      ) : null}
      <View>
        {children}
      </View>
    </View>
  );
}

function AccountMenu({ open, onClose, side, target }: { open: boolean; onClose: () => void; side: "left" | "right"; target: RefObject<ComponentRef<typeof View> | null> }) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const { currentUser, logout } = useAuth();
  const photo = useMyPhoto();
  const { t, shown } = usePopup(open, onClose);
  if (!shown) return null;
  const go = (route: "Profile" | "Settings") => { onClose(); navigate(route); };
  const rows: { key: string; label: string; icon: LucideIcon; tone: string; onPress: () => void }[] = [
    { key: "profile", label: "My profile", icon: UserRound, tone: b.isDark ? "#0A84FF" : "#0066CC", onPress: () => go("Profile") },
    { key: "settings", label: "Settings", icon: Settings, tone: b.isDark ? "#5E5CE6" : "#5856D6", onPress: () => go("Settings") },
  ];
  const line = <View style={{ height: 1, backgroundColor: b.border, marginHorizontal: 14 }} />;
  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
      <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, ...material.scrim, opacity: t }}>
        <Tap style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close menu" />
      </Animated.View>
      <Animated.View style={{
        position: "absolute", top: insets.top + 56, [side]: 16, width: 276, opacity: t,
        transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }, { scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] }) }],
        borderRadius: 24,
      }}>
        <Glass target={target} radius={24}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14 }}>
            <AccentAvatar text={initialsOf(currentUser?.name)} size={42} uri={photo} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{currentUser?.name}</Text>
              <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{roleText(currentUser?.role)}</Text>
            </View>
          </View>
          {line}
          <View style={{ padding: 7, gap: 2 }}>
            {rows.map((it) => (
              <Tap key={it.key} onPress={it.onPress} accessibilityRole="menuitem"
                style={({ pressed }) => ({
                  flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 14,
                  backgroundColor: pressed ? b.surfaceGlass : "transparent",
                })}>
                <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: b.isDark ? "#2C2C2E" : "#F2F2F7", borderWidth: 1, borderColor: b.border, alignItems: "center", justifyContent: "center" }}>
                  <it.icon size={16} color={it.tone} />
                </View>
                <Text style={{ flex: 1, fontSize: 14.5, fontFamily: fonts.body.medium, color: b.textPrimary }}>{it.label}</Text>
                <ChevronRight size={15} color={b.textFaint} />
              </Tap>
            ))}
          </View>
          {line}
          <View style={{ padding: 7 }}>
            <Tap onPress={() => { onClose(); void logout(); }} accessibilityRole="menuitem"
              style={({ pressed }) => ({
                flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 14,
                backgroundColor: pressed ? b.surfaceGlass : "transparent",
              })}>
              <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: b.dangerSoft, alignItems: "center", justifyContent: "center" }}>
                <LogOut size={16} color={b.danger} />
              </View>
              <Text style={{ flex: 1, fontSize: 14.5, fontFamily: fonts.body.medium, color: b.danger }}>Sign out</Text>
            </Tap>
          </View>
        </Glass>
      </Animated.View>
    </View>
  );
}

const NAV_MENU_STYLE: Record<string, { tone: string; lightTone: string }> = {
  "customer-360":         { tone: "#0A84FF", lightTone: "#0066CC" },
  "service-tickets":      { tone: "#FF375F", lightTone: "#D70015" },
  "construction-updates": { tone: "#30D158", lightTone: "#248A3D" },
};

/** Spring fade + lift for the Quick Menu pop-up; hardware back closes it. */
function useSpringPopup(open: boolean, onClose: () => void) {
  const t = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (open) {
      setShown(true);
      Animated.spring(t, { toValue: 1, tension: 250, friction: 21, useNativeDriver: true }).start();
    } else {
      Animated.timing(t, { toValue: 0, duration: 150, easing: Easing.out(Easing.cubic), useNativeDriver: true })
        .start(({ finished }) => { if (finished) setShown(false); });
    }
  }, [open, t]);
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
    return () => sub.remove();
  }, [open, onClose]);
  return { t, shown };
}

const MENU_ROW_H = 62;
const MENU_ROW_GAP = 4;
const MENU_ROW_PITCH = MENU_ROW_H + MENU_ROW_GAP;

/** The tab bar's Menu: elevated Meta/Apple spring pop-up with swipe-down dismiss and smooth sliding item selector. */
function NavMenuSheet({ open, onClose, target }: { open: boolean; onClose: () => void; target: RefObject<ComponentRef<typeof View> | null> }) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const { canAccessPage } = useAuth();
  const waiting = useApprovalsWaiting();
  const { t, shown } = useSpringPopup(open, onClose);

  const hasApprovals = canAccessPage("approval-inbox");
  const modules = MENU_LISTS
    .map((k) => registerByKey(k)!)
    .filter((r) => r.pages.some((p) => canAccessPage(p)))
    .map((r) => {
      const s = NAV_MENU_STYLE[r.key] ?? { tone: b.accent, lightTone: b.accent };
      return {
        key: r.key,
        label: r.label,
        sub: r.about,
        icon: r.icon,
        tint: b.isDark ? s.tone : s.lightTone,
        badge: 0,
        go: () => { onClose(); navigate("CrmRegister", { register: r.key }); },
      };
    });

  const menuEntries = [
    ...(hasApprovals ? [{
      key: "approval-inbox",
      label: "Approval Inbox",
      sub: waiting ? `${waiting} request${waiting === 1 ? "" : "s"} awaiting your decision` : "All caught up · nothing pending",
      icon: Inbox,
      tint: waiting > 0 ? b.warning : b.accent,
      badge: waiting,
      go: () => { onClose(); navigate("Approvals"); },
    }] : []),
    ...modules,
    {
      key: "crm-hub",
      label: "All CRM tools & setup",
      sub: "Registers, matrices & configuration",
      icon: Compass,
      tint: b.accent,
      badge: 0,
      go: () => { onClose(); navigate("Tabs" as never, { screen: "CRM" } as never); },
    },
  ];

  // Sheet swipe-down to dismiss
  const sheetDragY = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (open) sheetDragY.setValue(0);
  }, [open, sheetDragY]);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const headerPan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 4,
      onPanResponderMove: (_e, g) => {
        sheetDragY.setValue(g.dy < 0 ? g.dy * 0.18 : g.dy);
      },
      onPanResponderRelease: (_e, g) => {
        if (g.dy > 58 || g.vy > 0.6) {
          onCloseRef.current();
        } else {
          Animated.spring(sheetDragY, { toValue: 0, tension: 280, friction: 24, useNativeDriver: true }).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(sheetDragY, { toValue: 0, tension: 280, friction: 24, useNativeDriver: true }).start();
      },
    }),
  ).current;

  // Sliding highlight pill over menuEntries
  const listRef = useRef<ComponentRef<typeof View>>(null);
  const listTop = useRef(0);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const pillY = useRef(new Animated.Value(0)).current;
  const pillOpacity = useRef(new Animated.Value(0)).current;
  const pillScale = useRef(new Animated.Value(1)).current;
  const draggingListRef = useRef(false);
  const pressRowRef = useRef<number | null>(null);
  const curIdxRef = useRef<number | null>(null);

  const latestEntries = useRef(menuEntries);
  latestEntries.current = menuEntries;

  const measureList = () => {
    const node = listRef.current as (ComponentRef<typeof View> & { getBoundingClientRect?: () => { top: number } }) | null;
    if (Platform.OS === "web" && node?.getBoundingClientRect) {
      listTop.current = node.getBoundingClientRect().top;
      return;
    }
    listRef.current?.measureInWindow((_x: number, y: number) => {
      if (Number.isFinite(y)) listTop.current = y;
    });
  };

  const clampIdx = (idx: number) => Math.max(0, Math.min(latestEntries.current.length - 1, idx));
  const idxFromRelY = (relY: number) => {
    if (relY < -8 || relY > latestEntries.current.length * MENU_ROW_PITCH + 8) return null;
    return clampIdx(Math.floor(Math.max(0, relY) / MENU_ROW_PITCH));
  };

  const highlightIdx = (idx: number | null, immediate = false) => {
    if (idx === curIdxRef.current) return;
    curIdxRef.current = idx;
    setHoveredIdx(idx);
    if (idx === null) {
      Animated.timing(pillOpacity, { toValue: 0, duration: 120, useNativeDriver: true }).start();
      return;
    }
    Animated.timing(pillOpacity, { toValue: 1, duration: 85, useNativeDriver: true }).start();
    if (immediate) {
      pillY.setValue(idx * MENU_ROW_PITCH);
    } else {
      Animated.spring(pillY, { toValue: idx * MENU_ROW_PITCH, tension: 350, friction: 28, useNativeDriver: true }).start();
    }
  };
  const highlightRef = useRef(highlightIdx);
  highlightRef.current = highlightIdx;

  useEffect(() => {
    if (!open) {
      curIdxRef.current = null;
      draggingListRef.current = false;
      pressRowRef.current = null;
      setHoveredIdx(null);
      pillOpacity.setValue(0);
      return;
    }
    const timer = setTimeout(measureList, 280);
    return () => clearTimeout(timer);
  }, [open, pillOpacity]);

  const listPan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (evt) => {
        measureList();
        const pageY = evt.nativeEvent.pageY;
        const locY = evt.nativeEvent.locationY;
        const relY = Number.isFinite(pageY) && listTop.current > 0 ? pageY - listTop.current : locY;
        const idx = idxFromRelY(relY);
        pressRowRef.current = idx;
        draggingListRef.current = false;
        highlightRef.current(idx, curIdxRef.current === null);
        Animated.spring(pillScale, { toValue: 0.985, tension: 340, friction: 24, useNativeDriver: true }).start();
      },
      onPanResponderMove: (_evt, g) => {
        if (!draggingListRef.current && Math.abs(g.dy) > 4) {
          draggingListRef.current = true;
        }
        if (Math.abs(g.dx) > 56 && Math.abs(g.dx) > Math.abs(g.dy) * 1.4) {
          highlightRef.current(null);
          return;
        }
        const relY = g.moveY - listTop.current;
        const idx = idxFromRelY(relY);
        highlightRef.current(idx);
      },
      onPanResponderRelease: (_evt, g) => {
        const wasDragging = draggingListRef.current;
        draggingListRef.current = false;
        Animated.spring(pillScale, { toValue: 1, tension: 340, friction: 24, useNativeDriver: true }).start();
        const finalIdx = wasDragging
          ? idxFromRelY(g.moveY - listTop.current)
          : Math.abs(g.dx) > 36 ? null : pressRowRef.current;
        highlightRef.current(null);
        if (finalIdx !== null && latestEntries.current[finalIdx]) {
          latestEntries.current[finalIdx].go();
        }
      },
      onPanResponderTerminate: () => {
        draggingListRef.current = false;
        Animated.spring(pillScale, { toValue: 1, tension: 340, friction: 24, useNativeDriver: true }).start();
        highlightRef.current(null);
      },
    }),
  ).current;

  if (!shown) return null;

  // Positioned cleanly higher above the 66px capsule dock so it breathes visually.
  const dockReserve = Math.max(insets.bottom, 10) + 6 + 66 + 6;
  const bottom = dockReserve + 12;
  const webListStyle = Platform.OS === "web"
    ? ({ cursor: "pointer", userSelect: "none", outlineStyle: "none", touchAction: "none" } as unknown as ViewStyle)
    : undefined;
  const webMouseListProps = Platform.OS === "web"
    ? ({
        onMouseMove: (e: { clientY?: number; nativeEvent?: { clientY?: number; pageY?: number }; currentTarget?: { getBoundingClientRect?: () => { top: number } } }) => {
          if (draggingListRef.current) return;
          const rect = e.currentTarget?.getBoundingClientRect?.();
          const cy = e.clientY ?? e.nativeEvent?.clientY ?? e.nativeEvent?.pageY;
          if (rect && typeof cy === "number") {
            listTop.current = rect.top;
            highlightIdx(idxFromRelY(cy - rect.top));
          }
        },
        onMouseLeave: () => {
          if (!draggingListRef.current) highlightIdx(null);
        },
      } as Record<string, unknown>)
    : {};

  return (
    <View pointerEvents="box-none" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
      <Animated.View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, ...material.scrim, opacity: t }} />
      <Tap style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: dockReserve }} onPress={onClose} accessibilityLabel="Close menu" />
      <View pointerEvents="box-none" style={{ position: "absolute", left: 16, right: 16, bottom, alignItems: "center" }}>
        <Animated.View style={{
          width: "100%", maxWidth: 680, opacity: t,
          transform: [
            { translateY: Animated.add(t.interpolate({ inputRange: [0, 1], outputRange: [44, 0] }), sheetDragY) },
            { scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) },
          ],
          borderRadius: 28,
        }}>
          <Glass target={target} radius={28}>
            <View {...headerPan.panHandlers}>
              <View style={{ alignItems: "center", paddingTop: 10 }}>
                <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: b.isDark ? "rgba(255,255,255,0.22)" : "rgba(60,60,67,0.28)" }} />
              </View>
              <View style={{
                flexDirection: "row", alignItems: "center", justifyContent: "space-between",
                paddingHorizontal: 18, paddingTop: 8, paddingBottom: 12,
                borderBottomWidth: 1, borderBottomColor: b.border,
              }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary, letterSpacing: -0.3 }}>
                    Quick Menu
                  </Text>
                  <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary, marginTop: 1 }}>
                    Slide or tap any workspace to jump in
                  </Text>
                </View>
                <Tap onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close menu"
                  style={({ pressed }) => ({
                    width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center",
                    backgroundColor: b.surfaceGlass,
                    opacity: pressed ? 0.65 : 1,
                  })}>
                  <X size={15} color={b.textSecondary} />
                </Tap>
              </View>
            </View>

            <View style={{ padding: 12 }}>
              <View
                ref={listRef}
                onLayout={measureList}
                {...listPan.panHandlers}
                {...webMouseListProps}
                style={[{ position: "relative", gap: MENU_ROW_GAP }, webListStyle]}
              >
                {/* Sliding highlight capsule */}
                <Animated.View
                  pointerEvents="none"
                  style={{
                    position: "absolute", left: 0, right: 0, top: 0, height: MENU_ROW_H, borderRadius: 18,
                    backgroundColor: b.isDark ? "rgba(255,255,255,0.11)" : b.accentSoft,
                    borderWidth: 1,
                    borderColor: b.isDark ? "rgba(255,255,255,0.12)" : b.accentBorder,
                    opacity: pillOpacity,
                    transform: [{ translateY: pillY }, { scale: pillScale }],
                  }}
                />

                {menuEntries.map((item, idx) => {
                  const active = hoveredIdx === idx;
                  return (
                    <View
                      key={item.key}
                      pointerEvents="none"
                      accessibilityRole="menuitem"
                      accessibilityLabel={item.label}
                      style={{
                        height: MENU_ROW_H,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 13,
                        paddingHorizontal: 12,
                        borderRadius: 18,
                      }}
                    >
                      <View style={{
                        width: 40, height: 40, borderRadius: 13,
                        backgroundColor: active ? `${item.tint}22` : (b.isDark ? "#2C2C2E" : "#F2F2F7"),
                        borderWidth: 1,
                        borderColor: active ? `${item.tint}45` : b.border,
                        alignItems: "center",
                        justifyContent: "center",
                      }}>
                        <item.icon size={18} color={item.tint} />
                      </View>
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: active ? (b.isDark ? "#FFFFFF" : b.accent) : b.textPrimary, letterSpacing: -0.2 }}>
                          {item.label}
                        </Text>
                        <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                          {item.sub}
                        </Text>
                      </View>
                      {item.badge > 0 ? (
                        <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: "rgba(245,158,11,0.18)" }}>
                          <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: "#F59E0B", fontVariant: ["tabular-nums"] }}>
                            {item.badge > 99 ? "99+" : item.badge} pending
                          </Text>
                        </View>
                      ) : null}
                      <ChevronRight size={16} color={active ? b.accent : b.textFaint} />
                    </View>
                  );
                })}
              </View>
            </View>
          </Glass>
        </Animated.View>
      </View>
    </View>
  );
}

const HAIRLINE = StyleSheet.hairlineWidth || 1;

/** Native Apple iOS Inset Grouped CRM Setup drawer: slides smoothly from the left with live search, solid iOS 30×30 app icons, indented hairlines, and swipe-left dismiss. */
function SetupDrawer({ open, onClose, target }: { open: boolean; onClose: () => void; target: RefObject<ComponentRef<typeof View> | null> }) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const sections = useSetupSections();
  const [query, setQuery] = useState("");
  const { t, shown } = usePopup(open, onClose);

  const dragX = useRef(new Animated.Value(0)).current;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (open) {
      dragX.setValue(0);
    } else {
      setQuery("");
    }
  }, [open, dragX]);

  const drawerPan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => g.dx < -10 && Math.abs(g.dx) > Math.abs(g.dy) * 1.3,
      onPanResponderMove: (_e, g) => {
        dragX.setValue(Math.min(0, g.dx));
      },
      onPanResponderRelease: (_e, g) => {
        if (g.dx < -72 || g.vx < -0.55) {
          onCloseRef.current();
        } else {
          Animated.spring(dragX, { toValue: 0, tension: 280, friction: 26, useNativeDriver: true }).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(dragX, { toValue: 0, tension: 280, friction: 26, useNativeDriver: true }).start();
      },
    }),
  ).current;

  if (!shown) return null;
  const w = Math.min(360, width * 0.88);
  const totalCount = sections.reduce((n, s) => n + s.rows.length, 0);

  const needle = query.trim().toLowerCase();
  const filteredSections = sections.map((s) => ({
    title: s.title,
    rows: s.rows.filter((r) => !needle || `${r.label} ${r.about} ${s.title}`.toLowerCase().includes(needle)),
  })).filter((s) => s.rows.length);

  const canvasBg = b.glass
    ? (b.isDark ? "rgba(12, 14, 20, 0.78)" : "rgba(238, 241, 248, 0.80)")
    : (b.isDark ? "#000000" : "#F2F2F7");
  const groupBg = b.glass ? b.surfaceCard : (b.isDark ? "#1C1C1E" : "#FFFFFF");
  const searchBg = b.isDark ? "rgba(118,118,128,0.24)" : "rgba(118,118,128,0.12)";
  const rowHighlight = b.isDark ? "rgba(255,255,255,0.08)" : "rgba(60,60,67,0.07)";

  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
      <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, ...material.scrim, opacity: t }}>
        <Tap style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close setup" />
      </Animated.View>
      <Animated.View
        {...drawerPan.panHandlers}
        style={{
          position: "absolute", top: 0, bottom: 0, left: 0, width: w,
          transform: [{ translateX: Animated.add(t.interpolate({ inputRange: [0, 1], outputRange: [-w, 0] }), dragX) }],
          shadowColor: "#000", shadowOpacity: 0.4, shadowRadius: 28, shadowOffset: { width: 10, height: 0 }, elevation: 20,
        }}
      >
        <View style={[{ flex: 1, borderTopRightRadius: 26, borderBottomRightRadius: 26, overflow: "hidden" }, b.glass ? webGlassStyle(32) : undefined]}>
          <BlurView intensity={65} tint={b.isDark ? "dark" : "light"} blurMethod="dimezisBlurViewSdk31Plus" blurTarget={target}
            style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
          <KeyboardAvoid modal style={{ flex: 1, backgroundColor: canvasBg }}>

            {/* Native iOS Header + Spotlight Search */}
            <View style={{
              paddingTop: insets.top + 14,
              paddingHorizontal: 16,
              paddingBottom: 12,
              backgroundColor: canvasBg,
              borderBottomWidth: HAIRLINE,
              borderBottomColor: b.border,
              gap: 12,
            }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <View style={{ width: 34, height: 34, borderRadius: 9, backgroundColor: b.accent, alignItems: "center", justifyContent: "center" }}>
                  <Blocks size={18} color="#FFFFFF" strokeWidth={2.1} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: 19, fontFamily: fonts.heading.semibold, color: b.textPrimary, letterSpacing: -0.35 }}>
                    CRM Setup
                  </Text>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                    {`${totalCount} masters across ${sections.length} sections`}
                  </Text>
                </View>
                <Tap onPress={onClose} hitSlop={10} accessibilityLabel="Close setup"
                  style={({ pressed }) => ({
                    width: 30, height: 30, borderRadius: 15,
                    backgroundColor: searchBg,
                    alignItems: "center", justifyContent: "center",
                    opacity: pressed ? 0.65 : 1,
                  })}>
                  <X size={15} color={b.textSecondary} strokeWidth={2.2} />
                </Tap>
              </View>

              <View style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                height: 38,
                paddingHorizontal: 11,
                borderRadius: 11,
                backgroundColor: searchBg,
              }}>
                <Search size={15} color={b.textSecondary} />
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Search setup masters"
                  placeholderTextColor={b.textSecondary}
                  style={{ flex: 1, fontSize: 14.5, fontFamily: fonts.body.regular, color: b.textPrimary, padding: 0 }}
                  returnKeyType="search"
                  autoCorrect={false}
                />
                {query ? (
                  <Tap onPress={() => setQuery("")} hitSlop={8} accessibilityLabel="Clear search"
                    style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: b.textFaint, alignItems: "center", justifyContent: "center" }}>
                    <X size={11} color={canvasBg} strokeWidth={2.5} />
                  </Tap>
                ) : null}
              </View>
            </View>

            {/* Native Apple iOS Inset Grouped Sections */}
            <KeyboardScrollView
              contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: insets.bottom + 28, gap: 20 }}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              {filteredSections.map((s) => (
                <View key={s.title} style={{ gap: 6 }}>
                  <Text
                    accessibilityRole="header"
                    style={{
                      fontSize: 12.5,
                      fontFamily: fonts.body.medium,
                      color: b.textSecondary,
                      letterSpacing: 0.45,
                      textTransform: "uppercase",
                      paddingHorizontal: 14,
                    }}
                  >
                    {s.title}
                  </Text>

                  <View style={{
                    borderRadius: 16,
                    backgroundColor: groupBg,
                    borderWidth: 1,
                    borderColor: b.border,
                    overflow: "hidden",
                  }}>
                    {s.rows.map((r, i) => {
                      const theme = SETUP_THEMES[r.key] ?? { tint: b.accent, bgLight: b.accentSoft, bgDark: b.accentSoft };
                      const last = i === s.rows.length - 1;
                      return (
                        <View key={r.key}>
                          <Tap
                            onPress={() => { onClose(); r.open(); }}
                            accessibilityRole="menuitem"
                            accessibilityLabel={r.label}
                            style={({ pressed }) => ({
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 12,
                              minHeight: 54,
                              paddingHorizontal: 14,
                              paddingVertical: 9,
                              backgroundColor: pressed ? rowHighlight : "transparent",
                            })}
                          >
                            <View style={{
                              width: 30,
                              height: 30,
                              borderRadius: 8,
                              backgroundColor: theme.tint,
                              alignItems: "center",
                              justifyContent: "center",
                            }}>
                              <r.icon size={16} color="#FFFFFF" strokeWidth={2.1} />
                            </View>

                            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                              <Text numberOfLines={1} style={{ fontSize: 15.5, lineHeight: 20, fontFamily: fonts.body.medium, letterSpacing: -0.25, color: b.textPrimary }}>
                                {r.label}
                              </Text>
                              <Text numberOfLines={1} style={{ fontSize: 12.5, lineHeight: 16, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                                {r.about}
                              </Text>
                            </View>

                            {r.web ? (
                              <View style={{ paddingHorizontal: 7, paddingVertical: 2.5, borderRadius: 6, backgroundColor: searchBg, flexDirection: "row", alignItems: "center", gap: 3 }}>
                                <ExternalLink size={11} color={b.textSecondary} />
                                <Text style={{ fontSize: 10.5, fontFamily: fonts.heading.semibold, color: b.textSecondary }}>WEB</Text>
                              </View>
                            ) : (
                              <ChevronRight size={15} color={b.textFaint} />
                            )}
                          </Tap>
                          {!last ? <View style={{ height: HAIRLINE, backgroundColor: b.border, marginLeft: 56 }} /> : null}
                        </View>
                      );
                    })}
                  </View>
                </View>
              ))}

              {needle && filteredSections.length === 0 ? (
                <View style={{ alignItems: "center", justifyContent: "center", paddingVertical: 40, gap: 8 }}>
                  <View style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: groupBg, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: b.border }}>
                    <Search size={20} color={b.textFaint} />
                  </View>
                  <Text style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>No results</Text>
                  <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary, textAlign: "center", paddingHorizontal: 20 }}>
                    No setup master matches "{query.trim()}".
                  </Text>
                  <Tap onPress={() => setQuery("")} hitSlop={8} style={{ marginTop: 4 }}>
                    <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.accent }}>Clear search</Text>
                  </Tap>
                </View>
              ) : null}

              <Text style={{ fontSize: 12, lineHeight: 16.5, fontFamily: fonts.body.regular, color: b.textSecondary, paddingHorizontal: 14 }}>
                Tap any master to edit records inline. Tools marked WEB open in your browser.
              </Text>
            </KeyboardScrollView>
          </KeyboardAvoid>
        </View>
      </Animated.View>
    </View>
  );
}

const MA_ICON = { reading_due: Clock, not_checked_in: AlertTriangle, info: Bell } as const;

/** The bell's drop-down — Civilier Home's glass card under the bell: the latest CRM notifications (new ones marked;
 * tap one to open what it is about), the Maintenance alerts, "Mark all read", and the way to all of them. */
function NotificationsMenu({ open, onClose, target }: { open: boolean; onClose: () => void; target: RefObject<ComponentRef<typeof View> | null> }) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const crmQ = useCrmNotifications();
  const { markAllRead, open: openOne } = useNotificationActions();
  const { alerts } = useMaintenanceAlerts();
  const { t, shown } = usePopup(open, onClose);
  if (!shown) return null;

  const items = crmQ.data ?? [];
  const unread = items.filter((n) => !n.isRead).length;
  const latest = items.slice(0, 6);
  const heading = (text: string) => (
    <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.textSecondary, paddingHorizontal: 10, paddingTop: 8, paddingBottom: 2 }}>{text}</Text>
  );
  const line = <View style={{ height: 1, backgroundColor: b.border, marginHorizontal: 14 }} />;


  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
      <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, ...material.scrim, opacity: t }}>
        <Tap style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close notifications" />
      </Animated.View>
      <View pointerEvents="box-none" style={{ position: "absolute", top: insets.top + 56, left: 16, right: 16, alignItems: "center" }}>
        <Animated.View style={{
          width: "100%", maxWidth: 680, opacity: t,
          transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }, { scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }],
          borderRadius: 24,
        }}>
          <Glass target={target} radius={24}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12 }}>
            <BellRing size={18} color={b.accent} />
            <Text style={{ flex: 1, fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Notifications</Text>
            {unread > 0 ? (
              <Tap onPress={markAllRead} hitSlop={8} accessibilityRole="button">
                <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.accent }}>Mark all read</Text>
              </Tap>
            ) : null}
          </View>
          {line}
          <View style={{ padding: 6 }}>
            {latest.length === 0 && alerts.length === 0 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 12 }}>
                <CheckCircle2 size={18} color={b.success} />
                <Text style={{ flex: 1, fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary }}>Nothing needs you right now</Text>
              </View>
            ) : null}
            {latest.length ? heading(unread ? `CRM · ${unread} unread` : "CRM") : null}
            {latest.map((n) => (
              <Tap key={n.id} onPress={() => { onClose(); openOne(n); }} accessibilityRole="menuitem"
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 10, paddingVertical: 10, borderRadius: 14, backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
                <View style={{ width: 8, height: 8, borderRadius: 4, marginTop: 6, backgroundColor: n.isRead ? "transparent" : b.accent }} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: n.isRead ? fonts.body.regular : fonts.body.semibold, color: b.textPrimary }}>{n.title}</Text>
                  <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>{[fmtRelative(n.createdAt), n.body].filter(Boolean).join(" · ")}</Text>
                </View>
                <ChevronRight size={16} color={b.textFaint} style={{ marginTop: 2 }} />
              </Tap>
            ))}
            {alerts.length ? (
              <>
                {latest.length ? <View style={{ height: 1, backgroundColor: b.border, marginHorizontal: 8, marginVertical: 4 }} /> : null}
                {heading(`Maintenance · ${alerts.length}`)}
                {alerts.slice(0, 3).map((a) => {
                  const Icon = MA_ICON[a.type] ?? Bell;
                  return (
                    <Tap key={a.id} onPress={() => { onClose(); navigate(a.route as never, a.params as never); }} accessibilityRole="menuitem"
                      style={({ pressed }) => ({ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 10, paddingVertical: 10, borderRadius: 14, backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
                      <Icon size={16} color={b.warning} style={{ marginTop: 2 }} />
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary }}>{a.title}</Text>
                        <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>{a.subtitle}</Text>
                      </View>
                    </Tap>
                  );
                })}
              </>
            ) : null}
          </View>
          {line}
          <Tap onPress={() => { onClose(); navigate("Notifications"); }} accessibilityRole="menuitem"
            style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 13, backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
            <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.accent }}>See all notifications</Text>
            <ChevronRight size={16} color={b.accent} />
          </Tap>
          </Glass>
        </Animated.View>
      </View>
    </View>
  );
}
