// The full-screen welcome after signing in. The sign-in page calls handover.cover(name): an ink sheet wipes across the
// whole screen behind a blue drafting edge, "Welcome back, <name>" set large on it, while the app opens underneath;
// once the page has changed it wipes off the same way, uncovering the dashboard. Mounted once, inside the router, so it
// stays up across the change of page. Under reduced motion it fades instead of wiping.
import React, { useEffect, useSyncExternalStore } from "react";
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

export function HandoverCurtain() {
  const c = useSyncExternalStore(subscribe, () => current, () => null);
  const { pathname } = useLocation();
  const still = useReducedMotion();

  // Uncover once the app's page is under the curtain — or after a while, whatever happened.
  useEffect(() => {
    if (!c || c.phase !== "cover") return;
    const t = setTimeout(() => publish({ ...c, phase: "uncover" }), pathname !== c.from ? 420 : 5000);
    return () => clearTimeout(t);
  }, [c, pathname]);

  if (!c) return null;
  const first = c.name.trim().split(/\s+/)[0] || "";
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
        <div className="absolute top-0 left-0 right-0 px-[8vw] py-6 flex items-center gap-2.5">
          <img src="/Civilier.png" alt="" width={30} height={30} className="object-contain" style={{ width: 30, height: 30 }} />
          <span className="font-heading font-semibold text-base tracking-tight">CivilierERP</span>
        </div>

        <div className="h-full w-full flex flex-col justify-center px-[8vw]">
          <motion.p className={LABEL} style={{ color: CARD(0.6) }}
            initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: still ? 0 : 0.3, duration: 0.4 }}>
            CivilierERP · Signed in
          </motion.p>
          <motion.h1 className="font-heading font-bold mt-4"
            style={{ fontSize: "clamp(44px, 8.5vw, 150px)", lineHeight: 0.95, letterSpacing: "-0.035em", textWrap: "balance" }}
            initial={{ opacity: 0, y: 28 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: still ? 0 : 0.36, duration: 0.55, ease: [0.2, 0.7, 0.2, 1] }}>
            Welcome back{first ? "," : "."}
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
