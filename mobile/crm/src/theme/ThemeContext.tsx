// The app's theme — Civilier Home's (mobile/maintenance src/theme/ThemeContext.tsx): dark / light mode, Liquid Glass,
// preset + unlimited custom solid or 2-color gradient accent picker (Settings -> Appearance), kept on the phone.
// Screens built on the kit (screens/crm/ui.tsx) read it with useBrand(); every other screen reads `colors` / `sheet`
// (theme/colors.ts), which applyPalette keeps in step, and the app redraws when the theme changes (themeKey, App.tsx).
import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { applyPalette, type Palette } from "./colors";
import type { GlassPattern } from "@/components/GlassBackgroundPattern";

// ---------------------------------------------------------------------------
// Accent palette
// ---------------------------------------------------------------------------
export const ACCENTS = {
  gold:    { key: "gold",    hex: "#FF9F0A", lightHex: "#B25000", label: "Amber",    grad: ["#FFB340", "#FF9F0A", "#C97A00"] as const },
  violet:  { key: "violet",  hex: "#BF5AF2", lightHex: "#8944AB", label: "Purple",   grad: ["#DA8FFF", "#BF5AF2", "#8944AB"] as const },
  emerald: { key: "emerald", hex: "#30D158", lightHex: "#248A3D", label: "Green",    grad: ["#5DE27B", "#30D158", "#248A3D"] as const },
  sky:     { key: "sky",     hex: "#0A84FF", lightHex: "#0066CC", label: "iOS Blue", grad: ["#409CFF", "#0A84FF", "#0066CC"] as const },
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

export function contrastInk(hex: string): "#000000" | "#FFFFFF" {
  const norm = normalizeHex(hex) ?? DEFAULT_CUSTOM_HEX;
  const n = parseInt(norm.slice(1), 16);
  const chan = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const lum = 0.2126 * chan((n >> 16) & 255) + 0.7152 * chan((n >> 8) & 255) + 0.0722 * chan(n & 255);
  return lum > 0.45 ? "#000000" : "#FFFFFF";
}

// ---------------------------------------------------------------------------
// Brand token shape (matches static brand object in colors.ts)
// ---------------------------------------------------------------------------
export type BrandTokens = {
  heroFrom: string; heroMid: string; heroTo: string;
  gold: string; goldLight: string; goldSoft: string;
  surface: string; surfaceCard: string; surfaceGlass: string;
  textPrimary: string; textSecondary: string; textFaint: string;
  success: string; successSoft: string;
  warning: string; warningSoft: string;
  danger: string; dangerSoft: string;
  border: string; borderGold: string;
  // convenience
  accent: string; accentSecondary: string; accentSoft: string; accentBorder: string;
  /** Contrasting ink (#FFFFFF or #000000) suited for solid/gradient fills of `accent`. */
  accentInk: string;
  /** True when user picked a custom 2-color gradient accent. */
  isGradient: boolean;
  /** Light -> accent -> deep (or custom From -> Mid -> To): fill for buttons, avatars, FABs. */
  accentGradient: readonly [string, string, string];
  /** The page colour, see-through: the floating glass top bar (and anything else laid over scrolling content). */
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

/** The accent made lighter (t > 0, towards white) or deeper (t < 0, towards black). */
function shade(hex: string, t: number) {
  const safe = normalizeHex(hex) ?? DEFAULT_CUSTOM_HEX;
  const n = parseInt(safe.slice(1), 16);
  const ch = (s: number) => {
    const c = (n >> s) & 255;
    return Math.max(0, Math.min(255, Math.round(t >= 0 ? c + (255 - c) * t : c * (1 + t))));
  };
  return `#${((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1)}`.toUpperCase();
}

/** Apple iOS HIG hero card tones — dynamically light (#FFFFFF) or dark (#1C1C1E). */
export const HERO = { heroFrom: "#1C1C1E", heroMid: "#1C1C1E", heroTo: "#2C2C2E" } as const;
export const HERO_LIGHT = { heroFrom: "#FFFFFF", heroMid: "#FFFFFF", heroTo: "#F2F2F7" } as const;
export const HERO_GRADIENT = [HERO.heroFrom, HERO.heroMid, HERO.heroTo] as const;

function resolveAccent(
  mode: "dark" | "light",
  accentKey: AccentKey,
  customHex: string,
  customToHex: string,
  customGradient: boolean,
) {
  if (accentKey !== "custom" && accentKey in ACCENTS) {
    const p = ACCENTS[accentKey];
    const hex = mode === "dark" ? p.hex : p.lightHex;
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
  if (customGradient) {
    const mid = blendHex(safeFrom, safeTo, 0.5);
    return {
      hex: safeFrom,
      secondary: safeTo,
      grad: [safeFrom, mid, safeTo] as const,
      isGradient: true,
      label: `Gradient (${safeFrom} → ${safeTo})`,
    };
  }
  return {
    hex: safeFrom,
    secondary: safeFrom,
    grad: [shade(safeFrom, 0.24), safeFrom, shade(safeFrom, -0.22)] as const,
    isGradient: false,
    label: `Custom (${safeFrom})`,
  };
}

// Apple iOS HIG pure neutral stepping in both modes + optical Liquid Glass mode.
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
      ...hero, accentGradient, accentInk, isGradient: resolved.isGradient, accentSecondary: resolved.secondary,
      gold: accent, goldLight: accent, goldSoft: hex2rgba(accent, 0.16),
      surface: glass ? "#06070A" : "#000000",
      chrome: glass ? "rgba(10, 12, 18, 0.62)" : "rgba(0, 0, 0, 0.90)",
      surfaceCard: glass ? "rgba(30, 30, 36, 0.56)" : "#1C1C1E",
      surfaceGlass: glass ? "rgba(255, 255, 255, 0.11)" : "rgba(255, 255, 255, 0.08)",
      textPrimary: "#FFFFFF", textSecondary: glass ? "#A1A1AA" : "#8E8E93", textFaint: "#8E8E93",
      success: "#30D158", successSoft: "rgba(48,209,88,0.16)",
      warning: "#FF9F0A", warningSoft: "rgba(255,159,10,0.16)",
      danger: "#FF453A", dangerSoft: "rgba(255,69,58,0.16)",
      border: glass ? "rgba(255, 255, 255, 0.13)" : "rgba(60, 60, 67, 0.36)",
      borderGold: hex2rgba(accent, 0.40),
      accent, accentSoft: hex2rgba(accent, 0.16), accentBorder: hex2rgba(accent, 0.40),
      isDark: true,
      glass,
      glassPattern,
      glassOpacity,
    };
  }
  return {
    ...hero, accentGradient, accentInk, isGradient: resolved.isGradient, accentSecondary: resolved.secondary,
    gold: accent, goldLight: accent, goldSoft: hex2rgba(accent, 0.12),
    surface: glass ? "#ECEFF6" : "#F2F2F7",
    chrome: glass ? "rgba(238, 241, 248, 0.68)" : "rgba(242, 242, 247, 0.92)",
    surfaceCard: glass ? "rgba(255, 255, 255, 0.64)" : "#FFFFFF",
    surfaceGlass: glass ? "rgba(255, 255, 255, 0.52)" : "rgba(60, 60, 67, 0.08)",
    textPrimary: "#000000", textSecondary: "rgba(60, 60, 67, 0.64)", textFaint: "rgba(60, 60, 67, 0.56)",
    success: "#248A3D", successSoft: "rgba(52,199,89,0.14)",
    warning: "#B25000", warningSoft: "rgba(255,149,0,0.14)",
    danger: "#D70015", dangerSoft: "rgba(255,59,48,0.12)",
    border: glass ? "rgba(60, 60, 67, 0.14)" : "rgba(60, 60, 67, 0.22)",
    borderGold: hex2rgba(accent, 0.36),
    accent, accentSoft: hex2rgba(accent, 0.12), accentBorder: hex2rgba(accent, 0.36),
    isDark: false,
    glass,
    glassPattern,
    glassOpacity,
  };
}

/** The same theme as hex colours, for the screens that read `colors` (they add alphas: `${colors.border}80`). */
function paletteOf(mode: "dark" | "light", accent: string, glass: boolean): Palette {
  return mode === "dark"
    ? { dark: true, glass, background: glass ? "#06070A" : "#000000", card: "#1C1C1E", surface: "#1C1C1E", muted: "#2C2C2E", foreground: "#FFFFFF", mutedForeground: "#8E8E93", border: "#38383A", accent, destructive: "#FF453A" }
    : { dark: false, glass, background: glass ? "#ECEFF6" : "#F2F2F7", card: "#FFFFFF", surface: "#FFFFFF", muted: "#E5E5EA", foreground: "#000000", mutedForeground: "#636366", border: "#C6C6C8", accent, destructive: "#D70015" };
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------
export type StartTab = "Home" | "Bookings" | "CRM" | "Maintenance";

type ThemeCtx = {
  /** Changes whenever the theme does: the app redraws on it, so screens reading `colors` pick the new one up. */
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
  startTab: StartTab;
  brand: BrandTokens;
  toggleMode: () => void;
  toggleGlass: () => void;
  setGlass: (enabled: boolean) => void;
  setGlassPattern: (pattern: GlassPattern) => void;
  setGlassOpacity: (opacity: number) => void;
  setAccent: (key: AccentKey) => void;
  setCustomAccent: (hex: string, opts?: { gradient?: boolean; toHex?: string }) => void;
  setStartTab: (tab: StartTab) => void;
  resetAppearance: () => void;
};

const ThemeContext = createContext<ThemeCtx | null>(null);

const STORAGE_MODE           = "civ_crm_theme_mode";
const STORAGE_GLASS          = "civ_crm_theme_glass_v1";
const STORAGE_GLASS_PATTERN  = "civ_crm_theme_glass_pattern_v1";
const STORAGE_GLASS_OPACITY  = "civ_crm_theme_glass_opacity_v1";
const STORAGE_ACCENT         = "civ_crm_theme_accent_v2";
const STORAGE_CUSTOM_HEX     = "civ_crm_theme_custom_hex_v1";
const STORAGE_CUSTOM_TO      = "civ_crm_theme_custom_to_v1";
const STORAGE_CUSTOM_GRAD    = "civ_crm_theme_custom_grad_v1";
const STORAGE_CUSTOM_HIST    = "civ_crm_theme_custom_hist_v1";
const STORAGE_START_TAB      = "civ_crm_start_tab";
const DEFAULT_ACCENT: AccentKey = "sky";
const VALID_PATTERNS: GlassPattern[] = ["silk", "doodle", "aurora", "grid", "rings", "minimal"];

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<"dark" | "light">("dark");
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
  const [startTab, setStartTabState] = useState<StartTab>("Home");

  useEffect(() => {
    AsyncStorage.multiGet([
      STORAGE_MODE,
      STORAGE_ACCENT,
      STORAGE_START_TAB,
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
      const t = pairs[2][1];
      const g = pairs[3][1];
      const ch = normalizeHex(pairs[4][1]);
      const ct = normalizeHex(pairs[5][1]);
      const cg = pairs[6][1];
      const histRaw = pairs[7][1];
      const gp = pairs[8][1];
      const go = pairs[9][1];

      if (m === "dark" || m === "light") setMode(m);
      if (ch) setCustomHex(ch);
      if (ct) setCustomToHex(ct);
      if (cg === "1" || cg === "0") setCustomGradient(cg === "1");
      if (a === "custom" || (a && a in ACCENTS)) {
        setAccentKey(a as AccentKey);
      } else if (a === "rose") {
        setAccentKey("custom");
        if (!ch) setCustomHex("#FF375F");
      }
      if (t === "Home" || t === "Bookings" || t === "CRM" || t === "Maintenance") setStartTabState(t);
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

  const toggleMode = useCallback(() => {
    setMode((prev) => {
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

  const setStartTab = useCallback((tab: StartTab) => {
    setStartTabState(tab);
    AsyncStorage.setItem(STORAGE_START_TAB, tab);
  }, []);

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
        startTab,
        brand,
        toggleMode,
        toggleGlass,
        setGlass,
        setGlassPattern,
        setGlassOpacity,
        setAccent,
        setCustomAccent,
        setStartTab,
        resetAppearance,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

/** Returns the current dynamic brand token set. Use instead of the static `brand` import in customer screens. */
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
