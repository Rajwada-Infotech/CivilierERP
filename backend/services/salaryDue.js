"use strict";
/**
 * Salary an employee has earned but not been paid: from the day after the last locked payroll that paid them, up to a
 * chosen date. Used by Salary Calculation only; nothing is saved. Each month in between is worked out on its own with
 * the same steps as Payroll Run, so a finished month gives the figure Payroll Run would give.
 */
const { sql } = require("../db");
const salary = require("./salaryHistory");
const employment = require("./payrollEmployment");
const deductions = require("./payrollDeductions");
const extras = require("./payrollExtras");
const loans = require("./employeeLoans");
const { isDate } = require("./employeeLoans");

class DueError extends Error { constructor(m, s = 400) { super(m); this.status = s; } }
const MAX_MONTHS = 24;
const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const max = (a, b) => (a > b ? a : b), min = (a, b) => (a < b ? a : b);

/** Where the unpaid salary starts. lastPaid = the latest locked month that paid the employee's salary (not a top-up). */
async function start(pool, employeeId) {
  const emp = (await pool.request().input("Id", sql.Int, employeeId).query("SELECT EmployeeId, EmployeeName, JoiningDate, CTCAmount, CTCFrequency, SalaryStructureCode FROM dbo.EmployeeMaster WHERE EmployeeId = @Id")).recordset[0];
  if (!emp) throw new DueError("Employee not found", 404);
  const topUps = await require("./payrollAdjustments").ready(pool), dates = await employment.hasColumns(pool), payments = await require("./salaryPayments").ready(pool);
  const last = (await pool.request().input("E", sql.Int, employeeId).query(`
    SELECT TOP 1 r.PeriodYear, r.PeriodMonth, ${dates ? "pre.PaidTo" : "NULL AS PaidTo"}, pre.NetSalary - ${payments ? "ISNULL((SELECT SUM(s.Amount) FROM dbo.SalaryPayment s WHERE s.PayrollRunId = pre.PayrollRunId AND s.EmployeeId = pre.EmployeeId AND s.ReversedAt IS NULL), 0)" : "0"} AS Due
    FROM dbo.PayrollRunEmployee pre JOIN dbo.PayrollRun r ON r.PayrollRunId = pre.PayrollRunId
    WHERE pre.EmployeeId = @E AND r.Status = N'Locked'${topUps ? " AND pre.IsTopUp = 0" : ""} ORDER BY r.PeriodYear DESC, r.PeriodMonth DESC`)).recordset[0];
  const joined = emp.JoiningDate ? salary.ymd(emp.JoiningDate) : null;
  if (!last) return { emp, joined, lastPaid: null, from: null };
  const upTo = last.PaidTo ? salary.ymd(last.PaidTo) : employment.period(last).to;
  return { emp, joined, lastPaid: { year: last.PeriodYear, month: last.PeriodMonth, upTo, due: payments ? money(last.Due) : null }, from: salary.addDays(upTo, 1) };
}

/** The months of from..to, each cut to the part inside it. */
function months(from, to) {
  const out = [];
  for (let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7)); ; m === 12 ? (y++, m = 1) : m++) {
    const run = { PeriodYear: y, PeriodMonth: m, PerDayBasis: "MonthDays", WorkHoursPerDay: 8 };
    const p = employment.period(run);
    if (p.from > to) return out;
    out.push({ run, from: max(p.from, from), to: min(p.to, to), monthDays: p.monthDays });
  }
}

async function due(pool, employeeId, query) {
  const to = String(query.to || salary.istToday());
  if (!isDate(to)) throw new DueError("Invalid date");
  const s = await start(pool, employeeId);
  // Never paid through payroll yet: from the chosen date, else the month's first day (or joining, when later).
  let from = s.from;
  if (!from) {
    if (query.from && !isDate(String(query.from))) throw new DueError("Invalid date");
    from = query.from ? String(query.from) : `${to.slice(0, 7)}-01`;
    if (s.joined) from = max(from, s.joined);
  }
  const base = { employee: s.emp.EmployeeName, lastPaid: s.lastPaid, joined: s.joined, from, to };
  if (from > to) return { ...base, months: [], message: s.lastPaid ? `Salary is already paid up to ${salary.show(s.lastPaid.upTo)}. Choose a later date.` : "The employee had not joined by this date." };
  const list = months(from, to);
  if (list.length > MAX_MONTHS) throw new DueError(`That is ${list.length} months. Choose at most ${MAX_MONTHS}.`);

  const revs = (await salary.revisions(pool, employeeId)).get(employeeId);
  const find = salary.structures(pool), withExtras = await extras.ready(pool);
  const taken = new Map(); // loan → recovered in the months before, so the last installment isn't too large
  const out = [];
  for (const m of list) {
    const label = { year: m.run.PeriodYear, month: m.run.PeriodMonth };
    const work = await employment.forEmployee(pool, m.run, employeeId);
    if (!work.include) { out.push({ ...label, from: m.from, to: m.to, skipped: work.reason }); continue; }
    const win = { from: max(m.from, work.from), to: min(m.to, work.to) };
    if (win.from > win.to) continue;
    const pay = await salary.forMonth(find, s.emp, revs, m.run, win);
    if (pay.error) throw new DueError(pay.error);
    const t = pay.calc.totals;
    const { items, rates } = await deductions.detect(pool, m.run, employeeId, t.FullMonthGross, win);
    const extra = withExtras ? extras.lines((await extras.records(pool, { ...win, employeeId, inAnyRun: true })).map((x) => extras.price(m.run, rates, x))) : [];
    const waiting = withExtras ? (await extras.records(pool, { ...win, employeeId, status: "Pending" })).length : 0;
    const cut = [];
    for (const x of (await loans.forRun(pool, m.run, employeeId)).get(employeeId) || []) {
      const left = money(x.Amount + x.Left - (taken.get(x.LoanId) || 0)), amount = money(Math.min(x.Amount, left));
      if (amount <= 0) continue;
      taken.set(x.LoanId, money((taken.get(x.LoanId) || 0) + amount));
      cut.push(loans.lineOf({ ...x, Amount: amount, Left: money(left - amount) }));
    }
    // Arrears for locked months are paid once, with the first unpaid month.
    // An open run of this month may hold them already: it is the same money, so it is not "given elsewhere".
    let back = [];
    if (!out.some((x) => !x.skipped)) {
      const open = (await pool.request().input("E", sql.Int, employeeId).input("M", sql.Int, m.run.PeriodMonth).input("Y", sql.Int, m.run.PeriodYear)
        .query("SELECT TOP 1 r.PayrollRunId FROM dbo.PayrollRunEmployee pre JOIN dbo.PayrollRun r ON r.PayrollRunId = pre.PayrollRunId WHERE pre.EmployeeId = @E AND r.PeriodMonth = @M AND r.PeriodYear = @Y AND r.Status <> N'Locked'")).recordset[0];
      back = (await salary.arrears(pool, find, s.emp, revs, { ...m.run, PayrollRunId: open?.PayrollRunId ?? 0 })).map(salary.arrearLine);
    }
    const show = (l) => ({ title: l.HeadName, amount: l.Amount });
    out.push({
      ...label, ...win, days: Math.round((Date.parse(win.to) - Date.parse(win.from)) / 86_400_000) + 1, monthDays: m.monthDays, ctc: t.MonthlyCTC, fullGross: t.FullMonthGross, perDay: rates.perDay,
      lines: pay.calc.lines, gross: t.GrossSalary, structureDeduction: t.TotalEmployeeDeduction, net: t.NetSalary, employer: t.TotalEmployerContribution,
      warnings: pay.mismatches.map((x) => x.message), salaryChanges: pay.changes, extrasWaiting: waiting,
      extras: [...extra, ...back.filter((l) => l.type === "Earning")].map(show), recoveries: [...cut, ...back.filter((l) => l.type === "Deduction")].map(show),
      items: items.filter((i) => i.amount > 0).sort((a, b) => deductions.CATEGORIES.indexOf(a.category) - deductions.CATEGORIES.indexOf(b.category))
        .map((i) => ({ category: i.category, days: i.days, minutes: i.minutes, amount: i.amount, dates: [...new Set((i.detail.dates || []).filter((d) => d.days !== 0 && d.unpaid !== 0).map((d) => d.date))] })),
    });
  }
  return { ...base, months: out };
}

module.exports = { start, months, due, DueError };
