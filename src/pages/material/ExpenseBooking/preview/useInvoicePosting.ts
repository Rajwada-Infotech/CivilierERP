import { useState, useEffect } from "react";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import type { ExpenseRecord } from "@/pages/material/ExpenseBooking/types";
import type { PreviewTab } from "./types";

/** The invoice's journal entry: loaded when the Posting tab opens, and posted automatically if it isn't yet. */
export function useInvoicePosting(previewRecord: ExpenseRecord | null, previewTab: PreviewTab) {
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

  return { invPostingData, invPostingLoading, invPostingError };
}
