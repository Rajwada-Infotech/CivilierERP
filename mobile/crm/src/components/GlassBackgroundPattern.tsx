// Architectural Glass Wallpaper Designs — Silk Mesh, WhatsApp-style Doodle, Aurora, Blueprint Grid, Orbit Rings, Pure Tint.
// Shared identically between the live app canvas (<AmbientBackdrop />) and the Settings thumbnail gallery.
import { Platform, View, type ViewStyle } from "react-native";
import Svg, { Circle, Defs, G, Line, LinearGradient as SvgGrad, Path, Pattern, Rect, Stop } from "react-native-svg";

export type GlassPattern = "silk" | "doodle" | "aurora" | "grid" | "rings" | "minimal";

export const GLASS_PATTERNS: { key: GlassPattern; label: string; sub: string }[] = [
  { key: "silk", label: "Silk Mesh", sub: "Fluid light" },
  { key: "doodle", label: "Pattern", sub: "Line-art" },
  { key: "aurora", label: "Aurora", sub: "Waves" },
  { key: "grid", label: "Blueprint", sub: "Fine grid" },
  { key: "rings", label: "Orbit", sub: "Concentric" },
  { key: "minimal", label: "Pure", sub: "Clean tint" },
];

export function GlassBackdropLayer({
  pattern,
  opacity,
  isDark,
  accent,
  secondary,
  uid,
}: {
  pattern: GlassPattern;
  opacity: number;
  isDark: boolean;
  accent: string;
  secondary: string;
  uid: string;
}) {
  const k = Math.max(0.05, Math.min(1, opacity));
  const strokeInk = isDark ? "#FFFFFF" : "#0F172A";
  const subtleAlpha = isDark ? 0.16 * k : 0.15 * k;
  const strongAlpha = isDark ? 0.24 * k : 0.22 * k;
  const patId = `glass-pat-${pattern}-${uid}`;
  const gradId = `glass-grad-${pattern}-${uid}`;

  // Ambient base glow present gently across designs so glass surfaces always have tonal depth to refract
  const baseWashOpacity = pattern === "minimal" ? 0.62 * k : pattern === "silk" ? k : 0.55 * k;

  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, overflow: "hidden" }}
    >
      {/* Smooth ambient accent washes */}
      {Platform.OS === "web" ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            opacity: baseWashOpacity,
            backgroundImage: isDark
              ? [
                  `radial-gradient(68% 52% at 14% 10%, ${accent}38 0%, transparent 72%)`,
                  `radial-gradient(62% 50% at 88% 24%, ${secondary}34 0%, transparent 74%)`,
                  `radial-gradient(56% 46% at 68% 84%, ${accent}22 0%, transparent 72%)`,
                ].join(", ")
              : [
                  `radial-gradient(70% 54% at 12% 8%, ${accent}2C 0%, transparent 72%)`,
                  `radial-gradient(64% 52% at 88% 22%, ${secondary}28 0%, transparent 74%)`,
                  `radial-gradient(60% 48% at 48% 94%, ${secondary}20 0%, transparent 72%)`,
                ].join(", "),
          } as unknown as ViewStyle}
        />
      ) : (
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: baseWashOpacity }}>
          <View style={{ position: "absolute", top: -90, left: -70, width: 320, height: 320, borderRadius: 160, backgroundColor: accent, opacity: 0.2 }} />
          <View style={{ position: "absolute", top: "24%", right: -100, width: 300, height: 300, borderRadius: 150, backgroundColor: secondary, opacity: 0.18 }} />
        </View>
      )}

      {/* Pattern overlay */}
      {pattern === "doodle" ? (
        <Svg width="100%" height="100%">
          <Defs>
            <Pattern id={patId} width={88} height={88} patternUnits="userSpaceOnUse">
              {/* WhatsApp-inspired subtle CRM architectural vector doodles */}
              {/* Building / skyline outline */}
              <Path d="M12 30 V14 H22 V30 M15 19 H19 M15 24 H19" stroke={strokeInk} strokeOpacity={strongAlpha} strokeWidth={1.25} fill="none" strokeLinecap="round" strokeLinejoin="round" />
              {/* Chat bubble motif */}
              <Path d="M52 14 H68 C70.5 14 72 15.5 72 18 V26 C72 28.5 70.5 30 68 30 H58 L52 34 V18 C52 15.5 53.5 14 52 14 Z" stroke={strokeInk} strokeOpacity={subtleAlpha} strokeWidth={1.2} fill="none" strokeLinejoin="round" />
              {/* Star / Sparkle */}
              <Path d="M77 48 L79 53 L84 55 L79 57 L77 62 L75 57 L70 55 L75 53 Z" stroke={accent} strokeOpacity={strongAlpha} strokeWidth={1.1} fill="none" strokeLinejoin="round" />
              {/* Key / Property motif */}
              <G opacity={strongAlpha}>
                <Circle cx={20} cy={62} r={5} stroke={strokeInk} strokeWidth={1.2} fill="none" />
                <Line x1={25} y1={62} x2={35} y2={62} stroke={strokeInk} strokeWidth={1.2} strokeLinecap="round" />
                <Line x1={31} y1={62} x2={31} y2={66} stroke={strokeInk} strokeWidth={1.2} strokeLinecap="round" />
              </G>
              {/* Diamond & Shield dots */}
              <Path d="M44 42 L50 48 L44 54 L38 48 Z" stroke={secondary} strokeOpacity={strongAlpha} strokeWidth={1.15} fill="none" />
              <Circle cx={62} cy={74} r={3.5} stroke={strokeInk} strokeOpacity={subtleAlpha} strokeWidth={1.2} fill="none" />
              <Circle cx={38} cy={18} r={1.8} fill={accent} fillOpacity={strongAlpha} />
              <Circle cx={10} cy={80} r={1.6} fill={strokeInk} fillOpacity={subtleAlpha} />
            </Pattern>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${patId})`} />
        </Svg>
      ) : pattern === "aurora" ? (
        <Svg width="100%" height="100%" viewBox="0 0 400 800" preserveAspectRatio="none">
          <Defs>
            <SvgGrad id={`${gradId}-a`} x1="0%" y1="0%" x2="100%" y2="100%">
              <Stop offset="0%" stopColor={accent} stopOpacity={0.34 * k} />
              <Stop offset="55%" stopColor={secondary} stopOpacity={0.22 * k} />
              <Stop offset="100%" stopColor={accent} stopOpacity={0.04 * k} />
            </SvgGrad>
            <SvgGrad id={`${gradId}-b`} x1="100%" y1="0%" x2="0%" y2="100%">
              <Stop offset="0%" stopColor={secondary} stopOpacity={0.30 * k} />
              <Stop offset="60%" stopColor={accent} stopOpacity={0.14 * k} />
              <Stop offset="100%" stopColor={secondary} stopOpacity={0.02 * k} />
            </SvgGrad>
          </Defs>
          <Path d="M-40 160 C 90 60, 260 280, 440 110 L 440 340 C 260 470, 90 250, -40 360 Z" fill={`url(#${gradId}-a)`} />
          <Path d="M-40 480 C 120 350, 280 590, 440 420 L 440 690 C 260 760, 110 560, -40 680 Z" fill={`url(#${gradId}-b)`} />
        </Svg>
      ) : pattern === "grid" ? (
        <Svg width="100%" height="100%">
          <Defs>
            <Pattern id={patId} width={32} height={32} patternUnits="userSpaceOnUse">
              <Line x1={0} y1={0} x2={32} y2={0} stroke={strokeInk} strokeOpacity={subtleAlpha * 0.55} strokeWidth={0.8} />
              <Line x1={0} y1={0} x2={0} y2={32} stroke={strokeInk} strokeOpacity={subtleAlpha * 0.55} strokeWidth={0.8} />
              <Circle cx={16} cy={16} r={1.25} fill={accent} fillOpacity={strongAlpha} />
            </Pattern>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${patId})`} />
        </Svg>
      ) : pattern === "rings" ? (
        <Svg width="100%" height="100%" viewBox="0 0 400 720" preserveAspectRatio="xMidYMid slice">
          <G fill="none" strokeWidth={1.15}>
            {[85, 145, 210, 280, 355].map((r, idx) => (
              <Circle
                key={`t-${r}`}
                cx={340}
                cy={95}
                r={r}
                stroke={idx % 2 === 0 ? accent : strokeInk}
                strokeOpacity={(idx % 2 === 0 ? strongAlpha : subtleAlpha) * 0.85}
              />
            ))}
            {[75, 135, 200, 270].map((r, idx) => (
              <Circle
                key={`b-${r}`}
                cx={55}
                cy={610}
                r={r}
                stroke={idx % 2 === 0 ? secondary : strokeInk}
                strokeOpacity={(idx % 2 === 0 ? strongAlpha : subtleAlpha) * 0.85}
              />
            ))}
          </G>
        </Svg>
      ) : null}
    </View>
  );
}
