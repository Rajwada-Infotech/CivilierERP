import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Pencil, Percent, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
import {
  CrmGrid,
  CrmRowMenu,
  exportGrid,
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_INPUT,
  GridFormField,
  GridToneMark,
  useGridPrefs,
  type GridCol,
} from "@/components/crm/CrmDataTable";
import { type CrmSort } from "@/hooks/useCrmListState";
import { cn } from "@/lib/utils";

const API = "/api/crm/brokerage-rate-tiers";
const NUM = "tabular-nums";
const FALLBACK_RATE = 2;

export interface BrokerageTierRow {
  Id: number;
  MinDealValue: number;
  MaxDealValue: number | null;
  RatePercent: number;
  IsActive: boolean | number;
}

async function fetchAllTiers(): Promise<BrokerageTierRow[]> {
  const r = await fetchWithAuth(API);
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error || `Couldn't load commission tiers (${r.status}).`);
  return Array.isArray(data) ? data : [];
}

const rs = (n: number | null | undefined) => (n == null ? "—" : `₹${Number(n).toLocaleString("en-IN")}`);
const short = (n: number) =>
  n >= 1e7 ? `${+(n / 1e7).toFixed(2)} Cr` : n >= 1e5 ? `${+(n / 1e5).toFixed(2)} L` : n.toLocaleString("en-IN");

const SLAB_COLORS = [
  "bg-emerald-500/12 border-emerald-500/35 text-emerald-700 dark:text-emerald-300",
  "bg-blue-500/12 border-blue-500/35 text-blue-700 dark:text-blue-300",
  "bg-violet-500/12 border-violet-500/35 text-violet-700 dark:text-violet-300",
  "bg-cyan-500/12 border-cyan-500/35 text-cyan-700 dark:text-cyan-300",
];

export interface BrokerageTiersTabProps {
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  createSignal?: number;
  exportSignal?: number;
}

export const BrokerageTiersTab: React.FC<BrokerageTiersTabProps> = ({
  canCreate,
  canEdit,
  canDelete,
  createSignal = 0,
  exportSignal = 0,
}) => {
  const qc = useQueryClient();
  const ask = useSheetAsk();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [minVal, setMinVal] = useState("");
  const [maxVal, setMaxVal] = useState("");
  const [rate, setRate] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sort, setSort] = useState<CrmSort>({ key: "MinDealValue", dir: "asc" });
  const [selected, setSelected] = useState<Map<string | number, BrokerageTierRow>>(() => new Map());
  const [simDeal, setSimDeal] = useState("7500000");

  React.useEffect(() => {
    if (createSignal > 0 && canCreate) {
      resetForm();
      setDialogOpen(true);
    }
  }, [createSignal, canCreate]);

  const {
    data: tiers = [],
    isLoading,
    isFetching,
    refetch,
    isError,
    error,
  } = useQuery({
    queryKey: ["crm-brokerage-rate-tiers-master"],
    queryFn: fetchAllTiers,
    staleTime: 30_000,
  });

  const resetForm = () => {
    setEditingId(null);
    setMinVal("");
    setMaxVal("");
    setRate("");
    setIsActive(true);
  };

  const close = () => {
    setDialogOpen(false);
    resetForm();
  };

  const openEdit = (t: BrokerageTierRow) => {
    setEditingId(t.Id);
    setMinVal(String(t.MinDealValue));
    setMaxVal(t.MaxDealValue != null ? String(t.MaxDealValue) : "");
    setRate(String(t.RatePercent));
    setIsActive(t.IsActive !== false && t.IsActive !== 0);
    setDialogOpen(true);
  };

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (minVal === "" || rate === "") {
      toast.warning("Minimum deal value and commission rate are required");
      return;
    }
    setSaving(true);
    try {
      const isEdit = editingId != null;
      const res = await fetchWithAuth(isEdit ? `${API}/${editingId}` : API, {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          MinDealValue: minVal,
          MaxDealValue: maxVal === "" ? null : maxVal,
          RatePercent: rate,
          IsActive: isActive,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't save the tier");
      toast.success(isEdit ? "Commission tier updated" : "Commission tier created");
      close();
      qc.invalidateQueries({ queryKey: ["crm-brokerage-rate-tiers-master"] });
      qc.invalidateQueries({ queryKey: ["crm-brokerage-rate-tiers"] });
    } catch (err: unknown) {
      toast.error(translateError((err as Error).message));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (t: BrokerageTierRow) => {
    const label = `${rs(t.MinDealValue)} – ${t.MaxDealValue != null ? rs(t.MaxDealValue) : "and above"}`;
    if (
      !(await ask.confirm(`Delete the ${t.RatePercent}% tier (${label})? This cannot be undone.`, {
        okLabel: "Delete",
        danger: true,
      }))
    ) {
      return;
    }
    setDeletingId(t.Id);
    try {
      const res = await fetchWithAuth(`${API}/${t.Id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't delete the tier");
      toast.success("Commission tier deleted");
      qc.invalidateQueries({ queryKey: ["crm-brokerage-rate-tiers-master"] });
      qc.invalidateQueries({ queryKey: ["crm-brokerage-rate-tiers"] });
    } catch (err: unknown) {
      toast.error(translateError((err as Error).message));
    } finally {
      setDeletingId(null);
    }
  };

  const { activeSorted, gaps, overlapIds } = useMemo(() => {
    const active = tiers
      .filter((t) => Boolean(t.IsActive))
      .map((t) => ({
        raw: t,
        id: t.Id,
        min: Number(t.MinDealValue),
        max: t.MaxDealValue == null ? Infinity : Number(t.MaxDealValue),
      }))
      .sort((a, b) => a.min - b.min);
    const gapList: { from: number; to: number }[] = [];
    const overlaps = new Set<number>();
    let reach = 0;
    let reachId: number | null = null;
    for (const t of active) {
      if (t.min > reach) gapList.push({ from: reach, to: t.min });
      if (t.min < reach && reachId != null) {
        overlaps.add(t.id);
        overlaps.add(reachId);
      }
      if (t.max > reach) {
        reach = t.max;
        reachId = t.id;
      }
    }
    if (reach !== Infinity) gapList.push({ from: reach, to: Infinity });
    return { activeSorted: active, gaps: gapList, overlapIds: overlaps };
  }, [tiers]);

  const sortedTiers = useMemo(() => {
    const list = [...tiers];
    list.sort((a, b) => {
      const dir = sort.dir === "asc" ? 1 : -1;
      if (sort.key === "RatePercent") return (Number(a.RatePercent) - Number(b.RatePercent)) * dir;
      if (sort.key === "IsActive") return (Number(Boolean(a.IsActive)) - Number(Boolean(b.IsActive))) * dir;
      return (Number(a.MinDealValue) - Number(b.MinDealValue)) * dir;
    });
    return list;
  }, [tiers, sort]);

  const cols: GridCol<BrokerageTierRow>[] = useMemo(
    () => [
      {
        id: "MinDealValue",
        label: "Deal Value Range",
        sortKey: "MinDealValue",
        csv: (r) => `${rs(r.MinDealValue)} – ${r.MaxDealValue != null ? rs(r.MaxDealValue) : "and above"}`,
        cell: (r) => (
          <div className="py-0.5">
            <div className={cn("font-semibold text-foreground", NUM)}>
              {short(Number(r.MinDealValue))}{" "}
              {r.MaxDealValue != null ? `to under ${short(Number(r.MaxDealValue))}` : "and above"}
            </div>
            <div className={cn("text-[11px] text-muted-foreground", NUM)}>
              {rs(r.MinDealValue)} – {r.MaxDealValue != null ? rs(r.MaxDealValue) : "No upper cap"}
            </div>
          </div>
        ),
      },
      {
        id: "RatePercent",
        label: "Commission Rate",
        align: "right",
        sortKey: "RatePercent",
        csv: (r) => `${Number(r.RatePercent)}%`,
        cell: (r) => (
          <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary tabular-nums">
            {Number(r.RatePercent)}%
          </span>
        ),
      },
      {
        id: "IsActive",
        label: "Status",
        sortKey: "IsActive",
        csv: (r) => (overlapIds.has(r.Id) ? "Overlaps" : r.IsActive ? "Active" : "Inactive"),
        cell: (r) =>
          overlapIds.has(r.Id) ? (
            <GridToneMark tone="stopped" text="Overlaps another tier" />
          ) : (
            <GridToneMark tone={r.IsActive ? "done" : "draft"} text={r.IsActive ? "Active" : "Inactive"} />
          ),
      },
      {
        id: "actions",
        label: "",
        align: "right",
        locked: true,
        cell: (r) => (
          <CrmRowMenu
            items={[
              ...(canEdit
                ? [
                    {
                      label: "Edit Tier",
                      icon: Pencil,
                      onClick: () => openEdit(r),
                    },
                  ]
                : []),
              ...(canDelete
                ? [
                    {
                      label: deletingId === r.Id ? "Deleting…" : "Delete Tier",
                      icon: Trash2,
                      danger: true,
                      onClick: () => handleDelete(r),
                    },
                  ]
                : []),
            ]}
          />
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canEdit, canDelete, overlapIds, deletingId],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-brokerage-tiers", cols);

  React.useEffect(() => {
    if (exportSignal > 0 && sortedTiers.length > 0) {
      exportGrid(sortedTiers, cols, "commission-tiers");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportSignal]);

  const simResult = useMemo(() => {
    const val = Number(simDeal);
    if (!Number.isFinite(val) || val <= 0) return null;
    const matched = [...activeSorted]
      .reverse()
      .find((t) => val >= t.min && (t.max === Infinity || val < t.max));
    const ratePct = matched ? Number(matched.raw.RatePercent) : FALLBACK_RATE;
    return {
      ratePct,
      commission: (val * ratePct) / 100,
      isFallback: !matched,
    };
  }, [simDeal, activeSorted]);

  const activeCount = activeSorted.length;
  const pagedTiers = sortedTiers.slice((page - 1) * pageSize, page * pageSize);
  const canWrite = editingId != null ? canEdit : canCreate;

  return (
    <>
      {ask.node}
      <div className="space-y-4">
        {/* Visual Commission Slab Overview */}
        <div className="rounded-xl border border-border bg-gradient-to-br from-card via-card to-muted/30 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <Sparkles className="h-3.5 w-3.5" />
              </span>
              <div>
                <div className="text-xs font-semibold text-foreground">Automatic Deal-Value Commission Ladder</div>
                <div className="text-[11px] text-muted-foreground">
                  Applied automatically on new bookings when staff don&apos;t enter a custom rate. Uncovered ranges default to{" "}
                  <strong className="text-foreground">{FALLBACK_RATE}%</strong>.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => refetch()}
              disabled={isFetching}
              className={GRID_BTN}
              title="Refresh tiers"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
              Refresh
            </button>
          </div>

          {!isLoading && activeSorted.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
              {activeSorted.map((t, idx) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => canEdit && openEdit(t.raw)}
                  className={cn(
                    "text-left rounded-lg border px-3 py-2.5 transition-all hover:shadow-sm",
                    SLAB_COLORS[idx % SLAB_COLORS.length],
                    overlapIds.has(t.id) && "ring-1 ring-destructive border-destructive/60",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium opacity-85">
                      {short(t.min)} {t.max === Infinity ? "+" : `– ${short(t.max)}`}
                    </span>
                    <span className={cn("text-base font-bold", NUM)}>{Number(t.raw.RatePercent)}%</span>
                  </div>
                  <div className="mt-1 text-[10px] opacity-75 truncate">
                    {rs(t.min)} to {t.max === Infinity ? "No cap" : rs(t.max)}
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* Live Deal Commission Preview */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border/60">
            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted-foreground font-medium">Preview deal value (₹):</span>
              <input
                type="number"
                min="0"
                value={simDeal}
                onChange={(e) => setSimDeal(e.target.value)}
                className={cn(GRID_INPUT, "w-36 h-8 text-xs", NUM)}
                placeholder="e.g. 7500000"
              />
            </div>
            {simResult && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted-foreground">
                  {simResult.isFallback ? "Default fallback rate:" : "Matched tier rate:"}
                </span>
                <span className="rounded-full bg-primary/10 px-2 py-0.5 font-semibold text-primary tabular-nums">
                  {simResult.ratePct}%
                </span>
                <span className="text-muted-foreground">→ Commission:</span>
                <span className={cn("font-bold text-foreground", NUM)}>
                  {rs(Math.round(simResult.commission))}
                </span>
              </div>
            )}
          </div>
        </div>

        {!isLoading && !isError && (
          overlapIds.size > 0 || (activeCount > 0 && gaps.length > 0) ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                {overlapIds.size > 0 && `${overlapIds.size} overlapping tier(s) detected — edit ranges to avoid conflicts. `}
                {activeCount > 0 && gaps.length > 0 && (
                  <>
                    Uncovered deal values ({gaps.map((g) => `${short(g.from)} – ${g.to === Infinity ? "above" : short(g.to)}`).join(", ")}) fall back to{" "}
                    <strong>{FALLBACK_RATE}%</strong>.
                  </>
                )}
              </span>
            </div>
          ) : activeCount > 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>Full deal-value coverage active with zero overlaps.</span>
            </div>
          ) : null
        )}

        <CrmGrid
          rows={pagedTiers}
          cols={cols}
          prefs={prefs}
          onPrefs={setPrefs}
          rowKey={(r) => r.Id}
          onRowClick={canEdit ? (r) => openEdit(r) : undefined}
          loading={isLoading}
          fetching={isFetching}
          sort={sort}
          onSort={(k) =>
            setSort((prev) => ({ key: k, dir: prev.key === k && prev.dir === "asc" ? "desc" : "asc" }))
          }
          selected={selected}
          onSelect={setSelected}
          page={page}
          pageSize={pageSize}
          total={sortedTiers.length}
          onPage={setPage}
          onPageSize={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          empty={
            isError ? (
              <p className="text-sm text-destructive">{(error as Error)?.message}</p>
            ) : (
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">No commission tiers configured yet</p>
                <p className="text-xs text-muted-foreground">
                  Every deal currently defaults to {FALLBACK_RATE}%. Add a tier to customize commission by deal value.
                </p>
              </div>
            )
          }
        />
      </div>

      <Dialog open={dialogOpen} onOpenChange={(o) => { if (!o) close(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <Percent className="h-4 w-4" />
              </span>
              {editingId != null ? "Edit Commission Tier" : "New Commission Tier"}
            </DialogTitle>
            <DialogDescription>
              Set a deal value range and default commission percentage for new bookings.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <GridFormField
                label="From Deal Value (₹)"
                required
                hint={minVal !== "" && Number(minVal) > 0 ? short(Number(minVal)) : undefined}
              >
                <input
                  type="number"
                  min="0"
                  className={cn(GRID_INPUT, NUM)}
                  value={minVal}
                  onChange={(e) => setMinVal(e.target.value)}
                  placeholder="e.g. 0"
                  required
                />
              </GridFormField>
              <GridFormField
                label="Up to (₹)"
                hint={maxVal !== "" && Number(maxVal) > 0 ? short(Number(maxVal)) : "Blank = no cap"}
              >
                <input
                  type="number"
                  min="0"
                  className={cn(GRID_INPUT, NUM)}
                  value={maxVal}
                  onChange={(e) => setMaxVal(e.target.value)}
                  placeholder="No upper limit"
                />
              </GridFormField>
            </div>
            <GridFormField label="Commission Rate (%)" required>
              <input
                type="number"
                step="0.01"
                min="0.01"
                max="10"
                className={cn(GRID_INPUT, NUM)}
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                placeholder="e.g. 2"
                required
              />
            </GridFormField>
            <label className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/20 px-3 py-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="h-4 w-4 rounded border-input accent-primary"
              />
              <span>Active (automatically applied on new bookings)</span>
            </label>
            <DialogFooter>
              <button type="button" onClick={close} className={GRID_BTN}>
                Cancel
              </button>
              {canWrite && (
                <button type="submit" disabled={saving} className={GRID_BTN_BRAND}>
                  {saving ? "Saving…" : editingId != null ? "Save Changes" : "Create Tier"}
                </button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
};
