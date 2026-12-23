import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Stage, Layer, Image as KonvaImage, Line, Rect, Ellipse, Arrow, Text, Circle as KonvaCircle } from "react-konva";
import type Konva from "konva";
import {
  X, Pencil, Square, MoveUpRight, Circle, Type, MapPin, Undo2, Redo2, Trash2, Save, Loader2, FileText,
} from "lucide-react";
import { getLayoutFile, getRoomLayouts, LEVEL_LABEL } from "@/api/layoutDrawingsApi";
import {
  getBlueprintAnnotation,
  saveBlueprintAnnotation,
  type BlueprintAnnotationContext,
} from "@/api/dependencyActivityAssignmentApi";
import { KEY_INK, KEY_LINE } from "@/components/sheet/sheetParts";
import { pdfFirstPage } from "@/lib/pdfFirstPage";
import { useOverlayBackClose } from "@/hooks/useOverlayBackClose";
import { fmtIstDateTime } from "@/lib/istTime";

// ── Shape model ──────────────────────────────────────────────────────────
// A plain discriminated union serialized straight to JSON — no need for
// anything heavier at this scale (a handful of shapes per blueprint).
interface ShapeBase {
  id: string;
  stroke: string;
  strokeWidth: number;
}
interface PenShape extends ShapeBase { type: "pen"; points: number[]; }
interface RectShapeT extends ShapeBase { type: "rect"; x: number; y: number; width: number; height: number; }
interface ArrowShapeT extends ShapeBase { type: "arrow"; points: number[]; }
interface EllipseShapeT extends ShapeBase { type: "ellipse"; x: number; y: number; radiusX: number; radiusY: number; }
interface TextShapeT extends ShapeBase { type: "text"; x: number; y: number; text: string; fontSize: number; }
// A single click, not a drag — x/y is the exact point being marked (the
// pin's tip), same one-click-to-place pattern as the Text tool.
interface PinShapeT extends ShapeBase { type: "pin"; x: number; y: number; }
type Shape = PenShape | RectShapeT | ArrowShapeT | EllipseShapeT | TextShapeT | PinShapeT;

type Tool = "pen" | "rect" | "arrow" | "ellipse" | "text" | "pin";

const TOOLS: { id: Tool; icon: React.ElementType; label: string }[] = [
  { id: "pen", icon: Pencil, label: "Freehand" },
  { id: "rect", icon: Square, label: "Rectangle" },
  { id: "arrow", icon: MoveUpRight, label: "Arrow" },
  { id: "ellipse", icon: Circle, label: "Ellipse" },
  { id: "text", icon: Type, label: "Text" },
  { id: "pin", icon: MapPin, label: "Location Pin" },
];

const COLORS = ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7", "#ffffff", "#000000"];

// Reference-layer shapes (the other context's markup, shown locked
// underneath) render in a single neutral color regardless of what they
// were actually drawn in, at reduced opacity — so they read as background
// context, never confusable with what's currently editable.
const REFERENCE_COLOR = "#94a3b8";
const REFERENCE_OPACITY = 0.5;

const CONTEXT_LABEL: Record<BlueprintAnnotationContext, string> = {
  allocation: "Allocation",
  reporting: "Reporting",
};
// Default drawing color per context — distinguishes the two layers even
// without opening both side by side (allocation red, reporting green).
const CONTEXT_DEFAULT_COLOR: Record<BlueprintAnnotationContext, string> = {
  allocation: "#ef4444",
  reporting: "#22c55e",
};

const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const ICON_KEY = "w-8 h-8 flex items-center justify-center border transition-colors disabled:opacity-30 disabled:cursor-not-allowed";

function uid() {
  return typeof crypto.randomUUID === "function" ? crypto.randomUUID() : Math.random().toString(36).slice(2);
}

// Shapes are drawn (and kept in local state) in Stage/display-pixel
// coordinates, which depend on how large the canvas happens to render at
// that moment — itself a function of the viewport. Persisted JSON instead
// stores 0..1 coordinates normalized to the image's own natural width/
// height, which never changes, so a save from a small window and a load
// on a large one (or the reference-context layer loaded from a different
// session entirely) still land in the same spot on the blueprint.
function scaleShapes(shapes: Shape[], sx: number, sy: number): Shape[] {
  return shapes.map((s) => {
    if (s.type === "pen" || s.type === "arrow") {
      const points = s.points.map((v, i) => (i % 2 === 0 ? v * sx : v * sy));
      return { ...s, points };
    }
    if (s.type === "rect") return { ...s, x: s.x * sx, y: s.y * sy, width: s.width * sx, height: s.height * sy };
    if (s.type === "ellipse") return { ...s, x: s.x * sx, y: s.y * sy, radiusX: s.radiusX * sx, radiusY: s.radiusY * sy };
    return { ...s, x: s.x * sx, y: s.y * sy };
  });
}

// A drop-pin glyph built from plain shapes (circle head + triangular tip)
// rather than SVG path data — x/y is the exact point marked, landing at
// the tip's point, not the head's center.
function PinGlyph({ s, colorOverride }: { s: PinShapeT; colorOverride?: string }) {
  const color = colorOverride ?? s.stroke;
  const r = 5 + s.strokeWidth;
  const headY = s.y - r * 1.8;
  return (
    <>
      <Line
        points={[s.x - r * 0.5, headY + r * 0.4, s.x, s.y, s.x + r * 0.5, headY + r * 0.4]}
        closed
        fill={color}
        stroke={color}
      />
      <KonvaCircle x={s.x} y={headY} radius={r} fill={color} stroke={color} />
      <KonvaCircle x={s.x} y={headY} radius={r * 0.4} fill="#ffffff" />
    </>
  );
}

export default function BlueprintAnnotationEditor({
  rungId,
  roomId,
  roomLabel,
  editableContext = "allocation",
  referenceContext,
  onClose,
}: {
  rungId: number;
  roomId: number;
  roomLabel: string;
  /** Which markup layer this editor session writes to — "allocation" (Work
   *  Allocation, the default) or "reporting" (Work Reporting, field
   *  engineers). See migration 346. */
  editableContext?: BlueprintAnnotationContext;
  /** The other context's markup, shown locked/dimmed underneath as
   *  read-only background — e.g. Work Reporting shows the allocation
   *  markup for reference while drawing the reporting layer on top. */
  referenceContext?: BlueprintAnnotationContext;
  onClose: () => void;
}) {
  useOverlayBackClose(onClose);
  const queryClient = useQueryClient();
  const stageRef = useRef<Konva.Stage>(null);
  const canvasAreaRef = useRef<HTMLDivElement>(null);

  // The drawings covering the room, closest first (Setup › Layout Drawings). Markup is drawn on one of them: the one
  // it was drawn on before if that still covers the room, else the closest; the picker switches between them.
  const { data: stack = [], isLoading: stackLoading } = useQuery({
    queryKey: ["room-layouts", roomId],
    queryFn: () => getRoomLayouts(roomId),
  });
  const { data: annotation, isLoading: annotationLoading } = useQuery({
    queryKey: ["blueprint-annotation", rungId, roomId, editableContext],
    queryFn: () => getBlueprintAnnotation(rungId, roomId, editableContext),
  });
  const [pickedId, setPickedId] = useState<number | null>(null);
  const savedId = annotation?.layoutDrawingId ?? null;
  const savedStillThere = savedId != null && stack.some((d) => d.id === savedId);
  const drawingId = pickedId ?? (savedStillThere ? savedId : stack[0]?.id ?? null);
  const drawing = stack.find((d) => d.id === drawingId) ?? null;
  const { data: blueprint, isLoading: fileLoading } = useQuery({
    queryKey: ["layout-file", drawingId],
    queryFn: () => getLayoutFile(drawingId as number),
    enabled: drawingId != null,
  });
  const blueprintLoading = stackLoading || (drawingId != null && fileLoading);
  const { data: referenceAnnotation } = useQuery({
    queryKey: ["blueprint-annotation", rungId, roomId, referenceContext],
    queryFn: () => getBlueprintAnnotation(rungId, roomId, referenceContext!),
    enabled: !!referenceContext,
  });
  const referenceShapes = useMemo<Shape[]>(() => {
    if (!referenceAnnotation?.shapesJson) return [];
    try {
      return JSON.parse(referenceAnnotation.shapesJson) as Shape[];
    } catch {
      return [];
    }
  }, [referenceAnnotation]);

  // naturalImage is the loaded HTMLImageElement at its own pixel size;
  // image/imageSize is what's actually handed to Konva, scaled down to fit
  // whatever room canvasAreaRef actually has available (tracked via
  // ResizeObserver below) — both width AND height are constrained so the
  // whole blueprint is always visible with no page/canvas scrolling.
  const [naturalImage, setNaturalImage] = useState<HTMLImageElement | null>(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [history, setHistory] = useState<Shape[][]>([[]]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(CONTEXT_DEFAULT_COLOR[editableContext]);
  const [strokeWidth, setStrokeWidth] = useState(3);
  const [hydrated, setHydrated] = useState(false);
  const drawingShapeId = useRef<string | null>(null);

  const isPdf = blueprint?.mimeType === "application/pdf";
  const [pdfPages, setPdfPages] = useState(0);
  const [pdfError, setPdfError] = useState<string | null>(null);

  // Load the drawing into a plain HTMLImageElement for Konva: a JPG/PNG as it is, a PDF as a picture of its first page.
  useEffect(() => {
    if (!blueprint) return;
    let cancelled = false;
    setPdfError(null);
    setPdfPages(0);
    const show = (src: string) => {
      const img = new window.Image();
      img.onload = () => { if (!cancelled) setNaturalImage(img); };
      img.src = src;
    };
    if (isPdf) {
      pdfFirstPage(blueprint.dataBase64)
        .then(({ src, pages }) => { if (!cancelled) { setPdfPages(pages); show(src); } })
        .catch((e: Error) => { if (!cancelled) setPdfError(e.message || "The PDF could not be read."); });
    } else {
      show(`data:${blueprint.mimeType};base64,${blueprint.dataBase64}`);
    }
    return () => { cancelled = true; };
  }, [blueprint, isPdf]);

  // Track the canvas area's actual available box — it mounts as soon as
  // the blueprint/annotation queries resolve (not gated on the image being
  // ready), so this can measure it before the image itself has loaded.
  useEffect(() => {
    const el = canvasAreaRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setContainerSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [blueprintLoading, annotationLoading, blueprint, pdfError]);

  // Fit the natural image into whatever space is actually available —
  // capped at 1 (never upscale a small blueprint past its real resolution).
  useEffect(() => {
    if (!naturalImage || containerSize.width === 0 || containerSize.height === 0) return;
    const scale = Math.min(containerSize.width / naturalImage.width, containerSize.height / naturalImage.height, 1);
    setImageSize({ width: naturalImage.width * scale, height: naturalImage.height * scale });
    setImage(naturalImage);
  }, [naturalImage, containerSize]);

  // Hydrate saved shapes once — waits on imageSize too (not just the
  // annotation query) since denormalizing needs the actual display size
  // the canvas ended up fitting to.
  useEffect(() => {
    if (hydrated || annotationLoading || imageSize.width === 0) return;
    if (annotation?.shapesJson) {
      try {
        const normalized = JSON.parse(annotation.shapesJson) as Shape[];
        const parsed = scaleShapes(normalized, imageSize.width, imageSize.height);
        setShapes(parsed);
        setHistory([parsed]);
        setHistoryIndex(0);
      } catch {
        // Corrupt/old data — start blank rather than crash the editor.
      }
    }
    setHydrated(true);
  }, [annotation, annotationLoading, hydrated, imageSize]);

  // When the canvas size changes after the shapes are in (another drawing picked, or the window resized), keep each
  // shape at the same spot relative to the drawing.
  const prevSize = useRef(imageSize);
  useEffect(() => {
    const p = prevSize.current;
    prevSize.current = imageSize;
    if (!hydrated || p.width === 0 || p.height === 0 || imageSize.width === 0) return;
    if (p.width === imageSize.width && p.height === imageSize.height) return;
    const rescale = (list: Shape[]) => scaleShapes(scaleShapes(list, 1 / p.width, 1 / p.height), imageSize.width, imageSize.height);
    setShapes((cur) => rescale(cur));
    setHistory((h) => h.map(rescale));
  }, [imageSize, hydrated]);

  // Reference layer (the other context's markup) — denormalized the same
  // way, recomputed whenever imageSize settles.
  const referenceShapesDisplay = useMemo(
    () => (imageSize.width > 0 ? scaleShapes(referenceShapes, imageSize.width, imageSize.height) : []),
    [referenceShapes, imageSize],
  );

  const pushHistory = (next: Shape[]) => {
    const truncated = history.slice(0, historyIndex + 1);
    const nextHistory = [...truncated, next];
    setHistory(nextHistory);
    setHistoryIndex(nextHistory.length - 1);
  };

  const commitShapes = (next: Shape[]) => {
    setShapes(next);
    pushHistory(next);
  };

  const undo = () => {
    if (historyIndex === 0) return;
    const idx = historyIndex - 1;
    setHistoryIndex(idx);
    setShapes(history[idx]);
  };
  const redo = () => {
    if (historyIndex >= history.length - 1) return;
    const idx = historyIndex + 1;
    setHistoryIndex(idx);
    setShapes(history[idx]);
  };
  const clearAll = () => {
    if (shapes.length === 0) return;
    if (!window.confirm("Clear every marking on this blueprint? This can still be undone.")) return;
    commitShapes([]);
  };

  const handleMouseDown = (e: Konva.KonvaEventObject<MouseEvent>) => {
    const pos = e.target.getStage()?.getPointerPosition();
    if (!pos) return;

    if (tool === "text") {
      const text = window.prompt("Text to place on the blueprint:");
      if (!text || !text.trim()) return;
      commitShapes([...shapes, { id: uid(), type: "text", x: pos.x, y: pos.y, text: text.trim(), fontSize: 16, stroke: color, strokeWidth }]);
      return;
    }

    if (tool === "pin") {
      commitShapes([...shapes, { id: uid(), type: "pin", x: pos.x, y: pos.y, stroke: color, strokeWidth }]);
      return;
    }

    const id = uid();
    drawingShapeId.current = id;
    let newShape: Shape;
    if (tool === "pen") newShape = { id, type: "pen", points: [pos.x, pos.y], stroke: color, strokeWidth };
    else if (tool === "rect") newShape = { id, type: "rect", x: pos.x, y: pos.y, width: 0, height: 0, stroke: color, strokeWidth };
    else if (tool === "arrow") newShape = { id, type: "arrow", points: [pos.x, pos.y, pos.x, pos.y], stroke: color, strokeWidth };
    else newShape = { id, type: "ellipse", x: pos.x, y: pos.y, radiusX: 0, radiusY: 0, stroke: color, strokeWidth };
    setShapes((prev) => [...prev, newShape]);
  };

  const handleMouseMove = (e: Konva.KonvaEventObject<MouseEvent>) => {
    const id = drawingShapeId.current;
    if (!id) return;
    const pos = e.target.getStage()?.getPointerPosition();
    if (!pos) return;
    setShapes((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        if (s.type === "pen") return { ...s, points: [...s.points, pos.x, pos.y] };
        if (s.type === "rect") return { ...s, width: pos.x - s.x, height: pos.y - s.y };
        if (s.type === "arrow") return { ...s, points: [s.points[0], s.points[1], pos.x, pos.y] };
        if (s.type === "ellipse") return { ...s, radiusX: Math.abs(pos.x - s.x), radiusY: Math.abs(pos.y - s.y) };
        return s;
      }),
    );
  };

  const handleMouseUp = () => {
    if (!drawingShapeId.current) return;
    drawingShapeId.current = null;
    // Commit the in-progress shape's final state onto the undo stack.
    setShapes((prev) => {
      pushHistory(prev);
      return prev;
    });
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const normalized = imageSize.width > 0 ? scaleShapes(shapes, 1 / imageSize.width, 1 / imageSize.height) : shapes;
      const shapesJson = JSON.stringify(normalized);
      const thumbnail = stageRef.current
        ? stageRef.current.toDataURL({ pixelRatio: 0.5 }).replace(/^data:image\/png;base64,/, "")
        : null;
      return saveBlueprintAnnotation(rungId, {
        roomId,
        context: editableContext,
        shapesJson,
        thumbnail,
        version: annotation?.version ?? 0,
        layoutDrawingId: drawingId,
      });
    },
    onSuccess: () => {
      toast.success("Blueprint markup saved");
      queryClient.invalidateQueries({ queryKey: ["blueprint-annotation", rungId, roomId, editableContext] });
      onClose();
    },
    onError: (err: any) => toast.error(err.message || "Couldn't save markup"),
  });

  const loading = blueprintLoading || annotationLoading;

  // Portalled straight to <body> — this editor can be opened from deep
  // inside a table row (Reporting page), and a nested position:fixed
  // element only actually covers the real viewport if nothing between it
  // and <body> establishes its own containing block (any ancestor with a
  // transform/filter/perspective, which framer-motion's animated wrappers
  // set inline). Rendering inline here, the modal was visibly clipped to
  // whatever box its nearest such ancestor occupied instead of the full
  // screen — sidebar and table content bled through around/behind it.
  return createPortal(
    <div className="fixed inset-0 z-[70] bg-black/70 flex items-center justify-center p-4 overscroll-contain">
      <div
        className="w-full max-w-6xl h-[94dvh] overflow-hidden flex flex-col bg-card"
        style={{ border: "1.5px solid hsl(var(--foreground))" }}
      >
        <div className="flex items-end justify-between gap-4 px-4 py-3.5 shrink-0 border-b border-foreground">
          <div className="min-w-0">
            <p className={LBL}>Markup · {CONTEXT_LABEL[editableContext]}</p>
            <h2 className="font-heading text-lg font-bold leading-tight text-foreground truncate">{roomLabel || "Layout drawing"}</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-8 h-8 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors">
            <X size={16} />
          </button>
        </div>

        {!loading && (stack.length > 1 || (annotation && savedId != null && !savedStillThere)) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 border-b border-foreground/15 shrink-0 text-xs">
            <label htmlFor="markup-drawing" className={LBL}>Drawing</label>
            <select
              id="markup-drawing"
              value={drawingId ?? ""}
              onChange={(e) => {
                const next = Number(e.target.value);
                if (shapes.length && !window.confirm("Your markup stays where it is drawn and moves onto the other drawing. Switch?")) return;
                setPickedId(next);
              }}
              className="h-8 border border-foreground/40 bg-card px-2 text-xs text-foreground focus:outline-none focus:border-foreground"
            >
              {stack.map((d, i) => (
                <option key={d.id} value={d.id}>
                  {LEVEL_LABEL[d.level]} · {d.scopeLabel}{i === 0 ? " (shown first)" : ""}
                </option>
              ))}
            </select>
            {annotation && savedId != null && !savedStillThere ? (
              <span className="text-muted-foreground">The drawing this markup was drawn on has been removed; it now sits on the {drawing ? drawing.scopeLabel : "room's"} drawing.</span>
            ) : drawing && stack[0] && drawing.id !== stack[0].id ? (
              <span className="text-muted-foreground">The room shows the {LEVEL_LABEL[stack[0].level].toLowerCase()} drawing first; this markup is on the {LEVEL_LABEL[drawing.level].toLowerCase()} one.</span>
            ) : null}
          </div>
        )}

        {loading ? (
          <div className="flex-1 flex items-center justify-center py-20">
            <Loader2 size={22} className="animate-spin text-muted-foreground" />
          </div>
        ) : !blueprint ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 py-20 text-center px-6">
            <FileText size={24} className="text-muted-foreground" />
            <p className="text-sm text-muted-foreground max-w-md">
              No layout drawing covers this room yet. Add one in Setup › Layout Drawings, for the project, block, floor, unit or this room, then mark it up here.
            </p>
          </div>
        ) : pdfError ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 py-20 text-center px-6">
            <FileText size={24} className="text-destructive" />
            <p className="text-sm text-destructive max-w-md">This PDF could not be shown: {pdfError}</p>
          </div>
        ) : (
          <>
            {/* Toolbar */}
            <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 border-b border-foreground/15 shrink-0">
              <div className="flex items-center border border-foreground/40">
                {TOOLS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    title={t.label}
                    aria-label={t.label}
                    aria-pressed={tool === t.id}
                    onClick={() => setTool(t.id)}
                    className={`w-8 h-8 flex items-center justify-center transition-colors ${tool === t.id ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground hover:bg-primary/10"}`}
                  >
                    <t.icon size={14} />
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    title={c}
                    aria-label={`Colour ${c}`}
                    aria-pressed={color === c}
                    onClick={() => setColor(c)}
                    className={`w-5 h-5 border ${color === c ? "border-foreground outline outline-1 outline-offset-2 outline-foreground" : "border-foreground/30"}`}
                    style={{ background: c }}
                  />
                ))}
              </div>

              <label className="flex items-center gap-2">
                <span className={LBL}>Line</span>
                <select
                  value={strokeWidth}
                  onChange={(e) => setStrokeWidth(Number(e.target.value))}
                  className="h-8 border border-foreground/40 bg-card px-2 text-xs text-foreground font-heading tabular-nums focus:outline-none focus:border-foreground"
                >
                  {[1, 2, 3, 5, 8].map((w) => (
                    <option key={w} value={w}>{w}px</option>
                  ))}
                </select>
              </label>

              <div className="flex items-center gap-1 ml-auto">
                <button type="button" onClick={undo} disabled={historyIndex === 0} title="Undo" aria-label="Undo" className={`${ICON_KEY} border-transparent text-muted-foreground hover:text-foreground hover:border-foreground`}>
                  <Undo2 size={14} />
                </button>
                <button type="button" onClick={redo} disabled={historyIndex >= history.length - 1} title="Redo" aria-label="Redo" className={`${ICON_KEY} border-transparent text-muted-foreground hover:text-foreground hover:border-foreground`}>
                  <Redo2 size={14} />
                </button>
                <button type="button" onClick={clearAll} title="Clear all" aria-label="Clear all" className={`${ICON_KEY} border-transparent text-muted-foreground hover:text-destructive hover:border-destructive`}>
                  <Trash2 size={14} />
                </button>
              </div>
            </div>

            {(annotation?.updatedBy || (referenceContext && referenceShapesDisplay.length > 0) || pdfPages > 1) && (
              <div className="px-4 py-1.5 border-b border-foreground/15 shrink-0 flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.6875rem] text-muted-foreground">
                {annotation?.updatedBy && (
                  <p>
                    Last marked up by <span className="font-medium text-foreground">{annotation.updatedBy}</span>
                    {annotation.updatedAt && <> on <span className="font-heading tabular-nums">{fmtIstDateTime(annotation.updatedAt)}</span></>}
                  </p>
                )}
                {pdfPages > 1 && <p>This PDF has <span className="font-heading tabular-nums">{pdfPages}</span> pages; page 1 is shown and marked up.</p>}
                {referenceContext && referenceShapesDisplay.length > 0 && (
                  <p className="flex items-center gap-1.5">
                    <span className="inline-block w-2.5 h-2.5 shrink-0" style={{ background: REFERENCE_COLOR, opacity: REFERENCE_OPACITY }} />
                    Grey markup underneath is {CONTEXT_LABEL[referenceContext]}'s, locked, for reference only
                  </p>
                )}
              </div>
            )}

            {/* Canvas — sized exactly to fit this box (see the ResizeObserver
                effect above), so nothing here ever needs to scroll. */}
            <div ref={canvasAreaRef} className="flex-1 min-h-0 overflow-hidden flex items-center justify-center bg-foreground/5 p-4">
              {imageSize.width === 0 ? (
                <Loader2 size={20} className="animate-spin text-muted-foreground" />
              ) : (
                <Stage
                  ref={stageRef}
                  width={imageSize.width}
                  height={imageSize.height}
                  onMouseDown={handleMouseDown}
                  onMouseMove={handleMouseMove}
                  onMouseUp={handleMouseUp}
                  className="border border-foreground/40 bg-white"
                  style={{ cursor: "crosshair" }}
                >
                  <Layer listening={false}>
                    {image && <KonvaImage image={image} width={imageSize.width} height={imageSize.height} />}
                  </Layer>
                  {referenceContext && referenceShapesDisplay.length > 0 && (
                    <Layer listening={false} opacity={REFERENCE_OPACITY}>
                      {referenceShapesDisplay.map((s) => {
                        if (s.type === "pen") return <Line key={s.id} points={s.points} stroke={REFERENCE_COLOR} strokeWidth={s.strokeWidth} tension={0.4} lineCap="round" lineJoin="round" />;
                        if (s.type === "rect") return <Rect key={s.id} x={s.x} y={s.y} width={s.width} height={s.height} stroke={REFERENCE_COLOR} strokeWidth={s.strokeWidth} />;
                        if (s.type === "arrow") return <Arrow key={s.id} points={s.points} stroke={REFERENCE_COLOR} fill={REFERENCE_COLOR} strokeWidth={s.strokeWidth} />;
                        if (s.type === "ellipse") return <Ellipse key={s.id} x={s.x} y={s.y} radiusX={s.radiusX} radiusY={s.radiusY} stroke={REFERENCE_COLOR} strokeWidth={s.strokeWidth} />;
                        if (s.type === "pin") return <PinGlyph key={s.id} s={s} colorOverride={REFERENCE_COLOR} />;
                        return <Text key={s.id} x={s.x} y={s.y} text={s.text} fontSize={s.fontSize} fill={REFERENCE_COLOR} />;
                      })}
                    </Layer>
                  )}
                  <Layer>
                    {shapes.map((s) => {
                      if (s.type === "pen") return <Line key={s.id} points={s.points} stroke={s.stroke} strokeWidth={s.strokeWidth} tension={0.4} lineCap="round" lineJoin="round" />;
                      if (s.type === "rect") return <Rect key={s.id} x={s.x} y={s.y} width={s.width} height={s.height} stroke={s.stroke} strokeWidth={s.strokeWidth} />;
                      if (s.type === "arrow") return <Arrow key={s.id} points={s.points} stroke={s.stroke} fill={s.stroke} strokeWidth={s.strokeWidth} />;
                      if (s.type === "ellipse") return <Ellipse key={s.id} x={s.x} y={s.y} radiusX={s.radiusX} radiusY={s.radiusY} stroke={s.stroke} strokeWidth={s.strokeWidth} />;
                      if (s.type === "pin") return <PinGlyph key={s.id} s={s} />;
                      return <Text key={s.id} x={s.x} y={s.y} text={s.text} fontSize={s.fontSize} fill={s.stroke} />;
                    })}
                  </Layer>
                </Stage>
              )}
            </div>
          </>
        )}

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-foreground shrink-0">
          <button type="button" onClick={onClose} className={`${KEY_LINE} h-9 px-4 flex-1 sm:flex-none`}>
            Close
          </button>
          {blueprint && !pdfError && (
            <button
              type="button"
              onClick={() => saveMutation.mutate()}
              disabled={saveMutation.isPending || imageSize.width === 0}
              className={`${KEY_INK} h-9 px-5 flex-1 sm:flex-none whitespace-nowrap`}
            >
              {saveMutation.isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              {saveMutation.isPending ? "Saving…" : "Save markup"}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
