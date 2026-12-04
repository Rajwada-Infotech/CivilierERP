import React, { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  Car,
  Download,
  ExternalLink,
  Hash,
  IndianRupee,
  Layers,
  LayoutGrid,
  Lock,
  Pencil,
  Plus,
  Power,
  Printer,
  RefreshCw,
  Sparkles,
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
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { cn, naturalCompare } from "@/lib/utils";
import {
  ALL,
  BLOCKS_API,
  DROPDOWN_API,
  PARKING_API,
  bulkUpdateParkingRateStatus,
  deleteParkingRate,
  fmtINR,
  normalizeParkingRates,
  printParkingMasterSchedule,
  printParkingRateCard,
  projectBelongsToCompany,
  toggleParkingRateStatus,
  type BlockOption,
  type CompanyOption,
  type ParkingRateRow,
  type ParkingStatusTab,
  type ProjectOption,
  type RawParkingRate,
} from "./parkingMaster/config";
import { ParkingWorkspaceDialog } from "./parkingMaster/ParkingWorkspaceDialog";
import { ParkingMatrixBoard } from "./parkingMaster/ParkingMatrixBoard";
import {
  SLOT_API,
  bulkUpdateParkingSlotStatus,
  deleteParkingSlot,
  normalizeParkingSlots,
  printParkingSlotCard,
  toggleParkingSlotStatus,
  type ParkingSlotRow,
  type RawParkingSlot,
  type SlotStatusTab,
} from "./parkingSlotMaster/config";
import { ParkingSlotWorkspaceDialog } from "./parkingSlotMaster/ParkingSlotWorkspaceDialog";
import { BulkSlotGeneratorDialog } from "./parkingSlotMaster/BulkSlotGeneratorDialog";
import { BulkAssignSlotsDialog } from "./parkingSlotMaster/BulkAssignSlotsDialog";

type MasterWorkspace = "board" | "rates" | "slots";

const RATE_COLS_KEY = "crm-parking-master-cols";
const RATE_VIEWS_KEY = "crm-parking-master-views";
const SLOT_COLS_KEY = "crm-parking-slot-master-cols";
const SLOT_VIEWS_KEY = "crm-parking-slot-master-views";
const NUM = "tabular-nums";

export default function ParkingMaster() {
  const queryClient = useQueryClient();
  const ask = useSheetAsk();
  const [searchParams, setSearchParams] = useSearchParams();

  const rateRights = usePageRights("followup-parking-master");
  const slotRights = usePageRights("followup-parking-slot-master");
  const canCreateRate = rateRights.canCreate;
  const canEditRate = rateRights.canEdit;
  const canDeleteRate = rateRights.canDelete;
  const canCreateSlot = slotRights.canCreate || rateRights.canCreate;
  const canEditSlot = slotRights.canEdit || rateRights.canEdit;
  const canDeleteSlot = slotRights.canDelete || rateRights.canDelete;
  const canExportAny = rateRights.canExport || slotRights.canExport;

  const tabParam = searchParams.get("tab");
  const workspace: MasterWorkspace =
    tabParam === "slots" ? "slots" : tabParam === "rates" ? "rates" : "board";

  const setWorkspace = (next: MasterWorkspace) => {
    const sp = new URLSearchParams(searchParams);
    if (next === "board") sp.delete("tab");
    else sp.set("tab", next);
    setSearchParams(sp, { replace: true });
    setPage(1);
  };

  // Shared filters
  const [search, setSearch] = useState("");
  const [companyFilter, setCompanyFilter] = useState(ALL);
  const [projectFilter, setProjectFilter] = useState(ALL);
  const [blockFilter, setBlockFilter] = useState(ALL);
  const [typeFilter, setTypeFilter] = useState(ALL);

  // Per-workspace status tab & sorting
  const [rateStatusTab, setRateStatusTab] = useState<ParkingStatusTab>("all");
  const [slotStatusTab, setSlotStatusTab] = useState<SlotStatusTab>("all");
  const [rateSort, setRateSort] = useState<CrmSort>({ key: "projectName", dir: "asc" });
  const [slotSort, setSlotSort] = useState<CrmSort>({ key: "slotNo", dir: "asc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [selectedRates, setSelectedRates] = useState<Map<string | number, ParkingRateRow>>(new Map());
  const [selectedSlots, setSelectedSlots] = useState<Map<string | number, ParkingSlotRow>>(new Map());
  const [bulkBusy, setBulkBusy] = useState(false);

  // Dialogs & Contextual Presets
  const [rateWsOpen, setRateWsOpen] = useState(false);
  const [rateWsRowId, setRateWsRowId] = useState<number | null>(null);
  const [rateWsTab, setRateWsTab] = useState<"details" | "inspector">("details");
  const [ratePreset, setRatePreset] = useState<{
    companyId?: string;
    projectId?: string;
    blockId?: string;
    parkingType?: string;
  } | null>(null);

  const [slotWsOpen, setSlotWsOpen] = useState(false);
  const [slotWsRowId, setSlotWsRowId] = useState<number | null>(null);
  const [slotWsTab, setSlotWsTab] = useState<"details" | "inspector">("details");

  const [bulkGenOpen, setBulkGenOpen] = useState(false);
  const [bulkGenPreset, setBulkGenPreset] = useState<{
    companyId?: string;
    projectId?: string;
    blockId?: string;
    parkingType?: string;
  } | null>(null);
  const [bulkAssignOpen, setBulkAssignOpen] = useState(false);

  // Queries
  const {
    data: rawRates = [],
    isLoading: ratesLoading,
    isFetching: ratesFetching,
    error: ratesError,
    refetch: refetchRates,
  } = useQuery<RawParkingRate[]>({
    queryKey: ["parking-master"],
    queryFn: async () => {
      const res = await fetchWithAuth(PARKING_API);
      if (!res.ok) throw new Error("Failed to fetch parking rates");
      return res.json();
    },
  });

  const {
    data: rawSlots = [],
    isLoading: slotsLoading,
    isFetching: slotsFetching,
    error: slotsError,
    refetch: refetchSlots,
  } = useQuery<RawParkingSlot[]>({
    queryKey: ["parking-slot-master"],
    queryFn: async () => {
      const res = await fetchWithAuth(SLOT_API);
      if (!res.ok) throw new Error("Failed to fetch parking slots");
      return res.json();
    },
  });

  const { data: parkingTypes = ["Open", "Covered", "Stilt", "Basement", "Mechanical"] } = useQuery<string[]>({
    queryKey: ["parking-master-types"],
    queryFn: async () => {
      const res = await fetchWithAuth(`${PARKING_API}/types`);
      return res.ok ? res.json() : ["Open", "Covered", "Stilt", "Basement", "Mechanical"];
    },
    staleTime: 10 * 60_000,
  });

  const { data: dropdownData } = useQuery<{ companies: CompanyOption[]; projects: ProjectOption[] }>({
    queryKey: ["business-dropdown-parking-master"],
    queryFn: async () => {
      const res = await fetchWithAuth(DROPDOWN_API);
      if (!res.ok) return { companies: [], projects: [] };
      const data = await res.json();
      return {
        companies: Array.isArray(data?.companies) ? data.companies : [],
        projects: Array.isArray(data?.projects) ? data.projects : [],
      };
    },
    staleTime: 5 * 60_000,
  });

  const { data: blocks = [] } = useQuery<BlockOption[]>({
    queryKey: ["parking-master-all-blocks"],
    queryFn: async () => {
      const res = await fetchWithAuth(BLOCKS_API);
      return res.ok ? res.json() : [];
    },
    staleTime: 2 * 60_000,
  });

  const companies = useMemo(() => dropdownData?.companies ?? [], [dropdownData?.companies]);
  const projects = useMemo(() => dropdownData?.projects ?? [], [dropdownData?.projects]);

  const rateRows = useMemo(
    () => normalizeParkingRates(rawRates, projects, companies),
    [rawRates, projects, companies],
  );

  const slotRows = useMemo(
    () => normalizeParkingSlots(rawSlots, projects, companies),
    [rawSlots, projects, companies],
  );

  const rateWsRow = useMemo(
    () => (rateWsRowId != null ? rateRows.find((r) => r.id === rateWsRowId) ?? null : null),
    [rateRows, rateWsRowId],
  );

  const slotWsRow = useMemo(
    () => (slotWsRowId != null ? slotRows.find((r) => r.id === slotWsRowId) ?? null : null),
    [slotRows, slotWsRowId],
  );

  const invalidateAll = useCallback(async () => {
    const keys = [
      ["parking-master"],
      ["parking-inspector"],
      ["parking-slot-master"],
      ["parking-slot-inspector"],
      ["block-master"],
      ["crm-parking-matrix"],
      ["crm-auto-project-setup-status"],
    ];
    await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  }, [queryClient]);

  useLiveData("any", () => {
    void invalidateAll();
  });

  const projectOptions = useMemo(
    () => projects.filter((p) => projectBelongsToCompany(p, companyFilter)),
    [projects, companyFilter],
  );

  const blockOptions = useMemo(() => {
    if (projectFilter === ALL) return [];
    return blocks.filter((b) => String(b.ProjectId) === projectFilter);
  }, [blocks, projectFilter]);

  // Unified KPIs
  const stats = useMemo(() => {
    const totalRates = rateRows.length;
    const activeRates = rateRows.filter((r) => r.isActive).length;
    const inactiveRates = totalRates - activeRates;
    const blockOverrides = rateRows.filter((r) => r.isBlockOverride).length;
    const projectWide = totalRates - blockOverrides;
    const allottedRates = rateRows.filter((r) => r.inUse).length;
    const totalAllotments = rateRows.reduce((sum, r) => sum + r.activeAllotmentCount, 0);

    const totalSlots = slotRows.length;
    const availableSlots = slotRows.filter((s) => s.status === "Available").length;
    const lockedSlots = slotRows.filter((s) => s.isLocked).length;
    const blockedSlots = slotRows.filter((s) => s.status === "Blocked").length;
    const noBlockSlots = slotRows.filter((s) => !s.blockId).length;
    const unratedSlots = slotRows.filter((s) => s.effectiveTotal == null).length;
    const availableValue = slotRows
      .filter((s) => s.status === "Available")
      .reduce((sum, s) => sum + (s.effectiveTotal ?? 0), 0);
    const bookedValue = slotRows
      .filter((s) => s.status === "Booked" || s.status === "Allotted")
      .reduce((sum, s) => sum + (s.effectiveTotal ?? 0), 0);

    return {
      totalRates,
      activeRates,
      inactiveRates,
      blockOverrides,
      projectWide,
      allottedRates,
      totalAllotments,
      totalSlots,
      availableSlots,
      lockedSlots,
      blockedSlots,
      noBlockSlots,
      unratedSlots,
      availableValue,
      bookedValue,
    };
  }, [rateRows, slotRows]);

  // Filtered & sorted Rates
  const filteredRates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rateRows.filter((r) => {
      if (workspace === "rates") {
        if (rateStatusTab === "active" && !r.isActive) return false;
        if (rateStatusTab === "inactive" && r.isActive) return false;
        if (rateStatusTab === "block_override" && !r.isBlockOverride) return false;
        if (rateStatusTab === "project_wide" && r.isBlockOverride) return false;
        if (rateStatusTab === "allotted" && !r.inUse) return false;
      }

      if (companyFilter !== ALL && r.companyId !== companyFilter) return false;
      if (projectFilter !== ALL && r.projectId !== projectFilter) return false;
      if (blockFilter !== ALL && r.blockId && r.blockId !== blockFilter) return false;
      if (typeFilter !== ALL && r.parkingType !== typeFilter) return false;

      if (q) {
        const hay = `${r.companyName} ${r.projectName} ${r.blockName} ${r.parkingType} ${r.scopeLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rateRows, workspace, rateStatusTab, companyFilter, projectFilter, blockFilter, typeFilter, search]);

  const sortedRates = useMemo(() => {
    const dir = rateSort.dir === "desc" ? -1 : 1;
    return [...filteredRates].sort((a, b) => {
      switch (rateSort.key) {
        case "projectName":
          return (
            naturalCompare(a.projectName, b.projectName) * dir ||
            naturalCompare(a.blockName, b.blockName) ||
            naturalCompare(a.parkingType, b.parkingType)
          );
        case "scopeLabel":
          return naturalCompare(a.scopeLabel, b.scopeLabel) * dir;
        case "parkingType":
          return naturalCompare(a.parkingType, b.parkingType) * dir;
        case "charge":
          return (a.charge - b.charge) * dir;
        case "gstRate":
          return (a.gstRate - b.gstRate) * dir;
        case "totalWithGst":
          return (a.totalWithGst - b.totalWithGst) * dir;
        case "activeSlotCount":
          return (a.activeSlotCount - b.activeSlotCount) * dir;
        case "activeAllotmentCount":
          return (a.activeAllotmentCount - b.activeAllotmentCount) * dir;
        case "isActive":
          return (Number(a.isActive) - Number(b.isActive)) * dir;
        default:
          return 0;
      }
    });
  }, [filteredRates, rateSort]);

  // Filtered & sorted Slots
  const filteredSlots = useMemo(() => {
    const q = search.trim().toLowerCase();
    return slotRows.filter((r) => {
      if (workspace === "slots") {
        if (slotStatusTab === "available" && r.status !== "Available") return false;
        if (slotStatusTab === "locked" && !r.isLocked) return false;
        if (slotStatusTab === "blocked" && r.status !== "Blocked") return false;
        if (slotStatusTab === "no_block" && r.blockId) return false;
        if (slotStatusTab === "unrated" && r.effectiveTotal != null) return false;
      }

      if (companyFilter !== ALL && r.companyId !== companyFilter) return false;
      if (projectFilter !== ALL && r.projectId !== projectFilter) return false;
      if (blockFilter !== ALL && r.blockId !== blockFilter) return false;
      if (typeFilter !== ALL && r.parkingType !== typeFilter) return false;

      if (q) {
        const hay = `${r.slotNo} ${r.projectName} ${r.blockName} ${r.parkingType} ${r.status} ${r.lockBookingNo || ""} ${r.lockApplicantName || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [slotRows, workspace, slotStatusTab, companyFilter, projectFilter, blockFilter, typeFilter, search]);

  const sortedSlots = useMemo(() => {
    const dir = slotSort.dir === "desc" ? -1 : 1;
    return [...filteredSlots].sort((a, b) => {
      switch (slotSort.key) {
        case "projectName":
          return (
            naturalCompare(a.projectName, b.projectName) * dir ||
            naturalCompare(a.blockName, b.blockName) ||
            naturalCompare(a.slotNo, b.slotNo)
          );
        case "blockName":
          return naturalCompare(a.blockName, b.blockName) * dir || naturalCompare(a.slotNo, b.slotNo);
        case "slotNo":
          return (
            naturalCompare(a.projectName, b.projectName) ||
            naturalCompare(a.blockName, b.blockName) ||
            naturalCompare(a.slotNo, b.slotNo) * dir
          );
        case "parkingType":
          return naturalCompare(a.parkingType, b.parkingType) * dir;
        case "applicableTotal":
          return ((a.effectiveTotal ?? -1) - (b.effectiveTotal ?? -1)) * dir;
        case "status":
          return naturalCompare(a.status, b.status) * dir;
        default:
          return 0;
      }
    });
  }, [filteredSlots, slotSort]);

  const activeTotal = workspace === "rates" ? sortedRates.length : sortedSlots.length;
  const totalPages = Math.max(1, Math.ceil(activeTotal / pageSize));
  const safePage = Math.min(page, totalPages);

  const pagedRates = useMemo(
    () => sortedRates.slice((safePage - 1) * pageSize, safePage * pageSize),
    [sortedRates, safePage, pageSize],
  );
  const pagedSlots = useMemo(
    () => sortedSlots.slice((safePage - 1) * pageSize, safePage * pageSize),
    [sortedSlots, safePage, pageSize],
  );

  // Handlers — Rates
  const openCreateRate = useCallback(
    (preset?: { companyId?: string; projectId?: string; blockId?: string; parkingType?: string }) => {
      setRateWsRowId(null);
      setRatePreset(preset || null);
      setRateWsTab("details");
      setRateWsOpen(true);
    },
    [],
  );

  const openRateWorkspace = useCallback((row: ParkingRateRow, initialTab: "details" | "inspector" = "details") => {
    setRateWsRowId(row.id);
    setRatePreset(null);
    setRateWsTab(initialTab);
    setRateWsOpen(true);
  }, []);

  const jumpToSlotsTab = useCallback(
    (preset: { companyId?: string; projectId: string; blockId?: string; parkingType?: string }) => {
      if (preset.companyId) setCompanyFilter(preset.companyId);
      setProjectFilter(preset.projectId);
      setBlockFilter(preset.blockId || ALL);
      setTypeFilter(preset.parkingType || ALL);
      setSlotStatusTab("all");
      setWorkspace("slots");
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchParams],
  );

  const handleToggleRateStatus = useCallback(
    async (row: ParkingRateRow) => {
      try {
        const res = await toggleParkingRateStatus(row.id, !row.isActive);
        toast.success(res.message);
        await invalidateAll();
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : "Failed to update rate status");
      }
    },
    [invalidateAll],
  );

  const handleDeleteRate = useCallback(
    async (row: ParkingRateRow) => {
      if (row.inUse) {
        toast.warning("This parking rate has been allotted to bookings and cannot be deleted. Deactivate it instead.");
        return;
      }
      const ok = await ask.confirm(
        `Deactivate "${row.parkingType}" parking rate (${fmtINR(row.totalWithGst)}) for ${row.projectName} (${row.scopeLabel})?`,
        { okLabel: "Deactivate", danger: true },
      );
      if (!ok) return;
      try {
        const res = await deleteParkingRate(row.id);
        toast.success(res.message);
        setSelectedRates((prev) => {
          if (!prev.has(row.id)) return prev;
          const next = new Map(prev);
          next.delete(row.id);
          return next;
        });
        await invalidateAll();
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : "Failed to deactivate parking rate");
      }
    },
    [ask, invalidateAll],
  );

  const handleBulkRateStatus = async (targetActive: boolean) => {
    const targets = Array.from(selectedRates.values()).filter((r) => r.isActive !== targetActive);
    if (!targets.length) {
      toast.info(`All selected rates are already ${targetActive ? "active" : "inactive"}.`);
      return;
    }
    const ok = await ask.confirm(
      `${targetActive ? "Activate" : "Deactivate"} ${targets.length} selected parking rate${targets.length === 1 ? "" : "s"}?`,
      { okLabel: targetActive ? "Activate" : "Deactivate" },
    );
    if (!ok) return;
    setBulkBusy(true);
    try {
      const res = await bulkUpdateParkingRateStatus(targets.map((r) => r.id), targetActive);
      toast.success(res.message);
      setSelectedRates(new Map());
      await invalidateAll();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Bulk update failed");
    } finally {
      setBulkBusy(false);
    }
  };

  // Handlers — Slots
  const openCreateSlot = () => {
    setSlotWsRowId(null);
    setSlotWsTab("details");
    setSlotWsOpen(true);
  };

  const openBulkGenerator = useCallback(
    (preset?: { companyId?: string; projectId?: string; blockId?: string; parkingType?: string }) => {
      setBulkGenPreset(preset || null);
      setBulkGenOpen(true);
    },
    [],
  );

  const openSlotWorkspace = useCallback((row: ParkingSlotRow, initialTab: "details" | "inspector" = "details") => {
    setSlotWsRowId(row.id);
    setSlotWsTab(initialTab);
    setSlotWsOpen(true);
  }, []);

  const handleToggleSlotStatus = useCallback(
    async (row: ParkingSlotRow) => {
      if (row.isLocked) {
        toast.warning(`Slot ${row.slotNo} is ${row.lockReason} and cannot be toggled.`);
        return;
      }
      try {
        const res = await toggleParkingSlotStatus(row.id, !row.isActive);
        toast.success(res.message);
        await invalidateAll();
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : "Failed to update slot status");
      }
    },
    [invalidateAll],
  );

  const handleDeleteSlot = useCallback(
    async (row: ParkingSlotRow) => {
      if (row.isLocked) {
        toast.warning(`Slot ${row.slotNo} is ${row.lockReason} and cannot be deleted.`);
        return;
      }
      const ok = await ask.confirm(
        `Permanently delete parking slot "${row.slotNo}" in ${row.projectName}?`,
        { okLabel: "Delete slot", danger: true },
      );
      if (!ok) return;
      try {
        const res = await deleteParkingSlot(row.id);
        toast.success(res.message);
        setSelectedSlots((prev) => {
          if (!prev.has(row.id)) return prev;
          const next = new Map(prev);
          next.delete(row.id);
          return next;
        });
        await invalidateAll();
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : "Failed to delete parking slot");
      }
    },
    [ask, invalidateAll],
  );

  const handleBulkSlotStatus = async (targetActive: boolean) => {
    const targets = Array.from(selectedSlots.values()).filter((r) => !r.isLocked && r.isActive !== targetActive);
    if (!targets.length) {
      toast.info("No unlocked selected slots need a status change.");
      return;
    }
    const ok = await ask.confirm(
      `${targetActive ? "Activate" : "Block"} ${targets.length} unlocked parking slot${targets.length === 1 ? "" : "s"}?`,
      { okLabel: targetActive ? "Activate" : "Block" },
    );
    if (!ok) return;
    setBulkBusy(true);
    try {
      const res = await bulkUpdateParkingSlotStatus(targets.map((r) => r.id), targetActive);
      toast.success(res.message);
      setSelectedSlots(new Map());
      await invalidateAll();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Bulk status update failed");
    } finally {
      setBulkBusy(false);
    }
  };

  // Columns — Rates
  const rateCols: GridCol<ParkingRateRow>[] = useMemo(
    () => [
      {
        id: "projectName",
        label: "Project",
        sortKey: "projectName",
        csv: (r) => `${r.projectName} (${r.companyName})`,
        cell: (r) => (
          <div className="min-w-0">
            <button
              type="button"
              onClick={() => openRateWorkspace(r, "inspector")}
              className="font-medium text-foreground hover:text-primary hover:underline text-left truncate block max-w-[220px]"
            >
              {r.projectName}
            </button>
            <div className="text-[11px] text-muted-foreground truncate">{r.companyName}</div>
          </div>
        ),
      },
      {
        id: "scopeLabel",
        label: "Block / Scope",
        sortKey: "scopeLabel",
        csv: (r) => r.scopeLabel,
        cell: (r) => (
          <GridToneMark
            tone={r.isBlockOverride ? "moving" : "draft"}
            text={r.isBlockOverride ? `Block: ${r.blockName}` : "Project-Wide"}
          />
        ),
      },
      {
        id: "parkingType",
        label: "Type",
        sortKey: "parkingType",
        csv: (r) => r.parkingType,
        cell: (r) => (
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <Car className="h-3.5 w-3.5 text-muted-foreground" />
            {r.parkingType}
          </span>
        ),
      },
      {
        id: "charge",
        label: "Base Charge",
        align: "right",
        sortKey: "charge",
        csv: (r) => r.charge,
        cell: (r) => <span className={cn("font-medium", NUM)}>{fmtINR(r.charge)}</span>,
      },
      {
        id: "gstRate",
        label: "GST %",
        align: "right",
        sortKey: "gstRate",
        csv: (r) => r.gstRate,
        cell: (r) => <span className={cn("text-muted-foreground", NUM)}>{r.gstRate}%</span>,
      },
      {
        id: "totalWithGst",
        label: "Total (Incl. GST)",
        align: "right",
        sortKey: "totalWithGst",
        csv: (r) => r.totalWithGst,
        cell: (r) => <span className={cn("font-semibold text-foreground", NUM)}>{fmtINR(r.totalWithGst)}</span>,
      },
      {
        id: "activeSlotCount",
        label: "Slots",
        align: "right",
        sortKey: "activeSlotCount",
        csv: (r) => r.activeSlotCount,
        cell: (r) => (
          <button
            type="button"
            onClick={() =>
              jumpToSlotsTab({
                companyId: r.companyId,
                projectId: r.projectId,
                blockId: r.blockId || undefined,
                parkingType: r.parkingType,
              })
            }
            className={cn("text-xs text-primary hover:underline font-medium", NUM)}
            title="View matching slots in Slots workspace"
          >
            {r.activeSlotCount}
          </button>
        ),
      },
      {
        id: "activeAllotmentCount",
        label: "Allotments",
        align: "right",
        sortKey: "activeAllotmentCount",
        csv: (r) => r.activeAllotmentCount,
        cell: (r) => (
          <div className={cn("text-xs", NUM)}>
            {r.inUse ? (
              <button
                type="button"
                onClick={() => openRateWorkspace(r, "inspector")}
                className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 hover:underline font-medium"
                title="View booking allotments (delete locked)"
              >
                <Lock className="h-3 w-3" />
                {r.activeAllotmentCount}
                {r.totalAllotmentCount > r.activeAllotmentCount ? ` (${r.totalAllotmentCount})` : ""}
              </button>
            ) : (
              <span className="text-muted-foreground">0</span>
            )}
          </div>
        ),
      },
      {
        id: "isActive",
        label: "Status",
        sortKey: "isActive",
        csv: (r) => (r.isActive ? "Active" : "Inactive"),
        cell: (r) => (
          <GridToneMark tone={r.isActive ? "done" : "stopped"} text={r.isActive ? "Active" : "Inactive"} />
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
              {
                label: "360° Rate & Allotments",
                icon: ExternalLink,
                onClick: () => openRateWorkspace(r, "inspector"),
              },
              {
                label: "View Matching Slots",
                icon: Hash,
                onClick: () =>
                  jumpToSlotsTab({
                    companyId: r.companyId,
                    projectId: r.projectId,
                    blockId: r.blockId || undefined,
                    parkingType: r.parkingType,
                  }),
              },
              ...(canEditRate
                ? [
                    {
                      label: "Edit Rate",
                      icon: Pencil,
                      onClick: () => openRateWorkspace(r, "details"),
                    },
                    {
                      label: r.isActive ? "Deactivate" : "Activate",
                      icon: Power,
                      onClick: () => handleToggleRateStatus(r),
                    },
                  ]
                : []),
              {
                label: "Print Rate Card",
                icon: Printer,
                onClick: () => printParkingRateCard(r),
              },
              ...(canDeleteRate && !r.inUse
                ? [
                    {
                      label: "Deactivate / Delete",
                      icon: Trash2,
                      danger: true,
                      onClick: () => handleDeleteRate(r),
                    },
                  ]
                : []),
            ]}
          />
        ),
      },
    ],
    [openRateWorkspace, jumpToSlotsTab, canEditRate, canDeleteRate, handleToggleRateStatus, handleDeleteRate],
  );

  // Columns — Slots
  const slotCols: GridCol<ParkingSlotRow>[] = useMemo(
    () => [
      {
        id: "slotNo",
        label: "Slot No.",
        sortKey: "slotNo",
        csv: (r) => r.slotNo,
        cell: (r) => (
          <button
            type="button"
            onClick={() => openSlotWorkspace(r, "inspector")}
            className={cn("font-semibold text-foreground hover:text-primary hover:underline", NUM)}
          >
            {r.slotNo}
          </button>
        ),
      },
      {
        id: "projectName",
        label: "Project",
        sortKey: "projectName",
        csv: (r) => `${r.projectName} (${r.companyName})`,
        cell: (r) => (
          <div className="min-w-0">
            <div className="font-medium text-foreground truncate max-w-[200px]">{r.projectName}</div>
            <div className="text-[11px] text-muted-foreground truncate">{r.companyName}</div>
          </div>
        ),
      },
      {
        id: "blockName",
        label: "Block",
        sortKey: "blockName",
        csv: (r) => r.blockName || "No block",
        cell: (r) =>
          r.blockName ? (
            <span className="text-foreground">{r.blockName}</span>
          ) : (
            <span className="text-xs text-destructive font-medium">No block</span>
          ),
      },
      {
        id: "parkingType",
        label: "Type",
        sortKey: "parkingType",
        csv: (r) => r.parkingType,
        cell: (r) => (
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <Car className="h-3.5 w-3.5 text-muted-foreground" />
            {r.parkingType}
          </span>
        ),
      },
      {
        id: "applicableTotal",
        label: "Applicable Rate",
        align: "right",
        sortKey: "applicableTotal",
        csv: (r) => (r.effectiveTotal != null ? r.effectiveTotal : "Unrated"),
        cell: (r) =>
          r.applicableTotal != null ? (
            <div className="text-right">
              <div className={cn("font-medium text-foreground", NUM)}>{fmtINR(r.applicableTotal)}</div>
              <div className="text-[11px] text-muted-foreground">
                {r.isBlockRateOverride ? "Block override" : "Project rate"}
              </div>
            </div>
          ) : r.allottedTotalAmount != null ? (
            <div className="text-right">
              <div className={cn("font-medium text-foreground", NUM)}>{fmtINR(r.allottedTotalAmount)}</div>
              <div className="text-[11px] text-muted-foreground">Allotted price</div>
            </div>
          ) : canCreateRate ? (
            <button
              type="button"
              onClick={() =>
                openCreateRate({
                  companyId: r.companyId,
                  projectId: r.projectId,
                  blockId: r.blockId || undefined,
                  parkingType: r.parkingType,
                })
              }
              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400 hover:bg-amber-500/20"
            >
              <Plus className="h-3 w-3" />
              Configure Rate
            </button>
          ) : (
            <span className="text-xs text-amber-700 dark:text-amber-400 font-medium">No rate</span>
          ),
      },
      {
        id: "status",
        label: "Status",
        sortKey: "status",
        csv: (r) => r.status,
        cell: (r) => (
          <div className="space-y-0.5">
            <GridToneMark tone={r.statusTone} text={r.status} />
            {r.lockBookingNo && (
              <div className="text-[11px] text-muted-foreground">
                {r.lockBookingNo}
                {r.lockApplicantName ? ` · ${r.lockApplicantName}` : ""}
              </div>
            )}
          </div>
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
              {
                label: "360° Slot & Allotments",
                icon: ExternalLink,
                onClick: () => openSlotWorkspace(r, "inspector"),
              },
              ...(canEditSlot && !r.isLocked
                ? [
                    {
                      label: "Edit Slot",
                      icon: Pencil,
                      onClick: () => openSlotWorkspace(r, "details"),
                    },
                    {
                      label: r.isActive ? "Block / Deactivate" : "Activate",
                      icon: Power,
                      onClick: () => handleToggleSlotStatus(r),
                    },
                  ]
                : []),
              {
                label: "Print Slot Card",
                icon: Printer,
                onClick: () => printParkingSlotCard(r),
              },
              ...(canDeleteSlot && !r.isLocked
                ? [
                    {
                      label: "Delete Slot",
                      icon: Trash2,
                      danger: true,
                      onClick: () => handleDeleteSlot(r),
                    },
                  ]
                : []),
            ]}
          />
        ),
      },
    ],
    [openSlotWorkspace, openCreateRate, canCreateRate, canEditSlot, canDeleteSlot, handleToggleSlotStatus, handleDeleteSlot],
  );

  const [ratePrefs, setRatePrefs] = useGridPrefs(RATE_COLS_KEY, rateCols);
  const [slotPrefs, setSlotPrefs] = useGridPrefs(SLOT_COLS_KEY, slotCols);

  const activeStatus = workspace === "rates" ? rateStatusTab : workspace === "slots" ? slotStatusTab : "all";
  const hasFilters = Boolean(
    search.trim() ||
      companyFilter !== ALL ||
      projectFilter !== ALL ||
      blockFilter !== ALL ||
      typeFilter !== ALL ||
      activeStatus !== "all",
  );

  const clearFilters = () => {
    setRateStatusTab("all");
    setSlotStatusTab("all");
    setSearch("");
    setCompanyFilter(ALL);
    setProjectFilter(ALL);
    setBlockFilter(ALL);
    setTypeFilter(ALL);
    setPage(1);
  };

  const applySavedView = (v: GridSavedView) => {
    if (workspace === "rates") {
      setRateStatusTab((v.status as ParkingStatusTab) || "all");
      if (v.sort) setRateSort(v.sort);
    } else if (workspace === "slots") {
      setSlotStatusTab((v.status as SlotStatusTab) || "all");
      if (v.sort) setSlotSort(v.sort);
    }
    setSearch(v.search || "");
    const cFilter = (v.extra?.companyFilter as string) || (v.cpb?.companyId || ALL);
    const pFilter = (v.extra?.projectFilter as string) || (v.cpb?.projectId || ALL);
    const bFilter = (v.extra?.blockFilter as string) || (v.cpb?.blockId || ALL);
    const tFilter = (v.extra?.typeFilter as string) || ALL;
    setCompanyFilter(cFilter || ALL);
    setProjectFilter(pFilter || ALL);
    setBlockFilter(bFilter || ALL);
    setTypeFilter(tFilter || ALL);
    if (v.pageSize) setPageSize(v.pageSize);
    setPage(1);
  };

  const handleSort = (sortKey: string) => {
    if (workspace === "rates") {
      setRateSort((prev) =>
        prev.key === sortKey ? { key: sortKey, dir: prev.dir === "asc" ? "desc" : "asc" } : { key: sortKey, dir: "asc" },
      );
    } else {
      setSlotSort((prev) =>
        prev.key === sortKey ? { key: sortKey, dir: prev.dir === "asc" ? "desc" : "asc" } : { key: sortKey, dir: "asc" },
      );
    }
  };

  const isFetchingAny = ratesFetching || slotsFetching;
  const isLoadingAny = ratesLoading || slotsLoading;

  const handleRefreshAll = () => {
    void Promise.all([refetchRates(), refetchSlots()]);
  };

  const handleExportCurrent = () => {
    if (workspace === "rates" || (workspace === "board" && sortedSlots.length === 0)) {
      exportGrid(sortedRates, rateCols, "parking-rates-filtered");
    } else {
      exportGrid(sortedSlots, slotCols, "parking-slots-filtered");
    }
  };

  const queryError = ratesError || slotsError;

  return (
    <div className="space-y-4">
      <Breadcrumbs items={["Dashboard", "Follow-Up", "Setup", "Parking Master"]} />

      <CrmAppPage
        icon={Car}
        section="CRM · Setup"
        title="Parking Master"
        subtitle="Unified parking pricing (project-wide & block overrides), numbered slot inventory, and live booking/hold tracking."
        actions={
          <>
            <button
              type="button"
              onClick={handleRefreshAll}
              disabled={isFetchingAny}
              className={GRID_BTN}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", isFetchingAny && "animate-spin")} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => printParkingMasterSchedule(sortedRates, sortedSlots)}
              disabled={sortedRates.length === 0 && sortedSlots.length === 0}
              className={GRID_BTN}
              title="Print unified Parking Rates & Slots schedule"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Schedule
            </button>
            {canExportAny && (
              <button
                type="button"
                onClick={handleExportCurrent}
                disabled={workspace === "rates" ? sortedRates.length === 0 : sortedSlots.length === 0 && sortedRates.length === 0}
                className={GRID_BTN}
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
            )}
            {canCreateRate && (
              <button
                type="button"
                onClick={() => openCreateRate()}
                className={workspace === "rates" ? GRID_BTN_BRAND : GRID_BTN}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Rate
              </button>
            )}
            {canCreateSlot && (
              <>
                <button
                  type="button"
                  onClick={() => openBulkGenerator()}
                  className={workspace === "board" ? GRID_BTN_BRAND : GRID_BTN}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Generate Slots
                </button>
                <button
                  type="button"
                  onClick={openCreateSlot}
                  className={workspace === "slots" ? GRID_BTN_BRAND : GRID_BTN}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Slot
                </button>
              </>
            )}
          </>
        }
      >
        {/* Unified KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => {
              setWorkspace("rates");
              setRateStatusTab("all");
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50",
              workspace === "rates" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Parking Rates</span>
              <span className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <IndianRupee size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoadingAny ? "…" : stats.totalRates.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {stats.projectWide} project-wide · {stats.blockOverrides} block overrides
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setWorkspace("slots");
              setSlotStatusTab("all");
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-emerald-500/50",
              workspace === "slots" && slotStatusTab === "all"
                ? "border-emerald-500 ring-1 ring-emerald-500/30"
                : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Parking Slots</span>
              <span className="h-7 w-7 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <Hash size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoadingAny ? "…" : stats.totalSlots.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {stats.availableSlots} available · {stats.blockedSlots} blocked
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setWorkspace("slots");
              setSlotStatusTab("locked");
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-amber-500/50",
              workspace === "slots" && slotStatusTab === "locked"
                ? "border-amber-500 ring-1 ring-amber-500/30"
                : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Booked / Held</span>
              <span className="h-7 w-7 rounded-lg bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400">
                <Lock size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoadingAny ? "…" : stats.lockedSlots.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                {stats.bookedValue > 0
                  ? `${fmtINR(stats.bookedValue)} bkd · ${fmtINR(stats.availableValue)} avail`
                  : `${stats.totalAllotments} active rate allotment(s)`}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setWorkspace("slots");
              setSlotStatusTab(stats.unratedSlots > 0 ? "unrated" : "no_block");
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-rose-500/50",
              workspace === "slots" && (slotStatusTab === "unrated" || slotStatusTab === "no_block")
                ? "border-rose-500 ring-1 ring-rose-500/30"
                : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Needs Attention</span>
              <span className="h-7 w-7 rounded-lg bg-rose-500/10 flex items-center justify-center text-rose-600 dark:text-rose-400">
                <AlertTriangle size={14} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoadingAny ? "…" : (stats.unratedSlots + stats.noBlockSlots).toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {stats.unratedSlots} unrated · {stats.noBlockSlots} no block
              </p>
            </div>
          </button>
        </div>

        {/* Unified Workspace Card */}
        <div className={cn(GRID_CARD, "p-4 space-y-3")}>
          {queryError && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive">
              <span>{(queryError as Error).message || "Failed to load parking data."}</span>
              <button type="button" onClick={handleRefreshAll} className={GRID_BTN}>
                Retry
              </button>
            </div>
          )}
          {workspace === "board" ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border">
              <div className="text-xs text-muted-foreground">
                Live project &amp; block parking board — click any slot tile to inspect, or configure missing rates inline.
              </div>
              <GridSegment<MasterWorkspace>
                label="Parking workspace"
                value={workspace}
                onChange={setWorkspace}
                options={[
                  { key: "board", label: "Overview", icon: LayoutGrid },
                  { key: "rates", label: "Rates", icon: IndianRupee },
                  { key: "slots", label: "Slots", icon: Hash },
                ]}
              />
            </div>
          ) : workspace === "rates" ? (
            <GridTabs
              active={rateStatusTab}
              label="Parking rate status filter"
              onChange={(v) => { setRateStatusTab(v as ParkingStatusTab); setPage(1); }}
              tabs={[
                { key: "all", label: "All Rates", count: stats.totalRates },
                { key: "active", label: "Active", count: stats.activeRates },
                { key: "inactive", label: "Inactive", count: stats.inactiveRates },
                { key: "block_override", label: "Block Overrides", count: stats.blockOverrides },
                { key: "project_wide", label: "Project-Wide", count: stats.projectWide },
                { key: "allotted", label: "Allotted", count: stats.allottedRates },
              ]}
              end={
                <div className="py-1.5">
                  <GridSegment<MasterWorkspace>
                    label="Parking workspace"
                    value={workspace}
                    onChange={setWorkspace}
                    options={[
                      { key: "board", label: "Overview", icon: LayoutGrid },
                      { key: "rates", label: "Rates", icon: IndianRupee },
                      { key: "slots", label: "Slots", icon: Hash },
                    ]}
                  />
                </div>
              }
            />
          ) : (
            <GridTabs
              active={slotStatusTab}
              label="Parking slot status filter"
              onChange={(v) => { setSlotStatusTab(v as SlotStatusTab); setPage(1); }}
              tabs={[
                { key: "all", label: "All Slots", count: stats.totalSlots },
                { key: "available", label: "Available", count: stats.availableSlots },
                { key: "locked", label: "Booked / Held", count: stats.lockedSlots },
                { key: "blocked", label: "Blocked", count: stats.blockedSlots },
                { key: "no_block", label: "No Block", count: stats.noBlockSlots },
                { key: "unrated", label: "Unrated", count: stats.unratedSlots },
              ]}
              end={
                <div className="py-1.5">
                  <GridSegment<MasterWorkspace>
                    label="Parking workspace"
                    value={workspace}
                    onChange={setWorkspace}
                    options={[
                      { key: "board", label: "Overview", icon: LayoutGrid },
                      { key: "rates", label: "Rates", icon: IndianRupee },
                      { key: "slots", label: "Slots", icon: Hash },
                    ]}
                  />
                </div>
              }
            />
          )}

          {/* Shared Filter Toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <GridSearch
              value={search}
              onChange={(v) => { setSearch(v); setPage(1); }}
              placeholder={
                workspace === "rates"
                  ? "Search project, block, type…"
                  : "Search slot, project, block, booking…"
              }
            />

            <select
              aria-label="Filter by Company"
              value={companyFilter}
              onChange={(e) => {
                setCompanyFilter(e.target.value);
                setProjectFilter(ALL);
                setBlockFilter(ALL);
                setPage(1);
              }}
              className={cn(GRID_INPUT, "w-full sm:w-40")}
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
              onChange={(e) => {
                setProjectFilter(e.target.value);
                setBlockFilter(ALL);
                setPage(1);
              }}
              className={cn(GRID_INPUT, "w-full sm:w-44")}
            >
              <option value={ALL}>All Projects</option>
              {projectOptions.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                </option>
              ))}
            </select>

            {projectFilter !== ALL && blockOptions.length > 0 && (
              <select
                aria-label="Filter by Block"
                value={blockFilter}
                onChange={(e) => { setBlockFilter(e.target.value); setPage(1); }}
                className={cn(GRID_INPUT, "w-full sm:w-40")}
              >
                <option value={ALL}>All Blocks</option>
                {blockOptions.map((b) => (
                  <option key={b.Id} value={String(b.Id)}>
                    {b.BlockName}
                  </option>
                ))}
              </select>
            )}

            <select
              aria-label="Filter by Parking Type"
              value={typeFilter}
              onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
              className={cn(GRID_INPUT, "w-full sm:w-36")}
            >
              <option value={ALL}>All Types</option>
              {parkingTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            {hasFilters && (
              <button type="button" onClick={clearFilters} className={cn(GRID_BTN, "text-muted-foreground")}>
                Reset filters
              </button>
            )}

            {workspace !== "board" && (
              <div className="ml-auto flex items-center gap-2">
                <span className="hidden xl:inline text-xs text-muted-foreground">
                  {workspace === "rates"
                    ? gridListMeta(sortedRates.length, rateCols, rateSort, hasFilters)
                    : gridListMeta(sortedSlots.length, slotCols, slotSort, hasFilters)}
                </span>
                {workspace === "rates" ? (
                  <>
                    <GridSavedViews
                      storageKey={RATE_VIEWS_KEY}
                      current={{
                        status: rateStatusTab,
                        search,
                        cpb: {
                          companyId: companyFilter === ALL ? "" : companyFilter,
                          projectId: projectFilter === ALL ? "" : projectFilter,
                          blockId: "",
                        },
                        sort: rateSort,
                        pageSize,
                        extra: { companyFilter, projectFilter, typeFilter },
                      }}
                      onApply={applySavedView}
                    />
                    <GridColumnChooser cols={rateCols} prefs={ratePrefs} onChange={setRatePrefs} />
                  </>
                ) : (
                  <>
                    <GridSavedViews
                      storageKey={SLOT_VIEWS_KEY}
                      current={{
                        status: slotStatusTab,
                        search,
                        cpb: {
                          companyId: companyFilter === ALL ? "" : companyFilter,
                          projectId: projectFilter === ALL ? "" : projectFilter,
                          blockId: blockFilter === ALL ? "" : blockFilter,
                        },
                        sort: slotSort,
                        pageSize,
                        extra: { companyFilter, projectFilter, blockFilter, typeFilter },
                      }}
                      onApply={applySavedView}
                    />
                    <GridColumnChooser cols={slotCols} prefs={slotPrefs} onChange={setSlotPrefs} />
                  </>
                )}
              </div>
            )}
          </div>

          {/* Bulk Action Bar */}
          {workspace === "rates" && selectedRates.size > 0 && (
            <GridBulkBar count={selectedRates.size} onClear={() => setSelectedRates(new Map())}>
              {canEditRate && (
                <>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkRateStatus(true)}
                    className={cn(GRID_KEY, "h-7 px-2.5")}
                  >
                    Activate
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkRateStatus(false)}
                    className={cn(GRID_KEY, "h-7 px-2.5")}
                  >
                    Deactivate
                  </button>
                </>
              )}
              {rateRights.canExport && (
                <button
                  type="button"
                  onClick={() => exportGrid(Array.from(selectedRates.values()), rateCols, "parking-rates-selected")}
                  className={cn(GRID_KEY, "h-7 px-2.5")}
                >
                  Export selected
                </button>
              )}
            </GridBulkBar>
          )}

          {workspace === "slots" && selectedSlots.size > 0 && (
            <GridBulkBar count={selectedSlots.size} onClear={() => setSelectedSlots(new Map())}>
              {canEditSlot && (
                <>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => setBulkAssignOpen(true)}
                    className={cn(GRID_KEY, "h-7 px-2.5")}
                  >
                    <Layers className="h-3 w-3 mr-1" />
                    Reassign Block / Type
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkSlotStatus(true)}
                    className={cn(GRID_KEY, "h-7 px-2.5")}
                  >
                    Activate
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkSlotStatus(false)}
                    className={cn(GRID_KEY, "h-7 px-2.5")}
                  >
                    Block / Deactivate
                  </button>
                </>
              )}
              {canExportAny && (
                <button
                  type="button"
                  onClick={() => exportGrid(Array.from(selectedSlots.values()), slotCols, "parking-slots-selected")}
                  className={cn(GRID_KEY, "h-7 px-2.5")}
                >
                  Export selected
                </button>
              )}
            </GridBulkBar>
          )}

          {/* Workspace Content */}
          {workspace === "board" ? (
            <ParkingMatrixBoard
              rates={filteredRates}
              slots={filteredSlots}
              hasSearch={Boolean(search.trim())}
              canCreateRate={canCreateRate}
              canEditRate={canEditRate}
              canCreateSlot={canCreateSlot}
              onInspectRate={openRateWorkspace}
              onConfigureRate={(preset) => openCreateRate(preset)}
              onInspectSlot={openSlotWorkspace}
              onGenerateSlots={(preset) => openBulkGenerator(preset)}
              onOpenSlotsTab={(preset) => jumpToSlotsTab(preset)}
            />
          ) : workspace === "rates" ? (
            <CrmGrid
              rows={pagedRates}
              cols={rateCols}
              prefs={ratePrefs}
              onPrefs={setRatePrefs}
              rowKey={(r) => r.id}
              loading={ratesLoading}
              fetching={ratesFetching}
              sort={rateSort}
              onSort={handleSort}
              selected={selectedRates}
              onSelect={setSelectedRates}
              page={safePage}
              pageSize={pageSize}
              total={sortedRates.length}
              onPage={setPage}
              onPageSize={(n) => { setPageSize(n); setPage(1); }}
              empty={
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">
                    {hasFilters ? "No matching parking rates" : "No parking rates configured yet"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {hasFilters
                      ? "Try clearing filters or switching status tabs."
                      : "Add a project-wide parking rate or block-specific override to get started."}
                  </p>
                </div>
              }
            />
          ) : (
            <CrmGrid
              rows={pagedSlots}
              cols={slotCols}
              prefs={slotPrefs}
              onPrefs={setSlotPrefs}
              rowKey={(r) => r.id}
              loading={slotsLoading}
              fetching={slotsFetching}
              sort={slotSort}
              onSort={handleSort}
              selected={selectedSlots}
              onSelect={setSelectedSlots}
              page={safePage}
              pageSize={pageSize}
              total={sortedSlots.length}
              onPage={setPage}
              onPageSize={(n) => { setPageSize(n); setPage(1); }}
              empty={
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">
                    {hasFilters ? "No matching parking slots" : "No parking slots created yet"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {hasFilters
                      ? "Try clearing filters or switching status tabs."
                      : "Use Add Slot or Generate Slots to create numbered slots for Parking Matrix."}
                  </p>
                </div>
              }
            />
          )}
        </div>
      </CrmAppPage>

      <ParkingWorkspaceDialog
        open={rateWsOpen}
        onOpenChange={setRateWsOpen}
        row={rateWsRow}
        initialTab={rateWsTab}
        companies={companies}
        projects={projects}
        blocks={blocks}
        parkingTypes={parkingTypes}
        existingRates={rateRows}
        defaultFilters={
          ratePreset || { companyId: companyFilter, projectId: projectFilter, blockId: blockFilter, parkingType: typeFilter }
        }
        canCreate={canCreateRate}
        canCreateSlot={canCreateSlot}
        canEdit={canEditRate}
        canDelete={canDeleteRate}
        onChanged={() => void invalidateAll()}
      />

      <ParkingSlotWorkspaceDialog
        open={slotWsOpen}
        onOpenChange={setSlotWsOpen}
        row={slotWsRow}
        initialTab={slotWsTab}
        companies={companies}
        projects={projects}
        blocks={blocks}
        parkingTypes={parkingTypes}
        existingSlots={slotRows}
        defaultFilters={{ companyId: companyFilter, projectId: projectFilter, blockId: blockFilter }}
        canCreate={canCreateSlot}
        canEdit={canEditSlot}
        canDelete={canDeleteSlot}
        onChanged={() => void invalidateAll()}
      />

      <BulkSlotGeneratorDialog
        open={bulkGenOpen}
        onOpenChange={setBulkGenOpen}
        companies={companies}
        projects={projects}
        blocks={blocks}
        parkingTypes={parkingTypes}
        existingSlots={slotRows}
        defaultFilters={
          bulkGenPreset || { companyId: companyFilter, projectId: projectFilter, blockId: blockFilter, parkingType: typeFilter }
        }
        onGenerated={() => void invalidateAll()}
      />

      <BulkAssignSlotsDialog
        open={bulkAssignOpen}
        onOpenChange={setBulkAssignOpen}
        selectedSlots={Array.from(selectedSlots.values())}
        blocks={blocks}
        parkingTypes={parkingTypes}
        onAssigned={() => {
          setSelectedSlots(new Map());
          void invalidateAll();
        }}
      />
    </div>
  );
}
