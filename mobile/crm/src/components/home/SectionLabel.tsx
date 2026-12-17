// Port of Home.tsx's SectionLabel — a small eyebrow bar + uppercase label.
// The traveling-dot accent line is decorative-only on web (hidden below
// sm: breakpoint there too), so it's dropped here rather than reproduced.
import { View, Text } from "react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";

export function SectionLabel({ children }: { children: string }) {
  const b = useBrand();
  return (
    <View className="flex-row items-center gap-2.5 mb-4">
      <View className="w-1 h-3.5 rounded-full" style={{ backgroundColor: b.accent, opacity: 0.85 }} />
      <Text
        className="text-[11px] uppercase"
        style={{ color: b.textSecondary, fontFamily: fonts.heading.semibold, letterSpacing: 1.6 }}
      >
        {children}
      </Text>
    </View>
  );
}
