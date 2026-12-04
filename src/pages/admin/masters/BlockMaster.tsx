import React, { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Activity,
  Building2,
  Car,
  CheckCircle2,
  Download,
  ExternalLink,
  Home,
  Layers,
  LayoutGrid,
  List,
  Lock,
  Pencil,
  Plus,
  Power,
  Printer,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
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
import { cn, naturalCompare } from "@/lib/utils";
import {
  ALL,
  bulkToggleBlockStatus,
  companiesOf,
  deleteBlock,
  deleteLockReason,
  fetchBlocks,
  fetchBusinessDropdown,
  fetchPaymentPlans,
  fetchProjectTypes,
  normalizeBlocks,
  printBlockCard,
  toggleBlockStatus,
  type BlockRow,
  type BlockStatusTab,
} from "./blockMaster/config";
import { BlockWorkspaceDialog, type WorkspaceTab } from "./blockMaster/BlockWorkspaceDialog";

const COLS_KEY = "crm-block-master-cols";
const VIEWS_KEY = "crm-block-master-views";
const NUM = "tabular-nums";

function specBadge(row: BlockRow) {
  if (row.specUnitTypeCount === 0) {
    return { text: "No types yet", tone: "draft" as const };
  }
  if (row.specCount >= row.specUnitTypeCount) {
    return { text: `${row.specCount}/${row.specUnitTypeCount} ready`, tone: "done" as const };
  }
  return { text: `${row.specCount}/${row.specUnitTypeCount} pending`, tone: "waiting" as const };
}

function blockAccentStripe(row: BlockRow): string {
  if (!row.isActive) return "border-l-slate-400";
  if (row.lockBookingNo || row.lockHoldId != null) return "border-l-amber-500";
  if (row.specsPending) return "border-l-sky-500";
  return "border-l-emerald-500";
}

const BlockMaster: React.FC = () => {
  const ask = useSheetAsk();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const rights = usePageRights("followup-block-master");

  const [companyFilter, setCompanyFilter] = useState<string>(ALL);
  const [projectFilter, setProjectFilter] = useState<string>(() => searchParams.get("projectId") || ALL);
  const [typeFilter, setTypeFilter] = useState<string>(ALL);
  const [statusTab, setStatusTab] = useState<BlockStatusTab>("all");
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "portfolio">("grid");
  const [sort, setSort] = useState<CrmSort>({ key: "ProjectName", dir: "asc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(GRID_PAGE_SIZES[0]);
  const [selected, setSelected] = useState<Map<string | number, BlockRow>>(new Map());
  const [bulkBusy, setBulkBusy] = useState(false);

  // Workspace modal state
  const [wsOpen, setWsOpen] = useState(false);
  const [wsMode, setWsMode] = useState<"create" | "edit">("edit");
  const [wsTab, setWsTab] = useState<WorkspaceTab>("overview");
  const [wsBlockId, setWsBlockId] = useState<number | null>(null);
  const [wsDefaultProjectId, setWsDefaultProjectId] = useState("");

  const {
    data: rawBlocks = [],
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: ["block-master"],
    queryFn: fetchBlocks,
    staleTime: 60_000,
  });

  const { data: allPaymentPlans = [] } = useQuery({
    queryKey: ["block-master-payment-plans"],
    queryFn: fetchPaymentPlans,
    staleTime: 5 * 60_000,
  });

  const { data: projectTypes = [] } = useQuery({
    queryKey: ["block-master-project-types"],
    queryFn: fetchProjectTypes,
    staleTime: 5 * 60_000,
  });

  const { data: dropdownData } = useQuery({
    queryKey: ["business-dropdown"],
    queryFn: fetchBusinessDropdown,
    staleTime: 5 * 60_000,
  });

  const companies = useMemo(() => dropdownData?.companies ?? [], [dropdownData]);
  const projectsList = useMemo(() => dropdownData?.projects ?? [], [dropdownData]);

  useLiveData("any", () => {
    void queryClient.invalidateQueries({ queryKey: ["block-master"] });
    void queryClient.invalidateQueries({ queryKey: ["block-inspector"] });
  });

  const blocks = useMemo(
    () => normalizeBlocks(rawBlocks, projectsList, companies),
    [rawBlocks, projectsList, companies],
  );

  // Scope project dropdown to selected company
  const projectOptions = useMemo(() => {
    const list = companyFilter === ALL
      ? projectsList
      : projectsList.filter((p) => companiesOf(p).includes(companyFilter));
    return [...list].sort((a, b) => naturalCompare(a.name, b.name));
  }, [projectsList, companyFilter]);

  const typeOptions = useMemo(() => {
    const set = new Set<string>();
    for (const b of blocks) if (b.typeName) set.add(b.typeName);
    return Array.from(set).sort(naturalCompare);
  }, [blocks]);

  // Scoped by Company + Project + Type before status tabs (mirrors PlotMaster)
  const scoped = useMemo(() => {
    return blocks.filter((b) => {
      if (companyFilter !== ALL) {
        const proj = projectsList.find((p) => String(p.id) === b.projectId);
        const match = proj ? companiesOf(proj).includes(companyFilter) : b.companyId === companyFilter;
        if (!match) return false;
      }
      if (projectFilter !== ALL && b.projectId !== projectFilter) return false;
      if (typeFilter !== ALL && b.typeName !== typeFilter) return false;
      return true;
    });
  }, [blocks, projectsList, companyFilter, projectFilter, typeFilter]);

  const stats = useMemo(() => {
    let active = 0;
    let inactive = 0;
    let locked = 0;
    let specsPending = 0;
    let specsReady = 0;
    let totalUnits = 0;
    let availableUnits = 0;
    let bookedUnits = 0;
    let heldUnits = 0;
    let totalParking = 0;
    const projectIds = new Set<string>();

    for (const b of scoped) {
      projectIds.add(b.projectId);
      if (b.isActive) active++;
      else inactive++;
      if (b.lockBookingNo || b.lockHoldId != null || b.isLocked) locked++;
      if (b.specsPending) specsPending++;
      if (b.specUnitTypeCount > 0 && b.specCount >= b.specUnitTypeCount) specsReady++;
      totalUnits += b.unitCount;
      availableUnits += b.availableUnits;
      bookedUnits += b.bookedUnits;
      heldUnits += b.heldUnits;
      totalParking += b.parkingSlotCount;
    }

    return {
      total: scoped.length,
      active,
      inactive,
      locked,
      specsPending,
      specsReady,
      totalUnits,
      availableUnits,
      bookedUnits,
      heldUnits,
      totalParking,
      projectsCount: projectIds.size,
    };
  }, [scoped]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return scoped.filter((b) => {
      if (statusTab === "active" && !b.isActive) return false;
      if (statusTab === "inactive" && b.isActive) return false;
      if (statusTab === "locked" && !b.isLocked) return false;
      if (statusTab === "specs_pending" && !b.specsPending) return false;
      if (term) {
        const hay = [
          b.blockName,
          b.projectName,
          b.companyName,
          b.typeName,
          b.paymentPlanNames,
          b.inheritedPlanNames,
          b.lockBookingNo,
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
        case "BlockName":
          return dir * (naturalCompare(a.blockName, b.blockName) || naturalCompare(a.projectName, b.projectName));
        case "ProjectName":
          return dir * (naturalCompare(a.projectName, b.projectName) || naturalCompare(a.blockName, b.blockName));
        case "CompanyName":
          return dir * (naturalCompare(a.companyName, b.companyName) || naturalCompare(a.projectName, b.projectName));
        case "TypeName":
          return dir * (naturalCompare(a.typeName, b.typeName) || naturalCompare(a.blockName, b.blockName));
        case "UnitCount":
          return dir * (a.unitCount - b.unitCount);
        case "ParkingSlotCount":
          return dir * (a.parkingSlotCount - b.parkingSlotCount);
        case "SpecCount":
          return dir * ((a.specCount - b.specCount) || (a.specUnitTypeCount - b.specUnitTypeCount));
        case "IsActive":
          return dir * (Number(a.isActive) - Number(b.isActive));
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

  // Portfolio view groups by Project
  const portfolioGroups = useMemo(() => {
    const map = new Map<string, { projectId: string; projectName: string; companyName: string; typeName: string; blocks: BlockRow[]; unitTotal: number }>();
    for (const b of sorted) {
      let grp = map.get(b.projectId);
      if (!grp) {
        grp = {
          projectId: b.projectId,
          projectName: b.projectName || "Unassigned Project",
          companyName: b.companyName,
          typeName: b.typeName,
          blocks: [],
          unitTotal: 0,
        };
        map.set(b.projectId, grp);
      }
      grp.blocks.push(b);
      grp.unitTotal += b.unitCount;
    }
    return Array.from(map.values()).sort((a, b) => naturalCompare(a.projectName, b.projectName));
  }, [sorted]);

  const hasFilters = companyFilter !== ALL || projectFilter !== ALL || typeFilter !== ALL || statusTab !== "all" || search.trim().length > 0;
  const clearFilters = () => {
    setCompanyFilter(ALL);
    setProjectFilter(ALL);
    setTypeFilter(ALL);
    setStatusTab("all");
    setSearch("");
    setPage(1);
  };

  const invalidateAll = useCallback(async () => {
    const keys = [
      ["block-master"],
      ["block-inspector"],
      ["block-unit-type-specs"],
      ["unit-master"],
      ["unit-master-blocks"],
      ["unit-master-block-plan-tags"],
      ["parking-master"],
      ["parking-master-blocks"],
      ["parking-slot-master"],
      ["parking-slot-master-blocks"],
      ["crm-auto-project-setup-status"],
      ["auto-setup-kinds"],
      ["crm-unit-matrix"],
      ["crm-parking-matrix"],
      ["plot-master"],
      ["plot-blocks"],
    ];
    await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  }, [queryClient]);

  const openCreate = (presetProjectId = "") => {
    setWsMode("create");
    setWsBlockId(null);
    setWsDefaultProjectId(presetProjectId || (projectFilter !== ALL ? projectFilter : ""));
    setWsTab("overview");
    setWsOpen(true);
  };

  const openWorkspace = useCallback((row: BlockRow, initialTab: WorkspaceTab = "overview") => {
    setWsMode("edit");
    setWsBlockId(row.id);
    setWsDefaultProjectId("");
    setWsTab(initialTab);
    setWsOpen(true);
  }, []);

  const handleToggleStatus = useCallback(async (row: BlockRow) => {
    const next = !row.isActive;
    try {
      await toggleBlockStatus(row.id, next);
      toast.success(`${row.blockName} ${next ? "activated" : "deactivated"}`);
      await invalidateAll();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Failed to update status");
    }
  }, [invalidateAll]);

  const handleDelete = useCallback(async (row: BlockRow) => {
    const lock = deleteLockReason(row);
    if (lock) {
      toast.warning(`Cannot delete ${row.blockName}: ${lock}.`);
      return;
    }
    const ok = await ask.confirm(
      `Permanently delete block "${row.blockName}" in ${row.projectName}? Any block-level layout overrides will also be removed.`,
      { okLabel: "Delete block", danger: true },
    );
    if (!ok) return;
    try {
      await deleteBlock(row.id);
      toast.success(`Block "${row.blockName}" deleted`);
      setSelected((prev) => {
        if (!prev.has(row.id)) return prev;
        const next = new Map(prev);
        next.delete(row.id);
        return next;
      });
      setWsOpen(false);
      await invalidateAll();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Couldn't delete block");
    }
  }, [ask, invalidateAll]);

  const handleBulkStatus = async (targetActive: boolean) => {
    const rows = Array.from(selected.values()).filter((r) => r.isActive !== targetActive);
    if (rows.length === 0) {
      toast.info(`All selected blocks are already ${targetActive ? "active" : "inactive"}.`);
      return;
    }
    const ok = await ask.confirm(
      `${targetActive ? "Activate" : "Deactivate"} ${rows.length} selected block${rows.length === 1 ? "" : "s"}?`,
      { okLabel: targetActive ? "Activate" : "Deactivate" },
    );
    if (!ok) return;
    setBulkBusy(true);
    try {
      const res = await bulkToggleBlockStatus(
        rows.map((r) => r.id),
        targetActive,
      );
      toast.success(
        res.message || `${rows.length} block${rows.length === 1 ? "" : "s"} ${targetActive ? "activated" : "deactivated"}`,
      );
      setSelected(new Map());
      await invalidateAll();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Bulk status update failed");
    } finally {
      setBulkBusy(false);
    }
  };

  const cols: GridCol<BlockRow>[] = useMemo(
    () => [
      {
        id: "block",
        label: "Block",
        sortKey: "BlockName",
        locked: true,
        csv: (r) => r.blockName,
        cell: (r) => {
          const lock = r.lockBookingNo || r.lockHoldId != null;
          return (
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-semibold text-foreground truncate">{r.blockName}</span>
              {lock && (
                <span
                  title={r.lockBookingNo ? `Booked (${r.lockBookingNo})` : "Hold active"}
                  className="inline-flex items-center text-amber-600 dark:text-amber-400 shrink-0"
                >
                  <Lock size={12} />
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: "project",
        label: "Project",
        sortKey: "ProjectName",
        csv: (r) => r.projectName,
        cell: (r) => <span className="font-medium text-foreground">{r.projectName || "—"}</span>,
      },
      {
        id: "company",
        label: "Company",
        sortKey: "CompanyName",
        hiddenByDefault: false,
        csv: (r) => r.companyName,
        cell: (r) => <span className="text-muted-foreground">{r.companyName || "—"}</span>,
      },
      {
        id: "type",
        label: "Type",
        sortKey: "TypeName",
        csv: (r) => (r.typeName ? `${r.typeName}${r.hasOwnType ? " (Own)" : ""}` : "Not set"),
        cell: (r) =>
          r.typeName ? (
            <span className="inline-flex items-center gap-1 text-xs">
              <span>{r.typeName}</span>
              {r.hasOwnType && (
                <span className="text-[0.6875rem] px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium">
                  Own
                </span>
              )}
            </span>
          ) : (
            <span className="text-muted-foreground">Not set</span>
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
                className="text-xs text-muted-foreground truncate block max-w-[230px]"
                title={r.inheritedPlanNames ? `Inherited from project: ${r.inheritedPlanNames}` : "Inherits global active payment plans"}
              >
                {r.inheritedPlanNames ? `Inherited: ${r.inheritedPlanNames}` : "Inherited (global active)"}
              </span>
            );
          }
          const names = r.paymentPlanNames.split(",").map((s) => s.trim()).filter(Boolean);
          return (
            <div className="flex items-center gap-1 flex-wrap max-w-[240px]">
              {names.slice(0, 2).map((n) => (
                <span key={n} className="inline-flex items-center h-5 px-1.5 rounded border border-border bg-muted/50 text-[0.6875rem] text-foreground truncate max-w-[110px]">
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
        id: "units",
        label: "Units & Status",
        sortKey: "UnitCount",
        align: "right",
        csv: (r) => r.unitCount,
        cell: (r) => (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openWorkspace(r, "inventory");
            }}
            className="text-right hover:opacity-80 transition-opacity ml-auto block"
            title="Inspect live units, bookings & sync health"
          >
            <span className={cn(NUM, "font-medium text-foreground block")}>
              {r.unitCount.toLocaleString("en-IN")}
            </span>
            {r.unitCount > 0 && (
              <span className={cn(NUM, "text-[0.6875rem] text-muted-foreground block whitespace-nowrap")}>
                <span className="text-emerald-600 dark:text-emerald-400">{r.availableUnits}</span> avail ·{" "}
                <span className="text-sky-600 dark:text-sky-400">{r.bookedUnits}</span> bkd
                {r.heldUnits > 0 ? ` · ${r.heldUnits} hold` : ""}
              </span>
            )}
          </button>
        ),
      },
      {
        id: "parking",
        label: "Parking",
        sortKey: "ParkingSlotCount",
        align: "right",
        csv: (r) => r.parkingSlotCount,
        cell: (r) => (
          <div className="text-right">
            <span className={cn(NUM, "block")}>{r.parkingSlotCount.toLocaleString("en-IN")}</span>
            {r.parkingSlotCount > 0 && (
              <span className={cn(NUM, "text-[0.6875rem] text-muted-foreground block whitespace-nowrap")}>
                {r.allottedParkingCount} allotted · {r.floorCount} fl
              </span>
            )}
          </div>
        ),
      },
      {
        id: "specs",
        label: "RERA Specs",
        sortKey: "SpecCount",
        csv: (r) => specBadge(r).text,
        cell: (r) => {
          const b = specBadge(r);
          return (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openWorkspace(r, "specs");
              }}
              className="hover:opacity-80 transition-opacity"
              title="Open RERA unit type specs"
            >
              <GridToneMark text={b.text} tone={b.tone} />
            </button>
          );
        },
      },
      {
        id: "status",
        label: "Status",
        sortKey: "IsActive",
        csv: (r) => (r.isActive ? "Active" : "Inactive"),
        cell: (r) => (
          <GridToneMark text={r.isActive ? "Active" : "Inactive"} tone={r.isActive ? "done" : "draft"} />
        ),
      },
      {
        id: "actions",
        label: "Actions",
        locked: true,
        cell: (r) => {
          const lock = deleteLockReason(r);
          return (
            <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => openWorkspace(r, "specs")}
                className={cn(GRID_KEY, "h-7 px-2")}
                title="Configure RERA unit type specs"
              >
                <Layers size={12} /> <span className="hidden xl:inline">Specs</span>
              </button>
              {rights.canEdit && (
                <button
                  type="button"
                  onClick={() => openWorkspace(r, "overview")}
                  className={cn(GRID_KEY, "h-7 w-7 p-0")}
                  title="Edit block"
                  aria-label={`Edit ${r.blockName}`}
                >
                  <Pencil size={12} />
                </button>
              )}
              <CrmRowMenu
                items={[
                  {
                    label: "Open Workspace",
                    icon: Pencil,
                    onClick: () => openWorkspace(r, "overview"),
                  },
                  {
                    label: "Configure RERA Specs",
                    icon: Layers,
                    onClick: () => openWorkspace(r, "specs"),
                  },
                  {
                    label: "Inventory & Sync Health",
                    icon: Activity,
                    onClick: () => openWorkspace(r, "inventory"),
                  },
                  {
                    label: "Open Auto Project Setup",
                    icon: ExternalLink,
                    onClick: () => navigate("/crm/setup/auto-project-setup"),
                  },
                  {
                    label: "Open Unit Master",
                    icon: ExternalLink,
                    onClick: () => navigate("/crm/setup/unit-master"),
                  },
                  {
                    label: "Print Block Card",
                    icon: Printer,
                    onClick: () => printBlockCard(r),
                  },
                  {
                    heading: "Status & Danger",
                  },
                  {
                    label: r.isActive ? "Deactivate Block" : "Activate Block",
                    icon: Power,
                    hidden: !rights.canEdit,
                    onClick: () => { void handleToggleStatus(r); },
                  },
                  {
                    label: lock ? `Delete Locked (${lock})` : "Delete Block",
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
  const wsBlock = useMemo(() => blocks.find((b) => b.id === wsBlockId) ?? null, [blocks, wsBlockId]);

  const handleSort = (key: string) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const applySavedView = (v: GridSavedView) => {
    setStatusTab((v.status as BlockStatusTab) || "all");
    setSearch(v.search || "");
    setCompanyFilter((v.extra?.companyFilter as string) || ALL);
    setProjectFilter((v.extra?.projectFilter as string) || ALL);
    setTypeFilter((v.extra?.typeFilter as string) || ALL);
    setSort(v.sort || { key: "ProjectName", dir: "asc" });
    setPageSize(v.pageSize || GRID_PAGE_SIZES[0]);
    setPage(1);
  };

  const pct = (part: number) => (stats.total > 0 ? Math.round((part / stats.total) * 100) : 0);

  return (
    <div className="space-y-4">
      <Breadcrumbs items={["Dashboard", "Follow-Up", "Setup", "Block Master"]} />

      <CrmAppPage
        icon={Building2}
        section="CRM · Setup"
        title="Block Master"
        subtitle="Manage project towers & blocks, payment plan cascade tags, and block-level RERA unit type area specifications."
        actions={
          <>
            <button
              type="button"
              onClick={() => refetch()}
              disabled={isFetching}
              className={GRID_BTN}
              title="Refresh blocks"
            >
              <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            {rights.canExport && sorted.length > 0 && (
              <button
                type="button"
                onClick={() => exportGrid(sorted, cols, "block-master")}
                className={GRID_BTN}
              >
                <Download size={13} /> Export CSV
              </button>
            )}
            {rights.canCreate && (
              <button type="button" onClick={() => openCreate()} className={GRID_BTN_BRAND}>
                <Plus size={14} /> New Block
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
              <span className="text-xs font-medium text-muted-foreground">Total Blocks</span>
              <span className="h-7 w-7 rounded-lg bg-muted flex items-center justify-center text-foreground/80">
                <Building2 size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.total.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                Across {stats.projectsCount.toLocaleString("en-IN")} project{stats.projectsCount === 1 ? "" : "s"}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => { setStatusTab(statusTab === "active" ? "all" : "active"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-emerald-500/50",
              statusTab === "active" ? "border-emerald-500 ring-1 ring-emerald-500/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Active</span>
              <span className="h-7 w-7 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 size={14} />
              </span>
            </div>
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <span className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                  {isLoading ? "…" : stats.active.toLocaleString("en-IN")}
                </span>
                <span className={cn("text-xs font-semibold text-emerald-600 dark:text-emerald-400", NUM)}>
                  {pct(stats.active)}%
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full rounded-full bg-muted overflow-hidden">
                <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${pct(stats.active)}%` }} />
              </div>
            </div>
          </button>

          <div className="rounded-xl border border-border bg-card p-4 shadow-sm flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Inventory</span>
              <span className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <Home size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.totalUnits.toLocaleString("en-IN")}
              </div>
              <p className={cn("mt-1 text-xs text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5", NUM)}>
                <span className="text-emerald-600 dark:text-emerald-400">
                  {stats.availableUnits.toLocaleString("en-IN")} avail
                </span>
                <span>· {stats.bookedUnits.toLocaleString("en-IN")} bkd</span>
                <span className="inline-flex items-center gap-1">
                  · <Car size={11} /> {stats.totalParking.toLocaleString("en-IN")}
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => { setStatusTab(statusTab === "specs_pending" ? "all" : "specs_pending"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-sky-500/50",
              statusTab === "specs_pending" ? "border-sky-500 ring-1 ring-sky-500/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">RERA Specs Pending</span>
              <span className="h-7 w-7 rounded-lg bg-sky-500/10 flex items-center justify-center text-sky-600 dark:text-sky-400">
                <Layers size={14} />
              </span>
            </div>
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <span className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                  {isLoading ? "…" : stats.specsPending.toLocaleString("en-IN")}
                </span>
                <span className={cn("text-xs text-muted-foreground", NUM)}>
                  {stats.specsReady} complete
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Click to filter pending blocks</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => { setStatusTab(statusTab === "locked" ? "all" : "locked"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-amber-500/50 col-span-2 lg:col-span-1",
              statusTab === "locked" ? "border-amber-500 ring-1 ring-amber-500/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Inventory Locked</span>
              <span className="h-7 w-7 rounded-lg bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400">
                <Lock size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.locked.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Has units/slots — delete protected</p>
            </div>
          </button>
        </div>

        {/* Main Workspace Card */}
        <section className={cn(GRID_CARD, "overflow-hidden")}>
          <GridTabs
            label="Filter blocks by status"
            active={statusTab}
            onChange={(next) => { setStatusTab(next); setPage(1); }}
            tabs={[
              { key: "all", label: "All Blocks", count: stats.total },
              { key: "active", label: "Active", count: stats.active },
              { key: "inactive", label: "Inactive", count: stats.inactive },
              { key: "specs_pending", label: "Specs Pending", count: stats.specsPending },
              { key: "locked", label: "Locked", count: stats.locked },
            ]}
            end={
              <div className="py-1.5">
                <GridSegment<"grid" | "portfolio">
                  label="Layout view mode"
                  value={viewMode}
                  onChange={setViewMode}
                  options={[
                    { key: "grid", label: "Table", icon: List },
                    { key: "portfolio", label: "Portfolio", icon: LayoutGrid },
                  ]}
                />
              </div>
            }
          />

          {/* Filters & View Tools */}
          <div className="p-3 border-b border-border flex flex-wrap items-center gap-2">
            <GridSearch
              value={search}
              onChange={(v) => { setSearch(v); setPage(1); }}
              placeholder="Search block, project, company, plans…"
            />

            <select
              aria-label="Filter by Company"
              value={companyFilter}
              onChange={(e) => {
                const next = e.target.value;
                setCompanyFilter(next);
                setProjectFilter(ALL);
                setPage(1);
              }}
              className={cn(GRID_INPUT, "w-full sm:w-44")}
            >
              <option value={ALL}>All Companies</option>
              {companies.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by Project"
              value={projectFilter}
              onChange={(e) => { setProjectFilter(e.target.value); setPage(1); }}
              className={cn(GRID_INPUT, "w-full sm:w-48")}
            >
              <option value={ALL}>All Projects</option>
              {projectOptions.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                </option>
              ))}
            </select>

            {typeOptions.length > 0 && (
              <select
                aria-label="Filter by Type"
                value={typeFilter}
                onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
                className={cn(GRID_INPUT, "w-full sm:w-40")}
              >
                <option value={ALL}>All Types</option>
                {typeOptions.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            )}

            {hasFilters && (
              <button type="button" onClick={clearFilters} className={cn(GRID_BTN, "text-muted-foreground")}>
                Reset filters
              </button>
            )}

            <div className="ml-auto flex items-center gap-2">
              <span className="hidden xl:inline text-xs text-muted-foreground">
                {gridListMeta(sorted.length, cols, sort, hasFilters)}
              </span>
              <GridSavedViews
                storageKey={VIEWS_KEY}
                current={{
                  status: statusTab,
                  search,
                  cpb: { companyId: companyFilter === ALL ? "" : companyFilter, projectId: projectFilter === ALL ? "" : projectFilter, blockId: "" },
                  sort,
                  pageSize,
                  extra: { companyFilter, projectFilter, typeFilter },
                }}
                onApply={applySavedView}
              />
              {viewMode === "grid" && (
                <GridColumnChooser cols={cols} prefs={prefs} onChange={setPrefs} />
              )}
            </div>
          </div>

          {viewMode === "grid" && selected.size > 0 && (
            <GridBulkBar count={selected.size} onClear={() => setSelected(new Map())}>
              {rights.canEdit && (
                <>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkStatus(true)}
                    className={cn(GRID_KEY, "h-7 px-2.5")}
                  >
                    Activate
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkStatus(false)}
                    className={cn(GRID_KEY, "h-7 px-2.5")}
                  >
                    Deactivate
                  </button>
                </>
              )}
              {rights.canExport && (
                <button
                  type="button"
                  onClick={() => exportGrid(Array.from(selected.values()), cols, "block-master-selected")}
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
              activeKey={wsOpen ? wsBlockId : null}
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
                    {hasFilters ? "No blocks match your current filters" : "No blocks created yet"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {hasFilters
                      ? "Try clearing filters or choosing another company/project."
                      : "Create your first project tower or block to tag payment plans and RERA unit specs."}
                  </p>
                  {rights.canCreate && !hasFilters && (
                    <button type="button" onClick={() => openCreate()} className={cn(GRID_BTN_BRAND, "mt-1")}>
                      <Plus size={13} /> New Block
                    </button>
                  )}
                </div>
              }
              mobileCardRenderer={(r) => {
                const sb = specBadge(r);
                const lock = deleteLockReason(r);
                return (
                  <div
                    onClick={() => openWorkspace(r, "overview")}
                    className={cn(
                      "rounded-lg border border-border border-l-[3px] bg-card p-3.5 space-y-2.5 cursor-pointer hover:bg-primary/[0.03]",
                      blockAccentStripe(r),
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs text-muted-foreground truncate">
                          {r.companyName ? `${r.companyName} · ` : ""}{r.projectName}
                        </div>
                        <div className="font-semibold text-sm text-foreground flex items-center gap-1.5">
                          <span>{r.blockName}</span>
                          {lock && <Lock size={12} className="text-amber-500 shrink-0" />}
                        </div>
                      </div>
                      <GridToneMark text={r.isActive ? "Active" : "Inactive"} tone={r.isActive ? "done" : "draft"} />
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className={NUM}>
                        {r.unitCount} units ({r.availableUnits} avail · {r.bookedUnits} bkd)
                      </span>
                      <span>·</span>
                      <span className={NUM}>{r.parkingSlotCount} parking</span>
                      <span>·</span>
                      <GridToneMark text={sb.text} tone={sb.tone} />
                    </div>
                    <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-border/60" onClick={(e) => e.stopPropagation()}>
                      <button type="button" onClick={() => openWorkspace(r, "inventory")} className={cn(GRID_KEY, "h-7 px-2.5")}>
                        <Activity size={12} /> Inspect
                      </button>
                      <button type="button" onClick={() => openWorkspace(r, "specs")} className={cn(GRID_KEY, "h-7 px-2.5")}>
                        <Layers size={12} /> Specs
                      </button>
                      {rights.canEdit && (
                        <button type="button" onClick={() => openWorkspace(r, "overview")} className={cn(GRID_KEY, "h-7 px-2.5")}>
                          <Pencil size={12} /> Edit
                        </button>
                      )}
                    </div>
                  </div>
                );
              }}
            />
          ) : (
            <div className="p-4 space-y-6">
              {isLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="h-44 rounded-lg border border-border bg-muted/40 animate-pulse" />
                  ))}
                </div>
              ) : error ? (
                <div className="py-12 text-center text-sm text-destructive">
                  {(error as Error).message}{" "}
                  <button type="button" onClick={() => refetch()} className="underline ml-1">Retry</button>
                </div>
              ) : portfolioGroups.length === 0 ? (
                <div className="py-12 text-center space-y-2">
                  <p className="text-sm font-medium text-foreground">
                    {hasFilters ? "No blocks match your filters" : "No blocks configured yet"}
                  </p>
                  {rights.canCreate && (
                    <button type="button" onClick={() => openCreate()} className={GRID_BTN_BRAND}>
                      <Plus size={13} /> New Block
                    </button>
                  )}
                </div>
              ) : (
                portfolioGroups.map((grp) => (
                  <div key={grp.projectId} className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <h3 className="text-sm font-bold text-foreground truncate">{grp.projectName}</h3>
                        {grp.companyName && (
                          <span className="text-xs text-muted-foreground">· {grp.companyName}</span>
                        )}
                        <span className={cn("text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground", NUM)}>
                          {grp.blocks.length} block{grp.blocks.length === 1 ? "" : "s"} · {grp.unitTotal.toLocaleString("en-IN")} units
                        </span>
                      </div>
                      {rights.canCreate && (
                        <button
                          type="button"
                          onClick={() => openCreate(grp.projectId)}
                          className={cn(GRID_KEY, "h-7 px-2.5")}
                        >
                          <Plus size={12} /> Add block
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                      {grp.blocks.map((r) => {
                        const sb = specBadge(r);
                        const lock = deleteLockReason(r);
                        const planList = r.paymentPlanNames
                          ? r.paymentPlanNames.split(",").map((s) => s.trim()).filter(Boolean)
                          : [];

                        return (
                          <div
                            key={r.id}
                            onClick={() => openWorkspace(r, "overview")}
                            className={cn(
                              "group rounded-lg border border-border border-l-[3px] bg-card p-4 flex flex-col justify-between gap-3 cursor-pointer transition-all hover:border-primary/40 hover:shadow-sm",
                              blockAccentStripe(r),
                            )}
                          >
                            <div className="space-y-2.5">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <h4 className="font-semibold text-sm text-foreground truncate">{r.blockName}</h4>
                                    {lock && (
                                      <span title={`Delete locked: ${lock}`} className="text-amber-500 shrink-0">
                                        <Lock size={12} />
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {r.typeName ? `${r.typeName}${r.hasOwnType ? " (Own)" : ""}` : "Type not set"}
                                  </p>
                                </div>
                                <GridToneMark
                                  text={r.isActive ? "Active" : "Inactive"}
                                  tone={r.isActive ? "done" : "draft"}
                                />
                              </div>

                              {/* Payment plans preview */}
                              <div className="flex flex-wrap items-center gap-1">
                                {planList.length === 0 ? (
                                  <span
                                    className="text-[0.6875rem] text-muted-foreground truncate max-w-full"
                                    title={r.inheritedPlanNames ? `Inherited from project: ${r.inheritedPlanNames}` : undefined}
                                  >
                                    {r.inheritedPlanNames ? `Inherited: ${r.inheritedPlanNames}` : "Plans: Inherited (global active)"}
                                  </span>
                                ) : (
                                  <>
                                    {planList.slice(0, 3).map((pn) => (
                                      <span
                                        key={pn}
                                        className="inline-flex items-center h-5 px-1.5 rounded border border-border bg-muted/40 text-[0.6875rem] text-foreground truncate max-w-[140px]"
                                      >
                                        {pn}
                                      </span>
                                    ))}
                                    {planList.length > 3 && (
                                      <span className="text-[0.6875rem] text-muted-foreground">+{planList.length - 3}</span>
                                    )}
                                  </>
                                )}
                              </div>

                              {/* Inventory availability bar */}
                              {r.unitCount > 0 && (
                                <div className="space-y-1">
                                  <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden flex">
                                    {r.availableUnits > 0 && (
                                      <div
                                        style={{ width: `${(r.availableUnits / r.unitCount) * 100}%` }}
                                        className="bg-emerald-500 h-full"
                                      />
                                    )}
                                    {r.bookedUnits > 0 && (
                                      <div
                                        style={{ width: `${(r.bookedUnits / r.unitCount) * 100}%` }}
                                        className="bg-sky-500 h-full"
                                      />
                                    )}
                                    {r.heldUnits > 0 && (
                                      <div
                                        style={{ width: `${(r.heldUnits / r.unitCount) * 100}%` }}
                                        className="bg-amber-500 h-full"
                                      />
                                    )}
                                  </div>
                                  <div className={cn("text-[0.6875rem] text-muted-foreground flex items-center justify-between", NUM)}>
                                    <span>
                                      {r.availableUnits} avail · {r.bookedUnits} booked{r.heldUnits > 0 ? ` · ${r.heldUnits} hold` : ""}
                                    </span>
                                    <span>{r.floorCount} fl</span>
                                  </div>
                                </div>
                              )}
                            </div>

                            <div
                              className="pt-2.5 border-t border-border/70 flex flex-wrap items-center justify-between gap-2"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
                                <button
                                  type="button"
                                  onClick={() => openWorkspace(r, "inventory")}
                                  className={cn("inline-flex items-center gap-1 hover:text-foreground transition-colors", NUM)}
                                  title="Inspect live units & sync health"
                                >
                                  <Home size={11} /> {r.unitCount}
                                </button>
                                <span className={cn("inline-flex items-center gap-1", NUM)}>
                                  <Car size={11} /> {r.parkingSlotCount}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => openWorkspace(r, "specs")}
                                  className="hover:opacity-80"
                                >
                                  <GridToneMark text={sb.text} tone={sb.tone} />
                                </button>
                              </div>

                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => openWorkspace(r, "specs")}
                                  className={cn(GRID_KEY, "h-7 px-2")}
                                  title="Configure RERA Specs"
                                >
                                  <Layers size={12} /> Specs
                                </button>
                                {rights.canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => openWorkspace(r, "overview")}
                                    className={cn(GRID_KEY, "h-7 w-7 p-0")}
                                    title="Edit Block"
                                  >
                                    <Pencil size={12} />
                                  </button>
                                )}
                                <CrmRowMenu
                                  items={[
                                    { label: "Inventory & Sync Health", icon: Activity, onClick: () => openWorkspace(r, "inventory") },
                                    { label: "Open Auto Project Setup", icon: ExternalLink, onClick: () => navigate("/crm/setup/auto-project-setup") },
                                    { label: "Open Unit Master", icon: ExternalLink, onClick: () => navigate("/crm/setup/unit-master") },
                                    { label: "Print Block Card", icon: Printer, onClick: () => printBlockCard(r) },
                                    {
                                      label: r.isActive ? "Deactivate" : "Activate",
                                      icon: Power,
                                      hidden: !rights.canEdit,
                                      onClick: () => { void handleToggleStatus(r); },
                                    },
                                    {
                                      label: lock ? `Locked (${lock})` : "Delete",
                                      icon: Trash2,
                                      danger: true,
                                      hidden: !rights.canDelete,
                                      onClick: () => { void handleDelete(r); },
                                    },
                                  ]}
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </section>
      </CrmAppPage>

      <BlockWorkspaceDialog
        open={wsOpen}
        onOpenChange={setWsOpen}
        mode={wsMode}
        initialTab={wsTab}
        block={wsBlock}
        allBlocks={blocks}
        companies={companies}
        projects={projectsList}
        projectTypes={projectTypes}
        paymentPlans={allPaymentPlans}
        defaultCompanyId={companyFilter !== ALL ? companyFilter : ""}
        defaultProjectId={wsDefaultProjectId}
        canEdit={rights.canEdit}
        canDelete={rights.canDelete}
        onSaved={invalidateAll}
        onSwitchBlock={(nextId) => setWsBlockId(nextId)}
        onRequestDelete={(b) => { void handleDelete(b); }}
      />
    </div>
  );
};

export default BlockMaster;
