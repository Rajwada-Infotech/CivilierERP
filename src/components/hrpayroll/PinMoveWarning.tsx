// Asked before a saved Work Location's pin, radius or status is changed: old and new side by side, and who could no longer
// punch there. A change that would refuse people needs a tick as well.
import { Fragment, useState } from "react";
import { Loader2, MapPin, TriangleAlert } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE, KEY_RED_SOLID } from "@/components/sheet/sheetParts";
import type { PinMoveImpact } from "@/api/workLocationMasterApi";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const at = (p: { lat: number; lng: number }) => `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;

export function PinMoveWarning({ impact: m, saving, onBack, onConfirm }: { impact: PinMoveImpact; saving: boolean; onBack: () => void; onConfirm: () => void }) {
  const [checked, setChecked] = useState(false);
  const pin = m.moved > 0;
  const rows = [
    pin && ["Pin", at(m.from), at(m.to)],
    m.radiusFrom !== m.radiusTo && ["Radius", `${m.radiusFrom} m`, `${m.radiusTo} m`],
    m.closing && ["Status", "Active", "Inactive"],
  ].filter((r): r is string[] => !!r);
  const Icon = m.risk ? TriangleAlert : MapPin;
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onBack(); }}>
      <DialogContent className="sheet-frame max-w-lg" style={{ margin: 0 }}>
        <DialogHeader>
          <div className="pb-3 text-left" style={{ borderBottom: HR_RULE }}>
            <p className={HR_LBL}>{m.name}</p>
            <DialogTitle className="mt-1 flex items-center gap-2 font-heading text-lg font-bold tracking-tight">
              <Icon size={18} className={`shrink-0 ${m.risk ? "text-destructive" : ""}`} /> {m.risk ? "Employees may not be able to punch here" : pin ? `Move this location by ${m.moved} m?` : "Change this location?"}
            </DialogTitle>
          </div>
        </DialogHeader>
        {/* A grid, not a table: the app turns tables into cards on phones, which would part the old value from the new. */}
        <div className="grid grid-cols-[auto_1fr_1fr] gap-x-3 gap-y-1.5 text-xs">
          <span /><span className={HR_LBL}>Now</span><span className={HR_LBL}>New</span>
          {rows.map(([label, was, will]) => (
            <Fragment key={label}><span className="text-muted-foreground">{label}</span><span className={HR_NUM}>{was}</span><span className={`font-semibold ${HR_NUM}`}>{will}</span></Fragment>
          ))}
        </div>
        <DialogDescription asChild>
          <div className="space-y-2 text-sm text-foreground">
            {m.risk && (
              <p>
                {pin && <>The pin moves {m.moved} m. </>}
                {m.punches
                  ? <><b>{m.outside} of {count(m.punches, "punch", "punches")}</b> made here in the last {m.days} days would be refused.</>
                  : <>{count(m.assigned, "employee")} can punch here, and there are no punches from the last {m.days} days to check the change against.</>}
              </p>
            )}
            <p>Punch In, Punch Out and location tracking use the change at once{m.punchedIn > 0 && <>; {count(m.punchedIn, "employee is", "employees are")} punched in here now</>}.</p>
          </div>
        </DialogDescription>
        {m.risk && m.people.length > 0 && (
          <ul className="thin-scroll max-h-56 overflow-y-auto border border-foreground text-sm" aria-label="Employees affected">
            {m.people.map((p) => (
              <li key={p.employeeId} className="flex items-baseline justify-between gap-3 px-3 py-2 [&:not(:last-child)]:border-b [&:not(:last-child)]:border-border">
                <span className="min-w-0 break-words">{p.name}</span>
                <span className={`shrink-0 text-xs text-muted-foreground ${HR_NUM}`}>{p.outside} of {p.punches} refused</span>
              </li>
            ))}
          </ul>
        )}
        {m.risk && (
          <label className="flex cursor-pointer items-start gap-2 text-sm">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0" style={{ accentColor: "hsl(var(--foreground))" }} />
            I have checked this change and it is correct
          </label>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" autoFocus onClick={onBack} disabled={saving} className={`${KEY_LINE} h-9 px-4`}>Go back</button>
          <button type="button" onClick={onConfirm} disabled={saving || (m.risk && !checked)} className={`${m.risk ? KEY_RED_SOLID : KEY_INK} h-9 px-4`}>
            {saving && <Loader2 size={13} className="animate-spin" />} {m.closing ? "Yes, make inactive" : pin ? "Yes, move the pin" : "Yes, save the change"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
