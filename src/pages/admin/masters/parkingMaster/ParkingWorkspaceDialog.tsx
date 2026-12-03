import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Car,
  Check,
  Loader2,
  Lock,
  Printer,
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
import { Switch } from "@/components/ui/switch";
import {
  bulkGenerateParkingSlots,
  generateSlotSequence,
} from "../parkingSlotMaster/config";
import {
  type BlockOption,
  type CompanyOption,
  type ParkingRateFormState,
  type ParkingRateRow,
  type ProjectOption,
  buildParkingRateFormState,
  deleteParkingRate,
  fetchParkingInspector,
  fmtINR,
  gstAmount,
  printParkingRateCard,
  projectBelongsToCompany,
  saveParkingRate,
  totalWithGst,
} from "./config";

interface ParkingWorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  row: ParkingRateRow | null;
  initialTab?: "details" | "inspector";
  companies: CompanyOption[];
  projects: ProjectOption[];
  blocks: BlockOption[];
  parkingTypes: string[];
  existingRates: ParkingRateRow[];
  defaultFilters?: { companyId?: string; projectId?: string; blockId?: string; parkingType?: string };
  canCreate: boolean;
  canCreateSlot?: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onChanged: () => void;
}

export function ParkingWorkspaceDialog({
  open,
  onOpenChange,
  row,
  initialTab = "details",
  companies,
  projects,
  blocks,
  parkingTypes,
  existingRates,
  defaultFilters,
  canCreate,
  canCreateSlot = false,
  canEdit,
  canDelete,
  onChanged,
}: ParkingWorkspaceDialogProps) {
  const ask = useSheetAsk();
  const isEditing = Boolean(row);
  const canSubmit = isEditing ? canEdit : canCreate;

  const [tab, setTab] = useState<"details" | "inspector">(initialTab);
  const [form, setForm] = useState<ParkingRateFormState>(() =>
    buildParkingRateFormState(row, parkingTypes[0] || "Open", defaultFilters),
  );
  const [alsoGenerateSlots, setAlsoGenerateSlots] = useState(false);
  const [slotPrefix, setSlotPrefix] = useState("P-");
  const [slotStart, setSlotStart] = useState("1");
  const [slotCount, setSlotCount] = useState("10");
  const [slotPad, setSlotPad] = useState("2");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTab(row ? initialTab : "details");
    setForm(buildParkingRateFormState(row, parkingTypes[0] || "Open", defaultFilters));
    setAlsoGenerateSlots(false);
    setSlotPrefix("P-");
    setSlotStart("1");
    setSlotCount("10");
    setSlotPad("2");
  }, [open, row, initialTab, parkingTypes, defaultFilters]);

  const filteredProjects = useMemo(
    () => projects.filter((p) => projectBelongsToCompany(p, form.companyId)),
    [projects, form.companyId],
  );

  // Include inactive block if the rate being edited references it, so legacy rates never lose their selected block
  const availableBlocks = useMemo(() => {
    if (!form.projectId) return [];
    return blocks.filter((b) => {
      if (String(b.ProjectId) !== String(form.projectId)) return false;
      return Boolean(b.IsActive) || String(b.Id) === String(form.blockId);
    });
  }, [blocks, form.projectId, form.blockId]);

  const duplicateConflict = useMemo(() => {
    if (!form.projectId || !form.parkingType) return null;
    return existingRates.find(
      (r) =>
        r.id !== row?.id &&
        r.projectId === form.projectId &&
        (r.blockId || "") === (form.blockId || "") &&
        r.parkingType === form.parkingType,
    );
  }, [existingRates, row?.id, form.projectId, form.blockId, form.parkingType]);

  const chargeNum = Number(form.charge || 0);
  const gstNum = form.gstRate === "" ? 18 : Number(form.gstRate);
  const previewGst = gstAmount(chargeNum, gstNum);
  const previewTotal = totalWithGst(chargeNum, gstNum);

  const inspectorQuery = useQuery({
    queryKey: ["parking-inspector", row?.id],
    queryFn: () => fetchParkingInspector(row!.id),
    enabled: open && Boolean(row?.id) && tab === "inspector",
  });

  const handleSave = async () => {
    if (!canSubmit) return;
    if (!form.projectId) {
      toast.error("Please select a project");
      return;
    }
    if (!form.parkingType) {
      toast.error("Please select a parking type");
      return;
    }
    if (form.charge === "" || !Number.isFinite(chargeNum) || chargeNum < 0) {
      toast.error("Enter a valid non-negative base charge");
      return;
    }
    if (!Number.isFinite(gstNum) || gstNum < 0 || gstNum > 100) {
      toast.error("GST rate must be between 0 and 100");
      return;
    }
    if (duplicateConflict && duplicateConflict.isActive) {
      toast.error(`An active "${form.parkingType}" rate already exists for this Project/Block.`);
      return;
    }

    const slotSeq =
      !isEditing && canCreateSlot && alsoGenerateSlots
        ? generateSlotSequence(slotPrefix, Number(slotStart || 0), Number(slotCount || 0), Number(slotPad || 0))
        : [];
    if (!isEditing && alsoGenerateSlots && slotSeq.length === 0) {
      toast.error("Enter a valid slot count (1 to 500) or disable slot generation");
      return;
    }

    setSaving(true);
    try {
      const res = await saveParkingRate(row?.id ?? null, {
        ProjectId: Number(form.projectId),
        BlockId: form.blockId ? Number(form.blockId) : null,
        ParkingType: form.parkingType,
        Charge: chargeNum,
        GstRate: gstNum,
        IsActive: form.isActive,
      });
      if (slotSeq.length > 0) {
        onChanged();
        const slotRes = await bulkGenerateParkingSlots({
          ProjectId: Number(form.projectId),
          BlockId: form.blockId ? Number(form.blockId) : null,
          ParkingType: form.parkingType,
          SlotNumbers: slotSeq,
          IsActive: form.isActive,
        });
        toast.success(`${res.message} · ${slotRes.message}`);
      } else {
        toast.success(res.message);
        onChanged();
      }
      onOpenChange(false);
    } catch (err) {
      toast.error((err as Error).message || "Failed to save parking rate");
    } finally {
      setSaving(false);
    }
  };

  const handleDeactivate = async () => {
    if (!row || !canDelete) return;
    if (row.inUse) {
      toast.error("This parking rate has already been allotted to bookings and cannot be deleted. Deactivate it instead.");
      return;
    }
    const ok = await ask.confirm(
      `Deactivate ${row.parkingType} parking rate (${fmtINR(row.totalWithGst)}) for ${row.projectName} (${row.scopeLabel})? Re-adding the same Project/Block/Type later will reactivate it.`,
      { okLabel: "Deactivate", danger: true },
    );
    if (!ok) return;

    setSaving(true);
    try {
      const res = await deleteParkingRate(row.id);
      toast.success(res.message);
      onChanged();
      onOpenChange(false);
    } catch (err) {
      toast.error((err as Error).message || "Failed to deactivate parking rate");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto p-0 gap-0">
        <DialogHeader className="px-6 pt-5 pb-4 border-b">
          <div className="flex items-start justify-between gap-4">
            <div>
              <DialogTitle className="flex items-center gap-2 text-lg">
                <Car className="h-5 w-5 text-primary" />
                {row ? `${row.parkingType} Parking Rate` : "New Parking Rate"}
              </DialogTitle>
              <DialogDescription className="mt-1">
                {row
                  ? `${row.companyName} · ${row.projectName} · ${row.scopeLabel}`
                  : "Configure project-wide parking pricing or override rates for a specific block."}
              </DialogDescription>
            </div>
            {row && (
              <div className="flex items-center gap-2">
                <GridToneMark
                  tone={row.isActive ? "done" : "stopped"}
                  text={row.isActive ? "Active" : "Inactive"}
                />
                <button
                  type="button"
                  onClick={() => printParkingRateCard(row)}
                  className={GRID_BTN}
                  title="Print rate card"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print
                </button>
              </div>
            )}
          </div>

          {row && (
            <div className="mt-3 -mb-4">
              <GridTabs
                active={tab}
                label="Parking rate workspace tabs"
                onChange={(v) => setTab(v as "details" | "inspector")}
                tabs={[
                  { key: "details", label: "Rate Configuration" },
                  {
                    key: "inspector",
                    label: "360° Rate & Allotments",
                    count: row.activeAllotmentCount || row.activeSlotCount,
                  },
                ]}
              />
            </div>
          )}
        </DialogHeader>

        <div className="px-6 py-5 space-y-5">
          {tab === "details" ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <GridFormField label="Company (optional filter)">
                  <select
                    className={GRID_INPUT}
                    value={form.companyId}
                    disabled={!canSubmit}
                    onChange={(e) => {
                      const cid = e.target.value;
                      const stillValidProject = projects.find(
                        (p) => String(p.id) === form.projectId && projectBelongsToCompany(p, cid),
                      );
                      setForm((prev) => ({
                        ...prev,
                        companyId: cid,
                        projectId: stillValidProject ? prev.projectId : "",
                        blockId: stillValidProject ? prev.blockId : "",
                      }));
                    }}
                  >
                    <option value="">All Companies</option>
                    {companies.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </GridFormField>

                <GridFormField label="Project" required>
                  <select
                    className={GRID_INPUT}
                    value={form.projectId}
                    disabled={!canSubmit}
                    onChange={(e) => {
                      const pid = e.target.value;
                      const proj = projects.find((p) => String(p.id) === pid);
                      setForm((prev) => ({
                        ...prev,
                        projectId: pid,
                        companyId: proj?.company_id ? String(proj.company_id) : prev.companyId,
                        blockId: "",
                      }));
                    }}
                  >
                    <option value="">Select Project…</option>
                    {filteredProjects.map((p) => (
                      <option key={p.id} value={String(p.id)}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </GridFormField>

                <GridFormField
                  label="Block Scope"
                  hint="Leave blank to apply as the Project-Wide default; select a block to override."
                >
                  <select
                    className={GRID_INPUT}
                    value={form.blockId}
                    disabled={!canSubmit || !form.projectId}
                    onChange={(e) => setForm((prev) => ({ ...prev, blockId: e.target.value }))}
                  >
                    <option value="">All Blocks (Project-Wide)</option>
                    {availableBlocks.map((b) => (
                      <option key={b.Id} value={String(b.Id)}>
                        {b.BlockName}
                        {!b.IsActive ? " (Inactive)" : ""}
                      </option>
                    ))}
                  </select>
                </GridFormField>

                <GridFormField label="Parking Type" required>
                  <select
                    className={GRID_INPUT}
                    value={form.parkingType}
                    disabled={!canSubmit}
                    onChange={(e) => setForm((prev) => ({ ...prev, parkingType: e.target.value }))}
                  >
                    {parkingTypes.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </GridFormField>

                <GridFormField label="Base Charge (₹)" required>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    className={GRID_INPUT}
                    placeholder="e.g. 250000"
                    value={form.charge}
                    disabled={!canSubmit}
                    onChange={(e) => setForm((prev) => ({ ...prev, charge: e.target.value }))}
                  />
                </GridFormField>

                <GridFormField label="GST Rate (%)">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    className={GRID_INPUT}
                    placeholder="18"
                    value={form.gstRate}
                    disabled={!canSubmit}
                    onChange={(e) => setForm((prev) => ({ ...prev, gstRate: e.target.value }))}
                  />
                </GridFormField>
              </div>

              <div className="rounded-lg border bg-muted/30 p-4 grid grid-cols-3 gap-3">
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Base Charge</div>
                  <div className="text-base font-semibold tabular-nums mt-0.5">{fmtINR(chargeNum)}</div>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
                    GST ({Number.isFinite(gstNum) ? gstNum : 18}%)
                  </div>
                  <div className="text-base font-semibold tabular-nums mt-0.5">{fmtINR(previewGst)}</div>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Total Incl. GST</div>
                  <div className="text-base font-bold text-primary tabular-nums mt-0.5">
                    {fmtINR(previewTotal)}
                  </div>
                </div>
              </div>

              {duplicateConflict && (
                <div
                  className={`flex items-start gap-2.5 rounded-md border px-3.5 py-2.5 text-xs ${
                    duplicateConflict.isActive
                      ? "border-destructive/40 bg-destructive/5 text-destructive"
                      : "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                  }`}
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    {duplicateConflict.isActive
                      ? `An active "${form.parkingType}" rate already exists for this Project/Block (${fmtINR(duplicateConflict.totalWithGst)}). Edit that rate instead.`
                      : `An inactive "${form.parkingType}" rate already exists for this Project/Block. Saving will reactivate that row with your updated pricing.`}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between rounded-md border px-3.5 py-2.5">
                <div>
                  <div className="text-sm font-medium">Rate Active</div>
                  <div className="text-xs text-muted-foreground">
                    Only active rates are picked up during booking parking allotment.
                  </div>
                </div>
                <Switch
                  checked={form.isActive}
                  disabled={!canSubmit}
                  onCheckedChange={(checked) => setForm((prev) => ({ ...prev, isActive: checked }))}
                />
              </div>

              {!isEditing && canCreateSlot && (
                <div className="rounded-lg border p-3.5 space-y-3 bg-muted/20">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-medium">Also generate numbered slots now</div>
                      <div className="text-xs text-muted-foreground">
                        Create numbered slots for this Project/Block &amp; Type right alongside the rate.
                      </div>
                    </div>
                    <Switch checked={alsoGenerateSlots} onCheckedChange={setAlsoGenerateSlots} />
                  </div>
                  {alsoGenerateSlots && (
                    <div className="space-y-2.5 pt-1">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                        <GridFormField label="Prefix">
                          <input className={GRID_INPUT} value={slotPrefix} onChange={(e) => setSlotPrefix(e.target.value)} placeholder="P-" />
                        </GridFormField>
                        <GridFormField label="Start #">
                          <input type="number" min="0" className={GRID_INPUT} value={slotStart} onChange={(e) => setSlotStart(e.target.value)} />
                        </GridFormField>
                        <GridFormField label="Count">
                          <input type="number" min="1" max="500" className={GRID_INPUT} value={slotCount} onChange={(e) => setSlotCount(e.target.value)} />
                        </GridFormField>
                        <GridFormField label="Zero Pad">
                          <input type="number" min="0" max="6" className={GRID_INPUT} value={slotPad} onChange={(e) => setSlotPad(e.target.value)} />
                        </GridFormField>
                      </div>
                      <div className="text-[11px] text-muted-foreground font-mono">
                        Preview:{" "}
                        {generateSlotSequence(
                          slotPrefix,
                          Number(slotStart || 0),
                          Math.min(5, Number(slotCount || 0)),
                          Number(slotPad || 0),
                        ).join(", ")}
                        {Number(slotCount || 0) > 5 ? ` … (${Number(slotCount)} total)` : ""}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {row?.inUse && (
                <div className="flex items-start gap-2.5 rounded-md border border-border bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
                  <Lock className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
                  <div>
                    This rate has been allotted to{" "}
                    <span className="font-medium text-foreground">
                      {row.totalAllotmentCount} booking allotment(s)
                    </span>
                    . Permanent deletion is locked; deactivate it instead if it should no longer be offered.
                  </div>
                </div>
              )}
            </>
          ) : inspectorQuery.isLoading ? (
            <div className="flex items-center justify-center py-12 text-sm text-muted-foreground gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading 360° parking rate details…
            </div>
          ) : inspectorQuery.isError ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
              {(inspectorQuery.error as Error)?.message || "Failed to load rate inspector."}
            </div>
          ) : inspectorQuery.data ? (
            <div className="space-y-4">
              <div className="rounded-lg border p-4 space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Scope Resolution & Precedence
                </div>
                {row?.isBlockOverride ? (
                  <div className="text-sm space-y-1.5">
                    <p>
                      This is a <span className="font-medium">Block Override</span> for{" "}
                      <span className="font-medium">{row.blockName}</span>. It takes precedence over
                      any project-wide rate for {row.parkingType} parking in this block.
                    </p>
                    {inspectorQuery.data.projectFallback ? (
                      <div className="text-xs text-muted-foreground">
                        Project-wide fallback:{" "}
                        <span className="font-medium text-foreground">
                          {fmtINR(
                            totalWithGst(
                              Number(inspectorQuery.data.projectFallback.Charge || 0),
                              Number(inspectorQuery.data.projectFallback.GstRate ?? 18),
                            ),
                          )}
                        </span>{" "}
                        ({inspectorQuery.data.projectFallback.IsActive ? "Active" : "Inactive"})
                      </div>
                    ) : (
                      <div className="text-xs text-muted-foreground">
                        No project-wide fallback configured for {row.parkingType} parking.
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-sm space-y-2">
                    <p>
                      This is the <span className="font-medium">Project-Wide Default</span> for{" "}
                      <span className="font-medium">{row?.parkingType}</span> parking in{" "}
                      <span className="font-medium">{row?.projectName}</span>.
                    </p>
                    {inspectorQuery.data.blockOverrides.length > 0 ? (
                      <div className="space-y-1">
                        <div className="text-xs font-medium text-muted-foreground">
                          Block Overrides ({inspectorQuery.data.blockOverrides.length}):
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {inspectorQuery.data.blockOverrides.map((ov) => (
                            <span
                              key={ov.Id}
                              className="inline-flex items-center gap-1.5 rounded border px-2 py-1 text-xs bg-muted/40"
                            >
                              <span className="font-medium">{ov.BlockName || `Block #${ov.BlockId}`}</span>
                              <span className="tabular-nums">
                                {fmtINR(totalWithGst(Number(ov.Charge || 0), Number(ov.GstRate ?? 18)))}
                              </span>
                              <GridToneMark
                                tone={ov.IsActive ? "done" : "stopped"}
                                text={ov.IsActive ? "Active" : "Inactive"}
                              />
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="text-xs text-muted-foreground">
                        Applies uniformly to all blocks (no block-specific overrides defined).
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-lg border p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Matching Slots ({inspectorQuery.data.slots.length})
                    </span>
                  </div>
                  {inspectorQuery.data.slots.length === 0 ? (
                    <div className="text-xs text-muted-foreground py-3">
                      No slots of type {row?.parkingType} created yet for this scope.
                    </div>
                  ) : (
                    <div className="max-h-52 overflow-y-auto divide-y text-xs">
                      {inspectorQuery.data.slots.map((s) => (
                        <div key={s.Id} className="py-1.5 flex items-center justify-between gap-2">
                          <div>
                            <span className="font-medium">{s.SlotNo}</span>
                            {s.BlockName && (
                              <span className="text-muted-foreground"> · {s.BlockName}</span>
                            )}
                          </div>
                          <GridToneMark
                            tone={!s.IsActive ? "stopped" : s.IsAllotted ? "waiting" : "done"}
                            text={!s.IsActive ? "Inactive" : s.IsAllotted ? "Allotted" : "Available"}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Recent Allotments ({inspectorQuery.data.allotments.length})
                    </span>
                  </div>
                  {inspectorQuery.data.allotments.length === 0 ? (
                    <div className="text-xs text-muted-foreground py-3">
                      No booking allotments recorded under this rate yet.
                    </div>
                  ) : (
                    <div className="max-h-52 overflow-y-auto divide-y text-xs">
                      {inspectorQuery.data.allotments.map((a) => (
                        <div key={a.Id} className="py-1.5 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-medium truncate">
                              {a.BookingNo || `Allotment #${a.Id}`}
                              {a.ApplicantName ? ` · ${a.ApplicantName}` : ""}
                            </div>
                            <div className="text-muted-foreground">
                              {a.SlotNo ? `Slot ${a.SlotNo}` : "Unassigned slot"} ·{" "}
                              {fmtINR(a.TotalAmount)}
                            </div>
                          </div>
                          <GridToneMark
                            tone={a.IsActive ? "done" : "stopped"}
                            text={a.IsActive ? "Active" : "Released"}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </div>

        <DialogFooter className="px-6 py-4 border-t bg-muted/20 flex items-center justify-between gap-2 sm:justify-between">
          <div>
            {row && canDelete && tab === "details" && (
              <button
                type="button"
                className={GRID_KEY_DANGER}
                disabled={saving || row.inUse}
                title={
                  row.inUse
                    ? "Rate has been allotted to bookings; deactivate via the status switch instead"
                    : "Deactivate this parking rate"
                }
                onClick={handleDeactivate}
              >
                {row.inUse ? <Lock className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}
                {row.inUse ? "Allotted (Locked)" : "Deactivate"}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className={GRID_BTN} onClick={() => onOpenChange(false)}>
              {tab === "inspector" ? "Close" : "Cancel"}
            </button>
            {tab === "details" && canSubmit && (
              <button
                type="button"
                className={GRID_BTN_BRAND}
                disabled={saving || Boolean(duplicateConflict?.isActive)}
                onClick={handleSave}
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                {row ? "Save Changes" : "Create Rate"}
              </button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
