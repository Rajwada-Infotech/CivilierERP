// Invoice form, section 4: EMI options and the live schedule. Moved out of MaterialExpenseBooking.tsx as it was.
import React from "react";
import { Input } from "@/components/ui/input";
import { Field } from "./FormPrimitives";
import { EmiSection } from "./EmiSection";
import { computeBreakdown, fmt } from "./helpers";
import type { ExpenseRecord } from "./types";
import { SectionHeader } from "./PickerPrimitives";
import { computeGrnBd } from "./computeGrnBd";
import type { EmiScheduleRow } from "./types";

export interface EmiOptionsSectionProps {
  form: Omit<ExpenseRecord, "id">;
  set: <K extends keyof Omit<ExpenseRecord, "id">>(field: K, value: Omit<ExpenseRecord, "id">[K]) => void;
  bd: ReturnType<typeof computeGrnBd> | ReturnType<typeof computeBreakdown>;
  disableEmi: () => Promise<void>;
  emiBaseAmount: number;
  isEditing: boolean;
  isGRN: boolean;
  liveEmiSchedule: EmiScheduleRow[] | null;
}

export function EmiOptionsSection({ form, set, bd, disableEmi, emiBaseAmount, isEditing, isGRN, liveEmiSchedule }: EmiOptionsSectionProps) {
  return (
    <>
    {/* ── 4. EMI Options ─────────────────────────────────────── */}
    {!isGRN && (
      <div className="space-y-3">
        <SectionHeader label="EMI / Installment Options" />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Payment Type" required>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { value: "full", label: "Full payment" },
                  { value: "partial", label: "Partial payment (EMI)" },
                ] as const
              ).map((opt) => {
                const active = (form.paymentType || "full") === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      set("paymentType", opt.value);
                      if (opt.value === "full") set("partialAmount", 0);
                    }}
                    className={`px-3 py-2.5 rounded-lg border text-sm font-medium text-center transition-colors ${
                      active
                        ? "border-foreground/40 bg-primary/10 text-foreground"
                        : "border-border text-muted-foreground hover:border-foreground hover:text-foreground"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </Field>
          {form.paymentType === "partial" && (
            <Field
              label="Partial Payment Amount (₹)"
              hint="Paid now — EMI is generated for the remaining balance"
            >
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-xs font-semibold">
                  ₹
                </span>
                <Input
                  type="number"
                  min={0}
                  max={bd.netAmount}
                  value={form.partialAmount || ""}
                  onChange={(e) => {
                    const val = Math.min(
                      Math.max(parseFloat(e.target.value) || 0, 0),
                      bd.netAmount,
                    );
                    set("partialAmount", val);
                  }}
                  className="pl-7 font-mono"
                  placeholder="0.00"
                />
              </div>
            </Field>
          )}
        </div>
        {form.paymentType === "partial" &&
          (form.partialAmount ?? 0) > 0 && (
            <div className="flex items-center justify-between rounded-lg border border-amber-500/25 bg-amber-500/5 px-4 py-2.5 text-xs">
              <span className="text-muted-foreground">
                Remaining balance for EMI
              </span>
              <span className="font-mono font-semibold text-amber-600 dark:text-amber-400">
                ₹{fmt(emiBaseAmount)}
              </span>
            </div>
          )}
        <EmiSection
          emi={form.emi}
          netAmount={emiBaseAmount}
          baseDocNo={form.bookingReference}
          onChange={(emi) => set("emi", emi)}
          liveSchedule={isEditing ? liveEmiSchedule : null}
          onDisableEmi={isEditing ? disableEmi : undefined}
        />
      </div>
    )}
    </>
  );
}
