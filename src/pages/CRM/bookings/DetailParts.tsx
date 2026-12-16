// Standalone parts of the booking card: the extra-work GST preview, the PDF preview dialog, and the parking
// verification checklist (Parking & Extra Charges tab).
import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { translateError } from "@/lib/translateError";
import { GRID_KEY_BRAND as KEY_INK } from "@/components/crm/CrmDataTable";
import { fetchWithAuth} from "@/lib/fetchWithAuth";
import { FileText, Download, Check, ClipboardCheck, ShieldCheck, AlertTriangle, RefreshCw, X } from "lucide-react";
import { useExtraWorkRate, computeExtraWorkGst, fmtInr } from "@/lib/crmGst";

// "What will this cost" preview for the Extra Charge add form, at the rate the
// server says this booking's extra charges take (none on a completed
// building, a plot sale's own rule on land).
export function ExtraWorkGstPreview({ amount, bookingId }: { amount: number; bookingId: number }) {
  const { data: rate } = useExtraWorkRate(bookingId);
  if (rate == null) return null;
  const gst = computeExtraWorkGst(amount, rate);
  return (
    <div className="flex items-center justify-between border border-border bg-card px-3 py-2 text-xs text-foreground rounded-md">
      <span>GST ({gst.rate}%)</span>
      <span className="font-semibold">{fmtInr(gst.gstAmount)} → Total {fmtInr(gst.total)}</span>
    </div>
  );
}

// Auth here is a bearer token via fetchWithAuth, same reason the Customer
// Portal's own invoice/document previews (PortalAgreement.tsx) fetch as a
// blob rather than using a plain <a href> — a raw link can't carry the
// Authorization header, so the PDF has to come through fetchWithAuth first.
export function PdfPreviewDialog({ pdfUrl, title, subtitle, filename, onClose }: {
  pdfUrl: string; title: string; subtitle?: string; filename: string; onClose: () => void;
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    setLoadError(null);
    setBlobUrl(null);
    fetchWithAuth(pdfUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`Failed to load PDF (${r.status})`);
        return r.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch((e) => {
        if (!cancelled) setLoadError(e?.message || "Couldn't load PDF");
      });
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [pdfUrl]);
  // Escape closes this preview only: caught on the window before the dialog under it hears it (it listens on the document).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [onClose]);

  return createPortal(
    <div data-overlay-portal className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-4"
      style={{ pointerEvents: "auto" }}
      onClick={onClose} onPointerDown={(e) => e.stopPropagation()}>
      <div className="bg-background border border-border shadow-2xl w-full max-w-3xl flex flex-col overflow-hidden max-h-[90vh] rounded-md"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FileText size={16} className="text-foreground shrink-0" />
              <span className="font-medium text-sm truncate">{title}</span>
            </div>
            {subtitle && <p className="text-xs text-muted-foreground mt-0.5 ml-6">{subtitle}</p>}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {blobUrl && (
              <a href={blobUrl} download={filename}
                className="px-3 py-1.5 text-sm border border-border font-medium hover:bg-muted flex items-center gap-1.5 rounded-md">
                <Download size={14} /> Download PDF
              </a>
            )}
            <button onClick={onClose} className="p-1 hover:bg-muted text-muted-foreground"><X size={16} /></button>
          </div>
        </div>
        <div className="flex-1 flex items-center justify-center min-h-[300px] bg-muted/20 overflow-hidden">
          {loadError
            ? <span className="text-sm text-destructive flex items-center gap-2"><AlertTriangle size={14} /> {loadError}</span>
            : !blobUrl
              ? <span className="text-sm text-muted-foreground flex items-center gap-2"><RefreshCw size={14} className="animate-spin" /> Loading preview…</span>
              : <iframe src={blobUrl} title={title} className="w-full h-[65vh] border-0" />}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ─── Verification checklist helpers for Parking & Extra Charges tab ─────────
// Lightweight inline version of the welcome-call ChecklistItemRow / Section
// block, scoped to just the Parking and ExtraCharges sections. The full
// checklist with Submit/Reopen controls remains on the Welcome Call page;
// here staff can tick/untick those two items without navigating away.

export const VC_API = "/api/crm/welcome-checklist";

export function ParkingVcItem({
  item, bookingId, locked, canEdit = true, onChanged,
}: { item: any; bookingId: number; locked: boolean; canEdit?: boolean; onChanged: () => void }) {
  const [saving, setSaving] = useState(false);
  const [showRemarks, setShowRemarks] = useState(false);
  const [remarks, setRemarks] = useState(item.Remarks || "");
  useEffect(() => { setRemarks(item.Remarks || ""); }, [item.Remarks]);
  const isOpenRecheck = item.RecheckStatus === "Open";
  const readOnly = locked || !canEdit;

  const toggle = async () => {
    if (readOnly || isOpenRecheck || saving) return;
    setSaving(true);
    try {
      const r = await fetchWithAuth(`${VC_API}/${bookingId}/items/${item.ItemKey}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ IsChecked: !item.IsChecked, Remarks: remarks }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Save failed");
      onChanged();
    } catch (e: any) { toast.error(translateError(e.message)); } finally { setSaving(false); }
  };

  const saveRemarks = async () => {
    if (!canEdit) return;
    setSaving(true);
    try {
      const r = await fetchWithAuth(`${VC_API}/${bookingId}/items/${item.ItemKey}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ IsChecked: item.IsChecked, Remarks: remarks }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Save failed");
      toast.success("Remarks saved");
      setShowRemarks(false);
      onChanged();
    } catch (e: any) { toast.error(translateError(e.message)); } finally { setSaving(false); }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-start gap-2">
        {readOnly ? (
          item.IsChecked
            ? <span className="shrink-0 mt-0.5 w-4 h-4 rounded bg-primary text-primary-foreground flex items-center justify-center"><Check size={10} strokeWidth={3} /></span>
            : <span className="shrink-0 mt-0.5 w-4 h-4 border-2 border-dashed border-border" title={!canEdit ? "Requires Welcome Calls edit permission" : "Checklist locked"} />
        ) : (
          <input type="checkbox" checked={!!item.IsChecked} disabled={saving || isOpenRecheck}
            onChange={toggle}
            className="shrink-0 mt-0.5 w-4 h-4 accent-primary cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed" />
        )}
        <div className="flex-1 min-w-0">
          <span className={`text-xs leading-snug ${item.IsChecked ? "text-foreground" : "text-muted-foreground"}`}>{item.Label}</span>
          {isOpenRecheck && (
            <span className="ml-1.5 text-[0.625rem] px-1.5 py-0.5 bg-card text-foreground border border-border rounded-md">Recheck pending</span>
          )}
          {item.Remarks && !showRemarks && (
            <p className="text-[0.625rem] text-muted-foreground mt-0.5 italic truncate">"{item.Remarks}"</p>
          )}
        </div>
        {!readOnly && (
          <button onClick={() => setShowRemarks((v) => !v)}
            className="shrink-0 text-[0.625rem] text-muted-foreground hover:text-foreground transition-colors mt-0.5">
            {showRemarks ? "✕" : "note"}
          </button>
        )}
      </div>
      {showRemarks && !readOnly && (
        <div className="flex gap-1.5 ml-6">
          <input value={remarks} onChange={(e) => setRemarks(e.target.value)}
            placeholder="Add a remark…"
            className="flex-1 text-xs border border-border px-2 py-1 bg-background focus:outline-none focus:ring-1 focus:ring-primary rounded-md" />
          <button onClick={saveRemarks} disabled={saving}
            className={`${KEY_INK} h-8 px-3`}>Save</button>
        </div>
      )}
    </div>
  );
}

export function ParkingVcSection({
  vc, sectionKey, bookingId, canEdit = true, onChanged,
}: { vc: any; sectionKey: string; bookingId: number; canEdit?: boolean; onChanged: () => void }) {
  if (!vc) return null;
  const sec = (vc.sections as any[])?.find((s: any) => s.section === sectionKey);
  if (!sec) return null;
  const locked = !!vc.submission?.IsLocked;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-foreground flex items-center gap-1.5">
          <ClipboardCheck size={12} className="text-foreground" /> Welcome Call · {sec.label}
        </h4>
        {sec.complete ? (
          <span className="flex items-center gap-1 text-[0.625rem] font-medium text-emerald-700 dark:text-emerald-400">
            <ShieldCheck size={11} /> Confirmed
          </span>
        ) : !canEdit ? (
          <span className="text-[0.625rem] text-muted-foreground">View only</span>
        ) : null}
      </div>
      <div className="space-y-2">
        {(sec.items as any[]).map((item: any) => (
          <ParkingVcItem key={item.ItemKey} item={item} bookingId={bookingId} locked={locked} canEdit={canEdit} onChanged={onChanged} />
        ))}
      </div>
    </div>
  );
}
