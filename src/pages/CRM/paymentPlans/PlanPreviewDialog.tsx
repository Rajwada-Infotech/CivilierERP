import React, { useMemo, useState } from "react";
import { Copy, Lock, Pencil, Printer, Trash2, CreditCard } from "lucide-react";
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
  GRID_KEY,
  GRID_KEY_DANGER,
  GridTabs,
  GridToneMark,
} from "@/components/crm/CrmDataTable";
import { cn } from "@/lib/utils";
import {
  MilestoneBar,
  deleteBlockerReason,
  inr,
  printPlanCard,
  segmentToneClass,
  type Company,
  type PlanRow,
  type Project,
} from "./config";
import { PlanCascadeTab } from "./PlanCascadeTab";

interface PlanPreviewDialogProps {
  plan: PlanRow | null;
  initialTab?: "schedule" | "cascade";
  onClose: () => void;
  companies: Company[];
  projects: Project[];
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  deleting: boolean;
  onEdit: (id: number) => void;
  onClone: (id: number) => void;
  onDelete: (plan: PlanRow) => void;
}

export const PlanPreviewDialog: React.FC<PlanPreviewDialogProps> = ({
  plan,
  initialTab = "schedule",
  onClose,
  companies,
  projects,
  canCreate,
  canEdit,
  canDelete,
  deleting,
  onEdit,
  onClone,
  onDelete,
}) => {
  const [tab, setTab] = useState<"schedule" | "cascade">(initialTab);

  React.useEffect(() => {
    if (plan) setTab(initialTab);
  }, [plan, initialTab]);

  const tagged = useMemo(() => {
    if (!plan) return [];
    return plan.taggedProjects.map((row) => {
      const p = projects.find((x) => x.id === row.ProjectId);
      const company = p ? companies.find((c) => c.id === p.company_id) : undefined;
      return { id: row.ProjectId, name: p?.name ?? row.ProjectName, companyName: company?.name ?? "" };
    });
  }, [plan, projects, companies]);

  const blocker = plan ? deleteBlockerReason(plan) : null;

  return (
    <Dialog open={Boolean(plan)} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col p-0 gap-0 overflow-hidden">
        {plan && (
          <>
            <DialogHeader className="px-5 pt-4 pb-3 border-b border-border bg-card space-y-1.5">
              <div className="flex flex-wrap items-start justify-between gap-3 pr-7">
                <div className="flex items-start gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-md bg-primary text-primary-foreground flex items-center justify-center shrink-0 mt-0.5">
                    <CreditCard size={18} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground">
                      CRM · Payment Plan Schedule
                    </div>
                    <div className="flex items-center gap-2 flex-wrap mt-0.5">
                      <DialogTitle className="text-base font-bold leading-snug">{plan.planName}</DialogTitle>
                      <GridToneMark text={plan.isActive ? "Active" : "Inactive"} tone={plan.isActive ? "done" : "draft"} />
                      <GridToneMark
                        text={plan.isTagged ? `${plan.taggedProjects.length} project(s)` : "Global fallback"}
                        tone={plan.isTagged ? "moving" : "waiting"}
                      />
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button type="button" onClick={() => printPlanCard(plan)} className={cn(GRID_KEY, "h-8 px-2.5")} title="Print schedule">
                    <Printer size={13} /> <span className="hidden sm:inline">Print</span>
                  </button>
                  {canCreate && (
                    <button type="button" onClick={() => onClone(plan.id)} className={cn(GRID_KEY, "h-8 px-2.5")} title="Duplicate as a new plan">
                      <Copy size={13} /> <span className="hidden sm:inline">Clone</span>
                    </button>
                  )}
                </div>
              </div>
              <DialogDescription className="sr-only">
                Review milestone breakdown, pricing simulator, and project/block/unit cascade tags.
              </DialogDescription>
            </DialogHeader>

            <GridTabs
              label="Payment plan sections"
              active={tab}
              onChange={(next) => setTab(next as "schedule" | "cascade")}
              tabs={[
                { key: "schedule", label: "Schedule & Project Scope", count: plan.itemCount },
                {
                  key: "cascade",
                  label: "360° Cascade, Simulator & Bookings",
                  count: plan.activeBookingCount > 0 ? plan.activeBookingCount : undefined,
                },
              ]}
            />

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 thin-scroll">
              {tab === "schedule" ? (
                <>
                  {plan.description && (
                    <p className="text-xs text-muted-foreground rounded-lg border border-border bg-muted/20 px-3.5 py-2.5">
                      {plan.description}
                    </p>
                  )}

                  {/* Summary metrics */}
                  <div className="grid grid-cols-3 gap-3">
                    <div className="rounded-lg border border-border bg-card p-3">
                      <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">Fixed Booking</div>
                      <div className="mt-1 text-lg font-bold tabular-nums text-foreground">{inr(plan.bookingAmount)}</div>
                    </div>
                    <div className="rounded-lg border border-border bg-card p-3">
                      <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">Milestones</div>
                      <div className="mt-1 text-lg font-bold tabular-nums text-foreground">{plan.milestones.length}</div>
                    </div>
                    <div className="rounded-lg border border-border bg-card p-3">
                      <div className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">After Booking</div>
                      <div className={cn("mt-1 text-lg font-bold tabular-nums", plan.isBalanced ? "text-emerald-600 dark:text-emerald-400" : "text-destructive")}>
                        {plan.totalPercent}%
                      </div>
                    </div>
                  </div>

                  <MilestoneBar milestones={plan.milestones} heightClass="h-2.5" />

                  <div className="grid sm:grid-cols-[1.45fr_1fr] gap-4">
                    <div className="rounded-lg border border-border bg-card overflow-hidden">
                      <div className="px-3.5 py-2 border-b border-border bg-muted/30 text-xs font-semibold text-foreground">
                        Payment Stages
                      </div>
                      <div className="max-h-72 overflow-y-auto thin-scroll divide-y divide-border/60">
                        {plan.milestones.map((m, i) => (
                          <div key={`${m.name}-${i}`} className="flex items-center gap-2.5 px-3.5 py-2.5 text-xs">
                            <span className={cn("h-2.5 w-2.5 rounded-full shrink-0", i === 0 ? "bg-foreground/30" : segmentToneClass(i))} />
                            <span className="tabular-nums text-muted-foreground w-4">{i + 1}.</span>
                            <span className="flex-1 min-w-0 font-medium text-foreground break-words">{m.name}</span>
                            <span className="tabular-nums font-semibold text-foreground shrink-0">
                              {i === 0 ? inr(plan.bookingAmount) : `${m.pct}%`}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-lg border border-border bg-card p-3.5 self-start space-y-3">
                      <div className="text-xs font-semibold text-foreground">Tagged Projects</div>
                      {tagged.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {tagged.map((p) => (
                            <span key={p.id} className="inline-flex items-center h-6 px-2 rounded border border-border bg-muted/40 text-xs text-foreground">
                              {p.name}
                              {p.companyName && <span className="text-muted-foreground ml-1">· {p.companyName}</span>}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Not tagged to specific projects — offered across all projects as a fallback plan.
                        </p>
                      )}
                      <div className="pt-2 border-t border-border/60 text-xs text-muted-foreground space-y-1">
                        <div>Block overrides: <strong className="text-foreground tabular-nums">{plan.blockCount}</strong></div>
                        <div>Unit overrides: <strong className="text-foreground tabular-nums">{plan.unitCount}</strong></div>
                        <div>Active bookings: <strong className="text-foreground tabular-nums">{plan.activeBookingCount}</strong></div>
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                <PlanCascadeTab plan={plan} onCloseDialog={onClose} />
              )}
            </div>

            <DialogFooter className="px-5 py-3 border-t border-border bg-card flex flex-wrap items-center justify-between gap-2 sm:justify-between">
              <div>
                {canDelete && (
                  <button
                    type="button"
                    disabled={deleting || Boolean(blocker)}
                    title={blocker ? `Delete locked: ${blocker}` : "Delete payment plan permanently"}
                    onClick={() => onDelete(plan)}
                    className={cn(GRID_KEY_DANGER, "h-9 px-3")}
                  >
                    {blocker ? <Lock size={13} /> : <Trash2 size={13} />}
                    {deleting ? "Deleting…" : blocker ? `Locked (${blocker})` : "Delete plan"}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2 ml-auto">
                <button type="button" onClick={onClose} className={GRID_BTN}>Close</button>
                {canEdit && (
                  <button type="button" onClick={() => onEdit(plan.id)} className={GRID_BTN_BRAND}>
                    <Pencil size={13} /> Edit plan
                  </button>
                )}
              </div>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};
