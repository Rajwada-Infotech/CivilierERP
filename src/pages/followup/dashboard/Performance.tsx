import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Detail, Skel, share } from "@/components/sheet/Sheet";
import { SheetStats } from "@/components/sheet/sheetParts";
import { DataTable, type ColumnDef } from "@/components/ui/DataTable";
import { DateInput } from "@/components/ui/date-input";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { PRIORITIES, PERFORMANCE_QUERY } from "./board";

// The former Task Management dashboard, as sections of the Follow-Up dashboard: every figure is worked out live from
// the task performance report (the same Task Master data), under its own filters.

const REPORT_API = "/api/task-performance-report";

const STATUSES = ["Active", "Hold", "Closed", "Cancel"] as const;
const STATUS_LABELS: Record<string, string> = { Active: "Ongoing", Hold: "Pending", Closed: "Completed", Cancel: "Cancelled" };
// Completed is solid, ongoing half-way, pending hatched (waiting), cancelled red — the sheet's status marks.
const STATUS_FILL: Record<string, React.CSSProperties> = {
  Closed: { background: "var(--blue)" },
  Active: { background: "var(--blue-mid)" },
  Hold: {},
  Cancel: { background: "var(--red)" },
};
const PRIORITY_FILL: Record<string, React.CSSProperties> = {
  "Very Important": { background: "var(--red)" },
  Important: { background: "var(--ink)" },
  Normal: { background: "var(--blue)" },
};

interface ReportRow {
  Id: number;
  AssignedTo: number | null;
  FollowerName: string | null;
  Status: string;
  Priority: string;
  DelayDays: number | null;
  Progress: number;
  EffectiveProgress: number;
}

interface Filters { companyId: string; projectId: string; userId: string; status: string; priority: string; startDate: string; endDate: string }
const EMPTY: Filters = { companyId: "", projectId: "", userId: "", status: "", priority: "", startDate: "", endDate: "" };

interface UserPerf { userId: string; name: string; assigned: number; completed: number; pending: number; overdue: number; completionPct: number }

async function fetchDropdowns(): Promise<{ companies: { id: number; name: string }[]; projects: { id: number; name: string; company_id: number | null }[] }> {
  const res = await fetchWithAuth("/api/business/dropdown");
  if (!res.ok) throw await failure(res, "Couldn't load the company/project list.");
  return res.json().catch(() => ({ companies: [], projects: [] }));
}

async function fetchUsers(): Promise<{ id: number; name: string }[]> {
  const res = await fetchWithAuth("/api/task-master/assignable-users");
  if (!res.ok) throw await failure(res, "Couldn't load the users.");
  return res.json().catch(() => []);
}

async function fetchReport(f: Filters): Promise<ReportRow[]> {
  const params = new URLSearchParams();
  if (f.companyId) params.set("companyId", f.companyId);
  if (f.projectId) params.set("projectId", f.projectId);
  if (f.userId) params.set("followerId", f.userId);
  if (f.status) params.set("status", f.status);
  if (f.priority) params.set("priority", f.priority);
  if (f.startDate) params.set("startDate", f.startDate);
  if (f.endDate) params.set("endDate", f.endDate);
  const res = await fetchWithAuth(`${REPORT_API}?${params.toString()}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Couldn't load the task performance figures.");
  return Array.isArray(data) ? data : [];
}

const isOverdue = (r: ReportRow) => r.Status !== "Closed" && r.DelayDays != null && r.DelayDays > 0;

const FIELD = "w-full h-9 border border-foreground/40 focus:border-foreground bg-card px-2.5 text-sm text-foreground outline-none";

const Field: React.FC<{ label: string; children: React.ReactNode; wide?: boolean }> = ({ label, children, wide }) => (
  <label className={`block min-w-0 ${wide ? "sm:col-span-2" : ""}`}>
    <span className="label" style={{ display: "block", marginBottom: 6 }}>{label}</span>
    {children}
  </label>
);

/** A labelled count with its share of the whole drawn as a bar, as on the Material dashboard. */
const ShareRow: React.FC<{ label: string; count: number; total: number; fill: React.CSSProperties; onClick?: () => void; active?: boolean }> = ({ label, count, total, fill, onClick, active }) => {
  const body = (
    <>
      <span style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
        <span className={`label ${onClick ? "link" : ""}`} style={{ color: "var(--ink)", fontWeight: active ? 700 : undefined }}>{label}</span>
        <span style={{ fontSize: 12, color: "var(--graphite)", whiteSpace: "nowrap" }}>
          <span className="figure" style={{ fontSize: 15, marginRight: 8 }}>{count}</span>
          {Math.round(share(count, total))}%
        </span>
      </span>
      <span className="hatch" style={{ display: "block", height: 7, marginTop: 7, border: "1px solid var(--ink)" }}>
        <span className="bar-grow" style={{ display: "block", height: "100%", width: `${share(count, total)}%`, ...fill }} />
      </span>
    </>
  );
  const style: React.CSSProperties = { display: "block", width: "100%", textAlign: "left", padding: "9px 0", borderBottom: "1px solid var(--rule-soft)", opacity: count ? 1 : 0.5 };
  return onClick ? <button type="button" onClick={onClick} aria-pressed={active} style={style}>{body}</button> : <div style={style}>{body}</div>;
};

const PERF_COLS: ColumnDef<UserPerf, unknown>[] = [
  { id: "name", accessorKey: "name", header: "User", size: 160, cell: ({ getValue }) => <span className="font-medium text-foreground">{getValue() as string}</span> },
  { id: "assigned", accessorKey: "assigned", header: "Assigned", size: 90, cell: ({ getValue }) => <span className="tabular-nums">{getValue() as number}</span> },
  { id: "completed", accessorKey: "completed", header: "Completed", size: 90, cell: ({ getValue }) => <span className="tabular-nums text-foreground">{getValue() as number}</span> },
  { id: "pending", accessorKey: "pending", header: "Pending", size: 90, cell: ({ getValue }) => <span className="tabular-nums text-muted-foreground">{getValue() as number}</span> },
  { id: "overdue", accessorKey: "overdue", header: "Overdue", size: 90, cell: ({ getValue }) => <span className="tabular-nums text-destructive">{getValue() as number}</span> },
  {
    id: "completionPct",
    accessorKey: "completionPct",
    header: "Completion",
    size: 140,
    cell: ({ getValue }) => {
      const pct = getValue() as number;
      return (
        <div className="flex items-center gap-2">
          <span className="block h-1.5 w-16 border border-foreground shrink-0"><span className="block h-full bg-foreground" style={{ width: `${pct}%` }} /></span>
          <span className="text-xs tabular-nums">{pct}%</span>
        </div>
      );
    },
  },
];

export const Performance: React.FC = () => {
  const [filters, setFilters] = React.useState<Filters>(EMPTY);
  const [dateError, setDateError] = React.useState<string | null>(null);
  const activeFilters = Object.values(filters).filter(Boolean).length;

  const { data: dropdowns } = useQuery({ queryKey: ["task-dashboard-dropdowns"], queryFn: fetchDropdowns, staleTime: 5 * 60_000 });
  const { data: users = [] } = useQuery({ queryKey: ["task-dashboard-users"], queryFn: fetchUsers, staleTime: 5 * 60_000 });
  const companies = dropdowns?.companies ?? [];
  const projects = (dropdowns?.projects ?? []).filter((p) => !filters.companyId || String(p.company_id) === filters.companyId);

  const { data: rows = [], isLoading, isError, error } = useQuery({
    queryKey: [PERFORMANCE_QUERY, filters],
    queryFn: () => fetchReport(filters),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  const update = (patch: Partial<Filters>) => {
    const next = { ...filters, ...patch };
    if (next.startDate && next.endDate && next.startDate > next.endDate) {
      setDateError("The From date must be on or before the To date.");
      return;
    }
    setDateError(null);
    setFilters(next);
  };
  const toggle = (key: "status" | "priority", value: string) => update({ [key]: filters[key] === value ? "" : value });

  const summary = React.useMemo(() => {
    const total = rows.length;
    const avgProgress = total ? Math.round(rows.reduce((s, r) => s + (r.EffectiveProgress ?? r.Progress ?? 0), 0) / total) : 0;
    return {
      total,
      completed: rows.filter((r) => r.Status === "Closed").length,
      ongoing: rows.filter((r) => r.Status === "Active").length,
      pending: rows.filter((r) => r.Status === "Hold").length,
      overdue: rows.filter(isOverdue).length,
      avgProgress,
    };
  }, [rows]);

  const people: UserPerf[] = React.useMemo(() => {
    const byUser = new Map<string, UserPerf>();
    for (const r of rows) {
      const key = r.AssignedTo != null ? String(r.AssignedTo) : "unassigned";
      if (!byUser.has(key)) byUser.set(key, { userId: key, name: r.FollowerName || "Unassigned", assigned: 0, completed: 0, pending: 0, overdue: 0, completionPct: 0 });
      const u = byUser.get(key)!;
      u.assigned += 1;
      if (r.Status === "Closed") u.completed += 1;
      if (r.Status === "Hold") u.pending += 1;
      if (isOverdue(r)) u.overdue += 1;
    }
    return Array.from(byUser.values())
      .map((u) => ({ ...u, completionPct: u.assigned ? Math.round((u.completed / u.assigned) * 100) : 0 }))
      .sort((a, b) => b.assigned - a.assigned);
  }, [rows]);
  const topPeople = people.slice(0, 10);
  const maxAssigned = Math.max(1, ...topPeople.map((u) => u.assigned));

  return (
    <>
      {/* B — filters and the overall figures */}
      <Detail tag="B" title="Task performance" note={activeFilters ? `${activeFilters} filter${activeFilters > 1 ? "s" : ""} on` : "All tasks · live"}>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-5 gap-y-4">
          <Field label="Company">
            <select className={FIELD} value={filters.companyId} onChange={(e) => update({ companyId: e.target.value, projectId: "" })}>
              <option value="">All companies</option>
              {companies.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Project">
            <select className={FIELD} value={filters.projectId} onChange={(e) => update({ projectId: e.target.value })}>
              <option value="">All projects</option>
              {projects.map((p) => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="User">
            <SearchableNativeSelect className={FIELD} value={filters.userId} onChange={(e) => update({ userId: e.target.value })}>
              <option value="">All users</option>
              {users.map((u) => <option key={u.id} value={String(u.id)}>{u.name}</option>)}
            </SearchableNativeSelect>
          </Field>
          <Field label="Created between">
            <div className="grid grid-cols-2 gap-1.5">
              <DateInput className={`${FIELD} min-w-0`} value={filters.startDate} onChange={(e) => update({ startDate: e.target.value })} placeholder="From" />
              <DateInput className={`${FIELD} min-w-0`} value={filters.endDate} onChange={(e) => update({ endDate: e.target.value })} placeholder="To" />
            </div>
          </Field>
        </div>
        {(dateError || activeFilters > 0) && (
          <div className="flex items-center gap-4 mt-3">
            {dateError && <p className="text-xs" style={{ color: "var(--red)" }}>{dateError}</p>}
            {activeFilters > 0 && (
              <button type="button" onClick={() => { setDateError(null); setFilters(EMPTY); }} className="label link" style={{ color: "var(--blue)", marginLeft: "auto" }}>
                Clear filters
              </button>
            )}
          </div>
        )}
        {isError ? (
          <p style={{ fontSize: 13, color: "var(--red)", marginTop: 16 }}>{(error as Error)?.message || "Couldn't load the task performance figures."} Use Re-read to try again.</p>
        ) : (
          <div style={{ marginTop: 18 }}>
            <SheetStats
              loading={isLoading}
              items={[
                { label: "Total tasks", value: summary.total },
                { label: "Completed", value: summary.completed },
                { label: "Ongoing", value: summary.ongoing },
                { label: "Pending", value: summary.pending },
                { label: "Overdue", value: summary.overdue, red: summary.overdue > 0 },
                { label: "Avg. progress", value: `${summary.avgProgress}%` },
              ]}
            />
          </div>
        )}
      </Detail>

      {/* C + D — the same tasks split by status and by priority; each row filters the figures to it */}
      <div className="grid2">
        <Detail tag="C" title="By status" note={`${summary.total} tasks`}>
          {isLoading ? (<><Skel h={26} /><Skel h={26} /><Skel h={26} /></>) : (
            STATUSES.map((s) => (
              <ShareRow key={s} label={STATUS_LABELS[s]} count={rows.filter((r) => r.Status === s).length} total={summary.total}
                fill={STATUS_FILL[s]} onClick={() => toggle("status", s)} active={filters.status === s} />
            ))
          )}
        </Detail>
        <Detail tag="D" title="By priority" note={`${summary.total} tasks`}>
          {isLoading ? (<><Skel h={26} /><Skel h={26} /><Skel h={26} /></>) : (
            PRIORITIES.map((p) => (
              <ShareRow key={p} label={p} count={rows.filter((r) => r.Priority === p).length} total={summary.total}
                fill={PRIORITY_FILL[p]} onClick={() => toggle("priority", p)} active={filters.priority === p} />
            ))
          )}
        </Detail>
      </div>

      {/* E — who carries the work */}
      <Detail tag="E" title="People" note="Top 10 by workload">
        {isLoading ? (<><Skel h={24} /><Skel h={24} /><Skel h={24} /></>) : topPeople.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--graphite)", margin: 0 }}>No tasks for these filters.</p>
        ) : (
          <div>
            {topPeople.map((u, i) => (
              <div key={u.userId} style={{ padding: "8px 0", borderBottom: "1px solid var(--rule-soft)" }}>
                <span style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                  <span className="label" style={{ width: 16 }}>{i + 1}</span>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{u.name}</span>
                  <span style={{ fontSize: 12, color: "var(--graphite)", whiteSpace: "nowrap" }}>
                    {u.assigned} assigned · {u.completed} done · {u.pending} pending
                    {u.overdue > 0 && <span style={{ color: "var(--red)" }}> · {u.overdue} overdue</span>}
                    {" · "}{Math.round(share(u.assigned, summary.total))}% of all
                  </span>
                </span>
                {/* bar length is the workload against the busiest person; solid is done, red is overdue, hatched is the rest */}
                <span className="hatch" style={{ display: "flex", height: 7, marginTop: 6, marginLeft: 26, border: "1px solid var(--ink)", width: `calc(${share(u.assigned, maxAssigned)}% - 26px)`, minWidth: 6 }}>
                  <span className="bar-grow" style={{ display: "block", height: "100%", width: `${share(u.completed, u.assigned)}%`, background: "var(--blue)" }} />
                  <span className="bar-grow" style={{ display: "block", height: "100%", width: `${share(u.overdue, u.assigned)}%`, background: "var(--red)" }} />
                </span>
              </div>
            ))}
            <p style={{ margin: "10px 0 16px", fontSize: 11.5, color: "var(--graphite)" }}>Bar length is the tasks given to each person; solid is completed, red is overdue.</p>
            <div style={{ border: "1px solid var(--ink)" }}>
              <DataTable data={people} columns={PERF_COLS} searchPlaceholder="Search users…" emptyMessage="No task data for these filters." defaultPageSize={10} />
            </div>
          </div>
        )}
      </Detail>
    </>
  );
};
