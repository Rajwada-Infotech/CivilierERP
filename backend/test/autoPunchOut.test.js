process.env.NODE_ENV = "test";

/**
 * services/autoPunchOut.js — a day still punched In at 11:59 PM IST is closed at the time GPS last saw the employee at
 * work. The DB is faked: location points live in an array and the point queries are answered from it.
 */

const mockState = { points: [], queries: [], inputs: [], committed: false, rolledBack: false, outUpdated: 1 };
jest.mock("../redis", () => ({ bumpCacheVersion: async () => {} }));
jest.mock("../services/notify", () => ({ emitNotification: async () => {} }));
jest.mock("../db", () => {
  const real = require("mssql");
  const answer = (text, p) => {
    mockState.queries.push(text);
    mockState.inputs.push(p);
    if (/COL_LENGTH\('dbo.EmployeeAttendance', 'AutoOutAt'\)/.test(text)) return { recordset: [{ c: 8 }] };
    if (/OBJECT_ID\('dbo.EmployeeLocationPoint'/.test(text)) return { recordset: [{ t: 1 }] };
    if (/OBJECT_ID\('dbo.EmployeeAttendanceMovement'/.test(text)) return { recordset: [{ t: 1, d: 1 }] };
    if (/FROM dbo.EmployeeLocationPoint/.test(text)) {
      const results = (text.match(/Result (?:IN \(([^)]*)\)|= N'(\w+)')/) || []);
      const allowed = results[1] ? results[1].match(/N'(\w+)'/g).map((x) => x.slice(2, -1)) : [results[2]];
      const lo = p.After ? (t) => t > +p.After : (t) => t >= +p.In;
      const rows = mockState.points.filter((x) => allowed.includes(x.Result) && lo(+x.PointAt) && +x.PointAt <= +p.Cut);
      rows.sort((a, b) => a.PointAt - b.PointAt);
      const desc = /ORDER BY p\.PointAt DESC/.test(text);
      const pick = desc ? rows[rows.length - 1] : rows[0];
      return { recordset: pick ? [pick] : [] };
    }
    if (/UPDATE dbo.EmployeeAttendance SET OutTime/.test(text)) return { recordset: [], rowsAffected: [mockState.outUpdated] };
    return { recordset: [], rowsAffected: [0] };
  };
  class Request {
    constructor() { this.p = {}; }
    input(k, _t, v) { this.p[k] = v; return this; }
    query(text) { return Promise.resolve(answer(text, this.p)); }
  }
  class Transaction {
    async begin() {}
    async commit() { mockState.committed = true; }
    async rollback() { mockState.rolledBack = true; }
  }
  const sql = Object.assign(Object.create(real), { Request, Transaction });
  const pool = { request: () => new Request() };
  return { sql, getPool: () => pool, __pool: pool };
});
jest.mock("../services/employeeAttendance", () => ({ syncById: async () => {} }));

const { __pool: pool } = require("../db");
const autoOut = require("../services/autoPunchOut");

// IST wall time on a date → UTC Date.
const ist = (date, hhmm) => new Date(new Date(`${date}T${hhmm}:00Z`).getTime() - 330 * 60_000);
const pt = (date, hhmm, Result, LocationName = "Luxuria Phase 2") => ({ PointAt: ist(date, hhmm), Result, LocationName });
const day = { AttendanceId: 7, EmployeeId: 26, AttendanceDate: "2026-12-10", InTime: ist("2026-12-10", "16:21") };

beforeEach(() => {
  Object.assign(mockState, { points: [], queries: [], inputs: [], committed: false, rolledBack: false, outUpdated: 1 });
});

describe("lastSeenAtWork", () => {
  const cut = autoOut.cutoffOf("2026-12-10");

  test("cut-off is 11:59 PM IST of the attendance date", () => {
    expect(cut.toISOString()).toBe("2026-12-10T18:29:00.000Z");
  });

  test("left and never came back: the first reading outside after the last one inside (the 07:06 pm case)", async () => {
    mockState.points = [
      pt("2026-12-10", "16:25", "Inside"), pt("2026-12-10", "19:01", "Inside"), pt("2026-12-10", "19:03", "Uncertain"),
      pt("2026-12-10", "19:06", "Outside"), pt("2026-12-10", "19:20", "Outside"), pt("2026-12-10", "22:10", "Outside"),
      pt("2026-12-11", "10:05", "Inside"), // the next morning: after the cut-off, ignored
    ];
    const r = await autoOut.lastSeenAtWork(pool, day, cut);
    expect(r.at).toEqual(ist("2026-12-10", "19:06"));
    expect(r.note).toMatch(/Left Luxuria Phase 2 at 07:06 pm/);
  });

  test("a trip that came back still counts the time back inside", async () => {
    mockState.points = [pt("2026-12-10", "17:00", "Outside"), pt("2026-12-10", "18:00", "Inside"), pt("2026-12-10", "20:40", "Inside")];
    const r = await autoOut.lastSeenAtWork(pool, day, cut);
    expect(r.at).toEqual(ist("2026-12-10", "20:40"));
    expect(r.note).toMatch(/Last GPS reading/);
  });

  test("a visit to another office counts as at work", async () => {
    mockState.points = [pt("2026-12-10", "17:00", "Inside"), pt("2026-12-10", "18:30", "Office", "Site B"), pt("2026-12-10", "21:15", "Outside")];
    const r = await autoOut.lastSeenAtWork(pool, day, cut);
    expect(r.at).toEqual(ist("2026-12-10", "21:15"));
  });

  test("no reading after Punch In: one second after In, nothing counted", async () => {
    const r = await autoOut.lastSeenAtWork(pool, day, cut);
    expect(r.at).toEqual(new Date(+day.InTime + 1000));
    expect(r.note).toMatch(/HR to set/);
  });
});

describe("closeDay", () => {
  test("cuts breaks and trips at Out, records Out with the note, writes the audit, commits", async () => {
    mockState.points = [pt("2026-12-10", "19:01", "Inside"), pt("2026-12-10", "19:06", "Outside")];
    expect(await autoOut.closeDay(pool, day)).toBe(true);
    const out = ist("2026-12-10", "19:06");
    const i = (re) => mockState.queries.findIndex((q) => re.test(q));
    expect(i(/DELETE FROM dbo.EmployeeAttendanceBreak/)).toBeGreaterThan(-1);
    expect(i(/AutoDismissed = 1/)).toBeGreaterThan(-1);
    const upd = i(/UPDATE dbo.EmployeeAttendance SET OutTime/);
    expect(mockState.inputs[upd].O).toEqual(out);
    expect(mockState.inputs[upd].N).toMatch(/07:06 pm/);
    expect(i(/N'AUTO_OUT'/)).toBeGreaterThan(upd);
    expect(mockState.committed).toBe(true);
  });

  test("already punched out meanwhile: rolls back", async () => {
    mockState.outUpdated = 0;
    expect(await autoOut.closeDay(pool, day)).toBe(false);
    expect(mockState.rolledBack).toBe(true);
    expect(mockState.queries.some((q) => /N'AUTO_OUT'/.test(q))).toBe(false);
  });
});

describe("giveReason", () => {
  test("needs at least 5 characters", async () => {
    await expect(autoOut.giveReason(pool, 26, 7, "no")).rejects.toThrow(/at least 5/);
  });
  test("a day that is not auto punched-out (or already explained) is refused", async () => {
    await expect(autoOut.giveReason(pool, 26, 7, "Forgot, left at 7 pm")).rejects.toThrow(/not found or already/);
  });
});

describe("msToNextRun", () => {
  test("before 11:59 PM IST: later the same night", () => {
    expect(autoOut.msToNextRun(+ist("2026-12-10", "23:00"))).toBe(59 * 60_000 + 30_000);
  });
  test("after 11:59:30 PM IST: the next night", () => {
    expect(autoOut.msToNextRun(+ist("2026-12-11", "00:10"))).toBe((23 * 60 + 49) * 60_000 + 30_000);
  });
});
