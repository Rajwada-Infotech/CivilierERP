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
/** A manager: Recurring Tasks or Performance Report view. */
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
  progress: e.Progress ?? 0,
  followUpCount: e.FollowUpCount ?? 0,
  lastFollowUpAt: e.LastFollowUpAt ?? null,
  lastNote: e.LastNote ?? null,
});

const ENTRY_SELECT = `
  SELECT e.Id, e.TaskId, t.Title, pt.Title AS ParentTitle, t.Frequency, e.AssigneeId, au.name AS AssigneeName,
         e.PeriodStart, e.PeriodEnd, e.Status, e.UpdateRemarks,
         CAST(CASE WHEN e.Photo IS NULL THEN 0 ELSE 1 END AS BIT) AS HasPhoto,
         e.SubmittedAt, e.MissedMarkedAt, e.CorrectedAt, cu.name AS CorrectedByName, e.CorrectionNote,
         e.Progress, e.FollowUpCount, e.LastFollowUpAt, e.LastNote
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
      ORDER BY x.PeriodStart DESC, x.Id DESC;

      SELECT TOP 50 y.* FROM (${TRANSFER_SELECT}
        WHERE (x.FromUserId = @UserId OR x.ToUserId = @UserId) AND x.TransferredAt >= DATEADD(DAY, -90, SYSUTCDATETIME())) y
      ORDER BY y.TransferredAt DESC, y.Id DESC;`);
    res.json({ today, pending: r.recordsets[0].map(entryRow), history: r.recordsets[1].map(entryRow), transfers: r.recordsets[2].map(transferRow) });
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
    if (Number(e.AssigneeId) !== userIdOf(req) && !(await canReadTask(req, pool, e.TaskId))) {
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

// ── Follow-ups, transfers and a task's history ──────────────────────────────

const PAGE_SIZE = 50;
/** ?beforeId=&limit= — a keyset page, newest first, so a task with thousands of follow-ups still opens at once. */
const pageOf = (q) => {
  const beforeId = parseInt(q.beforeId, 10);
  const limit = Math.min(Math.max(parseInt(q.limit, 10) || PAGE_SIZE, 1), 200);
  return { beforeId: Number.isInteger(beforeId) ? beforeId : null, limit };
};

/**
 * Who may read a task's history: a manager (Recurring Tasks or Performance Report view), or anyone who has held it —
 * an occurrence credited to them, or a transfer to or from them. The previous assignee keeps this read-only access.
 */
async function canReadTask(req, pool, taskId) {
  if (await canSeeAll(req)) return true;
  const r = await pool.request().input("TaskId", sql.Int, taskId).input("UserId", sql.Int, userIdOf(req)).query(`
    SELECT CASE WHEN EXISTS (SELECT 1 FROM dbo.FollowUpRecurringTask WHERE Id = @TaskId AND AssigneeId = @UserId)
              OR EXISTS (SELECT 1 FROM dbo.FollowUpRecurringEntry WHERE TaskId = @TaskId AND AssigneeId = @UserId)
              OR EXISTS (SELECT 1 FROM dbo.FollowUpRecurringTransfer WHERE TaskId = @TaskId AND (FromUserId = @UserId OR ToUserId = @UserId))
           THEN 1 ELSE 0 END AS ok`);
  return !!r.recordset[0].ok;
}

const followUpRow = (f) => ({
  id: f.Id, entryId: f.EntryId, userId: f.UserId, userName: f.UserName ?? null, note: f.Note, progress: f.Progress, hasPhoto: !!f.HasPhoto,
  createdAt: f.CreatedAt, periodStart: ymd(f.PeriodStart), periodLabel: f.Frequency ? fr.periodLabel(f.Frequency, ymd(f.PeriodStart), ymd(f.PeriodEnd)) : null,
});
const transferRow = (t) => ({
  id: t.Id, taskId: t.TaskId, taskTitle: t.TaskTitle ?? null, fromUserId: t.FromUserId, fromName: t.FromName ?? null,
  toUserId: t.ToUserId, toName: t.ToName ?? null, byName: t.ByName ?? null, at: t.TransferredAt,
  effectiveFrom: ymd(t.EffectiveFrom), reason: t.Reason ?? null, kind: t.Kind,
});
const TRANSFER_SELECT = `
  SELECT x.Id, x.TaskId, tt.Title AS TaskTitle, x.FromUserId, fu.name AS FromName, x.ToUserId, tu.name AS ToName,
         bu.name AS ByName, x.TransferredAt, x.EffectiveFrom, x.Reason, x.Kind
  FROM dbo.FollowUpRecurringTransfer x
  JOIN dbo.FollowUpRecurringTask tt ON tt.Id = x.TaskId
  LEFT JOIN dbo.users fu ON fu.id = x.FromUserId
  LEFT JOIN dbo.users tu ON tu.id = x.ToUserId
  LEFT JOIN dbo.users bu ON bu.id = x.TransferredBy`;

// POST /entries/:id/followups — { note, progress } the occurrence's current assignee adds a follow-up.
router.post("/entries/:id/followups", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    const followUpId = await fr.addFollowUp(getPool(), { entryId: id, userId: userIdOf(req), note: req.body?.note, progress: req.body?.progress, photo: req.body?.photo ?? null });
    res.json({ ok: true, id: followUpId });
  } catch (err) {
    fail(res, err, "POST /entries/:id/followups");
  }
});

// GET /followups/:id/photo — the live photo saved with a follow-up, for anyone who may read its task.
router.get("/followups/:id/photo", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    const pool = getPool();
    const f = (await pool.request().input("Id", sql.Int, id).query(
      "SELECT TaskId, Photo FROM dbo.FollowUpRecurringFollowUp WHERE Id = @Id")).recordset[0];
    if (!f || !f.Photo) return res.status(404).json({ error: "No photo" });
    if (!(await canReadTask(req, pool, f.TaskId))) return res.status(403).json({ error: "You don't have access to this photo" });
    res.json({ photo: f.Photo });
  } catch (err) {
    fail(res, err, "GET /followups/:id/photo");
  }
});

// GET /entries/:id/followups?beforeId=&limit= — one occurrence's follow-ups, newest first, a page at a time.
router.get("/entries/:id/followups", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    const pool = getPool();
    const e = (await pool.request().input("Id", sql.Int, id).query("SELECT TaskId FROM dbo.FollowUpRecurringEntry WHERE Id = @Id")).recordset[0];
    if (!e) return res.status(404).json({ error: "Occurrence not found" });
    if (!(await canReadTask(req, pool, e.TaskId))) return res.status(403).json({ error: "You don't have access to this task" });
    const { beforeId, limit } = pageOf(req.query);
    const r = await pool.request().input("EntryId", sql.Int, id).input("BeforeId", sql.Int, beforeId).input("Limit", sql.Int, limit + 1).query(`
      SELECT TOP (@Limit) f.Id, f.EntryId, f.UserId, u.name AS UserName, f.Note, f.Progress, f.CreatedAt, CASE WHEN f.Photo IS NULL THEN 0 ELSE 1 END AS HasPhoto
      FROM dbo.FollowUpRecurringFollowUp f LEFT JOIN dbo.users u ON u.id = f.UserId
      WHERE f.EntryId = @EntryId AND (@BeforeId IS NULL OR f.Id < @BeforeId)
      ORDER BY f.Id DESC`);
    const rows = r.recordset.slice(0, limit).map(followUpRow);
    res.json({ items: rows, nextBeforeId: r.recordset.length > limit ? rows[rows.length - 1].id : null });
  } catch (err) {
    fail(res, err, "GET /entries/:id/followups");
  }
});

// GET /tasks/:id/history?beforeId=&limit= — the task's whole story for anyone who may read it: the task, its chain of
// transfers, the occurrences (who held each, its state and progress) and a page of follow-ups across all of them.
router.get("/tasks/:id/history", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    const pool = getPool();
    if (!(await canReadTask(req, pool, id))) return res.status(403).json({ error: "You don't have access to this task" });
    const { beforeId, limit } = pageOf(req.query);
    const r = await pool.request().input("TaskId", sql.Int, id).input("BeforeId", sql.Int, beforeId).input("Limit", sql.Int, limit + 1).query(`
      SELECT t.Id, t.Title, t.Description, t.Frequency, t.AssigneeId, au.name AS AssigneeName, t.StartDate, t.EndDate, t.IsActive
      FROM dbo.FollowUpRecurringTask t LEFT JOIN dbo.users au ON au.id = t.AssigneeId WHERE t.Id = @TaskId;
      ${TRANSFER_SELECT} WHERE x.TaskId = @TaskId ORDER BY x.TransferredAt, x.Id;
      SELECT TOP (@Limit) f.Id, f.EntryId, f.UserId, u.name AS UserName, f.Note, f.Progress, f.CreatedAt, CASE WHEN f.Photo IS NULL THEN 0 ELSE 1 END AS HasPhoto,
             e.PeriodStart, e.PeriodEnd, t.Frequency
      FROM dbo.FollowUpRecurringFollowUp f
      JOIN dbo.FollowUpRecurringEntry e ON e.Id = f.EntryId
      JOIN dbo.FollowUpRecurringTask t ON t.Id = f.TaskId
      LEFT JOIN dbo.users u ON u.id = f.UserId
      WHERE f.TaskId = @TaskId AND (@BeforeId IS NULL OR f.Id < @BeforeId)
      ORDER BY f.Id DESC;
      ${beforeId == null ? `SELECT TOP 400 x.* FROM (${ENTRY_SELECT} WHERE e.TaskId = @TaskId) x ORDER BY x.PeriodStart DESC;` : "SELECT 1 AS skip WHERE 1 = 0;"}`);
    const t = r.recordsets[0][0];
    if (!t) return res.status(404).json({ error: "Task not found" });
    const follow = r.recordsets[2];
    const items = follow.slice(0, limit).map(followUpRow);
    res.json({
      today: fr.istToday(),
      task: {
        id: t.Id, title: t.Title, description: t.Description ?? null, frequency: t.Frequency, assigneeId: t.AssigneeId,
        assigneeName: t.AssigneeName ?? null, startDate: ymd(t.StartDate), endDate: ymd(t.EndDate), isActive: !!t.IsActive,
        isMine: Number(t.AssigneeId) === userIdOf(req),
      },
      transfers: r.recordsets[1].map(transferRow),
      entries: beforeId == null ? r.recordsets[3].map(entryRow) : undefined,
      followUps: { items, nextBeforeId: follow.length > limit ? items[items.length - 1].id : null },
    });
  } catch (err) {
    fail(res, err, "GET /tasks/:id/history");
  }
});

// POST /tasks/:id/transfer — { toUserId, reason } the task's current assignee hands it on (a manager with the Recurring
// Tasks edit right may do it for them). One transaction: assignee, open occurrences and the transfer record.
router.post("/tasks/:id/transfer", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    const r = await fr.transferTask(getPool(), {
      taskId: id, userId: userIdOf(req), toUserId: req.body?.toUserId, reason: req.body?.reason,
      mayActForAssignee: await hasAnyPageAction(req, PAGE, ["edit"]),
    });
    res.json({ ok: true, ...r });
  } catch (err) {
    fail(res, err, "POST /tasks/:id/transfer");
  }
});

// GET /transfers?limit= — the most recent recurring-task transfers (Task Transfer page), for managers.
router.get("/transfers", async (req, res) => {
  try {
    if (!(await canSeeAll(req)) && !(await hasAnyPageAction(req, "followup-task-transfer", ["view"]))) {
      return res.status(403).json({ error: "You don't have access to the transfers" });
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 500);
    const r = await getPool().request().input("Limit", sql.Int, limit).query(`
      SELECT TOP (@Limit) y.* FROM (${TRANSFER_SELECT}) y ORDER BY y.TransferredAt DESC, y.Id DESC`);
    res.json(r.recordset.map(transferRow));
  } catch (err) {
    fail(res, err, "GET /transfers");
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
             t.StartDate, t.EndDate, t.IsActive, t.CreatedAt, cb.name AS CreatedByName, t.ReminderTime, t.ReminderDay,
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
      reminderTime: fr.hhmm(t.ReminderTime), reminderDay: t.ReminderDay ?? null,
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

/**
 * The task's own reminder from the body: { time: "HH:mm" | null, day: number | null }. Daily takes a time only;
 * Weekly a weekday (1 = Monday … 7 = Sunday) and a time; Monthly a day of the month (1–31) and a time. No time means
 * no reminder of its own (the standard ones apply).
 */
function readReminder(body, frequency) {
  const raw = body?.reminderTime == null ? "" : String(body.reminderTime).trim();
  if (!raw) return { time: null, day: null };
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
  if (!m) throw new fr.FollowupError("The reminder time isn't a time (HH:mm).");
  if (frequency === "Daily") return { time: raw, day: null };
  const day = parseInt(body?.reminderDay, 10);
  const max = frequency === "Weekly" ? 7 : 31;
  if (!Number.isInteger(day) || day < 1 || day > max) {
    throw new fr.FollowupError(frequency === "Weekly" ? "Choose the weekday for the reminder." : "Choose the day of the month for the reminder.");
  }
  return { time: raw, day };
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
    const reminder = readReminder(req.body, b.frequency);
    const pool = getPool();
    await checkParent(pool, null, b.parentTaskId);
    const r = await pool.request()
      .input("Title", sql.NVarChar(200), b.title).input("Description", sql.NVarChar(2000), b.description)
      .input("Frequency", sql.NVarChar(10), b.frequency).input("AssigneeId", sql.Int, b.assigneeId)
      .input("StartDate", sql.Date, b.startDate).input("EndDate", sql.Date, b.endDate)
      .input("ParentTaskId", sql.Int, b.parentTaskId).input("CreatedBy", sql.Int, userIdOf(req))
      .input("ReminderTime", sql.VarChar(5), reminder.time).input("ReminderDay", sql.TinyInt, reminder.day)
      .query(`
        INSERT INTO dbo.FollowUpRecurringTask (Title, Description, Frequency, AssigneeId, StartDate, EndDate, ParentTaskId, CreatedBy, ReminderTime, ReminderDay)
        OUTPUT INSERTED.Id
        VALUES (@Title, @Description, @Frequency, @AssigneeId, @StartDate, @EndDate, @ParentTaskId, @CreatedBy,
                CAST(@ReminderTime AS TIME(0)), @ReminderDay)`);
    const id = r.recordset[0].Id;
    await fr.generateEntries(pool, { taskId: id });
    await fr.sendReminders(pool).catch((e) => console.error("[followup-recurring] reminders after create:", e.message));
    res.status(201).json({ id });
  } catch (err) {
    fail(res, err, "POST /tasks");
  }
});

// PUT /tasks/:id — title, description, frequency, assignee, parent, end date, reminder, active. The start date stays as
// set. A new frequency follows the period open now (or replaces it, on a task with nothing done yet). A new assignee takes over the open updates; ending or stopping a task
// withdraws its open updates (nothing is owed for them), never a Missing one.
router.put("/tasks/:id", requirePageRight(PAGE, "edit"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    const b = readTaskBody(req.body, { creating: false });
    const isActive = req.body?.isActive !== false;
    const pool = getPool();
    const cur = (await pool.request().input("Id", sql.Int, id).query(
      "SELECT Id, StartDate, AssigneeId, Frequency, ReminderTime, ReminderDay FROM dbo.FollowUpRecurringTask WHERE Id = @Id")).recordset[0];
    if (!cur) return res.status(404).json({ error: "Task not found" });
    if (b.endDate && b.endDate < fr.toYmd(cur.StartDate)) throw new fr.FollowupError("The end date is before the start date.");
    // A client that doesn't send the reminder at all (an older app) leaves it as it is.
    // A new frequency, if one is sent (an older client sends none and keeps it).
    const frequency = req.body?.frequency == null || req.body.frequency === "" ? cur.Frequency : String(req.body.frequency);
    if (!fr.FREQUENCIES.includes(frequency)) throw new fr.FollowupError("Choose Daily, Weekly or Monthly.");
    const frequencyChanged = frequency !== cur.Frequency;
    const reminder = req.body && "reminderTime" in req.body
      ? readReminder(req.body, frequency)
      : frequencyChanged ? { time: null, day: null } : { time: fr.hhmm(cur.ReminderTime), day: cur.ReminderDay ?? null };
    await checkParent(pool, id, b.parentTaskId);

    await fr.closeEndedEntries(pool); // what has ended is Missing before anything is withdrawn
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      if (isActive && Number(cur.AssigneeId) !== b.assigneeId) {
        await fr.moveTask(tx, { task: cur, toUserId: b.assigneeId, byUserId: userIdOf(req), reason: null, kind: "Reassign", now: new Date() });
      }
      await new sql.Request(tx)
        .input("Id", sql.Int, id).input("Title", sql.NVarChar(200), b.title).input("Description", sql.NVarChar(2000), b.description)
        .input("AssigneeId", sql.Int, b.assigneeId).input("EndDate", sql.Date, b.endDate)
        .input("IsActive", sql.Bit, isActive ? 1 : 0).input("ParentTaskId", sql.Int, b.parentTaskId)
        .input("UpdatedBy", sql.Int, userIdOf(req))
        .input("ReminderTime", sql.VarChar(5), reminder.time).input("ReminderDay", sql.TinyInt, reminder.day)
        .input("Frequency", sql.NVarChar(10), frequency).input("FrequencyChanged", sql.Bit, frequencyChanged ? 1 : 0)
        .query(`
          -- A change of frequency: a task with nothing done yet (only untouched open periods) starts over in the new
          -- frequency; otherwise the period open now finishes as it is and the new frequency follows it.
          IF @FrequencyChanged = 1 AND NOT EXISTS (
               SELECT 1 FROM dbo.FollowUpRecurringEntry
               WHERE TaskId = @Id AND (Status <> N'Pending' OR SubmittedAt IS NOT NULL OR FollowUpCount > 0))
             AND NOT EXISTS (SELECT 1 FROM dbo.FollowUpRecurringFollowUp WHERE TaskId = @Id)
            DELETE FROM dbo.FollowUpRecurringEntry WHERE TaskId = @Id;
          UPDATE dbo.FollowUpRecurringTask SET Frequency = @Frequency WHERE Id = @Id;
          UPDATE dbo.FollowUpRecurringTask
          SET Title = @Title, Description = @Description, AssigneeId = @AssigneeId, EndDate = @EndDate,
              ParentTaskId = @ParentTaskId, IsActive = @IsActive, UpdatedBy = @UpdatedBy, UpdatedAt = SYSUTCDATETIME(),
              ReminderTime = CAST(@ReminderTime AS TIME(0)), ReminderDay = @ReminderDay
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

// DELETE /tasks/:id — the task and all it holds: its periods (updates, photos), follow-ups and transfers. Not while it
// has sub-tasks (move or delete those first).
router.delete("/tasks/:id", requirePageRight(PAGE, "delete"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid id" });
    const pool = getPool();
    const cur = (await pool.request().input("Id", sql.Int, id).query(`
      SELECT Id, (SELECT COUNT(*) FROM dbo.FollowUpRecurringTask c WHERE c.ParentTaskId = t.Id) AS Children
      FROM dbo.FollowUpRecurringTask t WHERE Id = @Id`)).recordset[0];
    if (!cur) return res.status(404).json({ error: "Task not found" });
    if (cur.Children > 0) throw new fr.FollowupError(`This task has ${cur.Children} sub-task${cur.Children === 1 ? "" : "s"} — move or delete ${cur.Children === 1 ? "it" : "them"} first.`);
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      await new sql.Request(tx).input("Id", sql.Int, id).query(`
        DELETE FROM dbo.FollowUpRecurringFollowUp WHERE TaskId = @Id
           OR EntryId IN (SELECT Id FROM dbo.FollowUpRecurringEntry WHERE TaskId = @Id);
        DELETE FROM dbo.FollowUpRecurringTransfer WHERE TaskId = @Id;
        DELETE FROM dbo.FollowUpRecurringEntry WHERE TaskId = @Id;
        DELETE FROM dbo.FollowUpRecurringTask WHERE Id = @Id;`);
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => {});
      throw e;
    }
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, "DELETE /tasks/:id");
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

// ── Performance Report (Follow-Up › Appraisal › Performance Report) ──────────
//
// One row per task and the person who held its periods (a transferred task has a row for each holder, so a period
// counts for exactly one person), each with its periods in the range: Completed (updated), Partially completed (closed
// with follow-ups or progress but no update), Not worked (closed with neither), or still open. Grouped and paged in SQL
// over the range's entries; the page's periods and transfers come in two more set-based reads.

const MAX_PERF_DAYS = 366;
const PERF_PAGE_SIZE = 25;

/** A period's state for the report: its update, else whether anything was done once it closed. */
const perfState = (e, today) =>
  e.Status === "Updated" ? "completed"
    : ymd(e.PeriodEnd) >= today ? "open"
    : e.FollowUpCount > 0 || e.Progress > 0 ? "partial" : "notWorked";

// GET /performance?from=&to=&assigneeId=&frequency=&search=&page= — defaults to the last 26 weeks.
router.get("/performance", requirePageRight(REPORT_PAGE, "view"), async (req, res) => {
  try {
    const today = fr.istToday();
    const to = isYmd(req.query.to) && req.query.to <= today ? req.query.to : today;
    let from = isYmd(req.query.from) ? req.query.from : fr.addDays(to, -181);
    if (from > to) from = to;
    if (fr.addDays(from, MAX_PERF_DAYS - 1) < to) throw new fr.FollowupError(`Choose at most ${MAX_PERF_DAYS} days.`);
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);

    const request = getPool().request()
      .input("From", sql.Date, from).input("To", sql.Date, to).input("Today", sql.Date, today)
      .input("Skip", sql.Int, (page - 1) * PERF_PAGE_SIZE).input("Take", sql.Int, PERF_PAGE_SIZE);
    const where = ["e.PeriodStart <= @To", "e.PeriodEnd >= @From"];
    const assigneeId = parseInt(req.query.assigneeId, 10);
    if (Number.isInteger(assigneeId)) { request.input("AssigneeId", sql.Int, assigneeId); where.push("e.AssigneeId = @AssigneeId"); }
    if (fr.FREQUENCIES.includes(req.query.frequency)) { request.input("Frequency", sql.NVarChar(10), req.query.frequency); where.push("t.Frequency = @Frequency"); }
    const search = String(req.query.search ?? "").trim().slice(0, 100);
    if (search) { request.input("Search", sql.NVarChar(110), `%${search.replace(/[\[%_]/g, "[$&]")}%`); where.push("t.Title LIKE @Search"); }

    const r = await request.query(`
      SELECT e.TaskId, e.AssigneeId,
             SUM(CASE WHEN e.Status = N'Updated' THEN 1 ELSE 0 END) AS Completed,
             SUM(CASE WHEN e.Status <> N'Updated' AND e.PeriodEnd < @Today AND (e.FollowUpCount > 0 OR e.Progress > 0) THEN 1 ELSE 0 END) AS Partial,
             SUM(CASE WHEN e.Status <> N'Updated' AND e.PeriodEnd < @Today AND e.FollowUpCount = 0 AND e.Progress = 0 THEN 1 ELSE 0 END) AS NotWorked,
             SUM(CASE WHEN e.Status <> N'Updated' AND e.PeriodEnd >= @Today THEN 1 ELSE 0 END) AS OpenCount,
             SUM(e.FollowUpCount) AS FollowUps, MIN(e.PeriodStart) AS FirstStart, MAX(e.PeriodStart) AS LastStart
      INTO #seg
      FROM dbo.FollowUpRecurringEntry e JOIN dbo.FollowUpRecurringTask t ON t.Id = e.TaskId
      WHERE ${where.join(" AND ")}
      GROUP BY e.TaskId, e.AssigneeId;

      SELECT s.*, t.Title, t.Frequency, t.ParentTaskId, pt.Title AS ParentTitle, t.AssigneeId AS CurrentAssigneeId,
             cu.name AS CurrentName, hu.name AS HolderName, t.StartDate, t.EndDate, t.IsActive, COUNT(*) OVER () AS Total
      FROM #seg s
      JOIN dbo.FollowUpRecurringTask t ON t.Id = s.TaskId
      LEFT JOIN dbo.FollowUpRecurringTask pt ON pt.Id = t.ParentTaskId
      LEFT JOIN dbo.users hu ON hu.id = s.AssigneeId
      LEFT JOIN dbo.users cu ON cu.id = t.AssigneeId
      ORDER BY t.Title, t.Id, s.FirstStart, s.AssigneeId
      OFFSET @Skip ROWS FETCH NEXT @Take ROWS ONLY;

      SELECT COUNT(DISTINCT TaskId) AS Tasks, COUNT(DISTINCT AssigneeId) AS People, ISNULL(SUM(Completed), 0) AS Completed,
             ISNULL(SUM(Partial), 0) AS Partial, ISNULL(SUM(NotWorked), 0) AS NotWorked, ISNULL(SUM(OpenCount), 0) AS OpenCount,
             ISNULL(SUM(FollowUps), 0) AS FollowUps
      FROM #seg;
      DROP TABLE #seg;`);
    const segs = r.recordsets[0];
    const t = r.recordsets[1][0];
    const counts = (x) => ({ completed: x.Completed, partial: x.Partial, notWorked: x.NotWorked, open: x.OpenCount, followUps: x.FollowUps });

    // The page's tasks: every period in the range (whoever held it, so a holder's grid shows the others' as theirs)
    // and the transfers that took effect in it.
    const taskIds = [...new Set(segs.map((s) => s.TaskId))];
    const entriesByTask = {};
    const transfersByTask = {};
    if (taskIds.length) {
      const q2 = getPool().request().input("From", sql.Date, from).input("To", sql.Date, to);
      taskIds.forEach((id, i) => q2.input(`T${i}`, sql.Int, id));
      const inList = taskIds.map((_, i) => `@T${i}`).join(",");
      const r2 = await q2.query(`
        SELECT e.Id, e.TaskId, t.Frequency, e.AssigneeId, u.name AS AssigneeName, e.PeriodStart, e.PeriodEnd, e.Status,
               e.Progress, e.FollowUpCount, e.LastFollowUpAt, e.LastNote, e.SubmittedAt
        FROM dbo.FollowUpRecurringEntry e
        JOIN dbo.FollowUpRecurringTask t ON t.Id = e.TaskId
        LEFT JOIN dbo.users u ON u.id = e.AssigneeId
        WHERE e.TaskId IN (${inList}) AND e.PeriodStart <= @To AND e.PeriodEnd >= @From
        ORDER BY e.TaskId, e.PeriodStart;
        ${TRANSFER_SELECT} WHERE x.TaskId IN (${inList}) AND x.EffectiveFrom BETWEEN @From AND @To
        ORDER BY x.TaskId, x.TransferredAt, x.Id;`);
      for (const e of r2.recordsets[0]) {
        (entriesByTask[e.TaskId] ??= []).push({
          id: e.Id, start: ymd(e.PeriodStart), end: ymd(e.PeriodEnd), label: fr.periodLabel(e.Frequency, ymd(e.PeriodStart), ymd(e.PeriodEnd)),
          state: perfState(e, today), status: e.Status, assigneeId: e.AssigneeId, assigneeName: e.AssigneeName ?? null,
          progress: e.Progress ?? 0, followUpCount: e.FollowUpCount ?? 0, lastNote: e.LastNote ?? null,
          lastFollowUpAt: e.LastFollowUpAt ?? null, submittedAt: e.SubmittedAt ?? null,
        });
      }
      for (const x of r2.recordsets[1]) (transfersByTask[x.TaskId] ??= []).push(transferRow(x));
    }

    res.json({
      from, to, today, page, pageSize: PERF_PAGE_SIZE, total: segs[0]?.Total ?? 0,
      totals: { tasks: t.Tasks, people: t.People, ...counts(t) },
      rows: segs.map((s) => ({
        taskId: s.TaskId, title: s.Title, frequency: s.Frequency, parentTitle: s.ParentTitle ?? null,
        holderId: s.AssigneeId, holderName: s.HolderName ?? null,
        currentAssigneeId: s.CurrentAssigneeId, currentAssigneeName: s.CurrentName ?? null,
        startDate: ymd(s.StartDate), endDate: ymd(s.EndDate), isActive: !!s.IsActive,
        firstStart: ymd(s.FirstStart), lastStart: ymd(s.LastStart), counts: counts(s),
      })),
      entriesByTask, transfersByTask,
    });
  } catch (err) {
    fail(res, err, "GET /performance");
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
