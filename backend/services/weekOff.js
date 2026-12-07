"use strict";
/**
 * EmployeeMaster.WeekOffDays (migration 746): weekday numbers 0 = Sunday … 6 = Saturday, comma separated.
 * Not set (or column not there yet) → Sunday. '-' = deliberately no week off.
 */
let known = false;
async function hasWeekOff(pool) {
  if (known) return true;
  known = !!(await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeMaster', 'WeekOffDays') AS c")).recordset[0].c;
  return known;
}
/** "0,6" / [0, 6] → "0,6" (sorted, unique, 0–6 only); an empty list → '-' (no week off); null / unset → null. */
function clean(v) {
  if (v == null) return null;
  if (v === "-" || (Array.isArray(v) && v.length === 0)) return "-";
  const list = (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => Number(String(x).trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
  const u = [...new Set(list)].sort((a, b) => a - b);
  return u.length ? u.join(",") : null;
}
/** Stored value → array of weekday numbers; not set → [0] (Sunday). */
const days = (stored) => { const c = clean(stored); return c === "-" ? [] : (c ?? "0").split(",").map(Number); };
module.exports = { hasWeekOff, clean, days };
