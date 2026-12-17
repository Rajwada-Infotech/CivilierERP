// New app build (APK) check. On start and whenever the app comes back to the front it asks the server for the newest
// Employee Portal build published in APK Manager (GET /api/app-releases/latest?app=employee, public). If it is newer
// than this phone's build, a prompt offers the download; a build HR marked "mandatory" blocks the app until installed.
// (Small fixes still arrive over the air — UpdatePrompt.tsx; this is for a new APK.)
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, Modal, Platform, View } from "react-native";
import Constants from "expo-constants";
import { Smartphone } from "lucide-react-native";
import { Body, Key, Label, TitleText } from "@/components/sheet/Sheet";
import { sheet as S } from "@/theme/colors";
import { apiUrl } from "@/utils/apiBase";

type Latest = { available: boolean; versionCode?: number; versionName?: string | null; releaseNotes?: string | null; mandatory?: boolean; downloadPath?: string };

const installedCode = () => Number(Constants.nativeBuildVersion ?? 0) || 0;

export function AppVersionGate() {
  const [latest, setLatest] = useState<Latest | null>(null);
  const later = useRef<number | null>(null);
  const check = useCallback(async () => {
    if (Platform.OS !== "android") return;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 10_000);
      const res = await fetch(apiUrl("/api/app-releases/latest?app=employee"), { signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) return;
      const l = (await res.json()) as Latest;
      const mine = installedCode();
      if (l.available && l.versionCode && mine && l.versionCode > mine && (l.mandatory || later.current !== l.versionCode)) setLatest(l);
      else setLatest(null);
    } catch { /* offline — asked again next time */ }
  }, []);
  useEffect(() => {
    void check();
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") void check(); });
    return () => sub.remove();
  }, [check]);

  if (!latest) return null;
  const download = () => { if (latest.downloadPath) Linking.openURL(apiUrl(latest.downloadPath)).catch(() => {}); };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!latest.mandatory) { later.current = latest.versionCode ?? null; setLatest(null); } }}>
      <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "center", padding: 22 }}>
        <View style={{ backgroundColor: S.paper, borderRadius: 22, padding: 20, gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Smartphone size={16} color={S.ink} />
            <Label>{latest.mandatory ? "Update required" : "New app version"}</Label>
          </View>
          <TitleText size={20}>Version {latest.versionName ?? latest.versionCode} is available</TitleText>
          <Body size={13} color={S.ink2}>
            {latest.mandatory
              ? "This version of the app is no longer supported. Download and install the new version to continue — you stay signed in."
              : "Download and install it to get the latest features. You stay signed in."}
          </Body>
          {!!latest.releaseNotes && <Body size={12.5} color={S.graphite}>{latest.releaseNotes}</Body>}
          <View style={{ flexDirection: "row", gap: 10, marginTop: 6 }}>
            {!latest.mandatory && <Key label="Later" onPress={() => { later.current = latest.versionCode ?? null; setLatest(null); }} style={{ flex: 1 }} />}
            <Key tone="ink" label="Download" onPress={download} style={{ flex: 2 }} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
