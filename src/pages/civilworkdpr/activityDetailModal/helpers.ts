import { Clock, CheckCircle2, type LucideIcon } from "lucide-react";
import type { PhotoPhase } from "@/api/dependencyActivityAssignmentApi";
import { fmtIstDateTime } from "@/lib/istTime";

export type DetailTab = "overview" | "blueprint" | "photos" | "attendance" | "checkpoints" | "daily-log" | "comments" | "history";

export function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
export function diffDays(startStr: string, endStr: string): number | null {
  const s = new Date(`${startStr}T00:00:00`);
  const e = new Date(`${endStr}T00:00:00`);
  const diff = Math.round((e.getTime() - s.getTime()) / 86400000);
  return diff >= 0 ? diff : null;
}

export const TAG_META: Record<PhotoPhase, { label: string; icon: LucideIcon; color: string }> = {
  before: { label: "Before", icon: Clock, color: "#f59e0b" },
  after: { label: "After", icon: CheckCircle2, color: "#22c55e" },
};
export const TAG_ORDER: PhotoPhase[] = ["before", "after"];

// Shared between the carry-forward upload call and PhotoThumb's badge check
// below — a Before photo tagged with exactly this note is one the system
// cloned automatically from the previous After, not one the field engineer
// actually took, and the gallery should say so visibly rather than only in
// the lightbox's fine print.
export const CARRIED_FORWARD_NOTE = "Carried forward from previous After";

export function fmtDateTime(iso: string | null) {
  if (!iso) return "—";
  return fmtIstDateTime(iso);
}

// Best-effort — geolocation is a nice-to-have on a photo, never a blocker
// for the capture itself. Callers get "" on denial/timeout/unsupported.
export function getGeoTag(): Promise<string> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve("");
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(`GPS: ${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`),
      () => resolve(""),
      { timeout: 4000, maximumAge: 60_000 },
    );
  });
}
