// Phone push notifications: the app registers its Expo push token with the server after sign-in (and on every start
// while signed in), so the server can send "tracking stopped", leave decisions, punch-out decisions and new notices.
// Signing out removes the token. Best effort — never blocks the app.
import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { fetchWithAuth } from "@/services/fetchWithAuth";

const KEY = "civ.pushToken";

// Show a push as a banner even while the app is open.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

export async function registerPush(): Promise<void> {
  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", { name: "Updates from HR", importance: Notifications.AndroidImportance.HIGH });
    }
    let perm = await Notifications.getPermissionsAsync();
    if (perm.status !== "granted" && perm.canAskAgain) perm = await Notifications.requestPermissionsAsync();
    if (perm.status !== "granted") return;
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ?? Constants.easConfig?.projectId;
    const token = (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined)).data;
    const res = await fetchWithAuth("/api/push-devices/register", {
      method: "POST",
      body: JSON.stringify({ token, appKey: "employee", platform: Platform.OS, versionCode: Constants.expoConfig?.android?.versionCode ?? null }),
      skipActivityLog: true,
    });
    if (res.ok) await SecureStore.setItemAsync(KEY, token);
  } catch { /* no network / no permission — tried again on the next start */ }
}

export async function unregisterPush(): Promise<void> {
  try {
    const token = await SecureStore.getItemAsync(KEY);
    if (!token) return;
    await fetchWithAuth("/api/push-devices/unregister", { method: "POST", body: JSON.stringify({ token }), skipActivityLog: true });
    await SecureStore.deleteItemAsync(KEY);
  } catch { /* best effort */ }
}
