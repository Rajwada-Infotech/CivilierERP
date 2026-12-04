import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Building2,
  Calculator,
  CheckCircle2,
  ExternalLink,
  Home,
  Layers,
  Lock,
  RefreshCw,
} from "lucide-react";
import { GRID_INPUT, GRID_KEY, GridToneMark } from "@/components/crm/CrmDataTable";
import { cn } from "@/lib/utils";
import { fetchPlanInspector, inr, simulateSchedule, type PlanRow } from "./config";

interface PlanCascadeTabProps {
  plan: PlanRow;
  onCloseDialog: () => void;
}

export const PlanCascadeTab: React.FC<PlanCascadeTabProps> = ({ plan, onCloseDialog }) => {
  const navigate = useNavigate();
  const [samplePrice, setSamplePrice] = useState("7500000");

  const { data, isFetching, isError, error, refetch } = useQuery({
    queryKey: ["crm-payment-plans-inspector", plan.id],
    queryFn: () => fetchPlanInspector(plan.id),
    staleTime: 0,
  });

  const milestones = useMemo(() => {
    if (data?.items?.length) {
      return data.items.map((it) => ({ name: it.MilestoneName, pct: Number(it.Percent) || 0 }));
    }
    return plan.milestones;
  }, [data, plan.milestones]);

  const numericPrice = useMemo(() => {
    const n = parseFloat(samplePrice);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }, [samplePrice]);

  const schedule = useMemo(
    () => simulateSchedule(numericPrice, plan.bookingAmount, milestones),
    [numericPrice, plan.bookingAmount, milestones],
  );

  const goTo = (path: string) => {
    onCloseDialog();
    navigate(path);
  };

  if (isFetching && !data) {
    return (
      <div className="space-y-3">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-16 rounded-lg bg-muted animate-pulse" />
          ))}
        </div>
        <div className="h-44 rounded-lg bg-muted animate-pulse" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-6 text-center text-xs text-destructive space-y-2">
        <p>{(error as Error)?.message || "Couldn't load cascade & usage telemetry."}</p>
        <button type="button" onClick={() => void refetch()} className={GRID_KEY}>
          <RefreshCw size={12} /> Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs font-medium text-foreground">
          <Activity size={14} className="text-primary shrink-0" />
          <span>360° Hierarchy Cascade &amp; Buyer Consumption</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => void refetch()} className={cn(GRID_KEY, "h-7 px-2")}>
            <RefreshCw size={12} className={isFetching ? "animate-spin" : ""} /> Refresh
          </button>
          <button type="button" onClick={() => goTo("/crm/setup/block-master")} className={cn(GRID_KEY, "h-7 px-2.5")}>
            <Building2 size={12} /> Blocks ({data.cascade.blocks.length}) <ExternalLink size={10} />
          </button>
          <button type="button" onClick={() => goTo("/crm/setup/unit-master")} className={cn(GRID_KEY, "h-7 px-2.5")}>
            <Home size={12} /> Units ({data.cascade.units.length}) <ExternalLink size={10} />
          </button>
        </div>
      </div>

      {/* KPI Footprint */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">Tagged Projects</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-foreground">
            {data.cascade.projects.length}
          </div>
          <div className="text-[0.6875rem] text-muted-foreground">
            {data.cascade.projects.length === 0 ? "Global fallback active" : "Project scope"}
          </div>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">Block Overrides</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-foreground">
            {data.cascade.blocks.length}
          </div>
          <div className="text-[0.6875rem] text-muted-foreground">Tagged via Block Master</div>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">Unit Overrides</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-foreground">
            {data.cascade.units.length}
          </div>
          <div className="text-[0.6875rem] text-muted-foreground">Tagged via Unit Master</div>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">Live Bookings</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-foreground">
            {data.usage.activeBookings}
          </div>
          <div className="text-[0.6875rem] text-muted-foreground">
            {data.usage.totalBookings} total · {data.usage.openApplications} open apps
          </div>
        </div>
      </div>

      {/* Delete Guard Status */}
      <div className="rounded-lg border border-border bg-card px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          {data.deleteBlocker ? (
            <>
              <Lock size={13} className="text-amber-500 shrink-0" />
              <span className="text-amber-800 dark:text-amber-200 font-medium">
                Delete protected: {data.deleteBlocker}
              </span>
            </>
          ) : (
            <>
              <CheckCircle2 size={13} className="text-emerald-600 shrink-0" />
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                Safe to delete — no projects, applications, or bookings depend on this plan.
              </span>
            </>
          )}
        </div>
        {data.usage.activeBookings > 0 && (
          <span className="inline-flex items-center gap-1 text-[0.6875rem] text-muted-foreground">
            <AlertTriangle size={11} className="text-amber-500" /> Editing template applies only to new bookings
          </span>
        )}
      </div>

      {/* Interactive Buyer Pricing Simulator */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-b border-border bg-muted/30">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Calculator size={13} className="text-primary" />
            <span>Buyer Schedule Simulator</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Sample Unit Price ₹</span>
            <input
              type="number"
              min={0}
              step={50000}
              value={samplePrice}
              onChange={(e) => setSamplePrice(e.target.value)}
              className={cn(GRID_INPUT, "h-7 w-36 text-right tabular-nums text-xs")}
            />
          </div>
        </div>
        <div className="max-h-56 overflow-y-auto thin-scroll">
          <table className="sheet-grid w-full text-xs border-separate border-spacing-0">
            <thead className="bg-muted sticky top-0 z-10">
              <tr>
                <th className="h-8 px-3 text-left font-semibold text-muted-foreground border-b border-border">#</th>
                <th className="h-8 px-3 text-left font-semibold text-muted-foreground border-b border-border">Milestone</th>
                <th className="h-8 px-3 text-right font-semibold text-muted-foreground border-b border-border">Share</th>
                <th className="h-8 px-3 text-right font-semibold text-muted-foreground border-b border-border">Due ₹</th>
                <th className="h-8 px-3 text-right font-semibold text-muted-foreground border-b border-border">Cumulative ₹</th>
              </tr>
            </thead>
            <tbody>
              {schedule.map((row) => (
                <tr key={row.index} className="hover:bg-primary/[0.02]">
                  <td className="px-3 py-1.5 border-b border-border/50 tabular-nums text-muted-foreground">{row.index}</td>
                  <td className="px-3 py-1.5 border-b border-border/50 font-medium text-foreground">{row.name}</td>
                  <td className="px-3 py-1.5 border-b border-border/50 text-right tabular-nums text-muted-foreground">
                    {row.index === 1 ? "Fixed" : `${row.pct}%`}
                  </td>
                  <td className="px-3 py-1.5 border-b border-border/50 text-right tabular-nums font-medium text-foreground">
                    {inr(row.amount)}
                  </td>
                  <td className="px-3 py-1.5 border-b border-border/50 text-right tabular-nums text-muted-foreground">
                    {inr(row.cumulative)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Block / Unit Overrides & Recent Active Bookings */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-lg border border-border bg-card p-3.5 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Layers size={13} className="text-primary" />
            <span>Tagged Blocks &amp; Units</span>
          </div>
          {data.cascade.blocks.length === 0 && data.cascade.units.length === 0 ? (
            <p className="text-xs text-muted-foreground">No explicit block or unit overrides yet.</p>
          ) : (
            <div className="space-y-2 max-h-40 overflow-y-auto thin-scroll text-xs">
              {data.cascade.blocks.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {data.cascade.blocks.map((b) => (
                    <span key={b.BlockId} className="inline-flex items-center h-6 px-2 rounded border border-border bg-muted/40">
                      <Building2 size={10} className="mr-1 text-muted-foreground" />
                      {b.ProjectName ? `${b.ProjectName} · ` : ""}{b.BlockName}
                    </span>
                  ))}
                </div>
              )}
              {data.cascade.units.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {data.cascade.units.slice(0, 12).map((u) => (
                    <span key={u.UnitId} className="inline-flex items-center h-6 px-2 rounded border border-border bg-muted/20">
                      <Home size={10} className="mr-1 text-muted-foreground" />
                      {u.BlockName ? `${u.BlockName} · ` : ""}{u.UnitName}
                    </span>
                  ))}
                  {data.cascade.units.length > 12 && (
                    <span className="text-muted-foreground self-center">+{data.cascade.units.length - 12} more units</span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-border bg-card p-3.5 space-y-2">
          <div className="text-xs font-semibold text-foreground">
            Recent Active Bookings ({data.usage.activeBookings})
          </div>
          {data.usage.recentBookings.length === 0 ? (
            <p className="text-xs text-muted-foreground">No active bookings currently assigned this plan.</p>
          ) : (
            <div className="space-y-1.5 max-h-40 overflow-y-auto thin-scroll">
              {data.usage.recentBookings.map((bk) => (
                <div key={bk.Id} className="flex items-center justify-between gap-2 text-xs py-1 border-b border-border/50 last:border-b-0">
                  <div className="min-w-0 truncate">
                    <span className="font-medium text-foreground">{bk.BookingNo}</span>
                    <span className="text-muted-foreground"> · {bk.UnitNo || "—"}</span>
                  </div>
                  <GridToneMark text={bk.Status} tone="moving" />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
