process.env.NODE_ENV = "test";
// Punch attempts: how a location is judged and logged, what the app may report, and who may read the log. DB and rights are faked.
const mockState = {};
jest.mock("../middleware/permissions", () => ({ getEffectivePagePermissions: async () => mockState.rights }));
jest.mock("../middleware/apiRateLimit", () => (q, s, n) => n());
jest.mock("../middleware/rateLimiter", () => () => (q, s, n) => n());
jest.mock("../middleware/auth", () => (q, s, n) => { q.user = { userId: 7, role: "staff", roleId: 3, name: "HR" }; n(); });
jest.mock("../services/workLocationAccess", () => ({ hasAccessType: async () => false, kindSql: () => "1=1", hasPunchOutAtVisit: async () => false }));
jest.mock("../db", () => {
  class Request {
    constructor() { this.in = {}; }
    input(n, t, v) { this.in[n] = v; return this; }
    query(t) {
      if (/COL_LENGTH/.test(t)) return Promise.resolve({ recordset: [{ c: 1 }] });
      if (/EmployeeWorkLocation/.test(t)) return Promise.resolve({ recordset: mockState.offices });
      if (/PageDefinitions/.test(t)) return Promise.resolve({ recordset: [] });
      if (/INSERT INTO|UPDATE dbo/.test(t)) { mockState.writes.push(this.in); return Promise.resolve({ recordset: [], rowsAffected: [mockState.changed] }); }
      mockState.reads.push({ t, in: this.in });
      return Promise.resolve({ recordset: /COUNT/.test(t) ? [{ total: 1, refused: 1 }] : [{ id: 1, accepted: 0 }] });
    }
  }
  return { sql: { ...jest.requireActual("mssql"), Request }, getPool: () => ({ request: () => new Request() }) };
});
const express = require("express"), http = require("http");
const { getPool } = require("../db");
const attempts = require("../services/punchAttempts");
const { checkGeofence } = require("../services/face/geofence");
const office = { LocationId: 2, LocationName: "Phase 2", Lat: 22.421963, Lng: 88.404092, RadiusMeters: 50 };
const at = (metres, acc, o) => ({ lat: 22.421963, lng: 88.404092 + metres / 102785, acc, ...o });
let server;
beforeAll((done) => { const app = express(); app.use(express.json()); app.use(require("../routes/employeeAttendance")); server = http.createServer(app).listen(0, done); });
afterAll((done) => { server.closeAllConnections(); server.close(() => done()); });
beforeEach(() => Object.assign(mockState, { rights: [{ page: "hr-attendance-management", actions: ["view", "edit"] }], offices: [office], writes: [], reads: [], changed: 1 }));

describe("judging a location", () => {
  const judge = (p) => checkGeofence(getPool(), 5, p);
  test.each([[24, 13, "ok"], [48, 60, "ok"], [169, 30, "OUTSIDE"], [169, 100, "OUTSIDE"], [120, 90, "UNSURE"], [52, 5, "UNSURE"], [60, 5, "OUTSIDE"], [10, 101, "WEAK_GPS"], [10, null, "WEAK_GPS"]])("%i m away, ±%s m: %s", async (m, acc, want) => {
    const r = await judge(at(m, acc));
    expect(r.ok ? "ok" : r.code).toBe(want);
    expect(r.location.LocationId).toBe(2);
  });
  test("an old reading is refused even inside; phones that don't say how old are judged as before", async () => {
    expect((await judge(at(10, 10, { meta: { ageS: 181 } }))).code).toBe("STALE");
    expect((await judge(at(10, 10, { meta: { ageS: 30 } }))).ok).toBe(true);
    expect((await judge(at(10, 10))).ok).toBe(true);
  });
  test("no office", async () => { mockState.offices = []; expect((await judge(at(1, 5))).code).toBe("NO_OFFICE"); });
});

describe("what the app sends before the camera", () => {
  const body = (m, acc) => ({ kind: "in", latitude: 22.421963, longitude: 88.404092 + m / 102785, accuracy: acc, readings: 5, platform: "android 14", appVersion: "1.2.0", locationAt: new Date().toISOString(), locationAgeSeconds: 1 });
  test("inside: allowed, nothing kept", async () => { expect(await attempts.check(getPool(), 5, body(20, 12), "ip")).toEqual({ ok: true }); expect(mockState.writes).toHaveLength(0); });
  test("outside: refused and kept with both places", async () => {
    const r = await attempts.check(getPool(), 5, body(169, 30), "ip");
    expect(r).toMatchObject({ ok: false, code: "OUTSIDE", message: expect.stringContaining("169 m from Phase 2") });
    expect(mockState.writes[0]).toMatchObject({ E: 5, P: "in", R: "Fail", Code: "OUTSIDE", L: 2, D: 169, A: 30, OLa: 22.421963, ORa: 50, N: 5, Pl: "android 14", V: "1.2.0" });
  });
  test("a phone problem is kept in the server's words", async () => {
    expect(await attempts.check(getPool(), 5, { kind: "out", code: "GPS_OFF", reason: "<b>x</b>" })).toEqual({ ok: false, code: "GPS_OFF" });
    expect(mockState.writes[0]).toMatchObject({ P: "out", Code: "GPS_OFF", Re: "Location (GPS) was switched off on the phone", La: null });
  });
  test.each([[{ kind: "x" }], [{ kind: "in", code: "constructor" }], [{ kind: "in", code: "OUTSIDE" }], [{ kind: "in" }], [{ kind: "in", latitude: 0, longitude: 0 }], [{ kind: "in", latitude: 91, longitude: 1 }]])("%j is refused", async (b) => {
    await expect(attempts.check(getPool(), 5, b)).rejects.toMatchObject({ status: 400 });
    expect(mockState.writes).toHaveLength(0);
  });
  test("odd values are tidied", () => {
    expect(attempts.meta({ locationAt: "2001-01-01", readings: 999, platform: "x".repeat(90), locationAgeSeconds: "abc" })).toEqual({ locationAt: null, ageS: null, readings: 50, platform: "x".repeat(40), appVersion: null });
    expect(attempts.point({ latitude: "a", longitude: 1, accuracy: -4 })).toEqual({ lat: null, lng: null, acc: 0 });
  });
});

describe("HR's list", () => {
  const url = () => `http://127.0.0.1:${server.address().port}/hr/punch-attempts`;
  const get = async (q) => { const r = await fetch(`${url()}?${q}`); return { code: r.status, body: await r.json() }; };
  const post = async (id, note) => (await fetch(`${url()}/${id}/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note }) })).status;
  test("filters go in as parameters", async () => {
    const r = await get("from=2026-12-01&to=2026-12-28&status=refused&locationId=2&q=50%25_a");
    expect(r).toMatchObject({ code: 200, body: { enabled: true, total: 1, refused: 1, rows: [{ accepted: false }] } });
    expect(mockState.reads[0].in).toMatchObject({ F: "2026-12-01", T: "2026-12-28", L: 2, S: "refused", Q: "%50\\%\\_a%" });
  });
  test("dates are needed", async () => { expect((await get("from=2026-12-01")).code).toBe(400); expect((await get("from=2026-12-09&to=2026-12-01")).code).toBe(400); });
  test("rights: view to read, edit to review", async () => {
    mockState.rights = [{ page: "hr-attendance-management", actions: ["view"] }];
    expect(await post(1, "ok")).toBe(403);
    mockState.rights = [];
    expect((await get("from=2026-12-01&to=2026-12-02")).code).toBe(403);
  });
  test("bulk attendance needs Edit, like every other correction by HR", async () => {
    const apply = async () => (await fetch(`${url().replace("punch-attempts", "bulk/apply")}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status;
    expect(await apply()).not.toBe(403);
    mockState.rights = [{ page: "hr-attendance-management", actions: ["view"] }];
    expect(await apply()).toBe(403);
  });
  test("a review needs a note and happens once", async () => {
    expect(await post(1, " ")).toBe(400); expect(await post(1, "Was at the desk")).toBe(200);
    mockState.changed = 0; expect(await post(1, "again")).toBe(409);
  });
});
