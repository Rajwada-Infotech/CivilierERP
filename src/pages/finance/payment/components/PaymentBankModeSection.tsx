// Payment form: Bank Account, Payment Mode and the mode-specific fields (cheque / digital / cash). Moved out of Payment.tsx as it was.
import React from "react";
import { Banknote, ChevronDown, Landmark, Wallet, Hash, BookOpen, CalendarClock } from "lucide-react";
import type { BankOption, PaymentRecord, ReissueCtx } from "../types";
import { PAYMENT_MODES } from "../types";
import { Field, SectionHeader } from "../components/FormFields";
import { ModeInfoBanner } from "../components/ModeInfoBanner";
import { ChequePanel } from "../components/ChequePanel";
import { DigitalRefPanel } from "../components/DigitalRefPanel";
import { CardPanel } from "../components/CardPanel";

export interface PaymentBankModeSectionProps {
  form: Omit<PaymentRecord, "id">;
  set: <K extends keyof Omit<PaymentRecord, "id">>(field: K, value: Omit<PaymentRecord, "id">[K]) => void;
  banks: BankOption[];
  filteredBanks: BankOption[];
  handleBankSelect: (bankIdStr: string) => void;
  handleModeChange: (newMode: string) => void;
  isCashMode: boolean;
  isChequeMode: boolean;
  isDigitalMode: boolean;
  reissueCtx: ReissueCtx | null;
}

export function PaymentBankModeSection({ form, set, banks, filteredBanks, handleBankSelect, handleModeChange, isCashMode, isChequeMode, isDigitalMode, reissueCtx }: PaymentBankModeSectionProps) {
  return (
    <>
    {/* ── 3. Bank Account ── */}
    <div className="space-y-3">
      <SectionHeader icon={Landmark} label="Bank Account" />
      <Field
        label="Bank"
        required={isChequeMode || isDigitalMode}
        hint={
          isCashMode
            ? "Not applicable for cash payments."
            : isChequeMode
              ? "Required — used to filter cheque lots."
              : !form.mode
                ? "Pick a bank now, or after choosing a Payment Mode below — either order works."
                : "Bank account from which the transfer was made."
        }
      >
        <div className={`relative ${isCashMode ? "opacity-40 pointer-events-none" : ""}`}>
          <Landmark
            size={13}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
          />
          <select
            value={form.bankId ? String(form.bankId) : ""}
            onChange={(e) => handleBankSelect(e.target.value)}
            disabled={isCashMode}
            className="w-full appearance-none pl-8 pr-9 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary disabled:cursor-not-allowed"
          >
            <option value="">— Select bank account —</option>
            {filteredBanks.map((b) => (
              <option key={b.id} value={String(b.id)}>
                {b.label}
              </option>
            ))}
          </select>
          <ChevronDown
            size={14}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
          />
        </div>
        {!isCashMode &&
          form.bankId &&
          (() => {
            const selected = banks.find((b) => b.id === form.bankId);
            if (!selected) return null;
            const details = [
              selected.ifscCode && `IFSC: ${selected.ifscCode}`,
              selected.branch && `Branch: ${selected.branch}`,
              selected.accountType && `Type: ${selected.accountType}`,
            ].filter(Boolean);
            if (!details.length) return null;
            return (
              <p className="text-[0.6875rem] text-muted-foreground/70 mt-1 pl-1">
                {details.join(" · ")}
              </p>
            );
          })()}
      </Field>
    </div>

    {/* ── 4. Payment Mode ── */}
    <div className="space-y-3">
      <SectionHeader icon={Wallet} label="Payment Mode" />
      <Field label="Mode" required>
        <div className="flex flex-wrap gap-0">
          {PAYMENT_MODES.filter((m) => !reissueCtx || m !== "Cash").map((m) => {
            const active = form.mode === m;
            return (
              <button
                key={m}
                type="button"
                aria-pressed={active}
                onClick={() => handleModeChange(m)}
                className={`-ml-px first:ml-0 -mt-px px-3.5 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] border transition-colors ${
                  active
                    ? "relative z-[1] bg-foreground text-card border-foreground"
                    : "bg-card text-muted-foreground border-foreground/40 hover:text-foreground hover:bg-primary/10"
                }`}
              >
                {m}
              </button>
            );
          })}
        </div>
      </Field>

      {form.mode && <ModeInfoBanner mode={form.mode} />}
    </div>

    {/* ── 5. Mode-specific section ── */}

    {/* Cash — nothing extra, amount above is sufficient */}
    {isCashMode && (
      <div className="rounded-xl border border-foreground/40 bg-primary/10 px-4 py-3 flex items-center gap-2.5">
        <Banknote size={14} className="text-foreground shrink-0" />
        <p className="text-xs text-muted-foreground">
          Cash payment — enter the amount above and save.
        </p>
      </div>
    )}

    {/* Cheque / Post-Dated Cheque */}
    {isChequeMode && (
      <div className="space-y-3">
        <SectionHeader
          icon={BookOpen}
          label={
            form.mode === "Post-Dated Cheque"
              ? "Post-Dated Cheque Details"
              : "Cheque Details"
          }
          badge={
            form.mode === "Post-Dated Cheque" ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-none text-[0.625rem] font-heading font-semibold bg-muted/60 text-foreground ring-1 ring-border">
                <CalendarClock size={9} /> Scheduled
              </span>
            ) : null
          }
        />
        <ChequePanel
          bankId={form.bankId}
          form={form}
          set={set}
          isPostDated={form.mode === "Post-Dated Cheque"}
        />
      </div>
    )}

    {/* NEFT / UPI / RTGS / IMPS / Card */}
    {isDigitalMode && (
      <div className="space-y-3">
        <SectionHeader icon={Hash} label={`${form.mode} Reference`} />
        {form.mode === "Card" && (
          <CardPanel bankId={form.bankId} form={form} set={set} />
        )}
        <DigitalRefPanel mode={form.mode} form={form} set={set} />
      </div>
    )}
    </>
  );
}
