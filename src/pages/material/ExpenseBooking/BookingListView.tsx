// The Invoice (expense booking) page's list view: stat cards, toolbar, table / cards and paging. Moved out of
// MaterialExpenseBooking.tsx as it was; the page owns the state and passes it in.
import React from "react";
import { SheetMark, statusTone } from "@/components/sheet/Sheet";
import { useFinYear } from "@/contexts/FinYearContext";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Trash2, Eye } from "lucide-react";
import { useAmendMode } from "@/components/amendment/useAmendMode";
import { ApprovalActions } from "@/components/ApprovalActions";
import { RecordCard } from "./RecordCard";
import { ApprovalStatusChain } from "@/components/ApprovalStatusChain";
import { useApprovalTrailsBulk } from "@/hooks/useApprovalTrailsBulk";
import { fmt } from "./helpers";
import type { ExpenseRecord } from "./types";
import { usePageRights } from "@/hooks/usePageRights";
import { PAGE_SIZE } from "./constants";
import { LinkedDocBadge } from "./PickerPrimitives";
import { computeEffectiveNet } from "./effectiveNet";
import { ExpenseBookingStatCards } from "./ExpenseBookingStatCards";
import { BookingListToolbar } from "./BookingListToolbar";
import { BookingPagination } from "./BookingPagination";
import type { CompanyOption, ProjectOption } from "./types";

export interface BookingListViewProps {
  records: ExpenseRecord[];
  filteredRecords: ExpenseRecord[];
  loading: boolean;
  totalNet: number;
  pendingCount: number;
  approvedCount: number;
  emiCount: number;
  listRates: { gst: boolean; tds: boolean };
  page: number;
  totalPages: number;
  totalRecords: number;
  fetchRecords: (p?: number) => Promise<void>;
  statusFilter: string;
  setStatusFilter: React.Dispatch<React.SetStateAction<string>>;
  companyFilter: string;
  handleCompanyFilterChange: (val: string) => void;
  projectFilter: string;
  setProjectFilter: React.Dispatch<React.SetStateAction<string>>;
  vendorFilter: string;
  setVendorFilter: React.Dispatch<React.SetStateAction<string>>;
  finYearFilter: string;
  setFinYearFilter: React.Dispatch<React.SetStateAction<string>>;
  docNoFilter: string;
  setDocNoFilter: React.Dispatch<React.SetStateAction<string>>;
  dateFromFilter: string;
  setDateFromFilter: React.Dispatch<React.SetStateAction<string>>;
  dateToFilter: string;
  setDateToFilter: React.Dispatch<React.SetStateAction<string>>;
  companyOptions: CompanyOption[];
  projectOptions: ProjectOption[];
  filterProjectOptions: ProjectOption[];
  vendorOptions: { id: number; label: string; paymentTerms: string | null }[];
  finYears: ReturnType<typeof useFinYear>["finYears"];
  approvalTrail: ExpenseRecord["approvalTrail"];
  expenseApprovalTrails: ReturnType<typeof useApprovalTrailsBulk>["trails"];
  expenseApprovalTrailsLoading: boolean;
  openEditForm: (rec: ExpenseRecord) => Promise<void>;
  openPreview: (rec: ExpenseRecord | null) => void;
  requestDelete: (id: string) => Promise<void>;
  rights: ReturnType<typeof usePageRights>;
  amend: ReturnType<typeof useAmendMode>;
}

export function BookingListView({ records, filteredRecords, loading, totalNet, pendingCount, approvedCount, emiCount, listRates, page, totalPages, totalRecords, fetchRecords, statusFilter, setStatusFilter, companyFilter, handleCompanyFilterChange, projectFilter, setProjectFilter, vendorFilter, setVendorFilter, finYearFilter, setFinYearFilter, docNoFilter, setDocNoFilter, dateFromFilter, setDateFromFilter, dateToFilter, setDateToFilter, companyOptions, projectOptions, filterProjectOptions, vendorOptions, finYears, approvalTrail, expenseApprovalTrails, expenseApprovalTrailsLoading, openEditForm, openPreview, requestDelete, rights, amend }: BookingListViewProps) {
  return (
    <>
    {!loading && records.length > 0 && (
      <ExpenseBookingStatCards
        totalNet={totalNet}
        approvedCount={approvedCount}
        pendingCount={pendingCount}
        emiCount={emiCount}
      />
    )}
    {loading && (
      <div className="text-center py-16 text-muted-foreground text-sm">
        <div className="w-6 h-6 border-2 border-foreground border-t-transparent rounded-full animate-spin mx-auto mb-3" />
        Loading invoices…
      </div>
    )}
    {!loading && (
      <>
        <Card className="border-foreground bg-card shadow-none">
          <CardHeader className="pb-3 border-b border-foreground">
            <BookingListToolbar
              totalRecords={totalRecords}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              finYearOptions={finYears.map((fy) => fy.year)}
              finYearFilter={finYearFilter}
              onFinYearFilterChange={setFinYearFilter}
              dateFrom={dateFromFilter}
              dateTo={dateToFilter}
              onDateFromChange={setDateFromFilter}
              onDateToChange={setDateToFilter}
              companyOptions={companyOptions}
              companyFilter={companyFilter}
              onCompanyFilterChange={handleCompanyFilterChange}
              projectOptions={filterProjectOptions}
              projectFilter={projectFilter}
              onProjectFilterChange={setProjectFilter}
              docNoFilter={docNoFilter}
              onDocNoFilterChange={setDocNoFilter}
              vendorOptions={vendorOptions}
              vendorFilter={vendorFilter}
              onVendorFilterChange={setVendorFilter}
            />
          </CardHeader>
          <CardContent className="p-0">
            {/* Mobile cards */}
            <div className="flex flex-col gap-3 sm:hidden p-3">
              {filteredRecords.length === 0 && (
                <div className="text-center py-16 text-muted-foreground text-sm border rounded-xl border-dashed border-border">
                  {statusFilter !== "All"
                    ? `No bookings with status "${statusFilter}". Try a different filter.`
                    : `No bookings yet. Click 'New Invoice' to get started.`}
                </div>
              )}
              {filteredRecords.map((rec, index) => (
                <RecordCard
                  key={
                    rec.id
                      ? `booking-card-${rec.id}`
                      : `booking-card-${index}`
                  }
                  rec={rec}
                  onEdit={() => openEditForm(rec)}
                  onAmend={() => { amend.start(rec.id); void openEditForm(rec); }}
                  onPreview={() => openPreview(rec)}
                  onDelete={() => requestDelete(rec.id)}
                  onApprovalSuccess={fetchRecords}
                  canEdit={rights.canEdit}
                  canPostApprove={rights.canPostApprove}
                  canDelete={rights.canDelete}
                  approvalTrail={expenseApprovalTrails.get(String(rec.id)) ?? null}
                  approvalTrailLoading={expenseApprovalTrailsLoading}
                />
              ))}
            </div>

            {/* Records table */}
            <div className="hidden sm:block">
              {/* Table still scrolls horizontally on narrow
                  viewports — just without the visible scrollbar
                  track taking up a row of its own. */}
              <div className="rounded-md [&>div]:[scrollbar-width:none] [&>div]:[-ms-overflow-style:none] [&>div::-webkit-scrollbar]:hidden">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[4%]">No.</TableHead>
                      <TableHead className="w-[18%]">Invoice</TableHead>
                      <TableHead className="w-[16%]">Vendor</TableHead>
                      <TableHead className="w-[12%] hidden xl:table-cell">Company / project</TableHead>
                      <TableHead className="w-[10%] text-right">Basic</TableHead>
                      {listRates.gst && <TableHead className="w-[7%] text-right hidden md:table-cell">GST</TableHead>}
                      {listRates.tds && <TableHead className="w-[8%] text-right hidden md:table-cell">TDS</TableHead>}
                      <TableHead className="w-[11%] text-right">Net</TableHead>
                      <TableHead className="w-[11%] hidden lg:table-cell">Against</TableHead>
                      <TableHead className="w-[9%]">Status</TableHead>
                      <TableHead className="w-[8%]" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredRecords.map((rec, index) => {
                      // For GRN-linked records, recompute from grnTotalAmount + billing terms
                      // with correct pre/post-GST split (avoids stale ENetAmount from DB).
                      // For all others, use computeBreakdown on stored basicAmount.
                      // Net of TDS too — matches the export column and the Payment
                      // page's own "Amount Payable (After TDS)" figure, instead of
                      // showing the pre-TDS gross like this row used to.
                      const effectiveNet = computeEffectiveNet(rec);
                      const isDraft = rec.status === "Draft";
                      // For GRN records, derive original base from grnTotalAmount
                      // since rec.basicAmount may be stale from old saves.
                      const basic = (() => {
                        if (rec.eSourceType === "GRN" && rec.grnTotalAmount != null) {
                          const gstRate = (rec.igstRate ?? 0) > 0 ? rec.igstRate ?? 0 : (rec.cgstRate ?? 0) + (rec.sgstRate ?? 0);
                          const base = gstRate > 0 ? rec.grnTotalAmount / (1 + gstRate / 100) : rec.grnTotalAmount;
                          return Math.round(base * 100) / 100;
                        }
                        return rec.basicAmount;
                      })();
                      return (
                        <TableRow
                          key={rec.id ? `booking-row-${rec.id}` : `booking-row-${index}`}
                          className={`cursor-pointer align-top ${isDraft ? "opacity-75" : ""}`}
                          onClick={() => openPreview(rec)}
                        >
                          <TableCell className="py-3 font-heading text-[0.625rem] font-semibold tabular-nums text-muted-foreground">
                            {String((page - 1) * PAGE_SIZE + index + 1).padStart(2, "0")}
                          </TableCell>
                          <TableCell className="py-3">
                            <p className="font-heading text-[0.6875rem] font-semibold tabular-nums text-foreground leading-tight max-w-[190px] truncate" title={rec.bookingReference || ""}>
                              {rec.bookingReference || "—"}
                            </p>
                            <p className="text-[0.6875rem] text-muted-foreground mt-1.5 truncate">
                              {[rec.bookingDate, rec.docTypeName].filter(Boolean).join(" · ") || "—"}
                            </p>
                            {rec.emi?.enabled ? (
                              <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground mt-1">
                                EMI · {rec.emi.installmentCount} installments
                              </p>
                            ) : null}
                          </TableCell>
                          <TableCell className="py-3 max-w-[150px]">
                            <p className="text-[0.8125rem] font-semibold text-foreground truncate">{rec.supplier || "—"}</p>
                            {rec.supplierGstRegistered !== undefined ? (
                              <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground mt-1.5">
                                {rec.supplierGstRegistered ? "GST bill" : "Non-GST bill"}
                              </p>
                            ) : null}
                          </TableCell>
                          <TableCell className="hidden xl:table-cell py-3">
                            <p className="text-[0.75rem] text-foreground truncate max-w-[130px]">{rec.companyName || "—"}</p>
                            <p className="text-[0.6875rem] text-muted-foreground mt-1 truncate max-w-[130px]">{rec.projectName || "—"}</p>
                          </TableCell>
                          <TableCell className="py-3 text-right whitespace-nowrap text-[0.75rem] tabular-nums text-muted-foreground">
                            {isDraft ? "—" : `₹${fmt(basic)}`}
                          </TableCell>
                          {listRates.gst && (
                          <TableCell className="py-3 text-right text-[0.75rem] tabular-nums text-muted-foreground hidden md:table-cell">
                            {isDraft ? "—" : (rec.igstRate ?? 0) > 0 ? <span title="IGST (interstate)">{rec.igstRate}%</span> : `${(rec.cgstRate ?? 0) + (rec.sgstRate ?? 0)}%`}
                          </TableCell>
                          )}
                          {listRates.tds && (
                          <TableCell className="py-3 text-right text-[0.75rem] tabular-nums text-muted-foreground hidden md:table-cell whitespace-nowrap">
                            {isDraft || !(rec.tdsAmount ?? 0) ? "—" : (
                              <span title={rec.tdsName || "TDS deducted"}>
                                {rec.tdsPercentage != null ? `${rec.tdsPercentage}%` : ""}
                                <span className="block text-[0.6875rem]">−₹{fmt(rec.tdsAmount ?? 0)}</span>
                              </span>
                            )}
                          </TableCell>
                          )}
                          <TableCell className="py-3 text-right whitespace-nowrap font-heading text-[0.8125rem] font-semibold tabular-nums text-foreground">
                            ₹{fmt(effectiveNet)}
                          </TableCell>
                          <TableCell className="hidden lg:table-cell py-3 min-w-[100px]">
                            <LinkedDocBadge
                              eSourceType={rec.eSourceType}
                              sourceDocNo={rec.sourceDocNo}
                              linkedPODocNo={rec.linkedPODocNo}
                              linkedGrnDocNos={rec.linkedGrnDocNos}
                            />
                          </TableCell>
                          <TableCell className="py-3">
                            {isDraft ? <div className="mb-1"><SheetMark text="Items pending" tone="waiting" /></div> : null}
                            <ApprovalStatusChain
                              table="ExpenseBooking"
                              recordId={rec.id}
                              fallback={<SheetMark text={rec.status || "—"} tone={statusTone(rec.status || "")} />}
                              preloaded={expenseApprovalTrails.get(String(rec.id)) ?? null}
                              preloadedLoading={expenseApprovalTrailsLoading}
                            />
                          </TableCell>
                          <TableCell className="py-3" onClick={(e) => e.stopPropagation()}>
                            <div className="flex gap-1 items-center justify-end">
                              <ApprovalActions
                                status={rec.status}
                                recordId={rec.id}
                                endpoint="/api/expense-booking"
                                submitOnly
                                onSuccess={() => fetchRecords(page)}
                              />
                              <button
                                data-row-view
                                type="button"
                                className="p-1.5 border border-border text-muted-foreground hover:text-foreground hover:border-foreground transition-colors"
                                onClick={() => openPreview(rec)}
                                title="Preview"
                              >
                                <Eye size={12} />
                              </button>
                              {rights.canDelete && (
                                <button
                                  type="button"
                                  className="p-1.5 border border-destructive/30 text-destructive/70 hover:text-destructive hover:border-destructive transition-colors"
                                  onClick={() => requestDelete(rec.id)}
                                  title="Delete"
                                >
                                  <Trash2 size={12} />
                                </button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                    {filteredRecords.length === 0 && (
                      <TableRow>
                        <TableCell
                          colSpan={8 + (listRates.gst ? 1 : 0) + (listRates.tds ? 1 : 0)}
                          className="text-center py-14 text-muted-foreground text-sm"
                        >
                          {statusFilter !== "All"
                            ? `No bookings with status "${statusFilter}". Try a different filter.`
                            : `No bookings yet. Click "New Invoice" to get started.`}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>

            {/* Pagination */}
            <BookingPagination
              page={page}
              totalPages={totalPages}
              totalRecords={totalRecords}
              onPageChange={fetchRecords}
            />
          </CardContent>
        </Card>
      </>
    )}
    </>
  );
}
