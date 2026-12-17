// The Civilier CRM sign-in — futuristic dark glass card over a cosmic aurora backdrop, with dark translucent inputs,
// dual-tone gradient Sign In button, and accessible labels.
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { AlertCircle, ArrowRight, Eye, EyeOff, Lock, Mail } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { GradientText } from "@/components/GradientText";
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
    backgroundColor: focusField === key ? "rgba(255,255,255,0.09)" : "rgba(255,255,255,0.055)",
    borderWidth: 1,
    borderColor: focusField === key ? b.accent : "rgba(255,255,255,0.12)",
  });

  return (
    <View style={{ flex: 1, backgroundColor: "#040714" }}>
      <LinearGradient
        colors={["#040714", "#09122D", "#12214E", "#050918"]}
        locations={[0, 0.35, 0.72, 1]}
        start={{ x: 0.1, y: 0 }}
        end={{ x: 0.9, y: 1 }}
        style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
      />
      <LinearGradient
        pointerEvents="none"
        colors={["rgba(56,189,248,0.22)", "transparent"]}
        start={{ x: 1, y: 0 }}
        end={{ x: 0.2, y: 0.65 }}
        style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
      />
      <LinearGradient
        pointerEvents="none"
        colors={["rgba(16,185,129,0.13)", "transparent"]}
        start={{ x: 0, y: 1 }}
        end={{ x: 0.7, y: 0.35 }}
        style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
      />

      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: 20 }} keyboardShouldPersistTaps="handled">
          <Animated.View style={{ opacity: cardFade, transform: [{ translateY: cardY }], maxWidth: 420, width: "100%", alignSelf: "center" }}>
            <View
              style={{
                borderRadius: 28,
                padding: 24,
                overflow: "hidden",
                backgroundColor: "rgba(10, 15, 34, 0.88)",
                borderWidth: 1,
                borderColor: "rgba(56,189,248,0.22)",
                shadowColor: "#0EA5E9",
                shadowOpacity: 0.22,
                shadowRadius: 28,
                shadowOffset: { width: 0, height: 12 },
                elevation: 10,
              }}
            >
              <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, height: 1, backgroundColor: "rgba(255,255,255,0.22)" }} />

              <View style={{ alignItems: "center", marginBottom: 26 }}>
                <View style={{ padding: 4, borderRadius: 40, backgroundColor: "rgba(255,255,255,0.06)", borderWidth: 1, borderColor: "rgba(255,255,255,0.12)" }}>
                  <LogoRing size={64} />
                </View>
                <View style={{ marginTop: 14 }}>
                  <GradientText style={{ fontSize: 26, fontFamily: fonts.heading.bold, letterSpacing: -0.5 }} colors={["#38BDF8", "#60A5FA", "#34D399"]}>
                    Civilier CRM
                  </GradientText>
                </View>
                <Text style={{ color: "rgba(226,232,240,0.62)", fontSize: 13, fontFamily: fonts.body.regular, marginTop: 6, textAlign: "center" }}>
                  Sign in with your CivilierERP staff account
                </Text>
              </View>

              <View style={{ gap: 14 }}>
                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: "rgba(226,232,240,0.72)", letterSpacing: 0.3, paddingLeft: 2 }}>
                    Email Address
                  </Text>
                  <View style={fieldStyle("email")}>
                    <Mail size={17} color={focusField === "email" ? b.accent : "rgba(226,232,240,0.45)"} />
                    <TextInput
                      accessibilityLabel="Email Address"
                      value={email}
                      onChangeText={(t) => { setEmail(t); setError(null); }}
                      onFocus={() => setFocusField("email")}
                      onBlur={() => setFocusField((f) => (f === "email" ? null : f))}
                      placeholder="name@company.com"
                      placeholderTextColor="rgba(226,232,240,0.35)"
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="email-address"
                      textContentType="emailAddress"
                      returnKeyType="next"
                      style={{ flex: 1, minWidth: 0, height: 52, fontSize: 15, fontFamily: fonts.body.regular, color: "#F8FAFC" }}
                    />
                  </View>
                </View>

                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: "rgba(226,232,240,0.72)", letterSpacing: 0.3, paddingLeft: 2 }}>
                    Password
                  </Text>
                  <View style={fieldStyle("password")}>
                    <Lock size={17} color={focusField === "password" ? b.accent : "rgba(226,232,240,0.45)"} />
                    <TextInput
                      accessibilityLabel="Password"
                      value={password}
                      onChangeText={(t) => { setPassword(t); setError(null); }}
                      onFocus={() => setFocusField("password")}
                      onBlur={() => setFocusField((f) => (f === "password" ? null : f))}
                      placeholder="Enter your password"
                      placeholderTextColor="rgba(226,232,240,0.35)"
                      secureTextEntry={!showPass}
                      textContentType="password"
                      returnKeyType="go"
                      onSubmitEditing={onSubmit}
                      style={{ flex: 1, minWidth: 0, height: 52, fontSize: 15, fontFamily: fonts.body.regular, color: "#F8FAFC" }}
                    />
                    <Pressable onPress={() => setShowPass((v) => !v)} hitSlop={10} accessibilityRole="button" accessibilityLabel={showPass ? "Hide password" : "Show password"}>
                      {showPass ? <EyeOff size={18} color="rgba(226,232,240,0.65)" /> : <Eye size={18} color="rgba(226,232,240,0.65)" />}
                    </Pressable>
                  </View>
                </View>

                {error ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 14, backgroundColor: "rgba(251,113,133,0.16)", borderWidth: 1, borderColor: "rgba(251,113,133,0.35)" }}>
                    <AlertCircle size={15} color="#FB7185" />
                    <Text style={{ fontSize: 13, flex: 1, color: "#FDA4AF", fontFamily: fonts.body.medium }}>{error}</Text>
                  </View>
                ) : null}

                <Pressable
                  onPress={onSubmit}
                  disabled={loading || loginSuccess}
                  accessibilityRole="button"
                  accessibilityLabel="Sign In"
                  style={({ pressed }) => ({
                    marginTop: 6,
                    borderRadius: 16,
                    overflow: "hidden",
                    opacity: loading || loginSuccess ? 0.65 : pressed ? 0.88 : 1,
                    transform: [{ scale: pressed ? 0.985 : 1 }],
                    shadowColor: b.accent,
                    shadowOpacity: 0.35,
                    shadowRadius: 16,
                    shadowOffset: { width: 0, height: 6 },
                    elevation: 6,
                  })}
                >
                  <LinearGradient
                    colors={b.accentGradient}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={{ height: 52, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 }}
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
                  </LinearGradient>
                </Pressable>
              </View>
            </View>
          </Animated.View>
        </ScrollView>
      </KeyboardAvoidingView>

      {loginSuccess && <WelcomeOverlay name={loginName} durationMs={NAV_HOLD_MS} />}
    </View>
  );
}
