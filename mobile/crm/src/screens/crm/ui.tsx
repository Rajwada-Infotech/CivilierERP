// The kit every Civilier CRM screen is built from — Civilier Home's (mobile/maintenance src/customer/ui.tsx), so the
// two apps look and feel the same: depth by tone, not outlines (cards a step lighter than the page); the accent spent
// on what matters (the main figure, the one primary key, the current step); sentence-case titles, large figures,
// 44 px+ touch targets. Colours come from the theme (useBrand), so light / dark and the accent the person picks
// (More → Appearance) apply everywhere. Plus the CRM's own helpers: money and dates as the web CRM prints them, and
// the buyer's Call / WhatsApp keys.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator, Alert, Animated, Image, Linking, Modal, Platform, Pressable, RefreshControl, ScrollView, Text, TextInput, View,
  type GestureResponderEvent, type PressableProps, type ScrollViewInstance, type StyleProp, type ViewStyle,
} from "react-native";
import Svg, { Circle } from "react-native-svg";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChevronRight, MessageCircle, Phone, Plus, Search, X, type LucideIcon } from "lucide-react-native";
import { GlassBackdropLayer } from "@/components/GlassBackgroundPattern";
import { KeyboardAvoid, KeyboardScrollView } from "@/components/KeyboardAvoid";
import { material } from "@/theme/colors";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { formatINR } from "@/utils/formatCurrency";

/** The accent the person picked (More → Appearance), live — see theme/colors.ts `accent`. */
export { accent as CRM } from "@/theme/colors";

/** Text / icons on a solid accent fill. */
export const ON_ACCENT = "#FFFFFF";
/** Room left under a tab's page for the floating tab bar (MainStack.tsx). */
export const TAB_BAR_CLEARANCE = 112;

/** Apple iOS HIG dark semantic system tones across CRM domains. */
export const DOMAIN_TONE = {
  sales: "#0A84FF",
  units: "#5E5CE6",
  finance: "#30D158",
  legal: "#BF5AF2",
  urgent: "#FF9F0A",
  afterSales: "#FF375F",
  resale: "#64D2FF",
} as const;

export function domainTone(group?: string, key?: string): string {
  if (key === "approvals" || key === "sent-back" || key === "cancellations") return DOMAIN_TONE.urgent;
  if (key === "demands" || key === "money-receipts" || key === "invoices") return DOMAIN_TONE.finance;
  if (key === "agreements" || key === "sales-deed") return DOMAIN_TONE.legal;
  if (key === "unit-matrix" || key === "parking-matrix") return DOMAIN_TONE.units;
  switch (group) {
    case "Finance": return DOMAIN_TONE.finance;
    case "Legal & Possession": return DOMAIN_TONE.legal;
    case "Units & Parking": return DOMAIN_TONE.units;
    case "After-Sales": return DOMAIN_TONE.afterSales;
    case "Resale": return DOMAIN_TONE.resale;
    case "Brokerage": return "#EAB308";
    default: return DOMAIN_TONE.sales;
  }
}

// ── Formatting ───────────────────────────────────────────────────────────────
/** 05 Nov 2026 — the web CRM's date (CrmPossession.tsx fmtDate). A date the server sends already written out
 * ("Thu Nov 19", the booking journey) is shown as it is — read as a date it would lose its year. */
export const fmtDate = (d?: string | null) =>
  !d ? "—" : /^\d{4}-\d{2}-\d{2}/.test(d) ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : d;

/** Rupees to the paisa when there are paise, else whole rupees. */
/** The web's rupees-and-paise check (CrmPaymentMilestones.tsx isMoneyAmount): a number with at most two decimals. */
export const isMoneyAmount = (v: unknown) => { const a = Number(v); return Number.isFinite(a) && Math.abs(a * 100 - Math.round(a * 100)) < 1e-7; };
export const money = (v: unknown) => {
  const n = Number(v) || 0;
  return formatINR(n, { decimals: Number.isInteger(n) ? 0 : 2 });
};

/** Text parts joined with " · "; empty parts (and the 0 / false a `flag && text` part gives) are left out. */
export const joinDot = (...parts: unknown[]) =>
  parts.filter((p) => (typeof p === "string" && p.trim() !== "") || (typeof p === "number" && p !== 0)).join(" · ");

/** A status code read as words: "PartiallyApplied" → "Partially Applied". */
export const words = (s?: string | null) => (s ? s.replace(/([a-z])([A-Z])/g, "$1 $2") : "");

// ── Tap ──────────────────────────────────────────────────────────────────────
/** A Pressable whose `style` may be a function of `{ pressed }` and still works on a phone (NativeWind drops a
 * function style on native Pressables). Tap tracks "pressed" itself and always hands Pressable a plain style. */
type TapStyle = StyleProp<ViewStyle> | ((state: { pressed: boolean }) => StyleProp<ViewStyle>);
export function Tap({ style, onPressIn, onPressOut, ...rest }: Omit<PressableProps, "style"> & { style?: TapStyle }) {
  const [pressed, setPressed] = useState(false);
  return (
    <Pressable
      {...rest}
      onPressIn={(e: GestureResponderEvent) => { setPressed(true); onPressIn?.(e); }}
      onPressOut={(e: GestureResponderEvent) => { setPressed(false); onPressOut?.(e); }}
      style={typeof style === "function" ? style({ pressed }) : style}
    />
  );
}

// ── Glass & Ambient Mesh ──────────────────────────────────────────────────────
/** CSS backdrop-filter glass blur + specular smoothness on web. */
export function webGlassStyle(blurPx = 24, sat = 210): ViewStyle | undefined {
  if (Platform.OS !== "web") return undefined;
  return {
    backdropFilter: `blur(${blurPx}px) saturate(${sat}%)`,
    WebkitBackdropFilter: `blur(${blurPx}px) saturate(${sat}%)`,
    transition: "background-color 240ms cubic-bezier(0.22,1,0.36,1), border-color 240ms ease, box-shadow 240ms ease",
  } as unknown as ViewStyle;
}

/** Every page's back: the soft colour the glass cards let through (MainStack.tsx screenLayout), so no page paints its own.
 * Solid underneath: a tab left open stays mounted behind the one on show. */
export function GlassScreen({ children }: { children: ReactNode }) {
  const b = useBrand();
  return (
    <KeyboardAvoid style={{ flex: 1, backgroundColor: b.surface }}>
      <AmbientBackdrop />
      {children}
    </KeyboardAvoid>
  );
}

/** Architectural wallpaper & optical refraction canvas for iOS Liquid Glass (`b.glass === true`). */
export function AmbientBackdrop() {
  const b = useBrand();
  if (!b.glass) return null;
  const secondary = b.isGradient ? b.accentSecondary : "#5E5CE6";
  return (
    <View
      pointerEvents="none"
      style={
        Platform.OS === "web"
          ? ({ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, zIndex: 0 } as unknown as ViewStyle)
          : { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }
      }
    >
      <GlassBackdropLayer
        pattern={b.glassPattern}
        opacity={b.glassOpacity}
        isDark={b.isDark}
        accent={b.accent}
        secondary={secondary}
        uid="main"
      />
    </View>
  );
}

// ── Page and cards ───────────────────────────────────────────────────────────
/** A scrolling page: obsidian/ice ambient aurora behind frosted glass cards. `tab` leaves room for the tab bar. */
export function Page({ children, onRefresh, tab, gap = 0 }: { children: ReactNode; onRefresh?: () => Promise<unknown>; tab?: boolean; gap?: number }) {
  const b = useBrand();
  const [busy, setBusy] = useState(false);
  return (
    <View style={{ flex: 1 }}>
      <KeyboardScrollView
        style={{ flex: 1, backgroundColor: "transparent" }}
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingTop: 14, paddingBottom: tab ? TAB_BAR_CLEARANCE : 36, gap }}
        showsVerticalScrollIndicator={false}
        refreshControl={onRefresh ? (
          <RefreshControl refreshing={busy} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard}
            onRefresh={async () => { setBusy(true); try { await onRefresh(); } finally { setBusy(false); } }} />
        ) : undefined}
      >
        {children}
      </KeyboardScrollView>
    </View>
  );
}

/** A card's Apple Liquid Glass surface, shared so hand-built cards match the kit everywhere. */
export function useCardStyle() {
  return { borderRadius: 22, ...material.card };
}

/** Inside this, a Section lies straight on the page instead of in a card (a page split into tabs). */
export const FlatSections = createContext(false);

/** A titled card (the old CRM "section"): an optional icon chip, the title, something on the right, then the rows. */
export function Section({ title, icon: Icon, right, children }: { title: string; icon?: LucideIcon; right?: ReactNode; children: ReactNode }) {
  const b = useBrand();
  const card = useCardStyle();
  if (useContext(FlatSections)) {
    return (
      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 26 }}>
          <Text style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 15.5, letterSpacing: -0.3, color: b.textPrimary }}>{title}</Text>
          {right}
        </View>
        <View>{children}</View>
      </View>
    );
  }
  return (
    <View style={[card, { marginBottom: 12 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingTop: 16 }}>
        {Icon ? (
          <View style={{ width: 30, height: 30, borderRadius: 10, backgroundColor: b.accentSoft, alignItems: "center", justifyContent: "center" }}>
            <Icon size={16} color={b.accent} />
          </View>
        ) : null}
        <Text style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 16, letterSpacing: -0.2, color: b.textPrimary }}>{title}</Text>
        {right}
      </View>
      <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 }}>{children}</View>
    </View>
  );
}

/** A round key in a page's title row (Back, Search, Filter…); `count` marks it on. */
export function RoundKey({ icon: Icon, label, onPress, count = 0 }: { icon: LucideIcon; label: string; onPress: () => void; count?: number }) {
  const b = useBrand();
  return (
    <Tap onPress={onPress} accessibilityRole="button" accessibilityLabel={count ? `${label}, ${count} on` : label} hitSlop={5}
      style={({ pressed }) => [{
        width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center",
        backgroundColor: count ? b.accentSoft : b.surfaceCard,
        borderWidth: 1,
        borderColor: count ? b.accentBorder : b.border,
        ...(b.glass ? {
          boxShadow: b.isDark
            ? "0px 4px 14px rgba(0,0,0,0.35), inset 0px 1.5px 0px rgba(255,255,255,0.22)"
            : "0px 4px 14px rgba(15,23,42,0.06), inset 0px 1.5px 0px rgba(255,255,255,0.95)",
        } : {}),
        opacity: pressed ? 0.72 : 1,
        transform: [{ scale: pressed ? 0.93 : 1 }],
      }, b.glass ? webGlassStyle(24, 210) : undefined]}>
      <Icon size={18} color={count ? b.accent : b.textPrimary} />
    </Tap>
  );
}

/** A main page's large title; it shrinks (`small`) once the page is scrolled. */
export function PageTitle({ title, small }: { title: string; small: boolean }) {
  const b = useBrand();
  const size = useRef(new Animated.Value(0)).current;
  useEffect(() => { Animated.timing(size, { toValue: small ? 1 : 0, duration: 180, useNativeDriver: false }).start(); }, [small, size]);
  // A long name takes two lines rather than being cut off.
  if (title.length >= 14 && title.includes(" ")) {
    return <Text numberOfLines={2} accessibilityRole="header" style={{ flex: 1, minWidth: 0, paddingLeft: 2, fontSize: 18, lineHeight: 22, fontFamily: fonts.heading.semibold, letterSpacing: -0.5, color: b.textPrimary }}>{title}</Text>;
  }
  return (
    <Animated.Text numberOfLines={1} accessibilityRole="header" style={{ flex: 1, paddingLeft: 2, fontFamily: fonts.heading.semibold, letterSpacing: -0.6, color: b.textPrimary,
      fontSize: size.interpolate({ inputRange: [0, 1], outputRange: [25, 19] }) }}>{title}</Animated.Text>
  );
}

/** A Spotlight-style frosted glass search pill; with `onClear` a cross at its end. */
export function SearchField({ value, onChangeText, placeholder, autoFocus, onClear }: { value: string; onChangeText: (v: string) => void; placeholder?: string; autoFocus?: boolean; onClear?: () => void }) {
  const b = useBrand();
  return (
    <View style={[{
      height: 44, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 15, borderRadius: 22,
      backgroundColor: b.surfaceCard,
      borderWidth: 1,
      borderColor: b.border,
      ...(b.glass ? {
        boxShadow: b.isDark
          ? "0px 6px 20px rgba(0,0,0,0.34), inset 0px 1.5px 0px rgba(255,255,255,0.20)"
          : "0px 6px 18px rgba(15,23,42,0.06), inset 0px 1.5px 0px rgba(255,255,255,0.96)",
      } : {}),
    }, b.glass ? webGlassStyle(24, 210) : undefined]}>
      <Search size={17} color={b.textSecondary} />
      <TextInput value={value} onChangeText={onChangeText} autoFocus={autoFocus} autoCorrect={false} returnKeyType="search"
        placeholder={placeholder} placeholderTextColor={b.textFaint}
        style={{ flex: 1, minWidth: 0, height: 42, paddingVertical: 0, fontSize: 15, fontFamily: fonts.body.regular, color: b.textPrimary }} />
      {onClear ? <Tap onPress={onClear} hitSlop={12} accessibilityRole="button" accessibilityLabel={autoFocus ? "Close search" : "Clear search"}><X size={17} color={b.textSecondary} /></Tap> : null}
    </View>
  );
}

/** The page's "new" key by the thumb; only its + shows while `small` (the page is scrolled). */
export function FloatingKey({ label, small, onPress, bottom }: { label: string; small: boolean; onPress: () => void; bottom: number }) {
  const b = useBrand();
  return (
    <Tap onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => ({ position: "absolute", right: 16, bottom, borderRadius: 27, overflow: "hidden", opacity: pressed ? 0.88 : 1,
        backgroundColor: b.accent, height: 54, minWidth: 54,
        transform: [{ scale: pressed ? 0.96 : 1 }], shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 12, shadowOffset: { width: 0, height: 5 }, elevation: 6 })}>
      <LinearGradient
        colors={b.isGradient ? [...b.accentGradient] : [b.accent, b.accent]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={{ flex: 1, paddingHorizontal: small ? 0 : 20, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 }}
      >
        <Plus size={22} color={b.accentInk} />
        {small ? null : <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.accentInk }}>{label}</Text>}
      </LinearGradient>
    </Tap>
  );
}

/** A row of tabs under a page's title: the open one underlined in the accent, a count beside a name. */
export function Tabs({ tabs, value, onChange }: { tabs: { key: string; label: string; count?: number }[]; value: string; onChange: (key: string) => void }) {
  const b = useBrand();
  // The open tab stays in view when the strip is wider than the screen.
  const strip = useRef<ScrollViewInstance>(null);
  const lefts = useRef<Record<string, number>>({});
  useEffect(() => { if (lefts.current[value] != null) strip.current?.scrollTo({ x: Math.max(0, lefts.current[value] - 60), animated: true }); }, [value]);
  return (
    <KeyboardScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 18, gap: 22 }}>
      {tabs.map((t) => {
        const on = t.key === value;
        return (
          <Tap key={t.key} onLayout={(e) => { lefts.current[t.key] = e.nativeEvent.layout.x; }} onPress={() => onChange(t.key)} accessibilityRole="tab" accessibilityState={{ selected: on }}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 46, borderBottomWidth: 2.5, borderBottomColor: on ? b.accent : "transparent" }}>
            <Text style={{ fontSize: 14, fontFamily: on ? fonts.body.semibold : fonts.body.medium, color: on ? b.textPrimary : b.textSecondary }}>{t.label}</Text>
            {t.count != null ? <Text style={{ fontSize: 13, fontFamily: fonts.body.semibold, color: on ? b.accent : b.textSecondary, fontVariant: ["tabular-nums"] }}>{t.count}</Text> : null}
          </Tap>
        );
      })}
    </KeyboardScrollView>
  );
}

/** Apple-style blurred bottom sheet modal centered at maxWidth 680 across all screens. */
export function BottomSheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal enabled={open} extraOffset={12} style={{ flex: 1, justifyContent: "flex-end", alignItems: "center", ...material.scrim }}>
        <Pressable
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          onPress={onClose}
          accessibilityLabel="Close"
        />
        <View
          style={{
            width: "100%", maxWidth: 680, maxHeight: "92%",
            ...material.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28, borderBottomWidth: 0,
          }}
        >
          <View style={{ alignSelf: "center", width: 36, height: 3.5, borderRadius: 2, backgroundColor: b.isDark ? "rgba(255,255,255,0.18)" : "rgba(60,60,67,0.28)", marginTop: 10 }} />
          <View style={{
            flexDirection: "row", alignItems: "center", justifyContent: "space-between",
            paddingHorizontal: 20, paddingTop: 10, paddingBottom: 12,
            borderBottomWidth: 1, borderBottomColor: b.border,
          }}>
            <Text numberOfLines={1} style={{ flex: 1, fontSize: 17.5, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: b.textPrimary }}>
              {title}
            </Text>
            <Tap onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close"
              style={({ pressed }) => ({
                width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center",
                backgroundColor: b.surfaceGlass, opacity: pressed ? 0.65 : 1,
              })}>
              <X size={15} color={b.textSecondary} />
            </Tap>
          </View>
          <KeyboardScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 14, paddingBottom: Math.max(insets.bottom, 12) + 14 }}>
            {children}
          </KeyboardScrollView>
        </View>
      </KeyboardAvoid>
    </Modal>
  );
}

/** A title above free-standing content (tiles, a list of cards). */
export function Heading({ title, right }: { title: string; right?: ReactNode }) {
  const b = useBrand();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4, marginTop: 4 }}>
      <Text style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 17, letterSpacing: -0.2, color: b.textPrimary }}>{title}</Text>
      {right}
    </View>
  );
}

/** A label and its value on one line. */
/** A label and its value; `note` is the web band's small line under a figure (e.g. "Payable on this booking"). */
export function Kv({ label, value, strong, tone, note }: { label: string; value: ReactNode; strong?: boolean; tone?: string; note?: string }) {
  const b = useBrand();
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12, paddingVertical: 7 }}>
      <View>
        <Text style={{ fontSize: 13.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{label}</Text>
        {note ? <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textFaint }}>{note}</Text> : null}
      </View>
      <Text style={{ flexShrink: 1, flex: 1, textAlign: "right", fontSize: strong ? 15.5 : 14, fontFamily: strong ? fonts.heading.semibold : fonts.body.medium, color: tone || b.textPrimary, fontVariant: ["tabular-nums"] }}>
        {value === null || value === undefined || value === "" ? "—" : value}
      </Text>
    </View>
  );
}

/** A figure tile: a label, a large figure, a line under it. Tap it when it leads somewhere. */
export function Figure({ label, value, tone, sub, onPress }: { label: string; value: string; tone?: string; sub?: string; onPress?: () => void }) {
  const b = useBrand();
  const card = useCardStyle();
  const c = tone || b.accent;
  return (
    <Tap disabled={!onPress} onPress={onPress}
      style={({ pressed }) => [
        card,
        {
          flex: 1, borderRadius: 20, overflow: "hidden",
          opacity: pressed ? 0.80 : 1,
          transform: [{ scale: pressed && onPress ? 0.985 : 1 }],
        },
      ]}>
      <View style={{ flex: 1, padding: 14, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c }} />
          <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{label}</Text>
        </View>
        <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 19, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>{value}</Text>
        {sub ? <Text numberOfLines={3} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>{sub}</Text> : null}
      </View>
    </Tap>
  );
}

/** A row that opens something: an optional icon chip, a title and a line under it, something on the right. */
export function LinkRow({ title, sub, right, onPress, icon: Icon, tone }: {
  title: string; sub?: string; right?: ReactNode; onPress?: () => void;
  icon?: React.ComponentType<{ size?: number; color?: string }>; tone?: string;
}) {
  const b = useBrand();
  const c = tone || b.accent;
  return (
    <Tap disabled={!onPress} onPress={onPress}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 9, opacity: pressed ? 0.6 : 1 })}>
      {Icon ? (
        <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: `${c}24`, alignItems: "center", justifyContent: "center" }}>
          <Icon size={18} color={c} />
        </View>
      ) : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{title}</Text>
        {sub ? <Text numberOfLines={2} style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary }}>{sub}</Text> : null}
      </View>
      {right}
      {onPress ? <ChevronRight size={18} color={b.textFaint} /> : null}
    </Tap>
  );
}

/** A grouped list of places to go, like a phone's own Settings: icon chip, label, a line under it, a badge. */
export interface MenuItem { key: string; label: string; sub?: string; icon: LucideIcon; tint?: string; badge?: number; onPress: () => void }
export function MenuGroup({ items }: { items: MenuItem[] }) {
  const b = useBrand();
  const card = useCardStyle();
  return (
    <View style={[card, { overflow: "hidden" }]}>
      {items.map((m, i) => (
        <Tap key={m.key} onPress={m.onPress}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, minHeight: 62, backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
          <View style={{ width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: `${m.tint || b.accent}24` }}>
            <m.icon size={19} color={m.tint || b.accent} />
          </View>
          <View style={{ flex: 1, gap: 2, paddingVertical: 12, borderBottomWidth: i < items.length - 1 ? 1 : 0, borderBottomColor: b.border, alignSelf: "stretch", justifyContent: "center" }}>
            <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{m.label}</Text>
            {m.sub ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{m.sub}</Text> : null}
          </View>
          {m.badge ? (
            <View style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: b.danger, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: "#fff", fontFamily: fonts.heading.semibold, fontSize: 11.5 }}>{m.badge > 99 ? "99+" : m.badge}</Text>
            </View>
          ) : null}
          <ChevronRight size={18} color={b.textFaint} />
        </Tap>
      ))}
    </View>
  );
}

// ── Small parts ──────────────────────────────────────────────────────────────
export const Empty = ({ text }: { text: string }) => {
  const b = useBrand();
  return <Text style={{ fontSize: 13.5, fontFamily: fonts.body.regular, color: b.textSecondary, paddingVertical: 10 }}>{text}</Text>;
};

export function Muted({ children }: { children: ReactNode }) {
  const b = useBrand();
  return <Text style={{ fontSize: 13, lineHeight: 19, fontFamily: fonts.body.regular, color: b.textSecondary }}>{children}</Text>;
}

export function ErrorText({ error }: { error: unknown }) {
  const b = useBrand();
  return (
    <View style={{ borderRadius: 16, backgroundColor: b.dangerSoft, padding: 14 }}>
      <Text style={{ color: b.danger, fontFamily: fonts.body.medium, fontSize: 13.5 }}>{error instanceof Error ? error.message : String(error || "Couldn't load")}</Text>
    </View>
  );
}

export function Loading() {
  const b = useBrand();
  return (
    <View style={{ gap: 12 }}>
      <View style={{ height: 140, borderRadius: 22, backgroundColor: b.surfaceCard }} />
      <ActivityIndicator color={b.accent} style={{ paddingVertical: 12 }} />
    </View>
  );
}

/** A status's colours, from its meaning: done green, waiting amber, stopped red, closed grey. */
export function statusTone(b: ReturnType<typeof useBrand>, label: string) {
  const l = label.toLowerCase();
  return /cancel|void|closed|expired|inactive|not ready|unit ?changed|transferred|waived/.test(l) ? { bg: b.surfaceGlass, fg: b.textSecondary }
    : /overdue|reject|fail|bounce|disput|blocked|past sla|not reach|switched off/.test(l) ? { bg: b.dangerSoft, fg: b.danger }
    : /approved|confirmed|done|complet|registered|paid|resolved|welcomed|applied$|acknowledged|ready|converted/.test(l) ? { bg: b.successSoft, fg: b.success }
    : /pending|progress|due|open|draft|demanded|partial|unapplied|submitted|callback|voicemail|busy|not called|assigned|reopened|checklist|notice|handover/.test(l) ? { bg: b.warningSoft, fg: b.warning }
    : { bg: b.accentSoft, fg: b.accent };
}

/** A status as a soft pill, in its own colours (statusTone) or `tone`. */
export function Pill({ label, tone }: { label: string; tone?: string }) {
  const b = useBrand();
  // A named tone (green / amber / red) takes the brand's own colour; anything else is a colour.
  const named = tone === "green" ? b.success : tone === "amber" ? b.warning : tone === "red" ? b.danger : tone;
  const t = named ? { bg: `${named}24`, fg: named } : statusTone(b, label);
  return (
    <View style={{ maxWidth: "100%", borderRadius: 100, backgroundColor: t.bg, paddingHorizontal: 10, paddingVertical: 3.5, alignSelf: "flex-start" }}>
      <Text numberOfLines={1} style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: t.fg }}>{words(label)}</Text>
    </View>
  );
}

/** A thin progress bar. */
export function Bar({ pct, color }: { pct: number; color?: string }) {
  const b = useBrand();
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: b.surfaceGlass, overflow: "hidden" }}>
      <View style={{ height: "100%", width: `${Math.max(0, Math.min(100, pct))}%`, borderRadius: 3, backgroundColor: color || b.accent }} />
    </View>
  );
}

/** A share of a whole: cleared money green, money held for later violet. */
export interface Part { pct: number; color: string }
/** What each kind of money is drawn in, on rings and bars: received, on its way, still to come. */
export const MONEY_TONE = { received: "#30D158", held: "#0A84FF", left: "#3A3A3C" } as const;

/** Circular progress — one share (`pct`), or several end to end (`segments`). */
export function Ring({ pct, size = 96, stroke = 9, color, track, segments, children }: { segments?: Part[]; pct: number; size?: number; stroke?: number; color?: string; track?: string; children?: ReactNode }) {
  const b = useBrand();
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, pct));
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg width={size} height={size} style={{ position: "absolute", transform: [{ rotate: "-90deg" }] }}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={track || b.surfaceGlass} strokeWidth={stroke} fill="none" />
        {segments ? segments.map((s, i) => s.pct > 0 ? (
          <Circle key={i} cx={size / 2} cy={size / 2} r={r} stroke={s.color} strokeWidth={stroke} fill="none"
            strokeLinecap="round" strokeDasharray={`${(c * Math.min(100, s.pct)) / 100} ${c}`}
            strokeDashoffset={(-c * segments.slice(0, i).reduce((t, x) => t + x.pct, 0)) / 100} />
        ) : null) : (
          <Circle cx={size / 2} cy={size / 2} r={r} stroke={color || b.accent} strokeWidth={stroke} fill="none"
            strokeLinecap="round" strokeDasharray={`${c} ${c}`} strokeDashoffset={c * (1 - p / 100)} />
        )}
      </Svg>
      {children}
    </View>
  );
}

/** A person's photo (if uploaded) or initials in a round accent-gradient badge — the header, account menu, profile. */
export function AccentAvatar({ text, size = 40, uri }: { text: string; size?: number; uri?: string | null }) {
  const b = useBrand();
  if (uri) {
    return (
      <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2, borderWidth: 1.5, borderColor: b.accentBorder }} />
    );
  }
  if (b.isDark && !b.isGradient) {
    return (
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: "#2C2C2E", borderWidth: 1, borderColor: "rgba(60,60,67,0.36)", alignItems: "center", justifyContent: "center" }}>
        <Text style={{ color: b.textPrimary, fontSize: Math.round(size * 0.34), fontFamily: fonts.heading.semibold }}>{text}</Text>
      </View>
    );
  }
  return (
    <LinearGradient
      colors={b.isGradient ? [...b.accentGradient] : [b.accent, b.accent]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{ width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center" }}
    >
      <Text style={{ color: b.accentInk, fontSize: Math.round(size * 0.34), fontFamily: fonts.heading.semibold }}>{text}</Text>
    </LinearGradient>
  );
}

// ── Keys ─────────────────────────────────────────────────────────────────────
/** The page's main key (accent / gradient) or a quieter one (`kind="line"`). */
export function Button({ label, onPress, icon: Icon, kind = "solid", disabled, busy }: {
  label: string; onPress: () => void; icon?: LucideIcon; kind?: "solid" | "line"; disabled?: boolean; busy?: boolean;
}) {
  const b = useBrand();
  const solid = kind === "solid";
  const fg = solid ? b.accentInk : b.textPrimary;
  const inner = (
    <>
      {busy ? <ActivityIndicator size="small" color={fg} /> : Icon ? <Icon size={17} color={fg} /> : null}
      <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: fg }}>{label}</Text>
    </>
  );
  const row = { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, minHeight: 50, paddingVertical: 13, paddingHorizontal: 20 } as const;
  return (
    <Tap onPress={onPress} disabled={disabled || busy}
      style={({ pressed }) => ({
        borderRadius: 16, overflow: "hidden", backgroundColor: solid ? b.accent : b.surfaceGlass,
        opacity: disabled || busy ? 0.5 : pressed ? 0.85 : 1, transform: [{ scale: pressed ? 0.985 : 1 }],
        ...(solid ? { shadowColor: "#000000", shadowOpacity: b.isDark ? 0.32 : 0.14, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 3 } : {}),
      })}>
      {solid && b.isGradient ? (
        <LinearGradient colors={[...b.accentGradient]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={row}>{inner}</LinearGradient>
      ) : (
        <View style={row}>{inner}</View>
      )}
    </Tap>
  );
}

/** A key in a row of keys (Log welcome call, Pay…): the accent / gradient fill, or `outline` for the quieter ones. */
export function ActionKey({ label, icon: Icon, onPress, tone, outline, half }: {
  /** Two to a line, wrapping, for a row of up to four keys. */
  half?: boolean;
  label: string; icon?: React.ComponentType<{ size?: number; color?: string }>; onPress: () => void; tone?: string; outline?: boolean;
}) {
  const b = useBrand();
  const c = tone || b.accent;
  const solidInk = tone ? ON_ACCENT : b.accentInk;
  const useGrad = !outline && !tone && b.isGradient;
  const inner = (
    <>
      {Icon ? <Icon size={16} color={outline ? c : solidInk} /> : null}
      <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: outline ? c : solidInk }}>{label}</Text>
    </>
  );
  const row = { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, minHeight: 46, paddingHorizontal: 12 } as const;
  return (
    <Tap onPress={onPress}
      style={({ pressed }) => ({
        ...(half ? { flexGrow: 1, flexBasis: "40%" } : { flex: 1 }), borderRadius: 14, overflow: "hidden",
        backgroundColor: outline ? `${c}18` : c,
        borderWidth: outline ? 1 : 0, borderColor: `${c}30`,
        opacity: pressed ? 0.8 : 1, transform: [{ scale: pressed ? 0.985 : 1 }],
      })}>
      {useGrad ? (
        <LinearGradient colors={[...b.accentGradient]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={row}>{inner}</LinearGradient>
      ) : (
        <View style={row}>{inner}</View>
      )}
    </Tap>
  );
}

/** A soft banner that asks for something (approvals waiting, unread notifications): tap to open it. */
export function ActionBanner({ title, sub, tone = "accent", icon: Icon, onPress, cta }: {
  title: string; sub?: string; tone?: "accent" | "red" | "green" | "amber"; icon?: LucideIcon; onPress?: () => void; cta?: string;
}) {
  const b = useBrand();
  const c = tone === "red" ? { bg: b.dangerSoft, fg: b.danger } : tone === "green" ? { bg: b.successSoft, fg: b.success }
    : tone === "amber" ? { bg: b.warningSoft, fg: b.warning } : { bg: b.accentSoft, fg: b.accent };
  return (
    <Tap disabled={!onPress} onPress={onPress}
      style={({ pressed }) => ({ borderRadius: 18, backgroundColor: c.bg, opacity: pressed ? 0.75 : 1, padding: 16, flexDirection: "row", alignItems: "center", gap: 12 })}>
      {Icon ? <Icon size={20} color={c.fg} /> : null}
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: c.fg }}>{title}</Text>
        {sub ? <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary }}>{sub}</Text> : null}
      </View>
      {onPress ? <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 13.5, color: c.fg }}>{cta ?? "Open ›"}</Text> : null}
    </Tap>
  );
}

// ── Hero ─────────────────────────────────────────────────────────────────────
/** Theme-dynamic Apple iOS HIG card surface — #1C1C1E in dark mode, #FFFFFF in light mode. */
export function HeroSurface({ children, padding = 20 }: { children: ReactNode; padding?: number }) {
  const card = useCardStyle();
  return (
    <View style={[card, { borderRadius: 24, overflow: "hidden", padding }]}>
      {children}
    </View>
  );
}
/** Theme-dynamic text and track colours for HeroSurface. */
export function useOnHero() {
  const b = useBrand();
  return { primary: b.textPrimary, secondary: b.textSecondary, faint: b.textFaint, glass: b.surfaceGlass };
}
/** Static dark fallback for legacy imports; prefer `useOnHero()` for theme-reactive contrast. */
export const ON_HERO = { primary: "#FFFFFF", secondary: "#8E8E93", faint: "#8E8E93", glass: "rgba(255,255,255,0.10)" };

/** A page's money at a glance: one large figure, how it splits (a bar with a gap between the parts) and each part under
 * it. With no `value` its outline shows — the page is loading. */
export interface MoneyPart { label: string; value: string; share: number; /** Left out for a whole, which has no colour on the bar. */ tone?: string; /** The web band's small line under the figure. */ note?: string }
/** `left`: what the bar still shows as to come, when the large figure is that and no part repeats it. */
export function MoneyHero({ label, value, note, parts, left = 0 }: { label: string; value?: string; note?: string; parts?: MoneyPart[]; left?: number }) {
  const b = useBrand();
  const onHero = useOnHero();
  const leftBar = b.isDark ? "#3A3A3C" : "#E5E5EA";
  const blank = (w: number, h: number) => <View style={{ width: w, height: h, borderRadius: 7, backgroundColor: onHero.glass }} />;
  const small = { fontSize: 12.5, lineHeight: 17, fontFamily: fonts.body.medium, color: onHero.secondary } as const;
  const shown = [...(parts ?? []), { label: "left", share: left, tone: leftBar }].filter((p) => p.share > 0 && p.tone);
  return (
    <HeroSurface padding={18}>
      <Text style={small}>{label}</Text>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10, marginTop: 2 }}>
        {value == null ? blank(150, 38) : (
          <Text numberOfLines={1} adjustsFontSizeToFit style={{ flex: 1, fontSize: 31, lineHeight: 38, fontFamily: fonts.heading.semibold, letterSpacing: -1, color: onHero.primary, fontVariant: ["tabular-nums"] }}>{value}</Text>
        )}
        {note ? <Text style={small}>{note}</Text> : null}
      </View>
      <View style={{ flexDirection: "row", gap: 3, height: 7, marginTop: 14, marginBottom: 13 }}>
        {shown.length ? shown.map((p) => <View key={p.label} style={{ flex: p.share, minWidth: 5, borderRadius: 4, backgroundColor: p.tone === MONEY_TONE.left ? leftBar : p.tone }} />)
          : <View style={{ flex: 1, borderRadius: 4, backgroundColor: onHero.glass }} />}
      </View>
      <View style={{ flexDirection: "row", gap: 10 }}>
        {(parts ?? [null, null, null]).map((p, i) => (
          <View key={p?.label ?? i} style={{ flex: 1, minWidth: 0, gap: 3 }}>
            {p ? (
              <>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {p.tone ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: p.tone === MONEY_TONE.left ? "#64748B" : p.tone }} /> : null}
                  <Text numberOfLines={1} style={{ ...small, flexShrink: 1 }}>{p.label}</Text>
                </View>
                <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 15.5, lineHeight: 21, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: onHero.primary, fontVariant: ["tabular-nums"] }}>{p.value}</Text>
                {p.note ? <Text numberOfLines={2} style={{ ...small, fontSize: 11, lineHeight: 14 }}>{p.note}</Text> : null}
              </>
            ) : <>{blank(58, 13)}{blank(70, 19)}</>}
          </View>
        ))}
      </View>
    </HeroSurface>
  );
}

// ── Contact ──────────────────────────────────────────────────────────────────
/** The digits to dial: an Indian 10-digit number gets +91; a number already carrying its country code is kept. */
const dialDigits = (mobile: string) => {
  const d = String(mobile).replace(/\D/g, "");
  return d.length === 10 ? `91${d}` : d.replace(/^0+/, "");
};
const openLink = (url: string) => Linking.openURL(url).catch(() => Alert.alert("Can't open", "This phone has no app for that."));

/** Call and WhatsApp keys for a buyer's mobile number — on cards, bookings, customers and tickets. */
export function ContactKeys({ mobile, compact }: { mobile?: string | null; compact?: boolean }) {
  const b = useBrand();
  if (!mobile || String(mobile).replace(/\D/g, "").length < 10) return null;
  const size = compact ? 36 : 42;
  const key = (Icon: typeof Phone, tone: string, label: string, onPress: () => void) => (
    <Tap onPress={onPress} accessibilityLabel={label} hitSlop={6}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 7, height: size, paddingHorizontal: compact ? 0 : 16, width: compact ? size : undefined,
        justifyContent: "center", borderRadius: size / 2,
        backgroundColor: compact ? b.surfaceCard : `${tone}22`,
        borderWidth: compact ? 1 : 0, borderColor: compact ? b.border : "transparent",
        opacity: pressed ? 0.7 : 1 })}>
      <Icon size={compact ? 15 : 17} color={tone} />
      {compact ? null : <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: tone }}>{label}</Text>}
    </Tap>
  );
  return (
    <View style={{ flexDirection: "row", gap: 8 }}>
      {key(Phone, b.isDark ? "#0A84FF" : "#0066CC", "Call", () => openLink(`tel:+${dialDigits(mobile)}`))}
      {key(MessageCircle, b.success, "WhatsApp", () => openLink(`https://wa.me/${dialDigits(mobile)}`))}
    </View>
  );
}

/** A PAN as the web shows it: "PANNOTAVBL" is what Suppliers store when there is none. */
export const panDisplay = (pan: unknown) => (String(pan ?? "").trim().toUpperCase() === "PANNOTAVBL" ? "Not available" : String(pan ?? ""));
