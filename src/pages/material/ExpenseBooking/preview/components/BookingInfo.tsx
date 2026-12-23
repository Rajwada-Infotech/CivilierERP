import { CalendarDays, Truck, User, Package } from "lucide-react";
import type { SectionProps } from "../types";

/** Details tab — booking information and the vendor. */
export function BookingInfo({ previewRecord}: Pick<SectionProps, "previewRecord">) {
  return (
    <>
    {/* ── Section 1: Booking Info ── */}
    <div>
      <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
        <CalendarDays size={10} className="text-foreground" />
        Booking Information
      </p>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
        {([
          { label: "Booking Date", value: previewRecord.bookingDate },
          { label: "Created By", value: previewRecord.createdByName || "—" },
          { label: "Due Date", value: previewRecord.dueDate },
          { label: "Document Type", value: previewRecord.docTypeName || previewRecord.materialCategory },
          {
            label: "Source Document",
            // TOD (Other Expenses) is a direct/manual booking with no
            // actual source document — its eSourceId is just the
            // internal TypeOfDoc id used to build the doc-number
            // prefix, not a real linked record, so showing it as
            // "TOD-35" was a meaningless internal id, not a name.
            value: previewRecord.eSourceType === "TOD"
              ? "Direct Entry"
              : previewRecord.sourceDocNo
                || (previewRecord.purchaseOrderId ? `PO-${previewRecord.purchaseOrderId}` : null)
                || (previewRecord.workOrderId ? `WO-${previewRecord.workOrderId}` : null)
                || (previewRecord.eSourceType && previewRecord.eSourceId ? `${previewRecord.eSourceType}-${previewRecord.eSourceId}` : null),
            mono: true,
          },
          { label: "Company", value: previewRecord.companyName || (previewRecord.companyId ? `Company #${previewRecord.companyId}` : null) },
          { label: "Project / Site", value: previewRecord.projectName || (previewRecord.projectId ? `Project #${previewRecord.projectId}` : null) },
        ] as { label: string; value: any; mono?: boolean }[]).map(({ label, value, mono }) => (
          <div key={label} className="px-3 py-2.5 rounded-xl bg-muted/30 border border-border/50">
            <p className="text-[0.5625rem] uppercase tracking-widest text-muted-foreground mb-0.5">{label}</p>
            <p className={`text-xs font-semibold truncate ${mono ? "font-heading tabular-nums text-foreground" : "text-foreground"}`}>{value || "—"}</p>
          </div>
        ))}
      </div>
    </div>

    {/* ── Section 2: Vendor / Supplier ── */}
    <div className="border-t border-border/60 pt-4">
      <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
        <Truck
          size={10}
          className="text-foreground"
        />{" "}
        Vendor / Supplier
      </p>
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex-1 flex items-center gap-3 bg-muted/30 border border-border rounded-xl px-4 py-3">
          <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
            <User
              size={14}
              className="text-foreground"
            />
          </div>
          <div className="min-w-0">
            <p className="text-[0.625rem] text-muted-foreground uppercase tracking-wider">
              Supplier / Contractor
            </p>
            <p className="text-sm font-semibold truncate">
              {previewRecord.supplier || "—"}
            </p>
          </div>
        </div>
        {previewRecord.materialCategory && (
          <div className="flex-1 flex items-center gap-3 bg-muted/30 border border-border rounded-xl px-4 py-3">
            <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
              <Package size={14} className="text-foreground" />
            </div>
            <div className="min-w-0">
              <p className="text-[0.625rem] text-muted-foreground uppercase tracking-wider">
                Material Category
              </p>
              <p className="text-sm font-semibold truncate">
                {previewRecord.materialCategory}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
    </>
  );
}
