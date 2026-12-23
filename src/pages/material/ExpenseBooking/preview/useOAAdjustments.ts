import { useState, useEffect } from "react";
import { getOAAdjustmentsForInvoice, reverseOAAdjustment, type OAInvoiceAdjustment } from "@/api/onAccountApi";
import { toast } from "sonner";
import type { ExpenseRecord } from "@/pages/material/ExpenseBooking/types";
import type { PreviewTab } from "./types";

/** On-Account adjustments applied to this invoice, loaded when the Adjustments tab opens. */
export function useOAAdjustments(previewRecord: ExpenseRecord | null, previewTab: PreviewTab) {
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

  return { oaAdjustments, oaAdjustmentsLoading, reversingOAId, handleReverseAdjustment };
}
