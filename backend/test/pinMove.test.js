process.env.NODE_ENV = "test";
// Moving a Work Location's pin: who would be refused, and that nothing is saved until the user has seen it. DB and rights are faked.
const mockState = {};
jest.mock("../middleware/requirePageRight", () => ({ pageRightByMethod: () => (q, s, n) => n(), requirePageRight: () => (q, s, n) => n() }));
jest.mock("../middleware/apiRateLimit", () => (q, s, n) => n());
jest.mock("../middleware/cache", () => ({ cache: () => (q, s, n) => n() }));
jest.mock("../redis", () => ({ bumpCacheVersion: async () => {} }));
jest.mock("../services/attendanceMovement", () => ({ forgetLocations: () => {} }));
jest.mock("../services/workLocationAccess", () => ({ hasAccessType: async () => false, kindSql: () => "1=1" }));
jest.mock("../db", () => {
  class Request {
    input() { return this; }
    query(t) {
      if (/^\s*UPDATE/.test(t)) { mockState.saved++; return Promise.resolve({ rowsAffected: [1] }); }
      if (/CROSS APPLY/.test(t)) return Promise.resolve({ recordset: mockState.punches });
      if (/AS punchedIn/.test(t)) return Promise.resolve({ recordset: [{ assigned: 7, punchedIn: 4 }] });
      return Promise.resolve({ recordset: mockState.was ? [mockState.was] : [] });
    }
  }
  return { sql: jest.requireActual("mssql"), getPool: () => ({ request: () => new Request() }) };
});
const express = require("express"), http = require("http");
const old = { lat: 22.421963, lng: 88.404092 }, wrong = { lat: 22.42286, lng: 88.404638 };
const punch = (employeeId, name, lat, lng) => ({ employeeId, name, lat, lng });
let server;
beforeAll((done) => { const app = express(); app.use(express.json()); app.use(require("../routes/workLocationMaster")); server = http.createServer(app).listen(0, done); });
afterAll((done) => { server.closeAllConnections(); server.close(() => done()); });
beforeEach(() => Object.assign(mockState, { saved: 0, was: { name: "Phase 2", ...old, radius: 50, active: true },
  punches: [punch(1, "Asha", 22.421871, 88.404314), punch(1, "Asha", 22.421895, 88.404317), punch(2, "Bimal", 22.421899, 88.404273)] }));
const put = async ({ lat, lng }, o = {}) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/2`, { method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ LocationName: "Phase 2", LocationCode: "LP2", Latitude: lat, Longitude: lng, RadiusMeters: 50, IsActive: true, ...o }) });
  return { status: r.status, saved: mockState.saved, ...(await r.json()) };
};

test("the move of 28 December 2026 is held back, naming who would be refused", async () => {
  const r = await put(wrong, { RadiusMeters: 70 });
  expect(r).toMatchObject({ status: 409, saved: 0, code: "PIN_MOVE", impact: { moved: 114, radiusFrom: 50, radiusTo: 70, punches: 3, outside: 3, punchedIn: 4, closing: false } });
  expect(r.impact.people).toEqual([{ employeeId: 1, name: "Asha", punches: 2, outside: 2 }, { employeeId: 2, name: "Bimal", punches: 1, outside: 1 }]);
});
test("saved once confirmed; only a real true confirms", async () => {
  expect(await put(wrong, { confirmMove: "true" })).toMatchObject({ status: 409, saved: 0 });
  expect(await put(wrong, { confirmMove: true })).toMatchObject({ status: 200, saved: 1 });
});
test("moving the pin back to where people punch needs no warning", async () => {
  mockState.was = { ...mockState.was, ...wrong, radius: 70 };
  expect(await put(old, { RadiusMeters: 70 })).toMatchObject({ status: 200, saved: 1 });
});
test.each([
  ["a new name only", {}, 200], ["a bigger radius", { RadiusMeters: 100 }, 200], ["a smaller radius that still holds everyone", { RadiusMeters: 40 }, 200],
  ["a radius too small for them", { RadiusMeters: 10 }, 409], ["making it inactive", { IsActive: false }, 409],
])("%s", async (_, o, status) => { expect((await put(old, o)).status).toBe(status); });
test("no punches on record: warned only when the pin leaves its circle", async () => {
  mockState.punches = [];
  expect(await put(wrong)).toMatchObject({ status: 409, impact: { punches: 0, assigned: 7 } });
  expect((await put({ lat: old.lat + 0.0002, lng: old.lng })).status).toBe(200);
});
test("an inactive or missing location is not checked", async () => {
  mockState.was.active = false;
  expect((await put(wrong)).status).toBe(200);
});
