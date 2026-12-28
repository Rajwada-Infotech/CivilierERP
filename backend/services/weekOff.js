"use strict";
/**
 * EmployeeMaster.WeekOffDays (migration 746): weekday numbers 0 = Sunday … 6 = Saturday, comma separated.
 * Not set (or column not there yet) → Sunday. '-' = deliberately no week off.
 *
 * Flexible week off (migration 753): EmployeeMaster.FlexibleWeekOff = 1 → the employee chooses ONE day per week
 * (Monday–Sunday) in dbo.EmployeeWeekOffChoice. Only the chosen date is the week off; a week without a choice has none.
 */
const { sql } = require("../db");

let known = false;
async function hasWeekOff(pool) {
  if (known) return true;
  known = !!(await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeMaster', 'WeekOffDays') AS c")).recordset[0].c;
  return known;
}
let flexKnown = false;
async function hasFlexible(pool) {
  if (flexKnown) return true;
  flexKnown = !!(await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeWeekOffChoice', 'U') AS t")).recordset[0].t;
  return flexKnown;
}
let overrideKnown = false;
async function hasOverride(pool) {
  if (overrideKnown) return true;
  overrideKnown = !!(await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeWeekOffOverride', 'U') AS t")).recordset[0]?.t;
  return overrideKnown;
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

const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const dow = (s) => new Date(`${s}T00:00:00Z`).getUTCDay();
/** Monday of the week containing the date (YYYY-MM-DD). */
const weekStart = (s) => ymd(new Date(new Date(`${s}T00:00:00Z`).getTime() - ((dow(s) + 6) % 7) * 86400000));

/**
 * Everything needed to tell whether a date is the employee's week off, between from and to.
 * → { days, flexible, choices: Map(weekStart → date), isOff(date) }
 */
async function forEmployee(pool, employeeId, from, to) {
  const flex = await hasFlexible(pool);
  const cols = [(await hasWeekOff(pool)) ? "WeekOffDays" : "CAST(NULL AS NVARCHAR(20)) AS WeekOffDays", flex ? "FlexibleWeekOff" : "CAST(0 AS BIT) AS FlexibleWeekOff"];
  const e = (await pool.request().input("E", sql.Int, employeeId).query(`SELECT ${cols.join(", ")} FROM dbo.EmployeeMaster WHERE EmployeeId = @E`)).recordset[0];
  const base = days(e?.WeekOffDays);
  const flexible = !!e?.FlexibleWeekOff;
  const choices = new Map();
  if (flexible) {
    const r = await pool.request().input("E", sql.Int, employeeId).input("F", sql.Date, weekStart(from)).input("T", sql.Date, to)
      .query("SELECT WeekStart, OffDate FROM dbo.EmployeeWeekOffChoice WHERE EmployeeId = @E AND WeekStart BETWEEN @F AND @T");
    for (const c of r.recordset) choices.set(ymd(c.WeekStart), ymd(c.OffDate));
  }
  const fallback = flexible ? [] : base;
  // HR's week off for a date (migration 773) wins: 'Off' = week off that day, 'Working' = a working day.
  const overrides = new Map();
  if (await hasOverride(pool)) {
    const r = await pool.request().input("E", sql.Int, employeeId).input("F", sql.Date, from).input("T", sql.Date, to)
      .query("SELECT OffDate, Kind FROM dbo.EmployeeWeekOffOverride WHERE EmployeeId = @E AND OffDate BETWEEN @F AND @T");
    for (const o of r.recordset) overrides.set(ymd(o.OffDate), o.Kind);
  }
  const isOff = (d) => {
    const o = overrides.get(d);
    if (o) return o === "Off";
    return flexible ? choices.get(weekStart(d)) === d : fallback.includes(dow(d));
  };
  return { days: fallback, flexible, choices, overrides, isOff, stored: e?.WeekOffDays ?? null };
}

/** Whose week off is this one date: the same rule as forEmployee, read once for everybody. → (employeeId) => boolean */
async function offOn(pool, date) {
  const flex = await hasFlexible(pool);
  const q = (text) => pool.request().input("D", sql.Date, date).input("W", sql.Date, weekStart(date)).query(text).then((r) => r.recordset);
  const [people, chosen, set] = await Promise.all([
    q(`SELECT EmployeeId, ${(await hasWeekOff(pool)) ? "WeekOffDays" : "NULL AS WeekOffDays"}, ${flex ? "FlexibleWeekOff" : "0 AS FlexibleWeekOff"} FROM dbo.EmployeeMaster WHERE IsActive = 1`),
    flex ? q("SELECT EmployeeId FROM dbo.EmployeeWeekOffChoice WHERE WeekStart = @W AND OffDate = @D") : [],
    (await hasOverride(pool)) ? q("SELECT EmployeeId, Kind FROM dbo.EmployeeWeekOffOverride WHERE OffDate = @D") : [],
  ]);
  const byId = new Map(people.map((e) => [e.EmployeeId, e]));
  const picked = new Set(chosen.map((c) => c.EmployeeId));
  const hr = new Map(set.map((o) => [o.EmployeeId, o.Kind]));
  return (id) => {
    if (hr.has(id)) return hr.get(id) === "Off";
    const e = byId.get(id);
    return e?.FlexibleWeekOff ? picked.has(id) : days(e?.WeekOffDays).includes(dow(date));
  };
}

const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

/**
 * Flexible week off chosen for TODAY (IST), or null. Punch In is refused on it: the employee first moves this week's
 * week off to a later day or gives it up for the week (a day can't be both Week Off and worked).
 */
async function chosenToday(pool, employeeId) {
  if (!(await hasFlexible(pool))) return null;
  const today = istToday();
  const wk = await forEmployee(pool, employeeId, today, today);
  return wk.flexible && wk.isOff(today) ? { date: today, weekStart: weekStart(today) } : null;
}

module.exports = { hasWeekOff, hasFlexible, hasOverride, clean, days, forEmployee, offOn, weekStart, chosenToday };
