// Received Payment: the Loan Repayment details dialog (EMIs or a lump sum, late fee, notes). Moved out of
// ReceivedPayment.tsx as it was.
import React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { Landmark } from "lucide-react";
import { EMPTY_FORM, FieldLabel } from "./shared";
import { type PayableEmi } from "@/api/loanSanctionApi";
import { formatINR } from "@/utils/formatCurrency";

export interface LoanPaymentDetailsDialogProps {
  loanPaymentDetailsOpen: boolean;
  setLoanPaymentDetailsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  selectedLoanEmi: PayableEmi | null;
  loanSiblingEmis: PayableEmi[];
  selectedLoanEmiIds: number[];
  toggleLoanEmiSelected: (emiId: number) => void;
  loanPayMode: "emis" | "lumpsum";
  setLoanPayMode: React.Dispatch<React.SetStateAction<"emis" | "lumpsum">>;
  loanLumpSumAmount: string;
  setLoanLumpSumAmount: React.Dispatch<React.SetStateAction<string>>;
  loanLateFee: string;
  setLoanLateFee: React.Dispatch<React.SetStateAction<string>>;
  loanPaymentNotes: string;
  setLoanPaymentNotes: React.Dispatch<React.SetStateAction<string>>;
  loanOutstandingTotal: number;
  setForm: React.Dispatch<React.SetStateAction<typeof EMPTY_FORM>>;
}

export function LoanPaymentDetailsDialog({ loanPaymentDetailsOpen, setLoanPaymentDetailsOpen, selectedLoanEmi, loanSiblingEmis, selectedLoanEmiIds, toggleLoanEmiSelected, loanPayMode, setLoanPayMode, loanLumpSumAmount, setLoanLumpSumAmount, loanLateFee, setLoanLateFee, loanPaymentNotes, setLoanPaymentNotes, loanOutstandingTotal, setForm }: LoanPaymentDetailsDialogProps) {
  return (
    <>
    {/* ── Loan Repayment details — EMIs / lump sum, late fee, notes ──────── */}
    <Dialog
      open={loanPaymentDetailsOpen}
      onOpenChange={(o) => {
        if (!o) setLoanPaymentDetailsOpen(false);
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="font-heading text-base flex items-center gap-2">
            <Landmark size={16} className="text-primary" />
            Loan Repayment — {selectedLoanEmi?.LoanNo}
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            {selectedLoanEmi?.BorrowerName}
          </DialogDescription>
        </DialogHeader>
        {selectedLoanEmi && (
          <div className="space-y-4 py-1">
            <div className="flex rounded-lg border border-border p-0.5 bg-muted/30 w-fit">
              <button
                type="button"
                onClick={() => setLoanPayMode("emis")}
                className={cn(
                  "px-3 py-1 rounded-md text-xs font-medium transition-colors",
                  loanPayMode === "emis" ? "bg-card shadow-sm text-primary border border-border" : "text-muted-foreground hover:text-foreground",
                )}
              >
                Select EMIs
              </button>
              <button
                type="button"
                onClick={() => {
                  setLoanPayMode("lumpsum");
                  if (!loanLumpSumAmount) {
                    setLoanLumpSumAmount(String(loanOutstandingTotal));
                    setForm((f) => ({ ...f, amount: String(loanOutstandingTotal) }));
                  }
                }}
                className={cn(
                  "px-3 py-1 rounded-md text-xs font-medium transition-colors",
                  loanPayMode === "lumpsum" ? "bg-card shadow-sm text-primary border border-border" : "text-muted-foreground hover:text-foreground",
                )}
              >
                Lump Sum
              </button>
            </div>

            {loanPayMode === "emis" ? (
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {loanSiblingEmis.map((e) => {
                  const checked = selectedLoanEmiIds.includes(e.EMIId);
                  return (
                    <label
                      key={e.EMIId}
                      className={cn(
                        "flex items-center justify-between gap-3 px-3 py-2 rounded-lg border cursor-pointer transition-colors",
                        checked ? "border-foreground/40 bg-primary/10" : "border-border hover:bg-muted/30",
                      )}
                    >
                      <span className="flex items-center gap-2 text-xs">
                        <input type="checkbox" checked={checked} onChange={() => toggleLoanEmiSelected(e.EMIId)} className="accent-foreground" />
                        Installment #{e.InstallmentNo}
                        {e.IsOverdue && <span className="text-[0.625rem] font-semibold text-destructive">OVERDUE</span>}
                      </span>
                      <span className="font-heading tabular-nums text-xs font-medium">{formatINR(Number(e.EMIAmount))}</span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <div>
                <FieldLabel>Lump Sum Amount</FieldLabel>
                <Input
                  type="number"
                  value={loanLumpSumAmount}
                  onChange={(e) => {
                    setLoanLumpSumAmount(e.target.value);
                    setForm((f) => ({ ...f, amount: e.target.value }));
                  }}
                  className="h-9 text-sm"
                />
                <p className="text-[0.6875rem] text-muted-foreground mt-1">
                  Outstanding on this loan: <span className="font-heading tabular-nums font-medium text-foreground/80">{formatINR(loanOutstandingTotal)}</span>
                </p>
              </div>
            )}

            <div>
              <FieldLabel>Late Fee (optional)</FieldLabel>
              <Input
                type="number"
                value={loanLateFee}
                onChange={(e) => setLoanLateFee(e.target.value)}
                placeholder="0.00"
                className="h-9 text-sm"
              />
            </div>
            <div>
              <FieldLabel>Notes (optional)</FieldLabel>
              <Input
                value={loanPaymentNotes}
                onChange={(e) => setLoanPaymentNotes(e.target.value)}
                className="h-9 text-sm"
              />
            </div>
          </div>
        )}
        <DialogFooter>
          <Button size="sm" onClick={() => setLoanPaymentDetailsOpen(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}
