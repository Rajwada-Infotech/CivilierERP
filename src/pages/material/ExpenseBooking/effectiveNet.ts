import { computeBreakdown, computeGrnNetWithTerms } from "./helpers";

// Same effective-net logic the visible table uses (GRN-linked rows recompute
// from grnTotalAmount + billing terms; everything else falls back to
// computeBreakdown on the stored basicAmount) — kept in sync so the export
// never shows a different number than what's on screen.
// GST-inclusive net, before TDS — computeEffectiveNet() below is what the
// list/export actually display, net of TDS too.
export function computeGrossNet(rec: any): number {
  if (rec.eSourceType === "GRN" && rec.grnTotalAmount != null) {
    const terms =
      rec.billingTerms && rec.billingTerms.length > 0
        ? rec.billingTerms
        : rec.discount
          ? [rec.discount]
          : [];
    return computeGrnNetWithTerms(rec.grnTotalAmount, terms, rec.basicAmount);
  }
  const rbd = computeBreakdown(
    rec.basicAmount,
    rec.cgstRate,
    rec.sgstRate,
    rec.billingTerms && rec.billingTerms.length > 0 ? rec.billingTerms : rec.discount,
    rec.igstRate ?? 0,
  );
  return rec.netAmount ?? rbd.netAmount;
}

// What the supplier is actually owed in cash — gross net minus TDS withheld
// at the invoice. Same "TDS is deducted once, everything downstream reads
// that figure" principle already applied on the Payment page; this is the
// list/export view's own copy of it.
export function computeEffectiveNet(rec: any): number {
  const gross = computeGrossNet(rec);
  const tds = rec.tdsAmount ?? 0;
  return Math.max(0, gross - tds);
}
