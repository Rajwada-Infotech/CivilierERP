// Received Payment form: date of receipt, fin year and mode, customer and deposit bank, and the optional contract.
// Moved out of ReceivedPayment.tsx as it was.
import type { CustomerOption } from "./shared";
import { CustomerCombobox } from "./CustomerCombobox";
import React from "react";
import { format } from "date-fns";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Landmark } from "lucide-react";
import { type PaymentMode, PAYMENT_MODES, EMPTY_FORM, FieldLabel } from "./shared";
import { type BankRecord } from "@/api/bankMasterApi";
import { type ContractOption } from "@/api/contractApi";
import { useFinYear } from "@/contexts/FinYearContext";
import { DateInput } from "@/components/ui/date-input";

export interface ReceiptPartySectionProps {
  form: typeof EMPTY_FORM;
  setForm: React.Dispatch<React.SetStateAction<typeof EMPTY_FORM>>;
  setField: (key: keyof typeof EMPTY_FORM, value: string | boolean) => void;
  date: Date | undefined;
  setDate: React.Dispatch<React.SetStateAction<Date | undefined>>;
  banks: BankRecord[];
  depositBanks: BankRecord[];
  contracts: ContractOption[];
  customers: CustomerOption[];
  finYearOptions: ReturnType<typeof useFinYear>["finYears"];
}

export function ReceiptPartySection({ form, setForm, setField, date, setDate, banks, depositBanks, contracts, customers, finYearOptions }: ReceiptPartySectionProps) {
  // The saved deposit bank stays an option even when it isn't one of this company's banks (a CRM receipt takes the
  // project's bank, which can sit under another company) — without it the picker shows blank for a bank that is set.
  const savedBank =
    form.depositBankId && !depositBanks.some((b) => String(b.BId) === form.depositBankId)
      ? banks.find((b) => String(b.BId) === form.depositBankId)
      : undefined;
  const bankOptions = savedBank ? [...depositBanks, savedBank] : depositBanks;
  const savedBankMissing = !!form.depositBankId && !bankOptions.some((b) => String(b.BId) === form.depositBankId);
  return (
    <>
    {/* Date of Receipt */}
    <div className="grid grid-cols-2 gap-4">
      <div>
        <FieldLabel required>Date of Receipt</FieldLabel>
        <DateInput
          value={date ? format(date, "yyyy-MM-dd") : ""}
          onChange={(e) =>
            setDate(
              e.target.value ? new Date(e.target.value) : undefined,
            )
          }
          className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring transition [&::-webkit-calendar-picker-indicator]:opacity-60 [&::-webkit-calendar-picker-indicator]:invert [&::-webkit-calendar-picker-indicator]:cursor-pointer"
        />
      </div>
    </div>

    {/* Row 2: Fin Year + Payment Mode */}
    <div className="grid grid-cols-2 gap-4">
      <div>
        <FieldLabel required>Financial Year</FieldLabel>
        <Select
          value={form.finYear}
          onValueChange={(v) => setField("finYear", v)}
        >
          <SelectTrigger className="h-9 text-sm">
            <SelectValue placeholder="Select fin year…" />
          </SelectTrigger>
          <SelectContent>
            {finYearOptions.map((fy) => (
              <SelectItem key={fy.id} value={fy.year}>
                {fy.year}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div>
        <FieldLabel required>Payment Type</FieldLabel>
        <Select
          value={form.mode}
          onValueChange={(v) => {
            // Cash never has a depositing bank -- clear any bank
            // picked while a different mode was selected instead
            // of silently submitting it alongside a cash receipt.
            if (v === "Cash") {
              setForm((f) => ({ ...f, mode: v as PaymentMode, depositBankId: "", depositBankName: "" }));
            } else {
              setField("mode", v as PaymentMode);
            }
          }}
        >
          <SelectTrigger className="h-9 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAYMENT_MODES.map((m) => (
              <SelectItem key={m} value={m}>{m}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>

    {/* Row 3: Customer + Deposit Bank */}
    <div className="grid grid-cols-2 gap-4">
      <div>
        <FieldLabel required>Customer Name</FieldLabel>
        <CustomerCombobox
          value={form.customerName}
          onChange={(v) => setField("customerName", v)}
          customers={customers}
        />
      </div>
      <div>
        <FieldLabel required={form.mode !== "Cash"}>Deposit Bank</FieldLabel>
        <Select
          value={form.depositBankId}
          disabled={!form.companyId || form.mode === "Cash"}
          onValueChange={(v) => {
            const bank = bankOptions.find(
              (b) => String(b.BId) === v,
            );
            setForm((f) => ({
              ...f,
              depositBankId: v,
              depositBankName: bank
                ? `${bank.BName}${bank.BBranch ? ` – ${bank.BBranch}` : ""}`
                : "",
            }));
          }}
        >
          <SelectTrigger className="h-9 text-sm">
            <SelectValue
              placeholder={
                form.mode === "Cash"
                  ? "Not applicable for cash"
                  : form.companyId
                  ? "Select deposit bank…"
                  : "Select company first"
              }
            />
          </SelectTrigger>
          <SelectContent>
            {/* Two accounts can share a brand name ("Axis Bank"
                at two branches), so every identifying detail is
                on the row — branch, masked A/C and IFSC. */}
            {bankOptions.map((b) => (
              <SelectItem key={b.BId} value={String(b.BId)}>
                <span className="flex items-start gap-2">
                  <Landmark
                    size={13}
                    className="text-muted-foreground mt-0.5 shrink-0"
                  />
                  <span className="flex flex-col leading-tight">
                    <span className="font-medium">
                      {b.BName}
                      {b.BBranch ? (
                        <span className="text-muted-foreground font-normal">
                          {" "}– {b.BBranch}
                        </span>
                      ) : null}
                    </span>
                    {(b.BAccountNumber || b.BIfscCode) && (
                      <span className="text-muted-foreground text-[0.625rem] font-heading tabular-nums">
                        {b.BAccountNumber
                          ? `A/C ••${b.BAccountNumber.slice(-4)}`
                          : ""}
                        {b.BAccountNumber && b.BIfscCode ? "  ·  " : ""}
                        {b.BIfscCode ?? ""}
                      </span>
                    )}
                  </span>
                </span>
              </SelectItem>
            ))}
            {savedBankMissing && (
              <SelectItem value={form.depositBankId}>{form.depositBankName || `Bank #${form.depositBankId}`}</SelectItem>
            )}
            {bankOptions.length === 0 && !savedBankMissing && (
              <div className="px-3 py-2 text-xs text-muted-foreground">
                No active banks found for this company
              </div>
            )}
          </SelectContent>
        </Select>
      </div>
    </div>

    {/* Row 3b: Contract (optional) — tags this payment as an
        on-account advance when no invoice exists yet. */}
    <div className="grid grid-cols-2 gap-4">
      <div>
        <FieldLabel>Contract (optional)</FieldLabel>
        <Select
          value={form.contractId}
          onValueChange={(v) => setField("contractId", v)}
        >
          <SelectTrigger className="h-9 text-sm">
            <SelectValue placeholder="Not linked to a contract" />
          </SelectTrigger>
          <SelectContent>
            {contracts.map((c) => (
              <SelectItem key={c.id} value={String(c.id)}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
    </>
  );
}
