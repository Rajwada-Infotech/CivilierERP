// Right half of the sign-in sheet, an ink panel: the line and the masterplan (PlanPanel) — the company's projects as a
// city going up — and the company's figures (GET /api/public-stats) in ruled cells along the bottom strip (PlanFigures). Colours are the theme's. MobileBand is the line alone, above the form on phones and tablets.
import React, { useEffect, useState } from "react";
import { animate, motion, useReducedMotion } from "framer-motion";
import type { PublicStats } from "./config";
import { FLOW } from "./motion";

// ── The masterplan (canvas) ───────────────────────────────────────────────────
// An isometric site plan drawn live in the theme's colours, slowly orbiting like a camera circling the site (drag to
// spin it): one building per project (GET /api/public-stats), each rising floor by floor on its own plot. The share
// given by "Work done" stand finished; the rest stop part-way with a tower crane slewing on the roof. Windows light up
// here and there; pointing at a building outlines it in blue and names its floors. It answers the form: a failed
// sign-in flashes every crane red, and signing in hands the site over — each building tops out in a wave of blue, its
// windows light, the cranes come down and the camera speeds up. Under reduced motion the plan is drawn at a fixed angle
// and holds still.
const GRID_X = 8, GRID_Y = 6, CELL = 4;           // plots, and the plot pitch in plan units (3 plot + 1 road)
const FLOOR = 0.55;                               // a floor's height, in plan units
const ORBIT = (Math.PI * 2) / 140;                // radians a second: one turn in a little over two minutes
const LIGHT = -2.2;                               // where the light comes from, for shading the faces

interface Tower { x: number; y: number; w: number; d: number; floors: number; built: number; start: number; crane: number; lit: number[] }

/** A small seeded random, so the plan is the same on every visit. */
const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

function planTowers(count: number, donePct: number): Tower[] {
  const rnd = seeded(20261229);
  const cells = Array.from({ length: GRID_X * GRID_Y }, (_, k) => k);
  for (let k = cells.length - 1; k > 0; k--) { const j = Math.floor(rnd() * (k + 1)); [cells[k], cells[j]] = [cells[j], cells[k]]; }
  const n = Math.max(6, Math.min(cells.length, count));
  const finished = Math.round((n * Math.max(0, Math.min(100, donePct))) / 100);
  return cells.slice(0, n).map((c, k) => {
    const w = 1.7 + rnd() * 1.1, d = 1.7 + rnd() * 1.1;
    const floors = 3 + Math.floor(rnd() * 12);
    const done = k < finished;
    const built = done ? floors : Math.max(1, Math.round(floors * (0.35 + rnd() * 0.45)));
    return {
      x: (c % GRID_X) * CELL + (3 - w) / 2, y: Math.floor(c / GRID_X) * CELL + (3 - d) / 2, w, d, floors, built,
      start: 0.25 + k * 0.07, crane: done ? -1 : rnd() * Math.PI * 2, lit: Array.from({ length: floors * 4 }, () => rnd()),
    };
  });
}

const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
type Pt = [number, number];

function Masterplan({ projects, donePct, complete, alert }: { projects: number; donePct: number; complete: boolean; alert: number }) {
  const ref = React.useRef<HTMLCanvasElement>(null);
  // What the form has told the plan (read by the running loop), and a redraw for when nothing is animating.
  const live = React.useRef({ complete, alert });
  const redraw = React.useRef<() => void>(() => {});
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const towers = planTowers(projects, donePct);
    const css = getComputedStyle(canvas);
    const tok = (name: string) => css.getPropertyValue(name).trim() || "0 0% 100%";
    const paper = tok("--card"), ink = tok("--foreground"), blue = tok("--primary"), danger = tok("--destructive");
    const P = (a: number) => `hsl(${paper} / ${a})`, B = (a: number) => `hsl(${blue} / ${a})`, INK = `hsl(${ink})`;
    const Rd = (a: number) => `hsl(${danger} / ${a})`;
    let completeAt = -1, alertAt = -1, seenAlert = live.current.alert;

    const spanX = GRID_X * CELL - 1, spanY = GRID_Y * CELL - 1, cx = spanX / 2, cy = spanY / 2;
    const R = Math.hypot(cx, cy) + 0.5, maxZ = 15 * FLOOR + 3.4;
    let W = 0, H = 0, s = 1, ox = 0, oy = 0, raf = 0, hover = -1, angle = -0.35, last = performance.now();
    const drag = { on: false, x: 0, v: 0 };
    const pointer = { x: -1, y: -1 };
    const t0 = performance.now();

    const fit = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      W = r.width; H = r.height;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // The plan turns, so it is fitted by the circle it sweeps.
      s = Math.min((W * 0.96) / (2 * R * Math.SQRT2 * 0.866), (H * 0.97) / (2 * R * Math.SQRT2 * 0.5 + maxZ));
      ox = W / 2; oy = H - R * Math.SQRT2 * 0.5 * s - H * 0.02;
    };
    // Plan (x, y) turned about the site's centre, then projected; depth is how near it sits to the viewer.
    const turn = (x: number, y: number): Pt => {
      const dx = x - cx, dy = y - cy, c = Math.cos(angle), n = Math.sin(angle);
      return [dx * c - dy * n, dx * n + dy * c];
    };
    const iso = (x: number, y: number, z: number): Pt => {
      const [u, v] = turn(x, y);
      return [ox + (u - v) * 0.866 * s, oy + (u + v) * 0.5 * s - z * s];
    };
    const depth = (x: number, y: number) => { const [u, v] = turn(x, y); return u + v; };

    const poly = (pts: Pt[], fill: string | null, stroke: string | null, lw = 1) => {
      ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
    };
    const line = (a: Pt, b: Pt, stroke: string, lw = 1) => {
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke();
    };

    const frame = (now: number) => {
      const t = still ? 99 : (now - t0) / 1000;
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const L = live.current;
      if (L.complete && completeAt < 0) completeAt = t;
      if (L.alert !== seenAlert) { seenAlert = L.alert; alertAt = t; }
      // A failed sign-in: the cranes flash red for a moment.
      const flash = !still && alertAt >= 0 && t - alertAt < 1.6 && Math.sin((t - alertAt) * 16) > -0.3;
      const crane = flash ? Rd : B;
      if (!still && !drag.on) { drag.v *= 0.95; angle += ORBIT * dt * (completeAt >= 0 ? 2.5 : 1) + drag.v; }
      ctx.clearRect(0, 0, W, H);

      // The site: its boundary and the plots, dashed.
      const grid = ease(t / 1.1);
      ctx.globalAlpha = grid;
      poly([iso(-0.5, -0.5, 0), iso(spanX + 0.5, -0.5, 0), iso(spanX + 0.5, spanY + 0.5, 0), iso(-0.5, spanY + 0.5, 0)], P(0.025), P(0.22));
      ctx.setLineDash([3, 4]);
      for (let c = 0; c < GRID_X * GRID_Y; c++) {
        const x = (c % GRID_X) * CELL, y = Math.floor(c / GRID_X) * CELL;
        poly([iso(x, y, 0), iso(x + 3, y, 0), iso(x + 3, y + 3, 0), iso(x, y + 3, 0)], null, P(0.11));
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;

      // Buildings far to near; within each, its four walls far to near, then the roof.
      const order = towers.map((b, k) => [k, depth(b.x + b.w / 2, b.y + b.d / 2)] as const).sort((p, q) => p[1] - q[1]);
      for (const [k] of order) {
        const b = towers[k];
        // Handover: each building tops out in turn, outlined in blue while it rises.
        const hp = completeAt < 0 ? 0 : still ? 1 : ease((t - completeAt - Math.min(0.45, k * 0.016)) / 0.6);
        const grow = Math.max(hp, ease((t - b.start) / 2.4));
        if (grow <= 0) continue;
        const floorsNow = (b.built + (b.floors - b.built) * hp) * grow, z = floorsNow * FLOOR, on = k === hover;
        const blueEdge = on || (hp > 0 && hp < 1);
        const edge = blueEdge ? B(1) : P(0.85), soft = blueEdge ? B(0.55) : P(0.3);
        const base: Pt[] = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.d], [b.x, b.y + b.d]];
        const walls = [0, 1, 2, 3].map((i) => {
          const p = base[i], q = base[(i + 1) % 4];
          return { p, q, dep: depth((p[0] + q[0]) / 2, (p[1] + q[1]) / 2), i };
        }).sort((m, n) => m.dep - n.dep);
        for (const { p, q, i } of walls) {
          const pts: Pt[] = [iso(p[0], p[1], 0), iso(q[0], q[1], 0), iso(q[0], q[1], z), iso(p[0], p[1], z)];
          // Light the wall by which way it faces.
          const [u1, v1] = turn(p[0], p[1]), [u2, v2] = turn(q[0], q[1]);
          const normal = Math.atan2(-(u2 - u1), v2 - v1);
          const shade = 0.02 + 0.07 * (0.5 + 0.5 * Math.cos(normal - LIGHT));
          poly(pts, INK, null); poly(pts, P(shade), edge);
          for (let f = 1; f * FLOOR < z; f++) line(iso(p[0], p[1], f * FLOOR), iso(q[0], q[1], f * FLOOR), soft);
          for (let f = 0; f < Math.floor(floorsNow); f++) {
            const seed = b.lit[f * 4 + i] ?? 1;
            if (seed > 0.2 + 0.8 * hp) continue;
            const flick = still ? 1 : 0.55 + 0.45 * Math.sin(t * (0.6 + seed * 3) + seed * 40);
            const at = (r: number, h: number) => iso(p[0] + (q[0] - p[0]) * r, p[1] + (q[1] - p[1]) * r, f * FLOOR + FLOOR * h);
            poly([at(0.3, 0.3), at(0.7, 0.3), at(0.7, 0.75), at(0.3, 0.75)], B(0.8 * flick), null);
          }
        }
        poly(base.map(([x, y]) => iso(x, y, z)), INK, null);
        poly(base.map(([x, y]) => iso(x, y, z)), on ? B(0.2) : P(0.12), edge, on ? 1.5 : 1);

        // A crane on every building still going up: mast from the roof's corner, the jib slewing round.
        if (b.crane >= 0 && grow > 0.6 && hp < 1) {
          const mx = b.x + 0.35, my = b.y + 0.35, top = z + 2.6, a = b.crane + (still ? 0 : t * 0.18 * (k % 2 ? 1 : -1));
          const al = Math.min(1, (grow - 0.6) / 0.3) * (1 - hp);
          line(iso(mx, my, z), iso(mx, my, top + 0.8), crane(0.95 * al), 1.4);
          const jib = iso(mx + Math.cos(a) * 3.2, my + Math.sin(a) * 3.2, top), tail = iso(mx - Math.cos(a) * 1.1, my - Math.sin(a) * 1.1, top);
          line(tail, jib, crane(0.95 * al), 1.4);
          line(iso(mx, my, top + 0.8), jib, crane(0.45 * al));
          line(iso(mx, my, top + 0.8), tail, crane(0.45 * al));
          const hookAt = 2.2 + Math.sin(t * 0.7 + k) * 0.6;
          const hx = mx + Math.cos(a) * hookAt, hy = my + Math.sin(a) * hookAt;
          line(iso(hx, hy, top), iso(hx, hy, top - 1.3 - Math.sin(t * 0.9 + k) * 0.3), crane(0.7 * al));
        }
      }

      // The building under the pointer: its floors, on a ruled tag.
      if (hover >= 0 && completeAt < 0) {
        const b = towers[hover];
        const [tx, ty] = iso(b.x + b.w / 2, b.y + b.d / 2, b.built * FLOOR);
        const text = b.built === b.floors ? `${b.floors} FLOORS · DONE` : `FLOOR ${b.built} OF ${b.floors}`;
        ctx.font = '600 10px "Sora", sans-serif';
        const w = ctx.measureText(text).width + 16;
        const bx = Math.min(W - w - 6, Math.max(6, tx - w / 2)), by = Math.max(4, ty - 40);
        line([tx, by + 20], [tx, ty - 2], B(0.8));
        ctx.fillStyle = INK; ctx.fillRect(bx, by, w, 20);
        ctx.strokeStyle = B(1); ctx.lineWidth = 1; ctx.strokeRect(bx + 0.5, by + 0.5, w - 1, 19);
        ctx.fillStyle = P(0.95); ctx.fillText(text, bx + 8, by + 13.5);
      }
      if (!still) raf = requestAnimationFrame(frame);
    };

    const pick = () => {
      let best = -1, bestD = 30;
      towers.forEach((b, k) => {
        const [x, y] = iso(b.x + b.w / 2, b.y + b.d / 2, (b.built * FLOOR) / 2);
        const dd = Math.hypot(x - pointer.x, y - pointer.y);
        if (dd < bestD) { bestD = dd; best = k; }
      });
      hover = best;
    };
    const move = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      if (drag.on) { const d = (x - drag.x) * 0.006; angle += d; drag.v = d * 0.5; drag.x = x; }
      pointer.x = x; pointer.y = e.clientY - r.top;
      pick();
      if (still) frame(performance.now());
    };
    const down = (e: PointerEvent) => { drag.on = true; drag.x = e.clientX - canvas.getBoundingClientRect().left; canvas.setPointerCapture(e.pointerId); canvas.style.cursor = "grabbing"; };
    const up = () => { drag.on = false; canvas.style.cursor = "grab"; };
    const leave = () => { hover = -1; pointer.x = -1; if (still) frame(performance.now()); };

    fit();
    canvas.style.cursor = "grab";
    const ro = new ResizeObserver(() => { fit(); if (still) frame(performance.now()); });
    ro.observe(canvas);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("pointerleave", leave);
    raf = requestAnimationFrame(frame);
    redraw.current = () => { if (still) frame(performance.now()); };
    return () => {
      redraw.current = () => {};
      cancelAnimationFrame(raf); ro.disconnect();
      canvas.removeEventListener("pointermove", move); canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointerup", up); canvas.removeEventListener("pointercancel", up); canvas.removeEventListener("pointerleave", leave);
    };
  }, [projects, donePct]);
  useEffect(() => {
    live.current = { complete, alert };
    redraw.current();
  }, [complete, alert]);

  return <canvas ref={ref} className="block w-full h-full touch-none" aria-hidden />;
}

const num = (v: number) => Math.round(v).toLocaleString("en-IN");

function CountUp({ to, suffix = "" }: { to: number; suffix?: string }) {
  const still = useReducedMotion();
  const [v, setV] = useState(still ? to : 0);
  useEffect(() => {
    if (still) { setV(to); return; }
    const c = animate(0, to, { duration: 1.4, delay: 0.6, ease: [0.16, 1, 0.3, 1], onUpdate: setV });
    return () => c.stop();
  }, [to, still]);
  return <>{num(v)}{suffix}</>;
}

const Tagline = ({ small }: { small?: boolean }) => (
  <>
    <p className="label" style={small ? undefined : { color: "hsl(var(--card) / 0.6)" }}>Built for civil contractors</p>
    <p className="title" style={{ color: small ? undefined : "hsl(var(--card))", fontSize: small ? "clamp(20px, 5vw, 24px)" : "clamp(26px, 2.6vw, 38px)", lineHeight: 1.12, margin: "8px 0 0", textWrap: "balance" }}>
      From footing to handover, every site on one sheet.
    </p>
  </>
);

const figuresOf = (stats: PublicStats | null): [number | null, string, string][] => [
  [stats ? stats.projects ?? 0 : null, "", "Projects"],
  [stats ? stats.activeSuppliers ?? 0 : null, "", "Suppliers"],
  [stats ? stats.workOrders ?? 0 : null, "", "Work orders"],
  [stats ? Math.min(100, Math.max(0, stats.workOrderCompletionPct ?? 0)) : null, "%", "Work done"],
];

/** Right of the sheet, above the figures: the line and the masterplan. */
export function PlanPanel({ stats, complete, alert }: { stats: PublicStats | null; complete: boolean; alert: number }) {
  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="px-[clamp(1.5rem,3vw,2.75rem)] pt-[clamp(1.5rem,4.5vh,3rem)] max-w-[600px]">
        <Tagline />
      </div>
      <motion.div className="relative flex-1 min-h-0 px-[3%] pt-2" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ ...FLOW, delay: 0.1 }}>
        <Masterplan projects={stats?.projects ?? 18} donePct={stats?.workOrderCompletionPct ?? 0} complete={complete} alert={alert} />
        <p className="label absolute right-[clamp(1.5rem,3vw,2.75rem)] bottom-3 pointer-events-none" style={{ color: "hsl(var(--card) / 0.45)" }}>
          {stats ? `${num(stats.projects ?? 0)} projects · ` : ""}Drag to turn
        </p>
      </motion.div>
    </div>
  );
}

/** Right of the sheet's bottom strip: the company's figures in ruled cells. */
export function PlanFigures({ stats }: { stats: PublicStats | null }) {
  return (
    <div className="h-full" style={{ padding: "16px clamp(1.5rem,3vw,2.75rem) 18px", borderTop: "1px solid hsl(var(--card) / 0.2)" }}>
      <div className="statrow four">
        {figuresOf(stats).map(([v, suffix, label]) => (
          <div key={label}>
            <p className="label">{label}</p>
            <p className="figure" style={{ fontSize: "clamp(18px, 2vw, 26px)", marginTop: 9 }}>{v === null ? "—" : <CountUp to={v} suffix={suffix} />}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Phones and tablets: the line alone, in a ruled cell above the form. */
export function MobileBand() {
  return (
    <div className="lg:hidden px-6 sm:px-10 pt-6 pb-5" style={{ borderBottom: "1px solid var(--rule)" }}>
      <Tagline small />
    </div>
  );
}
