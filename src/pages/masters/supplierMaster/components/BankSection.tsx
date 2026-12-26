import { INPUT_CLS, LBL, RULE } from "../constants";
import type { SectionProps } from "../types";

/** Bank particulars (all optional). */
export function BankSection({ form, setForm }: SectionProps) {
  return (
    <div className="space-y-3">
      <p className="font-heading text-[0.625rem] font-bold uppercase tracking-[0.14em] text-foreground pb-2" style={{ borderBottom: RULE }}>
        Bank Details
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-x-6 gap-y-5">
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            Bank Account Number
          </label>
          <input
            value={form.bankAccountNo}
            onChange={(e) =>
              setForm((p) => ({ ...p, bankAccountNo: e.target.value }))
            }
            placeholder="e.g. 123456789012"
            className={`${INPUT_CLS} font-heading tabular-nums`}
          />
        </div>
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            Bank Name
          </label>
          <input
            value={form.bankName}
            onChange={(e) =>
              setForm((p) => ({ ...p, bankName: e.target.value }))
            }
            placeholder="e.g. State Bank of India"
            className={INPUT_CLS}
          />
        </div>
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            Bank Branch Location
          </label>
          <input
            value={form.bankBranchCode}
            onChange={(e) =>
              setForm((p) => ({ ...p, bankBranchCode: e.target.value }))
            }
            placeholder="e.g. Mumbai Main Branch"
            className={`${INPUT_CLS} font-heading tabular-nums`}
          />
        </div>
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            IFSC Code
          </label>
          <input
            value={form.bankIfscCode}
            onChange={(e) =>
              setForm((p) => ({
                ...p,
                bankIfscCode: e.target.value.toUpperCase(),
              }))
            }
            placeholder="e.g. SBIN0001234"
            maxLength={11}
            className={`${INPUT_CLS} font-heading tabular-nums`}
          />
        </div>
      </div>
    </div>
  );
}
