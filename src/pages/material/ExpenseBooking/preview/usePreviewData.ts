import { useState, useEffect, useMemo } from "react";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { parseJsonArray } from "@/utils/parseJsonArray";
import type { ExpenseRecord } from "@/pages/material/ExpenseBooking/types";
import type { GrnBreakdown } from "./types";

export function usePreviewData(previewRecord: ExpenseRecord | null) {
// GRN item-level GST breakdown (fetched when eSourceType === 'GRN')
const [grnBreakdown, setGrnBreakdown] = useState<GrnBreakdown | null>(null);

// Billing terms fetched from master (used when EBillingTermsData is empty
// but the record has a billingTermId pointing to the master)
const [masterBillingTerms, setMasterBillingTerms] = useState<any[]>([]);

useEffect(() => {
  setGrnBreakdown(null);
  if (!previewRecord) return;

  /**
   * Given a GRNID, fetch /api/grns/:id/gst-breakdown and call setGrnBreakdown.
   * Falls back to synthesizing from inclGST + stored rates if the API returns
   * empty totals (e.g. GRN has no item-level HSN data yet).
   */
  const loadGrnBreakdown = async (grnId: number) => {
    try {
      const r = await fetchWithAuth(`/api/grns/${grnId}/gst-breakdown`);
      const data = r.ok ? await r.json() : null;
      if (data?.totals?.totalInclGST > 0) {
        setGrnBreakdown(data);
        return;
      }
    } catch {
      /* fall through to synthesis */
    }
    // Synthesis fallback: back-calculate from stored incl-GST total + rates.
    // Only fires when the per-item breakdown API returned zero/empty.
    const inclGST = previewRecord.grnTotalAmount ?? 0;
    if (inclGST > 0) {
      const cgstRate = previewRecord.cgstRate ?? 0;
      const sgstRate = previewRecord.sgstRate ?? 0;
      const totalGstRate = cgstRate + sgstRate;
      const base =
        totalGstRate > 0
          ? Math.round((inclGST / (1 + totalGstRate / 100)) * 100) / 100
          : inclGST;
      const cgst = Math.round(((base * cgstRate) / 100) * 100) / 100;
      const sgst = Math.round(((base * sgstRate) / 100) * 100) / 100;
      setGrnBreakdown({
        items: [],
        totals: {
          totalBase: base,
          totalCGST: cgst,
          totalSGST: sgst,
          totalGST: cgst + sgst,
          totalInclGST: inclGST,
        },
      });
    }
  };

  /**
   * Multi-GRN combined invoices (see backend/services/invoiceLinking.js)
   * merge several GRNs raised against the same PO into one booking —
   * eSourceId is only the primary/first of them. Fetching just that one
   * GRN's breakdown (the old behavior) silently understated the total by
   * however much the other linked GRNs contributed. Fetch every linked
   * GRN's breakdown in parallel and sum them instead.
   */
  const loadMergedGrnBreakdown = async (grnIds: number[]) => {
    const results = await Promise.all(
      grnIds.map(async (id) => {
        try {
          const r = await fetchWithAuth(`/api/grns/${id}/gst-breakdown`);
          return r.ok ? await r.json() : null;
        } catch {
          return null;
        }
      }),
    );
    const valid = results.filter(
      (d): d is NonNullable<typeof d> => !!d?.totals,
    );
    if (valid.length === 0) return;
    const merged = valid.reduce(
      (acc, d) => ({
        items: [...acc.items, ...(d.items ?? [])],
        totals: {
          totalBase: acc.totals.totalBase + (d.totals.totalBase ?? 0),
          totalCGST: acc.totals.totalCGST + (d.totals.totalCGST ?? 0),
          totalSGST: acc.totals.totalSGST + (d.totals.totalSGST ?? 0),
          totalGST: acc.totals.totalGST + (d.totals.totalGST ?? 0),
          totalInclGST:
            acc.totals.totalInclGST + (d.totals.totalInclGST ?? 0),
        },
      }),
      {
        items: [] as any[],
        totals: {
          totalBase: 0,
          totalCGST: 0,
          totalSGST: 0,
          totalGST: 0,
          totalInclGST: 0,
        },
      },
    );
    if (merged.totals.totalInclGST > 0) setGrnBreakdown(merged);
  };

  const { eSourceType, eSourceId, linkedGrnIds } = previewRecord;
  const isMultiGRN = !!(linkedGrnIds && linkedGrnIds.length > 1);

  if (eSourceType === "GRN" && isMultiGRN) {
    loadMergedGrnBreakdown(linkedGrnIds!);
  } else if (eSourceType === "GRN" && eSourceId) {
    // Direct GRN link — load its breakdown immediately.
    loadGrnBreakdown(eSourceId);
  } else if ((eSourceType === "PO" || eSourceType === "WO_PO") && eSourceId) {
    // PO-linked booking: find the GRN(s) created against this PO,
    // then load the most recent one's GST breakdown.
    // This is the authoritative source for GST because the PO itself
    // stores rates/GST at booking time, but the GRN holds the actual
    // received quantities and item-level HSN rates used for payment.
    fetchWithAuth(`/api/grns/by-po/${eSourceId}`)
      .then((r) => (r.ok ? r.json().catch(() => ({})) : []))
      .then((grns: { GRNID: number }[]) => {
        if (Array.isArray(grns) && grns.length > 0) {
          // grns is ordered newest-first (ORDER BY GRNID DESC)
          loadGrnBreakdown(grns[0].GRNID);
        }
        // If no GRNs exist for this PO, grnBreakdown stays null →
        // modal falls back to standard breakdown using stored rates.
      })
      .catch(() => {
        /* non-fatal — standard breakdown will be shown */
      });
  }

  // Fetch billing terms master to hydrate terms when EBillingTermsData is missing
  fetchWithAuth("/api/billing-terms")
    .then((r) => (r.ok ? r.json().catch(() => ({})) : []))
    .then((data) => setMasterBillingTerms(Array.isArray(data) ? data : []))
    .catch(() => {});
  // linkedGrnIds is included below on top of id — the preview opens with
  // a list-derived record first (optimistic), then a fresher /:id fetch
  // lands moments later with the same id but a possibly-corrected
  // linkedGrnIds. Without this, that correction would silently never
  // re-trigger the fetch above.
}, [previewRecord?.id, previewRecord?.linkedGrnIds?.join(",")]);

// ── All hooks MUST be declared before any conditional return ──────────────
// Normalise billingTerms — prefer saved EBillingTermsData; if empty but
// billingTermId exists, hydrate from the fetched master record so the modal
// always shows the applied terms and their correct amounts.
const billingTerms = useMemo(() => {
  if (!previewRecord) return [];
  const saved = parseJsonArray(previewRecord.billingTerms ?? []);
  if (saved.length > 0) return saved;
  if (previewRecord.billingTermId && masterBillingTerms.length > 0) {
    const master = masterBillingTerms.find(
      (m: any) =>
        String(m.BillingTermID) === String(previewRecord.billingTermId),
    );
    if (master) {
      return [
        {
          applicable: true,
          type: master.CalculationType === "flat" ? "fixed" : "percentage",
          value: master.DiscountValue ?? 0,
          appliedOn:
            master.CalculationType === "After GST" ? "post-gst" : "pre-gst",
          deductionType:
            master.DeductionType === "Addition" ? "Addition" : "Deduction",
          masterTermId: master.BillingTermID,
          masterTermName: master.Name ?? previewRecord.billingTermName ?? "",
          _key: `master-${master.BillingTermID}`,
        },
      ];
    }
  }
  return [];
}, [
  previewRecord?.billingTerms,
  previewRecord?.billingTermId,
  previewRecord?.billingTermName,
  masterBillingTerms,
]);

// For GRN: compute Net Payable from fetched GRN data + billing terms,
// respecting pre-GST vs post-GST ordering:
//   - Before GST terms: adjust base first, recompute GST on adjusted base, then gross
//   - After GST terms:  apply on gross after GST
const grnNetPayable = useMemo(() => {
  if (!grnBreakdown) return null;

  const origBase = grnBreakdown.totals.totalBase;
  const origCGST = grnBreakdown.totals.totalCGST;
  const origSGST = grnBreakdown.totals.totalSGST;
  const origGross = grnBreakdown.totals.totalInclGST;

  // Effective GST rates derived from actual GRN item totals
  const effectiveCGSTRate = origBase > 0 ? (origCGST / origBase) * 100 : 0;
  const effectiveSGSTRate = origBase > 0 ? (origSGST / origBase) * 100 : 0;

  const preTerms = billingTerms.filter(
    (t: any) => t.appliedOn !== "post-gst",
  );
  const postTerms = billingTerms.filter(
    (t: any) => t.appliedOn === "post-gst",
  );

  // Step 1: apply pre-GST terms to base
  let runningBase = origBase;
  for (const t of preTerms) {
    const amt =
      t.type === "percentage"
        ? (runningBase * (t.value ?? 0)) / 100
        : (t.value ?? 0);
    if (t.deductionType === "Addition") runningBase += amt;
    else runningBase = Math.max(0, runningBase - amt);
  }

  // Step 2: recompute GST on adjusted base
  const adjCGST = (runningBase * effectiveCGSTRate) / 100;
  const adjSGST = (runningBase * effectiveSGSTRate) / 100;
  const gross =
    preTerms.length > 0 ? runningBase + adjCGST + adjSGST : origGross;

  // Step 3: apply post-GST terms on gross
  let running = gross;
  for (const t of postTerms) {
    const amt =
      t.type === "percentage"
        ? (running * (t.value ?? 0)) / 100
        : (t.value ?? 0);
    if (t.deductionType === "Addition") running += amt;
    else running = Math.max(0, running - amt);
  }

  return Math.round(running);
}, [grnBreakdown, billingTerms]);

  return { grnBreakdown, billingTerms, grnNetPayable };
}
