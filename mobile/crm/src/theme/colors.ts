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
  background: "#0c0c12",
  foreground: "#e7e9ef",
  card: "#15151e",
  primary: "#6467f2",
  secondary: "#8249df",
  muted: "#21212c",
  mutedForeground: "#818898",
  destructive: "#dc2828",
  border: "#272735",
  surface: "#191924",
  accentBlue: "#3c83f6",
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
  dark: boolean;
  background: string; card: string; surface: string; muted: string;
  foreground: string; mutedForeground: string; border: string; accent: string; destructive: string;
}
/** The app's glass, live like `colors`: `card` (a frosted card on the page), `panel` (a sheet or dialog over it) and
 * `scrim` (the dimmed page behind one). The light along the top edge is an inset shadow and the depth an outer one
 * (boxShadow, not elevation: Android draws elevation through a see-through card). Web blurs what is behind; a phone
 * can't blur behind a Modal, so its panel is nearly solid. */
const frost = (px: number) => (Platform.OS === "web"
  ? ({ backdropFilter: `blur(${px}px) saturate(180%)`, WebkitBackdropFilter: `blur(${px}px) saturate(180%)` } as unknown as ViewStyle) : {});
const materialOf = (dark: boolean): Record<"card" | "panel" | "scrim", ViewStyle> => {
  const web = Platform.OS === "web";
  return {
    card: {
      backgroundColor: dark ? "rgba(24,34,70,0.50)" : "rgba(255,255,255,0.70)",
      borderWidth: 1, borderColor: dark ? "rgba(255,255,255,0.10)" : "rgba(255,255,255,0.85)",
      boxShadow: dark ? "0px 10px 28px rgba(0,0,0,0.30), inset 0px 1px 0px rgba(255,255,255,0.16)"
        : "0px 8px 24px rgba(15,23,42,0.08), inset 0px 1px 0px rgba(255,255,255,0.95)",
      ...frost(24),
    },
    panel: {
      backgroundColor: dark ? (web ? "rgba(20,29,60,0.88)" : "rgba(17,25,52,0.98)") : (web ? "rgba(250,252,255,0.92)" : "rgba(250,252,255,0.99)"),
      borderWidth: 1, borderColor: dark ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.90)",
      boxShadow: dark ? "0px 0px 44px rgba(0,0,0,0.55), inset 0px 1px 0px rgba(255,255,255,0.22)"
        : "0px 0px 40px rgba(15,23,42,0.20), inset 0px 1px 0px rgba(255,255,255,1)",
      ...frost(40),
    },
    scrim: { backgroundColor: dark ? "rgba(3,6,16,0.58)" : "rgba(15,23,42,0.28)", ...frost(6) },
  };
};
export const material = materialOf(true);

/** The accent the person picked (ThemeContext.tsx) — read it as a live value (`import { accent }`), not copied once. */
export let accent = moduleAccents.crm;
export function applyPalette(p: Palette) {
  accent = p.accent;
  Object.assign(colors, {
    background: p.background, card: p.card, surface: p.surface, muted: p.muted,
    foreground: p.foreground, mutedForeground: p.mutedForeground, border: p.border, primary: p.accent, destructive: p.destructive,
  });
  moduleAccents.crm = p.accent;
  Object.assign(material, materialOf(p.dark));
  Object.assign(sheet, {
    paper: colors.surface, ink: colors.foreground, ink2: rgba(colors.foreground, 0.78), graphite: colors.mutedForeground,
    faint: rgba(colors.mutedForeground, 0.6), rule: colors.border, ruleSoft: rgba(colors.border, 0.55),
    line40: rgba(colors.foreground, 0.4), line15: rgba(colors.foreground, 0.15), blue: colors.primary,
    blueWash: rgba(colors.primary, 0.1), blueTint: rgba(colors.primary, 0.18), red: colors.destructive,
    redWash: rgba(colors.destructive, 0.1), grid: rgba(colors.foreground, 0.04), hatch: rgba(colors.foreground, 0.24),
    wash: rgba(colors.foreground, 0.06),
  });
}
