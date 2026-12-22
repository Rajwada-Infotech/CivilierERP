// Admin → App Error Log: errors the Employee Portal App reported from employees' phones (crashes and unexpected
// errors), one row per distinct error with how many times it happened (migration 775).
import { ServerPager } from "@/components/ServerPager";
import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { Breadcrumbs } from "@/components/Breadcrumbs";

interface Row { ErrorId: number; App: string; AppVersion: string | null; Platform: string | null; Message: string; Stack: string | null; Screen: string | null;
  Fatal: boolean; Hits: number; FirstAt: string; LastAt: string; EmployeeName: string | null; EmployeeCode: string | null }

export default function AppErrorLog() {
  const [days, setDays] = useState(7);
  const [open, setOpen] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  useEffect(() => setPage(1), [days]);
  const { data, isLoading, error } = useQuery({
    queryKey: ["app-error-log", days, page, size],
    placeholderData: keepPreviousData,
    queryFn: async () => { const r = await fetchWithAuth(`/api/app-error-log?days=${days}&page=${page}&pageSize=${size}`); const d = await r.json(); if (!r.ok) throw new Error(d.error);
      return d as { enabled: boolean; rows: Row[]; total: number; page: number; pageSize: number }; },
  });
  const when = (s: string) => new Date(s).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <div className="p-4 space-y-4">
      <Breadcrumbs items={["Dashboard", "Admin", "App Error Log"]} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">App Error Log</h1>
          <p className="text-sm text-muted-foreground">Errors from the Employee Portal App on employees' phones. Same error = one row with a count.</p>
        </div>
        <select className="h-9 px-2 border border-foreground/30 bg-card text-sm" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          <option value={1}>Last 24 hours</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
        </select>
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : error ? <p className="text-sm text-destructive">{(error as Error).message}</p>
        : !data?.enabled ? <p className="text-sm text-muted-foreground">Not set up on the server yet (migration 775).</p>
        : !data.rows.length ? <p className="text-sm text-muted-foreground">No errors in this period. 🎉</p> : (
          <div>
          <div className="overflow-x-auto border border-foreground/20"><table className="w-full text-sm min-w-[760px]">
            <thead><tr className="text-left text-xs uppercase tracking-wide text-muted-foreground border-b border-foreground/20">
              <th className="p-2">Last seen</th><th className="p-2">Error</th><th className="p-2 text-right">Times</th><th className="p-2">Version</th><th className="p-2">Last employee</th>
            </tr></thead>
            <tbody className="divide-y divide-foreground/10">
              {data.rows.map((r) => (
                <tr key={r.ErrorId} className="align-top cursor-pointer hover:bg-primary/5" onClick={() => setOpen(open === r.ErrorId ? null : r.ErrorId)}>
                  <td className="p-2 whitespace-nowrap">{when(r.LastAt)}<span className="block text-xs text-muted-foreground">first {when(r.FirstAt)}</span></td>
                  <td className="p-2">
                    {r.Fatal && <span className="mr-1 px-1.5 py-0.5 text-[0.625rem] font-bold bg-destructive text-white rounded">CRASH</span>}
                    <span className="font-medium">{r.Message}</span>{r.Screen && <span className="text-xs text-muted-foreground"> · {r.Screen}</span>}
                    {open === r.ErrorId && r.Stack && <pre className="mt-2 p-2 text-[0.6875rem] whitespace-pre-wrap bg-muted/50 max-h-64 overflow-auto">{r.Stack}</pre>}
                  </td>
                  <td className="p-2 text-right tabular-nums font-semibold">{r.Hits}</td>
                  <td className="p-2 text-xs">{r.AppVersion ?? "—"}<span className="block text-muted-foreground">{r.Platform}</span></td>
                  <td className="p-2 text-xs">{r.EmployeeName ?? "—"}<span className="block text-muted-foreground">{r.EmployeeCode}</span></td>
                </tr>
              ))}
            </tbody>
          </table></div>
          {data && <ServerPager page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} onPageSizeChange={(n) => { setSize(n); setPage(1); }} />}
          </div>
        )}
    </div>
  );
}
