const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { actorId, applyLeadScope, applyWorkScope } = require("../services/saAccess");
const { dayStartSql, utcAtSql, AFTER_CONTACT_SQL, INDIA_TODAY_SQL, mondaySql, openTaskSql, overdueTaskSql, taskDueAt } = require("../constants/saStatuses");

router.use(apiRateLimit);
router.use(authMiddleware);

const TASK_PRIORITIES = ["Low", "Normal", "High", "Urgent"];
const TASK_STATUSES = ["Pending", "InProgress", "Done", "Cancelled"];
const TODAY = INDIA_TODAY_SQL;
// The headings of the list, in their order. Each task falls under one.
const TASK_GROUPS = {
  Overdue: overdueTaskSql(),
  Today: `${openTaskSql()} AND t.DueDate >= ${TODAY} AND t.DueDate < DATEADD(DAY, 1, ${TODAY})`,
  Later: `${openTaskSql()} AND t.DueDate >= DATEADD(DAY, 1, ${TODAY})`,
  NoDate: `${openTaskSql()} AND t.DueDate IS NULL`,
  Done: "t.Status = 'Done'",
  Cancelled: "t.Status = 'Cancelled'",
};
// The figures above the list. Pressing one filters the list by the same condition, so they always agree.
const TASK_FIGURES = { ...TASK_GROUPS, DoneWeek: `t.Status = 'Done' AND t.CompletedAt >= ${dayStartSql(mondaySql(TODAY))}` };
const byRank = (keys, when) => `CASE ${keys.map((k, i) => `WHEN ${when(k)} THEN ${i}`).join(" ")} END`;
const TASK_ORDER = `${byRank(Object.keys(TASK_GROUPS), (k) => TASK_GROUPS[k])}, CASE WHEN ${openTaskSql()} THEN t.DueDate END,
  CASE WHEN ${openTaskSql()} THEN NULL ELSE ISNULL(t.CompletedAt, t.UpdatedAt) END DESC,
  ${byRank([...TASK_PRIORITIES].reverse(), (p) => `t.Priority = '${p}'`)}, t.Id`;

const LEAD_TASK_SELECT = `
  SELECT
    t.Id, t.LeadId, t.Title, t.Description,
    t.AssignedTo, t.DueDate, t.Priority, t.Status, ${utcAtSql("t.CompletedAt")} AS CompletedAt,
    t.CreatedBy, t.CreatedAt, t.UpdatedAt,
    u.name  AS AssigneeName,
    cu.name AS CreatedByName,
    ${Object.entries(TASK_GROUPS).reduceRight((rest, [k, cond]) => `CASE WHEN ${cond} THEN '${k}' ELSE ${rest} END`, "NULL")} AS Section,
    l.LeadUid, l.CustomerName, l.Mobile, l.Status AS LeadStatus, l.Classification
  FROM dbo.SaLeadTask t
  LEFT JOIN dbo.Users u  ON u.id  = t.AssignedTo
  LEFT JOIN dbo.Users cu ON cu.id = t.CreatedBy
  JOIN  dbo.SaLead l     ON l.Id  = t.LeadId
`;

// GET / — one page of the tasks this person may see, by when they are due, with the figures. `whose` ("mine": given to
// them, "given": given by them), `person`, `priority` and `q` narrow everything; `figure` and `status` (open tasks unless
// asked: Done, Cancelled or all) only the list. `all=1` gives every matching task (export).
router.get("/", requirePageRight("sa-lead-tasks", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const q = req.query;
    const text = (v) => (typeof v === "string" ? v.trim() : "");
    // Every request needs its own inputs.
    const mine = (request) => {
      const conds = ["l.IsActive = 1", applyWorkScope(request, req, "t.AssignedTo")];
      if (["mine", "given"].includes(text(q.whose))) {
        request.input("me", sql.Int, actorId(req));
        conds.push(text(q.whose) === "mine" ? "t.AssignedTo = @me" : "t.CreatedBy = @me");
      }
      const person = parseId(q.person);
      if (person !== null) { request.input("person", sql.Int, person); conds.push("t.AssignedTo = @person"); }
      if (TASK_PRIORITIES.includes(text(q.priority))) { request.input("priority", sql.NVarChar(10), text(q.priority)); conds.push("t.Priority = @priority"); }
      if (text(q.q)) { request.input("q", sql.NVarChar(200), text(q.q)); conds.push("CHARINDEX(@q, CONCAT_WS(' ', t.Title, l.CustomerName, l.Mobile, l.AltMobile, l.LeadUid)) > 0"); }
      return conds;
    };
    const figure = Object.prototype.hasOwnProperty.call(TASK_FIGURES, text(q.figure)) ? TASK_FIGURES[text(q.figure)] : null;
    const status = text(q.status);
    const only = figure ?? (status === "all" ? "1=1" : ["Done", "Cancelled"].includes(status) ? TASK_GROUPS[status] : openTaskSql());
    const listed = (request) => `${mine(request).join(" AND ")} AND (${only})`;
    const FROM = "FROM dbo.SaLeadTask t JOIN dbo.SaLead l ON l.Id = t.LeadId";
    const all = q.all === "1";
    const pageSize = Math.min(Math.max(parseInt(q.pageSize) || 25, 1), 200);
    const page = Math.max(parseInt(q.page) || 1, 1);
    const [rowsReq, countReq, sumReq] = [pool.request(), pool.request(), pool.request()];
    const [rows, count, sums] = await Promise.all([
      rowsReq.query(`${LEAD_TASK_SELECT} WHERE ${listed(rowsReq)} ORDER BY ${TASK_ORDER}
        ${all ? "" : `OFFSET ${(page - 1) * pageSize} ROWS FETCH NEXT ${pageSize} ROWS ONLY`}`),
      all ? null : countReq.query(`SELECT COUNT(*) AS Total ${FROM} WHERE ${listed(countReq)}`),
      all ? null : sumReq.query(`SELECT ${Object.entries(TASK_FIGURES).map(([k, cond]) => `ISNULL(SUM(CASE WHEN ${cond} THEN 1 ELSE 0 END), 0) AS ${k}`).join(", ")} ${FROM} WHERE ${mine(sumReq).join(" AND ")}`),
    ]);
    if (all) return res.json({ rows: rows.recordset });
    res.json({ rows: rows.recordset, total: count.recordset[0]?.Total ?? 0, figures: sums.recordset[0] });
  } catch (e) {
    console.error("[sa-lead-tasks] GET error:", e.message);
    res.status(500).json({ error: "Couldn't load the lead tasks." });
  }
});

// GET /lead/:leadId — tasks for a specific lead
router.get("/lead/:leadId", requirePageRight("sa-lead-tasks", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const lid = parseId(req.params.leadId);
    if (lid === null) return res.status(400).json({ error: "Invalid leadId" });

    const req0 = pool.request().input("lid", sql.Int, lid);
    const scope = applyLeadScope(req0, req, "l");
    const check = await req0.query(
      `SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @lid AND l.IsActive = 1 AND ${scope}`
    );
    if (!check.recordset.length)
      return res.status(403).json({ error: "This lead was not found among your team's leads: it may have been deleted, or it belongs to another team." });

    const result = await pool.request()
      .input("lid", sql.Int, lid)
      .query(`${LEAD_TASK_SELECT} WHERE t.LeadId = @lid ORDER BY t.DueDate ASC`);
    res.json(result.recordset);
  } catch (e) {
    console.error("[sa-lead-tasks] GET /lead/:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /lead/:leadId — create task
router.post("/lead/:leadId", requirePageRight("sa-lead-tasks", "create"), async (req, res) => {
  try {
    const pool  = getPool();
    const lid   = parseId(req.params.leadId);
    if (lid === null) return res.status(400).json({ error: "Invalid leadId" });

    const req0 = pool.request().input("lid", sql.Int, lid);
    const scope = applyLeadScope(req0, req, "l");
    const check = await req0.query(
      `SELECT 1 AS ok FROM dbo.SaLead l WHERE l.Id = @lid AND l.IsActive = 1 AND ${scope}`
    );
    if (!check.recordset.length)
      return res.status(403).json({ error: "This lead was not found among your team's leads: it may have been deleted, or it belongs to another team." });

    const b     = req.body;
    const actor = actorId(req);

    if (!b.Title?.trim()) return res.status(400).json({ error: "Title is required" });
    if (b.Priority && !TASK_PRIORITIES.includes(b.Priority))
      return res.status(400).json({ error: `Invalid Priority. Must be one of: ${TASK_PRIORITIES.join(", ")}` });

    await pool.request()
      .input("lid",   sql.Int,            lid)
      .input("title", sql.NVarChar(200),  b.Title.trim())
      .input("desc",  sql.NVarChar(sql.MAX), b.Description || null)
      .input("asgn",  sql.Int,            b.AssignedTo ? parseInt(b.AssignedTo) : actor)
      .input("due",   sql.DateTime2(3),   taskDueAt(b.DueDate))
      .input("pri",   sql.NVarChar(10),   b.Priority || "Normal")
      .input("cb",    sql.Int,            actor)
      .query(`
        INSERT INTO dbo.SaLeadTask (LeadId, Title, Description, AssignedTo, DueDate, Priority, CreatedBy)
        VALUES (@lid, @title, @desc, @asgn, @due, @pri, @cb)
      `);
    res.status(201).json({ success: true });
  } catch (e) {
    console.error("[sa-lead-tasks] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id — change a task: only what is sent. `Note`, with a task marked done, is what came of it: it is kept in the
// lead's history as a note.
router.put("/:id", requirePageRight("sa-lead-tasks", "edit"), async (req, res) => {
  let tx;
  try {
    const pool  = getPool();
    const b     = req.body;
    const actor = actorId(req);
    const tid   = parseId(req.params.id);
    if (tid === null) return res.status(400).json({ error: "Invalid id" });

    if (b.Priority && !TASK_PRIORITIES.includes(b.Priority))
      return res.status(400).json({ error: `Invalid Priority. Must be one of: ${TASK_PRIORITIES.join(", ")}` });
    if (b.Status && !TASK_STATUSES.includes(b.Status))
      return res.status(400).json({ error: `Invalid Status. Must be one of: ${TASK_STATUSES.join(", ")}` });

    const scopeReq = pool.request().input("id", sql.Int, tid);
    const scope = applyWorkScope(scopeReq, req, "t.AssignedTo");
    const owned = await scopeReq.query(
      `SELECT t.LeadId, t.Title FROM dbo.SaLeadTask t JOIN dbo.SaLead l ON l.Id = t.LeadId WHERE t.Id = @id AND l.IsActive = 1 AND ${scope}`
    );
    if (!owned.recordset.length) return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });

    const note = b.Status === "Done" && typeof b.Note === "string" ? b.Note.trim() : "";
    const sent = (key) => (Object.prototype.hasOwnProperty.call(b, key) ? 1 : 0);
    tx = pool.transaction();
    await tx.begin();
    await tx.request()
      .input("id",    sql.Int,           tid)
      .input("title", sql.NVarChar(200), b.Title?.trim() || null)
      .input("desc",  sql.NVarChar(sql.MAX), b.Description || null)
      .input("asgn",  sql.Int,           b.AssignedTo ? parseInt(b.AssignedTo) : null)
      .input("due",   sql.DateTime2(3),  taskDueAt(b.DueDate))
      // A status-only update (Mark done / Reopen) sends no DueDate — keep it.
      // Only a body that carries DueDate or Description (even empty, to clear it) changes it.
      .input("dueSet", sql.Bit,          sent("DueDate"))
      .input("descSet", sql.Bit,         sent("Description"))
      .input("pri",   sql.NVarChar(10),  b.Priority || null)
      .input("st",    sql.NVarChar(20),  b.Status || null)
      .input("ub",    sql.Int,           actor)
      .query(`
        UPDATE dbo.SaLeadTask SET
          Title       = ISNULL(@title, Title),
          Description = CASE WHEN @descSet = 1 THEN @desc ELSE Description END,
          AssignedTo  = ISNULL(@asgn, AssignedTo),
          DueDate     = CASE WHEN @dueSet = 1 THEN @due ELSE DueDate END,
          Priority    = ISNULL(@pri, Priority),
          Status      = ISNULL(@st, Status),
          CompletedAt = CASE WHEN @st = 'Done' THEN SYSDATETIME() WHEN @st IS NOT NULL THEN NULL ELSE CompletedAt END,
          UpdatedBy   = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);
    if (note) {
      const { LeadId, Title } = owned.recordset[0];
      await tx.request().input("lid", sql.Int, LeadId).input("summary", sql.NVarChar(sql.MAX), `Task done: ${Title} — ${note}`).input("cb", sql.Int, actor)
        .query("INSERT INTO dbo.SaLeadActivity (LeadId, ActivityType, Summary, CreatedBy) VALUES (@lid, 'Note', @summary, @cb)");
      await tx.request().input("lid", sql.Int, LeadId).input("type", sql.NVarChar(30), "Note").input("cl", sql.NVarChar(30), null).input("cb", sql.Int, actor).query(AFTER_CONTACT_SQL);
    }
    await tx.commit();
    res.json({ success: true });
  } catch (e) {
    if (tx) await tx.rollback().catch(() => {});
    console.error("[sa-lead-tasks] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /:id — hard delete (tasks are ephemeral)
router.delete("/:id", requirePageRight("sa-lead-tasks", "delete"), async (req, res) => {
  try {
    const pool = getPool();
    const tid = parseId(req.params.id);
    if (tid === null) return res.status(400).json({ error: "Invalid id" });

    const scopeReq = pool.request().input("id", sql.Int, tid);
    const scope = applyLeadScope(scopeReq, req, "l");
    const owned = await scopeReq.query(
      `SELECT 1 AS ok FROM dbo.SaLeadTask t JOIN dbo.SaLead l ON l.Id = t.LeadId WHERE t.Id = @id AND l.IsActive = 1 AND ${scope}`
    );
    if (!owned.recordset.length) return res.status(403).json({ error: "This lead is not in your team's leads, so you can't open it. Ask the marketing head if it should be transferred to you." });

    await pool.request()
      .input("id", sql.Int, tid)
      .query("DELETE FROM dbo.SaLeadTask WHERE Id = @id");
    res.json({ success: true });
  } catch (e) {
    console.error("[sa-lead-tasks] DELETE error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
