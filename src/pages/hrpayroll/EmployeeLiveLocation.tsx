// Super Admin only: where an employee is right now — shown only between today's Punch In and Punch Out (the server
// refuses anyone else and returns nothing outside that window). Refreshes every 60 s while open.
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Loader2, MapPin, RefreshCw } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getEmployeeLiveLocation } from "@/api/employeeMasterApi";
import { fmtTimeIst } from "@/lib/attendanceFormat";
import { HR_LBL } from "@/components/hrpayroll/HrUi";
import { KEY_LINE } from "@/components/sheet/sheetParts";

const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
};

export function EmployeeLiveLocationDialog({ id, name, onClose }: { id: number; name: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["employee-live-location", id], queryFn: () => getEmployeeLiveLocation(id), refetchInterval: 60_000, staleTime: 0 });
  const d = q.data;
  const loc = d?.location;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><MapPin size={16} /> {name} — current location</DialogTitle></DialogHeader>
        {q.isLoading && <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Loading…</p>}
        {q.isError && <p className="text-sm text-destructive">{(q.error as Error).message}</p>}
        {d && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span className={`px-2 py-0.5 text-xs font-semibold rounded ${d.status === "On duty" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" : "bg-muted text-muted-foreground"}`}>{d.status}</span>
              {d.punchIn && <span>In <b>{fmtTimeIst(d.punchIn)}</b></span>}
              {d.punchOut && <span>Out <b>{fmtTimeIst(d.punchOut)}</b></span>}
              <button type="button" onClick={() => q.refetch()} className={`${KEY_LINE} h-8 px-2.5 ml-auto text-xs`} disabled={q.isFetching}>
                <RefreshCw size={12} className={q.isFetching ? "animate-spin" : ""} /> Refresh
              </button>
            </div>
            {!loc && <p className="text-sm text-muted-foreground">{d.message}</p>}
            {loc && (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                  <div><p className={HR_LBL}>Updated</p><p className="mt-1">{fmtTimeIst(loc.at)} <span className="text-muted-foreground text-xs">· {ago(loc.at)}</span></p></div>
                  <div><p className={HR_LBL}>From</p><p className="mt-1">{loc.source}</p></div>
                  <div><p className={HR_LBL}>Accuracy</p><p className="mt-1">{loc.accuracyM != null ? `±${Math.round(loc.accuracyM)} m` : "—"}</p></div>
                  <div><p className={HR_LBL}>Where</p><p className="mt-1">{loc.result === "Inside" || loc.result === "Office" ? `At ${loc.nearest ?? "office"}` : loc.nearest ? `${Math.round(loc.distanceM ?? 0)} m from ${loc.nearest}` : loc.result ?? "—"}</p></div>
                </div>
                {Date.now() - new Date(loc.at).getTime() > 30 * 60_000 && (
                  <p className="text-xs text-amber-700 dark:text-amber-400">No newer reading for over 30 minutes — the app may be closed or location turned off.</p>
                )}
                <iframe title="Employee location map" className="w-full h-72 sm:h-80 border border-foreground/30" loading="lazy"
                  src={`https://maps.google.com/maps?q=${Number(loc.lat)},${Number(loc.lng)}&z=17&output=embed`} />
                <a className="inline-flex items-center gap-1 text-sm underline underline-offset-2" target="_blank" rel="noreferrer"
                  href={`https://www.google.com/maps?q=${Number(loc.lat)},${Number(loc.lng)}`}>Open in Google Maps <ExternalLink size={12} /></a>
              </>
            )}
            <p className="text-[0.6875rem] text-muted-foreground">Visible to Super Admin only, and only between the employee's Punch In and Punch Out.</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
