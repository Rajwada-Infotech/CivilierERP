// One attendance day told in order, from Punch In to Punch Out (or now): a coloured bar, how long each kind of time
// took, and one step per thing that happened — at work, travel, office visit, outside, snap, no location.
import React, { useState } from "react";
import { AlertTriangle, Briefcase, Building2, Car, Coffee, LogIn, LogOut, MapPinOff, Navigation } from "lucide-react";
import type { AttendanceMovement, AttendanceRecord, LocationPointAudit } from "@/api/employeeAttendanceApi";
import { HR_HEAD, HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { fmtDuration, fmtTimeIst } from "@/lib/attendanceFormat";

export type StepKind = "work" | "visit" | "travel" | "outside" | "snap" | "gap";
export interface DayStep {
  key: string; kind: StepKind; title: string; note?: string; start: number; end: number;
  open: boolean; unknown?: boolean; warn?: string; ignored?: boolean;
}

const KIND: Record<StepKind, { label: string; color: string; icon: React.ElementType }> = {
  work: { label: "At work", color: "#16a34a", icon: Briefcase },
  visit: { label: "Office visit", color: "#6366f1", icon: Building2 },
  travel: { label: "Travel", color: "#0ea5e9", icon: Car },
  outside: { label: "Outside", color: "#ea580c", icon: Navigation },
  snap: { label: "Snap", color: "#f59e0b", icon: Coffee },
  gap: { label: "No location", color: "#dc2626", icon: MapPinOff },
};
const ORDER: StepKind[] = ["work", "visit", "travel", "outside", "snap", "gap"];

const decided = (m: AttendanceMovement) =>
  m.review ? `Counted as ${m.review.decision === "Work" ? "work" : "snap"}${m.review.by === "Auto" ? " automatically" : " by HR"}` : null;
const join = (...x: (string | null | undefined | false)[]) => x.filter(Boolean).join(" · ") || undefined;

function movementStep(m: AttendanceMovement): Pick<DayStep, "kind" | "title" | "note" | "warn" | "unknown"> {
  if (m.kind === "Visit") return { kind: "visit", title: `At ${m.locationName ?? "another office"}`, note: "Office visit" };
  if (m.kind === "Travel") {
    return {
      kind: "travel", title: m.toPlace && m.toPlace === m.fromPlace ? `Out, then back at ${m.toPlace}` : m.toPlace ? `${m.fromPlace ?? "Office"} → ${m.toPlace}` : `Left ${m.fromPlace ?? "the office"}, not at an office yet`,
      note: join("Travel between offices", m.reason, m.timeUnknown && "exact travel time not known, no location around then",
        m.leftAfter && `last seen at ${m.fromPlace ?? "the office"} at ${fmtTimeIst(m.start)}, may have left a little later`), unknown: !!m.timeUnknown,
    };
  }
  const noReason = m.skipped ? "Employee skipped the reason" : "Employee has not given a reason";
  const reason = m.reason ? `Reason: ${m.reason}` : null;
  if (m.kind === "Outside") return { kind: "outside", title: "Outside the office", note: join(reason, decided(m)), warn: !reason && !m.review && m.end ? noReason : undefined };
  return {
    kind: "gap", title: m.kind === "LocationOff" ? "Phone location was off" : m.cause === "Network unavailable" ? "No network" : "App was closed, no location",
    note: join(reason, decided(m)), warn: !reason && !m.review ? noReason : undefined,
  };
}

/** Every step of the day in time order, with the time in between shown as "At work". */
// eslint-disable-next-line react-refresh/only-export-components
export function daySteps(rec: AttendanceRecord, movements: AttendanceMovement[], points: LocationPointAudit[] = [], now = Date.now()) {
  const start = Date.parse(rec.inTime);
  const end = rec.outTime ? Date.parse(rec.outTime) : Math.max(start + 60_000, Math.min(now, start + 20 * 3_600_000));
  const clamp = (t: number) => Math.min(end, Math.max(start, t));
  const items: (DayStep & { after?: string | null })[] = [];
  for (const b of rec.breaks ?? []) {
    if (b.fromMovement) continue; // away time comes from movement below
    items.push({ key: `b${b.breakId}`, kind: "snap", title: b.type && b.type !== "Snap" ? `Snap: ${b.type}` : "Snap", note: b.note ?? undefined,
      start: clamp(Date.parse(b.start)), end: clamp(b.end ? Date.parse(b.end) : end), open: !b.end });
  }
  for (const m of movements) {
    const s = movementStep(m);
    items.push({ ...s, key: `m${m.movementId}`, start: clamp(Date.parse(m.start)), end: clamp(m.end ? Date.parse(m.end) : end), open: !m.end,
      after: m.kind === "Travel" ? m.toPlace : m.kind === "Visit" ? null : m.firstAfter?.place,
      ...(m.autoDismissed ? { ignored: true, warn: undefined, note: m.dismissNote ?? "GPS drift" } : {}) });
  }
  items.sort((a, b) => a.start - b.start || a.end - b.end);
  const steps: DayStep[] = [];
  let at = start, place = rec.inWorkLocation?.name ?? null;
  // Good readings inside one of the employee's own offices: they may move between their offices without a trip.
  const seen = points.filter((p) => p.result === "Inside" && p.locationName && p.accuracyM != null && p.accuracyM <= 50)
    .map((p) => ({ t: Date.parse(p.at), name: p.locationName as string })).sort((a, b) => a.t - b.t);
  const work = (to: number) => {
    const add = (from: number, till: number) => {
      if (till - from >= 60_000) steps.push({ key: `w${from}`, kind: "work", title: place ? `At work, ${place}` : "At work", start: from, end: till, open: !rec.outTime && till === end });
    };
    let from = at;
    const here = seen.filter((p) => p.t >= at && p.t < to);
    here.forEach((p, i) => {
      // Two readings in a row at the other office, so one stray reading never moves anybody.
      if (p.name === place || here[i + 1]?.name !== p.name) return;
      if (p.t - from >= 60_000) { add(from, p.t); from = p.t; }
      place = p.name;
    });
    add(from, to);
  };
  for (const { after, ...s } of items) {
    if (s.ignored) continue;
    work(s.start);
    steps.push(s);
    if (s.end >= at) { at = s.end; if (after) place = after; }
  }
  work(end);
  return { start, end, steps, ignored: items.filter((s) => s.ignored) };
}

function Row({ color, icon: Icon, time, title, note, warn, right, last }: {
  color: string; icon: React.ElementType; time: string; title: string; note?: string; warn?: string; right?: string; last?: boolean;
}) {
  return (
    <li className="relative flex gap-3 pb-4 last:pb-0">
      {!last && <span aria-hidden className="absolute left-[0.9375rem] top-8 bottom-0 w-px bg-foreground/20" />}
      <span className="h-8 w-8 shrink-0 flex items-center justify-center" style={{ background: color, color: color.startsWith("#") ? "#fff" : "hsl(var(--background))" }}><Icon size={15} aria-hidden /></span>
      <div className="min-w-0 flex-1 sm:flex sm:gap-4">
        <p className={`${HR_NUM} sm:w-40 shrink-0 text-xs sm:text-sm sm:leading-8 text-muted-foreground`}>{time}</p>
        <div className="min-w-0 flex-1 sm:pt-1.5">
          <p className="text-sm font-semibold text-foreground">{title}</p>
          {note && <p className="text-xs text-muted-foreground mt-0.5">{note}</p>}
          {warn && <p className="text-xs font-semibold text-destructive mt-0.5 flex items-center gap-1"><AlertTriangle size={12} className="shrink-0" aria-hidden /> {warn}</p>}
        </div>
      </div>
      {right && <p className={`${HR_NUM} shrink-0 text-right text-sm font-semibold sm:leading-8`}>{right}</p>}
    </li>
  );
}

export function DayTimeline({ rec, movements, points }: { rec: AttendanceRecord; movements: AttendanceMovement[]; points?: LocationPointAudit[] }) {
  const [showIgnored, setShowIgnored] = useState(false);
  const { start, end, steps, ignored } = daySteps(rec, movements, points);
  const span = Math.max(60_000, end - start);
  const pct = (t: number) => `${((t - start) / span) * 100}%`;
  const clock = (t: number) => fmtTimeIst(new Date(t).toISOString());
  const range = (s: DayStep) => `${clock(s.start)} – ${s.open ? "now" : clock(s.end)}`;
  const length = (s: DayStep) => (s.unknown ? "Not known" : fmtDuration(Math.round((s.end - s.start) / 1000)));
  const totals = ORDER.map((k) => {
    const of = steps.filter((s) => s.kind === k);
    const known = of.filter((s) => !s.unknown);
    return { k, n: of.length, text: known.length ? fmtDuration(Math.round(known.reduce((t, s) => t + s.end - s.start, 0) / 1000)) : "Not known", partly: known.length > 0 && known.length < of.length };
  }).filter((t) => t.n > 0);
  const toCheck = steps.filter((s) => s.warn).length;
  // Hour marks along the bar.
  const ticks: number[] = [];
  const first = new Date(start); first.setMinutes(0, 0, 0);
  for (let t = first.getTime() + 3_600_000; t < end; t += 3_600_000) ticks.push(t);
  const every = Math.ceil(ticks.length / 6) || 1;

  return (
    <div className="bg-card p-4 space-y-4" style={{ border: HR_RULE }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p><span className={HR_HEAD}>How the day went</span> <span className="text-xs text-muted-foreground">{clock(start)} to {rec.outTime ? clock(end) : "now"}</span></p>
        {toCheck > 0 && <span className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-semibold border border-destructive text-destructive"><AlertTriangle size={13} aria-hidden /> {toCheck} without a reason</span>}
      </div>

      <div>
        <div className="relative h-8 overflow-hidden" style={{ background: KIND.work.color }} role="img" aria-label="Bar of the day; every part is listed below">
          {steps.filter((s) => s.kind !== "work").map((s) => (
            <div key={s.key} title={`${s.title} · ${range(s)}`} className="absolute top-0 h-full"
              style={{ left: pct(s.start), width: `max(3px, ${((s.end - s.start) / span) * 100}%)`, background: KIND[s.kind].color }} />
          ))}
        </div>
        <div className="relative h-4 mt-1 text-[0.625rem] text-muted-foreground tabular-nums">
          {ticks.map((t, i) => i % every === 0 && (
            <span key={t} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: pct(t) }}>{new Date(t).toLocaleTimeString("en-IN", { hour: "numeric", hour12: true, timeZone: "Asia/Kolkata" })}</span>
          ))}
        </div>
      </div>

      <dl className="flex flex-wrap gap-x-6 gap-y-3">
        {totals.map((t) => (
          <div key={t.k}>
            <dt className={`${HR_LBL} flex items-center gap-1.5`}><span className="h-2.5 w-2.5" style={{ background: KIND[t.k].color }} />{KIND[t.k].label}</dt>
            <dd className={`${HR_NUM} text-sm font-bold mt-1`}>{t.text}{t.partly && <span className="font-normal text-xs text-muted-foreground"> + part not known</span>}</dd>
          </div>
        ))}
      </dl>

      <ol className="pt-4 border-t border-foreground/15">
        <Row color="hsl(var(--foreground))" icon={LogIn} time={clock(start)} title="Punched in" note={rec.inWorkLocation?.name ?? undefined} />
        {steps.map((s) => (
          <Row key={s.key} color={KIND[s.kind].color} icon={KIND[s.kind].icon} time={range(s)} title={s.title} note={s.note} warn={s.warn} right={length(s)} last={!rec.outTime && s === steps[steps.length - 1]} />
        ))}
        {rec.outTime && <Row color="hsl(var(--foreground))" icon={LogOut} time={clock(end)} title={rec.autoOut ? "Punched out automatically" : "Punched out"} note={rec.outWorkLocation?.name ?? undefined} last />}
      </ol>

      {!movements.length && <p className="text-xs text-muted-foreground">No movement recorded on this day. Trips and office visits appear here when the employee uses the phone app.</p>}
      {ignored.length > 0 && (
        <div className="text-xs text-muted-foreground">
          <button type="button" aria-expanded={showIgnored} onClick={() => setShowIgnored((x) => !x)} className="underline underline-offset-2">
            {showIgnored ? "Hide" : "Show"} {ignored.length} very short {ignored.length === 1 ? "trip" : "trips"} ignored as GPS error
          </button>
          {showIgnored && <ul className="mt-1.5 space-y-1">{ignored.map((s) => <li key={s.key} className="tabular-nums">{range(s)} · {length(s)}{s.note ? ` · ${s.note}` : ""}</li>)}</ul>}
        </div>
      )}
    </div>
  );
}
