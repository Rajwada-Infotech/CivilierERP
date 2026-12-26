const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { applyLeadScope, applyHelperScope, myLeadSql, actorId } = require("../services/saAccess");
const { CLOSED_LEAD_SQL, followupActivitySql, nextFollowupSql, openVisitSql } = require("../constants/saStatuses");
const { messagingStatus, PROVIDER_CHANNEL } = require("../services/messageProviders");
const { LEAD_CHANNELS, messageLead } = require("../services/saMessaging");

router.use(apiRateLimit);
router.use(authMiddleware);

const ACTIVITY_TYPES = ["Call","WhatsApp","Email","Meeting","Note","SMS","SiteVisit"];

// GET / — recent activities across all accessible leads (latest 200)
router.get("/", requirePageRight("sa-lead-activities", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const req0 = pool.request();
    const scope = applyLeadScope(req0, req, "l");
    const result = await req0.query(`
      SELECT TOP 200
        a.Id, a.LeadId, a.ActivityType, a.Direction, a.DurationSeconds,
        a.Outcome, a.Summary, a.NextFollowupDate, a.CreatedAt,
        u.name AS CreatedByName,
        l.LeadUid, l.CustomerName, l.Mobile, l.Status
      FROM dbo.SaLeadActivity a
      JOIN  dbo.SaLead l ON l.Id = a.LeadId
      LEFT JOIN dbo.Users u ON u.id = a.CreatedBy
      WHERE l.IsActive = 1 AND ${scope}
      ORDER BY a.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[sa-lead-activities] GET error:", e.message);
    res.status(500).json({ error: e.message });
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

// GET /pending-followups — open leads whose follow-up is due. ?all=1 adds the open leads nobody has set a next
// follow-up for (never contacted, or left without a date), so none can go quiet unseen; NextFollowupDate is null on
// those. Left out of them: New leads still waiting to be given out, the not interested, and those with a visit coming.
// ?mine=1 keeps to the leads this person works themself (My Day).
router.get("/pending-followups", requireAnyPageRight(["sa-lead-activities", "sa-leads"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const req0 = pool.request();
    const scope = applyLeadScope(req0, req, "l");
    const mine = req.query.mine === "1" ? `AND ${myLeadSql(req0, req)}` : "";
    const undated = req.query.all === "1" ? `OR (last.NextFollowupDate IS NULL
          AND (l.Status <> 'New' OR l.AssignedTeamLeadId IS NOT NULL OR l.AssignedSalespersonId IS NOT NULL)
          AND ISNULL(l.Classification, '') <> 'NotInterested'
          AND NOT EXISTS (SELECT 1 FROM dbo.SaSiteVisit v WHERE v.LeadId = l.Id AND ${openVisitSql("v.")} AND v.PreferredDate >= CAST(SYSDATETIME() AS DATE)))` : "";
    const result = await req0.query(`
      SELECT
        last.Id, l.Id AS LeadId, last.ActivityType, last.Summary, last.NextFollowupDate, last.CreatedAt,
        l.LeadUid, l.CustomerName, l.Mobile, l.Email, l.Status, l.Classification, l.LastActivityAt
      FROM dbo.SaLead l
      OUTER APPLY (
        SELECT TOP 1 a.Id, a.ActivityType, a.Summary, a.NextFollowupDate, a.CreatedAt
        FROM dbo.SaLeadActivity a
        WHERE a.LeadId = l.Id AND ${followupActivitySql("a.")}
        ORDER BY a.CreatedAt DESC
      ) last
      WHERE l.IsActive = 1
        AND l.Status NOT IN ${CLOSED_LEAD_SQL}
        AND (last.NextFollowupDate <= CAST(SYSDATETIME() AS DATE) ${undated})
        AND ${scope} ${mine}
      ORDER BY last.NextFollowupDate ASC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[sa-lead-activities] GET /pending-followups error:", e.message);
    res.status(500).json({ error: "Internal server error" });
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

      // Stamp LastActivityAt and advance New/Assigned -> Contacted on non-Note outreach
      await tx.request()
        .input("lid", sql.Int, lid)
        .input("type", sql.NVarChar(30), b.ActivityType)
        .query(`
          UPDATE dbo.SaLead
          SET LastActivityAt = SYSDATETIME(),
              Status = CASE WHEN @type <> 'Note' AND Status IN ('New', 'Assigned') THEN 'Contacted' ELSE Status END,
              UpdatedAt = SYSDATETIME()
          WHERE Id = @lid
        `);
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

// PUT /:id — edit activity summary/followup
router.put("/:id", requirePageRight("sa-lead-activities", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const scopeReq = pool.request();
    const scope = applyLeadScope(scopeReq, req, "l");
    const owned = await scopeReq.input("id", sql.Int, id)
      .query(`SELECT 1 AS ok FROM dbo.SaLeadActivity a JOIN dbo.SaLead l ON l.Id = a.LeadId WHERE a.Id = @id AND l.IsActive = 1 AND ${scope}`);
    if (!owned.recordset.length) return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });
    const hasFollowup = b.NextFollowupDate !== undefined;
    await pool.request()
      .input("id",         sql.Int,           id)
      .input("summary",    sql.NVarChar(sql.MAX), b.Summary?.trim() || null)
      .input("hasFollowup",sql.Bit,           hasFollowup ? 1 : 0)
      .input("followup",   sql.Date,          b.NextFollowupDate || null)
      .input("outcome",    sql.NVarChar(50),  b.Outcome || null)
      .query(`
        UPDATE dbo.SaLeadActivity
        SET Summary = ISNULL(@summary, Summary),
            NextFollowupDate = CASE WHEN @hasFollowup = 1 THEN @followup ELSE NextFollowupDate END,
            Outcome = ISNULL(@outcome, Outcome)
        WHERE Id = @id
      `);
    res.json({ success: true });
  } catch (e) {
    console.error("[sa-lead-activities] PUT error:", e.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /:id
router.delete("/:id", requirePageRight("sa-lead-activities", "delete"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const scopeReq = pool.request();
    const scope = applyLeadScope(scopeReq, req, "l");
    const owned = await scopeReq.input("id", sql.Int, id)
      .query(`SELECT 1 AS ok FROM dbo.SaLeadActivity a JOIN dbo.SaLead l ON l.Id = a.LeadId WHERE a.Id = @id AND l.IsActive = 1 AND ${scope}`);
    if (!owned.recordset.length) return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });
    await pool.request()
      .input("id", sql.Int, id)
      .query("DELETE FROM dbo.SaLeadActivity WHERE Id = @id");
    res.json({ success: true });
  } catch (e) {
    console.error("[sa-lead-activities] DELETE error:", e.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

module.exports = router;
