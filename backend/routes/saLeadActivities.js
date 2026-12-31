const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, hasAnyPageAction } = require("../middleware/requirePageRight");
const { applyLeadScope, applyWorkScope, applyHelperScope, actorId, isSaAdmin, isSaTeamLead } = require("../services/saAccess");
const { nextFollowupSql, AFTER_CONTACT_SQL, MISSED_CALLS_SQL, CLOSED_LEAD_SQL, INDIA_TODAY_SQL, followupActivitySql } = require("../constants/saStatuses");
const { messagingStatus, PROVIDER_CHANNEL } = require("../services/messageProviders");
const { LEAD_CHANNELS, messageLead } = require("../services/saMessaging");

router.use(apiRateLimit);
router.use(authMiddleware);

const ACTIVITY_TYPES = ["Call","WhatsApp","Email","Meeting","Note","SMS","SiteVisit"];

const text = (v) => (typeof v === "string" ? v.trim() : "");
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(text(v)) && !Number.isNaN(Date.parse(v)) ? text(v) : null);
const own = (list, key) => (Object.prototype.hasOwnProperty.call(list, text(key)) ? list[text(key)] : null);
const CHANNELS_SQL = `(${LEAD_CHANNELS.map((c) => `'${c}'`).join(", ")})`;
const MISSED = `a.ActivityType = 'Call' AND ISNULL(a.Outcome, '') IN ${MISSED_CALLS_SQL}`;
// A message that went out from here: the record of what the customer received.
const SENT = `a.ActivityType IN ${CHANNELS_SQL} AND a.Direction = 'Outbound' AND a.Outcome = 'Sent'`;
// When it was logged, in India time, whatever zone the database server runs in.
const AT = "DATEADD(MINUTE, 330 - DATEPART(TZ, SYSDATETIMEOFFSET()), a.CreatedAt)";
// The figures above the list and the columns by person. Pressing one filters the list by the same condition, so they agree.
// Leads is people, not work: each lead somebody was in touch with counts once, and the list shows its latest contact.
const FIGURES = {
  Activities: "1 = 1",
  Calls: "a.ActivityType = 'Call'",
  Spoken: `a.ActivityType = 'Call' AND ISNULL(a.Outcome, '') NOT IN ${MISSED_CALLS_SQL}`,
  Missed: MISSED,
  Messages: `a.ActivityType IN ${CHANNELS_SQL}`,
  Meetings: "a.ActivityType IN ('Meeting', 'SiteVisit')",
};
const CONTACT = "a.ActivityType <> 'Note'";
const figureSums = `${Object.entries(FIGURES).map(([k, cond]) => `ISNULL(SUM(CASE WHEN ${cond} THEN 1 ELSE 0 END), 0) AS ${k}`).join(", ")}, COUNT(DISTINCT CASE WHEN ${CONTACT} THEN a.LeadId END) AS Leads`;
const FROM = "FROM dbo.SaLeadActivity a JOIN dbo.SaLead l ON l.Id = a.LeadId LEFT JOIN dbo.Users u ON u.id = a.CreatedBy";
/** The activities this person may see: on their leads, and what they logged themselves on somebody else's. */
const seen = (request, req) => `l.IsActive = 1 AND ${applyWorkScope(request, req, "a.CreatedBy")}`;

// GET / — one page of what was done, newest first, with the figures and the count of each day shown. from, to, q, type,
// outcome and person narrow everything; `figure` only the list. `all=1` gives every matching activity (export).
router.get("/", requirePageRight("sa-lead-activities", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const q = req.query;
    // Every request needs its own inputs.
    const mine = (request) => {
      const conds = [seen(request, req)];
      const from = day(q.from), to = day(q.to), person = parseId(q.person);
      if (from) { request.input("from", sql.Date, from); conds.push(`${AT} >= @from`); }
      if (to) { request.input("to", sql.Date, to); conds.push(`${AT} < DATEADD(DAY, 1, @to)`); }
      if (person !== null) { request.input("person", sql.Int, person); conds.push("a.CreatedBy = @person"); }
      if (ACTIVITY_TYPES.includes(text(q.type))) { request.input("type", sql.NVarChar(30), text(q.type)); conds.push("a.ActivityType = @type"); }
      if (text(q.outcome)) { request.input("outcome", sql.NVarChar(50), text(q.outcome)); conds.push("a.Outcome = @outcome"); }
      if (text(q.q)) { request.input("q", sql.NVarChar(200), text(q.q)); conds.push("CHARINDEX(@q, CONCAT_WS(' | ', l.LeadUid, l.CustomerName, l.Mobile, l.AltMobile, a.Outcome, a.Summary)) > 0"); }
      return conds.join(" AND ");
    };
    const leads = text(q.figure) === "Leads";
    const only = leads ? CONTACT : own(FIGURES, q.figure) ?? "1 = 1";
    const listed = (request) => `listed AS (
      SELECT a.Id, CAST(${AT} AS DATE) AS OnDay, a.ActivityType${leads ? ", ROW_NUMBER() OVER (PARTITION BY a.LeadId ORDER BY a.CreatedAt DESC, a.Id DESC) AS Nth" : ", 1 AS Nth"}
      ${FROM} WHERE ${mine(request)} AND (${only}))`;
    const all = q.all === "1";
    const pageSize = Math.min(Math.max(parseInt(q.pageSize, 10) || 25, 1), 100);
    const page = Math.max(parseInt(q.page, 10) || 1, 1);
    const [rowsReq, sumReq] = [pool.request(), pool.request()];
    const [rows, sums] = await Promise.all([
      rowsReq.query(`
        WITH ${listed(rowsReq)},
        shown AS (SELECT x.Id, COUNT(*) OVER () AS Total, COUNT(*) OVER (PARTITION BY x.OnDay) AS DayTotal,
          SUM(CASE WHEN x.ActivityType = 'Call' THEN 1 ELSE 0 END) OVER (PARTITION BY x.OnDay) AS DayCalls
          FROM listed x WHERE x.Nth = 1)
        SELECT s.Total, s.DayTotal, s.DayCalls, a.Id, a.LeadId, a.ActivityType, a.DurationSeconds, a.Outcome, a.Summary, a.CreatedBy, u.name AS CreatedByName,
          CONVERT(CHAR(10), ${AT}, 23) AS Day, CONVERT(CHAR(5), ${AT}, 108) AS Time, CONVERT(CHAR(10), a.NextFollowupDate, 23) AS NextFollowupDate,
          -- Overdue only while it is still the lead's next call: a later contact has taken its place.
          CAST(CASE WHEN a.NextFollowupDate < ${INDIA_TODAY_SQL} AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND NOT EXISTS (
            SELECT 1 FROM dbo.SaLeadActivity n WHERE n.LeadId = a.LeadId AND ${followupActivitySql("n.")} AND (n.CreatedAt > a.CreatedAt OR (n.CreatedAt = a.CreatedAt AND n.Id > a.Id))) THEN 1 ELSE 0 END AS BIT) AS Late,
          CAST(CASE WHEN ${SENT} THEN 1 ELSE 0 END AS BIT) AS Sent,
          l.LeadUid, l.CustomerName, l.Mobile, l.Classification
        FROM shown s JOIN dbo.SaLeadActivity a ON a.Id = s.Id JOIN dbo.SaLead l ON l.Id = a.LeadId LEFT JOIN dbo.Users u ON u.id = a.CreatedBy
        ORDER BY a.CreatedAt DESC, a.Id DESC
        ${all ? "" : `OFFSET ${(page - 1) * pageSize} ROWS FETCH NEXT ${pageSize} ROWS ONLY`}`),
      all ? null : sumReq.query(`SELECT ${figureSums} ${FROM} WHERE ${mine(sumReq)}`),
    ]);
    const list = rows.recordset.map(({ Total, ...row }) => row);
    if (all) return res.json({ rows: list });
    res.json({ rows: list, total: rows.recordset[0]?.Total ?? 0, figures: sums.recordset[0] });
  } catch (e) {
    console.error("[sa-lead-activities] GET error:", e.message);
    res.status(500).json({ error: "Couldn't load the activities." });
  }
});

// GET /people?from=&to= — what each person did in the dates, also those who logged nothing. For the people who run sales,
// and a team lead for their own team.
router.get("/people", requirePageRight("sa-lead-activities", "view"), async (req, res) => {
  try {
    if (!isSaAdmin(req) && !isSaTeamLead(req)) return res.status(403).json({ error: "Only a team lead or the marketing head can see this." });
    const request = getPool().request().input("from", sql.Date, day(req.query.from)).input("to", sql.Date, day(req.query.to));
    const scope = seen(request, req);
    const team = isSaAdmin(req) ? "ro.RName IN ('sales_person', 'sales_team_lead')"
      : "(u.id = @ActorUserId OR u.id IN (SELECT MemberUserId FROM dbo.SaSalesTeam WHERE TeamLeadUserId = @ActorUserId AND IsActive = 1))";
    const result = await request.query(`
      WITH did AS (SELECT a.CreatedBy, ${figureSums} ${FROM}
        WHERE ${scope} AND a.CreatedBy IS NOT NULL AND (@from IS NULL OR ${AT} >= @from) AND (@to IS NULL OR ${AT} < DATEADD(DAY, 1, @to)) GROUP BY a.CreatedBy),
      latest AS (SELECT a.CreatedBy, MAX(${AT}) AS At ${FROM} WHERE ${scope} GROUP BY a.CreatedBy)
      SELECT u.id AS Id, u.name AS Name, ${[...Object.keys(FIGURES), "Leads"].map((k) => `ISNULL(did.${k}, 0) AS ${k}`).join(", ")},
        CONVERT(CHAR(10), latest.At, 23) AS LastDay, CONVERT(CHAR(5), latest.At, 108) AS LastTime
      FROM dbo.Users u LEFT JOIN dbo.Role ro ON ro.RId = u.RoleId LEFT JOIN did ON did.CreatedBy = u.id LEFT JOIN latest ON latest.CreatedBy = u.id
      WHERE did.CreatedBy IS NOT NULL OR (ISNULL(u.discontinue, 0) = 0 AND ${team})
      ORDER BY u.name, u.id`);
    res.json(result.recordset);
  } catch (e) {
    console.error("[sa-lead-activities] GET /people error:", e.message);
    res.status(500).json({ error: "Couldn't load what each person did." });
  }
});

// GET /lead/:leadId — activity timeline for a specific lead
router.get("/lead/:leadId", requirePageRight("sa-lead-activities", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const lid = parseId(req.params.leadId);
    if (lid === null) return res.status(400).json({ error: "Invalid leadId" });
    // Row-level check: verify caller can see this lead
    const req0 = pool.request().input("lid", sql.Int, lid);
    const scope = applyLeadScope(req0, req, "l");
    const check = await req0.query(
      `SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @lid AND l.IsActive = 1 AND ${scope}`
    );
    if (!check.recordset.length)
      return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });

    const result = await pool.request().input("lid", sql.Int, lid).query(`
      SELECT a.Id, a.ActivityType, a.Direction, a.DurationSeconds,
             a.Outcome, a.Summary, a.NextFollowupDate, a.CreatedAt,
             u.name AS CreatedByName
      FROM dbo.SaLeadActivity a
      LEFT JOIN dbo.Users u ON u.id = a.CreatedBy
      WHERE a.LeadId = @lid
      ORDER BY a.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[sa-lead-activities] GET /lead/:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /lead/:leadId — log a new activity
router.post("/lead/:leadId", requirePageRight("sa-lead-activities", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const lid = parseId(req.params.leadId);
    if (lid === null) return res.status(400).json({ error: "Invalid leadId" });

    const req0 = pool.request().input("lid", sql.Int, lid);
    const scope = applyHelperScope(req0, req);
    const check = await req0.query(
      `SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @lid AND l.IsActive = 1 AND ${scope}`
    );
    if (!check.recordset.length)
      return res.status(403).json({ error: "This lead was not found among your team's leads: it may have been deleted, or it belongs to another team." });

    const b   = req.body;
    const actor = actorId(req);

    if (!ACTIVITY_TYPES.includes(b.ActivityType))
      return res.status(400).json({ error: `Invalid ActivityType. Must be one of: ${ACTIVITY_TYPES.join(", ")}` });
    if (!b.Summary?.trim())
      return res.status(400).json({ error: "Summary is required" });
    // How interested the customer is belongs to the lead: it takes the right to log calls or to edit leads.
    if (b.Classification && !(await hasAnyPageAction(req, "sa-inquiry", ["create"])) && !(await hasAnyPageAction(req, "sa-leads", ["edit"])))
      return res.status(403).json({ error: "You can't change how interested this customer is." });

    const parsedDur = b.DurationSeconds ? parseInt(b.DurationSeconds, 10) : null;
    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request()
        .input("lid",      sql.Int,           lid)
        .input("type",     sql.NVarChar(30),  b.ActivityType)
        .input("dir",      sql.NVarChar(10),  b.Direction || null)
        .input("dur",      sql.Int,           Number.isFinite(parsedDur) ? parsedDur : null)
        .input("outcome",  sql.NVarChar(50),  b.Outcome || null)
        .input("summary",  sql.NVarChar(sql.MAX), b.Summary.trim())
        .input("followup", sql.Date,          b.NextFollowupDate || null)
        .input("cb",       sql.Int,           actor)
        .query(`
          INSERT INTO dbo.SaLeadActivity
            (LeadId, ActivityType, Direction, DurationSeconds, Outcome, Summary, NextFollowupDate, CreatedBy)
          VALUES (@lid, @type, @dir, @dur, @outcome, @summary, ${nextFollowupSql("@followup", "@outcome")}, @cb)
        `);

      await tx.request()
        .input("lid", sql.Int, lid)
        .input("type", sql.NVarChar(30), b.ActivityType)
        .input("cl", sql.NVarChar(30), b.Classification || null)
        .input("cb", sql.Int, actor)
        .query(AFTER_CONTACT_SQL);
      await tx.commit();
    } catch (txErr) {
      await tx.rollback();
      throw txErr;
    }

    res.status(201).json({ success: true });
  } catch (e) {
    console.error("[sa-lead-activities] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /messaging-status — which of SMS / WhatsApp / Email can send right now
// (set up and switched on in Admin → Integrations). No secrets.
router.get("/messaging-status", requirePageRight("sa-lead-activities", "view"), async (req, res) => {
  try {
    const status = await messagingStatus();
    res.json({
      channels: LEAD_CHANNELS.map((type) => {
        const s = status.find((c) => c.channel === PROVIDER_CHANNEL[type]);
        return { type, ready: !!s?.ready, saved: !!s?.saved, active: !!s?.active };
      }),
    });
  } catch (e) {
    console.error("[sa-lead-activities] GET /messaging-status error:", e.message);
    res.status(500).json({ error: "Couldn't read the messaging channels" });
  }
});

// POST /lead/:leadId/send { channel, subject?, text } — sends through the
// Admin → Integrations provider and records it as an Outbound activity.
router.post("/lead/:leadId/send", requirePageRight("sa-lead-activities", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const lid = parseId(req.params.leadId);
    if (lid === null) return res.status(400).json({ error: "Invalid leadId" });
    const channel = String(req.body?.channel || "");
    const text = String(req.body?.text || "").trim();
    const subject = String(req.body?.subject || "").trim();
    if (!LEAD_CHANNELS.includes(channel)) return res.status(400).json({ error: `Channel must be one of: ${LEAD_CHANNELS.join(", ")}` });
    if (!text) return res.status(400).json({ error: "Write the message first" });
    if (channel === "Email" && !subject) return res.status(400).json({ error: "An email needs a subject" });

    const req0 = pool.request().input("lid", sql.Int, lid);
    const scope = applyHelperScope(req0, req);
    const check = await req0.query(`SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @lid AND l.IsActive = 1 AND ${scope}`);
    if (!check.recordset.length) return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });

    const r = await messageLead(pool, lid, channel, { subject, text }, actorId(req));
    if (!r.ok) return res.status(422).json({ error: r.skipped && /^(Not set up|Missing|Switched off)/.test(r.error) ? `${channel} is not set up — ask an admin to set it up in Admin → Integrations (${r.error}).` : r.error });
    res.status(201).json({ success: true });
  } catch (e) {
    console.error("[sa-lead-activities] POST /send error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

/** One activity this person may change: { Sent } or null. */
async function changeable(pool, req, id) {
  const request = pool.request().input("id", sql.Int, id);
  const found = await request.query(`SELECT CASE WHEN ${SENT} THEN 1 ELSE 0 END AS Sent FROM dbo.SaLeadActivity a JOIN dbo.SaLead l ON l.Id = a.LeadId WHERE a.Id = @id AND ${seen(request, req)}`);
  return found.recordset[0] ?? null;
}
const NOT_THEIRS = { error: "This activity was not found among your team's leads: it may have been deleted, or it belongs to another team." };

// PUT /:id { Summary?, Outcome?, NextFollowupDate? } — corrects what was noted. Only what is sent changes.
router.put("/:id", requirePageRight("sa-lead-activities", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body ?? {};
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const found = await changeable(pool, req, id);
    if (!found) return res.status(403).json(NOT_THEIRS);
    if (found.Sent) return res.status(409).json({ error: "This message was sent to the customer, so it can't be corrected." });
    if (b.Summary !== undefined && !text(b.Summary)) return res.status(400).json({ error: "Write what was said first." });
    if (text(b.NextFollowupDate) && !day(b.NextFollowupDate)) return res.status(400).json({ error: "Choose a valid date for the next call." });
    const request = pool.request().input("id", sql.Int, id);
    const set = [];
    if (b.Summary !== undefined) { request.input("summary", sql.NVarChar(sql.MAX), text(b.Summary)); set.push("Summary = @summary"); }
    if (b.Outcome !== undefined) { request.input("outcome", sql.NVarChar(50), text(b.Outcome) || null); set.push("Outcome = @outcome"); }
    if (b.NextFollowupDate !== undefined) { request.input("followup", sql.Date, day(b.NextFollowupDate)); set.push("NextFollowupDate = @followup"); }
    if (set.length) await request.query(`UPDATE dbo.SaLeadActivity SET ${set.join(", ")} WHERE Id = @id`);
    res.json({ success: true });
  } catch (e) {
    console.error("[sa-lead-activities] PUT error:", e.message);
    res.status(500).json({ error: "Couldn't correct the note." });
  }
});

// DELETE /:id
router.delete("/:id", requirePageRight("sa-lead-activities", "delete"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    if (!(await changeable(pool, req, id))) return res.status(403).json(NOT_THEIRS);
    await pool.request().input("id", sql.Int, id).query("DELETE FROM dbo.SaLeadActivity WHERE Id = @id");
    res.json({ success: true });
  } catch (e) {
    console.error("[sa-lead-activities] DELETE error:", e.message);
    res.status(500).json({ error: "Couldn't delete the activity." });
  }
});

module.exports = router;
