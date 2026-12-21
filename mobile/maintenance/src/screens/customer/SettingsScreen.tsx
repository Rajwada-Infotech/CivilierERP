// Settings — Apple iOS 10/10 Settings hub for Civilier Home:
// Live Appearance Preview Strip, Light/Dark selector, Liquid Glass + backdrop gallery + PanResponder slider,
// Preset & Custom HSV/Dual-Gradient Accent Picker, Change Password BottomSheet, Push/Cache Sync, & Sign Out.
import { useRef, useState, type ComponentRef } from "react";
import Constants from "expo-constants";
import { Animated, PanResponder, Platform, ScrollView, Text, TextInput, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useNavigation } from "@react-navigation/native";
import { useQueryClient } from "@tanstack/react-query";
import {
  BellRing, Check, ChevronRight, Eye, EyeOff, Info, KeyRound, LifeBuoy, LogOut, Moon, RefreshCw, RotateCcw, Sparkles, Sun,
} from "lucide-react-native";
import { fonts } from "@/theme/fonts";
import { toast } from "@/components/Toast";
import { useAuth } from "@/auth/AuthContext";
import { CUSTOMER_PUSH, portal } from "@/api/customerPortalApi";
import { ACCENTS, contrastInk, useBrand, useTheme, type PresetAccentKey } from "@/theme/ThemeContext";
import { GLASS_PATTERNS, GlassBackdropLayer } from "@/components/GlassBackgroundPattern";
import { ColorPickerSheet, ColorWheelOrb } from "@/components/ColorPickerSheet";
import { useKeyboardNudge } from "@/components/KeyboardAvoid";
import { pushAvailable, registerForPushAsync } from "@/notifications/pushNotifications";
import { BottomSheet, Button, ConfirmSheet, GlassSheen, Page, Tap, smoothLayout, useCardStyle } from "@/customer/ui";
import { openCustomerScreen } from "@/navigation/navigationRef";

function SwitchPill({ on }: { on: boolean }) {
  const b = useBrand();
  return (
    <View pointerEvents="none" style={{
      width: 50, height: 30, borderRadius: 15, padding: 3, justifyContent: "center",
      backgroundColor: on ? b.accent : b.surfaceGlass, borderWidth: 1, borderColor: on ? b.accent : b.border,
    }}>
      <View style={{
        width: 22, height: 22, borderRadius: 11, backgroundColor: "#FFFFFF", alignSelf: on ? "flex-end" : "flex-start",
        shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 2,
      }} />
    </View>
  );
}

function OpacitySlider({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const b = useBrand();
  const trackRef = useRef<ComponentRef<typeof View>>(null);
  const trackMetrics = useRef({ left: 0, width: 0 });
  const thumbScale = useRef(new Animated.Value(1)).current;
  const cbRef = useRef(onChange);
  cbRef.current = onChange;

  const measure = () => {
    trackRef.current?.measureInWindow?.((x, _y, w) => {
      if (w > 0) trackMetrics.current = { left: x, width: w };
    });
  };
  const updateFromPageX = (pageX: number) => {
    const { left, width } = trackMetrics.current;
    if (width <= 0) return;
    const raw = (pageX - left) / width;
    const clamped = Math.max(0.1, Math.min(1, raw));
    cbRef.current(Math.round(clamped * 100) / 100);
  };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        measure();
        updateFromPageX(e.nativeEvent.pageX);
        Animated.spring(thumbScale, { toValue: 1.24, useNativeDriver: true, tension: 300, friction: 20 }).start();
      },
      onPanResponderMove: (e) => { updateFromPageX(e.nativeEvent.pageX); },
      onPanResponderRelease: () => {
        Animated.spring(thumbScale, { toValue: 1, useNativeDriver: true, tension: 240, friction: 22 }).start();
      },
      onPanResponderTerminate: () => {
        Animated.spring(thumbScale, { toValue: 1, useNativeDriver: true, tension: 240, friction: 22 }).start();
      },
    }),
  ).current;

  const pct = Math.round(((value - 0.1) / 0.9) * 100);
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.medium, color: b.textPrimary }}>Backdrop intensity</Text>
        <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.accent, fontVariant: ["tabular-nums"] }}>
          {Math.round(value * 100)}%
        </Text>
      </View>
      <View
        ref={trackRef}
        onLayout={(e) => {
          trackMetrics.current.width = e.nativeEvent.layout.width;
          setTimeout(measure, 30);
        }}
        {...pan.panHandlers}
        style={{ height: 34, justifyContent: "center" }}
      >
        <View style={{ height: 6, borderRadius: 3, backgroundColor: b.surfaceGlass, overflow: "hidden" }}>
          <View style={{ width: `${Math.max(4, Math.min(100, pct))}%`, height: "100%", borderRadius: 3, backgroundColor: b.accent }} />
        </View>
        <Animated.View
          pointerEvents="none"
          style={{
            position: "absolute", left: `${Math.max(0, Math.min(100, pct))}%`, marginLeft: -11,
            width: 22, height: 22, borderRadius: 11, backgroundColor: "#FFFFFF",
            borderWidth: 2, borderColor: b.accent, shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 4, elevation: 4,
            transform: [{ scale: thumbScale }],
          }}
        />
      </View>
    </View>
  );
}

function PasswordInput({ label, value, onChange, placeholder }: {
  label: string; value: string; onChange: (v: string) => void; placeholder: string;
}) {
  const b = useBrand();
  const nudge = useKeyboardNudge();
  const [show, setShow] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.textSecondary }}>{label}</Text>
      <View style={{
        flexDirection: "row", alignItems: "center", borderRadius: 14,
        backgroundColor: b.surfaceGlass, borderWidth: 1, borderColor: focused ? b.accent : b.border, paddingHorizontal: 14,
      }}>
        <TextInput
          value={value}
          onChangeText={onChange}
          onFocus={() => { setFocused(true); nudge(); }}
          onBlur={() => setFocused(false)}
          secureTextEntry={!show}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={placeholder}
          placeholderTextColor={b.textFaint}
          style={[
            { flex: 1, paddingVertical: 12, color: b.textPrimary, fontFamily: fonts.body.regular, fontSize: 15 },
            Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
          ]}
        />
        <Tap onPress={() => setShow((v) => !v)} hitSlop={8} accessibilityLabel={show ? "Hide password" : "Show password"}>
          {show ? <EyeOff size={17} color={b.textSecondary} /> : <Eye size={17} color={b.textSecondary} />}
        </Tap>
      </View>
    </View>
  );
}

function SectionLabel({ title }: { title: string }) {
  const b = useBrand();
  return (
    <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, letterSpacing: 1, textTransform: "uppercase", color: b.textSecondary, paddingHorizontal: 4 }}>
      {title}
    </Text>
  );
}

function SettingRow({
  icon: Icon, label, sublabel, onPress, destructive = false, right, last = false,
}: {
  icon: React.ComponentType<{ size: number; color: string }>;
  label: string; sublabel?: string; onPress?: () => void; destructive?: boolean; right?: React.ReactNode; last?: boolean;
}) {
  const b = useBrand();
  return (
    <Tap onPress={onPress} disabled={!onPress}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, minHeight: 62, backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
      <View style={{
        width: 36, height: 36, borderRadius: 11,
        backgroundColor: destructive ? b.dangerSoft : b.accentSoft,
        alignItems: "center", justifyContent: "center",
      }}>
        <Icon size={18} color={destructive ? b.danger : b.accent} />
      </View>
      <View style={{ flex: 1, gap: 2, paddingVertical: 12, borderBottomWidth: last ? 0 : 1, borderBottomColor: b.border, justifyContent: "center" }}>
        <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: destructive ? b.danger : b.textPrimary }}>{label}</Text>
        {sublabel ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{sublabel}</Text> : null}
      </View>
      {right ?? (onPress ? <ChevronRight size={17} color={b.textFaint} /> : null)}
    </Tap>
  );
}

export default function CustomerSettingsScreen() {
  const b = useBrand();
  const card = useCardStyle();
  const qc = useQueryClient();
  const navigation = useNavigation();
  const { passwordChanged, logout } = useAuth();
  const {
    mode, setMode, glass, toggleGlass, glassPattern, setGlassPattern, glassOpacity, setGlassOpacity,
    accentKey, setAccent, setCustomAccent, accentLabel, customHex, customToHex, customGradient, customHistory, resetAppearance,
  } = useTheme();

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [confirmOut, setConfirmOut] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  const hasLen = pw.length >= 8;
  const hasMix = /[A-Za-z]/.test(pw) && /[0-9]/.test(pw);
  const matches = !!pw && pw === again;

  const savePassword = async () => {
    if (!hasLen) return toast.error("Password must be at least 8 characters");
    if (!hasMix) return toast.error("Password must contain letters and numbers");
    if (!matches) return toast.error("Passwords do not match");
    setPwBusy(true);
    try {
      await portal.changePassword(pw);
      setPwOpen(false);
      toast.success("Password updated — please sign in again");
      await passwordChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't update the password");
      setPwBusy(false);
    }
  };

  const syncAll = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      await qc.invalidateQueries();
      toast.success("All property and payment data refreshed");
    } finally {
      setSyncing(false);
    }
  };

  const refreshPush = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    try {
      const tok = await registerForPushAsync("maintenance", CUSTOMER_PUSH);
      if (tok) toast.success("Push notifications are enabled on this device");
      else toast.info("Enable notifications in your device settings to receive alerts");
    } catch {
      toast.error("Couldn't register notifications");
    } finally {
      setPushBusy(false);
    }
  };

  return (
    <Page>
      {/* Live Appearance Preview Card */}
      <SectionLabel title="Live Preview" />
      <View style={[card, { padding: 14, overflow: "hidden", gap: 10 }]}>
        {b.glass ? (
          <GlassBackdropLayer
            pattern={b.glassPattern}
            opacity={b.glassOpacity}
            isDark={b.isDark}
            accent={b.accent}
            secondary={b.accentSecondary}
            uid="settings-live-preview"
          />
        ) : null}
        <View style={{
          flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 16, overflow: "hidden",
          backgroundColor: b.surfaceCard, borderWidth: 1, borderColor: b.border,
        }}>
          <GlassSheen />
          <LinearGradient colors={[...b.accentGradient]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
            style={{ width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center" }}>
            <Sparkles size={18} color={b.accentInk} />
          </LinearGradient>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Civilier Home Theme</Text>
            <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>
              {mode === "dark" ? "Dark" : "Light"} · {glass ? "Liquid Glass" : "Solid"} · {accentLabel}
            </Text>
          </View>
          <View style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: b.accentSoft, borderWidth: 1, borderColor: b.accentBorder }}>
            <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.accent }}>Active</Text>
          </View>
        </View>
      </View>

      {/* Appearance Controls */}
      <SectionLabel title="Appearance" />
      <View style={[card, { padding: 16, gap: 16, overflow: "hidden" }]}>
        <GlassSheen />
        <View style={{ flexDirection: "row", gap: 10 }}>
          {(["light", "dark"] as const).map((m) => {
            const on = mode === m;
            const Icon = m === "light" ? Sun : Moon;
            return (
              <Tap key={m} onPress={() => setMode(m)} accessibilityRole="button" accessibilityState={{ selected: on }}
                style={{
                  flex: 1, paddingVertical: 14, paddingHorizontal: 14, borderRadius: 18, borderWidth: on ? 1.5 : 1,
                  borderColor: on ? b.accent : b.border,
                  backgroundColor: on ? b.accentSoft : b.surfaceGlass,
                  flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
                }}>
                <Icon size={17} color={on ? b.accent : b.textSecondary} />
                <Text style={{ fontSize: 14.5, fontFamily: on ? fonts.heading.semibold : fonts.body.medium, color: on ? b.textPrimary : b.textSecondary }}>
                  {m === "light" ? "Light" : "Dark"}
                </Text>
              </Tap>
            );
          })}
        </View>

        <View style={{ height: 1, backgroundColor: b.border }} />

        <Tap onPress={() => { smoothLayout(); toggleGlass(); }} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <View style={{ width: 36, height: 36, borderRadius: 11, backgroundColor: b.accentSoft, alignItems: "center", justifyContent: "center" }}>
            <Sparkles size={18} color={b.accent} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Liquid Glass</Text>
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
              Frosted translucent surfaces & optical depth
            </Text>
          </View>
          <SwitchPill on={glass} />
        </Tap>

        {glass ? (
          <View style={{ gap: 14, paddingTop: 4 }}>
            <View style={{ gap: 8 }}>
              <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.medium, color: b.textPrimary }}>Backdrop design</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
                {GLASS_PATTERNS.map((pat) => {
                  const on = glassPattern === pat.key;
                  return (
                    <Tap key={pat.key} onPress={() => setGlassPattern(pat.key)}
                      style={{
                        width: 86, borderRadius: 16, overflow: "hidden",
                        borderWidth: on ? 2 : 1, borderColor: on ? b.accent : b.border,
                        backgroundColor: b.isDark ? "#05060B" : "#DCE1EC",
                      }}>
                      <View style={{ height: 58, overflow: "hidden" }}>
                        <GlassBackdropLayer
                          pattern={pat.key}
                          opacity={glassOpacity}
                          isDark={b.isDark}
                          accent={b.accent}
                          secondary={b.accentSecondary}
                          uid={`thumb-${pat.key}`}
                        />
                        {on ? (
                          <View style={{ position: "absolute", top: 6, right: 6, width: 18, height: 18, borderRadius: 9, backgroundColor: b.accent, alignItems: "center", justifyContent: "center" }}>
                            <Check size={11} color={b.accentInk} strokeWidth={3} />
                          </View>
                        ) : null}
                      </View>
                      <View style={{ paddingHorizontal: 8, paddingVertical: 6, backgroundColor: b.surfaceCard }}>
                        <Text numberOfLines={1} style={{ fontSize: 11.5, fontFamily: on ? fonts.heading.semibold : fonts.body.medium, color: b.textPrimary }}>{pat.label}</Text>
                      </View>
                    </Tap>
                  );
                })}
              </ScrollView>
            </View>

            <OpacitySlider value={glassOpacity} onChange={setGlassOpacity} />
          </View>
        ) : null}

        <View style={{ height: 1, backgroundColor: b.border }} />

        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <View>
              <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Accent colour</Text>
              <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>{accentLabel}</Text>
            </View>
            <Tap onPress={resetAppearance} hitSlop={8} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <RotateCcw size={13} color={b.textSecondary} />
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>Reset</Text>
            </Tap>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            {(Object.values(ACCENTS) as (typeof ACCENTS)[PresetAccentKey][]).map((a) => {
              const on = accentKey === a.key;
              const hex = b.isDark ? a.hex : a.lightHex;
              const grad: readonly [string, string, string] = b.isDark ? a.grad : [a.lightHex, a.grad[1], a.lightHex];
              const ink = contrastInk(hex);
              return (
                <Tap key={a.key} onPress={() => setAccent(a.key)} accessibilityLabel={a.label} style={{ alignItems: "center", gap: 5 }}>
                  <View style={{
                    width: 44, height: 44, borderRadius: 22, padding: 3, borderWidth: 2,
                    borderColor: on ? hex : "transparent", alignItems: "center", justifyContent: "center",
                  }}>
                    <LinearGradient colors={grad} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
                      style={{ width: "100%", height: "100%", borderRadius: 19, alignItems: "center", justifyContent: "center" }}>
                      {on ? <Check size={16} color={ink} strokeWidth={3} /> : null}
                    </LinearGradient>
                  </View>
                  <Text style={{ fontSize: 11, fontFamily: on ? fonts.heading.semibold : fonts.body.regular, color: on ? b.textPrimary : b.textSecondary }}>{a.label}</Text>
                </Tap>
              );
            })}
            <ColorWheelOrb
              active={accentKey === "custom"}
              customHex={customHex}
              customToHex={customToHex}
              isGradient={customGradient}
              onPress={() => setPickerOpen(true)}
            />
          </View>
        </View>
      </View>

      <SectionLabel title="Account & Security" />
      <View style={[card, { overflow: "hidden" }]}>
        <GlassSheen />
        <SettingRow
          icon={KeyRound}
          label="Change Password"
          sublabel="Update your Civilier Home login password"
          onPress={() => { setPw(""); setAgain(""); setPwOpen(true); }}
        />
        <SettingRow
          icon={LogOut}
          label="Sign Out"
          sublabel="Log out of Civilier Home"
          destructive
          last
          onPress={() => setConfirmOut(true)}
        />
      </View>

      <SectionLabel title="Preferences & Data" />
      <View style={[card, { overflow: "hidden" }]}>
        <GlassSheen />
        {pushAvailable ? (
          <SettingRow
            icon={BellRing}
            label="Push Notifications"
            sublabel={pushBusy ? "Updating device registration…" : "Receive milestone, bill & support alerts"}
            onPress={refreshPush}
          />
        ) : null}
        <SettingRow
          icon={RefreshCw}
          label="Sync & Refresh Data"
          sublabel={syncing ? "Refreshing…" : "Fetch latest payments, bills & construction updates"}
          last
          onPress={syncAll}
        />
      </View>

      <SectionLabel title="Support & About" />
      <View style={[card, { overflow: "hidden" }]}>
        <GlassSheen />
        <SettingRow
          icon={LifeBuoy}
          label="Help & Support"
          sublabel="Report a problem or ask a question"
          onPress={() => openCustomerScreen("CustomerRequests", undefined, navigation.navigate as never)}
        />
        <SettingRow
          icon={Info}
          label="App Version"
          sublabel={`Civilier Home · ${Platform.OS === "ios" ? "iOS" : Platform.OS === "android" ? "Android" : "Web"}`}
          last
          right={<Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.textSecondary }}>{Constants.expoConfig?.version ?? "1.0.0"}</Text>}
        />
      </View>

      <ColorPickerSheet
        open={pickerOpen}
        initialHex={accentKey === "custom" ? customHex : b.accent}
        initialToHex={customToHex}
        initialGradient={accentKey === "custom" ? customGradient : false}
        history={customHistory}
        onApply={(hex, opts) => {
          setCustomAccent(hex, opts);
          toast.success(opts.gradient ? `Gradient set (${hex} → ${opts.toHex})` : `Accent colour set to ${hex}`);
        }}
        onClose={() => setPickerOpen(false)}
      />

      <BottomSheet open={pwOpen} onClose={() => setPwOpen(false)} title="Change Password">
        <PasswordInput label="New Password" value={pw} onChange={setPw} placeholder="Min 8 chars, letters + numbers" />
        <PasswordInput label="Confirm Password" value={again} onChange={setAgain} placeholder="Re-enter new password" />
        <View style={{ gap: 6, padding: 12, borderRadius: 14, backgroundColor: b.surfaceGlass, borderWidth: 1, borderColor: b.border }}>
          {[
            { ok: hasLen, text: "At least 8 characters" },
            { ok: hasMix, text: "Contains both letters and numbers" },
            { ok: matches, text: "Both passwords match" },
          ].map((r) => (
            <View key={r.text} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Check size={14} color={r.ok ? b.success : b.textFaint} strokeWidth={2.5} />
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: r.ok ? b.success : b.textSecondary }}>{r.text}</Text>
            </View>
          ))}
        </View>
        <View style={{ flexDirection: "row", gap: 10, paddingTop: 4 }}>
          <View style={{ flex: 1 }}><Button label="Cancel" kind="line" onPress={() => setPwOpen(false)} /></View>
          <View style={{ flex: 1 }}><Button label="Save Password" busy={pwBusy} onPress={savePassword} /></View>
        </View>
      </BottomSheet>

      <ConfirmSheet
        open={confirmOut}
        title="Sign out"
        message="You'll need your registered mobile number and password to sign back in."
        confirmLabel="Sign Out"
        destructive
        onClose={() => setConfirmOut(false)}
        onConfirm={() => { setConfirmOut(false); void logout(); }}
      />
    </Page>
  );
}
