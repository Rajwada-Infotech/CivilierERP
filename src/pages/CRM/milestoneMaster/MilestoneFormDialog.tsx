import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ExternalLink, Loader2, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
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
  GridToneMark,
} from "@/components/crm/CrmDataTable";
import { translateError } from "@/lib/translateError";
import { cn } from "@/lib/utils";
import {
  createMilestone,
  fetchMilestoneInspector,
  updateMilestone,
  type MilestoneRow,
} from "./config";

interface MilestoneFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingRow: MilestoneRow | null;
  allMilestones: MilestoneRow[];
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onChanged: () => Promise<void>;
  onDelete: (row: MilestoneRow) => Promise<void>;
  onOpenPlan?: (planId: number) => void;
}

export const MilestoneFormDialog: React.FC<MilestoneFormDialogProps> = ({
  open,
  onOpenChange,
  editingRow,
  allMilestones,
  canCreate,
  canEdit,
  canDelete,
  onChanged,
  onDelete,
  onOpenPlan,
}) => {
  const qc = useQueryClient();
  const canWrite = editingRow ? canEdit : canCreate;

  const [name, setName] = useState("");
  const [sortOrder, setSortOrder] = useState("1");
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editingRow) {
      setName(editingRow.name);
      setSortOrder(String(editingRow.sortOrder));
      setIsActive(editingRow.isActive);
    } else {
      const nextSort = allMilestones.reduce((max, r) => Math.max(max, r.sortOrder), 0) + 1;
      setName("");
      setSortOrder(String(nextSort));
      setIsActive(true);
    }
  }, [open, editingRow, allMilestones]);

  const { data: inspectorData, isLoading: inspectorLoading } = useQuery({
    queryKey: ["crm-milestone-inspector", editingRow?.id],
    queryFn: () => fetchMilestoneInspector(editingRow!.id),
    enabled: open && Boolean(editingRow?.id),
    staleTime: 30_000,
  });

  const duplicateMilestone = useMemo(() => {
    const clean = name.trim().toLowerCase();
    if (!clean) return null;
    return allMilestones.find((r) => r.name.trim().toLowerCase() === clean && r.id !== editingRow?.id) ?? null;
  }, [name, allMilestones, editingRow]);

  const isReservedBooking = name.trim().toLowerCase() === "booking";

  const handleSave = async () => {
    if (!canWrite) return;
    const cleanName = name.trim();
    if (!cleanName) {
      toast.error("Milestone name is required");
      return;
    }
    if (isReservedBooking) {
      toast.error('"Booking" is a fixed amount handled automatically in Payment Plans.');
      return;
    }
    if (duplicateMilestone) {
      toast.error(`A milestone named "${duplicateMilestone.name}" already exists.`);
      return;
    }

    setSaving(true);
    try {
      const parsedSort = sortOrder.trim() === "" ? 0 : parseInt(sortOrder, 10);
      if (editingRow) {
        await updateMilestone(editingRow.id, {
          Name: cleanName,
          SortOrder: Number.isFinite(parsedSort) ? parsedSort : 0,
          IsActive: isActive,
        });
        toast.success(`Milestone "${cleanName}" updated`);
      } else {
        await createMilestone({
          Name: cleanName,
          SortOrder: Number.isFinite(parsedSort) ? parsedSort : 0,
          IsActive: isActive,
        });
        toast.success(`Milestone "${cleanName}" created`);
      }
      await onChanged();
      await qc.invalidateQueries({ queryKey: ["crm-milestone-inspector"] });
      onOpenChange(false);
    } catch (e) {
      toast.error(translateError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg p-0 gap-0 overflow-hidden">
        <DialogHeader className="px-5 pt-4 pb-3 border-b border-border bg-card">
          <DialogTitle className="text-base font-bold">
            {editingRow ? `Edit ${editingRow.name}` : "New Milestone"}
          </DialogTitle>
          <DialogDescription className="sr-only">
            Configure milestone name, display sort order, status, and view Payment Plan dependencies.
          </DialogDescription>
        </DialogHeader>
        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto thin-scroll">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_110px] gap-3">
            <GridFormField label="Milestone Name" required>
              <input
                value={name}
                readOnly={!canWrite}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Foundation & Plinth"
                className={cn(
                  GRID_INPUT,
                  (isReservedBooking || duplicateMilestone) && "border-destructive focus:border-destructive",
                )}
              />
              {isReservedBooking && (
                <p className="flex items-center gap-1.5 text-xs text-destructive mt-1">
                  <AlertTriangle size={12} /> &quot;Booking&quot; is reserved for fixed Booking amounts in Payment Plans.
                </p>
              )}
              {!isReservedBooking && duplicateMilestone && (
                <p className="flex items-center gap-1.5 text-xs text-destructive mt-1">
                  <AlertTriangle size={12} /> Milestone &quot;{duplicateMilestone.name}&quot; already exists.
                </p>
              )}
            </GridFormField>
            <GridFormField label="Display Order">
              <input
                type="number"
                value={sortOrder}
                readOnly={!canWrite}
                onChange={(e) => setSortOrder(e.target.value)}
                className={cn(GRID_INPUT, "text-right tabular-nums")}
              />
            </GridFormField>
          </div>

          <GridFormField label="Operational Status">
            <div className="flex items-center justify-between h-9 px-3 rounded-md border border-border bg-card">
              <span className="text-xs font-medium text-foreground">
                {isActive ? "Active — offered in Payment Plans" : "Inactive — hidden from new plans"}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={isActive}
                disabled={!canWrite}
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

          {editingRow && (
            <div className="rounded-lg border border-border bg-muted/20 p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-foreground">
                <span>Payment Plan Dependencies</span>
                <span className="tabular-nums text-muted-foreground">
                  {inspectorLoading ? "Loading…" : `${inspectorData?.plans.length ?? editingRow.planCount} plan(s)`}
                </span>
              </div>
              {inspectorLoading ? (
                <div className="h-10 rounded bg-muted animate-pulse" />
              ) : (inspectorData?.plans.length ?? 0) === 0 ? (
                <p className="text-xs text-muted-foreground">Not used in any payment plan yet — safe to delete.</p>
              ) : (
                <div className="space-y-1.5 max-h-36 overflow-y-auto thin-scroll">
                  {inspectorData?.plans.map((p) => (
                    <div
                      key={p.PlanId}
                      className="flex items-center justify-between gap-2 text-xs rounded border border-border bg-card px-2.5 py-1.5"
                    >
                      {onOpenPlan ? (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenChange(false);
                            onOpenPlan(p.PlanId);
                          }}
                          className="font-medium text-primary hover:underline truncate inline-flex items-center gap-1"
                        >
                          <span className="truncate">{p.PlanName}</span>
                          <ExternalLink size={11} className="shrink-0" />
                        </button>
                      ) : (
                        <span className="font-medium text-foreground truncate">{p.PlanName}</span>
                      )}
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="tabular-nums font-semibold">{p.SharePercent}%</span>
                        <GridToneMark text={p.IsActive ? "Active" : "Inactive"} tone={p.IsActive ? "done" : "draft"} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <DialogFooter className="px-5 py-3 border-t border-border bg-card flex flex-wrap items-center justify-between gap-2 sm:justify-between">
          <div>
            {editingRow && canDelete && (
              <button
                type="button"
                disabled={editingRow.inUse}
                title={editingRow.inUse ? `Used in ${editingRow.planCount} payment plan(s)` : "Delete milestone"}
                onClick={() => {
                  void onDelete(editingRow).then(() => onOpenChange(false));
                }}
                className={cn(GRID_KEY_DANGER, "h-9 px-3")}
              >
                <Trash2 size={13} /> Delete
              </button>
            )}
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <button type="button" onClick={() => onOpenChange(false)} className={GRID_BTN}>
              Cancel
            </button>
            {canWrite && (
              <button type="button" onClick={() => void handleSave()} disabled={saving} className={GRID_BTN_BRAND}>
                {saving ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                {editingRow ? "Save changes" : "Create milestone"}
              </button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
