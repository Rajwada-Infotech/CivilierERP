// Bottom-sheet confirmation for destructive or financial actions (delete,
// cancel, reverse, post). Optional `children` slot renders extra context —
// a PostingPreviewCard, a reversal plan — above the buttons.
import type { ReactNode } from "react";
import { Modal, Pressable, View, Text, ActivityIndicator, ScrollView } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "lucide-react-native";
import { material } from "@/theme/colors";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";

export function ConfirmSheet({
  visible,
  title,
  message,
  confirmLabel = "Confirm",
  tone = "danger",
  loading,
  onConfirm,
  onClose,
  children,
}: {
  visible: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  tone?: "danger" | "primary";
  loading?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const isDanger = tone === "danger";
  const grad: readonly [string, string, ...string[]] = isDanger ? ["#EF4444", "#DC2626"] : b.accentGradient;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        style={{
          flex: 1, justifyContent: "flex-end", alignItems: "center",
          ...material.scrim,
        }}
        onPress={loading ? undefined : onClose}
      >
        <Pressable
          onPress={() => {}}
          style={{
            width: "100%", maxWidth: 680, maxHeight: "84%",
            ...material.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28, borderBottomWidth: 0,
          }}
        >
          <View style={{ alignItems: "center", paddingTop: 10 }}>
            <View style={{ width: 36, height: 3.5, borderRadius: 2, backgroundColor: b.isDark ? "rgba(255,255,255,0.18)" : "rgba(15,23,42,0.14)" }} />
          </View>

          <View style={{
            flexDirection: "row", alignItems: "center", justifyContent: "space-between",
            paddingHorizontal: 20, paddingTop: 10, paddingBottom: 12,
            borderBottomWidth: 1, borderBottomColor: b.border,
          }}>
            <Text numberOfLines={1} style={{ flex: 1, color: b.textPrimary, fontSize: 17, fontFamily: fonts.heading.semibold, letterSpacing: -0.3 }}>
              {title}
            </Text>
            <Pressable
              onPress={loading ? undefined : onClose}
              hitSlop={8}
              style={{ width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", backgroundColor: b.surfaceGlass }}
            >
              <X size={15} color={b.textSecondary} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: 16 }}>
            {message && (
              <Text style={{ color: b.textSecondary, fontSize: 14, fontFamily: fonts.body.regular, lineHeight: 20 }}>
                {message}
              </Text>
            )}
            {children && <View style={{ marginTop: message ? 14 : 0 }}>{children}</View>}
          </ScrollView>

          <View style={{
            flexDirection: "row", gap: 10, paddingHorizontal: 20, paddingBottom: Math.max(insets.bottom, 12) + 8, paddingTop: 12,
            borderTopWidth: 1, borderTopColor: b.border,
          }}>
            <Pressable
              onPress={loading ? undefined : onClose}
              style={{
                flex: 1, minHeight: 46, borderRadius: 14, alignItems: "center", justifyContent: "center",
                backgroundColor: b.isDark ? "rgba(255,255,255,0.06)" : "#F1F5F9",
                borderWidth: 1, borderColor: b.border,
              }}
            >
              <Text style={{ color: b.textPrimary, fontSize: 14, fontFamily: fonts.heading.semibold }}>Cancel</Text>
            </Pressable>
            <Pressable
              onPress={loading ? undefined : onConfirm}
              style={{ flex: 1.4, minHeight: 46, borderRadius: 14, overflow: "hidden", opacity: loading ? 0.7 : 1 }}
            >
              <LinearGradient colors={grad} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
                style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 14 }}>
                {loading ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <Text style={{ color: "#FFFFFF", fontSize: 14, fontFamily: fonts.heading.semibold }}>{confirmLabel}</Text>
                )}
              </LinearGradient>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
