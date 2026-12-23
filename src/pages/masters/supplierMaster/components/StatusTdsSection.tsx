import { INPUT_CLS, LBL } from "../constants";
import type { SectionProps } from "../types";

/** Active switch, TDS applicable, TDS limit and this vendor's own limits. */
export function StatusTdsSection({ form, setForm }: SectionProps) {
  return (
    <div className="flex flex-wrap items-center gap-6 pt-1">
      {/* Status */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() =>
            setForm((p) => ({ ...p, LHeadStatus: !p.LHeadStatus }))
          }
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none ${form.LHeadStatus ? "bg-foreground" : "bg-muted-foreground/30"}`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-card transition-transform ${form.LHeadStatus ? "translate-x-4" : "translate-x-0.5"}`}
          />
        </button>
        <span className={LBL}>
          Status —{" "}
          <span className="text-foreground">
            {form.LHeadStatus ? "Active" : "Inactive"}
          </span>
        </span>
      </div>

      {/* TDS Applicable */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() =>
            setForm((p) => ({ ...p, isTdsApplicable: !p.isTdsApplicable }))
          }
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none ${form.isTdsApplicable ? "bg-foreground" : "bg-muted-foreground/30"}`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-card transition-transform ${form.isTdsApplicable ? "translate-x-4" : "translate-x-0.5"}`}
          />
        </button>
        <span className={LBL}>
          TDS Applicable —{" "}
          <span className="text-foreground">
            {form.isTdsApplicable ? "Yes" : "No"}
          </span>
        </span>
      </div>

      {/* TDS Limit — only meaningful once TDS Applicable is on.
          ON (default): the ₹30k single-bill / ₹1L yearly-cumulative
          threshold gates TDS deduction. OFF: TDS deducts on every
          eligible bill unconditionally, no threshold check. */}
      {form.isTdsApplicable && (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() =>
              setForm((p) => ({ ...p, tdsLimitApplicable: !p.tdsLimitApplicable }))
            }
            className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none ${form.tdsLimitApplicable ? "bg-foreground" : "bg-muted-foreground/30"}`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-card transition-transform ${form.tdsLimitApplicable ? "translate-x-4" : "translate-x-0.5"}`}
            />
          </button>
          <span className={LBL}>
            TDS Limit —{" "}
            <span className="text-foreground">
              {form.tdsLimitApplicable ? "Applied" : "Deduct on every bill"}
            </span>
          </span>
        </div>
      )}
      {/* This vendor's own limits — blank keeps the standard ₹30,000 per bill / ₹1,00,000 per year. */}
      {form.isTdsApplicable && form.tdsLimitApplicable && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className={LBL}>TDS limit per bill (₹)</span>
            <input
              type="number" min={0} inputMode="decimal" placeholder="30000 (standard)"
              value={form.tdsSingleBillLimit ?? ""}
              onChange={(e) => setForm((p) => ({ ...p, tdsSingleBillLimit: e.target.value }))}
              className={`${INPUT_CLS} font-heading tabular-nums`}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className={LBL}>TDS limit per year (₹)</span>
            <input
              type="number" min={0} inputMode="decimal" placeholder="100000 (standard)"
              value={form.tdsYearlyLimit ?? ""}
              onChange={(e) => setForm((p) => ({ ...p, tdsYearlyLimit: e.target.value }))}
              className={`${INPUT_CLS} font-heading tabular-nums`}
            />
          </label>
        </div>
      )}
    </div>
  );
}
