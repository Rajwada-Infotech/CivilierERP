// Payment form: the linked invoice's outstanding balance, merged invoices and on-account balance. Moved out of Payment.tsx as it was.
import React from "react";
import { formatINR as formatINRWhole } from "@/utils/formatCurrency";
import { CheckCircle2, Wallet, Layers } from "lucide-react";
import type { ExpenseOption, PaymentRecord, GrnGstBreakdown, OaAdjustCtx } from "../types";
import { deriveBillStatus } from "../partialPayment";
import { previewOAAdjustment } from "@/api/onAccountAdjustment";

const formatINR = (value: unknown, options?: { decimals?: number }) => formatINRWhole(value, { decimals: 2, ...options });

export interface PaymentOutstandingSectionProps {
  form: Omit<PaymentRecord, "id">;
  expenseOptions: ExpenseOption[];
  formKnownTdsAmount: number | null;
  formLiveRemaining: number | null;
  grnGstBreakdown: GrnGstBreakdown | null;
  oaAdjustCtx: OaAdjustCtx | null;
  setOaAdjustCtx: React.Dispatch<React.SetStateAction<OaAdjustCtx | null>>;
  oaBalance: number;
  setOaBalance: React.Dispatch<React.SetStateAction<number>>;
  oaPreview: ReturnType<typeof previewOAAdjustment> | null;
  useOnAccountBalance: boolean;
  setUseOnAccountBalance: React.Dispatch<React.SetStateAction<boolean>>;
}

export function PaymentOutstandingSection({ form, expenseOptions, formKnownTdsAmount, formLiveRemaining, grnGstBreakdown, oaAdjustCtx, setOaAdjustCtx, oaBalance, setOaBalance, oaPreview, useOnAccountBalance, setUseOnAccountBalance }: PaymentOutstandingSectionProps) {
  return (
    <>
    {/* ── Outstanding Balance Card ── */}
    {form.expenseRef && (() => {
      const opt = expenseOptions.find((o) => o.id === form.expenseId || o.docNo === form.expenseRef);
      if (!opt || opt.type === "emi") return null;
      // opt.amount is the stored ENetAmount (GST + billing terms
      // already applied server-side) — normally correct, but a
      // handful of GRN-linked bookings have it stuck at the base
      // (pre-GST) amount from before ENetAmount was computed
      // correctly at save time. When there are no active billing
      // terms on this invoice, the live GST-inclusive GRN total is
      // exactly what ENetAmount should equal, so prefer it when it
      // disagrees — self-heals the stale-data case without
      // touching billing-terms-adjusted invoices, where opt.amount
      // legitimately differs from the raw GST-inclusive total.
      let hasActiveBillingTerms = false;
      try {
        const bt = form.billingTermsData
          ? JSON.parse(form.billingTermsData)
          : [];
        hasActiveBillingTerms =
          Array.isArray(bt) && bt.some((t: any) => t?.applicable);
      } catch {
        /* malformed/legacy data — treat as no active terms */
      }
      const grnInclTotal = grnGstBreakdown?.totals?.totalInclGST ?? 0;
      const netAmt =
        !hasActiveBillingTerms &&
        grnInclTotal > 0 &&
        Math.abs(grnInclTotal - (opt.amount ?? 0)) > 0.01
          ? grnInclTotal
          : (opt.amount ?? 0);
      // TDS withheld at source is never paid to the supplier — the
      // amount actually payable in cash is netAmt minus it. Computed
      // directly from opt.tdsAmount rather than trusting
      // opt.remainingAmount (ExpenseBooking.ERemainingAmount) to
      // already reflect it: that column is only refreshed at
      // approval and on payment changes, so an invoice whose TDS
      // was added afterward (e.g. via an amendment) can still be
      // stuck showing its pre-TDS figure.
      const tdsAmt = formKnownTdsAmount ?? opt.tdsAmount ?? 0;
      const payableAfterTds = Math.max(0, netAmt - tdsAmt);
      // Use live chain-derived values when available (excludes bounced, subtracts bounce charges).
      // formLiveRemaining is already TDS-net (see the effect that sets it), so
      // paid-so-far is payableAfterTds minus it, not netAmt minus it.
      const livePaid = formLiveRemaining != null ? Math.max(0, payableAfterTds - formLiveRemaining) : null;
      // Real cash paid only — TDS is withheld, not paid to the
      // supplier, so it must never be counted as "Paid" here (it
      // gets its own card below instead). opt.totalPaid's fallback
      // path historically folded TDS into the paid figure the
      // moment it was applied to the invoice; strip it back out.
      const paid = livePaid ?? Math.max(0, (opt.totalPaid ?? 0) - tdsAmt);
      const remaining = formLiveRemaining ?? Math.max(0, payableAfterTds - paid);
      const bStatus = deriveBillStatus(paid, remaining, payableAfterTds);
      return (
        <div className="rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-primary flex items-center gap-1.5">
              <Wallet size={9} /> Invoice Balance
            </p>
            <span className={`text-[0.625rem] font-semibold px-2 py-0.5 rounded-none border ${
              bStatus === "Paid"
                ? "bg-primary/10 border-foreground/40 text-foreground"
                : bStatus === "Partially Paid"
                ? "bg-[#ffe2021a] border-amber-500/20 text-amber-700 dark:text-amber-400"
                : "bg-destructive/10 border-destructive/40 text-destructive"
            }`}>
              {bStatus}
            </span>
          </div>
          <div className={`grid gap-2 ${tdsAmt > 0 ? "grid-cols-4" : "grid-cols-3"}`}>
            <div className="text-center">
              <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">Invoice Total</p>
              <p className="font-heading tabular-nums text-xs font-bold text-foreground">{formatINR(netAmt)}</p>
            </div>
            {tdsAmt > 0 && (
              <div className="text-center">
                <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">TDS Deducted</p>
                <p className="font-heading tabular-nums text-xs font-bold text-amber-600 dark:text-amber-400">{formatINR(tdsAmt)}</p>
              </div>
            )}
            <div className="text-center">
              <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">Paid</p>
              <p className="font-heading tabular-nums text-xs font-bold text-foreground">{formatINR(paid)}</p>
            </div>
            <div className="text-center">
              <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">Outstanding</p>
              <p className={`font-heading tabular-nums text-xs font-bold ${remaining > 0 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}>
                {formatINR(remaining)}
              </p>
            </div>
          </div>
        </div>
      );
    })()}

    {/* ── Merged Invoices breakdown ── ("merge invoices into one
        payment" — the amount paid is one combined total, but each
        invoice's own due amount stays visible here, same as how
        the GL posting itself breaks the Dr-Supplier leg down per
        invoice instead of one lump line.) */}
    {form.mergedInvoices.length > 0 && (
      <div className="rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-primary flex items-center gap-1.5">
            <Layers size={9} /> Merged Invoices ({form.mergedInvoices.length})
          </p>
          <span className="font-heading tabular-nums text-xs font-bold text-foreground">{formatINR(form.mergedInvoices.reduce((s, m) => s + m.amount, 0))}</span>
        </div>
        <div className="divide-y divide-border/60">
          {form.mergedInvoices.map((m) => (
            <div key={m.expenseBookingId} className="flex items-center justify-between gap-2 py-1.5">
              <span className="font-heading tabular-nums text-[0.6875rem] text-foreground truncate">{m.docNo}</span>
              <span className="font-heading tabular-nums text-[0.6875rem] font-semibold text-foreground shrink-0">{formatINR(m.amount)}</span>
            </div>
          ))}
        </div>
      </div>
    )}

    {/* ── On A/C Adjustment context banner ── */}
    {oaAdjustCtx && (
      <div className="rounded-xl border border-foreground/40 bg-primary/10 px-4 py-3 flex items-center justify-between">
        <div>
          <p className="text-[0.625rem] font-semibold uppercase tracking-widest text-foreground">
            On A/C Adjustment — {oaAdjustCtx.partyName}
          </p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Select an invoice for this party — the On A/C balance will auto-apply on save
          </p>
          <p className="text-[0.625rem] text-muted-foreground mt-0.5">
            Source: {oaAdjustCtx.sourceDocNo}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className="font-heading tabular-nums text-sm font-bold text-foreground">
            {typeof formatINR === "function" ? formatINR(oaAdjustCtx.availableBalance) : `₹${oaAdjustCtx.availableBalance}`}
          </span>
          <button
            type="button"
            onClick={() => { setOaAdjustCtx(null); setOaBalance(0); }}
            className="text-[0.625rem] text-muted-foreground hover:text-foreground underline"
          >
            Dismiss
          </button>
        </div>
      </div>
    )}

    {/* ── On Account Balance section ── */}
    {form.expenseRef && oaBalance > 0.01 && (() => {
      const preview = oaPreview;
      if (!preview || preview.applyAmount <= 0) return null; // invoice already fully covered — nothing to offer

      return (
        <div className="rounded-2xl border border-foreground/40 bg-gradient-to-br via-foreground/20/[0.07] via-foreground/20/[0.03] to-transparent overflow-hidden shadow-sm">
          <div className="flex items-center justify-between gap-3 px-4 py-3.5 border-b border-foreground/40">
            <div className="flex items-center gap-2.5">
              <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-primary/10 shrink-0">
                <Wallet size={15} className="text-foreground" />
              </div>
              <div>
                <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-foreground">
                  On Account Balance
                </p>
                <p className="text-[0.625rem] text-muted-foreground mt-0.5">Available for this supplier</p>
              </div>
            </div>
            <span className="font-heading tabular-nums text-lg font-bold text-foreground">
              {formatINR(oaBalance)}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setUseOnAccountBalance(!useOnAccountBalance)}
            className="w-full flex items-start gap-3 px-4 py-3.5 text-left hover:bg-primary/10 transition-colors"
          >
            {/* Toggle switch */}
            <span
              className={`relative shrink-0 mt-0.5 w-9 h-5 rounded-full transition-colors ${useOnAccountBalance ? "bg-foreground" : "bg-muted-foreground/25"}`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${useOnAccountBalance ? "translate-x-4" : "translate-x-0"}`}
              />
            </span>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-semibold text-foreground">
                Use on-account balance for this payment
              </p>
              {useOnAccountBalance ? (
                <div className="mt-2 rounded-lg border border-foreground/40 bg-background/60 divide-y divide-emerald-500/10 overflow-hidden">
                  <div className="flex items-center justify-between px-3 py-1.5 text-[0.6875rem]">
                    <span className="text-muted-foreground">Adjusted from balance</span>
                    <span className="font-heading tabular-nums font-semibold text-foreground">
                      {formatINR(preview.applyAmount)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-3 py-1.5 text-[0.6875rem]">
                    <span className="text-muted-foreground">
                      {preview.isFullyCovered ? "Invoice status" : "Remaining outstanding"}
                    </span>
                    {preview.isFullyCovered ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                        <CheckCircle2 size={11} /> Fully settled
                      </span>
                    ) : (
                      <span className="font-heading tabular-nums font-semibold text-amber-600 dark:text-amber-400">
                        {formatINR(preview.invoiceRemainingAfter)}
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-[0.6875rem] text-muted-foreground mt-1">
                  Balance stays untouched — {formatINR(oaBalance)} kept on his on-account.
                </p>
              )}
            </div>
          </button>
        </div>
      );
    })()}
    </>
  );
}
