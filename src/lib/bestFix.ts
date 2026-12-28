// Which GPS reading to punch with. The same file is used by the web portal (src/lib/bestFix.ts); a test keeps them equal.
// Rule: take fresh readings and trust the most accurate one. A reading is never chosen because it happens to fall inside
// the office: that would stretch the office area. The server checks the chosen one again and decides.

export interface Fix { latitude: number; longitude: number; accuracy: number | null; at: number }
export interface Office { name: string; lat: number; lng: number; radius: number }

export const GPS = {
  goodM: 20,          // accurate enough to stop at once
  usableM: 50,        // accurate enough once a second reading agrees
  maxM: 100,          // rougher than this is never used (the server refuses it too)
  maxAgeMs: 5_000,    // older readings are the phone's memory, not where it is now
  maxReadings: 5,
  gapMs: 2_000,       // between two readings that count
  maxMs: 20_000,      // the whole search
} as const;

export function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(bLat - aLat) / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLng - aLng) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const acc = (f: Fix) => f.accuracy ?? Infinity;
export const isInside = (f: Fix, offices: Office[]) => offices.some((o) => distanceM(f.latitude, f.longitude, o.lat, o.lng) <= o.radius);

/**
 * Is this a new reading? Its own time is recent, or it is newer than the one before it (a phone whose clock is wrong still
 * gives readings that move forward in time).
 */
export const isFresh = (f: Fix, before: Fix | null, now: number) =>
  before ? f.at > before.at : Math.abs(now - f.at) <= GPS.maxAgeMs;

/** The most accurate reading; between two about as good, the later one. */
export function bestFix(list: Fix[]): Fix | null {
  return list.reduce<Fix | null>((best, f) => (!best || acc(f) < acc(best) - 5 || (Math.abs(acc(f) - acc(best)) <= 5 && f.at >= best.at) ? f : best), null);
}

/** Enough to go on, or take another reading? */
export function isEnough(list: Fix[], offices: Office[]): boolean {
  const best = bestFix(list);
  if (!best) return false;
  if (list.length >= GPS.maxReadings) return true;
  const here = offices.length === 0 || isInside(best, offices);
  return here && (acc(best) <= GPS.goodM || (list.length > 1 && acc(best) <= GPS.usableM));
}
