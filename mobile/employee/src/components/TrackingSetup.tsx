// Android: what a phone needs so on-duty tracking survives the screen lock, other apps and "clear Recents".
// The phone is checked first and only the steps still needed are shown: battery optimisation and "Allow all the time"
// are read from the phone; Autostart and the Recents lock can't be read, so they are shown only the first time.
// "Later" hides it for 12 hours. Some makers (Vivo / iQOO,
// Oppo / Realme, Xiaomi, OnePlus) kill background services unless Autostart is on and the app is not battery-optimised;
// their settings screens differ, so each step opens the closest page and falls back to the app's own settings page.
import { Linking, Modal, Platform, ScrollView, View } from "react-native";
import * as Battery from "expo-battery";
import * as IntentLauncher from "expo-intent-launcher";
import * as SecureStore from "expo-secure-store";
import * as Location from "expo-location";
import { Body, Key, Label } from "@/components/sheet/Sheet";
import { sheet as S } from "@/theme/colors";

const PKG = "com.rajwadainfotech.civilieremployee";
const DONE_KEY = "civilier_tracking_setup_v2";
const LATER_KEY = "civilier_tracking_setup_later";

type Maker = "vivo" | "oppo" | "xiaomi" | "oneplus" | "samsung" | "other";
export const maker = (): Maker => {
  const m = String((Platform.constants as { Manufacturer?: string; Brand?: string }).Manufacturer ?? "").toLowerCase();
  if (/vivo|iqoo/.test(m)) return "vivo";
  if (/oppo|realme/.test(m)) return "oppo";
  if (/xiaomi|redmi|poco/.test(m)) return "xiaomi";
  if (/oneplus/.test(m)) return "oneplus";
  if (/samsung/.test(m)) return "samsung";
  return "other";
};

// Known Autostart / background-start screens; tried in order, the first that opens wins.
const AUTOSTART: Record<Maker, { packageName: string; className: string }[]> = {
  vivo: [
    { packageName: "com.vivo.permissionmanager", className: "com.vivo.permissionmanager.activity.BgStartUpManagerActivity" },
    { packageName: "com.iqoo.secure", className: "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager" },
  ],
  oppo: [
    { packageName: "com.coloros.safecenter", className: "com.coloros.safecenter.permission.startup.StartupAppListActivity" },
    { packageName: "com.coloros.safecenter", className: "com.coloros.safecenter.startupapp.StartupAppListActivity" },
    { packageName: "com.oppo.safe", className: "com.oppo.safe.permission.startup.StartupAppListActivity" },
  ],
  xiaomi: [{ packageName: "com.miui.securitycenter", className: "com.miui.permcenter.autostart.AutoStartManagementActivity" }],
  oneplus: [{ packageName: "com.oneplus.security", className: "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity" }],
  samsung: [],
  other: [],
};

const LOCK_TIP: Record<Maker, string> = {
  vivo: "Open Recent Apps, pull the Civilier card down (or tap its ⋮ menu) and choose Lock.",
  oppo: "Open Recent Apps, tap the ⋮ on the Civilier card and choose Lock.",
  xiaomi: "Open Recent Apps, long-press the Civilier card and tap the lock icon.",
  oneplus: "Open Recent Apps, tap the ⋮ on the Civilier card and choose Lock.",
  samsung: "Open Recent Apps, tap the Civilier icon above its card and choose \"Keep open\".",
  other: "If your phone lets you lock apps in Recent Apps, lock Civilier there.",
};

export const appSettings = () => IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.APPLICATION_DETAILS_SETTINGS, { data: `package:${PKG}` })
  .catch(() => Linking.openSettings());

export async function openAutostart(m: Maker) {
  for (const c of AUTOSTART[m]) {
    try { await IntentLauncher.startActivityAsync("android.intent.action.MAIN", c); return; } catch { /* not on this model */ }
  }
  await appSettings();
}
export const openBattery = () => IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.IGNORE_BATTERY_OPTIMIZATION_SETTINGS).catch(appSettings);

export interface SetupNeeds { battery: boolean; location: boolean; firstTime: boolean }

/** What still needs setting on this phone, or null when nothing does (never on iPhone; not within 12 h of "Later"). */
export async function needsTrackingSetup(): Promise<SetupNeeds | null> {
  if (Platform.OS !== "android") return null;
  const later = Number(await SecureStore.getItemAsync(LATER_KEY).catch(() => null)) || 0;
  if (Date.now() - later < 12 * 3_600_000) return null;
  const battery = await Battery.isBatteryOptimizationEnabledAsync().catch(() => false);
  const location = (await Location.getBackgroundPermissionsAsync().catch(() => null))?.status !== "granted";
  const firstTime = !(await SecureStore.getItemAsync(DONE_KEY).catch(() => null));
  return battery || location || firstTime ? { battery, location, firstTime } : null;
}

export function TrackingSetup({ needs, onClose }: { needs: SetupNeeds; onClose: () => void }) {
  const m = maker();
  const finish = () => { SecureStore.setItemAsync(DONE_KEY, "1").catch(() => {}); onClose(); };
  const later = () => { SecureStore.setItemAsync(LATER_KEY, String(Date.now())).catch(() => {}); onClose(); };
  const autostart = needs.firstTime && (m === "vivo" || m === "oppo" || m === "xiaomi" || m === "oneplus");
  let n = 0;
  const step = (n: number, title: string, body: string, action?: { label: string; run: () => void }) => (
    <View style={{ gap: 6, paddingVertical: 10, borderTopWidth: 1, borderTopColor: S.ruleSoft }}>
      <Body size={13.5} weight="semibold">{n}. {title}</Body>
      <Body size={12.5} color={S.ink2}>{body}</Body>
      {action && <Key label={action.label} onPress={action.run} style={{ alignSelf: "flex-start", paddingHorizontal: 14 }} />}
    </View>
  );
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: "#000000aa", justifyContent: "center", padding: 18 }}>
        <View style={{ backgroundColor: S.paper, borderRadius: 22, padding: 18, maxHeight: "88%" }}>
          <ScrollView contentContainerStyle={{ gap: 4 }}>
            <Label color={S.red}>Keep on-duty tracking running</Label>
            <Body size={13} style={{ marginBottom: 6 }}>
              Your phone may stop Civilier in the background to save battery. Then your movement on duty is not recorded and HR sees
              "Tracking stopped". Set these once — tracking still runs only between Punch In and Punch Out.
            </Body>
            {needs.battery && step(++n, "Battery: Don't optimise", "Find Civilier in the list and choose \"Don't optimise\" / \"Unrestricted\" / \"Allow background activity\".",
              { label: "Open battery settings", run: openBattery })}
            {autostart &&
              step(++n, "Autostart / Background start: On", "Turn Civilier on, so the phone lets it keep running in the background.",
                { label: "Open Autostart", run: () => void openAutostart(m) })}
            {needs.firstTime && step(++n, "Lock Civilier in Recent Apps", LOCK_TIP[m])}
            {needs.location && step(++n, "Location: Allow all the time", "App settings → Permissions → Location → \"Allow all the time\".",
              { label: "Open app settings", run: () => void appSettings() })}
          </ScrollView>
          <View style={{ flexDirection: "row", gap: 10, marginTop: 12 }}>
            <Key label="Later" onPress={later} style={{ flex: 1 }} />
            <Key tone="ink" label="I've done this" onPress={finish} style={{ flex: 2 }} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
