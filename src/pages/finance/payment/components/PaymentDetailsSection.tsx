// Payment form: section 2, Payment Details (amounts, TDS, GST summary, the calculation chain). Moved out of Payment.tsx as it was.
import type { PaymentReason } from "@/api/paymentReasonApi";
import React from "react";
import { type OAInvoiceAdjustment } from "@/api/onAccountApi";
import { formatINR as formatINRWhole } from "@/utils/formatCurrency";
import { CheckCircle2, Receipt, CalendarDays, Wallet, TrendingUp } from "lucide-react";
import type { ExpenseOption, PaymentRecord, GrnGstBreakdown } from "../types";
import { Field, SectionHeader, ReadOnlyField } from "../components/FormFields";
import { resolveOutstanding } from "../partialPayment";
import { DateInput } from "@/components/ui/date-input";

const formatINR = (value: unknown, options?: { decimals?: number }) => formatINRWhole(value, { decimals: 2, ...options });

export interface PaymentDetailsSectionProps {
  form: Omit<PaymentRecord, "id">;
  set: <K extends keyof Omit<PaymentRecord, "id">>(field: K, value: Omit<PaymentRecord, "id">[K]) => void;
  editingId: string | null;
  expenseOptions: ExpenseOption[];
  formKnownTdsAmount: number | null;
  formKnownTotalPaid: number | null;
  formLiveRemaining: number | null;
  grnGstBreakdown: GrnGstBreakdown | null;
  isCashMode: boolean;
  oaAdjustmentsForInvoice: OAInvoiceAdjustment[];
  paymentReasons: PaymentReason[];
  saving: boolean;
  selectedContract: any | null;
}

export function PaymentDetailsSection({ form, set, editingId, expenseOptions, formKnownTdsAmount, formKnownTotalPaid, formLiveRemaining, grnGstBreakdown, isCashMode, oaAdjustmentsForInvoice, paymentReasons, saving, selectedContract }: PaymentDetailsSectionProps) {
  return (
    <>
    {/* ── 2. Payment Details ── */}
    <div className="space-y-3">
      <SectionHeader icon={Receipt} label="Payment Details" />
      {editingId && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Doc No">
            <ReadOnlyField value={form.docNo} placeholder="—" />
          </Field>
          <Field label="Root ExB Doc No">
            <ReadOnlyField
              value={form.rootExBDocNo}
              placeholder="Standalone payment"
            />
          </Field>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Payment Purpose" required>
          <select
            value={form.paymentName}
            onChange={(e) => set("paymentName", e.target.value)}
            className="w-full appearance-none px-3 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
          >
            <option value="">— Select reason —</option>
            {/* An existing payment's purpose can be free text that predates
                the reasons master, or a reason since renamed/removed there —
                without this, re-saving such a record would silently swap it
                for whatever option the browser falls back to selecting. */}
            {form.paymentName &&
              !paymentReasons.some((r) => r.name === form.paymentName) && (
                <option value={form.paymentName}>{form.paymentName}</option>
              )}
            {paymentReasons.map((r) => (
              <option key={r.id} value={r.name}>
                {r.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Payment Date" required>
          <div className="relative">
            <CalendarDays
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <DateInput
              value={form.date}
              onChange={(e) => set("date", e.target.value)}
              className="w-full pl-8 pr-3 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 transition [&::-webkit-calendar-picker-indicator]:opacity-60 [&::-webkit-calendar-picker-indicator]:invert [&::-webkit-calendar-picker-indicator]:cursor-pointer"
            />
          </div>
        </Field>
      </div>

      <Field label="Remarks">
        <textarea
          value={form.notes}
          onChange={(e) => set("notes", e.target.value)}
          placeholder="Any additional notes for this payment (optional)"
          rows={2}
          className="w-full px-3 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary resize-none"
        />
      </Field>

      {oaAdjustmentsForInvoice.length > 0 && (
        <div className="rounded-lg border border-foreground/40 bg-primary/10 px-3 py-2 space-y-1">
          {oaAdjustmentsForInvoice.map((adj, i) => (
            <p key={i} className="text-xs text-foreground flex items-center gap-1.5">
              <Wallet size={12} className="shrink-0" />
              On A/C adjusted with <span className="font-heading tabular-nums font-semibold">{formatINR(adj.amount)}</span> from <span className="font-semibold">{adj.partyName}</span>
            </p>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field
          label="Amount (₹)"
          required={isCashMode}
          hint={
            grnGstBreakdown
              ? "Auto-filled from GRN item totals (incl. GST) — editable if needed."
              : selectedContract
                ? "Defaults to the contract's pending balance — lower this for a partial advance."
                : form.expenseRef
                  ? "Net amount from expense booking — editable if needed."
                  : undefined
          }
        >
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-xs font-semibold pointer-events-none">
              ₹
            </span>
            <input
              type="number"
              min={0}
              step={0.01}
              value={form.amount ?? ""}
              onChange={(e) =>
                set("amount", parseFloat(e.target.value) || null)
              }
              placeholder="0.00"
              className="w-full pl-7 pr-3 py-2 rounded-lg text-sm font-heading tabular-nums bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary placeholder:text-muted-foreground/60"
            />
          </div>
        </Field>
        {(form.amount ?? 0) > 0 &&
          (() => {
            // Only render a breakdown when we have reliable GST data:
            // either a GRN item-level breakdown OR explicit GST rates on the booking.
            const hasGrnBreakdown = !!(
              grnGstBreakdown &&
              grnGstBreakdown.totals.totalInclGST > 0
            );
            const hasExplicitGst =
              (form.cgstRate ?? 0) > 0 ||
              (form.sgstRate ?? 0) > 0 ||
              (form.igstRate ?? 0) > 0;
            const hasBaseAmount = !!(
              form.baseAmount && form.baseAmount > 0
            );

            // Don't render if we can't compute a meaningful breakdown
            if (!hasGrnBreakdown && !hasExplicitGst && !hasBaseAmount)
              return null;

            const base = hasBaseAmount
              ? form.baseAmount!
              : (form.amount ?? 0);
            const cgstRate = form.cgstRate ?? 0;
            const sgstRate = form.sgstRate ?? 0;
            const igstRate = form.igstRate ?? 0;

            // TDS is deducted once, at the invoice — GST math above
            // is untouched by it. Resolved fresh from expenseOptions
            // (same source the Invoice Balance card above already
            // uses correctly) rather than trusting form.tdsAmount,
            // which nothing in this form actually sets.
            const tdsOpt = expenseOptions.find(
              (o) => o.id === form.expenseId || o.docNo === form.expenseRef,
            );
            const tdsAmt = formKnownTdsAmount ?? tdsOpt?.tdsAmount ?? 0;

            // Parse billing terms — must be an array of term objects.
            // EDiscountData is a legacy flat discount object {applicable,type,value}
            // and must NOT be treated as billing terms; skip it if not an array.
            let billingTerms: {
              masterTermName?: string;
              type: string;
              value: number;
              appliedOn: string;
              deductionType?: string;
              applicable?: boolean;
            }[] = [];
            try {
              if (form.billingTermsData) {
                const parsed = JSON.parse(form.billingTermsData);
                // Only treat as billing terms if it's a proper array
                // with items that have an `appliedOn` field (billing term shape).
                if (
                  Array.isArray(parsed) &&
                  parsed.length > 0 &&
                  parsed[0].appliedOn !== undefined
                ) {
                  billingTerms = parsed.filter(
                    (t: any) => t.applicable !== false,
                  );
                }
              }
            } catch {
              /* ignore */
            }

            const preGst = billingTerms.filter(
              (t) => t.appliedOn !== "post-gst",
            );
            const postGst = billingTerms.filter(
              (t) => t.appliedOn === "post-gst",
            );

            // Apply pre-GST terms sequentially to taxable base, then
            // recompute GST on adjusted base. Post-GST terms apply on gross.
            let taxable = base;
            const preGstRows: {
              term: (typeof preGst)[0];
              amt: number;
            }[] = [];
            for (const t of preGst) {
              const amt =
                t.type === "percentage"
                  ? (taxable * t.value) / 100
                  : t.value;
              preGstRows.push({ term: t, amt });
              if (t.deductionType === "Addition") taxable += amt;
              else taxable = Math.max(0, taxable - amt);
            }

            // Derive effective GST rates from GRN breakdown to recompute
            // GST correctly on the adjusted taxable base.
            const effectiveCGSTRate =
              grnGstBreakdown && grnGstBreakdown.totals.totalBase > 0
                ? (grnGstBreakdown.totals.totalCGST /
                    grnGstBreakdown.totals.totalBase) *
                  100
                : cgstRate;
            const effectiveSGSTRate =
              grnGstBreakdown && grnGstBreakdown.totals.totalBase > 0
                ? (grnGstBreakdown.totals.totalSGST /
                    grnGstBreakdown.totals.totalBase) *
                  100
                : sgstRate;

            // When pre-GST terms exist, recompute GST on adjusted base.
            // Otherwise use exact per-item sums from GRN breakdown.
            const hasPreTerms = preGstRows.length > 0;
            const cgst = hasPreTerms
              ? (taxable * effectiveCGSTRate) / 100
              : grnGstBreakdown
                ? grnGstBreakdown.totals.totalCGST
                : (taxable * cgstRate) / 100;
            const sgst = hasPreTerms
              ? (taxable * effectiveSGSTRate) / 100
              : grnGstBreakdown
                ? grnGstBreakdown.totals.totalSGST
                : (taxable * sgstRate) / 100;
            const igst = hasPreTerms
              ? 0
              : grnGstBreakdown
                ? 0
                : (taxable * igstRate) / 100;
            let gross = hasPreTerms
              ? taxable + cgst + sgst + igst
              : grnGstBreakdown
                ? grnGstBreakdown.totals.totalInclGST
                : taxable + cgst + sgst + igst;

            // Apply post-GST terms sequentially on gross
            const postGstRows: {
              term: (typeof postGst)[0];
              amt: number;
            }[] = [];
            for (const t of postGst) {
              const amt =
                t.type === "percentage"
                  ? (gross * t.value) / 100
                  : t.value;
              postGstRows.push({ term: t, amt });
              if (t.deductionType === "Addition") gross += amt;
              else gross = Math.max(0, gross - amt);
            }

            // Net Payable = gross after all term adjustments, rounded to nearest rupee
            const net = Math.round(gross);
            const roundOff = net - gross;
            // What's actually still payable in cash — TDS was
            // already withheld/remitted at the invoice, it's not
            // something this payment pays again.
            const netAfterTds = Math.max(0, net - tdsAmt);

            const hasGst = cgst + sgst + igst > 0;
            const hasTerms =
              preGstRows.length > 0 || postGstRows.length > 0;

            const Row = ({
              label,
              sub,
              value,
              color,
              bold,
              large,
            }: {
              label: string;
              sub?: string;
              value: string;
              color?: string;
              bold?: boolean;
              large?: boolean;
            }) => (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span
                    className={`text-xs ${bold ? "font-heading font-semibold text-foreground" : "text-muted-foreground"}`}
                  >
                    {label}
                  </span>
                  {sub && (
                    <p className="text-[0.625rem] text-muted-foreground/60">
                      {sub}
                    </p>
                  )}
                </div>
                <span
                  className={`font-heading tabular-nums shrink-0 ${large ? "text-base font-bold text-primary" : bold ? "text-sm font-semibold text-foreground" : `text-xs ${color ?? "text-muted-foreground"}`}`}
                >
                  {value}
                </span>
              </div>
            );

            return (
              <div className="rounded-xl bg-primary/5 border border-primary/20 px-4 py-3 space-y-2">
                <div className="flex items-center gap-2">
                  <TrendingUp
                    size={13}
                    className="text-primary shrink-0"
                  />
                  <p className="text-[0.625rem] text-muted-foreground uppercase tracking-wider font-heading">
                    Payment Breakdown
                  </p>
                </div>

                {/* ── GST Summary Cards (cumulative) ── */}
                {grnGstBreakdown &&
                  grnGstBreakdown.totals.totalInclGST > 0 && (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-2">
                        {[
                          {
                            label: "Base Amount",
                            value: grnGstBreakdown.totals.totalBase,
                            cls: "border-foreground/40 bg-primary/10 text-foreground",
                          },
                          {
                            label: "CGST",
                            value: grnGstBreakdown.totals.totalCGST,
                            cls: "border-border bg-muted/60 text-foreground",
                          },
                          {
                            label: "SGST",
                            value: grnGstBreakdown.totals.totalSGST,
                            cls: "border-border bg-muted/60 text-foreground",
                          },
                          {
                            label: "Total GST",
                            value: grnGstBreakdown.totals.totalGST,
                            cls: "border-foreground/40 bg-primary/10 text-foreground",
                          },
                        ].map(({ label, value, cls }) => (
                          <div
                            key={label}
                            className={`rounded-lg border px-3 py-2 ${cls}`}
                          >
                            <div className="text-[0.625rem] font-heading uppercase tracking-wider opacity-70">
                              {label}
                            </div>
                            <div className="text-sm font-heading tabular-nums font-bold mt-1">
                              {formatINR(value)}
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="px-4 py-2.5 bg-muted/10 border border-foreground/40 rounded-lg flex flex-wrap items-center gap-1.5 text-[0.6875rem] font-heading tabular-nums mb-2">
                        <span className="text-foreground font-semibold">
                          {formatINR(
                            grnGstBreakdown.totals.totalBase,
                          )}
                        </span>
                        <span className="text-muted-foreground">
                          (base)
                        </span>
                        <span className="text-muted-foreground">
                          +
                        </span>
                        <span className="text-foreground font-semibold">
                          {formatINR(
                            grnGstBreakdown.totals.totalCGST,
                          )}
                        </span>
                        <span className="text-muted-foreground">
                          (CGST)
                        </span>
                        <span className="text-muted-foreground">
                          +
                        </span>
                        <span className="text-foreground font-semibold">
                          {formatINR(
                            grnGstBreakdown.totals.totalSGST,
                          )}
                        </span>
                        <span className="text-muted-foreground">
                          (SGST)
                        </span>
                        <span className="text-muted-foreground">
                          =
                        </span>
                        <span className="text-foreground font-bold">
                          {formatINR(
                            grnGstBreakdown.totals.totalInclGST,
                          )}
                        </span>
                      </div>
                    </>
                  )}

                <div className="space-y-1.5">
                  {/* Base — for GRN breakdown always show totalBase (pre-tax),
                      not form.baseAmount which may still hold the incl-GST figure
                      if the setForm override hasn't landed yet */}
                  <Row
                    label="Basic Amount"
                    sub={grnGstBreakdown ? "Excl. GST" : undefined}
                    value={formatINR(
                      grnGstBreakdown
                        ? grnGstBreakdown.totals.totalBase
                        : base,
                    )}
                  />

                  {/* Pre-GST billing terms */}
                  {preGstRows.map(({ term, amt }, i) => {
                    const isAdd = term.deductionType === "Addition";
                    return (
                      <Row
                        key={i}
                        label={term.masterTermName ?? `Term ${i + 1}`}
                        sub={`${isAdd ? "Addition" : "Deduction"} · Before GST${term.type === "percentage" ? ` · ${term.value}%` : ""}`}
                        value={(isAdd ? "+ " : "− ") + formatINR(amt)}
                        color={
                          isAdd
                            ? "text-foreground"
                            : "text-destructive"
                        }
                      />
                    );
                  })}

                  {/* Taxable subtotal — only show if pre-GST terms changed it */}
                  {preGstRows.length > 0 && (
                    <>
                      <div className="border-t border-border/40 pt-1" />
                      <Row
                        label="Taxable Amount"
                        sub="After pre-GST adjustments"
                        value={formatINR(taxable)}
                        bold
                      />
                    </>
                  )}

                  {/* GST */}
                  {hasGst && (
                    <>
                      {preGstRows.length === 0 && (
                        <div className="border-t border-border/40 pt-1" />
                      )}
                      {grnGstBreakdown ? (
                        /* Cumulative GST totals */
                        <>
                          {grnGstBreakdown.totals.totalCGST > 0 && (
                            <Row
                              label="CGST"
                              value={formatINR(
                                grnGstBreakdown.totals.totalCGST,
                              )}
                              color="text-primary"
                            />
                          )}
                          {grnGstBreakdown.totals.totalSGST > 0 && (
                            <Row
                              label="SGST"
                              value={formatINR(
                                grnGstBreakdown.totals.totalSGST,
                              )}
                              color="text-primary"
                            />
                          )}
                        </>
                      ) : (
                        /* Non-GRN: single averaged rate is the actual rate */
                        <>
                          {cgst > 0 && (
                            <Row
                              label={`CGST @ ${cgstRate}%`}
                              value={formatINR(cgst)}
                              color="text-primary"
                            />
                          )}
                          {sgst > 0 && (
                            <Row
                              label={`SGST @ ${sgstRate}%`}
                              value={formatINR(sgst)}
                              color="text-primary"
                            />
                          )}
                          {igst > 0 && (
                            <Row
                              label={`IGST @ ${igstRate}%`}
                              value={formatINR(igst)}
                              color="text-primary"
                            />
                          )}
                        </>
                      )}
                    </>
                  )}

                  {/* Gross before post-GST — use the pre-computed `gross`
                      variable which equals totalInclGST when a GRN breakdown
                      is available, avoiding the double-count from
                      (inclGST base) + cgst + sgst */}
                  {(hasGst || hasTerms) && (
                    <>
                      <div className="border-t border-border/40 pt-1" />
                      <Row
                        label="Gross Amount"
                        sub={
                          hasGst
                            ? "Taxable + GST"
                            : "Before post-GST adjustments"
                        }
                        value={formatINR(gross)}
                        bold
                      />
                    </>
                  )}

                  {/* Post-GST billing terms */}
                  {postGstRows.map(({ term, amt }, i) => {
                    const isAdd = term.deductionType === "Addition";
                    return (
                      <Row
                        key={i}
                        label={term.masterTermName ?? `Term ${i + 1}`}
                        sub={`${isAdd ? "Addition" : "Deduction"} · After GST${term.type === "percentage" ? ` · ${term.value}%` : ""}`}
                        value={(isAdd ? "+ " : "− ") + formatINR(amt)}
                        color={
                          isAdd
                            ? "text-foreground"
                            : "text-destructive"
                        }
                      />
                    );
                  })}

                  {/* Round off */}
                  {Math.abs(roundOff) >= 0.01 && (
                    <Row
                      label="Round Off"
                      value={
                        (roundOff >= 0 ? "+ " : "− ") +
                        formatINR(Math.abs(roundOff))
                      }
                    />
                  )}

                  {/* Net payable */}
                  <div className="border-t border-border/60 pt-1.5" />
                  <Row
                    label="Net Payable"
                    value={formatINR(net)}
                    bold={tdsAmt <= 0}
                    large={tdsAmt <= 0}
                  />

                  {/* TDS — withheld at the invoice, informational
                      only here, never something this payment pays
                      again. */}
                  {tdsAmt > 0 && (
                    <>
                      <Row
                        label="TDS Deducted"
                        sub="Withheld at invoice — not paid again here"
                        value={"− " + formatINR(tdsAmt)}
                        color="text-amber-500"
                      />
                      <div className="border-t border-border/60 pt-1.5" />
                      <Row
                        label="Amount Payable (After TDS)"
                        value={formatINR(netAfterTds)}
                        bold
                        large
                      />
                    </>
                  )}

                  {/* ── Payment calculation chain ── */}
                  {(() => {
                    const entered = Number(form.amount ?? 0);
                    if (entered <= 0 || Math.abs(entered - netAfterTds) < 0.01) return null;

                    const opt = expenseOptions.find(
                      (o) => o.id === form.expenseId || o.docNo === form.expenseRef,
                    );
                    const prevOutstanding = resolveOutstanding(
                      netAfterTds,
                      formLiveRemaining,
                      formKnownTotalPaid ?? opt?.totalPaid,
                    );
                    const alreadyPaid = Math.max(0, netAfterTds - prevOutstanding);
                    const afterThisPayment = Math.max(0, prevOutstanding - entered);
                    const isExact   = Math.abs(entered - prevOutstanding) < 0.01;
                    const isPartial = !isExact && entered < prevOutstanding;
                    const isOver    = !isExact && entered > prevOutstanding;

                    const chainColor = isOver
                      ? "border-amber-500/30 bg-amber-500/5"
                      : isExact
                        ? "border-foreground/40 bg-primary/10"
                        : "border-foreground/40 bg-primary/10";

                    return (
                      <div className={`mt-3 rounded-xl border px-4 py-3.5 space-y-1.5 text-sm ${chainColor}`}>
                        {/* Step 1: Net − Already Paid = Outstanding (only when there are prior payments) */}
                        {alreadyPaid > 0.01 && (
                          <>
                            <div className="flex justify-between items-center text-muted-foreground">
                              <span>Net payable (after TDS)</span>
                              <span className="font-heading tabular-nums">{formatINR(netAfterTds)}</span>
                            </div>
                            <div className="flex justify-between items-center text-muted-foreground">
                              <span>Already paid</span>
                              <span className="font-heading tabular-nums text-foreground">− {formatINR(alreadyPaid)}</span>
                            </div>
                            <div className="flex justify-between items-center font-semibold border-t border-border/30 pt-1.5">
                              <span>Outstanding</span>
                              <span className="font-heading tabular-nums">{formatINR(prevOutstanding)}</span>
                            </div>
                          </>
                        )}

                        {/* Step 2: Outstanding − This payment = Remaining */}
                        <div className={`flex justify-between items-center text-muted-foreground ${alreadyPaid > 0.01 ? "pt-1" : ""}`}>
                          <span>Outstanding{alreadyPaid <= 0.01 ? ` (full invoice)` : ""}</span>
                          <span className="font-heading tabular-nums">{formatINR(prevOutstanding)}</span>
                        </div>
                        <div className="flex justify-between items-center text-muted-foreground">
                          <span>This payment</span>
                          <span className="font-heading tabular-nums text-primary">− {formatINR(entered)}</span>
                        </div>
                        <div className={`flex justify-between items-center font-bold border-t border-border/30 pt-1.5 ${
                          isExact || isOver
                            ? "text-foreground"
                            : "text-amber-600 dark:text-amber-400"
                        }`}>
                          <span className="flex items-center gap-1.5">
                            {isExact
                              ? <><CheckCircle2 size={12} /> Fully settled</>
                              : isPartial
                                ? "Remaining"
                                : <><Wallet size={12} /> On A/c for {form.paidTo || "Supplier"}</>}
                          </span>
                          <span className="font-heading tabular-nums text-base">
                            {isOver ? `+ ${formatINR(entered - prevOutstanding)}` : formatINR(afterThisPayment)}
                          </span>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            );
          })()}
      </div>
    </div>
    </>
  );
}
