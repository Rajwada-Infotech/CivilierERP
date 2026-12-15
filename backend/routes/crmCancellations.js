const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const { CrmStatus, DEAD_BOOKING_STATUSES, DEAD_BOOKING_SQL, REFUND_DUE_STOPPED_SQL, REFUND_CLOSED_SQL, CANCELLATION_DROPPED_SQL, REFUND_DUE_DAYS_DEFAULT } = require("../constants/crmStatuses");
const { returnLeadToPool } = require("../services/saHandoff");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { reversePostingBySource } = require("../services/generalLedger");
// Project access: a cancellation belongs to its booking's project.
const { projectParamGuard, projectPredicate, projectAllowed, assertBookingAllowed } = require("../services/projectScope");
router.param("id", projectParamGuard("SELECT b.ProjectId FROM dbo.CrmCancellation c JOIN dbo.CrmBooking b ON b.Id = c.BookingId WHERE c.Id = @id"));
// A policy slab: a project-restricted user works only their projects' slabs (an all-projects slab is outside every scope).
router.param("pid", projectParamGuard("SELECT ProjectId FROM dbo.CrmCancellationPolicy WHERE Id = @id"));
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { validateBody } = require("../middleware/validateRequest");
const { crmCancellationCreateSchema } = require("../validation/crmCancellationSchemas");
const { actorId, requireUserEmail } = require("../services/saAccess");
const { assertBookingProjectScope } = require("../services/assertBookingProjectScope");

const { getNextDocNumber } = require("../services/docNumber");
const { applyPagination } = require("../services/crmListPagination");
// Approve/reject is gated to admin/super_admin/marketing_head via this shared
// engine — same mechanism BOQ/Purchase Orders/etc. use — instead of any
// editor being able to self-approve a cancellation/refund on this page.
const { transition: approvalTransition, writeAuditLog } = require("../services/approvalService");
const { requireActiveBooking, releaseBookingInventoryLines } = require("../services/crmWorkflowGuards");
const { releaseAllParkingForBooking } = require("./crmParking");
const { emitNotification } = require("../services/notify");
const { getIo } = require("../socket");
const { findActiveHold, releaseHold } = require("../services/crmHoldService");
const { advanceApplicationStatus } = require("../services/crmApplicationWorkflow");

router.use(authMiddleware);

// The set of company banks THIS booking's real payments actually landed in
// (milestone receipts + on-account deposits, wherever DepositBankId is set).
// Feeds the refund's own bank default: "the same account, same" only makes
// sense to auto-apply when every payment agrees on one bank — a booking
// whose milestones landed across more than one company bank has no single
// "same account" answer, so the frontend forces an explicit pick instead of
// guessing.
const DEPOSIT_BANKS_FOR_BOOKING = `
  (SELECT r.DepositBankId FROM dbo.CrmPaymentReceipt r
     JOIN dbo.CrmPaymentMilestone m ON m.Id = r.MilestoneId
     WHERE m.BookingId = b.Id AND r.DepositBankId IS NOT NULL
   UNION ALL
   SELECT DepositBankId FROM dbo.CrmOnAccountPayment WHERE BookingId = b.Id AND DepositBankId IS NOT NULL) x
`;

// The single hard fallback deduction % when no CrmCancellationPolicy slab
// matches. It was read from an AppSetting row, but dbo.AppSetting does not
// exist in every deployment — the raw query threw, 500-ing /policy and
// POST / for any project without a configured slab (and the intended 10%
// default was never reached). Now: try the setting, fall back to 10 on any
// failure (missing table included).
async function resolveDefaultDeductionPct(pool) {
  try {
    const r = await pool.request()
      .query("SELECT TOP 1 Value FROM dbo.AppSetting WHERE [Key] = 'CancellationDefaultPct'");
    // No policy and no setting: no charge (user, 2026-11-12: the default is 0%, not 10%).
    const v = r.recordset.length ? parseFloat(r.recordset[0].Value) : NaN;
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

// A cancellation's latest refund request, and when that refund counts as overdue: one rule for the list's flag,
// its "overdue refunds" filter and the count.
const LATEST_REFUND = `(
    SELECT TOP 1 r.Id, r.RefundNo, r.Status, r.NetAmount, r.RefundDueDate
    FROM dbo.CrmRefund r
    WHERE r.SourceCancellationId = c.Id
    ORDER BY r.Id DESC
  )`;
const refundOverdue = (lr) =>
  `${lr}.RefundDueDate IS NOT NULL AND ISNULL(${lr}.Status,'') NOT IN ${REFUND_DUE_STOPPED_SQL} AND CAST(SYSDATETIME() AS DATE) > ${lr}.RefundDueDate`;
const REFUND_OVERDUE_EXISTS = `EXISTS (SELECT 1 FROM ${LATEST_REFUND} lro WHERE ${refundOverdue("lro")})`;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const CANCEL_SELECT = `
  SELECT
    c.Id, c.CancellationNo, c.BookingId, c.RequestedDate, c.Reason, c.AmountPaidTillDate,
    c.DeductionPercent, c.DeductionAmount, c.RefundAmount, c.Status,
    c.RequestedBy, c.ApprovedBy, c.ApprovedAt, c.RefundDate, c.RefundMode,
    c.RefundRef, c.RefundBankId, c.Notes, c.CreatedAt, c.UpdatedAt,
    b.BookingNo,
    COALESCE(bn.UnitNo,      b.UnitNo)      AS UnitNo,
    COALESCE(bn.ProjectName, b.ProjectName) AS ProjectName,
    b.ProjectId, COALESCE(NULLIF(b.GrandTotal, 0), b.TotalValue) AS TotalValue, b.AssignedTo,
    b.ApplicationId, a.ApplicantName, a.Mobile,
    rb.name AS RequestedByName, ab.name AS ApprovedByName,
    -- Settlement/refund is no longer tracked on CrmCancellation — the money
    -- side moved to the general-purpose Refund page (dbo.CrmRefund). These
    -- are DERIVED for the Cancellations list: the held credit parked at
    -- approval (hc), and the latest linked refund request (lr).
    hc.Id AS HeldOnAccountId, hc.Amount AS HeldAmount, hc.AppliedAmount AS HeldApplied,
    lr.Id AS RefundId, lr.RefundNo, lr.Status AS RefundStatus,
    lr.NetAmount AS RefundNetAmount, lr.RefundDueDate,
    CASE
      WHEN hc.Id IS NULL THEN NULL
      WHEN hc.Status = 'Applied' OR hc.AppliedAmount >= hc.Amount THEN 'Settled'
      ELSE 'RefundPending'
    END AS SettlementStatus,
    CASE WHEN ${refundOverdue("lr")} THEN 1 ELSE 0 END AS IsRefundOverdue,
    CASE
      WHEN lr.RefundDueDate IS NOT NULL AND ISNULL(lr.Status,'') <> 'Paid'
      THEN DATEDIFF(day, CAST(SYSDATETIME() AS DATE), lr.RefundDueDate)
      ELSE NULL
    END AS RefundDaysRemaining,
    (SELECT COUNT(DISTINCT x.DepositBankId) FROM ${DEPOSIT_BANKS_FOR_BOOKING}) AS DistinctDepositBankCount,
    (SELECT TOP 1 x.DepositBankId FROM ${DEPOSIT_BANKS_FOR_BOOKING}) AS SingleDepositBankId,
    rj.RejectionNote, rj.RejectedAt
  FROM dbo.CrmCancellation c
  JOIN  dbo.CrmBooking b     ON b.Id = c.BookingId
  JOIN  dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
  LEFT JOIN dbo.Users rb ON rb.id = c.RequestedBy
  LEFT JOIN dbo.Users ab ON ab.id = c.ApprovedBy
  OUTER APPLY (
    SELECT TOP 1 oa.Id, oa.Amount, oa.AppliedAmount, oa.Status
    FROM dbo.CrmOnAccountPayment oa
    WHERE oa.HeldSourceType = 'Cancellation' AND oa.HeldSourceRefId = c.Id
    ORDER BY oa.Id DESC
  ) hc
  OUTER APPLY ${LATEST_REFUND} lr
  OUTER APPLY (
    SELECT TOP 1 al.Note AS RejectionNote, al.ActionAt AS RejectedAt
    FROM dbo.ApprovalAuditLog al
    WHERE al.TableName = 'CrmCancellation' AND al.RecordId = c.Id AND al.ActionStatus IN ('Rejected', 'Withdrawn')
    ORDER BY al.ActionAt DESC, al.Id DESC
  ) rj
`;

// ── The cancellation policy for a booking ─────────────────────────────────────
// The one place the slab is chosen: active slabs for the booking's project first, then the ones for all projects; the
// slab whose days-since-booking range holds the booking. Its charge % and refund due days; with no slab, the default
// charge (resolveDefaultDeductionPct) and REFUND_DUE_DAYS_DEFAULT.
async function resolveCancellationPolicy(pool, projectId, bookingDate) {
  const daysSinceBooking = bookingDate ? Math.floor((Date.now() - new Date(bookingDate).getTime()) / 86_400_000) : 0;
  const slab = (await pool.request()
    .input("pid", sql.Int, projectId != null ? projectId : null).input("days", sql.Int, daysSinceBooking)
    .query(`
      SELECT TOP 1 Id, ProjectId, PolicyName, DaysFromBookingMin, DaysFromBookingMax, DeductionPercent, RefundDueDays, Notes
      FROM dbo.CrmCancellationPolicy
      WHERE IsActive = 1
        AND @days >= DaysFromBookingMin
        AND (DaysFromBookingMax IS NULL OR @days <= DaysFromBookingMax)
        AND (ProjectId = @pid OR ProjectId IS NULL)
      ORDER BY CASE WHEN ProjectId = @pid THEN 0 ELSE 1 END, DaysFromBookingMin DESC
    `)).recordset[0];
  if (slab) return { ...slab, DeductionPercent: Number(slab.DeductionPercent), RefundDueDays: slab.RefundDueDays ?? REFUND_DUE_DAYS_DEFAULT, daysSinceBooking, source: "policy" };
  return { DeductionPercent: await resolveDefaultDeductionPct(pool), RefundDueDays: REFUND_DUE_DAYS_DEFAULT, daysSinceBooking, source: "default" };
}

// GET /policy — returns the applicable cancellation penalty slab for a given
// project and booking date. Called by the frontend when a booking is selected
// in the Request Cancellation dialog so staff see the policy before submitting.
//
// Priority:  1. Project-specific slab (ProjectId = bookingId's project)
//            2. Global slab (ProjectId IS NULL)
//            3. AppSetting 'CancellationDefaultPct' (single hard fallback)
//            4. 0 % (no charge) if nothing is configured at all
//
// The "days since booking" calculation uses today's date vs. BookingDate so
// the slab shown is the one that will actually apply at submission time.
router.get("/policy", requirePageRight("crm-cancellations", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { bookingId } = req.query;
    if (!bookingId) return res.status(400).json({ error: "bookingId is required" });

    const allowed = await assertBookingProjectScope(req, res, bookingId);
    if (allowed === false) return;

    const bkgRow = await pool.request().input("bid", sql.Int, parseInt(bookingId))
      .query(`SELECT ProjectId, BookingDate FROM dbo.CrmBooking WHERE Id = @bid AND IsActive = 1 AND Status NOT IN ${DEAD_BOOKING_SQL}`);
    if (!bkgRow.recordset.length) return res.status(404).json({ error: "Booking not found or not eligible for cancellation" });
    // The booking comes in the query string, which the path guards don't see.
    if (!projectAllowed(req.projectScope, bkgRow.recordset[0].ProjectId)) return res.status(403).json({ error: "You don't have access to this project." });

    const { ProjectId, BookingDate } = bkgRow.recordset[0];
    res.json(await resolveCancellationPolicy(pool, ProjectId, BookingDate));
  } catch (e) {
    console.error("[crm-cancellations] GET /policy error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// The list's sortable columns: sortKey → ORDER BY expression.
// ── Cancellation Policy (the screen) ─────────────────────────────────────────
// The slabs: for one project or all projects, a days-since-booking range, the charge % and the refund due days.
// Changing a slab affects requests raised afterwards; a request keeps the figures it was raised with.
const POLICY_SELECT = `
  SELECT p.Id, p.ProjectId, pr.name AS ProjectName, p.PolicyName, p.DaysFromBookingMin, p.DaysFromBookingMax,
         p.DeductionPercent, p.RefundDueDays, p.Notes, p.IsActive, p.CreatedAt, p.UpdatedAt, u.name AS CreatedByName
  FROM dbo.CrmCancellationPolicy p
  LEFT JOIN dbo.enterprise pr ON pr.id = p.ProjectId
  LEFT JOIN dbo.Users u ON u.id = p.CreatedBy`;
function readPolicyBody(b) {
  const num = (v) => (v === null || v === undefined || String(v).trim() === "" ? null : Number(v));
  const p = {
    ProjectId: num(b.ProjectId), PolicyName: String(b.PolicyName || "").trim(), Notes: String(b.Notes || "").trim() || null,
    DaysFromBookingMin: num(b.DaysFromBookingMin) ?? 0, DaysFromBookingMax: num(b.DaysFromBookingMax),
    DeductionPercent: num(b.DeductionPercent), RefundDueDays: num(b.RefundDueDays),
  };
  if (!p.PolicyName) return { error: "Give the slab a name." };
  if (!Number.isInteger(p.DaysFromBookingMin) || p.DaysFromBookingMin < 0) return { error: "The days from booking must start at 0 or more." };
  if (p.DaysFromBookingMax != null && (!Number.isInteger(p.DaysFromBookingMax) || p.DaysFromBookingMax < p.DaysFromBookingMin)) return { error: "The days range must end at or after where it starts." };
  if (p.DeductionPercent == null || !(p.DeductionPercent >= 0 && p.DeductionPercent <= 100)) return { error: "The charge must be between 0 and 100%." };
  if (p.RefundDueDays != null && !(Number.isInteger(p.RefundDueDays) && p.RefundDueDays >= 1 && p.RefundDueDays <= 365)) return { error: "The refund due days must be between 1 and 365." };
  return { p };
}
// Two active slabs for the same project (or both for all projects) may not cover the same days.
async function overlappingSlab(pool, p, exceptId = null) {
  return (await pool.request()
    .input("pid", sql.Int, p.ProjectId).input("min", sql.Int, p.DaysFromBookingMin).input("max", sql.Int, p.DaysFromBookingMax).input("ex", sql.Int, exceptId)
    .query(`SELECT TOP 1 PolicyName, DaysFromBookingMin, DaysFromBookingMax FROM dbo.CrmCancellationPolicy
            WHERE IsActive = 1 AND (@ex IS NULL OR Id <> @ex)
              AND ((ProjectId IS NULL AND @pid IS NULL) OR ProjectId = @pid)
              AND DaysFromBookingMin <= ISNULL(@max, 2147483647) AND ISNULL(DaysFromBookingMax, 2147483647) >= @min`)).recordset[0];
}
const overlapError = (o) => `It overlaps the slab "${o.PolicyName}" (${o.DaysFromBookingMin}–${o.DaysFromBookingMax ?? "∞"} days).`;

router.get("/policies", requirePageRight("crm-cancellations", "view"), async (req, res) => {
  try {
    const scoped = req.projectScope ? ` WHERE p.ProjectId IS NULL${projectPredicate(req.projectScope, "p.ProjectId", " OR")}` : "";
    const rows = (await getPool().request().query(`${POLICY_SELECT}${scoped} ORDER BY p.IsActive DESC, CASE WHEN p.ProjectId IS NULL THEN 1 ELSE 0 END, pr.name, p.DaysFromBookingMin`)).recordset;
    res.json({ rows, defaults: { refundDueDays: REFUND_DUE_DAYS_DEFAULT, deductionPercent: await resolveDefaultDeductionPct(getPool()) } });
  } catch (e) {
    console.error("[crm-cancellations] GET /policies error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});
router.post("/policies", requirePageRight("crm-cancellations", "edit"), async (req, res) => {
  try {
    const { p, error } = readPolicyBody(req.body || {});
    if (error) return res.status(400).json({ error });
    if (!projectAllowed(req.projectScope, p.ProjectId)) return res.status(403).json({ error: "You don't have access to this project." });
    const pool = getPool();
    const o = await overlappingSlab(pool, p);
    if (o) return res.status(409).json({ error: overlapError(o) });
    const id = (await pool.request()
      .input("pid", sql.Int, p.ProjectId).input("name", sql.NVarChar(200), p.PolicyName).input("min", sql.Int, p.DaysFromBookingMin).input("max", sql.Int, p.DaysFromBookingMax)
      .input("pct", sql.Decimal(5, 2), p.DeductionPercent).input("due", sql.Int, p.RefundDueDays).input("notes", sql.NVarChar(500), p.Notes).input("by", sql.Int, actorId(req))
      .query(`INSERT INTO dbo.CrmCancellationPolicy (ProjectId, PolicyName, DaysFromBookingMin, DaysFromBookingMax, DeductionPercent, RefundDueDays, Notes, IsActive, CreatedBy, CreatedAt)
              OUTPUT INSERTED.Id VALUES (@pid, @name, @min, @max, @pct, @due, @notes, 1, @by, SYSDATETIME())`)).recordset[0].Id;
    res.status(201).json({ success: true, id });
  } catch (e) {
    console.error("[crm-cancellations] POST /policies error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});
router.put("/policies/:pid", requirePageRight("crm-cancellations", "edit"), async (req, res) => {
  try {
    const id = parseId(req.params.pid);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const pool = getPool();
    const cur = (await pool.request().input("id", sql.Int, id).query("SELECT IsActive FROM dbo.CrmCancellationPolicy WHERE Id = @id")).recordset[0];
    if (!cur) return res.status(404).json({ error: "Slab not found" });
    const b = req.body || {};
    // Switching a slab off (or back on) on its own.
    if (Object.keys(b).length === 1 && Object.hasOwn(b, "IsActive")) {
      if (b.IsActive) {
        const row = (await pool.request().input("id", sql.Int, id).query("SELECT * FROM dbo.CrmCancellationPolicy WHERE Id = @id")).recordset[0];
        const o = await overlappingSlab(pool, row, id);
        if (o) return res.status(409).json({ error: overlapError(o) });
      }
      await pool.request().input("id", sql.Int, id).input("on", sql.Bit, b.IsActive ? 1 : 0)
        .query("UPDATE dbo.CrmCancellationPolicy SET IsActive = @on, UpdatedAt = SYSDATETIME() WHERE Id = @id");
      return res.json({ success: true });
    }
    const { p, error } = readPolicyBody(b);
    if (error) return res.status(400).json({ error });
    if (!projectAllowed(req.projectScope, p.ProjectId)) return res.status(403).json({ error: "You don't have access to this project." });
    if (cur.IsActive) {
      const o = await overlappingSlab(pool, p, id);
      if (o) return res.status(409).json({ error: overlapError(o) });
    }
    await pool.request().input("id", sql.Int, id)
      .input("pid", sql.Int, p.ProjectId).input("name", sql.NVarChar(200), p.PolicyName).input("min", sql.Int, p.DaysFromBookingMin).input("max", sql.Int, p.DaysFromBookingMax)
      .input("pct", sql.Decimal(5, 2), p.DeductionPercent).input("due", sql.Int, p.RefundDueDays).input("notes", sql.NVarChar(500), p.Notes)
      .query(`UPDATE dbo.CrmCancellationPolicy SET ProjectId = @pid, PolicyName = @name, DaysFromBookingMin = @min, DaysFromBookingMax = @max,
                DeductionPercent = @pct, RefundDueDays = @due, Notes = @notes, UpdatedAt = SYSDATETIME() WHERE Id = @id`);
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-cancellations] PUT /policies error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

const CANCEL_SORT = {
  CreatedAt: "c.CreatedAt",
  RequestedDate: "c.RequestedDate",
  CancellationNo: "c.CancellationNo",
  BookingNo: "b.BookingNo",
  ApplicantName: "a.ApplicantName",
  ProjectName: "COALESCE(bn.ProjectName, b.ProjectName)",
  AmountPaidTillDate: "c.AmountPaidTillDate",
  DeductionPercent: "c.DeductionPercent",
  Status: "c.Status",
};

// GET / — all cancellation requests
router.get("/", requirePageRight("crm-cancellations", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { status, search } = req.query;
    const companyId = req.query.companyId ? parseInt(req.query.companyId, 10) : null;
    const projectId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
    const blockId = req.query.blockId ? parseInt(req.query.blockId, 10) : null;
    // One set of conditions for the rows, the total and the counts by status (the total ignored the user's projects).
    const reqs = [pool.request(), pool.request(), pool.request(), pool.request()];
    const req0 = reqs[0];
    const bind = (name, type, value) => reqs.forEach((r) => r.input(name, type, value));
    const conds = [];
    if (req.projectScope) conds.push(projectPredicate(req.projectScope, "b.ProjectId", "").trim());
    if (companyId) { bind("companyId", sql.Int, companyId); conds.push("b.CompanyId = @companyId"); }
    if (projectId) { bind("projectId", sql.Int, projectId); conds.push("b.ProjectId = @projectId"); }
    if (blockId) { bind("blockId", sql.Int, blockId); conds.push("b.BlockId = @blockId"); }
    if (search) {
      bind("search", sql.NVarChar(200), `%${search}%`);
      conds.push("(a.ApplicantName LIKE @search OR b.BookingNo LIKE @search OR c.CancellationNo LIKE @search)");
    }
    // Requested between two dates (either end optional), and only those whose refund is overdue.
    if (ISO_DATE.test(req.query.dateFrom || "")) { bind("dateFrom", sql.Date, req.query.dateFrom); conds.push("c.RequestedDate >= @dateFrom"); }
    if (ISO_DATE.test(req.query.dateTo || "")) { bind("dateTo", sql.Date, req.query.dateTo); conds.push("c.RequestedDate < DATEADD(day, 1, @dateTo)"); }
    if (req.query.refundOverdue === "1") conds.push(REFUND_OVERDUE_EXISTS);
    const countsWhere = conds.length ? "WHERE " + conds.join(" AND ") : "";
    if (status) { bind("st", sql.NVarChar(30), status); conds.push("c.Status = @st"); }
    const where = conds.length ? "WHERE " + conds.join(" AND ") : "";
    const SELECT_WITH_BLOCK = `${CANCEL_SELECT} LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId`;
    const sortCol = Object.hasOwn(CANCEL_SORT, req.query.sortKey) ? CANCEL_SORT[req.query.sortKey] : CANCEL_SORT.CreatedAt;
    const dir = req.query.sortDir === "asc" ? "ASC" : "DESC";
    const ORDER = `ORDER BY ${sortCol} ${dir}, c.Id DESC`;

    // No page: every matching row (the Excel export, and callers that read the whole list).
    if (!req.query.page) {
      const result = await req0.query(`${SELECT_WITH_BLOCK} ${where} ${ORDER}`);
      return res.json(result.recordset);
    }

    const { page, pageSize, offset } = applyPagination(req);
    req0.input("offset", sql.Int, offset);
    req0.input("pageSize", sql.Int, pageSize);
    const FROM = `FROM dbo.CrmCancellation c
          JOIN dbo.CrmBooking b ON b.Id = c.BookingId
          JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
          LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId`;
    const [result, countResult, statusResult, overdueResult] = await Promise.all([
      req0.query(`${SELECT_WITH_BLOCK} ${where} ${ORDER} OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`),
      // the total, and the paid-till-date across the same rows for the totals strip
      reqs[1].query(`SELECT COUNT(*) AS total, ISNULL(SUM(c.AmountPaidTillDate), 0) AS paidTillDate ${FROM} ${where}`),
      reqs[2].query(`SELECT c.Status, COUNT(*) AS n ${FROM} ${countsWhere} GROUP BY c.Status`),
      // how many of the listed ones have an overdue refund (an aggregate can't hold the subquery, so its own count)
      reqs[3].query(`SELECT COUNT(*) AS n ${FROM} ${where ? `${where} AND` : "WHERE"} ${REFUND_OVERDUE_EXISTS}`),
    ]);
    const statusCounts = Object.fromEntries(statusResult.recordset.map((r) => [r.Status, r.n]));
    res.json({
      rows: result.recordset, total: countResult.recordset[0].total, page, pageSize, statusCounts,
      summary: { paidTillDate: countResult.recordset[0].paidTillDate, refundsOverdue: overdueResult.recordset[0].n },
    });
  } catch (e) {
    console.error("[crm-cancellations] GET error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /bookings — live bookings in the user's projects with no cancellation open, for the request form (it used to
// read the Bookings page's own list: its right, and every project).
router.get("/bookings", requirePageRight("crm-cancellations", "create"), async (req, res) => {
  try {
    const r = await getPool().request().query(`
      SELECT b.Id, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
      WHERE b.IsActive = 1 AND b.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmCancellation c WHERE c.BookingId = b.Id AND c.Status IN ('Pending', 'FinancePending', 'Approved'))${projectPredicate(req.projectScope, "b.ProjectId")}
      ORDER BY b.CreatedAt DESC`);
    res.json(r.recordset);
  } catch (e) {
    console.error("[crm-cancellations] GET /bookings error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /:id — one cancellation with everything its record page shows (the same columns as the list).
// The id param guard above keeps it to the user's projects.
router.get("/:id", requirePageRight("crm-cancellations", "view"), async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid cancellation id" });
    const r = await getPool().request().input("id", sql.Int, id).query(`${CANCEL_SELECT} WHERE c.Id = @id`);
    if (!r.recordset.length) return res.status(404).json({ error: "Cancellation not found" });
    res.json(r.recordset[0]);
  } catch (e) {
    console.error("[crm-cancellations] GET /:id error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST / — request a cancellation; auto-computes refund from paid milestones
//
// Workflow guard: once the sales deed is Registered, the unit is legally
// conveyed — a simple refund-and-release cancellation is no longer the
// correct instrument (that needs a formal deed-cancellation/deed-of-
// rescission process, not this flow). Blocked here rather than silently
// letting staff "cancel" a booking whose title has already legally passed.
router.post("/", requirePageRight("crm-cancellations", "create"), validateBody(crmCancellationCreateSchema), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    if (!b.BookingId) return res.status(400).json({ error: "BookingId is required" });
    const bookingId = parseInt(b.BookingId);
    // The booking is named in the body: the path guards don't see it.
    if (!(await assertBookingAllowed(req, res, bookingId))) return;

    const allowed = await assertBookingProjectScope(req, res, bookingId);
    if (allowed === false) return;

    const activeErr = await requireActiveBooking(pool, bookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    const villaOnLand = await require("../services/villaLand").villaBookedOnLandOf(pool, bookingId);
    if (villaOnLand) return res.status(409).json({ error: `The villa built on this land is booked (${villaOnLand}). Cancel the villa booking first — the land can't be cancelled from under it.` });

    // Explicit duplicate guard — clearer error than relying on a DB UNIQUE catch.
    const existingCancel = await pool.request().input("bid", sql.Int, bookingId)
      .query(`SELECT TOP 1 CancellationNo, Status FROM dbo.CrmCancellation WHERE BookingId = @bid AND Status NOT IN ${CANCELLATION_DROPPED_SQL}`);
    if (existingCancel.recordset.length) {
      const ex = existingCancel.recordset[0];
      return res.status(409).json({ error: `A cancellation request (${ex.CancellationNo}) already exists for this booking and is currently ${ex.Status}` });
    }

    const deed = await pool.request().input("bid", sql.Int, bookingId)
      .query(`SELECT TOP 1 Status FROM dbo.CrmSalesDeed WHERE BookingId = @bid ORDER BY CreatedAt DESC`);
    if (deed.recordset.length && deed.recordset[0].Status === CrmStatus.REGISTERED) {
      return res.status(400).json({ error: "This booking's sales deed is already Registered — a legal deed-cancellation process is required, not a standard cancellation request" });
    }

    // The charge % and the refund due days come from the booking's policy slab (resolveCancellationPolicy); staff may
    // override the charge (0-100). Both are kept on the request.
    const bkgMeta = (await pool.request().input("bid", sql.Int, bookingId).query("SELECT ProjectId, BookingDate FROM dbo.CrmBooking WHERE Id = @bid")).recordset[0] || {};
    const policy = await resolveCancellationPolicy(pool, bkgMeta.ProjectId, bkgMeta.BookingDate);
    let deductionPct = policy.DeductionPercent;
    if (b.DeductionPercent != null && String(b.DeductionPercent).trim() !== "") {
      deductionPct = parseFloat(b.DeductionPercent);
      if (!Number.isFinite(deductionPct) || deductionPct < 0 || deductionPct > 100) {
        return res.status(400).json({ error: "DeductionPercent must be a number between 0 and 100" });
      }
    }
    // The resolved deduction % is REMEMBERED on the request but NOT taken now.
    // The full paid amount is what gets parked as 'Held' credit on approval;
    // the deduction is only applied later, and only if the customer chooses a
    // refund (not a re-booking) — that logic lives on the Refund page
    // (dbo.CrmRefund). So AmountPaidTillDate = RefundAmount = gross, and
    // DeductionAmount stays 0 on the cancellation record.
    const cancellationNo = await getNextDocNumber(pool, "CXL", "CXL");
    const createTx = pool.transaction();
    await createTx.begin();
    let result;
    let totalPaid = 0;
    try {
      // The earlier checks are for fast feedback. Serialize the final check
      // and insert so concurrent requests cannot create duplicate live cases.
      const lockedBooking = await createTx.request().input("bid", sql.Int, bookingId).query(`
        SELECT Status, IsActive FROM dbo.CrmBooking WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid
      `);
      if (!lockedBooking.recordset.length) throw Object.assign(new Error("Booking not found"), { status: 404 });
      if (!lockedBooking.recordset[0].IsActive || DEAD_BOOKING_STATUSES.includes(lockedBooking.recordset[0].Status)) {
        throw Object.assign(new Error("This booking is no longer active"), { status: 409 });
      }
      const lockedVillaOnLand = await require("../services/villaLand").villaBookedOnLandOf(createTx, bookingId);
      if (lockedVillaOnLand) {
        throw Object.assign(new Error(`The villa built on this land is booked (${lockedVillaOnLand}). Cancel the villa booking first — the land can't be cancelled from under it.`), { status: 409 });
      }
      const registeredDeed = (await createTx.request().input("bid", sql.Int, bookingId).query(`
        SELECT TOP 1 DeedNo FROM dbo.CrmSalesDeed WHERE BookingId = @bid AND Status = '${CrmStatus.REGISTERED}'
        ORDER BY CreatedAt DESC
      `)).recordset[0];
      if (registeredDeed) {
        throw Object.assign(new Error("This booking's sales deed is already registered; a legal deed-cancellation process is required."), { status: 409 });
      }
      const openResale = (await createTx.request().input("bid", sql.Int, bookingId).query(`
        SELECT TOP 1 Id, Kind, Status FROM dbo.CrmUnitResale
        WHERE IsActive = 1 AND Status IN ('Draft', 'Pending', 'Approved')
          AND (FromBookingId = @bid OR CHARINDEX(',' + CAST(@bid AS VARCHAR(20)) + ',', ',' + ISNULL(BookingIds, '') + ',') > 0)
      `)).recordset[0];
      if (openResale) {
        throw Object.assign(new Error(`Cannot request cancellation while ${openResale.Kind === "BuyBack" ? "buy-back" : "resale"} #${openResale.Id} is ${openResale.Status}; finish or reject that case first.`), { status: 409 });
      }
      const incomingTransfer = (await createTx.request().input("bid", sql.Int, bookingId).query(`
        SELECT TOP 1 Id FROM dbo.CrmRebookingTransfer WITH (UPDLOCK, HOLDLOCK)
        WHERE ToBookingId = @bid AND Status NOT IN ('Rejected', 'Applied')
      `)).recordset[0];
      if (incomingTransfer) {
        throw Object.assign(new Error(`Cannot request cancellation while incoming re-booking transfer #${incomingTransfer.Id} is open; finish or reject it first.`), { status: 409 });
      }
      // A unit change still open on this booking (as its old or its new booking) is finished or withdrawn first.
      const openChange = await require("../services/crmEntityCreation").openUnitChangeOn(createTx, bookingId);
      if (openChange) throw Object.assign(new Error(`Unit change ${openChange.RequestNo} is open on this booking. Withdraw or finish it first.`), { status: 409 });
      const duplicate = (await createTx.request().input("bid", sql.Int, bookingId).query(`
        SELECT TOP 1 CancellationNo, Status FROM dbo.CrmCancellation WITH (UPDLOCK, HOLDLOCK)
        WHERE BookingId = @bid AND Status NOT IN ${CANCELLATION_DROPPED_SQL}
      `)).recordset[0];
      if (duplicate) {
        throw Object.assign(new Error(`A cancellation request (${duplicate.CancellationNo}) already exists for this booking and is currently ${duplicate.Status}`), { status: 409 });
      }
      // Payment posting uses this booking row as its mutex. Measure the paid
      // amount only after acquiring it so the pending case and response share
      // a consistent snapshot with any concurrent receipt posting.
      totalPaid = (await createTx.request().input("bid", sql.Int, bookingId).query(`
        SELECT
          (SELECT ISNULL(SUM(AmountPaid), 0) FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid) +
          (SELECT ISNULL(SUM(CASE WHEN ISNULL(Status,'') NOT IN ('Bounced','Held','Void','Cancelled','Refunded') AND Amount > ISNULL(AppliedAmount,0)
            THEN Amount - ISNULL(AppliedAmount,0) ELSE 0 END), 0) FROM dbo.CrmOnAccountPayment WHERE BookingId = @bid) AS TotalPaid
      `)).recordset[0]?.TotalPaid || 0;
      result = await createTx.request()
      .input("no",    sql.NVarChar(30),  cancellationNo)
      .input("bid",   sql.Int,           parseInt(b.BookingId))
      .input("reason",sql.NVarChar(sql.MAX), b.Reason || null)
      .input("paid",  sql.Decimal(18,2), totalPaid)
      .input("dpct",  sql.Decimal(5,2),  deductionPct)
      .input("damt",  sql.Decimal(18,2), 0)
      .input("ramt",  sql.Decimal(18,2), totalPaid)
      .input("rb",    sql.Int,           actorId(req))
      .input("due",   sql.Int,           policy.RefundDueDays)
      .query(`
        INSERT INTO dbo.CrmCancellation
          (CancellationNo, BookingId, Reason, AmountPaidTillDate, DeductionPercent, DeductionAmount, RefundAmount, Status, RequestedBy, CreatedAt, RefundDueDays)
        OUTPUT INSERTED.Id
        VALUES (@no, @bid, @reason, @paid, @dpct, @damt, @ramt, 'Pending', @rb, SYSDATETIME(), @due)
      `);
      await createTx.commit();
    } catch (createError) {
      try { await createTx.rollback(); } catch {}
      if (createError.status) return res.status(createError.status).json({ error: createError.message });
      throw createError;
    }

    res.status(201).json({
      success: true, id: result.recordset[0].Id, CancellationNo: cancellationNo,
      totalPaid, deductionAmt: 0, refundAmt: totalPaid,
    });
  } catch (e) {
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique"))
      return res.status(409).json({ error: "A cancellation request already exists for this booking" });
    console.error("[crm-cancellations] POST error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /:id — correct a request before it is approved: the reason, the cancellation charge % and the notes, while it
// waits for approval or after a rejection (then it is sent again). The charge is taken only if the customer later takes
// a refund. Approved and withdrawn requests are closed.
const CORRECTABLE = ["Pending", "Rejected"];
router.put("/:id", requirePageRight("crm-cancellations", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body || {};
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });

    const cur = await pool.request().input("id", sql.Int, id).query("SELECT Status FROM dbo.CrmCancellation WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Cancellation request not found" });
    if (!CORRECTABLE.includes(cur.recordset[0].Status)) {
      return res.status(400).json({ error: `This cancellation is ${cur.recordset[0].Status}: it can no longer be changed` });
    }
    const setReason = Object.hasOwn(b, "Reason");
    if (setReason && !String(b.Reason || "").trim()) return res.status(400).json({ error: "Give the reason for the cancellation" });
    const setPct = Object.hasOwn(b, "DeductionPercent") && b.DeductionPercent !== null && String(b.DeductionPercent).trim() !== "";
    const pct = setPct ? parseFloat(b.DeductionPercent) : null;
    if (setPct && (!Number.isFinite(pct) || pct < 0 || pct > 100)) return res.status(400).json({ error: "DeductionPercent must be a number between 0 and 100" });

    const updated = await pool.request()
      .input("id", sql.Int, id)
      .input("setReason", sql.Bit, setReason ? 1 : 0).input("reason", sql.NVarChar(sql.MAX), setReason ? String(b.Reason).trim() : null)
      .input("setPct", sql.Bit, setPct ? 1 : 0).input("pct", sql.Decimal(5, 2), pct)
      .input("notes", sql.NVarChar(sql.MAX), b.Notes ?? null)
      .query(`
        UPDATE dbo.CrmCancellation SET
          Reason = CASE WHEN @setReason = 1 THEN @reason ELSE Reason END,
          DeductionPercent = CASE WHEN @setPct = 1 THEN @pct ELSE DeductionPercent END,
          Notes = ISNULL(@notes, Notes), UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND Status IN (${CORRECTABLE.map((x) => `'${x}'`).join(", ")})
      `);
    if (updated.rowsAffected[0] !== 1) {
      return res.status(409).json({ error: "This cancellation changed state while you were editing it; reload before making further changes" });
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-cancellations] PUT error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /:id/submit — Rejected -> Pending (resubmit)
router.put("/:id/submit", requirePageRight("crm-cancellations", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  let tx;
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const pool = getPool();
    tx = pool.transaction();
    await tx.begin();
    const booking = (await tx.request().input("id", sql.Int, id).query(`
      SELECT b.Id, b.Status, b.IsActive
      FROM dbo.CrmCancellation c
      JOIN dbo.CrmBooking b WITH (UPDLOCK, HOLDLOCK) ON b.Id = c.BookingId
      WHERE c.Id = @id
    `)).recordset[0];
    if (!booking) { await tx.rollback(); return res.status(404).json({ error: "Cancellation request or booking not found" }); }
    if (!booking.IsActive || DEAD_BOOKING_STATUSES.includes(booking.Status)) {
      await tx.rollback();
      return res.status(409).json({ error: `Cannot resubmit cancellation — the booking has been ${booking.Status}` });
    }
    const result = await approvalTransition("crm-cancellations", id, CrmStatus.PENDING, userEmail, req.user?.role);
    await tx.commit();
    res.json({ success: true, status: result.newStatus });
  } catch (e) {
    try { if (tx) await tx.rollback(); } catch {}
    console.error("[crm-cancellations] submit error:", e.message);
    // One live request per booking (migration 636): sending a rejected one again while another is open.
    if (/UX_CrmCancellation_Booking_Live|duplicate key/i.test(e.message || "")) {
      return res.status(409).json({ error: "Another cancellation request for this booking is already open. Withdraw or finish it first." });
    }
    res.status(e.status || 400).json({ error: e.message });
  }
});

// PUT /:id/approve — admin/super_admin/marketing_head only, enforced inside
// approvalTransition(). On approval:
//   1. Refund figures are recomputed fresh (AmountPaidTillDate/DeductionAmount/
//      RefundAmount were frozen at request time — if a payment landed on the
//      booking while the request sat Pending, that would otherwise be
//      silently absorbed into the refund liability without ever updating
//      the record). Never blocks approval, just corrects the numbers.
//   2. The underlying booking is cancelled. Status='Cancelled' is what every
//      active-workflow dropdown now excludes by default (see crmBookings.js
//      GET /) — IsActive is deliberately left alone since it's an orthogonal
//      soft-delete flag used elsewhere, not a cancellation signal.
//   3. Every parking slot allotted to this booking is released back to
//      available inventory (previously a permanent leak — nothing released
//      a cancelled booking's parking).
//   4. Any pending CrmBookingAmendmentRequest for this booking is
//      auto-rejected — approving one after the booking is cancelled would
//      otherwise create a live Extra Charge/Parking allotment on a dead
//      booking (the requireActiveBooking() guards added to those apply*
//      functions would now reject it anyway, but leaving the request
//      dangling forever as "Pending" is its own kind of clutter/confusion).
router.put("/:id/approve", requirePageRight("crm-cancellations", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const pool = getPool();

    // ── Pre-transaction reads ────────────────────────────────────────────────
    // These reads inform the transaction but do not themselves need to be
    // atomic with the writes — the UPDLOCK inside approvalTransition's own
    // internal transaction is what prevents concurrent double-approvals.
    const before = await pool.request().input("id", sql.Int, id)
      .query("SELECT BookingId, CancellationNo, AmountPaidTillDate, DeductionPercent, Notes FROM dbo.CrmCancellation WHERE Id = @id");
    if (!before.recordset.length) return res.status(404).json({ error: "Cancellation request not found" });
    const { BookingId: bookingId, CancellationNo: cancellationNo, AmountPaidTillDate: staleAmountPaid, DeductionPercent: deductionPct, Notes: existingNotes } = before.recordset[0];
    // Re-checked at approval: the villa may have been booked after the request was raised.
    const villaOnLand = await require("../services/villaLand").villaBookedOnLandOf(pool, bookingId);
    if (villaOnLand) return res.status(409).json({ error: `The villa built on this land is booked (${villaOnLand}). Cancel the villa booking first — the land can't be cancelled from under it.` });

    // Context for the held-credit row + the auto-created draft CrmRefund.
    const ctxRes = await pool.request().input("bid", sql.Int, bookingId).query(`
      SELECT b.CompanyId, b.ProjectId, a.CustomerId,
             (SELECT TOP 1 BankName    FROM dbo.CrmCustomerBankDetail WHERE BookingId = @bid ORDER BY Id DESC) AS BankName,
             (SELECT TOP 1 AccountNo   FROM dbo.CrmCustomerBankDetail WHERE BookingId = @bid ORDER BY Id DESC) AS AccountNo,
             (SELECT TOP 1 IfscCode    FROM dbo.CrmCustomerBankDetail WHERE BookingId = @bid ORDER BY Id DESC) AS IfscCode
      FROM dbo.CrmBooking b JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      WHERE b.Id = @bid
    `);
    const ctx = ctxRes.recordset[0] || {};
    const refundNo = ctx.CustomerId != null ? await getNextDocNumber(pool, "CRFD", "CRFD") : null;

    // approvalTransition has its own internal transaction and locking — it must
    // run on pool (not on a tx object) BEFORE we open our own transaction.
    // It enforces role-based access and status-machine guards; if it rejects,
    // we bail before touching any other table.
    const result = await approvalTransition("crm-cancellations", id, CrmStatus.APPROVED, userEmail, req.user?.role, null, req.user?.userId ?? null);

    // Multi-level approval workflows: approvalTransition returns newStatus
    // 'Pending' (not 'Approved') until the FINAL level signs off. The whole
    // booking-cancellation cascade below — cancel booking, reject receipts,
    // release parking, void brokerage, stamp the RERA refund date — must run
    // ONLY on that final approval. A first-level approve on a multi-step
    // workflow previously fell straight through and cancelled the booking
    // while the request itself was still mid-chain.
    if (result.newStatus !== CrmStatus.APPROVED) {
      return res.json({ success: true, status: result.newStatus });
    }

    // ── BEGIN ATOMIC SECTION ─────────────────────────────────────────────────
    // Every downstream state mutation runs inside a single transaction so that
    // a transient DB error in any step rolls back ALL preceding writes —
    // no partially-cancelled bookings, no stale parking, no orphaned brokerage.
    //
    // This fixes the non-atomicity bug: previously ~10 independent pool.request()
    // calls ran sequentially without a transaction — a failure at step 5+
    // would leave the booking Cancelled, application synced to terminal, and
    // receipts rejected, while parking/brokerage/amendments remained in their
    // pre-cancellation state with no compensating action and no resume path.
    const tx = pool.transaction();
    await tx.begin();
    // Collect notification payloads to emit AFTER commit (pure websocket —
    // no DB write, so they must not run inside the transaction).
    const pendingNotifications = [];
    try {
      // CRM payment side-effects use this booking row as their mutex. Take
      // the same lock before measuring the cancellation liability so a
      // payment completed while approval was waiting is included below.
      const lockedBooking = (await tx.request().input("bid", sql.Int, bookingId).query(`
        SELECT Id, ApplicationId, Status, IsActive FROM dbo.CrmBooking WITH (XLOCK, HOLDLOCK) WHERE Id = @bid
      `)).recordset[0];
      if (!lockedBooking || !lockedBooking.IsActive || DEAD_BOOKING_STATUSES.includes(lockedBooking.Status)) {
        throw Object.assign(new Error(`Cannot cancel this booking because it is no longer active${lockedBooking ? ` (status: ${lockedBooking.Status})` : ""}.`), { status: 409 });
      }
      // A unit change still open on this booking (as its old or its new booking) is finished or withdrawn first.
      const openChange = await require("../services/crmEntityCreation").openUnitChangeOn(tx, bookingId);
      if (openChange) throw Object.assign(new Error(`Unit change ${openChange.RequestNo} is open on this booking. Withdraw or finish it first.`), { status: 409 });
      const lockedVillaOnLand = await require("../services/villaLand").villaBookedOnLandOf(tx, bookingId);
      if (lockedVillaOnLand) {
        throw Object.assign(new Error(`The villa built on this land is booked (${lockedVillaOnLand}). Cancel the villa booking first — the land can't be cancelled from under it.`), { status: 409 });
      }
      // Cancellation folds the booking's deposits into one held-credit row.
      // Serialize against refund/transfer claim writers and do not orphan a
      // live claim by marking its original source deposit Applied.
      await tx.request().input("bid", sql.Int, bookingId).query(`
        SELECT Id FROM dbo.CrmOnAccountPayment WITH (UPDLOCK, HOLDLOCK)
        WHERE BookingId = @bid ORDER BY Id
      `);
      const liveClaim = (await tx.request().input("bid", sql.Int, bookingId).query(`
        SELECT TOP 1 r.RefundNo AS ClaimNo, 'refund' AS ClaimType
        FROM dbo.CrmRefund r
        WHERE r.BookingId = @bid AND r.Status NOT IN ${REFUND_CLOSED_SQL}
        UNION ALL
        SELECT TOP 1 CAST(rt.Id AS VARCHAR(30)), 're-booking transfer'
        FROM dbo.CrmRebookingTransfer rt
        JOIN dbo.CrmOnAccountPayment oa ON oa.Id = rt.HeldOnAccountId
        WHERE oa.BookingId = @bid AND rt.Status NOT IN ('Rejected', 'Applied')
        UNION ALL
        SELECT TOP 1 CAST(rt.Id AS VARCHAR(30)), 'incoming re-booking transfer'
        FROM dbo.CrmRebookingTransfer rt
        WHERE rt.ToBookingId = @bid AND rt.Status NOT IN ('Rejected', 'Applied')
      `)).recordset[0];
      if (liveClaim) {
        throw Object.assign(new Error(`Cannot cancel while ${liveClaim.ClaimType} ${liveClaim.ClaimNo} is open against this booking; finish or reject it first.`), { status: 409 });
      }
      const openResale = (await tx.request().input("bid", sql.Int, bookingId).query(`
        SELECT TOP 1 Id, Kind, Status FROM dbo.CrmUnitResale
        WHERE IsActive = 1 AND Status IN ('Draft', 'Pending', 'Approved')
          AND (FromBookingId = @bid OR CHARINDEX(',' + CAST(@bid AS VARCHAR(20)) + ',', ',' + ISNULL(BookingIds, '') + ',') > 0)
      `)).recordset[0];
      if (openResale) {
        throw Object.assign(new Error(`Cannot cancel while ${openResale.Kind === "BuyBack" ? "buy-back" : "resale"} #${openResale.Id} is ${openResale.Status}; finish or reject that case first.`), { status: 409 });
      }
      // ReceivedPayment approval commits before its CRM deposit/receipt
      // side-effect. If cancellation wins the booking lock in that gap, the
      // side-effect will correctly refuse the now-dead booking and the money
      // would be omitted from this held-credit snapshot. Let the retry worker
      // finish first, then have staff retry cancellation.
      const incompleteApprovedReceipt = (await tx.request().input("bid", sql.Int, bookingId).query(`
        SELECT TOP 1 rp.RPPaymentID
        FROM dbo.ReceivedPayment rp
        WHERE rp.CrmBookingId = @bid AND rp.RPStatus = 'Approved'
          AND NOT EXISTS (
            SELECT 1 FROM dbo.CrmOnAccountPayment oa WHERE oa.SourceReceivedPaymentId = rp.RPPaymentID
          )
      `)).recordset[0];
      if (incompleteApprovedReceipt) {
        throw Object.assign(new Error(`Cannot cancel while approved payment #${incompleteApprovedReceipt.RPPaymentID} is still being posted to CRM; retry cancellation after its receipt appears.`), { status: 409 });
      }
      const paidAtCancellation = (await tx.request().input("bid", sql.Int, bookingId).query(`
        SELECT
          (SELECT ISNULL(SUM(AmountPaid), 0) FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid) +
          (SELECT ISNULL(SUM(CASE WHEN ISNULL(Status,'') NOT IN ('Bounced','Held','Void','Cancelled','Refunded') AND Amount > ISNULL(AppliedAmount,0)
            THEN Amount - ISNULL(AppliedAmount,0) ELSE 0 END), 0) FROM dbo.CrmOnAccountPayment WHERE BookingId = @bid) AS TotalPaid
      `)).recordset[0]?.TotalPaid || 0;

      // Re-snapshot the gross paid amount if a payment landed while the request
      // sat Pending. The deduction is NOT taken here anymore — the full paid
      // amount is what gets parked as held credit; deduction only applies later
      // on a refund (see dbo.CrmRefund). So AmountPaidTillDate = RefundAmount =
      // gross, DeductionAmount stays 0 on the cancellation record.
      if (Math.abs(paidAtCancellation - Number(staleAmountPaid || 0)) >= 1) {
        const note = `[Re-snapshotted at approval] Paid amount changed from ₹${Number(staleAmountPaid || 0).toLocaleString("en-IN")} to ₹${paidAtCancellation.toLocaleString("en-IN")} since the request was filed.`;
        await tx.request()
          .input("id", sql.Int, id)
          .input("paid", sql.Decimal(18, 2), paidAtCancellation)
          .input("notes", sql.NVarChar(sql.MAX), existingNotes ? `${existingNotes}\n${note}` : note)
          .query(`
            UPDATE dbo.CrmCancellation SET
              AmountPaidTillDate = @paid, RefundAmount = @paid, DeductionAmount = 0,
              Notes = @notes, UpdatedAt = SYSDATETIME()
            WHERE Id = @id
          `);
      }

      // The generic approvalTransition() engine only ever writes the Status
      // column — ApprovedBy/ApprovedAt exist on this table but were never
      // populated by anything, permanently NULL despite CANCEL_SELECT joining
      // them in as ApprovedByName. Set explicitly here rather than changing
      // the shared engine (which every other approval-gated CRM module also
      // uses, with its own column-naming conventions).
      await tx.request().input("id", sql.Int, id).input("ab", sql.Int, actorId(req))
        .query("UPDATE dbo.CrmCancellation SET ApprovedBy = @ab, ApprovedAt = SYSDATETIME() WHERE Id = @id");

      // The cancellation workflow ends at 'Approved'. The MONEY side (finance
      // approval, disbursement, RERA timer) no longer lives here — it moved to
      // the general-purpose Refund page (dbo.CrmRefund). This handler parks the
      // full paid amount as a 'Held' on-account credit and auto-creates a
      // linked draft CrmRefund below; staff then either refund it or apply it
      // to a re-booking from /crm/refunds.

      await tx.request().input("bid", sql.Int, bookingId)
        .query("UPDATE dbo.CrmBooking SET Status = 'Cancelled', UpdatedAt = SYSDATETIME() WHERE Id = @bid");

      // Release the unit / plot lines in the same transaction as the header —
      // otherwise the inventory can never be sold again.
      await releaseBookingInventoryLines(tx, bookingId);

      // The buyer stays a lead: back into the CRM Leads pool, unlinked.
      await returnLeadToPool(tx, bookingId);

      // The Application was force-advanced to 'Approved' the instant this
      // Booking was created and nothing has touched it since — without this,
      // it would sit at 'Approved' forever with a Cancelled Booking
      // underneath, indistinguishable from a genuinely active sale.
      await advanceApplicationStatus(tx, lockedBooking.ApplicationId, CrmStatus.CANCELLED, "BookingCancelled",
        "Application cancelled — its booking was cancelled", actorId(req), { force: true });

      // Money receipts not yet sent to Finance close with the booking. One that
      // IS with Finance (ReceivedPaymentId set) takes its status from Finance's
      // decision, so it is left alone here.
      await tx.request().input("bid", sql.Int, bookingId).query(`
        UPDATE dbo.CrmMoneyReceipt
        SET Status = 'Rejected', UpdatedAt = SYSDATETIME()
        WHERE BookingId = @bid AND Status = 'Pending' AND ReceivedPaymentId IS NULL
      `);

      // Payments still with Finance are NOT rejected. The buyer may really have
      // paid (a deposited cheque, a credited UPI / NEFT); rejecting them dropped
      // that money from the books and from the refund. Finance verifies them
      // against the bank as usual; a verified one goes into this cancellation's
      // held credit and refund (holdCancellationCredit, via crmPayments.js),
      // never onto the dead booking's milestones. A refund cannot go for
      // approval while any of them is still with Finance (crmRefunds.js).

      // Parking, brokerage, holds and open amendments of the closed booking (shared with an approved Unit Change).
      const { amendments } = await releaseClosedBookingSideEffects(tx, bookingId, { actorUserId: actorId(req), why: "cancelled" });
      for (const amend of amendments) {
        // Defer websocket notification until after commit — emitNotification is
        // a pure outbound push (no DB write) and must not run inside a tx.
        if (amend.RequestedBy) pendingNotifications.push({ userId: amend.RequestedBy, amendId: amend.Id });
      }

      // ── Park the money as HELD on-account credit ─────────────────────────
      // The full paid amount (milestone receipts + any existing unapplied
      // on-account) is consolidated into ONE CrmOnAccountPayment row with
      // Status='Held', keyed back to this cancellation. NO GL is posted — the
      // customer ledger head already carries this liability from the original
      // receipts; the hold is a pure CRM tracking record. The ledgers move
      // only when the held credit is later refunded or applied to a re-booking.
      const heldTotal = Number(paidAtCancellation) || 0;
      if (heldTotal > 0) {
        // Fold the booking's still-open on-account rows into the hold so they
        // aren't double-counted (their money is now represented by the Held row).
        const rolled = await tx.request().input("bid", sql.Int, bookingId)
          .query(`
            UPDATE dbo.CrmOnAccountPayment
            SET AppliedAmount = Amount, Status = 'Applied',
                Notes = ISNULL(Notes,'') + char(10) + 'Rolled into held credit on booking cancellation.'
            OUTPUT INSERTED.Id
            WHERE BookingId = @bid AND ISNULL(Status,'') IN ('Unapplied','PartiallyApplied')
          `);
        // Their free part now lives in the Held row - off the on-account figure.
        for (const r of rolled.recordset) {
          await require("../services/crmLedger").syncCrmOnAccountLedger(tx, r.Id, req.user?.email || req.user?.name || "system", "Rolled into held credit on booking cancellation");
        }
        // The Held credit and its draft refund (RERA s.18: due in 45 days).
        await holdCancellationCredit(tx, { cancellationId: id, bookingId, amount: heldTotal, actorUserId: actorId(req), refundNo, deductionPct });
      }

      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      // approvalTransition already committed Status='Approved' on its own
      // transaction before this block opened. The downstream cascade just
      // rolled back, so the booking was NOT actually cancelled and NO held
      // credit / draft refund was created — walk the request back to 'Pending'
      // so it can be retried cleanly from a consistent state.
      const compensationTx = pool.transaction();
      try {
        await compensationTx.begin();
        const reverted = await compensationTx.request().input("id", sql.Int, id).query(`
          UPDATE dbo.CrmCancellation SET Status = 'Pending', UpdatedAt = SYSDATETIME()
          OUTPUT INSERTED.Id WHERE Id = @id AND Status = 'Approved'
        `);
        // Delete the matching approval audit only when this transaction
        // actually reverted the case; keep the two recovery writes atomic.
        if (reverted.recordset.length) {
          await compensationTx.request().input("id", sql.Int, id).query(`
            DELETE FROM dbo.ApprovalAuditLog
            WHERE Id IN (
              SELECT TOP 1 Id FROM dbo.ApprovalAuditLog
              WHERE TableName = 'CrmCancellation' AND RecordId = @id AND ActionStatus = 'Approved'
              ORDER BY ActionAt DESC, Id DESC
            )
          `);
        }
        await compensationTx.commit();
      } catch (compErr) {
        try { await compensationTx.rollback(); } catch {}
        console.error("[crm-cancellations] approve compensation failed:", compErr.message);
      }
      throw txErr;
    }
    // ── END ATOMIC SECTION ───────────────────────────────────────────────────

    // Post-commit: fire websocket notifications for auto-rejected amendments.
    // These are pure outbound pushes — no DB write — so they're safe outside
    // the transaction and correct to skip if the transaction failed.
    for (const n of pendingNotifications) {
      try {
        await emitNotification(pool, n.userId, "crm_booking_amendment_rejected",
          "Amendment Request Auto-Rejected",
          "Your requested change was auto-rejected because the booking was cancelled.",
          n.amendId, "crm_booking_amendment");
      } catch (notifyErr) {
        console.error("[crm-cancellations] amendment notification failed:", notifyErr.message);
      }
    }

    res.json({ success: true, status: result.newStatus });
  } catch (e) {
    console.error("[crm-cancellations] approve error:", e.message);
    res.status(e.status || (e.message.includes("not authorized") ? 403 : 400)).json({ error: e.message });
  }
});


// PUT /:id/reject — admin/super_admin/marketing_head only.
router.put("/:id/reject", requirePageRight("crm-cancellations", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const result = await approvalTransition("crm-cancellations", id, CrmStatus.REJECTED, userEmail, req.user?.role, req.body?.note || null, req.user?.userId ?? null);
    res.json({ success: true, status: result.newStatus });
  } catch (e) {
    console.error("[crm-cancellations] reject error:", e.message);
    res.status(e.status || (e.message.includes("not authorized") ? 403 : 400)).json({ error: e.message });
  }
});


// PUT /:id/withdraw — staff take a request back before it is approved (the customer no longer wants to cancel), with
// a reason. Final, and nothing is deleted: the request stays as Withdrawn, the booking stays active, and a new request
// can be raised for it later (constants CANCELLATION_DROPPED_STATUSES). It leaves the Approval Inbox (which lists Pending).
router.put("/:id/withdraw", requirePageRight("crm-cancellations", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  const reason = String(req.body?.reason || "").trim();
  if (!reason) return res.status(400).json({ error: "Give the reason the request is withdrawn." });
  try {
    const pool = getPool();
    const cur = (await pool.request().input("id", sql.Int, id).query("SELECT Status FROM dbo.CrmCancellation WHERE Id = @id")).recordset[0];
    if (!cur) return res.status(404).json({ error: "Cancellation request not found" });
    if (!CORRECTABLE.includes(cur.Status)) {
      return res.status(409).json({ error: cur.Status === "Withdrawn" ? "This request is already withdrawn." : `A request that is ${cur.Status} can't be withdrawn: only before approval.` });
    }
    const tx = pool.transaction();
    await tx.begin();
    try {
      const upd = await tx.request().input("id", sql.Int, id).input("ub", sql.Int, actorId(req))
        .query(`UPDATE dbo.CrmCancellation SET Status = 'Withdrawn', UpdatedAt = SYSDATETIME()
                WHERE Id = @id AND Status IN (${CORRECTABLE.map((x) => `'${x}'`).join(", ")})`);
      if (upd.rowsAffected[0] !== 1) throw Object.assign(new Error("This request changed while you were withdrawing it; reload and try again."), { status: 409 });
      await writeAuditLog("CrmCancellation", id, 0, req.user?.role, req.user?.email || req.user?.name || null, "Withdrawn", reason.slice(0, 500), tx, actorId(req));
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch { /* rolled back */ }
      throw txErr;
    }
    res.json({ success: true, status: "Withdrawn" });
  } catch (e) {
    console.error("[crm-cancellations] withdraw error:", e.message);
    res.status(e.status || 500).json({ error: e.status ? e.message : "An internal error occurred. Please try again later." });
  }
});

// What closing a booking for good releases, beyond its own status and lines: its parking (back to inventory), its
// brokerage (on a cancellation), any lingering hold on its unit, and its open
// amendment requests. Shared by an approved Cancellation (why "cancelled") and an approved Unit Change (why "moved to
// another unit": the sale carries on, so its brokerage moves with it and is left alone here). Returns the rejected
// amendments so the caller notifies their requesters after commit.
async function releaseClosedBookingSideEffects(tx, bookingId, { actorUserId = null, why = "cancelled" } = {}) {
  const cancelled = why === "cancelled";
  await releaseAllParkingForBooking(tx, bookingId);

  // Brokerage: a cancelled sale voids what is unpaid (its accrual reversed, its payout vouchers rejected) and claws
  // paid brokerage back. A Unit Change carries the sale on: its brokerage moves to the new booking as it stands (paid
  // parts stay closed, unpaid parts carry on) and is not touched here (crmEntityCreation.executeUnitChange).
  if (cancelled) {
    // Orphaned Brokerage Clawback
    // Void any unpaid brokerage tranches for this cancelled booking, and flag paid ones for clawback.
    // An Approved tranche (accrued, not yet paid) is voided too and its accrual reversed — left
    // Approved, its rejected voucher let 'retry finance hand-off' raise a fresh payout for a
    // cancelled booking.
    const accrued = (await tx.request().input("bid", sql.Int, bookingId)
      .query(`SELECT Id FROM dbo.CrmBrokerageMaster WHERE BookingId = @bid AND Status = '${CrmStatus.APPROVED}'`)).recordset;
    for (const a of accrued) await reversePostingBySource(tx, "CrmBrokerage", a.Id);
    await tx.request().input("bid", sql.Int, bookingId).query(`
      UPDATE dbo.CrmBrokerageMaster
      SET Status = '${CrmStatus.VOIDED}', UpdatedAt = SYSDATETIME(), Notes = ISNULL(Notes, '') + char(10) + 'Auto-voided due to booking cancellation.'
      WHERE BookingId = @bid AND Status IN ('${CrmStatus.PENDING}', '${CrmStatus.APPROVED}');

      UPDATE dbo.CrmBrokerageMaster
      SET Status = '${CrmStatus.CLAWBACK_REQUIRED}', UpdatedAt = SYSDATETIME(), Notes = ISNULL(Notes, '') + char(10) + 'Clawback required due to booking cancellation.'
      WHERE BookingId = @bid AND Status = '${CrmStatus.PAID}';
    `);

    // Void any finance payment vouchers (NewPayment) linked to brokerage
    // tranches that were just voided above. Without this, Finance can still
    // see — and process — a live PAY document for a cancelled deal, which is
    // a real cash-outflow risk.
    await tx.request().input("bid", sql.Int, bookingId).query(`
      UPDATE dbo.NewPayment
      SET Status = 'Rejected', UpdatedAt = SYSDATETIME()
      WHERE SourceCrmBrokerageId IN (
        SELECT Id FROM dbo.CrmBrokerageMaster WHERE BookingId = @bid
      )
      AND Status IN ('Draft', 'Pending')   -- unpaid only: a paid voucher is Status 'Approved' (the old
                                          -- NOT IN ('Paid', ...) rejected real, already-paid payouts)
    `);
  }

  // guardAndConvertHold() closes the Unit's hold to 'Converted' the moment
  // a Booking is created from it — but if an Active hold on this same unit
  // still lingers for any reason (e.g. legacy data from before that
  // conversion existed), a Cancelled booking must not leave it standing:
  // that would keep blocking every other genuinely current applicant for
  // a unit that just became free again.
  const unitRow = await tx.request().input("bid", sql.Int, bookingId)
    .query("SELECT UnitId FROM dbo.CrmBooking WHERE Id = @bid");
  const unitId = unitRow.recordset[0]?.UnitId;
  if (unitId) {
    const stuckHold = await findActiveHold(tx, "Unit", unitId);
    if (stuckHold) await releaseHold(tx, stuckHold.Id, actorUserId);
  }

  const pendingAmendments = await tx.request().input("bid", sql.Int, bookingId)
    .query("SELECT Id, RequestedBy FROM dbo.CrmBookingAmendmentRequest WHERE BookingId = @bid AND Status = 'Pending'");
  for (const amend of pendingAmendments.recordset) {
    await tx.request().input("id", sql.Int, amend.Id).input("rb", sql.Int, actorUserId).input("note", sql.NVarChar(300), `Auto-rejected — the booking was ${why}`)
      .query(`
        UPDATE dbo.CrmBookingAmendmentRequest SET
          Status = '${CrmStatus.REJECTED}', ReviewedBy = @rb, ReviewedAt = SYSDATETIME(),
          ReviewNotes = @note
        WHERE Id = @id
      `);
  }
  return { amendments: pendingAmendments.recordset };
}

// ── Held credit + draft refund for a cancellation ──────────────────────────
// The one place a cancelled booking's money is set aside for the buyer: ONE
// Held on-account credit keyed to the cancellation (no GL — the receipts
// already carry the liability) and its draft CrmRefund (RERA s.18: due in 45
// days, the cancellation's deduction % applied). Used when the cancellation
// is approved, and again when Finance verifies a payment that was still with
// it at cancellation (addToCancellation: the cancellation's paid / refund
// figures grow by it too). A refund already past Draft is never re-priced: the
// late money gets its own draft refund instead.
async function holdCancellationCredit(tx, { cancellationId, bookingId, amount, actorUserId, refundNo = null, deductionPct = null, addToCancellation = false }) {
  const amt = Math.round((Number(amount) || 0) * 100) / 100;
  if (!(amt > 0)) return null;
  const c = (await tx.request().input("cid", sql.Int, cancellationId)
    .query("SELECT CancellationNo, DeductionPercent, RefundDueDays FROM dbo.CrmCancellation WITH (UPDLOCK) WHERE Id = @cid")).recordset[0];
  if (!c) throw Object.assign(new Error("Cancellation not found"), { status: 404 });
  const pct = Number(deductionPct ?? c.DeductionPercent) || 0;

  const held = (await tx.request().input("cid", sql.Int, cancellationId).query(`
    SELECT TOP 1 Id FROM dbo.CrmOnAccountPayment WITH (UPDLOCK, HOLDLOCK)
    WHERE HeldSourceType = 'Cancellation' AND HeldSourceRefId = @cid AND Status = 'Held' ORDER BY Id`)).recordset[0];
  let heldId = held?.Id ?? null;
  if (heldId) {
    await tx.request().input("id", sql.Int, heldId).input("amt", sql.Decimal(18, 2), amt)
      .query("UPDATE dbo.CrmOnAccountPayment SET Amount = Amount + @amt WHERE Id = @id");
  } else {
    heldId = (await tx.request()
      .input("no", sql.NVarChar(30), c.CancellationNo ? `${c.CancellationNo}-HOLD` : null)
      .input("bid", sql.Int, bookingId).input("amt", sql.Decimal(18, 2), amt)
      .input("cid", sql.Int, cancellationId).input("cb", sql.Int, actorUserId ?? null)
      .query(`
        INSERT INTO dbo.CrmOnAccountPayment
          (ReceiptNo, BookingId, Amount, AppliedAmount, Status, ReceivedDate, PaymentMode,
           Notes, HeldFromBookingId, HeldSourceType, HeldSourceRefId, HeldAt, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES
          (@no, @bid, @amt, 0, 'Held', CAST(SYSDATETIME() AS DATE), 'HeldCredit',
           'Held credit from cancelled booking — refund or apply to a re-booking from the Refunds page.',
           @bid, 'Cancellation', @cid, SYSDATETIME(), @cb, SYSDATETIME())`)).recordset[0].Id;
  }

  const split = (gross) => {
    const damt = Math.round(gross * pct / 100 * 100) / 100;
    return { damt, net: Math.max(0, Math.round((gross - damt) * 100) / 100) };
  };
  const draft = (await tx.request().input("cid", sql.Int, cancellationId).query(`
    SELECT TOP 1 Id, GrossAmount FROM dbo.CrmRefund WITH (UPDLOCK, HOLDLOCK)
    WHERE SourceCancellationId = @cid AND Status = 'Draft' ORDER BY Id DESC`)).recordset[0];
  if (draft) {
    const gross = Math.round((Number(draft.GrossAmount || 0) + amt) * 100) / 100;
    const { damt, net } = split(gross);
    await tx.request().input("id", sql.Int, draft.Id).input("g", sql.Decimal(18, 2), gross)
      .input("d", sql.Decimal(18, 2), damt).input("n", sql.Decimal(18, 2), net)
      .query("UPDATE dbo.CrmRefund SET GrossAmount = @g, DeductionAmount = @d, NetAmount = @n, UpdatedAt = SYSDATETIME() WHERE Id = @id");
  } else {
    const ctx = (await tx.request().input("bid", sql.Int, bookingId).query(`
      SELECT b.CompanyId, b.ProjectId, a.CustomerId,
             (SELECT TOP 1 BankName  FROM dbo.CrmCustomerBankDetail WHERE BookingId = @bid ORDER BY Id DESC) AS BankName,
             (SELECT TOP 1 AccountNo FROM dbo.CrmCustomerBankDetail WHERE BookingId = @bid ORDER BY Id DESC) AS AccountNo,
             (SELECT TOP 1 IfscCode  FROM dbo.CrmCustomerBankDetail WHERE BookingId = @bid ORDER BY Id DESC) AS IfscCode
      FROM dbo.CrmBooking b JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId WHERE b.Id = @bid`)).recordset[0] || {};
    if (ctx.CustomerId != null) {
      const rno = refundNo || await getNextDocNumber(getPool(), "CRFD", "CRFD");
      const { damt, net } = split(amt);
      await tx.request()
        .input("rno", sql.NVarChar(30), rno).input("cust", sql.Int, ctx.CustomerId)
        .input("comp", sql.Int, ctx.CompanyId ?? null).input("proj", sql.Int, ctx.ProjectId ?? null)
        .input("bid", sql.Int, bookingId).input("held", sql.Int, heldId).input("cid", sql.Int, cancellationId)
        .input("gross", sql.Decimal(18, 2), amt).input("pct", sql.Decimal(5, 2), pct)
        .input("damt", sql.Decimal(18, 2), damt).input("net", sql.Decimal(18, 2), net)
        .input("cbank", sql.NVarChar(200), ctx.BankName || null).input("cacc", sql.NVarChar(50), ctx.AccountNo || null)
        .input("cifsc", sql.NVarChar(20), ctx.IfscCode || null)
        .input("due", sql.Date, new Date(Date.now() + (c.RefundDueDays ?? REFUND_DUE_DAYS_DEFAULT) * 86400000)).input("rb", sql.Int, actorUserId ?? null)
        .query(`
          INSERT INTO dbo.CrmRefund
            (RefundNo, CustomerId, CompanyId, ProjectId, BookingId, SourceType,
             SourceOnAccountId, SourceCancellationId, GrossAmount, DeductionPercent,
             DeductionAmount, NetAmount, CustomerBankName, CustomerAccountNo, CustomerIfscCode,
             Status, RefundDueDate, RequestedBy, RequestedAt, CreatedBy, CreatedAt)
          VALUES
            (@rno, @cust, @comp, @proj, @bid, 'CancellationHeldCredit',
             @held, @cid, @gross, @pct,
             @damt, @net, @cbank, @cacc, @cifsc,
             'Draft', @due, @rb, SYSDATETIME(), @rb, SYSDATETIME())`);
    }
  }

  if (addToCancellation) {
    await tx.request().input("cid", sql.Int, cancellationId).input("amt", sql.Decimal(18, 2), amt).query(`
      UPDATE dbo.CrmCancellation
      SET AmountPaidTillDate = ISNULL(AmountPaidTillDate, 0) + @amt, RefundAmount = ISNULL(RefundAmount, 0) + @amt, UpdatedAt = SYSDATETIME()
      WHERE Id = @cid`);
  }
  return heldId;
}

module.exports = router;
module.exports.holdCancellationCredit = holdCancellationCredit;
module.exports.releaseClosedBookingSideEffects = releaseClosedBookingSideEffects;
