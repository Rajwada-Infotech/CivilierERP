// Purchase Order form: add more approved Material Requests (same company and project) to a PO raised from one, and
// take one off again. Moved out of usePurchaseOrder as it was.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { getMRPOPrefill, getApprovedMRList } from "@/api/materialRequestApi";
import { uid, resolveLineGstSplit } from "./config";
import type React from "react";
import type { POMasters } from "./usePOMasters";
import type { POForm, POLineItem, ViewMode } from "./config";

export interface MoreMaterialRequestsInput {
  form: POForm;
  viewMode: ViewMode;
  sourceMR: { id: number; docNo: string } | null;
  sourceMRs: { id: number; docNo: string }[];
  setSourceMRs: React.Dispatch<React.SetStateAction<{ id: number; docNo: string }[]>>;
  lineItems: POLineItem[];
  setLineItems: React.Dispatch<React.SetStateAction<POLineItem[]>>;
  items: POMasters["items"];
  uoms: POMasters["uoms"];
  isIntraState: boolean;
  setAddMrLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setAddMrValue: React.Dispatch<React.SetStateAction<string>>;
}

export function useMoreMaterialRequests({ form, viewMode, sourceMR, sourceMRs, setSourceMRs, lineItems, setLineItems, items, uoms, isIntraState, setAddMrLoading, setAddMrValue }: MoreMaterialRequestsInput) {
  // ── More Material Requests on the same PO ────────────────────────────────
  // Only MRs of the PO's own company and project are offered. An item already on the PO (same item, same unit)
  // has the new MR's pending quantity added to its line; anything else becomes a new line.
  const { data: moreMRs = [], isLoading: moreMRsLoading } = useQuery({
    queryKey: ["approvedMRList", form.companyId, form.projectId],
    queryFn: () => getApprovedMRList({ companyId: String(form.companyId), projectId: String(form.projectId) }),
    enabled: viewMode === "create" && !!sourceMR && !!form.companyId && !!form.projectId,
    staleTime: 30_000,
  });
  const addableMRs = useMemo(
    () => moreMRs.filter((m) => !sourceMRs.some((s) => s.id === m.MRId)),
    [moreMRs, sourceMRs],
  );

  const lineSources = (li: POLineItem) =>
    li.mrSources?.length
      ? li.mrSources
      : li.mrItemId && sourceMR
        ? [{ mrItemId: li.mrItemId, mrId: sourceMR.id, qty: li.mrPendingQty ?? li.quantity }]
        : [];
  const reprice = (li: POLineItem): POLineItem => {
    const taxAmount = (li.quantity * li.rate * li.gstRate) / 100;
    return { ...li, taxAmount, amount: li.quantity * li.rate + taxAmount };
  };

  const addMR = async (mrId: string) => {
    setAddMrValue(mrId);
    if (!mrId) return;
    setAddMrLoading(true);
    try {
      const prefill = await getMRPOPrefill(Number(mrId));
      if (String(prefill.CompanyId) !== String(form.companyId) || String(prefill.ProjectId) !== String(form.projectId)) {
        toast.error(`${prefill.DocNo} is for a different company or project — only MRs of this PO's company and project can be combined.`);
        return;
      }
      const next = [...lineItems];
      let added = 0;
      for (const it of prefill.items) {
        const pending = Number(it.PendingQty ?? it.Quantity ?? 0);
        if (!it.MRItemId || pending <= 0) continue;
        const uom = uoms.find(
          (u) =>
            (it.UOMCode && u.code.toLowerCase() === String(it.UOMCode).trim().toLowerCase()) ||
            (it.UOMName && u.name.toLowerCase() === String(it.UOMName).trim().toLowerCase()),
        );
        const unit = uom?.name ?? it.UOMName ?? it.UOMCode ?? "";
        const src = { mrItemId: it.MRItemId, mrId: prefill.MRId, qty: pending };
        const at = next.findIndex(
          (l) => l.itemId && String(l.itemId) === String(it.ItemId) && l.unit.toLowerCase() === String(unit).toLowerCase() && lineSources(l).length > 0,
        );
        if (at >= 0) {
          const l = next[at];
          next[at] = reprice({
            ...l,
            quantity: l.quantity + pending,
            mrPendingQty: (l.mrPendingQty ?? l.quantity) + pending,
            mrSources: [...lineSources(l), src],
            mrItemId: null,
          });
        } else {
          const cgst = Number(it.M_CGST ?? 0);
          const sgst = Number(it.M_SGST ?? 0);
          const igst = Number(it.M_IGST ?? 0);
          const { cgstRate, sgstRate, igstRate, gstRate } = resolveLineGstSplit(cgst, sgst, igst, 0, isIntraState);
          next.push({
            id: uid(),
            itemId: it.ItemId ?? "",
            itemName: it.ItemName ?? "",
            itemDescription: "",
            quantity: pending,
            uomId: uom?.id ?? null,
            unit,
            rate: 0,
            cgstRate,
            sgstRate,
            igstRate,
            gstRate,
            taxAmount: 0,
            amount: 0,
            mrItemId: it.MRItemId,
            mrPendingQty: pending,
            mrSources: [src],
          });
        }
        added++;
      }
      if (!added) {
        toast.warning(`${prefill.DocNo} has nothing left to order — every item is already on a purchase order.`);
        return;
      }
      setLineItems(next.filter((l) => l.itemId || l.itemName));
      setSourceMRs((prev) => [...prev, { id: prefill.MRId, docNo: prefill.DocNo }]);
      toast.success(`${prefill.DocNo} added — its items are summed into this PO.`);
    } catch (err: any) {
      toast.error(err.message ?? "Couldn't load that Material Request.");
    } finally {
      setAddMrValue("");
      setAddMrLoading(false);
    }
  };

  // Takes an added MR back out: its share comes off each summed line; lines that came only from it go.
  const removeMR = (mrId: number) => {
    setLineItems((prev) =>
      prev.flatMap((l) => {
        const srcs = lineSources(l);
        const mine = srcs.filter((s) => s.mrId === mrId);
        if (!mine.length) return [l];
        const rest = srcs.filter((s) => s.mrId !== mrId);
        if (!rest.length) return [];
        const less = mine.reduce((a, s) => a + s.qty, 0);
        return [reprice({
          ...l,
          quantity: Math.max(0, l.quantity - less),
          mrPendingQty: rest.reduce((a, s) => a + s.qty, 0),
          mrSources: rest,
          mrItemId: rest.length === 1 ? rest[0].mrItemId : null,
        })];
      }),
    );
    setSourceMRs((prev) => prev.filter((m) => m.id !== mrId));
  };

  return { addableMRs, moreMRsLoading, addMR, removeMR };
}
