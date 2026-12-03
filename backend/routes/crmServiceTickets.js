const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const { CrmStatus } = require("../constants/crmStatuses");
const router = express.Router();
// Project access: a restricted user gets 403 on tickets outside their projects.
{ const { crmProjectGuards, crmViaBookingSql } = require("../services/projectScope"); crmProjectGuards(router, crmViaBookingSql("CrmServiceTicket")); }
const { projectPredicate, assertBookingAllowed } = require("../services/projectScope");
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { actorId, isSaAdmin } = require("../services/saAccess");
const { emitNotification } = require("../services/notify");
const { getNextDocNumber } = require("../services/docNumber");
const { requireActiveBooking } = require("../services/crmWorkflowGuards");

router.use(apiRateLimit);
router.use(authMiddleware);

const CATEGORIES = ["Warranty", "Complaint", "ServiceRequest", "SocietyIssue", "Legal", "Modification", "Other"];
const PRIORITIES = ["Low", "Normal", "High", "Urgent"];
// SLA windows in hours, keyed by priority — used to auto-set SlaDueDate
const SLA_HOURS = { Urgent: 24, High: 48, Normal: 96, Low: 168 };

const TICKET_SELECT = `
  SELECT
    t.Id, t.TicketNo, t.BookingId, t.Category, t.Priority, t.Subject, t.Description,
    t.Status, t.AssignedTo, t.SlaDueDate, t.ResolvedAt, t.ResolutionNotes,
    t.CustomerRating, t.CustomerFeedback, t.RaisedByCustomer, t.CreatedAt, t.UpdatedAt,
    b.BookingNo, b.ApplicationId,
    COALESCE(bn.UnitNo,      b.UnitNo)      AS UnitNo,
    COALESCE(bn.ProjectName, b.ProjectName) AS ProjectName,
    a.ApplicantName, a.Mobile,
    u.name  AS AssigneeName,
    cu.name AS CreatedByName
  FROM dbo.CrmServiceTicket t
  JOIN  dbo.CrmBooking b     ON b.Id = t.BookingId
  JOIN  dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
  LEFT JOIN dbo.Users u  ON u.id  = t.AssignedTo
  LEFT JOIN dbo.Users cu ON cu.id = t.CreatedBy
`;

// ── List: server-side paging / search / sort / status counts ─────────────────
// Same contract as CrmHandover / CrmMutation / CrmNoc:
//   GET /?page=1&pageSize=25&search=&status=&sortKey=&sortDir=&priority=&category=&companyId=&projectId=&blockId=
//   → { rows, total, counts: { All, Open, Assigned, InProgress, Resolved, Closed, Reopened } }
// `counts` honours priority/category/search/company/project/block/scope but
// NOT status, so the tabs always show what each status would contain.
// Non-admins only ever see their own assigned tickets, in counts too.
// Without `page` the legacy full-array response is returned (also used,
// unpaginated, by the Maintenance module's handedOverOnly=true lookup).
const TST_STATUSES = ["Open", "Assigned", "InProgress", "Resolved", "Closed", "Reopened"];
const TST_PRIORITY_RANK = "CASE t.Priority WHEN 'Urgent' THEN 1 WHEN 'High' THEN 2 WHEN 'Normal' THEN 3 ELSE 4 END";
const TST_SORT = {
  TicketNo: "t.TicketNo",
  ApplicantName: "a.ApplicantName",
  BookingNo: "b.BookingNo",
  Category: "t.Category",
  Priority: TST_PRIORITY_RANK,
  Status: "t.Status",
  SlaDueDate: "t.SlaDueDate",
  CreatedAt: "t.CreatedAt",
};
function buildTicketWhere(request, query, includeStatus, isAdmin, req) {
  const conds = [];
  if (!isAdmin) { request.input("actorId", sql.Int, actorId(req)); conds.push("t.AssignedTo = @actorId"); }
  // Only the user's projects (the list and its total ignored them).
  if (req.projectScope) conds.push(projectPredicate(req.projectScope, "b.ProjectId", "").trim());
  const intOf = (v) => { const x = parseInt(v, 10); return Number.isInteger(x) ? x : null; };
  const companyId = intOf(query.companyId);
  const projectId = intOf(query.projectId);
  const blockId = intOf(query.blockId);
  if (companyId) { request.input("companyId", sql.Int, companyId); conds.push("b.CompanyId = @companyId"); }
  if (projectId) { request.input("projectId", sql.Int, projectId); conds.push("b.ProjectId = @projectId"); }
  if (blockId)   { request.input("blockId", sql.Int, blockId);     conds.push("COALESCE(um.BlockId, b.BlockId) = @blockId"); }
  if (PRIORITIES.includes(query.priority)) { request.input("priority", sql.NVarChar(20), query.priority); conds.push("t.Priority = @priority"); }
  if (CATEGORIES.includes(query.category)) { request.input("category", sql.NVarChar(50), query.category); conds.push("t.Category = @category"); }
  const search = String(query.search || "").trim().slice(0, 100);
  if (search) {
    request.input("search", sql.NVarChar(220), `%${search.replace(/[\[%_]/g, "[$&]")}%`);
    conds.push("(a.ApplicantName LIKE @search OR b.BookingNo LIKE @search OR t.TicketNo LIKE @search OR t.Subject LIKE @search)");
  }
  // handedOverOnly=true — used by the Maintenance module's "Service Requests" view
  // to scope tickets to genuinely post-handover (after-sales) customers only.
  // Same eligibility rule as services/maintenanceEligibility.js.
  if (query.handedOverOnly === "true") {
    conds.push("EXISTS (SELECT 1 FROM dbo.CrmHandover ho WHERE ho.BookingId = b.Id AND ho.Status = 'Completed')");
  }
  // status=Overdue: past its SLA and not resolved / closed.
  if (includeStatus && query.status === "Overdue") conds.push("t.SlaDueDate < SYSDATETIME() AND t.Status NOT IN ('Resolved', 'Closed')");
  else if (includeStatus && TST_STATUSES.includes(query.status)) {
    request.input("status", sql.NVarChar(30), query.status);
    conds.push("t.Status = @status");
  }
  return conds.length ? "WHERE " + conds.join(" AND ") : "";
}

// GET / — all tickets (non-admins see only tickets assigned to them)
router.get("/", requirePageRight("crm-service-tickets", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const isAdmin = isSaAdmin(req);
    const SELECT_WITH_BLOCK = `${TICKET_SELECT} LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId`;
    const ORDER = `ORDER BY ${TST_PRIORITY_RANK}, t.CreatedAt DESC`;

    if (req.query.page === undefined) {
      const r0 = pool.request();
      const where = buildTicketWhere(r0, req.query, true, isAdmin, req);
      const result = await r0.query(`${SELECT_WITH_BLOCK} ${where} ${ORDER}`);
      return res.json(result.recordset);
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 25));
    const sortCol = Object.hasOwn(TST_SORT, req.query.sortKey) ? TST_SORT[req.query.sortKey] : null;
    const dir = req.query.sortDir === "asc" ? "ASC" : "DESC";
    const orderClause = sortCol ? `ORDER BY ${sortCol} ${dir}, t.Id DESC` : ORDER;
    const FROM = `FROM dbo.CrmServiceTicket t
        JOIN dbo.CrmBooking b ON b.Id = t.BookingId
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId`;

    // One set of conditions for the rows, the total and the counts by status (the list and its total ignored the
    // user's projects).
    const pageReq = pool.request();
    const pageWhere = buildTicketWhere(pageReq, req.query, true, isAdmin, req);
    pageReq.input("offset", sql.Int, (page - 1) * pageSize);
    pageReq.input("pageSize", sql.Int, pageSize);
    const totalReq = pool.request();
    const totalWhere = buildTicketWhere(totalReq, req.query, true, isAdmin, req);
    const countReq = pool.request();
    const countWhere = buildTicketWhere(countReq, req.query, false, isAdmin, req);
    const [rowsRes, totalRes, countRes] = await Promise.all([
      pageReq.query(`${SELECT_WITH_BLOCK} ${pageWhere} ${orderClause} OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`),
      totalReq.query(`SELECT COUNT(*) AS total ${FROM} ${totalWhere}`),
      countReq.query(`SELECT t.Status, COUNT(*) AS C,
          SUM(CASE WHEN t.SlaDueDate < SYSDATETIME() AND t.Status NOT IN ('Resolved', 'Closed') THEN 1 ELSE 0 END) AS Overdue
        ${FROM} ${countWhere} GROUP BY t.Status`),
    ]);
    const counts = { All: 0 };
    const statusCounts = { Overdue: 0 };
    for (const row of countRes.recordset) {
      counts[row.Status] = row.C; counts.All += row.C;
      statusCounts[row.Status] = row.C; statusCounts.Overdue += row.Overdue;
    }
    res.json({ rows: rowsRes.recordset, total: totalRes.recordset[0].total, page, pageSize, counts, statusCounts });
  } catch (e) {
    console.error("[crm-service-tickets] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /bookings — live bookings a ticket can be raised against, in the user's projects. The form used to read the
// Bookings page's own list (its right, and every project).
router.get("/bookings", requirePageRight("crm-service-tickets", "create"), async (req, res) => {
  try {
    const r = await getPool().request().query(`
      SELECT b.Id, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
      WHERE b.IsActive = 1 AND b.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}${projectPredicate(req.projectScope, "b.ProjectId")}
      ORDER BY b.CreatedAt DESC`);
    res.json(r.recordset);
  } catch (e) {
    console.error("[crm-service-tickets] GET /bookings error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /booking/:bookingId — tickets for a specific booking
router.get("/booking/:bookingId", requirePageRight("crm-service-tickets", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const bid = parseId(req.params.bookingId);
    if (bid === null) return res.status(400).json({ error: "Invalid bookingId" });
    const result = await pool.request().input("bid", sql.Int, bid)
      .query(`${TICKET_SELECT} WHERE t.BookingId = @bid ORDER BY t.CreatedAt DESC`);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-service-tickets] GET /booking/:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST / — raise a service ticket. Gated on the booking actually existing
// and still being active (not Cancelled/Rejected) — but not on Handover
// having occurred, since legitimate complaints (site/quality issues,
// construction snags) can and should be raiseable before possession too,
// not just after.
router.post("/", requirePageRight("crm-service-tickets", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    if (!b.BookingId) return res.status(400).json({ error: "BookingId is required" });
    const bookingId = parseInt(b.BookingId);
    // The booking is named in the body: the path guards don't see it.
    if (!(await assertBookingAllowed(req, res, bookingId))) return;
    const activeErr = await requireActiveBooking(pool, bookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    if (!CATEGORIES.includes(b.Category))
      return res.status(400).json({ error: `Invalid Category. Must be: ${CATEGORIES.join(", ")}` });
    if (!b.Subject?.trim()) return res.status(400).json({ error: "Subject is required" });

    const priority = PRIORITIES.includes(b.Priority) ? b.Priority : "Normal";
    const ticketNo = await getNextDocNumber(pool, "SVC", "SVC");

    const result = await pool.request()
      .input("no",   sql.NVarChar(30),  ticketNo)
      .input("bid",  sql.Int,           parseInt(b.BookingId))
      .input("cat",  sql.NVarChar(50),  b.Category)
      .input("pri",  sql.NVarChar(20),  priority)
      .input("subj", sql.NVarChar(300), b.Subject.trim())
      .input("desc", sql.NVarChar(sql.MAX), b.Description || null)
      .input("asgn", sql.Int,           b.AssignedTo ? parseInt(b.AssignedTo) : null)
      .input("sla",  sql.DateTime2(3),  new Date(Date.now() + SLA_HOURS[priority] * 3600 * 1000))
      .input("cb",   sql.Int,           actorId(req))
      .query(`
        INSERT INTO dbo.CrmServiceTicket
          (TicketNo, BookingId, Category, Priority, Subject, Description, Status, AssignedTo, SlaDueDate, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@no, @bid, @cat, @pri, @subj, @desc, 'Open', @asgn, @sla, @cb, SYSDATETIME())
      `);

    if (b.AssignedTo) {
      await emitNotification(pool, parseInt(b.AssignedTo), "service_ticket_assigned",
        "Service Ticket Assigned", `${ticketNo}: ${b.Subject.trim()}`,
        result.recordset[0].Id, "service_ticket");
    }

    res.status(201).json({ success: true, id: result.recordset[0].Id, TicketNo: ticketNo });
  } catch (e) {
    console.error("[crm-service-tickets] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id — update/assign ticket. Status is never accepted from the request
// body — it only ever advances via the level-wise action endpoints below
// (mark-in-progress/resolve/close/reopen), or auto-derives to 'Assigned'
// here the moment an AssignedTo is set on an Open ticket.
router.put("/:id", requirePageRight("crm-service-tickets", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });

    const prev = await pool.request().input("id", sql.Int, id)
      .query("SELECT AssignedTo, TicketNo, Subject, Status, BookingId FROM dbo.CrmServiceTicket WHERE Id = @id");
    if (!prev.recordset.length) return res.status(404).json({ error: "Ticket not found" });
    const activeErr = await requireActiveBooking(pool, prev.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    await pool.request()
      .input("id",   sql.Int,           id)
      .input("pri",  sql.NVarChar(20),  b.Priority || null)
      .input("asgn", sql.Int,           b.AssignedTo ? parseInt(b.AssignedTo) : null)
      .input("ub",   sql.Int,           actorId(req))
      .query(`
        UPDATE dbo.CrmServiceTicket SET
          Priority = ISNULL(@pri, Priority),
          AssignedTo = ISNULL(@asgn, AssignedTo),
          Status = CASE WHEN Status = '${CrmStatus.OPEN}' AND @asgn IS NOT NULL THEN 'Assigned' ELSE Status END,
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);

    // Notify newly assigned technician
    const newAssignee = b.AssignedTo ? parseInt(b.AssignedTo) : null;
    if (newAssignee && String(newAssignee) !== String(prev.recordset[0].AssignedTo ?? "")) {
      await emitNotification(pool, newAssignee, "service_ticket_assigned",
        "Service Ticket Assigned", `${prev.recordset[0].TicketNo}: ${prev.recordset[0].Subject}`,
        id, "service_ticket");
    }

    res.json({ success: true });
  } catch (e) {
    console.error("[crm-service-tickets] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/mark-in-progress — Assigned -> InProgress. Requires the ticket to
// already be assigned to someone (there must be an owner actively on it).
router.put("/:id/mark-in-progress", requirePageRight("crm-service-tickets", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, AssignedTo, BookingId, TicketNo, Subject FROM dbo.CrmServiceTicket WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Ticket not found" });
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    if (!["Assigned", "Reopened"].includes(cur.recordset[0].Status)) {
      return res.status(400).json({ error: `Cannot mark-in-progress from status '${cur.recordset[0].Status}'` });
    }
    if (!cur.recordset[0].AssignedTo) {
      return res.status(400).json({ error: "Ticket must be assigned before work can start" });
    }
    await pool.request().input("id", sql.Int, id).input("ub", sql.Int, actorId(req)).query(`
      UPDATE dbo.CrmServiceTicket SET Status = '${CrmStatus.IN_PROGRESS}', UpdatedBy = @ub, UpdatedAt = SYSDATETIME() WHERE Id = @id
    `);
    // The customer follows it on their phone (Customer Portal → Support Tickets).
    const tk = cur.recordset[0];
    require("../services/pushNotifications").notifyBookingCustomers(tk.BookingId, "ticketUpdated", { no: tk.TicketNo, status: "In progress", subject: tk.Subject });
    res.json({ success: true, status: CrmStatus.IN_PROGRESS });
  } catch (e) {
    console.error("[crm-service-tickets] mark-in-progress error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/resolve — Assigned/InProgress -> Resolved. Requires ResolutionNotes
// (the real evidence the issue was actually addressed).
router.put("/:id/resolve", requirePageRight("crm-service-tickets", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body || {};
    if (!b.ResolutionNotes?.trim()) return res.status(400).json({ error: "ResolutionNotes is required to resolve a ticket" });

    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, BookingId, TicketNo, Subject FROM dbo.CrmServiceTicket WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Ticket not found" });
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    if (!["Assigned", CrmStatus.IN_PROGRESS, "Reopened"].includes(cur.recordset[0].Status)) {
      return res.status(400).json({ error: `Cannot resolve from status '${cur.recordset[0].Status}'` });
    }

    await pool.request()
      .input("id", sql.Int, id)
      .input("res", sql.NVarChar(sql.MAX), b.ResolutionNotes.trim())
      .input("ub", sql.Int, actorId(req))
      .query(`
        UPDATE dbo.CrmServiceTicket SET
          Status = '${CrmStatus.RESOLVED}', ResolutionNotes = @res, ResolvedAt = SYSDATETIME(),
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);
    const tk = cur.recordset[0];
    require("../services/pushNotifications").notifyBookingCustomers(tk.BookingId, "ticketUpdated", { no: tk.TicketNo, status: "Resolved", subject: b.ResolutionNotes.trim() });
    res.json({ success: true, status: CrmStatus.RESOLVED });
  } catch (e) {
    console.error("[crm-service-tickets] resolve error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/close — Resolved -> Closed. Optionally records CustomerRating/Feedback.
router.put("/:id/close", requirePageRight("crm-service-tickets", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body || {};
    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, BookingId FROM dbo.CrmServiceTicket WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Ticket not found" });
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    if (cur.recordset[0].Status !== CrmStatus.RESOLVED) {
      return res.status(400).json({ error: `Cannot close from status '${cur.recordset[0].Status}'` });
    }

    await pool.request()
      .input("id", sql.Int, id)
      .input("rate", sql.Int, b.CustomerRating != null && b.CustomerRating !== "" ? parseInt(b.CustomerRating) : null)
      .input("fb", sql.NVarChar(sql.MAX), b.CustomerFeedback || null)
      .input("ub", sql.Int, actorId(req))
      .query(`
        UPDATE dbo.CrmServiceTicket SET
          Status = '${CrmStatus.CLOSED}', CustomerRating = ISNULL(@rate, CustomerRating),
          CustomerFeedback = ISNULL(@fb, CustomerFeedback),
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);
    res.json({ success: true, status: CrmStatus.CLOSED });
  } catch (e) {
    console.error("[crm-service-tickets] close error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

/**
 * Reopen a Resolved/Closed ticket with a reason — the one rule for staff (below) and the customer (crm-portal
 * PUT /tickets/:ticketId/reopen). Returns an error message, or null when reopened.
 */
async function reopenTicket(pool, id, reason, updatedBy) {
  if (!String(reason || "").trim()) return "Reason is required to reopen a ticket";
  const cur = await pool.request().input("id", sql.Int, id)
    .query("SELECT Status, BookingId FROM dbo.CrmServiceTicket WHERE Id = @id");
  if (!cur.recordset.length) return "Ticket not found";
  const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
  if (activeErr) return activeErr;
  if (![CrmStatus.RESOLVED, CrmStatus.CLOSED].includes(cur.recordset[0].Status)) {
    return `Cannot reopen from status '${cur.recordset[0].Status}'`;
  }
  await pool.request()
    .input("id", sql.Int, id)
    .input("res", sql.NVarChar(sql.MAX), String(reason).trim())
    .input("ub", sql.Int, updatedBy ?? null)
    .query(`
      UPDATE dbo.CrmServiceTicket SET
        Status = 'Reopened', ResolutionNotes = @res, ResolvedAt = NULL,
        UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
      WHERE Id = @id
    `);
  return null;
}

// PUT /:id/reopen — Resolved/Closed -> Reopened. Requires a reason.
router.put("/:id/reopen", requirePageRight("crm-service-tickets", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const err = await reopenTicket(pool, id, req.body?.Reason, actorId(req));
    if (err) return res.status(err === "Ticket not found" ? 404 : 400).json({ error: err });
    res.json({ success: true, status: "Reopened" });
  } catch (e) {
    console.error("[crm-service-tickets] reopen error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
module.exports.reopenTicket = reopenTicket;
