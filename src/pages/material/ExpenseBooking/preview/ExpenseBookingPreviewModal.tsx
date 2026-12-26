import { useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { SHEET_FRAME_CSS, SheetMark, statusTone } from "@/components/sheet/Sheet";
import { Edit, FileText, Wallet, Printer, FileDown, X, ArrowDownCircle } from "lucide-react";
import type { ExpenseRecord } from "@/pages/material/ExpenseBooking/types";
import { printInvoice, downloadInvoicePdf } from "@/utils/invoiceDocument";
import type { PreviewTab } from "./types";
import { usePreviewData } from "./usePreviewData";
import { useOAAdjustments } from "./useOAAdjustments";
import { useInvoicePosting } from "./useInvoicePosting";
import { derivePreviewFigures, buildInvoiceFigures } from "./figures";
import { PostingTab } from "./components/PostingTab";
import { AdjustmentsTab } from "./components/AdjustmentsTab";
import { BookingInfo } from "./components/BookingInfo";
import { AmountBreakdown } from "./components/AmountBreakdown";
import { EmiDetails } from "./components/EmiDetails";
import { GrnItems } from "./components/GrnItems";
import { InvoiceAllocation } from "./components/InvoiceAllocation";
import { BillStatus } from "./components/BillStatus";
import { TermsAndApproval } from "./components/TermsAndApproval";

// The invoice preview: Details, Posting and Adjustments tabs, with Print / Generate PDF / Edit in the header.
// Data loading lives in the use* hooks beside this file; the figures every tab shows come from figures.ts.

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
  const [previewTab, setPreviewTab] = useState<PreviewTab>("details");
  const data = usePreviewData(previewRecord);
  const { oaAdjustments, oaAdjustmentsLoading, reversingOAId, handleReverseAdjustment } = useOAAdjustments(previewRecord, previewTab);
  const { invPostingData, invPostingLoading, invPostingError } = useInvoicePosting(previewRecord, previewTab);

  // ── Guard: nothing to render (all hooks above) ─────────────────────────────
  if (!previewRecord) return null;

  const fig = derivePreviewFigures(previewRecord, data);

const handlePrintInvoice = () => {
  void printInvoice(previewRecord, buildInvoiceFigures(previewRecord, fig));
};

const handleGenerateInvoicePdf = async () => {
  const toastId = toast.loading("Generating PDF...");
  try {
    await downloadInvoicePdf(previewRecord, buildInvoiceFigures(previewRecord, fig));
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
          <PostingTab
            previewRecord={previewRecord}
            invPostingData={invPostingData}
            invPostingLoading={invPostingLoading}
            invPostingError={invPostingError}
          />
        )}

        {previewTab === "adjustments" && (
          <AdjustmentsTab
            oaAdjustments={oaAdjustments}
            oaAdjustmentsLoading={oaAdjustmentsLoading}
            reversingOAId={reversingOAId}
            onReverse={handleReverseAdjustment}
            displayNetAmount={fig.displayNetAmount}
          />
        )}

        {previewTab === "details" && (
          <div className="px-4 sm:px-6 py-4 sm:py-5 space-y-5">
            <BookingInfo previewRecord={previewRecord} />
            <AmountBreakdown previewRecord={previewRecord} fig={fig} />
            <EmiDetails previewRecord={previewRecord} fig={fig} />
            <GrnItems previewRecord={previewRecord} />
            <InvoiceAllocation previewRecord={previewRecord} />
            <BillStatus previewRecord={previewRecord} fig={fig} />
            <TermsAndApproval previewRecord={previewRecord} fig={fig} />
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
