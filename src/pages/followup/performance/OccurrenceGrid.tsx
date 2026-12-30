// Performance Report: one holder's periods of a task as a grid that follows the task's frequency — a daily task as
// week columns of seven days (Monday on top), a weekly or monthly task as a strip. Each state has its own shape as well
// as its own colour (solid, half, cross, dashed, hatched, dot), so the legend reads without colour. Hover a cell for
// the date, state, progress, follow-ups and the last note; click one of the holder's own cells to read its follow-ups.
import { useState } from "react";
import { createPortal } from "react-dom";
import type { RecurringTransfer } from "@/api/followupRecurringApi";
import { KIND_TEXT, TRANSFER, fmtDay, monthShort, weekStart, type Cell, type CellKind } from "./grid";

const INK = "hsl(var(--foreground))";
const RED = "hsl(var(--destructive))";
const MUTED = "hsl(var(--muted-foreground))";
const MARK = TRANSFER;

/** One cell's shape for its state. */
function Shape({ kind, x, y, w, h }: { kind: CellKind; x: number; y: number; w: number; h: number }) {
  switch (kind) {
    case "completed":
      return <rect x={x} y={y} width={w} height={h} fill={INK} />;
    case "partial":
      return (
        <g>
          <rect x={x + 0.5} y={y + 0.5} width={w - 1} height={h - 1} fill="none" stroke={INK} strokeWidth={1} />
          <polygon points={`${x},${y + h} ${x},${y} ${x + w},${y + h}`} fill={INK} />
        </g>
      );
    case "notWorked":
      return (
        <g stroke={RED} strokeWidth={1.2}>
          <rect x={x + 0.6} y={y + 0.6} width={w - 1.2} height={h - 1.2} fill="none" />
          <line x1={x + 2.5} y1={y + 2.5} x2={x + w - 2.5} y2={y + h - 2.5} />
          <line x1={x + w - 2.5} y1={y + 2.5} x2={x + 2.5} y2={y + h - 2.5} />
        </g>
      );
    case "open":
      return <rect x={x + 0.5} y={y + 0.5} width={w - 1} height={h - 1} fill="none" stroke={INK} strokeWidth={1} strokeDasharray="2 1.5" />;
    case "other":
      return <rect x={x + 0.5} y={y + 0.5} width={w - 1} height={h - 1} fill="url(#perf-hatch)" stroke={MUTED} strokeOpacity={0.35} strokeWidth={1} />;
    default:
      return <rect x={x + w / 2 - 1.5} y={y + h / 2 - 1.5} width={3} height={3} fill={MUTED} fillOpacity={0.45} />;
  }
}

/** The key: every state's shape and name. */
export function PerfLegend() {
  const kinds: CellKind[] = ["completed", "partial", "notWorked", "open", "other", "none"];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[0.6875rem] text-muted-foreground" role="list" aria-label="Legend">
      {kinds.map((k) => (
        <span key={k} className="inline-flex items-center gap-1.5" role="listitem">
          <svg width={12} height={12} aria-hidden><Hatch /><Shape kind={k} x={0} y={0} w={12} h={12} /></svg>
          {KIND_TEXT[k]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5" role="listitem">
        <svg width={12} height={12} aria-hidden><line x1={2} y1={0} x2={2} y2={12} stroke={MARK} strokeWidth={3} /><polygon points="3,0 11,3.5 3,7" fill={MARK} /></svg>
        <span style={{ color: MARK, fontWeight: 600 }}>Transfer</span>
      </span>
    </div>
  );
}

const Hatch = () => (
  <defs>
    <pattern id="perf-hatch" width={4} height={4} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1={0} y1={0} x2={0} y2={4} stroke={MUTED} strokeOpacity={0.45} strokeWidth={1.2} />
    </pattern>
  </defs>
);

/** The hovered cell and its place on screen (the tip sits just under it). */
interface Hover { cell: Cell; left: number; top: number; bottom: number }

export function OccurrenceGrid({ cells, frequency, from, holderName, transfers, onOpen }: {
  cells: Cell[]; frequency: string; from: string; holderName: string | null; transfers: RecurringTransfer[];
  onOpen: (cell: Cell) => void;
}) {
  const [hover, setHover] = useState<Hover | null>(null);
  const daily = frequency === "Daily";
  const monthly = frequency === "Monthly";
  const C = daily ? 11 : monthly ? 20 : 13;
  const G = 3;
  const LEFT = daily ? 26 : 0;
  // Transfer names get their own band above the month names: hand-overs in on the first line, out on the second.
  const hasMarks = cells.some((c) => c.marker);
  const BAND = hasMarks ? 26 : 0;
  const TOP = 14 + BAND;
  const origin = daily ? weekStart(from) : null;

  // Where each cell sits: a daily one by week column and weekday row, the others along one row.
  const placed = cells.map((c, i) => {
    if (!daily) return { c, col: i, row: 0 };
    const col = Math.round((Date.parse(weekStart(c.start)) - Date.parse(origin!)) / (7 * 86400_000));
    const row = (new Date(`${c.start}T00:00:00Z`).getUTCDay() + 6) % 7;
    return { c, col, row };
  });
  const cols = placed.reduce((m, p) => Math.max(m, p.col + 1), 0);
  const rows = daily ? 7 : 1;
  const width = LEFT + cols * (C + G) + (hasMarks ? 90 : 0);
  const height = TOP + rows * (C + G) + (monthly ? 12 : 0);

  // Month names over the first column that holds a month's 1st (or, for a strip, where the month changes).
  const months: { x: number; text: string }[] = [];
  let lastMonth = "";
  for (const p of placed) {
    const m = p.c.start.slice(0, 7);
    if (m !== lastMonth && (!daily || p.row === 0 || p.c.start.endsWith("-01"))) {
      const x = LEFT + p.col * (C + G);
      if (!months.length || x - months[months.length - 1].x >= 24) months.push({ x, text: monthShort(p.c.start) });
      lastMonth = m;
    }
  }

  const transferAt = (c: Cell) => transfers.find((t) => t.effectiveFrom >= c.start && t.effectiveFrom <= c.end) ?? null;

  return (
    <div className="relative">
      <svg width={width} height={height} role="img" className="block"
        aria-label={`${holderName ?? "—"}: ${cells.filter((c) => c.kind === "completed").length} completed, ${cells.filter((c) => c.kind === "partial").length} partially completed, ${cells.filter((c) => c.kind === "notWorked").length} not worked`}
        onMouseLeave={() => setHover(null)}>
        <Hatch />
        {!monthly && months.map((m) => <text key={m.x} x={m.x} y={BAND + 9} fontSize={9} fill={MUTED}>{m.text}</text>)}
        {daily && (["Mon", "Wed", "Fri"] as const).map((d, i) => (
          <text key={d} x={0} y={TOP + (i * 2) * (C + G) + C - 2} fontSize={9} fill={MUTED}>{d}</text>
        ))}
        {placed.map(({ c, col, row }) => {
          const x = LEFT + col * (C + G);
          const y = TOP + row * (C + G);
          return (
            <g key={c.start}
              onMouseEnter={(e) => { const r = (e.currentTarget as SVGGElement).getBoundingClientRect(); setHover({ cell: c, left: r.left, top: r.top, bottom: r.bottom }); }}
              onClick={() => c.entry && c.kind !== "other" && c.kind !== "none" && onOpen(c)}
              style={{ cursor: c.entry && c.kind !== "other" ? "pointer" : "default" }}>
              <rect x={x - 1} y={y - 1} width={C + 2} height={C + 2} fill="transparent" />
              <Shape kind={c.kind} x={x} y={y} w={C} h={C} />
              {monthly && <text x={x + C / 2} y={y + C + 10} fontSize={8.5} fill={MUTED} textAnchor="middle">{monthShort(c.start)}</text>}
            </g>
          );
        })}
        {/* A transfer: a bar on the left of the period it took effect in, topped by a tag with the other person's name
            ("to …" where it left this person, "from …" where it came to them). Tags share the top line unless they'd
            overlap; then the later one drops to the second. */}
        {(() => {
          const lanes: number[] = [];
          return placed.filter((p) => p.c.marker).map(({ c, col }) => {
            const x = LEFT + col * (C + G) - 2;
            const t = transferAt(c);
            const label = c.marker === "in" ? `from ${t?.fromName ?? "—"}` : `to ${t?.toName ?? "—"}`;
            const w = label.length * 5.4 + 10;
            let lane = lanes.findIndex((end) => end + 4 < x);
            if (lane < 0) lane = lanes.length < 2 ? lanes.length : 1;
            lanes[lane] = x + w;
            const y = lane * 13;
            return (
              <g key={`m${c.start}`} pointerEvents="none">
                <line x1={x} y1={y + 11} x2={x} y2={TOP + rows * (C + G) - G} stroke={MARK} strokeWidth={3} />
                <rect x={x - 1.5} y={y} width={w} height={12} fill={MARK} />
                <text x={x + 3} y={y + 9} fontSize={9} fontWeight={700} fill="#fff">{label}</text>
              </g>
            );
          });
        })()}
      </svg>
      {/* On the page root, not inside the sheet (whose animation would move a fixed box); under the cell, above it
          near the bottom of the window, kept inside the window's width. */}
      {hover && createPortal(
        <div className="fixed z-[100] pointer-events-none w-max max-w-[280px] bg-card text-foreground px-2.5 py-2 text-[0.6875rem] leading-snug shadow-md"
          style={{
            left: Math.max(8, Math.min(hover.left, window.innerWidth - 290)),
            ...(hover.bottom + 120 > window.innerHeight ? { bottom: window.innerHeight - hover.top + 6 } : { top: hover.bottom + 6 }),
            border: "1px solid hsl(var(--foreground))",
          }}>
          <p className="font-semibold">{hover.cell.entry?.label ?? (hover.cell.start === hover.cell.end ? fmtDay(hover.cell.start) : `${fmtDay(hover.cell.start)} – ${fmtDay(hover.cell.end)}`)}</p>
          <p>{hover.cell.kind === "other" ? `Held by ${hover.cell.entry?.assigneeName ?? "someone else"}` : KIND_TEXT[hover.cell.kind]}</p>
          {hover.cell.entry && hover.cell.kind !== "other" && (
            <>
              <p className="tabular-nums">Progress {hover.cell.entry.progress}% · {hover.cell.entry.followUpCount} follow-up{hover.cell.entry.followUpCount === 1 ? "" : "s"}</p>
              {hover.cell.entry.lastNote && <p className="text-muted-foreground line-clamp-3">Last: {hover.cell.entry.lastNote}</p>}
            </>
          )}
          {hover.cell.marker && (() => {
            const t = transferAt(hover.cell);
            return t ? <p className="mt-1 font-semibold" style={{ color: MARK }}>{hover.cell.marker === "in" ? `Transferred from ${t.fromName}` : `Transferred to ${t.toName}`}{t.reason ? ` · ${t.reason}` : ""}</p> : null;
          })()}
        </div>,
        document.body,
      )}
    </div>
  );
}
