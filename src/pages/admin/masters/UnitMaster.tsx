import React, { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Activity,
  Building2,
  CheckCircle2,
  Download,
  ExternalLink,
  Home,
  IndianRupee,
  Layers,
  LayoutGrid,
  List,
  Lock,
  Pencil,
  Plus,
  Power,
  Printer,
  RefreshCw,
  Settings2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
import { UnitKindsDialog } from "@/components/UnitKindsDialog";
import {
  CrmAppPage,
  CrmGrid,
  CrmRowMenu,
  exportGrid,
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GRID_INPUT,
  GRID_KEY,
  GRID_PAGE_SIZES,
  GridBulkBar,
  GridColumnChooser,
  GridSavedViews,
  GridSearch,
  GridSegment,
  GridTabs,
  GridToneMark,
  gridListMeta,
  useGridPrefs,
  type GridCol,
  type GridSavedView,
} from "@/components/crm/CrmDataTable";
import type { CrmSort } from "@/hooks/useCrmListState";
import { useLiveData } from "@/hooks/useLiveData";
import { usePageRights } from "@/hooks/usePageRights";
import { getLayoutTypes, LAYOUT_TYPES_QUERY_KEY } from "@/api/unitBhkConfigApi";
import { invalidateRoomData } from "@/lib/roomQueries";
import { cn, naturalCompare } from "@/lib/utils";
import {
  ALL,
  bulkToggleUnitStatus,
  companiesOf,
  deleteUnit,
  fetchBlockPlanTags,
  fetchBusinessDropdown,
  fetchPaymentPlans,
  fetchUnitBlocks,
  fetchUnitKinds,
  fetchUnits,
  floorLabelOf,
  inr,
  normalizeUnits,
  printUnitCard,
  toggleUnitStatus,
  unitLockReason,
  type UnitRow,
  type UnitStatusTab,
} from "./unitMaster/config";
import { UnitWorkspaceDialog, type UnitWorkspaceTab } from "./unitMaster/UnitWorkspaceDialog";

const COLS_KEY = "crm-unit-master-cols-v2";
const VIEWS_KEY = "crm-unit-master-views-v2";
const NUM = "tabular-nums";

const STATUS_TONE: Record<UnitRow["status"], "done" | "waiting" | "stopped" | "draft"> = {
  Available: "done",
  "On Hold": "waiting",
  Applied: "waiting",
  Booked: "stopped",
  Blocked: "draft",
};

const TILE_ACCENT: Record<UnitRow["status"], string> = {
  Available: "border-emerald-500/35 bg-emerald-500/[0.06] hover:border-emerald-500",
  "On Hold": "border-amber-500/40 bg-amber-500/[0.08] hover:border-amber-500",
  Applied: "border-amber-500/40 bg-amber-500/[0.08] hover:border-amber-500",
  Booked: "border-rose-500/35 bg-rose-500/[0.07] hover:border-rose-500",
  Blocked: "border-border bg-muted/40 opacity-75 hover:border-border",
};

const UnitMaster: React.FC = () => {
  const ask = useSheetAsk();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const rights = usePageRights("followup-unit-master");

  const [kindsOpen, setKindsOpen] = useState(false);
  const [companyFilter, setCompanyFilter] = useState<string>(ALL);
  const [projectFilter, setProjectFilter] = useState<string>(() => searchParams.get("projectId") || ALL);
  const [blockFilter, setBlockFilter] = useState<string>(() => searchParams.get("blockId") || ALL);
  const [unitTypeFilter, setUnitTypeFilter] = useState<string>(ALL);
  const [statusTab, setStatusTab] = useState<UnitStatusTab>("all");
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "stacking">("grid");
  const [sort, setSort] = useState<CrmSort>({ key: "ProjectName", dir: "asc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(GRID_PAGE_SIZES[0]);
  const [selected, setSelected] = useState<Map<string | number, UnitRow>>(new Map());
  const [bulkBusy, setBulkBusy] = useState(false);

  // Workspace modal state
  const [wsOpen, setWsOpen] = useState(false);
  const [wsMode, setWsMode] = useState<"create" | "edit">("edit");
  const [wsTab, setWsTab] = useState<UnitWorkspaceTab>("overview");
  const [wsUnitId, setWsUnitId] = useState<number | null>(null);
  const [wsDefaultProjectId, setWsDefaultProjectId] = useState("");
  const [wsDefaultBlockId, setWsDefaultBlockId] = useState("");

  const {
    data: rawUnits = [],
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: ["unit-master"],
    queryFn: fetchUnits,
    staleTime: 30_000,
  });

  const { data: blocksData } = useQuery({
    queryKey: ["unit-master-blocks"],
    queryFn: fetchUnitBlocks,
    staleTime: 5 * 60_000,
  });

  const { data: allPaymentPlans = [] } = useQuery({
    queryKey: ["unit-master-payment-plans"],
    queryFn: fetchPaymentPlans,
    staleTime: 5 * 60_000,
  });

  const { data: blockPlanTags = [] } = useQuery({
    queryKey: ["unit-master-block-plan-tags"],
    queryFn: fetchBlockPlanTags,
    staleTime: 5 * 60_000,
  });

  const { data: dropdownData } = useQuery({
    queryKey: ["business-dropdown"],
    queryFn: fetchBusinessDropdown,
    staleTime: 5 * 60_000,
  });

  const { data: layoutTypes = [] } = useQuery({
    queryKey: LAYOUT_TYPES_QUERY_KEY,
    queryFn: getLayoutTypes,
    staleTime: 60_000,
  });

  const { data: unitKindsData } = useQuery({
    queryKey: ["unit-master-kinds"],
    queryFn: () => fetchUnitKinds(),
    staleTime: 60_000,
  });

  const companies = useMemo(() => dropdownData?.companies ?? [], [dropdownData]);
  const projectsList = useMemo(() => dropdownData?.projects ?? [], [dropdownData]);
  const allBlocks = useMemo(() => blocksData ?? [], [blocksData]);
  const unitKinds = useMemo(() => unitKindsData ?? [], [unitKindsData]);

  useLiveData("any", () => {
    void queryClient.invalidateQueries({ queryKey: ["unit-master"] });
    void queryClient.invalidateQueries({ queryKey: ["unit-inspector"] });
  });

  const units = useMemo(
    () => normalizeUnits(rawUnits, projectsList, companies),
    [rawUnits, projectsList, companies],
  );

  // Cascade dropdown filter options
  const projectOptions = useMemo(() => {
    const list = companyFilter === ALL
      ? projectsList
      : projectsList.filter((p) => companiesOf(p).includes(companyFilter));
    return [...list].sort((a, b) => naturalCompare(a.name, b.name));
  }, [projectsList, companyFilter]);

  const blockOptions = useMemo(() => {
    const list = projectFilter === ALL
      ? allBlocks
      : allBlocks.filter((b) => String(b.ProjectId) === projectFilter);
    return [...list].sort((a, b) => naturalCompare(a.Name, b.Name));
  }, [allBlocks, projectFilter]);

  const unitTypeFilterOpts = useMemo(() => {
    const set = new Set<string>();
    for (const u of units) if (u.unitType) set.add(u.unitType);
    return Array.from(set).sort(naturalCompare);
  }, [units]);

  // Pre-tab scoped rows (Company -> Project -> Block -> Type)
  const scoped = useMemo(() => {
    return units.filter((u) => {
      if (companyFilter !== ALL) {
        const proj = projectsList.find((p) => String(p.id) === u.projectId);
        const match = proj ? companiesOf(proj).includes(companyFilter) : u.companyId === companyFilter;
        if (!match) return false;
      }
      if (projectFilter !== ALL && u.projectId !== projectFilter) return false;
      if (blockFilter !== ALL && u.blockId !== blockFilter) return false;
      if (unitTypeFilter !== ALL && u.unitType !== unitTypeFilter) return false;
      return true;
    });
  }, [units, projectsList, companyFilter, projectFilter, blockFilter, unitTypeFilter]);

  const stats = useMemo(() => {
    let available = 0;
    let booked = 0;
    let onHold = 0;
    let applied = 0;
    let blocked = 0;
    let totalBaseValue = 0;
    let ratedCount = 0;
    for (const u of scoped) {
      if (u.status === "Available") available++;
      else if (u.status === "Booked") booked++;
      else if (u.status === "On Hold") onHold++;
      else if (u.status === "Applied") applied++;
      else blocked++;
      if (u.basePrice != null && u.isActive) {
        totalBaseValue += u.basePrice;
        ratedCount++;
      }
    }
    return {
      total: scoped.length,
      available,
      booked,
      onHold,
      applied,
      blocked,
      reserved: booked + onHold + applied,
      totalBaseValue,
      ratedCount,
    };
  }, [scoped]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return scoped.filter((u) => {
      if (statusTab === "available" && u.status !== "Available") return false;
      if (statusTab === "booked" && u.status !== "Booked") return false;
      if (statusTab === "on_hold" && u.status !== "On Hold") return false;
      if (statusTab === "applied" && u.status !== "Applied") return false;
      if (statusTab === "blocked" && u.status !== "Blocked") return false;
      if (term) {
        const hay = [
          u.unitName,
          u.blockName,
          u.projectName,
          u.companyName,
          u.unitType,
          u.unitKindName,
          u.floorLabel,
          u.paymentPlanNames,
          u.inheritedPlanNames,
          u.lockBookingNo,
          u.lockApplicationNo,
        ];
        if (!hay.some((v) => String(v || "").toLowerCase().includes(term))) return false;
      }
      return true;
    });
  }, [scoped, statusTab, search]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    const dir = sort.dir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      switch (sort.key) {
        case "UnitName":
          return dir * (naturalCompare(a.unitName, b.unitName) || naturalCompare(a.blockName, b.blockName));
        case "ProjectName":
          return (
            dir *
            (naturalCompare(a.projectName, b.projectName) ||
              naturalCompare(a.blockName, b.blockName) ||
              naturalCompare(a.unitName, b.unitName))
          );
        case "BlockName":
          return dir * (naturalCompare(a.blockName, b.blockName) || naturalCompare(a.unitName, b.unitName));
        case "FloorNo":
          return dir * ((a.floorNo ?? -999) - (b.floorNo ?? -999) || naturalCompare(a.unitName, b.unitName));
        case "UnitType":
          return dir * (naturalCompare(a.unitType, b.unitType) || naturalCompare(a.unitName, b.unitName));
        case "SaleableArea":
          return dir * ((a.saleableArea ?? 0) - (b.saleableArea ?? 0));
        case "RatePerSqFt":
          return dir * ((a.ratePerSqFt ?? 0) - (b.ratePerSqFt ?? 0));
        case "BasePrice":
          return dir * ((a.basePrice ?? 0) - (b.basePrice ?? 0));
        case "Status":
          return dir * naturalCompare(a.status, b.status);
        default:
          return 0;
      }
    });
    return list;
  }, [filtered, sort]);

  const pagedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sorted.slice(start, start + pageSize);
  }, [sorted, page, pageSize]);

  // Stacking plan hierarchy: Project -> Block -> Floors (top to bottom) -> Units
  const stackingGroups = useMemo(() => {
    const blockMap = new Map<
      string,
      {
        projectId: string;
        projectName: string;
        blockId: string;
        blockName: string;
        floors: Map<number, UnitRow[]>;
        total: number;
        available: number;
      }
    >();
    for (const u of sorted) {
      const key = `${u.projectId}:${u.blockId}`;
      let grp = blockMap.get(key);
      if (!grp) {
        grp = {
          projectId: u.projectId,
          projectName: u.projectName || "Project",
          blockId: u.blockId,
          blockName: u.blockName || "Block",
          floors: new Map(),
          total: 0,
          available: 0,
        };
        blockMap.set(key, grp);
      }
      const fNo = u.floorNo ?? 0;
      const arr = grp.floors.get(fNo) ?? [];
      arr.push(u);
      grp.floors.set(fNo, arr);
      grp.total++;
      if (u.status === "Available") grp.available++;
    }
    return Array.from(blockMap.values()).sort(
      (a, b) => naturalCompare(a.projectName, b.projectName) || naturalCompare(a.blockName, b.blockName),
    );
  }, [sorted]);

  const hasFilters =
    companyFilter !== ALL ||
    projectFilter !== ALL ||
    blockFilter !== ALL ||
    unitTypeFilter !== ALL ||
    statusTab !== "all" ||
    search.trim().length > 0;

  const clearFilters = () => {
    setCompanyFilter(ALL);
    setProjectFilter(ALL);
    setBlockFilter(ALL);
    setUnitTypeFilter(ALL);
    setStatusTab("all");
    setSearch("");
    setPage(1);
  };

  const invalidateAll = useCallback(async () => {
    const keys = [
      ["unit-master"],
      ["unit-inspector"],
      ["unit-master-blocks"],
      ["unit-master-block-plan-tags"],
      ["unit-master-kinds"],
      ["block-master"],
      ["block-inspector"],
      ["block-unit-type-specs"],
      ["crm-auto-project-setup-status"],
      ["crm-unit-matrix"],
      ["plot-master"],
    ];
    invalidateRoomData(queryClient);
    await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  }, [queryClient]);

  const openCreate = (presetProjectId = "", presetBlockId = "") => {
    setWsMode("create");
    setWsUnitId(null);
    setWsDefaultProjectId(presetProjectId || (projectFilter !== ALL ? projectFilter : ""));
    setWsDefaultBlockId(presetBlockId || (blockFilter !== ALL ? blockFilter : ""));
    setWsTab("overview");
    setWsOpen(true);
  };

  const openWorkspace = useCallback((row: UnitRow, initialTab: UnitWorkspaceTab = "overview") => {
    setWsMode("edit");
    setWsUnitId(row.id);
    setWsDefaultProjectId("");
    setWsDefaultBlockId("");
    setWsTab(initialTab);
    setWsOpen(true);
  }, []);

  const handleToggleStatus = useCallback(
    async (row: UnitRow) => {
      const next = !row.isActive;
      const lock = unitLockReason(row);
      if (!next && lock) {
        toast.warning(`Cannot deactivate ${row.unitName}: ${lock}.`);
        return;
      }
      try {
        await toggleUnitStatus(row.id, next);
        toast.success(`${row.unitName} ${next ? "activated" : "blocked/deactivated"}`);
        await invalidateAll();
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : "Couldn't update unit status");
      }
    },
    [invalidateAll],
  );

  const handleDelete = useCallback(
    async (row: UnitRow) => {
      const lock = unitLockReason(row);
      if (lock) {
        toast.warning(`Cannot delete ${row.unitName}: ${lock}.`);
        return;
      }
      const ok = await ask.confirm(
        `Permanently delete unit "${row.unitName}" (${row.blockName}, ${row.projectName})? Auto-generated rooms with no DPR work and unit overrides will also be removed.`,
        { okLabel: "Delete unit", danger: true },
      );
      if (!ok) return;
      try {
        await deleteUnit(row.id);
        toast.success(`Unit "${row.unitName}" deleted`);
        setSelected((prev) => {
          if (!prev.has(row.id)) return prev;
          const next = new Map(prev);
          next.delete(row.id);
          return next;
        });
        setWsOpen(false);
        await invalidateAll();
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : "Couldn't delete unit");
      }
    },
    [ask, invalidateAll],
  );

  const handleBulkStatus = async (targetActive: boolean) => {
    const candidates = Array.from(selected.values()).filter((r) => r.isActive !== targetActive);
    if (candidates.length === 0) {
      toast.info(`All selected units are already ${targetActive ? "active" : "blocked"}.`);
      return;
    }
    const lockedCount = !targetActive ? candidates.filter((r) => Boolean(unitLockReason(r))).length : 0;
    const eligible = !targetActive ? candidates.filter((r) => !unitLockReason(r)) : candidates;
    if (eligible.length === 0) {
      toast.warning("All selected units are locked by live bookings, holds, or applications.");
      return;
    }
    const ok = await ask.confirm(
      `${targetActive ? "Activate" : "Deactivate"} ${eligible.length} eligible unit${eligible.length === 1 ? "" : "s"}?${lockedCount ? ` (${lockedCount} booked/held/applied skipped)` : ""}`,
      { okLabel: targetActive ? "Activate" : "Deactivate" },
    );
    if (!ok) return;
    setBulkBusy(true);
    try {
      const res = await bulkToggleUnitStatus(
        eligible.map((r) => r.id),
        targetActive,
      );
      toast.success(
        res.message || `${eligible.length} unit${eligible.length === 1 ? "" : "s"} ${targetActive ? "activated" : "deactivated"}`,
      );
      setSelected(new Map());
      await invalidateAll();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Bulk update failed");
    } finally {
      setBulkBusy(false);
    }
  };

  const cols: GridCol<UnitRow>[] = useMemo(
    () => [
      {
        id: "unit",
        label: "Unit",
        sortKey: "UnitName",
        locked: true,
        csv: (r) => r.unitName,
        cell: (r) => {
          const lock = unitLockReason(r);
          return (
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-semibold text-foreground truncate">{r.unitName}</span>
              {lock && (
                <span title={lock} className="text-amber-600 dark:text-amber-400 shrink-0">
                  <Lock size={12} />
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: "projectBlock",
        label: "Project · Block",
        sortKey: "ProjectName",
        csv: (r) => `${r.projectName} · ${r.blockName}`,
        cell: (r) => (
          <div className="min-w-0">
            <div className="font-medium text-foreground truncate max-w-[200px]">{r.projectName || "—"}</div>
            <div className="text-[0.6875rem] text-muted-foreground truncate max-w-[200px]">{r.blockName || "—"}</div>
          </div>
        ),
      },
      {
        id: "floor",
        label: "Floor",
        sortKey: "FloorNo",
        csv: (r) => r.floorLabel,
        cell: (r) => <span className={cn(NUM, "text-muted-foreground font-medium")}>{r.floorLabel}</span>,
      },
      {
        id: "typeKind",
        label: "Type & Kind",
        sortKey: "UnitType",
        csv: (r) => `${r.unitType}${r.unitKindName ? ` (${r.unitKindName})` : ""}`,
        cell: (r) => (
          <div className="min-w-0">
            <div className="font-medium text-foreground truncate">{r.unitType || "—"}</div>
            <div className="text-[0.6875rem] text-muted-foreground truncate">
              {r.unitKindName || "—"}{r.isCommercial ? " · Comm" : ""}{r.roomCount > 0 ? ` · ${r.roomCount} rm` : ""}
            </div>
          </div>
        ),
      },
      {
        id: "area",
        label: "Saleable SBU",
        sortKey: "SaleableArea",
        align: "right",
        csv: (r) => r.saleableArea ?? "",
        cell: (r) => (
          <div className="text-right">
            <span className={cn(NUM, "block font-medium text-foreground")}>
              {r.saleableArea != null ? `${r.saleableArea.toLocaleString("en-IN")} sq ft` : "—"}
            </span>
            {r.carpetArea != null && (
              <span className={cn(NUM, "text-[0.6875rem] text-muted-foreground block")}>
                Carpet {r.carpetArea.toLocaleString("en-IN")}
              </span>
            )}
          </div>
        ),
      },
      {
        id: "pricing",
        label: "Rate & Base Price",
        sortKey: "RatePerSqFt",
        align: "right",
        csv: (r) => r.ratePerSqFt ?? "",
        cell: (r) => (
          <div className="text-right">
            <span className={cn(NUM, "block font-medium text-foreground")}>
              {r.ratePerSqFt != null ? `${inr(r.ratePerSqFt)}/sf` : "—"}
              {r.rateIsCustom && (
                <span title="Custom rate differs from Block RERA Spec" className="ml-1 text-[0.625rem] text-amber-600 dark:text-amber-400">
                  *
                </span>
              )}
            </span>
            {r.basePrice != null && (
              <span className={cn(NUM, "text-[0.6875rem] text-muted-foreground block")}>
                {inr(r.basePrice)}
              </span>
            )}
          </div>
        ),
      },
      {
        id: "plans",
        label: "Payment Plans",
        csv: (r) => r.paymentPlanNames || (r.inheritedPlanNames ? `Inherited: ${r.inheritedPlanNames}` : "Global active"),
        cell: (r) => {
          if (!r.paymentPlanNames) {
            return (
              <span
                className="text-xs text-muted-foreground truncate block max-w-[200px]"
                title={r.inheritedPlanNames ? `Inherited (${r.inheritedPlanSource}): ${r.inheritedPlanNames}` : "Global active"}
              >
                {r.inheritedPlanNames ? `Inherited: ${r.inheritedPlanNames}` : "Inherited (global)"}
              </span>
            );
          }
          const names = r.paymentPlanNames.split(",").map((s) => s.trim()).filter(Boolean);
          return (
            <div className="flex items-center gap-1 flex-wrap max-w-[210px]">
              {names.slice(0, 2).map((n) => (
                <span key={n} className="inline-flex items-center h-5 px-1.5 rounded border border-border bg-muted/50 text-[0.6875rem] text-foreground truncate max-w-[100px]">
                  {n}
                </span>
              ))}
              {names.length > 2 && (
                <span className="text-[0.6875rem] text-muted-foreground" title={names.slice(2).join(", ")}>
                  +{names.length - 2}
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: "status",
        label: "Status",
        sortKey: "Status",
        csv: (r) => r.status,
        cell: (r) => {
          const ref = r.lockBookingNo || r.lockApplicationNo || (r.lockHoldId != null ? `Hold #${r.lockHoldId}` : null);
          return (
            <div className="flex flex-col items-start gap-0.5">
              <GridToneMark text={r.status} tone={STATUS_TONE[r.status]} />
              {ref && <span className="text-[0.6875rem] text-muted-foreground tabular-nums">{ref}</span>}
            </div>
          );
        },
      },
      {
        id: "actions",
        label: "Actions",
        locked: true,
        cell: (r) => {
          const lock = unitLockReason(r);
          return (
            <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => openWorkspace(r, "inspector")}
                className={cn(GRID_KEY, "h-7 px-2")}
                title="Inspect rooms, specs, cascade & locks"
              >
                <Activity size={12} /> <span className="hidden xl:inline">Inspect</span>
              </button>
              {rights.canEdit && (
                <button
                  type="button"
                  onClick={() => openWorkspace(r, "overview")}
                  className={cn(GRID_KEY, "h-7 w-7 p-0")}
                  title={lock ? `Locked (${lock}) — view only` : `Edit ${r.unitName}`}
                  aria-label={`Edit ${r.unitName}`}
                >
                  {lock ? <Lock size={12} /> : <Pencil size={12} />}
                </button>
              )}
              <CrmRowMenu
                items={[
                  {
                    label: lock ? "View Configuration" : "Edit Unit",
                    icon: Pencil,
                    onClick: () => openWorkspace(r, "overview"),
                  },
                  {
                    label: "360° Rooms & Locks",
                    icon: Activity,
                    onClick: () => openWorkspace(r, "inspector"),
                  },
                  {
                    label: "Open Block RERA Specs",
                    icon: Building2,
                    onClick: () => navigate(`/crm/setup/block-master?projectId=${r.projectId}`),
                  },
                  {
                    label: "Print Unit Card",
                    icon: Printer,
                    onClick: () => printUnitCard(r),
                  },
                  { heading: "Status & Danger" },
                  {
                    label: r.isActive ? "Block / Deactivate Unit" : "Activate Unit",
                    icon: Power,
                    hidden: !rights.canEdit || Boolean(lock && r.isActive),
                    onClick: () => { void handleToggleStatus(r); },
                  },
                  {
                    label: lock ? `Delete Locked (${lock})` : "Delete Unit",
                    icon: Trash2,
                    danger: true,
                    hidden: !rights.canDelete,
                    onClick: () => { void handleDelete(r); },
                  },
                ]}
              />
            </div>
          );
        },
      },
    ],
    [rights.canEdit, rights.canDelete, openWorkspace, navigate, handleToggleStatus, handleDelete],
  );

  const [prefs, setPrefs] = useGridPrefs(COLS_KEY, cols);
  const wsUnit = useMemo(() => units.find((u) => u.id === wsUnitId) ?? null, [units, wsUnitId]);

  const handleSort = (key: string) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const applySavedView = (v: GridSavedView) => {
    setStatusTab((v.status as UnitStatusTab) || "all");
    setSearch(v.search || "");
    setCompanyFilter((v.extra?.companyFilter as string) || ALL);
    setProjectFilter((v.extra?.projectFilter as string) || ALL);
    setBlockFilter((v.extra?.blockFilter as string) || ALL);
    setUnitTypeFilter((v.extra?.unitTypeFilter as string) || ALL);
    setSort(v.sort || { key: "ProjectName", dir: "asc" });
    setPageSize(v.pageSize || GRID_PAGE_SIZES[0]);
    setPage(1);
  };

  const pct = (part: number) => (stats.total > 0 ? Math.round((part / stats.total) * 100) : 0);

  return (
    <div className="space-y-4">
      <Breadcrumbs items={["Dashboard", "Follow-Up", "Setup", "Unit Master"]} />
      <UnitKindsDialog open={kindsOpen} onOpenChange={setKindsOpen} canCreate={rights.canCreate} canEdit={rights.canEdit} />

      <CrmAppPage
        icon={Home}
        section="CRM · Setup"
        title="Unit Master"
        subtitle="Flats, shops, villas & floors synced with Block RERA Specs, Room Composition layouts, and live booking/hold/application locks."
        actions={
          <>
            {(rights.canCreate || rights.canEdit) && (
              <button type="button" onClick={() => setKindsOpen(true)} className={GRID_BTN}>
                <Settings2 size={13} /> Unit kinds
              </button>
            )}
            <button
              type="button"
              onClick={() => refetch()}
              disabled={isFetching}
              className={GRID_BTN}
              title="Refresh units"
            >
              <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            {rights.canExport && sorted.length > 0 && (
              <button
                type="button"
                onClick={() => exportGrid(sorted, cols, "unit-master")}
                className={GRID_BTN}
              >
                <Download size={13} /> Export CSV
              </button>
            )}
            {rights.canCreate && (
              <button type="button" onClick={() => openCreate()} className={GRID_BTN_BRAND}>
                <Plus size={14} /> New Unit
              </button>
            )}
          </>
        }
      >
        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <button
            type="button"
            onClick={() => { setStatusTab("all"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50",
              statusTab === "all" ? "border-primary ring-1 ring-primary/25" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Total Units</span>
              <span className="h-7 w-7 rounded-lg bg-muted flex items-center justify-center text-foreground/80">
                <Home size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.total.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                {stats.booked} booked · {stats.onHold + stats.applied} hold/applied
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => { setStatusTab(statusTab === "available" ? "all" : "available"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-emerald-500/50",
              statusTab === "available" ? "border-emerald-500 ring-1 ring-emerald-500/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Available</span>
              <span className="h-7 w-7 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 size={14} />
              </span>
            </div>
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <span className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                  {isLoading ? "…" : stats.available.toLocaleString("en-IN")}
                </span>
                <span className={cn("text-xs font-semibold text-emerald-600 dark:text-emerald-400", NUM)}>
                  {pct(stats.available)}%
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full rounded-full bg-muted overflow-hidden">
                <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${pct(stats.available)}%` }} />
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => { setStatusTab(statusTab === "booked" ? "all" : "booked"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-rose-500/50",
              statusTab === "booked" ? "border-rose-500 ring-1 ring-rose-500/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Booked / Reserved</span>
              <span className="h-7 w-7 rounded-lg bg-rose-500/10 flex items-center justify-center text-rose-600 dark:text-rose-400">
                <Lock size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.reserved.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                {stats.booked} bkd · {stats.onHold} hold · {stats.applied} app
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => { setStatusTab(statusTab === "blocked" ? "all" : "blocked"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-slate-500/50",
              statusTab === "blocked" ? "border-slate-500 ring-1 ring-slate-500/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Blocked</span>
              <span className="h-7 w-7 rounded-lg bg-muted flex items-center justify-center text-muted-foreground">
                <Power size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.blocked.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Deactivated inventory</p>
            </div>
          </button>

          <div className="rounded-xl border border-border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 col-span-2 lg:col-span-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Indicative Value</span>
              <span className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <IndianRupee size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-xl font-bold tracking-tight text-foreground truncate", NUM)}>
                {isLoading
                  ? "…"
                  : stats.totalBaseValue > 0
                    ? inr(stats.totalBaseValue)
                    : "—"}
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                {stats.ratedCount.toLocaleString("en-IN")} priced active unit{stats.ratedCount === 1 ? "" : "s"}
              </p>
            </div>
          </div>
        </div>

        {/* Main Workspace Card */}
        <section className={cn(GRID_CARD, "overflow-hidden")}>
          <GridTabs
            label="Filter units by status"
            active={statusTab}
            onChange={(next) => { setStatusTab(next); setPage(1); }}
            tabs={[
              { key: "all", label: "All Units", count: stats.total },
              { key: "available", label: "Available", count: stats.available },
              { key: "booked", label: "Booked", count: stats.booked },
              { key: "on_hold", label: "On Hold", count: stats.onHold },
              { key: "applied", label: "Applied", count: stats.applied },
              { key: "blocked", label: "Blocked", count: stats.blocked },
            ]}
            end={
              <div className="py-1.5">
                <GridSegment<"grid" | "stacking">
                  label="Layout view mode"
                  value={viewMode}
                  onChange={setViewMode}
                  options={[
                    { key: "grid", label: "Table", icon: List },
                    { key: "stacking", label: "Stacking Plan", icon: LayoutGrid },
                  ]}
                />
              </div>
            }
          />

          {/* Filters & Tools */}
          <div className="p-3 border-b border-border flex flex-wrap items-center gap-2">
            <GridSearch
              value={search}
              onChange={(v) => { setSearch(v); setPage(1); }}
              placeholder="Search unit, block, project, booking, plan…"
            />

            <select
              aria-label="Filter by Company"
              value={companyFilter}
              onChange={(e) => {
                const next = e.target.value;
                setCompanyFilter(next);
                setProjectFilter(ALL);
                setBlockFilter(ALL);
                setPage(1);
              }}
              className={cn(GRID_INPUT, "w-auto max-w-[175px] h-9")}
            >
              <option value={ALL}>All Companies</option>
              {companies.map((c) => (
                <option key={c.id} value={String(c.id)}>{c.name}</option>
              ))}
            </select>

            <select
              aria-label="Filter by Project"
              value={projectFilter}
              onChange={(e) => {
                setProjectFilter(e.target.value);
                setBlockFilter(ALL);
                setPage(1);
              }}
              className={cn(GRID_INPUT, "w-auto max-w-[185px] h-9")}
            >
              <option value={ALL}>All Projects</option>
              {projectOptions.map((p) => (
                <option key={p.id} value={String(p.id)}>{p.name}</option>
              ))}
            </select>

            <select
              aria-label="Filter by Block"
              value={blockFilter}
              onChange={(e) => { setBlockFilter(e.target.value); setPage(1); }}
              className={cn(GRID_INPUT, "w-auto max-w-[165px] h-9")}
            >
              <option value={ALL}>All Blocks</option>
              {blockOptions.map((b) => (
                <option key={b.Id} value={String(b.Id)}>{b.Name}</option>
              ))}
            </select>

            {unitTypeFilterOpts.length > 0 && (
              <select
                aria-label="Filter by Unit Type"
                value={unitTypeFilter}
                onChange={(e) => { setUnitTypeFilter(e.target.value); setPage(1); }}
                className={cn(GRID_INPUT, "w-auto max-w-[150px] h-9")}
              >
                <option value={ALL}>All Types</option>
                {unitTypeFilterOpts.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            )}

            {hasFilters && (
              <button type="button" onClick={clearFilters} className={GRID_BTN}>
                Reset filters
              </button>
            )}

            <div className="ml-auto flex flex-wrap items-center gap-2">
              <span className="hidden lg:inline text-xs text-muted-foreground">
                {gridListMeta(sorted.length, cols, sort, hasFilters)}
              </span>
              <GridSavedViews
                storageKey={VIEWS_KEY}
                current={{
                  status: statusTab,
                  search,
                  cpb: {
                    companyId: companyFilter === ALL ? "" : companyFilter,
                    projectId: projectFilter === ALL ? "" : projectFilter,
                    blockId: blockFilter === ALL ? "" : blockFilter,
                  },
                  sort,
                  pageSize,
                  extra: { companyFilter, projectFilter, blockFilter, unitTypeFilter },
                }}
                onApply={applySavedView}
              />
              {viewMode === "grid" && (
                <GridColumnChooser cols={cols} prefs={prefs} onChange={setPrefs} />
              )}
            </div>
          </div>

          {selected.size > 0 && viewMode === "grid" && (
            <GridBulkBar count={selected.size} onClear={() => setSelected(new Map())}>
              {rights.canEdit && (
                <>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => { void handleBulkStatus(true); }}
                    className={cn(GRID_KEY, "h-7 px-2.5")}
                  >
                    <Power size={12} /> Activate selected
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => { void handleBulkStatus(false); }}
                    className={cn(GRID_KEY, "h-7 px-2.5")}
                  >
                    <Power size={12} /> Block selected
                  </button>
                </>
              )}
              {rights.canExport && (
                <button
                  type="button"
                  onClick={() => exportGrid(Array.from(selected.values()), cols, "unit-master-selected")}
                  className={cn(GRID_KEY, "h-7 px-2.5")}
                >
                  <Download size={12} /> Export selected
                </button>
              )}
            </GridBulkBar>
          )}

          {viewMode === "grid" ? (
            <CrmGrid
              cols={cols}
              prefs={prefs}
              onPrefs={setPrefs}
              rows={pagedRows}
              rowKey={(r) => r.id}
              loading={isLoading}
              fetching={isFetching}
              error={error ? (error as Error).message : null}
              onRetry={() => refetch()}
              sort={sort}
              onSort={handleSort}
              onRowClick={(r) => openWorkspace(r, "overview")}
              activeKey={wsOpen ? wsUnitId : null}
              selected={rights.canEdit || rights.canExport ? selected : undefined}
              onSelect={rights.canEdit || rights.canExport ? setSelected : undefined}
              page={page}
              pageSize={pageSize}
              total={sorted.length}
              onPage={setPage}
              onPageSize={(n) => { setPageSize(n); setPage(1); }}
              empty={
                <div className="space-y-2">
                  <p className="text-sm font-medium text-foreground">
                    {hasFilters ? "No units match your current filters" : "No units created yet"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {hasFilters
                      ? "Try clearing filters or choosing another project/block."
                      : "Create individual units here or generate full towers inside Auto Project Setup."}
                  </p>
                  <div className="flex justify-center gap-2 pt-1">
                    {rights.canCreate && !hasFilters && (
                      <button type="button" onClick={() => openCreate()} className={GRID_BTN_BRAND}>
                        <Plus size={13} /> New Unit
                      </button>
                    )}
                    <button type="button" onClick={() => navigate("/crm/setup/auto-project-setup")} className={GRID_BTN}>
                      <Layers size={13} /> Auto Project Setup <ExternalLink size={12} />
                    </button>
                  </div>
                </div>
              }
              mobileCardRenderer={(r) => {
                const lock = unitLockReason(r);
                return (
                  <div
                    onClick={() => openWorkspace(r, "overview")}
                    className="rounded-lg border border-border bg-card p-3.5 space-y-2 cursor-pointer hover:bg-primary/[0.03]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs text-muted-foreground truncate">
                          {r.projectName} · {r.blockName} · {r.floorLabel}
                        </div>
                        <div className="font-semibold text-sm text-foreground flex items-center gap-1.5">
                          <span>{r.unitName}</span>
                          {lock && <Lock size={12} className="text-amber-500 shrink-0" />}
                        </div>
                      </div>
                      <GridToneMark text={r.status} tone={STATUS_TONE[r.status]} />
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
                      <span>{r.unitType || "No layout"}</span>
                      {r.saleableArea != null && (
                        <>
                          <span>·</span>
                          <span>{r.saleableArea.toLocaleString("en-IN")} sq ft</span>
                        </>
                      )}
                      {r.basePrice != null && (
                        <>
                          <span>·</span>
                          <span className="font-medium text-foreground">{inr(r.basePrice)}</span>
                        </>
                      )}
                    </div>
                  </div>
                );
              }}
            />
          ) : (
            /* Stacking Plan View */
            <div className="p-4 space-y-6">
              {isLoading ? (
                <div className="h-48 rounded-lg border border-border bg-muted/40 animate-pulse" />
              ) : error ? (
                <div className="py-12 text-center text-sm text-destructive">
                  {(error as Error).message}{" "}
                  <button type="button" onClick={() => refetch()} className="underline ml-1">Retry</button>
                </div>
              ) : stackingGroups.length === 0 ? (
                <div className="py-12 text-center text-sm text-muted-foreground">
                  No units match your filters for Stacking Plan view.
                </div>
              ) : (
                stackingGroups.map((grp) => {
                  const floorNums = Array.from(grp.floors.keys()).sort((a, b) => b - a);
                  return (
                    <div key={`${grp.projectId}:${grp.blockId}`} className="rounded-lg border border-border bg-card overflow-hidden">
                      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-border bg-muted/30">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <Building2 size={14} className="text-primary shrink-0" />
                          <span className="text-sm font-bold text-foreground">{grp.projectName}</span>
                          <span className="text-muted-foreground">/</span>
                          <span className="text-sm font-semibold text-foreground">{grp.blockName}</span>
                          <span className={cn("text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground", NUM)}>
                            {grp.available} / {grp.total} available
                          </span>
                        </div>
                        {rights.canCreate && (
                          <button
                            type="button"
                            onClick={() => openCreate(grp.projectId, grp.blockId)}
                            className={cn(GRID_KEY, "h-7 px-2.5")}
                          >
                            <Plus size={12} /> Add unit
                          </button>
                        )}
                      </div>

                      <div className="divide-y divide-border/60">
                        {floorNums.map((fNo) => {
                          const rowUnits = [...(grp.floors.get(fNo) ?? [])].sort((a, b) =>
                            naturalCompare(a.unitName, b.unitName),
                          );
                          return (
                            <div key={fNo} className="flex flex-col sm:flex-row">
                              <div className="sm:w-20 shrink-0 px-3 py-2.5 bg-muted/20 sm:border-r border-border/60 flex items-center justify-between sm:justify-center text-xs font-bold text-muted-foreground tabular-nums">
                                <span>{floorLabelOf(fNo)}</span>
                                <span className="sm:hidden text-[0.6875rem] font-normal">{rowUnits.length} units</span>
                              </div>
                              <div className="flex-1 p-2.5 flex flex-wrap gap-2">
                                {rowUnits.map((u) => {
                                  const lock = unitLockReason(u);
                                  return (
                                    <button
                                      key={u.id}
                                      type="button"
                                      onClick={() => openWorkspace(u, "overview")}
                                      title={`${u.unitName} · ${u.status}${lock ? ` (${lock})` : ""}`}
                                      className={cn(
                                        "text-left rounded-md border px-2.5 py-2 min-w-[132px] transition-all cursor-pointer",
                                        TILE_ACCENT[u.status],
                                      )}
                                    >
                                      <div className="flex items-center justify-between gap-1.5">
                                        <span className="font-semibold text-xs text-foreground truncate">{u.unitName}</span>
                                        {lock && <Lock size={10} className="text-amber-600 dark:text-amber-400 shrink-0" />}
                                      </div>
                                      <div className="text-[0.6875rem] text-muted-foreground mt-0.5 truncate">
                                        {u.unitType || "No layout"}
                                      </div>
                                      <div className={cn("text-[0.6875rem] font-medium text-foreground/90 mt-1", NUM)}>
                                        {u.saleableArea != null ? `${u.saleableArea.toLocaleString("en-IN")} sf` : "Area —"}
                                        {u.basePrice != null ? ` · ${inr(u.basePrice)}` : ""}
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </section>
      </CrmAppPage>

      <UnitWorkspaceDialog
        open={wsOpen}
        onOpenChange={setWsOpen}
        mode={wsMode}
        initialTab={wsTab}
        unit={wsUnit}
        allUnits={units}
        companies={companies}
        projects={projectsList}
        blocks={allBlocks}
        blockPlanTags={blockPlanTags}
        paymentPlans={allPaymentPlans}
        layoutTypes={layoutTypes}
        defaultCompanyId={companyFilter !== ALL ? companyFilter : ""}
        defaultProjectId={wsDefaultProjectId}
        defaultBlockId={wsDefaultBlockId}
        canEdit={rights.canEdit}
        canDelete={rights.canDelete}
        onSaved={invalidateAll}
        onRequestDelete={(u) => { void handleDelete(u); }}
      />
    </div>
  );
};

export default UnitMaster;
