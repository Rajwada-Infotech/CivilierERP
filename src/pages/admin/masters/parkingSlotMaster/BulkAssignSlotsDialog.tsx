import React, { useEffect, useMemo, useState } from "react";
import { Check, Layers, Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { GRID_BTN, GRID_BTN_BRAND, GRID_INPUT, GridFormField } from "@/components/crm/CrmDataTable";
import {
  type BlockOption,
  type ParkingSlotRow,
  bulkAssignParkingSlots,
} from "./config";

interface BulkAssignSlotsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedSlots: ParkingSlotRow[];
  blocks: BlockOption[];
  parkingTypes: string[];
  onAssigned: () => void;
}

export function BulkAssignSlotsDialog({
  open,
  onOpenChange,
  selectedSlots,
  blocks,
  parkingTypes,
  onAssigned,
}: BulkAssignSlotsDialogProps) {
  const [blockAction, setBlockAction] = useState<string>("__keep__");
  const [parkingType, setParkingType] = useState<string>("__keep__");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setBlockAction("__keep__");
    setParkingType("__keep__");
  }, [open]);

  const unlockedSlots = useMemo(() => selectedSlots.filter((s) => !s.isLocked), [selectedSlots]);
  const lockedCount = selectedSlots.length - unlockedSlots.length;
  const projectIds = useMemo(() => [...new Set(unlockedSlots.map((s) => s.projectId))], [unlockedSlots]);
  const singleProjectId = projectIds.length === 1 ? projectIds[0] : null;

  const projectBlocks = useMemo(() => {
    if (!singleProjectId) return [];
    return blocks.filter((b) => String(b.ProjectId) === singleProjectId && Boolean(b.IsActive));
  }, [blocks, singleProjectId]);

  const hasChanges = blockAction !== "__keep__" || parkingType !== "__keep__";

  const handleApply = async () => {
    if (!unlockedSlots.length || !hasChanges) return;
    setSaving(true);
    try {
      const payload: { ids: number[]; BlockId?: number | null; ParkingType?: string } = {
        ids: unlockedSlots.map((s) => s.id),
      };
      if (blockAction === "__clear__") payload.BlockId = null;
      else if (blockAction !== "__keep__") payload.BlockId = Number(blockAction);
      if (parkingType !== "__keep__") payload.ParkingType = parkingType;

      const res = await bulkAssignParkingSlots(payload);
      toast.success(res.message);
      onAssigned();
      onOpenChange(false);
    } catch (err) {
      toast.error((err as Error).message || "Failed to update slots");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg p-0 gap-0">
        <DialogHeader className="px-6 pt-5 pb-4 border-b">
          <DialogTitle className="flex items-center gap-2 text-lg">
            <Layers className="h-5 w-5 text-primary" />
            Bulk Reassign Slots
          </DialogTitle>
          <DialogDescription>
            Update Block or Parking Type for {unlockedSlots.length} unlocked slot(s)
            {lockedCount > 0 ? ` (${lockedCount} booked/held slot(s) will be skipped)` : ""}.
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 py-5 space-y-4">
          <GridFormField
            label="Assign Block"
            hint={
              singleProjectId
                ? "Move selected slots into a Block so per-block totals & block-override pricing apply."
                : "Select slots from a single Project to assign a Block."
            }
          >
            <select
              className={GRID_INPUT}
              value={blockAction}
              disabled={!singleProjectId}
              onChange={(e) => setBlockAction(e.target.value)}
            >
              <option value="__keep__">Keep existing block</option>
              <option value="__clear__">Clear block (Project-level)</option>
              {projectBlocks.map((b) => (
                <option key={b.Id} value={String(b.Id)}>
                  {b.BlockName}
                </option>
              ))}
            </select>
          </GridFormField>

          <GridFormField label="Change Parking Type">
            <select
              className={GRID_INPUT}
              value={parkingType}
              onChange={(e) => setParkingType(e.target.value)}
            >
              <option value="__keep__">Keep existing type</option>
              {parkingTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </GridFormField>
        </div>

        <DialogFooter className="px-6 py-4 border-t bg-muted/20">
          <button type="button" className={GRID_BTN} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button
            type="button"
            className={GRID_BTN_BRAND}
            disabled={saving || !unlockedSlots.length || !hasChanges}
            onClick={handleApply}
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            Apply to {unlockedSlots.length} Slot{unlockedSlots.length === 1 ? "" : "s"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
