import type { ExpenseRecord } from "@/pages/material/ExpenseBooking/types";
import type { OAInvoiceAdjustment } from "@/api/onAccountApi";
import type { computeBreakdown } from "@/pages/material/ExpenseBooking/helpers";

export type PreviewTab = "details" | "posting" | "adjustments";

export interface GRNItemLine {
  itemName?: string;
  orderedQty: number;
  receivedQty: number;
  remainingQty: number;
  uom?: string;
  rate?: number;
  quantity?: number;
  totalAmount?: number;
}

/** GRN item-level GST breakdown (fetched when the invoice is GRN- or PO-linked). */
export type GrnBreakdown = {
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
  };

/** What every tab of the invoice preview shows: the record and the figures worked out from it. */
export interface PreviewFigures {
  grnBreakdown: GrnBreakdown | null;
  billingTerms: any[];
  grnNetPayable: number | null;
  hasEmi: boolean;
  effectiveTerms: any;
  rbd: ReturnType<typeof computeBreakdown>;
  hasIgst: boolean;
  hasDiscount: boolean;
  cgstAmt: number;
  sgstAmt: number;
  igstAmt: number;
  displayNetAmount: number;
  displayTdsAmount: number;
  displayPayableAfterTds: number;
  displayRemainingAmount: number;
}

export interface SectionProps {
  previewRecord: ExpenseRecord;
  fig: PreviewFigures;
}

export interface PostingTabProps {
  previewRecord: ExpenseRecord;
  invPostingData: any | null;
  invPostingLoading: boolean;
  invPostingError: string | null;
}

export interface AdjustmentsTabProps {
  oaAdjustments: OAInvoiceAdjustment[];
  oaAdjustmentsLoading: boolean;
  reversingOAId: number | null;
  onReverse: (oaId: number) => void;
  /** The invoice's Net Payable, shown beside the total adjusted. */
  displayNetAmount: number;
}
