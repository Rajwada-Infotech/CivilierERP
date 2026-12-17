// The app's theme — Civilier Home's (mobile/maintenance src/theme/ThemeContext.tsx): dark / light mode and the accent
// the person picks (More → Appearance), kept on the phone. Screens built on the kit (screens/crm/ui.tsx) read it with
// useBrand(); every other screen reads `colors` / `sheet` (theme/colors.ts), which applyPalette keeps in step, and the
// app redraws when the theme changes (themeKey, App.tsx).
import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { applyPalette, type Palette } from "./colors";

// ---------------------------------------------------------------------------
// Accent palette
// ---------------------------------------------------------------------------
export const ACCENTS = {
  gold:    { key: "gold",    hex: "#EAB308", label: "Gold",    grad: ["#FDE047", "#EAB308", "#B45309"] as const },
  violet:  { key: "violet",  hex: "#8B5CF6", label: "Violet",  grad: ["#C084FC", "#8B5CF6", "#4338CA"] as const },
  emerald: { key: "emerald", hex: "#10B981", label: "Emerald", grad: ["#34D399", "#10B981", "#0F766E"] as const },
  sky:     { key: "sky",     hex: "#0EA5E9", label: "Cyan-Indigo", grad: ["#38BDF8", "#3B82F6", "#6366F1"] as const },
  rose:    { key: "rose",    hex: "#F43F5E", label: "Rose",    grad: ["#FB7185", "#F43F5E", "#BE123C"] as const },
} as const;
export type AccentKey = keyof typeof ACCENTS;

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
  accent: string; accentSoft: string; accentBorder: string;
  /** Light → accent → deep: the fill for primary buttons and avatars (LinearGradient colors). */
  accentGradient: readonly [string, string, string];
  /** The page colour, see-through: the floating glass top bar (and anything else laid over scrolling content). */
  chrome: string;
  isDark: boolean;
};

function hex2rgba(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** The accent made lighter (t > 0, towards white) or deeper (t < 0, towards black). */
function shade(hex: string, t: number) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (s: number) => { const c = (n >> s) & 255; return Math.round(t >= 0 ? c + (255 - c) * t : c * (1 + t)); };
  return `#${((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1)}`;
}

/** The deep purple gradient (the user's choice, 2026-11-18) — the same in light and dark, so its text is always light.
 * The hero cards and the screens' dark header blocks all use it. */
export const HERO = { heroFrom: "#050A1E", heroMid: "#0B1638", heroTo: "#162454" } as const;
export const HERO_GRADIENT = [HERO.heroFrom, HERO.heroMid, HERO.heroTo] as const;

// Surfaces step up in lightness instead of being outlined (tonal elevation): page → card → raised.
// The home card (hero*) is always deep, in both modes — like a premium bank card — so its text is always light.
function buildTokens(mode: "dark" | "light", accentKey: AccentKey): BrandTokens {
  const accent = ACCENTS[accentKey].hex;
  const isDark  = mode === "dark";
  const accentGradient = ACCENTS[accentKey].grad ?? ([shade(accent, 0.28), accent, shade(accent, -0.22)] as const);
  const hero = HERO;

  if (isDark) {
    return {
      ...hero, accentGradient,
      gold: accent, goldLight: accent, goldSoft: hex2rgba(accent, 0.16),
      surface: "#050814", chrome: "rgba(6, 10, 24, 0.78)", surfaceCard: "rgba(15, 24, 52, 0.62)", surfaceGlass: "rgba(255, 255, 255, 0.08)",
      textPrimary: "#F8FAFC", textSecondary: "rgba(226,232,240,0.70)", textFaint: "rgba(226,232,240,0.42)",
      success: "#10B981", successSoft: "rgba(16,185,129,0.16)",
      warning: "#FBBF24", warningSoft: "rgba(251,191,36,0.15)",
      danger: "#FB7185", dangerSoft: "rgba(251,113,133,0.16)",
      border: "rgba(255, 255, 255, 0.11)", borderGold: hex2rgba(accent, 0.42),
      accent, accentSoft: hex2rgba(accent, 0.16), accentBorder: hex2rgba(accent, 0.44),
      isDark: true,
    };
  }
  return {
    ...hero, accentGradient,
    gold: accent, goldLight: accent, goldSoft: hex2rgba(accent, 0.13),
    surface: "#ECF2FB", chrome: "rgba(236, 242, 251, 0.82)", surfaceCard: "rgba(255, 255, 255, 0.72)", surfaceGlass: "rgba(15, 23, 42, 0.055)",
    textPrimary: "#0F172A", textSecondary: "rgba(15,23,42,0.65)", textFaint: "rgba(15,23,42,0.40)",
    success: "#059669", successSoft: "rgba(5,150,105,0.12)",
    warning: "#D97706", warningSoft: "rgba(217,119,6,0.12)",
    danger: "#E11D48", dangerSoft: "rgba(225,29,72,0.11)",
    border: "rgba(15, 23, 42, 0.085)", borderGold: hex2rgba(accent, 0.40),
    accent, accentSoft: hex2rgba(accent, 0.13), accentBorder: hex2rgba(accent, 0.42),
    isDark: false,
  };
}

/** The same theme as hex colours, for the screens that read `colors` (they add alphas: `${colors.border}80`). */
function paletteOf(mode: "dark" | "light", accent: string): Palette {
  return mode === "dark"
    ? { dark: true, background: "#050814", card: "#18224680", surface: "#121A36", muted: "#1A2447", foreground: "#F8FAFC", mutedForeground: "#94A3B8", border: "#1B264A", accent, destructive: "#FB7185" }
    : { dark: false, background: "#EFF4FB", card: "#FFFFFFB3", surface: "#FFFFFF", muted: "#E2E8F0", foreground: "#0F172A", mutedForeground: "#475569", border: "#DCE3EE", accent, destructive: "#E11D48" };
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------
export type StartTab = "Home" | "Bookings" | "CRM";

type ThemeCtx = {
  /** Changes whenever the theme does: the app redraws on it, so screens reading `colors` pick the new one up. */
  themeKey: string;
  mode: "dark" | "light";
  accentKey: AccentKey;
  startTab: StartTab;
  brand: BrandTokens;
  toggleMode: () => void;
  setAccent: (key: AccentKey) => void;
  setStartTab: (tab: StartTab) => void;
};

const ThemeContext = createContext<ThemeCtx | null>(null);

const STORAGE_MODE      = "civ_crm_theme_mode";
const STORAGE_ACCENT    = "civ_crm_theme_accent_v2";
const STORAGE_START_TAB = "civ_crm_start_tab";
/** Civilier CRM opens dark in Obsidian & Electric Cyan-Indigo — the person can change both in Appearance. */
const DEFAULT_ACCENT: AccentKey = "sky";

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode,      setMode]      = useState<"dark" | "light">("dark");
  const [accentKey, setAccentKey] = useState<AccentKey>(DEFAULT_ACCENT);
  const [startTab,  setStartTabState] = useState<StartTab>("Home");

  // Load persisted prefs on mount
  useEffect(() => {
    AsyncStorage.multiGet([STORAGE_MODE, STORAGE_ACCENT, STORAGE_START_TAB]).then((pairs) => {
      const m = pairs[0][1];
      const a = pairs[1][1];
      const t = pairs[2][1];
      if (m === "dark" || m === "light") setMode(m);
      if (a && a in ACCENTS) setAccentKey(a as AccentKey);
      if (t === "Home" || t === "Bookings" || t === "CRM") setStartTabState(t);
    });
  }, []);

  const toggleMode = useCallback(() => {
    setMode((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      AsyncStorage.setItem(STORAGE_MODE, next);
      return next;
    });
  }, []);

  const setAccent = useCallback((key: AccentKey) => {
    setAccentKey(key);
    AsyncStorage.setItem(STORAGE_ACCENT, key);
  }, []);

  const setStartTab = useCallback((tab: StartTab) => {
    setStartTabState(tab);
    AsyncStorage.setItem(STORAGE_START_TAB, tab);
  }, []);

  // The palette is applied as the theme is worked out, so this very render already draws in it.
  const brand = useMemo(() => {
    applyPalette(paletteOf(mode, ACCENTS[accentKey].hex));
    return buildTokens(mode, accentKey);
  }, [mode, accentKey]);
  const themeKey = `${mode}-${accentKey}`;

  return (
    <ThemeContext.Provider value={{ themeKey, mode, accentKey, startTab, brand, toggleMode, setAccent, setStartTab }}>
      {children}
    </ThemeContext.Provider>
  );
}

/** Returns the current dynamic brand token set. Use instead of the static `brand` import in customer screens. */
export function useBrand(): BrandTokens {
  const ctx = useContext(ThemeContext);
  if (!ctx) return buildTokens("dark", DEFAULT_ACCENT); // fallback outside provider
  return ctx.brand;
}

export function useTheme(): ThemeCtx {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
