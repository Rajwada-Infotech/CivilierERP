/**
 * backend/routes/followupRecurring.js — Follow-up recurring tasks (migration 743, services/followupRecurring.js).
 * Mounted at /api/followup-recurring, behind the sign-in.
 *
 * Managers (the Recurring Tasks page right): set up tasks, see each task's history and the missed log, correct a
 * Missing entry.
 * Assignees (anyone signed in, for their own entries): see their pending updates and history, post an update with a
 * live photo.
 */
const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { requirePageRight, hasAnyPageAction } = require("../middleware/requirePageRight");
const fr = require("../services/followupRecurring");

const PAGE = "followup-recurring-tasks";
const REPORT_PAGE = "followup-recurring-report";
/** A manager: Recurring Tasks or Recurring Report view. */
const canSeeAll = (req) => hasAnyPageAction(req, PAGE, ["view"]).then((ok) => ok || hasAnyPageAction(req, REPORT_PAGE, ["view"]));
const userIdOf = (req) => Number(req.user?.userId ?? req.user?.id);
const ymd = (v) => (v ? fr.toYmd(v) : null);
const isYmd = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

function fail(res, err, where) {
  if (err instanceof fr.FollowupError) return res.status(err.status).json({ error: err.message });
  console.error(`[followup-recurring] ${where}:`, err.message);
  return res.status(500).json({ error: "Something went wrong. Please try again." });
}

// An entry for the page, without its photo (fetched on its own, it can be large).
const entryRow = (e) => ({
  id: e.Id,
  taskId: e.TaskId,
  title: e.Title,
  parentTitle: e.ParentTitle ?? null,
  frequency: e.Frequency,
  assigneeId: e.AssigneeId,
  assigneeName: e.AssigneeName ?? null,
  periodStart: ymd(e.PeriodStart),
  periodEnd: ymd(e.PeriodEnd),
  periodLabel: fr.periodLabel(e.Frequency, ymd(e.PeriodStart), ymd(e.PeriodEnd)),
  status: e.Status,
  updateText: e.UpdateRemarks ?? null,
  hasPhoto: !!e.HasPhoto,
  submittedAt: e.SubmittedAt ?? null,
  missedMarkedAt: e.MissedMarkedAt ?? null,
  correctedAt: e.CorrectedAt ?? null,
  correctedByName: e.CorrectedByName ?? null,
  correctionNote: e.CorrectionNote ?? null,
});

const ENTRY_SELECT = `
  SELECT e.Id, e.TaskId, t.Title, pt.Title AS ParentTitle, t.Frequency, e.AssigneeId, au.name AS AssigneeName,
         e.PeriodStart, e.PeriodEnd, e.Status, e.UpdateRemarks,
         CAST(CASE WHEN e.Photo IS NULL THEN 0 ELSE 1 END AS BIT) AS HasPhoto,
         e.SubmittedAt, e.MissedMarkedAt, e.CorrectedAt, cu.name AS CorrectedByName, e.CorrectionNote
  FROM dbo.FollowUpRecurringEntry e
  JOIN dbo.FollowUpRecurringTask t ON t.Id = e.TaskId
  LEFT JOIN dbo.FollowUpRecurringTask pt ON pt.Id = t.ParentTaskId
  LEFT JOIN dbo.users au ON au.id = e.AssigneeId
  LEFT JOIN dbo.users cu ON cu.id = e.CorrectedBy`;

// ── Assignee: my updates ─────────────────────────────────────────────────────

// GET /my — the signed-in person's open updates (period started, still open: Pending, or reported Not updated — the
// update can still follow) and their recent history.
router.get("/my", async (req, res) => {
  try {
    const pool = getPool();
    const userId = userIdOf(req);
    const today = fr.istToday();
    const r = await pool.request().input("UserId", sql.Int, userId).input("Today", sql.Date, today).query(`
      ${ENTRY_SELECT}
      WHERE e.AssigneeId = @UserId AND e.PeriodStart <= @Today
        AND (e.Status = N'Pending' OR (e.Status = N'NotUpdated' AND e.PeriodEnd >= @Today))
      ORDER BY e.PeriodEnd ASC, t.Title;

      SELECT TOP 100 x.* FROM (${ENTRY_SELECT}
        WHERE e.AssigneeId = @UserId AND e.Status <> N'Pending'
          AND NOT (e.Status = N'NotUpdated' AND e.PeriodEnd >= @Today)) x
      ORDER BY x.PeriodStart DESC, x.Id DESC;`);
    res.json({ today, pending: r.recordsets[0].map(entryRow), history: r.recordsets[1].map(entryRow) });
  } catch (err) {
    fail(res, err, "GET /my");
  }
});

// GET /entries/:id — one entry: its assignee, or a manager.
router.get("/entries/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    const pool = getPool();
    const e = (await pool.request().input("Id", sql.Int, id).query(`${ENTRY_SELECT} WHERE e.Id = @Id`)).recordset[0];
    if (!e) return res.status(404).json({ error: "Update not found" });
    if (Number(e.AssigneeId) !== userIdOf(req) && !(await hasAnyPageAction(req, PAGE, ["view"]))) {
      return res.status(403).json({ error: "You don't have access to this update" });
    }
    res.json({ ...entryRow(e), today: fr.istToday() });
  } catch (err) {
    fail(res, err, "GET /entries/:id");
  }
});

// GET /entries/:id/photo — the live photo: the entry's assignee, or a manager.
router.get("/entries/:id/photo", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    const pool = getPool();
    const e = (await pool.request().input("Id", sql.Int, id).query(
      "SELECT AssigneeId, Photo FROM dbo.FollowUpRecurringEntry WHERE Id = @Id")).recordset[0];
    if (!e || !e.Photo) return res.status(404).json({ error: "No photo" });
    if (Number(e.AssigneeId) !== userIdOf(req) && !(await canSeeAll(req))) {
      return res.status(403).json({ error: "You don't have access to this photo" });
    }
    res.json({ photo: e.Photo });
  } catch (err) {
    fail(res, err, "GET /entries/:id/photo");
  }
});

// POST /entries/:id/update — { text, photo } the assignee posts the period's update with a live photo; or
// { text, notUpdated: true } reports it not done, text being the reason.
router.post("/entries/:id/update", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    await fr.submitUpdate(getPool(), {
      entryId: id, userId: userIdOf(req), text: req.body?.text, photo: req.body?.photo, notUpdated: req.body?.notUpdated === true,
    });
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, "POST /entries/:id/update");
  }
});

// ── Managers: tasks, history, missed log, corrections ────────────────────────

// GET /tasks?search=&frequency=&assigneeId=&active= — every task with its counts and the current period's state.
router.get("/tasks", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const pool = getPool();
    const request = pool.request().input("Today", sql.Date, fr.istToday());
    const where = [];
    const search = String(req.query.search || "").trim().slice(0, 100);
    if (search) {
      request.input("Search", sql.NVarChar(120), `%${search.replace(/[\[%_]/g, "[$&]")}%`);
      where.push("(t.Title LIKE @Search OR au.name LIKE @Search)");
    }
    if (fr.FREQUENCIES.includes(req.query.frequency)) {
      request.input("Frequency", sql.NVarChar(10), req.query.frequency);
      where.push("t.Frequency = @Frequency");
    }
    const assigneeId = parseInt(req.query.assigneeId, 10);
    if (Number.isInteger(assigneeId)) {
      request.input("AssigneeId", sql.Int, assigneeId);
      where.push("t.AssigneeId = @AssigneeId");
    }
    if (req.query.active === "1" || req.query.active === "0") where.push(`t.IsActive = ${req.query.active === "1" ? 1 : 0}`);
    const r = await request.query(`
      SELECT t.Id, t.Title, t.Description, t.Frequency, t.AssigneeId, au.name AS AssigneeName,
             t.ParentTaskId, pt.Title AS ParentTitle,
             t.StartDate, t.EndDate, t.IsActive, t.CreatedAt, cb.name AS CreatedByName,
             ISNULL(c.Updated, 0) AS UpdatedCount, ISNULL(c.Missing, 0) AS MissingCount, ISNULL(c.Pending, 0) AS PendingCount,
             ISNULL(c.NotUpdated, 0) AS NotUpdatedCount,
             cur.Id AS CurrentEntryId, cur.Status AS CurrentStatus, cur.PeriodStart AS CurrentStart, cur.PeriodEnd AS CurrentEnd
      FROM dbo.FollowUpRecurringTask t
      LEFT JOIN dbo.FollowUpRecurringTask pt ON pt.Id = t.ParentTaskId
      LEFT JOIN dbo.users au ON au.id = t.AssigneeId
      LEFT JOIN dbo.users cb ON cb.id = t.CreatedBy
      OUTER APPLY (
        SELECT SUM(CASE WHEN e.Status = N'Updated' THEN 1 ELSE 0 END) AS Updated,
               SUM(CASE WHEN e.Status = N'Missing' THEN 1 ELSE 0 END) AS Missing,
               SUM(CASE WHEN e.Status = N'Pending' THEN 1 ELSE 0 END) AS Pending,
               SUM(CASE WHEN e.Status = N'NotUpdated' THEN 1 ELSE 0 END) AS NotUpdated
        FROM dbo.FollowUpRecurringEntry e WHERE e.TaskId = t.Id) c
      OUTER APPLY (
        SELECT TOP 1 e.Id, e.Status, e.PeriodStart, e.PeriodEnd FROM dbo.FollowUpRecurringEntry e
        WHERE e.TaskId = t.Id AND e.PeriodStart <= @Today ORDER BY e.PeriodStart DESC) cur
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY t.IsActive DESC, t.Title`);
    res.json(r.recordset.map((t) => ({
      id: t.Id, title: t.Title, description: t.Description ?? "", frequency: t.Frequency,
      assigneeId: t.AssigneeId, assigneeName: t.AssigneeName ?? null,
      parentTaskId: t.ParentTaskId ?? null, parentTitle: t.ParentTitle ?? null,
      startDate: ymd(t.StartDate), endDate: ymd(t.EndDate), isActive: !!t.IsActive,
      createdAt: t.CreatedAt, createdByName: t.CreatedByName ?? null,
      counts: { updated: t.UpdatedCount, notUpdated: t.NotUpdatedCount, missing: t.MissingCount, pending: t.PendingCount },
      current: t.CurrentEntryId
        ? { id: t.CurrentEntryId, status: t.CurrentStatus, label: fr.periodLabel(t.Frequency, ymd(t.CurrentStart), ymd(t.CurrentEnd)) }
        : null,
    })));
  } catch (err) {
    fail(res, err, "GET /tasks");
  }
});

function readTaskBody(body, { creating }) {
  const title = String(body?.title ?? "").trim();
  const description = String(body?.description ?? "").trim();
  const assigneeId = parseInt(body?.assigneeId, 10);
  const endDate = body?.endDate ? String(body.endDate) : null;
  const parentTaskId = body?.parentTaskId == null || body.parentTaskId === "" ? null : parseInt(body.parentTaskId, 10);
  if (parentTaskId !== null && !Number.isInteger(parentTaskId)) throw new fr.FollowupError("The parent task isn't valid.");
  if (!title) throw new fr.FollowupError("Give the task a title.");
  if (title.length > 200) throw new fr.FollowupError("The title is too long (200 characters at most).");
  if (description.length > 2000) throw new fr.FollowupError("The description is too long (2000 characters at most).");
  if (!Number.isInteger(assigneeId)) throw new fr.FollowupError("Choose who the task is assigned to.");
  if (endDate && !isYmd(endDate)) throw new fr.FollowupError("The end date isn't a date.");
  const out = { title, description: description || null, assigneeId, endDate, parentTaskId };
  if (creating) {
    if (!fr.FREQUENCIES.includes(body?.frequency)) throw new fr.FollowupError("Choose Daily, Weekly or Monthly.");
    if (!isYmd(body?.startDate)) throw new fr.FollowupError("Choose the start date.");
    if (endDate && endDate < body.startDate) throw new fr.FollowupError("The end date is before the start date.");
    Object.assign(out, { frequency: body.frequency, startDate: body.startDate });
  }
  return out;
}

/** The parent must exist and must not be the task itself or one of its own sub-tasks (no loops). */
async function checkParent(pool, taskId, parentTaskId) {
  if (parentTaskId == null) return;
  if (parentTaskId === taskId) throw new fr.FollowupError("A task can't be its own parent.");
  let id = parentTaskId;
  for (let depth = 0; id != null; depth++) {
    if (depth > 50) throw new fr.FollowupError("The parent chain is too deep.");
    const row = (await pool.request().input("Id", sql.Int, id).query(
      "SELECT Id, ParentTaskId FROM dbo.FollowUpRecurringTask WHERE Id = @Id")).recordset[0];
    if (!row) throw new fr.FollowupError(depth === 0 ? "The parent task doesn't exist." : "The parent chain is broken.");
    if (taskId != null && row.ParentTaskId === taskId) throw new fr.FollowupError("The parent can't be one of this task's own sub-tasks.");
    id = row.ParentTaskId;
  }
}

// POST /tasks — set up a task; the current period's update opens at once (and its reminder goes out).
router.post("/tasks", requirePageRight(PAGE, "create"), async (req, res) => {
  try {
    const b = readTaskBody(req.body, { creating: true });
    const pool = getPool();
    await checkParent(pool, null, b.parentTaskId);
    const r = await pool.request()
      .input("Title", sql.NVarChar(200), b.title).input("Description", sql.NVarChar(2000), b.description)
      .input("Frequency", sql.NVarChar(10), b.frequency).input("AssigneeId", sql.Int, b.assigneeId)
      .input("StartDate", sql.Date, b.startDate).input("EndDate", sql.Date, b.endDate)
      .input("ParentTaskId", sql.Int, b.parentTaskId).input("CreatedBy", sql.Int, userIdOf(req))
      .query(`
        INSERT INTO dbo.FollowUpRecurringTask (Title, Description, Frequency, AssigneeId, StartDate, EndDate, ParentTaskId, CreatedBy)
        OUTPUT INSERTED.Id
        VALUES (@Title, @Description, @Frequency, @AssigneeId, @StartDate, @EndDate, @ParentTaskId, @CreatedBy)`);
    const id = r.recordset[0].Id;
    await fr.generateEntries(pool, { taskId: id });
    await fr.sendReminders(pool).catch((e) => console.error("[followup-recurring] reminders after create:", e.message));
    res.status(201).json({ id });
  } catch (err) {
    fail(res, err, "POST /tasks");
  }
});

// PUT /tasks/:id — title, description, assignee, parent, end date, active. The frequency and start date stay as set (end the
// task and set up a new one to change them). A new assignee takes over the open updates; ending or stopping a task
// withdraws its open updates (nothing is owed for them), never a Missing one.
router.put("/tasks/:id", requirePageRight(PAGE, "edit"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    const b = readTaskBody(req.body, { creating: false });
    const isActive = req.body?.isActive !== false;
    const pool = getPool();
    const cur = (await pool.request().input("Id", sql.Int, id).query(
      "SELECT StartDate FROM dbo.FollowUpRecurringTask WHERE Id = @Id")).recordset[0];
    if (!cur) return res.status(404).json({ error: "Task not found" });
    if (b.endDate && b.endDate < fr.toYmd(cur.StartDate)) throw new fr.FollowupError("The end date is before the start date.");
    await checkParent(pool, id, b.parentTaskId);

    await fr.closeEndedEntries(pool); // what has ended is Missing before anything is withdrawn
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      await new sql.Request(tx)
        .input("Id", sql.Int, id).input("Title", sql.NVarChar(200), b.title).input("Description", sql.NVarChar(2000), b.description)
        .input("AssigneeId", sql.Int, b.assigneeId).input("EndDate", sql.Date, b.endDate)
        .input("IsActive", sql.Bit, isActive ? 1 : 0).input("ParentTaskId", sql.Int, b.parentTaskId)
        .input("UpdatedBy", sql.Int, userIdOf(req))
        .query(`
          UPDATE dbo.FollowUpRecurringTask
          SET Title = @Title, Description = @Description, AssigneeId = @AssigneeId, EndDate = @EndDate,
              ParentTaskId = @ParentTaskId, IsActive = @IsActive, UpdatedBy = @UpdatedBy, UpdatedAt = SYSUTCDATETIME()
          WHERE Id = @Id;
          UPDATE dbo.FollowUpRecurringEntry SET AssigneeId = @AssigneeId,
                 OpenReminderAt = CASE WHEN AssigneeId = @AssigneeId THEN OpenReminderAt END,
                 DueReminderAt  = CASE WHEN AssigneeId = @AssigneeId THEN DueReminderAt END
          WHERE TaskId = @Id AND Status = N'Pending';
          DELETE FROM dbo.FollowUpRecurringEntry
          WHERE TaskId = @Id AND Status = N'Pending' AND (@IsActive = 0 OR (@EndDate IS NOT NULL AND PeriodStart > @EndDate));`);
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    if (isActive) {
      await fr.generateEntries(pool, { taskId: id });
      await fr.sendReminders(pool).catch((e) => console.error("[followup-recurring] reminders after edit:", e.message));
    }
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, "PUT /tasks/:id");
  }
});

// GET /tasks/:id/entries — the task's history: every period's entry in date order.
router.get("/tasks/:id/entries", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    const r = await getPool().request().input("Id", sql.Int, id).query(`${ENTRY_SELECT} WHERE e.TaskId = @Id ORDER BY e.PeriodStart ASC`);
    res.json(r.recordset.map(entryRow));
  } catch (err) {
    fail(res, err, "GET /tasks/:id/entries");
  }
});

// GET /missed?assigneeId=&frequency=&from=&to= — the missed-entry log, newest first.
router.get("/missed", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const request = getPool().request();
    const where = ["e.MissedMarkedAt IS NOT NULL"];
    const assigneeId = parseInt(req.query.assigneeId, 10);
    if (Number.isInteger(assigneeId)) { request.input("AssigneeId", sql.Int, assigneeId); where.push("e.AssigneeId = @AssigneeId"); }
    if (fr.FREQUENCIES.includes(req.query.frequency)) { request.input("Frequency", sql.NVarChar(10), req.query.frequency); where.push("t.Frequency = @Frequency"); }
    if (isYmd(req.query.from)) { request.input("From", sql.Date, req.query.from); where.push("e.PeriodEnd >= @From"); }
    if (isYmd(req.query.to)) { request.input("To", sql.Date, req.query.to); where.push("e.PeriodStart <= @To"); }
    const r = await request.query(`SELECT TOP 1000 x.* FROM (${ENTRY_SELECT} WHERE ${where.join(" AND ")}) x ORDER BY x.PeriodStart DESC, x.Title`);
    res.json(r.recordset.map(entryRow));
  } catch (err) {
    fail(res, err, "GET /missed");
  }
});

// ── Report (Follow-Up › Recurring Report) ────────────────────────────────────

const MAX_REPORT_DAYS = 92;

// GET /report?from=&to=&assigneeId=&frequency= — every task with a period in the range (and the parents of those, for
// the tree), its entries in the range, and per-task / per-person totals. Defaults to the last 14 days.
router.get("/report", requirePageRight(REPORT_PAGE, "view"), async (req, res) => {
  try {
    const today = fr.istToday();
    const to = isYmd(req.query.to) && req.query.to <= today ? req.query.to : today;
    let from = isYmd(req.query.from) ? req.query.from : fr.addDays(to, -13);
    if (from > to) from = to;
    if (fr.addDays(from, MAX_REPORT_DAYS - 1) < to) throw new fr.FollowupError(`Choose at most ${MAX_REPORT_DAYS} days.`);

    const request = getPool().request().input("From", sql.Date, from).input("To", sql.Date, to);
    const where = ["e.PeriodEnd >= @From", "e.PeriodStart <= @To"];
    const assigneeId = parseInt(req.query.assigneeId, 10);
    if (Number.isInteger(assigneeId)) { request.input("AssigneeId", sql.Int, assigneeId); where.push("e.AssigneeId = @AssigneeId"); }
    if (fr.FREQUENCIES.includes(req.query.frequency)) { request.input("Frequency", sql.NVarChar(10), req.query.frequency); where.push("t.Frequency = @Frequency"); }

    const r = await request.query(`
      ${ENTRY_SELECT} WHERE ${where.join(" AND ")} ORDER BY e.PeriodStart;
      SELECT t.Id, t.Title, t.Frequency, t.ParentTaskId, t.AssigneeId, au.name AS AssigneeName, t.IsActive
      FROM dbo.FollowUpRecurringTask t LEFT JOIN dbo.users au ON au.id = t.AssigneeId;`);
    const entries = r.recordsets[0].map(entryRow);
    const allTasks = new Map(r.recordsets[1].map((t) => [t.Id, t]));

    // The tasks with entries in range, plus their parents up the chain (shown for the tree, even without entries).
    const shown = new Set(entries.map((e) => e.taskId));
    for (const id of [...shown]) {
      let p = allTasks.get(id)?.ParentTaskId;
      for (let guard = 0; p != null && guard < 50; guard++) { shown.add(p); p = allTasks.get(p)?.ParentTaskId; }
    }
    const blank = () => ({ updated: 0, notUpdated: 0, missing: 0, pending: 0 });
    const bump = (c, status) => {
      if (status === "Updated") c.updated++;
      else if (status === "NotUpdated") c.notUpdated++;
      else if (status === "Missing") c.missing++;
      else c.pending++;
    };
    const byTask = new Map();
    const people = new Map();
    for (const e of entries) {
      if (!byTask.has(e.taskId)) byTask.set(e.taskId, { entries: [], counts: blank() });
      const t = byTask.get(e.taskId);
      t.entries.push(e);
      bump(t.counts, e.status);
      if (!people.has(e.assigneeId)) people.set(e.assigneeId, { assigneeId: e.assigneeId, assigneeName: e.assigneeName, tasks: new Set(), counts: blank() });
      const pp = people.get(e.assigneeId);
      pp.tasks.add(e.taskId);
      bump(pp.counts, e.status);
    }
    const tasks = [...shown].map((id) => {
      const t = allTasks.get(id);
      const parent = t.ParentTaskId != null ? allTasks.get(t.ParentTaskId) : null;
      return {
        id, title: t.Title, frequency: t.Frequency, parentTaskId: t.ParentTaskId ?? null, parentTitle: parent?.Title ?? null,
        assigneeId: t.AssigneeId, assigneeName: t.AssigneeName ?? null, isActive: !!t.IsActive,
        inRange: byTask.has(id),
        entries: byTask.get(id)?.entries ?? [],
        counts: byTask.get(id)?.counts ?? blank(),
      };
    }).sort((a, b) => a.title.localeCompare(b.title));
    res.json({
      from, to, today, tasks,
      people: [...people.values()]
        .map((p) => ({ assigneeId: p.assigneeId, assigneeName: p.assigneeName, taskCount: p.tasks.size, counts: p.counts }))
        .sort((a, b) => String(a.assigneeName).localeCompare(String(b.assigneeName))),
    });
  } catch (err) {
    fail(res, err, "GET /report");
  }
});

// PUT /entries/:id/correct — { note, markUpdated }: an authorised correction of a Missing entry (it is never deleted).
router.put("/entries/:id/correct", requirePageRight(PAGE, "edit"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    await fr.correctMissing(getPool(), { entryId: id, userId: userIdOf(req), note: req.body?.note, markUpdated: req.body?.markUpdated === true });
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, "PUT /entries/:id/correct");
  }
});

module.exports = router;
