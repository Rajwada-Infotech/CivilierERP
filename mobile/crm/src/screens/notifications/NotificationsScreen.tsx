// The bell: the person's CRM notifications — from the same list as the web's bell (backend/routes/saNotifications.js),
// the CRM ones only (payments due, tickets, agreements, deeds, SLA reminders; isCrmNotification) — and, for
// Maintenance staff, the Maintenance alerts (hooks/useMaintenanceAlerts.ts). Tapping one opens what it is about
// (navigationRef.ts notificationTarget) and marks it read; "Mark all read" does the same as the web's.
import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AlertTriangle, Bell, CheckCheck, ChevronLeft, ChevronRight, Clock, Info } from "lucide-react-native";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { navigate, notificationTarget } from "@/navigation/navigationRef";
import { useMaintenanceAlerts, type MaintenanceAlertType } from "@/hooks/useMaintenanceAlerts";
import { DOMAIN_TONE, Empty, ErrorText, FlatSections, PageTitle, RoundKey, Section, Tabs, Tap } from "@/screens/crm/ui";

export interface BellItem { id: number; type: string; title: string; body: string | null; refId: number | null; refType: string | null; isRead: boolean; createdAt: string }

const NOTIFICATIONS_KEY = ["sa-notifications"];

/** A CRM notification, by the type the server gives it (services/notify.js callers): crm_*, the CRM SLA engine's sla_*,
 * service tickets, payment demands / overdue and handovers. */
export const isCrmNotification = (type: string) => /^(crm_|sla_|service_ticket_|payment_|handover_)/.test(type);
async function fetchNotifications(): Promise<BellItem[]> {
  const res = await fetchWithAuth("/api/sa/notifications");
  if (!res.ok) throw new Error("Couldn't load notifications.");
  return res.json();
}

/** The person's notifications, refreshed every minute while the app is open. */
export function useCrmNotifications() {
  return useQuery({
    queryKey: NOTIFICATIONS_KEY, queryFn: fetchNotifications, staleTime: 30_000, refetchInterval: 60_000,
    select: (all) => all.filter((n) => isCrmNotification(n.type)),
  });
}

/** The bell's number: unread notifications plus Maintenance alerts. */
export function useBellCount() {
  const { data } = useCrmNotifications();
  const { alerts } = useMaintenanceAlerts();
  return (data ?? []).filter((n) => !n.isRead).length + alerts.length;
}

const wallNow = () => Date.now() - new Date().getTimezoneOffset() * 60_000;
export function useNotificationActions() {
  const qc = useQueryClient();
  const crmQ = useCrmNotifications();
  const items = crmQ.data ?? [];
  const markRead = (id: number) => {
    qc.setQueryData<BellItem[]>(NOTIFICATIONS_KEY, (old) => old?.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
    fetchWithAuth(`/api/sa/notifications/${id}/read`, { method: "PUT" }).catch(() => {});
  };
  const markAllRead = async () => {
    const ids = items.filter((n) => !n.isRead).map((n) => n.id);
    qc.setQueryData<BellItem[]>(NOTIFICATIONS_KEY, (old) => old?.map((n) => (ids.includes(n.id) ? { ...n, isRead: true } : n)));
    await Promise.all(ids.map((id) => fetchWithAuth(`/api/sa/notifications/${id}/read`, { method: "PUT" }).catch(() => {})));
    void crmQ.refetch();
  };
  const open = (n: BellItem) => {
    if (!n.isRead) markRead(n.id);
    const t = notificationTarget(n);
    if (t.route !== "Notifications") navigate(t.route as never, t.params as never);
  };
  return { markAllRead, open };
}

export const fmtRelative = (d?: string | null) => {
  if (!d) return "";
  const mins = Math.floor((wallNow() - new Date(d).getTime()) / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d ago`;
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });
};

const META: Record<MaintenanceAlertType, { icon: React.ComponentType<{ size?: number; color?: string }>; color: string; label: string }> = {
  reading_due: { icon: Clock, color: "#FBBF24", label: "Reading" },
  not_checked_in: { icon: AlertTriangle, color: "#FB7185", label: "Attendance" },
  info: { icon: Info, color: "#38BDF8", label: "Info" },
};

const typeTone = (type: string, fallback: string) =>
  /payment|demand|overdue/.test(type) ? DOMAIN_TONE.finance
    : /ticket|sla/.test(type) ? DOMAIN_TONE.urgent
      : /handover|deed|agreement/.test(type) ? DOMAIN_TONE.legal
        : fallback;

export default function NotificationsScreen() {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const nav = useNavigation();
  const crmQ = useCrmNotifications();
  const { markAllRead, open } = useNotificationActions();
  const { alerts, isLoading: alertsLoading, refetch: refetchAlerts } = useMaintenanceAlerts();
  const [tab, setTab] = useState("unread");
  const [small, setSmall] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const items = crmQ.data ?? [];
  const unreadItems = items.filter((n) => !n.isRead);
  const shownItems = tab === "unread" ? unreadItems : items;
  const unreadCount = unreadItems.length;

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([crmQ.refetch(), refetchAlerts()]);
    setRefreshing(false);
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingTop: insets.top + 8, borderBottomWidth: 1, borderBottomColor: b.border }}>
        <View style={{ width: "100%", maxWidth: 680, alignSelf: "center" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingBottom: 2, minHeight: 50 }}>
            <RoundKey icon={ChevronLeft} label="Back" onPress={() => nav.goBack()} />
            <PageTitle title="Notifications" small={small} />
            {unreadCount > 0 ? (
              <RoundKey icon={CheckCheck} label="Mark all read" count={unreadCount} onPress={() => { void markAllRead(); }} />
            ) : null}
          </View>
          <Tabs
            tabs={[
              { key: "unread", label: "Unread", count: unreadCount + alerts.length || undefined },
              { key: "all", label: "All", count: items.length + alerts.length || undefined },
            ]}
            value={tab}
            onChange={setTab}
          />
        </View>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={32}
        onScroll={(e) => { const y = e.nativeEvent.contentOffset.y; setSmall((s) => (s ? y > 8 : y > 48)); }}
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 18, paddingTop: 16, paddingBottom: insets.bottom + 36, gap: 20 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard} />}
      >
        <FlatSections.Provider value>
          <Section
            title="CRM"
            right={unreadCount > 0 ? (
              <Tap onPress={() => { void markAllRead(); }} hitSlop={8}>
                <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.accent }}>Mark all read</Text>
              </Tap>
            ) : undefined}
          >
            {crmQ.isLoading ? (
              <ActivityIndicator color={b.accent} style={{ paddingVertical: 24 }} />
            ) : crmQ.error ? (
              <ErrorText error={crmQ.error} />
            ) : shownItems.length === 0 ? (
              <Empty text={tab === "unread" ? "All caught up — no unread CRM notifications." : "No CRM notifications yet."} />
            ) : (
              shownItems.map((n, i) => {
                const c = typeTone(n.type, b.accent);
                return (
                  <Tap key={n.id} onPress={() => open(n)}
                    style={({ pressed }) => ({
                      flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 13,
                      borderBottomWidth: i === shownItems.length - 1 ? 0 : 1, borderBottomColor: b.border,
                      opacity: pressed ? 0.65 : 1,
                    })}>
                    <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: `${c}1E`, borderWidth: 1, borderColor: `${c}35`, alignItems: "center", justifyContent: "center" }}>
                      <Bell size={17} color={c} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                        {!n.isRead ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c }} /> : null}
                        <Text numberOfLines={2} style={{ flex: 1, fontSize: 14, fontFamily: !n.isRead ? fonts.heading.semibold : fonts.body.medium, color: b.textPrimary }}>{n.title}</Text>
                        <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{fmtRelative(n.createdAt)}</Text>
                      </View>
                      {n.body ? <Text numberOfLines={3} style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary }}>{n.body}</Text> : null}
                    </View>
                    <ChevronRight size={16} color={b.textFaint} style={{ marginTop: 3 }} />
                  </Tap>
                );
              })
            )}
          </Section>

          {alertsLoading || alerts.length > 0 ? (
            <Section title={`Maintenance (${alerts.length})`}>
              {alertsLoading ? <ActivityIndicator color={b.accent} style={{ paddingVertical: 20 }} /> : alerts.map((a, i) => {
                const m = META[a.type];
                return (
                  <Tap key={a.id} onPress={() => navigate(a.route as never, a.params as never)}
                    style={({ pressed }) => ({
                      flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 13,
                      borderBottomWidth: i === alerts.length - 1 ? 0 : 1, borderBottomColor: b.border,
                      opacity: pressed ? 0.65 : 1,
                    })}>
                    <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: `${m.color}1E`, borderWidth: 1, borderColor: `${m.color}35`, alignItems: "center", justifyContent: "center" }}>
                      <m.icon size={17} color={m.color} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: m.color }} />
                        <Text numberOfLines={2} style={{ flex: 1, fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{a.title}</Text>
                        {a.time ? <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{fmtRelative(a.time)}</Text> : null}
                      </View>
                      {a.subtitle ? <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary }}>{a.subtitle}</Text> : null}
                      <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: m.color, textTransform: "uppercase", letterSpacing: 0.5 }}>{m.label}</Text>
                    </View>
                    <ChevronRight size={16} color={b.textFaint} style={{ marginTop: 3 }} />
                  </Tap>
                );
              })}
            </Section>
          ) : null}
        </FlatSections.Provider>
      </ScrollView>
    </View>
  );
}
