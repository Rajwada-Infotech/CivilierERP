// Received Payment: the list view (stats, filters, table / phone cards, paging). Moved out of ReceivedPayment.tsx as it was.
import React from "react";
import { SheetMark, statusTone } from "@/components/sheet/Sheet";
import { Input } from "@/components/ui/input";
import { format } from "date-fns";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Clock, Trash2, Pencil, Loader2, ChevronLeft, ChevronRight, Eye } from "lucide-react";
import { type ReceivedPayment, PAYMENT_MODES, fmt, modeShortLabel, EmptyState } from "./shared";
import { usePageRights } from "@/hooks/usePageRights";

export interface ReceivedPaymentListProps {
  payments: ReceivedPayment[];
  filtered: ReceivedPayment[];
  stats: { label: string; value: string; sub: string }[];
  apiLoading: boolean;
  search: string;
  setSearch: React.Dispatch<React.SetStateAction<string>>;
  filterMode: string;
  setFilterMode: React.Dispatch<React.SetStateAction<string>>;
  filterStatus: string;
  setFilterStatus: React.Dispatch<React.SetStateAction<string>>;
  currentPage: number;
  totalPages: number;
  totalCount: number;
  PAGE_SIZE: number;
  loadPayments: (page?: number) => Promise<void>;
  canEditReceipt: (p: ReceivedPayment) => boolean;
  openEdit: (p: ReceivedPayment) => void;
  deletePayment: (id: string) => Promise<void>;
  setViewingPayment: React.Dispatch<React.SetStateAction<ReceivedPayment | null>>;
  rights: ReturnType<typeof usePageRights>;
}

export function ReceivedPaymentList({ payments, filtered, stats, apiLoading, search, setSearch, filterMode, setFilterMode, filterStatus, setFilterStatus, currentPage, totalPages, totalCount, PAGE_SIZE, loadPayments, canEditReceipt, openEdit, deletePayment, setViewingPayment, rights }: ReceivedPaymentListProps) {
  return (
    <>
    {/* ── Stats ── */}
    <div className={stats.length === 4 ? "statrow four" : "statrow"}>
      {stats.map((s) => (
        <div key={s.label}>
          <p className="label">{s.label}</p>
          <p className="figure" style={{ fontSize: "clamp(20px, 2.2vw, 30px)", marginTop: 9, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.value}</p>
          <p style={{ fontSize: 11.5, color: "var(--graphite)", marginTop: 6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.sub}</p>
        </div>
      ))}
    </div>

    {/* Filters */}
    <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
      <Input
        placeholder="Search by customer, company, project, doc no…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="h-9 text-xs w-full sm:max-w-96 sm:flex-1 sm:min-w-0 border-foreground/40 bg-card"
      />
      <div className="flex gap-2">
        <Select value={filterMode} onValueChange={setFilterMode}>
          <SelectTrigger className="h-9 text-xs flex-1 sm:w-36 border-foreground/40 bg-card">
            <SelectValue placeholder="Mode" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="All">All Modes</SelectItem>
            {PAYMENT_MODES.map((m) => (
              <SelectItem key={m} value={m}>
                {m}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={filterStatus} onValueChange={setFilterStatus}>
          <SelectTrigger className="h-9 text-xs flex-1 sm:w-36 border-foreground/40 bg-card">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="All">All Statuses</SelectItem>
            <SelectItem value="Draft">Draft</SelectItem>
            <SelectItem value="Pending">Pending Approval</SelectItem>
            <SelectItem value="Approved">Approved</SelectItem>
            <SelectItem value="Rejected">Rejected</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>

    {/* Table */}
    <div className="bg-card overflow-hidden" style={{ border: "1px solid hsl(var(--foreground))" }}>
      <div className="px-3 py-3 flex items-baseline justify-between gap-3" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
        <h2 className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-foreground">Receipt register</h2>
        <span className="text-xs text-muted-foreground">{filtered.length} entries</span>
      </div>

      {apiLoading ? (
        <div className="flex items-center justify-center py-20 gap-2 text-muted-foreground text-sm">
          <Loader2 size={18} className="animate-spin" />
          Loading payments…
        </div>
      ) : payments.length === 0 ? (
        <EmptyState />
      ) : filtered.length === 0 ? (
        <div className="p-10 text-center text-muted-foreground text-sm">
          No results match your filters.
        </div>
      ) : (
        <>
          {/* Desktop */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  {[
                    { h: "No.", right: false },
                    { h: "Receipt", right: false },
                    { h: "Date", right: false },
                    { h: "Received from", right: false },
                    { h: "Company / project", right: false },
                    { h: "Into", right: false },
                    { h: "Amount", right: true },
                    { h: "Status", right: false },
                    { h: "", right: true },
                  ].map((c, i) => (
                    <th key={i} className={`px-3 py-3 whitespace-nowrap ${c.right ? "text-right" : "text-left"}`}>{c.h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((p, i) => (
                  <tr key={p.id} className="align-top">
                    <td className="px-3 py-3 font-heading text-[0.625rem] font-semibold tabular-nums text-muted-foreground">
                      {String((currentPage - 1) * PAGE_SIZE + i + 1).padStart(2, "0")}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <p className="font-heading text-[0.6875rem] font-semibold tabular-nums text-foreground">{p.docNo}</p>
                      <p className="text-[0.6875rem] text-muted-foreground mt-1.5">{p.finYear || "—"}</p>
                    </td>
                    <td className="px-3 py-3 text-[0.75rem] text-foreground tabular-nums whitespace-nowrap">
                      {p.docDate ? format(new Date(p.docDate), "dd MMM yyyy") : "—"}
                    </td>
                    <td className="px-3 py-3 max-w-[180px]">
                      <p className="text-[0.8125rem] font-semibold text-foreground truncate">{p.customerName || p.receivedFrom || "—"}</p>
                    </td>
                    <td className="px-3 py-3 max-w-[160px]">
                      <p className="text-[0.75rem] text-foreground truncate">{p.companyName || "—"}</p>
                      {p.projectName && <p className="text-[0.6875rem] text-muted-foreground mt-1 truncate">{p.projectName}</p>}
                    </td>
                    {/* How it arrived, and the account it went into */}
                    <td className="px-3 py-3 max-w-[160px]">
                      <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{modeShortLabel(p.mode)}</p>
                      <p className="text-[0.75rem] text-foreground mt-1.5 truncate">{p.depositBankName || "—"}</p>
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap font-heading text-[0.8125rem] font-semibold tabular-nums text-foreground">
                      {fmt(p.amount)}
                    </td>
                    <td className="px-3 py-3">
                      <SheetMark text={p.status || "—"} tone={statusTone(p.status || "")} />
                      {p.status === "Pending" && p.crmBookingId != null && !p.depositBankId && (
                        <p
                          className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-amber-600 mt-1.5"
                          title="CRM payment — Accounts must assign the deposit bank before approval"
                        >
                          Bank pending
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-1 justify-end">
                        <button
                          data-row-view
                          onClick={() => setViewingPayment(p)}
                          title="View (print & edit are here too)"
                          className="p-1.5 border border-border text-muted-foreground hover:text-foreground hover:border-foreground transition-colors"
                        >
                          <Eye size={12} />
                        </button>
                        {canEditReceipt(p) && (
                          <button
                            onClick={() => openEdit(p)}
                            title="Edit"
                            className="p-1.5 border border-border text-muted-foreground hover:text-foreground hover:border-foreground transition-colors"
                          >
                            <Pencil size={12} />
                          </button>
                        )}
                        {rights.canDelete && (
                          <button
                            onClick={() => deletePayment(p.id)}
                            title="Delete"
                            className="p-1.5 border border-destructive/30 text-destructive/70 hover:text-destructive hover:border-destructive transition-colors"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile */}
          <div className="sm:hidden divide-y divide-border">
            {filtered.map((p) => (
              <div key={p.id} className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs text-primary font-heading font-medium">
                      {p.docNo}
                    </p>
                    <p className="text-[0.625rem] text-muted-foreground">
                      {p.companyName} · {p.finYear}
                    </p>
                    <p className="text-sm font-semibold text-foreground">
                      {p.customerName || p.receivedFrom}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {p.projectName} ·{" "}
                      {p.docDate ? format(new Date(p.docDate), "dd/MM/yyyy") : "—"}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-base font-heading font-bold tabular-nums text-foreground">
                      {fmt(p.amount)}
                    </p>
                    <SheetMark text={p.status || "—"} tone={statusTone(p.status || "")} />
                    {p.status === "Pending" && p.crmBookingId != null && !p.depositBankId && (
                      <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-amber-600 mt-1" title="CRM payment — Accounts must assign the deposit bank before approval">Bank pending</p>
                    )}
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{modeShortLabel(p.mode)}</span>
                  <div className="flex items-center gap-1">
                    <button data-row-view
                      onClick={() => setViewingPayment(p)}
                      className="p-1.5 text-muted-foreground hover:text-foreground"
                      title="View (print & edit are here too)"
                    >
                      <Eye size={13} />
                    </button>
                    {canEditReceipt(p) && (
                      <button onClick={() => openEdit(p)} className="p-1.5 text-muted-foreground hover:text-foreground" title="Edit">
                        <Pencil size={13} />
                      </button>
                    )}
                    {p.status === "Pending" && (
                      <span
                        title="Awaiting admin approval"
                        className="p-1.5 text-amber-500/60 cursor-default inline-flex"
                      >
                        <Clock size={13} />
                      </span>
                    )}
                    {rights.canDelete && (
                      <button
                        onClick={() => deletePayment(p.id)}
                        className="p-1.5 text-muted-foreground/50 hover:text-destructive"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>

    {/* Pagination */}
    {totalPages > 1 && (
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <span className="label">
          Page {currentPage} of {totalPages} · {totalCount} in all
        </span>
        <div className="seg">
          <button onClick={() => loadPayments(currentPage - 1)} disabled={currentPage <= 1 || apiLoading} className="disabled:opacity-40" aria-label="Previous page">
            <ChevronLeft size={13} />
          </button>
          <button onClick={() => loadPayments(currentPage + 1)} disabled={currentPage >= totalPages || apiLoading} className="disabled:opacity-40" aria-label="Next page">
            <ChevronRight size={13} />
          </button>
        </div>
      </div>
    )}
    </>
  );
}
