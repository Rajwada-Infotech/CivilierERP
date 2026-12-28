// The Recurring Report's day arithmetic and on-time figure (apart from the grid's components, for Fast Refresh).
export const parse = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
const addDays = (ymd: string, n: number) => {
  const d = parse(ymd);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}
/** Closed periods that were updated, as a percentage ("—" with none closed yet). */
export const onTime = (c: { updated: number; notUpdated: number; missing: number }) => {
  const closed = c.updated + c.notUpdated + c.missing;
  return closed ? `${Math.round((c.updated / closed) * 100)}%` : "—";
};
