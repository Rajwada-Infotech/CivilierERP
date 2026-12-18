// Attendance: a period (this week / month / last month / a month / this year / custom range) — a summary and a row for every day.
import { fmtMinutes } from "@/lib/attendanceFormat";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getPortalAttendanceRange } from "@/api/employeePortalApi";
import PunchCard from "./PunchCard";
import { CompOffRequests, CorrectionRequests } from "./AttendanceRequests";
import MyPhoneCard from "./MyPhoneCard";
import PendingGaps from "./PendingGaps";
import MissedPunchOuts from "./MissedPunchOuts";
import WeekOffPicker from "./WeekOffPicker";
import DayMovementDialog from "./DayMovementDialog";
import { Card, Loading, MONTHS, Mark, Note, PageHeader, Stat, fmtDate, fmtTime, fmtWeekday, keyLine } from "./employeeUi";

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
type Period = "week" | "month" | "last" | "pick" | "year" | "custom";
const PERIODS: [Period, string][] = [["week", "This week"], ["month", "This month"], ["last", "Last month"], ["pick", "Month"], ["year", "This year"], ["custom", "Custom"]];

/** From / to (local dates) for a period. Week = Monday–Sunday. */
function rangeOf(p: Period, ym: { y: number; m: number }, custom: { from: string; to: string }): { from: string; to: string; label: string } {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth();
  if (p === "week") { const s = new Date(now); s.setDate(now.getDate() - ((now.getDay() + 6) % 7)); const e = new Date(s); e.setDate(s.getDate() + 6); return { from: iso(s), to: iso(e), label: "This week" }; }
  if (p === "last") return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)), label: `${MONTHS[(m + 11) % 12]} ${m ? y : y - 1}` };
  if (p === "pick") return { from: iso(new Date(ym.y, ym.m - 1, 1)), to: iso(new Date(ym.y, ym.m, 0)), label: `${MONTHS[ym.m - 1]} ${ym.y}` };
  if (p === "year") return { from: `${y}-01-01`, to: `${y}-12-31`, label: String(y) };
  if (p === "custom") return { ...custom, label: "Custom" };
  return { from: iso(new Date(y, m, 1)), to: iso(new Date(y, m + 1, 0)), label: `${MONTHS[m]} ${y}` };
}

export default function EmployeeAttendance() {
  const now = new Date();
  const [period, setPeriod] = useState<Period>("month");
  const [ym, setYm] = useState({ y: now.getFullYear(), m: now.getMonth() + 1 });
  const [custom, setCustom] = useState({ from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: iso(now) });
  const r = rangeOf(period, ym, custom);
  const valid = !!r.from && !!r.to && r.to >= r.from;
  const { data, isLoading, isError, error } = useQuery({ queryKey: ["ep-attendance", "range", r.from, r.to], queryFn: () => getPortalAttendanceRange(r.from, r.to), staleTime: 60_000, enabled: valid });
  const step = (d: number) => setYm(({ y, m }) => { const t = y * 12 + (m - 1) + d; return { y: Math.floor(t / 12), m: (t % 12) + 1 }; });
  const s = data?.Summary;
  const [openDay, setOpenDay] = useState<string | null>(null);

  return (
    <>
      <PageHeader title="Attendance" subtitle="Punch in and out, and see your daily attendance records"
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="flex flex-wrap gap-1">
              {PERIODS.map(([k, label]) => (
                <button key={k} type="button" onClick={() => setPeriod(k)}
                  className={`h-8 px-3 rounded-full text-xs font-semibold border ${period === k ? "bg-foreground text-background border-foreground" : "border-foreground/25 hover:bg-muted/60"}`}>{label}</button>
              ))}
            </div>
            {period === "pick" && (
              <div className="flex items-center gap-2">
                <button className={keyLine} onClick={() => step(-1)} aria-label="Previous month"><ChevronLeft size={14} /></button>
                <span className="font-heading font-bold w-32 text-center">{MONTHS[ym.m - 1]} {ym.y}</span>
                <button className={keyLine} onClick={() => step(1)} aria-label="Next month"><ChevronRight size={14} /></button>
              </div>
            )}
            {period === "custom" && (
              <div className="flex items-center gap-2 text-sm">
                <input type="date" className="ep-field h-8" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} aria-label="From" />
                <span>–</span>
                <input type="date" className="ep-field h-8" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} aria-label="To" />
              </div>
            )}
          </div>
        } />

      <PunchCard />
      <MyPhoneCard />
      <PendingGaps />
      <MissedPunchOuts />
      <CorrectionRequests />
      <CompOffRequests />
      <WeekOffPicker />

      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 mb-6">
        <Stat label="Present" value={s?.Present ?? "—"} />
        <Stat label="Absent" value={s?.Absent ?? "—"} note={s?.Incomplete ? `${s.Incomplete} incomplete (no punch out)` : undefined} />
        <Stat label="Half day" value={s?.HalfDay ?? "—"} />
        <Stat label="On leave" value={s?.OnLeave ?? "—"} />
        <Stat label="Holidays" value={s?.Holiday ?? "—"} />
        <Stat label="Snap time" value={s ? fmtMinutes(s.BreakMinutes) : "—"} note={s && s.ExtraMinutes ? `${fmtMinutes(s.ExtraMinutes)} extra in this period` : "no extra time"} />
        <Stat label="Late" value={s?.LateDays ?? 0} note={s?.LateDays ? `${fmtMinutes(s.LateMinutes ?? 0)} in all${s.EarlyOutDays ? ` · ${s.EarlyOutDays} early out` : ""}` : "on time"} />
      </div>

      <Card>
        {isLoading && <Loading />}
        {isError && <Note tone="error">{(error as Error).message}</Note>}
        {data && data.Days.length === 0 && <Note>No attendance records for this period.</Note>}
        {data && data.Days.length > 0 && (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr className="text-left text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-muted-foreground border-b border-foreground/30">
              <th className="px-4 py-2">Date</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">In</th><th className="px-4 py-2">Out</th><th className="px-4 py-2 text-right">Hours</th><th className="px-4 py-2 text-right">Break</th><th className="px-4 py-2 text-right">Extra</th><th className="px-4 py-2">Note</th>
            </tr></thead>
            <tbody className="divide-y divide-foreground/15">
              {[...data.Days].sort((a, b) => b.Date.localeCompare(a.Date)).map((d) => (
                <tr key={d.Date} onClick={() => d.CheckIn && setOpenDay(d.Date)} title={d.CheckIn ? "Show the day's movement" : undefined}
                  className={`${d.Status === "Incomplete" ? "bg-orange-500/10" : ""} ${d.CheckIn ? "cursor-pointer hover:bg-muted/60" : ""}`}>
                  <td className="px-4 py-2 whitespace-nowrap">{fmtDate(d.Date)} <span className="text-muted-foreground">{fmtWeekday(d.Date)}</span></td>
                  <td className="px-4 py-2">{d.Status ? <Mark text={d.Status} /> : "—"}</td>
                  <td className="px-4 py-2 tabular-nums">{d.CheckIn ? fmtTime(d.CheckIn) : d.CheckInText || "—"}</td>
                  <td className="px-4 py-2 tabular-nums">{d.CheckOut ? fmtTime(d.CheckOut) : d.CheckOutText || "—"}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{d.Hours != null ? d.Hours.toFixed(2) : "—"}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{d.BreakMinutes || d.OfficialMinutes ? `${fmtMinutes(d.BreakMinutes ?? 0)}${d.OfficialMinutes ? ` + ${fmtMinutes(d.OfficialMinutes)} work` : ""}` : "—"}</td>
                  <td className={`px-4 py-2 text-right tabular-nums ${d.ExtraMinutes ? "text-red-600 dark:text-red-400 font-semibold" : ""}`}>{d.ExtraMinutes ? fmtMinutes(d.ExtraMinutes) : "—"}</td>
                  <td className="px-4 py-2 text-muted-foreground">{[d.LateMinutes ? `Late ${fmtMinutes(d.LateMinutes)}` : null, d.EarlyOutMinutes ? `Early out ${fmtMinutes(d.EarlyOutMinutes)}` : null, d.Note].filter(Boolean).join(" · ")}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </Card>
      {data && data.Days.some((d) => d.CheckIn) && <p className="text-xs text-muted-foreground mt-2">Click a punched day to see your movement while on duty.</p>}
      {openDay && <DayMovementDialog date={openDay} onClose={() => setOpenDay(null)} />}
    </>
  );
}
