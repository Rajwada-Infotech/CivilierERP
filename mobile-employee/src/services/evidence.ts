// Punch evidence the backend requires for an Employee Portal In / Out: a live camera photo (JPEG data URL, shrunk to
// ~640px) and the device's current position with its accuracy. Camera only — never the gallery.
import { Platform } from "react-native";
import * as Location from "expo-location";
import * as ImagePicker from "expo-image-picker";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import type { Evidence } from "@/api/employeeApi";

/** `settings`: the fix is in the phone's Settings, so the screen offers an "Open Settings" button. */
export class EvidenceError extends Error {
  constructor(message: string, public settings = false) { super(message); }
}

const MAX_ACCURACY_M = 100; // the server refuses a punch with a GPS fix weaker than this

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

export async function currentPosition(): Promise<{ latitude: number; longitude: number; accuracy: number | null }> {
  if (!(await Location.hasServicesEnabledAsync())) {
    // Android: the system "Turn on location / Google Location Accuracy" dialog.
    if (Platform.OS === "android") await Location.enableNetworkProviderAsync().catch(() => {});
    if (!(await Location.hasServicesEnabledAsync())) throw new EvidenceError("Location is switched off. Turn on Location (GPS) and try again.", true);
  }
  const perm = await Location.requestForegroundPermissionsAsync();
  if (perm.status !== "granted") throw new EvidenceError("Allow location access for Civilier in Settings to punch In / Out.", true);
  if (perm.android?.accuracy === "coarse" || perm.ios?.accuracy === "reduced") throw new EvidenceError(`Civilier only has your approximate location. ${PRECISE_HELP}`, true);
  let p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
  if (p.coords.accuracy != null && p.coords.accuracy > MAX_ACCURACY_M) {
    p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest }).catch(() => p); // one more, stronger try
  }
  const acc = p.coords.accuracy != null ? Math.round(p.coords.accuracy) : null;
  if (acc != null && acc > MAX_ACCURACY_M) {
    throw new EvidenceError(
      `GPS signal is too weak (±${acc} m, needs ±${MAX_ACCURACY_M} m or better). Move near a window or outside and try again.`
      + (Platform.OS === "android" ? " Also check Settings → Location → Google Location Accuracy is on." : ""),
      Platform.OS === "android",
    );
  }
  return { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: acc };
}

/** Opens the front camera; resolves null if the employee cancels. */
export async function livePhoto(): Promise<string | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (perm.status !== "granted") throw new EvidenceError("Allow camera access for Employee Portal App in Settings to punch In / Out.");
  const shot = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], cameraType: ImagePicker.CameraType.front, quality: 0.7, allowsEditing: false });
  if (shot.canceled || !shot.assets?.[0]) return null;
  const small = await manipulateAsync(shot.assets[0].uri, [{ resize: { width: 640 } }], { compress: 0.6, format: SaveFormat.JPEG, base64: true });
  if (!small.base64) throw new EvidenceError("Couldn't read the photo. Please try again.");
  return `data:image/jpeg;base64,${small.base64}`;
}

/** Location first (so a GPS problem shows before the camera opens), then the photo. Null = cancelled. */
export async function captureEvidence(): Promise<Evidence | null> {
  const pos = await currentPosition();
  const photo = await livePhoto();
  if (!photo) return null;
  return { photo, ...pos };
}
