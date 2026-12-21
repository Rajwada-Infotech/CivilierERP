import { Platform, type ViewStyle } from "react-native";

// Quiet Luxury Obsidian (Dark) & Warm Alabaster (Light) architectural palette for Civilier Home.
// Mutated in place by applyPalette() from ThemeContext so static color consumers stay synchronized.
export const colors = {
  background: "#0A0B0E",
  foreground: "#FFFFFF",
  card: "#14151A",
  primary: "#D4AF6A",
  secondary: "#8F9BB3",
  muted: "#20222A",
  mutedForeground: "#9CA3AF",
  destructive: "#FF453A",
  border: "#2A2C34",
  surface: "#14151A",
  accentBlue: "#D4AF6A",
};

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
  maintenance: "#65a30d",
  crm: "#e11d48",
};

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
  wash: rgba(colors.foreground, 0.06),
};

export interface Palette {
  dark: boolean;
  glass: boolean;
  background: string;
  card: string;
  surface: string;
  muted: string;
  foreground: string;
  mutedForeground: string;
  border: string;
  accent: string;
  destructive: string;
}

const frost = (px: number, sat = 210, sheen?: string) =>
  Platform.OS === "web"
    ? ({
        backdropFilter: `blur(${px}px) saturate(${sat}%)`,
        WebkitBackdropFilter: `blur(${px}px) saturate(${sat}%)`,
        transition:
          "background-color 240ms cubic-bezier(0.22,1,0.36,1), border-color 240ms ease, box-shadow 240ms ease",
        ...(sheen ? { backgroundImage: sheen } : {}),
      } as unknown as ViewStyle)
    : {};

const materialOf = (dark: boolean, glass = false): Record<"card" | "panel" | "scrim", ViewStyle> => {
  const web = Platform.OS === "web";
  if (glass) {
    return {
      card: {
        backgroundColor: dark ? "rgba(18, 22, 34, 0.44)" : "rgba(255, 255, 255, 0.62)",
        borderWidth: 1,
        borderColor: dark ? "rgba(255, 255, 255, 0.22)" : "rgba(255, 255, 255, 0.90)",
        ...(web
          ? {
              boxShadow: dark
                ? "0px 14px 36px rgba(0, 0, 0, 0.48), inset 0px 1.5px 0px rgba(255, 255, 255, 0.28), inset 0px -1px 0px rgba(255, 255, 255, 0.08)"
                : "0px 10px 30px rgba(15, 23, 42, 0.09), inset 0px 1.5px 0px rgba(255, 255, 255, 1), inset 0px -1px 0px rgba(15, 23, 42, 0.05)",
            }
          : {}),
        ...frost(
          32,
          230,
          dark
            ? "linear-gradient(150deg, rgba(255,255,255,0.18) 0%, rgba(255,255,255,0.03) 45%, rgba(255,255,255,0.08) 100%)"
            : "linear-gradient(150deg, rgba(255,255,255,0.72) 0%, rgba(255,255,255,0.28) 55%, rgba(255,255,255,0.52) 100%)",
        ),
      },
      panel: {
        backgroundColor: dark
          ? web
            ? "rgba(18, 20, 28, 0.62)"
            : "rgba(20, 22, 30, 0.84)"
          : web
            ? "rgba(255, 255, 255, 0.66)"
            : "rgba(255, 255, 255, 0.88)",
        borderWidth: 1,
        borderColor: dark ? "rgba(255, 255, 255, 0.22)" : "rgba(255, 255, 255, 0.92)",
        ...(web
          ? {
              boxShadow: dark
                ? "0px 20px 52px rgba(0, 0, 0, 0.66), inset 0px 1.5px 0px rgba(255, 255, 255, 0.28), inset 0px -1px 0px rgba(255, 255, 255, 0.07)"
                : "0px 16px 42px rgba(15, 23, 42, 0.13), inset 0px 1.5px 0px rgba(255, 255, 255, 1), inset 0px -1px 0px rgba(15, 23, 42, 0.05)",
            }
          : {}),
        ...frost(
          38,
          225,
          dark
            ? "linear-gradient(160deg, rgba(255,255,255,0.14) 0%, rgba(255,255,255,0.035) 50%, rgba(255,255,255,0.07) 100%)"
            : "linear-gradient(160deg, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.58) 55%, rgba(255,255,255,0.82) 100%)",
        ),
      },
      scrim: { backgroundColor: dark ? "rgba(0, 0, 0, 0.56)" : "rgba(15, 23, 42, 0.20)", ...frost(14, 150) },
    };
  }
  return {
    card: {
      backgroundColor: dark ? "#14151A" : "#FFFFFF",
      borderWidth: 1,
      borderColor: dark ? "rgba(255,255,255,0.10)" : "rgba(42,38,30,0.12)",
      ...(web ? { boxShadow: dark ? "none" : "0px 2px 10px rgba(24,20,14,0.04)" } : {}),
    },
    panel: {
      backgroundColor: dark ? (web ? "rgba(20,21,26,0.95)" : "#14151A") : web ? "rgba(255,255,255,0.96)" : "#FFFFFF",
      borderWidth: 1,
      borderColor: dark ? "rgba(255,255,255,0.12)" : "rgba(42,38,30,0.14)",
      ...(web ? { boxShadow: dark ? "0px 10px 30px rgba(0,0,0,0.75)" : "0px 8px 28px rgba(24,20,14,0.10)" } : {}),
      ...frost(28),
    },
    scrim: { backgroundColor: dark ? "rgba(0,0,0,0.72)" : "rgba(18,16,12,0.28)", ...frost(6) },
  };
};

export const material = materialOf(true, true);

export let accent = colors.primary;

export function applyPalette(p: Palette) {
  accent = p.accent;
  Object.assign(colors, {
    background: p.background,
    card: p.card,
    surface: p.surface,
    muted: p.muted,
    foreground: p.foreground,
    mutedForeground: p.mutedForeground,
    border: p.border,
    primary: p.accent,
    destructive: p.destructive,
  });
  Object.assign(material, materialOf(p.dark, p.glass));
  Object.assign(sheet, {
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
    wash: rgba(colors.foreground, 0.06),
  });
}

// Backward-compatible static export; customer screens read live tokens via useBrand().
export const brand = {
  heroFrom: "#1C1C1E",
  heroMid: "#1C1C1E",
  heroTo: "#2C2C2E",
  gold: "#0A84FF",
  goldLight: "#409CFF",
  goldSoft: "rgba(10,132,255,0.16)",
  surface: "#000000",
  surfaceCard: "#1C1C1E",
  surfaceGlass: "rgba(255,255,255,0.08)",
  textPrimary: "#FFFFFF",
  textSecondary: "#8E8E93",
  textFaint: "#8E8E93",
  success: "#30D158",
  successSoft: "rgba(48,209,88,0.16)",
  warning: "#FF9F0A",
  warningSoft: "rgba(255,159,10,0.16)",
  danger: "#FF453A",
  dangerSoft: "rgba(255,69,58,0.16)",
  border: "rgba(60,60,67,0.36)",
  borderGold: "rgba(10,132,255,0.40)",
} as const;
