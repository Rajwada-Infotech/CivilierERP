// Maintenance & Electricity Bills — searchable list, summary KPIs, overdue countdown tags,
// electricity meter breakdown cards, and drilldown to printable Maintenance Tax Invoice.
import { useMemo, useState } from "react";
import { Platform, Text, TextInput, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { ChevronDown, ChevronRight, ChevronUp, Receipt, Search, X, Zap } from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { portal, isPastDue } from "@/api/customerPortalApi";
import { useCustomer } from "@/customer/CustomerContext";
import { Divider, ErrorText, GlassSheen, Loading, Muted, Page, Panel, Pill, Row, SegmentedSlider, StatRow, fmtDate, money, smoothLayout, Tap, useCardStyle } from "@/customer/ui";
import type { CustomerStackParamList } from "@/navigation/CustomerStack";

const TABS = ["Maintenance", "Electricity"] as const;

function dueHint(dueDate: string | null, status: string): string | null {
  if (!dueDate || status !== "Active") return null;
  const days = Math.round((new Date(dueDate).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  if (days < 0) return `Overdue by ${Math.abs(days)}d`;
  if (days === 0) return "Due today";
  if (days <= 7) return `Due in ${days}d`;
  return null;
}

export default function CustomerBillsScreen() {
  const brand = useBrand();
  const nav = useNavigation<NativeStackNavigationProp<CustomerStackParamList>>();
  const { appId } = useCustomer();
  const [tab, setTab] = useState<(typeof TABS)[number]>("Maintenance");
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [query, setQuery] = useState("");
  const [openMeter, setOpenMeter] = useState<number | null>(null);

  const maint = useQuery({ queryKey: ["portal-maint-bills", appId], queryFn: () => portal.maintenanceBills(appId as number), enabled: appId != null });
  const elec = useQuery({ queryKey: ["portal-elec-bills", appId], queryFn: () => portal.electricityBills(appId as number), enabled: appId != null && tab === "Electricity" });

  const qNorm = query.trim().toLowerCase();
  const maintBills = maint.data || [];
  const overdueBills = useMemo(() => maintBills.filter((b) => b.Status === "Active" && isPastDue(b.DueDate)), [maintBills]);
  const shownMaint = useMemo(() => {
    const base = onlyOverdue ? overdueBills : maintBills;
    if (!qNorm) return base;
    return base.filter((b) => b.BillNo.toLowerCase().includes(qNorm) || (b.Notes || "").toLowerCase().includes(qNorm));
  }, [onlyOverdue, overdueBills, maintBills, qNorm]);
  const totalMaint = useMemo(() => maintBills.reduce((s, b) => s + Number(b.GrandTotal || 0), 0), [maintBills]);

  const elecBills = elec.data || [];
  const shownElec = useMemo(() => {
    if (!qNorm) return elecBills;
    return elecBills.filter((e) => e.MeterNumber.toLowerCase().includes(qNorm) || e.ProviderName.toLowerCase().includes(qNorm));
  }, [elecBills, qNorm]);
  const totalUnits = useMemo(() => elecBills.reduce((s, e) => s + Number(e.PostHandoverUnits ?? e.TotalUnits ?? 0), 0), [elecBills]);
  const totalElec = useMemo(() => elecBills.reduce((s, e) => s + Number(e.TotalAmount || 0), 0), [elecBills]);

  return (
    <Page onRefresh={() => Promise.all([maint.refetch(), tab === "Electricity" ? elec.refetch() : Promise.resolve()])}>
      <SegmentedSlider
        items={[
          { key: "Maintenance", label: "Maintenance", icon: Receipt },
          { key: "Electricity", label: "Electricity", icon: Zap },
        ]}
        value={tab}
        onChange={setTab}
      />

      {/* Search bar */}
      <View style={{
        flexDirection: "row", alignItems: "center", gap: 10, height: 44, paddingHorizontal: 14, borderRadius: 14, overflow: "hidden",
        backgroundColor: brand.surfaceCard, borderWidth: 1, borderColor: brand.border,
      }}>
        <GlassSheen />
        <Search size={16} color={brand.textFaint} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={tab === "Maintenance" ? "Search bill no. or note…" : "Search meter no. or provider…"}
          placeholderTextColor={brand.textFaint}
          style={[
            { flex: 1, color: brand.textPrimary, fontFamily: fonts.body.regular, fontSize: 14 },
            Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
          ]}
        />
        {query ? (
          <Tap onPress={() => setQuery("")} hitSlop={8}><X size={16} color={brand.textFaint} /></Tap>
        ) : null}
      </View>

      {tab === "Maintenance" ? (
        <>
          {maintBills.length > 0 ? (
            <StatRow items={[
              { label: "Total billed", value: money(totalMaint), sub: `${maintBills.length} bill${maintBills.length > 1 ? "s" : ""}`, gold: true },
              {
                label: "Overdue",
                value: String(overdueBills.length),
                sub: overdueBills.length > 0 ? "Tap to filter" : "All up to date",
                onPress: overdueBills.length > 0 ? () => { smoothLayout(); setOnlyOverdue((v) => !v); } : undefined,
              },
            ]} />
          ) : null}

          {overdueBills.length > 0 ? (
            <View style={{ flexDirection: "row", gap: 8 }}>
              {[
                { key: false, label: `All (${maintBills.length})` },
                { key: true, label: `Overdue (${overdueBills.length})` },
              ].map((f) => {
                const on = onlyOverdue === f.key;
                return (
                  <Tap key={String(f.key)} onPress={() => { smoothLayout(); setOnlyOverdue(f.key); }}
                    style={{
                      paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                      backgroundColor: on ? brand.accentSoft : brand.surfaceGlass,
                      borderColor: on ? brand.accentBorder : brand.border,
                    }}>
                    <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.medium, color: on ? brand.accent : brand.textSecondary }}>{f.label}</Text>
                  </Tap>
                );
              })}
            </View>
          ) : null}

          <Panel title="Maintenance Bills" icon={Receipt}>
            {maint.isLoading ? <Loading /> : maint.error ? <ErrorText error={maint.error} /> : !shownMaint.length ? (
              <Muted>{qNorm ? "No bills match your search." : onlyOverdue ? "No overdue maintenance bills." : "No maintenance bills yet."}</Muted>
            ) : shownMaint.map((bill, i) => {
              const overdue = bill.Status === "Active" && isPastDue(bill.DueDate);
              const hint = dueHint(bill.DueDate, bill.Status);
              return (
                <View key={bill.Id}>
                  {i ? <Divider /> : null}
                  <Tap onPress={() => nav.navigate("CustomerBill", { billId: bill.Id })}
                    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, opacity: pressed ? 0.68 : 1 })}>
                    <View style={{ width: 3, alignSelf: "stretch", borderRadius: 2, backgroundColor: overdue ? brand.danger : brand.accent }} />
                    <View style={{ flex: 1, gap: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: brand.textPrimary }}>{bill.BillNo}</Text>
                        <Pill label={overdue ? "Overdue" : bill.Status} />
                      </View>
                      <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: brand.textSecondary }}>
                        {bill.PeriodFrom ? `${fmtDate(bill.PeriodFrom)} – ${fmtDate(bill.PeriodTo)}` : fmtDate(bill.BillDate)}
                        {hint ? ` · ${hint}` : bill.DueDate ? ` · due ${fmtDate(bill.DueDate)}` : ""}
                      </Text>
                      {Number(bill.TotalTax) > 0 ? (
                        <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: brand.textFaint }}>
                          Includes {money(bill.TotalTax)} GST · Tap for invoice & PDF
                        </Text>
                      ) : null}
                    </View>
                    <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: overdue ? brand.danger : brand.textPrimary, fontVariant: ["tabular-nums"] }}>
                      {money(bill.GrandTotal)}
                    </Text>
                    <ChevronRight size={16} color={brand.textFaint} />
                  </Tap>
                </View>
              );
            })}
          </Panel>
        </>
      ) : (
        <>
          {elecBills.length > 0 ? (
            <StatRow items={[
              { label: "Total electricity", value: money(totalElec), sub: `${elecBills.length} statement${elecBills.length > 1 ? "s" : ""}`, gold: true },
              { label: "Units consumed", value: `${totalUnits.toLocaleString("en-IN")} u`, sub: "Verified readings" },
            ]} />
          ) : null}

          <Panel title="Electricity Bills" icon={Zap}>
            {elec.isLoading ? <Loading /> : elec.error ? <ErrorText error={elec.error} /> : !shownElec.length ? (
              <Muted>{qNorm ? "No meter bills match your search." : "No electricity bills yet."}</Muted>
            ) : shownElec.map((eb, i) => {
              const expanded = openMeter === eb.Id;
              const units = Number(eb.PostHandoverUnits ?? eb.TotalUnits ?? 0);
              return (
                <View key={eb.Id} style={{ gap: 8 }}>
                  {i ? <Divider /> : null}
                  <Tap onPress={() => { smoothLayout(); setOpenMeter(expanded ? null : eb.Id); }} accessibilityRole="button" accessibilityState={{ expanded }}
                    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, opacity: pressed ? 0.68 : 1 })}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: brand.textPrimary }}>
                          {fmtDate(eb.BillingPeriodFrom)} – {fmtDate(eb.BillingPeriodTo)}
                        </Text>
                        <Pill label={eb.BillStatus === "AddedToCustomerBill" ? "On maintenance bill" : "Verified"} />
                      </View>
                      <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: brand.textSecondary }}>
                        Meter {eb.MeterNumber} · {units} units · {eb.ProviderName}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: brand.textPrimary, fontVariant: ["tabular-nums"] }}>{money(eb.TotalAmount)}</Text>
                    {expanded ? <ChevronUp size={16} color={brand.textFaint} /> : <ChevronDown size={16} color={brand.textFaint} />}
                  </Tap>
                  {expanded ? (
                    <View style={{ gap: 8, padding: 12, borderRadius: 14, backgroundColor: brand.surfaceGlass, borderWidth: 1, borderColor: brand.border }}>
                      <Row label="Provider" value={eb.ProviderName} />
                      <Row label="Meter No." value={eb.MeterNumber} />
                      <Row label="Units" value={`${units} units`} />
                      <Row label="Energy charge" value={money(eb.EnergyCharge)} />
                      <Row label="Fixed charge" value={money(eb.FixedCharge)} />
                      {Number(eb.OtherCharge) > 0 ? <Row label="Other charge" value={money(eb.OtherCharge)} /> : null}
                      <Divider />
                      <Row label="Total" value={money(eb.TotalAmount)} strong />
                    </View>
                  ) : null}
                </View>
              );
            })}
          </Panel>
        </>
      )}
    </Page>
  );
}
