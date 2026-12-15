const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const { CrmStatus } = require("../constants/crmStatuses");
const router = express.Router();
// Project access: a restricted user gets 403 on records outside their projects.
{ const { crmProjectGuards, crmViaBookingSql } = require("../services/projectScope"); crmProjectGuards(router, crmViaBookingSql("CrmNoc")); }
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { actorId, requireUserEmail } = require("../services/saAccess");
const { getNextDocNumber } = require("../services/docNumber");
// Approve/reject is gated to admin/super_admin/marketing_head via this shared
// engine — same mechanism BOQ/Purchase Orders/etc. use — instead of any
// editor being able to self-approve a NOC on this page.
const { transition: approvalTransition } = require("../services/approvalService");
const { requireActiveBooking, resolveNocType } = require("../services/crmWorkflowGuards");
const { assertBookingProjectScope } = require("../services/assertBookingProjectScope");

router.use(apiRateLimit);
router.use(authMiddleware);

const NOC_TYPES = ["Organisation", "Bank"];

const NOC_SELECT = `
  SELECT n.*, b.BookingNo,
         COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo,
         COALESCE(bn.ProjectName, b.ProjectName) AS ProjectName,
         a.ApplicantName, a.Mobile, b.ApplicationId,
         -- the Agreement for Sale the NOC rests on (the live one before a cancelled one)
         ag.AgreementNo, ag.Status AS AgreementStatus
  FROM dbo.CrmNoc n
  JOIN dbo.CrmBooking b ON b.Id = n.BookingId
  JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
  OUTER APPLY (SELECT TOP 1 x.AgreementNo, x.Status FROM dbo.CrmAgreement x WHERE x.BookingId = b.Id
               ORDER BY CASE WHEN x.Status = 'Cancelled' THEN 1 ELSE 0 END, x.Id DESC) ag
`;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// ── List: server-side paging / search / sort / status counts ─────────────────
// Same contract as CrmPossessionNotice / CrmMutation:
//   GET /?page=1&pageSize=25&search=&status=&sortKey=&sortDir=&type=&companyId=&projectId=&blockId=
//   → { rows, total, counts: { All, Pending, Approved, Issued, Rejected } }
// `counts` honours type + search + company/project/block but NOT status, so
// the tabs always show what each status would contain. Without `page` the
// legacy full-array response is returned so existing callers keep working.
const NOC_STATUSES = ["Pending", "Approved", "Issued", "Rejected"];
const NOC_SORT = {
  NocNo: "n.NocNo",
  ApplicantName: "a.ApplicantName",
  BookingNo: "b.BookingNo",
  NocType: "n.NocType",
  Status: "n.Status",
  IssuedDate: "n.IssuedDate",
  CreatedAt: "n.CreatedAt",
  NocDate: "n.NocDate",
  ApprovalDate: "n.ApprovalDate",
  LoanAmount: "n.LoanAmount",
  ProjectName: "COALESCE(bn.ProjectName, b.ProjectName)",
};
function buildNocWhere(request, query, includeStatus, projectScope = null) {
  const conds = [];
  if (projectScope) conds.push(require("../services/projectScope").projectPredicate(projectScope, "b.ProjectId", "").trim());
  const intOf = (v) => { const x = parseInt(v, 10); return Number.isInteger(x) ? x : null; };
  const companyId = intOf(query.companyId);
  const projectId = intOf(query.projectId);
  const blockId = intOf(query.blockId);
  if (companyId) { request.input("companyId", sql.Int, companyId); conds.push("b.CompanyId = @companyId"); }
  if (projectId) { request.input("projectId", sql.Int, projectId); conds.push("b.ProjectId = @projectId"); }
  if (blockId)   { request.input("blockId", sql.Int, blockId);     conds.push("b.BlockId = @blockId"); }
  if (NOC_TYPES.includes(query.type)) { request.input("type", sql.NVarChar(30), query.type); conds.push("n.NocType = @type"); }
  const search = String(query.search || "").trim().slice(0, 100);
  if (search) {
    request.input("search", sql.NVarChar(220), `%${search.replace(/[\[%_]/g, "[$&]")}%`);
    conds.push("(a.ApplicantName LIKE @search OR b.BookingNo LIKE @search OR n.NocNo LIKE @search OR COALESCE(bn.UnitNo, b.UnitNo) LIKE @search)");
  }
  // Requested between two dates (either end optional).
  if (ISO_DATE.test(query.dateFrom || "")) { request.input("dateFrom", sql.Date, query.dateFrom); conds.push("n.NocDate >= @dateFrom"); }
  if (ISO_DATE.test(query.dateTo || "")) { request.input("dateTo", sql.Date, query.dateTo); conds.push("n.NocDate < DATEADD(day, 1, @dateTo)"); }
  if (includeStatus && NOC_STATUSES.includes(query.status)) {
    request.input("status", sql.NVarChar(30), query.status);
    conds.push("n.Status = @status");
  }
  return conds.length ? "WHERE " + conds.join(" AND ") : "";
}

// GET / — all NOCs
router.get("/", requirePageRight("crm-noc", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const SELECT_WITH_BLOCK = `${NOC_SELECT} LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId`;
    const sortCol = Object.hasOwn(NOC_SORT, req.query.sortKey) ? NOC_SORT[req.query.sortKey] : NOC_SORT.CreatedAt;
    const dir = req.query.sortDir === "asc" ? "ASC" : "DESC";

    // No page: every matching row, sorted (the Excel export, and callers that read the whole list).
    if (req.query.page === undefined) {
      const r0 = pool.request();
      const where = buildNocWhere(r0, req.query, true, req.projectScope);
      const result = await r0.query(`${SELECT_WITH_BLOCK} ${where} ORDER BY ${sortCol} ${dir}, n.Id DESC`);
      return res.json(result.recordset);
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 25));

    const countReq = pool.request();
    const countWhere = buildNocWhere(countReq, req.query, false, req.projectScope);
    const countRes = await countReq.query(
      `SELECT n.Status, COUNT(*) AS C FROM dbo.CrmNoc n
       JOIN dbo.CrmBooking b ON b.Id = n.BookingId
       JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
       LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
       ${countWhere} GROUP BY n.Status`
    );
    const counts = { All: 0 };
    for (const row of countRes.recordset) { counts[row.Status] = row.C; counts.All += row.C; }
    const total = NOC_STATUSES.includes(req.query.status) ? (counts[req.query.status] || 0) : counts.All;

    const pageReq = pool.request();
    const pageWhere = buildNocWhere(pageReq, req.query, true, req.projectScope);
    pageReq.input("offset", sql.Int, (page - 1) * pageSize);
    pageReq.input("pageSize", sql.Int, pageSize);
    const rowsRes = await pageReq.query(
      `${SELECT_WITH_BLOCK} ${pageWhere} ORDER BY ${sortCol} ${dir}, n.Id DESC OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`
    );
    // The sheet page's tabs: by status (as counts, no All) and by type across every type under the other filters.
    const typeReq = pool.request();
    const typeWhere = buildNocWhere(typeReq, { ...req.query, type: undefined }, false, req.projectScope);
    const typeRes = await typeReq.query(
      `SELECT n.NocType, COUNT(*) AS C FROM dbo.CrmNoc n
       JOIN dbo.CrmBooking b ON b.Id = n.BookingId
       JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
       LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
       ${typeWhere} GROUP BY n.NocType`
    );
    const typeCounts = Object.fromEntries(typeRes.recordset.map((r) => [r.NocType, r.C]));
    const { All: _all, ...statusCounts } = counts;
    res.json({ rows: rowsRes.recordset, total, counts, statusCounts, typeCounts, page, pageSize });
  } catch (e) {
    console.error("[crm-noc] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /booking/:bookingId/context — everything the "Request NOC" dialog
// needs the instant a booking is picked, so staff see the real gate
// (Agreement must exist) and every field the form can be pre-filled from
// *before* filling the form, instead of typing everything and only finding
// out it's rejected on submit.
router.get("/booking/:bookingId/context", requirePageRight("crm-noc", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = parseId(req.params.bookingId);
    if (bookingId === null) return res.status(400).json({ error: "Invalid bookingId" });

    const booking = await pool.request().input("bid", sql.Int, bookingId).query(`
      SELECT b.Id, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName, a.Mobile,
             ISNULL(b.GrandTotal, b.TotalValue) AS GrandTotal
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
      WHERE b.Id = @bid
    `);
    if (!booking.recordset.length) return res.status(404).json({ error: "Booking not found" });

    const agreement = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT TOP 1 Id, AgreementNo, Status FROM dbo.CrmAgreement WHERE BookingId = @bid ORDER BY CreatedAt DESC");

    const existingNocs = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT Id, NocNo, NocType, Status FROM dbo.CrmNoc WHERE BookingId = @bid ORDER BY CreatedAt DESC");

    // The customer's own bank account on file (KYC/Welcome Call) — kept in
    // the response for reference/display only. It is NOT the pre-fill source
    // for a Bank NOC's lender fields below — that was the bug: a Bank NOC
    // exists for the LENDING bank, and the customer's personal KYC account is
    // a different bank entirely more often than not.
    const bankDetail = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT BankName, AccountNo, IfscCode FROM dbo.CrmCustomerBankDetail WHERE BookingId = @bid");

    // The actual lender record (Home Loan Tracking) — real BankName/
    // LoanAccountNo/LoanAmount the bank itself sanctioned, not a guess. Null
    // when no loan has been recorded yet; the frontend leaves the Bank NOC
    // fields blank in that case rather than falling back to a wrong source.
    const loanDetail = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT BankName, LoanAccountNo, LoanAmount, SanctionStatus FROM dbo.CrmLoanDetail WHERE BookingId = @bid");

    res.json({
      booking: booking.recordset[0],
      agreement: agreement.recordset[0] || null,
      existingNocs: existingNocs.recordset,
      customerBankDetail: bankDetail.recordset[0] || null,
      loanDetail: loanDetail.recordset[0] || null,
    });
  } catch (e) {
    console.error("[crm-noc] GET /booking/:id/context error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /by-booking — look up the NOC row for a specific booking (+ optional
// nocType filter). Used exclusively by the frontend deep-link handler so it
// can resolve a NOC regardless of which page of the paginated list it lives
// on — scanning `nocs` (paginated first page) silently missed NOCs on page
// 2+ and fell through to opening the Create dialog incorrectly.
router.get("/by-booking", requirePageRight("crm-noc", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = req.query.bookingId ? parseInt(req.query.bookingId, 10) : null;
    if (!bookingId || isNaN(bookingId)) return res.status(400).json({ error: "bookingId is required" });
    const { nocType } = req.query;
    const req0 = pool.request().input("bid", sql.Int, bookingId);
    const conds = ["n.BookingId = @bid"];
    if (nocType && ["Bank", "Organisation"].includes(nocType)) {
      req0.input("nt", sql.NVarChar(30), nocType);
      conds.push("n.NocType = @nt");
    }
    // Same project scope as the list — a user only finds NOCs of their projects.
    if (req.projectScope) conds.push(require("../services/projectScope").projectPredicate(req.projectScope, "b.ProjectId", "").trim());
    const result = await req0.query(
      `${NOC_SELECT} WHERE ${conds.join(" AND ")} ORDER BY n.CreatedAt DESC`
    );
    // Return the most-recent matching NOC (null if none exists — frontend
    // treats null as "go ahead and open the create dialog").
    res.json(result.recordset[0] || null);
  } catch (e) {
    console.error("[crm-noc] GET /by-booking error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /eligible-bookings — bookings eligible for a new NOC. NOC is a single

// step per booking (never both Bank and Organisation — see resolveNocType in
// crmWorkflowGuards.js), so this returns each candidate along with its
// resolved type; the frontend no longer offers a manual type choice.
// The optional ?type= filter narrows to bookings whose resolved type
// matches (kept for the page's Bank/Organisation filter tabs).
router.get("/eligible-bookings", requirePageRight("crm-noc", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const { type } = req.query; // "Bank" | "Organisation" | "" (= no filter)
    const typeFilter = NOC_TYPES.includes(type) ? type : null;
    const scope = req.projectScope ? require("../services/projectScope").projectPredicate(req.projectScope, "b.ProjectId") : "";
    const candidates = await pool.request().query(`
      SELECT b.Id, b.BookingNo,
             COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo,
             a.ApplicantName,
             CASE WHEN b.FinancingType = 'LoanFinanced' OR EXISTS (
               SELECT 1 FROM dbo.CrmLoanDetail ld WHERE ld.BookingId = b.Id
                 AND ld.SanctionStatus NOT IN ('NotApplied', 'Rejected', 'Closed')
             ) THEN 'Bank' ELSE 'Organisation' END AS NocType,
             CASE WHEN b.FinancingType = 'LoanFinanced' OR EXISTS (
               SELECT 1 FROM dbo.CrmLoanDetail ld WHERE ld.BookingId = b.Id
                 AND ld.SanctionStatus NOT IN ('NotApplied', 'Rejected', 'Closed')
             ) THEN 1 ELSE 0 END AS HasLoan
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
      WHERE b.IsActive = 1
        AND b.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
        ${scope}
        -- Agreement for Sale, registered at the Sub-Registrar, is mandatory
        -- for every unit and plot booking regardless of project type. A
        -- parking-only booking has no NOC step.
        AND ISNULL(b.IsParkingOnly, 0) = 0
        AND EXISTS (SELECT 1 FROM dbo.CrmAgreement ag WHERE ag.BookingId = b.Id AND ag.Status = '${CrmStatus.REGISTERED}')
        -- one NOC ever per booking, of whichever type applies
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmNoc n WHERE n.BookingId = b.Id AND n.Status <> '${CrmStatus.REJECTED}')
      ORDER BY b.BookingNo
    `);
    const filtered = typeFilter
      ? candidates.recordset.filter((c) => c.NocType === typeFilter)
      : candidates.recordset;
    res.json(filtered);
  } catch (e) {
    console.error("[crm-noc] GET /eligible-bookings error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:id — one NOC with everything its record page shows (the same columns as the list). The project guard on :id
// keeps it to the user's projects.
router.get("/:id", requirePageRight("crm-noc", "view"), async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const r = await getPool().request().input("id", sql.Int, id).query(`${NOC_SELECT} WHERE n.Id = @id`);
    if (!r.recordset.length) return res.status(404).json({ error: "NOC not found" });
    res.json(r.recordset[0]);
  } catch (e) {
    console.error("[crm-noc] GET /:id error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST / — request a NOC. Gated on an Agreement existing for the booking —
// deliberately not a stricter "Executed" gate: a Bank NOC (loan clearance/
// disbursement condition) can legitimately need to be requested while the
// agreement is still being finalized, unlike Org NOC which typically comes
// later. Both need the transaction (the agreement) to exist to reference,
// which is the one threshold true for both types without guessing at
// exactly when each is supposed to fire.
router.post("/", requirePageRight("crm-noc", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    if (!b.BookingId) return res.status(400).json({ error: "BookingId is required" });
    const bookingId = parseInt(b.BookingId);
    // The booking comes in the body, which the path guards don't see.
    if (!(await require("../services/projectScope").assertBookingAllowed(req, res, bookingId))) return;

    const projectId = await assertBookingProjectScope(req, res, bookingId);
    if (projectId === false) return;

    const activeErr = await requireActiveBooking(pool, bookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    // Both NOC types require the Agreement for Sale to be physically registered
    // at the Sub-Registrar's Office (AgreementStatus = 'Registered') — for
    // every project type, no exception.
    // Bank NOC: releases the lender's charge on the unit.
    // Org NOC: confirms builder has no objection — only meaningful once AFS is
    // legally registered, not just drafted or executed.
    const agrStatus = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT TOP 1 Status FROM dbo.CrmAgreement WHERE BookingId = @bid ORDER BY CreatedAt DESC");
    const agrStatusVal = agrStatus.recordset[0]?.Status;
    if (!agrStatusVal) {
      return res.status(400).json({ error: "NOC requires an Agreement for Sale to exist for this booking first" });
    }
    if (agrStatusVal !== "Registered") {
      return res.status(400).json({ error: "NOC can only be requested once the Agreement for Sale is registered at the Sub-Registrar's Office (current status: " + agrStatusVal + ")" });
    }

    // NOC is a SINGLE step per booking, not a free choice of type — the
    // bank's NOC and the developer's NOC serve the same purpose (clearing
    // the booking to proceed), so a booking only ever gets one, decided by
    // how it's financed (see resolveNocType in crmWorkflowGuards.js). The
    // client is expected to send the resolved type (it reads it off
    // /eligible-bookings' HasLoan flag), but this is re-derived and
    // enforced server-side rather than trusted from the request body.
    const requestedType = NOC_TYPES.includes(b.NocType) ? b.NocType : null;
    const { nocType: resolvedType } = await resolveNocType(pool, bookingId);
    if (requestedType && requestedType !== resolvedType) {
      return res.status(400).json({
        error: `This booking's NOC is ${resolvedType} (based on its financing) — a ${requestedType} NOC does not apply here.`,
      });
    }
    const nocType = resolvedType;

    // One NOC per type per booking — enforced above as one NOC per booking
    // overall, this is just the underlying uniqueness guard.
    const existingOpen = await pool.request()
      .input("bid", sql.Int, bookingId)
      .input("t",   sql.NVarChar(30), nocType)
      .query("SELECT TOP 1 NocNo FROM dbo.CrmNoc WHERE BookingId = @bid AND NocType = @t AND Status <> 'Rejected'");
    if (existingOpen.recordset.length) {
      return res.status(409).json({
        error: `A ${nocType} NOC (${existingOpen.recordset[0].NocNo}) already exists for this booking.`,
      });
    }

    const nocNo = await getNextDocNumber(pool, "NOC", "NOC");

    const result = await pool.request()
      .input("no",   sql.NVarChar(30),  nocNo)
      .input("bid",  sql.Int,           parseInt(b.BookingId))
      .input("type", sql.NVarChar(30),  nocType)
      .input("dt",   sql.Date,          b.NocDate || null)
      .input("reason", sql.NVarChar(500), b.Reason || null)
      .input("bank", sql.NVarChar(255), b.BankName || null)
      .input("acc",  sql.NVarChar(100), b.LoanAccountNo || null)
      .input("lamt", sql.Decimal(18,2), b.LoanAmount != null && b.LoanAmount !== "" ? parseFloat(b.LoanAmount) : null)
      .input("note", sql.NVarChar(sql.MAX), b.Notes || null)
      .input("cb",   sql.Int,           actorId(req))
      .query(`
        INSERT INTO dbo.CrmNoc
          (NocNo, BookingId, NocType, NocDate, Reason, BankName, LoanAccountNo, LoanAmount, Status, Notes, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@no, @bid, @type, @dt, @reason, @bank, @acc, @lamt, 'Pending', @note, @cb, SYSDATETIME())
      `);
    res.status(201).json({ success: true, id: result.recordset[0].Id, NocNo: nocNo });

  } catch (e) {
    // A genuine concurrent double-submit (two staff clicking "Request NOC"
    // within milliseconds of each other) can both pass the pre-check SELECT
    // above before either INSERT commits — the second one lands here instead,
    // rejected by UQ_CrmNoc_ActiveNocPerType. Translate that into the same
    // friendly 409 the synchronous pre-check gives, instead of surfacing the
    // raw SQL Server constraint-violation message as an ugly 500.
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique") || e.number === 2601 || e.number === 2627) {
      return res.status(409).json({ error: "An active NOC already exists for this booking — refresh to see it." });
    }
    console.error("[crm-noc] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id — update Notes only. Status is never settable here —
// Approved/Rejected go through the endpoints below, Issued through
// /:id/mark-issued. The legacy LoanSanctionStatus/LoanSanctionDate/
// LoanDisbursementStatus/LoanDisbursementDate columns (from migration 152,
// pre-dating CrmLoanDetail) used to be writable here too — removed: nothing
// downstream (resolveNocType, checkLoanProcessingCleared, the lifecycle bar,
// the Sales Deed page) ever read them, so they were a second, disconnected
// "loan status" a staff member could edit and trust by mistake while the
// real gating value lived only on the Loan Tracking page. The columns
// themselves are left in the schema (old data, no migration needed) but are
// no longer written from here — CrmLoanDetail is the single source of truth.
router.put("/:id", requirePageRight("crm-noc", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });

    const cur0 = await pool.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmNoc WHERE Id = @id");
    if (!cur0.recordset.length) return res.status(404).json({ error: "NOC not found" });
    const activeErr0 = await requireActiveBooking(pool, cur0.recordset[0].BookingId);
    if (activeErr0) return res.status(400).json({ error: activeErr0 });

    await pool.request()
      .input("id",    sql.Int,  id)
      .input("note",  sql.NVarChar(sql.MAX), b.Notes || null)
      .input("ub",    sql.Int,  actorId(req))
      .query(`
        UPDATE dbo.CrmNoc SET
          Notes = @note, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-noc] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/submit — Rejected -> Pending (resubmit)
router.put("/:id/submit", requirePageRight("crm-noc", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool0 = getPool();
    const cur0 = await pool0.request().input("id", sql.Int, id).query("SELECT BookingId, NocType FROM dbo.CrmNoc WHERE Id = @id");
    if (!cur0.recordset.length) return res.status(404).json({ error: "NOC not found" });
    const activeErr0 = await requireActiveBooking(pool0, cur0.recordset[0].BookingId);
    if (activeErr0) return res.status(400).json({ error: activeErr0 });
    // One live NOC per booking (UQ_CrmNoc_ActiveNocPerType): when a newer one was requested after this was rejected,
    // say so plainly instead of the database's duplicate-key error.
    const live = await pool0.request().input("bid", sql.Int, cur0.recordset[0].BookingId).input("t", sql.NVarChar(30), cur0.recordset[0].NocType).input("id", sql.Int, id)
      .query("SELECT TOP 1 NocNo FROM dbo.CrmNoc WHERE BookingId = @bid AND NocType = @t AND Id <> @id AND Status <> 'Rejected'");
    if (live.recordset.length) {
      return res.status(409).json({ error: `This booking already has ${live.recordset[0].NocNo} in progress. Work on that one; this rejected NOC stays as history.` });
    }

    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const result = await approvalTransition("crm-noc", id, CrmStatus.PENDING, userEmail, req.user?.role);
    res.json({ success: true, status: result.newStatus });
  } catch (e) {
    console.error("[crm-noc] submit error:", e.message);
    res.status(e.status || 400).json({ error: e.message });
  }
});

// PUT /:id/approve — admin/super_admin/marketing_head only, enforced inside
// approvalTransition().
router.put("/:id/approve", requirePageRight("crm-noc", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool0 = getPool();
    const cur0 = await pool0.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmNoc WHERE Id = @id");
    if (!cur0.recordset.length) return res.status(404).json({ error: "NOC not found" });
    const activeErr0 = await requireActiveBooking(pool0, cur0.recordset[0].BookingId);
    if (activeErr0) return res.status(400).json({ error: activeErr0 });

    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const result = await approvalTransition("crm-noc", id, CrmStatus.APPROVED, userEmail, req.user?.role, null, req.user?.userId ?? null);
    // Only the final level approves the NOC - an intermediate level leaves it Pending.
    if (result.newStatus === CrmStatus.APPROVED) {
      await getPool().request()
        .input("id", sql.Int, id)
        .query("UPDATE dbo.CrmNoc SET ApprovalDate = ISNULL(ApprovalDate, CAST(SYSDATETIME() AS DATE)) WHERE Id = @id");
    }
    res.json({ success: true, status: result.newStatus });
  } catch (e) {
    console.error("[crm-noc] approve error:", e.message);
    res.status(e.status || (e.message.includes("not authorized") ? 403 : 400)).json({ error: e.message });
  }
});

// PUT /:id/reject — admin/super_admin/marketing_head only.
router.put("/:id/reject", requirePageRight("crm-noc", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool0 = getPool();
    const cur0 = await pool0.request().input("id", sql.Int, id).query("SELECT BookingId FROM dbo.CrmNoc WHERE Id = @id");
    if (!cur0.recordset.length) return res.status(404).json({ error: "NOC not found" });
    const activeErr0 = await requireActiveBooking(pool0, cur0.recordset[0].BookingId);
    if (activeErr0) return res.status(400).json({ error: activeErr0 });

    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    const result = await approvalTransition("crm-noc", id, CrmStatus.REJECTED, userEmail, req.user?.role, req.body?.note || null, req.user?.userId ?? null);
    res.json({ success: true, status: result.newStatus });
  } catch (e) {
    console.error("[crm-noc] reject error:", e.message);
    res.status(e.status || (e.message.includes("not authorized") ? 403 : 400)).json({ error: e.message });
  }
});

// PUT /:id/mark-issued — a business action (recording physical issuance),
// not an approval decision — any editor can do this once Approved.
router.put("/:id/mark-issued", requirePageRight("crm-noc", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });

    const cur = await pool.request().input("id", sql.Int, id).query("SELECT Status, BookingId FROM dbo.CrmNoc WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "NOC not found" });
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    if (cur.recordset[0].Status !== CrmStatus.APPROVED) {
      return res.status(400).json({ error: `Cannot mark issued — NOC must be Approved (currently '${cur.recordset[0].Status}')` });
    }

    await pool.request().input("id", sql.Int, id)
      .query("UPDATE dbo.CrmNoc SET Status = 'Issued', IssuedDate = CAST(SYSDATETIME() AS DATE), UpdatedAt = SYSDATETIME() WHERE Id = @id");
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-noc] mark-issued error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
