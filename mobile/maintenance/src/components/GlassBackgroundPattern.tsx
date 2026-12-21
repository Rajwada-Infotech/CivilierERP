// Liquid Glass Morphism Wallpapers — vivid refractive bokeh spheres + diffused radial gradients
// that shine through frosted BlurView cards on iOS/Android & CSS backdrop-filter on Web.
import { Platform, View, type ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Svg, {
  Circle,
  Defs,
  G,
  Line,
  LinearGradient as SvgGrad,
  Path,
  Pattern,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";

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
  const k = Math.max(0.1, Math.min(1, opacity));
  const strokeInk = isDark ? "#FFFFFF" : "#181613";
  const subtleAlpha = isDark ? 0.17 * k : 0.14 * k;
  const strongAlpha = isDark ? 0.30 * k : 0.24 * k;
  const patId = `home-glass-pat-${pattern}-${uid}`;
  const gradId = `home-glass-grad-${pattern}-${uid}`;
  // Secondary twilight companion tone when single-color accent is chosen so bokeh feels dimensional
  const halo = secondary === accent ? (isDark ? "#5E5CE6" : "#4F8EF7") : secondary;
  const orbOpacity = pattern === "minimal" ? 0.55 * k : Math.min(1, 0.22 + 0.78 * k);

  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, overflow: "hidden" }}
    >
      {/* Dimensional gradient backdrop */}
      <LinearGradient
        colors={
          isDark
            ? ["#04060D", "#0A0E1B", "#05070E"]
            : ["#D2D9EA", "#E5E8F1", "#DAD5CB"]
        }
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
      />

      {Platform.OS === "web" ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            opacity: orbOpacity,
            backgroundImage: isDark
              ? [
                  `radial-gradient(64% 48% at 16% 12%, ${accent}78 0%, transparent 64%)`,
                  `radial-gradient(58% 46% at 88% 30%, ${halo}6E 0%, transparent 66%)`,
                  `radial-gradient(56% 44% at 32% 84%, ${accent}52 0%, transparent 68%)`,
                ].join(", ")
              : [
                  `radial-gradient(64% 48% at 16% 12%, ${accent}66 0%, transparent 64%)`,
                  `radial-gradient(58% 46% at 88% 30%, ${halo}5E 0%, transparent 66%)`,
                  `radial-gradient(56% 44% at 32% 84%, ${accent}46 0%, transparent 68%)`,
                ].join(", "),
          } as unknown as ViewStyle}
        />
      ) : (
        <Svg
          width="100%"
          height="100%"
          viewBox="0 0 400 800"
          preserveAspectRatio="none"
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: orbOpacity }}
        >
          <Defs>
            <RadialGradient id={`${gradId}-o1`} cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor={accent} stopOpacity={isDark ? 0.68 : 0.56} />
              <Stop offset="48%" stopColor={accent} stopOpacity={isDark ? 0.30 : 0.24} />
              <Stop offset="100%" stopColor={accent} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id={`${gradId}-o2`} cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor={halo} stopOpacity={isDark ? 0.62 : 0.50} />
              <Stop offset="50%" stopColor={halo} stopOpacity={isDark ? 0.24 : 0.20} />
              <Stop offset="100%" stopColor={halo} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id={`${gradId}-o3`} cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor={accent} stopOpacity={isDark ? 0.46 : 0.38} />
              <Stop offset="55%" stopColor={accent} stopOpacity={isDark ? 0.14 : 0.12} />
              <Stop offset="100%" stopColor={accent} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle cx="72" cy="115" r="210" fill={`url(#${gradId}-o1)`} />
          <Circle cx="345" cy="275" r="215" fill={`url(#${gradId}-o2)`} />
          <Circle cx="130" cy="660" r="220" fill={`url(#${gradId}-o3)`} />
        </Svg>
      )}

      {pattern === "doodle" ? (
        <Svg width="100%" height="100%">
          <Defs>
            <Pattern id={patId} width={88} height={88} patternUnits="userSpaceOnUse">
              <Path d="M12 30 V14 H22 V30 M15 19 H19 M15 24 H19" stroke={strokeInk} strokeOpacity={strongAlpha} strokeWidth={1.3} fill="none" strokeLinecap="round" strokeLinejoin="round" />
              <Path d="M52 14 H68 C70.5 14 72 15.5 72 18 V26 C72 28.5 70.5 30 68 30 H58 L52 34 V18 C52 15.5 53.5 14 52 14 Z" stroke={strokeInk} strokeOpacity={subtleAlpha} strokeWidth={1.2} fill="none" strokeLinejoin="round" />
              <Path d="M77 48 L79 53 L84 55 L79 57 L77 62 L75 57 L70 55 L75 53 Z" stroke={accent} strokeOpacity={strongAlpha} strokeWidth={1.2} fill="none" strokeLinejoin="round" />
              <G opacity={strongAlpha}>
                <Circle cx={20} cy={62} r={5} stroke={strokeInk} strokeWidth={1.25} fill="none" />
                <Line x1={25} y1={62} x2={35} y2={62} stroke={strokeInk} strokeWidth={1.25} strokeLinecap="round" />
                <Line x1={31} y1={62} x2={31} y2={66} stroke={strokeInk} strokeWidth={1.25} strokeLinecap="round" />
              </G>
              <Path d="M44 42 L50 48 L44 54 L38 48 Z" stroke={halo} strokeOpacity={strongAlpha} strokeWidth={1.2} fill="none" />
              <Circle cx={62} cy={74} r={3.5} stroke={strokeInk} strokeOpacity={subtleAlpha} strokeWidth={1.2} fill="none" />
              <Circle cx={38} cy={18} r={2} fill={accent} fillOpacity={strongAlpha} />
              <Circle cx={10} cy={80} r={1.8} fill={strokeInk} fillOpacity={subtleAlpha} />
            </Pattern>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${patId})`} />
        </Svg>
      ) : pattern === "aurora" ? (
        <Svg width="100%" height="100%" viewBox="0 0 400 800" preserveAspectRatio="none">
          <Defs>
            <SvgGrad id={`${gradId}-a`} x1="0%" y1="0%" x2="100%" y2="100%">
              <Stop offset="0%" stopColor={accent} stopOpacity={0.50 * k} />
              <Stop offset="55%" stopColor={halo} stopOpacity={0.34 * k} />
              <Stop offset="100%" stopColor={accent} stopOpacity={0.05 * k} />
            </SvgGrad>
            <SvgGrad id={`${gradId}-b`} x1="100%" y1="0%" x2="0%" y2="100%">
              <Stop offset="0%" stopColor={halo} stopOpacity={0.44 * k} />
              <Stop offset="60%" stopColor={accent} stopOpacity={0.22 * k} />
              <Stop offset="100%" stopColor={halo} stopOpacity={0.04 * k} />
            </SvgGrad>
          </Defs>
          <Path d="M-40 140 C 90 40, 260 270, 440 90 L 440 340 C 260 470, 90 250, -40 360 Z" fill={`url(#${gradId}-a)`} />
          <Path d="M-40 460 C 120 330, 280 570, 440 400 L 440 690 C 260 760, 110 560, -40 680 Z" fill={`url(#${gradId}-b)`} />
        </Svg>
      ) : pattern === "grid" ? (
        <Svg width="100%" height="100%">
          <Defs>
            <Pattern id={patId} width={30} height={30} patternUnits="userSpaceOnUse">
              <Line x1={0} y1={0} x2={30} y2={0} stroke={strokeInk} strokeOpacity={subtleAlpha * 0.75} strokeWidth={0.85} />
              <Line x1={0} y1={0} x2={0} y2={30} stroke={strokeInk} strokeOpacity={subtleAlpha * 0.75} strokeWidth={0.85} />
              <Circle cx={15} cy={15} r={1.45} fill={accent} fillOpacity={strongAlpha} />
            </Pattern>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${patId})`} />
        </Svg>
      ) : pattern === "rings" ? (
        <Svg width="100%" height="100%" viewBox="0 0 400 720" preserveAspectRatio="xMidYMid slice">
          <G fill="none" strokeWidth={1.3}>
            {[85, 145, 210, 280, 355].map((r, idx) => (
              <Circle
                key={`t-${r}`}
                cx={340}
                cy={95}
                r={r}
                stroke={idx % 2 === 0 ? accent : strokeInk}
                strokeOpacity={(idx % 2 === 0 ? strongAlpha : subtleAlpha) * 0.95}
              />
            ))}
            {[75, 135, 200, 270].map((r, idx) => (
              <Circle
                key={`b-${r}`}
                cx={55}
                cy={610}
                r={r}
                stroke={idx % 2 === 0 ? halo : strokeInk}
                strokeOpacity={(idx % 2 === 0 ? strongAlpha : subtleAlpha) * 0.95}
              />
            ))}
          </G>
        </Svg>
      ) : null}
    </View>
  );
}
