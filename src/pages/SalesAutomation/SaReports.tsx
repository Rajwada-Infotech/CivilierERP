import React, { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, ArrowUpDown, Download, FileSpreadsheet, Search } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell, Skel } from "@/components/sheet/Sheet";
import { KEY_LINE } from "@/components/sheet/sheetParts";
import { DateInput } from "@/components/ui/date-input";
import { usePageRights } from "@/hooks/usePageRights";
import { useAddressFilters } from "@/hooks/useLeadActivities";
import { exportToPdf, exportToXlsx, type ExportColumn } from "@/lib/export";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { naturalCompare } from "@/lib/utils";
import { SALES_REPORTS_API, salesCell, useSalesReports, type SalesColumn } from "@/pages/reports/defs/salesCrm";

// What brought the bookings, who made them, and why the rest were lost. The reports, their columns and what they can be
// narrowed by all come from the server (backend/routes/saReports.js); a figure opens the records it counts. Everything
// chosen is kept in the address.

type At = Record<string, string | number>;
interface Row extends Record<string, unknown> { Name: string; group?: boolean; under?: boolean; at?: At | { leads?: At; visits?: At } | null }
interface Result { note: string; dates: string | null; by: string | null; warning: string | null; open: { leads?: At; visits?: At }; columns: SalesColumn[]; rows: Row[]; total: Record<string, unknown> }

const LISTS = { leads: "/sales-automation/leads", visits: "/sales-automation/site-visits" };
const isWorked = (at: Row["at"]): at is { leads?: At; visits?: At } => !!at && (typeof at.leads === "object" || typeof at.visits === "object");
/** The list that shows the records a figure counts, or null where there is none. */
const listOf = (c: SalesColumn, row: Row | null, d: Result, from: string, to: string): string | null => {
  if (!c.open || (row && row.at === null)) return null;
  const at = row ? (isWorked(row.at) ? row.at[c.open.page] : (row.at as At | undefined)) : {};
  if (!at) return null;
  const [first, last] = c.open.dates;
  const all = { ...d.open[c.open.page], ...(from && { [first]: from }), ...(to && { [last]: to }), ...c.open.at, ...at };
  return `${LISTS[c.open.page]}?${new URLSearchParams(Object.entries(all).map(([k, v]) => [k, String(v)]))}`;
};

const chip = (on: boolean) => `min-h-9 px-3 text-xs font-medium border transition-colors ${on ? "bg-foreground text-card border-foreground" : "bg-card text-foreground/80 border-foreground/25 hover:border-foreground hover:text-foreground"}`;
const pick = "min-h-9 min-w-0 max-w-[13rem] border border-foreground/35 bg-card px-2 text-xs text-foreground";

const SaReports: React.FC = () => {
  usePageRights("sa-reports");
  const { get, change } = useAddressFilters();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const { data: list, error: listError } = useSalesReports();

  const report = list?.reports.find((r) => r.key === get("report")) ?? list?.reports[0];
  const own = !!(get("from") || get("to"));
  const period = own ? null : list?.periods.find((p) => p.key === get("period")) ?? list?.periods.find((p) => p.usual) ?? list?.periods[0];
  const from = period ? period.from : get("from");
  const to = period ? period.to : get("to");
  const query = new URLSearchParams(Object.entries({
    from, to, by: get("by"), person: report?.person ? get("person") : "", project: report?.project ? get("project") : "",
  }).filter(([, v]) => v)).toString();
  const { data, error, isFetching, refetch } = useQuery<Result & { key: string }>({
    queryKey: ["sa-report", report?.key, query],
    queryFn: async () => {
      const res = await fetchWithAuth(`${SALES_REPORTS_API}/${report!.key}?${query}`);
      if (!res.ok) throw await failure(res, "Couldn't load the report.");
      return { ...(await res.json()), key: report!.key };
    },
    enabled: !!report, staleTime: 60_000, placeholderData: keepPreviousData,
  });
  // Another report's figures are never shown under this one's name.
  const d = data?.key === report?.key ? data : undefined;

  const teams = !!d?.rows.some((r) => r.group); // people stay under their team
  const shown = useMemo(() => {
    if (!d) return [];
    const words = search.trim().toLowerCase();
    const rows = words ? d.rows.filter((r) => d.columns.some((c) => c.type === "text" && salesCell(c, r).toLowerCase().includes(words))) : d.rows;
    const c = !teams && sort && d.columns.find((x) => x.key === sort.col);
    if (!c) return rows;
    // An empty figure is always last.
    const empty = (r: Row) => r[c.key] === null || r[c.key] === undefined;
    return [...rows].sort((a, b) => Number(empty(a)) - Number(empty(b)) || (c.type === "text" ? naturalCompare(a[c.key], b[c.key]) : Number(a[c.key]) - Number(b[c.key])) * sort!.dir);
  }, [d, search, sort, teams]);

  const open = (key: string) => { setSearch(""); setSort(null); change({ report: key, by: "" }, false); };
  const cols: ExportColumn[] = (d?.columns ?? []).map((c) => ({ header: c.label, accessor: (r) => salesCell(c, r, true) }));
  const file = () => (search ? shown : [...shown, { ...d!.total, Name: "Total" }]);
  const figure = (c: SalesColumn, row: Row | null) => {
    const v = salesCell(c, row ?? d!.total);
    const path = Number((row ?? d!.total)[c.key]) > 0 ? listOf(c, row, d!, from, to) : null;
    return path ? <Link to={path} className="underline decoration-foreground/25 underline-offset-4 hover:text-primary hover:decoration-primary">{v}</Link> : v;
  };
  const failed = listError ?? error;

  return (
    <>
      <Breadcrumbs items={["Dashboard", "Sales Automation", "Reports"]} />
      <SheetShell eyebrow="CivilierERP · Sales Automation" title="Sales reports" subtitle="What brought the bookings, who made them, and why the rest were lost."
        action={
          <div className="flex items-center gap-2">
            <button type="button" disabled={!shown.length} onClick={() => exportToXlsx(file(), cols, `sales-${report!.key}`, report!.label)} className={`${KEY_LINE} h-9 px-3.5`}><FileSpreadsheet size={13} /> Excel</button>
            <button type="button" disabled={!shown.length} onClick={() => exportToPdf(file(), cols, { title: report!.label, filename: `sales-${report!.key}`, subtitle: d!.dates ?? "All time" })} className={`${KEY_LINE} h-9 px-3.5`}><Download size={13} /> PDF</button>
          </div>
        }>
        {failed && !d ? (
          <div className="p-8 text-center">
            <p className="text-sm text-destructive">{(failed as Error).message}</p>
            <button type="button" onClick={() => refetch()} className={`${KEY_LINE} h-9 px-3.5 mt-3`}>Try again</button>
          </div>
        ) : !list || !report ? (list ? <p className="text-sm text-muted-foreground">No reports to show.</p> : <Skel h={220} />) : (
          <>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Report">
              {list.reports.map((r) => <button key={r.key} type="button" title={r.note} aria-pressed={r.key === report.key} onClick={() => open(r.key)} className={chip(r.key === report.key)}>{r.label}</button>)}
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-y border-foreground/20 py-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {list.periods.map((p) => <button key={p.key} type="button" aria-pressed={period?.key === p.key} onClick={() => change({ period: p.key, from: "", to: "" })} className={chip(period?.key === p.key)}>{p.label}</button>)}
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <DateInput aria-label="From" value={from} onChange={(e) => change({ from: e.target.value, to, period: "" })} className="h-9 w-36 border border-foreground/35 bg-card px-2 text-xs" /> –
                  <DateInput aria-label="To" value={to} min={from || undefined} onChange={(e) => change({ from, to: e.target.value, period: "" })} className="h-9 w-36 border border-foreground/35 bg-card px-2 text-xs" />
                </span>
              </div>
              {report.person && list.people.length > 0 && (
                <label className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">Salesperson
                  <select value={get("person")} onChange={(e) => change({ person: e.target.value })} className={pick}><option value="">Everyone</option>{list.people.map((p) => <option key={p.Id} value={p.Id}>{p.Name}</option>)}</select>
                </label>
              )}
              {report.project && (
                <label className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">Project
                  <select value={get("project")} onChange={(e) => change({ project: e.target.value })} className={pick}><option value="">All</option>{list.projects.map((p) => <option key={p.Id} value={p.Id}>{p.Name}</option>)}</select>
                </label>
              )}
            </div>

            {!d ? <Skel h={260} /> : (
              <div className={isFetching ? "space-y-4 opacity-60 transition-opacity" : "space-y-4"} aria-busy={isFetching}>
                <div>
                  <h2 className="font-heading text-base font-bold text-foreground">{report.label}</h2>
                  <p className="mt-0.5 text-sm text-muted-foreground">{d.note}</p>
                  {d.warning && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{d.warning}</p>}
                </div>
                {d.rows.length > 0 && (
                  <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-[repeat(auto-fit,minmax(7rem,1fr))]">
                    {d.columns.filter((c) => c.top).map((c) => (
                      <div key={c.key}><p className="label">{c.label}</p><p className="mt-1 font-heading text-xl font-bold leading-none tabular-nums text-foreground">{figure(c, null)}</p></div>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  {report.groups.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><span className="mr-1">Show by</span>
                      {report.groups.map((g) => <button key={g.key} type="button" aria-pressed={d.by === g.key} onClick={() => { setSort(null); change({ by: g.key }); }} className={chip(d.by === g.key)}>{g.label}</button>)}
                    </div>
                  ) : <span />}
                  <label className="flex h-9 items-center gap-1.5 border border-foreground/35 bg-card px-2.5"><Search size={13} className="text-muted-foreground" />
                    <input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Filter rows" placeholder="Filter rows…" className="w-40 bg-transparent text-xs text-foreground outline-none" />
                  </label>
                </div>

                {!shown.length ? <p className="border border-foreground/20 p-8 text-center text-sm text-muted-foreground">{search ? "No rows match your filter." : "Nothing in these dates."}</p> : (
                  <div className="overflow-auto border md:max-h-[70vh] border-foreground/25">
                    <table className="w-full border-collapse text-sm">
                      <thead className="sticky top-0 z-20 bg-card">
                        <tr>
                          {d.columns.map((c, i) => {
                            const Icon = sort?.col !== c.key ? ArrowUpDown : sort.dir === 1 ? ArrowUp : ArrowDown;
                            return (
                              <th key={c.key} aria-sort={sort?.col === c.key ? (sort.dir === 1 ? "ascending" : "descending") : undefined} className={`whitespace-nowrap p-0 ${c.type === "text" ? "text-left" : "text-right"} ${i === 0 ? "sticky left-0 z-30 !bg-card" : ""}`}>
                                {teams ? <span className="block px-3 py-2.5">{c.label}</span> : (
                                  <button type="button" onClick={() => setSort((s) => (s?.col !== c.key ? { col: c.key, dir: c.type === "text" ? 1 : -1 } : { col: c.key, dir: s.dir === 1 ? -1 : 1 }))} className="inline-flex items-center gap-1 px-3 py-2.5 [font:inherit] [letter-spacing:inherit] [text-transform:inherit] hover:text-foreground">
                                    {c.label} <Icon size={11} className={sort?.col === c.key ? "text-foreground" : "opacity-35"} />
                                  </button>
                                )}
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {shown.map((r, n) => (
                          <tr key={n} className={r.group ? "font-semibold" : ""}>
                            {d.columns.map((c, i) => (
                              <td key={c.key} className={`px-3 py-2.5 whitespace-nowrap ${c.type === "text" ? "text-left" : "text-right tabular-nums"} ${i === 0 ? `sticky left-0 z-10 max-w-[11rem] truncate bg-card sm:max-w-[20rem] ${r.under ? "!pl-7" : ""}` : ""}`} title={i === 0 ? salesCell(c, r) : undefined}>
                                {c.type === "text" ? salesCell(c, r) : figure(c, r)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                      {!search && shown.length > 1 && (
                        <tfoot className="sticky bottom-0 z-20 bg-card font-semibold max-md:hidden">
                          <tr>
                            {d.columns.map((c, i) => <td key={c.key} className={`px-3 py-2.5 whitespace-nowrap ${c.type === "text" ? "text-left" : "text-right tabular-nums"} ${i === 0 ? "sticky left-0 !bg-card" : ""}`}>{i === 0 ? "Total" : d.total[c.key] === undefined ? "" : figure(c, null)}</td>)}
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </SheetShell>
    </>
  );
};

export default SaReports;
