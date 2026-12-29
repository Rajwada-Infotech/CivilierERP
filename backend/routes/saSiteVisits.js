const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { applyLeadScope, applyWorkScope, applyHelperScope, actorId } = require("../services/saAccess");
const { statusesThatCanMoveTo, openVisitSql, stageChangeSql } = require("../constants/saStatuses");
const { confirmSiteVisit } = require("../services/saMessaging");

// Move a lead to `to` only if STATUS_TRANSITIONS allows it from its current
// status. The check is in the UPDATE's WHERE, so it's atomic. Returns true
// when the lead actually moved.
async function advanceLead(pool, leadId, to, by) {
  const from = statusesThatCanMoveTo(to);
  const r = pool.request().input("lid", sql.Int, leadId).input("to", sql.NVarChar(30), to);
  from.forEach((f, i) => r.input(`f${i}`, sql.NVarChar(30), f));
  const allowed = `(${from.map((_, i) => `@f${i}`).join(", ")})`;
  const result = await r.input("by", sql.Int, by).query(`${stageChangeSql("@to", "@by", `l.Status IN ${allowed}`)}
    UPDATE dbo.SaLead SET Status = @to, UpdatedAt = SYSDATETIME()
    WHERE Id = @lid AND Status IN ${allowed}
  `);
  return result.rowsAffected.at(-1) > 0;
}

const isOpen = (status) => !["Completed", "Cancelled"].includes(status || "Scheduled");

// The lead follows its visit: booked → Visit Scheduled, done → Visited, and when its last open visit is called off
// it goes back to Follow Up so someone calls again.
async function moveLeadWithVisit(pool, leadId, status, by) {
  if (status !== "Cancelled") await advanceLead(pool, leadId, "VisitScheduled", by);
  if (status === "Completed") await advanceLead(pool, leadId, "Visited", by);
  if (status === "Cancelled") {
    const noneLeft = `Status = 'VisitScheduled' AND NOT EXISTS (SELECT 1 FROM dbo.SaSiteVisit v WHERE v.LeadId = @lid AND ${openVisitSql("v.")})`;
    await pool.request().input("lid", sql.Int, leadId).input("by", sql.Int, by).query(`${stageChangeSql("'FollowUp'", "@by", `l.${noneLeft}`)}
      UPDATE dbo.SaLead SET Status = 'FollowUp', UpdatedAt = SYSDATETIME() WHERE Id = @lid AND ${noneLeft}
    `);
  }
}

// A visit still to happen needs a date that hasn't passed. An old visit whose date isn't being changed is left alone.
async function visitDateError(pool, visit, before) {
  if (!isOpen(visit.Status)) return null;
  const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");
  if (before && day(before.PreferredDate) === day(visit.PreferredDate)) return null;
  if (!visit.PreferredDate) return "Choose the visit date";
  const past = await pool.request().input("pd", sql.Date, visit.PreferredDate)
    .query("SELECT CASE WHEN @pd < CAST(SYSDATETIME() AS DATE) THEN 1 ELSE 0 END AS Past");
  return past.recordset[0]?.Past ? "The visit date has already passed" : null;
}

router.use(authMiddleware);

// GET / — all site visits (row-level scoped via the joined lead)
router.get("/", requirePageRight("sa-site-visits", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const req0 = pool.request();
    const scope0 = applyWorkScope(req0, req, "v.ExecutiveId");
    const r = await req0.query(`
      SELECT
        v.Id, v.LeadId, v.ProjectName, v.PreferredDate, v.PreferredTime,
        v.ExecutiveId, v.PickupRequired, v.CustomerNotes, v.Status,
        v.CreatedAt, v.UpdatedAt,
        l.LeadUid, l.CustomerName, l.Mobile, l.Status AS LeadStatus, l.Classification,
        ex.name AS ExecutiveName
      FROM dbo.SaSiteVisit v
      JOIN  dbo.SaLead l ON v.LeadId = l.Id
      LEFT JOIN dbo.Users ex ON v.ExecutiveId = ex.id
      WHERE v.IsActive = 1 AND l.IsActive = 1 AND ${scope0}
      ORDER BY v.PreferredDate ASC, v.CreatedAt DESC
    `);
    res.json(r.recordset);
  } catch (e) {
    console.error("[sa-site-visits] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST / — schedule a new site visit
router.post("/", requirePageRight("sa-site-visits", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    const lid = parseId(b.LeadId);
    if (lid === null) return res.status(400).json({ error: "Valid LeadId required" });

    const scopeReq = pool.request();
    const scope = applyHelperScope(scopeReq, req);
    const owned = await scopeReq.input("lid", sql.Int, lid)
      .query(`SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @lid AND l.IsActive = 1 AND ${scope}`);
    if (!owned.recordset.length) return res.status(403).json({ error: "This lead was not found among your team's leads: it may have been deleted, or it belongs to another team." });

    const dateError = await visitDateError(pool, b);
    if (dateError) return res.status(400).json({ error: dateError });

    // No conflict check existed at all — two different leads could be
    // scheduled to the same executive at the same date+time with nothing
    // to catch it.
    if (b.ExecutiveId && b.PreferredDate && b.PreferredTime) {
      const clash = await pool.request()
        .input("eid", sql.Int, parseInt(b.ExecutiveId))
        .input("pd", sql.Date, b.PreferredDate)
        .input("pt", sql.NVarChar(20), b.PreferredTime)
        .query(`
          SELECT TOP 1 Id FROM dbo.SaSiteVisit
          WHERE ExecutiveId = @eid AND PreferredDate = @pd AND PreferredTime = @pt
            AND IsActive = 1 AND Status NOT IN ('Cancelled', 'Completed')
        `);
      if (clash.recordset.length) {
        return res.status(409).json({ error: "This executive already has a site visit booked for that date and time." });
      }
    }

    const visit = await pool.request()
      .input("lid", sql.Int, parseInt(b.LeadId))
      .input("pn", sql.NVarChar(200), b.ProjectName || null)
      .input("pd", sql.Date, b.PreferredDate || null)
      .input("pt", sql.NVarChar(20), b.PreferredTime || null)
      .input("eid", sql.Int, b.ExecutiveId || null)
      .input("pu", sql.Bit, b.PickupRequired ? 1 : 0)
      .input("cn", sql.NVarChar(sql.MAX), b.CustomerNotes || null)
      .input("st", sql.NVarChar(20), b.Status || "Scheduled")
      .input("cb", sql.Int, actorId(req))
      .query(`
        INSERT INTO dbo.SaSiteVisit
          (LeadId, ProjectName, PreferredDate, PreferredTime, ExecutiveId,
           PickupRequired, CustomerNotes, Status, IsActive, CreatedBy, CreatedAt)
        OUTPUT INSERTED.LeadId, INSERTED.ProjectName, INSERTED.PreferredDate, INSERTED.PreferredTime, INSERTED.PickupRequired, INSERTED.Status
        VALUES
          (@lid, @pn, @pd, @pt, @eid, @pu, @cn, @st, 1, @cb, SYSDATETIME());
      `);
    await moveLeadWithVisit(pool, lid, b.Status || "Scheduled", actorId(req));

    res.status(201).json({ success: true });
    const booked = visit.recordset[0];
    if (booked.Status === "Scheduled") confirmSiteVisit(pool, booked, actorId(req));
  } catch (e) {
    console.error("[sa-site-visits] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id — update a site visit; moves the lead to Visited when Completed
router.put("/:id", requirePageRight("sa-site-visits", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });

    // GET / scopes by applyLeadScope so a sales_person/team_lead only ever
    // sees their own leads' visits — PUT/DELETE never checked that, letting
    // anyone with the edit/delete page right mark or remove another
    // salesperson's visit (including triggering the Completed lead move
    // below) by id alone.
    const scopeReq = pool.request();
    const scope = applyWorkScope(scopeReq, req, "v.ExecutiveId");
    const owned = await scopeReq.input("id", sql.Int, id)
      .query(`SELECT 1 AS ok FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId WHERE v.Id = @id AND v.IsActive = 1 AND l.IsActive = 1 AND ${scope}`);
    if (!owned.recordset.length) return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });

    // Read the visit before saving: what isn't sent is kept, and a re-save of an already-Completed
    // visit (e.g. fixing a note) doesn't move the lead again.
    const before = await pool.request().input("id", sql.Int, id).query(`
      SELECT LeadId, ProjectName, PreferredDate, PreferredTime, ExecutiveId, PickupRequired, CustomerNotes, Status
      FROM dbo.SaSiteVisit WHERE Id = @id`);
    const prev = before.recordset[0];
    const b = { ...prev, ...req.body };

    const VALID_VISIT_STATUSES = ["Scheduled", "Confirmed", "Rescheduled", "Completed", "Cancelled"];
    if (b.Status && !VALID_VISIT_STATUSES.includes(b.Status))
      return res.status(400).json({ error: `Invalid Status. Must be one of: ${VALID_VISIT_STATUSES.join(", ")}` });

    const dateError = await visitDateError(pool, b, prev);
    if (dateError) return res.status(400).json({ error: dateError });

    if (b.ExecutiveId && b.PreferredDate && b.PreferredTime && !["Cancelled", "Completed"].includes(b.Status || "Scheduled")) {
      const clash = await pool.request()
        .input("id", sql.Int, id)
        .input("eid", sql.Int, parseInt(b.ExecutiveId, 10))
        .input("pd", sql.Date, b.PreferredDate)
        .input("pt", sql.NVarChar(20), b.PreferredTime)
        .query(`
          SELECT TOP 1 Id FROM dbo.SaSiteVisit
          WHERE Id <> @id AND ExecutiveId = @eid AND PreferredDate = @pd AND PreferredTime = @pt
            AND IsActive = 1 AND Status NOT IN ('Cancelled', 'Completed')
        `);
      if (clash.recordset.length) {
        return res.status(409).json({ error: "This executive already has a site visit booked for that date and time." });
      }
    }

    await pool.request()
      .input("id", sql.Int, id)
      .input("pn", sql.NVarChar(200), b.ProjectName || null)
      .input("pd", sql.Date, b.PreferredDate || null)
      .input("pt", sql.NVarChar(20), b.PreferredTime || null)
      .input("eid", sql.Int, b.ExecutiveId || null)
      .input("pu", sql.Bit, b.PickupRequired ? 1 : 0)
      .input("cn", sql.NVarChar(sql.MAX), b.CustomerNotes || null)
      .input("st", sql.NVarChar(20), b.Status || "Scheduled")
      .input("ub", sql.Int, actorId(req))
      .query(`
        UPDATE dbo.SaSiteVisit SET
          ProjectName = @pn, PreferredDate = @pd, PreferredTime = @pt,
          ExecutiveId = @eid, PickupRequired = @pu, CustomerNotes = @cn,
          Status = @st, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);

    // Forward only: a Booking or Lost lead is left as it is.
    if (b.Status !== prev.Status && (!isOpen(b.Status) || !isOpen(prev.Status))) await moveLeadWithVisit(pool, prev.LeadId, b.Status, actorId(req));

    res.json({ success: true });
  } catch (e) {
    console.error("[sa-site-visits] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /:id — soft delete
router.delete("/:id", requirePageRight("sa-site-visits", "delete"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const scopeReq = pool.request();
    const scope = applyLeadScope(scopeReq, req, "l");
    const owned = await scopeReq.input("id", sql.Int, id)
      .query(`SELECT v.LeadId FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId WHERE v.Id = @id AND v.IsActive = 1 AND l.IsActive = 1 AND ${scope}`);
    if (!owned.recordset.length) return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });
    await pool.request()
      .input("id", sql.Int, id)
      .query("UPDATE dbo.SaSiteVisit SET IsActive = 0, UpdatedAt = SYSDATETIME() WHERE Id = @id");
    await moveLeadWithVisit(pool, owned.recordset[0].LeadId, "Cancelled", actorId(req));
    res.json({ success: true });
  } catch (e) {
    console.error("[sa-site-visits] DELETE error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
