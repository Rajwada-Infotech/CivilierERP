// Quick sign-in (server: migration 776). After a password sign-in the employee can turn it on in Profile: the server
// gives this phone a random secret, kept in SecureStore (the phone's encrypted keystore) with a 4–6 digit PIN. When
// the session ends, the PIN (or fingerprint, on app builds that include it) signs in without the password.
// 5 wrong PINs remove it from the phone. Signing out keeps it (the PIN screen shows next time); Profile → Turn off removes it.
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { requireOptionalNativeModule } from "expo";
import { fetchWithAuth } from "@/services/fetchWithAuth";

const KEY = "civ.quickLogin";
export interface Quick { id: number; secret: string; pin: string; name: string; bio: boolean; fails: number; email?: string }

export async function getQuick(): Promise<Quick | null> {
  try { const raw = await SecureStore.getItemAsync(KEY); return raw ? (JSON.parse(raw) as Quick) : null; } catch { return null; }
}
const save = (q: Quick) => SecureStore.setItemAsync(KEY, JSON.stringify(q));
export const clearQuick = () => SecureStore.deleteItemAsync(KEY).catch(() => {});

/** Fingerprint / face unlock — only on app builds that include it (new APK); otherwise null. */
type LA = { hasHardwareAsync: () => Promise<boolean>; isEnrolledAsync: () => Promise<boolean>; authenticateAsync: (o: object) => Promise<{ success: boolean }> };
function la(): LA | null {
  // Older installed builds (runtime 1.2.0) lack the native part: check for it first, so nothing ever calls into a
  // module that isn't there (on some phones that left Profile as a blank grey screen).
  try { if (!requireOptionalNativeModule("ExpoLocalAuthentication")) return null; } catch { return null; }
  try { return require("expo-local-authentication") as LA; } catch { return null; }
}
export async function biometricAvailable(): Promise<boolean> {
  const m = la();
  if (!m) return false;
  try { return (await m.hasHardwareAsync()) && (await m.isEnrolledAsync()); } catch { return false; }
}
export async function biometricCheck(): Promise<boolean> {
  const m = la();
  if (!m) return false;
  try { return (await m.authenticateAsync({ promptMessage: "Sign in to Civilier", cancelLabel: "Use PIN" })).success; } catch { return false; }
}

/** Turn on (while signed in). */
export async function enrollQuick(pin: string, name: string, bio: boolean, email?: string) {
  const res = await fetchWithAuth("/api/employee-portal/device-login/enroll", { method: "POST", body: JSON.stringify({ deviceName: `${Platform.OS} phone`, platform: Platform.OS }) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || "Couldn't turn on quick sign-in.");
  await save({ id: d.id, secret: d.secret, pin, name, bio, fails: 0, email: email?.trim().toLowerCase() });
}

/** Turn off (server + phone). */
export async function disableQuick() {
  const q = await getQuick();
  if (q) await fetchWithAuth("/api/employee-portal/device-login/revoke", { method: "POST", body: JSON.stringify({ id: q.id }) }).catch(() => {});
  await clearQuick();
}

/** Check the PIN; 5 wrong tries remove quick sign-in from the phone. Returns the stored secret or throws. */
export async function checkPin(pin: string): Promise<Quick> {
  const q = await getQuick();
  if (!q) throw new Error("Quick sign-in is off on this phone.");
  if (q.pin === pin) { if (q.fails) await save({ ...q, fails: 0 }); return q; }
  const fails = q.fails + 1;
  if (fails >= 5) { await clearQuick(); throw new Error("Too many wrong PINs — quick sign-in is turned off. Sign in with your password."); }
  await save({ ...q, fails });
  throw new Error(`Wrong PIN — ${5 - fails} ${5 - fails === 1 ? "try" : "tries"} left.`);
}
