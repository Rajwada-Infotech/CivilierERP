const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { parseId } = require("../middleware/validateRequest");
const { INDIA_TODAY_SQL, dayStartSql, utcAtSql, distributableStatus, stageChangeSql, CLOSED_LEAD_SQL, LATEST_FOLLOWUP_SQL, TALKED_SQL } = require("../constants/saStatuses");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { applyLeadScope, actorId, isSaAdmin, salesPeople, inIds } = require("../services/saAccess");
const { alertAssignedMany } = require("../services/saMessaging");
router.use(authMiddleware);

const TODAY = INDIA_TODAY_SQL;
const text = (v) => (typeof v === "string" ? v.trim() : "");
const levelOf = (v) => (Number(v) === 2 ? 2 : 1);
const paged = (q) => {
  const size = Math.min(Math.max(parseInt(q.pageSize) || 25, 1), 200);
  return `OFFSET ${(Math.max(parseInt(q.page) || 1, 1) - 1) * size} ROWS FETCH NEXT ${size} ROWS ONLY`;
};
const SEARCH = "CHARINDEX(@q, CONCAT_WS(' ', l.CustomerName, l.Mobile, l.AltMobile, l.LeadUid)) > 0";
// Waiting to be given out: New leads to a team lead (level 1), a team lead's to a salesperson (level 2).
const WAITING = {
  1: "l.Status = 'New'",
  2: "l.Status = 'Assigned' AND l.AssignedTeamLeadId IS NOT NULL AND l.AssignedSalespersonId IS NULL",
};
// How long it has waited at this level: since it came, or since the team lead got it.
const WAITING_SINCE = {
  1: "l.CreatedAt",
  2: "ISNULL((SELECT MAX(wd.DistributedAt) FROM dbo.SaLeadDistribution wd WHERE wd.LeadId = l.Id AND wd.Level = 1), l.CreatedAt)",
};

// GET / — one page of what was given out, newest first, and what came of it: called since, or passed on to a salesperson.
router.get("/", requirePageRight("sa-lead-distribution", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const where = (r) => {
      const conds = [applyLeadScope(r, req, "l")];
      if (text(req.query.q)) { r.input("q", sql.NVarChar(200), text(req.query.q)); conds.push(SEARCH); }
      const to = parseId(req.query.to);
      if (to !== null) { r.input("to", sql.Int, to); conds.push("d.ToUserId = @to"); }
      return conds.join(" AND ");
    };
    const [rowsReq, countReq] = [pool.request(), pool.request()];
    const FROM = "FROM dbo.SaLeadDistribution d JOIN dbo.SaLead l ON d.LeadId = l.Id";
    const [rows, count] = await Promise.all([
      rowsReq.query(`
        SELECT d.Id, d.LeadId, d.ToUserId, d.Level, d.Method, ${utcAtSql("d.DistributedAt")} AS DistributedAt, l.LeadUid, l.CustomerName, tu.name AS ToUserName, bu.name AS ByName,
          sp.name AS SalespersonName, CASE WHEN l.AssignedSalespersonId = d.ToUserId OR (d.Level = 1 AND l.AssignedTeamLeadId = d.ToUserId) THEN 1 ELSE 0 END AS StillTheirs,
          (SELECT MIN(a.CreatedAt) FROM dbo.SaLeadActivity a WHERE a.LeadId = d.LeadId AND a.${TALKED_SQL} AND a.CreatedAt >= d.DistributedAt) AS CalledAt
        ${FROM}
        LEFT JOIN dbo.Users tu ON d.ToUserId = tu.id
        LEFT JOIN dbo.Users bu ON d.DistributedBy = bu.id
        LEFT JOIN dbo.Users sp ON l.AssignedSalespersonId = sp.id
        WHERE ${where(rowsReq)} ORDER BY d.DistributedAt DESC, d.Id DESC ${paged(req.query)}`),
      countReq.query(`SELECT COUNT(*) AS Total ${FROM} WHERE ${where(countReq)}`),
    ]);
    res.json({ rows: rows.recordset, total: count.recordset[0]?.Total ?? 0 });
  } catch (e) {
    console.error("[sa-lead-distribution] GET error:", e.message);
    res.status(500).json({ error: "Couldn't load the distribution history." });
  }
});

// GET /pending — one page of the leads waiting at a level, longest first, with the figures of both levels. `team` narrows
// level 2 to one team lead, `ids=1` gives every matching lead's id and team lead (to tick them all).
router.get("/pending", requirePageRight("sa-lead-distribution", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const level = levelOf(req.query.level);
    const where = (r) => {
      const conds = ["l.IsActive = 1", applyLeadScope(r, req, "l"), WAITING[level]];
      if (text(req.query.q)) { r.input("q", sql.NVarChar(200), text(req.query.q)); conds.push(SEARCH); }
      for (const [key, column] of [["campaign", "l.CampaignId"], ...(level === 2 ? [["team", "l.AssignedTeamLeadId"]] : [])]) {
        const id = parseId(req.query[key]);
        if (id !== null) { r.input(key, sql.Int, id); conds.push(`${column} = @${key}`); }
      }
      if (req.query.overDay === "1") conds.push(`${WAITING_SINCE[level]} < DATEADD(DAY, -1, SYSDATETIME())`);
      return conds.join(" AND ");
    };
    const rowsReq = pool.request();
    const order = `ORDER BY ${WAITING_SINCE[level]}, l.Id`;
    if (req.query.ids === "1") return res.json({ leads: (await rowsReq.query(`SELECT TOP 2000 l.Id, l.AssignedTeamLeadId FROM dbo.SaLead l WHERE ${where(rowsReq)} ${order}`)).recordset });
    const [countReq, sumReq, todayReq] = [pool.request(), pool.request(), pool.request()];
    const [rows, count, sums, today] = await Promise.all([
      rowsReq.query(`
        SELECT l.Id, l.LeadUid, l.CustomerName, l.Mobile, l.Classification, l.BudgetMin, l.BudgetMax, l.BhkPreference, l.PropertyType, l.PreferredLocation, l.SourceType,
          l.CreatedAt, ${utcAtSql(WAITING_SINCE[level])} AS WaitingSince, l.AssignedTeamLeadId, tl.name AS TeamLeadName, p.Name AS PlatformName, c.Name AS CampaignName
        FROM dbo.SaLead l
        LEFT JOIN dbo.SaSocialMediaPlatform p ON l.PlatformId = p.Id
        LEFT JOIN dbo.SaCampaign c ON l.CampaignId = c.Id
        LEFT JOIN dbo.Users tl ON tl.id = l.AssignedTeamLeadId
        WHERE ${where(rowsReq)} ${order} ${paged(req.query)}`),
      countReq.query(`SELECT COUNT(*) AS Total FROM dbo.SaLead l WHERE ${where(countReq)}`),
      sumReq.query(`
        SELECT x.Level, COUNT(*) AS Leads, SUM(CASE WHEN x.Since < DATEADD(DAY, -1, SYSDATETIME()) THEN 1 ELSE 0 END) AS OverDay, ${utcAtSql("MIN(x.Since)")} AS Oldest
        FROM (SELECT CASE WHEN ${WAITING[1]} THEN 1 ELSE 2 END AS Level, CASE WHEN ${WAITING[1]} THEN ${WAITING_SINCE[1]} ELSE ${WAITING_SINCE[2]} END AS Since
          FROM dbo.SaLead l WHERE l.IsActive = 1 AND ${applyLeadScope(sumReq, req, "l")} AND ((${WAITING[1]}) OR (${WAITING[2]}))) x
        GROUP BY x.Level`),
      todayReq.query(`SELECT COUNT(DISTINCT d.LeadId) AS Leads FROM dbo.SaLeadDistribution d JOIN dbo.SaLead l ON l.Id = d.LeadId WHERE d.DistributedAt >= ${dayStartSql(TODAY)} AND ${applyLeadScope(todayReq, req, "l")}`),
    ]);
    const at = (n) => sums.recordset.find((x) => x.Level === n) ?? { Leads: 0, OverDay: 0, Oldest: null };
    res.json({ rows: rows.recordset, total: count.recordset[0]?.Total ?? 0, levels: { 1: at(1), 2: at(2) }, givenToday: today.recordset[0]?.Leads ?? 0 });
  } catch (e) {
    console.error("[sa-lead-distribution] GET /pending error:", e.message);
    res.status(500).json({ error: "Couldn't load the waiting leads." });
  }
});

// GET /room — who can be given leads at a level and how busy each is: open leads (a team lead's whole team), given today,
// calls overdue. Only for information: nobody is held back by it. A team lead sees their own team.
router.get("/room", requirePageRight("sa-lead-distribution", "view"), async (req, res) => {
  try {
    const level = levelOf(req.query.level);
    const sales = await salesPeople(getPool());
    const r = getPool().request().input("lvl", sql.Int, level).input("sales", sql.NVarChar(sql.MAX), level === 1 ? sales.leads : sales.people);
    let mine = "";
    if (!isSaAdmin(req)) { r.input("me", sql.Int, actorId(req)); mine = level === 1 ? "AND u.id = @me" : "AND m.TeamLeadUserId = @me"; }
    const owner = level === 1 ? "l.AssignedTeamLeadId" : "l.AssignedSalespersonId";
    const people = await r.query(`
      WITH work AS (
        SELECT ${owner} AS Id, COUNT(*) AS OpenLeads, SUM(CASE WHEN last.NextFollowupDate < ${TODAY} THEN 1 ELSE 0 END) AS Overdue
        FROM dbo.SaLead l ${LATEST_FOLLOWUP_SQL}
        WHERE l.IsActive = 1 AND l.Status NOT IN ${CLOSED_LEAD_SQL} AND ${owner} IS NOT NULL GROUP BY ${owner}
      )
      SELECT u.id AS Id, u.name AS Name, u.email AS Email, m.TeamLeadUserId AS TeamLeadId, tl.name AS TeamLeadName,
        ISNULL(w.OpenLeads, 0) AS OpenLeads, ISNULL(w.Overdue, 0) AS Overdue,
        (SELECT COUNT(*) FROM dbo.SaLeadDistribution d WHERE d.ToUserId = u.id AND d.Level = @lvl AND d.DistributedAt >= ${dayStartSql(TODAY)}) AS Today
      FROM dbo.Users u
      OUTER APPLY (SELECT TOP 1 t.TeamLeadUserId FROM dbo.SaSalesTeam t WHERE t.MemberUserId = u.id AND t.IsActive = 1) m
      LEFT JOIN dbo.Users tl ON tl.id = m.TeamLeadUserId
      LEFT JOIN work w ON w.Id = u.id
      WHERE ${inIds("u.id", "sales")} ${mine}
      ORDER BY ISNULL(w.OpenLeads, 0), u.name, u.id`);
    res.json(people.recordset);
  } catch (e) {
    console.error("[sa-lead-distribution] GET /room error:", e.message);
    res.status(500).json({ error: "Couldn't load who has room." });
  }
});

// POST /distribute — manually distribute a set of leads
router.post("/distribute", requirePageRight("sa-lead-distribution", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const { leadIds, assignments, method } = req.body;
    const level = levelOf(req.body.level);
    const distributedBy = actorId(req);

    if (!Array.isArray(leadIds) || !Array.isArray(assignments) || !leadIds.length || !assignments.length) {
      return res.status(400).json({ error: "leadIds and assignments required" });
    }

    const tx = pool.transaction();
    await tx.begin();
    try {
      const assignedCol = level === 1 ? "AssignedTeamLeadId" : "AssignedSalespersonId";
      // The lead follows the person: given to a salesperson, it goes to that person's team lead too. A team lead gives out
      // only inside their own team.
      const team = level === 2 && isSaAdmin(req) ? ", AssignedTeamLeadId = ISNULL((SELECT TOP 1 TeamLeadUserId FROM dbo.SaSalesTeam WHERE MemberUserId = @tuid AND IsActive = 1), AssignedTeamLeadId)" : "";
      let distributed = 0, skipped = 0;
      const assigned = [];
      for (const asgn of assignments) {
        const { userId, leadIdList } = asgn;
        for (const lid of leadIdList) {
          // A double-submit (double-click, retry) — or a leadId appearing in
          // two different assignment buckets in the same payload — could
          // insert a second SaLeadDistribution history row for the same
          // lead/level. The history is what the round-robin deficit count
          // (saDistributionEngine.js) treats as ground truth, so a duplicate
          // row permanently skews fairness even though only the last UPDATE
          // actually sticks. Lock the lead row and skip the whole write
          // (history + assignment) when it's already assigned to this exact
          // target at this level.
          const curReq = tx.request().input("lid", sql.Int, lid)
            .input("st", sql.NVarChar(30), distributableStatus(level));
          const scope = applyLeadScope(curReq, req, "l"); // a team lead gives out only their own team's leads
          const cur = await curReq
            .query(`SELECT l.AssignedTeamLeadId, l.${assignedCol} AS assignedTo FROM dbo.SaLead l WITH (UPDLOCK, HOLDLOCK) WHERE l.Id = @lid AND l.IsActive = 1 AND l.Status = @st AND ${scope}`);
          // Not found also means the lead has moved past this level since the
          // page loaded — skip it rather than reset it to Assigned.
          if (!cur.recordset.length) { skipped++; continue; }
          // A New lead can already carry this team lead (they added it): it still has to become Assigned.
          if (level === 2 && cur.recordset[0].assignedTo === userId) continue;
          distributed++;
          assigned.push({ leadId: lid, userId });

          await tx.request()
            .input("lid", sql.Int, lid)
            .input("fuid", sql.Int, (level === 2 && cur.recordset[0].AssignedTeamLeadId) || distributedBy || null)
            .input("tuid", sql.Int, userId)
            .input("lvl", sql.Int, level || 1)
            .input("mth", sql.NVarChar(20), method || "Equal")
            .input("dby", sql.Int, distributedBy || null)
            .query(`
              INSERT INTO dbo.SaLeadDistribution
                (LeadId, FromUserId, ToUserId, Level, Method, DistributedAt, DistributedBy)
              VALUES (@lid, @fuid, @tuid, @lvl, @mth, SYSDATETIME(), @dby)
            `);

          await tx.request()
            .input("lid", sql.Int, lid)
            .input("tuid", sql.Int, userId)
            .input("dby", sql.Int, distributedBy || null)
            .query(`${stageChangeSql("'Assigned'", "@dby")}
              UPDATE dbo.SaLead SET ${assignedCol} = @tuid${team}, Status = 'Assigned', UpdatedAt = SYSDATETIME() WHERE Id = @lid`);
        }
      }
      await tx.commit();
      res.json({ success: true, distributed, skipped });
      alertAssignedMany(pool, assigned);
    } catch (e) {
      await tx.rollback();
      throw e;
    }
  } catch (e) {
    console.error("[sa-lead-distribution] POST /distribute error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
