import { CrmStatus } from "@/constants/crmStatuses";
import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { CrmShell } from "@/components/crm/CrmShell";
import { usePageRights } from "@/hooks/usePageRights";
import { GRID_SHEET_KEYS, GridStatusPill } from "@/components/crm/CrmDataTable";
// Drawn with the CRM record kit; the keys and rules it uses map onto it.
const { KEY_INK, RULE } = GRID_SHEET_KEYS;
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { promptNextStep } from "@/lib/workflowNav";
import { cn } from "@/lib/utils";
import { useTheme, isLightTheme } from "@/contexts/ThemeContext";
import { RefreshButton } from "@/components/ui/RefreshButton";
import {
  Plus, CalendarClock, CheckCircle2, Search, MoreHorizontal, Eye, Copy,
  ArrowUpRight, Clock, AlertTriangle, X, Check, ShieldCheck, ChevronRight,
} from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogClose,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { DataTable, type ColumnDef } from "@/components/ui/DataTable";
import { CrmCompanyProjectBlockFilter, type CrmCompanyProjectBlockValue } from "@/components/crm/CrmCompanyProjectBlockFilter";
import { DateInput } from "@/components/ui/date-input";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { ApplicantNames } from "@/components/crm/ApplicantNames";

import { useUrlParam } from "@/hooks/useUrlParam";
const API = "/api/crm/afs-registry";
const BKG_API = "/api/crm/bookings";

// ── Status presentation — same 3 states the backend enforces
// (Pending -> Scheduled -> Completed), pill style matching the
// CrmBooking.tsx / CrmAfsQueryPayment.tsx design system.
const STATUS_CFG: Record<string, { label: string; cls: string; dot: string }> = {
  Pending:   { label: "Pending",   cls: "text-amber-700 dark:text-amber-300 bg-amber-500/10 border-amber-500/30", dot: "bg-amber-500" },
  Scheduled: { label: "Scheduled", cls: "text-sky-700 dark:text-sky-300 bg-sky-500/10 border-sky-500/25",       dot: "bg-sky-500" },
  Completed: { label: "Completed", cls: "text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border-emerald-500/25", dot: "bg-emerald-600" },
};

function StatusBadge({ status }: { status: string }) {
  const c = STATUS_CFG[status] ?? STATUS_CFG.Pending;
  // A sheet mark: settled once Completed, in hand before.
  return <GridStatusPill status={status} label={c.label} />;
}

// Today's date where the user is: toISOString gives the UTC date, a day behind before 05:30 IST.
const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function daysSince(dateStr?: string | null): number | null {
  if (!dateStr) return null;
  const ms = Date.now() - new Date(dateStr).getTime();
  if (Number.isNaN(ms)) return null;
  return Math.max(0, Math.floor(ms / 86_400_000));
}
function isPastDate(dateStr?: string | null): boolean {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return false;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return d.getTime() < today.getTime();
}

// ── Timeline strip: Started -> Scheduled -> Completed, with the actual
// dates once each stage happened. Purely presentational — reads the same
// CreatedAt/ScheduledDate/CompletedDate fields already returned by the
// list endpoint, no new data required.
function Timeline({ row }: { row: any }) {
  const stops = [
    { key: "created", label: "Started", at: row.CreatedAt, done: true },
    { key: "scheduled", label: "Scheduled", at: row.ScheduledDate, done: !!row.ScheduledDate },
    { key: "completed", label: "Completed", at: row.CompletedDate, done: !!row.CompletedDate },
  ];
  return (
    <div className="flex items-center">
      {stops.map((s, idx) => (
        <React.Fragment key={s.key}>
          <div className="flex flex-col items-center gap-1 min-w-[68px]">
            <span className={cn(
              "w-5 h-5 flex items-center justify-center text-[0.625rem] font-bold shrink-0",
              s.done ? "bg-emerald-600 text-white" : "bg-muted text-muted-foreground border border-border",
            )}>
              {s.done ? <Check size={11} /> : idx + 1}
            </span>
            <span className={cn("text-[0.625rem] font-medium text-center leading-tight", s.done ? "text-foreground" : "text-muted-foreground")}>{s.label}</span>
            <span className="text-[0.5625rem] text-muted-foreground">{s.at ? String(s.at).slice(0, 10) : "—"}</span>
          </div>
          {idx < stops.length - 1 && (
            <div className={cn("h-[2px] flex-1 -mt-4 min-w-[16px]", stops[idx + 1].done ? "bg-emerald-600" : "bg-border")} />
          )}
        </React.Fragment>
      ))}
    </div>
  );
}

interface AfsRegistryCpb { companyId: string; projectId: string; blockId: string }
// NOTE on scale: still fetched in full — status counts (awaitingRegNo, etc.)
// are computed client-side from the whole set, same as CrmDemands.
// Company/Project/Block narrows the set server-side instead.
async function fetchAll(cpb?: AfsRegistryCpb): Promise<any[]> {
  const params = new URLSearchParams();
  if (cpb?.companyId) params.set("companyId", cpb.companyId);
  if (cpb?.projectId) params.set("projectId", cpb.projectId);
  if (cpb?.blockId) params.set("blockId", cpb.blockId);
  const qs = params.toString();
  const r = await fetchWithAuth(`${API}${qs ? `?${qs}` : ""}`);
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || "Couldn't load the registry.");
  return r.json();
}
async function fetchEligibleBookings(): Promise<any[]> {
  const r = await fetchWithAuth(`${API}/eligible-bookings`);
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || "Couldn't load eligible bookings");
  return r.json();
}

// Small KPI tile for the summary strip — purely derived from the same
// `rows` already fetched for the table, no extra request.
function StatCard({ label, value, sub, icon: Icon, tint }: { label: string; value: string | number; sub?: string; icon: any; tint: string }) {
  return (
    <div className="border border-border bg-card px-4 py-3 flex items-center gap-3">
      <div className={cn("w-9 h-9 flex items-center justify-center shrink-0", tint)}>
        <Icon size={16} />
      </div>
      <div className="min-w-0">
        <p className="text-lg font-bold font-heading tabular-nums leading-none">{value}</p>
        <p className="text-[0.6875rem] text-muted-foreground mt-1 truncate">{label}{sub ? ` · ${sub}` : ""}</p>
      </div>
    </div>
  );
}

// When `embeddedBookingId` is set this renders ONLY the per-booking detail
// panel (no CrmShell / list / KPI strip) — used as the "AFS Registry" tab of
// the merged Agreement workspace. `onChanged` fires after any mutation so the
// workspace's Timeline + sibling tabs can refresh.
const CrmAfsRegistry: React.FC<{ embeddedBookingId?: number; onChanged?: () => void }> = ({ embeddedBookingId, onChanged } = {}) => {
  const embedded = embeddedBookingId != null;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const deepLinkBookingId = embedded ? null : sp.get("bookingId");
  // Scheduling and completing need the edit right (the routes check it); they were offered to anyone.
  const { canCreate, canEdit } = usePageRights("crm-afs-registry");
  const { theme } = useTheme();
  const isDark = !isLightTheme(theme);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [bookingId, setBookingId] = useState("");
  const [saving, setSaving] = useState(false);
  const [scheduleId, setScheduleId] = useState<number | null>(null);
  const [scheduledDate, setScheduledDate] = useState("");
  const [completeId, setCompleteId] = useState<number | null>(null);
  const [completedDate, setCompletedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [detailRow, setDetailRow] = useState<any | null>(null);
  const [search, setSearch] = useState("");
  const [cpb, setCpb] = useState<CrmCompanyProjectBlockValue>({ companyId: "", projectId: "", blockId: "" });
  // In the address, so a refresh or a shared link keeps it.
  const [filterStatus, setFilterStatus] = useUrlParam<"all" | "Pending" | "Scheduled" | "Completed">("status", "all", ["all", "Pending", "Scheduled", "Completed"]);

  const { data: rows = [], isLoading, dataUpdatedAt, isFetching, refetch } = useQuery({
    queryKey: ["crm-afs-registry", cpb], queryFn: () => fetchAll(cpb),
    staleTime: 30_000, enabled: !embedded,
  });
  const { data: eligibleBookings = [], isFetching: eligFetching } = useQuery({
    queryKey: ["crm-afs-registry-eligible"],
    queryFn: fetchEligibleBookings,
    enabled: dialogOpen && !embedded,
    staleTime: 0,
  });

  // Embedded mode: the single record for this one booking (or null when the
  // AFS Registry hasn't been started yet).
  const { data: embeddedRow, isLoading: embeddedLoading, refetch: refetchEmbedded } = useQuery({
    queryKey: ["crm-afs-registry-booking", embeddedBookingId],
    queryFn: async () => {
      const r = await fetchWithAuth(`${API}/booking/${embeddedBookingId}`);
      return r.ok ? r.json() : null;
    },
    enabled: embedded,
    staleTime: 15_000,
  });
  const afterChange = () => { refetchEmbedded(); onChanged?.(); };
  const [startingEmbedded, setStartingEmbedded] = useState(false);
  const startEmbedded = async () => {
    if (embeddedBookingId == null) return;
    setStartingEmbedded(true);
    try {
      const res = await fetchWithAuth(API, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ BookingId: embeddedBookingId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast.success(`${data.AfsRegNo} started`);
      qc.invalidateQueries({ queryKey: ["crm-booking-lifecycle"] });
      qc.invalidateQueries({ queryKey: ["crm-dashboard"] });
      afterChange();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally { setStartingEmbedded(false); }
  };

  const startableBookings = eligibleBookings as any[];

  // Status breakdown + "awaiting registration no." count for the KPI strip —
  // computed from the same data already fetched for the table.
  const statusCounts = useMemo(() => {
    const c: Record<string, number> = { Pending: 0, Scheduled: 0, Completed: 0 };
    (rows as any[]).forEach((r: any) => { c[r.Status] = (c[r.Status] || 0) + 1; });
    return c;
  }, [rows]);
  const awaitingRegNo = useMemo(
    () => (rows as any[]).filter((r: any) => r.Status === "Completed" && !r.AfsRegistrationNo).length,
    [rows],
  );
  const filteredRows = useMemo(() => {
    let out = rows as any[];
    if (filterStatus !== "all") out = out.filter((r: any) => r.Status === filterStatus);
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      out = out.filter((r: any) =>
        r.ApplicantName?.toLowerCase().includes(q)
        || r.BookingNo?.toLowerCase().includes(q)
        || r.UnitNo?.toLowerCase().includes(q)
        || r.AfsRegNo?.toLowerCase().includes(q)
        || r.AgreementNo?.toLowerCase().includes(q)
        || r.Mobile?.includes(q)
      );
    }
    return out;
  }, [rows, filterStatus, search]);

  useEffect(() => {
    if (!deepLinkBookingId || dialogOpen) return;
    const existing = (rows as any[]).find((r: any) => String(r.BookingId) === deepLinkBookingId);
    if (existing) { setDetailRow(existing); return; }
    // Open create dialog pre-filled — eligible check happens inside the dialog
    setBookingId(deepLinkBookingId);
    setDialogOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkBookingId, (rows as any[]).length]);

  const handleStart = async () => {
    if (!bookingId) { toast.warning("Booking is required"); return; }
    setSaving(true);
    try {
      const res = await fetchWithAuth(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ BookingId: parseInt(bookingId) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast.success(`${data.AfsRegNo} started`);
      setDialogOpen(false);
      setBookingId("");
      qc.invalidateQueries({ queryKey: ["crm-afs-registry"] });
      qc.invalidateQueries({ queryKey: ["crm-afs-registry-eligible"] });
      qc.invalidateQueries({ queryKey: ["crm-booking-lifecycle"] });
      qc.invalidateQueries({ queryKey: ["crm-dashboard"] });
      qc.invalidateQueries({ queryKey: ["crm-pre-possession-gateway"] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setSaving(false);
    }
  };

  const handleSchedule = async () => {
    if (scheduleId == null || !scheduledDate) { toast.warning("Pick the registry date."); return; }
    setSaving(true);
    try {
      const res = await fetchWithAuth(`${API}/${scheduleId}/schedule`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ScheduledDate: scheduledDate }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      toast.success(`Registry scheduled for ${new Date(scheduledDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`);
      setScheduleId(null);
      setScheduledDate("");
      qc.invalidateQueries({ queryKey: ["crm-afs-registry"] });
      qc.invalidateQueries({ queryKey: ["crm-booking-lifecycle"] });
      qc.invalidateQueries({ queryKey: ["crm-dashboard"] });
      if (embedded) afterChange();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setSaving(false);
    }
  };

  const handleComplete = async () => {
    if (completeId == null) return;
    // Capture bookingId before clearing state so promptNextStep can deep-link
    const completingRow = (rows as any[]).find((r: any) => r.Id === completeId);
    const completingBookingId = completingRow?.BookingId;
    setSaving(true);
    try {
      const res = await fetchWithAuth(`${API}/${completeId}/complete`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ CompletedDate: completedDate }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      setCompleteId(null);
      qc.invalidateQueries({ queryKey: ["crm-afs-registry"] });
      qc.invalidateQueries({ queryKey: ["crm-booking-lifecycle"] });
      qc.invalidateQueries({ queryKey: ["crm-dashboard"] });
      qc.invalidateQueries({ queryKey: ["crm-pre-possession-gateway"] });
      if (embedded) {
        toast.success("Registry completed: now mark the agreement registered above.");
        afterChange();
      } else {
        promptNextStep(
          navigate,
          "Registry completed. Next: Mark Registered on the agreement, with the registration no. and date.",
          completingBookingId != null ? `/crm/agreements?bookingId=${completingBookingId}` : "/crm/agreements",
          "Go to Agreement → Mark Registered",
        );
      }
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setSaving(false);
    }
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard?.writeText(text).then(
      () => toast.success(`${label} copied`),
      () => toast.error("Couldn't copy — copy it manually"),
    );
  };

  const columns: ColumnDef<any, unknown>[] = [
    { accessorKey: "AfsRegNo", header: "AREG No", size: 110,
      cell: (i) => (
        <button onClick={() => setDetailRow(i.row.original)} className="font-heading tabular-nums text-xs font-semibold text-foreground hover:underline">
          {i.getValue() as string}
        </button>
      ) },
    { accessorKey: "ApplicantName", header: "Customer", size: 170,
      cell: (i) => (
        <div onClick={() => setDetailRow(i.row.original)} className="cursor-pointer">
          <div className="font-medium"><ApplicantNames name={i.row.original.ApplicantName} bookingId={i.row.original.BookingId} applicationId={i.row.original.ApplicationId} /></div>
          <div className="text-xs text-muted-foreground">{i.row.original.BookingNo} · {i.row.original.UnitNo}</div>
        </div>
      ) },
    { accessorKey: "AgreementNo", header: "Agreement", size: 110,
      cell: (i) => <span onClick={() => setDetailRow(i.row.original)} className="cursor-pointer text-xs font-heading tabular-nums">{(i.getValue() as string) || "—"}</span> },
    { accessorKey: "AfsRegistrationNo", header: "AFS Reg No", size: 120,
      cell: (i) => <span onClick={() => setDetailRow(i.row.original)} className="cursor-pointer text-xs">{(i.getValue() as string) || "—"}</span> },
    { accessorKey: "ScheduledDate", header: "Scheduled", size: 120,
      cell: (i) => {
        const r = i.row.original;
        const overdue = r.Status === "Scheduled" && isPastDate(r.ScheduledDate);
        return (
          <div onClick={() => setDetailRow(r)} className="cursor-pointer">
            <span className="text-xs text-muted-foreground">{r.ScheduledDate ? String(r.ScheduledDate).slice(0, 10) : "—"}</span>
            {overdue && (
              <div className="flex items-center gap-1 text-[0.625rem] text-destructive mt-0.5">
                <AlertTriangle size={9} /> Appointment date passed
              </div>
            )}
          </div>
        );
      } },
    { accessorKey: "Status", header: "Status", size: 120,
      cell: (i) => <div onClick={() => setDetailRow(i.row.original)} className="cursor-pointer"><StatusBadge status={i.row.original.Status} /></div> },
    { id: "age", header: "Waiting", size: 100, enableSorting: false,
      cell: (i) => {
        const r = i.row.original;
        const d = r.Status === "Pending" ? daysSince(r.CreatedAt) : null;
        return d != null && d >= 7 ? (
          <div onClick={() => setDetailRow(r)} className="cursor-pointer flex items-center gap-1 text-[0.6875rem] text-foreground">
            <Clock size={10} /> {d}d
          </div>
        ) : <span onClick={() => setDetailRow(r)} className="cursor-pointer text-xs text-muted-foreground">—</span>;
      } },
    { id: "actions", header: "Actions", size: 210, enableSorting: false,
      cell: (i) => {
        const r = i.row.original;
        return (
          <div className="flex items-center gap-2">
            {r.Status === "Completed" ? (
              r.AfsRegistrationNo
                ? <span className="flex items-center gap-1 text-xs text-foreground font-medium"><ShieldCheck size={12} /> Registered</span>
                : <span className="flex items-center gap-1 text-xs text-foreground font-medium"><AlertTriangle size={12} /> Enter AFS Reg No</span>
            ) : (
              <>
                {r.Status === CrmStatus.PENDING && (
                  <button onClick={() => { setScheduleId(r.Id); setScheduledDate(""); }}
                    className="flex items-center gap-1 text-xs px-2 py-1 border font-medium text-foreground border-border bg-card">
                    <CalendarClock size={11} /> Schedule
                  </button>
                )}
                {r.Status === "Scheduled" && (
                  <button onClick={() => { setCompleteId(r.Id); setCompletedDate(todayLocal()); }}
                    className="flex items-center gap-1 text-xs px-2 py-1 border font-medium text-foreground border-border bg-card">
                    <CheckCircle2 size={11} /> Mark Completed
                  </button>
                )}
              </>
            )}
            {/* Row click opens this (see data-row-view in main.tsx) */}
            <button type="button" data-row-view onClick={() => setDetailRow(r)} aria-label="View details" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="p-1 hover:bg-muted text-muted-foreground" title="More actions">
                  <MoreHorizontal size={15} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem onClick={() => setDetailRow(r)} className="gap-2">
                   View Details
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => copyToClipboard(r.AfsRegNo, "AREG No.")} className="gap-2">
                  <Copy size={14} className="text-muted-foreground" /> Copy AREG No.
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => navigate(`/crm/bookings?view=${r.BookingId}`)} className="gap-2">
                  <ArrowUpRight size={14} className="text-foreground" /> Go to Booking
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      } },
  ];

  const glassStyle: React.CSSProperties = {
    background: isDark ? "rgba(15,12,3,0.5)" : "rgba(255,255,255,0.72)",
    border: isDark ? "1px solid rgba(14,165,233,0.15)" : "1px solid rgba(14,165,233,0.18)",
    backdropFilter: "blur(16px) saturate(150%)",
    WebkitBackdropFilter: "blur(16px) saturate(150%)",
    boxShadow: isDark
      ? "0 4px 24px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.05)"
      : "0 4px 24px rgba(14,165,233,0.06), inset 0 1px 0 rgba(255,255,255,0.9)",
  };
  const borderColor = isDark ? "rgba(14,165,233,0.15)" : "rgba(14,165,233,0.12)";

  // ── Embedded (Agreement workspace "AFS Registry" tab) ──────────────────────
  if (embedded) {
    const r = embeddedRow;
    return (
      <div className="space-y-4">
        {embeddedLoading ? (
          <div className="p-8 text-center text-sm text-muted-foreground">Loading…</div>
        ) : !r ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center space-y-3">
            <CalendarClock size={24} className="mx-auto text-muted-foreground" />
            <p className="text-sm font-medium text-foreground">Registry not started</p>
            <p className="text-xs text-muted-foreground max-w-sm mx-auto">
              Both parties visit the Sub-Registrar's Office to register the Agreement for Sale (Visit 1). AFS registration fees must be <strong>Confirmed</strong> on the AFS Payment section first.
            </p>
            {canCreate && (
              <button onClick={startEmbedded} disabled={startingEmbedded}
                className={`${KEY_INK} h-8 px-3`}>
                <Plus size={13} /> {startingEmbedded ? "Starting…" : "Start Registry"}
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="px-5 pt-5 pb-4 border-b border-border">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-semibold font-heading tabular-nums text-foreground">{r.AfsRegNo}</span>
                <StatusBadge status={r.Status} />
                <button onClick={() => copyToClipboard(r.AfsRegNo, "AREG No.")} className="text-muted-foreground hover:text-foreground" title="Copy AREG No.">
                  <Copy size={11} />
                </button>
              </div>
              <div className="mt-3"><Timeline row={r} /></div>
            </div>
            <div className="px-5 py-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-border bg-muted/20 px-3 py-2">
                  <p className="text-[0.625rem] text-muted-foreground">Agreement No</p>
                  <p className="font-heading tabular-nums font-medium mt-0.5">{r.AgreementNo || "—"}</p>
                </div>
                <div className="rounded-lg border border-border bg-muted/20 px-3 py-2">
                  <p className="text-[0.625rem] text-muted-foreground">Agreement registration no.</p>
                  <p className="font-heading tabular-nums font-medium mt-0.5">{r.AfsRegistrationNo || "—"}</p>
                </div>
              </div>
              {canEdit && r.Status === "Pending" && (
                <button onClick={() => { setScheduleId(r.Id); setScheduledDate(""); }}
                  className={`${KEY_INK} h-8 px-3`}>
                  <CalendarClock size={12} /> Schedule Appointment
                </button>
              )}
              {canEdit && r.Status === "Scheduled" && (
                <button onClick={() => { setCompleteId(r.Id); setCompletedDate(todayLocal()); }}
                  className={`${KEY_INK} h-9 px-3 w-full`}>
                  <CheckCircle2 size={12} /> Mark Completed
                </button>
              )}
              {r.Status === "Completed" && (
                r.AfsRegistrationNo ? (
                  <div className="rounded-xl flex items-center gap-2 text-sm text-emerald-300 [[data-theme]_&]:text-emerald-700 bg-emerald-500/10 border border-emerald-500/30 px-4 py-3">
                    <ShieldCheck size={16} className="shrink-0" /> AFS registered — details recorded on the Agreement.
                  </div>
                ) : (
                  <div className="rounded-xl flex items-start gap-2.5 text-sm text-amber-300 [[data-theme]_&]:text-amber-700 bg-amber-500/10 border border-amber-500/30 px-4 py-3">
                    <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                    <span>Registry complete. Now click <strong>Mark Registered</strong> in the Legal Work section or action banner above to enter the registration no. and date from the Sub-Registrar receipt.</span>
                  </div>
                )
              )}
              {r.Remarks && <p className="text-[0.6875rem] text-muted-foreground italic">&ldquo;{r.Remarks}&rdquo;</p>}
            </div>
          </div>
        )}

        {/* Schedule dialog */}
        <Dialog open={scheduleId != null} onOpenChange={(o) => !o && setScheduleId(null)}>
          <DialogContent className="max-w-xs p-0 gap-0 overflow-hidden">
            <DialogHeader className="px-5 py-4 border-b border-border bg-muted/20">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 shrink-0 bg-emerald-500/5 border border-border flex items-center justify-center">
                  <CalendarClock size={16} className="text-foreground" />
                </div>
                <DialogTitle className="font-heading text-base">Schedule Registry</DialogTitle>
              </div>
            </DialogHeader>
            <div className="px-5 py-4">
              <label className="text-xs font-medium text-muted-foreground block mb-1">Appointment Date *</label>
              <DateInput value={scheduledDate} onChange={(e) => setScheduledDate(e.target.value)}
                className="w-full text-sm border border-border px-3 py-2 bg-background focus:outline-none focus:ring-1 focus:border-primary" />
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t border-border bg-muted/10">
              <button onClick={() => setScheduleId(null)}
                className="px-3 py-1.5 text-sm border border-border text-muted-foreground hover:bg-muted font-medium">Cancel</button>
              <button onClick={handleSchedule}
                className={`${KEY_INK} h-8 px-3`}>Save</button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Complete dialog */}
        <Dialog open={completeId != null} onOpenChange={(o) => !o && setCompleteId(null)}>
          <DialogContent className="max-w-xs p-0 gap-0 overflow-hidden">
            <DialogHeader className="px-5 py-4 border-b border-border bg-muted/20">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 shrink-0 bg-emerald-500/5 border border-border flex items-center justify-center">
                  <CheckCircle2 size={16} className="text-foreground" />
                </div>
                <DialogTitle className="font-heading text-base">Mark Registry Completed</DialogTitle>
              </div>
            </DialogHeader>
            <div className="px-5 py-4">
              <label className="text-xs font-medium text-muted-foreground block mb-1">Completed Date</label>
              <DateInput value={completedDate} onChange={(e) => setCompletedDate(e.target.value)}
                className="w-full text-sm border border-border px-3 py-2 bg-background focus:outline-none focus:ring-1 focus:border-primary" />
              <p className="text-[0.6875rem] text-muted-foreground mt-2">
                After confirming, switch to the Agreement tab and Mark as Registered.
              </p>
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t border-border bg-muted/10">
              <button onClick={() => setCompleteId(null)}
                className="px-3 py-1.5 text-sm border border-border text-muted-foreground hover:bg-muted font-medium">Cancel</button>
              <button onClick={handleComplete}
                className="px-4 py-1.5 text-sm bg-primary text-primary-foreground font-semibold hover:bg-primary/90 rounded-md transition-colors">Confirm Completed</button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  return (
    <>
      <Breadcrumbs items={[{ label: "Dashboard" }, { label: "CRM" }, { label: "Legal" }, { label: "Agreement Registration Visit" }]} />
      <CrmShell
        title="Agreement Registration — Sub-Registrar Visit 1"
        subtitle="Both parties appear at the Sub-Registrar's Office to officially register the Agreement for Sale — requires registration fees to be confirmed first"
        action={
          <div className="flex items-center gap-3">
            <RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />
            {canCreate && (
              <button onClick={() => setDialogOpen(true)}
                className={`${KEY_INK} h-8 px-3`}>
                <Plus size={14} /> Start AFS Registry
              </button>
            )}
          </div>
        }
      >
        {/* KPI summary strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
          <StatCard label="Total Trackers" value={(rows as any[]).length} icon={CalendarClock} tint="bg-muted text-foreground" />
          <StatCard label="Pending" value={statusCounts.Pending || 0} icon={Clock} tint="bg-[#ffe2021a] text-amber-600 dark:text-amber-400" />
          <StatCard label="Scheduled" value={statusCounts.Scheduled || 0} icon={CalendarClock} tint="bg-emerald-500/5 text-foreground" />
          <StatCard label="Completed" value={statusCounts.Completed || 0} sub={awaitingRegNo > 0 ? `${awaitingRegNo} awaiting Reg No.` : undefined} icon={CheckCircle2} tint="bg-emerald-500/5 text-foreground" />
        </div>

        {/* Search + status filter + table live in one continuous glass card,
            same convention as CrmBooking.tsx / CrmAfsQueryPayment.tsx. */}
        <div className="overflow-hidden" style={glassStyle}>
          <div className="flex gap-3 flex-wrap items-center px-3.5 py-3 border-b" style={{ borderColor }}>
            <div className="relative flex-1 min-w-48">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input value={search} onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, AREG no, booking, unit…"
                className="w-full pl-8 pr-3 py-2 text-sm border border-border bg-background focus:outline-none focus:ring-1 focus:border-primary" />
            </div>
            <CrmCompanyProjectBlockFilter value={cpb} onChange={setCpb} />
            <div className="flex items-center gap-2 flex-wrap">
              {(["all", "Pending", "Scheduled", "Completed"] as const).map((s) => {
                const label = s === "all" ? "All" : s;
                const count = s === "all" ? (rows as any[]).length : statusCounts[s] || 0;
                const active = filterStatus === s;
                return (
                  <button
                    key={s}
                    onClick={() => setFilterStatus(s)}
                    className={cn(
                      "flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border transition-colors",
                      active ? "bg-primary text-primary-foreground border-primary" : "bg-background border-border text-muted-foreground hover:bg-muted",
                    )}
                  >
                    {label}
                    <span className={cn("px-1.5 py-0.5 text-[0.625rem] font-mono", active ? "bg-white/20" : "bg-muted")}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <DataTable
            data={filteredRows}
            columns={columns}
            searchable={false}
            loading={isLoading}
            emptyMessage={
              filterStatus === "all" && !search
                ? "No AFS Registry trackers yet. Click 'Start AFS Registry' once a booking's AFS Query Payment is Confirmed."
                : `No records match${filterStatus !== "all" ? ` status "${filterStatus}"` : ""}${search ? ` and search "${search}"` : ""}.`
            }
            className="border-0"
          />
        </div>

        {/* Start dialog */}
        <Dialog open={dialogOpen} onOpenChange={(o) => { if (!o) { setDialogOpen(false); setBookingId(""); } }}>
          <DialogContent className="max-w-sm p-0 gap-0 overflow-hidden">
            <DialogHeader className="px-5 py-4 border-b border-border bg-muted/20">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 shrink-0 bg-card border border-border flex items-center justify-center">
                  <CalendarClock size={16} className="text-foreground" />
                </div>
                <div>
                  <DialogTitle className="font-heading text-base">Start AFS Registry</DialogTitle>
                  <p className="text-[0.6875rem] text-muted-foreground mt-0.5">Requires AFS Query Payment to be Confirmed for this booking first.</p>
                </div>
              </div>
            </DialogHeader>
            <div className="px-5 py-4">
              <label className="text-xs font-semibold text-foreground block mb-1.5">Booking <span className="text-destructive">*</span></label>
              {eligFetching ? (
                <p className="text-xs text-muted-foreground flex items-center gap-1.5"><Clock size={12} className="animate-spin" /> Loading eligible bookings…</p>
              ) : startableBookings.length === 0 ? (
                <div className="text-xs bg-card border border-border px-3 py-2.5 space-y-1.5">
                  <p className="font-semibold text-foreground">No eligible bookings</p>
                  <p className="text-foreground">To start an AFS Registry visit, the booking's AFS Query Payment must be <strong>Confirmed</strong> first.</p>
                  <button onClick={() => { setDialogOpen(false); navigate("/crm/afs-query-payment"); }}
                    className="flex items-center gap-1 text-foreground hover:underline pt-0.5">
                    Go to AFS Query Payment <ChevronRight size={11} />
                  </button>
                </div>
              ) : (
                <SearchableNativeSelect value={bookingId} onChange={(e) => setBookingId(e.target.value)}
                  className="w-full text-sm border border-border px-3 py-2 bg-background focus:outline-none focus:ring-1 focus:border-primary">
                  <option value="">Select booking</option>
                  {startableBookings.map((b: any) => (
                    <option key={b.Id} value={String(b.Id)}>{b.BookingNo} · {b.ApplicantName} ({b.UnitNo})</option>
                  ))}
                </SearchableNativeSelect>
              )}
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t border-border bg-muted/10">
              <button onClick={() => { setDialogOpen(false); setBookingId(""); }}
                className="px-3 py-1.5 text-sm border border-border text-muted-foreground hover:bg-muted font-medium">Cancel</button>
              <button onClick={handleStart} disabled={saving || !bookingId}
                className={`${KEY_INK} h-8 px-3`}>
                {saving ? "Starting…" : "Start"}
              </button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Schedule dialog */}
        <Dialog open={scheduleId != null} onOpenChange={(o) => !o && setScheduleId(null)}>
          <DialogContent className="max-w-xs p-0 gap-0 overflow-hidden">
            <DialogHeader className="px-5 py-4 border-b border-border bg-muted/20">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 shrink-0 bg-emerald-500/5 border border-border flex items-center justify-center">
                  <CalendarClock size={16} className="text-foreground" />
                </div>
                <DialogTitle className="font-heading text-base">Schedule Registry</DialogTitle>
              </div>
            </DialogHeader>
            <div className="px-5 py-4">
              <label className="text-xs font-medium text-muted-foreground block mb-1">Appointment Date *</label>
              <DateInput value={scheduledDate} onChange={(e) => setScheduledDate(e.target.value)}
                className="w-full text-sm border border-border px-3 py-2 bg-background focus:outline-none focus:ring-1 focus:border-primary" />
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t border-border bg-muted/10">
              <button onClick={() => setScheduleId(null)}
                className="px-3 py-1.5 text-sm border border-border text-muted-foreground hover:bg-muted font-medium">Cancel</button>
              <button onClick={handleSchedule}
                className={`${KEY_INK} h-8 px-3`}>Save</button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Complete dialog */}
        <Dialog open={completeId != null} onOpenChange={(o) => !o && setCompleteId(null)}>
          <DialogContent className="max-w-xs p-0 gap-0 overflow-hidden">
            <DialogHeader className="px-5 py-4 border-b border-border bg-muted/20">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 shrink-0 bg-emerald-500/5 border border-border flex items-center justify-center">
                  <CheckCircle2 size={16} className="text-foreground" />
                </div>
                <DialogTitle className="font-heading text-base">Mark Registry Completed</DialogTitle>
              </div>
            </DialogHeader>
            <div className="px-5 py-4">
              <label className="text-xs font-medium text-muted-foreground block mb-1">Completed Date</label>
              <DateInput value={completedDate} onChange={(e) => setCompletedDate(e.target.value)}
                className="w-full text-sm border border-border px-3 py-2 bg-background focus:outline-none focus:ring-1 focus:border-primary" />
              <p className="text-[0.6875rem] text-muted-foreground mt-2">
                After confirming, enter the AFS Registration No on the Agreement record (Mark Registered).
              </p>
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t border-border bg-muted/10">
              <button onClick={() => setCompleteId(null)}
                className="px-3 py-1.5 text-sm border border-border text-muted-foreground hover:bg-muted font-medium">Cancel</button>
              <button onClick={handleComplete}
                className="px-4 py-1.5 text-sm bg-primary text-primary-foreground font-semibold hover:bg-primary/90 rounded-md transition-colors">Confirm Completed</button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Detail dialog — read-only, built entirely from the row data the
            list endpoint already returns (there is no GET /:id route on
            this router), so opening it costs no extra request. */}
        <Dialog open={!!detailRow} onOpenChange={(o) => !o && setDetailRow(null)}>
          <DialogContent className="max-w-md p-0 gap-0 overflow-hidden">
            <DialogTitle className="sr-only">{detailRow ? `${detailRow.AfsRegNo} — AFS Registry` : "AFS Registry"}</DialogTitle>
            <DialogDescription className="sr-only">{detailRow ? `${detailRow.ApplicantName} · ${detailRow.BookingNo}` : "Record detail"}</DialogDescription>
            {detailRow && (
              <>
                <div className="px-5 pt-5 pb-4 border-b border-border">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 bg-card flex items-center justify-center shrink-0 mt-0.5">
                      <CalendarClock size={16} className="text-foreground" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold font-heading tabular-nums text-foreground">{detailRow.AfsRegNo}</span>
                        <StatusBadge status={detailRow.Status} />
                        <button onClick={() => copyToClipboard(detailRow.AfsRegNo, "AREG No.")} className="text-muted-foreground hover:text-foreground" title="Copy AREG No.">
                          <Copy size={11} />
                        </button>
                      </div>
                      <p className="text-[0.6875rem] text-muted-foreground mt-0.5 truncate"><ApplicantNames name={detailRow.ApplicantName} bookingId={detailRow.BookingId} applicationId={detailRow.ApplicationId} /> · {detailRow.BookingNo} · {detailRow.UnitNo}</p>
                    </div>
                    <DialogClose asChild>
                      <button className="shrink-0 p-1 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors">
                        <X size={14} />
                      </button>
                    </DialogClose>
                  </div>
                  <div className="mt-3"><Timeline row={detailRow} /></div>
                </div>

                <div className="px-5 py-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="border border-border px-3 py-2">
                      <p className="text-[0.625rem] text-muted-foreground">Agreement No</p>
                      <p className="font-heading tabular-nums font-medium mt-0.5">{detailRow.AgreementNo || "—"}</p>
                    </div>
                    <div className="border border-border px-3 py-2">
                      <p className="text-[0.625rem] text-muted-foreground">Agreement registration no.</p>
                      <p className="font-heading tabular-nums font-medium mt-0.5">{detailRow.AfsRegistrationNo || "—"}</p>
                    </div>
                  </div>

                  {detailRow.Status === "Completed" && (
                    detailRow.AfsRegistrationNo ? (
                      <div className="flex items-center gap-2 text-sm text-foreground bg-card border border-border px-4 py-3">
                        <ShieldCheck size={16} className="shrink-0" /> AFS registered — details recorded on the Agreement.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex items-start gap-2 text-sm text-foreground bg-card border border-border px-4 py-3">
                          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                          <span>Registry visit complete. Now open the Agreement and click <strong>Mark as Registered</strong> — enter the AFS Registration No and date from the Sub-Registrar receipt.</span>
                        </div>
                        <button
                          onClick={() => { setDetailRow(null); navigate(`/crm/agreements?bookingId=${detailRow.BookingId}`); }}
                          className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90 rounded-md transition-colors">
                          <ChevronRight size={12} /> Go to Agreement → Mark as Registered
                        </button>
                      </div>
                    )
                  )}

                  {detailRow.Status === "Pending" && (
                    <button onClick={() => { setDetailRow(null); setScheduleId(detailRow.Id); setScheduledDate(""); }}
                      className={`${KEY_INK} h-8 px-3`}>
                      <CalendarClock size={12} /> Schedule Appointment
                    </button>
                  )}
                  {detailRow.Status === "Scheduled" && (
                    <button onClick={() => { setDetailRow(null); setCompleteId(detailRow.Id); setCompletedDate(todayLocal()); }}
                      className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90 rounded-md transition-colors">
                      <CheckCircle2 size={12} /> Mark Completed
                    </button>
                  )}

                  {detailRow.Remarks && (
                    <p className="text-[0.6875rem] text-muted-foreground italic">&ldquo;{detailRow.Remarks}&rdquo;</p>
                  )}
                </div>

                <div className="px-5 py-3 border-t border-border bg-muted/20 flex items-center justify-between">
                  <button onClick={() => navigate(`/crm/bookings?view=${detailRow.BookingId}`)}
                    className="flex items-center gap-1 text-xs font-medium text-foreground hover:underline">
                    Go to Booking <ChevronRight size={12} />
                  </button>
                  <button onClick={() => setDetailRow(null)} className="px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted transition-colors">Close</button>
                </div>
              </>
            )}
          </DialogContent>
        </Dialog>
      </CrmShell>
    </>
  );
};

export default CrmAfsRegistry;