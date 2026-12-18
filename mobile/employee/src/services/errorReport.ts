// Errors in the app go to the server (Admin → App Error Log) so problems on employees' phones are seen without them
// having to report it. Only while signed in; best effort, never throws; at most 20 reports per app run.
import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { getToken } from "@/services/authStorage";

let sent = 0;
const version = () => `${Constants.expoConfig?.version ?? "?"}${Updates.updateId ? ` (${Updates.updateId.slice(0, 8)})` : ""}`;

export async function reportError(err: unknown, opts: { fatal?: boolean; screen?: string } = {}) {
  try {
    if (sent >= 20 || !(await getToken())) return;
    sent++;
    const e = err instanceof Error ? err : new Error(String(err));
    await fetchWithAuth("/api/employee-portal/client-error", {
      method: "POST", skipActivityLog: true,
      body: JSON.stringify({ app: "employee", appVersion: version(), platform: Platform.OS, message: e.message || String(err), stack: e.stack ?? null, screen: opts.screen ?? null, fatal: !!opts.fatal }),
    });
  } catch { /* nothing to do */ }
}

/** Catch errors nothing else handled (uncaught exceptions, unhandled promise rejections). Call once at start. */
export function installErrorReporting() {
  const g = globalThis as unknown as { ErrorUtils?: { getGlobalHandler: () => (e: unknown, fatal?: boolean) => void; setGlobalHandler: (h: (e: unknown, fatal?: boolean) => void) => void } };
  const prev = g.ErrorUtils?.getGlobalHandler();
  g.ErrorUtils?.setGlobalHandler((e, fatal) => { void reportError(e, { fatal }); prev?.(e, fatal); });
}
