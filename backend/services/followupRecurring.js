"use strict";

// Follow-up recurring tasks (migration 743): one entry per task per period, Pending while the period is open, Updated
// when the assignee posts an update with a live photo inside it, NotUpdated when they report it not done with the reason
// (migration 784; the update can still follow while the period is open), Missing when it ends with neither.
//
// Periods are calendar periods in India time — a day, a Monday-to-Sunday week, a calendar month — written as
// 'YYYY-MM-DD' strings throughout so no server time zone can shift a day.
//
// The worker runs runFollowupRecurringJob every few minutes: it opens the entries due (the period generator), closes
// the ended ones as Missing (the closing job) and sends the reminders (the reminder job): when the period opens, again
// shortly before it ends if still Pending, and a note once it is logged as Missing. Each reminder is claimed on the
// entry before it is sent, so none goes twice.

const { sql } = require("../db");
const { emitNotification } = require("./notify");

const FREQUENCIES = ["Daily", "Weekly", "Monthly"];
const IST_OFFSET_MS = 330 * 60 * 1000;
const PUSH = { push: true, apps: ["follow-up"] };
const REF_TYPE = "followup_entry";
// A live photo from the phone's camera or the web camera: a JPEG or PNG data URI, at most ~3 MB.
const PHOTO_RE = /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/;
const MAX_PHOTO_CHARS = 4 * 1024 * 1024;

class FollowupError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ── Dates (India time) ───────────────────────────────────────────────────────

const ymdOf = (d) => d.toISOString().slice(0, 10);
const parseYmd = (s) => new Date(`${s}T00:00:00Z`);
const addDays = (s, n) => {
  const d = parseYmd(s);
  d.setUTCDate(d.getUTCDate() + n);
  return ymdOf(d);
};
/** 'YYYY-MM-DD' of a DATE column (mssql gives UTC midnight) or a string. */
const toYmd = (v) => (v instanceof Date ? ymdOf(v) : String(v).slice(0, 10));
/** Today's date in India. */
const istToday = (now = new Date()) => ymdOf(new Date(now.getTime() + IST_OFFSET_MS));
/** The instant of hh:mm India time on a day. */
const istAt = (ymd, hh, mm = 0) => new Date(parseYmd(ymd).getTime() + (hh * 60 + mm) * 60000 - IST_OFFSET_MS);

/** The period of `frequency` that contains the day `ymd`: { start, end }. */
function periodFor(frequency, ymd) {
  if (frequency === "Daily") return { start: ymd, end: ymd };
  if (frequency === "Weekly") {
    const dow = parseYmd(ymd).getUTCDay(); // 0 Sunday … 6 Saturday
    const start = addDays(ymd, dow === 0 ? -6 : 1 - dow); // back to Monday
    return { start, end: addDays(start, 6) };
  }
  if (frequency === "Monthly") {
    const d = parseYmd(ymd);
    const start = ymdOf(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)));
    const end = ymdOf(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
    return { start, end };
  }
  throw new FollowupError(`Unknown frequency "${frequency}"`);
}

/** "HH:mm" of a TIME column (mssql hands it over as a Date on 1 Jan 1970 UTC) or of an "HH:mm[:ss]" string; null if unset. */
function hhmm(v) {
  if (v == null || v === "") return null;
  if (v instanceof Date) return `${String(v.getUTCHours()).padStart(2, "0")}:${String(v.getUTCMinutes()).padStart(2, "0")}`;
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v));
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
}

/**
 * When the "still pending" reminder goes. The task's own reminder when it has one: that time each day (Daily), that
 * weekday and time (Weekly, 1 = Monday … 7 = Sunday) or that day of the month and time (Monthly; a short month uses
 * its last day). Otherwise the standard one: a day at 5 pm, a week on Saturday 10 am, a month two days before, 10 am.
 */
function dueReminderAt(frequency, period, reminder = null) {
  const time = hhmm(reminder?.time);
  if (time) {
    const [hh, mm] = time.split(":").map(Number);
    if (frequency === "Daily") return istAt(period.start, hh, mm);
    const day = Math.max(1, Number(reminder.day) || 1);
    const length = Math.round((parseYmd(period.end) - parseYmd(period.start)) / 86400000) + 1;
    return istAt(addDays(period.start, Math.min(day, length) - 1), hh, mm);
  }
  if (frequency === "Daily") return istAt(period.end, 17);
  if (frequency === "Weekly") return istAt(addDays(period.end, -1), 10);
  return istAt(addDays(period.end, -2), 10);
}
/** When the "period open" reminder goes: 9 am on its first day (or at once, for a period opened later in the day). */
const openReminderAt = (period) => istAt(period.start, 9);

const fmtDay = (ymd) => parseYmd(ymd).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
/** "4 Dec", "1–7 Dec", "Dec 2026". */
function periodLabel(frequency, startYmd, endYmd) {
  if (frequency === "Daily") return fmtDay(startYmd);
  if (frequency === "Monthly") return parseYmd(startYmd).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
  return `${fmtDay(startYmd)} – ${fmtDay(endYmd)}`;
}

// ── Period generator ─────────────────────────────────────────────────────────

/**
 * Opens the entries due for every active task (or one task): each period from the task's start, up to the current
 * one and not past its end date. Periods that had already ended when the task was created are not opened, so a task
 * set up with a past start date doesn't begin with a run of Missing entries. A period missed while the server was
 * down is opened late and then closed as Missing, as it should be.
 */
async function generateEntries(pool, { taskId = null, now = new Date() } = {}) {
  const today = istToday(now);
  const req = pool.request();
  if (taskId) req.input("TaskId", sql.Int, taskId);
  const tasks = (await req.query(`
    SELECT t.Id, t.Frequency, t.AssigneeId, t.StartDate, t.EndDate, t.CreatedAt,
           (SELECT MAX(e.PeriodEnd) FROM dbo.FollowUpRecurringEntry e WHERE e.TaskId = t.Id) AS LastEnd
    FROM dbo.FollowUpRecurringTask t
    WHERE t.IsActive = 1 ${taskId ? "AND t.Id = @TaskId" : ""}`)).recordset;

  let opened = 0;
  for (const t of tasks) {
    const start = toYmd(t.StartDate);
    const end = t.EndDate ? toYmd(t.EndDate) : null;
    const createdDay = istToday(new Date(t.CreatedAt));
    // The first period that starts after the last one opened ended (after a change of frequency, the first period of
    // the new frequency after the old one's last period); for a new task, the period of its start date, or of the day
    // it was created if it was set up with a past start (nothing that had already ended).
    let p;
    if (t.LastEnd) {
      const lastEnd = toYmd(t.LastEnd);
      p = periodFor(t.Frequency, addDays(lastEnd, 1));
      if (p.start <= lastEnd) p = periodFor(t.Frequency, addDays(p.end, 1));
    } else {
      p = periodFor(t.Frequency, start > createdDay ? start : createdDay);
    }
    // Up to and including the current period; not past the end date.
    for (let guard = 0; guard < 400 && p.start <= today && (!end || p.start <= end); guard++) {
      const r = await pool.request()
        .input("TaskId", sql.Int, t.Id).input("AssigneeId", sql.Int, t.AssigneeId)
        .input("PeriodStart", sql.Date, p.start).input("PeriodEnd", sql.Date, p.end)
        .query(`
          INSERT INTO dbo.FollowUpRecurringEntry (TaskId, AssigneeId, PeriodStart, PeriodEnd, Status)
          SELECT @TaskId, @AssigneeId, @PeriodStart, @PeriodEnd, N'Pending'
          WHERE NOT EXISTS (SELECT 1 FROM dbo.FollowUpRecurringEntry WHERE TaskId = @TaskId AND PeriodStart = @PeriodStart)`);
      opened += r.rowsAffected?.[0] || 0;
      p = periodFor(t.Frequency, addDays(p.end, 1));
    }
  }
  return opened;
}

// ── Closing job ──────────────────────────────────────────────────────────────

/** Every Pending entry whose period has ended becomes Missing, with the time it was marked. */
async function closeEndedEntries(pool, { now = new Date() } = {}) {
  const r = await pool.request()
    .input("Today", sql.Date, istToday(now)).input("Now", sql.DateTime2(3), now)
    .query(`
      UPDATE dbo.FollowUpRecurringEntry SET Status = N'Missing', MissedMarkedAt = @Now
      WHERE Status = N'Pending' AND PeriodEnd < @Today`);
  return r.rowsAffected?.[0] || 0;
}

// ── Reminder job ─────────────────────────────────────────────────────────────

// Claims a reminder on its entry (sets the column only if still unset) so a second run never sends it again.
async function claim(pool, entryId, column, now) {
  const r = await pool.request().input("Id", sql.Int, entryId).input("Now", sql.DateTime2(3), now)
    .query(`UPDATE dbo.FollowUpRecurringEntry SET ${column} = @Now WHERE Id = @Id AND ${column} IS NULL`);
  return (r.rowsAffected?.[0] || 0) === 1;
}

async function sendReminders(pool, { now = new Date() } = {}) {
  const today = istToday(now);
  const rows = (await pool.request().input("Today", sql.Date, today).query(`
    SELECT e.Id, e.AssigneeId, e.PeriodStart, e.PeriodEnd, e.Status,
           e.OpenReminderAt, e.DueReminderAt, e.MissedNoticeAt, t.Title, t.Frequency, t.ReminderTime, t.ReminderDay
    FROM dbo.FollowUpRecurringEntry e
    JOIN dbo.FollowUpRecurringTask t ON t.Id = e.TaskId
    WHERE (e.Status = N'Pending' AND e.PeriodStart <= @Today AND (e.OpenReminderAt IS NULL OR e.DueReminderAt IS NULL))
       OR (e.Status = N'Missing' AND e.MissedNoticeAt IS NULL AND e.CorrectedAt IS NULL)`)).recordset;

  let sent = 0;
  for (const e of rows) {
    const period = { start: toYmd(e.PeriodStart), end: toYmd(e.PeriodEnd) };
    const label = periodLabel(e.Frequency, period.start, period.end);
    const kind = e.Frequency === "Daily" ? "daily" : e.Frequency === "Weekly" ? "weekly" : "monthly";
    const send = (title, body) => emitNotification(pool, e.AssigneeId, "followup_update", title, body, e.Id, REF_TYPE, PUSH);

    if (e.Status === "Missing") {
      if (await claim(pool, e.Id, "MissedNoticeAt", now)) {
        await send(`Missed: ${e.Title}`, `The ${kind} update for ${label} was not posted and is logged as Missing.`);
        sent++;
      }
      continue;
    }
    const dueAt = dueReminderAt(e.Frequency, period, { time: e.ReminderTime, day: e.ReminderDay });
    // A task's own reminder set before 9 am on the period's first day: the opening reminder goes at that time instead.
    const openAt = Math.min(openReminderAt(period).getTime(), dueAt.getTime());
    if (!e.OpenReminderAt && now.getTime() >= openAt && await claim(pool, e.Id, "OpenReminderAt", now)) {
      // Opened after its "ends soon" time (a task set up late in the day): one reminder says both.
      const late = now >= dueAt;
      if (late) await claim(pool, e.Id, "DueReminderAt", now);
      await send(`Update due: ${e.Title}`, `Post the ${kind} update for ${label} with a live photo${late ? " before the period ends" : ""}.`);
      sent++;
      continue;
    }
    if (e.OpenReminderAt && !e.DueReminderAt && now >= dueAt && await claim(pool, e.Id, "DueReminderAt", now)) {
      const ends = e.Frequency === "Daily" ? "today" : `on ${fmtDay(period.end)}`;
      await send(`Still pending: ${e.Title}`, `The ${kind} update for ${label} is due — the period ends ${ends}.`);
      sent++;
    }
  }
  return sent;
}

/** One pass of all three jobs, in order: open what's due, close what ended, remind. */
async function runFollowupRecurringJob(pool, { now = new Date() } = {}) {
  const opened = await generateEntries(pool, { now });
  const missed = await closeEndedEntries(pool, { now });
  const reminded = await sendReminders(pool, { now });
  return { opened, missed, reminded };
}

// ── The assignee's update ───────────────────────────────────────────────────

/**
 * Posts the period's update (text + live photo), or with `notUpdated` reports it not done with the reason (no photo):
 * only the entry's assignee, only while its period is open. The update can follow a Not updated report in the same
 * period; a report can't replace an update.
 */
async function submitUpdate(pool, { entryId, userId, text, photo, notUpdated = false, now = new Date() }) {
  const updateText = String(text ?? "").trim();
  if (!updateText) throw new FollowupError(notUpdated ? "Give the reason it wasn't done." : "Write the update (progress or remarks).");
  if (updateText.length > 2000) throw new FollowupError(`The ${notUpdated ? "reason" : "update"} is too long (2000 characters at most).`);
  if (!notUpdated) {
    if (typeof photo !== "string" || !PHOTO_RE.test(photo)) throw new FollowupError("A live photo is required — take it with the camera.");
    if (photo.length > MAX_PHOTO_CHARS) throw new FollowupError("The photo is too large — take it again.");
  }

  const e = (await pool.request().input("Id", sql.Int, entryId).query(`
    SELECT Id, AssigneeId, Status, PeriodStart, PeriodEnd FROM dbo.FollowUpRecurringEntry WHERE Id = @Id`)).recordset[0];
  if (!e) throw new FollowupError("Update not found.", 404);
  if (Number(e.AssigneeId) !== Number(userId)) throw new FollowupError("This update is someone else's to post.", 403);
  if (e.Status === "Updated") throw new FollowupError("This period's update is already posted.", 409);
  if (notUpdated && e.Status === "NotUpdated") throw new FollowupError("This period is already reported as not updated.", 409);
  const today = istToday(now);
  if (e.Status === "Missing") throw new FollowupError("This period has ended; it is logged as Missing.", 409);
  if (toYmd(e.PeriodEnd) < today) throw new FollowupError("This period has ended.", 409);
  if (toYmd(e.PeriodStart) > today) throw new FollowupError("This period hasn't started yet.", 409);

  const r = await pool.request()
    .input("Id", sql.Int, entryId).input("Text", sql.NVarChar(2000), updateText)
    .input("Photo", sql.NVarChar(sql.MAX), notUpdated ? null : photo)
    .input("Status", sql.NVarChar(10), notUpdated ? "NotUpdated" : "Updated")
    .input("Now", sql.DateTime2(3), now).input("UserId", sql.Int, userId)
    .query(`
      UPDATE dbo.FollowUpRecurringEntry
      SET Status = @Status, UpdateRemarks = @Text, Photo = @Photo, SubmittedAt = @Now, SubmittedBy = @UserId${notUpdated ? "" : ", Progress = 100"}
      WHERE Id = @Id AND Status IN (N'Pending'${notUpdated ? "" : ", N'NotUpdated'"})`);
  if ((r.rowsAffected?.[0] || 0) !== 1) throw new FollowupError("This period's update was posted or closed just now.", 409);
  // The bell's reminders for it are done with.
  await pool.request().input("Id", sql.Int, entryId).input("UserId", sql.Int, userId).query(`
    UPDATE dbo.SaNotification SET IsRead = 1
    WHERE RefType = N'${REF_TYPE}' AND RefId = @Id AND UserId = @UserId AND IsRead = 0`);
}

// ── Authorised correction of a Missing entry ────────────────────────────────

/**
 * A Missing entry is never removed. An authorised user can correct it, with a reason: it stays in the history as
 * missed and corrected (who, when, why); `markUpdated` turns it into Updated (an update that was given another way).
 */
async function correctMissing(pool, { entryId, userId, note, markUpdated = false, now = new Date() }) {
  const reason = String(note ?? "").trim();
  if (!reason) throw new FollowupError("Give the reason for the correction.");
  if (reason.length > 500) throw new FollowupError("The reason is too long (500 characters at most).");
  const r = await pool.request()
    .input("Id", sql.Int, entryId).input("Note", sql.NVarChar(500), reason)
    .input("Now", sql.DateTime2(3), now).input("UserId", sql.Int, userId)
    .query(`
      UPDATE dbo.FollowUpRecurringEntry
      SET CorrectedBy = @UserId, CorrectedAt = @Now, CorrectionNote = @Note
          ${markUpdated ? ", Status = N'Updated', Progress = 100" : ""}
      WHERE Id = @Id AND Status = N'Missing' AND CorrectedAt IS NULL`);
  if ((r.rowsAffected?.[0] || 0) !== 1) throw new FollowupError("Only a Missing entry not corrected yet can be corrected.", 409);
}

// ── Follow-ups on an occurrence ─────────────────────────────────────────────

const MAX_NOTE = 2000;
/** Words in a reason, as the form counts them. */
const wordCount = (s) => (String(s ?? "").trim().match(/\S+/g) || []).length;
const MAX_REASON_WORDS = 100;
const MAX_REASON_CHARS = 1000;

/**
 * The occurrence's assignee adds a follow-up: a note and the progress it now stands at. Any number of them; each is
 * its own row and none is ever changed. Only while the period is open and the occurrence isn't completed, and only by
 * whoever holds it now — so after a transfer the previous assignee can read the history but no longer add to it.
 */
async function addFollowUp(pool, { entryId, userId, note, progress, photo = null, now = new Date() }) {
  const text = String(note ?? "").trim();
  if (!text) throw new FollowupError("Write the follow-up.");
  if (text.length > MAX_NOTE) throw new FollowupError(`The follow-up is too long (${MAX_NOTE} characters at most).`);
  const pct = Number(progress);
  if (!Number.isInteger(pct) || pct < 0 || pct > 100) throw new FollowupError("Progress must be a whole number from 0 to 100.");
  // An optional live photo with the progress (completing the period is where one is required).
  if (photo != null && photo !== "" && (typeof photo !== "string" || !PHOTO_RE.test(photo))) {
    throw new FollowupError("The photo must be taken with the camera.");
  }
  const pic = photo ? photo : null;

  const e = (await pool.request().input("Id", sql.Int, entryId).query(`
    SELECT Id, TaskId, AssigneeId, Status, PeriodStart, PeriodEnd FROM dbo.FollowUpRecurringEntry WHERE Id = @Id`)).recordset[0];
  if (!e) throw new FollowupError("Occurrence not found.", 404);
  if (Number(e.AssigneeId) !== Number(userId)) throw new FollowupError("Only the task's current assignee can add a follow-up.", 403);
  if (e.Status === "Updated") throw new FollowupError("This occurrence is already completed.", 409);
  const today = istToday(now);
  if (e.Status === "Missing" || toYmd(e.PeriodEnd) < today) throw new FollowupError("This period has ended.", 409);
  if (toYmd(e.PeriodStart) > today) throw new FollowupError("This period hasn't started yet.", 409);

  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    // The entry is claimed first: if it was transferred or completed a moment ago, nothing is written.
    const u = await new sql.Request(tx)
      .input("Id", sql.Int, entryId).input("UserId", sql.Int, userId).input("Progress", sql.TinyInt, pct)
      .input("Now", sql.DateTime2(3), now).input("Last", sql.NVarChar(300), text.slice(0, 300))
      .query(`
        UPDATE dbo.FollowUpRecurringEntry
        SET Progress = @Progress, FollowUpCount = FollowUpCount + 1, LastFollowUpAt = @Now, LastNote = @Last
        WHERE Id = @Id AND AssigneeId = @UserId AND Status IN (N'Pending', N'NotUpdated')`);
    if ((u.rowsAffected?.[0] || 0) !== 1) throw new FollowupError("This occurrence was transferred or completed just now.", 409);
    const ins = await new sql.Request(tx)
      .input("EntryId", sql.Int, entryId).input("TaskId", sql.Int, e.TaskId).input("UserId", sql.Int, userId)
      .input("Note", sql.NVarChar(MAX_NOTE), text).input("Progress", sql.TinyInt, pct).input("Now", sql.DateTime2(3), now)
      .input("Photo", sql.NVarChar(sql.MAX), pic)
      .query(`
        INSERT INTO dbo.FollowUpRecurringFollowUp (EntryId, TaskId, UserId, Note, Progress, CreatedAt, Photo)
        OUTPUT INSERTED.Id VALUES (@EntryId, @TaskId, @UserId, @Note, @Progress, @Now, @Photo)`);
    await tx.commit();
    return ins.recordset[0].Id;
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}

// ── Transfers ────────────────────────────────────────────────────────────────

/**
 * Inside an open transaction: hands the task's current and future occurrences to `toUserId` and records the
 * hand-over. The occurrences still open (Pending, or Not updated with the period running) move with their follow-ups
 * and progress; finished ones stay credited to whoever held them. Returns { transferId, effectiveFrom, entryId } —
 * entryId being the open occurrence that moved, if any.
 */
async function moveTask(tx, { task, toUserId, byUserId, reason, kind, now }) {
  const today = istToday(now);
  const open = (await new sql.Request(tx).input("TaskId", sql.Int, task.Id).input("Today", sql.Date, today).query(`
    SELECT Id, PeriodStart FROM dbo.FollowUpRecurringEntry WITH (UPDLOCK)
    WHERE TaskId = @TaskId AND (Status = N'Pending' OR (Status = N'NotUpdated' AND PeriodEnd >= @Today))
    ORDER BY PeriodStart`)).recordset;
  // The first period that changes hands: the earliest open one, else the next period to come.
  const current = periodFor(task.Frequency, today);
  const effectiveFrom = open.length ? toYmd(open[0].PeriodStart) : periodFor(task.Frequency, addDays(current.end, 1)).start;

  await new sql.Request(tx)
    .input("TaskId", sql.Int, task.Id).input("To", sql.Int, toUserId).input("By", sql.Int, byUserId).input("Today", sql.Date, today)
    .query(`
      UPDATE dbo.FollowUpRecurringTask SET AssigneeId = @To, UpdatedBy = @By, UpdatedAt = SYSUTCDATETIME() WHERE Id = @TaskId;
      UPDATE dbo.FollowUpRecurringEntry SET AssigneeId = @To, OpenReminderAt = NULL, DueReminderAt = NULL
      WHERE TaskId = @TaskId AND AssigneeId <> @To
        AND (Status = N'Pending' OR (Status = N'NotUpdated' AND PeriodEnd >= @Today));`);
  const t = await new sql.Request(tx)
    .input("TaskId", sql.Int, task.Id).input("From", sql.Int, task.AssigneeId).input("To", sql.Int, toUserId)
    .input("By", sql.Int, byUserId).input("Now", sql.DateTime2(3), now).input("EffectiveFrom", sql.Date, effectiveFrom)
    .input("Reason", sql.NVarChar(MAX_REASON_CHARS), reason || null).input("Kind", sql.NVarChar(10), kind)
    .query(`
      INSERT INTO dbo.FollowUpRecurringTransfer (TaskId, FromUserId, ToUserId, TransferredBy, TransferredAt, EffectiveFrom, Reason, Kind)
      OUTPUT INSERTED.Id VALUES (@TaskId, @From, @To, @By, @Now, @EffectiveFrom, @Reason, @Kind)`);
  return { transferId: t.recordset[0].Id, effectiveFrom, entryId: open[0]?.Id ?? null };
}

/** The reason's rules, shared with the form: required, at most 100 words (and 1,000 characters). */
function checkReason(reason) {
  const text = String(reason ?? "").trim();
  if (!text) throw new FollowupError("Give the reason for the transfer.");
  const words = wordCount(text);
  if (words > MAX_REASON_WORDS) throw new FollowupError(`The reason is ${words} words; keep it to ${MAX_REASON_WORDS}.`);
  if (text.length > MAX_REASON_CHARS) throw new FollowupError(`The reason is too long (${MAX_REASON_CHARS} characters at most).`);
  return text;
}

/**
 * Transfers a task to another person (A -> B, B -> C, or back to A), with the reason. Refused for a task that has
 * ended or been stopped, to the person who already holds it, and to a discontinued user. The new assignee is told
 * on the bell. `mayActForAssignee` is the caller's right to transfer a task that isn't theirs (a manager).
 */
async function transferTask(pool, { taskId, userId, toUserId, reason, mayActForAssignee = false, now = new Date() }) {
  const text = checkReason(reason);
  const to = Number(toUserId);
  if (!Number.isInteger(to) || to <= 0) throw new FollowupError("Choose who to transfer the task to.");

  const tx = new sql.Transaction(pool);
  await tx.begin();
  let result;
  let task;
  try {
    task = (await new sql.Request(tx).input("Id", sql.Int, taskId).query(`
      SELECT Id, Title, Frequency, AssigneeId, IsActive, EndDate FROM dbo.FollowUpRecurringTask WITH (UPDLOCK) WHERE Id = @Id`)).recordset[0];
    if (!task) throw new FollowupError("Task not found.", 404);
    if (Number(task.AssigneeId) !== Number(userId) && !mayActForAssignee) {
      throw new FollowupError("Only the task's current assignee can transfer it.", 403);
    }
    const today = istToday(now);
    if (!task.IsActive || (task.EndDate && toYmd(task.EndDate) < today)) throw new FollowupError("This task has ended; it can't be transferred.", 409);
    if (to === Number(task.AssigneeId)) throw new FollowupError("The task is already with that person.");
    const person = (await new sql.Request(tx).input("Id", sql.Int, to).query(
      "SELECT id, name, ISNULL(discontinue, 0) AS discontinue FROM dbo.users WHERE id = @Id")).recordset[0];
    if (!person) throw new FollowupError("That user doesn't exist.");
    if (person.discontinue) throw new FollowupError(`${person.name} is no longer active; choose someone else.`);

    result = await moveTask(tx, { task, toUserId: to, byUserId: userId, reason: text, kind: "Transfer", now });
    await tx.commit();
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
  const by = (await pool.request().input("Id", sql.Int, userId).query("SELECT name FROM dbo.users WHERE id = @Id")).recordset[0]?.name || "Someone";
  await emitNotification(pool, to, "followup_update", `Transferred to you: ${task.Title}`,
    `${by} transferred this ${task.Frequency.toLowerCase()} task to you. Reason: ${text}`.slice(0, 500),
    result.entryId, REF_TYPE, PUSH).catch((e) => console.error("[followup-recurring] transfer notice:", e.message));
  return result;
}

module.exports = {
  FREQUENCIES, FollowupError, REF_TYPE, PHOTO_RE,
  istToday, periodFor, periodLabel, dueReminderAt, openReminderAt, toYmd, addDays, hhmm,
  generateEntries, closeEndedEntries, sendReminders, runFollowupRecurringJob, submitUpdate, correctMissing,
  addFollowUp, transferTask, moveTask, wordCount, MAX_REASON_WORDS,
};
