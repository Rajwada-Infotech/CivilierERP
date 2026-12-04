import React, { useMemo, useState } from "react";
import {
  Building2,
  Calculator,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  CreditCard,
  ExternalLink,
  Globe2,
  Layers,
  Lock,
  Pencil,
  Printer,
} from "lucide-react";
import { GRID_BTN, GRID_INPUT, GRID_KEY, GridToneMark } from "@/components/crm/CrmDataTable";
import { cn, naturalCompare } from "@/lib/utils";
import { inr, MilestoneBar, printPlanCard, simulateSchedule, type PlanRow, type Project } from "./config";

interface PlanHierarchyMapProps {
  plans: PlanRow[];
  projects: Project[];
  canCreate: boolean;
  canEdit: boolean;
  onInspect: (planId: number, tab?: "schedule" | "cascade") => void;
  onEdit: (planId: number) => void;
  onClone: (planId: number) => void;
}

function planAccentStripe(p: PlanRow): string {
  if (!p.isActive) return "border-l-slate-400";
  if (!p.isBalanced) return "border-l-amber-500";
  if (p.activeBookingCount > 0) return "border-l-sky-500";
  return "border-l-emerald-500";
}

const PRICE_PRESETS = [
  { label: "₹50L", value: "5000000" },
  { label: "₹75L", value: "7500000" },
  { label: "₹1Cr", value: "10000000" },
  { label: "₹1.5Cr", value: "15000000" },
];

export const PlanHierarchyMap: React.FC<PlanHierarchyMapProps> = ({
  plans,
  projects,
  canCreate,
  canEdit,
  onInspect,
  onEdit,
  onClone,
}) => {
  const [simulateOn, setSimulateOn] = useState(false);
  const [samplePrice, setSamplePrice] = useState("7500000");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const toggleSection = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const numericPrice = useMemo(() => {
    const n = parseFloat(samplePrice);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }, [samplePrice]);

  const { globalPlans, projectHierarchy } = useMemo(() => {
    const projectMap = new Map<string, Project>();
    for (const pr of projects) projectMap.set(String(pr.id), pr);

    const globals = plans.filter((p) => !p.isTagged);

    type BlockNode = { blockId: number; blockName: string; plans: PlanRow[] };
    type ProjectNode = {
      projectId: string;
      projectName: string;
      projectPlans: PlanRow[];
      blocks: Map<number, BlockNode>;
    };

    const byProject = new Map<string, ProjectNode>();
    const ensureProject = (pid: string, pname?: string) => {
      let node = byProject.get(pid);
      if (!node) {
        node = {
          projectId: pid,
          projectName: pname || projectMap.get(pid)?.name || `Project #${pid}`,
          projectPlans: [],
          blocks: new Map(),
        };
        byProject.set(pid, node);
      }
      return node;
    };

    for (const p of plans) {
      for (const tp of p.taggedProjects) {
        const node = ensureProject(String(tp.ProjectId), tp.ProjectName);
        if (!node.projectPlans.some((x) => x.id === p.id)) {
          node.projectPlans.push(p);
        }
      }
      for (const tb of p.taggedBlocks) {
        const node = ensureProject(String(tb.ProjectId), tb.ProjectName);
        let blk = node.blocks.get(tb.BlockId);
        if (!blk) {
          blk = { blockId: tb.BlockId, blockName: tb.BlockName || `Block #${tb.BlockId}`, plans: [] };
          node.blocks.set(tb.BlockId, blk);
        }
        if (!blk.plans.some((x) => x.id === p.id)) {
          blk.plans.push(p);
        }
      }
    }

    const sortedProjects = [...byProject.values()]
      .sort((a, b) => naturalCompare(a.projectName, b.projectName))
      .map((node) => ({
        ...node,
        sortedBlocks: [...node.blocks.values()].sort((a, b) => naturalCompare(a.blockName, b.blockName)),
      }));

    return { globalPlans: globals, projectHierarchy: sortedProjects };
  }, [plans, projects]);

  const allSectionKeys = useMemo(() => {
    const keys: string[] = [];
    if (globalPlans.length > 0) keys.push("global");
    for (const pg of projectHierarchy) {
      keys.push(`proj-${pg.projectId}`);
      for (const blk of pg.sortedBlocks) {
        keys.push(`blk-${pg.projectId}-${blk.blockId}`);
      }
    }
    return keys;
  }, [globalPlans.length, projectHierarchy]);

  const anyExpanded = allSectionKeys.some((k) => Boolean(expanded[k]));

  const toggleAll = () => {
    if (anyExpanded) {
      setExpanded({});
    } else {
      const next: Record<string, boolean> = {};
      for (const k of allSectionKeys) next[k] = true;
      setExpanded(next);
    }
  };

  const renderPlanCard = (p: PlanRow, keyPrefix: string) => {
    const sim = simulateOn ? simulateSchedule(numericPrice, p.bookingAmount, p.milestones) : [];
    return (
      <article
        key={`${keyPrefix}-${p.id}`}
        onClick={() => onInspect(p.id, "schedule")}
        className={cn(
          "rounded-xl border border-border border-l-[3px] bg-card p-3.5 shadow-sm space-y-2.5 cursor-pointer transition-all hover:shadow-md hover:border-primary/40",
          planAccentStripe(p),
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h4 className="font-semibold text-sm text-foreground truncate">{p.planName}</h4>
              {p.activeBookingCount > 0 && (
                <span
                  title={`Used in ${p.activeBookingCount} active booking(s)`}
                  className="inline-flex items-center gap-1 rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-400 shrink-0"
                >
                  <Lock size={9} /> {p.activeBookingCount} bkd
                </span>
              )}
            </div>
            {p.description && <p className="text-xs text-muted-foreground line-clamp-1 mt-0.5">{p.description}</p>}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <GridToneMark text={p.isActive ? "Active" : "Inactive"} tone={p.isActive ? "done" : "draft"} />
            <GridToneMark text={p.isBalanced ? "100%" : `${p.totalPercent}%`} tone={p.isBalanced ? "done" : "waiting"} />
          </div>
        </div>

        {/* Stage 0 Fixed Booking + Stage 1..N % Schedule */}
        <div className="rounded-lg border border-border/70 bg-muted/20 p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <span className="rounded bg-foreground text-background px-1.5 py-0.5 text-[10px] font-bold">Stage 0</span>
              Booking: {inr(p.bookingAmount)}
            </span>
            <span className="text-muted-foreground">
              {Math.max(0, p.milestones.length - 1)} stage(s) · {p.totalPercent}%
              {simulateOn && numericPrice > 0 ? ` · Bal ${inr(Math.max(0, numericPrice - p.bookingAmount))}` : ""}
            </span>
          </div>

          <MilestoneBar milestones={p.milestones} />

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 pt-0.5">
            {p.milestones.slice(1).map((m, idx) => {
              const simRow = sim[idx + 1];
              return (
                <div
                  key={`${p.id}-m-${idx}`}
                  className="rounded border border-border/80 bg-card px-2 py-1 text-[11px] flex items-center justify-between gap-1.5"
                >
                  <span className="truncate text-foreground">
                    <span className="text-muted-foreground mr-1">{idx + 1}.</span>
                    {m.name}
                  </span>
                  <span className="font-semibold tabular-nums text-primary shrink-0">
                    {simulateOn && simRow ? inr(simRow.amount) : `${m.pct}%`}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Cascade Tags + Actions */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => onInspect(p.id, "cascade")}
            className="inline-flex flex-wrap items-center gap-1.5 text-muted-foreground hover:text-primary"
            title="Inspect full Project, Block & Unit cascade"
          >
            <Layers size={12} />
            {p.taggedBlocks.length > 0 ? (
              <span className="text-foreground font-medium">
                {p.taggedBlocks.slice(0, 2).map((b) => b.BlockName).join(", ")}
                {p.taggedBlocks.length > 2 ? ` +${p.taggedBlocks.length - 2}` : ""}
              </span>
            ) : (
              <span>{p.blockCount} blk</span>
            )}
            <span>· {p.unitCount} unit</span>
          </button>

          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => onInspect(p.id, "schedule")} className={cn(GRID_KEY, "h-7 px-2")}>
              <ExternalLink size={11} /> Inspect
            </button>
            <button type="button" onClick={() => printPlanCard(p)} className={cn(GRID_KEY, "h-7 px-2")} title="Print">
              <Printer size={11} />
            </button>
            {canCreate && (
              <button type="button" onClick={() => onClone(p.id)} className={cn(GRID_KEY, "h-7 px-2")}>
                <Copy size={11} /> Clone
              </button>
            )}
            {canEdit && (
              <button type="button" onClick={() => onEdit(p.id)} className={cn(GRID_BTN, "h-7 px-2.5")}>
                <Pencil size={11} /> Edit
              </button>
            )}
          </div>
        </div>
      </article>
    );
  };

  if (plans.length === 0) {
    return (
      <div className="rounded-xl border border-dashed p-10 text-center space-y-2">
        <CreditCard className="h-8 w-8 mx-auto text-muted-foreground/60" />
        <p className="text-sm font-medium text-foreground">No payment plans match your current filters</p>
        <p className="text-xs text-muted-foreground">Clear filters or create a new Payment Plan.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Live Schedule Simulator & Legend Bar */}
      <div className="rounded-lg border border-border bg-muted/20 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Active &amp; 100%
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-sky-500" /> Live Bookings
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" /> Unbalanced
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-slate-400" /> Inactive
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleAll}
            className={cn(GRID_KEY, "h-7 px-2.5 text-xs")}
          >
            {anyExpanded ? <ChevronsDownUp size={12} /> : <ChevronsUpDown size={12} />}
            {anyExpanded ? "Collapse All" : "Expand All"}
          </button>
          <button
            type="button"
            onClick={() => setSimulateOn((v) => !v)}
            className={cn(
              GRID_KEY,
              "h-7 px-2.5 text-xs",
              simulateOn && "border-primary bg-primary/10 text-primary",
            )}
          >
            <Calculator size={12} /> {simulateOn ? "Showing ₹ Split" : "Simulate Unit Price"}
          </button>
          {simulateOn && (
            <>
              <input
                type="number"
                min={0}
                step={100000}
                value={samplePrice}
                onChange={(e) => setSamplePrice(e.target.value)}
                aria-label="Sample unit price"
                className={cn(GRID_INPUT, "h-7 w-28 text-xs text-right tabular-nums")}
              />
              {PRICE_PRESETS.map((pr) => (
                <button
                  key={pr.value}
                  type="button"
                  onClick={() => setSamplePrice(pr.value)}
                  className={cn(
                    GRID_KEY,
                    "h-7 px-2 text-[11px]",
                    samplePrice === pr.value && "border-primary text-primary",
                  )}
                >
                  {pr.label}
                </button>
              ))}
            </>
          )}
        </div>
      </div>

      {/* Tier 1: Global Fallback Plans */}
      {globalPlans.length > 0 && (
        <section className="rounded-xl border border-border bg-card/50 overflow-hidden shadow-sm">
          <button
            type="button"
            onClick={() => toggleSection("global")}
            className="w-full px-4 py-3 bg-muted/30 border-b border-border flex flex-wrap items-center justify-between gap-2 text-left hover:bg-muted/50 transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <span className="text-muted-foreground">
                {expanded.global ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              </span>
              <span className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <Globe2 size={14} />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Global Fallback Plans</h3>
                <p className="text-xs text-muted-foreground">
                  Available across all Projects when no Project, Block, or Unit override is specified.
                </p>
              </div>
            </div>
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {globalPlans.length} plan{globalPlans.length === 1 ? "" : "s"}
            </span>
          </button>
          {expanded.global && (
            <div className="p-4 grid grid-cols-1 xl:grid-cols-2 gap-3.5">
              {globalPlans.map((p) => renderPlanCard(p, "global"))}
            </div>
          )}
        </section>
      )}

      {/* Tier 2 & 3: Project -> Block Cascade Tree */}
      {projectHierarchy.map((pg) => {
        const projKey = `proj-${pg.projectId}`;
        const isProjOpen = Boolean(expanded[projKey]);
        return (
          <section key={pg.projectId} className="rounded-xl border border-border bg-card/50 overflow-hidden shadow-sm">
            <button
              type="button"
              onClick={() => toggleSection(projKey)}
              className="w-full px-4 py-3 bg-muted/30 border-b border-border flex flex-wrap items-center justify-between gap-2 text-left hover:bg-muted/50 transition-colors"
            >
              <div className="flex items-center gap-2.5">
                <span className="text-muted-foreground">
                  {isProjOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                </span>
                <span className="h-7 w-7 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                  <Building2 size={14} />
                </span>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">{pg.projectName}</h3>
                  <p className="text-xs text-muted-foreground">
                    {pg.projectPlans.length} project-tagged plan(s) · {pg.sortedBlocks.length} block override group(s)
                  </p>
                </div>
              </div>
            </button>

            {isProjOpen && (
              <div className="p-4 space-y-4">
                {pg.projectPlans.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Project-Level Plans ({pg.projectPlans.length})
                    </div>
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
                      {pg.projectPlans.map((p) => renderPlanCard(p, projKey))}
                    </div>
                  </div>
                )}

                {pg.sortedBlocks.map((blk) => {
                  const blkKey = `blk-${pg.projectId}-${blk.blockId}`;
                  const isBlkOpen = Boolean(expanded[blkKey]);
                  return (
                    <div
                      key={blkKey}
                      className="rounded-lg border border-border/80 bg-background/60 overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => toggleSection(blkKey)}
                        className="w-full px-3 py-2.5 flex items-center justify-between text-xs text-left hover:bg-muted/40 transition-colors"
                      >
                        <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                          <span className="text-muted-foreground">
                            {isBlkOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          </span>
                          <Layers size={13} className="text-primary" />
                          Block: {blk.blockName}
                        </span>
                        <span className="text-muted-foreground tabular-nums">{blk.plans.length} tagged plan(s)</span>
                      </button>
                      {isBlkOpen && (
                        <div className="p-3 pt-1 grid grid-cols-1 xl:grid-cols-2 gap-3 border-t border-border/60">
                          {blk.plans.map((p) => renderPlanCard(p, `blk-${blk.blockId}`))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
};
