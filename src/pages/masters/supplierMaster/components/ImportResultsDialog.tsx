import { Check, X } from "lucide-react";
import { SheetMark } from "@/components/sheet/Sheet";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { KEY, RULE } from "../constants";
import type { ImportRowResult } from "../types";

/** The row-by-row outcome of a CSV import. */
export function ImportResultsDialog({ importResults, onClose }: { importResults: ImportRowResult[] | null; onClose: () => void }) {
  return (
    <Dialog
      open={!!importResults}
      onOpenChange={(open) => !open && onClose()}
    >
      <DialogContent className="sheet-frame max-w-lg" style={{ margin: 0 }}>
        <DialogHeader>
          <div className="pb-3" style={{ borderBottom: RULE }}>
            <p className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Vendors · CSV import</p>
            <DialogTitle className="font-heading text-lg font-bold tracking-tight mt-1">Import results</DialogTitle>
          </div>
        </DialogHeader>
        {importResults && (
          <div className="space-y-3 pt-1">
            <div className="flex items-center gap-4 flex-wrap">
              <SheetMark text={`${importResults.filter((r) => r.status === "success").length} imported`} tone="done" />
              {importResults.some((r) => r.status === "error") && (
                <SheetMark text={`${importResults.filter((r) => r.status === "error").length} failed`} tone="stopped" />
              )}
            </div>
            <div className="max-h-72 overflow-y-auto" style={{ border: RULE }}>
              {importResults.map((r, i) => (
                <div key={i} className="flex items-start gap-3 px-3 py-2 text-sm" style={i ? { borderTop: "1px solid hsl(var(--border) / 0.7)" } : undefined}>
                  <span className="font-heading text-[0.625rem] font-semibold tabular-nums text-muted-foreground shrink-0 mt-1 w-12">Row {r.row}</span>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium truncate text-foreground">{r.name}</p>
                    {r.message && <p className="text-xs text-destructive mt-0.5">{r.message}</p>}
                  </div>
                  {r.status === "success" ? <Check size={14} className="text-foreground shrink-0 mt-0.5" /> : <X size={14} className="text-destructive shrink-0 mt-0.5" />}
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-3 mt-2" style={{ borderTop: RULE }}>
          <button onClick={() => onClose()} className={`${KEY} h-9 px-4 bg-foreground text-card border border-foreground`}>
            Close
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
