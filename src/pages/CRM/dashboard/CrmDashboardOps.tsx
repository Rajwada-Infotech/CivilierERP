import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  Search,
  X,
} from "lucide-react";
import { getStatusLabel, statusBadgeTone } from "@/components/StatusBadge";
import { GRID_BTN, GRID_CARD, GRID_TD, GRID_TH, GridToneMark } from "@/components/crm/CrmDataTable";
import { fmtInt, money, n0, share } from "@/components/sheet/Sheet";
import { cn } from "@/lib/utils";
import { TONE_ROSE_TEXT, fmtPct } from "./CrmDashboardCharts";

export interface AttentionItem {
  key: string;
  label: string;
  note: string;
  path: string;
  hot: boolean;
  kind: "SentBack" | "Resubmitted" | "Alert";
  count: number;
}

export interface WeekDayRow {
  DayLabel: string;
  DayDate: string;
  Handovers: number;
  Registries: number;
  MilestonesDue: number;
}

export interface ProjectCollectionRow {
  ProjectName: string;
  TotalDue: number;
  TotalPaid: number;
  OverdueCount: number;
}

export interface RegisterSpec {
  name: string;
  rows: { Status: string; Count: number; TotalValue?: number; TotalRefund?: number }[];
  path: string;
  extraMeta?: string | null;
}

const TONE_DOT: Record<string, string> = {
  done: "bg-emerald-500",
  waiting: "bg-amber-500",
  moving: "bg-sky-500",
  stopped: "bg-rose-500",
  draft: "bg-slate-400",
};

const TONE_BAR: Record<string, string> = {
  done: "bg-emerald-500",
  waiting: "bg-amber-400",
  moving: "bg-sky-500",
  stopped: "bg-rose-500",
  draft: "bg-slate-400",
};

/* ── Focus Queue Tiles (matches CrmApplication & CrmWelcomeCall strip) ───── */
export const AttentionQueueCard: React.FC<{
  open: AttentionItem[];
  clear: AttentionItem[];
  totalItems: number;
  loading: boolean;
}> = ({ open, clear, totalItems, loading }) => {
  const [showClear, setShowClear] = useState(false);
  const allItems = useMemo(() => (showClear ? [...open, ...clear] : open), [open, clear, showClear]);

  return (
    <section className={cn(GRID_CARD, "rounded-xl overflow-hidden")} aria-label="Action queues">
      <div className="px-5 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">Waiting on someone</h2>
          {!loading && (
            <span className="text-xs text-muted-foreground tabular-nums">
              {fmtInt(totalItems)} pending across {open.length} queue{open.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
        {clear.length > 0 && (
          <button
            type="button"
            onClick={() => setShowClear((v) => !v)}
            className={cn(GRID_BTN, "h-7 px-2.5 text-[0.6875rem]")}
          >
            {showClear ? "Hide clear" : `Show ${clear.length} clear`}
          </button>
        )}
      </div>

      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2 p-3.5 bg-muted/25">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-[62px] rounded-lg border border-border bg-card animate-pulse" />
          ))}
        </div>
      ) : open.length === 0 && !showClear ? (
        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 bg-muted/15">
          <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
            <CheckCircle2 size={16} className="text-emerald-500 shrink-0" />
            <span>
              <strong className="text-foreground font-medium">All queues clear.</strong> No overdue milestones, disputed notices, or returned items.
            </span>
          </div>
          {clear.length > 0 && (
            <button type="button" onClick={() => setShowClear(true)} className={cn(GRID_BTN, "h-7 px-2.5")}>
              View {clear.length} monitors
            </button>
          )}
        </div>
      ) : (
        <div
          role="group"
          aria-label="Workflow queues"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2 p-3.5 bg-muted/25"
        >
          {allItems.map((item) => {
            const isClear = item.count === 0;
            const dotCls = isClear
              ? "bg-emerald-500"
              : item.hot
                ? "bg-rose-500"
                : item.kind === "Resubmitted"
                  ? "bg-sky-500"
                  : "bg-amber-500";
            return (
              <Link
                key={item.key}
                to={item.path}
                className={cn(
                  "rounded-lg border px-3 py-2.5 text-left transition-colors bg-card focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                  item.hot && !isClear
                    ? "border-rose-500/35 hover:border-rose-500/60"
                    : "border-border hover:border-foreground/25",
                  isClear && "opacity-60 hover:opacity-100",
                )}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-foreground min-w-0">
                    <span className={cn("h-2 w-2 rounded-full shrink-0", dotCls)} />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span
                    className={cn(
                      "text-lg font-semibold tabular-nums leading-none shrink-0",
                      item.hot && !isClear ? TONE_ROSE_TEXT : "text-foreground",
                    )}
                  >
                    {fmtInt(item.count)}
                  </span>
                </span>
                <span className="block mt-1 text-[0.6875rem] text-muted-foreground truncate">
                  {item.note}
                </span>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
};

/* ── Project Collection Ledger Table ─────────────────────────────────────── */
type SortKey = "ProjectName" | "TotalDue" | "TotalPaid" | "Recovery" | "OverdueCount";

export const ProjectCollectionCard: React.FC<{
  rows: ProjectCollectionRow[];
  projects: { Id: number; Name: string }[];
  selectedProjectId: string;
  onSelectProject: (projectId: string) => void;
  loading: boolean;
}> = ({ rows, projects, selectedProjectId, onSelectProject, loading }) => {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({
    key: "TotalDue",
    dir: "desc",
  });

  const projectIdByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.Name, String(p.Id));
    return map;
  }, [projects]);

  const toggleSort = (key: SortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { key, dir: key === "ProjectName" ? "asc" : "desc" },
    );
  };

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q ? rows.filter((r) => r.ProjectName.toLowerCase().includes(q)) : rows;
    return [...filtered].sort((a, b) => {
      const m = sort.dir === "asc" ? 1 : -1;
      if (sort.key === "ProjectName") return m * a.ProjectName.localeCompare(b.ProjectName);
      if (sort.key === "Recovery") return m * (share(a.TotalPaid, a.TotalDue) - share(b.TotalPaid, b.TotalDue));
      return m * (n0(a[sort.key]) - n0(b[sort.key]));
    });
  }, [rows, search, sort]);

  const SortHeader: React.FC<{ k: SortKey; label: string; align?: "left" | "right" }> = ({
    k,
    label,
    align = "right",
  }) => {
    const active = sort.key === k;
    const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th className={cn(GRID_TH, align === "right" ? "text-right" : "text-left")}>
        <button
          type="button"
          onClick={() => toggleSort(k)}
          className="inline-flex items-center gap-1 hover:text-foreground focus:outline-none"
        >
          {label}
          <Icon size={11} className={active ? "text-primary" : "opacity-45"} />
        </button>
      </th>
    );
  };

  return (
    <section className={cn(GRID_CARD, "rounded-xl overflow-hidden flex flex-col")} aria-label="Project collections">
      <div className="px-5 py-3.5 border-b border-border flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">Project collections</h2>
          <span className="text-xs text-muted-foreground tabular-nums">
            {rows.length} project{rows.length === 1 ? "" : "s"}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {selectedProjectId && (
            <button
              type="button"
              onClick={() => onSelectProject("")}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full border border-primary/40 bg-primary/10 text-[0.6875rem] font-medium text-primary hover:bg-primary/15"
            >
              Clear scope <X size={11} />
            </button>
          )}
          {rows.length > 4 && (
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter project…"
                className="h-8 w-44 rounded-md border border-border bg-card pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
              />
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-x-auto max-h-[380px] overflow-y-auto thin-scroll">
        {loading ? (
          <div className="p-4 space-y-2.5">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-9 rounded bg-muted/50 animate-pulse" />
            ))}
          </div>
        ) : visibleRows.length === 0 ? (
          <div className="px-5 py-12 text-center text-xs text-muted-foreground">
            {search.trim() ? `No projects match “${search.trim()}”.` : "No project collection data yet."}
          </div>
        ) : (
          <table className="w-full text-xs border-collapse">
            <thead className="sticky top-0 z-10">
              <tr>
                <SortHeader k="ProjectName" label="Project" align="left" />
                <SortHeader k="TotalDue" label="Demanded" />
                <SortHeader k="TotalPaid" label="Collected" />
                <SortHeader k="Recovery" label="Recovery" align="left" />
                <SortHeader k="OverdueCount" label="Overdue" />
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => {
                const pid = projectIdByName.get(row.ProjectName) ?? "";
                const isSelected = Boolean(pid && pid === selectedProjectId);
                const recPct = share(row.TotalPaid, row.TotalDue);
                const overdue = n0(row.OverdueCount);
                return (
                  <tr
                    key={row.ProjectName}
                    onClick={() => pid && onSelectProject(isSelected ? "" : pid)}
                    className={cn(
                      "transition-colors",
                      pid && "cursor-pointer hover:bg-primary/[0.04]",
                      isSelected && "bg-primary/[0.08]",
                    )}
                  >
                    <td className={cn(GRID_TD, "font-medium text-foreground max-w-[220px]")}>
                      <div className="flex items-center gap-2 truncate">
                        <span className={cn("h-1.5 w-1.5 rounded-full shrink-0", isSelected ? "bg-primary" : "bg-muted-foreground/35")} />
                        <span className="truncate">{row.ProjectName}</span>
                      </div>
                    </td>
                    <td className={cn(GRID_TD, "text-right tabular-nums text-muted-foreground whitespace-nowrap")}>
                      {money(n0(row.TotalDue))}
                    </td>
                    <td className={cn(GRID_TD, "text-right tabular-nums font-medium text-foreground whitespace-nowrap")}>
                      {money(n0(row.TotalPaid))}
                    </td>
                    <td className={cn(GRID_TD, "min-w-[130px]")}>
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-1.5 rounded-full bg-muted overflow-hidden">
                          <div
                            className={cn(
                              "h-full rounded-full transition-[width] duration-500",
                              overdue > 0 && recPct < 50 ? "bg-amber-400" : "bg-emerald-500",
                            )}
                            style={{ width: `${recPct.toFixed(2)}%` }}
                          />
                        </div>
                        <span className="w-11 text-right tabular-nums text-[0.6875rem] text-muted-foreground">
                          {fmtPct(recPct)}
                        </span>
                      </div>
                    </td>
                    <td className={cn(GRID_TD, "text-right tabular-nums whitespace-nowrap")}>
                      {overdue > 0 ? (
                        <GridToneMark text={fmtInt(overdue)} tone="stopped" />
                      ) : (
                        <span className="text-muted-foreground/50">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
};

/* ── 7-Day Operational Lookahead ─────────────────────────────────────────── */
export const LookaheadCard: React.FC<{
  week: WeekDayRow[];
  summaryText: string;
  loading: boolean;
}> = ({ week, summaryText, loading }) => (
  <section className={cn(GRID_CARD, "rounded-xl overflow-hidden flex flex-col")} aria-label="Next 7 days">
    <div className="px-5 py-3.5 border-b border-border flex items-baseline justify-between gap-2">
      <h2 className="text-sm font-semibold tracking-tight text-foreground">Next 7 days</h2>
      <span className="text-[0.6875rem] text-muted-foreground tabular-nums">{summaryText}</span>
    </div>

    <div className="flex-1 divide-y divide-border/70">
      {loading ? (
        <div className="p-4 space-y-2.5">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="h-8 rounded bg-muted/50 animate-pulse" />
          ))}
        </div>
      ) : week.length === 0 ? (
        <div className="px-5 py-12 text-center text-xs text-muted-foreground">
          No scheduled handovers, registries, or milestone due dates in the coming 7 days.
        </div>
      ) : (
        week.map((day, i) => {
          const handovers = n0(day.Handovers);
          const registries = n0(day.Registries);
          const dues = n0(day.MilestonesDue);
          const quiet = handovers === 0 && registries === 0 && dues === 0;
          const isToday = i === 0;
          return (
            <div
              key={day.DayDate || i}
              className={cn(
                "px-5 py-2.5 flex items-center justify-between gap-3 transition-colors",
                isToday && "bg-primary/[0.04] border-l-[3px] border-l-primary",
              )}
            >
              <div className="flex items-baseline gap-2.5 min-w-0">
                <span className={cn("text-xs font-semibold tabular-nums w-16 shrink-0", isToday ? "text-primary" : "text-foreground")}>
                  {isToday ? "Today" : day.DayLabel}
                </span>
                <span className="text-[0.6875rem] text-muted-foreground tabular-nums truncate">
                  {day.DayDate}
                </span>
              </div>

              {quiet ? (
                <span className="text-xs text-muted-foreground/45">—</span>
              ) : (
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  {handovers > 0 && (
                    <Link to="/crm/possession" className="hover:opacity-80">
                      <GridToneMark text={`${handovers} handover${handovers === 1 ? "" : "s"}`} tone="done" />
                    </Link>
                  )}
                  {registries > 0 && (
                    <Link to="/crm/sales-deed" className="hover:opacity-80">
                      <GridToneMark text={`${registries} registr${registries === 1 ? "y" : "ies"}`} tone="moving" />
                    </Link>
                  )}
                  {dues > 0 && (
                    <Link to="/crm/payments" className="hover:opacity-80">
                      <GridToneMark text={`${dues} due`} tone="waiting" />
                    </Link>
                  )}
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  </section>
);

/* ── Unified Operational Registers Strip (Single Divided GRID_CARD) ──────── */
export const RegistersGrid: React.FC<{
  registers: RegisterSpec[];
  loading: boolean;
}> = ({ registers, loading }) => (
  <section className={cn(GRID_CARD, "rounded-xl overflow-hidden")} aria-label="Operational registers">
    <div className="px-5 py-3.5 border-b border-border flex items-baseline justify-between gap-2">
      <h2 className="text-sm font-semibold tracking-tight text-foreground">Operational registers</h2>
      <span className="text-[0.6875rem] text-muted-foreground">Live status breakdown by module</span>
    </div>

    <div className="grid grid-cols-1 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-border">
      {registers.map((reg) => {
        const total = reg.rows.reduce((s, r) => s + n0(r.Count), 0);
        const sortedRows = [...reg.rows].sort((a, b) => n0(b.Count) - n0(a.Count));
        return (
          <div key={reg.name} className="p-4 sm:p-5 flex flex-col justify-between gap-3.5 hover:bg-muted/15 transition-colors">
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-xs font-semibold text-foreground">{reg.name}</h3>
                  {reg.extraMeta && (
                    <p className="text-[0.6875rem] text-muted-foreground tabular-nums mt-0.5 truncate">
                      {reg.extraMeta}
                    </p>
                  )}
                </div>
                <span className="text-xl font-semibold tabular-nums leading-none text-foreground shrink-0">
                  {loading ? "–" : fmtInt(total)}
                </span>
              </div>

              {!loading && total > 0 && (
                <div className="flex h-1.5 w-full rounded-full overflow-hidden bg-muted gap-0.5">
                  {sortedRows.map((row) => {
                    const count = n0(row.Count);
                    if (count <= 0) return null;
                    const tone = statusBadgeTone(row.Status);
                    return (
                      <div
                        key={row.Status}
                        className={cn("h-full min-w-[3px] transition-all duration-500", TONE_BAR[tone] ?? "bg-slate-400")}
                        style={{ flex: count }}
                        title={`${getStatusLabel(row.Status)}: ${fmtInt(count)}`}
                      />
                    );
                  })}
                </div>
              )}

              {loading ? (
                <div className="space-y-1.5 pt-1">
                  <div className="h-3 w-full rounded bg-muted animate-pulse" />
                  <div className="h-3 w-3/4 rounded bg-muted animate-pulse" />
                </div>
              ) : sortedRows.length === 0 ? (
                <p className="text-xs text-muted-foreground py-1">No records yet.</p>
              ) : (
                <div className="space-y-1.5 pt-0.5">
                  {sortedRows.slice(0, 4).map((row) => {
                    const tone = statusBadgeTone(row.Status);
                    const val = n0(row.TotalValue) || n0(row.TotalRefund);
                    return (
                      <div
                        key={row.Status}
                        className="flex items-center justify-between gap-2 text-xs"
                        title={val > 0 ? `${getStatusLabel(row.Status)}: ${fmtInt(row.Count)} (${money(val)})` : undefined}
                      >
                        <span className="flex items-center gap-1.5 min-w-0 text-muted-foreground">
                          <span className={cn("h-1.5 w-1.5 rounded-full shrink-0", TONE_DOT[tone] ?? "bg-slate-400")} />
                          <span className="truncate">{getStatusLabel(row.Status)}</span>
                        </span>
                        <span className="tabular-nums font-medium text-foreground shrink-0">
                          {fmtInt(row.Count)}
                        </span>
                      </div>
                    );
                  })}
                  {sortedRows.length > 4 && (
                    <p className="text-[0.6875rem] text-muted-foreground">
                      +{sortedRows.length - 4} more status{sortedRows.length - 4 === 1 ? "" : "es"}
                    </p>
                  )}
                </div>
              )}
            </div>

            <Link
              to={reg.path}
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline pt-2 border-t border-border/60"
            >
              Open queue <ArrowRight size={12} />
            </Link>
          </div>
        );
      })}
    </div>
  </section>
);
