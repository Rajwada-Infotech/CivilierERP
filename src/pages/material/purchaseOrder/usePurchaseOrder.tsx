// Everything the Purchase Order page holds: master data, the list, the form, the
// prefills from MR / quotation / work order / work done, totals, print and the
// mutations. The page and its parts read from this one object.
import { useReturnAfterView } from "@/hooks/useReturnAfterView";
import { useEffect, useRef, useState, useMemo } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { printPurchaseOrder, downloadPurchaseOrderPdf } from "@/utils/purchaseOrderDocument";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { showProblems } from "@/components/ui/sonner";
import { useFinYear } from "@/contexts/FinYearContext";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { fetchNextDocNumber, fetchDocTypes, type DocType } from "@/pages/material/ExpenseBooking/DocNumberPreview";
import {
  getPurchaseOrders,
  getPurchaseOrderById,
  addPurchaseOrder,
  updatePurchaseOrder,
  deletePurchaseOrder,
  getSupplierDetails,
  getCompanyDetails,
  type SupplierDetails,
  type CompanyDetails,
} from "@/api/purchaseOrdersApi";
import { type MRPOPrefill, getApprovedMRList } from "@/api/materialRequestApi";
import { type WDPOPrefill } from "@/api/engineeringApi";
import { type WOPOPrefill } from "@/api/workOrderApi";
import { type QTPOPrefill } from "@/api/quotationApi";

/** A quotation (for this PO's MR) whose lowest (L1) supplier isn't the PO's — GET /api/purchase-orders/l1-check. */
export type L1Deviation = {
  quotationId: number;
  quotationDocNo: string;
  mrId: number | null;
  mrDocNo: string | null;
  mrDate: string | null;
  l1SupplierId: number;
  l1SupplierName: string | null;
  l1Total: number;
  chosenQuoteTotal: number | null;
};
export type LastRate = { ItemId: string; Rate: number; UomName: string | null; PurchaseOrderID: number; DocNo: string | null; PODate: string; Status: string | null };
import { usePageRights } from "@/hooks/usePageRights";
import { previewAmendment, raiseAmendment, type AmendmentPreview } from "@/api/docAmendmentsApi";
import { exportToCsv, parseCsv } from "@/lib/export";
import { useAuth } from "@/contexts/AuthContext";
import { usePOMasters } from "./usePOMasters";
import { printPOForm } from "./printPOForm";
import { usePOPrefill } from "./usePOPrefill";
import { useMoreMaterialRequests } from "./useMoreMaterialRequests";
import { usePOListView } from "./usePOListView";
import {
  PO_TEMPLATE_COLUMNS,
  usePOChainStatus,
  POLineItem,
  POForm,
  TCRecord,
  POListItem,
  uid,
  EMPTY_LINE,
  EMPTY_FORM,
  resolveLineGstSplit,
  ViewMode,
} from "./config";

export function usePurchaseOrder() {
  const importFileInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const rights = usePageRights("purchase-orders");
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { finYears } = useFinYear();

  // ── MR prefill (when navigated from Material Request "Create PO") ─────────
  const mrPrefill =
    (location.state as { mrPrefill?: MRPOPrefill } | null)?.mrPrefill ?? null;

  // ── WD prefill (when navigated from Work Done "Create Material PO") ──────
  const wdPrefill =
    (location.state as { wdPrefill?: WDPOPrefill } | null)?.wdPrefill ?? null;

  // ── WO prefill (when navigated from Work Order "Create Material PO") ──────
  const woPrefill =
    (location.state as { woPrefill?: WOPOPrefill } | null)?.woPrefill ?? null;

  // ── QT prefill (when navigated from the L1 Price Comparative Chart) ───────
  const qtPrefill =
    (location.state as { qtPrefill?: QTPOPrefill } | null)?.qtPrefill ?? null;

  // ── View state ────────────────────────────────────────────────────────────
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [editingId, setEditingId] = useState<string | null>(null);
  // Amendment mode: the form is opened on an approved PO to propose a new version of it (services/docAmendment.js on
  // the server). Saving raises an amendment for approval instead of editing the PO; the PO and its chain update only
  // once it is approved.
  const [amending, setAmending] = useState(false);
  const [amendPreview, setAmendPreview] = useState<AmendmentPreview | null>(null);
  const [amendChecking, setAmendChecking] = useState(false);
  const [amendReason, setAmendReason] = useState("");
  const [amendSubmitting, setAmendSubmitting] = useState(false);
  const [viewingPO, setViewingPO] = useState<any | null>(null);
  const [viewingPOSupplier, setViewingPOSupplier] =
    useState<SupplierDetails | null>(null);
  const [viewingPOCompany, setViewingPOCompany] =
    useState<CompanyDetails | null>(null);
  const [viewingPOProject, setViewingPOProject] =
    useState<CompanyDetails | null>(null);
  const [viewingTab, setViewingTab] = useState<"details" | "supplier">("details");
  const { currentUser } = useAuth();
  const [page, setPage] = useState(1);
  const limit = 10;
  const [poTypeFilter, setPoTypeFilter] = useState<string>(""); // "" = All
  // Same collapsible-by-project pattern as Material Request's own list —
  // stays at the top level rather than inside a conditionally-called
  // helper, same Rules-of-Hooks reasoning as the other list-view state here.
  const [collapsedProjectGroups, setCollapsedProjectGroups] = useState<Record<string, boolean>>({});
  const [projectFilter, setProjectFilter] = useState<string>("");
  const [itemFilter, setItemFilter] = useState<string>(""); // "" = all items

  // ── Doc number state ──────────────────────────────────────────────────────
  const [poDocTypeId, setPoDocTypeId] = useState<number | null>(null);
  const poDocTypeIdRef = useRef<number | null>(null);
  const [poDocNo, setPoDocNo] = useState("");
  const [, setPoFormPatchKey] = useState(0);
  const [, setDocRefreshTrigger] = useState(0);

  // ── PO doc types (for the plain Document Type & Number select) ───────────
  const [poDocTypes, setPoDocTypes] = useState<DocType[]>([]);
  const [poDocTypesLoading, setPoDocTypesLoading] = useState(true);
  // An existing PO is on screen (opened from the list or a Linked Documents link). The default number below is for a new PO and
  // arrives after the fetches; without this it landed on a PO opened straight from a link and showed the next DPO number as its own.
  const openedExistingRef = useRef(false);

  useEffect(() => {
    setPoDocTypesLoading(true);
    fetchDocTypes("PO")
      .then((types) => {
        // Mirror the ExB-PO exclusion that DocNumberPreview applied internally
        const filtered = types.filter((dt) => {
          const label = dt.DocNoPrefix ?? dt.FullPrefix ?? dt.Prefix;
          return !label.startsWith("ExB-PO");
        });
        setPoDocTypes(filtered);
        // Auto-select QPO when arriving from L1 chart, DPO otherwise
        if (!poDocTypeId && filtered.length > 0) {
          const preferredPrefix = qtPrefill ? "QPO" : "DPO";
          const preferred =
            filtered.find((dt) => (dt.DocNoPrefix ?? dt.Prefix) === preferredPrefix) ??
            filtered.find((dt) => (dt.DocNoPrefix ?? dt.Prefix) === "DPO") ??
            filtered[0];
          fetchNextDocNumber(
            preferred.TypeOfDocId,
            selectedFinYear || undefined,
          ).then((docNo) => {
            if (!openedExistingRef.current) applyPoDocNumber(preferred.TypeOfDocId, docNo);
          });
        }
      })
      .finally(() => setPoDocTypesLoading(false));
    // qtPrefill is included so arriving from the L1 chart via a
    // location.state update (without a full remount of this page) still
    // re-evaluates the QPO-vs-DPO auto-select instead of using whatever
    // was captured on the very first mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qtPrefill]);
  const activeFinYear =
    finYears.find((fy) => fy.status === "Active")?.year || undefined;
  const finYearOptions = finYears.filter(
    (fy) => fy.status === "Active" && !fy.locked,
  );
  const [selectedFinYear, setSelectedFinYear] = useState<string | undefined>(
    undefined,
  );

  useEffect(() => {
    if (!selectedFinYear && activeFinYear) setSelectedFinYear(activeFinYear);
  }, [activeFinYear, selectedFinYear]);

  // ── Form state ────────────────────────────────────────────────────────────
  const [form, setForm] = useState<POForm>(EMPTY_FORM());
  const [lineItems, setLineItems] = useState<POLineItem[]>([EMPTY_LINE()]);
  const [errors, setErrors] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [deleteBlockInfo, setDeleteBlockInfo] = useState<{
    reason: string;
    grns?: { grnId: number; grnNo: string; status: string }[];
    expenseBookings?: { id: number; docNo: string; status: string }[];
    clearedPayments?: {
      paymentId: number;
      paymentName: string;
      amount: number;
      brsId: number;
      expenseDocNo: string;
    }[];
    linkedPayments?: {
      paymentId: number;
      paymentName: string;
      amount: number;
      expenseDocNo: string;
    }[];
  } | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTCs, setSelectedTCs] = useState<TCRecord[]>([]);
  const [tcDropdownOpen, setTcDropdownOpen] = useState(false);
  // Source MRs — the first is the one the PO was opened from; more of the same company and project can be added,
  // their items summed into the same lines. `sourceMR` / `setSourceMR` keep meaning "the (first) MR".
  const [sourceMRs, setSourceMRs] = useState<{ id: number; docNo: string }[]>([]);
  const sourceMR = sourceMRs[0] ?? null;
  const setSourceMR = (mr: { id: number; docNo: string } | null) => setSourceMRs(mr ? [mr] : []);
  const [addMrValue, setAddMrValue] = useState("");
  const [addMrLoading, setAddMrLoading] = useState(false);

  // Source Quotation reference — set when form is opened from the L1 Chart
  const [sourceQT, setSourceQT] = useState<{
    id: number;
    docNo: string;
  } | null>(null);

  // Why the PO goes to a supplier other than the lowest (L1) on the MR's quotation — required then, and the
  // directors are told. originalSupplierId: the supplier an edited PO was saved with (no reason asked unless changed).
  const [supplierChangeReason, setSupplierChangeReason] = useState("");
  const [originalSupplierId, setOriginalSupplierId] = useState<string | null>(null);

  // ── Approved MR dropdown ──────────────────────────────────────────────────
  const [mrDropdownValue, setMrDropdownValue] = useState<string>("");
  const [mrDropdownLoading, setMrDropdownLoading] = useState(false);
  const [mrDropdownError, setMrDropdownError] = useState<string | null>(null);
  // Filters applied BEFORE the MR dropdown to narrow approved MRs
  const [mrFilterCompanyId, setMrFilterCompanyId] = useState<string>("");
  const [mrFilterProjectId, setMrFilterProjectId] = useState<string>("");

  // Source WD reference — set when form is opened from a Work Done entry
  const [sourceWD, setSourceWD] = useState<{
    id: number;
    docNo: string;
  } | null>(null);

  // Source WO reference — set when form is opened from a Work Order (Material PO)
  const [sourceWO, setSourceWO] = useState<{
    id: number;
    docNo: string;
  } | null>(null);

  // Source Sale Invoice reference — manually linked by user on the PO form
  const [sourceSaleInvoice, setSourceSaleInvoice] = useState<{
    id: number;
    docNo: string;
  } | null>(null);
  const [saleInvoiceInput, setSaleInvoiceInput] = useState("");

  // ── Supplier & Company detail state (auto-fetched on selection) ────────────────────
  const [supplierDetails, setSupplierDetails] =
    useState<SupplierDetails | null>(null);
  const [companyDetails, setCompanyDetails] = useState<CompanyDetails | null>(
    null,
  );

  // Whether the selected supplier and company are in the same GST state —
  // drives CGST+SGST vs IGST on every line item below. Mirrors the same
  // normalizeState + fallback-to-intrastate pattern used server-side in
  // expenseBooking.js / buildGrnGstData.js, so a PO and its downstream
  // GRN/invoice never disagree on tax mode. Defaults to intrastate when
  // either state is unknown, rather than silently charging IGST.
  const normalizeState = (v: string | null | undefined) =>
    String(v || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, ""); // same rule as stateKey in backend/services/gstin.js
  const isIntraState = useMemo(() => {
    const supState = normalizeState(supplierDetails?.LGSTState);
    const compState = normalizeState(companyDetails?.state);
    return !supState || !compState || supState === compState;
  }, [supplierDetails?.LGSTState, companyDetails?.state]);
  // A non-GST (Unregistered) supplier can't charge GST at all — an item's
  // own HSN/item-master rate never applies, regardless of what it's tagged
  // with. LGSTType is explicit when set; for older rows saved before it
  // existed (null), fall back to inferring from whether a GST number is on
  // file, same as SupplierMaster.tsx's own normalizeGSTType.
  const supplierIsGstRegistered = useMemo(() => {
    if (!supplierDetails) return true; // no supplier picked yet — don't block entry
    if (supplierDetails.LGSTType === "Unregistered") return false;
    if (supplierDetails.LGSTType) return true;
    return !!supplierDetails.LGST?.trim();
  }, [supplierDetails]);
  // Reuses CompanyDetails shape — the enterprise table holds Project rows
  // too, so the same getCompanyDetails() lookup gives us the project's
  // address to show as the PO's delivery address.
  const [projectDetails, setProjectDetails] = useState<CompanyDetails | null>(
    null,
  );

  // Must be declared after sourceMR, sourceWD, sourceWO — all used in `enabled`
  const { data: approvedMRs = [], isLoading: approvedMRsLoading } = useQuery({
    queryKey: ["approvedMRList", mrFilterCompanyId, mrFilterProjectId],
    queryFn: () =>
      getApprovedMRList({
        companyId: mrFilterCompanyId || undefined,
        projectId: mrFilterProjectId || undefined,
      }),
    enabled: viewMode === "create" && !sourceMR && !sourceWD && !sourceWO,
    staleTime: 30_000,
  });

  // ── Remote data ───────────────────────────────────────────────────────────
  const { data: dbData, isLoading } = useQuery({
    queryKey: ["purchase-orders", page, limit, poTypeFilter, projectFilter, itemFilter],
    queryFn: () =>
      getPurchaseOrders({
        page,
        limit,
        poType: poTypeFilter || undefined,
        includeShortClosed: true,
        projectId: projectFilter ? Number(projectFilter) : undefined,
        itemId: itemFilter || undefined,
        groupBy: "project",
      }),
  });

  const { suppliersRaw, companiesRaw, projectsRaw, uomsRaw, itemUomAlternates, itemsRaw, itemsGstRaw, tcRaw, enterprisesRaw, paymentTerms, suppliers, companies, allProjects, uoms, itemsGstById, items, tcRecords, enterpriseLogo } = usePOMasters();

  // Projects filtered by the MR filter company (for the MR filter dropdown)
  const filteredMRProjects = useMemo(() => {
    if (!mrFilterCompanyId) return allProjects;
    return allProjects.filter((p) => p.companyIds.includes(mrFilterCompanyId));
  }, [allProjects, mrFilterCompanyId]);

  // Projects filtered by the form's selected company (for Order Details)
  const filteredFormProjects = useMemo(() => {
    if (!form.companyId) return allProjects;
    return allProjects.filter((p) => p.companyIds.includes(form.companyId));
  }, [allProjects, form.companyId]);

  // A PO must be all-Goods or all-Service — never a mix (see the
  // validate()-time block below for the full rationale). Computed here too
  // so the cart can show a warning as soon as a mix appears, not just at
  // save time.
  const itemTypesInCart = useMemo(() => {
    const types = new Set<string>();
    for (const li of lineItems) {
      if (!li.itemName && !li.quantity) continue;
      const t = items.find((i) => i.id === li.itemId)?.itemType;
      if (t) types.add(t);
    }
    return types;
  }, [lineItems, items]);
  const hasMixedItemTypes =
    itemTypesInCart.has("Goods") && itemTypesInCart.has("Service");

  // Expected Delivery floor — never sooner than PO Date + the longest Days
  // of Supply among the cart's items, since that's the slowest item's own
  // lead time. The user can still push it later, just never earlier.
  const maxDaysOfSupply = useMemo(() => {
    let max = 0;
    for (const li of lineItems) {
      const days = items.find((i) => i.id === li.itemId)?.daysOfSupply ?? 0;
      if (days > max) max = days;
    }
    return max;
  }, [lineItems, items]);

  const minExpectedDate = useMemo(() => {
    if (!maxDaysOfSupply || !form.poDate) return "";
    const d = new Date(`${form.poDate}T00:00:00`);
    if (isNaN(d.getTime())) return "";
    d.setDate(d.getDate() + maxDaysOfSupply);
    // The local calendar date: toISOString() is UTC and read a day early east of Greenwich, under the server's check.
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }, [form.poDate, maxDaysOfSupply]);

  // Auto-advance Expected Delivery to the floor: fill it when blank, pull it
  // forward when the cart or PO Date push the floor past what's already
  // chosen. Never pulls it back once the user has picked something later.
  useEffect(() => {
    if (!minExpectedDate || isReadOnly) return;
    if (!form.expectedDate || form.expectedDate < minExpectedDate) {
      setField("expectedDate", minExpectedDate);
    }
  }, [minExpectedDate]); // eslint-disable-line react-hooks/exhaustive-deps

  // Same "only show what can actually arrive in time" filter as Material
  // Request's item picker — a PO can be raised directly, without an MR
  // behind it, so this needs its own copy of the logic rather than relying
  // on whatever floor the MR it came from already enforced.
  const availableSupplyDays = useMemo(() => {
    if (!form.poDate || !form.expectedDate) return null;
    const start = new Date(`${form.poDate}T00:00:00`);
    const end = new Date(`${form.expectedDate}T00:00:00`);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return null;
    return Math.round((end.getTime() - start.getTime()) / 86_400_000);
  }, [form.poDate, form.expectedDate]);

  // An item already on some line stays pickable everywhere — filtering it
  // out of the list the moment the date window shrinks would make that
  // line's own ItemPicker unable to display its current value.
  const selectedItemIds = useMemo(
    () => new Set(lineItems.map((li) => li.itemId).filter(Boolean)),
    [lineItems],
  );

  const pickableItems = useMemo(() => {
    return items.filter((i) => {
      if (selectedItemIds.has(i.id)) return true;
      // Disabled in Item Master: not offered for new lines (a line that already has it keeps it).
      if (!i.isActive) return false;
      if (availableSupplyDays === null) return true;
      // Days of Supply is a new field — most items don't have one set yet.
      // No data means no constraint: show it anyway, exactly like an item
      // whose lead time already fits.
      if (i.daysOfSupply === null || i.daysOfSupply === undefined) return true;
      return i.daysOfSupply <= availableSupplyDays;
    });
  }, [items, availableSupplyDays, selectedItemIds]);

  // The logo shown in print/preview: company-specific first, then enterprise fallback
  const activeLogo = companyDetails?.logo ?? enterpriseLogo;

  // ── Print handler — uses Blob URL so base64 logo renders correctly ─────────
  const handlePrint = () =>
    printPOForm({ form, lineItems, suppliers, companies, allProjects, supplierDetails, companyDetails, activeLogo, paymentTerms, totalCgst, totalSgst, totalIgst, subtotal, grandTotal });

  // ── Derived list data ─────────────────────────────────────────────────────
  const dbItems: any[] = dbData?.data ?? [];
  const totalPages = Math.max(dbData?.totalPages ?? 1, 1);
  const totalRecords = dbData?.total ?? dbItems.length;

  const listData: POListItem[] = useMemo(
    () =>
      dbItems.map((item) => ({
        _id: String(item.PurchaseOrderID ?? ""),
        poNumber: item.PurchaseOrderNo ?? "",
        poDate: item.PODate ?? "",
        supplierName:
          suppliers.find((s) => s.id === String(item.SupplierID))?.name ??
          item.SupplierName ??
          "",
        companyName:
          companies.find((c) => c.id === String(item.CompanyId))?.name ??
          item.CompanyName ??
          "",
        projectName:
          allProjects.find((p) => p.id === String(item.ProjectId))?.name ??
          item.ProjectName ??
          "",
        totalAmount: Number(item.TotalAmount ?? 0),
        status: item.Status ?? "Draft",
        docNo: item.DocNo ?? "",
        remarks: item.Remarks ?? "",
        poType: item.POType ?? "Direct",
        sourceWODocNo: item.SourceWODocNo ?? null,
        effectiveMRDocNo: item.EffectiveMRDocNo ?? null,
      })),
    [dbItems, suppliers, companies, allProjects],
  );

  const { applyMRPrefill, handleMRDropdownSelect } = usePOPrefill({
    mrPrefill,
    wdPrefill,
    woPrefill,
    qtPrefill,
    form,
    setForm,
    setLineItems,
    suppliers,
    companies,
    allProjects,
    uoms,
    items,
    finYears,
    isIntraState,
    setSelectedFinYear,
    setSourceMR,
    setSourceQT,
    setSourceWD,
    setSourceWO,
    setViewMode,
    setMrDropdownError,
    setMrDropdownLoading,
    setMrDropdownValue,
  });

  const { addableMRs, moreMRsLoading, addMR, removeMR } = useMoreMaterialRequests({
    form,
    viewMode,
    sourceMR,
    sourceMRs,
    setSourceMRs,
    lineItems,
    setLineItems,
    items,
    uoms,
    isIntraState,
    setAddMrLoading,
    setAddMrValue,
  });

  // ── Computed totals ───────────────────────────────────────────────────────
  const { subtotal, totalCgst, totalSgst, totalIgst, totalTax, grandTotal } =
    useMemo(() => {
      const sub = lineItems.reduce((s, li) => s + li.quantity * li.rate, 0);
      // A line is CGST+SGST when cgstRate or sgstRate > 0; otherwise IGST
      const cgst = lineItems.reduce((s, li) => {
        if (li.cgstRate <= 0) return s;
        return s + (li.quantity * li.rate * li.cgstRate) / 100;
      }, 0);
      const sgst = lineItems.reduce((s, li) => {
        if (li.sgstRate <= 0) return s;
        return s + (li.quantity * li.rate * li.sgstRate) / 100;
      }, 0);
      const igst = lineItems.reduce((s, li) => {
        if (li.cgstRate > 0 || li.sgstRate > 0) return s; // CGST+SGST item — no IGST
        return s + (li.quantity * li.rate * li.igstRate) / 100;
      }, 0);
      const tax = cgst + sgst + igst;
      return {
        subtotal: sub,
        totalCgst: cgst,
        totalSgst: sgst,
        totalIgst: igst,
        totalTax: tax,
        grandTotal: sub + tax,
      };
    }, [lineItems]);

  // Chain status — must be here (before any early returns) to satisfy Rules of Hooks
  const { status: poChainStatus, loading: poChainLoading } = usePOChainStatus(
    editingId ?? null,
  );

  // ── Doc number helpers ────────────────────────────────────────────────────
  const applyPoDocNumber = (docTypeId: number | null, docNo: string) => {
    setPoDocTypeId(docTypeId);
    poDocTypeIdRef.current = docTypeId;
    setPoDocNo(docNo);
    setForm((p) => ({ ...p, poNumber: docNo, docNo, docTypeId }));
    setPoFormPatchKey((c) => c + 1);
  };

  const refreshPoDocNumber = async (
    docTypeId: number | null = poDocTypeId,
    finYearOverride = selectedFinYear,
  ) => {
    if (!docTypeId) {
      applyPoDocNumber(null, "");
      return "";
    }
    const nextDocNo = await fetchNextDocNumber(
      docTypeId,
      finYearOverride || undefined,
    );
    applyPoDocNumber(docTypeId, nextDocNo);
    setDocRefreshTrigger((c) => c + 1);
    return nextDocNo;
  };

  // ── Auto-select WO_PO doc type when form is opened from a Work Order ─────
  useEffect(() => {
    if (!sourceWO || poDocTypeIdRef.current) return; // already selected or not a WO-sourced form
    fetchDocTypes("WO_PO").then(async (docTypes) => {
      // Lock to the doc type whose Prefix is "WO-PO" (dash, as seeded in TypeOfDoc)
      // Fall back to "WO_PO" (underscore) for legacy installs
      const woPo =
        docTypes.find((d) => d.Prefix === "WO-PO") ??
        docTypes.find((d) => d.Prefix === "WO_PO");
      if (!woPo) return;
      const nextDocNo = await fetchNextDocNumber(
        woPo.TypeOfDocId,
        selectedFinYear || undefined,
      );
      applyPoDocNumber(woPo.TypeOfDocId, nextDocNo);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceWO, selectedFinYear]);

  // ── Auto-switch doc type: QPO (from a quotation), PO (MR/Sale Invoice), DPO (Direct) ───
  useEffect(() => {
    if (viewMode !== "create" || sourceWO) return; // WO has its own effect
    const hasMROrSI = !!(sourceMR || sourceSaleInvoice);
    // A quotation-sourced PO stays QPO even when the quotation came from an MR.
    const targetPrefix = sourceQT || qtPrefill ? "QPO" : hasMROrSI ? "PO" : "DPO";
    const target = poDocTypes.find(
      (dt) => (dt.DocNoPrefix ?? dt.Prefix) === targetPrefix,
    );
    if (!target) return;
    // Use ref to avoid stale closure on poDocTypeId
    if (poDocTypeIdRef.current === target.TypeOfDocId) return;
    fetchNextDocNumber(target.TypeOfDocId, selectedFinYear || undefined).then(
      (docNo) => applyPoDocNumber(target.TypeOfDocId, docNo),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceMR, sourceSaleInvoice, sourceWO, sourceQT, qtPrefill, viewMode, poDocTypes]);

  // ── Line item helpers ─────────────────────────────────────────────────────
  const updateLine = (idx: number, patch: Partial<POLineItem>) => {
    setLineItems((prev) =>
      prev.map((li, i) => {
        if (i !== idx) return li;
        const updated = { ...li, ...patch };
        const baseAmount = updated.quantity * updated.rate;
        // Recalculate gstRate from whichever split is active
        if (
          patch.igstRate !== undefined ||
          patch.cgstRate !== undefined ||
          patch.sgstRate !== undefined
        ) {
          updated.gstRate =
            updated.cgstRate > 0 || updated.sgstRate > 0
              ? updated.cgstRate + updated.sgstRate
              : updated.igstRate;
        }
        updated.taxAmount = (baseAmount * updated.gstRate) / 100;
        updated.amount = baseAmount + updated.taxAmount;
        return updated;
      }),
    );
  };

  // Lines can arrive with GST already on them (MR/WO/WD-sourced lines are
  // filled in bulk, and the supplier can be picked after items are added) —
  // handleItemSelect's own gate only covers hand-picked items. Zero GST on
  // every line whenever the chosen supplier is non-GST, in create/edit only.
  useEffect(() => {
    if (supplierIsGstRegistered) return;
    if (viewMode !== "create" && viewMode !== "edit") return;
    setLineItems((prev) => {
      if (!prev.some((li) => li.gstRate > 0 || li.taxAmount > 0)) return prev;
      return prev.map((li) => ({
        ...li,
        cgstRate: 0,
        sgstRate: 0,
        igstRate: 0,
        gstRate: 0,
        taxAmount: 0,
        amount: li.quantity * li.rate,
      }));
    });
  }, [supplierIsGstRegistered, viewMode, lineItems]);

  const addLine = () => setLineItems((p) => [...p, EMPTY_LINE()]);

  const removeLine = (idx: number) => {
    if (lineItems.length === 1) return;
    setLineItems((p) => p.filter((_, i) => i !== idx));
  };

  const handleItemSelect = (idx: number, itemId: string) => {
    const item = items.find((i) => i.id === itemId);
    if (!item) return;
    const itemUomNorm = item.uom.trim().toLowerCase();
    const uomMatch = uoms.find(
      (u) =>
        u.code.toLowerCase() === itemUomNorm ||
        u.name.toLowerCase() === itemUomNorm,
    );
    // Items are tagged with CGST, SGST, and IGST rates all at once — which
    // one actually applies depends on whether the supplier and the ordering
    // company are in the same GST state (isIntraState, computed above from
    // supplierDetails.LGSTState vs companyDetails.state). Same state →
    // CGST+SGST; different state → IGST. This is why the identical item can
    // price out differently on two POs raised against two different-state
    // suppliers.
    // Skip the HSN/item-master GST rate entirely for a non-GST supplier —
    // see supplierIsGstRegistered above.
    const { cgstRate, sgstRate, igstRate, gstRate } = supplierIsGstRegistered
      ? resolveLineGstSplit(
          Number(item.cgst ?? 0),
          Number(item.sgst ?? 0),
          Number(item.igst ?? 0),
          item.resolvedGstRate ?? 0,
          isIntraState,
        )
      : { cgstRate: 0, sgstRate: 0, igstRate: 0, gstRate: 0 };

    updateLine(idx, {
      itemId,
      itemName: item.name,
      itemDescription: item.description,
      uomId: uomMatch?.id ?? null,
      unit: uomMatch?.name ?? item.uom,
      cgstRate,
      sgstRate,
      igstRate,
      gstRate,
      // Cost Centre is per-line, not per-PO — a single PO can legitimately
      // mix a fixed-asset item with a consumption item, each keeping its
      // own Item Master cost centre tag. GRN/Invoice GL posting resolves
      // this per line (by ItemId) to build a cost-centre-wise breakdown.
      costCenterId: item.costCenterId || "",
    });

    // Also mirror it onto the legacy PO-header field (first-tagged-item-
    // wins) purely for old code paths that still read form.costCenterId —
    // the real per-line value above is what GL posting actually uses now.
    if (item.costCenterId && !form.costCenterId) {
      setField("costCenterId", item.costCenterId);
    }
  };

  // ── Form helpers ──────────────────────────────────────────────────────────
  const setField = <K extends keyof POForm>(key: K, value: POForm[K]) => {
    setForm((p) => ({ ...p, [key]: value }));
    setErrors((p) => ({ ...p, [key]: false }));
  };

  const validate = () => {
    const e: Record<string, boolean> = {};
    const hasBackendNumbering =
      viewMode === "create" && !!(form.docTypeId ?? poDocTypeId);
    if (!form.poNumber && !hasBackendNumbering) e.poNumber = true;
    if (!form.poDate) e.poDate = true;
    if (!form.supplierId) e.supplierId = true;
    if (!form.companyId) e.companyId = true;
    if (!form.projectId) e.projectId = true;
    if (lineItems.every((li) => !li.itemName && !li.quantity))
      e.lineItems = true;
    setErrors(e);
    if (Object.keys(e).length > 0) {
      const say: Record<string, string> = {
        poNumber: "Enter the PO number.", poDate: "Pick the PO date.", supplierId: "Select the supplier.",
        companyId: "Select the company.", projectId: "Select the project.", lineItems: "Add at least one item line.",
      };
      showProblems(Object.keys(e).map((k) => say[k]), "Purchase Order");
      return false;
    }
    if (supplierDeviations.length && !supplierChangeReason.trim()) {
      setErrors({ supplierChangeReason: true });
      toast.warning("Give a reason for choosing a supplier other than the L1.");
      return false;
    }

    // MR-sourced lines can't exceed what's still pending on that MR item —
    // a repeat PO off the same MR must stay within the remaining balance.
    const overCap = lineItems.find(
      (li) =>
        (li.mrItemId != null || !!li.mrSources?.length) &&
        li.mrPendingQty != null &&
        li.quantity - li.mrPendingQty > 0.0001,
    );
    if (overCap) {
      toast.error(
        `"${overCap.itemName}" exceeds the pending Material Request quantity (max ${overCap.mrPendingQty}).`,
      );
      return false;
    }

    // A PO must be all-Goods or all-Service — never a mix. Goods items
    // always have to be received via a GRN before they can be invoiced;
    // Service items can be invoiced directly with no GRN (see the
    // "service-eligible" PO endpoint used for direct/TOD invoicing).
    // Mixing the two on one PO would make that invoice-eligibility
    // ambiguous per line, so a Material Request containing both — e.g.
    // Cement + Sand (Goods) and Plastering (Service) — must be split into
    // separate POs by item type: one PO for the Goods items and another
    // for the Service items (or further split however's convenient), but
    // never one PO combining Cement/Sand with Plastering. The MR → PO →
    // GRN/WO → Invoice → Payment chain still tracks each split PO on its
    // own, same as any other PO.
    if (hasMixedItemTypes) {
      toast.error(
        "This PO mixes Goods and Service items. Create separate POs — one for the Goods items (they'll need a GRN) and another for the Service items (can be invoiced directly).",
      );
      return false;
    }

    return true;
  };

  const toPayload = () => {
    const supplier = suppliers.find((s) => s.id === form.supplierId);
    const company = companies.find((c) => c.id === form.companyId);
    const project = allProjects.find((p) => p.id === form.projectId);
    const validItems = lineItems.filter((li) => li.itemName || li.quantity > 0);
    const docTypeId = form.docTypeId ?? poDocTypeId;
    const backendNumbered = viewMode === "create" && !!docTypeId;
    return {
      PurchaseOrderNo: backendNumbered ? null : form.poNumber || null,
      PODate: form.poDate || null,
      ExpectedDeliveryDate: form.expectedDate || null,
      SupplierID: supplier ? Number(supplier.id) : null,
      CompanyId: company ? Number(company.id) : null,
      ProjectId: project ? Number(project.id) : null,
      ItemDescription: validItems.map((li) => li.itemName).join(", ") || null,
      Quantity: validItems.reduce((s, li) => s + li.quantity, 0),
      Unit: validItems[0]?.unit || null,
      Rate: validItems[0]?.rate || 0,
      TotalAmount: grandTotal,
      POItems: validItems.map((li) => ({
        itemId: li.itemId || null,
        itemDescription: li.itemName,
        description: li.itemDescription || null,
        unit: li.unit,
        uomId: li.uomId ?? null,
        quantity: li.quantity,
        rate: li.rate,
        tax: li.gstRate,
        cgstRate: li.cgstRate,
        sgstRate: li.sgstRate,
        igstRate: li.igstRate,
        gstType: li.igstRate > 0 ? "igst" : "cgst_sgst",
        amount: li.amount,
        mrItemId: li.mrItemId ?? null,
        // Several MR lines summed into this one — the server splits the quantity across them.
        mrSources: li.mrSources?.length ? li.mrSources.map((s) => ({ mrItemId: s.mrItemId, qty: s.qty })) : undefined,
        costCenterId: li.costCenterId || null,
      })),
      PaymentTerms:
        selectedTCs.length > 0
          ? selectedTCs.map((tc) => `${tc.name}: ${tc.terms}`).join("\n\n")
          : form.paymentTerms || null,
      Status:
        viewMode === "edit"
          ? (listData.find((r) => r._id === editingId)?.status ?? "Draft")
          : "Pending", // creation always auto-submits; backend ignores this field on create anyway
      Remarks: form.remarks || null,
      CostCenterId: form.costCenterId ? parseInt(form.costCenterId, 10) : null,
      PaymentTermId: form.paymentTermId ? parseInt(form.paymentTermId, 10) : null,
      DocTypeId: docTypeId,
      DocNo: backendNumbered
        ? null
        : form.poNumber || form.docNo || poDocNo || null,
      finYear: selectedFinYear || null,
      // Source tracking
      SourceMRId: sourceMR?.id ?? null,
      SourceMRDocNo: sourceMR?.docNo ?? null,
      SourceMRIds: sourceMRs.map((m) => m.id),
      SourceQTId: sourceQT?.id ?? null,
      SourceQTDocNo: sourceQT?.docNo ?? null,
      SupplierChangeReason: supplierChangeReason.trim() || null,
      SourceWDId: sourceWD?.id ?? null,
      SourceWDDocNo: sourceWD?.docNo ?? null,
      SourceWOId: sourceWO?.id ?? null,
      SourceWODocNo: sourceWO?.docNo ?? null,
      SourceSaleOrderId: null,
      SourceSaleOrderDocNo: null,
      SourceSaleInvoiceId: sourceSaleInvoice?.id ?? null,
      SourceSaleInvoiceDocNo: sourceSaleInvoice?.docNo ?? null,
      POType: (sourceQT
        ? "QPO"
        : sourceMR
          ? "Normal"
          : sourceWD || sourceWO
            ? "WO_PO"
            : "Direct") as "Normal" | "WO_PO" | "Direct" | "QPO",
    };
  };

  // ── CRUD ──────────────────────────────────────────────────────────────────
  const handleSave = async () => {
    // validate() already shows its own specific toast for whichever check
    // failed (missing fields vs. over the MR-pending cap) — don't stack a
    // second, generic one on top.
    if (!validate()) return;
    if (amending && editingId) {
      // An amendment: show what it would do down the chain (and anything that blocks it), then ask for the reason.
      setAmendChecking(true);
      try {
        setAmendPreview(await previewAmendment("purchase-order", editingId, toPayload()));
      } catch (err: any) {
        toast.error(err?.message || "Couldn't check the amendment.");
      } finally {
        setAmendChecking(false);
      }
      return;
    }
    setSaving(true);
    try {
      if (viewMode === "create") {
        const created = await addPurchaseOrder(toPayload());
        await queryClient.invalidateQueries({ queryKey: ["purchase-orders"] });
        queryClient.invalidateQueries({ queryKey: ["item-master"] });
        queryClient.invalidateQueries({ queryKey: ["account-head"] });
        if (created?.PurchaseOrderNo) {
          setForm((p) => ({
            ...p,
            poNumber: created.PurchaseOrderNo,
            docNo: created.PurchaseOrderNo,
          }));
          setPoDocNo(created.PurchaseOrderNo);
        }
        toast.success("Purchase Order created and sent for approval");
        const savedDocTypeId = form.docTypeId ?? poDocTypeId;
        await refreshPoDocNumber(savedDocTypeId);
        setSaved(true);
        setTimeout(() => {
          setSaved(false);
          goToList();
        }, 1200);
      } else if (viewMode === "edit" && editingId) {
        await updatePurchaseOrder(editingId, toPayload());
        await queryClient.invalidateQueries({ queryKey: ["purchase-orders"] });
        queryClient.invalidateQueries({ queryKey: ["item-master"] });
        queryClient.invalidateQueries({ queryKey: ["account-head"] });
        toast.success("Purchase Order updated");
        setSaved(true);
        setTimeout(() => {
          setSaved(false);
          goToList();
        }, 1200);
      }
    } catch (err: any) {
      toast.error(`Couldn't save the purchase order. ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const submitAmendment = async () => {
    if (!editingId) return;
    if (!amendReason.trim()) {
      toast.warning("Give a reason for the amendment.");
      return;
    }
    setAmendSubmitting(true);
    try {
      await raiseAmendment("purchase-order", editingId, toPayload(), amendReason.trim());
      await queryClient.invalidateQueries({ queryKey: ["doc-amendments"] });
      toast.success("Amendment raised — the Purchase Order and its GRNs update once it is approved.");
      setAmendPreview(null);
      goToList();
    } catch (err: any) {
      toast.error(err?.message || "Couldn't raise the amendment.");
    } finally {
      setAmendSubmitting(false);
    }
  };

  /** Opens the form on an approved PO in amendment mode. */
  const goToAmend = async (item: POListItem) => {
    await goToEdit(item);
    setAmending(true);
    setAmendReason("");
    setAmendPreview(null);
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await fetchWithAuth(`/api/purchase-orders/${id}/can-delete`);
      const data = await res.json();
      if (!data.deletable) {
        setDeleteBlockInfo(data);
        return;
      }
      setDeleteConfirmId(id);
    } catch (err: any) {
      toast.error(`Couldn't check whether this purchase order can be deleted. ${err.message}`);
    }
  };

  const confirmDelete = async () => {
    if (!deleteConfirmId) return;
    try {
      await deletePurchaseOrder(deleteConfirmId);
      await queryClient.invalidateQueries({ queryKey: ["purchase-orders"] });
      toast.success("Purchase Order deleted");
    } catch (err: any) {
      toast.error(`Couldn't delete the purchase order. ${err.message}`);
    } finally {
      setDeleteConfirmId(null);
    }
  };

  const handleApprovalSuccess = async (
    recordId?: string,
    action?: "submit" | "approve" | "reject",
  ) => {
    // Optimistically update the cached row status so the UI reflects
    // the change immediately without waiting for the refetch round-trip.
    if (recordId && action) {
      const nextStatus =
        action === "submit"
          ? "Pending"
          : action === "approve"
            ? "Approved"
            : "Rejected";

      queryClient.setQueriesData<any>(
        { queryKey: ["purchase-orders"] },
        (old: any) => {
          if (!old) return old;
          // handle both raw-array and { data: [] } response shapes
          const rows: any[] = Array.isArray(old) ? old : (old?.data ?? []);
          const updated = rows.map((row: any) =>
            String(row.PurchaseOrderID) === recordId
              ? { ...row, Status: nextStatus }
              : row,
          );
          return Array.isArray(old) ? updated : { ...old, data: updated };
        },
      );
    }

    // Small delay to let the server-side cache version bump propagate
    // across workers before the refetch hits Redis.
    await new Promise((r) => setTimeout(r, 400));
    // Then invalidate so the server state syncs in the background.
    await queryClient.invalidateQueries({ queryKey: ["purchase-orders"] });
  };

  // ── Auto-fetch supplier details on supplierId change ────────────────────
  useEffect(() => {
    if (!form.supplierId) {
      setSupplierDetails(null);
      return;
    }
    getSupplierDetails(form.supplierId).then(setSupplierDetails);
  }, [form.supplierId]);

  // ── Auto-fetch company details on companyId change ────────────────────────
  useEffect(() => {
    if (!form.companyId) {
      setCompanyDetails(null);
      return;
    }
    getCompanyDetails(form.companyId).then(setCompanyDetails);
  }, [form.companyId]);

  // ── Auto-fetch project details on projectId change (delivery address) ─────
  useEffect(() => {
    if (!form.projectId) {
      setProjectDetails(null);
      return;
    }
    getCompanyDetails(form.projectId).then(setProjectDetails);
  }, [form.projectId]);

  // ── Print from preview modal ──────────────────────────────────────────────
  // Print uses the shared letterhead layout (see purchaseOrderDocument.ts) —
  // the same document Generate PDF downloads, so the two always match.
  const handlePrintFromPreview = () => {
    if (!viewingPO) return;
    void printPurchaseOrder(viewingPO);
  };

  // Downloads the PO as a .pdf in the shared letterhead layout. `poIn` is
  // whatever triggered this — a grid row (list query, no LineItems) or the
  // already-fully-loaded preview panel (viewingPO, has LineItems/POItems) — so
  // it refetches the full record when LineItems/POItems isn't already present,
  // the same way the Eye/view click does; otherwise Order Items would be
  // silently missing from a PDF generated straight from the grid.
  const handleGeneratePdf = async (poIn: any) => {
    const toastId = toast.loading("Generating PDF...");
    try {
      let po = poIn;
      const id = poIn._id ?? poIn.PurchaseOrderID ?? poIn.purchaseOrderId;
      if (!Array.isArray(poIn.LineItems) && !Array.isArray(poIn.POItems) && id) {
        try {
          po = await getPurchaseOrderById(id);
        } catch {
          // fall back to whatever was passed in — PDF still generates,
          // just without the items.
        }
      }
      const poNumber = po.PurchaseOrderNo ?? po.poNumber ?? "purchase-order";
      await downloadPurchaseOrderPdf(po, `${String(poNumber).replace(/[^\w-]+/g, "_")}.pdf`);
      toast.success("PDF downloaded", { id: toastId });
    } catch {
      toast.error("Couldn't generate PDF", { id: toastId });
    }
  };

  // ── Auto-fetch details for preview pop-out ────────────────────────────────
  useEffect(() => {
    if (!viewingPO) {
      setViewingPOSupplier(null);
      setViewingPOCompany(null);
      setViewingPOProject(null);
      return;
    }
    const suppId = viewingPO.SupplierID ?? viewingPO.supplierId;
    const compId = viewingPO.CompanyID ?? viewingPO.companyId;
    const projId = viewingPO.ProjectID ?? viewingPO.projectId;
    if (suppId)
      getSupplierDetails(suppId)
        .then(setViewingPOSupplier)
        .catch(() => {});
    if (compId)
      getCompanyDetails(compId)
        .then(setViewingPOCompany)
        .catch(() => {});
    if (projId)
      getCompanyDetails(projId)
        .then(setViewingPOProject)
        .catch(() => {});
  }, [viewingPO]);

  // ── Navigation ────────────────────────────────────────────────────────────
  const goToList = () => {
    openedExistingRef.current = false;
    setViewMode("list");
    setEditingId(null);
    setAmending(false);
    setAmendPreview(null);
    setAmendReason("");
    setForm(EMPTY_FORM());
    setLineItems([EMPTY_LINE()]);
    setSelectedTCs([]);
    setErrors({});
    setSourceMR(null);
    setSourceWD(null);
    setSourceWO(null);
    setSourceSaleInvoice(null);
    setSaleInvoiceInput("");
    setSupplierDetails(null);
    setCompanyDetails(null);
    setProjectDetails(null);
    setMrDropdownValue("");
    setMrDropdownError(null);
  };

  const goToCreate = () => {
    setForm(EMPTY_FORM());
    setLineItems([EMPTY_LINE()]);
    setSelectedTCs([]);
    setErrors({});
    setSourceMR(null);
    setSourceWD(null);
    setSourceWO(null);
    setSourceSaleInvoice(null);
    setSaleInvoiceInput("");
    setSupplierDetails(null);
    setCompanyDetails(null);
    setMrDropdownValue("");
    setMrDropdownError(null);
    setSupplierChangeReason("");
    setOriginalSupplierId(null);
    setViewMode("create");
  };

  const goToEdit = async (item: POListItem) => {
    openedExistingRef.current = true;
    // Always fetch the full PO — list rows don't include POItems or DocTypeId
    let raw: any =
      dbItems.find((d) => String(d.PurchaseOrderID) === item._id) ?? {};
    try {
      const full = await getPurchaseOrderById(item._id);
      if (full) raw = full;
    } catch {
      // fall back to list-row data
    }

    const supplier = suppliers.find(
      (s) =>
        s.id === String(raw.SupplierID ?? "") || s.name === item.supplierName,
    );
    const company = companies.find(
      (c) =>
        c.id === String(raw.CompanyId ?? "") || c.name === item.companyName,
    );
    const project = allProjects.find(
      (p) =>
        p.id === String(raw.ProjectId ?? "") || p.name === item.projectName,
    );

    const docTypeId: number | null = raw.DocTypeId ?? null;
    const docNo: string = raw.DocNo ?? raw.PurchaseOrderNo ?? "";

    // Restore doc type + doc number state so DocNumberPreview renders correctly
    setPoDocTypeId(docTypeId);
    setPoDocNo(docNo);

    setSupplierChangeReason(raw.SupplierChangeReason ?? "");
    setOriginalSupplierId(supplier?.id ?? String(raw.SupplierID ?? ""));
    setForm({
      poNumber: raw.PurchaseOrderNo ?? "",
      poDate: raw.PODate ? raw.PODate.slice(0, 10) : "",
      expectedDate: raw.ExpectedDeliveryDate
        ? raw.ExpectedDeliveryDate.slice(0, 10)
        : "",
      supplierId: supplier?.id ?? String(raw.SupplierID ?? ""),
      companyId: company?.id ?? String(raw.CompanyId ?? ""),
      projectId: project?.id ?? String(raw.ProjectId ?? ""),
      paymentTerms: raw.PaymentTerms ?? "",
      remarks: raw.Remarks ?? "",
      docTypeId,
      docNo,
      status: raw.Status ?? "Draft",
      costCenterId: String(raw.CostCenterId ?? ""),
      paymentTermId: String(raw.PaymentTermId ?? ""),
    });

    // Restore line items from POItems (full record) or legacy fields
    const poItems: any[] = Array.isArray(raw.POItems)
      ? raw.POItems
      : Array.isArray(raw.LineItems)
        ? raw.LineItems
        : [];

    // Snapshot items at call time — avoids stale closure issues
    const itemsSnapshot = items;
    // A non-GST (Unregistered) supplier can't charge GST, whatever the item is tagged with. Decided from the PO's own record,
    // because a PO opened straight from a link has no supplier details loaded yet.
    const supplierChargesNoGst = raw.SupplierGstType === "Unregistered" || (!raw.SupplierGstType && raw.SupplierGst !== undefined && !String(raw.SupplierGst ?? "").trim());

    if (poItems.length > 0) {
      setLineItems(
        poItems.map((pi: any) => {
          const qty = Number(pi.quantity ?? pi.Quantity ?? 0);
          const rate = Number(pi.rate ?? pi.Rate ?? 0);
          const storedTax = pi.tax ?? pi.Tax ?? pi.TaxPct;
          const totalTaxRate = Number(storedTax ?? 0);

          // Priority 1: use stored split fields (saved by toPayload)
          const storedCgst = Number(pi.cgstRate ?? 0);
          const storedSgst = Number(pi.sgstRate ?? 0);
          const storedIgst = Number(pi.igstRate ?? 0);

          let resolvedCgst = 0,
            resolvedSgst = 0,
            resolvedIgst = 0;

          if (supplierChargesNoGst || (storedTax != null && totalTaxRate === 0)) {
            // No GST on this PO, as saved: the item master's rate must not be added back on top of it.
          } else if (storedCgst > 0 || storedSgst > 0) {
            resolvedCgst = storedCgst;
            resolvedSgst = storedSgst;
          } else if (storedIgst > 0) {
            resolvedIgst = storedIgst;
          } else {
            // Priority 2: legacy record — derive from item master
            const itemId = String(pi.itemId ?? pi.ItemId ?? "");
            const masterItem = itemId
              ? itemsSnapshot.find((it) => String(it.id) === itemId)
              : null;
            if (masterItem) {
              const mc = Number(masterItem.cgst ?? 0);
              const ms = Number(masterItem.sgst ?? 0);
              const mi = Number(masterItem.igst ?? 0);
              if (mc > 0 || ms > 0) {
                resolvedCgst = mc;
                resolvedSgst = ms;
              } else {
                resolvedIgst = mi;
              }
            } else {
              resolvedIgst = totalTaxRate;
            }
          }

          const gstRate =
            resolvedCgst > 0 || resolvedSgst > 0
              ? resolvedCgst + resolvedSgst
              : resolvedIgst;
          const taxAmount = (qty * rate * gstRate) / 100;
          const unitStr = (pi.unit ?? pi.UomName ?? "").trim().toLowerCase();
          const uomMatch = uoms.find(
            (u) =>
              u.code.toLowerCase() === unitStr ||
              u.name.toLowerCase() === unitStr,
          );
          return {
            id: uid(),
            itemId: pi.itemId ?? pi.ItemId ?? "",
            itemName: pi.itemDescription ?? pi.ItemName ?? pi.Description ?? "",
            itemDescription: pi.description ?? pi.ItemDescription ?? "",
            quantity: qty,
            uomId: uomMatch?.id ?? null,
            unit: uomMatch?.name ?? pi.unit ?? pi.UomName ?? "",
            rate,
            cgstRate: resolvedCgst,
            sgstRate: resolvedSgst,
            igstRate: resolvedIgst,
            gstRate,
            taxAmount,
            amount: qty * rate + taxAmount,
            costCenterId: pi.costCenterId ? String(pi.costCenterId) : (pi.CostCenterId ? String(pi.CostCenterId) : ""),
            // Kept so saving an edit doesn't cut the line off from its Material Request(s).
            mrItemId: pi.mrItemId ?? pi.MRItemId ?? null,
            mrSources: Array.isArray(pi.mrSources) && pi.mrSources.length ? pi.mrSources : undefined,
          };
        }),
      );
    } else {
      const qty = Number(raw.Quantity ?? 0);
      const rate = Number(raw.Rate ?? 0);
      setLineItems([
        {
          id: uid(),
          itemId: "",
          itemName: raw.ItemDescription ?? "",
          itemDescription: "",
          quantity: qty,
          uomId: null,
          unit: raw.Unit ?? "",
          rate,
          cgstRate: 0,
          sgstRate: 0,
          igstRate: 0,
          gstRate: 0,
          taxAmount: 0,
          amount: qty * rate,
        },
      ]);
    }

    setEditingId(item._id);
    setSelectedTCs([]);
    setViewMode("edit");
    // Explicitly fetch details here too, so view mode always has fresh data
    // regardless of whether supplierId/companyId changed from prior state.
    const resolvedSupplierId = supplier?.id ?? String(raw.SupplierID ?? "");
    const resolvedCompanyId = company?.id ?? String(raw.CompanyId ?? "");
    const resolvedProjectId = project?.id ?? String(raw.ProjectId ?? "");
    if (resolvedSupplierId)
      getSupplierDetails(resolvedSupplierId).then(setSupplierDetails);
    else setSupplierDetails(null);
    if (resolvedCompanyId)
      getCompanyDetails(resolvedCompanyId).then(setCompanyDetails);
    else setCompanyDetails(null);
    if (resolvedProjectId)
      getCompanyDetails(resolvedProjectId).then(setProjectDetails);
    else setProjectDetails(null);
  };

  const goToView = async (item: POListItem) => {
    await goToEdit(item);
    setViewMode("view");
  };

  // Deep-link support — Linked Documents panels navigate here as
  // /material/purchase-order?view=<PurchaseOrderID> to open this exact PO.
  useEffect(() => {
    const viewId = searchParams.get("view");
    if (!viewId) return;
    goToView({ _id: viewId } as POListItem);
    searchParams.delete("view");
    setSearchParams(searchParams, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.get("view")]);

  // ── Import/Export handlers ────────────────────────────────────────────────────
  const handleDownloadTemplate = () => {
    exportToCsv([], PO_TEMPLATE_COLUMNS, "purchase-order-template");
  };
  const handleImportClick = () => {
    importFileInputRef.current?.click();
  };
  const handleImportFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setImporting(true);
    try {
      const text = await file.text();
      const rows = parseCsv(text);
      if (!rows.length) {
        toast.warning("This file has no rows. Fill in the template and import it again.");
        return;
      }
      toast.info(`${rows.length} rows read, but importing purchase orders from a file isn't available yet. Enter them on the form for now.`);
    } catch (err: any) {
      toast.error(err?.message || "Couldn't parse the CSV.");
    } finally {
      setImporting(false);
    }
  };


  const isReadOnly = viewMode === "view";

  // The base rate each item was last ordered at from this supplier (any earlier PO, direct or MR-tagged) — shown
  // beside the line's rate so a changed price is noticed. Keyed by item id.
  const lastRateItemIds = useMemo(
    () => [...new Set(lineItems.map((l) => l.itemId).filter(Boolean))].sort(),
    [lineItems],
  );
  const { data: lastRates = {} } = useQuery<Record<string, LastRate>>({
    queryKey: ["po-last-rates", form.supplierId, lastRateItemIds.join(","), editingId],
    enabled: !!form.supplierId && lastRateItemIds.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const qs = new URLSearchParams({ supplierId: String(form.supplierId), itemIds: lastRateItemIds.join(",") });
      if (editingId) qs.set("excludeId", String(editingId));
      const r = await fetchWithAuth(`/api/purchase-orders/last-rates?${qs}`);
      if (!r.ok) return {};
      const rows: LastRate[] = await r.json().catch(() => []);
      return Object.fromEntries(rows.map((x) => [String(x.ItemId).toLowerCase(), x]));
    },
  });

  // The MR's quotation(s) whose L1 supplier isn't the one chosen — asks for a reason (POHeaderDetails).
  const l1MrIds = [...new Set([sourceMR?.id, ...sourceMRs.map((x) => x.id)].filter((x): x is number => x != null))];
  const l1CheckOn =
    (viewMode === "create" || viewMode === "edit") &&
    !!form.supplierId &&
    (viewMode === "create" ? l1MrIds.length > 0 || !!sourceQT : form.supplierId !== originalSupplierId);
  const { data: l1Deviations = [] } = useQuery<L1Deviation[]>({
    queryKey: ["po-l1-check", form.supplierId, l1MrIds.join(","), sourceQT?.id ?? null, viewMode === "edit" ? editingId : null],
    enabled: l1CheckOn,
    staleTime: 30_000,
    queryFn: async () => {
      const qs = new URLSearchParams({ supplierId: String(form.supplierId), mrIds: l1MrIds.join(",") });
      if (sourceQT) qs.set("qtId", String(sourceQT.id));
      if (viewMode === "edit" && editingId) qs.set("excludeId", String(editingId));
      const r = await fetchWithAuth(`/api/purchase-orders/l1-check?${qs}`);
      if (!r.ok) return [];
      return r.json().catch(() => []);
    },
  });
  const supplierDeviations = l1CheckOn ? l1Deviations : [];

  // Opened from the Material dashboard: back to that list once the record is closed.
  useReturnAfterView(viewMode !== "list");

  // The list (search, approval trails, project groups, columns) — after the handlers its row actions call.
  const { filteredList, poApprovalTrails, poApprovalTrailsLoading, groupedByProject, poColumns } = usePOListView({
    listData,
    searchQuery,
    rights,
    goToEdit,
    goToAmend,
    handleDelete,
    handleApprovalSuccess,
    handleGeneratePdf,
    setViewingPO,
    setViewingTab,
  });

  return {
    supplierDeviations,
    supplierChangeReason,
    setSupplierChangeReason,
    lastRates,
    importFileInputRef,
    importing,
    setImporting,
    rights,
    queryClient,
    location,
    navigate,
    searchParams,
    setSearchParams,
    finYears,
    mrPrefill,
    wdPrefill,
    woPrefill,
    qtPrefill,
    viewMode,
    setViewMode,
    editingId,
    setEditingId,
    viewingPO,
    setViewingPO,
    viewingPOSupplier,
    setViewingPOSupplier,
    viewingPOCompany,
    setViewingPOCompany,
    viewingPOProject,
    setViewingPOProject,
    viewingTab,
    setViewingTab,
    currentUser,
    page,
    setPage,
    limit,
    poTypeFilter,
    setPoTypeFilter,
    collapsedProjectGroups,
    setCollapsedProjectGroups,
    projectFilter,
    itemFilter,
    setItemFilter,
    setProjectFilter,
    poDocTypeId,
    setPoDocTypeId,
    poDocTypeIdRef,
    poDocNo,
    setPoDocNo,
    setPoFormPatchKey,
    setDocRefreshTrigger,
    poDocTypes,
    setPoDocTypes,
    poDocTypesLoading,
    setPoDocTypesLoading,
    activeFinYear,
    finYearOptions,
    selectedFinYear,
    setSelectedFinYear,
    form,
    setForm,
    lineItems,
    setLineItems,
    errors,
    setErrors,
    saving,
    setSaving,
    saved,
    setSaved,
    deleteBlockInfo,
    setDeleteBlockInfo,
    deleteConfirmId,
    setDeleteConfirmId,
    searchQuery,
    setSearchQuery,
    selectedTCs,
    setSelectedTCs,
    tcDropdownOpen,
    setTcDropdownOpen,
    sourceMR,
    setSourceMR,
    sourceMRs,
    addableMRs,
    moreMRsLoading,
    addMrValue,
    addMrLoading,
    addMR,
    removeMR,
    sourceQT,
    setSourceQT,
    mrDropdownValue,
    setMrDropdownValue,
    mrDropdownLoading,
    setMrDropdownLoading,
    mrDropdownError,
    setMrDropdownError,
    mrFilterCompanyId,
    setMrFilterCompanyId,
    mrFilterProjectId,
    setMrFilterProjectId,
    sourceWD,
    setSourceWD,
    sourceWO,
    setSourceWO,
    sourceSaleInvoice,
    setSourceSaleInvoice,
    saleInvoiceInput,
    setSaleInvoiceInput,
    supplierDetails,
    setSupplierDetails,
    companyDetails,
    setCompanyDetails,
    normalizeState,
    isIntraState,
    supplierIsGstRegistered,
    projectDetails,
    setProjectDetails,
    approvedMRs,
    approvedMRsLoading,
    dbData,
    isLoading,
    suppliersRaw,
    companiesRaw,
    projectsRaw,
    uomsRaw,
    itemUomAlternates,
    itemsRaw,
    itemsGstRaw,
    tcRaw,
    enterprisesRaw,
    paymentTerms,
    suppliers,
    companies,
    allProjects,
    filteredMRProjects,
    filteredFormProjects,
    uoms,
    itemsGstById,
    items,
    itemTypesInCart,
    hasMixedItemTypes,
    maxDaysOfSupply,
    minExpectedDate,
    availableSupplyDays,
    selectedItemIds,
    pickableItems,
    tcRecords,
    enterpriseLogo,
    activeLogo,
    handlePrint,
    dbItems,
    totalPages,
    totalRecords,
    listData,
    applyMRPrefill,
    handleMRDropdownSelect,
    filteredList,
    poApprovalTrails,
    poApprovalTrailsLoading,
    groupedByProject,
    poColumns,
    subtotal,
    totalCgst,
    totalSgst,
    totalIgst,
    totalTax,
    grandTotal,
    poChainStatus,
    poChainLoading,
    applyPoDocNumber,
    refreshPoDocNumber,
    updateLine,
    addLine,
    removeLine,
    handleItemSelect,
    setField,
    validate,
    toPayload,
    handleSave,
    amending,
    amendPreview,
    setAmendPreview,
    amendChecking,
    amendReason,
    setAmendReason,
    amendSubmitting,
    submitAmendment,
    goToAmend,
    handleDelete,
    confirmDelete,
    handleApprovalSuccess,
    handlePrintFromPreview,
    handleGeneratePdf,
    goToList,
    goToCreate,
    goToEdit,
    goToView,
    handleDownloadTemplate,
    handleImportClick,
    handleImportFileChange,
    isReadOnly,
  };
}

export type POState = ReturnType<typeof usePurchaseOrder>;
