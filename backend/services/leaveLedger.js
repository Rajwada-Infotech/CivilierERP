"use strict";
/**
 * Leave ledger: how each leave day is charged, for one employee and one calendar year.
 *
 *  1. Entitlement — LeavePolicy days per year, pro-rated in the first year: leave starts once ServiceMonthsBefore
 *     (default 6) months of service are complete; that year gets policy × (months from that month to December) / 12,
 *     rounded to the nearest half day; every later year gets the full policy. An HR override for the year
 *     (EmployeeLeaveEntitlement) always wins. No joining date → full policy.
 *  2. Only Approved leave is deducted. Pending is shown as pending; Rejected is ignored.
 *  3. Half-day leave counts 0.5 — two approved half days = one full day.
 *  4. When the own balance of a leave type runs out, further approved days of that type are Unpaid (salary cut).
 *  5. Sandwich: a holiday / week off with approved full-day leave on the working day before AND after (even from two
 *     applications) is counted as a leave day of the earlier leave's type.
 *  6. Monthly warning: leave days in a month beyond LeaveSettings.MonthlyLimitDays (default 2) are flagged. Approved and
 *     pending both count toward the warning (so HR sees it before approving); they are flagged in date order.
 *
 * Holidays and week offs inside an application are not charged unless the sandwich rule catches them.
 */
const { sql } = require("../db");
const weekOff = require("./weekOff");

const PAID_TYPES = ["Casual", "Sick", "Earned"];
// Comp Off (migration 771): its balance is the comp-off HR approved for days worked on a week off / holiday that year.
const COMP_OFF = "Comp Off";
let compOffTable = null;
async function hasCompOff(pool) {
  if (compOffTable == null) compOffTable = !!(await pool.request().query("SELECT OBJECT_ID('dbo.CompOffRequest', 'U') AS t")).recordset[0]?.t;
  return compOffTable;
}
const DAY = 86400000;
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const addDays = (s, n) => ymd(new Date(new Date(`${s}T00:00:00Z`).getTime() + n * DAY));
const half = (n) => Math.round(n * 2) / 2;

let has747 = false;
async function hasRules(pool) {
  if (has747) return true;
  has747 = !!(await pool.request().query("SELECT OBJECT_ID('dbo.LeaveSettings', 'U') AS t")).recordset[0].t;
  return has747;
}

async function settings(pool) {
  if (!(await hasRules(pool))) return { monthlyLimitDays: 2, serviceMonthsBefore: 6 };
  const r = (await pool.request().query("SELECT MonthlyLimitDays, ServiceMonthsBefore FROM dbo.LeaveSettings WHERE Id = 1")).recordset[0];
  return { monthlyLimitDays: r ? Number(r.MonthlyLimitDays) : 2, serviceMonthsBefore: r ? r.ServiceMonthsBefore : 6 };
}

async function saveSettings(pool, { monthlyLimitDays, serviceMonthsBefore }, userId) {
  if (!(await hasRules(pool))) throw Object.assign(new Error("Leave settings need migration 747."), { status: 503 });
  const m = Number(monthlyLimitDays), s = Number(serviceMonthsBefore);
  if (!Number.isFinite(m) || m < 0 || m > 31) throw Object.assign(new Error("Monthly limit must be 0 to 31 days."), { status: 400 });
  if (!Number.isInteger(s) || s < 0 || s > 24) throw Object.assign(new Error("Service months must be 0 to 24."), { status: 400 });
  await pool.request().input("M", sql.Decimal(4, 1), half(m)).input("S", sql.Int, s).input("U", sql.Int, userId ?? null).query(`
    UPDATE dbo.LeaveSettings SET MonthlyLimitDays = @M, ServiceMonthsBefore = @S, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE Id = 1;
    IF @@ROWCOUNT = 0 INSERT INTO dbo.LeaveSettings (Id, MonthlyLimitDays, ServiceMonthsBefore, UpdatedBy) VALUES (1, @M, @S, @U);`);
  return settings(pool);
}

/** Pro-rated yearly days: rule 1. */
function entitlementFor(policyDays, joiningDate, year, serviceMonths) {
  if (!joiningDate) return policyDays;
  const j = new Date(joiningDate);
  const eligible = new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth() + serviceMonths, j.getUTCDate()));
  const ey = eligible.getUTCFullYear();
  if (year < ey) return 0;
  if (year > ey) return policyDays;
  return half((policyDays * (12 - eligible.getUTCMonth())) / 12);
}

async function ledger(pool, employeeId, year, preset = null) {
  const cfg = preset?.cfg ?? (await settings(pool));
  const rules = await hasRules(pool);
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const padFrom = addDays(from, -31), padTo = addDays(to, 31);
  const q = () => pool.request().input("E", sql.Int, employeeId).input("Y", sql.Int, year).input("F", sql.Date, padFrom).input("T", sql.Date, padTo);
  const wo = (await weekOff.hasWeekOff(pool)) ? "WeekOffDays" : "CAST(NULL AS NVARCHAR(20)) AS WeekOffDays";
  const emp = (await q().query(`SELECT JoiningDate, ConfirmationDate, ${wo} FROM dbo.EmployeeMaster WHERE EmployeeId = @E`)).recordset[0];
  if (!emp) return null;
  const policy = preset?.policy ?? (await pool.request().query("SELECT LeaveType, DaysPerYear FROM dbo.LeavePolicy")).recordset;
  const overrides = (await q().query("SELECT LeaveType, Days FROM dbo.EmployeeLeaveEntitlement WHERE EmployeeId = @E AND LeaveYear = @Y")).recordset;
  const holidays = new Set(preset?.holidays ?? (await q().query("SELECT HolidayDate FROM dbo.HolidayMaster WHERE IsActive = 1 AND HolidayDate BETWEEN @F AND @T")).recordset.map((h) => ymd(h.HolidayDate)));
  const leaves = (await q().query(`
    SELECT LeaveId, LeaveType, FromDate, ToDate, Status, ${rules ? "IsHalfDay" : "CAST(0 AS BIT) AS IsHalfDay"}
    FROM dbo.LeaveRecord WHERE EmployeeId = @E AND IsActive = 1 AND Status IN (N'Approved', N'Pending') AND ToDate >= @F AND FromDate <= @T
    ORDER BY CASE Status WHEN N'Approved' THEN 0 ELSE 1 END, FromDate, LeaveId`)).recordset;

  const wk = await weekOff.forEmployee(pool, employeeId, padFrom, padTo);
  const isOff = (d) => holidays.has(d) || wk.isOff(d);

  // Leave days (working days only), first application wins a date.
  const entries = new Map();
  for (const l of leaves) {
    for (let d = ymd(l.FromDate); d <= ymd(l.ToDate); d = addDays(d, 1)) {
      if (isOff(d) || entries.has(d)) continue;
      entries.set(d, { date: d, leaveId: l.LeaveId, type: l.LeaveType, status: l.Status, units: l.IsHalfDay ? 0.5 : 1, halfDay: !!l.IsHalfDay, sandwich: false });
    }
  }
  // Sandwich: off days between two full-day leave days (approved → charged; any pending side → pending).
  const near = (d, step) => { for (let i = 0, x = addDays(d, step); i < 31; i++, x = addDays(x, step)) if (!isOff(x)) return x; return null; };
  for (let d = padFrom; d <= padTo; d = addDays(d, 1)) {
    if (!isOff(d) || entries.has(d)) continue;
    const before = entries.get(near(d, -1)), after = entries.get(near(d, 1));
    if (!before || !after || before.halfDay || after.halfDay) continue;
    const status = before.status === "Approved" && after.status === "Approved" ? "Approved" : "Pending";
    entries.set(d, { date: d, leaveId: before.leaveId, type: before.type, status, units: 1, halfDay: false, sandwich: true,
      before: before.date, after: after.date, beforeLeaveId: before.leaveId, afterLeaveId: after.leaveId, offKind: holidays.has(d) ? "Holiday" : "Week off" });
  }

  const days = [...entries.values()].filter((e) => e.date >= from && e.date <= to).sort((a, b) => a.date.localeCompare(b.date));

  // Entitlement and deduction (approved only, in date order).
  const compOff = await hasCompOff(pool);
  const types = compOff ? [...PAID_TYPES, COMP_OFF] : PAID_TYPES;
  const entitled = {};
  if (compOff) entitled[COMP_OFF] = Number((await q().query(
    "SELECT ISNULL(SUM(Days), 0) AS D FROM dbo.CompOffRequest WHERE EmployeeId = @E AND Status = N'Approved' AND YEAR(WorkDate) = @Y")).recordset[0]?.D ?? 0);
  for (const t of PAID_TYPES) {
    const o = overrides.find((x) => x.LeaveType === t);
    const p = policy.find((x) => x.LeaveType === t);
    entitled[t] = o ? Number(o.Days) : entitlementFor(Number(p?.DaysPerYear ?? 0), emp.JoiningDate, year, cfg.serviceMonthsBefore);
  }
  const probationUntil = require("./probation").probationEnd(emp.JoiningDate, emp.ConfirmationDate);
  const left = { ...entitled };
  for (const e of days) {
    e.paid = 0; e.unpaid = 0;
    if (e.status !== "Approved") continue;
    if (e.type === "Unpaid") { e.unpaid = e.units; continue; }
    // No paid leave during probation (services/probation.js): Casual / Sick / Earned on a probation day is unpaid.
    if (PAID_TYPES.includes(e.type) && probationUntil && e.date <= probationUntil && !require("./probation").PAID_LEAVE_ON_PROBATION()) { e.unpaid = e.units; e.probation = true; continue; }
    e.balanceBefore = Math.max(left[e.type] ?? 0, 0);
    e.paid = Math.min(e.units, Math.max(left[e.type] ?? 0, 0));
    left[e.type] = (left[e.type] ?? 0) - e.paid;
    e.unpaid = e.units - e.paid;
  }

  // Monthly warning (approved first, then pending, each in date order).
  const perMonth = {};
  for (const e of [...days].sort((a, b) => (a.status === b.status ? 0 : a.status === "Approved" ? -1 : 1) || a.date.localeCompare(b.date))) {
    const m = e.date.slice(0, 7);
    const before = perMonth[m] ?? 0;
    perMonth[m] = before + e.units;
    e.overLimit = Math.max(0, Math.min(e.units, perMonth[m] - cfg.monthlyLimitDays));
  }

  const sum = (list, k) => half(list.reduce((t, e) => t + (e[k] ?? 0), 0));
  const balances = types.map((t) => {
    const mine = days.filter((e) => e.type === t);
    const used = sum(mine.filter((e) => e.status === "Approved"), "paid");
    const pending = sum(mine.filter((e) => e.status === "Pending"), "units");
    return { LeaveType: t, Entitled: entitled[t], Used: used, Pending: pending, Balance: Math.max(0, half(entitled[t] - used - pending)),
      UnpaidOverBalance: sum(mine, "unpaid") };
  });
  const unpaidTyped = days.filter((e) => e.type === "Unpaid");
  balances.push({ LeaveType: "Unpaid", Entitled: null, Used: sum(unpaidTyped.filter((e) => e.status === "Approved"), "units"),
    Pending: sum(unpaidTyped.filter((e) => e.status === "Pending"), "units"), Balance: null, UnpaidOverBalance: 0 });

  const byLeave = {};
  for (const e of days) {
    const b = (byLeave[e.leaveId] ??= { units: 0, paid: 0, unpaid: 0, sandwich: 0, overLimit: 0, overLimitDates: [], sandwichDates: [] });
    b.units += e.units; b.paid += e.paid; b.unpaid += e.unpaid;
    if (e.sandwich) { b.sandwich += e.units; b.sandwichDates.push(e.date); }
    if (e.overLimit > 0) { b.overLimit += e.overLimit; b.overLimitDates.push(e.date); }
  }
  const unpaidByMonth = {};
  for (const e of days) if (e.unpaid) unpaidByMonth[e.date.slice(0, 7)] = half((unpaidByMonth[e.date.slice(0, 7)] ?? 0) + e.unpaid);

  return { year, settings: cfg, entitled, balances, days, byLeave, unpaidByMonth, probationUntil };
}

/** Ledgers for many (employee, year) pairs, sharing policy / settings / holidays. */
async function ledgers(pool, pairs) {
  const cfg = await settings(pool);
  const policy = (await pool.request().query("SELECT LeaveType, DaysPerYear FROM dbo.LeavePolicy")).recordset;
  const out = new Map();
  for (const [employeeId, year] of pairs) out.set(`${employeeId}:${year}`, await ledger(pool, employeeId, year, { cfg, policy }));
  return out;
}

module.exports = { ledger, ledgers, settings, saveSettings, hasRules, entitlementFor, PAID_TYPES, COMP_OFF, hasCompOff };

/** Working days an application covers (holidays / week offs excluded; half day = 0.5). Stored as LeaveRecord.TotalDays. */
async function workingDays(pool, employeeId, from, to, halfDay) {
  if (halfDay) return 0.5;
  const wk = await weekOff.forEmployee(pool, employeeId, from, to);
  const hol = new Set((await pool.request().input("F", sql.Date, from).input("T", sql.Date, to)
    .query("SELECT HolidayDate FROM dbo.HolidayMaster WHERE IsActive = 1 AND HolidayDate BETWEEN @F AND @T")).recordset.map((h) => ymd(h.HolidayDate)));
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (!hol.has(d) && !wk.isOff(d)) n++;
  return n;
}
module.exports.workingDays = workingDays;
