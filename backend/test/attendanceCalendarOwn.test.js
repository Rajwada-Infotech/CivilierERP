// Attendance Calendar: only people with the HR attendance right may open another employee's attendance.
let mockHr = false;
jest.mock("../db", () => {
  const request = { input: () => request, query: async () => ({ recordset: [{ EmployeeId: 7, EmployeeName: "Me", EmployeeCode: "E7", CompanyId: 1 }] }) };
  return { getPool: () => ({ request: () => request }), sql: { NVarChar: () => null } };
});
jest.mock("../middleware/auth", () => (req, _res, next) => { req.user = { userId: 1, email: "a@b.c" }; next(); });
jest.mock("../middleware/apiRateLimit", () => (_q, _s, n) => n());
jest.mock("../middleware/requirePageRight", () => ({ requirePageRight: () => (_q, _s, n) => n(), hasAnyPageAction: async () => mockHr }));
jest.mock("../services/attendanceMovement", () => ({}));
jest.mock("../services/attendanceCalendar", () => ({
  CalendarError: class extends Error {},
  options: jest.fn(async () => ({ companies: [{ id: 1 }], employees: [{ id: 7 }, { id: 8 }] })),
  calendar: jest.fn(async (_p, id) => ({ employee: { id } })),
}));
const request = require("supertest");
const app = require("express")().use("/a", require("../routes/employeeAttendance"));
const { calendar } = require("../services/attendanceCalendar");
const range = "?from=2026-12-01&to=2026-12-31";

beforeEach(() => calendar.mockClear());

test("without the HR right: own attendance only", async () => {
  mockHr = false;
  const o = await request(app).get("/a/calendar/options");
  expect(o.body.companies).toEqual([]);
  expect(o.body.employees.map((e) => e.id)).toEqual([7]);
  expect((await request(app).get(`/a/calendar/7${range}`)).status).toBe(200);
  calendar.mockClear();
  expect((await request(app).get(`/a/calendar/8${range}`)).status).toBe(403);
  expect(calendar).not.toHaveBeenCalled();
});

test("with the HR right: any employee", async () => {
  mockHr = true;
  expect((await request(app).get("/a/calendar/options")).body.employees).toHaveLength(2);
  expect((await request(app).get(`/a/calendar/8${range}`)).body.employee.id).toBe(8);
});
