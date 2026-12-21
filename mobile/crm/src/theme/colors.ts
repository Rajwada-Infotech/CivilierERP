import { Platform, type ViewStyle } from "react-native";

// Hex conversion of the web app's default dark theme HSL tokens
// (src/index.css :root, @layer base — "DARK THEME (default)"). RN styles
// take hex/rgba, not CSS custom properties, so these are computed once
// here rather than re-deriving HSL math in every component.
//
//   --background: 240 20% 6%   --foreground: 220 20% 92%
//   --card: 240 18% 10%        --primary: 239 84% 67%
//   --secondary: 263 70% 58%   --muted: 240 15% 15%
//   --muted-foreground: 220 10% 55%  --destructive: 0 72% 51%
//   --border: 240 15% 18%      --surface: 240 18% 12%
//   --accent-3: 217 91% 60%
export const colors = {
  background: "#000000",
  foreground: "#FFFFFF",
  card: "#1C1C1E",
  primary: "#0A84FF",
  secondary: "#5E5CE6",
  muted: "#2C2C2E",
  mutedForeground: "#8E8E93",
  destructive: "#FF453A",
  border: "#38383A",
  surface: "#1C1C1E",
  accentBlue: "#0A84FF",
};
// Not `as const`: the light / dark switch and the accent picker (ThemeContext.tsx) rewrite these in place through
// applyPalette below, so every screen that reads them — the Maintenance and Approval screens included — follows.

// Per-module accent colors — these are hardcoded hex in the web app too
// (Home.tsx passes them as literal props, not theme tokens), so they're
// identical across every theme there and here.
export const moduleAccents = {
  finance: "#3b82f6",
  material: "#8b5cf6",
  engineering: "#ec4899",
  civilworkdpr: "#0891b2",
  followup: "#0d9488",
  approvals: "#f59e0b",
  sales: "#7c3aed",
  salesAutomation: "#f97316",
  ticket: "#ef4444",
  admin: "#a855f7",
  dba: "#10b981",
  // This app's own module — matches web's MAINTENANCE_ACCENT
  // (src/components/maintenance/MaintenanceShell.tsx).
  maintenance: "#65a30d",
  // The CRM module — the web's own CRM tile colour (src/pages/home/homeTiles.ts).
  crm: "#e11d48",
};

// The drawing sheet's own tones, the same derivation the other CivilierERP apps use (mobile/employee / mobile/admin
// src/theme/colors.ts sheetOf, from the web's .crm-sheet): ink is the foreground colour, everything else a step of
// it, the border or the primary. Read by components/sheet/Sheet.tsx (the customer screens' kit).
const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};
export const sheet: Record<string, string> = {
  paper: colors.surface,
  ink: colors.foreground,
  ink2: rgba(colors.foreground, 0.78),
  graphite: colors.mutedForeground,
  faint: rgba(colors.mutedForeground, 0.6),
  rule: colors.border,
  ruleSoft: rgba(colors.border, 0.55),
  line40: rgba(colors.foreground, 0.4),
  line15: rgba(colors.foreground, 0.15),
  blue: colors.primary,
  blueWash: rgba(colors.primary, 0.1),
  blueTint: rgba(colors.primary, 0.18),
  red: colors.destructive,
  redWash: rgba(colors.destructive, 0.1),
  grid: rgba(colors.foreground, 0.04),
  hatch: rgba(colors.foreground, 0.24),
  /** A soft fill for tiles and pills on a card. */
  wash: rgba(colors.foreground, 0.06),
};

/** The palette the app shows, from the theme (ThemeContext.tsx): the page, card, text and line colours as hex (screens
 * add an alpha to them, e.g. `${colors.border}80`), the accent, and the drawing sheet's tones derived from them. */
export interface Palette {
  dark: boolean; glass: boolean;
  background: string; card: string; surface: string; muted: string;
  foreground: string; mutedForeground: string; border: string; accent: string; destructive: string;
}
/** The app's glass, live like `colors`: `card` (a frosted card on the page), `panel` (a sheet or dialog over it) and
 * `scrim` (the dimmed page behind one). Web blurs what is behind; a phone blurs sheets via BlurView or translucent fill. */
const frost = (px: number, sat = 210, sheen?: string) => (Platform.OS === "web"
  ? ({
      backdropFilter: `blur(${px}px) saturate(${sat}%)`,
      WebkitBackdropFilter: `blur(${px}px) saturate(${sat}%)`,
      transition: "background-color 240ms cubic-bezier(0.22,1,0.36,1), border-color 240ms ease, box-shadow 240ms ease",
      ...(sheen ? { backgroundImage: sheen } : {}),
    } as unknown as ViewStyle) : {});
const materialOf = (dark: boolean, glass = false): Record<"card" | "panel" | "scrim", ViewStyle> => {
  const web = Platform.OS === "web";
  if (glass) {
    return {
      card: {
        backgroundColor: dark ? "rgba(26, 28, 36, 0.48)" : "rgba(255, 255, 255, 0.56)",
        borderWidth: 1,
        borderColor: dark ? "rgba(255, 255, 255, 0.16)" : "rgba(255, 255, 255, 0.85)",
        boxShadow: dark
          ? "0px 10px 32px rgba(0, 0, 0, 0.42), inset 0px 1.5px 0px rgba(255, 255, 255, 0.22), inset 0px -1px 0px rgba(255, 255, 255, 0.05)"
          : "0px 8px 26px rgba(15, 23, 42, 0.07), inset 0px 1.5px 0px rgba(255, 255, 255, 0.96), inset 0px -1px 0px rgba(15, 23, 42, 0.04)",
        ...frost(
          28,
          210,
          dark
            ? "linear-gradient(155deg, rgba(255,255,255,0.11) 0%, rgba(255,255,255,0.025) 45%, rgba(255,255,255,0.055) 100%)"
            : "linear-gradient(155deg, rgba(255,255,255,0.86) 0%, rgba(255,255,255,0.44) 55%, rgba(255,255,255,0.72) 100%)",
        ),
      },
      panel: {
        backgroundColor: dark ? (web ? "rgba(20, 22, 28, 0.66)" : "rgba(28, 28, 34, 0.92)") : (web ? "rgba(255, 255, 255, 0.68)" : "rgba(255, 255, 255, 0.94)"),
        borderWidth: 1,
        borderColor: dark ? "rgba(255, 255, 255, 0.20)" : "rgba(255, 255, 255, 0.92)",
        boxShadow: dark
          ? "0px 20px 52px rgba(0, 0, 0, 0.64), inset 0px 1.5px 0px rgba(255, 255, 255, 0.26), inset 0px -1px 0px rgba(255, 255, 255, 0.06)"
          : "0px 16px 42px rgba(15, 23, 42, 0.12), inset 0px 1.5px 0px rgba(255, 255, 255, 1), inset 0px -1px 0px rgba(15, 23, 42, 0.04)",
        ...frost(
          36,
          220,
          dark
            ? "linear-gradient(160deg, rgba(255,255,255,0.13) 0%, rgba(255,255,255,0.03) 50%, rgba(255,255,255,0.06) 100%)"
            : "linear-gradient(160deg, rgba(255,255,255,0.90) 0%, rgba(255,255,255,0.58) 55%, rgba(255,255,255,0.78) 100%)",
        ),
      },
      scrim: { backgroundColor: dark ? "rgba(0, 0, 0, 0.58)" : "rgba(15, 23, 42, 0.18)", ...frost(14, 150) },
    };
  }
  return {
    card: {
      backgroundColor: dark ? "#1C1C1E" : "#FFFFFF",
      borderWidth: 1,
      borderColor: dark ? "rgba(60,60,67,0.36)" : "rgba(60,60,67,0.18)",
      boxShadow: dark
        ? "none"
        : "0px 1px 4px rgba(0,0,0,0.04)",
    },
    panel: {
      backgroundColor: dark ? (web ? "rgba(28,28,30,0.94)" : "#1C1C1E") : (web ? "rgba(255,255,255,0.94)" : "#FFFFFF"),
      borderWidth: 1,
      borderColor: dark ? "rgba(60,60,67,0.36)" : "rgba(60,60,67,0.22)",
      boxShadow: dark
        ? "0px 10px 30px rgba(0,0,0,0.75)"
        : "0px 8px 28px rgba(0,0,0,0.12)",
      ...frost(28),
    },
    scrim: { backgroundColor: dark ? "rgba(0,0,0,0.72)" : "rgba(0,0,0,0.28)", ...frost(6) },
  };
};
export const material = materialOf(true, true);

/** The accent the person picked (ThemeContext.tsx) — read it as a live value (`import { accent }`), not copied once. */
export let accent = moduleAccents.crm;
export function applyPalette(p: Palette) {
  accent = p.accent;
  Object.assign(colors, {
    background: p.background, card: p.card, surface: p.surface, muted: p.muted,
    foreground: p.foreground, mutedForeground: p.mutedForeground, border: p.border, primary: p.accent, destructive: p.destructive,
  });
  moduleAccents.crm = p.accent;
  Object.assign(material, materialOf(p.dark, p.glass));
  Object.assign(sheet, {
    paper: colors.surface, ink: colors.foreground, ink2: rgba(colors.foreground, 0.78), graphite: colors.mutedForeground,
    faint: rgba(colors.mutedForeground, 0.6), rule: colors.border, ruleSoft: rgba(colors.border, 0.55),
    line40: rgba(colors.foreground, 0.4), line15: rgba(colors.foreground, 0.15), blue: colors.primary,
    blueWash: rgba(colors.primary, 0.1), blueTint: rgba(colors.primary, 0.18), red: colors.destructive,
    redWash: rgba(colors.destructive, 0.1), grid: rgba(colors.foreground, 0.04), hatch: rgba(colors.foreground, 0.24),
    wash: rgba(colors.foreground, 0.06),
  });
}
