// One attendance day as a bar from Punch In to Punch Out (or now): time at work, snaps, travel between offices,
// office visits, time outside and tracking gaps — then the same pieces as a list in time order.
import React from "react";
import type { AttendanceMovement, AttendanceRecord } from "@/api/employeeAttendanceApi";
import { HR_HEAD, HR_RULE } from "@/components/hrpayroll/HrUi";
import { fmtDuration, fmtTimeIst } from "@/lib/attendanceFormat";

type Seg = { key: string; kind: "snap" | "travel" | "visit" | "outside" | "gap"; label: string; start: number; end: number; open: boolean; unknown?: boolean };
const COLORS: Record<Seg["kind"] | "work", string> = {
  work: "#16a34a", snap: "#f59e0b", travel: "#0ea5e9", visit: "#6366f1", outside: "#ea580c", gap: "#dc2626",
};
const LEGEND: [Seg["kind"] | "work", string][] = [["work", "At work"], ["visit", "Office visit"], ["travel", "Travel"], ["outside", "Outside"], ["snap", "Snap"], ["gap", "No location / location off"]];

export function DayTimeline({ rec, movements }: { rec: AttendanceRecord; movements: AttendanceMovement[] }) {
  const start = Date.parse(rec.inTime);
  const now = Date.now();
  const end = rec.outTime ? Date.parse(rec.outTime) : Math.max(start + 60_000, Math.min(now, start + 20 * 3_600_000));
  const span = Math.max(60_000, end - start);
  const clamp = (t: number) => Math.min(end, Math.max(start, t));
  const segs: Seg[] = [];
  for (const b of rec.breaks ?? []) {
    if (b.fromMovement) continue; // away time comes from movement below
    segs.push({ key: `b${b.breakId}`, kind: "snap", label: b.type ? `Snap — ${b.type}${b.note ? `: ${b.note}` : ""}` : "Snap", start: clamp(Date.parse(b.start)), end: clamp(b.end ? Date.parse(b.end) : end), open: !b.end });
  }
  for (const m of movements) {
    if (m.autoDismissed) continue;
    const kind: Seg["kind"] = m.kind === "Visit" ? "visit" : m.kind === "Travel" ? "travel" : m.kind === "Outside" ? "outside" : "gap";
    const label = m.kind === "Visit" ? `${m.locationName ?? "Other office"} — visit`
      : m.kind === "Travel" ? (m.legLabel ?? "Travel")
      : m.kind === "Outside" ? `Outside office${m.reason ? ` — ${m.reason}` : ""}`
      : m.kind === "LocationOff" ? "Location turned off" : "No location (tracking stopped)";
    segs.push({ key: `m${m.movementId}`, kind, label, start: clamp(Date.parse(m.start)), end: clamp(m.end ? Date.parse(m.end) : end), open: !m.end, unknown: !!m.timeUnknown });
  }
  segs.sort((a, b) => a.start - b.start);
  const pct = (t: number) => `${((t - start) / span) * 100}%`;
  // Hour marks along the bar.
  const ticks: number[] = [];
  const first = new Date(start); first.setMinutes(0, 0, 0);
  for (let t = first.getTime() + 3_600_000; t < end; t += 3_600_000) ticks.push(t);
  const every = ticks.length > 12 ? 2 : 1;

  return (
    <div className="bg-card p-4 space-y-3" style={{ border: HR_RULE }}>
      <p><span className={HR_HEAD}>Day timeline</span> <span className="text-xs text-muted-foreground">— {fmtTimeIst(rec.inTime)} to {rec.outTime ? fmtTimeIst(rec.outTime) : "now"}</span></p>
      <div className="relative h-9 rounded-md overflow-hidden" style={{ background: COLORS.work }} role="img" aria-label="Timeline of the day">
        {segs.map((s) => (
          <div key={s.key} title={`${s.label} · ${fmtTimeIst(new Date(s.start).toISOString())}–${s.open ? "now" : fmtTimeIst(new Date(s.end).toISOString())}`}
            className="absolute top-0 h-full" style={{ left: pct(s.start), width: `max(3px, ${((s.end - s.start) / span) * 100}%)`, background: COLORS[s.kind],
              backgroundImage: s.open ? "repeating-linear-gradient(45deg, rgba(255,255,255,.25) 0 6px, transparent 6px 12px)" : undefined }} />
        ))}
      </div>
      <div className="relative h-4 text-[0.625rem] text-muted-foreground tabular-nums">
        {ticks.map((t, i) => i % every === 0 && (
          <span key={t} className="absolute -translate-x-1/2" style={{ left: pct(t) }}>{new Date(t).toLocaleTimeString("en-IN", { hour: "numeric", hour12: true, timeZone: "Asia/Kolkata" })}</span>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {LEGEND.map(([k, l]) => <span key={k} className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm" style={{ background: COLORS[k] }} />{l}</span>)}
      </div>
      {segs.length > 0 && (
        <ol className="divide-y divide-foreground/10 text-sm">
          {segs.map((s) => (
            <li key={s.key} className="py-1.5 flex items-center gap-3">
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: COLORS[s.kind] }} />
              <span className="tabular-nums w-36 shrink-0 text-muted-foreground">{fmtTimeIst(new Date(s.start).toISOString())} – {s.open ? "now" : fmtTimeIst(new Date(s.end).toISOString())}</span>
              <span className="flex-1">{s.label}</span>
              <span className="tabular-nums text-muted-foreground">{s.unknown ? "time unknown" : fmtDuration(Math.round((s.end - s.start) / 1000))}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
