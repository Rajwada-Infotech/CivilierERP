import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  Activity,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  Layers,
  List,
  ListChecks,
  Lock,
  Map as MapIcon,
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
import { translateError } from "@/lib/translateError";
import { cn, naturalCompare } from "@/lib/utils";
import {
  ALL,
  MilestoneBar,
  bulkTogglePlanStatus,
  companiesOf,
  deleteBlockerReason,
  deletePlan,
  fetchAllPlans,
  fetchCompanyProjectDropdown,
  inr,
  normalizePlans,
  printPaymentMasterSchedule,
  printPlanCard,
  togglePlanStatus,
  type PlanRow,
  type PlanStatusTab,
} from "./paymentPlans/config";
import { PlanFormDialog, type PlanFormTarget } from "./paymentPlans/PlanFormDialog";
import { PlanPreviewDialog } from "./paymentPlans/PlanPreviewDialog";
import { PlanHierarchyMap } from "./paymentPlans/PlanHierarchyMap";
import {
  fetchMilestones,
  normalizeMilestones,
  type MilestoneRow,
} from "./milestoneMaster/config";
import { MilestoneCatalogDialog } from "./milestoneMaster/MilestoneCatalogDialog";

const COLS_KEY = "crm-payment-plans-cols-v2";
const VIEWS_KEY = "crm-payment-plans-views-v2";
const NUM = "tabular-nums";

const CrmPaymentPlans: React.FC = () => {
  const qc = useQueryClient();
  const ask = useSheetAsk();
  const [searchParams, setSearchParams] = useSearchParams();

  const planRights = usePageRights("crm-payment-plans");
  const msRights = usePageRights("crm-milestone-master");
  const canCreatePlan = planRights.canCreate;
  const canEditPlan = planRights.canEdit;
  const canDeletePlan = planRights.canDelete;
  const canCreateMs = msRights.canCreate || planRights.canCreate;
  const canEditMs = msRights.canEdit || planRights.canEdit;
  const canDeleteMs = msRights.canDelete || planRights.canDelete;

  const [viewMode, setViewMode] = useState<"map" | "grid">("map");
  const [catalogOpen, setCatalogOpen] = useState(() => searchParams.get("tab") === "milestones");

  useEffect(() => {
    if (searchParams.get("tab") === "milestones") {
      setCatalogOpen(true);
      const sp = new URLSearchParams(searchParams);
      sp.delete("tab");
      setSearchParams(sp, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  // Dialog states
  const [formTarget, setFormTarget] = useState<PlanFormTarget>(null);
  const [previewPlanId, setPreviewPlanId] = useState<number | null>(null);
  const [previewTab, setPreviewTab] = useState<"schedule" | "cascade">("schedule");
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Filters & Pagination
  const [companyFilter, setCompanyFilter] = useState<string>(ALL);
  const [projectFilter, setProjectFilter] = useState<string>(ALL);
  const [statusTab, setStatusTab] = useState<PlanStatusTab>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<CrmSort>({ key: "PlanName", dir: "asc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(GRID_PAGE_SIZES[0]);
  const [selectedPlans, setSelectedPlans] = useState<Map<string | number, PlanRow>>(new Map());

  // Queries
  const {
    data: rawPlans = [],
    isLoading: plansLoading,
    isFetching: plansFetching,
    error: plansError,
    refetch: refetchPlans,
  } = useQuery({
    queryKey: ["crm-payment-plans"],
    queryFn: fetchAllPlans,
    staleTime: 30_000,
  });

  const {
    data: rawMilestones = [],
    isFetching: msFetching,
    isError: milestonesFailed,
    refetch: refetchMilestones,
  } = useQuery({
    queryKey: ["crm-milestone-master"],
    queryFn: fetchMilestones,
    staleTime: 60_000,
  });

  const { data: dropdownData } = useQuery({
    queryKey: ["business-dropdown"],
    queryFn: fetchCompanyProjectDropdown,
    staleTime: 5 * 60_000,
  });

  const companies = useMemo(() => dropdownData?.companies ?? [], [dropdownData]);
  const projects = useMemo(() => dropdownData?.projects ?? [], [dropdownData]);

  const plans = useMemo(() => normalizePlans(rawPlans, projects), [rawPlans, projects]);
  const milestones = useMemo(() => normalizeMilestones(rawMilestones), [rawMilestones]);

  const invalidateAll = useCallback(async () => {
    const keys = [
      ["crm-payment-plans"],
      ["crm-payment-plans-inspector"],
      ["crm-milestone-master"],
      ["crm-milestone-inspector"],
      ["unit-master-payment-plans"],
      ["unit-master-all-plans"],
      ["block-master-payment-plans"],
      ["crm-auto-project-setup-status"],
    ];
    await Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })));
  }, [qc]);

  useLiveData("any", () => {
    void invalidateAll();
  });

  const filterProjects = useMemo(() => {
    const list = companyFilter === ALL ? projects : projects.filter((p) => companiesOf(p).includes(companyFilter));
    return [...list].sort((a, b) => naturalCompare(a.name, b.name));
  }, [projects, companyFilter]);

  // Scoped & Filtered Plans
  const scopedPlans = useMemo(() => {
    const term = search.trim().toLowerCase();
    return plans.filter((p) => {
      if (companyFilter !== ALL) {
        if (!p.isTagged) return false;
        const companyProjectIds = new Set(filterProjects.map((pr) => String(pr.id)));
        if (!p.projectIds.some((pid) => companyProjectIds.has(pid))) return false;
      }
      if (projectFilter !== ALL) {
        if (!p.projectIds.includes(projectFilter)) return false;
      }
      if (term) {
        const hay = [
          p.planName,
          p.description,
          p.taggedProjects.map((tp) => tp.ProjectName).join(" "),
          p.milestones.map((m) => m.name).join(" "),
        ];
        if (!hay.some((v) => String(v || "").toLowerCase().includes(term))) return false;
      }
      return true;
    });
  }, [plans, companyFilter, projectFilter, filterProjects, search]);

  const filteredPlans = useMemo(() => {
    return scopedPlans.filter((p) => {
      if (statusTab === "active" && !p.isActive) return false;
      if (statusTab === "inactive" && p.isActive) return false;
      if (statusTab === "tagged" && !p.isTagged) return false;
      if (statusTab === "fallback" && p.isTagged) return false;
      if (statusTab === "unbalanced" && p.isBalanced) return false;
      return true;
    });
  }, [scopedPlans, statusTab]);

  const sortedPlans = useMemo(() => {
    const dir = sort.dir === "desc" ? -1 : 1;
    return [...filteredPlans].sort((a, b) => {
      switch (sort.key) {
        case "PlanName":
          return naturalCompare(a.planName, b.planName) * dir;
        case "BookingAmount":
          return (a.bookingAmount - b.bookingAmount) * dir;
        case "TotalPercent":
          return (a.totalPercent - b.totalPercent) * dir;
        case "ProjectCount":
          return (a.taggedProjects.length - b.taggedProjects.length) * dir;
        case "BookingCount":
          return (a.activeBookingCount - b.activeBookingCount) * dir;
        case "IsActive":
          return (Number(a.isActive) - Number(b.isActive)) * dir;
        default:
          return 0;
      }
    });
  }, [filteredPlans, sort]);

  // Unified Stats
  const stats = useMemo(() => {
    const total = scopedPlans.length;
    const active = scopedPlans.filter((p) => p.isActive).length;
    const inactive = total - active;
    const tagged = scopedPlans.filter((p) => p.isTagged).length;
    const global = scopedPlans.filter((p) => !p.isTagged).length;
    const balanced = scopedPlans.filter((p) => p.isBalanced).length;
    const unbalanced = total - balanced;
    const inUse = scopedPlans.filter((p) => p.activeBookingCount > 0).length;
    return { total, active, inactive, tagged, global, balanced, unbalanced, inUse };
  }, [scopedPlans]);

  const totalPages = Math.max(1, Math.ceil(sortedPlans.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedPlans = useMemo(
    () => sortedPlans.slice((safePage - 1) * pageSize, safePage * pageSize),
    [sortedPlans, safePage, pageSize],
  );

  // Plan Actions
  const openPreview = useCallback((id: number, tab: "schedule" | "cascade" = "schedule") => {
    setPreviewPlanId(id);
    setPreviewTab(tab);
  }, []);

  const previewPlan = useMemo(
    () => (previewPlanId != null ? plans.find((p) => p.id === previewPlanId) ?? null : null),
    [plans, previewPlanId],
  );

  const handleTogglePlanStatus = useCallback(
    async (p: PlanRow) => {
      try {
        const res = await togglePlanStatus(p.id, !p.isActive);
        toast.success(res.message || `${p.planName} ${!p.isActive ? "activated" : "deactivated"}`);
        await invalidateAll();
      } catch (e) {
        toast.error(translateError(e));
      }
    },
    [invalidateAll],
  );

  const handleDeletePlan = useCallback(
    async (p: PlanRow) => {
      const reason = deleteBlockerReason(p);
      if (reason) {
        toast.warning(`Cannot delete ${p.planName}: ${reason}.`);
        return;
      }
      const ok = await ask.confirm(
        `Delete payment plan "${p.planName}"? This removes its milestone schedule and project/block/unit tags.`,
        { okLabel: "Delete plan", danger: true },
      );
      if (!ok) return;
      setDeletingId(p.id);
      try {
        await deletePlan(p.id);
        toast.success(`Payment plan "${p.planName}" deleted`);
        setSelectedPlans((prev) => {
          if (!prev.has(p.id)) return prev;
          const next = new Map(prev);
          next.delete(p.id);
          return next;
        });
        await invalidateAll();
      } catch (e) {
        toast.error(translateError(e));
      } finally {
        setDeletingId(null);
      }
    },
    [ask, invalidateAll],
  );

  const handleBulkPlanStatus = async (targetActive: boolean) => {
    const targets = Array.from(selectedPlans.values()).filter((p) => p.isActive !== targetActive);
    if (!targets.length) {
      toast.info(`All selected plans are already ${targetActive ? "active" : "inactive"}.`);
      return;
    }
    const ok = await ask.confirm(
      `${targetActive ? "Activate" : "Deactivate"} ${targets.length} selected payment plan${targets.length === 1 ? "" : "s"}?`,
      { okLabel: targetActive ? "Activate" : "Deactivate" },
    );
    if (!ok) return;
    setBulkBusy(true);
    try {
      const res = await bulkTogglePlanStatus(targets.map((p) => p.id), targetActive);
      toast.success(res.message || `${targets.length} plan(s) updated`);
      setSelectedPlans(new Map());
      await invalidateAll();
    } catch (e) {
      toast.error(translateError(e));
    } finally {
      setBulkBusy(false);
    }
  };

  const openCreatePlanFromMilestones = useCallback((rows: MilestoneRow[]) => {
    const initialItems = rows
      .filter((m) => m.name.trim().toLowerCase() !== "booking")
      .map((m) => ({
        MilestoneMasterId: m.id,
        MilestoneName: m.name,
      }));
    setFormTarget({ mode: "create", initialItems });
  }, []);

  // Columns
  const cols: GridCol<PlanRow>[] = useMemo(
    () => [
      {
        id: "planName",
        label: "Plan Name",
        sortKey: "PlanName",
        csv: (p) => p.planName,
        cell: (p) => (
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => openPreview(p.id, "schedule")}
                className="font-semibold text-foreground hover:text-primary hover:underline truncate max-w-[220px] text-left"
              >
                {p.planName}
              </button>
              {p.activeBookingCount > 0 && (
                <span title={`Used in ${p.activeBookingCount} active booking(s)`} className="text-amber-500">
                  <Lock size={12} />
                </span>
              )}
            </div>
            {p.description && <div className="text-[11px] text-muted-foreground truncate max-w-[240px]">{p.description}</div>}
          </div>
        ),
      },
      {
        id: "bookingAmount",
        label: "Booking ₹",
        align: "right",
        sortKey: "BookingAmount",
        csv: (p) => p.bookingAmount,
        cell: (p) => <span className={cn(NUM, "font-semibold")}>{inr(p.bookingAmount)}</span>,
      },
      {
        id: "milestones",
        label: "Milestones",
        sortKey: "TotalPercent",
        csv: (p) => p.milestones.map((m) => `${m.name} (${m.pct}%)`).join(" | "),
        cell: (p) => (
          <div className="min-w-[180px] space-y-1">
            <MilestoneBar milestones={p.milestones} />
            <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
              <span>{Math.max(0, p.milestones.length - 1)} stage(s)</span>
              <span className={p.isBalanced ? "text-emerald-600 dark:text-emerald-400 font-medium" : "text-amber-600 font-medium"}>
                {p.totalPercent}%
              </span>
            </div>
          </div>
        ),
      },
      {
        id: "scope",
        label: "Scope",
        sortKey: "ProjectCount",
        csv: (p) => (!p.isTagged ? "Global fallback" : p.taggedProjects.map((tp) => tp.ProjectName).join(", ")),
        cell: (p) => (
          <button
            type="button"
            onClick={() => openPreview(p.id, "cascade")}
            className="text-left hover:opacity-80"
            title="Inspect Project, Block & Unit cascade"
          >
            <GridToneMark
              text={!p.isTagged ? "Global fallback" : `${p.taggedProjects.length} project(s)`}
              tone={!p.isTagged ? "draft" : "moving"}
            />
          </button>
        ),
      },
      {
        id: "bookings",
        label: "Usage",
        align: "right",
        sortKey: "BookingCount",
        csv: (p) => p.activeBookingCount,
        cell: (p) => (
          <span className={cn(NUM, "text-xs text-muted-foreground")}>
            {p.activeBookingCount} bkd · {p.blockCount} blk · {p.unitCount} unit
          </span>
        ),
      },
      {
        id: "status",
        label: "Status",
        sortKey: "IsActive",
        csv: (p) => (p.isActive ? "Active" : "Inactive"),
        cell: (p) => <GridToneMark text={p.isActive ? "Active" : "Inactive"} tone={p.isActive ? "done" : "draft"} />,
      },
      {
        id: "actions",
        label: "",
        align: "right",
        locked: true,
        cell: (p) => {
          const blocker = deleteBlockerReason(p);
          return (
            <CrmRowMenu
              items={[
                { label: "Inspect Schedule", icon: ExternalLink, onClick: () => openPreview(p.id, "schedule") },
                { label: "Cascade Scope", icon: Layers, onClick: () => openPreview(p.id, "cascade") },
                ...(canEditPlan
                  ? [
                      { label: "Edit Plan", icon: Pencil, onClick: () => setFormTarget({ mode: "edit", id: p.id }) },
                      {
                        label: p.isActive ? "Deactivate" : "Activate",
                        icon: Power,
                        onClick: () => handleTogglePlanStatus(p),
                      },
                    ]
                  : []),
                ...(canCreatePlan
                  ? [{ label: "Clone Plan", icon: Copy, onClick: () => setFormTarget({ mode: "clone", sourceId: p.id }) }]
                  : []),
                { label: "Print Card", icon: Printer, onClick: () => printPlanCard(p) },
                ...(canDeletePlan && !blocker
                  ? [
                      {
                        label: deletingId === p.id ? "Deleting…" : "Delete Plan",
                        icon: Trash2,
                        danger: true,
                        onClick: () => handleDeletePlan(p),
                      },
                    ]
                  : []),
              ]}
            />
          );
        },
      },
    ],
    [openPreview, canEditPlan, canCreatePlan, canDeletePlan, deletingId, handleTogglePlanStatus, handleDeletePlan],
  );

  const [prefs, setPrefs] = useGridPrefs(COLS_KEY, cols);

  const hasFilters = Boolean(search.trim() || companyFilter !== ALL || projectFilter !== ALL || statusTab !== "all");

  const clearFilters = () => {
    setStatusTab("all");
    setSearch("");
    setCompanyFilter(ALL);
    setProjectFilter(ALL);
    setPage(1);
  };

  const applySavedView = (v: GridSavedView) => {
    setStatusTab((v.status as PlanStatusTab) || "all");
    setSearch(v.search || "");
    const cFilter = (v.extra?.companyFilter as string) || (v.cpb?.companyId || ALL);
    const pFilter = (v.extra?.projectFilter as string) || (v.cpb?.projectId || ALL);
    setCompanyFilter(cFilter || ALL);
    setProjectFilter(pFilter || ALL);
    if (v.sort) setSort(v.sort);
    if (v.pageSize) setPageSize(v.pageSize);
    setPage(1);
  };

  const handleSort = (sortKey: string) => {
    setSort((prev) =>
      prev.key === sortKey ? { key: sortKey, dir: prev.dir === "asc" ? "desc" : "asc" } : { key: sortKey, dir: "asc" },
    );
  };

  const handleRefreshAll = () => {
    void Promise.all([refetchPlans(), refetchMilestones()]);
  };

  const isFetchingAny = plansFetching || msFetching;

  return (
    <div className="space-y-4">
      <Breadcrumbs items={["Dashboard", "CRM", "Payment Plans"]} />

      <CrmAppPage
        icon={CreditCard}
        section="CRM · Setup"
        title="Payment Plans"
        subtitle="Fixed Booking ₹ amounts paired with balanced 100% milestone schedules across Global, Project, Block, and Unit hierarchies."
        actions={
          <>
            <button type="button" onClick={() => setCatalogOpen(true)} className={GRID_BTN}>
              <ListChecks size={13} />
              <span>Milestone Catalog</span>
              <span className="ml-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
                {milestones.length}
              </span>
            </button>
            <button type="button" onClick={handleRefreshAll} disabled={isFetchingAny} className={GRID_BTN}>
              <RefreshCw size={13} className={isFetchingAny ? "animate-spin" : ""} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => printPaymentMasterSchedule(sortedPlans, milestones)}
              disabled={sortedPlans.length === 0 && milestones.length === 0}
              className={GRID_BTN}
            >
              <Printer size={13} /> Print
            </button>
            {planRights.canExport && sortedPlans.length > 0 && (
              <button
                type="button"
                onClick={() => exportGrid(sortedPlans, cols, "crm-payment-plans")}
                className={GRID_BTN}
              >
                <Download size={13} /> Export CSV
              </button>
            )}
            {canCreatePlan && (
              <button type="button" onClick={() => setFormTarget({ mode: "create" })} className={GRID_BTN_BRAND}>
                <Plus size={14} /> New Plan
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
              <span className="text-xs font-medium text-muted-foreground">Total Plans</span>
              <span className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <CreditCard size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {plansLoading ? "…" : stats.total.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">{stats.balanced} balanced 100%</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => { setStatusTab(statusTab === "active" ? "all" : "active"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-emerald-500/50",
              statusTab === "active" ? "border-emerald-500 ring-1 ring-emerald-500/25" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Active</span>
              <span className="h-7 w-7 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {plansLoading ? "…" : stats.active.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">{stats.inactive} inactive</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => { setStatusTab(statusTab === "tagged" ? "all" : "tagged"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-sky-500/50",
              statusTab === "tagged" ? "border-sky-500 ring-1 ring-sky-500/25" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Project Scoped</span>
              <span className="h-7 w-7 rounded-lg bg-sky-500/10 flex items-center justify-center text-sky-600 dark:text-sky-400">
                <Layers size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {plansLoading ? "…" : stats.tagged.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">{stats.global} global fallback</p>
            </div>
          </button>

          <div className="rounded-xl border border-border bg-card p-4 shadow-sm flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Booked / Locked</span>
              <span className="h-7 w-7 rounded-lg bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400">
                <Lock size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {plansLoading ? "…" : stats.inUse.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Plans in active bookings</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => { setStatusTab(statusTab === "unbalanced" ? "all" : "unbalanced"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-rose-500/50 col-span-2 lg:col-span-1",
              statusTab === "unbalanced" ? "border-rose-500 ring-1 ring-rose-500/25" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Unbalanced</span>
              <span className="h-7 w-7 rounded-lg bg-rose-500/10 flex items-center justify-center text-rose-600 dark:text-rose-400">
                <Activity size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {plansLoading ? "…" : stats.unbalanced.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Schedule total != 100%</p>
            </div>
          </button>
        </div>

        {/* Main Workspace Card */}
        <div className={cn(GRID_CARD, "p-4 space-y-3")}>
          {plansError && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive">
              <span>{(plansError as Error).message || "Failed to load payment plans."}</span>
              <button type="button" onClick={handleRefreshAll} className={GRID_BTN}>
                Retry
              </button>
            </div>
          )}

          <GridTabs
            active={statusTab}
            label="Payment plan status filter"
            onChange={(k) => { setStatusTab(k as PlanStatusTab); setPage(1); }}
            tabs={[
              { key: "all", label: "All Plans", count: stats.total },
              { key: "active", label: "Active", count: stats.active },
              { key: "inactive", label: "Inactive", count: stats.inactive },
              { key: "tagged", label: "Tagged", count: stats.tagged },
              { key: "fallback", label: "Global", count: stats.global },
              { key: "unbalanced", label: "Unbalanced", count: stats.unbalanced },
            ]}
            end={
              <div className="py-1.5">
                <GridSegment<"map" | "grid">
                  label="Payment plan layout mode"
                  value={viewMode}
                  onChange={setViewMode}
                  options={[
                    { key: "map", label: "Hierarchy Map", icon: MapIcon },
                    { key: "grid", label: "Table", icon: List },
                  ]}
                />
              </div>
            }
          />

          {/* Filter Toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <GridSearch
              value={search}
              onChange={(v) => { setSearch(v); setPage(1); }}
              placeholder="Search plan, project, milestone…"
            />

            <select
              aria-label="Filter by Company"
              value={companyFilter}
              onChange={(e) => {
                setCompanyFilter(e.target.value);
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
              {filterProjects.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                </option>
              ))}
            </select>

            {hasFilters && (
              <button type="button" onClick={clearFilters} className={cn(GRID_BTN, "text-muted-foreground")}>
                Reset filters
              </button>
            )}

            {viewMode === "grid" && (
              <div className="ml-auto flex items-center gap-2">
                <span className="hidden xl:inline text-xs text-muted-foreground">
                  {gridListMeta(sortedPlans.length, cols, sort, hasFilters)}
                </span>
                <GridSavedViews
                  storageKey={VIEWS_KEY}
                  current={{
                    status: statusTab,
                    search,
                    cpb: {
                      companyId: companyFilter === ALL ? "" : companyFilter,
                      projectId: projectFilter === ALL ? "" : projectFilter,
                      blockId: "",
                    },
                    sort,
                    pageSize,
                    extra: { companyFilter, projectFilter },
                  }}
                  onApply={applySavedView}
                />
                <GridColumnChooser cols={cols} prefs={prefs} onChange={setPrefs} />
              </div>
            )}
          </div>

          {/* Bulk Bar */}
          {viewMode === "grid" && selectedPlans.size > 0 && (
            <GridBulkBar count={selectedPlans.size} onClear={() => setSelectedPlans(new Map())}>
              {canEditPlan && (
                <>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkPlanStatus(true)}
                    className={cn(GRID_KEY, "h-7 px-2.5")}
                  >
                    Activate
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkPlanStatus(false)}
                    className={cn(GRID_KEY, "h-7 px-2.5")}
                  >
                    Deactivate
                  </button>
                </>
              )}
              {planRights.canExport && (
                <button
                  type="button"
                  onClick={() => exportGrid(Array.from(selectedPlans.values()), cols, "crm-payment-plans-selected")}
                  className={cn(GRID_KEY, "h-7 px-2.5")}
                >
                  Export selected
                </button>
              )}
            </GridBulkBar>
          )}

          {/* View Content */}
          {viewMode === "map" ? (
            <PlanHierarchyMap
              plans={sortedPlans}
              projects={projects}
              canCreate={canCreatePlan}
              canEdit={canEditPlan}
              onInspect={(id, tab) => openPreview(id, tab)}
              onEdit={(id) => setFormTarget({ mode: "edit", id })}
              onClone={(id) => setFormTarget({ mode: "clone", sourceId: id })}
            />
          ) : (
            <CrmGrid
              rows={pagedPlans}
              cols={cols}
              prefs={prefs}
              onPrefs={setPrefs}
              rowKey={(r) => r.id}
              loading={plansLoading}
              fetching={plansFetching}
              sort={sort}
              onSort={handleSort}
              selected={selectedPlans}
              onSelect={setSelectedPlans}
              page={safePage}
              pageSize={pageSize}
              total={sortedPlans.length}
              onPage={setPage}
              onPageSize={(n) => { setPageSize(n); setPage(1); }}
              empty={
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">
                    {hasFilters ? "No matching payment plans" : "No payment plans created yet"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {hasFilters ? "Try clearing filters or switching tabs." : "Create a payment plan with balanced 100% milestones."}
                  </p>
                </div>
              }
            />
          )}
        </div>
      </CrmAppPage>

      <PlanFormDialog
        target={formTarget}
        onClose={() => setFormTarget(null)}
        onSaved={invalidateAll}
        milestoneMaster={rawMilestones.map((m) => ({ Id: m.Id, Name: m.Name, IsActive: m.IsActive ?? 1 }))}
        milestonesFailed={milestonesFailed}
        canCreateMilestone={canCreateMs}
        companies={companies}
        projects={projects}
      />

      <PlanPreviewDialog
        plan={previewPlan}
        initialTab={previewTab}
        onClose={() => setPreviewPlanId(null)}
        companies={companies}
        projects={projects}
        canCreate={canCreatePlan}
        canEdit={canEditPlan}
        canDelete={canDeletePlan}
        deleting={deletingId === previewPlan?.id}
        onEdit={(id) => {
          setPreviewPlanId(null);
          setFormTarget({ mode: "edit", id });
        }}
        onClone={(id) => {
          setPreviewPlanId(null);
          setFormTarget({ mode: "clone", sourceId: id });
        }}
        onDelete={(plan) => {
          setPreviewPlanId(null);
          void handleDeletePlan(plan);
        }}
      />

      <MilestoneCatalogDialog
        open={catalogOpen}
        onOpenChange={setCatalogOpen}
        milestones={milestones}
        canCreate={canCreateMs}
        canEdit={canEditMs}
        canDelete={canDeleteMs}
        canCreatePlan={canCreatePlan}
        onChanged={invalidateAll}
        onOpenPlan={(planId) => openPreview(planId, "schedule")}
        onCreatePlanFromMilestones={openCreatePlanFromMilestones}
      />
    </div>
  );
};

export default CrmPaymentPlans;
