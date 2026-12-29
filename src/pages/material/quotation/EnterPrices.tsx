// Enter a supplier's prices on their behalf, when they replied outside the Supplier Portal (WhatsApp, phone, mail).
// Saved into the same quotation prices a portal submission writes, so the L1 chart, the award and the PO read them alike.
// Each item can carry photos of the item as the supplier sent them; those upload as soon as they're picked.
import { useEffect, useState } from "react";
import { Camera, X } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import * as qtApi from "@/api/quotationApi";
import { HEAD, KEY_INK, KEY_LINE, LBL, RULE } from "./config";

type Row = { Rate: string; SupplyDate: string; Quality: string };
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

// One attached photo: a small thumbnail (loaded with the sign-in), opens full size in a new tab, can be removed.
function PhotoThumb({ quotationId, photo, onRemove }: { quotationId: number; photo: qtApi.QuotationPricePhoto; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    qtApi.getPricePhotoBlob(quotationId, photo.Id).then((b) => {
      made = URL.createObjectURL(b);
      if (live) setUrl(made);
      else URL.revokeObjectURL(made);
    }).catch(() => {});
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [quotationId, photo.Id]);
  return (
    <span className="relative inline-block w-9 h-9 border border-foreground/40 bg-muted/40 group" title={photo.FileName}>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" aria-label={`Open ${photo.FileName}`}>
          <img src={url} alt={photo.FileName} className="w-full h-full object-cover" />
        </a>
      ) : null}
      <button
        type="button"
        onClick={onRemove}
        className="absolute -top-1.5 -right-1.5 w-4 h-4 inline-flex items-center justify-center bg-card border border-foreground text-foreground hover:bg-destructive hover:text-destructive-foreground hover:border-destructive"
        aria-label={`Remove ${photo.FileName}`}
        title="Remove photo"
      >
        <X size={9} />
      </button>
    </span>
  );
}
const INP = "w-full h-9 border border-foreground/40 focus:border-foreground bg-card px-2.5 text-sm text-foreground outline-none rounded-none";
const fmtAmt = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function EnterPricesDialog({
  quotation,
  supplier,
  onClose,
  onSaved,
}: {
  quotation: qtApi.Quotation;
  supplier: qtApi.QuotationSupplier | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const items = quotation.items || [];
  const [rows, setRows] = useState<Record<number, Row>>({});
  // This supplier's item photos, kept here so uploads and removals show at once.
  const [photos, setPhotos] = useState<qtApi.QuotationPricePhoto[]>([]);
  const [uploading, setUploading] = useState<number | null>(null);
  useEffect(() => {
    if (supplier) setPhotos((quotation.photos || []).filter((p) => p.SupplierLHeadId === supplier.SupplierLHeadId));
  }, [supplier, quotation]);

  const addPhotos = async (itemId: number, files: FileList | null) => {
    if (!supplier || !files?.length) return;
    setUploading(itemId);
    try {
      for (const f of Array.from(files)) {
        if (!f.type.startsWith("image/")) {
          toast.error(`${f.name} isn't an image.`);
          continue;
        }
        if (f.size > MAX_PHOTO_BYTES) {
          toast.error(`${f.name} is over 10 MB.`);
          continue;
        }
        const saved = await qtApi.uploadPricePhoto(quotation.QuotationId, supplier.SupplierLHeadId, itemId, f);
        setPhotos((p) => [...p, saved]);
      }
      onSaved();
    } catch (err: any) {
      toast.error(err?.message || "Couldn't attach the photo.");
    } finally {
      setUploading(null);
    }
  };
  const removePhoto = async (photo: qtApi.QuotationPricePhoto) => {
    try {
      await qtApi.deletePricePhoto(quotation.QuotationId, photo.Id);
      setPhotos((p) => p.filter((x) => x.Id !== photo.Id));
      onSaved();
    } catch (err: any) {
      toast.error(err?.message || "Couldn't remove the photo.");
    }
  };

  // Start from what is saved for this supplier (by them on the portal, or entered earlier).
  useEffect(() => {
    if (!supplier) return;
    const next: Record<number, Row> = {};
    for (const it of items) {
      const p = (quotation.prices || []).find((x) => x.QuotationItemId === it.QuotationItemId && x.SupplierLHeadId === supplier.SupplierLHeadId);
      next[it.QuotationItemId!] = {
        Rate: p && Number(p.Rate) > 0 ? String(Number(p.Rate)) : "",
        SupplyDate: p?.SupplyDate ? String(p.SupplyDate).slice(0, 10) : "",
        Quality: p?.Quality || "",
      };
    }
    setRows(next);
  }, [supplier, quotation]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (id: number, k: keyof Row, v: string) => setRows((r) => ({ ...r, [id]: { ...r[id], [k]: v } }));
  const rateOf = (id: number) => {
    const n = Number(rows[id]?.Rate);
    return rows[id]?.Rate?.trim() && Number.isFinite(n) && n > 0 ? n : 0;
  };
  const priced = items.filter((it) => rateOf(it.QuotationItemId!) > 0).length;
  const total = items.reduce((t, it) => t + rateOf(it.QuotationItemId!) * (Number(it.Quantity) || 0), 0);
  const bad = items.some((it) => {
    const v = rows[it.QuotationItemId!]?.Rate?.trim();
    return !!v && (!Number.isFinite(Number(v)) || Number(v) < 0);
  });

  const save = useMutation({
    mutationFn: () =>
      qtApi.saveSupplierPrices(
        quotation.QuotationId,
        supplier!.SupplierLHeadId,
        items.map((it) => {
          const r = rows[it.QuotationItemId!] || { Rate: "", SupplyDate: "", Quality: "" };
          return { QuotationItemId: it.QuotationItemId!, Rate: r.Rate.trim(), SupplyDate: r.SupplyDate || null, Quality: r.Quality.trim() || null };
        }),
      ),
    onSuccess: () => {
      toast.success(`Prices saved for ${supplier?.SupplierName}`);
      onSaved();
      onClose();
    },
    onError: (err: Error) => toast.error(err.message || "Couldn't save the prices."),
  });

  return (
    <Dialog open={!!supplier} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sheet-frame max-w-4xl p-0 gap-0 rounded-none" style={{ margin: 0 }}>
        <DialogHeader className="px-5 pt-5 pb-4" style={{ borderBottom: RULE }}>
          <p className={LBL}>Quotation {quotation.DocNo}</p>
          <DialogTitle className="font-heading text-lg font-bold tracking-tight mt-1">Enter prices · {supplier?.SupplierName}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground mt-1">
            For a supplier who quoted outside the portal (WhatsApp, phone). The prices go into the L1 chart like a portal quote; leave an
            item's rate blank if they didn't quote it. Attach the photos they sent of an item beside it.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] overflow-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className={`${LBL} text-left`} style={{ boxShadow: "inset 0 -1px 0 hsl(var(--foreground) / 0.3)" }}>
                <th className="px-4 py-2.5 font-semibold">Item</th>
                <th className="px-2 py-2.5 font-semibold text-right">Qty</th>
                <th className="px-2 py-2.5 font-semibold w-32">Rate (₹)</th>
                <th className="px-2 py-2.5 font-semibold w-40">Supply by</th>
                <th className="px-2 py-2.5 font-semibold w-40">Quality / brand</th>
                <th className="px-2 py-2.5 pr-4 font-semibold">Photos</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/10">
              {items.map((it) => {
                const id = it.QuotationItemId!;
                const r = rows[id] || { Rate: "", SupplyDate: "", Quality: "" };
                const amount = rateOf(id) * (Number(it.Quantity) || 0);
                return (
                  <tr key={id} className="align-top">
                    <td className="px-4 py-2.5">
                      <div className="font-medium">{it.ItemName || it.ItemId}</div>
                      <div className="text-[0.625rem] text-muted-foreground">{it.UOMName || it.UOMCode}{amount > 0 ? ` · ${fmtAmt(amount)}` : ""}</div>
                    </td>
                    <td className="px-2 py-2.5 text-right font-heading font-semibold tabular-nums">{it.Quantity}</td>
                    <td className="px-2 py-1.5">
                      <input
                        className={`${INP} text-right tabular-nums`}
                        inputMode="decimal"
                        value={r.Rate}
                        onChange={(e) => set(id, "Rate", e.target.value.replace(/[^\d.]/g, ""))}
                        placeholder="—"
                        aria-label={`Rate for ${it.ItemName}`}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <DateInput value={r.SupplyDate} clearable onChange={(e) => set(id, "SupplyDate", e.target.value)} className={INP} />
                    </td>
                    <td className="px-2 py-1.5">
                      <input className={INP} value={r.Quality} maxLength={200} onChange={(e) => set(id, "Quality", e.target.value)} aria-label={`Quality for ${it.ItemName}`} />
                    </td>
                    <td className="px-2 py-1.5 pr-4">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-[96px]">
                        {photos.filter((p) => p.QuotationItemId === id).map((p) => (
                          <PhotoThumb key={p.Id} quotationId={quotation.QuotationId} photo={p} onRemove={() => removePhoto(p)} />
                        ))}
                        <label
                          className={`${KEY_LINE} h-9 px-2.5 cursor-pointer ${uploading != null ? "opacity-50 pointer-events-none" : ""}`}
                          title={`Attach the photo the supplier sent of ${it.ItemName || "this item"}`}
                        >
                          <input
                            type="file"
                            accept="image/*"
                            multiple
                            className="sr-only"
                            disabled={uploading != null}
                            aria-label={`Attach photo for ${it.ItemName}`}
                            onChange={(e) => {
                              const files = e.target.files;
                              void addPhotos(id, files).finally(() => {
                                e.target.value = "";
                              });
                            }}
                          />
                          <Camera size={13} />
                          {uploading === id ? "…" : photos.some((p) => p.QuotationItemId === id) ? "" : "Add"}
                        </label>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4" style={{ borderTop: RULE }}>
          <p className="text-xs text-muted-foreground">
            <span className={HEAD}>{fmtAmt(total)}</span>
            <span className="ml-2 tabular-nums">{priced} of {items.length} items priced</span>
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className={`${KEY_LINE} h-9 px-4`}>Cancel</button>
            <button type="button" onClick={() => save.mutate()} disabled={!priced || bad || save.isPending} className={`${KEY_INK} h-9 px-4`}>
              {save.isPending ? "Saving…" : "Save prices"}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
