// Civilier Home Sign-In — flagship Apple iOS HIG Liquid Glass card with symmetric padding/borders,
// real frosted BlurView on native, high-contrast app emblem, icon-aligned inputs, and seamless keyboard handling.
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { ActivityIndicator, Animated, Platform, Pressable, Text, TextInput, View } from "react-native";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  AlertCircle, ArrowRight, ChevronDown, ChevronUp, Eye, EyeOff, Lock, Moon, Phone, ShieldCheck, Sun,
} from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { LogoRing } from "@/components/LogoRing";
import { WelcomeOverlay } from "@/components/WelcomeOverlay";
import { KeyboardAvoid, KeyboardScrollView, useKeyboardVisible } from "@/components/KeyboardAvoid";
import { GlassScreen, GlassSheen, Tap, webGlassStyle } from "@/customer/ui";
import { useBrand, useTheme } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";

const NAV_HOLD_MS = 1800;

export default function LoginScreen() {
  const b = useBrand();
  const { mode, toggleMode } = useTheme();
  const insets = useSafeAreaInsets();
  const kbVisible = useKeyboardVisible();
  const { loginCustomer } = useAuth();
  const passRef = useRef<ComponentRef<typeof TextInput>>(null);

  const [mobile, setMobile] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [focusField, setFocusField] = useState<"mobile" | "password" | null>(null);
  const [showHint, setShowHint] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loginSuccess, setLoginSuccess] = useState(false);
  const [loginName, setLoginName] = useState("");

  const cardFade = useRef(new Animated.Value(0)).current;
  const cardY = useRef(new Animated.Value(16)).current;
  useEffect(() => {
    Animated.parallel([
      Animated.timing(cardFade, { toValue: 1, duration: 400, useNativeDriver: true }),
      Animated.timing(cardY, { toValue: 0, duration: 400, useNativeDriver: true }),
    ]).start();
  }, [cardFade, cardY]);

  const onSubmit = async () => {
    if (loading || loginSuccess) return;
    const m = mobile.trim();
    if (!m || !password) {
      setError("Enter your registered mobile number and password.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await loginCustomer(m, password, (user) => {
        setLoginName(user.name || "");
        setLoginSuccess(true);
      }, NAV_HOLD_MS);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid mobile number or password.");
      setLoading(false);
    }
  };

  const fieldBox = (key: "mobile" | "password") => {
    const active = focusField === key;
    return {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      borderRadius: 14,
      minHeight: 52,
      paddingHorizontal: 14,
      backgroundColor: b.isDark
        ? active ? "#2C2C2E" : "rgba(255,255,255,0.06)"
        : active ? "#FFFFFF" : "#F2F2F7",
      borderWidth: 1,
      borderColor: active ? b.accent : b.isDark ? "rgba(255,255,255,0.12)" : "rgba(60,60,67,0.14)",
    };
  };

  const cardShellBg = b.isDark
    ? b.glass ? "rgba(22, 24, 34, 0.52)" : "#14151A"
    : b.glass ? "rgba(255, 255, 255, 0.62)" : "#FFFFFF";
  const cardBorder = b.isDark
    ? b.glass ? "rgba(255, 255, 255, 0.22)" : "rgba(255,255,255,0.12)"
    : b.glass ? "rgba(255, 255, 255, 0.90)" : "rgba(42,38,30,0.14)";

  return (
    <GlassScreen>
      <KeyboardAvoid style={{ flex: 1 }}>
        <KeyboardScrollView
          autoAvoid={false}
          extraBottom={24}
          contentContainerStyle={{
            flexGrow: 1,
            paddingHorizontal: 20,
            paddingTop: Math.max(insets.top, 14) + 8,
            paddingBottom: Math.max(insets.bottom, 16) + 12,
          }}
          showsVerticalScrollIndicator={false}
        >
          {/* Top header bar inside safe layout (never overlaps card on small screens) */}
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
            <View style={{
              flexDirection: "row", alignItems: "center", gap: 6,
              paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999,
              backgroundColor: b.accentSoft, borderWidth: 1, borderColor: b.accentBorder,
            }}>
              <ShieldCheck size={13} color={b.accent} />
              <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.accent }}>Customer Portal</Text>
            </View>

            <Tap
              onPress={toggleMode}
              accessibilityLabel={mode === "dark" ? "Switch to Light mode" : "Switch to Dark mode"}
              style={({ pressed }) => ({
                flexDirection: "row", alignItems: "center", gap: 6,
                paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999,
                backgroundColor: cardShellBg, borderWidth: 1, borderColor: cardBorder,
                opacity: pressed ? 0.72 : 1,
              })}
            >
              {mode === "dark" ? <Sun size={14} color={b.accent} /> : <Moon size={14} color={b.accent} />}
              <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
                {mode === "dark" ? "Light" : "Dark"}
              </Text>
            </Tap>
          </View>

          {/* Centered Login Card */}
          <View style={{ flex: 1, justifyContent: kbVisible ? "flex-start" : "center", paddingTop: kbVisible ? 12 : 0 }}>
            <Animated.View style={{ opacity: cardFade, transform: [{ translateY: cardY }], maxWidth: 410, width: "100%", alignSelf: "center", gap: 18 }}>
              <View
                style={[
                  {
                    borderRadius: 26,
                    overflow: "hidden",
                    backgroundColor: cardShellBg,
                    borderWidth: 1,
                    borderColor: cardBorder,
                    ...(Platform.OS === "web" || !b.glass
                      ? b.isDark
                        ? {}
                        : { shadowColor: "#0F172A", shadowOpacity: 0.08, shadowRadius: 24, shadowOffset: { width: 0, height: 10 }, elevation: 3 }
                      : {}),
                  },
                  b.glass ? webGlassStyle("card") : null,
                ]}
              >
                <GlassSheen />

                <View style={{ paddingHorizontal: 22, paddingVertical: 26, gap: 20 }}>
                  {/* Brand Header */}
                  <View style={{ alignItems: "center", gap: 8 }}>
                    <LogoRing size={66} />
                    <Text style={{ marginTop: 6, fontSize: 25, fontFamily: fonts.heading.bold, letterSpacing: -0.5, color: b.textPrimary }}>
                      Civilier Home
                    </Text>
                    <Text style={{ color: b.textSecondary, fontSize: 13.5, fontFamily: fonts.body.regular, textAlign: "center", lineHeight: 19 }}>
                      Track your home, payments, documents & support
                    </Text>
                  </View>

                  {/* Form Fields */}
                  <View style={{ gap: 14 }}>
                    <View style={{ gap: 6 }}>
                      <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.textSecondary, paddingLeft: 2 }}>
                        Mobile Number
                      </Text>
                      <View style={fieldBox("mobile")}>
                        <View style={{ width: 22, alignItems: "center", marginRight: 10 }}>
                          <Phone size={17} color={focusField === "mobile" ? b.accent : b.textFaint} />
                        </View>
                        <TextInput
                          accessibilityLabel="Mobile Number"
                          value={mobile}
                          onChangeText={(t) => { setMobile(t); setError(null); }}
                          onFocus={() => setFocusField("mobile")}
                          onBlur={() => setFocusField((f) => (f === "mobile" ? null : f))}
                          placeholder="Registered mobile number"
                          placeholderTextColor={b.textFaint}
                          autoCapitalize="none"
                          autoCorrect={false}
                          keyboardType="phone-pad"
                          textContentType="telephoneNumber"
                          returnKeyType="next"
                          onSubmitEditing={() => passRef.current?.focus()}
                          style={[
                            { flex: 1, minWidth: 0, paddingVertical: 12, fontSize: 15, fontFamily: fonts.body.regular, color: b.textPrimary },
                            Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
                          ]}
                        />
                      </View>
                    </View>

                    <View style={{ gap: 6 }}>
                      <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.textSecondary, paddingLeft: 2 }}>
                        Password
                      </Text>
                      <View style={fieldBox("password")}>
                        <View style={{ width: 22, alignItems: "center", marginRight: 10 }}>
                          <Lock size={17} color={focusField === "password" ? b.accent : b.textFaint} />
                        </View>
                        <TextInput
                          ref={passRef}
                          accessibilityLabel="Password"
                          value={password}
                          onChangeText={(t) => { setPassword(t); setError(null); }}
                          onFocus={() => setFocusField("password")}
                          onBlur={() => setFocusField((f) => (f === "password" ? null : f))}
                          placeholder="Enter your password"
                          placeholderTextColor={b.textFaint}
                          secureTextEntry={!showPass}
                          textContentType="password"
                          returnKeyType="go"
                          onSubmitEditing={onSubmit}
                          style={[
                            { flex: 1, minWidth: 0, paddingVertical: 12, fontSize: 15, fontFamily: fonts.body.regular, color: b.textPrimary },
                            Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
                          ]}
                        />
                        <Pressable
                          onPress={() => setShowPass((v) => !v)}
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel={showPass ? "Hide password" : "Show password"}
                          style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center", marginLeft: 4 }}
                        >
                          {showPass ? <EyeOff size={18} color={b.textSecondary} /> : <Eye size={18} color={b.textSecondary} />}
                        </Pressable>
                      </View>
                    </View>

                    {error ? (
                      <View style={{
                        flexDirection: "row", alignItems: "center", gap: 8,
                        paddingHorizontal: 13, paddingVertical: 10, borderRadius: 12,
                        backgroundColor: b.dangerSoft, borderWidth: 1, borderColor: `${b.danger}40`,
                      }}>
                        <AlertCircle size={15} color={b.danger} />
                        <Text style={{ fontSize: 13, flex: 1, color: b.danger, fontFamily: fonts.body.medium }}>{error}</Text>
                      </View>
                    ) : null}

                    {/* Sign In Button */}
                    <Tap
                      onPress={onSubmit}
                      disabled={loading || loginSuccess}
                      accessibilityRole="button"
                      accessibilityLabel="Sign In"
                      style={({ pressed }) => ({
                        marginTop: 4,
                        borderRadius: 14,
                        overflow: "hidden",
                        backgroundColor: b.isGradient ? undefined : b.accent,
                        opacity: loading || loginSuccess ? 0.65 : pressed ? 0.88 : 1,
                        transform: [{ scale: pressed ? 0.985 : 1 }],
                      })}
                    >
                      {b.isGradient ? (
                        <LinearGradient
                          colors={[...b.accentGradient]}
                          start={{ x: 0, y: 0 }}
                          end={{ x: 1, y: 1 }}
                          style={{ height: 50, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 }}
                        >
                          {loading ? (
                            <>
                              <ActivityIndicator size="small" color={b.accentInk} />
                              <Text style={{ color: b.accentInk, fontSize: 15.5, fontFamily: fonts.heading.semibold }}>Signing in…</Text>
                            </>
                          ) : (
                            <>
                              <Text style={{ color: b.accentInk, fontSize: 15.5, fontFamily: fonts.heading.semibold }}>Sign In</Text>
                              <ArrowRight size={17} color={b.accentInk} />
                            </>
                          )}
                        </LinearGradient>
                      ) : (
                        <View style={{ height: 50, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 }}>
                          {loading ? (
                            <>
                              <ActivityIndicator size="small" color={b.accentInk} />
                              <Text style={{ color: b.accentInk, fontSize: 15.5, fontFamily: fonts.heading.semibold }}>Signing in…</Text>
                            </>
                          ) : (
                            <>
                              <Text style={{ color: b.accentInk, fontSize: 15.5, fontFamily: fonts.heading.semibold }}>Sign In</Text>
                              <ArrowRight size={17} color={b.accentInk} />
                            </>
                          )}
                        </View>
                      )}
                    </Tap>
                  </View>

                  {/* Collapsible Help Row */}
                  <View style={{ gap: 10, paddingTop: 2 }}>
                    <Tap
                      onPress={() => setShowHint((v) => !v)}
                      style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, paddingVertical: 4 }}
                    >
                      <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.medium, color: b.accent }}>
                        First time signing in?
                      </Text>
                      {showHint ? <ChevronUp size={14} color={b.accent} /> : <ChevronDown size={14} color={b.accent} />}
                    </Tap>

                    {showHint ? (
                      <View style={{
                        borderRadius: 12, backgroundColor: b.accentSoft, borderWidth: 1, borderColor: b.accentBorder,
                        paddingHorizontal: 13, paddingVertical: 10,
                      }}>
                        <Text style={{ color: b.textSecondary, fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, textAlign: "center" }}>
                          Default password is the{" "}
                          <Text style={{ color: b.textPrimary, fontFamily: fonts.heading.semibold }}>first 4 letters of your name</Text> +{" "}
                          <Text style={{ color: b.textPrimary, fontFamily: fonts.heading.semibold }}>last 4 digits of your mobile</Text>, in small letters.
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              </View>

              <Text style={{ color: b.textFaint, fontSize: 12, fontFamily: fonts.body.regular, textAlign: "center" }}>
                Staff member? Use the Civilier CRM app.
              </Text>
            </Animated.View>
          </View>
        </KeyboardScrollView>
      </KeyboardAvoid>

      {loginSuccess ? <WelcomeOverlay name={loginName} durationMs={NAV_HOLD_MS} /> : null}
    </GlassScreen>
  );
}
