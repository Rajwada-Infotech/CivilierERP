// Received Payment form: loan EMIs due to this company and bank / customer loans not yet disbursed, to link the
// receipt to one. Moved out of ReceivedPayment.tsx as it was.
import React from "react";
import { cn } from "@/lib/utils";
import { Loader2, Landmark } from "lucide-react";
import { EMPTY_FORM } from "./shared";
import { type PayableEmi, type UndisbursedIncomingLoan } from "@/api/loanSanctionApi";
import { formatINR } from "@/utils/formatCurrency";

export interface LoanLinkSectionProps {
  form: typeof EMPTY_FORM;
  editingId: string | null;
  loanEmiOptions: PayableEmi[];
  loanEmisLoading: boolean;
  selectedLoanEmi: PayableEmi | null;
  selectedLoanEmiIds: number[];
  handleLoanEmiSelect: (emi: PayableEmi) => void;
  clearLoanEmiLink: () => void;
  loanPayMode: "emis" | "lumpsum";
  setLoanPaymentDetailsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  undisbursedBankLoans: UndisbursedIncomingLoan[];
  undisbursedBankLoansLoading: boolean;
  disbursingBankLoan: UndisbursedIncomingLoan | null;
  setDisbursingBankLoan: React.Dispatch<React.SetStateAction<UndisbursedIncomingLoan | null>>;
  handleSelectBankLoanDisbursement: (loan: UndisbursedIncomingLoan) => void;
}

export function LoanLinkSection({ form, editingId, loanEmiOptions, loanEmisLoading, selectedLoanEmi, selectedLoanEmiIds, handleLoanEmiSelect, clearLoanEmiLink, loanPayMode, setLoanPaymentDetailsOpen, undisbursedBankLoans, undisbursedBankLoansLoading, disbursingBankLoan, setDisbursingBankLoan, handleSelectBankLoanDisbursement }: LoanLinkSectionProps) {
  return (
    <>
    {/* Loan EMIs — any loan repayment this company is due to
        settle (Customer Loan/Inter-Company as lender, Bank
        Loan as borrower). Only shows once a company with
        outstanding EMIs is picked. */}
    {form.companyId && !editingId && (loanEmisLoading || loanEmiOptions.length > 0) && (
      <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
        <p className="text-[0.6875rem] uppercase tracking-widest font-heading font-semibold text-muted-foreground">
          Settle a Loan Repayment
        </p>
        {loanEmisLoading ? (
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            <Loader2 size={12} className="animate-spin" /> Checking for outstanding loan EMIs…
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {Array.from(new Map(loanEmiOptions.map((e) => [e.LoanId, e])).values()).map((emi) => (
              <button
                key={emi.LoanId}
                type="button"
                onClick={() => handleLoanEmiSelect(emi)}
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1.5 rounded-none text-xs font-medium border transition-colors",
                  selectedLoanEmi?.LoanId === emi.LoanId
                    ? "border-foreground/40 bg-primary/10 text-foreground"
                    : "border-border bg-background text-muted-foreground hover:border-foreground",
                )}
              >
                <Landmark size={11} />
                {emi.LoanNo} — {emi.LoanType === "Bank Loan" || (emi.LoanType === "Customer Loan" && !!emi.BorrowerCompanyName) ? emi.LenderName : emi.BorrowerName}
              </button>
            ))}
          </div>
        )}
        {selectedLoanEmi && (
          <div className="flex items-center justify-between gap-2 pt-1">
            <p className="text-[0.6875rem] text-muted-foreground">
              {loanPayMode === "lumpsum"
                ? "Lump sum"
                : `${selectedLoanEmiIds.length} EMI${selectedLoanEmiIds.length === 1 ? "" : "s"} selected`}
              {" · "}
              <span className="font-heading tabular-nums font-medium text-foreground/80">{formatINR(Number(form.amount) || 0)}</span>
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setLoanPaymentDetailsOpen(true)}
                className="text-[0.6875rem] font-medium text-primary hover:underline"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={clearLoanEmiLink}
                className="text-[0.6875rem] font-medium text-muted-foreground hover:text-destructive"
              >
                Clear
              </button>
            </div>
          </div>
        )}
      </div>
    )}

    {/* Bank Loans / Customer-to-Company Customer Loans not yet
        disbursed — "we are the BORROWER, money comes IN from an
        external party" (a bank, or now a customer — migration
        402). Selecting one pre-fills counterparty + amount;
        POST /:id/disburse links it once this Received Payment
        is saved. */}
    {form.companyId && !editingId && (undisbursedBankLoansLoading || undisbursedBankLoans.length > 0) && (
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
        <p className="text-[0.6875rem] uppercase tracking-widest font-heading font-semibold text-amber-600 dark:text-amber-400">
          Disburse a Loan
        </p>
        {undisbursedBankLoansLoading ? (
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            <Loader2 size={12} className="animate-spin" /> Checking for undisbursed loans…
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {undisbursedBankLoans.map((loan) => (
              <button
                key={loan.LoanId}
                type="button"
                onClick={() => handleSelectBankLoanDisbursement(loan)}
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1.5 rounded-none text-xs font-medium border transition-colors",
                  disbursingBankLoan?.LoanId === loan.LoanId
                    ? "border-amber-500/50 bg-[#ffe2021a] text-amber-700 dark:text-amber-400"
                    : "border-border bg-background text-muted-foreground hover:border-amber-500/40",
                )}
              >
                <Landmark size={11} />
                {loan.LoanNo} — {formatINR(loan.Amount)}{loan.LenderName ? ` from ${loan.LenderName}` : ""}
              </button>
            ))}
          </div>
        )}
        {disbursingBankLoan && (
          <div className="flex items-center justify-between gap-2 pt-1">
            <p className="text-[0.6875rem] text-amber-700 dark:text-amber-400">
              Disbursing <span className="font-semibold">{disbursingBankLoan.LoanNo}</span> — fill in the deposit bank/mode below, then Save.
            </p>
            <button
              type="button"
              onClick={() => setDisbursingBankLoan(null)}
              className="text-[0.6875rem] font-medium text-muted-foreground hover:text-destructive shrink-0"
            >
              Clear
            </button>
          </div>
        )}
      </div>
    )}
    </>
  );
}
