const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const { CrmStatus } = require("../constants/crmStatuses");
const router = express.Router();
// Project access: a restricted user gets 403 on records outside their projects.
{ const { crmProjectGuards, crmViaBookingSql } = require("../services/projectScope"); crmProjectGuards(router, crmViaBookingSql("CrmPossessionNotice")); }
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { actorId } = require("../services/saAccess");
const { getNextDocNumber } = require("../services/docNumber");
const { NOTICE_RESPONSE_OVERDUE_SQL, OC_CC_NOT_ISSUED, requireActiveBooking, resolveOcCcGate, refreshPrePossessionStatus, bookingOcCcApplySql, getProjectSaleGate, directTrackSql } = require("../services/crmWorkflowGuards");
const { assertBookingProjectScope } = require("../services/assertBookingProjectScope");
const { bookingFullyFundedSql } = require("../services/crmPaymentFunding");
const { getPossessionLetterBuffer } = require("../services/possessionLetterPdf");

router.use(apiRateLimit);
router.use(authMiddleware);

const PN_SELECT = `
  SELECT n.*, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName, a.Mobile,
    CASE WHEN ${bookingFullyFundedSql("n.BookingId")} THEN 0 ELSE
      (SELECT COUNT(*) FROM dbo.CrmPaymentMilestone m
       WHERE m.BookingId = n.BookingId AND m.Status NOT IN ('Paid','Waived')
         AND m.AmountDue > ISNULL(m.AmountPaid, 0)) END AS OutstandingMilestones,
    CASE WHEN ${bookingFullyFundedSql("n.BookingId")} THEN 0 ELSE
      ISNULL((SELECT SUM(m.AmountDue - ISNULL(m.AmountPaid, 0)) FROM dbo.CrmPaymentMilestone m
       WHERE m.BookingId = n.BookingId AND m.Status NOT IN ('Paid','Waived')
         AND m.AmountDue > ISNULL(m.AmountPaid, 0)), 0) END AS OutstandingBalance
  FROM dbo.CrmPossessionNotice n
  JOIN dbo.CrmBooking b ON b.Id = n.BookingId
  JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
`;

// GET /eligible-bookings — bookings that pass both gates and have no
// blocking active notice (Draft or Sent); Acknowledged/Disputed are OK.
router.get("/eligible-bookings", requirePageRight("crm-possession-notice", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const scope = req.projectScope ? require("../services/projectScope").projectPredicate(req.projectScope, "b.ProjectId") : "";
    const result = await pool.request().query(`
      SELECT
        b.Id, b.BookingNo,
        COALESCE(bv.UnitNo, b.UnitNo) AS UnitNo,
        a.ApplicantName
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId
      OUTER APPLY (
        SELECT TOP 1 UnitNo FROM dbo.vw_CrmBookingDisplay WHERE BookingId = b.Id
      ) bv
      ${bookingOcCcApplySql("b", "occc")}
      WHERE b.IsActive = 1
        AND b.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
        ${scope}
        AND EXISTS (
          SELECT 1 FROM dbo.CrmPrePossession pp
          WHERE pp.BookingId = b.Id
            AND pp.DocumentationCheck = 1 AND pp.QualityInspectionCheck = 1 AND pp.UtilityReadinessCheck = 1
            AND (${bookingFullyFundedSql("b.Id")})
        )
        -- Bookings handed over directly have no notice (POST / refuses them).
        AND NOT ${directTrackSql("b")}
        -- OC/CC cleared for constructed buildings (plot/parking-only bookings do not wait for building OC/CC).
        AND (b.ProjectId IS NULL OR ISNULL(b.IsParkingOnly, 0) = 1 OR EXISTS (SELECT 1 FROM dbo.CrmBookingPlot bp WHERE bp.BookingId = b.Id AND bp.Status = N'Active') OR ISNULL(occc.HasReceived, 0) = 1)
        AND NOT EXISTS (
          SELECT 1 FROM dbo.CrmPossessionNotice pn
          WHERE pn.BookingId = b.Id AND pn.Status IN ('Draft', 'Sent')
        )
      ORDER BY b.BookingNo
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-possession-notice] eligible-bookings error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── List: server-side paging / search / sort / status counts ─────────────────
// Contract (same {rows,total} shape as CrmHandover, plus per-status counts):
//   GET /?page=1&pageSize=25&search=&status=&sortKey=&sortDir=&companyId=&projectId=&blockId=
//   → { rows, total, counts: { All, Draft, Sent, Acknowledged, Disputed } }
// `counts` honours search + company/project/block but NOT status, so the tabs
// always show what each status would contain. Without `page` the legacy
// full-array response is returned so existing callers keep working.
const PN_STATUSES = [CrmStatus.DRAFT, "Sent", "Acknowledged", "Disputed"];
const PN_OVERDUE_SQL = NOTICE_RESPONSE_OVERDUE_SQL;
const PN_SORT = {
  NoticeNo: "n.NoticeNo",
  ApplicantName: "a.ApplicantName",
  BookingNo: "b.BookingNo",
  Status: "n.Status",
  OfferedDate: "n.OfferedDate",
  ResponseDeadline: "n.ResponseDeadline",
  CreatedAt: "n.CreatedAt",
};
const PN_JOINS = `
  JOIN dbo.CrmBooking b ON b.Id = n.BookingId
  JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
  LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId
`;

function buildPnWhere(request, query, includeStatus, projectScope = null) {
  const conds = [];
  if (projectScope) conds.push(require("../services/projectScope").projectPredicate(projectScope, "b.ProjectId", "").trim());
  const intOf = (v) => { const x = parseInt(v, 10); return Number.isInteger(x) ? x : null; };
  const companyId = intOf(query.companyId);
  const projectId = intOf(query.projectId);
  const blockId = intOf(query.blockId);
  if (companyId) { request.input("companyId", sql.Int, companyId); conds.push("b.CompanyId = @companyId"); }
  if (projectId) { request.input("projectId", sql.Int, projectId); conds.push("b.ProjectId = @projectId"); }
  if (blockId)   { request.input("blockId", sql.Int, blockId);     conds.push("b.BlockId = @blockId"); }
  const search = String(query.search || "").trim().slice(0, 100);
  if (search) {
    request.input("search", sql.NVarChar(220), `%${search.replace(/[\[%_]/g, "[$&]")}%`);
    conds.push("(a.ApplicantName LIKE @search OR b.BookingNo LIKE @search OR n.NoticeNo LIKE @search OR COALESCE(bn.UnitNo, b.UnitNo) LIKE @search OR a.Mobile LIKE @search)");
  }
  if (includeStatus && query.status === "Overdue") conds.push(PN_OVERDUE_SQL);
  else if (includeStatus && PN_STATUSES.includes(query.status)) {
    request.input("status", sql.NVarChar(30), query.status);
    conds.push("n.Status = @status");
  }
  return conds.length ? "WHERE " + conds.join(" AND ") : "";
}

router.get("/", requirePageRight("crm-possession-notice", "view"), async (req, res) => {
  try {
    const pool = getPool();

    if (req.query.page === undefined) {
      const r0 = pool.request();
      const where = buildPnWhere(r0, req.query, false, req.projectScope);
      const result = await r0.query(`${PN_SELECT} LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId ${where} ORDER BY n.CreatedAt DESC`);
      return res.json(result.recordset);
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 25));
    // Own keys only: "constructor" / "__proto__" would otherwise resolve to built-ins and break the SQL.
    const sortCol = Object.hasOwn(PN_SORT, req.query.sortKey) ? PN_SORT[req.query.sortKey] : PN_SORT.CreatedAt;
    const dir = req.query.sortDir === "asc" ? "ASC" : "DESC";

    const countReq = pool.request();
    const countWhere = buildPnWhere(countReq, req.query, false, req.projectScope);
    const countRes = await countReq.query(
      `SELECT n.Status, COUNT(*) AS C, SUM(CASE WHEN ${PN_OVERDUE_SQL} THEN 1 ELSE 0 END) AS O FROM dbo.CrmPossessionNotice n ${PN_JOINS} ${countWhere} GROUP BY n.Status`
    );
    const counts = { All: 0, Overdue: 0 };
    for (const row of countRes.recordset) { counts[row.Status] = row.C; counts.All += row.C; counts.Overdue += row.O; }
    const total = req.query.status === "Overdue" || PN_STATUSES.includes(req.query.status) ? (counts[req.query.status] || 0) : counts.All;

    const pageReq = pool.request();
    const pageWhere = buildPnWhere(pageReq, req.query, true, req.projectScope);
    pageReq.input("offset", sql.Int, (page - 1) * pageSize);
    pageReq.input("pageSize", sql.Int, pageSize);
    const rowsRes = await pageReq.query(
      `${PN_SELECT} LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId ${pageWhere}
       ORDER BY ${sortCol} ${dir}, n.Id DESC
       OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`
    );
    res.json({ rows: rowsRes.recordset, total, counts });
  } catch (e) {
    console.error("[crm-possession-notice] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:id — one notice, for its own page. Registered after the named routes above.
// GET /:id/pdf - the letter to the customer, always drawn from the current record.
router.get("/:id/pdf", requirePageRight("crm-possession-notice", "view"), async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const letter = await getPossessionLetterBuffer(getPool(), id);
    if (!letter) return res.status(404).json({ error: "Possession notice not found" });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${letter.noticeNo}.pdf"`);
    res.send(letter.buffer);
  } catch (e) {
    console.error("[crm-possession-notice] GET /:id/pdf error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.get("/:id", requirePageRight("crm-possession-notice", "view"), async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const r = await getPool().request().input("id", sql.Int, id).query(`${PN_SELECT} WHERE n.Id = @id`);
    if (!r.recordset.length) return res.status(404).json({ error: "Possession notice not found" });
    res.json(r.recordset[0]);
  } catch (e) {
    console.error("[crm-possession-notice] GET /:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// Workflow guard: a possession notice is a formal offer to hand over the
// unit. It requires the pre-possession inspection to be Ready — the unit
// must physically pass before the offer goes out. The Sale Deed is prepared
// and registered separately, usually at or after possession for under-
// construction projects; gating this notice on Sale Deed execution was
// sequentially inverted.
router.post("/", requirePageRight("crm-possession-notice", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    if (!b.BookingId) return res.status(400).json({ error: "BookingId is required" });
    const bookingId = parseInt(b.BookingId);
    if (!(await require("../services/projectScope").assertBookingAllowed(req, res, bookingId))) return;

    const projectId = await assertBookingProjectScope(req, res, bookingId);
    if (projectId === false) return;

    const activeErr = await requireActiveBooking(pool, bookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    const legalTrack = await getProjectSaleGate(pool, bookingId);
    if (legalTrack.skipsPossessionPreparation) {
      return res.status(400).json({ error: "Possession notice is not applicable to this legal track" });
    }

    // The same rule as the list of bookings that can get a notice. Migration 632 backs it up.
    const active = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT TOP 1 NoticeNo, Status FROM dbo.CrmPossessionNotice WHERE BookingId = @bid AND Status IN (N'Draft', N'Sent')");
    if (active.recordset.length) {
      return res.status(409).json({ error: `Possession notice ${active.recordset[0].NoticeNo} is already ${active.recordset[0].Status} for this booking` });
    }

    await refreshPrePossessionStatus(pool, bookingId);
    const pp = await pool.request().input("bid", sql.Int, bookingId)
      .query(`SELECT TOP 1 Status FROM dbo.CrmPrePossession WHERE BookingId = @bid ORDER BY CreatedAt DESC`);
    if (!pp.recordset.length || pp.recordset[0].Status !== "Ready") {
      return res.status(400).json({ error: "Possession notice requires the pre-possession check to be Ready first" });
    }

    // OC / CC must be received for constructed units (plot/parking-only skip building OC/CC).
    const bk = await pool.request().input("bid", sql.Int, bookingId)
      .query(`SELECT TOP 1 ProjectId, ISNULL(IsParkingOnly, 0) AS IsParkingOnly,
              CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmBookingPlot bp WHERE bp.BookingId = CrmBooking.Id AND bp.Status = N'Active') THEN 1 ELSE 0 END AS IsPlotBooking
              FROM dbo.CrmBooking WHERE Id = @bid`);
    if (bk.recordset[0]?.ProjectId && !bk.recordset[0]?.IsPlotBooking && !bk.recordset[0]?.IsParkingOnly) {
      const gate = await resolveOcCcGate(pool, bookingId);
      if (!gate.received) {
        return res.status(400).json({ error: `A possession notice cannot be issued: ${OC_CC_NOT_ISSUED}.` });
      }
    }

    const noticeNo = await getNextDocNumber(pool, "PN", "PN");

    const result = await pool.request()
      .input("no",   sql.NVarChar(30), noticeNo)
      .input("bid",  sql.Int,          parseInt(b.BookingId))
      .input("odt",  sql.Date,         b.OfferedDate || null)
      .input("rdl",  sql.Date,         b.ResponseDeadline || null)
      .input("mode", sql.NVarChar(50), b.DeliveryMode || null)
      .input("note", sql.NVarChar(sql.MAX), b.Notes || null)
      .input("cb",   sql.Int,          actorId(req))
      .query(`
        INSERT INTO dbo.CrmPossessionNotice
          (NoticeNo, BookingId, OfferedDate, ResponseDeadline, DeliveryMode, Status, Notes, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@no, @bid, @odt, @rdl, @mode, 'Draft', @note, @cb, SYSDATETIME())
      `);
    res.status(201).json({ success: true, id: result.recordset[0].Id, NoticeNo: noticeNo });
  } catch (e) {
    if (e.number === 2601 || e.number === 2627) return res.status(409).json({ error: "This booking already has an active possession notice" });
    console.error("[crm-possession-notice] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /:id — only Draft notices may be deleted (Sent/Acknowledged/Disputed
// have external significance and must be retracted through the workflow).
router.delete("/:id", requirePageRight("crm-possession-notice", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id   = parseInt(req.params.id);
    const cur  = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, NoticeNo FROM dbo.CrmPossessionNotice WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Possession notice not found" });
    if (cur.recordset[0].Status !== "Draft") {
      return res.status(400).json({ error: `Only Draft notices can be deleted. Current status: '${cur.recordset[0].Status}'` });
    }
    const deleted = await pool.request().input("id", sql.Int, id)
      .query(`DELETE FROM dbo.CrmPossessionNotice WHERE Id = @id AND Status = '${CrmStatus.DRAFT}'`);
    if (!deleted.rowsAffected?.some((count) => count > 0)) return res.status(409).json({ error: "The notice status changed; reload before deleting it" });
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-possession-notice] DELETE error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// Generic PUT never accepts Status — it only ever advances via the sequential,
// forward-only action endpoints below (mark-sent/mark-acknowledged/mark-disputed),
// each recording the real-world event (a timestamp) that justifies the step.
router.put("/:id", requirePageRight("crm-possession-notice", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });

    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT BookingId, Status FROM dbo.CrmPossessionNotice WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Possession notice not found" });
    if (cur.recordset[0].Status !== CrmStatus.DRAFT) {
      return res.status(409).json({ error: `Only Draft possession notices can be edited. Current status: '${cur.recordset[0].Status}'` });
    }
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    const noteSet = "Notes" in b;
    const updated = await pool.request()
      .input("id", sql.Int, id)
      .input("odt", sql.Date, b.OfferedDate || null)
      .input("rdl", sql.Date, b.ResponseDeadline || null)
      .input("mode", sql.NVarChar(50), b.DeliveryMode || null)
      .input("note", sql.NVarChar(sql.MAX), b.Notes ?? null)
      .input("note_set", sql.Bit, noteSet ? 1 : 0)
      .input("ub", sql.Int, actorId(req))
      .query(`
        UPDATE dbo.CrmPossessionNotice SET
          OfferedDate = ISNULL(@odt, OfferedDate), ResponseDeadline = ISNULL(@rdl, ResponseDeadline),
          DeliveryMode = ISNULL(@mode, DeliveryMode),
          Notes = CASE WHEN @note_set = 1 THEN @note ELSE Notes END,
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND Status = '${CrmStatus.DRAFT}'
      `);
    if (!updated.rowsAffected?.some((count) => count > 0)) return res.status(409).json({ error: "The notice has been sent; reload before editing it" });
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-possession-notice] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/mark-sent — Draft -> Sent. Requires a DeliveryMode on record (the
// notice must actually have been dispatched some way before it can be "Sent").
router.put("/:id/mark-sent", requirePageRight("crm-possession-notice", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body || {};
    const actor = actorId(req);

    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, DeliveryMode, BookingId, NoticeNo, ResponseDeadline FROM dbo.CrmPossessionNotice WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Possession notice not found" });
    if (cur.recordset[0].Status !== CrmStatus.DRAFT) {
      return res.status(400).json({ error: `Cannot mark-sent from status '${cur.recordset[0].Status}'` });
    }
    if (!cur.recordset[0].DeliveryMode && !b.DeliveryMode) {
      return res.status(400).json({ error: "DeliveryMode is required to mark the notice sent" });
    }

    const sent = await pool.request()
      .input("id", sql.Int, id)
      .input("mode", sql.NVarChar(50), b.DeliveryMode || null)
      .input("ub", sql.Int, actor)
      .query(`
        UPDATE dbo.CrmPossessionNotice SET
          Status = 'Sent', DeliveryMode = ISNULL(@mode, DeliveryMode),
          SentAt = SYSDATETIME(), UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND Status = '${CrmStatus.DRAFT}'
      `);
    if (!sent.rowsAffected?.some((count) => count > 0)) return res.status(409).json({ error: "The notice status changed; reload before marking it sent" });
    // The customer acknowledges or disputes it on their phone (Customer Portal → Construction).
    const pn = cur.recordset[0];
    require("../services/pushNotifications").notifyBookingCustomers(pn.BookingId, "possessionOffered", { no: pn.NoticeNo, respondBy: pn.ResponseDeadline });
    res.json({ success: true, status: "Sent" });
  } catch (e) {
    console.error("[crm-possession-notice] mark-sent error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/mark-acknowledged — Sent -> Acknowledged.
router.put("/:id/mark-acknowledged", requirePageRight("crm-possession-notice", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const actor = actorId(req);

    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status FROM dbo.CrmPossessionNotice WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Possession notice not found" });
    if (cur.recordset[0].Status !== "Sent") {
      return res.status(400).json({ error: `Cannot mark-acknowledged from status '${cur.recordset[0].Status}'` });
    }

    const acknowledged = await pool.request()
      .input("id", sql.Int, id)
      .input("ub", sql.Int, actor)
      .query(`
        UPDATE dbo.CrmPossessionNotice SET
          Status = 'Acknowledged', AcknowledgedAt = SYSDATETIME(), UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND Status = 'Sent'
      `);
    if (!acknowledged.rowsAffected?.some((count) => count > 0)) return res.status(409).json({ error: "The notice response changed; reload before acknowledging it" });
    res.json({ success: true, status: "Acknowledged" });
  } catch (e) {
    console.error("[crm-possession-notice] mark-acknowledged error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/mark-disputed — Sent -> Disputed. Requires a reason.
router.put("/:id/mark-disputed", requirePageRight("crm-possession-notice", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body || {};
    const actor = actorId(req);
    if (!b.DisputeReason) return res.status(400).json({ error: "DisputeReason is required" });

    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status FROM dbo.CrmPossessionNotice WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Possession notice not found" });
    if (cur.recordset[0].Status !== "Sent") {
      return res.status(400).json({ error: `Cannot mark-disputed from status '${cur.recordset[0].Status}'` });
    }

    const acknowledged = await pool.request()
      .input("id", sql.Int, id)
      .input("reason", sql.NVarChar(sql.MAX), b.DisputeReason)
      .input("ub", sql.Int, actor)
      .query(`
        UPDATE dbo.CrmPossessionNotice SET
          Status = 'Disputed', DisputedAt = SYSDATETIME(), DisputeReason = @reason,
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND Status = 'Sent'
      `);
    if (!acknowledged.rowsAffected?.some((count) => count > 0)) return res.status(409).json({ error: "The notice response changed; reload before recording acknowledgement" });
    res.json({ success: true, status: "Disputed" });
  } catch (e) {
    console.error("[crm-possession-notice] mark-disputed error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/retract-dispute — Disputed -> Draft. Allows staff to address the
// customer's concern and re-issue the notice. Without this, a Disputed notice
// permanently blocks the booking from reaching Handover.
router.put("/:id/retract-dispute", requirePageRight("crm-possession-notice", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body || {};
    if (!b.RetractReason?.trim()) {
      return res.status(400).json({ error: "RetractReason is required — document how the dispute was resolved" });
    }

    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status FROM dbo.CrmPossessionNotice WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Possession notice not found" });
    if (cur.recordset[0].Status !== "Disputed") {
      return res.status(400).json({ error: `Can only retract a Disputed notice (current status: '${cur.recordset[0].Status}')` });
    }

    const retracted = await pool.request()
      .input("id", sql.Int, id)
      .input("reason", sql.NVarChar(sql.MAX), b.RetractReason.trim())
      .input("ub", sql.Int, actorId(req))
      .query(`
        UPDATE dbo.CrmPossessionNotice SET
          Status = '${CrmStatus.DRAFT}', DisputedAt = NULL, DisputeReason = NULL,
          Notes = ISNULL(Notes + CHAR(10), '') + 'Dispute retracted: ' + @reason,
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND Status = 'Disputed'
      `);
    if (!retracted.rowsAffected?.some((count) => count > 0)) return res.status(409).json({ error: "The notice status changed; reload before retracting the dispute" });
    res.json({ success: true, status: CrmStatus.DRAFT });
  } catch (e) {
    console.error("[crm-possession-notice] retract-dispute error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Staff proxy actions for non-portal customers ───────────────────────────
const PROXY_METHODS_PN = ["Phone", "InPerson", "Email", "WhatsApp", "Other"];

// PUT /:id/proxy-acknowledge — record that the customer acknowledged the
// possession notice without using the portal.
router.put("/:id/proxy-acknowledge", requirePageRight("crm-possession-notice", "edit"), async (req, res) => {
  try {
    const pool  = getPool();
    const id    = parseInt(req.params.id);
    const { ProxyMethod, ProxyRemarks } = req.body;

    if (!ProxyMethod || !PROXY_METHODS_PN.includes(ProxyMethod)) {
      return res.status(400).json({ error: `ProxyMethod is required. Must be one of: ${PROXY_METHODS_PN.join(", ")}` });
    }
    if (!ProxyRemarks?.trim()) return res.status(400).json({ error: "ProxyRemarks are required" });

    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, NoticeNo FROM dbo.CrmPossessionNotice WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Possession notice not found" });
    if (cur.recordset[0].Status !== "Sent") {
      return res.status(400).json({ error: `Can only record acknowledgement for a Sent notice (current: '${cur.recordset[0].Status}')` });
    }

    const proxyNote = `[Acknowledged via ${ProxyMethod} — recorded by staff] ${ProxyRemarks.trim()}`;
    const disputed = await pool.request()
      .input("id",   sql.Int, id)
      .input("note", sql.NVarChar(sql.MAX), proxyNote)
      .input("ub",   sql.Int, actorId(req))
      .query(`
        UPDATE dbo.CrmPossessionNotice SET
          Status = 'Acknowledged', AcknowledgedAt = SYSDATETIME(),
          Notes = ISNULL(Notes + CHAR(10), '') + @note,
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND Status = 'Sent'
      `);
    if (!disputed.rowsAffected?.some((count) => count > 0)) return res.status(409).json({ error: "The notice response changed; reload before recording the dispute" });

    res.json({ success: true, status: "Acknowledged" });
  } catch (e) {
    console.error("[crm-possession-notice] proxy-acknowledge error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/proxy-dispute — record that the customer disputed the possession
// notice without using the portal.
router.put("/:id/proxy-dispute", requirePageRight("crm-possession-notice", "edit"), async (req, res) => {
  try {
    const pool  = getPool();
    const id    = parseInt(req.params.id);
    const { ProxyMethod, ProxyRemarks } = req.body;

    if (!ProxyMethod || !PROXY_METHODS_PN.includes(ProxyMethod)) {
      return res.status(400).json({ error: `ProxyMethod is required. Must be one of: ${PROXY_METHODS_PN.join(", ")}` });
    }
    if (!ProxyRemarks?.trim()) return res.status(400).json({ error: "ProxyRemarks (customer's dispute reason) are required" });

    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, NoticeNo FROM dbo.CrmPossessionNotice WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Possession notice not found" });
    if (cur.recordset[0].Status !== "Sent") {
      return res.status(400).json({ error: `Can only record a dispute for a Sent notice (current: '${cur.recordset[0].Status}')` });
    }

    const disputed = await pool.request()
      .input("id",     sql.Int, id)
      .input("reason", sql.NVarChar(sql.MAX), `[via ${ProxyMethod}] ${ProxyRemarks.trim()}`)
      .input("ub",     sql.Int, actorId(req))
      .query(`
        UPDATE dbo.CrmPossessionNotice SET
          Status = 'Disputed', DisputedAt = SYSDATETIME(),
          DisputeReason = @reason,
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND Status = 'Sent'
      `);
    if (!disputed.rowsAffected?.some((count) => count > 0)) return res.status(409).json({ error: "The notice response changed; reload before recording the dispute" });

    res.json({ success: true, status: "Disputed" });
  } catch (e) {
    console.error("[crm-possession-notice] proxy-dispute error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
