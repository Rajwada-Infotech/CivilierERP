// Architectural brand crest framed cleanly in warm alabaster/obsidian glass so the emblem blends seamlessly in both themes.
import { Image, View } from "react-native";
import { useBrand } from "@/theme/ThemeContext";

export function LogoRing({ size = 64 }: { size?: number; color?: string }) {
  const b = useBrand();
  const inner = Math.round(size * 0.68);
  const radius = Math.round(size * 0.30);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: b.isDark ? "#F5F2EB" : "#FFFFFF",
        borderWidth: 1.5,
        borderColor: b.accentBorder,
        padding: 2,
        shadowColor: "#000000",
        shadowOpacity: b.isDark ? 0.35 : 0.08,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 3 },
        elevation: 3,
      }}
    >
      <Image
        source={require("../../assets/branding/Civilier-transparent.png")}
        style={{ width: inner, height: inner, resizeMode: "contain" }}
      />
    </View>
  );
}
