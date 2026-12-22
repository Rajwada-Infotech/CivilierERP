// Home → "Phone check": what on this phone can stop on-duty tracking, each with a button to fix it. Shown while
// anything needs fixing (checked every time the app comes back to the front); reported to HR as well.
import { useEffect, useState } from "react";
import { AppState, Linking, View } from "react-native";
import * as Location from "expo-location";
import { ShieldAlert } from "lucide-react-native";
import { Body, Key, Panel } from "@/components/sheet/Sheet";
import { sheet as S } from "@/theme/colors";
import { appSettings, maker, openAutostart, openBattery } from "@/components/TrackingSetup";
import { onAppRefresh } from "@/services/refreshBus";
import { phoneProblems, readPhone, reportPhone, type PhoneReport, type PhoneStatus } from "@/services/phoneCheck";

export function PhoneCheck() {
  const [st, setSt] = useState<PhoneStatus | null>(null);
  const [rep, setRep] = useState<PhoneReport | null>(null);
  useEffect(() => {
    const run = async (force = false) => {
      const s = await readPhone().catch(() => null);
      if (!s) return;
      setSt(s);
      const r = await reportPhone(s, force);
      if (r) setRep(r);
    };
    void run(true);
    const sub = AppState.addEventListener("change", (a) => { if (a === "active") void run(); });
    const off = onAppRefresh(() => void run(true));
    return () => { sub.remove(); off(); };
  }, []);
  if (!st) return null;
  const probs = phoneProblems(st);
  const gaps = rep?.gaps?.gaps ?? 0;
  if (!probs.length && !gaps) return null;
  const fix = (key: string) => {
    if (key === "battery") return void openBattery();
    if (key === "gps") return void Location.enableNetworkProviderAsync().catch(() => Linking.openSettings());
    return void appSettings();
  };
  return (
    <Panel title="Phone check" icon={<ShieldAlert size={14} color={probs.length ? S.red : S.ink} />} style={probs.length ? { borderColor: S.red } : undefined}>
      {probs.length ? (
        <Body size={12.5} color={S.ink2}>These settings can stop Civilier while you're on duty, and that time can't be counted. Fix them once:</Body>
      ) : <Body size={12.5} color={S.ink2}>Your phone settings look fine now.</Body>}
      {probs.map((p, i) => (
        <View key={i} style={{ borderTopWidth: 1, borderTopColor: S.ruleSoft, paddingTop: 8, gap: 6 }}>
          <Body size={13}>• {p.text}</Body>
          <Key label="Fix" onPress={() => fix(p.key)} style={{ alignSelf: "flex-start", paddingHorizontal: 16 }} />
        </View>
      ))}
      {probs.some((p) => p.key === "battery") && ["vivo", "oppo", "xiaomi", "oneplus"].includes(maker()) && (
        <Key label="Also turn on Autostart" onPress={() => void openAutostart(maker())} style={{ alignSelf: "flex-start", paddingHorizontal: 16 }} />
      )}
      {gaps > 0 && (
        <Body size={12} color={S.graphite}>
          Tracking stopped {gaps} time{gaps === 1 ? "" : "s"} in the last {rep?.days ?? 30} days ({Math.round((rep?.gaps.minutes ?? 0) / 60 * 10) / 10} h).
          {probs.length ? " Fixing the settings above stops this." : " Keep Civilier locked in Recent Apps."}
        </Body>
      )}
    </Panel>
  );
}
