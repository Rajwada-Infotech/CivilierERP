import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Building2,
  Check,
  ExternalLink,
  Home,
  Loader2,
  Lock,
  Printer,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { unitTypeOptions, type LayoutType } from "@/api/unitBhkConfigApi";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_INPUT,
  GRID_KEY,
  GRID_KEY_DANGER,
  GridFormField,
  GridTabs,
  GridToneMark,
} from "@/components/crm/CrmDataTable";
import { cn, naturalCompare } from "@/lib/utils";
import {
  companiesOf,
  createUnit,
  fetchBlockUnitTypeSpecs,
  fetchUnitKinds,
  inr,
  printUnitCard,
  unitLockReason,
  updateUnit,
  type BlockOption,
  type BlockPlanTagRow,
  type CompanyOption,
  type PaymentPlanOption,
  type ProjectOption,
  type RoomSyncResult,
  type UnitRow,
} from "./config";
import { UnitInspectorTab } from "./UnitInspectorTab";

export type UnitWorkspaceTab = "overview" | "inspector";

interface UnitWorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  initialTab: UnitWorkspaceTab;
  unit: UnitRow | null;
  allUnits: UnitRow[];
  companies: CompanyOption[];
  projects: ProjectOption[];
  blocks: BlockOption[];
  blockPlanTags: BlockPlanTagRow[];
  paymentPlans: PaymentPlanOption[];
  layoutTypes: LayoutType[];
  defaultCompanyId?: string;
  defaultProjectId?: string;
  defaultBlockId?: string;
  canEdit: boolean;
  canDelete: boolean;
  onSaved: () => Promise<void>;
  onRequestDelete?: (unit: UnitRow) => void;
}

const STATUS_TONE: Record<UnitRow["status"], "done" | "waiting" | "stopped" | "draft"> = {
  Available: "done",
  "On Hold": "waiting",
  Applied: "waiting",
  Booked: "stopped",
  Blocked: "draft",
};

function notifyRoomSync(base: string, roomSync: RoomSyncResult) {
  const parts: string[] = [];
  if (roomSync?.added) parts.push(`${roomSync.added} room(s) added (${roomSync.layout})`);
  if (roomSync?.renamed) parts.push(`${roomSync.renamed} room(s) renamed`);
  if (roomSync?.deactivated) parts.push(`${roomSync.deactivated} unused room(s) deactivated`);
  toast.success(parts.length ? `${base} — ${parts.join(", ")}` : base);
  if (roomSync?.keptWithWork?.length) {
    toast.warning(`Kept ${roomSync.keptWithWork.join(", ")} — has DPR work recorded.`);
  }
}

export const UnitWorkspaceDialog: React.FC<UnitWorkspaceDialogProps> = ({
  open,
  onOpenChange,
  mode,
  initialTab,
  unit,
  allUnits,
  companies,
  projects,
  blocks,
  blockPlanTags,
  paymentPlans,
  layoutTypes,
  defaultCompanyId = "",
  defaultProjectId = "",
  defaultBlockId = "",
  canEdit,
  canDelete,
  onSaved,
  onRequestDelete,
}) => {
  const navigate = useNavigate();
  const [tab, setTab] = useState<UnitWorkspaceTab>(initialTab);

  // Form state
  const [companyId, setCompanyId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [blockId, setBlockId] = useState("");
  const [unitName, setUnitName] = useState("");
  const [floorNo, setFloorNo] = useState("");
  const [unitType, setUnitType] = useState("");
  const [unitKind, setUnitKind] = useState("");
  const [openTerrace, setOpenTerrace] = useState("");
  const [ratePerSqFt, setRatePerSqFt] = useState("");
  const [paymentPlanIds, setPaymentPlanIds] = useState<string[]>([]);
  const [isActive, setIsActive] = useState(true);
  const [planSearch, setPlanSearch] = useState("");
  const [saving, setSaving] = useState(false);

  const isCreate = mode === "create";
  const lockText = !isCreate && unit ? unitLockReason(unit) : null;
  const readOnlyOverview = !isCreate && (!canEdit || Boolean(lockText));

  useEffect(() => {
    if (!open) return;
    setTab(isCreate ? "overview" : initialTab);
    setPlanSearch("");
    if (isCreate) {
      const initProj = defaultProjectId
        ? projects.find((p) => String(p.id) === defaultProjectId)
        : undefined;
      const derivedCompany =
        defaultCompanyId ||
        (initProj ? String(initProj.company_id) : companies.length === 1 ? String(companies[0].id) : "");
      setCompanyId(derivedCompany);
      setProjectId(defaultProjectId || "");
      setBlockId(defaultBlockId || "");
      setUnitName("");
      setFloorNo("");
      setUnitType("");
      setUnitKind("");
      setOpenTerrace("");
      setRatePerSqFt("");
      setPaymentPlanIds([]);
      setIsActive(true);
    } else if (unit) {
      setCompanyId(unit.companyId);
      setProjectId(unit.projectId);
      setBlockId(unit.blockId);
      setUnitName(unit.unitName);
      setFloorNo(unit.floorNo != null ? String(unit.floorNo) : "");
      setUnitType(unit.unitType);
      setUnitKind(unit.unitKind);
      setOpenTerrace(unit.ownTerrace != null ? String(unit.ownTerrace) : "");
      // Store blank when unit matches Block Spec rate so BlockSpec remains authoritative unless customized
      const matchesSpecRate =
        unit.ownRate != null && unit.specRate != null && Math.abs(unit.ownRate - unit.specRate) <= 0.01;
      setRatePerSqFt(unit.ownRate != null && !matchesSpecRate ? String(unit.ownRate) : "");
      setPaymentPlanIds(unit.paymentPlanIds);
      setIsActive(unit.isActive);
    }
  }, [open, isCreate, initialTab, unit, companies, projects, defaultCompanyId, defaultProjectId, defaultBlockId]);

  const availableProjects = useMemo(() => {
    if (!companyId) return [];
    return projects
      .filter((p) => companiesOf(p).includes(companyId))
      .sort((a, b) => naturalCompare(a.name, b.name));
  }, [projects, companyId]);

  const availableBlocks = useMemo(() => {
    if (!projectId) return [];
    const list = blocks.filter((b) => String(b.ProjectId) === projectId);
    // Preserve unit's existing block if that block was later deactivated (omitted from active /blocks lookup)
    if (
      !isCreate &&
      unit &&
      unit.blockId &&
      unit.projectId === projectId &&
      !list.some((b) => String(b.Id) === unit.blockId)
    ) {
      list.push({
        Id: Number(unit.blockId),
        Name: `${unit.blockName || `Block #${unit.blockId}`} (Inactive)`,
        ProjectId: Number(unit.projectId),
      });
    }
    return list.sort((a, b) => naturalCompare(a.Name, b.Name));
  }, [blocks, projectId, isCreate, unit]);

  // Live Block RERA Spec preview for currently chosen (blockId, unitType)
  const parsedBlockId = parseInt(blockId, 10);
  const { data: blockSpecs = [], isFetching: specsFetching } = useQuery({
    queryKey: ["block-unit-type-specs", parsedBlockId],
    queryFn: () => fetchBlockUnitTypeSpecs(parsedBlockId),
    enabled: open && Number.isFinite(parsedBlockId) && parsedBlockId > 0,
    staleTime: 60_000,
  });

  // Scoped asset kinds allowed by ProjectType / BlockType
  const { data: scopedKinds = [] } = useQuery({
    queryKey: ["unit-master-kinds", projectId || "all", blockId || "all"],
    queryFn: () => fetchUnitKinds({ projectId: projectId || undefined, blockId: blockId || undefined }),
    enabled: open,
    staleTime: 60_000,
  });

  // Payment plan cascade (Block -> Project -> Global)
  const { plans, scopeNote } = useMemo(() => {
    const active = paymentPlans.filter((p) => Boolean(p.IsActive));
    if (!projectId) return { plans: [] as PaymentPlanOption[], scopeNote: "" };
    const blkRow = blockId ? blockPlanTags.find((b) => String(b.Id) === blockId) : undefined;
    const blkIds = blkRow?.PaymentPlanIds
      ? String(blkRow.PaymentPlanIds).split(",").map((x) => x.trim()).filter(Boolean)
      : [];
    if (blkIds.length) {
      return {
        plans: active.filter((p) => blkIds.includes(String(p.Id))),
        scopeNote: "Showing this Block's tagged payment plans.",
      };
    }
    const projTagged = active.filter(
      (p) => p.ProjectIds && String(p.ProjectIds).split(",").includes(projectId),
    );
    if (projTagged.length) {
      return {
        plans: projTagged,
        scopeNote: "Block has no custom plans — showing this Project's tagged plans.",
      };
    }
    return {
      plans: active,
      scopeNote: "Neither Block nor Project has tagged plans — showing all active plans.",
    };
  }, [paymentPlans, blockPlanTags, projectId, blockId]);

  const filteredPlans = useMemo(() => {
    const q = planSearch.trim().toLowerCase();
    if (!q) return plans;
    return plans.filter((p) => p.PlanName.toLowerCase().includes(q));
  }, [plans, planSearch]);

  // Live duplicate-unit check (Project + Block + UnitName)
  const duplicateUnit = useMemo(() => {
    const trimmed = unitName.trim().toLowerCase();
    if (!projectId || !blockId || !trimmed) return null;
    return (
      allUnits.find(
        (u) =>
          u.projectId === projectId &&
          u.blockId === blockId &&
          u.unitName.trim().toLowerCase() === trimmed &&
          (isCreate || u.id !== unit?.id),
      ) ?? null
    );
  }, [allUnits, projectId, blockId, unitName, isCreate, unit]);

  // Live Block+UnitType RERA Spec (works on Create AND when switching Block/Type on Edit)
  const specMatchesForm =
    !isCreate && unit && unit.blockId === blockId && unit.unitType === unitType;
  const matchedLiveSpec = useMemo(() => {
    if (!blockId || !unitType) return null;
    const norm = unitType.trim().toLowerCase();
    return blockSpecs.find((s) => s.UnitType.trim().toLowerCase() === norm) ?? null;
  }, [blockId, unitType, blockSpecs]);

  const specCarpet =
    matchedLiveSpec?.CarpetAreaSqFt ?? (specMatchesForm ? unit.specCarpet ?? unit.carpetArea : null);
  const specBuiltUp =
    matchedLiveSpec?.BuiltUpAreaSqFt ?? (specMatchesForm ? unit.specBuiltUp ?? unit.builtUpArea : null);
  const specSbu =
    matchedLiveSpec?.SuperBuiltUpAreaSqFt ?? (specMatchesForm ? unit.specSbu ?? unit.saleableArea : null);
  const specRate =
    matchedLiveSpec?.BaseRatePerSqFt ?? (specMatchesForm ? unit.specRate : null);

  const effectiveRate = ratePerSqFt !== "" ? parseFloat(ratePerSqFt) : specRate;
  const liveBasePrice =
    specSbu != null && effectiveRate != null && Number.isFinite(effectiveRate) && effectiveRate > 0 && specSbu > 0
      ? Math.round(specSbu * effectiveRate)
      : null;

  const layoutOpts = useMemo(
    () => unitTypeOptions(layoutTypes, !isCreate ? unit?.unitType : undefined),
    [layoutTypes, isCreate, unit],
  );

  const handleCompanyChange = (nextCid: string) => {
    setCompanyId(nextCid);
    const validProj =
      nextCid && projectId
        ? projects.some((p) => String(p.id) === projectId && companiesOf(p).includes(nextCid))
        : false;
    if (!validProj) {
      setProjectId("");
      setBlockId("");
      setPaymentPlanIds([]);
    }
  };

  const handleProjectChange = (nextPid: string) => {
    setProjectId(nextPid);
    const validBlk =
      nextPid && blockId
        ? blocks.some((b) => String(b.Id) === blockId && String(b.ProjectId) === nextPid)
        : false;
    if (!validBlk) setBlockId("");
    setPaymentPlanIds([]);
  };

  const handleSave = async () => {
    if (!companyId) {
      toast.warning("Select a Company first");
      return;
    }
    if (!projectId) {
      toast.warning("Select a Project");
      return;
    }
    if (!blockId) {
      toast.warning("Select a Block");
      return;
    }
    const cleanName = unitName.trim();
    if (!cleanName) {
      toast.warning("Unit Name is required");
      return;
    }
    if (floorNo === "" || !Number.isFinite(parseInt(floorNo, 10))) {
      toast.warning("Floor No. is required");
      return;
    }
    if (duplicateUnit && (duplicateUnit.isActive || !isCreate)) {
      toast.error(`Unit "${cleanName}" already exists in this Block.`);
      return;
    }

    const parsedRate = ratePerSqFt !== "" ? parseFloat(ratePerSqFt) : specRate ?? null;
    const payload = {
      ProjectId: parseInt(projectId, 10),
      BlockId: parseInt(blockId, 10),
      UnitName: cleanName,
      FloorNo: parseInt(floorNo, 10),
      UnitType: unitType || null,
      UnitKind: unitKind || undefined,
      // Keep existing per-unit values on same Block+Type; pull new Block RERA Spec when switched
      CarpetAreaSqFt: specMatchesForm ? unit.ownCarpet : null,
      BuiltUpAreaSqFt: specMatchesForm ? unit.ownBuiltUp : null,
      SuperBuiltUpAreaSqFt: specMatchesForm ? unit.ownSbu : null,
      OpenTerraceAreaSqFt: openTerrace !== "" ? parseFloat(openTerrace) : null,
      RatePerSqFt: parsedRate,
      PaymentPlanIds: paymentPlanIds.map((x) => parseInt(x, 10)).filter(Number.isFinite),
      IsActive: isActive,
    };

    setSaving(true);
    try {
      if (isCreate) {
        const res = await createUnit(payload);
        notifyRoomSync("Unit added", res.roomSync ?? null);
      } else if (unit) {
        const res = await updateUnit(unit.id, payload);
        notifyRoomSync("Unit updated", res.roomSync ?? null);
      }
      await onSaved();
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to save unit");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col p-0 gap-0 overflow-hidden">
        <DialogHeader className="px-5 pt-4 pb-3 border-b border-border bg-card space-y-1.5">
          <div className="flex flex-wrap items-start justify-between gap-3 pr-7">
            <div className="flex items-start gap-3 min-w-0">
              <span className="w-9 h-9 rounded-md bg-primary text-primary-foreground flex items-center justify-center shrink-0 mt-0.5">
                <Home size={18} />
              </span>
              <div className="min-w-0">
                <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground truncate">
                  {isCreate
                    ? "CRM · Setup · New Unit"
                    : `${unit?.projectName || "Project"} · ${unit?.blockName || "Block"}`}
                </div>
                <div className="flex items-center gap-2 flex-wrap mt-0.5">
                  <DialogTitle className="text-base font-bold leading-snug">
                    {isCreate ? "Add New Unit" : unit?.unitName || "Unit Workspace"}
                  </DialogTitle>
                  {!isCreate && unit && (
                    <GridToneMark text={unit.status} tone={STATUS_TONE[unit.status]} />
                  )}
                  {lockText && (
                    <span className="inline-flex items-center gap-1 h-5 px-2 rounded-full border border-amber-500/35 bg-amber-500/10 text-[0.6875rem] font-medium text-amber-700 dark:text-amber-300">
                      <Lock size={10} /> {lockText}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {!isCreate && unit && (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => printUnitCard(unit)}
                  className={cn(GRID_KEY, "h-8 px-2.5")}
                  title="Print Unit Card"
                >
                  <Printer size={13} /> <span className="hidden sm:inline">Print</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onOpenChange(false);
                    navigate(`/crm/setup/block-master?projectId=${unit.projectId}`);
                  }}
                  className={cn(GRID_KEY, "h-8 px-2.5")}
                  title="Configure Block RERA Specs"
                >
                  <Building2 size={13} /> <span className="hidden sm:inline">Block Specs</span>
                  <ExternalLink size={11} />
                </button>
              </div>
            )}
          </div>
          <DialogDescription className="sr-only">
            Configure unit hierarchy, room layout, inherited RERA specs, pricing, and inspect live CRM locks.
          </DialogDescription>
        </DialogHeader>

        {!isCreate && unit && (
          <GridTabs
            label="Unit workspace sections"
            active={tab}
            onChange={(next) => setTab(next as UnitWorkspaceTab)}
            tabs={[
              { key: "overview", label: "Configuration & Pricing" },
              {
                key: "inspector",
                label: "360° Rooms, Cascade & Locks",
                count: unit.roomCount > 0 ? unit.roomCount : undefined,
              },
            ]}
          />
        )}

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 thin-scroll">
          {tab === "overview" || isCreate || !unit ? (
            <>
              {lockText && (
                <div role="status" className="flex items-start justify-between gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                  <div className="flex items-start gap-2">
                    <Lock size={14} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                    <div>
                      <span className="font-semibold">Read-only ({lockText}): </span>
                      Booked, Held, and Applied units are locked so live buyer pricing and agreements cannot drift.
                    </div>
                  </div>
                  <button type="button" onClick={() => setTab("inspector")} className={cn(GRID_KEY, "h-7 shrink-0")}>
                    Inspect Locks
                  </button>
                </div>
              )}

              {/* Identity & Hierarchy */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <GridFormField label="Company" required>
                  <select
                    value={companyId}
                    disabled={readOnlyOverview}
                    onChange={(e) => handleCompanyChange(e.target.value)}
                    className={cn(GRID_INPUT, "disabled:opacity-60 disabled:bg-muted/40")}
                  >
                    <option value="">Select company…</option>
                    {companies.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </GridFormField>

                <GridFormField label="Project" required hint={!companyId ? "Select Company first" : undefined}>
                  <select
                    value={projectId}
                    disabled={readOnlyOverview || !companyId}
                    onChange={(e) => handleProjectChange(e.target.value)}
                    className={cn(GRID_INPUT, "disabled:opacity-50 disabled:bg-muted/40")}
                  >
                    <option value="">{companyId ? "Select project…" : "Select Company first"}</option>
                    {availableProjects.map((p) => (
                      <option key={p.id} value={String(p.id)}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </GridFormField>

                <GridFormField label="Block" required hint={!projectId ? "Select Project first" : undefined}>
                  <select
                    value={blockId}
                    disabled={readOnlyOverview || !projectId}
                    onChange={(e) => setBlockId(e.target.value)}
                    className={cn(GRID_INPUT, "disabled:opacity-50 disabled:bg-muted/40")}
                  >
                    <option value="">{projectId ? "Select block…" : "Select Project first"}</option>
                    {availableBlocks.map((b) => (
                      <option key={b.Id} value={String(b.Id)}>
                        {b.Name}
                      </option>
                    ))}
                  </select>
                </GridFormField>

                <GridFormField label="Unit Name / Door No." required>
                  <input
                    type="text"
                    value={unitName}
                    readOnly={readOnlyOverview}
                    maxLength={100}
                    placeholder="e.g. A-101, G-04, V-12"
                    onChange={(e) => setUnitName(e.target.value)}
                    className={cn(
                      GRID_INPUT,
                      duplicateUnit && (duplicateUnit.isActive || !isCreate) && "border-destructive focus:border-destructive",
                    )}
                  />
                  {duplicateUnit && (
                    <p
                      className={cn(
                        "flex items-center gap-1.5 text-xs mt-1",
                        duplicateUnit.isActive || !isCreate ? "text-destructive" : "text-amber-600 dark:text-amber-400",
                      )}
                    >
                      <AlertTriangle size={12} className="shrink-0" />
                      {duplicateUnit.isActive || !isCreate
                        ? `Unit "${duplicateUnit.unitName}" already exists in this block.`
                        : `An inactive "${duplicateUnit.unitName}" exists — saving will reactivate it.`}
                    </p>
                  )}
                </GridFormField>
              </div>

              {/* Layout, Kind & Floor */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <GridFormField label="Floor No." required hint="0 = Ground floor, negative = Basement">
                  <input
                    type="number"
                    value={floorNo}
                    readOnly={readOnlyOverview}
                    onChange={(e) => setFloorNo(e.target.value)}
                    placeholder="e.g. 1"
                    className={cn(GRID_INPUT, "tabular-nums")}
                  />
                </GridFormField>

                <GridFormField label="Unit Type (Layout)" hint="Generates Room Master rows from Unit Composition">
                  <select
                    value={unitType}
                    disabled={readOnlyOverview}
                    onChange={(e) => setUnitType(e.target.value)}
                    className={cn(GRID_INPUT, "disabled:opacity-60 disabled:bg-muted/40")}
                  >
                    <option value="">Select unit type…</option>
                    {layoutOpts.map((o) => (
                      <option key={o.value} value={o.value} title={o.title}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </GridFormField>

                <GridFormField label="Unit Kind" hint="Filtered by Project / Block Type">
                  <select
                    value={unitKind}
                    disabled={readOnlyOverview}
                    onChange={(e) => setUnitKind(e.target.value)}
                    className={cn(GRID_INPUT, "disabled:opacity-60 disabled:bg-muted/40")}
                  >
                    <option value="">Default / Keep current…</option>
                    {scopedKinds.map((k) => (
                      <option key={k.Code} value={k.Code}>
                        {k.Name}{k.IsCommercial ? " (Commercial)" : ""}
                      </option>
                    ))}
                  </select>
                </GridFormField>
              </div>

              {/* Inherited RERA Structural Areas + Custom Pricing & Terrace */}
              <div className="rounded-lg border border-border bg-muted/20 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-foreground">
                      RERA Structural Areas &amp; Pricing Inheritance
                    </div>
                    <p className="text-[0.75rem] text-muted-foreground">
                      Carpet, Built-Up &amp; SBU are synced from Block Master RERA Specs for {unitType || "this Unit Type"}.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {blockId && unitType && !specsFetching && !matchedLiveSpec && specSbu == null && (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenChange(false);
                          navigate(`/crm/setup/block-master?projectId=${projectId}`);
                        }}
                        className={cn(GRID_KEY, "h-7 px-2.5")}
                      >
                        <Building2 size={11} /> Define spec in Block Master <ExternalLink size={10} />
                      </button>
                    )}
                    {ratePerSqFt !== "" && specRate != null && !readOnlyOverview && (
                      <button
                        type="button"
                        onClick={() => setRatePerSqFt("")}
                        className={cn(GRID_KEY, "h-7 px-2.5")}
                      >
                        <RotateCcw size={11} /> Use Block Spec Rate ({inr(specRate)})
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="rounded-md border border-border bg-card px-3 py-2">
                    <span className="text-muted-foreground block">Carpet Area</span>
                    <span className="font-semibold tabular-nums text-foreground">
                      {specCarpet != null ? `${specCarpet.toLocaleString("en-IN")} sq ft` : "Inherited on save"}
                    </span>
                  </div>
                  <div className="rounded-md border border-border bg-card px-3 py-2">
                    <span className="text-muted-foreground block">Built-Up Area</span>
                    <span className="font-semibold tabular-nums text-foreground">
                      {specBuiltUp != null ? `${specBuiltUp.toLocaleString("en-IN")} sq ft` : "Inherited on save"}
                    </span>
                  </div>
                  <div className="rounded-md border border-border bg-card px-3 py-2">
                    <span className="text-muted-foreground block">Super Built-Up (Saleable)</span>
                    <span className="font-semibold tabular-nums text-foreground">
                      {specSbu != null ? `${specSbu.toLocaleString("en-IN")} sq ft` : "Inherited on save"}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
                  <GridFormField label="Open Terrace (sq ft)" hint="Optional corner/podium terrace">
                    <input
                      type="number"
                      min={0}
                      step={0.01}
                      readOnly={readOnlyOverview}
                      value={openTerrace}
                      onChange={(e) => setOpenTerrace(e.target.value)}
                      placeholder="0"
                      className={cn(GRID_INPUT, "tabular-nums")}
                    />
                  </GridFormField>

                  <GridFormField
                    label="Rate per sq ft (₹)"
                    hint={specRate != null ? `Leave blank to inherit Block Spec (${inr(specRate)})` : "Optional custom rate"}
                  >
                    <input
                      type="number"
                      min={0}
                      step={1}
                      readOnly={readOnlyOverview}
                      value={ratePerSqFt}
                      onChange={(e) => setRatePerSqFt(e.target.value)}
                      placeholder={specRate != null ? `Block Spec: ${specRate}` : "e.g. 5500"}
                      className={cn(GRID_INPUT, "tabular-nums")}
                    />
                  </GridFormField>

                  <GridFormField label="Indicative Base Price">
                    <div className="h-9 px-3 rounded-md border border-border bg-card flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">SBU × Rate</span>
                      <span className="font-bold tabular-nums text-foreground">
                        {liveBasePrice != null ? inr(liveBasePrice) : "—"}
                      </span>
                    </div>
                  </GridFormField>
                </div>
              </div>

              {/* Payment Plan Cascade */}
              <div className="rounded-lg border border-border bg-card overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-b border-border bg-muted/30">
                  <div>
                    <div className="text-xs font-semibold text-foreground flex items-center gap-2">
                      <span>Unit Payment Plan Tags</span>
                      <span className="tabular-nums text-[0.6875rem] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                        {paymentPlanIds.length > 0 ? `${paymentPlanIds.length} unit override` : "Inheriting"}
                      </span>
                    </div>
                    <p className="text-[0.75rem] text-muted-foreground">
                      {!projectId
                        ? "Select Project & Block first."
                        : paymentPlanIds.length === 0 && !isCreate && unit?.inheritedPlanNames
                          ? `Currently inheriting: ${unit.inheritedPlanNames}. Pick plans below only to override.`
                          : scopeNote}
                    </p>
                  </div>
                  {!readOnlyOverview && plans.length > 0 && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPaymentPlanIds(plans.map((p) => String(p.Id)))}
                        className={cn(GRID_KEY, "h-7 px-2.5")}
                      >
                        Select all ({plans.length})
                      </button>
                      {paymentPlanIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setPaymentPlanIds([])}
                          className={cn(GRID_KEY, "h-7 px-2.5")}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="p-3.5 space-y-3">
                  {!projectId ? (
                    <p className="text-xs text-muted-foreground py-2 text-center">Select a project &amp; block above.</p>
                  ) : plans.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-2 text-center">No active payment plans available.</p>
                  ) : (
                    <>
                      {plans.length > 6 && (
                        <div className="relative max-w-xs">
                          <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                          <input
                            type="text"
                            value={planSearch}
                            onChange={(e) => setPlanSearch(e.target.value)}
                            placeholder="Filter payment plans…"
                            className={cn(GRID_INPUT, "h-8 pl-7 text-xs")}
                          />
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2">
                        {filteredPlans.map((p) => {
                          const idStr = String(p.Id);
                          const selected = paymentPlanIds.includes(idStr);
                          return (
                            <button
                              key={p.Id}
                              type="button"
                              disabled={readOnlyOverview}
                              aria-pressed={selected}
                              onClick={() =>
                                setPaymentPlanIds((prev) =>
                                  selected ? prev.filter((x) => x !== idStr) : [...prev, idStr],
                                )
                              }
                              className={cn(
                                "inline-flex items-center gap-1.5 h-8 px-3 rounded-md border text-xs font-medium transition-colors disabled:opacity-60",
                                selected
                                  ? "bg-primary text-primary-foreground border-primary shadow-xs"
                                  : "bg-card text-foreground border-border hover:border-primary/50 hover:bg-primary/5",
                              )}
                            >
                              {selected && <Check size={12} className="shrink-0" />}
                              <span>{p.PlanName}</span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Operational status */}
              <GridFormField label="Operational Status">
                <div className="flex items-center justify-between h-9 px-3 rounded-md border border-border bg-card">
                  <span className="text-xs font-medium text-foreground">
                    {isActive ? "Active — open for inventory allocation & bookings" : "Blocked / Inactive — hidden from booking pickers"}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isActive}
                    disabled={readOnlyOverview}
                    onClick={() => setIsActive((v) => !v)}
                    className={cn(
                      "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50",
                      isActive ? "bg-emerald-600 border-emerald-600" : "bg-muted border-border",
                    )}
                  >
                    <span
                      className={cn(
                        "inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform",
                        isActive ? "translate-x-4" : "translate-x-1",
                      )}
                    />
                  </button>
                </div>
              </GridFormField>
            </>
          ) : (
            <UnitInspectorTab unit={unit} onCloseDialog={() => onOpenChange(false)} />
          )}
        </div>

        <DialogFooter className="px-5 py-3 border-t border-border bg-card flex flex-wrap items-center justify-between gap-2 sm:justify-between">
          <div>
            {!isCreate && unit && canDelete && tab === "overview" && (
              <button
                type="button"
                disabled={!!lockText}
                title={lockText ? `Locked: ${lockText}` : "Delete unit permanently"}
                onClick={() => onRequestDelete?.(unit)}
                className={cn(GRID_KEY_DANGER, "h-9 px-3")}
              >
                <Trash2 size={13} /> Delete unit
              </button>
            )}
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <button type="button" onClick={() => onOpenChange(false)} className={GRID_BTN}>
              {tab === "inspector" || readOnlyOverview ? "Close" : "Cancel"}
            </button>
            {(tab === "overview" || isCreate) && !readOnlyOverview && (
              <button
                type="button"
                disabled={saving}
                onClick={handleSave}
                className={GRID_BTN_BRAND}
              >
                {saving ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                {isCreate ? "Create unit" : "Save changes"}
              </button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
