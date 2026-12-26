import React, { useState, useMemo, useCallback } from "react";
import { SheetShell, SheetMark } from "@/components/sheet/Sheet";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { getList, addRecord, updateRecord, deleteRecord } from "@/api/accountHeadApi";
import { getAccountGroups } from "@/api/accountApi";
import { getItems, type DbItem } from "@/api/itemMasterApi";
import type { MultiSelectOption } from "@/components/ui/MultiSelectDropdown";
import { usePageRights } from "@/hooks/usePageRights";
import { useDraftForm, preventEnterSubmit } from "@/hooks/useDraftForm";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { Check, Plus, RotateCcw, Download, Upload, Loader2 } from "lucide-react";
import { naturalCompare } from "@/lib/utils";
import {
  EMPTY_FORM, KEY, LIST_TYPES, RULE, SUPPLIER_CATEGORIES,
  lheadTypeForVendorType, vendorTypeFromCategory, type VendorType,
} from "./supplierMaster/constants";
import type { AccountGroup, FormErrors, Supplier, SupplierForm } from "./supplierMaster/types";
import { buildPayload, formFromSupplier, printSupplierCard, supplierFromRow } from "./supplierMaster/formHelpers";
import { buildSupplierColumns } from "./supplierMaster/columns";
import { useSupplierImport } from "./supplierMaster/useSupplierImport";
import { SupplierFigures } from "./supplierMaster/components/SupplierFigures";
import { BasicInfoSection } from "./supplierMaster/components/BasicInfoSection";
import { ContactSection } from "./supplierMaster/components/ContactSection";
import { GstTaxSection } from "./supplierMaster/components/GstTaxSection";
import { BankSection } from "./supplierMaster/components/BankSection";
import { ItemsSuppliedSection } from "./supplierMaster/components/ItemsSuppliedSection";
import { PortalLoginSection } from "./supplierMaster/components/PortalLoginSection";
import { StatusTdsSection } from "./supplierMaster/components/StatusTdsSection";
import { SupplierListCard, type SupplierFilters } from "./supplierMaster/components/SupplierListCard";
import { ImportResultsDialog } from "./supplierMaster/components/ImportResultsDialog";
import { SupplierViewDrawer } from "./supplierMaster/components/SupplierViewDrawer";

// Vendor Master: suppliers, vendors, landlords and consultants (account heads of type S/V). The page keeps the
// state, data and saving; its sections, list, dialogs, columns and CSV import live in ./supplierMaster.
const SupplierMaster: React.FC = () => {
  const qc = useQueryClient();
  const rights = usePageRights("supplier-master");

  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useDraftForm<SupplierForm>("supplier-master", EMPTY_FORM, {
    skip: editingId !== null,
  });
  const [errors, setErrors] = useState<FormErrors>({});
  const [deleteConfirm, setDeleteConfirm] = useState<number | null>(null);
  const [viewRecord, setViewRecord] = useState<Supplier | null>(null);

  // Vendor Type — derived from (and written back into) supplierCategory;
  // see vendorTypeFromCategory's comment. Drives the form's dynamic
  // heading and whether the Category sub-field is active.
  const vendorType = vendorTypeFromCategory(form.supplierCategory);
  const handleTypeChange = (next: VendorType) => {
    setForm((p) => ({
      ...p,
      supplierCategory:
        next === "Supplier"
          ? // Switching TO Supplier keeps an already-valid Goods/Services/
            // Both pick; otherwise stores the "Supplier" placeholder so
            // vendorTypeFromCategory still resolves back to "Supplier" on
            // the next render (an empty string would resolve to "" and the
            // Type dropdown would appear to revert/do nothing).
            ((SUPPLIER_CATEGORIES as readonly string[]).includes(p.supplierCategory)
              ? p.supplierCategory
              : "Supplier")
          : next, // "Vendor" / "Landlord" / "Consultant" — the Type IS the stored value
      isTdsApplicable: next === "Supplier" ? p.isTdsApplicable : false,
      // Switching away from Supplier hides the login-password field — clear
      // any half-typed value so it can't linger in state and get submitted
      // if the user switches back and forth before saving.
      SupplierPassword: next === "Supplier" ? p.SupplierPassword : "",
    }));
  };

  const [filters, setFilters] = useState<SupplierFilters>({ search: "", category: "", status: "", itemId: "" });

  // ── Remote data ────────────────────────────────────────────────────────────
  const { data: rawData, isLoading, isError } = useQuery({
    queryKey: ["account-head", LIST_TYPES],
    queryFn: () => getList(LIST_TYPES),
    staleTime: 5 * 60 * 1000,
  });

  const { data: groupsData } = useQuery({
    queryKey: ["account-groups"],
    queryFn: getAccountGroups,
    staleTime: 10 * 60 * 1000,
  });

  const { data: itemsData } = useQuery({
    queryKey: ["item-master"],
    queryFn: getItems,
    staleTime: 5 * 60 * 1000,
  });

  const itemOptions: MultiSelectOption[] = useMemo(() => {
    if (!Array.isArray(itemsData)) return [];
    const selectedSet = new Set(
      (form.suppliedItemIds ?? []).map((id) => String(id).toLowerCase()),
    );
    return (itemsData as DbItem[])
      .filter((item) => item.M_IsActive !== false || selectedSet.has(item.M_Id.toLowerCase()))
      .map((item) => ({
        id: item.M_Id,
        label: item.M_Name,
        hint: [item.M_code, item.M_UOM].filter(Boolean).join(" · ") || null,
        group: item.ParentGroupName || null,
      }))
      .sort((a, b) => naturalCompare(a.label, b.label));
  }, [itemsData, form.suppliedItemIds]);

  const accountGroups: AccountGroup[] = useMemo(() => {
    if (!Array.isArray(groupsData)) return [];
    return (groupsData as any[])
      .filter((item) => item.AGId != null && item.Name)
      .map((item) => ({
        _id: String(item.AGId),
        name: item.Name as string,
        code: item.Code || "",
        parentId: item.ParentGroupId ? String(item.ParentGroupId) : null,
      }));
  }, [groupsData]);

  const suppliers: Supplier[] = useMemo(
    () => (Array.isArray(rawData) ? rawData.map(supplierFromRow) : []),
    [rawData],
  );

  // ── Mutations ──────────────────────────────────────────────────────────────
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["account-head", LIST_TYPES] });
    qc.invalidateQueries({ queryKey: ["item-master"] });
    qc.invalidateQueries({ queryKey: ["suppliers-for-item-master"] });
  };

  const createMut = useMutation({
    mutationFn: (f: SupplierForm) =>
      addRecord(
        buildPayload(f),
        lheadTypeForVendorType(vendorTypeFromCategory(f.supplierCategory)),
      ),
    onSuccess: (res: {
      SupplierLoginEmail?: string;
      SupplierPasswordDefaulted?: boolean;
      SupplierDefaultPassword?: string;
    }) => {
      const passwordNote = res?.SupplierPasswordDefaulted
        ? ` — password defaulted to "${res.SupplierDefaultPassword}"`
        : "";
      toast.success(
        res?.SupplierLoginEmail
          ? `Vendor created — login email: ${res.SupplierLoginEmail}${passwordNote}`
          : "Vendor created",
      );
      invalidate();
      resetForm();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, data }: { id: number; data: SupplierForm }) =>
      updateRecord(
        id,
        buildPayload(data),
        lheadTypeForVendorType(vendorTypeFromCategory(data.supplierCategory)),
      ),
    onSuccess: () => {
      toast.success("Vendor updated");
      invalidate();
      resetForm();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) => deleteRecord(id),
    onSuccess: () => {
      toast.success("Vendor deleted");
      invalidate();
      setDeleteConfirm(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const saving = createMut.isPending || updateMut.isPending;

  const importer = useSupplierImport(accountGroups, invalidate);

  const isDirty = Object.keys(form).some(
    (k) =>
      String((form as any)[k] ?? "") !==
      String((EMPTY_FORM as any)[k] ?? ""),
  );
  const canSave =
    form.LHeadName.trim() !== "" &&
    form.LHeadPan.trim() !== "" &&
    (form.LGSTType !== "Registered" || form.LGST.trim() !== "") &&
    // Password is optional — left blank on create, the backend defaults the
    // login to "123456" (changeable later from this form); on edit, blank
    // keeps the supplier's existing login credentials unchanged. Only
    // blocks save when something was typed but it's too short.
    (form.SupplierPassword.trim() === "" || form.SupplierPassword.trim().length >= 6);

  const startEdit = (s: Supplier) => {
    setEditingId(s.LHeadId);
    setForm(formFromSupplier(s));
    setErrors({});
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const resetForm = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setErrors({});
  };

  const handleSave = () => {
    const e: Partial<Record<keyof SupplierForm, boolean>> = {};
    if (!form.LHeadName.trim()) e.LHeadName = true;
    if (!vendorType) e.supplierCategory = true;
    if (
      vendorType === "Supplier" &&
      !(SUPPLIER_CATEGORIES as readonly string[]).includes(form.supplierCategory)
    )
      e.supplierCategory = true;
    if (!form.LHeadPan.trim() && form.LHeadPan !== "PANNOTAVBL") e.LHeadPan = true;
    if (!form.LGSTType) e.LGSTType = true;
    if (form.LGSTType === "Registered" && !form.LGST.trim()) e.LGST = true;
    // Optional on both create (defaults to "123456" server-side) and edit
    // (blank keeps the current password) — only flagged when typed but short.
    if (form.SupplierPassword.trim() !== "" && form.SupplierPassword.trim().length < 6)
      e.SupplierPassword = true;
    if (Object.keys(e).length) {
      setErrors(e);
      return;
    }
    if (editingId !== null) {
      updateMut.mutate({ id: editingId, data: form });
    } else {
      createMut.mutate(form);
    }
  };

  const handlePrint = useCallback((s: Supplier) => printSupplierCard(s, accountGroups), [accountGroups]);

  // ── Columns ────────────────────────────────────────────────────────────────
  const columns = useMemo(() => {
    const loginUrl = `${window.location.origin}/supplier-login`;
    const handleWhatsApp = (s: Supplier) => {
      const phone = (s.LHeadPhone ?? "").replace(/\D/g, "");
      if (!phone) return;
      const loginEmail = s.SupplierLoginEmail ?? "";
      const credLines = loginEmail ? `\n\nLogin Email: ${loginEmail}` : "";
      const waText = encodeURIComponent(
        `Hello,\n\nYou can access the supplier portal using the link below:\n${loginUrl}${credLines}\n\nFor login, use your registered email and password.`
      );
      const waUrl = `https://wa.me/${phone.startsWith("91") ? phone : `91${phone}`}?text=${waText}`;
      window.open(waUrl, "_blank", "noopener,noreferrer");
    };
    return buildSupplierColumns(
      editingId,
      deleteConfirm,
      setDeleteConfirm,
      startEdit,
      deleteMut,
      setViewRecord,
      handlePrint,
      handleWhatsApp,
      rights.canEdit,
      rights.canDelete,
      rights.canPrint,
    );
  },
    [editingId, deleteConfirm, startEdit, handlePrint, rights.canEdit, rights.canDelete, rights.canPrint],
  );

  // ── Filtered list (sorted by name) ─────────────────────────────────────────
  const filtered = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    const list = suppliers.filter((s) => {
      const matchSearch =
        !q ||
        s.LHeadName?.toLowerCase().includes(q) ||
        (s.LHeadPhone ?? "").toLowerCase().includes(q) ||
        (s.LGST ?? "").toLowerCase().includes(q) ||
        (s.LHeadContactPerson ?? "").toLowerCase().includes(q) ||
        (s.SuppliedItems ?? []).some(
          (i) =>
            i.ItemName.toLowerCase().includes(q) ||
            (i.ItemCode ?? "").toLowerCase().includes(q),
        );
      const matchCat = !filters.category || s.supplierCategory === filters.category;
      const matchStatus =
        !filters.status ||
        (filters.status === "active" ? s.LHeadStatus : !s.LHeadStatus);
      const matchItem =
        !filters.itemId ||
        (s.SuppliedItems ?? []).some(
          (i) => i.ItemId.toLowerCase() === filters.itemId.toLowerCase(),
        );
      return matchSearch && matchCat && matchStatus && matchItem;
    });
    return [...list].sort((a, b) => naturalCompare(a.LHeadName ?? "", b.LHeadName ?? ""));
  }, [suppliers, filters]);

  const section = { form, setForm, errors, setErrors };

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <>
      <Breadcrumbs items={["Masters", "Vendor Master"]} />

      <SheetShell
        eyebrow="CivilierERP · Masters"
        title="Vendors"
        subtitle="Suppliers, vendors and landlords the business pays: their contact, tax and bank particulars."
        action={
          <div className="flex items-center gap-2 flex-wrap">
            <input
              ref={importer.importFileInputRef}
              type="file"
              accept=".csv"
              onChange={importer.handleImportFileChange}
              className="hidden"
            />
            <button
              onClick={importer.handleDownloadTemplate}
              title="Download a blank CSV with all vendor fields"
              className={`${KEY} px-3 py-2 border border-foreground text-foreground hover:bg-primary/10`}
            >
              <Download size={13} />
              <span className="hidden sm:inline">Template</span>
            </button>
            <button
              onClick={importer.handleImportClick}
              disabled={importer.importing}
              title="Import vendors from a filled-in CSV"
              className={`${KEY} px-3 py-2 border border-foreground bg-foreground text-card`}
            >
              {importer.importing ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
              <span className="hidden sm:inline">{importer.importing ? "Importing…" : "Import CSV"}</span>
            </button>
          </div>
        }
      >
        <SupplierFigures suppliers={suppliers} />

        {/* ── Form ── */}
        <div className="bg-card relative" onKeyDown={preventEnterSubmit} style={{ border: RULE, zIndex: 10 }}>
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3" style={{ borderBottom: RULE }}>
            <h2 className="font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground">
              {editingId ? `Edit ${(vendorType || "Vendor").toLowerCase()}` : `Add ${(vendorType || "Vendor").toLowerCase()}`}
            </h2>
            <p className="text-[0.6875rem] text-muted-foreground">
              Fields marked <span className="text-destructive">*</span> are required
            </p>
          </div>

          <div className="px-4 py-5 space-y-7">
            <BasicInfoSection {...section} vendorType={vendorType} onTypeChange={handleTypeChange} />
            <ContactSection {...section} />
            <GstTaxSection {...section} />
            <BankSection {...section} />
            {vendorType !== "Landlord" && <ItemsSuppliedSection {...section} itemOptions={itemOptions} />}
            {/* Supplier only: a Vendor or Landlord never gets portal credentials, so the section isn't there at all. */}
            {vendorType === "Supplier" && (
              <PortalLoginSection
                {...section}
                editingId={editingId}
                loginEmail={editingId ? suppliers.find((s) => s.LHeadId === editingId)?.SupplierLoginEmail ?? null : null}
              />
            )}
            <StatusTdsSection {...section} />
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-4 py-3" style={{ borderTop: RULE }}>
            <div className="hidden sm:block">
              {canSave ? <SheetMark text="Ready to save" tone="done" /> : <span className="text-[0.6875rem] text-muted-foreground">Fill in the required fields to save</span>}
            </div>
            <div className="flex items-center gap-2 sm:ml-auto">
              <button
                onClick={resetForm}
                disabled={!isDirty && !editingId}
                className={`${KEY} flex-1 sm:flex-none h-9 px-4 border border-foreground text-foreground hover:bg-primary/10`}
              >
                <RotateCcw size={12} />
                {editingId ? "Cancel" : "Reset"}
              </button>
              <button
                onClick={handleSave}
                disabled={saving || !canSave}
                className={`${KEY} flex-1 sm:flex-none h-9 px-5 bg-foreground text-card border border-foreground whitespace-nowrap`}
              >
                {saving ? (
                  <span className="w-3.5 h-3.5 border-2 border-card/30 border-t-card rounded-full animate-spin" />
                ) : editingId ? (
                  <Check size={13} />
                ) : (
                  <Plus size={13} />
                )}
                {saving
                  ? "Saving…"
                  : editingId
                    ? `Update ${(vendorType || "Vendor").toLowerCase()}`
                    : `Save ${(vendorType || "Vendor").toLowerCase()}`}
              </button>
            </div>
          </div>
        </div>

        <SupplierListCard
          suppliers={suppliers}
          filtered={filtered}
          columns={columns}
          itemOptions={itemOptions}
          filters={filters}
          setFilters={setFilters}
          isLoading={isLoading}
          isError={isError}
          editingId={editingId}
        />
      </SheetShell>

      <ImportResultsDialog importResults={importer.importResults} onClose={() => importer.setImportResults(null)} />

      {viewRecord && (
        <SupplierViewDrawer
          viewRecord={viewRecord}
          accountGroups={accountGroups}
          canPrint={rights.canPrint}
          canEdit={rights.canEdit}
          onClose={() => setViewRecord(null)}
          onPrint={handlePrint}
          onEdit={(s) => { startEdit(s); setViewRecord(null); }}
        />
      )}
    </>
  );
};

export default SupplierMaster;
