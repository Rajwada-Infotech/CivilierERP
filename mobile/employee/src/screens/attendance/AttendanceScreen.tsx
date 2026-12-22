// Attendance: one month at a time — summary figures, a calendar grid coloured by status, and the day list.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { CalendarX2, ChevronLeft, ChevronRight, Coffee, MapPin } from "lucide-react-native";
import { api, type MonthDay } from "@/api/employeeApi";
import { Screen } from "@/components/Screen";
import { MissedPunchOuts } from "./MissedPunchOuts";
import { CompOffPanel, CorrectionPanel } from "./AttendanceRequests";
import { WeekOffPanel } from "./WeekOffPanel";
import { DayMovementSheet } from "./DayMovementSheet";
import { Chip } from "@/components/Chip";
import { Body, IconKey, Label, Notice, Panel, Skel, TitleText } from "@/components/sheet/Sheet";
import { DateBadge, EmptyState, fmtMins, ListRow, MetricStrip, Pill, Progress } from "@/components/ui/Kit";
import { sheet as S } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { fmtDate, fmtDur, fmtTime, MONTHS, todayIst } from "@/utils/format";

const DOT: Record<string, string> = { Incomplete: "#c2410c", Present: "#1f8a4c", Absent: "#d64545", "Half Day": "#b7791f", "On Leave": "#3b6fd6", Holiday: "#8b5cf6", "Week Off": "#FF9933" }; // week off = saffron

const CHOSEN_OFF = "#FF9933"; // week off = saffron (picked or default)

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
  // Week paging crosses months: ‹ on the first week opens the previous month's last week, › the next month's first.
  const landWeek = useRef<"first" | "last" | null>(null);
  // Coming back to the tab always opens the current month (an earlier month picked before is not kept).
  useFocusEffect(useCallback(() => { landWeek.current = null; setMonth(todayIst().slice(0, 7)); }, []));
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
  // Days: one week (Monday–Sunday) at a time, newest first. Opens on this week (or the month's last week).
  const weeks = useMemo(() => {
    const [y, m] = month.split("-").map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const out: { from: string; to: string }[] = [];
    let d = 1;
    while (d <= last) {
      const day = new Date(Date.UTC(y, m - 1, d));
      const toMon = (day.getUTCDay() + 6) % 7; // days since Monday
      const end = Math.min(last, d + (6 - toMon));
      const iso = (n: number) => `${month}-${String(n).padStart(2, "0")}`;
      out.push({ from: iso(d), to: iso(end) });
      d = end + 1;
    }
    return out;
  }, [month]);
  const today = todayIst();
  const defaultWeek = Math.max(0, weeks.findIndex((w) => today >= w.from && today <= w.to) === -1 ? weeks.length - 1 : weeks.findIndex((w) => today >= w.from && today <= w.to));
  const [weekIx, setWeekIx] = useState(defaultWeek);
  useEffect(() => { setWeekIx(landWeek.current === "last" ? weeks.length - 1 : landWeek.current === "first" ? 0 : defaultWeek); landWeek.current = null; }, [month]); // eslint-disable-line react-hooks/exhaustive-deps
  const wk = weeks[Math.min(weekIx, weeks.length - 1)];
  const shortDay = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  // Week-off days the employee chose (flexible week off), highlighted on the calendar.
  const wo = useQuery({ queryKey: ["week-off"], queryFn: api.weekOff, staleTime: 60_000, retry: false });
  const chosenOff = new Set((wo.data?.flexible ? wo.data.weeks : []).map((w) => w.chosen).filter((d): d is string => !!d));

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => { q.refetch(); v.refetch(); }}>
      {/* Month switcher */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 4 }}>
        <IconKey onPress={() => shift(-1)}><ChevronLeft size={16} color={S.ink} /></IconKey>
        <View style={{ alignItems: "center" }}>
          <Label>Attendance</Label>
          <TitleText size={21}>{MONTHS[m - 1]} {y}</TitleText>
        </View>
        <IconKey onPress={() => shift(1)} disabled={isCurrent}><ChevronRight size={16} color={S.ink} /></IconKey>
      </View>

      {q.isError && <Notice>{(q.error as Error).message}</Notice>}
      {/* Month summary: one card — days present against days counted, then the exceptions only when they happen. */}
      <View style={{ borderRadius: 26, backgroundColor: S.paper, padding: 18, gap: 16 }}>
        {q.isLoading ? <><Skel h={44} w="50%" /><Skel h={8} /><Skel h={40} /></> : (() => {
          const present = (s?.Present ?? 0) + (s?.HalfDay ?? 0) * 0.5;
          const counted = (s?.Present ?? 0) + (s?.HalfDay ?? 0) + (s?.Absent ?? 0) + (s?.OnLeave ?? 0) + (s?.Incomplete ?? 0);
          const flags = [
            s?.Absent ? { t: `${s.Absent} absent`, tone: "bad" as const } : null,
            s?.Incomplete ? { t: `${s.Incomplete} no punch-out`, tone: "bad" as const } : null,
            s?.HalfDay ? { t: `${s.HalfDay} half day`, tone: "warn" as const } : null,
            s?.OnLeave ? { t: `${s.OnLeave} on leave`, tone: "info" as const } : null,
            s?.Holiday ? { t: `${s.Holiday} holiday`, tone: "info" as const } : null,
            s?.WeekOff ? { t: `${s.WeekOff} week off`, tone: "info" as const } : null,
          ].filter(Boolean) as { t: string; tone: "bad" | "warn" | "info" }[];
          return (
            <>
              <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between" }}>
                <View>
                  <Label>Days present</Label>
                  <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 34, color: S.ink, fontVariant: ["tabular-nums"], marginTop: 2 }}>
                    {present}<Text style={{ fontSize: 17, color: S.graphite }}> / {counted}</Text>
                  </Text>
                </View>
                {counted > 0 && <Pill text={`${Math.round((present / counted) * 100)}%`} tone={present / counted >= 0.9 ? "ok" : present / counted >= 0.75 ? "warn" : "bad"} />}
              </View>
              <Progress value={counted ? present / counted : 0} />
              <MetricStrip items={[
                { label: "Snaps", value: fmtMins(s?.BreakMinutes) },
                { label: "Extra snap", value: fmtMins(s?.ExtraMinutes), tone: s?.ExtraMinutes ? "red" : "muted" },
                { label: "Week off", value: String(s?.WeekOff ?? 0) },
                { label: "Late", value: String(s?.LateDays ?? 0), tone: s?.LateDays ? "red" : "muted" },
              ]} />
              {flags.length > 0 && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{flags.map((f) => <Pill key={f.t} text={f.t} tone={f.tone} />)}</View>}
            </>
          );
        })()}
      </View>

      <MissedPunchOuts />
      <CorrectionPanel />
      <CompOffPanel />
      <WeekOffPanel />

      <Panel title={`Calendar · ${MONTHS[m - 1]} ${y}`}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <IconKey onPress={() => shift(-1)}><ChevronLeft size={16} color={S.ink} /></IconKey>
          <Body size={14} weight="semibold">{MONTHS[m - 1]} {y}</Body>
          <IconKey onPress={() => shift(1)} disabled={isCurrent}><ChevronRight size={16} color={S.ink} /></IconKey>
        </View>
        {!isCurrent && <Pressable onPress={() => setMonth(todayIst().slice(0, 7))} style={{ alignItems: "center", paddingVertical: 4 }}><Body size={12} color={S.accent} weight="semibold">Back to this month</Body></Pressable>}
        {q.isLoading ? <Skel h={220} /> : <Calendar month={month} days={q.data?.Days ?? []} chosenOff={chosenOff} />}</Panel>

      <Panel title="Days">
        {wk && (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <IconKey onPress={() => { if (weekIx > 0) setWeekIx(weekIx - 1); else { landWeek.current = "last"; shift(-1); } }}><ChevronLeft size={16} color={S.ink} /></IconKey>
            {/* Two short centred lines between the arrows, so it fits narrow phones and large font sizes. */}
            <View style={{ flex: 1, minWidth: 0, alignItems: "center" }}>
              <Body size={13} weight="semibold" style={{ textAlign: "center" }}>{wk.from === wk.to ? shortDay(wk.from) : `${shortDay(wk.from)} – ${shortDay(wk.to)}`}</Body>
              <Body size={11.5} color={S.graphite} style={{ textAlign: "center" }}>{MONTHS[m - 1]} {y} · Week {Math.min(weekIx, weeks.length - 1) + 1} of {weeks.length}</Body>
            </View>
            <IconKey onPress={() => { if (weekIx < weeks.length - 1) setWeekIx(weekIx + 1); else { landWeek.current = "first"; shift(1); } }} disabled={wk.to >= today}><ChevronRight size={16} color={S.ink} /></IconKey>
          </View>
        )}
        {q.isLoading ? <Skel h={60} /> : !q.data?.Days.filter((d) => wk && d.Date >= wk.from && d.Date <= wk.to).length ? (
          <EmptyState icon={<CalendarX2 size={22} color={S.graphite} />} title="Nothing recorded this week" hint="Use ‹ › to see the other weeks of the month." />
        ) : (
          [...q.data.Days].filter((d) => wk && d.Date >= wk.from && d.Date <= wk.to).reverse().map((d, i, all) => {
            const visits = visitsOn(d.Date);
            return (
              <ListRow key={d.Date} last={i === all.length - 1} lead={<DateBadge date={d.Date} />}
                onPress={d.CheckIn ? () => setOpenDay(d.Date) : undefined}
                title={<View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <Body size={14} weight="semibold" style={{ flexShrink: 1 }}>{d.CheckIn || d.CheckInText ? `${d.CheckIn ? fmtTime(d.CheckIn) : d.CheckInText} – ${d.CheckOut ? fmtTime(d.CheckOut) : d.CheckOutText || "…"}` : fmtDate(d.Date)}</Body>
                  {d.Status ? <Chip text={d.Status === "On Break" ? "On Snap" : d.Status} /> : null}
                </View>}
                sub={[d.Hours != null ? `${fmtDur(Math.round(d.Hours * 3600))} worked` : null, d.BreakMinutes ? `${fmtMins(d.BreakMinutes)} snap` : null].filter(Boolean).join(" · ") || undefined}
                extra={<>
                  {!!d.ExtraMinutes && <Body size={12} color={S.red}>{fmtMins(d.ExtraMinutes)} extra snap</Body>}
                  {(!!d.LateMinutes || !!d.EarlyOutMinutes) && <Body size={12} color={S.red}>{[d.LateMinutes ? `Late ${fmtMins(d.LateMinutes)}` : null, d.EarlyOutMinutes ? `Early out ${fmtMins(d.EarlyOutMinutes)}` : null].filter(Boolean).join(" · ")}</Body>}
                  {visits.map((x, k) => (
                    <View key={k} style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}>
                      <MapPin size={11} color={S.graphite} />
                      <Body size={12} color={S.graphite} style={{ flex: 1 }}>{x.office} · {fmtTime(x.start)} – {x.end ? fmtTime(x.end) : "now"}{x.minutes != null ? ` · ${fmtMins(x.minutes)}` : ""}</Body>
                    </View>
                  ))}
                  {d.Note && <Body size={12} color={S.graphite}>{d.Note}</Body>}
                </>}
              />
            );
          })
        )}
        {!!q.data?.Days.some((d) => d.CheckIn) && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Coffee size={12} color={S.graphite} /><Body size={11.5} color={S.graphite}>Tap a worked day to see snaps and movement.</Body>
          </View>
        )}
      </Panel>
      {openDay && <DayMovementSheet date={openDay} onClose={() => setOpenDay(null)} />}
    </Screen>
  );
}
