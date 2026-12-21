import { useRef, useState } from "react";
import { Animated, Easing, Pressable, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";

export function ShimmerButton({
  children,
  disabled,
  onPress,
}: {
  children: React.ReactNode;
  disabled?: boolean;
  onPress?: () => void;
}) {
  const b = useBrand();
  const scale = useRef(new Animated.Value(1)).current;
  const shimmer = useRef(new Animated.Value(0)).current;
  const [shimmering, setShimmering] = useState(false);
  const [buttonWidth, setButtonWidth] = useState(0);

  const runShimmer = () => {
    setShimmering(true);
    shimmer.setValue(0);
    Animated.timing(shimmer, { toValue: 1, duration: 550, easing: Easing.out(Easing.quad), useNativeDriver: true }).start(
      ({ finished }) => finished && setShimmering(false),
    );
  };

  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      onPressIn={() => {
        if (disabled) return;
        Animated.spring(scale, { toValue: 0.97, useNativeDriver: true }).start();
        runShimmer();
      }}
      onPressOut={() => Animated.spring(scale, { toValue: 1, useNativeDriver: true }).start()}
    >
      <Animated.View
        onLayout={(e) => setButtonWidth(e.nativeEvent.layout.width)}
        style={{
          transform: [{ scale }],
          borderRadius: 16,
          overflow: "hidden",
          opacity: disabled ? 0.5 : 1,
          shadowColor: b.accent,
          shadowOpacity: b.isDark ? 0.25 : 0.18,
          shadowRadius: 14,
          shadowOffset: { width: 0, height: 6 },
          elevation: 4,
        }}
      >
        <LinearGradient
          colors={b.isGradient ? [...b.accentGradient] : [b.accent, b.accent, b.accentGradient[2]]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={{ minHeight: 52, paddingVertical: 14, alignItems: "center", justifyContent: "center" }}
        >
          {shimmering && buttonWidth > 0 ? (
            <Animated.View
              pointerEvents="none"
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                width: 60,
                backgroundColor: "rgba(255,255,255,0.22)",
                transform: [
                  {
                    translateX: shimmer.interpolate({
                      inputRange: [0, 1],
                      outputRange: [-80, buttonWidth + 80],
                    }),
                  },
                  { skewX: "-20deg" },
                ],
              }}
            />
          ) : null}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {typeof children === "string" ? (
              <Text style={{ color: b.accentInk, fontSize: 15, fontFamily: fonts.heading.semibold }}>{children}</Text>
            ) : (
              children
            )}
          </View>
        </LinearGradient>
      </Animated.View>
    </Pressable>
  );
}
