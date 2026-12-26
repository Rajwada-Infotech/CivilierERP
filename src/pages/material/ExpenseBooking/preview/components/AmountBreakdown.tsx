import { fmt, fmtQty } from "@/pages/material/ExpenseBooking/helpers";
import { Truck, Banknote, TrendingUp } from "lucide-react";
import type { SectionProps } from "../types";

/** Details tab — amount breakdown: per GRN item when the invoice is GRN-linked, else from the stored rates. */
export function AmountBreakdown({ previewRecord, fig }: SectionProps) {
  const { grnBreakdown, billingTerms, rbd, hasIgst, hasDiscount, cgstAmt, sgstAmt, igstAmt, displayNetAmount, displayTdsAmount, displayPayableAfterTds } = fig;
  return (
    <>
    {/* ── Section 3: Amount Breakdown ── */}
    <div className="border-t border-border/60 pt-4">
      <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
        <Banknote
          size={10}
          className="text-foreground"
        />{" "}
        Amount Breakdown
      </p>

      {/* ── GRN per-item breakdown (accurate) ── */}
      {grnBreakdown ? (
        <div className="space-y-3">
          <div className="rounded-xl border border-foreground/40 bg-primary/10 overflow-hidden">
            <div className="flex items-center gap-2 px-3 py-2 border-b border-foreground/40 bg-primary/10">
              <Truck size={11} className="text-foreground shrink-0" />
              <span className="text-[0.625rem] font-heading font-semibold text-foreground">
                GST Breakdown by Item
              </span>
            </div>
            {grnBreakdown.items.length === 0 && null}
            <div
              className="overflow-x-auto"
              style={{
                display:
                  grnBreakdown.items.length === 0 ? "none" : undefined,
              }}
            >
              <table className="w-full text-[0.6875rem]">
                <thead>
                  <tr className="border-b border-foreground/40 bg-muted/10">
                    <th className="px-3 py-1.5 text-left text-muted-foreground font-heading uppercase tracking-wider text-[0.5625rem]">
                      Item
                    </th>
                    <th className="px-3 py-1.5 text-right text-muted-foreground font-heading uppercase tracking-wider text-[0.5625rem]">
                      Qty
                    </th>
                    <th className="px-3 py-1.5 text-right text-foreground font-heading uppercase tracking-wider text-[0.5625rem]">
                      Incl.
                    </th>
                    <th className="px-3 py-1.5 text-right text-foreground font-heading uppercase tracking-wider text-[0.5625rem]">
                      Base
                    </th>
                    <th className="px-3 py-1.5 text-right text-foreground font-heading uppercase tracking-wider text-[0.5625rem]">
                      Tax
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-emerald-500/[0.08]">
                  {grnBreakdown.items.map((item, idx) => (
                    <tr key={idx} className="hover:bg-primary/10">
                      <td className="px-3 py-1.5 font-medium text-foreground max-w-[120px] truncate">
                        {item.itemName || `Item ${idx + 1}`}
                      </td>
                      <td className="px-3 py-1.5 text-right font-heading tabular-nums text-foreground">
                        {fmtQty(item.receivedQty)}
                      </td>
                      <td className="px-3 py-1.5 text-right font-heading tabular-nums font-semibold text-foreground">
                        ₹{fmt(item.totalAmountInclGST)}
                      </td>
                      <td className="px-3 py-1.5 text-right font-heading tabular-nums font-semibold text-foreground">
                        ₹{fmt(item.baseAmount)}
                      </td>
                      <td className="px-3 py-1.5 text-right font-heading tabular-nums font-semibold text-foreground">
                        ₹{fmt(item.gstAmount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t-2 border-foreground/40 bg-muted/10">
                  <tr>
                    <td
                      colSpan={2}
                      className="px-3 py-1.5 text-[0.5625rem] font-heading uppercase text-muted-foreground"
                    >
                      Totals
                    </td>
                    <td className="px-3 py-1.5 text-right font-heading tabular-nums text-xs font-bold text-foreground">
                      ₹{fmt(grnBreakdown.totals.totalInclGST)}
                    </td>
                    <td className="px-3 py-1.5 text-right font-heading tabular-nums text-xs font-bold text-foreground">
                      ₹{fmt(grnBreakdown.totals.totalBase)}
                    </td>
                    <td className="px-3 py-1.5 text-right font-heading tabular-nums text-xs font-bold text-foreground">
                      ₹{fmt(grnBreakdown.totals.totalGST)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
          {/* Cumulative GST summary — recomputes GST when pre-GST terms adjust the base.
          Row order mirrors how the amount is actually derived: pre-GST terms
          adjust the base BEFORE tax, so they render before CGST/SGST/Gross;
          post-GST terms adjust the gross AFTER tax, so they render after it. */}
          {(() => {
            const origBase = grnBreakdown.totals.totalBase;
            const origCGST = grnBreakdown.totals.totalCGST;
            const origSGST = grnBreakdown.totals.totalSGST;
            const origGross = grnBreakdown.totals.totalInclGST;
            const effectiveCGSTRate =
              origBase > 0 ? (origCGST / origBase) * 100 : 0;
            const effectiveSGSTRate =
              origBase > 0 ? (origSGST / origBase) * 100 : 0;

            const preTerms = billingTerms.filter(
              (t: any) => t.appliedOn !== "post-gst",
            );
            const postTerms = billingTerms.filter(
              (t: any) => t.appliedOn === "post-gst",
            );

            // Running base after pre-GST terms, captured per-term for display
            const preTermRows: { term: any; base: number; amt: number }[] =
              [];
            let taxableBase = origBase;
            for (const t of preTerms) {
              const amt =
                t.type === "percentage"
                  ? (taxableBase * (t.value ?? 0)) / 100
                  : (t.value ?? 0);
              preTermRows.push({ term: t, base: taxableBase, amt });
              if (t.deductionType === "Addition") taxableBase += amt;
              else taxableBase = Math.max(0, taxableBase - amt);
            }

            const hasPreTerms = preTerms.length > 0;
            const displayCGST = hasPreTerms
              ? (taxableBase * effectiveCGSTRate) / 100
              : origCGST;
            const displaySGST = hasPreTerms
              ? (taxableBase * effectiveSGSTRate) / 100
              : origSGST;
            const displayGross = hasPreTerms
              ? taxableBase + displayCGST + displaySGST
              : origGross;

            // Running gross after post-GST terms, captured per-term for display
            const postTermRows: { term: any; base: number; amt: number }[] =
              [];
            let runGross = displayGross;
            for (const t of postTerms) {
              const amt =
                t.type === "percentage"
                  ? (runGross * (t.value ?? 0)) / 100
                  : (t.value ?? 0);
              postTermRows.push({ term: t, base: runGross, amt });
              if (t.deductionType === "Addition") runGross += amt;
              else runGross = Math.max(0, runGross - amt);
            }

            const renderTermRow = (
              row: { term: any; amt: number },
              isPreGst: boolean,
              i: number,
            ) => {
              const { term: t, amt } = row;
              const isAdd = t.deductionType === "Addition";
              return (
                <div
                  key={t._key ?? t.masterTermId ?? `${isPreGst}-${i}`}
                  className={`flex items-center justify-between px-4 py-2.5 ${isAdd ? "bg-primary/10" : "bg-destructive/10"}`}
                >
                  <p
                    className={`text-xs flex items-center gap-1.5 ${isAdd ? "text-foreground" : "text-destructive"}`}
                  >
                    <TrendingUp size={10} />
                    {t.masterTermName || `Term ${i + 1}`}
                    <span className="font-heading tabular-nums text-[0.625rem] opacity-70">
                      {t.type === "percentage"
                        ? `${t.value ?? 0}%`
                        : `₹${fmt(t.value ?? 0)}`}
                    </span>
                    <span className="text-[0.625rem] text-muted-foreground/60">
                      ({isPreGst ? "pre-GST" : "post-GST"})
                    </span>
                  </p>
                  <p
                    className={`font-heading tabular-nums text-sm font-semibold ${isAdd ? "text-foreground" : "text-destructive"}`}
                  >
                    {isAdd ? "+ " : "− "}₹{fmt(amt)}
                  </p>
                </div>
              );
            };

            return (
              <div className="rounded-xl border border-border overflow-hidden divide-y divide-border/50 text-sm">
                <div className="flex items-center justify-between px-4 py-2.5 bg-muted/10">
                  <div>
                    <p className="text-xs font-medium">Basic Amount</p>
                    <p className="text-[0.625rem] text-muted-foreground">
                      Pre-tax value (excl. GST)
                    </p>
                  </div>
                  <p className="font-heading tabular-nums text-sm font-semibold">
                    ₹{fmt(origBase)}
                  </p>
                </div>
                {preTermRows.map((row, i) => renderTermRow(row, true, i))}
                {displayCGST > 0 && (
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <div>
                      <p className="text-xs text-muted-foreground">
                        CGST
                      </p>
                      <p className="text-[0.625rem] text-muted-foreground">
                        Central GST
                      </p>
                    </div>
                    <p className="font-heading tabular-nums text-sm text-foreground/80">
                      + ₹{fmt(displayCGST)}
                    </p>
                  </div>
                )}
                {displaySGST > 0 && (
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <div>
                      <p className="text-xs text-muted-foreground">
                        SGST
                      </p>
                      <p className="text-[0.625rem] text-muted-foreground">
                        State GST
                      </p>
                    </div>
                    <p className="font-heading tabular-nums text-sm text-foreground/80">
                      + ₹{fmt(displaySGST)}
                    </p>
                  </div>
                )}
                <div className="flex items-center justify-between px-4 py-2.5 bg-muted/20">
                  <div>
                    <p className="text-xs font-medium">Gross Amount</p>
                    <p className="text-[0.625rem] text-muted-foreground">
                      Basic + CGST + SGST
                    </p>
                  </div>
                  <p className="font-heading tabular-nums text-sm font-semibold">
                    ₹{fmt(displayGross)}
                  </p>
                </div>
                {postTermRows.map((row, i) => renderTermRow(row, false, i))}
              </div>
            );
          })()}
          <div className="flex items-center justify-between px-4 py-3 bg-primary/10 border border-foreground/40 rounded-xl">
            <p className="text-xs font-heading font-bold text-foreground uppercase tracking-wider">
              Net Payable
            </p>
            <p className="font-heading tabular-nums text-base font-bold text-foreground">
              ₹{fmt(displayNetAmount)}
            </p>
          </div>
          {displayTdsAmount > 0 && (
            <>
              <div className="flex items-center justify-between px-4 py-2.5 bg-amber-500/5 border border-amber-500/20 rounded-xl">
                <p className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                  <TrendingUp size={10} />
                  TDS Deducted
                  {previewRecord.tdsPercentage != null && (
                    <span className="font-heading tabular-nums text-[0.625rem] bg-[#ffe2021a] px-1.5 py-0.5 rounded">
                      {previewRecord.tdsPercentage}%
                    </span>
                  )}
                </p>
                <p className="font-heading tabular-nums text-sm font-semibold text-amber-600 dark:text-amber-400">
                  − ₹{fmt(displayTdsAmount)}
                </p>
              </div>
              <div className="flex items-center justify-between px-4 py-3 bg-primary/10 border border-primary/20 rounded-xl">
                <p className="text-xs font-heading font-bold text-primary uppercase tracking-wider">
                  Amount Payable (After TDS)
                </p>
                <p className="font-heading tabular-nums text-base font-bold text-primary">
                  ₹{fmt(displayPayableAfterTds)}
                </p>
              </div>
            </>
          )}
        </div>
      ) : (
        /* ── Standard breakdown (non-GRN) ── */
        <div className="rounded-xl border border-border overflow-hidden">
          <div className="divide-y divide-border/60">
            <div className="flex items-center justify-between px-4 py-2.5 bg-muted/10">
              <p className="text-xs text-muted-foreground">
                Basic Amount
              </p>
              <p className="font-heading tabular-nums text-sm font-semibold">
                ₹{fmt(previewRecord.basicAmount)}
              </p>
            </div>
            {!hasIgst && (previewRecord.cgstRate || 0) > 0 && (
              <div className="flex items-center justify-between px-4 py-2.5">
                <p className="text-xs text-muted-foreground">CGST</p>
                <p className="font-heading tabular-nums text-sm text-foreground/80">
                  + ₹{fmt(cgstAmt)}
                </p>
              </div>
            )}
            {!hasIgst && (previewRecord.sgstRate || 0) > 0 && (
              <div className="flex items-center justify-between px-4 py-2.5">
                <p className="text-xs text-muted-foreground">SGST</p>
                <p className="font-heading tabular-nums text-sm text-foreground/80">
                  + ₹{fmt(sgstAmt)}
                </p>
              </div>
            )}
            {hasIgst && (
              <div className="flex items-center justify-between px-4 py-2.5">
                <p className="text-xs text-muted-foreground">IGST</p>
                <p className="font-heading tabular-nums text-sm text-foreground/80">
                  + ₹{fmt(igstAmt)}
                </p>
              </div>
            )}
            {!hasIgst &&
              (previewRecord.cgstRate || 0) === 0 &&
              (previewRecord.sgstRate || 0) === 0 && (
                <div className="flex items-center justify-between px-4 py-2.5">
                  <p className="text-xs text-muted-foreground">GST</p>
                  <p className="text-xs text-muted-foreground">
                    Not applicable
                  </p>
                </div>
              )}
            {/* Billing Terms — rendered directly from billingTerms so they
                always appear regardless of applicable flag. Pre-GST terms use
                basicAmount as base; post-GST terms use gross (basic + GST). */}
            {billingTerms.map((t: any, i: number) => {
              const isPreGst = t.appliedOn !== "post-gst";
              const gross =
                rbd.taxableAmount +
                rbd.cgstAmount +
                rbd.sgstAmount +
                (rbd.igstAmount ?? 0);
              const base = isPreGst ? previewRecord.basicAmount : gross;
              const amt =
                t.type === "percentage"
                  ? (base * (t.value ?? 0)) / 100
                  : (t.value ?? 0);
              const isAdd = t.deductionType === "Addition";
              return (
                <div
                  key={t._key ?? t.masterTermId ?? i}
                  className={`flex items-center justify-between px-4 py-2.5 ${isAdd ? "bg-primary/10" : "bg-destructive/10"}`}
                >
                  <p
                    className={`text-xs flex items-center gap-1.5 ${isAdd ? "text-foreground" : "text-destructive"}`}
                  >
                    <TrendingUp size={10} />
                    {t.masterTermName || `Term ${i + 1}`}
                    <span className="font-heading tabular-nums text-[0.625rem] bg-current/10 px-1.5 py-0.5 rounded opacity-70">
                      {t.type === "percentage"
                        ? `${t.value ?? 0}%`
                        : `₹${fmt(t.value ?? 0)}`}
                    </span>
                    <span className="text-[0.625rem] text-muted-foreground/60">
                      ({isPreGst ? "pre-GST" : "post-GST"})
                    </span>
                  </p>
                  <p
                    className={`font-heading tabular-nums text-sm font-semibold ${isAdd ? "text-foreground" : "text-destructive"}`}
                  >
                    {isAdd ? "+ " : "− "}₹{fmt(amt)}
                  </p>
                </div>
              );
            })}
            {/* Legacy single-discount fallback (no billing terms array) */}
            {billingTerms.length === 0 && hasDiscount && (
              <div className="flex items-center justify-between px-4 py-2.5 bg-destructive/10">
                <p className="text-xs text-destructive flex items-center gap-1.5">
                  <TrendingUp size={10} />
                  Discount
                  {previewRecord.discount?.type === "percentage" &&
                  previewRecord.discount?.value ? (
                    <span className="font-heading tabular-nums text-[0.625rem] bg-destructive/10 px-1.5 py-0.5 rounded">
                      {previewRecord.discount.value}%
                    </span>
                  ) : null}
                </p>
                <p className="font-heading tabular-nums text-sm text-destructive">
                  − ₹{fmt((rbd as any).discountAmount)}
                </p>
              </div>
            )}
          </div>
          <div className="flex items-center justify-between px-4 py-3 bg-primary/10 border-t border-foreground/40">
            <p className="text-xs font-heading font-bold text-foreground uppercase tracking-wider">
              Net Payable
            </p>
            <p className="font-heading tabular-nums text-base font-bold text-foreground">
              ₹{fmt(displayNetAmount)}
            </p>
          </div>
          {displayTdsAmount > 0 && (
            <>
              <div className="flex items-center justify-between px-4 py-2.5 bg-amber-500/5 border-t border-amber-500/20">
                <p className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                  <TrendingUp size={10} />
                  TDS Deducted
                  {previewRecord.tdsPercentage != null && (
                    <span className="font-heading tabular-nums text-[0.625rem] bg-[#ffe2021a] px-1.5 py-0.5 rounded">
                      {previewRecord.tdsPercentage}%
                    </span>
                  )}
                </p>
                <p className="font-heading tabular-nums text-sm font-semibold text-amber-600 dark:text-amber-400">
                  − ₹{fmt(displayTdsAmount)}
                </p>
              </div>
              <div className="flex items-center justify-between px-4 py-3 bg-primary/10 border-t border-primary/20">
                <p className="text-xs font-heading font-bold text-primary uppercase tracking-wider">
                  Amount Payable (After TDS)
                </p>
                <p className="font-heading tabular-nums text-base font-bold text-primary">
                  ₹{fmt(displayPayableAfterTds)}
                </p>
              </div>
            </>
          )}
        </div>
      )}
    </div>

    </>
  );
}
