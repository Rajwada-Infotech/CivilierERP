import { CheckCircle2, AlertCircle, Wallet } from "lucide-react";
import { fmtAmount as fmtAmountWith } from "@/lib/format";
import type { PostingTabProps } from "../types";

/** Posting tab — the journal entry this invoice posts to the General Ledger. */
export function PostingTab({ previewRecord, invPostingData, invPostingLoading, invPostingError }: PostingTabProps) {
  return (
    <div className="px-4 sm:px-6 py-4 sm:py-5 space-y-4">
      {/* Header row */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Wallet size={14} className="text-foreground" />
          <span className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground">
            Journal Entry — Invoice Posting
          </span>
        </div>
        {invPostingLoading ? (
          <span className="text-[0.625rem] text-muted-foreground">Loading…</span>
        ) : invPostingData?.isPosted ? (
          <span className="text-[0.625rem] px-2 py-0.5 rounded-none bg-primary/10 text-foreground border border-foreground/40 font-medium">
            Posted · {invPostingData.jvNo}
          </span>
        ) : null}
      </div>

      {invPostingLoading ? (
        <div className="rounded-xl border border-border py-10 text-center text-xs text-muted-foreground">
          Loading posting details…
        </div>
      ) : !invPostingData ? (
        <div className="rounded-xl border border-dashed border-border py-10 text-center text-xs text-muted-foreground">
          Could not load posting data.
        </div>
      ) : (() => {
        const { isGrnLinked, baseAmount, taxAmount, totalAmount, tdsAmount = 0, accounts, grnBreakdown, expenseHeadAllocations: postingAllocations } = invPostingData;
        const isMultiGrn = isGrnLinked && Array.isArray(grnBreakdown) && grnBreakdown.length > 1;
        const fmtAmt = (n: number) => fmtAmountWith(n, { decimals: 2, symbol: "", emptyAsZero: true });
        const fmtGrnDate = (d: string | null) =>
          d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
        type PostRow = { key: string; label: string; code: string | null; side: "debit" | "credit"; amount: number };
        type PostGroup = {
          groupKey: string; docNo: string | null; date: string | null; rows: PostRow[];
          itemName?: string | null; qty?: number | null; rate?: number | null; uom?: string | null; costCentreName?: string | null;
        };
        // TDS is withheld from the supplier, not paid out — split the
        // credit side into Supplier (net of TDS) + TDS Payable, same
        // as backend/routes/expenseBooking.js's post-to-gl creditLegs.
        const tdsShareOf = (fullAmount: number) =>
          tdsAmount <= 0 ? 0 : fullAmount >= totalAmount - 0.5 ? tdsAmount : Math.round((fullAmount / totalAmount) * tdsAmount * 100) / 100;
        const creditLegs = (keyPrefix: string, fullAmount: number): PostRow[] => {
          const tdsShare = tdsShareOf(fullAmount);
          const supplierShare = Math.round((fullAmount - tdsShare) * 100) / 100;
          return [
            { key: `${keyPrefix}-supplier`, label: accounts?.supplier?.label ?? "Supplier / Creditor A/c", code: accounts?.supplier?.code ?? null, side: "credit", amount: supplierShare },
            ...(tdsShare > 0
              ? [{ key: `${keyPrefix}-tds`, label: accounts?.tdsPayable?.label ?? "TDS Payable A/c", code: accounts?.tdsPayable?.code ?? null, side: "credit" as const, amount: tdsShare }]
              : []),
          ];
        };
        // ONE combined debit leg for the whole TDS amount, to its own
        // Nature-specific GL head (194C/194J/...) — not lumped into
        // the Expense Head/Purchase/PGRN debit, which is reduced by
        // this same amount below.
        const tdsNatureRow: PostRow[] = tdsAmount > 0
          ? [{ key: "tdsNature", label: accounts?.tdsNature?.label ?? "TDS Nature A/c", code: accounts?.tdsNature?.code ?? null, side: "debit", amount: tdsAmount }]
          : [];
        // GRN-linked: base (net of this GRN's TDS share) clears the
        // GRN provision; tax (if any) is recognized as confirmed ITC
        // (GST Credit Available) — mirrors backend/routes/
        // expenseBooking.js's post-to-gl line construction. A
        // combined invoice groups the legs by GRN (one group per
        // GRN, each dated with that GRN's own entry date) instead of
        // lumping every GRN's contribution into one row per account.
        const grnRows = (g: any): PostRow[] => [
          { key: "pgrn",     label: accounts?.pgrn?.label     ?? "Provision for Pending GRN A/c", code: accounts?.pgrn?.code ?? null,     side: "debit",  amount: Math.round((g.baseAmount - tdsShareOf(g.totalAmount)) * 100) / 100 },
          ...(g.taxAmount > 0
            ? [{ key: "gstCredit", label: accounts?.gstCredit?.label ?? "GST Credit Available", code: accounts?.gstCredit?.code ?? null, side: "debit" as const, amount: g.taxAmount }]
            : []),
          ...creditLegs("grn", g.totalAmount),
        ];
        // Item-wise breakdown — each line item posts its own PGRN
        // (clearing) + GST Credit pair, same visual language as the
        // GRN's own Posting tab (src/pages/material/GRN.tsx), instead
        // of one lumped PGRN row per GRN. The item's own GL Account
        // still isn't debited here (that substitution already
        // happened at GRN-posting time) — shown as context only.
        // Total TDS is subtracted off the single largest item's PGRN
        // row (display-only simplification of the backend's per-GRN,
        // per-cost-centre proportional split) so debit still sums
        // exactly to totalAmount.
        const itemBreakdownRows: any[] = Array.isArray(invPostingData.itemBreakdown) ? invPostingData.itemBreakdown : [];
        const itemBreakdownBaseSum = Math.round(itemBreakdownRows.reduce((s, it) => s + (Number(it.baseAmount) || 0), 0) * 100) / 100;
        const hasItemBreakdown = isGrnLinked && itemBreakdownRows.length > 0 && Math.abs(itemBreakdownBaseSum - baseAmount) < 0.5;
        type ItemGroup = { groupKey: string; itemName: string | null; qty: number | null; rate: number | null; uom: string | null; costCentreName: string | null; grnNo: string | null; rows: PostRow[] };
        const itemGroups: ItemGroup[] = hasItemBreakdown
          ? (() => {
              const biggestIdx = itemBreakdownRows.reduce((maxI, it, i, arr) => (Number(it.baseAmount) > Number(arr[maxI].baseAmount) ? i : maxI), 0);
              return itemBreakdownRows.map((it: any, idx: number) => ({
                groupKey: String(it.itemId ?? idx),
                itemName: it.itemName ?? null,
                qty: it.qty ?? null,
                rate: it.rate ?? null,
                uom: it.uom ?? null,
                costCentreName: it.costCentre?.name ?? null,
                grnNo: isMultiGrn ? it.grnNo ?? null : null,
                rows: [
                  {
                    key: `pgrn-${idx}`,
                    label: it.glHeadName ? `${accounts?.pgrn?.label ?? "Provision for Pending GRN A/c"} (was ${it.glHeadName})` : (accounts?.pgrn?.label ?? "Provision for Pending GRN A/c"),
                    code: accounts?.pgrn?.code ?? null,
                    side: "debit",
                    amount: idx === biggestIdx ? Math.round((Number(it.baseAmount) - tdsAmount) * 100) / 100 : Math.round(Number(it.baseAmount) * 100) / 100,
                  },
                  ...(Number(it.gstAmount) > 0
                    ? [{ key: `gst-${idx}`, label: accounts?.gstCredit?.label ?? "GST Credit Available", code: accounts?.gstCredit?.code ?? null, side: "debit" as const, amount: Math.round(Number(it.gstAmount) * 100) / 100 }]
                    : []),
                ],
              }));
            })()
          : [];
        // Direct (non-GRN, e.g. DINV) booking. Two possible shapes:
        //  1. Multi Expense Head allocations (migration 303) — these
        //     ARE the real debit legs actually posted, one row per
        //     head, straight from the backend. Preferred whenever
        //     present.
        //  2. Legacy single EGLAccountId — one lumped debit leg, with
        //     line-item / GST breakdown shown for readability only
        //     (the real posted leg is still the one lump amount).
        const hasAllocations = !isGrnLinked && Array.isArray(postingAllocations) && postingAllocations.length > 0;
        const directItems = (previewRecord?.directItems ?? []).filter((it: any) => Number(it.amount) > 0);
        const directItemsSum = Math.round(directItems.reduce((s: number, it: any) => s + (Number(it.amount) || 0), 0) * 100) / 100;
        // Only show the per-item split when it actually reconciles to
        // the base amount being posted — otherwise (manual override,
        // stale items after an edit, etc.) fall back to one lumped
        // row rather than showing a breakdown whose sum wouldn't
        // match the Total row beneath it.
        // Gated off when TDS is present: this per-item breakdown is a
        // readability-only alternative to the single lumped Purchase
        // row below, and its rows aren't individually reduced by
        // TDS — showing them alongside a separate TDS Nature row
        // would double the TDS amount in the displayed total. The
        // lumped Purchase row (which IS reduced by TDS) covers this
        // case correctly instead.
        const hasDirectItems = !isGrnLinked && !hasAllocations && tdsAmount <= 0 && directItems.length > 0 && Math.abs(directItemsSum - baseAmount) < 0.5;
        const purchaseLabel = accounts?.purchase?.label ?? "Purchase A/c";
        const purchaseCode = accounts?.purchase?.code ?? null;
        const groups: PostGroup[] = isGrnLinked
          ? hasItemBreakdown
            ? [
                ...itemGroups.map((g) => ({ groupKey: g.groupKey, docNo: g.grnNo, date: null, rows: g.rows, itemName: g.itemName, qty: g.qty, rate: g.rate, uom: g.uom, costCentreName: g.costCentreName })),
                ...(tdsNatureRow.length > 0 ? [{ groupKey: "tds-nature", docNo: null, date: null, rows: tdsNatureRow }] : []),
                { groupKey: "credit", docNo: null, date: null, rows: creditLegs("grn", totalAmount) },
              ]
            : [
                ...(isMultiGrn
                  ? grnBreakdown.map((g: any) => ({ groupKey: String(g.grnId), docNo: g.docNo, date: g.date, rows: grnRows(g) }))
                  : [{ groupKey: "single", docNo: null, date: null, rows: grnRows({ baseAmount, taxAmount, totalAmount }) }]),
                ...(tdsNatureRow.length > 0 ? [{ groupKey: "tds-nature", docNo: null, date: null, rows: tdsNatureRow }] : []),
              ]
          : [
              {
                groupKey: "direct",
                docNo: null,
                date: null,
                rows: [
                  ...(hasAllocations
                    ? // Mirrors backend/routes/expenseBooking.js's post-to-gl
                      // split EXACTLY: each row's amount is GST-inclusive, so
                      // scale by the invoice's own (base - TDS)/total ratio to
                      // get its net debit, with GST posted as ONE combined GST
                      // Credit Available row and TDS as its own Nature row below
                      // — never the full inclusive amount straight to the
                      // Expense Head.
                      (() => {
                        const netRatio = totalAmount > 0 ? (baseAmount - tdsAmount) / totalAmount : 1;
                        const headRows = postingAllocations.map((a: any) => ({
                          key: `head-${a.allocationId}`,
                          label: a.lHeadName,
                          code: a.lHeadCode,
                          side: "debit" as const,
                          amount: Math.round((Number(a.amount) || 0) * netRatio * 100) / 100,
                        }));
                        const headNetSum = headRows.reduce((s, r) => s + r.amount, 0);
                        const gstLegAmount = Math.round((totalAmount - tdsAmount - headNetSum) * 100) / 100;
                        return [
                          ...headRows,
                          ...(gstLegAmount > 0
                            ? [{ key: "gst", label: accounts?.gstCredit?.label ?? "GST Credit Available", code: accounts?.gstCredit?.code ?? null, side: "debit" as const, amount: gstLegAmount }]
                            : []),
                          ...tdsNatureRow,
                        ];
                      })()
                    : hasDirectItems
                      ? [
                          ...directItems.map((it: any, idx: number) => ({
                            key: `item-${it._key ?? idx}`,
                            label: `${purchaseLabel} — ${it.description || "Item"}`,
                            code: purchaseCode,
                            side: "debit" as const,
                            amount: Number(it.amount) || 0,
                          })),
                          ...(taxAmount > 0
                            ? [{ key: "gst", label: accounts?.gstCredit?.label ?? "GST Credit Available", code: accounts?.gstCredit?.code ?? null, side: "debit" as const, amount: taxAmount }]
                            : []),
                          ...tdsNatureRow,
                        ]
                      : [
                          { key: "purchase", label: purchaseLabel, code: purchaseCode, side: "debit" as const, amount: Math.round((baseAmount - tdsAmount) * 100) / 100 },
                          ...(taxAmount > 0
                            ? [{ key: "gst", label: accounts?.gstCredit?.label ?? "GST Credit Available", code: accounts?.gstCredit?.code ?? null, side: "debit" as const, amount: taxAmount }]
                            : []),
                          ...tdsNatureRow,
                        ]),
                  ...creditLegs("direct", totalAmount),
                ],
              },
            ];
        return (
          <>
            {isGrnLinked ? (
              <div className="text-[0.625rem] text-muted-foreground bg-muted/30 rounded-lg px-3 py-1.5 border border-border/50">
                GRN-linked invoice — Provision for Pending GRN is debited (reversing the GRN posting); Supplier is credited.
                {isMultiGrn && " Combines multiple GRNs — grouped below by GRN with its own entry date."}
              </div>
            ) : hasAllocations ? (
              <div className="text-[0.625rem] text-muted-foreground bg-muted/30 rounded-lg px-3 py-1.5 border border-border/50">
                Direct booking — split across {postingAllocations.length} Expense Head{postingAllocations.length > 1 ? "s" : ""} below (each its own debit leg); Supplier is credited for the total.
              </div>
            ) : (
              <div className="text-[0.625rem] text-muted-foreground bg-muted/30 rounded-lg px-3 py-1.5 border border-border/50">
                Direct booking — debited to <span className="font-medium text-foreground">{purchaseLabel}</span>{purchaseCode ? ` (${purchaseCode})` : ""}; Supplier is credited.
                {hasDirectItems && " Broken down by line item below."}
              </div>
            )}

            {isGrnLinked && Array.isArray(invPostingData.costCentreBreakdown) && invPostingData.costCentreBreakdown.length > 1 && (
              <div className="rounded-xl border border-border overflow-hidden">
                <div className="px-3 sm:px-4 py-2 bg-muted/40 border-b border-border text-[0.625rem] uppercase tracking-widest text-muted-foreground font-semibold">
                  Cost Centre — Money Breakdown
                </div>
                <div className="divide-y divide-border/50">
                  {invPostingData.costCentreBreakdown.map((b: any, i: number) => (
                    <div key={b.costCentre?.id ?? `unassigned-${i}`} className="flex items-center justify-between px-3 sm:px-4 py-2.5 text-xs">
                      <span className="text-foreground font-medium">{b.costCentre?.name || "Unassigned"}</span>
                      <span className="font-heading tabular-nums text-muted-foreground">₹{fmtAmt(b.totalAmount)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-xl border border-border overflow-hidden">
              <div className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] bg-muted/40 border-b border-border px-2 sm:px-4 py-2.5 text-[0.5625rem] sm:text-[0.625rem] uppercase tracking-widest text-muted-foreground font-semibold gap-1 sm:gap-2">
                <span>Account</span>
                <span className="text-right">Debit (₹)</span>
                <span className="text-right">Credit (₹)</span>
              </div>
              {groups.map((group) => (
                <div key={group.groupKey}>
                  {group.itemName ? (
                    <div className="px-2 sm:px-4 pt-3 pb-1.5 bg-muted/10 flex items-baseline justify-between gap-2 border-b border-border/30">
                      <span className="text-[0.6875rem] sm:text-xs font-semibold text-foreground truncate">
                        {group.itemName}
                        {group.costCentreName && <span className="ml-2 text-[0.625rem] font-normal text-muted-foreground">[{group.costCentreName}]</span>}
                        {group.docNo && <span className="ml-2 text-[0.625rem] font-heading tabular-nums font-normal text-primary">{group.docNo}</span>}
                      </span>
                      {(group.qty != null || group.rate != null) && (
                        <span className="text-[0.625rem] text-muted-foreground flex-shrink-0">
                          {group.qty != null ? `${group.qty}${group.uom ? ` ${group.uom}` : ""}` : ""}
                          {group.qty != null && group.rate != null ? " × " : ""}
                          {group.rate != null ? `₹${fmtAmt(group.rate)}` : ""}
                        </span>
                      )}
                    </div>
                  ) : isMultiGrn && group.docNo && (
                    <div className="flex items-center gap-2 px-2 sm:px-4 py-1.5 bg-muted/20 border-b border-border/50">
                      <span className="text-[0.625rem] font-heading tabular-nums font-semibold text-primary">{group.docNo}</span>
                      <span className="text-[0.625rem] text-muted-foreground">{fmtGrnDate(group.date)}</span>
                    </div>
                  )}
                  {group.rows.map((row) => (
                    <div key={row.key} className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-2 sm:px-4 py-3 border-b border-border/50 last:border-b-0 items-center gap-1 sm:gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`inline-block w-1.5 h-1.5 rounded-full flex-shrink-0 ${row.side === "debit" ? "bg-foreground" : "bg-destructive"}`} />
                        <span className="text-[0.6875rem] sm:text-xs text-foreground break-words sm:truncate min-w-0" title={row.code ? `${row.label} (${row.code})` : row.label}>
                          {row.label}{row.code ? ` (${row.code})` : ""}
                        </span>
                      </div>
                      <span className="text-xs text-right font-heading tabular-nums text-foreground">
                        {row.side === "debit" ? fmtAmt(row.amount) : ""}
                      </span>
                      <span className="text-xs text-right font-heading tabular-nums text-destructive">
                        {row.side === "credit" ? fmtAmt(row.amount) : ""}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
              <div className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-2 sm:px-4 py-3 bg-muted/30 border-t-2 border-border text-xs font-bold gap-1 sm:gap-2">
                <span className="uppercase tracking-widest text-muted-foreground text-[0.625rem]">Total</span>
                <span className="text-right text-foreground font-heading tabular-nums">{fmtAmt(totalAmount)}</span>
                <span className="text-right text-destructive font-heading tabular-nums">{fmtAmt(totalAmount)}</span>
              </div>
            </div>

            {invPostingData.isPosted ? (
              <div className="flex items-center gap-2.5 rounded-xl border border-foreground/40 bg-primary/10 px-4 py-3">
                <CheckCircle2 size={13} className="text-foreground flex-shrink-0" />
                <p className="text-xs text-foreground">
                  Posted to General Ledger as <span className="font-semibold">{invPostingData.jvNo}</span>. Entries are visible in the Trial Balance.
                </p>
              </div>
            ) : invPostingError ? (
              <div className="flex items-center gap-2.5 rounded-xl border border-destructive/20 bg-destructive/5 px-4 py-3">
                <AlertCircle size={13} className="text-destructive flex-shrink-0" />
                <p className="text-xs text-destructive">
                  Auto-posting failed: {invPostingError}
                </p>
              </div>
            ) : (
              <div className="flex items-center gap-2.5 rounded-xl border border-border bg-muted/20 px-4 py-3">
                <span className="w-3 h-3 border-2 border-primary border-t-transparent rounded-full animate-spin flex-shrink-0" />
                <p className="text-xs text-muted-foreground">
                  Posting to General Ledger…
                </p>
              </div>
            )}
          </>
        );
      })()}
    </div>
  );
}
