// Physical perforated tear-ticket UI primitives (Apple Wallet Pass + serrated perforation stub).
import type { ReactNode } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { GlassSheen } from "@/customer/ui";

const TEETH = Array.from({ length: 24 }, (_, i) => i);
const DASHES = Array.from({ length: 20 }, (_, i) => i);
const BARCODE_WIDTHS = [2, 1, 3, 1, 1, 2, 1, 3, 2, 1, 2, 1, 1, 3, 1, 2, 1, 2, 3, 1, 1, 2];

export function TicketBarcode({ serial, label }: { serial?: string | null; label?: string }) {
  const b = useBrand();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, height: 18 }}>
        {BARCODE_WIDTHS.map((w, idx) => (
          <View
            key={idx}
            style={{
              width: w,
              height: idx % 4 === 0 ? 18 : idx % 2 === 0 ? 14 : 16,
              borderRadius: 0.5,
              backgroundColor: b.textFaint,
              opacity: 0.72,
            }}
          />
        ))}
      </View>
      <Text
        numberOfLines={1}
        style={{
          fontSize: 10.5,
          fontFamily: fonts.heading.semibold,
          letterSpacing: 1,
          color: b.textSecondary,
          fontVariant: ["tabular-nums"],
        }}
      >
        {[serial, label].filter(Boolean).join(" · ")}
      </Text>
    </View>
  );
}

function TearNotchCap({
  side,
  topBg,
  bottomBg,
  borderCol,
  pageBg,
  size,
}: {
  side: "left" | "right";
  topBg: string;
  bottomBg: string;
  borderCol: string;
  pageBg: string;
  size: number;
}) {
  const r = size / 2;
  return (
    <View style={{ width: r, height: size, overflow: "hidden" }}>
      <View
        style={{
          height: r,
          backgroundColor: topBg,
          ...(side === "left" ? { borderLeftWidth: 1 } : { borderRightWidth: 1 }),
          borderColor: borderCol,
        }}
      />
      <View
        style={{
          height: r,
          backgroundColor: bottomBg,
          ...(side === "left" ? { borderLeftWidth: 1 } : { borderRightWidth: 1 }),
          borderColor: borderCol,
        }}
      />
      <View
        style={{
          position: "absolute",
          top: 0,
          ...(side === "left" ? { left: -r } : { right: -r }),
          width: size,
          height: size,
          borderRadius: r,
          backgroundColor: pageBg,
          borderWidth: 1,
          borderColor: borderCol,
        }}
      />
    </View>
  );
}

function SerratedEdge({
  edge,
  bg,
  borderCol,
}: {
  edge: "top" | "bottom";
  bg: string;
  borderCol: string;
}) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 14, height: 6, overflow: "hidden" }}>
      {TEETH.map((k) => (
        <View
          key={k}
          style={{
            width: 10,
            height: 10,
            borderRadius: 5,
            backgroundColor: bg,
            borderWidth: 1,
            borderColor: borderCol,
            ...(edge === "top" ? { marginTop: 1 } : { marginTop: -5 }),
          }}
        />
      ))}
    </View>
  );
}

export function TicketCard({
  stripeColor,
  onPress,
  header,
  children,
  stub,
  expandedContent,
  serratedBottom = true,
  accessibilityLabel,
  style,
}: {
  stripeColor: string;
  onPress?: () => void;
  header?: ReactNode;
  children: ReactNode;
  stub?: ReactNode;
  expandedContent?: ReactNode;
  serratedBottom?: boolean;
  accessibilityLabel?: string;
  style?: ViewStyle;
}) {
  const b = useBrand();
  const [pressed, setPressed] = [undefined, undefined];
  const notchSize = 22;
  const bodyBg = b.glass
    ? b.isDark ? "rgba(18, 22, 34, 0.48)" : "rgba(255, 255, 255, 0.54)"
    : b.isDark ? "#14151A" : "#FFFFFF";
  const stubBg = b.glass
    ? b.isDark ? "rgba(24, 28, 42, 0.62)" : "rgba(246, 248, 254, 0.68)"
    : b.isDark ? "#1E2028" : "#F5F5FA";
  const edgeCol = b.glass
    ? b.isDark ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.88)"
    : b.isDark ? "rgba(255,255,255,0.12)" : "rgba(60,60,67,0.16)";
  const pageBg = b.surface;
  void pressed;

  return (
    <View
      style={[
        {
          shadowColor: "#000",
          shadowOpacity: b.isDark ? 0.34 : 0.08,
          shadowRadius: 16,
          shadowOffset: { width: 0, height: 6 },
          elevation: 4,
        },
        style,
      ]}
    >
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole={onPress ? "button" : undefined}
        accessibilityLabel={accessibilityLabel}
        style={({ pressed: isPressed }) => ({
          opacity: isPressed ? 0.88 : 1,
          transform: [{ scale: isPressed ? 0.992 : 1 }],
        })}
      >
        <View
          style={{
            backgroundColor: bodyBg,
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            borderBottomLeftRadius: stub || serratedBottom ? 0 : 20,
            borderBottomRightRadius: stub || serratedBottom ? 0 : 20,
            borderTopWidth: 1,
            borderLeftWidth: 1,
            borderRightWidth: 1,
            borderBottomWidth: stub || serratedBottom ? 0 : 1,
            borderColor: edgeCol,
            overflow: "hidden",
          }}
        >
          <GlassSheen />
          <View style={{ height: 4, backgroundColor: stripeColor }} />
          <View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 14, gap: 10 }}>
            {header}
            {children}
          </View>
        </View>

        {stub ? (
          <>
            <View style={{ height: notchSize, flexDirection: "row", alignItems: "center" }}>
              <TearNotchCap side="left" topBg={bodyBg} bottomBg={stubBg} borderCol={edgeCol} pageBg={pageBg} size={notchSize} />
              <View style={{ flex: 1, height: notchSize, justifyContent: "center" }}>
                <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: notchSize / 2, backgroundColor: bodyBg }} />
                <View style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: notchSize / 2, backgroundColor: stubBg }} />
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8 }}>
                  {DASHES.map((d) => (
                    <View key={d} style={{ width: 6, height: 1.5, borderRadius: 1, backgroundColor: edgeCol }} />
                  ))}
                </View>
              </View>
              <TearNotchCap side="right" topBg={bodyBg} bottomBg={stubBg} borderCol={edgeCol} pageBg={pageBg} size={notchSize} />
            </View>

            <View
              style={{
                backgroundColor: stubBg,
                borderLeftWidth: 1,
                borderRightWidth: 1,
                borderBottomWidth: serratedBottom ? 0 : 1,
                borderColor: edgeCol,
                borderBottomLeftRadius: serratedBottom ? 0 : 20,
                borderBottomRightRadius: serratedBottom ? 0 : 20,
                paddingHorizontal: 16,
                paddingTop: 4,
                paddingBottom: 13,
              }}
            >
              {stub}
            </View>
          </>
        ) : null}

        {serratedBottom ? (
          <SerratedEdge edge="bottom" bg={stub ? stubBg : bodyBg} borderCol={edgeCol} />
        ) : null}
      </Pressable>

      {expandedContent ? (
        <View
          style={{
            marginTop: 6,
            borderRadius: 18,
            overflow: "hidden",
            backgroundColor: stubBg,
            borderWidth: 1,
            borderColor: edgeCol,
            padding: 14,
            gap: 12,
          }}
        >
          <GlassSheen />
          {expandedContent}
        </View>
      ) : null}
    </View>
  );
}
