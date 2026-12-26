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

/** When the "ends soon" reminder goes: a day at 5 pm, a week on Saturday 10 am, a month two days before, 10 am. */
function dueReminderAt(frequency, period) {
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
           (SELECT MAX(e.PeriodStart) FROM dbo.FollowUpRecurringEntry e WHERE e.TaskId = t.Id) AS LastStart
    FROM dbo.FollowUpRecurringTask t
    WHERE t.IsActive = 1 ${taskId ? "AND t.Id = @TaskId" : ""}`)).recordset;

  let opened = 0;
  for (const t of tasks) {
    const start = toYmd(t.StartDate);
    const end = t.EndDate ? toYmd(t.EndDate) : null;
    const createdDay = istToday(new Date(t.CreatedAt));
    // After the last period opened; for a new task, the period of its start date, or of the day it was created if it
    // was set up with a past start (nothing that had already ended).
    let p = t.LastStart
      ? periodFor(t.Frequency, addDays(periodFor(t.Frequency, toYmd(t.LastStart)).end, 1))
      : periodFor(t.Frequency, start > createdDay ? start : createdDay);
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
           e.OpenReminderAt, e.DueReminderAt, e.MissedNoticeAt, t.Title, t.Frequency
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
    const dueAt = dueReminderAt(e.Frequency, period);
    if (!e.OpenReminderAt && now >= openReminderAt(period) && await claim(pool, e.Id, "OpenReminderAt", now)) {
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
      SET Status = @Status, UpdateRemarks = @Text, Photo = @Photo, SubmittedAt = @Now, SubmittedBy = @UserId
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
          ${markUpdated ? ", Status = N'Updated'" : ""}
      WHERE Id = @Id AND Status = N'Missing' AND CorrectedAt IS NULL`);
  if ((r.rowsAffected?.[0] || 0) !== 1) throw new FollowupError("Only a Missing entry not corrected yet can be corrected.", 409);
}

module.exports = {
  FREQUENCIES, FollowupError, REF_TYPE, PHOTO_RE,
  istToday, periodFor, periodLabel, dueReminderAt, openReminderAt, toYmd, addDays,
  generateEntries, closeEndedEntries, sendReminders, runFollowupRecurringJob, submitUpdate, correctMissing,
};
