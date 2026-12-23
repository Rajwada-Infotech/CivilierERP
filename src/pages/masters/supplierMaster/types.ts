// ─── Types ────────────────────────────────────────────────────────────────────
export interface SuppliedItem {
  ItemId: string;
  ItemName: string;
  ItemCode?: string | null;
  UOM?: string | null;
}

export interface Supplier {
  LHeadId: number;
  LHeadName: string;
  LHeadContactPerson: string | null;
  LHeadPhone: string | null;
  LHeadEmail: string | null;
  LGST: string | null;
  LHeadPan: string | null;
  supplierCategory: string | null;
  LGSTType: string | null;
  LGSTState: string | null;
  LHeadAddress: string | null;
  LBelongsTo: number | null;
  LHeadStatus: boolean;
  IsTdsApplicable: boolean;
  TdsLimitApplicable: boolean;
  // This vendor's own TDS limits (null = standard ₹30k per bill / ₹1L per year).
  TdsSingleBillLimit: number | null;
  TdsYearlyLimit: number | null;
  GroupName: string | null;
  // Auto-generated on create as <SupplierName>@civilier.in — this is the
  // supplier's login username for the Supplier Portal, distinct from
  // LHeadEmail (their own business contact address).
  SupplierLoginEmail: string | null;
  // Bank Details — all optional
  bankAccountNo: string | null;
  bankIfscCode: string | null;
  bankName: string | null;
  bankBranchCode: string | null;
  SuppliedItems?: SuppliedItem[];
  SuppliedItemIds?: string[];
}

export interface AccountGroup {
  _id: string;
  name: string;
  code: string;
  parentId: string | null;
}

export interface SupplierForm {
  LHeadName: string;
  LHeadContactPerson: string;
  LHeadPhone: string;
  LHeadEmail: string;
  LGST: string;
  LHeadPan: string;
  supplierCategory: string;
  LGSTType: string;
  LGSTState: string;
  LHeadAddress: string;
  LHeadStatus: boolean;
  LBelongsTo: string;
  isTdsApplicable: boolean;
  // ON (default): ₹30k single-bill / ₹1L yearly-cumulative threshold gates
  // TDS deduction. OFF: TDS deducts on every eligible bill unconditionally.
  tdsLimitApplicable: boolean;
  // This vendor's own limits, as typed — blank = the standard ₹30,000 per bill / ₹1,00,000 per year.
  tdsSingleBillLimit?: string;
  tdsYearlyLimit?: string;
  // Mandatory on create; optional on edit (blank = keep existing password).
  SupplierPassword: string;
  // Bank Details — all optional
  bankAccountNo: string;
  bankIfscCode: string;
  bankName: string;
  bankBranchCode: string;
  // Tagged items supplied by this vendor/supplier
  suppliedItemIds: string[];
}


export interface ImportRowResult {
  row: number;
  name: string;
  status: "success" | "error";
  message?: string;
}

export type FormErrors = Partial<Record<keyof SupplierForm, boolean>>;

/** What every form section gets. */
export interface SectionProps {
  form: SupplierForm;
  setForm: React.Dispatch<React.SetStateAction<SupplierForm>>;
  errors: FormErrors;
  setErrors: React.Dispatch<React.SetStateAction<FormErrors>>;
}
