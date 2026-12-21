// Service Requests screen (Maintenance module) — Apple iOS HIG design.
// Lists handed-over residents' CRM service tickets (handedOverOnly=true), with live SLA metrics,
// instant status/SLA filter pills, inline quick Start action, and direct Ticket Detail + Raise Ticket navigation.
import { useMemo, useState, useCallback } from "react";
import { KeyboardScrollView } from "@/components/KeyboardAvoid";
import { View, Text, ScrollView, Pressable, RefreshControl } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { AlertCircle, ChevronRight, Clock, Play, Plus, Ticket, User } from "lucide-react-native";
import type { MainStackParamList } from "@/navigation/MainStack";
import { useAuth } from "@/auth/AuthContext";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { toast } from "@/components/Toast";
import { getHandedOverTickets, markTicketInProgress, type ServiceTicketRow } from "@/api/serviceTicketApi";
import { ErrorText, Loading, Pill, SearchField, TAB_BAR_CLEARANCE, fmtDate, joinDot, words, useCardStyle } from "@/screens/crm/ui";
import { TicketBarcode, TicketPassShell } from "@/components/TicketPass";

const PRIORITY_DARK: Record<string, string> = { Urgent: "#FF453A", High: "#FF9F0A", Normal: "#0A84FF", Low: "#8E8E93" };
const PRIORITY_LIGHT: Record<string, string> = { Urgent: "#D70015", High: "#B25000", Normal: "#0066CC", Low: "#636366" };

const STATUS_TABS: { label: string; value: string }[] = [
  { label: "All", value: "" },
  { label: "Open", value: "Open" },
  { label: "Assigned", value: "Assigned" },
  { label: "In Progress", value: "InProgress" },
  { label: "Reopened", value: "Reopened" },
  { label: "Past SLA", value: "Overdue" },
  { label: "Resolved", value: "Resolved" },
  { label: "Closed", value: "Closed" },
];

const isOverdue = (t: ServiceTicketRow) =>
  !!t.SlaDueDate && !["Resolved", "Closed"].includes(t.Status) && new Date(t.SlaDueDate).getTime() < Date.now();

function slaLabel(t: ServiceTicketRow): { text: string; urgent: boolean } | null {
  if (!t.SlaDueDate) return null;
  if (["Resolved", "Closed"].includes(t.Status)) return { text: `SLA ${fmtDate(t.SlaDueDate)}`, urgent: false };
  const diffMs = new Date(t.SlaDueDate).getTime() - Date.now();
  const hours = Math.round(Math.abs(diffMs) / 3_600_000);
  if (diffMs < 0) {
    return { text: hours >= 24 ? `${Math.round(hours / 24)}d past SLA` : `${Math.max(1, hours)}h past SLA`, urgent: true };
  }
  if (hours <= 24) return { text: `Due in ${Math.max(1, hours)}h`, urgent: false };
  return { text: `SLA ${fmtDate(t.SlaDueDate)}`, urgent: false };
}

export default function ServiceRequestsScreen() {
  const b = useBrand();
  const card = useCardStyle();
  const { canDoAction } = useAuth();
  const canCreate = canDoAction("crm-service-tickets", "create");
  const canEdit = canDoAction("crm-service-tickets", "edit");
  const qc = useQueryClient();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();

  const [search, setSearch] = useState("");
  const [statusTab, setStatusTab] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [startingId, setStartingId] = useState<number | null>(null);

  const { data = [], isLoading, error, refetch } = useQuery({
    queryKey: ["maint-service-requests"],
    queryFn: () => getHandedOverTickets(),
  });

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  }, [refetch]);

  const priorityTone = b.isDark ? PRIORITY_DARK : PRIORITY_LIGHT;

  // Live metrics + counts from full handed-over dataset so tabs filter instantly with zero spinner flicker.
  const counts = useMemo(() => {
    const c: Record<string, number> = { "": data.length, Open: 0, Assigned: 0, InProgress: 0, Reopened: 0, Overdue: 0, Resolved: 0, Closed: 0 };
    for (const t of data) {
      if (t.Status in c) c[t.Status] += 1;
      if (isOverdue(t)) c.Overdue += 1;
    }
    return c;
  }, [data]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return data.filter((t) => {
      if (statusTab === "Overdue") {
        if (!isOverdue(t)) return false;
      } else if (statusTab && t.Status !== statusTab) {
        return false;
      }
      if (q) {
        const hay = [t.TicketNo, t.Subject, t.ApplicantName, t.BookingNo, t.UnitNo, t.ProjectName, t.AssigneeName, t.Category]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, statusTab, search]);

  const activeCount = counts.Open + counts.Assigned + counts.InProgress + counts.Reopened;
  const doneCount = counts.Resolved + counts.Closed;

  const quickStart = async (t: ServiceTicketRow) => {
    setStartingId(t.Id);
    try {
      await markTicketInProgress(t.Id);
      toast.success(`${t.TicketNo} marked In Progress`);
      ["maint-service-requests", "crm", "crm-ticket", "crm-dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    } catch (e) {
      toast.error((e as Error).message || "Couldn't start work");
    } finally {
      setStartingId(null);
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <KeyboardScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingTop: 14, paddingBottom: TAB_BAR_CLEARANCE }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard} />}
      >
        {/* Top Action + Search Row */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 }}>
          <View style={{ flex: 1 }}>
            <SearchField
              value={search}
              onChangeText={setSearch}
              placeholder="Search ticket, resident, unit…"
              onClear={search ? () => setSearch("") : undefined}
            />
          </View>
          {canCreate ? (
            <Pressable
              onPress={() => nav.navigate("CrmTicketNew")}
              style={({ pressed }) => ({
                height: 44,
                paddingHorizontal: 14,
                borderRadius: 12,
                backgroundColor: b.accent,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                opacity: pressed ? 0.8 : 1,
              })}
            >
              <Plus size={16} color="#FFFFFF" strokeWidth={2.5} />
              <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: "#FFFFFF" }}>Raise</Text>
            </Pressable>
          ) : null}
        </View>

        {/* iOS Grouped KPI Summary Strip */}
        <View style={[card, { flexDirection: "row", paddingVertical: 12, paddingHorizontal: 8, marginBottom: 14 }]}>
          {[
            { label: "Total", val: data.length, tone: b.textPrimary, tab: "" },
            { label: "Active", val: activeCount, tone: b.accent, tab: "InProgress" },
            { label: "Past SLA", val: counts.Overdue, tone: counts.Overdue > 0 ? b.danger : b.textSecondary, tab: "Overdue" },
            { label: "Done", val: doneCount, tone: b.success, tab: "Resolved" },
          ].map((k, idx) => (
            <Pressable
              key={k.label}
              onPress={() => setStatusTab((prev) => (prev === k.tab ? "" : k.tab))}
              style={{
                flex: 1,
                alignItems: "center",
                borderLeftWidth: idx === 0 ? 0 : 1,
                borderLeftColor: b.border,
              }}
            >
              <Text style={{ fontSize: 19, fontFamily: fonts.heading.bold, color: k.tone, fontVariant: ["tabular-nums"] }}>
                {k.val}
              </Text>
              <Text style={{ fontSize: 11, fontFamily: fonts.body.medium, color: b.textSecondary, marginTop: 2 }}>{k.label}</Text>
            </Pressable>
          ))}
        </View>

        {/* Status Pills */}
        <KeyboardScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -16, marginBottom: 14 }} contentContainerStyle={{ paddingHorizontal: 16, gap: 7 }}>
          {STATUS_TABS.map((tab) => {
            const active = statusTab === tab.value;
            const n = counts[tab.value] ?? 0;
            const isSlaAlert = tab.value === "Overdue" && n > 0;
            return (
              <Pressable
                key={tab.value}
                onPress={() => setStatusTab(tab.value)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 13,
                  paddingVertical: 7,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: active ? (isSlaAlert ? b.danger : b.accent) : b.border,
                  backgroundColor: active ? (isSlaAlert ? `${b.danger}1F` : b.accentSoft) : b.surfaceCard,
                }}
              >
                <Text
                  style={{
                    fontSize: 12.5,
                    fontFamily: active ? fonts.heading.semibold : fonts.body.medium,
                    color: active ? (isSlaAlert ? b.danger : b.accent) : b.textSecondary,
                  }}
                >
                  {tab.label}
                </Text>
                {n > 0 ? (
                  <Text
                    style={{
                      fontSize: 11,
                      fontFamily: fonts.heading.semibold,
                      color: active ? (isSlaAlert ? b.danger : b.accent) : isSlaAlert ? b.danger : b.textFaint,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {n}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </KeyboardScrollView>

        {isLoading ? (
          <Loading />
        ) : error ? (
          <ErrorText error={error} />
        ) : filtered.length === 0 ? (
          <View style={[card, { paddingVertical: 44, paddingHorizontal: 20, alignItems: "center", gap: 10, marginTop: 4 }]}>
            <View style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: b.accentSoft, alignItems: "center", justifyContent: "center" }}>
              <Ticket size={22} color={b.accent} />
            </View>
            <Text style={{ color: b.textPrimary, fontSize: 15.5, fontFamily: fonts.heading.semibold }}>No service requests</Text>
            <Text style={{ color: b.textSecondary, fontSize: 13, fontFamily: fonts.body.regular, textAlign: "center", maxWidth: 270 }}>
              {search || statusTab ? "No tickets match the current filter." : "No tickets found for handed-over residents yet."}
            </Text>
          </View>
        ) : (
          <View style={{ gap: 14 }}>
            {filtered.map((t) => {
              const pColor = priorityTone[t.Priority] || b.textSecondary;
              const sla = slaLabel(t);
              const torn = t.Status === "Resolved" || t.Status === "Closed";
              const canStart = canEdit && (t.Status === "Assigned" || t.Status === "Reopened") && !!t.AssignedTo;
              return (
                <TicketPassShell
                  key={t.Id}
                  accentColor={pColor}
                  torn={torn}
                  notchSize={20}
                  onPress={() => nav.navigate("CrmTicket", { ticketId: t.Id })}
                  headerContent={
                    <View style={{ paddingHorizontal: 15, paddingTop: 12, paddingBottom: 10, gap: 7 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
                          <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.bold, color: b.textSecondary, fontVariant: ["tabular-nums"], letterSpacing: 0.5 }}>
                            {t.TicketNo}
                          </Text>
                          <Pill label={t.Status} />
                          <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: pColor }}>{t.Priority}</Text>
                        </View>
                        {sla ? (
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              paddingHorizontal: 8,
                              paddingVertical: 3,
                              borderRadius: 999,
                              backgroundColor: sla.urgent ? `${b.danger}1F` : b.isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)",
                            }}
                          >
                            {sla.urgent ? <AlertCircle size={11} color={b.danger} /> : <Clock size={11} color={b.textSecondary} />}
                            <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: sla.urgent ? b.danger : b.textSecondary, fontVariant: ["tabular-nums"] }}>
                              {sla.text}
                            </Text>
                          </View>
                        ) : null}
                      </View>

                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text numberOfLines={2} style={{ flex: 1, color: b.textPrimary, fontSize: 15.5, fontFamily: fonts.heading.semibold, lineHeight: 21 }}>
                          {t.Subject}
                        </Text>
                        <ChevronRight size={17} color={b.textFaint} />
                      </View>

                      <Text numberOfLines={1} style={{ color: b.textSecondary, fontSize: 12.5, fontFamily: fonts.body.regular }}>
                        {joinDot(t.ApplicantName, t.UnitNo, t.ProjectName)}
                      </Text>
                    </View>
                  }
                  stubContent={
                    <View style={{ paddingHorizontal: 15, paddingVertical: 10, gap: 8 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                          <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{words(t.Category)}</Text>
                          <View style={{ width: 3, height: 3, borderRadius: 1.5, backgroundColor: b.textFaint }} />
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flex: 1, minWidth: 0 }}>
                            <User size={11} color={b.textSecondary} />
                            <Text numberOfLines={1} style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                              {t.AssigneeName || "Unassigned"}
                            </Text>
                          </View>
                          {t.RaisedByCustomer ? <Pill label="Portal" /> : null}
                        </View>

                        {canStart ? (
                          <Pressable
                            onPress={(e) => {
                              e.stopPropagation?.();
                              void quickStart(t);
                            }}
                            disabled={startingId === t.Id}
                            style={({ pressed }) => ({
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                              borderRadius: 999,
                              backgroundColor: b.accentSoft,
                              opacity: pressed || startingId === t.Id ? 0.65 : 1,
                            })}
                          >
                            <Play size={11} color={b.accent} />
                            <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.accent }}>
                              {startingId === t.Id ? "Starting…" : "Start"}
                            </Text>
                          </Pressable>
                        ) : torn ? (
                          <Text style={{ fontSize: 10, fontFamily: fonts.heading.bold, letterSpacing: 0.7, color: b.success, textTransform: "uppercase" }}>
                            STUB · {t.Status}
                          </Text>
                        ) : null}
                      </View>
                      <TicketBarcode serial={t.BookingNo} label={fmtDate(t.CreatedAt)} />
                    </View>
                  }
                />
              );
            })}
          </View>
        )}
      </KeyboardScrollView>
    </View>
  );
}
