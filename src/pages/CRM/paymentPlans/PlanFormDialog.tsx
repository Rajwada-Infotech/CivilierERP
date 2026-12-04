import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CreditCard,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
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
  GRID_KEY,
  GridFormField,
  GridToneMark,
} from "@/components/crm/CrmDataTable";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { translateError } from "@/lib/translateError";
import { cn } from "@/lib/utils";
import {
  API,
  companiesOf,
  fetchPlanDetail,
  parseTaggedProjects,
  type Company,
  type MilestoneMasterOption,
  type Project,
} from "./config";

export type PlanFormTarget =
  | { mode: "create"; initialItems?: Array<{ MilestoneMasterId: number; MilestoneName: string; Percent?: number }> }
  | { mode: "edit"; id: number }
  | { mode: "clone"; sourceId: number }
  | null;

type Item = { MilestoneMasterId: string; MilestoneName: string; Percent: string };
const BOOKING_ROW: Item = { MilestoneMasterId: "", MilestoneName: "Booking", Percent: "" };

export const PlanFormDialog: React.FC<{
  target: PlanFormTarget;
  onClose: () => void;
  onSaved: () => Promise<void>;
  milestoneMaster: MilestoneMasterOption[];
  milestonesFailed: boolean;
  canCreateMilestone?: boolean;
  companies: Company[];
  projects: Project[];
}> = ({ target, onClose, onSaved, milestoneMaster, milestonesFailed, canCreateMilestone = false, companies, projects }) => {
  const qc = useQueryClient();
  const editingId = target?.mode === "edit" ? target.id : null;
  const sourceId = target?.mode === "edit" ? target.id : target?.mode === "clone" ? target.sourceId : null;
  const isClone = target?.mode === "clone";

  const [loading, setLoading] = useState(false);
  const [planName, setPlanName] = useState("");
  const [description, setDescription] = useState("");
  const [bookingAmount, setBookingAmount] = useState("");
  const [items, setItems] = useState<Item[]>([BOOKING_ROW]);
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [projectTagsTouched, setProjectTagsTouched] = useState(false);
  const [tagCompanyId, setTagCompanyId] = useState("");
  const [tagProjectPick, setTagProjectPick] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [activeBookingCount, setActiveBookingCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [inlineMilestoneOpen, setInlineMilestoneOpen] = useState(false);
  const [newMilestoneName, setNewMilestoneName] = useState("");
  const [creatingMilestone, setCreatingMilestone] = useState(false);

  const requestRef = useRef(0);
  useEffect(() => {
    if (target === null) return;
    const requestId = ++requestRef.current;
    setPlanName("");
    setDescription("");
    setBookingAmount("");
    const presetItems =
      target.mode === "create" && target.initialItems?.length
        ? [
            BOOKING_ROW,
            ...target.initialItems.map((it) => ({
              MilestoneMasterId: String(it.MilestoneMasterId),
              MilestoneName: it.MilestoneName,
              Percent: it.Percent != null ? String(it.Percent) : "",
            })),
          ]
        : [BOOKING_ROW];
    setItems(presetItems);
    setProjectIds([]);
    setProjectTagsTouched(false);
    setTagCompanyId("");
    setTagProjectPick("");
    setIsActive(true);
    setActiveBookingCount(0);
    setInlineMilestoneOpen(false);
    setNewMilestoneName("");

    if (sourceId === null) return;
    setLoading(true);
    fetchPlanDetail(sourceId)
      .then(({ plan, items: planItems }) => {
        if (requestRef.current !== requestId) return;
        setPlanName(isClone ? `${plan.PlanName} (Copy)` : plan.PlanName);
        setDescription(plan.Description || "");
        setBookingAmount(plan.BookingAmount != null ? String(plan.BookingAmount) : "");
        setProjectIds(parseTaggedProjects(plan.ProjectsJson).map((row) => String(row.ProjectId)));
        setIsActive(isClone ? true : plan.IsActive !== false && plan.IsActive !== 0);
        setActiveBookingCount(isClone ? 0 : Number(plan.ActiveBookingCount ?? 0) || 0);
        if (isClone) setProjectTagsTouched(true);
        setItems(
          planItems.length
            ? planItems.map((i) => ({
                MilestoneMasterId: i.MilestoneMasterId ? String(i.MilestoneMasterId) : "",
                MilestoneName: i.MilestoneName,
                Percent: String(i.Percent),
              }))
            : [BOOKING_ROW],
        );
      })
      .catch((e) => {
        if (requestRef.current === requestId) {
          toast.error(e instanceof Error ? e.message : "Failed to load plan");
          onClose();
        }
      })
      .finally(() => {
        if (requestRef.current === requestId) setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const companiesById = useMemo(() => new Map(companies.map((c) => [String(c.id), c])), [companies]);
  const projectsById = useMemo(() => new Map(projects.map((p) => [String(p.id), p])), [projects]);
  const projectsForTagCompany = useMemo(
    () => (tagCompanyId ? projects.filter((p) => companiesOf(p).includes(tagCompanyId)) : []),
    [projects, tagCompanyId],
  );

  const selectedTagged = projectIds.map((id) => {
    const p = projectsById.get(id);
    const company = p ? companiesById.get(String(p.company_id)) : null;
    return { id, name: p?.name ?? "Outside your project access", companyName: company?.name ?? "", known: Boolean(p) };
  });

  const totalPct = Math.round(items.slice(1).reduce((s, i) => s + (parseFloat(i.Percent) || 0), 0) * 100) / 100;
  const remainingPct = Math.round((100 - totalPct) * 100) / 100;
  const balanced = Math.round(totalPct * 100) === 10000;

  const hasUnusedMilestones = useMemo(() => {
    const used = new Set(items.slice(1).map((i) => i.MilestoneMasterId).filter(Boolean));
    return milestoneMaster.some(
      (m) => Boolean(m.IsActive) && m.Name?.trim().toLowerCase() !== "booking" && !used.has(String(m.Id)),
    );
  }, [milestoneMaster, items]);

  const moveMilestone = (idx: number, dir: -1 | 1) => {
    const swapIdx = idx + dir;
    if (idx < 1 || swapIdx < 1 || swapIdx >= items.length) return;
    setItems((prev) => {
      const next = [...prev];
      const temp = next[idx];
      next[idx] = next[swapIdx];
      next[swapIdx] = temp;
      return next;
    });
  };

  const applyRemainderToLast = () => {
    if (items.length < 2) return;
    const lastIdx = items.length - 1;
    const currentLast = parseFloat(items[lastIdx].Percent) || 0;
    const targetLast = Math.round((currentLast + remainingPct) * 100) / 100;
    if (targetLast <= 0 || targetLast > 100) {
      toast.warning("Adjust earlier milestone percentages so the final row stays between 0.01% and 100%.");
      return;
    }
    setItems((prev) => prev.map((x, i) => (i === lastIdx ? { ...x, Percent: String(targetLast) } : x)));
  };

  const save = async () => {
    if (!planName.trim()) {
      toast.warning("Plan name is required");
      return;
    }
    const bAmt = parseFloat(bookingAmount);
    if (bookingAmount === "" || !Number.isFinite(bAmt) || bAmt < 0) {
      toast.warning("Enter a valid non-negative booking amount");
      return;
    }
    if (items.length < 2) {
      toast.warning("Add at least one milestone after Booking");
      return;
    }
    if (!balanced) {
      toast.error(`Milestones after Booking must total 100% (currently ${totalPct}%)`);
      return;
    }
    if (items.slice(1).some((it) => !it.MilestoneMasterId)) {
      toast.warning("Pick a milestone from Milestone Master for every row");
      return;
    }
    const seen = new Set<string>();
    for (const it of items) {
      if (!it.MilestoneMasterId) continue;
      if (seen.has(it.MilestoneMasterId)) {
        toast.error(`"${it.MilestoneName}" is picked more than once`);
        return;
      }
      seen.add(it.MilestoneMasterId);
    }

    setSaving(true);
    try {
      const normalizedItems = items.map((it, idx) => (idx === 0 ? { ...it, Percent: "0" } : it));
      const body: Record<string, unknown> = {
        PlanName: planName.trim(),
        Description: description.trim() || null,
        BookingAmount: bAmt,
        Items: normalizedItems,
        IsActive: isActive,
      };
      if (editingId == null || projectTagsTouched) {
        body.ProjectIds = projectIds.map((id) => parseInt(id, 10)).filter(Number.isFinite);
      }

      const res = await fetchWithAuth(editingId != null ? `${API}/${editingId}` : API, {
        method: editingId != null ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't save the payment plan");

      if (editingId != null && data.bookingsUsingPlan > 0) {
        toast.success(
          `Payment plan updated. ${data.bookingsUsingPlan} existing booking(s) keep their original schedule; new bookings pick up this split.`,
          { duration: 6000 },
        );
      } else {
        toast.success(editingId != null ? "Payment plan updated" : isClone ? "Cloned payment plan created" : "Payment plan created");
      }
      await onSaved();
      onClose();
    } catch (e: unknown) {
      toast.error(translateError(e instanceof Error ? e.message : "Save failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col p-0 gap-0 overflow-hidden">
        <DialogHeader className="px-5 pt-4 pb-3 border-b border-border bg-card">
          <div className="flex items-start gap-3">
            <span className="w-9 h-9 rounded-md bg-primary text-primary-foreground flex items-center justify-center shrink-0 mt-0.5">
              <CreditCard size={18} />
            </span>
            <div>
              <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground">
                CRM · Setup · Payment Plans
              </div>
              <DialogTitle className="text-base font-bold leading-snug mt-0.5">
                {editingId != null ? `Edit ${planName || "Payment Plan"}` : isClone ? "Clone Payment Plan" : "New Payment Plan"}
              </DialogTitle>
            </div>
          </div>
          <DialogDescription className="sr-only">
            Configure booking amount, milestone percentages summing to 100%, and project tags.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 thin-scroll">
          {loading ? (
            <div className="space-y-3">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-10 rounded-md bg-muted animate-pulse" />
              ))}
            </div>
          ) : (
            <>
              {editingId != null && activeBookingCount > 0 && (
                <div role="status" className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                  <div>
                    <span className="font-semibold">Template snapshot notice: </span>
                    {activeBookingCount} active booking(s) use this plan. Existing buyer payment schedules stay frozen; edits only affect new bookings created afterward.
                  </div>
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <GridFormField label="Plan Name" required>
                  <input
                    value={planName}
                    onChange={(e) => setPlanName(e.target.value)}
                    placeholder="e.g. Construction Linked Plan (CLP)"
                    className={GRID_INPUT}
                  />
                </GridFormField>

                <GridFormField label="Description">
                  <input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Optional short note for sales team"
                    className={GRID_INPUT}
                  />
                </GridFormField>
              </div>

              {/* Milestones Section */}
              <div className="rounded-lg border border-border bg-card overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-b border-border bg-muted/30">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-foreground">Schedule Milestones</span>
                    <GridToneMark
                      text={balanced ? "100% Balanced" : `${totalPct}% / 100%`}
                      tone={balanced ? "done" : "stopped"}
                    />
                  </div>
                  {!balanced && items.length >= 2 && remainingPct !== 0 && (
                    <button
                      type="button"
                      onClick={applyRemainderToLast}
                      className={cn(GRID_KEY, "h-7 px-2.5")}
                    >
                      Auto-balance last row ({remainingPct > 0 ? `+${remainingPct}` : remainingPct}%)
                    </button>
                  )}
                </div>

                {milestonesFailed && (
                  <p className="px-3.5 py-2 text-xs text-destructive bg-destructive/5 border-b border-border">
                    Milestone Master couldn&apos;t load — reload before editing rows.
                  </p>
                )}

                <div className="divide-y divide-border/60">
                  {items.map((it, idx) =>
                    idx === 0 ? (
                      <div key="booking" className="px-3.5 py-3 bg-primary/[0.04] flex flex-wrap items-end gap-3">
                        <span className="tabular-nums text-xs font-semibold text-muted-foreground w-5 pb-2">1.</span>
                        <div className="flex-1 min-w-[12rem]">
                          <div className="text-xs font-semibold text-foreground">Fixed Booking Amount</div>
                          <p className="text-[0.6875rem] text-muted-foreground mt-0.5">
                            Collected upfront as a fixed ₹ amount; milestones below split 100% of the remaining unit price.
                          </p>
                        </div>
                        <div className="w-40">
                          <GridFormField label="Booking Amount (₹)" required>
                            <input
                              type="number"
                              min={0}
                              step={1000}
                              placeholder="0"
                              value={bookingAmount}
                              onChange={(e) => setBookingAmount(e.target.value)}
                              className={cn(GRID_INPUT, "text-right tabular-nums font-semibold")}
                            />
                          </GridFormField>
                        </div>
                      </div>
                    ) : (
                      <div key={`${idx}-${it.MilestoneMasterId}`} className="px-3.5 py-2.5 flex flex-wrap items-end gap-2">
                        <span className="tabular-nums text-xs text-muted-foreground w-5 pb-2.5">{idx + 1}.</span>
                        <div className="flex-1 min-w-[12rem]">
                          <GridFormField label="Milestone" required>
                            <select
                              value={it.MilestoneMasterId}
                              onChange={(e) => {
                                const master = milestoneMaster.find((m) => String(m.Id) === e.target.value);
                                setItems((arr) =>
                                  arr.map((x, i) =>
                                    i === idx ? { ...x, MilestoneMasterId: e.target.value, MilestoneName: master ? master.Name : "" } : x,
                                  ),
                                );
                              }}
                              className={GRID_INPUT}
                            >
                              <option value="">Select milestone…</option>
                              {milestoneMaster
                                .filter((m) => Boolean(m.IsActive) || String(m.Id) === it.MilestoneMasterId)
                                .filter((m) => m.Name?.trim().toLowerCase() !== "booking")
                                .filter(
                                  (m) =>
                                    String(m.Id) === it.MilestoneMasterId ||
                                    !items.some((x, i) => i !== idx && String(x.MilestoneMasterId) === String(m.Id)),
                                )
                                .map((m) => (
                                  <option key={m.Id} value={String(m.Id)}>
                                    {m.Name}
                                  </option>
                                ))}
                            </select>
                          </GridFormField>
                        </div>
                        <div className="w-24">
                          <GridFormField label="Share %" required>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step={0.01}
                              placeholder="0"
                              value={it.Percent}
                              onChange={(e) =>
                                setItems((arr) => arr.map((x, i) => (i === idx ? { ...x, Percent: e.target.value } : x)))
                              }
                              className={cn(GRID_INPUT, "text-right tabular-nums font-semibold")}
                            />
                          </GridFormField>
                        </div>
                        <div className="flex items-center gap-1 pb-0.5">
                          <button
                            type="button"
                            disabled={idx <= 1}
                            onClick={() => moveMilestone(idx, -1)}
                            title="Move up"
                            className={cn(GRID_KEY, "h-9 w-8 p-0 disabled:opacity-35")}
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            disabled={idx >= items.length - 1}
                            onClick={() => moveMilestone(idx, 1)}
                            title="Move down"
                            className={cn(GRID_KEY, "h-9 w-8 p-0 disabled:opacity-35")}
                          >
                            <ArrowDown size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setItems((arr) => arr.filter((_, i) => i !== idx))}
                            title="Remove milestone"
                            className="h-9 w-8 inline-flex items-center justify-center rounded-md border border-transparent text-destructive hover:border-destructive/40 hover:bg-destructive/5"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    ),
                  )}
                </div>

                <div className="px-3.5 py-2.5 bg-muted/20 border-t border-border space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setItems((arr) => [...arr, { MilestoneMasterId: "", MilestoneName: "", Percent: "" }])}
                      disabled={!hasUnusedMilestones}
                      className={cn(GRID_KEY, "h-8 px-3")}
                    >
                      <Plus size={12} /> Add milestone
                    </button>
                    {canCreateMilestone && !inlineMilestoneOpen && (
                      <button
                        type="button"
                        onClick={() => setInlineMilestoneOpen(true)}
                        className={cn(GRID_KEY, "h-8 px-3 text-primary border-primary/30")}
                      >
                        <Sparkles size={12} /> Create new catalog milestone
                      </button>
                    )}
                    {!hasUnusedMilestones && !milestonesFailed && !inlineMilestoneOpen && (
                      <span className="text-xs text-muted-foreground">
                        All active catalog milestones added.
                      </span>
                    )}
                  </div>

                  {inlineMilestoneOpen && (
                    <div className="flex flex-wrap items-center gap-2 rounded-md border border-primary/30 bg-card p-2.5">
                      <input
                        value={newMilestoneName}
                        onChange={(e) => setNewMilestoneName(e.target.value)}
                        placeholder="New milestone name (e.g. Slab 1 Completion)…"
                        className={cn(GRID_INPUT, "flex-1 min-w-[200px] h-8")}
                      />
                      <button
                        type="button"
                        disabled={creatingMilestone || !newMilestoneName.trim()}
                        onClick={async () => {
                          const clean = newMilestoneName.trim();
                          if (!clean) return;
                          if (clean.toLowerCase() === "booking") {
                            toast.error('"Booking" is reserved for fixed Booking amounts.');
                            return;
                          }
                          setCreatingMilestone(true);
                          try {
                            const nextOrder = milestoneMaster.length + 1;
                            const res = await fetchWithAuth("/api/crm/milestone-master", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ Name: clean, SortOrder: nextOrder, IsActive: true }),
                            });
                            const data = await res.json().catch(() => ({}));
                            if (!res.ok) throw new Error(data.error || "Failed to create milestone");
                            await qc.invalidateQueries({ queryKey: ["crm-milestone-master"] });
                            if (data?.id) {
                              setItems((arr) => [
                                ...arr,
                                { MilestoneMasterId: String(data.id), MilestoneName: clean, Percent: "" },
                              ]);
                            }
                            toast.success(`Milestone "${clean}" created & added to plan`);
                            setNewMilestoneName("");
                            setInlineMilestoneOpen(false);
                          } catch (err) {
                            toast.error(translateError(err));
                          } finally {
                            setCreatingMilestone(false);
                          }
                        }}
                        className={cn(GRID_BTN_BRAND, "h-8 px-3")}
                      >
                        {creatingMilestone ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                        Create &amp; Add
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setInlineMilestoneOpen(false);
                          setNewMilestoneName("");
                        }}
                        className={cn(GRID_BTN, "h-8 px-2.5")}
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Tagged Projects */}
              <div className="rounded-lg border border-border bg-card overflow-hidden">
                <div className="px-3.5 py-2.5 border-b border-border bg-muted/30 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-foreground">Project Cascade Scope</div>
                    <p className="text-[0.75rem] text-muted-foreground">
                      Optional — untagged plans appear globally as fallbacks; tagged plans restrict availability to those Projects (blocks/units narrow further below).
                    </p>
                  </div>
                  <GridToneMark
                    text={selectedTagged.length ? `${selectedTagged.length} tagged` : "Global fallback"}
                    tone={selectedTagged.length ? "moving" : "draft"}
                  />
                </div>
                <div className="p-3.5 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2 items-end">
                    <GridFormField label="Company">
                      <select
                        value={tagCompanyId}
                        onChange={(e) => { setTagCompanyId(e.target.value); setTagProjectPick(""); }}
                        className={GRID_INPUT}
                      >
                        <option value="">Select company…</option>
                        {companies.map((c) => (
                          <option key={c.id} value={String(c.id)}>{c.name}</option>
                        ))}
                      </select>
                    </GridFormField>
                    <GridFormField label="Project">
                      <select
                        value={tagProjectPick}
                        onChange={(e) => setTagProjectPick(e.target.value)}
                        disabled={!tagCompanyId}
                        className={cn(GRID_INPUT, "disabled:opacity-50")}
                      >
                        <option value="">{tagCompanyId ? "Select project…" : "Select company first"}</option>
                        {projectsForTagCompany
                          .filter((p) => !projectIds.includes(String(p.id)))
                          .map((p) => (
                            <option key={p.id} value={String(p.id)}>{p.name}</option>
                          ))}
                      </select>
                    </GridFormField>
                    <button
                      type="button"
                      disabled={!tagProjectPick}
                      onClick={() => {
                        if (!tagProjectPick || projectIds.includes(tagProjectPick)) return;
                        setProjectIds((ids) => [...ids, tagProjectPick]);
                        setProjectTagsTouched(true);
                        setTagProjectPick("");
                      }}
                      className={cn(GRID_KEY, "h-9 px-3")}
                    >
                      <Plus size={12} /> Tag project
                    </button>
                  </div>

                  {selectedTagged.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedTagged.map((tp) => (
                        <span key={tp.id} className="inline-flex items-center gap-1.5 h-7 pl-2.5 pr-1.5 rounded-md border border-border bg-muted/40 text-xs">
                          <span>
                            {tp.name}
                            {tp.companyName && <span className="text-muted-foreground ml-1">· {tp.companyName}</span>}
                          </span>
                          {tp.known && (
                            <button
                              type="button"
                              onClick={() => {
                                setProjectIds((ids) => ids.filter((id) => id !== tp.id));
                                setProjectTagsTouched(true);
                              }}
                              title={`Remove ${tp.name}`}
                              className="p-0.5 text-muted-foreground hover:text-destructive"
                            >
                              <X size={11} />
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Active switch */}
              <GridFormField label="Operational Status">
                <div className="flex items-center justify-between h-9 px-3 rounded-md border border-border bg-card">
                  <span className="text-xs font-medium text-foreground">
                    {isActive ? "Active — selectable across blocks, units & new bookings" : "Inactive — hidden from new pickers, preserved on historical bookings"}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isActive}
                    onClick={() => setIsActive((v) => !v)}
                    className={cn(
                      "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors",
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
          )}
        </div>

        <DialogFooter className="px-5 py-3 border-t border-border bg-card flex justify-end gap-2">
          <button type="button" onClick={onClose} className={GRID_BTN}>Cancel</button>
          <button type="button" onClick={() => { void save(); }} disabled={saving || loading} className={GRID_BTN_BRAND}>
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
            {saving ? "Saving…" : editingId != null ? "Save changes" : isClone ? "Create cloned plan" : "Create plan"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
