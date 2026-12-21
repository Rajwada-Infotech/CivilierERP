// Physical perforated tear-ticket UI primitives (Apple Wallet Pass + classic serrated perforation stub).
// Uses pure React Native Views with overflow-clipped semicircular notches and scalloped tear teeth
// so side punch-outs and two-tone paper contrast render cleanly on Web, iOS, and Android.
import type { ReactNode } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";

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
          fontFamily: Platform.OS === "ios" ? "Menlo" : fonts.heading.semibold,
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
  pageBg,
}: {
  edge: "bottom" | "top";
  bg: string;
  borderCol: string;
  pageBg: string;
}) {
  return (
    <View
      style={{
        height: 7,
        backgroundColor: bg,
        borderLeftWidth: 1,
        borderRightWidth: 1,
        borderColor: borderCol,
        overflow: "hidden",
        flexDirection: "row",
        justifyContent: "space-between",
        paddingHorizontal: 12,
      }}
    >
      {TEETH.map((i) => (
        <View
          key={i}
          style={{
            width: 7,
            height: 7,
            borderRadius: 3.5,
            backgroundColor: pageBg,
            borderWidth: 1,
            borderColor: borderCol,
            transform: [{ translateY: edge === "bottom" ? 3.5 : -3.5 }],
          }}
        />
      ))}
    </View>
  );
}

export function TicketPassShell({
  accentColor,
  headerContent,
  stubContent,
  torn = false,
  tiltDetached = false,
  notchSize = 22,
  onPress,
}: {
  accentColor?: string;
  headerContent: ReactNode;
  stubContent: ReactNode;
  torn?: boolean;
  tiltDetached?: boolean;
  notchSize?: number;
  onPress?: () => void;
}) {
  const b = useBrand();
  const bodyBg = b.surfaceCard;
  const stubBg = b.glass
    ? (b.isDark ? "rgba(20, 22, 28, 0.60)" : "rgba(245, 247, 252, 0.66)")
    : (b.isDark ? "#151517" : "#F7F7FA");
  const glassStyle: ViewStyle | undefined =
    b.glass && Platform.OS === "web"
      ? ({ backdropFilter: "blur(22px) saturate(185%)", WebkitBackdropFilter: "blur(22px) saturate(185%)" } as unknown as ViewStyle)
      : undefined;
  const pageBg = b.surface;
  const borderCol = b.border;
  const r = 18;

  const content = (
    <View>
      {/* Upper Main Ticket */}
      <View
        style={[{
          backgroundColor: bodyBg,
          borderTopLeftRadius: r,
          borderTopRightRadius: r,
          borderWidth: 1,
          borderBottomWidth: 0,
          borderColor: borderCol,
          overflow: "hidden",
        }, glassStyle]}
      >
        {accentColor ? <View style={{ height: 4, backgroundColor: accentColor }} /> : null}
        {headerContent}
      </View>

      {torn ? (
        <>
          {/* Serrated top cut edge */}
          <SerratedEdge edge="bottom" bg={bodyBg} borderCol={borderCol} pageBg={pageBg} />
          <View style={{ height: 7 }} />
          {/* Detached Lower Stub */}
          <View style={tiltDetached ? { transform: [{ rotate: "-0.45deg" }] } : undefined}>
            <SerratedEdge edge="top" bg={stubBg} borderCol={borderCol} pageBg={pageBg} />
            <View
              style={[{
                backgroundColor: stubBg,
                borderBottomLeftRadius: r,
                borderBottomRightRadius: r,
                borderWidth: 1,
                borderTopWidth: 0,
                borderColor: borderCol,
                overflow: "hidden",
              }, glassStyle]}
            >
              {stubContent}
            </View>
          </View>
        </>
      ) : (
        <>
          {/* Intact Perforated Fold with Side Circular Punch Notches */}
          <View style={{ flexDirection: "row", alignItems: "center", height: notchSize }}>
            <TearNotchCap side="left" topBg={bodyBg} bottomBg={stubBg} borderCol={borderCol} pageBg={pageBg} size={notchSize} />
            <View style={{ flex: 1, height: notchSize, justifyContent: "center" }}>
              <View style={{ height: notchSize / 2, backgroundColor: bodyBg }} />
              <View style={{ height: notchSize / 2, backgroundColor: stubBg }} />
              <View
                style={{
                  position: "absolute",
                  left: 4,
                  right: 4,
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                {DASHES.map((i) => (
                  <View key={i} style={{ width: 7, height: 1.5, borderRadius: 1, backgroundColor: borderCol }} />
                ))}
              </View>
            </View>
            <TearNotchCap side="right" topBg={bodyBg} bottomBg={stubBg} borderCol={borderCol} pageBg={pageBg} size={notchSize} />
          </View>

          {/* Connected Lower Tear Stub */}
          <View
            style={[{
              backgroundColor: stubBg,
              borderBottomLeftRadius: r,
              borderBottomRightRadius: r,
              borderWidth: 1,
              borderTopWidth: 0,
              borderColor: borderCol,
              overflow: "hidden",
            }, glassStyle]}
          >
            {stubContent}
          </View>
        </>
      )}
    </View>
  );

  if (onPress) {
    return (
      <Pressable onPress={onPress} style={({ pressed }) => ({ opacity: pressed ? 0.84 : 1 })}>
        {content}
      </Pressable>
    );
  }
  return content;
}
