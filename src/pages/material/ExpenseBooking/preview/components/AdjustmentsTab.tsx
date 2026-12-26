import { fmt } from "@/pages/material/ExpenseBooking/helpers";
import { RotateCcw, ArrowDownCircle } from "lucide-react";
import type { AdjustmentsTabProps } from "../types";

/** Adjustments tab — On Account adjustments applied to this invoice. */
export function AdjustmentsTab({ oaAdjustments, oaAdjustmentsLoading, reversingOAId, onReverse, displayNetAmount }: AdjustmentsTabProps) {
  return (
    <div className="px-4 sm:px-6 py-4 sm:py-5 space-y-4">
      <div className="flex items-center gap-2">
        <ArrowDownCircle size={14} className="text-foreground" />
        <span className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground">
          On Account Adjustment History
        </span>
      </div>

      {oaAdjustmentsLoading ? (
        <div className="flex items-center gap-2.5 rounded-xl border border-border bg-muted/20 px-4 py-3">
          <span className="w-3 h-3 border-2 border-primary border-t-transparent rounded-full animate-spin flex-shrink-0" />
          <p className="text-xs text-muted-foreground">Loading adjustment history…</p>
        </div>
      ) : oaAdjustments.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-10 rounded-xl border border-dashed border-border/60 text-center">
          <ArrowDownCircle size={22} className="text-muted-foreground/30" />
          <p className="text-xs text-muted-foreground">
            No On Account adjustments have been applied to this invoice yet.
          </p>
        </div>
      ) : (
        <>
          {/* Summary strip — total adjusted vs. this invoice's own Net
              Payable, matching the Bill Status section's numbers. */}
          <div className="rounded-xl border border-border overflow-hidden">
            <div className="flex items-center justify-between px-4 py-2.5 bg-muted/10">
              <p className="text-xs text-muted-foreground">Total Adjusted from On A/C</p>
              <p className="font-heading tabular-nums text-sm font-semibold text-foreground">
                ₹{fmt(oaAdjustments.reduce((s, a) => s + a.amount, 0))}
              </p>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <p className="text-xs text-muted-foreground">Invoice Net Payable</p>
              <p className="font-heading tabular-nums text-sm font-semibold">₹{fmt(displayNetAmount)}</p>
            </div>
          </div>

          {/* One card per adjustment — supports multiple adjustments
              against the same invoice, potentially from different
              on-account sources, each with its own audit detail. */}
          <div className="space-y-2.5">
            {oaAdjustments.map((adj) => (
              <div key={adj.oaId} className="rounded-xl border border-border overflow-hidden">
                <div className="flex items-center justify-between px-4 py-2.5 bg-muted/10 border-b border-border/60">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-foreground">{adj.partyName}</span>
                    <span className="text-[0.625rem] text-muted-foreground">On A/C Source</span>
                    {adj.mode && (
                      <span className="px-1.5 py-0.5 rounded text-[0.5625rem] font-semibold uppercase tracking-wide bg-muted text-muted-foreground">
                        {adj.mode}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <p className="font-heading tabular-nums text-sm font-bold text-foreground">
                      ₹{fmt(adj.amount)}
                    </p>
                    <button
                      type="button"
                      onClick={() => onReverse(adj.oaId)}
                      disabled={reversingOAId === adj.oaId}
                      title="Reverse this adjustment"
                      className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-50"
                    >
                      <RotateCcw size={13} className={reversingOAId === adj.oaId ? "animate-spin" : ""} />
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 px-4 py-3 text-xs">
                  <div>
                    <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground/80">Adjustment Date</p>
                    <p className="font-medium text-foreground mt-0.5">
                      {adj.date ? new Date(adj.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground/80">Adjustment Doc No</p>
                    <p className="font-heading tabular-nums font-medium text-foreground mt-0.5 truncate" title={adj.adjustmentDocNo || undefined}>
                      {adj.adjustmentDocNo || "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground/80">Remaining On A/C Balance</p>
                    <p className="font-heading tabular-nums font-medium text-foreground mt-0.5">₹{fmt(adj.partyRemainingBalance)}</p>
                  </div>
                  <div>
                    <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground/80">Performed By</p>
                    <p className="font-medium text-foreground mt-0.5 truncate" title={adj.performedBy || undefined}>
                      {adj.performedBy || "—"}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
