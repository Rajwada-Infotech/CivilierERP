// Approval Inbox — every CRM record waiting on this approver, grouped by category and module, in the private-banking
// layout (custom header with shrinking PageTitle, search & filter RoundKeys, HeroSurface summary, flat module sections
// with tinted icon chips, hairline rows, and a slide-up BottomSheet type filter).
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MainStackParamList } from "@/navigation/MainStack";
import { ArrowDownWideNarrow, ArrowUpWideNarrow, Check, ChevronDown, ChevronLeft, ChevronRight, ClipboardCheck, RefreshCw, Search, SlidersHorizontal } from "lucide-react-native";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import { formatINR } from "@/utils/formatCurrency";
import { fetchInbox, type InboxItem } from "@/api/approvalInboxApi";
import { ActionKey, BottomSheet, Empty, ErrorText, HeroSurface, ON_HERO, PageTitle, RoundKey, SearchField, Tap, fmtDate, joinDot, statusTone } from "../crm/ui";
import { ALL_MODULES, CATEGORY_LABEL, CATEGORY_ORDER, DISPLAY_GROUP, MODULE_CONFIG, categoryOf, moduleOrderOf, type CategoryId } from "./approvalInboxConfig";
import { ApprovalInboxDetailModal } from "./ApprovalInboxDetailModal";

const statusText = (item: InboxItem) => (item._stage ? `${item.Status} · ${item._stage.label}` : item.Status);

function InboxRow({ item, onPress, last }: { item: InboxItem; onPress: () => void; last?: boolean }) {
  const b = useBrand();
  const party = item.SupplierName || item.ContractorName || item.CreatedBy || "—";
  const activity = item.Module === "civilworkdpr-approval" ? item.ActivityName?.trim() || null : null;
  const transfer = item.Module === "goods-receipt" && item.SourceTransferDocNo;
  const st = statusText(item);
  const stTone = statusTone(b, item.Status || "Pending").fg;
  const sub = transfer
    ? `Transfer ${item.SourceTransferDocNo}${item.FromGodownName && item.ToGodownName ? ` · ${item.FromGodownName} → ${item.ToGodownName}` : ""}`
    : party;
  const extra = item.RejectedBy
    ? `Rejected · ${item.RejectedBy}`
    : item.Status === "Pending" && item._canAct === false
      ? `Waiting · level ${item._currentLevel}${item._totalLevels ? `/${item._totalLevels}` : ""}`
      : null;

  return (
    <Tap
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => ({
        paddingVertical: 12,
        paddingLeft: 48,
        gap: 3,
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: b.border,
        opacity: pressed ? 0.65 : 1,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
        <Text numberOfLines={1} style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 14.5, color: b.textPrimary }}>
          {item.Reference || `#${item.RecordId}`}
        </Text>
        {item.Amount != null ? (
          <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 14.5, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>
            {formatINR(item.Amount, { decimals: 0 })}
          </Text>
        ) : activity ? (
          <Text numberOfLines={1} style={{ maxWidth: "45%", fontFamily: fonts.body.medium, fontSize: 12.5, color: b.textPrimary }}>
            {activity}
          </Text>
        ) : null}
      </View>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
        <Text numberOfLines={2} style={{ flex: 1, fontFamily: fonts.body.regular, fontSize: 13, color: b.textSecondary }}>
          {joinDot(sub, fmtDate(item.RecordDate))}
        </Text>
        <Text numberOfLines={1} style={{ fontFamily: fonts.body.medium, fontSize: 12, color: stTone }}>
          {st}
        </Text>
      </View>
      {extra ? (
        <Text numberOfLines={1} style={{ fontFamily: fonts.body.regular, fontSize: 12, color: item.RejectedBy ? b.danger : b.warning }}>
          {extra}
        </Text>
      ) : null}
    </Tap>
  );
}

export default function ApprovalInboxScreen() {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const [activeModules, setActiveModules] = useState<string[]>([]);
  const [dateSort, setDateSort] = useState<"desc" | "asc">("desc");
  const [docSearch, setDocSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [small, setSmall] = useState(false);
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

  const items = useMemo(() => {
    const q = docSearch.trim().toLowerCase();
    return (activeModules.length ? allItems.filter((i) => activeModules.includes(i.Module)) : allItems)
      .filter((i) => !removedKeys.has(`${i.Module}-${i.RecordId}`))
      .filter((i) => !q || (i.Reference ?? "").toLowerCase().includes(q) || String(i.RecordId).includes(q))
      .sort((a, bItem) => {
        const m = moduleOrderOf(a.Module) - moduleOrderOf(bItem.Module);
        if (m) return m;
        const da = a.RecordDate ? new Date(a.RecordDate).getTime() : 0;
        const db = bItem.RecordDate ? new Date(bItem.RecordDate).getTime() : 0;
        return dateSort === "desc" ? db - da : da - db;
      });
  }, [allItems, activeModules, removedKeys, docSearch, dateSort]);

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

  const hasAutoExpanded = useRef(false);
  useEffect(() => {
    if (!isLoading && grouped.length > 0 && !hasAutoExpanded.current) {
      hasAutoExpanded.current = true;
      setExpanded((prev) => {
        const next = new Set(prev);
        grouped.forEach(({ cat, modules }) => {
          if (cat === "sales") modules.forEach(([mod]) => next.add(`${cat}:${mod}`));
        });
        return next;
      });
    }
  }, [isLoading, grouped]);

  const countOf = (mod: string) => allItems.filter((i) => i.Module === mod).length;
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  const filtering = activeModules.length > 0 || !!docSearch.trim();
  const actionableCount = items.filter((i) => i._canAct !== false).length;
  const typesCount = new Set(allItems.map((i) => i.Module)).size;

  const handleActionDone = (recordId: string, module: string) => {
    setRemovedKeys((prev) => new Set(prev).add(`${module}-${recordId}`));
    queryClient.invalidateQueries({ queryKey: ["approval-inbox"] });
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingTop: insets.top + 8, borderBottomWidth: 1, borderBottomColor: b.border }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingBottom: 10, minHeight: 50 }}>
          <RoundKey icon={ChevronLeft} label="Back" onPress={() => nav.goBack()} />
          <PageTitle title="Approval Inbox" small={small} />
          <RoundKey icon={Search} label="Search" count={docSearch.trim() ? 1 : 0} onPress={() => { if (searchOpen) setDocSearch(""); setSearchOpen(!searchOpen); }} />
          <RoundKey icon={SlidersHorizontal} label="Filter by type" count={activeModules.length} onPress={() => setFilterOpen(true)} />
          <RoundKey icon={RefreshCw} label="Refresh" onPress={() => { void refetch(); }} />
        </View>
        {searchOpen ? (
          <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
            <SearchField value={docSearch} onChangeText={setDocSearch} autoFocus placeholder="Search document no. (e.g. BKG-2026…)"
              onClear={() => { setDocSearch(""); setSearchOpen(false); }} />
          </View>
        ) : null}
      </View>

      <ScrollView
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={32}
        onScroll={(e) => { const y = e.nativeEvent.contentOffset.y; setSmall((s) => (s ? y > 8 : y > 48)); }}
        contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 16, paddingBottom: insets.bottom + 36, gap: 20 }}
        refreshControl={<RefreshControl refreshing={isFetching && !isLoading} onRefresh={() => { void refetch(); }} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard} />}
      >
        <HeroSurface padding={18}>
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: ON_HERO.secondary }}>
            {filtering ? "Matching approvals" : "Waiting on approval"}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10, marginTop: 2 }}>
            <Text style={{ fontSize: 32, lineHeight: 38, fontFamily: fonts.heading.semibold, letterSpacing: -1, color: ON_HERO.primary, fontVariant: ["tabular-nums"] }}>
              {isLoading ? "…" : items.length.toLocaleString("en-IN")}
            </Text>
            <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: ON_HERO.secondary }}>
              {isLoading ? "" : `${filtering ? `of ${allItems.length} ` : ""}across ${typesCount} type${typesCount === 1 ? "" : "s"}`}
            </Text>
          </View>
          {activeModules.length ? (
            <Text style={{ fontSize: 12.5, lineHeight: 17, fontFamily: fonts.body.medium, color: ON_HERO.secondary, marginTop: 4 }}>
              {activeModules.map((m) => MODULE_CONFIG[m]?.label ?? m).join(", ")}
            </Text>
          ) : null}
          {!isLoading ? (
            <View style={{ flexDirection: "row", gap: 16, marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: ON_HERO.glass }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: ON_HERO.secondary }}>Actionable now</Text>
                <Text style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, color: ON_HERO.primary, fontVariant: ["tabular-nums"] }}>{actionableCount}</Text>
              </View>
              <Tap onPress={() => setDateSort((s) => (s === "desc" ? "asc" : "desc"))} accessibilityRole="button" accessibilityLabel={`Sort order, ${dateSort === "desc" ? "Newest first" : "Oldest first"}`} hitSlop={8}
                style={({ pressed }) => ({ flex: 1, gap: 2, opacity: pressed ? 0.6 : 1 })}>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: ON_HERO.secondary }}>Sort order</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: ON_HERO.primary }}>{dateSort === "desc" ? "Newest first" : "Oldest first"}</Text>
                  {dateSort === "desc" ? <ArrowDownWideNarrow size={15} color={ON_HERO.primary} /> : <ArrowUpWideNarrow size={15} color={ON_HERO.primary} />}
                </View>
              </Tap>
            </View>
          ) : null}
        </HeroSurface>

        {isLoading ? (
          <ActivityIndicator color={b.accent} style={{ paddingVertical: 32 }} />
        ) : isError ? (
          <View style={{ gap: 12 }}>
            <ErrorText error={error || "Could not load the inbox."} />
            <ActionKey label="Retry" outline onPress={() => { void refetch(); }} />
          </View>
        ) : items.length === 0 ? (
          <View style={{ alignItems: "center", gap: 12, paddingTop: 32, paddingHorizontal: 20 }}>
            <View style={{ width: 60, height: 60, borderRadius: 30, backgroundColor: b.surfaceCard, alignItems: "center", justifyContent: "center" }}>
              <ClipboardCheck size={24} color={b.textSecondary} />
            </View>
            <Text style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary, textAlign: "center" }}>
              {docSearch.trim() ? `No document matches "${docSearch.trim()}"` : activeModules.length ? "No pending items for chosen types" : "All clear"}
            </Text>
            <Empty text={docSearch.trim() ? "Clear the search to see the full inbox." : activeModules.length ? "Clear the filter to see the full inbox." : "No records are awaiting approval right now."} />
          </View>
        ) : (
          <View style={{ gap: 18 }}>
            {grouped.map(({ cat, count, modules }) => (
              <View key={cat} style={{ gap: 4 }}>
                {grouped.length > 1 ? (
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingBottom: 4 }}>
                    <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.textSecondary, letterSpacing: 0.6, textTransform: "uppercase" }}>
                      {CATEGORY_LABEL[cat as CategoryId]}
                    </Text>
                    <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>{count}</Text>
                  </View>
                ) : null}
                {modules.map(([mod, modItems]) => {
                  const key = `${cat}:${mod}`;
                  const isOpen = expanded.has(key) || !!docSearch.trim();
                  const cfg = MODULE_CONFIG[mod];
                  const Icon = cfg?.icon ?? ClipboardCheck;
                  return (
                    <View key={key} style={{ borderBottomWidth: 1, borderBottomColor: b.border }}>
                      <Tap
                        onPress={() => toggle(key)}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: isOpen }}
                        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, opacity: pressed ? 0.65 : 1 })}
                      >
                        <View style={{ width: 36, height: 36, borderRadius: 11, backgroundColor: b.accentSoft, alignItems: "center", justifyContent: "center" }}>
                          <Icon size={17} color={b.accent} />
                        </View>
                        <Text numberOfLines={1} style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 15, color: b.textPrimary }}>
                          {cfg?.label ?? modItems[0]?.ModuleLabel ?? mod}
                        </Text>
                        <View style={{ borderRadius: 999, backgroundColor: b.surfaceGlass, paddingHorizontal: 9, paddingVertical: 3 }}>
                          <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 12, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>{modItems.length}</Text>
                        </View>
                        {isOpen ? <ChevronDown size={17} color={b.textSecondary} /> : <ChevronRight size={17} color={b.textFaint} />}
                      </Tap>
                      {isOpen ? modItems.map((item, idx) => (
                        <InboxRow key={`${item.Module}-${item.RecordId}`} item={item} last={idx === modItems.length - 1} onPress={() => setSelected(item)} />
                      )) : null}
                    </View>
                  );
                })}
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      <BottomSheet open={filterOpen} title="Filter by type" onClose={() => setFilterOpen(false)}>
        <View style={{ gap: 14 }}>
          {CATEGORY_ORDER.map((cat) => {
            const mods = ALL_MODULES.filter((m) => categoryOf(m) === cat);
            if (!mods.length) return null;
            return (
              <View key={cat} style={{ gap: 2 }}>
                <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.textSecondary, letterSpacing: 0.5, textTransform: "uppercase", paddingVertical: 6 }}>
                  {CATEGORY_LABEL[cat]}
                </Text>
                {mods.map((m) => {
                  const n = countOf(m);
                  const on = activeModules.includes(m);
                  return (
                    <Tap key={m} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={MODULE_CONFIG[m].label} onPress={() => setActiveModules((prev) => (on ? prev.filter((x) => x !== m) : [...prev, m]))}
                      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: b.border, opacity: pressed ? 0.65 : 1 })}>
                      <View style={{ width: 22, height: 22, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: on ? b.accent : b.surfaceGlass }}>
                        {on ? <Check size={13} color="#fff" /> : null}
                      </View>
                      <Text style={{ flex: 1, fontSize: 14.5, fontFamily: on ? fonts.heading.semibold : fonts.body.regular, color: b.textPrimary }}>{MODULE_CONFIG[m].label}</Text>
                      {n > 0 ? <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>{n}</Text> : null}
                    </Tap>
                  );
                })}
              </View>
            );
          })}
          <View style={{ flexDirection: "row", gap: 10, marginTop: 6 }}>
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
