// The Civilier CRM sign-in — futuristic dark glass card over a cosmic aurora backdrop, with dark translucent inputs,
// dual-tone gradient Sign In button, and accessible labels.
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, Pressable, Text, TextInput, View } from "react-native";
import { KeyboardAvoid, KeyboardScrollView } from "@/components/KeyboardAvoid";
import { AlertCircle, ArrowRight, Eye, EyeOff, Lock, Mail } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { LogoRing } from "@/components/LogoRing";
import { WelcomeOverlay } from "@/components/WelcomeOverlay";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";

const NAV_HOLD_MS = 1800;

export default function LoginScreen() {
  const b = useBrand();
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [focusField, setFocusField] = useState<"email" | "password" | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loginSuccess, setLoginSuccess] = useState(false);
  const [loginName, setLoginName] = useState("");

  const cardFade = useRef(new Animated.Value(0)).current;
  const cardY = useRef(new Animated.Value(20)).current;
  useEffect(() => {
    Animated.parallel([
      Animated.timing(cardFade, { toValue: 1, duration: 480, useNativeDriver: true }),
      Animated.timing(cardY, { toValue: 0, duration: 480, useNativeDriver: true }),
    ]).start();
  }, [cardFade, cardY]);

  const onSubmit = async () => {
    if (loading) return;
    if (!email.trim() || !password) {
      setError("Enter your email address and password.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await login(email.trim(), password, (user) => {
        setLoginName(user.name || "");
        setLoginSuccess(true);
      }, NAV_HOLD_MS);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid email or password.");
      setLoading(false);
    }
  };

  const fieldStyle = (key: "email" | "password") => ({
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 12,
    height: 54,
    paddingHorizontal: 15,
    borderRadius: 16,
    backgroundColor: b.isDark ? (focusField === key ? "#2C2C2E" : "#1C1C1E") : (focusField === key ? "#FFFFFF" : "#F2F2F7"),
    borderWidth: 1,
    borderColor: focusField === key ? b.accent : b.border,
  });

  return (
    <View style={{ flex: 1, backgroundColor: b.surface }}>
      <KeyboardAvoid style={{ flex: 1 }}>
        <KeyboardScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: 20 }}>
          <Animated.View style={{ opacity: cardFade, transform: [{ translateY: cardY }], maxWidth: 420, width: "100%", alignSelf: "center" }}>
            <View
              style={{
                borderRadius: 24,
                padding: 24,
                overflow: "hidden",
                backgroundColor: b.surfaceCard,
                borderWidth: 1,
                borderColor: b.border,
                shadowColor: "#000000",
                shadowOpacity: b.isDark ? 0 : 0.06,
                shadowRadius: b.isDark ? 0 : 12,
                shadowOffset: { width: 0, height: 4 },
                elevation: b.isDark ? 0 : 3,
              }}
            >
              <View style={{ alignItems: "center", marginBottom: 26 }}>
                <View style={{ padding: 4, borderRadius: 40, backgroundColor: b.isDark ? "#2C2C2E" : "#F2F2F7", borderWidth: 1, borderColor: b.border }}>
                  <LogoRing size={64} />
                </View>
                <Text style={{ marginTop: 14, fontSize: 25, fontFamily: fonts.heading.bold, letterSpacing: -0.5, color: b.textPrimary }}>
                  Civilier CRM
                </Text>
                <Text style={{ color: b.textSecondary, fontSize: 13, fontFamily: fonts.body.regular, marginTop: 6, textAlign: "center" }}>
                  Sign in with your CivilierERP staff account
                </Text>
              </View>

              <View style={{ gap: 14 }}>
                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.textSecondary, letterSpacing: 0.3, paddingLeft: 2 }}>
                    Email Address
                  </Text>
                  <View style={fieldStyle("email")}>
                    <Mail size={17} color={focusField === "email" ? b.accent : b.textFaint} />
                    <TextInput
                      accessibilityLabel="Email Address"
                      value={email}
                      onChangeText={(t) => { setEmail(t); setError(null); }}
                      onFocus={() => setFocusField("email")}
                      onBlur={() => setFocusField((f) => (f === "email" ? null : f))}
                      placeholder="name@company.com"
                      placeholderTextColor={b.textFaint}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="email-address"
                      textContentType="emailAddress"
                      returnKeyType="next"
                      style={{ flex: 1, minWidth: 0, height: 52, fontSize: 15, fontFamily: fonts.body.regular, color: b.textPrimary }}
                    />
                  </View>
                </View>

                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.textSecondary, letterSpacing: 0.3, paddingLeft: 2 }}>
                    Password
                  </Text>
                  <View style={fieldStyle("password")}>
                    <Lock size={17} color={focusField === "password" ? b.accent : b.textFaint} />
                    <TextInput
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
                      style={{ flex: 1, minWidth: 0, height: 52, fontSize: 15, fontFamily: fonts.body.regular, color: b.textPrimary }}
                    />
                    <Pressable onPress={() => setShowPass((v) => !v)} hitSlop={10} accessibilityRole="button" accessibilityLabel={showPass ? "Hide password" : "Show password"}>
                      {showPass ? <EyeOff size={18} color={b.textSecondary} /> : <Eye size={18} color={b.textSecondary} />}
                    </Pressable>
                  </View>
                </View>

                {error ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 14, backgroundColor: b.dangerSoft, borderWidth: 1, borderColor: b.isDark ? "rgba(248,113,113,0.28)" : "rgba(225,29,72,0.25)" }}>
                    <AlertCircle size={15} color={b.danger} />
                    <Text style={{ fontSize: 13, flex: 1, color: b.danger, fontFamily: fonts.body.medium }}>{error}</Text>
                  </View>
                ) : null}

                <Pressable
                  onPress={onSubmit}
                  disabled={loading || loginSuccess}
                  accessibilityRole="button"
                  accessibilityLabel="Sign In"
                  style={({ pressed }) => ({
                    marginTop: 6,
                    height: 52,
                    borderRadius: 16,
                    backgroundColor: b.accent,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 8,
                    opacity: loading || loginSuccess ? 0.65 : pressed ? 0.88 : 1,
                    transform: [{ scale: pressed ? 0.985 : 1 }],
                  })}
                >
                  {loading ? (
                    <>
                      <ActivityIndicator size="small" color="#FFFFFF" />
                      <Text style={{ color: "#FFFFFF", fontSize: 15, fontFamily: fonts.heading.semibold }}>Signing in…</Text>
                    </>
                  ) : (
                    <>
                      <Text style={{ color: "#FFFFFF", fontSize: 15, fontFamily: fonts.heading.semibold }}>Sign In</Text>
                      <ArrowRight size={17} color="#FFFFFF" />
                    </>
                  )}
                </Pressable>
              </View>
            </View>
          </Animated.View>
        </KeyboardScrollView>
      </KeyboardAvoid>

      {loginSuccess && <WelcomeOverlay name={loginName} durationMs={NAV_HOLD_MS} />}
    </View>
  );
}
