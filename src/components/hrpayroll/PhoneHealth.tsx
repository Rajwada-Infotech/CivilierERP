// Attendance Records → "Phone health": whose phones stop on-duty tracking and why — tracking gaps in the period and the
// phone settings each employee's app last reported (battery saver, "Allow all the time", precise location, GPS,
// notifications, app version). Worst first, so HR knows whose phone settings to fix.
import { fmtMinutes } from "@/lib/attendanceFormat";
import { ServerPager } from "@/components/ServerPager";
import { useBackState, useOnChange } from "@/hooks/useBackMemory";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getPhoneHealth } from "@/api/employeeAttendanceApi";
import { HR_FIELD, HR_LBL } from "@/components/hrpayroll/HrUi";

const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const Mark = ({ ok, label }: { ok: boolean | null | undefined; label: string }) => (
  <span className={`inline-block mr-1 mb-1 px-1.5 py-0.5 text-[0.625rem] font-semibold border ${ok == null ? "border-foreground/20 text-muted-foreground" : ok ? "border-emerald-600 text-emerald-700 dark:text-emerald-400" : "border-destructive text-destructive"}`}>
    {ok == null ? "?" : ok ? "✓" : "✗"} {label}
  </span>
);

export function PhoneHealth() {
  const [days, setDays] = useBackState("phones-days", 30);
  const [page, setPage] = useBackState("phones-page", 1);
  const [size, setSize] = useBackState("phones-size", 20);
  useOnChange(days, () => setPage(1));
  const { data, isLoading } = useQuery({ queryKey: ["hr-attendance", "phone-health", days, page, size], placeholderData: keepPreviousData, queryFn: () => getPhoneHealth(days, page, size) });
  const rows = data?.rows ?? [];
  const bad = data?.summary?.bad ?? 0;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {isLoading ? "Loading…" : `${bad} of ${data?.total ?? 0} employees need attention. Tracking gaps happen when the phone stops the app — fixing these settings stops them.`}
        </p>
        <select className={`${HR_FIELD} !w-auto`} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
        </select>
      </div>
      {!data?.enabled && !isLoading && <p className="text-xs text-muted-foreground">Phone settings appear once migration 777 has run and employees open the updated app.</p>}
      <div className="overflow-x-auto bg-card border border-foreground/30"><table className="w-full text-sm min-w-[860px]">
        <thead><tr className="text-left border-b border-foreground/30">
          {["Employee", "Tracking gaps", "Phone settings", "Phone / app", "Last checked"].map((h) => <th key={h} className={`${HR_LBL} px-3 py-2`}>{h}</th>)}
        </tr></thead>
        <tbody className="divide-y divide-foreground/10">
          {rows.map((r) => (
            <tr key={r.employeeId} className={r.gaps >= 3 ? "bg-destructive/5" : r.problems.length ? "bg-amber-500/5" : ""}>
              <td className="px-3 py-2"><b>{r.name}</b><span className="block text-xs text-muted-foreground">{r.code}{r.department ? ` · ${r.department}` : ""}</span></td>
              <td className="px-3 py-2 tabular-nums">{r.gaps ? <><b className={r.gaps >= 3 ? "text-destructive" : ""}>{r.gaps}</b> · {fmtMinutes(r.minutes)}<span className="block text-xs text-muted-foreground">last {when(r.lastAt)}</span></> : <span className="text-muted-foreground">none</span>}</td>
              <td className="px-3 py-2">
                {r.status ? <>
                  <Mark ok={r.status.batteryOptimized == null ? null : !r.status.batteryOptimized} label="Battery" />
                  <Mark ok={r.status.backgroundLocation} label="All the time" />
                  <Mark ok={r.status.preciseLocation} label="Precise" />
                  <Mark ok={r.status.locationServices} label="GPS on" />
                  <Mark ok={r.status.notifications} label="Alerts" />
                </> : <span className="text-xs text-muted-foreground">Not reported yet — app not updated / not opened</span>}
                {r.problems.length > 0 && <span className="block text-xs text-destructive">{r.problems[0]}</span>}
              </td>
              <td className="px-3 py-2 text-xs">{r.status ? <>{[r.status.manufacturer, r.status.model].filter(Boolean).join(" ") || "—"}<span className="block text-muted-foreground">app {r.status.appVersion ?? "—"}</span></> : "—"}</td>
              <td className="px-3 py-2 text-xs text-muted-foreground whitespace-nowrap">{when(r.status?.updatedAt ?? null)}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {data && "total" in data && <ServerPager page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} onPageSizeChange={(n) => { setSize(n); setPage(1); }} />}
    </div>
  );
}
