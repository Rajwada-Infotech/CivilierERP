// Home — like a payment app's: who and which project, the search, what to start, the daily pages with how many need
// attention in each (crmDashboard.js alerts), then the CRM dashboard's figures (CrmDashboardScreen.tsx): the collection,
// this month, the seven-day lookahead, the pipeline and collection per project. Every other list is on the CRM tab
// ("See all").
import { useState } from "react";
import { Text, View } from "react-native";
import { ChevronDown, Inbox, LayoutGrid, RefreshCw, X, type LucideIcon } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { OptionPickerModal } from "@/components/OptionPicker";
import { CommonHeader, HeaderKey, useApprovalsWaiting } from "@/navigation/TopHeader";
import { navigate, openTab } from "@/navigation/navigationRef";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { formatCompactINR } from "@/utils/formatCurrency";
import { CollectionPerProject, Pipeline, ThisMonth, WeekAhead, collectionOf, useCrmDashboard } from "@/screens/crm/CrmDashboardScreen";
import { CrmSearch, useCrmLists, useNewKeys } from "@/screens/crm/CrmHubScreen";
import { registerByKey, useHasCrm } from "@/screens/crm/crmRegisters";
import { Empty, ErrorText, MONEY_TONE, MoneyHero, Page, Tap, domainTone, useCardStyle } from "@/screens/crm/ui";

const n0 = (v: unknown) => Number(v) || 0;
const short = (v: unknown) => `₹${formatCompactINR(v, 2)}`;
const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; };
const ALL = "all";
/** The daily pages, in order ("approvals" is the Approval Inbox). */
const DAILY = ["demands", "welcome-calls", "agreements", "approvals", "customers", "money-receipts", "unit-matrix"];
/** Two rows of four, the last place kept for "See all". */
const PLACES = DAILY.length;
/** White figures stay readable on it in light and dark. */
const COUNT_RED = "#FF3B30";

interface Shortcut { key: string; label: string; icon: LucideIcon; count?: number; tone?: string; onPress: () => void }

/** A row or two of sober Apple HIG squircle keys, four across, aligned cleanly to the page grid. */
function Shortcuts({ items, solid }: { items: Shortcut[]; solid?: boolean }) {
  const b = useBrand();
  const card = useCardStyle();
  const squircle = { width: solid ? 50 : 52, height: solid ? 50 : 52, borderRadius: 16, alignItems: "center", justifyContent: "center" } as const;
  if (!items.length) return null;
  const grid = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 16 }}>
      {items.map((s) => {
        const c = s.tone || b.accent;
        return (
          <Tap key={s.key} onPress={s.onPress} accessibilityRole="button" accessibilityLabel={s.count ? `${s.label}, ${s.count} need attention` : s.label}
            style={({ pressed }) => ({ width: "25%", alignItems: "center", gap: 7, paddingHorizontal: 4, opacity: pressed ? 0.72 : 1, transform: [{ scale: pressed ? 0.96 : 1 }] })}>
            <View>
              {solid ? (
                <View style={{
                  ...squircle,
                  backgroundColor: b.isDark ? "#2C2C2E" : "#F2F2F7",
                  borderWidth: 1,
                  borderColor: b.border,
                }}>
                  <s.icon size={22} color={b.textPrimary} strokeWidth={1.9} />
                </View>
              ) : (
                <View style={{
                  ...squircle,
                  backgroundColor: b.surfaceCard,
                  borderWidth: 1,
                  borderColor: b.border,
                }}>
                  <s.icon size={21} color={s.tone ? c : b.textPrimary} strokeWidth={1.85} />
                </View>
              )}
              {s.count ? (
                <View style={{ position: "absolute", top: -5, right: -6, minWidth: 21, height: 21, borderRadius: 11, paddingHorizontal: 5, backgroundColor: COUNT_RED,
                  borderWidth: 2, borderColor: b.surface, alignItems: "center", justifyContent: "center" }}>
                  <Text style={{ color: "#fff", fontSize: 10.5, lineHeight: 13, fontFamily: fonts.heading.semibold, fontVariant: ["tabular-nums"] }}>{s.count > 99 ? "99+" : s.count}</Text>
                </View>
              ) : null}
            </View>
            <Text numberOfLines={2} style={{ textAlign: "center", fontSize: 11.5, lineHeight: 14.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{s.label}</Text>
          </Tap>
        );
      })}
    </View>
  );
  if (!solid) return <View style={{ paddingVertical: 2 }}>{grid}</View>;
  return (
    <View style={[card, { paddingVertical: 14, paddingHorizontal: 6 }]}>
      {grid}
    </View>
  );
}

/** The collection: outstanding, how much of what fell due is paid, then due / paid / with Finance. */
function MoneyCard({ d }: { d: any }) {
  if (!d) return <MoneyHero label="Outstanding" />;
  const { due, paid, withFinance, outstanding, pct } = collectionOf(d);
  return (
    <MoneyHero label="Outstanding" value={short(outstanding)} note={`${Math.round(pct)}% collected`} left={outstanding} parts={[
      { label: "Due", value: short(due), share: 0 },
      { label: "Paid", value: short(paid), share: paid, tone: MONEY_TONE.received },
      { label: "With Finance", value: short(withFinance), share: withFinance, tone: MONEY_TONE.held },
    ]} />
  );
}

export default function HomeScreen() {
  const b = useBrand();
  const { currentUser, canAccessPage } = useAuth();
  const sees = canAccessPage("crm-dashboard");
  const hasCrm = useHasCrm();
  const [projectId, setProjectId] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const projects: { Id: number; Name: string }[] = useCrmDashboard(null, sees).data?.projects ?? [];
  const L = useCrmLists(projectId);
  const waiting = useApprovalsWaiting();
  const newKeys = useNewKeys();
  const name = currentUser?.name || "";
  const [refreshing, setRefreshing] = useState(false);

  // The daily pages the person has a right on; a list that needs attention takes the place of one that doesn't, and a
  // free place goes to the next list. When more than fit need attention, all of them show.
  const listed = (key: string, count = L.badges.get(key)?.n): Shortcut[] => {
    const r = L.all.find((x) => x.key === key);
    return r ? [{ key, label: r.label, icon: r.icon, count, tone: domainTone(r.group, r.key), onPress: () => L.open(r) }] : [];
  };
  const usual = DAILY.flatMap((key): Shortcut[] => key !== "approvals" ? listed(key)
    : canAccessPage("approval-inbox") ? [{ key, label: "Approval Inbox", icon: Inbox, count: waiting, tone: domainTone(undefined, "approvals"), onPress: () => navigate("Approvals") }] : []);
  const sentBack = registerByKey("sent-back")!;
  const sentBackCount = projectId == null ? n0(L.sbQ.data?.count) : (L.sbQ.data?.rows ?? []).filter((r) => Number(r.ProjectId) === projectId).length;
  const urgent: Shortcut[] = [
    ...L.all.filter((r) => !DAILY.includes(r.key) && L.badges.has(r.key)).flatMap((r) => listed(r.key)),
    ...(sentBackCount ? [{ key: sentBack.key, label: sentBack.label, icon: sentBack.icon, count: sentBackCount, tone: domainTone(undefined, "sent-back"), onPress: () => L.open(sentBack) }] : []),
  ];
  const daily = [...usual];
  while (daily.length + urgent.length > PLACES) {
    const i = daily.map((s) => !s.count && s.key !== "approvals").lastIndexOf(true);
    if (i < 0) break;
    daily.splice(i, 1);
  }
  daily.push(...urgent);
  for (const r of L.all) if (daily.length < PLACES && !daily.some((s) => s.key === r.key) && r.key !== "bookings") daily.push(...listed(r.key));
  if (hasCrm) daily.push({ key: "all", label: "See all", icon: LayoutGrid, onPress: () => openTab("CRM") });

  const project = projects.find((p) => p.Id === projectId)?.Name ?? "All projects";
  const projectPicker = projects.length > 1 ? (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Tap onPress={() => setPicking(true)} accessibilityRole="button" accessibilityLabel={`Project: ${project}`}
        style={({ pressed }) => ({
          flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 2.5, borderRadius: 999,
          backgroundColor: projectId != null ? b.accentSoft : b.surfaceGlass,
          borderWidth: 1, borderColor: projectId != null ? b.accentBorder : b.border,
          opacity: pressed ? 0.65 : 1, maxWidth: "100%",
        })}>
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, fontFamily: projectId != null ? fonts.heading.semibold : fonts.body.medium, color: projectId != null ? b.accent : b.textSecondary }}>{project}</Text>
        <ChevronDown size={12} color={projectId != null ? b.accent : b.textSecondary} />
      </Tap>
      {projectId != null ? (
        <Tap onPress={() => setProjectId(null)} hitSlop={6} accessibilityRole="button" accessibilityLabel="Clear project filter"
          style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: b.surfaceGlass, alignItems: "center", justifyContent: "center" }}>
          <X size={12} color={b.textSecondary} />
        </Tap>
      ) : null}
    </View>
  ) : undefined;

  return (
    <View style={{ flex: 1 }}>
      <CommonHeader
        showBack={false}
        title={`${greeting()}${name ? `, ${name.split(" ")[0]}` : ""}`}
        subtitle={projectPicker}
        rightActions={
          <HeaderKey icon={RefreshCw} label="Refresh" onPress={async () => {
            if (refreshing) return;
            setRefreshing(true);
            try { await L.refetch(); } finally { setRefreshing(false); }
          }} />
        }
      />

      <View style={{ flex: 1 }}>
        <Page tab gap={16} onRefresh={L.refetch}>
          {hasCrm ? (
            <CrmSearch L={L}>
              <Shortcuts solid items={newKeys.slice(0, 4).map((k) => ({ ...k, key: k.page }))} />
              <Shortcuts items={daily} />
              {!sees ? null : L.q.error ? <ErrorText error={L.q.error} />
                : <MoneyCard d={L.d} />}
              {sees && L.d ? (
                <View>
                  <ThisMonth d={L.d} />
                  <WeekAhead d={L.d} />
                  <Pipeline d={L.d} />
                  {projectId == null ? <CollectionPerProject d={L.d} onPickProject={(name) => {
                    const hit = projects.find((p) => p.Name === name);
                    if (hit) setProjectId(hit.Id);
                  }} /> : null}
                </View>
              ) : null}
            </CrmSearch>
          ) : (
            <>
              <Shortcuts items={daily} />
              <Empty text="You don't have a right on any CRM page. Ask your admin for Menu Rights." />
            </>
          )}
        </Page>
      </View>

      <OptionPickerModal visible={picking} title="Project" searchable={projects.length > 8}
        options={[{ key: ALL, label: "All projects" }, ...projects.map((p) => ({ key: String(p.Id), label: p.Name }))]}
        selectedKey={projectId == null ? ALL : String(projectId)} onClose={() => setPicking(false)}
        onSelect={(key) => { setProjectId(key === ALL ? null : Number(key)); setPicking(false); }} />
    </View>
  );
}
