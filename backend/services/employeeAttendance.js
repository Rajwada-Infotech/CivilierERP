"use strict";

// backend/services/employeeAttendance.js
//
// Employee clock In / Out / Break for the HR and Payroll module.
//
// Rules this enforces (all server-side — the buttons just call these):
//   • Every timestamp comes from the database clock (SYSUTCDATETIME()); nothing the browser
//     sends is ever used as a punch time, so an employee can't type or back-date one.
//   • One attendance record per employee per day (AttendanceDate = the Indian calendar date of
//     the In Time). In Time once; Out Time only after In and only once.
//   • Breaks: Start only while working, Stop only while on a break, never two at once (also
//     guarded by a unique index). Out Time is refused while a break is running.
//   • Durations are never stored — they are derived from the timestamps every time, so they are
//     correct across noon and midnight and can't go stale after an HR correction.
//   • A session still open after STALE_HOURS (forgot Out / Break Stop) stops blocking a new In
//     and is flagged "Incomplete" for HR.
//   • HR corrections require a reason and are written to EmployeeAttendanceAudit.

const punchPhotos = require("./punchPhotos");
const autoOut = require("./autoPunchOut");
const weekOff = require("./weekOff");
const { sql } = require("../db");
const { bumpCacheVersion } = require("../redis");

const STALE_HOURS = 18;
const IST_OFFSET_MIN = 330;

class AttendanceError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

const toIso = (d) => (d ? new Date(d).toISOString() : null);
const secs = (a, b) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 1000));

/** Indian calendar date (YYYY-MM-DD) of an instant. */
function istDate(d) {
  return new Date(new Date(d).getTime() + IST_OFFSET_MIN * 60_000).toISOString().slice(0, 10);
}

// ─── Calculation ─────────────────────────────────────────────────────────────

/** "HH:MM" (IST) on an IST date → the instant. */
const istAt = (date, hhmm) => new Date(Date.parse(`${date}T${String(hhmm).trim().padStart(5, "0")}:00+05:30`));

/**
 * Late In / early Out against the shift copied onto the day (migration 769). Late: In after shift start + grace
 * (counted from the shift start). Early Out: Out before shift end − grace. Beyond shift: Out after the shift end.
 * A night shift (end at or before start) ends the next day. No shift → all null.
 */
function shiftFigures(rec, inT, outT) {
  const none = { shift: null, lateMinutes: null, earlyOutMinutes: null, beyondShiftMinutes: null };
  if (!rec.ShiftIn || !rec.ShiftOut || !/^\d{1,2}:\d{2}$/.test(String(rec.ShiftIn).trim()) || !/^\d{1,2}:\d{2}$/.test(String(rec.ShiftOut).trim())) return none;
  const date = typeof rec.AttendanceDate === "string" ? rec.AttendanceDate.slice(0, 10) : istDate(rec.AttendanceDate);
  const start = istAt(date, rec.ShiftIn);
  let end = istAt(date, rec.ShiftOut);
  if (end <= start) end = new Date(end.getTime() + 86_400_000);
  const grace = Math.max(0, Number(rec.GraceMinutes) || 0);
  const mins = (ms) => Math.round(ms / 60_000);
  const lateMs = inT - start;
  const earlyMs = outT ? end - outT : 0;
  return {
    shift: { id: rec.ShiftId ?? null, in: String(rec.ShiftIn).trim(), out: String(rec.ShiftOut).trim(), graceMinutes: grace },
    lateMinutes: lateMs > grace * 60_000 ? mins(lateMs) : 0,
    earlyOutMinutes: outT && earlyMs > grace * 60_000 ? mins(earlyMs) : outT ? 0 : null,
    beyondShiftMinutes: outT ? Math.max(0, mins(outT - end)) : null,
  };
}

/**
 * Derived figures for one attendance record + its breaks.
 *   totalSec = Out − In            (null until Out is recorded)
 *   breakSec = Σ completed breaks that come off working time (a "Meeting at other office" is work, so it doesn't)
 *   netSec   = totalSec − breakSec
 *   extraSec = Σ time beyond each break's allowance (copied onto the break when it started; migration 673)
 * Plus live figures for a session still running, a status and review flags.
 */
function compute(rec, breaks, now = new Date()) {
  const inT = new Date(rec.InTime);
  const outT = rec.OutTime ? new Date(rec.OutTime) : null;
  const sorted = [...breaks].sort((a, b) => new Date(a.BreakStart) - new Date(b.BreakStart));
  const stale = !outT && now - inT > STALE_HOURS * 3_600_000;
  const list = sorted.map((b, i) => {
    const allowedSeconds = b.AllowedMinutes != null ? Number(b.AllowedMinutes) * 60 : null;
    const seconds = b.BreakEnd ? secs(b.BreakStart, b.BreakEnd) : null;
    const running = !b.BreakEnd && !outT && !stale ? secs(b.BreakStart, now) : 0; // a break still going on, up to now
    return {
      breakId: b.BreakId,
      no: i + 1,
      start: toIso(b.BreakStart),
      end: toIso(b.BreakEnd),
      seconds,
      open: !b.BreakEnd,
      hrEdited: !!b.IsHrEdited,
      type: b.BreakType ?? "Snap",
      note: b.BreakNote ?? null,
      deduct: b.DeductFromWork == null ? true : !!b.DeductFromWork,
      fromMovement: !!b.IsMovement,
      unverified: !!b.Unverified,
      allowedSeconds,
      overSeconds: allowedSeconds != null ? Math.max(0, (seconds ?? running) - allowedSeconds) : 0,
    };
  });
  const openBreak = list.find((b) => b.open) || null;
  const breakSec = list.reduce((s, b) => s + (b.deduct && !b.unverified ? b.seconds || 0 : 0), 0);
  // Tracking interruptions HR hasn't reviewed: not counted as break, and not counted as paid work until approved.
  const unverifiedSec = list.reduce((s, b) => s + (b.unverified ? b.seconds || 0 : 0), 0);
  const officialSec = list.reduce((s, b) => s + (!b.deduct ? b.seconds || 0 : 0), 0);
  const extraSec = list.reduce((s, b) => s + b.overSeconds, 0);

  const flags = [];
  if (!outT && stale) flags.push("MISSING_OUT");
  if (openBreak && (outT || stale)) flags.push("OPEN_BREAK");

  const totalSec = outT ? secs(inT, outT) : null;
  const netSec = totalSec != null ? Math.max(0, totalSec - breakSec - unverifiedSec) : null;

  let status;
  if (flags.length) status = "Incomplete";
  else if (outT) status = "Present";
  else status = openBreak ? "On Break" : "Working";

  const shift = shiftFigures(rec, inT, outT);

  // Live figures for a running session (shown ticking on the employee's screen).
  const sessionSoFar = !outT ? secs(inT, now) : null;
  const liveBreakSec = breakSec + (openBreak && openBreak.deduct && !outT ? secs(openBreak.start, now) : 0);

  return {
    attendanceId: rec.AttendanceId,
    employeeId: rec.EmployeeId,
    employeeCode: rec.EmployeeCode ?? null,
    employeeName: rec.EmployeeName ?? null,
    companyId: rec.CompanyId ?? null,
    companyName: rec.CompanyName ?? null,
    department: rec.Department ?? null,
    projectId: rec.ProjectId ?? null,
    projectName: rec.ProjectName ?? null,
    attendanceDate: typeof rec.AttendanceDate === "string" ? rec.AttendanceDate.slice(0, 10) : toIso(rec.AttendanceDate)?.slice(0, 10),
    inTime: toIso(inT),
    outTime: toIso(outT),
    breakCount: list.length,
    breaks: list,
    breakSeconds: breakSec,
    unverifiedSeconds: unverifiedSec,
    officialSeconds: officialSec,
    extraSeconds: extraSec,
    totalSeconds: totalSec,
    netSeconds: netSec,
    status,
    flags,
    // The day's shift (copied at Punch In, migration 769) and late In / early Out against it, beyond its grace.
    shift: shift.shift,
    lateMinutes: shift.lateMinutes,
    earlyOutMinutes: shift.earlyOutMinutes,
    beyondShiftMinutes: shift.beyondShiftMinutes,
    hrEdited: !!rec.IsHrEdited,
    // Evidence captured at the punch on the Employee Portal (photos are fetched separately, see getPhoto).
    inLocation: rec.InLatitude != null ? { lat: Number(rec.InLatitude), lng: Number(rec.InLongitude), accuracyM: rec.InAccuracyM ?? null } : null,
    outLocation: rec.OutLatitude != null ? { lat: Number(rec.OutLatitude), lng: Number(rec.OutLongitude), accuracyM: rec.OutAccuracyM ?? null } : null,
    movementAlerts: Number(rec.MovementAlerts || 0),
    inWorkLocation: rec.InLocationId != null ? { id: rec.InLocationId, name: rec.InLocationName || null, distanceM: rec.InDistanceM ?? null } : null,
    outWorkLocation: rec.OutLocationId != null ? { id: rec.OutLocationId, name: rec.OutLocationName || null, distanceM: rec.OutDistanceM ?? null } : null,
    hasInPhoto: !!rec.HasInPhoto,
    hasOutPhoto: !!rec.HasOutPhoto,
    // Not punched out: the server closed the day at 11:59 PM with the last time GPS saw the employee at work (migration 754).
    autoOut: rec.AutoOutAt ? { at: toIso(rec.AutoOutAt), note: rec.AutoOutNote ?? null, reason: rec.MissedOutReason ?? null, reasonAt: toIso(rec.MissedOutReasonAt) } : null,
    live: !outT && !stale ? { sessionSeconds: sessionSoFar, breakSeconds: liveBreakSec, netSeconds: Math.max(0, sessionSoFar - liveBreakSec - unverifiedSec) } : null,
  };
}

// ─── Loading ─────────────────────────────────────────────────────────────────

/** The employee's assigned shift with its grace: { name, in, out, graceMinutes } or null. */
async function myShift(pool, employeeId) {
  const r = await pool.request().input("E", sql.Int, employeeId).query(`
    IF COL_LENGTH('dbo.EmployeeMaster', 'ShiftId') IS NOT NULL AND COL_LENGTH('dbo.ShiftMaster', 'GraceId') IS NOT NULL
      EXEC sp_executesql N'SELECT s.ShiftName, s.InTime, s.OutTime, gt.TimeMinutes FROM dbo.EmployeeMaster e
             JOIN dbo.ShiftMaster s ON s.ShiftId = e.ShiftId AND s.IsActive = 1
             LEFT JOIN dbo.GraceTimeMaster gt ON gt.GraceId = s.GraceId AND gt.IsActive = 1
             WHERE e.EmployeeId = @Emp', N'@Emp INT', @Emp = @E
    ELSE SELECT TOP 0 1 AS x`).catch(() => ({ recordset: [] }));
  const x = r.recordset[0];
  return x && x.InTime ? { name: x.ShiftName, in: String(x.InTime).trim().slice(0, 5), out: String(x.OutTime).trim().slice(0, 5), graceMinutes: Number(x.TimeMinutes) || 0 } : null;
}

/** Copy the employee's current shift and its grace onto the day (migration 769). No shift → nothing copied. */
async function stampShift(pool, attendanceId) {
  await pool.request().input("Id", sql.Int, attendanceId).query(`
    IF COL_LENGTH('dbo.EmployeeAttendance', 'ShiftIn') IS NOT NULL AND COL_LENGTH('dbo.ShiftMaster', 'GraceId') IS NOT NULL
      EXEC sp_executesql N'UPDATE a SET ShiftId = s.ShiftId, ShiftIn = LEFT(LTRIM(s.InTime), 5), ShiftOut = LEFT(LTRIM(s.OutTime), 5), GraceMinutes = gt.TimeMinutes
             FROM dbo.EmployeeAttendance a
             JOIN dbo.EmployeeMaster e ON e.EmployeeId = a.EmployeeId
             JOIN dbo.ShiftMaster s ON s.ShiftId = e.ShiftId
             LEFT JOIN dbo.GraceTimeMaster gt ON gt.GraceId = s.GraceId AND gt.IsActive = 1
             WHERE a.AttendanceId = @Att', N'@Att INT', @Att = @Id`).catch((e) => console.warn("[employeeAttendance] shift stamp:", e.message));
}

const recordSelect = (auto) => `
  SELECT a.AttendanceId, a.EmployeeId, e.EmployeeCode, e.EmployeeName, e.CompanyId, comp.name AS CompanyName,
         e.Department, a.ProjectId, pr.name AS ProjectName, CONVERT(NVARCHAR(10), a.AttendanceDate, 23) AS AttendanceDate,
         a.InTime, a.OutTime, a.IsHrEdited,
         a.InLatitude, a.InLongitude, a.InAccuracyM, a.OutLatitude, a.OutLongitude, a.OutAccuracyM,
         (SELECT COUNT(*) FROM dbo.EmployeeAttendanceMovement m WHERE m.AttendanceId = a.AttendanceId
            AND (m.Kind = N'LocationOff' OR (m.Kind = N'Outside' AND m.HasVisit = 0 AND m.Reason IS NULL AND m.EndAt IS NOT NULL
              AND NOT ${require("./attendanceMovement").visitCopySql("m")}))
            ${auto.dismissed ? "AND ISNULL(m.AutoDismissed, 0) = 0" : ""}) AS MovementAlerts,
         ${auto.out ? "a.AutoOutAt, a.AutoOutNote, a.MissedOutReason, a.MissedOutReasonAt," : ""}
         a.InLocationId, inl.LocationName AS InLocationName, a.InDistanceM, a.OutLocationId, outl.LocationName AS OutLocationName, a.OutDistanceM,
         ${auto.shift ? "a.ShiftId, a.ShiftIn, a.ShiftOut, a.GraceMinutes," : ""}
         CASE WHEN a.InPhoto IS NULL THEN 0 ELSE 1 END AS HasInPhoto, CASE WHEN a.OutPhoto IS NULL THEN 0 ELSE 1 END AS HasOutPhoto
  FROM dbo.EmployeeAttendance a
  JOIN dbo.EmployeeMaster e ON e.EmployeeId = a.EmployeeId
  LEFT JOIN dbo.enterprise comp ON comp.id = e.CompanyId
  LEFT JOIN dbo.enterprise pr ON pr.id = a.ProjectId
  LEFT JOIN dbo.WorkLocationMaster inl ON inl.LocationId = a.InLocationId
  LEFT JOIN dbo.WorkLocationMaster outl ON outl.LocationId = a.OutLocationId
`;
// Optional columns: auto punch-out (754) and dismissed drift trips (721). Cached once found.
let selectCols = null;
async function selectFor(pool) {
  if (selectCols?.out && selectCols?.dismissed && selectCols?.shift) return recordSelect(selectCols);
  const c = (await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeAttendance', 'AutoOutAt') AS o, COL_LENGTH('dbo.EmployeeAttendanceMovement', 'AutoDismissed') AS d, COL_LENGTH('dbo.EmployeeAttendance', 'ShiftIn') AS s")).recordset[0];
  selectCols = { out: !!c.o, dismissed: !!c.d, shift: !!c.s };
  return recordSelect(selectCols);
}

function bindFilters(request, f = {}) {
  const where = [];
  if (f.from)       { request.input("From", sql.Date, f.from); where.push("a.AttendanceDate >= @From"); }
  if (f.to)         { request.input("To", sql.Date, f.to); where.push("a.AttendanceDate <= @To"); }
  if (f.employeeId) { request.input("EmpId", sql.Int, f.employeeId); where.push("a.EmployeeId = @EmpId"); }
  if (f.companyId)  { request.input("CompanyId", sql.Int, f.companyId); where.push("e.CompanyId = @CompanyId"); }
  if (f.department) { request.input("Dept", sql.NVarChar(100), f.department); where.push("e.Department = @Dept"); }
  if (f.projectId)  { request.input("ProjectId", sql.Int, f.projectId); where.push("a.ProjectId = @ProjectId"); }
  return where.length ? `WHERE ${where.join(" AND ")}` : "";
}

async function loadBreaks(pool, attendanceIds) {
  const map = new Map();
  if (!attendanceIds.length) return map;
  // Ids are integers we just read from the DB; inlined to avoid a 2,100-parameter limit.
  const r = await pool.request().query(`
    SELECT BreakId, AttendanceId, BreakStart, BreakEnd, IsHrEdited, BreakType, BreakNote, AllowedMinutes, DeductFromWork
    FROM dbo.EmployeeAttendanceBreak WHERE AttendanceId IN (${attendanceIds.map((i) => Number(i)).join(",")})
  `);
  for (const b of r.recordset) {
    if (!map.has(b.AttendanceId)) map.set(b.AttendanceId, []);
    map.get(b.AttendanceId).push(b);
  }
  // Time away from the office counts as break: a trip outside (not to one of the employee's tagged visit offices, not
  // ignored as GPS drift) and location switched off / tracking lost. Only the part not already inside a break is added.
  for (const m of await loadAwayTime(pool, attendanceIds)) {
    if (!map.has(m.AttendanceId)) map.set(m.AttendanceId, []);
    const real = map.get(m.AttendanceId).filter((b) => !b.IsMovement && b.BreakEnd);
    let piece = 0;
    // Only inside the day's In – Out (HR may have corrected them since): a spell running past Out, or into a later day,
    // never adds more break than the day has.
    const from = Math.max(+new Date(m.StartAt), m.InTime ? +new Date(m.InTime) : -Infinity);
    const to = Math.min(+new Date(m.EndAt), m.OutTime ? +new Date(m.OutTime) : Date.now());
    if (!(to > from)) continue;
    for (const [s0, e0] of subtract([from, to], real.map((b) => [+new Date(b.BreakStart), +new Date(b.BreakEnd)]))) {
      if (e0 - s0 < 1000) continue;
      map.get(m.AttendanceId).push({
        BreakId: -(m.MovementId * 10 + piece++), AttendanceId: m.AttendanceId, BreakStart: new Date(s0), BreakEnd: new Date(e0), IsHrEdited: 0,
        BreakType: m.Kind === "Outside" ? "Outside office" : m.Kind === "LocationOff" ? "Location disabled" : (m.Cause || "Tracking stopped"),
        BreakNote: m.Reason || null, AllowedMinutes: null, DeductFromWork: 1, IsMovement: 1, MovementId: m.MovementId,
        // A tracking interruption is not a confirmed break: until HR decides it is "unverified" — not break, not paid work.
        Unverified: m.Kind !== "Outside" && m.ReviewDecision !== "Break" ? 1 : 0,
      });
    }
  }
  return map;
}

/** [s, e] minus the given intervals → the pieces left. */
function subtract([s, e], cuts) {
  let parts = [[s, e]];
  for (const [cs, ce] of cuts) {
    parts = parts.flatMap(([a, b]) => (ce <= a || cs >= b ? [[a, b]] : [[a, Math.min(b, cs)], [Math.max(a, ce), b]].filter(([x, y]) => y > x)));
  }
  return parts;
}

let movementCols = null;
let movementReview = false;
async function loadAwayTime(pool, attendanceIds) {
  if (!attendanceIds.length) return [];
  if (movementCols == null) {
    const t = (await pool.request().query("SELECT OBJECT_ID('dbo.EmployeeAttendanceMovement', 'U') AS t, COL_LENGTH('dbo.EmployeeAttendanceMovement', 'AutoDismissed') AS d, COL_LENGTH('dbo.EmployeeAttendanceMovement', 'ReviewDecision') AS r")).recordset[0];
    movementCols = !t.t ? "none" : t.d ? "audit" : "basic";
    movementReview = !!t.r;
  }
  if (movementCols === "none") return [];
  const { isWorkReason, loadReasons, visitCopySql } = require("./attendanceMovement");
  const r = await pool.request().query(`
    SELECT CASE WHEN m.Kind = N'Outside' AND ${visitCopySql("m")} THEN 1 ELSE 0 END AS VisitCopy, m.MovementId, m.AttendanceId, m.Kind, m.StartAt, m.EndAt, m.Reason, a.InTime, a.OutTime
           ${movementReview ? ", m.ReviewDecision, m.Cause" : ", NULL AS ReviewDecision, NULL AS Cause"}
    FROM dbo.EmployeeAttendanceMovement m JOIN dbo.EmployeeAttendance a ON a.AttendanceId = m.AttendanceId
    WHERE m.AttendanceId IN (${attendanceIds.map((i) => Number(i)).join(",")}) AND m.EndAt IS NOT NULL
      AND (m.Kind IN (N'LocationOff', N'TrackingLost') OR (m.Kind = N'Outside' AND m.HasVisit = 0))
      ${movementCols === "audit" ? "AND ISNULL(m.AutoDismissed, 0) = 0" : ""}`);
  // A trip outside for work (site visit, client meeting, bank work, material purchase) is duty, not break.
  await loadReasons(pool);
  // HR reviewed a tracking interruption as work → not away time.
  // HR's (or the automatic) decision wins; otherwise a work reason makes a trip duty.
  // A second copy of a trip that took in an office visit is that same trip: not away time either.
  return r.recordset.filter((x) => (x.ReviewDecision ? x.ReviewDecision !== "Work" : !(x.Kind === "Outside" && (x.VisitCopy || isWorkReason(x.Reason)))));
}

/** Computed records for the filters (newest first). `status` filters on the derived status / "flagged". */
async function listRecords(pool, filters = {}, now = new Date()) {
  const request = pool.request();
  const where = bindFilters(request, filters);
  const r = await request.query(`SELECT TOP 5000 * FROM (${await selectFor(pool)} ${where}) x ORDER BY AttendanceDate DESC, EmployeeName`);
  const breaks = await loadBreaks(pool, r.recordset.map((x) => x.AttendanceId));
  let rows = r.recordset.map((rec) => compute(rec, breaks.get(rec.AttendanceId) || [], now));
  if (filters.status === "Flagged") rows = rows.filter((x) => x.flags.length > 0);
  else if (filters.status === "AutoOut") rows = rows.filter((x) => !!x.autoOut);
  else if (filters.status === "PendingReview") rows = rows.filter((x) => x.unverifiedSeconds > 0);
  else if (filters.status === "Late") rows = rows.filter((x) => x.lateMinutes > 0);
  else if (filters.status === "EarlyOut") rows = rows.filter((x) => x.earlyOutMinutes > 0);
  else if (filters.status) rows = rows.filter((x) => x.status === filters.status);
  return rows;
}

async function getRecord(pool, attendanceId, now = new Date()) {
  const r = await pool.request().input("Id", sql.Int, attendanceId).query(`${await selectFor(pool)} WHERE a.AttendanceId = @Id`);
  const rec = r.recordset[0];
  if (!rec) return null;
  const breaks = await loadBreaks(pool, [attendanceId]);
  return compute(rec, breaks.get(attendanceId) || [], now);
}

async function getAudit(pool, attendanceId) {
  const r = await pool.request().input("Id", sql.Int, attendanceId).query(`
    SELECT AuditId, Action, Detail, Reason, ChangedBy, ChangedAt FROM dbo.EmployeeAttendanceAudit
    WHERE AttendanceId = @Id ORDER BY ChangedAt DESC, AuditId DESC
  `);
  return r.recordset.map((a) => ({ ...a, ChangedAt: toIso(a.ChangedAt) }));
}

async function audit(pool, { attendanceId, employeeId, action, detail, reason, by }) {
  await pool.request()
    .input("A", sql.Int, attendanceId ?? null).input("E", sql.Int, employeeId)
    .input("Act", sql.NVarChar(30), action).input("D", sql.NVarChar(sql.MAX), detail ?? null)
    .input("R", sql.NVarChar(500), reason ?? null).input("By", sql.NVarChar(150), by)
    .query(`INSERT INTO dbo.EmployeeAttendanceAudit (AttendanceId, EmployeeId, Action, Detail, Reason, ChangedBy) VALUES (@A, @E, @Act, @D, @R, @By)`);
}

// ─── Keep Attendance Records (the payroll sheet) in step with punches ────────

const hhmmIst = (d) => new Date(new Date(d).getTime() + IST_OFFSET_MIN * 60_000).toISOString().slice(11, 16);

/**
 * Makes dbo.AttendanceRecord (migration 672) show this employee's punch for `date` (IST YYYY-MM-DD): a 'Punch' row is
 * created / updated to Present with the In and Out time, or removed if the punch is gone. A row somebody entered by hand
 * (Source 'Manual') is never changed. Never throws -- the punch itself has already succeeded.
 */
// A past day punched In with no Out is "Incomplete" (not counted) until a punch-out request is approved.
// Before migration 749 the Attendance Record can't hold "Incomplete", so it stays "Present" there.
let canIncomplete = null;
async function dayStatus(pool, punch, date) {
  if (punch.OutTime || String(date).slice(0, 10) >= new Date(Date.now() + IST_OFFSET_MIN * 60_000).toISOString().slice(0, 10)) return "Present";
  if (canIncomplete !== true) canIncomplete = !!(await pool.request().query("SELECT OBJECT_ID('dbo.AttendancePunchOutRequest','U') AS t")).recordset[0].t;
  return canIncomplete ? "Incomplete" : "Present";
}

async function syncAttendanceRecord(pool, employeeId, date) {
  try {
    const punch = (await pool.request().input("E", sql.Int, employeeId).input("D", sql.Date, date)
      .query("SELECT InTime, OutTime FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND AttendanceDate = @D")).recordset[0];
    const row = (await pool.request().input("E", sql.Int, employeeId).input("D", sql.Date, date)
      .query("SELECT AttendanceId, Source FROM dbo.AttendanceRecord WHERE EmployeeId = @E AND AttendanceDate = @D")).recordset[0];
    if (!punch) {
      if (row?.Source === "Punch") await pool.request().input("Id", sql.Int, row.AttendanceId).query("DELETE FROM dbo.AttendanceRecord WHERE AttendanceId = @Id");
    } else if (!row) {
      await pool.request().input("E", sql.Int, employeeId).input("D", sql.Date, date).input("S", sql.NVarChar(20), await dayStatus(pool, punch, date))
        .input("In", sql.NVarChar(10), hhmmIst(punch.InTime)).input("Out", sql.NVarChar(10), punch.OutTime ? hhmmIst(punch.OutTime) : null)
        .query(`INSERT INTO dbo.AttendanceRecord (EmployeeId, AttendanceDate, Status, CheckIn, CheckOut, Remarks, IsActive, Source)
                VALUES (@E, @D, @S, @In, @Out, N'Employee punch', 1, N'Punch')`);
    } else if (row.Source === "Punch") {
      await pool.request().input("Id", sql.Int, row.AttendanceId).input("S", sql.NVarChar(20), await dayStatus(pool, punch, date))
        .input("In", sql.NVarChar(10), hhmmIst(punch.InTime)).input("Out", sql.NVarChar(10), punch.OutTime ? hhmmIst(punch.OutTime) : null)
        .query("UPDATE dbo.AttendanceRecord SET Status = @S, CheckIn = @In, CheckOut = @Out, IsActive = 1, UpdatedAt = SYSUTCDATETIME() WHERE AttendanceId = @Id");
    }
    await bumpCacheVersion("attendance-record");
  } catch (err) {
    console.warn("[employeeAttendance] attendance-record sync:", err.message);
  }
}

async function syncById(pool, attendanceId) {
  const r = (await pool.request().input("Id", sql.Int, attendanceId)
    .query("SELECT EmployeeId, CONVERT(NVARCHAR(10), AttendanceDate, 23) AS D FROM dbo.EmployeeAttendance WHERE AttendanceId = @Id")).recordset[0];
  if (r) await syncAttendanceRecord(pool, r.EmployeeId, r.D);
}

// ─── Employee self-service ───────────────────────────────────────────────────

/** The Employee Master record of the logged-in user, matched on e-mail. */
async function resolveEmployee(pool, user) {
  const email = String(user?.email || "").trim();
  if (!email) throw new AttendanceError("Your login has no e-mail address, so it can't be matched to an employee.", 403);
  const r = await pool.request().input("Email", sql.NVarChar(150), email).query(`
    SELECT e.EmployeeId, e.EmployeeCode, e.EmployeeName, e.CompanyId, comp.name AS CompanyName, e.Department, e.Designation
    FROM dbo.EmployeeMaster e LEFT JOIN dbo.enterprise comp ON comp.id = e.CompanyId
    WHERE e.IsActive = 1 AND LOWER(LTRIM(RTRIM(e.Email))) = LOWER(@Email)
  `);
  if (r.recordset.length === 0) {
    throw new AttendanceError("Your login isn't linked to an active Employee Master record — ask HR to set your e-mail on your employee record.", 403);
  }
  if (r.recordset.length > 1) {
    throw new AttendanceError("More than one employee record has your e-mail address — ask HR to fix the duplicate.", 403);
  }
  return r.recordset[0];
}

/** The session the employee is working in right now (open, not stale), else null. */
async function findActive(pool, employeeId) {
  const r = await pool.request().input("E", sql.Int, employeeId).query(`
    SELECT TOP 1 AttendanceId FROM dbo.EmployeeAttendance
    WHERE EmployeeId = @E AND OutTime IS NULL AND InTime >= DATEADD(HOUR, -${STALE_HOURS}, SYSUTCDATETIME())
    ORDER BY InTime DESC
  `);
  return r.recordset[0]?.AttendanceId ?? null;
}

async function dbNow(pool) {
  const r = await pool.request().query("SELECT SYSUTCDATETIME() AS Now");
  return new Date(r.recordset[0].Now);
}

/** What the employee's screen needs: today's record, which buttons are allowed, recent days. */
async function getMyState(pool, user) {
  const employee = await resolveEmployee(pool, user);
  // A day left open past 11:59 PM is closed now, so the screen and the reason prompt are right straight after midnight.
  await autoOut.run(pool, employee.EmployeeId).catch((e) => console.warn("[employeeAttendance] auto punch-out:", e.message));
  const now = await dbNow(pool);
  const activeId = await findActive(pool, employee.EmployeeId);
  let current = activeId ? await getRecord(pool, activeId, now) : null;
  if (!current) {
    const t = await pool.request().input("E", sql.Int, employee.EmployeeId).input("D", sql.Date, istDate(now))
      .query("SELECT AttendanceId FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND AttendanceDate = @D");
    if (t.recordset[0]) current = await getRecord(pool, t.recordset[0].AttendanceId, now);
  }
  const state = !current ? "NOT_STARTED" : current.outTime ? "COMPLETED" : current.status === "On Break" ? "ON_BREAK" : current.status === "Incomplete" ? "NOT_STARTED" : "WORKING";
  const allowed = {
    in: state === "NOT_STARTED",
    out: state === "WORKING",
    breakStart: state === "WORKING",
    breakStop: state === "ON_BREAK",
  };
  const history = await listRecords(pool, { employeeId: employee.EmployeeId, from: istDate(new Date(now.getTime() - 30 * 86_400_000)) }, now);
  return {
    employee: {
      id: employee.EmployeeId, code: employee.EmployeeCode, name: employee.EmployeeName,
      companyName: employee.CompanyName, department: employee.Department, designation: employee.Designation,
    },
    serverNow: toIso(now),
    today: istDate(now),
    state,
    allowed,
    current,
    history,
    // The employee's shift today (Employee Master → Shift Master, migration 769): shown before Punch In too.
    myShift: await myShift(pool, employee.EmployeeId),
    // When the server last received a location for the running day (the app's "tracking" indicator).
    lastLocationAt: current && !current.outTime
      ? toIso((await pool.request().input("A", sql.Int, current.attendanceId).query(
          "IF OBJECT_ID('dbo.EmployeeLocationPoint', 'U') IS NOT NULL SELECT MAX(PointAt) AS At FROM dbo.EmployeeLocationPoint WHERE AttendanceId = @A ELSE SELECT CAST(NULL AS DATETIME2) AS At")
          .catch(() => ({ recordset: [{}] }))).recordset[0]?.At ?? null)
      : null,
    // An earlier day the server punched out (not punched out by the employee): its reason is asked before Punch In.
    missedPunchOut: await autoOut.pendingReason(pool, employee.EmployeeId),
    // Today is the employee's chosen (flexible) week off: Punch In needs the week off moved or given up first.
    weekOffToday: state === "NOT_STARTED" ? await weekOff.chosenToday(pool, employee.EmployeeId).catch(() => null) : null,
  };
}

// ─── Punch evidence (live photo + device location) ──────────────────────────

const MAX_PHOTO_CHARS = 700_000; // a ~640px JPEG is ~60 KB; this is a generous ceiling on the base64 text

/**
 * Validates what the Employee Portal sends with a punch: { photo, latitude, longitude, accuracy }.
 * The photo must be a JPEG data URL; coordinates must be real. Throws AttendanceError(400) otherwise.
 */
function cleanEvidence(raw) {
  const e = raw || {};
  const photo = typeof e.photo === "string" ? e.photo : "";
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photo)) throw new AttendanceError("A live photo is required — allow camera access and take the picture.", 400);
  if (photo.length > MAX_PHOTO_CHARS) throw new AttendanceError("The photo is too large — please try again.", 400);
  const lat = Number(e.latitude);
  const lng = Number(e.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
    throw new AttendanceError("Your location is required — allow location access on this device.", 400);
  }
  const acc = Number.isFinite(Number(e.accuracy)) ? Math.min(Math.max(Math.round(Number(e.accuracy)), 0), 1_000_000) : null;
  return { photo, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, acc, meta: require("./punchAttempts").meta(e) };
}

/** The punch photo of one record ("in" or "out") as a data URL, or null. */
async function getPhoto(pool, attendanceId, which) {
  const col = which === "out" ? "OutPhoto" : "InPhoto";
  const r = await pool.request().input("Id", sql.Int, attendanceId).query(`SELECT EmployeeId, ${col} AS Photo FROM dbo.EmployeeAttendance WHERE AttendanceId = @Id`);
  const row = r.recordset[0];
  return row ? punchPhotos.open(row.EmployeeId, row.Photo) : null;
}

const isUnique = (e) => /UQ_EmployeeAttendance_EmployeeDate|UX_EmployeeAttendanceBreak_OneOpen|duplicate key/i.test(e.message || "");
const isCheck = (e) => /CK_EmployeeAttendance_OutAfterIn|CK_EmployeeAttendanceBreak_EndAfterStart/i.test(e.message || "");
const TOO_FAST = "That was too quick after the previous punch — wait a few seconds and try again.";

/** Where / how a punch passed the face + geofence checks (migration 692 columns; skipped if not there yet). */
async function saveVerification(pool, attendanceId, side, v) {
  const has = (await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeAttendance', 'InLocationId') AS c")).recordset[0].c;
  if (!has) return;
  await pool.request().input("Id", sql.Int, attendanceId).input("L", sql.Int, v.locationId ?? null).input("D", sql.Int, v.distanceM ?? null)
    .input("F", sql.Decimal(6, 4), v.faceScore ?? null).input("R", sql.NVarChar(300), v.review ?? null).query(`
    UPDATE dbo.EmployeeAttendance SET ${side}LocationId = @L, ${side}DistanceM = @D, ${side}FaceScore = @F,
      NeedsReview = CASE WHEN @R IS NULL THEN NeedsReview ELSE 1 END, ReviewReason = ISNULL(@R, ReviewReason)
    WHERE AttendanceId = @Id`);
}

async function clockIn(pool, user, { projectId, evidence, requireEvidence, verify } = {}) {
  const ev = evidence || requireEvidence ? cleanEvidence(evidence) : null;
  const employee = await resolveEmployee(pool, user);
  const state = await getMyState(pool, user);
  if (!state.allowed.in) {
    throw new AttendanceError(
      state.state === "COMPLETED" ? "Today's attendance is already complete — In Time can be recorded only once." : "You are already clocked in.",
    );
  }
  if (state.weekOffToday) {
    throw new AttendanceError("Today is your week off. Move your week off to another day (or give it up for this week), then punch in.", 409);
  }
  if (state.missedPunchOut) {
    const m = state.missedPunchOut;
    const day = new Date(`${m.date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
    throw new AttendanceError(`You didn't punch out on ${day}. Tell us why before punching in.`, 428);
  }
  let projId = null;
  if (projectId) {
    const p = await pool.request().input("P", sql.Int, Number(projectId)).query("SELECT id FROM dbo.enterprise WHERE id = @P AND business_type = 'P'");
    if (!p.recordset[0]) throw new AttendanceError("That project doesn't exist.", 400);
    projId = Number(projectId);
  }
  // Face + geofence checks (Employee Portal): refuse the punch, or note where / how well it passed.
  const v = verify ? await verify(employee, ev) : null;
  try {
    const r = await pool.request().input("E", sql.Int, employee.EmployeeId).input("P", sql.Int, projId)
      .input("Photo", sql.NVarChar(sql.MAX), punchPhotos.shouldKeep(v) ? punchPhotos.seal(employee.EmployeeId, ev?.photo) : null).input("Lat", sql.Decimal(9, 6), ev?.lat ?? null)
      .input("Lng", sql.Decimal(9, 6), ev?.lng ?? null).input("Acc", sql.Int, ev?.acc ?? null).query(`
      DECLARE @now DATETIME2(0) = SYSUTCDATETIME();
      INSERT INTO dbo.EmployeeAttendance (EmployeeId, AttendanceDate, InTime, ProjectId, InPhoto, InLatitude, InLongitude, InAccuracyM)
      OUTPUT INSERTED.AttendanceId
      VALUES (@E, CAST(DATEADD(MINUTE, ${IST_OFFSET_MIN}, @now) AS DATE), @now, @P, @Photo, @Lat, @Lng, @Acc)
    `);
    if (v) await saveVerification(pool, r.recordset[0].AttendanceId, "In", v);
    // A new day's punch In: this employee's photos from earlier days are no longer needed.
    await pool.request().input("Id", sql.Int, r.recordset[0].AttendanceId)
      .query("SELECT CONVERT(char(10), AttendanceDate, 23) AS D FROM dbo.EmployeeAttendance WHERE AttendanceId = @Id")
      .then((x) => punchPhotos.purgeEarlier(pool, employee.EmployeeId, x.recordset[0].D))
      .catch((e) => console.warn("[employeeAttendance] photo cleanup:", e.message));
    await stampShift(pool, r.recordset[0].AttendanceId);
    await audit(pool, { attendanceId: r.recordset[0].AttendanceId, employeeId: employee.EmployeeId, action: "IN", by: user.email });
    await syncById(pool, r.recordset[0].AttendanceId);
  } catch (e) {
    if (isUnique(e)) throw new AttendanceError("In Time for today is already recorded.");
    throw e;
  }
  return getMyState(pool, user);
}

async function clockOut(pool, user, { evidence, requireEvidence, verify } = {}) {
  const ev = evidence || requireEvidence ? cleanEvidence(evidence) : null;
  const employee = await resolveEmployee(pool, user);
  const state = await getMyState(pool, user);
  if (state.state === "NOT_STARTED") throw new AttendanceError("Record In Time first — Out Time can only follow it.");
  if (state.state === "COMPLETED") throw new AttendanceError("Out Time is already recorded for today.");
  if (state.state === "ON_BREAK") throw new AttendanceError("Stop your current snap before recording Out Time.");
  const v = verify ? await verify(employee, ev) : null;
  try {
    const r = await pool.request().input("Id", sql.Int, state.current.attendanceId)
      .input("Photo", sql.NVarChar(sql.MAX), punchPhotos.shouldKeep(v) ? punchPhotos.seal(employee.EmployeeId, ev?.photo) : null).input("Lat", sql.Decimal(9, 6), ev?.lat ?? null)
      .input("Lng", sql.Decimal(9, 6), ev?.lng ?? null).input("Acc", sql.Int, ev?.acc ?? null).query(`
      UPDATE dbo.EmployeeAttendance SET OutTime = SYSUTCDATETIME(), UpdatedAt = SYSUTCDATETIME(),
        OutPhoto = @Photo, OutLatitude = @Lat, OutLongitude = @Lng, OutAccuracyM = @Acc
      WHERE AttendanceId = @Id AND OutTime IS NULL
        AND NOT EXISTS (SELECT 1 FROM dbo.EmployeeAttendanceBreak WHERE AttendanceId = @Id AND BreakEnd IS NULL)
    `);
    if (r.rowsAffected[0] === 0) throw new AttendanceError("Out Time can't be recorded right now — refresh and try again.");
  } catch (e) {
    if (isCheck(e)) throw new AttendanceError(TOO_FAST);
    throw e;
  }
  if (v) await saveVerification(pool, state.current.attendanceId, "Out", v);
  await audit(pool, { attendanceId: state.current.attendanceId, employeeId: employee.EmployeeId, action: "OUT", by: user.email });
  await syncById(pool, state.current.attendanceId);
  return getMyState(pool, user);
}

/** The break reasons an employee can pick (migration 673), with their rules. */
async function getBreakTypes(pool) {
  const r = await pool.request().query("SELECT BreakType, DeductFromWork, AllowedMinutes, RequiresNote FROM dbo.AttendanceBreakType WHERE IsActive = 1 ORDER BY SortOrder");
  return r.recordset.map((x) => ({ type: x.BreakType, deduct: !!x.DeductFromWork, allowedMinutes: x.AllowedMinutes, requiresNote: !!x.RequiresNote }));
}

async function breakStart(pool, user, { type, note } = {}) {
  const types = await getBreakTypes(pool);
  const rule = types.find((t) => t.type === (type || "Snap")) || (!type ? types[0] : undefined);
  if (!rule) throw new AttendanceError("Choose a valid snap reason.", 400);
  const cleanNote = String(note ?? "").trim().slice(0, 300);
  if (rule.requiresNote && cleanNote.length < 3) throw new AttendanceError("Please write the reason for this snap.", 400);
  const employee = await resolveEmployee(pool, user);
  const state = await getMyState(pool, user);
  if (state.state === "NOT_STARTED") throw new AttendanceError("Record In Time before starting a snap.");
  if (state.state === "COMPLETED") throw new AttendanceError("You have already clocked out for today.");
  if (state.state === "ON_BREAK") throw new AttendanceError("A snap is already running — stop it before starting another.");
  try {
    await pool.request().input("Id", sql.Int, state.current.attendanceId)
      .input("Type", sql.NVarChar(40), rule.type).input("Note", sql.NVarChar(300), cleanNote || null)
      .input("Allowed", sql.Int, rule.allowedMinutes).input("Deduct", sql.Bit, rule.deduct ? 1 : 0).query(`
      INSERT INTO dbo.EmployeeAttendanceBreak (AttendanceId, BreakStart, BreakType, BreakNote, AllowedMinutes, DeductFromWork)
      VALUES (@Id, SYSUTCDATETIME(), @Type, @Note, @Allowed, @Deduct)
    `);
  } catch (e) {
    if (isUnique(e)) throw new AttendanceError("A snap is already running — stop it before starting another.");
    throw e;
  }
  await audit(pool, { attendanceId: state.current.attendanceId, employeeId: employee.EmployeeId, action: "BREAK_START", detail: `${rule.type}${cleanNote ? `: ${cleanNote}` : ""}`, by: user.email });
  return getMyState(pool, user);
}

async function breakStop(pool, user) {
  const employee = await resolveEmployee(pool, user);
  const state = await getMyState(pool, user);
  if (state.state !== "ON_BREAK") throw new AttendanceError("There is no running snap to stop.");
  try {
    const r = await pool.request().input("Id", sql.Int, state.current.attendanceId).query(`
      UPDATE dbo.EmployeeAttendanceBreak SET BreakEnd = SYSUTCDATETIME()
      WHERE AttendanceId = @Id AND BreakEnd IS NULL
    `);
    if (r.rowsAffected[0] === 0) throw new AttendanceError("There is no running snap to stop.");
  } catch (e) {
    if (isCheck(e)) throw new AttendanceError(TOO_FAST);
    throw e;
  }
  await audit(pool, { attendanceId: state.current.attendanceId, employeeId: employee.EmployeeId, action: "BREAK_STOP", by: user.email });
  return getMyState(pool, user);
}

// ─── HR: summaries ───────────────────────────────────────────────────────────

/** Per-employee totals over the filtered range (+ grand totals). */
async function summary(pool, filters = {}, now = new Date()) {
  const rows = await listRecords(pool, { ...filters, status: undefined }, now);
  const byEmp = new Map();
  for (const r of rows) {
    let s = byEmp.get(r.employeeId);
    if (!s) {
      s = {
        employeeId: r.employeeId, employeeCode: r.employeeCode, employeeName: r.employeeName, companyName: r.companyName,
        department: r.department, days: 0, completeDays: 0, incompleteDays: 0, autoOutDays: 0, breakCount: 0,
        breakSeconds: 0, officialSeconds: 0, extraSeconds: 0, totalSeconds: 0, netSeconds: 0,
      };
      byEmp.set(r.employeeId, s);
    }
    s.days++;
    if (r.autoOut) s.autoOutDays++;
    if (r.lateMinutes) { s.lateDays = (s.lateDays || 0) + 1; s.lateMinutes = (s.lateMinutes || 0) + r.lateMinutes; }
    if (r.earlyOutMinutes) { s.earlyOutDays = (s.earlyOutDays || 0) + 1; s.earlyOutMinutes = (s.earlyOutMinutes || 0) + r.earlyOutMinutes; }
    if (r.beyondShiftMinutes) s.beyondShiftMinutes = (s.beyondShiftMinutes || 0) + r.beyondShiftMinutes;
    s.breakCount += r.breakCount;
    s.breakSeconds += r.breakSeconds;
    s.officialSeconds += r.officialSeconds || 0;
    s.extraSeconds += r.extraSeconds || 0;
    if (r.status === "Present") {
      s.completeDays++;
      s.totalSeconds += r.totalSeconds || 0;
      s.netSeconds += r.netSeconds || 0;
    } else if (r.status === "Incomplete") s.incompleteDays++;
  }
  await addDayCounts(pool, byEmp, rows, filters);
  const employees = [...byEmp.values()].sort((a, b) => String(a.employeeName).localeCompare(String(b.employeeName)));
  const sum = (k) => employees.reduce((t, e) => t + (e[k] || 0), 0);
  return {
    employees,
    totals: {
      employees: employees.length, days: sum("days"), completeDays: sum("completeDays"), incompleteDays: sum("incompleteDays"), autoOutDays: sum("autoOutDays"),
      breakCount: sum("breakCount"), breakSeconds: sum("breakSeconds"), officialSeconds: sum("officialSeconds"), extraSeconds: sum("extraSeconds"), totalSeconds: sum("totalSeconds"), netSeconds: sum("netSeconds"),
    },
  };
}

/**
 * Days with no punch in the range (up to yesterday; today is not over): each is a Holiday, the employee's Week Off, an
 * approved Leave, or else Absent (from the joining date on). Adds holidayDays, weekOffDays, leaveDays, absentDays.
 */
async function addDayCounts(pool, byEmp, rows, filters) {
  if (!filters.from || !filters.to || !byEmp.size) return;
  const yesterday = istDate(new Date(Date.now() - 86_400_000));
  const to = filters.to < yesterday ? filters.to : yesterday;
  const from = filters.from;
  const dates = [];
  for (let d = from; d <= to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) dates.push(d);
  const zero = { holidayDays: 0, weekOffDays: 0, leaveDays: 0, absentDays: 0 };
  for (const s of byEmp.values()) Object.assign(s, zero);
  if (!dates.length) return;
  const ymd = (v) => new Date(v).toISOString().slice(0, 10);
  const ids = [...byEmp.keys()].map(Number).filter(Number.isInteger);
  const q = () => pool.request().input("F", sql.Date, from).input("T", sql.Date, to);
  const [hol, lv, emp] = await Promise.all([
    q().query("SELECT HolidayDate FROM dbo.HolidayMaster WHERE IsActive = 1 AND HolidayDate BETWEEN @F AND @T").catch(() => ({ recordset: [] })),
    q().query(`SELECT EmployeeId, FromDate, ToDate FROM dbo.LeaveRecord WHERE IsActive = 1 AND Status = N'Approved' AND ToDate >= @F AND FromDate <= @T
               AND EmployeeId IN (${ids.join(",")})`).catch(() => ({ recordset: [] })),
    pool.request().query(`SELECT EmployeeId, JoiningDate FROM dbo.EmployeeMaster WHERE EmployeeId IN (${ids.join(",")})`),
  ]);
  const holidays = new Set(hol.recordset.map((h) => ymd(h.HolidayDate)));
  const leave = new Map();
  for (const l of lv.recordset) {
    const set = leave.get(l.EmployeeId) ?? new Set();
    for (const d of dates) if (d >= ymd(l.FromDate) && d <= ymd(l.ToDate)) set.add(d);
    leave.set(l.EmployeeId, set);
  }
  const joined = new Map(emp.recordset.map((e) => [e.EmployeeId, e.JoiningDate ? ymd(e.JoiningDate) : null]));
  const punched = new Map();
  for (const r of rows) { const set = punched.get(r.employeeId) ?? new Set(); set.add(r.attendanceDate); punched.set(r.employeeId, set); }
  const weekOffSvc = require("./weekOff");
  for (const [id, s] of byEmp) {
    const wk = await weekOffSvc.forEmployee(pool, id, from, to).catch(() => null);
    const join = joined.get(id);
    for (const d of dates) {
      if (punched.get(id)?.has(d) || (join && d < join)) continue;
      if (holidays.has(d)) s.holidayDays++;
      else if (wk?.isOff(d)) s.weekOffDays++;
      else if (leave.get(id)?.has(d)) s.leaveDays++;
      else s.absentDays++;
    }
  }
}

/** Active employees with no attendance record on `date` (missing In Time). */
async function notMarked(pool, { date, companyId, department, employeeId }) {
  const request = pool.request().input("D", sql.Date, date);
  const where = ["e.IsActive = 1", "NOT EXISTS (SELECT 1 FROM dbo.EmployeeAttendance a WHERE a.EmployeeId = e.EmployeeId AND a.AttendanceDate = @D)",
    "(e.JoiningDate IS NULL OR e.JoiningDate <= @D)"];
  if (companyId)  { request.input("CompanyId", sql.Int, companyId); where.push("e.CompanyId = @CompanyId"); }
  if (department) { request.input("Dept", sql.NVarChar(100), department); where.push("e.Department = @Dept"); }
  if (employeeId) { request.input("EmpId", sql.Int, employeeId); where.push("e.EmployeeId = @EmpId"); }
  const r = await request.query(`
    SELECT e.EmployeeId, e.EmployeeCode, e.EmployeeName, comp.name AS CompanyName, e.Department
    FROM dbo.EmployeeMaster e LEFT JOIN dbo.enterprise comp ON comp.id = e.CompanyId
    WHERE ${where.join(" AND ")} ORDER BY e.EmployeeName
  `);
  return r.recordset;
}

async function hrFilterOptions(pool) {
  const [companies, departments, projects, employees] = await Promise.all([
    pool.request().query("SELECT id, name AS label FROM dbo.enterprise WHERE business_type = 'C' AND (discontinue IS NULL OR discontinue = 0) ORDER BY name"),
    pool.request().query("SELECT DISTINCT Department FROM dbo.EmployeeMaster WHERE Department IS NOT NULL AND LTRIM(RTRIM(Department)) <> '' ORDER BY Department"),
    pool.request().query("SELECT id, name AS label FROM dbo.enterprise WHERE business_type = 'P' AND (discontinue IS NULL OR discontinue = 0) ORDER BY name"),
    pool.request().query("SELECT EmployeeId AS id, EmployeeName AS label, EmployeeCode AS code FROM dbo.EmployeeMaster WHERE IsActive = 1 ORDER BY EmployeeName"),
  ]);
  return {
    companies: companies.recordset,
    departments: departments.recordset.map((d) => d.Department),
    projects: projects.recordset,
    employees: employees.recordset,
  };
}

// ─── HR: corrections (reason required, fully audited) ────────────────────────

function needReason(reason) {
  const r = String(reason || "").trim();
  if (r.length < 3) throw new AttendanceError("A reason is required for an HR correction.", 400);
  return r.slice(0, 500);
}

function parseWhen(v, label) {
  const d = new Date(v);
  if (!v || Number.isNaN(d.getTime())) throw new AttendanceError(`${label} is not a valid date and time.`, 400);
  d.setMilliseconds(0);
  // Attendance times can't be later than now (a 2-minute allowance for clock drift) — e.g. 10:00 PM typed for 10:00 AM.
  if (d.getTime() > Date.now() + 2 * 60_000) throw new AttendanceError(`${label} can't be in the future (${fmtIst(d)}). Check AM / PM and the date.`, 400);
  return d;
}

const fmtIst = (d) => (d ? new Date(new Date(d).getTime() + IST_OFFSET_MIN * 60_000).toISOString().slice(0, 16).replace("T", " ") + " IST" : "—");

/** Throws unless the breaks (as they would be after the change) are valid inside the session. */
function assertBreaksValid(inT, outT, breaks) {
  const sorted = [...breaks].sort((a, b) => a.start - b.start);
  let prevEnd = null;
  let open = 0;
  for (const b of sorted) {
    if (b.start < inT) throw new AttendanceError("A snap can't start before In Time.", 400);
    if (outT && b.start >= outT) throw new AttendanceError("A snap can't start at or after Out Time.", 400);
    if (b.end) {
      if (b.end <= b.start) throw new AttendanceError("Snap Stop must be after Snap Start.", 400);
      if (outT && b.end > outT) throw new AttendanceError("A snap can't end after Out Time.", 400);
    } else {
      open++;
      if (outT) throw new AttendanceError("A snap still running can't coexist with an Out Time — give it a Snap Stop.", 400);
    }
    if (prevEnd && b.start < prevEnd) throw new AttendanceError("Snaps overlap — each snap must start after the previous one ended.", 400);
    prevEnd = b.end || null;
    if (!b.end && b !== sorted[sorted.length - 1]) throw new AttendanceError("Only the last snap can be left running.", 400);
  }
  if (open > 1) throw new AttendanceError("Only one snap can be running.", 400);
}

async function loadRaw(pool, attendanceId) {
  const a = await pool.request().input("Id", sql.Int, attendanceId).query("SELECT a.AttendanceId, a.EmployeeId, a.InTime, a.OutTime, a.InLatitude, a.InLongitude, a.OutLatitude, a.OutLongitude, a.InLocationId, il.LocationName AS InLocationName, a.OutLocationId, ol.LocationName AS OutLocationName FROM dbo.EmployeeAttendance a LEFT JOIN dbo.WorkLocationMaster il ON il.LocationId = a.InLocationId LEFT JOIN dbo.WorkLocationMaster ol ON ol.LocationId = a.OutLocationId WHERE a.AttendanceId = @Id");
  const rec = a.recordset[0];
  if (!rec) throw new AttendanceError("Attendance record not found.", 404);
  const b = await pool.request().input("Id", sql.Int, attendanceId).query("SELECT BreakId, BreakStart, BreakEnd FROM dbo.EmployeeAttendanceBreak WHERE AttendanceId = @Id");
  return {
    rec: { ...rec, InTime: new Date(rec.InTime), OutTime: rec.OutTime ? new Date(rec.OutTime) : null },
    breaks: b.recordset.map((x) => ({ id: x.BreakId, start: new Date(x.BreakStart), end: x.BreakEnd ? new Date(x.BreakEnd) : null })),
  };
}

/** Correct In Time / Out Time (null Out reopens the session). */
async function hrUpdateRecord(pool, attendanceId, { inTime, outTime, inLocationId, outLocationId, reason }, actor) {
  const why = needReason(reason);
  const { rec, breaks } = await loadRaw(pool, attendanceId);
  const newIn = inTime !== undefined ? parseWhen(inTime, "In Time") : rec.InTime;
  const newOut = outTime === undefined ? rec.OutTime : outTime === null || outTime === "" ? null : parseWhen(outTime, "Out Time");
  if (newOut && newOut <= newIn) throw new AttendanceError("Out Time must be after In Time.", 400);
  assertBreaksValid(newIn, newOut, breaks);

  const changes = [];
  if (+newIn !== +rec.InTime) changes.push(`In Time: ${fmtIst(rec.InTime)} → ${fmtIst(newIn)}`);
  if ((newOut ? +newOut : null) !== (rec.OutTime ? +rec.OutTime : null)) changes.push(`Out Time: ${fmtIst(rec.OutTime)} → ${fmtIst(newOut)}`);
  // Work location of the In / Out punch: HR sets it to a Work Location (its point becomes the punch location) or clears it.
  const locSets = [];
  const locReq = pool.request();
  for (const [side, val] of [["In", inLocationId], ["Out", outLocationId]]) {
    if (val === undefined) continue;
    const cur = rec[`${side}LocationId`] ?? null;
    const next = val === null || val === "" ? null : Number(val);
    if (next !== null && !(Number.isInteger(next) && next > 0)) throw new AttendanceError(`Invalid ${side} work location.`, 400);
    if (next === cur) continue;
    if (side === "Out" && next !== null && !newOut) throw new AttendanceError("Set the Out Time before the Out location.", 400);
    let name = "none";
    if (next !== null) {
      const l = (await pool.request().input("L", sql.Int, next).query("SELECT LocationName, Latitude, Longitude FROM dbo.WorkLocationMaster WHERE LocationId = @L")).recordset[0];
      if (!l) throw new AttendanceError("Work location not found.", 404);
      name = l.LocationName;
      locReq.input(`${side}Lat`, sql.Float, l.Latitude).input(`${side}Lng`, sql.Float, l.Longitude);
      locSets.push(`${side}Latitude = @${side}Lat, ${side}Longitude = @${side}Lng, ${side}AccuracyM = NULL`);
    }
    locReq.input(`${side}Loc`, sql.Int, next);
    locSets.push(`${side}LocationId = @${side}Loc, ${side}DistanceM = ${next === null ? "NULL" : "0"}`);
    changes.push(`${side} location: ${rec[`${side}LocationName`] || (cur ? `#${cur}` : "none")} → ${name}`);
  }
  if (!changes.length) throw new AttendanceError("Nothing was changed.", 400);

  try {
    await locReq
      .input("Id", sql.Int, attendanceId).input("In", sql.DateTime2(0), newIn).input("Out", sql.DateTime2(0), newOut)
      .input("D", sql.Date, istDate(newIn))
      .query(`UPDATE dbo.EmployeeAttendance SET InTime = @In, OutTime = @Out, AttendanceDate = @D, ${locSets.map((x) => x + ", ").join("")}IsHrEdited = 1, UpdatedAt = SYSUTCDATETIME() WHERE AttendanceId = @Id`);
  } catch (e) {
    if (isUnique(e)) throw new AttendanceError("The employee already has an attendance record on that date.");
    if (isCheck(e)) throw new AttendanceError("Out Time must be after In Time.", 400);
    throw e;
  }
  await audit(pool, { attendanceId, employeeId: rec.EmployeeId, action: "HR_EDIT", detail: changes.join("; "), reason: why, by: actor });
  await syncAttendanceRecord(pool, rec.EmployeeId, istDate(rec.InTime)); // the old day (if the In Time moved to another)
  await syncById(pool, attendanceId);
  return getRecord(pool, attendanceId);
}

async function hrAddBreak(pool, attendanceId, { start, end, reason }, actor) {
  const why = needReason(reason);
  const { rec, breaks } = await loadRaw(pool, attendanceId);
  const s = parseWhen(start, "Break Start");
  const e = end ? parseWhen(end, "Break Stop") : null;
  assertBreaksValid(rec.InTime, rec.OutTime, [...breaks, { start: s, end: e }]);
  try {
    await pool.request().input("Id", sql.Int, attendanceId).input("S", sql.DateTime2(0), s).input("E", sql.DateTime2(0), e)
      .query("INSERT INTO dbo.EmployeeAttendanceBreak (AttendanceId, BreakStart, BreakEnd, IsHrEdited) VALUES (@Id, @S, @E, 1)");
  } catch (err) {
    if (isUnique(err)) throw new AttendanceError("A snap is already running on this record.");
    throw err;
  }
  await pool.request().input("Id", sql.Int, attendanceId).query("UPDATE dbo.EmployeeAttendance SET IsHrEdited = 1, UpdatedAt = SYSUTCDATETIME() WHERE AttendanceId = @Id");
  await audit(pool, { attendanceId, employeeId: rec.EmployeeId, action: "HR_BREAK_ADD", detail: `Break ${fmtIst(s)} → ${fmtIst(e)}`, reason: why, by: actor });
  return getRecord(pool, attendanceId);
}

async function hrUpdateBreak(pool, breakId, { start, end, reason }, actor) {
  const why = needReason(reason);
  const row = await pool.request().input("B", sql.Int, breakId).query("SELECT AttendanceId, BreakStart, BreakEnd FROM dbo.EmployeeAttendanceBreak WHERE BreakId = @B");
  const cur = row.recordset[0];
  if (!cur) throw new AttendanceError("Snap not found.", 404);
  const { rec, breaks } = await loadRaw(pool, cur.AttendanceId);
  const s = start !== undefined ? parseWhen(start, "Break Start") : new Date(cur.BreakStart);
  const e = end === undefined ? (cur.BreakEnd ? new Date(cur.BreakEnd) : null) : end === null || end === "" ? null : parseWhen(end, "Break Stop");
  assertBreaksValid(rec.InTime, rec.OutTime, breaks.map((b) => (b.id === breakId ? { start: s, end: e } : b)));
  try {
    await pool.request().input("B", sql.Int, breakId).input("S", sql.DateTime2(0), s).input("E", sql.DateTime2(0), e)
      .query("UPDATE dbo.EmployeeAttendanceBreak SET BreakStart = @S, BreakEnd = @E, IsHrEdited = 1 WHERE BreakId = @B");
  } catch (err) {
    if (isUnique(err)) throw new AttendanceError("A snap is already running on this record.");
    throw err;
  }
  await pool.request().input("Id", sql.Int, cur.AttendanceId).query("UPDATE dbo.EmployeeAttendance SET IsHrEdited = 1, UpdatedAt = SYSUTCDATETIME() WHERE AttendanceId = @Id");
  await audit(pool, {
    attendanceId: cur.AttendanceId, employeeId: rec.EmployeeId, action: "HR_BREAK_EDIT",
    detail: `Break ${fmtIst(cur.BreakStart)} → ${fmtIst(cur.BreakEnd)}  changed to  ${fmtIst(s)} → ${fmtIst(e)}`, reason: why, by: actor,
  });
  return getRecord(pool, cur.AttendanceId);
}

async function hrDeleteBreak(pool, breakId, { reason }, actor) {
  const why = needReason(reason);
  const row = await pool.request().input("B", sql.Int, breakId).query("SELECT AttendanceId, BreakStart, BreakEnd FROM dbo.EmployeeAttendanceBreak WHERE BreakId = @B");
  const cur = row.recordset[0];
  if (!cur) throw new AttendanceError("Snap not found.", 404);
  const { rec } = await loadRaw(pool, cur.AttendanceId);
  await pool.request().input("B", sql.Int, breakId).query("DELETE FROM dbo.EmployeeAttendanceBreak WHERE BreakId = @B");
  await pool.request().input("Id", sql.Int, cur.AttendanceId).query("UPDATE dbo.EmployeeAttendance SET IsHrEdited = 1, UpdatedAt = SYSUTCDATETIME() WHERE AttendanceId = @Id");
  await audit(pool, {
    attendanceId: cur.AttendanceId, employeeId: rec.EmployeeId, action: "HR_BREAK_DELETE",
    detail: `Removed break ${fmtIst(cur.BreakStart)} → ${fmtIst(cur.BreakEnd)}`, reason: why, by: actor,
  });
  return getRecord(pool, cur.AttendanceId);
}

/**
 * HR removes a whole day's record (e.g. a punch made by mistake). The breaks go with it; the audit trail keeps what
 * was removed (employee, day, In / Out, location) and the reason -- it has no foreign key, so it outlives the record.
 */
async function hrDeleteRecord(pool, attendanceId, { reason }, actor) {
  const why = needReason(reason);
  const { rec } = await loadRaw(pool, attendanceId);
  if (!rec) throw new AttendanceError("Attendance record not found.", 404);
  const where = (lat, lng) => (lat != null ? ` @ ${Number(lat).toFixed(5)},${Number(lng).toFixed(5)}` : "");
  const detail = `Deleted ${istDate(rec.InTime)}: In ${fmtIst(rec.InTime)}${where(rec.InLatitude, rec.InLongitude)} -> Out ${rec.OutTime ? fmtIst(rec.OutTime) : "(open)"}${where(rec.OutLatitude, rec.OutLongitude)}`;
  await pool.request().input("Id", sql.Int, attendanceId).query(`
    DELETE FROM dbo.EmployeeAttendanceBreak WHERE AttendanceId = @Id;
    DELETE FROM dbo.EmployeeAttendance WHERE AttendanceId = @Id;
  `);
  await audit(pool, { attendanceId, employeeId: rec.EmployeeId, action: "HR_DELETE", detail, reason: why, by: actor });
  await syncAttendanceRecord(pool, rec.EmployeeId, istDate(rec.InTime));
}

/** HR adds a punch day the employee missed (phone trouble etc.): In / Out times, optional work locations, a reason. */
async function hrCreateRecord(pool, { employeeId, inTime, outTime, inLocationId, outLocationId, reason }, actor) {
  const why = needReason(reason);
  const emp = Number(employeeId);
  if (!Number.isInteger(emp) || emp <= 0) throw new AttendanceError("Choose the employee.", 400);
  const inAt = parseWhen(inTime, "In Time");
  const outAt = outTime ? parseWhen(outTime, "Out Time") : null;
  if (inAt > new Date()) throw new AttendanceError("In Time can't be in the future.", 400);
  if (outAt && outAt <= inAt) throw new AttendanceError("Out Time must be after In Time.", 400);
  if (outAt && outAt > new Date()) throw new AttendanceError("Out Time can't be in the future.", 400);
  const e = (await pool.request().input("E", sql.Int, emp).query("SELECT EmployeeId FROM dbo.EmployeeMaster WHERE EmployeeId = @E")).recordset[0];
  if (!e) throw new AttendanceError("Employee not found.", 404);

  const req = pool.request().input("E", sql.Int, emp).input("In", sql.DateTime2(0), inAt).input("Out", sql.DateTime2(0), outAt).input("D", sql.Date, istDate(inAt));
  const cols = [], vals = [], names = {};
  for (const [side, val] of [["In", inLocationId], ["Out", outLocationId]]) {
    if (val === undefined || val === null || val === "") continue;
    const id = Number(val);
    if (!Number.isInteger(id) || id <= 0) throw new AttendanceError(`Invalid ${side} work location.`, 400);
    if (side === "Out" && !outAt) throw new AttendanceError("Set the Out Time before the Out location.", 400);
    const l = (await pool.request().input("L", sql.Int, id).query("SELECT LocationName, Latitude, Longitude FROM dbo.WorkLocationMaster WHERE LocationId = @L")).recordset[0];
    if (!l) throw new AttendanceError("Work location not found.", 404);
    names[side] = l.LocationName;
    req.input(`${side}Loc`, sql.Int, id).input(`${side}Lat`, sql.Float, l.Latitude).input(`${side}Lng`, sql.Float, l.Longitude);
    cols.push(`${side}LocationId`, `${side}Latitude`, `${side}Longitude`, `${side}DistanceM`);
    vals.push(`@${side}Loc`, `@${side}Lat`, `@${side}Lng`, "0");
  }
  let attendanceId;
  try {
    const r = await req.query(`
      INSERT INTO dbo.EmployeeAttendance (EmployeeId, AttendanceDate, InTime, OutTime, IsHrEdited${cols.map((c) => ", " + c).join("")})
      OUTPUT INSERTED.AttendanceId
      VALUES (@E, @D, @In, @Out, 1${vals.map((v) => ", " + v).join("")})`);
    attendanceId = r.recordset[0].AttendanceId;
  } catch (err) {
    if (isUnique(err)) throw new AttendanceError("The employee already has an attendance record on that date — open it and correct it instead.");
    if (isCheck(err)) throw new AttendanceError("Out Time must be after In Time.", 400);
    throw err;
  }
  const detail = [`Added by HR: In ${fmtIst(inAt)}`, `Out ${fmtIst(outAt)}`, names.In && `In location ${names.In}`, names.Out && `Out location ${names.Out}`].filter(Boolean).join("; ");
  await stampShift(pool, attendanceId);
  await audit(pool, { attendanceId, employeeId: emp, action: "HR_ADD", detail, reason: why, by: actor });
  await syncById(pool, attendanceId);
  return getRecord(pool, attendanceId);
}

/** HR decides an unverified tracking interruption: "Work" (paid) or "Break". Reason required; audited. */
async function hrReviewInterruption(pool, movementId, { decision, reason }, actor) {
  const why = needReason(reason);
  if (!["Work", "Break"].includes(decision)) throw new AttendanceError("Choose Work or Snap.", 400);
  const mv = require("./attendanceMovement");
  if (!(await mv.hasReview(pool))) throw new AttendanceError("Tracking review isn't available yet (migration 758).", 409);
  const m = (await pool.request().input("Id", sql.Int, movementId).query(
    "SELECT MovementId, AttendanceId, EmployeeId, Kind, StartAt, EndAt, ReviewDecision FROM dbo.EmployeeAttendanceMovement WHERE MovementId = @Id")).recordset[0];
  if (!m || !["LocationOff", "TrackingLost", "Outside"].includes(m.Kind)) throw new AttendanceError("Tracking interruption or trip not found.", 404);
  if (!m.EndAt) throw new AttendanceError("This interruption is still going on — review it once tracking resumes.", 400);
  await pool.request().input("Id", sql.Int, movementId).input("D", sql.NVarChar(10), decision).input("R", sql.NVarChar(500), why).input("B", sql.NVarChar(200), actor || null)
    .query("UPDATE dbo.EmployeeAttendanceMovement SET ReviewDecision = @D, ReviewReason = @R, ReviewedBy = @B, ReviewedAt = SYSUTCDATETIME() WHERE MovementId = @Id");
  const label = m.Kind === "LocationOff" ? "Location disabled" : m.Kind === "Outside" ? "Outside office" : "Tracking stopped";
  await audit(pool, { attendanceId: m.AttendanceId, employeeId: m.EmployeeId, action: "HR_TRACKING_REVIEW",
    detail: `${label} ${fmtIst(m.StartAt)} → ${fmtIst(m.EndAt)}: ${m.ReviewDecision ? `${m.ReviewDecision} → ` : ""}${decision}`, reason: why, by: actor });
  await syncById(pool, m.AttendanceId);
  return getRecord(pool, m.AttendanceId);
}

module.exports = {
  hrDeleteRecord, stampShift, shiftFigures,
  AttendanceError, STALE_HOURS, compute, istDate, resolveEmployee,
  getMyState, clockIn, clockOut, breakStart, breakStop, getPhoto, cleanEvidence, getBreakTypes, syncById,
  listRecords, getRecord, getAudit, summary, notMarked, hrFilterOptions,
  hrReviewInterruption, hrCreateRecord, hrUpdateRecord, hrAddBreak, hrUpdateBreak, hrDeleteBreak,
};
