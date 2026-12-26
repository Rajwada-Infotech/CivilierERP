import { fmtQty } from "@/pages/material/ExpenseBooking/helpers";
import { Truck } from "lucide-react";
import type { SectionProps, GRNItemLine } from "../types";

/** Details tab — the GRN items this invoice covers. */
export function GrnItems({ previewRecord}: Pick<SectionProps, "previewRecord">) {
  return (
    <>
    {/* ── Section 5: GRN Items ── */}
    {previewRecord.grnItems &&
      Array.isArray(previewRecord.grnItems) &&
      previewRecord.grnItems.length > 0 && (
        <div className="border-t border-border/60 pt-4">
          <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
            <Truck
              size={10}
              className="text-foreground"
            />{" "}
            GRN Items Summary
            <span className="ml-auto font-heading tabular-nums text-[0.625rem] bg-muted px-1.5 py-0.5 rounded-none border border-border">
              {previewRecord.grnItems.length} items
            </span>
          </p>
          <div className="rounded-xl border border-border overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-muted/40 border-b border-border">
                    <th className="text-left px-3 py-2 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground">
                      Item
                    </th>
                    <th className="text-right px-3 py-2 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground">
                      Ordered
                    </th>
                    <th className="text-right px-3 py-2 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground">
                      Received
                    </th>
                    <th className="text-right px-3 py-2 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground hidden sm:table-cell">
                      Remaining
                    </th>
                    <th className="text-left px-3 py-2 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground hidden sm:table-cell">
                      UOM
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {(previewRecord.grnItems as GRNItemLine[]).map(
                    (item, idx) => (
                      <tr key={idx} className="hover:bg-muted/20">
                        <td className="px-3 py-2.5 font-medium max-w-[140px] truncate">
                          {item.itemName || `Item ${idx + 1}`}
                        </td>
                        <td className="px-3 py-2.5 text-right font-heading tabular-nums text-muted-foreground">
                          {item.orderedQty}
                        </td>
                        <td className="px-3 py-2.5 text-right font-heading tabular-nums text-foreground font-semibold">
                          {fmtQty(item.receivedQty)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-heading tabular-nums hidden sm:table-cell">
                          <span
                            className={
                              item.remainingQty > 0
                                ? "text-amber-600 dark:text-amber-400"
                                : "text-muted-foreground"
                            }
                          >
                            {fmtQty(item.remainingQty)}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-muted-foreground hidden sm:table-cell">
                          {item.uom || "—"}
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

    </>
  );
}
