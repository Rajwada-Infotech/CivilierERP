// Payment form, section 1 before a booking is linked: Company, Project / Site, Payee and TDS picked by hand. Moved out
// of Payment.tsx as it was.
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import React from "react";
import { formatINR as formatINRWhole } from "@/utils/formatCurrency";
import { ChevronDown, Building2, FolderKanban, Search } from "lucide-react";
import type { PaymentRecord } from "../types";
import { Field, ReadOnlyField } from "../components/FormFields";
import type { SupplierOption, CompanyOption, ProjectOption } from "../types";

const formatINR = (value: unknown, options?: { decimals?: number }) => formatINRWhole(value, { decimals: 2, ...options });

export interface PaymentPartyFieldsProps {
  form: Omit<PaymentRecord, "id">;
  set: <K extends keyof Omit<PaymentRecord, "id">>(field: K, value: Omit<PaymentRecord, "id">[K]) => void;
  companyOptions: CompanyOption[];
  projectOptions: ProjectOption[];
  isProjectVisibleToCompany: (p: { company_id?: number | null; tagged_company_ids?: string | null }, companyId: string | number) => boolean;
  supplierOptions: SupplierOption[];
  partyGroups: { label: string; parties: SupplierOption[] }[];
  mergedProjectNames: string[];
  renderTdsField: () => React.ReactNode;
}

export function PaymentPartyFields({ form, set, companyOptions, projectOptions, isProjectVisibleToCompany, supplierOptions, partyGroups, mergedProjectNames, renderTdsField }: PaymentPartyFieldsProps) {
  return (
    <>
    {!form.expenseRef && (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-1">
        <Field label="Company">
          <div className="relative">
            <Building2
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <select
              value={(() => {
                const asNum = parseInt(form.company, 10);
                if (
                  !isNaN(asNum) &&
                  String(asNum) === form.company.trim()
                )
                  return String(asNum);
                const matched = companyOptions.find(
                  (c) => c.label === form.company,
                );
                return matched ? String(matched.id) : "";
              })()}
              onChange={(e) => {
                const id = e.target.value;
                const label =
                  companyOptions.find((c) => String(c.id) === id)
                    ?.label || "";
                set("company", label);
                set("project", "");
                set("projectSite", "");
              }}
              className="w-full appearance-none pl-8 pr-7 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
            >
              <option value="">Select company…</option>
              {companyOptions.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.label}
                </option>
              ))}
            </select>
            <ChevronDown
              size={11}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
          </div>
        </Field>
        <Field label="Project / Site">
          {/* A merge across the company's projects names every one of them, not just the first. */}
          {mergedProjectNames.length > 1 ? (
            <div className="flex items-center gap-2">
              <FolderKanban size={13} className="text-muted-foreground shrink-0" />
              <ReadOnlyField value={mergedProjectNames.join(", ")} placeholder="" />
            </div>
          ) : (
          <div className="relative">
            <FolderKanban
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <select
              value={(() => {
                const matched = projectOptions.find(
                  (p) =>
                    p.label === form.project ||
                    p.label === form.projectSite,
                );
                return matched ? String(matched.id) : "";
              })()}
              onChange={(e) => {
                const id = e.target.value;
                const label =
                  projectOptions.find((p) => String(p.id) === id)
                    ?.label || "";
                set("project", label);
                set("projectSite", label);
              }}
              className="w-full appearance-none pl-8 pr-7 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
            >
              <option value="">Select project…</option>
              {(() => {
                const asNum = parseInt(form.company, 10);
                const companyId =
                  !isNaN(asNum) &&
                  String(asNum) === form.company.trim()
                    ? asNum
                    : (companyOptions.find(
                        (c) => c.label === form.company,
                      )?.id ?? null);
                return (
                  companyId
                    ? projectOptions.filter((p) =>
                        isProjectVisibleToCompany(p, companyId),
                      )
                    : projectOptions
                ).map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.label}
                  </option>
                ));
              })()}
            </select>
            <ChevronDown
              size={11}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
          </div>
          )}
        </Field>
        <Field
          label="Payee / Party"
          hint="Required for On Account tracking — who this payment is being made to"
        >
          {/* Searchable: type part of a name (or its group - Vendors, Contractors...) to narrow the list. */}
          <div className="relative">
            <SearchableNativeSelect
              value={form.partyId !== null ? String(form.partyId) : ""}
              searchPlaceholder="Search party…"
              onChange={(e) => {
                const id = e.target.value;
                const opt = supplierOptions.find((s) => String(s.id) === id);
                set("partyId", id ? Number(id) : null);
                set("paidTo", opt?.label || "");
              }}
            >
              <option value="">Select party…</option>
              {partyGroups.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.parties.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </SearchableNativeSelect>
          </div>
        </Field>
        {renderTdsField()}
      </div>
    )}
    </>
  );
}
