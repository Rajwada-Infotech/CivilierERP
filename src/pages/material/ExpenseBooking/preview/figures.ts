import { computeBreakdown, fmt, fmtQty } from "@/pages/material/ExpenseBooking/helpers";
import type { ExpenseRecord } from "@/pages/material/ExpenseBooking/types";
import type { InvoiceFigures, InvoiceItemRow } from "@/utils/invoiceDocument";
import type { PreviewFigures } from "./types";

/** The figures the preview shows, worked out from the record and the loaded GRN breakdown and terms. */
export function derivePreviewFigures(
  previewRecord: ExpenseRecord,
  { grnBreakdown, billingTerms, grnNetPayable }: Pick<PreviewFigures, "grnBreakdown" | "billingTerms" | "grnNetPayable">,
): PreviewFigures {
const hasEmi = !!(
  previewRecord.emi?.enabled && previewRecord.emi?.installmentCount
);

// For the standard (non-GRN) breakdown, use computeBreakdown for GST components
const effectiveTerms =
  billingTerms.length > 0 ? billingTerms : previewRecord.discount;
const rbd = computeBreakdown(
  previewRecord.basicAmount,
  previewRecord.cgstRate,
  previewRecord.sgstRate,
  effectiveTerms,
  previewRecord.igstRate ?? 0,
);
const hasIgst = (previewRecord.igstRate || 0) > 0;
const hasDiscount =
  previewRecord.discount && (previewRecord.discount.value || 0) > 0;
const cgstAmt = rbd.cgstAmount;
const sgstAmt = rbd.sgstAmount;
const igstAmt = rbd.igstAmount ?? 0;

// Net Payable: GRN records use grnNetPayable (live calc from GRN data + terms).
// Non-GRN records use rbd.netAmount (computeBreakdown from stored fields).
const displayNetAmount =
  grnNetPayable !== null ? grnNetPayable : rbd.netAmount;

// TDS is deducted at source — the Breakdown's own "Net Payable" figure
// was showing the pre-TDS amount with no deduction line at all, so the
// TDS Details section below looked disconnected from what's actually
// payable. Surface it here too.
const displayTdsAmount = previewRecord.tdsId
  ? Number(previewRecord.tdsAmount) || 0
  : 0;
const displayPayableAfterTds = Math.max(0, displayNetAmount - displayTdsAmount);

const displayRemainingAmount = Math.max(
  0,
  displayPayableAfterTds - (previewRecord.totalPaid ?? 0),
);

  return {
    grnBreakdown, billingTerms, grnNetPayable, hasEmi, effectiveTerms, rbd, hasIgst, hasDiscount: !!hasDiscount,
    cgstAmt, sgstAmt, igstAmt, displayNetAmount, displayTdsAmount, displayPayableAfterTds, displayRemainingAmount,
  };
}

// ── Print / Generate PDF ──────────────────────────────────────────────────
// Both render the shared letterhead document (invoiceDocument.ts). The
// amounts passed in are the very figures this modal displays above (GRN-
// linked bookings use the live GRN breakdown, the rest computeBreakdown), so
// the printed invoice can never disagree with the screen.
export function buildInvoiceFigures(previewRecord: ExpenseRecord, fig: PreviewFigures): InvoiceFigures {
  const { grnBreakdown, cgstAmt, sgstAmt, igstAmt, displayNetAmount, displayTdsAmount, displayPayableAfterTds, displayRemainingAmount } = fig;
  const hasGrnItems = !!grnBreakdown && grnBreakdown.items.length > 0;
  const directItems = (previewRecord.directItems ?? []).filter((it) => Number(it.amount) > 0);
  const allocations = previewRecord.expenseHeadAllocations ?? [];
  const basic = hasGrnItems ? grnBreakdown!.totals.totalBase : previewRecord.basicAmount;

  const items: InvoiceItemRow[] = hasGrnItems
    ? grnBreakdown!.items.map((it, i) => ({
        name: it.itemName || `Item ${i + 1}`,
        qty: fmtQty(it.receivedQty),
        amount: Number(it.baseAmount) || 0,
        sub: Number(it.gstAmount) > 0 ? `GST ${it.gstPercent}%  ·  ₹${fmt(it.gstAmount)}` : null,
      }))
    : directItems.length > 0
      ? directItems.map((it) => ({
          name: it.description || "Item",
          qty: `${fmtQty(it.qty)}${it.uom ? ` ${it.uom}` : ""}`,
          amount: Number(it.amount) || 0,
          sub: `Rate ₹${fmt(it.rate)}`,
        }))
      : allocations.length > 0
        ? allocations.map((a: any) => ({ name: a.label ?? "Expense Head", qty: "—", amount: Number(a.amount) || 0 }))
        : [{ name: previewRecord.expenseHeadName || previewRecord.bookingName || "Booking", qty: "—", amount: previewRecord.basicAmount }];

  const gst = hasGrnItems
    ? [
        ...(grnBreakdown!.totals.totalCGST > 0 ? [{ label: "CGST", amount: grnBreakdown!.totals.totalCGST }] : []),
        ...(grnBreakdown!.totals.totalSGST > 0 ? [{ label: "SGST", amount: grnBreakdown!.totals.totalSGST }] : []),
        ...(grnBreakdown!.totals.totalGST - grnBreakdown!.totals.totalCGST - grnBreakdown!.totals.totalSGST > 0.005
          ? [{ label: "IGST", amount: grnBreakdown!.totals.totalGST - grnBreakdown!.totals.totalCGST - grnBreakdown!.totals.totalSGST }]
          : []),
      ]
    : [
        ...(cgstAmt > 0 ? [{ label: `CGST (${previewRecord.cgstRate}%)`, amount: cgstAmt }] : []),
        ...(sgstAmt > 0 ? [{ label: `SGST (${previewRecord.sgstRate}%)`, amount: sgstAmt }] : []),
        ...(igstAmt > 0 ? [{ label: `IGST (${previewRecord.igstRate}%)`, amount: igstAmt }] : []),
      ];

  return {
    items,
    basic,
    gst,
    net: displayNetAmount,
    tds: displayTdsAmount,
    tdsPercentage: previewRecord.tdsPercentage,
    payable: displayPayableAfterTds,
    paid: previewRecord.totalPaid ?? 0,
    remaining: displayRemainingAmount,
  };
}
