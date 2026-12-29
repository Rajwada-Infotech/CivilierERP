import { fmt } from "@/pages/material/ExpenseBooking/helpers";
import { GLAccountPath } from "@/components/finance/GLAccountPath";
import { FileText } from "lucide-react";
import type { SectionProps } from "../types";

/** Details tab — the vendor invoice and its expense-head allocation. */
export function InvoiceAllocation({ previewRecord}: Pick<SectionProps, "previewRecord">) {
  return (
    <>
    {/* ── Section 6: Invoice & Allocation ── */}
    {(previewRecord.vendorInvoiceNo ||
      previewRecord.costCenter ||
      previewRecord.glAccount ||
      (previewRecord.expenseHeadAllocations && previewRecord.expenseHeadAllocations.length > 0) ||
      previewRecord.workDoneRef ||
      previewRecord.tdsId ||
      (previewRecord.additionalCharges &&
        previewRecord.additionalCharges.length > 0)) && (
      <div className="border-t border-border/60 pt-4">
        <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
          <FileText
            size={10}
            className="text-foreground"
          />{" "}
          Invoice &amp; Allocation
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {([
            { label: "Vendor Invoice No", value: previewRecord.vendorInvoiceNo, mono: true },
            { label: "Vendor Invoice Date", value: previewRecord.vendorInvoiceDate },
            { label: "Cost Centre", value: previewRecord.costCenter },
            { label: "Marketing Campaign", value: previewRecord.campaignName },
            // Expense Head is rendered separately below — either its
            // full nested chart-of-accounts path (single legacy
            // EGLAccountId) or a multi-row breakdown (new
            // ExpenseHeadAllocation rows) — so it's excluded from this
            // plain-tile grid except for the oldest free-text-only
            // records that predate any real ledger link at all.
            ...(!previewRecord.glAccountId && (!previewRecord.expenseHeadAllocations || previewRecord.expenseHeadAllocations.length === 0)
              ? [{ label: "Expense Head", value: previewRecord.glAccount }]
              : []),
            { label: "Work Done Ref", value: previewRecord.workDoneRef, mono: true, accent: "text-foreground" },
          ] as { label: string; value: any; mono?: boolean; accent?: string }[])
            .filter((f) => !!f.value)
            .map(({ label, value, mono, accent }) => (
              <div key={label} className="px-3 py-2.5 rounded-xl bg-muted/30 border border-border/50">
                <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground mb-0.5">{label}</p>
                <p className={`text-xs font-semibold truncate ${mono ? `font-heading tabular-nums ${accent ?? "text-foreground"}` : "text-foreground"}`}>{value}</p>
              </div>
            ))}
        </div>
        {previewRecord.expenseHeadAllocations && previewRecord.expenseHeadAllocations.length > 0 ? (
          <div className="mt-3 rounded-xl border border-border overflow-hidden">
            <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground px-3 py-2 bg-muted/30 border-b border-border">
              Expense Head{previewRecord.expenseHeadAllocations.length > 1 ? "s" : ""}
            </p>
            {previewRecord.expenseHeadAllocations.map((a) => (
              <div key={a._key} className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border/50 last:border-b-0">
                <span className="text-xs text-foreground truncate">
                  {a.label}
                  {a.code ? <span className="ml-1.5 font-heading tabular-nums text-[0.625rem] text-muted-foreground">({a.code})</span> : null}
                </span>
                <span className="text-xs font-heading tabular-nums font-semibold text-foreground shrink-0">
                  ₹{Number(a.amount).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
            ))}
          </div>
        ) : previewRecord.glAccountId ? (
          <div className="mt-3 px-3 py-2.5 rounded-xl bg-muted/30 border border-border/50">
            <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground mb-1.5">Expense Head (Chart of Accounts)</p>
            <GLAccountPath
              glAccountName={previewRecord.glAccountName || previewRecord.glAccount}
              glAccountGroupId={previewRecord.glAccountGroupId}
            />
          </div>
        ) : null}
        {previewRecord.tdsId && (
          <div className="mt-3 rounded-xl border border-border overflow-hidden">
            <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground px-3 py-2 bg-muted/30 border-b border-border">
              TDS Details
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3">
              {[
                { label: "TDS Nature", value: previewRecord.tdsNature },
                { label: "TDS Name", value: previewRecord.tdsName },
                { label: "TDS Rate", value: previewRecord.tdsPercentage != null ? `${previewRecord.tdsPercentage}%` : null },
                { label: "TDS Amount", value: previewRecord.tdsAmount != null ? `₹${Number(previewRecord.tdsAmount).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null },
              ].map(({ label, value }) => (
                <div key={label}>
                  <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground mb-0.5">{label}</p>
                  <p className="text-xs font-semibold text-foreground truncate">{value ?? "—"}</p>
                </div>
              ))}
            </div>
          </div>
        )}
        {previewRecord.additionalCharges &&
          previewRecord.additionalCharges.length > 0 && (
            <div className="mt-3 rounded-xl border border-border overflow-hidden">
              <p className="text-[0.625rem] uppercase tracking-wider text-muted-foreground px-3 py-2 bg-muted/30 border-b border-border">
                Additional Charges
              </p>
              <div className="divide-y divide-border/50">
                {previewRecord.additionalCharges.map((c, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between px-3 py-2"
                  >
                    <span className="text-xs text-foreground">
                      {c.label || `Charge ${i + 1}`}
                    </span>
                    <span className="font-heading tabular-nums text-xs font-semibold">
                      ₹{fmt(c.amount || 0)}
                    </span>
                  </div>
                ))}
                <div className="flex items-center justify-between px-3 py-2 bg-muted/20">
                  <span className="text-xs font-semibold">
                    Total Additional
                  </span>
                  <span className="font-heading tabular-nums text-xs font-bold">
                    ₹
                    {fmt(
                      previewRecord.additionalCharges.reduce(
                        (s, c) => s + (c.amount || 0),
                        0,
                      ),
                    )}
                  </span>
                </div>
              </div>
            </div>
          )}
      </div>
    )}

    </>
  );
}
