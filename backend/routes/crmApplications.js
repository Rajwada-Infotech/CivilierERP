const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const { unitPrice, rateSqlType } = require("../services/bookingUnits");
const { CrmStatus, DEAD_BOOKING_SQL } = require("../constants/crmStatuses");
const { SA_LEAD_BOOKED } = require("../constants/saStatuses");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
// Project access: a restricted user gets 403 on applications outside their projects.
const { projectParamGuard, projectPredicate, assertProjectAllowed } = require("../services/projectScope");
router.param("id", projectParamGuard("SELECT ProjectId FROM dbo.CrmApplication WHERE Id = @id"));
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const allowRoles = require("../middleware/role");
const { actorId, requireUserEmail, isSuperAdminOnly } = require("../services/saAccess");
const { commissionForBooking } = require("../services/saCommissionGuards");
const { validateSourceChain } = require("../services/sourceChain");
const { advanceApplicationStatus, logStatusChange } = require("../services/crmApplicationWorkflow");
// The generic multi-module approval engine — Submit/Approve/Reject go through
// this so approve/reject is gated to admin/super_admin/dba only (the same
// engine BOQ, Purchase Orders, etc. use), instead of any editor self-approving.
const { transition: approvalTransition } = require("../services/approvalService");
const { createCrmApplicationRecord, createCrmBookingRecord, CrmCreationError, resolveApplicationPaymentPlan, validatePlotSelection, reallocateBookingLines, rebuildLandSchedule, generateMilestonesForBooking } = require("../services/crmEntityCreation");
const { recalculateBookingGst } = require("../services/crmGst");
const { assertVillaBuyerOwnsLand, VillaLandError } = require("../services/villaLand");
const { placeHoldIfNeeded, releaseAllHoldsForApplication, findActiveHold, releaseHold } = require("../services/crmHoldService");
const { recalculateRemainingMilestones, requireActiveBooking } = require("../services/crmWorkflowGuards");
const { releaseAllParkingForApplication, applyAddParking, rollupBookingTotals } = require("../routes/crmParking");
const { ensureBrokerForChannelPartner } = require("../services/channelPartnerBrokerBridge");
const { getApplicationFormPdfBuffer } = require("../services/applicationFormPdf");
const { applyPagination } = require("../services/crmListPagination");

async function getApplicationUnitIds(pool, applicationId, primaryUnitId = null) {
  const lines = await pool.request().input("aid", sql.Int, applicationId).query(`
    SELECT UnitId
    FROM dbo.CrmApplicationUnit
    WHERE ApplicationId = @aid AND Status = N'Active'
    ORDER BY CASE WHEN IsPrimary = 1 THEN 0 ELSE 1 END, UnitId
  `);
  const ids = lines.recordset.map((row) => Number(row.UnitId)).filter(Number.isInteger);
  if (primaryUnitId != null && !ids.includes(Number(primaryUnitId))) ids.unshift(Number(primaryUnitId));
  return ids;
}

async function getApplicationPlotIds(pool, applicationId) {
  const lines = await pool.request().input("aid", sql.Int, applicationId).query(`
    SELECT PlotId FROM dbo.CrmApplicationPlot
    WHERE ApplicationId = @aid AND Status = N'Active'
    ORDER BY CASE WHEN IsPrimary = 1 THEN 0 ELSE 1 END, PlotId
  `);
  return lines.recordset.map((row) => Number(row.PlotId)).filter(Number.isInteger);
}

router.use(authMiddleware);

// Mirrors SaLead.SourceType so source values stay consistent across the
// whole system, not just this module.
const SOURCE_TYPES = ["Ad", "WalkIn", "Referral", "PortalInquiry", "ColdCall", "Website", "EventLead", "Other"];

const APP_SELECT = `
  SELECT
    a.Id, a.ApplicationNo, a.LeadId, a.CustomerId,
    -- Always read from CrmCustomer master so name/mobile corrections propagate instantly.
    COALESCE(cust.CustomerName, a.ApplicantName) AS ApplicantName,
    COALESCE(cust.Mobile,       a.Mobile)        AS Mobile,
    a.AltMobile, a.Email,
    a.ProjectId, a.PreferredUnitId, a.CompanyId,
    (SELECT STRING_AGG(CAST(UnitId AS NVARCHAR(10)), ',') FROM dbo.CrmApplicationUnit au WHERE au.ApplicationId = a.Id AND au.Status = 'Active') AS PreferredUnitIdsCsv,
    (SELECT STRING_AGG(CAST(PlotId AS NVARCHAR(10)), ',') FROM dbo.CrmApplicationPlot ap WHERE ap.ApplicationId = a.Id AND ap.Status = 'Active') AS PreferredPlotIdsCsv,
    -- A plot (land) sale: the summary shows land value and no parking / GST.
    CAST(CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmApplicationPlot apx WHERE apx.ApplicationId = a.Id AND apx.Status = 'Active') THEN 1 ELSE 0 END AS BIT) AS IsPlotSale,
    CAST(ISNULL(a.IsParkingOnly, 0) AS BIT) AS IsParkingOnly,
    (SELECT STRING_AGG(s.SlotNo, ', ') FROM dbo.CrmInventoryHold h JOIN dbo.ParkingSlot s ON s.Id = h.EntityId WHERE h.EntityType = 'Parking' AND h.ApplicationId = a.Id AND h.Status = 'Active') AS ParkingHoldSlots,
    (SELECT SUM(pm.AreaSqFt) FROM dbo.CrmApplicationPlot apa JOIN dbo.PlotMaster pm ON pm.Id = apa.PlotId WHERE apa.ApplicationId = a.Id AND apa.Status = 'Active') AS PlotAreaSqFt,
    (SELECT STRING_AGG(pm.PlotName, ', ') FROM dbo.CrmApplicationPlot apn JOIN dbo.PlotMaster pm ON pm.Id = apn.PlotId WHERE apn.ApplicationId = a.Id AND apn.Status = 'Active') AS PlotNames,
    a.InterestedProject, a.InterestedUnit, a.PropertyType, a.BhkPreference,
    a.Source, a.PlatformId, a.CampaignId, a.AdId, a.ChannelPartnerId,
    a.AssignedTo, a.AssignedBy, a.Status, a.Notes, a.CurrentStep,
    a.RatePerSqFt, a.DateOfApply, a.PaymentPlanId, a.TokenType, a.TokenValue, a.BookingAmount, a.PaymentMode, a.DepositBankId,
    a.ReferredByApplicationId, a.IsActive, a.CreatedAt, a.UpdatedAt,
    ucx.RequestNo AS UnitChangeNo, ucx.Status AS UnitChangeStatus,
    a.BrokerId, a.BrokerageRatePercent, a.BrokeragePaymentPlan, brk.LHeadName AS BrokerName,
    (
      SELECT TOP 1 CAST(Note AS NVARCHAR(MAX))
      FROM dbo.ApprovalAuditLog
      WHERE TableName = 'CrmApplication' AND RecordId = a.Id AND ActionStatus = '${CrmStatus.REJECTED}'
      ORDER BY ActionAt DESC
    ) AS RejectionNote,
    u.name  AS AssigneeName,
    ab.name AS AssignedByName,
    cu.name AS CreatedByName,
    pp.PlanName AS PaymentPlanName,
    l.LeadUid, l.Classification AS LeadClassification,
    plat.Name AS PlatformName, camp.Name AS CampaignName, ad.Name AS AdName,
    cp.Name AS ChannelPartnerName,
    ref.ApplicationNo AS ReferredByApplicationNo, ref.ApplicantName AS ReferredByName,
    proj.name AS ProjectMasterName, comp.name AS CompanyName, um.UnitName AS PreferredUnitName, COALESCE(um.BlockId, (SELECT TOP 1 pm.BlockId FROM dbo.CrmApplicationPlot ap JOIN dbo.PlotMaster pm ON pm.Id = ap.PlotId WHERE ap.ApplicationId = a.Id AND ap.Status = N'Active' ORDER BY ap.IsPrimary DESC, ap.Id)) AS BlockId,
    -- The Application's own PropertyType/BhkPreference are free-text intake
    -- fields nothing in the current wizard actually populates (no step asks
    -- for them), so they're blank on every application created here. The
    -- picked Unit already carries this (its own dropdown shows "UnitType ·
    -- AreaSqFt sqft" at pick time — see CrmApplication.tsx step 1) — surface
    -- it here too so the detail dialog's "Type" line isn't permanently "—"
    -- for every application that has a real unit on it.
    COALESCE(um.UnitType, (SELECT TOP 1 k.Name FROM dbo.CrmConstructedAssetKind k WHERE k.Code = um.UnitKind)) AS UnitTypeFromMaster, um.AreaSqFt AS UnitAreaSqFt,
    -- Customer-master fields, auto-fetched here so the Application page
    -- never asks staff to retype what's already on the Customer record.
    cust.CustomerNo, cust.PanNo, cust.Address AS CustomerAddress, cust.City AS CustomerCity,
    cust.State AS CustomerState, cust.Pincode AS CustomerPincode,
    bk.Id AS BookingId, bk.BookingNo, bk.Status AS BookingStatus, bk.WorkflowStage AS BookingWorkflowStage, bk.ReadyForApprovalAt AS BookingReadyForApprovalAt, bk.UnitNo AS BookingUnitNo,
    CAST(ISNULL(bk.IsParkingOnly, 0) AS BIT) AS BookingIsParkingOnly,
    bk.ProjectName AS BookingProjectName, bk.TotalValue AS BookingTotalValue, bk.GrandTotal AS BookingGrandTotal, bk.BookingDate,
    (SELECT ISNULL(SUM(m.AmountPaid), 0) FROM dbo.CrmPaymentMilestone m WHERE m.BookingId = bk.Id) AS BookingCleared,
    (SELECT TOP 1 Status FROM dbo.CrmSalesDeed WHERE BookingId = bk.Id ORDER BY CreatedAt DESC) AS DeedStatus,
    -- Stage drives the Converted/In Process/Not Converted split every
    -- Applications view now works from. Converted means a LIVE booking
    -- exists right now (bk.Status NOT IN Cancelled/Rejected) — not merely
    -- that one was created at some point. A booking that later dies no
    -- longer represents a real conversion, so its Application falls back
    -- to NotConverted alongside every other dead-end Application, instead
    -- of permanently masquerading as a successful sale.
    -- This is what actually keeps the same unit from being re-booked twice
    -- via the forBooking dropdown below: that filter checks Stage !==
    -- 'Converted' directly (computed live off CrmBooking's own existence/
    -- status), not CrmApplication.Status — Status is legacy-only (nothing
    -- in current code ever sets it to 'Approved'; see
    -- crmApplicationWorkflow.js's module docstring) and plays no role in
    -- this guard. Stage being derived fresh from the live Booking row on
    -- every query is exactly what makes it safe regardless of that history.
    CASE
      WHEN bk.Id IS NOT NULL AND bk.Status NOT IN ${DEAD_BOOKING_SQL} THEN 'Converted'
      WHEN a.Status IN ('${CrmStatus.REJECTED}', '${CrmStatus.CANCELLED}', 'Expired') THEN 'NotConverted'
      -- A resale / ownership-change buyer's application is made Converted with the booking it takes; once that
      -- booking is no longer on it, it is closed (as scripts/releaseDeadApplicationLines.js treats it), not in process.
      WHEN a.Status = N'Converted' THEN 'NotConverted'
      ELSE 'InProcess'
    END AS Stage,
    -- Distinguishes a bookable application that's actually bookable from one
    -- that isn't, so the frontend can show something other than a "Create
    -- Booking" button that's just going to 409 again for the same reason it
    -- did last time. Computed live against current CrmBooking/CrmInventoryHold
    -- rows (same checks createCrmBookingRecord itself uses) rather than stored
    -- from whatever error the last attempt happened to produce, so it can't go
    -- stale in either direction — it clears itself the moment the conflict
    -- actually resolves (e.g. the other booking gets cancelled). There's no
    -- more Application-approval gate — a Booking is auto-attempted the
    -- moment the Application is submitted (see PUT /:id/submit), so a live
    -- Application (not Rejected/Cancelled/Expired) with no booking yet is
    -- exactly the "auto-create didn't happen, still needs retrying" case,
    -- whatever its Status happens to read.
    CASE
      WHEN a.Status NOT IN ('${CrmStatus.REJECTED}', '${CrmStatus.CANCELLED}', 'Expired') AND bk.Id IS NULL AND a.PreferredUnitId IS NOT NULL AND (
        EXISTS (SELECT 1 FROM dbo.CrmBooking ob WHERE ob.UnitId = a.PreferredUnitId AND ob.IsActive = 1 AND ob.Status NOT IN ${DEAD_BOOKING_SQL} AND ob.ApplicationId <> a.Id)
        OR EXISTS (SELECT 1 FROM dbo.CrmInventoryHold oh WHERE oh.EntityType = 'Unit' AND oh.EntityId = a.PreferredUnitId AND oh.Status = '${CrmStatus.ACTIVE}' AND oh.HoldUntil >= SYSDATETIME() AND oh.ApplicationId <> a.Id)
      ) THEN 1 ELSE 0
    END AS UnitUnavailableForBooking
  FROM dbo.CrmApplication a
  LEFT JOIN dbo.Users u   ON u.id  = a.AssignedTo
  LEFT JOIN dbo.Users ab  ON ab.id = a.AssignedBy
  LEFT JOIN dbo.AccountHeadMaster brk ON brk.LHeadId = a.BrokerId
  LEFT JOIN dbo.Users cu  ON cu.id = a.CreatedBy
  LEFT JOIN dbo.CrmPaymentPlanTemplate pp ON pp.Id = a.PaymentPlanId
  LEFT JOIN dbo.SaLead l  ON l.Id  = a.LeadId
  LEFT JOIN dbo.SaSocialMediaPlatform plat ON plat.Id = a.PlatformId
  LEFT JOIN dbo.SaCampaign camp ON camp.Id = a.CampaignId
  LEFT JOIN dbo.SaAd ad ON ad.Id = a.AdId
  LEFT JOIN dbo.SaChannelPartner cp ON cp.Id = a.ChannelPartnerId
  LEFT JOIN dbo.CrmApplication ref ON ref.Id = a.ReferredByApplicationId
  LEFT JOIN dbo.enterprise proj ON proj.id = a.ProjectId AND proj.business_type = 'P'
  LEFT JOIN dbo.enterprise comp ON comp.id = a.CompanyId AND comp.business_type = 'C'
  LEFT JOIN dbo.UnitMaster um   ON um.Id  = a.PreferredUnitId
  LEFT JOIN dbo.CrmCustomer cust ON cust.Id = a.CustomerId
  OUTER APPLY (
    SELECT TOP 1 Id, BookingNo, Status, WorkflowStage, ReadyForApprovalAt, UnitNo, ProjectName, TotalValue, GrandTotal, BookingDate, IsParkingOnly
    FROM dbo.CrmBooking
    WHERE ApplicationId = a.Id
    ORDER BY CASE WHEN IsActive = 1 AND Status NOT IN ${DEAD_BOOKING_SQL} THEN 0 ELSE 1 END, CreatedAt DESC
  ) bk
  -- The unit change this application is for (its booking opens when the unit change is approved).
  OUTER APPLY (
    SELECT TOP 1 r.RequestNo, r.Status FROM dbo.CrmPropertyChangeRequest r WHERE r.TargetApplicationId = a.Id ORDER BY r.Id DESC
  ) ucx
`;

// GET / — all applications. By default, Converted applications (one that
// already has a booking) are excluded — every "select an application"
// dropdown across the CRM (new Booking, Unit/Parking Matrix hold
// assignment, Communication Log) calls this with no params and previously
// kept offering already-converted applications as if they still needed
// booking. The Applications management page itself passes
// ?includeConverted=1 (or an explicit ?stage=/?status=) to see everything,
// which is how its own Converted/In Process/Not Converted tabs work.
//
// ?forBooking=1 — the New Booking dropdown's own dedicated filter (see
// CrmBooking.tsx). "Open for booking" means: not yet Converted (no booking
// exists for it yet — one Application maps to at most one Booking, ever)
// AND not a dead status (Rejected/Cancelled/Expired). There's no more
// admin-approval gate to also check — a Booking is auto-attempted the
// moment the Application is submitted (PUT /:id/submit), so anything
// showing up here at all is either brand new (auto-create hasn't run yet,
// rare) or the retry case (auto-create failed, e.g. a unit-hold conflict).
// This is deliberately independent of the status/stage/includeConverted
// params above so it can't be silently widened by combining with them.
// Shared WHERE-fragment builder for both the paginated list below and
// GET /stage-counts — kept in one place so the two queries can never drift
// apart on what "matches the current filter set" means (the exact drift
// risk that broke tab counts once pagination made "count what's on this
// page" stop being a valid substitute for "count everything that matches").
function buildApplicationFilters(req0, query, projectScope = null) {
  const { status, search, companyId, projectId, blockId } = query;
  const conds = ["a.IsActive = 1"];
  if (projectScope) conds.push(projectPredicate(projectScope, "a.ProjectId", "").trim());
  // "Sent back" / "Resubmitted" — the shared rule (its booking's approval or data review), not a status column.
  const sentBackCond = status ? require("../services/crmAttentionConditions").sentBackFilterSql(status, "a.Id", "ApplicationId") : null;
  if (sentBackCond) conds.push(sentBackCond);
  else if (status) { req0.input("st", sql.NVarChar(30), status); conds.push("a.Status = @st"); }
  if (companyId) { req0.input("companyId", sql.Int, parseInt(companyId, 10)); conds.push("a.CompanyId = @companyId"); }
  if (projectId) { req0.input("projectId", sql.Int, parseInt(projectId, 10)); conds.push("a.ProjectId = @projectId"); }
  if (query.isParkingOnly === "1" || query.isParkingOnly === "true") { conds.push("ISNULL(a.IsParkingOnly, 0) = 1"); }
  // um joins the application's PreferredUnitId, which a LAND application does
  // not have — its plots hang off CrmApplicationPlot. Filtering on um alone
  // therefore dropped every plot application from a block-filtered list.
  if (blockId) { req0.input("blockId", sql.Int, parseInt(blockId, 10)); conds.push(`(um.BlockId = @blockId OR EXISTS (SELECT 1 FROM dbo.CrmApplicationPlot ap JOIN dbo.PlotMaster pm ON pm.Id = ap.PlotId WHERE ap.ApplicationId = a.Id AND ap.Status = N'Active' AND pm.BlockId = @blockId))`); }
  if (search) {
    req0.input("srch", sql.NVarChar(200), `%${search}%`);
    conds.push("(COALESCE(cust.CustomerName, a.ApplicantName) LIKE @srch OR COALESCE(cust.Mobile, a.Mobile) LIKE @srch OR a.ApplicationNo LIKE @srch)");
  }
  return "WHERE " + conds.join(" AND ");
}

// The DisplayStage the frontend's own getDisplayStage() computes — a
// booking that exists but isn't yet Approved still reads as "InProcess",
// not a premature "Converted". Only meaningful once Stage/BookingStatus are
// real columns of a derived table (SQL Server won't let HAVING/an outer
// WHERE reference a SELECT-list CASE alias directly — same fix already
// applied to crmInvoices.js's grouped-view query this session).
const DISPLAY_STAGE_EXPR = `CASE WHEN x.Stage = 'Converted' AND x.BookingStatus <> '${CrmStatus.APPROVED}' THEN 'InProcess' ELSE x.Stage END`;

// What an in-process application is waiting on (?focus=), over the list's own columns (y). One definition for the
// list filter and the counts, the same tests the row's status notes and actions use.
const HAS_PROPERTY = "(y.PreferredUnitId IS NOT NULL OR y.PreferredUnitIdsCsv IS NOT NULL OR y.PreferredPlotIdsCsv IS NOT NULL OR y.IsParkingOnly = 1)";
const NOT_BOOKED_PENDING = `y.Status = N'${CrmStatus.PENDING}' AND y.Stage <> 'Converted'`;
const APPLICATION_FOCUS = {
  draft: `y.Status = N'${CrmStatus.DRAFT}'`,
  noProperty: `${NOT_BOOKED_PENDING} AND NOT ${HAS_PROPERTY}`,
  unitUnavailable: `${NOT_BOOKED_PENDING} AND y.UnitUnavailableForBooking = 1`,
  readyToBook: `${NOT_BOOKED_PENDING} AND ${HAS_PROPERTY} AND y.UnitUnavailableForBooking = 0 AND y.UnitChangeNo IS NULL`,
  inApproval: `y.Stage = 'Converted' AND y.BookingStatus <> N'${CrmStatus.APPROVED}'`,
};

// The paginated list's outer WHERE: its tab (?displayStage=) and what it waits on (?focus=, a fixed condition).
function stageAndFocusWhere(rq, query) {
  const conds = [];
  if (query.displayStage) { rq.input("dstage", sql.NVarChar(20), query.displayStage); conds.push("y.DisplayStage = @dstage"); }
  if (Object.hasOwn(APPLICATION_FOCUS, query.focus)) conds.push(`(${APPLICATION_FOCUS[query.focus]})`);
  return conds.length ? `WHERE ${conds.join(" AND ")}` : "";
}

// The columns the applications list sorts by (?sortKey=), each a fixed expression over the list's own columns —
// never the raw parameter.
const APPLICATION_SORT = {
  CreatedAt: "y.CreatedAt", ApplicationNo: "y.ApplicationNo", Applicant: "y.ApplicantName", Assignee: "y.AssigneeName",
  Status: "y.Status", Project: "COALESCE(y.BookingProjectName, y.InterestedProject)", Booking: "y.BookingNo",
  Value: "COALESCE(y.BookingGrandTotal, y.BookingTotalValue)",
};

// Parking Booking sells standalone parking to an application, so its right lists them too.
router.get("/", requireAnyPageRight(["crm-applications", "crm-parking-booking"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { stage, includeConverted, forBooking, page } = req.query;

    // No ?page= — every existing caller (New Booking dropdown, Unit/Parking
    // Matrix, Communication Log, and this page's own pre-pagination
    // behavior) keeps getting the exact same bare-array response it always
    // has. Only opting into ?page= gets the new paginated envelope, so nothing
    // else silently breaks from this rebuild.
    if (!page) {
      const req0 = pool.request();
      const where = buildApplicationFilters(req0, req.query, req.projectScope);
      const result = await req0.query(`${APP_SELECT} ${where} ORDER BY a.CreatedAt DESC`);
      let rows = result.recordset;
      if (forBooking) {
        // Only applications still in process: not booked, not closed (rejected, cancelled, expired, or a resale
        // buyer's whose booking left it).
        rows = rows.filter((r) => r.Stage === "InProcess" && r.Status !== "Expired");
      } else if (stage) {
        rows = rows.filter((r) => r.Stage === stage);
      } else if (!req.query.status && !includeConverted) {
        rows = rows.filter((r) => r.Stage !== "Converted");
      }
      return res.json(rows);
    }

    // Paginated path — CrmApplication.tsx's own list. displayStage filters
    // on the SAME derived value the frontend's tabs/badges use (see
    // DISPLAY_STAGE_EXPR above), not the raw Stage column the legacy ?stage=
    // param above still filters on, so a Converted-but-not-yet-Approved
    // application lands in the right tab consistently everywhere.
    const { page: pageNum, pageSize, offset } = applyPagination(req);
    const req0 = pool.request();
    const where = buildApplicationFilters(req0, req.query, req.projectScope);
    req0.input("offset", sql.Int, offset).input("pageSize", sql.Int, pageSize);
    const displayStageWhere = stageAndFocusWhere(req0, req.query);
    // Two levels of wrapping, not one: SQL Server won't let a WHERE at the
    // same query level reference a SELECT-list alias (DisplayStage) — x
    // computes it, y is where it becomes a real, filterable column. Same
    // shape the count query below already used correctly.
    const sortCol = Object.hasOwn(APPLICATION_SORT, req.query.sortKey) ? APPLICATION_SORT[req.query.sortKey] : APPLICATION_SORT.CreatedAt;
    const result = await req0.query(`
      SELECT * FROM (
        SELECT *, ${DISPLAY_STAGE_EXPR} AS DisplayStage
        FROM (${APP_SELECT} ${where}) x
      ) y
      ${displayStageWhere}
      ORDER BY ${sortCol} ${req.query.sortDir === "asc" ? "ASC" : "DESC"}, y.Id DESC
      OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY
    `);

    const countReq = pool.request();
    const countWhere = buildApplicationFilters(countReq, req.query, req.projectScope);
    const countDisplayStageWhere = stageAndFocusWhere(countReq, req.query);
    const countResult = await countReq.query(`
      SELECT COUNT(*) AS Total FROM (
        SELECT *, ${DISPLAY_STAGE_EXPR} AS DisplayStage
        FROM (${APP_SELECT} ${countWhere}) x
      ) y
      ${countDisplayStageWhere}
    `);

    res.json({
      rows: result.recordset,
      total: countResult.recordset[0]?.Total || 0,
      page: pageNum, pageSize,
    });
  } catch (e) {
    console.error("[crm-applications] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /focus-counts — how many in-process applications wait on each thing (APPLICATION_FOCUS), under the list's
// filters, so the needs-attention tiles count every matching row, not one page.
router.get("/focus-counts", requirePageRight("crm-applications", "view"), async (req, res) => {
  try {
    const req0 = getPool().request();
    const where = buildApplicationFilters(req0, req.query, req.projectScope);
    const sums = Object.entries(APPLICATION_FOCUS).map(([k, cond]) => `SUM(CASE WHEN ${cond} THEN 1 ELSE 0 END) AS ${k}`).join(", ");
    const r = await req0.query(`
      SELECT ${sums} FROM (
        SELECT *, ${DISPLAY_STAGE_EXPR} AS DisplayStage FROM (${APP_SELECT} ${where}) x
      ) y WHERE y.DisplayStage = 'InProcess'`);
    res.json(Object.fromEntries(Object.keys(APPLICATION_FOCUS).map((k) => [k, Number(r.recordset[0]?.[k]) || 0])));
  } catch (e) {
    console.error("[crm-applications] GET /focus-counts error:", e.message);
    res.status(500).json({ error: "Couldn't count the applications." });
  }
});

// GET /stage-counts — In Process / Converted / Not Converted totals under
// the SAME filter set the paginated list above uses (minus stage itself),
// so tab badges stay accurate no matter which page or stage is currently
// selected — a page's own row count can no longer stand in for "how many
// total" once the list is paginated.
router.get("/stage-counts", requirePageRight("crm-applications", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const req0 = pool.request();
    const where = buildApplicationFilters(req0, req.query, req.projectScope);
    const result = await req0.query(`
      SELECT ${DISPLAY_STAGE_EXPR} AS DisplayStage, COUNT(*) AS Cnt
      FROM (${APP_SELECT} ${where}) x
      GROUP BY ${DISPLAY_STAGE_EXPR}
    `);
    const counts = { InProcess: 0, Converted: 0, NotConverted: 0 };
    for (const row of result.recordset) {
      if (row.DisplayStage in counts) counts[row.DisplayStage] = row.Cnt;
    }
    res.json(counts);
  } catch (e) {
    console.error("[crm-applications] GET /stage-counts error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /price-quote — the sale's price, GST and payment schedule before a
// booking exists, from the same functions that price the booking itself
// (services/crmPriceQuote.js). The application form shows this.
router.post("/price-quote", requireAnyPageRight(["crm-applications", "crm-bookings", "crm-parking-booking"], "view"), async (req, res) => {
  try {
    const b = req.body || {};
    const { refuseOutOfScope } = require("../services/projectScope");
    if (await refuseOutOfScope(req, res, "unit", Array.isArray(b.unitIds) ? b.unitIds : [])) return;
    if (await refuseOutOfScope(req, res, "plot", Array.isArray(b.plotIds) ? b.plotIds : [])) return;
    const quote = await require("../services/crmPriceQuote").quoteSale(getPool(), b);
    if (!quote) return res.status(400).json({ error: "Pick a unit or plot to price." });
    res.json(quote);
  } catch (e) {
    console.error("[crm-applications] POST /price-quote error:", e.message);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// GET /:id — single application with booking summary + status trail
router.get("/:id", requireAnyPageRight(["crm-applications", "crm-parking-booking"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const [appRes, bookRes, logRes] = await Promise.all([
      pool.request().input("id", sql.Int, id).query(`${APP_SELECT} WHERE a.Id = @id`),
      pool.request().input("id", sql.Int, id).query(`
        SELECT b.Id, b.BookingNo,
               COALESCE(bn.UnitNo,      b.UnitNo)      AS UnitNo,
               COALESCE(bn.ProjectName, b.ProjectName) AS ProjectName,
               b.TotalValue, b.Status, b.BookingDate
        FROM dbo.CrmBooking b
        LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
        WHERE b.ApplicationId = @id AND b.IsActive = 1
      `),
      pool.request().input("id", sql.Int, id).query(`
        SELECT s.*, u.name AS ActorName
        FROM dbo.CrmApplicationStatusLog s
        LEFT JOIN dbo.Users u ON u.id = s.ActorId
        WHERE s.ApplicationId = @id ORDER BY s.CreatedAt DESC
      `),
    ]);
    if (!appRes.recordset[0]) return res.status(404).json({ error: "Application not found" });
    // The unit change this application is for, if any: the wizard says so and its Submit sends it for approval.
    const unitChange = (await pool.request().input("aid", sql.Int, id).query(`
      SELECT TOP 1 r.Id, r.RequestNo, r.Status, r.Reason, sb.Id AS SourceBookingId, sb.BookingNo AS SourceBookingNo, sb.UnitNo AS SourceUnitNo,
             sb.GrandTotal AS SourceGrandTotal, r.ClearedAtRequest + r.AvailableCreditAtRequest AS Received
      FROM dbo.CrmPropertyChangeRequest r JOIN dbo.CrmBooking sb ON sb.Id = r.SourceBookingId
      WHERE r.TargetApplicationId = @aid ORDER BY r.Id DESC`)).recordset[0] || null;
    res.json({ application: appRes.recordset[0], bookings: bookRes.recordset, statusLog: logRes.recordset, unitChange });
  } catch (e) {
    console.error("[crm-applications] GET /:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /:id/pdf — Application Form PDF.
// Gated: only available after Level 1 verification, i.e. the Application has
// been Approved (which triggers Booking creation). A Pending application has
// not yet passed L1 review, so no PDF is issued — mirrors how Money Receipt
// PDFs are only available once a Booking exists and has been submitted.
router.get("/:id/pdf", requirePageRight("crm-applications", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const appRow = await pool.request().input("id", sql.Int, id).query(`
      SELECT a.ApplicationNo, a.Status,
             bk.Id AS BookingId, bk.Status AS BookingStatus
      FROM dbo.CrmApplication a
      LEFT JOIN dbo.CrmBooking bk ON bk.ApplicationId = a.Id AND bk.IsActive = 1
      WHERE a.Id = @id AND a.IsActive = 1
    `);
    if (!appRow.recordset.length) return res.status(404).json({ error: "Application not found" });
    const app = appRow.recordset[0];
    // Level 1 gate: a live booking must exist (Booking not Cancelled/Rejected),
    // which only happens after the Application is Approved.
    const hasLiveBooking = app.BookingId
      && !require("../constants/crmStatuses").DEAD_BOOKING_STATUSES.includes(app.BookingStatus);
    if (!hasLiveBooking) {
      return res.status(403).json({
        error: "Application Form PDF is only available after Level 1 verification (Application Approved). Please complete the review process first.",
      });
    }
    const buffer = await getApplicationFormPdfBuffer(pool, id);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${app.ApplicationNo}-ApplicationForm.pdf"`);
    res.send(buffer);
  } catch (e) {
    console.error("[crm-applications] GET /:id/pdf error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST / — create application (optionally from a lead). createCrmApplicationRecord
// inserts Status = 'Pending' directly — there is no Draft phase for CrmApplication;
// 'Draft' remains in STATUSES/APPLICATION_TRANSITIONS/the frontend's Resume check for
// backward compatibility but nothing in this codebase ever writes it. A unit pick at
// creation is also checked (assertEntityNotTaken + findActiveHold) and hold-placed
// immediately, best-effort — see createCrmApplicationRecord in crmEntityCreation.js.
// Delegates to the shared creation service (backend/services/crmEntityCreation.js)
// — the exact same function backend/services/saHandoff.js calls for the
// Sales Automation -> CRM handoff, so there is one single source of truth
// for what makes a valid CrmApplication.
router.post("/", requireAnyPageRight(["crm-applications", "crm-parking-booking"], "create"), async (req, res) => {
  try {
    const pool = getPool();
    const actor = actorId(req);
    let projectId = req.body?.ProjectId != null && req.body?.ProjectId !== "" ? parseInt(req.body.ProjectId, 10) : null;
    if (projectId === null && req.body?.PreferredUnitId) {
      const uRow = await pool.request().input("uid", sql.Int, parseInt(req.body.PreferredUnitId, 10))
        .query("SELECT ProjectId FROM dbo.UnitMaster WHERE Id = @uid");
      if (uRow.recordset.length) projectId = uRow.recordset[0].ProjectId;
    }
    if (projectId === null && Array.isArray(req.body?.PreferredPlotIds) && req.body.PreferredPlotIds.length > 0) {
      const pRow = await pool.request().input("pid", sql.Int, parseInt(req.body.PreferredPlotIds[0], 10))
        .query("SELECT ProjectId FROM dbo.PlotMaster WHERE Id = @pid");
      if (pRow.recordset.length) projectId = pRow.recordset[0].ProjectId;
    }
    if (req.projectScope && (projectId === null || !assertProjectAllowed(req, res, projectId))) {
      if (projectId === null) res.status(403).json({ error: "You don't have access to this project." });
      return;
    }
    if (projectId !== null && !assertProjectAllowed(req, res, projectId)) return;
    // The human-filed Application form never lets AssignedTo/AssignedBy be
    // picked — the filer becomes the assignee, permanently recorded as the
    // filer too. (saHandoff.js, the other caller of this shared service,
    // passes its own AssignedTo explicitly and is unaffected by this route-
    // level override.)
    const body = { ...req.body, AssignedTo: actor, AssignedBy: actor };
    const { id: applicationId, ApplicationNo: appNo } = await createCrmApplicationRecord(pool, body, actor);
    res.status(201).json({ success: true, id: applicationId, ApplicationNo: appNo });
  } catch (e) {
    if (e instanceof CrmCreationError) return res.status(e.status).json({ error: e.message });
    console.error("[crm-applications] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id — update application details. Status is never editable here —
// it only ever moves through /submit and /cancel below (or the automated
// AutoBooking transition), so it can't be silently overwritten.
router.put("/:id", requireAnyPageRight(["crm-applications", "crm-parking-booking"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    // Map PreferredUnitIds array (from updated CrmApplication.tsx) back to PreferredUnitId for the primary unit logic
    if (b.PreferredUnitIds !== undefined) {
      b.PreferredUnitId = Array.isArray(b.PreferredUnitIds) && b.PreferredUnitIds.length > 0 ? b.PreferredUnitIds[0] : null;
    }
    const preferredPlotIds = Array.isArray(b.PreferredPlotIds)
      ? b.PreferredPlotIds.map(Number).filter(Number.isInteger)
      : [];
    if (preferredPlotIds.length > 0) b.PreferredUnitId = null;
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const actor = actorId(req);

    const existing = await pool.request().input("id", sql.Int, id)
      .query("SELECT Id, PreferredUnitId, Status, ProjectId, CompanyId, PaymentPlanId, DepositBankId, CustomerId, ISNULL(IsParkingOnly, 0) AS IsParkingOnly FROM dbo.CrmApplication WHERE Id = @id AND IsActive = 1");
    // What Data Review ticked, before this save (a changed item goes back to be verified).
    const checklistCols = require("../services/crmApplicationChecklist");
    const beforeChecked = await checklistCols.snapshotColumns(pool, "CrmApplication", "Id", id, checklistCols.APPLICATION_ITEM_COLUMNS);
    const plotsBefore = (await getApplicationPlotIds(pool, id)).sort().join(",");
    if (!existing.recordset.length) return res.status(404).json({ error: "Application not found" });
    const unitChangeBlock = await require("../services/crmUnitChangeGuards").unitChangeApplicationEditBlock(pool, id);
    if (unitChangeBlock) return res.status(409).json({ error: unitChangeBlock });
    if (preferredPlotIds.length > 0 || (Array.isArray(b.PreferredUnitIds) && b.PreferredUnitIds.length > 1)) {
      const draftUc = await pool.request().input("id", sql.Int, id)
        .query("SELECT TOP 1 RequestNo FROM dbo.CrmPropertyChangeRequest WHERE TargetApplicationId = @id AND Status = 'Draft'");
      if (draftUc.recordset.length) {
        return res.status(409).json({
          error: `Unit change ${draftUc.recordset[0].RequestNo} requires a single constructed unit (plots and multi-unit selections are not supported).`,
        });
      }
    }
    // A villa built on plots can only be picked by the plot's current owner.
    if (Array.isArray(b.PreferredUnitIds) && b.PreferredUnitIds.length > 0) {
      try {
        await assertVillaBuyerOwnsLand(pool, b.PreferredUnitIds, existing.recordset[0].CustomerId);
        await require("../services/villaLand").copyLandCoOwners(pool, id, b.PreferredUnitIds, req.user?.userId ?? null);
      } catch (e) {
        if (e instanceof VillaLandError) return res.status(e.status).json({ error: e.message });
        throw e;
      }
    }
    const existingUnitId = existing.recordset[0].PreferredUnitId != null ? existing.recordset[0].PreferredUnitId : null;
    const existingStatus = existing.recordset[0].Status;

    // Company/Project/Unit/Payment Plan can move freely pre-submission (the
    // frontend wizard's own Edit toggle on the Project/Unit tree relies on
    // this) but never after — submitting (PUT /:id/submit) now immediately
    // attempts to create a real Booking off whatever Unit/Plan is on the
    // Application at that moment, so silently repointing PreferredUnitId
    // here afterward would move the deal onto different inventory out from
    // under that Booking. This is the server-side twin of the frontend's
    // canEditUnitSelection check (CrmApplication.tsx) — kept here too since
    // PUT /:id is reachable directly, not only through the wizard UI.
    const changingUnitSelection =
      b.CompanyId !== undefined || b.ProjectId !== undefined ||
      b.PreferredUnitId !== undefined || b.PreferredPlotIds !== undefined || b.PaymentPlanId !== undefined;
    // Rejected included deliberately: it's the legacy resubmit path (see
    // crmApplicationWorkflow.js's module docstring — nothing in current
    // code sets Rejected, but old data may still carry it), resubmittable
    // back to Pending via PUT /:id/submit. Whoever picks it back up should
    // be able to fix the unit/plan selection itself before resubmitting,
    // same as any other pre-submission edit.
    if (changingUnitSelection && ![CrmStatus.DRAFT, CrmStatus.PENDING, CrmStatus.REJECTED].includes(existingStatus)) {
      return res.status(400).json({
        error: `Cannot change the Company/Project/Unit/Payment Plan selection once the application is ${existingStatus} — this is locked after approval.`,
      });
    }
    // With a booking already made from it, the application may still change
    // its unit / plan / project until that booking is verified and sent for
    // approval — "Submit Edits" then carries the change into the booking
    // (unit through the same changeBookingUnit the booking's Change Unit uses).
    // Only a real change counts: the form re-sends unchanged values on every
    // save, which must not be refused for an edit to something else.
    if (changingUnitSelection) {
      const bk = (await pool.request().input("AppId", sql.Int, id)
        .query(`SELECT TOP 1 Id, UnitId FROM dbo.CrmBooking WHERE ApplicationId = @AppId AND IsActive = 1 AND Status NOT IN ${DEAD_BOOKING_SQL}`)).recordset[0];
      if (bk) {
        const cur = existing.recordset[0];
        const differs = (v, was) => v !== undefined && Number(v || 0) !== Number(was || 0);
        const curPlots = await getApplicationPlotIds(pool, id);
        const plotsDiffer = b.PreferredPlotIds !== undefined
          && [...preferredPlotIds].sort().join(",") !== [...curPlots].sort().join(",");
        const unitDiffers = !preferredPlotIds.length && differs(b.PreferredUnitId, bk.UnitId);
        const changed = unitDiffers || plotsDiffer || differs(b.PaymentPlanId, cur.PaymentPlanId)
          || differs(b.ProjectId, cur.ProjectId) || differs(b.CompanyId, cur.CompanyId);
        if (changed) {
          const { applicationEditsClosedReason, changeBookingUnit } = require("../services/crmEntityCreation");
          const closed = await applicationEditsClosedReason(pool, bk.Id);
          if (closed) return res.status(400).json({ error: closed });
          if (plotsDiffer) {
            return res.status(400).json({ error: "A booking's plots can't be swapped — cancel the booking and book the new plots instead." });
          }
          if (differs(b.ProjectId, cur.ProjectId) || differs(b.CompanyId, cur.CompanyId)) {
            return res.status(400).json({ error: "A booking stays in its own project — pick a unit from the same project, or cancel and book afresh." });
          }
          // The new unit must pass every check the booking will run on Submit
          // Edits — refused now, not after the application has moved.
          if (unitDiffers) {
            try {
              await changeBookingUnit(pool, bk.Id, { newUnitId: b.PreferredUnitId, checkOnly: true });
            } catch (e) {
              if (e.status) return res.status(e.status).json({ error: e.message });
              throw e;
            }
          }
        }
      }
    }

    // Contact identity fields (Mobile/AltMobile/Email) get the same
    // protection Status already had — but tighter, since these are used as
    // the customer portal's own login (the mobile number signs in, and with
    // the name makes the first password) and as the phone number any
    // verification call/SMS goes to. crm-applications:edit is held by
    // admin/dba/marketing_head too (see requirePageRight.js's crm- prefix
    // bypass), which is far too wide a blast radius for a field that can
    // redirect verification contact away from the real customer — so this
    // is a hard super_admin-only gate, not the page-right check above.
    const changingContact = b.Mobile !== undefined || b.AltMobile !== undefined || b.Email !== undefined;
    if (changingContact && !isSuperAdminOnly(req)) {
      return res.status(403).json({ error: "Only a super admin can change contact details (Mobile, Alternate Mobile, or Email)." });
    }

    if (b.Source && !SOURCE_TYPES.includes(b.Source))
      return res.status(400).json({ error: `Invalid Source. Must be one of: ${SOURCE_TYPES.join(", ")}` });

    const platformId = b.PlatformId !== undefined ? (b.PlatformId !== null && b.PlatformId !== "" ? parseInt(b.PlatformId) : null) : undefined;
    const campaignId = b.CampaignId !== undefined ? (b.CampaignId !== null && b.CampaignId !== "" ? parseInt(b.CampaignId) : null) : undefined;
    const adId       = b.AdId       !== undefined ? (b.AdId       !== null && b.AdId       !== "" ? parseInt(b.AdId)       : null) : undefined;
    if (platformId !== undefined || campaignId !== undefined || adId !== undefined) {
      const sourceError = await validateSourceChain(pool, { PlatformId: platformId, CampaignId: campaignId, AdId: adId });
      if (sourceError) return res.status(400).json({ error: sourceError });
    }

    let projectName = b.InterestedProject || null;
    let companyId = b.CompanyId !== undefined && b.CompanyId !== null && b.CompanyId !== "" ? parseInt(b.CompanyId) : null;
    if (b.ProjectId !== undefined && b.ProjectId !== null && b.ProjectId !== "") {
      const proj = await pool.request().input("pid", sql.Int, parseInt(b.ProjectId))
        .query("SELECT name, company_id FROM dbo.enterprise WHERE id = @pid AND business_type = 'P'");
      if (!proj.recordset.length) return res.status(400).json({ error: "Selected project does not exist" });
      projectName = proj.recordset[0].name;
      companyId = companyId != null ? companyId : (proj.recordset[0].company_id != null ? proj.recordset[0].company_id : null);
    }
    let unitName = b.InterestedUnit || null;
    if (preferredPlotIds.length > 0) {
      const selectedPlots = await validatePlotSelection(pool, preferredPlotIds, {
        projectId: b.ProjectId !== undefined ? b.ProjectId : existing.recordset[0].ProjectId,
        applicationId: id,
      });
      unitName = preferredPlotIds.map((plotId) => selectedPlots.find((plot) => plot.Id === plotId)?.PlotName).filter(Boolean).join(", ");
    } else if (b.PreferredUnitId !== undefined && b.PreferredUnitId !== null && b.PreferredUnitId !== "") {
      const unit = await pool.request().input("uid", sql.Int, parseInt(b.PreferredUnitId))
        .query(`SELECT UnitName,
                  CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmConstructedAssetKind k WHERE k.Code = UnitKind AND k.IsLand = 1) THEN 1 ELSE 0 END AS IsLand
                FROM dbo.UnitMaster WHERE Id = @uid AND IsActive = 1`);
      if (!unit.recordset.length) return res.status(400).json({ error: "Selected unit does not exist or is inactive" });
      if (unit.recordset[0].IsLand) return res.status(400).json({ error: "This is land — choose it from the plot list, not as a unit." });
      unitName = unit.recordset[0].UnitName;
    }

    // If the unit pick is actually changing (not just re-sent unchanged), the
    // hold has to move with it — otherwise either the old unit's hold leaks
    // forever, or the newly-picked unit sits completely unprotected the same
    // way units did before creation-time holds existed at all (see
    // createCrmApplicationRecord). Placed BEFORE the main UPDATE below runs,
    // so a conflict on the new unit blocks this edit outright and the
    // Application's PreferredUnitId is never changed to something already
    // taken; the old hold is only released afterward, once the new one is
    // confirmed in place.
    const newUnitId = b.PreferredUnitId !== undefined && b.PreferredUnitId !== null && b.PreferredUnitId !== "" ? parseInt(b.PreferredUnitId) : null;
    // Only a save that actually sends a unit (or switches to plots) changes it:
    // the wizard's step saves send just { CurrentStep }, and treating that as
    // "unit -> none" released the application's hold after step 1.
    const unitSent = b.PreferredUnitId !== undefined || preferredPlotIds.length > 0;
    const unitIsChanging = unitSent && newUnitId !== existingUnitId;
    if (unitIsChanging && newUnitId !== null) {
      try {
        await placeHoldIfNeeded(pool, {
          entityType: "Unit", entityId: newUnitId, applicationId: id,
          reason: "Application unit changed — auto-hold", userId: actor,
          // Same effectiveProjectId pattern as the deposit-bank check below —
          // b.ProjectId is what's about to be saved by the UPDATE further
          // down, not yet what's in the DB row placeHold would otherwise read.
          applicationProjectId: b.ProjectId !== undefined && b.ProjectId !== null && b.ProjectId !== "" ? parseInt(b.ProjectId) : existing.recordset[0].ProjectId,
        });
      } catch (holdErr) {
        return res.status(holdErr.status || 400).json({ error: holdErr.message });
      }
    }
    // Same resolver used at Application creation (see createCrmApplicationRecord)
    // and Booking creation — validates the picked plan against the unit's
    // CrmUnitPaymentPlan tags and enforces the "2+ tags -> must pick one"
    // rule, instead of the old single DefaultPaymentPlanId fallback.
    const pptouched = (b.PaymentPlanId !== undefined || b.PreferredUnitId !== undefined || b.PreferredPlotIds !== undefined) ? 1 : 0;
    let effectivePaymentPlanId = null;
    if (pptouched) {
      const effectiveUnitId = b.PreferredUnitId !== undefined && b.PreferredUnitId !== null && b.PreferredUnitId !== "" ? parseInt(b.PreferredUnitId) : existingUnitId;
      try {
        if (preferredPlotIds.length > 0) {
          // Plot sales have no payment plan (see landSaleSchedule).
          effectivePaymentPlanId = null;
        } else if (b.IsParkingOnly || existing.recordset[0]?.IsParkingOnly) {
          if (b.PaymentPlanId !== undefined && b.PaymentPlanId !== null && b.PaymentPlanId !== "") {
            const pId = parseInt(b.PaymentPlanId);
            const pChk = await pool.request().input("pid", sql.Int, pId)
              .query("SELECT Id FROM dbo.CrmPaymentPlanTemplate WHERE Id = @pid AND IsActive = 1");
            if (!pChk.recordset.length) return res.status(400).json({ error: "Selected Payment Plan does not exist or is inactive" });
            effectivePaymentPlanId = pId;
          } else {
            effectivePaymentPlanId = null;
          }
        } else {
          effectivePaymentPlanId = await resolveApplicationPaymentPlan(pool, {
          preferredUnitId: effectiveUnitId,
          // b.PaymentPlanId can legitimately be 0 (CrmPaymentPlanTemplate
          // has a row at Id 0) — `||` would silently drop it.
          paymentPlanId: b.PaymentPlanId !== undefined && b.PaymentPlanId !== null && b.PaymentPlanId !== "" ? b.PaymentPlanId : null,
          });
        }
      } catch (planErr) {
        return res.status(planErr.status || 400).json({ error: planErr.message });
      }
    }

    const BROKERAGE_PLANS = ["OneTime", "TwoPart", "AgreementOnly"];
    if (b.BrokeragePaymentPlan !== undefined && b.BrokeragePaymentPlan !== null && !BROKERAGE_PLANS.includes(b.BrokeragePaymentPlan)) {
      return res.status(400).json({ error: `BrokeragePaymentPlan must be one of ${BROKERAGE_PLANS.join(", ")}` });
    }

    const channelPartnerId = b.ChannelPartnerId !== undefined && b.ChannelPartnerId !== null && b.ChannelPartnerId !== "" ? parseInt(b.ChannelPartnerId) : null;
    const bridge = (b.BrokerId === undefined || b.BrokerId === null || b.BrokerId === "") && channelPartnerId != null
      ? await ensureBrokerForChannelPartner(pool, channelPartnerId, actor)
      : null;
    const brokerId = b.BrokerId !== undefined && b.BrokerId !== null && b.BrokerId !== "" ? parseInt(b.BrokerId) : (bridge?.brokerId != null ? bridge.brokerId : null);
    const brokerageRatePercent = b.BrokerageRatePercent != null && b.BrokerageRatePercent !== ""
      ? parseFloat(b.BrokerageRatePercent)
      : (bridge?.commissionRate ?? null);

    // The application row and its unit / plot lines are saved together — a
    // failure part-way used to leave the old lines deleted and the new ones
    // not written (the application with no unit / plot picked).
    const tx = pool.transaction();
    await tx.begin();
    try {
    await tx.request()
      .input("id",   sql.Int,           id)
      .input("name", sql.NVarChar(200), b.ApplicantName || null)
      .input("mob",  sql.NVarChar(20),  b.Mobile || null)
      .input("alt",  sql.NVarChar(20),  b.AltMobile || null)
      .input("em",   sql.NVarChar(200), b.Email || null)
      .input("pid",  sql.Int,           b.ProjectId !== undefined && b.ProjectId !== null && b.ProjectId !== "" ? parseInt(b.ProjectId) : null)
      .input("uid",  sql.Int,           b.PreferredUnitId !== undefined && b.PreferredUnitId !== null && b.PreferredUnitId !== "" ? parseInt(b.PreferredUnitId) : null)
      .input("plotselected", sql.Bit,   preferredPlotIds.length > 0 ? 1 : 0)
      .input("cid",  sql.Int,           companyId)
      .input("proj", sql.NVarChar(200), projectName)
      .input("unit", sql.NVarChar(100), unitName)
      .input("pt",   sql.NVarChar(50),  b.PropertyType || null)
      .input("bhk",  sql.NVarChar(30),  b.BhkPreference || null)
      .input("src",  sql.NVarChar(200), b.Source || null)
      .input("platid", sql.Int, platformId ?? null)
      .input("campid", sql.Int, campaignId ?? null)
      .input("adid",   sql.Int, adId ?? null)
      .input("cpid",   sql.Int, channelPartnerId)
      .input("rate", rateSqlType(), b.RatePerSqFt != null && b.RatePerSqFt !== "" ? parseFloat(b.RatePerSqFt) : null)
      .input("doa",  sql.Date,          b.DateOfApply || null)
      .input("ppid", sql.Int,           effectivePaymentPlanId)
      .input("pptouched", sql.Bit,      pptouched)
      .input("ttype",sql.NVarChar(20),  b.TokenType || null)
      .input("tval", sql.Decimal(18,2), b.TokenValue != null && b.TokenValue !== "" ? parseFloat(b.TokenValue) : null)
      .input("bamt", sql.Decimal(18,2), b.BookingAmount != null && b.BookingAmount !== "" ? parseFloat(b.BookingAmount) : null)
      .input("pmode",sql.NVarChar(50),  b.PaymentMode || null)
      .input("dbid", sql.Int,           b.DepositBankId !== undefined && b.DepositBankId !== null && b.DepositBankId !== "" ? parseInt(b.DepositBankId) : null)
      .input("note", sql.NVarChar(sql.MAX), b.Notes || null).input("noteSet", sql.Bit, "Notes" in b ? 1 : 0)
      .input("ub",   sql.Int,           actor)
      .input("brkid", sql.Int,          brokerId)
      .input("brkpct", sql.Decimal(5,2), brokerageRatePercent)
      .input("brkplan", sql.NVarChar(20), b.BrokeragePaymentPlan || null)
      // Wizard resume progress. Clamped to the 1-6 step range the frontend
      // stepper actually has; CurrentStep only ever moves forward (see the
      // CASE below) — it tracks the furthest point reached, not merely the
      // last one visited, so clicking Back and closing the dialog doesn't
      // erase progress already made.
      .input("cstep", sql.TinyInt,      b.CurrentStep != null && !isNaN(parseInt(b.CurrentStep)) ? Math.min(7, Math.max(1, parseInt(b.CurrentStep))) : null)
      .query(`
        UPDATE dbo.CrmApplication SET
          ApplicantName = ISNULL(@name, ApplicantName),
          Mobile = ISNULL(@mob, Mobile), AltMobile = ISNULL(@alt, AltMobile), Email = ISNULL(@em, Email),
          ProjectId = ISNULL(@pid, ProjectId), PreferredUnitId = CASE WHEN @plotselected = 1 THEN NULL WHEN @uid IS NOT NULL THEN @uid ELSE PreferredUnitId END,
          CompanyId = ISNULL(@cid, CompanyId),
          InterestedProject = ISNULL(@proj, InterestedProject), InterestedUnit = ISNULL(@unit, InterestedUnit),
          PropertyType = ISNULL(@pt, PropertyType), BhkPreference = ISNULL(@bhk, BhkPreference),
          Source = ISNULL(@src, Source),
          PlatformId = ISNULL(@platid, PlatformId), CampaignId = ISNULL(@campid, CampaignId),
          AdId = ISNULL(@adid, AdId), ChannelPartnerId = ISNULL(@cpid, ChannelPartnerId),
          RatePerSqFt = ISNULL(@rate, RatePerSqFt), DateOfApply = ISNULL(@doa, DateOfApply),
          PaymentPlanId = CASE WHEN @pptouched = 1 THEN @ppid ELSE PaymentPlanId END,
          TokenType = ISNULL(@ttype, TokenType),
          TokenValue = ISNULL(@tval, TokenValue), BookingAmount = ISNULL(@bamt, BookingAmount),
          PaymentMode = ISNULL(@pmode, PaymentMode),
          DepositBankId = ISNULL(@dbid, DepositBankId),
          BrokerId = ISNULL(@brkid, BrokerId), BrokerageRatePercent = ISNULL(@brkpct, BrokerageRatePercent),
          BrokeragePaymentPlan = ISNULL(@brkplan, BrokeragePaymentPlan),
          -- AssignedTo/AssignedBy are intentionally never accepted here — set
          -- once at creation (the filer becomes the assignee) and locked;
          -- reassignment goes through the existing lead-transfer flow instead.
          Notes = CASE WHEN @noteSet = 1 THEN @note ELSE Notes END,
          CurrentStep = CASE WHEN @cstep IS NOT NULL AND @cstep > CurrentStep THEN @cstep ELSE CurrentStep END,
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id AND IsActive = 1
      `);
    // Update CrmApplicationUnit lines if PreferredUnitIds was provided
    if (b.PreferredUnitIds !== undefined) {
      const rawIds = Array.isArray(b.PreferredUnitIds) ? b.PreferredUnitIds : [];
      await tx.request().input("aid", sql.Int, id).query("DELETE FROM dbo.CrmApplicationUnit WHERE ApplicationId = @aid");
      if (rawIds.length > 0) {
        for (const uidStr of rawIds) {
          await tx.request()
            .input("aid", sql.Int, id)
            .input("uid", sql.Int, parseInt(uidStr))
            .input("pri", sql.Bit, String(uidStr) === String(b.PreferredUnitId) ? 1 : 0)
            .query("INSERT INTO dbo.CrmApplicationUnit (ApplicationId, UnitId, Status, IsPrimary, CreatedAt) VALUES (@aid, @uid, 'Active', @pri, SYSDATETIME())");
        }
      }
    }
    if (b.PreferredPlotIds !== undefined) {
      await tx.request().input("aid", sql.Int, id).query("DELETE FROM dbo.CrmApplicationPlot WHERE ApplicationId = @aid");
      for (let index = 0; index < preferredPlotIds.length; index++) {
        await tx.request()
          .input("aid", sql.Int, id)
          .input("pid", sql.Int, preferredPlotIds[index])
          .input("pri", sql.Bit, index === 0 ? 1 : 0)
          .query("INSERT INTO dbo.CrmApplicationPlot (ApplicationId, PlotId, Status, IsPrimary, CreatedAt) VALUES (@aid, @pid, 'Active', @pri, SYSDATETIME())");
      }
    }
    await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw txErr;
    }


    // Now that the new unit's hold is confirmed and the row itself is saved,
    // release whatever hold this same application still has on the OLD unit
    // — findActiveHold + a targeted releaseHold, not
    // releaseAllHoldsForApplication, since that bulk helper would also tear
    // down the new hold just placed above.
    if (unitIsChanging && existingUnitId) {
      try {
        const oldHold = await findActiveHold(pool, "Unit", existingUnitId);
        if (oldHold && oldHold.ApplicationId === id) {
          await releaseHold(pool, oldHold.Id, actor);
        }
      } catch (releaseErr) {
        console.error("[crm-applications] releasing old unit hold on edit failed:", releaseErr.message);
      }
    }

    // A new unit in another block than the parking already picked: say so.
    const parkingWarning = unitIsChanging && newUnitId
      ? await require("../services/crmEntityCreation").parkingOutsideUnitBlock(pool, { applicationId: id, unitId: newUnitId })
      : null;
    // Data a verifier already ticked, changed by this save: that item goes back to be verified.
    const afterChecked = await checklistCols.snapshotColumns(pool, "CrmApplication", "Id", id, checklistCols.APPLICATION_ITEM_COLUMNS);
    await checklistCols.resetForChangedColumns(pool, { applicationId: id }, checklistCols.APPLICATION_ITEM_COLUMNS, beforeChecked, afterChecked, "application edited");
    if ((await getApplicationPlotIds(pool, id)).sort().join(",") !== plotsBefore) {
      await checklistCols.resetVerifiedItems(pool, { applicationId: id }, ["ProjectUnitRate"], "plots changed");
    }
    res.json({ success: true, parkingWarning });
  } catch (e) {
    console.error("[crm-applications] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id/submit — sends the Application into verification AND, the moment
// that succeeds, creates its Booking straight away (if a Unit was picked in
// Step 1) — there is no separate Application-approval gate anymore. Staff
// never click a distinct "Approve" for the Application; the real review/
// approval work (Level-1 data review, then Marketing Head, then Director)
// all happens on the Booking itself from here on (see crmBookingStageService.js).
// Booking creation is best-effort/non-blocking here — the response reports
// bookingId/bookingNo when it succeeds so the frontend can jump straight
// there; a failure (e.g. the unit got taken by someone else in the interim)
// never fails the submit itself, staff can retry via the "Create Booking"
// fallback button on the Applications list (POST /:id/create-booking).
// Draft/Rejected -> Pending, handled generically by approvalTransition; the
// no-op branch below runs for every normal first-time submit since POST /
// already inserts new Applications straight into 'Pending'.
router.put("/:id/submit", requireAnyPageRight(["crm-applications", "crm-parking-booking"], "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const userEmail = requireUserEmail(req, res);
    if (!userEmail) return;
    // A unit change's application: submitting it sends the unit change for its approval (no booking here; the new
    // booking opens, confirmed, when the unit change is approved).
    try {
      const uc = await require("./crmBookings").submitUnitChangeApplication(getPool(), id, req);
      if (uc) return res.json({ success: true, unitChange: uc });
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message, blockers: e.blockers });
      throw e;
    }
    const current = await getPool().request().input("id", sql.Int, id)
      .query("SELECT Status FROM dbo.CrmApplication WHERE Id = @id");
    const currentStatus = current.recordset[0]?.Status;
    // A booking is never created at ₹0: the rate comes from the application,
    // else the unit / plot's own rate. Checked before anything changes.
    {
      const pool0 = getPool();
      const hasBooking = (await pool0.request().input("aid", sql.Int, id)
        .query("SELECT TOP 1 1 AS x FROM dbo.CrmBooking WHERE ApplicationId = @aid AND IsActive = 1")).recordset.length > 0;
      const ap = (await pool0.request().input("id", sql.Int, id)
        .query("SELECT PreferredUnitId, RatePerSqFt, PaymentPlanId, ISNULL(IsParkingOnly, 0) AS IsParkingOnly FROM dbo.CrmApplication WHERE Id = @id")).recordset[0];
      const plotIds0 = await getApplicationPlotIds(pool0, id);
      if (hasBooking && ap && !plotIds0.length) {
        const existing = (await pool0.request().input("aid", sql.Int, id)
          .query("SELECT TOP 1 Id, UnitId, PaymentPlanId, TotalValue, ParkingTotal, GrandTotal, ISNULL(IsParkingOnly, 0) AS IsParkingOnly FROM dbo.CrmBooking WHERE ApplicationId = @aid AND IsActive = 1")).recordset[0];
        const planChanged = Number(ap.PaymentPlanId ?? -1) !== Number(existing?.PaymentPlanId ?? -1);
        if (existing && planChanged) {
          if (ap.PaymentPlanId == null && !existing.IsParkingOnly) {
            return res.status(400).json({ error: "A unit booking must keep a payment plan. Select a valid plan before resubmitting." });
          }
          if (ap.PaymentPlanId != null) {
            try {
              if (existing.IsParkingOnly) {
                const pChk = await pool0.request().input("pid", sql.Int, ap.PaymentPlanId)
                  .query("SELECT Id FROM dbo.CrmPaymentPlanTemplate WHERE Id = @pid AND IsActive = 1");
                if (!pChk.recordset.length) return res.status(400).json({ error: "Selected Payment Plan does not exist or is inactive" });
              } else {
                await resolveApplicationPaymentPlan(pool0, { preferredUnitId: existing.UnitId, paymentPlanId: ap.PaymentPlanId });
              }
            } catch (e) {
              return res.status(e.status || 400).json({ error: e.message });
            }
            const newPlanAmount = (await pool0.request().input("pid", sql.Int, ap.PaymentPlanId)
              .query("SELECT BookingAmount FROM dbo.CrmPaymentPlanTemplate WHERE Id = @pid")).recordset[0]?.BookingAmount;
            const maxVal = existing.IsParkingOnly ? Number(existing.GrandTotal || existing.ParkingTotal || 0) : Number(existing.TotalValue || 0);
            if (newPlanAmount != null && Number(newPlanAmount) > maxVal) {
              return res.status(400).json({ error: "The selected plan's Booking Amount is greater than this booking's value. Correct the plan amount before resubmitting." });
            }
          }
          const history = (await pool0.request().input("bid", sql.Int, existing.Id).query(`
            SELECT COUNT(*) AS Cnt FROM dbo.CrmPaymentMilestone
            WHERE BookingId = @bid AND (AmountPaid > 0 OR Status IN ('${CrmStatus.PAID}', 'Waived'))
          `)).recordset[0]?.Cnt || 0;
          if (history > 0) {
            return res.status(400).json({ error: "The payment plan cannot be changed after a milestone payment or waiver. Update the Application without changing its plan, or use the Booking payment-plan workflow before any payment is recorded." });
          }
        }
      }
      if (!hasBooking && ap) {
        if (ap.IsParkingOnly) {
          const pCount = (await pool0.request().input("aid", sql.Int, id).query(`
            SELECT (
              (SELECT COUNT(*) FROM dbo.CrmInventoryHold WHERE EntityType = 'Parking' AND ApplicationId = @aid AND Status = 'Active')
              + (SELECT COUNT(*) FROM dbo.CrmParkingAllotment WHERE ApplicationId = @aid AND BookingId IS NULL AND IsActive = 1)
            ) AS Cnt
          `)).recordset[0]?.Cnt || 0;
          if (!pCount) {
            return res.status(400).json({ error: "Select at least one parking slot before submitting this parking-only application" });
          }
        }
        const unitIds0 = plotIds0.length ? [] : await getApplicationUnitIds(pool0, id, ap.PreferredUnitId);
        const ids0 = plotIds0.length ? plotIds0 : unitIds0;
        if (ids0.length) {
          const rows0 = (await pool0.request().input("r", rateSqlType(), Number(ap.RatePerSqFt) || 0).query(plotIds0.length
            ? `SELECT PlotName AS Name, COALESCE(NULLIF(@r, 0), RatePerSqFt, 0) * ISNULL(AreaSqFt, 0) AS Price FROM dbo.PlotMaster WHERE Id IN (${ids0.join(",")})`
            : `SELECT UnitName AS Name, COALESCE(NULLIF(@r, 0), RatePerSqFt, 0) * ISNULL(AreaSqFt, 0) AS Price FROM dbo.UnitMaster WHERE Id IN (${ids0.join(",")})`)).recordset;
          const unpriced = rows0.filter((r) => !(Number(r.Price) > 0)).map((r) => r.Name);
          if (unpriced.length) {
            return res.status(400).json({ error: `${unpriced.join(", ")} has no price — enter the rate per sq ft on the application (or set the rate and area on the ${plotIds0.length ? "plot" : "unit"}) before submitting` });
          }
        }
      }
    }
    const result = currentStatus === CrmStatus.PENDING
      ? { newStatus: CrmStatus.PENDING }
      : await approvalTransition("crm-applications", id, CrmStatus.PENDING, userEmail, req.user?.role);

    // Auto-hold the picked Unit for 72h. createCrmApplicationRecord already
    // attempts this same hold at creation time (Step 1), but that attempt is
    // best-effort/non-blocking there — so this call is the enforced backstop:
    // unlike creation, a real conflict here (holdErr.status set, below) blocks
    // the submit outright instead of letting a second salesperson's application
    // sail into the approval queue unprotected.
    //
    // Parking: slots picked in the wizard are held via CrmInventoryHold
    // (Status='Active'). createCrmBookingRecord converts Active holds to real
    // CrmParkingAllotment rows after the booking is inserted. If this is a
    // re-submit (booking already exists), the conversion block below handles
    // any unconverted holds instead.
    const pool = getPool();
    const actor = actorId(req);

    // First check if it already has a booking (it was already submitted once).
    let booking = null;
    let bookingError = null;
    const already = await pool.request().input("aid", sql.Int, id)
      .query("SELECT TOP 1 Id, BookingNo FROM dbo.CrmBooking WHERE ApplicationId = @aid AND IsActive = 1");
    if (already.recordset.length) {
      booking = { id: already.recordset[0].Id, BookingNo: already.recordset[0].BookingNo, alreadyExists: true };

      const app = await pool.request().input("id", sql.Int, id).query(`
        SELECT PreferredUnitId, RatePerSqFt, PaymentPlanId, DateOfApply,
               TokenType, TokenValue, BookingAmount, PaymentMode, DepositBankId,
               AssignedTo, Notes, BrokerId, BrokerageRatePercent, BrokeragePaymentPlan
        FROM dbo.CrmApplication WHERE Id = @id
      `);
      const a = app.recordset[0];

      // A unit corrected on the application (allowed until the booking is
      // verified — see PUT /:id) moves the booking first, through the same
      // changeBookingUnit the booking's own Change Unit uses. The rate / plan
      // sync below then works on the booking's new unit.
      if (a?.PreferredUnitId != null) {
        const cur = (await pool.request().input("bid", sql.Int, booking.id).query(`
          SELECT b.UnitId, (SELECT TOP 1 1 FROM dbo.CrmBookingPlot p WHERE p.BookingId = b.Id) AS IsPlotSale, ap.ApplicationNo
          FROM dbo.CrmBooking b JOIN dbo.CrmApplication ap ON ap.Id = b.ApplicationId WHERE b.Id = @bid`)).recordset[0];
        if (cur && !cur.IsPlotSale && Number(cur.UnitId) !== Number(a.PreferredUnitId)) {
          const { applicationEditsClosedReason, changeBookingUnit } = require("../services/crmEntityCreation");
          const closed = await applicationEditsClosedReason(pool, booking.id);
          if (closed) return res.status(400).json({ error: closed });
          try {
            await changeBookingUnit(pool, booking.id, {
              newUnitId: a.PreferredUnitId, paymentPlanId: a.PaymentPlanId, actor,
              reason: `Unit corrected on application ${cur.ApplicationNo} before the booking was verified`,
            });
          } catch (e) {
            if (e.status) return res.status(e.status).json({ error: e.message });
            throw e;
          }
        }
      }

      // SYNC edits from Application to the existing Booking, resync Milestone
      // #1 to the (possibly changed) BookingAmount, and relink any orphaned
      // documents — all three in one transaction. Previously these were three
      // separate pool.request() calls with the milestone-resync step's own
      // errors only console.error()'d and swallowed: a failure here after the
      // Booking UPDATE already committed left BookingAmount changed with
      // Milestone #1's AmountDue silently stale relative to it (the exact
      // "Milestone-1 stale-due-amount" bug class, reintroduced through this
      // untransacted path) — and the route still responded 200 {success:true}
      // either way, so staff had no way to know. Now a failure at any of these
      // three steps rolls all of them back and surfaces as a real error
      // response instead of a false success.
      //
      // Parking-hold conversion and the totals rollup that follow this block
      // deliberately stay OUTSIDE this transaction: they already fail-isolate
      // per hold (one bad slot doesn't block the others or the resync above)
      // and rollupBookingTotals only ever recomputes from live DB state, so
      // running it after this commit is correct and matches existing order —
      // folding them into this atomic boundary would mean a single unrelated
      // parking hiccup rolls back the Booking/Milestone sync too.
      // Once the booking is sent for approval its price, plan and schedule
      // are the approvers' to judge — a re-submit must not rewrite them.
      const syncClosed = await require("../services/crmEntityCreation").applicationEditsClosedReason(pool, booking.id);
      if (a && !syncClosed) {
        const tx = pool.transaction();
        await tx.begin();
        try {
          const before = (await tx.request().input("bid", sql.Int, booking.id)
            .query("SELECT RatePerSqFt, AreaSqFt, TotalValue, ParkingTotal, GrandTotal, ISNULL(IsParkingOnly, 0) AS IsParkingOnly, BookingAmount, UnitId, PaymentPlanId FROM dbo.CrmBooking WHERE Id = @bid")).recordset[0];
          const paymentPlanChanged = Number(a.PaymentPlanId ?? -1) !== Number(before?.PaymentPlanId ?? -1);
          let planBookingAmount = null;
          if (paymentPlanChanged && a.PaymentPlanId != null) {
            planBookingAmount = (await tx.request().input("pid", sql.Int, a.PaymentPlanId)
              .query("SELECT BookingAmount FROM dbo.CrmPaymentPlanTemplate WHERE Id = @pid")).recordset[0]?.BookingAmount ?? null;
          }
          const newRateForValidation = a.RatePerSqFt != null ? Number(a.RatePerSqFt) : null;
          const prospectiveTotal = before?.IsParkingOnly
            ? Number(before?.GrandTotal || before?.ParkingTotal || 0)
            : newRateForValidation != null
              && Number(before?.RatePerSqFt) !== newRateForValidation && Number(before?.AreaSqFt) > 0
              ? unitPrice(before.AreaSqFt, newRateForValidation)
              : Number(before?.TotalValue || 0);
          const effectiveBookingAmount = planBookingAmount != null
            ? Number(planBookingAmount)
            : a.BookingAmount != null ? Number(a.BookingAmount)
              : before?.BookingAmount != null ? Number(before.BookingAmount) : null;
          if (effectiveBookingAmount != null && (!Number.isFinite(effectiveBookingAmount) || effectiveBookingAmount < 0)) {
            throw Object.assign(new Error("Booking Amount must be a valid non-negative number"), { status: 400 });
          }
          if (effectiveBookingAmount != null && effectiveBookingAmount > prospectiveTotal) {
            throw Object.assign(new Error("Booking Amount cannot exceed the booking value"), { status: 400 });
          }
          await tx.request()
            .input("bid", sql.Int, booking.id)
            .input("RatePerSqFt", rateSqlType(), a.RatePerSqFt)
            .input("PaymentPlanId", sql.Int, a.PaymentPlanId)
            .input("BookingDate", sql.Date, a.DateOfApply)
            .input("TokenType", sql.NVarChar(50), a.TokenType)
            .input("TokenValue", sql.Decimal(18, 2), a.TokenValue)
            .input("BookingAmount", sql.Decimal(18, 2), effectiveBookingAmount)
            .input("PaymentMode", sql.NVarChar(50), a.PaymentMode)
            .input("DepositBankId", sql.Int, a.DepositBankId)
            .input("AssignedTo", sql.Int, a.AssignedTo)
            .input("Notes", sql.NVarChar(sql.MAX), a.Notes)
            .input("BrokerId", sql.Int, a.BrokerId)
            .input("BrokerageRatePercent", sql.Decimal(5, 2), a.BrokerageRatePercent)
            .input("BrokeragePaymentPlan", sql.NVarChar(100), a.BrokeragePaymentPlan)
            .query(`
              UPDATE dbo.CrmBooking
              SET RatePerSqFt = @RatePerSqFt,
                  PaymentPlanId = @PaymentPlanId,
                  BookingDate = COALESCE(@BookingDate, BookingDate),
                  TokenType = @TokenType,
                  TokenValue = @TokenValue,
                  BookingAmount = COALESCE(@BookingAmount, BookingAmount),
                  PaymentMode = @PaymentMode,
                  AssignedTo = @AssignedTo,
                  Notes = @Notes,
                  BrokerId = @BrokerId,
                  BrokerageRatePercent = @BrokerageRatePercent,
                  BrokeragePaymentPlan = @BrokeragePaymentPlan,
                  UpdatedAt = SYSDATETIME()
              WHERE Id = @bid
            `);

          // A new rate is a new price: the rate alone used to be copied
          // across while TotalValue stayed at the old figure.
          const newRate = a.RatePerSqFt != null ? Number(a.RatePerSqFt) : null;
          if (newRate != null && Number(before?.RatePerSqFt) !== newRate && Number(before?.AreaSqFt) > 0) {
            const newTotal = unitPrice(before.AreaSqFt, newRate);
            await tx.request().input("bid", sql.Int, booking.id).input("tot", sql.Decimal(18, 2), newTotal).query(`
              UPDATE dbo.CrmBooking
              SET TotalValue = @tot, GrandTotal = @tot + ISNULL(ParkingTotal, 0) + ISNULL(ExtraChargesTotal, 0), UpdatedAt = SYSDATETIME()
              WHERE Id = @bid`);
            await reallocateBookingLines(tx, booking.id, newTotal);
            await recalculateBookingGst(tx, booking.id);
            // The unpaid steps follow the new price. Before, they only did when
            // a Booking Amount also came with the resubmit, so a rate-only
            // change left a schedule that no longer added up to the price.
            // A plan change rebuilds the schedule below anyway.
            if (!paymentPlanChanged) await recalculateRemainingMilestones(tx, booking.id);
          }

          // A plot sale's schedule is re-derived from the (possibly new)
          // value and Booking Amount instead of patching Milestone 1.
          const land = await rebuildLandSchedule(tx, booking.id, actor);

          if (paymentPlanChanged && land.reason === "not a plot sale") {
            const bookingAmount = effectiveBookingAmount;
            await tx.request().input("bid", sql.Int, booking.id).input("bamt", sql.Decimal(18, 2), bookingAmount).query(`
              UPDATE dbo.CrmBooking SET BookingAmount = @bamt, UpdatedAt = SYSDATETIME() WHERE Id = @bid
            `);
            await tx.request().input("bid", sql.Int, booking.id)
              .query("DELETE FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid");
            const currentBooking = (await tx.request().input("bid", sql.Int, booking.id)
              .query("SELECT TotalValue, GrandTotal, ParkingTotal, ISNULL(IsParkingOnly, 0) AS IsParkingOnly, BookingDate FROM dbo.CrmBooking WHERE Id = @bid")).recordset[0];
            const genTotal = currentBooking?.IsParkingOnly ? Number(currentBooking?.GrandTotal || currentBooking?.ParkingTotal || 0) : Number(currentBooking?.TotalValue || 0);
            await generateMilestonesForBooking(tx, booking.id, genTotal, a.PaymentPlanId,
              currentBooking?.BookingDate, actor, bookingAmount, { isParkingOnly: !!currentBooking?.IsParkingOnly });
          }

          // Resync Milestone #1 (Booking Amount) to match the updated
          // BookingAmount. Without this, editing the application's
          // token/booking amount and re-submitting would update the
          // CrmBooking row but leave the milestone's AmountDue stale.
          // Parking-only without a payment plan behaves like a plot schedule
          // (Parking Allotment full due, or Booking + Parking Balance): rebuild
          // instead of letting the unit M1 patch zero out a single Parking Allotment row.
          if (!paymentPlanChanged && land.reason === "not a plot sale" && before?.IsParkingOnly && a.PaymentPlanId == null) {
            const touched = (await tx.request().input("bid", sql.Int, booking.id).query(`
              SELECT COUNT(*) AS n FROM dbo.CrmPaymentMilestone
              WHERE BookingId = @bid AND ExtraChargeId IS NULL AND ParkingAllotmentId IS NULL
                AND (ISNULL(AmountPaid, 0) > 0 OR Status IN (N'Paid', N'Waived'))
            `)).recordset[0].n;
            if (!touched) {
              const parkingAmt = effectiveBookingAmount != null ? effectiveBookingAmount : 0;
              await tx.request().input("bid", sql.Int, booking.id).input("bamt", sql.Decimal(18, 2), parkingAmt)
                .query("UPDATE dbo.CrmBooking SET BookingAmount = @bamt, UpdatedAt = SYSDATETIME() WHERE Id = @bid");
              await tx.request().input("bid", sql.Int, booking.id)
                .query("DELETE FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid AND ExtraChargeId IS NULL AND ParkingAllotmentId IS NULL");
              const bkCur = (await tx.request().input("bid", sql.Int, booking.id)
                .query("SELECT GrandTotal, ParkingTotal, BookingDate FROM dbo.CrmBooking WHERE Id = @bid")).recordset[0];
              const pTotal = Number(bkCur?.GrandTotal || bkCur?.ParkingTotal || 0);
              await generateMilestonesForBooking(tx, booking.id, pTotal, null, bkCur?.BookingDate, actor, parkingAmt, { isParkingOnly: true });
            }
          } else if (!paymentPlanChanged && land.reason === "not a plot sale" && a.BookingAmount != null) {
            const m1Res = await tx.request().input("bid", sql.Int, booking.id)
              .query("SELECT TOP 1 Id, AmountPaid, Status FROM dbo.CrmPaymentMilestone WHERE BookingId = @bid AND MilestoneNo = 1 AND ExtraChargeId IS NULL AND ParkingAllotmentId IS NULL ORDER BY Id");
            const m1 = m1Res.recordset[0];
            if (m1 && m1.Status !== "Waived") {
              const newAmountDue = Math.max(parseFloat(a.BookingAmount), Number(m1.AmountPaid || 0));
              const bkTotals = await tx.request().input("bid", sql.Int, booking.id)
                .query("SELECT GrandTotal, TotalValue FROM dbo.CrmBooking WHERE Id = @bid");
              const grandTotal = Number(bkTotals.recordset[0]?.GrandTotal || bkTotals.recordset[0]?.TotalValue || 0);
              const newPercent = grandTotal > 0 ? Math.round((newAmountDue / grandTotal) * 10000) / 100 : 0;
              await tx.request()
                .input("id", sql.Int, m1.Id)
                .input("amt", sql.Decimal(18, 2), newAmountDue)
                .input("pct", sql.Decimal(5, 2), newPercent)
                .query(`UPDATE dbo.CrmPaymentMilestone SET AmountDue = @amt, [Percent] = @pct,
                  Status = CASE WHEN AmountPaid >= @amt THEN '${CrmStatus.PAID}' ELSE '${CrmStatus.PENDING}' END,
                  DemandStatus = CASE WHEN AmountPaid >= @amt THEN '${CrmStatus.PAID}' ELSE '${CrmStatus.PENDING}' END,
                  DemandNo = CASE WHEN AmountPaid >= @amt THEN DemandNo ELSE NULL END,
                  DemandRaisedOn = CASE WHEN AmountPaid >= @amt THEN DemandRaisedOn ELSE NULL END,
                  DemandNotes = CASE WHEN AmountPaid >= @amt THEN DemandNotes ELSE NULL END,
                  DemandRaisedAt = CASE WHEN AmountPaid >= @amt THEN DemandRaisedAt ELSE NULL END,
                  PaidDate = CASE WHEN AmountPaid >= @amt THEN PaidDate ELSE NULL END,
                  UpdatedAt = SYSDATETIME() WHERE Id = @id`);
              await recalculateRemainingMilestones(tx, booking.id, { fixedMilestoneId: m1.Id });
            }
          }

          await tx.request().input("bid", sql.Int, booking.id).input("aid", sql.Int, id).query(`
            UPDATE dbo.CrmBookingDocument
            SET BookingId = @bid
            WHERE ApplicationId = @aid AND BookingId IS NULL
          `);

          await tx.commit();
        } catch (txErr) {
          try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
          console.error("[crm-applications] re-submit Booking/Milestone/Document sync failed, rolled back:", txErr.message);
          throw txErr;
        }
      }

      // Convert any active parking holds to allotments on the existing booking.
      // Holds added while the wizard was in Draft/Pending (after the first submit
      // already created the booking) are never converted by createCrmBookingRecord —
      // that only runs on first-time booking creation. Re-submitting is the only
      // trigger that can convert them.
      try {
        const parkingHolds = await pool.request().input("aid", sql.Int, id).query(`
          SELECT h.Id, h.EntityId AS ParkingSlotId, h.RateOverride
          FROM dbo.CrmInventoryHold h
          WHERE h.EntityType = 'Parking' AND h.ApplicationId = @aid AND h.Status = 'Active'
        `);
        for (const hold of parkingHolds.recordset) {
          try {
            const slot = await pool.request().input("sid", sql.Int, hold.ParkingSlotId)
              .query("SELECT ProjectId, BlockId, ParkingType FROM dbo.ParkingSlot WHERE Id = @sid AND IsActive = 1");
            if (!slot.recordset.length) continue;
            const { ProjectId, BlockId, ParkingType } = slot.recordset[0];
            const rate = await pool.request()
              .input("pid", sql.Int, ProjectId).input("bid2", sql.Int, BlockId).input("pt", sql.NVarChar(50), ParkingType)
              .query(`SELECT TOP 1 Id FROM dbo.ParkingMaster
                      WHERE ProjectId = @pid AND ParkingType = @pt AND IsActive = 1
                        AND (BlockId = @bid2 OR BlockId IS NULL)
                      ORDER BY CASE WHEN BlockId = @bid2 THEN 0 ELSE 1 END`);
            if (rate.recordset.length) {
              await applyAddParking(pool, booking.id, {
                ParkingMasterId: rate.recordset[0].Id, ParkingSlotId: hold.ParkingSlotId,
                Quantity: 1, RateOverride: hold.RateOverride,
              }, actor);
            } else if (hold.RateOverride != null) {
              await applyAddParking(pool, booking.id, {
                ParkingType, ParkingSlotId: hold.ParkingSlotId,
                Quantity: 1, Charge: hold.RateOverride, GstRate: 0,
              }, actor);
            }
          } catch (holdErr) {
            console.error("[crm-applications] parking hold conversion (re-submit) failed:", holdErr.message);
          }
        }
        await rollupBookingTotals(pool, booking.id);
      } catch (phErr) {
        console.error("[crm-applications] parking holds query on re-submit failed:", phErr.message);
      }
    } else {
      // If no booking exists yet, place a hold and create one.
      try {
        const app = await pool.request().input("id", sql.Int, id)
          .query("SELECT PreferredUnitId FROM dbo.CrmApplication WHERE Id = @id");
        const unitId = app.recordset[0]?.PreferredUnitId;
        const unitIds = await getApplicationUnitIds(pool, id, unitId);
        for (const selectedUnitId of unitIds) {
          await placeHoldIfNeeded(pool, {
            entityType: "Unit", entityId: selectedUnitId, applicationId: id,
            reason: "Application submitted — auto-hold", userId: actor,
          });
        }
      } catch (holdErr) {
        if (holdErr.status) {
          console.error("[crm-applications] auto-hold on submit blocked:", holdErr.message);
          return res.status(holdErr.status).json({ error: holdErr.message });
        }
        console.error("[crm-applications] auto-hold on submit failed:", holdErr.message);
      }
      const app = await pool.request().input("id", sql.Int, id).query(`
        SELECT PreferredUnitId, ProjectId, ISNULL(IsParkingOnly, 0) AS IsParkingOnly, RatePerSqFt, PaymentPlanId, DateOfApply,
               TokenType, TokenValue, BookingAmount, PaymentMode, DepositBankId,
               AssignedTo, Notes, BrokerId, BrokerageRatePercent, BrokeragePaymentPlan
        FROM dbo.CrmApplication WHERE Id = @id
      `);
      const a = app.recordset[0];
      const plotIds = await getApplicationPlotIds(pool, id);
      if (a?.PreferredUnitId || plotIds.length || a?.IsParkingOnly) {
        try {
          const unitIds = (plotIds.length || a?.IsParkingOnly) ? [] : await getApplicationUnitIds(pool, id, a.PreferredUnitId);
          const created = await createCrmBookingRecord(pool, {
            ApplicationId: id,
            ...(a?.IsParkingOnly ? { IsParkingOnly: true, ProjectId: a.ProjectId } : plotIds.length ? { PlotIds: plotIds } : { UnitIds: unitIds }),
            RatePerSqFt: a.RatePerSqFt,
            PaymentPlanId: a.PaymentPlanId, BookingDate: a.DateOfApply,
            TokenType: a.TokenType, TokenValue: a.TokenValue, BookingAmount: a.BookingAmount,
            PaymentMode: a.PaymentMode, DepositBankId: a.DepositBankId,
            AssignedTo: a.AssignedTo, Notes: a.Notes,
            BrokerId: a.BrokerId, BrokerageRatePercent: a.BrokerageRatePercent, BrokeragePaymentPlan: a.BrokeragePaymentPlan,
          }, actor);
          booking = { id: created.id, BookingNo: created.BookingNo };
          // Sync SA Lead to Booked now that a Booking exists
          await pool.request().input("bid", sql.Int, created.id).input("aid", sql.Int, id)
            .query(`UPDATE dbo.SaLead SET CrmBookingId = @bid, Status = '${SA_LEAD_BOOKED}', UpdatedAt = SYSDATETIME()
                    WHERE Id = (SELECT LeadId FROM dbo.CrmApplication WHERE Id = @aid)`);
          await commissionForBooking(pool, created.id, actor);
          await pool.request().input("bid", sql.Int, created.id).input("aid", sql.Int, id).query(`
            UPDATE dbo.CrmBookingDocument
            SET BookingId = @bid
            WHERE ApplicationId = @aid AND BookingId IS NULL
          `);
        } catch (bkErr) {
          console.error("[crm-applications] auto-create-booking on submit failed:", bkErr.message);
          bookingError = bkErr.message;
        }
      }
    }

    res.json({ success: true, status: result.newStatus, bookingId: booking?.id != null ? booking.id : null, bookingNo: booking?.BookingNo || null, bookingError });
  } catch (e) {
    console.error("[crm-applications] submit error:", e.message);
    res.status(e.status || 400).json({ error: e.message });
  }
});

// Applications no longer have their own separate approve/reject cycle or
// Level-1 checklist — both retired. The moment an Application is Submitted
// (Pending), its Booking is auto-created (see PUT /:id/submit above) and
// ALL real review/approval happens there instead: the same 7 checklist
// items that used to gate this Application's own Approve now gate the
// Booking's "Review" stage, followed by Marketing Head then Director
// approval (see crmBookingStageService.js, crmBookings.js). An Application
// simply stays Pending once submitted — its Booking's own WorkflowStage is
// the real state to watch from here on.

// POST /:id/create-booking — staff-facing fallback/retry. Bookings are
// normally auto-created the instant an Application is submitted (see
// PUT /:id/submit above); this route exists for the case that auto-create
// failed (unit taken in the interim, plan unresolved, etc.) and staff need
// to retry by hand once the underlying issue is fixed.
router.post("/:id/create-booking", requireAnyPageRight(["crm-applications", "crm-parking-booking"], "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const actor = actorId(req);
    // A unit change's application becomes a booking only through the unit change's approval (one booking per sale).
    const uc = (await pool.request().input("aid", sql.Int, id).query(`
      SELECT TOP 1 RequestNo FROM dbo.CrmPropertyChangeRequest WHERE TargetApplicationId = @aid AND Status NOT IN ${require("../constants/crmStatuses").PROPERTY_CHANGE_CLOSED_SQL}`)).recordset[0];
    if (uc) return res.status(409).json({ error: `This application belongs to unit change ${uc.RequestNo}: its booking opens when the unit change is approved.` });

    const app = await pool.request().input("id", sql.Int, id).query(`
      SELECT Status, PreferredUnitId, ProjectId, ISNULL(IsParkingOnly, 0) AS IsParkingOnly, RatePerSqFt, PaymentPlanId, DateOfApply, TokenType, TokenValue,
             BookingAmount, PaymentMode, AssignedTo, Notes, DepositBankId,
             BrokerId, BrokerageRatePercent, BrokeragePaymentPlan
      FROM dbo.CrmApplication WHERE Id = @id AND IsActive = 1
    `);
    if (!app.recordset.length) return res.status(404).json({ error: "Application not found" });
    const a = app.recordset[0];
    // Only Pending applications can have a booking created — Draft means the
    // wizard was never submitted, so the form data may be incomplete.
    if (a.Status !== "Pending") {
      return res.status(400).json({ error: `Cannot create a booking for a ${a.Status} application — the application must be submitted first` });
    }
    const plotIds = await getApplicationPlotIds(pool, id);
    if (!a.PreferredUnitId && !plotIds.length && !a.IsParkingOnly) {
      return res.status(400).json({ error: "This application has no preferred unit, plot, or parking selection" });
    }

    const unitIds = (plotIds.length || a.IsParkingOnly) ? [] : await getApplicationUnitIds(pool, id, a.PreferredUnitId);
    const created = await createCrmBookingRecord(pool, {
      ApplicationId: id,
      ...(a.IsParkingOnly ? { IsParkingOnly: true, ProjectId: a.ProjectId } : plotIds.length ? { PlotIds: plotIds } : { UnitIds: unitIds }),
      RatePerSqFt: a.RatePerSqFt,
      PaymentPlanId: a.PaymentPlanId, BookingDate: a.DateOfApply, TokenType: a.TokenType,
      TokenValue: a.TokenValue, BookingAmount: a.BookingAmount, PaymentMode: a.PaymentMode,
      DepositBankId: a.DepositBankId,
      AssignedTo: a.AssignedTo, Notes: a.Notes,
      BrokerId: a.BrokerId, BrokerageRatePercent: a.BrokerageRatePercent, BrokeragePaymentPlan: a.BrokeragePaymentPlan,
    }, actor);

    // Same SA-lead sync that used to live inside submit — still the one
    // place a Booking gets created from, just moved here.
    await pool.request().input("bid", sql.Int, created.id).input("id", sql.Int, id)
      .query(`
        UPDATE dbo.SaLead SET CrmBookingId = @bid, Status = '${SA_LEAD_BOOKED}', UpdatedAt = SYSDATETIME()
        WHERE Id = (SELECT LeadId FROM dbo.CrmApplication WHERE Id = @id)
      `);
    await commissionForBooking(pool, created.id, actor);
    await pool.request().input("bid", sql.Int, created.id).input("aid", sql.Int, id).query(`
      UPDATE dbo.CrmBookingDocument
      SET BookingId = @bid
      WHERE ApplicationId = @aid AND BookingId IS NULL
    `);

    res.json({ success: true, booking: created });
  } catch (e) {
    console.error("[crm-applications] create-booking error:", e.message);
    res.status(e.status || 400).json({ error: e.message });
  }
});

// PUT /:id/cancel — a business action, not an approval — any editor can
// cancel a Draft/Pending/Rejected application to fix an accidental or
// mistaken filing and free up whatever it was holding. Approved is
// deliberately excluded (see APPLICATION_TRANSITIONS in
// crmApplicationWorkflow.js) — advanceApplicationStatus below will refuse
// the transition and this route just surfaces that as a 400. Once
// Approved, undoing the deal has to go through the Booking's own
// Cancellation Request flow instead of this single-step action.
router.put("/:id/cancel", requireAnyPageRight(["crm-applications", "crm-parking-booking"], "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const remarks = req.body?.Remarks || null;
    const unitChangeBlock = await require("../services/crmUnitChangeGuards").unitChangeApplicationEditBlock(pool, id);
    if (unitChangeBlock) return res.status(409).json({ error: unitChangeBlock });

    // An Application with an active Booking must be cancelled through the
    // Booking's own cancellation flow (crmCancellations.js: request ->
    // admin-approved -> refund/parking/hold/amendment cascade), not this
    // single-step any-editor action. Without this check, cancelling here
    // leaves the Booking (possibly Approved, mid-Agreement, or mid-payments)
    // completely untouched -- orphaned under a Cancelled parent, invisible
    // to the sales-deed check, refund computation, parking release, hold
    // release, and amendment auto-rejection that a real Booking cancellation
    // performs. The Stage logic above (see BOOKING_SELECT/CrmApplication
    // query comment: "once ANY booking has ever been created for this
    // application, it's Converted for good") already treats a booked
    // Application and its Booking as one linked lifecycle -- this just
    // enforces that on the cancel path too. In practice this is now mostly a
    // second line of defense — an Approved Application can no longer reach
    // Cancelled at all (APPLICATION_TRANSITIONS), so this only still matters
    // for the rare case of an Approved Application with an active Booking
    // where someone hits this endpoint directly.
    const activeBooking = await pool.request().input("id", sql.Int, id)
      .query(`SELECT Id, BookingNo, Status FROM dbo.CrmBooking WHERE ApplicationId = @id AND IsActive = 1 AND Status NOT IN ${DEAD_BOOKING_SQL}`);
    if (activeBooking.recordset.length) {
      const bk = activeBooking.recordset[0];
      return res.status(400).json({
        error: `This application has an active booking (${bk.BookingNo}, ${bk.Status}) — cancel the booking itself (Cancellation Request) instead of the application`,
      });
    }

    // Release inventory BEFORE advancing status so that if a release fails
    // the Application is still Active and the user gets a real error to act on,
    // rather than ending up Cancelled with inventory stuck in a held state.
    // releaseAllHoldsForApplication / releaseAllParkingForApplication are both
    // idempotent, so running them on an application whose holds are already
    // clear is always safe.
    await releaseAllHoldsForApplication(pool, id, actorId(req));
    await releaseAllParkingForApplication(pool, id);

    const result = await advanceApplicationStatus(pool, id, "Cancelled", "Manual", remarks, actorId(req));
    if (!result.ok) return res.status(result.error === "Application not found" ? 404 : 400).json({ error: result.error });
    // Plot lines have their own active-only unique index. Closing just the
    // parent application leaves a plot visibly free but permanently blocked
    // from the next application, so release the inventory line explicitly.
    await pool.request().input("aid", sql.Int, id).query(`
      UPDATE dbo.CrmApplicationPlot SET Status = N'Cancelled'
      WHERE ApplicationId = @aid AND Status = N'Active'
    `);
    res.json({ success: true, status: result.to });
  } catch (e) {
    console.error("[crm-applications] cancel error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /:id - admin cleanup only. Applications that already have a live
// booking must be handled from the booking side; this endpoint is only for
// pre-booking mistakes/noise that should disappear from the active lists.
router.delete("/:id", requirePageRight("crm-applications", "delete"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const appRes = await pool.request().input("id", sql.Int, id).query(`
      SELECT Id, ApplicationNo, Status, IsActive
      FROM dbo.CrmApplication
      WHERE Id = @id AND IsActive = 1
    `);
    const app = appRes.recordset[0];
    if (!app) return res.status(404).json({ error: "Application not found" });
    const unitChangeBlock = await require("../services/crmUnitChangeGuards").unitChangeApplicationEditBlock(pool, id);
    if (unitChangeBlock) return res.status(409).json({ error: unitChangeBlock });

    // A booking not yet fully approved is deleted with its application (the
    // booking's own delete, same checks); a fully approved one needs Cancellation.
    const activeBooking = await pool.request().input("id", sql.Int, id).query(`
      SELECT TOP 1 Id, BookingNo, Status, DirectorApprovedAt, ConfirmedAt
      FROM dbo.CrmBooking
      WHERE ApplicationId = @id AND IsActive = 1 AND Status NOT IN ${DEAD_BOOKING_SQL}
    `);
    if (activeBooking.recordset.length) {
      const b = activeBooking.recordset[0];
      const { softDeleteBooking, isBookingFullyApproved } = require("./crmBookings");
      if (isBookingFullyApproved(b)) {
        return res.status(400).json({
          error: `Cannot delete application ${app.ApplicationNo} — its booking ${b.BookingNo} is fully approved. Use Cancellation Request instead.`,
        });
      }
      try {
        await softDeleteBooking(pool, b.Id, actorId(req));
      } catch (e) {
        return res.status(e.status || 500).json({ error: e.status ? e.message : "Couldn't delete the booking of this application." });
      }
      // The booking delete cancelled the application; re-read for the steps below.
      app.Status = (await pool.request().input("id", sql.Int, id)
        .query("SELECT Status FROM dbo.CrmApplication WHERE Id = @id")).recordset[0]?.Status || app.Status;
    }

    const progressed = await pool.request().input("aid", sql.Int, id).query(`
      SELECT
        (SELECT COUNT(*) FROM dbo.CrmBooking WHERE ApplicationId = @aid AND Status = 'Approved') AS ApprovedBookings,
        (SELECT COUNT(*) FROM dbo.CrmBooking b JOIN dbo.CrmAgreement ag ON ag.BookingId = b.Id WHERE b.ApplicationId = @aid) AS Agreements,
        (SELECT COUNT(*) FROM dbo.CrmBooking b JOIN dbo.CrmInvoice inv ON inv.BookingId = b.Id WHERE b.ApplicationId = @aid AND inv.Status <> 'Void') AS Invoices,
        (SELECT COUNT(*) FROM dbo.CrmBooking b JOIN dbo.CrmMoneyReceipt mr ON mr.BookingId = b.Id WHERE b.ApplicationId = @aid AND mr.Status <> 'Rejected') AS MoneyReceipts
    `);
    const p = progressed.recordset[0] || {};
    const blockers = Object.entries(p).filter(([, count]) => Number(count) > 0).map(([label]) => label);
    if (blockers.length) {
      return res.status(400).json({
        error: `Cannot delete application ${app.ApplicationNo} because downstream activity exists: ${blockers.join(", ")}.`,
      });
    }

    const actor = actorId(req);

    // Release inventory BEFORE setting IsActive = 0 so that if a release
    // fails the application is still visible/active and the error surfaces
    // to the caller rather than leaving inventory stuck on a "deleted" record.
    await releaseAllHoldsForApplication(pool, id, actor);
    await releaseAllParkingForApplication(pool, id);

    // Its unit and plot lines both — leaving the unit line Active kept the
    // flat or villa from ever being applied for again.
    await require("../services/crmApplicationWorkflow").releaseApplicationLines(pool, id);

    await pool.request()
      .input("id", sql.Int, id)
      .input("ub", sql.Int, actor)
      .query(`
        UPDATE dbo.CrmApplication
        SET IsActive = 0, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);

    await logStatusChange(pool, id, app.Status, app.Status, "AdminDelete", "Application soft-deleted by admin", actor);
    res.json({ success: true, message: `Application ${app.ApplicationNo} deleted` });
  } catch (e) {
    console.error("[crm-applications] DELETE error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
