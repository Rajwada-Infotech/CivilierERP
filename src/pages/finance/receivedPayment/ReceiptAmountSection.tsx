// Received Payment form: amount and doc no, the bank reference (cheque / DD / UPI / transfer) and remarks.
// Moved out of ReceivedPayment.tsx as it was.
import React from "react";
import { BankNamePicker } from "@/components/finance/BankNamePicker";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { IndianRupee, Hash, Loader2, RefreshCw } from "lucide-react";
import { EMPTY_FORM, FieldLabel } from "./shared";
import { DateInput } from "@/components/ui/date-input";

export interface ReceiptAmountSectionProps {
  form: typeof EMPTY_FORM;
  setField: (key: keyof typeof EMPTY_FORM, value: string | boolean) => void;
  date: Date | undefined;
  editingId: string | null;
  activeFinYear: string;
  bankPickerKey: number;
  docNoLoading: boolean;
  docNoPreview: string;
  instrumentLabel: string;
  isInstrument: boolean;
  needsBankRef: boolean;
  recDocTypeId: number | null;
  refreshDocNo: (docTypeId: number | null, finYear: string) => Promise<void>;
}

export function ReceiptAmountSection({ form, setField, date, editingId, activeFinYear, bankPickerKey, docNoLoading, docNoPreview, instrumentLabel, isInstrument, needsBankRef, recDocTypeId, refreshDocNo }: ReceiptAmountSectionProps) {
  return (
    <>
    {/* Row 4: Amount + Doc No */}
    <div className="grid grid-cols-2 gap-4">
      <div>
        <FieldLabel required>Amount (₹)</FieldLabel>
        <div className="relative">
          <IndianRupee
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="number"
            className="pl-8 h-9 text-sm font-heading tabular-nums"
            placeholder="0.00"
            value={form.amount}
            onChange={(e) => setField("amount", e.target.value)}
          />
        </div>
      </div>
      <div>
        <FieldLabel>Document Number</FieldLabel>
        {docNoLoading ? (
          <div className="h-9 flex items-center gap-2 px-3 text-sm text-muted-foreground border border-input rounded-md bg-muted/30">
            <Loader2 size={13} className="animate-spin shrink-0" />
            Generating…
          </div>
        ) : (
          <div
            className={cn(
              "h-9 flex items-center justify-between gap-2 px-3 rounded-md border font-heading font-semibold text-sm",
              docNoPreview || form.docNo
                ? "border-foreground/40 bg-primary/10 text-foreground"
                : "border-input bg-muted/30 text-muted-foreground font-normal",
            )}
          >
            <span className="flex items-center gap-2 truncate">
              <Hash size={13} className="shrink-0 opacity-60" />
              <span className="truncate">
                {docNoPreview ||
                  form.docNo ||
                  (recDocTypeId ? "Auto-assigned" : "Resolving…")}
              </span>
            </span>
            {(docNoPreview || form.docNo) && !editingId && (
              <button
                onClick={() =>
                  refreshDocNo(
                    recDocTypeId,
                    form.finYear || activeFinYear,
                  )
                }
                className="text-muted-foreground hover:text-foreground transition-colors shrink-0"
                title="Refresh"
              >
                <RefreshCw size={12} />
              </button>
            )}
          </div>
        )}
        <p className="text-[0.625rem] text-muted-foreground mt-1 font-heading tabular-nums">
          REC / 000001 / {form.finYear || activeFinYear} — locked on
          save
        </p>
      </div>
    </div>

    {/* Row 5: Bank ref (conditional) */}
    {needsBankRef && (
      <div className="grid grid-cols-2 gap-4">
        {isInstrument ? (
          <div>
            <FieldLabel>{instrumentLabel} Number</FieldLabel>
            <Input
              className="h-9 text-sm"
              placeholder={`${instrumentLabel} No.`}
              value={form.checkNumber}
              onChange={(e) =>
                setField("checkNumber", e.target.value)
              }
            />
            <div className="flex items-end gap-2 mt-2">
              <div className="flex-1">
                <FieldLabel>{instrumentLabel} Date</FieldLabel>
                <DateInput
                  className="h-9 text-sm"
                  value={form.chequeDate ?? ""}
                  onChange={(e) => {
                    const date = e.target.value;
                    setField("chequeDate", date);
                    // Auto-flag as post-dated when the cheque date
                    // is in the future — same convention the
                    // outgoing Payment page already uses for
                    // PIsPostDated, applied here for parity. A
                    // Demand Draft is prepaid, so it's never
                    // treated as post-dated.
                    if (form.mode === "Demand Draft") {
                      setField("isPostDated", false);
                      return;
                    }
                    const today = new Date().toISOString().slice(0, 10);
                    setField("isPostDated", !!date && date > today);
                  }}
                />
              </div>
              {form.mode === "Cheque" && (
                <label className="flex items-center gap-1.5 h-9 text-xs text-muted-foreground select-none">
                  <input
                    type="checkbox"
                    checked={form.isPostDated}
                    onChange={(e) => setField("isPostDated", e.target.checked)}
                  />
                  Post-dated
                </label>
              )}
            </div>
          </div>
        ) : (
          <div>
            <FieldLabel>Transaction / UTR Ref</FieldLabel>
            <Input
              className="h-9 text-sm"
              placeholder="Transaction ID / UTR"
              value={form.transactionId}
              onChange={(e) =>
                setField("transactionId", e.target.value)
              }
            />
          </div>
        )}
        <div>
          <FieldLabel>Customer Bank Name</FieldLabel>
          <BankNamePicker
            key={bankPickerKey}
            value={form.bankName}
            onChange={(v) => setField("bankName", v)}
            placeholder="Select customer's bank…"
            otherPlaceholder="Bank of customer"
          />
        </div>
      </div>
    )}

    {/* Row 6: Remarks */}
    <div>
      <FieldLabel>Remarks</FieldLabel>
      <textarea
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-1 focus:ring-ring min-h-[80px]"
        placeholder="Optional remarks or notes…"
        value={form.remarks}
        onChange={(e) => setField("remarks", e.target.value)}
      />
    </div>
    </>
  );
}
