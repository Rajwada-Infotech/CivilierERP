// Material used on one unit — a reference only (stock moves through Material Issue). The item is one the BOQ plans for
// the activity; the stock reference is an approved issue line of the project for that item.
import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { KEY_INK } from "@/components/sheet/sheetParts";
import { fmtDate } from "@/lib/format";
import { addUnitMaterial, deleteUnitMaterial, getUnitMaterials, type CheckUnit, type LineDetail } from "@/api/engChecksApi";
import { INPUT, LBL, RULE } from "./CheckDialog";

const qtyText = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 3 });

export const MaterialsDialog: React.FC<{ detail: LineDetail; unit: CheckUnit; rights: { canCreate: boolean; canDelete: boolean }; onClose: () => void }> = ({ detail, unit, rights, onClose }) => {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["eng-check-materials", unit.id], queryFn: () => getUnitMaterials(unit.id) });
  const [itemId, setItemId] = useState("");
  const [qty, setQty] = useState("");
  const [issueItemId, setIssueItemId] = useState("");
  const [remarks, setRemarks] = useState("");
  const [busy, setBusy] = useState(false);

  const planned = data?.planned ?? [];
  const item = planned.find((p) => p.itemId === itemId);
  const issues = useMemo(() => (data?.issues ?? []).filter((i) => i.itemId === itemId.toLowerCase()), [data, itemId]);

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["eng-check-materials", unit.id] });
    await qc.invalidateQueries({ queryKey: ["eng-check-line", detail.boq.boqId, detail.line.activityId] });
  };
  const add = async () => {
    setBusy(true);
    try {
      await addUnitMaterial(unit.id, { itemId, quantity: Number(qty), issueItemId: issueItemId ? Number(issueItemId) : null, remarks: remarks.trim() || null });
      toast.success("Material recorded");
      setQty("");
      setIssueItemId("");
      setRemarks("");
      await refresh();
    } catch (e: any) {
      toast.error(e?.message || "Couldn't record the material.");
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: number) => {
    try {
      await deleteUnitMaterial(id);
      await refresh();
    } catch (e: any) {
      toast.error(e?.message || "Couldn't remove it.");
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sheet-frame max-w-2xl max-h-[90vh] overflow-y-auto" style={{ margin: 0 }}>
        <DialogHeader>
          <div className="pb-3" style={{ borderBottom: RULE }}>
            <p className={LBL}>{detail.boq.boqNo} · {detail.line.activityName}</p>
            <DialogTitle className="font-heading text-lg font-bold tracking-tight mt-1">Material used · {unit.label}</DialogTitle>
            <p className="text-xs text-muted-foreground mt-1">A record against the BOQ only — stock is taken out through Material Issue.</p>
          </div>
        </DialogHeader>

        {isLoading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>
        ) : (
          <div className="space-y-5">
            <div>
              <p className={`${LBL} mb-2`}>Planned in the BOQ for this activity</p>
              {planned.length === 0 ? (
                <p className="text-sm text-muted-foreground">The BOQ lists no material for this activity, so nothing can be recorded here.</p>
              ) : (
                <table className="w-full text-sm" style={{ border: "1px solid hsl(var(--foreground) / 0.25)" }}>
                  <thead>
                    <tr className="text-left">
                      {["Item", "Planned", "Recorded · all units"].map((h, i) => (
                        <th key={h} className={`${LBL} px-3 py-2 ${i ? "text-right" : ""}`} style={{ borderBottom: "1px solid hsl(var(--foreground) / 0.25)" }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {planned.map((p) => (
                      <tr key={p.itemId} className="border-b border-foreground/10 last:border-0">
                        <td className="px-3 py-2 text-foreground">{p.itemName}</td>
                        <td className="px-3 py-2 text-right font-heading tabular-nums">{qtyText(p.planned)} <span className="text-muted-foreground text-xs">{p.uom}</span></td>
                        <td className={`px-3 py-2 text-right font-heading tabular-nums ${p.recorded > p.planned ? "text-destructive" : ""}`}>{qtyText(p.recorded)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div>
              <p className={`${LBL} mb-2`}>Used on {unit.label} · {data?.materials.length ?? 0}</p>
              {(data?.materials.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>
              ) : (
                <div style={{ border: "1px solid hsl(var(--foreground) / 0.25)" }}>
                  {data!.materials.map((m) => (
                    <div key={m.id} className="flex items-center gap-3 px-3 py-2 border-b border-foreground/10 last:border-0">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-foreground truncate">{m.itemName}</p>
                        <p className="text-xs text-muted-foreground">
                          {m.issueNo ? <>Issue <span className="font-heading tabular-nums">{m.issueNo}</span> · {fmtDate(m.issueDate)}</> : "No issue referenced"}
                          {m.remarks ? ` · ${m.remarks}` : ""}
                        </p>
                      </div>
                      <span className="font-heading tabular-nums text-sm">{qtyText(m.quantity)} <span className="text-muted-foreground text-xs">{m.uom}</span></span>
                      {rights.canDelete && (
                        <button type="button" onClick={() => remove(m.id)} className="w-7 h-7 inline-flex items-center justify-center text-muted-foreground hover:text-destructive hover:border hover:border-destructive" title="Remove">
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {rights.canCreate && planned.length > 0 && (
              <div className="pt-4 space-y-3" style={{ borderTop: RULE }}>
                <p className={LBL}>Record material</p>
                <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
                  <select value={itemId} onChange={(e) => { setItemId(e.target.value); setIssueItemId(""); }} className={INPUT} aria-label="Item">
                    <option value="">Choose the item…</option>
                    {planned.map((p) => <option key={p.itemId} value={p.itemId}>{p.itemName}</option>)}
                  </select>
                  <div className="relative">
                    <input type="number" min="0" step="any" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="Quantity" className={`${INPUT} font-heading tabular-nums ${item?.uom ? "pr-14" : ""}`} aria-label="Quantity" />
                    {item?.uom && <span className="absolute right-2.5 top-1/2 -translate-y-1/2 font-heading text-[0.625rem] text-muted-foreground">{item.uom}</span>}
                  </div>
                </div>
                <select value={issueItemId} onChange={(e) => setIssueItemId(e.target.value)} disabled={!itemId} className={INPUT} aria-label="Stock reference">
                  <option value="">{!itemId ? "Stock reference — choose the item first" : issues.length ? "Stock reference (optional) — an approved issue" : "No approved issue of this item for the project yet"}</option>
                  {issues.map((i) => (
                    <option key={i.issueItemId} value={i.issueItemId}>
                      {i.issueNo} · {fmtDate(i.issueDate)} · {qtyText(i.quantity)} {i.uom || ""}
                    </option>
                  ))}
                </select>
                <input value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={500} placeholder="Remarks (optional)" className={INPUT} />
                <div className="flex justify-end">
                  <button type="button" onClick={add} disabled={busy || !itemId || !(Number(qty) > 0)} className={`${KEY_INK} h-9 px-5`}>
                    <Plus size={13} /> {busy ? "Recording…" : "Record"}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
