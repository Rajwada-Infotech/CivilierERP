// CRM Booking Amendments: parking, extra-charge, and co-applicant changes asked for after
// the Agreement was executed. Each waits for a crm-booking-amendment approver before applying.
import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { AlertCircle, CheckCircle2, Download, ExternalLink, RefreshCw, RotateCcw, XCircle } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import {
  CrmGrid, CrmRowMenu, GridColumnChooser, GridDialog, GridSearch, GridStatusPill, GridTabs, exportGrid, useGridPrefs,
  GRID_BTN, GRID_BTN_BRAND, GRID_CARD, GRID_INPUT, type GridCol, type RowMenuItem,
} from "@/components/crm/CrmDataTable";
import { CrmCompanyProjectBlockFilter, type CrmCompanyProjectBlockValue } from "@/components/crm/CrmCompanyProjectBlockFilter";
import { ApplicantNames } from "@/components/crm/ApplicantNames";
import { BAND_DOT, BAND_KEY, MoneyBand, StepBar } from "./payments/parts";
import { useAuth } from "@/contexts/AuthContext";
import { useCanApprove } from "@/hooks/useCanApprove";
import type { CrmSort } from "@/hooks/useCrmListState";
import { usePageRights } from "@/hooks/usePageRights";
import { useSearchAsYouType } from "@/hooks/useSearchAsYouType";
import { useUrlParam } from "@/hooks/useUrlParam";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { fmtIstDateTime } from "@/lib/istTime";
import { translateError } from "@/lib/translateError";
import { cn } from "@/lib/utils";

const BASE = "/api/crm/booking-amendments";

type AmendmentStatus = "Pending" | "Approved" | "Rejected";
type StatusFilter = AmendmentStatus | "All";
const STATUS_FILTERS: StatusFilter[] = ["Pending", "Approved", "Rejected", "All"];

interface AmendmentRow {
  Id: number;
  BookingId: number;
  BookingNo: string;
  ProjectName: string;
  UnitNo: string;
  ApplicantName: string;
  ChangeType: string;
  Action: string;
  Reason: string;
  ProposedChange: string;
  Status: AmendmentStatus;
  RequestedBy: number | null;
  RequestedByName: string | null;
  RequestedAt: string;
  ReviewedByName: string | null;
  ReviewedAt: string | null;
  ReviewNotes: string | null;
  TargetExtraDescription?: string | null;
  TargetExtraTotalAmount?: number | null;
  TargetParkingSlotNo?: string | null;
  TargetParkingType?: string | null;
  TargetParkingTotalAmount?: number | null;
  TargetCoApplicantName?: string | null;
  TargetCoApplicantRelation?: string | null;
}

interface AmendmentListFilters {
  status?: string;
  search: string;
  companyId: string;
  projectId: string;
  blockId: string;
}

const CHANGE_TYPE_LABELS: Record<string, string> = {
  ParkingAllotment: "Parking",
  ExtraCharge: "Extra charge",
  CoApplicant: "Co-applicant",
};

const changeLabel = (type: string, action: string) =>
  `${CHANGE_TYPE_LABELS[type] || type} · ${action}`;

const fmtAmt = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : String(v ?? "—");
};

const HIDDEN_PROPOSED_KEYS = new Set(["Reason", "ParkingMasterId", "ParkingSlotId", "ExtraChargeMasterId", "Notes"]);

const KEY_LABELS: Record<string, string> = {
  Description: "Description",
  MasterChargeName: "Charge type",
  TargetDescription: "Charge item",
  Amount: "Base amount",
  TargetTotalAmount: "Current total",
  SlotNo: "Slot",
  TargetSlotNo: "Slot",
  ParkingType: "Parking type",
  TargetParkingType: "Parking type",
  Quantity: "Quantity",
  RateOverride: "Agreed rate",
  Rate: "Master rate",
  Charge: "Rate",
  Name: "Name",
  TargetName: "Co-applicant",
  Relation: "Relation",
  TargetRelation: "Relation",
  Mobile: "Mobile",
  TargetMobile: "Mobile",
  Email: "Email",
  PanNo: "PAN",
  AadhaarNo: "Aadhaar",
};

function formatProposedEntries(row: AmendmentRow): { label: string; value: string }[] {
  let raw: Record<string, unknown> = {};
  try { raw = JSON.parse(row.ProposedChange || "{}") as Record<string, unknown>; } catch { raw = {}; }
  const out: { label: string; value: string }[] = [];
  const seen = new Set<string>();
  const add = (label: string, value: string | null | undefined) => {
    if (!value || seen.has(label)) return;
    seen.add(label);
    out.push({ label, value });
  };

  if (row.ChangeType === "ExtraCharge") {
    add("Charge type", raw.MasterChargeName ? String(raw.MasterChargeName) : null);
    add("Item", String(raw.Description || raw.TargetDescription || row.TargetExtraDescription || "") || null);
    if (raw.Amount != null && raw.Amount !== "") add("Amount (excl. GST)", fmtAmt(raw.Amount));
    const curTot = raw.TargetTotalAmount ?? row.TargetExtraTotalAmount;
    if (curTot != null && row.Action !== "Add") add("Current total", fmtAmt(curTot));
  } else if (row.ChangeType === "ParkingAllotment") {
    add("Type", String(raw.ParkingType || raw.TargetParkingType || row.TargetParkingType || "") || null);
    add("Slot", String(raw.SlotNo || raw.TargetSlotNo || row.TargetParkingSlotNo || "") || null);
    if (raw.Quantity != null && raw.Quantity !== "") add("Quantity", String(raw.Quantity));
    const rate = raw.RateOverride ?? raw.Charge ?? raw.Rate;
    if (rate != null && rate !== "") add(raw.RateOverride != null ? "Agreed rate" : "Rate", fmtAmt(rate));
    const curTot = raw.TargetTotalAmount ?? row.TargetParkingTotalAmount;
    if (curTot != null && row.Action !== "Add") add("Current total", fmtAmt(curTot));
  } else if (row.ChangeType === "CoApplicant") {
    add("Co-applicant", String(raw.Name || raw.TargetName || row.TargetCoApplicantName || "") || null);
    add("Relation", String(raw.Relation || raw.TargetRelation || row.TargetCoApplicantRelation || "") || null);
    add("Mobile", String(raw.Mobile || raw.TargetMobile || "") || null);
  }

  for (const [k, v] of Object.entries(raw)) {
    if (HIDDEN_PROPOSED_KEYS.has(k) || v === null || v === undefined || v === "") continue;
    const label = KEY_LABELS[k] || k;
    if (seen.has(label)) continue;
    if (k === "Amount" || k === "TargetTotalAmount" || k === "RateOverride" || k === "Rate" || k === "Charge") {
      add(label, fmtAmt(v));
    } else {
      add(label, String(v));
    }
  }
  return out;
}

function summarizeChange(row: AmendmentRow): string {
  const entries = formatProposedEntries(row);
  return entries.slice(0, 3).map((e) => `${e.label}: ${e.value}`).join(" · ");
}

async function readError(r: Response, fallback: string) {
  const data = await r.json().catch(() => ({}));
  return new Error(data?.error || `${fallback} (${r.status}).`);
}

async function fetchAmendmentsList(filters: AmendmentListFilters, sort: CrmSort, page: number, pageSize: number) {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
    sortKey: sort.key,
    sortDir: sort.dir,
  });
  if (filters.status) params.set("status", filters.status);
  if (filters.search) params.set("search", filters.search);
  if (filters.companyId) params.set("companyId", filters.companyId);
  if (filters.projectId) params.set("projectId", filters.projectId);
  if (filters.blockId) params.set("blockId", filters.blockId);
  const r = await fetchWithAuth(`${BASE}?${params}`);
  if (!r.ok) throw await readError(r, "Could not load booking amendments");
  const data = await r.json();
  return {
    rows: (data.rows || []) as AmendmentRow[],
    total: Number(data.total || 0),
    statusCounts: (data.statusCounts || {}) as Record<string, number>,
  };
}

async function fetchOneAmendment(id: number): Promise<AmendmentRow | null> {
  const r = await fetchWithAuth(`${BASE}/${id}`);
  if (r.status === 404) return null;
  if (!r.ok) throw await readError(r, "Could not load amendment");
  return r.json();
}

async function decideAmendment(id: number, action: "approve" | "reject" | "withdraw", notes: string) {
  const r = await fetchWithAuth(`${BASE}/${id}/${action}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ Notes: notes.trim() || null }),
  });
  if (!r.ok) throw await readError(r, `Could not ${action} the amendment`);
  return r.json();
}

export default function CrmBookingAmendments() {
  const navigate = useNavigate();
  const rights = usePageRights("crm-bookings");
  const { currentUser } = useAuth();
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useUrlParam<StatusFilter>("status", "Pending");
  const [idParam, setIdParam] = useUrlParam("id");
  const deepLinkId = idParam ? Number(idParam) : null;

  const [review, setReview] = useState<{ row: AmendmentRow; action: "approve" | "reject" | "withdraw" | "view" } | null>(null);
  const [notes, setNotes] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [cpb, setCpb] = useState<CrmCompanyProjectBlockValue>({ companyId: "", projectId: "", blockId: "" });
  const [sort, setSort] = useState<CrmSort>({ key: "RequestedAt", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const isApprover = useCanApprove("crm-booking-amendment");

  function updateFilter<T>(setter: (v: T) => void) {
    return (v: T) => {
      setter(v);
      setPage(1);
    };
  }
  useSearchAsYouType(searchInput, (v) => updateFilter(setSearch)(v));

  const toggleSort = (k: string) => {
    setPage(1);
    setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: "asc" }));
  };

  const listFilters: AmendmentListFilters = useMemo(() => ({
    status: statusFilter === "All" ? undefined : statusFilter,
    search,
    companyId: cpb.companyId,
    projectId: cpb.projectId,
    blockId: cpb.blockId,
  }), [statusFilter, search, cpb]);

  const { data, isLoading, isFetching, isError, error, refetch } = useQuery({
    queryKey: ["crm-booking-amendments", listFilters, sort, page, pageSize],
    queryFn: () => fetchAmendmentsList(listFilters, sort, page, pageSize),
    placeholderData: (prev) => prev,
    staleTime: 25_000,
  });

  const deepLinkQuery = useQuery({
    queryKey: ["crm-booking-amendment", deepLinkId],
    queryFn: () => fetchOneAmendment(deepLinkId!),
    enabled: deepLinkId != null && Number.isInteger(deepLinkId) && deepLinkId > 0,
    staleTime: 15_000,
  });

  useEffect(() => {
    if (deepLinkId && deepLinkQuery.data) {
      const r = deepLinkQuery.data;
      setReview({ row: r, action: r.Status === "Pending" && isApprover ? "approve" : "view" });
      setNotes("");
    }
  }, [deepLinkId, deepLinkQuery.data, isApprover]);

  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const counts = data?.statusCounts ?? {};
  const countOf = (s: StatusFilter) => (s === "All" ? Object.values(counts).reduce((a, b) => a + Number(b), 0) : Number(counts[s] || 0));

  const mutation = useMutation({
    mutationFn: ({ id, action, notes: n }: { id: number; action: "approve" | "reject" | "withdraw"; notes: string }) =>
      decideAmendment(id, action, n),
    onSuccess: (_, { action }) => {
      toast.success(
        action === "approve"
          ? "Amendment approved and applied"
          : action === "withdraw"
            ? "Amendment request withdrawn"
            : "Amendment rejected",
      );
      ["crm-booking-amendments", "crm-booking-amendment", "crm-bookings", "crm-booking-detail", "approval-inbox"].forEach((k) =>
        qc.invalidateQueries({ queryKey: [k] }),
      );
      setReview(null);
      setNotes("");
      if (idParam) setIdParam("");
    },
    onError: (e: Error) => toast.error(translateError(e.message)),
  });

  const canWithdraw = (r: AmendmentRow) =>
    r.Status === "Pending" && (rights.canEdit || (r.RequestedBy != null && Number(r.RequestedBy) === Number(currentUser?.id)));

  const openReview = (row: AmendmentRow, action: "approve" | "reject" | "withdraw" | "view") => {
    setReview({ row, action });
    setNotes("");
  };

  const closeReview = () => {
    setReview(null);
    setNotes("");
    if (idParam) setIdParam("");
  };

  const COLS: GridCol<AmendmentRow>[] = [
    {
      id: "booking",
      label: "Booking",
      sortKey: "BookingNo",
      locked: true,
      csv: (r) => `${r.BookingNo} — ${r.ApplicantName}${r.UnitNo ? ` (${r.UnitNo})` : ""}`,
      cell: (r) => (
        <div className="py-1 min-w-0">
          <div className="font-semibold text-xs tabular-nums text-foreground">{r.BookingNo}</div>
          <div className="text-xs font-medium text-foreground break-words">
            <ApplicantNames name={r.ApplicantName} bookingId={r.BookingId} />
          </div>
          <div className="text-[0.6875rem] text-muted-foreground truncate max-w-[16rem]">
            {[r.ProjectName, r.UnitNo].filter(Boolean).join(" · ") || "—"}
          </div>
        </div>
      ),
    },
    {
      id: "change",
      label: "Change",
      sortKey: "ChangeType",
      csv: (r) => {
        const s = summarizeChange(r);
        return `${changeLabel(r.ChangeType, r.Action)}${s ? ` — ${s}` : ""}${r.Reason ? ` (Reason: ${r.Reason})` : ""}`;
      },
      cell: (r) => {
        const summary = summarizeChange(r);
        return (
          <div className="py-1 min-w-0 max-w-[22rem]">
            <div className="text-xs font-medium text-foreground">{changeLabel(r.ChangeType, r.Action)}</div>
            {summary && <div className="mt-0.5 text-[0.6875rem] text-muted-foreground truncate" title={summary}>{summary}</div>}
            {r.Reason && <div className="mt-0.5 text-[0.6875rem] text-muted-foreground line-clamp-2" title={r.Reason}>Reason: {r.Reason}</div>}
          </div>
        );
      },
    },
    {
      id: "requested",
      label: "Requested",
      sortKey: "RequestedAt",
      csv: (r) => `${r.RequestedByName || ""} ${fmtIstDateTime(r.RequestedAt)}`.trim(),
      cell: (r) => (
        <div className="py-1">
          <div className="text-xs font-medium text-foreground">{r.RequestedByName || "—"}</div>
          <div className="text-[0.6875rem] text-muted-foreground tabular-nums">{fmtIstDateTime(r.RequestedAt)}</div>
        </div>
      ),
    },
    {
      id: "status",
      label: "Status",
      sortKey: "Status",
      csv: (r) => r.Status,
      cell: (r) => (
        <div className="py-1 min-w-0">
          <GridStatusPill status={r.Status} />
          {r.ReviewedByName && (
            <div className="text-[0.6875rem] text-muted-foreground mt-0.5">
              by {r.ReviewedByName} · {fmtIstDateTime(r.ReviewedAt)}
            </div>
          )}
          {r.ReviewNotes && (
            <div className="text-[0.6875rem] text-muted-foreground italic mt-0.5 truncate max-w-[14rem]" title={r.ReviewNotes}>
              {r.ReviewNotes}
            </div>
          )}
        </div>
      ),
    },
    {
      id: "actions",
      label: "",
      locked: true,
      cell: (r) => {
        const items: RowMenuItem[] = [
          ...(r.Status === "Pending" && isApprover
            ? [
                { label: "Approve & apply", icon: CheckCircle2, onClick: () => openReview(r, "approve") },
                { label: "Reject", icon: XCircle, danger: true, onClick: () => openReview(r, "reject") },
              ]
            : []),
          ...(canWithdraw(r) ? [{ label: "Withdraw request", icon: RotateCcw, danger: true, onClick: () => openReview(r, "withdraw") }] : []),
          { label: "Open booking", icon: ExternalLink, onClick: () => navigate(`/crm/bookings?view=${r.BookingId}`) },
        ];
        return <CrmRowMenu items={items} />;
      },
    },
  ];

  const [prefs, setPrefs] = useGridPrefs("crm-booking-amendments-cols", COLS);

  const tabs = STATUS_FILTERS.map((s) => ({
    key: s,
    label: s === "All" ? "All requests" : s,
    count: data ? countOf(s) : null,
  }));

  const hasFilters = Boolean(search || cpb.companyId || cpb.projectId || cpb.blockId);
  const resetFilters = () => {
    setSearchInput("");
    setSearch("");
    setCpb({ companyId: "", projectId: "", blockId: "" });
    setPage(1);
  };

  const renderMobileCard = (r: AmendmentRow) => {
    const summary = summarizeChange(r);
    return (
      <article className="rounded-lg border border-border bg-card p-3.5 text-sm shadow-xs">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground tabular-nums">{r.BookingNo}</p>
            <p className="font-semibold text-foreground truncate"><ApplicantNames name={r.ApplicantName} bookingId={r.BookingId} /></p>
            <p className="text-xs text-muted-foreground truncate">{[r.ProjectName, r.UnitNo].filter(Boolean).join(" · ") || "—"}</p>
          </div>
          <GridStatusPill status={r.Status} />
        </div>
        <div className="mt-2.5 text-xs">
          <p className="font-medium text-foreground">{changeLabel(r.ChangeType, r.Action)}</p>
          {summary && <p className="mt-0.5 text-muted-foreground">{summary}</p>}
          {r.Reason && <p className="mt-0.5 text-muted-foreground italic">Reason: {r.Reason}</p>}
        </div>
        <div className="mt-2.5 pt-2 border-t border-border/70 flex items-center justify-between text-xs text-muted-foreground tabular-nums">
          <span>{r.RequestedByName || "—"}</span>
          <span>{fmtIstDateTime(r.RequestedAt)}</span>
        </div>
      </article>
    );
  };

  const pendingCount = countOf("Pending");
  const isApprove = review?.action === "approve";
  const isReject = review?.action === "reject";
  const isWithdraw = review?.action === "withdraw";
  const isViewOnly = review?.action === "view";

  return (
    <div className="space-y-4">
      <Breadcrumbs items={["Dashboard", "CRM", "Booking Amendments"]} />
      <MoneyBand
        eyebrow="CRM · Buyers & Bookings"
        title="Booking Amendments"
        sub="Parking, extra-charge, and co-applicant changes requested after the Agreement is executed. Each takes effect only once an approver signs it off."
        actions={
          <button type="button" onClick={() => refetch()} disabled={isFetching} className={cn(BAND_KEY, "w-9 !px-0")} title="Refresh" aria-label="Refresh">
            <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
          </button>
        }
        lead={isLoading ? "…" : String(pendingCount)}
        leadNote={isApprover ? "Waiting for your decision" : "Waiting for an approver"}
        bar={
          <StepBar
            onDark
            steps={[
              { label: "Pending", state: pendingCount > 0 ? "active" : "off" },
              { label: "Approved", state: countOf("Approved") > 0 ? "done" : "off" },
              { label: "Rejected", state: countOf("Rejected") > 0 ? "stopped" : "off" },
            ]}
          />
        }
        figures={[
          { label: "Approved", dot: BAND_DOT.collected, value: isLoading ? "…" : String(countOf("Approved")), note: "Applied to booking" },
          { label: "Rejected", dot: BAND_DOT.overdue, value: isLoading ? "…" : String(countOf("Rejected")), note: "Not applied" },
          { label: "All requests", value: isLoading ? "…" : String(countOf("All")), note: "Under current filters" },
        ]}
      />

      <div className={cn(GRID_CARD, "rounded-xl overflow-hidden")}>
        <GridTabs label="Status" tabs={tabs} active={statusFilter} onChange={(k) => updateFilter(setStatusFilter)(k as StatusFilter)} />
        <div className="px-3 py-2 flex flex-wrap items-center gap-2 border-b border-border">
          <GridSearch value={searchInput} onChange={(v) => { setSearchInput(v); setPage(1); }} placeholder="Search booking, customer, unit, reason…" />
          <CrmCompanyProjectBlockFilter value={cpb} onChange={updateFilter(setCpb)} />
          {hasFilters && <button type="button" onClick={resetFilters} className={GRID_BTN}>Clear filters</button>}
          <div className="ml-auto flex items-center gap-2">
            <GridColumnChooser cols={COLS} prefs={prefs} onChange={setPrefs} />
            {rights.canExport && (
              <button
                type="button"
                onClick={() => exportGrid(rows, COLS.filter((c) => c.locked || !prefs.hidden.includes(c.id)), "booking-amendments")}
                disabled={!rows.length}
                className={GRID_BTN}
                title="Export to Excel"
              >
                <Download size={13} /> <span className="hidden md:inline">Export</span>
              </button>
            )}
          </div>
        </div>

        <CrmGrid
          cols={COLS}
          prefs={prefs}
          onPrefs={setPrefs}
          rows={rows}
          rowKey={(r) => r.Id}
          noRowNumbers
          mobileCardRenderer={renderMobileCard}
          loading={isLoading}
          fetching={isFetching}
          error={isError ? translateError((error as Error)?.message || "Could not load amendments.") : null}
          onRetry={() => refetch()}
          sort={sort}
          onSort={toggleSort}
          onRowClick={(r) => openReview(r, r.Status === "Pending" && isApprover ? "approve" : "view")}
          empty={statusFilter === "Pending" && !hasFilters ? "Nothing waiting for a decision." : "No amendment requests match these filters."}
          page={page}
          pageSize={pageSize}
          total={total}
          onPage={setPage}
          onPageSize={(s) => { setPageSize(s); setPage(1); }}
        />
      </div>

      {review && (
        <GridDialog
          onClose={closeReview}
          icon={isApprove ? CheckCircle2 : isReject || isWithdraw ? XCircle : AlertCircle}
          width="max-w-lg"
          title={
            isApprove
              ? "Approve Amendment"
              : isReject
                ? "Reject Amendment"
                : isWithdraw
                  ? "Withdraw Amendment"
                  : "Amendment Request"
          }
          description={`${review.row.BookingNo} · ${changeLabel(review.row.ChangeType, review.row.Action)}`}
          footer={
            <>
              <button
                type="button"
                onClick={() => { const bid = review.row.BookingId; closeReview(); navigate(`/crm/bookings?view=${bid}`); }}
                className={cn(GRID_BTN, "mr-auto")}
              >
                <ExternalLink size={12} /> Open Booking
              </button>
              <button type="button" onClick={closeReview} className={GRID_BTN}>Close</button>
              {isViewOnly && review.row.Status === "Pending" && canWithdraw(review.row) && (
                <button type="button" onClick={() => setReview({ row: review.row, action: "withdraw" })} className={cn(GRID_BTN, "text-destructive border-destructive/40")}>
                  Withdraw
                </button>
              )}
              {isViewOnly && review.row.Status === "Pending" && isApprover && (
                <>
                  <button type="button" onClick={() => setReview({ row: review.row, action: "reject" })} className={cn(GRID_BTN, "text-destructive border-destructive/40")}>
                    Reject
                  </button>
                  <button type="button" onClick={() => setReview({ row: review.row, action: "approve" })} className={GRID_BTN_BRAND}>
                    Approve & apply
                  </button>
                </>
              )}
              {!isViewOnly && (
                <button
                  type="button"
                  disabled={mutation.isPending || (isReject && !notes.trim())}
                  onClick={() => mutation.mutate({ id: review.row.Id, action: review.action as "approve" | "reject" | "withdraw", notes })}
                  className={cn(GRID_BTN_BRAND, (isReject || isWithdraw) && "!bg-destructive !border-destructive")}
                >
                  {mutation.isPending
                    ? "Working…"
                    : isApprove
                      ? "Approve and apply"
                      : isWithdraw
                        ? "Withdraw request"
                        : "Reject"}
                </button>
              )}
            </>
          }
        >
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-3 gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
              <div className="min-w-0">
                <span className="block text-[0.625rem] uppercase tracking-wider text-muted-foreground">Customer</span>
                <span className="font-semibold text-foreground block truncate">
                  <ApplicantNames name={review.row.ApplicantName} bookingId={review.row.BookingId} />
                </span>
              </div>
              <div className="min-w-0">
                <span className="block text-[0.625rem] uppercase tracking-wider text-muted-foreground">Project / Unit</span>
                <span className="font-semibold text-foreground block truncate">{[review.row.ProjectName, review.row.UnitNo].filter(Boolean).join(" · ") || "—"}</span>
              </div>
              <div className="min-w-0">
                <span className="block text-[0.625rem] uppercase tracking-wider text-muted-foreground">Status</span>
                <div className="mt-0.5"><GridStatusPill status={review.row.Status} /></div>
              </div>
            </div>

            <div className="rounded-lg border border-border overflow-hidden">
              <div className="bg-muted/40 px-3 py-2 text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground border-b border-border">
                Proposed Change
              </div>
              <div className="p-3">
                {(() => {
                  const entries = formatProposedEntries(review.row);
                  return entries.length > 0 ? (
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
                      {entries.map((e) => (
                        <React.Fragment key={e.label}>
                          <dt className="text-muted-foreground whitespace-nowrap">{e.label}</dt>
                          <dd className="text-foreground font-medium break-words tabular-nums">{e.value}</dd>
                        </React.Fragment>
                      ))}
                    </dl>
                  ) : <p className="text-xs text-muted-foreground italic">No extra field details recorded.</p>;
                })()}
              </div>
            </div>

            {review.row.Reason && (
              <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
                <span className="text-muted-foreground">Reason: </span>
                <span className="text-foreground">{review.row.Reason}</span>
              </div>
            )}

            {review.row.Status !== "Pending" && (review.row.ReviewedByName || review.row.ReviewNotes) && (
              <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs space-y-0.5">
                {review.row.ReviewedByName && (
                  <p className="text-muted-foreground">
                    Reviewed by <span className="font-medium text-foreground">{review.row.ReviewedByName}</span> · {fmtIstDateTime(review.row.ReviewedAt)}
                  </p>
                )}
                {review.row.ReviewNotes && <p className="text-foreground italic">"{review.row.ReviewNotes}"</p>}
              </div>
            )}

            {isApprove && (
              <p className="flex items-start gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                <AlertCircle size={13} className="mt-0.5 shrink-0 text-foreground" />
                <span>Approving applies the change immediately and recalculates open booking payment milestones.</span>
              </p>
            )}

            {!isViewOnly && (
              <div>
                <label className="block mb-1 text-xs font-medium text-foreground">
                  {isWithdraw ? "Withdrawal reason (optional)" : `Review notes ${isReject ? "(required)" : "(optional)"}`}
                </label>
                <textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={isWithdraw ? "Why is this request being withdrawn?" : "Notes for this decision"}
                  className={cn(GRID_INPUT, "h-auto py-2 resize-none")}
                />
              </div>
            )}
          </div>
        </GridDialog>
      )}
    </div>
  );
}
