// Attendance Records → "Not marked": the employee-days without a punch in the chosen period. It opens on the ones that need
// action (nothing explains them); the other groups show what HR marked, leave, week off and holidays.
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { getNoPunchDays, type NoPunchRow } from "@/api/employeeAttendanceApi";
import { fmtDateIst } from "@/lib/attendanceFormat";
import { useBackState, useOnChange } from "@/hooks/useBackMemory";
import { ServerPager } from "@/components/ServerPager";
import { HR_LBL, HR_NUM, HR_RULE, hrCard } from "@/components/hrpayroll/HrUi";
import { KEY_LINE } from "@/components/sheet/sheetParts";

const GROUPS: [string, (r: NoPunchRow) => boolean][] = [
  ["Needs action", (r) => r.needsAction],
  ["Marked by HR", (r) => !!r.marked],
  ["Leave", (r) => !r.marked && r.state === "Leave"],
  ["Week off", (r) => !r.marked && r.state === "Week off"],
  ["Holiday", (r) => !r.marked && r.state === "Holiday"],
  ["All", () => true],
];

export function NotMarkedDays({ from, to, employeeId, companyId, department, search, canEdit, onAdd }: {
  from: string; to: string; employeeId?: number; companyId?: number; department?: string; search: string; canEdit: boolean; onAdd: (date: string, employeeId: number) => void;
}) {
  const [group, setGroup] = useBackState("not-marked-group", "Needs action");
  const [page, setPage] = useBackState("not-marked-page", 1);
  const [pageSize, setPageSize] = useBackState("not-marked-size", 20);
  const f = { from, to, employeeId, companyId, department };
  // Always read again on opening: a day may just have been marked in "Marked by HR".
  const { data, isLoading, isError, error } = useQuery({ queryKey: ["hr-attendance", "no-punch", f], queryFn: () => getNoPunchDays(f), refetchOnMount: "always", retry: false });
  useOnChange([from, to, employeeId, companyId, department, search, group], () => setPage(1));

  const q = search.trim().toLowerCase();
  const found = (data ?? []).filter((r) => !q || `${r.employeeName} ${r.employeeCode ?? ""}`.toLowerCase().includes(q));
  const rows = found.filter(GROUPS.find(([g]) => g === group)![1]);
  const at = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));
  const th = `${HR_LBL} px-4 py-2.5 text-left`, td = "px-4 py-3";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex flex-wrap border border-foreground bg-card" role="group" aria-label="Days without a punch">
          {GROUPS.map(([g, is], i) => (
            <button key={g} type="button" aria-pressed={group === g} onClick={() => setGroup(g)} className={`${i ? "border-l border-foreground/30 " : ""}inline-flex h-9 items-center gap-2 px-3 text-xs font-semibold ${group === g ? "bg-foreground text-card" : "hover:bg-primary/10"}`}>
              {g}<span className={HR_NUM}>{data ? found.filter(is).length : "–"}</span>
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">Days with no In Time, {fmtDateIst(from)}{from !== to ? ` → ${fmtDateIst(to)}` : ""}</span>
      </div>
      <div className={`${hrCard} overflow-x-auto`}>
        {isError ? <p className="p-5 text-sm text-destructive">{(error as Error).message}</p> : isLoading ? <p className="p-5 text-sm text-muted-foreground">Loading…</p>
          : rows.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">{q ? "No employee matches the search." : group === "Needs action" ? "Nothing needs action in this period." : "No days in this group."}</p> : (
          <>
            <table className="w-full text-sm">
              <thead><tr style={{ borderBottom: HR_RULE }}>
                <th className={th}>Date</th><th className={th}>Employee</th><th className={th}>Company</th><th className={th}>Department</th><th className={th}>Status</th>{canEdit && <th className={th}><span className="sr-only">Actions</span></th>}
              </tr></thead>
              <tbody className="divide-y divide-foreground/15">
                {rows.slice((at - 1) * pageSize, at * pageSize).map((r) => (
                  <tr key={`${r.date}-${r.employeeId}`}>
                    <td className={`${td} whitespace-nowrap ${HR_NUM}`}>{fmtDateIst(r.date)}</td>
                    <td className={td}><span className="font-medium">{r.employeeName}</span><span className={`block text-xs text-muted-foreground ${HR_NUM}`}>{r.employeeCode}</span></td>
                    <td className={td}>{r.companyName || "—"}</td><td className={td}>{r.department || "—"}</td>
                    <td className={td}><span className={`font-medium ${r.needsAction ? "text-destructive" : ""}`}>{r.needsAction ? "Not marked" : r.marked ?? r.state}</span>
                      <span className="block text-xs text-muted-foreground">{r.marked ? "Marked by HR" : r.note}</span></td>
                    {canEdit && <td className={`${td} text-right`}><button type="button" onClick={() => onAdd(r.date, r.employeeId)} className={`${KEY_LINE} h-8 px-3 text-xs`}><Plus size={13} /> Add</button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
            <ServerPager page={at} pageSize={pageSize} total={rows.length} onPageChange={setPage} onPageSizeChange={setPageSize} />
          </>
        )}
      </div>
    </div>
  );
}
