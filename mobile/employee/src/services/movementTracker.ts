// On-duty movement tracking. While the employee is punched in, the app reports the location after each move
// (not on a timer; distance set by the server, 50–500 m), also when the app is closed, through a foreground-service notification. Each point goes to the
// server, which records trips outside the employee's own work location and visits to other Work Location Master offices.
// Started after Punch In (and whenever the app sees the employee is on duty); stopped at Punch Out and on sign-out.
import { Platform } from "react-native";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { api, type LocationPoint } from "@/api/employeeApi";

export const MOVEMENT_TASK = "civilier-on-duty-movement";

// What gets sent (the phone's own GPS readings cost no data; only sends to the server do):
//  • a reading once the employee has moved MOVE_M or more from the last reading sent (server setting, 50–500 m);
//  • while standing still, one "still here" reading every HEARTBEAT_MS, so the server can tell a closed app from a
//    quiet desk (it flags "tracking stopped" after 30 min of silence);
//  • extra readings to settle whether the employee is inside the office, at most one burst every CONFIRM_COOLDOWN_MS.
let MOVE_M = 100;
const HEARTBEAT_MS = 20 * 60_000;
const CONFIRM_COOLDOWN_MS = 10 * 60_000;
let lastSent: { lat: number; lng: number; at: number } | null = null;

const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

async function send(points: LocationPoint[]) {
  const r = await api.sendLocation(points, Platform.OS);
  const last = points[points.length - 1];
  lastSent = { lat: last.lat, lng: last.lng, at: Date.now() };
  if (r.moveM && r.moveM !== MOVE_M) MOVE_M = r.moveM;
  if (!r.tracking) { await stopMovementTracking(); return; } // punched out elsewhere (web / HR)
  if (r.needFix) void confirmReadings();
}

// Must be defined at module load (imported from index.ts) so Android can run it with the app closed.
TaskManager.defineTask<{ locations: Location.LocationObject[] }>(MOVEMENT_TASK, async ({ data, error }) => {
  if (error || !data?.locations?.length) return;
  const points: LocationPoint[] = data.locations.map((l) => ({
    lat: l.coords.latitude, lng: l.coords.longitude, acc: l.coords.accuracy ?? null, at: new Date(l.timestamp).toISOString(),
  }));
  const last = points[points.length - 1];
  const moved = !lastSent || metres(lastSent, last) >= MOVE_M;
  const due = !lastSent || Date.now() - lastSent.at >= HEARTBEAT_MS;
  if (!moved && !due) return; // still at the same spot: nothing to send
  try { await send(moved ? points : [last]); } catch { /* offline or signed out — the next reading sends again */ }
});

// When the server cannot decide from a reading (poor accuracy, a GPS jump, near the office edge, or an exit not yet
// confirmed) it asks for more: up to 3 fresh high-accuracy fixes about 20 s apart, one burst per 10 minutes at most.
let confirming = false, lastConfirm = 0;
const CONFIRM_FIXES = 3, CONFIRM_GAP_MS = 20_000;
async function confirmReadings() {
  if (confirming || Date.now() - lastConfirm < CONFIRM_COOLDOWN_MS) return;
  confirming = true; lastConfirm = Date.now();
  try {
    for (let i = 0; i < CONFIRM_FIXES; i++) {
      await new Promise((ok) => setTimeout(ok, CONFIRM_GAP_MS));
      const l = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest });
      const r = await api.sendLocation([{ lat: l.coords.latitude, lng: l.coords.longitude, acc: l.coords.accuracy ?? null, at: new Date(l.timestamp).toISOString() }], Platform.OS);
      lastSent = { lat: l.coords.latitude, lng: l.coords.longitude, at: Date.now() };
      if (!r.tracking) { await stopMovementTracking(); return; }
      if (!r.needFix) return; // decided
    }
  } catch { /* no fix / offline — the next move sends again */ } finally { confirming = false; }
}

export async function isTracking() {
  try { return await Location.hasStartedLocationUpdatesAsync(MOVEMENT_TASK); } catch { return false; }
}

/** Ask for "Allow all the time" and start the 100 m updates. Returns false when the employee did not allow it. */
export async function startMovementTracking(): Promise<boolean> {
  try {
    if (await isTracking()) return true;
    const fg = await Location.requestForegroundPermissionsAsync();
    if (fg.status !== "granted") return false;
    const bg = await Location.requestBackgroundPermissionsAsync();
    if (bg.status !== "granted") return false;
    await Location.startLocationUpdatesAsync(MOVEMENT_TASK, {
      accuracy: Location.Accuracy.High,
      // Android: the phone checks its GPS every 2 min (on the phone only — no data used); the task above sends only
      // after a move of MOVE_M, or the 20-min "still here". iPhone: iOS itself wakes the app only after a move.
      ...(Platform.OS === "android" ? { timeInterval: 2 * 60_000, distanceInterval: 0 } : { distanceInterval: MOVE_M, deferredUpdatesDistance: MOVE_M }),
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: "On duty",
        notificationBody: "Your location is shared with HR while you are punched in.",
        notificationColor: "#1a1a1a",
      },
    });
    return true;
  } catch {
    return false;
  }
}

export async function stopMovementTracking() {
  lastSent = null;
  try { if (await isTracking()) await Location.stopLocationUpdatesAsync(MOVEMENT_TASK); } catch { /* not running */ }
}
