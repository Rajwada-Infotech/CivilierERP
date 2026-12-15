// Hex conversions of the web app's theme tokens (src/index.css) — the five the web's ThemeSwitcher offers: Dark (the
// default, ":root"), Light, Glass, BW and Sage. RN styles take hex / rgba, not CSS custom properties, so the values are
// computed once here. Every value is a 6-digit hex: screens append an alpha byte (`${colors.card}80`), which an rgba()
// string would break.
//
// `colors` and `sheet` are the palette in use. They are plain objects that applyTheme() rewrites in place, and every
// screen reads them as it draws — so switching theme rewrites them and redraws the app (ThemeContext remounts the
// navigator, keeping the open page). Nothing may copy a colour out of them at import time.
export type ThemeName = "dark" | "light";
type Palette = { background: string; foreground: string; card: string; primary: string; muted: string; mutedForeground: string; destructive: string; border: string; onPrimary: string };

// Warm "espresso & sand" palette: deep brown-black with a sand accent (dark), warm cream with a caramel accent (light).
const PALETTES: Record<ThemeName, Palette> = {
  dark: { background: "#121010", foreground: "#f3ede5", card: "#1d1a17", primary: "#c9a97c", muted: "#2a2521", mutedForeground: "#a59b8f", destructive: "#e2604f", border: "#36302a", onPrimary: "#1d1a17" },
  light: { background: "#f4efe7", foreground: "#2a2420", card: "#fffcf7", primary: "#9c7a4e", muted: "#ebe3d7", mutedForeground: "#7b7066", destructive: "#c4453a", border: "#e3d9cb", onPrimary: "#fffcf7" },
};

export const THEMES: { name: ThemeName; label: string; swatch: string }[] = [
  { name: "dark", label: "Dark", swatch: "#1d1a17" },
  { name: "light", label: "Light", swatch: "#f4efe7" },
];
export const isLightTheme = (t: ThemeName) => t === "light";

export const colors: Palette = { ...PALETTES.dark };

// The drawing sheet's own tones (web: .crm-sheet in components/sheet/Sheet.tsx) — the same derivations from the
// tokens above. Ink is the foreground colour; everything else is a step of it, the border, or the primary.
const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};
const sheetOf = (c: Palette) => ({
  paper: c.card, // --sheet
  ink: c.foreground,
  ink2: rgba(c.foreground, 0.78),
  graphite: c.mutedForeground, // labels, captions
  faint: rgba(c.mutedForeground, 0.6),
  rule: c.border, // hairlines between cells
  ruleSoft: rgba(c.border, 0.55), // between rows
  line40: rgba(c.foreground, 0.4), // input borders
  line15: rgba(c.foreground, 0.15),
  blue: c.primary,
  blueWash: rgba(c.primary, 0.1),
  blueTint: rgba(c.primary, 0.18),
  red: c.destructive,
  redWash: rgba(c.destructive, 0.1),
  grid: rgba(c.foreground, 0.04),
  hatch: rgba(c.foreground, 0.24),
  surface: c.muted, // soft fill for tiles, inputs, secondary buttons
  accent: c.primary,
  onAccent: c.onPrimary,
  accentWash: rgba(c.primary, 0.16),
});
export const sheet = sheetOf(colors);

/** Makes `theme` the palette in use. Only ThemeContext should call this — it also redraws the app. */
export function applyTheme(theme: ThemeName) {
  Object.assign(colors, PALETTES[theme] ?? PALETTES.dark);
  Object.assign(sheet, sheetOf(colors));
}

// The sheet has no per-module colours: a module is told by its name and icon, drawn in ink like everything else. Kept
// as a map so the screens that look an accent up by module still compile; every entry is ink.
const ink = { get value() { return colors.foreground; } };
export const moduleAccents = {
  get finance() { return ink.value; },
  get material() { return ink.value; },
  get engineering() { return ink.value; },
  get civilworkdpr() { return ink.value; },
  get followup() { return ink.value; },
  get approvals() { return ink.value; },
  get sales() { return ink.value; },
  get salesAutomation() { return ink.value; },
  get ticket() { return ink.value; },
  get admin() { return ink.value; },
  get dba() { return ink.value; },
};
