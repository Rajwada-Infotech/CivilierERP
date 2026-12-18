// Employee sign-in: the e-mail on the employee's Employee Master record and the password HR set on Employee Portal Access.
import { useEffect, useState } from "react";
import { Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Eye, EyeOff } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { Body, Field, Input, Key, Label, Notice, SheetFrame, TitleBlock } from "@/components/sheet/Sheet";
import { colors, sheet as S } from "@/theme/colors";
import { biometricCheck, checkPin, getQuick, type Quick } from "@/services/quickLogin";

function Logo({ size = 52 }: { size?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, borderWidth: 1.5, borderColor: S.ink, backgroundColor: "#ffffff", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
      <Image source={require("../../../assets/branding/Civilier.png")} style={{ width: size * 0.72, height: size * 0.72 }} resizeMode="contain" />
    </View>
  );
}

/** Quick sign-in: PIN pad (and fingerprint when the app build has it). */
function QuickSignIn({ q, onPassword }: { q: Quick; onPassword: () => void }) {
  const { loginWithDevice } = useAuth();
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async (useBio: boolean, value = pin) => {
    setError(null); setBusy(true);
    try {
      if (useBio) { if (!(await biometricCheck())) { setBusy(false); return; } }
      else await checkPin(value);
      await loginWithDevice(q.id, q.secret);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't sign in.");
      setPin("");
      if (!(await getQuick())) onPassword();
    } finally { setBusy(false); }
  };
  useEffect(() => { if (q.bio) void go(true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const press = (d: string) => {
    if (busy) return;
    if (d === "⌫") { setPin((p) => p.slice(0, -1)); return; }
    const next = (pin + d).slice(0, 6);
    setPin(next);
    if (next.length === q.pin.length) void go(false, next);
  };
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: S.rule, padding: 16, gap: 16, alignItems: "center" }}>
      <Body size={14}>Welcome back, <Body size={14} weight="semibold">{q.name}</Body></Body>
      <Label>Enter your PIN</Label>
      <View style={{ flexDirection: "row", gap: 12 }}>
        {Array.from({ length: q.pin.length }).map((_, i) => (
          <View key={i} style={{ width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: S.ink, backgroundColor: i < pin.length ? S.ink : "transparent" }} />
        ))}
      </View>
      {error && <Notice>{error}</Notice>}
      <View style={{ width: 260, flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 12 }}>
        {["1", "2", "3", "4", "5", "6", "7", "8", "9", q.bio ? "👆" : "", "0", "⌫"].map((d, i) => (
          <Pressable key={i} disabled={!d || busy} onPress={() => (d === "👆" ? void go(true) : press(d))} accessibilityLabel={d === "👆" ? "Use fingerprint" : d === "⌫" ? "Delete" : d}
            style={{ width: 76, height: 56, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: d ? S.surface : "transparent" }}>
            <Body size={22} weight="semibold">{d}</Body>
          </Pressable>
        ))}
      </View>
      <Pressable onPress={onPassword} hitSlop={8}><Body size={13} color={S.graphite}>Use e-mail and password instead</Body></Pressable>
    </View>
  );
}

export default function LoginScreen() {
  const { login } = useAuth();
  const [quick, setQuick] = useState<Quick | null>(null);
  const [usePassword, setUsePassword] = useState(false);
  useEffect(() => { void getQuick().then(setQuick); }, []);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async () => {
    if (loading || !email || !password) return;
    setError(null);
    setLoading(true);
    try {
      await login(email.trim(), password);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid email or password.");
    } finally {
      setLoading(false);
    }
  };

  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: 12, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 }} keyboardShouldPersistTaps="handled">
          <SheetFrame>
            <TitleBlock eyebrow="CivilierERP · Employee Portal" title="Sign in" subtitle="Attendance, leave and payslips" action={<Logo />} />
            {quick && !usePassword ? <QuickSignIn q={quick} onPassword={() => setUsePassword(true)} /> : <>
            <View style={{ borderTopWidth: 1, borderTopColor: S.rule, padding: 16, gap: 16 }}>
              <Field label="Email Address">
                <Input value={email} placeholder="name@company.com" onChangeText={(t) => { setEmail(t); setError(null); }}
                  autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="emailAddress" />
              </Field>
              <Field label="Password">
                <Input value={password} placeholder="••••••••" onChangeText={(t) => { setPassword(t); setError(null); }}
                  secureTextEntry={!showPass} textContentType="password" onSubmitEditing={onSubmit}
                  right={
                    <Pressable onPress={() => setShowPass((v) => !v)} hitSlop={10} style={{ paddingHorizontal: 12, height: 44, justifyContent: "center" }}>
                      {showPass ? <EyeOff size={16} color={S.graphite} /> : <Eye size={16} color={S.graphite} />}
                    </Pressable>
                  } />
              </Field>
              {error && <Notice>{error}</Notice>}
              <Key tone="ink" label={loading ? "Signing in…" : "Sign in →"} onPress={onSubmit} disabled={loading || !email || !password} />
              <Label style={{ textAlign: "center" }}>No login yet? Ask HR to enable Employee Portal access</Label>
            </View>
            <View style={{ borderTopWidth: 1, borderTopColor: S.rule, padding: 16 }}>
              <Body size={11.5} color={S.graphite}>Forgot your password? HR can reset it from Employee Portal Access.</Body>
            </View>
            </>}
          </SheetFrame>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}
