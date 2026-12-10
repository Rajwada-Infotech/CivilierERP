// Flexible week off: pick ONE day off for this week and next. Shown only when HR turned "Flexible Week Off" on.
// A week with no pick has no week off; any other day not worked is leave or absent.
import { Alert, Pressable, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarOff } from "lucide-react-native";
import { api } from "@/api/employeeApi";
import { Body, Label, Panel } from "@/components/sheet/Sheet";
import { sheet as S } from "@/theme/colors";
import { fmtDate, todayIst } from "@/utils/format";

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

export function WeekOffPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["week-off"], queryFn: api.weekOff, staleTime: 60_000 });
  const save = useMutation({
    mutationFn: api.setWeekOff,
    onSuccess: (s) => { qc.setQueryData(["week-off"], s); qc.invalidateQueries({ queryKey: ["month"] }); },
    onError: (e: Error) => Alert.alert("Week off", e.message),
  });
  const data = q.data;
  if (!data?.flexible) return null;
  const today = data.today ?? todayIst();

  return (
    <Panel title="My week off" icon={<CalendarOff size={14} color={S.ink} />}>
      <Body size={12.5} color={S.graphite}>Pick one day off each week. A week with no pick has no week off; any other day you don't work counts as leave or absent.</Body>
      {data.weeks.map((w, i) => {
        const locked = !!w.chosen && w.chosen < today;
        return (
          <View key={w.weekStart} style={{ gap: 6 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: 4 }}>
              <Body weight="semibold" size={12.5}>{i === 0 ? "This week" : "Next week"} · {fmtDate(w.weekStart)} – {fmtDate(w.weekEnd)}</Body>
              <Body size={11.5} color={w.chosen ? "#1f8a4c" : S.graphite}>{w.chosen ? `Off: ${WD[dow(w.chosen)]}` : "Not chosen"}</Body>
            </View>
            <View style={{ flexDirection: "row", gap: 4 }}>
              {w.days.map((d) => {
                const active = w.chosen === d;
                const disabled = locked || d < today || save.isPending;
                return (
                  <Pressable key={d} disabled={disabled || active} onPress={() => save.mutate(d)}
                    style={{ flex: 1, alignItems: "center", paddingVertical: 8, borderWidth: 1, borderColor: active ? S.ink : d === today ? S.ink2 : S.rule,
                      backgroundColor: active ? S.ink : "transparent", opacity: disabled && !active ? 0.35 : 1 }}>
                    <Label color={active ? "#ffffff" : S.graphite}>{WD[dow(d)]}</Label>
                    <Body weight="semibold" size={15} color={active ? "#ffffff" : S.ink}>{Number(d.slice(8))}</Body>
                  </Pressable>
                );
              })}
            </View>
          </View>
        );
      })}
    </Panel>
  );
}
