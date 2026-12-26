import type { ExportColumn } from "@/components/ui/DataTable";
import type { ExportColumn as CsvExportColumn } from "@/lib/export";
import { panDisplay } from "@/lib/panDisplay";
import type { SuppliedItem, SupplierForm } from "./types";

// ─── Constants ────────────────────────────────────────────────────────────────
export const SUPPLIER_TYPE = "S";
export const VENDOR_TYPE = "V";
// The Vendor Master list/queries fetch both LHeadTypes together — Landlord
// entries are still stored as LHeadType='S' (only Vendor gets its own 'V'),
// see lheadTypeForVendorType below.
export const LIST_TYPES = `${SUPPLIER_TYPE},${VENDOR_TYPE}`;

export const SUPPLIER_CATEGORIES = ["Goods", "Services", "Both"] as const;

// Vendor Type — a layer above Category: Category (Goods/Services/Both) is
// only ever meaningful for a Supplier, so a Landlord or a generic Vendor
// picks a Type here instead and never sees the Category field at all.
// There's no dedicated DB column for this — it's derived from/written
// straight into the existing supplierCategory (LHeadCategory) value:
// Goods/Services/Both implies Type="Supplier" (with that as the
// sub-category); the literal values "Vendor"/"Landlord" ARE the Type,
// stored the same column, with no sub-category underneath them.
export const VENDOR_TYPES = ["Vendor", "Supplier", "Landlord", "Consultant"] as const;
export type VendorType = (typeof VENDOR_TYPES)[number] | "";

export function vendorTypeFromCategory(category: string): VendorType {
  if ((SUPPLIER_CATEGORIES as readonly string[]).includes(category)) return "Supplier";
  // "Supplier" itself is stored as a placeholder when Type=Supplier has been
  // picked but no Goods/Services/Both sub-category has been chosen yet —
  // without this, the derived Type would snap back to "" on every render
  // and the Type dropdown would appear to do nothing.
  if (category === "Supplier" || category === "Vendor" || category === "Landlord" || category === "Consultant") return category;
  return "";
}
// Every value the shared category/type column can actually hold — used for
// CSV import validation, which doesn't otherwise know about the Type/
// Category split.
export const ALL_CATEGORY_VALUES = [...SUPPLIER_CATEGORIES, "Vendor", "Landlord", "Consultant"] as const;

// LHeadType to persist on save: Vendor and Consultant get 'V' (a Consultant is told apart by
// LHeadCategory='Consultant'); Supplier and Landlord both remain 'S' (Landlord only via LHeadCategory).
export function lheadTypeForVendorType(type: VendorType): string {
  return type === "Vendor" || type === "Consultant" ? VENDOR_TYPE : SUPPLIER_TYPE;
}
export const GST_TYPES = ["Registered", "Unregistered"] as const;
export const GST_STATES = [
  "Andaman and Nicobar Islands",
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chandigarh",
  "Chhattisgarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jammu and Kashmir",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Ladakh",
  "Lakshadweep",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Puducherry",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
] as const;


export const EMPTY_FORM: SupplierForm = {
  LHeadName: "",
  LHeadContactPerson: "",
  LHeadPhone: "",
  LHeadEmail: "",
  LGST: "",
  LHeadPan: "",
  supplierCategory: "",
  LGSTType: "",
  LGSTState: "",
  LHeadAddress: "",
  LBelongsTo: "",
  LHeadStatus: true,
  isTdsApplicable: false,
  tdsLimitApplicable: true,
  tdsSingleBillLimit: "",
  tdsYearlyLimit: "",
  SupplierPassword: "",
  bankAccountNo: "",
  bankIfscCode: "",
  bankName: "",
  bankBranchCode: "",
  suppliedItemIds: [],
};

// ─── Export Columns ────────────────────────────────────────────────────────────
export const EXPORT_COLUMNS: ExportColumn[] = [
  { header: "Vendor Name", accessor: "LHeadName" },
  {
    header: "Type",
    accessor: (r) => vendorTypeFromCategory((r.supplierCategory as string) || "") || "—",
  },
  { header: "Contact Person", accessor: "LHeadContactPerson" },
  { header: "Phone", accessor: "LHeadPhone" },
  { header: "Email", accessor: "LHeadEmail" },
  { header: "GSTIN (GST Identification Number)", accessor: "LGST" },
  { header: "PAN (Permanent Account Number)", accessor: "LHeadPan" },
  { header: "GST Type", accessor: "LGSTType" },
  { header: "GST State", accessor: "LGSTState" },
  { header: "Category", accessor: "supplierCategory" },
  {
    header: "Group",
    accessor: (r) => (r.GroupName as string) || "—",
  },
  { header: "Address", accessor: "LHeadAddress" },
  {
    header: "Status",
    accessor: (r) => (r.LHeadStatus ? "Active" : "Inactive"),
  },
  {
    header: "TDS Applicable",
    accessor: (r) => (r.IsTdsApplicable ? "Yes" : "No"),
  },
  {
    header: "TDS Limit",
    accessor: (r) => (r.TdsLimitApplicable
      ? `Applied (₹${Number(r.TdsSingleBillLimit ?? 30000).toLocaleString("en-IN")} / ₹${Number(r.TdsYearlyLimit ?? 100000).toLocaleString("en-IN")})`
      : "Deduct on every bill"),
  },
  { header: "Bank Account No", accessor: "bankAccountNo" },
  { header: "Bank Name", accessor: "bankName" },
  { header: "Bank Branch Location", accessor: "bankBranchCode" },
  { header: "IFSC Code", accessor: "bankIfscCode" },
  {
    header: "Supplied Items",
    accessor: (r) =>
      Array.isArray(r.SuppliedItems) && r.SuppliedItems.length > 0
        ? (r.SuppliedItems as SuppliedItem[]).map((i) => i.ItemName).join(", ")
        : "—",
  },
];

// ─── CSV template / import column mapping ─────────────────────────────────────
// Single source of truth for both the downloadable template and the importer,
// so the headers a user downloads are exactly the headers the importer reads.
export const CSV_HEADERS = {
  name: "Vendor Name",
  contactPerson: "Contact Person",
  phone: "Phone",
  email: "Email",
  gst: "GSTIN (GST Identification Number)",
  pan: "PAN (Permanent Account Number)",
  category: "Category/Type (Goods/Services/Both/Vendor/Landlord)",
  gstType: "GST Type (Registered/Unregistered)",
  gstState: "GST State",
  group: "Group Name",
  address: "Address",
  status: "Status (Active/Inactive)",
  password: "Password (min 6 characters)",
} as const;

export const SUPPLIER_CSV_TEMPLATE_COLUMNS: CsvExportColumn[] = [
  { header: CSV_HEADERS.name, accessor: "LHeadName" },
  { header: CSV_HEADERS.contactPerson, accessor: "LHeadContactPerson" },
  { header: CSV_HEADERS.phone, accessor: "LHeadPhone" },
  { header: CSV_HEADERS.email, accessor: "LHeadEmail" },
  { header: CSV_HEADERS.gst, accessor: "LGST" },
  { header: CSV_HEADERS.pan, accessor: "LHeadPan" },
  { header: CSV_HEADERS.category, accessor: "supplierCategory" },
  { header: CSV_HEADERS.gstType, accessor: "LGSTType" },
  { header: CSV_HEADERS.gstState, accessor: "LGSTState" },
  { header: CSV_HEADERS.group, accessor: "GroupName" },
  { header: CSV_HEADERS.address, accessor: "LHeadAddress" },
  { header: CSV_HEADERS.status, accessor: "LHeadStatus" },
  { header: CSV_HEADERS.password, accessor: "SupplierPassword" },
];


// ─── Sheet styles ─────────────────────────────────────────────────────────────
export const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
export const RULE = "1px solid hsl(var(--foreground))";
export const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
export const ACT = "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors";
export const INPUT_CLS =
  "w-full text-sm border border-foreground/40 focus:border-foreground px-3 py-2.5 bg-card text-foreground placeholder:text-muted-foreground/50 focus:outline-none";
