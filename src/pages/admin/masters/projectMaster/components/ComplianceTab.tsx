import { Loader2, Shield } from "lucide-react";
import type { Project } from "../types";
import type { ProjectFields } from "./ProjectFields";

interface ComplianceTabProps {
  form: Project;
  fields: ProjectFields;
  complianceLoading: boolean;
}

/** Form, Compliance tab: GST / PAN / TAN / trade licence, read from the selected company. */
export function ComplianceTab({ form, fields, complianceLoading }: ComplianceTabProps) {
  const { fi } = fields;
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3 p-3 border border-dashed border-foreground/50">
        <Shield
          size={15}
          className="text-foreground mt-0.5 shrink-0"
        />
        <p className="text-xs text-muted-foreground">
          These fields are automatically fetched from the linked{" "}
          <strong>Company Master</strong> when you select a company
          on the General tab. They are <em>read-only</em> here —
          update them in Company Master to reflect changes.
        </p>
      </div>

      {!form.companyId ? (
        <div className="py-10 text-center text-sm text-muted-foreground">
          Select a Company on the <strong>General</strong> tab to
          auto-populate compliance data.
        </div>
      ) : complianceLoading ? (
        <div className="py-10 flex justify-center">
          <Loader2
            size={20}
            className="animate-spin text-muted-foreground"
          />
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
          {fi("GSTIN (GST Identification Number)", "gst", "text", "", true)}
          {fi("GST Registration Date", "gstDate", "date", "", true)}
          {fi("PAN (Permanent Account Number)", "pan", "text", "", true)}
          {fi("TAN (Tax Deduction and Collection Account Number)", "tan", "text", "", true)}
          {fi(
            "Trade License Number",
            "tradeLicenseNo",
            "text",
            "",
            true,
          )}
        </div>
      )}
    </div>
  );
}
