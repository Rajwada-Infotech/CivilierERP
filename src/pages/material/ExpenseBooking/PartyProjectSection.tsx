// Invoice form, Booking Information → Party & Project: year, company, project, payable party, PO filter.
// Moved out of MaterialExpenseBooking.tsx as it was.
import React from "react";
import { useFinYear } from "@/contexts/FinYearContext";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CalendarDays, User, Building2, FolderKanban, SlidersHorizontal, ShoppingCart } from "lucide-react";
import type { ExpenseRecord } from "./types";
import { selectTriggerCls } from "./constants";
import { PayablePartyCombobox, type PayablePartyGroup } from "./PayablePartyCombobox";
import type { CompanyOption, ProjectOption, POItem, TodItem, SourceKind, SelectedDoc } from "./types";

export interface PartyProjectSectionProps {
  form: Omit<ExpenseRecord, "id">;
  set: <K extends keyof Omit<ExpenseRecord, "id">>(field: K, value: Omit<ExpenseRecord, "id">[K]) => void;
  setForm: React.Dispatch<React.SetStateAction<Omit<ExpenseRecord, "id">>>;
  activeFinYears: ReturnType<typeof useFinYear>["finYears"];
  allPOList: POItem[];
  companyOptions: CompanyOption[];
  effectiveSourceKind: SourceKind | null;
  effectiveVendorLabel: string | undefined;
  filterPOId: number | null;
  setFilterPOId: React.Dispatch<React.SetStateAction<number | null>>;
  filteredAllPOs: POItem[];
  filteredProjectOptions: ProjectOption[];
  loadingAllPOs: boolean;
  payablePartyGroups: PayablePartyGroup[];
  paymentTermOptions: { Id: number; TermName: string; CreditDays: number | null }[];
  projectOptions: ProjectOption[];
  selectedDoc: SelectedDoc | null;
  selectedTod: TodItem | null;
  supplierHeads: { id: number; label: string; paymentTerms: string | null }[];
  supplierSelectValue: string;
  vendorLabel: string;
}

export function PartyProjectSection({ form, set, setForm, activeFinYears, allPOList, companyOptions, effectiveSourceKind, effectiveVendorLabel, filterPOId, setFilterPOId, filteredAllPOs, filteredProjectOptions, loadingAllPOs, payablePartyGroups, paymentTermOptions, projectOptions, selectedDoc, selectedTod, supplierHeads, supplierSelectValue, vendorLabel }: PartyProjectSectionProps) {
  return (
    <>
    {/* ── Sub-section: Party & Project ── */}
    <div className="rounded-xl border border-border bg-muted/10 p-4 space-y-3">
      <div className="flex items-center gap-2">
        <div className="w-6 h-6 rounded-md bg-muted/60 flex items-center justify-center shrink-0">
          <SlidersHorizontal size={12} className="text-foreground" />
        </div>
        <p className="font-heading text-[0.625rem] uppercase tracking-[0.12em] font-semibold text-foreground">
          Party &amp; Project
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="space-y-1.5">
          <p className="flex items-center gap-1.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            <Building2 size={11} className="shrink-0" />
            Company
            <span className="text-destructive">*</span>
          </p>
          <Select
            value={form.companyId ? String(form.companyId) : ""}
            onValueChange={(val) => {
              const nextCompanyId = val ? parseInt(val, 10) : null;
              // A project belongs to one company — switching
              // company to a different one leaves the previous
              // project selection pointing at the wrong company.
              if (nextCompanyId !== form.companyId) {
                setForm((prev) => ({
                  ...prev,
                  companyId: nextCompanyId,
                  projectSite: "",
                }));
              } else {
                set("companyId", nextCompanyId);
              }
            }}
          >
            <SelectTrigger className={selectTriggerCls}>
              <SelectValue
                placeholder={
                  companyOptions.length === 0
                    ? "No companies found"
                    : "All companies"
                }
              />
            </SelectTrigger>
            <SelectContent>
              {companyOptions.map((c) => (
                <SelectItem key={c.id} value={String(c.id)}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <p className="flex items-center gap-1.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            <FolderKanban size={11} className="shrink-0" />
            Project
          </p>
          <Select
            value={form.projectSite || ""}
            onValueChange={(val) => set("projectSite", val || "")}
          >
            <SelectTrigger className={selectTriggerCls}>
              <SelectValue
                placeholder={
                  filteredProjectOptions.length === 0 &&
                  !form.projectSite
                    ? "No projects found"
                    : "All projects"
                }
              />
            </SelectTrigger>
            <SelectContent>
              {form.projectSite &&
                !filteredProjectOptions.some(
                  (p) => String(p.id) === form.projectSite,
                ) && (
                  <SelectItem
                    key="__current__"
                    value={form.projectSite}
                  >
                    {projectOptions.find(
                      (p) => String(p.id) === form.projectSite,
                    )?.label ||
                      form.projectName ||
                      form.projectSite}
                  </SelectItem>
                )}
              {filteredProjectOptions.map((p) => (
                <SelectItem key={p.id} value={String(p.id)}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {selectedDoc?.projectId && (
            <p className="text-[0.625rem] text-muted-foreground">
              Pre-filled from linked order
            </p>
          )}
        </div>
        <div className="space-y-1.5">
          <p className="flex items-center gap-1.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            <CalendarDays size={11} className="shrink-0" />
            Year
          </p>
          <Select
            value={form.financialYear}
            onValueChange={(val) => set("financialYear", val)}
          >
            <SelectTrigger className={selectTriggerCls}>
              <SelectValue placeholder="All years" />
            </SelectTrigger>
            <SelectContent>
              {activeFinYears.map((fy) => (
                <SelectItem key={fy.id} value={fy.year}>
                  {fy.year}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {selectedTod && (
            <p className="text-[0.625rem] text-muted-foreground">
              Changing year updates the booking reference number
            </p>
          )}
        </div>
        <div className="space-y-1.5">
          <p className="flex items-center gap-1.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            <User size={11} className="shrink-0" />
            {vendorLabel}
          </p>
          {effectiveVendorLabel ? (
            <div className="relative">
              <User size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground shrink-0" />
              <Input
                value={form.supplier}
                readOnly
                title={form.supplier}
                placeholder="Auto-filled from linked order"
                className="pl-8 pr-3 bg-muted/30 cursor-not-allowed truncate"
              />
            </div>
          ) : (
            <PayablePartyCombobox
              groups={payablePartyGroups}
              value={supplierSelectValue}
              onChange={(key, head) => {
                const name = head?.label ?? "";
                set("supplier", name);
                set("supplierLHeadId", head?.id ?? null);
                // Other Expenses (TOD) bookings have no source-doc
                // label to name themselves after — keep the
                // booking name in sync with the chosen supplier.
                // Deliberately NOT stamping selectedDoc here —
                // DocSelectorPanel treats any non-null selectedDoc
                // as "a document is already picked" and collapses
                // into its locked summary view, which would hide
                // the PO/GRN/Work Done picker for a party chosen
                // before any document. isDirectPartyMode below
                // covers this case for TDS/Direct Items/Expense
                // Head Allocation without touching this state.
                if (name && (effectiveSourceKind === "TOD" || !effectiveSourceKind)) {
                  set("bookingName", `Payment for ${name}`);
                }
                if (!name) return;
                if (head?.paymentTerms) {
                  const termStr = head.paymentTerms.trim().toLowerCase();
                  const match = paymentTermOptions.find(
                    (t) => t.TermName.trim().toLowerCase() === termStr,
                  );
                  // Due Date is derived by the live effect above
                  // (Vendor Invoice Date + Days) — just set the term here.
                  if (match) set("paymentTermId", match.Id);
                }
                if (!form.vendorInvoiceDate) {
                  set("vendorInvoiceDate", new Date().toISOString().split("T")[0]);
                }
              }}
            />
          )}
          {effectiveVendorLabel && (
            <p className="text-[0.625rem] text-muted-foreground">
              {`Auto-filled from ${effectiveSourceKind === "PO" ? "Purchase Order (supplier)" : effectiveSourceKind === "GRN" ? "GRN (supplier)" : "Work Done (contractor)"}`}
            </p>
          )}
        </div>
        <div className="space-y-1.5">
          <p className="flex items-center gap-1.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            <ShoppingCart size={11} className="shrink-0" />
            Filter by PO
          </p>
          <Select
            value={filterPOId != null ? String(filterPOId) : "__none__"}
            onValueChange={(val) => {
              const id = val === "__none__" ? null : parseInt(val, 10);
              setFilterPOId(id);
              // Auto-fill company / project / finYear / supplier
              // from the selected PO when those fields are empty
              if (!id) return;
              const po = allPOList.find((p) => p.PurchaseOrderID === id);
              if (!po) return;
              setForm((prev) => {
                const updates: Partial<typeof prev> = {};
                // Company
                if (!prev.companyId && po.CompanyId) {
                  updates.companyId = po.CompanyId;
                  updates.projectSite = ""; // reset project when company changes
                }
                // Project — only set if company matches or wasn't set
                if (!prev.projectSite && po.ProjectId) {
                  updates.projectSite = String(po.ProjectId);
                }
                // Financial year — derive from PO DocNo
                if (!prev.financialYear && po.DocNo) {
                  const m = po.DocNo.match(/(\d{4})-(\d{2})/); // e.g. PO-2026-00014
                  if (m) {
                    const yr = parseInt(m[1], 10);
                    // Indian FY: DocNo year = start year of FY
                    const fyStr = `FY ${yr}-${String(yr + 1).slice(-2)}`;
                    const found = activeFinYears.find((fy) =>
                      fy.year === fyStr || fy.year.includes(String(yr))
                    );
                    if (found) updates.financialYear = found.year;
                  }
                }
                // Supplier — find by SupplierID (reliable) rather
                // than by name string (brittle across data sources)
                if (!prev.supplier && (po as any).SupplierID) {
                  const head = supplierHeads.find(
                    (s) => s.id === Number((po as any).SupplierID)
                  );
                  if (head) {
                    updates.supplier = head.label;
                    updates.supplierLHeadId = head.id;
                  } else if (po.SupplierName) {
                    // Fallback: set name so field isn't blank even
                    // if supplierHeads hasn't loaded yet
                    updates.supplier = po.SupplierName;
                  }
                }
                return Object.keys(updates).length ? { ...prev, ...updates } : prev;
              });
            }}
          >
            <SelectTrigger className={selectTriggerCls}>
              <SelectValue placeholder={loadingAllPOs ? "Loading…" : "All POs"} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">— All POs —</SelectItem>
              {filteredAllPOs.map((po: any) => (
                <SelectItem key={po.PurchaseOrderID} value={String(po.PurchaseOrderID)}>
                  {po.DocNo || po.PurchaseOrderNo}
                  {po.SupplierName ? ` — ${po.SupplierName}` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {filterPOId != null && (
            <p className="text-[0.625rem] text-muted-foreground">
              Showing this PO's GRNs in the GRN tab below
            </p>
          )}
        </div>
      </div>
    </div>{/* end Party & Project */}
    </>
  );
}
