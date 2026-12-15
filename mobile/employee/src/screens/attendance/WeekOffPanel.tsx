// Flexible week off: pick ONE day off for this week and next, then Submit. Shown only when HR turned
// "Flexible Week Off" on. Days already passed, punched in, holidays and leave days can't be picked (server checks too).
// A chosen day can be changed until that day has passed (on the day itself only to a later day).
import { useState } from "react";
import { Pressable, View } from "react-native";
import { dialog } from "@/components/ui/Kit";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarOff } from "lucide-react-native";
import { api } from "@/api/employeeApi";
import { Body, Key, Label, Panel } from "@/components/sheet/Sheet";
import { sheet as S } from "@/theme/colors";
import { fmtDate, todayIst } from "@/utils/format";

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

export function WeekOffPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["week-off"], queryFn: api.weekOff, staleTime: 60_000 });
  const [pick, setPick] = useState<Record<string, string>>({}); // weekStart → selected (not yet submitted)
  const [why, setWhy] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: api.setWeekOff,
    onSuccess: (s, date) => {
      qc.setQueryData(["week-off"], s); qc.invalidateQueries({ queryKey: ["month"] });
      setPick({}); setWhy(null);
      dialog.show("Week off saved", `${WD[dow(date)]}, ${fmtDate(date)} is your week off.`);
    },
    onError: (e: Error) => dialog.show("Week off", e.message),
  });
  const data = q.data;
  if (!data?.flexible) return null;
  const today = data.today ?? todayIst();
  const blocked = data.blocked ?? {};

  return (
    <Panel title="My week off" icon={<CalendarOff size={14} color={S.ink} />}>
      <Body size={12.5} color={S.graphite}>Pick one day off each week and tap Submit. A week with no pick has no week off; any other day you don't work counts as leave or absent.</Body>
      {data.weeks.map((w, i) => {
        const locked = w.locked ?? (!!w.chosen && w.chosen < today); // server: worked on the chosen day → not used, still movable
        const sel = pick[w.weekStart] ?? w.chosen;
        const changed = !!pick[w.weekStart] && pick[w.weekStart] !== w.chosen;
        return (
          <View key={w.weekStart} style={{ gap: 6, borderTopWidth: i ? 1 : 0, borderTopColor: S.ruleSoft, paddingTop: i ? 10 : 0 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: 4 }}>
              <Body weight="semibold" size={12.5}>{i === 0 ? "This week" : "Next week"} · {fmtDate(w.weekStart)} – {fmtDate(w.weekEnd)}</Body>
              <Body size={11.5} color={w.chosen ? "#1f8a4c" : S.graphite}>{w.chosen ? `Off: ${WD[dow(w.chosen)]}${locked ? " (locked)" : ""}` : "Not chosen"}</Body>
            </View>
            <View style={{ flexDirection: "row", gap: 4 }}>
              {w.days.map((d) => {
                const active = sel === d;
                const reason = locked ? "This week's week off is already used" : blocked[d];
                return (
                  <Pressable key={d} onPress={() => { if (reason) { setWhy(`${WD[dow(d)]} ${Number(d.slice(8))}: ${reason}`); return; } setWhy(null); setPick((p) => ({ ...p, [w.weekStart]: d })); }}
                    style={{ flex: 1, alignItems: "center", paddingVertical: 8, borderWidth: 1, borderColor: active ? S.ink : d === today ? S.ink2 : S.rule,
                      backgroundColor: active ? S.ink : "transparent", opacity: reason && !active ? 0.35 : 1 }}>
                    <Label color={active ? S.paper : S.graphite}>{WD[dow(d)]}</Label>
                    <Body weight="semibold" size={15} color={active ? S.paper : S.ink}>{Number(d.slice(8))}</Body>
                  </Pressable>
                );
              })}
            </View>
            {changed && (
              <Key tone="ink" label={save.isPending ? "Saving…" : `Submit ${WD[dow(sel!)]}, ${fmtDate(sel!)}`} disabled={save.isPending}
                onPress={() => save.mutate(sel!)} />
            )}
          </View>
        );
      })}
      {why && <Body size={12} color={S.red}>{why}</Body>}
    </Panel>
  );
}
