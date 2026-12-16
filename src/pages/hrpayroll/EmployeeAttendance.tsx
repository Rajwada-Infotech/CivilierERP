// Attendance Calendar (route /hr-payroll/attendance, page key employee-attendance): HR chooses a company, then an employee;
// everyone else sees only their own (the server enforces it). Week, month or year calendar (shadcn Calendar / react-day-picker).
//   blue = attended · red = absent without approved leave · yellow = approved leave · grey = holiday / week off
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { format } from "date-fns";
import { DayButton as RdpDayButton, type DayButtonProps } from "react-day-picker";
import {
  Building2, CalendarCheck, CalendarDays, CalendarRange, Check, ChevronLeft, ChevronRight, ChevronsUpDown, Clock3, LayoutGrid, Search, UserRound,
} from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrError, HrSkeleton } from "@/components/hrpayroll/HrUi";
import { Calendar } from "@/components/ui/calendar";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { getAttendanceCalendar, getCalendarOptions, type CalendarDay } from "@/api/employeeAttendanceApi";
import { fmtTimeIst } from "@/lib/attendanceFormat";
import { RecordDialog } from "./HrAttendanceManagement";
import { usePageRights } from "@/hooks/usePageRights";

type View = "week" | "month" | "year";
type Status = "Present" | "Half Day" | "Incomplete" | "Absent" | "Leave" | "Holiday" | "Week Off";

// Attended blue · absent red · approved leave yellow · holiday / week off grey.
const STATUS: Record<Status, { label: string; cell: string; dot: string; soft: string }> = {
  Present: { label: "Present", cell: "bg-blue-600 text-white hover:bg-blue-700", dot: "bg-blue-600", soft: "bg-blue-500/10 text-blue-700 dark:text-blue-300" },
  "Half Day": { label: "Half day", cell: "bg-blue-300 text-blue-950 hover:bg-blue-400", dot: "bg-blue-300", soft: "bg-blue-300/20 text-blue-800 dark:text-blue-200" },
  Incomplete: { label: "No punch out (not counted)", cell: "bg-orange-500 text-white hover:bg-orange-600", dot: "bg-orange-500", soft: "bg-orange-500/10 text-orange-700 dark:text-orange-300" },
  Absent: { label: "Absent (no leave)", cell: "bg-red-600 text-white hover:bg-red-700", dot: "bg-red-600", soft: "bg-red-500/10 text-red-700 dark:text-red-300" },
  Leave: { label: "Leave (approved)", cell: "bg-yellow-400 text-yellow-950 hover:bg-yellow-500", dot: "bg-yellow-400", soft: "bg-yellow-400/15 text-yellow-800 dark:text-yellow-300" },
  Holiday: { label: "Holiday", cell: "bg-slate-500 text-white hover:bg-slate-600", dot: "bg-slate-500", soft: "bg-slate-500/10 text-slate-700 dark:text-slate-300" },
  "Week Off": { label: "Week off", cell: "bg-slate-200 text-slate-700 hover:bg-slate-300 dark:bg-slate-700 dark:text-slate-200", dot: "bg-slate-300", soft: "bg-slate-400/10 text-slate-600 dark:text-slate-300" },
};
const STATUSES = Object.keys(STATUS) as Status[];
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (d: Date) => format(d, "yyyy-MM-dd");
const local = (s: string) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const todayIst = () => { const t = new Date(Date.now() + 330 * 60000); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };

function rangeOf(view: View, anchor: Date) {
  const y = anchor.getFullYear(), m = anchor.getMonth();
  if (view === "year") return { from: new Date(y, 0, 1), to: new Date(y, 11, 31), title: String(y) };
  if (view === "month") return { from: new Date(y, m, 1), to: new Date(y, m + 1, 0), title: format(anchor, "MMMM yyyy") };
  const from = addDays(anchor, -anchor.getDay());
  const to = addDays(from, 6);
  return { from, to, title: `${format(from, "d MMM")} – ${format(to, "d MMM yyyy")}` };
}
function shift(view: View, anchor: Date, dir: number) {
  if (view === "week") return addDays(anchor, 7 * dir);
  if (view === "month") return new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1);
  return new Date(anchor.getFullYear() + dir, 0, 1);
}
const initials = (n?: string | null) => (n || "?").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

function DayDetail({ day }: { day: CalendarDay }) {
  const s = day.status as Status | null;
  return (
    <div className="space-y-1 text-xs">
      <p className="font-semibold">{format(local(day.date), "EEEE, d MMMM yyyy")}</p>
      {s && <p className="flex items-center gap-1.5"><span className={cn("h-2 w-2 rounded-full", STATUS[s].dot)} />{STATUS[s].label}</p>}
      {day.inTime && (
        <p className="flex items-center gap-1.5 text-muted-foreground">
          <Clock3 className="h-3 w-3" />In {fmtTimeIst(day.inTime)}{day.outTime ? ` · Out ${fmtTimeIst(day.outTime)}` : " · not clocked out"}{day.hours != null ? ` · ${day.hours} h` : ""}
        </p>
      )}
      {day.note && <p className="text-muted-foreground">{day.note}</p>}
      {!s && <p className="text-muted-foreground">Nothing recorded</p>}
    </div>
  );
}

/** Attendance-rate ring: present ÷ (present + absent). */
function Ring({ value }: { value: number }) {
  const r = 34, c = 2 * Math.PI * r;
  return (
    <div className="relative h-24 w-24 shrink-0">
      <svg viewBox="0 0 80 80" className="h-24 w-24 -rotate-90">
        <circle cx="40" cy="40" r={r} className="fill-none stroke-muted" strokeWidth="8" />
        <motion.circle cx="40" cy="40" r={r} className="fill-none stroke-blue-600" strokeWidth="8" strokeLinecap="round"
          strokeDasharray={c} initial={{ strokeDashoffset: c }} animate={{ strokeDashoffset: c * (1 - value / 100) }} transition={{ duration: 0.8, ease: "easeOut" }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-xl font-bold tabular-nums">{value}%</span>
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">attended</span>
      </div>
    </div>
  );
}

export default function EmployeeAttendance() {
  const today = todayIst();
  const [companyId, setCompanyId] = useState("");
  const [pickedId, setEmployeeId] = useState("");
  const [pickOpen, setPickOpen] = useState(false);
  const [view, setView] = useState<View>("month");
  const [openRec, setOpenRec] = useState<number | null>(null);
  const punchRights = usePageRights("hr-attendance-management");
  const ownOnly = !punchRights.canView;
  const [anchor, setAnchor] = useState(() => local(today));

  const opts = useQuery({ queryKey: ["attendance-calendar-options"], queryFn: getCalendarOptions, staleTime: 5 * 60_000 });
  const companies = opts.data?.companies ?? [];
  const employees = useMemo(
    () => (opts.data?.employees ?? []).filter((e) => !companyId || String(e.companyId ?? "") === companyId),
    [opts.data, companyId],
  );
  const employeeId = ownOnly ? String(opts.data?.employees[0]?.id ?? "") : pickedId;
  const chosen = (opts.data?.employees ?? []).find((e) => String(e.id) === employeeId);
  const range = rangeOf(view, anchor);
  const cal = useQuery({
    queryKey: ["attendance-calendar", employeeId, keyOf(range.from), keyOf(range.to)],
    queryFn: () => getAttendanceCalendar(Number(employeeId), keyOf(range.from), keyOf(range.to)),
    enabled: !!employeeId,
    placeholderData: (prev) => (prev?.employee.id === Number(employeeId) ? prev : undefined),
  });
  const byDate = useMemo(() => new Map((cal.data?.days ?? []).map((d) => [d.date, d])), [cal.data]);
  const s = cal.data?.summary;
  const rate = s && s.present + s.absent > 0 ? Math.round((s.present / (s.present + s.absent)) * 100) : 0;

  // react-day-picker modifiers: one per status, matched by date.
  const modifiers = useMemo(() => {
    const m: Record<string, (d: Date) => boolean> = {};
    for (const st of STATUSES) m[st.replace(" ", "")] = (d: Date) => byDate.get(keyOf(d))?.status === st;
    return m;
  }, [byDate]);
  const modifiersClassNames = Object.fromEntries(STATUSES.map((st) => [st.replace(" ", ""), STATUS[st].cell]));

  // Day button: colour from the modifiers, a tooltip with the day's details, and the In time in month view.
  const makeDayButton = (big: boolean) => function DayButton(props: DayButtonProps) {
    const d = byDate.get(keyOf(props.day.date));
    const btn = (
      <RdpDayButton {...props} onClick={(e) => { if (d?.attendanceId && !props.day.outside) setOpenRec(d.attendanceId); else props.onClick?.(e); }}
        className={cn(props.className, d?.attendanceId && "cursor-pointer", "relative flex flex-col items-center justify-center gap-0.5 rounded-lg transition-transform hover:scale-[1.04]", big && "h-20 sm:h-28",
        d?.leave?.overLimit && "ring-[3px] ring-orange-500 ring-inset")}>
        {d?.leave?.overLimit && <span className={cn("absolute top-0.5 right-1 font-bold text-orange-700", big ? "text-xs" : "text-[8px]")}>!</span>}
        {big && d?.leave?.halfDay && <span className="absolute top-0.5 left-1 text-[10px] font-bold">½</span>}
        {big ? (
          // Month view: each day shows what the week view shows — status, In / Out and hours.
          <span className="flex h-full w-full flex-col items-stretch p-1.5 text-left">
            <span className="text-sm sm:text-base font-semibold leading-none self-end">{props.day.date.getDate()}</span>
            {!props.day.outside && d?.status && <span className="mt-1 truncate text-[10px] font-semibold leading-tight">{STATUS[d.status as Status]?.label}</span>}
            {!props.day.outside && d?.inTime && (
              <span className="mt-auto hidden sm:block text-[10px] leading-tight tabular-nums opacity-90">
                <span className="block">In {fmtTimeIst(d.inTime)}</span>
                <span className="block">Out {d.outTime ? fmtTimeIst(d.outTime) : "—"}{d.hours != null ? ` · ${d.hours} h` : ""}</span>
              </span>
            )}
          </span>
        ) : <span className="text-[11px]">{props.day.date.getDate()}</span>}
      </RdpDayButton>
    );
    if (!d || props.day.outside) return btn;
    return (
      <Tooltip delayDuration={120}>
        <TooltipTrigger asChild>{btn}</TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs"><DayDetail day={d} /></TooltipContent>
      </Tooltip>
    );
  };
  const BigDay = useMemo(() => makeDayButton(true), [byDate]); // eslint-disable-line react-hooks/exhaustive-deps
  const SmallDay = useMemo(() => makeDayButton(false), [byDate]); // eslint-disable-line react-hooks/exhaustive-deps

  const big = {
    months: "w-full", month: "w-full flex flex-col gap-2", month_grid: "w-full border-collapse",
    weekday: "flex-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground py-2",
    week: "flex w-full mt-1.5 gap-1.5", day: "relative flex-1 p-0 text-center",
    day_button: "w-full h-20 sm:h-28 p-0 font-normal", today: "ring-2 ring-offset-2 ring-foreground rounded-lg", outside: "opacity-30",
    month_caption: "hidden", nav: "hidden",
  };
  const small = {
    months: "w-full", month: "w-full flex flex-col gap-1", month_grid: "w-full border-collapse",
    weekday: "flex-1 text-[9px] font-semibold text-muted-foreground", week: "flex w-full mt-0.5 gap-0.5", day: "relative flex-1 p-0 text-center",
    day_button: "w-full h-6 p-0 rounded-md", today: "ring-2 ring-foreground rounded-md", outside: "invisible", month_caption: "hidden", nav: "hidden",
  };

  return (
    <TooltipProvider>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Payroll", "Attendance Calendar"]} />
      <HrPayrollShell title="Attendance Calendar" subtitle={ownOnly ? undefined : "Choose a company and an employee to see their attendance by week, month or year"} icon={CalendarCheck}>
        {/* ── Filters ─────────────────────────────────────────────── */}
        {!ownOnly && <div className="grid gap-3 md:grid-cols-[1fr_1.4fr] mb-5">
          <div className="rounded-xl border bg-card p-3">
            <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"><Building2 className="h-3.5 w-3.5" />Company</p>
            <div className="flex flex-wrap gap-1.5">
              {[{ id: "", label: "All companies" }, ...companies.map((c) => ({ id: String(c.id), label: c.label }))].map((c) => (
                <button key={c.id || "all"} type="button" onClick={() => { setCompanyId(c.id); setEmployeeId(""); }}
                  className={cn("rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    companyId === c.id ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted hover:text-foreground")}>
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          <div className="rounded-xl border bg-card p-3">
            <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"><UserRound className="h-3.5 w-3.5" />Employee</p>
            <Popover open={pickOpen} onOpenChange={setPickOpen}>
              <PopoverTrigger asChild>
                <Button variant="outline" role="combobox" aria-expanded={pickOpen} className="w-full justify-between h-11">
                  {chosen ? (
                    <span className="flex items-center gap-2 truncate">
                      <Avatar className="h-7 w-7"><AvatarFallback className="text-[10px] bg-primary/10 text-primary">{initials(chosen.label)}</AvatarFallback></Avatar>
                      <span className="truncate">{chosen.label}</span><span className="text-muted-foreground text-xs">{chosen.code}</span>
                    </span>
                  ) : <span className="flex items-center gap-2 text-muted-foreground"><Search className="h-4 w-4" />Search {employees.length} employees…</span>}
                  <ChevronsUpDown className="h-4 w-4 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
                <Command>
                  <CommandInput placeholder="Name or employee ID…" />
                  <CommandList>
                    <CommandEmpty>No employee found.</CommandEmpty>
                    <CommandGroup>
                      {employees.map((e) => (
                        <CommandItem key={e.id} value={`${e.label} ${e.code}`} onSelect={() => { setEmployeeId(String(e.id)); setPickOpen(false); }}>
                          <Avatar className="h-7 w-7 mr-2"><AvatarFallback className="text-[10px]">{initials(e.label)}</AvatarFallback></Avatar>
                          <div className="flex-1 min-w-0">
                            <p className="truncate text-sm">{e.label}</p>
                            <p className="truncate text-xs text-muted-foreground">{e.code}{e.designation ? ` · ${e.designation}` : ""}</p>
                          </div>
                          <Check className={cn("h-4 w-4", String(e.id) === employeeId ? "opacity-100" : "opacity-0")} />
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          </div>
        </div>}

        {opts.isError && <HrError text={ownOnly ? (opts.error as Error).message : "Couldn't load the employees."} />}

        {!employeeId && ownOnly ? (opts.isLoading && <HrSkeleton rows={5} />) : !employeeId ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed py-16 text-center">
            <div className="mb-3 rounded-full bg-primary/10 p-4"><CalendarDays className="h-8 w-8 text-primary" /></div>
            <p className="font-semibold">Pick an employee to see their attendance</p>
            <p className="text-sm text-muted-foreground mt-1">Choose a company to narrow the list, then search by name or employee ID.</p>
          </div>
        ) : (
          <>
            {/* ── Employee + summary ─────────────────────────────── */}
            <div className="mb-5 grid gap-4 lg:grid-cols-[auto_1fr] rounded-2xl border bg-card p-4">
              <div className="flex items-center gap-4">
                <Ring value={rate} />
                <div className="min-w-0">
                  <p className="text-lg font-bold leading-tight truncate">{chosen?.label}</p>
                  <p className="text-sm text-muted-foreground truncate">{chosen?.code}{chosen?.designation ? ` · ${chosen.designation}` : ""}</p>
                  {cal.data?.employee.company && <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs"><Building2 className="h-3 w-3" />{cal.data.employee.company}</p>}
                </div>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                {([["Present", s?.present], ["Incomplete", s?.incomplete], ["Absent", s?.absent], ["Leave", s?.leave], ["Holiday", s?.holiday], ["Week Off", s?.weekOff]] as [Status, number | undefined][]).map(([k, v]) => (
                  <div key={k} className={cn("rounded-xl p-3", STATUS[k].soft)}>
                    <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider opacity-80"><span className={cn("h-2 w-2 rounded-full", STATUS[k].dot)} />{k === "Holiday" ? "Holidays" : k}</p>
                    <motion.p key={`${k}-${v}`} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} className="mt-1 text-2xl font-bold tabular-nums">{v ?? 0}</motion.p>
                  </div>
                ))}
              </div>
            </div>

            {(s?.overLimit || s?.unpaidLeave) ? (
              <div className="mb-4 flex flex-wrap gap-2 text-xs font-semibold">
                {!!s?.overLimit && <span className="rounded-full bg-orange-500/15 text-orange-700 dark:text-orange-300 px-3 py-1">⚠ {s.overLimit} leave day(s) over the monthly limit in this period</span>}
                {!!s?.unpaidLeave && <span className="rounded-full bg-red-500/10 text-red-700 dark:text-red-300 px-3 py-1">{s.unpaidLeave} leave day(s) unpaid (beyond balance / unpaid leave)</span>}
              </div>
            ) : null}

            {/* ── Toolbar ────────────────────────────────────────── */}
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <Tabs value={view} onValueChange={(v) => setView(v as View)}>
                <TabsList>
                  <TabsTrigger value="week" className="gap-1.5"><CalendarRange className="h-3.5 w-3.5" />Week</TabsTrigger>
                  <TabsTrigger value="month" className="gap-1.5"><CalendarDays className="h-3.5 w-3.5" />Month</TabsTrigger>
                  <TabsTrigger value="year" className="gap-1.5"><LayoutGrid className="h-3.5 w-3.5" />Year</TabsTrigger>
                </TabsList>
              </Tabs>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="icon" aria-label="Previous" onClick={() => setAnchor(shift(view, anchor, -1))}><ChevronLeft className="h-4 w-4" /></Button>
                <span className="min-w-[190px] text-center text-base font-semibold">{range.title}</span>
                <Button variant="outline" size="icon" aria-label="Next" onClick={() => setAnchor(shift(view, anchor, 1))}><ChevronRight className="h-4 w-4" /></Button>
                <Button variant="secondary" size="sm" onClick={() => setAnchor(local(today))}>Today</Button>
              </div>
            </div>

            {/* ── Legend ─────────────────────────────────────────── */}
            <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1.5">
              {STATUSES.map((k) => <span key={k} className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className={cn("h-3 w-3 rounded", STATUS[k].dot)} />{STATUS[k].label}</span>)}
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className="h-3 w-3 rounded ring-2 ring-orange-500 ring-inset" />Leave over the monthly limit</span>
            </div>

            {cal.isError ? <HrError text={(cal.error as Error).message} /> : !cal.data ? <HrSkeleton rows={5} /> : (
              <AnimatePresence mode="wait">
                <motion.div key={`${view}-${keyOf(range.from)}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.18 }}
                  className={cn("rounded-2xl border bg-card p-3 sm:p-5", cal.isFetching && "opacity-70")}>
                  {view === "week" && (
                    <div className="grid grid-cols-1 sm:grid-cols-7 gap-2">
                      {Array.from({ length: 7 }, (_, i) => addDays(range.from, i)).map((d) => {
                        const day = byDate.get(keyOf(d));
                        const st = day?.status as Status | null | undefined;
                        const isToday = keyOf(d) === today;
                        return (
                          <div key={keyOf(d)} role={day?.attendanceId ? "button" : undefined} tabIndex={day?.attendanceId ? 0 : undefined}
                            onClick={() => day?.attendanceId && setOpenRec(day.attendanceId)} onKeyDown={(e) => e.key === "Enter" && day?.attendanceId && setOpenRec(day.attendanceId)}
                            className={cn("rounded-xl border p-3 min-h-[150px] flex flex-col", day?.attendanceId && "cursor-pointer hover:shadow-md transition-shadow", st ? STATUS[st].soft : "bg-muted/30", isToday && "ring-2 ring-foreground", day?.leave?.overLimit && "ring-[3px] ring-orange-500")}>
                            <div className="flex items-baseline justify-between">
                              <span className="text-xs font-semibold uppercase tracking-wider opacity-70">{WD[d.getDay()]}</span>
                              <span className="text-2xl font-bold tabular-nums">{d.getDate()}</span>
                            </div>
                            {st && <span className={cn("mt-2 self-start rounded-full px-2 py-0.5 text-[11px] font-semibold", STATUS[st].cell)}>{STATUS[st].label}</span>}
                            {day?.inTime && (
                              <div className="mt-auto pt-3 text-xs space-y-0.5 tabular-nums">
                                <p className="flex justify-between"><span className="opacity-70">In</span><b>{fmtTimeIst(day.inTime)}</b></p>
                                <p className="flex justify-between"><span className="opacity-70">Out</span><b>{day.outTime ? fmtTimeIst(day.outTime) : "—"}</b></p>
                                {day.hours != null && <p className="flex justify-between"><span className="opacity-70">Hours</span><b>{day.hours} h</b></p>}
                              </div>
                            )}
                            {day?.leave?.overLimit && <span className="mt-2 self-start rounded-full bg-orange-500 px-2 py-0.5 text-[10px] font-bold text-white">⚠ Over monthly limit</span>}
                            {day?.note && <p className="mt-2 text-[11px] opacity-80">{day.note}</p>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {view === "month" && (
                    <Calendar month={range.from} onMonthChange={setAnchor} showOutsideDays fixedWeeks captionLayout="label" className="p-0 w-full"
                      modifiers={modifiers} modifiersClassNames={modifiersClassNames} classNames={big} components={{ DayButton: BigDay }} />
                  )}
                  {view === "year" && (
                    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                      {Array.from({ length: 12 }, (_, i) => new Date(anchor.getFullYear(), i, 1)).map((mo) => {
                        const monthDays = (cal.data?.days ?? []).filter((d) => d.date.startsWith(keyOf(mo).slice(0, 7)));
                        const p = monthDays.filter((d) => d.status === "Present" || d.status === "Half Day").length;
                        const a = monthDays.filter((d) => d.status === "Absent").length;
                        return (
                          <button key={mo.getMonth()} type="button" onClick={() => { setAnchor(mo); setView("month"); }}
                            className="rounded-xl border p-3 text-left transition-shadow hover:shadow-md hover:text-foreground">
                            <div className="mb-2 flex items-center justify-between">
                              <span className="font-semibold">{format(mo, "MMMM")}</span>
                              <span className="flex gap-1 text-[10px] font-semibold">
                                <span className="rounded bg-blue-600 px-1.5 py-0.5 text-white">{p}</span>
                                <span className="rounded bg-red-600 px-1.5 py-0.5 text-white">{a}</span>
                              </span>
                            </div>
                            <Calendar month={mo} disableNavigation captionLayout="label" className="p-0 w-full pointer-events-none"
                              modifiers={modifiers} modifiersClassNames={modifiersClassNames} classNames={small} components={{ DayButton: SmallDay }} />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </motion.div>
              </AnimatePresence>
            )}
            <p className="mt-3 text-xs text-muted-foreground">
              Present comes from Employee Portal / app punches or HR's attendance entry. Absent is a past working day with neither a punch nor approved leave.
              {" "}Week off for this employee: <b>{cal.data?.employee.weekOffDays.length ? cal.data.employee.weekOffDays.map((n) => WD[n]).join(", ") : "none"}</b>
              {cal.data?.employee.flexibleWeekOff ? " (flexible: the employee picks one day a week on the portal)" : cal.data && !cal.data.employee.weekOffSet ? " (not set in Employee Master, Sunday assumed)" : ""}.
              {view === "year" ? " Click a month to open it." : " Hover a day for its times and notes; click a punched day for its full details and movement."}
            </p>
          </>
        )}
      {openRec != null && punchRights.canView && <RecordDialog id={openRec} canEdit={punchRights.canEdit} onClose={() => setOpenRec(null)} />}
      </HrPayrollShell>
    </TooltipProvider>
  );
}
