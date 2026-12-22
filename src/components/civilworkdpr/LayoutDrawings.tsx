import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileText, Upload, Trash2, Loader2, Eye } from "lucide-react";
import { BLUEPRINT_ACCEPT, BLUEPRINT_MIME_TYPES } from "@/lib/openBlueprint";
import { fmtIstDateTime } from "@/lib/istTime";
import {
  LAYOUT_QUERY_KEYS, LEVEL_LABEL, deleteLayoutDrawing, getLayoutFile, getRoomLayouts, openLayoutDrawing, uploadLayoutDrawing,
  type LayoutDrawing, type LayoutPlace,
} from "@/api/layoutDrawingsApi";

// The two pieces every screen uses for Layout Drawings (migration 781):
//   LayoutDrawingSlot — the drawing at one place (a project, block, floor, unit or room): view, upload, replace, remove.
//   RoomLayoutStack   — the drawings a room shows, closest first: the top one is what the room shows, the rest are
//                       what shows again if a closer one is removed.
//   LayoutDrawingViewer — one drawing shown in the page itself (PDF or image).

const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
const ACT = "w-8 h-8 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors disabled:opacity-40";
const MAX_BYTES = 10 * 1024 * 1024;

export function refreshLayoutQueries(qc: QueryClient) {
  for (const key of LAYOUT_QUERY_KEYS) void qc.invalidateQueries({ queryKey: [...key] });
}

const view = (id: number) => openLayoutDrawing(id).catch((e: Error) => toast.error(e.message));
const kb = (n: number | null) => (n == null ? "" : n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The drawing at one place, with view / upload / replace / remove. `drawing` is what's there now (null = none). */
export function LayoutDrawingSlot({
  place, drawing, placeLabel, covers, canCreate, canEdit, canDelete, onChanged,
}: {
  place: LayoutPlace | null;
  drawing: LayoutDrawing | null;
  /** "Block A · Floor 3" — used in messages. */
  placeLabel: string;
  /** "24 units" — how much the drawing covers, shown beside it. */
  covers?: string;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onChanged?: (saved: LayoutDrawing | null) => void;
}) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const canUpload = drawing ? canEdit : canCreate;

  const upload = async (file: File) => {
    if (!place) return;
    if (!BLUEPRINT_MIME_TYPES.has(file.type)) { toast.warning("Choose a PDF, JPG or PNG file."); return; }
    if (file.size > MAX_BYTES) { toast.warning("The drawing must be 10 MB or smaller."); return; }
    setBusy("upload");
    try {
      const saved = await uploadLayoutDrawing(place, file);
      toast.success(`${saved.replaced ? "Replaced the drawing" : "Drawing added"} for ${placeLabel}`);
      refreshLayoutQueries(qc);
      onChanged?.(saved);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!drawing) return;
    if (!window.confirm(`Remove the drawing for ${placeLabel}? Its rooms will show the next drawing up (or none). Markup already drawn on it is kept.`)) return;
    setBusy("remove");
    try {
      await deleteLayoutDrawing(drawing.id);
      toast.success(`Drawing removed from ${placeLabel}`);
      refreshLayoutQueries(qc);
      onChanged?.(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      {drawing ? (
        <button type="button" onClick={() => view(drawing.id)} className="flex min-w-0 flex-1 items-center gap-2.5 border border-foreground/40 px-3 py-2 text-left hover:border-foreground transition-colors" title="Open the drawing">
          <FileText size={16} className="shrink-0 text-foreground" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-foreground">{drawing.fileName}</span>
            <span className="block text-[0.6875rem] text-muted-foreground tabular-nums">
              {[kb(drawing.fileSize), drawing.uploadedBy, fmtIstDateTime(drawing.uploadedAt), covers].filter(Boolean).join(" · ")}
            </span>
          </span>
        </button>
      ) : (
        <p className="flex-1 text-sm text-muted-foreground">{place ? `No drawing for ${placeLabel} yet.` : "Choose where the drawing goes."}</p>
      )}
      {canUpload && (
        <button
          type="button"
          disabled={!place || busy !== null}
          onClick={() => fileRef.current?.click()}
          className={`${KEY} h-9 px-4 ${drawing ? "border border-foreground/40 text-foreground hover:border-foreground" : "bg-foreground text-card border border-foreground"}`}
        >
          {busy === "upload" ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
          {drawing ? "Replace" : "Upload drawing"}
        </button>
      )}
      {drawing && canDelete && (
        <button type="button" disabled={busy !== null} onClick={remove} className={`${KEY} h-9 px-3 border border-foreground/40 text-destructive hover:border-destructive`} aria-label={`Remove the drawing for ${placeLabel}`}>
          {busy === "remove" ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />} Remove
        </button>
      )}
      <input
        ref={fileRef}
        type="file"
        accept={BLUEPRINT_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void upload(file);
        }}
      />
    </div>
  );
}

/**
 * The drawings a room shows, closest first. The first is what the room shows; the rest show again if a closer one is
 * removed. With `onSelect`, a row can be picked (the markup editor draws on the picked one).
 */
export function RoomLayoutStack({
  roomId, selectedId, onSelect, emptyText,
}: {
  roomId: number;
  selectedId?: number | null;
  onSelect?: (d: LayoutDrawing) => void;
  emptyText?: string;
}) {
  const { data = [], isLoading, error } = useQuery({
    queryKey: ["room-layouts", roomId],
    queryFn: () => getRoomLayouts(roomId),
    staleTime: 60_000,
  });
  if (isLoading) return <div className="h-10 flex items-center"><Loader2 size={14} className="animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="text-xs text-destructive">{(error as Error).message}</p>;
  if (!data.length) {
    return <p className="text-xs italic text-muted-foreground">{emptyText ?? "No layout drawing covers this room yet. Add one in Setup › Layout Drawings, for the project, block, floor, unit or the room itself."}</p>;
  }
  return (
    <ol className="border border-foreground/40 divide-y divide-border">
      {data.map((d, i) => {
        const picked = selectedId != null ? selectedId === d.id : i === 0;
        return (
          <li key={d.id} className={`flex items-center gap-3 px-3 py-2 ${picked && onSelect ? "bg-muted/50" : ""}`}>
            <button
              type="button"
              disabled={!onSelect}
              onClick={() => onSelect?.(d)}
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-default"
            >
              <span className={`${LBL} w-14 shrink-0`}>{LEVEL_LABEL[d.level]}</span>
              <span className="min-w-0">
                <span className="block truncate text-sm text-foreground">{d.scopeLabel}</span>
                <span className="block truncate text-[0.6875rem] text-muted-foreground">{d.fileName}</span>
              </span>
            </button>
            {i === 0 ? (
              <span className="shrink-0 px-1.5 py-0.5 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] bg-foreground text-card">Shown</span>
            ) : (
              <span className={`${LBL} shrink-0`}>Under</span>
            )}
            <button type="button" onClick={() => view(d.id)} className={ACT} title="Open this drawing" aria-label={`Open the ${LEVEL_LABEL[d.level].toLowerCase()} drawing`}>
              <Eye size={14} />
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** One drawing shown in place: a PDF in the browser's viewer, an image fitted to the box. */
export function LayoutDrawingViewer({ id, height = "70vh" }: { id: number; height?: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["layout-file", id],
    queryFn: () => getLayoutFile(id),
    staleTime: 5 * 60_000,
  });
  const url = useMemo(() => {
    if (!data?.dataBase64) return null;
    const bytes = Uint8Array.from(atob(data.dataBase64), (c) => c.charCodeAt(0));
    return URL.createObjectURL(new Blob([bytes], { type: data.mimeType || "application/octet-stream" }));
  }, [data]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  return (
    <div className="border border-foreground/40 bg-muted/30" style={{ height }}>
      {isLoading ? (
        <div className="h-full flex items-center justify-center"><Loader2 size={18} className="animate-spin text-muted-foreground" /></div>
      ) : error || !url ? (
        <div className="h-full flex items-center justify-center text-xs text-destructive">{(error as Error)?.message ?? "The drawing could not be loaded."}</div>
      ) : data?.mimeType === "application/pdf" ? (
        <iframe title={data.fileName} src={url} className="h-full w-full bg-white" />
      ) : (
        <div className="h-full flex items-center justify-center overflow-auto p-2">
          <img src={url} alt={data?.fileName} className="max-h-full max-w-full object-contain" />
        </div>
      )}
    </div>
  );
}
