import { DocumentChainPanel } from "@/components/material/DocumentChainPanel";
import { fmt } from "@/pages/material/ExpenseBooking/helpers";
import { CheckCircle2, Clock, AlertCircle, Wallet } from "lucide-react";
import type { SectionProps } from "../types";

/** Details tab — bill status, payments so far, and the linked documents. */
export function BillStatus({ previewRecord, fig }: SectionProps) {
  const { displayNetAmount, displayTdsAmount, displayPayableAfterTds, displayRemainingAmount } = fig;
  return (
    <>
    {/* ── Section 7: Bill Status & Payment Summary ── */}
    {previewRecord.billStatus && (
      <div className="border-t border-border/60 pt-4">
        <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
          <Wallet
            size={10}
            className="text-foreground"
          />{" "}
          Bill Status
        </p>
        <div className="flex flex-wrap gap-3 mb-3">
          <div
            className={`flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl border font-semibold ${
              previewRecord.billStatus === "Paid"
                ? "bg-primary/10 border-foreground/40 text-foreground"
                : previewRecord.billStatus === "Partially Paid"
                  ? "bg-[#ffe2021a] border-amber-500/20 text-amber-700 dark:text-amber-400"
                  : "bg-destructive/10 border-destructive/40 text-destructive"
            }`}
          >
            {previewRecord.billStatus === "Paid" ? (
              <CheckCircle2 size={11} />
            ) : previewRecord.billStatus === "Partially Paid" ? (
              <Clock size={11} />
            ) : (
              <AlertCircle size={11} />
            )}
            {previewRecord.billStatus}
          </div>
        </div>
        <div className="rounded-xl border border-border overflow-hidden">
          <div className="divide-y divide-border/60">
            <div className="flex items-center justify-between px-4 py-2.5 bg-muted/10">
              {/* "Net Payable" here means the same thing the Amount
                  Breakdown section above labels "Amount Payable
                  (After TDS)" — i.e. what's actually still owed in
                  cash, TDS already netted out. Kept the two rows'
                  wording aligned so the same number isn't described
                  two different ways in one modal. */}
              <p className="text-xs text-muted-foreground">
                {displayTdsAmount > 0 ? "Amount Payable (After TDS)" : "Net Payable"}
              </p>
              <p className="font-heading tabular-nums text-sm font-semibold">
                ₹{fmt(displayPayableAfterTds)}
              </p>
            </div>
            {displayTdsAmount > 0 && (
              <div className="flex items-center justify-between px-4 py-2.5">
                <p className="text-xs text-muted-foreground">
                  Invoice Total <span className="opacity-60">(before TDS)</span>
                </p>
                <p className="font-heading tabular-nums text-sm text-foreground/80">
                  ₹{fmt(displayNetAmount)}
                </p>
              </div>
            )}
            {displayTdsAmount > 0 && (
              <div className="flex items-center justify-between px-4 py-2.5">
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  TDS Deducted
                </p>
                <p className="font-heading tabular-nums text-sm text-amber-600 dark:text-amber-400 font-semibold">
                  − ₹{fmt(displayTdsAmount)}
                </p>
              </div>
            )}
            {(previewRecord.totalPaid ?? 0) > 0 && (
              <div className="flex items-center justify-between px-4 py-2.5">
                <p className="text-xs text-foreground">
                  Total Paid
                </p>
                <p className="font-heading tabular-nums text-sm text-foreground font-semibold">
                  ₹{fmt(previewRecord.totalPaid ?? 0)}
                </p>
              </div>
            )}
            {displayRemainingAmount > 0 && (
              <div className="flex items-center justify-between px-4 py-2.5 bg-amber-500/5">
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  Remaining
                </p>
                <p className="font-heading tabular-nums text-sm text-amber-600 dark:text-amber-400 font-semibold">
                  ₹{fmt(displayRemainingAmount)}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    )}

    {/* ── Section 7b: Traceability Chain — clickable Linked Documents ── */}
    <DocumentChainPanel docType="expense" id={previewRecord.id ? Number(previewRecord.id) : null} />
    {previewRecord.billStatus && (
      <div className="flex items-center gap-1.5 text-[0.625rem] -mt-2">
        <span
          className={`px-2.5 py-1.5 rounded-lg font-semibold border ${
            previewRecord.billStatus === "Paid"
              ? "bg-primary/10 border-foreground/40 text-foreground"
              : previewRecord.billStatus === "Partially Paid"
                ? "bg-[#ffe2021a] border-amber-500/20 text-amber-700 dark:text-amber-400"
                : "bg-muted border-border text-muted-foreground"
          }`}
        >
          {previewRecord.billStatus}
        </span>
      </div>
    )}

    </>
  );
}
