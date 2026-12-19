// The payment detail popup (Details / Payment chain / Posting tabs) opened from the Payment list. Moved out of
// Payment.tsx as it was; Payment.tsx owns the state and passes it in.
import { panDisplay } from "@/lib/panDisplay";
import React from "react";
import { usePageRights } from "@/hooks/usePageRights";
import { SheetMark, statusTone } from "@/components/sheet/Sheet";
import type { PaymentChainResponse, PaymentChainItem, DisplayStatus } from "@/api/newPaymentApi";
import type { CompanyDetail } from "@/api/enterpriseApi";
import { formatINR as formatINRWhole } from "@/utils/formatCurrency";
import { CheckCircle2, Clock, ArrowLeft, Edit, AlertCircle, FileText, Receipt, Building2, Link2, X, BookOpen, AlertTriangle, Printer, FileDown, ArrowRight, RefreshCw, FilePenLine } from "lucide-react";
import { useAmendMode } from "@/components/amendment/useAmendMode";
import type { PaymentRecord, ChainSummary, ReissueCtx } from "../types";
import { computePaymentStatus } from "../partialPayment";
import { BodyPortal } from "@/components/ui/body-portal";
import { fmtAmount as fmtAmountWith, fmtDate } from "@/lib/format";

const formatINR = (value: unknown, options?: { decimals?: number }) => formatINRWhole(value, { decimals: 2, ...options });

export interface PaymentDetailModalProps {
  viewingRec: PaymentRecord | null;
  setViewingRec: React.Dispatch<React.SetStateAction<PaymentRecord | null>>;
  viewingChain: ChainSummary | null;
  setViewingChain: React.Dispatch<React.SetStateAction<ChainSummary | null>>;
  viewingCompanyDetail: CompanyDetail | null;
  viewingGrnTotal: number;
  viewingOaBalance: number;
  detailTab: "details" | "chain" | "posting";
  setDetailTab: React.Dispatch<React.SetStateAction<"details" | "chain" | "posting">>;
  paymentChainData: PaymentChainResponse | null;
  loadingChain: boolean;
  pmtPosting: boolean;
  pmtPostingData: any | null;
  pmtPostingLoading: boolean;
  pmtPostingError: string | null;
  setPmtPostingError: React.Dispatch<React.SetStateAction<string | null>>;
  setPmtPostFailed: React.Dispatch<React.SetStateAction<Set<string>>>;
  setReissueCtx: React.Dispatch<React.SetStateAction<ReissueCtx | null>>;
  setBounceCharge: React.Dispatch<React.SetStateAction<string>>;
  setView: React.Dispatch<React.SetStateAction<"list" | "form">>;
  openEdit: (rec: PaymentRecord) => void;
  handlePrintPayment: (rec: PaymentRecord, companyDetail: CompanyDetail | null, chain?: ChainSummary | null) => void;
  handleGeneratePdfPayment: (rec: PaymentRecord, companyDetail: CompanyDetail | null, chain?: ChainSummary | null) => Promise<void>;
  rights: ReturnType<typeof usePageRights>;
  amend: ReturnType<typeof useAmendMode>;
}

export function PaymentDetailModal({ viewingRec, setViewingRec, viewingChain, setViewingChain, viewingCompanyDetail, viewingGrnTotal, viewingOaBalance, detailTab, setDetailTab, paymentChainData, loadingChain, pmtPosting, pmtPostingData, pmtPostingLoading, pmtPostingError, setPmtPostingError, setPmtPostFailed, setReissueCtx, setBounceCharge, setView, openEdit, handlePrintPayment, handleGeneratePdfPayment, rights, amend }: PaymentDetailModalProps) {
  return (
    <>
    {/* Payment detail view modal */}
    {viewingRec && (
      <BodyPortal><div
        className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm"
        onClick={() => {
          setViewingRec(null);
          setViewingChain(null);
        }}
      >
        <div
          className="sheet-frame w-full max-w-4xl overflow-hidden flex flex-col max-h-[92vh]" style={{ margin: 0 }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-4" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
            <div className="min-w-0">
              <p className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Payment</p>
              <h3 className="font-heading font-bold text-foreground text-base sm:text-lg tabular-nums tracking-tight mt-1 truncate">
                {viewingRec.docNo || "Payment details"}
              </h3>
            </div>
            <button
              onClick={() => {
                setViewingRec(null);
                setViewingChain(null);
              }}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            >
              <X size={14} />
            </button>
          </div>

          {/* Tab strip — shown for every payment, including direct/TOD
              ones with no linked invoice: Posting always applies (via the
              per-payment fallback URL below), and Payment Chain shows an
              explanatory empty state instead of just vanishing. */}
          <div className="flex px-5" style={{ borderBottom: "1px solid hsl(var(--border))" }}>
            {(["details", "chain", "posting"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setDetailTab(t)}
                className={`px-4 py-2.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] border-b-2 -mb-px transition-colors ${
                  detailTab === t ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {t === "details" ? "Details" : t === "chain" ? "Payment Chain" : "Posting"}
                {t === "chain" && paymentChainData && (
                  <span className="ml-1.5 text-[0.5625rem] bg-primary/10 text-primary px-1.5 py-0.5 rounded-none font-semibold">
                    {paymentChainData.payments.length}
                  </span>
                )}
                {t === "posting" && pmtPostingData?.isPosted && (
                  <span className="ml-1.5 text-[0.5625rem] bg-primary/10 text-foreground px-1.5 py-0.5 rounded-none font-semibold">✓</span>
                )}
              </button>
            ))}
          </div>

          {/* Body */}
          <div className="p-5 space-y-4 flex-1 overflow-y-auto">

            {/* ── Payment Chain Tab ── */}
            {/* A "direct" payment (no PExpenseRef/invoice) can still carry a
                real reference worth showing instead of the blanket "no
                payment chain" message — two different things, both handled
                here:
                1. viewingRec.jvNo (JVLineId, migration 417) — this payment
                   SETTLES someone else's Journal Voucher line (the JV
                   Payment Mode strip feature).
                2. pmtPostingData.jvNo — this payment's OWN GL posting, once
                   posted, gets a real voucher number on the journal header
                   (GeneralLedgerEntry.VoucherNo) in the same JV-XXXX
                   numbering — this is what shows on the Posting tab as
                   "✓ {jvNo}" and is what a standalone/TDS payment like
                   PAY-2026-00286 actually has, not a JVLineId settlement. */}
            {detailTab === "chain" && !viewingRec.expenseRef && viewingRec.jvNo && (
              <div className="rounded-xl border border-primary/20 bg-primary/5 px-4 py-3">
                <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-primary mb-2">
                  Linked Reference
                </p>
                <div className="flex items-center gap-2">
                  <Link2 size={13} className="text-primary shrink-0" />
                  <div>
                    <p className="text-xs text-muted-foreground">Journal Voucher</p>
                    <p className="font-heading tabular-nums text-sm font-semibold text-foreground">{viewingRec.jvNo}</p>
                  </div>
                </div>
                <p className="text-[0.6875rem] text-muted-foreground mt-2">
                  This payment settles a Journal Voucher line directly — no invoice/GRN
                  chain applies. See the JV itself for its own GL posting.
                </p>
              </div>
            )}
            {detailTab === "chain" && !viewingRec.expenseRef && !viewingRec.jvNo && pmtPostingData?.jvNo && (
              <div className="rounded-xl border border-primary/20 bg-primary/5 px-4 py-3">
                <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-primary mb-2">
                  Linked Reference
                </p>
                <div className="flex items-center gap-2">
                  <Link2 size={13} className="text-primary shrink-0" />
                  <div>
                    <p className="text-xs text-muted-foreground">GL Posting Voucher</p>
                    <p className="font-heading tabular-nums text-sm font-semibold text-foreground">{pmtPostingData.jvNo}</p>
                  </div>
                </div>
                <p className="text-[0.6875rem] text-muted-foreground mt-2">
                  This is a direct payment (no linked invoice) — its own GL posting was
                  recorded under this voucher number. See the Posting tab for the full entry.
                </p>
              </div>
            )}
            {detailTab === "chain" && !viewingRec.expenseRef && !viewingRec.jvNo && !pmtPostingData?.jvNo && (
              <p className="text-center text-xs text-muted-foreground py-8">
                {pmtPostingLoading
                  ? "Loading…"
                  : "This is a direct payment with no linked invoice or Journal Voucher — there's no payment chain to show."}
              </p>
            )}
            {detailTab === "chain" && viewingRec.expenseRef && (
              <div className="space-y-3">
                {/* Invoice summary */}
                {paymentChainData?.invoice && (() => {
                  // Use live GRN breakdown total when available (viewingGrnTotal), chain endpoint GrnTotalAmount as fallback
                  const chainInvoiceTotal = viewingGrnTotal > 0 ? viewingGrnTotal : Number(
                    (paymentChainData.invoice.ESourceType === "GRN" && paymentChainData.invoice.GrnTotalAmount)
                      ? paymentChainData.invoice.GrnTotalAmount
                      : (paymentChainData.invoice.ENetAmount ?? paymentChainData.invoice.EAmount ?? 0)
                  );
                  // Sum non-bounced Approved payments, subtract bounce charge (bank fee, not supplier payment)
                  const {
                    totalPaid: chainTotalPaid,
                    bounceChargeTotal: chainBounceTotal,
                    remaining: chainOutstanding,
                  } = computePaymentStatus(chainInvoiceTotal, paymentChainData.payments);
                  return (
                  <div className="rounded-xl border border-primary/20 bg-primary/5 px-4 py-3">
                    <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-primary mb-2">
                      Invoice Summary
                    </p>
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div>
                        <p className="text-[0.5625rem] text-muted-foreground uppercase">Invoice Total</p>
                        <p className="font-heading tabular-nums text-xs font-bold text-foreground">
                          {formatINR(chainInvoiceTotal)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[0.5625rem] text-muted-foreground uppercase">Paid</p>
                        <p className="font-heading tabular-nums text-xs font-bold text-foreground">
                          {formatINR(chainTotalPaid)}
                        </p>
                        {chainBounceTotal > 0 && (
                          <p className="text-[0.5rem] text-destructive font-heading tabular-nums">+{formatINR(chainBounceTotal)} bounce</p>
                        )}
                      </div>
                      <div>
                        <p className="text-[0.5625rem] text-muted-foreground uppercase">Outstanding</p>
                        <p className={`font-heading tabular-nums text-xs font-bold ${chainOutstanding > 0 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}>
                          {formatINR(chainOutstanding)}
                        </p>
                      </div>
                    </div>
                    {paymentChainData.invoice?.ECostCenter && (
                      <div className="mt-2 pt-2 border-t border-primary/10 flex items-center justify-between">
                        <span className="text-[0.5625rem] text-muted-foreground uppercase">Cost Centre</span>
                        <span className="text-xs font-medium text-foreground">
                          {paymentChainData.invoice.ECostCenter}
                        </span>
                      </div>
                    )}
                  </div>
                  );
                })()}

                {/* Timeline */}
                {loadingChain ? (
                  <div className="flex items-center justify-center py-8 text-muted-foreground text-xs">Loading chain…</div>
                ) : paymentChainData?.payments.length === 0 ? (
                  <p className="text-center text-xs text-muted-foreground py-6">No payments found for this invoice.</p>
                ) : (
                  <div className="relative">
                    {/* Vertical line */}
                    <div className="absolute left-3 top-0 bottom-0 w-px bg-border" />
                    <div className="space-y-3 pl-8">
                      {paymentChainData?.payments.map((p: PaymentChainItem) => {
                        const ds = p.DisplayStatus as DisplayStatus;
                        const borderColor =
                          ds === "Success" || ds === "Cheque Cleared" ? "border-l-foreground/40" :
                          ds === "Pending" ? "border-l-amber-500" :
                          ds === "Cheque Issued" ? "border-l-foreground/40" :
                          ds === "Cheque Bounced" || ds === "Cheque Cancelled" ? "border-l-destructive/40" :
                          ds === "Reissued" ? "border-l-foreground" :
                          "border-l-border";
                        const dotColor =
                          ds === "Success" || ds === "Cheque Cleared" ? "bg-foreground" :
                          ds === "Pending" ? "bg-amber-500" :
                          ds === "Cheque Issued" ? "bg-foreground" :
                          ds === "Cheque Bounced" || ds === "Cheque Cancelled" ? "bg-destructive" :
                          ds === "Reissued" ? "bg-foreground" :
                          "bg-muted/60";
                        const badgeClass =
                          ds === "Success" || ds === "Cheque Cleared" ? "bg-primary/10 border-foreground/40 text-foreground" :
                          ds === "Pending" ? "bg-[#ffe2021a] border-amber-500/20 text-amber-700 dark:text-amber-400" :
                          ds === "Cheque Issued" ? "bg-primary/10 border-foreground/40 text-foreground" :
                          ds === "Cheque Bounced" || ds === "Cheque Cancelled" ? "bg-destructive/10 border-destructive/40 text-destructive" :
                          ds === "Reissued" ? "bg-muted/60 border-border text-foreground" :
                          "bg-muted/60 border-border text-muted-foreground";
                        return (
                          <div key={p.PPaymentID} className="relative">
                            {/* Dot */}
                            <div className={`absolute -left-5 top-3 w-2.5 h-2.5 rounded-full border-2 border-background ${dotColor}`} />
                            <div className={`rounded-lg border border-l-2 bg-card p-3 space-y-1.5 ${borderColor}`}>
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-heading tabular-nums text-[0.625rem] font-semibold text-foreground">{p.DocNo ?? "—"}</span>
                                  {p.PDate && <span className="text-[0.625rem] text-muted-foreground">· {p.PDate.slice(0, 10)}</span>}
                                </div>
                                <span className={`text-[0.5625rem] font-semibold px-2 py-0.5 rounded-none border ${badgeClass}`}>
                                  {ds}
                                </span>
                              </div>
                              <div className="flex items-center gap-3 text-[0.625rem] text-muted-foreground">
                                <span className="font-heading tabular-nums font-semibold text-foreground text-xs">{formatINR(Number(p.PAmount ?? 0))}</span>
                                {p.PMode && <span>· {p.PMode}</span>}
                                {p.PChequeNo && <span>· Chq #{p.PChequeNo}</span>}
                                {!!p.PIsChequeCancelled && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-none bg-destructive/10 text-destructive font-semibold">
                                    Cancelled Cheque
                                  </span>
                                )}
                              </div>
                              {p.BounceDate && (
                                <div className="text-[0.625rem] text-destructive flex items-center gap-1">
                                  <AlertTriangle size={9} />
                                  Bounced {p.BounceDate.slice(0,10)}{p.BounceReason ? ` — ${p.BounceReason}` : ""}
                                </div>
                              )}
                              {p.ReplacementDocNo && (
                                <div className="text-[0.625rem] text-foreground flex items-center gap-1">
                                  <RefreshCw size={9} /> Reissued as {p.ReplacementDocNo}
                                </div>
                              )}
                              {p.OriginalDocNo && (
                                <div className="text-[0.625rem] text-muted-foreground flex items-center gap-1">
                                  <ArrowLeft size={9} /> Replaces {p.OriginalDocNo}
                                </div>
                              )}
                              {p.BounceCharge && Number(p.BounceCharge) > 0 && (
                                <div className="flex items-center justify-between mt-1 pt-1.5 border-t border-dashed border-destructive/40">
                                  <span className="text-[0.625rem] text-destructive flex items-center gap-1">
                                    <AlertTriangle size={9} /> Bounce charge (separate)
                                  </span>
                                  <span className="font-heading tabular-nums text-[0.6875rem] font-semibold text-destructive">
                                    {formatINR(Number(p.BounceCharge))}
                                  </span>
                                </div>
                              )}
                              {/* Reissue button for bounced payments with no replacement */}
                              {ds === "Cheque Bounced" && !p.ReplacementDocNo && (
                                <button
                                  className="text-[0.625rem] font-semibold text-primary hover:underline flex items-center gap-1 mt-0.5"
                                  onClick={() => {
                                    setViewingRec(null);
                                    setViewingChain(null);
                                    setReissueCtx({
                                      replacesPaymentId: p.PPaymentID,
                                      replacesDocNo: p.DocNo ?? "",
                                      amount: Number(p.PAmount ?? 0),
                                      paymentName: "",
                                      companyName: viewingRec?.company ?? "",
                                      expenseRef: viewingRec?.expenseRef ?? null,
                                      bounceReason: p.BounceReason ?? null,
                                    });
                                    setBounceCharge("");
                                    setView("form");
                                  }}
                                >
                                  <RefreshCw size={9} /> Reissue Payment
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ── Details Tab (default) ── */}
            {detailTab === "details" && (
              <>

            {/* Status + Mode row */}
            <div className="flex items-center gap-2">
              <SheetMark text={viewingRec.status || "—"} tone={statusTone(viewingRec.status || "")} />
              <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{viewingRec.mode || "—"}</span>
              {viewingChain?.billStatus && (
                <span
                  className={`flex items-center gap-1 text-[0.625rem] font-semibold px-2.5 py-1 rounded-lg border ${
                    viewingChain.billStatus === "Paid"
                      ? "bg-primary/10 border-foreground/40 text-foreground"
                      : viewingChain.billStatus === "Partially Paid"
                        ? "bg-[#ffe2021a] border-amber-500/20 text-amber-700 dark:text-amber-400"
                        : "bg-destructive/10 border-destructive/40 text-destructive"
                  }`}
                >
                  {viewingChain.billStatus === "Paid" ? (
                    <CheckCircle2 size={10} />
                  ) : viewingChain.billStatus === "Partially Paid" ? (
                    <Clock size={10} />
                  ) : (
                    <AlertCircle size={10} />
                  )}
                  {viewingChain.billStatus}
                </span>
              )}
            </div>

            {/* Company info */}
            {viewingCompanyDetail && (
              <div className="rounded-xl border border-border bg-muted/10 p-3 flex items-center gap-3">
                {viewingCompanyDetail.logo ? (
                  <img
                    src={viewingCompanyDetail.logo}
                    alt="Company logo"
                    className="h-9 w-auto max-w-[110px] object-contain shrink-0"
                  />
                ) : (
                  <div className="p-1.5 rounded-lg bg-primary/10 shrink-0">
                    <Receipt size={14} className="text-primary" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-heading font-semibold text-foreground truncate">
                    {viewingCompanyDetail.name || viewingRec.company}
                  </p>
                  <p className="text-[0.625rem] text-muted-foreground truncate">
                    {[
                      viewingCompanyDetail.address,
                      viewingCompanyDetail.city,
                      viewingCompanyDetail.state,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </p>
                  <p className="text-[0.625rem] text-muted-foreground truncate">
                    {[
                      viewingCompanyDetail.phone_number,
                      viewingCompanyDetail.email,
                      viewingCompanyDetail.gst_no
                        ? `GSTIN: ${viewingCompanyDetail.gst_no}`
                        : null,
                      viewingCompanyDetail.pan
                        ? `PAN: ${viewingCompanyDetail.pan}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join("  ·  ")}
                  </p>
                </div>
              </div>
            )}

            {/* Supplier / Vendor info */}
            {viewingChain?.supplier && (
              <div className="rounded-xl border border-border bg-muted/10 p-3 space-y-1.5">
                <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
                  <Building2 size={9} className="text-primary" /> Supplier /
                  Vendor
                </p>
                <p className="text-xs font-medium text-foreground">
                  {viewingChain.supplier.name}
                  {viewingChain.supplier.code ? (
                    <span className="text-muted-foreground font-normal">
                      {" "}
                      · {viewingChain.supplier.code}
                    </span>
                  ) : null}
                </p>
                {viewingChain.supplier.address && (
                  <p className="text-[0.625rem] text-muted-foreground">
                    {viewingChain.supplier.address}
                  </p>
                )}
                <p className="text-[0.625rem] text-muted-foreground">
                  {[
                    viewingChain.supplier.phone,
                    viewingChain.supplier.email,
                    viewingChain.supplier.gst
                      ? `GSTIN: ${viewingChain.supplier.gst}`
                      : null,
                    viewingChain.supplier.pan
                      ? `PAN: ${panDisplay(viewingChain.supplier.pan)}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join("  ·  ")}
                </p>
              </div>
            )}

            {/* Traceability chain */}
            {viewingChain && (
              <div className="rounded-xl border border-border bg-muted/10 p-3 space-y-2.5">
                <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
                  <ArrowRight size={9} className="text-primary" /> Document
                  Chain
                </p>
                <div className="flex flex-wrap items-center gap-1.5 text-[0.625rem]">
                  {viewingChain.chain.mrDocNo && (
                    <>
                      <span className="bg-muted/60 border border-border text-foreground px-2 py-1 rounded-md font-heading tabular-nums font-semibold">
                        MR: {viewingChain.chain.mrDocNo}
                      </span>
                      <ArrowRight
                        size={9}
                        className="text-muted-foreground shrink-0"
                      />
                    </>
                  )}
                  {viewingChain.chain.workDoneRef && (
                    <>
                      <span className="bg-muted/60 border border-border text-foreground px-2 py-1 rounded-md font-heading tabular-nums font-semibold">
                        WD: {viewingChain.chain.workDoneRef}
                      </span>
                      <ArrowRight
                        size={9}
                        className="text-muted-foreground shrink-0"
                      />
                    </>
                  )}
                  {viewingChain.chain.poNo && (
                    <>
                      <span className="bg-primary/10 border border-foreground/40 text-foreground px-2 py-1 rounded-md font-heading tabular-nums font-semibold">
                        PO: {viewingChain.chain.poNo}
                      </span>
                      <ArrowRight
                        size={9}
                        className="text-muted-foreground shrink-0"
                      />
                    </>
                  )}
                  {viewingChain.chain.grnNo && (
                    <>
                      <span className="bg-primary/10 border border-foreground/40 text-foreground px-2 py-1 rounded-md font-heading tabular-nums font-semibold">
                        GRN: {viewingChain.chain.grnNo}
                      </span>
                      <ArrowRight
                        size={9}
                        className="text-muted-foreground shrink-0"
                      />
                    </>
                  )}
                  {viewingChain.chain.expenseDocNo && (
                    <>
                      <span className="bg-primary/10 border border-primary/20 text-primary px-2 py-1 rounded-md font-heading tabular-nums font-semibold">
                        {viewingChain.chain.expenseDocNo}
                      </span>
                      <ArrowRight
                        size={9}
                        className="text-muted-foreground shrink-0"
                      />
                    </>
                  )}
                  <span className="bg-primary/10 border border-foreground/40 text-foreground px-2 py-1 rounded-md font-heading tabular-nums font-semibold">
                    {viewingRec.docNo || "This Payment"}
                  </span>
                </div>

                {/* Payment summary strip */}
                {viewingChain.netAmount > 0 && (() => {
                  const grnTotal = viewingGrnTotal > 0 ? viewingGrnTotal
                    : paymentChainData?.invoice?.GrnTotalAmount
                      ? parseFloat(String(paymentChainData.invoice.GrnTotalAmount))
                      : 0;
                  const grossNet = grnTotal > 0 ? grnTotal : viewingChain.netAmount;
                  // TDS is withheld at source, never paid to the supplier through
                  // NewPayment — so the amount actually still owed in cash is the
                  // invoice's net (GST-inclusive, untouched) minus TDS, not the raw
                  // invoice net itself. GST/netAmount math above is unaffected.
                  const displayTds = viewingChain.tdsAmount ?? 0;
                  const displayNet = Math.max(0, grossNet - displayTds);
                  // Exclude bounce charges — they're bank fees, not supplier payments
                  const chainStatus = computePaymentStatus(displayNet, paymentChainData?.payments);
                  const displayTotalPaid = paymentChainData?.payments?.length
                    ? chainStatus.totalPaid
                    : viewingChain.totalPaid;
                  const displayBounceTotal = chainStatus.bounceChargeTotal;
                  const displayRemaining = Math.max(0, displayNet - displayTotalPaid);
                  return (
                  <div className="flex items-center gap-2 pt-1 border-t border-border/60 mt-2">
                    <div className="flex-1 text-center">
                      <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">
                        Net Payable
                      </p>
                      <p className="font-heading tabular-nums text-xs font-bold text-foreground">
                        {formatINR(displayNet)}
                      </p>
                    </div>
                    {displayTds > 0 && (
                      <>
                        <div className="w-px h-6 bg-border" />
                        <div className="flex-1 text-center">
                          <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">
                            TDS
                          </p>
                          <p className="font-heading tabular-nums text-xs font-bold text-amber-600 dark:text-amber-400">
                            {formatINR(displayTds)}
                          </p>
                        </div>
                      </>
                    )}
                    <div className="w-px h-6 bg-border" />
                    <div className="flex-1 text-center">
                      <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">
                        Total Paid
                      </p>
                      <p className="font-heading tabular-nums text-xs font-bold text-foreground">
                        {formatINR(displayTotalPaid)}
                      </p>
                      {displayBounceTotal > 0 && (
                        <p className="text-[0.5rem] text-destructive font-heading tabular-nums">+{formatINR(displayBounceTotal)} bounce</p>
                      )}
                    </div>
                    <div className="w-px h-6 bg-border" />
                    <div className="flex-1 text-center">
                      <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">
                        Remaining
                      </p>
                      <p
                        className={`font-heading tabular-nums text-xs font-bold ${displayRemaining > 0 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}
                      >
                        {formatINR(displayRemaining)}
                      </p>
                    </div>
                    {viewingOaBalance > 0 && (
                      <>
                        <div className="w-px h-6 bg-border" />
                        <div className="flex-1 text-center">
                          <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">
                            On A/C
                          </p>
                          <p className="font-heading tabular-nums text-xs font-bold text-foreground">
                            {formatINR(viewingOaBalance)}
                          </p>
                        </div>
                      </>
                    )}
                  </div>
                  );
                })()}

                {/* Vendor invoice if present */}
                {viewingChain.chain.vendorInvoiceNo && (
                  <div className="flex items-center gap-2 text-[0.625rem] text-muted-foreground pt-1 border-t border-border/60">
                    <FileText size={9} />
                    Vendor Invoice:
                    <span className="font-heading tabular-nums font-semibold text-foreground">
                      {viewingChain.chain.vendorInvoiceNo}
                    </span>
                    {viewingChain.chain.vendorInvoiceDate && (
                      <span className="text-muted-foreground">
                        ({viewingChain.chain.vendorInvoiceDate})
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Grid of fields */}
            <div className="grid grid-cols-2 gap-3">
              {[
                { label: "Payment Purpose", value: viewingRec.paymentName },
                { label: "Created By", value: viewingRec.createdByName || "—" },
                {
                  label: "Paid To",
                  // supplierContact legitimately equals paidTo for a CRM
                  // customer's auto-created ledger head (no separate
                  // contact exists for a flat buyer — see
                  // ensureCrmCustomerLedgerHead in crmLedger.js, which
                  // defaults LHeadContactPerson to the customer's own
                  // name). Only show it as a second segment when it's
                  // actually a different value, not just repeat the name.
                  value: [viewingRec.paidTo, viewingRec.supplierContact !== viewingRec.paidTo ? viewingRec.supplierContact : null]
                    .filter(Boolean).join(" · ") || "—",
                },
                { label: "Amount", value: formatINR(viewingRec.amount ?? 0) },
                { label: "Date", value: viewingRec.date || "—" },
                { label: "Mode", value: viewingRec.mode || "—" },
                { label: "Company", value: viewingRec.company || "—" },
                { label: "Project", value: viewingRec.mergedProjects || viewingRec.project || "—" },
                {
                  label: "Expense Ref",
                  value: viewingRec.expenseRef || viewingRec.jvNo || "—",
                },
                ...(viewingRec.notes
                  ? [{ label: "Remarks", value: viewingRec.notes }]
                  : []),
                ...(viewingRec.bankName
                  ? [{ label: "Bank", value: viewingRec.bankName }]
                  : []),
                ...(viewingRec.chequeNo
                  ? [
                      {
                        label: "Cheque No.",
                        value: `#${viewingRec.chequeNo}`,
                      },
                    ]
                  : []),
                ...(viewingRec.chequeDate
                  ? [{ label: "Cheque Date", value: viewingRec.chequeDate }]
                  : []),
                ...(viewingRec.chequeLotNumber
                  ? [
                      {
                        label: "Cheque Lot",
                        value: viewingRec.chequeLotNumber,
                      },
                    ]
                  : []),
                ...(viewingRec.neftNumber
                  ? [{ label: "NEFT Ref.", value: viewingRec.neftNumber }]
                  : []),
                ...(viewingRec.upiTransactionId
                  ? [
                      {
                        label: "UPI Txn ID",
                        value: viewingRec.upiTransactionId,
                      },
                    ]
                  : []),
                ...(viewingRec.rtgsReference
                  ? [{ label: "RTGS Ref.", value: viewingRec.rtgsReference }]
                  : []),
                ...(viewingRec.impsReference
                  ? [{ label: "IMPS Ref.", value: viewingRec.impsReference }]
                  : []),
                ...(viewingRec.cardReference
                  ? [{ label: "Card Ref.", value: viewingRec.cardReference }]
                  : []),
                ...(viewingRec.cardDisplay
                  ? [{ label: "Card Used", value: viewingRec.cardDisplay }]
                  : []),
                ...(viewingRec.parentDocNo
                  ? [{ label: "Parent Doc", value: viewingRec.parentDocNo }]
                  : []),
              ].map(({ label, value }) => (
                <div key={label} className="space-y-0.5">
                  <p className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground">
                    {label}
                  </p>
                  <p className="text-xs font-medium text-foreground truncate">
                    {value}
                  </p>
                </div>
              ))}
            </div>

            {/* Direct Expense Payment (migration 303) — paid straight
                against one or more Expense Heads, no Party involved. */}
            {viewingRec.expenseHeadAllocations && viewingRec.expenseHeadAllocations.length > 0 && (
              <div className="rounded-xl border border-border overflow-hidden">
                <p className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground px-3 py-2 bg-muted/30 border-b border-border">
                  Expense Head{viewingRec.expenseHeadAllocations.length > 1 ? "s" : ""}
                </p>
                {viewingRec.expenseHeadAllocations.map((a) => (
                  <div key={a._key} className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border/50 last:border-b-0">
                    <span className="text-xs text-foreground truncate">
                      {a.label}
                      {a.code ? <span className="ml-1.5 font-heading tabular-nums text-[0.625rem] text-muted-foreground">({a.code})</span> : null}
                    </span>
                    <span className="text-xs font-heading tabular-nums font-semibold text-foreground shrink-0">
                      {formatINR(a.amount)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* TDS (migration 304) */}
            {!!viewingRec.tdsId && (
              <div className="rounded-xl border border-border overflow-hidden">
                <p className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground px-3 py-2 bg-muted/30 border-b border-border">
                  TDS Details
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3">
                  {[
                    { label: "TDS Nature", value: viewingRec.tdsNature },
                    { label: "TDS Name", value: viewingRec.tdsName },
                    { label: "TDS Rate", value: viewingRec.tdsPercentage != null ? `${viewingRec.tdsPercentage}%` : null },
                    { label: "TDS Amount", value: formatINR(viewingRec.tdsAmount || 0) },
                  ].map(({ label, value }) => (
                    <div key={label}>
                      <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground mb-0.5">{label}</p>
                      <p className="text-xs font-semibold text-foreground truncate">{value ?? "—"}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
            </>
            )}

            {/* ── Posting Tab ── */}
            {detailTab === "posting" && (
              <div className="flex flex-col gap-4 h-full">
                {/* Header */}
                <div className="flex items-center gap-2">
                  <BookOpen size={14} className="text-primary" />
                  <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                    GL Postings — Full Payment Chain
                  </span>
                </div>

                {pmtPostingLoading ? (
                  <div className="rounded-xl border border-border py-10 text-center text-xs text-muted-foreground">Loading posting details…</div>
                ) : !pmtPostingData ? (
                  <div className="rounded-xl border border-dashed border-border py-10 text-center text-xs text-muted-foreground">Could not load posting data.</div>
                ) : !pmtPostingData.entries?.length ? (
                  <div className="rounded-xl border border-dashed border-border py-10 text-center text-xs text-muted-foreground">No approved payments to post yet.</div>
                ) : (() => {
                  const fmtAmt = (n: number) => fmtAmountWith(n, { decimals: 2, symbol: "", emptyAsZero: true });
                  type ChainEntry = {
                    date: string; docNo: string; pmtId: number; type: "payment" | "bounce_charge" | "debit_note";
                    amount: number; mode: string; bounceReason?: string;
                    isBounced?: boolean;
                    tdsAmount?: number;
                    accounts: any; isPosted: boolean; jvNo: string | null;
                  };
                  const entries: ChainEntry[] = pmtPostingData.entries;
                  return (
                    <div className="space-y-4">
                      {entries.map((entry, idx) => {
                        const isPayment = entry.type === "payment";
                        const isBounce = entry.type === "bounce_charge";
                        const isDebitNote = entry.type === "debit_note";
                        const isBouncedPayment = isPayment && !!entry.isBounced;
                        // TDS Payable — only present when this payment actually deducted
                        // TDS on its own GL split (never for an invoice-linked payment,
                        // whose TDS was already withheld when the invoice was posted).
                        // Dr Supplier stays at the full amount; Cr splits into Bank
                        // (net of TDS) + TDS Payable (the withheld amount) so the
                        // posting shows where that money actually went.
                        const tdsAmt = isPayment ? (entry.tdsAmount ?? 0) : 0;
                        const rows = isPayment
                          ? [
                              ...((entry.accounts?.expenseHeads?.length ?? 0) > 0
                                ? entry.accounts!.expenseHeads!.map((h: { label: string; code?: string | null; amount: number }) => ({ label: h.label, code: h.code ?? undefined, side: "debit" as const, amount: h.amount }))
                                : [{ label: entry.accounts?.supplier?.label ?? "Supplier / Creditor A/c", code: entry.accounts?.supplier?.code, side: "debit" as const, amount: entry.amount }]),
                              { label: entry.accounts?.bank?.label ?? "Bank A/c", code: entry.accounts?.bank?.code, side: "credit" as const, amount: entry.amount - tdsAmt },
                              ...(tdsAmt > 0
                                ? [{ label: entry.accounts?.tdsPayable?.label ?? "TDS Payable A/c", code: entry.accounts?.tdsPayable?.code, side: "credit" as const, amount: tdsAmt }]
                                : []),
                            ]
                          : isDebitNote
                          ? [
                              { label: entry.accounts?.debitLeg?.label ?? "—", code: entry.accounts?.debitLeg?.code, side: "debit" as const, amount: entry.amount },
                              { label: entry.accounts?.creditLeg?.label ?? "—", code: entry.accounts?.creditLeg?.code, side: "credit" as const, amount: entry.amount },
                            ]
                          : [
                              { label: entry.accounts?.bankCharges?.label ?? "Bank Charges (Other Expenses)", code: entry.accounts?.bankCharges?.code, side: "debit" as const, amount: entry.amount },
                              { label: entry.accounts?.bank?.label ?? "Bank A/c", code: entry.accounts?.bank?.code, side: "credit" as const, amount: entry.amount },
                            ];
                        const totalDebit = rows.filter((r) => r.side === "debit").reduce((s, r) => s + r.amount, 0);
                        const totalCredit = rows.filter((r) => r.side === "credit").reduce((s, r) => s + r.amount, 0);

                        const entryKey = `${entry.pmtId}-${entry.type}`;

                        return (
                          <div key={entryKey} className={`rounded-xl border overflow-hidden ${isBounce ? "border-destructive/40" : isDebitNote ? "border-primary/30" : isBouncedPayment ? "border-destructive/40 opacity-60" : "border-border"}`}>
                            {/* Entry header */}
                            <div className={`flex items-center justify-between px-4 py-2.5 border-b ${isBounce ? "bg-destructive/10 border-destructive/40" : isDebitNote ? "bg-primary/5 border-primary/20" : isBouncedPayment ? "bg-destructive/10 border-destructive/40" : "bg-muted/40 border-border"}`}>
                              <div className="flex items-center gap-2.5 flex-wrap">
                                <span className={`text-[0.625rem] font-semibold uppercase tracking-widest ${isBounce ? "text-destructive" : isDebitNote ? "text-primary" : isBouncedPayment ? "text-destructive" : "text-muted-foreground"}`}>
                                  {isBounce ? "Bounce Charge" : isDebitNote ? "Debit Note" : "Payment"}
                                </span>
                                <span className="text-[0.625rem] font-heading tabular-nums text-muted-foreground">{entry.docNo}</span>
                                <span className="text-[0.625rem] text-muted-foreground">{fmtDate(entry.date)}</span>
                                {entry.mode && (
                                  <span className="text-[0.5625rem] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">{entry.mode}</span>
                                )}
                                {/* The posting shows (and is made) before approval — say so for the payment being viewed. */}
                                {!isBounce && !isDebitNote && viewingRec && (entry.pmtId == null || String(entry.pmtId) === String(viewingRec.id))
                                  && viewingRec.status !== "Approved" && (
                                  <span className="text-[0.5625rem] px-1.5 py-0.5 rounded-none border border-destructive/40 bg-destructive/10 text-destructive font-medium">
                                    Not approved{viewingRec.status ? ` — ${viewingRec.status}` : ""}
                                  </span>
                                )}
                                {isBounce && entry.bounceReason && (
                                  <span className="text-[0.5625rem] text-destructive italic">{entry.bounceReason}</span>
                                )}
                                {isBouncedPayment && (
                                  <span className="text-[0.5625rem] px-1.5 py-0.5 rounded-none bg-destructive/10 text-destructive border border-destructive/40 font-medium">
                                    Cheque Bounced — not postable
                                  </span>
                                )}
                              </div>
                              {isBouncedPayment ? null : entry.isPosted ? (
                                <span className="text-[0.625rem] px-2 py-0.5 rounded-none bg-primary/10 text-foreground border border-foreground/40 font-medium whitespace-nowrap">
                                  ✓ {entry.jvNo}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[0.6875rem] font-semibold text-muted-foreground whitespace-nowrap">
                                  <span className="w-2.5 h-2.5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                                  Posting…
                                </span>
                              )}
                            </div>

                            {/* Dr/Cr rows */}
                            <div className="divide-y divide-border/50">
                              <div className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-4 py-1.5 text-[0.5625rem] uppercase tracking-widest text-muted-foreground font-semibold gap-2">
                                <span>Account</span>
                                <span className="text-right">Debit (₹)</span>
                                <span className="text-right">Credit (₹)</span>
                              </div>
                              {rows.map((row, ri) => (
                                <div key={ri} className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-4 py-2.5 items-center gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className={`inline-block w-1.5 h-1.5 rounded-full flex-shrink-0 ${row.side === "debit" ? "bg-foreground" : "bg-destructive"}`} />
                                    <span className="text-xs text-foreground truncate">
                                      {row.label}{row.code ? ` (${row.code})` : ""}
                                    </span>
                                  </div>
                                  <span className="text-xs text-right font-heading tabular-nums text-foreground">
                                    {row.side === "debit" ? fmtAmt(row.amount) : ""}
                                  </span>
                                  <span className="text-xs text-right font-heading tabular-nums text-destructive">
                                    {row.side === "credit" ? fmtAmt(row.amount) : ""}
                                  </span>
                                </div>
                              ))}
                              <div className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-4 py-2 bg-muted/30 text-xs font-bold gap-2">
                                <span className="uppercase tracking-widest text-muted-foreground text-[0.625rem]">Total</span>
                                <span className="text-right text-foreground font-heading tabular-nums">{fmtAmt(totalDebit)}</span>
                                <span className="text-right text-destructive font-heading tabular-nums">{fmtAmt(totalCredit)}</span>
                              </div>
                            </div>
                          </div>
                        );
                      })}

                    </div>
                  );
                })()}
                {!rights.canCreate &&
                  (pmtPostingData?.entries ?? []).some((e: any) => !e.isPosted && !e.isBounced && e.type !== "debit_note") && (
                    <div className="flex items-center gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 mt-2">
                      <AlertCircle size={13} className="text-amber-600 flex-shrink-0" />
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        Not posted to the ledger yet. Posting needs the Create right on Payments, which you don't have, so it will be
                        posted by someone who does.
                      </p>
                    </div>
                  )}
                {pmtPostingError && (
                  <div className="flex items-center gap-2.5 rounded-xl border border-destructive/20 bg-destructive/5 px-4 py-3 mt-2">
                    <AlertCircle size={13} className="text-destructive flex-shrink-0" />
                    <p className="text-xs text-destructive flex-1">
                      Auto-posting failed: {pmtPostingError}
                    </p>
                    <button
                      type="button"
                      disabled={pmtPosting}
                      onClick={() => {
                        setPmtPostingError(null);
                        setPmtPostFailed(new Set());
                      }}
                      className="shrink-0 rounded-lg border border-destructive/30 px-2.5 py-1 text-[0.6875rem] font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50"
                    >
                      Retry
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Posting tab — invoice summary bar pinned above footer */}
          {detailTab === "posting" && pmtPostingData?.invoiceTotal > 0 && (() => {
            const fmtAmt = (n: number) => fmtAmountWith(n, { decimals: 2, symbol: "", emptyAsZero: true });
            const totalPosted = (pmtPostingData.entries ?? [])
              .filter((e: any) => e.type === "payment" && !e.isBounced)
              .reduce((s: number, e: any) => s + (e.amount ?? 0), 0);
            const remaining = Math.max(0, pmtPostingData.invoiceTotal - totalPosted);
            return (
              <div className={`flex items-center justify-between px-5 py-2.5 border-t text-[0.6875rem] font-medium ${
                remaining <= 0.01
                  ? "bg-primary/10 border-foreground/40 text-foreground"
                  : "bg-amber-500/5 border-amber-500/20 text-amber-700 dark:text-amber-400"
              }`}>
                <span>
                  {remaining <= 0.01
                    ? `Invoice fully posted — ₹${fmtAmt(pmtPostingData.invoiceTotal)} cleared`
                    : `Posted ₹${fmtAmt(totalPosted)} of ₹${fmtAmt(pmtPostingData.invoiceTotal)}`}
                </span>
                {remaining > 0.01 && (
                  <span className="font-semibold">₹{fmtAmt(remaining)} outstanding</span>
                )}
              </div>
            );
          })()}

          {/* Footer */}
          <div className="flex justify-end gap-2 px-5 py-3 border-t border-border bg-muted/20">
            {rights.canPrint && (
              <button
                onClick={() =>
                  handlePrintPayment(
                    viewingRec,
                    viewingCompanyDetail,
                    viewingChain,
                  )
                }
                className="flex items-center gap-1.5 px-3 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] border border-foreground text-foreground hover:bg-primary/10 transition-colors"
              >
                <Printer size={12} /> Print
              </button>
            )}
            {rights.canPrint && (
              <button
                onClick={() =>
                  handleGeneratePdfPayment(
                    viewingRec,
                    viewingCompanyDetail,
                    viewingChain,
                  )
                }
                className="flex items-center gap-1.5 px-3 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] border border-foreground text-foreground hover:bg-primary/10 transition-colors"
              >
                <FileDown size={12} /> Generate PDF
              </button>
            )}
            {rights.canEditStatus(viewingRec.status) && (
              <button
                onClick={() => {
                  setViewingRec(null);
                  setViewingChain(null);
                  openEdit(viewingRec);
                }}
                className="flex items-center gap-1.5 px-3 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] border border-foreground text-foreground hover:bg-primary/10 transition-colors"
              >
                <Edit size={12} />
                Edit
              </button>
            )}
            {rights.canEdit && viewingRec.status === "Approved" && (
              <button
                onClick={() => {
                  const rec = viewingRec;
                  setViewingRec(null);
                  setViewingChain(null);
                  amend.start(rec.id);
                  openEdit(rec);
                }}
                title="Amend — change it with a reason; applies once approved"
                className="flex items-center gap-1.5 px-3 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] border border-foreground text-foreground hover:bg-primary/10 transition-colors"
              >
                <FilePenLine size={12} />
                Amend
              </button>
            )}
            <button
              onClick={() => {
                setViewingRec(null);
                setViewingChain(null);
              }}
              className="px-4 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] bg-foreground text-card border border-foreground hover:bg-foreground/85 transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </div></BodyPortal>
    )}
    </>
  );
}
