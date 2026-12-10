// Whether the person is in the middle of something, so an automatic page reload (a new build went live) waits.
// Shared by NewBuildWatcher and chunkReload: both used to decide on their own, and the chunk-error path didn't
// check at all, so a tab could reload under an open Reporting activity pop-up.

/** Typing in a field counts as data entry for this long after the last keystroke. */
const TYPING_GRACE_MS = 2 * 60_000;
/** Any tap, click or key counts as working for this long — dragging a progress bar to 100% on Reporting is work too. */
const ACTIVE_GRACE_MS = 30_000;
const FORM_PATH = /\/(new|create|add|edit)(\/|$)/i;

let lastTyped = 0;
let lastActive = 0;
let listening = false;

/** Starts noting keystrokes, taps and clicks. Safe to call more than once. */
export function trackUserActivity(): void {
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener("input", () => { lastTyped = Date.now(); }, true);
  const onActive = () => { lastActive = Date.now(); };
  document.addEventListener("pointerdown", onActive, true);
  document.addEventListener("keydown", onActive, true);
}

/**
 * True while a dialog, pop-up or form route is open, a field has focus, the person typed in the last two minutes,
 * or tapped / clicked / pressed a key in the last 30 seconds.
 *
 * Pop-ups count even when they are not marked role="dialog": Reporting's activity pop-up (ActivityDetailModal) is a
 * plain portal. Such pop-ups are caught by the history entry useOverlayBackClose pushes while they are open, or by
 * the page scroll they lock.
 */
export function isUserBusy(): boolean {
  if (FORM_PATH.test(window.location.pathname)) return true;
  if (Date.now() - lastTyped < TYPING_GRACE_MS) return true;
  if (Date.now() - lastActive < ACTIVE_GRACE_MS) return true;
  if (document.querySelector('[role="dialog"],[role="alertdialog"],[aria-modal="true"]')) return true;
  if ((window.history.state as { __overlay?: number } | null)?.__overlay) return true;
  if (document.body.style.overflow === "hidden") return true;
  const a = document.activeElement as HTMLElement | null;
  return !!a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable);
}
