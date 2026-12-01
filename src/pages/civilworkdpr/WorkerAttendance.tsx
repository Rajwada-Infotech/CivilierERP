import React, { useEffect, useMemo, useState } from "react";
import { chainFloorDisplay } from "@/lib/floorLabel";
import { projectBelongsToCompany, projectCompanyIds } from "@/lib/projectBelongsTo";
import { usePageRights } from "@/hooks/usePageRights";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell } from "@/components/sheet/Sheet";
import {
  Search,
  Loader2,
  Plus,
  Save,
  UserX,
  History,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { getEnterpriseOptions } from "@/api/enterpriseApi";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import {
  getActivitiesForProject,
  getAttendance,
  saveAttendance,
  searchWorkers,
  createWorker,
  addToRoster,
  removeFromRoster,
  getWorkerCalendar,
  getAttendanceReport,
  type AttendanceStatus,
  type ActivityOption,
  type WorkerSearchResult,
  type AttendanceReportRow,
} from "@/api/workerAttendanceApi";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { naturalCompare } from "@/lib/utils";

export const inputCls =
  "w-full px-3 py-2.5 text-sm bg-card border border-foreground/40 focus:border-foreground text-foreground placeholder:text-muted-foreground/60 focus:outline-none";

// Leaner variant for the filter bar — same look, smaller footprint so
// Company/Project/Activity/Date fit comfortably in a row without feeling
// oversized relative to how little text most of them hold.
const filterInputCls =
  "w-full h-9 px-2.5 text-xs bg-card border border-foreground/40 focus:border-foreground text-foreground placeholder:text-muted-foreground/60 focus:outline-none";

export const STATUS_LABEL: Record<AttendanceStatus, string> = { P: "Present", A: "Absent", H: "Half Day" };
export const STATUS_CLS: Record<AttendanceStatus, string> = {
  P: "!rounded-none bg-card border-foreground text-foreground font-semibold",
  A: "!rounded-none bg-card border-destructive text-destructive font-semibold",
  H: "!rounded-none bg-card border-dashed border-foreground text-foreground",
};

export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

interface ContractorOption { id: number; label: string }

// ─── "+ Add Worker" picker ───────────────────────────────────────────────────
export function AddWorkerDialog({
  open,
  onOpenChange,
  rungId,
  existingWorkerIds,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  rungId: number | null;
  existingWorkerIds: Set<number>;
  onAdded: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [newName, setNewName] = useState("");
  const [newContractorId, setNewContractorId] = useState<number | "">("");
  const [newAadhaar, setNewAadhaar] = useState("");
  const [busy, setBusy] = useState(false);

  const aadhaarValid = /^\d{12}$/.test(newAadhaar);

  useEffect(() => {
    if (!open) { setQuery(""); setSelected(new Set()); setNewName(""); setNewContractorId(""); setNewAadhaar(""); }
  }, [open]);

  const { data: results = [], isFetching } = useQuery({
    queryKey: ["worker-attendance-worker-search", query],
    queryFn: () => searchWorkers({ search: query || undefined }),
    enabled: open,
    staleTime: 15 * 1000,
  });

  const { data: contractors = [] } = useQuery({
    queryKey: ["worker-attendance-contractors"],
    // Never let a non-array reach the <select>'s own .map() below — the old
    // `.then((r) => r.json().catch(() => []))` never checked r.ok, so any
    // error response (a JSON body of {error: "..."}, not an array) parsed
    // fine and got treated as the options list. `contractors.map` then
    // threw during render with no local error boundary, which the route's
    // own RouteErrorBoundary caught by replacing the whole page with
    // ErrorPage — a near-black full-screen fallback in this app's dark
    // theme, which is what looked like "Add Worker crashes and blacks out
    // the screen."
    queryFn: async () => {
      const r = await fetchWithAuth("/api/account-head/options?type=C");
      if (!r.ok) return [];
      const body = await r.json().catch(() => []);
      return Array.isArray(body) ? body : [];
    },
    enabled: open,
    staleTime: 5 * 60 * 1000,
  });

  const toggle = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const handleAddSelected = async () => {
    if (!rungId || selected.size === 0) return;
    setBusy(true);
    try {
      await addToRoster(rungId, Array.from(selected));
      toast.success(`Added ${selected.size} worker${selected.size > 1 ? "s" : ""} to this activity`);
      onAdded();
      onOpenChange(false);
    } catch (err: any) {
      toast.error(err.message || "Couldn't add the workers.");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAndAdd = async () => {
    if (!rungId || !newName.trim() || !newContractorId || !aadhaarValid) return;
    setBusy(true);
    try {
      const { id, existed } = await createWorker({ name: newName.trim(), contractorId: newContractorId, aadhaarNo: newAadhaar });
      await addToRoster(rungId, [id]);
      toast.success(existed ? `${newName.trim()} is already registered — added to this activity` : `${newName.trim()} added to this activity`);
      onAdded();
      onOpenChange(false);
    } catch (err: any) {
      toast.error(err.message || "Couldn't create the worker.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* elevated: this dialog can be opened from inside ActivityDetailModal's
          own z-[70] backdrop, which otherwise paints over this Dialog's
          default z-[60] overlay+content — the dialog was still there and
          still worked, it was just invisible under the darker overlay
          ("blacks out the screen"). Harmless when opened standalone. */}
      <DialogContent className="sheet-frame max-w-md" style={{ margin: 0 }} elevated>
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-bold tracking-tight pb-3" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>Select worker</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search worker…"
              className={`${inputCls} pl-9`}
              autoFocus
            />
          </div>

          <div className="max-h-64 overflow-y-auto divide-y divide-border/70" style={{ border: "1px solid hsl(var(--foreground))" }}>
            {isFetching ? (
              <div className="p-6 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
                <Loader2 size={14} className="animate-spin" /> Searching…
              </div>
            ) : results.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground">No workers found.</div>
            ) : (
              results.map((w: WorkerSearchResult) => {
                const already = existingWorkerIds.has(w.id);
                return (
                  <label
                    key={w.id}
                    className={`flex items-center gap-2.5 px-3 py-2 text-sm cursor-pointer hover:bg-primary/10 ${already ? "opacity-40 pointer-events-none" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(w.id) || already}
                      disabled={already}
                      onChange={() => toggle(w.id)}
                      className="accent-foreground"
                    />
                    <span className="flex-1 truncate">{w.name}</span>
                    <span className="text-[0.625rem] text-muted-foreground">{already ? "Already added" : w.contractorName}</span>
                  </label>
                );
              })
            )}
          </div>

          <button
            onClick={handleAddSelected}
            disabled={busy || selected.size === 0}
            className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed w-full h-10 bg-foreground text-card border border-foreground"
          >
            {busy && <Loader2 size={14} className="animate-spin" />}
            Add Selected Workers
          </button>

          <div className="pt-4 space-y-2" style={{ borderTop: "1px solid hsl(var(--foreground))" }}>
            <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Worker not listed? Create new</p>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Worker name"
              className={inputCls}
            />
            <SearchableNativeSelect
              value={newContractorId}
              onChange={(e) => setNewContractorId(e.target.value ? Number(e.target.value) : "")}
              className={inputCls}
            >
              <option value="">Select contractor…</option>
              {contractors.map((c: ContractorOption) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </SearchableNativeSelect>
            <div>
              <input
                value={newAadhaar}
                onChange={(e) => setNewAadhaar(e.target.value.replace(/\D/g, "").slice(0, 12))}
                placeholder="Aadhaar number (12 digits)"
                inputMode="numeric"
                className={inputCls}
              />
              <p className="text-[0.625rem] text-muted-foreground mt-1">
                Used to recognize this worker if they're re-added later — the record itself is auto-removed after 4 months with no attendance.
              </p>
            </div>
            <button
              onClick={handleCreateAndAdd}
              disabled={busy || !newName.trim() || !newContractorId || !aadhaarValid}
              className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed w-full h-10 border border-foreground text-foreground hover:bg-primary/10"
            >
              {busy && <Loader2 size={14} className="animate-spin" />}
              <Plus size={14} /> Create &amp; Add
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Attendance Record — a worker's full history across activities/projects,
//     one month at a time (backed by GET /workers/:id/calendar, previously
//     unused by any page). ───────────────────────────────────────────────────
function WorkerHistoryDialog({
  workerId,
  workerName,
  open,
  onOpenChange,
}: {
  workerId: number | null;
  workerName: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const [month, setMonth] = useState(() => todayIso().slice(0, 7));

  useEffect(() => {
    if (open) setMonth(todayIso().slice(0, 7));
  }, [open]);

  const { data, isFetching } = useQuery({
    queryKey: ["workerAttendanceCalendar", workerId, month],
    queryFn: () => getWorkerCalendar(workerId as number, month),
    enabled: open && !!workerId,
  });

  const days = data?.days ?? [];
  const counts = useMemo(() => {
    const c: Record<AttendanceStatus, number> = { P: 0, A: 0, H: 0 };
    for (const d of days) c[d.status]++;
    return c;
  }, [days]);

  const shiftMonth = (delta: number) => {
    const [y, m] = month.split("-").map(Number);
    const dt = new Date(y, m - 1 + delta, 1);
    setMonth(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sheet-frame max-w-md" style={{ margin: 0 }}>
        <DialogHeader>
          <div className="pb-3" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
            <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Attendance record</p>
            <DialogTitle className="font-heading text-lg font-bold tracking-tight mt-1 truncate">{workerName}</DialogTitle>
          </div>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <button onClick={() => shiftMonth(-1)} className="p-1.5 border border-foreground/40 hover:border-foreground text-foreground transition-colors">
              <ChevronLeft size={16} />
            </button>
            <span className="font-heading text-sm font-semibold tabular-nums text-foreground">
              {new Date(`${month}-01`).toLocaleDateString("en-IN", { month: "long", year: "numeric" })}
            </span>
            <button onClick={() => shiftMonth(1)} className="p-1.5 border border-foreground/40 hover:border-foreground text-foreground transition-colors">
              <ChevronRight size={16} />
            </button>
          </div>

          <div className="grid grid-cols-3" style={{ border: "1px solid hsl(var(--foreground))" }}>
            {([["Present", counts.P, false], ["Absent", counts.A, true], ["Half day", counts.H, false]] as const).map(([label, n, red], i) => (
              <div key={label} className={`px-3 py-2.5 ${i ? "border-l border-foreground/40" : ""}`}>
                <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground" style={red && n > 0 ? { color: "hsl(var(--destructive))" } : undefined}>{label}</p>
                <p className={`font-heading text-xl font-semibold tabular-nums mt-1 ${red && n > 0 ? "text-destructive" : "text-foreground"}`}>{n}</p>
              </div>
            ))}
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-border/70" style={{ border: "1px solid hsl(var(--foreground))" }}>
            {isFetching ? (
              <div className="p-6 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
                <Loader2 size={14} className="animate-spin" /> Loading…
              </div>
            ) : days.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground">No attendance recorded this month.</div>
            ) : (
              days.map((d) => (
                <div key={d.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground">
                      {new Date(d.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", weekday: "short" })}
                    </p>
                    {d.activityLabel && <p className="text-[0.625rem] text-muted-foreground truncate">{d.activityLabel}</p>}
                    {d.remarks && <p className="text-[0.625rem] text-muted-foreground truncate">{d.remarks}</p>}
                  </div>
                  <span className={`font-heading text-[0.5625rem] uppercase tracking-[0.1em] px-2 py-1 border shrink-0 ${STATUS_CLS[d.status]}`}>
                    {STATUS_LABEL[d.status]}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Attendance log, grouped + collapsible either Date-wise (one group per
//     day) or Work-wise (one group per activity) — GRN's grouped-list
//     pattern applied to attendance rows. Self-contained (owns its own
//     grouping-mode + collapsed-group state) so it drops into both the
//     Worker Attendance page's "nothing selected yet" state and the
//     Reports page's Worker Attendance report unchanged. ────────────────────
export const WorkerAttendanceLogGroups: React.FC<{
  rows: AttendanceReportRow[];
  loading?: boolean;
  emptyMessage?: string;
}> = ({ rows, loading, emptyMessage = "No attendance recorded." }) => {
  const [groupBy, setGroupBy] = useState<"date" | "activity">("date");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const groups = useMemo(() => {
    const byKey = new Map<string, { label: string; sublabel: string | null; rows: AttendanceReportRow[] }>();
    for (const row of rows) {
      const key = groupBy === "date" ? row.date : String(row.activityId);
      const existing = byKey.get(key);
      if (existing) {
        existing.rows.push(row);
      } else {
        byKey.set(key, {
          label: groupBy === "date"
            ? new Date(row.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", weekday: "short" })
            : row.activityLabel,
          sublabel: groupBy === "date" ? null : row.projectName,
          rows: [row],
        });
      }
    }
    return Array.from(byKey.entries())
      .sort(([a], [b]) => (a < b ? 1 : -1))
      .map(([key, group]) => ({ key, ...group }));
  }, [rows, groupBy]);

  const toggleGroup = (key: string) =>
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));

  return (
    <div>
      <div className="flex items-center justify-end gap-3 px-4 py-2.5 border-b border-border">
        <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Group by</span>
        <div className="inline-flex border border-foreground shrink-0">
          {(["date", "activity"] as const).map((mode, i) => (
            <button
              key={mode}
              type="button"
              onClick={() => setGroupBy(mode)}
              aria-pressed={groupBy === mode}
              className={`px-3 py-1.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] transition-colors ${i ? "border-l border-foreground" : ""} ${
                groupBy === mode ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground hover:bg-primary/10"
              }`}
            >
              {mode === "date" ? "Date" : "Work"}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12 text-muted-foreground gap-2">
          <Loader2 size={16} className="animate-spin" /> Loading log…
        </div>
      ) : groups.length === 0 ? (
        <div className="p-10 text-center text-muted-foreground">
          <p className="text-sm">{emptyMessage}</p>
        </div>
      ) : (
        <div>
          {groups.map((group) => {
            const collapsed = !!collapsedGroups[group.key];
            return (
              <div key={group.key} className="border-b border-foreground/30 last:border-0">
                <button
                  type="button"
                  onClick={() => toggleGroup(group.key)}
                  className="w-full flex items-center gap-2.5 px-4 py-3 hover:bg-primary/10 transition-colors text-left"
                >
                  {collapsed ? (
                    <ChevronRight size={14} className="text-muted-foreground shrink-0" />
                  ) : (
                    <ChevronDown size={14} className="text-muted-foreground shrink-0" />
                  )}
                  <span className="text-sm font-semibold text-foreground truncate">{group.label}</span>
                  {group.sublabel && (
                    <span className="text-xs text-muted-foreground truncate">· {group.sublabel}</span>
                  )}
                  <span className="ml-auto font-heading text-[0.625rem] tabular-nums text-muted-foreground shrink-0">
                    {group.rows.length} entr{group.rows.length === 1 ? "y" : "ies"}
                  </span>
                </button>

                {!collapsed && (
                  <div className="divide-y divide-border/70 border-t border-border/70">
                    {group.rows.map((row) => (
                      <div key={row.id} className="flex items-center justify-between gap-3 pl-10 pr-4 py-2">
                        <div className="min-w-0">
                          <p className="text-xs text-foreground truncate">{row.workerName}</p>
                          <p className="text-[0.625rem] text-muted-foreground truncate">
                            {groupBy === "date"
                              ? `${row.activityLabel}${row.projectName ? ` · ${row.projectName}` : ""}`
                              : new Date(row.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
                          </p>
                        </div>
                        <span className={`font-heading text-[0.5625rem] uppercase tracking-[0.1em] px-2 py-0.5 border shrink-0 ${STATUS_CLS[row.status]}`}>
                          {STATUS_LABEL[row.status]}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

// ─── Main page ────────────────────────────────────────────────────────────────
// Stable fallback for the disabled attendance query: a fresh `[]` default on
// every render made the status-sync effect below (deps: [attendanceRows])
// fire on every render and setState a new object, looping forever.
const NO_ATTENDANCE_ROWS: never[] = [];

const WorkerAttendance: React.FC = () => {
  const rights = usePageRights("civilworkdpr-worker-attendance");
  const queryClient = useQueryClient();

  const [companyId, setCompanyId] = useState<number | "">("");
  const [projectId, setProjectId] = useState<number | "">("");
  const [floor, setFloor] = useState<string>("");
  const [rungId, setRungId] = useState<number | "">("");
  const [date, setDate] = useState(todayIso());
  const [search, setSearch] = useState("");
  const [addWorkerOpen, setAddWorkerOpen] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<{ id: number; name: string } | null>(null);
  const [statusByWorker, setStatusByWorker] = useState<Record<number, AttendanceStatus>>({});
  const [saving, setSaving] = useState(false);
  const [panelCollapsed, setPanelCollapsed] = useState(false);

  const { data: companyOptions = [] } = useQuery({
    queryKey: ["workerAttendanceCompanies"],
    queryFn: () => getEnterpriseOptions(undefined, "C"),
    staleTime: 5 * 60 * 1000,
  });
  const companies = useMemo(() => companyOptions.map((c: any) => ({ id: c.id, name: c.label })), [companyOptions]);

  const { data: projects = [] } = useQuery({
    queryKey: ["workerAttendanceProjects"],
    queryFn: () => getEnterpriseOptions(undefined, "P"),
    staleTime: 5 * 60 * 1000,
  });
  const projectsForCompany = useMemo(() => {
    if (!companyId) return projects as any[];
    return (projects as any[]).filter((p) => projectBelongsToCompany(p, companyId));
  }, [companyId, projects]);

  const { data: activities = [], isFetching: loadingActivities } = useQuery({
    queryKey: ["workerAttendanceActivities", projectId],
    queryFn: () => getActivitiesForProject(projectId as number),
    enabled: !!projectId,
    staleTime: 30 * 1000,
  });
  // Floors present among the current project's activities, so the Floor
  // filter only ever offers choices that actually break the Activity list
  // down further — never an option that would empty it out.
  const floorOptions = useMemo(
    () =>
      Array.from(new Set(activities.map((a: ActivityOption) => a.floor).filter((f): f is string => !!f))).sort(naturalCompare),
    [activities],
  );
  const activitiesForFloor = useMemo(
    () => (floor ? activities.filter((a: ActivityOption) => a.floor === floor) : activities),
    [activities, floor],
  );
  const selectedActivity = activities.find((a: ActivityOption) => a.rungId === rungId) ?? null;

  const {
    data: attendanceRows = NO_ATTENDANCE_ROWS,
    isFetching: loadingAttendance,
  } = useQuery({
    queryKey: ["workerAttendanceAttendance", rungId, date],
    queryFn: () => getAttendance(rungId as number, date),
    enabled: !!rungId && !!date,
    staleTime: 10 * 1000,
  });

  // Recent Attendance Log — while no Activity is picked yet there's nothing
  // to mark, but there's no reason the main screen should sit empty either.
  // Same idea as GRN's list view: a chronological, collapsible-by-date log
  // of what's already been recorded, scoped to whatever Company/Project is
  // picked so far (or everything, if neither is). A 60-day window keeps this
  // from ever pulling the entire history at once.
  const logWindowFrom = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 60);
    return d.toISOString().slice(0, 10);
  }, []);

  const { data: recentLogs = [], isFetching: loadingLogs } = useQuery({
    queryKey: ["workerAttendanceRecentLogs", companyId, projectId, logWindowFrom],
    queryFn: () =>
      getAttendanceReport({
        companyId: companyId || undefined,
        projectId: projectId || undefined,
        dateFrom: logWindowFrom,
      }),
    enabled: !rungId,
    staleTime: 30 * 1000,
  });

  // Sync local editable status map whenever fresh attendance data loads —
  // roster members with no saved row yet default to "Present" (typical
  // attendance UX: mark exceptions, not every single present worker).
  useEffect(() => {
    const next: Record<number, AttendanceStatus> = {};
    for (const row of attendanceRows) next[row.workerId] = row.status ?? "P";
    setStatusByWorker(next);
  }, [attendanceRows]);

  // Dirty when a row has never been saved at all (attendanceId still null —
  // the "default everyone to Present" sync above doesn't count as saved) or
  // its status was edited since the last load/save. Drives disabling Save
  // Attendance once there's genuinely nothing new to persist, instead of it
  // staying clickable (and re-toasting "saved") forever after a real save.
  const isDirty = attendanceRows.some(
    (row) => row.attendanceId == null || statusByWorker[row.workerId] !== row.status,
  );

  const visibleRows = search
    ? attendanceRows.filter((r) => r.workerName.toLowerCase().includes(search.toLowerCase()))
    : attendanceRows;

  const existingWorkerIds = useMemo(() => new Set(attendanceRows.map((r) => r.workerId)), [attendanceRows]);

  const handleCompanyChange = (val: string) => {
    setCompanyId(val ? Number(val) : "");
    setProjectId("");
    setFloor("");
    setRungId("");
  };
  const handleProjectChange = (val: string) => {
    setProjectId(val ? Number(val) : "");
    setFloor("");
    setRungId("");
  };
  const handleFloorChange = (val: string) => {
    setFloor(val);
    setRungId("");
  };

  const refreshRoster = () => {
    queryClient.invalidateQueries({ queryKey: ["workerAttendanceAttendance", rungId, date] });
    queryClient.invalidateQueries({ queryKey: ["workerAttendanceActivities", projectId] });
  };

  const handleRemoveWorker = async (workerId: number) => {
    if (!rungId) return;
    try {
      await removeFromRoster(rungId, workerId);
      toast.success("Worker removed from this activity");
      refreshRoster();
    } catch (err: any) {
      toast.error(err.message || "Couldn't remove the worker.");
    }
  };

  const handleSave = async () => {
    if (!rungId) return;
    const entries = attendanceRows.map((r) => ({ workerId: r.workerId, status: statusByWorker[r.workerId] ?? "P" }));
    if (!entries.length) return;
    setSaving(true);
    try {
      await saveAttendance({ rungId, date, entries });
      toast.success("Attendance saved");
      queryClient.invalidateQueries({ queryKey: ["workerAttendanceAttendance", rungId, date] });
    } catch (err: any) {
      toast.error(err.message || "Couldn't save the attendance.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Breadcrumbs items={["Dashboard", "Civil Work DPR", "Worker Attendance"]} />
      <SheetShell
        eyebrow="CivilierERP · Civil Work DPR"
        title="Worker attendance"
        subtitle="Mark who was on site for an activity on a given day, and look back over what has been recorded."
      >
        {/* ── Filters ── */}
        <div className="bg-card px-4 py-4" style={{ border: "1px solid hsl(var(--foreground))" }}>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground block mb-1.5">Company
              </label>
              <select value={companyId} onChange={(e) => handleCompanyChange(e.target.value)} className={filterInputCls}>
                <option value="">All Companies</option>
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground block mb-1.5">Project
              </label>
              <select
                value={projectId}
                onChange={(e) => handleProjectChange(e.target.value)}
                className={filterInputCls}
                disabled={projectsForCompany.length === 0}
              >
                <option value="">All Projects</option>
                {projectsForCompany.map((p: any) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground block mb-1.5">Floor
              </label>
              <select
                value={floor}
                onChange={(e) => handleFloorChange(e.target.value)}
                className={filterInputCls}
                disabled={!projectId || floorOptions.length === 0}
              >
                <option value="">All Floors</option>
                {floorOptions.map((f) => (
                  <option key={f} value={f}>{chainFloorDisplay(f)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground block mb-1.5">Activity
              </label>
              <select
                value={rungId}
                onChange={(e) => setRungId(e.target.value ? Number(e.target.value) : "")}
                className={filterInputCls}
                disabled={!projectId}
              >
                <option value="">{loadingActivities ? "Loading…" : "All Activities"}</option>
                {activitiesForFloor.map((a: ActivityOption) => (
                  <option key={a.rungId} value={a.rungId}>{a.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground block mb-1.5">Date
              </label>
              <DateInput value={date} onChange={(e) => setDate(e.target.value)} className={filterInputCls} />
            </div>
          </div>

          <div className="relative mt-3">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search worker…"
              className={`${filterInputCls} pl-9`}
            />
          </div>
        </div>

        {/* ── Selected activity attendance ── */}
        {!rungId ? (
          <div className="bg-card overflow-hidden" style={{ border: "1px solid hsl(var(--foreground))" }}>
            <div className="px-4 py-3" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
              <p className="font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground">Recent attendance</p>
              <p className="text-[0.6875rem] text-muted-foreground mt-1">
                Choose a company, project and activity above to mark attendance. Until then, this is what has been recorded.
              </p>
            </div>
            <WorkerAttendanceLogGroups
              rows={recentLogs}
              loading={loadingLogs}
              emptyMessage="No attendance recorded in the last 60 days."
            />
          </div>
        ) : (
          <div className="bg-card overflow-hidden" style={{ border: "1px solid hsl(var(--foreground))" }}>
            <button
              type="button"
              onClick={() => setPanelCollapsed((v) => !v)}
              aria-expanded={!panelCollapsed}
              className="w-full flex items-center justify-between gap-3 px-4 py-3 hover:bg-primary/10 transition-colors text-left"
              style={{ borderBottom: "1px solid hsl(var(--foreground))" }}
            >
              <div className="flex items-center gap-2 min-w-0">
                {panelCollapsed ? (
                  <ChevronRight size={14} className="text-foreground shrink-0" />
                ) : (
                  <ChevronDown size={14} className="text-foreground shrink-0" />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-foreground truncate">{selectedActivity?.label ?? "—"}</p>
                  <p className="text-[0.6875rem] text-muted-foreground mt-0.5 tabular-nums">
                    {attendanceRows.length} worker{attendanceRows.length === 1 ? "" : "s"} allocated
                  </p>
                </div>
              </div>
              <span className="font-heading text-xs font-semibold tabular-nums text-foreground shrink-0">
                {new Date(date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
              </span>
            </button>

            {!panelCollapsed && (
              <>
            {loadingAttendance ? (
              <div className="flex items-center justify-center py-12 text-muted-foreground gap-2">
                <Loader2 size={16} className="animate-spin" /> Loading attendance…
              </div>
            ) : attendanceRows.length === 0 ? (
              <div className="p-10 text-center text-muted-foreground">
                <p className="text-sm">No workers are assigned to this activity yet.</p>
              </div>
            ) : (
              <div className="divide-y divide-border/70">
                {visibleRows.map((row) => {
                  const status = statusByWorker[row.workerId] ?? "P";
                  return (
                    <div key={row.workerId} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <div className="min-w-0">
                        <p className="text-sm text-foreground truncate">{row.workerName}</p>
                        <p className="text-[0.625rem] text-muted-foreground truncate">{row.contractorName || row.skillType}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <select
                          value={status}
                          onChange={(e) =>
                            setStatusByWorker((prev) => ({ ...prev, [row.workerId]: e.target.value as AttendanceStatus }))
                          }
                          className={`text-xs px-2.5 py-1.5 border ${STATUS_CLS[status]} focus:outline-none`}
                        >
                          {(Object.keys(STATUS_LABEL) as AttendanceStatus[]).map((s) => (
                            <option key={s} value={s}>{STATUS_LABEL[s]}</option>
                          ))}
                        </select>
                        <button
                          onClick={() => setHistoryTarget({ id: row.workerId, name: row.workerName })}
                          title="Attendance record"
                          className="w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors"
                        >
                          <History size={13} />
                        </button>
                        <button
                          onClick={() => handleRemoveWorker(row.workerId)}
                          title="Remove from activity"
                          className="w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-destructive hover:border-destructive transition-colors"
                        >
                          <UserX size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex items-center justify-between gap-3 px-4 py-3" style={{ borderTop: "1px solid hsl(var(--foreground))" }}>
              <button
                onClick={() => setAddWorkerOpen(true)}
                className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed px-3 py-2 border border-foreground text-foreground hover:bg-primary/10"
              >
                <Plus size={13} /> Add worker
              </button>
              <button
                onClick={handleSave}
                disabled={saving || attendanceRows.length === 0 || !rights.canCreate || !isDirty}
                className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed h-9 px-5 bg-foreground text-card border border-foreground"
              >
                {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                {isDirty ? "Save attendance" : "Saved"}
              </button>
            </div>
              </>
            )}
          </div>
        )}
      </SheetShell>

      <AddWorkerDialog
        open={addWorkerOpen}
        onOpenChange={setAddWorkerOpen}
        rungId={rungId || null}
        existingWorkerIds={existingWorkerIds}
        onAdded={refreshRoster}
      />

      <WorkerHistoryDialog
        workerId={historyTarget?.id ?? null}
        workerName={historyTarget?.name ?? ""}
        open={!!historyTarget}
        onOpenChange={(v) => !v && setHistoryTarget(null)}
      />
    </>
  );
};

export default WorkerAttendance;
