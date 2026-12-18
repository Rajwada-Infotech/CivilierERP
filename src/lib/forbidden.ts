// A refused action (a save, an approval, a delete: any request that is not a read) opens one popup with the server's
// reason (AccessDeniedPopup). A refused read never does: pages, the reminders bell and the home cards load lists the
// person did not ask for, so the popup came up at random about modules they have nothing to do with. The read still
// fails with the server's reason for its own screen to show. The browser's fetch (gatewayFetch) and axios both
// report here, so no page has to. The same reason again within a short while is not
// shown twice: a screen that asks for several refused things at once raises one popup.

/**
 * Put on a fetch's init (`{ ...init, [QUIET_FORBIDDEN]: true }`) for a background write the person did not make:
 * no popup for that request. Reads need nothing.
 */
export const QUIET_FORBIDDEN = Symbol("quietForbidden");
export const isQuietForbidden = (init: unknown) => !!(init as Record<symbol, unknown> | undefined)?.[QUIET_FORBIDDEN];

/** Only a refused action is worth a popup; a refused read is not (see above). */
export const isRead = (method: string | undefined) => /^(get|head)$/i.test(method || "GET");

export type Forbidden = { message: string; at: number };
type Listener = (f: Forbidden) => void;

export const FORBIDDEN_FALLBACK = "You don't have permission for this. Ask your admin for access if you need it.";
const REPEAT_MS = 20_000;
const listeners = new Set<Listener>();
const lastShown = new Map<string, number>();

/** The server's own reason, unless it is a bare status word. */
export function forbiddenMessage(body: unknown): string {
  const b = body as { error?: unknown; message?: unknown } | null;
  const said = typeof b?.error === "string" ? b.error : typeof b?.message === "string" ? b.message : "";
  return said.trim() && !/^(forbidden|access denied)\.?$/i.test(said.trim()) ? said.trim() : FORBIDDEN_FALLBACK;
}

export function reportForbidden(message: string) {
  const now = Date.now();
  if (now - (lastShown.get(message) ?? 0) < REPEAT_MS) return;
  lastShown.set(message, now);
  listeners.forEach((l) => l({ message, at: now }));
}

/** Reads a 403 response's reason without consuming it, then reports it. */
export async function reportForbiddenResponse(response: Response) {
  let body: unknown = null;
  try {
    body = await response.clone().json();
  } catch {
    // not JSON
  }
  reportForbidden(forbiddenMessage(body));
}

export function onForbidden(l: Listener): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
