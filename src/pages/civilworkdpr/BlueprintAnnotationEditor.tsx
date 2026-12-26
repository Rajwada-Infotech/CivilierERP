import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Stage, Layer, Group, Image as KonvaImage, Line, Rect, Ellipse, Arrow, Text, Circle as KonvaCircle, Label, Tag, Transformer,
} from "react-konva";
import type Konva from "konva";
import {
  X, Pencil, Square, MoveUpRight, Circle, Type, MapPin, Undo2, Redo2, Trash2, Save, Loader2, FileText,
  MousePointer2, Hand, Highlighter, Minus, Ruler, MessageSquare, XIcon, Eraser, ZoomIn, ZoomOut, Maximize2,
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
// Only this editor reads ShapesJson; every other screen shows the saved thumbnail, so new types are safe to add.
interface ShapeBase {
  id: string;
  stroke: string;
  strokeWidth: number;
}
interface PenShape extends ShapeBase { type: "pen"; points: number[]; }
interface HighlightShapeT extends ShapeBase { type: "highlight"; points: number[]; }
interface LineShapeT extends ShapeBase { type: "line"; points: number[]; }
interface RectShapeT extends ShapeBase { type: "rect"; x: number; y: number; width: number; height: number; }
interface ArrowShapeT extends ShapeBase { type: "arrow"; points: number[]; }
interface EllipseShapeT extends ShapeBase { type: "ellipse"; x: number; y: number; radiusX: number; radiusY: number; }
interface TextShapeT extends ShapeBase { type: "text"; x: number; y: number; text: string; fontSize: number; }
// A single click, not a drag — x/y is the exact point being marked (the
// pin's tip), same one-click-to-place pattern as the Text tool.
interface PinShapeT extends ShapeBase { type: "pin"; x: number; y: number; }
// A cross on one spot (a defect, something to remove), placed with one click like the pin.
interface CrossShapeT extends ShapeBase { type: "cross"; x: number; y: number; }
// A measured line: end ticks and a label (e.g. "3200") at its middle.
interface DimensionShapeT extends ShapeBase { type: "dimension"; points: number[]; text: string; fontSize: number; }
// An arrow from a note to the spot it is about: points = [tip x, tip y, note x, note y].
interface CalloutShapeT extends ShapeBase { type: "callout"; points: number[]; text: string; fontSize: number; }
type Shape =
  | PenShape | HighlightShapeT | LineShapeT | RectShapeT | ArrowShapeT | EllipseShapeT | TextShapeT | PinShapeT
  | CrossShapeT | DimensionShapeT | CalloutShapeT;

type Tool =
  | "select" | "hand" | "pen" | "highlight" | "line" | "arrow" | "rect" | "ellipse"
  | "text" | "callout" | "dimension" | "pin" | "cross" | "eraser";

// Grouped as the toolbar shows them: moving around, drawing, labelling, removing.
const TOOL_GROUPS: { id: Tool; icon: React.ElementType; label: string; key: string }[][] = [
  [
    { id: "select", icon: MousePointer2, label: "Select and move (Delete removes it)", key: "v" },
    { id: "hand", icon: Hand, label: "Pan the drawing", key: "h" },
  ],
  [
    { id: "pen", icon: Pencil, label: "Freehand", key: "p" },
    { id: "highlight", icon: Highlighter, label: "Highlighter", key: "g" },
    { id: "line", icon: Minus, label: "Straight line", key: "l" },
    { id: "arrow", icon: MoveUpRight, label: "Arrow", key: "a" },
    { id: "rect", icon: Square, label: "Rectangle", key: "r" },
    { id: "ellipse", icon: Circle, label: "Ellipse", key: "o" },
  ],
  [
    { id: "text", icon: Type, label: "Text", key: "t" },
    { id: "callout", icon: MessageSquare, label: "Callout: drag from the spot to where the note goes", key: "c" },
    { id: "dimension", icon: Ruler, label: "Dimension: drag along the length, then type it", key: "d" },
    { id: "pin", icon: MapPin, label: "Location pin", key: "i" },
    { id: "cross", icon: XIcon, label: "Cross mark", key: "x" },
  ],
  [{ id: "eraser", icon: Eraser, label: "Eraser: click a marking to remove it", key: "e" }],
];
const DRAG_TOOLS = new Set<Tool>(["pen", "highlight", "line", "arrow", "rect", "ellipse", "dimension", "callout"]);

const COLORS = ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7", "#ffffff", "#000000"];
const TEXT_SIZES = [12, 16, 20, 28, 36];
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
// Gap left around the drawing when the whole of it is shown.
const FIT_GAP = 6;
const HIGHLIGHT_OPACITY = 0.35;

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
// Toolbar keys: on a phone each fills a cell of the two-row grid; from sm up they are square keys.
const TOOL_KEY = "h-9 w-full sm:h-8 sm:w-8 flex items-center justify-center transition-colors disabled:opacity-30 disabled:cursor-not-allowed";
const SELECT_INPUT = "h-8 border border-foreground/40 bg-card px-2 text-xs text-foreground font-heading tabular-nums focus:outline-none focus:border-foreground";

function uid() {
  return typeof crypto.randomUUID === "function" ? crypto.randomUUID() : Math.random().toString(36).slice(2);
}

const hasPoints = (s: Shape): s is PenShape | HighlightShapeT | LineShapeT | ArrowShapeT | DimensionShapeT | CalloutShapeT =>
  "points" in s;

// Shapes are drawn (and kept in local state) in Stage/display-pixel
// coordinates, which depend on how large the canvas happens to render at
// that moment — itself a function of the viewport. Persisted JSON instead
// stores 0..1 coordinates normalized to the image's own natural width/
// height, which never changes, so a save from a small window and a load
// on a large one (or the reference-context layer loaded from a different
// session entirely) still land in the same spot on the blueprint.
function scaleShapes(shapes: Shape[], sx: number, sy: number): Shape[] {
  return shapes.map((s) => {
    if (hasPoints(s)) return { ...s, points: s.points.map((v, i) => (i % 2 === 0 ? v * sx : v * sy)) };
    if (s.type === "rect") return { ...s, x: s.x * sx, y: s.y * sy, width: s.width * sx, height: s.height * sy };
    if (s.type === "ellipse") return { ...s, x: s.x * sx, y: s.y * sy, radiusX: s.radiusX * sx, radiusY: s.radiusY * sy };
    return { ...s, x: s.x * sx, y: s.y * sy };
  });
}

/** The same shape moved by dx, dy (Select tool). */
function moveShape(s: Shape, dx: number, dy: number): Shape {
  if (hasPoints(s)) return { ...s, points: s.points.map((v, i) => v + (i % 2 === 0 ? dx : dy)) };
  return { ...s, x: s.x + dx, y: s.y + dy };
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

// Width of a label in Konva's default face (Arial), to centre it on a dimension line.
let measureCtx: CanvasRenderingContext2D | null = null;
function textWidth(text: string, size: number) {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * size * 0.56;
  measureCtx.font = `${size}px Arial`;
  return measureCtx.measureText(text).width;
}

/** One marking as Konva nodes. `color` overrides its own colour (the grey reference layer). */
function ShapeNodes({ s, color }: { s: Shape; color?: string }) {
  const c = color ?? s.stroke;
  const w = s.strokeWidth;
  const hit = Math.max(12, w + 8);
  switch (s.type) {
    case "pen":
      return <Line points={s.points} stroke={c} strokeWidth={w} tension={0.4} lineCap="round" lineJoin="round" hitStrokeWidth={hit} />;
    case "highlight":
      return <Line points={s.points} stroke={c} strokeWidth={w * 5} opacity={HIGHLIGHT_OPACITY} tension={0.4} lineCap="round" lineJoin="round" hitStrokeWidth={w * 5} />;
    case "line":
      return <Line points={s.points} stroke={c} strokeWidth={w} lineCap="round" hitStrokeWidth={hit} />;
    case "arrow":
      return <Arrow points={s.points} stroke={c} fill={c} strokeWidth={w} hitStrokeWidth={hit} />;
    case "rect":
      return <Rect x={s.x} y={s.y} width={s.width} height={s.height} stroke={c} strokeWidth={w} hitStrokeWidth={hit} />;
    case "ellipse":
      return <Ellipse x={s.x} y={s.y} radiusX={s.radiusX} radiusY={s.radiusY} stroke={c} strokeWidth={w} hitStrokeWidth={hit} />;
    case "pin":
      return <PinGlyph s={s} colorOverride={color} />;
    case "cross": {
      const r = 6 + w * 2;
      return (
        <>
          <Line points={[s.x - r, s.y - r, s.x + r, s.y + r]} stroke={c} strokeWidth={w} lineCap="round" hitStrokeWidth={hit} />
          <Line points={[s.x + r, s.y - r, s.x - r, s.y + r]} stroke={c} strokeWidth={w} lineCap="round" hitStrokeWidth={hit} />
        </>
      );
    }
    case "dimension": {
      const [x1, y1, x2, y2] = s.points;
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      const t = 6 + w; // half the tick length, across the line
      const nx = (-(y2 - y1) / len) * t;
      const ny = ((x2 - x1) / len) * t;
      return (
        <>
          <Arrow points={[x1, y1, x2, y2]} stroke={c} fill={c} strokeWidth={w} pointerAtBeginning pointerLength={6 + w} pointerWidth={6 + w} hitStrokeWidth={hit} />
          <Line points={[x1 - nx, y1 - ny, x1 + nx, y1 + ny]} stroke={c} strokeWidth={w} />
          <Line points={[x2 - nx, y2 - ny, x2 + nx, y2 + ny]} stroke={c} strokeWidth={w} />
          {s.text && (
            // Centred on the line, breaking it, as on a drawing.
            <Label x={(x1 + x2) / 2} y={(y1 + y2) / 2} offsetX={textWidth(s.text, s.fontSize) / 2 + 3} offsetY={s.fontSize / 2 + 3}>
              <Tag fill="#ffffff" />
              <Text text={s.text} fontSize={s.fontSize} fill={c} padding={3} />
            </Label>
          )}
        </>
      );
    }
    case "callout": {
      const [tx, ty, nx, ny] = s.points;
      return (
        <>
          <Arrow points={[nx, ny, tx, ty]} stroke={c} fill={c} strokeWidth={w} hitStrokeWidth={hit} />
          <Label x={nx} y={ny}>
            <Tag fill="#ffffff" stroke={c} strokeWidth={Math.max(1, w / 1.5)} />
            <Text text={s.text} fontSize={s.fontSize} fill={c} padding={5} />
          </Label>
        </>
      );
    }
    default:
      return <Text x={s.x} y={s.y} text={s.text} fontSize={s.fontSize} fill={c} />;
  }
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
  // it was drawn on before, even if that has since been replaced or removed; new markup starts on the
  // one the other context's markup is on (so both line up), else the closest. The picker switches.
  const { data: stack = [], isLoading: stackLoading } = useQuery({
    queryKey: ["room-layouts", roomId],
    queryFn: () => getRoomLayouts(roomId),
  });
  const { data: annotation, isLoading: annotationLoading } = useQuery({
    queryKey: ["blueprint-annotation", rungId, roomId, editableContext],
    queryFn: () => getBlueprintAnnotation(rungId, roomId, editableContext),
  });
  const { data: referenceAnnotation, isLoading: referenceLoading } = useQuery({
    queryKey: ["blueprint-annotation", rungId, roomId, referenceContext],
    queryFn: () => getBlueprintAnnotation(rungId, roomId, referenceContext!),
    enabled: !!referenceContext,
  });
  const [pickedId, setPickedId] = useState<number | null>(null);
  const savedId = annotation?.layoutDrawingId ?? null;
  const savedStillThere = savedId != null && stack.some((d) => d.id === savedId);
  const referenceId = referenceAnnotation?.shapesJson ? referenceAnnotation.layoutDrawingId ?? null : null;
  const drawingId = pickedId ?? savedId ?? (stack.some((d) => d.id === referenceId) ? referenceId : stack[0]?.id) ?? null;
  const referenceElsewhere = referenceId != null && referenceId !== drawingId;
  const drawing = stack.find((d) => d.id === drawingId) ?? null;
  const { data: blueprint, isLoading: fileLoading } = useQuery({
    queryKey: ["layout-file", drawingId],
    queryFn: () => getLayoutFile(drawingId as number),
    enabled: drawingId != null,
  });
  const blueprintLoading = stackLoading || (drawingId != null && fileLoading);
  const referenceShapes = useMemo<Shape[]>(() => {
    // Drawn on another sheet: its marks would land in the wrong places on this one.
    if (!referenceAnnotation?.shapesJson || referenceElsewhere) return [];
    try {
      return JSON.parse(referenceAnnotation.shapesJson) as Shape[];
    } catch {
      return [];
    }
  }, [referenceAnnotation, referenceElsewhere]);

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
  const [textSize, setTextSize] = useState(16);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // View only (not saved): zoom 1 fits the whole drawing; pan is where the drawing's corner sits in the canvas area.
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [hydrated, setHydrated] = useState(false);
  const drawingShapeId = useRef<string | null>(null);
  // Two fingers zoom and move the drawing: the spacing and zoom they began with, and the drawing point between them.
  const pinch = useRef<{ distance: number; zoom: number; x: number; y: number } | null>(null);
  const pinched = useRef(false);
  // A finger's text, pin or cross waits until it lifts, in case a second finger makes it a pinch.
  const tapAt = useRef<{ x: number; y: number } | null>(null);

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
  }, [blueprintLoading, annotationLoading, referenceLoading, blueprint, pdfError]);

  // Fit the natural image into whatever space is actually available —
  // capped at 1 (never upscale a small blueprint past its real resolution).
  useEffect(() => {
    if (!naturalImage || containerSize.width <= FIT_GAP * 2 || containerSize.height <= FIT_GAP * 2) return;
    const scale = Math.min((containerSize.width - FIT_GAP * 2) / naturalImage.width, (containerSize.height - FIT_GAP * 2) / naturalImage.height, 1);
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

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [imageSize.width, imageSize.height]);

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

  // The pointer in drawing coordinates (undoing the view's zoom and pan), and whether it is on the drawing itself.
  const pointer = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    const p = e.target.getStage()?.getRelativePointerPosition();
    if (!p) return null;
    const x = Math.min(imageSize.width, Math.max(0, p.x));
    const y = Math.min(imageSize.height, Math.max(0, p.y));
    return { x, y, inside: x === p.x && y === p.y };
  };

  const askText = (question: string, current = "") => {
    const text = window.prompt(question, current);
    return text && text.trim() ? text.trim() : null;
  };

  const placeAt = (pos: { x: number; y: number }) => {
    if (tool === "text") {
      const text = askText("Text to place on the drawing:");
      if (text) commitShapes([...shapes, { id: uid(), type: "text", x: pos.x, y: pos.y, text, fontSize: textSize, stroke: color, strokeWidth }]);
    } else if (tool === "pin" || tool === "cross") {
      commitShapes([...shapes, { id: uid(), type: tool, x: pos.x, y: pos.y, stroke: color, strokeWidth }]);
    }
  };

  const handlePointerDown = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (tool === "hand" || tool === "eraser") return;
    if (tool === "select") {
      if (e.target === e.target.getStage() || e.target.getParent()?.nodeType === "Layer" && e.target.className === "Image") setSelectedId(null);
      return;
    }
    const pos = pointer(e);
    if (!pos?.inside) return;

    if (tool === "text" || tool === "pin" || tool === "cross") {
      if ("touches" in e.evt) tapAt.current = pos;
      else placeAt(pos);
      return;
    }
    if (!DRAG_TOOLS.has(tool)) return;

    const id = uid();
    drawingShapeId.current = id;
    const base = { id, stroke: color, strokeWidth };
    const two = [pos.x, pos.y, pos.x, pos.y];
    let newShape: Shape;
    if (tool === "pen" || tool === "highlight") newShape = { ...base, type: tool, points: [pos.x, pos.y] };
    else if (tool === "line" || tool === "arrow") newShape = { ...base, type: tool, points: two };
    else if (tool === "dimension" || tool === "callout") newShape = { ...base, type: tool, points: two, text: "", fontSize: textSize };
    else if (tool === "rect") newShape = { ...base, type: "rect", x: pos.x, y: pos.y, width: 0, height: 0 };
    else newShape = { ...base, type: "ellipse", x: pos.x, y: pos.y, radiusX: 0, radiusY: 0 };
    setShapes((prev) => [...prev, newShape]);
  };

  const handlePointerMove = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    const id = drawingShapeId.current;
    if (!id) return;
    const pos = pointer(e);
    if (!pos) return;
    setShapes((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        if (s.type === "pen" || s.type === "highlight") return { ...s, points: [...s.points, pos.x, pos.y] };
        if (hasPoints(s)) return { ...s, points: [s.points[0], s.points[1], pos.x, pos.y] };
        if (s.type === "rect") return { ...s, width: pos.x - s.x, height: pos.y - s.y };
        if (s.type === "ellipse") return { ...s, radiusX: Math.abs(pos.x - s.x), radiusY: Math.abs(pos.y - s.y) };
        return s;
      }),
    );
  };

  const handlePointerUp = () => {
    const id = drawingShapeId.current;
    if (!id) return;
    drawingShapeId.current = null;
    const drawn = shapes.find((s) => s.id === id);
    let next = shapes;
    // A dimension or callout needs its words; a click without a drag, or a cancelled question, drops it.
    if (drawn && (drawn.type === "dimension" || drawn.type === "callout")) {
      const [x1, y1, x2, y2] = drawn.points;
      const long = Math.hypot(x2 - x1, y2 - y1) >= 6;
      const text = long ? askText(drawn.type === "dimension" ? "Length to show (e.g. 3200 mm):" : "Note:") : null;
      next = text ? shapes.map((s) => (s.id === id ? { ...drawn, text } : s)) : shapes.filter((s) => s.id !== id);
      setShapes(next);
    }
    // Commit the in-progress shape's final state onto the undo stack.
    pushHistory(next);
  };

  const removeShape = (id: string) => {
    commitShapes(shapes.filter((s) => s.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  // Select tool: a marking is dragged as a group; when let go, the move goes into the marking itself.
  const handleShapeDragEnd = (id: string, e: Konva.KonvaEventObject<DragEvent>) => {
    e.cancelBubble = true;
    const g = e.target;
    const dx = g.x();
    const dy = g.y();
    g.position({ x: 0, y: 0 });
    if (dx || dy) commitShapes(shapes.map((s) => (s.id === id ? moveShape(s, dx, dy) : s)));
  };

  // Double-click a text, dimension or callout with the Select tool to change its words.
  const editShapeText = (id: string) => {
    const s = shapes.find((x) => x.id === id);
    if (!s || !("text" in s)) return;
    const text = askText("Change the text:", s.text);
    if (text && text !== s.text) commitShapes(shapes.map((x) => (x.id === id ? { ...x, text } as Shape : x)));
  };

  // ── View: zoom and pan (not saved) ──
  // The stage fills the canvas area. A drawing smaller than the area sits in its middle; a larger one can't be
  // moved past its own edges.
  const place = (at: { x: number; y: number }, z: number) => {
    const along = (v: number, area: number, size: number) => (size <= area ? (area - size) / 2 : Math.min(0, Math.max(area - size, v)));
    return {
      x: along(at.x, containerSize.width, imageSize.width * z),
      y: along(at.y, containerSize.height, imageSize.height * z),
    };
  };
  const view = place(pan, zoom);

  const zoomTo = (nextZoom: number, at?: { x: number; y: number }) => {
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
    const centre = at ?? { x: containerSize.width / 2, y: containerSize.height / 2 };
    setPan(place({
      x: centre.x - ((centre.x - view.x) / zoom) * z,
      y: centre.y - ((centre.y - view.y) / zoom) * z,
    }, z));
    setZoom(z);
  };

  const handleWheel = (e: Konva.KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault();
    const at = e.target.getStage()?.getPointerPosition() ?? undefined;
    zoomTo(zoom * (e.evt.deltaY > 0 ? 1 / 1.2 : 1.2), at);
  };

  const fingers = (evt: TouchEvent) => {
    const box = stageRef.current!.container().getBoundingClientRect();
    const [a, b] = [evt.touches[0], evt.touches[1]];
    return {
      distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
      x: (a.clientX + b.clientX) / 2 - box.left,
      y: (a.clientY + b.clientY) / 2 - box.top,
    };
  };

  const handleTouchStart = (e: Konva.KonvaEventObject<TouchEvent>) => {
    const stage = stageRef.current;
    if (!stage || e.evt.touches.length < 2) {
      pinch.current = null;
      pinched.current = false;
      handlePointerDown(e);
      return;
    }
    if (pinch.current) return;
    // Whatever the first finger had begun is dropped.
    tapAt.current = null;
    const begun = drawingShapeId.current;
    drawingShapeId.current = null;
    if (begun) setShapes((prev) => prev.filter((x) => x.id !== begun));
    groupRefs.current.forEach((g) => { if (g.isDragging()) g.position({ x: 0, y: 0 }); });
    // The box around a selected marking has a drag of its own, so stop every one.
    [stage, ...stage.find((n: Konva.Node) => n.isDragging())].forEach((n) => { if (n.isDragging()) n.stopDrag(); });
    const f = fingers(e.evt);
    pinch.current = { distance: f.distance, zoom, x: (f.x - stage.x()) / zoom, y: (f.y - stage.y()) / zoom };
    pinched.current = true;
  };

  const handleTouchMove = (e: Konva.KonvaEventObject<TouchEvent>) => {
    const start = pinch.current;
    if (!start) { handlePointerMove(e); return; }
    if (e.evt.touches.length < 2) return;
    const f = fingers(e.evt);
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, start.zoom * (f.distance / start.distance)));
    setPan(place({ x: f.x - start.x * z, y: f.y - start.y * z }, z));
    setZoom(z);
  };

  const handleTouchEnd = (e: Konva.KonvaEventObject<TouchEvent>) => {
    if (pinch.current) {
      if (e.evt.touches.length < 2) pinch.current = null;
      return;
    }
    const tap = tapAt.current;
    tapAt.current = null;
    if (tap) placeAt(tap);
    else handlePointerUp();
  };

  // Keyboard: Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) undo and redo, Delete removes the selected marking, letters pick tools.
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && ev.key.toLowerCase() === "z") { ev.preventDefault(); if (ev.shiftKey) redo(); else undo(); return; }
      if (mod && ev.key.toLowerCase() === "y") { ev.preventDefault(); redo(); return; }
      if ((ev.key === "Delete" || ev.key === "Backspace") && selectedId) { ev.preventDefault(); removeShape(selectedId); return; }
      if (mod || ev.altKey) return;
      const t = TOOL_GROUPS.flat().find((x) => x.key === ev.key.toLowerCase());
      if (t) setTool(t.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => { if (tool !== "select") setSelectedId(null); }, [tool]);

  // The selected marking gets a box around it (a Transformer with resizing and rotating off).
  const groupRefs = useRef(new Map<string, Konva.Group>());
  const transformerRef = useRef<Konva.Transformer>(null);
  useEffect(() => {
    const tr = transformerRef.current;
    if (!tr) return;
    const node = selectedId ? groupRefs.current.get(selectedId) : undefined;
    tr.nodes(node ? [node] : []);
    tr.getLayer()?.batchDraw();
  }, [selectedId, shapes]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const normalized = imageSize.width > 0 ? scaleShapes(shapes, 1 / imageSize.width, 1 / imageSize.height) : shapes;
      const shapesJson = JSON.stringify(normalized);
      let thumbnail: string | null = null;
      const stage = stageRef.current;
      if (stage) {
        // The thumbnail is the whole drawing, whatever the zoom, without the selection glow.
        const keep = { scale: stage.scale(), position: stage.position() };
        stage.scale({ x: 1, y: 1 });
        stage.position({ x: 0, y: 0 });
        stage.find(".selected-glow").forEach((n) => n.visible(false));
        thumbnail = stage.toDataURL({ x: 0, y: 0, width: imageSize.width, height: imageSize.height, pixelRatio: 0.5 }).replace(/^data:image\/png;base64,/, "");
        stage.find(".selected-glow").forEach((n) => n.visible(true));
        stage.scale(keep.scale);
        stage.position(keep.position);
      }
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

  const loading = blueprintLoading || annotationLoading || referenceLoading;

  // Portalled straight to <body> — this editor can be opened from deep
  // inside a table row (Reporting page), and a nested position:fixed
  // element only actually covers the real viewport if nothing between it
  // and <body> establishes its own containing block (any ancestor with a
  // transform/filter/perspective, which framer-motion's animated wrappers
  // set inline). Rendering inline here, the modal was visibly clipped to
  // whatever box its nearest such ancestor occupied instead of the full
  // screen — sidebar and table content bled through around/behind it.
  return createPortal(
    <div className="fixed inset-0 z-[70] bg-black/70 flex items-center justify-center sm:p-2 overscroll-contain">
      <div
        className="w-full h-full overflow-hidden flex flex-col bg-card"
        style={{ border: "1.5px solid hsl(var(--foreground))" }}
      >
        <div className="flex items-center justify-between gap-3 px-3 py-1.5 sm:px-4 sm:py-2 shrink-0 border-b border-foreground">
          <div className="min-w-0">
            <p className={LBL}>Markup · {CONTEXT_LABEL[editableContext]}</p>
            <h2 title={roomLabel} className="font-heading text-base font-bold leading-tight text-foreground truncate">{roomLabel || "Layout drawing"}</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 sm:w-8 sm:h-8 shrink-0 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors">
            <X size={16} />
          </button>
        </div>

        {!loading && (stack.length > 1 || referenceElsewhere || (annotation && savedId != null && !savedStillThere)) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 sm:px-4 border-b border-foreground/15 shrink-0 text-xs">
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
              {savedId != null && !savedStillThere && (
                <option value={savedId}>Earlier drawing{drawingId === savedId && blueprint ? ` · ${blueprint.fileName}` : ""}</option>
              )}
              {stack.map((d, i) => (
                <option key={d.id} value={d.id}>
                  {LEVEL_LABEL[d.level]} · {d.scopeLabel}{i === 0 ? " (shown first)" : ""}
                </option>
              ))}
            </select>
            {annotation && savedId != null && !savedStillThere && drawingId === savedId ? (
              <span className="text-muted-foreground">This markup is on a drawing that has since been replaced or removed.{stack.length ? " Pick the one in use to move the markup onto it." : ""}</span>
            ) : drawing && stack[0] && drawing.id !== stack[0].id ? (
              <span className="text-muted-foreground">The room shows the {LEVEL_LABEL[stack[0].level].toLowerCase()} drawing first; this markup is on the {LEVEL_LABEL[drawing.level].toLowerCase()} one.</span>
            ) : null}
            {referenceElsewhere && <span className="text-muted-foreground">The {referenceContext} markup is on another drawing, so it isn't shown here.</span>}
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
            <div className="sm:flex sm:flex-wrap items-center gap-x-3 gap-y-1.5 space-y-1.5 sm:space-y-0 px-2 py-1.5 sm:px-4 border-b border-foreground/15 shrink-0">
              <div className="grid grid-cols-9 border border-foreground/40 sm:contents">
                {TOOL_GROUPS.map((group, gi) => (
                  <div key={gi} className="contents sm:flex sm:items-center sm:border sm:border-foreground/40">
                    {group.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        title={`${t.label} (${t.key.toUpperCase()})`}
                        aria-label={t.label}
                        aria-pressed={tool === t.id}
                        onClick={() => setTool(t.id)}
                        className={`${TOOL_KEY} ${tool === t.id ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground hover:bg-primary/10"}`}
                      >
                        <t.icon size={14} />
                      </button>
                    ))}
                  </div>
                ))}

                <div className="contents sm:order-last sm:ml-auto sm:flex sm:items-center sm:gap-1">
                  <button type="button" onClick={undo} disabled={historyIndex === 0} title="Undo (Ctrl+Z)" aria-label="Undo" className={`${TOOL_KEY} border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground`}>
                    <Undo2 size={14} />
                  </button>
                  <button type="button" onClick={redo} disabled={historyIndex >= history.length - 1} title="Redo (Ctrl+Y)" aria-label="Redo" className={`${TOOL_KEY} border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground`}>
                    <Redo2 size={14} />
                  </button>
                  {selectedId && (
                    <button type="button" onClick={() => removeShape(selectedId)} title="Remove the selected marking (Delete)" aria-label="Remove the selected marking" className={`${TOOL_KEY} order-last border border-transparent text-destructive sm:order-none hover:border-destructive`}>
                      <X size={14} />
                    </button>
                  )}
                  <button type="button" onClick={clearAll} title="Clear all" aria-label="Clear all" className={`${TOOL_KEY} border border-transparent text-muted-foreground hover:text-destructive hover:border-destructive`}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-7 gap-2 px-0.5 sm:flex sm:items-center sm:gap-1.5 sm:px-0">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    title={c}
                    aria-label={`Colour ${c}`}
                    aria-pressed={color === c}
                    onClick={() => setColor(c)}
                    className={`h-7 w-full sm:h-5 sm:w-5 border ${color === c ? "border-foreground outline outline-1 outline-offset-2 outline-foreground" : "border-foreground/30"}`}
                    style={{ background: c }}
                  />
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-1 sm:contents">
                <label className="flex items-center gap-1 sm:gap-2">
                  <span className={LBL}>Line</span>
                  <select value={strokeWidth} onChange={(e) => setStrokeWidth(Number(e.target.value))} className={SELECT_INPUT}>
                    {[1, 2, 3, 5, 8].map((w) => <option key={w} value={w}>{w}px</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-1 sm:gap-2">
                  <span className={LBL}>Text</span>
                  <select value={textSize} onChange={(e) => setTextSize(Number(e.target.value))} className={SELECT_INPUT}>
                    {TEXT_SIZES.map((z) => <option key={z} value={z}>{z}px</option>)}
                  </select>
                </label>

                <div className="flex items-center border border-foreground/40">
                  <button type="button" onClick={() => zoomTo(zoom / 1.25)} disabled={zoom <= MIN_ZOOM} title="Zoom out" aria-label="Zoom out" className={`${ICON_KEY} border-transparent text-muted-foreground hover:text-foreground`}>
                    <ZoomOut size={14} />
                  </button>
                  <span className="w-9 sm:w-12 text-center font-heading tabular-nums text-[0.6875rem] text-foreground">{Math.round(zoom * 100)}%</span>
                  <button type="button" onClick={() => zoomTo(zoom * 1.25)} disabled={zoom >= MAX_ZOOM} title="Zoom in" aria-label="Zoom in" className={`${ICON_KEY} border-transparent text-muted-foreground hover:text-foreground`}>
                    <ZoomIn size={14} />
                  </button>
                  <button type="button" onClick={() => zoomTo(MIN_ZOOM)} disabled={zoom === MIN_ZOOM} title="Fit the whole drawing" aria-label="Fit the whole drawing" className={`${ICON_KEY} border-transparent border-l-foreground/20 text-muted-foreground hover:text-foreground`}>
                    <Maximize2 size={13} />
                  </button>
                </div>
              </div>
            </div>

            {(annotation?.updatedBy || (referenceContext && referenceShapesDisplay.length > 0) || pdfPages > 1) && (
              <div className="px-3 py-1 sm:px-4 border-b border-foreground/15 shrink-0 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[0.6875rem] text-muted-foreground">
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

            {/* Canvas — fills this box (see the ResizeObserver effect above), so a
                zoomed drawing gets all of it and nothing here ever needs to scroll. */}
            <div ref={canvasAreaRef} className="flex-1 min-h-0 overflow-hidden flex items-center justify-center bg-foreground/5">
              {imageSize.width === 0 ? (
                <Loader2 size={20} className="animate-spin text-muted-foreground" />
              ) : (
                <Stage
                  ref={stageRef}
                  width={containerSize.width}
                  height={containerSize.height}
                  scaleX={zoom}
                  scaleY={zoom}
                  x={view.x}
                  y={view.y}
                  draggable={tool === "hand"}
                  dragBoundFunc={(p) => place(p, zoom)}
                  onDragEnd={(e) => { if (e.target === e.target.getStage()) setPan(e.target.position()); }}
                  onWheel={handleWheel}
                  onMouseDown={handlePointerDown}
                  onMouseMove={handlePointerMove}
                  onMouseUp={handlePointerUp}
                  onTouchStart={handleTouchStart}
                  onTouchMove={handleTouchMove}
                  onTouchEnd={handleTouchEnd}
                  style={{ cursor: tool === "hand" ? "grab" : tool === "select" ? "default" : tool === "eraser" ? "pointer" : "crosshair", touchAction: "none" }}
                >
                  <Layer listening={false}>
                    <Rect width={imageSize.width} height={imageSize.height} fill="#ffffff" stroke="#00000066" strokeWidth={1} strokeScaleEnabled={false} />
                    {image && <KonvaImage image={image} width={imageSize.width} height={imageSize.height} />}
                  </Layer>
                  {referenceContext && referenceShapesDisplay.length > 0 && (
                    <Layer listening={false} opacity={REFERENCE_OPACITY} clipX={0} clipY={0} clipWidth={imageSize.width} clipHeight={imageSize.height}>
                      {referenceShapesDisplay.map((s) => <ShapeNodes key={s.id} s={s} color={REFERENCE_COLOR} />)}
                    </Layer>
                  )}
                  <Layer listening={tool === "select" || tool === "eraser"} clipX={0} clipY={0} clipWidth={imageSize.width} clipHeight={imageSize.height}>
                    {shapes.map((s) => (
                      <Group
                        key={s.id}
                        ref={(n) => { if (n) groupRefs.current.set(s.id, n); else groupRefs.current.delete(s.id); }}
                        draggable={tool === "select"}
                        onMouseDown={(e) => { if (tool === "select") { e.cancelBubble = true; setSelectedId(s.id); } }}
                        onTouchStart={(e) => { if (tool === "select" && e.evt.touches.length < 2) { e.cancelBubble = true; setSelectedId(s.id); } }}
                        onClick={() => { if (tool === "eraser") removeShape(s.id); }}
                        onTap={() => { if (tool === "eraser" && !pinched.current) removeShape(s.id); }}
                        onDblClick={() => { if (tool === "select") editShapeText(s.id); }}
                        onDragEnd={(e) => handleShapeDragEnd(s.id, e)}
                        onMouseEnter={(e) => { const c = e.target.getStage()?.container(); if (c && tool === "select") c.style.cursor = "move"; }}
                        onMouseLeave={(e) => { const c = e.target.getStage()?.container(); if (c && tool === "select") c.style.cursor = "default"; }}
                      >
                        <ShapeNodes s={s} />
                      </Group>
                    ))}
                    <Transformer ref={transformerRef} name="selected-glow" resizeEnabled={false} rotateEnabled={false} borderStroke="#2563eb" borderDash={[4, 3]} padding={4} />
                  </Layer>
                </Stage>
              )}
            </div>
          </>
        )}

        <div className="flex items-center justify-end gap-2 px-2 py-1.5 sm:px-4 sm:py-2 border-t border-foreground shrink-0">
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
