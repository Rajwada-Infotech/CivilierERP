// Profile → Quick sign-in: turn on with a 4–6 digit PIN (entered twice) and, where the phone and app build support it,
// fingerprint / face. Turn off any time. See services/quickLogin.ts.
import React, { useEffect, useState } from "react";
import { reportError } from "@/services/errorReport";
import { Pressable, View } from "react-native";
import { KeyRound } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { Body, Field, Input, Key, Panel } from "@/components/sheet/Sheet";
import { BottomSheet, dialog } from "@/components/ui/Kit";
import { sheet as S } from "@/theme/colors";
import { biometricAvailable, disableQuick, enrollQuick, getQuick, type Quick } from "@/services/quickLogin";

/** If this panel ever fails, hide just the panel (and report it) instead of the whole Profile screen. */
class PanelGuard extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { void reportError(error, { screen: "Profile/QuickSignIn" }); }
  render() { return this.state.failed ? null : this.props.children; }
}
export function QuickSignInPanel() { return <PanelGuard><QuickSignInInner /></PanelGuard>; }

function QuickSignInInner() {
  const { currentUser } = useAuth();
  const [q, setQ] = useState<Quick | null>(null);
  const [bioOk, setBioOk] = useState(false);
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [bio, setBio] = useState(false);
  const [busy, setBusy] = useState(false);
  const reload = () => { void getQuick().then(setQ); };
  useEffect(() => { reload(); void biometricAvailable().then(setBioOk); }, []);
  const valid = /^\d{4,6}$/.test(pin) && pin === pin2;
  const turnOn = async () => {
    setBusy(true);
    try { await enrollQuick(pin, currentUser?.name?.split(" ")[0] ?? "", bio && bioOk, currentUser?.email); setOpen(false); setPin(""); setPin2(""); reload(); dialog.show("Quick sign-in is on", "Next time, sign in with your PIN."); }
    catch (e) { dialog.show("Couldn't turn on", e instanceof Error ? e.message : "Try again."); }
    finally { setBusy(false); }
  };
  return (
    <Panel title="Quick sign-in" icon={<KeyRound size={14} color={S.ink} />}>
      <Body size={12.5} color={S.ink2}>
        {q ? `On — sign in with your ${q.pin.length}-digit PIN${q.bio ? " or fingerprint" : ""}. Works for 90 days on this phone.`
          : "Sign in with a PIN instead of your password when your session ends."}
      </Body>
      {q ? <Key label="Turn off" onPress={() => dialog.show("Turn off quick sign-in?", "You'll need your password to sign in.",
          [{ text: "Keep it", style: "cancel" }, { text: "Turn off", style: "destructive", onPress: () => { void disableQuick().then(reload); } }])} />
        : <Key tone="ink" label="Turn on" onPress={() => setOpen(true)} />}
      {/* Mounted only while open: a closed full-screen Modal kept on the page could leave a grey cover on some phones. */}
      {open && <BottomSheet open onClose={() => setOpen(false)}>
        <Body size={16} weight="semibold">Set a PIN</Body>
        <Field label="PIN (4–6 digits)"><Input value={pin} onChangeText={(t) => setPin(t.replace(/\D/g, "").slice(0, 6))} keyboardType="number-pad" secureTextEntry maxLength={6} /></Field>
        <Field label="PIN again"><Input value={pin2} onChangeText={(t) => setPin2(t.replace(/\D/g, "").slice(0, 6))} keyboardType="number-pad" secureTextEntry maxLength={6} /></Field>
        {pin2.length >= 4 && pin !== pin2 && <Body size={12} color={S.red}>The PINs don't match.</Body>}
        {bioOk && (
          <Pressable onPress={() => setBio((b) => !b)} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: S.ink, backgroundColor: bio ? S.ink : "transparent" }} />
            <Body>Also use fingerprint / face</Body>
          </Pressable>
        )}
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Key label="Cancel" onPress={() => setOpen(false)} style={{ flex: 1 }} />
          <Key tone="ink" label={busy ? "Turning on…" : "Turn on"} disabled={!valid || busy} onPress={() => void turnOn()} style={{ flex: 2 }} />
        </View>
      </BottomSheet>}
    </Panel>
  );
}
