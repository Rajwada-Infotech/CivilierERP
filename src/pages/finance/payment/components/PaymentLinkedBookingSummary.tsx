// Payment form, section 1 once a booking is linked: expense-head payment, the auto-fill banner, TDS notes, the linked
// booking's company / project / party fields and its GRNs. Moved out of Payment.tsx as it was.
import React from "react";
import { formatINR as formatINRWhole } from "@/utils/formatCurrency";
import { AlertCircle, FileText, Building2, FolderKanban, Truck, Users } from "lucide-react";
import type { ExpenseOption, PaymentRecord, GRNRef, ReissueCtx, InvoiceTdsPreview } from "../types";
import { Field, ReadOnlyField, AutoFillBanner } from "../components/FormFields";
import { ExpenseHeadAllocationEditor } from "@/pages/material/ExpenseBooking/ExpenseHeadAllocationEditor";
import type { CompanyOption } from "../types";

const formatINR = (value: unknown, options?: { decimals?: number }) => formatINRWhole(value, { decimals: 2, ...options });

export interface PaymentLinkedBookingSummaryProps {
  form: Omit<PaymentRecord, "id">;
  set: <K extends keyof Omit<PaymentRecord, "id">>(field: K, value: Omit<PaymentRecord, "id">[K]) => void;
  companyOptions: CompanyOption[];
  expenseOptions: ExpenseOption[];
  selectedContract: any | null;
  clearContractLink: () => void;
  clearExpenseLink: () => void;
  invoiceTdsPreview: InvoiceTdsPreview | null;
  linkedGRNs: GRNRef[];
  reissueCtx: ReissueCtx | null;
  renderTdsField: () => React.ReactNode;
  showExpenseHeadPayment: boolean;
  setShowExpenseHeadPayment: React.Dispatch<React.SetStateAction<boolean>>;
}

export function PaymentLinkedBookingSummary({ form, set, companyOptions, expenseOptions, selectedContract, clearContractLink, clearExpenseLink, invoiceTdsPreview, linkedGRNs, reissueCtx, renderTdsField, showExpenseHeadPayment, setShowExpenseHeadPayment }: PaymentLinkedBookingSummaryProps) {
  return (
    <>
    {/* Direct Expense Payment (migration 303) — an alternative to
        picking a Party above: split the payment across one or
        more Expense Heads instead, debited directly with no
        counter-party at all (e.g. paying a courier or bank
        charge with no invoice/vendor on file). */}
    {!form.expenseRef && !selectedContract && (() => {
      const expanded = showExpenseHeadPayment || (form.expenseHeadAllocations?.length ?? 0) > 0;
      return (
        <div className="space-y-2">
          {!expanded ? (
            <button
              type="button"
              onClick={() => setShowExpenseHeadPayment(true)}
              className="text-[0.6875rem] text-primary underline underline-offset-2 hover:opacity-80 transition-opacity"
            >
              or pay Expense Head(s) directly →
            </button>
          ) : (
            <Field
              label="Expense Head"
              hint="Pay one or more ledger heads directly — no party required. Must add up to the amount below."
            >
              <ExpenseHeadAllocationEditor
                rows={form.expenseHeadAllocations ?? []}
                onChange={(rows) => set("expenseHeadAllocations", rows)}
                targetAmount={form.amount ?? 0}
              />
              {(form.expenseHeadAllocations?.length ?? 0) === 0 && (
                <button
                  type="button"
                  onClick={() => setShowExpenseHeadPayment(false)}
                  className="mt-1.5 text-[0.6875rem] text-muted-foreground hover:text-foreground transition-colors"
                >
                  Cancel — pay a Party instead
                </button>
              )}
            </Field>
          )}
        </div>
      );
    })()}

    {form.expenseRef && selectedContract && (
      <AutoFillBanner
        docNo={selectedContract.DocNo || form.expenseRef}
        label="Linked to contract"
        onClear={clearContractLink}
      />
    )}

    {form.expenseRef && !selectedContract && (
      <AutoFillBanner
        docNo={form.expenseRef}
        onClear={clearExpenseLink}
      />
    )}

    {/* TDS (migration 304) — invoice-linked payment always
        inherits the invoice's own snapshot read-only; this is
        a live preview of exactly what will be applied (or what
        will block the save) on save, from the same resolver. */}
    {form.expenseRef && !selectedContract && invoiceTdsPreview?.blocked && (
      <div className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3">
        <AlertCircle size={14} className="text-destructive shrink-0 mt-0.5" />
        <p className="text-xs text-destructive">
          {invoiceTdsPreview.message || "TDS is due on this invoice but none was selected — please correct the invoice before paying it."}
        </p>
      </div>
    )}
    {form.expenseRef && !selectedContract && !invoiceTdsPreview?.blocked && invoiceTdsPreview?.thresholdMet && (invoiceTdsPreview.tdsAmount ?? 0) > 0 && (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/25 bg-amber-500/5 px-4 py-3">
        <div className="flex items-center gap-2 text-xs text-foreground">
          <span>
            TDS <span className="font-semibold">{invoiceTdsPreview.tdsName || invoiceTdsPreview.tdsNature}</span>
            {invoiceTdsPreview.tdsPercentage != null && <span className="text-muted-foreground"> — {invoiceTdsPreview.tdsPercentage}%</span>}
            {" "}(inherited from invoice)
          </span>
        </div>
        <span className="text-xs font-heading tabular-nums text-muted-foreground whitespace-nowrap">
          TDS {formatINR(invoiceTdsPreview.tdsAmount)} · Net {formatINR(Math.max(0, (form.amount || 0) - invoiceTdsPreview.tdsAmount))}
        </span>
      </div>
    )}

    {form.expenseRef && selectedContract && (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-1">
        <Field label="Company">
          <div className="flex items-center gap-2">
            <Building2
              size={13}
              className="text-muted-foreground shrink-0"
            />
            <ReadOnlyField
              value={form.company}
              placeholder="From contract"
            />
          </div>
        </Field>
        <Field label="Project / Site">
          <div className="flex items-center gap-2">
            <FolderKanban
              size={13}
              className="text-muted-foreground shrink-0"
            />
            <ReadOnlyField
              value={form.projectSite}
              placeholder="From contract"
            />
          </div>
        </Field>
        <Field label="Contractor">
          <div className="flex items-center gap-2">
            <Users
              size={13}
              className="text-muted-foreground shrink-0"
            />
            <ReadOnlyField
              value={selectedContract.ContactPerson || form.paidTo || ""}
              placeholder="From contract"
            />
          </div>
        </Field>
        <Field label="Contract Doc No">
          <div className="flex items-center gap-2">
            <FileText
              size={13}
              className="text-muted-foreground shrink-0"
            />
            <ReadOnlyField
              value={selectedContract.DocNo || form.expenseRef}
              placeholder="Auto-fetched"
            />
          </div>
        </Field>
        {renderTdsField()}
      </div>
    )}

    {form.expenseRef && !selectedContract && (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-1">
        <Field label="Company">
          <div className="flex items-center gap-2">
            <Building2
              size={13}
              className="text-muted-foreground shrink-0"
            />
            <ReadOnlyField
              value={(() => {
                // form.company may be a raw ID string if ECompanyName was blank
                const asNum = parseInt(form.company, 10);
                if (
                  !isNaN(asNum) &&
                  String(asNum) === form.company.trim()
                ) {
                  return (
                    companyOptions.find((c) => c.id === asNum)
                      ?.label || form.company
                  );
                }
                return form.company;
              })()}
              placeholder="From expense booking"
            />
          </div>
        </Field>
        <Field label="Project / Site">
          <div className="flex items-center gap-2">
            <FolderKanban
              size={13}
              className="text-muted-foreground shrink-0"
            />
            <ReadOnlyField
              value={form.projectSite}
              placeholder="From linked GRN"
            />
          </div>
        </Field>
        <Field label="Supplier / Party">
          <div className="flex items-center gap-2">
            <FolderKanban
              size={13}
              className="text-muted-foreground shrink-0"
            />
            <ReadOnlyField
              value={
                expenseOptions.find((o) => o.id === form.expenseId)
                  ?.supplierName || form.paidTo || ""
              }
              placeholder={reissueCtx ? "—" : "From expense booking"}
            />
          </div>
        </Field>
        <Field label="Doc Type">
          <div className="flex items-center gap-2">
            <FileText
              size={13}
              className="text-muted-foreground shrink-0"
            />
            <ReadOnlyField
              value={form.docType}
              placeholder="From expense booking"
            />
          </div>
        </Field>
      </div>
    )}

    {form.expenseRef && linkedGRNs.length > 0 && (
      <div className="mt-3">
        <div className="rounded-xl border border-foreground/40 bg-primary/10 px-4 py-3 space-y-2">
          <div className="flex items-center gap-2 text-xs font-heading font-semibold text-foreground">
            <Truck size={12} /> Linked GRNs ({linkedGRNs.length})
          </div>
          <div className="flex flex-wrap gap-2">
            {linkedGRNs.map((g) => (
              <div
                key={g.GRNID}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-foreground/40 bg-background text-xs"
              >
                <Truck
                  size={11}
                  className="text-foreground shrink-0"
                />
                <span className="font-heading tabular-nums font-semibold text-foreground">
                  {g.GRNNo}
                </span>
                {g.PONumber && (
                  <span className="text-muted-foreground hidden sm:inline">
                    · PO: {g.PONumber}
                  </span>
                )}
                {g.GRNDate && (
                  <span className="text-muted-foreground">
                    {g.GRNDate.slice(0, 10)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    )}
    </>
  );
}
