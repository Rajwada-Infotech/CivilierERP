import React, { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { AlertTriangle, CalendarCheck, Loader2, Pencil, Plus, Trash2, Save } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { hrCard, HR_FIELD, HR_HEAD, HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE, KEY_RED } from "@/components/sheet/sheetParts";
import { SheetMark, type MarkTone } from "@/components/sheet/Sheet";
import { ExportMenu } from "@/components/ExportMenu";
import { DateInput, DateTimeInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  getEmployeeOffDays, type EmployeeOffDay, getHrRecordsPage, getHrSummaryPage, getHrDayRecordId, getHrFilterOptions, getHrPunchPhoto, getHrRecord, getHrRecords, getHrSummary, getNotMarked,
  hrAddBreak, hrCreateRecord, hrDeleteBreak, hrReviewInterruption, hrDeleteRecord, hrUpdateBreak, hrUpdateRecord,
  type AttendanceMovement, type AttendanceRecord, type HrFilters, type LocationPointAudit,
} from "@/api/employeeAttendanceApi";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { DayRoll } from "@/components/hrpayroll/DayRoll";
import { PunchAttempts } from "@/components/hrpayroll/PunchAttempts";
import { PhoneHealth } from "@/components/hrpayroll/PhoneHealth";
import { ServerPager } from "@/components/ServerPager";
import { DayTimeline } from "@/components/hrpayroll/DayTimeline";
import { BulkAttendanceDialog, WeekOffDialog, type WeekOffStart } from "@/components/hrpayroll/AttendanceBulkTools";
import { getWorkLocations } from "@/api/workLocationMasterApi";
import { fmtDateIst, fmtDateTimeIst, fmtDuration, fmtTimeIst, fromIstInput, toIstInput, todayIstDate } from "@/lib/attendanceFormat";

// Sheet fields and labels (docs/DESIGN.md). HR_FIELD is w-full; inline fields keep their own width.
const inputCls = HR_FIELD.replace("w-full ", "");

/** Office picker for the dialogs. Not a native <select>: the browser's own list can't be scrolled by wheel inside a dialog. */
function LocationSelect({ label, value, onChange, options, empty, disabled }: {
  label: string; value: string; onChange: (v: string) => void; options: { LocationId: number; LocationName: string }[]; empty: string; disabled?: boolean;
}) {
  return (
    <Select value={value || "none"} onValueChange={(v) => onChange(v === "none" ? "" : v)} disabled={disabled}>
      <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="none">{empty}</SelectItem>
        {options.map((l) => <SelectItem key={l.LocationId} value={String(l.LocationId)}>{l.LocationName}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
const labelCls = `block ${HR_LBL} mb-1.5`;
// Status on the sheet: settled solid, under way half, waiting hatched, incomplete red.
const STATUS_TONE: Record<string, MarkTone> = {
  Present: "done",
  Working: "moving",
  "On Break": "waiting",
  Incomplete: "stopped",
};
const NUM = "font-heading tabular-nums";
/** What the day's snaps were for: the employee's note (e.g. "Site visit") or the snap type, without repeats. */
const snapWhat = (r: { breaks?: { type?: string | null; note?: string | null }[] }) =>
  [...new Set((r.breaks ?? []).map((b) => (b.note?.trim() || b.type || "Snap")))].join(", ");
const FLAG_TEXT: Record<string, string> = { MISSING_OUT: "Out Time missing", OPEN_BREAK: "Snap not stopped" };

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
      <SheetMark text={r.status === "On Break" ? "On Snap" : r.status} tone={STATUS_TONE[r.status] ?? "waiting"} />
      {r.flags.map((f) => (
        <span key={f} className="text-[0.625rem] text-destructive flex items-center gap-1"><AlertTriangle size={10} /> {FLAG_TEXT[f]}</span>
      ))}
      {r.autoOut && (
        <span className="text-[0.625rem] font-semibold text-rose-700 dark:text-rose-400 flex items-center gap-1" title={r.autoOut.note ?? undefined}>
          <AlertTriangle size={10} /> Auto punch-out{r.autoOut.reason ? "" : " · no reason yet"}
        </span>
      )}
      {r.hrEdited && <span className="text-[0.625rem] text-muted-foreground">HR corrected</span>}
    </div>
  );
}

/** Not punched out: what the server did and what the employee said — shown at the top of the day. */
function AutoOutBanner({ r }: { r: AttendanceRecord }) {
  if (!r.autoOut) return null;
  const a = r.autoOut;
  return (
    <div className="p-3 space-y-1.5 bg-rose-500/10 text-sm" style={{ borderLeft: "4px solid rgb(225 29 72)" }}>
      <p className="font-semibold text-rose-800 dark:text-rose-300 flex items-center gap-1.5">
        <AlertTriangle size={14} /> Did not punch out — punched out automatically at 11:59 PM
      </p>
      <p>Out Time set to <b className={NUM}>{r.outTime ? fmtTimeIst(r.outTime) : "—"}</b>, the last time GPS saw them at work.{a.note ? <span className="text-muted-foreground"> {a.note}.</span> : null}</p>
      <p>
        <span className={HR_LBL}>Employee's reason</span>{" "}
        {a.reason ? <>“{a.reason}”{a.reasonAt && <span className="text-xs text-muted-foreground"> — {fmtDateTimeIst(a.reasonAt)}</span>}</>
          : <span className="text-rose-700 dark:text-rose-400">Not given yet — asked before their next Punch In.</span>}
      </p>
      <p className="text-xs text-muted-foreground">Counted as worked up to that time. Correct the Out Time below if it is wrong.</p>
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
const STATUS_TEXT = (m: AttendanceMovement) =>
  m.kind === "Outside" ? "Outside office" : m.kind === "LocationOff" ? "Location disabled" : m.cause === "Network unavailable" ? "Network unavailable" : m.cause === "Permission denied" ? "Permission denied" : m.cause ? `Tracking interrupted · ${m.cause}` : "Tracking stopped";
const placeText = (p?: AttendanceMovement["lastBefore"]) =>
  p ? <a className="underline underline-offset-2" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${p.lat},${p.lng}`}>{p.place ?? `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`}</a> : <span className="text-muted-foreground">—</span>;

/** Tracking interruptions of the day: details + HR's Work / Break decision (reason required, audited). */
function TrackingReview({ items, attendanceId, canEdit }: { items: AttendanceMovement[]; attendanceId?: number; canEdit?: boolean }) {
  const qc = useQueryClient();
  // Interruptions, and finished trips outside (not a visit, not dismissed as drift) — HR can count either as work or snap.
  const list = items.filter((m) => m.interruption || (m.kind === "Outside" && !!m.end && !m.hasVisit && !m.autoDismissed));
  const [reason, setReason] = useState<Record<number, string>>({});
  const save = useMutation({
    mutationFn: (v: { id: number; decision: "Work" | "Break" }) => hrReviewInterruption(v.id, { decision: v.decision, reason: reason[v.id] ?? "" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hr-attendance"] });
      if (attendanceId != null) qc.invalidateQueries({ queryKey: ["hr-attendance-record", attendanceId] });
      toast.success("Review saved");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!list.length) return null;
  // "Auto (check)": counted as work by default but HR should look (outside / unknown on a side, or a long gap).
  const toCheck = (m: (typeof list)[number]) => (!m.review && !!m.end) || (m.review?.by === "Auto" && !!m.review.reason?.startsWith("Auto (check)"));
  const pending = list.filter(toCheck).length;
  return (
    <div className="bg-card p-4 space-y-3" style={{ border: HR_RULE }}>
      <p className={HR_HEAD}>Tracking gaps and trips outside{" "}
        <span className="text-xs text-muted-foreground font-normal normal-case tracking-normal">— decided automatically, no question to the employee: in an office before and after → work; network delay → work; otherwise the employee's reason → counted as work, highlighted for HR to check (switch to snap if needed); no reason → held for HR{pending ? ` · ${pending} to check` : ""}</span></p>
      {list.map((m) => {
        const r = reason[m.movementId] ?? "";
        return (
        <div key={m.movementId} className={`p-3 text-sm space-y-2 ${toCheck(m) ? "bg-amber-500/10" : ""}`} style={{ border: "1px solid hsl(var(--foreground) / 0.15)" }}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <b className="text-destructive">{STATUS_TEXT(m)}</b>
            <span className="tabular-nums">{fmtTimeIst(m.start)} – {m.end ? fmtTimeIst(m.end) : "still going on"}</span>
            <span className="tabular-nums font-semibold">{m.seconds != null ? fmtDuration(m.seconds) : "—"}</span>
            {m.review
              ? <span className={`text-xs font-semibold ${m.review.decision === "Work" ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}>{m.review.by === "Auto" ? "Auto" : "HR"}: {m.review.decision === "Work" ? "counted as work" : "counted as snap"}{toCheck(m) ? <span className="text-amber-700 dark:text-amber-400"> — HR to check</span> : null}</span>
              : m.kind === "Outside" ? <span className="text-xs font-semibold text-muted-foreground">{m.reason ? "by the employee's reason" : "counted as snap (no work reason)"}</span>
              : m.end ? <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">Unverified — needs review</span> : null}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-xs">
            <p><span className="text-muted-foreground">Last location before: </span>{placeText(m.lastBefore)}{m.lastBefore && <span className="text-muted-foreground"> · {fmtTimeIst(m.lastBefore.at)}</span>}</p>
            <p><span className="text-muted-foreground">First location after: </span>{placeText(m.firstAfter)}{m.firstAfter && <span className="text-muted-foreground"> · {fmtTimeIst(m.firstAfter.at)}</span>}</p>
            <p><span className="text-muted-foreground">{m.kind === "Outside" ? "Detected: " : "Cause: "}</span>{m.kind === "Outside" ? (m.confirmNote ?? "Readings outside the work location") : m.cause ?? (m.kind === "LocationOff" ? "Location switched off on the phone" : "Not known — no readings arrived")}</p>
            <p><span className="text-muted-foreground">Employee's reason: </span>{m.reason ?? (m.skipped ? "Skipped" : "—")}</p>
          </div>
          {m.review && <p className="text-xs text-muted-foreground">{m.review.by === "Auto" ? "Decided automatically" : `Reviewed by ${m.review.by ?? "HR"}`}{m.review.at ? ` on ${fmtDateTimeIst(m.review.at)}` : ""} — {m.review.reason}</p>}
          {canEdit && m.end && (
            <div className="flex flex-wrap items-center gap-2">
              <input value={r} onChange={(e) => setReason((x) => ({ ...x, [m.movementId]: e.target.value }))}
                placeholder={m.review ? "Reason to change the decision" : m.kind === "Outside" ? "Reason (required), e.g. GPS error — was on site all day" : "Reason (required), e.g. Manager confirmed in office"} className={`${inputCls} flex-1 min-w-[14rem]`} />
              <button type="button" disabled={r.trim().length < 3 || save.isPending} onClick={() => save.mutate({ id: m.movementId, decision: "Work" })}
                className="h-9 px-3 text-xs font-semibold border border-emerald-700 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-40">Count as work</button>
              <button type="button" disabled={r.trim().length < 3 || save.isPending} onClick={() => save.mutate({ id: m.movementId, decision: "Break" })}
                className="h-9 px-3 text-xs font-semibold border border-destructive text-destructive hover:bg-destructive/10 disabled:opacity-40">Count as snap</button>
            </div>
          )}
        </div>
        );
      })}
    </div>
  );
}

export function MovementLog({ items }: { items: AttendanceMovement[] }) {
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
                <td className="py-2 pr-3">{m.kind === "TrackingLost" ? <span className="text-destructive font-semibold">Tracking stopped (app closed)</span> : m.kind === "LocationOff" ? <span className="text-destructive font-semibold">Location turned off</span> : m.kind === "Visit" ? <span><b>{m.locationName ?? "Other office"}</b> <span className="text-xs text-muted-foreground">visit</span></span> : m.kind === "Travel" ? <span className="text-sky-700 dark:text-sky-400 font-semibold">{m.legLabel}{m.fromPlace ? <span className="block text-[0.6875rem] font-normal text-muted-foreground">from {m.fromPlace}</span> : null}</span> : <span className="text-amber-700 dark:text-amber-400 font-semibold">Outside office</span>}
                  {m.confirmNote && m.kind !== "Travel" && <span className="block max-w-[22rem] text-[0.6875rem] font-normal text-muted-foreground">Confirmed: {m.confirmNote}</span>}</td>
                <td className="py-2 pr-3 tabular-nums">{fmtTimeIst(m.start)}</td>
                <td className="py-2 pr-3 tabular-nums">{m.end ? fmtTimeIst(m.end) : <span className="text-muted-foreground">{m.kind === "LocationOff" || m.kind === "TrackingLost" ? "still off" : "still there"}</span>}</td>
                <td className="py-2 pr-3 tabular-nums">{m.seconds != null ? fmtDuration(m.seconds) : "—"}</td>
                <td className="py-2">{m.autoDismissed ? <span className="text-muted-foreground">Ignored — {m.dismissNote ?? "GPS drift"}</span>
                  : m.kind === "Visit" ? <span className="text-muted-foreground">Office visit</span>
                  : m.kind === "Travel" ? <span className="text-muted-foreground">{m.reason ?? "Travel between offices"}</span>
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

/** The day in full: figures, timeline, punch evidence, movement, location points and HR correction. */
export function RecordDetail({ id, canEdit }: { id: number; canEdit: boolean }) {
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
    setEdits(Object.fromEntries(rec.breaks.filter((b) => !b.fromMovement).map((b) => [b.breakId, { start: toIstInput(b.start), end: toIstInput(b.end) }])));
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
    onSuccess: (r) => { refresh(r); setNewStart(""); setNewEnd(""); toast.success("Snap added"); }, onError: fail,
  });
  const saveBreak = useMutation({
    mutationFn: (b: { id: number; start: string; end: string }) =>
      hrUpdateBreak(b.id, { start: fromIstInput(b.start) ?? undefined, end: b.end ? fromIstInput(b.end) : null, reason }),
    onSuccess: (r) => { refresh(r); toast.success("Snap corrected"); }, onError: fail,
  });
  const delBreak = useMutation({
    mutationFn: (breakId: number) => hrDeleteBreak(breakId, reason),
    onSuccess: (r) => { refresh(r); toast.success("Snap removed"); }, onError: fail,
  });

  return (
      <>
        {isLoading || !rec ? (
          <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Loading…</p>
        ) : (
          <div className="space-y-5 text-sm">
            <div className="grid grid-cols-2 sm:grid-cols-3 bg-card" style={{ border: HR_RULE }}>
              {[
                ["In Time", fmtTimeIst(rec.inTime)], ["Out Time", rec.outTime ? `${fmtTimeIst(rec.outTime)}${rec.autoOut ? " (auto)" : ""}` : "—"], ["Snaps", String(rec.breakCount)],
                ["Snap Duration", fmtDuration(rec.breakSeconds)], ...((rec.unverifiedSeconds ?? 0) > 0 ? [["Unverified (HR review)", fmtDuration(rec.unverifiedSeconds ?? 0)]] : []), ["Working Duration", fmtDuration(rec.totalSeconds)], ["Net Working Hours", fmtDuration(rec.netSeconds)],
                ["In Location", rec.inWorkLocation ? `${rec.inWorkLocation.name ?? "—"}${rec.inWorkLocation.distanceM != null ? ` · ${Math.round(rec.inWorkLocation.distanceM)} m` : ""}` : "—"],
                ["Out Location", rec.outWorkLocation ? `${rec.outWorkLocation.name ?? "—"}${rec.outWorkLocation.distanceM != null ? ` · ${Math.round(rec.outWorkLocation.distanceM)} m` : ""}` : "—"],
                ["HR edited", rec.hrEdited ? "Yes" : "No"],
              ].map(([k, v], i) => (
                <div key={k} className="px-3 py-2.5" style={{ borderLeft: i % 3 ? "1px solid hsl(var(--foreground) / 0.15)" : undefined, borderTop: i >= 3 ? "1px solid hsl(var(--foreground) / 0.15)" : undefined }}>
                  <p className={HR_LBL}>{k}</p><p className={`${NUM} mt-1 font-bold`}>{v}</p>
                </div>
              ))}
            </div>
            <AutoOutBanner r={rec} />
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

            <DayTimeline rec={rec} movements={data?.movements ?? []} />

            <PunchEvidence rec={rec} />

            <TrackingReview items={data?.movements ?? []} attendanceId={id} canEdit={canEdit} />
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
                    <LocationSelect label="In location" value={inLoc} onChange={setInLoc} options={locOptions} empty="— Not set —" />
                  </div>
                  <div>
                    <label className={labelCls}>Out location</label>
                    <LocationSelect label="Out location" value={outLoc} onChange={setOutLoc} options={locOptions} empty="— Not set —" disabled={!outV} />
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
              <p className={`${HR_LBL} mb-2`}>Snaps</p>
              {rec.breaks.length === 0 && <p className="text-muted-foreground">No snaps recorded.</p>}
              <div className="space-y-2">
                {rec.breaks.map((b) => (
                  <div key={b.breakId} className="border border-foreground/30 p-3">
                    {canEdit && edits[b.breakId] ? (
                      <div className="grid grid-cols-1 sm:grid-cols-[auto_1fr_1fr_auto_auto] gap-2 items-center">
                        <span className={`font-medium ${NUM}`}>#{b.no}</span>
                        <DateTimeInput value={edits[b.breakId].start} onChange={(e) => setEdits((p) => ({ ...p, [b.breakId]: { ...p[b.breakId], start: e.target.value } }))} className={inputCls} />
                        <DateTimeInput value={edits[b.breakId].end} onChange={(e) => setEdits((p) => ({ ...p, [b.breakId]: { ...p[b.breakId], end: e.target.value } }))} className={inputCls} />
                        <button onClick={() => needReason() && saveBreak.mutate({ id: b.breakId, ...edits[b.breakId] })} className={`${KEY_LINE} h-9 px-3`}><Save size={13} /> Save</button>
                        <button onClick={() => needReason() && delBreak.mutate(b.breakId)} className={`${KEY_RED} h-9 px-3`} title="Remove snap"><Trash2 size={13} /></button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-x-6 gap-y-1">
                        <span className={`font-medium ${NUM}`}>#{b.no}</span>
                        <span>{b.type ?? "Break"}{b.fromMovement && <span className="ml-1.5 text-[0.625rem] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">from movement</span>}{b.note ? <span className="text-muted-foreground"> — {b.note}</span> : null}</span>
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
                  <div><label className={labelCls}>Add a missed snap — start (IST)</label><DateTimeInput value={newStart} onChange={(e) => setNewStart(e.target.value)} className={`${inputCls} w-full`} /></div>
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
      </>
  );
}

/** The day in a dialog (used where a page isn't wanted). */
export function RecordDialog({ id, canEdit, onClose }: { id: number; canEdit: boolean; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sheet-frame max-w-3xl max-h-[90vh] overflow-y-auto" style={{ margin: 0 }}>
        <DialogHeader><DialogTitle className={HR_HEAD}>Attendance day</DialogTitle></DialogHeader>
        <RecordDetail id={id} canEdit={canEdit} />
      </DialogContent>
    </Dialog>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

/** Punch details (in, out, breaks, photos, movement, HR corrections), summary and not-marked lists.
 *  Shown as the "Punch details" tab of Attendance Records; `embedded` drops the page frame. */
/** A day status HR keeps (Attendance Record): punched days and days HR marked by hand (Absent, Leave, Holiday …). */
export interface DayStatusRow { employeeId: string; attendanceDate: string; status: string; source?: string | null }

type View = "roll" | "employees" | "days" | "missing" | "marked" | "attempts" | "phones";
type Preset = "today" | "week" | "month" | "lastMonth" | "custom";

/**
 * Attendance (one view for punches and HR's day statuses):
 *   filters (one bar) → totals (one strip) → Employees / All days / Not marked / Marked by HR.
 *   Employees → click → that employee's days → click a day → the Day dialog (times, breaks, photos, movement, edit).
 */
/** HR / Super Admin adds a day an employee couldn't punch (phone trouble etc.). Picks from employees with no In Time that day. */
function AddRecordDialog({ initial, onClose, onAdded }: { initial: { date: string; employeeId?: number }; onClose: () => void; onAdded: (id: number) => void }) {
  const qc = useQueryClient();
  const today = todayIstDate();
  const [date, setDate] = useState(initial.date);
  const [emp, setEmp] = useState(initial.employeeId ? String(initial.employeeId) : "");
  const [inT, setInT] = useState("10:00");
  const [outT, setOutT] = useState("19:00");
  const [inLoc, setInLoc] = useState("");
  const [outLoc, setOutLoc] = useState("");
  const [reason, setReason] = useState("");
  const { data: people = [], isLoading } = useQuery({ queryKey: ["hr-attendance", "missing", { date }], queryFn: () => getNotMarked({ date } as HrFilters & { date: string }) });
  const { data: locations } = useQuery({ queryKey: ["work-location-master"], queryFn: getWorkLocations, staleTime: 5 * 60 * 1000 });
  const locOptions = (Array.isArray(locations) ? locations : []).filter((l) => l.IsActive !== false);
  const at = (t: string) => (t ? fromIstInput(`${date}T${t}`) : null);
  const save = useMutation({
    mutationFn: () => hrCreateRecord({
      employeeId: Number(emp), inTime: at(inT)!, outTime: at(outT),
      inLocationId: inLoc ? Number(inLoc) : null, outLocationId: outT && outLoc ? Number(outLoc) : null, reason,
    }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["hr-attendance"] }); toast.success("Attendance added"); onAdded(r.record.attendanceId); },
    onError: (e: Error) => toast.error(e.message),
  });
  const ready = !!emp && !!inT && reason.trim().length >= 3 && (!outT || outT > inT);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sheet-frame max-w-xl" style={{ margin: 0 }}>
        <DialogHeader><DialogTitle className={HR_HEAD}>Add attendance</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <p className="text-xs text-muted-foreground">For a day the employee couldn't punch in the app (phone trouble, no network …). It is marked "HR edited" and written to the audit trail. To change a day that already has a punch, open it from "All days".</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label className={labelCls}>Date *</label><DateInput value={date} max={today} onChange={(e) => { if (e.target.value) { setDate(e.target.value); setEmp(""); } }} className={`${inputCls} w-full`} /></div>
            <div>
              <label className={labelCls}>Employee *</label>
              <SearchableNativeSelect value={emp} onChange={(e) => setEmp(e.target.value)} className={`${inputCls} w-full`} disabled={isLoading}>
                <option value="">{isLoading ? "Loading…" : people.length ? "Choose…" : "Everyone has attendance this day"}</option>
                {people.map((p) => <option key={p.EmployeeId} value={p.EmployeeId}>{p.EmployeeName} · {p.EmployeeCode}</option>)}
              </SearchableNativeSelect>
            </div>
            <div><label className={labelCls}>In time *</label><input type="time" value={inT} onChange={(e) => setInT(e.target.value)} className={`${inputCls} w-full`} /></div>
            <div><label className={labelCls}>Out time (leave empty if still working)</label><input type="time" value={outT} onChange={(e) => setOutT(e.target.value)} className={`${inputCls} w-full`} /></div>
            <div>
              <label className={labelCls}>In location</label>
              <LocationSelect label="In location" value={inLoc} onChange={setInLoc} options={locOptions} empty="— none —" />
            </div>
            <div>
              <label className={labelCls}>Out location</label>
              <LocationSelect label="Out location" value={outLoc} onChange={setOutLoc} options={locOptions} empty="— none —" disabled={!outT} />
            </div>
          </div>
          {outT && inT && outT <= inT && <p className="text-xs text-destructive">Out time must be after In time.</p>}
          <div>
            <label className={labelCls}>Reason (required) *</label>
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Phone not working — came to office, confirmed by manager" className={`${inputCls} w-full`} />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="h-9 px-4 text-xs font-semibold border border-foreground/40 hover:bg-primary/10">Cancel</button>
            <button type="button" disabled={!ready || save.isPending} onClick={() => save.mutate()}
              className="h-9 px-4 text-xs font-semibold bg-foreground text-card inline-flex items-center gap-1.5 disabled:opacity-40">
              {save.isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Add attendance
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function HrAttendanceManagement({ embedded = false, statusRows = [], markedByHr, alerts }: {
  embedded?: boolean; statusRows?: DayStatusRow[]; markedByHr?: React.ReactNode; alerts?: React.ReactNode;
} = {}) {
  const rights = usePageRights("hr-attendance-management");
  const today = todayIstDate();

  // ?day=present / ?day=absent (the dashboard's figures) opens today's list on that group.
  const [params] = useSearchParams();
  const dayParam = params.get("day");

  const [preset, setPreset] = useState<Preset>("month");
  const [from, setFrom] = useState(periodRange("monthly", today).from);
  const [to, setTo] = useState(today);
  const [employeeId, setEmployeeId] = useState("");
  const [companyId, setCompanyId] = useState("");
  const [department, setDepartment] = useState("");
  const [projectId, setProjectId] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [moreFilters, setMoreFilters] = useState(false);
  const [view, setView] = useState<View>(dayParam ? "roll" : "employees");
  const [missingDate, setMissingDate] = useState(today);
  // A day opens as its own page (timeline, movement, correction).
  const navigate = useNavigate();
  const openDay = (id: number) => navigate(`/hr-payroll/attendance-day/${id}`);
  const [deleting, setDeleting] = useState<AttendanceRecord | null>(null);
  const [adding, setAdding] = useState<{ date: string; employeeId?: number } | null>(null);
  const [tool, setTool] = useState<"weekoff" | "bulk" | null>(null);
  // Export: all employees in the filter, or only the ones HR ticks (null = all).
  const [exportPick, setExportPick] = useState<Set<number> | null>(null);

  const applyPreset = (p: Preset) => {
    setPreset(p);
    if (p === "today") { setFrom(today); setTo(today); }
    if (p === "week") { setFrom(periodRange("weekly", today).from); setTo(today); }
    if (p === "month") { setFrom(periodRange("monthly", today).from); setTo(today); }
    if (p === "lastMonth") { const r = periodRange("monthly", addDays(periodRange("monthly", today).from, -1)); setFrom(r.from); setTo(r.to); }
  };

  const filters: HrFilters = useMemo(() => ({
    from, to,
    employeeId: employeeId ? Number(employeeId) : undefined, companyId: companyId ? Number(companyId) : undefined,
    department: department || undefined, projectId: projectId ? Number(projectId) : undefined, status: status || undefined,
  }), [from, to, employeeId, companyId, department, projectId, status]);

  const { data: opts } = useQuery({ queryKey: ["hr-attendance-filters"], queryFn: getHrFilterOptions });
  // Server-side paging (one page at a time). One employee's days stay a single list (≤ ~31 a month) so their
  // week-off / holiday / absent rows can be merged in.
  const [pgDays, setPgDays] = useState(1);
  const [pgEmp, setPgEmp] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  useEffect(() => { setPgDays(1); setPgEmp(1); }, [filters, search]);
  const searchQ = search.trim();
  const daysPaged = !employeeId;
  const { data: recPage, isFetching: f1 } = useQuery({ queryKey: ["hr-attendance", "records-page", filters, pgDays, pageSize, searchQ], placeholderData: keepPreviousData,
    queryFn: () => getHrRecordsPage(filters, { page: pgDays, pageSize, q: searchQ }), enabled: daysPaged });
  const { data: recAll = [], isFetching: f2 } = useQuery({ queryKey: ["hr-attendance", "records", filters], queryFn: () => getHrRecords(filters), enabled: !daysPaged });
  const records = daysPaged ? (recPage?.rows ?? []) : recAll;
  const isFetching = f1 || f2;
  const summaryFilters: HrFilters = { ...filters, status: undefined };
  const { data: summary } = useQuery({ queryKey: ["hr-attendance", "summary-page", summaryFilters, pgEmp, pageSize, searchQ], placeholderData: keepPreviousData,
    queryFn: () => getHrSummaryPage(summaryFilters, { page: pgEmp, pageSize, q: searchQ }) });
  const missingFilters = { ...filters, status: undefined, date: missingDate };
  const { data: missing = [] } = useQuery({ queryKey: ["hr-attendance", "missing", missingFilters], queryFn: () => getNotMarked(missingFilters), enabled: view === "missing" });

  // Day statuses in the range (Absent / Leave come only from here; punches give hours).
  const statusByEmp = useMemo(() => {
    const m = new Map<string, { present: number; absent: number; leave: number; other: number }>();
    for (const r of statusRows) {
      if (r.attendanceDate < from || r.attendanceDate > to) continue;
      const e = m.get(r.employeeId) ?? { present: 0, absent: 0, leave: 0, other: 0 };
      if (/present|half/i.test(r.status)) e.present++; else if (/absent/i.test(r.status)) e.absent++; else if (/leave/i.test(r.status)) e.leave++; else e.other++;
      m.set(r.employeeId, e);
    }
    return m;
  }, [statusRows, from, to]);
  const q = search.trim().toLowerCase();
  const matches = (name?: string | null, code?: string | null) => !q || `${name ?? ""} ${code ?? ""}`.toLowerCase().includes(q);
  const employees = summary?.employees ?? []; // searched on the server
  const days = useMemo(() => (daysPaged ? records : records.filter((r) => matches(r.employeeName, r.employeeCode))), [records, q, daysPaged]); // eslint-disable-line react-hooks/exhaustive-deps
  const flagged = daysPaged ? (recPage?.counts.flagged ?? 0) : days.filter((r) => r.flags.length > 0).length;
  const moveAlerts = daysPaged ? (recPage?.counts.movementAlerts ?? 0) : days.filter((r) => (r.movementAlerts ?? 0) > 0).length;
  const autoOuts = daysPaged ? (recPage?.counts.autoOut ?? 0) : days.filter((r) => r.autoOut).length;
  const selectedEmp = employeeId ? opts?.employees.find((e) => String(e.id) === employeeId) : undefined;
  // One employee: their days with no punch too (week off / holiday / leave / absent), up to 62 days.
  const spanDays = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  const { data: offDays } = useQuery({ queryKey: ["hr-attendance", "off-days", employeeId, from, to], queryFn: () => getEmployeeOffDays(Number(employeeId), from, to),
    enabled: !!employeeId && spanDays >= 0 && spanDays <= 61 });
  const dayRows = useMemo(() => {
    const list: ({ kind: "rec"; date: string; r: (typeof days)[number] } | { kind: "off"; date: string; d: EmployeeOffDay })[] = days.map((r) => ({ kind: "rec" as const, date: r.attendanceDate, r }));
    if (selectedEmp && !status) for (const d of offDays?.days ?? []) list.push({ kind: "off", date: d.date, d });
    return list.sort((a, b) => b.date.localeCompare(a.date));
  }, [days, offDays, selectedEmp, status]);
  const [weekOffFor, setWeekOffFor] = useState<WeekOffStart | null>(null);

  const openEmployee = (id: number) => { setEmployeeId(String(id)); setView("days"); };
  const clearEmployee = () => { setEmployeeId(""); setView("employees"); };

  const recordColumns = [
    { header: "Employee", accessor: (r: Record<string, unknown>) => String(r.employeeName ?? "") },
    { header: "Employee ID", accessor: (r: Record<string, unknown>) => String(r.employeeCode ?? "") },
    { header: "Company", accessor: (r: Record<string, unknown>) => String(r.companyName ?? "") },
    { header: "Department", accessor: (r: Record<string, unknown>) => String(r.department ?? "") },
    { header: "Project", accessor: (r: Record<string, unknown>) => String(r.projectName ?? "") },
    { header: "Date", accessor: (r: Record<string, unknown>) => String(r.attendanceDate ?? "") },
    { header: "In Time", accessor: (r: Record<string, unknown>) => fmtTimeIst(r.inTime as string) },
    { header: "Out Time", accessor: (r: Record<string, unknown>) => (r.outTime ? fmtTimeIst(r.outTime as string) : "") },
    { header: "Snaps", accessor: (r: Record<string, unknown>) => (r.breakCount ? snapWhat(r as { breaks?: { type?: string | null; note?: string | null }[] }) : "") },
    { header: "Snap Duration", accessor: (r: Record<string, unknown>) => fmtDuration(r.breakSeconds as number) },
    { header: "Official Work Out", accessor: (r: Record<string, unknown>) => fmtDuration((r.officialSeconds as number) ?? 0) },
    { header: "Extra Time", accessor: (r: Record<string, unknown>) => fmtDuration((r.extraSeconds as number) ?? 0) },
    { header: "Working Duration", accessor: (r: Record<string, unknown>) => fmtDuration(r.totalSeconds as number | null) },
    { header: "Net Working Hours", accessor: (r: Record<string, unknown>) => fmtDuration(r.netSeconds as number | null) },
    { header: "Status", accessor: (r: Record<string, unknown>) => `${r.status === "On Break" ? "On Snap" : r.status}${(r.flags as string[]).length ? ` (${(r.flags as string[]).map((f) => FLAG_TEXT[f]).join(", ")})` : ""}${r.autoOut ? " (Auto punch-out)" : ""}` },
    { header: "Missed Punch-out Reason", accessor: (r: Record<string, unknown>) => { const a = r.autoOut as AttendanceRecord["autoOut"]; return a ? a.reason ?? "Not given yet" : ""; } },
  ];
  const summaryColumns = [
    { header: "Employee", accessor: (r: Record<string, unknown>) => String(r.employeeName ?? "") },
    { header: "Employee ID", accessor: (r: Record<string, unknown>) => String(r.employeeCode ?? "") },
    { header: "Department", accessor: (r: Record<string, unknown>) => String(r.department ?? "") },
    { header: "Days", accessor: (r: Record<string, unknown>) => String(r.days) },
    { header: "Absent", accessor: (r: Record<string, unknown>) => String(r.absentDays ?? statusByEmp.get(String(r.employeeId))?.absent ?? 0) },
    { header: "Leave", accessor: (r: Record<string, unknown>) => String(r.leaveDays ?? statusByEmp.get(String(r.employeeId))?.leave ?? 0) },
    { header: "Week Off", accessor: (r: Record<string, unknown>) => String(r.weekOffDays ?? 0) },
    { header: "Late Days", accessor: (r: Record<string, unknown>) => String(r.lateDays ?? 0) },
    { header: "Late Minutes", accessor: (r: Record<string, unknown>) => String(r.lateMinutes ?? 0) },
    { header: "Early Out Days", accessor: (r: Record<string, unknown>) => String(r.earlyOutDays ?? 0) },
    { header: "Holiday", accessor: (r: Record<string, unknown>) => String(r.holidayDays ?? 0) },
    { header: "No Punch Out", accessor: (r: Record<string, unknown>) => String(r.incompleteDays) },
    { header: "Snap Duration", accessor: (r: Record<string, unknown>) => fmtDuration(r.breakSeconds as number) },
    { header: "Extra Time", accessor: (r: Record<string, unknown>) => fmtDuration((r.extraSeconds as number) ?? 0) },
    { header: "Working Duration", accessor: (r: Record<string, unknown>) => fmtDuration(r.totalSeconds as number) },
    { header: "Net Working Hours", accessor: (r: Record<string, unknown>) => fmtDuration(r.netSeconds as number) },
  ];
  const picked = <T extends { employeeId: number }>(rows: T[]) => (exportPick ? rows.filter((r) => exportPick.has(Number(r.employeeId))) : rows);
  const exportMenu = rights.canExport && (view === "employees" || view === "days") ? (
    <>
      <ExportEmployeePicker key={JSON.stringify(summaryFilters)} load={async () => (await getHrSummary(summaryFilters)).employees} pick={exportPick} onChange={setExportPick} />
      <ExportMenu
        data={picked((view === "employees" ? employees : days) as unknown as { employeeId: number }[]) as unknown as Record<string, unknown>[]}
        // Export everything in the range (not only the page on screen), for the chosen employees.
        fetchData={async () => picked((view === "employees" ? (await getHrSummary(summaryFilters)).employees : await getHrRecords(filters)) as unknown as { employeeId: number }[]) as unknown as Record<string, unknown>[]}
        columns={view === "employees" ? summaryColumns : recordColumns}
        title={`${view === "employees" ? "Attendance by employee" : "Attendance days"} (${from} to ${to})${exportPick ? ` · ${exportPick.size} selected` : ""}`}
        filename={`attendance-${view}-${from}_${to}`}
      />
    </>
  ) : undefined;

  const views: [View, string, React.ReactNode][] = [
    ["roll", "Present / Absent", null],
    ["employees", "Employees", summary && "total" in summary ? summary.total : employees.length],
    ["days", "All days", daysPaged ? (recPage?.total ?? 0) : days.length],
    ["missing", "Not marked", null],
    ...(markedByHr ? [["marked", "Marked by HR", null] as [View, string, React.ReactNode]] : []),
    ["attempts", "Punch attempts", null],
    ["phones", "Phone health", null],
  ];
  const th = "font-semibold px-4 py-2.5";
  const td = "px-4 py-3";

  const body = (
    <div className="space-y-4">
      {alerts}

      {/* 1 · Filters: period first, then who. */}
      <div className={`${hrCard} p-3 sm:p-4 space-y-3`}>
        <div className="flex flex-wrap items-end gap-2">
          <div className="inline-flex flex-wrap border border-foreground" role="group" aria-label="Period">
            {([["today", "Today"], ["week", "This week"], ["month", "This month"], ["lastMonth", "Last month"], ["custom", "Custom"]] as const).map(([k, l], i) => (
              <button key={k} type="button" onClick={() => applyPreset(k)} aria-pressed={preset === k}
                className={`${i ? "border-l border-foreground " : ""}h-9 px-3 text-xs font-semibold transition-colors ${preset === k ? "bg-foreground text-card" : "hover:bg-primary/10"}`}>{l}</button>
            ))}
          </div>
          {preset === "custom" && (
            <>
              <div><label className={labelCls}>From</label><DateInput value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={inputCls} /></div>
              <div><label className={labelCls}>To</label><DateInput value={to} min={from} onChange={(e) => setTo(e.target.value)} className={inputCls} /></div>
            </>
          )}
          <span className={`text-xs text-muted-foreground pb-2.5 ${NUM}`}>{fmtDateIst(from)}{from !== to ? ` → ${fmtDateIst(to)}` : ""}</span>
          <div className="ml-auto flex items-end gap-2">{exportMenu}</div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-4 gap-2">
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search employee name or code" className={`${HR_FIELD} sm:col-span-2 lg:col-span-2`} aria-label="Search employee" />
          <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} className={HR_FIELD} aria-label="Company"><option value="">All companies</option>{opts?.companies.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select>
          <button type="button" onClick={() => setMoreFilters((x) => !x)} className={`${KEY_LINE} h-9 px-3 text-xs`}>
            {moreFilters ? "Fewer filters" : `More filters${department || projectId || status ? " •" : ""}`}
          </button>
          {moreFilters && (
            <>
              <select value={department} onChange={(e) => setDepartment(e.target.value)} className={HR_FIELD} aria-label="Department"><option value="">All departments</option>{opts?.departments.map((d) => <option key={d} value={d}>{d}</option>)}</select>
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={HR_FIELD} aria-label="Project"><option value="">All projects</option>{opts?.projects.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
              <select value={status} onChange={(e) => setStatus(e.target.value)} className={HR_FIELD} aria-label="Status">
                <option value="">Any status</option><option value="Flagged">Needs review (incomplete)</option><option value="Present">Present</option><option value="Working">Working</option><option value="On Break">On Snap</option><option value="Incomplete">Incomplete</option><option value="AutoOut">Not punched out (auto)</option><option value="PendingReview">Tracking gaps to review</option><option value="Late">Late In</option><option value="EarlyOut">Early Out</option>
              </select>
            </>
          )}
        </div>
      </div>

      {/* 2 · Views. */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex flex-wrap bg-card" style={{ border: HR_RULE }} role="tablist">
          {views.map(([k, l, n], i) => (
            <button key={k} role="tab" aria-selected={view === k} onClick={() => { setView(k); if (k === "employees") setEmployeeId(""); }}
              className={`${i ? "border-l border-foreground/30 " : ""}h-9 px-4 text-xs font-semibold inline-flex items-center gap-2 ${view === k ? "bg-foreground text-card" : "hover:bg-primary/10"}`}>
              {l}{n != null && <span className={`${NUM} text-[0.6875rem] ${view === k ? "opacity-80" : "text-muted-foreground"}`}>{n}</span>}
            </button>
          ))}
        </div>
        {isFetching && <Loader2 size={14} className="animate-spin text-muted-foreground" />}
        {view === "days" && flagged > 0 && <span className="text-xs text-destructive font-medium flex items-center gap-1"><AlertTriangle size={12} /> {flagged} need review</span>}
        {view === "days" && autoOuts > 0 && <span className="text-xs text-rose-700 dark:text-rose-400 font-medium flex items-center gap-1"><AlertTriangle size={12} /> {autoOuts} not punched out (auto punch-out)</span>}
        {view === "days" && moveAlerts > 0 && <span className="text-xs text-amber-700 dark:text-amber-400 font-medium flex items-center gap-1"><AlertTriangle size={12} /> {moveAlerts} location off / outside without reason</span>}
        {rights.canEdit && (
          <span className="ml-auto flex flex-wrap gap-2">
            <button type="button" onClick={() => setTool("weekoff")} className="h-9 px-3 text-xs font-semibold border border-foreground inline-flex items-center gap-1.5">Week off</button>
            <button type="button" onClick={() => setTool("bulk")} className="h-9 px-3 text-xs font-semibold border border-foreground inline-flex items-center gap-1.5">Bulk attendance</button>
            <button type="button" onClick={() => setAdding({ date: view === "missing" ? missingDate : today })}
              className="h-9 px-4 text-xs font-semibold bg-foreground text-card inline-flex items-center gap-1.5 hover:opacity-90">
              <Plus size={14} /> Add attendance
            </button>
          </span>
        )}
        {tool === "weekoff" && <WeekOffDialog onClose={() => setTool(null)} />}
        {weekOffFor && <WeekOffDialog initial={weekOffFor} onClose={() => setWeekOffFor(null)} />}
        {tool === "bulk" && <BulkAttendanceDialog onClose={() => setTool(null)} />}
      </div>

      {view === "days" && selectedEmp && (
        <div className="flex flex-wrap items-center gap-3 bg-primary/5 px-3 py-2" style={{ border: HR_RULE }}>
          <button type="button" onClick={clearEmployee} className={`${KEY_LINE} h-8 px-3 text-xs`}>← All employees</button>
          <span className="text-sm"><b>{selectedEmp.label}</b> <span className={`text-muted-foreground ${NUM}`}>{selectedEmp.code}</span></span>
          {(() => { const st = statusByEmp.get(employeeId); return st ? <span className="text-xs text-muted-foreground">{st.present} present · {st.absent} absent · {st.leave} leave</span> : null; })()}
        </div>
      )}

      {view === "employees" && (
        <div className={`${hrCard} overflow-x-auto`}>
          <table className="w-full text-sm">
            <thead className={HR_LBL} style={{ borderBottom: HR_RULE }}>
              <tr><th className={`${th} text-left`}>Employee</th><th className={`${th} text-right`}>Days</th><th className={`${th} text-right`}>No punch out</th><th className={`${th} text-right`}>Late</th><th className={`${th} text-right`}>Absent</th><th className={`${th} text-right`}>Leave</th><th className={`${th} text-right`}>Week off</th>
                <th className={`${th} text-right hidden md:table-cell`}>Snap</th><th className={`${th} text-right hidden md:table-cell`}>Extra</th><th className={`${th} text-right`}>Net hours</th><th className="w-8" /></tr>
            </thead>
            <tbody className="divide-y divide-foreground/15">
              {employees.length === 0 && <tr><td colSpan={11} className="p-8 text-center text-muted-foreground">No attendance in this period.</td></tr>}
              {employees.map((e) => {
                const st = statusByEmp.get(String(e.employeeId));
                return (
                  <tr key={e.employeeId} onClick={() => openEmployee(e.employeeId)} className="cursor-pointer hover:bg-primary/5 transition-colors">
                    <td className={td}><p className="font-medium">{e.employeeName}</p><p className={`text-xs text-muted-foreground ${NUM}`}>{e.employeeCode}{e.department ? ` · ${e.department}` : ""}</p></td>
                    <td className={`${td} text-right ${NUM}`}>{e.days}</td>
                    <td className={`${td} text-right ${NUM} ${e.incompleteDays + (e.autoOutDays ?? 0) ? "text-destructive font-semibold" : "text-muted-foreground"}`}
                      title={e.autoOutDays ? `${e.incompleteDays} incomplete · ${e.autoOutDays} punched out automatically` : undefined}>{e.incompleteDays + (e.autoOutDays ?? 0)}</td>
                    <td className={`${td} text-right ${NUM} ${e.lateDays ? "text-amber-700 dark:text-amber-400 font-semibold" : "text-muted-foreground"}`}
                      title={e.lateDays ? `${e.lateDays} late · ${fmtDuration((e.lateMinutes ?? 0) * 60)} in all${e.earlyOutDays ? ` · ${e.earlyOutDays} early out` : ""}` : undefined}>{e.lateDays ?? 0}{e.earlyOutDays ? <span className="text-xs text-muted-foreground"> +{e.earlyOutDays}E</span> : null}</td>
                    <td className={`${td} text-right ${NUM} ${(e.absentDays ?? st?.absent) ? "text-destructive font-semibold" : "text-muted-foreground"}`}>{e.absentDays ?? st?.absent ?? 0}</td>
                    <td className={`${td} text-right ${NUM} ${(e.leaveDays ?? st?.leave) ? "" : "text-muted-foreground"}`}>{e.leaveDays ?? st?.leave ?? 0}</td>
                    <td className={`${td} text-right ${NUM} ${e.weekOffDays ? "" : "text-muted-foreground"}`} title={e.holidayDays ? `${e.holidayDays} holiday(s) too` : undefined}>{e.weekOffDays ?? 0}{e.holidayDays ? <span className="text-xs text-muted-foreground"> +{e.holidayDays}H</span> : null}</td>
                    <td className={`${td} text-right ${NUM} hidden md:table-cell`}>{fmtDuration(e.breakSeconds)}</td>
                    <td className={`${td} text-right ${NUM} hidden md:table-cell ${(e.extraSeconds ?? 0) > 0 ? "text-destructive font-semibold" : "text-muted-foreground"}`}>{(e.extraSeconds ?? 0) > 0 ? fmtDuration(e.extraSeconds) : "—"}</td>
                    <td className={`${td} text-right ${NUM} font-semibold`}>{fmtDuration(e.netSeconds)}</td>
                    <td className="pr-3 text-muted-foreground">›</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {summary && "total" in summary && <ServerPager page={summary.page} pageSize={summary.pageSize} total={summary.total} onPageChange={setPgEmp} onPageSizeChange={(n) => { setPageSize(n); setPgEmp(1); }} />}
        </div>
      )}

      {view === "days" && (
        <div className={`${hrCard} overflow-x-auto`}>
          <table className="w-full text-sm">
            <thead className={HR_LBL} style={{ borderBottom: HR_RULE }}>
              <tr>
                {!selectedEmp && <th className={`${th} text-left`}>Employee</th>}
                <th className={`${th} text-left`}>Date</th><th className={`${th} text-left`}>In – Out</th>
                <th className={`${th} text-right hidden md:table-cell`}>Break</th><th className={`${th} text-right hidden lg:table-cell`}>Official out</th><th className={`${th} text-right hidden md:table-cell`}>Extra</th>
                <th className={`${th} text-right`}>Net</th><th className={`${th} text-left`}>Status</th>
                {rights.canEdit && <th className={`${th} text-right`}><span className="sr-only">Actions</span></th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/15">
              {dayRows.length === 0 && <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">No punched days for these filters.</td></tr>}
              {dayRows.map((row) => row.kind === "off" ? (
                <tr key={`off-${row.date}`} className={row.d.status === "Absent" ? "bg-destructive/5" : row.d.status === "Week off" ? "bg-[#FF9933]/15" : "bg-muted/40"}>
                  <td className={`${td} whitespace-nowrap ${NUM}`}>{fmtDateIst(row.date)}</td>
                  <td className={`${td} text-muted-foreground`} colSpan={5}>{row.d.note}</td>
                  <td className={td}><SheetMark text={row.d.status} tone={row.d.status === "Absent" ? "stopped" : row.d.status === "Leave" ? "waiting" : "draft"} /></td>
                  {rights.canEdit && (
                    <td className={td}>
                      <div className="flex justify-end gap-1.5">
                        {row.d.status === "Absent" && <button onClick={() => setAdding({ date: row.date, employeeId: Number(employeeId) })} className={`${KEY_LINE} h-8 px-2.5 text-xs`} title="Add attendance for this day"><Plus size={13} /></button>}
                        {(row.d.status === "Week off" || row.d.status === "Absent") && (
                          <button onClick={() => setWeekOffFor({ employeeId: Number(employeeId), date: row.date, kind: row.d.status === "Week off" ? "Working" : "Off",
                            reason: "", editingDate: row.d.setByHr ? row.date : undefined })}
                            className={`${KEY_LINE} h-8 px-2.5`} title={row.d.status === "Week off" ? "Change this week off" : "Make this a week off"} aria-label="Edit week off"><Pencil size={13} /></button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ) : ((r) => (
                <tr key={r.attendanceId} onClick={() => openDay(r.attendanceId)} className={`cursor-pointer transition-colors hover:bg-primary/5 ${r.flags.length ? "bg-destructive/5" : r.autoOut ? "bg-rose-500/10" : (r.movementAlerts ?? 0) > 0 ? "bg-amber-500/10" : ""}`}
                  style={r.autoOut ? { boxShadow: "inset 4px 0 0 rgb(225 29 72)" } : (r.movementAlerts ?? 0) > 0 ? { boxShadow: "inset 4px 0 0 rgb(217 119 6)" } : undefined}>
                  {!selectedEmp && <td className={td}><p className="font-medium">{r.employeeName}</p><p className={`text-xs text-muted-foreground ${NUM}`}>{r.employeeCode}</p></td>}
                  <td className={`${td} whitespace-nowrap ${NUM}`}>{fmtDateIst(r.attendanceDate)}
                    {(r.movementAlerts ?? 0) > 0 && <span className="block text-[0.6875rem] font-semibold text-amber-700 dark:text-amber-400">Movement · {r.movementAlerts}</span>}</td>
                  <td className={`${td} whitespace-nowrap ${NUM}`}>{fmtTimeIst(r.inTime)} – {r.outTime ? fmtTimeIst(r.outTime) : <span className="text-destructive">no out</span>}
                    {r.autoOut && <span className="block text-[0.6875rem] font-semibold text-rose-700 dark:text-rose-400" title={r.autoOut.note ?? undefined}>Auto out · last seen at work</span>}
                    {r.shift && (r.lateMinutes || r.earlyOutMinutes || r.beyondShiftMinutes) ? (
                      <span className="block text-[0.6875rem] font-body" title={`Shift ${r.shift.in}–${r.shift.out}, grace ${r.shift.graceMinutes} min`}>
                        {r.lateMinutes ? <span className="font-semibold text-amber-700 dark:text-amber-400">Late {fmtDuration(r.lateMinutes * 60)} </span> : null}
                        {r.earlyOutMinutes ? <span className="font-semibold text-amber-700 dark:text-amber-400">Early out {fmtDuration(r.earlyOutMinutes * 60)} </span> : null}
                        {r.beyondShiftMinutes ? <span className="text-muted-foreground">+{fmtDuration(r.beyondShiftMinutes * 60)} after shift</span> : null}
                      </span>
                    ) : null}</td>
                  <td className={`${td} text-right ${NUM} hidden md:table-cell`}>{r.breakCount ? <>{fmtDuration(r.breakSeconds)}<span className="block text-[0.6875rem] font-body text-muted-foreground">{snapWhat(r)}</span></> : "—"}
                    {(r.unverifiedSeconds ?? 0) > 0 && <span className="block text-[0.6875rem] font-semibold text-amber-700 dark:text-amber-400">{fmtDuration(r.unverifiedSeconds ?? 0)} unverified</span>}</td>
                  <td className={`${td} text-right ${NUM} hidden lg:table-cell`}>{(r.officialSeconds ?? 0) > 0 ? fmtDuration(r.officialSeconds) : "—"}</td>
                  <td className={`${td} text-right ${NUM} hidden md:table-cell ${(r.extraSeconds ?? 0) > 0 ? "text-destructive font-semibold" : ""}`}>{(r.extraSeconds ?? 0) > 0 ? fmtDuration(r.extraSeconds) : "—"}</td>
                  <td className={`${td} text-right ${NUM} font-semibold`}>{fmtDuration(r.netSeconds)}</td>
                  <td className={td}><StatusBadge r={r} /></td>
                  {rights.canEdit && (
                    <td className={td}>
                      <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <button onClick={(e) => { e.stopPropagation(); openDay(r.attendanceId); }} className={`${KEY_LINE} h-8 px-2.5`} title="Open / edit" aria-label="Edit"><Pencil size={13} /></button>
                        <button onClick={() => setDeleting(r)} className={`${KEY_RED} h-8 px-2.5`} title="Delete record" aria-label="Delete"><Trash2 size={13} /></button>
                      </div>
                    </td>
                  )}
                </tr>
              ))(row.r))}
            </tbody>
          </table>
          {daysPaged && recPage && <ServerPager page={recPage.page} pageSize={recPage.pageSize} total={recPage.total} onPageChange={setPgDays} onPageSizeChange={(n) => { setPageSize(n); setPgDays(1); }} />}
        </div>
      )}

      {view === "roll" && <DayRoll start={dayParam === "absent" ? "Absent" : "Present"} companyId={filters.companyId} department={filters.department} search={search} canEdit={rights.canEdit}
        onAdd={(date, id) => setAdding({ date, employeeId: id })} onOpenDay={openDay} />}

      {view === "missing" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div><label className={labelCls}>Date</label><DateInput value={missingDate} max={today} onChange={(e) => e.target.value && setMissingDate(e.target.value)} className={inputCls} /></div>
            <p className="text-xs text-muted-foreground pb-2.5">Active employees with no In Time on this day.</p>
          </div>
          <div className={`${hrCard} overflow-x-auto`}>
            <table className="w-full text-sm">
              <thead className={HR_LBL} style={{ borderBottom: HR_RULE }}><tr><th className={`${th} text-left`}>Employee</th><th className={`${th} text-left`}>Company</th><th className={`${th} text-left hidden sm:table-cell`}>Department</th>{rights.canEdit && <th className={`${th} text-right`}><span className="sr-only">Actions</span></th>}</tr></thead>
              <tbody className="divide-y divide-foreground/15">
                {missing.filter((m) => matches(m.EmployeeName, m.EmployeeCode)).length === 0 && <tr><td colSpan={rights.canEdit ? 4 : 3} className="p-8 text-center text-muted-foreground">Everyone has an In Time on {fmtDateIst(missingDate)}.</td></tr>}
                {missing.filter((m) => matches(m.EmployeeName, m.EmployeeCode)).map((m) => (
                  <tr key={m.EmployeeId}><td className={td}><p className="font-medium">{m.EmployeeName}</p><p className={`text-xs text-muted-foreground ${NUM}`}>{m.EmployeeCode}</p></td><td className={td}>{m.CompanyName || "—"}</td><td className={`${td} hidden sm:table-cell`}>{m.Department || "—"}</td>{rights.canEdit && (
                    <td className={`${td} text-right`}>
                      <button type="button" onClick={() => setAdding({ date: missingDate, employeeId: m.EmployeeId })}
                        className="h-8 px-3 text-xs font-semibold border border-foreground inline-flex items-center gap-1 hover:bg-primary/10"><Plus size={13} /> Add</button>
                    </td>
                  )}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {view === "marked" && markedByHr}
      {view === "attempts" && <PunchAttempts from={from} to={to} companyId={companyId} search={search} canEdit={rights.canEdit} onAdd={(date, id) => setAdding({ date, employeeId: id })} onOpenDay={openDay} />}
      {view === "phones" && <PhoneHealth />}
    </div>
  );

  return (
    <>
      {embedded ? body : (
        <>
          <Breadcrumbs items={["Dashboard", "HR and Payroll", "Attendance Records"]} />
          <HrPayrollShell title="Attendance Records" subtitle="Attendance, snaps and working hours of every employee" icon={CalendarCheck}>{body}</HrPayrollShell>
        </>
      )}

      {deleting && <DeleteRecordDialog rec={deleting} onClose={() => setDeleting(null)} />}
      {adding && <AddRecordDialog initial={adding} onClose={() => setAdding(null)} onAdded={(id) => { setAdding(null); openDay(id); }} />}

    </>
  );
}

/** Movement while on duty for one employee's date (inline, e.g. inside the Attendance Records "View" dialog). */
/** Export → choose employees: a checklist of everyone in the current filter; none ticked = all. */
function ExportEmployeePicker({ load, pick, onChange }: {
  load: () => Promise<{ employeeId: number; employeeCode: string | null; employeeName: string | null }[]>;
  pick: Set<number> | null; onChange: (p: Set<number> | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{ id: number; name: string; code: string }[] | null>(null);
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const show = async () => {
    setOpen((o) => !o);
    if (list) return;
    try { setList((await load()).map((e) => ({ id: Number(e.employeeId), name: e.employeeName ?? "", code: e.employeeCode ?? "" })).sort((a, b) => a.name.localeCompare(b.name))); }
    catch (e) { setErr(e instanceof Error ? e.message : "Couldn't load employees."); }
  };
  const shown = (list ?? []).filter((e) => `${e.name} ${e.code}`.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (id: number) => {
    const next = new Set(pick ?? []);
    if (next.has(id)) next.delete(id); else next.add(id);
    onChange(next.size ? next : null);
  };
  return (
    <div className="relative">
      <button type="button" onClick={() => void show()} aria-expanded={open}
        className="h-9 px-3 border border-foreground text-xs font-semibold hover:bg-primary/10">
        {pick ? `${pick.size} employee${pick.size === 1 ? "" : "s"} selected` : "All employees"} ▾
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-1 w-72 border border-foreground bg-card shadow-lg p-2 space-y-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or code" className="w-full h-8 px-2 border border-border bg-background text-xs" autoFocus />
          <div className="flex justify-between text-[11px]">
            <button type="button" className="underline" onClick={() => onChange(new Set(shown.map((e) => e.id)))}>Tick shown</button>
            <button type="button" className="underline" onClick={() => onChange(null)}>All employees</button>
          </div>
          <div className="max-h-64 overflow-y-auto">
            {err ? <p className="text-xs text-destructive p-2">{err}</p> : !list ? <p className="text-xs text-muted-foreground p-2">Loading…</p>
              : shown.length === 0 ? <p className="text-xs text-muted-foreground p-2">No employee matches.</p>
              : shown.map((e) => (
                <label key={e.id} className="flex items-center gap-2 px-1 py-1.5 text-xs hover:bg-primary/5 cursor-pointer">
                  <input type="checkbox" checked={!!pick?.has(e.id)} onChange={() => toggle(e.id)} />
                  <span className="flex-1 truncate">{e.name}</span><span className="text-muted-foreground">{e.code}</span>
                </label>
              ))}
          </div>
          <button type="button" onClick={() => setOpen(false)} className="w-full h-8 bg-foreground text-card text-xs font-semibold">Done</button>
        </div>
      )}
    </div>
  );
}

export function DayMovement({ employeeId, date }: { employeeId: number; date: string }) {
  const idQ = useQuery({ queryKey: ["hr-day-record", employeeId, date], queryFn: () => getHrDayRecordId(employeeId, date), enabled: !!employeeId && !!date });
  const id = idQ.data?.id ?? null;
  const recQ = useQuery({ queryKey: ["hr-attendance-record", id], queryFn: () => getHrRecord(id!), enabled: id != null });
  if (idQ.isLoading || recQ.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (idQ.isError || recQ.isError) {
    const msg = ((idQ.error ?? recQ.error) as Error).message;
    // Without the Punch details right the movement simply isn't shown (no red error in the dialog).
    return /permission|forbidden|access|403/i.test(msg) ? <p className="text-sm text-muted-foreground">Movement is visible to users with the Punch details right.</p> : <p className="text-sm text-destructive">{msg}</p>;
  }
  if (id == null) return <p className="text-sm text-muted-foreground">No punch on this day, so no movement.</p>;
  return <MovementLog items={recQ.data?.movements ?? []} />;
}
