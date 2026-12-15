process.env.NODE_ENV = "test";

/**
 * services/weekOff.js chosenToday — a flexible week off chosen for today (IST) blocks Punch In until the employee moves
 * it to a later day or gives it up. The DB is faked by query text.
 */

const mockState = { flexibleTable: true, flexible: 1, choice: null };
jest.mock("../db", () => {
  const real = require("mssql");
  const answer = (text) => {
    if (/OBJECT_ID\('dbo.EmployeeWeekOffChoice'/.test(text)) return [{ t: mockState.flexibleTable ? 1 : null }];
    if (/COL_LENGTH\('dbo.EmployeeMaster', 'WeekOffDays'\)/.test(text)) return [{ c: 40 }];
    if (/FROM dbo.EmployeeMaster/.test(text)) return [{ WeekOffDays: "0", FlexibleWeekOff: mockState.flexible }];
    if (/FROM dbo.EmployeeWeekOffChoice/.test(text)) return mockState.choice ? [mockState.choice] : [];
    return [];
  };
  class Request {
    input() { return this; }
    query(text) { return Promise.resolve({ recordset: answer(text) }); }
  }
  const sql = Object.assign(Object.create(real), { Request });
  return { sql, getPool: () => ({ request: () => new Request() }) };
});

const { getPool } = require("../db");
const weekOff = require("../services/weekOff");

const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const choose = (date) => ({ WeekStart: new Date(`${weekOff.weekStart(date)}T00:00:00Z`), OffDate: new Date(`${date}T00:00:00Z`) });
const plusDays = (d, n) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);

beforeEach(() => Object.assign(mockState, { flexibleTable: true, flexible: 1, choice: null }));

test("week off chosen for today → returned with its week", async () => {
  mockState.choice = choose(today);
  expect(await weekOff.chosenToday(getPool(), 26)).toEqual({ date: today, weekStart: weekOff.weekStart(today) });
});

test("week off chosen for another day of the week → null", async () => {
  const other = weekOff.weekStart(today) === today ? plusDays(today, 1) : weekOff.weekStart(today);
  mockState.choice = choose(other);
  expect(await weekOff.chosenToday(getPool(), 26)).toBeNull();
});

test("no choice this week → null", async () => {
  expect(await weekOff.chosenToday(getPool(), 26)).toBeNull();
});

test("fixed week off (not flexible) is not blocked here", async () => {
  mockState.flexible = 0;
  mockState.choice = choose(today);
  expect(await weekOff.chosenToday(getPool(), 26)).toBeNull();
});
