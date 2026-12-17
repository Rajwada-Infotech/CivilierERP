// The CRM tab — every CRM list in one place, the web CRM menu's groups (crmRegisters.ts), each only for staff with a
// right on its page. On top the groups as tabs and what waits now; then one card per group: the lists with a live figure
// (crmDashboard.js alerts, ATTENTION) as rows, the others as icons; then Setup by section. "New" floats by the thumb.
// The money figures are on Home (DashboardScreen.tsx), which uses the same lists, search and new keys. The whole Setup
// menu is the header's drawer (TopHeader.tsx SetupDrawer).
import { useRef, useState, type ReactNode } from "react";
import { RefreshControl, ScrollView, Text, View, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import { crmGet } from "@/api/crmApi";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { ChevronRight, CircleParking, FilePlus2, HousePlus, Search, SlidersHorizontal, Undo2, UserPlus, type LucideIcon } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { TAB_LISTS, openTab } from "@/navigation/navigationRef";
import { BellKey, useSetupSections, useShellMenus } from "@/navigation/TopHeader";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { CRM_GROUPS, CRM_REGISTERS, MENU_LISTS, isListedRegister, registerByKey, webPathOf, type CrmRegister } from "./crmRegisters";
import { useCrmCanOpen, useCrmOpen } from "./CrmRegisterScreen";
import { ATTENTION, useCrmDashboard } from "./CrmDashboardScreen";
import { BottomSheet, Empty, FloatingKey, HeroSurface, LinkRow, ON_ACCENT, ON_HERO, PageTitle, RoundKey, SearchField, TAB_BAR_CLEARANCE, Tabs, Tap, domainTone, useCardStyle } from "./ui";

const n0 = (v: unknown) => Number(v) || 0;
/** "12 pending · 2 draft" from a server status list ([{ Status, Count }]), the statuses given, in that order. */
const statusLine = (rows: { Status: string; Count: number }[] | undefined, statuses: string[]) =>
  statuses.map((st) => ({ st, c: n0((rows ?? []).find((r) => r.Status === st)?.Count) })).filter((x) => x.c > 0)
    .map((x) => `${x.c} ${x.st.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}`).join(" · ");

type Badge = { n: number; hot: boolean; /** What waits, in words. */ note: string };
const SEARCH_HINT = "Search lists, buyers, bookings";
/** How many people / bookings the search shows before "Open … for all". */
const FOUND = 5;

/** One CRM list read the way its own page reads it (same query key, so they share the cache), only while searching. */
function useRegisterRows(key: string, enabled: boolean) {
  const reg = registerByKey(key)!;
  return useQuery({ queryKey: ["crm", key, ""], queryFn: async () => reg.rows(await crmGet(reg.path)), enabled });
}

/** The CRM lists this person has a right on, with what waits in each — the CRM tab, Home's shortcuts and the search
 * all read them here. The counts follow `projectId`. */
export function useCrmLists(projectId: number | null = null) {
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { canAccessPage } = useAuth();
  const q = useCrmDashboard(projectId, canAccessPage("crm-dashboard"));
  const d = q.data;
  // Entries sent back for an update or resubmitted for a recheck, per web page (the web menu's badges).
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
  // Every list, the Bookings tab's and the Menu's included — what Home and the search offer.
  const all = CRM_REGISTERS.filter((r) => r.group !== "Setup" && isListedRegister(r) && r.key !== "sent-back" && can(r));
  // The CRM tab's own: Bookings has its own tab and the Menu has Customer 360, Service Tickets and Construction Updates.
  const lists = CRM_REGISTERS.filter((r) => isListedRegister(r) && r.key !== "sent-back" && !TAB_LISTS.includes(r.key) && !MENU_LISTS.includes(r.key) && can(r));

  // Each list's badge: what "Needs attention" counts in it (a hot one red).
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

/** What a person may start from scratch — Home's first row and the CRM tab's keys. */
export function useNewKeys() {
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { canDoAction } = useAuth();
  const keys: { page: string; label: string; icon: LucideIcon; onPress: () => void }[] = [
    { page: "crm-customers", label: "New Customer", icon: UserPlus, onPress: () => nav.navigate("CrmCustomerForm", {}) },
    { page: "crm-applications", label: "New Application", icon: FilePlus2, onPress: () => nav.navigate("CrmApplicationForm", {}) },
    { page: "crm-bookings", label: "New Booking", icon: HousePlus, onPress: () => nav.navigate("CrmBookingNew") },
    { page: "crm-parking-booking", label: "New Parking Sale", icon: CircleParking, onPress: () => nav.navigate("CrmParkingSale") },
    { page: "crm-refunds", label: "New Refund", icon: Undo2, onPress: () => nav.navigate("CrmRefundNew") },
  ];
  return keys.filter((k) => canDoAction(k.page, "create"));
}

/** Lists with a figure of their own from the dashboard: always a row in their group's card; the others are icons. */
const LIVE = new Set<string | undefined>(["applications", "possession", "payment-milestones", ...ATTENTION.map((a) => a.register)]);

/** A CRM list as a row: its icon, a live line (or what it is), what was sent back, and how many wait. */
function ListRow({ r, L, last }: { r: CrmRegister; L: CrmLists; last?: boolean }) {
  const b = useBrand();
  const bd = L.badges.get(r.key);
  const sent = L.sentBackLine(r);
  const line = L.lineOf(r);
  const tone = domainTone(r.group, r.key);
  const small = { fontSize: 12.5, lineHeight: 17, fontFamily: fonts.body.regular } as const;
  return (
    <Tap onPress={() => L.open(r)} accessibilityRole="button" accessibilityLabel={bd ? `${r.label}, ${bd.n} need attention` : r.label}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 13, minHeight: 62, paddingVertical: 10, borderBottomWidth: last ? 0 : 1, borderBottomColor: b.border, opacity: pressed ? 0.6 : 1 })}>
      <View style={{ width: 42, height: 42, borderRadius: 14, backgroundColor: `${tone}1E`, borderWidth: 1, borderColor: `${tone}35`, alignItems: "center", justifyContent: "center" }}>
        <r.icon size={19} color={tone} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text numberOfLines={1} style={{ fontSize: 14.5, lineHeight: 20, fontFamily: fonts.heading.semibold, letterSpacing: -0.2, color: b.textPrimary }}>{r.label}</Text>
        {sent && line === r.about ? null : <Text numberOfLines={2} style={{ ...small, color: b.textSecondary }}>{line}</Text>}
        {sent ? <Text numberOfLines={1} style={{ ...small, fontFamily: fonts.body.medium, color: b.warning }}>{sent}</Text> : null}
      </View>
      {bd ? (
        <View style={{ minWidth: 28, height: 24, borderRadius: 12, paddingHorizontal: 8, backgroundColor: bd.hot ? b.danger : b.accentSoft, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: bd.hot ? ON_ACCENT : b.accent, fontVariant: ["tabular-nums"] }}>{bd.n > 99 ? "99+" : bd.n}</Text>
        </View>
      ) : null}
      <ChevronRight size={17} color={b.textFaint} />
    </Tap>
  );
}

/** A CRM list as a round icon and its full name, four to a line. */
function ListIcon({ r, L }: { r: CrmRegister; L: CrmLists }) {
  const b = useBrand();
  const s = L.sentBackOf(r);
  const n = s ? n0(s.SentBack) + n0(s.Resubmitted) : 0;
  const tone = domainTone(r.group, r.key);
  return (
    <Tap onPress={() => L.open(r)} accessibilityRole="button" accessibilityLabel={n ? `${r.label}, ${L.sentBackLine(r)}` : r.label}
      style={({ pressed }) => ({ width: "25%", alignItems: "center", gap: 7, paddingHorizontal: 2, opacity: pressed ? 0.6 : 1 })}>
      <View style={{ width: 48, height: 48, borderRadius: 16, backgroundColor: `${tone}1C`, borderWidth: 1, borderColor: `${tone}35`, alignItems: "center", justifyContent: "center" }}>
        <r.icon size={21} color={tone} />
        {n ? (
          <View style={{ position: "absolute", top: -3, right: -5, minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, backgroundColor: b.warning, borderWidth: 2, borderColor: b.surfaceCard, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ fontSize: 10.5, fontFamily: fonts.heading.semibold, color: b.surfaceCard }}>{n > 99 ? "99+" : n}</Text>
          </View>
        ) : null}
      </View>
      <Text style={{ fontSize: 11.5, lineHeight: 15, textAlign: "center", fontFamily: fonts.body.medium, color: b.textPrimary }}>{r.label}</Text>
    </Tap>
  );
}

/** One menu group in one card: its live lists as rows, the rest as icons under them (`rows`: all as rows). */
function GroupCard({ title, items, L, rows }: { title: string; items: CrmRegister[]; L: CrmLists; rows?: boolean }) {
  const b = useBrand();
  const card = useCardStyle();
  if (!items.length) return null;
  const live = rows ? items : items.filter((r) => LIVE.has(r.key));
  const rest = rows ? [] : items.filter((r) => !LIVE.has(r.key));
  return (
    <View style={{ ...card, paddingHorizontal: 15, paddingTop: 15, paddingBottom: rest.length ? 16 : 5 }}>
      <Text accessibilityRole="header" style={{ fontSize: 16, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: b.textPrimary, marginBottom: live.length ? 2 : 14 }}>{title}</Text>
      {live.map((r, i) => <ListRow key={r.key} r={r} L={L} last={!rest.length && i === live.length - 1} />)}
      {rest.length ? <View style={{ flexDirection: "row", flexWrap: "wrap", marginHorizontal: -6, rowGap: 16, marginTop: live.length ? 15 : 0 }}>{rest.map((r) => <ListIcon key={r.key} r={r} L={L} />)}</View> : null}
    </View>
  );
}

/** What the search finds: buyers, bookings, the lists and Setup. */
function SearchResults({ L, query }: { L: CrmLists; query: string }) {
  const b = useBrand();
  const card = useCardStyle();
  const { nav } = L;
  const { canAccessPage } = useAuth();
  const setupItems = CRM_REGISTERS.filter((r) => r.group === "Setup" && r.pages.some((p) => canAccessPage(p)));

  const needle = query.trim().toLowerCase();
  const matchingSetup = needle ? setupItems.filter((r) => `${r.label} ${r.about} ${r.group}`.toLowerCase().includes(needle)) : [];
  // The search also finds buyers and bookings (from their lists), from two letters on.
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

  return (
    <>
      {/* Buyers and bookings the search finds */}
      {found.map(({ reg, hits, loading }) => (
        <View key={reg.key} style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, paddingHorizontal: 4 }}>
            <Text style={{ flex: 1, fontSize: 17, fontFamily: fonts.heading.semibold, color: b.textPrimary, letterSpacing: -0.2 }}>{reg.label}</Text>
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textFaint }}>{loading ? "Searching…" : hits.length}</Text>
          </View>
          {hits.length ? (
            <View style={{ ...card, paddingVertical: 4, overflow: "hidden" }}>
              {hits.slice(0, FOUND).map((r, i) => {
                const t = reg.open?.(r);
                const target = canOpen(t) ? t : null;
                return (
                  <Tap key={reg.id(r)} disabled={!target} onPress={() => openItem(target)} accessibilityRole="button"
                    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 11,
                      borderTopWidth: i ? 1 : 0, borderTopColor: b.border, backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
                    <View style={{ width: 36, height: 36, borderRadius: 12, backgroundColor: b.accentSoft, alignItems: "center", justifyContent: "center" }}>
                      <reg.icon size={17} color={b.accent} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                      <Text numberOfLines={1} style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{reg.title(r) || "—"}</Text>
                      <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>{reg.sub(r)}</Text>
                    </View>
                    {reg.status?.(r) ? <Text numberOfLines={1} style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.textSecondary }}>{reg.status(r)}</Text> : null}
                  </Tap>
                );
              })}
              {hits.length > FOUND ? (
                <Tap onPress={() => nav.navigate("CrmRegister", { register: reg.key })} accessibilityRole="button"
                  style={({ pressed }) => ({ paddingVertical: 12, alignItems: "center", borderTopWidth: 1, borderTopColor: b.border, backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
                  <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.accent }}>{hits.length - FOUND} more — open {reg.label}</Text>
                </Tap>
              ) : null}
            </View>
          ) : null}
        </View>
      ))}
      {CRM_GROUPS.map((g) => <GroupCard key={g} title={g} items={shown.filter((r) => r.group === g)} L={L} rows />)}
      <GroupCard title="Setup & Configuration" items={matchingSetup} L={L} rows />
      {!shown.length && !found.length && !matchingSetup.length ? <Empty text={`Nothing matches "${query.trim()}".`} /> : null}
    </>
  );
}

/** The search box over the lists, buyers, bookings and Setup. `children` is the page under it while nothing is typed — Home. */
export function CrmSearch({ L, children }: { L: CrmLists; children: ReactNode }) {
  const [query, setQuery] = useState("");
  return (
    <>
      <SearchField value={query} onChangeText={setQuery} placeholder={SEARCH_HINT} onClear={query ? () => setQuery("") : undefined} />
      {query.trim() ? <SearchResults L={L} query={query} /> : children}
    </>
  );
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
  const searching = !!query.trim();

  // The group tabs: a tap goes to that card; scrolling moves the underline along.
  const groups = CRM_GROUPS.filter((g) => lists.some((r) => r.group === g));
  const [group, setGroup] = useState<string>("");
  const scroller = useRef<ScrollViewInstance>(null);
  const tops = useRef<Record<string, number>>({});
  const heldUntil = useRef(0);
  const goTo = (g: string) => {
    heldUntil.current = Date.now() + 700;
    setGroup(g);
    scroller.current?.scrollTo({ y: g === groups[0] ? 0 : Math.max(0, (tops.current[g] ?? 0) - 12), animated: true });
  };
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = e.nativeEvent.contentOffset.y;
    setSmall((s) => (s ? y > 8 : y > 48));
    if (Date.now() < heldUntil.current) return;
    setGroup(groups.filter((g) => (tops.current[g] ?? Infinity) <= y + 90).pop() ?? groups[0] ?? "");
  };

  // Where people are needed now: the lists with most waiting (an overdue one first), then what was sent back.
  const waiting = [
    ...lists.filter((r) => badges.has(r.key)).sort((x, y) => {
      const p = badges.get(x.key)!, q = badges.get(y.key)!;
      return Number(q.hot) - Number(p.hot) || q.n - p.n;
    }).slice(0, 3).map((r) => {
      const bd = badges.get(r.key)!;
      return { r, n: bd.n, tone: bd.hot ? "#FB7185" : domainTone(r.group, r.key) };
    }),
    ...(n0(sbQ.data?.count) ? [{ r: registerByKey("sent-back")!, n: n0(sbQ.data?.count), tone: "#FBBF24" }] : []),
  ];
  const section = setupSections.find((s) => s.title === setup);

  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingTop: insets.top + 8, borderBottomWidth: 1, borderBottomColor: b.border }}>
        <View style={{ width: "100%", maxWidth: 680, alignSelf: "center" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 16, height: 48 }}>
            {finding ? (
              <View style={{ flex: 1 }}><SearchField value={query} onChangeText={setQuery} placeholder={SEARCH_HINT} autoFocus onClear={() => { setQuery(""); setFinding(false); }} /></View>
            ) : (
              <>
                <PageTitle title="CRM" small={small} />
                <RoundKey icon={Search} label="Search" onPress={() => setFinding(true)} />
                {setupSections.length ? <RoundKey icon={SlidersHorizontal} label="CRM Setup" onPress={menus.setup} /> : null}
                <BellKey />
              </>
            )}
          </View>
          {searching || groups.length < 2 ? <View style={{ height: 10 }} /> : <Tabs tabs={groups.map((g) => ({ key: g, label: g }))} value={group || groups[0]} onChange={goTo} />}
        </View>
      </View>

      <ScrollView ref={scroller} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} scrollEventThrottle={32} onScroll={onScroll}
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingTop: 14, paddingBottom: TAB_BAR_CLEARANCE + (newKeys.length ? 64 : 0), gap: 14 }}
        refreshControl={<RefreshControl refreshing={busy} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard}
          onRefresh={async () => { setBusy(true); try { await L.refetch(); } finally { setBusy(false); } }} />}>
        {searching ? <SearchResults L={L} query={query} /> : (
          <>
            {waiting.length ? (
              <HeroSurface padding={0}>
                <View style={{ flexDirection: "row", paddingHorizontal: 6 }}>
                  {waiting.map(({ r, n, tone }) => (
                    <Tap key={r.key} onPress={() => L.open(r)} accessibilityRole="button" accessibilityLabel={`${r.label}, ${n} waiting`}
                      style={({ pressed }) => ({ flex: 1, alignItems: "center", gap: 2, paddingVertical: 15, paddingHorizontal: 3, opacity: pressed ? 0.6 : 1 })}>
                      <Text style={{ fontSize: 24, lineHeight: 30, fontFamily: fonts.heading.semibold, letterSpacing: -0.6, color: tone, fontVariant: ["tabular-nums"] }}>{n > 99 ? "99+" : n}</Text>
                      <Text style={{ fontSize: 11.5, lineHeight: 15, textAlign: "center", fontFamily: fonts.body.medium, color: ON_HERO.secondary }}>{r.label}</Text>
                    </Tap>
                  ))}
                </View>
              </HeroSurface>
            ) : null}

            {groups.map((g) => (
              <View key={g} onLayout={(e) => { tops.current[g] = e.nativeEvent.layout.y; }}>
                <GroupCard title={g} items={lists.filter((r) => r.group === g)} L={L} />
              </View>
            ))}

            {setupSections.length ? (
              <View style={{ ...card, paddingHorizontal: 15, paddingTop: 15, paddingBottom: 3 }}>
                <Text accessibilityRole="header" style={{ fontSize: 16, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: b.textPrimary }}>Setup & Configuration</Text>
                {setupSections.map((s, i) => {
                  const Icon = s.rows[0].icon;
                  return (
                    <Tap key={s.title} onPress={() => setSetup(s.title)} accessibilityRole="button" accessibilityLabel={`${s.title}, ${s.rows.length}`}
                      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 13, minHeight: 52, borderTopWidth: i ? 1 : 0, borderTopColor: b.border, opacity: pressed ? 0.6 : 1 })}>
                      <Icon size={19} color={b.textSecondary} />
                      <Text style={{ flex: 1, fontSize: 14.5, fontFamily: fonts.body.medium, color: b.textPrimary }}>{s.title}</Text>
                      <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>{s.rows.length}</Text>
                      <ChevronRight size={17} color={b.textFaint} />
                    </Tap>
                  );
                })}
              </View>
            ) : null}
            {!lists.length ? <Empty text="You don't have a right on any CRM page. Ask your admin for Menu Rights." /> : null}
          </>
        )}
      </ScrollView>

      {newKeys.length && !searching ? <FloatingKey label="New" small={small} onPress={() => setAdding(true)} bottom={Math.max(insets.bottom, 10) + 6 + 68 + 14} /> : null}
      <BottomSheet open={adding} title="New" onClose={() => setAdding(false)}>
        {newKeys.map((k) => <LinkRow key={k.label} icon={k.icon} title={k.label} onPress={() => { setAdding(false); k.onPress(); }} />)}
      </BottomSheet>
      <BottomSheet open={!!section} title={section?.title ?? ""} onClose={() => setSetup(null)}>
        {section?.rows.map((r) => <LinkRow key={r.key} icon={r.icon} title={r.label} sub={r.about} onPress={() => { setSetup(null); r.open(); }} />)}
      </BottomSheet>
    </View>
  );
}
