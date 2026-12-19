// Received Payment: the receipt popup (Details / Posting tabs, deposit bank for CRM payments, print / edit / amend).
// Moved out of ReceivedPayment.tsx as it was.
import React from "react";
import { SheetMark, statusTone } from "@/components/sheet/Sheet";
import { Clock, Pencil, X, Printer, BookOpen, FilePenLine } from "lucide-react";
import { useAmendMode } from "@/components/amendment/useAmendMode";
import { type ReceivedPaymentPosting } from "@/api/receivedPaymentApi";
import { type ReceivedPayment, fmt } from "./shared";
import { type BankRecord } from "@/api/bankMasterApi";
import { usePageRights } from "@/hooks/usePageRights";
import { DepositBankAssignPanel } from "../DepositBankAssignPanel";
import { BodyPortal } from "@/components/ui/body-portal";

export interface ReceiptViewModalProps {
  viewingPayment: ReceivedPayment | null;
  setViewingPayment: React.Dispatch<React.SetStateAction<ReceivedPayment | null>>;
  detailTab: "details" | "posting";
  setDetailTab: React.Dispatch<React.SetStateAction<"details" | "posting">>;
  postingData: ReceivedPaymentPosting | null;
  postingLoading: boolean;
  banks: BankRecord[];
  crmProjectBanks: any[];
  currentPage: number;
  loadPayments: (page?: number) => Promise<void>;
  openEdit: (p: ReceivedPayment) => void;
  handlePrintPayment: (p: ReceivedPayment) => void;
  rights: ReturnType<typeof usePageRights>;
  amend: ReturnType<typeof useAmendMode>;
}

export function ReceiptViewModal({ viewingPayment, setViewingPayment, detailTab, setDetailTab, postingData, postingLoading, banks, crmProjectBanks, currentPage, loadPayments, openEdit, handlePrintPayment, rights, amend }: ReceiptViewModalProps) {
  return (
    <>
    {viewingPayment && (
      <BodyPortal><div
        className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm bw-modal-topmost"
        onClick={() => setViewingPayment(null)}
      >
        <div
          className="sheet-frame w-full max-w-lg overflow-hidden" style={{ margin: 0 }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-4" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
            <div className="min-w-0">
              <p className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Receipt · {viewingPayment.companyName || "Received payment"}</p>
              <h3 className="font-heading font-bold text-foreground text-base sm:text-lg tabular-nums tracking-tight mt-1 truncate">{viewingPayment.docNo || "—"}</h3>
            </div>
            <div className="flex items-center gap-1.5">
              {rights.canPrint && (
                <button
                  onClick={() => handlePrintPayment(viewingPayment)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-heading font-medium border border-border text-foreground hover:bg-muted transition-colors"
                  title="Print"
                >
                  <Printer size={12} /> Print
                </button>
              )}
              <button
                onClick={() => setViewingPayment(null)}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          {/* Tabs */}
          <div className="flex items-center px-5" style={{ borderBottom: "1px solid hsl(var(--border))" }}>
            {(["details", "posting"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setDetailTab(t)}
                className={`px-4 py-2.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] border-b-2 -mb-px transition-colors ${
                  detailTab === t ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {t === "details" ? "Details" : "Posting"}
              </button>
            ))}
          </div>

          {detailTab === "details" && (
            <>
          {/* Amount highlight */}
          <div className="px-5 pt-4 pb-2">
            <div className="px-5 py-4 flex items-center justify-between" style={{ border: "1.5px solid hsl(var(--foreground))" }}>
              <div>
                <p className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground mb-1.5">
                  Amount received
                </p>
                <p className="text-2xl sm:text-3xl font-heading font-semibold tabular-nums tracking-tight leading-none text-foreground">
                  {fmt(viewingPayment.amount)}
                </p>
              </div>
              <div className="text-right space-y-1">
                <p className="text-[0.6875rem] text-muted-foreground">
                  {viewingPayment.docDate
                    ? new Date(viewingPayment.docDate).toLocaleDateString(
                        "en-IN",
                        {
                          day: "2-digit",
                          month: "short",
                          year: "numeric",
                        },
                      )
                    : "—"}
                </p>
                <SheetMark text={viewingPayment.status || "—"} tone={statusTone(viewingPayment.status || "")} />
                <span className="ml-2 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{viewingPayment.mode}</span>
              </div>
            </div>
          </div>

          {/* Fields grid */}
          <div className="px-5 py-3 grid grid-cols-2 gap-x-6 gap-y-3">
            {[
              {
                label: "Received From",
                value:
                  viewingPayment.customerName || viewingPayment.receivedFrom,
              },
              {
                label: "Financial Year",
                value: viewingPayment.finYear || "—",
              },
              { label: "Company", value: viewingPayment.companyName },
              { label: "Project", value: viewingPayment.projectName },
              { label: "Created By", value: viewingPayment.createdByName || "—" },
              {
                label: "Deposit Bank",
                value: viewingPayment.depositBankName || "—",
              },
              {
                label: "Customer Bank",
                value: viewingPayment.bankName || "—",
              },
              ...(viewingPayment.checkNumber
                ? [{ label: viewingPayment.mode === "Demand Draft" ? "DD No." : "Cheque No.", value: viewingPayment.checkNumber }]
                : []),
              ...(viewingPayment.transactionId
                ? [
                    {
                      label: "Transaction ID",
                      value: viewingPayment.transactionId,
                    },
                  ]
                : []),
            ].map(({ label, value }) => (
              <div key={label} className="space-y-0.5">
                <p className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground">
                  {label}
                </p>
                <p className="text-xs font-medium text-foreground truncate">
                  {value || "—"}
                </p>
              </div>
            ))}
          </div>

          {/* CRM payment: Accounts assigns the deposit bank, then final approval */}
          {viewingPayment.status === "Pending" && viewingPayment.crmBookingId != null && (
            <DepositBankAssignPanel
              paymentId={Number(viewingPayment.id)}
              currentBankId={viewingPayment.depositBankId}
              currentBankName={viewingPayment.depositBankName}
              banks={
                // Project-scoped list from the shared CRM endpoint. Only if the
                // payment carries no project at all do we fall back to this
                // page's own active bank list.
                (crmProjectBanks.length > 0
                  ? crmProjectBanks
                  : banks.filter((b) => b.BStatus !== false)) as any
              }
              canEdit={rights.canEdit}
              onUpdated={(bank) => {
                setViewingPayment((v) => v ? { ...v, depositBankId: bank.id, depositBankName: bank.name } : v);
                loadPayments(currentPage);
              }}
              onDecided={() => { setViewingPayment(null); loadPayments(currentPage); }}
            />
          )}

          {/* Remarks */}
          {viewingPayment.remarks && (
            <div className="px-5 pb-3">
              <p className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground mb-1">
                Remarks
              </p>
              <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs text-foreground">
                {viewingPayment.remarks}
              </div>
            </div>
          )}
            </>
          )}

          {detailTab === "posting" && (
            <div className="px-5 py-4 space-y-3">
              <div className="flex items-center gap-2">
                <BookOpen size={13} className="text-primary" />
                <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                  GL Posting
                </span>
              </div>

              {postingLoading ? (
                <div className="rounded-xl border border-border py-8 text-center text-xs text-muted-foreground">
                  Loading posting details…
                </div>
              ) : !postingData ? (
                <div className="rounded-xl border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                  Could not load posting data.
                </div>
              ) : (
                <div className="rounded-xl border border-border overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-2.5 border-b border-border bg-muted/40">
                    <span className="text-[0.625rem] font-semibold uppercase tracking-widest text-muted-foreground">
                      {postingData.entries[0]?.docNo}
                    </span>
                    {postingData.isPosted ? (
                      <span className="text-[0.625rem] px-2 py-0.5 rounded-none bg-primary/10 text-foreground border border-foreground/40 font-medium whitespace-nowrap">
                        ✓ {postingData.jvNo}
                      </span>
                    ) : (
                      <span className="text-[0.625rem] px-2 py-0.5 rounded-none bg-[#ffe2021a] text-amber-600 border border-amber-500/20 font-medium whitespace-nowrap">
                        Not yet posted
                      </span>
                    )}
                  </div>
                  <div className="divide-y divide-border/50">
                    <div className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-4 py-1.5 text-[0.5625rem] uppercase tracking-widest text-muted-foreground font-semibold gap-2">
                      <span>Account</span>
                      <span className="text-right">Debit (₹)</span>
                      <span className="text-right">Credit (₹)</span>
                    </div>
                    {[
                      { label: postingData.accounts.bank?.label ?? "Bank A/c", side: "debit" as const },
                      { label: postingData.accounts.customer?.label ?? "Customer A/c", side: "credit" as const },
                    ].map((row, i) => (
                      <div key={i} className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-4 py-2.5 items-center gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`inline-block w-1.5 h-1.5 rounded-full flex-shrink-0 ${row.side === "debit" ? "bg-foreground" : "bg-destructive"}`} />
                          <span className="text-xs text-foreground truncate">{row.label}</span>
                        </div>
                        <span className="text-xs text-right font-heading tabular-nums text-foreground">
                          {row.side === "debit" ? fmt(postingData.amount) : ""}
                        </span>
                        <span className="text-xs text-right font-heading tabular-nums text-destructive">
                          {row.side === "credit" ? fmt(postingData.amount) : ""}
                        </span>
                      </div>
                    ))}
                    <div className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-4 py-2 bg-muted/30 text-xs font-bold gap-2">
                      <span className="uppercase tracking-widest text-muted-foreground text-[0.625rem]">Total</span>
                      <span className="text-right text-foreground font-heading tabular-nums">{fmt(postingData.amount)}</span>
                      <span className="text-right text-destructive font-heading tabular-nums">{fmt(postingData.amount)}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Footer */}
          <div className="px-5 py-3 border-t border-border bg-muted/10 flex items-center justify-between">
            <p className="text-[0.625rem] text-muted-foreground">
              Created{" "}
              {viewingPayment.createdAt
                ? new Date(viewingPayment.createdAt).toLocaleString("en-IN", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "—"}
            </p>
            {viewingPayment.status === "Pending" && (
              <span className="inline-flex items-center gap-1.5 text-[0.6875rem] text-amber-600 font-heading font-medium">
                <Clock size={12} className="text-amber-500 animate-pulse" />
                {viewingPayment.crmBookingId != null && !viewingPayment.depositBankId ? "Awaiting deposit bank (Accounts)" : "Awaiting admin approval"}
              </span>
            )}
            {(viewingPayment.status === "Draft" || viewingPayment.status === "Pending") && rights.canEdit && (
              <button
                onClick={() => {
                  setViewingPayment(null);
                  openEdit(viewingPayment);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-heading font-medium border border-border text-foreground hover:bg-muted transition-colors"
              >
                <Pencil size={12} /> Edit
              </button>
            )}
            {viewingPayment.status === "Approved" && rights.canEditStatus("Approved") && viewingPayment.crmBookingId == null && (
              <button
                onClick={() => {
                  const p = viewingPayment;
                  setViewingPayment(null);
                  openEdit(p);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-heading font-medium border border-primary/30 text-primary hover:bg-primary/5 dark:hover:bg-primary/10 transition-colors"
              >
                <Pencil size={12} /> Edit
              </button>
            )}
            {viewingPayment.status === "Approved" && rights.canEdit && viewingPayment.crmBookingId == null && (
              <button
                onClick={() => {
                  const p = viewingPayment;
                  setViewingPayment(null);
                  amend.start(p.id);
                  openEdit(p);
                }}
                title="Amend — change it with a reason; applies once approved"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-heading font-medium border border-border text-foreground hover:bg-muted transition-colors"
              >
                <FilePenLine size={12} /> Amend
              </button>
            )}
          </div>
        </div>
      </div></BodyPortal>
    )}
    </>
  );
}
