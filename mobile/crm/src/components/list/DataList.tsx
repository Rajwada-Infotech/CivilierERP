// Shared read-only list scaffold for the Maintenance module screens
// (Customer Directory, Bills, Personnel, Meters, etc.). Same loading /
// error / pull-to-refresh / empty-state behaviour every list screen
// needs, factored out so each screen stays short and consistent.
import { useState, type ReactElement } from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import type { UseQueryResult } from "@tanstack/react-query";
import { Inbox, type LucideIcon } from "lucide-react-native";
import { material } from "@/theme/colors";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";


export const STATUS_COLOR: Record<string, string> = {
  Active: "#10b981",
  Tagged: "#10b981",
  Good: "#10b981",
  Done: "#10b981",
  Completed: "#10b981",
  Posted: "#10b981",
  Current: "#10b981",
  Pending: "#f59e0b",
  Average: "#f59e0b",
  Draft: "#f59e0b",
  Repairing: "#8b5cf6",
  Defective: "#ef4444",
  Overdue: "#ef4444",
  Reversed: "#ef4444",
  Cancelled: "#818898",
  // CRM statuses (bookings, demands, receipts, on-account, tickets, possession)
  Approved: "#10b981",
  Confirmed: "#10b981",
  Paid: "#10b981",
  Applied: "#10b981",
  Acknowledged: "#10b981",
  Resolved: "#10b981",
  Ready: "#10b981",
  Demanded: "#3b82f6",
  Checklist: "#3b82f6",
  Notice: "#3b82f6",
  Handover: "#3b82f6",
  "In Progress": "#3b82f6",
  Open: "#f59e0b",
  Partial: "#f59e0b",
  Unapplied: "#f59e0b",
  Submitted: "#f59e0b",
  Bounced: "#ef4444",
  Rejected: "#ef4444",
  Disputed: "#ef4444",
  Blocked: "#ef4444",
  Closed: "#818898",
  NotReady: "#818898",
  PartiallyApplied: "#f59e0b",
  Inactive: "#818898",
  // The CRM web pages' own words (crmRegisters.ts): done, waiting, moving, stopped.
  Complete: "#10b981",
  Booked: "#10b981",
  Issued: "#10b981",
  Registered: "#10b981",
  Disbursed: "#10b981",
  Sanctioned: "#10b981",
  "Approved by Finance": "#10b981",
  "Approved Booking": "#10b981",
  "Owner changed": "#10b981",
  Certified: "#10b981",
  "Applied to the booking": "#10b981",
  Welcomed: "#10b981",
  Cleared: "#10b981",
  Due: "#f59e0b",
  "Pending with Finance": "#f59e0b",
  "With Finance": "#f59e0b",
  "Awaiting approval": "#f59e0b",
  "Waiting for approval": "#f59e0b",
  "In Approval": "#f59e0b",
  "Payment Pending": "#f59e0b",
  "Partly applied": "#f59e0b",
  "Data Review": "#f59e0b",
  "To recheck": "#f59e0b",
  "Waiting for Customer": "#f59e0b",
  "Not called": "#f59e0b",
  "Not ready": "#f59e0b",
  "Blocked / Waiting": "#f59e0b",
  "Past deadline": "#f59e0b",
  "On Hold": "#f59e0b",
  "On hold": "#f59e0b",
  "Application filed": "#f59e0b",
  Raised: "#3b82f6",
  Scheduled: "#3b82f6",
  "Info Sent": "#3b82f6",
  "In preparation": "#3b82f6",
  "Executed, to register": "#3b82f6",
  "Being prepared": "#3b82f6",
  Papers: "#3b82f6",
  "Application in progress": "#3b82f6",
  "Being carried out": "#3b82f6",
  "With the authority": "#3b82f6",
  "With the parties": "#3b82f6",
  "Legal Head": "#3b82f6",
  "To the parties": "#3b82f6",
  Locked: "#3b82f6",
  "On advance": "#3b82f6",
  "Action Open": "#3b82f6",
  "Sent back": "#ef4444",
  "Query raised": "#ef4444",
};

/** A status code read as words: "PartiallyApplied" → "Partially Applied". */
export const statusText = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1 $2");

export function Pill({ label, tone }: { label: string; tone?: string }) {
  const c = tone || STATUS_COLOR[label] || "#818898";
  return (
    <View style={{ backgroundColor: `${c}1f`, paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 999 }}>
      <Text style={{ fontSize: 9, fontFamily: fonts.heading.bold, color: c }}>{statusText(label)}</Text>
    </View>
  );
}

export function Card({ children }: { children: React.ReactNode }) {
  return (
    <View style={{ ...material.card, borderRadius: 18, padding: 14, marginBottom: 10 }}>
      {children}
    </View>
  );
}

export function Line({ children }: { children: React.ReactNode }) {
  const b = useBrand();
  return (
    <Text numberOfLines={1} style={{ color: b.textSecondary, fontSize: 12.5, fontFamily: fonts.body.regular, marginTop: 3 }}>
      {children}
    </Text>
  );
}

/** A filter chip: a plain value, or the web tab's key with its label and how many rows it holds. */
export type ListFilter = string | { key: string; label: string; count?: number };

interface DataListProps<T> {
  query: UseQueryResult<T[], Error>;
  // Rows to render — defaults to query.data. Pass a filtered slice when the
  // screen has its own client-side filter tabs.
  items?: T[];
  keyOf: (item: T) => string;
  renderCard: (item: T) => ReactElement;
  filters?: readonly ListFilter[];
  activeFilter?: string;
  onFilter?: (f: string) => void;
  emptyText?: string;
  emptyIcon?: LucideIcon;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  bottomInset?: number;
  onScroll?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
}

export function DataList<T>({
  query,
  items,
  keyOf,
  renderCard,
  filters,
  activeFilter,
  onFilter,
  header,
  footer,
  emptyText = "Nothing to show.",
  emptyIcon: EmptyIcon = Inbox,
  bottomInset = 112,
  onScroll,
}: DataListProps<T>) {
  const b = useBrand();
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    setRefreshing(true);
    await query.refetch();
    setRefreshing(false);
  };

  const chips = (filters ?? []).map((f) => (typeof f === "string" ? { key: f, label: statusText(f), count: undefined } : f));
  // Few chips wrap; a page with many tabs scrolls them sideways in one row.
  const scrolls = chips.length > 5;
  const chipRow = chips.map((f) => {
    const active = f.key === activeFilter;
    return (
      <Pressable
        key={f.key}
        onPress={() => onFilter?.(f.key)}
        accessibilityRole="tab"
        accessibilityState={{ selected: active }}
        style={{
          flexDirection: "row",
          gap: 6,
          paddingHorizontal: 14,
          paddingVertical: 7,
          borderRadius: 999,
          backgroundColor: active ? b.accentSoft : (b.isDark ? "rgba(255,255,255,0.05)" : b.surfaceCard),
          borderWidth: 1,
          borderColor: active ? b.accentBorder : b.border,
        }}
      >
        <Text style={{ fontSize: 12.5, fontFamily: active ? fonts.heading.semibold : fonts.body.medium, color: active ? b.accent : b.textSecondary }}>{f.label}</Text>
        {f.count != null ? (
          <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: active ? b.accent : b.textSecondary, fontVariant: ["tabular-nums"] }}>{f.count}</Text>
        ) : null}
      </Pressable>
    );
  });
  const rows = query.isLoading || query.error ? [] : items ?? query.data ?? [];

  return (
    <View className="flex-1">
      <FlatList
        data={rows}
        keyExtractor={keyOf}
        renderItem={({ item }) => <View style={{ paddingHorizontal: 16 }}>{renderCard(item)}</View>}
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingBottom: bottomInset }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={32}
        onScroll={onScroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard} />}
        // An element, not a component: a search box in the header keeps its focus while the list changes.
        ListHeaderComponent={
          <View style={{ paddingBottom: chips.length ? 8 : 12 }}>
            {header}
            {chips.length && scrolls ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, padding: 16, paddingBottom: 8 }}>{chipRow}</ScrollView>
            ) : chips.length ? (
              <View className="flex-row flex-wrap gap-2" style={{ padding: 16, paddingBottom: 8 }}>{chipRow}</View>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          query.isLoading ? (
            <View accessibilityLabel="Loading" style={{ paddingHorizontal: 16, paddingTop: 6, gap: 12 }}>
              {[0, 1, 2, 3].map((i) => (
                <View key={i} style={{ ...material.card, borderRadius: 20, padding: 16, gap: 12 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                    <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: b.surfaceGlass }} />
                    <View style={{ flex: 1, gap: 8 }}>
                      <View style={{ height: 14, width: "58%", borderRadius: 7, backgroundColor: b.surfaceGlass }} />
                      <View style={{ height: 11, width: "38%", borderRadius: 6, backgroundColor: b.surfaceGlass }} />
                    </View>
                  </View>
                  <View style={{ height: 12, width: "74%", borderRadius: 6, backgroundColor: b.surfaceGlass }} />
                </View>
              ))}
            </View>
          ) : query.error ? (
            <View style={{ marginHorizontal: 16, borderRadius: 16, backgroundColor: b.dangerSoft, padding: 14 }}>
              <Text style={{ color: b.danger, fontSize: 13.5, fontFamily: fonts.body.medium }}>
                {query.error.message}
              </Text>
            </View>
          ) : (
            <View style={{ alignItems: "center", gap: 12, paddingTop: 48, paddingHorizontal: 32 }}>
              <View style={{ width: 60, height: 60, borderRadius: 30, backgroundColor: b.surfaceCard, borderWidth: 1, borderColor: b.border, alignItems: "center", justifyContent: "center" }}>
                <EmptyIcon size={24} color={b.textSecondary} />
              </View>
              <Text style={{ color: b.textSecondary, fontSize: 14.5, fontFamily: fonts.body.medium, textAlign: "center" }}>
                {emptyText}
              </Text>
            </View>
          )
        }
      />
      {footer}
    </View>
  );
}
