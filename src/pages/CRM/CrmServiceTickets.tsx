import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Star,
} from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { ApplicantNames } from "@/components/crm/ApplicantNames";
import { CrmCompanyProjectBlockFilter, type CrmCompanyProjectBlockValue } from "@/components/crm/CrmCompanyProjectBlockFilter";
import {
  CrmGrid,
  CrmRowMenu,
  GridColumnChooser,
  GridSearch,
  GridStatusPill,
  GridTabs,
  exportGrid,
  useGridPrefs,
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GRID_INPUT,
  GRID_LABEL,
  type GridCol,
} from "@/components/crm/CrmDataTable";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CrmStatus } from "@/constants/crmStatuses";
import type { CrmSort } from "@/hooks/useCrmListState";
import { usePageRights } from "@/hooks/usePageRights";
import { useSearchAsYouType } from "@/hooks/useSearchAsYouType";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { fmtIstIso } from "@/lib/istTime";
import { translateError } from "@/lib/translateError";
import { cn } from "@/lib/utils";
import { BAND_DOT, CollectionBar, MoneyBand, personName } from "./payments/parts";

const API = "/api/crm/service-tickets";
const SA_LEADS_API = "/api/sa/leads";

const CATEGORIES = ["Warranty", "Complaint", "ServiceRequest", "SocietyIssue", "Legal", "Modification", "Other"];
const PRIORITIES = ["Low", "Normal", "High", "Urgent"];
const STATUSES = ["Open", "Assigned", "InProgress", "Resolved", "Closed", "Reopened"];

const words = (s: string) => s.replace(/([A-Z])/g, " $1").trim();

const EMPTY_FORM = {
  BookingId: "",
  Category: "Complaint",
  Priority: "Normal",
  Subject: "",
  Description: "",
  AssignedTo: "",
};

interface TicketRow {
  Id: number;
  TicketNo: string;
  BookingId: number;
  ApplicationId?: number | null;
  BookingNo: string;
  ProjectName?: string | null;
  UnitNo?: string | null;
  ApplicantName: string;
  Mobile?: string | null;
  Category: string;
  Priority: string;
  Subject: string;
  Description?: string | null;
  Status: string;
  AssignedTo?: number | null;
  AssigneeName?: string | null;
  SlaDueDate?: string | null;
  ResolvedAt?: string | null;
  ResolutionNotes?: string | null;
  CustomerRating?: number | null;
  CustomerFeedback?: string | null;
  RaisedByCustomer?: boolean | number;
  CreatedAt?: string | null;
}

interface TicketListFilters {
  search: string;
  status: string;
  companyId: string;
  projectId: string;
  blockId: string;
}

async function fetchTicketsList(
  filters: TicketListFilters,
  page: number,
  pageSize: number,
  sort: CrmSort,
): Promise<{ rows: TicketRow[]; total: number; statusCounts: Record<string, number> }> {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
    sortKey: sort.key,
    sortDir: sort.dir,
  });
  if (filters.search) params.set("search", filters.search);
  if (filters.status) params.set("status", filters.status);
  if (filters.companyId) params.set("companyId", filters.companyId);
  if (filters.projectId) params.set("projectId", filters.projectId);
  if (filters.blockId) params.set("blockId", filters.blockId);
  const r = await fetchWithAuth(`${API}?${params}`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || `Could not load the tickets (${r.status}).`);
  return { rows: data.rows || [], total: data.total || 0, statusCounts: data.statusCounts || {} };
}

async function fetchBookings(): Promise<any[]> {
  try {
    const r = await fetchWithAuth(`${API}/bookings`);
    return r.ok ? r.json() : [];
  } catch {
    return [];
  }
}

async function fetchUsers(): Promise<{ value: string; label: string }[]> {
  try {
    const r = await fetchWithAuth(`${SA_LEADS_API}/users`);
    if (!r.ok) return [];
    const d: any[] = await r.json();
    return d.map((u) => ({ value: String(u.Id), label: u.Name }));
  } catch {
    return [];
  }
}

function TicketStatusPill({ status }: { status: string }) {
  if (status === "Resolved") return <GridStatusPill status="Completed" label="Resolved" />;
  if (status === "Closed") return <GridStatusPill status="Draft" label="Closed" />;
  if (status === "Reopened") return <GridStatusPill status="Cancelled" label="Reopened" />;
  if (status === "InProgress") return <GridStatusPill status="Sent" label="In Progress" />;
  if (status === "Assigned") return <GridStatusPill status="Approved" label="Assigned" />;
  return <GridStatusPill status="Pending" label={words(status)} />;
}

function PriorityBadge({ priority }: { priority: string }) {
  const cls =
    priority === "Urgent"
      ? "bg-destructive/15 text-destructive border-destructive/30"
      : priority === "High"
        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
        : priority === "Normal"
          ? "bg-primary/10 text-primary border-primary/20"
          : "bg-muted text-muted-foreground border-border";
  return (
    <span className={cn("inline-flex items-center px-2 py-0.5 rounded-full text-[0.6875rem] font-semibold border", cls)}>
      {priority}
    </span>
  );
}

const CrmServiceTickets: React.FC = () => {
  const rights = usePageRights("crm-service-tickets");
  const qc = useQueryClient();
  const navigate = useNavigate();

  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [cpb, setCpb] = useState<CrmCompanyProjectBlockValue>({ companyId: "", projectId: "", blockId: "" });
  const [sort, setSort] = useState<CrmSort>({ key: "CreatedAt", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [saving, setSaving] = useState(false);
  const [detailRow, setDetailRow] = useState<TicketRow | null>(null);
  const [resolveFor, setResolveFor] = useState<TicketRow | null>(null);
  const [resolveNotes, setResolveNotes] = useState("");
  const [reopenFor, setReopenFor] = useState<TicketRow | null>(null);
  const [reopenReason, setReopenReason] = useState("");
  const [busyIds, setBusyIds] = useState<Set<number>>(new Set());

  function updateFilter<T>(setter: (v: T) => void) {
    return (v: T) => {
      setter(v);
      setPage(1);
    };
  }
  useSearchAsYouType(searchInput, (v) => updateFilter(setSearch)(v));

  const listFilters: TicketListFilters = useMemo(
    () => ({ search, status: statusFilter, companyId: cpb.companyId, projectId: cpb.projectId, blockId: cpb.blockId }),
    [search, statusFilter, cpb],
  );

  const { data: listResult, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ["crm-service-tickets", listFilters, page, pageSize, sort],
    queryFn: () => fetchTicketsList(listFilters, page, pageSize, sort),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });

  const tickets = listResult?.rows ?? [];
  const total = listResult?.total ?? 0;
  const counts = listResult?.statusCounts ?? {};
  const allCount = STATUSES.reduce((s, k) => s + (counts[k] ?? 0), 0);
  const resolvedClosedCount = (counts.Resolved ?? 0) + (counts.Closed ?? 0);
  const resolvedPct = allCount > 0 ? Math.round((resolvedClosedCount / allCount) * 100) : 0;

  const { data: bookings = [] } = useQuery({
    queryKey: ["crm-service-ticket-bookings"],
    queryFn: fetchBookings,
    staleTime: 5 * 60_000,
    enabled: dialogOpen,
  });
  const { data: users = [] } = useQuery({
    queryKey: ["sa-users"],
    queryFn: fetchUsers,
    staleTime: 5 * 60_000,
    enabled: rights.canEdit || rights.canCreate,
  });

  const changed = () => {
    qc.invalidateQueries({ queryKey: ["crm-service-tickets"] });
    qc.invalidateQueries({ queryKey: ["crm-dashboard"] });
  };

  const handleCreate = async () => {
    if (!form.BookingId || !form.Subject.trim()) {
      toast.warning("Booking and Subject are required");
      return;
    }
    setSaving(true);
    try {
      const res = await fetchWithAuth(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, BookingId: parseInt(form.BookingId, 10), AssignedTo: form.AssignedTo || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error);
      toast.success(`Ticket ${data.TicketNo} raised`);
      setDialogOpen(false);
      setForm({ ...EMPTY_FORM });
      changed();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setSaving(false);
    }
  };

  const runAction = async (id: number, action: string, body?: object): Promise<boolean> => {
    if (busyIds.has(id)) return false;
    setBusyIds((s) => new Set(s).add(id));
    try {
      const res = await fetchWithAuth(`${API}/${id}/${action}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error);
      toast.success(`Ticket ${data.status ?? "updated"}`);
      changed();
      return true;
    } catch (e: any) {
      toast.error(translateError(e.message));
      return false;
    } finally {
      setBusyIds((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
    }
  };

  const handleAssign = async (id: number, userId: string) => {
    if (!userId) return;
    try {
      const res = await fetchWithAuth(`${API}/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ AssignedTo: parseInt(userId, 10) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error);
      toast.success("Ticket assigned");
      changed();
    } catch (e: any) {
      toast.error(translateError(e.message));
    }
  };

  const handleResolveConfirm = async () => {
    if (!resolveFor || !resolveNotes.trim()) {
      toast.warning("Resolution notes are required");
      return;
    }
    setSaving(true);
    try {
      if (await runAction(resolveFor.Id, "resolve", { ResolutionNotes: resolveNotes.trim() })) {
        setResolveFor(null);
        setDetailRow(null);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleReopenConfirm = async () => {
    if (!reopenFor || !reopenReason.trim()) {
      toast.warning("Reason for reopening is required");
      return;
    }
    setSaving(true);
    try {
      if (await runAction(reopenFor.Id, "reopen", { Reason: reopenReason.trim() })) {
        setReopenFor(null);
        setDetailRow(null);
      }
    } finally {
      setSaving(false);
    }
  };

  const isOverdue = (t: TicketRow) =>
    Boolean(t.SlaDueDate && new Date(t.SlaDueDate) < new Date() && !["Resolved", "Closed"].includes(t.Status));

  const toggleSort = (key: string) => {
    setPage(1);
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const assignSelect = (t: TicketRow, placeholder: string) => (
    <SearchableNativeSelect
      defaultValue=""
      onChange={(e) => handleAssign(t.Id, e.target.value)}
      className={cn(GRID_INPUT, "h-7 max-w-[9.5rem] text-xs px-2")}
    >
      <option value="" disabled>{placeholder}</option>
      {users.map((u) => (
        <option key={u.value} value={u.value}>{u.label}</option>
      ))}
    </SearchableNativeSelect>
  );

  const columns: GridCol<TicketRow>[] = useMemo(
    () => [
      {
        id: "ticket",
        label: "Ticket",
        sortKey: "TicketNo",
        csv: (t) => t.TicketNo,
        cell: (t) => (
          <div>
            <div className="font-mono text-xs font-semibold text-foreground">{t.TicketNo}</div>
            {t.RaisedByCustomer && (
              <div className="mt-0.5 text-[0.6875rem] font-medium text-primary">Customer portal</div>
            )}
          </div>
        ),
      },
      {
        id: "customer",
        label: "Customer",
        sortKey: "ApplicantName",
        csv: (t) => `${personName(t.ApplicantName)} (${t.BookingNo})`,
        cell: (t) => (
          <div>
            <div className="font-medium text-foreground">
              <ApplicantNames
                name={personName(t.ApplicantName)}
                bookingId={t.BookingId}
                applicationId={t.ApplicationId ?? undefined}
              />
            </div>
            <div className="mt-0.5 text-[0.6875rem] text-muted-foreground tabular-nums">
              {t.BookingNo}
              {t.UnitNo ? ` · ${t.UnitNo}` : ""}
            </div>
          </div>
        ),
      },
      {
        id: "subject",
        label: "Subject",
        sortKey: "Category",
        csv: (t) => `${t.Subject} (${words(t.Category)})`,
        cell: (t) => (
          <div className="max-w-xs">
            <div className="font-medium text-foreground line-clamp-2">{t.Subject}</div>
            {t.Category && <div className="mt-0.5 text-[0.6875rem] text-muted-foreground">{words(t.Category)}</div>}
          </div>
        ),
      },
      {
        id: "priority",
        label: "Priority",
        sortKey: "Priority",
        csv: (t) => t.Priority,
        cell: (t) => <PriorityBadge priority={t.Priority} />,
      },
      {
        id: "assignee",
        label: "Assigned to",
        csv: (t) => t.AssigneeName || "Unassigned",
        cell: (t) => <span className={t.AssigneeName ? "text-foreground" : "text-muted-foreground"}>{t.AssigneeName || "—"}</span>,
      },
      {
        id: "sla",
        label: "SLA Due",
        sortKey: "SlaDueDate",
        csv: (t) => (t.SlaDueDate ? fmtIstIso(t.SlaDueDate) : ""),
        cell: (t) => {
          const overdue = isOverdue(t);
          return (
            <div>
              <div className={cn("text-xs tabular-nums whitespace-nowrap", overdue ? "text-destructive font-semibold" : "text-muted-foreground")}>
                {t.SlaDueDate ? fmtIstIso(t.SlaDueDate) : "—"}
              </div>
              {overdue && <div className="mt-0.5 text-[0.6875rem] font-semibold text-destructive">Past SLA</div>}
            </div>
          );
        },
      },
      {
        id: "status",
        label: "Status",
        sortKey: "Status",
        csv: (t) => words(t.Status),
        cell: (t) => (
          <div>
            <TicketStatusPill status={t.Status} />
            {t.CustomerRating ? (
              <div className="mt-1 inline-flex items-center gap-0.5 text-xs font-medium tabular-nums text-amber-600 dark:text-amber-400" title="Customer rating">
                <Star size={11} fill="currentColor" /> {t.CustomerRating}/5
              </div>
            ) : null}
          </div>
        ),
      },
      {
        id: "actions",
        label: "",
        locked: true,
        align: "right",
        cell: (t) => (
          <div className="inline-flex items-center gap-1.5 flex-wrap justify-end" onClick={(e) => e.stopPropagation()}>
            {rights.canEdit && t.Status === CrmStatus.OPEN && assignSelect(t, "Assign to…")}
            {rights.canEdit && t.Status === "Assigned" && (
              <>
                <button
                  type="button"
                  onClick={() => runAction(t.Id, "mark-in-progress")}
                  disabled={busyIds.has(t.Id)}
                  className={cn(GRID_BTN_BRAND, "h-7 px-2.5 text-xs")}
                >
                  Start
                </button>
                {assignSelect(t, "Reassign…")}
              </>
            )}
            {rights.canEdit && t.Status === CrmStatus.IN_PROGRESS && assignSelect(t, "Reassign…")}
            {rights.canEdit && ["Assigned", "InProgress", "Reopened"].includes(t.Status) && (
              <button
                type="button"
                onClick={() => {
                  setResolveFor(t);
                  setResolveNotes("");
                }}
                className={cn(GRID_BTN_BRAND, "h-7 px-2.5 text-xs")}
              >
                Resolve
              </button>
            )}
            {rights.canEdit && t.Status === CrmStatus.RESOLVED && (
              <button
                type="button"
                onClick={() => runAction(t.Id, "close")}
                disabled={busyIds.has(t.Id)}
                className={cn(GRID_BTN, "h-7 px-2.5 text-xs")}
              >
                Close
              </button>
            )}
            <CrmRowMenu
              items={[
                { label: "View Details", icon: Clock, onClick: () => setDetailRow(t) },
                ...(rights.canEdit && t.Status === "Reopened"
                  ? [{ label: "Start work", icon: Play, onClick: () => runAction(t.Id, "mark-in-progress") }]
                  : []),
                ...(rights.canEdit && (t.Status === CrmStatus.RESOLVED || t.Status === CrmStatus.CLOSED)
                  ? [
                      {
                        label: "Reopen ticket",
                        icon: RotateCcw,
                        onClick: () => {
                          setReopenFor(t);
                          setReopenReason("");
                        },
                      },
                    ]
                  : []),
                {
                  label: "Open Booking",
                  icon: ExternalLink,
                  onClick: () => navigate(`/crm/bookings?bookingId=${t.BookingId}`),
                },
              ]}
            />
          </div>
        ),
      },
    ],
    [busyIds, navigate, rights.canEdit, users],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-service-tickets", columns);

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
      <Breadcrumbs items={[{ label: "CRM" }, { label: "Service Tickets" }]} />

      <MoneyBand
        eyebrow="CRM · After-sales"
        title="Service Tickets"
        sub="Warranty claims, complaints and service requests from owners: assigned, worked, resolved against their SLA, and closed or reopened."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => refetch()} disabled={isFetching} className={GRID_BTN} aria-label="Refresh tickets">
              <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} /> Refresh
            </button>
            {rights.canCreate && (
              <button type="button" onClick={() => setDialogOpen(true)} className={GRID_BTN_BRAND}>
                <Plus size={13} /> Raise ticket
              </button>
            )}
          </div>
        }
        lead={allCount > 0 ? `${resolvedPct}%` : "0"}
        leadNote={
          allCount > 0
            ? `${resolvedClosedCount} of ${allCount} tickets resolved or closed`
            : "No service tickets raised yet"
        }
        bar={
          <CollectionBar
            onDark
            due={allCount || 1}
            collected={resolvedClosedCount}
            finance={(counts.Assigned ?? 0) + (counts.InProgress ?? 0)}
            recorded={(counts.Open ?? 0) + (counts.Reopened ?? 0)}
            overdue={counts.Overdue ?? 0}
          />
        }
        figures={[
          {
            label: "Open",
            value: isLoading ? "…" : String((counts.Open ?? 0) + (counts.Reopened ?? 0)),
            note: `${counts.Reopened ?? 0} reopened`,
            dot: BAND_DOT.recorded,
          },
          {
            label: "Being worked",
            value: isLoading ? "…" : String((counts.Assigned ?? 0) + (counts.InProgress ?? 0)),
            note: `${counts.InProgress ?? 0} in progress`,
            dot: BAND_DOT.finance,
          },
          {
            label: "Past SLA",
            value: isLoading ? "…" : String(counts.Overdue ?? 0),
            note: "Not resolved in time",
            dot: BAND_DOT.overdue,
            alert: (counts.Overdue ?? 0) > 0,
          },
          {
            label: "Resolved",
            value: isLoading ? "…" : String(counts.Resolved ?? 0),
            note: `${counts.Closed ?? 0} closed`,
            dot: BAND_DOT.collected,
          },
        ]}
      />

      <div className={GRID_CARD}>
        <GridTabs
          label="Ticket status"
          active={statusFilter}
          onChange={updateFilter(setStatusFilter)}
          tabs={(["", ...STATUSES, "Overdue"] as const).map((s) => ({
            key: s,
            label: s === "" ? "All" : s === "Overdue" ? "Past SLA" : words(s),
            count: s === "" ? allCount : counts[s] ?? 0,
          }))}
        />

        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center gap-2.5">
          <GridSearch value={searchInput} onChange={setSearchInput} placeholder="Search ticket, customer, subject…" />
          <CrmCompanyProjectBlockFilter value={cpb} onChange={updateFilter(setCpb)} />
          <div className="ml-auto flex items-center gap-2">
            <GridColumnChooser cols={columns} prefs={prefs} onChange={setPrefs} />
            <button
              type="button"
              onClick={() => exportGrid(tickets, columns, "crm-service-tickets.csv")}
              disabled={!tickets.length}
              className={GRID_BTN}
            >
              <Download size={13} /> Export
            </button>
          </div>
        </div>

        <CrmGrid
          cols={columns}
          prefs={prefs}
          onPrefs={setPrefs}
          rows={tickets}
          rowKey={(t) => t.Id}
          loading={isLoading}
          fetching={isFetching}
          error={isError ? (error as Error)?.message || "Could not load tickets" : null}
          onRetry={() => refetch()}
          sort={sort}
          onSort={toggleSort}
          onRowClick={(t) => setDetailRow(t)}
          activeKey={detailRow?.Id ?? null}
          page={page}
          pageSize={pageSize}
          total={total}
          onPage={setPage}
          onPageSize={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          empty={search || statusFilter || cpb.projectId ? "No ticket matches." : "No service tickets yet."}
          mobileCardRenderer={(t) => (
            <div
              onClick={() => setDetailRow(t)}
              className="rounded-xl border border-border bg-card p-4 space-y-2.5 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-xs font-semibold text-primary">{t.TicketNo}</div>
                  <div className="font-medium text-sm text-foreground mt-0.5">{t.Subject}</div>
                </div>
                <TicketStatusPill status={t.Status} />
              </div>
              <div className="text-xs text-muted-foreground">
                {personName(t.ApplicantName)} · {t.BookingNo}
                {t.UnitNo ? ` · ${t.UnitNo}` : ""}
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-border text-xs">
                <PriorityBadge priority={t.Priority} />
                <span className={cn("tabular-nums", isOverdue(t) ? "text-destructive font-semibold" : "text-muted-foreground")}>
                  {t.SlaDueDate ? fmtIstIso(t.SlaDueDate) : "No SLA"}
                </span>
              </div>
            </div>
          )}
        />
      </div>

      {/* Ticket Detail Dialog */}
      <Dialog open={!!detailRow} onOpenChange={(o) => { if (!o) setDetailRow(null); }}>
        <DialogContent className="max-w-lg max-h-[88vh] overflow-y-auto rounded-2xl border border-border bg-card p-6 gap-4 shadow-2xl">
          {detailRow && (
            <>
              <DialogHeader>
                <div className="flex items-center gap-2 pr-6">
                  <span className="font-mono text-xs font-semibold text-primary bg-primary/10 px-2 py-0.5 rounded-md">
                    {detailRow.TicketNo}
                  </span>
                  <TicketStatusPill status={detailRow.Status} />
                  <PriorityBadge priority={detailRow.Priority} />
                </div>
                <DialogTitle className="mt-2 text-lg font-bold">{detailRow.Subject}</DialogTitle>
                <DialogDescription className="text-xs">
                  {personName(detailRow.ApplicantName)} · {detailRow.BookingNo}
                  {detailRow.UnitNo ? ` · ${detailRow.UnitNo}` : ""}
                  {detailRow.Category ? ` · ${words(detailRow.Category)}` : ""}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3 text-xs">
                <div className="rounded-xl border border-border bg-muted/20 p-3.5 grid grid-cols-2 gap-3">
                  <div>
                    <div className="text-muted-foreground">Assigned to</div>
                    <div className="mt-0.5 font-medium text-foreground">{detailRow.AssigneeName || "Unassigned"}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">SLA due</div>
                    <div className={cn("mt-0.5 font-medium tabular-nums", isOverdue(detailRow) ? "text-destructive" : "text-foreground")}>
                      {detailRow.SlaDueDate ? fmtIstIso(detailRow.SlaDueDate) : "—"}
                    </div>
                  </div>
                </div>

                {detailRow.Description && (
                  <div className="rounded-xl border border-border p-3.5">
                    <div className={cn(GRID_LABEL, "mb-1")}>Description</div>
                    <p className="text-foreground whitespace-pre-wrap leading-relaxed">{detailRow.Description}</p>
                  </div>
                )}

                {detailRow.ResolutionNotes && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5">
                    <div className={cn(GRID_LABEL, "mb-1")}>Resolution Notes</div>
                    <p className="text-foreground whitespace-pre-wrap leading-relaxed">{detailRow.ResolutionNotes}</p>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-border">
                <button type="button" onClick={() => setDetailRow(null)} className={GRID_BTN}>Close</button>
                {rights.canEdit && ["Assigned", "InProgress", "Reopened"].includes(detailRow.Status) && (
                  <button
                    type="button"
                    onClick={() => {
                      setResolveFor(detailRow);
                      setResolveNotes("");
                    }}
                    className={GRID_BTN_BRAND}
                  >
                    <CheckCircle2 size={13} /> Resolve
                  </button>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Raise Ticket */}
      <Dialog open={dialogOpen} onOpenChange={(o) => { if (!o) { setDialogOpen(false); setForm({ ...EMPTY_FORM }); } }}>
        <DialogContent className="max-w-lg rounded-2xl border border-border bg-card p-6 gap-4 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">Raise Service Ticket</DialogTitle>
          </DialogHeader>
          <div className="space-y-3.5">
            <div>
              <label className={cn("block mb-1", GRID_LABEL)}>Booking *</label>
              <SearchableNativeSelect
                value={form.BookingId}
                onChange={(e) => setForm((f) => ({ ...f, BookingId: e.target.value }))}
                className={cn(GRID_INPUT, "h-9")}
              >
                <option value="">Select booking</option>
                {bookings.map((b: any) => (
                  <option key={b.Id} value={String(b.Id)}>{`${b.BookingNo} — ${b.ApplicantName} (${b.UnitNo})`}</option>
                ))}
              </SearchableNativeSelect>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className={cn("block mb-1", GRID_LABEL)}>Category</label>
                <select value={form.Category} onChange={(e) => setForm((f) => ({ ...f, Category: e.target.value }))} className={cn(GRID_INPUT, "h-9")}>
                  {CATEGORIES.map((c) => <option key={c} value={c}>{words(c)}</option>)}
                </select>
              </div>
              <div>
                <label className={cn("block mb-1", GRID_LABEL)}>Priority</label>
                <select value={form.Priority} onChange={(e) => setForm((f) => ({ ...f, Priority: e.target.value }))} className={cn(GRID_INPUT, "h-9")}>
                  {PRIORITIES.map((p) => <option key={p}>{p}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className={cn("block mb-1", GRID_LABEL)}>Subject *</label>
              <input type="text" value={form.Subject} onChange={(e) => setForm((f) => ({ ...f, Subject: e.target.value }))} className={cn(GRID_INPUT, "h-9")} />
            </div>
            <div>
              <label className={cn("block mb-1", GRID_LABEL)}>Description</label>
              <textarea
                value={form.Description}
                onChange={(e) => setForm((f) => ({ ...f, Description: e.target.value }))}
                rows={3}
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
              />
            </div>
            <div>
              <label className={cn("block mb-1", GRID_LABEL)}>Assign to</label>
              <SearchableNativeSelect value={form.AssignedTo} onChange={(e) => setForm((f) => ({ ...f, AssignedTo: e.target.value }))} className={cn(GRID_INPUT, "h-9")}>
                <option value="">— Unassigned —</option>
                {users.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
              </SearchableNativeSelect>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
            <button type="button" onClick={() => { setDialogOpen(false); setForm({ ...EMPTY_FORM }); }} className={GRID_BTN}>Cancel</button>
            <button type="button" onClick={handleCreate} disabled={saving} className={GRID_BTN_BRAND}>
              {saving && <Loader2 size={13} className="animate-spin" />}
              {saving ? "Raising…" : "Raise ticket"}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Resolve */}
      <Dialog open={!!resolveFor} onOpenChange={(o) => { if (!o) setResolveFor(null); }}>
        <DialogContent className="max-w-sm rounded-2xl border border-border bg-card p-6 gap-4 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">Resolve {resolveFor?.TicketNo}</DialogTitle>
            <DialogDescription className="text-xs">Describe what was done to resolve the issue. It stays on the ticket.</DialogDescription>
          </DialogHeader>
          <textarea
            value={resolveNotes}
            onChange={(e) => setResolveNotes(e.target.value)}
            placeholder="Resolution notes…"
            rows={4}
            className="w-full rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
          />
          <div className="flex items-center justify-end gap-2 pt-2">
            <button type="button" onClick={() => setResolveFor(null)} className={GRID_BTN}>Cancel</button>
            <button type="button" onClick={handleResolveConfirm} disabled={saving || !resolveNotes.trim()} className={GRID_BTN_BRAND}>
              {saving && <Loader2 size={13} className="animate-spin" />}
              {saving ? "Resolving…" : "Mark resolved"}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Reopen */}
      <Dialog open={!!reopenFor} onOpenChange={(o) => { if (!o) setReopenFor(null); }}>
        <DialogContent className="max-w-sm rounded-2xl border border-border bg-card p-6 gap-4 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">Reopen {reopenFor?.TicketNo}</DialogTitle>
            <DialogDescription className="text-xs">Explain why it needs reopening. It&apos;s kept for the audit trail.</DialogDescription>
          </DialogHeader>
          <textarea
            value={reopenReason}
            onChange={(e) => setReopenReason(e.target.value)}
            placeholder="Reason for reopening…"
            rows={3}
            className="w-full rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
          />
          <div className="flex items-center justify-end gap-2 pt-2">
            <button type="button" onClick={() => setReopenFor(null)} className={GRID_BTN}>Cancel</button>
            <button
              type="button"
              onClick={handleReopenConfirm}
              disabled={saving || !reopenReason.trim()}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-destructive text-destructive-foreground text-xs font-medium hover:bg-destructive/90 disabled:opacity-50"
            >
              {saving && <Loader2 size={13} className="animate-spin" />}
              {saving ? "Reopening…" : "Reopen"}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CrmServiceTickets;
