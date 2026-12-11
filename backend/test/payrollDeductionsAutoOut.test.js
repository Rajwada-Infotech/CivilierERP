process.env.NODE_ENV = "test";

/**
 * services/payrollDeductions.js detect() — a day the server punched out (employee didn't) counts as worked, so it is not
 * "Absent"; payroll offers it as one unticked "AutoPunchOut" line instead. The DB is faked by query text.
 */

const mockState = { autoReady: true, autoRows: [], punches: [], hr: [] };
jest.mock("../services/leaveLedger", () => ({ ledger: async () => null }));
jest.mock("../services/weekOff", () => ({ hasWeekOff: async () => false, forEmployee: async () => ({ isOff: () => false }) }));
jest.mock("../services/autoPunchOut", () => ({ isReady: async () => mockState.autoReady }));
jest.mock("../db", () => {
  const real = require("mssql");
  const answer = (text) => {
    if (/FROM dbo.EmployeeMaster/.test(text)) return [{ JoiningDate: null, WeekOffDays: null }];
    if (/AutoOutAt IS NOT NULL/.test(text)) return mockState.autoRows;
    if (/FROM dbo.EmployeeAttendance WHERE EmployeeId/.test(text)) return mockState.punches;
    if (/FROM dbo.AttendanceRecord/.test(text)) return mockState.hr;
    return [];
  };
  class Request {
    input() { return this; }
    query(text) { return Promise.resolve({ recordset: answer(text), rowsAffected: [0] }); }
  }
  const sql = Object.assign(Object.create(real), { Request });
  return { sql, getPool: () => ({ request: () => new Request() }) };
});

const { getPool } = require("../db");
const { detect } = require("../services/payrollDeductions");

const ist = (date, hhmm) => new Date(new Date(`${date}T${hhmm}:00Z`).getTime() - 330 * 60_000);
const run = { PeriodYear: 2026, PeriodMonth: 11, PerDayBasis: "30", WorkHoursPerDay: 8 }; // a past month: every day counts
const date = "2026-11-10";

beforeEach(() => {
  const p = { AttendanceDate: new Date(`${date}T00:00:00Z`), InTime: ist(date, "16:21"), OutTime: ist(date, "19:06") };
  mockState.autoReady = true;
  mockState.punches = [p];
  mockState.hr = [{ AttendanceDate: new Date(`${date}T00:00:00Z`), Status: "Present", Remarks: "Employee punch", Source: "Punch" }];
  mockState.autoRows = [{ ...p, AutoOutNote: "Left Luxuria Phase 2 at 07:06 pm", MissedOutReason: null, IsHrEdited: 0 }];
});

test("an auto punched-out day is offered as one AutoPunchOut day, not as Absent", async () => {
  const { items } = await detect(getPool(), run, 26, 30000);
  const auto = items.find((i) => i.category === "AutoPunchOut");
  expect(auto).toBeDefined();
  expect(auto.days).toBe(1);
  expect(auto.amount).toBe(1000); // 30,000 ÷ 30
  expect(auto.detail.dates[0]).toMatchObject({ date, hours: 2.75, employeeReason: null, howOutWasSet: "Left Luxuria Phase 2 at 07:06 pm" });
  const absent = items.find((i) => i.category === "Absent");
  expect(absent?.detail.dates.some((d) => d.date === date)).toBeFalsy();
});

test("before migration 754 nothing new is offered", async () => {
  mockState.autoReady = false;
  const { items } = await detect(getPool(), run, 26, 30000);
  expect(items.some((i) => i.category === "AutoPunchOut")).toBe(false);
});
