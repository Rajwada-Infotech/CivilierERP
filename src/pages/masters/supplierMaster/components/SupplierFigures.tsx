import { RULE } from "../constants";
import type { Supplier } from "../types";

/** The four counts above the form. */
export function SupplierFigures({ suppliers }: { suppliers: Supplier[] }) {
  return (
    <div className="bg-card" style={{ border: RULE }}>
      <div className="statrow four" style={{ padding: "16px 16px 18px" }}>
        {[
          { label: "Vendors", value: suppliers.length, note: "in all" },
          { label: "Active", value: suppliers.filter((s) => s.LHeadStatus).length, note: "open for booking" },
          { label: "GST registered", value: suppliers.filter((s) => s.LGSTType === "Registered").length, note: "raise GST bills" },
          { label: "TDS applicable", value: suppliers.filter((s) => s.IsTdsApplicable).length, note: "tax deducted at source" },
        ].map((x) => (
          <div key={x.label}>
            <p className="label">{x.label}</p>
            <p className="figure" style={{ fontSize: "clamp(18px, 2vw, 26px)", marginTop: 9 }}>{x.value.toLocaleString("en-IN")}</p>
            <p style={{ fontSize: 11.5, color: "var(--graphite)", marginTop: 6 }}>{x.note}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
