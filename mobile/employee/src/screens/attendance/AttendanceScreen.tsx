// Attendance: one month at a time — summary figures, a calendar grid coloured by status, and the day list.
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react-native";
import { api, type MonthDay } from "@/api/employeeApi";
import { Screen } from "@/components/Screen";
import { MissedPunchOuts } from "./MissedPunchOuts";
import { WeekOffPanel } from "./WeekOffPanel";
import { DayMovementSheet } from "./DayMovementSheet";
import { Chip } from "@/components/Chip";
import { Body, IconKey, Label, Notice, Panel, Skel, StatGrid, SheetFrame, TitleText } from "@/components/sheet/Sheet";
import { sheet as S } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { fmtDate, fmtTime, MONTHS, todayIst } from "@/utils/format";

const DOT: Record<string, string> = { Incomplete: "#c2410c", Present: "#1f8a4c", Absent: "#d64545", "Half Day": "#b7791f", "On Leave": "#3b6fd6", Holiday: "#8b5cf6", "Week Off": "#6b7280" };

const CHOSEN_OFF = "#9c7a4e"; // the week off the employee picked (sand / caramel)

function Calendar({ month, days, chosenOff }: { month: string; days: MonthDay[]; chosenOff: Set<string> }) {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const byDate = new Map(days.map((d) => [d.Date, d]));
  const today = todayIst();
  const cells: (number | null)[] = [...Array(first).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  // Real rows of 7 (flex: 1 each): a % width wraps the 7th day onto the next line on some phones.
  const weeks = Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
  return (
    <View>
      <View style={{ flexDirection: "row" }}>
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => <Text key={i} style={{ flex: 1, textAlign: "center", color: S.graphite, fontFamily: fonts.heading.semibold, fontSize: 10 }}>{d}</Text>)}
      </View>
      <View style={{ marginTop: 6, gap: 4 }}>
        {weeks.map((row, w) => (
          <View key={w} style={{ flexDirection: "row", gap: 4 }}>
            {row.map((n, i) => {
              const key = n ? `${month}-${String(n).padStart(2, "0")}` : "";
              const st = n ? byDate.get(key)?.Status : null;
              const off = !!n && chosenOff.has(key);
              const c = off && (!st || st === "Week Off") ? CHOSEN_OFF : st ? DOT[st] ?? S.graphite : null;
              return (
                <View key={i} style={{ flex: 1, aspectRatio: 1 }}>
                  {n != null && (
                    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", borderRadius: 10,
                      borderWidth: key === today || off ? 1.5 : 1, borderColor: off ? CHOSEN_OFF : key === today ? S.ink : S.ruleSoft,
                      backgroundColor: off ? `${CHOSEN_OFF}33` : c ? `${c}22` : "transparent" }}>
                      <Text style={{ color: S.ink, fontFamily: off ? fonts.body.bold : fonts.body.medium, fontSize: 12 }}>{n}</Text>
                      {off ? <Text style={{ color: CHOSEN_OFF, fontFamily: fonts.body.bold, fontSize: 8, marginTop: 1 }}>OFF</Text>
                        : c && <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: c, marginTop: 2 }} />}
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        ))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 12 }}>
        {[...Object.entries(DOT), ...(chosenOff.size ? [["My week off", CHOSEN_OFF] as [string, string]] : [])].map(([k, c]) => (
          <View key={k} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: c }} /><Body size={11} color={S.graphite}>{k}</Body>
          </View>
        ))}
      </View>
    </View>
  );
}

export default function AttendanceScreen() {
  const [month, setMonth] = useState(todayIst().slice(0, 7));
  const q = useQuery({ queryKey: ["month", month], queryFn: () => api.month(month) });
  // Visits to the other offices tagged to the employee (Employee Master → Visit Offices), shown under each day.
  const v = useQuery({ queryKey: ["visits", month], queryFn: () => api.visits(month), retry: false });
  const visitsOn = (date: string) => (v.data?.visits ?? []).filter((x) => x.date === date);
  const shift = (n: number) => {
    const [y, m] = month.split("-").map(Number);
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    setMonth(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  };
  const [y, m] = month.split("-").map(Number);
  const isCurrent = month >= todayIst().slice(0, 7);
  const s = q.data?.Summary;
  const [openDay, setOpenDay] = useState<string | null>(null);
  // Week-off days the employee chose (flexible week off), highlighted on the calendar.
  const wo = useQuery({ queryKey: ["week-off"], queryFn: api.weekOff, staleTime: 60_000, retry: false });
  const chosenOff = new Set((wo.data?.flexible ? wo.data.weeks : []).map((w) => w.chosen).filter((d): d is string => !!d));

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => { q.refetch(); v.refetch(); }}>
      <SheetFrame>
        <View style={{ padding: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <IconKey onPress={() => shift(-1)}><ChevronLeft size={16} color={S.ink} /></IconKey>
          <View style={{ alignItems: "center" }}>
            <Label>Attendance</Label>
            <TitleText size={20}>{MONTHS[m - 1]} {y}</TitleText>
          </View>
          <IconKey onPress={() => shift(1)} disabled={isCurrent}><ChevronRight size={16} color={S.ink} /></IconKey>
        </View>
      </SheetFrame>

      {q.isError && <Notice>{(q.error as Error).message}</Notice>}
      <StatGrid cols={3} size={18} loading={q.isLoading} items={[
        { label: "Present", value: s?.Present ?? 0 },
        { label: "On leave", value: s?.OnLeave ?? 0 },
        { label: "Absent", value: s?.Absent ?? 0, red: !!s?.Absent },
        { label: "No punch out", value: s?.Incomplete ?? 0, red: !!s?.Incomplete },
        { label: "Half day", value: s?.HalfDay ?? 0 },
        { label: "Holidays", value: s?.Holiday ?? 0 },
        { label: "Week off", value: s?.WeekOff ?? 0 },
        { label: "Break min", value: s?.BreakMinutes ?? 0 },
        { label: "Extra min", value: s?.ExtraMinutes ?? 0, red: !!s?.ExtraMinutes },
      ]} />

      <MissedPunchOuts />
      <WeekOffPanel />

      <Panel title="Calendar">{q.isLoading ? <Skel h={220} /> : <Calendar month={month} days={q.data?.Days ?? []} chosenOff={chosenOff} />}</Panel>

      <Panel title="Days">
        {q.isLoading ? <Skel h={60} /> : !q.data?.Days.length ? (
          <Body color={S.graphite}>Nothing recorded this month.</Body>
        ) : (
          [...q.data.Days].reverse().map((d) => (
            <Pressable key={d.Date} disabled={!d.CheckIn} onPress={() => setOpenDay(d.Date)} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, borderBottomWidth: 1, borderBottomColor: S.ruleSoft, paddingBottom: 10, gap: 4 })}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Body weight="semibold">{fmtDate(d.Date)}{d.CheckIn ? "  ›" : ""}</Body>
                {d.Status && <Chip text={d.Status} />}
              </View>
              {(d.CheckIn || d.CheckInText) && (
                <Body size={12} color={S.ink2}>
                  In {d.CheckIn ? fmtTime(d.CheckIn) : d.CheckInText} · Out {d.CheckOut ? fmtTime(d.CheckOut) : d.CheckOutText || "—"}
                  {d.Hours != null ? ` · ${d.Hours} h` : ""}
                </Body>
              )}
              {!!(d.BreakMinutes || d.ExtraMinutes) && (
                <Body size={11.5} color={d.ExtraMinutes ? S.red : S.graphite}>Breaks {d.BreakMinutes ?? 0} min{d.ExtraMinutes ? ` · ${d.ExtraMinutes} min extra` : ""}</Body>
              )}
              {visitsOn(d.Date).map((x, i) => (
                <Body key={i} size={11.5} color={S.ink2}>
                  Visit · {x.office} · {fmtTime(x.start)} – {x.end ? fmtTime(x.end) : "now"}{x.minutes != null ? ` (${x.minutes} min)` : ""}
                </Body>
              ))}
              {d.Note && <Body size={11.5} color={S.graphite}>{d.Note}</Body>}
            </Pressable>
          ))
        )}
        {!!q.data?.Days.some((d) => d.CheckIn) && <Body size={11} color={S.graphite}>Tap a punched day to see your movement while on duty.</Body>}
      </Panel>
      {openDay && <DayMovementSheet date={openDay} onClose={() => setOpenDay(null)} />}
    </Screen>
  );
}
