// Attendance Records → "Present / Absent": every active employee on one day, by group. The dashboard's Present today and
// Absent today open it. A present employee opens that day's punches; an absent one can be given attendance.
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { getDayRoll, type DayState } from "@/api/employeeAttendanceApi";
import { fmtTimeIst, todayIstDate } from "@/lib/attendanceFormat";
import { useBackState } from "@/hooks/useBackMemory";
import { DateInput } from "@/components/ui/date-input";
import { HR_FIELD, HR_LBL, HR_NUM, HR_RULE, hrCard } from "@/components/hrpayroll/HrUi";
import { KEY_LINE } from "@/components/sheet/sheetParts";

const STATES: DayState[] = ["Present", "Absent", "Leave", "Week off", "Holiday"];

export function DayRoll({ start, companyId, department, search, canEdit, onAdd, onOpenDay }: {
  start: DayState; companyId?: number; department?: string; search: string; canEdit: boolean; onAdd: (date: string, employeeId: number) => void; onOpenDay: (attendanceId: number) => void;
}) {
  const today = todayIstDate();
  const [date, setDate] = useBackState("day-roll-date", today);
  const [state, setState] = useBackState<DayState>("day-roll-state", start);
  const f = { date, ...(companyId && { companyId }), ...(department && { department }) };
  const { data, isLoading, isError, error } = useQuery({ queryKey: ["hr-attendance", "day-roll", f], queryFn: () => getDayRoll(f), staleTime: 60_000 });
  const q = search.trim().toLowerCase();
  const rows = (data?.rows ?? []).filter((r) => r.state === state && (!q || `${r.employeeName} ${r.employeeCode ?? ""}`.toLowerCase().includes(q)));
  const present = state === "Present";
  const adds = canEdit && state === "Absent";
  const th = `${HR_LBL} px-4 py-2.5 text-left`, td = "px-4 py-3";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <DateInput value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Date" className={`${HR_FIELD} !w-auto`} />
        <div className="inline-flex flex-wrap border border-foreground bg-card" role="group" aria-label="Attendance">
          {STATES.map((s, i) => (
            <button key={s} type="button" aria-pressed={state === s} onClick={() => setState(s)} className={`${i ? "border-l border-foreground/30 " : ""}inline-flex h-9 items-center gap-2 px-3 text-xs font-semibold ${state === s ? "bg-foreground text-card" : "hover:bg-primary/10"}`}>
              {s}<span className={HR_NUM}>{data?.counts[s] ?? "–"}</span>
            </button>
          ))}
        </div>
        {data && <span className="text-sm text-muted-foreground">of {data.total} active employees</span>}
      </div>
      <div className={`${hrCard} overflow-x-auto`}>
        {isError ? <p className="p-5 text-sm text-destructive">{(error as Error).message}</p> : isLoading ? <p className="p-5 text-sm text-muted-foreground">Loading…</p>
          : rows.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">{q ? "No employee matches the search." : present ? "Nobody is present on this day." : state === "Absent" ? "Nobody is absent on this day." : `Nobody under ${state} on this day.`}</p> : (
          <table className="w-full text-sm">
            <thead><tr style={{ borderBottom: HR_RULE }}>
              <th className={th}>Employee</th><th className={th}>Company</th><th className={th}>Department</th>{present ? <><th className={th}>In</th><th className={th}>Out</th></> : <th className={th}>Note</th>}{adds && <th className={th}><span className="sr-only">Actions</span></th>}
            </tr></thead>
            <tbody className="divide-y divide-foreground/15">
              {rows.map((r) => (
                <tr key={r.employeeId} onClick={r.attendanceId ? () => onOpenDay(r.attendanceId!) : undefined} className={r.attendanceId ? "cursor-pointer hover:bg-primary/5" : ""}>
                  <td className={td}>{r.attendanceId ? <button type="button" onClick={(e) => { e.stopPropagation(); onOpenDay(r.attendanceId!); }} className="!whitespace-normal text-left font-medium hover:underline">{r.employeeName}</button> : <span className="font-medium">{r.employeeName}</span>}<span className={`block text-xs text-muted-foreground ${HR_NUM}`}>{r.employeeCode}</span></td>
                  <td className={td}>{r.companyName || "—"}</td><td className={td}>{r.department || "—"}</td>
                  {present ? <><td className={`${td} whitespace-nowrap ${HR_NUM}`}>{r.inTime ? fmtTimeIst(r.inTime) : r.note ?? "—"}</td><td className={`${td} whitespace-nowrap ${HR_NUM}`}>{r.outTime ? fmtTimeIst(r.outTime) : r.inTime && date === today ? "Still working" : "—"}</td></> : <td className={`${td} text-muted-foreground`}>{r.note ?? "—"}</td>}
                  {adds && <td className={`${td} text-right`}><button type="button" onClick={() => onAdd(date, r.employeeId)} className={`${KEY_LINE} h-8 px-3 text-xs`}><Plus size={13} /> Add</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
