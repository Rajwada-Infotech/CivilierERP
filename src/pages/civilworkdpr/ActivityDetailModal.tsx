import ActivityCommentsTab from "./ActivityCommentsTab";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  X,
  Loader2,
  Camera as CameraIcon,
  ImageOff,
  Trash2,
  MapPin,
  Clock,
  CheckCircle2,
  Activity as ActivityIcon,
  ScanLine,
  PenSquare,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Package,
  UserRound,
  Link2,
  CalendarDays,
  RotateCcw,
  Users2,
  Plus,
  Save,
  UserX,
  ListChecks,
  Check,
  Timer,
  TrendingUp,
  History,
  ShieldQuestion,
  Lock,
  CalendarClock,
  MessageSquare,
  type LucideIcon,
} from "lucide-react";
import { dependencyAutoName } from "@/lib/dependencyAutoName";
import { TagCombobox } from "@/components/civilworkdpr/TagCombobox";
import { usePageRights } from "@/hooks/usePageRights";
import { LayoutDrawingViewer, RoomLayoutStack } from "@/components/civilworkdpr/LayoutDrawings";
import { getRoomLayouts } from "@/api/layoutDrawingsApi";
import BlueprintAnnotationEditor from "./BlueprintAnnotationEditor";
import {
  getActivityPhotos,
  carryForwardPhotos,
  getActivityPhoto,
  uploadActivityPhoto,
  deleteActivityPhoto,
  getBlueprintAnnotation,
  getBlueprintAnnotationHistory,
  updateAssignmentDetail,
  setActivityTag,
  getRungAssignment,
  saveRungAssignment,
  getAssignmentAttempts,
  restoreCancelledActivity,
  getProgressLog,
  getDailyLog,
  deleteDailyLogEntry,
  startDelayInfo,
  ASSIGNMENT_STATUS_META,
  type PhotoPhase,
  type ActivityPhotoMeta,
  type ReportedAssignment,
  type AssignmentCheckpoint,
  type AssignmentStatus,
  type DailyLogEntry,
  type ProgressLogEntry,
} from "@/api/dependencyActivityAssignmentApi";
import { CheckpointDailyUpdates } from "./CheckpointDailyUpdates";
import {
  getAttendance,
  saveAttendance,
  removeFromRoster,
  type AttendanceStatus,
} from "@/api/workerAttendanceApi";
import { AddWorkerDialog, inputCls, STATUS_LABEL, STATUS_CLS, todayIso } from "@/pages/civilworkdpr/WorkerAttendance";
import { AssignmentStatusSelect } from "@/components/civilworkdpr/AssignmentStatusSelect";
import { TimelineHint } from "@/components/civilworkdpr/TimelineHint";
import { QcBadge, AttemptBadge } from "@/components/civilworkdpr/QcBadge";
import { useOverlayBackClose } from "@/hooks/useOverlayBackClose";
import { useCameraCapture, CAMERA_ERROR_TEXT } from "@/hooks/useCameraCapture";
import { useAuth } from "@/contexts/AuthContext";
import { DateInput } from "@/components/ui/date-input";
import { fmtIstDateTime, fmtIstIso } from "@/lib/istTime";

import { isSuperAdminRole } from "@/contexts/auth.utils";
type DetailTab = "overview" | "blueprint" | "photos" | "attendance" | "checkpoints" | "daily-log" | "comments" | "history";

function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
function diffDays(startStr: string, endStr: string): number | null {
  const s = new Date(`${startStr}T00:00:00`);
  const e = new Date(`${endStr}T00:00:00`);
  const diff = Math.round((e.getTime() - s.getTime()) / 86400000);
  return diff >= 0 ? diff : null;
}

const TAG_META: Record<PhotoPhase, { label: string; icon: LucideIcon; color: string }> = {
  before: { label: "Before", icon: Clock, color: "#f59e0b" },
  after: { label: "After", icon: CheckCircle2, color: "#22c55e" },
};
const TAG_ORDER: PhotoPhase[] = ["before", "after"];

// Shared between the carry-forward upload call and PhotoThumb's badge check
// below — a Before photo tagged with exactly this note is one the system
// cloned automatically from the previous After, not one the field engineer
// actually took, and the gallery should say so visibly rather than only in
// the lightbox's fine print.
const CARRIED_FORWARD_NOTE = "Carried forward from previous After";

function fmtDateTime(iso: string | null) {
  if (!iso) return "—";
  return fmtIstDateTime(iso);
}

// Best-effort — geolocation is a nice-to-have on a photo, never a blocker
// for the capture itself. Callers get "" on denial/timeout/unsupported.
function getGeoTag(): Promise<string> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve("");
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(`GPS: ${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`),
      () => resolve(""),
      { timeout: 4000, maximumAge: 60_000 },
    );
  });
}

// ── Photos tab ───────────────────────────────────────────────────────────

function PhotoThumb({
  rungId,
  photo,
  onOpen,
  onDeleted,
}: {
  rungId: number;
  photo: ActivityPhotoMeta;
  onOpen: () => void;
  onDeleted: () => void;
}) {
  const { data } = useQuery({
    queryKey: ["activity-photo", rungId, photo.id],
    queryFn: () => getActivityPhoto(rungId, photo.id),
    staleTime: 5 * 60_000,
  });
  const [deleting, setDeleting] = useState(false);
  const carriedForward = photo.phase === "before" && photo.note === CARRIED_FORWARD_NOTE;
  // Same rule as the server: Delete on Reporting or Work Done.
  const canDeleteReporting = usePageRights("civilworkdpr-activity-reporting").canDelete;
  const canDeleteWorkDone = usePageRights("civilworkdpr-work-done").canDelete;
  const canDelete = canDeleteReporting || canDeleteWorkDone;

  const handleDelete = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm("Delete this photo?")) return;
    setDeleting(true);
    try {
      await deleteActivityPhoto(rungId, photo.id);
      onDeleted();
    } catch (err: any) {
      toast.error(err.message || "Couldn't delete photo");
      setDeleting(false);
    }
  };

  return (
    <div className="relative group w-20 h-20 shrink-0">
      <button
        type="button"
        onClick={onOpen}
        title={photo.fileName}
        className="w-full h-full rounded-lg border border-border overflow-hidden bg-muted/30 shadow-sm hover:shadow-md hover:-translate-y-0.5 hover:border-foreground/30 transition-all"
      >
        {data ? (
          <img src={`data:${data.mimeType};base64,${data.dataBase64}`} alt={photo.fileName} className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <Loader2 size={14} className="animate-spin text-muted-foreground" />
          </div>
        )}
      </button>
      {carriedForward && (
        <div
          title={CARRIED_FORWARD_NOTE}
          className="absolute bottom-1 left-1 w-4 h-4 rounded-full bg-black/70 text-amber-400 flex items-center justify-center"
        >
          <RotateCcw size={9} />
        </div>
      )}
      {canDelete && <button
        type="button"
        onClick={handleDelete}
        disabled={deleting}
        title="Delete photo"
        className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/70 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity disabled:opacity-50"
      >
        {deleting ? <Loader2 size={10} className="animate-spin" /> : <X size={10} />}
      </button>}
    </div>
  );
}

function PhotoLightbox({ rungId, photo, onClose }: { rungId: number; photo: ActivityPhotoMeta; onClose: () => void }) {
  useOverlayBackClose(onClose);
  const { data, isLoading } = useQuery({
    queryKey: ["activity-photo", rungId, photo.id],
    queryFn: () => getActivityPhoto(rungId, photo.id),
    staleTime: 5 * 60_000,
  });
  const meta = TAG_META[photo.phase];
  const Icon = meta.icon;

  return createPortal(
    <div className="fixed inset-0 z-[90] bg-black/90 flex items-center justify-center p-6" onClick={onClose}>
      <button onClick={onClose} className="absolute top-4 right-4 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition-colors">
        <X size={18} />
      </button>
      <div className="max-w-4xl max-h-full flex flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
        {isLoading || !data ? (
          <div className="w-[60vw] max-w-md aspect-video flex items-center justify-center">
            <Loader2 size={28} className="animate-spin text-white/60" />
          </div>
        ) : (
          <img src={`data:${data.mimeType};base64,${data.dataBase64}`} alt={photo.fileName} className="max-w-full max-h-[75vh] rounded-xl shadow-2xl object-contain" />
        )}
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-white/70">
          <span className="flex items-center gap-1.5 font-semibold text-white">
            <Icon size={12} /> {meta.label}
          </span>
          <span>{fmtDateTime(photo.capturedAt)}</span>
          {photo.capturedBy && <span>· {photo.capturedBy}</span>}
          {photo.note && (
            <span className="flex items-center gap-1">
              <MapPin size={11} /> {photo.note}
            </span>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PhotosTab({ rungId }: { rungId: number }) {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["activity-photos", rungId],
    queryFn: () => getActivityPhotos(rungId),
  });
  const [activeTag, setActiveTag] = useState<PhotoPhase>("after");
  const [lightboxPhoto, setLightboxPhoto] = useState<ActivityPhotoMeta | null>(null);
  const [uploading, setUploading] = useState(false);
  const camera = useCameraCapture();

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["activity-photos", rungId] });

  // Day 1's After photos become day 2's Before. Done on the server (one INSERT…SELECT,
  // idempotent) the moment the tab opens — and again right before a new photo is taken —
  // so it never depends on someone having shot an After first or on the browser
  // downloading and re-uploading each image.
  const carryForward = async () => {
    try {
      const { carried } = await carryForwardPhotos(rungId);
      if (carried > 0) refresh();
    } catch {
      // Best-effort — a failed carry-forward should never block the Photos tab or a new capture.
    }
  };
  useEffect(() => {
    void carryForward();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rungId]);

  const addPhoto = async (blob: Blob) => {
    setUploading(true);
    try {
      await carryForward();
      const note = await getGeoTag();
      const file = new File([blob], `${activeTag}-${Date.now()}.jpg`, { type: blob.type || "image/jpeg" });
      await uploadActivityPhoto(rungId, activeTag, file, note || undefined);
      // Upload had no success feedback at all before this — only a failure
      // toast existed, so a working upload and a silently-swallowed one
      // looked identical to the user (nothing visibly happens either way).
      toast.success(`${TAG_META[activeTag].label} photo saved.`);
      refresh();
    } catch (err: any) {
      toast.error(err.message || "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const handleShutter = async () => {
    // Field photos are downscaled before upload: a full-resolution frame is
    // several MB, and the server stores it as base64 text in the database, so
    // size here is what decides how slow a crowd of simultaneous uploads gets.
    const blob = await camera.capture({ maxDimension: 1600, quality: 0.8 });
    if (blob) await addPhoto(blob);
  };

  const openCamera = async () => {
    const ok = await camera.start();
    if (!ok) {
      // This used to also fire fileInputRef.current?.click() right here as
      // a fallback — but by the time an awaited getUserMedia() call settles,
      // the click that triggered this handler is no longer "fresh" user
      // activation. Safari in particular silently refuses to open the file
      // picker from a .click() that happens after an await, so the fallback
      // looked exactly like "neither button does anything": the toast below
      // fired, but no picker ever appeared.
      toast.error(CAMERA_ERROR_TEXT[camera.error ?? "other"]);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Tag picker — applies to whatever gets captured next. */}
      <div className="flex items-center gap-3 flex-wrap">
        <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">File the next photo under</span>
        <div className="seg">
          {TAG_ORDER.map((tag) => {
            const meta = TAG_META[tag];
            const active = activeTag === tag;
            return (
              <button key={tag} type="button" onClick={() => setActiveTag(tag)} aria-pressed={active} className={active ? "on" : undefined}>
                {meta.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Camera panel */}
      <div className="overflow-hidden" style={{ border: "1px dashed hsl(var(--foreground) / 0.5)" }}>
        {camera.isActive ? (
          <div className="relative bg-black">
            <video ref={camera.videoRef} playsInline muted className="w-full max-h-72 object-contain" />
            <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-3 p-3 bg-gradient-to-t from-black/70 to-transparent">
              <button
                type="button"
                onClick={handleShutter}
                disabled={uploading}
                className="w-14 h-14 rounded-full bg-white border-4 border-white/40 hover:border-white/70 transition-colors disabled:opacity-50 flex items-center justify-center"
                title="Capture"
              >
                {uploading && <Loader2 size={18} className="animate-spin text-black" />}
              </button>
              <button type="button" onClick={camera.stop} className="absolute right-3 top-3 w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white">
                <X size={14} />
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 py-8">
            <button
              type="button"
              onClick={openCamera}
              className="inline-flex items-center gap-1.5 h-9 px-4 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] bg-foreground text-card border border-foreground"
            >
              <CameraIcon size={13} /> Open camera
            </button>
            <p className="text-[0.6875rem] text-muted-foreground">The photo will be filed under {TAG_META[activeTag].label.toLowerCase()}.</p>
          </div>
        )}
      </div>

      {/* Gallery, grouped by tag */}
      {isLoading ? (
        <div className="flex items-center justify-center py-10">
          <Loader2 size={18} className="animate-spin text-muted-foreground" />
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
          {TAG_ORDER.map((tag) => {
            const meta = TAG_META[tag];
            const photos = data?.[tag] ?? [];
            const carriedCount = photos.filter((p) => p.note === CARRIED_FORWARD_NOTE).length;
            return (
              <div key={tag}>
                <p className="flex items-baseline gap-2 font-heading text-[0.625rem] font-bold uppercase tracking-[0.14em] text-foreground pb-2 mb-2.5" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
                  {meta.label}
                  <span className="font-semibold tabular-nums text-muted-foreground">{photos.length}</span>
                  {carriedCount > 0 && (
                    <span className="normal-case tracking-normal font-body font-normal text-muted-foreground flex items-center gap-0.5 ml-0.5">
                      (<RotateCcw size={9} /> {carriedCount} carried forward)
                    </span>
                  )}
                </p>
                {photos.length === 0 ? (
                  <p className="text-[0.6875rem] text-muted-foreground/70 flex items-center gap-1">
                    <ImageOff size={11} /> None yet
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {photos.map((p) => (
                      <PhotoThumb key={p.id} rungId={rungId} photo={p} onOpen={() => setLightboxPhoto(p)} onDeleted={refresh} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {lightboxPhoto && <PhotoLightbox rungId={rungId} photo={lightboxPhoto} onClose={() => setLightboxPhoto(null)} />}
    </div>
  );
}

// ── Blueprint tab ────────────────────────────────────────────────────────

// The drawings covering the room (Setup › Layout Drawings, closest first), a Mark up button for people who can edit
// Reporting or Work Done, and the activity's markup revisions.
function BlueprintTab({ rungId, roomId, roomLabel }: { rungId: number; roomId: number; roomLabel: string }) {
  const reportingRights = usePageRights("civilworkdpr-activity-reporting");
  const workDoneRights = usePageRights("civilworkdpr-work-done");
  const canMarkup = reportingRights.canEdit || workDoneRights.canEdit;
  const [editorOpen, setEditorOpen] = useState(false);
  // The drawing shown below the list: the room's top one, or the one picked in the list.
  const [pickedId, setPickedId] = useState<number | null>(null);
  const { data: stack = [] } = useQuery({ queryKey: ["room-layouts", roomId], queryFn: () => getRoomLayouts(roomId), staleTime: 60_000 });
  const shownId = stack.some((d) => d.id === pickedId) ? pickedId : stack[0]?.id ?? null;
  const drawings = (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Layout drawings</p>
        {canMarkup && (
          <button
            type="button"
            onClick={() => setEditorOpen(true)}
            className="h-8 px-3 inline-flex items-center gap-1.5 border border-foreground text-foreground font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] hover:bg-muted transition-colors"
          >
            <PenSquare size={12} /> Mark up
          </button>
        )}
      </div>
      <RoomLayoutStack roomId={roomId} selectedId={shownId} onSelect={stack.length > 1 ? (d) => setPickedId(d.id) : undefined} />
      {shownId != null && <LayoutDrawingViewer key={shownId} id={shownId} />}
      {editorOpen && (
        <BlueprintAnnotationEditor rungId={rungId} roomId={roomId} roomLabel={roomLabel} editableContext="allocation" onClose={() => setEditorOpen(false)} />
      )}
    </div>
  );
  return (
    <div className="flex flex-col gap-5">
      {drawings}
      <BlueprintHistory rungId={rungId} roomId={roomId} />
    </div>
  );
}

function BlueprintHistory({ rungId, roomId }: { rungId: number; roomId: number }) {
  const { data: history, isLoading } = useQuery({
    queryKey: ["blueprint-annotation-history", rungId, roomId],
    queryFn: () => getBlueprintAnnotationHistory(rungId, roomId, "allocation"),
  });
  const [revIndex, setRevIndex] = useState(0);
  const [zoom, setZoom] = useState(1);

  // Resets to the latest revision whenever a (different) blueprint's
  // history loads — never leaves the scrubber stuck mid-history from a
  // previously opened activity.
  useEffect(() => {
    if (history && history.length > 0) setRevIndex(history.length - 1);
  }, [history]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 size={20} className="animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!history || history.length === 0) {
    return (
      <div className="flex items-center gap-2 py-2">
        <ImageOff size={16} className="text-muted-foreground" />
        <p className="text-sm text-muted-foreground">No markup saved for this activity yet.</p>
      </div>
    );
  }

  const rev = history[revIndex];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setRevIndex((i) => Math.max(0, i - 1))}
            disabled={revIndex === 0}
            className="w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-30"
          >
            <ChevronLeft size={13} />
          </button>
          <span className="text-xs font-heading font-semibold text-foreground px-1.5">
            Rev {rev.version} <span className="text-muted-foreground font-normal">of {history.length}</span>
          </span>
          <button
            type="button"
            onClick={() => setRevIndex((i) => Math.min(history.length - 1, i + 1))}
            disabled={revIndex === history.length - 1}
            className="w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-30"
          >
            <ChevronRight size={13} />
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, z - 0.5))}
            disabled={zoom <= 1}
            className="w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-30"
          >
            <ZoomOut size={13} />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3, z + 0.5))}
            disabled={zoom >= 3}
            className="w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-30"
          >
            <ZoomIn size={13} />
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-border bg-muted/10 overflow-auto max-h-[52vh]">
        {rev.thumbnailBase64 ? (
          <img
            src={`data:image/png;base64,${rev.thumbnailBase64}`}
            alt={`Blueprint revision ${rev.version}`}
            style={{ transform: `scale(${zoom})`, transformOrigin: "top left" }}
            className="pointer-events-none block max-w-none" // keeps Edge's Visual Search button off it
          />
        ) : (
          <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">No preview for this revision.</div>
        )}
      </div>

      <p className="text-[0.6875rem] text-muted-foreground text-center">
        {rev.updatedBy ? `${rev.updatedBy} · ` : ""}
        {fmtDateTime(rev.updatedAt)}
      </p>
    </div>
  );
}

// ── Attendance tab ───────────────────────────────────────────────────────
// Same activity-scoped roster + day-wise attendance as the standalone
// Worker Attendance page (src/pages/civilworkdpr/WorkerAttendance.tsx),
// just pinned to this rung — the natural place to check "who worked on
// this activity" alongside its Overview/Photos.
// Stable fallback while the attendance query has no data yet (loading or
// failed): a fresh `[]` default every render made the status-sync effect
// below (deps: [attendanceRows]) setState on every render, looping forever.
const NO_ATTENDANCE_ROWS: never[] = [];

function AttendanceTab({ rungId }: { rungId: number }) {
  const queryClient = useQueryClient();
  const [date, setDate] = useState(todayIso());
  const [addWorkerOpen, setAddWorkerOpen] = useState(false);
  const [statusByWorker, setStatusByWorker] = useState<Record<number, AttendanceStatus>>({});
  const [saving, setSaving] = useState(false);

  const { data: attendanceRows = NO_ATTENDANCE_ROWS, isFetching } = useQuery({
    queryKey: ["workerAttendanceAttendance", rungId, date],
    queryFn: () => getAttendance(rungId, date),
    staleTime: 10 * 1000,
  });

  useEffect(() => {
    const next: Record<number, AttendanceStatus> = {};
    for (const row of attendanceRows) next[row.workerId] = row.status ?? "P";
    setStatusByWorker(next);
  }, [attendanceRows]);

  const existingWorkerIds = useMemo(() => new Set(attendanceRows.map((r) => r.workerId)), [attendanceRows]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["workerAttendanceAttendance", rungId, date] });

  const handleRemoveWorker = async (workerId: number) => {
    try {
      await removeFromRoster(rungId, workerId);
      toast.success("Worker removed from this activity");
      refresh();
    } catch (err: any) {
      toast.error(err.message || "Couldn't remove the worker.");
    }
  };

  const handleSave = async () => {
    const entries = attendanceRows.map((r) => ({ workerId: r.workerId, status: statusByWorker[r.workerId] ?? "P" }));
    if (!entries.length) return;
    setSaving(true);
    try {
      await saveAttendance({ rungId, date, entries });
      toast.success("Attendance saved");
      refresh();
    } catch (err: any) {
      toast.error(err.message || "Couldn't save the attendance.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <label className="flex items-center gap-1.5 text-xs font-heading font-semibold uppercase tracking-wide text-muted-foreground">
          <CalendarDays size={12} /> Date
        </label>
        <DateInput value={date} onChange={(e) => setDate(e.target.value)} className={`${inputCls} w-auto`} />
      </div>

      {isFetching ? (
        <div className="flex items-center justify-center py-10 text-muted-foreground gap-2">
          <Loader2 size={16} className="animate-spin" /> Loading attendance…
        </div>
      ) : attendanceRows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center text-muted-foreground">
          <Users2 size={22} className="mx-auto opacity-30 mb-2" />
          <p className="text-sm">No workers on this activity yet.</p>
        </div>
      ) : (
        <div className="rounded-xl border border-border divide-y divide-border/60 overflow-hidden">
          {attendanceRows.map((row) => {
            const status = statusByWorker[row.workerId] ?? "P";
            return (
              <div key={row.workerId} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm text-foreground truncate">{row.workerName}</p>
                  <p className="text-[0.625rem] text-muted-foreground truncate">{row.contractorName || row.skillType}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <select
                    value={status}
                    onChange={(e) => setStatusByWorker((prev) => ({ ...prev, [row.workerId]: e.target.value as AttendanceStatus }))}
                    className={`text-xs font-medium px-2.5 py-1.5 rounded-lg border ${STATUS_CLS[status]} focus:outline-none`}
                  >
                    {(Object.keys(STATUS_LABEL) as AttendanceStatus[]).map((s) => (
                      <option key={s} value={s}>{STATUS_LABEL[s]}</option>
                    ))}
                  </select>
                  <button
                    onClick={() => handleRemoveWorker(row.workerId)}
                    title="Remove from activity"
                    className="p-1.5 text-muted-foreground hover:text-destructive"
                  >
                    <UserX size={13} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <button
          onClick={() => setAddWorkerOpen(true)}
          className="flex items-center gap-1.5 text-sm text-foreground hover:text-foreground font-medium"
        >
          <Plus size={14} /> Add Worker
        </button>
        <button
          onClick={handleSave}
          disabled={saving || attendanceRows.length === 0}
          className="flex items-center gap-2 px-4 py-2 bg-foreground text-card text-sm font-medium disabled:opacity-40"
        >
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          Save Attendance
        </button>
      </div>

      <AddWorkerDialog
        open={addWorkerOpen}
        onOpenChange={setAddWorkerOpen}
        rungId={rungId}
        existingWorkerIds={existingWorkerIds}
        onAdded={refresh}
      />
    </div>
  );
}

// ── Checkpoints tab ──────────────────────────────────────────────────────
// The interactive checklist — checking off happens HERE, in Reporting, not
// in Work Allocation (RungAssignmentModal, which now only shows these
// read-only). What's on the list is configured in Activity Master and
// auto-seeded onto this rung's assignment the first time it's fetched (see
// dependencyActivityAssignment.js's GET /:rungId); nothing is added or
// removed from this tab.
function CheckpointsTab({ rungId }: { rungId: number }) {
  const queryClient = useQueryClient();
  const [checkpoints, setCheckpoints] = useState<AssignmentCheckpoint[]>([]);
  const [saving, setSaving] = useState<number | null>(null);

  const { data: detail, isLoading } = useQuery({
    queryKey: ["dependency-activity-assignment", rungId],
    queryFn: () => getRungAssignment(rungId),
  });

  useEffect(() => {
    setCheckpoints(detail?.assignment?.checkpoints || []);
  }, [detail]);

  const startDate = detail?.assignment?.startDate ? detail.assignment.startDate.slice(0, 10) : "";

  // Same rule the server enforces on save (dependencyActivityAssignment.js
  // POST /:rungId) — caught here first for an immediate, specific reason
  // instead of a save-time rejection.
  const checkpointGate = (cp: AssignmentCheckpoint): { locked: boolean; daysLeft: number | null } => {
    if (cp.isChecked || cp.minWaitDays == null || cp.minWaitDays <= 0) return { locked: false, daysLeft: null };
    if (!startDate) return { locked: true, daysLeft: null };
    const eligibleDate = addDays(startDate, cp.minWaitDays);
    const todayStr = new Date().toISOString().slice(0, 10);
    if (todayStr >= eligibleDate) return { locked: false, daysLeft: null };
    return { locked: true, daysLeft: diffDays(todayStr, eligibleDate) };
  };

  const toggleCheckpoint = async (index: number) => {
    if (!detail?.assignment) return;
    const cp = checkpoints[index];
    if (!cp.isChecked) {
      const gate = checkpointGate(cp);
      if (gate.locked) {
        toast.error(
          startDate
            ? `"${cp.fieldName}" needs ${cp.minWaitDays} day(s) after the start date — ${gate.daysLeft ?? cp.minWaitDays} day(s) left.`
            : `"${cp.fieldName}" needs a Start Date set (in Work Allocation) before it can be checked off.`,
        );
        return;
      }
    }
    const next = checkpoints.map((c, i) => (i === index ? { ...c, isChecked: !c.isChecked } : c));
    setCheckpoints(next);
    setSaving(index);
    try {
      const a = detail.assignment;
      await saveRungAssignment(rungId, {
        engineerIds: a.engineerIds,
        qcUserIds: a.qcUserIds,
        approvalLevels: a.approvalLevels,
        startDate: a.startDate,
        days: a.days,
        endDate: a.endDate,
        labourSource: a.labourSource,
        materialSource: a.materialSource,
        labourContractorId: a.labourContractorId,
        materialContractorId: a.materialContractorId,
        description: a.description,
        remarks: a.remarks,
        materials: a.materials,
        checkpoints: next,
      });
      await queryClient.invalidateQueries({ queryKey: ["dependency-activity-assignment", rungId] });
    } catch (err: any) {
      setCheckpoints(checkpoints); // revert the optimistic toggle
      toast.error(err.message || "Couldn't save the checkpoint.");
    } finally {
      setSaving(null);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-10 text-muted-foreground gap-2">
        <Loader2 size={16} className="animate-spin" /> Loading checkpoints…
      </div>
    );
  }

  if (checkpoints.length === 0) {
    return (
      <p className="text-sm text-muted-foreground italic text-center py-10">
        No checkpoints tagged to this activity — add them in Activity Master.
      </p>
    );
  }

  return (
    <div className="space-y-0">
      {checkpoints.map((cp, i) => {
        const gate = checkpointGate(cp);
        return (
          <div key={`${cp.checkpointId ?? "custom"}-${i}`} className="flex items-start gap-3">
            <div className="flex flex-col items-center shrink-0">
              <button
                type="button"
                onClick={() => toggleCheckpoint(i)}
                disabled={saving === i}
                className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors disabled:opacity-50 ${
                  cp.needsRework ? "cp-rework-blink " : ""
                }${
                  cp.isChecked
                    ? "bg-foreground border-foreground text-card"
                    : gate.locked
                      ? "bg-background border-foreground text-transparent"
                      : "bg-background border-border text-transparent hover:border-foreground"
                }`}
                title={cp.isChecked ? "Mark incomplete" : gate.locked ? "Not eligible yet" : "Mark complete"}
              >
                {saving === i ? <Loader2 size={10} className="animate-spin text-muted-foreground" /> : <Check size={11} strokeWidth={3} />}
              </button>
              {i < checkpoints.length - 1 && (
                <div className={`w-0.5 flex-1 min-h-[18px] ${cp.isChecked ? "bg-foreground" : "bg-border"}`} />
              )}
            </div>
            <div className="flex-1 min-w-0 pb-3 pt-0.5">
              <span className={`text-sm flex items-center gap-1.5 flex-wrap ${cp.isChecked ? "text-foreground" : "text-foreground/90"}`}>
                {cp.fieldName}
                {cp.needsRework && (
                  <span className="cp-rework-blink inline-flex items-center gap-1 text-[0.625rem] font-semibold text-foreground bg-primary/10 border border-foreground px-1.5 py-0.5 rounded-full">
                    <RotateCcw size={9} /> Redo — rated Poor
                  </span>
                )}
                {cp.isDaily && (
                  <span className="inline-flex items-center gap-1 text-[0.625rem] font-medium text-foreground bg-primary/10 px-1.5 py-0.5 rounded-full">
                    <CalendarDays size={9} /> Daily
                  </span>
                )}
                {gate.locked && (
                  <span className="inline-flex items-center gap-1 text-[0.625rem] font-medium text-foreground bg-primary/10 px-1.5 py-0.5 rounded-full">
                    <Timer size={9} /> {gate.daysLeft != null ? `${gate.daysLeft}d left` : `${cp.minWaitDays}d wait`}
                  </span>
                )}
              </span>
              {cp.isDaily && <CheckpointDailyUpdates checkpointId={cp.id} startDate={startDate || undefined} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── Overview tab ─────────────────────────────────────────────────────────

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground mb-0.5">{label}</p>
      <div className="text-sm text-foreground">{children}</div>
    </div>
  );
}

// "Developer" or "Contractor" on its own says nothing — show whose labour / material it is.
function SourceValue({ source, name }: { source: string | null; name?: string | null }) {
  if (!source) return <>—</>;
  const kind = source.charAt(0) + source.slice(1).toLowerCase();
  return name ? (
    <span className="flex flex-col">
      <span className="text-foreground">{name}</span>
      <span className="text-[0.625rem] uppercase tracking-wide text-muted-foreground">{kind}</span>
    </span>
  ) : (
    <>{kind}</>
  );
}

function OverviewTab({ row }: { row: ReportedAssignment }) {
  const queryClient = useQueryClient();
  const canTag = usePageRights("civilworkdpr-activity-reporting").canEdit;
  // Tag: pick one from the DPR Tag Master or type a new one — a new tag is saved to the Master on Save.
  const [tag, setTag] = useState(row.tagName ?? "");
  useEffect(() => setTag(row.tagName ?? ""), [row.tagName, row.rungId]);
  const tagMutation = useMutation({
    mutationFn: (name: string) => setActivityTag(row.rungId, name),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-activity-reporting"] });
      queryClient.invalidateQueries({ queryKey: ["dpr-tags"] });
      toast.success(tag.trim() ? "Tag saved." : "Tag cleared.");
    },
    onError: (err: any) => toast.error(err?.message || "Couldn't save the tag."),
  });
  // Each remark is a new entry, so a second (third…) one the same day is just another "Add".
  const [remarks, setRemarks] = useState("");
  const { data: progressLog = [] } = useQuery({
    queryKey: ["activity-progress-log", row.rungId],
    queryFn: () => getProgressLog(row.rungId),
  });
  const remarkHistory = progressLog.filter((e) => !!e.remarks).slice(0, 8);
  const remarksMutation = useMutation({
    mutationFn: (next: string) => updateAssignmentDetail(row.rungId, { remarks: next.trim(), append: true }),
    onSuccess: () => {
      setRemarks("");
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-activity-reporting"] });
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-work-done-saved-flow"] });
      queryClient.invalidateQueries({ queryKey: ["activity-progress-log", row.rungId] });
      queryClient.invalidateQueries({ queryKey: ["activity-daily-log", row.rungId] });
      toast.success("Remark added");
    },
    onError: (err: any) => toast.error(err?.message || "Couldn't save the remarks."),
  });

  return (
    <div className="flex flex-col gap-5">
      {/* Auto Name — flat, room and activity, derived from the dependency; read-only */}
      <div>
        <p className="flex items-center gap-1.5 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground mb-1">
          <Link2 size={11} /> Auto Name
        </p>
        <p className="rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-sm text-foreground select-text">
          {dependencyAutoName({ flatName: row.flatName, alias: row.alias, roomName: row.roomName, storey: row.storey, activityName: row.activityName }) || "—"}
        </p>
      </div>
      {/* Tag */}
      <div>
        <p className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground mb-1">Tag</p>
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <TagCombobox value={tag} onChange={setTag} disabled={!canTag} placeholder="Search or type a new tag…" />
          </div>
          {canTag && (
            <button
              type="button"
              disabled={tagMutation.isPending || tag.trim() === (row.tagName ?? "")}
              onClick={() => tagMutation.mutate(tag.trim())}
              className="shrink-0 px-3 py-2.5 rounded-lg text-xs font-semibold bg-foreground text-card hover:opacity-90 disabled:opacity-40 transition-opacity"
            >
              {tagMutation.isPending ? "Saving…" : "Save tag"}
            </button>
          )}
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <Field label="Engineer">
          <span className="flex items-center gap-1.5">
            <UserRound size={13} className="text-muted-foreground" />
            {row.engineerNames || <span className="italic text-muted-foreground">No engineer</span>}
          </span>
        </Field>
        <Field label="Start Date">
          <span className="flex items-center gap-1.5">
            <CalendarDays size={13} className="text-muted-foreground" />
            {row.startDate ? new Date(row.startDate).toLocaleDateString("en-IN") : "—"}
          </span>
          {(() => {
            const delay = startDelayInfo(row.startDate, row.firstReportedAt);
            if (!delay) return null;
            return (
              <span
                className={`mt-1 inline-flex items-center px-1.5 py-0.5 rounded-full text-[0.625rem] font-medium ${
                  delay.tone === "on-time"
                    ? "bg-primary/10 text-foreground"
                    : "bg-primary/10 text-foreground"
                }`}
              >
                {delay.label}
              </span>
            );
          })()}
        </Field>
        <Field label="End Date">{row.endDate ? new Date(row.endDate).toLocaleDateString("en-IN") : "—"}</Field>
        <Field label="Days">
          {row.days ?? "—"}
          <TimelineHint status={row.status} startDate={row.startDate} days={row.days} endDate={row.endDate} className="mt-1" />
        </Field>
        <Field label="Labour Source"><SourceValue source={row.labourSource} name={row.labourSourceName} /></Field>
        <Field label="Material Source"><SourceValue source={row.materialSource} name={row.materialSourceName} /></Field>
      </div>

      {row.description && <Field label="Description">{row.description}</Field>}

      <Field label={`Materials · ${row.materials.length}`}>
        {row.materials.length === 0 ? (
          <span className="text-muted-foreground text-xs">None linked</span>
        ) : (
          <div className="flex flex-col gap-1 mt-1">
            {row.materials.map((m, i) => (
              <span key={i} className="flex items-center gap-1.5 text-xs">
                <Package size={11} className="text-muted-foreground shrink-0" />
                {m.name}
                <span className="text-muted-foreground">
                  · {m.quantity}
                  {m.uom ? ` ${m.uom}` : ""}
                </span>
              </span>
            ))}
          </div>
        )}
      </Field>

      <div>
        <p className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground mb-1">Remarks</p>
        <textarea
          value={remarks}
          onChange={(e) => setRemarks(e.target.value)}
          rows={3}
          placeholder="Add a note about this activity…"
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:border-foreground resize-none"
        />
        <div className="flex items-center justify-end gap-2 mt-1.5">
          {remarksMutation.isPending && <Loader2 size={11} className="animate-spin text-muted-foreground" />}
          <button
            type="button"
            onClick={() => remarksMutation.mutate(remarks)}
            disabled={!remarks.trim() || remarksMutation.isPending}
            className="flex items-center gap-1.5 px-3 py-1 bg-foreground text-card text-[0.6875rem] font-heading font-semibold disabled:opacity-50 transition-colors"
          >
            <Save size={11} /> Add remark
          </button>
        </div>
        {remarkHistory.length > 0 && (
          <div className="mt-2 rounded-lg border border-border bg-background/60 divide-y divide-border/60 max-h-44 overflow-y-auto">
            {remarkHistory.map((e) => (
              <div key={e.id} className="px-3 py-1.5 text-[0.6875rem]">
                <p className="text-foreground/90 whitespace-pre-wrap break-words">{e.remarks}</p>
                <p className="text-muted-foreground/80 truncate">
                  {e.loggedBy || "—"} ·{" "}
                  {fmtIstDateTime(e.loggedAt, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Progress bar ─────────────────────────────────────────────────────────
// Docked below the tabbed content, inside the modal — a draggable
// percent-done bar. Dragging only moves the thumb visually now; nothing
// reaches the server until the engineer explicitly clicks Save, which also
// logs the change (who, when, from/to %) to the history list right below
// the bar — every past save is visible there, newest first. Two rules,
// both enforced here AND server-side (dependencyActivityAssignment.js's
// PATCH /:rungId/status — never trust the client alone for either):
//  - One-way ratchet: it can only move forward. Dragging to 45% means the
//    bar can go on to 50 but never back down to 40 — the track itself is
//    clamped so the thumb physically can't be pulled below the last saved
//    value, not just rejected on release.
//  - Locked once Completed: reaching 100% bundles status: "COMPLETED" into
//    the same Save request (what sends the activity to Quality Check), and
//    from then on the whole bar is frozen — no more dragging at all,
//    forward or back. A mistaken 100% now goes through QC sending it back
//    for rework (a fresh attempt), not a drag on this same bar.
function ProgressDragBar({ row }: { row: ReportedAssignment }) {
  const queryClient = useQueryClient();
  const trackRef = useRef<HTMLDivElement>(null);
  const saved = row.progressPercent ?? 0;
  const locked = row.status === "COMPLETED";
  const [percent, setPercent] = useState(saved);
  const [dragging, setDragging] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const dirty = percent !== saved;

  useEffect(() => {
    if (!dragging) setPercent(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.rungId, saved]);

  const { data: log = [], isLoading: logLoading } = useQuery({
    queryKey: ["activity-progress-log", row.rungId],
    queryFn: () => getProgressLog(row.rungId),
    enabled: showLog,
  });

  const mutation = useMutation({
    mutationFn: (patch: { progressPercent: number; status?: AssignmentStatus }) =>
      updateAssignmentDetail(row.rungId, patch),
    onSuccess: (_res, patch) => {
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-activity-reporting"] });
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-work-done-saved-flow"] });
      queryClient.invalidateQueries({ queryKey: ["qc-queue"] });
      queryClient.invalidateQueries({ queryKey: ["activity-progress-log", row.rungId] });
      if (patch.status === "COMPLETED") toast.success("Activity completed — sent to Quality Check.");
      else toast.success("Progress saved");
    },
    onError: (err: any) => {
      toast.error(err?.message || "Couldn't save the progress.");
      setPercent(saved);
    },
  });

  // Clamped to [saved, 100] — the floor is the last saved value (the
  // ratchet), never 0, so the drag itself can't go backward.
  const percentFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return percent;
    const rect = el.getBoundingClientRect();
    const ratio = (clientX - rect.left) / rect.width;
    return Math.max(saved, Math.min(100, Math.round(ratio * 100)));
  };

  const commit = (next: number) => {
    if (next === saved) return;
    const patch: { progressPercent: number; status?: AssignmentStatus } = { progressPercent: next };
    if (next === 100 && row.status !== "COMPLETED") patch.status = "COMPLETED";
    mutation.mutate(patch);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (locked) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    setPercent(percentFromClientX(e.clientX));
  };
  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || locked) return;
    setPercent(percentFromClientX(e.clientX));
  };
  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || locked) return;
    setDragging(false);
    setPercent(percentFromClientX(e.clientX));
  };

  return (
    <div className="px-4 py-3 border-t border-border shrink-0 bg-muted/10">
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-[0.625rem] font-heading font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
          <TrendingUp size={11} /> Work Done
          {locked && <Lock size={10} className="text-muted-foreground/70" />}
        </span>
        <span className="text-xs font-heading font-bold text-foreground tabular-nums flex items-center gap-1">
          {mutation.isPending && <Loader2 size={10} className="animate-spin text-muted-foreground" />}
          {percent}%
        </span>
      </div>
      <div
        ref={trackRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        title={locked ? "Locked — this activity is Completed" : undefined}
        className={`relative h-3 rounded-full bg-muted touch-none select-none ${locked ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`}
      >
        <div
          className="absolute inset-y-0 left-0 bg-foreground"
          style={{ width: `${percent}%`, transition: dragging ? "none" : "width 150ms ease-out" }}
        />
        <div
          className="absolute top-1/2 w-4 h-4 rounded-full bg-card border-2 border-foreground -translate-y-1/2 -translate-x-1/2"
          style={{ left: `${percent}%`, transition: dragging ? "none" : "left 150ms ease-out" }}
        />
      </div>

      {/* Milestone shortcuts: set the bar to a fixed figure, then Save as usual. Below the saved value they're off
          (the bar never goes backward). */}
      {!locked && (
        <div className="flex flex-wrap justify-end gap-1.5 mt-2.5">
          {[5, 10, 25, 50, 100].map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setPercent(m)}
              disabled={m < saved || mutation.isPending}
              className={`h-7 px-2.5 rounded border text-[0.6875rem] font-heading font-semibold tabular-nums transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                percent === m ? "bg-foreground text-card border-foreground" : "bg-card text-foreground border-border hover:bg-muted"
              }`}
            >
              {m}%
            </button>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between mt-2.5">
        <button
          type="button"
          onClick={() => setShowLog((v) => !v)}
          className="flex items-center gap-1 text-[0.625rem] font-medium text-muted-foreground hover:text-foreground transition-colors"
        >
          <History size={10} /> {showLog ? "Hide" : "Show"} update log
        </button>
        {!locked && dirty && (
          <button
            type="button"
            onClick={() => commit(percent)}
            disabled={mutation.isPending}
            className="flex items-center gap-1.5 px-3 py-1 bg-foreground text-card text-[0.6875rem] font-heading font-semibold disabled:opacity-60 transition-colors"
          >
            {mutation.isPending ? <Loader2 size={11} className="animate-spin" /> : <Save size={11} />}
            Save
          </button>
        )}
      </div>

      {showLog && (
        <div className="mt-2 rounded-lg border border-border bg-background/60 max-h-40 overflow-y-auto">
          {logLoading ? (
            <p className="text-[0.6875rem] text-muted-foreground text-center py-3">Loading…</p>
          ) : log.length === 0 ? (
            <p className="text-[0.6875rem] text-muted-foreground text-center py-3">No updates logged yet.</p>
          ) : (
            <div className="divide-y divide-border/60">
              {log.map((entry) => (
                <div key={entry.id} className="px-3 py-1.5 text-[0.6875rem]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {entry.fromProgressPercent != null && entry.toProgressPercent != null
                        ? `${entry.fromProgressPercent}% → ${entry.toProgressPercent}%`
                        : entry.remarks
                          ? "Remarks updated"
                          : "Updated"}
                    </span>
                    <span className="text-muted-foreground shrink-0">
                      {fmtIstDateTime(entry.loggedAt, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </div>
                  {entry.remarks && (
                    <p className="text-foreground/90 whitespace-pre-wrap break-words mt-0.5">{entry.remarks}</p>
                  )}
                  <p className="text-muted-foreground/80 truncate">{entry.loggedBy || "—"}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── History tab ──────────────────────────────────────────────────────────
// Every past attempt at this rung — only shown once there's more than one
// (a rework fork happened via QC or an Approval rejection). Read-only:
// this is the "keep the history of the reworked task" record, not
// something acted on here.
const REWORK_SOURCE_LABEL: Record<string, string> = { QC: "Quality Check", APPROVAL: "Approval" };
const RESTORE_SOURCE = "RESTORE";

function HistoryTab({ rungId }: { rungId: number }) {
  const { data: attempts = [], isLoading } = useQuery({
    queryKey: ["activity-attempts", rungId],
    queryFn: () => getAssignmentAttempts(rungId),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-10 text-muted-foreground gap-2">
        <Loader2 size={16} className="animate-spin" /> Loading history…
      </div>
    );
  }

  return (
    <div className="space-y-0">
      {attempts.map((a, i) => (
        <div key={a.assignmentId} className="flex items-start gap-3">
          <div className="flex flex-col items-center shrink-0">
            <div
              className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                a.isCurrent ? "bg-foreground border-foreground text-card" : "bg-background border-border text-transparent"
              }`}
            >
              {a.isCurrent && <Check size={11} strokeWidth={3} />}
            </div>
            {i < attempts.length - 1 && <div className="w-0.5 flex-1 min-h-[18px] bg-border" />}
          </div>
          <div className="flex-1 min-w-0 pb-4 pt-0.5">
            <span className="text-sm flex items-center gap-1.5 flex-wrap text-foreground font-medium">
              Attempt {a.attemptNo}
              {a.isCurrent && (
                <span className="inline-flex items-center gap-1 text-[0.625rem] font-medium text-foreground bg-primary/10 px-1.5 py-0.5 rounded-full">
                  Current
                </span>
              )}
              <span className="text-xs font-normal text-muted-foreground">
                · {ASSIGNMENT_STATUS_META[a.status]?.label ?? a.status}
              </span>
            </span>
            <p className="text-xs text-muted-foreground mt-0.5">
              {a.engineerNames || "No engineer"}
              {a.startDate ? ` · Started ${new Date(a.startDate).toLocaleDateString("en-IN")}` : ""}
            </p>
            {a.reworkReason && (
              <p className="text-xs mt-1.5 flex items-start gap-1.5 text-foreground">
                <RotateCcw size={11} className="shrink-0 mt-0.5" />
                <span>
                  {a.reworkSource === RESTORE_SOURCE
                    ? a.reworkReason
                    : <>Sent back for rework via {REWORK_SOURCE_LABEL[a.reworkSource || ""] || "unknown"}: {a.reworkReason}</>}
                </span>
              </p>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Daily Log tab ────────────────────────────────────────────────────────
// One permanent snapshot per day this activity was reported on (see the
// PATCH /:rungId/status route's MERGE) — newest first. Photos for a day are
// fetched lazily on expand since most days won't be opened.
const dayKey = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "");
const fmtLongDate = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", year: "numeric" });
};
const fmtClock = (iso: string) => fmtIstDateTime(iso, { hour: "2-digit", minute: "2-digit" });

function DailyLogPhotoGroup({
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
function DailyLogDayPhotos({ rungId, logDate }: { rungId: number; logDate: string }) {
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
function DailyLogTab({ rungId }: { rungId: number }) {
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

// ── Restore (Cancelled only, super_admin only) ──────────────────────────
// Bringing a Cancelled activity back is a rare, deliberate override — kept
// out of the plain status dropdown (that badge stays terminal once
// Cancelled) and behind an explicit confirm step here, only reachable
// after opening this modal and reviewing the activity's full detail. The
// target (APPROVED, or a fresh attempt back at Allocated with the bar at 0)
// is decided server-side from PreCancelStatus, but shown here up front so the
// confirm step isn't a guess — see restoreCancelledActivity's own comment.
function RestoreCancelledButton({ row, onClose }: { row: ReportedAssignment; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const restoreTo: AssignmentStatus = row.preCancelStatus === "APPROVED" ? "APPROVED" : "ALLOCATED";

  const restore = useMutation({
    mutationFn: () => restoreCancelledActivity(row.rungId),
    onSuccess: (res) => {
      toast.success(`Restored — back to ${ASSIGNMENT_STATUS_META[res.status].label}.`);
      [
        "civilworkdpr-activity-reporting", "civilworkdpr-work-done-saved-flow", "dependency-activity-assignment",
        "civilworkdpr-work-done-dependency-detail", "activity-attempts", "activity-progress-log", "qc-queue",
      ].forEach((k) => queryClient.invalidateQueries({ queryKey: [k] }));
      setConfirmOpen(false);
      onClose();
    },
    onError: (err: any) => toast.error(err?.message || "Couldn't restore this activity."),
  });

  return (
    <>
      <button
        type="button"
        onClick={() => setConfirmOpen(true)}
        className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[0.6875rem] font-heading font-bold uppercase tracking-wide border border-foreground text-foreground hover:bg-primary/10 transition-colors"
        title="Restore this Cancelled activity"
      >
        <ShieldQuestion size={12} /> Restore
      </button>

      {confirmOpen &&
        createPortal(
          <div className="fixed inset-0 z-[80] bg-black/70 flex items-center justify-center p-4" onClick={() => setConfirmOpen(false)}>
            <div
              className="sheet-frame w-full max-w-sm bg-card p-5 space-y-4"
              style={{ margin: 0, border: "1.5px solid hsl(var(--foreground))" }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                  <ShieldQuestion size={16} className="text-foreground" />
                </div>
                <div>
                  <p className="text-sm font-heading font-semibold text-foreground">Restore this activity?</p>
                  <p className="text-xs text-muted-foreground">{row.activityName}</p>
                </div>
              </div>
              <p className="text-xs text-foreground bg-muted/30 border border-border rounded-lg px-3 py-2.5">
                It will move from <span className="font-semibold">Cancelled</span> back to{" "}
                <span className="font-semibold">{ASSIGNMENT_STATUS_META[restoreTo].label}</span>
                {restoreTo === "ALLOCATED" &&
                  " with Work Done reset to 0% — it hadn't been approved yet, so it starts over: reported up to Completed again, then Quality Check and Approval. The cancelled attempt stays in its history"}.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmOpen(false)}
                  className="px-4 py-2 rounded-lg border border-border text-sm hover:bg-muted transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={restore.isPending}
                  onClick={() => restore.mutate()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-foreground text-card disabled:opacity-50 transition-colors"
                >
                  {restore.isPending && <Loader2 size={14} className="animate-spin" />}
                  Restore
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

// ── Modal shell ──────────────────────────────────────────────────────────

const TABS: Array<{ id: DetailTab; label: string; icon: LucideIcon }> = [
  { id: "overview", label: "Overview", icon: ActivityIcon },
  { id: "blueprint", label: "Blueprint", icon: ScanLine },
  { id: "photos", label: "Photos", icon: CameraIcon },
  { id: "attendance", label: "Attendance", icon: Users2 },
  { id: "checkpoints", label: "Checkpoints", icon: ListChecks },
  { id: "daily-log", label: "Daily Log", icon: CalendarClock },
  { id: "comments", label: "Comments", icon: MessageSquare },
  { id: "history", label: "History", icon: History },
];

export default function ActivityDetailModal({
  row,
  initialTab = "overview",
  onClose,
}: {
  row: ReportedAssignment;
  initialTab?: DetailTab;
  onClose: () => void;
}) {
  useOverlayBackClose(onClose);
  const backdropDown = useRef(false);
  const [tab, setTab] = useState<DetailTab>(initialTab);
  const { currentUser } = useAuth();
  const canRestore = isSuperAdminRole(currentUser?.role) && row.status === "CANCELLED";

  const { data: annotation } = useQuery({
    queryKey: ["blueprint-annotation", row.rungId, row.roomId, "allocation"],
    queryFn: () => getBlueprintAnnotation(row.rungId, row.roomId as number, "allocation"),
    enabled: row.roomId != null,
  });
  const { data: photos } = useQuery({
    queryKey: ["activity-photos", row.rungId],
    queryFn: () => getActivityPhotos(row.rungId),
  });
  const { data: roomLayouts = [] } = useQuery({
    queryKey: ["room-layouts", row.roomId],
    queryFn: () => getRoomLayouts(row.roomId as number),
    enabled: row.roomId != null,
  });

  const hasBlueprint = row.roomId != null && (!!annotation || roomLayouts.length > 0);
  const photoCount = (photos?.before.length ?? 0) + (photos?.after.length ?? 0);

  const visibleTabs = useMemo(
    () =>
      TABS.filter((t) => t.id !== "blueprint" || hasBlueprint)
        .filter((t) => t.id !== "history" || row.attemptNo > 1),
    [hasBlueprint, row.attemptNo],
  );

  // Lock the page behind while the popup is open, so the wheel scrolls only the popup.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  return createPortal(
    // A click on the dimmed backdrop closes it — only when the press also started there, so a text selection
    // dragged out of the modal doesn't close it.
    <div
      className="fixed inset-0 z-[70] bg-black/70 flex items-center justify-center p-4 overscroll-contain"
      onMouseDown={(e) => { backdropDown.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (backdropDown.current && e.target === e.currentTarget) onClose(); backdropDown.current = false; }}
    >
      <div
        className="sheet-frame w-full max-w-6xl max-h-[94dvh] overflow-hidden flex flex-col bg-card"
        style={{ margin: 0, border: "1.5px solid hsl(var(--foreground))", boxShadow: "6px 6px 0 hsl(var(--foreground) / 0.12)" }}
      >
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 px-4 py-3.5 shrink-0" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
          <div className="min-w-0">
            <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Activity</p>
            <h3 className="font-heading text-lg font-bold tracking-tight text-foreground mt-1 break-words">{row.activityName}</h3>
            {row.scopePath && <p className="text-xs text-muted-foreground mt-0.5 break-words">{row.scopePath}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <QcBadge qcStatus={row.qcStatus} />
            <AttemptBadge attemptNo={row.attemptNo} />
            {canRestore && <RestoreCancelledButton row={row} onClose={onClose} />}
            <AssignmentStatusSelect rungId={row.rungId} status={row.status} resumed={!!row.resumedAt} />
            <button onClick={onClose} aria-label="Close" className="p-1 text-muted-foreground hover:text-foreground transition-colors">
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="flex flex-col flex-1 min-h-0">
          <div className="overflow-hidden flex flex-col flex-1 min-h-0">
            {/* Six tabs' worth of icon+label never fit a phone's width — this
                used to just overflow the flex row silently (no scrollbar, no
                affordance), clipping "Daily Log"/"History" off-screen with
                no way to reach them. overflow-x-auto + shrink-0 makes it a
                swipeable strip instead; thin-scroll keeps the scrollbar from
                looking like a stray horizontal rule when it does show. */}
            <div className="flex items-center gap-1 px-4 pt-3 border-b border-border shrink-0 overflow-x-auto thin-scroll">
              {visibleTabs.map((t) => {
                const Icon = t.icon;
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`flex items-center gap-1.5 px-3 py-2 text-xs font-heading font-semibold border-b-2 transition-colors shrink-0 whitespace-nowrap focus:outline-none focus-visible:bg-primary/10 ${
                      active ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Icon size={13} />
                    {t.label}
                    {t.id === "photos" && photoCount > 0 && (
                      <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 font-heading text-[0.5625rem] font-bold tabular-nums bg-foreground text-card">
                        {photoCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-4">
              {tab === "overview" && <OverviewTab row={row} />}
              {tab === "blueprint" && row.roomId != null && <BlueprintTab rungId={row.rungId} roomId={row.roomId} roomLabel={row.scopePath || row.roomName || ""} />}
              {tab === "photos" && <PhotosTab rungId={row.rungId} />}
              {tab === "attendance" && <AttendanceTab rungId={row.rungId} />}
              {tab === "checkpoints" && <CheckpointsTab rungId={row.rungId} />}
              {tab === "daily-log" && <DailyLogTab rungId={row.rungId} />}
              {tab === "comments" && <ActivityCommentsTab rungId={row.rungId} />}
              {tab === "history" && <HistoryTab rungId={row.rungId} />}
            </div>

            <ProgressDragBar row={row} />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
