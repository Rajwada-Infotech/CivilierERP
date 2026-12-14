// Salary and payslips: only payroll months HR has Locked are shown. Tap a month for the full payslip.
import { Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { Wallet } from "lucide-react-native";
import { api } from "@/api/employeeApi";
import { Screen } from "@/components/Screen";
import { Body, Notice, Panel, Skel } from "@/components/sheet/Sheet";
import { DateBadge, EmptyState, ListRow, MetricStrip } from "@/components/ui/Kit";
import { fonts } from "@/theme/fonts";
import { sheet as S } from "@/theme/colors";
import { MONTHS, rupee } from "@/utils/format";
import type { MainParamList } from "@/navigation/MainStack";

export default function PayScreen() {
  const nav = useNavigation<NativeStackNavigationProp<MainParamList>>();
  const sal = useQuery({ queryKey: ["salary"], queryFn: api.salary });
  const slips = useQuery({ queryKey: ["payslips"], queryFn: api.payslips });
  const s = sal.data;

  return (
    <Screen refreshing={sal.isRefetching || slips.isRefetching} onRefresh={() => { sal.refetch(); slips.refetch(); }}>
      {/* Last net pay on the accent, with gross and CTC under it. */}
      <View style={{ borderRadius: 28, backgroundColor: S.accent, padding: 20, gap: 14 }}>
        <Body size={12} color={S.onAccent} style={{ opacity: 0.75 }}>{s?.Latest ? `Net pay · ${MONTHS[s.Latest.PeriodMonth - 1]} ${s.Latest.PeriodYear}` : "Salary"}</Body>
        {sal.isLoading ? <Skel h={40} w="55%" /> : (
          <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 36, letterSpacing: -0.8, color: S.onAccent, fontVariant: ["tabular-nums"] }}>{s?.Latest ? rupee(s.Latest.NetSalary) : "—"}</Text>
        )}
        <View style={{ marginHorizontal: -12 }}>
          <MetricStrip onAccent items={[
            { label: "Gross", value: s?.Latest ? rupee(s.Latest.GrossSalary) : "—" },
            { label: `CTC${s?.CTCFrequency ? ` · ${s.CTCFrequency}` : ""}`, value: s?.CTCAmount != null ? rupee(s.CTCAmount) : "—" },
          ]} />
        </View>
        {s?.SalaryStructureName && <Body size={11.5} color={S.onAccent} style={{ opacity: 0.7 }}>Structure · {s.SalaryStructureName}</Body>}
      </View>
      {sal.isError && <Notice>{(sal.error as Error).message}</Notice>}

      {s?.Latest && (["Earnings", "Deductions"] as const).map((k) => {
        const lines = k === "Earnings" ? s.Latest!.Earnings : s.Latest!.Deductions;
        const total = k === "Earnings" ? s.Latest!.GrossSalary : s.Latest!.TotalEmployeeDeduction;
        return (
          <Panel key={k} title={`${k} · ${MONTHS[s.Latest!.PeriodMonth - 1]} ${s.Latest!.PeriodYear}`}>
            {lines.length === 0 ? <Body color={S.graphite}>None</Body> : lines.map((l) => (
              <View key={`${l.HeadCode}-${l.HeadName}`} style={{ flexDirection: "row", justifyContent: "space-between", gap: 10 }}>
                <Body size={13.5} color={S.ink2} style={{ flex: 1 }}>{l.HeadName}</Body><Body size={13.5}>{rupee(l.Amount)}</Body>
              </View>
            ))}
            <View style={{ flexDirection: "row", justifyContent: "space-between", borderTopWidth: 1, borderTopColor: S.rule, paddingTop: 10 }}>
              <Body weight="semibold">{k === "Earnings" ? "Gross salary" : "Total deductions"}</Body><Body weight="semibold">{rupee(total)}</Body>
            </View>
          </Panel>
        );
      })}

      <Panel title="Payslips">
        {slips.isLoading ? <Skel h={60} /> : slips.isError ? <Notice>{(slips.error as Error).message}</Notice> : !slips.data?.length ? (
          <EmptyState icon={<Wallet size={22} color={S.graphite} />} title="No payslip yet" hint="Payslips appear once HR locks the month's payroll." />
        ) : (
          slips.data.map((p, i) => (
            <ListRow key={p.PayrollRunId} last={i === slips.data!.length - 1} lead={<DateBadge month={{ m: p.PeriodMonth, y: p.PeriodYear }} />}
              onPress={() => nav.navigate("Payslip", { runId: p.PayrollRunId })}
              title={`${MONTHS[p.PeriodMonth - 1]} ${p.PeriodYear}`}
              sub={`Gross ${rupee(p.GrossSalary)} · Deductions ${rupee(p.TotalEmployeeDeduction)}`}
              trail={<View style={{ alignItems: "flex-end" }}><Body size={11} color={S.graphite}>Net</Body><Body size={14} weight="semibold">{rupee(p.NetSalary)}</Body></View>} />
          ))
        )}
      </Panel>
    </Screen>
  );
}
