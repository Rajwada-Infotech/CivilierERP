// The Payment page's list view: filters, the table (desktop) / cards (phone) and paging. Moved out of Payment.tsx as
// it was; Payment.tsx owns the state and the queries and passes them in.
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import React from "react";
import { usePageRights } from "@/hooks/usePageRights";
import { SheetMark, statusTone } from "@/components/sheet/Sheet";
import { formatINR as formatINRWhole } from "@/utils/formatCurrency";
import { ApprovalActions } from "@/components/ApprovalActions";
import { Edit, Trash2, AlertCircle, FileText, ChevronDown, Building2, FolderKanban, CalendarDays, Landmark, X, ChevronLeft, ChevronRight, Truck, Hash, Search, Eye, FilePenLine } from "lucide-react";
import { useAmendMode } from "@/components/amendment/useAmendMode";
import { ApprovalStatusChain } from "@/components/ApprovalStatusChain";
import { useApprovalTrailsBulk } from "@/hooks/useApprovalTrailsBulk";
import type { PaymentRecord } from "../types";
import { PaymentGRNBadges } from "../components/PaymentGRNBadges";
import { DateInput } from "@/components/ui/date-input";
import type { QueryClient } from "@tanstack/react-query";

type SupplierOption = { id: number; label: string; type?: string; category?: string | null };

const formatINR = (value: unknown, options?: { decimals?: number }) => formatINRWhole(value, { decimals: 2, ...options });

export interface PaymentListProps {
  records: PaymentRecord[];
  isLoading: boolean;
  isError: boolean;
  loadError: Error | null;
  refetchPayments: () => unknown;
  page: number;
  setPage: React.Dispatch<React.SetStateAction<number>>;
  totalPages: number;
  totalRecords: number;
  PAGE_SIZE: number;
  showFilters: boolean;
  setShowFilters: React.Dispatch<React.SetStateAction<boolean>>;
  companyFilter: string;
  setCompanyFilter: React.Dispatch<React.SetStateAction<string>>;
  setCompanyNameFilter: React.Dispatch<React.SetStateAction<string>>;
  projectFilter: string;
  setProjectFilter: React.Dispatch<React.SetStateAction<string>>;
  supplierFilter: string;
  setSupplierFilter: React.Dispatch<React.SetStateAction<string>>;
  finYearFilter: string;
  setFinYearFilter: React.Dispatch<React.SetStateAction<string>>;
  docNumberFilter: string;
  setDocNumberFilter: React.Dispatch<React.SetStateAction<string>>;
  chequeNoFilter: string;
  setChequeNoFilter: React.Dispatch<React.SetStateAction<string>>;
  dateFromFilter: string;
  setDateFromFilter: React.Dispatch<React.SetStateAction<string>>;
  dateToFilter: string;
  setDateToFilter: React.Dispatch<React.SetStateAction<string>>;
  companyOptions: { id: number; label: string }[];
  projectOptions: { id: number; label: string; belongs_to?: number | null; company_id?: number | null; tagged_company_ids?: string | null }[];
  isProjectVisibleToCompany: (p: { company_id?: number | null; tagged_company_ids?: string | null }, companyId: string | number) => boolean;
  supplierOptions: SupplierOption[];
  partyGroups: { label: string; parties: SupplierOption[] }[];
  finYearOptions: { id: number; label: string }[];
  approvalTrails: ReturnType<typeof useApprovalTrailsBulk>["trails"];
  approvalTrailsLoading: boolean;
  openViewRec: (rec: PaymentRecord) => Promise<void>;
  openEdit: (rec: PaymentRecord) => void;
  setDeleteId: React.Dispatch<React.SetStateAction<string | null>>;
  queryClient: QueryClient;
  rights: ReturnType<typeof usePageRights>;
  amend: ReturnType<typeof useAmendMode>;
}

export function PaymentList({ records, isLoading, isError, loadError, refetchPayments, page, setPage, totalPages, totalRecords, PAGE_SIZE, showFilters, setShowFilters, companyFilter, setCompanyFilter, setCompanyNameFilter, projectFilter, setProjectFilter, supplierFilter, setSupplierFilter, finYearFilter, setFinYearFilter, docNumberFilter, setDocNumberFilter, chequeNoFilter, setChequeNoFilter, dateFromFilter, setDateFromFilter, dateToFilter, setDateToFilter, companyOptions, projectOptions, isProjectVisibleToCompany, supplierOptions, partyGroups, finYearOptions, approvalTrails, approvalTrailsLoading, openViewRec, openEdit, setDeleteId, queryClient, rights, amend }: PaymentListProps) {
  return (
    <>
    {/* ── Filter Panel ── */}
    {(() => {
      const hasActiveFilters = !!(
        companyFilter ||
        projectFilter ||
        finYearFilter ||
        docNumberFilter ||
        chequeNoFilter ||
        dateFromFilter ||
        dateToFilter ||
        supplierFilter
      );
      const clearAll = () => {
        setCompanyFilter("");
        setCompanyNameFilter("");
        setProjectFilter("");
        setFinYearFilter("");
        setDocNumberFilter("");
        setChequeNoFilter("");
        setDateFromFilter("");
        setDateToFilter("");
        setSupplierFilter("");
        setPage(1);
      };
      return (
        <div className="bg-card overflow-hidden" style={{ border: "1px solid hsl(var(--foreground))" }}>
          {/* Header / toggle */}
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className="w-full flex items-center justify-between gap-3 px-4 py-3 hover:bg-muted/30 transition-colors"
          >
            <div className="flex items-center gap-2">
              <Search size={12} className="text-muted-foreground" />
              <span className="font-heading text-[0.625rem] font-semibold text-foreground uppercase tracking-[0.12em]">
                Filters
              </span>
              {hasActiveFilters && (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded-none text-[0.625rem] font-heading font-semibold bg-foreground text-card">
                  {
                    [
                      companyFilter,
                      projectFilter,
                      finYearFilter,
                      docNumberFilter,
                      chequeNoFilter,
                      dateFromFilter,
                      dateToFilter,
                      supplierFilter,
                    ].filter(Boolean).length
                  }{" "}
                  active
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {hasActiveFilters && (
                <span
                  role="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    clearAll();
                  }}
                  className="text-[0.6875rem] text-destructive/70 hover:text-destructive font-heading transition-colors cursor-pointer"
                >
                  Clear all
                </span>
              )}
              <ChevronDown
                size={13}
                className={`text-muted-foreground transition-transform duration-200 ${showFilters ? "rotate-180" : ""}`}
              />
            </div>
          </button>

          {/* Collapsible grid */}
          {showFilters && (
            <div className="border-t border-border px-4 py-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-4">
                {/* 1. Company */}
                <div className="space-y-1.5">
                  <label className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                    <Building2 size={10} /> Company
                  </label>
                  <div className="relative">
                    <select
                      value={companyFilter}
                      onChange={(e) => {
                        const val = e.target.value;
                        setCompanyFilter(val);
                        const label = val
                          ? (companyOptions.find(
                              (c) => String(c.id) === val,
                            )?.label ?? val)
                          : "";
                        setCompanyNameFilter(label);
                        // Clear project filter if it doesn't belong to new company
                        if (projectFilter && val) {
                          const stillValid = projectOptions.some(
                            (p) =>
                              p.label === projectFilter &&
                              (p.belongs_to === Number(val) ||
                                isProjectVisibleToCompany(p, Number(val))),
                          );
                          if (!stillValid) setProjectFilter("");
                        }
                        setPage(1);
                      }}
                      className="w-full appearance-none pl-3 pr-7 py-2 rounded-lg border border-border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">All Companies</option>
                      {companyOptions.map((c) => (
                        <option key={c.id} value={String(c.id)}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      size={11}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                    />
                  </div>
                </div>

                {/* 2. Project */}
                <div className="space-y-1.5">
                  <label className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                    <FolderKanban size={10} /> Project
                  </label>
                  <div className="relative">
                    <select
                      value={projectFilter}
                      onChange={(e) => {
                        setProjectFilter(e.target.value);
                        setPage(1);
                      }}
                      className="w-full appearance-none pl-3 pr-7 py-2 rounded-lg border border-border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">All Projects</option>
                      {(companyFilter
                        ? projectOptions.filter(
                            (p) =>
                              p.belongs_to === Number(companyFilter) ||
                              isProjectVisibleToCompany(p, Number(companyFilter)),
                          )
                        : projectOptions
                      ).map((p) => (
                        <option key={p.id} value={p.label}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      size={11}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                    />
                  </div>
                </div>

                {/* 3. Fin Year */}
                <div className="space-y-1.5">
                  <label className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                    <CalendarDays size={10} /> Fin Year
                  </label>
                  <div className="relative">
                    <select
                      value={finYearFilter}
                      onChange={(e) => {
                        setFinYearFilter(e.target.value);
                        setPage(1);
                      }}
                      className="w-full appearance-none pl-3 pr-7 py-2 rounded-lg border border-border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">All Fin Years</option>
                      {finYearOptions.map((y) => (
                        <option key={y.id} value={y.label}>
                          {y.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      size={11}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                    />
                  </div>
                </div>

                {/* 4. Document Number */}
                <div className="space-y-1.5">
                  <label className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                    <Hash size={10} /> Document Number
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      placeholder="e.g. PAY-2024-001"
                      value={docNumberFilter}
                      onChange={(e) => {
                        setDocNumberFilter(e.target.value);
                        setPage(1);
                      }}
                      className="w-full pl-3 pr-7 py-2 rounded-lg border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                    {docNumberFilter && (
                      <button
                        onClick={() => {
                          setDocNumberFilter("");
                          setPage(1);
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                </div>

                {/* 4b. Cheque Number */}
                <div className="space-y-1.5">
                  <label className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                    <Landmark size={10} /> Cheque Number
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="e.g. 004512 (any part)"
                      aria-label="Cheque number"
                      value={chequeNoFilter}
                      onChange={(e) => {
                        setChequeNoFilter(e.target.value);
                        setPage(1);
                      }}
                      className="w-full pl-3 pr-7 py-2 rounded-lg border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                    {chequeNoFilter && (
                      <button
                        type="button"
                        aria-label="Clear cheque number"
                        onClick={() => {
                          setChequeNoFilter("");
                          setPage(1);
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                </div>

                {/* 5. Payment Date range */}
                <div className="space-y-1.5">
                  <label className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                    <FileText size={10} /> Date From
                  </label>
                  <div className="relative">
                    <DateInput
                      value={dateFromFilter}
                      max={dateToFilter || undefined}
                      onChange={(e) => {
                        setDateFromFilter(e.target.value);
                        setPage(1);
                      }}
                      className="w-full pl-3 pr-7 py-2 rounded-lg border border-border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 transition [&::-webkit-calendar-picker-indicator]:opacity-60 [&::-webkit-calendar-picker-indicator]:invert [&::-webkit-calendar-picker-indicator]:cursor-pointer"
                    />
                    {dateFromFilter && (
                      <button
                        onClick={() => {
                          setDateFromFilter("");
                          setPage(1);
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                </div>

                {/* 5b. Payment Date range — To */}
                <div className="space-y-1.5">
                  <label className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                    <FileText size={10} /> Date To
                  </label>
                  <div className="relative">
                    <DateInput
                      value={dateToFilter}
                      min={dateFromFilter || undefined}
                      onChange={(e) => {
                        setDateToFilter(e.target.value);
                        setPage(1);
                      }}
                      className="w-full pl-3 pr-7 py-2 rounded-lg border border-border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 transition [&::-webkit-calendar-picker-indicator]:opacity-60 [&::-webkit-calendar-picker-indicator]:invert [&::-webkit-calendar-picker-indicator]:cursor-pointer"
                    />
                    {dateToFilter && (
                      <button
                        onClick={() => {
                          setDateToFilter("");
                          setPage(1);
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                </div>

                {/* 6. Supplier / Contractor / Broker */}
                <div className="space-y-1.5">
                  <label className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                    <Truck size={10} /> Supplier / Contractor / Broker
                  </label>
                  <div className="relative">
                    {/* One dropdown of every party, grouped, with its own search box; the value is the party's
                        id, which the server matches against the payment's party and its invoice's supplier. */}
                    <SearchableNativeSelect
                      value={supplierFilter}
                      searchPlaceholder="Search supplier, contractor, broker…"
                      onChange={(e) => {
                        setSupplierFilter(e.target.value);
                        setPage(1);
                      }}
                      className="w-full text-xs"
                    >
                      <option value="">All parties</option>
                      {partyGroups.map((g) => (
                        <optgroup key={g.label} label={g.label}>
                          {g.parties.map((s) => (
                            <option key={s.id} value={String(s.id)}>
                              {s.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </SearchableNativeSelect>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Active filter chips — always visible when filters set */}
          {hasActiveFilters && (
            <div className="flex flex-wrap gap-1.5 px-4 pb-3 border-t border-border/50 pt-2.5">
              {companyFilter &&
                (() => {
                  const co = companyOptions.find(
                    (c) => String(c.id) === companyFilter,
                  );
                  return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-none text-[0.625rem] font-heading bg-primary/10 text-primary border border-primary/20">
                      <Building2 size={9} />
                      {co?.label || companyFilter}
                      <button
                        onClick={() => {
                          setCompanyFilter("");
                          setCompanyNameFilter("");
                          setPage(1);
                        }}
                        className="ml-0.5 hover:text-destructive"
                      >
                        <X size={9} />
                      </button>
                    </span>
                  );
                })()}
              {projectFilter && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-none text-[0.625rem] font-heading bg-muted/60 text-foreground border border-border">
                  <FolderKanban size={9} />
                  {projectFilter}
                  <button
                    onClick={() => {
                      setProjectFilter("");
                      setPage(1);
                    }}
                    className="ml-0.5 hover:text-destructive"
                  >
                    <X size={9} />
                  </button>
                </span>
              )}
              {finYearFilter && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-none text-[0.625rem] font-heading bg-[#ffe2021a] text-amber-600 border border-amber-500/20">
                  <CalendarDays size={9} />
                  FY {finYearFilter}
                  <button
                    onClick={() => {
                      setFinYearFilter("");
                      setPage(1);
                    }}
                    className="ml-0.5 hover:text-destructive"
                  >
                    <X size={9} />
                  </button>
                </span>
              )}
              {docNumberFilter && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-none text-[0.625rem] font-heading bg-primary/10 text-foreground border border-foreground/40">
                  <Hash size={9} />
                  {docNumberFilter}
                  <button
                    onClick={() => {
                      setDocNumberFilter("");
                      setPage(1);
                    }}
                    className="ml-0.5 hover:text-destructive"
                  >
                    <X size={9} />
                  </button>
                </span>
              )}
              {chequeNoFilter && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-none text-[0.625rem] font-heading bg-amber-500/10 text-amber-600 border border-amber-500/20">
                  <Landmark size={9} />
                  Cheque: {chequeNoFilter}
                  <button
                    onClick={() => {
                      setChequeNoFilter("");
                      setPage(1);
                    }}
                    className="ml-0.5 hover:text-destructive"
                  >
                    <X size={9} />
                  </button>
                </span>
              )}
              {(dateFromFilter || dateToFilter) && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-none text-[0.625rem] font-heading bg-primary/10 text-foreground border border-foreground/40">
                  <FileText size={9} />
                  Date: {dateFromFilter || "…"} – {dateToFilter || "…"}
                  <button
                    onClick={() => {
                      setDateFromFilter("");
                      setDateToFilter("");
                      setPage(1);
                    }}
                    className="ml-0.5 hover:text-destructive"
                  >
                    <X size={9} />
                  </button>
                </span>
              )}
              {supplierFilter && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-none text-[0.625rem] font-heading bg-primary/10 text-foreground border border-foreground/40">
                  <Truck size={9} />
                  {supplierOptions.find((s) => String(s.id) === supplierFilter)?.label ?? supplierFilter}
                  <button
                    onClick={() => {
                      setSupplierFilter("");
                      setPage(1);
                    }}
                    className="ml-0.5 hover:text-destructive"
                  >
                    <X size={9} />
                  </button>
                </span>
              )}
            </div>
          )}
        </div>
      );
    })()}

    {isLoading && (
      <div className="text-center py-16 text-muted-foreground text-sm">
        <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-3" />
        Loading payments…
      </div>
    )}

    {isError && (
      <div className="text-center py-16 text-sm space-y-3">
        <p className="text-destructive">
          {/too many requests|429/i.test(loadError?.message ?? "")
            ? "Too many requests just now - the server asks for a short pause. Try again in a few seconds."
            : /log ?in|session|token|unauthori[sz]ed|401/i.test(loadError?.message ?? "")
              ? "Your session has ended. Please log in again."
              : `Couldn't load payments${loadError?.message ? `: ${loadError.message}` : "."}`}
        </p>
        <button
          type="button"
          onClick={() => void refetchPayments()}
          className="px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-muted transition-colors"
        >
          Try again
        </button>
      </div>
    )}

    {!isLoading && !isError && (
      <div className="bg-card overflow-hidden" style={{ border: "1px solid hsl(var(--foreground))" }}>
        {/* Mobile cards — the desktop table switches over at lg
            (1024px), not sm (640px): six columns (Payment Purpose,
            Doc No, Expense Ref, Amount, Status, Actions) genuinely
            don't fit in the 640-1024px range, where the header row
            used to render as an illegible squeeze (e.g. "Amount"
            and "Status" crowding together with no visible gap). */}
        <div className="lg:hidden divide-y divide-border">
          {records.length === 0 && (
            <div className="text-center py-14 text-muted-foreground text-sm">
              <AlertCircle
                size={20}
                className="mx-auto mb-2 opacity-30"
              />
              No payments yet.
            </div>
          )}
          {records.map((rec) => (
            <div key={rec.id} className="p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-heading font-semibold text-sm text-foreground truncate">
                  {rec.paymentName}
                </span>
                <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{rec.mode || "—"}</span>
              </div>
              {rec.paidTo && (
                <p className="text-xs text-muted-foreground truncate">
                  Paid to{" "}
                  <span className="text-foreground font-medium">
                    {rec.paidTo}
                  </span>
                </p>
              )}
              {rec.docNo && (
                <span className="inline-block font-heading tabular-nums text-[0.6875rem] bg-primary/10 text-foreground border border-foreground/40 px-2 py-0.5 rounded-md">
                  {rec.docNo}
                </span>
              )}
              {rec.expenseRef && (
                <span className="inline-block font-heading tabular-nums text-[0.6875rem] bg-primary/10 text-primary border border-primary/20 px-2 py-0.5 rounded-md">
                  {rec.expenseRef}
                </span>
              )}
              {rec.chequeNo && (
                <span className="inline-block font-heading tabular-nums text-[0.6875rem] bg-primary/10 text-foreground border border-foreground/40 px-2 py-0.5 rounded-md">
                  Chq #{rec.chequeNo}
                </span>
              )}
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{rec.date}</span>
                <span className="font-heading tabular-nums font-semibold text-foreground">
                  {formatINR(rec.amount ?? 0)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-col gap-1">
                  <ApprovalStatusChain
                    table="NewPayment"
                    recordId={rec.id}
                    fallback={<SheetMark text={rec.status || "—"} tone={statusTone(rec.status || "")} />}
                    preloaded={approvalTrails.get(String(rec.id)) ?? null}
                    preloadedLoading={approvalTrailsLoading}
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <ApprovalActions
                    status={rec.status}
                    recordId={Number(rec.id)}
                    endpoint="/api/new-payment"
                    submitOnly
                    onSuccess={() => {
                      queryClient.invalidateQueries({
                        queryKey: ["payments"],
                        exact: false,
                      });
                      queryClient.invalidateQueries({
                        queryKey: ["expense-options-payment"],
                      });
                      refetchPayments();
                      window.dispatchEvent(
                        new CustomEvent("approval-action"),
                      );
                    }}
                  />
                  <button data-row-view
                    onClick={() => openViewRec(rec)}
                    title="View details"
                    className="p-1.5 rounded-md border border-border text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                  >
                    <Eye size={12} />
                  </button>
                  {rights.canEdit && (
                    <button
                      onClick={() => openEdit(rec)}
                      title="Edit"
                      className="p-1.5 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    >
                      <Edit size={12} />
                    </button>
                  )}
                  {rights.canEdit && rec.status === "Approved" && (
                    <button
                      onClick={() => { amend.start(rec.id); openEdit(rec); }}
                      title="Amend — change it with a reason; applies once approved"
                      aria-label="Amend"
                      className="p-1.5 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    >
                      <FilePenLine size={12} />
                    </button>
                  )}
                  {rights.canDelete && (
                    <button
                      onClick={() => setDeleteId(rec.id)}
                      className="p-1.5 rounded-md border border-destructive/30 text-destructive/70 hover:text-destructive hover:bg-destructive/10 transition-colors"
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Desktop table — compact, no horizontal scroll. Matches
            the lg breakpoint on the mobile-cards wrapper above. */}
        <div className="hidden lg:block">
          <table className="w-full text-sm table-fixed" style={{ borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
                {[
                  { h: "No.", w: "5%", right: false },
                  { h: "Payment", w: "24%", right: false },
                  { h: "Date", w: "10%", right: false },
                  { h: "Document", w: "15%", right: false },
                  { h: "Against", w: "16%", right: false },
                  { h: "Amount", w: "11%", right: true },
                  { h: "Status", w: "10%", right: false },
                  { h: "", w: "9%", right: true },
                ].map((c, i) => (
                  <th
                    key={i}
                    className={`px-3 py-3 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground ${c.right ? "text-right" : "text-left"}`}
                    style={{ width: c.w }}
                  >
                    {c.h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {records.length === 0 && (
                <tr>
                  <td colSpan={8} className="text-center py-14 text-muted-foreground text-sm">
                    <AlertCircle size={18} className="mx-auto mb-2 opacity-30" />
                    No payments yet. Click "New Payment" to get started.
                  </td>
                </tr>
              )}
              {records.map((rec, rowIndex) => {
                const ref = rec.chequeNo ? `Chq #${rec.chequeNo}` : rec.neftNumber || rec.upiTransactionId || rec.rtgsReference || rec.impsReference || rec.cardReference;
                const shown = rec.displayStatus || rec.status || "";
                const stopped = /bounce|cancel|reject|fail/i.test(shown);
                const waiting = /pending|issued|draft|submitted|reissued/i.test(shown);
                const when = rec.date ? new Date(`${String(rec.date).slice(0, 10)}T12:00:00`) : null;
                return (
                  <tr
                    key={rec.id}
                    className="hover:bg-primary/[0.06] transition-colors align-top"
                    style={{ borderBottom: "1px solid hsl(var(--border) / 0.6)" }}
                  >
                    {/* Running number on this page of the list */}
                    <td className="px-3 py-3 font-heading text-[0.625rem] font-semibold tabular-nums text-muted-foreground">
                      {String((page - 1) * PAGE_SIZE + rowIndex + 1).padStart(2, "0")}
                    </td>
                    {/* What it was for, and who was paid */}
                    <td className="px-3 py-3">
                      <p className="font-semibold text-foreground text-[0.8125rem] truncate">{rec.paymentName || "—"}</p>
                      {rec.paidTo && <p className="text-[0.6875rem] text-muted-foreground mt-1 truncate">to {rec.paidTo}</p>}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-[0.75rem] text-foreground tabular-nums">
                      {when && !Number.isNaN(when.getTime()) ? when.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : rec.date || "—"}
                    </td>
                    {/* Document number, then how it was paid */}
                    <td className="px-3 py-3">
                      <p className="font-heading text-[0.6875rem] font-semibold tabular-nums text-foreground truncate">{rec.docNo || "—"}</p>
                      <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground mt-1.5 truncate">
                        {rec.mode || "—"}{rec.bankName ? ` · ${rec.bankName}` : ""}
                      </p>
                      {ref && <p className="font-heading text-[0.6875rem] font-semibold tabular-nums text-foreground mt-1.5 truncate">{ref}</p>}
                    </td>
                    {/* The invoice or journal voucher it settles */}
                    <td className="px-3 py-3">
                      {rec.expenseRef || rec.jvNo ? (
                        <p className="font-heading text-[0.6875rem] font-semibold tabular-nums text-primary truncate">{rec.expenseRef || rec.jvNo}</p>
                      ) : rec.mergedDocNos && rec.mergedDocNos.length > 0 ? (
                        // A merged payment settles several invoices — each one listed.
                        <div className="space-y-0.5">
                          {rec.mergedDocNos.map((d) => (
                            <p key={d} className="font-heading text-[0.6875rem] font-semibold tabular-nums text-primary truncate">{d}</p>
                          ))}
                        </div>
                      ) : (
                        <span className="text-muted-foreground text-xs">—</span>
                      )}
                      <div className="mt-1">
                        <PaymentGRNBadges expenseId={rec.expenseId || ""} />
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap font-heading text-[0.8125rem] font-semibold tabular-nums text-foreground">
                      {formatINR(rec.amount ?? 0)}
                    </td>
                    {/* Status: a solid mark is settled, a hatched one is in progress, red has stopped */}
                    <td className="px-3 py-3">
                      <span
                        className="inline-flex items-center gap-1.5 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em]"
                        style={{ color: stopped ? "hsl(var(--destructive))" : "hsl(var(--foreground))" }}
                      >
                        <i
                          className="shrink-0"
                          style={{
                            width: 8,
                            height: 8,
                            border: `1px solid ${stopped ? "hsl(var(--destructive))" : "hsl(var(--foreground))"}`,
                            background: stopped
                              ? "hsl(var(--destructive))"
                              : waiting
                                ? "repeating-linear-gradient(135deg, hsl(var(--foreground)) 0, hsl(var(--foreground)) 1px, transparent 1px, transparent 3px)"
                                : "hsl(var(--primary))",
                          }}
                        />
                        {shown || "—"}
                      </span>
                      {rec.status === "Pending" && (
                        <div className="mt-1.5">
                          <ApprovalStatusChain
                            table="NewPayment"
                            recordId={rec.id}
                            preloaded={approvalTrails.get(String(rec.id)) ?? null}
                            preloadedLoading={approvalTrailsLoading}
                          />
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-1 justify-end flex-wrap">
                        <ApprovalActions
                          status={rec.status}
                          recordId={Number(rec.id)}
                          endpoint="/api/new-payment"
                          submitOnly
                          onSuccess={() => {
                            queryClient.invalidateQueries({ queryKey: ["payments"], exact: false });
                            queryClient.invalidateQueries({ queryKey: ["expense-options-payment"] });
                            refetchPayments();
                            window.dispatchEvent(new CustomEvent("approval-action"));
                          }}
                        />
                        <button
                          data-row-view
                          onClick={() => openViewRec(rec)}
                          title="View details"
                          className="p-1.5 border border-border text-muted-foreground hover:text-foreground hover:border-foreground transition-colors"
                        >
                          <Eye size={12} />
                        </button>
                        {rights.canEdit && (
                          <button
                            onClick={() => openEdit(rec)}
                            title="Edit"
                            className="p-1.5 border border-border text-muted-foreground hover:text-foreground hover:border-foreground transition-colors"
                          >
                            <Edit size={12} />
                          </button>
                        )}
                        {rights.canEdit && rec.status === "Approved" && (
                          <button
                            onClick={() => { amend.start(rec.id); openEdit(rec); }}
                            title="Amend — change it with a reason; applies once approved"
                            aria-label="Amend"
                            className="p-1.5 border border-border text-muted-foreground hover:text-foreground hover:border-foreground transition-colors"
                          >
                            <FilePenLine size={12} />
                          </button>
                        )}
                        {rights.canDelete && (
                          <button
                            onClick={() => setDeleteId(rec.id)}
                            title="Delete"
                            className="p-1.5 border border-destructive/30 text-destructive/70 hover:text-destructive hover:border-destructive transition-colors"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    )}

    {/* Pagination */}
    {totalPages > 1 && (
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="label">
          Page {page} of {totalPages} · {totalRecords} in all
        </p>
        <div className="seg">
          <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} className="disabled:opacity-40" aria-label="Previous page">
            <ChevronLeft size={13} />
          </button>
          {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
            const pg = page <= 3 ? i + 1 : page - 2 + i;
            if (pg < 1 || pg > totalPages) return null;
            return (
              <button key={pg} onClick={() => setPage(pg)} className={pg === page ? "on" : undefined}>
                {pg}
              </button>
            );
          })}
          <button onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="disabled:opacity-40" aria-label="Next page">
            <ChevronRight size={13} />
          </button>
        </div>
      </div>
    )}
    </>
  );
}
