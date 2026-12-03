import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { GRID_CARD } from "@/components/crm/CrmDataTable";
import { fmtInt, fmtMoney, money, n0, share } from "@/components/sheet/Sheet";
import { cn } from "@/lib/utils";
import { fmtShort } from "../payments/config";

export const TONE_EMERALD_TEXT = "text-emerald-400 [[data-theme]_&]:text-emerald-700";
export const TONE_AMBER_TEXT = "text-amber-300 [[data-theme]_&]:text-amber-700";
export const TONE_ROSE_TEXT = "text-rose-400 [[data-theme]_&]:text-rose-700";
export const TONE_SKY_TEXT = "text-sky-400 [[data-theme]_&]:text-sky-700";

export const fmtPct = (pct: number): string => {
  const clamped = Math.min(100, Math.max(0, Number.isFinite(pct) ? pct : 0));
  const rounded = Math.round(clamped * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
};

export interface TrendRow {
  MonthLabel: string;
  Applications: number;
  Bookings: number;
  Collected: number;
}

export interface FunnelTotals {
  Applications: number;
  Bookings: number;
  Agreements: number;
  Possessions: number;
}

/* ── Collection Progress Strip (inside Unified Executive Summary Card) ───── */
export const CollectionProgressStrip: React.FC<{
  due: number;
  paid: number;
  withFinance: number;
  next30: number;
  overdueCount: number;
  loading: boolean;
}> = ({ due, paid, withFinance, next30, overdueCount, loading }) => {
  const paidPct = share(paid, due);
  const financePct = share(withFinance, due);
  const outstanding = Math.max(0, due - paid - withFinance);
  const next30Pct = due > 0 ? Math.min(Math.max(0, 100 - paidPct - financePct), share(next30, due)) : 0;

  if (loading && due === 0) {
    return (
      <div className="px-5 py-3 space-y-2 border-t border-border bg-muted/10">
        <div className="h-3 w-56 rounded bg-muted animate-pulse" />
        <div className="h-2 w-full rounded-full bg-muted animate-pulse" />
      </div>
    );
  }

  if (due <= 0) {
    return (
      <div className="px-5 py-3 border-t border-border bg-muted/10 text-xs text-muted-foreground">
        No milestone demands recorded for this scope yet.
      </div>
    );
  }

  return (
    <div className="px-5 py-3 border-t border-border bg-muted/10 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Verified ({fmtShort(paid)})
          </span>
          {withFinance > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-400" />
              With Finance ({fmtShort(withFinance)})
            </span>
          )}
          {next30 > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-sky-500" />
              Due in 30d ({fmtShort(next30)})
            </span>
          )}
          {overdueCount > 0 && (
            <span className={cn("inline-flex items-center gap-1.5 font-medium", TONE_ROSE_TEXT)}>
              <span className="h-2 w-2 rounded-full bg-rose-500" />
              {fmtInt(overdueCount)} overdue
            </span>
          )}
        </div>
        <span className="tabular-nums font-medium text-foreground">
          {fmtPct(paidPct)} collected
          {outstanding > 0 ? (
            <span className="text-muted-foreground font-normal"> · {money(outstanding)} outstanding</span>
          ) : (
            <span className={cn("font-normal ml-1.5", TONE_EMERALD_TEXT)}>· Settled</span>
          )}
        </span>
      </div>

      <div
        className="flex h-2 w-full rounded-full overflow-hidden bg-muted"
        role="img"
        aria-label={`Collection progress: ${fmtPct(paidPct)} verified collected out of ${money(due)} demanded`}
      >
        {paidPct > 0 && (
          <div
            className="h-full bg-emerald-500 transition-[width] duration-500"
            style={{ width: `${paidPct.toFixed(2)}%` }}
            title={`Verified collected: ${money(paid)} (${fmtPct(paidPct)})`}
          />
        )}
        {financePct > 0 && (
          <div
            className="h-full bg-amber-400 transition-[width] duration-500"
            style={{ width: `${financePct.toFixed(2)}%` }}
            title={`With Finance: ${money(withFinance)} (${fmtPct(financePct)})`}
          />
        )}
        {next30Pct > 0 && (
          <div
            className="h-full bg-sky-500/80 transition-[width] duration-500"
            style={{ width: `${next30Pct.toFixed(2)}%` }}
            title={`Upcoming within 30 days: ${money(next30)}`}
          />
        )}
      </div>
    </div>
  );
};

/* ── Deal Conversion Pipeline (Pure Open Architectural Rows) ─────────────── */
export const PipelineFunnelCard: React.FC<{
  funnel: FunnelTotals;
  loading: boolean;
}> = ({ funnel, loading }) => {
  const stages = useMemo(
    () => [
      {
        key: "applications",
        label: "Applications",
        sub: "Active & converted",
        value: n0(funnel.Applications),
        to: "/crm/applications",
        barCls: "bg-sky-500",
      },
      {
        key: "bookings",
        label: "Bookings",
        sub: "Confirmed & in approval",
        value: n0(funnel.Bookings),
        to: "/crm/bookings",
        barCls: "bg-indigo-500",
      },
      {
        key: "agreements",
        label: "Agreements",
        sub: "Executed or registered",
        value: n0(funnel.Agreements),
        to: "/crm/agreements",
        barCls: "bg-amber-500",
      },
      {
        key: "possessions",
        label: "Possessions",
        sub: "Handed over / scheduled",
        value: n0(funnel.Possessions),
        to: "/crm/possession",
        barCls: "bg-emerald-500",
      },
    ],
    [funnel],
  );

  const top = Math.max(1, ...stages.map((s) => s.value));
  const endToEnd =
    stages[0].value > 0 ? Math.round((stages[stages.length - 1].value / stages[0].value) * 100) : 0;

  return (
    <section className={cn(GRID_CARD, "rounded-xl overflow-hidden flex flex-col")} aria-label="Pipeline conversion">
      <div className="px-5 py-3.5 border-b border-border flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-tight text-foreground">Deal pipeline</h2>
        {!loading && stages[0].value > 0 && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {endToEnd}% application to possession
          </span>
        )}
      </div>

      <div className="p-5 flex-1 flex flex-col justify-between gap-4">
        {loading ? (
          <div className="space-y-4">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="space-y-2">
                <div className="h-3.5 w-36 rounded bg-muted animate-pulse" />
                <div className="h-2 w-full rounded-full bg-muted animate-pulse" />
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-4">
            {stages.map((stage, idx) => {
              const prev = idx > 0 ? stages[idx - 1].value : stage.value;
              const stepConv = idx > 0 && prev > 0 ? Math.round((stage.value / prev) * 100) : null;
              const widthPct = stage.value > 0 ? Math.max(4, Math.round((stage.value / top) * 100)) : 0;
              return (
                <Link
                  key={stage.key}
                  to={stage.to}
                  className="group block focus:outline-none"
                >
                  <div className="flex items-baseline justify-between gap-2 mb-1.5">
                    <div className="flex items-baseline gap-2 min-w-0">
                      <span className="text-xs font-medium text-foreground group-hover:text-primary transition-colors">
                        {stage.label}
                      </span>
                      <span className="hidden sm:inline text-[0.6875rem] text-muted-foreground truncate">
                        {stage.sub}
                      </span>
                    </div>
                    <div className="flex items-baseline gap-2.5 shrink-0 tabular-nums">
                      {stepConv !== null && (
                        <span className="text-[0.6875rem] text-muted-foreground">
                          {stepConv}% step
                        </span>
                      )}
                      <span className="text-sm font-semibold text-foreground">
                        {fmtInt(stage.value)}
                      </span>
                    </div>
                  </div>
                  <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                    {widthPct > 0 && (
                      <div
                        className={cn("h-full rounded-full transition-[width] duration-500 group-hover:opacity-85", stage.barCls)}
                        style={{ width: `${widthPct}%` }}
                      />
                    )}
                  </div>
                </Link>
              );
            })}
          </div>
        )}

        <div className="pt-3 border-t border-border/70 flex items-center justify-between text-xs text-muted-foreground">
          <span>Click any stage to open queue</span>
          <Link to="/crm/bookings" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
            All bookings <ArrowRight size={12} />
          </Link>
        </div>
      </div>
    </section>
  );
};

/* ── Smooth Cubic Bezier helper for pure charts ──────────────────────────── */
const smoothCurve = (pts: { x: number; y: number }[]) => {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const cx = ((p0.x + p1.x) / 2).toFixed(1);
    d += ` C ${cx} ${p0.y.toFixed(1)}, ${cx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
};

/* ── Monthly Collections & Deal Velocity Chart ───────────────────────────── */
export const MonthlyTrendCard: React.FC<{
  trend: TrendRow[];
  loading: boolean;
}> = ({ trend, loading }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const summary = useMemo(() => {
    const totalCollected = trend.reduce((s, r) => s + n0(r.Collected), 0);
    const totalBookings = trend.reduce((s, r) => s + n0(r.Bookings), 0);
    const totalApps = trend.reduce((s, r) => s + n0(r.Applications), 0);
    const peakCollected = Math.max(1, ...trend.map((r) => n0(r.Collected)));
    const peakVolume = Math.max(1, ...trend.map((r) => Math.max(n0(r.Bookings), n0(r.Applications))));
    return { totalCollected, totalBookings, totalApps, peakCollected, peakVolume };
  }, [trend]);

  const W = 640;
  const H = 225;
  const padL = 56;
  const padR = 24;
  const padT = 18;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const stepX = trend.length > 0 ? plotW / trend.length : plotW;
  const barW = Math.min(34, Math.max(14, stepX * 0.42));

  const bookingsPoints = trend.map((r, i) => ({
    x: padL + stepX * (i + 0.5),
    y: padT + plotH - (n0(r.Bookings) / summary.peakVolume) * plotH,
  }));

  const appsPoints = trend.map((r, i) => ({
    x: padL + stepX * (i + 0.5),
    y: padT + plotH - (n0(r.Applications) / summary.peakVolume) * plotH,
  }));

  const hovered = hoveredIdx != null ? trend[hoveredIdx] ?? null : null;

  return (
    <section className={cn(GRID_CARD, "rounded-xl overflow-hidden flex flex-col")} aria-label="Monthly collections and bookings">
      <div className="px-5 py-3.5 border-b border-border flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-tight text-foreground">
          {trend.length > 0 ? `${trend.length}-month collections & velocity` : "Monthly trend"}
        </h2>
        {!loading && trend.length > 0 && (
          <div className="flex flex-wrap items-center gap-3.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" />
              Collected
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-sky-500" />
              Bookings
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-400" />
              Applications
            </span>
          </div>
        )}
      </div>

      <div className="p-5 flex-1 flex flex-col justify-between gap-3 relative">
        {loading ? (
          <div className="h-[225px] rounded-lg bg-muted/40 animate-pulse" />
        ) : trend.length === 0 ? (
          <div className="h-[225px] flex items-center justify-center text-xs text-muted-foreground">
            No monthly receipts or intake activity in this window.
          </div>
        ) : (
          <>
            {/* Floating hover readout (keeps canvas spotless at rest) */}
            <div className="min-h-[20px] flex items-center justify-between text-xs tabular-nums">
              {hovered ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-foreground">
                  <span className="font-semibold">{hovered.MonthLabel}</span>
                  <span>
                    <span className="text-muted-foreground">Collected </span>
                    <strong className={TONE_EMERALD_TEXT}>{money(n0(hovered.Collected))}</strong>
                  </span>
                  <span>
                    <span className="text-muted-foreground">Bookings </span>
                    <strong className={TONE_SKY_TEXT}>{fmtInt(hovered.Bookings)}</strong>
                  </span>
                  <span>
                    <span className="text-muted-foreground">Applications </span>
                    <strong className={TONE_AMBER_TEXT}>{fmtInt(hovered.Applications)}</strong>
                  </span>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                  <span>
                    Window total: <strong className="text-foreground font-medium">{money(summary.totalCollected)}</strong> collected
                  </span>
                  <span>
                    <strong className="text-foreground font-medium">{fmtInt(summary.totalBookings)}</strong> bookings
                  </span>
                  <span>
                    <strong className="text-foreground font-medium">{fmtInt(summary.totalApps)}</strong> applications
                  </span>
                </div>
              )}
            </div>

            <div className="w-full overflow-x-auto thin-scroll">
              <svg
                viewBox={`0 0 ${W} ${H}`}
                className="w-full min-w-[460px] h-auto select-none"
                role="img"
                aria-label="Chart of monthly collections, bookings, and applications"
              >
                <defs>
                  <linearGradient id="crmPureBar" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#10b981" stopOpacity="0.88" />
                    <stop offset="100%" stopColor="#10b981" stopOpacity="0.30" />
                  </linearGradient>
                </defs>

                {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                  const y = padT + plotH * (1 - t);
                  const moneyVal = summary.peakCollected * t;
                  const moneyParts = fmtMoney(moneyVal);
                  return (
                    <g key={t}>
                      <line
                        x1={padL}
                        x2={W - padR}
                        y1={y}
                        y2={y}
                        stroke="hsl(var(--border))"
                        strokeDasharray={t === 0 ? undefined : "3 3"}
                        strokeWidth={1}
                      />
                      <text
                        x={padL - 8}
                        y={y + 3}
                        textAnchor="end"
                        fill="hsl(var(--muted-foreground))"
                        fontSize="10"
                      >
                        {t === 0 ? "0" : `₹${moneyParts.num}${moneyParts.unit ? ` ${moneyParts.unit}` : ""}`}
                      </text>
                    </g>
                  );
                })}

                {trend.map((r, i) => {
                  const cx = padL + stepX * (i + 0.5);
                  const collected = n0(r.Collected);
                  const bh = summary.peakCollected > 0 ? (collected / summary.peakCollected) * plotH : 0;
                  const by = padT + plotH - bh;
                  const active = hoveredIdx === i;
                  return (
                    <g
                      key={r.MonthLabel}
                      onMouseEnter={() => setHoveredIdx(i)}
                      onMouseLeave={() => setHoveredIdx(null)}
                      className="cursor-pointer"
                    >
                      <rect
                        x={padL + stepX * i}
                        y={padT}
                        width={stepX}
                        height={plotH}
                        rx={6}
                        fill={active ? "hsl(var(--primary) / 0.07)" : "transparent"}
                      />
                      {bh > 0 && (
                        <rect
                          x={cx - barW / 2}
                          y={by}
                          width={barW}
                          height={Math.max(2, bh)}
                          rx={4}
                          fill="url(#crmPureBar)"
                          opacity={hoveredIdx == null || active ? 1 : 0.45}
                        />
                      )}
                      <text
                        x={cx}
                        y={H - 9}
                        textAnchor="middle"
                        fill={active ? "hsl(var(--foreground))" : "hsl(var(--muted-foreground))"}
                        fontSize="10.5"
                        fontWeight={active ? 600 : 400}
                      >
                        {r.MonthLabel}
                      </text>
                    </g>
                  );
                })}

                {appsPoints.length > 1 && (
                  <path
                    d={smoothCurve(appsPoints)}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth={1.75}
                    strokeDasharray="4 3"
                    strokeLinecap="round"
                    className="pointer-events-none"
                  />
                )}

                {bookingsPoints.length > 1 && (
                  <path
                    d={smoothCurve(bookingsPoints)}
                    fill="none"
                    stroke="#0ea5e9"
                    strokeWidth={2.25}
                    strokeLinecap="round"
                    className="pointer-events-none"
                  />
                )}

                {appsPoints.map((p, i) => (
                  <circle
                    key={`app-${i}`}
                    cx={p.x}
                    cy={p.y}
                    r={hoveredIdx === i ? 4 : 2.5}
                    fill="#f59e0b"
                    stroke="hsl(var(--card))"
                    strokeWidth={1.5}
                    className="pointer-events-none"
                  />
                ))}
                {bookingsPoints.map((p, i) => (
                  <circle
                    key={`bkg-${i}`}
                    cx={p.x}
                    cy={p.y}
                    r={hoveredIdx === i ? 4.5 : 3}
                    fill="#0ea5e9"
                    stroke="hsl(var(--card))"
                    strokeWidth={1.5}
                    className="pointer-events-none"
                  />
                ))}
              </svg>
            </div>
          </>
        )}
      </div>
    </section>
  );
};
