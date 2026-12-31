// Attendance Records → "Punch attempts": every try to Punch In / Out, accepted or refused, with where the phone said it was,
// how sure it was, and why it was refused. Uses the page's period, company and search filters. HR can add the attendance
// when the employee really was at work (that keeps its own audit) and note what they found.
import { lazy, Suspense, useEffect, useState } from "react";
import { useBackState, useOnChange } from "@/hooks/useBackMemory";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { getPunchAttempts, reviewPunchAttempt, type PunchAttempt } from "@/api/employeeAttendanceApi";
import { getWorkLocations } from "@/api/workLocationMasterApi";
import { ServerPager } from "@/components/ServerPager";
import { HR_FIELD, HR_LBL, HR_NUM, HR_RULE, hrCard } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE } from "@/components/sheet/sheetParts";
import { SheetMark } from "@/components/sheet/Sheet";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const PunchMap = lazy(() => import("@/components/hrpayroll/LocationAreaPicker").then((m) => ({ default: m.PunchMap })));

const WHY: Record<string, string> = {
  OUTSIDE: "Outside the office", UNSURE: "GPS not sure enough", WEAK_GPS: "Weak GPS", TIMEOUT: "No location in time", STALE: "Old location", GPS_OFF: "GPS switched off", PERMISSION: "Location not allowed", PRECISE_OFF: "Precise location off",
  NO_OFFICE: "No office assigned", FACE: "Face check", EXPIRED: "Request expired", RULE: "Attendance rule",
};
const time = (s: string) => new Date(s).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const clock = (s: string) => new Date(s).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });
const kindOf = (a: PunchAttempt) => (a.kind === "in" ? "Punch In" : "Punch Out");
const resultOf = (a: PunchAttempt) => (a.accepted ? "Accepted" : WHY[a.code ?? ""] ?? "Refused");

function Detail({ a, canEdit, onClose, onAdd, onOpenDay }: { a: PunchAttempt; canEdit: boolean; onClose: () => void; onAdd: () => void; onOpenDay: (id: number) => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const m = useMutation({ retry: false, mutationFn: () => reviewPunchAttempt(a.id, note.trim()), onSuccess: (r) => { toast.success(r.message); qc.invalidateQueries({ queryKey: ["hr-attendance", "punch-attempts"] }); onClose(); }, onError: (e: Error) => { toast.error(e.message); } });
  const facts: [string, React.ReactNode][] = [
    ["Distance", a.distanceM == null ? "—" : `${a.distanceM.toLocaleString("en-IN")} m${a.radiusM ? ` (allowed ${a.radiusM} m)` : ""}`], ["GPS accuracy", a.accuracyM == null ? "—" : `± ${a.accuracyM} m`],
    ["Office", a.office ?? "—"], ["GPS readings taken", a.readings ?? "—"], ["Location taken at", a.locationAt ? clock(a.locationAt) : "—"], ["Phone", [a.platform, a.appVersion && (a.platform === "Web" ? a.appVersion : `app ${a.appVersion}`)].filter(Boolean).join(" · ") || "—"],
    ["That day", a.dayIn ? `In ${clock(a.dayIn)}${a.dayOut ? `, Out ${clock(a.dayOut)}` : ""}` : "No attendance recorded"],
  ];
  return (
    <Dialog open onOpenChange={(v) => { if (!v && !m.isPending) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{a.name}: {kindOf(a)} {a.accepted ? "accepted" : "refused"}</DialogTitle><DialogDescription>{time(a.at)}{a.employeeCode && ` · ${a.employeeCode}`}</DialogDescription></DialogHeader>
        {!a.accepted && a.reason && <p className="border border-destructive bg-destructive/5 px-3 py-2 text-sm text-destructive">{a.reason}</p>}
        {a.lat != null && a.lng != null ? (
          <Suspense fallback={<div className="h-[280px] border border-foreground/40" />}>
            <PunchMap at={{ lat: Number(a.lat), lng: Number(a.lng) }} accuracyM={a.accuracyM} office={a.officeLat != null && a.officeLng != null && a.radiusM ? { lat: Number(a.officeLat), lng: Number(a.officeLng), radius: a.radiusM, name: a.office ?? "Office" } : null} />
          </Suspense>
        ) : <p className="text-sm text-muted-foreground">No map: the phone sent no location, or this attempt is from before locations were kept.</p>}
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">{facts.map(([l, v]) => <div key={l} className="min-w-0"><dt className={HR_LBL}>{l}</dt><dd className={`mt-0.5 break-words font-semibold ${HR_NUM}`}>{v}</dd></div>)}</dl>
        {a.reviewedAt && <p className="border-l-2 border-foreground/30 pl-3 text-sm">Reviewed by {a.reviewedBy ?? "HR"}, {time(a.reviewedAt)}: {a.reviewNote}</p>}
        {canEdit && !a.accepted && !a.reviewedAt && (
          <div className="flex flex-wrap gap-2">
            <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="What you found, for example: was at the office, weak GPS indoors" aria-label="Review note" className={`${HR_FIELD} !w-auto min-w-0 flex-1 basis-60`} />
            <button type="button" disabled={!note.trim() || m.isPending} onClick={() => m.mutate()} className={`${KEY_LINE} h-9 px-3`}>{m.isPending ? "Saving…" : "Mark reviewed"}</button>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {a.attendanceId ? <button type="button" onClick={() => onOpenDay(a.attendanceId!)} className={`${KEY_INK} h-9 px-4`}>Open that day</button>
            : canEdit && !a.accepted && <button type="button" onClick={onAdd} className={`${KEY_INK} h-9 px-4`}>Add attendance</button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function PunchAttempts({ from, to, companyId, search, canEdit, onAdd, onOpenDay }: {
  from: string; to: string; companyId: string; search: string; canEdit: boolean; onAdd: (date: string, employeeId: number) => void; onOpenDay: (attendanceId: number) => void;
}) {
  const [status, setStatus] = useBackState("attempts-status", "refused");
  const [office, setOffice] = useBackState("attempts-office", "");
  const [page, setPage] = useBackState("attempts-page", 1);
  const [size, setSize] = useBackState("attempts-size", 20);
  const [open, setOpen] = useState<PunchAttempt | null>(null);
  const [q, setQ] = useState(search.trim());
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t); }, [search]);
  useOnChange([from, to, companyId, q, status, office], () => setPage(1));
  const offices = useQuery({ queryKey: ["work-location-master"], queryFn: getWorkLocations, staleTime: 5 * 60_000 });
  const params = { from, to, page: String(page), pageSize: String(size), ...(companyId && { companyId }), ...(q && { q }), ...(status && { status }), ...(office && { locationId: office }) };
  const { data, isLoading, isError, error } = useQuery({ queryKey: ["hr-attendance", "punch-attempts", params], queryFn: () => getPunchAttempts(params), placeholderData: keepPreviousData });
  const rows = data?.rows ?? [];
  const th = `${HR_LBL} px-3 py-2 text-left`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Result" className={`${HR_FIELD} !w-auto max-w-full`}>
          <option value="refused">Refused</option><option value="accepted">Accepted</option><option value="">All attempts</option>
          <optgroup label="Refused because">{Object.entries(WHY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</optgroup>
        </select>
        <select value={office} onChange={(e) => setOffice(e.target.value)} aria-label="Office" className={`${HR_FIELD} !w-auto max-w-full`}>
          <option value="">All offices</option>{(Array.isArray(offices.data) ? offices.data : []).map((l) => <option key={l.LocationId} value={l.LocationId}>{l.LocationName}</option>)}
        </select>
        {data?.enabled && <span className="text-sm text-muted-foreground">{data.refused} refused in this period</span>}
      </div>
      <div className={hrCard}>
        {isError ? <p className="p-5 text-sm text-destructive">{(error as Error).message}</p> : isLoading ? <p className="p-5 text-sm text-muted-foreground">Loading…</p>
          : !data?.enabled ? <p className="p-5 text-sm text-muted-foreground">Punch attempts show here once migration 792 has run on the server.</p>
          : rows.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">No {status === "accepted" ? "accepted" : status ? "refused" : ""} punch attempts for these filters.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr style={{ borderBottom: HR_RULE }}>{["Employee", "When", "Punch", "Result", "Office", "Distance", "GPS accuracy"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-foreground/15">
                {rows.map((a) => (
                  <tr key={a.id} onClick={() => setOpen(a)} className="cursor-pointer hover:bg-primary/5">
                    <td className="px-3 py-2.5"><button type="button" onClick={(e) => { e.stopPropagation(); setOpen(a); }} className="!whitespace-normal text-left font-semibold hover:underline">{a.name}</button>{a.reviewedAt && <span className="block text-xs text-muted-foreground">Reviewed</span>}</td>
                    <td className={`whitespace-nowrap px-3 py-2.5 ${HR_NUM}`}>{time(a.at)}</td>
                    <td className="px-3 py-2.5">{a.kind === "in" ? "In" : "Out"}</td>
                    <td className="px-3 py-2.5 [&>span]:!whitespace-normal"><SheetMark text={resultOf(a)} tone={a.accepted ? "done" : "stopped"} />{!a.accepted && a.dayIn && <span className="mt-0.5 block text-xs text-muted-foreground">Attendance recorded that day</span>}</td>
                    <td className="px-3 py-2.5">{a.office ?? "—"}</td>
                    <td className={`whitespace-nowrap px-3 py-2.5 ${HR_NUM}`}>{a.distanceM == null ? "—" : `${a.distanceM.toLocaleString("en-IN")} m`}</td>
                    <td className={`whitespace-nowrap px-3 py-2.5 ${HR_NUM}`}>{a.accuracyM == null ? "—" : `± ${a.accuracyM} m`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data?.enabled && data.total > 0 && <ServerPager page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} onPageSizeChange={(n) => { setSize(n); setPage(1); }} />}
      </div>
      {open && <Detail a={open} canEdit={canEdit} onClose={() => setOpen(null)} onAdd={() => { onAdd(open.day, open.employeeId); setOpen(null); }} onOpenDay={onOpenDay} />}
    </div>
  );
}
