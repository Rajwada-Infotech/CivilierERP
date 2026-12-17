"use strict";
/**
 * My team (reporting managers): the employees whose Employee Master "Reporting To" is me.
 *
 *   today      each team member's day: working / on snap / done / not punched / on leave / week off / holiday,
 *              with In / Out, late minutes and when their phone last sent a location.
 *   approvals  their requests waiting for a decision: leave, attendance corrections, comp-off, punch-out requests.
 *   decide     approve / reject one of them — only for my own team. The same rules and audit as HR's screens
 *              (services/attendanceRequests.js, punchOutRequests.js); HR can still decide them too.
 * Expense claims, profile changes and resignations stay with HR (Employee Requests).
 */
const { sql } = require("../db");
const { notifyEmployee } = require("./employeeNotify");

class TeamError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const IST_MIN = 330;
const istToday = () => new Date(Date.now() + IST_MIN * 60_000).toISOString().slice(0, 10);
const ymd = (d) => new Date(d).toISOString().slice(0, 10);

async function members(pool, managerId) {
  return (await pool.request().input("M", sql.Int, managerId).query(`
    SELECT EmployeeId, EmployeeCode, EmployeeName, Designation, Department, PhotoBase64
    FROM dbo.EmployeeMaster WHERE ReportingManagerId = @M AND IsActive = 1 ORDER BY EmployeeName`)).recordset;
}
async function isMine(pool, managerId, employeeId) {
  const r = await pool.request().input("M", sql.Int, managerId).input("E", sql.Int, employeeId)
    .query("SELECT 1 AS x FROM dbo.EmployeeMaster WHERE EmployeeId = @E AND ReportingManagerId = @M");
  if (!r.recordset.length) throw new TeamError("This person is not in your team.", 403);
}

/** Today for each team member. */
async function today(pool, managerId) {
  const team = await members(pool, managerId);
  if (!team.length) return { isManager: false, date: istToday(), members: [] };
  const d = istToday();
  const ea = require("./employeeAttendance");
  const recs = (await ea.listRecords(pool, { from: d, to: d })).filter((r) => team.some((t) => t.EmployeeId === r.employeeId));
  const ids = JSON.stringify(team.map((t) => t.EmployeeId));
  const leave = (await pool.request().input("Ids", sql.NVarChar(sql.MAX), ids).input("D", sql.Date, d).query(`
    SELECT EmployeeId, LeaveType, IsHalfDay FROM dbo.LeaveRecord
    WHERE EmployeeId IN (SELECT CAST([value] AS INT) FROM OPENJSON(@Ids)) AND IsActive = 1 AND Status = N'Approved' AND FromDate <= @D AND ToDate >= @D`).catch(() => ({ recordset: [] }))).recordset;
  const hol = (await pool.request().input("D", sql.Date, d).query("SELECT TOP 1 HolidayName FROM dbo.HolidayMaster WHERE IsActive = 1 AND HolidayDate = @D")).recordset[0];
  const lastLoc = new Map((await pool.request().input("Ids", sql.NVarChar(sql.MAX), JSON.stringify(recs.map((r) => r.attendanceId))).query(`
    IF OBJECT_ID('dbo.EmployeeLocationPoint', 'U') IS NOT NULL
      SELECT AttendanceId, MAX(PointAt) AS At FROM dbo.EmployeeLocationPoint
      WHERE AttendanceId IN (SELECT CAST([value] AS INT) FROM OPENJSON(@Ids)) GROUP BY AttendanceId
    ELSE SELECT TOP 0 0 AS AttendanceId, CAST(NULL AS DATETIME2) AS At`)).recordset.map((x) => [x.AttendanceId, x.At]));
  const weekOff = require("./weekOff");
  const out = [];
  for (const t of team) {
    const r = recs.find((x) => x.employeeId === t.EmployeeId);
    const lv = leave.find((l) => l.EmployeeId === t.EmployeeId);
    let state, note = null;
    if (r) {
      state = r.outTime ? "Done" : r.status === "On Break" ? "On snap" : "Working";
      if (r.lateMinutes) note = `Late ${r.lateMinutes} min`;
    } else if (lv) { state = "On leave"; note = `${lv.LeaveType}${lv.IsHalfDay ? " (half day)" : ""}`; }
    else if (hol) { state = "Holiday"; note = hol.HolidayName; }
    else if ((await weekOff.forEmployee(pool, t.EmployeeId, d, d)).isOff(d)) state = "Week off";
    else state = "Not punched";
    const at = r ? lastLoc.get(r.attendanceId) : null;
    out.push({
      employeeId: t.EmployeeId, code: t.EmployeeCode, name: t.EmployeeName, designation: t.Designation, department: t.Department,
      hasPhoto: !!t.PhotoBase64, state, note, inTime: r?.inTime ?? null, outTime: r?.outTime ?? null, lateMinutes: r?.lateMinutes ?? null,
      netSeconds: r ? (r.netSeconds ?? r.live?.netSeconds ?? null) : null, inPlace: r?.inWorkLocation?.name ?? null,
      lastLocationAt: at ? new Date(at).toISOString() : null,
    });
  }
  const count = (s) => out.filter((x) => x.state === s).length;
  return {
    isManager: true, date: d, members: out,
    summary: { total: out.length, working: count("Working") + count("On snap"), done: count("Done"), notPunched: count("Not punched"),
      onLeave: count("On leave"), off: count("Week off") + count("Holiday"), late: out.filter((x) => x.lateMinutes).length },
  };
}

/** Requests from my team waiting for a decision. */
async function approvals(pool, managerId) {
  const team = await members(pool, managerId);
  if (!team.length) return { isManager: false, items: [] };
  const ids = new Set(team.map((t) => t.EmployeeId));
  const name = new Map(team.map((t) => [t.EmployeeId, t.EmployeeName]));
  const items = [];
  const lv = (await pool.request().input("Ids", sql.NVarChar(sql.MAX), JSON.stringify([...ids])).query(`
    SELECT LeaveId, EmployeeId, LeaveType, FromDate, ToDate, TotalDays, Reason, CreatedAt FROM dbo.LeaveRecord
    WHERE EmployeeId IN (SELECT CAST([value] AS INT) FROM OPENJSON(@Ids)) AND IsActive = 1 AND Status = N'Pending' ORDER BY FromDate`)).recordset;
  for (const l of lv) items.push({ kind: "leave", id: l.LeaveId, employeeId: l.EmployeeId, employeeName: name.get(l.EmployeeId),
    title: `${l.LeaveType} leave · ${Number(l.TotalDays)} day${Number(l.TotalDays) === 1 ? "" : "s"}`,
    detail: `${ymd(l.FromDate)}${ymd(l.ToDate) !== ymd(l.FromDate) ? ` → ${ymd(l.ToDate)}` : ""}`, reason: l.Reason, at: new Date(l.CreatedAt).toISOString() });
  const ar = require("./attendanceRequests");
  for (const c of (await ar.listCorrections(pool, "Pending")).requests.filter((x) => ids.has(x.employeeId)))
    items.push({ kind: "correction", id: c.requestId, employeeId: c.employeeId, employeeName: c.employeeName,
      title: c.kind === "MissedDay" ? "Forgot to punch" : "Wrong In / Out time",
      detail: `${c.date} · ${c.currentIn ? `${c.currentIn}–${c.currentOut ?? "no out"} → ` : ""}${c.requestedIn}–${c.requestedOut ?? c.currentOut ?? "—"}`, reason: c.reason, at: c.requestedAt });
  for (const c of (await ar.listCompOff(pool, "Pending")).requests.filter((x) => ids.has(x.employeeId)))
    items.push({ kind: "compoff", id: c.requestId, employeeId: c.employeeId, employeeName: c.employeeName,
      title: `Comp-off · ${c.days === 1 ? "full day" : "half day"}`, detail: `Worked ${c.workDate}${c.hours != null ? ` (${c.hours} h)` : ""}`, reason: c.reason, at: c.requestedAt });
  const po = await require("./punchOutRequests").list(pool, "Pending");
  for (const p of (po.requests || []).filter((x) => ids.has(x.employeeId)))
    items.push({ kind: "punchout", id: p.requestId, employeeId: p.employeeId, employeeName: p.employeeName,
      title: "Missed punch-out", detail: `${p.date} · Out ${p.requestedOut}`, reason: p.reason, at: p.requestedAt });
  items.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return { isManager: true, items };
}

/** Approve / reject one request of my team. `user` = the manager's login (for the audit). */
async function decide(pool, managerId, user, kind, id, { approve, note }) {
  const memo = String(note || "").trim();
  if (!approve && memo.length < 3) throw new TeamError("Write why it is rejected.");
  const who = { ...user, name: user?.name || user?.email };
  if (kind === "leave") {
    const l = (await pool.request().input("Id", sql.Int, Number(id)).query("SELECT * FROM dbo.LeaveRecord WHERE LeaveId = @Id")).recordset[0];
    if (!l) throw new TeamError("Leave not found.", 404);
    await isMine(pool, managerId, l.EmployeeId);
    if (l.Status !== "Pending") throw new TeamError(`Already ${String(l.Status).toLowerCase()}.`, 409);
    const st = approve ? "Approved" : "Rejected";
    await pool.request().input("Id", sql.Int, l.LeaveId).input("S", sql.NVarChar(20), st)
      .input("R", sql.NVarChar(500), `${approve ? "Approved" : "Rejected"} by ${who.name} (reporting manager)${memo ? `: ${memo}` : ""}`.slice(0, 500))
      .input("U", sql.Int, user?.userId ?? null)
      .query("UPDATE dbo.LeaveRecord SET Status = @S, HrRemarks = @R, UpdatedBy = @U, UpdatedAt = SYSUTCDATETIME() WHERE LeaveId = @Id AND Status = N'Pending'");
    await require("../redis").bumpCacheVersion("leave-record").catch(() => {});
    await notifyEmployee(pool, l.EmployeeId, "leave_decision", `Leave ${st.toLowerCase()}`,
      `${l.LeaveType} leave ${ymd(l.FromDate)}${ymd(l.ToDate) !== ymd(l.FromDate) ? ` – ${ymd(l.ToDate)}` : ""} was ${st.toLowerCase()} by ${who.name}${memo ? `: ${memo}` : "."}`, l.LeaveId, "leave");
    return { ok: true };
  }
  if (kind === "correction" || kind === "compoff") {
    const table = kind === "correction" ? "AttendanceCorrectionRequest" : "CompOffRequest";
    const q = (await pool.request().input("Id", sql.Int, Number(id)).query(`SELECT EmployeeId FROM dbo.${table} WHERE RequestId = @Id`)).recordset[0];
    if (!q) throw new TeamError("Request not found.", 404);
    await isMine(pool, managerId, q.EmployeeId);
    const ar = require("./attendanceRequests");
    return kind === "correction" ? ar.decideCorrection(pool, who, id, !!approve, memo) : ar.decideCompOff(pool, who, id, !!approve, memo);
  }
  if (kind === "punchout") {
    const q = (await pool.request().input("Id", sql.Int, Number(id)).query("SELECT EmployeeId FROM dbo.AttendancePunchOutRequest WHERE RequestId = @Id")).recordset[0];
    if (!q) throw new TeamError("Request not found.", 404);
    await isMine(pool, managerId, q.EmployeeId);
    return require("./punchOutRequests").decide(pool, who, id, !!approve, memo, require("./employeeAttendance").syncById);
  }
  throw new TeamError("Unknown request.");
}

module.exports = { TeamError, members, today, approvals, decide };
