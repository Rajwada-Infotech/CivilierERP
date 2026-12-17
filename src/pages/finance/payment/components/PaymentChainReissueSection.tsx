// Payment form: the linked invoice's payment chain, the re-issue banner and the bounce charge. Moved out of Payment.tsx as it was.
import React from "react";
import type { PaymentChainResponse, PaymentChainItem, DisplayStatus } from "@/api/newPaymentApi";
import { formatINR as formatINRWhole } from "@/utils/formatCurrency";
import { X, AlertTriangle, RefreshCw, History } from "lucide-react";
import type { PaymentRecord, ReissueCtx } from "../types";
import { bankNameFromIfsc } from "../api";
import { Field, SectionHeader } from "../components/FormFields";

const formatINR = (value: unknown, options?: { decimals?: number }) => formatINRWhole(value, { decimals: 2, ...options });

export interface PaymentChainReissueSectionProps {
  form: Omit<PaymentRecord, "id">;
  formChainData: PaymentChainResponse | null;
  loadingFormChain: boolean;
  selectedContract: any | null;
  reissueCtx: ReissueCtx | null;
  setReissueCtx: React.Dispatch<React.SetStateAction<ReissueCtx | null>>;
  bounceCharge: string;
  setBounceCharge: React.Dispatch<React.SetStateAction<string>>;
  view: "list" | "form";
}

export function PaymentChainReissueSection({ form, formChainData, loadingFormChain, selectedContract, reissueCtx, setReissueCtx, bounceCharge, setBounceCharge, view }: PaymentChainReissueSectionProps) {
  return (
    <>
    {/* ── Payment Chain (form view) ── */}
    {form.expenseRef && (formChainData?.payments?.length ?? 0) > 0 && (
      <div className="rounded-xl border border-border/60 bg-muted/20 overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border/40 bg-background/60">
          <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
            <History size={9} /> Payment Chain
          </p>
          <div className="flex items-center gap-2.5">
            {selectedContract && selectedContract.PendingAmount != null && (
              <span className="text-[0.625rem] font-heading tabular-nums font-semibold text-amber-600 dark:text-amber-400">
                Pending {formatINR(Math.max(selectedContract.PendingAmount, 0))}
              </span>
            )}
            <span className="text-[0.625rem] font-heading tabular-nums text-muted-foreground">
              {formChainData!.payments.length} attempt{formChainData!.payments.length !== 1 ? "s" : ""}
            </span>
          </div>
        </div>
        <div className="px-4 py-3 space-y-2">
          {loadingFormChain ? (
            <p className="text-[0.6875rem] text-muted-foreground text-center py-2">Loading…</p>
          ) : (
            formChainData!.payments.map((p: PaymentChainItem, idx: number) => {
              const ds = p.DisplayStatus;
              const borderCls =
                ds === "Success" || ds === "Cheque Cleared"
                  ? "border-foreground/40"
                  : ds === "Cheque Bounced" || ds === "Cheque Cancelled"
                  ? "border-destructive/40"
                  : ds === "Reissued"
                  ? "border-foreground"
                  : ds === "Cheque Issued"
                  ? "border-foreground/40"
                  : ds === "Pending"
                  ? "border-amber-500"
                  : "border-border";
              const badgeCls =
                ds === "Success" || ds === "Cheque Cleared"
                  ? "bg-primary/10 text-foreground border-foreground/40"
                  : ds === "Cheque Bounced" || ds === "Cheque Cancelled"
                  ? "bg-destructive/10 text-destructive border-destructive/40"
                  : ds === "Reissued"
                  ? "bg-muted/60 text-foreground border-border"
                  : ds === "Cheque Issued"
                  ? "bg-primary/10 text-foreground border-foreground/40"
                  : ds === "Pending"
                  ? "bg-[#ffe2021a] text-amber-700 dark:text-amber-400 border-amber-500/20"
                  : "bg-muted text-muted-foreground border-border";
              return (
                <div key={p.PPaymentID} className={`flex gap-2.5 pl-3 border-l-2 ${borderCls}`}>
                  <div className="min-w-0 flex-1 py-0.5 space-y-0.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5">
                        <span className="font-heading tabular-nums text-[0.6875rem] font-semibold text-foreground">
                          {p.DocNo ?? `#${p.PPaymentID}`}
                        </span>
                        {idx === formChainData!.payments.length - 1 && (
                          <span className="text-[0.5625rem] px-1 py-0.5 rounded bg-primary/10 text-primary border border-primary/20 font-semibold">LATEST</span>
                        )}
                      </div>
                      <span className={`text-[0.5625rem] font-semibold px-1.5 py-0.5 rounded-none border ${badgeCls}`}>{ds}</span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap text-[0.625rem] text-muted-foreground">
                      <span>{p.PDate ? new Date(p.PDate).toLocaleDateString("en-IN") : "—"}</span>
                      <span>·</span>
                      <span className="font-heading tabular-nums font-semibold text-foreground">{formatINR(p.PAmount ?? 0)}</span>
                      <span>·</span>
                      <span>{p.PMode ?? "—"}</span>
                      {(() => {
                        const bank = p.PBankName || bankNameFromIfsc(p.PChequeIfsc);
                        return bank ? <><span>·</span><span className="font-medium text-foreground/70">{bank}</span></> : null;
                      })()}
                      {p.PChequeNo && <><span>·</span><span>Chq {p.PChequeNo}</span></>}
                      {!!p.PIsChequeCancelled && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-none bg-destructive/10 text-destructive font-semibold">
                          Cancelled Cheque
                        </span>
                      )}
                      {(p.BounceCharge ?? 0) > 0 && (
                        <span className="text-amber-600 dark:text-amber-400 font-medium">
                          +{formatINR(p.BounceCharge!)} bank charge
                        </span>
                      )}
                    </div>
                    {p.BounceReason && (
                      <p className="text-[0.625rem] text-destructive italic">
                        Bounced: {p.BounceReason}
                        {p.BounceDate && <> on {new Date(p.BounceDate).toLocaleDateString("en-IN")}</>}
                      </p>
                    )}
                    {p.ReplacementDocNo && (
                      <p className="text-[0.625rem] text-foreground">
                        Reissued as {p.ReplacementDocNo}
                      </p>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    )}

    {/* ── Re-issue banner ── */}
    {reissueCtx && (
      <div className="flex items-start gap-3 rounded-xl bg-amber-500/[0.08] border border-amber-500/30 px-4 py-3">
        <RefreshCw size={15} className="text-amber-500 shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-xs font-semibold text-amber-600 dark:text-amber-400">
            Re-issuing bounced payment
          </p>
          <p className="text-[0.6875rem] text-muted-foreground">
            Replaces <span className="font-heading tabular-nums font-medium">{reissueCtx.replacesDocNo}</span>
            {reissueCtx.bounceReason && <> · <span className="italic">{reissueCtx.bounceReason}</span></>}
          </p>
          <p className="text-[0.6875rem] text-muted-foreground">
            Original amount: <span className="font-heading tabular-nums font-semibold">{formatINR(reissueCtx.amount)}</span>
            {bounceCharge && parseFloat(bounceCharge) > 0 && (
              <> + bounce charge: <span className="font-heading tabular-nums font-semibold text-destructive">{formatINR(parseFloat(bounceCharge))}</span>
              {" "}= <span className="font-heading tabular-nums font-semibold text-foreground">{formatINR(reissueCtx.amount + parseFloat(bounceCharge))}</span></>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => { setReissueCtx(null); setBounceCharge(""); }}
          className="shrink-0 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          title="Cancel re-issue"
        >
          <X size={13} />
        </button>
      </div>
    )}

    {/* ── Bounce Charge (re-issue only) ── */}
    {reissueCtx && (
      <div className="space-y-3">
        <SectionHeader icon={AlertTriangle} label="Bounce Charge" />
        <Field label="Bank Bounce Charge" hint="Optional — added on top of the original payment amount">
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-xs font-semibold pointer-events-none">₹</span>
            <input
              type="number"
              min="0"
              step="0.01"
              value={bounceCharge}
              onChange={(e) => setBounceCharge(e.target.value)}
              placeholder="0.00"
              className="w-full pl-8 pr-3 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary placeholder:text-muted-foreground/60 font-heading tabular-nums"
            />
          </div>
        </Field>
      </div>
    )}
    </>
  );
}
