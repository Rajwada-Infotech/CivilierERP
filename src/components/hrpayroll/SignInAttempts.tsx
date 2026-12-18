// HR → Employee Portal → "Sign-in attempts": every attempt to sign in to the Employee Portal / app — failed ones by
// default — with the e-mail typed and why it failed. An e-mail that matches no employee is shown too (a typo is the
// usual reason someone "can't sign in").
import { ServerPager } from "@/components/ServerPager";
import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getSignInAttempts } from "@/api/employeePortalApi";
import { HR_FIELD, HR_LBL, HR_RULE } from "@/components/hrpayroll/HrUi";

const REASON: Record<string, string> = {
  "Unknown e-mail": "E-mail not found — typo or a different e-mail",
  "Wrong password": "Wrong password",
  "Account inactive": "Portal access is off",
  "Wrong login page": "Signed in on the wrong page",
};
const when = (s: string) => new Date(s).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

export function SignInAttempts() {
  const [days, setDays] = useState(7);
  const [all, setAll] = useState(false);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  useEffect(() => setPage(1), [days, all, q]);
  const { data: pg, isLoading } = useQuery({ queryKey: ["portal-sign-in-attempts", days, all, q, page, size], placeholderData: keepPreviousData,
    queryFn: () => getSignInAttempts(days, all, q.trim(), page, size) });
  const data = pg?.rows ?? [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${HR_FIELD} !w-64`} placeholder="Search e-mail, name or code" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className={`${HR_FIELD} !w-auto`} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          <option value={1}>Last 24 hours</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
        </select>
        <label className="text-sm inline-flex items-center gap-2"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show successful sign-ins too</label>
      </div>
      <div className="overflow-x-auto bg-card" style={{ border: HR_RULE }}><table className="w-full text-sm min-w-[760px]">
        <thead><tr className="text-left">{["When", "E-mail typed", "Employee", "Result", "From"].map((h) => <th key={h} className={`${HR_LBL} px-3 py-2`}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-foreground/10">
          {isLoading && <tr><td colSpan={5} className="px-3 py-4 text-muted-foreground">Loading…</td></tr>}
          {!isLoading && !data.length && <tr><td colSpan={5} className="px-3 py-4 text-muted-foreground">No {all ? "" : "failed "}sign-in attempts in this period.</td></tr>}
          {data.map((a) => (
            <tr key={a.id} className={a.success ? "" : a.reason === "Unknown e-mail" ? "bg-amber-500/5" : "bg-destructive/5"}>
              <td className="px-3 py-2 whitespace-nowrap tabular-nums">{when(a.at)}</td>
              <td className="px-3 py-2 font-mono text-xs">{a.email ?? "—"}</td>
              <td className="px-3 py-2">{a.employeeName ? <><b>{a.employeeName}</b> <span className="text-xs text-muted-foreground">{a.employeeCode}</span></> : <span className="text-xs text-muted-foreground">no employee has this e-mail</span>}</td>
              <td className={`px-3 py-2 ${a.success ? "text-emerald-700 dark:text-emerald-400 font-semibold" : "text-destructive"}`}>{a.success ? "Signed in" : REASON[a.reason ?? ""] ?? a.reason ?? "Failed"}</td>
              <td className="px-3 py-2 text-xs text-muted-foreground">{a.device ?? "—"}{a.ip ? ` · ${a.ip}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {pg && <ServerPager page={pg.page} pageSize={pg.pageSize} total={pg.total} onPageChange={setPage} onPageSizeChange={(n) => { setSize(n); setPage(1); }} />}
    </div>
  );
}
