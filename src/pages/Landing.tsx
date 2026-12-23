import { useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import { useAppVersion } from "@/hooks/useAppVersion";
import "./landing.css";

/** Per-element animation timing for the classes in landing.css. */
const t = (vars: Record<string, string | number>) =>
  Object.fromEntries(Object.entries(vars).map(([k, v]) => [`--ld-${k}`, typeof v === "number" ? `${v}s` : v])) as CSSProperties;

// ── Animated background orbs ──────────────────────────────────────────────────
function BackgroundOrbs() {
  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden">
      {/* Large slow-drifting blobs */}
      <div className="ld-orb ld-orb1 absolute rounded-full blur-[120px]"
        style={{ width: 500, height: 500, top: "-10%", left: "-8%", background: "rgba(124,58,237,0.22)" }} />
      <div className="ld-orb ld-orb2 absolute rounded-full blur-[100px]"
        style={{ width: 400, height: 400, bottom: "-8%", right: "-6%", background: "rgba(79,70,229,0.20)" }} />
      <div className="ld-orb ld-orb3 absolute rounded-full blur-[80px]"
        style={{ width: 260, height: 260, top: "40%", right: "20%", background: "rgba(139,92,246,0.14)" }} />

      {/* Dot grid */}
      <div className="absolute inset-0"
        style={{ backgroundImage: "radial-gradient(circle, rgba(167,139,250,0.07) 1px, transparent 1px)", backgroundSize: "28px 28px" }} />

      {/* Scan line: the full-height layer moves down its own height, carrying the line along its top edge */}
      <div className="ld-scan absolute inset-0">
        <div className="absolute left-0 right-0 top-0 h-px"
          style={{ background: "linear-gradient(90deg,transparent,rgba(167,139,250,0.4) 50%,transparent)" }} />
      </div>

      {/* Floating construction icons */}
      {[
        { x: "7%",  delay: 0,   dur: 7,   type: "brick" },
        { x: "20%", delay: 2,   dur: 9,   type: "bolt" },
        { x: "38%", delay: 4,   dur: 6,   type: "triangle" },
        { x: "62%", delay: 1,   dur: 8,   type: "brick" },
        { x: "80%", delay: 3,   dur: 7,   type: "bolt" },
        { x: "93%", delay: 0.5, dur: 6.5, type: "triangle" },
      ].map((p, i) => (
        <div key={i} className="ld-float absolute bottom-0" style={{ left: p.x, ...t({ dur: p.dur, delay: p.delay }) }}>
          {p.type === "bolt" ? (
            <svg width="12" height="12" viewBox="0 0 12 12">
              <polygon points="6,1 10.2,3.5 10.2,8.5 6,11 1.8,8.5 1.8,3.5" fill="none" stroke="rgba(167,139,250,0.55)" strokeWidth="1" />
              <circle cx="6" cy="6" r="2" fill="none" stroke="rgba(167,139,250,0.4)" strokeWidth="0.8" />
            </svg>
          ) : p.type === "triangle" ? (
            <svg width="13" height="12" viewBox="0 0 13 12">
              <polygon points="6.5,1 12,11 1,11" fill="none" stroke="rgba(167,139,250,0.5)" strokeWidth="1" />
            </svg>
          ) : (
            <svg width="14" height="10" viewBox="0 0 14 10">
              <rect width="14" height="10" rx="1" fill="none" stroke="rgba(167,139,250,0.6)" strokeWidth="1.2" />
              <line x1="7" y1="0" x2="7" y2="10" stroke="rgba(167,139,250,0.4)" strokeWidth="0.8" />
              <line x1="0" y1="5" x2="14" y2="5" stroke="rgba(167,139,250,0.4)" strokeWidth="0.8" />
            </svg>
          )}
        </div>
      ))}

      {/* Pulsing ring accents */}
      {[[15, 25], [80, 70], [50, 85]].map(([lp, tp], i) => (
        <div key={i} className="ld-ring absolute rounded-full border"
          style={{ width: 120, height: 120, left: `${lp}%`, top: `${tp}%`, borderColor: "rgba(167,139,250,0.08)", ...t({ dur: 4 + i, delay: i * 1.2 }) }} />
      ))}
    </div>
  );
}

// ── Rising skyline: buildings self-construct floor by floor, tower crane
// swings and lowers a load — the site's own "under construction" motif. ──────
function ConstructionSkyline() {
  // Each building: [x, width, floors, floorHeight]. Heights are derived so
  // the silhouette reads as a real skyline instead of uniform bars.
  const buildings: { x: number; w: number; floors: number; fh: number; delay: number }[] = [
    { x: 40, w: 46, floors: 4, fh: 16, delay: 0 },
    { x: 96, w: 60, floors: 7, fh: 15, delay: 0.15 },
    { x: 168, w: 42, floors: 5, fh: 14, delay: 0.35 },
    { x: 222, w: 70, floors: 9, fh: 16, delay: 0.05 },
    { x: 306, w: 50, floors: 6, fh: 15, delay: 0.25 },
    { x: 1560, w: 54, floors: 6, fh: 15, delay: 0.1 },
    { x: 1626, w: 40, floors: 4, fh: 16, delay: 0.3 },
    { x: 1678, w: 66, floors: 8, fh: 15, delay: 0 },
    { x: 1756, w: 44, floors: 5, fh: 14, delay: 0.2 },
  ];

  return (
    <div className="absolute inset-x-0 bottom-0 pointer-events-none overflow-hidden" style={{ height: 220 }}>
      <svg
        viewBox="0 0 1920 220"
        preserveAspectRatio="xMidYMax slice"
        className="absolute inset-0 w-full h-full"
      >
        {/* Ground / foundation line */}
        <line x1="0" y1="219" x2="1920" y2="219" pathLength={1} className="ld-draw" style={t({ dur: 1.6 })}
          stroke="rgba(167,139,250,0.18)" strokeWidth="1" />

        {buildings.map((b, bi) => {
          const total = b.floors * b.fh;
          const top = 220 - total;
          return (
            <g key={bi}>
              {/* Building rises up from the ground, then settles */}
              <rect
                x={b.x} width={b.w} y={top} height={total}
                fill="rgba(124,58,237,0.10)"
                stroke="rgba(167,139,250,0.28)" strokeWidth="1"
                className="ld-build" style={t({ delay: 0.6 + b.delay })}
              />
              {/* Floor divider lines, drawn in sequence after the shell settles */}
              {Array.from({ length: b.floors - 1 }).map((_, fi) => (
                <line key={fi}
                  x1={b.x} x2={b.x + b.w}
                  y1={top + (fi + 1) * b.fh} y2={top + (fi + 1) * b.fh}
                  stroke="rgba(167,139,250,0.14)" strokeWidth="1"
                  className="ld-show" style={t({ delay: 1.5 + b.delay + fi * 0.04 })} />
              ))}
              {/* A handful of lit windows blink on after construction finishes */}
              {Array.from({ length: b.floors }).map((_, fi) =>
                fi % 2 === 0 ? (
                  <rect key={fi}
                    x={b.x + b.w / 2 - 3} width={6}
                    y={top + fi * b.fh + b.fh / 2 - 3} height={6}
                    fill="rgba(196,181,253,0.5)"
                    className="ld-window" style={t({ delay: 1.9 + b.delay + fi * 0.06 })} />
                ) : null,
              )}
            </g>
          );
        })}

        {/* ── Tower crane, mid-right, swinging its jib over the skyline ── */}
        <g transform="translate(430,0)">
          <line x1="0" y1="220" x2="0" y2="30" stroke="rgba(167,139,250,0.35)" strokeWidth="2"
            pathLength={1} className="ld-draw" style={t({ dur: 1, delay: 0.3 })} />
          {/* Cross-bracing on the mast */}
          {[60, 100, 140, 180].map((y, i) => (
            <line key={i} x1="-6" y1={220 - y + 14} x2="6" y2={220 - y}
              stroke="rgba(167,139,250,0.18)" strokeWidth="1"
              className="ld-show" style={t({ delay: 0.5 + i * 0.08 })} />
          ))}
          {/* Jib arm + counter-jib, gently swinging about the mast top */}
          <g className="ld-jib">
            <line x1="-40" y1="30" x2="160" y2="30" stroke="rgba(167,139,250,0.4)" strokeWidth="2" />
            <line x1="-40" y1="30" x2="0" y2="6" stroke="rgba(167,139,250,0.28)" strokeWidth="1.5" />
            <line x1="160" y1="30" x2="0" y2="6" stroke="rgba(167,139,250,0.28)" strokeWidth="1.5" />
            <line x1="0" y1="6" x2="0" y2="30" stroke="rgba(167,139,250,0.28)" strokeWidth="1.5" />
            {/* Trolley riding the jib, and the pulley the cable runs through —
                both stay pinned to the arm; only the cable/hook below move,
                so the rope never visually detaches from the crane. */}
            <rect x="126" y="26" width="8" height="6" rx="1" fill="rgba(167,139,250,0.35)" />
            <circle cx="130" cy="32" r="2" fill="none" stroke="rgba(167,139,250,0.5)" strokeWidth="1" />
            {/* Hoist cable — top end fixed at the pulley (130,32); it stretches
                down while the hook/load ride its bottom end. */}
            <line x1="130" y1="32" x2="130" y2="70" className="ld-cable"
              stroke="rgba(167,139,250,0.35)" strokeWidth="1" />
            <g className="ld-hoist">
              <g className="ld-sway">
                {/* Hook */}
                <path d="M126,0 L126,6 Q126,10 130,10 Q134,10 134,6 L134,0"
                  fill="none" stroke="rgba(167,139,250,0.4)" strokeWidth="1" />
                {/* Load block, slung from two chain lines */}
                <line x1="124" y1="4" x2="120" y2="14" stroke="rgba(167,139,250,0.3)" strokeWidth="0.8" />
                <line x1="136" y1="4" x2="140" y2="14" stroke="rgba(167,139,250,0.3)" strokeWidth="0.8" />
                <rect x="118" y="14" width="24" height="14" rx="2" fill="rgba(124,58,237,0.28)" stroke="rgba(167,139,250,0.55)" strokeWidth="1" />
                <line x1="118" y1="21" x2="142" y2="21" stroke="rgba(167,139,250,0.35)" strokeWidth="0.8" />
              </g>
            </g>
          </g>
        </g>
      </svg>
    </div>
  );
}

export default function Landing() {
  const navigate = useNavigate();
  const [exiting, setExiting] = useState(false);
  const { appVersion } = useAppVersion();

  // Login is loaded on demand (App.tsx): start fetching it when the pointer reaches the button, and move on
  // once the half-second fade-out and the download have both finished.
  const loadLogin = () => import("./Login");
  function handleEnter() {
    setExiting(true);
    Promise.all([loadLogin(), new Promise((r) => setTimeout(r, 500))]).then(
      () => navigate("/login"),
      () => navigate("/login"),
    );
  }

  return (
    <div
      className={`ld-root relative w-full overflow-hidden${exiting ? " ld-exit" : ""}`}
      style={{ height: "100dvh", background: "#0d0a1a", color: "#e5e7eb", fontFamily: '"DM Sans","Noto Sans",system-ui,sans-serif', display: "flex", flexDirection: "column" }}
    >
      <BackgroundOrbs />
      <ConstructionSkyline />

      {/* ── Main content ── */}
      <div className="relative z-10 flex flex-col items-center justify-center flex-1 px-6 text-center">
        {/* Badge */}
        <div
          className="ld-badge inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium mb-6"
          style={{ background: "rgba(124,58,237,0.15)", border: "1px solid rgba(167,139,250,0.30)", color: "#c4b5fd" }}>
          <span className="ld-dot w-1.5 h-1.5 rounded-full bg-purple-400" />
          ERP for Real Estate &amp; Civil Construction
        </div>

        {/* Headline */}
        <h1
          className="ld-h1 font-black leading-[1.06] tracking-tight mb-4"
          style={{ fontSize: "clamp(2.6rem,6.5vw,5rem)" }}>
          <span className="text-white">One platform for your</span>
          <br />
          <span
            style={{ background: "linear-gradient(135deg,#7c3aed,#a78bfa,#c4b5fd)", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent", display: "inline-block" }}>
            entire business !
          </span>
        </h1>

        {/* Sub-copy */}
        <p
          className="ld-sub max-w-lg text-base leading-relaxed mb-10"
          style={{ color: "rgba(255,255,255,0.38)" }}>
          Finance, material, engineering, CRM, and sales — unified in a single ERP built for construction companies.
        </p>

        {/* CTA */}
        <div className="ld-cta">
          <button onClick={handleEnter} onPointerEnter={loadLogin} onFocus={loadLogin}
            className="ld-enter px-7 py-2.5 rounded-xl text-sm font-semibold"
            style={{ border: "1.5px solid rgba(167,139,250,0.45)", color: "#c4b5fd", background: "transparent" }}>
            Enter CivilierERP →
          </button>
        </div>
      </div>

      {/* ── Footer strip ── */}
      <div
        className="ld-footer relative z-10 flex items-center justify-between px-8 py-3"
        style={{ borderTop: "1px solid rgba(167,139,250,0.08)" }}>
        <span className="text-[0.6875rem]" style={{ color: "rgba(167,139,250,0.30)" }}>© {new Date().getFullYear()} CivilierERP · Rajwada Infotech (RAJWADA GROUP)</span>
        <span className="text-[0.6875rem]" style={{ color: "rgba(167,139,250,0.22)" }}>v{appVersion}</span>
      </div>
    </div>
  );
}
