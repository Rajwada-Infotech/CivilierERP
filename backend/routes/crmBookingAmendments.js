// Approval queue for Unit/Parking/Extra-Charge changes requested after a
// booking's Agreement has documents under verification (see
// isLegalWorkStarted() in crmWorkflowGuards.js, and the gate wired into
// crmExtraCharges.js / crmParking.js). Approving here actually applies the
// queued change by replaying it through the exact same apply* functions the
// direct (pre-legal) path uses — never duplicated logic.
const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const { CrmStatus } = require("../constants/crmStatuses");
const router = express.Router();
// Project access: a restricted user gets 403 on records outside their projects.
{ const { crmProjectGuards, crmViaBookingSql } = require("../services/projectScope"); crmProjectGuards(router, crmViaBookingSql("CrmBookingAmendmentRequest")); }
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { actorId } = require("../services/saAccess");
const { canApproveBookingAmendment } = require("../services/approvalService");
const { emitNotification } = require("../services/notify");
const { bumpCacheVersion } = require("../redis");
const extraChargesRouter = require("./crmExtraCharges");
const parkingRouter = require("./crmParking");
const coApplicantRouter = require("./crmCoApplicant");

router.use(apiRateLimit);
router.use(authMiddleware);

const LIST_SELECT = `
  SELECT r.*,
         b.BookingNo,
         COALESCE(bn.ProjectName, b.ProjectName) AS ProjectName,
         COALESCE(bn.UnitNo,      b.UnitNo)      AS UnitNo,
         a.ApplicantName,
         reqBy.name AS RequestedByName, revBy.name AS ReviewedByName,
         ec.Description AS TargetExtraDescription, ec.TotalAmount AS TargetExtraTotalAmount,
         pa.ParkingSlotNo AS TargetParkingSlotNo, pm.ParkingType AS TargetParkingType, pa.TotalAmount AS TargetParkingTotalAmount,
         ca.Name AS TargetCoApplicantName, ca.Relation AS TargetCoApplicantRelation
  FROM dbo.CrmBookingAmendmentRequest r
  JOIN dbo.CrmBooking b ON b.Id = r.BookingId
  JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
  LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId
  LEFT JOIN dbo.Users reqBy ON reqBy.id = r.RequestedBy
  LEFT JOIN dbo.Users revBy ON revBy.id = r.ReviewedBy
  LEFT JOIN dbo.CrmExtraCharge ec ON r.ChangeType = 'ExtraCharge' AND ec.Id = r.TargetId
  LEFT JOIN dbo.CrmParkingAllotment pa ON r.ChangeType = 'ParkingAllotment' AND pa.Id = r.TargetId
  LEFT JOIN dbo.ParkingMaster pm ON pm.Id = pa.ParkingMasterId
  LEFT JOIN dbo.CrmCoApplicant ca ON r.ChangeType = 'CoApplicant' AND ca.Id = r.TargetId
`;

// ── List: server-side paging / search / sort / status counts ─────────────────
// Same contract as CrmHandover / CrmServiceTickets:
//   GET /?page=1&pageSize=25&search=&status=&sortKey=&sortDir=&companyId=&projectId=&blockId=
//   → { rows, total, counts: { All, Pending, Approved, Rejected } }
// `counts` honours search + company/project/block but NOT status, so the
// tabs always show what each status would contain. Without `page` the
// legacy full-array response is returned so existing callers keep working.
const AMD_STATUSES = ["Pending", "Approved", "Rejected"];
const AMD_SORT = {
  BookingNo: "b.BookingNo",
  ApplicantName: "a.ApplicantName",
  ChangeType: "r.ChangeType",
  RequestedByName: "reqBy.name",
  Status: "r.Status",
  RequestedAt: "r.RequestedAt",
  ReviewedAt: "r.ReviewedAt",
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function buildAmdWhere(request, query, includeStatus, projectScope = null) {
  const conds = [];
  if (projectScope) conds.push(require("../services/projectScope").projectPredicate(projectScope, "b.ProjectId", "").trim());
  const intOf = (v) => { const x = parseInt(v, 10); return Number.isInteger(x) ? x : null; };
  const companyId = intOf(query.companyId);
  const projectId = intOf(query.projectId);
  const blockId = intOf(query.blockId);
  if (companyId) { request.input("companyId", sql.Int, companyId); conds.push("b.CompanyId = @companyId"); }
  if (projectId) { request.input("projectId", sql.Int, projectId); conds.push("b.ProjectId = @projectId"); }
  if (blockId)   { request.input("blockId", sql.Int, blockId);     conds.push("COALESCE(um.BlockId, b.BlockId) = @blockId"); }
  const search = String(query.search || "").trim().slice(0, 100);
  if (search) {
    request.input("search", sql.NVarChar(220), `%${search.replace(/[\[%_]/g, "[$&]")}%`);
    conds.push("(a.ApplicantName LIKE @search OR b.BookingNo LIKE @search OR ISNULL(b.UnitNo, N'') LIKE @search OR ISNULL(b.ProjectName, N'') LIKE @search OR ISNULL(r.Reason, N'') LIKE @search)");
  }
  if (includeStatus && AMD_STATUSES.includes(query.status)) {
    request.input("status", sql.NVarChar(20), query.status);
    conds.push("r.Status = @status");
  }
  if (query.from) {
    if (!DATE_RE.test(String(query.from))) throw Object.assign(new Error("Invalid 'from' date (expected YYYY-MM-DD)"), { status: 400 });
    request.input("from", sql.Date, query.from);
    conds.push("CAST(r.RequestedAt AS DATE) >= @from");
  }
  if (query.to) {
    if (!DATE_RE.test(String(query.to))) throw Object.assign(new Error("Invalid 'to' date (expected YYYY-MM-DD)"), { status: 400 });
    request.input("to", sql.Date, query.to);
    conds.push("CAST(r.RequestedAt AS DATE) <= @to");
  }
  return conds.length ? "WHERE " + conds.join(" AND ") : "";
}

// GET / — every amendment request, optionally filtered by ?status=Pending.
// Powers the approver-facing review list.
router.get("/", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const pool = getPool();

    if (req.query.page === undefined) {
      const r0 = pool.request();
      const where = buildAmdWhere(r0, req.query, true, req.projectScope);
      const result = await r0.query(`${LIST_SELECT} ${where} ORDER BY r.RequestedAt DESC`);
      return res.json(result.recordset);
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 25));
    const sortCol = Object.hasOwn(AMD_SORT, req.query.sortKey) ? AMD_SORT[req.query.sortKey] : AMD_SORT.RequestedAt;
    const dir = req.query.sortDir === "asc" ? "ASC" : "DESC";

    const countReq = pool.request();
    const countWhere = buildAmdWhere(countReq, req.query, false, req.projectScope);
    const countRes = await countReq.query(
      `SELECT r.Status, COUNT(*) AS C FROM dbo.CrmBookingAmendmentRequest r
       JOIN dbo.CrmBooking b ON b.Id = r.BookingId
       JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
       LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId
       ${countWhere} GROUP BY r.Status`
    );
    const counts = { All: 0 };
    for (const row of countRes.recordset) { counts[row.Status] = row.C; counts.All += row.C; }
    const total = AMD_STATUSES.includes(req.query.status) ? (counts[req.query.status] || 0) : counts.All;

    const pageReq = pool.request();
    const pageWhere = buildAmdWhere(pageReq, req.query, true, req.projectScope);
    pageReq.input("offset", sql.Int, (page - 1) * pageSize);
    pageReq.input("pageSize", sql.Int, pageSize);
    const rowsRes = await pageReq.query(
      `${LIST_SELECT} ${pageWhere} ORDER BY ${sortCol} ${dir}, r.Id DESC OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`
    );
    // statusCounts (no All) for the sheet page's tabs; counts kept for other callers.
    const { All: _all, ...statusCounts } = counts;
    res.json({ rows: rowsRes.recordset, total, counts, statusCounts, page, pageSize });
  } catch (e) {
    console.error("[crm-booking-amendments] GET / error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// GET /booking/:bookingId — pending requests for one booking, for the
// pending-badge shown on the Booking Detail page's Extra Charges/Parking
// sections.
router.get("/booking/:bookingId", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = parseId(req.params.bookingId);
    if (bookingId === null) return res.status(400).json({ error: "Invalid bookingId" });
    const result = await pool.request().input("bid", sql.Int, bookingId)
      .query(`${LIST_SELECT} WHERE r.BookingId = @bid AND r.Status = '${CrmStatus.PENDING}' ORDER BY r.RequestedAt DESC`);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-booking-amendments] GET /booking error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:id — single amendment detail (supports deep-links & Approval Inbox preview).
router.get("/:id", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const result = await pool.request().input("id", sql.Int, id)
      .query(`${LIST_SELECT} WHERE r.Id = @id`);
    if (!result.recordset.length) return res.status(404).json({ error: "Amendment request not found" });
    res.json(result.recordset[0]);
  } catch (e) {
    console.error("[crm-booking-amendments] GET /:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

const readDecisionNotes = (body) => {
  const raw = body?.Notes ?? body?.note ?? body?.Remarks ?? body?.reason ?? null;
  if (raw == null) return null;
  const s = String(raw).trim();
  return s ? s.slice(0, 500) : null;
};

// PUT /:id/approve — apply the queued change for real, then notify the
// Agreement's assigned legal executive (if any) that a booking's financial
// details changed after documents were already under verification, so they
// know to check whether anything needs re-issuing. Admin/super_admin/
// marketing_head only, same approver set crm-bookings itself uses.
router.put("/:id/approve", requirePageRight("crm-bookings", "view"), async (req, res) => {
  if (!(await canApproveBookingAmendment(req.user?.userId ?? req.user?.id ?? null, req.user?.role)))
    return res.status(403).json({ error: "You are not authorised to approve booking amendments" });
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const notes = readDecisionNotes(req.body);

    const row = await pool.request().input("id", sql.Int, id)
      .query("SELECT * FROM dbo.CrmBookingAmendmentRequest WHERE Id = @id");
    if (!row.recordset.length) return res.status(404).json({ error: "Amendment request not found" });
    const reqRow = row.recordset[0];
    if (reqRow.Status !== CrmStatus.PENDING) return res.status(400).json({ error: `This request is already ${reqRow.Status}` });

    let proposedChange;
    try {
      proposedChange = JSON.parse(reqRow.ProposedChange || "{}");
    } catch {
      return res.status(400).json({ error: "Stored ProposedChange JSON on this amendment request is invalid" });
    }
    const actor = actorId(req);
    let applyResult;

    // The apply* call and the request's own status flip to Approved must
    // succeed or fail together — without a transaction, a failure between
    // them (e.g. the UPDATE below hitting a dropped connection) leaves the
    // change already applied (extra charge added, parking allotted, co-
    // applicant edited) but the request still sitting Pending, open to
    // being approved a second time and double-applying it.
    const tx = pool.transaction();
    await tx.begin();
    try {
      // Re-read under a lock: two approvals at once (a double click, two
      // approvers) both passed the Pending check above and both applied the
      // change — the extra charge / parking added twice.
      const live = (await tx.request().input("id", sql.Int, id)
        .query("SELECT Status FROM dbo.CrmBookingAmendmentRequest WITH (UPDLOCK, HOLDLOCK) WHERE Id = @id")).recordset[0];
      if (live?.Status !== CrmStatus.PENDING) {
        await tx.rollback();
        return res.status(409).json({ error: `This request is already ${live?.Status || "gone"}` });
      }
      if (reqRow.ChangeType === "ExtraCharge") {
        if (reqRow.Action === "Add") applyResult = await extraChargesRouter.applyAddExtraCharge(tx, reqRow.BookingId, proposedChange, actor);
        else if (reqRow.Action === "Edit") applyResult = await extraChargesRouter.applyEditExtraCharge(tx, reqRow.TargetId, proposedChange, actor);
        else if (reqRow.Action === "Release") applyResult = await extraChargesRouter.applyReleaseExtraCharge(tx, reqRow.TargetId);
        // Unrecognized Action on a known ChangeType — reject rather than fall
        // through to marking this Approved with nothing actually applied.
        // (Guards against bad/legacy data or a future Action value added on
        // the request-creation side — crmExtraCharges.js/crmParking.js —
        // without a matching branch here.)
        else { await tx.rollback(); return res.status(400).json({ error: `Unknown Action "${reqRow.Action}" for ChangeType ExtraCharge` }); }
      } else if (reqRow.ChangeType === "ParkingAllotment") {
        if (reqRow.Action === "Add") applyResult = await parkingRouter.applyAddParking(tx, reqRow.BookingId, proposedChange, actor);
        else if (reqRow.Action === "Edit") applyResult = await parkingRouter.applyEditParking(tx, reqRow.TargetId, proposedChange);
        // force=true: admin has approved this post-Agreement change; bypasses
        // the "already paid" guard and returns a creditAmount if applicable.
        else if (reqRow.Action === "Release") applyResult = await parkingRouter.applyReleaseParking(tx, reqRow.TargetId, actor, reqRow.Reason, true);
        else { await tx.rollback(); return res.status(400).json({ error: `Unknown Action "${reqRow.Action}" for ChangeType ParkingAllotment` }); }
      } else if (reqRow.ChangeType === "CoApplicant") {
        if (reqRow.Action === "Add") applyResult = await coApplicantRouter.applyAddCoApplicant(tx, reqRow.BookingId, proposedChange, actor);
        else if (reqRow.Action === "Edit") applyResult = await coApplicantRouter.applyEditCoApplicant(tx, reqRow.TargetId, proposedChange, actor);
        else if (reqRow.Action === "Remove") applyResult = await coApplicantRouter.applyRemoveCoApplicant(tx, reqRow.TargetId);
        else { await tx.rollback(); return res.status(400).json({ error: `Unknown Action "${reqRow.Action}" for ChangeType CoApplicant` }); }
      } else {
        await tx.rollback();
        return res.status(400).json({ error: `Unknown ChangeType: ${reqRow.ChangeType}` });
      }

      await tx.request()
        .input("id", sql.Int, id)
        .input("rb", sql.Int, actor)
        .input("notes", sql.NVarChar(500), notes)
        .query(`
          UPDATE dbo.CrmBookingAmendmentRequest SET
            Status = '${CrmStatus.APPROVED}', ReviewedBy = @rb, ReviewedAt = SYSDATETIME(), ReviewNotes = @notes
          WHERE Id = @id
        `);

      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }

    await bumpCacheVersion("crm-bookings", "crm-applications").catch(() => {});

    // Legal visibility — this booking's financial details just changed
    // after its Agreement documents were already under verification.
    const agreement = await pool.request().input("bid", sql.Int, reqRow.BookingId)
      .query("SELECT TOP 1 Id, AgreementNo, LegalExecutiveId FROM dbo.CrmAgreement WHERE BookingId = @bid ORDER BY CASE WHEN Status = 'Cancelled' THEN 1 ELSE 0 END, Id DESC");
    if (agreement.recordset.length && agreement.recordset[0].LegalExecutiveId) {
      const ag = agreement.recordset[0];
      await emitNotification(pool, ag.LegalExecutiveId, "crm_booking_amendment_approved",
        "Booking Details Changed — Recheck Documents",
        `${ag.AgreementNo}: a ${reqRow.ChangeType} ${reqRow.Action.toLowerCase()} was approved after documents were already under verification (reason: ${reqRow.Reason}). Please check whether anything needs re-issuing.`,
        ag.Id, "crm_agreement");
    }

    if (reqRow.RequestedBy && Number(reqRow.RequestedBy) !== Number(actor)) {
      await emitNotification(pool, reqRow.RequestedBy, "crm_booking_amendment_approved_requester",
        "Amendment Request Approved",
        `Your requested ${reqRow.ChangeType} ${reqRow.Action.toLowerCase()} has been approved and applied to the booking.`,
        id, "crm_booking_amendment");
    }

    // If releasing parking on a fully-paid booking generated a credit,
    // notify the approver so the accounts team can process the refund.
    if (applyResult?.creditAmount) {
      await emitNotification(pool, actor, "crm_booking_amendment_credit",
        "Refund Required — Parking Released Post-Payment",
        applyResult.creditNote,
        reqRow.BookingId, "crm_booking");
    }

    res.json({ success: true, ...applyResult });
  } catch (e) {
    console.error("[crm-booking-amendments] approve error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// PUT /:id/reject — close the request without applying anything.
router.put("/:id/reject", requirePageRight("crm-bookings", "view"), async (req, res) => {
  if (!(await canApproveBookingAmendment(req.user?.userId ?? req.user?.id ?? null, req.user?.role)))
    return res.status(403).json({ error: "You are not authorised to reject booking amendments" });
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const notes = readDecisionNotes(req.body);

    const row = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, RequestedBy FROM dbo.CrmBookingAmendmentRequest WHERE Id = @id");
    if (!row.recordset.length) return res.status(404).json({ error: "Amendment request not found" });
    if (row.recordset[0].Status !== CrmStatus.PENDING) return res.status(400).json({ error: `This request is already ${row.recordset[0].Status}` });

    const upd = await pool.request()
      .input("id", sql.Int, id)
      .input("rb", sql.Int, actorId(req))
      .input("notes", sql.NVarChar(500), notes)
      .query(`
        UPDATE dbo.CrmBookingAmendmentRequest SET
          Status = '${CrmStatus.REJECTED}', ReviewedBy = @rb, ReviewedAt = SYSDATETIME(), ReviewNotes = @notes
        WHERE Id = @id AND Status = '${CrmStatus.PENDING}'
      `);
    // Approved a moment ago by someone else: never mark an applied change Rejected.
    if (!upd.rowsAffected[0]) return res.status(409).json({ error: "This request was just reviewed by someone else — refresh" });
    // Single write — reject applies nothing, so there's no compound-write
    // atomicity risk here the way approve above has.

    await bumpCacheVersion("crm-bookings").catch(() => {});

    if (row.recordset[0].RequestedBy) {
      await emitNotification(pool, row.recordset[0].RequestedBy, "crm_booking_amendment_rejected",
        "Amendment Request Rejected",
        notes ? `Your requested change was rejected: ${notes}` : "Your requested change was rejected.",
        id, "crm_booking_amendment");
    }

    res.json({ success: true });
  } catch (e) {
    console.error("[crm-booking-amendments] reject error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/withdraw — lets the requester (or a booking editor) withdraw a still-Pending request.
router.put("/:id/withdraw", requirePageRight("crm-bookings", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const row = await pool.request().input("id", sql.Int, id)
      .query("SELECT Status, RequestedBy FROM dbo.CrmBookingAmendmentRequest WHERE Id = @id");
    if (!row.recordset.length) return res.status(404).json({ error: "Amendment request not found" });
    const actor = actorId(req);
    const { hasAnyPageAction } = require("../middleware/requirePageRight");
    const isRequester = row.recordset[0].RequestedBy != null && Number(row.recordset[0].RequestedBy) === Number(actor);
    const canEditBookings = await hasAnyPageAction(req, "crm-bookings", ["edit"]).catch(() => false);
    if (!isRequester && !canEditBookings) {
      return res.status(403).json({ error: "Only the requester or a booking editor can withdraw this amendment." });
    }
    if (row.recordset[0].Status !== CrmStatus.PENDING) {
      return res.status(409).json({ error: `This request is already ${row.recordset[0].Status}` });
    }
    const reason = readDecisionNotes(req.body);
    const note = reason ? `Withdrawn by requester: ${reason}`.slice(0, 500) : "Withdrawn by requester";
    const upd = await pool.request()
      .input("id", sql.Int, id)
      .input("rb", sql.Int, actor)
      .input("notes", sql.NVarChar(500), note)
      .query(`
        UPDATE dbo.CrmBookingAmendmentRequest SET
          Status = '${CrmStatus.REJECTED}', ReviewedBy = @rb, ReviewedAt = SYSDATETIME(), ReviewNotes = @notes
        WHERE Id = @id AND Status = '${CrmStatus.PENDING}'
      `);
    if (!upd.rowsAffected[0]) return res.status(409).json({ error: "This request was just reviewed — refresh" });
    await bumpCacheVersion("crm-bookings").catch(() => {});
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-booking-amendments] withdraw error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
