import TreeDropdown from "@/components/common/TreeDropdown";
import { GST_STATES, GST_TYPES, INPUT_CLS, LBL, RULE } from "../constants";
import type { SectionProps } from "../types";

/** PAN, GST type, GSTIN and GST state. */
export function GstTaxSection({ form, setForm, errors, setErrors }: SectionProps) {
  return (
    <div className="space-y-3">
      <p className="font-heading text-[0.625rem] font-bold uppercase tracking-[0.14em] text-foreground pb-2" style={{ borderBottom: RULE }}>
        GST &amp; Tax Details
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-x-6 gap-y-5">
        {/* PAN */}
        <div className="space-y-1.5">
          <label className={`${LBL} flex items-center gap-1`}>
            PAN <span className="text-destructive">*</span>
          </label>
          <input
            value={form.LHeadPan === "PANNOTAVBL" ? "" : form.LHeadPan}
            disabled={form.LHeadPan === "PANNOTAVBL"}
            onChange={(e) => {
              setForm((p) => ({
                ...p,
                LHeadPan: e.target.value.toUpperCase(),
              }));
              setErrors((p) => ({ ...p, LHeadPan: false }));
            }}
            placeholder="e.g. AAPFU0939F"
            maxLength={10}
            className={`${INPUT_CLS} font-heading tabular-nums ${errors.LHeadPan ? "border-destructive" : ""} ${form.LHeadPan === "PANNOTAVBL" ? "opacity-40 cursor-not-allowed" : ""}`}
          />
          <label className="flex items-center gap-1.5 cursor-pointer select-none mt-1">
            <input
              type="checkbox"
              checked={form.LHeadPan === "PANNOTAVBL"}
              onChange={(e) => {
                setForm((p) => ({ ...p, LHeadPan: e.target.checked ? "PANNOTAVBL" : "" }));
                setErrors((p) => ({ ...p, LHeadPan: false }));
              }}
              className="h-3 w-3 accent-foreground"
            />
            <span className="text-[0.6875rem] text-muted-foreground">PAN not available</span>
          </label>
          {errors.LHeadPan && (
            <p className="text-xs text-destructive mt-1">Required
            </p>
          )}
        </div>

        {/* GST Type */}
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            GST Type <span className="text-destructive">*</span>
          </label>
          <select
            value={form.LGSTType}
            onChange={(e) => {
              const v = e.target.value;
              setForm((p) => ({
                ...p,
                LGSTType: v,
                LGST: v === "Registered" ? p.LGST : "",
              }));
              setErrors((p) => ({ ...p, LGST: false }));
            }}
            className={`${INPUT_CLS} appearance-none ${errors.LGSTType ? "border-destructive" : ""}`}
          >
            <option value="" disabled>Select…</option>
            {GST_TYPES.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          {errors.LGSTType && (
            <p className="text-xs text-destructive mt-1">Required — determines GST Bill vs Non-GST Bill on invoices
            </p>
          )}
        </div>

        {/* GSTIN (GST Identification Number) — only when Registered */}
        {form.LGSTType === "Registered" && (
          <div className="space-y-1.5">
            <label className={`${LBL} flex items-center gap-1`}>
              GSTIN (GST Identification Number) <span className="text-destructive">*</span>
            </label>
            <input
              value={form.LGST}
              onChange={(e) => {
                setForm((p) => ({
                  ...p,
                  LGST: e.target.value.toUpperCase(),
                }));
                setErrors((p) => ({ ...p, LGST: false }));
              }}
              placeholder="e.g. 27AAPFU0939F1ZV"
              maxLength={15}
              className={`${INPUT_CLS} font-heading tabular-nums ${errors.LGST ? "border-destructive" : ""}`}
            />
            {errors.LGST && (
              <p className="text-xs text-destructive mt-1">Required
              </p>
            )}
          </div>
        )}

        {/* GST State */}
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            GST State
          </label>
          <TreeDropdown
            variant="flat"
            value={form.LGSTState}
            onChange={(v) => setForm((p) => ({ ...p, LGSTState: v }))}
            options={GST_STATES.map((s) => ({ value: s, label: s }))}
            placeholder="Select state…"
          />
        </div>
      </div>
    </div>
  );
}
