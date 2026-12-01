import React, { useEffect, useMemo, useState } from "react";
import { AutoInput } from "@/components/ui/date-input";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { translateError } from "@/lib/translateError";
import { usePageRights } from "@/hooks/usePageRights";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import type { CrmSort } from "@/hooks/useCrmListState";
import {
  AlertTriangle,
  CalendarDays,
  Download,
  ExternalLink,
  Landmark,
  Loader2,
  Lock,
  Pencil,
  RefreshCw,
  Sparkles,
  Wallet,
} from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CrmCompanyProjectBlockFilter, type CrmCompanyProjectBlockValue } from "@/components/crm/CrmCompanyProjectBlockFilter";
import { ApplicantNames } from "@/components/crm/ApplicantNames";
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
import { BAND_DOT, CollectionBar, MoneyBand, StepBar, personName, type StepState } from "./payments/parts";
import { fmtRupees } from "@/components/crm/FinancialStatusBar";
import { useUrlParam } from "@/hooks/useUrlParam";
import { localDay } from "./salesDeed/config";
import { cn } from "@/lib/utils";

const BKG_API = "/api/crm/bookings";
const WC_API = "/api/crm/welcome-calls";

// "Closed" is set by the system only — a previous owner's loan after a resale.
type LoanStatus = "NotApplied" | "Applied" | "Sanctioned" | "Disbursed" | "Rejected" | "Closed";
const STATUS_ORDER: LoanStatus[] = ["NotApplied", "Applied", "Sanctioned", "Disbursed"];
const SANCTION_STATUSES: LoanStatus[] = ["NotApplied", "Applied", "Sanctioned", "Disbursed", "Rejected"];
const statusText = (s: string) => (s === "NotApplied" ? "Not applied" : s === "Closed" ? "Closed (previous owner)" : s);

interface LoanRow {
  BookingId: number;
  BookingNo: string;
  ApplicationId?: number | null;
  ProjectId?: number | null;
  ProjectName?: string | null;
  UnitNo?: string | null;
  BookingStatus?: string | null;
  ApplicantName: string;
  Mobile?: string | null;
  TotalValue?: number | null;
  LoanId?: number | null;
  BankName?: string | null;
  BranchName?: string | null;
  LoanAmount?: number | null;
  SanctionStatus: LoanStatus | string;
  SanctionDate?: string | null;
  LoanAccountNo?: string | null;
  RmName?: string | null;
  RmContact?: string | null;
  Notes?: string | null;
  LoanCreatedAt?: string | null;
  LoanUpdatedAt?: string | null;
  DisbursedAmount?: number | null;
}

const EMPTY_FORM = {
  BankName: "",
  BranchName: "",
  LoanAmount: "",
  SanctionStatus: "NotApplied" as LoanStatus,
  SanctionDate: "",
  LoanAccountNo: "",
  RmName: "",
  RmContact: "",
  Notes: "",
};

const fmt = (n: number | null | undefined) => (n != null && n !== 0 ? fmtRupees(Number(n)) : "—");

interface LoanCpb {
  companyId: string;
  projectId: string;
  blockId: string;
}

async function fetchLoanSummary(cpb?: LoanCpb): Promise<LoanRow[]> {
  const params = new URLSearchParams();
  if (cpb?.companyId) params.set("companyId", cpb.companyId);
  if (cpb?.projectId) params.set("projectId", cpb.projectId);
  if (cpb?.blockId) params.set("blockId", cpb.blockId);
  const qs = params.toString();
  const r = await fetchWithAuth(`/api/crm/loan-summary${qs ? `?${qs}` : ""}`);
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error || `Could not load the loans (${r.status}).`);
  return Array.isArray(data) ? data : [];
}

async function fetchBankPreferences(bookingId: number): Promise<any[]> {
  try {
    const r = await fetchWithAuth(`${WC_API}/${bookingId}/bank-preferences`);
    return r.ok ? r.json() : [];
  } catch {
    return [];
  }
}

function LoanPill({ status }: { status: string }) {
  if (status === "Disbursed") return <GridStatusPill status="Completed" label="Disbursed" />;
  if (status === "Sanctioned") return <GridStatusPill status="Approved" label="Sanctioned" />;
  if (status === "Applied") return <GridStatusPill status="Pending" label="Applied" />;
  if (status === "Rejected") return <GridStatusPill status="Cancelled" label="Rejected" />;
  if (status === "Closed") return <GridStatusPill status="Draft" label="Closed (previous owner)" />;
  return <GridStatusPill status="Draft" label="Not applied" />;
}

function loanStepStates(status: string): { label: string; state: StepState }[] {
  if (status === "Rejected") {
    return [
      { label: "Not applied", state: "done" },
      { label: "Applied", state: "done" },
      { label: "Rejected", state: "stopped" },
      { label: "Disbursed", state: "off" },
    ];
  }
  const idx = STATUS_ORDER.indexOf(status as LoanStatus);
  return STATUS_ORDER.map((step, i) => ({
    label: statusText(step),
    state: idx > i || (step === "Disbursed" && idx === i) ? "done" : idx === i ? "active" : "off",
  }));
}

const CrmLoanTracking: React.FC = () => {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const rights = usePageRights("crm-loan-details");
  const [sp] = useSearchParams();
  const deepLinkBookingId = sp.get("bookingId");

  const [activeTab, setActiveTab] = useUrlParam<string>("tab", "All", [
    "All",
    "NotApplied",
    "Applied",
    "Sanctioned",
    "Disbursed",
    "Rejected",
  ]);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<CrmSort>({ key: "BookingNo", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [editingRow, setEditingRow] = useState<LoanRow | null>(null);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [saving, setSaving] = useState(false);
  const [locked, setLocked] = useState(false);
  const [cpb, setCpb] = useState<CrmCompanyProjectBlockValue>({ companyId: "", projectId: "", blockId: "" });

  const { data: rows = [], isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ["crm-loan-summary", cpb],
    queryFn: () => fetchLoanSummary(cpb),
    staleTime: 30_000,
  });

  const { data: bankPreferences = [] } = useQuery({
    queryKey: ["crm-bank-preferences", editingRow?.BookingId],
    queryFn: () => fetchBankPreferences(editingRow!.BookingId),
    enabled: !!editingRow && !locked,
    staleTime: 60_000,
  });

  useEffect(() => {
    setPage(1);
  }, [activeTab, search, cpb, sort]);

  const stats = useMemo(() => {
    const count = (s: string) => rows.filter((x) => x.SanctionStatus === s).length;
    const totalDisbursedAmt = rows.reduce((s, x) => s + Number(x.DisbursedAmount || 0), 0);
    const sanctionedAmt = rows
      .filter((x) => ["Sanctioned", "Disbursed"].includes(x.SanctionStatus))
      .reduce((s, x) => s + Number(x.LoanAmount || 0), 0);
    return {
      notApplied: count("NotApplied"),
      applied: count("Applied"),
      sanctioned: count("Sanctioned"),
      disbursed: count("Disbursed"),
      rejected: count("Rejected"),
      totalDisbursedAmt,
      sanctionedAmt,
    };
  }, [rows]);

  const disbursedPct = stats.sanctionedAmt > 0 ? Math.min(100, Math.round((stats.totalDisbursedAmt / stats.sanctionedAmt) * 100)) : 0;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (activeTab !== "All" && r.SanctionStatus !== activeTab) return false;
      if (!q) return true;
      return [r.BookingNo, r.ApplicantName, r.Mobile, r.ProjectName, r.UnitNo, r.BankName, r.BranchName, r.RmName, r.LoanAccountNo]
        .some((v) => String(v || "").toLowerCase().includes(q));
    });
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (sort.key) {
        case "ApplicantName":
          return String(a.ApplicantName || "").localeCompare(String(b.ApplicantName || "")) * dir;
        case "TotalValue":
          return (Number(a.TotalValue || 0) - Number(b.TotalValue || 0)) * dir;
        case "BankName":
          return String(a.BankName || "").localeCompare(String(b.BankName || "")) * dir;
        case "LoanAmount":
          return (Number(a.LoanAmount || 0) - Number(b.LoanAmount || 0)) * dir;
        case "DisbursedAmount":
          return (Number(a.DisbursedAmount || 0) - Number(b.DisbursedAmount || 0)) * dir;
        case "SanctionStatus":
          return String(a.SanctionStatus || "").localeCompare(String(b.SanctionStatus || "")) * dir;
        case "BookingNo":
        default:
          return String(a.BookingNo || "").localeCompare(String(b.BookingNo || "")) * dir;
      }
    });
  }, [rows, activeTab, search, sort]);

  const pagedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, page, pageSize]);

  const openRow = (row: LoanRow) => {
    setEditingRow(row);
    setForm(
      row.LoanId != null
        ? {
            BankName: row.BankName || "",
            BranchName: row.BranchName || "",
            LoanAmount: row.LoanAmount != null ? String(row.LoanAmount) : "",
            SanctionStatus: (row.SanctionStatus as LoanStatus) || "NotApplied",
            SanctionDate: row.SanctionDate ? String(row.SanctionDate).slice(0, 10) : "",
            LoanAccountNo: row.LoanAccountNo || "",
            RmName: row.RmName || "",
            RmContact: row.RmContact || "",
            Notes: row.Notes || "",
          }
        : { ...EMPTY_FORM },
    );
    setLocked(row.LoanId != null || !rights.canEdit);
  };

  const closeDialog = () => {
    setEditingRow(null);
    setLocked(false);
    setForm({ ...EMPTY_FORM });
  };

  useEffect(() => {
    if (!deepLinkBookingId || editingRow || rows.length === 0) return;
    const row = rows.find((r) => r.BookingId === parseInt(deepLinkBookingId, 10));
    if (row) openRow(row);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkBookingId, rows.length]);

  const handleSave = async () => {
    if (!editingRow) return;
    if (["Sanctioned", "Disbursed"].includes(form.SanctionStatus) && !(Number(form.LoanAmount) > 0)) {
      toast.warning("Enter the sanctioned amount");
      return;
    }
    if (["Applied", "Sanctioned", "Disbursed"].includes(form.SanctionStatus) && !form.BankName.trim()) {
      toast.warning("Enter the bank");
      return;
    }
    setSaving(true);
    try {
      const res = await fetchWithAuth(`${BKG_API}/${editingRow.BookingId}/loan`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error);
      toast.success("Loan details saved");
      closeDialog();
      qc.invalidateQueries({ queryKey: ["crm-loan-summary"] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setSaving(false);
    }
  };

  const toggleSort = (key: string) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const columns: GridCol<LoanRow>[] = useMemo(
    () => [
      {
        id: "booking",
        label: "Booking",
        sortKey: "BookingNo",
        csv: (r) => r.BookingNo,
        cell: (r) => (
          <div>
            <div className="font-mono text-xs font-semibold text-foreground">{r.BookingNo}</div>
            <div className="text-[0.6875rem] text-muted-foreground mt-0.5">
              {[r.ProjectName, r.UnitNo].filter(Boolean).join(" · ") || "—"}
            </div>
          </div>
        ),
      },
      {
        id: "customer",
        label: "Customer",
        sortKey: "ApplicantName",
        csv: (r) => `${personName(r.ApplicantName)}${r.Mobile ? ` (${r.Mobile})` : ""}`,
        cell: (r) => (
          <div>
            <div className="font-medium text-foreground">
              <ApplicantNames
                name={personName(r.ApplicantName)}
                bookingId={r.BookingId}
                applicationId={r.ApplicationId ?? undefined}
              />
            </div>
            {r.Mobile && <div className="text-[0.6875rem] text-muted-foreground tabular-nums mt-0.5">{r.Mobile}</div>}
          </div>
        ),
      },
      {
        id: "bookingValue",
        label: "Booking value",
        align: "right",
        sortKey: "TotalValue",
        csv: (r) => String(r.TotalValue ?? ""),
        cell: (r) => <span className="tabular-nums text-foreground">{fmt(r.TotalValue)}</span>,
      },
      {
        id: "bank",
        label: "Bank",
        sortKey: "BankName",
        csv: (r) => [r.BankName, r.BranchName].filter(Boolean).join(" · "),
        cell: (r) => (
          <div>
            <div className={r.BankName ? "font-medium text-foreground" : "text-muted-foreground"}>{r.BankName || "—"}</div>
            {r.BranchName && <div className="text-[0.6875rem] text-muted-foreground mt-0.5">{r.BranchName}</div>}
          </div>
        ),
      },
      {
        id: "sanctioned",
        label: "Sanctioned",
        align: "right",
        sortKey: "LoanAmount",
        csv: (r) => String(r.LoanAmount ?? ""),
        cell: (r) => <span className="tabular-nums text-foreground">{fmt(r.LoanAmount)}</span>,
      },
      {
        id: "disbursed",
        label: "Disbursed (actual)",
        align: "right",
        sortKey: "DisbursedAmount",
        csv: (r) => String(r.DisbursedAmount ?? ""),
        cell: (r) => {
          const mismatch =
            r.SanctionStatus === "Disbursed" &&
            Number(r.LoanAmount) > 0 &&
            Math.abs(Number(r.DisbursedAmount || 0) - Number(r.LoanAmount)) > 1;
          return (
            <span
              title={mismatch ? "Sanctioned and disbursed amounts don't match — check with Accounts" : undefined}
              className={cn(
                "font-semibold tabular-nums",
                mismatch ? "text-destructive" : Number(r.DisbursedAmount) > 0 ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {fmt(r.DisbursedAmount)}
            </span>
          );
        },
      },
      {
        id: "status",
        label: "Status",
        sortKey: "SanctionStatus",
        csv: (r) => statusText(r.SanctionStatus),
        cell: (r) => <LoanPill status={r.SanctionStatus} />,
      },
      {
        id: "rm",
        label: "Bank RM",
        csv: (r) => [r.RmName, r.RmContact].filter(Boolean).join(" · "),
        cell: (r) =>
          r.RmName ? (
            <div>
              <div className="text-foreground">{r.RmName}</div>
              {r.RmContact && <div className="text-[0.6875rem] text-muted-foreground tabular-nums mt-0.5">{r.RmContact}</div>}
            </div>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: "actions",
        label: "",
        locked: true,
        align: "right",
        cell: (r) => (
          <div onClick={(e) => e.stopPropagation()}>
            <CrmRowMenu
              items={[
                {
                  label: r.LoanId != null ? "View / Edit Loan" : "Record Loan",
                  icon: Landmark,
                  onClick: () => openRow(r),
                },
                {
                  label: "Open Booking",
                  icon: ExternalLink,
                  onClick: () => navigate(`/crm/bookings?bookingId=${r.BookingId}`),
                },
              ]}
            />
          </div>
        ),
      },
    ],
    [navigate],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-loan-tracking", columns);

  const field = (key: keyof typeof EMPTY_FORM, label: string, type = "text", span2 = false) => (
    <div key={key} className={span2 ? "sm:col-span-2" : ""}>
      <label className={cn("block mb-1", GRID_LABEL)}>{label}</label>
      {locked ? (
        <p className={cn("text-sm rounded-lg border border-border bg-muted/40 px-3 py-2", type === "number" && "tabular-nums")}>
          {type === "number" ? fmt(Number(form[key]) || null) : (form[key] as string) || <span className="text-muted-foreground">—</span>}
        </p>
      ) : (
        <AutoInput
          type={type}
          value={form[key] as string}
          max={type === "date" ? localDay() : undefined}
          onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
          className={cn(GRID_INPUT, "h-9", type === "number" && "tabular-nums")}
        />
      )}
    </div>
  );

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
      <Breadcrumbs items={[{ label: "CRM" }, { label: "Home Loan Tracking" }]} />

      <MoneyBand
        eyebrow="CRM · Finance"
        title="Home Loan Tracking"
        sub="Every booking's home loan: the bank, sanction and disbursement, compared with what actually came in on home-loan receipts."
        actions={
          <button
            type="button"
            onClick={() => refetch()}
            disabled={isFetching}
            className={GRID_BTN}
            aria-label="Refresh home loans"
          >
            <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
            Refresh
          </button>
        }
        lead={stats.sanctionedAmt > 0 ? `${disbursedPct}%` : `${stats.sanctioned + stats.disbursed}`}
        leadNote={
          stats.sanctionedAmt > 0
            ? `${fmt(stats.totalDisbursedAmt)} disbursed of ${fmt(stats.sanctionedAmt)} sanctioned`
            : `${rows.length} active booking${rows.length === 1 ? "" : "s"} tracked`
        }
        bar={
          <CollectionBar
            onDark
            due={stats.sanctionedAmt || 1}
            collected={stats.totalDisbursedAmt}
            finance={Math.max(0, stats.sanctionedAmt - stats.totalDisbursedAmt)}
            recorded={0}
          />
        }
        figures={[
          {
            label: "Not applied",
            value: String(stats.notApplied),
            note: "Bookings without a loan yet",
            dot: BAND_DOT.notDue,
          },
          {
            label: "Applied",
            value: String(stats.applied),
            note: `${stats.rejected} rejected`,
            dot: BAND_DOT.finance,
            alert: stats.rejected > 0,
          },
          {
            label: "Sanctioned",
            value: String(stats.sanctioned + stats.disbursed),
            note: fmt(stats.sanctionedAmt),
            dot: BAND_DOT.recorded,
          },
          {
            label: "Disbursed",
            value: String(stats.disbursed),
            note: `${fmt(stats.totalDisbursedAmt)} via home-loan receipts`,
            dot: BAND_DOT.collected,
          },
        ]}
      />

      <div className={GRID_CARD}>
        <GridTabs
          label="Loan status"
          active={activeTab}
          onChange={setActiveTab}
          tabs={[
            { key: "All", label: "All", count: rows.length },
            { key: "NotApplied", label: "Not applied", count: stats.notApplied },
            { key: "Applied", label: "Applied", count: stats.applied },
            { key: "Sanctioned", label: "Sanctioned", count: stats.sanctioned },
            { key: "Disbursed", label: "Disbursed", count: stats.disbursed },
            { key: "Rejected", label: "Rejected", count: stats.rejected },
          ]}
        />

        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center gap-2.5">
          <GridSearch
            value={search}
            onChange={setSearch}
            placeholder="Search booking, customer, bank, RM, unit…"
          />
          <CrmCompanyProjectBlockFilter value={cpb} onChange={setCpb} />
          <div className="ml-auto flex items-center gap-2">
            <GridColumnChooser cols={columns} prefs={prefs} onChange={setPrefs} />
            <button
              type="button"
              onClick={() => exportGrid(filtered, columns, "crm-loan-tracking.csv")}
              disabled={!filtered.length}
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
          rows={pagedRows}
          rowKey={(r) => r.BookingId}
          loading={isLoading}
          fetching={isFetching}
          error={isError ? (error as Error)?.message || "Could not load loans" : null}
          onRetry={() => refetch()}
          sort={sort}
          onSort={toggleSort}
          onRowClick={openRow}
          activeKey={editingRow?.BookingId ?? null}
          page={page}
          pageSize={pageSize}
          total={filtered.length}
          onPage={setPage}
          onPageSize={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          empty="No booking matches this filter."
          mobileCardRenderer={(r) => (
            <div
              onClick={() => openRow(r)}
              className="rounded-xl border border-border bg-card p-4 space-y-2.5 hover:border-primary/40 transition-colors cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-xs font-semibold text-primary">{r.BookingNo}</div>
                  <div className="font-medium text-sm text-foreground mt-0.5">{personName(r.ApplicantName)}</div>
                </div>
                <LoanPill status={r.SanctionStatus} />
              </div>
              <div className="text-xs text-muted-foreground">
                {[r.ProjectName, r.UnitNo, r.BankName].filter(Boolean).join(" · ") || "—"}
              </div>
              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-border text-xs tabular-nums">
                <div>
                  <div className="text-[0.6875rem] text-muted-foreground">Booking</div>
                  <div className="font-medium">{fmt(r.TotalValue)}</div>
                </div>
                <div>
                  <div className="text-[0.6875rem] text-muted-foreground">Sanctioned</div>
                  <div className="font-medium">{fmt(r.LoanAmount)}</div>
                </div>
                <div>
                  <div className="text-[0.6875rem] text-muted-foreground">Disbursed</div>
                  <div className="font-semibold text-foreground">{fmt(r.DisbursedAmount)}</div>
                </div>
              </div>
            </div>
          )}
        />
      </div>

      <Dialog open={!!editingRow} onOpenChange={(o) => { if (!o) closeDialog(); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-border bg-card p-0 shadow-2xl">
          <DialogHeader className="px-6 py-4 border-b border-border bg-card sticky top-0 z-10">
            <div className="flex items-center justify-between gap-3 pr-8">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <Landmark size={16} />
                </div>
                <div>
                  <DialogTitle className="text-base font-bold leading-tight">Home Loan Details</DialogTitle>
                  {editingRow && (
                    <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                      {editingRow.BookingNo}
                      {editingRow.ProjectName ? ` · ${editingRow.ProjectName}` : ""}
                      {editingRow.UnitNo ? ` · ${editingRow.UnitNo}` : ""}
                    </p>
                  )}
                </div>
              </div>
              {editingRow && (
                <div className="flex items-center gap-2">
                  <LoanPill status={form.SanctionStatus || editingRow.SanctionStatus} />
                  {locked && rights.canEdit && (
                    <button type="button" onClick={() => setLocked(false)} className={cn(GRID_BTN, "h-8 text-xs")}>
                      <Pencil size={12} /> Edit
                    </button>
                  )}
                </div>
              )}
            </div>
          </DialogHeader>

          {editingRow && (() => {
            const mismatch =
              editingRow.LoanId != null &&
              editingRow.SanctionStatus === "Disbursed" &&
              Number(editingRow.LoanAmount) > 0 &&
              Math.abs(Number(editingRow.DisbursedAmount || 0) - Number(editingRow.LoanAmount)) > 1;

            return (
              <div className="p-6 space-y-5">
                {/* Unified Summary Card: Customer + Stepper + 3 Financial Figures */}
                <div className="rounded-xl border border-border bg-card overflow-hidden">
                  <div className="px-4 py-3 bg-muted/25 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-foreground">
                        <ApplicantNames
                          name={personName(editingRow.ApplicantName)}
                          bookingId={editingRow.BookingId}
                          applicationId={editingRow.ApplicationId ?? undefined}
                        />
                      </div>
                      {editingRow.Mobile && (
                        <div className="text-xs text-muted-foreground tabular-nums mt-0.5">{editingRow.Mobile}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        closeDialog();
                        navigate(`/crm/bookings?bookingId=${editingRow.BookingId}`);
                      }}
                      className={cn(GRID_BTN, "h-7 px-2.5 text-xs")}
                    >
                      <ExternalLink size={11} /> Booking
                    </button>
                  </div>

                  <div className="px-4 py-3 border-t border-border">
                    <StepBar steps={loanStepStates(form.SanctionStatus || editingRow.SanctionStatus)} />
                  </div>

                  <div className="grid grid-cols-3 border-t border-border divide-x divide-border bg-muted/15">
                    <div className="px-4 py-2.5">
                      <div className={GRID_LABEL}>Booking value</div>
                      <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">{fmt(editingRow.TotalValue)}</div>
                    </div>
                    <div className="px-4 py-2.5">
                      <div className={GRID_LABEL}>Sanctioned</div>
                      <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                        {fmt(editingRow.LoanId != null ? editingRow.LoanAmount : Number(form.LoanAmount) || null)}
                      </div>
                    </div>
                    <div className="px-4 py-2.5">
                      <div className={GRID_LABEL}>Disbursed (receipts)</div>
                      <div className={cn("mt-0.5 text-sm font-semibold tabular-nums", mismatch ? "text-destructive" : "text-foreground")}>
                        {fmt(editingRow.DisbursedAmount)}
                      </div>
                    </div>
                  </div>

                  {mismatch && (
                    <div className="px-4 py-2 border-t border-destructive/30 bg-destructive/10 flex items-center gap-2 text-xs text-destructive">
                      <AlertTriangle size={13} className="shrink-0" />
                      Sanctioned and disbursed amounts don&apos;t match — check with Accounts.
                    </div>
                  )}
                </div>

                {locked ? (
                  /* Clean Read-Only Key-Value Cards */
                  <div className="space-y-4">
                    <div className="rounded-xl border border-border bg-card overflow-hidden">
                      <div className="px-4 py-2.5 border-b border-border bg-muted/25">
                        <span className={GRID_LABEL}>Bank &amp; Sanction</span>
                      </div>
                      <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3 p-4 text-xs">
                        <div>
                          <dt className="text-muted-foreground">Bank</dt>
                          <dd className="mt-0.5 font-medium text-foreground">{form.BankName || "—"}</dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">Branch</dt>
                          <dd className="mt-0.5 font-medium text-foreground">{form.BranchName || "—"}</dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">Sanction date</dt>
                          <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                            {form.SanctionDate
                              ? new Date(form.SanctionDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
                              : "—"}
                          </dd>
                        </div>
                        <div className="col-span-2 sm:col-span-3 pt-2 border-t border-border">
                          <dt className="text-muted-foreground">Loan account no.</dt>
                          <dd className="mt-0.5 font-mono font-medium text-foreground">{form.LoanAccountNo || "—"}</dd>
                        </div>
                      </dl>
                    </div>

                    <div className="rounded-xl border border-border bg-card overflow-hidden">
                      <div className="px-4 py-2.5 border-b border-border bg-muted/25">
                        <span className={GRID_LABEL}>Bank RM &amp; Notes</span>
                      </div>
                      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3 p-4 text-xs">
                        <div>
                          <dt className="text-muted-foreground">Bank RM</dt>
                          <dd className="mt-0.5 font-medium text-foreground">{form.RmName || "—"}</dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">RM contact</dt>
                          <dd className="mt-0.5 font-medium tabular-nums text-foreground">{form.RmContact || "—"}</dd>
                        </div>
                        <div className="sm:col-span-2 pt-2 border-t border-border">
                          <dt className="text-muted-foreground">Notes</dt>
                          <dd className="mt-0.5 text-foreground whitespace-pre-wrap">{form.Notes || "—"}</dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                ) : (
                  /* Edit Mode Form */
                  <div className="space-y-4">
                    {(bankPreferences as any[]).length > 0 && (
                      <div className="rounded-xl border border-primary/25 bg-primary/5 px-4 py-3 space-y-2">
                        <div className={cn("flex items-center gap-1.5", GRID_LABEL)}>
                          <Sparkles size={11} className="text-primary" /> Bank preferences from welcome call
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(bankPreferences as any[]).map((bp: any) => (
                            <button
                              key={bp.Id}
                              type="button"
                              onClick={() => setForm((f) => ({ ...f, BankName: bp.BankName }))}
                              title={bp.Remarks ? `Note: ${bp.Remarks}` : `Use ${bp.BankName}`}
                              className={cn(GRID_BTN, "h-7 px-2.5 text-xs")}
                            >
                              <Landmark size={11} /> {bp.BankName}
                              {bp.Remarks && <span className="text-muted-foreground">· {bp.Remarks}</span>}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="rounded-xl border border-border bg-card p-4 space-y-3.5">
                      <div>
                        <label className={cn("block mb-1", GRID_LABEL)}>Sanction status</label>
                        <select
                          value={form.SanctionStatus}
                          onChange={(e) => {
                            const next = e.target.value as LoanStatus;
                            if (next === "NotApplied" && (Number(editingRow?.DisbursedAmount) > 0 || editingRow?.SanctionStatus === "Disbursed")) {
                              toast.error("A disbursed loan can't go back to Not Applied");
                              return;
                            }
                            setForm((f) => ({ ...f, SanctionStatus: next }));
                          }}
                          className={cn(GRID_INPUT, "h-9")}
                        >
                          {SANCTION_STATUSES.map((s) => (
                            <option key={s} value={s}>{statusText(s)}</option>
                          ))}
                        </select>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        {field("BankName", "Bank")}
                        {field("BranchName", "Branch")}
                        {field("LoanAmount", "Sanctioned amount (₹)", "number")}
                        {field("SanctionDate", "Sanction date", "date")}
                        {field("LoanAccountNo", "Loan account no.", "text", true)}
                        {field("RmName", "Bank RM")}
                        {field("RmContact", "RM contact")}
                      </div>

                      <div>
                        <label className={cn("block mb-1", GRID_LABEL)}>Notes</label>
                        <textarea
                          value={form.Notes}
                          onChange={(e) => setForm((f) => ({ ...f, Notes: e.target.value }))}
                          rows={2}
                          className="w-full rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {editingRow.LoanCreatedAt && (
                  <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[0.6875rem] text-muted-foreground tabular-nums">
                    <span className="flex items-center gap-1">
                      <CalendarDays size={11} /> Added{" "}
                      {new Date(editingRow.LoanCreatedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                    </span>
                    {editingRow.LoanUpdatedAt && (
                      <span>
                        Updated {new Date(editingRow.LoanUpdatedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {editingRow && (
            <div className="px-6 py-3.5 border-t border-border bg-card sticky bottom-0 flex flex-wrap items-center justify-between gap-2">
              {locked ? (
                <>
                  <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Lock size={11} /> {rights.canEdit ? "Viewing only — click Edit to update." : "Viewing only."}
                  </span>
                  <button type="button" onClick={closeDialog} className={cn(GRID_BTN, "ml-auto")}>Close</button>
                </>
              ) : (
                <div className="flex items-center gap-2 ml-auto">
                  <button type="button" onClick={closeDialog} className={GRID_BTN}>Cancel</button>
                  <button type="button" onClick={handleSave} disabled={saving} className={GRID_BTN_BRAND}>
                    {saving ? <Loader2 size={13} className="animate-spin" /> : <Wallet size={13} />}
                    {saving ? "Saving…" : editingRow.LoanId != null ? "Update" : "Save"}
                  </button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CrmLoanTracking;
