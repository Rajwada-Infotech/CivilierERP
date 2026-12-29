// Invoice form, Booking Information → Dates & Payment, Vendor Invoice and Accounting (cost centre, TDS).
// Moved out of MaterialExpenseBooking.tsx as it was.
import React from "react";
import { useTds } from "@/contexts/TdsContext";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { useCampaignNames } from "@/hooks/useLeadActivities";
import { Field } from "./FormPrimitives";
import { calculateTdsPreview, computeBreakdown, fmt } from "./helpers";
import type { ExpenseRecord } from "./types";
import { selectTriggerCls } from "./constants";
import { DateField } from "./PickerPrimitives";
import { computeGrnBd } from "./computeGrnBd";
import type { SelectedDoc, CostCenterOption, TdsEligibility } from "./types";

export interface DatesAccountingSectionProps {
  bd: ReturnType<typeof computeGrnBd> | ReturnType<typeof computeBreakdown>;
  costCenterOptions: CostCenterOption[];
  form: Omit<ExpenseRecord, "id">;
  isDirectPartyMode: boolean;
  paymentTermOptions: { Id: number; TermName: string; CreditDays: number | null }[];
  selectedDoc: SelectedDoc | null;
  set: <K extends keyof Omit<ExpenseRecord, "id">>(field: K, value: Omit<ExpenseRecord, "id">[K]) => void;
  tdsBaseAmount: number;
  tdsEligibility: TdsEligibility | null;
  tdsRecords: ReturnType<typeof useTds>["tdsRecords"];
}

export function DatesAccountingSection({ bd, costCenterOptions, form, isDirectPartyMode, paymentTermOptions, selectedDoc, set, tdsBaseAmount, tdsEligibility, tdsRecords }: DatesAccountingSectionProps) {
  const { data: campaigns = [] } = useCampaignNames(isDirectPartyMode);
  return (
    <>
    {/* ── Sub-section: Dates & Payment ── */}
    <div className="space-y-2">
      <p className="text-[0.625rem] uppercase tracking-widest font-semibold text-muted-foreground/60">Dates &amp; Payment</p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Field label="Booking Date" required>
          <DateField value={form.bookingDate} onChange={(val) => set("bookingDate", val)} />
        </Field>
        <Field label="Payment Term">
          <select
            className="w-full text-sm rounded-lg border border-border px-3 py-2.5 bg-background text-foreground focus:outline-none focus:border-foreground transition"
            value={form.paymentTermId ?? ""}
            onChange={(e) => {
              // Due Date is derived by the live effect above
              // (Vendor Invoice Date + Days) the moment this changes.
              const termId = e.target.value ? parseInt(e.target.value, 10) : null;
              set("paymentTermId", termId);
            }}
          >
            <option value="">— Select Payment Term —</option>
            {paymentTermOptions.map((t) => (
              <option key={t.Id} value={t.Id}>
                {t.TermName}{t.CreditDays != null ? ` (${t.CreditDays} days)` : ""}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Due Date">
          <DateField
            value={form.dueDate}
            min={form.bookingDate || undefined}
            onChange={(val) => {
              if (form.bookingDate && val && val < form.bookingDate) {
                toast.warning("The due date can't be before the booking date.");
                return;
              }
              set("dueDate", val);
            }}
          />
        </Field>
      </div>
    </div>

    {/* ── Sub-section: Vendor Invoice ── */}
    <div className="space-y-2">
      <p className="text-[0.625rem] uppercase tracking-widest font-semibold text-muted-foreground/60">Vendor Invoice</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Vendor Invoice No">
          <Input value={form.vendorInvoiceNo ?? ""} onChange={(e) => set("vendorInvoiceNo", e.target.value)} placeholder="Supplier invoice number" />
        </Field>
        <Field label="Vendor Invoice Date">
          <DateField value={form.vendorInvoiceDate ?? ""} onChange={(val) => set("vendorInvoiceDate", val)} placeholder="Select invoice date..." />
        </Field>
      </div>
    </div>

    {/* ── Sub-section: Accounting ── */}
    <div className="space-y-2">
      <p className="text-[0.625rem] uppercase tracking-widest font-semibold text-muted-foreground/60">Accounting</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field
          label="Cost Center"
          className={
            isDirectPartyMode
              ? undefined
              : "sm:col-span-2"
          }
          hint={selectedDoc?.projectId ? "Auto-filled from the selected document's project when a matching cost center exists" : "Select a cost center for expense allocation"}
        >
          <Select value={form.costCenter || "__none__"} onValueChange={(val) => set("costCenter", val === "__none__" ? "" : val)}>
            <SelectTrigger className={selectTriggerCls}>
              <SelectValue placeholder="Select cost center..." />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">-- None --</SelectItem>
              {costCenterOptions.map((cc) => {
                const value = `${cc.code} - ${cc.label}`;
                return <SelectItem key={cc.id} value={value}>{value}</SelectItem>;
              })}
            </SelectContent>
          </Select>
        </Field>
        {/* Which marketing campaign the bill is for: campaign spend in Sales Automation comes from here. */}
        {isDirectPartyMode && (campaigns.length > 0 || !!form.campaignId) && (
          <Field label="Marketing Campaign" hint="For an ad or agency bill. Its amount counts as the campaign's spend">
            <select
              value={form.campaignId ?? ""}
              onChange={(e) => set("campaignId", e.target.value ? Number(e.target.value) : null)}
              className="w-full text-sm rounded-lg border border-border px-3 py-2.5 bg-background text-foreground focus:outline-none focus:border-foreground transition"
            >
              <option value="">-- None --</option>
              {!!form.campaignId && !campaigns.some((c) => c.Id === form.campaignId) && <option value={form.campaignId}>{form.campaignName || "Campaign no longer active"}</option>}
              {campaigns.map((c) => <option key={c.Id} value={c.Id}>{c.Name}</option>)}
            </select>
          </Field>
        )}
        {/* TDS — only shown once the resolved supplier is
            actually TDS-eligible (Supplier/Contractor Master's
            TDS Applicable flag). Never mandatory here — the
            ₹30k single-bill / ₹1L yearly-cumulative threshold is
            only enforced later, at payment time. */}
        {isDirectPartyMode && tdsEligibility?.tdsApplicable && (
          <Field
            label="TDS"
            className="sm:col-span-2"
            hint={
              tdsEligibility.coveredByAdvance
                ? `TDS was already deducted on advance payments covering this whole invoice (₹${fmt(tdsEligibility.advanceCovered || 0)}) — no TDS can be deducted again`
                : (tdsEligibility.advanceCovered || 0) > 0
                ? `₹${fmt(tdsEligibility.advanceCovered || 0)} of this invoice was covered by advances that already had TDS — TDS applies only on the remaining ₹${fmt(tdsEligibility.tdsBase || 0)}`
                : tdsEligibility.thresholdMet
                ? "This supplier/contractor has crossed the TDS threshold — select the applicable TDS"
                : `Not yet required — ₹${tdsEligibility.cumulativeAmount.toLocaleString("en-IN")} booked this year so far; this party's limit is ₹${(tdsEligibility.singleBillThreshold ?? 30000).toLocaleString("en-IN")} per bill / ₹${(tdsEligibility.yearlyThreshold ?? 100000).toLocaleString("en-IN")} per year — optional`
            }
          >
            <div className="flex items-center gap-3">
              <select
                value={form.tdsId ?? ""}
                disabled={!!tdsEligibility.coveredByAdvance}
                onChange={(e) => {
                  const id = e.target.value ? Number(e.target.value) : null;
                  const rec = tdsRecords.find((t) => Number(t.id) === id);
                  set("tdsId", id);
                  set("tdsPercentage", rec?.percentage ?? null);
                  set("tdsAmount", rec ? calculateTdsPreview(tdsBaseAmount, rec.percentage) : 0);
                }}
                className="flex-1 appearance-none pl-3 pr-7 py-2.5 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary disabled:opacity-60"
              >
                <option value="">-- No TDS --</option>
                {tdsRecords.filter((t) => t.status).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name || t.nature} — {t.percentage}%
                  </option>
                ))}
              </select>
              {form.tdsId && (
                <span className="text-xs text-muted-foreground whitespace-nowrap">
                  TDS ₹{fmt(form.tdsAmount || 0)} · Net ₹{fmt(Math.max(0, bd.netAmount - (form.tdsAmount || 0)))}
                </span>
              )}
            </div>
          </Field>
        )}
      </div>
    </div>
    </>
  );
}
