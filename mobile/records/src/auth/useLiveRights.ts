// SHARED by the mobile apps: edit mobile/shared/src/auth/useLiveRights.ts, then run `node mobile/shared/sync.mjs` (CI checks the copies).
import { useEffect, type Dispatch, type SetStateAction } from "react";
import { AppState } from "react-native";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { setStoredUser } from "@/services/authStorage";
import type { AppUser } from "@/types/auth";

const POLL_MS = 30_000;

/**
 * Keeps the signed-in user's page rights current, like the web app does:
 * rights an admin gives or takes away show up within 30 s while the app is
 * open, and as soon as it comes back to the front, without signing in again.
 */
export function useLiveRights(
  userId: string | undefined,
  enabled: boolean,
  setCurrentUser: Dispatch<SetStateAction<AppUser | null>>,
) {
  useEffect(() => {
    if (!userId || !enabled) return;
    let cancelled = false;

    const refresh = async () => {
      if (AppState.currentState !== "active") return;
      try {
        const res = await fetchWithAuth("/api/user-rights/my", { skipActivityLog: true });
        if (!res.ok || cancelled) return;
        const body = await res.json().catch(() => null);
        if (cancelled || !body || !Array.isArray(body.rightsJson)) return;
        setCurrentUser((prev) => {
          if (!prev || prev.id !== userId) return prev;
          const next: AppUser = {
            ...prev,
            pagePermissions: body.rightsJson,
            ...(typeof body.role === "string" && body.role ? { role: body.role as AppUser["role"] } : {}),
          };
          if (JSON.stringify(next) === JSON.stringify(prev)) return prev;
          void setStoredUser(next);
          return next;
        });
      } catch {
        /* offline — the next check or foregrounding tries again */
      }
    };

    void refresh();
    const timer = setInterval(refresh, POLL_MS);
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") void refresh();
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      sub.remove();
    };
  }, [userId, enabled, setCurrentUser]);
}
