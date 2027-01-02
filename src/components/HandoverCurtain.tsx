// The full-screen welcome after signing in. The sign-in page calls handover.cover(name): an ink sheet wipes across the
// whole screen behind a blue drafting edge, "Welcome back, <name>" set large on it, while the app opens underneath;
// once the page has changed it wipes off the same way, uncovering the dashboard. Mounted once, inside the router, so it
// stays up across the change of page. Under reduced motion it fades instead of wiping.
import React, { useEffect, useRef, useSyncExternalStore } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useLocation } from "react-router-dom";

interface Curtain { name: string; phase: "cover" | "uncover"; from: string }

let current: Curtain | null = null;
const listeners = new Set<() => void>();
const publish = (next: Curtain | null) => {
  current = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => { listeners.delete(l); };
};

export const handover = {
  /** Wipe the welcome across the screen; it uncovers by itself once the page under it has changed. */
  cover(name: string) {
    publish({ name, phase: "cover", from: window.location.pathname });
  },
};

const WIPE = [0.76, 0, 0.24, 1] as const;
const COVER_S = 0.6;
const UNCOVER_S = 0.65;
const CARD = (a = 1) => `hsl(var(--card) / ${a})`;
const LABEL = "font-heading text-[0.6875rem] font-semibold uppercase tracking-[0.16em]";

// A seasonal greeting in place of "Welcome back" on the days it runs (India time, both days included); outside them
// the usual welcome shows, so it needs no taking down.
const SEASONAL = { from: "2027-01-01", to: "2027-01-04", greeting: "Happy New Year 2027", label: "CivilierERP · New Year 2027" };
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const isSeasonal = () => { const d = istToday(); return d >= SEASONAL.from && d <= SEASONAL.to; };

/** Two bursts of paper confetti from the lower corners, falling under gravity; drawn on a canvas, no library. */
function Confetti() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth, h = window.innerHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.scale(dpr, dpr);
    const css = getComputedStyle(document.documentElement);
    const token = (name: string, fallback: string) => { const v = css.getPropertyValue(name).trim(); return v ? `hsl(${v})` : fallback; };
    const colours = [token("--primary", "#2f6fed"), token("--card", "#f4f6f2"), "#e8b931", "#e2574c", "#5fb38a", "#f4f6f2"];
    type Bit = { x: number; y: number; vx: number; vy: number; r: number; vr: number; w: number; h: number; c: string; t: number };
    const bits: Bit[] = [];
    const burst = (fromLeft: boolean) => {
      for (let i = 0; i < 90; i++) {
        const angle = (fromLeft ? -60 : -120) * (Math.PI / 180) + (Math.random() - 0.5) * 0.9;
        const speed = 11 + Math.random() * 12;
        bits.push({
          x: fromLeft ? -10 : w + 10, y: h * 0.85,
          vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
          r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.35,
          w: 14 + Math.random() * 12, h: 8 + Math.random() * 8,
          c: colours[i % colours.length], t: Math.random() * Math.PI * 2,
        });
      }
    };
    burst(true); burst(false);
    let raf = 0;
    const tick = () => {
      ctx.clearRect(0, 0, w, h);
      let alive = 0;
      for (const b of bits) {
        b.vx *= 0.985; b.vy = b.vy * 0.985 + 0.32; b.x += b.vx; b.y += b.vy; b.r += b.vr; b.t += 0.12;
        if (b.y > h + 20) continue;
        alive++;
        ctx.save();
        ctx.translate(b.x, b.y); ctx.rotate(b.r); ctx.scale(1, Math.cos(b.t)); // the flutter of a turning paper
        ctx.fillStyle = b.c;
        ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
        ctx.restore();
      }
      if (alive) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} aria-hidden className="absolute inset-0 w-full h-full pointer-events-none" />;
}

export function HandoverCurtain() {
  const c = useSyncExternalStore(subscribe, () => current, () => null);
  const { pathname } = useLocation();
  const still = useReducedMotion();

  // Uncover once the app's page is under the curtain — or after a while, whatever happened.
  useEffect(() => {
    if (!c || c.phase !== "cover") return;
    // On the greeting days it stays up a little longer, so the confetti is seen.
    const t = setTimeout(() => publish({ ...c, phase: "uncover" }), pathname !== c.from ? (isSeasonal() ? 1000 : 420) : 5000);
    return () => clearTimeout(t);
  }, [c, pathname]);

  if (!c) return null;
  const first = c.name.trim().split(/\s+/)[0] || "";
  const seasonal = isSeasonal();
  const greeting = seasonal ? SEASONAL.greeting : "Welcome back";
  const duration = still ? 0.25 : c.phase === "cover" ? COVER_S : UNCOVER_S;
  const done = () => { if (current?.phase === "uncover") publish(null); };

  return (
    <div className="fixed inset-0 z-[2147483000]" role="status" aria-live="polite">
      <motion.div
        className="absolute inset-0 overflow-hidden bg-foreground"
        style={{
          color: CARD(),
          backgroundImage: `linear-gradient(${CARD(0.06)} 1px, transparent 1px), linear-gradient(90deg, ${CARD(0.06)} 1px, transparent 1px)`,
          backgroundSize: "24px 24px",
        }}
        initial={still ? { opacity: 0 } : { clipPath: "inset(0% 100% 0% 0%)" }}
        animate={still ? { opacity: c.phase === "cover" ? 1 : 0 } : { clipPath: c.phase === "cover" ? "inset(0% 0% 0% 0%)" : "inset(0% 0% 0% 100%)" }}
        transition={{ duration, ease: WIPE }}
        onAnimationComplete={done}
      >
        {seasonal && !still && <Confetti />}
        <div className="absolute top-0 left-0 right-0 px-[8vw] py-6 flex items-center gap-2.5">
          <img src="/Civilier.png" alt="" width={30} height={30} className="object-contain" style={{ width: 30, height: 30 }} />
          <span className="font-heading font-semibold text-base tracking-tight">CivilierERP</span>
        </div>

        <div className="h-full w-full flex flex-col justify-center px-[8vw]">
          <motion.p className={LABEL} style={{ color: CARD(0.6) }}
            initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: still ? 0 : 0.3, duration: 0.4 }}>
            {seasonal ? SEASONAL.label : "CivilierERP · Signed in"}
          </motion.p>
          <motion.h1 className="font-heading font-bold mt-4"
            style={{ fontSize: "clamp(44px, 8.5vw, 150px)", lineHeight: 0.95, letterSpacing: "-0.035em", textWrap: "balance" }}
            initial={{ opacity: 0, y: 28 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: still ? 0 : 0.36, duration: 0.55, ease: [0.2, 0.7, 0.2, 1] }}>
            {greeting}{first ? "," : "."}
            {first && <><br />{first}.</>}
          </motion.h1>

          {/* A dimension line that draws itself while the dashboard opens underneath. */}
          <div className="mt-[clamp(1.75rem,5vh,3rem)] w-full max-w-[560px]">
            <div className="relative h-[11px]">
              <span className="absolute left-0 inset-y-0 w-px" style={{ background: CARD(0.7) }} />
              <motion.span className="absolute left-0 right-0 top-1/2 h-px origin-left" style={{ background: CARD() }}
                initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ delay: still ? 0 : 0.45, duration: 1.3, ease: "easeInOut" }} />
              <span className="absolute right-0 inset-y-0 w-px" style={{ background: CARD(0.7) }} />
            </div>
            <p className={`${LABEL} mt-3`} style={{ color: CARD(0.7) }}>Taking you to your dashboard</p>
          </div>
        </div>
      </motion.div>

      {/* The drafting edge leading the wipe, both ways. */}
      {!still && (
        <motion.span
          key={c.phase}
          aria-hidden
          className="absolute inset-y-0 w-[3px] bg-primary"
          initial={{ left: "0%" }}
          animate={{ left: "100%" }}
          transition={{ duration, ease: WIPE }}
        />
      )}
    </div>
  );
}
