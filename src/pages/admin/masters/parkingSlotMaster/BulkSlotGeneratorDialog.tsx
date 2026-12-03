import React, { useEffect, useMemo, useState } from "react";
import { Check, Loader2, Sparkles } from "lucide-react";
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
  ALL,
  type BlockOption,
  type CompanyOption,
  type ParkingSlotRow,
  type ProjectOption,
  bulkGenerateParkingSlots,
  generateSlotSequence,
  projectBelongsToCompany,
} from "./config";

interface BulkSlotGeneratorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  companies: CompanyOption[];
  projects: ProjectOption[];
  blocks: BlockOption[];
  parkingTypes: string[];
  existingSlots: ParkingSlotRow[];
  defaultFilters?: { companyId?: string; projectId?: string; blockId?: string; parkingType?: string };
  onGenerated: () => void;
}

export function BulkSlotGeneratorDialog({
  open,
  onOpenChange,
  companies,
  projects,
  blocks,
  parkingTypes,
  existingSlots,
  defaultFilters,
  onGenerated,
}: BulkSlotGeneratorDialogProps) {
  const [companyId, setCompanyId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [blockId, setBlockId] = useState("");
  const [parkingType, setParkingType] = useState(parkingTypes[0] || "Open");
  const [prefix, setPrefix] = useState("P-");
  const [startNum, setStartNum] = useState("1");
  const [count, setCount] = useState("10");
  const [padWidth, setPadWidth] = useState("2");
  const [suffix, setSuffix] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCompanyId(defaultFilters?.companyId && defaultFilters.companyId !== ALL ? defaultFilters.companyId : "");
    setProjectId(defaultFilters?.projectId && defaultFilters.projectId !== ALL ? defaultFilters.projectId : "");
    setBlockId(defaultFilters?.blockId && defaultFilters.blockId !== ALL ? defaultFilters.blockId : "");
    setParkingType(
      defaultFilters?.parkingType && defaultFilters.parkingType !== ALL
        ? defaultFilters.parkingType
        : parkingTypes[0] || "Open",
    );
  }, [open, defaultFilters, parkingTypes]);

  const filteredProjects = useMemo(
    () => projects.filter((p) => projectBelongsToCompany(p, companyId)),
    [projects, companyId],
  );

  const activeBlocks = useMemo(() => {
    if (!projectId) return [];
    return blocks.filter((b) => String(b.ProjectId) === projectId && Boolean(b.IsActive));
  }, [blocks, projectId]);

  const previewList = useMemo(
    () =>
      generateSlotSequence(
        prefix,
        Number(startNum || 0),
        Number(count || 0),
        Number(padWidth || 0),
        suffix,
      ),
    [prefix, startNum, count, padWidth, suffix],
  );

  const existingSet = useMemo(() => {
    if (!projectId) return new Set<string>();
    const set = new Set<string>();
    for (const s of existingSlots) {
      if (s.projectId === projectId && (s.blockId || "") === (blockId || "") && s.isActive) {
        set.add(s.slotNo.trim().toLowerCase());
      }
    }
    return set;
  }, [existingSlots, projectId, blockId]);

  const collisionCount = useMemo(
    () => previewList.filter((s) => existingSet.has(s.toLowerCase())).length,
    [previewList, existingSet],
  );

  const handleGenerate = async () => {
    if (!projectId) {
      toast.error("Select a project first");
      return;
    }
    if (!previewList.length) {
      toast.error("Enter a valid count (1 to 500)");
      return;
    }
    setSaving(true);
    try {
      const res = await bulkGenerateParkingSlots({
        ProjectId: Number(projectId),
        BlockId: blockId ? Number(blockId) : null,
        ParkingType: parkingType,
        SlotNumbers: previewList,
        IsActive: true,
      });
      toast.success(res.message);
      onGenerated();
      onOpenChange(false);
    } catch (err) {
      toast.error((err as Error).message || "Failed to generate slots");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl p-0 gap-0">
        <DialogHeader className="px-6 pt-5 pb-4 border-b">
          <DialogTitle className="flex items-center gap-2 text-lg">
            <Sparkles className="h-5 w-5 text-primary" />
            Bulk Generate Parking Slots
          </DialogTitle>
          <DialogDescription>
            Create a numbered series of parking slots in one batch. Existing active slots are automatically skipped.
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 py-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <GridFormField label="Company (optional filter)">
              <select
                className={GRID_INPUT}
                value={companyId}
                onChange={(e) => {
                  const cid = e.target.value;
                  const valid = projects.find((p) => String(p.id) === projectId && projectBelongsToCompany(p, cid));
                  setCompanyId(cid);
                  if (!valid) {
                    setProjectId("");
                    setBlockId("");
                  }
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
                value={projectId}
                onChange={(e) => {
                  const pid = e.target.value;
                  const proj = projects.find((p) => String(p.id) === pid);
                  setProjectId(pid);
                  if (proj?.company_id) setCompanyId(String(proj.company_id));
                  setBlockId("");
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

            <GridFormField label="Block (recommended)">
              <select
                className={GRID_INPUT}
                value={blockId}
                disabled={!projectId}
                onChange={(e) => setBlockId(e.target.value)}
              >
                <option value="">No Block (Project-Level)</option>
                {activeBlocks.map((b) => (
                  <option key={b.Id} value={String(b.Id)}>
                    {b.BlockName}
                  </option>
                ))}
              </select>
            </GridFormField>

            <GridFormField label="Parking Type" required>
              <select
                className={GRID_INPUT}
                value={parkingType}
                onChange={(e) => setParkingType(e.target.value)}
              >
                {parkingTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </GridFormField>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <GridFormField label="Prefix">
              <input className={GRID_INPUT} value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="P-" />
            </GridFormField>
            <GridFormField label="Start #" required>
              <input type="number" min="0" className={GRID_INPUT} value={startNum} onChange={(e) => setStartNum(e.target.value)} />
            </GridFormField>
            <GridFormField label="Count (max 500)" required>
              <input type="number" min="1" max="500" className={GRID_INPUT} value={count} onChange={(e) => setCount(e.target.value)} />
            </GridFormField>
            <GridFormField label="Zero Pad">
              <input type="number" min="0" max="6" className={GRID_INPUT} value={padWidth} onChange={(e) => setPadWidth(e.target.value)} />
            </GridFormField>
            <GridFormField label="Suffix">
              <input className={GRID_INPUT} value={suffix} onChange={(e) => setSuffix(e.target.value)} placeholder="" />
            </GridFormField>
          </div>

          <div className="rounded-lg border bg-muted/30 p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-foreground">
                Preview ({previewList.length} slot{previewList.length === 1 ? "" : "s"})
              </span>
              {collisionCount > 0 && (
                <span className="text-amber-700 dark:text-amber-400">
                  {collisionCount} existing active slot(s) will be skipped
                </span>
              )}
            </div>
            <div className="text-xs text-muted-foreground font-mono break-all">
              {previewList.length === 0
                ? "Enter a count of 1 or more to preview."
                : previewList.length <= 12
                  ? previewList.join(", ")
                  : `${previewList.slice(0, 6).join(", ")} … ${previewList.slice(-4).join(", ")}`}
            </div>
          </div>
        </div>

        <DialogFooter className="px-6 py-4 border-t bg-muted/20">
          <button type="button" className={GRID_BTN} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button
            type="button"
            className={GRID_BTN_BRAND}
            disabled={saving || !projectId || previewList.length === 0}
            onClick={handleGenerate}
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            Generate {previewList.length} Slot{previewList.length === 1 ? "" : "s"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
