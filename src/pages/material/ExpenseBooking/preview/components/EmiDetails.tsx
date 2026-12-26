import { fmt } from "@/pages/material/ExpenseBooking/helpers";
import { CreditCard } from "lucide-react";
import type { SectionProps } from "../types";

/** Details tab — EMI schedule, when the invoice is paid in instalments. */
export function EmiDetails({ previewRecord, fig }: SectionProps) {
  const { hasEmi } = fig;
  return (
    <>
    {/* ── Section 4: EMI Details ── */}
    {hasEmi && (
      <div className="border-t border-border/60 pt-4">
        <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
          <CreditCard
            size={10}
            className="text-foreground"
          />{" "}
          EMI / Installment Plan
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-primary/10 border border-foreground/40 rounded-xl p-3 text-center">
            <p className="text-[0.625rem] text-muted-foreground uppercase tracking-wider mb-1">
              Installments
            </p>
            <p className="font-heading tabular-nums text-lg font-bold text-foreground">
              {previewRecord.emi!.installmentCount}
            </p>
            <p className="text-[0.625rem] text-muted-foreground">total</p>
          </div>
          <div className="bg-primary/10 border border-foreground/40 rounded-xl p-3 text-center">
            <p className="text-[0.625rem] text-muted-foreground uppercase tracking-wider mb-1">
              Per EMI
            </p>
            <p className="font-heading tabular-nums text-base font-bold text-foreground">
              ₹{fmt(previewRecord.emi!.emiAmount ?? 0)}
            </p>
            <p className="text-[0.625rem] text-muted-foreground">amount</p>
          </div>
          <div className="bg-muted/30 border border-border rounded-xl p-3 text-center">
            <p className="text-[0.625rem] text-muted-foreground uppercase tracking-wider mb-1">
              Start Date
            </p>
            <p className="text-sm font-semibold">
              {previewRecord.emi!.startDate || "—"}
            </p>
            <p className="text-[0.625rem] text-muted-foreground">first emi</p>
          </div>
          <div className="bg-muted/30 border border-border rounded-xl p-3 text-center">
            <p className="text-[0.625rem] text-muted-foreground uppercase tracking-wider mb-1">
              Frequency
            </p>
            <p className="text-sm font-semibold capitalize">
              {previewRecord.emi!.frequency || "Monthly"}
            </p>
            <p className="text-[0.625rem] text-muted-foreground">cycle</p>
          </div>
        </div>
      </div>
    )}

    </>
  );
}
