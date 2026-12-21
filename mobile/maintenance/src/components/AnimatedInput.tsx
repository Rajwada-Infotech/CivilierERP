import { useRef, useState } from "react";
import { Animated, Platform, TextInput, View, type TextInputProps } from "react-native";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import { useKeyboardNudge } from "@/components/KeyboardAvoid";

interface AnimatedInputProps extends Omit<TextInputProps, "placeholder"> {
  label: string;
  value: string;
  placeholder: string;
  rightElement?: React.ReactNode;
}

export function AnimatedInput({
  label,
  value,
  placeholder,
  rightElement,
  onFocus,
  onBlur,
  ...inputProps
}: AnimatedInputProps) {
  const b = useBrand();
  const nudge = useKeyboardNudge();
  const [focused, setFocused] = useState(false);
  const anim = useRef(new Animated.Value(value ? 1 : 0)).current;
  const active = focused || value.length > 0;

  const animateTo = (toValue: number) => {
    Animated.timing(anim, { toValue, duration: 180, useNativeDriver: false }).start();
  };

  return (
    <View style={{ position: "relative" }}>
      <Animated.Text
        pointerEvents="none"
        style={{
          position: "absolute",
          left: 16,
          zIndex: 10,
          color: focused ? b.accent : b.textSecondary,
          top: anim.interpolate({ inputRange: [0, 1], outputRange: [18, 7] }),
          fontSize: anim.interpolate({ inputRange: [0, 1], outputRange: [14, 10] }),
          letterSpacing: active ? 0.6 : 0,
          fontFamily: fonts.body.medium,
        }}
      >
        {label}
      </Animated.Text>
      <View
        style={{
          borderRadius: 16,
          borderWidth: focused ? 1.5 : 1,
          borderColor: focused ? b.accent : b.border,
          backgroundColor: b.surfaceGlass,
          overflow: "hidden",
        }}
      >
        <TextInput
          value={value}
          placeholder={focused ? placeholder : ""}
          placeholderTextColor={b.textFaint}
          onFocus={(e) => {
            setFocused(true);
            animateTo(1);
            nudge();
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            animateTo(value ? 1 : 0);
            onBlur?.(e);
          }}
          style={[
            {
              paddingHorizontal: 16,
              paddingTop: 24,
              paddingBottom: 11,
              paddingRight: rightElement ? 44 : 16,
              fontSize: 15,
              color: b.textPrimary,
              fontFamily: fonts.body.regular,
            },
            Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
          ]}
          {...inputProps}
        />
      </View>
      {rightElement ? (
        <View style={{ position: "absolute", right: 8, top: 0, bottom: 0, justifyContent: "center" }}>{rightElement}</View>
      ) : null}
    </View>
  );
}
