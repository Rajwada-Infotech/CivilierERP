// Service Requests screen for the mobile/maintenance app.
// Lists all CrmServiceTickets for handed-over (post-possession) residents
// — the same handedOverOnly=true filter used by the web app's
// src/pages/maintenance/MaintenanceServiceRequests.tsx.
// Tap a ticket to work it (assign, start, resolve with notes, close, reopen) on the ticket screen (crm/TicketScreen).
import { useState, useCallback } from "react";
import { View, Text, ScrollView, Pressable, RefreshControl } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { ChevronRight, Ticket } from "lucide-react-native";
import type { MainStackParamList } from "@/navigation/MainStack";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { getHandedOverTickets } from "@/api/serviceTicketApi";
import { ErrorText, Loading, Pill, SearchField, fmtDate, joinDot, useCardStyle } from "@/screens/crm/ui";

const PRIORITY_TONE: Record<string, string> = { Urgent: "#EF4444", High: "#F59E0B", Normal: "#0EA5E9", Low: "#64748B" };

const STATUS_TABS: { label: string; value: string }[] = [
  { label: "All", value: "" },
  { label: "Open", value: "Open" },
  { label: "Assigned", value: "Assigned" },
  { label: "In Progress", value: "InProgress" },
  { label: "Resolved", value: "Resolved" },
  { label: "Closed", value: "Closed" },
];

export default function ServiceRequestsScreen() {
  const b = useBrand();
  const card = useCardStyle();
  const [search, setSearch] = useState("");
  const [statusTab, setStatusTab] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();

  const { data = [], isLoading, error, refetch } = useQuery({
    queryKey: ["maint-service-requests", statusTab, search],
    queryFn: () => getHandedOverTickets({ status: statusTab || undefined, search: search || undefined }),
  });

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  }, [refetch]);

  return (
    <View style={{ flex: 1 }}>
      <View style={{ width: "100%", maxWidth: 680, alignSelf: "center" }}>
        <View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10 }}>
          <SearchField
            value={search}
            onChangeText={setSearch}
            placeholder="Search tickets…"
            onClear={search ? () => setSearch("") : undefined}
          />
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 6, paddingBottom: 12 }}>
          {STATUS_TABS.map((tab) => {
            const active = statusTab === tab.value;
            return (
              <Pressable
                key={tab.value}
                onPress={() => setStatusTab(tab.value)}
                style={{
                  paddingHorizontal: 13, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                  borderColor: active ? b.accentBorder : b.border,
                  backgroundColor: active ? b.accentSoft : (b.isDark ? "rgba(255,255,255,0.045)" : b.surfaceCard),
                }}
              >
                <Text style={{ fontSize: 12.5, fontFamily: active ? fonts.heading.semibold : fonts.body.medium, color: active ? b.accent : b.textSecondary }}>
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingBottom: 100 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard} />}
      >
        {isLoading ? (
          <Loading />
        ) : error ? (
          <ErrorText error={error} />
        ) : data.length === 0 ? (
          <View style={[card, { paddingVertical: 44, paddingHorizontal: 20, alignItems: "center", gap: 10, marginTop: 8 }]}>
            <View style={{ width: 48, height: 48, borderRadius: 16, backgroundColor: b.accentSoft, alignItems: "center", justifyContent: "center" }}>
              <Ticket size={22} color={b.accent} />
            </View>
            <Text style={{ color: b.textPrimary, fontSize: 15, fontFamily: fonts.heading.semibold }}>No service requests</Text>
            <Text style={{ color: b.textSecondary, fontSize: 13, fontFamily: fonts.body.regular, textAlign: "center", maxWidth: 260 }}>
              No tickets found for handed-over residents.
            </Text>
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            {data.map((t) => (
              <Pressable
                key={t.Id}
                onPress={() => nav.navigate("CrmTicket", { ticketId: t.Id })}
                style={({ pressed }) => [card, { padding: 15, gap: 8, opacity: pressed ? 0.78 : 1 }]}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                    <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.textSecondary }}>{t.TicketNo}</Text>
                    <Pill label={t.Status} />
                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: PRIORITY_TONE[t.Priority] || b.textSecondary }} />
                  </View>
                  <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>{t.Category}</Text>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Text numberOfLines={2} style={{ flex: 1, color: b.textPrimary, fontSize: 15, fontFamily: fonts.heading.semibold }}>
                    {t.Subject}
                  </Text>
                  <ChevronRight size={17} color={b.textFaint} />
                </View>

                <Text numberOfLines={1} style={{ color: b.textSecondary, fontSize: 12.5, fontFamily: fonts.body.regular }}>
                  {joinDot(t.ApplicantName, t.UnitNo)}
                </Text>
                {t.AssigneeName || t.SlaDueDate ? (
                  <Text style={{ color: b.textSecondary, fontSize: 12.5, fontFamily: fonts.body.regular }}>
                    {joinDot(t.AssigneeName ? `Assigned: ${t.AssigneeName}` : "", t.SlaDueDate ? `SLA: ${fmtDate(t.SlaDueDate)}` : "")}
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}