process.env.NODE_ENV = "test";
// Who is present or absent on a day (services/dayRoll.js). The DB is faked by query text.
const mockDb = {};
jest.mock("../db", () => {
  class Request {
    constructor() { this.in = {}; }
    input(n, t, v) { this.in[n] = v; return this; }
    query(t) {
      mockDb.asked.push(this.in);
      const has = (re) => re.test(t);
      if (has(/COL_LENGTH|OBJECT_ID/)) return Promise.resolve({ recordset: [{ c: 1, t: 1 }] });
      return Promise.resolve({ recordset: has(/HolidayMaster/) ? mockDb.holiday : has(/LeaveRecord/) ? mockDb.leave : has(/WeekOffChoice/) ? mockDb.chosen : has(/WeekOffOverride/) ? mockDb.set : has(/AttendanceRecord/) ? mockDb.people : mockDb.offs });
    }
  }
  return { sql: { ...jest.requireActual("mssql"), Request }, getPool: () => ({ request: () => new Request() }) };
});
const { getPool } = require("../db");
const { dayRoll } = require("../services/dayRoll");
const MONDAY = "2026-12-21", SUNDAY = "2026-12-20";
const person = (id, o) => ({ EmployeeId: id, EmployeeName: `E${id}`, AttendanceId: null, Marked: null, ...o });
const states = async (date = MONDAY, f) => Object.fromEntries((await dayRoll(getPool(), { date, ...f })).rows.map((r) => [r.employeeId, r.state]));
beforeEach(() => Object.assign(mockDb, { asked: [], holiday: [], leave: [], chosen: [], set: [], people: [person(1), person(2)], offs: [{ EmployeeId: 1, WeekOffDays: null }, { EmployeeId: 2, WeekOffDays: "1" }] }));

test("punched, marked by HR, week off, leave, absent; the counts add up", async () => {
  mockDb.people = [person(1, { AttendanceId: 9, InTime: new Date(), Marked: "Absent" }), person(2), person(3), person(4), person(5, { Marked: "Half Day" }), person(6, { Marked: "On Leave" })];
  mockDb.leave = [{ EmployeeId: 3, LeaveType: "Sick" }];
  const r = await dayRoll(getPool(), { date: MONDAY });
  expect(r.rows.map((x) => x.state)).toEqual(["Present", "Week off", "Leave", "Absent", "Present", "Leave"]);
  expect(r).toMatchObject({ total: 6, counts: { Present: 2, Absent: 1, Leave: 2, "Week off": 1, Holiday: 0 } });
});
test("Sunday is off when nothing is set; HR's own setting wins; a flexible week off only on the chosen day", async () => {
  expect(await states(SUNDAY)).toEqual({ 1: "Week off", 2: "Absent" });
  mockDb.set = [{ EmployeeId: 1, Kind: "Working" }, { EmployeeId: 2, Kind: "Off" }];
  expect(await states(SUNDAY)).toEqual({ 1: "Absent", 2: "Week off" });
  mockDb.set = []; mockDb.offs = [{ EmployeeId: 1, FlexibleWeekOff: 1 }, { EmployeeId: 2, FlexibleWeekOff: 1 }]; mockDb.chosen = [{ EmployeeId: 2 }];
  expect(await states(SUNDAY)).toEqual({ 1: "Absent", 2: "Week off" });
});
test("a holiday: those who punched are still present", async () => {
  mockDb.holiday = [{ HolidayName: "Christmas" }]; mockDb.people[0].AttendanceId = 3;
  expect(await states()).toEqual({ 1: "Present", 2: "Holiday" });
});
test("one person counts once; filters go in as parameters", async () => {
  mockDb.people = [person(1, { AttendanceId: 3 }), person(1, { AttendanceId: 4 })];
  expect((await dayRoll(getPool(), { date: MONDAY, companyId: 5, department: "x'y" })).total).toBe(1);
  expect(mockDb.asked).toContainEqual({ D: MONDAY, C: 5, Dept: "x'y" });
});
test("not marked over a period: no punched days, HR's mark shown, only unexplained absences need action", async () => {
  const { noPunchDays } = require("../services/dayRoll");
  mockDb.people = [person(1), person(2, { AttendanceId: 9 }), person(3, { Marked: "Absent" }), person(4, { Marked: "Half Day" })];
  const rows = await noPunchDays(getPool(), { from: SUNDAY, to: MONDAY });
  expect(rows.map((r) => [r.date, r.employeeId, r.state, r.marked, r.needsAction])).toEqual([
    [MONDAY, 1, "Absent", null, true], [MONDAY, 3, "Absent", "Absent", false], [MONDAY, 4, "Present", "Half Day", false],
    [SUNDAY, 1, "Week off", null, false], [SUNDAY, 3, "Absent", "Absent", false], [SUNDAY, 4, "Present", "Half Day", false]]);
  expect((await noPunchDays(getPool(), { from: MONDAY, to: MONDAY, employeeId: 3 })).map((r) => r.employeeId)).toEqual([3]);
  expect(await noPunchDays(getPool(), { from: "2999-01-01", to: "2999-01-31" })).toEqual([]);
  await expect(noPunchDays(getPool(), { from: "2026-01-01", to: MONDAY })).rejects.toMatchObject({ status: 400 });
});
