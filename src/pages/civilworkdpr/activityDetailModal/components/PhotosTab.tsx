import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { X, Loader2, Camera as CameraIcon, ImageOff, MapPin, RotateCcw } from "lucide-react";
import { usePageRights } from "@/hooks/usePageRights";
import { getActivityPhotos, carryForwardPhotos, getActivityPhoto, uploadActivityPhoto, deleteActivityPhoto, type PhotoPhase, type ActivityPhotoMeta } from "@/api/dependencyActivityAssignmentApi";
import { useOverlayBackClose } from "@/hooks/useOverlayBackClose";
import { useCameraCapture, CAMERA_ERROR_TEXT } from "@/hooks/useCameraCapture";
import { TAG_META, TAG_ORDER, CARRIED_FORWARD_NOTE, fmtDateTime, getGeoTag } from "../helpers";

// ── Photos tab ───────────────────────────────────────────────────────────

export function PhotoThumb({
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

export function PhotoLightbox({ rungId, photo, onClose }: { rungId: number; photo: ActivityPhotoMeta; onClose: () => void }) {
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

export function PhotosTab({ rungId }: { rungId: number }) {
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
