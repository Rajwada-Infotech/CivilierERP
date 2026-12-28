// The location part of a punch: fresh GPS readings, checked against the office before the camera opens.
import { Platform } from "react-native";
import * as Location from "expo-location";
import { api, type LocationProblem, type Reading } from "@/api/employeeApi";
import { appVersion } from "@/services/phoneCheck";
import { bestFix, GPS, isEnough, isFresh, isInside, type Fix, type Office } from "@/utils/bestFix";

/** `settings`: the fix is in the phone's Settings, so the screen offers an "Open Settings" button. */
export class EvidenceError extends Error {
  constructor(message: string, public settings = false, public code?: LocationProblem) { super(message); }
}

const PRECISE_HELP = Platform.OS === "ios"
  ? "Turn on Precise Location: Settings → Civilier → Location → Precise Location."
  : "Turn on precise location: Settings → Apps → Civilier → Permissions → Location → Use precise location.";

export type LocationCheck = { ok: true } | { ok: false; message: string; settings: boolean };

/** Without asking anything: is precise location available right now? Used to warn before the Punch button. */
export async function checkPreciseLocation(): Promise<LocationCheck> {
  if (!(await Location.hasServicesEnabledAsync())) return { ok: false, message: "Location is switched off on this phone. Turn on Location (GPS) to punch In / Out.", settings: true };
  const perm = await Location.getForegroundPermissionsAsync();
  if (perm.status !== "granted") return perm.canAskAgain ? { ok: true } : { ok: false, message: "Location access is blocked for Civilier. Allow it in Settings to punch In / Out.", settings: true };
  const coarse = perm.android?.accuracy === "coarse" || perm.ios?.accuracy === "reduced";
  return coarse ? { ok: false, message: `Civilier only has your approximate location (about 2 km), so punches will be refused. ${PRECISE_HELP}`, settings: true } : { ok: true };
}

/** Location on, allowed and precise — or an EvidenceError saying which one to fix. */
async function needLocation(): Promise<void> {
  if (!(await Location.hasServicesEnabledAsync())) {
    // Android: the system "Turn on location / Google Location Accuracy" dialog.
    if (Platform.OS === "android") await Location.enableNetworkProviderAsync().catch(() => {});
    if (!(await Location.hasServicesEnabledAsync())) throw new EvidenceError("Location is switched off. Turn on Location (GPS) and try again.", true, "GPS_OFF");
  }
  const perm = await Location.requestForegroundPermissionsAsync();
  if (perm.status !== "granted") throw new EvidenceError("Allow location access for Civilier in Settings to punch In / Out.", true, "PERMISSION");
  if (perm.android?.accuracy === "coarse" || perm.ios?.accuracy === "reduced") throw new EvidenceError(`Civilier only has your approximate location. ${PRECISE_HELP}`, true, "PRECISE_OFF");
}

/**
 * Listens to the GPS only until it is sure: stops at the first good reading inside an office, otherwise takes up to five
 * fresh readings within 20 seconds and keeps the most accurate (utils/bestFix).
 */
function takeReadings(offices: Office[]): Promise<{ fix: Fix | null; readings: number }> {
  return new Promise((resolve) => {
    const list: Fix[] = [];
    let last: Fix | null = null, countedAt = 0, over = false, watch: Location.LocationSubscription | null = null;
    const finish = () => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      watch?.remove();
      resolve({ fix: bestFix(list), readings: list.length });
    };
    const timer = setTimeout(finish, GPS.maxMs);
    const take = (p: Location.LocationObject) => {
      if (over) return;
      const f: Fix = { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy ?? null, at: p.timestamp };
      const now = Date.now(), fresh = isFresh(f, last, now);
      last = f;
      if (!fresh || (countedAt && now - countedAt < GPS.gapMs)) return;
      countedAt = now;
      list.push(f);
      if (isEnough(list, offices)) finish();
    };
    Location.watchPositionAsync({ accuracy: Location.Accuracy.Highest, timeInterval: GPS.gapMs, distanceInterval: 0 }, take)
      .then((w) => { watch = w; if (over) w.remove(); })
      .catch(() => { Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest }).then(take).catch(() => {}).finally(finish); });
  });
}

/**
 * The location to punch with. When no office can be confirmed on the phone, the server is asked before the camera opens:
 * it decides by the same rule as the punch, and keeps the refusal for HR to see.
 */
export async function verifiedPosition(kind: "in" | "out"): Promise<Reading> {
  const phone = { platform: `${Platform.OS} ${Platform.Version}`, appVersion: appVersion() };
  try {
    await needLocation();
    // First, so that no internet shows at once instead of after the search.
    const offices = await api.punchOffices(kind);
    const { fix, readings } = await takeReadings(offices);
    if (!fix) {
      throw new EvidenceError("Your phone couldn't find its location in 20 seconds. Go near a window or outside and try again."
        + (Platform.OS === "android" ? " Also check Settings → Location → Google Location Accuracy is on." : ""), Platform.OS === "android", "TIMEOUT");
    }
    const r: Reading = {
      latitude: fix.latitude, longitude: fix.longitude, accuracy: fix.accuracy == null ? null : Math.round(fix.accuracy),
      locationAt: new Date(fix.at).toISOString(), takenAt: Date.now(), readings, ...phone,
    };
    if ((fix.accuracy ?? Infinity) > GPS.maxM || !isInside(fix, offices)) {
      const c = await api.locationCheck(kind, r);
      if (!c.ok) throw new EvidenceError(c.message ?? "Your location couldn't be confirmed. Please try again.", false, c.code);
    }
    return r;
  } catch (e) {
    // What the phone found itself never reaches the server as a punch, so it is told (not waited for).
    if (e instanceof EvidenceError && e.code && ["GPS_OFF", "PERMISSION", "PRECISE_OFF", "TIMEOUT"].includes(e.code)) void api.locationProblem(kind, e.code, phone).catch(() => {});
    throw e;
  }
}
