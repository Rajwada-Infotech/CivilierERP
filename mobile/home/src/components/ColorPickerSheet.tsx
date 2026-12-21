// Apple iOS System Color & Gradient Picker:
//   - `<ColorWheelOrb>`   Smooth conic rainbow wheel orb (CSS conic-gradient on web, 36-stop ring on native)
//   - `<ColorPickerSheet>` Ultra-clean zero-overflow iOS picker with unified Hero Bar (Solid <-> Gradient + Stop dots),
//     one segmented control (Spectrum | Swatches | Sliders), unclipped corner loupe, and synced theme preview.
import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { PanResponder, Platform, Pressable, Text, TextInput, View, type LayoutChangeEvent, type ViewStyle } from "react-native";
import Svg, { Defs, LinearGradient as SvgGrad, Path, Rect, Stop } from "react-native-svg";
import { LinearGradient } from "expo-linear-gradient";
import { ArrowLeftRight, Check, Copy, Pipette } from "lucide-react-native";
import { blendHex, contrastInk, normalizeHex, useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { BottomSheet, Tap } from "@/customer/ui";
import { toast } from "@/components/Toast";

// â”€â”€ Color Math â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const norm = normalizeHex(hex) ?? "#FF375F";
  const n = parseInt(norm.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : (d / max) * 100, v: max * 100 };
}

function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const hh = ((h % 360) + 360) % 360;
  const ss = clamp(s, 0, 100) / 100;
  const vv = clamp(v, 0, 100) / 100;
  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;
  let rp = 0;
  let gp = 0;
  let bp = 0;
  if (hh < 60) { rp = c; gp = x; }
  else if (hh < 120) { rp = x; gp = c; }
  else if (hh < 180) { gp = c; bp = x; }
  else if (hh < 240) { gp = x; bp = c; }
  else if (hh < 300) { rp = x; bp = c; }
  else { rp = c; bp = x; }
  return { r: Math.round((rp + m) * 255), g: Math.round((gp + m) * 255), b: Math.round((bp + m) * 255) };
}

const hsvToHex = (h: number, s: number, v: number) => {
  const { r, g, b } = hsvToRgb(h, s, v);
  return rgbToHex(r, g, b);
};

function hexToHsv(hex: string) {
  const { r, g, b } = hexToRgb(hex);
  return rgbToHsv(r, g, b);
}

// â”€â”€ Smooth Rainbow Wheel Orb â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const NATIVE_RING = Array.from({ length: 36 }, (_, i) => hsvToHex(i * 10, 92, 98));

function polar(cx: number, cy: number, r: number, deg: number) {
  const rad = ((deg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function wedgePath(cx: number, cy: number, rOut: number, rIn: number, a0: number, a1: number) {
  const p1 = polar(cx, cy, rOut, a0);
  const p2 = polar(cx, cy, rOut, a1);
  const p3 = polar(cx, cy, rIn, a1);
  const p4 = polar(cx, cy, rIn, a0);
  return `M ${p1.x} ${p1.y} A ${rOut} ${rOut} 0 0 1 ${p2.x} ${p2.y} L ${p3.x} ${p3.y} A ${rIn} ${rIn} 0 0 0 ${p4.x} ${p4.y} Z`;
}

export function ColorWheelOrb({
  active,
  customHex,
  customToHex,
  isGradient,
  onPress,
}: {
  active: boolean;
  customHex: string;
  customToHex: string;
  isGradient: boolean;
  onPress: () => void;
}) {
  const b = useBrand();
  const from = normalizeHex(customHex) ?? "#FF375F";
  const to = normalizeHex(customToHex) ?? "#5E5CE6";
  const gradColors = isGradient ? ([from, blendHex(from, to, 0.5), to] as const) : ([from, from] as const);
  const checkTone = contrastInk(isGradient ? blendHex(from, to, 0.5) : from);

  return (
    <Tap
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Custom colour picker, ${isGradient ? `gradient ${from} to ${to}` : from}`}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => ({ flex: 1, alignItems: "center", gap: 6, opacity: pressed ? 0.78 : 1 })}
    >
      <View
        style={{
          width: 42,
          height: 42,
          borderRadius: 21,
          padding: 3,
          borderWidth: 2,
          borderColor: active ? from : "transparent",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
          {Platform.OS === "web" ? (
            <View
              style={{
                position: "absolute",
                top: 0, left: 0, right: 0, bottom: 0,
                borderRadius: 16,
                backgroundImage:
                  "conic-gradient(from 0deg, #FF3B30, #FF9F0A, #FFD60A, #30D158, #00C7BE, #0A84FF, #5E5CE6, #BF5AF2, #FF375F, #FF3B30)",
                boxShadow: "inset 0px 1px 2px rgba(255,255,255,0.45)",
              } as unknown as ViewStyle}
            />
          ) : (
            <Svg width={32} height={32} viewBox="0 0 32 32" style={{ position: "absolute" }}>
              {NATIVE_RING.map((col, idx) => (
                <Path
                  key={idx}
                  d={wedgePath(16, 16, 16, active ? 11 : 0, idx * 10, (idx + 1.35) * 10)}
                  fill={col}
                />
              ))}
            </Svg>
          )}

          {active ? (
            <LinearGradient
              colors={gradColors}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={{
                width: 22,
                height: 22,
                borderRadius: 11,
                borderWidth: 1.5,
                borderColor: b.isDark ? "#1C1C1E" : "#FFFFFF",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Check size={12.5} color={checkTone} strokeWidth={3} />
            </LinearGradient>
          ) : (
            <View
              style={{
                width: 17,
                height: 17,
                borderRadius: 8.5,
                backgroundColor: b.isDark ? "rgba(24,24,28,0.88)" : "rgba(255,255,255,0.92)",
                borderWidth: 1,
                borderColor: b.isDark ? "rgba(255,255,255,0.22)" : "rgba(0,0,0,0.08)",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Pipette size={10} color={b.textPrimary} strokeWidth={2.3} />
            </View>
          )}
        </View>
      </View>
      <Text numberOfLines={1} style={{ fontSize: 11.5, fontFamily: active ? fonts.heading.semibold : fonts.body.medium, color: active ? b.textPrimary : b.textSecondary }}>
        {active ? (isGradient ? "Gradient" : from) : "Picker"}
      </Text>
    </Tap>
  );
}

// â”€â”€ Cross-Platform 60fps Drag Surface Hook â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
export function useDragSurface(onPoint: (nx: number, ny: number) => void, onDragState?: (dragging: boolean) => void) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const rectRef = useRef<{ left: number; top: number; width: number; height: number }>({ left: 0, top: 0, width: 1, height: 1 });
  const sizeRef = useRef<{ width: number; height: number }>({ width: 1, height: 1 });
  const startRatioRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const cbRef = useRef(onPoint);
  cbRef.current = onPoint;
  const dragCbRef = useRef(onDragState);
  dragCbRef.current = onDragState;

  const measure = (e?: LayoutChangeEvent) => {
    if (e?.nativeEvent?.layout) {
      const { width, height } = e.nativeEvent.layout;
      if (width > 0 && height > 0) sizeRef.current = { width, height };
    }
    const node = ref.current as unknown as {
      getBoundingClientRect?: () => DOMRect;
      measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
    } | null;
    if (!node) return;
    if (Platform.OS === "web" && typeof node.getBoundingClientRect === "function") {
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        rectRef.current = { left: r.left, top: r.top, width: r.width, height: r.height };
        sizeRef.current = { width: r.width, height: r.height };
      }
    } else if (typeof node.measureInWindow === "function") {
      node.measureInWindow((x, y, w, h) => {
        if (w > 0 && h > 0) {
          rectRef.current = { left: x, top: y, width: w, height: h };
          sizeRef.current = { width: w, height: h };
        }
      });
    }
  };

  const emitFromPage = (px: number, py: number) => {
    const r = rectRef.current;
    if (r.width <= 0 || r.height <= 0) return;
    cbRef.current(clamp((px - r.left) / r.width, 0, 1), clamp((py - r.top) / r.height, 0, 1));
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: (e) => {
        e.stopPropagation?.();
        measure();
        dragCbRef.current?.(true);
        const ne = e.nativeEvent as { pageX?: number; pageY?: number; locationX?: number; locationY?: number };
        const sz = sizeRef.current;
        if (typeof ne.locationX === "number" && typeof ne.locationY === "number" && sz.width > 1 && sz.height > 1) {
          const sx = clamp(ne.locationX / sz.width, 0, 1);
          const sy = clamp(ne.locationY / sz.height, 0, 1);
          startRatioRef.current = { x: sx, y: sy };
          cbRef.current(sx, sy);
        } else if (typeof ne.pageX === "number" && typeof ne.pageY === "number" && rectRef.current.width > 1) {
          const r = rectRef.current;
          const sx = clamp((ne.pageX - r.left) / r.width, 0, 1);
          const sy = clamp((ne.pageY - r.top) / r.height, 0, 1);
          startRatioRef.current = { x: sx, y: sy };
          cbRef.current(sx, sy);
        }
      },
      onPanResponderMove: (e, g) => {
        e.stopPropagation?.();
        const sz = sizeRef.current;
        if (sz.width > 1 && sz.height > 1) {
          cbRef.current(
            clamp(startRatioRef.current.x + g.dx / sz.width, 0, 1),
            clamp(startRatioRef.current.y + g.dy / sz.height, 0, 1),
          );
        } else {
          emitFromPage(g.moveX, g.moveY);
        }
      },
      onPanResponderRelease: () => dragCbRef.current?.(false),
      onPanResponderTerminate: () => dragCbRef.current?.(false),
    }),
  ).current;

  const panHandlers = Platform.OS === "web"
    ? ({
        onPointerDown: (e: {
          clientX: number;
          clientY: number;
          pointerId: number;
          stopPropagation?: () => void;
          preventDefault?: () => void;
          currentTarget: { getBoundingClientRect: () => DOMRect; setPointerCapture?: (id: number) => void };
        }) => {
          e.stopPropagation?.();
          e.preventDefault?.();
          const r = e.currentTarget.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            rectRef.current = { left: r.left, top: r.top, width: r.width, height: r.height };
            sizeRef.current = { width: r.width, height: r.height };
          }
          e.currentTarget.setPointerCapture?.(e.pointerId);
          dragCbRef.current?.(true);
          emitFromPage(e.clientX, e.clientY);
        },
        onPointerMove: (e: { buttons: number; clientX: number; clientY: number; stopPropagation?: () => void; preventDefault?: () => void }) => {
          if (e.buttons === 0) return;
          e.stopPropagation?.();
          e.preventDefault?.();
          emitFromPage(e.clientX, e.clientY);
        },
        onPointerUp: (e: { stopPropagation?: () => void; pointerId: number; currentTarget?: { releasePointerCapture?: (id: number) => void } }) => {
          e.stopPropagation?.();
          e.currentTarget?.releasePointerCapture?.(e.pointerId);
          dragCbRef.current?.(false);
        },
        onPointerCancel: () => dragCbRef.current?.(false),
        onTouchStart: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
        onTouchMove: (e: { stopPropagation?: () => void }) => e.stopPropagation?.(),
      } as Record<string, unknown>)
    : panResponder.panHandlers;

  return { ref, measure, panHandlers };
}

// â”€â”€ Curated Gradients & Apple Swatch Grid â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const SIGNATURE_GRADIENTS: { name: string; from: string; to: string }[] = [
  { name: "Aurora", from: "#0A84FF", to: "#BF5AF2" },
  { name: "Sunset", from: "#FF375F", to: "#FF9F0A" },
  { name: "Ocean",  from: "#06B6D4", to: "#3B82F6" },
  { name: "Mint",   from: "#10B981", to: "#0EA5E9" },
  { name: "Berry",  from: "#EC4899", to: "#6366F1" },
];

const GRID_COLS = [
  ["#F8FAFC", "#CBD5E1", "#94A3B8", "#64748B", "#475569", "#334155"],
  ["#FCA5A5", "#F87171", "#EF4444", "#DC2626", "#B91C1C", "#7F1D1D"],
  ["#FDA4AF", "#FB7185", "#FF375F", "#E11D48", "#BE123C", "#881337"],
  ["#FDBA74", "#FB923C", "#F97316", "#EA580C", "#C2410C", "#7C2D12"],
  ["#FDE047", "#FBBF24", "#FF9F0A", "#D97706", "#B45309", "#78350F"],
  ["#86EFAC", "#4ADE80", "#30D158", "#16A34A", "#15803D", "#14532D"],
  ["#5EEAD4", "#2DD4BF", "#14B8A6", "#0D9488", "#0F766E", "#134E4A"],
  ["#7DD3FC", "#38BDF8", "#0A84FF", "#0284C7", "#0369A1", "#075985"],
  ["#A5B4FC", "#818CF8", "#5E5CE6", "#4F46E5", "#4338CA", "#312E81"],
  ["#F0ABFC", "#E879F9", "#BF5AF2", "#A855F7", "#7E22CE", "#581C87"],
];

type PickerTab = "spectrum" | "swatches" | "sliders";

export function ColorPickerSheet({
  open,
  initialHex,
  initialToHex,
  initialGradient,
  history,
  onApply,
  onClose,
}: {
  open: boolean;
  initialHex: string;
  initialToHex: string;
  initialGradient: boolean;
  history: string[];
  onApply: (hex: string, opts: { gradient: boolean; toHex: string }) => void;
  onClose: () => void;
}) {
  const b = useBrand();
  const [tab, setTab] = useState<PickerTab>("spectrum");
  const [fillMode, setFillMode] = useState<"solid" | "gradient">(initialGradient ? "gradient" : "solid");
  const [activeStop, setActiveStop] = useState<"from" | "to">("from");
  const [fromHex, setFromHex] = useState(normalizeHex(initialHex) ?? "#FF375F");
  const [toHex, setToHex] = useState(normalizeHex(initialToHex) ?? "#5E5CE6");
  const [hsv, setHsv] = useState(() => hexToHsv(initialHex));
  const [hexInput, setHexInput] = useState(normalizeHex(initialHex) ?? "#FF375F");
  const [draggingSv, setDraggingSv] = useState(false);

  useEffect(() => {
    if (!open) return;
    const f = normalizeHex(initialHex) ?? "#FF375F";
    const t = normalizeHex(initialToHex) ?? "#5E5CE6";
    setFillMode(initialGradient ? "gradient" : "solid");
    setActiveStop("from");
    setFromHex(f);
    setToHex(t);
    setHsv(hexToHsv(f));
    setHexInput(f);
  }, [open, initialHex, initialToHex, initialGradient]);

  const stopHex = useMemo(() => hsvToHex(hsv.h, hsv.s, hsv.v), [hsv.h, hsv.s, hsv.v]);
  const liveFrom = fillMode === "gradient" && activeStop === "to" ? fromHex : stopHex;
  const liveTo = fillMode === "gradient" ? (activeStop === "to" ? stopHex : toHex) : stopHex;
  const pureHueHex = useMemo(() => hsvToHex(hsv.h, 100, 100), [hsv.h]);
  const rgb = useMemo(() => hexToRgb(stopHex), [stopHex]);

  const isGrad = fillMode === "gradient";
  const previewColors = isGrad
    ? ([liveFrom, blendHex(liveFrom, liveTo, 0.5), liveTo] as const)
    : ([liveFrom, liveFrom] as const);
  const inkOnAccent = contrastInk(isGrad ? blendHex(liveFrom, liveTo, 0.5) : liveFrom);

  const selectStop = (which: "from" | "to") => {
    if (which === activeStop) return;
    if (activeStop === "from") setFromHex(stopHex);
    else setToHex(stopHex);
    const targetHex = which === "from" ? liveFrom : liveTo;
    setActiveStop(which);
    setHsv(hexToHsv(targetHex));
    setHexInput(targetHex);
  };

  const syncCurrentStop = (nextHex: string) => {
    const clean = normalizeHex(nextHex);
    if (!clean) return;
    setHsv(hexToHsv(clean));
    setHexInput(clean);
    if (activeStop === "from") setFromHex(clean);
    else setToHex(clean);
  };

  const updateHsv = (patch: Partial<{ h: number; s: number; v: number }>) => {
    setHsv((prev) => {
      const next = { ...prev, ...patch };
      const hx = hsvToHex(next.h, next.s, next.v);
      setHexInput(hx);
      if (activeStop === "from") setFromHex(hx);
      else setToHex(hx);
      return next;
    });
  };

  const svDrag = useDragSurface((nx, ny) => updateHsv({ s: nx * 100, v: (1 - ny) * 100 }), setDraggingSv);
  const hueDrag = useDragSurface((nx) => updateHsv({ h: nx * 359.5 }));
  const rDrag = useDragSurface((nx) => syncCurrentStop(rgbToHex(nx * 255, rgb.g, rgb.b)));
  const gDrag = useDragSurface((nx) => syncCurrentStop(rgbToHex(rgb.r, nx * 255, rgb.b)));
  const bDrag = useDragSurface((nx) => syncCurrentStop(rgbToHex(rgb.r, rgb.g, nx * 255)));

  const webPointerCss = Platform.OS === "web" ? ({ cursor: "crosshair", touchAction: "none", userSelect: "none" } as unknown as ViewStyle) : undefined;
  const webSliderCss = Platform.OS === "web" ? ({ cursor: "ew-resize", touchAction: "none", userSelect: "none" } as unknown as ViewStyle) : undefined;

  const copyHex = async () => {
    try {
      const txt = isGrad ? `${liveFrom} â†’ ${liveTo}` : liveFrom;
      if (Platform.OS === "web" && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(txt);
        toast.success(`${txt} copied`);
      }
    } catch {
      // Clipboard optional.
    }
  };

  const sliders = [
    { key: "R", label: "Red", val: rgb.r, from: rgbToHex(0, rgb.g, rgb.b), to: rgbToHex(255, rgb.g, rgb.b), drag: rDrag },
    { key: "G", label: "Green", val: rgb.g, from: rgbToHex(rgb.r, 0, rgb.b), to: rgbToHex(rgb.r, 255, rgb.b), drag: gDrag },
    { key: "B", label: "Blue", val: rgb.b, from: rgbToHex(rgb.r, rgb.g, 0), to: rgbToHex(rgb.r, rgb.g, 255), drag: bDrag },
  ];

  return (
    <BottomSheet open={open} title="Accent Colour" onClose={onClose}>
      <View style={{ gap: 11, paddingBottom: 2 }}>
        {/* Unified Interactive Live Hero Track (Solid or Dual-Stop Gradient right on the track) */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View
            style={{
              flex: 1,
              height: 46,
              borderRadius: 15,
              overflow: "hidden",
              borderWidth: 1,
              borderColor: "rgba(255,255,255,0.22)",
              boxShadow: `0px 6px 18px ${liveFrom}3A`,
            }}
          >
            <LinearGradient
              colors={previewColors}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 10,
                gap: 8,
              }}
            >
              {isGrad ? (
                <>
                  {/* Stop A Node */}
                  <Pressable
                    onPress={() => selectStop("from")}
                    accessibilityRole="button"
                    accessibilityLabel={`Edit gradient start ${liveFrom}`}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      borderRadius: 999,
                      backgroundColor: activeStop === "from" ? "rgba(0,0,0,0.45)" : "rgba(0,0,0,0.24)",
                      borderWidth: 1.5,
                      borderColor: activeStop === "from" ? "#FFFFFF" : "rgba(255,255,255,0.35)",
                    }}
                  >
                    <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: liveFrom, borderWidth: 1, borderColor: "#FFFFFF" }} />
                    <Text style={{ fontSize: 11, fontFamily: fonts.heading.bold, color: "#FFFFFF", fontVariant: ["tabular-nums"] }}>{liveFrom}</Text>
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      const nextFrom = liveTo;
                      const nextTo = liveFrom;
                      setFromHex(nextFrom);
                      setToHex(nextTo);
                      const cur = activeStop === "from" ? nextFrom : nextTo;
                      setHsv(hexToHsv(cur));
                      setHexInput(cur);
                    }}
                    hitSlop={6}
                    accessibilityLabel="Swap stops"
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 13,
                      backgroundColor: "rgba(0,0,0,0.28)",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <ArrowLeftRight size={12} color="#FFFFFF" />
                  </Pressable>

                  {/* Stop B Node */}
                  <Pressable
                    onPress={() => selectStop("to")}
                    accessibilityRole="button"
                    accessibilityLabel={`Edit gradient end ${liveTo}`}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      borderRadius: 999,
                      backgroundColor: activeStop === "to" ? "rgba(0,0,0,0.45)" : "rgba(0,0,0,0.24)",
                      borderWidth: 1.5,
                      borderColor: activeStop === "to" ? "#FFFFFF" : "rgba(255,255,255,0.35)",
                    }}
                  >
                    <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: liveTo, borderWidth: 1, borderColor: "#FFFFFF" }} />
                    <Text style={{ fontSize: 11, fontFamily: fonts.heading.bold, color: "#FFFFFF", fontVariant: ["tabular-nums"] }}>{liveTo}</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Text style={{ fontSize: 13, fontFamily: fonts.heading.bold, color: inkOnAccent, fontVariant: ["tabular-nums"] }}>
                    {liveFrom}
                  </Text>
                  <Pressable
                    onPress={() => setFillMode("gradient")}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 4.5,
                      borderRadius: 999,
                      backgroundColor: inkOnAccent === "#FFFFFF" ? "rgba(0,0,0,0.26)" : "rgba(255,255,255,0.65)",
                    }}
                  >
                    <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: inkOnAccent === "#FFFFFF" ? "#FFFFFF" : "#000000" }}>
                      + Gradient
                    </Text>
                  </Pressable>
                </>
              )}
            </LinearGradient>
          </View>

          {isGrad ? (
            <Tap
              onPress={() => {
                setFillMode("solid");
                selectStop("from");
              }}
              accessibilityRole="button"
              accessibilityLabel="Switch to solid"
              style={{
                height: 46,
                paddingHorizontal: 11,
                borderRadius: 15,
                backgroundColor: b.surfaceCard,
                borderWidth: 1,
                borderColor: b.border,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.textSecondary }}>Solid</Text>
            </Tap>
          ) : null}

          <Tap
            onPress={() => void copyHex()}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Copy colour"
            style={{
              width: 44,
              height: 46,
              borderRadius: 15,
              backgroundColor: b.surfaceCard,
              borderWidth: 1,
              borderColor: b.border,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Copy size={15} color={b.textSecondary} />
          </Tap>
        </View>

        {/* Single Clean Segmented Switcher: Spectrum | Swatches | Sliders */}
        <View
          style={{
            flexDirection: "row",
            padding: 3,
            borderRadius: 12,
            backgroundColor: b.isDark ? "rgba(118,118,128,0.22)" : "rgba(118,118,128,0.12)",
            gap: 3,
          }}
        >
          {(
            [
              { key: "spectrum", label: "Spectrum" },
              { key: "swatches", label: "Swatches" },
              { key: "sliders", label: "Sliders" },
            ] as const
          ).map((item) => {
            const on = tab === item.key;
            return (
              <Pressable
                key={item.key}
                onPress={() => setTab(item.key)}
                style={{
                  flex: 1,
                  paddingVertical: 6.5,
                  borderRadius: 9,
                  alignItems: "center",
                  backgroundColor: on ? (b.isDark ? "rgba(255,255,255,0.16)" : "#FFFFFF") : "transparent",
                }}
              >
                <Text style={{ fontSize: 12, fontFamily: on ? fonts.heading.semibold : fonts.body.medium, color: on ? b.textPrimary : b.textSecondary }}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* TAB 1: SPECTRUM (Unclipped Floating Loupe + SV Field + Rainbow Hue Bar) */}
        {tab === "spectrum" ? (
          <View style={{ gap: 10 }}>
            <View
              ref={svDrag.ref}
              onLayout={svDrag.measure}
              {...svDrag.panHandlers}
              style={[{ height: 138, position: "relative" }, webPointerCss]}
            >
              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  top: 0, left: 0, right: 0, bottom: 0,
                  borderRadius: 15,
                  overflow: "hidden",
                  borderWidth: 1,
                  borderColor: b.border,
                }}
              >
                <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
                  <Defs>
                    <SvgGrad id="satGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                      <Stop offset="0%" stopColor="#FFFFFF" stopOpacity={1} />
                      <Stop offset="100%" stopColor="#FFFFFF" stopOpacity={0} />
                    </SvgGrad>
                    <SvgGrad id="valGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                      <Stop offset="0%" stopColor="#000000" stopOpacity={0} />
                      <Stop offset="100%" stopColor="#000000" stopOpacity={1} />
                    </SvgGrad>
                  </Defs>
                  <Rect x="0" y="0" width="100" height="100" fill={pureHueHex} />
                  <Rect x="0" y="0" width="100" height="100" fill="url(#satGrad)" />
                  <Rect x="0" y="0" width="100" height="100" fill="url(#valGrad)" />
                </Svg>
              </View>

              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  left: `${clamp(hsv.s, 0, 100)}%`,
                  top: `${clamp(100 - hsv.v, 0, 100)}%`,
                  width: 24,
                  height: 24,
                  marginLeft: -12,
                  marginTop: -12,
                  borderRadius: 12,
                  backgroundColor: stopHex,
                  borderWidth: 2.5,
                  borderColor: "#FFFFFF",
                  boxShadow: "0px 3px 10px rgba(0,0,0,0.48)",
                  transform: [{ scale: draggingSv ? 1.18 : 1 }],
                }}
              />
            </View>

            <View style={{ gap: 4 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>
                  {isGrad ? `${activeStop === "from" ? "Start" : "End"} Hue` : "Hue"}
                </Text>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>
                  {Math.round(hsv.h)}Â°
                </Text>
              </View>
              <View
                ref={hueDrag.ref}
                onLayout={hueDrag.measure}
                {...hueDrag.panHandlers}
                style={[{ height: 24, justifyContent: "center", position: "relative" }, webSliderCss]}
              >
                <View pointerEvents="none" style={{ height: 12, borderRadius: 6, overflow: "hidden", borderWidth: 1, borderColor: b.border }}>
                  <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
                    <Defs>
                      <SvgGrad id="hueGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                        <Stop offset="0%" stopColor="#FF0000" />
                        <Stop offset="16.6%" stopColor="#FFFF00" />
                        <Stop offset="33.3%" stopColor="#00FF00" />
                        <Stop offset="50%" stopColor="#00FFFF" />
                        <Stop offset="66.6%" stopColor="#0000FF" />
                        <Stop offset="83.3%" stopColor="#FF00FF" />
                        <Stop offset="100%" stopColor="#FF0000" />
                      </SvgGrad>
                    </Defs>
                    <Rect x="0" y="0" width="100" height="100" fill="url(#hueGrad)" />
                  </Svg>
                </View>
                <View
                  pointerEvents="none"
                  style={{
                    position: "absolute",
                    left: `${clamp((hsv.h / 360) * 100, 0, 100)}%`,
                    width: 22,
                    height: 22,
                    marginLeft: -11,
                    borderRadius: 11,
                    backgroundColor: pureHueHex,
                    borderWidth: 2.5,
                    borderColor: "#FFFFFF",
                    boxShadow: "0px 2px 8px rgba(0,0,0,0.42)",
                  }}
                />
              </View>
            </View>
          </View>
        ) : null}

        {/* TAB 2: SWATCHES (Signature Gradients when Gradient + Apple 10Ã—6 Grid) */}
        {tab === "swatches" ? (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", gap: 6 }}>
              {SIGNATURE_GRADIENTS.map((sg) => {
                const on = isGrad && liveFrom === sg.from && liveTo === sg.to;
                return (
                  <Pressable
                    key={sg.name}
                    onPress={() => {
                      setFillMode("gradient");
                      setFromHex(sg.from);
                      setToHex(sg.to);
                      const cur = activeStop === "from" ? sg.from : sg.to;
                      setHsv(hexToHsv(cur));
                      setHexInput(cur);
                    }}
                    style={{
                      flex: 1,
                      height: 28,
                      borderRadius: 9,
                      overflow: "hidden",
                      borderWidth: on ? 2 : 1,
                      borderColor: on ? "#FFFFFF" : "rgba(255,255,255,0.18)",
                    }}
                  >
                    <LinearGradient
                      colors={[sg.from, blendHex(sg.from, sg.to, 0.5), sg.to]}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
                    >
                      <Text style={{ fontSize: 10, fontFamily: fonts.heading.bold, color: "#FFFFFF", textShadowColor: "rgba(0,0,0,0.35)", textShadowRadius: 3 }}>
                        {sg.name}
                      </Text>
                    </LinearGradient>
                  </Pressable>
                );
              })}
            </View>
            <View style={{ borderRadius: 14, overflow: "hidden", borderWidth: 1, borderColor: b.border }}>
              {[0, 1, 2, 3, 4, 5].map((row) => (
                <View key={row} style={{ flexDirection: "row" }}>
                  {GRID_COLS.map((col, ci) => {
                    const hex = col[row];
                    const selected = stopHex === hex;
                    return (
                      <Pressable
                        key={`${ci}-${row}`}
                        onPress={() => syncCurrentStop(hex)}
                        accessibilityRole="button"
                        accessibilityLabel={hex}
                        style={{
                          flex: 1,
                          height: 24,
                          backgroundColor: hex,
                          borderWidth: selected ? 2.5 : 0,
                          borderColor: contrastInk(hex),
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        {selected ? <Check size={12} color={contrastInk(hex)} strokeWidth={3} /> : null}
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {/* TAB 3: RGB SLIDERS + HEX INPUT */}
        {tab === "sliders" ? (
          <View style={{ gap: 8 }}>
            {sliders.map((s) => (
              <View key={s.key} style={{ gap: 3 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{s.label}</Text>
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>{s.val}</Text>
                </View>
                <View
                  ref={s.drag.ref}
                  onLayout={s.drag.measure}
                  {...s.drag.panHandlers}
                  style={[{ height: 24, justifyContent: "center", position: "relative" }, webSliderCss]}
                >
                  <View pointerEvents="none" style={{ height: 12, borderRadius: 6, overflow: "hidden", borderWidth: 1, borderColor: b.border }}>
                    <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
                      <Defs>
                        <SvgGrad id={`ch-${s.key}`} x1="0%" y1="0%" x2="100%" y2="0%">
                          <Stop offset="0%" stopColor={s.from} />
                          <Stop offset="100%" stopColor={s.to} />
                        </SvgGrad>
                      </Defs>
                      <Rect x="0" y="0" width="100" height="100" fill={`url(#ch-${s.key})`} />
                    </Svg>
                  </View>
                  <View
                    pointerEvents="none"
                    style={{
                      position: "absolute",
                      left: `${(s.val / 255) * 100}%`,
                      width: 20,
                      height: 20,
                      marginLeft: -10,
                      borderRadius: 10,
                      backgroundColor: stopHex,
                      borderWidth: 2.5,
                      borderColor: "#FFFFFF",
                      boxShadow: "0px 2px 6px rgba(0,0,0,0.40)",
                    }}
                  />
                </View>
              </View>
            ))}

            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 2 }}>
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>Hex</Text>
              <TextInput
                value={hexInput}
                onChangeText={(txt) => {
                  const formatted = txt.toUpperCase();
                  setHexInput(formatted);
                  const clean = normalizeHex(formatted);
                  if (clean) syncCurrentStop(clean);
                }}
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={7}
                placeholder="#FF375F"
                placeholderTextColor={b.textFaint}
                style={{
                  flex: 1,
                  height: 36,
                  borderRadius: 11,
                  borderWidth: 1,
                  borderColor: b.border,
                  backgroundColor: b.surfaceCard,
                  paddingHorizontal: 11,
                  color: b.textPrimary,
                  fontSize: 14,
                  fontFamily: fonts.heading.semibold,
                  fontVariant: ["tabular-nums"],
                }}
              />
            </View>
          </View>
        ) : null}

        {/* Recent Swatches Strip */}
        {history.length > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>Recent</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {history.slice(0, 6).map((swatch) => {
                const on = stopHex === swatch;
                return (
                  <Tap
                    key={swatch}
                    onPress={() => syncCurrentStop(swatch)}
                    accessibilityRole="button"
                    accessibilityLabel={`Select swatch ${swatch}`}
                    style={({ pressed }) => ({
                      width: 26,
                      height: 26,
                      borderRadius: 13,
                      backgroundColor: swatch,
                      borderWidth: on ? 2.5 : 1,
                      borderColor: on ? b.textPrimary : "rgba(255,255,255,0.28)",
                      alignItems: "center",
                      justifyContent: "center",
                      opacity: pressed ? 0.78 : 1,
                    })}
                  >
                    {on ? <Check size={11} color={contrastInk(swatch)} strokeWidth={3} /> : null}
                  </Tap>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* Footer Actions â€” fit comfortably inside compact sheets without scroll */}
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Tap
            onPress={onClose}
            accessibilityRole="button"
            style={({ pressed }) => ({
              flex: 1,
              height: 44,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: b.border,
              backgroundColor: b.surfaceGlass,
              alignItems: "center",
              justifyContent: "center",
              opacity: pressed ? 0.75 : 1,
            })}
          >
            <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Cancel</Text>
          </Tap>

          <Tap
            onPress={() => {
              onApply(liveFrom, { gradient: isGrad, toHex: liveTo });
              onClose();
            }}
            accessibilityRole="button"
            style={({ pressed }) => ({
              flex: 1.5,
              height: 44,
              borderRadius: 14,
              overflow: "hidden",
              opacity: pressed ? 0.86 : 1,
              boxShadow: `0px 6px 18px ${liveFrom}44`,
            })}
          >
            <LinearGradient
              colors={previewColors}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
            >
              <Text style={{ fontSize: 14, fontFamily: fonts.heading.bold, color: inkOnAccent }}>
                {isGrad ? "Apply Gradient" : `Apply ${liveFrom}`}
              </Text>
            </LinearGradient>
          </Tap>
        </View>
      </View>
    </BottomSheet>
  );
}

