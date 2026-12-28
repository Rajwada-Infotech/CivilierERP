// Today's In / Out on the Employee Portal. A punch needs two things from the employee's own device, taken at that
// moment: a live camera picture (no uploads) and the device location. Both are sent with the punch; the server
// supplies the time from its own clock.
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Clock, LogIn, LogOut, MapPin, X } from "lucide-react";
import { toast } from "sonner";
import {
  checkPunchLocation, clearPortalWeekOff, getPortalPunchState, getPunchOffices, getPortalWeekOff, portalMissedOutReason, portalPunch, setPortalWeekOff,
  type MissedPunchOut, type PunchEvidence, type PunchLocation, type PunchState,
} from "@/api/employeePortalApi";
import { bestFix, GPS, isEnough, isFresh, isInside, type Fix, type Office } from "@/lib/bestFix";
import BreakPanel from "./BreakPanel";
import { BodyPortal } from "@/components/ui/body-portal";
import { fieldCls, fmtDate, fmtTime, isViewOnly, keyInk, keyLine, labelCls } from "./employeeUi";

const MAX_WIDTH = 640;
const JPEG_QUALITY = 0.72;

const mapsUrl = (l: PunchLocation) => `https://www.google.com/maps?q=${l.lat},${l.lng}`;
export const place = (l: PunchLocation | null) =>
  l ? (
    <a href={mapsUrl(l)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
      <MapPin size={12} /> {l.lat.toFixed(5)}, {l.lng.toFixed(5)}{l.accuracyM != null ? ` (±${l.accuracyM} m)` : ""}
    </a>
  ) : null;

const geoMessage = (e: GeolocationPositionError) =>
  e.code === e.PERMISSION_DENIED ? "Location access is blocked. Allow location for this site in your browser, then try again."
  : e.code === e.TIMEOUT ? "Couldn't get your location in time. Move to an open area and try again."
  : "Your device could not find its location. Turn on location services and try again.";

/** Fresh readings until one is good enough (at most five in 20 seconds), then the most accurate: the same rule as the app. */
const takeReadings = (offices: Office[]) =>
  new Promise<{ fix: Fix; readings: number }>((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("This device or browser can't share its location."));
    const list: Fix[] = [];
    let last: Fix | null = null, countedAt = 0, over = false, problem: GeolocationPositionError | null = null;
    const finish = () => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      navigator.geolocation.clearWatch(watch);
      const fix = bestFix(list);
      if (fix) resolve({ fix, readings: list.length });
      else reject(Object.assign(new Error(problem ? geoMessage(problem) : "Couldn't get your location in 20 seconds. Move to an open area and try again."), { code: problem?.code === 1 ? "PERMISSION" : "TIMEOUT" }));
    };
    const timer = setTimeout(finish, GPS.maxMs);
    const watch = navigator.geolocation.watchPosition((p) => {
      const f: Fix = { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: Number.isFinite(p.coords.accuracy) ? p.coords.accuracy : null, at: p.timestamp };
      const now = Date.now(), fresh = isFresh(f, last, now);
      last = f;
      if (over || !fresh || (countedAt && now - countedAt < GPS.gapMs)) return;
      countedAt = now;
      list.push(f);
      if (isEnough(list, offices)) finish();
    }, (e) => { problem = e; if (e.code === e.PERMISSION_DENIED) finish(); }, { enableHighAccuracy: true, maximumAge: 0, timeout: GPS.maxMs });
  });

interface Found { reading: PunchEvidence; takenAt: number }
/** The location to punch with; when it isn't inside an office, the server says why (and keeps it for HR). */
async function verifiedPosition(kind: "in" | "out"): Promise<Found> {
  const phone = { platform: "Web", appVersion: navigator.userAgent.match(/(Edg|Chrome|Firefox|Version)\/[\d.]+/)?.[0]?.slice(0, 40) };
  const offices = await getPunchOffices(kind);
  try {
    const { fix, readings } = await takeReadings(offices);
    const reading = { latitude: fix.latitude, longitude: fix.longitude, accuracy: fix.accuracy, locationAt: new Date(fix.at).toISOString(), readings, ...phone };
    if ((fix.accuracy ?? Infinity) > GPS.maxM || !isInside(fix, offices)) {
      const c = await checkPunchLocation(kind, reading);
      if (!c.ok) throw new Error(c.message ?? "Your location couldn't be confirmed. Please try again.");
    }
    return { reading: { photo: "", ...reading }, takenAt: Date.now() };
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (code === "PERMISSION" || code === "TIMEOUT") void checkPunchLocation(kind, { code, ...phone }).catch(() => undefined);
    throw e;
  }
}

// ── The capture dialog: live camera preview + location, then "Capture & punch" ──
export function CaptureDialog({ kind, onClose, onDone }: { kind: "in" | "out"; onClose: () => void; onDone: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [camera, setCamera] = useState<"starting" | "ready" | "error">("starting");
  const [cameraError, setCameraError] = useState("");
  const [position, setPosition] = useState<Found | null>(null);
  const [locError, setLocError] = useState("");
  const [busy, setBusy] = useState(false);

  const stop = useCallback(() => { streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null; }, []);

  const startLocation = useCallback(() => {
    setLocError("");
    setPosition(null);
    verifiedPosition(kind).then(setPosition).catch((e: Error) => setLocError(e.message));
  }, [kind]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamera("error");
        setCameraError("The camera needs a secure (https) connection and a supported browser.");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play().catch(() => undefined); }
        setCamera("ready");
      } catch (e) {
        setCamera("error");
        const name = (e as DOMException)?.name;
        setCameraError(name === "NotAllowedError" ? "Camera access is blocked. Allow the camera for this site in your browser, then try again."
          : name === "NotFoundError" ? "No camera was found on this device." : "The camera could not be started.");
      }
    })();
    startLocation();
    return () => { cancelled = true; stop(); };
  }, [startLocation, stop]);

  const punch = async () => {
    const video = videoRef.current;
    if (!video || !position || busy || video.videoWidth === 0) return;
    setBusy(true);
    try {
      const scale = Math.min(1, MAX_WIDTH / video.videoWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
      const photo = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
      // The dialog may have been open a while: an old location is found again, never sent.
      const at = Date.now() - position.takenAt > 90_000 ? await verifiedPosition(kind) : position;
      await portalPunch(kind, { ...at.reading, photo, locationAgeSeconds: Math.round((Date.now() - at.takenAt) / 1000) });
      toast.success(kind === "in" ? "In time recorded" : "Out time recorded");
      stop();
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't record the punch");
    } finally {
      setBusy(false);
    }
  };

  const ready = camera === "ready" && !!position && !busy;
  return (
    <BodyPortal>
    <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-label={kind === "in" ? "Punch in" : "Punch out"}>
      <div className="w-full max-w-md max-h-[calc(100vh-1.5rem)] overflow-y-auto bg-card border border-border rounded-2xl shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 className="font-heading text-sm font-bold">{kind === "in" ? "Punch In" : "Punch Out"}</h2>
          <button onClick={() => { stop(); onClose(); }} aria-label="Close" className="p-1"><X size={16} /></button>
        </div>
        <div className="p-4 space-y-3">
          <div className="relative aspect-[4/3] bg-black overflow-hidden rounded-xl">
            <video ref={videoRef} playsInline muted className="w-full h-full object-cover [transform:scaleX(-1)]" />
            {camera !== "ready" && (
              <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-white">
                {camera === "starting" ? "Starting camera…" : cameraError}
              </div>
            )}
          </div>
          <div className="text-sm flex items-start gap-2">
            <MapPin size={14} className="mt-0.5 shrink-0" />
            {position ? <span>Location confirmed{position.reading.accuracy != null && ` (±${Math.round(position.reading.accuracy)} m)`}</span>
              : locError ? <span className="text-destructive">{locError} <button className="underline" onClick={startLocation}>Retry</button></span>
              : <span className="text-muted-foreground">Verifying your location…</span>}
          </div>
          <p className="text-xs text-muted-foreground">Look at the camera. The picture is taken live from your device and saved with your location and the server time.</p>
          <div className="flex justify-end gap-2">
            <button className={keyLine} onClick={() => { stop(); onClose(); }}>Cancel</button>
            <button className={keyInk} disabled={!ready} onClick={punch}><Camera size={13} /> {busy ? "Saving…" : kind === "in" ? "Capture & punch in" : "Capture & punch out"}</button>
          </div>
        </div>
      </div>
    </div>
    </BodyPortal>
  );
}

// ── Not punched out on an earlier day: the reason is asked before the next Punch In ──
export function MissedOutDialog({ missed, onClose, onDone }: { missed: MissedPunchOut; onClose: () => void; onDone: (s: PunchState) => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      onDone(await portalMissedOutReason(missed.attendanceId, reason.trim()));
      toast.success("Reason saved");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save the reason");
    } finally {
      setBusy(false);
    }
  };
  return (
    <BodyPortal>
    <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-label="You didn't punch out">
      <div className="w-full max-w-md bg-card border border-border rounded-2xl shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 className="font-heading text-sm font-bold">You didn't punch out on {fmtDate(missed.date)}</h2>
          <button onClick={onClose} aria-label="Close" className="p-1"><X size={16} /></button>
        </div>
        <div className="p-4 space-y-3 text-sm">
          <p>
            In {fmtTime(missed.inTime)} · Out recorded automatically as <b>{fmtTime(missed.outTime)}</b>, the last time your location showed you at work.
            HR can see this day and correct it.
          </p>
          <div>
            <label className={labelCls} htmlFor="missed-out-reason">Why didn't you punch out? *</label>
            <textarea id="missed-out-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500}
              placeholder="e.g. Forgot to punch out, left at 7 pm" className={`${fieldCls} w-full mt-1.5`} />
          </div>
          <div className="flex justify-end gap-2">
            <button className={keyLine} onClick={onClose}>Cancel</button>
            <button className={keyInk} disabled={busy || reason.trim().length < 5} onClick={save}>{busy ? "Saving…" : "Save & punch in"}</button>
          </div>
        </div>
      </div>
    </div>
    </BodyPortal>
  );
}

// ── Today is the chosen week off: move it to a later day (or give it up for the week) before punching in ──
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const wd = (d: string) => WD[new Date(`${d}T00:00:00Z`).getUTCDay()];
export function WeekOffTodayDialog({ weekOff, onClose, onDone }: { weekOff: { date: string; weekStart: string }; onClose: () => void; onDone: (s: PunchState) => void }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["ep-week-off"], queryFn: getPortalWeekOff });
  const [busy, setBusy] = useState<string | null>(null);
  const week = data?.weeks.find((w) => w.weekStart === weekOff.weekStart);
  const later = (week?.days ?? []).filter((d) => d > weekOff.date && !data?.blocked?.[d]);
  const run = async (key: string, change: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await change();
      qc.invalidateQueries({ queryKey: ["ep-week-off"] });
      qc.invalidateQueries({ queryKey: ["ep-attendance"] });
      toast.success(ok);
      onDone(await getPortalPunchState());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't change your week off");
    } finally {
      setBusy(null);
    }
  };
  return (
    <BodyPortal>
    <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-label="Today is your week off">
      <div className="w-full max-w-md bg-card border border-border rounded-2xl shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 className="font-heading text-sm font-bold">Today ({wd(weekOff.date)}, {fmtDate(weekOff.date)}) is your week off</h2>
          <button onClick={onClose} aria-label="Close" className="p-1"><X size={16} /></button>
        </div>
        <div className="p-4 space-y-3 text-sm">
          <p>A day can't be both your week off and a working day. To punch in today, move this week's week off to another day, or give it up for this week.</p>
          {isLoading ? <p className="text-muted-foreground">Loading your week…</p> : (
            <>
              <p className={labelCls}>Move my week off to</p>
              {later.length ? (
                <div className="flex flex-wrap gap-2">
                  {later.map((d) => (
                    <button key={d} className={keyLine} disabled={!!busy} onClick={() => run(d, () => setPortalWeekOff(d), `Week off moved to ${wd(d)}, ${fmtDate(d)}`)}>
                      {busy === d ? "Saving…" : `${wd(d)}, ${fmtDate(d)}`}
                    </button>
                  ))}
                </div>
              ) : <p className="text-muted-foreground">No other day is free this week.</p>}
            </>
          )}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button className={keyLine} onClick={onClose}>Cancel</button>
            <button className={keyInk} disabled={!!busy || isLoading} onClick={() => run("none", () => clearPortalWeekOff(weekOff.weekStart), "No week off this week")}>
              {busy === "none" ? "Saving…" : "No week off this week"}
            </button>
          </div>
        </div>
      </div>
    </div>
    </BodyPortal>
  );
}

/** What Punch In has to ask first: week off today → missed punch-out reason → the camera. */
export const punchInStep = (s?: PunchState | null): "weekoff" | "missed" | "in" => (s?.weekOffToday ? "weekoff" : s?.missedPunchOut ? "missed" : "in");

export default function PunchCard() {
  const qc = useQueryClient();
  const { data, isLoading, isError, error } = useQuery({ queryKey: ["ep-punch"], queryFn: getPortalPunchState, refetchInterval: 60_000 });
  const [dialog, setDialog] = useState<"in" | "out" | "weekoff" | "missed" | null>(null);
  // Punch In first clears what the server would refuse it for: today being the week off, then a missed punch-out reason.
  const startIn = () => setDialog(punchInStep(data));
  const stepDone = (s: PunchState) => { setState(s); setDialog(punchInStep(s)); };
  const done = () => { setDialog(null); qc.invalidateQueries({ queryKey: ["ep-punch"] }); qc.invalidateQueries({ queryKey: ["ep-attendance"] }); };
  const cur = data?.current;
  const setState = (s: PunchState) => { qc.setQueryData(["ep-punch"], s); qc.invalidateQueries({ queryKey: ["ep-attendance"] }); };

  const statusLabel = cur ? (cur.outTime ? "Day complete" : data?.state === "ON_BREAK" ? "On snap" : "Working") : "Not in yet";

  return (
    <>
      <section className="ep-tile ep-gold overflow-hidden mb-4" aria-label="Today's attendance">
        <div className="p-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center"><Clock size={20} /></span>
              <div><p className="font-heading font-bold text-base leading-tight">Today</p><p className="text-xs text-white/80">Punch in and out with photo and location</p></div>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-white/20 text-[0.625rem] font-bold uppercase tracking-[0.08em] whitespace-nowrap shrink-0">{statusLabel}</span>
          </div>
          {data?.weekOffToday && (
            <p className="mt-3 text-xs bg-white/15 rounded-lg px-3 py-2">
              Today is your week off. To work today, Punch In will ask you to move your week off to another day.
            </p>
          )}
          {data?.missedPunchOut && (
            <p className="mt-3 text-xs bg-white/15 rounded-lg px-3 py-2">
              You didn't punch out on {fmtDate(data.missedPunchOut.date)} — Out was recorded as {fmtTime(data.missedPunchOut.outTime)}. You'll be asked why when you punch in.
            </p>
          )}
          {isLoading ? <p className="text-sm text-white/80 mt-4">Loading…</p> : isError ? <p className="text-sm mt-4">{(error as Error).message}</p> : (
            <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
              <div className="grid grid-cols-2 gap-x-8 gap-y-1">
                <div><p className="text-[0.6875rem] font-bold uppercase tracking-[0.12em] text-white/75">In time</p><p className="font-heading font-bold text-2xl tabular-nums">{cur ? fmtTime(cur.inTime) : "—"}</p><p className="text-xs text-white/85">{place(cur?.inLocation ?? null)}</p></div>
                <div><p className="text-[0.6875rem] font-bold uppercase tracking-[0.12em] text-white/75">Out time</p><p className="font-heading font-bold text-2xl tabular-nums">{cur?.outTime ? fmtTime(cur.outTime) : "—"}</p><p className="text-xs text-white/85">{place(cur?.outLocation ?? null)}</p></div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {data?.allowed.in && <button className="ep-btn ep-btn-light" disabled={isViewOnly()} onClick={startIn}><LogIn size={14} /> Punch in</button>}
                {data?.allowed.out && <button className="ep-btn ep-btn-light" disabled={isViewOnly()} onClick={() => setDialog("out")}><LogOut size={14} /> Punch out</button>}
                {data?.state === "COMPLETED" && <span className="text-sm text-white/90">Today's attendance is complete.</span>}
                {data?.state === "ON_BREAK" && <span className="text-sm text-white/90">You are on a snap — end it before punching out.</span>}
              </div>
            </div>
          )}
        </div>
        {data && <div className="bg-card text-card-foreground"><BreakPanel state={data} onChange={setState} /></div>}
      </section>
      {dialog === "weekoff" && data?.weekOffToday && <WeekOffTodayDialog weekOff={data.weekOffToday} onClose={() => setDialog(null)} onDone={stepDone} />}
      {dialog === "missed" && data?.missedPunchOut && <MissedOutDialog missed={data.missedPunchOut} onClose={() => setDialog(null)} onDone={stepDone} />}
      {(dialog === "in" || dialog === "out") && <CaptureDialog kind={dialog} onClose={() => setDialog(null)} onDone={done} />}
    </>
  );
}
