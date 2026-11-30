import { useSheetAsk } from "@/components/sheet/SheetAsk";
import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowRight, Building2, CheckCircle2, CheckSquare, Compass, Download, Eye, Home,
  Layers, LayoutGrid, List, Lock, Map as MapIcon, Network, Pencil, Plus, RefreshCw,
  SlidersHorizontal, Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  CrmGrid, GridBulkBar, GridColumnChooser, GridSearch, GridSegment, GridTabs, GridToggleChip, GridToneMark,
  exportGrid, useGridPrefs,
  GRID_BTN, GRID_CARD, GRID_KEY_BRAND, GRID_PAGE_SIZES, type GridCol,
} from "@/components/crm/CrmDataTable";
import type { CrmSort } from "@/hooks/useCrmListState";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { usePageRights } from "@/hooks/usePageRights";
import { cn, naturalCompare } from "@/lib/utils";
import { getLayoutTypes, LAYOUT_TYPES_QUERY_KEY, type LayoutType } from "@/api/unitBhkConfigApi";
import { PlotLayoutEditor, plotOrder } from "./PlotLayoutEditor";
import { VillaTypesDialog } from "./VillaTypesDialog";
import { FacingsDialog } from "./plotMaster/FacingsDialog";
import { ConvertDialog } from "./plotMaster/ConvertDialog";
import { PlotDetailDialog } from "./plotMaster/PlotDetailDialog";
import { PlotEditDialog } from "./plotMaster/PlotEditDialog";
import {
  ALL, NUM, PLOT_API,
  canConvert, fetchFacings, fetchPlotBlocks, fetchPlots, plotStatus, plotTotalValue, rupees, sqft,
  type Plot, type PlotBlock, type StatusKind,
} from "./plotMaster/config";

type StatusTab = "all" | "available" | "locked" | "booked" | "converted";

const COLS_KEY = "crm-plot-master-cols";

const STATUS_TABS: { key: StatusTab; label: string }[] = [
  { key: "all", label: "All plots" },
  { key: "available", label: "Available" },
  { key: "locked", label: "Applied / Held" },
  { key: "booked", label: "Booked" },
  { key: "converted", label: "Converted" },
];

function matchesStatusTab(kind: StatusKind, tab: StatusTab): boolean {
  if (tab === "all") return true;
  if (tab === "locked") return kind === "applied" || kind === "held";
  return kind === tab;
}

function cardToneClasses(kind: StatusKind, checked: boolean): string {
  if (checked) return "border-primary ring-2 ring-primary/30 bg-primary/[0.06] shadow-sm";
  switch (kind) {
    case "available":
      return "border-border/90 border-l-[3px] border-l-emerald-500 bg-card hover:border-emerald-500/50 hover:shadow-md hover:-translate-y-0.5";
    case "applied":
    case "held":
      return "border-amber-500/25 border-l-[3px] border-l-amber-500 bg-amber-500/[0.04] hover:border-amber-500/50 hover:shadow-md hover:-translate-y-0.5";
    case "booked":
      return "border-rose-500/25 border-l-[3px] border-l-rose-500 bg-rose-500/[0.05] hover:border-rose-500/50 hover:shadow-md hover:-translate-y-0.5";
    case "converted":
      return "border-sky-500/25 border-l-[3px] border-l-sky-500 bg-sky-500/[0.05] hover:border-sky-500/50 hover:shadow-md hover:-translate-y-0.5";
  }
}

function statusPillClasses(kind: StatusKind): { dot: string; badge: string } {
  switch (kind) {
    case "available":
      return { dot: "bg-emerald-500", badge: "text-emerald-700 dark:text-emerald-400 bg-emerald-500/10" };
    case "applied":
    case "held":
      return { dot: "bg-amber-500", badge: "text-amber-700 dark:text-amber-400 bg-amber-500/10" };
    case "booked":
      return { dot: "bg-rose-500", badge: "text-rose-700 dark:text-rose-400 bg-rose-500/10" };
    case "converted":
      return { dot: "bg-sky-500", badge: "text-sky-700 dark:text-sky-400 bg-sky-500/10" };
  }
}

const CrmPlotMaster: React.FC = () => {
  const ask = useSheetAsk();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const rights = usePageRights("crm-auto-project-setup");

  const [projectId, setProjectId] = useState(() => searchParams.get("projectId") || ALL);
  const [blockId, setBlockId] = useState(ALL);
  const [facingFilter, setFacingFilter] = useState(ALL);
  const [cornerOnly, setCornerOnly] = useState(false);
  const [statusTab, setStatusTab] = useState<StatusTab>("all");
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"map" | "list">("map");
  const [denseLayout, setDenseLayout] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(GRID_PAGE_SIZES[0]);
  const [sort, setSort] = useState<CrmSort>({ key: "PlotName", dir: "asc" });

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [convertOpen, setConvertOpen] = useState(false);
  const [villaTypesOpen, setVillaTypesOpen] = useState(false);
  const [layoutState, setLayoutState] = useState<{ blockId: number; mode: "arrange" | "neighbours"; focusId: number | null } | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [facingsOpen, setFacingsOpen] = useState(false);
  const [detailPlot, setDetailPlot] = useState<Plot | null>(null);
  const [plotDraft, setPlotDraft] = useState<Record<string, any>>({});
  const [savingPlot, setSavingPlot] = useState(false);
  const [creatingPlot, setCreatingPlot] = useState(false);

  const { data: plots = [], isLoading, error, refetch, isFetching } = useQuery({ queryKey: ["plot-master"], queryFn: fetchPlots, staleTime: 30_000 });
  const { data: planBlocks = [] } = useQuery<PlotBlock[]>({ queryKey: ["plot-blocks"], queryFn: fetchPlotBlocks, staleTime: 60_000 });
  const { data: facings = [], isError: facingsFailed } = useQuery({ queryKey: ["plot-facings"], queryFn: () => fetchFacings(false), staleTime: 5 * 60_000 });
  const { data: layoutTypes = [] } = useQuery<LayoutType[]>({ queryKey: LAYOUT_TYPES_QUERY_KEY, queryFn: getLayoutTypes, staleTime: 60_000 });

  const facingName = (code?: string | null) => (code ? facings.find((f) => f.Code === code)?.Name ?? code : "");

  const blockCatalog = useMemo<PlotBlock[]>(() => {
    const map = new Map<number, PlotBlock>();
    planBlocks.forEach((block) => map.set(block.BlockId, block));
    plots.forEach((plot) => {
      if (!map.has(plot.BlockId)) {
        map.set(plot.BlockId, { BlockId: plot.BlockId, BlockName: plot.BlockName, ProjectId: plot.ProjectId, ProjectName: plot.ProjectName });
      }
    });
    return Array.from(map.values()).sort((a, b) => naturalCompare(a.ProjectName, b.ProjectName) || naturalCompare(a.BlockName, b.BlockName));
  }, [planBlocks, plots]);

  const projects = useMemo(() => Array.from(new Map(blockCatalog.map((block) => [block.ProjectId, block.ProjectName])).entries()), [blockCatalog]);
  const blocks = useMemo(() => blockCatalog.filter((block) => projectId === ALL || String(block.ProjectId) === projectId), [blockCatalog, projectId]);

  const scoped = useMemo(
    () => plots.filter((plot) => (projectId === ALL || String(plot.ProjectId) === projectId) && (blockId === ALL || String(plot.BlockId) === blockId)),
    [plots, projectId, blockId],
  );

  const stats = useMemo(() => {
    let available = 0;
    let locked = 0;
    let booked = 0;
    let converted = 0;
    let cornerCount = 0;
    let totalAreaSqFt = 0;
    let totalLandValue = 0;
    scoped.forEach((plot) => {
      const kind = plotStatus(plot).kind;
      if (kind === "available") available++;
      else if (kind === "applied" || kind === "held") locked++;
      else if (kind === "booked") booked++;
      else if (kind === "converted") converted++;
      if (plot.IsCornerPlot) cornerCount++;
      totalAreaSqFt += Number(plot.AreaSqFt || 0);
      totalLandValue += plotTotalValue(plot) || 0;
    });
    return { total: scoped.length, available, locked, booked, converted, cornerCount, totalAreaSqFt, totalLandValue };
  }, [scoped]);

  const searching = search.trim().length > 0;
  const hasAttributeFilters = facingFilter !== ALL || cornerOnly || statusTab !== "all";
  const hasAnyFilters = projectId !== ALL || blockId !== ALL || searching || hasAttributeFilters;

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return scoped
      .filter((plot) => {
        if (!matchesStatusTab(plotStatus(plot).kind, statusTab)) return false;
        if (facingFilter !== ALL && (plot.Facing || "") !== facingFilter) return false;
        if (cornerOnly && !plot.IsCornerPlot) return false;
        if (term) {
          const hay = [plot.PlotName, plot.PlotNo, plot.ProjectName, plot.BlockName, plot.SurveyNo, plot.ConvertedUnitName, plot.LockBookingNo, plot.LockApplicationNo];
          if (!hay.some((v) => String(v || "").toLowerCase().includes(term))) return false;
        }
        return true;
      })
      .sort((a, b) => naturalCompare(a.ProjectName, b.ProjectName) || naturalCompare(a.BlockName, b.BlockName) || plotOrder(a, b));
  }, [scoped, search, statusTab, facingFilter, cornerOnly]);

  const sortedList = useMemo(() => {
    const rows = [...filtered];
    const dir = sort.dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      switch (sort.key) {
        case "PlotName":
          return dir * (naturalCompare(a.PlotName, b.PlotName) || naturalCompare(a.PlotNo, b.PlotNo));
        case "ProjectName":
          return dir * (naturalCompare(a.ProjectName, b.ProjectName) || naturalCompare(a.BlockName, b.BlockName));
        case "SurveyNo":
          return dir * naturalCompare(a.SurveyNo || "", b.SurveyNo || "");
        case "AreaSqFt":
          return dir * (Number(a.AreaSqFt || 0) - Number(b.AreaSqFt || 0));
        case "RatePerSqFt":
          return dir * (Number(a.RatePerSqFt || 0) - Number(b.RatePerSqFt || 0));
        case "TotalValue":
          return dir * ((plotTotalValue(a) || 0) - (plotTotalValue(b) || 0));
        case "Status":
          return dir * naturalCompare(plotStatus(a).label, plotStatus(b).label);
        default:
          return 0;
      }
    });
    return rows;
  }, [filtered, sort]);

  const pagedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sortedList.slice(start, start + pageSize);
  }, [sortedList, page, pageSize]);

  const matchIds = useMemo(() => new Set(filtered.map((plot) => plot.Id)), [filtered]);
  const selectedPlots = useMemo(() => filtered.filter((plot) => selectedIds.includes(plot.Id) && canConvert(plot)), [filtered, selectedIds]);
  const selectionIsCompatible = selectedPlots.length > 0 && selectedPlots.every((plot) => plot.ProjectId === selectedPlots[0].ProjectId && plot.BlockId === selectedPlots[0].BlockId);
  const totalSelectedArea = selectedPlots.reduce((sum, plot) => sum + Number(plot.AreaSqFt || 0), 0);
  const totalSelectedValue = selectedPlots.reduce((sum, plot) => sum + (plotTotalValue(plot) || 0), 0);

  const blockSections = useMemo(() => blockCatalog
    .filter((block) => (projectId === ALL || String(block.ProjectId) === projectId) && (blockId === ALL || String(block.BlockId) === blockId))
    .map((block) => ({ block, plots: scoped.filter((plot) => plot.BlockId === block.BlockId).sort(plotOrder) }))
    .filter((section) => (searching || hasAttributeFilters ? section.plots.some((plot) => matchIds.has(plot.Id)) : true)),
  [blockCatalog, projectId, blockId, scoped, searching, hasAttributeFilters, matchIds]);

  const clearFilters = () => {
    setProjectId(ALL);
    setBlockId(ALL);
    setFacingFilter(ALL);
    setCornerOnly(false);
    setStatusTab("all");
    setSearch("");
    setPage(1);
  };

  const togglePlot = (plot: Plot) => setSelectedIds((current) => (current.includes(plot.Id) ? current.filter((id) => id !== plot.Id) : [...current, plot.Id]));
  const toggleBlockConvertible = (blockPlots: Plot[]) => {
    const ids = blockPlots.filter((p) => canConvert(p) && matchIds.has(p.Id)).map((p) => p.Id);
    if (!ids.length) return;
    const allChecked = ids.every((id) => selectedIds.includes(id));
    setSelectedIds((current) => (allChecked ? current.filter((id) => !ids.includes(id)) : Array.from(new Set([...current, ...ids]))));
  };

  const openConversion = () => {
    if (!selectionIsCompatible) {
      toast.error("Select plots from one project and block to create one constructed unit");
      return;
    }
    setConvertOpen(true);
  };

  const openSingleConvert = (plot: Plot) => {
    setDetailOpen(false);
    setSelectedIds([plot.Id]);
    setConvertOpen(true);
  };

  const toolbarLayoutBlock = blockId !== ALL
    ? Number(blockId)
    : selectedPlots.length > 0 && selectedPlots.every((plot) => plot.BlockId === selectedPlots[0].BlockId)
      ? selectedPlots[0].BlockId
      : null;
  const openLayout = (targetBlockId: number, mode: "arrange" | "neighbours" = "arrange", focusId: number | null = null) => setLayoutState({ blockId: targetBlockId, mode, focusId });
  const layoutBlockInfo = layoutState ? blockCatalog.find((block) => block.BlockId === layoutState.blockId) : undefined;

  React.useEffect(() => {
    if (!detailPlot) return;
    const fresh = (plots as Plot[]).find((p) => p.Id === detailPlot.Id);
    if (fresh && fresh !== detailPlot) setDetailPlot((d) => (d ? { ...d, ...fresh } : fresh));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plots]);

  const loadPlotDetail = async (plot: Plot) => {
    const response = await fetchWithAuth(`${PLOT_API}/${plot.Id}`);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || "Could not load plot details");
    setDetailPlot(body);
    return body as Plot;
  };

  const openView = async (plot: Plot) => {
    setDetailPlot(plot);
    setDetailOpen(true);
    try { await loadPlotDetail(plot); } catch (e: any) { toast.error(e.message); }
  };

  const openEdit = async (plot: Plot) => {
    try {
      const fullPlot = await loadPlotDetail(plot);
      setCreatingPlot(false);
      setPlotDraft({ ...fullPlot, IsCornerPlot: Boolean(fullPlot.IsCornerPlot) });
      setEditOpen(true);
    } catch (e: any) { toast.error(e.message); }
  };

  const openCreate = () => {
    const preferredBlock = blockId !== ALL
      ? blockCatalog.find((block) => String(block.BlockId) === blockId)
      : projectId !== ALL
        ? blockCatalog.find((block) => String(block.ProjectId) === projectId)
        : blockCatalog[0];
    setDetailPlot(null);
    setPlotDraft({
      ProjectId: preferredBlock ? String(preferredBlock.ProjectId) : "",
      BlockId: preferredBlock ? String(preferredBlock.BlockId) : "",
      PlotNo: "",
      PlotName: "",
      IsCornerPlot: false,
    });
    setCreatingPlot(true);
    setEditOpen(true);
  };

  const closeEdit = (open: boolean) => {
    setEditOpen(open);
    if (!open) setCreatingPlot(false);
  };

  const savePlot = async () => {
    if (!detailPlot && !creatingPlot) return;
    if (creatingPlot && (!plotDraft.ProjectId || !plotDraft.BlockId)) {
      toast.error("Choose a project and block for the new plot");
      return;
    }
    setSavingPlot(true);
    try {
      const response = await fetchWithAuth(creatingPlot ? PLOT_API : `${PLOT_API}/${detailPlot!.Id}`, {
        method: creatingPlot ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(plotDraft),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not update plot");
      toast.success(creatingPlot ? "Plot created — place it on the layout" : "Plot updated");
      setEditOpen(false);
      setCreatingPlot(false);
      await queryClient.invalidateQueries({ queryKey: ["plot-master"] });
      await queryClient.invalidateQueries({ queryKey: ["plot-summary"] });
    } catch (e: any) { toast.error(e.message); } finally { setSavingPlot(false); }
  };

  const deletePlot = async (plot: Plot) => {
    if (!(await ask.confirm(`Delete ${plot.PlotName}? This cannot be undone.`, { okLabel: "Delete", danger: true }))) return;
    try {
      const response = await fetchWithAuth(`${PLOT_API}/${plot.Id}`, { method: "DELETE" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not delete plot");
      toast.success("Plot deleted");
      setSelectedIds((ids) => ids.filter((id) => id !== plot.Id));
      await queryClient.invalidateQueries({ queryKey: ["plot-master"] });
      await queryClient.invalidateQueries({ queryKey: ["plot-summary"] });
    } catch (e: any) { toast.error(e.message); }
  };

  const COLS: GridCol<Plot>[] = useMemo(() => [
    {
      id: "plot",
      label: "Plot",
      sortKey: "PlotName",
      locked: true,
      exportValue: (p) => `${p.PlotName} (${p.PlotNo})`,
      cell: (p) => (
        <div className="min-w-0">
          <div className={cn("text-xs font-semibold text-foreground", NUM)}>{p.PlotName}</div>
          <div className="text-[0.6875rem] text-muted-foreground">{p.PlotNo}</div>
        </div>
      ),
    },
    {
      id: "project",
      label: "Project · Block",
      sortKey: "ProjectName",
      exportValue: (p) => `${p.ProjectName} · Block ${p.BlockName}`,
      cell: (p) => (
        <div className="min-w-0">
          <div className="text-xs font-medium text-foreground truncate">{p.ProjectName}</div>
          <div className="text-[0.6875rem] text-muted-foreground">Block {p.BlockName}</div>
        </div>
      ),
    },
    {
      id: "survey",
      label: "Survey No.",
      sortKey: "SurveyNo",
      exportValue: (p) => p.SurveyNo || "",
      cell: (p) => <span className="text-xs text-muted-foreground">{p.SurveyNo || "—"}</span>,
    },
    {
      id: "area",
      label: "Area",
      sortKey: "AreaSqFt",
      align: "right",
      exportValue: (p) => (p.AreaSqFt ? Number(p.AreaSqFt) : ""),
      cell: (p) => <span className={cn("text-xs font-medium", NUM)}>{sqft(p.AreaSqFt)}</span>,
    },
    {
      id: "rate",
      label: "Rate / sq ft",
      sortKey: "RatePerSqFt",
      align: "right",
      exportValue: (p) => (p.RatePerSqFt ? Number(p.RatePerSqFt) : ""),
      cell: (p) => <span className={cn("text-xs text-muted-foreground", NUM)}>{rupees(p.RatePerSqFt)}</span>,
    },
    {
      id: "value",
      label: "Est. Value",
      sortKey: "TotalValue",
      align: "right",
      exportValue: (p) => plotTotalValue(p) ?? "",
      cell: (p) => {
        const val = plotTotalValue(p);
        return <span className={cn("text-xs font-semibold text-foreground", NUM)}>{val ? rupees(val) : "—"}</span>;
      },
    },
    {
      id: "attributes",
      label: "Attributes",
      exportValue: (p) => [facingName(p.Facing), p.IsCornerPlot ? "Corner" : "", p.RoadWidthFt ? `${p.RoadWidthFt} ft road` : "", p.PlannedVillaTypeName ? `Plans ${p.PlannedVillaTypeName}` : ""].filter(Boolean).join(" · "),
      cell: (p) => {
        const parts = [
          facingName(p.Facing),
          p.IsCornerPlot ? "Corner" : "",
          p.RoadWidthFt ? `${p.RoadWidthFt} ft road` : "",
          p.PlannedVillaTypeCode ? `Plans ${p.PlannedVillaTypeCode}` : "",
        ].filter(Boolean);
        return (
          <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            {parts.length ? parts.map((part) => (
              <span key={part} className="inline-flex items-center rounded-md border border-border/80 bg-muted/40 px-1.5 py-0.5 text-[0.6875rem] text-foreground/80">
                {part}
              </span>
            )) : "—"}
          </div>
        );
      },
    },
    {
      id: "state",
      label: "Status",
      sortKey: "Status",
      exportValue: (p) => plotStatus(p).label,
      cell: (p) => {
        const st = plotStatus(p);
        return (
          <div className="space-y-0.5">
            <GridToneMark text={st.label} tone={st.tone} />
            {p.ConvertedUnitName && (
              <div className="text-[0.6875rem] text-muted-foreground truncate max-w-[160px]" title={p.ConvertedUnitName}>
                {p.ConvertedUnitName.split("/").pop()}
              </div>
            )}
          </div>
        );
      },
    },
    {
      id: "actions",
      label: "Actions",
      align: "right",
      locked: true,
      cell: (p) => {
        const available = plotStatus(p).kind === "available";
        return (
          <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => openView(p)} className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-transparent text-muted-foreground hover:border-border hover:bg-muted hover:text-foreground" title="View plot details">
              <Eye size={14} />
            </button>
            {rights.canEdit && (
              <button type="button" onClick={() => openLayout(p.BlockId, "neighbours", p.Id)} className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-transparent text-muted-foreground hover:border-border hover:bg-muted hover:text-foreground" title="Neighbours & layout">
                <Network size={14} />
              </button>
            )}
            {rights.canEdit && (
              <button type="button" onClick={() => openEdit(p)} disabled={!available} className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-transparent text-muted-foreground hover:border-border hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:pointer-events-none" title={available ? "Edit plot" : "Only available plots can be edited"}>
                <Pencil size={14} />
              </button>
            )}
            {rights.canDelete && (
              <button type="button" onClick={() => deletePlot(p)} disabled={!available} className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-transparent text-destructive hover:border-destructive/40 hover:bg-destructive/10 disabled:opacity-30 disabled:pointer-events-none" title={available ? "Delete plot" : "Only available plots can be deleted"}>
                <Trash2 size={14} />
              </button>
            )}
          </div>
        );
      },
    },
  ], [facings, rights.canEdit, rights.canDelete]);

  const [prefs, setPrefs] = useGridPrefs(COLS_KEY, COLS);

  const selectedMap = useMemo(() => {
    const map = new Map<string | number, Plot>();
    filtered.forEach((p) => {
      if (selectedIds.includes(p.Id) && canConvert(p)) map.set(p.Id, p);
    });
    return map;
  }, [filtered, selectedIds]);

  const handleGridSelect = (next: Map<string | number, Plot>) => {
    const pageIds = new Set(pagedRows.map((r) => r.Id));
    const keptOtherPages = selectedIds.filter((id) => !pageIds.has(id));
    const pageSelected = Array.from(next.values()).filter(canConvert).map((p) => p.Id);
    setSelectedIds(Array.from(new Set([...keptOtherPages, ...pageSelected])));
  };

  const renderCard = (plot: Plot, style?: React.CSSProperties) => {
    const status = plotStatus(plot);
    const checked = selectedIds.includes(plot.Id);
    const dimmed = (searching || hasAttributeFilters) && !matchIds.has(plot.Id);
    const convertible = rights.canCreate && canConvert(plot);
    const totalVal = plotTotalValue(plot);
    const pill = statusPillClasses(status.kind);

    const shortStatus = plot.ConvertedUnitId
      ? (plot.ConvertedUnitName || "Villa").split("/").pop() || "Villa"
      : plot.LockBookingNo
        ? plot.LockBookingNo
        : plot.LockApplicationNo
          ? plot.LockApplicationNo
          : status.label;

    const metaBits = [
      plot.Facing || "",
      plot.ConvertedUnitId
        ? (plot.ConvertedVillaTypeCode || "")
        : (plot.PlannedVillaTypeCode || ""),
    ].filter(Boolean);

    return (
      <div
        key={plot.Id}
        role="button"
        tabIndex={0}
        style={style}
        onClick={() => openView(plot)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openView(plot);
          }
        }}
        className={cn(
          "group relative flex min-w-0 cursor-pointer flex-col justify-between rounded-lg border text-left outline-none transition-all duration-150 focus-visible:ring-2 focus-visible:ring-primary/50",
          denseLayout ? "h-[76px] p-2" : "h-[96px] p-2.5",
          cardToneClasses(status.kind, checked),
          dimmed && "opacity-25 saturate-50",
        )}
      >
        <div className="flex items-start justify-between gap-1.5">
          <div className="min-w-0 flex items-center gap-1.5">
            <span className={cn("truncate font-semibold text-foreground", denseLayout ? "text-xs" : "text-sm", NUM)}>
              {plot.PlotName}
            </span>
            {plot.IsCornerPlot && (
              <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[0.5625rem] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400" title="Corner plot">
                C
              </span>
            )}
          </div>
          {convertible && (
            <input
              type="checkbox"
              checked={checked}
              onClick={(event) => event.stopPropagation()}
              onChange={() => togglePlot(plot)}
              aria-label={`Select ${plot.PlotName}`}
              className={cn(
                "mt-0.5 h-3.5 w-3.5 shrink-0 rounded accent-primary cursor-pointer transition-opacity",
                checked ? "opacity-100" : "opacity-35 group-hover:opacity-100",
              )}
            />
          )}
        </div>

        <div className="min-w-0 space-y-1">
          {!denseLayout && (
            <div className="flex items-center justify-between gap-1 text-[0.6875rem] text-muted-foreground">
              <span className="truncate">
                {plot.AreaSqFt ? (
                  <><span className={cn("font-medium text-foreground/90", NUM)}>{Number(plot.AreaSqFt).toLocaleString("en-IN")}</span> sq ft</>
                ) : (
                  <span className="text-muted-foreground/60">— sq ft</span>
                )}
                {metaBits.length > 0 && <span className="text-muted-foreground"> · {metaBits.join(" · ")}</span>}
              </span>
              {totalVal && (
                <span className={cn("shrink-0 text-[0.625rem] text-muted-foreground/90 hidden sm:inline", NUM)} title="Estimated land value">
                  {rupees(totalVal)}
                </span>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-1.5">
            <span
              className={cn("inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[0.625rem] font-semibold truncate", pill.badge)}
              title={plot.ConvertedUnitName || status.label}
            >
              <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", pill.dot)} />
              <span className="truncate">{shortStatus}</span>
            </span>
            {denseLayout && plot.AreaSqFt && (
              <span className={cn("shrink-0 text-[0.625rem] text-muted-foreground", NUM)}>
                {Number(plot.AreaSqFt).toLocaleString("en-IN")}
              </span>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderSection = ({ block, plots: blockPlots }: { block: PlotBlock; plots: Plot[] }) => {
    const placed = blockPlots.filter((plot) => plot.GridRow != null && plot.GridCol != null);
    const unplaced = blockPlots.filter((plot) => plot.GridRow == null || plot.GridCol == null);
    const gridRows = placed.reduce((max, plot) => Math.max(max, (plot.GridRow as number) + 1), 0);
    const gridCols = placed.reduce((max, plot) => Math.max(max, (plot.GridCol as number) + 1), 0);

    const blkAvail = blockPlots.filter((p) => plotStatus(p).kind === "available").length;
    const blkConv = blockPlots.filter((p) => plotStatus(p).kind === "converted").length;
    const blkBooked = blockPlots.filter((p) => plotStatus(p).kind === "booked").length;
    const blkLocked = blockPlots.length - blkAvail - blkConv - blkBooked;
    const blkConvertibleIds = blockPlots.filter((p) => canConvert(p) && matchIds.has(p.Id)).map((p) => p.Id);
    const allBlkSelected = blkConvertibleIds.length > 0 && blkConvertibleIds.every((id) => selectedIds.includes(id));

    return (
      <section key={block.BlockId} className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
        <header className="px-4 py-3 bg-muted/25 border-b border-border flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <div>
              <h3 className="text-sm font-semibold text-foreground tracking-tight">
                {block.ProjectName} <span className="text-muted-foreground font-normal">·</span> Block {block.BlockName}
              </h3>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[0.6875rem] tabular-nums text-muted-foreground">
                <span><strong className="font-semibold text-foreground">{blockPlots.length}</strong> plots</span>
                {blkAvail > 0 && <span className="text-emerald-700 dark:text-emerald-400 font-medium">· {blkAvail} available</span>}
                {blkLocked > 0 && <span className="text-amber-700 dark:text-amber-400 font-medium">· {blkLocked} held/applied</span>}
                {blkBooked > 0 && <span className="text-rose-700 dark:text-rose-400 font-medium">· {blkBooked} booked</span>}
                {blkConv > 0 && <span className="text-sky-700 dark:text-sky-400 font-medium">· {blkConv} villas</span>}
                {!placed.length && blockPlots.length > 0 && <span>· Shown in order (no grid layout yet)</span>}
              </div>
            </div>
            {blockPlots.length > 0 && (
              <div className="hidden sm:flex h-1.5 w-24 rounded-full overflow-hidden bg-muted" title="Block inventory composition">
                <div className="h-full bg-emerald-500" style={{ width: `${(blkAvail / blockPlots.length) * 100}%` }} />
                <div className="h-full bg-amber-500" style={{ width: `${(blkLocked / blockPlots.length) * 100}%` }} />
                <div className="h-full bg-rose-500" style={{ width: `${(blkBooked / blockPlots.length) * 100}%` }} />
                <div className="h-full bg-sky-500" style={{ width: `${(blkConv / blockPlots.length) * 100}%` }} />
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {rights.canCreate && blkConvertibleIds.length > 0 && (
              <button
                type="button"
                onClick={() => toggleBlockConvertible(blockPlots)}
                className={cn(GRID_BTN, "h-8 px-2.5 text-xs")}
                title={allBlkSelected ? "Deselect plots in this block" : "Select all convertible plots in this block"}
              >
                <CheckSquare size={12} /> {allBlkSelected ? "Deselect block" : "Select available"}
              </button>
            )}
            {rights.canEdit && (
              <button type="button" onClick={() => openLayout(block.BlockId)} className={cn(GRID_BTN, "h-8 px-2.5 text-xs")}>
                <Network size={12} /> Layout &amp; neighbours
              </button>
            )}
          </div>
        </header>

        <div className="p-3.5">
          {blockPlots.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">No plots in this block yet.</p>
          ) : placed.length > 0 ? (
            <div className="overflow-x-auto thin-scroll pb-1">
              <div
                className="grid gap-2"
                style={{
                  gridTemplateColumns: `repeat(${gridCols}, minmax(${denseLayout ? 116 : 144}px, 1fr))`,
                  gridTemplateRows: `repeat(${gridRows}, ${denseLayout ? 76 : 96}px)`,
                }}
              >
                {placed.map((plot) => renderCard(plot, { gridRow: (plot.GridRow as number) + 1, gridColumn: (plot.GridCol as number) + 1 }))}
              </div>
            </div>
          ) : (
            <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${denseLayout ? 128 : 158}px, 1fr))` }}>
              {blockPlots.map((plot) => renderCard(plot))}
            </div>
          )}

          {placed.length > 0 && unplaced.length > 0 && (
            <div className="mt-4 pt-3.5 border-t border-dashed border-border">
              <p className="mb-2.5 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                Not placed on layout yet · <span className={NUM}>{unplaced.length}</span>
              </p>
              <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${denseLayout ? 128 : 158}px, 1fr))` }}>
                {unplaced.map((plot) => renderCard(plot))}
              </div>
            </div>
          )}
        </div>
      </section>
    );
  };

  const renderMobilePlotCard = (plot: Plot) => {
    const status = plotStatus(plot);
    const available = status.kind === "available";
    const totalVal = plotTotalValue(plot);
    return (
      <article key={`plot-card-${plot.Id}`} onClick={() => openView(plot)} className="rounded-lg border border-border bg-card p-3.5 shadow-sm space-y-2.5 cursor-pointer">
        <header className="flex items-start justify-between gap-2">
          <div>
            <div className={cn("text-sm font-semibold text-foreground", NUM)}>{plot.PlotName}</div>
            <div className="text-xs text-muted-foreground">{plot.ProjectName} · Block {plot.BlockName}</div>
          </div>
          <GridToneMark text={status.label} tone={status.tone} />
        </header>
        <div className="grid grid-cols-3 gap-2 text-xs pt-2 border-t border-border/70">
          <div>
            <span className="block text-[0.625rem] uppercase tracking-wider text-muted-foreground">Area</span>
            <span className={cn("font-medium", NUM)}>{sqft(plot.AreaSqFt)}</span>
          </div>
          <div>
            <span className="block text-[0.625rem] uppercase tracking-wider text-muted-foreground">Rate</span>
            <span className={cn("font-medium", NUM)}>{rupees(plot.RatePerSqFt)}</span>
          </div>
          <div>
            <span className="block text-[0.625rem] uppercase tracking-wider text-muted-foreground">Value</span>
            <span className={cn("font-semibold", NUM)}>{totalVal ? rupees(totalVal) : "—"}</span>
          </div>
        </div>
        {(rights.canEdit || rights.canDelete) && (
          <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-border/70" onClick={(e) => e.stopPropagation()}>
            {rights.canEdit && (
              <button type="button" onClick={() => openEdit(plot)} disabled={!available} className={cn(GRID_BTN, "h-7 px-2.5 text-xs")}>
                <Pencil size={12} /> Edit
              </button>
            )}
            {rights.canDelete && (
              <button type="button" onClick={() => deletePlot(plot)} disabled={!available} className={cn(GRID_BTN, "h-7 px-2.5 text-xs text-destructive")}>
                <Trash2 size={12} /> Delete
              </button>
            )}
          </div>
        )}
      </article>
    );
  };

  const tabCounts: Record<StatusTab, number> = {
    all: stats.total,
    available: stats.available,
    locked: stats.locked,
    booked: stats.booked,
    converted: stats.converted,
  };

  const pct = (n: number) => (stats.total > 0 ? Math.round((n / stats.total) * 100) : 0);

  return (
    <div className="space-y-4">
      {ask.node}
      <Breadcrumbs items={[{ label: "Dashboard", path: "/crm/dashboard" }, { label: "CRM", path: "/crm/dashboard" }, { label: "Setup", path: "/crm/setup/auto-project-setup" }, { label: "Plot Master", path: "/crm/setup/plot-master" }]} />

      {/* Page Hero Header — matches Booking & Application */}
      <section className="rounded-xl border border-border bg-card px-5 py-4 flex flex-wrap items-center justify-between gap-4 shadow-sm">
        <div className="min-w-0">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">CivilierERP · CRM · Setup</p>
          <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-foreground">Plot Master</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Manage site layouts, plot availability, facing premiums, and plot-to-villa conversions.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => refetch()} disabled={isFetching} className={cn(GRID_BTN, "w-9 !px-0")} title="Refresh" aria-label="Refresh">
            <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
          </button>
          <button type="button" onClick={() => navigate("/crm/setup/auto-project-setup")} className={GRID_BTN}>
            <SlidersHorizontal size={13} /> Configure plots
          </button>
          {(rights.canCreate || rights.canEdit || rights.canDelete) && (
            <button type="button" onClick={() => setFacingsOpen(true)} className={GRID_BTN}>
              <Compass size={13} /> Facings
            </button>
          )}
          <button type="button" onClick={() => setVillaTypesOpen(true)} className={GRID_BTN}>
            <Building2 size={13} /> Villa types
          </button>
          {rights.canCreate && (
            <button type="button" onClick={openCreate} className={cn(GRID_KEY_BRAND, "h-9 px-3.5")}>
              <Plus size={13} /> Add plot
            </button>
          )}
        </div>
      </section>

      {/* 4 Executive Summary Cards — clean, non-redundant metrics */}
      <section aria-label="Inventory summary" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-border bg-card p-4 shadow-sm flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">Total Inventory</span>
            <span className="h-7 w-7 rounded-lg bg-muted flex items-center justify-center text-foreground/80"><Layers size={14} /></span>
          </div>
          <div>
            <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
              {isLoading ? "…" : stats.total.toLocaleString("en-IN")}
            </div>
            <p className="mt-1 text-xs text-muted-foreground tabular-nums">
              {stats.totalAreaSqFt > 0 ? `${stats.totalAreaSqFt.toLocaleString("en-IN")} sq ft` : "Area pending"}
              {stats.totalLandValue > 0 ? ` · ${rupees(stats.totalLandValue)}` : ""}
            </p>
          </div>
        </div>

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
            <span className="h-7 w-7 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400"><CheckCircle2 size={14} /></span>
          </div>
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <span className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.available.toLocaleString("en-IN")}
              </span>
              <span className={cn("text-xs font-semibold text-emerald-600 dark:text-emerald-400", NUM)}>{pct(stats.available)}%</span>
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
            "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-amber-500/50",
            (statusTab === "booked" || statusTab === "locked") ? "border-amber-500 ring-1 ring-amber-500/30" : "border-border",
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">Locked &amp; Booked</span>
            <span className="h-7 w-7 rounded-lg bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400"><Lock size={14} /></span>
          </div>
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <span className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : (stats.locked + stats.booked).toLocaleString("en-IN")}
              </span>
              <span className={cn("text-xs text-muted-foreground", NUM)}>
                {stats.locked} held · {stats.booked} booked
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded-full bg-muted overflow-hidden flex">
              <div className="h-full bg-amber-500 transition-all" style={{ width: `${pct(stats.locked)}%` }} />
              <div className="h-full bg-rose-500 transition-all" style={{ width: `${pct(stats.booked)}%` }} />
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setStatusTab(statusTab === "converted" ? "all" : "converted"); setPage(1); }}
          className={cn(
            "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-sky-500/50",
            statusTab === "converted" ? "border-sky-500 ring-1 ring-sky-500/30" : "border-border",
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">Converted to Villas</span>
            <span className="h-7 w-7 rounded-lg bg-sky-500/10 flex items-center justify-center text-sky-600 dark:text-sky-400"><Home size={14} /></span>
          </div>
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <span className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.converted.toLocaleString("en-IN")}
              </span>
              <span className={cn("text-xs font-semibold text-sky-600 dark:text-sky-400", NUM)}>{pct(stats.converted)}%</span>
            </div>
            <div className="mt-2 h-1.5 w-full rounded-full bg-muted overflow-hidden">
              <div className="h-full rounded-full bg-sky-500 transition-all" style={{ width: `${pct(stats.converted)}%` }} />
            </div>
          </div>
        </button>
      </section>

      {/* Main Inventory Card */}
      <div className={cn(GRID_CARD, "rounded-xl overflow-hidden")}>
        <GridTabs
          label="Plot status"
          active={statusTab}
          onChange={(k) => { setStatusTab(k); setPage(1); }}
          tabs={STATUS_TABS.map((t) => ({ key: t.key, label: t.label, count: tabCounts[t.key] }))}
          end={
            <div className="py-1.5 flex items-center gap-2">
              {viewMode === "map" && (
                <button
                  type="button"
                  onClick={() => setDenseLayout((d) => !d)}
                  className={cn(GRID_BTN, "h-9 px-2.5 text-xs", denseLayout && "bg-muted text-foreground border-foreground/25")}
                  title={denseLayout ? "Switch to comfortable cards" : "Switch to compact cards"}
                >
                  <LayoutGrid size={12} /> <span className="hidden sm:inline">{denseLayout ? "Compact" : "Comfortable"}</span>
                </button>
              )}
              <GridSegment
                label="Plot view"
                value={viewMode}
                onChange={setViewMode}
                options={[
                  { key: "map", label: "Layout", icon: MapIcon },
                  { key: "list", label: "Table", icon: List },
                ]}
              />
            </div>
          }
        />

        {/* Filter & Action Toolbar */}
        <div className="px-3 py-2.5 flex flex-wrap items-center gap-2 border-b border-border">
          <GridSearch value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="Search plot, survey, project, villa…" />

          <Select value={projectId} onValueChange={(v) => { setProjectId(v); setBlockId(ALL); setSelectedIds([]); setPage(1); }}>
            <SelectTrigger className="w-auto min-w-[155px] h-9 rounded-md text-xs" aria-label="Project">
              <SelectValue placeholder="All projects" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All projects</SelectItem>
              {projects.map(([id, name]) => <SelectItem key={id} value={String(id)}>{name}</SelectItem>)}
            </SelectContent>
          </Select>

          <Select value={blockId} onValueChange={(v) => { setBlockId(v); setSelectedIds([]); setPage(1); }}>
            <SelectTrigger className="w-auto min-w-[130px] h-9 rounded-md text-xs" aria-label="Block">
              <SelectValue placeholder="All blocks" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All blocks</SelectItem>
              {blocks.map((block) => <SelectItem key={block.BlockId} value={String(block.BlockId)}>Block {block.BlockName}</SelectItem>)}
            </SelectContent>
          </Select>

          {facings.length > 0 && (
            <Select value={facingFilter} onValueChange={(v) => { setFacingFilter(v); setPage(1); }}>
              <SelectTrigger className="w-auto min-w-[125px] h-9 rounded-md text-xs" aria-label="Facing">
                <SelectValue placeholder="All facings" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All facings</SelectItem>
                {facings.map((f) => <SelectItem key={f.Id} value={f.Code}>{f.Name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}

          {stats.cornerCount > 0 && (
            <GridToggleChip label="Corner plots" on={cornerOnly} count={stats.cornerCount} onChange={(on) => { setCornerOnly(on); setPage(1); }} />
          )}

          {hasAnyFilters && (
            <button type="button" onClick={clearFilters} className={GRID_BTN}>
              Clear filters
            </button>
          )}

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {rights.canEdit && (
              <button
                type="button"
                onClick={() => toolbarLayoutBlock != null && openLayout(toolbarLayoutBlock)}
                disabled={toolbarLayoutBlock == null}
                title={toolbarLayoutBlock == null ? "Pick a block (or select plots from one block) to edit its layout" : "Arrange plots and set neighbours"}
                className={GRID_BTN}
              >
                <Network size={13} /> <span className="hidden sm:inline">Layout &amp; neighbours</span>
              </button>
            )}
            {viewMode === "list" && <GridColumnChooser cols={COLS} prefs={prefs} onChange={setPrefs} />}
            <button
              type="button"
              onClick={() => exportGrid(sortedList, COLS.filter((c) => c.id !== "actions" && (c.locked || !prefs.hidden.includes(c.id))), "plot-master")}
              disabled={!sortedList.length}
              className={GRID_BTN}
              title="Export visible plots"
            >
              <Download size={13} /> <span className="hidden md:inline">Export</span>
            </button>
            {rights.canCreate && (
              <button
                type="button"
                onClick={openConversion}
                disabled={!selectedPlots.length}
                title={selectedPlots.length ? "Convert selected plots into villas" : "Tick one or more available/booked plots first"}
                className={cn(GRID_KEY_BRAND, "h-9 px-3.5")}
              >
                <ArrowRight size={13} /> Build villas{selectedPlots.length > 0 ? ` (${selectedPlots.length})` : ""}
              </button>
            )}
          </div>
        </div>

        {/* Bulk Selection Bar */}
        {selectedPlots.length > 0 && (
          <GridBulkBar count={selectedPlots.length} onClear={() => setSelectedIds([])}>
            <span className="text-xs text-muted-foreground tabular-nums">
              {totalSelectedArea.toLocaleString("en-IN")} sq ft combined
              {totalSelectedValue > 0 ? ` · ${rupees(totalSelectedValue)} est. land value` : ""}
            </span>
            {!selectionIsCompatible && selectedPlots.length > 1 && (
              <span className="text-xs font-medium text-destructive">
                Plots must be in the same project and block to convert.
              </span>
            )}
            {rights.canCreate && (
              <button type="button" onClick={openConversion} disabled={!selectionIsCompatible} className={cn(GRID_KEY_BRAND, "h-7 px-3 text-xs")}>
                <ArrowRight size={12} /> Build villas
              </button>
            )}
          </GridBulkBar>
        )}

        {/* View Content */}
        {viewMode === "map" ? (
          <div className="p-4 space-y-4 bg-muted/15">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Available</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-amber-500" /> Applied / Held</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-rose-500" /> Booked</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-sky-500" /> Converted</span>
              </div>
              <span className="text-[0.6875rem]">Click any plot to inspect · Tick plots to build villas</span>
            </div>

            {isLoading ? (
              <div className="rounded-xl border border-border bg-card p-10 text-center text-sm text-muted-foreground">Loading plots…</div>
            ) : error ? (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-8 text-center text-sm text-destructive">
                {(error as Error)?.message || "Could not load Plot Master."}
              </div>
            ) : blockSections.length === 0 ? (
              <div className="rounded-xl border border-border bg-card p-10 text-center space-y-2">
                <p className="text-sm font-medium text-foreground">No plots match these filters.</p>
                {hasAnyFilters && (
                  <button type="button" onClick={clearFilters} className={GRID_BTN}>Clear filters</button>
                )}
              </div>
            ) : (
              <div className="space-y-4">{blockSections.map(renderSection)}</div>
            )}
          </div>
        ) : (
          <CrmGrid
            cols={COLS}
            prefs={prefs}
            onPrefs={setPrefs}
            rows={pagedRows}
            rowKey={(p) => p.Id}
            noRowNumbers
            mobileCardRenderer={renderMobilePlotCard}
            loading={isLoading}
            fetching={isFetching}
            error={error ? (error as Error)?.message || "Could not load Plot Master." : null}
            onRetry={() => refetch()}
            sort={sort}
            onSort={(k) => {
              setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: "asc" }));
              setPage(1);
            }}
            onRowClick={(p) => openView(p)}
            activeKey={detailPlot?.Id ?? null}
            selected={rights.canCreate ? selectedMap : undefined}
            onSelect={rights.canCreate ? handleGridSelect : undefined}
            empty={hasAnyFilters ? "No plots match these filters. Clear filters to see all plots." : "No plots added yet."}
            page={page}
            pageSize={pageSize}
            total={sortedList.length}
            onPage={setPage}
            onPageSize={(s) => { setPageSize(s); setPage(1); }}
          />
        )}
      </div>

      <FacingsDialog open={facingsOpen} onOpenChange={setFacingsOpen} canCreate={rights.canCreate} canEdit={rights.canEdit} canDelete={rights.canDelete} />

      <PlotLayoutEditor
        open={layoutState != null}
        onOpenChange={(open) => { if (!open) setLayoutState(null); }}
        blockId={layoutState?.blockId ?? null}
        title={layoutBlockInfo ? `${layoutBlockInfo.ProjectName} / ${layoutBlockInfo.BlockName}` : ""}
        plots={layoutState ? plots.filter((plot) => plot.BlockId === layoutState.blockId) : []}
        initialMode={layoutState?.mode}
        initialFocusId={layoutState?.focusId}
        onSaved={() => {
          queryClient.invalidateQueries({ queryKey: ["plot-master"] });
          queryClient.invalidateQueries({ queryKey: ["plot-layout"] });
        }}
      />

      <ConvertDialog
        open={convertOpen}
        onOpenChange={setConvertOpen}
        plots={selectedPlots}
        layoutTypes={layoutTypes}
        canManageTypes={rights.canEdit}
        onManageTypes={() => setVillaTypesOpen(true)}
        onDone={(keepIds) => setSelectedIds(keepIds)}
      />

      <VillaTypesDialog
        open={villaTypesOpen}
        onOpenChange={setVillaTypesOpen}
        projects={Array.from(new Map(blockCatalog.map((block) => [block.ProjectId, { ProjectId: block.ProjectId, ProjectName: block.ProjectName }])).values())}
        initialProjectId={projectId !== ALL ? Number(projectId) : null}
        layoutTypes={layoutTypes}
        selectedPlotIds={selectedPlots.length > 0 && selectedPlots.every((plot) => plot.ProjectId === selectedPlots[0].ProjectId) ? selectedPlots.map((plot) => plot.Id) : []}
        selectedProjectId={selectedPlots[0]?.ProjectId ?? null}
        onPlotsChanged={() => queryClient.invalidateQueries({ queryKey: ["plot-master"] })}
        canCreate={rights.canCreate}
        canEdit={rights.canEdit}
        canDelete={rights.canDelete}
      />

      <PlotDetailDialog
        plot={detailPlot}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        canCreate={rights.canCreate}
        canEdit={rights.canEdit}
        canDelete={rights.canDelete}
        confirm={ask.confirm}
        facingName={facingName}
        onPlotChange={(patch) => setDetailPlot((p) => (p ? { ...p, ...patch } : p))}
        onEdit={(plot) => { setDetailOpen(false); openEdit(plot); }}
        onNeighbours={(plot) => { setDetailOpen(false); openLayout(plot.BlockId, "neighbours", plot.Id); }}
        onConvert={openSingleConvert}
      />

      <PlotEditDialog
        open={editOpen}
        onOpenChange={closeEdit}
        creating={creatingPlot}
        draft={plotDraft}
        setDraft={setPlotDraft}
        projects={projects}
        blockCatalog={blockCatalog}
        facings={facings}
        facingsFailed={facingsFailed}
        canManageFacings={rights.canCreate || rights.canEdit}
        onManageFacings={() => setFacingsOpen(true)}
        saving={savingPlot}
        onSave={savePlot}
      />
    </div>
  );
};

export default CrmPlotMaster;
