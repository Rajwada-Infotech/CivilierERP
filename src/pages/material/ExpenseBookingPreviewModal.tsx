import React, { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { SHEET_FRAME_CSS, SheetMark, statusTone } from "@/components/sheet/Sheet";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import {
  CalendarDays,
  Truck,
  User,
  Package,
  Banknote,
  TrendingUp,
  CreditCard,
  Receipt,
  StickyNote,
  CheckCircle2,
  Clock,
  AlertCircle,
  Edit,
  FileText,
  Wallet,
  Printer,
  FileDown,
  X,
} from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { DocumentChainPanel } from "@/components/material/DocumentChainPanel";
import { parseJsonArray } from "@/utils/parseJsonArray";
import {
  computeBreakdown,
  fmt,
  fmtQty,
} from "@/pages/material/ExpenseBooking/helpers";
import type { ExpenseRecord } from "@/pages/material/ExpenseBooking/types";
import { GLAccountPath } from "@/components/finance/GLAccountPath";
import { getOAAdjustmentsForInvoice, reverseOAAdjustment, type OAInvoiceAdjustment } from "@/api/onAccountApi";
import { toast } from "sonner";
import { printInvoice, downloadInvoicePdf, type InvoiceFigures, type InvoiceItemRow } from "@/utils/invoiceDocument";
import { RotateCcw } from "lucide-react";
import { ArrowDownCircle } from "lucide-react";
import { fmtAmount as fmtAmountWith } from "@/lib/format";

interface GRNItemLine {
  itemName?: string;
  orderedQty: number;
  receivedQty: number;
  remainingQty: number;
  uom?: string;
  rate?: number;
  quantity?: number;
  totalAmount?: number;
}

interface ExpenseBookingPreviewModalProps {
  previewRecord: ExpenseRecord | null;
  onClose: () => void;
  onEdit: (record: ExpenseRecord) => void;
  /** Gates the Edit button — defaults to true so existing callers that
   *  don't pass this (yet) keep their current behavior; the real
   *  MaterialExpenseBooking.tsx caller now passes rights.canEdit. */
  canEdit?: boolean;
  /** May edit it after approval (Post-approval rights). */
  canPostApprove?: boolean;
}

export function ExpenseBookingPreviewModal({
  previewRecord,
  onClose,
  onEdit,
  canEdit = true,
  canPostApprove = true,
}: ExpenseBookingPreviewModalProps) {
  // GRN item-level GST breakdown (fetched when eSourceType === 'GRN')
  const [grnBreakdown, setGrnBreakdown] = useState<{
    items: {
      itemName: string;
      gstPercent: number;
      receivedQty: number;
      totalAmountInclGST: number;
      baseAmount: number;
      cgstRate: number;
      cgstAmount: number;
      sgstRate: number;
      sgstAmount: number;
      gstAmount: number;
    }[];
    totals: {
      totalBase: number;
      totalCGST: number;
      totalSGST: number;
      totalGST: number;
      totalInclGST: number;
    };
  } | null>(null);

  // Billing terms fetched from master (used when EBillingTermsData is empty
  // but the record has a billingTermId pointing to the master)
  const [masterBillingTerms, setMasterBillingTerms] = useState<any[]>([]);

  const [previewTab, setPreviewTab] = useState<"details" | "posting" | "adjustments">(
    "details",
  );

  // On-Account adjustments applied to this invoice — reuses the same
  // dbo.OnAccountLedger-backed lookup the Payment page's amount breakdown
  // already relies on (see backend/utils/oaAdjustments.js), so this tab and
  // that breakdown never disagree about what's been applied.
  const [oaAdjustments, setOaAdjustments] = useState<OAInvoiceAdjustment[]>([]);
  const [oaAdjustmentsLoading, setOaAdjustmentsLoading] = useState(false);
  const [reversingOAId, setReversingOAId] = useState<number | null>(null);

  const reloadOAAdjustments = () => {
    if (!previewRecord?.bookingReference) return;
    setOaAdjustmentsLoading(true);
    getOAAdjustmentsForInvoice(previewRecord.bookingReference)
      .then(setOaAdjustments)
      .catch(() => setOaAdjustments([]))
      .finally(() => setOaAdjustmentsLoading(false));
  };

  useEffect(() => {
    if (previewTab !== "adjustments" || !previewRecord?.bookingReference) return;
    reloadOAAdjustments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewTab, previewRecord?.bookingReference]);

  async function handleReverseAdjustment(oaId: number) {
    if (!window.confirm("Reverse this On Account adjustment? The amount will be restored to the party's on-account balance and this invoice's outstanding balance will increase again.")) return;
    setReversingOAId(oaId);
    try {
      await reverseOAAdjustment(oaId);
      toast.success("On-account adjustment reversed");
      reloadOAAdjustments();
    } catch (err: any) {
      toast.error(err?.message || "Couldn't reverse the adjustment.");
    } finally {
      setReversingOAId(null);
    }
  }
  const [invPostingData, setInvPostingData] = useState<any | null>(null);
  const [invPostingLoading, setInvPostingLoading] = useState(false);
  const [invPosting, setInvPosting] = useState(false);
  const [invPostingError, setInvPostingError] = useState<string | null>(null);

  // Fetch invoice posting data when posting tab opens
  useEffect(() => {
    if (previewTab !== "posting" || !previewRecord?.id) return;
    setInvPostingLoading(true);
    setInvPostingData(null);
    fetchWithAuth(`/api/expense-booking/${previewRecord.id}/posting`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setInvPostingData(d ?? null))
      .catch(() => setInvPostingData(null))
      .finally(() => setInvPostingLoading(false));
  }, [previewTab, previewRecord?.id]);

  // Auto-post as soon as the posting tab's data has loaded and it isn't
  // posted yet — no manual "Post to GL" click; the journal entry is created
  // the moment the user looks at the posting tab.
  useEffect(() => {
    if (
      previewTab !== "posting" ||
      invPostingLoading ||
      !invPostingData ||
      invPostingData.isPosted ||
      invPosting ||
      !previewRecord?.id
    )
      return;
    const recordId = previewRecord.id;
    setInvPosting(true);
    setInvPostingError(null);
    fetchWithAuth(`/api/expense-booking/${recordId}/post-to-gl`, { method: "POST" })
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body?.error ?? "Posting failed");
        setInvPostingData((prev: any) => ({
          ...prev,
          isPosted: true,
          jvNo: body.jvNo,
          jvId: body.jvId,
        }));
      })
      .catch((err: any) => setInvPostingError(err.message ?? "Posting failed"))
      .finally(() => setInvPosting(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewTab, invPostingLoading, invPostingData, previewRecord?.id]);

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
  const billingTerms = React.useMemo(() => {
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
  const grnNetPayable = React.useMemo(() => {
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

  // ── Guard: nothing to render ───────────────────────────────────────────────
  if (!previewRecord) return null;

  // ── Derived values (non-hooks, safe after the guard) ──────────────────────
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

  // ── Print / Generate PDF ──────────────────────────────────────────────────
  // Both render the shared letterhead document (invoiceDocument.ts). The
  // amounts passed in are the very figures this modal displays above (GRN-
  // linked bookings use the live GRN breakdown, the rest computeBreakdown), so
  // the printed invoice can never disagree with the screen.
  const buildInvoiceFigures = (): InvoiceFigures => {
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
  };

  const handlePrintInvoice = () => {
    void printInvoice(previewRecord, buildInvoiceFigures());
  };

  const handleGenerateInvoicePdf = async () => {
    const toastId = toast.loading("Generating PDF...");
    try {
      await downloadInvoicePdf(previewRecord, buildInvoiceFigures());
      toast.success("PDF downloaded", { id: toastId });
    } catch {
      toast.error("Couldn't generate PDF", { id: toastId });
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-stretch sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4 expense-preview-modal">
      {/* carries its own copy of the frame styles, so it looks the same wherever it is opened from */}
      <style>{SHEET_FRAME_CSS}</style>
      <style>{`
        @media print {
          body > * { display: none !important; }
          .expense-preview-modal { display: block !important; position: static !important; background: white !important; box-shadow: none !important; max-height: none !important; overflow: visible !important; border: none !important; border-radius: 0 !important; transform: none !important; padding: 0 !important; }
          .expense-preview-inner { max-height: none !important; overflow: visible !important; border: none !important; border-radius: 0 !important; box-shadow: none !important; max-width: 100% !important; width: 100% !important; }
          .expense-preview-print-hide { display: none !important; }
          .expense-preview-inner { outline: none !important; background-image: none !important; }
        }
      `}</style>
      <div className="sheet-frame expense-preview-inner w-full max-w-5xl h-[100dvh] max-h-[100dvh] sm:h-auto sm:max-h-[92vh] overflow-y-auto" style={{ margin: 0 }}>

        {/* ── Sticky header ── */}
        <div className="sticky top-0 bg-card z-10 expense-preview-print-hide" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
          <div className="flex items-start justify-between px-4 sm:px-6 py-4 gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="font-heading font-bold text-base sm:text-lg tabular-nums tracking-tight truncate max-w-[180px] sm:max-w-none">
                  {previewRecord.bookingReference ?? "—"}
                </h2>
                <SheetMark text={previewRecord.status || "—"} tone={statusTone(previewRecord.status || "")} />
              </div>
              <p className="font-heading text-[0.625rem] font-semibold text-muted-foreground uppercase tracking-[0.14em] mt-1.5">Invoice</p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                onClick={handlePrintInvoice}
                className="inline-flex items-center gap-1.5 px-2 sm:px-3 py-2 border border-foreground font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-foreground hover:bg-primary/10 transition-colors"
              >
                <Printer size={13} /><span className="hidden sm:inline">Print</span>
              </button>
              <button
                onClick={handleGenerateInvoicePdf}
                className="inline-flex items-center gap-1.5 px-2 sm:px-3 py-2 border border-foreground font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-foreground hover:bg-primary/10 transition-colors"
              >
                <FileDown size={13} /><span className="hidden sm:inline">Generate PDF</span>
              </button>
              {canEdit && (previewRecord.status !== "Approved" || canPostApprove) && (
                <button
                  onClick={() => { onClose(); onEdit(previewRecord); }}
                  className="inline-flex items-center gap-1.5 px-2 sm:px-3 py-2 bg-foreground text-card border border-foreground font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] hover:bg-foreground/85 transition-colors"
                >
                  <Edit size={13} /><span className="hidden sm:inline">Edit</span>
                </button>
              )}
              <button
                onClick={onClose}
                className="p-2 rounded-lg hover:bg-muted transition-colors text-muted-foreground"
              >
                <X size={16} />
              </button>
            </div>
          </div>
        </div>

        {/* ── Tab bar ── */}
        <div className="flex items-center gap-1 px-4 sm:px-6 pt-1 border-b border-border bg-card expense-preview-print-hide">
          {(["details", "posting", "adjustments"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setPreviewTab(tab)}
              className={`flex items-center gap-1.5 px-4 py-2.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] border-b-2 -mb-px transition-colors ${
                previewTab === tab ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab === "details" ? (
                <FileText size={12} />
              ) : tab === "posting" ? (
                <Wallet size={12} />
              ) : (
                <ArrowDownCircle size={12} />
              )}
              {tab === "details" ? "Details" : tab === "posting" ? "Posting" : "Adjustments"}
              {tab === "adjustments" && oaAdjustments.length > 0 && (
                <span className="ml-0.5 px-1.5 py-0.5 rounded-none text-[0.5625rem] bg-muted text-muted-foreground leading-none">
                  {oaAdjustments.length}
                </span>
              )}
            </button>
          ))}
        </div>

        {previewTab === "posting" && (
          <div className="px-4 sm:px-6 py-4 sm:py-5 space-y-4">
            {/* Header row */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Wallet size={14} className="text-foreground" />
                <span className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground">
                  Journal Entry — Invoice Posting
                </span>
              </div>
              {invPostingLoading ? (
                <span className="text-[0.625rem] text-muted-foreground">Loading…</span>
              ) : invPostingData?.isPosted ? (
                <span className="text-[0.625rem] px-2 py-0.5 rounded-none bg-primary/10 text-foreground border border-foreground/40 font-medium">
                  Posted · {invPostingData.jvNo}
                </span>
              ) : null}
            </div>

            {invPostingLoading ? (
              <div className="rounded-xl border border-border py-10 text-center text-xs text-muted-foreground">
                Loading posting details…
              </div>
            ) : !invPostingData ? (
              <div className="rounded-xl border border-dashed border-border py-10 text-center text-xs text-muted-foreground">
                Could not load posting data.
              </div>
            ) : (() => {
              const { isGrnLinked, baseAmount, taxAmount, totalAmount, tdsAmount = 0, accounts, grnBreakdown, expenseHeadAllocations: postingAllocations } = invPostingData;
              const isMultiGrn = isGrnLinked && Array.isArray(grnBreakdown) && grnBreakdown.length > 1;
              const fmtAmt = (n: number) => fmtAmountWith(n, { decimals: 2, symbol: "", emptyAsZero: true });
              const fmtGrnDate = (d: string | null) =>
                d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
              type PostRow = { key: string; label: string; code: string | null; side: "debit" | "credit"; amount: number };
              type PostGroup = {
                groupKey: string; docNo: string | null; date: string | null; rows: PostRow[];
                itemName?: string | null; qty?: number | null; rate?: number | null; uom?: string | null; costCentreName?: string | null;
              };
              // TDS is withheld from the supplier, not paid out — split the
              // credit side into Supplier (net of TDS) + TDS Payable, same
              // as backend/routes/expenseBooking.js's post-to-gl creditLegs.
              const tdsShareOf = (fullAmount: number) =>
                tdsAmount <= 0 ? 0 : fullAmount >= totalAmount - 0.5 ? tdsAmount : Math.round((fullAmount / totalAmount) * tdsAmount * 100) / 100;
              const creditLegs = (keyPrefix: string, fullAmount: number): PostRow[] => {
                const tdsShare = tdsShareOf(fullAmount);
                const supplierShare = Math.round((fullAmount - tdsShare) * 100) / 100;
                return [
                  { key: `${keyPrefix}-supplier`, label: accounts?.supplier?.label ?? "Supplier / Creditor A/c", code: accounts?.supplier?.code ?? null, side: "credit", amount: supplierShare },
                  ...(tdsShare > 0
                    ? [{ key: `${keyPrefix}-tds`, label: accounts?.tdsPayable?.label ?? "TDS Payable A/c", code: accounts?.tdsPayable?.code ?? null, side: "credit" as const, amount: tdsShare }]
                    : []),
                ];
              };
              // ONE combined debit leg for the whole TDS amount, to its own
              // Nature-specific GL head (194C/194J/...) — not lumped into
              // the Expense Head/Purchase/PGRN debit, which is reduced by
              // this same amount below.
              const tdsNatureRow: PostRow[] = tdsAmount > 0
                ? [{ key: "tdsNature", label: accounts?.tdsNature?.label ?? "TDS Nature A/c", code: accounts?.tdsNature?.code ?? null, side: "debit", amount: tdsAmount }]
                : [];
              // GRN-linked: base (net of this GRN's TDS share) clears the
              // GRN provision; tax (if any) is recognized as confirmed ITC
              // (GST Credit Available) — mirrors backend/routes/
              // expenseBooking.js's post-to-gl line construction. A
              // combined invoice groups the legs by GRN (one group per
              // GRN, each dated with that GRN's own entry date) instead of
              // lumping every GRN's contribution into one row per account.
              const grnRows = (g: any): PostRow[] => [
                { key: "pgrn",     label: accounts?.pgrn?.label     ?? "Provision for Pending GRN A/c", code: accounts?.pgrn?.code ?? null,     side: "debit",  amount: Math.round((g.baseAmount - tdsShareOf(g.totalAmount)) * 100) / 100 },
                ...(g.taxAmount > 0
                  ? [{ key: "gstCredit", label: accounts?.gstCredit?.label ?? "GST Credit Available", code: accounts?.gstCredit?.code ?? null, side: "debit" as const, amount: g.taxAmount }]
                  : []),
                ...creditLegs("grn", g.totalAmount),
              ];
              // Item-wise breakdown — each line item posts its own PGRN
              // (clearing) + GST Credit pair, same visual language as the
              // GRN's own Posting tab (src/pages/material/GRN.tsx), instead
              // of one lumped PGRN row per GRN. The item's own GL Account
              // still isn't debited here (that substitution already
              // happened at GRN-posting time) — shown as context only.
              // Total TDS is subtracted off the single largest item's PGRN
              // row (display-only simplification of the backend's per-GRN,
              // per-cost-centre proportional split) so debit still sums
              // exactly to totalAmount.
              const itemBreakdownRows: any[] = Array.isArray(invPostingData.itemBreakdown) ? invPostingData.itemBreakdown : [];
              const itemBreakdownBaseSum = Math.round(itemBreakdownRows.reduce((s, it) => s + (Number(it.baseAmount) || 0), 0) * 100) / 100;
              const hasItemBreakdown = isGrnLinked && itemBreakdownRows.length > 0 && Math.abs(itemBreakdownBaseSum - baseAmount) < 0.5;
              type ItemGroup = { groupKey: string; itemName: string | null; qty: number | null; rate: number | null; uom: string | null; costCentreName: string | null; grnNo: string | null; rows: PostRow[] };
              const itemGroups: ItemGroup[] = hasItemBreakdown
                ? (() => {
                    const biggestIdx = itemBreakdownRows.reduce((maxI, it, i, arr) => (Number(it.baseAmount) > Number(arr[maxI].baseAmount) ? i : maxI), 0);
                    return itemBreakdownRows.map((it: any, idx: number) => ({
                      groupKey: String(it.itemId ?? idx),
                      itemName: it.itemName ?? null,
                      qty: it.qty ?? null,
                      rate: it.rate ?? null,
                      uom: it.uom ?? null,
                      costCentreName: it.costCentre?.name ?? null,
                      grnNo: isMultiGrn ? it.grnNo ?? null : null,
                      rows: [
                        {
                          key: `pgrn-${idx}`,
                          label: it.glHeadName ? `${accounts?.pgrn?.label ?? "Provision for Pending GRN A/c"} (was ${it.glHeadName})` : (accounts?.pgrn?.label ?? "Provision for Pending GRN A/c"),
                          code: accounts?.pgrn?.code ?? null,
                          side: "debit",
                          amount: idx === biggestIdx ? Math.round((Number(it.baseAmount) - tdsAmount) * 100) / 100 : Math.round(Number(it.baseAmount) * 100) / 100,
                        },
                        ...(Number(it.gstAmount) > 0
                          ? [{ key: `gst-${idx}`, label: accounts?.gstCredit?.label ?? "GST Credit Available", code: accounts?.gstCredit?.code ?? null, side: "debit" as const, amount: Math.round(Number(it.gstAmount) * 100) / 100 }]
                          : []),
                      ],
                    }));
                  })()
                : [];
              // Direct (non-GRN, e.g. DINV) booking. Two possible shapes:
              //  1. Multi Expense Head allocations (migration 303) — these
              //     ARE the real debit legs actually posted, one row per
              //     head, straight from the backend. Preferred whenever
              //     present.
              //  2. Legacy single EGLAccountId — one lumped debit leg, with
              //     line-item / GST breakdown shown for readability only
              //     (the real posted leg is still the one lump amount).
              const hasAllocations = !isGrnLinked && Array.isArray(postingAllocations) && postingAllocations.length > 0;
              const directItems = (previewRecord?.directItems ?? []).filter((it: any) => Number(it.amount) > 0);
              const directItemsSum = Math.round(directItems.reduce((s: number, it: any) => s + (Number(it.amount) || 0), 0) * 100) / 100;
              // Only show the per-item split when it actually reconciles to
              // the base amount being posted — otherwise (manual override,
              // stale items after an edit, etc.) fall back to one lumped
              // row rather than showing a breakdown whose sum wouldn't
              // match the Total row beneath it.
              // Gated off when TDS is present: this per-item breakdown is a
              // readability-only alternative to the single lumped Purchase
              // row below, and its rows aren't individually reduced by
              // TDS — showing them alongside a separate TDS Nature row
              // would double the TDS amount in the displayed total. The
              // lumped Purchase row (which IS reduced by TDS) covers this
              // case correctly instead.
              const hasDirectItems = !isGrnLinked && !hasAllocations && tdsAmount <= 0 && directItems.length > 0 && Math.abs(directItemsSum - baseAmount) < 0.5;
              const purchaseLabel = accounts?.purchase?.label ?? "Purchase A/c";
              const purchaseCode = accounts?.purchase?.code ?? null;
              const groups: PostGroup[] = isGrnLinked
                ? hasItemBreakdown
                  ? [
                      ...itemGroups.map((g) => ({ groupKey: g.groupKey, docNo: g.grnNo, date: null, rows: g.rows, itemName: g.itemName, qty: g.qty, rate: g.rate, uom: g.uom, costCentreName: g.costCentreName })),
                      ...(tdsNatureRow.length > 0 ? [{ groupKey: "tds-nature", docNo: null, date: null, rows: tdsNatureRow }] : []),
                      { groupKey: "credit", docNo: null, date: null, rows: creditLegs("grn", totalAmount) },
                    ]
                  : [
                      ...(isMultiGrn
                        ? grnBreakdown.map((g: any) => ({ groupKey: String(g.grnId), docNo: g.docNo, date: g.date, rows: grnRows(g) }))
                        : [{ groupKey: "single", docNo: null, date: null, rows: grnRows({ baseAmount, taxAmount, totalAmount }) }]),
                      ...(tdsNatureRow.length > 0 ? [{ groupKey: "tds-nature", docNo: null, date: null, rows: tdsNatureRow }] : []),
                    ]
                : [
                    {
                      groupKey: "direct",
                      docNo: null,
                      date: null,
                      rows: [
                        ...(hasAllocations
                          ? // Mirrors backend/routes/expenseBooking.js's post-to-gl
                            // split EXACTLY: each row's amount is GST-inclusive, so
                            // scale by the invoice's own (base - TDS)/total ratio to
                            // get its net debit, with GST posted as ONE combined GST
                            // Credit Available row and TDS as its own Nature row below
                            // — never the full inclusive amount straight to the
                            // Expense Head.
                            (() => {
                              const netRatio = totalAmount > 0 ? (baseAmount - tdsAmount) / totalAmount : 1;
                              const headRows = postingAllocations.map((a: any) => ({
                                key: `head-${a.allocationId}`,
                                label: a.lHeadName,
                                code: a.lHeadCode,
                                side: "debit" as const,
                                amount: Math.round((Number(a.amount) || 0) * netRatio * 100) / 100,
                              }));
                              const headNetSum = headRows.reduce((s, r) => s + r.amount, 0);
                              const gstLegAmount = Math.round((totalAmount - tdsAmount - headNetSum) * 100) / 100;
                              return [
                                ...headRows,
                                ...(gstLegAmount > 0
                                  ? [{ key: "gst", label: accounts?.gstCredit?.label ?? "GST Credit Available", code: accounts?.gstCredit?.code ?? null, side: "debit" as const, amount: gstLegAmount }]
                                  : []),
                                ...tdsNatureRow,
                              ];
                            })()
                          : hasDirectItems
                            ? [
                                ...directItems.map((it: any, idx: number) => ({
                                  key: `item-${it._key ?? idx}`,
                                  label: `${purchaseLabel} — ${it.description || "Item"}`,
                                  code: purchaseCode,
                                  side: "debit" as const,
                                  amount: Number(it.amount) || 0,
                                })),
                                ...(taxAmount > 0
                                  ? [{ key: "gst", label: accounts?.gstCredit?.label ?? "GST Credit Available", code: accounts?.gstCredit?.code ?? null, side: "debit" as const, amount: taxAmount }]
                                  : []),
                                ...tdsNatureRow,
                              ]
                            : [
                                { key: "purchase", label: purchaseLabel, code: purchaseCode, side: "debit" as const, amount: Math.round((baseAmount - tdsAmount) * 100) / 100 },
                                ...(taxAmount > 0
                                  ? [{ key: "gst", label: accounts?.gstCredit?.label ?? "GST Credit Available", code: accounts?.gstCredit?.code ?? null, side: "debit" as const, amount: taxAmount }]
                                  : []),
                                ...tdsNatureRow,
                              ]),
                        ...creditLegs("direct", totalAmount),
                      ],
                    },
                  ];
              return (
                <>
                  {isGrnLinked ? (
                    <div className="text-[0.625rem] text-muted-foreground bg-muted/30 rounded-lg px-3 py-1.5 border border-border/50">
                      GRN-linked invoice — Provision for Pending GRN is debited (reversing the GRN posting); Supplier is credited.
                      {isMultiGrn && " Combines multiple GRNs — grouped below by GRN with its own entry date."}
                    </div>
                  ) : hasAllocations ? (
                    <div className="text-[0.625rem] text-muted-foreground bg-muted/30 rounded-lg px-3 py-1.5 border border-border/50">
                      Direct booking — split across {postingAllocations.length} Expense Head{postingAllocations.length > 1 ? "s" : ""} below (each its own debit leg); Supplier is credited for the total.
                    </div>
                  ) : (
                    <div className="text-[0.625rem] text-muted-foreground bg-muted/30 rounded-lg px-3 py-1.5 border border-border/50">
                      Direct booking — debited to <span className="font-medium text-foreground">{purchaseLabel}</span>{purchaseCode ? ` (${purchaseCode})` : ""}; Supplier is credited.
                      {hasDirectItems && " Broken down by line item below."}
                    </div>
                  )}

                  {isGrnLinked && Array.isArray(invPostingData.costCentreBreakdown) && invPostingData.costCentreBreakdown.length > 1 && (
                    <div className="rounded-xl border border-border overflow-hidden">
                      <div className="px-3 sm:px-4 py-2 bg-muted/40 border-b border-border text-[0.625rem] uppercase tracking-widest text-muted-foreground font-semibold">
                        Cost Centre — Money Breakdown
                      </div>
                      <div className="divide-y divide-border/50">
                        {invPostingData.costCentreBreakdown.map((b: any, i: number) => (
                          <div key={b.costCentre?.id ?? `unassigned-${i}`} className="flex items-center justify-between px-3 sm:px-4 py-2.5 text-xs">
                            <span className="text-foreground font-medium">{b.costCentre?.name || "Unassigned"}</span>
                            <span className="font-heading tabular-nums text-muted-foreground">₹{fmtAmt(b.totalAmount)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="rounded-xl border border-border overflow-hidden">
                    <div className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] bg-muted/40 border-b border-border px-2 sm:px-4 py-2.5 text-[0.5625rem] sm:text-[0.625rem] uppercase tracking-widest text-muted-foreground font-semibold gap-1 sm:gap-2">
                      <span>Account</span>
                      <span className="text-right">Debit (₹)</span>
                      <span className="text-right">Credit (₹)</span>
                    </div>
                    {groups.map((group) => (
                      <div key={group.groupKey}>
                        {group.itemName ? (
                          <div className="px-2 sm:px-4 pt-3 pb-1.5 bg-muted/10 flex items-baseline justify-between gap-2 border-b border-border/30">
                            <span className="text-[0.6875rem] sm:text-xs font-semibold text-foreground truncate">
                              {group.itemName}
                              {group.costCentreName && <span className="ml-2 text-[0.625rem] font-normal text-muted-foreground">[{group.costCentreName}]</span>}
                              {group.docNo && <span className="ml-2 text-[0.625rem] font-heading tabular-nums font-normal text-primary">{group.docNo}</span>}
                            </span>
                            {(group.qty != null || group.rate != null) && (
                              <span className="text-[0.625rem] text-muted-foreground flex-shrink-0">
                                {group.qty != null ? `${group.qty}${group.uom ? ` ${group.uom}` : ""}` : ""}
                                {group.qty != null && group.rate != null ? " × " : ""}
                                {group.rate != null ? `₹${fmtAmt(group.rate)}` : ""}
                              </span>
                            )}
                          </div>
                        ) : isMultiGrn && group.docNo && (
                          <div className="flex items-center gap-2 px-2 sm:px-4 py-1.5 bg-muted/20 border-b border-border/50">
                            <span className="text-[0.625rem] font-heading tabular-nums font-semibold text-primary">{group.docNo}</span>
                            <span className="text-[0.625rem] text-muted-foreground">{fmtGrnDate(group.date)}</span>
                          </div>
                        )}
                        {group.rows.map((row) => (
                          <div key={row.key} className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-2 sm:px-4 py-3 border-b border-border/50 last:border-b-0 items-center gap-1 sm:gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className={`inline-block w-1.5 h-1.5 rounded-full flex-shrink-0 ${row.side === "debit" ? "bg-foreground" : "bg-destructive"}`} />
                              <span className="text-[0.6875rem] sm:text-xs text-foreground break-words sm:truncate min-w-0" title={row.code ? `${row.label} (${row.code})` : row.label}>
                                {row.label}{row.code ? ` (${row.code})` : ""}
                              </span>
                            </div>
                            <span className="text-xs text-right font-heading tabular-nums text-foreground">
                              {row.side === "debit" ? fmtAmt(row.amount) : ""}
                            </span>
                            <span className="text-xs text-right font-heading tabular-nums text-destructive">
                              {row.side === "credit" ? fmtAmt(row.amount) : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    ))}
                    <div className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-2 sm:px-4 py-3 bg-muted/30 border-t-2 border-border text-xs font-bold gap-1 sm:gap-2">
                      <span className="uppercase tracking-widest text-muted-foreground text-[0.625rem]">Total</span>
                      <span className="text-right text-foreground font-heading tabular-nums">{fmtAmt(totalAmount)}</span>
                      <span className="text-right text-destructive font-heading tabular-nums">{fmtAmt(totalAmount)}</span>
                    </div>
                  </div>

                  {invPostingData.isPosted ? (
                    <div className="flex items-center gap-2.5 rounded-xl border border-foreground/40 bg-primary/10 px-4 py-3">
                      <CheckCircle2 size={13} className="text-foreground flex-shrink-0" />
                      <p className="text-xs text-foreground">
                        Posted to General Ledger as <span className="font-semibold">{invPostingData.jvNo}</span>. Entries are visible in the Trial Balance.
                      </p>
                    </div>
                  ) : invPostingError ? (
                    <div className="flex items-center gap-2.5 rounded-xl border border-destructive/20 bg-destructive/5 px-4 py-3">
                      <AlertCircle size={13} className="text-destructive flex-shrink-0" />
                      <p className="text-xs text-destructive">
                        Auto-posting failed: {invPostingError}
                      </p>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2.5 rounded-xl border border-border bg-muted/20 px-4 py-3">
                      <span className="w-3 h-3 border-2 border-primary border-t-transparent rounded-full animate-spin flex-shrink-0" />
                      <p className="text-xs text-muted-foreground">
                        Posting to General Ledger…
                      </p>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        )}

        {previewTab === "adjustments" && (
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
                            onClick={() => handleReverseAdjustment(adj.oaId)}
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
        )}

        {previewTab === "details" && (
        <div className="px-4 sm:px-6 py-4 sm:py-5 space-y-5">
          {/* ── Section 1: Booking Info ── */}
          <div>
            <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
              <CalendarDays size={10} className="text-foreground" />
              Booking Information
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {([
                { label: "Booking Date", value: previewRecord.bookingDate },
                { label: "Created By", value: previewRecord.createdByName || "—" },
                { label: "Due Date", value: previewRecord.dueDate },
                { label: "Document Type", value: previewRecord.docTypeName || previewRecord.materialCategory },
                {
                  label: "Source Document",
                  // TOD (Other Expenses) is a direct/manual booking with no
                  // actual source document — its eSourceId is just the
                  // internal TypeOfDoc id used to build the doc-number
                  // prefix, not a real linked record, so showing it as
                  // "TOD-35" was a meaningless internal id, not a name.
                  value: previewRecord.eSourceType === "TOD"
                    ? "Direct Entry"
                    : previewRecord.sourceDocNo
                      || (previewRecord.purchaseOrderId ? `PO-${previewRecord.purchaseOrderId}` : null)
                      || (previewRecord.workOrderId ? `WO-${previewRecord.workOrderId}` : null)
                      || (previewRecord.eSourceType && previewRecord.eSourceId ? `${previewRecord.eSourceType}-${previewRecord.eSourceId}` : null),
                  mono: true,
                },
                { label: "Company", value: previewRecord.companyName || (previewRecord.companyId ? `Company #${previewRecord.companyId}` : null) },
                { label: "Project / Site", value: previewRecord.projectName || (previewRecord.projectId ? `Project #${previewRecord.projectId}` : null) },
              ] as { label: string; value: any; mono?: boolean }[]).map(({ label, value, mono }) => (
                <div key={label} className="px-3 py-2.5 rounded-xl bg-muted/30 border border-border/50">
                  <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground mb-0.5">{label}</p>
                  <p className={`text-xs font-semibold truncate ${mono ? "font-heading tabular-nums text-foreground" : "text-foreground"}`}>{value || "—"}</p>
                </div>
              ))}
            </div>
          </div>

          {/* ── Section 2: Vendor / Supplier ── */}
          <div className="border-t border-border/60 pt-4">
            <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
              <Truck
                size={10}
                className="text-foreground"
              />{" "}
              Vendor / Supplier
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="flex-1 flex items-center gap-3 bg-muted/30 border border-border rounded-xl px-4 py-3">
                <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                  <User
                    size={14}
                    className="text-foreground"
                  />
                </div>
                <div className="min-w-0">
                  <p className="text-[0.625rem] text-muted-foreground uppercase tracking-wider">
                    Supplier / Contractor
                  </p>
                  <p className="text-sm font-semibold truncate">
                    {previewRecord.supplier || "—"}
                  </p>
                </div>
              </div>
              {previewRecord.materialCategory && (
                <div className="flex-1 flex items-center gap-3 bg-muted/30 border border-border rounded-xl px-4 py-3">
                  <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                    <Package size={14} className="text-foreground" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[0.625rem] text-muted-foreground uppercase tracking-wider">
                      Material Category
                    </p>
                    <p className="text-sm font-semibold truncate">
                      {previewRecord.materialCategory}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* ── Section 3: Amount Breakdown ── */}
          <div className="border-t border-border/60 pt-4">
            <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
              <Banknote
                size={10}
                className="text-foreground"
              />{" "}
              Amount Breakdown
            </p>

            {/* ── GRN per-item breakdown (accurate) ── */}
            {grnBreakdown ? (
              <div className="space-y-3">
                <div className="rounded-xl border border-foreground/40 bg-primary/10 overflow-hidden">
                  <div className="flex items-center gap-2 px-3 py-2 border-b border-foreground/40 bg-primary/10">
                    <Truck size={11} className="text-foreground shrink-0" />
                    <span className="text-[0.625rem] font-heading font-semibold text-foreground">
                      GST Breakdown by Item
                    </span>
                  </div>
                  {grnBreakdown.items.length === 0 && null}
                  <div
                    className="overflow-x-auto"
                    style={{
                      display:
                        grnBreakdown.items.length === 0 ? "none" : undefined,
                    }}
                  >
                    <table className="w-full text-[0.6875rem]">
                      <thead>
                        <tr className="border-b border-foreground/40 bg-muted/10">
                          <th className="px-3 py-1.5 text-left text-muted-foreground font-heading uppercase tracking-wider text-[0.5625rem]">
                            Item
                          </th>
                          <th className="px-3 py-1.5 text-right text-muted-foreground font-heading uppercase tracking-wider text-[0.5625rem]">
                            Qty
                          </th>
                          <th className="px-3 py-1.5 text-right text-foreground font-heading uppercase tracking-wider text-[0.5625rem]">
                            Incl.
                          </th>
                          <th className="px-3 py-1.5 text-right text-foreground font-heading uppercase tracking-wider text-[0.5625rem]">
                            Base
                          </th>
                          <th className="px-3 py-1.5 text-right text-foreground font-heading uppercase tracking-wider text-[0.5625rem]">
                            Tax
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-emerald-500/[0.08]">
                        {grnBreakdown.items.map((item, idx) => (
                          <tr key={idx} className="hover:bg-primary/10">
                            <td className="px-3 py-1.5 font-medium text-foreground max-w-[120px] truncate">
                              {item.itemName || `Item ${idx + 1}`}
                            </td>
                            <td className="px-3 py-1.5 text-right font-heading tabular-nums text-foreground">
                              {fmtQty(item.receivedQty)}
                            </td>
                            <td className="px-3 py-1.5 text-right font-heading tabular-nums font-semibold text-foreground">
                              ₹{fmt(item.totalAmountInclGST)}
                            </td>
                            <td className="px-3 py-1.5 text-right font-heading tabular-nums font-semibold text-foreground">
                              ₹{fmt(item.baseAmount)}
                            </td>
                            <td className="px-3 py-1.5 text-right font-heading tabular-nums font-semibold text-foreground">
                              ₹{fmt(item.gstAmount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="border-t-2 border-foreground/40 bg-muted/10">
                        <tr>
                          <td
                            colSpan={2}
                            className="px-3 py-1.5 text-[0.5625rem] font-heading uppercase text-muted-foreground"
                          >
                            Totals
                          </td>
                          <td className="px-3 py-1.5 text-right font-heading tabular-nums text-xs font-bold text-foreground">
                            ₹{fmt(grnBreakdown.totals.totalInclGST)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-heading tabular-nums text-xs font-bold text-foreground">
                            ₹{fmt(grnBreakdown.totals.totalBase)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-heading tabular-nums text-xs font-bold text-foreground">
                            ₹{fmt(grnBreakdown.totals.totalGST)}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
                {/* Cumulative GST summary — recomputes GST when pre-GST terms adjust the base.
                Row order mirrors how the amount is actually derived: pre-GST terms
                adjust the base BEFORE tax, so they render before CGST/SGST/Gross;
                post-GST terms adjust the gross AFTER tax, so they render after it. */}
                {(() => {
                  const origBase = grnBreakdown.totals.totalBase;
                  const origCGST = grnBreakdown.totals.totalCGST;
                  const origSGST = grnBreakdown.totals.totalSGST;
                  const origGross = grnBreakdown.totals.totalInclGST;
                  const effectiveCGSTRate =
                    origBase > 0 ? (origCGST / origBase) * 100 : 0;
                  const effectiveSGSTRate =
                    origBase > 0 ? (origSGST / origBase) * 100 : 0;

                  const preTerms = billingTerms.filter(
                    (t: any) => t.appliedOn !== "post-gst",
                  );
                  const postTerms = billingTerms.filter(
                    (t: any) => t.appliedOn === "post-gst",
                  );

                  // Running base after pre-GST terms, captured per-term for display
                  const preTermRows: { term: any; base: number; amt: number }[] =
                    [];
                  let taxableBase = origBase;
                  for (const t of preTerms) {
                    const amt =
                      t.type === "percentage"
                        ? (taxableBase * (t.value ?? 0)) / 100
                        : (t.value ?? 0);
                    preTermRows.push({ term: t, base: taxableBase, amt });
                    if (t.deductionType === "Addition") taxableBase += amt;
                    else taxableBase = Math.max(0, taxableBase - amt);
                  }

                  const hasPreTerms = preTerms.length > 0;
                  const displayCGST = hasPreTerms
                    ? (taxableBase * effectiveCGSTRate) / 100
                    : origCGST;
                  const displaySGST = hasPreTerms
                    ? (taxableBase * effectiveSGSTRate) / 100
                    : origSGST;
                  const displayGross = hasPreTerms
                    ? taxableBase + displayCGST + displaySGST
                    : origGross;

                  // Running gross after post-GST terms, captured per-term for display
                  const postTermRows: { term: any; base: number; amt: number }[] =
                    [];
                  let runGross = displayGross;
                  for (const t of postTerms) {
                    const amt =
                      t.type === "percentage"
                        ? (runGross * (t.value ?? 0)) / 100
                        : (t.value ?? 0);
                    postTermRows.push({ term: t, base: runGross, amt });
                    if (t.deductionType === "Addition") runGross += amt;
                    else runGross = Math.max(0, runGross - amt);
                  }

                  const renderTermRow = (
                    row: { term: any; amt: number },
                    isPreGst: boolean,
                    i: number,
                  ) => {
                    const { term: t, amt } = row;
                    const isAdd = t.deductionType === "Addition";
                    return (
                      <div
                        key={t._key ?? t.masterTermId ?? `${isPreGst}-${i}`}
                        className={`flex items-center justify-between px-4 py-2.5 ${isAdd ? "bg-primary/10" : "bg-destructive/10"}`}
                      >
                        <p
                          className={`text-xs flex items-center gap-1.5 ${isAdd ? "text-foreground" : "text-destructive"}`}
                        >
                          <TrendingUp size={10} />
                          {t.masterTermName || `Term ${i + 1}`}
                          <span className="font-heading tabular-nums text-[0.625rem] opacity-70">
                            {t.type === "percentage"
                              ? `${t.value ?? 0}%`
                              : `₹${fmt(t.value ?? 0)}`}
                          </span>
                          <span className="text-[0.625rem] text-muted-foreground/60">
                            ({isPreGst ? "pre-GST" : "post-GST"})
                          </span>
                        </p>
                        <p
                          className={`font-heading tabular-nums text-sm font-semibold ${isAdd ? "text-foreground" : "text-destructive"}`}
                        >
                          {isAdd ? "+ " : "− "}₹{fmt(amt)}
                        </p>
                      </div>
                    );
                  };

                  return (
                    <div className="rounded-xl border border-border overflow-hidden divide-y divide-border/50 text-sm">
                      <div className="flex items-center justify-between px-4 py-2.5 bg-muted/10">
                        <div>
                          <p className="text-xs font-medium">Basic Amount</p>
                          <p className="text-[0.625rem] text-muted-foreground">
                            Pre-tax value (excl. GST)
                          </p>
                        </div>
                        <p className="font-heading tabular-nums text-sm font-semibold">
                          ₹{fmt(origBase)}
                        </p>
                      </div>
                      {preTermRows.map((row, i) => renderTermRow(row, true, i))}
                      {displayCGST > 0 && (
                        <div className="flex items-center justify-between px-4 py-2.5">
                          <div>
                            <p className="text-xs text-muted-foreground">
                              CGST
                            </p>
                            <p className="text-[0.625rem] text-muted-foreground">
                              Central GST
                            </p>
                          </div>
                          <p className="font-heading tabular-nums text-sm text-foreground/80">
                            + ₹{fmt(displayCGST)}
                          </p>
                        </div>
                      )}
                      {displaySGST > 0 && (
                        <div className="flex items-center justify-between px-4 py-2.5">
                          <div>
                            <p className="text-xs text-muted-foreground">
                              SGST
                            </p>
                            <p className="text-[0.625rem] text-muted-foreground">
                              State GST
                            </p>
                          </div>
                          <p className="font-heading tabular-nums text-sm text-foreground/80">
                            + ₹{fmt(displaySGST)}
                          </p>
                        </div>
                      )}
                      <div className="flex items-center justify-between px-4 py-2.5 bg-muted/20">
                        <div>
                          <p className="text-xs font-medium">Gross Amount</p>
                          <p className="text-[0.625rem] text-muted-foreground">
                            Basic + CGST + SGST
                          </p>
                        </div>
                        <p className="font-heading tabular-nums text-sm font-semibold">
                          ₹{fmt(displayGross)}
                        </p>
                      </div>
                      {postTermRows.map((row, i) => renderTermRow(row, false, i))}
                    </div>
                  );
                })()}
                <div className="flex items-center justify-between px-4 py-3 bg-primary/10 border border-foreground/40 rounded-xl">
                  <p className="text-xs font-heading font-bold text-foreground uppercase tracking-wider">
                    Net Payable
                  </p>
                  <p className="font-heading tabular-nums text-base font-bold text-foreground">
                    ₹{fmt(displayNetAmount)}
                  </p>
                </div>
                {displayTdsAmount > 0 && (
                  <>
                    <div className="flex items-center justify-between px-4 py-2.5 bg-amber-500/5 border border-amber-500/20 rounded-xl">
                      <p className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                        <TrendingUp size={10} />
                        TDS Deducted
                        {previewRecord.tdsPercentage != null && (
                          <span className="font-heading tabular-nums text-[0.625rem] bg-[#ffe2021a] px-1.5 py-0.5 rounded">
                            {previewRecord.tdsPercentage}%
                          </span>
                        )}
                      </p>
                      <p className="font-heading tabular-nums text-sm font-semibold text-amber-600 dark:text-amber-400">
                        − ₹{fmt(displayTdsAmount)}
                      </p>
                    </div>
                    <div className="flex items-center justify-between px-4 py-3 bg-primary/10 border border-primary/20 rounded-xl">
                      <p className="text-xs font-heading font-bold text-primary uppercase tracking-wider">
                        Amount Payable (After TDS)
                      </p>
                      <p className="font-heading tabular-nums text-base font-bold text-primary">
                        ₹{fmt(displayPayableAfterTds)}
                      </p>
                    </div>
                  </>
                )}
              </div>
            ) : (
              /* ── Standard breakdown (non-GRN) ── */
              <div className="rounded-xl border border-border overflow-hidden">
                <div className="divide-y divide-border/60">
                  <div className="flex items-center justify-between px-4 py-2.5 bg-muted/10">
                    <p className="text-xs text-muted-foreground">
                      Basic Amount
                    </p>
                    <p className="font-heading tabular-nums text-sm font-semibold">
                      ₹{fmt(previewRecord.basicAmount)}
                    </p>
                  </div>
                  {!hasIgst && (previewRecord.cgstRate || 0) > 0 && (
                    <div className="flex items-center justify-between px-4 py-2.5">
                      <p className="text-xs text-muted-foreground">CGST</p>
                      <p className="font-heading tabular-nums text-sm text-foreground/80">
                        + ₹{fmt(cgstAmt)}
                      </p>
                    </div>
                  )}
                  {!hasIgst && (previewRecord.sgstRate || 0) > 0 && (
                    <div className="flex items-center justify-between px-4 py-2.5">
                      <p className="text-xs text-muted-foreground">SGST</p>
                      <p className="font-heading tabular-nums text-sm text-foreground/80">
                        + ₹{fmt(sgstAmt)}
                      </p>
                    </div>
                  )}
                  {hasIgst && (
                    <div className="flex items-center justify-between px-4 py-2.5">
                      <p className="text-xs text-muted-foreground">IGST</p>
                      <p className="font-heading tabular-nums text-sm text-foreground/80">
                        + ₹{fmt(igstAmt)}
                      </p>
                    </div>
                  )}
                  {!hasIgst &&
                    (previewRecord.cgstRate || 0) === 0 &&
                    (previewRecord.sgstRate || 0) === 0 && (
                      <div className="flex items-center justify-between px-4 py-2.5">
                        <p className="text-xs text-muted-foreground">GST</p>
                        <p className="text-xs text-muted-foreground">
                          Not applicable
                        </p>
                      </div>
                    )}
                  {/* Billing Terms — rendered directly from billingTerms so they
                      always appear regardless of applicable flag. Pre-GST terms use
                      basicAmount as base; post-GST terms use gross (basic + GST). */}
                  {billingTerms.map((t: any, i: number) => {
                    const isPreGst = t.appliedOn !== "post-gst";
                    const gross =
                      rbd.taxableAmount +
                      rbd.cgstAmount +
                      rbd.sgstAmount +
                      (rbd.igstAmount ?? 0);
                    const base = isPreGst ? previewRecord.basicAmount : gross;
                    const amt =
                      t.type === "percentage"
                        ? (base * (t.value ?? 0)) / 100
                        : (t.value ?? 0);
                    const isAdd = t.deductionType === "Addition";
                    return (
                      <div
                        key={t._key ?? t.masterTermId ?? i}
                        className={`flex items-center justify-between px-4 py-2.5 ${isAdd ? "bg-primary/10" : "bg-destructive/10"}`}
                      >
                        <p
                          className={`text-xs flex items-center gap-1.5 ${isAdd ? "text-foreground" : "text-destructive"}`}
                        >
                          <TrendingUp size={10} />
                          {t.masterTermName || `Term ${i + 1}`}
                          <span className="font-heading tabular-nums text-[0.625rem] bg-current/10 px-1.5 py-0.5 rounded opacity-70">
                            {t.type === "percentage"
                              ? `${t.value ?? 0}%`
                              : `₹${fmt(t.value ?? 0)}`}
                          </span>
                          <span className="text-[0.625rem] text-muted-foreground/60">
                            ({isPreGst ? "pre-GST" : "post-GST"})
                          </span>
                        </p>
                        <p
                          className={`font-heading tabular-nums text-sm font-semibold ${isAdd ? "text-foreground" : "text-destructive"}`}
                        >
                          {isAdd ? "+ " : "− "}₹{fmt(amt)}
                        </p>
                      </div>
                    );
                  })}
                  {/* Legacy single-discount fallback (no billing terms array) */}
                  {billingTerms.length === 0 && hasDiscount && (
                    <div className="flex items-center justify-between px-4 py-2.5 bg-destructive/10">
                      <p className="text-xs text-destructive flex items-center gap-1.5">
                        <TrendingUp size={10} />
                        Discount
                        {previewRecord.discount?.type === "percentage" &&
                        previewRecord.discount?.value ? (
                          <span className="font-heading tabular-nums text-[0.625rem] bg-destructive/10 px-1.5 py-0.5 rounded">
                            {previewRecord.discount.value}%
                          </span>
                        ) : null}
                      </p>
                      <p className="font-heading tabular-nums text-sm text-destructive">
                        − ₹{fmt((rbd as any).discountAmount)}
                      </p>
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-between px-4 py-3 bg-primary/10 border-t border-foreground/40">
                  <p className="text-xs font-heading font-bold text-foreground uppercase tracking-wider">
                    Net Payable
                  </p>
                  <p className="font-heading tabular-nums text-base font-bold text-foreground">
                    ₹{fmt(displayNetAmount)}
                  </p>
                </div>
                {displayTdsAmount > 0 && (
                  <>
                    <div className="flex items-center justify-between px-4 py-2.5 bg-amber-500/5 border-t border-amber-500/20">
                      <p className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                        <TrendingUp size={10} />
                        TDS Deducted
                        {previewRecord.tdsPercentage != null && (
                          <span className="font-heading tabular-nums text-[0.625rem] bg-[#ffe2021a] px-1.5 py-0.5 rounded">
                            {previewRecord.tdsPercentage}%
                          </span>
                        )}
                      </p>
                      <p className="font-heading tabular-nums text-sm font-semibold text-amber-600 dark:text-amber-400">
                        − ₹{fmt(displayTdsAmount)}
                      </p>
                    </div>
                    <div className="flex items-center justify-between px-4 py-3 bg-primary/10 border-t border-primary/20">
                      <p className="text-xs font-heading font-bold text-primary uppercase tracking-wider">
                        Amount Payable (After TDS)
                      </p>
                      <p className="font-heading tabular-nums text-base font-bold text-primary">
                        ₹{fmt(displayPayableAfterTds)}
                      </p>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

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

          {/* ── Section 5: GRN Items ── */}
          {previewRecord.grnItems &&
            Array.isArray(previewRecord.grnItems) &&
            previewRecord.grnItems.length > 0 && (
              <div className="border-t border-border/60 pt-4">
                <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
                  <Truck
                    size={10}
                    className="text-foreground"
                  />{" "}
                  GRN Items Summary
                  <span className="ml-auto font-heading tabular-nums text-[0.625rem] bg-muted px-1.5 py-0.5 rounded-none border border-border">
                    {previewRecord.grnItems.length} items
                  </span>
                </p>
                <div className="rounded-xl border border-border overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="bg-muted/40 border-b border-border">
                          <th className="text-left px-3 py-2 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground">
                            Item
                          </th>
                          <th className="text-right px-3 py-2 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground">
                            Ordered
                          </th>
                          <th className="text-right px-3 py-2 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground">
                            Received
                          </th>
                          <th className="text-right px-3 py-2 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground hidden sm:table-cell">
                            Remaining
                          </th>
                          <th className="text-left px-3 py-2 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground hidden sm:table-cell">
                            UOM
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/50">
                        {(previewRecord.grnItems as GRNItemLine[]).map(
                          (item, idx) => (
                            <tr key={idx} className="hover:bg-muted/20">
                              <td className="px-3 py-2.5 font-medium max-w-[140px] truncate">
                                {item.itemName || `Item ${idx + 1}`}
                              </td>
                              <td className="px-3 py-2.5 text-right font-heading tabular-nums text-muted-foreground">
                                {item.orderedQty}
                              </td>
                              <td className="px-3 py-2.5 text-right font-heading tabular-nums text-foreground font-semibold">
                                {fmtQty(item.receivedQty)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-heading tabular-nums hidden sm:table-cell">
                                <span
                                  className={
                                    item.remainingQty > 0
                                      ? "text-amber-600 dark:text-amber-400"
                                      : "text-muted-foreground"
                                  }
                                >
                                  {fmtQty(item.remainingQty)}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-muted-foreground hidden sm:table-cell">
                                {item.uom || "—"}
                              </td>
                            </tr>
                          ),
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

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
        </div>
        )}

        <div className="border-t border-border px-5 sm:px-6 py-3 bg-muted/10 expense-preview-print-hide">
          <p className="text-[0.625rem] text-muted-foreground">
            ID: <span className="font-heading tabular-nums">{previewRecord.id || "—"}</span>
          </p>
        </div>

      </div>
    </div>,
    document.body,
  );
}
