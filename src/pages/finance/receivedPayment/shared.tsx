// Shared by the Received Payment page and its parts (list, loan details dialog, receipt popup).
import React from "react";
import { AlertCircle } from "lucide-react";
import { fmtAmount as fmtAmountWith } from "@/lib/format";

export type PaymentMode =
  | "Cash"
  | "Cheque"
  | "Demand Draft"
  | "UPI"
  | "IMPS"
  | "NEFT"
  | "RTGS"
  | "Card"
  | "EMI";

export type ReceivedPayment = {
  id: string;
  docNo: string;
  createdByName?: string;
  companyId?: number;
  companyName: string;
  projectId?: number;
  projectName: string;
  finYear?: string;
  docTypeId?: number;
  receivedFrom: string;
  customerName?: string;
  depositBankId?: number;
  depositBankName?: string;
  docDate: string;
  mode: PaymentMode;
  amount: number;
  bankName?: string;
  transactionId?: string;
  checkNumber?: string;
  chequeDate?: string;
  isPostDated?: boolean;
  remarks?: string;
  status: "Draft" | "Pending" | "Approved" | "Rejected";
  createdAt: string;
  // set when this payment came from CRM (milestone / on-account / token) —
  // Accounts assigns its deposit bank here before approval
  crmBookingId?: number;
};

export const PAYMENT_MODES: PaymentMode[] = [
  "Cash",
  "Cheque",
  "Demand Draft",
  "UPI",
  "IMPS",
  "NEFT",
  "RTGS",
  "Card",
  "EMI",
];

export const fmt = (n: number) => fmtAmountWith(n, { currency: true, decimals: 2, emptyAsZero: true });

// Short label for compact single-line badges (list rows); full name is used elsewhere.
export const modeShortLabel = (mode: string) => (mode === "Demand Draft" ? "DD" : mode);

export const EMPTY_FORM = {
  companyId: "" as string,
  companyName: "",
  projectId: "" as string,
  projectName: "",
  finYear: "",
  docNo: "",
  customerName: "",
  depositBankId: "" as string,
  depositBankName: "",
  mode: "NEFT" as PaymentMode,
  amount: "",
  bankName: "",
  transactionId: "",
  checkNumber: "",
  chequeDate: "" as string,
  isPostDated: false,
  remarks: "",
  // Optional: tags this payment as an on-account advance against a
  // Contract when no invoice exists yet (backend/services/contractLedger.js).
  contractId: "" as string,
};

// ─── Form Field Label ──────────────────────────────────────────────────────────

export function FieldLabel({
  children,
  required,
}: {
  children: React.ReactNode;
  required?: boolean;
}) {
  return (
    <label className="block text-[0.6875rem] uppercase tracking-widest font-heading font-semibold text-muted-foreground mb-1.5">
      {children}
      {required && <span className="text-destructive ml-0.5">*</span>}
    </label>
  );
}

export function EmptyState() {
  return (
    <div className="text-center py-14 text-muted-foreground text-sm">
      <AlertCircle size={18} className="mx-auto mb-2 opacity-30" />
      No received payments yet. Click "Add Received Payment" to get started.
    </div>
  );
}

export interface CustomerOption {
  id: number;
  label: string;
}
