import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Check,
  ExternalLink,
  Layers,
  Loader2,
  Lock,
  Printer,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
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
  createBlock,
  deleteLockReason,
  printBlockCard,
  updateBlock,
  type BlockRow,
  type CompanyOption,
  type PaymentPlanOption,
  type ProjectOption,
  type ProjectTypeOption,
} from "./config";
import { BlockSpecsEditor } from "./BlockSpecsEditor";
import { BlockInventoryTab } from "./BlockInventoryTab";

export type WorkspaceTab = "overview" | "specs" | "inventory";

interface BlockWorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  initialTab: WorkspaceTab;
  block: BlockRow | null;
  allBlocks: BlockRow[];
  companies: CompanyOption[];
  projects: ProjectOption[];
  projectTypes: ProjectTypeOption[];
  paymentPlans: PaymentPlanOption[];
  defaultCompanyId?: string;
  defaultProjectId?: string;
  canEdit: boolean;
  canDelete: boolean;
  onSaved: () => Promise<void>;
  onSwitchBlock?: (blockId: number) => void;
  onRequestDelete?: (block: BlockRow) => void;
}

export const BlockWorkspaceDialog: React.FC<BlockWorkspaceDialogProps> = ({
  open,
  onOpenChange,
  mode,
  initialTab,
  block,
  allBlocks,
  companies,
  projects,
  projectTypes,
  paymentPlans,
  defaultCompanyId = "",
  defaultProjectId = "",
  canEdit,
  canDelete,
  onSaved,
  onSwitchBlock,
  onRequestDelete,
}) => {
  const navigate = useNavigate();
  const ask = useSheetAsk();
  const [tab, setTab] = useState<WorkspaceTab>(initialTab);

  // Overview form state
  const [companyId, setCompanyId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [blockName, setBlockName] = useState("");
  const [projectTypeId, setProjectTypeId] = useState("");
  const [paymentPlanIds, setPaymentPlanIds] = useState<string[]>([]);
  const [isActive, setIsActive] = useState(true);
  const [planSearch, setPlanSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [specsDirty, setSpecsDirty] = useState(false);

  const isCreate = mode === "create";
  const readOnlyOverview = !isCreate && !canEdit;
  const hierarchyLocked = !isCreate && Boolean(block?.isLocked);

  useEffect(() => {
    if (!open) return;
    setTab(isCreate ? "overview" : initialTab);
    setPlanSearch("");
    setSpecsDirty(false);
    if (isCreate) {
      const initialProj = defaultProjectId
        ? projects.find((p) => String(p.id) === defaultProjectId)
        : undefined;
      const derivedCompany =
        defaultCompanyId ||
        (initialProj ? String(initialProj.company_id) : companies.length === 1 ? String(companies[0].id) : "");
      setCompanyId(derivedCompany);
      setProjectId(defaultProjectId || "");
      setBlockName("");
      setProjectTypeId("");
      setPaymentPlanIds([]);
      setIsActive(true);
    } else if (block) {
      setCompanyId(block.companyId);
      setProjectId(block.projectId);
      setBlockName(block.blockName);
      setProjectTypeId(block.projectTypeId);
      setPaymentPlanIds(block.paymentPlanIds);
      setIsActive(block.isActive);
    }
  }, [open, isCreate, initialTab, block, companies, projects, defaultCompanyId, defaultProjectId]);

  // Projects matching chosen company (supports multi-company company_ids)
  const availableProjects = useMemo(() => {
    if (!companyId) return [];
    return projects
      .filter((p) => companiesOf(p).includes(companyId))
      .sort((a, b) => naturalCompare(a.name, b.name));
  }, [projects, companyId]);

  // Active plans offered in the cascade for this project
  const { plans, usingProjectFilter } = useMemo(() => {
    const active = paymentPlans.filter((p) => Boolean(p.IsActive));
    if (!projectId) return { plans: [] as PaymentPlanOption[], usingProjectFilter: false };
    const tagged = active.filter((p) => p.ProjectIds && String(p.ProjectIds).split(",").includes(projectId));
    return {
      plans: tagged.length > 0 ? tagged : active,
      usingProjectFilter: tagged.length > 0,
    };
  }, [paymentPlans, projectId]);

  const filteredPlans = useMemo(() => {
    const q = planSearch.trim().toLowerCase();
    if (!q) return plans;
    return plans.filter((p) => p.PlanName.toLowerCase().includes(q));
  }, [plans, planSearch]);

  // Live duplicate-block collision check before submission
  const duplicateBlock = useMemo(() => {
    const trimmed = blockName.trim().toLowerCase();
    if (!projectId || !trimmed) return null;
    return (
      allBlocks.find(
        (b) =>
          b.projectId === projectId &&
          b.blockName.trim().toLowerCase() === trimmed &&
          (isCreate || b.id !== block?.id),
      ) ?? null
    );
  }, [allBlocks, projectId, blockName, isCreate, block]);

  const handleCompanyChange = (nextCompanyId: string) => {
    setCompanyId(nextCompanyId);
    // Keep project only if still valid under new company
    const stillValid = nextCompanyId && projectId
      ? projects.some((p) => String(p.id) === projectId && companiesOf(p).includes(nextCompanyId))
      : false;
    if (!stillValid) {
      setProjectId("");
      setPaymentPlanIds([]);
    }
  };

  const handleProjectChange = (nextProjectId: string) => {
    setProjectId(nextProjectId);
    // Drop plan tags that aren't applicable to the new project
    if (!nextProjectId) {
      setPaymentPlanIds([]);
      return;
    }
    const active = paymentPlans.filter((p) => Boolean(p.IsActive));
    const tagged = active.filter((p) => p.ProjectIds && String(p.ProjectIds).split(",").includes(nextProjectId));
    const validIds = new Set((tagged.length ? tagged : active).map((p) => String(p.Id)));
    setPaymentPlanIds((prev) => prev.filter((id) => validIds.has(id)));
  };

  const handleSaveOverview = async () => {
    if (!companyId) {
      toast.warning("Select a Company first");
      return;
    }
    if (!projectId) {
      toast.warning("Select a Project for this block");
      return;
    }
    const cleanName = blockName.trim();
    if (!cleanName) {
      toast.warning("Block Name is required");
      return;
    }
    if (duplicateBlock && (duplicateBlock.isActive || !isCreate)) {
      toast.error(`Block "${cleanName}" already exists in this Project.`);
      return;
    }

    const payload = {
      ProjectId: parseInt(projectId, 10),
      BlockName: cleanName,
      ProjectTypeId: projectTypeId ? parseInt(projectTypeId, 10) : null,
      PaymentPlanIds: paymentPlanIds.map((x) => parseInt(x, 10)).filter(Number.isFinite),
      IsActive: isActive,
    };

    setSaving(true);
    try {
      if (isCreate) {
        const res = await createBlock(payload);
        toast.success(res.message || "Block created");
      } else if (block) {
        const res = await updateBlock(block.id, payload);
        toast.success(res.message || "Block updated");
      }
      await onSaved();
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to save block");
    } finally {
      setSaving(false);
    }
  };

  const lockText = !isCreate && block ? deleteLockReason(block) : null;

  const handleCloseAttempt = async (next: boolean) => {
    if (!next && tab === "specs" && specsDirty) {
      const ok = await ask.confirm("You have unsaved RERA unit type spec changes. Discard them and close?", {
        okLabel: "Discard",
        danger: true,
      });
      if (!ok) return;
    }
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { void handleCloseAttempt(next); }}>
      <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col p-0 gap-0 overflow-hidden">
        <DialogHeader className="px-5 pt-4 pb-3 border-b border-border bg-card space-y-1.5">
          <div className="flex flex-wrap items-start justify-between gap-3 pr-7">
            <div className="flex items-start gap-3 min-w-0">
              <span className="w-9 h-9 rounded-md bg-primary text-primary-foreground flex items-center justify-center shrink-0 mt-0.5">
                <Building2 size={18} />
              </span>
              <div className="min-w-0">
                <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground truncate">
                  {isCreate
                    ? "CRM · Setup · New Block"
                    : `${block?.companyName || "Company"} · ${block?.projectName || "Project"}`}
                </div>
                <div className="flex items-center gap-2 flex-wrap mt-0.5">
                  <DialogTitle className="text-base font-bold leading-snug">
                    {isCreate ? "Add New Block / Tower" : block?.blockName || "Block Workspace"}
                  </DialogTitle>
                  {!isCreate && block && (
                    <GridToneMark
                      text={block.isActive ? "Active" : "Inactive"}
                      tone={block.isActive ? "done" : "draft"}
                    />
                  )}
                  {lockText && (
                    <span
                      title={`Delete locked: ${lockText}`}
                      className="inline-flex items-center gap-1 h-5 px-2 rounded-full border border-amber-500/35 bg-amber-500/10 text-[0.6875rem] font-medium text-amber-700 dark:text-amber-300"
                    >
                      <Lock size={10} /> {lockText}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {!isCreate && block && (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => printBlockCard(block)}
                  className={cn(GRID_KEY, "h-8 px-2.5")}
                  title="Print Block Card"
                >
                  <Printer size={13} /> <span className="hidden sm:inline">Print</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onOpenChange(false);
                    navigate(`/crm/setup/unit-master`);
                  }}
                  className={cn(GRID_KEY, "h-8 px-2.5")}
                  title="Open Unit Master"
                >
                  <ExternalLink size={13} /> <span className="hidden sm:inline">Units ({block.unitCount})</span>
                </button>
              </div>
            )}
          </div>
          <DialogDescription className="sr-only">
            Configure block hierarchy, payment plans, and RERA unit type area specifications.
          </DialogDescription>
        </DialogHeader>

        {!isCreate && block && (
          <GridTabs
            label="Block workspace sections"
            active={tab}
            onChange={(next) => {
              if (tab === "specs" && specsDirty) {
                toast.warning("Save or reset your unsaved RERA spec edits first");
                return;
              }
              setTab(next);
            }}
            tabs={[
              { key: "overview", label: "Overview & Payment Plans" },
              {
                key: "specs",
                label: "RERA Unit Type Specs",
                count: block.specUnitTypeCount > 0 ? block.specUnitTypeCount : undefined,
              },
              {
                key: "inventory",
                label: "Inventory & Sync Health",
                count: block.unitCount > 0 ? block.unitCount : undefined,
              },
            ]}
          />
        )}

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 thin-scroll">
          {tab === "overview" || isCreate || !block ? (
            <>
              {/* Hierarchy & Identity */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <GridFormField
                  label="Company"
                  required
                  hint={hierarchyLocked ? "Locked while child units or parking exist" : undefined}
                >
                  <select
                    value={companyId}
                    disabled={readOnlyOverview || hierarchyLocked}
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

                <GridFormField
                  label="Project"
                  required
                  hint={
                    hierarchyLocked
                      ? "Project reassignment blocked while inventory exists"
                      : !companyId
                        ? "Select a Company first"
                        : undefined
                  }
                >
                  <select
                    value={projectId}
                    disabled={readOnlyOverview || hierarchyLocked || !companyId}
                    onChange={(e) => handleProjectChange(e.target.value)}
                    className={cn(GRID_INPUT, "disabled:opacity-50 disabled:bg-muted/40")}
                  >
                    <option value="">{companyId ? "Select project…" : "Select a Company first"}</option>
                    {availableProjects.map((p) => (
                      <option key={p.id} value={String(p.id)}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </GridFormField>

                <GridFormField label="Block / Tower Name" required>
                  <input
                    type="text"
                    value={blockName}
                    readOnly={readOnlyOverview}
                    maxLength={100}
                    placeholder="e.g. Tower A, Magnolia Block, Phase II"
                    onChange={(e) => setBlockName(e.target.value)}
                    className={cn(
                      GRID_INPUT,
                      duplicateBlock && (duplicateBlock.isActive || !isCreate) && "border-destructive focus:border-destructive",
                    )}
                  />
                  {duplicateBlock && (
                    <p
                      className={cn(
                        "flex items-center gap-1.5 text-xs mt-1",
                        duplicateBlock.isActive || !isCreate ? "text-destructive" : "text-amber-600 dark:text-amber-400",
                      )}
                    >
                      <AlertTriangle size={12} className="shrink-0" />
                      {duplicateBlock.isActive || !isCreate
                        ? `Block "${duplicateBlock.blockName}" already exists in this project.`
                        : `An inactive "${duplicateBlock.blockName}" exists — saving will reactivate it automatically.`}
                    </p>
                  )}
                </GridFormField>

                <GridFormField
                  label="Block Type Override"
                  hint={
                    projectTypeId
                      ? "Overrides project default for Auto Setup & Unit Master"
                      : !isCreate && block?.projectTypeName
                        ? `Inheriting project type: ${block.projectTypeName}`
                        : "Leave default unless this block has a distinct building/plot type"
                  }
                >
                  <select
                    value={projectTypeId}
                    disabled={readOnlyOverview}
                    onChange={(e) => setProjectTypeId(e.target.value)}
                    className={cn(GRID_INPUT, "disabled:opacity-60 disabled:bg-muted/40")}
                  >
                    <option value="">
                      {!isCreate && block?.projectTypeName
                        ? `Inherit from Project (${block.projectTypeName})`
                        : "Inherit from Project"}
                    </option>
                    {projectTypes.map((pt) => (
                      <option key={pt.Id} value={String(pt.Id)}>
                        {pt.Name}
                      </option>
                    ))}
                  </select>
                </GridFormField>

                <div className="sm:col-span-2">
                  <GridFormField label="Operational Status">
                    <div className="flex items-center justify-between h-9 px-3 rounded-md border border-border bg-card">
                      <span className="text-xs font-medium text-foreground">
                        {isActive ? "Active — open for units & bookings" : "Inactive — kept on historical records"}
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
                </div>
              </div>

              {/* Operational deactivation impact guard */}
              {!isCreate && !isActive && block && (block.unitCount > 0 || block.parkingSlotCount > 0 || lockText) && (
                <div role="status" className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                  <div>
                    <span className="font-semibold">Deactivation notice: </span>
                    This block currently holds {block.unitCount.toLocaleString("en-IN")} unit(s) and{" "}
                    {block.parkingSlotCount.toLocaleString("en-IN")} parking slot(s). Historical bookings remain readable, while new unit dropdowns will hide this block.
                  </div>
                </div>
              )}

              {/* Payment Plan Tagging */}
              <div className="rounded-lg border border-border bg-card overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-b border-border bg-muted/30">
                  <div>
                    <div className="text-xs font-semibold text-foreground flex items-center gap-2">
                      <span>Payment Plan Cascade Tags</span>
                      <span className="tabular-nums text-[0.6875rem] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                        {paymentPlanIds.length > 0 ? `${paymentPlanIds.length} block tag${paymentPlanIds.length === 1 ? "" : "s"}` : "Inheriting"}
                      </span>
                    </div>
                    <p className="text-[0.75rem] text-muted-foreground">
                      {!projectId
                        ? "Select a project above to pick applicable payment plans."
                        : paymentPlanIds.length === 0 && !isCreate && block?.inheritedPlanNames
                          ? `Currently inheriting project plans: ${block.inheritedPlanNames}. Pick tags below only to narrow choices.`
                          : usingProjectFilter
                            ? "Showing plans tagged to this project. Leave empty to inherit all project plans in Unit Master."
                            : "No project-level tags yet — showing all active payment plans."}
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
                    <p className="text-xs text-muted-foreground py-3 text-center">Choose a project first to view payment plans.</p>
                  ) : plans.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-3 text-center">
                      No active payment plans exist yet — create one in Payment Plan Master.
                    </p>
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

              {/* Inventory & Inheritance Diagnostics (existing blocks) */}
              {!isCreate && block && (
                <div className="rounded-lg border border-border bg-muted/20 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-foreground">Inventory &amp; Dependency Snapshot</div>
                    <button
                      type="button"
                      onClick={() => setTab("inventory")}
                      className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    >
                      Open 360° Inspector <ArrowRight size={11} />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <span className="text-muted-foreground block">Project / Block Type</span>
                      <span className="font-medium text-foreground">
                        {block.typeName ? `${block.typeName}${block.hasOwnType ? " (Own)" : " (Project)"}` : "Not set"}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Units ({block.floorCount} fl)</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {block.unitCount.toLocaleString("en-IN")} total
                      </span>
                      {block.unitCount > 0 && (
                        <span className="block text-[0.6875rem] text-muted-foreground tabular-nums">
                          {block.availableUnits} avail · {block.bookedUnits} booked{block.heldUnits > 0 ? ` · ${block.heldUnits} hold` : ""}
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Parking Slots</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {block.parkingSlotCount.toLocaleString("en-IN")}
                      </span>
                      {block.parkingSlotCount > 0 && (
                        <span className="block text-[0.6875rem] text-muted-foreground tabular-nums">
                          {block.allottedParkingCount} allotted · {Math.max(0, block.parkingSlotCount - block.allottedParkingCount)} free
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-muted-foreground block">RERA Unit Specs</span>
                      <button
                        type="button"
                        onClick={() => setTab("specs")}
                        className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                      >
                        <Layers size={12} />
                        {block.specUnitTypeCount === 0
                          ? "None yet"
                          : `${block.specCount}/${block.specUnitTypeCount} configured`}
                        <ArrowRight size={11} />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : tab === "specs" ? (
            <BlockSpecsEditor
              block={block}
              blocks={allBlocks}
              onSwitchBlock={onSwitchBlock}
              canEdit={canEdit}
              onDirtyChange={setSpecsDirty}
            />
          ) : (
            <BlockInventoryTab
              block={block}
              onCloseDialog={() => onOpenChange(false)}
              onOpenSpecsTab={() => setTab("specs")}
            />
          )}
        </div>

        <DialogFooter className="px-5 py-3 border-t border-border bg-card flex flex-wrap items-center justify-between gap-2 sm:justify-between">
          <div>
            {!isCreate && block && canDelete && tab === "overview" && (
              <button
                type="button"
                disabled={!!lockText}
                title={lockText ? `Locked: ${lockText}` : "Delete block permanently"}
                onClick={() => onRequestDelete?.(block)}
                className={cn(GRID_KEY_DANGER, "h-9 px-3")}
              >
                <Trash2 size={13} /> Delete block
              </button>
            )}
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <button type="button" onClick={() => { void handleCloseAttempt(false); }} className={GRID_BTN}>
              {tab !== "overview" || readOnlyOverview ? "Close" : "Cancel"}
            </button>
            {(tab === "overview" || isCreate) && !readOnlyOverview && (
              <button
                type="button"
                disabled={saving}
                onClick={handleSaveOverview}
                className={GRID_BTN_BRAND}
              >
                {saving ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                {isCreate ? "Create block" : "Save changes"}
              </button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
