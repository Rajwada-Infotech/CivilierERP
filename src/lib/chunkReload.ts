import { toast } from "sonner";
import { isUserBusy, trackUserActivity } from "@/lib/userBusy";
import { autoReload } from "@/lib/autoReload";

// After a new build is deployed, the hashed files of the previous build are gone. A tab that was opened
// before the deploy still points at them, so opening a page that hasn't been loaded yet fails with a
// 404 ("Failed to fetch dynamically imported module"). The fix is simply to load the new build.

const RELOAD_KEY = "__new_version_reload_at";
// Never reload twice within this window — if the page still fails after a fresh load it is a real
// error, not a stale tab, and a reload loop would only hide it.
const RELOAD_WINDOW_MS = 30_000;
/** While the person is busy, how often to look again. */
const SETTLE_MS = 4_000;
const WAITING_TOAST_ID = "new-version-waiting";

const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Loading chunk [\w-]+ failed|Loading CSS chunk|ChunkLoadError|Unable to preload CSS/i;

export function isChunkLoadError(err: unknown): boolean {
  const text =
    err instanceof Error ? `${err.name} ${err.message}` : typeof err === "string" ? err : "";
  return CHUNK_ERROR.test(text);
}

let waiting: number | null = null;

/**
 * Reloads the page to pick up the new build, at most once per 30 s. Returns true when a reload was started.
 *
 * Unless `force` is set, it first waits for the person to finish (isUserBusy: a pop-up or form open, typing, a
 * recent click): a missing file in the background must not throw away an open Reporting activity. Meanwhile a
 * "Refresh" button lets them reload when it suits them. `force` is for when the page has already failed to draw
 * (the error boundary), where there is nothing left on screen to keep.
 */
export function reloadForNewVersion({ force = false }: { force?: boolean } = {}): boolean {
  trackUserActivity();
  if (!force && isUserBusy()) {
    if (waiting === null) {
      toast.info("A new version of CivilierERP is available. It will load once you've finished here.", {
        id: WAITING_TOAST_ID,
        duration: Infinity,
        action: { label: "Refresh now", onClick: autoReload },
      });
      waiting = window.setInterval(() => {
        if (isUserBusy()) return;
        if (waiting !== null) window.clearInterval(waiting);
        waiting = null;
        reloadForNewVersion({ force: true });
      }, SETTLE_MS);
    }
    return false;
  }
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < RELOAD_WINDOW_MS) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // Storage blocked: can't tell whether we already reloaded, so don't risk a loop.
    return false;
  }
  toast.info("A new version of CivilierERP is available. Refreshing the page…", { duration: 3000 });
  window.setTimeout(autoReload, 800);
  return true;
}
