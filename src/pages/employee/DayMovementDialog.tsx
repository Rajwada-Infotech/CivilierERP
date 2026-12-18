// One day's movement while on duty (from the app's location): trips outside the office, office visits, location off.
import { fmtDuration, fmtMinutes } from "@/lib/attendanceFormat"; // eslint-disable-line @typescript-eslint/no-unused-vars
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getPortalDayMovement, type DayMovement } from "@/api/employeePortalApi";
import { fmtDate, fmtTime, fmtWeekday } from "./employeeUi";

const dur = (s: number | null) => {
  if (s == null) return "—";
  return fmtDuration(s);
};
const what = (m: DayMovement) =>
  m.kind === "TrackingLost" ? <span className="text-destructive font-semibold">Tracking stopped (app closed)</span>
  : m.kind === "LocationOff" ? <span className="text-destructive font-semibold">Location turned off</span>
  : m.kind === "Visit" ? <span><b>{m.locationName ?? "Other office"}</b> <span className="text-xs text-muted-foreground">visit</span></span>
  : m.kind === "Travel" ? <span className="text-sky-700 dark:text-sky-400 font-semibold">{m.legLabel}</span>
  : <span className="text-amber-700 dark:text-amber-400 font-semibold">Outside office</span>;
const reason = (m: DayMovement) =>
  m.kind === "Visit" ? <span className="text-muted-foreground">Office visit</span>
  : m.kind === "Travel" ? <span className="text-muted-foreground">{m.reason ?? "Travel between offices"}</span>
  : m.reason ?? (m.hasVisit ? <span className="text-muted-foreground">Went to another office</span>
  : m.skipped ? <span className="text-destructive">Skipped — no reason given</span>
  : m.end || m.kind !== "Outside" ? <span className="text-destructive">Reason not given yet</span> : "—");

export default function DayMovementDialog({ date, onClose }: { date: string; onClose: () => void }) {
  const { data, isLoading, isError, error } = useQuery({ queryKey: ["ep-day-movement", date], queryFn: () => getPortalDayMovement(date) });
  const items = data?.movements ?? [];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Movement while on duty · {fmtDate(date)} {fmtWeekday(date)}</DialogTitle></DialogHeader>
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {isError && <p className="text-sm text-destructive">{(error as Error).message}</p>}
        {data && !items.length && <p className="text-sm text-muted-foreground">No movement recorded on this day.</p>}
        {items.length > 0 && (
          <>
            {/* Phones: cards */}
            <ul className="sm:hidden divide-y divide-foreground/15">
              {items.map((m) => (
                <li key={m.movementId} className="py-2.5 space-y-1 text-sm">
                  <div>{what(m)}</div>
                  <div className="tabular-nums text-muted-foreground">{fmtTime(m.start)} – {m.end ? fmtTime(m.end) : "now"} · {dur(m.seconds)}</div>
                  <div>{reason(m)}</div>
                </li>
              ))}
            </ul>
            {/* Larger screens: table */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-[0.6875rem] font-bold uppercase tracking-[0.12em] text-muted-foreground border-b border-foreground/30">
                  <th className="py-1.5 pr-3">What</th><th className="py-1.5 pr-3">From</th><th className="py-1.5 pr-3">To</th><th className="py-1.5 pr-3">Time</th><th className="py-1.5">Reason</th>
                </tr></thead>
                <tbody className="divide-y divide-foreground/10">
                  {items.map((m) => (
                    <tr key={m.movementId} className="align-top">
                      <td className="py-2 pr-3">{what(m)}</td>
                      <td className="py-2 pr-3 tabular-nums">{fmtTime(m.start)}</td>
                      <td className="py-2 pr-3 tabular-nums">{m.end ? fmtTime(m.end) : <span className="text-muted-foreground">now</span>}</td>
                      <td className="py-2 pr-3 tabular-nums">{dur(m.seconds)}</td>
                      <td className="py-2">{reason(m)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
