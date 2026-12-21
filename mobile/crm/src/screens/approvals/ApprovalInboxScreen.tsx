// Approval Inbox — native Apple iOS design:
//   - Unified CommonHeader with Search toggle, Filter sheet key, and "All pending" / "For your action" tabs
//   - 2-up iOS Reminders–style Smart Summary tiles + slim sort / expand-collapse bar
//   - Native iOS Inset Grouped cards per CRM module with solid 30×30 system-color icons, indented hairlines,
//     actionable stage badges, tabular amounts, and sleek native Filter by type sheet
import { useEffect, useMemo, useRef, useState } from "react";
import { KeyboardScrollView } from "@/components/KeyboardAvoid";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MainStackParamList } from "@/navigation/MainStack";
import {
  ArrowDownWideNarrow, ArrowUpWideNarrow, Check, ChevronDown, ChevronRight,
  ChevronsDownUp, ChevronsUpDown, ClipboardCheck, Clock, Inbox, ListFilter, Search,
} from "lucide-react-native";
import { CommonHeader, HeaderKey } from "@/navigation/TopHeader";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import { formatINR } from "@/utils/formatCurrency";
import { inboxParty, fetchInbox, type InboxItem } from "@/api/approvalInboxApi";
import {
  ActionKey, BottomSheet, Empty, ErrorText, SearchField,
  Tabs, Tap, fmtDate, joinDot, statusTone, useCardStyle,
} from "../crm/ui";
import {
  ALL_MODULES, CATEGORY_LABEL, CATEGORY_ORDER, DISPLAY_GROUP, MODULE_CONFIG,
  categoryOf, moduleOrderOf, type CategoryId,
} from "./approvalInboxConfig";
import { ApprovalInboxDetailModal } from "./ApprovalInboxDetailModal";

const HAIRLINE = StyleSheet.hairlineWidth || 1;
const statusText = (item: InboxItem) => (item._stage ? `${item.Status} · ${item._stage.label}` : item.Status);

/** Solid iOS rounded-square app icon color by CRM approval module (white glyph contrast in both light & dark). */
function iosModuleFill(mod: string): string {
  if (mod === "received-payment") return "#28A745";
  if (/cancellation|refund/.test(mod)) return "#FF3B30";
  if (/waiver|credit-note/.test(mod)) return "#FF9500";
  if (/agreement|sales-deed|transfer-deed|noc/.test(mod)) return "#AF52DE";
  if (/unit-change|ownership|resale/.test(mod)) return "#5856D6";
  if (mod === "crm-brokerage") return "#D97706";
  return "#007AFF";
}

function InboxRow({ item, onPress }: { item: InboxItem; onPress: () => void }) {
  const b = useBrand();
  const party = inboxParty(item);
  const st = statusText(item);
  const stColors = statusTone(b, item.Status || "Pending");
  const canAct = item._canAct !== false && item.Status === "Pending";
  const rowHighlight = b.isDark ? "rgba(255,255,255,0.08)" : "rgba(60,60,67,0.07)";

  const extra = item.RejectedBy
    ? `Rejected · ${item.RejectedBy}`
    : item.Status === "Pending" && item._canAct === false
      ? `Waiting · Level ${item._currentLevel}${item._totalLevels ? `/${item._totalLevels}` : ""}`
      : null;

  return (
    <View>
      <View style={{ height: HAIRLINE, backgroundColor: b.border, marginLeft: 56 }} />
      <Tap
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`${item.Reference || `#${item.RecordId}`}, ${party}, ${st}`}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingVertical: 12,
          paddingLeft: 56,
          paddingRight: 14,
          backgroundColor: pressed ? rowHighlight : "transparent",
        })}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
            <Text numberOfLines={1} style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 15, letterSpacing: -0.2, color: b.textPrimary }}>
              {item.Reference || `#${item.RecordId}`}
            </Text>
            {item.Amount != null ? (
              <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>
                {formatINR(item.Amount, { decimals: 0 })}
              </Text>
            ) : null}
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text numberOfLines={1} style={{ flex: 1, fontFamily: fonts.body.regular, fontSize: 13, color: b.textSecondary }}>
              {joinDot(party, fmtDate(item.RecordDate))}
            </Text>
            <View style={{ paddingHorizontal: 7.5, paddingVertical: 2, borderRadius: 999, backgroundColor: canAct ? stColors.bg : b.surfaceGlass }}>
              <Text numberOfLines={1} style={{ fontFamily: fonts.heading.semibold, fontSize: 11, color: canAct ? stColors.fg : b.textSecondary }}>
                {st}
              </Text>
            </View>
          </View>

          {extra ? (
            <Text numberOfLines={1} style={{ fontFamily: fonts.body.medium, fontSize: 12, color: item.RejectedBy ? b.danger : b.warning }}>
              {extra}
            </Text>
          ) : null}
        </View>
        <ChevronRight size={15} color={b.textFaint} />
      </Tap>
    </View>
  );
}

export default function ApprovalInboxScreen() {
  const b = useBrand();
  const card = useCardStyle();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();

  const [scopeTab, setScopeTab] = useState<"all" | "actionable">("all");
  const [activeModules, setActiveModules] = useState<string[]>([]);
  const [dateSort, setDateSort] = useState<"desc" | "asc">("desc");
  const [docSearch, setDocSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [filterOpen, setFilterOpen] = useState(false);
  const [selected, setSelected] = useState<InboxItem | null>(null);
  const [removedKeys, setRemovedKeys] = useState<Set<string>>(new Set());

  const { data: allItems = [], dataUpdatedAt, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ["approval-inbox"],
    queryFn: fetchInbox,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  const lastFetch = useRef(dataUpdatedAt);
  useEffect(() => {
    if (dataUpdatedAt !== lastFetch.current) {
      lastFetch.current = dataUpdatedAt;
      setRemovedKeys(new Set());
    }
  }, [dataUpdatedAt]);

  const baseItems = useMemo(() => {
    const q = docSearch.trim().toLowerCase();
    return (activeModules.length ? allItems.filter((i) => activeModules.includes(i.Module)) : allItems)
      .filter((i) => !removedKeys.has(`${i.Module}-${i.RecordId}`))
      .filter((i) => !q || (i.Reference ?? "").toLowerCase().includes(q) || inboxParty(i).toLowerCase().includes(q) || String(i.RecordId).includes(q));
  }, [allItems, activeModules, removedKeys, docSearch]);

  const actionableTotal = useMemo(
    () => allItems.filter((i) => !removedKeys.has(`${i.Module}-${i.RecordId}`) && i._canAct !== false && i.Status === "Pending").length,
    [allItems, removedKeys],
  );

  const items = useMemo(() => {
    return baseItems
      .filter((i) => (scopeTab === "actionable" ? i._canAct !== false && i.Status === "Pending" : true))
      .sort((a, z) => {
        const m = moduleOrderOf(a.Module) - moduleOrderOf(z.Module);
        if (m) return m;
        const da = a.RecordDate ? new Date(a.RecordDate).getTime() : 0;
        const dz = z.RecordDate ? new Date(z.RecordDate).getTime() : 0;
        return dateSort === "desc" ? dz - da : da - dz;
      });
  }, [baseItems, scopeTab, dateSort]);

  const grouped = useMemo(
    () =>
      CATEGORY_ORDER.map((cat) => {
        const byModule = new Map<string, InboxItem[]>();
        items
          .filter((i) => categoryOf(i.Module) === cat)
          .forEach((i) => {
            const key = DISPLAY_GROUP[i.Module] ?? i.Module;
            if (!byModule.has(key)) byModule.set(key, []);
            byModule.get(key)!.push(i);
          });
        return { cat, count: Array.from(byModule.values()).reduce((s, l) => s + l.length, 0), modules: Array.from(byModule.entries()) };
      }).filter((g) => g.count > 0),
    [items],
  );

  const allModuleKeys = useMemo(
    () => grouped.flatMap(({ cat, modules }) => modules.map(([mod]) => `${cat}:${mod}`)),
    [grouped],
  );

  const hasAutoExpanded = useRef(false);
  useEffect(() => {
    if (!isLoading && allModuleKeys.length > 0 && !hasAutoExpanded.current) {
      hasAutoExpanded.current = true;
      setExpanded(new Set(allModuleKeys));
    }
  }, [isLoading, allModuleKeys]);

  const countOf = (mod: string) => allItems.filter((i) => !removedKeys.has(`${i.Module}-${i.RecordId}`) && i.Module === mod).length;
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  const allExpanded = allModuleKeys.length > 0 && allModuleKeys.every((k) => expanded.has(k));
  const toggleAll = () => setExpanded(allExpanded ? new Set() : new Set(allModuleKeys));

  const filtering = activeModules.length > 0 || !!docSearch.trim();
  const actionableShowing = items.filter((i) => i._canAct !== false && i.Status === "Pending").length;
  const typesCount = new Set(items.map((i) => i.Module)).size;

  const handleActionDone = (recordId: string, module: string) => {
    setRemovedKeys((prev) => new Set(prev).add(`${module}-${recordId}`));
    queryClient.invalidateQueries({ queryKey: ["approval-inbox"] });
  };

  // Put active modules (count > 0) first in the filter sheet so users immediately see what needs attention.
  const filterCategories = useMemo(
    () =>
      CATEGORY_ORDER.map((cat) => {
        const mods = ALL_MODULES
          .filter((m) => categoryOf(m) === cat)
          .sort((a, z) => (countOf(z) > 0 ? 1 : 0) - (countOf(a) > 0 ? 1 : 0) || countOf(z) - countOf(a));
        return { cat, mods };
      }).filter((g) => g.mods.length > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allItems, removedKeys],
  );

  const tabs = [
    { key: "all", label: "All pending", count: allItems.length - removedKeys.size || undefined },
    { key: "actionable", label: "For your action", count: actionableTotal || undefined },
  ];

  const headerSub = isLoading
    ? "Checking queue…"
    : actionableTotal > 0
      ? `${actionableTotal} awaiting your decision`
      : allItems.length > 0
        ? `${allItems.length} pending at other levels`
        : "All caught up";

  const rowHighlight = b.isDark ? "rgba(255,255,255,0.08)" : "rgba(60,60,67,0.07)";

  return (
    <View style={{ flex: 1 }}>
      <CommonHeader
        title="Approval Inbox"
        subtitle={headerSub}
        onBack={() => nav.goBack()}
        rightActions={
          <>
            <HeaderKey
              icon={Search}
              label="Search"
              count={docSearch.trim() || searchOpen ? 1 : 0}
              onPress={() => {
                if (searchOpen) setDocSearch("");
                setSearchOpen(!searchOpen);
              }}
            />
            <HeaderKey icon={ListFilter} label="Filter by type" count={activeModules.length} onPress={() => setFilterOpen(true)} />
          </>
        }
        searchBar={
          searchOpen ? (
            <SearchField
              value={docSearch}
              onChangeText={setDocSearch}
              autoFocus
              placeholder="Search doc no. or party…"
              onClear={() => {
                setDocSearch("");
                setSearchOpen(false);
              }}
            />
          ) : undefined
        }
        tabsBar={<Tabs tabs={tabs} value={scopeTab} onChange={(k) => setScopeTab(k as "all" | "actionable")} />}
      />

      <KeyboardScrollView
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          width: "100%",
          maxWidth: 680,
          alignSelf: "center",
          paddingHorizontal: 16,
          paddingTop: 14,
          paddingBottom: insets.bottom + 36,
          gap: 16,
        }}
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !isLoading}
            onRefresh={() => {
              void refetch();
            }}
            tintColor={b.accent}
            colors={[b.accent]}
            progressBackgroundColor={b.surfaceCard}
          />
        }
      >
        {/* Apple Reminders–style 2-up Smart Cards */}
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Tap
            onPress={() => setScopeTab("actionable")}
            accessibilityRole="button"
            accessibilityLabel={`For your action, ${actionableShowing}`}
            style={({ pressed }) => ({
              ...card,
              flex: 1,
              borderRadius: 18,
              paddingHorizontal: 14,
              paddingVertical: 12,
              gap: 10,
              borderColor: scopeTab === "actionable" ? b.accentBorder : card.borderColor,
              opacity: pressed ? 0.8 : 1,
              transform: [{ scale: pressed ? 0.985 : 1 }],
            })}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: actionableTotal > 0 ? "#FF9500" : "#28A745", alignItems: "center", justifyContent: "center" }}>
                <Clock size={17} color="#FFFFFF" strokeWidth={2.2} />
              </View>
              <Text style={{ fontSize: 25, lineHeight: 30, fontFamily: fonts.heading.bold, letterSpacing: -0.6, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>
                {isLoading ? "—" : actionableShowing.toLocaleString("en-IN")}
              </Text>
            </View>
            <Text numberOfLines={1} style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, letterSpacing: -0.2, color: b.textPrimary }}>
              Actionable now
            </Text>
          </Tap>

          <Tap
            onPress={() => setScopeTab("all")}
            accessibilityRole="button"
            accessibilityLabel={`Showing ${items.length} across ${typesCount} types`}
            style={({ pressed }) => ({
              ...card,
              flex: 1,
              borderRadius: 18,
              paddingHorizontal: 14,
              paddingVertical: 12,
              gap: 10,
              borderColor: scopeTab === "all" && filtering ? b.accentBorder : card.borderColor,
              opacity: pressed ? 0.8 : 1,
              transform: [{ scale: pressed ? 0.985 : 1 }],
            })}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: "#007AFF", alignItems: "center", justifyContent: "center" }}>
                <Inbox size={17} color="#FFFFFF" strokeWidth={2.2} />
              </View>
              <Text style={{ fontSize: 25, lineHeight: 30, fontFamily: fonts.heading.bold, letterSpacing: -0.6, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>
                {isLoading ? "—" : items.length.toLocaleString("en-IN")}
              </Text>
            </View>
            <Text numberOfLines={1} style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, letterSpacing: -0.2, color: b.textPrimary }}>
              {`${typesCount} type${typesCount === 1 ? "" : "s"} ${filtering ? "matched" : "in queue"}`}
            </Text>
          </Tap>
        </View>

        {/* Compact sort & expand toolbar */}
        {!isLoading && items.length > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {activeModules.length > 0 ? (
                <Tap
                  onPress={() => setActiveModules([])}
                  hitSlop={6}
                  accessibilityRole="button"
                  style={({ pressed }) => ({
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 999,
                    backgroundColor: b.accentSoft,
                    borderWidth: 1,
                    borderColor: b.accentBorder,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.accent }}>
                    {activeModules.length === 1 ? MODULE_CONFIG[activeModules[0]]?.label : `${activeModules.length} types`} · Clear
                  </Text>
                </Tap>
              ) : null}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Tap
                onPress={() => setDateSort((s) => (s === "desc" ? "asc" : "desc"))}
                hitSlop={6}
                accessibilityRole="button"
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 999,
                  backgroundColor: b.surfaceCard,
                  borderWidth: 1,
                  borderColor: b.border,
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                {dateSort === "desc" ? <ArrowDownWideNarrow size={13} color={b.textSecondary} /> : <ArrowUpWideNarrow size={13} color={b.textSecondary} />}
                <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textPrimary }}>
                  {dateSort === "desc" ? "Newest" : "Oldest"}
                </Text>
              </Tap>
              {allModuleKeys.length > 1 ? (
                <Tap
                  onPress={toggleAll}
                  hitSlop={6}
                  accessibilityRole="button"
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 999,
                    backgroundColor: b.surfaceCard,
                    borderWidth: 1,
                    borderColor: b.border,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  {allExpanded ? <ChevronsDownUp size={13} color={b.textSecondary} /> : <ChevronsUpDown size={13} color={b.textSecondary} />}
                  <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textPrimary }}>
                    {allExpanded ? "Collapse" : "Expand"}
                  </Text>
                </Tap>
              ) : null}
            </View>
          </View>
        ) : null}

        {isLoading ? (
          <View accessibilityLabel="Loading approvals" style={{ gap: 12 }}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={{ ...card, borderRadius: 16, padding: 14, gap: 12 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                  <View style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: b.surfaceGlass }} />
                  <View style={{ flex: 1, height: 15, width: "50%", borderRadius: 7, backgroundColor: b.surfaceGlass }} />
                </View>
                <View style={{ height: 12, width: "75%", marginLeft: 42, borderRadius: 6, backgroundColor: b.surfaceGlass }} />
              </View>
            ))}
          </View>
        ) : isError ? (
          <View style={{ gap: 12 }}>
            <ErrorText error={error || "Could not load the inbox."} />
            <ActionKey label="Retry" outline onPress={() => { void refetch(); }} />
          </View>
        ) : items.length === 0 ? (
          <View style={{ ...card, borderRadius: 20, alignItems: "center", gap: 10, paddingVertical: 36, paddingHorizontal: 24 }}>
            <View style={{ width: 54, height: 54, borderRadius: 27, backgroundColor: b.surfaceGlass, alignItems: "center", justifyContent: "center" }}>
              <ClipboardCheck size={24} color={b.textSecondary} />
            </View>
            <Text style={{ fontSize: 16.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, textAlign: "center" }}>
              {docSearch.trim()
                ? `No match for "${docSearch.trim()}"`
                : activeModules.length
                  ? "No items for chosen types"
                  : scopeTab === "actionable"
                    ? "Nothing waiting for your action"
                    : "All clear"}
            </Text>
            <Empty
              text={
                docSearch.trim()
                  ? "Clear search to see the full approval queue."
                  : activeModules.length
                    ? "Clear the type filter to see all CRM approvals."
                    : scopeTab === "actionable" && allItems.length > 0
                      ? "Switch to All pending to check items at other approval levels."
                      : "No CRM records are awaiting approval right now."
              }
            />
            {filtering ? (
              <Tap
                onPress={() => {
                  setDocSearch("");
                  setSearchOpen(false);
                  setActiveModules([]);
                }}
                style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, backgroundColor: b.accentSoft }}
              >
                <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.accent }}>Reset filters</Text>
              </Tap>
            ) : null}
          </View>
        ) : (
          <View style={{ gap: 16 }}>
            {grouped.map(({ cat, count, modules }) => (
              <View key={cat} style={{ gap: 8 }}>
                {grouped.length > 1 ? (
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14 }}>
                    <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary, letterSpacing: 0.45, textTransform: "uppercase" }}>
                      {CATEGORY_LABEL[cat as CategoryId]}
                    </Text>
                    <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textFaint, fontVariant: ["tabular-nums"] }}>{count}</Text>
                  </View>
                ) : null}

                {modules.map(([mod, modItems]) => {
                  const key = `${cat}:${mod}`;
                  const isOpen = expanded.has(key) || !!docSearch.trim();
                  const cfg = MODULE_CONFIG[mod];
                  const Icon = cfg?.icon ?? ClipboardCheck;
                  const fill = iosModuleFill(mod);
                  const actionableMod = modItems.filter((i) => i._canAct !== false && i.Status === "Pending").length;

                  return (
                    <View key={key} style={{ ...card, borderRadius: 16, overflow: "hidden" }}>
                      <Tap
                        onPress={() => toggle(key)}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: isOpen }}
                        style={({ pressed }) => ({
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 12,
                          minHeight: 54,
                          paddingHorizontal: 14,
                          paddingVertical: 10,
                          backgroundColor: pressed ? rowHighlight : "transparent",
                        })}
                      >
                        <View style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: fill, alignItems: "center", justifyContent: "center" }}>
                          <Icon size={16} color="#FFFFFF" />
                        </View>
                        <Text numberOfLines={1} style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 15.5, letterSpacing: -0.25, color: b.textPrimary }}>
                          {cfg?.label ?? modItems[0]?.ModuleLabel ?? mod}
                        </Text>
                        <View style={{
                          minWidth: 24,
                          height: 22,
                          borderRadius: 11,
                          paddingHorizontal: 8,
                          backgroundColor: actionableMod > 0 ? b.warningSoft : b.surfaceGlass,
                          alignItems: "center",
                          justifyContent: "center",
                        }}>
                          <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 12, color: actionableMod > 0 ? b.warning : b.textSecondary, fontVariant: ["tabular-nums"] }}>
                            {modItems.length}
                          </Text>
                        </View>
                        {isOpen ? <ChevronDown size={16} color={b.textSecondary} /> : <ChevronRight size={16} color={b.textFaint} />}
                      </Tap>

                      {isOpen
                        ? modItems.map((item) => (
                            <InboxRow key={`${item.Module}-${item.RecordId}`} item={item} onPress={() => setSelected(item)} />
                          ))
                        : null}
                    </View>
                  );
                })}
              </View>
            ))}
          </View>
        )}
      </KeyboardScrollView>

      {/* Native Apple iOS Inset Grouped Filter Sheet */}
      <BottomSheet open={filterOpen} title="Filter by type" onClose={() => setFilterOpen(false)}>
        <View style={{ gap: 16 }}>
          {filterCategories.map(({ cat, mods }) => (
            <View key={cat} style={{ gap: 6 }}>
              {filterCategories.length > 1 ? (
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary, letterSpacing: 0.45, textTransform: "uppercase", paddingHorizontal: 14 }}>
                  {CATEGORY_LABEL[cat]}
                </Text>
              ) : null}
              <View style={{ ...card, borderRadius: 16, overflow: "hidden" }}>
                {mods.map((m, idx) => {
                  const n = countOf(m);
                  const on = activeModules.includes(m);
                  const cfg = MODULE_CONFIG[m];
                  const Icon = cfg.icon;
                  const last = idx === mods.length - 1;
                  return (
                    <View key={m}>
                      <Tap
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: on }}
                        accessibilityLabel={cfg.label}
                        onPress={() => setActiveModules((prev) => (on ? prev.filter((x) => x !== m) : [...prev, m]))}
                        style={({ pressed }) => ({
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 12,
                          minHeight: 50,
                          paddingHorizontal: 14,
                          paddingVertical: 9,
                          backgroundColor: pressed ? rowHighlight : "transparent",
                        })}
                      >
                        <View style={{ width: 28, height: 28, borderRadius: 7, backgroundColor: iosModuleFill(m), alignItems: "center", justifyContent: "center" }}>
                          <Icon size={14} color="#FFFFFF" />
                        </View>
                        <Text numberOfLines={1} style={{ flex: 1, fontSize: 15, fontFamily: on ? fonts.heading.semibold : fonts.body.regular, color: b.textPrimary }}>
                          {cfg.label}
                        </Text>
                        {n > 0 ? (
                          <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>
                            {n}
                          </Text>
                        ) : null}
                        <View style={{
                          width: 22,
                          height: 22,
                          borderRadius: 11,
                          alignItems: "center",
                          justifyContent: "center",
                          backgroundColor: on ? b.accent : "transparent",
                          borderWidth: on ? 0 : 1.5,
                          borderColor: b.border,
                        }}>
                          {on ? <Check size={13} color="#FFFFFF" strokeWidth={2.5} /> : null}
                        </View>
                      </Tap>
                      {!last ? <View style={{ height: HAIRLINE, backgroundColor: b.border, marginLeft: 54 }} /> : null}
                    </View>
                  );
                })}
              </View>
            </View>
          ))}

          <View style={{ flexDirection: "row", gap: 10 }}>
            <ActionKey label="Clear" outline tone={b.textSecondary} onPress={() => setActiveModules([])} />
            <ActionKey label="Done" onPress={() => setFilterOpen(false)} />
          </View>
        </View>
      </BottomSheet>

      <ApprovalInboxDetailModal
        item={selected}
        onClose={() => setSelected(null)}
        onActionDone={handleActionDone}
        onOpenBooking={(bookingId, title) => {
          setSelected(null);
          nav.navigate("CrmBooking", { bookingId, title });
        }}
      />
    </View>
  );
}
