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
import { Animated, BackHandler, Easing, Image, Linking, Platform, ScrollView, Text, TextInput, View, useWindowDimensions } from "react-native";
import { BlurTargetView, BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackHeaderProps } from "@react-navigation/native-stack";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Bell, BellRing, CheckCircle2, ChevronLeft, ChevronRight, Clock, Compass, ExternalLink, Inbox, Info, LogOut, Search, Settings, Settings2, SlidersHorizontal, Sparkles, UserRound, X, type LucideIcon } from "lucide-react-native";
import { useMaintenanceAlerts } from "@/hooks/useMaintenanceAlerts";
import { MENU_LISTS, SETUP_SECTIONS, registerByKey } from "@/screens/crm/crmRegisters";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { API_BASE_URL } from "@/utils/apiBase";
import { fetchInbox } from "@/api/approvalInboxApi";
import { useAuth } from "@/auth/AuthContext";
import { fonts } from "@/theme/fonts";
import { material } from "@/theme/colors";
import { useBrand } from "@/theme/ThemeContext";
import { AccentAvatar, Tap } from "@/screens/crm/ui";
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
  "setup-project-types": { tint: "#6366F1", bgLight: "#EEF2FF", bgDark: "rgba(99,102,241,0.18)" },
  "setup-blocks":        { tint: "#06B6D4", bgLight: "#ECFEFF", bgDark: "rgba(6,182,212,0.18)" },
  "setup-units":         { tint: "#F97316", bgLight: "#FFF7ED", bgDark: "rgba(249,115,22,0.18)" },
  "setup-plots":         { tint: "#10B981", bgLight: "#ECFDF5", bgDark: "rgba(16,185,129,0.18)" },
  "setup-payment-plans": { tint: "#059669", bgLight: "#ECFDF5", bgDark: "rgba(5,150,105,0.18)" },
  "setup-milestones":    { tint: "#0D9488", bgLight: "#F0FDFA", bgDark: "rgba(13,148,136,0.18)" },
  "setup-gst-rules":     { tint: "#D97706", bgLight: "#FEF3C7", bgDark: "rgba(217,119,6,0.18)" },
  "setup-extra-charges": { tint: "#E11D48", bgLight: "#FFE4E6", bgDark: "rgba(225,29,72,0.18)" },
  "setup-parking-rates": { tint: "#2563EB", bgLight: "#EFF6FF", bgDark: "rgba(37,99,235,0.18)" },
  "setup-parking-slots": { tint: "#0284C7", bgLight: "#E0F2FE", bgDark: "rgba(2,132,199,0.18)" },
  "setup-brokerage-tiers": { tint: "#BE185D", bgLight: "#FCE7F3", bgDark: "rgba(190,24,93,0.18)" },
  "CrmAutoProjectSetup": { tint: "#A855F7", bgLight: "#F3E8FF", bgDark: "rgba(168,85,247,0.18)" },
  "brokers":            { tint: "#B45309", bgLight: "#FEF3C7", bgDark: "rgba(180,83,9,0.18)" },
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
        ? [{ key: r.key, label: r.label, about: r.about, icon: r.icon, open: () => navigate("CrmRegister", { register: r.key }) }] : [];
    }),
  })).filter((s) => s.rows.length);
}

const roundKey = (b: ReturnType<typeof useBrand>) =>
  ({
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: b.isDark ? "rgba(255,255,255,0.07)" : "rgba(255,255,255,0.75)",
    borderWidth: 1,
    borderColor: b.isDark ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.09)",
    borderTopColor: b.isDark ? "rgba(255,255,255,0.20)" : "rgba(255,255,255,0.92)",
    alignItems: "center", justifyContent: "center",
    ...(Platform.OS === "web" ? { backdropFilter: "blur(18px) saturate(170%)", WebkitBackdropFilter: "blur(18px) saturate(170%)" } : {}),
  } as const);

/** The bell with how many are new; opens the notifications drop-down. */
export function BellKey() {
  const b = useBrand();
  const menus = useShellMenus();
  const bell = useBellCount();
  return (
    <Tap onPress={menus.alerts} accessibilityRole="button" hitSlop={6}
      accessibilityLabel={bell ? `Notifications, ${bell} new` : "Notifications"}
      style={({ pressed }) => ({ ...roundKey(b), opacity: pressed ? 0.7 : 1 })}>
      <Bell size={19} color={b.textPrimary} />
      {bell > 0 ? (
        <View style={{ position: "absolute", top: -3, right: -3, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4,
          backgroundColor: b.danger, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: b.surface }}>
          <Text style={{ color: "#fff", fontSize: 10, fontFamily: fonts.heading.semibold }}>{bell > 9 ? "9+" : bell}</Text>
        </View>
      ) : null}
    </Tap>
  );
}

export function TopHeader({ navigation, options, route, back }: NativeStackHeaderProps) {
  const b = useBrand();
  const { currentUser } = useAuth();
  const menus = useShellMenus();
  const photo = useMyPhoto();
  const setupSections = useSetupSections();
  const setupOnTab = route.name === "CRM" && setupSections.length > 0;
  const title = typeof options.title === "string" ? options.title : route.name;
  const round = roundKey(b);
  const glassBar = Platform.OS === "web"
    ? ({ backdropFilter: "blur(24px) saturate(185%)", WebkitBackdropFilter: "blur(24px) saturate(185%)" } as Record<string, string>)
    : undefined;
  return (
    <View style={[{ borderBottomWidth: 1, borderBottomColor: b.border, backgroundColor: b.chrome }, glassBar as never]}>
      <SafeAreaView edges={["top"]} style={{ backgroundColor: "transparent" }}>
        <View style={{ width: "100%", maxWidth: 680, alignSelf: "center", flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 10, minHeight: 58 }}>
          {back ? (
            <Tap onPress={() => navigation.goBack()} hitSlop={10} accessibilityLabel="Back" style={round}>
              <ChevronLeft size={20} color={b.textPrimary} />
            </Tap>
          ) : (
            <Image source={require("../../assets/branding/Civilier.png")} style={{ width: 30, height: 30 }} resizeMode="contain" />
          )}
          <Text numberOfLines={1} style={{ flex: 1, fontSize: 18, fontFamily: fonts.heading.semibold, color: b.textPrimary, letterSpacing: -0.3 }}>{title}</Text>
          {setupOnTab ? (
            <Tap onPress={menus.setup} accessibilityRole="button" accessibilityLabel="Open CRM setup" hitSlop={6}
              style={({ pressed }) => ({
                flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 11, height: 36, borderRadius: 18,
                backgroundColor: b.accentSoft, borderWidth: 1, borderColor: b.accentBorder, opacity: pressed ? 0.75 : 1,
              })}>
              <SlidersHorizontal size={14} color={b.accent} />
              <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.accent }}>Setup</Text>
            </Tap>
          ) : null}
          <BellKey />
          <Tap onPress={() => menus.account()} accessibilityRole="button" accessibilityLabel="Open account menu" hitSlop={6}
            style={({ pressed }) => ({ borderRadius: 20, opacity: pressed ? 0.8 : 1 })}>
            <AccentAvatar text={initialsOf(currentUser?.name)} uri={photo} />
          </Tap>
        </View>
      </SafeAreaView>
    </View>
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
  const fill = !blurs ? (b.isDark ? "#0D142C" : "#FFFFFF") : b.isDark ? "rgba(17,25,54,0.66)" : "rgba(250,252,255,0.74)";
  return (
    <View style={{ ...material.panel, borderRadius: radius, overflow: "hidden", backgroundColor: fill }}>
      {Platform.OS !== "web" ? (
        <BlurView intensity={70} tint={b.isDark ? "dark" : "light"} blurMethod="dimezisBlurViewSdk31Plus" blurTarget={target}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
      ) : null}
      <View>
        {b.isDark ? (
          <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, height: 1, backgroundColor: "rgba(255,255,255,0.16)" }} />
        ) : null}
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
  const rows: { key: string; label: string; icon: LucideIcon; grad: readonly [string, string]; onPress: () => void }[] = [
    { key: "profile", label: "My profile", icon: UserRound, grad: ["#38BDF8", "#2563EB"], onPress: () => go("Profile") },
    { key: "settings", label: "Settings", icon: Settings, grad: ["#818CF8", "#6366F1"], onPress: () => go("Settings") },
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
                <LinearGradient colors={it.grad} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
                  style={{ width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" }}>
                  <it.icon size={16} color="#FFFFFF" />
                </LinearGradient>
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

const NAV_MENU_STYLE: Record<string, { tone: string; grad: readonly [string, string] }> = {
  "customer-360":         { tone: "#0EA5E9", grad: ["#38BDF8", "#2563EB"] },
  "service-tickets":      { tone: "#EC4899", grad: ["#F472B6", "#E11D48"] },
  "construction-updates": { tone: "#10B981", grad: ["#34D399", "#059669"] },
};

/** The tab bar's Menu: macOS/iOS Control Center style frosted sheet with clean inset surfaces and minimal hairline hierarchy. */
function NavMenuSheet({ open, onClose, target }: { open: boolean; onClose: () => void; target: RefObject<ComponentRef<typeof View> | null> }) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { canAccessPage } = useAuth();
  const waiting = useApprovalsWaiting();
  const { t, shown } = usePopup(open, onClose);
  if (!shown) return null;

  const hasApprovals = canAccessPage("approval-inbox");
  const modules = MENU_LISTS
    .map((k) => registerByKey(k)!)
    .filter((r) => r.pages.some((p) => canAccessPage(p)))
    .map((r) => ({
      key: r.key,
      label: r.label,
      sub: r.about,
      icon: r.icon,
      style: NAV_MENU_STYLE[r.key] ?? { tone: b.accent, grad: [b.accentGradient[0], b.accentGradient[1]] as const },
      open: () => navigate("CrmRegister", { register: r.key }),
    }));

  const wide = width >= 540;
  // Sits cleanly above the floating capsule dock (MainStack.tsx: 68 tall, lifted by the safe area + 6).
  const bottom = Math.max(insets.bottom, 10) + 6 + 68 + 12;
  const urgentGrad = (waiting > 0 ? ["#F59E0B", "#EA580C"] : [b.accentGradient[0], b.accentGradient[2]]) as readonly [string, string];
  const tileBg = b.isDark ? "rgba(255,255,255,0.045)" : "#F8FAFC";
  const tileBorder = b.isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.07)";

  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
      <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, ...material.scrim, opacity: t }}>
        <Tap style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close menu" />
      </Animated.View>
      <View pointerEvents="box-none" style={{ position: "absolute", left: 16, right: 16, bottom, alignItems: "center" }}>
        <Animated.View style={{
          width: "100%", maxWidth: 680, opacity: t,
          transform: [
            { translateY: t.interpolate({ inputRange: [0, 1], outputRange: [20, 0] }) },
            { scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) },
          ],
          borderRadius: 26,
        }}>
          <Glass target={target} radius={26}>
            {/* Subtle iOS sheet grabber + clean Apple-style header */}
            <View style={{ alignItems: "center", paddingTop: 9 }}>
              <View style={{ width: 34, height: 3.5, borderRadius: 2, backgroundColor: b.isDark ? "rgba(255,255,255,0.18)" : "rgba(15,23,42,0.14)" }} />
            </View>
            <View style={{
              flexDirection: "row", alignItems: "center", justifyContent: "space-between",
              paddingHorizontal: 18, paddingTop: 8, paddingBottom: 13,
              borderBottomWidth: 1, borderBottomColor: b.border,
            }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary, letterSpacing: -0.3 }}>
                  Quick Menu
                </Text>
                <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary, marginTop: 1 }}>
                  Approvals & CRM workspaces
                </Text>
              </View>
              <Tap onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close menu"
                style={({ pressed }) => ({
                  width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center",
                  backgroundColor: b.isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.06)",
                  opacity: pressed ? 0.65 : 1,
                })}>
                <X size={15} color={b.textSecondary} />
              </Tap>
            </View>

            <View style={{ padding: 14, gap: 10 }}>
              {/* Featured Approval Inbox card */}
              {hasApprovals ? (
                <Tap
                  onPress={() => { onClose(); navigate("Approvals"); }}
                  accessibilityRole="menuitem"
                  accessibilityLabel="Approval Inbox"
                  style={({ pressed }) => ({
                    flexDirection: "row", alignItems: "center", gap: 13,
                    paddingHorizontal: 14, paddingVertical: 13, borderRadius: 18,
                    backgroundColor: tileBg,
                    borderWidth: 1,
                    borderColor: waiting > 0 ? (b.isDark ? "rgba(245,158,11,0.28)" : "rgba(245,158,11,0.25)") : tileBorder,
                    opacity: pressed ? 0.78 : 1,
                    transform: [{ scale: pressed ? 0.992 : 1 }],
                  })}
                >
                  <LinearGradient
                    colors={urgentGrad}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={{ width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" }}
                  >
                    <Inbox size={19} color="#FFFFFF" />
                  </LinearGradient>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary, letterSpacing: -0.2 }}>
                      Approval Inbox
                    </Text>
                    <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                      {waiting ? `${waiting} request${waiting === 1 ? "" : "s"} awaiting your decision` : "All caught up · nothing pending"}
                    </Text>
                  </View>
                  {waiting > 0 ? (
                    <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: "rgba(245,158,11,0.16)" }}>
                      <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: "#F59E0B", fontVariant: ["tabular-nums"] }}>
                        {waiting > 99 ? "99+" : waiting} pending
                      </Text>
                    </View>
                  ) : null}
                  <ChevronRight size={16} color={b.textFaint} />
                </Tap>
              ) : null}

              {/* Quiet Apple-style Bento tiles */}
              {modules.length > 0 ? (
                <View style={{ flexDirection: wide ? "row" : "column", gap: 9 }}>
                  {modules.map((m) => (
                    <Tap
                      key={m.key}
                      onPress={() => { onClose(); m.open(); }}
                      accessibilityRole="menuitem"
                      accessibilityLabel={m.label}
                      style={({ pressed }) => ({
                        ...(wide ? { flex: 1, padding: 14, gap: 12, justifyContent: "space-between", minHeight: 112 } : { flexDirection: "row", alignItems: "center", gap: 13, paddingHorizontal: 14, paddingVertical: 12 }),
                        borderRadius: 18,
                        backgroundColor: tileBg,
                        borderWidth: 1,
                        borderColor: tileBorder,
                        opacity: pressed ? 0.76 : 1,
                        transform: [{ scale: pressed ? 0.985 : 1 }],
                      })}
                    >
                      {wide ? (
                        <>
                          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                            <LinearGradient
                              colors={m.style.grad}
                              start={{ x: 0, y: 0 }}
                              end={{ x: 1, y: 1 }}
                              style={{ width: 38, height: 38, borderRadius: 11, alignItems: "center", justifyContent: "center" }}
                            >
                              <m.icon size={18} color="#FFFFFF" />
                            </LinearGradient>
                            <ChevronRight size={15} color={b.textFaint} />
                          </View>
                          <View style={{ gap: 2 }}>
                            <Text numberOfLines={1} style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, letterSpacing: -0.2 }}>
                              {m.label}
                            </Text>
                            <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 16, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                              {m.sub}
                            </Text>
                          </View>
                        </>
                      ) : (
                        <>
                          <LinearGradient
                            colors={m.style.grad}
                            start={{ x: 0, y: 0 }}
                            end={{ x: 1, y: 1 }}
                            style={{ width: 38, height: 38, borderRadius: 11, alignItems: "center", justifyContent: "center" }}
                          >
                            <m.icon size={18} color="#FFFFFF" />
                          </LinearGradient>
                          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{m.label}</Text>
                            <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{m.sub}</Text>
                          </View>
                          <ChevronRight size={16} color={b.textFaint} />
                        </>
                      )}
                    </Tap>
                  ))}
                </View>
              ) : null}
            </View>

            {/* Compact macOS Spotlight footer action */}
            <Tap
              onPress={() => { onClose(); navigate("Tabs" as never, { screen: "CRM" } as never); }}
              accessibilityRole="menuitem"
              style={({ pressed }) => ({
                flexDirection: "row", alignItems: "center", justifyContent: "space-between",
                paddingHorizontal: 18, paddingVertical: 11,
                borderTopWidth: 1, borderTopColor: b.border,
                backgroundColor: pressed ? b.surfaceGlass : "transparent",
              })}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Compass size={15} color={b.accent} />
                <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Browse all CRM registers & setup</Text>
              </View>
              <ChevronRight size={15} color={b.textSecondary} />
            </Tap>
          </Glass>
        </Animated.View>
      </View>
    </View>
  );
}

/** The CRM tab's Setup drawer: slides in from the left over frosted glass, the web's CRM Setup menu by section. */
function SetupDrawer({ open, onClose, target }: { open: boolean; onClose: () => void; target: RefObject<ComponentRef<typeof View> | null> }) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const sections = useSetupSections();
  const [query, setQuery] = useState("");
  const { t, shown } = usePopup(open, onClose);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  if (!shown) return null;
  const w = Math.min(360, width * 0.88);
  const totalCount = sections.reduce((n, s) => n + s.rows.length, 0);

  const needle = query.trim().toLowerCase();
  const filteredSections = sections.map((s) => ({
    title: s.title,
    rows: s.rows.filter((r) => !needle || `${r.label} ${r.about} ${s.title}`.toLowerCase().includes(needle)),
  })).filter((s) => s.rows.length);

  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
      <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, ...material.scrim, opacity: t }}>
        <Tap style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close setup" />
      </Animated.View>
      <Animated.View style={{
        position: "absolute", top: 0, bottom: 0, left: 0, width: w,
        transform: [{ translateX: t.interpolate({ inputRange: [0, 1], outputRange: [-w, 0] }) }],
        shadowColor: "#000", shadowOpacity: 0.45, shadowRadius: 28, shadowOffset: { width: 10, height: 0 }, elevation: 20,
      }}>
        <View style={{ flex: 1, borderTopRightRadius: 28, borderBottomRightRadius: 28, overflow: "hidden" }}>
          <BlurView intensity={65} tint={b.isDark ? "dark" : "light"} blurMethod="dimezisBlurViewSdk31Plus" blurTarget={target}
            style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
          <View style={{ flex: 1, backgroundColor: b.isDark ? "rgba(12,18,36,0.98)" : "rgba(255,255,255,0.98)" }}>
            
            {/* Header Hero */}
            <LinearGradient colors={[b.heroFrom, b.heroMid, b.heroTo]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
              style={{ paddingTop: insets.top + 16, paddingHorizontal: 20, paddingBottom: 18 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: "rgba(255,255,255,0.18)", alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(255,255,255,0.25)" }}>
                  <Settings2 size={22} color="#FFFFFF" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 20, fontFamily: fonts.heading.semibold, color: "#FFFFFF", letterSpacing: -0.3 }}>CRM Setup</Text>
                  <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: "rgba(255,255,255,0.72)", marginTop: 1 }}>Masters & Configuration</Text>
                </View>
                <Tap onPress={onClose} hitSlop={10} accessibilityLabel="Close setup"
                  style={({ pressed }) => ({ width: 34, height: 34, borderRadius: 17, backgroundColor: "rgba(255,255,255,0.16)", alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}>
                  <X size={17} color="#FFFFFF" />
                </Tap>
              </View>

              {/* Stats badges */}
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 14 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.15)" }}>
                  <Sparkles size={11} color="#FFFFFF" />
                  <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: "#FFFFFF" }}>{sections.length} Sections</Text>
                </View>
                <View style={{ paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.15)" }}>
                  <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: "#FFFFFF" }}>{totalCount} Masters</Text>
                </View>
                <View style={{ paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.15)" }}>
                  <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: "#FFFFFF" }}>Inline CRUD</Text>
                </View>
              </View>
            </LinearGradient>

            {/* Live Search Bar */}
            <View style={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 8 }}>
              <View style={{
                flexDirection: "row", alignItems: "center", gap: 9, height: 42, paddingHorizontal: 12,
                borderRadius: 14, backgroundColor: b.isDark ? "rgba(255,255,255,0.06)" : "#F1F2F6",
                borderWidth: 1, borderColor: b.border,
              }}>
                <Search size={16} color={b.textFaint} />
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Filter masters, rates, plans..."
                  placeholderTextColor={b.textFaint}
                  style={{ flex: 1, fontSize: 13.5, fontFamily: fonts.body.regular, color: b.textPrimary, padding: 0 }}
                  returnKeyType="search"
                  autoCorrect={false}
                />
                {query ? (
                  <Tap onPress={() => setQuery("")} hitSlop={8} accessibilityLabel="Clear search">
                    <X size={15} color={b.textSecondary} />
                  </Tap>
                ) : null}
              </View>
            </View>

            {/* Scrollable list */}
            <ScrollView
              contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 6, paddingBottom: insets.bottom + 24, gap: 14 }}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              {filteredSections.map((s) => (
                <View key={s.title} style={{ gap: 7 }}>
                  {/* Section Title & count */}
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 4 }}>
                    <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: b.textFaint, letterSpacing: 0.8, textTransform: "uppercase" }}>
                      {s.title}
                    </Text>
                    <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: b.textFaint }}>
                      {s.rows.length}
                    </Text>
                  </View>

                  {/* Grouped card */}
                  <View style={{
                    borderRadius: 18,
                    backgroundColor: b.isDark ? "rgba(255,255,255,0.035)" : "#FFFFFF",
                    borderWidth: 1,
                    borderColor: b.border,
                    overflow: "hidden",
                  }}>
                    {s.rows.map((r, i) => {
                      const theme = SETUP_THEMES[r.key] ?? { tint: b.accent, bgLight: b.accentSoft, bgDark: b.accentSoft };
                      const iconBg = b.isDark ? theme.bgDark : theme.bgLight;
                      return (
                        <Tap
                          key={r.key}
                          onPress={() => { onClose(); r.open(); }}
                          accessibilityRole="menuitem"
                          accessibilityLabel={r.label}
                          style={({ pressed }) => ({
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 12,
                            paddingHorizontal: 12,
                            paddingVertical: 11,
                            backgroundColor: pressed ? b.surfaceGlass : "transparent",
                            borderTopWidth: i ? 1 : 0,
                            borderTopColor: b.border,
                          })}
                        >
                          {/* Themed Icon Squircle */}
                          <View style={{
                            width: 38,
                            height: 38,
                            borderRadius: 12,
                            backgroundColor: iconBg,
                            alignItems: "center",
                            justifyContent: "center",
                          }}>
                            <r.icon size={19} color={theme.tint} />
                          </View>

                          {/* Label & About */}
                          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                            <Text numberOfLines={1} style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
                              {r.label}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                              {r.about}
                            </Text>
                          </View>

                          {/* Tag & Action Icon */}
                          {r.web ? (
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 8, backgroundColor: b.isDark ? "rgba(255,255,255,0.07)" : "rgba(0,0,0,0.04)" }}>
                              <ExternalLink size={12} color={b.textSecondary} />
                              <Text style={{ fontSize: 10.5, fontFamily: fonts.heading.semibold, color: b.textSecondary }}>WEB</Text>
                            </View>
                          ) : (
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                              <ChevronRight size={16} color={b.textFaint} />
                            </View>
                          )}
                        </Tap>
                      );
                    })}
                  </View>
                </View>
              ))}

              {/* Empty state when searching */}
              {needle && filteredSections.length === 0 ? (
                <View style={{ alignItems: "center", justifyContent: "center", paddingVertical: 36, gap: 10 }}>
                  <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: b.surfaceGlass, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: b.border }}>
                    <Search size={22} color={b.textFaint} />
                  </View>
                  <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>No setup masters found</Text>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary, textAlign: "center", paddingHorizontal: 20 }}>
                    No setup item matches "{query.trim()}". Try searching for units, blocks, rates, gst, or brokerage.
                  </Text>
                  <Tap onPress={() => setQuery("")} hitSlop={6} style={{ marginTop: 6, paddingHorizontal: 14, paddingVertical: 7, borderRadius: 12, backgroundColor: b.accentSoft }}>
                    <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.accent }}>Clear filter</Text>
                  </Tap>
                </View>
              ) : null}

              {/* Informative footer card */}
              <View style={{
                flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 14,
                backgroundColor: b.isDark ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.02)",
                borderWidth: 1, borderColor: b.border, marginTop: 4,
              }}>
                <Info size={16} color={b.textFaint} />
                <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                  Tap any master to view records or make inline changes. Web tools launch in your mobile browser.
                </Text>
              </View>
            </ScrollView>
          </View>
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
