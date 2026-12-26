import { panDisplay } from "@/lib/panDisplay";
import { safeHtml } from "@/utils/escapeHtml";
import { lheadTypeForVendorType, vendorTypeFromCategory } from "./constants";
import type { AccountGroup, Supplier, SupplierForm } from "./types";

/** The account-head API payload for a vendor form. */
export function buildPayload(f: SupplierForm) {
  return {
    LHeadName: f.LHeadName,
    LHeadType: lheadTypeForVendorType(vendorTypeFromCategory(f.supplierCategory)),
    LHeadContactPerson: f.LHeadContactPerson || null,
    LHeadPhone: f.LHeadPhone || null,
    LHeadEmail: f.LHeadEmail || null,
    LGST: f.LGST || null,
    LHeadPan: f.LHeadPan || null,
    LHeadCategory: f.supplierCategory || null,
    LGSTType: f.LGSTType || null,
    LHeadAddress: f.LHeadAddress || null,
    LHeadStatus: f.LHeadStatus,
    IsTdsApplicable: f.isTdsApplicable,
    TdsLimitApplicable: f.tdsLimitApplicable,
    TdsSingleBillLimit: f.tdsSingleBillLimit ?? "",
    TdsYearlyLimit: f.tdsYearlyLimit ?? "",
    LBranchName: null,
    LGSTState: f.LGSTState || null,
    LCountry: "India",
    LBelongsTo: f.LBelongsTo ? Number(f.LBelongsTo) : null,
    LDescription: null,
    // Omitted (not sent as an empty string) when blank — on create the
    // backend defaults the login password to "123456"; on edit, blank
    // leaves the existing password untouched (see accountHeadMaster.js).
    ...(f.SupplierPassword ? { SupplierPassword: f.SupplierPassword } : {}),
    LAccountNo: f.bankAccountNo || null,
    LIFSCCode: f.bankIfscCode || null,
    LBankName: f.bankName || null,
    LBranchCode: f.bankBranchCode || null,
    SuppliedItemIds:
      vendorTypeFromCategory(f.supplierCategory) === "Landlord"
        ? []
        : (f.suppliedItemIds ?? []),
  };
}

/** A row of the account-head list as a vendor. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function supplierFromRow(item: any): Supplier {
  return {
    LHeadId: item.LHeadId,
    LHeadName: item.LHeadName || "",
    LHeadContactPerson: item.LHeadContactPerson || null,
    LHeadPhone: item.LHeadPhone || null,
    LHeadEmail: item.LHeadEmail || null,
    LGST: item.LGST || null,
    LHeadPan: item.LHeadPan || null,
    supplierCategory: item.LHeadCategory || null,
    LGSTType: item.LGSTType || null,
    LGSTState: item.LGSTState || null,
    LHeadAddress: item.LHeadAddress || null,
    LBelongsTo: item.LBelongsTo != null ? Number(item.LBelongsTo) : null,
    LHeadStatus: Boolean(item.LHeadStatus),
    IsTdsApplicable: Boolean(item.IsTdsApplicable),
    TdsLimitApplicable: item.TdsLimitApplicable == null ? true : Boolean(item.TdsLimitApplicable),
    TdsSingleBillLimit: item.TdsSingleBillLimit != null ? Number(item.TdsSingleBillLimit) : null,
    TdsYearlyLimit: item.TdsYearlyLimit != null ? Number(item.TdsYearlyLimit) : null,
    GroupName: item.GroupName ?? null,
    SupplierLoginEmail: item.SupplierLoginEmail ?? null,
    bankAccountNo: item.LAccountNo || null,
    bankIfscCode: item.LIFSCCode || null,
    bankName: item.LBankName || null,
    bankBranchCode: item.LBranchCode || null,
    SuppliedItems: Array.isArray(item.SuppliedItems) ? item.SuppliedItems : [],
    SuppliedItemIds: Array.isArray(item.SuppliedItemIds) ? item.SuppliedItemIds : [],
  };
}

/** Normalises a raw LGSTType value from the DB into one of the two canonical
 *  strings the form accepts.  When the DB value is NULL (supplier was created
 *  before the field was added) we infer the type from the GST number:
 *    - GST number present  → 'Registered'
 *    - No GST number       → 'Unregistered'
 *  This way the correct value is written back on the very next save, even
 *  before the backfill migration (196) has run on a given environment. */
export function normalizeGSTType(t: string | null | undefined, lgst?: string | null): string {
  if (t === "Unregistered") return "Unregistered";
  if (t) return "Registered"; // Registered / Regular / Composition / SEZ / etc.
  // t is null/undefined — infer from GST number
  return lgst?.trim() ? "Registered" : "Unregistered";
}

/** A saved vendor as the form's values (for Edit). */
export function formFromSupplier(s: Supplier): SupplierForm {
  return {
    LHeadName: s.LHeadName ?? "",
    LHeadContactPerson: s.LHeadContactPerson ?? "",
    LHeadPhone: s.LHeadPhone ?? "",
    LHeadEmail: s.LHeadEmail ?? "",
    LGST: s.LGST ?? "",
    LHeadPan: s.LHeadPan ?? "",
    supplierCategory: s.supplierCategory ?? "",
    LGSTType: normalizeGSTType(s.LGSTType, s.LGST),
    LGSTState: s.LGSTState ?? "",
    LHeadAddress: s.LHeadAddress ?? "",
    LBelongsTo: s.LBelongsTo != null ? String(s.LBelongsTo) : "",
    LHeadStatus: s.LHeadStatus,
    isTdsApplicable: Boolean(s.IsTdsApplicable),
    tdsLimitApplicable: s.TdsLimitApplicable,
    tdsSingleBillLimit: s.TdsSingleBillLimit != null ? String(s.TdsSingleBillLimit) : "",
    tdsYearlyLimit: s.TdsYearlyLimit != null ? String(s.TdsYearlyLimit) : "",
    // Never pre-filled from the existing (hashed) password — blank means
    // "keep current password" on save.
    SupplierPassword: "",
    bankAccountNo: s.bankAccountNo ?? "",
    bankIfscCode: s.bankIfscCode ?? "",
    bankName: s.bankName ?? "",
    bankBranchCode: s.bankBranchCode ?? "",
    suppliedItemIds: s.SuppliedItemIds ?? [],
  };
}

/** Opens the vendor card in a new window and prints it. */
export function printSupplierCard(s: Supplier, accountGroups: AccountGroup[]) {
  const win = window.open("", "_blank", "width=700,height=600");
  if (!win) return;
  win.document.write(safeHtml`
    <html><head><title>Vendor — ${s.LHeadName}</title>
    <style>body{font-family:sans-serif;padding:24px;color:#111}h2{margin-bottom:16px}table{border-collapse:collapse;width:100%}td{padding:6px 12px;border:1px solid #ddd;font-size:13px}td:first-child{font-weight:600;width:40%;background:#f5f5f5}</style>
    </head><body>
    <h2>Vendor Card</h2>
    <table>
      <tr><td>Vendor Name</td><td>${s.LHeadName || "—"}</td></tr>
      <tr><td>Contact Person</td><td>${s.LHeadContactPerson || "—"}</td></tr>
      <tr><td>Phone</td><td>${s.LHeadPhone || "—"}</td></tr>
      <tr><td>Email</td><td>${s.LHeadEmail || "—"}</td></tr>
      <tr><td>GSTIN (GST Identification Number)</td><td>${s.LGST || "—"}</td></tr>
      <tr><td>PAN (Permanent Account Number)</td><td>${panDisplay(s.LHeadPan) || "—"}</td></tr>
      <tr><td>GST Type</td><td>${s.LGSTType || "—"}</td></tr>
      <tr><td>GST State</td><td>${s.LGSTState || "—"}</td></tr>
      <tr><td>Category</td><td>${s.supplierCategory || "—"}</td></tr>
      <tr><td>Group</td><td>${s.LBelongsTo != null ? (accountGroups.find((g) => g._id === String(s.LBelongsTo))?.name ?? "—") : "—"}</td></tr>
      <tr><td>Address</td><td>${s.LHeadAddress || "—"}</td></tr>
      <tr><td>Status</td><td>${s.LHeadStatus ? "Active" : "Inactive"}</td></tr>
      <tr><td>Bank Account Number</td><td>${s.bankAccountNo || "—"}</td></tr>
      <tr><td>Bank Name</td><td>${s.bankName || "—"}</td></tr>
      <tr><td>Bank Branch Location</td><td>${s.bankBranchCode || "—"}</td></tr>
      <tr><td>IFSC Code</td><td>${s.bankIfscCode || "—"}</td></tr>
      <tr><td>Supplied Items</td><td>${s.SuppliedItems?.length ? s.SuppliedItems.map((i) => i.ItemName).join(", ") : "—"}</td></tr>
    </table>
    </body></html>
  `);
  win.document.close();
  win.print();
}
