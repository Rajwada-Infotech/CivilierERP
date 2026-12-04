import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  ListChecks,
  Lock,
  Pencil,
  Plus,
  Power,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_KEY,
  GridSearch,
  GridTabs,
  GridToneMark,
} from "@/components/crm/CrmDataTable";
import { translateError } from "@/lib/translateError";
import { cn, naturalCompare } from "@/lib/utils";
import {
  deleteMilestone,
  toggleMilestoneStatus,
  type MilestoneRow,
  type MilestoneStatusTab,
} from "./config";
import { MilestoneFormDialog } from "./MilestoneFormDialog";

interface MilestoneCatalogDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  milestones: MilestoneRow[];
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canCreatePlan: boolean;
  onChanged: () => Promise<void>;
  onOpenPlan: (planId: number) => void;
  onCreatePlanFromMilestones: (selected: MilestoneRow[]) => void;
}

const isReservedBookingName = (name: string) => name.trim().toLowerCase() === "booking";

export const MilestoneCatalogDialog: React.FC<MilestoneCatalogDialogProps> = ({
  open,
  onOpenChange,
  milestones,
  canCreate,
  canEdit,
  canDelete,
  canCreatePlan,
  onChanged,
  onOpenPlan,
  onCreatePlanFromMilestones,
}) => {
  const ask = useSheetAsk();
  const [tab, setTab] = useState<MilestoneStatusTab>("all");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);

  const editingRow = useMemo(
    () => (editingId != null ? milestones.find((m) => m.id === editingId) ?? null : null),
    [milestones, editingId],
  );

  // Respect core Booking logic: "Booking" is a fixed ₹ amount handled at MilestoneNo = 0, never an unused % stage.
  const configurableMilestones = useMemo(
    () => milestones.filter((m) => !isReservedBookingName(m.name)),
    [milestones],
  );

  const counts = useMemo(
    () => ({
      all: milestones.length,
      active: milestones.filter((m) => m.isActive).length,
      inactive: milestones.filter((m) => !m.isActive).length,
      in_use: configurableMilestones.filter((m) => m.inUse).length,
      unused: configurableMilestones.filter((m) => !m.inUse).length,
    }),
    [milestones, configurableMilestones],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...milestones]
      .filter((m) => {
        const reserved = isReservedBookingName(m.name);
        if (tab === "active" && !m.isActive) return false;
        if (tab === "inactive" && m.isActive) return false;
        if (tab === "in_use" && (reserved || !m.inUse)) return false;
        if (tab === "unused" && (reserved || m.inUse)) return false;
        if (q && !m.name.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => a.sortOrder - b.sortOrder || naturalCompare(a.name, b.name));
  }, [milestones, tab, search]);

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleToggle = async (r: MilestoneRow) => {
    if (isReservedBookingName(r.name)) return;
    try {
      const res = await toggleMilestoneStatus(r.id, !r.isActive);
      toast.success(res.message || `${r.name} ${!r.isActive ? "activated" : "deactivated"}`);
      await onChanged();
    } catch (e) {
      toast.error(translateError(e));
    }
  };

  const handleDelete = async (r: MilestoneRow) => {
    if (isReservedBookingName(r.name)) {
      toast.warning('"Booking" is reserved for fixed Booking amounts in Payment Plans.');
      return;
    }
    if (r.inUse) {
      toast.warning(`"${r.name}" is used in ${r.planCount} payment plan(s) and cannot be deleted.`);
      return;
    }
    const ok = await ask.confirm(`Permanently delete milestone "${r.name}"?`, {
      okLabel: "Delete milestone",
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteMilestone(r.id);
      toast.success(`Milestone "${r.name}" deleted`);
      setSelectedIds((prev) => prev.filter((id) => id !== r.id));
      await onChanged();
    } catch (e) {
      toast.error(translateError(e));
    }
  };

  const selectedMilestones = useMemo(
    () => milestones.filter((m) => selectedIds.includes(m.id) && !isReservedBookingName(m.name)),
    [milestones, selectedIds],
  );

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-3xl max-h-[88vh] flex flex-col p-0 gap-0 overflow-hidden">
          <DialogHeader className="px-6 pt-5 pb-3 border-b border-border bg-card">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <DialogTitle className="flex items-center gap-2 text-lg">
                  <ListChecks className="h-5 w-5 text-primary" />
                  Milestone Catalog
                </DialogTitle>
                <DialogDescription className="mt-1">
                  Reusable % stages used across Payment Plans. &quot;Booking&quot; is reserved for each plan&apos;s fixed ₹ Booking Amount.
                </DialogDescription>
              </div>
              <div className="flex items-center gap-2">
                {canCreatePlan && selectedMilestones.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenChange(false);
                      onCreatePlanFromMilestones(selectedMilestones);
                    }}
                    className={GRID_BTN}
                  >
                    <Sparkles size={13} /> New Plan with {selectedMilestones.length} Selected
                  </button>
                )}
                {canCreate && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(null);
                      setFormOpen(true);
                    }}
                    className={GRID_BTN_BRAND}
                  >
                    <Plus size={13} /> New Milestone
                  </button>
                )}
              </div>
            </div>

            <div className="mt-3 -mb-3">
              <GridTabs
                active={tab}
                label="Milestone catalog filter"
                onChange={(k) => setTab(k as MilestoneStatusTab)}
                tabs={[
                  { key: "all", label: "All", count: counts.all },
                  { key: "active", label: "Active", count: counts.active },
                  { key: "inactive", label: "Inactive", count: counts.inactive },
                  { key: "in_use", label: "In Plans", count: counts.in_use },
                  { key: "unused", label: "Unused", count: counts.unused },
                ]}
              />
            </div>
          </DialogHeader>

          <div className="px-6 py-3 border-b border-border bg-muted/20 flex flex-wrap items-center justify-between gap-2">
            <GridSearch value={search} onChange={setSearch} placeholder="Search milestone stage…" />
            <span className="text-xs text-muted-foreground tabular-nums">{filtered.length} stage(s)</span>
          </div>

          <div className="flex-1 overflow-y-auto px-6 py-4 space-y-2 thin-scroll">
            {filtered.length === 0 ? (
              <div className="py-10 text-center text-sm text-muted-foreground">No milestones match this filter.</div>
            ) : (
              filtered.map((m) => {
                const reserved = isReservedBookingName(m.name);
                const checked = selectedIds.includes(m.id);
                return (
                  <div
                    key={m.id}
                    className={cn(
                      "rounded-lg border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 transition-colors",
                      checked ? "border-primary bg-primary/[0.04]" : "border-border bg-card",
                    )}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {!reserved ? (
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelect(m.id)}
                          aria-label={`Select ${m.name}`}
                          className="h-4 w-4 rounded border-border accent-primary"
                        />
                      ) : (
                        <Lock size={14} className="text-muted-foreground shrink-0" />
                      )}
                      <span className="text-xs font-semibold tabular-nums text-muted-foreground w-7">#{m.sortOrder}</span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sm text-foreground">{m.name}</span>
                          {reserved ? (
                            <GridToneMark text="System Reserved (Fixed ₹)" tone="draft" />
                          ) : (
                            <GridToneMark text={m.isActive ? "Active" : "Inactive"} tone={m.isActive ? "done" : "stopped"} />
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {reserved
                            ? "Automatically handled as Stage 0 (BookingAmount ₹) in every Payment Plan."
                            : m.inUse
                              ? `Used in ${m.planCount} payment plan(s)`
                              : "Available in catalog — not yet added to any plan"}
                        </div>
                      </div>
                    </div>

                    {!reserved && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(m.id);
                            setFormOpen(true);
                          }}
                          className={cn(GRID_KEY, "h-7 px-2.5")}
                        >
                          <Pencil size={12} /> {m.inUse ? "Inspect / Edit" : "Edit"}
                        </button>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => void handleToggle(m)}
                            className={cn(GRID_KEY, "h-7 px-2")}
                            title={m.isActive ? "Deactivate" : "Activate"}
                          >
                            {m.isActive ? <Power size={12} /> : <CheckCircle2 size={12} />}
                          </button>
                        )}
                        {canDelete && !m.inUse && (
                          <button
                            type="button"
                            onClick={() => void handleDelete(m)}
                            className={cn(GRID_KEY, "h-7 px-2 text-destructive hover:border-destructive/50")}
                            title="Delete milestone"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>

      <MilestoneFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        editingRow={editingRow}
        allMilestones={milestones}
        canCreate={canCreate}
        canEdit={canEdit}
        canDelete={canDelete}
        onChanged={onChanged}
        onDelete={handleDelete}
        onOpenPlan={(planId) => {
          setFormOpen(false);
          onOpenChange(false);
          onOpenPlan(planId);
        }}
      />
    </>
  );
};
