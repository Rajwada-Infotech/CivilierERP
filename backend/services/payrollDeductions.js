"use strict";
/**
 * Employee-wise attendance & leave deductions for a payroll run (migration 748).
 *
 * Nothing is deducted automatically: every reason found for an employee becomes one row in PayrollRunDeduction with
 * Selected = 0. HR ticks the ones that apply (or overrides an amount, with a reason); only selected rows reduce net pay.
 * Every choice is written to PayrollRunDeductionAudit.
 *
 * Reasons (one checkbox each): UnpaidLeave · Absent · HalfDay · Sandwich · ExcessBreak · AutoPunchOut · Other (added by HR).
 * AutoPunchOut (migration 754): days the employee didn't punch out and the server punched them out at 11:59 PM with the
 * last time GPS saw them at work. Those days count as worked, so each is offered at one day — HR decides.
 * A date is charged by at most one reason, and never for more than one day in total:
 *   sandwich / unpaid leave / unpaid half day come from the leave ledger (approved leave only);
 *   a working day with approved leave is never "absent"; an approved half day with no punch adds a 0.5-day absence.
 *
 * Per-day salary = gross ÷ (days in the month | 30 | 26) — PayrollRun.PerDayBasis.
 * Per-minute salary (excess break) = per-day ÷ (WorkHoursPerDay × 60).
 */
const { sql } = require("../db");
const leaveLedger = require("./leaveLedger");
const weekOff = require("./weekOff");
const autoOut = require("./autoPunchOut");
const employment = require("./payrollEmployment");

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const addDays = (s, n) => ymd(new Date(new Date(`${s}T00:00:00Z`).getTime() + n * 86400000));
const money = (n) => Math.round(n * 100) / 100;
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const CATEGORIES = ["UnpaidLeave", "Absent", "HalfDay", "Sandwich", "ExcessBreak", "AutoPunchOut", "Late", "Other"];
const LABELS = { UnpaidLeave: "Unpaid leave", Absent: "Absent days", HalfDay: "Half-day leave", Sandwich: "Sandwich leave", ExcessBreak: "Excess break time", AutoPunchOut: "Did not punch out", Late: "Late in", Other: "Other" };
const istTime = (d) => new Date(d).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

class DeductionError extends Error { constructor(m, s = 400) { super(m); this.status = s; } }

let known = false;
async function ready(pool) {
  if (known) return true;
  known = !!(await pool.request().query("SELECT OBJECT_ID('dbo.PayrollRunDeduction', 'U') AS t")).recordset[0].t;
  return known;
}

function rates(run, gross) {
  const daysInMonth = new Date(Date.UTC(run.PeriodYear, run.PeriodMonth, 0)).getUTCDate();
  const basisDays = run.PerDayBasis === "30" ? 30 : run.PerDayBasis === "26" ? 26 : daysInMonth;
  const perDay = Number(gross) / basisDays;
  const perMinute = perDay / (Number(run.WorkHoursPerDay || 8) * 60);
  return { basisDays, daysInMonth, perDay: money(perDay), perMinute: Math.round(perMinute * 10000) / 10000, rawPerDay: perDay, rawPerMinute: perMinute };
}

// Late days that make half a day (ATTENDANCE_LATE_DAYS_PER_HALF_DAY, default 3).
const LATE_DAYS = () => require("./hrSettings").get("lateDaysPerHalfDay"); // HR Policy Settings

/**
 * Every possible deduction reason for one employee in the run's month. gross = the full month's gross (the per-day
 * rate). work = the dates employed in the month: days outside them are already unpaid, so they are never deducted.
 */
async function detect(pool, run, employeeId, gross, work) {
  const p = employment.period(run);
  const from = work?.from ?? p.from;
  const to = work?.to ?? p.to;
  const lastCounted = to < istToday() ? to : addDays(istToday(), -1); // future days are never absent
  const r = rates(run, gross);
  const q = () => pool.request().input("E", sql.Int, employeeId).input("F", sql.Date, from).input("T", sql.Date, to);
  const wo = (await weekOff.hasWeekOff(pool)) ? "WeekOffDays" : "CAST(NULL AS NVARCHAR(20)) AS WeekOffDays";
  const emp = (await q().query(`SELECT JoiningDate, ${wo} FROM dbo.EmployeeMaster WHERE EmployeeId = @E`)).recordset[0];
  const punches = new Map((await q().query("SELECT AttendanceId, AttendanceDate, InTime, OutTime FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND AttendanceDate BETWEEN @F AND @T")).recordset.map((p) => [ymd(p.AttendanceDate), p]));
  const hr = new Map((await q().query("SELECT AttendanceDate, Status, Remarks, Source FROM dbo.AttendanceRecord WHERE EmployeeId = @E AND IsActive = 1 AND AttendanceDate BETWEEN @F AND @T")).recordset.map((h) => [ymd(h.AttendanceDate), h]));
  const holidays = new Map((await q().query("SELECT HolidayDate, HolidayName FROM dbo.HolidayMaster WHERE IsActive = 1 AND HolidayDate BETWEEN @F AND @T")).recordset.map((h) => [ymd(h.HolidayDate), h.HolidayName]));
  // Applications touching the month (any status) — to explain absences ("leave pending", "leave rejected").
  const apps = (await q().query("SELECT LeaveId, LeaveType, FromDate, ToDate, Status, Reason, HrRemarks FROM dbo.LeaveRecord WHERE EmployeeId = @E AND IsActive = 1 AND ToDate >= @F AND FromDate <= @T")).recordset;
  const book = await leaveLedger.ledger(pool, employeeId, run.PeriodYear);
  const leaveDays = (book?.days ?? []).filter((d) => d.date >= from && d.date <= to);
  const approvedOn = new Map(leaveDays.filter((d) => d.status === "Approved").map((d) => [d.date, d]));
  const wk = await weekOff.forEmployee(pool, employeeId, from, to);
  const isOff = (d) => holidays.has(d) || wk.isOff(d);
  const joined = emp?.JoiningDate ? ymd(emp.JoiningDate) : null;
  const balanceOf = (t) => book?.balances.find((b) => b.LeaveType === t);
  const appsOn = (d) => apps.filter((a) => ymd(a.FromDate) <= d && ymd(a.ToDate) >= d);

  const charged = new Map(); // date → days already charged (never more than 1 per date)
  const claim = (date, days) => { const left = Math.max(0, 1 - (charged.get(date) ?? 0)); const take = Math.min(left, days); charged.set(date, (charged.get(date) ?? 0) + take); return take; };
  const items = [];
  const push = (category, title, days, minutes, amount, detail) => items.push({ category, itemKey: category, title, days: Math.round(days * 100) / 100, minutes, amount: money(amount), detail });

  // D. Sandwich (approved, charged days only).
  const sandwich = leaveDays.filter((d) => d.sandwich && d.status === "Approved");
  if (sandwich.length) {
    const rows = sandwich.map((d) => ({
      date: d.date, kind: d.offKind === "Holiday" ? `Holiday — ${holidays.get(d.date) ?? "holiday"}` : "Week off",
      leaveBefore: d.before, leaveAfter: d.after, leaveIdBefore: d.beforeLeaveId, leaveIdAfter: d.afterLeaveId, leaveType: d.type,
      paidFromOwnLeave: d.paid, unpaid: claim(d.date, d.unpaid),
    }));
    const unpaidDays = rows.reduce((t, x) => t + x.unpaid, 0);
    push("Sandwich", `Sandwich leave — ${rows.length} holiday / week-off day(s) counted as leave`, unpaidDays, 0, unpaidDays * r.rawPerDay, {
      dates: rows, totalCharged: rows.length, paidFromOwnLeave: rows.reduce((t, x) => t + x.paidFromOwnLeave, 0), unpaidDays,
      note: unpaidDays ? "Only the days not covered by the own-leave balance are deducted." : "All sandwich days were covered by the own-leave balance — nothing to deduct.",
    });
  }

  // A. Unpaid leave (approved full days that are unpaid: Unpaid type or beyond the balance).
  const unpaidFull = leaveDays.filter((d) => d.status === "Approved" && !d.sandwich && !d.halfDay && d.unpaid > 0);
  if (unpaidFull.length) {
    const rows = unpaidFull.map((d) => ({
      date: d.date, leaveId: d.leaveId, leaveType: d.type, application: "Approved", dayType: "Full Day", days: claim(d.date, d.unpaid),
      ownBalanceBefore: d.type === "Unpaid" ? null : d.balanceBefore ?? 0,
      reason: d.type === "Unpaid" ? "Applied as Unpaid leave" : `${d.type} balance exhausted (${d.balanceBefore ?? 0} day(s) left before this day)`,
    }));
    const days = rows.reduce((t, x) => t + x.days, 0);
    push("UnpaidLeave", `Unpaid leave — ${days} day(s)`, days, 0, days * r.rawPerDay, {
      dates: rows, ownBalance: (book?.balances ?? []).filter((b) => b.Entitled != null).map((b) => ({ type: b.LeaveType, entitled: b.Entitled, used: b.Used, balance: b.Balance })),
    });
  }

  // C. Half-day leave (all half days shown; only unpaid approved halves are deducted).
  const halves = leaveDays.filter((d) => d.halfDay);
  if (halves.length) {
    const rows = halves.map((d) => ({ date: d.date, leaveId: d.leaveId, leaveType: d.type, status: d.status, paidFromOwnLeave: d.paid ?? 0, unpaid: d.status === "Approved" ? claim(d.date, d.unpaid) : 0 }));
    const approved = rows.filter((x) => x.status === "Approved").length;
    const unpaidDays = rows.reduce((t, x) => t + x.unpaid, 0);
    push("HalfDay", `Half-day leave — ${approved} approved half day(s)${rows.length > approved ? `, ${rows.length - approved} pending` : ""}`, unpaidDays, 0, unpaidDays * r.rawPerDay, {
      dates: rows, approvedHalfDays: approved, combinedFullDays: Math.floor(approved / 2) + (approved % 2 ? 0.5 : 0),
      note: `${approved} approved half day(s) = ${approved / 2} day(s) of leave${approved >= 2 ? " (every two half days combined into one full day)" : ""}. Pending half days are not deducted.`
        + (unpaidDays ? ` ${unpaidDays} day(s) are beyond the own-leave balance.` : " All are covered by the own-leave balance."),
    });
  }

  // B. Absent days: past working days, on/after joining, with no punch and no approved leave (HR "Absent" also counts).
  const absent = [];
  for (let d = from; d <= lastCounted; d = addDays(d, 1)) {
    if (joined && d < joined) continue;
    const h = hr.get(d), p = punches.get(d), lv = approvedOn.get(d);
    let days = 0, why = null;
    if (h?.Status === "Absent") { days = 1; why = "HR marked Absent"; }
    else if (h?.Status === "Incomplete" || (p && !p.OutTime && (!h || (h.Status === "Present" && h.Source !== "Manual")) && d < istToday())) { days = 1; why = "Punch out missing (no approved punch-out request)"; }
    else if (h && ["Present", "On Leave", "Holiday", "Week Off"].includes(h.Status)) continue;
    else if (h?.Status === "Half Day" && !lv) { days = 0.5; why = "HR marked Half Day (no leave for the other half)"; }
    else if (isOff(d) || p) continue;
    else if (lv && lv.halfDay) { days = 0.5; why = "Approved half-day leave, but no punch for the other half"; }
    else if (lv) continue;
    else { days = 1; why = "No punch and no approved leave"; }
    const take = claim(d, days);
    if (!take) continue;
    const a = appsOn(d).filter((x) => x.Status !== "Approved");
    absent.push({
      date: d, days: take, punch: p ? `In ${new Date(p.InTime).toISOString().slice(11, 16)} UTC${p.OutTime ? "" : ", no Out"}` : "No punch in / out",
      leaveApplication: a.length ? a.map((x) => `${x.LeaveType} leave ${x.Status.toLowerCase()} (#${x.LeaveId})`).join("; ") : "No leave application",
      reason: [why, h?.Remarks, ...a.map((x) => x.Reason && `Employee's reason: ${x.Reason}`), ...a.map((x) => x.HrRemarks && `HR: ${x.HrRemarks}`)].filter(Boolean).join(" · "),
    });
  }
  if (absent.length) {
    const days = absent.reduce((t, x) => t + x.days, 0);
    push("Absent", `Absent — ${days} day(s)`, days, 0, days * r.rawPerDay, {
      dates: absent, note: "Pending or rejected leave does not cover a day — check the application before selecting.",
    });
  }

  // F. Auto punch-out: not punched out; Out set to the last time GPS saw them at work, so the day counts as worked.
  // Offered at one day per date (what a missed punch-out was offered as before) — HR ticks it or overrides the amount.
  if (await autoOut.isReady(pool)) {
    const auto = (await q().query(`
      SELECT AttendanceDate, InTime, OutTime, AutoOutNote, MissedOutReason, IsHrEdited FROM dbo.EmployeeAttendance
      WHERE EmployeeId = @E AND AttendanceDate BETWEEN @F AND @T AND AutoOutAt IS NOT NULL AND OutTime IS NOT NULL
      ORDER BY AttendanceDate`)).recordset;
    const rows = [];
    for (const p of auto) {
      const d = ymd(p.AttendanceDate);
      const take = claim(d, 1);
      if (!take) continue; // already charged by leave / absence
      rows.push({
        date: d, punch: `In ${istTime(p.InTime)} – Out ${istTime(p.OutTime)} (auto)`,
        hours: Math.round(((new Date(p.OutTime) - new Date(p.InTime)) / 3_600_000) * 100) / 100,
        howOutWasSet: p.AutoOutNote || null, employeeReason: p.MissedOutReason || null, hrCorrected: !!p.IsHrEdited, days: take,
      });
    }
    if (rows.length) {
      const days = rows.reduce((t, x) => t + x.days, 0);
      push("AutoPunchOut", `Auto punch-out — ${rows.length} day(s) not punched out`, days, 0, days * r.rawPerDay, {
        dates: rows, workHoursPerDay: Number(run.WorkHoursPerDay || 8),
        note: "The employee didn't punch out; Out was set to the last time GPS saw them at work and the day counts as worked. "
          + "Tick to deduct, or override the amount (e.g. half a day) — check the hours and the employee's reason first.",
      });
    }
  }

  // H. Late In (migrations 769 / 770): every LATE_DAYS late days = half a day. Offered unticked — HR ticks it to deduct.
  const hasShift = !!(await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeAttendance', 'ShiftIn') AS c")).recordset[0]?.c;
  const lateRows = hasShift ? (await q().query(`
    SELECT AttendanceId, CONVERT(char(10), AttendanceDate, 23) AS AttendanceDate, InTime, OutTime, ShiftId, ShiftIn, ShiftOut, GraceMinutes
    FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND ShiftIn IS NOT NULL AND AttendanceDate BETWEEN @F AND @T
    ORDER BY AttendanceDate`)).recordset : [];
  const { shiftFigures } = require("./employeeAttendance");
  const late = lateRows.map((p) => ({ p, f: shiftFigures(p, new Date(p.InTime), p.OutTime ? new Date(p.OutTime) : null) }))
    .filter((x) => x.f.lateMinutes > 0);
  if (late.length) {
    const per = LATE_DAYS();
    const rows = late.map((x, i) => {
      const nth = i + 1;
      const charges = nth % per === 0; // the 3rd, 6th, ... late day carries the half day
      return {
        date: x.p.AttendanceDate, punchIn: istTime(x.p.InTime), shift: `${x.f.shift.in}–${x.f.shift.out}`, graceMinutes: x.f.shift.graceMinutes,
        lateMinutes: x.f.lateMinutes, count: nth, days: charges ? claim(x.p.AttendanceDate, 0.5) : 0,
      };
    });
    const days = rows.reduce((t, x) => t + x.days, 0);
    push("Late", `Late In — ${late.length} late day(s)${days ? ` = ${days} day(s)` : ` (under ${per}, nothing to deduct)`}`, days, 0, days * r.rawPerDay, {
      dates: rows, lateDays: late.length, perHalfDay: per,
      note: `Every ${per} late days = half a day. Late = Punch In after the shift start + grace. Tick to deduct for this employee, or override the amount.`,
    });
  }

  // E. Excess break time (finished breaks beyond the allowed minutes).
  const brk = (await q().query(`
    SELECT a.AttendanceDate, b.BreakType, b.AllowedMinutes, DATEDIFF(SECOND, b.BreakStart, b.BreakEnd) AS Sec
    FROM dbo.EmployeeAttendance a JOIN dbo.EmployeeAttendanceBreak b ON b.AttendanceId = a.AttendanceId
    WHERE a.EmployeeId = @E AND a.AttendanceDate BETWEEN @F AND @T AND b.BreakEnd IS NOT NULL AND b.AllowedMinutes IS NOT NULL
      AND DATEDIFF(SECOND, b.BreakStart, b.BreakEnd) > b.AllowedMinutes * 60
    ORDER BY a.AttendanceDate, b.BreakStart`).catch(() => ({ recordset: [] }))).recordset;
  if (brk.length) {
    const rows = brk.map((b) => ({ date: ymd(b.AttendanceDate), breakType: b.BreakType || "Break", allowedMinutes: b.AllowedMinutes, actualMinutes: Math.round(b.Sec / 60), extraMinutes: Math.round(b.Sec / 60) - b.AllowedMinutes }));
    const minutes = rows.reduce((t, x) => t + Math.max(0, x.extraMinutes), 0);
    if (minutes > 0) push("ExcessBreak", `Excess break time — ${minutes} min`, 0, minutes, minutes * r.rawPerMinute, {
      dates: rows, totalExtraMinutes: minutes, perMinute: r.perMinute, note: "Deduct only if company policy allows deduction for extra break time.",
    });
  }

  return { items, rates: r };
}

/** Selected deductions → PayrollRunEmployee.AttendanceDeduction / TotalEmployeeDeduction / NetSalary. */
async function applyTotals(conn, runId, employeeId) {
  await conn.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId).query(`
    DECLARE @d DECIMAL(18, 2) = ISNULL((SELECT SUM(COALESCE(OverrideAmount, Amount)) FROM dbo.PayrollRunDeduction WHERE PayrollRunId = @R AND EmployeeId = @E AND Selected = 1), 0);
    UPDATE dbo.PayrollRunEmployee SET
      AttendanceDeduction = @d,
      TotalEmployeeDeduction = ISNULL(StructureDeduction, TotalEmployeeDeduction) + @d,
      NetSalary = ISNULL(StructureNetSalary, NetSalary) - @d
    WHERE PayrollRunId = @R AND EmployeeId = @E`);
}

async function audit(conn, a) {
  await conn.request().input("R", sql.Int, a.runId).input("E", sql.Int, a.employeeId).input("D", sql.Int, a.deductionId ?? null)
    .input("C", sql.NVarChar(20), a.category ?? null).input("A", sql.NVarChar(30), a.action)
    .input("O", sql.NVarChar(400), a.oldValue == null ? null : String(a.oldValue).slice(0, 400)).input("N", sql.NVarChar(400), a.newValue == null ? null : String(a.newValue).slice(0, 400))
    .input("Why", sql.NVarChar(500), a.reason ?? null).input("By", sql.Int, a.user?.userId ?? null).input("ByName", sql.NVarChar(150), a.user?.name || a.user?.email || null)
    .query(`INSERT INTO dbo.PayrollRunDeductionAudit (PayrollRunId, EmployeeId, DeductionId, Category, Action, OldValue, NewValue, Reason, ChangedBy, ChangedByName)
            VALUES (@R, @E, @D, @C, @A, @O, @N, @Why, @By, @ByName)`);
}

/**
 * Store detected reasons: new ones arrive unselected; existing ones keep HR's selection and override, with fresh
 * days / amount / details; reasons no longer found are removed (logged if HR had selected them). Other stays.
 */
async function sync(conn, runId, employeeId, items, user) {
  const existing = (await conn.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId)
    .query("SELECT DeductionId, Category, ItemKey, Selected, Amount FROM dbo.PayrollRunDeduction WHERE PayrollRunId = @R AND EmployeeId = @E")).recordset;
  for (const it of items) {
    const ex = existing.find((x) => x.ItemKey === it.itemKey);
    const req = conn.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId).input("C", sql.NVarChar(20), it.category).input("K", sql.NVarChar(60), it.itemKey)
      .input("Days", sql.Decimal(6, 2), it.days).input("Min", sql.Int, it.minutes).input("Amt", sql.Decimal(18, 2), it.amount)
      .input("Title", sql.NVarChar(200), it.title).input("Detail", sql.NVarChar(sql.MAX), JSON.stringify(it.detail));
    if (ex) {
      await req.input("Id", sql.Int, ex.DeductionId).query("UPDATE dbo.PayrollRunDeduction SET Days = @Days, Minutes = @Min, Amount = @Amt, Title = @Title, Detail = @Detail, UpdatedAt = SYSUTCDATETIME() WHERE DeductionId = @Id");
      if (ex.Selected && Number(ex.Amount) !== it.amount) await audit(conn, { runId, employeeId, deductionId: ex.DeductionId, category: it.category, action: "Recalculated", oldValue: ex.Amount, newValue: it.amount, reason: "Attendance / leave data changed on re-processing", user });
    } else {
      await req.query("INSERT INTO dbo.PayrollRunDeduction (PayrollRunId, EmployeeId, Category, ItemKey, Days, Minutes, Amount, Title, Detail, Selected) VALUES (@R, @E, @C, @K, @Days, @Min, @Amt, @Title, @Detail, 0)");
    }
  }
  for (const ex of existing) {
    if (ex.Category === "Other" || items.some((i) => i.itemKey === ex.ItemKey)) continue;
    await conn.request().input("Id", sql.Int, ex.DeductionId).query("DELETE FROM dbo.PayrollRunDeduction WHERE DeductionId = @Id");
    if (ex.Selected) await audit(conn, { runId, employeeId, category: ex.Category, action: "Removed", oldValue: ex.Amount, reason: "No longer found in attendance / leave on re-processing", user });
  }
  await applyTotals(conn, runId, employeeId);
}

async function loadRun(pool, runId) {
  const run = (await pool.request().input("Id", sql.Int, runId).query("SELECT PayrollRunId, CompanyId, PeriodMonth, PeriodYear, Status, ProcessedAt, PerDayBasis, WorkHoursPerDay FROM dbo.PayrollRun WHERE PayrollRunId = @Id")).recordset[0];
  if (!run) throw new DeductionError("Payroll run not found", 404);
  return run;
}
const editable = (run) => {
  if (run.Status === "Locked") throw new DeductionError("This payroll run is locked — deductions can't be changed.");
  if (run.Status === "Approved") throw new DeductionError("This payroll run is approved — send it back first to change it.");
};
/** Holds the run for the rest of the transaction, so it can't be approved or locked while a deduction changes. */
async function holdRun(tx, runId) {
  const run = (await tx.request().input("Id", sql.Int, runId).query("SELECT Status FROM dbo.PayrollRun WITH (UPDLOCK, HOLDLOCK) WHERE PayrollRunId = @Id")).recordset[0];
  if (!run) throw new DeductionError("Payroll run not found", 404);
  editable(run);
  return run;
}

async function employeeRow(pool, runId, employeeId) {
  const pre = (await pool.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId).query(`
    SELECT pre.EmployeeId, e.EmployeeName, e.EmployeeCode, pre.GrossSalary, ${(await employment.hasColumns(pool)) ? "pre.FullMonthGross," : ""} pre.StructureDeduction, pre.StructureNetSalary, pre.AttendanceDeduction, pre.TotalEmployeeDeduction, pre.NetSalary
    FROM dbo.PayrollRunEmployee pre JOIN dbo.EmployeeMaster e ON e.EmployeeId = pre.EmployeeId WHERE pre.PayrollRunId = @R AND pre.EmployeeId = @E`)).recordset[0];
  if (!pre) throw new DeductionError("This employee is not in the run — process the run first.", 404);
  return pre;
}

/** The deduction screen for one employee: reasons, rates and the salary summary. */
async function view(pool, runId, employeeId) {
  const run = await loadRun(pool, runId);
  const pre = await employeeRow(pool, runId, employeeId);
  const rows = (await pool.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId).query(`
    SELECT DeductionId, Category, ItemKey, Days, Minutes, Amount, OverrideAmount, OverrideReason, Selected, Title, Detail, Remarks, UpdatedAt
    FROM dbo.PayrollRunDeduction WHERE PayrollRunId = @R AND EmployeeId = @E`)).recordset;
  const items = rows.map((x) => ({
    id: x.DeductionId, category: x.Category, title: x.Title, days: Number(x.Days), minutes: x.Minutes, amount: Number(x.Amount),
    overrideAmount: x.OverrideAmount == null ? null : Number(x.OverrideAmount), overrideReason: x.OverrideReason, selected: !!x.Selected,
    effective: Number(x.OverrideAmount ?? x.Amount), detail: x.Detail ? JSON.parse(x.Detail) : null, remarks: x.Remarks,
  })).sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.id - b.id);
  const sel = (c) => money(items.filter((i) => i.selected && i.category === c).reduce((t, i) => t + i.effective, 0));
  const gross = Number(pre.GrossSalary);
  const structureDeduction = Number(pre.StructureDeduction ?? pre.TotalEmployeeDeduction - pre.AttendanceDeduction);
  const attendance = money(items.filter((i) => i.selected).reduce((t, i) => t + i.effective, 0));
  return {
    run: { id: run.PayrollRunId, month: run.PeriodMonth, year: run.PeriodYear, status: run.Status, perDayBasis: run.PerDayBasis, workHoursPerDay: Number(run.WorkHoursPerDay) },
    employee: { id: pre.EmployeeId, name: pre.EmployeeName, code: pre.EmployeeCode },
    rates: rates(run, Number(pre.FullMonthGross ?? gross)),
    items,
    summary: {
      gross, structureDeduction,
      unpaidLeave: sel("UnpaidLeave"), absent: sel("Absent"), halfDay: sel("HalfDay"), sandwich: sel("Sandwich"), excessBreak: sel("ExcessBreak"), autoPunchOut: sel("AutoPunchOut"), late: sel("Late"), other: sel("Other"),
      attendanceDeduction: attendance, totalDeduction: money(structureDeduction + attendance),
      net: money(Number(pre.StructureNetSalary ?? pre.NetSalary + pre.AttendanceDeduction) - attendance),
    },
  };
}

async function refresh(pool, runId, employeeId, user) {
  const run = await loadRun(pool, runId); editable(run);
  const pre = await employeeRow(pool, runId, employeeId);
  // A top-up in a supplementary run adds to a salary already paid: the month's attendance was dealt with there.
  const top = (await require("./payrollAdjustments").ready(pool)) && (await pool.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId).query("SELECT IsTopUp FROM dbo.PayrollRunEmployee WHERE PayrollRunId = @R AND EmployeeId = @E")).recordset[0]?.IsTopUp;
  const work = await employment.forEmployee(pool, run, employeeId);
  const { items } = top ? { items: [] } : await detect(pool, run, employeeId, pre.FullMonthGross ?? pre.GrossSalary, work?.include ? work : undefined);
  const tx = pool.transaction(); await tx.begin();
  try { await holdRun(tx, runId); await sync(tx, runId, employeeId, items, user); await tx.commit(); } catch (e) { await tx.rollback().catch(() => {}); throw e; }
  return view(pool, runId, employeeId);
}

async function getItem(pool, runId, deductionId) {
  const it = (await pool.request().input("R", sql.Int, runId).input("Id", sql.Int, deductionId)
    .query("SELECT DeductionId, EmployeeId, Category, Selected, Amount, OverrideAmount, OverrideReason, Title FROM dbo.PayrollRunDeduction WHERE PayrollRunId = @R AND DeductionId = @Id")).recordset[0];
  if (!it) throw new DeductionError("Deduction not found", 404);
  return it;
}

/** Tick / untick, or override the amount (reason required) / clear the override. */
async function update(pool, runId, deductionId, body, user) {
  const run = await loadRun(pool, runId); editable(run);
  const it = await getItem(pool, runId, deductionId);
  const tx = pool.transaction(); await tx.begin();
  try {
    await holdRun(tx, runId);
    if (typeof body.selected === "boolean" && body.selected !== !!it.Selected) {
      await tx.request().input("Id", sql.Int, deductionId).input("S", sql.Bit, body.selected ? 1 : 0).input("U", sql.Int, user?.userId ?? null)
        .query("UPDATE dbo.PayrollRunDeduction SET Selected = @S, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE DeductionId = @Id");
      await audit(tx, { runId, employeeId: it.EmployeeId, deductionId, category: it.Category, action: body.selected ? "Selected" : "Unselected",
        oldValue: it.Selected ? "selected" : "not selected", newValue: `${body.selected ? "selected" : "not selected"} · ₹${Number(it.OverrideAmount ?? it.Amount)}`, reason: body.reason || null, user });
    }
    if (body.overrideAmount !== undefined) {
      const clear = body.overrideAmount === null || body.overrideAmount === "";
      const amt = clear ? null : Number(body.overrideAmount);
      const reason = String(body.overrideReason ?? "").trim();
      if (!clear && (!Number.isFinite(amt) || amt < 0)) throw new DeductionError("Enter a valid amount (0 or more).");
      if (!reason) throw new DeductionError("A reason is required to override or clear an override.");
      await tx.request().input("Id", sql.Int, deductionId).input("A", sql.Decimal(18, 2), amt).input("Why", sql.NVarChar(500), clear ? null : reason.slice(0, 500)).input("U", sql.Int, user?.userId ?? null)
        .query("UPDATE dbo.PayrollRunDeduction SET OverrideAmount = @A, OverrideReason = @Why, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE DeductionId = @Id");
      await audit(tx, { runId, employeeId: it.EmployeeId, deductionId, category: it.Category, action: clear ? "OverrideCleared" : "Override",
        oldValue: `₹${Number(it.OverrideAmount ?? it.Amount)}`, newValue: clear ? `₹${Number(it.Amount)} (calculated)` : `₹${amt}`, reason, user });
    }
    await applyTotals(tx, runId, it.EmployeeId);
    await tx.commit();
  } catch (e) { await tx.rollback().catch(() => {}); throw e; }
  return view(pool, runId, it.EmployeeId);
}

async function addOther(pool, runId, employeeId, body, user) {
  const run = await loadRun(pool, runId); editable(run);
  await employeeRow(pool, runId, employeeId);
  const reason = String(body.reason ?? "").trim(), remarks = String(body.remarks ?? "").trim(), details = String(body.details ?? "").trim();
  const amount = Number(body.amount);
  if (!reason) throw new DeductionError("Enter the deduction reason.");
  if (!remarks) throw new DeductionError("HR remarks are required.");
  if (!Number.isFinite(amount) || amount <= 0) throw new DeductionError("Enter an amount greater than 0.");
  const tx = pool.transaction(); await tx.begin();
  try {
    await holdRun(tx, runId);
    const key = `Other:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    const id = (await tx.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId).input("K", sql.NVarChar(60), key).input("Amt", sql.Decimal(18, 2), money(amount))
      .input("T", sql.NVarChar(200), reason.slice(0, 200)).input("Rm", sql.NVarChar(500), remarks.slice(0, 500)).input("D", sql.NVarChar(sql.MAX), JSON.stringify({ supportingDetails: details || null }))
      .input("U", sql.Int, user?.userId ?? null)
      .query("INSERT INTO dbo.PayrollRunDeduction (PayrollRunId, EmployeeId, Category, ItemKey, Amount, Title, Remarks, Detail, Selected, UpdatedBy) OUTPUT INSERTED.DeductionId VALUES (@R, @E, N'Other', @K, @Amt, @T, @Rm, @D, 1, @U)")).recordset[0].DeductionId;
    await audit(tx, { runId, employeeId, deductionId: id, category: "Other", action: "OtherAdded", newValue: `${reason} · ₹${money(amount)}`, reason: remarks, user });
    await applyTotals(tx, runId, employeeId);
    await tx.commit();
  } catch (e) { await tx.rollback().catch(() => {}); throw e; }
  return view(pool, runId, employeeId);
}

async function removeOther(pool, runId, deductionId, body, user) {
  const run = await loadRun(pool, runId); editable(run);
  const it = await getItem(pool, runId, deductionId);
  if (it.Category !== "Other") throw new DeductionError("Only deductions added by HR can be removed — untick the others instead.");
  const reason = String(body?.reason ?? "").trim();
  if (!reason) throw new DeductionError("A reason is required to remove a deduction.");
  const tx = pool.transaction(); await tx.begin();
  try {
    await holdRun(tx, runId);
    await tx.request().input("Id", sql.Int, deductionId).query("DELETE FROM dbo.PayrollRunDeduction WHERE DeductionId = @Id");
    await audit(tx, { runId, employeeId: it.EmployeeId, category: "Other", action: "OtherRemoved", oldValue: `${it.Title} · ₹${Number(it.OverrideAmount ?? it.Amount)}`, reason, user });
    await applyTotals(tx, runId, it.EmployeeId);
    await tx.commit();
  } catch (e) { await tx.rollback().catch(() => {}); throw e; }
  return view(pool, runId, it.EmployeeId);
}

/** Per-day basis / work hours for the whole run: recalculates every employee's detected amounts. */
async function setBasis(pool, runId, body, user) {
  const run = await loadRun(pool, runId); editable(run);
  const basis = ["MonthDays", "30", "26"].includes(body.perDayBasis) ? body.perDayBasis : run.PerDayBasis;
  const hours = body.workHoursPerDay == null ? Number(run.WorkHoursPerDay) : Number(body.workHoursPerDay);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24) throw new DeductionError("Work hours per day must be between 0 and 24.");
  await pool.request().input("Id", sql.Int, runId).input("B", sql.NVarChar(12), basis).input("H", sql.Decimal(4, 1), hours)
    .query("UPDATE dbo.PayrollRun SET PerDayBasis = @B, WorkHoursPerDay = @H WHERE PayrollRunId = @Id");
  const emps = (await pool.request().input("R", sql.Int, runId).query("SELECT EmployeeId FROM dbo.PayrollRunEmployee WHERE PayrollRunId = @R")).recordset;
  for (const e of emps) {
    await audit(pool, { runId, employeeId: e.EmployeeId, action: "BasisChanged", oldValue: `${run.PerDayBasis} · ${run.WorkHoursPerDay} h`, newValue: `${basis} · ${hours} h`, user });
    await refresh(pool, runId, e.EmployeeId, user);
  }
  return { perDayBasis: basis, workHoursPerDay: hours };
}

async function history(pool, runId, employeeId) {
  return (await pool.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId).query(`
    SELECT AuditId, Category, Action, OldValue, NewValue, Reason, ChangedByName, ChangedAt FROM dbo.PayrollRunDeductionAudit
    WHERE PayrollRunId = @R AND EmployeeId = @E ORDER BY ChangedAt DESC, AuditId DESC`)).recordset;
}

/** The attendance & leave deductions HR selected, as payslip lines — with the structure's lines they add up to the total. */
async function payslipLines(pool, runId, employeeId) {
  if (!(await ready(pool))) return [];
  return (await pool.request().input("R", sql.Int, runId).input("E", sql.Int, employeeId).query(`
    SELECT DeductionId, Category, Title AS HeadName, COALESCE(OverrideAmount, Amount) AS Amount, Days, Minutes FROM dbo.PayrollRunDeduction
    WHERE PayrollRunId = @R AND EmployeeId = @E AND Selected = 1 AND COALESCE(OverrideAmount, Amount) <> 0 ORDER BY DeductionId`)).recordset;
}

// ── The "Attendance deduction" button: tick every detected reason of the chosen kinds, for the whole run ─────
const AUTO_CATEGORIES = CATEGORIES.filter((c) => c !== "Other"); // "Other" is added by HR, already ticked
// Who last ticked / unticked an item: HR on that employee, or the button for everyone.
const LAST_CHOICE = `OUTER APPLY (SELECT TOP 1 a.Action FROM dbo.PayrollRunDeductionAudit a WHERE a.PayrollRunId = d.PayrollRunId AND a.EmployeeId = d.EmployeeId AND a.DeductionId = d.DeductionId
  AND a.Action IN (N'Selected', N'Unselected', N'SelectedForAll', N'UnselectedForAll') ORDER BY a.AuditId DESC) last`;
const TO_APPLY = "d.Selected = 0 AND COALESCE(d.OverrideAmount, d.Amount) > 0 AND ISNULL(last.Action, N'') <> N'Unselected'";
const TO_UNDO = "d.Selected = 1 AND last.Action = N'SelectedForAll'";

/** Per kind of reason: what the button would deduct, what is already deducted, and what HR left out by hand. */
async function runSummary(pool, runId) {
  const run = await loadRun(pool, runId);
  const rows = (await pool.request().input("R", sql.Int, runId).query(`
    SELECT d.Category,
      SUM(CASE WHEN ${TO_APPLY} THEN 1 ELSE 0 END) AS employees,
      SUM(CASE WHEN ${TO_APPLY} THEN d.Days ELSE 0 END) AS days,
      SUM(CASE WHEN ${TO_APPLY} THEN d.Minutes ELSE 0 END) AS minutes,
      SUM(CASE WHEN ${TO_APPLY} THEN COALESCE(d.OverrideAmount, d.Amount) ELSE 0 END) AS amount,
      SUM(CASE WHEN d.Selected = 1 THEN 1 ELSE 0 END) AS appliedEmployees,
      SUM(CASE WHEN d.Selected = 1 THEN COALESCE(d.OverrideAmount, d.Amount) ELSE 0 END) AS appliedAmount,
      SUM(CASE WHEN ${TO_UNDO} THEN 1 ELSE 0 END) AS undoable,
      SUM(CASE WHEN d.Selected = 0 AND COALESCE(d.OverrideAmount, d.Amount) > 0 AND last.Action = N'Unselected' THEN 1 ELSE 0 END) AS leftOut
    FROM dbo.PayrollRunDeduction d ${LAST_CHOICE}
    WHERE d.PayrollRunId = @R AND d.Category <> N'Other' GROUP BY d.Category`)).recordset;
  const categories = rows.map(({ Category, ...n }) => ({ category: Category, ...Object.fromEntries(Object.entries(n).map(([k, v]) => [k, Number(v)])) }))
    .filter((c) => c.employees || c.appliedEmployees || c.leftOut)
    .sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
  return { status: run.Status, processedAt: run.ProcessedAt, categories };
}

/** action "apply": tick the chosen kinds for everyone. "undo": untick only what this button ticked. */
async function applyToRun(pool, runId, body, user) {
  const undo = body.action === "undo";
  if (!undo && body.action !== "apply") throw new DeductionError("Choose apply or undo.");
  const chosen = [...new Set(Array.isArray(body.categories) ? body.categories : [])];
  if (!chosen.length || chosen.some((c) => !AUTO_CATEGORIES.includes(c))) throw new DeductionError("Choose at least one kind of deduction.");
  const tx = pool.transaction(); await tx.begin();
  try {
    const run = await holdRun(tx, runId);
    if (run.Status !== "Processed") throw new DeductionError("Process the payroll run first.");
    const rq = tx.request().input("R", sql.Int, runId).input("S", sql.Bit, undo ? 0 : 1).input("U", sql.Int, user?.userId ?? null)
      .input("ByName", sql.NVarChar(150), user?.name || user?.email || null).input("Act", sql.NVarChar(30), undo ? "UnselectedForAll" : "SelectedForAll");
    chosen.forEach((c, i) => rq.input(`C${i}`, sql.NVarChar(20), c));
    const done = (await rq.query(`
      SET NOCOUNT ON;
      DECLARE @ch TABLE (DeductionId INT, EmployeeId INT, Category NVARCHAR(20), Amt DECIMAL(18, 2));
      UPDATE d SET Selected = @S, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME()
        OUTPUT INSERTED.DeductionId, INSERTED.EmployeeId, INSERTED.Category, COALESCE(INSERTED.OverrideAmount, INSERTED.Amount) INTO @ch
        FROM dbo.PayrollRunDeduction d ${LAST_CHOICE}
        WHERE d.PayrollRunId = @R AND d.Category IN (${chosen.map((_, i) => `@C${i}`).join(", ")}) AND ${undo ? TO_UNDO : TO_APPLY};
      INSERT INTO dbo.PayrollRunDeductionAudit (PayrollRunId, EmployeeId, DeductionId, Category, Action, OldValue, NewValue, Reason, ChangedBy, ChangedByName)
        SELECT @R, EmployeeId, DeductionId, Category, @Act, IIF(@S = 1, N'not selected', N'selected'),
          CONCAT(IIF(@S = 1, N'selected', N'not selected'), N' · ₹', Amt), N'Attendance deduction button (whole run)', @U, @ByName FROM @ch;
      UPDATE pre SET AttendanceDeduction = t.d, TotalEmployeeDeduction = ISNULL(pre.StructureDeduction, pre.TotalEmployeeDeduction) + t.d,
          NetSalary = ISNULL(pre.StructureNetSalary, pre.NetSalary) - t.d
        FROM dbo.PayrollRunEmployee pre
        CROSS APPLY (SELECT ISNULL(SUM(COALESCE(x.OverrideAmount, x.Amount)), 0) AS d FROM dbo.PayrollRunDeduction x WHERE x.PayrollRunId = pre.PayrollRunId AND x.EmployeeId = pre.EmployeeId AND x.Selected = 1) t
        WHERE pre.PayrollRunId = @R AND pre.EmployeeId IN (SELECT EmployeeId FROM @ch);
      SELECT COUNT(DISTINCT EmployeeId) AS employees, ISNULL(SUM(Amt), 0) AS amount FROM @ch;`)).recordset[0];
    const below = (await tx.request().input("R", sql.Int, runId).query(`
      SELECT e.EmployeeName FROM dbo.PayrollRunEmployee pre JOIN dbo.EmployeeMaster e ON e.EmployeeId = pre.EmployeeId
      WHERE pre.PayrollRunId = @R AND pre.NetSalary < 0 ORDER BY e.EmployeeName`)).recordset.map((x) => x.EmployeeName);
    await tx.commit();
    return { employees: done.employees, amount: Number(done.amount), belowZero: below };
  } catch (e) { await tx.rollback().catch(() => {}); throw e; }
}

module.exports = { CATEGORIES, LABELS, loadRun, holdRun, runSummary, applyToRun, payslipLines, ready, detect, sync, applyTotals, view, refresh, update, addOther, removeOther, setBasis, history, rates, DeductionError };
