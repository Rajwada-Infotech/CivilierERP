import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import * as Application from "expo-application";
import * as FileSystem from "expo-file-system/legacy";
import * as IntentLauncher from "expo-intent-launcher";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import { apiUrl } from "@/utils/apiBase";
import { useBrand } from "@/theme/ThemeContext";
import { material } from "@/theme/colors";
import { fonts } from "@/theme/fonts";

// In-app updater. On launch and whenever the app returns to the foreground it
// asks the server for the newest published build of THIS app
// (GET /api/app-releases/latest?app=<appKey>, a public endpoint, so it works
// before login). If that build's version code is higher than the installed
// one, it offers to download the APK inside the app and hand it to Android's
// installer, instead of the user fetching the file from the website by hand.
//
// Android only installs an update signed with the same key as the installed
// app and with a higher version code; both hold for EAS production builds.

type Latest = {
  available: boolean;
  versionCode?: number;
  versionName?: string | null;
  sizeBytes?: number;
  md5?: string;
  releaseNotes?: string | null;
  mandatory?: boolean;
  downloadPath?: string;
};

const CHECK_TIMEOUT_MS = 10_000;
const mb = (b?: number) => (b ? `${(b / (1024 * 1024)).toFixed(1)} MB` : "");

export function UpdateGate({ appKey }: { appKey: string }) {
  const b = useBrand();
  const [latest, setLatest] = useState<Latest | null>(null);
  const [visible, setVisible] = useState(false);
  const [phase, setPhase] = useState<"idle" | "downloading" | "installing" | "error">("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // "Later" only hides the prompt for this session, so it comes back next launch.
  const dismissedFor = useRef<number | null>(null);
  const checking = useRef(false);

  const check = useCallback(async () => {
    if (Platform.OS !== "android" || checking.current) return;
    checking.current = true;
    try {
      const installed = parseInt(Application.nativeBuildVersion ?? "0", 10) || 0;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), CHECK_TIMEOUT_MS);
      const res = await fetch(apiUrl(`/api/app-releases/latest?app=${encodeURIComponent(appKey)}`), { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) return;
      const data: Latest = await res.json();
      if (!data.available || !data.versionCode || data.versionCode <= installed) return;
      if (!data.mandatory && dismissedFor.current === data.versionCode) return;
      setLatest(data);
      setVisible(true);
    } catch {
      // Offline or server unreachable: never block the app over an update check.
    } finally {
      checking.current = false;
    }
  }, [appKey]);

  useEffect(() => {
    check();
    const sub = AppState.addEventListener("change", (s) => s === "active" && phase === "idle" && check());
    return () => sub.remove();
  }, [check, phase]);

  const install = async () => {
    if (!latest?.downloadPath) return;
    setError(null);
    setProgress(0);
    setPhase("downloading");
    const target = `${FileSystem.cacheDirectory}${appKey}-update.apk`;
    try {
      await FileSystem.deleteAsync(target, { idempotent: true });
      const task = FileSystem.createDownloadResumable(apiUrl(latest.downloadPath), target, {}, (p) => {
        if (p.totalBytesExpectedToWrite > 0) setProgress(p.totalBytesWritten / p.totalBytesExpectedToWrite);
      });
      const result = await task.downloadAsync();
      if (!result || result.status !== 200) throw new Error("The download didn't complete. Check your connection and try again.");

      // Integrity check against the checksum the server recorded at upload.
      if (latest.md5) {
        const info = await FileSystem.getInfoAsync(target, { md5: true });
        if (info.exists && "md5" in info && info.md5 && info.md5.toLowerCase() !== latest.md5.toLowerCase()) {
          await FileSystem.deleteAsync(target, { idempotent: true });
          throw new Error("The downloaded file was damaged. Please try again.");
        }
      }

      setPhase("installing");
      const contentUri = await FileSystem.getContentUriAsync(target);
      await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
        data: contentUri,
        flags: 1, // FLAG_GRANT_READ_URI_PERMISSION
        type: "application/vnd.android.package-archive",
      });
      // Android's installer takes over from here. If the user backs out, let them retry.
      setPhase("idle");
    } catch (e: any) {
      setPhase("error");
      setError(e?.message || "Couldn't install the update.");
    }
  };

  const later = () => {
    dismissedFor.current = latest?.versionCode ?? null;
    setVisible(false);
  };

  if (!visible || !latest) return null;
  const mandatory = !!latest.mandatory;
  const busy = phase === "downloading" || phase === "installing";

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!mandatory && !busy) later(); }} statusBarTranslucent>
      <View style={[{ flex: 1, backgroundColor: b.glass ? "rgba(0,0,0,0.52)" : "rgba(0,0,0,0.68)", alignItems: "center", justifyContent: "center", padding: 24 }, b.glass ? material.scrim : null]}>
        <View
          style={[
            {
              width: "100%", maxWidth: 400, borderRadius: 28, padding: 22, overflow: "hidden",
              backgroundColor: b.glass
                ? b.isDark ? "rgba(16, 20, 32, 0.78)" : "rgba(255, 255, 255, 0.86)"
                : b.surfaceCard,
              borderWidth: 1,
              borderColor: b.glass ? (b.isDark ? "rgba(255,255,255,0.26)" : "rgba(255,255,255,0.95)") : b.border,
              shadowColor: "#000", shadowOpacity: 0.4, shadowRadius: 26, shadowOffset: { width: 0, height: 14 }, elevation: 16,
            },
            b.glass ? material.panel : null,
          ]}
        >
          {b.glass && Platform.OS === "ios" ? (
            <BlurView intensity={65} tint={b.isDark ? "dark" : "light"} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
          ) : null}
          {b.glass && Platform.OS !== "web" ? (
            <LinearGradient
              pointerEvents="none"
              colors={
                b.isDark
                  ? ["rgba(255,255,255,0.20)", "rgba(255,255,255,0.03)", "rgba(255,255,255,0.08)"]
                  : ["rgba(255,255,255,0.84)", "rgba(255,255,255,0.28)", "rgba(255,255,255,0.56)"]
              }
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
            />
          ) : null}
          <Text style={{ color: b.textPrimary, fontSize: 19, fontFamily: fonts.heading.bold }}>
            {mandatory ? "Update required" : "Update available"}
          </Text>
          <Text style={{ color: b.textSecondary, fontSize: 13, fontFamily: fonts.body.regular, marginTop: 4 }}>
            Version {latest.versionName ?? latest.versionCode}
            {latest.sizeBytes ? `  ·  ${mb(latest.sizeBytes)}` : ""}
          </Text>

          {!!latest.releaseNotes && (
            <ScrollView style={{ maxHeight: 160, marginTop: 14, padding: 12, borderRadius: 14, backgroundColor: b.surfaceGlass, borderWidth: 1, borderColor: b.border }}>
              <Text style={{ color: b.textPrimary, fontSize: 13, fontFamily: fonts.body.regular, lineHeight: 19 }}>{latest.releaseNotes}</Text>
            </ScrollView>
          )}
          {mandatory && <Text style={{ color: b.warning, fontSize: 12.5, fontFamily: fonts.body.medium, marginTop: 12 }}>This version is no longer supported. Please update to continue.</Text>}

          {phase === "downloading" && (
            <View style={{ marginTop: 16 }}>
              <View style={{ height: 7, borderRadius: 4, backgroundColor: b.surfaceGlass, overflow: "hidden" }}>
                <View style={{ height: 7, backgroundColor: b.accent, width: `${Math.round(progress * 100)}%` }} />
              </View>
              <Text style={{ color: b.textSecondary, fontSize: 12, fontFamily: fonts.body.medium, marginTop: 6 }}>Downloading… {Math.round(progress * 100)}%</Text>
            </View>
          )}
          {phase === "installing" && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginTop: 16 }}>
              <ActivityIndicator color={b.accent} />
              <Text style={{ color: b.textSecondary, fontSize: 12.5, fontFamily: fonts.body.medium }}>Opening the installer…</Text>
            </View>
          )}
          {phase === "error" && <Text style={{ color: b.danger, fontSize: 12.5, fontFamily: fonts.body.medium, marginTop: 12 }}>{error}</Text>}

          <View style={{ flexDirection: "row", gap: 10, marginTop: 18 }}>
            {!mandatory && !busy && (
              <Pressable onPress={later} style={{ flex: 1, paddingVertical: 13, borderRadius: 15, alignItems: "center", borderWidth: 1, borderColor: b.border, backgroundColor: b.surfaceGlass }}>
                <Text style={{ color: b.textPrimary, fontFamily: fonts.heading.semibold, fontSize: 14 }}>Later</Text>
              </Pressable>
            )}
            <Pressable onPress={install} disabled={busy} style={{ flex: 1, paddingVertical: 13, borderRadius: 15, alignItems: "center", backgroundColor: b.accent, opacity: busy ? 0.6 : 1 }}>
              <Text style={{ color: b.accentInk, fontFamily: fonts.heading.semibold, fontSize: 14 }}>{phase === "error" ? "Try again" : "Update now"}</Text>
            </Pressable>
          </View>

          {phase === "error" && !!latest.downloadPath && (
            <Pressable onPress={() => Linking.openURL(apiUrl(latest.downloadPath!))} style={{ marginTop: 10 }}>
              <Text style={{ color: b.accent, fontSize: 12.5, fontFamily: fonts.heading.medium, textAlign: "center", textDecorationLine: "underline" }}>Download in browser instead</Text>
            </Pressable>
          )}
        </View>
      </View>
    </Modal>
  );
}
