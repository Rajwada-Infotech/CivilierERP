// Invoice form, Document Selection: pick the source document (PO / work order / work done / GRN / Other Expenses
// template), or show the linked one when editing. Moved out of MaterialExpenseBooking.tsx as it was.
import React from "react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { FileText } from "lucide-react";
import { Field } from "./FormPrimitives";
import type { ExpenseRecord } from "./types";
import { SectionHeader } from "./PickerPrimitives";
import { DocSelectorPanel } from "./DocSelectorPanel";
import type { CompanyOption, ProjectOption, POItem, WorkDoneItem, TodItem, SelectedDoc, GRNItem } from "./types";

export interface DocumentSelectionSectionProps {
  applyDoc: (doc: SelectedDoc) => void;
  applyMultiGRNDoc: (grns: GRNItem[]) => Promise<void>;
  bookedGRNIds: Set<number>;
  bookedPOIds: Set<number>;
  bookedWOPOIds: Set<number>;
  bookedWorkDoneIds: Set<number>;
  clearDoc: () => void;
  companyOptions: CompanyOption[];
  filterPOId: number | null;
  form: Omit<ExpenseRecord, "id">;
  grnList: GRNItem[];
  isEditing: boolean;
  loadingGRN: boolean;
  loadingPO: boolean;
  loadingTOD: boolean;
  loadingWOPO: boolean;
  loadingWorkDone: boolean;
  poList: POItem[];
  projectOptions: ProjectOption[];
  selectedDoc: SelectedDoc | null;
  set: <K extends keyof Omit<ExpenseRecord, "id">>(field: K, value: Omit<ExpenseRecord, "id">[K]) => void;
  setSelectedTod: React.Dispatch<React.SetStateAction<TodItem | null>>;
  showDocSection: boolean;
  suppliers: { id: number; label: string }[];
  todList: TodItem[];
  vendorLabel: string;
  woPOList: POItem[];
  workDoneList: WorkDoneItem[];
}

export function DocumentSelectionSection({ applyDoc, applyMultiGRNDoc, bookedGRNIds, bookedPOIds, bookedWOPOIds, bookedWorkDoneIds, clearDoc, companyOptions, filterPOId, form, grnList, isEditing, loadingGRN, loadingPO, loadingTOD, loadingWOPO, loadingWorkDone, poList, projectOptions, selectedDoc, set, setSelectedTod, showDocSection, suppliers, todList, vendorLabel, woPOList, workDoneList }: DocumentSelectionSectionProps) {
  return (
    <>
    {/* ── 1. Document Selection ──────────────────────────────── */}
    {showDocSection ? (
      <>
        <div className="space-y-3">
          <SectionHeader label="Document Selection" />
          {isEditing ? (
            <div className="flex items-center gap-2 px-3 py-2.5 rounded-lg border border-border bg-muted/30 text-xs">
              <span className="text-muted-foreground shrink-0">Source Document</span>
              <span className="font-mono font-semibold text-foreground">
                {form.eSourceType && form.eSourceType !== "TOD"
                  ? form.sourceDocNo || `${form.eSourceType}-${form.poId ?? ""}`
                  : "Direct Entry"}
              </span>
              <span className="ml-auto text-[0.625rem] text-muted-foreground italic">
                Locked — the source document can't be changed once a booking exists.
              </span>
            </div>
          ) : (
            <>
          <p className="text-[0.6875rem] text-muted-foreground -mt-1">
            Pick a Purchase Order, confirmed Work Done entry, or GRN
            to auto-fill booking details, or choose a document type
            from Other Expenses for standalone expense entries.
          </p>
          <DocSelectorPanel
            poList={poList}
            woPOList={woPOList}
            workDoneList={workDoneList}
            todList={todList}
            grnList={grnList}
            loadingPO={loadingPO}
            loadingWorkDone={loadingWorkDone}
            loadingWOPO={loadingWOPO}
            loadingTOD={loadingTOD}
            loadingGRN={loadingGRN}
            companyOptions={companyOptions}
            projectOptions={projectOptions}
            suppliers={suppliers}
            selected={selectedDoc}
            finYear={form.financialYear || undefined}
            filterCompanyId={form.companyId ?? null}
            filterProjectId={
              form.projectSite ? parseInt(form.projectSite) : null
            }
            filterFinYear={form.financialYear || null}
            filterSupplier={form.supplier || null}
            filterPOId={filterPOId}
            bookedPOIds={bookedPOIds}
            bookedWorkDoneIds={bookedWorkDoneIds}
            bookedWOPOIds={bookedWOPOIds}
            bookedGRNIds={bookedGRNIds}
            onSelect={applyDoc}
            onClear={clearDoc}
            onTodSelected={setSelectedTod}
            onSelectMultiGRN={applyMultiGRNDoc}
          />

          {/* Source chain banner */}
          {selectedDoc &&
            (selectedDoc.kind === "WORK_DONE" ||
              selectedDoc.kind === "WO_PO" ||
              selectedDoc.kind === "PO" ||
              selectedDoc.kind === "GRN") && (
              <div
                className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-medium ${selectedDoc.kind === "GRN" ? "border-foreground/40 bg-primary/10 text-foreground" : "border-foreground/40 bg-primary/10 text-foreground"}`}
              >
                <span className="shrink-0">←</span>
                <span className="font-mono font-semibold">
                  {selectedDoc.docNo}
                </span>
                {selectedDoc.vendorLabel && (
                  <>
                    <span className="text-muted-foreground">|</span>
                    <span className="text-foreground">
                      {selectedDoc.vendorLabel}
                    </span>
                  </>
                )}
                {selectedDoc.amount != null &&
                  selectedDoc.amount > 0 && (
                    <>
                      <span className="text-muted-foreground">|</span>
                      <span className="text-foreground font-semibold">
                        ₹{selectedDoc.amount.toLocaleString("en-IN")}
                      </span>
                    </>
                  )}
                <span
                  className={`ml-auto shrink-0 px-1.5 py-0.5 rounded text-[0.625rem] font-semibold ${selectedDoc.kind === "WORK_DONE" ? "bg-primary/10 text-foreground" : selectedDoc.kind === "GRN" ? "bg-primary/10 text-foreground" : "bg-primary/10 text-foreground"}`}
                >
                  {selectedDoc.kind === "WORK_DONE"
                    ? "Work Done"
                    : selectedDoc.kind === "GRN"
                      ? "GRN"
                      : "Purchase Order"}
                </span>
              </div>
            )}
            </>
          )}

          <Field
            label="Booking Reference"
            required
            hint={
              selectedDoc
                ? `Auto-filled from the selected ${selectedDoc.kind === "PO" ? "Purchase Order" : selectedDoc.kind === "WORK_DONE" ? "Work Done" : selectedDoc.kind === "GRN" ? "GRN" : "document"}.`
                : "Will be populated once you select a document above."
            }
          >
            <Input
              value={form.bookingReference}
              readOnly
              placeholder="Auto-filled from selected document"
              className="font-mono bg-muted/30 cursor-not-allowed"
            />
          </Field>
        </div>

        <div className="space-y-2">
          <Field
            label="Purpose of Expense Booking"
            hint={
              selectedDoc?.nameLabel
                ? "Auto-filled from selected document — editable"
                : undefined
            }
          >
            <Input
              value={form.bookingName}
              onChange={(e) => set("bookingName", e.target.value)}
              placeholder="e.g. Cement supply for Block A, Q1 contractor payment…"
            />
          </Field>
        </div>
      </>
    ) : (
      <div className="flex items-center gap-2 px-4 py-3 rounded-xl border border-dashed border-border/60 text-xs text-muted-foreground">
        <FileText size={13} className="shrink-0 opacity-40" />
        Select a company above to see matching documents.
      </div>
    )}
    </>
  );
}
