// UI kit for Civilier Home — Apple iOS HIG stepped neutral Light/Dark, Liquid Glass,
// custom gradient accent tokens, universal keyboard safety, and shared bottom sheets.
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from "react";
import { HeaderHeightContext } from "@react-navigation/elements";
import {
  ActivityIndicator,
  Animated,
  Easing,
  Image,
  LayoutAnimation,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  UIManager,
  View,
  type GestureResponderEvent,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BlurTargetView, BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Circle } from "react-native-svg";
import type { LucideIcon } from "lucide-react-native";
import { Camera, Check, ChevronRight, FolderOpen, Image as ImageIcon, Plus, ScanLine, X } from "lucide-react-native";
import { pagesToPdf, photoFile, pickDocument, pickFromGallery, recoverPendingUpload, takePhoto, type PickedFile, type Photo } from "@/utils/documents";
import { useBrand, contrastInk } from "@/theme/ThemeContext";
import { material } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { formatINR } from "@/utils/formatCurrency";
import { apiUrl } from "@/utils/apiBase";
import { getToken } from "@/services/authStorage";
import { pdfPath } from "@/api/customerPortalApi";
import { GlassBackdropLayer } from "@/components/GlassBackgroundPattern";
import { KeyboardAvoid, KeyboardScrollView } from "@/components/KeyboardAvoid";

// Static defaults kept only for legacy callers; prefer useBrand().
export const ACCENT      = "#D4AF6A";
export const ACCENT_SOFT = "rgba(212,175,106,0.15)";
export const ON_ACCENT   = "#181613";

const isFabric = typeof globalThis !== "undefined" && !!(globalThis as { nativeFabricUIManager?: unknown }).nativeFabricUIManager;
if (Platform.OS === "android" && !isFabric && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

/** Silky spring layout ease for expanding cards, accordions, filter transitions & toggles. */
export function smoothLayout() {
  if (Platform.OS === "web") return;
  LayoutAnimation.configureNext({
    duration: 240,
    create: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity },
    update: { type: LayoutAnimation.Types.spring, springDamping: 0.85 },
    delete: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity },
  });
}

export const fmtDate = (d?: string | null) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";

export function ago(at: string) {
  const days = Math.floor((Date.now() - new Date(at).getTime()) / 86400000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? `${days} days ago` : fmtDate(at);
}

export const money = (n: unknown) => formatINR(n as never, { decimals: 0 });

export const displayName = (v?: string | null) =>
  (v || "").trim().split(/\s+/).map((w) => (/^[A-Z][A-Z.']+$/.test(w) ? w.charAt(0) + w.slice(1).toLowerCase() : w)).join(" ");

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

export function useTopInset() {
  return useContext(HeaderHeightContext) ?? 0;
}

export const TAB_BAR_CLEARANCE = 124;

export function webGlassStyle(kind: "card" | "panel" | "scrim" = "card"): ViewStyle {
  return material[kind] ?? {};
}

const GlassBlurCtx = createContext<RefObject<ComponentRef<typeof View> | null> | null>(null);
export function useGlassBlurTarget() {
  return useContext(GlassBlurCtx);
}

export function GlassScreen({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const b = useBrand();
  const uid = useId().replace(/[:]/g, "");
  const bgRef = useRef<ComponentRef<typeof View>>(null);
  return (
    <View style={[{ flex: 1, backgroundColor: b.surface }, style]}>
      {b.glass ? (
        <BlurTargetView
          ref={bgRef}
          pointerEvents="none"
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
        >
          <GlassBackdropLayer
            pattern={b.glassPattern}
            opacity={b.glassOpacity}
            isDark={b.isDark}
            accent={b.accent}
            secondary={b.accentSecondary}
            uid={uid}
          />
        </BlurTargetView>
      ) : null}
      <GlassBlurCtx.Provider value={b.glass ? bgRef : null}>
        {children}
      </GlassBlurCtx.Provider>
    </View>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
export function Page({ children, onRefresh }: { children: ReactNode; onRefresh?: () => Promise<unknown> }) {
  const b = useBrand();
  const top = useTopInset();
  const [busy, setBusy] = useState(false);
  return (
    <GlassScreen>
      <KeyboardScrollView
        style={{ flex: 1, backgroundColor: "transparent" }}
        contentContainerStyle={{ paddingHorizontal: 18, paddingTop: top + 12, paddingBottom: TAB_BAR_CLEARANCE, gap: 18 }}
        showsVerticalScrollIndicator={false}
        extraBottom={TAB_BAR_CLEARANCE}
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={busy}
              tintColor={b.accent}
              colors={[b.accent]}
              progressBackgroundColor={b.surfaceCard}
              progressViewOffset={top}
              onRefresh={async () => {
                setBusy(true);
                try { await onRefresh(); } finally { setBusy(false); }
              }}
            />
          ) : undefined
        }
      >
        {children}
      </KeyboardScrollView>
    </GlassScreen>
  );
}

export function useCardStyle() {
  const b = useBrand();
  const fx = b.glass ? webGlassStyle("card") : null;
  const glassEdge = b.isDark ? "rgba(255, 255, 255, 0.22)" : "rgba(255, 255, 255, 0.90)";
  return {
    borderRadius: 24,
    backgroundColor: b.surfaceCard,
    borderWidth: b.glass ? 1 : b.isDark ? 1 : 0.5,
    borderColor: b.glass ? glassEdge : b.border,
    ...(Platform.OS === "web" || !b.glass
      ? b.isDark
        ? {}
        : { shadowColor: "#0F111A", shadowOpacity: 0.05, shadowRadius: 14, shadowOffset: { width: 0, height: 4 }, elevation: 2 }
      : {}),
    ...(fx ?? {}),
  } as const;
}

export function GlassSheen({ children, style, noBlur = false }: { children?: ReactNode; style?: StyleProp<ViewStyle>; noBlur?: boolean }) {
  const b = useBrand();
  const bgTarget = useGlassBlurTarget();
  if (!b.glass || Platform.OS === "web") return children ? <View style={style}>{children}</View> : null;
  const blurIntensity = Math.round(32 + b.glassOpacity * 24);
  return (
    <>
      {!noBlur && Platform.OS === "ios" ? (
        <BlurView
          intensity={blurIntensity}
          tint={b.isDark ? "dark" : "light"}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
        />
      ) : !noBlur && bgTarget ? (
        <BlurView
          intensity={blurIntensity}
          tint={b.isDark ? "dark" : "light"}
          blurMethod="dimezisBlurViewSdk31Plus"
          blurTarget={bgTarget}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
        />
      ) : null}
      <LinearGradient
        pointerEvents="none"
        colors={
          b.isDark
            ? ["rgba(255,255,255,0.20)", "rgba(255,255,255,0.03)", "rgba(255,255,255,0.01)", "rgba(255,255,255,0.08)"]
            : ["rgba(255,255,255,0.44)", "rgba(255,255,255,0.08)", "rgba(255,255,255,0.02)", "rgba(255,255,255,0.22)"]
        }
        locations={[0, 0.28, 0.65, 1]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
      />
      <View
        pointerEvents="none"
        style={{
          position: "absolute", top: 0, left: 0, right: 0, height: 1,
          backgroundColor: b.isDark ? "rgba(255,255,255,0.34)" : "rgba(255,255,255,0.98)",
        }}
      />
      <View
        pointerEvents="none"
        style={{
          position: "absolute", bottom: 0, left: 0, right: 0, height: 1,
          backgroundColor: b.isDark ? "rgba(255,255,255,0.09)" : "rgba(15,23,42,0.07)",
        }}
      />
      {children}
    </>
  );
}

// ── Panel ─────────────────────────────────────────────────────────────────────
export function Panel({
  title, icon: Icon, right, children,
}: {
  title?: string; icon?: LucideIcon; right?: ReactNode; children: ReactNode;
}) {
  const b = useBrand();
  const card = useCardStyle();
  return (
    <View style={[card, { overflow: "hidden" }]}>
      <GlassSheen />
      {title ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 18, paddingTop: 18 }}>
          {Icon ? (
            <View style={{ width: 32, height: 32, borderRadius: 11, backgroundColor: b.accentSoft, borderWidth: b.glass ? 1 : 0, borderColor: b.accentBorder, alignItems: "center", justifyContent: "center" }}>
              <Icon size={16} color={b.accent} />
            </View>
          ) : null}
          <Text style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 16.5, letterSpacing: -0.2, color: b.textPrimary }}>
            {title}
          </Text>
          {right}
        </View>
      ) : null}
      <View style={{ padding: 18, gap: 14 }}>{children}</View>
    </View>
  );
}

// ── Section ──────────────────────────────────────────────────────────────────
export function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  const b = useBrand();
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4 }}>
        <Text style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 17, letterSpacing: -0.2, color: b.textPrimary }}>{title}</Text>
        {right}
      </View>
      {children}
    </View>
  );
}

// ── Row ───────────────────────────────────────────────────────────────────────
export function Row({ label, value, strong, tone, sub, indent }: {
  label: string; value: ReactNode; strong?: boolean; tone?: string;
  sub?: string | null; indent?: boolean;
}) {
  const b = useBrand();
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12, paddingLeft: indent ? 14 : 0 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: indent ? 13 : 14, fontFamily: fonts.body.regular, color: b.textSecondary }}>
          {label}
        </Text>
        {sub ? <Text style={{ fontSize: 12, lineHeight: 17, fontFamily: fonts.body.regular, color: b.textFaint }}>{sub}</Text> : null}
      </View>
      <Text
        style={{
          fontSize: strong ? 16.5 : 14.5,
          fontFamily: strong ? fonts.heading.semibold : fonts.body.medium,
          color: tone || b.textPrimary,
          fontVariant: ["tabular-nums"],
          textAlign: "right",
          flex: 1,
        }}
      >
        {value as string}
      </Text>
    </View>
  );
}

// ── Bar ───────────────────────────────────────────────────────────────────────
export function Bar({ pct, color }: { pct: number; color?: string }) {
  const b = useBrand();
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: b.surfaceGlass, overflow: "hidden" }}>
      <View style={{ height: "100%", width: `${Math.max(0, Math.min(100, pct))}%`, borderRadius: 3, backgroundColor: color || b.accent }} />
    </View>
  );
}

// ── Ring ──────────────────────────────────────────────────────────────────────
export function Ring({ pct, size = 96, stroke = 9, color, track, children }: {
  pct: number; size?: number; stroke?: number; color?: string; track?: string; children?: ReactNode;
}) {
  const b = useBrand();
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, pct));
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg width={size} height={size} style={{ position: "absolute", transform: [{ rotate: "-90deg" }] }}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={track || b.surfaceGlass} strokeWidth={stroke} fill="none" />
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={color || b.accent} strokeWidth={stroke} fill="none"
          strokeLinecap="round" strokeDasharray={`${c} ${c}`} strokeDashoffset={c * (1 - p / 100)} />
      </Svg>
      {children}
    </View>
  );
}

// ── Button ────────────────────────────────────────────────────────────────────
export function Button({
  label, onPress, icon: Icon, kind = "solid", disabled, busy,
}: {
  label: string; onPress: () => void; icon?: LucideIcon;
  kind?: "solid" | "line"; disabled?: boolean; busy?: boolean;
}) {
  const b = useBrand();
  const solid = kind === "solid";
  const fg = solid ? b.accentInk : b.textPrimary;
  const inner = (
    <>
      {busy ? <ActivityIndicator size="small" color={fg} /> : Icon ? <Icon size={17} color={fg} /> : null}
      <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15.5, color: fg }}>{label}</Text>
    </>
  );
  const row = { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, minHeight: 50, paddingVertical: 13, paddingHorizontal: 20 } as const;
  return (
    <Tap
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => ({
        borderRadius: 16,
        overflow: "hidden",
        backgroundColor: solid ? undefined : b.surfaceGlass,
        borderWidth: solid ? 0 : 1,
        borderColor: b.border,
        opacity: disabled || busy ? 0.45 : pressed ? 0.85 : 1,
        transform: [{ scale: pressed ? 0.985 : 1 }],
        ...(solid && !b.glass ? { shadowColor: b.accent, shadowOpacity: 0.25, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 3 } : {}),
      })}
    >
      {b.isGradient ? (
        <LinearGradient colors={[...b.accentGradient]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={row}>{inner}</LinearGradient>
      ) : (
        <View style={[row, solid ? { backgroundColor: b.accent } : undefined]}>{inner}</View>
      )}
    </Tap>
  );
}

export function AccentAvatar({ text, size = 40 }: { text: string; size?: number }) {
  const b = useBrand();
  return (
    <LinearGradient colors={b.accentGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
      style={{ width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: b.accentInk, fontSize: Math.round(size * 0.34), fontFamily: fonts.heading.semibold }}>{text}</Text>
    </LinearGradient>
  );
}

// ── Muted / Loading / ErrorText ───────────────────────────────────────────────
export function Muted({ children }: { children: ReactNode }) {
  const b = useBrand();
  return (
    <Text style={{ fontSize: 14.5, lineHeight: 21, fontFamily: fonts.body.regular, color: b.textSecondary }}>
      {children}
    </Text>
  );
}

export function Loading() {
  const b = useBrand();
  return (
    <View style={{ gap: 12 }}>
      <View style={{ height: 150, borderRadius: 24, backgroundColor: b.surfaceCard, borderWidth: 1, borderColor: b.border }} />
      {[0.8, 0.6].map((op, i) => (
        <View key={i} style={{ height: 18, width: `${70 - i * 20}%`, borderRadius: 9, backgroundColor: b.surfaceCard, opacity: op }} />
      ))}
    </View>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  const b = useBrand();
  return (
    <View style={{ borderRadius: 18, backgroundColor: b.dangerSoft, borderWidth: 1, borderColor: `${b.danger}33`, padding: 16 }}>
      <Text style={{ color: b.danger, fontFamily: fonts.body.medium, fontSize: 14 }}>
        {error instanceof Error ? error.message : "Couldn't load"}
      </Text>
    </View>
  );
}

// ── ListRow ───────────────────────────────────────────────────────────────────
export function ListRow({
  title, sub, right, pill, onPress,
}: {
  title: string; sub?: string | null; right?: string; pill?: ReactNode; onPress?: () => void;
}) {
  const b = useBrand();
  return (
    <Tap
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52,
        paddingVertical: 10, borderRadius: 14, opacity: pressed ? 0.65 : 1,
      })}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15.5, color: b.textPrimary }}>{title}</Text>
          {pill}
        </View>
        {sub ? <Text style={{ fontSize: 13.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{sub}</Text> : null}
      </View>
      {right ? (
        <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>{right}</Text>
      ) : null}
      {onPress ? <ChevronRight size={18} color={b.textFaint} /> : null}
    </Tap>
  );
}

// ── MenuGroup ────────────────────────────────────────────────────────────────
export interface MenuItem { key: string; label: string; sub?: string; icon: LucideIcon; tint?: string; badge?: number; onPress: () => void }
export function MenuGroup({ items }: { items: MenuItem[] }) {
  const b = useBrand();
  const card = useCardStyle();
  return (
    <View style={[card, { overflow: "hidden" }]}>
      <GlassSheen />
      {items.map((m, i) => {
        const iconColor = m.tint || b.accent;
        const iconBg = iconColor.startsWith("#") ? `${iconColor}22` : b.surfaceGlass;
        return (
        <Tap key={m.key} onPress={m.onPress}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, minHeight: 64, backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
          <View style={{
            width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center",
            backgroundColor: iconBg,
          }}>
            <m.icon size={19} color={iconColor} />
          </View>
          <View style={{ flex: 1, gap: 2, paddingVertical: 12, borderBottomWidth: i < items.length - 1 ? 1 : 0, borderBottomColor: b.border, alignSelf: "stretch", justifyContent: "center" }}>
            <Text style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{m.label}</Text>
            {m.sub ? <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary }}>{m.sub}</Text> : null}
          </View>
          {m.badge ? (
            <View style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: b.danger, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: contrastInk(b.danger), fontFamily: fonts.heading.semibold, fontSize: 11.5 }}>{m.badge}</Text>
            </View>
          ) : null}
          <ChevronRight size={18} color={b.textFaint} />
        </Tap>
      ); })}
    </View>
  );
}

// ── Divider / Pill / Label ───────────────────────────────────────────────────
export function Divider() {
  const b = useBrand();
  return <View style={{ height: 1, backgroundColor: b.border }} />;
}

function pillTone(label: string, b: ReturnType<typeof useBrand>) {
  const l = label.toLowerCase();
  if (/cancelled|void|later|refunded|moved|adjustment|waived|closed|expired|sold/.test(l))
    return { bg: b.surfaceGlass, fg: b.textSecondary };
  if (/overdue|rejected|failed|bounced|not accepted|disput|high|critical/.test(l))
    return { bg: b.dangerSoft, fg: b.danger };
  if (/booked|confirmed|approved|done|completed|registered|paid|resolved|counted|covered|accepted|welcomed/.test(l))
    return { bg: b.successSoft, fg: b.success };
  if (/pending|in progress|processing|due|open|verif|received|reopen|recheck|active/.test(l))
    return { bg: b.warningSoft, fg: b.warning };
  return { bg: b.accentSoft, fg: b.accent };
}

export function Pill({ label }: { label: string; tone?: string }) {
  const b = useBrand();
  const { bg, fg } = pillTone(label, b);
  return (
    <View style={{ borderRadius: 100, backgroundColor: bg, paddingHorizontal: 10, paddingVertical: 4, alignSelf: "flex-start" }}>
      <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: fg }}>{label}</Text>
    </View>
  );
}

export function Label({ children, color }: { children: ReactNode; color?: string }) {
  const b = useBrand();
  return (
    <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: color || b.textSecondary }}>
      {children}
    </Text>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// FEATURE COMPONENTS
// ═════════════════════════════════════════════════════════════════════════════
export function useOnHero() {
  const b = useBrand();
  return b.isDark
    ? { primary: "#FFFFFF", secondary: "#C6CBD8", faint: "#8E94A4", glass: "rgba(255,255,255,0.11)" }
    : { primary: "#151412", secondary: "rgba(24,24,27,0.78)", faint: "rgba(24,24,27,0.56)", glass: "rgba(15,23,42,0.07)" };
}

export const ON_HERO = { primary: "#FFFFFF", secondary: "rgba(255,255,255,0.70)", faint: "rgba(255,255,255,0.45)", glass: "rgba(255,255,255,0.10)" };

export function AuthSiteImage({
  appId,
  photoId,
  style,
  resizeMode = "cover",
}: {
  appId: number;
  photoId: number;
  style?: StyleProp<ViewStyle>;
  resizeMode?: "cover" | "contain";
}) {
  const b = useBrand();
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getToken().then((t) => { if (alive) setToken(t || null); }).catch(() => { if (alive) setToken(null); });
    return () => { alive = false; };
  }, []);
  if (!token) {
    return <View style={[{ backgroundColor: b.surfaceGlass }, style]} />;
  }
  return (
    <Image
      source={{ uri: apiUrl(pdfPath.sitePhoto(appId, photoId)), headers: { Authorization: `Bearer ${token}` } }}
      style={[{ width: "100%", height: "100%" }, style as never]}
      resizeMode={resizeMode}
    />
  );
}

export function HeroSurface({ children, padding = 20 }: { children: ReactNode; padding?: number }) {
  const card = useCardStyle();
  return (
    <View style={[card, { borderRadius: 28, overflow: "hidden" }]}>
      <GlassSheen />
      <View style={padding > 0 ? { padding } : undefined}>{children}</View>
    </View>
  );
}

export function HeroCard({
  eyebrow, name, sub, badge, children,
}: {
  eyebrow?: string; name: string; sub?: string; badge?: string; children?: ReactNode;
}) {
  const hero = useOnHero();
  return (
    <HeroSurface>
      <View style={{ gap: 6 }}>
        {eyebrow ? <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: hero.secondary }}>{eyebrow}</Text> : null}
        <Text style={{ fontSize: 24, fontFamily: fonts.heading.semibold, color: hero.primary, letterSpacing: -0.4, lineHeight: 30 }}>{name}</Text>
        {sub ? <Text style={{ fontSize: 14, fontFamily: fonts.body.regular, color: hero.secondary }}>{sub}</Text> : null}
        {badge ? <Pill label={badge} /> : null}
        {children ? <View style={{ marginTop: 10 }}>{children}</View> : null}
      </View>
    </HeroSurface>
  );
}

export function StatRow({ items }: {
  items: { label: string; value: string; sub?: string; gold?: boolean; onPress?: () => void }[];
}) {
  const b = useBrand();
  const wrap = items.length > 2;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
      {items.map((item) => (
        <Tap
          key={item.label}
          onPress={item.onPress}
          disabled={!item.onPress}
          style={({ pressed }) => ({
            flexGrow: 1, flexShrink: 1, flexBasis: wrap ? "45%" : 0, borderRadius: 18, overflow: "hidden",
            backgroundColor: item.gold ? b.accentSoft : b.surfaceCard,
            borderWidth: 1,
            borderColor: item.gold ? b.accentBorder : b.border,
            opacity: pressed ? 0.72 : 1,
            padding: 14, gap: 4,
          })}
        >
          <GlassSheen />
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{item.label}</Text>
          <Text style={{ fontSize: 19, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: item.gold ? b.accent : b.textPrimary, fontVariant: ["tabular-nums"] }}>
            {item.value}
          </Text>
          {item.sub ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>{item.sub}</Text> : null}
        </Tap>
      ))}
    </View>
  );
}

export function ActionBanner({
  title, sub, tone, onPress, cta,
}: {
  title: string; sub?: string; tone?: "gold" | "red" | "green"; onPress?: () => void; cta?: string;
}) {
  const b = useBrand();
  const c =
    tone === "red"   ? { bg: b.dangerSoft,  text: b.danger,  bd: `${b.danger}33` } :
    tone === "green" ? { bg: b.successSoft, text: b.success, bd: `${b.success}33` } :
                       { bg: b.accentSoft,  text: b.accent,  bd: b.accentBorder };
  return (
    <Tap
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => ({
        borderRadius: 18, overflow: "hidden", backgroundColor: c.bg, borderWidth: 1, borderColor: c.bd,
        opacity: pressed ? 0.78 : 1,
        padding: 15, flexDirection: "row", alignItems: "center", gap: 12,
      })}
    >
      <GlassSheen />
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: c.text }}>{title}</Text>
        {sub ? <Text style={{ fontSize: 13.5, lineHeight: 19, fontFamily: fonts.body.regular, color: b.textSecondary }}>{sub}</Text> : null}
      </View>
      {cta || onPress ? <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 14, color: c.text }}>{cta ?? "Open ›"}</Text> : null}
    </Tap>
  );
}

export function SegmentedSlider<T extends string>({
  items,
  value,
  onChange,
}: {
  items: readonly { key: T; label: string; icon?: LucideIcon; badge?: number }[];
  value: T;
  onChange: (next: T) => void;
}) {
  const b = useBrand();
  const card = useCardStyle();
  const activeIdx = Math.max(0, items.findIndex((x) => x.key === value));
  const [trackW, setTrackW] = useState(0);
  const trackRef = useRef<ComponentRef<typeof View>>(null);
  const trackLeftRef = useRef(0);
  const slotW = trackW > 0 ? trackW / items.length : 0;

  const pillX = useRef(new Animated.Value(0)).current;
  const pillScale = useRef(new Animated.Value(1)).current;
  const draggingRef = useRef(false);
  const pressIdxRef = useRef(0);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  const stateRef = useRef({ items, activeIdx, slotW, trackW, onChange });
  stateRef.current = { items, activeIdx, slotW, trackW, onChange };

  const measureTrack = () => {
    trackRef.current?.measureInWindow?.((x) => {
      if (Number.isFinite(x)) trackLeftRef.current = x;
    });
  };

  useEffect(() => {
    if (slotW <= 0 || draggingRef.current) return;
    Animated.spring(pillX, {
      toValue: activeIdx * slotW,
      useNativeDriver: true,
      tension: 240,
      friction: 24,
    }).start();
  }, [activeIdx, slotW, pillX]);

  const idxAtX = (localX: number) => {
    const { slotW: w, items: list, activeIdx: cur } = stateRef.current;
    if (w <= 0) return cur;
    return Math.max(0, Math.min(list.length - 1, Math.floor(localX / w)));
  };

  const pan = useRef(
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
        const idx = idxAtX(Math.max(0, Math.min(cur.trackW - 1, localX)));
        pressIdxRef.current = idx;
        draggingRef.current = false;
        setDragIdx(idx);
        Animated.spring(pillScale, { toValue: 1.03, useNativeDriver: true, tension: 300, friction: 20 }).start();
      },
      onPanResponderMove: (e, g) => {
        const cur = stateRef.current;
        if (cur.slotW <= 0 || cur.trackW <= 0) return;
        if (!draggingRef.current && Math.abs(g.dx) > 4) draggingRef.current = true;
        if (!draggingRef.current) return;
        const pageX = g.moveX || e.nativeEvent.pageX;
        const localX = Math.max(0, Math.min(cur.trackW - 1, pageX - trackLeftRef.current));
        const pos = Math.max(0, Math.min(cur.slotW * (cur.items.length - 1), localX - cur.slotW / 2));
        pillX.setValue(pos);
        const idx = idxAtX(localX);
        setDragIdx((prev) => (prev === idx ? prev : idx));
      },
      onPanResponderRelease: (e, g) => {
        const cur = stateRef.current;
        const wasDrag = draggingRef.current;
        draggingRef.current = false;
        setDragIdx(null);
        Animated.spring(pillScale, { toValue: 1, useNativeDriver: true, tension: 260, friction: 22 }).start();

        let targetIdx = pressIdxRef.current;
        if (wasDrag && cur.slotW > 0 && cur.trackW > 0) {
          const pageX = g.moveX || e.nativeEvent.pageX;
          const localX = trackLeftRef.current > 0 ? pageX - trackLeftRef.current : e.nativeEvent.locationX;
          targetIdx = idxAtX(Math.max(0, Math.min(cur.trackW - 1, localX)));
        }
        const chosen = cur.items[targetIdx];
        if (chosen && chosen.key !== cur.items[cur.activeIdx]?.key) {
          smoothLayout();
          cur.onChange(chosen.key);
        }
        if (cur.slotW > 0) {
          Animated.spring(pillX, {
            toValue: targetIdx * cur.slotW,
            useNativeDriver: true,
            tension: 240,
            friction: 24,
          }).start();
        }
      },
      onPanResponderTerminate: () => {
        const cur = stateRef.current;
        draggingRef.current = false;
        setDragIdx(null);
        Animated.spring(pillScale, { toValue: 1, useNativeDriver: true, tension: 260, friction: 22 }).start();
        if (cur.slotW > 0) {
          Animated.spring(pillX, {
            toValue: cur.activeIdx * cur.slotW,
            useNativeDriver: true,
            tension: 240,
            friction: 24,
          }).start();
        }
      },
    }),
  ).current;

  const visualIdx = dragIdx ?? activeIdx;
  const webCursor = Platform.OS === "web" ? ({ cursor: "pointer", userSelect: "none" } as unknown as ViewStyle) : undefined;

  return (
    <View style={[card, { padding: 4, borderRadius: 18, overflow: "hidden" }]}>
      <GlassSheen />
      <View
        ref={trackRef}
        onLayout={(e) => {
          setTrackW(e.nativeEvent.layout.width);
          setTimeout(measureTrack, 40);
        }}
        {...pan.panHandlers}
        style={[{ flexDirection: "row", alignItems: "center", position: "relative" }, webCursor]}
      >
        {slotW > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              bottom: 0,
              width: slotW,
              borderRadius: 14,
              backgroundColor: b.accentSoft,
              borderWidth: 1,
              borderColor: b.accentBorder,
              transform: [{ translateX: pillX }, { scale: pillScale }],
            }}
          />
        ) : null}

        {items.map((sec, idx) => {
          const on = visualIdx === idx;
          const Icon = sec.icon;
          return (
            <View
              key={sec.key}
              pointerEvents="none"
              accessibilityRole="tab"
              accessibilityState={{ selected: activeIdx === idx }}
              style={{
                flex: 1,
                paddingVertical: 10,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
              }}
            >
              {Icon ? <Icon size={15} color={on ? b.accent : b.textSecondary} /> : null}
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 13,
                  fontFamily: on ? fonts.heading.semibold : fonts.body.medium,
                  color: on ? b.accent : b.textSecondary,
                }}
              >
                {sec.label}
              </Text>
              {sec.badge && sec.badge > 0 ? (
                <View style={{ minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, backgroundColor: b.danger, alignItems: "center", justifyContent: "center" }}>
                  <Text style={{ color: contrastInk(b.danger), fontSize: 10.5, fontFamily: fonts.heading.semibold }}>{sec.badge}</Text>
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

// ── BottomSheet ───────────────────────────────────────────────────────────────
export function BottomSheet({
  open, onClose, title, children, scrollable = true,
}: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; scrollable?: boolean;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const fx = b.glass ? webGlassStyle("panel") : null;
  const scrim = webGlassStyle("scrim");
  const enter = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (open) {
      enter.setValue(0);
      Animated.spring(enter, { toValue: 1, useNativeDriver: true, tension: 240, friction: 24 }).start();
    }
  }, [open, enter]);

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal style={{ flex: 1, justifyContent: "flex-end" }}>
        <Pressable onPress={onClose} style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.48)" }, scrim]} accessibilityLabel="Close" />
        <Animated.View style={[{
          maxHeight: "90%",
          borderTopLeftRadius: 28,
          borderTopRightRadius: 28,
          backgroundColor: b.glass
            ? b.isDark ? "rgba(16, 20, 32, 0.78)" : "rgba(255, 255, 255, 0.84)"
            : b.isDark ? "#14151A" : "#FFFFFF",
          borderTopWidth: 1,
          borderColor: b.glass ? (b.isDark ? "rgba(255,255,255,0.26)" : "rgba(255,255,255,0.95)") : b.border,
          paddingTop: 10,
          paddingBottom: Math.max(insets.bottom, 16) + 8,
          overflow: "hidden",
          transform: [
            { translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [44, 0] }) },
            { scale: enter.interpolate({ inputRange: [0, 1], outputRange: [0.98, 1] }) },
          ],
        }, fx]}>
          {b.glass && Platform.OS === "ios" ? (
            <BlurView intensity={65} tint={b.isDark ? "dark" : "light"} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
          ) : null}
          {b.glass ? (
            <LinearGradient
              pointerEvents="none"
              colors={[`${b.accent}22`, `${b.accentSecondary}0C`, "transparent"]}
              start={{ x: 0.1, y: 0 }}
              end={{ x: 0.9, y: 0.45 }}
              style={{ position: "absolute", top: 0, left: 0, right: 0, height: 140 }}
            />
          ) : null}
          <GlassSheen noBlur />
          <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: b.border, marginBottom: 10 }} />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 18, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: b.border }}>
            <Text numberOfLines={1} style={{ flex: 1, fontSize: 17.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{title}</Text>
            <Tap onPress={onClose} hitSlop={10} accessibilityLabel="Close"
              style={({ pressed }) => ({ width: 32, height: 32, borderRadius: 16, backgroundColor: b.surfaceGlass, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.65 : 1 })}>
              <X size={16} color={b.textSecondary} />
            </Tap>
          </View>
          {scrollable ? (
            <KeyboardScrollView autoAvoid={false} contentContainerStyle={{ padding: 18, gap: 14 }} showsVerticalScrollIndicator={false}>
              {children}
            </KeyboardScrollView>
          ) : (
            <View style={{ padding: 18, gap: 14 }}>{children}</View>
          )}
        </Animated.View>
      </KeyboardAvoid>
    </Modal>
  );
}

// ── ConfirmSheet ──────────────────────────────────────────────────────────────
export function ConfirmSheet({
  open, title, message, confirmLabel = "Confirm", cancelLabel = "Cancel", destructive = false, busy = false, onConfirm, onClose,
}: {
  open: boolean; title: string; message: string; confirmLabel?: string; cancelLabel?: string; destructive?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void;
}) {
  const b = useBrand();
  return (
    <BottomSheet open={open} onClose={onClose} title={title} scrollable={false}>
      <Muted>{message}</Muted>
      <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
        <View style={{ flex: 1 }}>
          <Button label={cancelLabel} kind="line" onPress={onClose} disabled={busy} />
        </View>
        <View style={{ flex: 1 }}>
          <Tap
            onPress={onConfirm}
            disabled={busy}
            style={({ pressed }) => ({
              minHeight: 50, borderRadius: 16, paddingHorizontal: 18, paddingVertical: 13, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 8,
              backgroundColor: destructive ? b.danger : b.accent, opacity: busy ? 0.55 : pressed ? 0.85 : 1,
            })}
          >
            {busy ? <ActivityIndicator size="small" color={destructive ? "#FFFFFF" : b.accentInk} /> : null}
            <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15.5, color: destructive ? "#FFFFFF" : b.accentInk }}>{confirmLabel}</Text>
          </Tap>
        </View>
      </View>
    </BottomSheet>
  );
}

// ── SuccessBurst ──────────────────────────────────────────────────────────────
export function SuccessBurst({ label, visible }: { label: string; visible: boolean }) {
  const b = useBrand();
  const s = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(s, { toValue: visible ? 1 : 0, duration: visible ? 220 : 150, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [visible, s]);
  if (!visible) return null;
  return (
    <Animated.View pointerEvents="none" style={{
      position: "absolute", top: "42%", alignSelf: "center", zIndex: 100,
      opacity: s, transform: [{ scale: s.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }) }],
      paddingHorizontal: 20, paddingVertical: 14, borderRadius: 22, backgroundColor: b.success, flexDirection: "row", alignItems: "center", gap: 10,
      shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 18, elevation: 12,
    }}>
      <Check size={18} color={contrastInk(b.success)} strokeWidth={3} />
      <Text style={{ color: contrastInk(b.success), fontSize: 15, fontFamily: fonts.heading.semibold }}>{label}</Text>
    </Animated.View>
  );
}

// ── Upload document ────────────────────────────────────────────────────────────
export function useAddPapers(opts: { owns?: (intent: string) => boolean; onRecovered?: (intent: string, file: PickedFile) => void } = {}):
  { pick: (intent?: string) => Promise<PickedFile | null>; sheet: ReactNode } {
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [pages, setPages] = useState<Photo[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const settle = useRef<{ ok: (f: PickedFile | null) => void; fail: (e: unknown) => void; intent?: string } | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    const owns = optsRef.current.owns;
    if (!owns) return;
    let alive = true;
    recoverPendingUpload(owns)
      .then(async (got) => { if (got && alive) optsRef.current.onRecovered?.(got.intent, await photoFile(got.photo)); })
      .catch((e) => console.warn("[upload] could not recover the photo taken:", e));
    return () => { alive = false; };
  }, []);

  const finish = (f: PickedFile | null, err?: unknown) => {
    const s = settle.current;
    settle.current = null;
    setOpen(false); setScanning(false); setPages([]); setBusy(null);
    if (err) { console.warn("[upload]", err); s?.fail(err); } else s?.ok(f);
  };
  const pick = useCallback((intent?: string) => new Promise<PickedFile | null>((ok, fail) => {
    settle.current = { ok, fail, intent };
    setOpen(true);
  }), []);
  const run = async (what: string, get: () => Promise<PickedFile | null>) => {
    setBusy(what);
    try {
      const f = await get();
      if (f) finish(f); else setBusy(null);
    } catch (e) { finish(null, e); }
  };
  const addPage = async () => {
    setBusy("Opening the camera…");
    try {
      const p = await takePhoto();
      if (p) setPages((x) => [...x, p]);
      setBusy(null);
    } catch (e) { finish(null, e); }
  };
  const makePdf = async () => {
    setBusy("Making the PDF…");
    try { finish(await pagesToPdf(pages)); } catch (e) { finish(null, e); }
  };

  const sheet = (
    <AddPapersSheet open={open} scanning={scanning} pages={pages} busy={busy}
      onCancel={() => finish(null)}
      onGallery={() => void run("Opening your gallery…", pickFromGallery)}
      onFiles={() => void run("Opening your files…", pickDocument)}
      onPhoto={() => void run("Opening the camera…", async () => { const p = await takePhoto(settle.current?.intent); return p ? photoFile(p) : null; })}
      onScan={() => { setScanning(true); void addPage(); }}
      onAddPage={() => void addPage()}
      onRemove={(i) => setPages((x) => x.filter((_, k) => k !== i))}
      onMakePdf={() => void makePdf()} />
  );
  return { pick, sheet };
}

function AddPapersSheet({ open, scanning, pages, busy, onCancel, onGallery, onFiles, onPhoto, onScan, onAddPage, onRemove, onMakePdf }: {
  open: boolean; scanning: boolean; pages: Photo[]; busy: string | null;
  onCancel: () => void; onGallery: () => void; onFiles: () => void; onPhoto: () => void; onScan: () => void;
  onAddPage: () => void; onRemove: (i: number) => void; onMakePdf: () => void;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const fx = b.glass ? webGlassStyle("panel") : null;
  const enter = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (open) {
      enter.setValue(0);
      Animated.spring(enter, { toValue: 1, useNativeDriver: true, tension: 240, friction: 24 }).start();
    }
  }, [open, enter]);
  const choices: { key: string; icon: LucideIcon; title: string; sub: string; onPress: () => void }[] = [
    { key: "gallery", icon: ImageIcon, title: "Photo from gallery", sub: "A photo already on your phone", onPress: onGallery },
    { key: "files", icon: FolderOpen, title: "File from phone storage", sub: "A PDF, Word file or image from your files", onPress: onFiles },
    { key: "photo", icon: Camera, title: "Take a photo", sub: "With this phone's camera", onPress: onPhoto },
    { key: "scan", icon: ScanLine, title: "Scan pages into one PDF", sub: "Photograph each page; they join into one file", onPress: onScan },
  ];
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={busy ? undefined : onCancel} statusBarTranslucent>
      <Pressable onPress={busy ? undefined : onCancel} style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.48)" }} accessibilityLabel="Close" />
      <Animated.View style={[{
        position: "absolute", left: 0, right: 0, bottom: 0,
        paddingBottom: Math.max(insets.bottom, 12) + 8, paddingTop: 10, paddingHorizontal: 14,
        borderTopLeftRadius: 28, borderTopRightRadius: 28, overflow: "hidden",
        backgroundColor: b.glass
          ? b.isDark ? "rgba(16, 20, 32, 0.78)" : "rgba(255, 255, 255, 0.84)"
          : b.isDark ? "#14151A" : "#FFFFFF",
        borderTopWidth: 1,
        borderColor: b.glass ? (b.isDark ? "rgba(255,255,255,0.26)" : "rgba(255,255,255,0.95)") : b.border,
        gap: 6,
        transform: [
          { translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [44, 0] }) },
          { scale: enter.interpolate({ inputRange: [0, 1], outputRange: [0.98, 1] }) },
        ],
      }, fx]}>
        {b.glass && Platform.OS === "ios" ? (
          <BlurView intensity={65} tint={b.isDark ? "dark" : "light"} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
        ) : null}
        {b.glass ? (
          <LinearGradient
            pointerEvents="none"
            colors={[`${b.accent}22`, `${b.accentSecondary}0C`, "transparent"]}
            start={{ x: 0.1, y: 0 }}
            end={{ x: 0.9, y: 0.45 }}
            style={{ position: "absolute", top: 0, left: 0, right: 0, height: 140 }}
          />
        ) : null}
        <GlassSheen noBlur />
        <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: b.border, marginBottom: 6 }} />
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 6, paddingBottom: 4 }}>
          <Text style={{ flex: 1, fontSize: 16.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
            {scanning ? (pages.length ? `Scan · ${pages.length} page${pages.length > 1 ? "s" : ""}` : "Scan pages") : "Upload document"}
          </Text>
          {busy ? null : (
            <Tap onPress={onCancel} hitSlop={10} accessibilityLabel="Cancel"><X size={20} color={b.textSecondary} /></Tap>
          )}
        </View>

        {busy ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 8, paddingVertical: 6 }}>
            <ActivityIndicator color={b.accent} />
            <Text style={{ fontSize: 14, fontFamily: fonts.body.medium, color: b.textSecondary }}>{busy}</Text>
          </View>
        ) : null}

        {!scanning ? choices.map((c) => (
          <Tap key={c.key} onPress={c.onPress} disabled={!!busy} accessibilityRole="menuitem"
            style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, padding: 12, borderRadius: 16, opacity: busy ? 0.5 : 1,
              backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
            <View style={{ width: 40, height: 40, borderRadius: 13, backgroundColor: b.accentSoft, alignItems: "center", justifyContent: "center" }}>
              <c.icon size={20} color={b.accent} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{c.title}</Text>
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{c.sub}</Text>
            </View>
            <ChevronRight size={17} color={b.textFaint} />
          </Tap>
        )) : (
          <View style={{ gap: 12, paddingHorizontal: 4 }}>
            <Text style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary }}>
              Photograph each page in good light, flat and filling the frame. Tap a page to remove it.
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
              {pages.map((p, i) => (
                <Tap key={`${p.uri}-${i}`} onPress={() => onRemove(i)} disabled={!!busy} accessibilityLabel={`Remove page ${i + 1}`}
                  style={{ width: 84, height: 112, borderRadius: 12, overflow: "hidden", borderWidth: 1, borderColor: b.border, backgroundColor: b.surfaceGlass }}>
                  <Image source={{ uri: p.uri }} style={{ width: "100%", height: "100%" }} resizeMode="cover" />
                  <View style={{ position: "absolute", left: 6, bottom: 6, minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6,
                    backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center" }}>
                    <Text style={{ color: "#fff", fontSize: 11.5, fontFamily: fonts.heading.semibold }}>{i + 1}</Text>
                  </View>
                </Tap>
              ))}
              <Tap onPress={onAddPage} disabled={!!busy} accessibilityLabel="Add a page"
                style={({ pressed }) => ({ width: 84, height: 112, borderRadius: 12, borderWidth: 1.5, borderStyle: "dashed", borderColor: b.accentBorder,
                  alignItems: "center", justifyContent: "center", gap: 6, opacity: pressed || busy ? 0.6 : 1 })}>
                <Plus size={20} color={b.accent} />
                <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.accent }}>{pages.length ? "Add page" : "First page"}</Text>
              </Tap>
            </ScrollView>
            <Button label={pages.length ? `Make PDF · ${pages.length} page${pages.length > 1 ? "s" : ""}` : "Make PDF"}
              busy={busy === "Making the PDF…"} disabled={!pages.length || !!busy} onPress={onMakePdf} />
          </View>
        )}
      </Animated.View>
    </Modal>
  );
}
