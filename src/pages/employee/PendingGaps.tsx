// Pending box: trips outside the office and tracking gaps (no location for over 30 min) waiting for the employee's
// reason. A Work reason on HR's list counts as working time; anything else, or no answer, counts as snap.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPinOff } from "lucide-react";
import { toast } from "sonner";
import { getPortalGapReasons, getPortalPendingGaps, givePortalGapReason, type PendingGap } from "@/api/employeePortalApi";
import { Card, fieldCls, isViewOnly, keyInk, keyLine } from "./employeeUi";

const t = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
const d = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const dur = (a: string, b: string | null) => {
  const m = Math.max(1, Math.round(((b ? Date.parse(b) : Date.now()) - Date.parse(a)) / 60000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} m` : `${m} m`;
};
const KIND = { TrackingLost: "No location recorded", LocationOff: "Location turned off", Outside: "Outside the office" } as const;

export default function PendingGaps() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["ep-pending-gaps"], queryFn: getPortalPendingGaps, staleTime: 30_000, refetchInterval: 120_000 });
  const list = (data?.pending ?? []).filter((g) => g.returnedAt);
  const { data: rs } = useQuery({ queryKey: ["ep-gap-reasons"], queryFn: getPortalGapReasons, staleTime: 10 * 60_000, enabled: list.length > 0 });
  const reasons = rs?.reasons ?? [];
  const [open, setOpen] = useState<PendingGap | null>(null);
  const [reason, setReason] = useState("");
  const save = useMutation({
    mutationFn: () => givePortalGapReason(open!.movementId, reason.trim()),
    onSuccess: (r) => {
      qc.setQueryData(["ep-pending-gaps"], r);
      toast.success("Reason saved.");
      setOpen(null); setReason("");
      qc.invalidateQueries({ queryKey: ["ep-attendance"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!list.length) return null;
  const work = reasons.find((r) => r.reason === reason.trim())?.category === "Work";

  return (
    <Card className="mb-6 border-orange-500/60" title={`Pending — reason needed · ${list.length}`} right={<MapPinOff size={16} className="text-orange-600" />}>
      <div className="px-4 py-3">
        <p className="text-sm text-muted-foreground mb-3">
          Your location wasn't recorded or you were away during these times. A <b>work</b> reason counts as working time;
          any other reason, or no answer, counts as snap.
        </p>
        <ul className="divide-y divide-foreground/15">
          {list.map((g) => (
            <li key={g.movementId} className="py-2.5 flex flex-wrap items-center gap-3 justify-between">
              <span className="text-sm">
                <b>{d(g.leftAt)}</b> · {t(g.leftAt)} – {t(g.returnedAt!)} <span className="text-muted-foreground">· {dur(g.leftAt, g.returnedAt)} · {KIND[g.kind]}</span>
              </span>
              <button className={keyLine} disabled={isViewOnly()} onClick={() => { setOpen(g); setReason(""); }}>Give reason</button>
            </li>
          ))}
        </ul>
        {open && (
          <div className="mt-4 p-4 border border-foreground/30 space-y-3">
            <p className="text-sm"><b>{d(open.leftAt)}</b> · {t(open.leftAt)} – {t(open.returnedAt!)} ({dur(open.leftAt, open.returnedAt)})</p>
            <div className="flex flex-wrap gap-2">
              {reasons.map((r) => (
                <button key={r.reason} type="button" onClick={() => setReason(r.reason)}
                  className={`h-8 px-3 text-xs border ${reason === r.reason ? "bg-foreground text-background border-foreground" : "border-foreground/30 hover:bg-primary/10"}`}>
                  {r.reason} <span className="opacity-60">· {r.category === "Work" ? "work" : "snap"}</span>
                </button>
              ))}
            </div>
            <input className={fieldCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Or write the reason" />
            <p className="text-xs text-muted-foreground">{reason.trim() ? (work ? "Counted as working time." : "Counted as snap (not a work reason on the list).") : "Choose or write a reason."}</p>
            <div className="flex gap-2">
              <button className={keyLine} onClick={() => setOpen(null)}>Cancel</button>
              <button className={keyInk} disabled={reason.trim().length < 3 || save.isPending || isViewOnly()} onClick={() => save.mutate()}>
                {save.isPending ? "Saving…" : "Submit reason"}
              </button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
