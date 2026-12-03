import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Info, Layers, Loader2, RotateCcw, Save, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { GRID_BTN, GRID_BTN_BRAND, GRID_INPUT, GRID_KEY, GridToneMark } from "@/components/crm/CrmDataTable";
import { cn } from "@/lib/utils";
import {
  computeIndicativeBaseValue,
  fetchBlockSpecs,
  inr,
  reraAreaWarnings,
  saveBlockSpecs,
  type BlockRow,
  type SpecRow,
} from "./config";

interface BlockSpecsEditorProps {
  block: BlockRow;
  blocks?: BlockRow[];
  onSwitchBlock?: (blockId: number) => void;
  canEdit: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

export const BlockSpecsEditor: React.FC<BlockSpecsEditorProps> = ({
  block,
  blocks = [],
  onSwitchBlock,
  canEdit,
  onDirtyChange,
}) => {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<SpecRow[]>([]);
  const [baselineRows, setBaselineRows] = useState<SpecRow[]>([]);
  const [dirty, setDirty] = useState(false);
  const [bulkRate, setBulkRate] = useState("");
  const [lastSkipped, setLastSkipped] = useState<Array<{ unitType: string; count: number }>>([]);

  const { data: serverData, isFetching, isError, error } = useQuery({
    queryKey: ["block-unit-type-specs", block.id],
    queryFn: () => fetchBlockSpecs(block.id),
    staleTime: 0,
  });

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    setLastSkipped([]);
    setBulkRate("");
    if (!serverData) {
      setRows([]);
      setBaselineRows([]);
      setDirty(false);
      return;
    }
    const specByType: Record<string, (typeof serverData.specs)[number]> = {};
    for (const s of serverData.specs) specByType[s.UnitType] = s;

    const hydrated: SpecRow[] = serverData.unitTypes.map((ut) => {
      const s = specByType[ut];
      return {
        unitType: ut,
        carpetArea: s?.CarpetAreaSqFt != null ? String(s.CarpetAreaSqFt) : "",
        builtUpArea: s?.BuiltUpAreaSqFt != null ? String(s.BuiltUpAreaSqFt) : "",
        superBuiltUpArea: s?.SuperBuiltUpAreaSqFt != null ? String(s.SuperBuiltUpAreaSqFt) : "",
        openTerrace: s?.OpenTerraceAreaSqFt != null ? String(s.OpenTerraceAreaSqFt) : "",
        baseRate: s?.BaseRatePerSqFt != null ? String(s.BaseRatePerSqFt) : "",
      };
    });
    setRows(hydrated);
    setBaselineRows(hydrated);
    setDirty(false);
  }, [serverData, block.id]);

  const saveMutation = useMutation({
    mutationFn: () => saveBlockSpecs(block.id, rows),
    onSuccess: (res) => {
      setDirty(false);
      setBaselineRows(rows);
      setLastSkipped(res.skippedUnits ?? []);
      if (res.skippedUnits?.length) {
        toast.warning(res.message);
      } else {
        toast.success("RERA unit type specs saved & synced to available units");
      }
      queryClient.invalidateQueries({ queryKey: ["block-unit-type-specs", block.id] });
      queryClient.invalidateQueries({ queryKey: ["block-inspector", block.id] });
      queryClient.invalidateQueries({ queryKey: ["block-master"] });
      queryClient.invalidateQueries({ queryKey: ["unit-master"] });
      queryClient.invalidateQueries({ queryKey: ["unit-master-blocks"] });
      queryClient.invalidateQueries({ queryKey: ["crm-auto-project-setup-status"] });
      queryClient.invalidateQueries({ queryKey: ["crm-unit-matrix"] });
    },
    onError: (e: Error) => toast.error(e.message || "Couldn't save the specs."),
  });

  const updateRow = (idx: number, field: keyof Omit<SpecRow, "unitType">, val: string) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, [field]: val } : r)));
    setDirty(true);
  };

  const applyBulkRate = () => {
    if (!bulkRate.trim() || !canEdit || rows.length === 0) return;
    setRows((prev) => prev.map((r) => ({ ...r, baseRate: bulkRate.trim() })));
    setDirty(true);
    toast.info(`Applied ₹${parseFloat(bulkRate).toLocaleString("en-IN")}/sq ft across ${rows.length} unit type(s)`);
  };

  const resetChanges = () => {
    setRows(baselineRows);
    setDirty(false);
  };

  const { configuredCount, warningsByType, totalWarnings, sampleRow, syncTotals } = useMemo(() => {
    let configured = 0;
    let warnTotal = 0;
    const map = new Map<string, string[]>();
    for (const r of rows) {
      const hasAny =
        r.carpetArea !== "" ||
        r.builtUpArea !== "" ||
        r.superBuiltUpArea !== "" ||
        r.openTerrace !== "" ||
        r.baseRate !== "";
      if (hasAny) configured++;
      const w = reraAreaWarnings(r);
      if (w.length) {
        map.set(r.unitType, w);
        warnTotal += w.length;
      }
    }
    const sample = rows.find((r) => computeIndicativeBaseValue(r) != null) ?? null;
    const summaryMap = serverData?.syncSummary ?? {};
    let total = 0;
    let syncable = 0;
    let locked = 0;
    for (const r of rows) {
      const entry = summaryMap[r.unitType];
      if (entry) {
        total += entry.total;
        syncable += entry.syncable;
        locked += entry.locked;
      }
    }
    return {
      configuredCount: configured,
      warningsByType: map,
      totalWarnings: warnTotal,
      sampleRow: sample,
      syncTotals: { total, syncable, locked },
    };
  }, [rows, serverData]);

  const siblingBlocks = useMemo(() => blocks.filter((b) => b.isActive), [blocks]);
  const siblingIdx = siblingBlocks.findIndex((b) => b.id === block.id);
  const prevBlock = siblingIdx > 0 ? siblingBlocks[siblingIdx - 1] : null;
  const nextBlock = siblingIdx >= 0 && siblingIdx < siblingBlocks.length - 1 ? siblingBlocks[siblingIdx + 1] : null;

  const numInput = (idx: number, field: keyof Omit<SpecRow, "unitType">, aria: string) => (
    <input
      type="number"
      min={0}
      step={0.01}
      placeholder="—"
      aria-label={`${rows[idx].unitType} ${aria}`}
      value={rows[idx][field]}
      readOnly={!canEdit}
      onChange={(e) => updateRow(idx, field, e.target.value)}
      className={cn(
        GRID_INPUT,
        "h-8 px-2 text-right tabular-nums read-only:bg-muted/40 read-only:cursor-default",
      )}
    />
  );

  return (
    <div className="space-y-4">
      {/* Top context & optional sibling switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Layers size={15} className="text-primary shrink-0" />
          <span className="text-xs font-medium text-foreground">
            RERA Area Breakdown &amp; Base Rate
          </span>
          {rows.length > 0 && (
            <GridToneMark
              text={`${configuredCount} / ${rows.length} configured`}
              tone={configuredCount === rows.length ? "done" : configuredCount > 0 ? "waiting" : "draft"}
            />
          )}
          {totalWarnings > 0 && (
            <GridToneMark text={`${totalWarnings} area warning${totalWarnings === 1 ? "" : "s"}`} tone="waiting" />
          )}
        </div>

        {onSwitchBlock && siblingBlocks.length > 1 && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!prevBlock || dirty}
              title={dirty ? "Save or reset unsaved changes before switching blocks" : prevBlock ? `Switch to ${prevBlock.blockName}` : undefined}
              onClick={() => prevBlock && onSwitchBlock(prevBlock.id)}
              className={cn(GRID_KEY, "h-7 w-7 p-0")}
              aria-label="Previous block"
            >
              <ChevronLeft size={13} />
            </button>
            <select
              aria-label="Jump to another block's specs"
              value={String(block.id)}
              disabled={dirty}
              title={dirty ? "Save or reset unsaved changes before switching blocks" : "Jump to another active block"}
              onChange={(e) => {
                const nextId = parseInt(e.target.value, 10);
                if (Number.isFinite(nextId)) onSwitchBlock(nextId);
              }}
              className={cn(GRID_INPUT, "h-7 w-auto max-w-[220px] py-0 text-xs disabled:opacity-50")}
            >
              {siblingBlocks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.projectName} · {b.blockName}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!nextBlock || dirty}
              title={dirty ? "Save or reset unsaved changes before switching blocks" : nextBlock ? `Switch to ${nextBlock.blockName}` : undefined}
              onClick={() => nextBlock && onSwitchBlock(nextBlock.id)}
              className={cn(GRID_KEY, "h-7 w-7 p-0")}
              aria-label="Next block"
            >
              <ChevronRight size={13} />
            </button>
          </div>
        )}
      </div>

      {/* Info guidance & pre-save sync impact banner */}
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-primary/25 bg-primary/[0.04] px-3.5 py-2.5 text-xs text-muted-foreground">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <Info size={14} className="text-primary shrink-0 mt-0.5" />
          <p>
            Unit types are derived from <strong className="text-foreground">Auto Project Setup</strong> and active inventory in{" "}
            <strong className="text-foreground">{block.blockName}</strong>. Saving updates available units automatically while leaving booked, held, or applied units untouched.
          </p>
        </div>
        {rows.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <GridToneMark
              text={`${syncTotals.syncable.toLocaleString("en-IN")} available will sync`}
              tone={syncTotals.syncable > 0 ? "done" : "draft"}
            />
            {syncTotals.locked > 0 && (
              <GridToneMark
                text={`${syncTotals.locked.toLocaleString("en-IN")} locked stay unchanged`}
                tone="waiting"
              />
            )}
          </div>
        )}
      </div>

      {/* Skipped locked units post-save notice */}
      {lastSkipped.length > 0 && (
        <div role="status" className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <div>
            <span className="font-semibold">Booked/held units preserved: </span>
            {lastSkipped.map((s) => `${s.count} ${s.unitType}`).join(", ")} kept their original sold/locked areas &amp; rates.
          </div>
        </div>
      )}

      {isFetching ? (
        <div className="space-y-2 rounded-lg border border-border p-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-9 rounded bg-muted animate-pulse" />
          ))}
        </div>
      ) : isError ? (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-6 text-center text-xs text-destructive">
          {(error as Error)?.message || "Couldn't load the RERA specs for this block."}
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center space-y-1.5">
          <p className="text-sm font-medium text-foreground">No unit types found for {block.blockName}</p>
          <p className="text-xs text-muted-foreground max-w-md mx-auto">
            Configure unit types for this block in <strong className="text-foreground">Auto Project Setup</strong> or create units in <strong className="text-foreground">Unit Master</strong> first — they will appear here automatically.
          </p>
        </div>
      ) : (
        <>
          {/* Quick batch tool */}
          {canEdit && rows.length > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
              <span className="text-xs text-muted-foreground">
                Quick fill across all {rows.length} types:
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  step={1}
                  placeholder="Base rate ₹/sq ft"
                  value={bulkRate}
                  onChange={(e) => setBulkRate(e.target.value)}
                  className={cn(GRID_INPUT, "h-7 w-36 text-right tabular-nums")}
                />
                <button
                  type="button"
                  disabled={!bulkRate.trim()}
                  onClick={applyBulkRate}
                  className={cn(GRID_KEY, "h-7 px-2.5")}
                >
                  <Sparkles size={12} /> Apply rate to all
                </button>
              </div>
            </div>
          )}

          {/* Specs matrix */}
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="sheet-grid w-full text-[0.8125rem] border-separate border-spacing-0 min-w-[740px]">
              <thead className="bg-muted">
                <tr>
                  <th className="h-9 px-3 text-left text-xs font-semibold text-muted-foreground border-b border-border">
                    Unit Type
                  </th>
                  <th className="h-9 px-2.5 text-right text-xs font-semibold text-muted-foreground border-b border-border">
                    Carpet (sq ft)
                  </th>
                  <th className="h-9 px-2.5 text-right text-xs font-semibold text-muted-foreground border-b border-border">
                    Built-Up (sq ft)
                  </th>
                  <th className="h-9 px-2.5 text-right text-xs font-semibold text-muted-foreground border-b border-border">
                    Super Built-Up
                  </th>
                  <th className="h-9 px-2.5 text-right text-xs font-semibold text-muted-foreground border-b border-border">
                    Terrace (sq ft)
                  </th>
                  <th className="h-9 px-2.5 text-right text-xs font-semibold text-muted-foreground border-b border-border">
                    Base Rate (₹/sq ft)
                  </th>
                  <th className="h-9 px-3 text-right text-xs font-semibold text-muted-foreground border-b border-border">
                    Est. Base Value
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, idx) => {
                  const est = computeIndicativeBaseValue(row);
                  const warns = warningsByType.get(row.unitType) ?? [];
                  const syncInfo = serverData?.syncSummary?.[row.unitType];
                  return (
                    <tr key={row.unitType} className={cn("hover:bg-primary/[0.03]", warns.length > 0 && "bg-amber-500/[0.04]")}>
                      <td className="px-3 py-2 border-b border-border/60 font-medium text-foreground">
                        <div className="flex items-center gap-1.5">
                          <span>{row.unitType}</span>
                          {warns.length > 0 && (
                            <span title={warns.join("; ")} className="text-amber-500 shrink-0">
                              <AlertTriangle size={13} />
                            </span>
                          )}
                        </div>
                        {syncInfo ? (
                          <div className="text-[0.6875rem] font-normal text-muted-foreground mt-0.5 tabular-nums">
                            <span className={syncInfo.syncable > 0 ? "text-emerald-600 dark:text-emerald-400" : ""}>
                              {syncInfo.syncable} sync
                            </span>
                            {syncInfo.locked > 0 ? ` · ${syncInfo.locked} locked` : ""}
                            {syncInfo.total === 0 ? " · template only" : ""}
                          </div>
                        ) : null}
                        {warns.length > 0 && (
                          <div className="text-[0.6875rem] text-amber-600 dark:text-amber-400 font-normal mt-0.5">
                            {warns[0]}
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-2 border-b border-border/60 w-28">{numInput(idx, "carpetArea", "carpet area")}</td>
                      <td className="px-2 py-2 border-b border-border/60 w-28">{numInput(idx, "builtUpArea", "built-up area")}</td>
                      <td className="px-2 py-2 border-b border-border/60 w-28">{numInput(idx, "superBuiltUpArea", "super built-up area")}</td>
                      <td className="px-2 py-2 border-b border-border/60 w-28">{numInput(idx, "openTerrace", "terrace area")}</td>
                      <td className="px-2 py-2 border-b border-border/60 w-32">{numInput(idx, "baseRate", "base rate")}</td>
                      <td className="px-3 py-2 border-b border-border/60 text-right tabular-nums font-medium text-foreground whitespace-nowrap">
                        {est != null ? inr(est) : <span className="text-muted-foreground">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Action footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="text-xs text-muted-foreground">
              {sampleRow ? (
                <>
                  Sample ({sampleRow.unitType}):{" "}
                  <span className="tabular-nums font-medium text-foreground">
                    {sampleRow.superBuiltUpArea} sq ft × {inr(parseFloat(sampleRow.baseRate))}/sq ft ={" "}
                    {inr(computeIndicativeBaseValue(sampleRow)!)}
                  </span>
                </>
              ) : (
                "Enter Super Built-Up area & Base Rate to preview indicative unit pricing."
              )}
            </div>
            {canEdit && (
              <div className="flex items-center gap-2 ml-auto">
                {dirty && (
                  <>
                    <GridToneMark text="Unsaved changes" tone="waiting" />
                    <button type="button" onClick={resetChanges} className={GRID_BTN} disabled={saveMutation.isPending}>
                      <RotateCcw size={13} /> Reset
                    </button>
                  </>
                )}
                {!dirty && configuredCount === rows.length && rows.length > 0 && (
                  <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 mr-1">
                    <CheckCircle2 size={13} /> Up to date
                  </span>
                )}
                <button
                  type="button"
                  disabled={!dirty || saveMutation.isPending}
                  onClick={() => saveMutation.mutate()}
                  className={GRID_BTN_BRAND}
                >
                  {saveMutation.isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                  {saveMutation.isPending ? "Saving…" : "Save specs & sync"}
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
