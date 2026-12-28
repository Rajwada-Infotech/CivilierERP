// Phone check: the settings that let on-duty tracking keep running (battery saver off for the app, location "Allow
// all the time", precise location, phone location on, notifications). Read on the phone, shown on Home, and sent
// to the server (POST /device-status) so the employee portal and HR see the same — and so a tracking gap can be
// put down to the phone stopping the app.
import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import * as Battery from "expo-battery";
import * as Location from "expo-location";
import * as Notifications from "expo-notifications";
import { fetchWithAuth } from "@/services/fetchWithAuth";

export interface PhoneStatus {
  platform: string; manufacturer: string | null; model: string | null; appVersion: string;
  batteryOptimized: boolean | null; backgroundLocation: boolean; preciseLocation: boolean; locationServices: boolean; notifications: boolean;
}
export interface PhoneReport { enabled: boolean; problems: string[]; gaps: { gaps: number; minutes: number; lastAt: string | null }; days: number }

export const appVersion = () => `${Constants.expoConfig?.version ?? "?"}${Updates.updateId ? ` (${Updates.updateId.slice(0, 8)})` : ""}`;

export async function readPhone(): Promise<PhoneStatus> {
  const c = Platform.constants as { Manufacturer?: string; Brand?: string; Model?: string };
  const fg = await Location.getForegroundPermissionsAsync().catch(() => null);
  const bg = await Location.getBackgroundPermissionsAsync().catch(() => null);
  return {
    platform: Platform.OS,
    manufacturer: c.Manufacturer ?? c.Brand ?? null,
    model: c.Model ?? null,
    appVersion: appVersion(),
    batteryOptimized: Platform.OS === "android" ? await Battery.isBatteryOptimizationEnabledAsync().catch(() => null) : null,
    backgroundLocation: bg?.status === "granted",
    preciseLocation: !(fg?.android?.accuracy === "coarse" || fg?.ios?.accuracy === "reduced"),
    locationServices: await Location.hasServicesEnabledAsync().catch(() => true),
    notifications: (await Notifications.getPermissionsAsync().catch(() => null))?.status === "granted",
  };
}

/** What needs fixing on this phone, each with what to do. */
export function phoneProblems(s: PhoneStatus): { key: string; text: string }[] {
  const p: { key: string; text: string }[] = [];
  if (s.batteryOptimized) p.push({ key: "battery", text: "Battery saver can stop the app — set Battery to Unrestricted / High background usage On" });
  if (!s.backgroundLocation) p.push({ key: "location", text: "Location is not \"Allow all the time\"" });
  if (!s.preciseLocation) p.push({ key: "location", text: "\"Use precise location\" is off" });
  if (!s.locationServices) p.push({ key: "gps", text: "Phone location (GPS) is switched off" });
  if (!s.notifications) p.push({ key: "notify", text: "Notifications are off — you won't get tracking alerts" });
  return p;
}

let last = "";
/** Send to the server when something changed (or at least every 6 hours); returns the server's view, or null. */
export async function reportPhone(s: PhoneStatus, force = false): Promise<PhoneReport | null> {
  const key = JSON.stringify(s);
  const stamp = Math.floor(Date.now() / (6 * 3_600_000));
  if (!force && last === `${key}|${stamp}`) return null;
  try {
    const res = await fetchWithAuth("/api/employee-portal/device-status", { method: "POST", body: JSON.stringify(s), skipActivityLog: true });
    if (!res.ok) return null;
    last = `${key}|${stamp}`;
    return (await res.json()) as PhoneReport;
  } catch { return null; }
}
