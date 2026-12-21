// Post-login transition card ("Welcome back, …") rendered during NAV_HOLD_MS before switching to CustomerStack.
import { useEffect, useRef } from "react";
import { Animated, Text, View } from "react-native";
import { Check } from "lucide-react-native";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import { GlassSheen, webGlassStyle } from "@/customer/ui";

export function WelcomeOverlay({ name, durationMs }: { name?: string; durationMs: number }) {
  const b = useBrand();
  const firstName = name?.trim().split(/\s+/)[0] || "";
  const fade = useRef(new Animated.Value(0)).current;
  const cardScale = useRef(new Animated.Value(0.92)).current;
  const cardY = useRef(new Animated.Value(20)).current;
  const badgeScale = useRef(new Animated.Value(0)).current;
  const textFade = useRef(new Animated.Value(0)).current;
  const barWidth = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(fade, { toValue: 1, duration: 240, useNativeDriver: true }).start();
    Animated.spring(cardScale, { toValue: 1, friction: 9, tension: 95, useNativeDriver: true }).start();
    Animated.spring(cardY, { toValue: 0, friction: 9, tension: 95, useNativeDriver: true }).start();
    Animated.sequence([
      Animated.delay(90),
      Animated.spring(badgeScale, { toValue: 1, friction: 8, tension: 140, useNativeDriver: true }),
    ]).start();
    Animated.sequence([
      Animated.delay(240),
      Animated.timing(textFade, { toValue: 1, duration: 260, useNativeDriver: true }),
    ]).start();
    Animated.sequence([
      Animated.delay(240),
      Animated.timing(barWidth, { toValue: 1, duration: Math.max(400, durationMs - 450), useNativeDriver: false }),
    ]).start();
  }, [fade, cardScale, cardY, badgeScale, textFade, barWidth, durationMs]);

  return (
    <Animated.View
      style={[
        {
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 80,
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          backgroundColor: b.isDark ? "rgba(0,0,0,0.78)" : "rgba(242,242,247,0.86)",
          opacity: fade,
        },
        b.glass ? webGlassStyle("scrim") : null,
      ]}
    >
      <Animated.View
        style={[
          {
            alignItems: "center",
            gap: 16,
            width: "100%",
            maxWidth: 320,
            borderRadius: 28,
            overflow: "hidden",
            paddingHorizontal: 28,
            paddingVertical: 30,
            backgroundColor: b.surfaceCard,
            borderWidth: 1,
            borderColor: b.border,
            shadowColor: "#000",
            shadowOpacity: b.isDark ? 0.45 : 0.12,
            shadowRadius: 28,
            shadowOffset: { width: 0, height: 12 },
            elevation: 12,
            transform: [{ scale: cardScale }, { translateY: cardY }],
          },
          b.glass ? webGlassStyle("panel") : null,
        ]}
      >
        <GlassSheen noBlur />
        <Animated.View
          style={{
            width: 58,
            height: 58,
            borderRadius: 29,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: b.accent,
            transform: [{ scale: badgeScale }],
          }}
        >
          <Check size={24} color={b.accentInk} strokeWidth={3} />
        </Animated.View>
        <Animated.View style={{ alignItems: "center", opacity: textFade }}>
          <Text style={{ fontSize: 21, fontFamily: fonts.heading.bold, color: b.textPrimary, letterSpacing: -0.3 }}>
            Welcome back{firstName ? `, ${firstName}` : ""}
          </Text>
          <Text style={{ fontSize: 13.5, fontFamily: fonts.body.regular, color: b.textSecondary, marginTop: 4 }}>
            Opening Civilier Home…
          </Text>
        </Animated.View>
        <View style={{ width: 190, height: 4, borderRadius: 2, backgroundColor: b.surfaceGlass, overflow: "hidden" }}>
          <Animated.View
            style={{
              height: "100%",
              borderRadius: 2,
              backgroundColor: b.accent,
              width: barWidth.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }),
            }}
          />
        </View>
      </Animated.View>
    </Animated.View>
  );
}
