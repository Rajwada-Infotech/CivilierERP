// Dynamic brand theme context — Apple iOS HIG Dark/Light neutral stepping, Liquid Glass mode,
// glass backdrop patterns + opacity slider, and preset + unlimited custom solid/gradient accent picker.
import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { applyPalette, type Palette } from "./colors";
import type { GlassPattern } from "@/components/GlassBackgroundPattern";

export const ACCENTS = {
  gold:    { key: "gold",    hex: "#D4AF6A", lightHex: "#9A6B2F", label: "Champagne", grad: ["#E8CC8C", "#D4AF6A", "#9A6B2F"] as const },
  emerald: { key: "emerald", hex: "#34C77B", lightHex: "#1F7A4C", label: "Sage",      grad: ["#63DC9D", "#34C77B", "#1F7A4C"] as const },
  sky:     { key: "sky",     hex: "#4E9AF5", lightHex: "#1D5FB8", label: "Harbor",    grad: ["#7AB5FA", "#4E9AF5", "#1D5FB8"] as const },
  violet:  { key: "violet",  hex: "#B884F8", lightHex: "#7042A8", label: "Plum",      grad: ["#D1AEFC", "#B884F8", "#7042A8"] as const },
} as const;
export type PresetAccentKey = keyof typeof ACCENTS;
export type AccentKey = PresetAccentKey | "custom";

export const DEFAULT_CUSTOM_HEX = "#FF375F";
export const DEFAULT_CUSTOM_TO_HEX = "#5E5CE6";

export function normalizeHex(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`.toUpperCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(s)) {
    return `#${s}`.toUpperCase();
  }
  return null;
}

export function blendHex(hexA: string, hexB: string, t = 0.5): string {
  const a = normalizeHex(hexA) ?? DEFAULT_CUSTOM_HEX;
  const b = normalizeHex(hexB) ?? DEFAULT_CUSTOM_TO_HEX;
  const na = parseInt(a.slice(1), 16);
  const nb = parseInt(b.slice(1), 16);
  const mix = (shift: number) => {
    const ca = (na >> shift) & 255;
    const cb = (nb >> shift) & 255;
    return Math.round(ca + (cb - ca) * t).toString(16).padStart(2, "0");
  };
  return `#${mix(16)}${mix(8)}${mix(0)}`.toUpperCase();
}

function relLum(hex: string): number {
  const norm = normalizeHex(hex) ?? DEFAULT_CUSTOM_HEX;
  const n = parseInt(norm.slice(1), 16);
  const chan = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * chan((n >> 16) & 255) + 0.7152 * chan((n >> 8) & 255) + 0.0722 * chan(n & 255);
}

export function contrastInk(hex: string): "#000000" | "#FFFFFF" {
  return relLum(hex) > 0.45 ? "#000000" : "#FFFFFF";
}

export type BrandTokens = {
  heroFrom: string;
  heroMid: string;
  heroTo: string;
  gold: string;
  goldLight: string;
  goldSoft: string;
  surface: string;
  surfaceCard: string;
  surfaceGlass: string;
  textPrimary: string;
  textSecondary: string;
  textFaint: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  danger: string;
  dangerSoft: string;
  border: string;
  borderGold: string;
  accent: string;
  accentSecondary: string;
  accentSoft: string;
  accentBorder: string;
  accentInk: string;
  isGradient: boolean;
  accentGradient: readonly [string, string, string];
  chrome: string;
  isDark: boolean;
  glass: boolean;
  glassPattern: GlassPattern;
  glassOpacity: number;
};

function hex2rgba(hex: string, a: number) {
  const safe = normalizeHex(hex) ?? DEFAULT_CUSTOM_HEX;
  const n = parseInt(safe.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function shade(hex: string, t: number) {
  const safe = normalizeHex(hex) ?? DEFAULT_CUSTOM_HEX;
  const n = parseInt(safe.slice(1), 16);
  const ch = (s: number) => {
    const c = (n >> s) & 255;
    return Math.max(0, Math.min(255, Math.round(t >= 0 ? c + (255 - c) * t : c * (1 + t))));
  };
  return `#${((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1)}`.toUpperCase();
}

export const HERO = { heroFrom: "#14151A", heroMid: "#14151A", heroTo: "#20222A" } as const;
export const HERO_LIGHT = { heroFrom: "#FFFFFF", heroMid: "#FFFFFF", heroTo: "#F5F3ED" } as const;

function readableAccent(hex: string, isDark: boolean): string {
  let out = normalizeHex(hex) ?? DEFAULT_CUSTOM_HEX;
  let lum = relLum(out);
  if (isDark && lum < 0.20) {
    for (const step of [0.22, 0.38, 0.54, 0.7]) {
      const candidate = shade(out, step);
      if (relLum(candidate) >= 0.22) return candidate;
    }
    return shade(out, 0.65);
  }
  if (!isDark && lum > 0.36) {
    for (const step of [-0.22, -0.38, -0.52, -0.66]) {
      const candidate = shade(out, step);
      if (relLum(candidate) <= 0.32) return candidate;
    }
    return shade(out, -0.6);
  }
  return out;
}

function resolveAccent(
  mode: "dark" | "light",
  accentKey: AccentKey,
  customHex: string,
  customToHex: string,
  customGradient: boolean,
) {
  const isDark = mode === "dark";
  if (accentKey !== "custom" && accentKey in ACCENTS) {
    const p = ACCENTS[accentKey];
    const hex = isDark ? p.hex : p.lightHex;
    return {
      hex,
      secondary: hex,
      grad: p.grad ?? ([shade(hex, 0.28), hex, shade(hex, -0.22)] as const),
      isGradient: false,
      label: p.label,
    };
  }
  const safeFrom = normalizeHex(customHex) ?? DEFAULT_CUSTOM_HEX;
  const safeTo = normalizeHex(customToHex) ?? DEFAULT_CUSTOM_TO_HEX;
  const inkFrom = readableAccent(safeFrom, isDark);
  const inkTo = readableAccent(safeTo, isDark);
  if (customGradient) {
    const mid = blendHex(safeFrom, safeTo, 0.5);
    return {
      hex: inkFrom,
      secondary: inkTo,
      grad: [safeFrom, mid, safeTo] as const,
      isGradient: true,
      label: `Gradient (${safeFrom} → ${safeTo})`,
    };
  }
  return {
    hex: inkFrom,
    secondary: inkFrom,
    grad: [shade(safeFrom, 0.24), safeFrom, shade(safeFrom, -0.22)] as const,
    isGradient: false,
    label: `Custom (${safeFrom})`,
  };
}

function buildTokens(
  mode: "dark" | "light",
  accentKey: AccentKey,
  glass: boolean,
  glassPattern: GlassPattern,
  glassOpacity: number,
  customHex: string,
  customToHex: string,
  customGradient: boolean,
): BrandTokens {
  const isDark = mode === "dark";
  const resolved = resolveAccent(mode, accentKey, customHex, customToHex, customGradient);
  const accent = resolved.hex;
  const accentGradient = resolved.grad;
  const accentInk = contrastInk(resolved.isGradient ? resolved.grad[1] : accent);
  const hero = isDark ? HERO : HERO_LIGHT;

  if (isDark) {
    return {
      ...hero,
      accentGradient,
      accentInk,
      isGradient: resolved.isGradient,
      accentSecondary: resolved.secondary,
      gold: accent,
      goldLight: accent,
      goldSoft: hex2rgba(accent, 0.16),
      surface: glass ? "#04060D" : "#0A0B0E",
      chrome: glass ? "rgba(10, 12, 22, 0.72)" : "rgba(10, 11, 14, 0.94)",
      surfaceCard: glass ? "rgba(18, 22, 34, 0.44)" : "#14151A",
      surfaceGlass: glass ? "rgba(255, 255, 255, 0.12)" : "rgba(255, 255, 255, 0.07)",
      textPrimary: "#F8F7F4",
      textSecondary: glass ? "#C6CBD8" : "#969AA8",
      textFaint: "#8E94A4",
      success: "#34C77B",
      successSoft: "rgba(52,199,123,0.18)",
      warning: "#E5A93C",
      warningSoft: "rgba(229,169,60,0.18)",
      danger: "#FF4D45",
      dangerSoft: "rgba(255,77,69,0.18)",
      border: glass ? "rgba(255, 255, 255, 0.16)" : "rgba(255, 255, 255, 0.10)",
      borderGold: hex2rgba(accent, 0.44),
      accent,
      accentSoft: hex2rgba(accent, 0.18),
      accentBorder: hex2rgba(accent, 0.42),
      isDark: true,
      glass,
      glassPattern,
      glassOpacity,
    };
  }
  return {
    ...hero,
    accentGradient,
    accentInk,
    isGradient: resolved.isGradient,
    accentSecondary: resolved.secondary,
    gold: accent,
    goldLight: accent,
    goldSoft: hex2rgba(accent, 0.12),
    surface: glass ? "#D2D9EA" : "#F5F3ED",
    chrome: glass ? "rgba(242, 245, 252, 0.84)" : "rgba(245, 243, 237, 0.94)",
    surfaceCard: glass ? "rgba(255, 255, 255, 0.62)" : "#FFFFFF",
    surfaceGlass: glass ? "rgba(15, 23, 42, 0.07)" : "rgba(38, 34, 28, 0.06)",
    textPrimary: "#151412",
    textSecondary: "rgba(24, 24, 27, 0.78)",
    textFaint: "rgba(24, 24, 27, 0.56)",
    success: "#1F7A4C",
    successSoft: "rgba(31,122,76,0.14)",
    warning: "#B26B00",
    warningSoft: "rgba(178,107,0,0.14)",
    danger: "#C92A2A",
    dangerSoft: "rgba(201,42,42,0.12)",
    border: glass ? "rgba(15, 23, 42, 0.14)" : "rgba(42, 38, 30, 0.15)",
    borderGold: hex2rgba(accent, 0.38),
    accent,
    accentSoft: hex2rgba(accent, 0.14),
    accentBorder: hex2rgba(accent, 0.38),
    isDark: false,
    glass,
    glassPattern,
    glassOpacity,
  };
}

function paletteOf(mode: "dark" | "light", accent: string, glass: boolean): Palette {
  return mode === "dark"
    ? {
        dark: true,
        glass,
        background: glass ? "#05060B" : "#0A0B0E",
        card: "#14151A",
        surface: "#14151A",
        muted: "#20222A",
        foreground: "#F8F7F4",
        mutedForeground: "#969AA8",
        border: "#2A2C34",
        accent,
        destructive: "#FF4D45",
      }
    : {
        dark: false,
        glass,
        background: glass ? "#DCE1EC" : "#F5F3ED",
        card: "#FFFFFF",
        surface: "#FFFFFF",
        muted: "#EAE6DC",
        foreground: "#181613",
        mutedForeground: "#6B6559",
        border: "#D9D4C7",
        accent,
        destructive: "#C92A2A",
      };
}

type ThemeCtx = {
  themeKey: string;
  mode: "dark" | "light";
  glass: boolean;
  glassPattern: GlassPattern;
  glassOpacity: number;
  accentKey: AccentKey;
  accentLabel: string;
  customHex: string;
  customToHex: string;
  customGradient: boolean;
  customHistory: string[];
  brand: BrandTokens;
  toggleMode: () => void;
  setMode: (mode: "dark" | "light") => void;
  toggleGlass: () => void;
  setGlass: (enabled: boolean) => void;
  setGlassPattern: (pattern: GlassPattern) => void;
  setGlassOpacity: (opacity: number) => void;
  setAccent: (key: AccentKey) => void;
  setCustomAccent: (hex: string, opts?: { gradient?: boolean; toHex?: string }) => void;
  resetAppearance: () => void;
};

const ThemeContext = createContext<ThemeCtx | null>(null);

const STORAGE_MODE          = "civ_theme_mode";
const STORAGE_GLASS         = "civ_theme_glass_v1";
const STORAGE_GLASS_PATTERN = "civ_theme_glass_pattern_v1";
const STORAGE_GLASS_OPACITY = "civ_theme_glass_opacity_v1";
const STORAGE_ACCENT        = "civ_theme_accent";
const STORAGE_CUSTOM_HEX    = "civ_theme_custom_hex_v1";
const STORAGE_CUSTOM_TO     = "civ_theme_custom_to_v1";
const STORAGE_CUSTOM_GRAD   = "civ_theme_custom_grad_v1";
const STORAGE_CUSTOM_HIST   = "civ_theme_custom_hist_v1";
const DEFAULT_ACCENT: AccentKey = "gold";
const VALID_PATTERNS: GlassPattern[] = ["silk", "doodle", "aurora", "grid", "rings", "minimal"];

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<"dark" | "light">("dark");
  const [glass, setGlassState] = useState<boolean>(true);
  const [glassPattern, setGlassPatternState] = useState<GlassPattern>("silk");
  const [glassOpacity, setGlassOpacityState] = useState<number>(0.68);
  const [accentKey, setAccentKey] = useState<AccentKey>(DEFAULT_ACCENT);
  const [customHex, setCustomHex] = useState<string>(DEFAULT_CUSTOM_HEX);
  const [customToHex, setCustomToHex] = useState<string>(DEFAULT_CUSTOM_TO_HEX);
  const [customGradient, setCustomGradient] = useState<boolean>(false);
  const [customHistory, setCustomHistory] = useState<string[]>([
    "#FF375F", "#06B6D4", "#6366F1", "#14B8A6", "#F97316", "#EC4899",
  ]);

  useEffect(() => {
    AsyncStorage.multiGet([
      STORAGE_MODE,
      STORAGE_ACCENT,
      STORAGE_GLASS,
      STORAGE_CUSTOM_HEX,
      STORAGE_CUSTOM_TO,
      STORAGE_CUSTOM_GRAD,
      STORAGE_CUSTOM_HIST,
      STORAGE_GLASS_PATTERN,
      STORAGE_GLASS_OPACITY,
    ]).then((pairs) => {
      const m = pairs[0][1];
      const a = pairs[1][1];
      const g = pairs[2][1];
      const ch = normalizeHex(pairs[3][1]);
      const ct = normalizeHex(pairs[4][1]);
      const cg = pairs[5][1];
      const histRaw = pairs[6][1];
      const gp = pairs[7][1];
      const go = pairs[8][1];

      if (m === "dark" || m === "light") setModeState(m);
      if (ch) setCustomHex(ch);
      if (ct) setCustomToHex(ct);
      if (cg === "1" || cg === "0") setCustomGradient(cg === "1");
      if (a === "custom" || (a && a in ACCENTS)) {
        setAccentKey(a as AccentKey);
      } else if (a === "rose") {
        setAccentKey("custom");
        if (!ch) setCustomHex("#FF375F");
      }
      if (g === "0" || g === "1") setGlassState(g === "1");
      if (gp && VALID_PATTERNS.includes(gp as GlassPattern)) setGlassPatternState(gp as GlassPattern);
      if (go) {
        const parsedOp = parseFloat(go);
        if (Number.isFinite(parsedOp)) setGlassOpacityState(Math.max(0.1, Math.min(1, parsedOp)));
      }
      if (histRaw) {
        try {
          const parsed = JSON.parse(histRaw);
          if (Array.isArray(parsed)) {
            const clean = parsed.map((x) => normalizeHex(String(x))).filter((x): x is string => !!x);
            if (clean.length) setCustomHistory(clean.slice(0, 6));
          }
        } catch {
          // Ignore malformed history cache cleanly.
        }
      }
    });
  }, []);

  const setMode = useCallback((next: "dark" | "light") => {
    setModeState(next);
    AsyncStorage.setItem(STORAGE_MODE, next);
  }, []);

  const toggleMode = useCallback(() => {
    setModeState((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      AsyncStorage.setItem(STORAGE_MODE, next);
      return next;
    });
  }, []);

  const setGlass = useCallback((enabled: boolean) => {
    setGlassState(enabled);
    AsyncStorage.setItem(STORAGE_GLASS, enabled ? "1" : "0");
  }, []);

  const toggleGlass = useCallback(() => {
    setGlassState((prev) => {
      const next = !prev;
      AsyncStorage.setItem(STORAGE_GLASS, next ? "1" : "0");
      return next;
    });
  }, []);

  const setGlassPattern = useCallback((pattern: GlassPattern) => {
    setGlassPatternState(pattern);
    AsyncStorage.setItem(STORAGE_GLASS_PATTERN, pattern);
  }, []);

  const opTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setGlassOpacity = useCallback((opacity: number) => {
    const clamped = Math.max(0.1, Math.min(1, Math.round(opacity * 100) / 100));
    setGlassOpacityState(clamped);
    if (opTimerRef.current) clearTimeout(opTimerRef.current);
    opTimerRef.current = setTimeout(() => {
      AsyncStorage.setItem(STORAGE_GLASS_OPACITY, String(clamped));
    }, 120);
  }, []);

  const setAccent = useCallback((key: AccentKey) => {
    setAccentKey(key);
    AsyncStorage.setItem(STORAGE_ACCENT, key);
  }, []);

  const setCustomAccent = useCallback((rawHex: string, opts?: { gradient?: boolean; toHex?: string }) => {
    const clean = normalizeHex(rawHex);
    if (!clean) return;
    const isGrad = !!opts?.gradient;
    const cleanTo = normalizeHex(opts?.toHex) ?? customToHex;
    setCustomHex(clean);
    setCustomToHex(cleanTo);
    setCustomGradient(isGrad);
    setAccentKey("custom");
    AsyncStorage.multiSet([
      [STORAGE_CUSTOM_HEX, clean],
      [STORAGE_CUSTOM_TO, cleanTo],
      [STORAGE_CUSTOM_GRAD, isGrad ? "1" : "0"],
      [STORAGE_ACCENT, "custom"],
    ]);
    setCustomHistory((prev) => {
      const add = isGrad ? [clean, cleanTo] : [clean];
      const merged = [...add, ...prev.filter((x) => !add.includes(x))].slice(0, 6);
      AsyncStorage.setItem(STORAGE_CUSTOM_HIST, JSON.stringify(merged));
      return merged;
    });
  }, [customToHex]);

  const resetAppearance = useCallback(() => {
    setAccentKey(DEFAULT_ACCENT);
    setGlassState(true);
    setGlassPatternState("silk");
    setGlassOpacityState(0.68);
    setCustomGradient(false);
    AsyncStorage.multiSet([
      [STORAGE_ACCENT, DEFAULT_ACCENT],
      [STORAGE_GLASS, "1"],
      [STORAGE_GLASS_PATTERN, "silk"],
      [STORAGE_GLASS_OPACITY, "0.68"],
      [STORAGE_CUSTOM_GRAD, "0"],
    ]);
  }, []);

  const resolved = resolveAccent(mode, accentKey, customHex, customToHex, customGradient);
  const brand = useMemo(() => {
    applyPalette(paletteOf(mode, resolved.hex, glass));
    return buildTokens(mode, accentKey, glass, glassPattern, glassOpacity, customHex, customToHex, customGradient);
  }, [mode, accentKey, glass, glassPattern, glassOpacity, customHex, customToHex, customGradient, resolved.hex]);
  const themeKey = `${mode}-${accentKey === "custom" ? `${customHex}-${customGradient ? customToHex : "solid"}` : accentKey}-${glass ? "glass" : "solid"}`;

  return (
    <ThemeContext.Provider
      value={{
        themeKey,
        mode,
        glass,
        glassPattern,
        glassOpacity,
        accentKey,
        accentLabel: resolved.label,
        customHex,
        customToHex,
        customGradient,
        customHistory,
        brand,
        toggleMode,
        setMode,
        toggleGlass,
        setGlass,
        setGlassPattern,
        setGlassOpacity,
        setAccent,
        setCustomAccent,
        resetAppearance,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useBrand(): BrandTokens {
  const ctx = useContext(ThemeContext);
  if (!ctx) return buildTokens("dark", DEFAULT_ACCENT, true, "silk", 0.68, DEFAULT_CUSTOM_HEX, DEFAULT_CUSTOM_TO_HEX, false);
  return ctx.brand;
}

export function useTheme(): ThemeCtx {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
