// The CRM dashboard's figures — the web's CRM Dashboard (src/pages/CRM/CrmDashboard.tsx), same route (crmDashboard.js
// GET /) and the same words: the collection, this month and next, the seven-day lookahead, the pipeline and collection
// per project. They are laid out on Home (DashboardScreen.tsx); what needs attention (ATTENTION) shows as the counts on
// Home's shortcuts and the CRM tab's tiles.
import { Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { CalendarDays, ChevronRight, KeyRound, ReceiptIndianRupee, ScrollText } from "lucide-react-native";
import { crmGet } from "@/api/crmApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { openTab } from "@/navigation/navigationRef";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { formatCompactINR } from "@/utils/formatCurrency";
import { Bar, DOMAIN_TONE, LinkRow, Section, Tap } from "./ui";

// The web dashboard's attention list (CrmDashboard.tsx), with the phone list each one opens where the app has it.
export const ATTENTION: { key: string; label: string; note: string; hot: boolean; register?: string }[] = [
  { key: "overduePayments", label: "Overdue payments", note: "Demand milestones past their due date", hot: true, register: "demands" },
  { key: "disputedNotices", label: "Possession notices disputed", note: "Disputed by the customer", hot: true, register: "possession" },
  { key: "urgentTickets", label: "Urgent service tickets", note: "High priority, not resolved", hot: true, register: "service-tickets" },
  { key: "welcomeCallPending", label: "Welcome calls pending", note: "Approved bookings with no call made", hot: false, register: "welcome-calls" },
  { key: "agreementsPending", label: "Agreements need action", note: "None drawn up, or in draft over 5 days", hot: false, register: "agreements" },
  { key: "deedsAwaitingCustomer", label: "Deeds awaiting customer", note: "Not yet approved on the portal", hot: false, register: "sales-deed" },
  { key: "deedsAwaitingDirector", label: "Deeds awaiting director", note: "Pending director approval", hot: false, register: "sales-deed" },
  { key: "nocsNotIssued", label: "NOCs not issued", note: "Approved, not handed over", hot: false, register: "noc" },
  { key: "cancellationsPending", label: "Cancellations pending", note: "Awaiting management approval", hot: false, register: "cancellations" },
  { key: "handoversThisWeek", label: "Handovers this week", note: "Scheduled in the next 7 days", hot: false, register: "possession" },
];

const n0 = (v: unknown) => Number(v) || 0;
const short = (v: unknown) => `₹${formatCompactINR(v)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The dashboard's figures, for one project or all (crmDashboard.js GET /) — one query key, so every screen
 * shares them. */
export function useCrmDashboard(projectId: number | null = null, enabled = true) {
  return useQuery({
    queryKey: ["crm-dashboard", projectId],
    queryFn: () => crmGet<any>(`/api/crm/dashboard${projectId ? `?projectId=${projectId}` : ""}`),
    enabled,
  });
}

/** The collection: due, paid, with Finance, what is outstanding, and the share of due that is paid. */
export function collectionOf(d: any) {
  const p = d?.payments ?? {};
  const due = n0(p.TotalDue);
  const paid = n0(p.TotalPaid);
  const withFinance = n0(p.WithFinance);
  return { due, paid, withFinance, outstanding: Math.max(0, due - paid - withFinance), pct: due ? Math.min(100, (paid / due) * 100) : 0 };
}

/** This month and next (the web's figures and words): units sold, booking value, what falls due in 30 days. */
export function ThisMonth({ d }: { d: any }) {
  const b = useBrand();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const m = d?.metrics ?? {};
  const figure = (value: string, label: string, tone: string) => (
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 25, lineHeight: 31, fontFamily: fonts.heading.semibold, color: tone, letterSpacing: -0.5, fontVariant: ["tabular-nums"] }}>{value}</Text>
      <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{label}</Text>
    </View>
  );
  return (
    <Section title="This month">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14, paddingTop: 4, paddingBottom: 14 }}>
        {figure(String(n0(m.unitsSoldThisMonth)), "Units sold", DOMAIN_TONE.sales)}
        <View style={{ width: 1, height: 36, backgroundColor: b.border }} />
        {figure(short(m.revenueThisMonth), "Booking value", DOMAIN_TONE.finance)}
      </View>
      <View style={{ height: 1, backgroundColor: b.border }} />
      <LinkRow icon={CalendarDays} tone={DOMAIN_TONE.urgent} title="Falling due in 30 days" sub={plural(n0(m.forwardDueCount), "milestone")}
        onPress={() => nav.navigate("CrmRegister", { register: "payment-milestones" })}
        right={<Text style={{ fontSize: 16.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>{short(m.forwardDue30Days)}</Text>} />
    </Section>
  );
}

/** The pipeline, applications to possessions, with how much carries on to the next stage (the web's "Pipeline"). */
export function Pipeline({ d }: { d: any }) {
  const b = useBrand();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const meta: Record<string, { color: string; go: () => void }> = {
    Applications: { color: DOMAIN_TONE.sales, go: () => nav.navigate("CrmRegister", { register: "applications" }) },
    Bookings: { color: DOMAIN_TONE.units, go: () => openTab("Bookings") },
    Agreements: { color: DOMAIN_TONE.legal, go: () => nav.navigate("CrmRegister", { register: "agreements" }) },
    Possessions: { color: DOMAIN_TONE.finance, go: () => nav.navigate("CrmRegister", { register: "possession" }) },
  };
  const stages = ["Applications", "Bookings", "Agreements", "Possessions"].map((key) => ({ key, value: n0(d?.funnel?.[key]), ...meta[key] }));
  const max = Math.max(1, ...stages.map((s) => s.value));
  return (
    <Section title="Pipeline">
      <View style={{ gap: 10, paddingVertical: 6 }}>
        {stages.map((s, i) => {
          const next = stages[i + 1];
          return (
            <Tap key={s.key} onPress={s.go} accessibilityRole="button" accessibilityLabel={`${s.key}: ${s.value}`}
              style={({ pressed }) => ({ gap: 6, paddingVertical: 2, opacity: pressed ? 0.65 : 1 })}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: s.color }} />
                <Text style={{ flex: 1, fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary }}>{s.key}</Text>
                {next ? (
                  <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                    {s.value > 0 ? `${Math.round((next.value / s.value) * 100)}% go on` : ""}
                  </Text>
                ) : null}
                <Text style={{ minWidth: 34, textAlign: "right", fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>{s.value}</Text>
                <ChevronRight size={14} color={b.textFaint} />
              </View>
              <Bar pct={(s.value / max) * 100} color={s.color} />
            </Tap>
          );
        })}
      </View>
    </Section>
  );
}

/** Collection per project: paid of due, a bar, overdue milestones. Tap to filter Home to that project. */
export function CollectionPerProject({ d, onPickProject }: { d: any; onPickProject?: (name: string) => void }) {
  const b = useBrand();
  const rows: any[] = d?.metrics?.collectionPerProject ?? [];
  if (rows.length < 2) return null;
  return (
    <Section title="Collection per project">
      <View style={{ paddingVertical: 4 }}>
        {rows.map((p, i) => {
          const pct = n0(p.TotalDue) ? Math.min(100, (n0(p.TotalPaid) / n0(p.TotalDue)) * 100) : 0;
          return (
            <Tap key={p.ProjectName} disabled={!onPickProject} onPress={() => onPickProject?.(p.ProjectName)}
              style={({ pressed }) => ({ gap: 6, paddingTop: i ? 12 : 4, paddingBottom: i < rows.length - 1 ? 12 : 4, borderTopWidth: i ? 1 : 0, borderTopColor: b.border, opacity: pressed ? 0.65 : 1 })}>
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{p.ProjectName}</Text>
                <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>{short(p.TotalPaid)} of {short(p.TotalDue)}</Text>
              </View>
              <Bar pct={pct} color={n0(p.OverdueCount) ? b.warning : DOMAIN_TONE.finance} />
              <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: n0(p.OverdueCount) ? b.danger : b.textSecondary }}>
                {Math.round(pct)}% collected{n0(p.OverdueCount) ? ` · ${p.OverdueCount} overdue` : ""}
              </Text>
            </Tap>
          );
        })}
      </View>
    </Section>
  );
}

/** The seven-day lookahead (the web's): the days with handovers, registries or payments due — the quiet days left out. */
export function WeekAhead({ d }: { d: any }) {
  const b = useBrand();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const days: any[] = (d?.thisWeek ?? []).filter((w: any) => n0(w.Handovers) || n0(w.Registries) || n0(w.MilestonesDue));
  const chip = (Icon: typeof KeyRound, n: number, one: string, many: string, tone: string, register: string) => n ? (
    <Tap onPress={() => nav.navigate("CrmRegister", { register })} accessibilityRole="button"
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: `${tone}18`, borderWidth: 1, borderColor: `${tone}35`, opacity: pressed ? 0.7 : 1 })}>
      <Icon size={12} color={tone} />
      <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textPrimary }}>{plural(n, one, many)}</Text>
    </Tap>
  ) : null;
  return (
    <Section title="Seven-day lookahead">
      {days.length === 0 ? (
        <Text style={{ fontSize: 13.5, fontFamily: fonts.body.regular, color: b.textSecondary, paddingVertical: 10 }}>No handovers, registries or payments due in the next 7 days.</Text>
      ) : (
        <View style={{ paddingVertical: 4 }}>
          {days.map((w, i) => (
            <View key={w.DayDate} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingTop: i ? 10 : 4, paddingBottom: i < days.length - 1 ? 10 : 4, borderTopWidth: i ? 1 : 0, borderTopColor: b.border }}>
              <View style={{ width: 50, alignItems: "center", paddingVertical: 7, borderRadius: 14, backgroundColor: b.surfaceGlass, borderWidth: 1, borderColor: b.border }}>
                <Text style={{ fontSize: 10.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{String(w.DayLabel).split(" ")[0]}</Text>
                <Text style={{ fontSize: 16.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>{String(w.DayLabel).split(" ")[1]}</Text>
              </View>
              <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {chip(KeyRound, n0(w.Handovers), "handover", "handovers", DOMAIN_TONE.legal, "possession")}
                {chip(ScrollText, n0(w.Registries), "registry", "registries", DOMAIN_TONE.units, "sales-deed")}
                {chip(ReceiptIndianRupee, n0(w.MilestonesDue), "payment due", "payments due", DOMAIN_TONE.finance, "demands")}
              </View>
            </View>
          ))}
        </View>
      )}
    </Section>
  );
}
