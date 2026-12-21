// The CRM tab — built in native Apple iOS information architecture:
//   1. Top iOS Reminders–style 2-up Smart Grid (live bottlenecks + Unit/Parking Matrices, always symmetric 2 or 4 tiles)
//   2. Apple UITableView Inset Grouped sections (30×30 vibrant iOS rounded-square app icons with white glyphs, indented
//      separators aligned to text at marginLeft 58, native row highlight press feedback, tabular badges & disclosures)
//   3. Live cross-CRM search, category-filter tabs, Setup drawer & sheet, and a safe Create sheet.
import { useMemo, useState, type ReactNode } from "react";
import { KeyboardScrollView } from "@/components/KeyboardAvoid";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import { crmGet } from "@/api/crmApi";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  Blocks, ChevronRight, CircleParking, FilePlus2, HousePlus, Search, Undo2, UserPlus, type LucideIcon,
} from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { TAB_LISTS, openTab } from "@/navigation/navigationRef";
import { CommonHeader, HeaderKey, useSetupSections, useShellMenus } from "@/navigation/TopHeader";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import {
  CRM_GROUPS, CRM_REGISTERS, MENU_LISTS, isListedRegister, registerByKey, webPathOf, type CrmRegister,
} from "./crmRegisters";
import { useCrmCanOpen, useCrmOpen } from "./CrmRegisterScreen";
import { ATTENTION, useCrmDashboard } from "./CrmDashboardScreen";
import {
  AccentAvatar, BottomSheet, Empty, FloatingKey, LinkRow,
  Pill, SearchField, TAB_BAR_CLEARANCE, Tabs, Tap, useCardStyle,
} from "./ui";

const n0 = (v: unknown) => Number(v) || 0;
const statusLine = (rows: { Status: string; Count: number }[] | undefined, statuses: string[]) =>
  statuses.map((st) => ({ st, c: n0((rows ?? []).find((r) => r.Status === st)?.Count) })).filter((x) => x.c > 0)
    .map((x) => `${x.c} ${x.st.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}`).join(" · ");

type Badge = { n: number; hot: boolean; note: string };
const SEARCH_HINT = "Search lists, buyers, bookings";
const FOUND = 5;
const ALL_GROUP = "ALL";
const HAIRLINE = StyleSheet.hairlineWidth || 1;

/** Apple iOS solid squircle app-icon colors (calibrated for crisp #FFFFFF icon contrast in both light & dark modes). */
function iosIconFill(group?: string, key?: string): string {
  if (key === "approvals" || key === "sent-back" || key === "cancellations") return "#FF9500";
  if (key === "demands" || key === "money-receipts" || key === "invoices") return "#28A745";
  if (key === "agreements" || key === "sales-deed") return "#AF52DE";
  if (key === "unit-matrix" || key === "parking-matrix") return "#5856D6";
  switch (group) {
    case "Finance": return "#28A745";
    case "Legal & Possession": return "#AF52DE";
    case "Units & Parking": return "#5856D6";
    case "After-Sales": return "#FF2D55";
    case "Resale": return "#0099B8";
    case "Brokerage": return "#D97706";
    default: return "#007AFF";
  }
}

function useRegisterRows(key: string, enabled: boolean) {
  const reg = registerByKey(key)!;
  return useQuery({ queryKey: ["crm", key, ""], queryFn: async () => reg.rows(await crmGet(reg.path)), enabled });
}

/** The CRM lists this person has a right on, with what waits in each — shared by Home, CRM tab, and search. */
export function useCrmLists(projectId: number | null = null) {
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { canAccessPage } = useAuth();
  const q = useCrmDashboard(projectId, canAccessPage("crm-dashboard"));
  const d = q.data;

  const sbQ = useQuery({
    queryKey: ["crm-sent-back"],
    queryFn: () => crmGet<{ rows: { ProjectId?: number | null }[]; byPath: Record<string, { SentBack: number; Resubmitted: number }>; sentBack: number; resubmitted: number; count: number }>("/api/crm/dashboard/sent-back"),
    enabled: ["crm-dashboard", "crm-bookings", "crm-applications", "crm-payments"].some((p) => canAccessPage(p)),
  });
  const sentBackOf = (r: CrmRegister) => sbQ.data?.byPath?.[webPathOf(r)];
  const sentBackLine = (r: CrmRegister) => {
    const s = sentBackOf(r);
    if (!s) return "";
    return [s.SentBack && `${s.SentBack} sent back`, s.Resubmitted && `${s.Resubmitted} to recheck`].filter(Boolean).join(" · ");
  };

  const can = (r: CrmRegister) => r.pages.some((p) => canAccessPage(p));
  const all = CRM_REGISTERS.filter((r) => r.group !== "Setup" && isListedRegister(r) && r.key !== "sent-back" && can(r));
  const lists = CRM_REGISTERS.filter((r) => isListedRegister(r) && r.key !== "sent-back" && !TAB_LISTS.includes(r.key) && !MENU_LISTS.includes(r.key) && can(r));

  const badges = new Map<string, Badge>();
  for (const a of ATTENTION) {
    const n = n0(d?.alerts?.[a.key]);
    if (!a.register || !n) continue;
    const cur = badges.get(a.register);
    const said = `${n} ${a.label.toLowerCase()}`;
    badges.set(a.register, cur ? { n: cur.n + n, hot: cur.hot || a.hot, note: `${cur.note} · ${said}` } : { n, hot: a.hot, note: said });
  }
  const lineOf = (r: CrmRegister): string => {
    if (r.key === "applications") return statusLine(d?.applications, ["Pending", "Draft"]) || r.about;
    if (r.key === "possession") return statusLine(d?.handovers, ["Scheduled", "InProgress", "Completed"]) || r.about;
    return badges.get(r.key)?.note ?? r.about;
  };
  const open = (r: CrmRegister) => {
    if (TAB_LISTS.includes(r.key)) { openTab("Bookings"); return; }
    if (r.key === "unit-matrix") { nav.navigate("CrmUnitMatrix"); return; }
    if (r.key === "parking-matrix") { nav.navigate("CrmParkingMatrix"); return; }
    nav.navigate("CrmRegister", { register: r.key });
  };

  return { nav, d, q, sbQ, sentBackOf, sentBackLine, all, lists, badges, lineOf, open, refetch: () => Promise.all([q.refetch(), sbQ.refetch()]) };
}
type CrmLists = ReturnType<typeof useCrmLists>;

/** Quick creation actions — shared by Home's top bar and the CRM tab's Create sheet. */
export function useNewKeys() {
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { canDoAction } = useAuth();
  const keys: { page: string; label: string; sub: string; icon: LucideIcon; onPress: () => void }[] = [
    { page: "crm-customers", label: "New Customer", sub: "Add buyer profile & KYC details", icon: UserPlus, onPress: () => nav.navigate("CrmCustomerForm", {}) },
    { page: "crm-applications", label: "New Application", sub: "Start a unit booking application", icon: FilePlus2, onPress: () => nav.navigate("CrmApplicationForm", {}) },
    { page: "crm-bookings", label: "New Booking", sub: "Manual fallback from an approved application", icon: HousePlus, onPress: () => nav.navigate("CrmBookingNew") },
    { page: "crm-parking-booking", label: "New Parking Sale", sub: "Start a parking application or attach to booking", icon: CircleParking, onPress: () => nav.navigate("CrmParkingSale") },
    { page: "crm-refunds", label: "New Refund", sub: "Initiate cancellation or excess refund", icon: Undo2, onPress: () => nav.navigate("CrmRefundNew") },
  ];
  return keys.filter((k) => canDoAction(k.page, "create"));
}

/** Authentic Apple iOS Inset Grouped row: 30×30 vibrant iOS rounded-square app icon, crisp title + 1-line sub, right badge & indented hairline. */
function IosGroupRow({ r, L, last }: { r: CrmRegister; L: CrmLists; last?: boolean }) {
  const b = useBrand();
  const bd = L.badges.get(r.key);
  const sent = L.sentBackLine(r);
  const sb = L.sentBackOf(r);
  const sentCount = sb ? n0(sb.SentBack) + n0(sb.Resubmitted) : 0;
  const line = L.lineOf(r);
  const iconFill = iosIconFill(r.group, r.key);
  const pillCount = bd?.n || sentCount;
  const rowHighlight = b.isDark ? "rgba(255,255,255,0.08)" : "rgba(60,60,67,0.07)";

  return (
    <View>
      <Tap
        onPress={() => L.open(r)}
        accessibilityRole="button"
        accessibilityLabel={pillCount ? `${r.label}, ${pillCount} pending` : r.label}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: 54,
          paddingVertical: 9,
          paddingHorizontal: 14,
          backgroundColor: pressed ? rowHighlight : "transparent",
        })}
      >
        <View style={{
          width: 30,
          height: 30,
          borderRadius: 8,
          backgroundColor: iconFill,
          alignItems: "center",
          justifyContent: "center",
        }}>
          <r.icon size={16} color="#FFFFFF" strokeWidth={2.1} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text numberOfLines={1} style={{ fontSize: 15.5, lineHeight: 20, fontFamily: fonts.body.medium, letterSpacing: -0.25, color: b.textPrimary }}>
            {r.label}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              fontSize: 12.5,
              lineHeight: 16,
              fontFamily: fonts.body.regular,
              color: sent ? b.warning : b.textSecondary,
            }}
          >
            {sent ? (line !== r.about ? `${sent} · ${line}` : sent) : line}
          </Text>
        </View>
        {pillCount > 0 ? (
          <View style={{
            minWidth: 22,
            height: 20,
            borderRadius: 10,
            paddingHorizontal: 6.5,
            backgroundColor: bd?.hot ? "#FF3B30" : sentCount && !bd ? "#FF9500" : b.surfaceGlass,
            alignItems: "center",
            justifyContent: "center",
          }}>
            <Text style={{
              fontSize: 12,
              fontFamily: fonts.heading.semibold,
              color: bd?.hot || (sentCount && !bd) ? "#FFFFFF" : b.textSecondary,
              fontVariant: ["tabular-nums"],
            }}>
              {pillCount > 99 ? "99+" : pillCount}
            </Text>
          </View>
        ) : null}
        <ChevronRight size={15} color={b.textFaint} />
      </Tap>
      {!last ? <View style={{ height: HAIRLINE, backgroundColor: b.border, marginLeft: 56 }} /> : null}
    </View>
  );
}

/** Native Apple iOS UITableView Inset Grouped section. */
function IosGroupedSection({ title, items, L }: { title: string; items: CrmRegister[]; L: CrmLists }) {
  const b = useBrand();
  const card = useCardStyle();
  if (!items.length) return null;
  return (
    <View style={{ gap: 6 }}>
      <Text
        accessibilityRole="header"
        style={{
          fontSize: 12.5,
          fontFamily: fonts.body.medium,
          letterSpacing: 0.45,
          textTransform: "uppercase",
          color: b.textSecondary,
          paddingHorizontal: 14,
        }}
      >
        {title}
      </Text>
      <View style={{ ...card, borderRadius: 16, overflow: "hidden" }}>
        {items.map((r, i) => (
          <IosGroupRow key={r.key} r={r} L={L} last={i === items.length - 1} />
        ))}
      </View>
    </View>
  );
}

/** Live cross-CRM search results across buyers, bookings, registers, and setup masters. */
function SearchResults({ L, query }: { L: CrmLists; query: string }) {
  const b = useBrand();
  const card = useCardStyle();
  const { nav } = L;
  const { canAccessPage } = useAuth();
  const setupItems = CRM_REGISTERS.filter((r) => r.group === "Setup" && r.pages.some((p) => canAccessPage(p)));

  const needle = query.trim().toLowerCase();
  const matchingSetup = needle ? setupItems.filter((r) => `${r.label} ${r.about} ${r.group}`.toLowerCase().includes(needle)) : [];
  const openItem = useCrmOpen();
  const canOpen = useCrmCanOpen();
  const finding = needle.length >= 2;
  const people = useRegisterRows("customers", finding && canAccessPage("crm-customers"));
  const bookings = useRegisterRows("bookings", finding && canAccessPage("crm-bookings"));
  const found = (["customers", "bookings"] as const).map((key) => {
    const reg = registerByKey(key)!;
    const rows = (key === "customers" ? people : bookings).data ?? [];
    const hits = finding ? rows.filter((r) => (reg.searchIn?.(r) ?? []).some((v) => v != null && String(v).toLowerCase().includes(needle))) : [];
    return { reg, hits, loading: (key === "customers" ? people : bookings).isFetching && !rows.length };
  }).filter((f) => f.hits.length || f.loading);
  const shown = L.all.filter((r) => `${r.label} ${r.about} ${r.group}`.toLowerCase().includes(needle));
  const rowHighlight = b.isDark ? "rgba(255,255,255,0.08)" : "rgba(60,60,67,0.07)";

  return (
    <>
      {found.map(({ reg, hits, loading }) => (
        <View key={reg.key} style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", paddingHorizontal: 14 }}>
            <Text style={{ flex: 1, fontSize: 12.5, fontFamily: fonts.body.medium, letterSpacing: 0.45, textTransform: "uppercase", color: b.textSecondary }}>{reg.label}</Text>
            <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textFaint, fontVariant: ["tabular-nums"] }}>{loading ? "Searching…" : hits.length}</Text>
          </View>
          {hits.length ? (
            <View style={{ ...card, borderRadius: 16, overflow: "hidden" }}>
              {hits.slice(0, FOUND).map((r, i) => {
                const t = reg.open?.(r);
                const target = canOpen(t) ? t : null;
                const title = String(reg.title(r) || "—");
                const initText = title.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase() || "?";
                return (
                  <View key={reg.id(r)}>
                    <Tap
                      disabled={!target}
                      onPress={() => openItem(target)}
                      accessibilityRole="button"
                      style={({ pressed }) => ({
                        flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 11,
                        backgroundColor: pressed ? rowHighlight : "transparent",
                      })}
                    >
                      {reg.key === "customers" ? (
                        <AccentAvatar text={initText} size={36} />
                      ) : (
                        <View style={{ width: 32, height: 32, borderRadius: 9, backgroundColor: iosIconFill(reg.group, reg.key), alignItems: "center", justifyContent: "center" }}>
                          <reg.icon size={16} color="#FFFFFF" />
                        </View>
                      )}
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.body.medium, color: b.textPrimary }}>{title}</Text>
                        <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{reg.sub(r)}</Text>
                      </View>
                      {reg.status?.(r) ? <Pill label={String(reg.status(r))} /> : null}
                      <ChevronRight size={15} color={b.textFaint} />
                    </Tap>
                    {i < Math.min(hits.length, FOUND) - 1 ? <View style={{ height: HAIRLINE, backgroundColor: b.border, marginLeft: 58 }} /> : null}
                  </View>
                );
              })}
              {hits.length > FOUND ? (
                <>
                  <View style={{ height: HAIRLINE, backgroundColor: b.border }} />
                  <Tap
                    onPress={() => nav.navigate("CrmRegister", { register: reg.key })}
                    accessibilityRole="button"
                    style={({ pressed }) => ({ paddingVertical: 12, alignItems: "center", backgroundColor: pressed ? rowHighlight : "transparent" })}
                  >
                    <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.accent }}>
                      View all {hits.length} in {reg.label}
                    </Text>
                  </Tap>
                </>
              ) : null}
            </View>
          ) : null}
        </View>
      ))}
      {CRM_GROUPS.map((g) => <IosGroupedSection key={g} title={g} items={shown.filter((r) => r.group === g)} L={L} />)}
      <IosGroupedSection title="Setup & Configuration" items={matchingSetup} L={L} />
      {!shown.length && !found.length && !matchingSetup.length ? <Empty text={`Nothing matches "${query.trim()}".`} /> : null}
    </>
  );
}

/** Shared search wrapper used on DashboardScreen. */
export function CrmSearch({ L, children }: { L: CrmLists; children: ReactNode }) {
  const [query, setQuery] = useState("");
  return (
    <>
      <SearchField value={query} onChangeText={setQuery} placeholder={SEARCH_HINT} onClear={query ? () => setQuery("") : undefined} />
      {query.trim() ? <SearchResults L={L} query={query} /> : children}
    </>
  );
}

interface SmartTile {
  key: string;
  label: string;
  icon: LucideIcon;
  fill: string;
  count?: number;
  hot?: boolean;
  onPress: () => void;
}

export default function CrmHubScreen() {
  const b = useBrand();
  const card = useCardStyle();
  const insets = useSafeAreaInsets();
  const menus = useShellMenus();
  const setupSections = useSetupSections();
  const L = useCrmLists();
  const newKeys = useNewKeys();
  const { lists, badges, sbQ } = L;

  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [small, setSmall] = useState(false);
  const [adding, setAdding] = useState(false);
  const [setup, setSetup] = useState<string | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<string>(ALL_GROUP);
  const searching = !!query.trim();

  const groups = useMemo(() => CRM_GROUPS.filter((g) => lists.some((r) => r.group === g)), [lists]);
  const activeGroup = selectedGroup === ALL_GROUP || groups.includes(selectedGroup as typeof groups[number]) ? selectedGroup : ALL_GROUP;

  // Apple iOS Reminders–style 2-up Smart Grid (up to 4 pinned live/spatial items, kept strictly even: 2 or 4 tiles)
  const smartTiles = useMemo(() => {
    const out: SmartTile[] = [];
    const seen = new Set<string>();
    const addReg = (r: CrmRegister | undefined, count?: number, hot?: boolean) => {
      if (!r || seen.has(r.key)) return;
      seen.add(r.key);
      out.push({
        key: r.key,
        label: r.label,
        icon: r.icon,
        fill: hot ? "#FF3B30" : iosIconFill(r.group, r.key),
        count,
        hot,
        onPress: () => L.open(r),
      });
    };

    const sortedAlerts = [...lists]
      .filter((r) => badges.has(r.key))
      .sort((x, y) => {
        const p = badges.get(x.key)!;
        const q = badges.get(y.key)!;
        return Number(q.hot) - Number(p.hot) || q.n - p.n;
      });
    for (const r of sortedAlerts.slice(0, 2)) {
      const bd = badges.get(r.key)!;
      addReg(r, bd.n, bd.hot);
    }
    const sbCount = n0(sbQ.data?.count);
    if (sbCount > 0 && out.length < 2) {
      addReg(registerByKey("sent-back"), sbCount, false);
    }
    for (const k of ["unit-matrix", "parking-matrix", "customers", "applications"]) {
      if (out.length >= 4) break;
      const found = lists.find((r) => r.key === k);
      if (found) addReg(found, badges.get(found.key)?.n, badges.get(found.key)?.hot);
    }
    if (out.length === 3) out.pop();
    return out;
  }, [lists, badges, sbQ.data?.count, L]);

  const totalWaiting = useMemo(() => {
    let total = 0;
    for (const r of lists) total += badges.get(r.key)?.n ?? 0;
    total += n0(sbQ.data?.count);
    return total;
  }, [lists, badges, sbQ.data?.count]);

  const section = setupSections.find((s) => s.title === setup);
  const visibleGroups = activeGroup === ALL_GROUP ? groups : groups.filter((g) => g === activeGroup);

  const tabs = [
    { key: ALL_GROUP, label: "All", count: lists.length || undefined },
    ...groups.map((g) => ({ key: g, label: g })),
  ];

  const headerSub = totalWaiting > 0
    ? `${totalWaiting.toLocaleString("en-IN")} needing attention`
    : `${lists.length} workspaces`;

  const rowHighlight = b.isDark ? "rgba(255,255,255,0.08)" : "rgba(60,60,67,0.07)";
  const smartPairs: [SmartTile, SmartTile][] = [];
  for (let i = 0; i < smartTiles.length; i += 2) {
    if (smartTiles[i + 1]) smartPairs.push([smartTiles[i], smartTiles[i + 1]]);
  }

  return (
    <View style={{ flex: 1 }}>
      <CommonHeader
        showBack={false}
        title="CRM"
        subtitle={headerSub}
        rightActions={
          <>
            <HeaderKey icon={Search} label="Search" count={finding || searching ? 1 : 0} onPress={() => { if (finding) setQuery(""); setFinding((v) => !v); }} />
            {setupSections.length ? <HeaderKey icon={Blocks} label="CRM Setup" onPress={menus.setup} /> : null}
          </>
        }
        searchBar={finding ? (
          <SearchField value={query} onChangeText={setQuery} placeholder={SEARCH_HINT} autoFocus onClear={() => { setQuery(""); setFinding(false); }} />
        ) : undefined}
        tabsBar={searching || groups.length < 2 ? undefined : <Tabs tabs={tabs} value={activeGroup} onChange={setSelectedGroup} />}
      />

      <KeyboardScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={32}
        onScroll={(e) => { const y = e.nativeEvent.contentOffset.y; setSmall((s) => (s ? y > 8 : y > 48)); }}
        contentContainerStyle={{
          width: "100%",
          maxWidth: 680,
          alignSelf: "center",
          paddingHorizontal: 16,
          paddingTop: 14,
          paddingBottom: TAB_BAR_CLEARANCE + (newKeys.length ? 70 : 0),
          gap: 20,
        }}
        refreshControl={
          <RefreshControl
            refreshing={busy}
            tintColor={b.accent}
            colors={[b.accent]}
            progressBackgroundColor={b.surfaceCard}
            onRefresh={async () => { setBusy(true); try { await L.refetch(); } finally { setBusy(false); } }}
          />
        }
      >
        {searching ? (
          <SearchResults L={L} query={query} />
        ) : (
          <>
            {/* Apple Reminders–style 2×2 Smart Tiles (circular iOS icon badge + big tabular figure + single label) */}
            {activeGroup === ALL_GROUP && smartPairs.length > 0 ? (
              <View style={{ gap: 10 }}>
                {smartPairs.map(([left, right]) => (
                  <View key={left.key} style={{ flexDirection: "row", gap: 10 }}>
                    {[left, right].map((t) => (
                      <Tap
                        key={t.key}
                        onPress={t.onPress}
                        accessibilityRole="button"
                        accessibilityLabel={t.count ? `${t.label}, ${t.count} pending` : t.label}
                        style={({ pressed }) => ({
                          ...card,
                          flex: 1,
                          borderRadius: 18,
                          paddingHorizontal: 14,
                          paddingVertical: 12,
                          gap: 10,
                          opacity: pressed ? 0.8 : 1,
                          transform: [{ scale: pressed ? 0.985 : 1 }],
                        })}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                          <View style={{
                            width: 34,
                            height: 34,
                            borderRadius: 17,
                            backgroundColor: t.fill,
                            alignItems: "center",
                            justifyContent: "center",
                          }}>
                            <t.icon size={17} color="#FFFFFF" strokeWidth={2.1} />
                          </View>
                          {t.count != null && t.count > 0 ? (
                            <Text style={{
                              fontSize: 25,
                              lineHeight: 30,
                              fontFamily: fonts.heading.bold,
                              letterSpacing: -0.6,
                              color: b.textPrimary,
                              fontVariant: ["tabular-nums"],
                            }}>
                              {t.count > 99 ? "99+" : t.count}
                            </Text>
                          ) : (
                            <ChevronRight size={17} color={b.textFaint} />
                          )}
                        </View>
                        <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.heading.semibold, letterSpacing: -0.2, color: b.textPrimary }}>
                          {t.label}
                        </Text>
                      </Tap>
                    ))}
                  </View>
                ))}
              </View>
            ) : null}

            {/* Native Apple iOS Inset Grouped Sections */}
            {visibleGroups.map((g) => (
              <IosGroupedSection
                key={g}
                title={g}
                items={lists.filter((r) => r.group === g)}
                L={L}
              />
            ))}

            {activeGroup === ALL_GROUP && setupSections.length ? (
              <View style={{ gap: 6 }}>
                <Text
                  accessibilityRole="header"
                  style={{
                    fontSize: 12.5,
                    fontFamily: fonts.body.medium,
                    letterSpacing: 0.45,
                    textTransform: "uppercase",
                    color: b.textSecondary,
                    paddingHorizontal: 14,
                  }}
                >
                  Setup & Configuration
                </Text>
                <View style={{ ...card, borderRadius: 16, overflow: "hidden" }}>
                  {setupSections.map((s, i) => {
                    const Icon = s.rows[0].icon;
                    const last = i === setupSections.length - 1;
                    return (
                      <View key={s.title}>
                        <Tap
                          onPress={() => setSetup(s.title)}
                          accessibilityRole="button"
                          accessibilityLabel={`${s.title}, ${s.rows.length}`}
                          style={({ pressed }) => ({
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 12,
                            minHeight: 50,
                            paddingVertical: 10,
                            paddingHorizontal: 14,
                            backgroundColor: pressed ? rowHighlight : "transparent",
                          })}
                        >
                          <View style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: "#636366", alignItems: "center", justifyContent: "center" }}>
                            <Icon size={16} color="#FFFFFF" strokeWidth={2.1} />
                          </View>
                          <Text numberOfLines={1} style={{ flex: 1, fontSize: 15.5, fontFamily: fonts.body.medium, letterSpacing: -0.25, color: b.textPrimary }}>
                            {s.title}
                          </Text>
                          <Text style={{ fontSize: 14, fontFamily: fonts.body.regular, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>
                            {s.rows.length}
                          </Text>
                          <ChevronRight size={15} color={b.textFaint} />
                        </Tap>
                        {!last ? <View style={{ height: HAIRLINE, backgroundColor: b.border, marginLeft: 56 }} /> : null}
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {!lists.length ? <Empty text="You don't have a right on any CRM page. Ask your admin for Menu Rights." /> : null}
          </>
        )}
      </KeyboardScrollView>

      {newKeys.length && !searching ? <FloatingKey label="New" small={small} onPress={() => setAdding(true)} bottom={Math.max(insets.bottom, 10) + 6 + 66 + 14} /> : null}
      <BottomSheet open={adding} title="Create new" onClose={() => setAdding(false)}>
        {newKeys.map((k, idx) => (
          <View key={k.label} style={{ borderBottomWidth: idx < newKeys.length - 1 ? 1 : 0, borderBottomColor: b.border }}>
            <LinkRow icon={k.icon} title={k.label} sub={k.sub} onPress={() => { setAdding(false); k.onPress(); }} />
          </View>
        ))}
      </BottomSheet>
      <BottomSheet open={!!section} title={section?.title ?? ""} onClose={() => setSetup(null)}>
        {section?.rows.map((r, idx) => (
          <View key={r.key} style={{ borderBottomWidth: idx < section.rows.length - 1 ? 1 : 0, borderBottomColor: b.border }}>
            <LinkRow icon={r.icon} title={r.label} sub={r.about} onPress={() => { setSetup(null); r.open(); }} />
          </View>
        ))}
      </BottomSheet>
    </View>
  );
}
