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
  GRID_KEY_DANGER,
  GridFormField,
  GridTabs,
  GridToneMark,
} from "@/components/crm/CrmDataTable";
import { Switch } from "@/components/ui/switch";
import {
  type BlockOption,
  type CompanyOption,
  type ParkingSlotFormState,
  type ParkingSlotRow,
  type ProjectOption,
  buildParkingSlotFormState,
  deleteParkingSlot,
  fetchParkingSlotInspector,
  fmtINR,
  printParkingSlotCard,
  projectBelongsToCompany,
  saveParkingSlot,
  totalWithGst,
} from "./config";

interface ParkingSlotWorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  row: ParkingSlotRow | null;
  initialTab?: "details" | "inspector";
  companies: CompanyOption[];
  projects: ProjectOption[];
  blocks: BlockOption[];
  parkingTypes: string[];
  existingSlots: ParkingSlotRow[];
  defaultFilters?: { companyId?: string; projectId?: string; blockId?: string };
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onChanged: () => void;
}

export function ParkingSlotWorkspaceDialog({
  open,
  onOpenChange,
  row,
  initialTab = "details",
  companies,
  projects,
  blocks,
  parkingTypes,
  existingSlots,
  defaultFilters,
  canCreate,
  canEdit,
  canDelete,
  onChanged,
}: ParkingSlotWorkspaceDialogProps) {
  const ask = useSheetAsk();
  const isEditing = Boolean(row);
  const canSubmit = (isEditing ? canEdit : canCreate) && !row?.isLocked;

  const [tab, setTab] = useState<"details" | "inspector">(initialTab);
  const [form, setForm] = useState<ParkingSlotFormState>(() =>
    buildParkingSlotFormState(row, parkingTypes[0] || "Open", defaultFilters),
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTab(row ? initialTab : "details");
    setForm(buildParkingSlotFormState(row, parkingTypes[0] || "Open", defaultFilters));
  }, [open, row, initialTab, parkingTypes, defaultFilters]);

  const filteredProjects = useMemo(
    () => projects.filter((p) => projectBelongsToCompany(p, form.companyId)),
    [projects, form.companyId],
  );

  const availableBlocks = useMemo(() => {
    if (!form.projectId) return [];
    return blocks.filter((b) => {
      if (String(b.ProjectId) !== String(form.projectId)) return false;
      return Boolean(b.IsActive) || String(b.Id) === String(form.blockId);
    });
  }, [blocks, form.projectId, form.blockId]);

  const duplicateConflict = useMemo(() => {
    const cleanSlot = form.slotNo.trim().toLowerCase();
    if (!form.projectId || !cleanSlot) return null;
    return existingSlots.find(
      (s) =>
        s.id !== row?.id &&
        s.projectId === form.projectId &&
        (s.blockId || "") === (form.blockId || "") &&
        s.slotNo.trim().toLowerCase() === cleanSlot,
    );
  }, [existingSlots, row?.id, form.projectId, form.blockId, form.slotNo]);

  const inspectorQuery = useQuery({
    queryKey: ["parking-slot-inspector", row?.id],
    queryFn: () => fetchParkingSlotInspector(row!.id),
    enabled: open && Boolean(row?.id) && tab === "inspector",
  });

  const handleSave = async () => {
    if (!canSubmit) return;
    if (!form.projectId) {
      toast.error("Please select a project");
      return;
    }
    if (!form.slotNo.trim()) {
      toast.error("Please enter a slot number");
      return;
    }
    if (!form.parkingType) {
      toast.error("Please select a parking type");
      return;
    }
    if (duplicateConflict?.isActive) {
      toast.error(`Parking slot "${form.slotNo.trim()}" already exists in this Block.`);
      return;
    }

    setSaving(true);
    try {
      const res = await saveParkingSlot(row?.id ?? null, {
        ProjectId: Number(form.projectId),
        BlockId: form.blockId ? Number(form.blockId) : null,
        SlotNo: form.slotNo.trim(),
        ParkingType: form.parkingType,
        IsActive: form.isActive,
      });
      toast.success(res.message);
      onChanged();
      onOpenChange(false);
    } catch (err) {
      toast.error((err as Error).message || "Failed to save parking slot");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!row || !canDelete) return;
    if (row.isLocked) {
      toast.error(`Cannot delete ${row.slotNo}: ${row.lockReason}.`);
      return;
    }
    const ok = await ask.confirm(
      `Permanently delete parking slot "${row.slotNo}" in ${row.projectName}? If this slot has historical allotments, deletion will be blocked.`,
      { okLabel: "Delete slot", danger: true },
    );
    if (!ok) return;

    setSaving(true);
    try {
      const res = await deleteParkingSlot(row.id);
      toast.success(res.message);
      onChanged();
      onOpenChange(false);
    } catch (err) {
      toast.error((err as Error).message || "Failed to delete parking slot");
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
                {row ? `Parking Slot ${row.slotNo}` : "New Parking Slot"}
              </DialogTitle>
              <DialogDescription className="mt-1">
                {row
                  ? `${row.companyName} · ${row.projectName}${row.blockName ? ` · ${row.blockName}` : " · No block"}`
                  : "Register an individually numbered parking slot for Parking Matrix & allotment."}
              </DialogDescription>
            </div>
            {row && (
              <div className="flex items-center gap-2">
                <GridToneMark tone={row.statusTone} text={row.status} />
                <button
                  type="button"
                  onClick={() => printParkingSlotCard(row)}
                  className={GRID_BTN}
                  title="Print slot card"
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
                label="Parking slot workspace tabs"
                onChange={(v) => setTab(v as "details" | "inspector")}
                tabs={[
                  { key: "details", label: "Slot Details" },
                  { key: "inspector", label: "Booking & Price" },
                ]}
              />
            </div>
          )}
        </DialogHeader>

        <div className="px-6 py-5 space-y-5">
          {tab === "details" ? (
            <>
              {row?.isLocked && (
                <div className="flex items-start gap-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                  <Lock className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    This slot is locked ({row.lockReason})
                    {row.lockApplicantName ? ` for ${row.lockApplicantName}` : ""} and cannot be edited or deleted until the booking or hold is released.
                  </div>
                </div>
              )}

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
                  label="Block"
                  hint="Recommended so per-block parking totals & block-override pricing apply cleanly."
                >
                  <select
                    className={GRID_INPUT}
                    value={form.blockId}
                    disabled={!canSubmit || !form.projectId}
                    onChange={(e) => setForm((prev) => ({ ...prev, blockId: e.target.value }))}
                  >
                    <option value="">No Block (Project-Level)</option>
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

                <GridFormField label="Slot No." required>
                  <input
                    type="text"
                    maxLength={50}
                    className={GRID_INPUT}
                    placeholder="e.g. B1-101 or P-12"
                    value={form.slotNo}
                    disabled={!canSubmit}
                    onChange={(e) => setForm((prev) => ({ ...prev, slotNo: e.target.value }))}
                  />
                </GridFormField>

                <div className="flex items-center justify-between rounded-md border px-3.5 py-2.5 self-end">
                  <div>
                    <div className="text-sm font-medium">Slot Active</div>
                    <div className="text-xs text-muted-foreground">
                      Inactive slots appear as Blocked in Parking Matrix.
                    </div>
                  </div>
                  <Switch
                    checked={form.isActive}
                    disabled={!canSubmit}
                    onCheckedChange={(checked) => setForm((prev) => ({ ...prev, isActive: checked }))}
                  />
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
                      ? `Slot "${form.slotNo.trim()}" already exists in this Project/Block.`
                      : `An inactive slot "${form.slotNo.trim()}" exists in this Project/Block. Saving will reactivate it.`}
                  </div>
                </div>
              )}
            </>
          ) : inspectorQuery.isLoading ? (
            <div className="flex items-center justify-center py-12 text-sm text-muted-foreground gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading slot details…
            </div>
          ) : inspectorQuery.isError ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
              {(inspectorQuery.error as Error)?.message || "Failed to load slot details."}
            </div>
          ) : inspectorQuery.data ? (() => {
            const liveSlot = inspectorQuery.data.slot;
            const liveAllottedTotal = liveSlot.AllottedTotalAmount ?? row?.allottedTotalAmount ?? null;
            const liveAllottedCharge = liveSlot.AllottedCharge ?? row?.allottedCharge ?? null;
            const liveAllottedGstRate = liveSlot.AllottedGstRate ?? row?.allottedGstRate ?? null;
            const liveBookingNo = liveSlot.LockBookingNo ?? row?.lockBookingNo ?? null;
            const liveApplicantName = liveSlot.LockApplicantName ?? row?.lockApplicantName ?? null;
            const liveHoldUntil = liveSlot.LockHoldUntil ?? row?.lockHoldUntil ?? null;
            return (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-lg border p-4 space-y-2">
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Parking Price
                  </div>
                  {liveAllottedTotal != null ? (
                    <div className="space-y-1">
                      <div className="text-xl font-bold text-primary tabular-nums">
                        {fmtINR(liveAllottedTotal)}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Booked price{liveBookingNo ? ` (${liveBookingNo})` : ""}
                        {liveAllottedCharge != null
                          ? ` · Base ${fmtINR(liveAllottedCharge)} + ${liveAllottedGstRate ?? 0}% GST`
                          : ""}
                      </div>
                      {inspectorQuery.data.applicableRate && (
                        <div className="text-xs text-muted-foreground pt-1 border-t border-border/60">
                          Standard {inspectorQuery.data.applicableRate.IsBlockOverride ? "block" : "project"} rate:{" "}
                          <span className="font-medium text-foreground tabular-nums">
                            {fmtINR(
                              totalWithGst(
                                Number(inspectorQuery.data.applicableRate.Charge || 0),
                                Number(inspectorQuery.data.applicableRate.GstRate ?? 18),
                              ),
                            )}
                          </span>
                          {!inspectorQuery.data.applicableRate.IsActive ? " (Inactive)" : ""}
                        </div>
                      )}
                    </div>
                  ) : inspectorQuery.data.applicableRate ? (
                    <div className="space-y-1">
                      <div className="text-xl font-bold text-primary tabular-nums">
                        {fmtINR(
                          totalWithGst(
                            Number(inspectorQuery.data.applicableRate.Charge || 0),
                            Number(inspectorQuery.data.applicableRate.GstRate ?? 18),
                          ),
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Base {fmtINR(inspectorQuery.data.applicableRate.Charge)} +{" "}
                        {inspectorQuery.data.applicableRate.GstRate ?? 18}% GST ·{" "}
                        {inspectorQuery.data.applicableRate.IsBlockOverride ? "Block rate" : "Project rate"}
                        {!inspectorQuery.data.applicableRate.IsActive ? " (Inactive)" : ""}
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-amber-700 dark:text-amber-400">
                      Price not set yet for {row?.parkingType} parking.
                    </div>
                  )}
                </div>

                <div className="rounded-lg border p-4 space-y-2">
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Availability
                  </div>
                  {row?.isLocked ? (
                    <div className="text-sm space-y-1">
                      <div className="font-medium text-amber-700 dark:text-amber-400">{row.lockReason}</div>
                      {liveApplicantName && (
                        <div className="text-xs text-muted-foreground">Customer: {liveApplicantName}</div>
                      )}
                      {liveHoldUntil && (
                        <div className="text-xs text-muted-foreground">
                          Hold expires: {new Date(liveHoldUntil).toLocaleString("en-IN")}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-xs text-muted-foreground">
                      {row?.isActive ? "Available for booking" : "Marked inactive (blocked)"}
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-lg border p-4 space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Booking History ({inspectorQuery.data.allotments.length})
                </div>
                {inspectorQuery.data.allotments.length === 0 ? (
                  <div className="text-xs text-muted-foreground py-3">
                    No parking allotments recorded against this slot yet.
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
                            {a.BookingStatus || "Standalone"} · {fmtINR(a.TotalAmount)}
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
            );
          })() : null}
        </div>

        <DialogFooter className="px-6 py-4 border-t bg-muted/20 flex items-center justify-between gap-2 sm:justify-between">
          <div>
            {row && canDelete && tab === "details" && (
              <button
                type="button"
                className={GRID_KEY_DANGER}
                disabled={saving || row.isLocked}
                title={row.isLocked ? `Locked: ${row.lockReason}` : "Delete this parking slot"}
                onClick={handleDelete}
              >
                {row.isLocked ? <Lock className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}
                {row.isLocked ? "Locked" : "Delete"}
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
                {row ? "Save Changes" : "Create Slot"}
              </button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
