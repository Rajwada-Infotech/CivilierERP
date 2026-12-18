// Company filter for HR lists: "All companies" plus one chip per company with its row count. Rows are also sorted by
// company so each company's records sit together. Used by Employees, Attendance Records and Daily Attendance Check.
import { useMemo } from "react";

export const NO_COMPANY = "No company";
export const companyOf = (name: unknown) => (String(name ?? "").trim() && String(name).trim() !== "-" ? String(name).trim() : NO_COMPANY);

/** Rows of the chosen company ("" = all), sorted by company name (No company last); the sort keeps each company's rows in their original order. */
export function useCompanyRows<T>(rows: T[], get: (r: T) => unknown, company: string) {
  return useMemo(() => {
    const keyed = rows.map((r, i) => ({ r, i, c: companyOf(get(r)) }));
    const kept = company ? keyed.filter((x) => x.c === company) : keyed;
    kept.sort((a, b) => (a.c === NO_COMPANY ? 1 : 0) - (b.c === NO_COMPANY ? 1 : 0) || a.c.localeCompare(b.c) || a.i - b.i);
    return kept.map((x) => x.r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, company]);
}

/** Company chips. Counts come from `rows` (client lists) or ready-made `counts` (server-paged lists). */
export function CompanyFilter<T>({ rows, get, counts: given, value, onChange }: { rows?: T[]; get?: (r: T) => unknown; counts?: [string, number][]; value: string; onChange: (v: string) => void }) {
  const counts = useMemo(() => {
    const m = new Map<string, number>(given ?? []);
    if (!given && rows && get) for (const r of rows) { const c = companyOf(get(r)); m.set(c, (m.get(c) ?? 0) + 1); }
    return [...m.entries()].sort((a, b) => (a[0] === NO_COMPANY ? 1 : 0) - (b[0] === NO_COMPANY ? 1 : 0) || a[0].localeCompare(b[0]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, given]);
  const chip = (active: boolean) =>
    `px-3 py-1.5 text-xs font-semibold border transition-colors ${active ? "bg-foreground text-background border-foreground" : "border-foreground/30 hover:bg-muted hover:text-foreground"}`;
  return (
    <div className="flex flex-wrap items-center gap-2 mb-4" role="group" aria-label="Filter by company">
      <span className="text-[10px] font-semibold tracking-widest uppercase text-muted-foreground mr-1">Company</span>
      <button type="button" className={chip(!value)} onClick={() => onChange("")}>All companies · {given ? given.reduce((n, [, k]) => n + k, 0) : (rows?.length ?? 0)}</button>
      {counts.map(([c, n]) => (
        <button key={c} type="button" className={chip(value === c)} onClick={() => onChange(value === c ? "" : c)}>{c} · {n}</button>
      ))}
    </div>
  );
}
