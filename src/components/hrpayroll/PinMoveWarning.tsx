// Shown before a Work Location change that would leave its employees' usual punches outside the marked circle.
import { Loader2, TriangleAlert } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_LINE, KEY_RED_SOLID } from "@/components/sheet/sheetParts";
import type { PinMoveImpact } from "@/api/workLocationMasterApi";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function PinMoveWarning({ impact: m, saving, onBack, onConfirm }: { impact: PinMoveImpact; saving: boolean; onBack: () => void; onConfirm: () => void }) {
  const change = m.closing
    ? "It becomes inactive"
    : [m.moved > 0 && `The pin moves ${m.moved} m`, m.radiusTo !== m.radiusFrom && `the radius goes from ${m.radiusFrom} m to ${m.radiusTo} m`].filter(Boolean).join(" and ").replace(/^t/, "T");
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onBack(); }}>
      <DialogContent className="sheet-frame max-w-lg" style={{ margin: 0 }}>
        <DialogHeader>
          <div className="pb-3 text-left" style={{ borderBottom: HR_RULE }}>
            <p className={HR_LBL}>{m.name}</p>
            <DialogTitle className="mt-1 flex items-center gap-2 font-heading text-lg font-bold tracking-tight">
              <TriangleAlert size={18} className="shrink-0 text-destructive" /> Employees may not be able to punch here
            </DialogTitle>
          </div>
        </DialogHeader>
        <DialogDescription asChild>
          <div className="space-y-2 text-sm text-foreground">
            <p>
              {change}.{" "}
              {m.punches
                ? <><b>{m.outside} of {count(m.punches, "punch", "punches")}</b> made here in the last {m.days} days would be refused.</>
                : <>{count(m.assigned, "employee")} can punch here, and there are no punches from the last {m.days} days to check the change against.</>}
            </p>
            {m.punchedIn > 0 && <p>{count(m.punchedIn, "employee is", "employees are")} punched in here now. Punch Out and location tracking use the change at once.</p>}
          </div>
        </DialogDescription>
        {m.people.length > 0 && (
          <ul className="thin-scroll max-h-56 overflow-y-auto border border-foreground text-sm" aria-label="Employees affected">
            {m.people.map((p) => (
              <li key={p.employeeId} className="flex items-baseline justify-between gap-3 px-3 py-2 [&:not(:last-child)]:border-b [&:not(:last-child)]:border-border">
                <span className="min-w-0 break-words">{p.name}</span>
                <span className={`shrink-0 text-xs text-muted-foreground ${HR_NUM}`}>{p.outside} of {p.punches} refused</span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" autoFocus onClick={onBack} disabled={saving} className={`${KEY_LINE} h-9 px-4`}>Go back</button>
          <button type="button" onClick={onConfirm} disabled={saving} className={`${KEY_RED_SOLID} h-9 px-4`}>
            {saving && <Loader2 size={13} className="animate-spin" />} {m.closing ? "Make inactive anyway" : "Save anyway"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
