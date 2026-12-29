const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, hasAnyPageAction } = require("../middleware/requirePageRight");
const { applyLeadScope, applyWorkScope, applyHelperScope, actorId } = require("../services/saAccess");
const { projectPredicate } = require("../services/projectScope");
const { statusesThatCanMoveTo, openVisitSql, stageChangeSql, AFTER_CONTACT_SQL, VISIT_STATUSES, CLOSED_VISIT_STATUSES, CALLED_OFF_VISIT_STATUSES } = require("../constants/saStatuses");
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

const isOpen = (status) => !CLOSED_VISIT_STATUSES.includes(status || "Scheduled");

// The lead follows its visit: booked → Visit Scheduled, done → Visited, and when its last open visit is called off
// or the customer didn't come it goes back to Follow Up so someone calls again.
async function moveLeadWithVisit(pool, leadId, status, by) {
  const calledOff = CALLED_OFF_VISIT_STATUSES.includes(status);
  if (!calledOff) await advanceLead(pool, leadId, "VisitScheduled", by);
  if (status === "Completed") await advanceLead(pool, leadId, "Visited", by);
  if (calledOff) {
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

const TODAY = "CAST(SYSDATETIME() AS DATE)";
// Monday of this week: day 0 (1 January 1900) was a Monday.
const MONDAY = `DATEADD(DAY, -(DATEDIFF(DAY, 0, ${TODAY}) % 7), ${TODAY})`;
const OPEN = openVisitSql("v.");
// The figures above the list. Pressing one filters the list by the same condition, so they always agree.
const VISIT_FIGURES = {
  Today: `v.PreferredDate = ${TODAY} AND v.Status <> 'Cancelled'`,
  Overdue: `${OPEN} AND v.PreferredDate < ${TODAY}`,
  ToConfirm: `${OPEN} AND v.PreferredDate >= ${TODAY} AND v.Status <> 'Confirmed'`,
  Pickup: `${OPEN} AND v.PreferredDate >= ${TODAY} AND v.PickupRequired = 1`,
  Week: `v.PreferredDate >= ${MONDAY} AND v.PreferredDate < DATEADD(DAY, 7, ${MONDAY}) AND v.Status <> 'Cancelled'`,
  NoDate: `${OPEN} AND v.PreferredDate IS NULL`,
};
const VISIT_COUNTS = {
  ...VISIT_FIGURES,
  TodayLeft: `${OPEN} AND v.PreferredDate = ${TODAY}`,
  MonthCame: `v.Status = 'Completed' AND v.PreferredDate >= DATEADD(DAY, 1 - DAY(${TODAY}), ${TODAY}) AND v.PreferredDate <= ${TODAY}`,
  MonthNoShow: `v.Status = 'NoShow' AND v.PreferredDate >= DATEADD(DAY, 1 - DAY(${TODAY}), ${TODAY}) AND v.PreferredDate <= ${TODAY}`,
};
const VISIT_SELECT = `
      SELECT
        v.Id, v.LeadId, v.ProjectName, v.PreferredDate, v.PreferredTime,
        v.ExecutiveId, v.PickupRequired, v.CustomerNotes, v.Status,
        l.LeadUid, l.CustomerName, l.Mobile, l.Email, l.Status AS LeadStatus, l.Classification,
        l.BhkPreference, l.PropertyType, l.BudgetMin, l.BudgetMax,
        ex.name AS ExecutiveName, sp.name AS SalespersonName
      FROM dbo.SaSiteVisit v
      JOIN  dbo.SaLead l ON v.LeadId = l.Id
      LEFT JOIN dbo.Users ex ON v.ExecutiveId = ex.id
      LEFT JOIN dbo.Users sp ON l.AssignedSalespersonId = sp.id`;
const BY_TIME = "v.PreferredDate, ISNULL(NULLIF(v.PreferredTime, ''), '99'), v.Id";

// GET / — one page of the visits this person may see, with the figures and, for the week asked (`week`, its Monday), how
// many there are each day. `project` and `whose` (a person's id, or "none") narrow everything; `figure`, `status`, `from`,
// `to` and `q` only the list. `all=1` gives every matching visit (export).
router.get("/", requirePageRight("sa-site-visits", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const q = req.query;
    const text = (v) => (typeof v === "string" ? v.trim() : "");
    const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(text(v)) && !Number.isNaN(Date.parse(text(v))) ? text(v) : null);
    const own = (map, key) => (Object.prototype.hasOwnProperty.call(map, text(key)) ? map[text(key)] : null);
    // Every request needs its own inputs.
    const mine = (request) => {
      const conds = ["v.IsActive = 1", "l.IsActive = 1", applyWorkScope(request, req, "v.ExecutiveId")];
      if (text(q.project)) { request.input("project", sql.NVarChar(200), text(q.project)); conds.push("v.ProjectName = @project"); }
      const whose = parseId(q.whose);
      if (text(q.whose) === "none") conds.push("v.ExecutiveId IS NULL");
      // A visit nobody was assigned to show is the lead's salesperson's, as in My Day.
      else if (whose !== null) { request.input("whose", sql.Int, whose); conds.push("(v.ExecutiveId = @whose OR (v.ExecutiveId IS NULL AND l.AssignedSalespersonId = @whose))"); }
      return conds;
    };
    const FROM = "FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId";
    const listed = (request) => {
      const conds = mine(request);
      if (text(q.q)) { request.input("q", sql.NVarChar(200), text(q.q)); conds.push("CHARINDEX(@q, CONCAT_WS(' ', l.CustomerName, l.Mobile, l.AltMobile, l.LeadUid)) > 0"); }
      if (VISIT_STATUSES.includes(text(q.status))) { request.input("status", sql.NVarChar(20), text(q.status)); conds.push("v.Status = @status"); }
      if (day(q.from)) { request.input("from", sql.Date, day(q.from)); conds.push("v.PreferredDate >= @from"); }
      if (day(q.to)) { request.input("to", sql.Date, day(q.to)); conds.push("v.PreferredDate <= @to"); }
      if (own(VISIT_FIGURES, q.figure)) conds.push(`(${own(VISIT_FIGURES, q.figure)})`);
      return conds.join(" AND ");
    };
    const all = q.all === "1";
    const pageSize = Math.min(Math.max(parseInt(q.pageSize) || 25, 1), 200);
    const page = Math.max(parseInt(q.page) || 1, 1);
    const rowsReq = pool.request();
    const countReq = pool.request();
    const sumReq = pool.request();
    const nextReq = pool.request();
    const weekReq = pool.request();
    const week = day(q.week);
    const [rows, count, sums, next, days] = await Promise.all([
      rowsReq.query(`${VISIT_SELECT}
      WHERE ${listed(rowsReq)}
      ORDER BY ${text(q.sort) === "newest" ? "v.PreferredDate DESC, v.PreferredTime DESC, v.Id DESC" : BY_TIME}
      ${all ? "" : `OFFSET ${(page - 1) * pageSize} ROWS FETCH NEXT ${pageSize} ROWS ONLY`}`),
      all ? null : countReq.query(`SELECT COUNT(*) AS Total ${FROM} WHERE ${listed(countReq)}`),
      all ? null : sumReq.query(`SELECT ${Object.entries(VISIT_COUNTS).map(([k, cond]) => `ISNULL(SUM(CASE WHEN ${cond} THEN 1 ELSE 0 END), 0) AS ${k}`).join(", ")} ${FROM} WHERE ${mine(sumReq).join(" AND ")}`),
      all ? null : nextReq.query(`SELECT TOP 1 l.CustomerName, v.PreferredTime, v.ProjectName ${FROM}
        WHERE ${mine(nextReq).join(" AND ")} AND ${VISIT_COUNTS.TodayLeft} AND v.PreferredTime >= CONVERT(CHAR(5), SYSDATETIME(), 108) ORDER BY v.PreferredTime, v.Id`),
      all || !week ? null : weekReq.input("week", sql.Date, week).query(`SELECT v.PreferredDate AS Day, COUNT(*) AS Visits ${FROM}
        WHERE ${mine(weekReq).join(" AND ")} AND v.Status <> 'Cancelled' AND v.PreferredDate >= @week AND v.PreferredDate < DATEADD(DAY, 7, @week) GROUP BY v.PreferredDate`),
    ]);
    if (all) return res.json({ rows: rows.recordset });
    res.json({
      rows: rows.recordset, total: count.recordset[0]?.Total ?? 0, figures: sums.recordset[0], next: next.recordset[0] ?? null,
      days: Object.fromEntries((days?.recordset ?? []).map((d) => [new Date(d.Day).toISOString().slice(0, 10), d.Visits])),
    });
  } catch (e) {
    console.error("[sa-site-visits] GET error:", e.message);
    res.status(500).json({ error: "Couldn't load the site visits." });
  }
});

// GET /projects — the projects a visit can be to, and the names used on this person's visits so far (the filter).
router.get("/projects", requirePageRight("sa-site-visits", "view"), async (req, res) => {
  try {
    const usedReq = getPool().request();
    const scope = applyWorkScope(usedReq, req, "v.ExecutiveId");
    const [projects, used] = await Promise.all([
      getPool().request().query(`SELECT p.name AS Name FROM dbo.enterprise p WHERE p.business_type = 'P' AND ISNULL(p.discontinue, 0) = 0${projectPredicate(req.projectScope, "p.id")} ORDER BY p.name`),
      usedReq.query(`SELECT DISTINCT v.ProjectName AS Name FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId WHERE v.IsActive = 1 AND l.IsActive = 1 AND v.ProjectName <> '' AND ${scope} ORDER BY v.ProjectName`),
    ]);
    res.json({ projects: [...new Set(projects.recordset.map((p) => p.Name))], used: used.recordset.map((p) => p.Name) });
  } catch (e) {
    console.error("[sa-site-visits] GET /projects error:", e.message);
    res.status(500).json({ error: "Couldn't load the projects." });
  }
});

// The visit, if this person may work on it.
async function openVisit(pool, req, id) {
  const r = pool.request().input("id", sql.Int, id);
  const scope = applyWorkScope(r, req, "v.ExecutiveId");
  return (await r.query(`${VISIT_SELECT} WHERE v.Id = @id AND v.IsActive = 1 AND l.IsActive = 1 AND ${scope}`)).recordset[0];
}
const NOT_YOURS = "This visit was not found among your visits: it may have been removed, or it belongs to another team.";

// GET /:id — one visit, with who else decides and the units shown that day.
router.get("/:id", requirePageRight("sa-site-visits", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const visit = await openVisit(pool, req, id);
    if (!visit) return res.status(404).json({ error: NOT_YOURS });
    const q = (text) => pool.request().input("lid", sql.Int, visit.LeadId).input("d", sql.Date, visit.PreferredDate).query(text).then((r) => r.recordset);
    const [people, units] = await Promise.all([
      q("SELECT Id, Name, Relation, Mobile, VisitedOn FROM dbo.SaLeadPerson WHERE LeadId = @lid AND IsActive = 1 ORDER BY Id"),
      q(`SELECT s.Id, s.UnitId, s.ShownOn, s.Reaction, s.OfferedPrice, s.Remarks, u.UnitName, u.FloorNo, u.UnitType, u.AreaSqFt, blk.BlockName, pr.name AS ProjectName
         FROM dbo.SaLeadUnit s JOIN dbo.UnitMaster u ON u.Id = s.UnitId LEFT JOIN dbo.BlockMaster blk ON blk.Id = u.BlockId LEFT JOIN dbo.enterprise pr ON pr.id = u.ProjectId
         WHERE s.LeadId = @lid AND s.IsActive = 1 AND s.ShownOn = ISNULL(@d, ${TODAY}) ORDER BY s.Id`),
    ]);
    res.json({ ...visit, people, units });
  } catch (e) {
    console.error("[sa-site-visits] GET /:id error:", e.message);
    res.status(500).json({ error: "Couldn't load the visit." });
  }
});

// PUT /:id/result — how the visit went, in one save: whether the customer came, who came with them, what they said, how
// interested they are and the next call. Didn't come: the lead goes back to Follow Up, to be called tomorrow unless a
// date is given.
router.put("/:id/result", requirePageRight("sa-site-visits", "edit"), async (req, res) => {
  const b = req.body ?? {};
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  if (typeof b.Came !== "boolean") return res.status(400).json({ error: "Choose whether the customer came" });
  if (b.NextFollowupDate && Number.isNaN(Date.parse(b.NextFollowupDate))) return res.status(400).json({ error: "Choose a valid date" });
  const by = actorId(req);
  let tx;
  try {
    const pool = getPool();
    if (b.Classification && !(await hasAnyPageAction(req, "sa-inquiry", ["create"])) && !(await hasAnyPageAction(req, "sa-leads", ["edit"])))
      return res.status(403).json({ error: "You can't change how interested this customer is." });
    const visit = await openVisit(pool, req, id);
    if (!visit) return res.status(404).json({ error: NOT_YOURS });

    const status = b.Came ? "Completed" : "NoShow";
    const outcome = b.Came ? "Visited" : "Didn't come";
    const said = String(b.Remarks ?? "").trim();
    const people = b.Came && Array.isArray(b.People) ? b.People.map(parseId).filter((n) => n !== null) : [];
    const begun = pool.transaction();
    await begun.begin();
    tx = begun;
    // Two people closing the same visit: the second is told, and nothing is saved twice.
    const closed = await tx.request().input("id", sql.Int, id).input("st", sql.NVarChar(20), status).input("ub", sql.Int, by)
      .query(`UPDATE dbo.SaSiteVisit SET Status = @st, UpdatedBy = @ub, UpdatedAt = SYSDATETIME() WHERE Id = @id AND ${openVisitSql()}`);
    if (!closed.rowsAffected[0]) {
      await tx.rollback(); tx = null;
      return res.status(409).json({ error: "The result of this visit is already saved. Refresh the page." });
    }
    await moveLeadWithVisit(tx, visit.LeadId, status, by);
    await tx.request()
      .input("lid", sql.Int, visit.LeadId)
      .input("type", sql.NVarChar(30), "SiteVisit")
      .input("out", sql.NVarChar(100), outcome)
      .input("sum", sql.NVarChar(sql.MAX), said ? `${outcome} — ${said}` : outcome)
      .input("nfd", sql.Date, b.NextFollowupDate || null)
      .input("came", sql.Bit, b.Came ? 1 : 0)
      .input("cl", sql.NVarChar(30), b.Classification || null)
      .input("cb", sql.Int, by)
      .input("people", sql.NVarChar(sql.MAX), JSON.stringify(people))
      .input("on", sql.Date, visit.PreferredDate || null)
      .query(`
        IF @came = 0 AND @nfd IS NULL SET @nfd = DATEADD(DAY, 1, ${TODAY});
        INSERT INTO dbo.SaLeadActivity (LeadId, ActivityType, Direction, Outcome, Summary, NextFollowupDate, CreatedBy)
        VALUES (@lid, @type, 'Outbound', @out, @sum, @nfd, @cb);
        SET @on = CASE WHEN @on IS NULL OR @on > ${TODAY} THEN ${TODAY} ELSE @on END;
        INSERT INTO dbo.SaLeadAudit (LeadId, Field, OldValue, NewValue, ChangedBy)
        SELECT p.LeadId, 'WhoDecides', LEFT(p.Name, 500), LEFT(CONCAT(p.Name, N' · visited'), 500), @cb FROM dbo.SaLeadPerson p
        WHERE p.LeadId = @lid AND p.IsActive = 1 AND p.VisitedOn IS NULL AND p.Id IN (SELECT CAST(value AS INT) FROM OPENJSON(@people));
        UPDATE dbo.SaLeadPerson SET VisitedOn = @on, UpdatedBy = @cb, UpdatedAt = SYSDATETIME()
        WHERE LeadId = @lid AND IsActive = 1 AND Id IN (SELECT CAST(value AS INT) FROM OPENJSON(@people));
        ${AFTER_CONTACT_SQL}`);
    await tx.commit(); tx = null;
    res.json({ success: true });
  } catch (e) {
    if (tx) await tx.rollback().catch(() => {});
    console.error("[sa-site-visits] PUT /:id/result error:", e.message);
    res.status(500).json({ error: "Couldn't save the visit." });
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
            AND ${openVisitSql()}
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

    if (b.Status && !VISIT_STATUSES.includes(b.Status))
      return res.status(400).json({ error: `Invalid Status. Must be one of: ${VISIT_STATUSES.join(", ")}` });

    const dateError = await visitDateError(pool, b, prev);
    if (dateError) return res.status(400).json({ error: dateError });

    if (b.ExecutiveId && b.PreferredDate && b.PreferredTime && isOpen(b.Status)) {
      const clash = await pool.request()
        .input("id", sql.Int, id)
        .input("eid", sql.Int, parseInt(b.ExecutiveId, 10))
        .input("pd", sql.Date, b.PreferredDate)
        .input("pt", sql.NVarChar(20), b.PreferredTime)
        .query(`
          SELECT TOP 1 Id FROM dbo.SaSiteVisit
          WHERE Id <> @id AND ExecutiveId = @eid AND PreferredDate = @pd AND PreferredTime = @pt
            AND ${openVisitSql()}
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
