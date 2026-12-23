import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Camera as CameraIcon, ImageOff, Trash2, ChevronLeft, ChevronRight, TrendingUp, CalendarClock } from "lucide-react";
import { getActivityPhotos, getProgressLog, getDailyLog, deleteDailyLogEntry, type ActivityPhotoMeta, type DailyLogEntry, type ProgressLogEntry } from "@/api/dependencyActivityAssignmentApi";
import { todayIso } from "@/pages/civilworkdpr/WorkerAttendance";
import { fmtIstDateTime, fmtIstIso } from "@/lib/istTime";
import { PhotoThumb, PhotoLightbox } from "./PhotosTab";

// ── Daily Log tab ────────────────────────────────────────────────────────
// One permanent snapshot per day this activity was reported on (see the
// PATCH /:rungId/status route's MERGE) — newest first. Photos for a day are
// fetched lazily on expand since most days won't be opened.
export const dayKey = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "");
export const fmtLongDate = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", year: "numeric" });
};
export const fmtClock = (iso: string) => fmtIstDateTime(iso, { hour: "2-digit", minute: "2-digit" });

export function DailyLogPhotoGroup({
  label,
  photos,
  rungId,
  onOpen,
}: {
  label: string;
  photos: ActivityPhotoMeta[];
  rungId: number;
  onOpen: (p: ActivityPhotoMeta) => void;
}) {
  return (
    <div>
      <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">
        {label} · {photos.length}
      </p>
      {photos.length === 0 ? (
        <p className="text-[0.6875rem] text-muted-foreground/70 italic">None</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {photos.map((p) => (
            <PhotoThumb key={p.id} rungId={rungId} photo={p} onOpen={() => onOpen(p)} onDeleted={() => {}} />
          ))}
        </div>
      )}
    </div>
  );
}

// Photos for one day, Before and After side by side (carried-forward Befores are flagged by PhotoThumb).
export function DailyLogDayPhotos({ rungId, logDate }: { rungId: number; logDate: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ["activity-photos", rungId, logDate],
    queryFn: () => getActivityPhotos(rungId, logDate),
  });
  const [lightboxPhoto, setLightboxPhoto] = useState<ActivityPhotoMeta | null>(null);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-4">
        <Loader2 size={14} className="animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!data || data.before.length + data.after.length === 0) {
    return <p className="text-[0.6875rem] text-muted-foreground/70 flex items-center gap-1 py-1"><ImageOff size={11} /> No photos logged this day</p>;
  }
  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <DailyLogPhotoGroup label="Before" photos={data.before} rungId={rungId} onOpen={setLightboxPhoto} />
        <DailyLogPhotoGroup label="After" photos={data.after} rungId={rungId} onOpen={setLightboxPhoto} />
      </div>
      {lightboxPhoto && <PhotoLightbox rungId={rungId} photo={lightboxPhoto} onClose={() => setLightboxPhoto(null)} />}
    </>
  );
}

// The full history, newest day first: every remark in full, each progress move (from → to), and
// the day's photos — nothing hidden behind a click for the recent days.
export function DailyLogTab({ rungId }: { rungId: number }) {
  const { data: entries = [], isLoading } = useQuery({
    queryKey: ["activity-daily-log", rungId],
    queryFn: () => getDailyLog(rungId),
  });
  const { data: progressLog = [] } = useQuery({
    queryKey: ["activity-progress-log", rungId],
    queryFn: () => getProgressLog(rungId),
  });
  const RECENT_OPEN = 5;
  const [openSet, setOpenSet] = useState<Set<string> | null>(null); // null = default (most recent days open)
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const queryClient = useQueryClient();

  // Every update of a day (oldest first), keyed by the day it happened on.
  const updatesByDay = useMemo(() => {
    const m = new Map<string, ProgressLogEntry[]>();
    [...progressLog].reverse().forEach((e) => {
      const k = fmtIstIso(e.loggedAt).slice(0, 10); // the IST day it happened on, not the UTC one
      m.set(k, [...(m.get(k) ?? []), e]);
    });
    return m;
  }, [progressLog]);

  const handleDelete = async (entry: DailyLogEntry) => {
    if (!window.confirm("Delete this daily log entry?")) return;
    setDeletingId(entry.id);
    try {
      await deleteDailyLogEntry(rungId, entry.id);
      toast.success("Daily log entry deleted");
      queryClient.invalidateQueries({ queryKey: ["activity-daily-log", rungId] });
    } catch (err: any) {
      toast.error(err.message || "Couldn't delete the entry.");
    } finally {
      setDeletingId(null);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-10 text-muted-foreground gap-2">
        <Loader2 size={16} className="animate-spin" /> Loading daily log…
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
        <CalendarClock size={22} className="text-muted-foreground" />
        <p className="text-sm text-muted-foreground">No daily entries logged yet — saving progress or remarks today creates one.</p>
      </div>
    );
  }

  const todayStr = todayIso();
  const keyOf = (e: DailyLogEntry) => dayKey(e.logDate);
  const isOpenDay = (e: DailyLogEntry, idx: number) => (openSet ? openSet.has(keyOf(e)) : idx < RECENT_OPEN);
  const toggle = (e: DailyLogEntry, idx: number) => {
    const next = new Set(openSet ?? entries.filter((_x, i) => i < RECENT_OPEN).map(keyOf));
    const k = keyOf(e);
    if (isOpenDay(e, idx)) next.delete(k);
    else next.add(k);
    setOpenSet(next);
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <p className="text-[0.6875rem] text-muted-foreground">
          {entries.length} day{entries.length === 1 ? "" : "s"} logged
        </p>
        <div className="flex items-center gap-3 text-[0.6875rem] font-medium">
          <button type="button" className="text-foreground hover:underline" onClick={() => setOpenSet(new Set(entries.map(keyOf)))}>
            Expand all
          </button>
          <button type="button" className="text-muted-foreground hover:text-foreground hover:underline" onClick={() => setOpenSet(new Set())}>
            Collapse all
          </button>
        </div>
      </div>

      {entries.map((entry, idx) => {
        const key = keyOf(entry);
        const isToday = key === todayStr;
        const open = isOpenDay(entry, idx);
        const updates = updatesByDay.get(key) ?? [];
        const before = entries[idx + 1]?.progressPercent ?? 0; // the previous logged day (list is newest first)
        const after = entry.progressPercent;
        const moved = after != null ? after - before : null;
        return (
          <div key={entry.id} className="rounded-xl border border-border bg-muted/10 overflow-hidden">
            <div className="flex items-center hover:bg-muted/30 transition-colors">
              <button type="button" onClick={() => toggle(entry, idx)} className="flex-1 min-w-0 flex items-center gap-3 px-3.5 py-2.5 text-left">
                <div className="flex flex-col items-start shrink-0">
                  <span className="text-sm font-heading font-semibold text-foreground">{fmtLongDate(key)}</span>
                  {isToday && (
                    <span className="text-[0.625rem] font-medium text-foreground bg-primary/10 px-1.5 py-0.5 rounded-full mt-0.5">Today</span>
                  )}
                </div>
                <div className="flex-1 min-w-0 flex flex-wrap items-center justify-end gap-x-3 gap-y-0.5 text-[0.6875rem] text-muted-foreground">
                  {after != null && (
                    <span className="flex items-center gap-1 font-medium text-foreground">
                      <TrendingUp size={11} />
                      {moved ? `${before}% → ${after}%` : `${after}%`}
                      {moved ? (
                        <span className={moved > 0 ? "text-foreground" : "text-foreground"}>({moved > 0 ? "+" : ""}{moved})</span>
                      ) : (
                        <span className="font-normal text-muted-foreground">no change</span>
                      )}
                    </span>
                  )}
                  {entry.photoCount > 0 && (
                    <span className="flex items-center gap-1"><CameraIcon size={11} /> {entry.photoCount}</span>
                  )}
                  {entry.updatedBy && <span className="truncate max-w-[140px]">{entry.updatedBy}</span>}
                </div>
                {open ? <ChevronLeft size={14} className="rotate-90 text-muted-foreground shrink-0" /> : <ChevronRight size={14} className="text-muted-foreground shrink-0" />}
              </button>
              <button
                type="button"
                title="Delete entry"
                onClick={() => handleDelete(entry)}
                disabled={deletingId === entry.id}
                className="shrink-0 mr-2 w-7 h-7 rounded-md flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-50"
              >
                {deletingId === entry.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              </button>
            </div>

            {open && (
              <div className="px-3.5 pb-3.5 pt-2.5 border-t border-border flex flex-col gap-3.5">
                <div>
                  <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">Updates</p>
                  {updates.length > 0 ? (
                    <div className="flex flex-col gap-2">
                      {updates.map((u) => (
                        <div key={u.id} className="rounded-lg border border-border/70 bg-background/60 px-3 py-2">
                          <div className="flex items-center justify-between gap-2 text-[0.6875rem]">
                            <span className="font-medium text-foreground flex items-center gap-1.5">
                              {u.fromProgressPercent != null && u.toProgressPercent != null ? (
                                <>
                                  <TrendingUp size={10} /> {u.fromProgressPercent}% → {u.toProgressPercent}%
                                </>
                              ) : (
                                "Remark"
                              )}
                            </span>
                            <span className="text-muted-foreground shrink-0">
                              {fmtClock(u.loggedAt)}
                              {u.loggedBy ? ` · ${u.loggedBy}` : ""}
                            </span>
                          </div>
                          {u.remarks && <p className="text-xs text-foreground whitespace-pre-wrap break-words mt-1">{u.remarks}</p>}
                        </div>
                      ))}
                    </div>
                  ) : entry.remarks ? (
                    <p className="text-xs text-foreground whitespace-pre-wrap break-words">{entry.remarks}</p>
                  ) : (
                    <p className="text-[0.6875rem] text-muted-foreground/70 italic">No remarks or progress changes recorded</p>
                  )}
                </div>
                <DailyLogDayPhotos rungId={rungId} logDate={key} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
