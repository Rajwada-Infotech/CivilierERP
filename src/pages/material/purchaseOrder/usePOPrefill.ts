// Purchase Order form: the prefills from a Material Request, the L1 Price Comparative Chart, Work Done and a Work
// Order (from navigation state), and picking an approved MR from the dropdown. Moved out of usePurchaseOrder as it
// was; it runs at the same point in that hook.
import { generateUUID } from "../../../utils/cryptoPolyfill";
import { useEffect } from "react";
import { toast } from "sonner";
import { getMRPOPrefill } from "@/api/materialRequestApi";
import { uid, resolveLineGstSplit } from "./config";
import type React from "react";
import type { useFinYear } from "@/contexts/FinYearContext";
import type { POMasters } from "./usePOMasters";
import type { POForm, POLineItem, ViewMode } from "./config";
import type { MRPOPrefill } from "@/api/materialRequestApi";
import type { WDPOPrefill } from "@/api/engineeringApi";
import type { WOPOPrefill } from "@/api/workOrderApi";
import type { QTPOPrefill } from "@/api/quotationApi";

export interface POPrefillInput {
  mrPrefill: MRPOPrefill | null;
  wdPrefill: WDPOPrefill | null;
  woPrefill: WOPOPrefill | null;
  qtPrefill: QTPOPrefill | null;
  form: POForm;
  setForm: React.Dispatch<React.SetStateAction<POForm>>;
  setLineItems: React.Dispatch<React.SetStateAction<POLineItem[]>>;
  suppliers: POMasters["suppliers"];
  companies: POMasters["companies"];
  allProjects: POMasters["allProjects"];
  uoms: POMasters["uoms"];
  items: POMasters["items"];
  finYears: ReturnType<typeof useFinYear>["finYears"];
  isIntraState: boolean;
  setSelectedFinYear: React.Dispatch<React.SetStateAction<string | undefined>>;
  setSourceMR: (mr: { id: number; docNo: string } | null) => void;
  setSourceQT: React.Dispatch<React.SetStateAction<{ id: number; docNo: string } | null>>;
  setSourceWD: React.Dispatch<React.SetStateAction<{ id: number; docNo: string } | null>>;
  setSourceWO: React.Dispatch<React.SetStateAction<{ id: number; docNo: string } | null>>;
  setViewMode: React.Dispatch<React.SetStateAction<ViewMode>>;
  setMrDropdownError: React.Dispatch<React.SetStateAction<string | null>>;
  setMrDropdownLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setMrDropdownValue: React.Dispatch<React.SetStateAction<string>>;
}

export function usePOPrefill({ mrPrefill, wdPrefill, woPrefill, qtPrefill, form, setForm, setLineItems, suppliers, companies, allProjects, uoms, items, finYears, isIntraState, setSelectedFinYear, setSourceMR, setSourceQT, setSourceWD, setSourceWO, setViewMode, setMrDropdownError, setMrDropdownLoading, setMrDropdownValue }: POPrefillInput) {
  // ── Pre-populate form when arriving from Material Request ─────────────────
  useEffect(() => {
    if (
      !mrPrefill ||
      companies.length === 0 ||
      allProjects.length === 0 ||
      uoms.length === 0
    )
      return;

    const matchCompany = companies.find(
      (c) => String(c.id) === String(mrPrefill.CompanyId),
    );
    const matchProject = allProjects.find(
      (p) => String(p.id) === String(mrPrefill.ProjectId),
    );

    setForm((prev) => ({
      ...prev,
      companyId: matchCompany?.id ?? prev.companyId,
      projectId: matchProject?.id ?? prev.projectId,
      remarks: mrPrefill.Remarks ?? prev.remarks,
      // Raised from a work order whose lines all name one supplier: start with that supplier.
      supplierId: mrPrefill.WorkOrderSupplierId ? String(mrPrefill.WorkOrderSupplierId) : prev.supplierId,
    }));

    const prefillLines: POLineItem[] = mrPrefill.items.map((it) => {
      const cgst = Number(it.M_CGST ?? 0);
      const sgst = Number(it.M_SGST ?? 0);
      const igst = Number(it.M_IGST ?? 0);
      // The item's own GST rates win; the work order's GST % only fills in when the item master has none.
      const { cgstRate: cgstResolved, sgstRate: sgstResolved, igstRate: igstResolved, gstRate } =
        resolveLineGstSplit(cgst, sgst, igst, Number(it.WoGstRate ?? 0), isIntraState);
      // Default to what's actually still pending on this MR item, not the
      // original full requested qty — a second/third PO off the same MR
      // should only ever offer the remaining balance.
      const pendingQty = Number(it.PendingQty ?? it.Quantity ?? 1);
      const qty = pendingQty;
      // From the work order this MR was raised from, when there is one; otherwise the buyer enters it.
      const rate = Number(it.WoRate ?? 0);
      const taxAmount = (qty * rate * gstRate) / 100;

      // Resolve UOM: match UOMCode against master code, fallback to UOMName
      const uomCodeNorm = (it.UOMCode ?? "").trim().toLowerCase();
      const uomNameNorm = (it.UOMName ?? "").trim().toLowerCase();
      const uomMatch =
        uoms.find(
          (u) =>
            (uomCodeNorm && u.code.toLowerCase() === uomCodeNorm) ||
            (uomNameNorm && u.name.toLowerCase() === uomNameNorm),
        ) ?? null;

      return {
        id: uid(),
        itemId: it.ItemId ?? "",
        itemName: it.ItemName ?? "",
        itemDescription: "",
        quantity: qty,
        uomId: uomMatch?.id ?? null,
        unit: uomMatch?.name ?? it.UOMName ?? it.UOMCode ?? "",
        rate,
        cgstRate: cgstResolved,
        sgstRate: sgstResolved,
        igstRate: igstResolved,
        gstRate,
        taxAmount,
        amount: qty * rate + taxAmount,
        mrItemId: it.MRItemId ?? null,
        mrPendingQty: pendingQty,
      };
    });

    if (prefillLines.length > 0) setLineItems(prefillLines);
    setSourceMR({ id: mrPrefill.MRId, docNo: mrPrefill.DocNo });
    if (mrPrefill.WorkOrderDocNo && prefillLines.some((l) => l.rate > 0)) {
      toast.info(
        `Rates${mrPrefill.WorkOrderSupplierId ? ", GST and supplier" : " and GST"} are filled in from work order ${mrPrefill.WorkOrderDocNo}. Check them against the supplier's offer.`,
      );
    }

    // Auto-select fin year from MR
    if (mrPrefill.FinYearId) {
      const matchFY = finYears.find(
        (fy) => String(fy.id) === String(mrPrefill.FinYearId),
      );
      if (matchFY) setSelectedFinYear(matchFY.year);
    }

    setViewMode("create");
    // Only run once when mrPrefill is present and master data is loaded
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mrPrefill, companies.length, allProjects.length, uoms.length]);

  // ── Pre-populate form when arriving from the L1 Price Comparative Chart ───
  // The winning supplier and their quoted rates are already known — unlike
  // the MR prefill, this pre-fills supplierId and each line's rate too.
  useEffect(() => {
    if (
      !qtPrefill ||
      companies.length === 0 ||
      allProjects.length === 0 ||
      uoms.length === 0
    )
      return;

    const matchCompany = companies.find(
      (c) => String(c.id) === String(qtPrefill.CompanyId),
    );
    const matchProject = allProjects.find(
      (p) => String(p.id) === String(qtPrefill.ProjectId),
    );

    setForm((prev) => ({
      ...prev,
      companyId: matchCompany?.id ?? prev.companyId,
      projectId: matchProject?.id ?? prev.projectId,
      supplierId: qtPrefill.SupplierId
        ? String(qtPrefill.SupplierId)
        : prev.supplierId,
      remarks: qtPrefill.Remarks ?? prev.remarks,
      // The payment term agreed with this supplier on the quotation.
      paymentTermId: qtPrefill.PaymentTermId ? String(qtPrefill.PaymentTermId) : prev.paymentTermId,
    }));

    const prefillLines: POLineItem[] = qtPrefill.items.map((it) => {
      const cgst = Number(it.M_CGST ?? 0);
      const sgst = Number(it.M_SGST ?? 0);
      const igst = Number(it.M_IGST ?? 0);
      const { cgstRate: cgstResolved, sgstRate: sgstResolved, igstRate: igstResolved, gstRate } =
        resolveLineGstSplit(cgst, sgst, igst, 0, isIntraState);
      const qty = Number(it.Quantity ?? 1);
      const rate = Number(it.Rate ?? 0);
      const taxAmount = (qty * rate * gstRate) / 100;

      const uomCodeNorm = (it.UOMCode ?? "").trim().toLowerCase();
      const uomNameNorm = (it.UOMName ?? "").trim().toLowerCase();
      const uomMatch =
        uoms.find(
          (u) =>
            (uomCodeNorm && u.code.toLowerCase() === uomCodeNorm) ||
            (uomNameNorm && u.name.toLowerCase() === uomNameNorm),
        ) ?? null;

      return {
        id: uid(),
        itemId: it.ItemId ?? "",
        itemName: it.ItemName ?? "",
        itemDescription: "",
        quantity: qty,
        uomId: uomMatch?.id ?? null,
        unit: uomMatch?.name ?? it.UOMName ?? it.UOMCode ?? "",
        rate,
        cgstRate: cgstResolved,
        sgstRate: sgstResolved,
        igstRate: igstResolved,
        gstRate,
        taxAmount,
        amount: qty * rate + taxAmount,
        uomLocked: true,
      };
    });

    if (prefillLines.length > 0) setLineItems(prefillLines);
    setSourceQT({ id: qtPrefill.QuotationId, docNo: qtPrefill.DocNo });
    if (qtPrefill.SourceMRId && qtPrefill.SourceMRDocNo) {
      setSourceMR({ id: qtPrefill.SourceMRId, docNo: qtPrefill.SourceMRDocNo });
    }

    setViewMode("create");
    // Only run once when qtPrefill is present and master data is loaded
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qtPrefill, companies.length, allProjects.length, uoms.length]);

  // ── Pre-populate form when arriving from Work Done "Create WO_PO" ─────────
  useEffect(() => {
    if (!wdPrefill || companies.length === 0 || allProjects.length === 0)
      return;

    const matchCompany = companies.find(
      (c) => String(c.id) === String(wdPrefill.CompanyId),
    );
    const matchProject = allProjects.find(
      (p) => String(p.id) === String(wdPrefill.ProjectId),
    );

    setForm((prev) => ({
      ...prev,
      companyId: matchCompany?.id ?? prev.companyId,
      projectId: matchProject?.id ?? prev.projectId,
      remarks: wdPrefill.Remarks ?? prev.remarks,
    }));

    const prefillLines: POLineItem[] = wdPrefill.items.map((it) => ({
      id: uid(),
      itemId: "",
      itemName: "",
      itemDescription: it.itemDescription ?? "",
      quantity: Number(it.quantity) || 1,
      uomId: null,
      unit: it.unit ?? "LS",
      rate: Number(it.rate) || 0,
      cgstRate: 0,
      sgstRate: 0,
      igstRate: 0,
      gstRate: 0,
      taxAmount: 0,
      amount: Number(it.amount) || 0,
    }));

    if (prefillLines.length > 0) setLineItems(prefillLines);
    setSourceWD({ id: wdPrefill.WDId, docNo: wdPrefill.DocNo });
    setViewMode("create");
    // Only run once when wdPrefill is present and master data is loaded
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wdPrefill, companies.length, allProjects.length]);

  // ── Apply WO prefill (material lines from Work Order) ─────────────────────
  useEffect(() => {
    if (
      !woPrefill ||
      companies.length === 0 ||
      allProjects.length === 0 ||
      suppliers.length === 0 ||
      uoms.length === 0 ||
      items.length === 0
    )
      return;

    // Try to match a single supplier from the prefill items
    const supplierNames = [
      ...new Set(woPrefill.items.map((i) => i.supplierName).filter(Boolean)),
    ];
    const matchedSupplier =
      supplierNames.length === 1
        ? suppliers.find(
            (s) => s.name.toLowerCase() === supplierNames[0]!.toLowerCase(),
          )
        : null;

    setForm((prev) => ({
      ...prev,
      companyId: woPrefill.CompanyId
        ? String(woPrefill.CompanyId)
        : prev.companyId,
      projectId: woPrefill.ProjectId
        ? String(woPrefill.ProjectId)
        : prev.projectId,
      supplierId: matchedSupplier ? matchedSupplier.id : prev.supplierId,
    }));
    const prefillLines: POLineItem[] = woPrefill.items.map((it) => {
      // Split combined GST% into CGST+SGST halves (intra-state assumption for WO-PO).
      // If the item later gets an IGST designation the user can override in the line.
      const totalGst = Number(it.tax) || 0;
      const halfGst = totalGst / 2;
      const qty = Number(it.quantity) || 0;
      const rate = Number(it.rate) || 0;
      const base = qty * rate;
      const taxAmt = (base * totalGst) / 100;

      // Resolve unit string → UOM master entry
      // 1. Try direct match on the unit string (code or name)
      const unitNorm = (it.unit || "").trim().toLowerCase();
      let uomMatch = unitNorm
        ? (uoms.find(
            (u) =>
              u.code.toLowerCase() === unitNorm ||
              u.name.toLowerCase() === unitNorm,
          ) ?? null)
        : null;

      // 2. Fallback: look up item master M_UOM when itemId is available
      if (!uomMatch && it.itemId) {
        const masterItem = items.find((i) => i.id === it.itemId);
        if (masterItem?.uom) {
          const mUomNorm = masterItem.uom.trim().toLowerCase();
          uomMatch =
            uoms.find(
              (u) =>
                u.code.toLowerCase() === mUomNorm ||
                u.name.toLowerCase() === mUomNorm,
            ) ?? null;
        }
      }

      return {
        id: generateUUID(),
        itemId: it.itemId || "",
        itemName: it.itemDescription,
        itemDescription: it.itemDescription,
        quantity: qty,
        uomId: uomMatch?.id ?? null,
        unit: uomMatch?.name ?? it.unit ?? "",
        rate,
        cgstRate: halfGst,
        sgstRate: halfGst,
        igstRate: 0,
        gstRate: totalGst,
        taxAmount: taxAmt,
        amount: base + taxAmt,
      };
    });
    if (prefillLines.length > 0) setLineItems(prefillLines);
    setSourceWO({
      id: woPrefill.WOId,
      docNo: woPrefill.DocNo || woPrefill.DocumentNumber,
    });
    setViewMode("create");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    woPrefill,
    companies.length,
    allProjects.length,
    suppliers.length,
    uoms.length,
    items.length,
  ]);

  // ── Apply an MRPOPrefill object to the form (shared by both prefill paths) ──
  const applyMRPrefill = (prefill: MRPOPrefill) => {
    const matchCompany = companies.find(
      (c) => String(c.id) === String(prefill.CompanyId),
    );
    const matchProject = allProjects.find(
      (p) => String(p.id) === String(prefill.ProjectId),
    );

    // Resolve fin year: match prefill.FinYearId against context finYears
    if (prefill.FinYearId) {
      const matchFY = finYears.find(
        (fy) => String(fy.id) === String(prefill.FinYearId),
      );
      if (matchFY) setSelectedFinYear(matchFY.year);
    }

    setForm((prev) => ({
      ...prev,
      companyId: matchCompany?.id ?? prev.companyId,
      projectId: matchProject?.id ?? prev.projectId,
      remarks: prefill.Remarks ?? prev.remarks,
    }));
    const prefillLines: POLineItem[] = prefill.items.map((it) => {
      const cgst = Number(it.M_CGST ?? 0);
      const sgst = Number(it.M_SGST ?? 0);
      const igst = Number(it.M_IGST ?? 0);
      const { cgstRate: cgstResolved, sgstRate: sgstResolved, igstRate: igstResolved, gstRate } =
        resolveLineGstSplit(cgst, sgst, igst, 0, isIntraState);
      const pendingQty = Number(it.PendingQty ?? it.Quantity ?? 1);
      const qty = pendingQty;
      const rate = 0;
      const taxAmount = (qty * rate * gstRate) / 100;
      const uomCodeNorm = (it.UOMCode ?? "").trim().toLowerCase();
      const uomNameNorm = (it.UOMName ?? "").trim().toLowerCase();
      const uomMatch =
        uoms.find(
          (u) =>
            (uomCodeNorm && u.code.toLowerCase() === uomCodeNorm) ||
            (uomNameNorm && u.name.toLowerCase() === uomNameNorm),
        ) ?? null;
      return {
        id: uid(),
        itemId: it.ItemId ?? "",
        itemName: it.ItemName ?? "",
        itemDescription: "",
        quantity: qty,
        uomId: uomMatch?.id ?? null,
        unit: uomMatch?.name ?? it.UOMName ?? it.UOMCode ?? "",
        rate,
        cgstRate: cgstResolved,
        sgstRate: sgstResolved,
        igstRate: igstResolved,
        gstRate,
        taxAmount,
        amount: qty * rate + taxAmount,
        mrItemId: it.MRItemId ?? null,
        mrPendingQty: pendingQty,
        mrSources: it.MRItemId ? [{ mrItemId: it.MRItemId, mrId: prefill.MRId, qty: pendingQty }] : undefined,
      };
    });
    if (prefillLines.length > 0) setLineItems(prefillLines);
    setSourceMR({ id: prefill.MRId, docNo: prefill.DocNo });
    setMrDropdownError(null);
  };

  const handleMRDropdownSelect = async (mrId: string) => {
    setMrDropdownValue(mrId);
    if (!mrId) return;
    if (
      companies.length === 0 ||
      allProjects.length === 0 ||
      uoms.length === 0
    ) {
      setMrDropdownError("Master data still loading — please wait a moment.");
      return;
    }
    setMrDropdownLoading(true);
    setMrDropdownError(null);
    try {
      const prefill = await getMRPOPrefill(Number(mrId));
      applyMRPrefill(prefill);
      setViewMode("create");
    } catch (err: any) {
      setMrDropdownError(err.message ?? "Couldn't load Material Request.");
    } finally {
      setMrDropdownLoading(false);
    }
  };

  return { applyMRPrefill, handleMRDropdownSelect };
}
