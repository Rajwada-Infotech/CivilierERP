// New app update (EAS Update): checked on launch and whenever the app comes back to the foreground. When one is found
// it downloads with a progress screen, then asks the employee to Reload (or Later — it then applies on the next start).
import { useEffect, useState } from "react";
import { ActivityIndicator, AppState, Modal, View } from "react-native";
import * as Updates from "expo-updates";
import { DownloadCloud } from "lucide-react-native";
import { Body, Key, Label, TitleText } from "@/components/sheet/Sheet";
import { sheet as S } from "@/theme/colors";

const enabled = !__DEV__ && Updates.isEnabled;

export function UpdatePrompt() {
  const { isUpdateAvailable, isUpdatePending, isDownloading, downloadProgress, downloadError } = Updates.useUpdates();
  const [later, setLater] = useState(false);
  const [reloading, setReloading] = useState(false);

  // Check on foreground (the launch check is done by expo-updates itself).
  useEffect(() => {
    if (!enabled) return;
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") Updates.checkForUpdateAsync().catch(() => {});
    });
    return () => sub.remove();
  }, []);
  // Found one → download it.
  useEffect(() => {
    if (enabled && isUpdateAvailable && !isUpdatePending && !isDownloading) Updates.fetchUpdateAsync().catch(() => {});
  }, [isUpdateAvailable, isUpdatePending, isDownloading]);
  useEffect(() => { if (isUpdatePending) setLater(false); }, [isUpdatePending]);

  const show = enabled && !later && (isDownloading || isUpdatePending || (isUpdateAvailable && !!downloadError));
  if (!show) return null;
  const pct = Math.round((downloadProgress ?? 0) * 100);

  return (
    <Modal transparent animationType="fade" statusBarTranslucent onRequestClose={() => setLater(true)}>
      <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <View style={{ width: "100%", maxWidth: 380, backgroundColor: S.paper, borderWidth: 1, borderColor: S.ink, padding: 20, gap: 14 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <DownloadCloud size={22} color={S.ink} />
            <Label>App update</Label>
          </View>
          {isUpdatePending ? (
            <>
              <TitleText size={20}>Update ready</TitleText>
              <Body color={S.graphite}>A new version of the app is downloaded. Reload to start using it — it takes a few seconds and keeps you signed in.</Body>
              <Key tone="ink" label={reloading ? "Reloading…" : "Reload now"} disabled={reloading}
                onPress={() => { setReloading(true); Updates.reloadAsync().catch(() => setReloading(false)); }} />
              <Key label="Later" onPress={() => setLater(true)} />
            </>
          ) : downloadError ? (
            <>
              <TitleText size={20}>Update failed</TitleText>
              <Body color={S.graphite}>The update couldn't download. Check your internet connection and try again.</Body>
              <Key tone="ink" label="Try again" onPress={() => Updates.fetchUpdateAsync().catch(() => {})} />
              <Key label="Later" onPress={() => setLater(true)} />
            </>
          ) : (
            <>
              <TitleText size={20}>Downloading update…</TitleText>
              <View style={{ height: 6, backgroundColor: S.ruleSoft }}>
                <View style={{ height: 6, width: `${pct}%`, backgroundColor: S.ink }} />
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <ActivityIndicator color={S.ink} size="small" />
                <Body size={12} color={S.graphite}>{pct}% · please keep the app open</Body>
              </View>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}
