import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Download, Eye, FileText, Loader2, Maximize2, MoveHorizontal, Trash2, Undo2, Upload, X, ZoomIn, ZoomOut } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { BLUEPRINT_ACCEPT, BLUEPRINT_MIME_TYPES } from "@/lib/openBlueprint";
import { fmtIstDateTime } from "@/lib/istTime";
import { pdfFirstPage } from "@/lib/pdfFirstPage";
import {
  LAYOUT_QUERY_KEYS, LEVEL_LABEL, deleteLayoutDrawing, getLayoutFile, getRoomLayouts, restoreLayoutDrawing, uploadLayoutDrawing,
  type LayoutDrawing, type LayoutPlace,
} from "@/api/layoutDrawingsApi";

// The pieces every screen uses for Layout Drawings (migration 781):
//   LayoutDrawingSlot — the drawing at one place (a project, block, floor, unit or room): view, upload, replace, remove.
//   RoomLayoutStack   — the drawings a room shows, closest first: the top one is what the room shows, the rest are
//                       what shows again if a closer one is removed.
//   LayoutDrawingThumb  — a small picture of a drawing, for cards.
//   LayoutDrawingViewer — one drawing shown in the page itself (PDF or image), with zoom.
//   LayoutDrawingPreview — a drawing opened over the page, stepping through the list it came from.

const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
const ACT = "w-8 h-8 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors disabled:opacity-40";
const MAX_BYTES = 10 * 1024 * 1024;

export function refreshLayoutQueries(qc: QueryClient) {
  for (const key of LAYOUT_QUERY_KEYS) void qc.invalidateQueries({ queryKey: [...key] });
}

const kb = (n: number | null) => (n == null ? "" : n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** A small picture of a drawing (a PDF's first page), or of `src` when given. A background, not an <img>: browsers put their own buttons over pictures. */
export function LayoutDrawingThumb({ id, src, label, className = "" }: { id: number; src?: string | null; label: string; className?: string }) {
  const { data, error } = useQuery({
    queryKey: ["layout-file", id],
    queryFn: () => getLayoutFile(id),
    staleTime: 5 * 60_000,
    enabled: !src,
  });
  const isPdf = data?.mimeType === "application/pdf";
  const { data: pdf, error: pdfError } = useQuery({
    queryKey: ["layout-picture", id, "thumb"],
    queryFn: () => pdfFirstPage(data!.dataBase64, 1400),
    enabled: !src && isPdf,
    staleTime: Infinity,
  });
  const picture = src ?? (isPdf ? pdf?.src : data && `data:${data.mimeType};base64,${data.dataBase64}`);
  return (
    <span className={`flex items-center justify-center bg-white p-2 ${className}`}>
      {picture ? (
        <span role="img" aria-label={label} className="block h-full w-full bg-contain bg-center bg-no-repeat" style={{ backgroundImage: `url("${picture}")` }} />
      ) : error || pdfError ? (
        <FileText size={20} className="text-muted-foreground" />
      ) : (
        <Loader2 size={16} className="animate-spin text-muted-foreground" />
      )}
    </span>
  );
}

/** The drawing at one place, with view / upload / replace / remove, and the earlier ones there, to open or put back. */
export function LayoutDrawingSlot({
  place, drawing, earlier = [], placeLabel, covers, canCreate, canEdit, canDelete, onChanged,
}: {
  place: LayoutPlace | null;
  /** What's there now (null = none). */
  drawing: LayoutDrawing | null;
  /** Replaced and removed drawings of this place, newest first. */
  earlier?: LayoutDrawing[];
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
  const [busy, setBusy] = useState<"upload" | "remove" | "restore" | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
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

  const putBack = async (d: LayoutDrawing) => {
    setBusy("restore");
    try {
      const saved = await restoreLayoutDrawing(d.id);
      toast.success(`Drawing put back for ${placeLabel}`);
      refreshLayoutQueries(qc);
      onChanged?.(saved);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
    <div className={drawing ? "flex flex-col border border-foreground/40 sm:flex-row" : "flex flex-wrap items-center gap-3"}>
      {drawing ? (
        <button type="button" onClick={() => setOpenId(drawing.id)} title="Open the drawing" aria-label={`Open ${drawing.fileName}`} className="group block h-52 w-full shrink-0 cursor-zoom-in border-b border-foreground/20 sm:h-44 sm:w-64 sm:border-b-0 sm:border-r">
          <LayoutDrawingThumb id={drawing.id} label={drawing.fileName} className="h-full w-full" />
        </button>
      ) : (
        <p className="w-full text-sm text-muted-foreground sm:w-auto sm:flex-1">{place ? `No drawing for ${placeLabel} yet.` : "Choose where the drawing goes."}</p>
      )}
      <div className={drawing ? "flex min-w-0 flex-1 flex-col justify-between gap-4 p-4" : "contents"}>
      {drawing && (
        <div className="min-w-0">
          <p className={LBL}>{LEVEL_LABEL[drawing.level]} drawing</p>
          <p className="mt-0.5 font-heading text-base font-bold leading-tight text-foreground">{placeLabel}</p>
          <p className="mt-1.5 break-words text-sm text-foreground">{drawing.fileName}</p>
          <p className="mt-0.5 break-words text-[0.6875rem] text-muted-foreground tabular-nums">
            {[kb(drawing.fileSize), drawing.uploadedBy, fmtIstDateTime(drawing.uploadedAt), covers].filter(Boolean).join(" · ")}
          </p>
        </div>
      )}
      <div className={drawing ? "flex flex-wrap items-center gap-2" : "contents"}>
      {drawing && (
        <button type="button" onClick={() => setOpenId(drawing.id)} className={`${KEY} h-9 px-4 border border-foreground bg-foreground text-card`}>
          <Eye size={13} /> Open
        </button>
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
      </div>
      </div>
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
    {earlier.length > 0 && (
      <div className="space-y-1.5">
        <p className={LBL}>Earlier drawings</p>
        <ol className="divide-y divide-border border border-foreground/40">
          {earlier.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="w-full min-w-0 sm:w-auto sm:flex-1">
                <span className="block truncate text-sm text-foreground">{d.fileName}</span>
                <span className="block text-[0.6875rem] text-muted-foreground tabular-nums">
                  {["In use until " + fmtIstDateTime(d.removedAt!), d.removedBy].filter(Boolean).join(" · ")}
                </span>
              </span>
              <button type="button" onClick={() => setOpenId(d.id)} className={ACT} title="Open this drawing" aria-label={`Open ${d.fileName}`}><Eye size={14} /></button>
              {canUpload && (
                <button type="button" disabled={busy !== null} onClick={() => putBack(d)} className={`${KEY} h-8 shrink-0 border border-foreground/40 px-3 text-foreground hover:border-foreground`}>
                  <Undo2 size={13} /> Put back
                </button>
              )}
            </li>
          ))}
        </ol>
      </div>
    )}
    <LayoutDrawingPreview drawings={[...(drawing ? [drawing] : []), ...earlier]} openId={openId} onOpen={setOpenId} />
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
  const [openId, setOpenId] = useState<number | null>(null);
  if (isLoading) return <div className="h-10 flex items-center"><Loader2 size={14} className="animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="text-xs text-destructive">{(error as Error).message}</p>;
  if (!data.length) {
    return <p className="text-xs italic text-muted-foreground">{emptyText ?? "No layout drawing covers this room yet. Add one in Setup › Layout Drawings, for the project, block, floor, unit or the room itself."}</p>;
  }
  return (
    <>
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
            <button type="button" onClick={() => setOpenId(d.id)} className={ACT} title="Open this drawing" aria-label={`Open the ${LEVEL_LABEL[d.level].toLowerCase()} drawing`}>
              <Eye size={14} />
            </button>
          </li>
        );
      })}
    </ol>
    <LayoutDrawingPreview drawings={data} openId={openId} onOpen={setOpenId} />
    </>
  );
}

const MAX_ZOOM = 8; // the picture stays sharp up to here
const SHEET_MARGIN = 16; // px of space kept round the sheet
const PREVIEW_LONG_SIDE = 4200; // px of a PDF's picture, so small text stays readable zoomed in
const ZOOM_KEY = "w-8 h-8 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-30";

/**
 * One drawing shown in place, whole at first: wheel or pinch to zoom, drag to move, double-click to zoom in or back.
 * It is drawn on a canvas, not an <img>: browsers put their own buttons (Edge's Visual Search) over pictures.
 */
export function LayoutDrawingViewer({ id, height = "70vh", zoomKeys = false, children: title, nav, actions }: {
  id: number;
  height?: string;
  /** The + and − keys zoom and 0 fits the whole drawing: only where the drawing is all that's open. */
  zoomKeys?: boolean;
  /** Put in the viewer's one bar, so nothing else takes height from the drawing: what it is, other drawings, buttons. */
  children?: ReactNode;
  nav?: ReactNode;
  actions?: ReactNode;
}) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["layout-file", id],
    queryFn: () => getLayoutFile(id),
    staleTime: 5 * 60_000,
  });
  const isPdf = data?.mimeType === "application/pdf";
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const { data: pdf, isLoading: pdfLoading, error: pdfError } = useQuery({
    queryKey: ["layout-picture", id, page],
    queryFn: () => pdfFirstPage(data!.dataBase64, PREVIEW_LONG_SIDE, page),
    enabled: isPdf,
    staleTime: Infinity,
    gcTime: 2 * 60_000, // pictures are large; don't hold them long after closing
  });
  const src = isPdf ? pdf?.src : data ? `data:${data.mimeType};base64,${data.dataBase64}` : undefined;

  const boxRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const viewRef = useRef(view);
  const [dragging, setDragging] = useState(false);
  useEffect(() => { setPage(1); setPages(1); }, [id]);
  useEffect(() => { if (pdf) setPages(pdf.pages); }, [pdf]); // kept while the next page is being read
  useEffect(() => { viewRef.current = { zoom: 1, x: 0, y: 0 }; setView(viewRef.current); }, [id, page]);

  // The picture, and the size it has when the whole sheet fits the space.
  const [sheet, setSheet] = useState<HTMLImageElement | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setSheet(null);
    setBroken(false);
    if (!src) return;
    let live = true;
    const img = new Image();
    img.onload = () => { if (live) setSheet(img); };
    img.onerror = () => { if (live) setBroken(true); };
    img.src = src;
    return () => { live = false; };
  }, [src]);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const room = { w: Math.max(0, box.w - 2 * SHEET_MARGIN), h: Math.max(0, box.h - 2 * SHEET_MARGIN) };
  const fit = sheet ? Math.min(room.w / sheet.naturalWidth, room.h / sheet.naturalHeight) : 0;
  const paper = { w: sheet ? sheet.naturalWidth * fit : 0, h: sheet ? sheet.naturalHeight * fit : 0 };
  const widthZoom = paper.w ? Math.min(MAX_ZOOM, room.w / paper.w) : 1;
  // Redrawn at the screen's own resolution on every move, so thin lines stay whole at any zoom.
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = canvasRef.current;
    const g = c?.getContext("2d");
    if (!c || !g || !sheet || !box.w) return;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(box.w * dpr), H = Math.round(box.h * dpr);
    if (c.width !== W) c.width = W;
    if (c.height !== H) c.height = H;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, box.w, box.h);
    const w = paper.w * view.zoom, h = paper.h * view.zoom;
    const x = (box.w - w) / 2 + view.x, y = (box.h - h) / 2 + view.y;
    g.fillStyle = "#fff";
    g.shadowColor = "rgba(0,0,0,0.25)";
    g.shadowBlur = 8;
    g.fillRect(x, y, w, h);
    g.shadowColor = "transparent";
    g.imageSmoothingQuality = "high";
    g.drawImage(sheet, x, y, w, h);
  }, [sheet, box.w, box.h, paper.w, paper.h, view]);

  // The sheet can't be moved past its own edge, and stays centred in a direction it doesn't fill.
  const place = (zoom: number, x: number, y: number) => {
    const mx = Math.max(0, (paper.w * zoom - room.w) / 2), my = Math.max(0, (paper.h * zoom - room.h) / 2);
    viewRef.current = { zoom, x: Math.min(mx, Math.max(-mx, x)), y: Math.min(my, Math.max(-my, y)) };
    setView(viewRef.current);
  };
  // Zooms keeping one point (from the box's centre; the centre by default) where it is.
  const zoomBy = (factor: number, fx = 0, fy = 0) => {
    const v = viewRef.current;
    const zoom = Math.min(MAX_ZOOM, Math.max(1, v.zoom * factor));
    const k = zoom / v.zoom;
    place(zoom, fx - (fx - v.x) * k, fy - (fy - v.y) * k);
  };
  const fromCentre = (e: { clientX: number; clientY: number }) => {
    const b = boxRef.current!.getBoundingClientRect();
    return [e.clientX - b.left - b.width / 2, e.clientY - b.top - b.height / 2] as const;
  };

  const zoomRef = useRef(zoomBy);
  zoomRef.current = zoomBy;
  // The space changed (window resized): keep the zoom, and the sheet inside it.
  useEffect(() => { const v = viewRef.current; place(v.zoom, v.x, v.y); }, [box.w, box.h, sheet]);

  const fitRef = useRef(() => {});
  fitRef.current = () => place(1, 0, 0);
  useEffect(() => {
    if (!zoomKeys) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return; // the browser's own zoom
      if (e.key === "+" || e.key === "=") zoomRef.current(1.25);
      else if (e.key === "-") zoomRef.current(1 / 1.25);
      else if (e.key === "0") fitRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomKeys]);

  // React's own wheel listener can't stop the page scrolling, so this one is added by hand.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => { e.preventDefault(); zoomRef.current(Math.exp(-e.deltaY * 0.0015), ...fromCentre(e)); };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const onPointerDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const was = fingers.current.get(e.pointerId);
    if (!was) return;
    const other = [...fingers.current].find(([k]) => k !== e.pointerId)?.[1];
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (other) {
      const before = Math.hypot(was.x - other.x, was.y - other.y) || 1;
      const [fx, fy] = fromCentre({ clientX: (e.clientX + other.x) / 2, clientY: (e.clientY + other.y) / 2 });
      zoomBy(Math.hypot(e.clientX - other.x, e.clientY - other.y) / before, fx, fy);
    } else {
      const v = viewRef.current;
      place(v.zoom, v.x + e.clientX - was.x, v.y + e.clientY - was.y);
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    fingers.current.delete(e.pointerId);
    if (!fingers.current.size) setDragging(false);
  };

  const failed = (error ?? pdfError) as Error | null;
  const problem = failed?.message ?? (broken ? "The drawing could not be loaded." : null);
  const atWidth = Math.abs(view.zoom - widthZoom) < 0.005;
  return (
    <div className="flex flex-col overflow-hidden border border-foreground/40 bg-card" style={{ height }}>
      <div className={`flex shrink-0 flex-wrap items-center gap-x-4 border-b px-3 py-1.5 ${title ? "border-foreground" : "border-foreground/20"}`}>
        {title && <div className="order-1 min-w-0 flex-1 basis-0">{title}</div>}
        {actions && <div className="order-2 flex shrink-0 items-center gap-1 sm:order-3">{actions}</div>}
        <div className={`order-3 flex flex-wrap items-center justify-between gap-x-4 sm:order-2 ${title ? "w-full sm:w-auto" : "w-full"}`}>
        {nav}
        {pages > 1 ? (
          <div className="flex items-center">
            <button type="button" className={ZOOM_KEY} onClick={() => setPage(page - 1)} disabled={page <= 1} title="Previous page" aria-label="Previous page"><ChevronLeft size={15} /></button>
            <span className="px-1 font-heading text-[0.6875rem] tabular-nums text-foreground">Page {page} of {pages}</span>
            <button type="button" className={ZOOM_KEY} onClick={() => setPage(page + 1)} disabled={page >= pages} title="Next page" aria-label="Next page"><ChevronRight size={15} /></button>
          </div>
        ) : !nav && <span />}
        <div className="flex items-center">
          <button type="button" className={ZOOM_KEY} onClick={() => zoomBy(1 / 1.25)} disabled={!sheet || view.zoom <= 1} title="Zoom out" aria-label="Zoom out"><ZoomOut size={15} /></button>
          <span className="w-12 text-center font-heading text-[0.6875rem] tabular-nums text-foreground">{Math.round(view.zoom * 100)}%</span>
          <button type="button" className={ZOOM_KEY} onClick={() => zoomBy(1.25)} disabled={!sheet || view.zoom >= MAX_ZOOM} title="Zoom in" aria-label="Zoom in"><ZoomIn size={15} /></button>
          <span className="mx-1.5 h-5 w-px bg-foreground/20" />
          <button type="button" className={ZOOM_KEY} onClick={() => place(1, 0, 0)} disabled={!sheet || view.zoom === 1} title="Fit the whole drawing" aria-label="Fit the whole drawing"><Maximize2 size={14} /></button>
          <button type="button" className={ZOOM_KEY} onClick={() => place(widthZoom, 0, Infinity)} disabled={!sheet || atWidth} title="Fit the width" aria-label="Fit the width"><MoveHorizontal size={15} /></button>
        </div>
        </div>
      </div>
      <div
        ref={boxRef}
        className={`relative min-h-0 flex-1 overflow-hidden bg-muted select-none ${!sheet ? "" : view.zoom > 1 ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-zoom-in"}`}
        style={{ touchAction: "none" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => (viewRef.current.zoom > 1 ? place(1, 0, 0) : zoomBy(3, ...fromCentre(e)))}
      >
        {sheet ? (
          <canvas ref={canvasRef} role="img" aria-label={data?.fileName} className="absolute inset-0 h-full w-full" />
        ) : problem ? (
          <div className="flex h-full items-center justify-center px-6 text-center text-xs text-destructive">{problem}</div>
        ) : (
          <div className="flex h-full items-center justify-center"><Loader2 size={18} className="animate-spin text-muted-foreground" /></div>
        )}
      </div>
    </div>
  );
}

/**
 * A drawing opened over the page: what it is and where it applies, the drawing itself, the next and previous ones of the
 * list it was opened from (also the ← → keys; + − 0 zoom), and the original file to download.
 */
export function LayoutDrawingPreview({ drawings, openId, onOpen }: {
  drawings: LayoutDrawing[];
  openId: number | null;
  /** The drawing to show, or null to close. */
  onOpen: (id: number | null) => void;
}) {
  const at = drawings.findIndex((d) => d.id === openId);
  const d = drawings[at];
  const [saving, setSaving] = useState(false);
  // The next drawing is made ready while this one is looked at, so stepping through doesn't wait.
  const qc = useQueryClient();
  const nextId = drawings[at + 1]?.id;
  useEffect(() => {
    if (!d || !nextId) return;
    const t = setTimeout(async () => {
      try {
        const f = await qc.fetchQuery({ queryKey: ["layout-file", nextId], queryFn: () => getLayoutFile(nextId), staleTime: 5 * 60_000 });
        if (f.mimeType === "application/pdf") {
          await qc.prefetchQuery({ queryKey: ["layout-picture", nextId, 1], queryFn: () => pdfFirstPage(f.dataBase64, PREVIEW_LONG_SIDE, 1), staleTime: Infinity, gcTime: 2 * 60_000 });
        }
      } catch { /* opening it will show the problem */ }
    }, 900);
    return () => clearTimeout(t);
  }, [d?.id, nextId, qc]);
  if (!d) return null;
  const go = (step: number) => { const next = drawings[at + step]; if (next) onOpen(next.id); };
  const download = async () => {
    setSaving(true);
    try {
      const f = await getLayoutFile(d.id);
      const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(f.dataBase64), (c) => c.charCodeAt(0))], { type: f.mimeType }));
      const a = document.createElement("a");
      a.href = url;
      a.download = f.fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onOpen(null); }}>
      <DialogContent
        elevated
        hideCloseButton
        aria-describedby={undefined}
        onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); }}
        className="flex h-[100dvh] max-h-none w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 bg-card p-0 outline-none sm:h-[calc(100dvh-1rem)] sm:w-[calc(100vw-1rem)] sm:rounded-none sm:p-0"
        onKeyDown={(e) => { if (e.key === "ArrowLeft") go(-1); else if (e.key === "ArrowRight") go(1); }}
      >
        <LayoutDrawingViewer
          key={d.id}
          id={d.id}
          height="100%"
          zoomKeys
          nav={drawings.length > 1 && (
            <div className="flex items-center">
              <button type="button" onClick={() => go(-1)} disabled={at === 0} className={ZOOM_KEY} title="Previous drawing" aria-label="Previous drawing"><ChevronLeft size={16} /></button>
              <span className="px-1 font-heading text-[0.6875rem] tabular-nums text-foreground">{at + 1} of {drawings.length}</span>
              <button type="button" onClick={() => go(1)} disabled={at === drawings.length - 1} className={ZOOM_KEY} title="Next drawing" aria-label="Next drawing"><ChevronRight size={16} /></button>
            </div>
          )}
          actions={
            <>
              <button type="button" onClick={download} disabled={saving} title="Download" aria-label="Download" className={`${KEY} h-8 border border-foreground/40 px-2.5 text-foreground hover:border-foreground`}>
                {saving ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} <span className="hidden md:inline">Download</span>
              </button>
              <button type="button" onClick={() => onOpen(null)} title="Close" aria-label="Close" className={ZOOM_KEY}><X size={17} /></button>
            </>
          }
        >
          <DialogTitle className="flex flex-wrap items-baseline gap-x-2 font-heading text-base font-bold leading-tight text-foreground">
            {d.scopeLabel}
            <span className={LBL}>{LEVEL_LABEL[d.level]} drawing{d.removedAt ? " · Earlier" : ""}</span>
          </DialogTitle>
          <p className="break-words text-[0.6875rem] text-muted-foreground tabular-nums">
            {[d.fileName, kb(d.fileSize), d.uploadedBy, fmtIstDateTime(d.uploadedAt)].filter(Boolean).join(" · ")}
          </p>
        </LayoutDrawingViewer>
      </DialogContent>
    </Dialog>
  );
}
