// Tells a reload the app did itself (a new build went live: NewBuildWatcher, chunkReload) from one the person did
// (F5, the browser's reload button). Pages that put the person back where they were — Civil Work DPR Reporting —
// do it only after the app's own reload; a manual refresh means "start this page over".

const KEY = "__auto_reload";

// Read once, when the app starts, and cleared at once: only the load right after the app's own reload counts.
let autoReloaded = false;
try {
  autoReloaded = sessionStorage.getItem(KEY) === "1";
  sessionStorage.removeItem(KEY);
} catch {
  /* storage blocked: every reload counts as a manual one */
}

/** Reloads the page, marking it as the app's own reload (not the person's). */
export function autoReload(): void {
  try {
    sessionStorage.setItem(KEY, "1");
  } catch {
    /* the reload still happens; the page just treats it as a manual one */
  }
  window.location.reload();
}

/** True when this page load is the app's own reload (see autoReload). */
export function loadedByAutoReload(): boolean {
  return autoReloaded;
}
