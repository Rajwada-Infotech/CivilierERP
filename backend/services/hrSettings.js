"use strict";
/**
 * HR policy settings (migration 774) that Super Admin edits on HR and Payroll → Setup → HR Policy Settings.
 * get(key) is synchronous: values are held in memory and re-read from the database every minute (and right after a
 * save). Order: saved value → .env (old names, kept working) → built-in default.
 */
const { getPool, sql } = require("../db");

/** Every setting: group, label, help, unit, min / max and default. */
const DEFS = {
  probationMonths:        { group: "Probation", label: "Probation period", unit: "months", min: 0, max: 24, def: 6, env: "PROBATION_MONTHS",
    help: "From the joining date. Ends earlier if HR sets the Confirmation Date in Employee Master. 0 = no probation." },
  noticeProbationDays:    { group: "Probation", label: "Notice period during probation", unit: "days", min: 0, max: 180, def: 15, env: "NOTICE_PROBATION_DAYS",
    help: "Earliest last working day after a resignation, while on probation." },
  noticeDays:             { group: "Probation", label: "Notice period after confirmation", unit: "days", min: 0, max: 180, def: 30, env: "NOTICE_DAYS",
    help: "Earliest last working day after a resignation, for confirmed staff." },
  paidLeaveOnProbation:   { group: "Probation", label: "Paid leave during probation", unit: "yes/no", min: 0, max: 1, def: 0,
    help: "No = Casual / Sick / Earned taken during probation is unpaid." },
  lateDaysPerHalfDay:     { group: "Late & shift", label: "Late days for half a day", unit: "days", min: 1, max: 31, def: 3, env: "ATTENDANCE_LATE_DAYS_PER_HALF_DAY",
    help: "Payroll offers (unticked) half a day's deduction for every this many late days in the month." },
  blockCtcMismatch:       { group: "Payroll", label: "Stop salary above the CTC", unit: "yes/no", min: 0, max: 1, def: 1,
    help: "Yes = Payroll Run leaves out an employee whose salary structure adds up to more than their CTC, until it is corrected. No = they are paid, with a warning." },
  payrollSecondPerson:    { group: "Payroll", label: "Payroll approved by a second person", unit: "yes/no", min: 0, max: 1, def: 0,
    help: "Yes = the person who processed a payroll run can't approve it. No = anyone with the Payroll Approval right can." },
  trackingGapMinutes:     { group: "Tracking", label: "No location for (tracking gap)", unit: "minutes", min: 10, max: 240, def: 30,
    help: "A phone silent this long while punched in is recorded as a tracking gap and the employee is asked why." },
  gapAnswerHours:         { group: "Tracking", label: "Wait for the employee's reason", unit: "hours", min: 1, max: 72, def: 12,
    help: "A gap with no answer after this long counts as snap (a network gap goes to HR instead)." },
  askGapReason:           { group: "Tracking", label: "Ask the employee why tracking stopped", unit: "yes/no", min: 0, max: 1, def: 0,
    help: "No = the system decides each gap itself (from where the employee was before and after, and the phone's settings); HR can change it." },
  autoWorkMinutes:        { group: "Tracking", label: "Short gap counted as work", unit: "minutes", min: 0, max: 120, def: 15, env: "ATTENDANCE_AUTO_WORK_MIN",
    help: "A location-off / tracking gap shorter than this is counted as work automatically." },
  autoOfficeMaxMinutes:   { group: "Tracking", label: "In office before & after — count as work up to", unit: "minutes", min: 0, max: 600, def: 120, env: "ATTENDANCE_AUTO_OFFICE_MAX_MIN",
    help: "A gap with the employee in the office before and after, up to this long, counts as work." },
  tripMaxAccuracyM:       { group: "Tracking", label: "GPS accuracy needed to count as outside", unit: "metres", min: 10, max: 300, def: 50, env: "ATTENDANCE_TRIP_MAX_ACCURACY_M",
    help: "Readings rougher than this never open a trip outside or an office visit." },
  employeeSessionDays:    { group: "Employee app", label: "Stay signed in for", unit: "days", min: 1, max: 90, def: 30,
    help: "How long an Employee Portal / app sign-in lasts before the password (or quick-sign-in PIN) is needed again." },
  appointmentLetterMonths:{ group: "Letters", label: "Appointment letter after", unit: "months", min: 0, max: 24, def: 6,
    help: "Employees appear on Appointment Letters once they have completed this many months." },
};

let cache = {};
let loadedAt = 0;
let loading = null;
async function refresh(pool = getPool()) {
  if (loading) return loading;
  loading = (async () => {
    try {
      const t = (await pool.request().query("SELECT OBJECT_ID('dbo.HrPolicySetting', 'U') AS t")).recordset[0]?.t;
      if (!t) { cache = {}; return; }
      const r = await pool.request().query("SELECT SettingKey, Value, UpdatedBy, UpdatedAt FROM dbo.HrPolicySetting");
      cache = Object.fromEntries(r.recordset.map((x) => [x.SettingKey, { value: x.Value, by: x.UpdatedBy, at: x.UpdatedAt }]));
    } catch { /* keep the last values */ } finally { loadedAt = Date.now(); loading = null; }
  })();
  return loading;
}
function get(key) {
  const d = DEFS[key];
  if (!d) throw new Error(`Unknown HR setting ${key}`);
  if (Date.now() - loadedAt > 60_000) void Promise.resolve().then(() => refresh()).catch(() => {});
  const saved = cache[key]?.value;
  const n = Number(saved ?? (d.env ? process.env[d.env] : undefined));
  return Number.isFinite(n) && n >= d.min && n <= d.max ? n : d.def;
}

async function list(pool) {
  await refresh(pool);
  return Object.entries(DEFS).map(([key, d]) => ({
    key, group: d.group, label: d.label, help: d.help, unit: d.unit, min: d.min, max: d.max, default: d.def,
    value: get(key), saved: cache[key] != null, updatedBy: cache[key]?.by ?? null, updatedAt: cache[key]?.at ? new Date(cache[key].at).toISOString() : null,
  }));
}

async function save(pool, values, actor) {
  const t = (await pool.request().query("SELECT OBJECT_ID('dbo.HrPolicySetting', 'U') AS t")).recordset[0]?.t;
  if (!t) { const e = new Error("HR policy settings aren't set up on the server yet (migration 774)."); e.status = 503; throw e; }
  for (const [key, raw] of Object.entries(values || {})) {
    const d = DEFS[key];
    if (!d) continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < d.min || n > d.max) {
      const e = new Error(`${d.label}: enter a whole number from ${d.min} to ${d.max}.`); e.status = 400; throw e;
    }
    await pool.request().input("K", sql.NVarChar(60), key).input("V", sql.NVarChar(200), String(n)).input("B", sql.NVarChar(150), actor || null).query(`
      MERGE dbo.HrPolicySetting WITH (HOLDLOCK) AS t USING (SELECT @K AS SettingKey) s ON t.SettingKey = s.SettingKey
      WHEN MATCHED THEN UPDATE SET Value = @V, UpdatedBy = @B, UpdatedAt = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (SettingKey, Value, UpdatedBy) VALUES (@K, @V, @B);`);
  }
  loadedAt = 0;
  return list(pool);
}

module.exports = { DEFS, get, list, save, refresh };
