const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const rateLimit = require("../middleware/rateLimiter");
router.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 1500, validate: false, message: { error: "Too many requests, please try again later." } }));

const { getPool, sql } = require("../db");
const authenticateToken = require("../middleware/auth");
const { requirePageRight, hasAnyPageAction } = require("../middleware/requirePageRight");
const svc = require("../services/employeeAttendance");
const movementSvc = require("../services/attendanceMovement");

router.use(authenticateToken);

const SELF = "employee-attendance";
const HR = "hr-attendance-management";

const toInt = (v) => { const n = parseInt(v, 10); return Number.isInteger(n) && n > 0 ? n : null; };
const toDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);
const actorOf = (req) => req.user?.email || req.user?.name || "unknown";

function fail(res, err, where) {
  if (err instanceof svc.AttendanceError) return res.status(err.status).json({ error: err.message });
  console.error(`[employeeAttendance] ${where}:`, err.message);
  return res.status(500).json({ error: err.message });
}

const filtersOf = (q) => ({
  from: toDate(q.from), to: toDate(q.to), employeeId: toInt(q.employeeId), companyId: toInt(q.companyId),
  department: q.department ? String(q.department) : null, projectId: toInt(q.projectId), status: q.status ? String(q.status) : null,
});

// ═══ Employee self-service — the logged-in user's own attendance ═══

router.get("/me", requirePageRight(SELF, "view"), async (req, res) => {
  try { res.json(await svc.getMyState(getPool(), req.user)); } catch (e) { fail(res, e, "GET /me"); }
});
router.post("/me/in", requirePageRight(SELF, "create"), async (req, res) => {
  try { res.json(await svc.clockIn(getPool(), req.user, { projectId: toInt(req.body?.projectId) })); } catch (e) { fail(res, e, "POST /me/in"); }
});
router.post("/me/out", requirePageRight(SELF, "create"), async (req, res) => {
  try { res.json(await svc.clockOut(getPool(), req.user)); } catch (e) { fail(res, e, "POST /me/out"); }
});
router.post("/me/break-start", requirePageRight(SELF, "create"), async (req, res) => {
  try { res.json(await svc.breakStart(getPool(), req.user, { type: req.body?.type, note: req.body?.note })); } catch (e) { fail(res, e, "POST /me/break-start"); }
});
router.post("/me/break-stop", requirePageRight(SELF, "create"), async (req, res) => {
  try { res.json(await svc.breakStop(getPool(), req.user)); } catch (e) { fail(res, e, "POST /me/break-stop"); }
});

// ═══ Attendance calendar: company → employee → week / month / year ═══
// Any employee for those with the HR attendance right (they see everyone in Attendance Records too); otherwise only
// the signed-in person's own.
const seesEveryone = (req) => hasAnyPageAction(req, HR, ["view"]);
const calendarSvc = require("../services/attendanceCalendar");
router.get("/calendar/options", requirePageRight(SELF, "view"), async (req, res) => {
  try {
    if (await seesEveryone(req)) return res.json(await calendarSvc.options(getPool()));
    const e = await svc.resolveEmployee(getPool(), req.user);
    res.json({ companies: [], employees: [{ id: e.EmployeeId, label: e.EmployeeName, code: e.EmployeeCode, companyId: e.CompanyId, department: e.Department, designation: e.Designation }] });
  } catch (e) { fail(res, e, "GET /calendar/options"); }
});
router.get("/calendar/:employeeId", requirePageRight(SELF, "view"), async (req, res) => {
  try {
    const employeeId = Number(req.params.employeeId);
    if (!(await seesEveryone(req)) && (await svc.resolveEmployee(getPool(), req.user)).EmployeeId !== employeeId) return res.status(403).json({ error: "You can only see your own attendance. Seeing other employees' needs the \"View\" right on HR Attendance Management." });
    res.json(await calendarSvc.calendar(getPool(), employeeId, String(req.query.from || ""), String(req.query.to || "")));
  }
  catch (e) { if (e instanceof calendarSvc.CalendarError) return res.status(e.status).json({ error: e.message }); fail(res, e, "GET /calendar"); }
});

// ═══ HR attendance management ═══

router.get("/hr/filters", requirePageRight(HR, "view"), async (req, res) => {
  try { res.json(await svc.hrFilterOptions(getPool())); } catch (e) { fail(res, e, "GET /hr/filters"); }
});

const { pageOf, sliceRows, pageable } = require("../lib/paging");
router.get("/hr/records", requirePageRight(HR, "view"), async (req, res) => {
  try {
    const rows = await svc.listRecords(getPool(), filtersOf(req.query));
    const p = pageOf(req.query);
    // With ?page: one page (+ total and the day flags counted over all rows); without: the whole list (export).
    if (!p) return res.json(rows);
    const out = sliceRows(rows, p, { searchKeys: ["employeeName", "employeeCode"], sortable: ["attendanceDate", "employeeName", "netSeconds", "inTime"] });
    res.json({ ...out, counts: {
      flagged: rows.filter((r) => r.flags.length > 0).length, autoOut: rows.filter((r) => r.autoOut).length,
      movementAlerts: rows.filter((r) => (r.movementAlerts ?? 0) > 0).length } });
  } catch (e) { fail(res, e, "GET /hr/records"); }
});

router.get("/hr/summary", requirePageRight(HR, "view"), async (req, res) => {
  try {
    const f = filtersOf(req.query);
    if (!f.from || !f.to) return res.status(400).json({ error: "from and to dates are required" });
    const sum = await svc.summary(getPool(), f);
    const p = pageOf(req.query);
    if (!p) return res.json(sum);
    // The employees list paged; the totals stay for the whole range.
    const page = sliceRows(sum.employees, p, { searchKeys: ["employeeName", "employeeCode", "department"],
      sortable: ["employeeName", "days", "absentDays", "leaveDays", "lateDays", "breakSeconds", "netSeconds"] });
    res.json({ ...sum, employees: page.rows, total: page.total, page: page.page, pageSize: page.pageSize });
  } catch (e) { fail(res, e, "GET /hr/summary"); }
});

router.get("/hr/not-marked", requirePageRight(HR, "view"), async (req, res) => {
  try {
    const f = filtersOf(req.query);
    const date = toDate(req.query.date);
    if (!date) return res.status(400).json({ error: "date is required" });
    res.json(await svc.notMarked(getPool(), { date, companyId: f.companyId, department: f.department, employeeId: f.employeeId }));
  } catch (e) { fail(res, e, "GET /hr/not-marked"); }
});

// Employee-days without a punch in a period, with what HR marked (services/dayRoll.js).
router.get("/hr/no-punch", requirePageRight(HR, "view"), async (req, res) => {
  try {
    const f = filtersOf(req.query);
    if (!f.from || !f.to) return res.status(400).json({ error: "from and to are required" });
    res.json(await require("../services/dayRoll").noPunchDays(getPool(), f));
  } catch (e) {
    if (e.status === 400) return res.status(400).json({ error: e.message });
    fail(res, e, "GET /hr/no-punch");
  }
});

// Every active employee on one day: present, absent, on leave, week off or holiday (services/dayRoll.js).
router.get("/hr/day-roll", requirePageRight(HR, "view"), async (req, res) => {
  try {
    const f = filtersOf(req.query);
    const date = toDate(req.query.date) || svc.istDate(new Date());
    res.json(await require("../services/dayRoll").dayRoll(getPool(), { date, companyId: f.companyId, department: f.department }));
  } catch (e) { fail(res, e, "GET /hr/day-roll"); }
});

// The punch record (if any) of one employee on one date → { id } — for opening the day's details from other screens.
// The employee and date are in the path, not the query string, so an employee id isn't read from a GET query.
router.get("/hr/day-record/:employeeId/:date", requirePageRight(HR, "view"), async (req, res) => {
  const employeeId = toInt(req.params.employeeId);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.params.date || "")) ? String(req.params.date) : null;
  if (!employeeId || !date) return res.status(400).json({ error: "Invalid employee or date" });
  try {
    const r = await getPool().request().input("E", sql.Int, employeeId).input("D", sql.Date, date)
      .query("SELECT TOP 1 AttendanceId FROM dbo.EmployeeAttendance WHERE EmployeeId = @E AND AttendanceDate = @D");
    res.json({ id: r.recordset[0]?.AttendanceId ?? null });
  } catch (e) { fail(res, e, "GET /hr/day-record"); }
});

// ── HR: manual week off per employee (migration 773) and bulk attendance over a date range ──
const bulk = require("../services/hrAttendanceBulk");
const bulkFail = (res, e, where) => { if (!e.status) console.error(`[employee-attendance] ${where}:`, e.message); res.status(e.status || 500).json({ error: e.message }); };
router.get("/hr/week-off", requirePageRight(HR, "view"), async (req, res) => {
  try { res.json(await bulk.listWeekOff(getPool(), { from: String(req.query.from || ""), to: String(req.query.to || "") })); } catch (e) { bulkFail(res, e, "GET /hr/week-off"); }
});
router.post("/hr/week-off", requirePageRight(HR, "edit"), async (req, res) => {
  try { res.json(await bulk.setWeekOff(getPool(), req.user, req.body || {})); } catch (e) { bulkFail(res, e, "POST /hr/week-off"); }
});
router.delete("/hr/week-off/:employeeId/:date", requirePageRight(HR, "edit"), async (req, res) => {
  try { res.json(await bulk.removeWeekOff(getPool(), req.params.employeeId, req.params.date)); } catch (e) { bulkFail(res, e, "DELETE /hr/week-off"); }
});
router.get("/hr/phone-health", requirePageRight(HR, "view"), pageable({ arrays: ["rows"], summary: (l) => ({ bad: l.filter((r) => r.gaps || (r.problems || []).length).length }) }), async (req, res) => {
  try { res.json(await require("../services/deviceStatus").hrList(getPool(), req.query.days)); } catch (e) { bulkFail(res, e, "GET /hr/phone-health"); }
});
// Every try to punch, accepted or refused, with where the phone said it was.
const attempts = require("../services/punchAttempts");
const attemptFail = (res, e, where) => (e instanceof attempts.AttemptError ? res.status(e.status).json({ error: e.message }) : fail(res, e, where));
router.get("/hr/punch-attempts", requirePageRight(HR, "view"), async (req, res) => {
  const f = filtersOf(req.query);
  if (!f.from || !f.to || f.from > f.to) return res.status(400).json({ error: "from and to dates are required" });
  try { res.json(await attempts.list(getPool(), { ...f, locationId: toInt(req.query.locationId), search: req.query.q }, pageOf({ page: 1, ...req.query }))); } catch (e) { attemptFail(res, e, "GET /hr/punch-attempts"); }
});
router.post("/hr/punch-attempts/:id/review", requirePageRight(HR, "edit"), async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try { res.json(await attempts.review(getPool(), id, req.body?.note, req.user)); } catch (e) { attemptFail(res, e, "POST /hr/punch-attempts/review"); }
});
// The employee goes in the path, not the query string (ids in a GET query get logged and cached along with the URL).
router.get("/hr/employee-days/:employeeId", requirePageRight(HR, "view"), async (req, res) => {
  const employeeId = toInt(req.params.employeeId);
  if (!employeeId) return res.status(400).json({ error: "Invalid employee" });
  try { res.json(await bulk.employeeOffDays(getPool(), { employeeId, from: String(req.query.from || ""), to: String(req.query.to || "") })); }
  catch (e) { bulkFail(res, e, "GET /hr/employee-days"); }
});
router.post("/hr/bulk/preview", requirePageRight(HR, "view"), async (req, res) => {
  try { res.json(await bulk.bulkPlan(getPool(), req.body || {})); } catch (e) { bulkFail(res, e, "POST /hr/bulk/preview"); }
});
router.post("/hr/bulk/apply", requirePageRight(HR, "edit"), async (req, res) => {
  try { res.json(await bulk.bulkApply(getPool(), req.user, req.body || {})); } catch (e) { bulkFail(res, e, "POST /hr/bulk/apply"); }
});

router.get("/hr/records/:id", requirePageRight(HR, "view"), async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const record = await svc.getRecord(pool, id);
    if (!record) return res.status(404).json({ error: "Not found" });
    const movements = await movementSvc.list(pool, id).catch(() => []); // [] until migration 696 has run
    const points = await movementSvc.points(pool, id).catch(() => []); // raw GPS points with accuracy / result (migration 721)
    res.json({ record, audit: await svc.getAudit(pool, id), movements, points });
  } catch (e) { fail(res, e, "GET /hr/records/:id"); }
});

// The live photo taken at a punch on the Employee Portal ("in" or "out"), kept out of the list payloads.
router.get("/hr/records/:id/photo/:which", requirePageRight(HR, "view"), async (req, res) => {
  const id = toInt(req.params.id);
  if (!id || !["in", "out"].includes(req.params.which)) return res.status(400).json({ error: "Invalid request" });
  try { res.json({ photo: await svc.getPhoto(getPool(), id, req.params.which) }); } catch (e) { fail(res, e, "GET /hr/records/:id/photo"); }
});

// Corrections — each needs a reason and is written to the audit trail.
// HR decides a tracking interruption (location disabled / tracking stopped): Work or Break, with a reason.
router.put("/hr/movements/:id/review", requirePageRight(HR, "edit"), async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const { decision, reason } = req.body || {};
    const record = await svc.hrReviewInterruption(getPool(), id, { decision, reason }, actorOf(req));
    res.json({ record, audit: await svc.getAudit(getPool(), record.attendanceId) });
  } catch (e) { fail(res, e, "PUT /hr/movements/:id/review"); }
});

// HR adds a missed day (the employee couldn't punch — phone trouble etc.).
router.post("/hr/records", requirePageRight(HR, "edit"), async (req, res) => {
  try {
    const { employeeId, inTime, outTime, inLocationId, outLocationId, reason } = req.body || {};
    const record = await svc.hrCreateRecord(getPool(), { employeeId, inTime, outTime, inLocationId, outLocationId, reason }, actorOf(req));
    res.json({ record, audit: await svc.getAudit(getPool(), record.attendanceId) });
  } catch (e) { fail(res, e, "POST /hr/records"); }
});

router.put("/hr/records/:id", requirePageRight(HR, "edit"), async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const { inTime, outTime, inLocationId, outLocationId, reason } = req.body || {};
    const record = await svc.hrUpdateRecord(getPool(), id, { inTime, outTime, inLocationId, outLocationId, reason }, actorOf(req));
    res.json({ record, audit: await svc.getAudit(getPool(), id) });
  } catch (e) { fail(res, e, "PUT /hr/records/:id"); }
});

router.delete("/hr/records/:id", requirePageRight(HR, "edit"), async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    await svc.hrDeleteRecord(getPool(), id, { reason: req.body?.reason }, actorOf(req));
    res.json({ message: "Attendance record deleted" });
  } catch (e) { fail(res, e, "DELETE /hr/records/:id"); }
});

router.post("/hr/records/:id/breaks", requirePageRight(HR, "edit"), async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const { start, end, reason } = req.body || {};
    const record = await svc.hrAddBreak(getPool(), id, { start, end, reason }, actorOf(req));
    res.json({ record, audit: await svc.getAudit(getPool(), id) });
  } catch (e) { fail(res, e, "POST /hr/records/:id/breaks"); }
});

router.put("/hr/breaks/:breakId", requirePageRight(HR, "edit"), async (req, res) => {
  const breakId = toInt(req.params.breakId);
  if (!breakId) return res.status(400).json({ error: "Invalid id" });
  try {
    const { start, end, reason } = req.body || {};
    const record = await svc.hrUpdateBreak(getPool(), breakId, { start, end, reason }, actorOf(req));
    res.json({ record, audit: await svc.getAudit(getPool(), record.attendanceId) });
  } catch (e) { fail(res, e, "PUT /hr/breaks/:breakId"); }
});

router.delete("/hr/breaks/:breakId", requirePageRight(HR, "edit"), async (req, res) => {
  const breakId = toInt(req.params.breakId);
  if (!breakId) return res.status(400).json({ error: "Invalid id" });
  try {
    const record = await svc.hrDeleteBreak(getPool(), breakId, { reason: req.body?.reason ?? req.query.reason }, actorOf(req));
    res.json({ record, audit: await svc.getAudit(getPool(), record.attendanceId) });
  } catch (e) { fail(res, e, "DELETE /hr/breaks/:breakId"); }
});

module.exports = router;
