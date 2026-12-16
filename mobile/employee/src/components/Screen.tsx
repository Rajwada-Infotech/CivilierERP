// A scrolling page on the app background with pull-to-refresh, in the sheet style the other CivilierERP apps use.
import React, { createContext, useContext } from "react";

/** True on the tab pages, where the floating notice bell sits in the top-left corner: content starts below it. */
export const FloatingBellSpace = createContext(false);
import { RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "@/theme/colors";

export function Screen({ children, refreshing, onRefresh }: { children: React.ReactNode; refreshing?: boolean; onRefresh?: () => void }) {
  const insets = useSafeAreaInsets();
  const bell = useContext(FloatingBellSpace);
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{ padding: 16, paddingTop: insets.top + (bell ? 66 : 14), paddingBottom: insets.bottom + 110, gap: 14 }}
      refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} /> : undefined}
      keyboardShouldPersistTaps="handled"
    >
      <View style={{ gap: 14 }}>{children}</View>
    </ScrollView>
  );
}

/** A tone chip: Present / Pending / Approved / Rejected, etc. */
export const toneOf = (s?: string | null): "ok" | "warn" | "bad" | "info" => {
  const v = String(s || "").toLowerCase();
  if (["present", "approved", "completed", "success"].includes(v)) return "ok";
  if (["pending", "on break", "on snap", "half day", "working", "incomplete"].includes(v)) return "warn";
  if (["absent", "rejected", "failed"].includes(v)) return "bad";
  return "info";
};
