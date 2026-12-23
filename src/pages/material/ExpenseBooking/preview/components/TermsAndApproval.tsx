import { StatusBadge } from "@/components/StatusBadge";
import { fmt } from "@/pages/material/ExpenseBooking/helpers";
import { Receipt, StickyNote, CheckCircle2, Clock, AlertCircle } from "lucide-react";
import type { SectionProps } from "../types";

/** Details tab — billing terms, remarks and approval status. */
export function TermsAndApproval({ previewRecord, fig }: SectionProps) {
  const { billingTerms } = fig;
  return (
    <>
    {/* ── Section 8: Billing Terms ── */}
    {billingTerms.length > 0 && (
      <div className="border-t border-border/60 pt-4">
        <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
          <Receipt
            size={10}
            className="text-foreground"
          />{" "}
          Billing Terms
        </p>
        <div className="bg-muted/20 border border-border rounded-xl px-4 py-3 text-sm text-foreground">
          {billingTerms.length > 0 ? (
            <div className="space-y-2">
              {billingTerms.map((t: any, idx: number) => (
                <div
                  key={t?._key ?? t?.masterTermId ?? idx}
                  className="flex items-center justify-between gap-4"
                >
                  <span className="font-medium text-sm">
                    {t?.masterTermName ||
                      t?.TermName ||
                      t?.Name ||
                      `Term ${idx + 1}`}
                  </span>
                  <span className="text-xs font-heading tabular-nums text-muted-foreground shrink-0">
                    {t?.deductionType === "Addition"
                      ? "+"
                      : t?.deductionType === "Deduction"
                        ? "−"
                        : ""}
                    {t?.type === "percentage"
                      ? `${t?.value ?? 0}%`
                      : `₹${fmt(t?.value ?? 0)}`}
                    {t?.appliedOn === "pre-gst" ? (
                      <span className="ml-1 text-[0.625rem] text-muted-foreground/60">
                        (pre-GST)
                      </span>
                    ) : t?.appliedOn === "post-gst" ? (
                      <span className="ml-1 text-[0.625rem] text-muted-foreground/60">
                        (post-GST)
                      </span>
                    ) : null}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </div>
      </div>
    )}

    {/* ── Section 9: Remarks ── */}
    {previewRecord.remarks && (
      <div className="border-t border-border/60 pt-4">
        <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
          <StickyNote
            size={10}
            className="text-foreground"
          />{" "}
          Remarks
        </p>
        <div className="bg-muted/20 border border-border rounded-xl px-4 py-3 text-sm text-foreground leading-relaxed">
          {previewRecord.remarks}
        </div>
      </div>
    )}

    {/* ── Section 10: Approval Status ── */}
    <div className="border-t border-border/60 pt-4">
      <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
        <CheckCircle2
          size={10}
          className="text-foreground"
        />{" "}
        Approval Status
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 bg-muted/30 border border-border rounded-xl px-4 py-2.5">
          <StatusBadge status={previewRecord.status} />
          <span className="text-xs text-muted-foreground">
            Current Status
          </span>
        </div>
        {previewRecord.status === "Approved" && (
          <div className="flex items-center gap-1.5 text-[0.625rem] text-foreground bg-primary/10 border border-foreground/40 px-3 py-2 rounded-xl">
            <CheckCircle2 size={11} /> Approved & Processed
          </div>
        )}
        {previewRecord.status === "Pending" && (
          <div className="flex items-center gap-1.5 text-[0.625rem] text-amber-600 dark:text-amber-400 bg-[#ffe2021a] border border-amber-500/20 px-3 py-2 rounded-xl">
            <Clock size={11} /> Awaiting Approval
          </div>
        )}
        {previewRecord.status === "Rejected" && (
          <div className="flex items-center gap-1.5 text-[0.625rem] text-destructive bg-destructive/10 border border-destructive/40 px-3 py-2 rounded-xl">
            <AlertCircle size={11} /> Rejected — Review Required
          </div>
        )}
      </div>
    </div>
    </>
  );
}
