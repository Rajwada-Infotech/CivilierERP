// Maintenance Bills — All/Active/Cancelled filter tabs. Tap a bill to see
// its full printed-ledger view (BillViewScreen); "+ Create Bill" opens
// BillFormScreen (create/edit both live there, same as web's dialog).
import { useMemo, useState } from "react";
import { View, Text, Pressable } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { Receipt, ChevronRight, Plus } from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { formatINR } from "@/utils/formatCurrency";
import { DataList, Line } from "@/components/list/DataList";
import { usePageRights } from "@/hooks/usePageRights";
import { getMaintenanceBills, type MaintenanceBillListRow } from "@/api/maintenanceBillApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { DOMAIN_TONE, Pill, useCardStyle } from "@/screens/crm/ui";

const FILTERS = ["All", "Active", "Cancelled"] as const;

const fmtDate = (d?: string | null) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";

export default function BillsScreen() {
  const b = useBrand();
  const card = useCardStyle();
  const navigation = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const rights = usePageRights("maintenance-bills");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const query = useQuery({ queryKey: ["maint-bills-all"], queryFn: () => getMaintenanceBills() });

  const items = useMemo(() => {
    const rows = query.data ?? [];
    if (filter === "All") return rows;
    return rows.filter((bl) => bl.Status === filter);
  }, [query.data, filter]);

  return (
    <DataList<MaintenanceBillListRow>
      query={query}
      items={items}
      keyOf={(bl) => String(bl.Id)}
      filters={FILTERS}
      activeFilter={filter}
      onFilter={(f) => setFilter(f as (typeof FILTERS)[number])}
      emptyText="No bills to show."
      header={
        rights.canCreate ? (
          <View style={{ paddingHorizontal: 16, paddingTop: 14, alignItems: "flex-end" }}>
            <Pressable
              onPress={() => navigation.navigate("BillForm", {})}
              style={({ pressed }) => ({ borderRadius: 999, overflow: "hidden", opacity: pressed ? 0.85 : 1 })}
            >
              <LinearGradient colors={b.accentGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
                style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 15, paddingVertical: 9 }}>
                <Plus size={14} color="#FFFFFF" />
                <Text style={{ color: "#FFFFFF", fontSize: 13, fontFamily: fonts.heading.semibold }}>Create Bill</Text>
              </LinearGradient>
            </Pressable>
          </View>
        ) : undefined
      }
      renderCard={(bl) => {
        const overdue = bl.Status === "Active" && !!bl.DueDate && new Date(bl.DueDate) < new Date();
        const statusLabel = overdue ? "Overdue" : bl.Status;
        const iconTone = overdue ? b.danger : DOMAIN_TONE.finance;
        return (
          <Pressable
            onPress={() => navigation.navigate("BillView", { billId: bl.Id })}
            style={({ pressed }) => [card, { padding: 14, marginBottom: 10, opacity: pressed ? 0.78 : 1 }]}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: `${iconTone}22`, alignItems: "center", justifyContent: "center" }}>
                <Receipt size={17} color={iconTone} />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <Text style={{ color: b.textPrimary, fontSize: 14.5, fontFamily: fonts.heading.semibold }}>{bl.BillNo}</Text>
                  <Pill label={statusLabel} tone={overdue ? b.danger : undefined} />
                </View>
                <Line>{bl.CustomerName ?? "—"}{bl.UnitNo ? ` · ${bl.UnitNo}` : ""}</Line>
                {bl.DueDate && <Line>Due {fmtDate(bl.DueDate)}</Line>}
              </View>
              <View style={{ alignItems: "flex-end", gap: 4 }}>
                <Text style={{ color: b.textPrimary, fontSize: 14.5, fontFamily: fonts.heading.semibold, fontVariant: ["tabular-nums"] }}>{formatINR(bl.GrandTotal)}</Text>
                <ChevronRight size={15} color={b.textFaint} />
              </View>
            </View>
          </Pressable>
        );
      }}
    />
  );
}
