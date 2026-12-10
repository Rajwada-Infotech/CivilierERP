import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CalendarCheck, Loader2, Pencil, Plus, Trash2, Save } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrStatStrip, hrCard, HR_FIELD, HR_HEAD, HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE, KEY_RED } from "@/components/sheet/sheetParts";
import { SheetMark, type MarkTone } from "@/components/sheet/Sheet";
import { ExportMenu } from "@/components/ExportMenu";
import { DateInput, DateTimeInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  getHrFilterOptions, getHrPunchPhoto, getHrRecord, getHrRecords, getHrSummary, getNotMarked,
  hrAddBreak, hrDeleteBreak, hrDeleteRecord, hrUpdateBreak, hrUpdateRecord,
  type AttendanceMovement, type AttendanceRecord, type HrFilters, type LocationPointAudit,
} from "@/api/employeeAttendanceApi";
import { getWorkLocations } from "@/api/workLocationMasterApi";
import { fmtDateIst, fmtDateTimeIst, fmtDuration, fmtTimeIst, fromIstInput, toIstInput, todayIstDate } from "@/lib/attendanceFormat";

// Sheet fields and labels (docs/DESIGN.md). HR_FIELD is w-full; inline fields keep their own width.
const inputCls = HR_FIELD.replace("w-full ", "");
const labelCls = `block ${HR_LBL} mb-1.5`;
// Status on the sheet: settled solid, under way half, waiting hatched, incomplete red.
const STATUS_TONE: Record<string, MarkTone> = {
  Present: "done",
  Working: "moving",
  "On Break": "waiting",
  Incomplete: "stopped",
};
const NUM = "font-heading tabular-nums";
const FLAG_TEXT: Record<string, string> = { MISSING_OUT: "Out Time missing", OPEN_BREAK: "Break not stopped" };

type Tab = "records" | "summary" | "missing";
type Period = "daily" | "weekly" | "monthly";

const addDays = (isoDate: string, n: number) => new Date(new Date(`${isoDate}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
function periodRange(period: Period, anchor: string): { from: string; to: string } {
  if (period === "daily") return { from: anchor, to: anchor };
  if (period === "weekly") {
    const dow = (new Date(`${anchor}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
    const from = addDays(anchor, -dow);
    return { from, to: addDays(from, 6) };
  }
  const [y, m] = anchor.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${y}-${String(m).padStart(2, "0")}-01`, to: `${y}-${String(m).padStart(2, "0")}-${String(last).padStart(2, "0")}` };
}

function StatusBadge({ r }: { r: AttendanceRecord }) {
  return (
    <div className="flex flex-col gap-1 items-start">
      <SheetMark text={r.status} tone={STATUS_TONE[r.status] ?? "waiting"} />
      {r.flags.map((f) => (
        <span key={f} className="text-[0.625rem] text-destructive flex items-center gap-1"><AlertTriangle size={10} /> {FLAG_TEXT[f]}</span>
      ))}
      {r.hrEdited && <span className="text-[0.625rem] text-muted-foreground">HR corrected</span>}
    </div>
  );
}

// ── Delete a whole day's record (reason required, kept in the audit trail) ──
function DeleteRecordDialog({ rec, onClose }: { rec: AttendanceRecord; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const del = useMutation({
    mutationFn: () => hrDeleteRecord(rec.attendanceId, reason.trim()),
    onSuccess: () => { toast.success("Attendance record deleted"); qc.invalidateQueries({ queryKey: ["hr-attendance"] }); onClose(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sheet-frame max-w-md" style={{ margin: 0 }}>
        <DialogHeader><DialogTitle className={HR_HEAD}>Delete attendance</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <p>Delete <b>{rec.employeeName}</b>'s attendance for <b>{fmtDateIst(rec.attendanceDate)}</b> (In {fmtTimeIst(rec.inTime)}{rec.outTime ? `, Out ${fmtTimeIst(rec.outTime)}` : ""})? Its breaks, punch photos and locations are removed too. The deletion and your reason stay in the audit trail.</p>
          <div>
            <label className={labelCls}>Reason (required) *</label>
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Punched by mistake" className={`${inputCls} w-full`} autoFocus />
          </div>
          <div className="flex justify-end gap-2">
            <button onClick={onClose} className={`${KEY_LINE} h-9 px-4`}>Cancel</button>
            <button onClick={() => reason.trim().length >= 3 ? del.mutate() : toast.warning("Enter the reason for the deletion first")} disabled={del.isPending} className={`${KEY_RED} h-9 px-4`}>
              {del.isPending ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />} Delete record
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Record detail + HR correction ───────────────────────────────────────────

// The live photo and device location captured at an Employee Portal punch (In and Out), when there are any.
function PunchEvidence({ rec }: { rec: AttendanceRecord }) {
  const sides = ([["In", rec.hasInPhoto, rec.inLocation, "in"], ["Out", rec.hasOutPhoto, rec.outLocation, "out"]] as const).filter(([, photo, loc]) => photo || loc);
  const photos = useQuery({
    queryKey: ["hr-attendance-photos", rec.attendanceId, rec.hasInPhoto, rec.hasOutPhoto],
    queryFn: async () => ({
      in: rec.hasInPhoto ? (await getHrPunchPhoto(rec.attendanceId, "in")).photo : null,
      out: rec.hasOutPhoto ? (await getHrPunchPhoto(rec.attendanceId, "out")).photo : null,
    }),
    enabled: !!(rec.hasInPhoto || rec.hasOutPhoto),
    staleTime: 5 * 60_000,
  });
  if (!sides.length) return null;
  return (
    <div className="bg-card p-4" style={{ border: HR_RULE }}>
      <p className={`${HR_HEAD} mb-3`}>Punch photo and location <span className="text-xs text-muted-foreground font-normal normal-case tracking-normal">— captured live on the Employee Portal</span></p>
      <div className="grid sm:grid-cols-2 gap-4">
        {sides.map(([label, , loc, key]) => (
          <div key={label} className="space-y-2">
            <p className={HR_LBL}>{label}</p>
            {photos.data?.[key] ? <img src={photos.data[key]!} alt={`${label} photo`} className="w-full max-w-[16rem] border border-foreground/30" /> : <div className="w-full max-w-[16rem] aspect-[4/3] bg-muted/40 flex items-center justify-center text-xs text-muted-foreground">{photos.isLoading ? "Loading…" : "No photo"}</div>}
            {loc ? (
              <a href={`https://www.google.com/maps?q=${loc.lat},${loc.lng}`} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-2 block">
                {loc.lat.toFixed(6)}, {loc.lng.toFixed(6)}{loc.accuracyM != null ? ` (±${loc.accuracyM} m)` : ""} — open map
              </a>
            ) : <p className="text-xs text-muted-foreground">No location</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

// Trips outside the employee's own work locations and visits to other offices, from the app's location (every 100 m move).
function MovementLog({ items }: { items: AttendanceMovement[] }) {
  return (
    <div className="bg-card p-4" style={{ border: HR_RULE }}>
      <p className={`${HR_HEAD} mb-3`}>Movement while on duty <span className="text-xs text-muted-foreground font-normal normal-case tracking-normal">— from the app's location</span></p>
      {!items.length && <p className="text-sm text-muted-foreground">No movement recorded yet. Trips outside the office, visits to other offices and location-off times appear here when the employee uses the Employee Portal App 1.1.0 or newer.</p>}
      {items.length > 0 && (
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className={`${HR_LBL} text-left`}><th className="py-1.5 pr-3">What</th><th className="py-1.5 pr-3">From</th><th className="py-1.5 pr-3">To</th><th className="py-1.5 pr-3">Time</th><th className="py-1.5">Reason</th></tr></thead>
          <tbody>
            {items.map((m) => (
              <tr key={m.movementId} className={`border-t border-foreground/10 align-top ${m.alert ? "bg-amber-500/10" : ""} ${m.autoDismissed ? "opacity-60" : ""}`}>
                <td className="py-2 pr-3">{m.kind === "TrackingLost" ? <span className="text-destructive font-semibold">Tracking stopped (app closed)</span> : m.kind === "LocationOff" ? <span className="text-destructive font-semibold">Location turned off</span> : m.kind === "Visit" ? <span><b>{m.locationName ?? "Other office"}</b> <span className="text-xs text-muted-foreground">visit</span></span> : <span className="text-amber-700 dark:text-amber-400 font-semibold">Outside office</span>}
                  {m.confirmNote && <span className="block max-w-[22rem] text-[0.6875rem] font-normal text-muted-foreground">Confirmed: {m.confirmNote}</span>}</td>
                <td className="py-2 pr-3 tabular-nums">{fmtTimeIst(m.start)}</td>
                <td className="py-2 pr-3 tabular-nums">{m.end ? fmtTimeIst(m.end) : <span className="text-muted-foreground">{m.kind === "LocationOff" || m.kind === "TrackingLost" ? "still off" : "still there"}</span>}</td>
                <td className="py-2 pr-3 tabular-nums">{m.seconds != null ? fmtDuration(m.seconds) : "—"}</td>
                <td className="py-2">{m.autoDismissed ? <span className="text-muted-foreground">Ignored — {m.dismissNote ?? "GPS drift"}</span>
                  : m.kind === "Visit" ? <span className="text-muted-foreground">Office visit</span>
                  : m.reason ?? (m.hasVisit ? <span className="text-muted-foreground">Went to another office</span>
                  : m.skipped ? <span className="text-destructive font-semibold">Skipped — no reason given</span>
                  : m.end || m.kind === "LocationOff" || m.kind === "TrackingLost" ? <span className="text-destructive">Reason not given yet</span> : "—")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}
    </div>
  );
}

const POINT_TONE: Record<string, string> = { Inside: "text-emerald-700 dark:text-emerald-400", Outside: "text-amber-700 dark:text-amber-400", Office: "text-sky-700 dark:text-sky-400",
  Uncertain: "text-muted-foreground", LowAccuracy: "text-destructive", Jump: "text-destructive", Ignored: "text-muted-foreground" };
/** Every GPS point of the day with its accuracy, distance and how it was judged (why a trip was or was not confirmed). */
function LocationPointsLog({ points }: { points: LocationPointAudit[] }) {
  const [open, setOpen] = useState(false);
  if (!points.length) return null;
  const counts = points.reduce<Record<string, number>>((m, p) => ({ ...m, [p.result]: (m[p.result] ?? 0) + 1 }), {});
  return (
    <div className="mt-4">
      <button className={`${HR_HEAD} underline underline-offset-2`} onClick={() => setOpen((x) => !x)}>
        {open ? "Hide" : "Show"} location points ({points.length})
      </button>
      <span className="ml-2 text-xs text-muted-foreground">{Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(" · ")}</span>
      {open && (
        <div className="mt-2 max-h-80 overflow-auto">
          <table className="w-full text-xs">
            <thead><tr className={`${HR_LBL} text-left`}><th className="py-1 pr-3">Time</th><th className="py-1 pr-3">Result</th><th className="py-1 pr-3">Accuracy</th><th className="py-1 pr-3">Distance / radius</th><th className="py-1 pr-3">Note</th><th className="py-1">Map</th></tr></thead>
            <tbody>{points.map((p) => (
              <tr key={p.pointId} className="border-t border-foreground/10 align-top">
                <td className="py-1 pr-3 tabular-nums">{fmtTimeIst(p.at)}</td>
                <td className={`py-1 pr-3 font-semibold ${POINT_TONE[p.result] ?? ""}`}>{p.result}</td>
                <td className="py-1 pr-3 tabular-nums">{p.accuracyM != null ? `±${Math.round(p.accuracyM)} m` : "—"}</td>
                <td className="py-1 pr-3 tabular-nums">{p.distanceM != null ? `${Math.round(p.distanceM)} m` : "—"}{p.radiusM != null ? ` / ${p.radiusM} m` : ""}{p.locationName ? ` · ${p.locationName}` : ""}</td>
                <td className="py-1 pr-3">{p.note ?? ""}</td>
                <td className="py-1"><a className="underline" href={`https://www.google.com/maps?q=${p.lat},${p.lng}`} target="_blank" rel="noreferrer">open</a></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function RecordDialog({ id, canEdit, onClose }: { id: number; canEdit: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["hr-attendance-record", id], queryFn: () => getHrRecord(id) });
  const rec = data?.record;

  const [inV, setInV] = useState("");
  const [outV, setOutV] = useState("");
  const [inLoc, setInLoc] = useState("");
  const [outLoc, setOutLoc] = useState("");
  const { data: locations } = useQuery({ queryKey: ["work-location-master"], queryFn: getWorkLocations, staleTime: 5 * 60 * 1000, enabled: canEdit });
  const locOptions = (Array.isArray(locations) ? locations : []).filter((l) => l.IsActive !== false);
  const [reason, setReason] = useState("");
  const [newStart, setNewStart] = useState("");
  const [newEnd, setNewEnd] = useState("");
  const [edits, setEdits] = useState<Record<number, { start: string; end: string }>>({});

  useEffect(() => {
    if (!rec) return;
    setInV(toIstInput(rec.inTime));
    setOutV(toIstInput(rec.outTime));
    setInLoc(rec.inWorkLocation ? String(rec.inWorkLocation.id) : "");
    setOutLoc(rec.outWorkLocation ? String(rec.outWorkLocation.id) : "");
    setEdits(Object.fromEntries(rec.breaks.map((b) => [b.breakId, { start: toIstInput(b.start), end: toIstInput(b.end) }])));
  }, [rec]);

  const refresh = (res: { record: AttendanceRecord }) => {
    qc.setQueryData(["hr-attendance-record", id], (old: object | undefined) => ({ ...(old ?? {}), ...res }));
    qc.invalidateQueries({ queryKey: ["hr-attendance"] });
    setReason("");
  };
  const fail = (e: Error) => toast.error(e.message);
  const needReason = () => {
    if (reason.trim().length < 3) { toast.warning("Enter the reason for this correction first"); return false; }
    return true;
  };

  const saveTimes = useMutation({
    mutationFn: () => hrUpdateRecord(id, {
      inTime: fromIstInput(inV) ?? undefined, outTime: outV ? fromIstInput(outV) : null,
      inLocationId: inLoc ? Number(inLoc) : null, outLocationId: outLoc ? Number(outLoc) : null, reason,
    }),
    onSuccess: (r) => { refresh(r); toast.success("Attendance corrected"); }, onError: fail,
  });
  const addBreak = useMutation({
    mutationFn: () => hrAddBreak(id, { start: fromIstInput(newStart)!, end: newEnd ? fromIstInput(newEnd) : null, reason }),
    onSuccess: (r) => { refresh(r); setNewStart(""); setNewEnd(""); toast.success("Break added"); }, onError: fail,
  });
  const saveBreak = useMutation({
    mutationFn: (b: { id: number; start: string; end: string }) =>
      hrUpdateBreak(b.id, { start: fromIstInput(b.start) ?? undefined, end: b.end ? fromIstInput(b.end) : null, reason }),
    onSuccess: (r) => { refresh(r); toast.success("Break corrected"); }, onError: fail,
  });
  const delBreak = useMutation({
    mutationFn: (breakId: number) => hrDeleteBreak(breakId, reason),
    onSuccess: (r) => { refresh(r); toast.success("Break removed"); }, onError: fail,
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sheet-frame max-w-3xl max-h-[90vh] overflow-y-auto" style={{ margin: 0 }}>
        <DialogHeader>
          <DialogTitle className={HR_HEAD}>{rec ? `${rec.employeeName} · ${rec.employeeCode} — ${fmtDateIst(rec.attendanceDate)}` : "Attendance"}</DialogTitle>
        </DialogHeader>
        {isLoading || !rec ? (
          <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Loading…</p>
        ) : (
          <div className="space-y-5 text-sm">
            <div className="grid grid-cols-2 sm:grid-cols-3 bg-card" style={{ border: HR_RULE }}>
              {[
                ["In Time", fmtTimeIst(rec.inTime)], ["Out Time", rec.outTime ? fmtTimeIst(rec.outTime) : "—"], ["Breaks", String(rec.breakCount)],
                ["Break Duration", fmtDuration(rec.breakSeconds)], ["Working Duration", fmtDuration(rec.totalSeconds)], ["Net Working Hours", fmtDuration(rec.netSeconds)],
                ["In Location", rec.inWorkLocation ? `${rec.inWorkLocation.name ?? "—"}${rec.inWorkLocation.distanceM != null ? ` · ${Math.round(rec.inWorkLocation.distanceM)} m` : ""}` : "—"],
                ["Out Location", rec.outWorkLocation ? `${rec.outWorkLocation.name ?? "—"}${rec.outWorkLocation.distanceM != null ? ` · ${Math.round(rec.outWorkLocation.distanceM)} m` : ""}` : "—"],
                ["HR edited", rec.hrEdited ? "Yes" : "No"],
              ].map(([k, v], i) => (
                <div key={k} className="px-3 py-2.5" style={{ borderLeft: i % 3 ? "1px solid hsl(var(--foreground) / 0.15)" : undefined, borderTop: i >= 3 ? "1px solid hsl(var(--foreground) / 0.15)" : undefined }}>
                  <p className={HR_LBL}>{k}</p><p className={`${NUM} mt-1 font-bold`}>{v}</p>
                </div>
              ))}
            </div>
            {((rec.officialSeconds ?? 0) > 0 || (rec.extraSeconds ?? 0) > 0) && (
              <p className="text-xs text-muted-foreground">
                Official work out of office (counted as work): <b className={NUM}>{fmtDuration(rec.officialSeconds ?? 0)}</b>
                {" · "}Extra break time beyond the allowance: <b className={`${NUM} ${(rec.extraSeconds ?? 0) > 0 ? "text-destructive" : ""}`}>{fmtDuration(rec.extraSeconds ?? 0)}</b>
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <StatusBadge r={rec} />
              <span className="text-xs text-muted-foreground">{[rec.companyName, rec.department, rec.projectName].filter(Boolean).join(" · ") || "—"}</span>
            </div>

            <PunchEvidence rec={rec} />

            <MovementLog items={data?.movements ?? []} />
            <LocationPointsLog points={data?.points ?? []} />

            {canEdit && (
              <div className="bg-card p-4 space-y-3" style={{ border: HR_RULE }}>
                <p><span className={HR_HEAD}>HR correction</span> <span className="text-xs text-muted-foreground">— every change is recorded in the audit trail</span></p>
                <div>
                  <label className={labelCls}>Reason (required) *</label>
                  <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Employee forgot to punch out — confirmed by manager" className={`${inputCls} w-full`} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div><label className={labelCls}>In Time (IST)</label><DateTimeInput value={inV} onChange={(e) => setInV(e.target.value)} className={`${inputCls} w-full`} /></div>
                  <div><label className={labelCls}>Out Time (IST) — clear to reopen</label><DateTimeInput value={outV} onChange={(e) => setOutV(e.target.value)} className={`${inputCls} w-full`} /></div>
                  <div>
                    <label className={labelCls}>In location</label>
                    <select value={inLoc} onChange={(e) => setInLoc(e.target.value)} className={`${inputCls} w-full`}>
                      <option value="">— Not set —</option>
                      {locOptions.map((l) => <option key={l.LocationId} value={l.LocationId}>{l.LocationName}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Out location</label>
                    <select value={outLoc} onChange={(e) => setOutLoc(e.target.value)} disabled={!outV} className={`${inputCls} w-full`}>
                      <option value="">— Not set —</option>
                      {locOptions.map((l) => <option key={l.LocationId} value={l.LocationId}>{l.LocationName}</option>)}
                    </select>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button onClick={() => needReason() && saveTimes.mutate()} disabled={saveTimes.isPending} className={`${KEY_INK} h-9 px-4`}>
                    {saveTimes.isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Save
                  </button>
                </div>
              </div>
            )}

            <div>
              <p className={`${HR_LBL} mb-2`}>Breaks</p>
              {rec.breaks.length === 0 && <p className="text-muted-foreground">No breaks recorded.</p>}
              <div className="space-y-2">
                {rec.breaks.map((b) => (
                  <div key={b.breakId} className="border border-foreground/30 p-3">
                    {canEdit && edits[b.breakId] ? (
                      <div className="grid grid-cols-1 sm:grid-cols-[auto_1fr_1fr_auto_auto] gap-2 items-center">
                        <span className={`font-medium ${NUM}`}>#{b.no}</span>
                        <DateTimeInput value={edits[b.breakId].start} onChange={(e) => setEdits((p) => ({ ...p, [b.breakId]: { ...p[b.breakId], start: e.target.value } }))} className={inputCls} />
                        <DateTimeInput value={edits[b.breakId].end} onChange={(e) => setEdits((p) => ({ ...p, [b.breakId]: { ...p[b.breakId], end: e.target.value } }))} className={inputCls} />
                        <button onClick={() => needReason() && saveBreak.mutate({ id: b.breakId, ...edits[b.breakId] })} className={`${KEY_LINE} h-9 px-3`}><Save size={13} /> Save</button>
                        <button onClick={() => needReason() && delBreak.mutate(b.breakId)} className={`${KEY_RED} h-9 px-3`} title="Remove break"><Trash2 size={13} /></button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-x-6 gap-y-1">
                        <span className={`font-medium ${NUM}`}>#{b.no}</span>
                        <span>{b.type ?? "Break"}{b.note ? <span className="text-muted-foreground"> — {b.note}</span> : null}</span>
                        <span className={NUM}>{fmtTimeIst(b.start)} → {b.end ? fmtTimeIst(b.end) : <b className="text-destructive">not stopped</b>}</span>
                        <span className={`text-muted-foreground ${NUM}`}>{b.end ? fmtDuration(b.seconds) : "—"}{b.deduct === false ? " (work)" : ""}</span>
                        {(b.overSeconds ?? 0) > 0 && <span className={`text-destructive font-semibold ${NUM}`}>{fmtDuration(b.overSeconds)} extra</span>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {canEdit && (
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2 items-end">
                  <div><label className={labelCls}>Add a missed break — start (IST)</label><DateTimeInput value={newStart} onChange={(e) => setNewStart(e.target.value)} className={`${inputCls} w-full`} /></div>
                  <div><label className={labelCls}>Stop (IST)</label><DateTimeInput value={newEnd} onChange={(e) => setNewEnd(e.target.value)} className={`${inputCls} w-full`} /></div>
                  <button onClick={() => newStart && needReason() && addBreak.mutate()} disabled={!newStart || addBreak.isPending} className={`${KEY_LINE} h-9 px-3`}><Plus size={13} /> Add</button>
                </div>
              )}
            </div>

            <div>
              <p className={`${HR_LBL} mb-2`}>Audit trail</p>
              <div className="border border-foreground/30 divide-y divide-foreground/15 max-h-56 overflow-y-auto">
                {(data?.audit ?? []).map((a) => (
                  <div key={a.AuditId} className="px-3 py-2 text-xs">
                    <span className="font-semibold">{a.Action.replace(/_/g, " ")}</span> · {fmtDateTimeIst(a.ChangedAt)} · {a.ChangedBy}
                    {a.Detail && <p className="text-muted-foreground mt-0.5">{a.Detail}</p>}
                    {a.Reason && <p className="mt-0.5">Reason: {a.Reason}</p>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

/** Punch details (in, out, breaks, photos, movement, HR corrections), summary and not-marked lists.
 *  Shown as the "Punch details" tab of Attendance Records; `embedded` drops the page frame. */
export default function HrAttendanceManagement({ embedded = false }: { embedded?: boolean } = {}) {
  const rights = usePageRights("hr-attendance-management");
  const today = todayIstDate();

  const [from, setFrom] = useState(addDays(today, -6));
  const [to, setTo] = useState(today);
  const [employeeId, setEmployeeId] = useState("");
  const [companyId, setCompanyId] = useState("");
  const [department, setDepartment] = useState("");
  const [projectId, setProjectId] = useState("");
  const [status, setStatus] = useState("");
  const [tab, setTab] = useState<Tab>("records");
  const [period, setPeriod] = useState<Period>("daily");
  const [anchor, setAnchor] = useState(today);
  const [missingDate, setMissingDate] = useState(today);
  const [openId, setOpenId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<AttendanceRecord | null>(null);

  const filters: HrFilters = useMemo(() => ({
    from, to,
    employeeId: employeeId ? Number(employeeId) : undefined, companyId: companyId ? Number(companyId) : undefined,
    department: department || undefined, projectId: projectId ? Number(projectId) : undefined, status: status || undefined,
  }), [from, to, employeeId, companyId, department, projectId, status]);

  const { data: opts } = useQuery({ queryKey: ["hr-attendance-filters"], queryFn: getHrFilterOptions });
  const { data: records = [], isFetching } = useQuery({ queryKey: ["hr-attendance", "records", filters], queryFn: () => getHrRecords(filters) });

  const range = periodRange(period, anchor);
  const summaryFilters: HrFilters = { ...filters, status: undefined, from: range.from, to: range.to };
  const { data: summary } = useQuery({ queryKey: ["hr-attendance", "summary", summaryFilters], queryFn: () => getHrSummary(summaryFilters), enabled: tab === "summary" });
  const missingFilters = { ...filters, status: undefined, date: missingDate };
  const { data: missing = [] } = useQuery({ queryKey: ["hr-attendance", "missing", missingFilters], queryFn: () => getNotMarked(missingFilters), enabled: tab === "missing" || (tab === "summary" && period === "daily") });

  const flagged = records.filter((r) => r.flags.length > 0).length;
  const moveAlerts = records.filter((r) => (r.movementAlerts ?? 0) > 0).length;

  const recordColumns = [
    { header: "Employee", accessor: (r: Record<string, unknown>) => String(r.employeeName ?? "") },
    { header: "Employee ID", accessor: (r: Record<string, unknown>) => String(r.employeeCode ?? "") },
    { header: "Company", accessor: (r: Record<string, unknown>) => String(r.companyName ?? "") },
    { header: "Department", accessor: (r: Record<string, unknown>) => String(r.department ?? "") },
    { header: "Project", accessor: (r: Record<string, unknown>) => String(r.projectName ?? "") },
    { header: "Date", accessor: (r: Record<string, unknown>) => String(r.attendanceDate ?? "") },
    { header: "In Time", accessor: (r: Record<string, unknown>) => fmtTimeIst(r.inTime as string) },
    { header: "Out Time", accessor: (r: Record<string, unknown>) => (r.outTime ? fmtTimeIst(r.outTime as string) : "") },
    { header: "Breaks", accessor: (r: Record<string, unknown>) => String(r.breakCount ?? 0) },
    { header: "Break Duration", accessor: (r: Record<string, unknown>) => fmtDuration(r.breakSeconds as number) },
    { header: "Official Work Out", accessor: (r: Record<string, unknown>) => fmtDuration((r.officialSeconds as number) ?? 0) },
    { header: "Extra Time", accessor: (r: Record<string, unknown>) => fmtDuration((r.extraSeconds as number) ?? 0) },
    { header: "Working Duration", accessor: (r: Record<string, unknown>) => fmtDuration(r.totalSeconds as number | null) },
    { header: "Net Working Hours", accessor: (r: Record<string, unknown>) => fmtDuration(r.netSeconds as number | null) },
    { header: "Status", accessor: (r: Record<string, unknown>) => `${r.status}${(r.flags as string[]).length ? ` (${(r.flags as string[]).map((f) => FLAG_TEXT[f]).join(", ")})` : ""}` },
  ];
  const summaryColumns = [
    { header: "Employee", accessor: (r: Record<string, unknown>) => String(r.employeeName ?? "") },
    { header: "Employee ID", accessor: (r: Record<string, unknown>) => String(r.employeeCode ?? "") },
    { header: "Department", accessor: (r: Record<string, unknown>) => String(r.department ?? "") },
    { header: "Days", accessor: (r: Record<string, unknown>) => String(r.days) },
    { header: "Incomplete Days", accessor: (r: Record<string, unknown>) => String(r.incompleteDays) },
    { header: "Breaks", accessor: (r: Record<string, unknown>) => String(r.breakCount) },
    { header: "Break Duration", accessor: (r: Record<string, unknown>) => fmtDuration(r.breakSeconds as number) },
    { header: "Working Duration", accessor: (r: Record<string, unknown>) => fmtDuration(r.totalSeconds as number) },
    { header: "Net Working Hours", accessor: (r: Record<string, unknown>) => fmtDuration(r.netSeconds as number) },
  ];

  const exportMenu = rights.canExport ? (
    <ExportMenu
      data={tab === "summary" ? (summary?.employees ?? []) as unknown as Record<string, unknown>[] : records as unknown as Record<string, unknown>[]}
      columns={tab === "summary" ? summaryColumns : recordColumns}
      title={tab === "summary" ? `Attendance Summary (${range.from} to ${range.to})` : `Attendance Records (${from} to ${to})`}
      filename={tab === "summary" ? `attendance-summary-${range.from}_${range.to}` : `attendance-${from}_${to}`}
      disabled={tab === "missing"}
    />
  ) : undefined;

  const body = (
      <>
        {embedded && exportMenu && <div className="flex justify-end mb-3">{exportMenu}</div>}
        {/* Filters */}
        <div className={`${hrCard} p-4 mb-5 grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3`}>
          <div><label className={labelCls}>From</label><DateInput value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={`${inputCls} w-full`} /></div>
          <div><label className={labelCls}>To</label><DateInput value={to} min={from} onChange={(e) => setTo(e.target.value)} className={`${inputCls} w-full`} /></div>
          <div><label className={labelCls}>Employee</label>
            <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} className={`${inputCls} w-full`}><option value="">All</option>{opts?.employees.map((e) => <option key={e.id} value={e.id}>{e.label} ({e.code})</option>)}</select></div>
          <div><label className={labelCls}>Company</label>
            <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} className={`${inputCls} w-full`}><option value="">All</option>{opts?.companies.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></div>
          <div><label className={labelCls}>Department</label>
            <select value={department} onChange={(e) => setDepartment(e.target.value)} className={`${inputCls} w-full`}><option value="">All</option>{opts?.departments.map((d) => <option key={d} value={d}>{d}</option>)}</select></div>
          <div><label className={labelCls}>Project</label>
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={`${inputCls} w-full`}><option value="">All</option>{opts?.projects.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></div>
          <div><label className={labelCls}>Status</label>
            <select value={status} onChange={(e) => setStatus(e.target.value)} className={`${inputCls} w-full`}>
              <option value="">All</option><option value="Flagged">Needs review (incomplete)</option><option value="Present">Present</option><option value="Working">Working</option><option value="On Break">On Break</option><option value="Incomplete">Incomplete</option>
            </select></div>
        </div>

        {/* The three views as ruled tab cells, the open one underlined in ink. */}
        <div className="grid grid-cols-1 sm:grid-cols-3 mb-4 bg-card" style={{ border: HR_RULE }} role="tablist">
          {([["records", "Attendance records", "Every day's in, out and breaks"], ["summary", "Summary", "Daily, weekly or monthly totals"], ["missing", "Not marked", "Active employees with no In Time"]] as const).map(([k, label, hint], i) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`relative px-4 py-3 text-left transition-colors ${tab === k ? "bg-primary/5" : "hover:bg-primary/5"} ${i ? "sm:border-l sm:border-foreground/20 border-t sm:border-t-0 border-foreground/20" : ""}`}>
              <span className={`block ${HR_LBL}`} style={{ color: tab === k ? "hsl(var(--foreground))" : undefined }}>{label}</span>
              <span className="block text-[0.6875rem] text-muted-foreground truncate mt-1">{hint}</span>
              <span className="absolute inset-x-0 bottom-0 h-0.5" style={{ background: tab === k ? "hsl(var(--foreground))" : "transparent" }} />
            </button>
          ))}
        </div>

        {tab === "records" && (
          <>
            {records.length > 0 && (
              <div className="mb-4">
                <HrStatStrip items={[
                  { label: "Days", value: records.length },
                  { label: "Working", value: fmtDuration(records.reduce((a, r) => a + (r.totalSeconds ?? 0), 0)) },
                  { label: "Break time", value: fmtDuration(records.reduce((a, r) => a + (r.breakSeconds ?? 0), 0)) },
                  { label: "Official work out", value: fmtDuration(records.reduce((a, r) => a + (r.officialSeconds ?? 0), 0)) },
                  { label: "Extra time", value: fmtDuration(records.reduce((a, r) => a + (r.extraSeconds ?? 0), 0)), tone: records.some((r) => (r.extraSeconds ?? 0) > 0) ? "hsl(var(--destructive))" : undefined },
                  { label: "Net working", value: fmtDuration(records.reduce((a, r) => a + (r.netSeconds ?? 0), 0)) },
                ]} />
              </div>
            )}
            <p className="text-xs text-muted-foreground mb-2 flex items-center gap-3">
              {isFetching ? <Loader2 size={12} className="animate-spin" /> : null}
              <span><span className={NUM}>{records.length}</span> record{records.length === 1 ? "" : "s"}</span>
              {flagged > 0 && <span className="text-destructive font-medium flex items-center gap-1"><AlertTriangle size={12} /> {flagged} incomplete — needs HR review</span>}
              {moveAlerts > 0 && <span className="text-amber-700 dark:text-amber-400 font-medium flex items-center gap-1"><AlertTriangle size={12} /> {moveAlerts} with location off / outside without reason</span>}
            </p>
            <div className={`${hrCard} overflow-x-auto`}>
              <table className="w-full text-sm">
                <thead className={HR_LBL} style={{ borderBottom: HR_RULE }}>
                  <tr>
                    <th className="font-semibold px-4 py-2.5 text-left">Employee</th><th className="font-semibold px-4 py-2.5 text-left">Company / Dept</th><th className="font-semibold px-4 py-2.5 text-left">Project</th>
                    <th className="font-semibold px-4 py-2.5 text-left">Date</th><th className="font-semibold px-4 py-2.5 text-left">In</th><th className="font-semibold px-4 py-2.5 text-left">Out</th>
                    <th className="font-semibold px-4 py-2.5 text-right">Breaks</th><th className="font-semibold px-4 py-2.5 text-right">Break Time</th><th className="font-semibold px-4 py-2.5 text-right">Official Out</th><th className="font-semibold px-4 py-2.5 text-right">Extra</th><th className="font-semibold px-4 py-2.5 text-right">Working</th>
                    <th className="font-semibold px-4 py-2.5 text-right">Net Hours</th><th className="font-semibold px-4 py-2.5 text-left">Status</th>
                    {rights.canEdit && <th className="font-semibold px-4 py-2.5 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-foreground/15">
                  {records.length === 0 && <tr><td colSpan={14} className="p-8 text-center text-muted-foreground">No attendance records for these filters.</td></tr>}
                  {records.map((r) => (
                    <tr key={r.attendanceId} onClick={() => setOpenId(r.attendanceId)} className={`cursor-pointer transition-colors hover:bg-primary/5 ${r.flags.length ? "bg-destructive/5" : (r.movementAlerts ?? 0) > 0 ? "bg-amber-500/10" : ""}`}
                      style={(r.movementAlerts ?? 0) > 0 ? { boxShadow: "inset 4px 0 0 rgb(217 119 6)" } : undefined}>
                      <td className="px-4 py-3"><p className="font-medium">{r.employeeName}</p>
                        {(r.movementAlerts ?? 0) > 0 && <p className="text-[0.6875rem] font-semibold text-amber-700 dark:text-amber-400 flex items-center gap-1"><AlertTriangle size={11} /> Location off / outside — {r.movementAlerts}</p>}<p className={`text-xs text-muted-foreground ${NUM}`}>{r.employeeCode}</p></td>
                      <td className="px-4 py-3 text-xs">{r.companyName || "—"}<br /><span className="text-muted-foreground">{r.department || "—"}</span></td>
                      <td className="px-4 py-3 text-xs">{r.projectName || "—"}</td>
                      <td className={`px-4 py-3 whitespace-nowrap ${NUM}`}>{fmtDateIst(r.attendanceDate)}</td>
                      <td className={`px-4 py-3 ${NUM}`}>{fmtTimeIst(r.inTime)}</td>
                      <td className={`px-4 py-3 ${NUM}`}>{r.outTime ? fmtTimeIst(r.outTime) : <span className="text-destructive">—</span>}</td>
                      <td className="px-4 py-3 text-right font-heading tabular-nums">{r.breakCount}</td>
                      <td className="px-4 py-3 text-right font-heading tabular-nums">{fmtDuration(r.breakSeconds)}</td>
                      <td className="px-4 py-3 text-right font-heading tabular-nums">{(r.officialSeconds ?? 0) > 0 ? fmtDuration(r.officialSeconds) : "—"}</td>
                      <td className={`px-4 py-3 text-right font-heading tabular-nums ${(r.extraSeconds ?? 0) > 0 ? "text-destructive font-semibold" : ""}`}>{(r.extraSeconds ?? 0) > 0 ? fmtDuration(r.extraSeconds) : "—"}</td>
                      <td className="px-4 py-3 text-right font-heading tabular-nums">{fmtDuration(r.totalSeconds)}</td>
                      <td className="px-4 py-3 text-right font-heading tabular-nums font-medium">{fmtDuration(r.netSeconds)}</td>
                      <td className="px-4 py-3"><StatusBadge r={r} /></td>
                      {rights.canEdit && (
                        <td className="px-4 py-3">
                          <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                            <button onClick={() => setOpenId(r.attendanceId)} className={`${KEY_LINE} h-8 px-2.5`} title="Edit In / Out time" aria-label="Edit"><Pencil size={13} /></button>
                            <button onClick={() => setDeleting(r)} className={`${KEY_RED} h-8 px-2.5`} title="Delete record" aria-label="Delete"><Trash2 size={13} /></button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === "summary" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="inline-flex h-9 border border-foreground" role="tablist" aria-label="Summary period">
                {(["daily", "weekly", "monthly"] as const).map((p, i) => (
                  <button key={p} onClick={() => setPeriod(p)} aria-pressed={period === p}
                    className={`${i ? "border-l border-foreground " : ""}px-3 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] transition-colors ${period === p ? "bg-foreground text-card" : "text-muted-foreground hover:bg-primary/10 hover:text-foreground"}`}>{p}</button>
                ))}
              </div>
              <div><label className={labelCls}>{period === "daily" ? "Date" : period === "weekly" ? "Any day of the week" : "Any day of the month"}</label>
                <DateInput value={anchor} max={today} onChange={(e) => e.target.value && setAnchor(e.target.value)} className={inputCls} /></div>
              <p className={`text-xs text-muted-foreground pb-2.5 ${NUM}`}>{fmtDateIst(range.from)}{range.from !== range.to ? ` → ${fmtDateIst(range.to)}` : ""}</p>
            </div>
            {summary && (
              <HrStatStrip items={[
                { label: "Employees", value: summary.totals.employees },
                { label: "Working Duration", value: fmtDuration(summary.totals.totalSeconds) },
                { label: "Break Duration", value: fmtDuration(summary.totals.breakSeconds) },
                { label: "Extra Break Time", value: fmtDuration(summary.totals.extraSeconds ?? 0), tone: (summary.totals.extraSeconds ?? 0) > 0 ? "hsl(var(--destructive))" : undefined },
                { label: "Net Working Hours", value: fmtDuration(summary.totals.netSeconds) },
                { label: "Incomplete Days", value: summary.totals.incompleteDays, tone: summary.totals.incompleteDays ? "hsl(var(--destructive))" : undefined },
              ]} />
            )}
            <div className={`${hrCard} overflow-x-auto`}>
              <table className="w-full text-sm">
                <thead className={HR_LBL} style={{ borderBottom: HR_RULE }}>
                  <tr><th className="font-semibold px-4 py-2.5 text-left">Employee</th><th className="font-semibold px-4 py-2.5 text-left">Department</th><th className="font-semibold px-4 py-2.5 text-right">Days</th><th className="font-semibold px-4 py-2.5 text-right">Incomplete</th>
                    <th className="font-semibold px-4 py-2.5 text-right">Breaks</th><th className="font-semibold px-4 py-2.5 text-right">Break Time</th><th className="font-semibold px-4 py-2.5 text-right">Extra</th><th className="font-semibold px-4 py-2.5 text-right">Working</th><th className="font-semibold px-4 py-2.5 text-right">Net Hours</th></tr>
                </thead>
                <tbody className="divide-y divide-foreground/15">
                  {(summary?.employees ?? []).length === 0 && <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">No attendance in this period.</td></tr>}
                  {(summary?.employees ?? []).map((s) => (
                    <tr key={s.employeeId}>
                      <td className="px-4 py-3"><p className="font-medium">{s.employeeName}</p><p className={`text-xs text-muted-foreground ${NUM}`}>{s.employeeCode}</p></td>
                      <td className="px-4 py-3 text-xs">{s.department || "—"}</td>
                      <td className="px-4 py-3 text-right font-heading tabular-nums">{s.days}</td>
                      <td className="px-4 py-3 text-right font-heading tabular-nums">{s.incompleteDays ? <span className="text-destructive font-medium">{s.incompleteDays}</span> : 0}</td>
                      <td className="px-4 py-3 text-right font-heading tabular-nums">{s.breakCount}</td>
                      <td className="px-4 py-3 text-right font-heading tabular-nums">{fmtDuration(s.breakSeconds)}</td>
                      <td className={`px-4 py-3 text-right font-heading tabular-nums ${(s.extraSeconds ?? 0) > 0 ? "text-destructive font-semibold" : ""}`}>{(s.extraSeconds ?? 0) > 0 ? fmtDuration(s.extraSeconds) : "—"}</td>
                      <td className="px-4 py-3 text-right font-heading tabular-nums">{fmtDuration(s.totalSeconds)}</td>
                      <td className="px-4 py-3 text-right font-heading tabular-nums font-medium">{fmtDuration(s.netSeconds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {period === "daily" && <p className="text-xs text-muted-foreground">{missing.length} active employee{missing.length === 1 ? "" : "s"} have no In Time on this day — see "Not Marked".</p>}
          </div>
        )}

        {tab === "missing" && (
          <div className="space-y-3">
            <div className="max-w-[200px]"><label className={labelCls}>Date</label><DateInput value={missingDate} max={today} onChange={(e) => e.target.value && setMissingDate(e.target.value)} className={`${inputCls} w-full`} /></div>
            <div className={`${hrCard} overflow-x-auto`}>
              <table className="w-full text-sm">
                <thead className={HR_LBL} style={{ borderBottom: HR_RULE }}><tr><th className="font-semibold px-4 py-2.5 text-left">Employee</th><th className="font-semibold px-4 py-2.5 text-left">Employee ID</th><th className="font-semibold px-4 py-2.5 text-left">Company</th><th className="font-semibold px-4 py-2.5 text-left">Department</th></tr></thead>
                <tbody className="divide-y divide-foreground/15">
                  {missing.length === 0 && <tr><td colSpan={4} className="p-8 text-center text-muted-foreground">Everyone has an In Time on {fmtDateIst(missingDate)}.</td></tr>}
                  {missing.map((m) => (
                    <tr key={m.EmployeeId}><td className="px-4 py-3 font-medium">{m.EmployeeName}</td><td className={`px-4 py-3 ${NUM}`}>{m.EmployeeCode}</td><td className="px-4 py-3">{m.CompanyName || "—"}</td><td className="px-4 py-3">{m.Department || "—"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </>
  );

  return (
    <>
      {embedded ? body : (
        <>
          <Breadcrumbs items={["Dashboard", "HR and Payroll", "Attendance Records"]} />
          <HrPayrollShell title="Attendance Records" subtitle="Attendance, breaks and working hours of every employee" icon={CalendarCheck} action={exportMenu}>{body}</HrPayrollShell>
        </>
      )}

      {deleting && <DeleteRecordDialog rec={deleting} onClose={() => setDeleting(null)} />}
      {openId != null && <RecordDialog id={openId} canEdit={rights.canEdit} onClose={() => setOpenId(null)} />}
    </>
  );
}
