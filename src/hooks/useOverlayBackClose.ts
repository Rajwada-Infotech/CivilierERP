import { useCallback, useContext, useEffect, useRef } from "react";
import { UNSAFE_NavigationContext } from "react-router-dom";

// Full-screen overlays (modals, lightboxes) rendered via a portal don't
// exist as a route, so the browser/hardware "back" action falls straight
// through to real navigation — the overlay was still open, but back took
// you off the page entirely (e.g. from a photo lightbox opened on
// Reporting all the way back to Work Allocation). This makes one "back"
// press close the top-most open overlay instead, by pushing a throwaway
// history entry per overlay and popping it on close.
//
// A module-level stack (not per-hook-instance) so nested overlays (a
// lightbox opened from inside a modal) each consume exactly one back
// press — the browser fires a single global `popstate` for any back
// action, so only the outermost listener should ever act on it.
let stack: Array<() => void> = [];
let listenerAttached = false;
// Calling history.back() ourselves (to consume our own pushed entry when
// the overlay closes via its own UI, not via back) fires its own
// asynchronous popstate — without this guard that event would be
// misread as a real back press and wrongly close whatever overlay is
// still on top of the stack.
let suppressNext = 0;

function ensureListener() {
  if (listenerAttached) return;
  listenerAttached = true;
  window.addEventListener("popstate", () => {
    if (suppressNext > 0) {
      suppressNext -= 1;
      return;
    }
    const top = stack[stack.length - 1];
    if (top) {
      stack = stack.slice(0, -1);
      top();
    }
  });
}

export function useOverlayBackClose(onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    ensureListener();
    const handler = () => onCloseRef.current();
    stack.push(handler);
    window.history.pushState({ __overlay: stack.length }, "");

    return () => {
      const idx = stack.lastIndexOf(handler);
      if (idx !== -1) {
        // Still in the stack at unmount time — this overlay was closed via
        // its own Close/X button (or an unrelated unmount), not by a back
        // press that already popped it. Remove ourselves and consume the
        // history entry we pushed so a later back doesn't land on a dead
        // state that just re-closes something already closed.
        stack.splice(idx, 1);
        // Step back only while the entry we pushed is still the current one. If something replaced it meanwhile (a
        // router navigation with { replace: true }, e.g. a page tidying its ?query), going back would leave the page
        // itself — Reporting's popup used to drop people on the Civil Work DPR dashboard that way.
        if ((window.history.state as { __overlay?: number } | null)?.__overlay) {
          suppressNext += 1;
          window.history.back();
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

const UNSAVED = "The changes here aren't saved. Leave without saving?";

// Chrome tells the listeners of Back in the order they were added, so this one is added as the app starts (App.tsx
// imports this file), before the router's: that is the only way to keep a Back from the router.
let onBack: ((e: PopStateEvent) => void) | null = null;
if (typeof window !== "undefined") window.addEventListener("popstate", (e) => onBack?.(e), true);

/** Asks before unsaved changes are lost: closing the tab, the app's own menus, and the browser's Back and Forward.
 *  Returns the same question, for choosing another record on the page. */
export function useLeaveGuard(dirty: boolean) {
  const navigator = useContext(UNSAFE_NavigationContext)?.navigator;
  useEffect(() => {
    if (!dirty) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    // The sidebar and the top bar change page inside the app, where the browser doesn't ask.
    const go = navigator?.push;
    if (navigator) navigator.push = (...to) => { if (window.confirm(UNSAVED)) go!.apply(navigator, to); };
    // Back and Forward have already moved the address when this runs: "no" moves it back.
    let here = window.history.state?.idx;
    let returning = false;
    const back = (e: PopStateEvent) => {
      const there = e.state?.idx;
      if (!returning) {
        if (typeof there !== "number") return; // an overlay's own entry
        if (typeof here !== "number") here = there; // the overlay open at the first change has closed
        if (there === here || window.confirm(UNSAVED)) return;
        window.history.go(here - there);
      }
      e.stopImmediatePropagation();
      returning = !returning;
    };
    onBack = back;
    return () => {
      window.removeEventListener("beforeunload", stay);
      if (onBack === back) onBack = null;
      if (navigator) navigator.push = go!;
    };
  }, [dirty, navigator]);
  return useCallback(() => !dirty || window.confirm(UNSAVED), [dirty]);
}
