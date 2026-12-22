// On-duty movement tracking — only between Punch In and Punch Out, never 24/7.
//
// Android runs it as expo-location's foreground service (type "location") with a persistent "On Duty" notification, so
// it keeps going with the screen locked, in another app, and after Civilier is swiped out of Recent Apps
// (killServiceOnDestroy: false — the service ignores onTaskRemoved and is restarted with its intent if the system
// stops it). Some makers (Vivo / iQOO, Oppo / Realme, Xiaomi, OnePlus) still kill it unless battery optimisation is off
// and Autostart is on: TrackingSetup.tsx walks the employee through that once.
//
// What is sent (the phone's own GPS readings cost no data; only sends to the server do):
//  • the Punch In spot, straight away;
//  • a reading once the employee has moved MOVE_M or more from the last one sent (server setting, 50–500 m);
//  • at once on entering or leaving one of the employee's offices (the server sends their circles with each reply);
//  • while standing still, one "still here" reading every HEARTBEAT_MS, so the server can tell a closed app from a
//    quiet desk (it records "tracking stopped" after 30 min of silence);
//  • extra readings to settle whether the employee is inside the office, at most one burst every CONFIRM_COOLDOWN_MS.
// Readings that cannot be sent (no network) wait in a small queue and go with the next send, so a network gap is never
// mistaken for the employee leaving. When the server says the day is closed (Punch Out on the web, HR, or the
// automatic 11:59 PM punch-out) tracking stops at once and the employee is told.
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import * as Notifications from "expo-notifications";
import { api, type LocationPoint } from "@/api/employeeApi";

export const MOVEMENT_TASK = "civilier-on-duty-movement";

let MOVE_M = 100;
const HEARTBEAT_MS = 10 * 60_000;
const CONFIRM_COOLDOWN_MS = 10 * 60_000;
const QUEUE_MAX = 300; // ~50 h of still-here readings; older ones are dropped first
let lastSent: { lat: number; lng: number; at: number } | null = null;
let queue: LocationPoint[] = [];
// The employee's offices (from the server's reply) and which one the last sent reading was in (null = none). Entering or
// leaving one sends at once, whatever the move threshold — only on a reading accurate enough to trust (FENCE_ACC_M).
type Fence = { id: number; lat: number; lng: number; r: number };
let fences: Fence[] = [];
let sentZone: number | null | undefined;
const FENCE_ACC_M = 50;
const zoneOf = (p: { lat: number; lng: number }) => {
  let best: { id: number; d: number } | null = null;
  for (const f of fences) { const d = metres(p, f); if (d <= f.r && (!best || d < best.d)) best = { id: f.id, d }; }
  return best?.id ?? null;
};
// Unsent readings are also kept on the phone (SecureStore, compact, newest 40), so no network or the app being
// restarted doesn't lose them; they go to the server with the next send once the network is back.
const QUEUE_KEY = "civ.moveQueue";
const STORE_MAX = 120;
let queueLoaded = false;
async function loadQueue() {
  if (queueLoaded) return;
  queueLoaded = true;
  try {
    const raw = await SecureStore.getItemAsync(QUEUE_KEY);
    if (!raw) return;
    const saved: LocationPoint[] = (JSON.parse(raw) as [number, number, number | null, number][]).map(([lat, lng, acc, t]) => ({ lat, lng, acc, at: new Date(t * 1000).toISOString() }));
    const have = new Set(queue.map((p) => p.at));
    queue = [...saved.filter((p) => !have.has(p.at)), ...queue].sort((a, b) => a.at.localeCompare(b.at)).slice(-QUEUE_MAX);
  } catch { /* nothing saved */ }
}
function saveQueue() {
  const compact = queue.slice(-STORE_MAX).map((p) => [Math.round(p.lat * 1e6) / 1e6, Math.round(p.lng * 1e6) / 1e6, p.acc == null ? null : Math.round(p.acc), Math.round(Date.parse(p.at) / 1000)]);
  (compact.length ? SecureStore.setItemAsync(QUEUE_KEY, JSON.stringify(compact)) : SecureStore.deleteItemAsync(QUEUE_KEY)).catch(() => {});
}
let sending: Promise<void> | null = null;

const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const toPoint = (l: Location.LocationObject): LocationPoint => ({
  lat: l.coords.latitude, lng: l.coords.longitude, acc: l.coords.accuracy ?? null, at: new Date(l.timestamp).toISOString(),
});

/** Send the queue plus these points. One send at a time (no duplicate uploads); on failure they stay queued. */
async function send(points: LocationPoint[]): Promise<{ needFix?: boolean } | null> {
  await loadQueue();
  queue = [...queue, ...points].slice(-QUEUE_MAX);
  saveQueue();
  if (sending) { await sending.catch(() => {}); if (!queue.length) return null; }
  let out: { needFix?: boolean } | null = null;
  sending = (async () => {
    const batch = queue;
    const r = await api.sendLocation(batch, Platform.OS);
    queue = queue.slice(batch.length);
    saveQueue();
    const last = batch[batch.length - 1];
    lastSent = { lat: last.lat, lng: last.lng, at: Date.now() };
    if (r.moveM && r.moveM !== MOVE_M) MOVE_M = r.moveM;
    if (Array.isArray(r.fences)) fences = r.fences;
    sentZone = zoneOf(last);
    if (!r.tracking) { await endTracking("closed"); return; } // punched out elsewhere / auto punch-out
    out = r;
  })();
  try { await sending; } finally { sending = null; }
  return out;
}

// Must be defined at module load (imported from index.ts) so Android can run it with the app closed.
TaskManager.defineTask<{ locations: Location.LocationObject[] }>(MOVEMENT_TASK, async ({ data, error }) => {
  if (error || !data?.locations?.length) return;
  const points = data.locations.map(toPoint);
  const last = points[points.length - 1];
  const moved = !lastSent || metres(lastSent, last) >= MOVE_M;
  const due = !lastSent || Date.now() - lastSent.at >= HEARTBEAT_MS || queue.length > 0;
  // Entered or left an office since the last send: send now, even for a short move.
  const crossed = fences.length > 0 && sentZone !== undefined && (last.acc == null || last.acc <= FENCE_ACC_M) && zoneOf(last) !== sentZone;
  if (!moved && !due && !crossed) return; // still at the same spot: nothing to send
  try {
    const r = await send(moved || crossed ? points : [last]);
    if (r?.needFix) void confirmReadings();
  } catch { /* offline or signed out — queued, the next reading sends again */ }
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
      if (!(await isTracking())) return;
      const l = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest });
      const r = await send([toPoint(l)]);
      if (!r || !r.needFix) return; // decided (or tracking ended)
    }
  } catch { /* no fix / offline — the next move sends again */ } finally { confirming = false; }
}

export async function isTracking() {
  try { return await Location.hasStartedLocationUpdatesAsync(MOVEMENT_TASK); } catch { return false; }
}

/** Location permission state without asking: "all" = background allowed, "foreground" = while-in-use only. */
export async function locationAccess(): Promise<"all" | "foreground" | "none"> {
  try {
    const fg = await Location.getForegroundPermissionsAsync();
    if (fg.status !== "granted") return "none";
    const bg = await Location.getBackgroundPermissionsAsync();
    return bg.status === "granted" ? "all" : "foreground";
  } catch { return "none"; }
}

/** Ask for location ("Allow all the time") and start tracking. Call after explaining why (TrackingSetup does). */
export async function startMovementTracking(): Promise<boolean> {
  try {
    if (await isTracking()) return true; // never a second service
    const fg = await Location.requestForegroundPermissionsAsync();
    if (fg.status !== "granted") { void api.trackingEvent("permission_denied", "location").catch(() => {}); return false; }
    const bg = await Location.requestBackgroundPermissionsAsync();
    if (bg.status !== "granted") { void api.trackingEvent("permission_denied", "background location").catch(() => {}); return false; }
    lastSent = null; sentZone = undefined; queue = []; saveQueue();
    await Location.startLocationUpdatesAsync(MOVEMENT_TASK, {
      accuracy: Location.Accuracy.High,
      // Android: the phone checks its GPS every 30 s (on the phone only — no data used); the task above sends only
      // after a move of MOVE_M, on entering / leaving an office, or the 10-min "still here". iPhone: iOS itself wakes
      // the app only after a move.
      ...(Platform.OS === "android" ? { timeInterval: 30_000, distanceInterval: 0 } : { distanceInterval: MOVE_M, deferredUpdatesDistance: MOVE_M }),
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: "Civilier – On Duty",
        notificationBody: "Your location is being shared with HR.",
        notificationColor: "#1a1a1a",
        killServiceOnDestroy: false, // keep tracking when the app is swiped out of Recent Apps
      },
    });
    void api.trackingEvent("started", Platform.OS).catch(() => {});
    // The Punch In spot, straight away (the service's first reading can take a couple of minutes).
    Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High })
      .then((l) => send([toPoint(l)])).then((r) => { if (r?.needFix) void confirmReadings(); }).catch(() => {});
    return true;
  } catch (e) {
    void api.trackingEvent("start_failed", (e as Error)?.message).catch(() => {});
    return false;
  }
}

async function notify(title: string, body: string) {
  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("duty", { name: "Duty status", importance: Notifications.AndroidImportance.DEFAULT });
    }
    const p = await Notifications.getPermissionsAsync();
    if (!p.granted) return;
    await Notifications.scheduleNotificationAsync({ content: { title, body }, trigger: Platform.OS === "android" ? { channelId: "duty" } : null });
  } catch { /* a notice is best effort */ }
}

/**
 * Stop the service, its On Duty notification and every pending reading for this session.
 * why: "punchOut" — the employee punched out in the app; "closed" — the server says the day is closed (web / HR /
 * automatic punch-out); "signOut" — silent.
 */
export async function endTracking(why: "punchOut" | "closed" | "signOut") {
  const was = await isTracking();
  lastSent = null; sentZone = undefined; queue = []; saveQueue(); lastConfirm = Date.now(); // no confirm burst after the stop
  try { if (was) await Location.stopLocationUpdatesAsync(MOVEMENT_TASK); } catch { /* not running */ }
  if (!was || why === "signOut") return;
  void api.trackingEvent(why === "punchOut" ? "stopped" : "closed_by_server").catch(() => {});
  await notify(
    why === "punchOut" ? "Your duty has ended" : "Your duty was closed",
    (why === "punchOut" ? "" : "Your attendance for today was closed. ")
      + "Civilier location tracking has been stopped. You may turn off Location permission for Civilier in your phone settings if you wish.",
  );
}

/** Kept for existing callers: stop without a notice. */
export const stopMovementTracking = () => endTracking("signOut");
