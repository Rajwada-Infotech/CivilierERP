import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Car,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Layers,
  Pencil,
  Plus,
  Sparkles,
} from "lucide-react";
import { GRID_BTN, GRID_BTN_BRAND, GRID_KEY, GridToneMark } from "@/components/crm/CrmDataTable";
import { cn, naturalCompare } from "@/lib/utils";
import { fmtINR, type ParkingRateRow } from "./config";
import type { ParkingSlotRow } from "../parkingSlotMaster/config";

interface ParkingMatrixBoardProps {
  rates: ParkingRateRow[];
  slots: ParkingSlotRow[];
  hasSearch?: boolean;
  canCreateRate: boolean;
  canEditRate: boolean;
  canCreateSlot: boolean;
  onInspectRate: (rate: ParkingRateRow, tab?: "details" | "inspector") => void;
  onConfigureRate: (preset: { companyId?: string; projectId: string; blockId?: string; parkingType: string }) => void;
  onInspectSlot: (slot: ParkingSlotRow, tab?: "details" | "inspector") => void;
  onGenerateSlots: (preset: { companyId?: string; projectId: string; blockId?: string; parkingType?: string }) => void;
  onOpenSlotsTab: (preset: { projectId: string; blockId?: string; parkingType?: string }) => void;
}

interface TypeGroup {
  parkingType: string;
  blockRate: ParkingRateRow | null;
  projectRate: ParkingRateRow | null;
  effectiveRate: ParkingRateRow | null;
  slots: ParkingSlotRow[];
}

interface BlockGroup {
  blockId: string;
  blockName: string;
  isUnassigned: boolean;
  typeGroups: TypeGroup[];
}

interface ProjectGroup {
  projectId: string;
  projectName: string;
  companyId: string;
  companyName: string;
  blockGroups: BlockGroup[];
  totalSlots: number;
  availableSlots: number;
  lockedSlots: number;
  rateCount: number;
  inventoryValue: number;
}

const SLOT_TILE_STYLE: Record<string, string> = {
  Available: "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:border-emerald-500",
  "On Hold": "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:border-amber-500",
  Booked: "border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-300 hover:border-rose-500",
  Allotted: "border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-300 hover:border-rose-500",
  Blocked: "border-border bg-muted/60 text-muted-foreground hover:border-foreground/40",
};

export function ParkingMatrixBoard({
  rates,
  slots,
  hasSearch = false,
  canCreateRate,
  canEditRate,
  canCreateSlot,
  onInspectRate,
  onConfigureRate,
  onInspectSlot,
  onGenerateSlots,
  onOpenSlotsTab,
}: ParkingMatrixBoardProps) {
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});

  const projectGroups = useMemo<ProjectGroup[]>(() => {
    const projectMap = new Map<
      string,
      {
        projectId: string;
        projectName: string;
        companyId: string;
        companyName: string;
        rates: ParkingRateRow[];
        slots: ParkingSlotRow[];
      }
    >();

    const ensureProject = (pid: string, pname: string, cid: string, cname: string) => {
      let entry = projectMap.get(pid);
      if (!entry) {
        entry = { projectId: pid, projectName: pname, companyId: cid, companyName: cname, rates: [], slots: [] };
        projectMap.set(pid, entry);
      }
      return entry;
    };

    for (const r of rates) {
      ensureProject(r.projectId, r.projectName, r.companyId, r.companyName).rates.push(r);
    }
    for (const s of slots) {
      ensureProject(s.projectId, s.projectName, s.companyId, s.companyName).slots.push(s);
    }

    const result: ProjectGroup[] = [];

    for (const proj of projectMap.values()) {
      const projectWideByType = new Map<string, ParkingRateRow>();
      for (const r of proj.rates) {
        if (!r.blockId) {
          const prev = projectWideByType.get(r.parkingType);
          if (!prev || (!prev.isActive && r.isActive)) {
            projectWideByType.set(r.parkingType, r);
          }
        }
      }

      const blockMap = new Map<string, { blockId: string; blockName: string; rates: ParkingRateRow[]; slots: ParkingSlotRow[] }>();
      const ensureBlock = (bid: string, bname: string) => {
        const key = bid || "";
        let b = blockMap.get(key);
        if (!b) {
          b = { blockId: key, blockName: key ? bname || `Block #${key}` : "Project-Wide / Unassigned Block", rates: [], slots: [] };
          blockMap.set(key, b);
        }
        return b;
      };

      for (const r of proj.rates) {
        ensureBlock(r.blockId, r.blockName).rates.push(r);
      }
      for (const s of proj.slots) {
        ensureBlock(s.blockId, s.blockName).slots.push(s);
      }

      const blockGroups: BlockGroup[] = [];
      for (const blk of blockMap.values()) {
        const types = new Set<string>();
        for (const r of blk.rates) types.add(r.parkingType);
        for (const s of blk.slots) types.add(s.parkingType);

        const typeGroups: TypeGroup[] = [...types]
          .sort((a, b) => naturalCompare(a, b))
          .map((parkingType) => {
            const blockRate = blk.blockId
              ? blk.rates.find((r) => r.parkingType === parkingType && r.isActive) ||
                blk.rates.find((r) => r.parkingType === parkingType) ||
                null
              : null;
            const projectRate = projectWideByType.get(parkingType) || null;
            const effectiveRate =
              (blockRate && blockRate.isActive ? blockRate : null) ||
              (projectRate && projectRate.isActive ? projectRate : null) ||
              blockRate ||
              projectRate;
            const groupSlots = blk.slots
              .filter((s) => s.parkingType === parkingType)
              .sort((a, b) => naturalCompare(a.slotNo, b.slotNo));

            return {
              parkingType,
              blockRate,
              projectRate,
              effectiveRate,
              slots: groupSlots,
            };
          })
          // When searching a specific slot number and no rates matched directly, hide empty rate cards
          .filter((tg) => !hasSearch || tg.slots.length > 0 || blk.rates.some((r) => r.parkingType === tg.parkingType));

        if (typeGroups.length > 0) {
          blockGroups.push({
            blockId: blk.blockId,
            blockName: blk.blockName,
            isUnassigned: !blk.blockId,
            typeGroups,
          });
        }
      }

      if (!blockGroups.length) continue;

      blockGroups.sort((a, b) => {
        if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? -1 : 1;
        return naturalCompare(a.blockName, b.blockName);
      });

      const inventoryValue = proj.slots.reduce((sum, s) => sum + (s.applicableTotal ?? 0), 0);

      result.push({
        projectId: proj.projectId,
        projectName: proj.projectName,
        companyId: proj.companyId,
        companyName: proj.companyName,
        blockGroups,
        totalSlots: proj.slots.length,
        availableSlots: proj.slots.filter((s) => s.status === "Available").length,
        lockedSlots: proj.slots.filter((s) => s.isLocked).length,
        rateCount: proj.rates.length,
        inventoryValue,
      });
    }

    return result.sort((a, b) => naturalCompare(a.projectName, b.projectName));
  }, [rates, slots, hasSearch]);

  const anyExpanded = projectGroups.some((p) => Boolean(expandedProjects[p.projectId]));
  const toggleAllProjects = () => {
    if (anyExpanded) {
      setExpandedProjects({});
    } else {
      const next: Record<string, boolean> = {};
      for (const p of projectGroups) next[p.projectId] = true;
      setExpandedProjects(next);
    }
  };

  if (!projectGroups.length) {
    return (
      <div className="rounded-xl border border-dashed p-10 text-center space-y-2">
        <Car className="h-8 w-8 mx-auto text-muted-foreground/60" />
        <p className="text-sm font-medium text-foreground">No parking rates or slots match your filters</p>
        <p className="text-xs text-muted-foreground">
          Add a Parking Rate (with optional slot generation) to see your unified Project &amp; Block board here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground px-1">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500/40 border border-emerald-500" />
            Available
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-500/40 border border-amber-500" />
            On Hold
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-rose-500/40 border border-rose-500" />
            Booked / Allotted
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-muted border border-border" />
            Blocked / Inactive
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span>Click any slot tile for 360° details &amp; lock status</span>
          <button type="button" onClick={toggleAllProjects} className={cn(GRID_KEY, "h-7 px-2.5 text-xs")}>
            {anyExpanded ? <ChevronsDownUp className="h-3.5 w-3.5" /> : <ChevronsUpDown className="h-3.5 w-3.5" />}
            {anyExpanded ? "Collapse All" : "Expand All"}
          </button>
        </div>
      </div>

      {projectGroups.map((proj) => {
        const isExpanded = Boolean(expandedProjects[proj.projectId]);
        return (
          <div key={proj.projectId} className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
            {/* Project Header */}
            <div className="px-4 py-3 bg-muted/30 border-b border-border flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setExpandedProjects((prev) => ({ ...prev, [proj.projectId]: !isExpanded }))}
                className="flex items-center gap-2.5 min-w-0 text-left group"
              >
                <span className="text-muted-foreground group-hover:text-foreground">
                  {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                </span>
                <span className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Building2 className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="font-semibold text-sm text-foreground truncate">{proj.projectName}</div>
                  <div className="text-xs text-muted-foreground truncate tabular-nums">
                    {proj.companyName} · {proj.rateCount} rate(s) · {proj.totalSlots} slot(s) ({proj.availableSlots} avail,{" "}
                    {proj.lockedSlots} booked/held)
                    {proj.inventoryValue > 0 ? ` · Est. Value ${fmtINR(proj.inventoryValue)}` : ""}
                  </div>
                </div>
              </button>
              <div className="flex items-center gap-2">
                {canCreateRate && (
                  <button
                    type="button"
                    onClick={() =>
                      onConfigureRate({ companyId: proj.companyId, projectId: proj.projectId, parkingType: "Open" })
                    }
                    className={GRID_BTN}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Rate &amp; Slots
                  </button>
                )}
                {canCreateSlot && (
                  <button
                    type="button"
                    onClick={() => onGenerateSlots({ companyId: proj.companyId, projectId: proj.projectId })}
                    className={GRID_BTN_BRAND}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Generate Slots
                  </button>
                )}
              </div>
            </div>

            {isExpanded && (
              <div className="divide-y divide-border">
                {proj.blockGroups.map((blk) => (
                  <div key={`${proj.projectId}-${blk.blockId || "proj"}`} className="p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        <Layers className="h-3.5 w-3.5" />
                        <span>{blk.blockName}</span>
                        {blk.isUnassigned && blk.typeGroups.some((t) => t.slots.length > 0) && (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium normal-case text-amber-700 dark:text-amber-400">
                            <AlertTriangle className="h-3 w-3" />
                            Assign blocks in Slots tab so per-block totals stay accurate
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                      {blk.typeGroups.map((tg) => {
                        const avail = tg.slots.filter((s) => s.status === "Available").length;
                        const booked = tg.slots.filter((s) => s.status === "Booked" || s.status === "Allotted").length;
                        const held = tg.slots.filter((s) => s.status === "On Hold").length;
                        const blocked = tg.slots.filter((s) => s.status === "Blocked").length;
                        const total = tg.slots.length;
                        const cardKey = `${proj.projectId}:${blk.blockId || "proj"}:${tg.parkingType}`;
                        const showAll = Boolean(expandedCards[cardKey]);
                        const visibleSlots = showAll ? tg.slots : tg.slots.slice(0, 32);
                        const inheritsProjectRate = Boolean(blk.blockId && !tg.blockRate && tg.projectRate);

                        return (
                          <div
                            key={tg.parkingType}
                            className="rounded-lg border border-border bg-background/60 p-3.5 space-y-3 flex flex-col justify-between"
                          >
                            {/* Top: Type + Pricing */}
                            <div className="flex items-start justify-between gap-2">
                              <div className="space-y-1 min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold text-sm text-foreground flex items-center gap-1.5">
                                    <Car className="h-4 w-4 text-primary" />
                                    {tg.parkingType}
                                  </span>
                                  {tg.effectiveRate ? (
                                    <GridToneMark
                                      tone={tg.effectiveRate.isActive ? (tg.blockRate ? "moving" : "done") : "stopped"}
                                      text={
                                        !tg.effectiveRate.isActive
                                          ? "Rate Inactive"
                                          : tg.blockRate
                                            ? "Block Override"
                                            : "Project Rate"
                                      }
                                    />
                                  ) : (
                                    <GridToneMark tone="waiting" text="Unrated" />
                                  )}
                                </div>

                                {tg.effectiveRate ? (
                                  <div className="text-xs text-muted-foreground tabular-nums">
                                    <span className="text-sm font-bold text-foreground">
                                      {fmtINR(tg.effectiveRate.totalWithGst)}
                                    </span>{" "}
                                    (Base {fmtINR(tg.effectiveRate.charge)} + {tg.effectiveRate.gstRate}% GST)
                                  </div>
                                ) : (
                                  <div className="text-xs text-amber-700 dark:text-amber-400">
                                    No active rate configured for {tg.parkingType}.
                                  </div>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                                {tg.effectiveRate && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onInspectRate(tg.effectiveRate!, canEditRate ? "details" : "inspector")
                                    }
                                    className={cn(GRID_KEY, "h-7 px-2")}
                                    title={
                                      inheritsProjectRate
                                        ? "Edit shared Project-Wide rate"
                                        : "Edit or inspect rate"
                                    }
                                  >
                                    <Pencil className="h-3 w-3" />
                                    {inheritsProjectRate ? "Project Rate" : "Edit Rate"}
                                  </button>
                                )}
                                {inheritsProjectRate && canCreateRate && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onConfigureRate({
                                        companyId: proj.companyId,
                                        projectId: proj.projectId,
                                        blockId: blk.blockId,
                                        parkingType: tg.parkingType,
                                      })
                                    }
                                    className={cn(GRID_KEY, "h-7 px-2 text-primary border-primary/40")}
                                    title="Create a block-specific price override"
                                  >
                                    <Plus className="h-3 w-3" />
                                    Block Override
                                  </button>
                                )}
                                {!tg.effectiveRate && canCreateRate && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onConfigureRate({
                                        companyId: proj.companyId,
                                        projectId: proj.projectId,
                                        blockId: blk.blockId || undefined,
                                        parkingType: tg.parkingType,
                                      })
                                    }
                                    className={cn(GRID_KEY, "h-7 px-2 text-primary border-primary/40")}
                                  >
                                    <Plus className="h-3 w-3" />
                                    Configure Rate
                                  </button>
                                )}
                                {canCreateSlot && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onGenerateSlots({
                                        companyId: proj.companyId,
                                        projectId: proj.projectId,
                                        blockId: blk.blockId || undefined,
                                        parkingType: tg.parkingType,
                                      })
                                    }
                                    className={cn(GRID_KEY, "h-7 px-2")}
                                    title="Generate numbered slots for this group"
                                  >
                                    <Sparkles className="h-3 w-3" />
                                    + Slots
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* Middle: Slot Counts + Bar */}
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between text-xs tabular-nums">
                                <span className="text-muted-foreground">
                                  <strong className="text-foreground">{total}</strong> slot{total === 1 ? "" : "s"}:{" "}
                                  <span className="text-emerald-600 dark:text-emerald-400">{avail} avail</span>
                                  {booked > 0 && <span className="text-rose-600 dark:text-rose-400"> · {booked} bkd</span>}
                                  {held > 0 && <span className="text-amber-600 dark:text-amber-400"> · {held} hold</span>}
                                  {blocked > 0 && <span> · {blocked} blk</span>}
                                </span>
                                {total > 0 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onOpenSlotsTab({
                                        projectId: proj.projectId,
                                        blockId: blk.blockId || undefined,
                                        parkingType: tg.parkingType,
                                      })
                                    }
                                    className="text-primary hover:underline font-medium"
                                  >
                                    Manage in table →
                                  </button>
                                )}
                              </div>

                              {total > 0 && (
                                <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden flex">
                                  {avail > 0 && (
                                    <div className="bg-emerald-500 h-full" style={{ width: `${(avail / total) * 100}%` }} />
                                  )}
                                  {held > 0 && (
                                    <div className="bg-amber-500 h-full" style={{ width: `${(held / total) * 100}%` }} />
                                  )}
                                  {booked > 0 && (
                                    <div className="bg-rose-500 h-full" style={{ width: `${(booked / total) * 100}%` }} />
                                  )}
                                  {blocked > 0 && (
                                    <div className="bg-slate-400 h-full" style={{ width: `${(blocked / total) * 100}%` }} />
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Bottom: Interactive Visual Slot Tiles */}
                            {total > 0 ? (
                              <div className="flex flex-wrap gap-1.5 pt-0.5">
                                {visibleSlots.map((s) => (
                                  <button
                                    key={s.id}
                                    type="button"
                                    onClick={() => onInspectSlot(s, "inspector")}
                                    title={`${s.slotNo} · ${s.status}${s.lockBookingNo ? ` (${s.lockBookingNo})` : ""}`}
                                    className={cn(
                                      "px-2 py-0.5 rounded border text-[11px] font-medium tabular-nums transition-colors",
                                      SLOT_TILE_STYLE[s.status] || SLOT_TILE_STYLE.Blocked,
                                    )}
                                  >
                                    {s.slotNo}
                                  </button>
                                ))}
                                {total > 32 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedCards((prev) => ({ ...prev, [cardKey]: !showAll }))
                                    }
                                    className="px-2 py-0.5 rounded border border-dashed text-[11px] text-primary hover:bg-primary/5"
                                  >
                                    {showAll ? "Show less" : `+${total - 32} more`}
                                  </button>
                                )}
                              </div>
                            ) : (
                              <div className="text-xs text-muted-foreground italic">
                                No numbered slots created for this scope yet.
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
