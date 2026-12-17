// ─── Types shared across the Payment page and its sub-components ──────────────
import type { ExpenseHeadAllocationRow } from "@/pages/material/ExpenseBooking/types";
export type { ExpenseHeadAllocationRow };

export interface DbPayment {
  PPaymentID: number;
  PPaymentName: string | null;
  PRemarks?: string | null;
  PMode: string | null;
  PAmount: number | null;
  PDocType: string | null;
  PDate: string | null;
  PBankID: number | null;
  PBankName: string | null;
  PProject: string | null;
  PProjectName?: string | null;
  /** A merged payment's projects, comma-joined (its invoices can span the company's projects). */
  PMergedProjectNames?: string | null;
  /** A merged payment's invoice numbers (list endpoint only). */
  MergedInvoiceDocNos?: string[];
  PCompany: string | null;
  // Resolved company name (see newPayment.js: ISNULL(ec.name, np.PCompany)) —
  // PCompany itself is often just the raw enterprise id as text (set that
  // way by CRM-sourced payouts like Brokerage/Refund), which never matches
  // a company dropdown option by label.
  PCompanyName?: string | null;
  PSupplierName?: string | null;
  PSupplierContact?: string | null;
  PExpenseRef: string | null;
  // Journal Voucher this payment settles (JVLineId, migration 417) —
  // resolved server-side to the JV's own doc number for display.
  JVNo?: string | null;
  DocNo?: string | null;
  ParentDocNo?: string | null;
  RootExBDocNo?: string | null;
  Status?: string;
  DisplayStatus?: string;
  // Cheque
  PChequeNo?: string | null;
  PChequeLotId?: number | null;
  PChequeLotNumber?: string | null;
  PChequeDate?: string | null;
  PChequeAccountNumber?: string | null;
  PChequeIfsc?: string | null;
  PIsPostDated?: boolean;
  // Digital
  PNeftNumber?: string | null;
  PUpiTransactionId?: string | null;
  PRtgsReference?: string | null;
  PImpsReference?: string | null;
  PCardReference?: string | null;
  PCardId?: number | null;
  PCardNumber?: string | null;
  PCardNetwork?: string | null;
  PCardHolderName?: string | null;
  PExpenseId?: number | null;
}

export interface BankOption {
  id: number;
  label: string;
  accountNumber?: string | null;
  ifscCode?: string | null;
  branch?: string | null;
  accountType?: string | null;
  // Which company this bank is tagged to (AccountHeadMaster.BCompanyName) —
  // null/empty means shared across every company. Used to scope the Bank
  // dropdown to the payment's selected company, same convention
  // ReceivedPayment.tsx already uses.
  companyName?: string | null;
  // AccountHeadMaster.LHeadCode — used to reliably pick out sentinel heads
  // like the seeded "Cash in Hand" bank (LHeadCode='CASH-IN-HAND') without
  // matching on a display label that could be renamed.
  code?: string | null;
}

export interface CardOption {
  id: number;
  bank_id: number | null;
  card_holder_name: string | null;
  card_number: string | null;
  card_network: string | null;
  card_type: string | null;
  status: boolean;
}

export interface ChequeLot {
  CId: number;
  ChequeLotNumber: string;
  AccountNumber: string | null;
  IFSCCode: string | null;
  ChequeStartNumber: number | null;
  ChequeEndNumber: number | null;
  TotalCheques: number | null;
  RemainingCheques: number | null;
  BankId: number | null;
  BankName: string | null;
  BankBranch: string | null;
  BankAccountType: string | null;
  Remarks: string | null;
}

export interface ExpenseOption {
  id: string;
  value: string;
  label: string;
  type?: "booking" | "emi";
  expenseBookingId?: number;
  docNo?: string;
  projectName?: string;
  /** Raw numeric project id (not just its display name) — the "merge
   *  invoices into one payment" picker groups candidates by exact project
   *  match, since two differently-named projects could collide on an
   *  identical display string. */
  projectId?: number | null;
  supplierName?: string;
  /** Resolved supplier/contractor LHeadId behind supplierName — GRN's
   *  supplier, the PO/WO's own SupplierID, WorkDone's contractor, or the
   *  booking's direct LHeadId, whichever applies (see expenseBooking.js's
   *  /options route). Used to group "same supplier" candidates for the
   *  "merge invoices into one payment" picker. */
  supplierId?: number | null;
  partyName?: string;
  partyId?: number | null;
  amount?: number;
  /** TDS withheld at source on this invoice, 0 when not applicable —
   * amount − tdsAmount is what's actually payable in cash. */
  tdsAmount?: number;
  companyId?: number | null;
  companyName?: string;
  financialYear?: string;
  installmentNo?: number;
  refNumber?: string | null;
  dueDate?: string | null;
  status?: string;
  parentDocNo?: string;
  billStatus?: string;
  totalPaid?: number;
  remainingAmount?: number;
}

export interface ExpenseDetail {
  Eid: number;
  EDocNo: string | null;
  ParentDocNo?: string | null;
  RootExBDocNo?: string | null;
  EProjectName: string | null;
  EProjectDisplayName?: string | null;
  ECompanyId: number | null;
  EAmount: number | null;
  ENetAmount: number | null;
  EDocumentType: string | null;
  DocTypeName: string | null;
  ESourceType?: string | null;
  ESourceId?: number | null;
  // GST breakdown
  ECgstRate?: number | null;
  ESgstRate?: number | null;
  EIgstRate?: number | null;
  EBillingTermsData?: string | null;
  EDiscountData?: string | null;
}

export interface GRNRef {
  GRNID: number;
  GRNNo: string;
  GRNDate?: string;
  SupplierName?: string;
  PONumber?: string;
  Status?: string;
  ProjectName?: string;
}

export interface PaymentRecord {
  id: string;
  paymentName: string;
  createdByName?: string;
  // A genuine remarks/notes field, distinct from paymentName ("Payment
  // Purpose") — stored as PRemarks on dbo.NewPayment.
  notes: string;
  paidTo: string;
  supplierContact: string;
  mode: string;
  amount: number | null;
  date: string;
  bankId: number | null;
  bankName: string;
  project: string;
  company: string;
  projectSite: string;
  /** Every project of a merged payment ("Boulevard, Magnus") — shown instead of project when set. */
  mergedProjects?: string;
  /** A merged payment's invoice numbers — shown under "Against" in the list. */
  mergedDocNos?: string[];
  expenseRef: string;
  expenseId: string;
  // Journal Voucher doc number this payment settles, if any (see JVNo on
  // DbPayment) — shown as its own chip in the list where expenseRef would
  // otherwise be blank.
  jvNo: string | null;
  docNo: string;
  parentDocNo: string;
  rootExBDocNo: string;
  docType: string;
  status: string;
  displayStatus: string;
  // Cheque
  chequeNo: string;
  chequeLotId: number | null;
  chequeLotNumber: string;
  chequeDate: string;
  chequeAccountNumber: string;
  chequeIfsc: string;
  isPostDated: boolean;
  // Digital
  neftNumber: string;
  upiTransactionId: string;
  rtgsReference: string;
  impsReference: string;
  cardReference: string;
  cardId: number | null;
  cardDisplay: string; // read-only summary (network + last4 + holder) of the selected card, if any
  // GST breakdown from linked expense
  baseAmount: number | null;
  cgstRate: number | null;
  sgstRate: number | null;
  igstRate: number | null;
  billingTermsData: string | null;
  // Optional: tags this payment as an on-account advance against a
  // Contract when no expense booking exists yet (backend/services/contractLedger.js).
  contractId: string;
  // Party (AccountHeadMaster LHeadId) for direct-invoice payments that have no
  // linked GRN/PO/WorkDone. Stored as PPartyId on NewPayment so resolvePartyFromRef
  // can derive it for On Account credit logic.
  partyId: number | null;
  // Direct Expense Payment (migration 303, dbo.ExpenseHeadAllocation) — pay
  // one or more Expense Heads straight from the bank instead of a Party.
  // When set (non-empty), this takes priority over partyId at posting time.
  expenseHeadAllocations: ExpenseHeadAllocationRow[];
  // TDS (migration 304) — snapshot taken at payment time. For an
  // invoice-linked payment this is inherited read-only from the invoice's
  // own snapshot (never user-chosen here); for a direct payment it's
  // user-selected. Either way the backend always re-derives/re-validates
  // it, this is just what got persisted.
  tdsId: number | null;
  tdsNature: string | null;
  tdsName: string | null;
  tdsPercentage: number | null;
  tdsAmount: number;
  // Journal Voucher credit line this payment settles (migration 417) — set
  // when picked from the Payment form's "Journal Vouchers" tab. Stored as
  // JVLineId on NewPayment; resolves the same LHeadId into partyId below.
  jvLineId: number | null;
  // "Merge invoices into one payment" (migration 501) — when non-empty,
  // this payment settles ALL of these ExpenseBooking invoices at once
  // (full remaining balance each) instead of the single expenseRef above.
  // Populated by ExpenseBookingPicker's merge mode; the ids and total are
  // re-validated server-side regardless.
  mergedInvoices: MergedInvoiceSelection[];
}

/** One invoice folded into a "merge invoices" payment — see
 *  PaymentRecord.mergedInvoices and ExpenseBookingPicker's onMergeConfirm. */
export interface MergedInvoiceSelection {
  expenseBookingId: number;
  docNo: string;
  /** This invoice's own due amount (gross − TDS − already paid), full
   *  settlement — merging never partially pays a subset. */
  amount: number;
  projectName?: string;
}

export const PAYMENT_MODES = [
  "Cash",
  "Cheque",
  "Post-Dated Cheque",
  "NEFT",
  "UPI",
  "RTGS",
  "IMPS",
  "Card",
  // Charges the bank debited itself: a bank account, no cheque or reference.
  "Bank Charges",
] as const;

export type PaymentMode = (typeof PAYMENT_MODES)[number];

export interface ChainSummary {
  docNo: string | null;
  status: string | null;
  billStatus: string | null;
  netAmount: number;
  /** TDS withheld at source on this invoice (0 when not applicable) —
   * deducted from netAmount before computing what's actually still payable. */
  tdsAmount: number;
  /** netAmount − tdsAmount, floored at 0 — what's actually payable in cash. */
  payableAfterTds: number;
  totalPaid: number;
  remaining: number;
  payments: {
    id: number;
    docNo: string | null;
    date: string | null;
    mode: string | null;
    amount: number;
    status: string | null;
  }[];
  chain: {
    mrDocNo: string | null;
    workDoneRef: string | null;
    poNo: string | null;
    grnNo: string | null;
    expenseDocNo: string | null;
    vendorInvoiceNo: string | null;
    vendorInvoiceDate: string | null;
  };
  supplier: {
    id: number;
    name: string | null;
    code: string | null;
    address: string | null;
    phone: string | null;
    email: string | null;
    gst: string | null;
    pan: string | null;
  } | null;
}

export type BookingFilters = {
  company: string;
  project: string;
  year: string;
  supplier: string;
};

/** A bounced cheque being re-issued: the payment it replaces, shown as a banner on the form. */
export interface ReissueCtx {
  replacesPaymentId: number;
  replacesDocNo: string;
  amount: number;
  paymentName: string;
  companyName: string;
  expenseRef: string | null;
  bounceReason: string | null;
}

/** GST split of the linked invoice's GRN lines, shown under Payment Details. */
export type GrnGstBreakdown = {
  items: {
    itemName: string;
    hsnCode: string;
    gstPercent: number;
    receivedQty: number;
    totalAmountInclGST: number;
    baseAmount: number;
    cgstRate: number;
    cgstAmount: number;
    sgstRate: number;
    sgstAmount: number;
    gstAmount: number;
  }[];
  totals: {
    totalBase: number;
    totalCGST: number;
    totalSGST: number;
    totalGST: number;
    totalInclGST: number;
  };
};

/** Set when the form was opened to adjust an on-account balance against an invoice. */
export type OaAdjustCtx = {
  partyId: number; partyName: string; partyTypeCode: string; availableBalance: number; sourceDocNo: string;
  invoiceDocNo?: string | null; invoiceRemaining?: number | null;
};

/** The TDS the server would deduct on the linked invoice (blocked = the party has no PAN on file). */
export type InvoiceTdsPreview = {
  blocked: boolean; message?: string; eligible: boolean; thresholdMet: boolean;
  tdsAmount: number; tdsNature?: string | null; tdsName?: string | null; tdsPercentage?: number | null;
};

export type SupplierOption = { id: number; label: string; type?: string; category?: string | null };
export type CompanyOption = { id: number; label: string };
export type ProjectOption = { id: number; label: string; belongs_to?: number | null; company_id?: number | null; tagged_company_ids?: string | null };
