import { Copy } from "lucide-react";
import { toast } from "sonner";
import { INPUT_CLS, KEY, LBL, RULE } from "../constants";
import type { SectionProps } from "../types";

/** Supplier portal login email, password and the portal link (suppliers only). */
export function PortalLoginSection({ form, setForm, errors, setErrors, editingId, loginEmail }: SectionProps & { editingId: number | null; loginEmail: string | null }) {
  return (
    <div className="space-y-3">
      <p className="font-heading text-[0.625rem] font-bold uppercase tracking-[0.14em] text-foreground pb-2" style={{ borderBottom: RULE }}>
        Supplier Portal Login
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
        {/* Login email — auto-generated, read-only, only shown once it exists */}
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            Login Email
          </label>
          <input
            value={
              editingId
                ? loginEmail || "—"
                : "Auto-generated on save (<name>@civilier.in)"
            }
            readOnly
            disabled
            className={`${INPUT_CLS} border-dashed text-muted-foreground cursor-not-allowed`}
          />
        </div>

        {/* Password */}
        <div className="space-y-1.5">
          <label className={`${LBL} flex items-center gap-1`}>
            Password
          </label>
          <input
            type="password"
            value={form.SupplierPassword}
            onChange={(e) => {
              setForm((p) => ({
                ...p,
                SupplierPassword: e.target.value,
              }));
              setErrors((p) => ({ ...p, SupplierPassword: false }));
            }}
            placeholder={
              editingId
                ? "Leave blank to keep current password"
                : "Leave blank to default to 123456"
            }
            className={`${INPUT_CLS} ${errors.SupplierPassword ? "border-destructive" : ""}`}
          />
          {errors.SupplierPassword && (
            <p className="text-xs text-destructive mt-1">Required, min 6 characters
            </p>
          )}
        </div>
      </div>

    {/* ── Portal link (read-only display + copy) ── */}
    {(() => {
      const loginUrl = `${window.location.origin}/supplier-login`;
      return (
        <div className="flex items-center gap-3 px-3 py-2 border border-foreground/40">
          <span className={`${LBL} shrink-0`}>Portal</span>
          <span className="font-heading tabular-nums text-xs text-muted-foreground truncate flex-1 min-w-0">{loginUrl}</span>
          <button
            type="button"
            onClick={() => { navigator.clipboard.writeText(loginUrl); toast.success("Link copied"); }}
            className={`${KEY} px-2.5 py-1.5 border border-foreground text-foreground hover:bg-primary/10 shrink-0`}
            title="Copy portal link"
          >
            <Copy size={11} />
            Copy
          </button>
        </div>
      );
    })()}

    </div>
  );
}
