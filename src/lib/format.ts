// Shared display formatters. Pages used to carry their own copies of these; use these (with options) instead of
// writing another.

/** The look of a date: "15 Dec 2026" unless told otherwise. */
const MEDIUM_DATE: Intl.DateTimeFormatOptions = { day: "2-digit", month: "short", year: "numeric" };

export type DateFormat<F extends string | null = string> = {
  /** Intl options for the look, e.g. { day: "numeric", month: "short" } or with hour / minute / timeZone. Default "15 Dec 2026"; {} is the locale's numeric date ("15/12/2026"). */
  format?: Intl.DateTimeFormatOptions;
  /** Default "en-IN". Pass undefined explicitly for the browser's own locale. */
  locale?: string;
  /** Include the time even when `format` names no time fields (the locale's default date and time). */
  time?: boolean;
  /** Shown when there is no value. Default "—". */
  fallback?: F;
  /** When the value is not a date: its first 10 characters (default), the text as it is, or the fallback. */
  invalid?: "fallback" | "raw" | "raw10";
  /** Read the first 10 characters as a calendar day at local midnight, so "2026-12-15" is never shifted by a time zone. */
  dateOnly?: boolean;
};

/**
 * A date for display. With no options: "15 Dec 2026", "—" when empty, the first 10 characters when the text is not a
 * date. Every page's own date formatter is this with its options.
 */
export function fmtDate<F extends string | null = string>(v: string | number | Date | null | undefined, opts: DateFormat<F> = {}): string | F {
  const fallback = ("fallback" in opts ? opts.fallback : "—") as F;
  if (v == null || v === "") return fallback;
  const text = v instanceof Date ? "" : String(v);
  const d = v instanceof Date ? v : opts.dateOnly ? new Date(`${text.slice(0, 10)}T00:00:00`) : new Date(typeof v === "number" ? v : text);
  if (Number.isNaN(d.getTime())) {
    const mode = opts.invalid ?? "raw10";
    return mode === "raw" ? text : mode === "raw10" ? text.slice(0, 10) : fallback;
  }
  const locale = "locale" in opts ? opts.locale : "en-IN";
  const format = opts.format ?? MEDIUM_DATE;
  return opts.time ? d.toLocaleString(locale, format) : d.toLocaleDateString(locale, format);
}

export type AmountFormat = {
  /** Put before the number. Default "₹"; "" for a plain number. */
  symbol?: string;
  /** Fixed places (2 → "1,234.50"); "auto" → two places only when there are paise. Default: the locale's (up to 3). */
  decimals?: number | "auto";
  /** At most this many places, as few as needed. */
  maxDecimals?: number;
  /** Shown for no value (null / undefined / ""). Default "—". */
  fallback?: string;
  /** Format no value as 0 instead of the fallback. */
  emptyAsZero?: boolean;
  /** Shown instead of a 0. */
  zero?: string;
  /** Format the size only (no minus sign). */
  abs?: boolean;
  /** Round to whole rupees first. */
  round?: boolean;
  /** Intl currency style ("-₹1,234.00" rather than "₹-1,234.00"). */
  currency?: boolean;
};

/**
 * An amount for display, in Indian grouping. With no options: "₹1,23,456.789" style (the locale's places), "—" when
 * there is none. Every page's own money formatter is this with its options.
 */
export function fmtAmount(n: number | string | null | undefined, opts: AmountFormat = {}): string {
  const fallback = opts.fallback ?? "—";
  if ((n == null || n === "") && !opts.emptyAsZero) return fallback;
  let v = Number(n ?? 0) || 0;
  if (opts.round) v = Math.round(v);
  if (opts.abs) v = Math.abs(v);
  if (v === 0 && opts.zero != null) return opts.zero;
  const places: Intl.NumberFormatOptions =
    opts.decimals === "auto"
      ? { minimumFractionDigits: Math.round(v * 100) % 100 !== 0 ? 2 : 0, maximumFractionDigits: 2 }
      : opts.decimals != null
        ? { minimumFractionDigits: opts.decimals, maximumFractionDigits: opts.decimals }
        : opts.maxDecimals != null
          ? { maximumFractionDigits: opts.maxDecimals }
          : {};
  if (opts.currency) return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", ...places }).format(v);
  return `${opts.symbol ?? "₹"}${v.toLocaleString("en-IN", places)}`;
}

/** Rupees in Indian grouping; paise shown as two places when there are any ("₹80,56,156.50", never "…156.5"). "—" for no value. */
export const fmtRupees = (n: number | string | null | undefined): string => fmtAmount(n, { decimals: "auto" });
