// Shared display formatters. Pages used to carry their own copies of these; use these instead of writing another.

/** A date as "15 Dec 2026"; "—" when there is none. Text that is not a date is shown as its first 10 characters. */
export const fmtDate = (v: string | Date | null | undefined): string => {
  if (!v) return "—";
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 10);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};

/** Rupees in Indian grouping; paise shown as two places when there are any ("₹80,56,156.50", never "…156.5"). "—" for no value. */
export const fmtRupees = (n: number | string | null | undefined): string => {
  if (n == null) return "—";
  const v = Number(n);
  const frac = Math.round(v * 100) % 100 !== 0;
  return `₹${v.toLocaleString("en-IN", { minimumFractionDigits: frac ? 2 : 0, maximumFractionDigits: 2 })}`;
};
