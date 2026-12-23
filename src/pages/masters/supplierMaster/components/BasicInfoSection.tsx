import TreeDropdown from "@/components/common/TreeDropdown";
import { User } from "lucide-react";
import { INPUT_CLS, LBL, RULE, SUPPLIER_CATEGORIES, VENDOR_TYPES, type VendorType } from "../constants";
import type { SectionProps } from "../types";

/** Name, contact person, type, supplier category and the fixed account group. */
export function BasicInfoSection({ form, setForm, errors, setErrors, vendorType, onTypeChange }: SectionProps & { vendorType: VendorType; onTypeChange: (next: VendorType) => void }) {
  return (
    <div className="space-y-3">
      <p className="font-heading text-[0.625rem] font-bold uppercase tracking-[0.14em] text-foreground pb-2" style={{ borderBottom: RULE }}>
        Basic Information
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-5">
        {/* Vendor Name */}
        <div className="space-y-1.5">
          <label className={`${LBL} flex items-center gap-1`}>
            Vendor Name <span className="text-destructive">*</span>
          </label>
          <input
            value={form.LHeadName}
            onChange={(e) => {
              setForm((p) => ({ ...p, LHeadName: e.target.value }));
              setErrors((p) => ({ ...p, LHeadName: false }));
            }}
            placeholder="e.g. Acme Supplies Ltd."
            className={`${INPUT_CLS} ${errors.LHeadName ? "border-destructive" : ""}`}
          />
          {errors.LHeadName && (
            <p className="text-xs text-destructive mt-1">Required
            </p>
          )}
        </div>

        {/* Contact Person */}
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            Contact Person
          </label>
          <div className="relative">
            <User
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <input
              value={form.LHeadContactPerson}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  LHeadContactPerson: e.target.value,
                }))
              }
              placeholder="e.g. Rahul Sharma"
              className="w-full text-sm border border-foreground/40 focus:border-foreground pl-8 pr-3 py-2.5 bg-card text-foreground placeholder:text-muted-foreground/50 focus:outline-none"
            />
          </div>
        </div>

        {/* Type — Vendor / Supplier / Landlord. Only picking
            "Supplier" activates the Category field below;
            "Vendor"/"Landlord" have no sub-category. */}
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            Type
          </label>
          <TreeDropdown
            variant="flat"
            value={vendorType}
            onChange={(v) => {
              onTypeChange(v as VendorType);
              setErrors((p) => ({ ...p, supplierCategory: false }));
            }}
            options={VENDOR_TYPES.map((t) => ({ value: t, label: t }))}
            placeholder="Select type…"
            error={errors.supplierCategory}
          />
        </div>

        {/* Supplier Category — active only when Type = "Supplier" */}
        <div className="space-y-1.5">
          <label
            className={`${LBL} block ${vendorType === "Supplier" ? "" : "opacity-40"}`}
          >
            Supplier Category
          </label>
          <div className={vendorType !== "Supplier" ? "opacity-40 pointer-events-none" : ""}>
            <TreeDropdown
              variant="flat"
              value={
                (SUPPLIER_CATEGORIES as readonly string[]).includes(form.supplierCategory)
                  ? form.supplierCategory
                  : ""
              }
              onChange={(v) => {
                setForm((p) => ({
                  ...p,
                  supplierCategory: v,
                  // TDS mainly attaches to service payments (194C/194J),
                  // not straight goods purchases — auto-set the toggle
                  // whenever the category changes to/from "Services".
                  // "Both" is deliberately excluded (goods+services is
                  // not auto-enabled). Still a normal toggle below, so
                  // it can be corrected by hand for any exception.
                  isTdsApplicable: v === "Services",
                }));
                setErrors((p) => ({ ...p, supplierCategory: false }));
              }}
              options={SUPPLIER_CATEGORIES.map((c) => ({
                value: c,
                label: c,
              }))}
              placeholder={vendorType === "Supplier" ? "Select category…" : "Select Supplier type first"}
              error={vendorType === "Supplier" && errors.supplierCategory}
            />
          </div>
        </div>

        {/* Account Group — always Sundry Creditors for suppliers, never
            picked manually (see accountHeadMaster.js's
            getSundryCreditorsGroupId, applied server-side on every
            create/update regardless of what's sent here). */}
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            Account Group
          </label>
          <div className="h-[42px] px-3 flex items-center border border-dashed border-foreground/40 text-sm text-muted-foreground">
            Sundry Creditors
          </div>
        </div>
      </div>
    </div>
  );
}
