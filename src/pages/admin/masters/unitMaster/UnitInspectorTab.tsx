import React from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Hammer,
  Layers,
  Lock,
  RefreshCw,
  Ruler,
  ShieldAlert,
} from "lucide-react";
import { GRID_KEY, GridToneMark } from "@/components/crm/CrmDataTable";
import { cn } from "@/lib/utils";
import { fetchUnitInspector, floorLabelOf, inr, type UnitRow } from "./config";

interface UnitInspectorTabProps {
  unit: UnitRow;
  onCloseDialog: () => void;
}

const PLAN_SOURCE_META: Record<
  "unit" | "block" | "project" | "global",
  { label: string; tone: "done" | "moving" | "waiting" }
> = {
  unit: { label: "Unit-level override", tone: "done" },
  block: { label: "Inherited from Block", tone: "moving" },
  project: { label: "Inherited from Project", tone: "moving" },
  global: { label: "Global active fallback", tone: "waiting" },
};

const fmtSqFt = (v: number | null | undefined) =>
  v != null && Number.isFinite(Number(v)) ? `${Number(v).toLocaleString("en-IN")} sq ft` : "—";

export const UnitInspectorTab: React.FC<UnitInspectorTabProps> = ({
  unit,
  onCloseDialog,
}) => {
  const navigate = useNavigate();

  const { data, isFetching, isError, error, refetch } = useQuery({
    queryKey: ["unit-inspector", unit.id],
    queryFn: () => fetchUnitInspector(unit.id),
    staleTime: 0,
  });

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
        <p>{(error as Error)?.message || "Couldn't load live unit telemetry."}</p>
        <button type="button" onClick={() => void refetch()} className={GRID_KEY}>
          <RefreshCw size={12} /> Retry
        </button>
      </div>
    );
  }

  const areaRows = [
    { label: "Carpet Area", pair: data.areasAndPricing.carpet, format: fmtSqFt },
    { label: "Built-Up Area", pair: data.areasAndPricing.builtUp, format: fmtSqFt },
    { label: "Super Built-Up (Saleable)", pair: data.areasAndPricing.sbu, format: fmtSqFt },
    { label: "Open Terrace Area", pair: data.areasAndPricing.openTerrace, format: fmtSqFt },
    {
      label: "Rate / sq ft",
      pair: data.areasAndPricing.ratePerSqFt,
      format: (v: number | null | undefined) => (v != null ? inr(Number(v)) : "—"),
    },
  ];

  const planMeta = PLAN_SOURCE_META[data.effectivePlans.source];

  return (
    <div className="space-y-4">
      {/* Telemetry header & navigation links */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs font-medium text-foreground">
          <Activity size={14} className="text-primary shrink-0" />
          <span>Live 360° Unit Telemetry</span>
          <span className="text-muted-foreground font-normal">
            · {floorLabelOf(data.unit.floorNo)} · {data.unit.unitType || "No layout"}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => void refetch()} className={cn(GRID_KEY, "h-7 px-2")}>
            <RefreshCw size={12} className={isFetching ? "animate-spin" : ""} /> Refresh
          </button>
          <button type="button" onClick={() => goTo("/crm/setup/block-master")} className={cn(GRID_KEY, "h-7 px-2.5")}>
            <Building2 size={12} /> Block RERA Specs <ExternalLink size={11} />
          </button>
          <button type="button" onClick={() => goTo("/crm/setup/auto-project-setup")} className={cn(GRID_KEY, "h-7 px-2.5")}>
            <Layers size={12} /> Auto Setup <ExternalLink size={11} />
          </button>
        </div>
      </div>

      {/* Area & Pricing Inheritance Matrix */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-b border-border bg-muted/30">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Ruler size={13} className="text-primary" />
            <span>Area &amp; Pricing Inheritance (Unit vs. Block Spec)</span>
          </div>
          {data.areasAndPricing.indicativeBaseValue != null && (
            <span className="text-xs font-semibold tabular-nums text-foreground">
              Base Price: {inr(data.areasAndPricing.indicativeBaseValue)}
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="sheet-grid w-full text-xs border-separate border-spacing-0">
            <thead className="bg-muted/60">
              <tr>
                <th className="h-8 px-3 text-left font-semibold text-muted-foreground border-b border-border">Metric</th>
                <th className="h-8 px-3 text-right font-semibold text-muted-foreground border-b border-border">Unit Value</th>
                <th className="h-8 px-3 text-right font-semibold text-muted-foreground border-b border-border">Block Spec</th>
                <th className="h-8 px-3 text-left font-semibold text-muted-foreground border-b border-border">Source</th>
              </tr>
            </thead>
            <tbody>
              {areaRows.map((row) => {
                const { own, spec } = row.pair;
                const matchesSpec = own != null && spec != null && Math.abs(own - spec) <= 0.01;
                const isCustom = own != null && (spec == null || !matchesSpec);
                const sourceText =
                  own == null && spec != null
                    ? "Inherited from Block Spec"
                    : matchesSpec
                      ? "Synced with Block Spec"
                      : isCustom
                        ? "Custom override"
                        : "Not set";
                const tone: "done" | "waiting" | "draft" =
                  own == null && spec == null
                    ? "draft"
                    : isCustom
                      ? "waiting"
                      : "done";
                return (
                  <tr key={row.label} className="hover:bg-primary/[0.02]">
                    <td className="px-3 py-2 border-b border-border/50 font-medium text-foreground">{row.label}</td>
                    <td className="px-3 py-2 border-b border-border/50 text-right tabular-nums text-foreground">
                      {row.format(own ?? spec)}
                    </td>
                    <td className="px-3 py-2 border-b border-border/50 text-right tabular-nums text-muted-foreground">
                      {row.format(spec)}
                    </td>
                    <td className="px-3 py-2 border-b border-border/50">
                      <GridToneMark text={sourceText} tone={tone} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Effective Payment Plan Cascade + Lock Diagnostics */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-lg border border-border bg-card p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <CreditCard size={13} className="text-primary" />
              <span>Effective Payment Plans</span>
            </div>
            <GridToneMark text={planMeta.label} tone={planMeta.tone} />
          </div>
          {data.effectivePlans.plans.length === 0 ? (
            <p className="text-xs text-muted-foreground">No active payment plans available in cascade.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {data.effectivePlans.plans.map((p) => (
                <span
                  key={p.Id}
                  className="inline-flex items-center h-6 px-2 rounded-md border border-border bg-muted/40 text-xs text-foreground"
                >
                  {p.PlanName}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-border bg-card p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <ShieldAlert size={13} className="text-primary" />
              <span>CRM Lock &amp; Delete Guard</span>
            </div>
            {data.locks.lockReason ? (
              <GridToneMark text="Locked" tone="stopped" />
            ) : (
              <GridToneMark text="Editable" tone="done" />
            )}
          </div>
          <div className="text-xs space-y-1.5">
            {data.locks.lockReason ? (
              <div className="flex items-start gap-1.5 text-amber-700 dark:text-amber-300">
                <Lock size={12} className="shrink-0 mt-0.5" />
                <span>Unit {data.locks.lockReason} — editing &amp; deleting are locked.</span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 size={12} /> No active booking, hold, or application blocking edits.
              </div>
            )}
            {data.locks.booking && (
              <div className="text-[0.75rem] text-muted-foreground">
                Booking: <strong className="text-foreground">{data.locks.booking.BookingNo}</strong> ({data.locks.booking.Status})
              </div>
            )}
            {data.locks.application && (
              <div className="text-[0.75rem] text-muted-foreground">
                Application: <strong className="text-foreground">{data.locks.application.ApplicationNo}</strong> ({data.locks.application.Status})
              </div>
            )}
            {data.locks.hold && (
              <div className="text-[0.75rem] text-muted-foreground">
                Hold #{data.locks.hold.Id} active until{" "}
                <strong className="text-foreground">{new Date(data.locks.hold.HoldUntil).toLocaleString("en-IN")}</strong>
              </div>
            )}
            {data.locks.hardBlockers && (
              <div className="flex items-start gap-1.5 text-destructive">
                <AlertTriangle size={12} className="shrink-0 mt-0.5" />
                <span>Delete blocked: unit {data.locks.hardBlockers}.</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Rooms & DPR Construction Readiness */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-b border-border bg-muted/30">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Hammer size={13} className="text-primary" />
            <span>Layout Rooms &amp; DPR Work Sync ({data.rooms.totalActive} active rooms)</span>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
            <span>DPR chains: <strong className="text-foreground">{data.dprChainCount}</strong></span>
            {data.rooms.withWork > 0 && (
              <GridToneMark text={`${data.rooms.withWork} room(s) have DPR work`} tone="waiting" />
            )}
          </div>
        </div>

        {data.rooms.items.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-muted-foreground">
            No Room Master rows mapped to this unit yet. Picking a Unit Type with a room composition generates them automatically on save.
          </div>
        ) : (
          <div className="p-3 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
            {data.rooms.items.map((r) => (
              <div
                key={r.id}
                className={cn(
                  "rounded-md border px-3 py-2 text-xs flex items-center justify-between gap-2",
                  r.isActive ? "border-border bg-muted/20" : "border-border/50 bg-muted/10 opacity-60",
                )}
              >
                <div className="min-w-0">
                  <div className="font-medium text-foreground truncate">{r.roomName}</div>
                  <div className="text-[0.6875rem] text-muted-foreground">
                    {r.isActive ? `Floor ${r.floor ?? "—"}` : "Deactivated room"}
                  </div>
                </div>
                {r.hasWork ? (
                  <GridToneMark text="Has Work" tone="waiting" />
                ) : (
                  <GridToneMark text={r.isActive ? "Ready" : "Off"} tone={r.isActive ? "done" : "draft"} />
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
