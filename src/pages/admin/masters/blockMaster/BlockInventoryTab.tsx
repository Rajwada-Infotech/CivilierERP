import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Building2,
  Car,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Layers,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
} from "lucide-react";
import { GRID_INPUT, GRID_KEY, GridToneMark } from "@/components/crm/CrmDataTable";
import { cn } from "@/lib/utils";
import { fetchBlockInspector, inr, type BlockInspectorUnitItem, type BlockRow } from "./config";

interface BlockInventoryTabProps {
  block: BlockRow;
  onCloseDialog: () => void;
  onOpenSpecsTab: () => void;
}

const STATUS_TONE: Record<BlockInspectorUnitItem["status"], "done" | "moving" | "waiting" | "draft"> = {
  Available: "done",
  Booked: "moving",
  "On Hold": "waiting",
  Applied: "waiting",
  Inactive: "draft",
};

const SOURCE_LABEL: Record<"block" | "project" | "global", string> = {
  block: "Block-level override",
  project: "Inherited from Project",
  global: "Global active fallback",
};

export const BlockInventoryTab: React.FC<BlockInventoryTabProps> = ({
  block,
  onCloseDialog,
  onOpenSpecsTab,
}) => {
  const navigate = useNavigate();
  const [unitSearch, setUnitSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const { data, isFetching, isError, error, refetch } = useQuery({
    queryKey: ["block-inspector", block.id],
    queryFn: () => fetchBlockInspector(block.id),
    staleTime: 0,
  });

  const filteredUnits = useMemo(() => {
    const items = data?.units.items ?? [];
    const q = unitSearch.trim().toLowerCase();
    return items.filter((u) => {
      if (statusFilter !== "all" && u.status !== statusFilter) return false;
      if (!q) return true;
      return (
        u.unitName.toLowerCase().includes(q) ||
        (u.unitType ?? "").toLowerCase().includes(q) ||
        (u.bookingNo ?? "").toLowerCase().includes(q) ||
        (u.applicationNo ?? "").toLowerCase().includes(q)
      );
    });
  }, [data, unitSearch, statusFilter]);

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
        <div className="h-36 rounded-lg bg-muted animate-pulse" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-6 text-center text-xs text-destructive space-y-2">
        <p>{(error as Error)?.message || "Couldn't load live block inspector telemetry."}</p>
        <button type="button" onClick={() => void refetch()} className={GRID_KEY}>
          <RefreshCw size={12} /> Retry
        </button>
      </div>
    );
  }

  const { summary } = data.units;
  const totalForBar = Math.max(1, summary.totalActive);

  return (
    <div className="space-y-4">
      {/* Header status & cross-module links */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs font-medium text-foreground">
          <Activity size={14} className="text-primary shrink-0" />
          <span>Live 360° Block Telemetry</span>
          <span className="text-muted-foreground font-normal">
            · {data.floors.length} floor{data.floors.length === 1 ? "" : "s"} mapped
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void refetch()}
            className={cn(GRID_KEY, "h-7 px-2")}
            title="Refresh live inventory & lock state"
          >
            <RefreshCw size={12} className={isFetching ? "animate-spin" : ""} /> Refresh
          </button>
          <button type="button" onClick={() => goTo("/crm/setup/auto-project-setup")} className={cn(GRID_KEY, "h-7 px-2.5")}>
            <Layers size={12} /> Auto Setup <ExternalLink size={11} />
          </button>
          <button type="button" onClick={() => goTo("/crm/setup/unit-master")} className={cn(GRID_KEY, "h-7 px-2.5")}>
            <Building2 size={12} /> Unit Master <ExternalLink size={11} />
          </button>
          <button type="button" onClick={() => goTo("/crm/setup/parking-master?tab=slots")} className={cn(GRID_KEY, "h-7 px-2.5")}>
            <Car size={12} /> Parking Slots <ExternalLink size={11} />
          </button>
        </div>
      </div>

      {/* Live Inventory Distribution KPI Row */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">Available</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
            {summary.available.toLocaleString("en-IN")}
          </div>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">Booked</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-sky-600 dark:text-sky-400">
            {summary.booked.toLocaleString("en-IN")}
          </div>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">On Hold / Applied</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-amber-600 dark:text-amber-400">
            {(summary.held + summary.applied).toLocaleString("en-IN")}
          </div>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">Parking Slots</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-foreground">
            {data.parking.total.toLocaleString("en-IN")}
          </div>
          <div className="text-[0.6875rem] text-muted-foreground tabular-nums">
            {data.parking.allotted} allotted · {data.parking.available} free
          </div>
        </div>
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">Floors Active</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-foreground">
            {data.floors.length.toLocaleString("en-IN")}
          </div>
          <div className="text-[0.6875rem] text-muted-foreground truncate">
            {data.floors.length > 0 ? `F${data.floors[0]} – F${data.floors[data.floors.length - 1]}` : "No floor units"}
          </div>
        </div>
      </div>

      {/* Distribution progress bar */}
      {summary.totalActive > 0 && (
        <div className="space-y-1">
          <div className="h-2 w-full rounded-full bg-muted overflow-hidden flex">
            {summary.available > 0 && (
              <div
                style={{ width: `${(summary.available / totalForBar) * 100}%` }}
                className="bg-emerald-500 h-full"
                title={`Available: ${summary.available}`}
              />
            )}
            {summary.booked > 0 && (
              <div
                style={{ width: `${(summary.booked / totalForBar) * 100}%` }}
                className="bg-sky-500 h-full"
                title={`Booked: ${summary.booked}`}
              />
            )}
            {summary.held + summary.applied > 0 && (
              <div
                style={{ width: `${((summary.held + summary.applied) / totalForBar) * 100}%` }}
                className="bg-amber-500 h-full"
                title={`On Hold / Applied: ${summary.held + summary.applied}`}
              />
            )}
          </div>
        </div>
      )}

      {/* Effective Payment Plan Cascade & Dependency Lock Health */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-lg border border-border bg-card p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <CreditCard size={13} className="text-primary" />
              <span>Effective Payment Plan Cascade</span>
            </div>
            <GridToneMark
              text={SOURCE_LABEL[data.effectivePlans.source]}
              tone={data.effectivePlans.source === "block" ? "done" : data.effectivePlans.source === "project" ? "moving" : "waiting"}
            />
          </div>
          {data.effectivePlans.plans.length === 0 ? (
            <p className="text-xs text-muted-foreground">No active payment plans found anywhere in the cascade.</p>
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
              <span>Sync &amp; Delete Guard Health</span>
            </div>
            {data.dependencies.lockReason ? (
              <GridToneMark text="Protected" tone="waiting" />
            ) : (
              <GridToneMark text="Unlocked" tone="done" />
            )}
          </div>
          <div className="text-xs text-muted-foreground space-y-1">
            {data.dependencies.lockReason ? (
              <div className="flex items-start gap-1.5 text-amber-700 dark:text-amber-300">
                <Lock size={12} className="shrink-0 mt-0.5" />
                <span>{data.dependencies.lockReason} — Project reassignment &amp; delete blocked.</span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 size={12} /> No bookings, holds, units, or parking slots blocking delete.
              </div>
            )}
            {/* The server sends one sentence, or null (crmHierarchyLocks.js getBlockHardDeleteBlockers). */}
            {data.dependencies.hardBlockers && (
              <div className="flex items-start gap-1.5 text-destructive">
                <AlertTriangle size={12} className="shrink-0 mt-0.5" />
                <span>
                  Delete blocked: block {data.dependencies.hardBlockers}.
                </span>
              </div>
            )}
            <div className="flex flex-wrap gap-3 pt-1 text-[0.6875rem] tabular-nums">
              <span>Floor setup rows: <strong className="text-foreground">{data.dependencies.floorSetupCount}</strong></span>
              <span>Unit templates: <strong className="text-foreground">{data.dependencies.unitTemplateCount}</strong></span>
              <span>Parking templates: <strong className="text-foreground">{data.dependencies.parkingTemplateCount}</strong></span>
              {data.dependencies.activeRoomCount > 0 && (
                <span>Rooms: <strong className="text-foreground">{data.dependencies.activeRoomCount}</strong></span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Live Unit Roster Table */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-b border-border bg-muted/30">
          <div className="text-xs font-semibold text-foreground">
            Live Unit Roster ({data.units.items.length}{data.units.items.length >= 250 ? "+" : ""})
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter units by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className={cn(GRID_INPUT, "h-7 w-auto py-0 text-xs")}
            >
              <option value="all">All statuses</option>
              <option value="Available">Available ({summary.available})</option>
              <option value="Booked">Booked ({summary.booked})</option>
              <option value="On Hold">On Hold ({summary.held})</option>
              <option value="Applied">Applied ({summary.applied})</option>
              {summary.inactive > 0 && <option value="Inactive">Inactive ({summary.inactive})</option>}
            </select>
            <div className="relative">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={unitSearch}
                onChange={(e) => setUnitSearch(e.target.value)}
                placeholder="Search unit, type, booking…"
                className={cn(GRID_INPUT, "h-7 pl-7 w-48 text-xs")}
              />
            </div>
          </div>
        </div>

        {filteredUnits.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-muted-foreground space-y-2">
            <p>
              {data.units.items.length === 0
                ? "No units generated under this block yet."
                : "No units match the current filter."}
            </p>
            {data.units.items.length === 0 && (
              <div className="flex justify-center gap-2">
                <button type="button" onClick={onOpenSpecsTab} className={GRID_KEY}>
                  <Layers size={12} /> Configure RERA Specs
                </button>
                <button type="button" onClick={() => goTo("/crm/setup/auto-project-setup")} className={GRID_KEY}>
                  <ExternalLink size={12} /> Open Auto Setup
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="max-h-64 overflow-y-auto thin-scroll">
            <table className="sheet-grid w-full text-xs border-separate border-spacing-0">
              <thead className="bg-muted sticky top-0 z-10">
                <tr>
                  <th className="h-8 px-3 text-left font-semibold text-muted-foreground border-b border-border">Floor</th>
                  <th className="h-8 px-3 text-left font-semibold text-muted-foreground border-b border-border">Unit</th>
                  <th className="h-8 px-3 text-left font-semibold text-muted-foreground border-b border-border">Type</th>
                  <th className="h-8 px-3 text-right font-semibold text-muted-foreground border-b border-border">SBU (sq ft)</th>
                  <th className="h-8 px-3 text-right font-semibold text-muted-foreground border-b border-border">Rate / sq ft</th>
                  <th className="h-8 px-3 text-left font-semibold text-muted-foreground border-b border-border">Status</th>
                  <th className="h-8 px-3 text-left font-semibold text-muted-foreground border-b border-border">Ref</th>
                </tr>
              </thead>
              <tbody>
                {filteredUnits.map((u) => (
                  <tr key={u.id} className="hover:bg-primary/[0.03]">
                    <td className="px-3 py-1.5 border-b border-border/50 tabular-nums text-muted-foreground">
                      {u.floorNo != null ? `F${u.floorNo}` : "—"}
                    </td>
                    <td className="px-3 py-1.5 border-b border-border/50 font-medium text-foreground">{u.unitName}</td>
                    <td className="px-3 py-1.5 border-b border-border/50 text-muted-foreground">{u.unitType || u.unitKind || "—"}</td>
                    <td className="px-3 py-1.5 border-b border-border/50 text-right tabular-nums">
                      {u.sbuArea != null ? u.sbuArea.toLocaleString("en-IN") : "—"}
                    </td>
                    <td className="px-3 py-1.5 border-b border-border/50 text-right tabular-nums">
                      {u.ratePerSqFt != null ? inr(u.ratePerSqFt) : "—"}
                    </td>
                    <td className="px-3 py-1.5 border-b border-border/50">
                      <GridToneMark text={u.status} tone={STATUS_TONE[u.status]} />
                    </td>
                    <td className="px-3 py-1.5 border-b border-border/50 text-muted-foreground tabular-nums">
                      {u.bookingNo || u.applicationNo || (u.holdId != null ? `Hold #${u.holdId}` : "—")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
