/**
 * CRM reminders, set up in the database (CRM → Setup → Reminder Setup, migration 700).
 *
 * A rule (dbo.CrmReminderRule) picks a SITUATION below — what is still pending — a start (booking date, due date or
 * demand date) and an offset in days, how often it repeats and when it escalates. Its recipients
 * (CrmReminderRecipient: roles, users; plus the booking's salesperson) and its channels with their own wording
 * (CrmReminderChannel: Bell for staff; App, Portal, SMS, WhatsApp, Email for the customer) are rows too. Nothing about
 * who, when or what is said lives in code: only how each situation is recognised, which needs the system's own rules
 * (the money stages in crmOnAccountCoverage, the agreement status) and so cannot be typed in.
 *
 * Every hour the engine finds each active rule's pending records and sends what is due today. Every send is one row
 * in dbo.CrmReminderLog, claimed before sending (unique per rule, record, occurrence, stage, channel and recipient), so
 * a reminder is never sent twice. A record that is no longer pending has its open reminders cleared (ClearedAt), which
 * takes them off the customer portal. Paused bookings (CrmReminderPause) are skipped but stay pending. A rule's send
 * hours (migration 701) hold its sends until the hours open. The setup page can check a rule first (checkRule: what it
 * would send now, sending nothing) and send a failed reminder again (resendLog).
 *
 * What a situation is called, the dates and {fields} it offers, where a customer tap opens and the staff notification
 * type are rows of dbo.CrmReminderSituation (migration 702), read by loadSituations(); only pending() — how "still
 * pending" is recognised — lives here. Every message can carry {ReminderNo}: 1 for the first reminder, 2 for the next…
 */
const { getPool, sql } = require("../db");
const logger = require("../logger");
const { CrmStatus, DEAD_BOOKING_SQL, DEAD_BOOKING_STATUSES } = require("../constants/crmStatuses");
const { getMilestoneMoneyStages, milestoneDue } = require("./crmOnAccountCoverage");
const { emitNotification } = require("./notify");
const { sendToBookingCustomers, inr, day, BUSINESS_TZ } = require("./pushNotifications");
const { sendAutoCommunication } = require("./communicationTriggers");
const messageProviders = require("./messageProviders");
const { usersHaveWhatsApp } = require("./usersWhatsApp");
const { SLA_PUSH } = require("./crmSlaEngine");

const INTERVAL_MS = 60 * 60 * 1000; // hourly, like the other CRM engines

// ── Dynamic Entity Catalog & Rule Evaluator ────────────────────────────────────────────────────────────────────────
// Zero hardcoded business-condition count: any CRM entity below can drive unlimited conditions stored in
// dbo.CrmReminderSituation.ConditionConfigJson (and discovered columns come live from INFORMATION_SCHEMA.COLUMNS).
const COMMON_FIELDS = ["CustomerName", "BookingNo", "Project", "Unit", "StartDate", "DaysSinceStart", "ReminderNo"];

const ENTITY_CATALOG = {
  booking: {
    key: "booking",
    label: "Bookings",
    table: "CrmBooking",
    alias: "b",
    isRootBooking: true,
    keyPrefix: "booking",
    refIdExpr: "b.Id",
    referenceNoExpr: "b.BookingNo",
    itemLabelExpr: "b.Status",
    ownerExpr: "b.AssignedTo",
    customerScreen: "CustomerDocuments",
    portalTarget: "documents",
    refType: "crm_booking",
    dateColumns: {
      BookingDate: { label: "booking date", expr: "b.BookingDate" },
      ConfirmDeadline: { label: "confirmation deadline", expr: "b.ConfirmDeadline" },
      ReadyForApprovalAt: { label: "approval submitted date", expr: "b.ReadyForApprovalAt" },
      FreezeExpiresAt: { label: "freeze expiry date", expr: "b.FreezeExpiresAt" },
    },
    fields: [...COMMON_FIELDS, "ItemLabel"],
  },
  paymentMilestone: {
    key: "paymentMilestone",
    label: "Payment Milestones",
    table: "CrmPaymentMilestone",
    alias: "m",
    joinExpr: "m.BookingId = x.BookingId",
    supportsPaymentCoverage: true,
    keyPrefix: "milestone",
    refIdExpr: "m.Id",
    referenceNoExpr: "m.DemandNo",
    itemLabelExpr: "m.MilestoneName",
    customerScreen: "CustomerPayments",
    portalTarget: "payments",
    refType: "payment_milestone",
    dateColumns: {
      DueDate: { label: "due date", expr: "m.DueDate" },
      DemandDate: { label: "demand date", expr: "COALESCE(m.DemandRaisedOn, CAST(m.DemandRaisedAt AS DATE))" },
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
    },
    fields: [...COMMON_FIELDS, "Milestone", "Amount", "DueDate", "MilestoneCount"],
  },
  welcomeCall: {
    key: "welcomeCall",
    label: "Welcome Calls",
    table: "CrmWelcomeCall",
    alias: "wc",
    joinExpr: "wc.BookingId = x.BookingId",
    latestOrderExpr: "wc.CallDate DESC, wc.CreatedAt DESC, wc.Id DESC",
    keyPrefix: "welcome",
    refIdExpr: "wc.Id",
    referenceNoExpr: "NULL",
    itemLabelExpr: "wc.Outcome",
    customerScreen: "CustomerDocuments",
    portalTarget: "documents",
    refType: "crm_booking",
    dateColumns: {
      NextCallDate: { label: "next follow-up date", expr: "wc.NextCallDate" },
      CallDate: { label: "last call date", expr: "wc.CallDate" },
      PreferredAgreementDate: { label: "preferred agreement date", expr: "wc.PreferredAgreementDate" },
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
    },
    fields: [...COMMON_FIELDS, "ItemLabel"],
  },
  agreement: {
    key: "agreement",
    label: "Agreements",
    table: "CrmAgreement",
    alias: "g",
    joinExpr: "g.BookingId = x.BookingId",
    keyPrefix: "agreement",
    refIdExpr: "g.Id",
    referenceNoExpr: "g.AgreementNo",
    itemLabelExpr: "g.Status",
    customerScreen: "CustomerDocuments",
    portalTarget: "documents",
    refType: "crm_booking",
    dateColumns: {
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
      AgreementDate: { label: "agreement date", expr: "g.AgreementDate" },
      ProposedDate: { label: "proposed date", expr: "g.ProposedDate" },
      SentToCustomerAt: { label: "sent to customer date", expr: "g.SentToCustomerAt" },
      CreatedAt: { label: "created date", expr: "g.CreatedAt" },
    },
    fields: [...COMMON_FIELDS, "ReferenceNo", "ItemLabel"],
  },
  noc: {
    key: "noc",
    label: "Bank NOCs",
    table: "CrmNoc",
    alias: "n",
    joinExpr: "n.BookingId = x.BookingId",
    keyPrefix: "noc",
    refIdExpr: "n.Id",
    referenceNoExpr: "n.NocNo",
    itemLabelExpr: "COALESCE(n.BankName, n.NocType, n.Status)",
    customerScreen: "CustomerDocuments",
    portalTarget: "documents",
    refType: "crm_booking",
    dateColumns: {
      NocDate: { label: "NOC request date", expr: "n.NocDate" },
      ApprovalDate: { label: "approval date", expr: "n.ApprovalDate" },
      IssuedDate: { label: "issued date", expr: "n.IssuedDate" },
      LoanSanctionDate: { label: "loan sanction date", expr: "n.LoanSanctionDate" },
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
    },
    fields: [...COMMON_FIELDS, "ReferenceNo", "ItemLabel"],
  },
  salesDeed: {
    key: "salesDeed",
    label: "Sale Deeds",
    table: "CrmSalesDeed",
    alias: "d",
    joinExpr: "d.BookingId = x.BookingId",
    keyPrefix: "deed",
    refIdExpr: "d.Id",
    referenceNoExpr: "d.DeedNo",
    itemLabelExpr: "d.Status",
    customerScreen: "CustomerDocuments",
    portalTarget: "documents",
    refType: "crm_sales_deed",
    dateColumns: {
      RegistrationDeadline: { label: "registration deadline", expr: "d.RegistrationDeadline" },
      DeedDate: { label: "deed date", expr: "d.DeedDate" },
      SentToCustomerAt: { label: "sent to customer date", expr: "d.SentToCustomerAt" },
      PossessionDate: { label: "possession date", expr: "d.PossessionDate" },
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
    },
    fields: [...COMMON_FIELDS, "ReferenceNo", "ItemLabel"],
  },
  prePossession: {
    key: "prePossession",
    label: "Pre-Possession",
    table: "CrmPrePossession",
    alias: "pp",
    joinExpr: "pp.BookingId = x.BookingId",
    keyPrefix: "preposs",
    refIdExpr: "pp.Id",
    referenceNoExpr: "NULL",
    itemLabelExpr: "pp.Status",
    customerScreen: "CustomerConstruction",
    portalTarget: "documents",
    refType: "crm_booking",
    dateColumns: {
      ScheduledInspectionDate: { label: "scheduled inspection date", expr: "pp.ScheduledInspectionDate" },
      InspectionCompletedDate: { label: "inspection completed date", expr: "pp.InspectionCompletedDate" },
      CreatedAt: { label: "created date", expr: "pp.CreatedAt" },
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
    },
    fields: [...COMMON_FIELDS, "ItemLabel"],
  },
  possessionNotice: {
    key: "possessionNotice",
    label: "Possession Notices",
    table: "CrmPossessionNotice",
    alias: "pn",
    joinExpr: "pn.BookingId = x.BookingId",
    keyPrefix: "posnotice",
    refIdExpr: "pn.Id",
    referenceNoExpr: "pn.NoticeNo",
    itemLabelExpr: "pn.Status",
    customerScreen: "CustomerConstruction",
    portalTarget: "documents",
    refType: "crm_booking",
    dateColumns: {
      ResponseDeadline: { label: "response deadline", expr: "pn.ResponseDeadline" },
      NoticeDate: { label: "notice date", expr: "pn.NoticeDate" },
      OfferedDate: { label: "offered date", expr: "pn.OfferedDate" },
      SentAt: { label: "sent date", expr: "pn.SentAt" },
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
    },
    fields: [...COMMON_FIELDS, "ReferenceNo", "ItemLabel"],
  },
  handover: {
    key: "handover",
    label: "Unit Handovers",
    table: "CrmHandover",
    alias: "h",
    joinExpr: "h.BookingId = x.BookingId",
    keyPrefix: "handover",
    refIdExpr: "h.Id",
    referenceNoExpr: "NULL",
    itemLabelExpr: "h.Status",
    customerScreen: "CustomerConstruction",
    portalTarget: "documents",
    refType: "crm_booking",
    dateColumns: {
      ScheduledDate: { label: "scheduled handover date", expr: "h.ScheduledDate" },
      ActualHandoverDate: { label: "actual handover date", expr: "h.ActualHandoverDate" },
      CreatedAt: { label: "created date", expr: "h.CreatedAt" },
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
    },
    fields: [...COMMON_FIELDS, "ItemLabel"],
  },
  serviceTicket: {
    key: "serviceTicket",
    label: "Service Tickets",
    table: "CrmServiceTicket",
    alias: "t",
    joinExpr: "t.BookingId = x.BookingId",
    keyPrefix: "ticket",
    refIdExpr: "t.Id",
    referenceNoExpr: "t.TicketNo",
    itemLabelExpr: "t.Subject",
    ownerExpr: "COALESCE(t.AssignedTo, x.AssignedTo)",
    customerScreen: "CustomerRequests",
    portalTarget: "documents",
    refType: "service_ticket",
    dateColumns: {
      SlaDueDate: { label: "SLA due date", expr: "t.SlaDueDate" },
      CreatedAt: { label: "ticket created date", expr: "t.CreatedAt" },
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
    },
    fields: [...COMMON_FIELDS, "ReferenceNo", "ItemLabel"],
  },
  bookingDocument: {
    key: "bookingDocument",
    label: "Booking Documents",
    table: "CrmBookingDocument",
    alias: "doc",
    joinExpr: "doc.BookingId = x.BookingId",
    keyPrefix: "doc",
    refIdExpr: "doc.Id",
    referenceNoExpr: "doc.FileName",
    itemLabelExpr: "doc.DocumentType",
    customerScreen: "CustomerDocuments",
    portalTarget: "documents",
    refType: "crm_booking",
    dateColumns: {
      CreatedAt: { label: "upload date", expr: "doc.CreatedAt" },
      VerifiedAt: { label: "verified date", expr: "doc.VerifiedAt" },
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
    },
    fields: [...COMMON_FIELDS, "ReferenceNo", "ItemLabel"],
  },
  cancellation: {
    key: "cancellation",
    label: "Cancellations",
    table: "CrmCancellation",
    alias: "can",
    joinExpr: "can.BookingId = x.BookingId",
    includeDeadBookings: true,
    keyPrefix: "cancel",
    refIdExpr: "can.Id",
    referenceNoExpr: "can.CancellationNo",
    itemLabelExpr: "COALESCE(can.SettlementStatus, can.Status)",
    customerScreen: "CustomerDocuments",
    portalTarget: "documents",
    refType: "crm_booking",
    dateColumns: {
      RefundDueDate: { label: "refund due date", expr: "can.RefundDueDate" },
      RequestedDate: { label: "requested date", expr: "can.RequestedDate" },
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
    },
    fields: [...COMMON_FIELDS, "ReferenceNo", "ItemLabel"],
  },
  refund: {
    key: "refund",
    label: "Refunds",
    table: "CrmRefund",
    alias: "ref",
    joinExpr: "ref.BookingId = x.BookingId",
    includeDeadBookings: true,
    keyPrefix: "refund",
    refIdExpr: "ref.Id",
    referenceNoExpr: "ref.RefundNo",
    itemLabelExpr: "ref.Status",
    customerScreen: "CustomerPayments",
    portalTarget: "payments",
    refType: "crm_booking",
    dateColumns: {
      RefundDueDate: { label: "refund due date", expr: "ref.RefundDueDate" },
      RequestedAt: { label: "requested date", expr: "ref.RequestedAt" },
      BookingDate: { label: "booking date", expr: "x.BookingDate" },
    },
    fields: [...COMMON_FIELDS, "ReferenceNo", "ItemLabel"],
  },
};

const VALID_RULE_OPS = new Set([
  "eq", "neq", "in", "notIn", "isNull", "isNotNull", "gt", "lt", "gte", "lte", "isTrue", "isFalse",
]);

let cachedColumnsByTable = null;
let cachedColumnsAt = 0;
async function getEntityColumns(pool) {
  if (cachedColumnsByTable && Date.now() - cachedColumnsAt < 5 * 60 * 1000) return cachedColumnsByTable;
  const tables = [...new Set(Object.values(ENTITY_CATALOG).map((e) => e.table))];
  const map = {};
  try {
    const r = await pool.request().input("tables", sql.NVarChar(sql.MAX), JSON.stringify(tables)).query(`
      SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME IN (SELECT value FROM OPENJSON(@tables))
      ORDER BY TABLE_NAME, ORDINAL_POSITION`);
    for (const row of r.recordset) {
      if (!map[row.TABLE_NAME]) map[row.TABLE_NAME] = [];
      map[row.TABLE_NAME].push({ name: row.COLUMN_NAME, type: row.DATA_TYPE });
    }
    if (Object.keys(map).length) {
      cachedColumnsByTable = map;
      cachedColumnsAt = Date.now();
    }
  } catch (e) {
    logger.warn({ event: "CRM_REMINDER_SCHEMA_INSPECT_FAILED", err: e.message }, "Could not inspect CRM columns");
  }
  return map;
}

// Live bookings query — optionally permits dead/cancelled bookings for refund & cancellation workflows,
// and joins CRM-connected contacts (salesperson, team lead, channel partner, legal executive).
const bookingsSql = (rule, { includeDeadBookings = false } = {}) => `
  SELECT b.Id AS BookingId, b.BookingNo, b.BookingDate, b.ConfirmDeadline, b.ReadyForApprovalAt, b.FreezeExpiresAt,
         b.Status AS BookingStatus, b.ProjectId, b.ProjectName, b.UnitNo, b.AssignedTo,
         a.ApplicantName, a.Mobile, a.Email, a.ChannelPartnerId,
         cp.Name AS ChannelPartnerName, cp.Mobile AS ChannelPartnerMobile, cp.Email AS ChannelPartnerEmail,
         ld.AssignedTeamLeadId AS TeamLeadId,
         COALESCE(
           (SELECT TOP 1 g.LegalExecutiveId FROM dbo.CrmAgreement g WHERE g.BookingId = b.Id AND g.LegalExecutiveId IS NOT NULL ORDER BY g.Id DESC),
           (SELECT TOP 1 sd.LegalExecutiveId FROM dbo.CrmSalesDeed sd WHERE sd.BookingId = b.Id AND sd.LegalExecutiveId IS NOT NULL ORDER BY sd.Id DESC)
         ) AS LegalExecutiveId
  FROM dbo.CrmBooking b
  JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.SaChannelPartner cp ON cp.Id = a.ChannelPartnerId
  LEFT JOIN dbo.SaLead ld ON ld.Id = a.LeadId
  WHERE ${includeDeadBookings ? "1 = 1" : `b.IsActive = 1 AND b.Status NOT IN ${DEAD_BOOKING_SQL}`}${rule.ProjectId ? " AND b.ProjectId = @pid" : ""}`;

const commonFacts = (b) => ({ CustomerName: b.ApplicantName, BookingNo: b.BookingNo, Project: b.ProjectName, Unit: b.UnitNo });
const contactOf = (b) => ({
  mobile: b.Mobile || null,
  email: b.Email || null,
  ownerId: b.AssignedTo || null,
  legalExecutiveId: b.LegalExecutiveId || null,
  ticketAssigneeId: b.TicketAssignedTo || null,
  teamLeadId: b.TeamLeadId || null,
  channelPartner: (b.ChannelPartnerEmail || b.ChannelPartnerMobile)
    ? { id: b.ChannelPartnerId, name: b.ChannelPartnerName || "Channel Partner", email: b.ChannelPartnerEmail || null, mobile: b.ChannelPartnerMobile || null }
    : null,
});

function connectedRolesOf(rule) {
  let list = [];
  if (Array.isArray(rule?.ConnectedRoles)) list = rule.ConnectedRoles;
  else if (rule?.ConnectedRolesJson) list = parseJsonSafe(rule.ConnectedRolesJson, []);
  const set = new Set((Array.isArray(list) ? list : []).map(String));
  if (rule?.NotifyBookingOwner) set.add("BookingOwner");
  return [...set];
}

function buildRulePredicates(rules, alias, allowedCols, rq, prefix) {
  if (!Array.isArray(rules) || !rules.length) return [];
  const clauses = [];
  let idx = 0;
  for (const r of rules) {
    if (!r || !r.field || !VALID_RULE_OPS.has(r.op)) continue;
    const colName = String(r.field).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(colName)) continue;
    if (allowedCols && allowedCols.length && !allowedCols.some((c) => c.name === colName)) {
      throw Object.assign(new Error(`Column "${colName}" does not exist on this CRM entity.`), { status: 400 });
    }
    const expr = `${alias}.[${colName}]`;
    const pName = `${prefix}_${idx++}`;
    switch (r.op) {
      case "isNull":
        clauses.push(`${expr} IS NULL`);
        break;
      case "isNotNull":
        clauses.push(`${expr} IS NOT NULL`);
        break;
      case "isTrue":
        clauses.push(`ISNULL(${expr}, 0) = 1`);
        break;
      case "isFalse":
        clauses.push(`ISNULL(${expr}, 0) = 0`);
        break;
      case "eq":
        rq.input(pName, String(r.value ?? ""));
        clauses.push(`${expr} = @${pName}`);
        break;
      case "neq":
        rq.input(pName, String(r.value ?? ""));
        clauses.push(`(${expr} IS NULL OR ${expr} <> @${pName})`);
        break;
      case "gt":
        rq.input(pName, Number.isFinite(Number(r.value)) && r.value !== "" ? Number(r.value) : String(r.value ?? ""));
        clauses.push(`${expr} > @${pName}`);
        break;
      case "lt":
        rq.input(pName, Number.isFinite(Number(r.value)) && r.value !== "" ? Number(r.value) : String(r.value ?? ""));
        clauses.push(`${expr} < @${pName}`);
        break;
      case "gte":
        rq.input(pName, Number.isFinite(Number(r.value)) && r.value !== "" ? Number(r.value) : String(r.value ?? ""));
        clauses.push(`${expr} >= @${pName}`);
        break;
      case "lte":
        rq.input(pName, Number.isFinite(Number(r.value)) && r.value !== "" ? Number(r.value) : String(r.value ?? ""));
        clauses.push(`${expr} <= @${pName}`);
        break;
      case "in":
      case "notIn": {
        const list = Array.isArray(r.value) ? r.value.map((v) => String(v).trim()).filter(Boolean)
          : String(r.value ?? "").split(",").map((v) => v.trim()).filter(Boolean);
        if (!list.length) break;
        const pNames = list.map((val, j) => {
          const pn = `${pName}_${j}`;
          rq.input(pn, val);
          return `@${pn}`;
        });
        clauses.push(r.op === "in" ? `${expr} IN (${pNames.join(", ")})` : `(${expr} IS NULL OR ${expr} NOT IN (${pNames.join(", ")}))`);
        break;
      }
      default:
        break;
    }
  }
  return clauses;
}

// A booking's milestones that still need money, by the one rule the portal and staff screens use. Cached per run.
async function stillToPay(pool, ctx, bookingId) {
  if (!ctx.stages.has(bookingId)) {
    const { milestones } = await getMilestoneMoneyStages(pool, bookingId);
    ctx.stages.set(bookingId, new Map(milestones.map((m) => [m.Id, { ...m, ...milestoneDue(m) }])));
  }
  return ctx.stages.get(bookingId);
}

// Milestones not yet paid in the table (a cheap first cut); stillToPay then decides by the money stages.
async function unpaidMilestones(pool, rule, { scope = "all", extraPredicates = null } = {}) {
  const rq = pool.request().input("pid", sql.Int, rule.ProjectId || null);
  let scopeSql = "";
  if (scope === "first") {
    scopeSql = `AND m.ExtraChargeId IS NULL AND m.ParkingAllotmentId IS NULL
      AND m.MilestoneNo = (SELECT MIN(f.MilestoneNo) FROM dbo.CrmPaymentMilestone f
                           WHERE f.BookingId = x.BookingId AND f.ExtraChargeId IS NULL AND f.ParkingAllotmentId IS NULL)`;
  } else if (scope === "demand") {
    scopeSql = `AND (m.DemandRaisedOn IS NOT NULL OR m.DemandRaisedAt IS NOT NULL)`;
  } else if (scope === "extra") {
    scopeSql = `AND (m.ExtraChargeId IS NOT NULL OR m.ParkingAllotmentId IS NOT NULL)`;
  }
  const cols = extraPredicates?.length ? await getEntityColumns(pool) : null;
  const dynClauses = extraPredicates?.length ? buildRulePredicates(extraPredicates, "m", cols?.CrmPaymentMilestone, rq, "pm") : [];
  const r = await rq.query(`
    SELECT x.*, m.Id AS MilestoneId, m.MilestoneNo, m.MilestoneName, m.DueDate,
           COALESCE(m.DemandRaisedOn, CAST(m.DemandRaisedAt AS DATE)) AS DemandDate
    FROM (${bookingsSql(rule)}) x
    JOIN dbo.CrmPaymentMilestone m ON m.BookingId = x.BookingId
    WHERE m.Status NOT IN (N'${CrmStatus.PAID}', N'Waived') AND m.AmountDue > ISNULL(m.AmountPaid, 0)
      ${scopeSql}
      ${dynClauses.length ? `AND ${dynClauses.join(" AND ")}` : ""}`);
  return r.recordset;
}

async function milestoneRows(pool, rule, ctx, scopeOrFirst, extraPredicates) {
  const scope = scopeOrFirst === true ? "first" : scopeOrFirst === false ? "all" : (scopeOrFirst || "all");
  const out = [];
  for (const m of await unpaidMilestones(pool, rule, { scope, extraPredicates })) {
    const st = (await stillToPay(pool, ctx, m.BookingId)).get(m.MilestoneId);
    if (!st || st.Covered || st.Verifying || !(st.ToPay > 0)) continue;
    out.push({
      bookingId: m.BookingId, key: `milestone:${m.MilestoneId}`, refId: m.MilestoneId, toPay: st.ToPay,
      starts: { BookingDate: m.BookingDate, DueDate: m.DueDate, DemandDate: m.DemandDate },
      contact: contactOf(m),
      facts: { ...commonFacts(m), Milestone: m.MilestoneName, Amount: inr(st.ToPay), DueDate: m.DueDate ? day(m.DueDate) : "scheduled date" },
    });
  }
  return out;
}

// One reminder per booking for its payment milestones: those already due under the rule (start + offset reached) go
// in one message — their names, the total still to pay, the oldest due date — numbered from the oldest one.
function oneReminderPerBooking(rows, rule, today) {
  const byBooking = new Map();
  for (const r of rows) {
    if (!r.starts[rule.StartFrom]) continue;
    byBooking.set(r.bookingId, [...(byBooking.get(r.bookingId) || []), r]);
  }
  const sameStartOffsets = Array.isArray(rule._activeRoutines)
    ? rule._activeRoutines.filter((rt) => (rt.StartFrom || rule.StartFrom) === rule.StartFrom).map((rt) => Number(rt.OffsetDays ?? 0))
    : [];
  const effOffset = sameStartOffsets.length ? Math.min(...sameStartOffsets) : Number(rule.OffsetDays ?? 0);
  const out = [];
  for (const [bookingId, list] of byBooking) {
    list.sort((a, b) => toDay(a.starts[rule.StartFrom]) - toDay(b.starts[rule.StartFrom]) || a.refId - b.refId);
    const due = list.filter((r) => daysBetween(r.starts[rule.StartFrom], today) - effOffset >= 0);
    const group = due.length ? due : [list[0]];
    const first = group[0];
    const names = group.map((r) => r.facts.Milestone);
    out.push({
      bookingId, key: `milestones:${bookingId}:${first.refId}`, refId: first.refId, starts: first.starts, contact: first.contact,
      facts: {
        ...first.facts,
        Milestone: names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(", "),
        Amount: inr(group.reduce((n, r) => n + Number(r.toPay || 0), 0)),
        MilestoneCount: group.length,
      },
    });
  }
  return out;
}

// Dynamic evaluator for any declarative ConditionConfigJson row in dbo.CrmReminderSituation.
function compileConditionEvaluator(situationKey, cfg) {
  const entity = ENTITY_CATALOG[cfg.entity];
  if (!entity) return null;

  if (cfg.matchMode === "payment_coverage") {
    return async (pool, rule, ctx) => {
      const rows = await milestoneRows(pool, rule, ctx, cfg.milestoneScope || "all", cfg.rules);
      return cfg.groupBy === "booking" ? oneReminderPerBooking(rows, rule, ctx.today) : rows;
    };
  }

  return async (pool, rule, ctx) => {
    const rq = pool.request().input("pid", sql.Int, rule.ProjectId || null);
    const colsByTable = await getEntityColumns(pool);
    const allowedCols = colsByTable?.[entity.table] || null;

    if (cfg.matchMode === "missing_or_match") {
      const statusFilter = Array.isArray(cfg.bookingStatusIn) && cfg.bookingStatusIn.length
        ? ` AND x.BookingStatus IN (${cfg.bookingStatusIn.map((s, i) => { rq.input(`bs_${i}`, String(s)); return `@bs_${i}`; }).join(", ")})`
        : "";
      const doneClauses = buildRulePredicates(cfg.completedRules || [], entity.alias, allowedCols, rq, "done");
      const notCompletedSql = entity.isRootBooking
        ? "1 = 1"
        : `NOT EXISTS (SELECT 1 FROM dbo.${entity.table} ${entity.alias} WHERE ${entity.joinExpr}${doneClauses.length ? ` AND ${doneClauses.join(" AND ")}` : ""})`;
      const extraClauses = buildRulePredicates(cfg.rules || [], "x", colsByTable?.CrmBooking, rq, "req");
      const dateSelect = Object.entries(entity.dateColumns)
        .filter(([, dc]) => dc.expr.startsWith("x."))
        .map(([k, dc]) => `${dc.expr} AS [_d_${k}]`)
        .join(", ");
      const r = await rq.query(`
        SELECT x.*${dateSelect ? `, ${dateSelect}` : ""}
        FROM (${bookingsSql(rule, { includeDeadBookings: entity.includeDeadBookings })}) x
        WHERE ${notCompletedSql}${statusFilter}${extraClauses.length ? ` AND ${extraClauses.join(" AND ")}` : ""}`);
      return r.recordset.map((row) => {
        const starts = { BookingDate: row.BookingDate };
        for (const k of Object.keys(entity.dateColumns)) {
          if (row[`_d_${k}`] !== undefined) starts[k] = row[`_d_${k}`];
        }
        return {
          bookingId: row.BookingId,
          key: `booking:${row.BookingId}:${situationKey}`,
          refId: row.BookingId,
          starts,
          contact: contactOf(row),
          facts: { ...commonFacts(row), ReferenceNo: row.BookingNo, ItemLabel: row.BookingStatus },
        };
      });
    }

    // matchMode === "matching_records"
    const recClauses = buildRulePredicates(cfg.rules || [], entity.alias, allowedCols, rq, "rec");
    const statusFilter = Array.isArray(cfg.bookingStatusIn) && cfg.bookingStatusIn.length
      ? ` AND ${entity.isRootBooking ? "b.Status" : "x.BookingStatus"} IN (${cfg.bookingStatusIn.map((s, i) => { rq.input(`bs_${i}`, String(s)); return `@bs_${i}`; }).join(", ")})`
      : "";
    const latestFilter = cfg.latestOnly && entity.latestOrderExpr
      ? ` AND ${entity.alias}.Id = (SELECT TOP 1 ${entity.alias}2.Id FROM dbo.${entity.table} ${entity.alias}2 WHERE ${entity.alias}2.BookingId = x.BookingId ORDER BY ${entity.latestOrderExpr.replace(new RegExp(`\\b${entity.alias}\\.`, "g"), `${entity.alias}2.`)})`
      : "";
    const dateSelect = Object.entries(entity.dateColumns)
      .map(([k, dc]) => `${dc.expr} AS [_d_${k}]`)
      .join(", ");
    const finalSql = entity.isRootBooking
      ? `SELECT b.Id AS BookingId, b.BookingNo, b.BookingDate, b.ProjectId, b.ProjectName, b.UnitNo, b.AssignedTo,
                b.Status AS BookingStatus, a.ApplicantName, a.Mobile, a.Email, a.ChannelPartnerId,
                cp.Name AS ChannelPartnerName, cp.Mobile AS ChannelPartnerMobile, cp.Email AS ChannelPartnerEmail,
                ld.AssignedTeamLeadId AS TeamLeadId,
                COALESCE(
                  (SELECT TOP 1 g.LegalExecutiveId FROM dbo.CrmAgreement g WHERE g.BookingId = b.Id AND g.LegalExecutiveId IS NOT NULL ORDER BY g.Id DESC),
                  (SELECT TOP 1 sd.LegalExecutiveId FROM dbo.CrmSalesDeed sd WHERE sd.BookingId = b.Id AND sd.LegalExecutiveId IS NOT NULL ORDER BY sd.Id DESC)
                ) AS LegalExecutiveId,
                b.Id AS _RefId, ${entity.referenceNoExpr} AS _RefNo, ${entity.itemLabelExpr} AS _ItemLabel,
                ${entity.ownerExpr || "b.AssignedTo"} AS _OwnerId${dateSelect ? `, ${dateSelect}` : ""}
         FROM dbo.CrmBooking b
         JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
         LEFT JOIN dbo.SaChannelPartner cp ON cp.Id = a.ChannelPartnerId
         LEFT JOIN dbo.SaLead ld ON ld.Id = a.LeadId
         WHERE ${entity.includeDeadBookings ? "1 = 1" : `b.IsActive = 1 AND b.Status NOT IN ${DEAD_BOOKING_SQL}`}${rule.ProjectId ? " AND b.ProjectId = @pid" : ""}${statusFilter}${recClauses.length ? ` AND ${recClauses.join(" AND ")}` : ""}`
      : `SELECT x.*, ${entity.refIdExpr} AS _RefId, ${entity.referenceNoExpr || "NULL"} AS _RefNo, ${entity.itemLabelExpr || "NULL"} AS _ItemLabel,
                ${cfg.contactOwnerField === "entity" && entity.ownerExpr ? entity.ownerExpr : "x.AssignedTo"} AS _OwnerId${dateSelect ? `, ${dateSelect}` : ""}
         FROM (${bookingsSql(rule, { includeDeadBookings: entity.includeDeadBookings })}) x
         JOIN dbo.${entity.table} ${entity.alias} ON ${entity.joinExpr}
         WHERE 1 = 1${statusFilter}${latestFilter}${recClauses.length ? ` AND ${recClauses.join(" AND ")}` : ""}`;

    const r = await rq.query(finalSql);
    const items = r.recordset.map((row) => {
      const starts = {};
      for (const k of Object.keys(entity.dateColumns)) starts[k] = row[`_d_${k}`];
      const baseContact = contactOf(row);
      if (entity.key === "serviceTicket" && row._OwnerId) baseContact.ticketAssigneeId = row._OwnerId;
      return {
        bookingId: row.BookingId,
        key: `${entity.keyPrefix}:${row._RefId}`,
        refId: row._RefId,
        starts,
        contact: { ...baseContact, ownerId: row._OwnerId || baseContact.ownerId || null },
        facts: { ...commonFacts(row), ReferenceNo: row._RefNo || row.BookingNo, ItemLabel: row._ItemLabel || entity.label },
      };
    });

    if (cfg.groupBy !== "booking") return items;
    const byBooking = new Map();
    for (const item of items) {
      if (!item.starts[rule.StartFrom]) continue;
      byBooking.set(item.bookingId, [...(byBooking.get(item.bookingId) || []), item]);
    }
    const grouped = [];
    for (const [, list] of byBooking) {
      list.sort((a, b) => toDay(a.starts[rule.StartFrom]) - toDay(b.starts[rule.StartFrom]) || a.refId - b.refId);
      const pick = list[0];
      grouped.push({ ...pick, key: `${entity.keyPrefix}:b:${pick.bookingId}:${situationKey}` });
    }
    return grouped;
  };
}

// Fallback baseline definitions only used if CrmReminderSituation table does not exist yet (pre-migration 702).
const SITUATIONS = {
  bookingPayment: {
    label: "Booking payment not received",
    category: "Payments & Billing",
    description: "The booking's first payment milestone still has a balance due. Stops automatically once covered or verified.",
    starts: ["BookingDate"],
    fields: [...COMMON_FIELDS, "Milestone", "Amount", "DueDate"],
    customerScreen: "CustomerPayments", portalTarget: "payments",
    notifyType: "crm_reminder_booking_payment", refType: "crm_payment",
    pending: (pool, rule, ctx) => milestoneRows(pool, rule, ctx, "first"),
  },
  instalmentDue: {
    label: "Payment milestone due or overdue",
    category: "Payments & Billing",
    description: "All unpaid payment milestones grouped into one reminder per booking, counted from the oldest due date or demand date.",
    starts: ["DueDate", "DemandDate"],
    fields: [...COMMON_FIELDS, "Milestone", "Amount", "DueDate", "MilestoneCount"],
    customerScreen: "CustomerPayments", portalTarget: "payments",
    notifyType: "sla_payment_overdue", refType: "crm_payment",
    pending: async (pool, rule, ctx) => oneReminderPerBooking(await milestoneRows(pool, rule, ctx, "all"), rule, ctx.today),
  },
  agreementPending: {
    label: "Agreement not signed",
    category: "Legal & Agreements",
    description: "The booking has no executed or registered agreement yet. Stops automatically once executed or registered.",
    starts: ["BookingDate"],
    fields: [...COMMON_FIELDS],
    customerScreen: "CustomerDocuments", portalTarget: "documents",
    notifyType: "crm_reminder_agreement", refType: "crm_booking",
    pending: compileConditionEvaluator("agreementPending", {
      entity: "agreement",
      matchMode: "missing_or_match",
      completedRules: [{ field: "Status", op: "in", value: [CrmStatus.EXECUTED, CrmStatus.REGISTERED] }],
    }),
  },
};

const parseJsonSafe = (raw, fallback = null) => {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
};

/**
 * Loads all active (or all when includeInactive=true) reminder conditions from dbo.CrmReminderSituation.
 * Any row carrying a valid ConditionConfigJson runs dynamically through compileConditionEvaluator — zero code edits needed.
 */
async function loadSituations(pool, { includeInactive = false } = {}) {
  let rows = null;
  try {
    const r = await pool.request().query(`
      IF OBJECT_ID('dbo.CrmReminderSituation') IS NOT NULL
        SELECT * FROM dbo.CrmReminderSituation
        ${includeInactive ? "" : "WHERE IsActive = 1"}
        ORDER BY SortOrder, Label`);
    rows = r.recordset || null;
  } catch (e) { logger.warn({ event: "CRM_REMINDER_SITUATIONS_READ_FAILED", err: e.message }, "Reminder situations read from fallback"); }
  if (!rows) return Object.fromEntries(Object.entries(SITUATIONS).map(([key, x]) => [key, { key, ...x }]));

  const out = {};
  for (const x of rows) {
    const cfg = parseJsonSafe(x.ConditionConfigJson);
    const code = SITUATIONS[x.Situation];
    const pending = cfg ? compileConditionEvaluator(x.Situation, cfg) : code?.pending;
    if (!pending) continue;
    const starts = parseJsonSafe(x.StartsJson);
    const fields = parseJsonSafe(x.FieldsJson);
    if (!Array.isArray(starts) || !Array.isArray(fields)) continue;
    const entity = cfg?.entity ? ENTITY_CATALOG[cfg.entity] : null;
    const startLabels = {};
    for (const sk of starts) {
      startLabels[sk] = cfg?.dateAnchors?.[sk] || entity?.dateColumns?.[sk]?.label || sk;
    }
    out[x.Situation] = {
      key: x.Situation,
      label: x.Label,
      category: x.Category || code?.category || "General",
      description: x.Description,
      starts,
      startLabels,
      fields,
      customerScreen: x.CustomerScreen || entity?.customerScreen || code?.customerScreen || "CustomerDocuments",
      portalTarget: x.PortalTarget || entity?.portalTarget || code?.portalTarget || "documents",
      notifyType: x.NotifyType || code?.notifyType || `crm_reminder_${x.Situation}`,
      refType: x.RefType || entity?.refType || code?.refType || "crm_booking",
      conditionConfig: cfg || null,
      defaultTemplates: parseJsonSafe(x.DefaultTemplatesJson, {}),
      sampleFacts: parseJsonSafe(x.SampleFactsJson, {}),
      sortOrder: x.SortOrder ?? 0,
      isActive: x.IsActive !== false && x.IsActive !== 0,
      isSystem: !!x.IsSystem,
      pending,
    };
  }
  return out;
}

const DEFAULT_CONFIG = {
  channels: { Staff: ["Bell", "Email", "SMS", "WhatsApp"], Customer: ["App", "Portal", "SMS", "WhatsApp", "Email"] },
  channelMeta: {
    Bell: { label: "Staff Bell & Push", audience: "Staff", supportsTitle: true },
    App: { label: "Customer App", audience: "Customer", supportsTitle: true },
    Portal: { label: "Customer Portal", audience: "Customer", supportsTitle: true },
    SMS: { label: "SMS", audience: "Customer", supportsTitle: false, route: "/admin/communicator/sms-setup" },
    WhatsApp: { label: "WhatsApp", audience: "Customer", supportsTitle: false, route: "/admin/communicator/whatsapp-setup" },
    Email: { label: "E-mail", audience: "Customer", supportsTitle: true, route: "/admin/communicator/email-setup" },
  },
  connectedContacts: [
    { key: "BookingOwner", label: "Assigned Salesperson", description: "Salesperson assigned on the booking" },
    { key: "LegalExecutive", label: "Legal Executive", description: "Legal executive assigned on agreement or sale deed" },
    { key: "TicketAssignee", label: "Service Ticket Assignee", description: "User assigned to handle the customer service ticket" },
    { key: "TeamLead", label: "Sales Team Lead", description: "Team lead linked from the originating lead" },
    { key: "ChannelPartner", label: "Channel Partner", description: "Channel partner or broker linked to the application" },
  ],
  stages: ["Remind", "Escalate"],
  limits: { offset: 3650, repeat: 365, max: 100, escalate: 3650 },
  statusMeta: {
    Sent: { label: "Sent", tone: "done" },
    NotSent: { label: "Not sent", tone: "draft" },
    Failed: { label: "Failed", tone: "stopped" },
    Pending: { label: "Sending", tone: "waiting" },
  },
  sampleFacts: {
    CustomerName: "Rajesh Sharma", BookingNo: "BKG-2026-0042", Project: "Sunrise Residency",
    Unit: "A-402", StartDate: "01 Dec 2026", DaysSinceStart: 7, ReminderNo: 1,
    Milestone: "Booking Amount", Amount: "₹2,50,000", DueDate: "10 Dec 2026",
    MilestoneCount: 2, ReferenceNo: "REF-2026-01", ItemLabel: "Scheduled Activity",
  },
};

async function loadSystemConfig(pool = getPool()) {
  const cfg = { ...DEFAULT_CONFIG };
  try {
    const r = await pool.request().query("IF OBJECT_ID('dbo.CrmReminderConfig') IS NOT NULL SELECT ConfigKey, ConfigJson FROM dbo.CrmReminderConfig");
    for (const row of r.recordset || []) {
      const parsed = parseJsonSafe(row.ConfigJson);
      if (parsed && cfg[row.ConfigKey] !== undefined) cfg[row.ConfigKey] = parsed;
    }
  } catch (e) {
    logger.warn({ event: "CRM_REMINDER_CONFIG_READ_FAILED", err: e.message }, "Reminder config read from fallback");
  }
  return cfg;
}

async function entityCatalogList(pool = getPool()) {
  const colsByTable = await getEntityColumns(pool);
  return Object.values(ENTITY_CATALOG).map((e) => ({
    key: e.key,
    label: e.label,
    table: e.table,
    supportsPaymentCoverage: !!e.supportsPaymentCoverage,
    customerScreen: e.customerScreen,
    portalTarget: e.portalTarget,
    refType: e.refType,
    fields: e.fields,
    dateColumns: Object.entries(e.dateColumns).map(([k, v]) => ({ key: k, label: v.label })),
    columns: (colsByTable?.[e.table] || []).map((c) => ({ name: c.name, type: c.type })),
  }));
}

// ── Wording ──────────────────────────────────────────────────────────────────────────────────────────────────────
const FIELD = /\{(\w+)\}/g;
const render = (text, facts) => String(text || "").replace(FIELD, (all, k) => (facts[k] != null && facts[k] !== "" ? String(facts[k]) : all));
const templateParams = (text, facts) => [...String(text || "").matchAll(FIELD)].map((m) => facts[m[1]] ?? "");

// ── Business time ────────────────────────────────────────────────────────────────────────────────────────────────
// Dates as calendar days in the business's time zone, so "7 days after" never shifts by the time of the run.
const zoneParts = (d) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).formatToParts(new Date(d)).map((p) => [p.type, p.value]));
const toDay = (d) => { const p = zoneParts(d); return Date.parse(`${p.year}-${p.month}-${p.day}T00:00:00Z`); };
const daysBetween = (from, to) => Math.round((toDay(to) - toDay(from)) / 86400000);
/** Today (or d) as the business calendar date, YYYY-MM-DD. */
const businessDate = (d = new Date()) => { const p = zoneParts(d); return `${p.year}-${p.month}-${p.day}`; };
const minuteOfDay = (d) => { const p = zoneParts(d); return Number(p.hour) * 60 + Number(p.minute); };
/** The business zone's offset from UTC in minutes (to group log times into business days in SQL). */
function businessOffsetMinutes(d = new Date()) {
  const p = zoneParts(d);
  const wall = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  return Math.round((wall - Math.floor(new Date(d).getTime() / 60000) * 60000) / 60000);
}

// A rule's send hours (TIME columns, business time). NULL on a side = open on that side; From later than Until wraps
// past midnight.
const timeMinutes = (t) => {
  if (t == null || t === "") return null;
  if (t instanceof Date) return t.getUTCHours() * 60 + t.getUTCMinutes(); // mssql reads TIME as a 1970-01-01 UTC Date
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const hhmm = (min) => (min == null ? null : `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`);
function withinHours(rule, now) {
  const from = timeMinutes(rule.SendFromTime), until = timeMinutes(rule.SendUntilTime), m = minuteOfDay(now);
  if (from == null && until == null) return true;
  if (from == null) return m < until;
  if (until == null) return m >= from;
  return from <= until ? m >= from && m < until : m >= from || m < until;
}

// ── Who and how ──────────────────────────────────────────────────────────────────────────────────────────────────
async function resolveUsersByIds(pool, ids, ctx) {
  const missing = ids.filter((id) => Number.isInteger(id) && !ctx.usersById?.has(id));
  if (missing.length) {
    const hasWa = ctx.hasWa ?? (ctx.hasWa = await usersHaveWhatsApp(pool).catch(() => false));
    const r = await pool.request().input("ids", sql.NVarChar(sql.MAX), JSON.stringify(missing)).query(`
      SELECT id, name, email${hasWa ? ", WhatsAppNo" : ""}
      FROM dbo.users WHERE ISNULL(discontinue, 0) = 0 AND id IN (SELECT CAST(value AS INT) FROM OPENJSON(@ids))`);
    for (const u of r.recordset) {
      ctx.usersById.set(u.id, { id: u.id, name: u.name, email: u.email || null, mobile: u.WhatsAppNo || null });
    }
  }
  return ids.map((id) => ctx.usersById.get(id)).filter(Boolean);
}

// The CRM staff a rule notifies at a stage: active users of its chosen roles, its chosen users,
// plus (at Remind stage) any selected record-connected CRM internal roles (BookingOwner, LegalExecutive, TicketAssignee, TeamLead).
async function staffFor(pool, rule, recipients, stage, contact, ctx) {
  const cacheKey = `${rule.Id ?? "new"}:${stage}`;
  if (!ctx.staff.has(cacheKey)) {
    const list = recipients.filter((x) => x.Stage === stage);
    const roles = list.filter((x) => x.RoleId != null).map((x) => x.RoleId);
    const users = list.filter((x) => x.UserId != null).map((x) => x.UserId);
    let ids = [];
    if (list.length) {
      const hasWa = ctx.hasWa ?? (ctx.hasWa = await usersHaveWhatsApp(pool).catch(() => false));
      const r = await pool.request().input("roles", sql.NVarChar(sql.MAX), JSON.stringify(roles)).input("users", sql.NVarChar(sql.MAX), JSON.stringify(users)).query(`
        SELECT DISTINCT u.id, u.name, u.email${hasWa ? ", u.WhatsAppNo" : ""} FROM dbo.users u
        WHERE ISNULL(u.discontinue, 0) = 0
          AND (u.RoleId IN (SELECT CAST(value AS INT) FROM OPENJSON(@roles)) OR u.id IN (SELECT CAST(value AS INT) FROM OPENJSON(@users)))`);
      for (const u of r.recordset) {
        ctx.usersById.set(u.id, { id: u.id, name: u.name, email: u.email || null, mobile: u.WhatsAppNo || null });
      }
      ids = r.recordset.map((x) => x.id);
    }
    ctx.staff.set(cacheKey, ids);
  }
  const idSet = new Set(ctx.staff.get(cacheKey));
  if (stage !== "Escalate") {
    const conn = connectedRolesOf(rule);
    if (conn.includes("BookingOwner") && contact?.ownerId) idSet.add(contact.ownerId);
    if (conn.includes("LegalExecutive") && contact?.legalExecutiveId) idSet.add(contact.legalExecutiveId);
    if (conn.includes("TicketAssignee") && contact?.ticketAssigneeId) idSet.add(contact.ticketAssigneeId);
    if (conn.includes("TeamLead") && contact?.teamLeadId) idSet.add(contact.teamLeadId);
  }
  return resolveUsersByIds(pool, [...idSet], ctx);
}

// Every send a record needs at one stage: per staff member for Staff channels (Bell, Email, SMS, WhatsApp),
// per Channel Partner when selected, and one per enabled Customer channel.
async function sendsFor(pool, rule, recipients, channels, row, occurrence, stage, facts, ctx) {
  const out = [];
  const conn = stage !== "Escalate" ? connectedRolesOf(rule) : [];
  for (const ch of channels) {
    const base = {
      bookingId: row.bookingId, key: row.key, occurrence, stage, audience: ch.Audience, channel: ch.Channel,
      title: render(ch.Title, facts) || null, body: render(ch.Body, facts), facts, template: ch,
    };
    if (ch.Audience === "Staff") {
      for (const u of await staffFor(pool, rule, recipients, stage, row.contact, ctx)) {
        out.push({ ...base, recipient: `user:${u.id}`, targetEmail: u.email, targetMobile: u.mobile });
      }
      if (conn.includes("ChannelPartner") && row.contact?.channelPartner && ["Email", "SMS", "WhatsApp"].includes(ch.Channel)) {
        const cp = row.contact.channelPartner;
        out.push({ ...base, recipient: `cp:${cp.id}`, targetEmail: cp.email, targetMobile: cp.mobile });
      }
    } else if (stage !== "Escalate") {
      const to = ch.Channel === "Email" ? row.contact.email : ["SMS", "WhatsApp"].includes(ch.Channel) ? row.contact.mobile : null;
      out.push({ ...base, recipient: to || `booking:${row.bookingId}` });
    }
  }
  return out;
}

// ── Sending ──────────────────────────────────────────────────────────────────────────────────────────────────────
// Claims the log row first: if this exact send is already logged (an earlier run, or a run at the same moment), it is
// not sent again.
async function claim(pool, ruleId, e) {
  try {
    const r = await pool.request()
      .input("rule", sql.Int, ruleId).input("bid", sql.Int, e.bookingId).input("key", sql.NVarChar(60), e.key)
      .input("occ", sql.Int, e.occurrence).input("stage", sql.NVarChar(10), e.stage).input("aud", sql.NVarChar(10), e.audience)
      .input("ch", sql.NVarChar(20), e.channel).input("to", sql.NVarChar(200), String(e.recipient).slice(0, 200))
      .input("title", sql.NVarChar(200), e.title ? String(e.title).slice(0, 200) : null).input("body", sql.NVarChar(1000), String(e.body || "").slice(0, 1000))
      .query(`INSERT INTO dbo.CrmReminderLog (RuleId, BookingId, EntityKey, Occurrence, Stage, Audience, Channel, Recipient, Title, Body, Status)
              OUTPUT INSERTED.Id VALUES (@rule, @bid, @key, @occ, @stage, @aud, @ch, @to, @title, @body, N'Pending')`);
    return r.recordset[0].Id;
  } catch (err) {
    if (/UNIQUE|duplicate/i.test(err.message)) return null;
    throw err;
  }
}
async function settle(pool, logId, result, again = false) {
  await pool.request().input("id", sql.BigInt, logId).input("st", sql.NVarChar(10), result.status)
    .input("d", sql.NVarChar(300), result.detail ? String(result.detail).slice(0, 300) : null)
    .query(`UPDATE dbo.CrmReminderLog SET Status = @st, Detail = @d${again ? ", Attempts = Attempts + 1" : ""} WHERE Id = @id`);
}

// Sends one reminder through its channel; returns { status: Sent | NotSent | Failed, detail }. Used by the run and by
// "Send again" (from the log row: the wording and where it went are stored there).
async function sendOne(pool, rule, sit, e) {
  const subject = e.title || rule.Name;
  if (e.audience === "Staff") {
    const rec = String(e.recipient || "");
    if (e.channel === "Bell") {
      const userId = Number(rec.split(":")[1]);
      if (!Number.isInteger(userId)) return { status: "NotSent", detail: "Invalid staff recipient" };
      await emitNotification(pool, userId, sit.notifyType, subject, String(e.body || "").slice(0, 500), e.bookingId, sit.refType, SLA_PUSH);
      return { status: "Sent" };
    }
    let toEmail = e.targetEmail || null;
    let toMobile = e.targetMobile || null;
    if (!toEmail && !toMobile && rec.startsWith("user:")) {
      const uid = Number(rec.slice(5));
      if (Number.isInteger(uid)) {
        const hasWa = await usersHaveWhatsApp(pool).catch(() => false);
        const u = (await pool.request().input("uid", sql.Int, uid).query(`SELECT email${hasWa ? ", WhatsAppNo" : ""} FROM dbo.users WHERE id = @uid`)).recordset[0];
        toEmail = u?.email || null;
        toMobile = u?.WhatsAppNo || null;
      }
    } else if (!toEmail && !toMobile && rec.startsWith("cp:")) {
      const cpid = Number(rec.slice(3));
      if (Number.isInteger(cpid)) {
        const cp = (await pool.request().input("id", sql.Int, cpid).query("SELECT Email, Mobile FROM dbo.SaChannelPartner WHERE Id = @id")).recordset[0];
        toEmail = cp?.Email || null;
        toMobile = cp?.Mobile || null;
      }
    }
    const providerKey = messageProviders.PROVIDER_CHANNEL[e.channel];
    if (!providerKey) return { status: "NotSent", detail: `Unsupported channel ${e.channel}` };
    const to = e.channel === "Email" ? toEmail : toMobile;
    if (!to) return { status: "NotSent", detail: e.channel === "Email" ? "No email configured for CRM contact" : "No mobile/WhatsApp configured for CRM contact" };
    const ch = e.template || {};
    const template = e.channel === "WhatsApp" && ch.TemplateName ? { name: ch.TemplateName, language: ch.TemplateLanguage, params: templateParams(ch.Body, e.facts || {}) } : null;
    const res = await messageProviders.send(providerKey, { to, subject, text: e.body, template });
    return res.ok ? { status: "Sent" } : { status: res.skipped ? "NotSent" : "Failed", detail: res.error };
  }
  if (e.channel === "Portal") return { status: "Sent" };
  if (e.channel === "App") {
    const r = await sendToBookingCustomers(e.bookingId, { title: subject, body: e.body, data: { type: "portal", event: "reminder", screen: sit.customerScreen } });
    return r.sent > 0 ? { status: "Sent" } : { status: "NotSent", detail: "No phone signed in to the customer's app" };
  }
  const to = String(e.recipient).startsWith("booking:") ? null : e.recipient;
  const ch = e.template || {};
  const template = e.channel === "WhatsApp" && ch.TemplateName ? { name: ch.TemplateName, language: ch.TemplateLanguage, params: templateParams(ch.Body, e.facts || {}) } : null;
  const r = await sendAutoCommunication(pool, {
    bookingId: e.bookingId, channel: e.channel, subject, summary: `Reminder: ${rule.Name}`, content: e.body,
    toMobile: e.channel === "Email" ? null : to, toEmail: e.channel === "Email" ? to : null, template,
  });
  return r.ok ? { status: "Sent" } : { status: r.skipped ? "NotSent" : "Failed", detail: r.error };
}

// Parse persisted or draft CrmReminderRoutine rows uniformly.
function parseRoutines(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((rt) => rt && rt.IsActive !== false && rt.IsActive !== 0)
    .map((rt, idx) => ({
      SortOrder: Number(rt.SortOrder ?? idx + 1),
      Label: rt.Label || `Routine ${idx + 1}`,
      TargetType: rt.TargetType || "UsersRoles",
      ConnectedRoles: Array.isArray(rt.ConnectedRoles) ? rt.ConnectedRoles : parseJsonSafe(rt.ConnectedRolesJson, []),
      RoleIds: Array.isArray(rt.RoleIds) ? rt.RoleIds.map(Number).filter(Number.isInteger) : parseJsonSafe(rt.RoleIdsJson, []).map(Number).filter(Number.isInteger),
      UserIds: Array.isArray(rt.UserIds) ? rt.UserIds.map(Number).filter(Number.isInteger) : parseJsonSafe(rt.UserIdsJson, []).map(Number).filter(Number.isInteger),
      StartFrom: rt.StartFrom || null,
      OffsetDays: Number(rt.OffsetDays ?? 0),
      RepeatEveryDays: rt.RepeatEveryDays != null && rt.RepeatEveryDays !== "" ? Number(rt.RepeatEveryDays) : null,
      MaxTimes: rt.MaxTimes != null && rt.MaxTimes !== "" ? Number(rt.MaxTimes) : null,
      UpToDays: rt.UpToDays != null && rt.UpToDays !== "" ? Number(rt.UpToDays) : null,
      Channels: (Array.isArray(rt.Channels) ? rt.Channels : parseJsonSafe(rt.ChannelsJson, []))
        .filter((c) => c && c.IsActive !== false && c.IsActive !== 0),
    }));
}

async function loadRuleRoutines(pool, ruleId) {
  if (!ruleId) return [];
  try {
    const r = await pool.request().input("rule", sql.Int, ruleId).query(`
      IF OBJECT_ID('dbo.CrmReminderRoutine') IS NOT NULL
        SELECT * FROM dbo.CrmReminderRoutine WHERE RuleId = @rule ORDER BY SortOrder, Id`);
    return parseRoutines(r.recordset || []);
  } catch {
    return [];
  }
}

// ── Planning: what a rule would send today ──────────────────────────────────────────────────────────────────────
// Evaluates either explicit user-wise Routines (each with its own StartFrom, OffsetDays, RepeatEveryDays, UpToDays,
// recipients, and channels) or legacy flat rule settings.
async function planRule(pool, sit, rule, recipients, channels, { today, ctx, paused, routines = null }) {
  const activeRoutines = parseRoutines(routines);
  const sitRule = activeRoutines.length > 0 ? { ...rule, _activeRoutines: activeRoutines } : rule;
  const rows = await sit.pending(pool, sitRule, ctx);
  const plan = [];
  let due = 0;

  const needsMaxCheck = (activeRoutines.length > 0 && activeRoutines.some((rt) => rt.MaxTimes != null)) || (activeRoutines.length === 0 && rule.MaxTimes != null);
  const priorCyclesMap = new Map();
  if (needsMaxCheck && rule.Id && rows.length) {
    try {
      const cr = await pool.request().input("rule", sql.Int, rule.Id).input("keys", sql.NVarChar(sql.MAX), JSON.stringify(rows.map((r) => r.key))).query(`
        SELECT EntityKey, Stage, COUNT(DISTINCT CASE WHEN Status <> N'Failed' THEN Occurrence END) AS Cycles
        FROM dbo.CrmReminderLog
        WHERE RuleId = @rule AND Stage <> N'Escalate' AND EntityKey IN (SELECT value FROM OPENJSON(@keys))
        GROUP BY EntityKey, Stage`);
      for (const c of cr.recordset || []) priorCyclesMap.set(`${c.EntityKey}|${c.Stage}`, Number(c.Cycles || 0));
    } catch { /* fall back gracefully if unavailable in mocked tests */ }
  }

  if (activeRoutines.length > 0) {
    for (const row of rows) {
      if (paused(row.bookingId, rule.Id)) continue;
      let rowDue = false;
      for (let i = 0; i < activeRoutines.length; i++) {
        const rt = activeRoutines[i];
        const startKey = rt.StartFrom || rule.StartFrom;
        const start = row.starts[startKey];
        if (!start) continue;
        const days = daysBetween(start, today);
        if (rt.UpToDays != null && days > rt.UpToDays) continue;
        const since = days - rt.OffsetDays;
        const occurrence = since < 0 ? 0 : rt.RepeatEveryDays ? Math.floor(since / rt.RepeatEveryDays) + 1 : 1;
        const stageTag = `R${rt.SortOrder || i + 1}`;
        const priorCycles = priorCyclesMap.get(`${row.key}|${stageTag}`) || 0;
        if (occurrence <= 0 || (rt.MaxTimes && priorCycles >= rt.MaxTimes)) continue;
        const capped = rt.MaxTimes ? Math.min(priorCycles + 1, rt.MaxTimes) : occurrence;
        const facts = { ...row.facts, StartDate: day(start), DaysSinceStart: days, ReminderNo: capped };
        const rtRule = {
          ...rule,
          Id: `${rule.Id ?? "new"}:${stageTag}`,
          ConnectedRoles: rt.ConnectedRoles,
          NotifyBookingOwner: rt.ConnectedRoles.includes("BookingOwner"),
        };
        const rtRecipients = [
          ...rt.RoleIds.map((roleId) => ({ Stage: stageTag, RoleId: roleId, UserId: null })),
          ...rt.UserIds.map((userId) => ({ Stage: stageTag, RoleId: null, UserId: userId })),
        ];
        if (!rt.Channels.length) continue;
        rowDue = true;
        plan.push(...await sendsFor(pool, rtRule, rtRecipients, rt.Channels, row, occurrence, stageTag, facts, ctx));
      }
      if (rowDue) due++;
    }
    return { rows, plan, due };
  }

  for (const row of rows) {
    const start = row.starts[rule.StartFrom];
    if (!start || paused(row.bookingId, rule.Id)) continue;
    const days = daysBetween(start, today);
    const since = days - rule.OffsetDays;
    const occurrence = since < 0 ? 0 : rule.RepeatEveryDays ? Math.floor(since / rule.RepeatEveryDays) + 1 : 1;
    const priorCycles = priorCyclesMap.get(`${row.key}|Remind`) || 0;
    const capped = rule.MaxTimes ? Math.min(priorCycles + 1, rule.MaxTimes) : occurrence;
    const facts = { ...row.facts, StartDate: day(start), DaysSinceStart: days, ReminderNo: capped };
    let isDue = false;
    if (occurrence > 0 && (!rule.MaxTimes || priorCycles < rule.MaxTimes)) {
      isDue = true;
      plan.push(...await sendsFor(pool, rule, recipients, channels, row, occurrence, "Remind", facts, ctx));
    }
    if (rule.EscalateAfterDays != null && days >= rule.EscalateAfterDays) {
      isDue = true;
      plan.push(...await sendsFor(pool, rule, recipients, channels, row, 0, "Escalate", facts, ctx));
    }
    if (isDue) due++;
  }
  return { rows, plan, due };
}

async function loadPauses(pool, today) {
  const pauses = (await pool.request().input("d", sql.Date, new Date(toDay(today))).query(`
    SELECT BookingId, RuleId FROM dbo.CrmReminderPause
    WHERE EndedAt IS NULL AND (PausedUntil IS NULL OR PausedUntil >= @d)`)).recordset;
  return (bookingId, rid) => pauses.some((p) => p.BookingId === bookingId && (p.RuleId == null || p.RuleId === rid));
}
const newCtx = (today) => ({ today, stages: new Map(), staff: new Map(), usersById: new Map(), hasWa: null });
const sendKey = (e) => [e.key, e.occurrence, e.stage, e.channel, String(e.recipient).slice(0, 200)].join("|");

/** The reminder migrations (700 to 704) applied: the engine stays quiet and the page explains until they are. */
const SCHEMA_MIGRATIONS = "700 to 704";
async function schemaReady(pool) {
  const s = (await pool.request().query(`SELECT OBJECT_ID('dbo.CrmReminderRule') AS R, OBJECT_ID('dbo.CrmReminderRecipient') AS RC,
    OBJECT_ID('dbo.CrmReminderChannel') AS C, OBJECT_ID('dbo.CrmReminderLog') AS L, OBJECT_ID('dbo.CrmReminderPause') AS P,
    COL_LENGTH('dbo.CrmReminderRule', 'SendFromTime') AS H, COL_LENGTH('dbo.CrmReminderLog', 'Attempts') AS A,
    OBJECT_ID('dbo.CrmReminderSituation') AS S, COL_LENGTH('dbo.CrmReminderRule', 'LastPreviewedAt') AS V, OBJECT_ID('dbo.CrmReminderAudit') AS AU`)).recordset[0];
  return !!(s?.R && s.RC && s.C && s.L && s.P && s.H && s.A && s.S && s.V && s.AU);
}

/**
 * The setup page's check: what a rule (saved, or as typed in the dialog) would send if it ran now — counts by channel,
 * the bookings and a few examples with their wording — without sending or logging anything.
 */
async function checkRule(rule, recipients, channels, { today = new Date(), sampleSize = 10, routines = null } = {}) {
  const pool = getPool();
  const sit = (await loadSituations(pool))[rule.Situation];
  if (!sit) throw Object.assign(new Error("This reminder's situation is not available."), { status: 400 });
  const ctx = newCtx(today);
  const paused = await loadPauses(pool, today);
  const active = channels.filter((c) => c.IsActive !== false && c.IsActive !== 0);
  const resolvedRoutines = Array.isArray(routines) ? routines : rule.Id ? await loadRuleRoutines(pool, rule.Id) : [];
  const activeRoutines = parseRoutines(resolvedRoutines);
  if (activeRoutines.length) {
    for (const rt of activeRoutines) {
      const sk = rt.StartFrom || rule.StartFrom;
      if (!sit.starts.includes(sk)) throw Object.assign(new Error(`"${sit.label}" counts from ${sit.starts.join(" or ")}.`), { status: 400 });
    }
  } else if (!sit.starts.includes(rule.StartFrom)) {
    throw Object.assign(new Error(`"${sit.label}" counts from ${sit.starts.join(" or ")}.`), { status: 400 });
  }
  const { rows, plan, due } = await planRule(pool, sit, rule, recipients, active, { today, ctx, paused, routines: resolvedRoutines });
  let fresh = plan;
  if (rule.Id && plan.length) {
    const logged = (await pool.request().input("rule", sql.Int, rule.Id).input("keys", sql.NVarChar(sql.MAX), JSON.stringify([...new Set(plan.map((e) => e.key))])).query(`
      SELECT EntityKey AS [key], Occurrence AS occurrence, Stage AS stage, Channel AS channel, Recipient AS recipient
      FROM dbo.CrmReminderLog WHERE RuleId = @rule AND EntityKey IN (SELECT value FROM OPENJSON(@keys))`)).recordset;
    const done = new Set(logged.map(sendKey));
    fresh = plan.filter((e) => !done.has(sendKey(e)));
  }
  const byChannel = {};
  for (const e of fresh) { const k = `${e.audience}:${e.channel}`; byChannel[k] = (byChannel[k] || 0) + 1; }
  const samples = fresh.slice(0, sampleSize);
  const userIds = [...new Set(samples.map((e) => String(e.recipient || "")).filter((r) => r.startsWith("user:")).map((r) => Number(r.slice(5))).filter(Number.isInteger))];
  let userNames = new Map();
  if (userIds.length) {
    try {
      const ur = await pool.request().input("ids", sql.NVarChar(sql.MAX), JSON.stringify(userIds))
        .query("SELECT id, name FROM dbo.users WHERE id IN (SELECT CAST(value AS INT) FROM OPENJSON(@ids))");
      userNames = new Map(ur.recordset.map((u) => [u.id, u.name]));
    } catch {}
  }
  const formatRecipient = (e) => {
    const rec = String(e.recipient || "");
    if (rec.startsWith("user:")) {
      const uid = Number(rec.slice(5));
      const baseName = userNames.get(uid) || rec;
      const addr = e.channel === "Email" ? e.targetEmail : (e.channel === "SMS" || e.channel === "WhatsApp") ? e.targetMobile : null;
      return addr ? `${baseName} (${addr})` : `${baseName} (Staff)`;
    }
    if (rec.startsWith("cp:")) {
      const addr = e.channel === "Email" ? e.targetEmail : e.targetMobile;
      return addr ? `Channel Partner (${addr})` : "Channel Partner";
    }
    if (rec.startsWith("booking:")) return `Customer (${e.channel})`;
    return rec;
  };
  return {
    pending: rows.length, due, toSend: fresh.length, alreadySent: plan.length - fresh.length,
    bookings: new Set(fresh.map((e) => e.bookingId)).size, byChannel,
    matchedPreview: rows.slice(0, 25).map((r) => ({
      bookingId: r.bookingId,
      bookingNo: r.facts?.BookingNo || "",
      customer: r.facts?.CustomerName || "",
      project: r.facts?.Project || "",
      unit: r.facts?.Unit || "",
      amount: r.facts?.Amount || null,
      milestone: r.facts?.Milestone || null,
      daysElapsed: r.starts?.[activeRoutines[0]?.StartFrom || rule.StartFrom]
        ? daysBetween(r.starts[activeRoutines[0]?.StartFrom || rule.StartFrom], today)
        : null,
    })),
    samples: samples.map((e) => ({
      bookingNo: e.facts.BookingNo, customer: e.facts.CustomerName, stage: e.stage, occurrence: e.occurrence,
      audience: e.audience, channel: e.channel, recipient: formatRecipient(e), title: e.title, body: e.body,
    })),
    withinHours: withinHours(rule, today), hours: { from: hhmm(timeMinutes(rule.SendFromTime)), until: hhmm(timeMinutes(rule.SendUntilTime)) },
  };
}

// ── One run & Automatic Scheduler Telemetry ──────────────────────────────────────────────────────────────────────
const schedulerState = {
  active: false,
  running: false,
  intervalMs: INTERVAL_MS,
  startedAt: null,
  lastRunAt: null,
  lastRunTrigger: null,
  lastDurationMs: null,
  nextRunAt: null,
  lastSummary: null,
};

function getSchedulerStatus() {
  return { ...schedulerState };
}

let activeRunPromise = null;
async function runReminders(opts = {}) {
  const exec = () => _runRemindersInternal(opts);
  const next = activeRunPromise ? activeRunPromise.then(exec, exec) : exec();
  activeRunPromise = next.finally(() => {
    if (activeRunPromise === next) activeRunPromise = null;
  });
  return next;
}

async function _runRemindersInternal({ today = new Date(), ruleId = null, bypassHours = false, trigger = null } = {}) {
  const startedMs = Date.now();
  const effTrigger = trigger || (ruleId != null || bypassHours ? "manual" : "auto");
  schedulerState.running = true;
  try {
  const pool = getPool();
  // Deployments can restart between the code release and the migrations. In that window this optional scheduler must
  // remain quiet; the setup route gives the administrator the actionable migration message instead.
  if (!(await schemaReady(pool))) return [];
  // Clear reminders for bookings that are no longer active/alive even if their rule was later switched off.
  await pool.request().query(`
    UPDATE l SET l.ClearedAt = SYSDATETIME()
    FROM dbo.CrmReminderLog l
    JOIN dbo.CrmBooking b ON b.Id = l.BookingId
    WHERE l.ClearedAt IS NULL AND (b.IsActive = 0 OR b.Status IN ${DEAD_BOOKING_SQL})`);
  // A send claimed but never settled (the server stopped mid-send) is marked failed, so "Send again" can retry it.
  await pool.request().input("mins", sql.Int, Math.ceil(INTERVAL_MS / 60000)).query(`
    UPDATE dbo.CrmReminderLog SET Status = N'Failed', Detail = N'Stopped before it was sent (the server restarted).'
    WHERE Status = N'Pending' AND SentAt < DATEADD(MINUTE, -@mins, SYSDATETIME())`);
  const rules = (await pool.request().input("id", sql.Int, ruleId).query(
    `SELECT * FROM dbo.CrmReminderRule WHERE IsActive = 1${ruleId ? " AND Id = @id" : ""}`)).recordset;
  const paused = await loadPauses(pool, today);
  const situations = await loadSituations(pool);
  const ctx = newCtx(today);
  const summary = [];

  for (const rule of rules) {
    const sit = situations[rule.Situation];
    if (!sit || !sit.starts.includes(rule.StartFrom)) {
      logger.warn({ event: "CRM_REMINDER_RULE_INVALID", ruleId: rule.Id, situation: rule.Situation, startFrom: rule.StartFrom }, "Reminder rule skipped");
      summary.push({ ruleId: rule.Id, rule: rule.Name, error: "Its reminder type is not available." });
      continue;
    }
    try {
      summary.push(await runRule(pool, rule, sit, { today, ctx, paused, bypassHours }));
    } catch (err) {
      // One rule's failure (bad data, a query error) is logged and the other rules still run.
      logger.error({ event: "CRM_REMINDER_RULE_FAILED", ruleId: rule.Id, err: err.message }, "Reminder rule failed");
      summary.push({ ruleId: rule.Id, rule: rule.Name, error: err.message });
    }
  }
  schedulerState.lastRunAt = new Date().toISOString();
  schedulerState.lastRunTrigger = effTrigger;
  schedulerState.lastDurationMs = Date.now() - startedMs;
  schedulerState.lastSummary = {
    rulesEvaluated: summary.length,
    pending: summary.reduce((a, r) => a + (r.pending || 0), 0),
    due: summary.reduce((a, r) => a + (r.due || 0), 0),
    sent: summary.reduce((a, r) => a + (r.sent || 0), 0),
    errors: summary.filter((r) => r.error).length,
  };
  return summary;
  } finally {
    schedulerState.running = false;
  }
}

/** One rule's run: plan, send what is due (inside its hours), clear what is resolved. */
async function runRule(pool, rule, sit, { today, ctx, paused, bypassHours = false }) {
  const [channels, recipients, routines] = await Promise.all([
    pool.request().input("rule", sql.Int, rule.Id).query("SELECT * FROM dbo.CrmReminderChannel WHERE RuleId = @rule AND IsActive = 1"),
    pool.request().input("rule", sql.Int, rule.Id).query("SELECT * FROM dbo.CrmReminderRecipient WHERE RuleId = @rule"),
    loadRuleRoutines(pool, rule.Id),
  ]);
  const { rows, plan, due } = await planRule(pool, sit, rule, recipients.recordset, channels.recordset, { today, ctx, paused, routines });
  // Outside the rule's send hours nothing goes out unless manually overridden; the next run inside the hours sends it.
  const open = bypassHours || withinHours(rule, today);
  let sent = 0;
  if (open) {
    for (const e of plan) {
      const id = await claim(pool, rule.Id, e);
      if (!id) continue;
      let result;
      try { result = await sendOne(pool, rule, sit, e); } catch (err) { result = { status: "Failed", detail: err.message }; }
      await settle(pool, id, result);
      if (result.status === "Sent") sent++;
    }
  }
  // Resolved records: their open reminders are cleared (the portal stops showing them).
  await pool.request().input("rule", sql.Int, rule.Id).input("keys", sql.NVarChar(sql.MAX), JSON.stringify(rows.map((r) => r.key))).query(`
    UPDATE dbo.CrmReminderLog SET ClearedAt = SYSDATETIME()
    WHERE RuleId = @rule AND ClearedAt IS NULL AND EntityKey NOT IN (SELECT value FROM OPENJSON(@keys))`);
  return { ruleId: rule.Id, rule: rule.Name, pending: rows.length, due, sent, outsideHours: !open };
}

/**
 * "Send again" for one failed or not-sent reminder from the setup page's log — only while its matter is still open
 * (not cleared), booking is live, and reminders are not paused. Resolves fresh customer contact if previously missing.
 */
async function resendLog(logId) {
  const pool = getPool();
  const r = await pool.request().input("id", sql.BigInt, logId).input("today", sql.Date, businessDate()).query(`
    SELECT l.*, r.Name AS RuleName, r.Situation,
           b.IsActive AS BookingActive, b.Status AS BookingStatus, a.Mobile AS CustomerMobile, a.Email AS CustomerEmail,
           CASE WHEN EXISTS (
             SELECT 1 FROM dbo.CrmReminderPause p
             WHERE p.BookingId = l.BookingId AND (p.RuleId IS NULL OR p.RuleId = l.RuleId)
               AND p.EndedAt IS NULL AND (p.PausedUntil IS NULL OR p.PausedUntil >= @today)
           ) THEN 1 ELSE 0 END AS IsPaused
    FROM dbo.CrmReminderLog l
    JOIN dbo.CrmReminderRule r ON r.Id = l.RuleId
    LEFT JOIN dbo.CrmBooking b ON b.Id = l.BookingId
    LEFT JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
    WHERE l.Id = @id`);
  const l = r.recordset[0];
  if (!l) return { status: 404, error: "Reminder not found" };
  if (!["Failed", "NotSent"].includes(l.Status)) return { status: 400, error: "Only a failed or not-sent reminder can be sent again." };
  if (l.ClearedAt) return { status: 400, error: "The matter was resolved since, so this reminder is no longer needed." };
  if (l.BookingActive === false || l.BookingActive === 0 || DEAD_BOOKING_STATUSES.includes(l.BookingStatus)) {
    return { status: 400, error: "This booking is cancelled or inactive, so the reminder cannot be sent." };
  }
  if (l.IsPaused) return { status: 400, error: "This booking's reminders are currently paused." };
  const sit = (await loadSituations(pool))[l.Situation];
  if (!sit) return { status: 400, error: "This reminder's situation is no longer available." };
  if (l.Channel === "WhatsApp") {
    let hasTemplate = false;
    if (/^R\d+$/.test(l.Stage || "")) {
      const sortOrder = Number(String(l.Stage).slice(1));
      const rtRow = (await pool.request().input("rule", sql.Int, l.RuleId).input("so", sql.Int, sortOrder).query(`
        IF OBJECT_ID('dbo.CrmReminderRoutine') IS NOT NULL
          SELECT ChannelsJson FROM dbo.CrmReminderRoutine WHERE RuleId = @rule AND SortOrder = @so`)).recordset?.[0];
      const rtChs = parseJsonSafe(rtRow?.ChannelsJson, []);
      hasTemplate = rtChs.some((c) => c.Audience === (l.Audience || "Customer") && c.Channel === "WhatsApp" && c.TemplateName);
    }
    if (!hasTemplate) {
      const t = (await pool.request().input("rule", sql.Int, l.RuleId).input("aud", sql.NVarChar(10), l.Audience || "Customer").query(
        "SELECT TemplateName FROM dbo.CrmReminderChannel WHERE RuleId = @rule AND Audience = @aud AND Channel = N'WhatsApp'")).recordset[0];
      hasTemplate = !!t?.TemplateName;
    }
    // A template's values come from the record at send time, which the log doesn't keep.
    if (hasTemplate) return { status: 400, error: "A WhatsApp template reminder can't be sent again from the log." };
  }
  let resolvedRecipient = l.Recipient;
  if (l.Audience === "Customer") {
    if (l.Channel === "Email" && l.CustomerEmail) resolvedRecipient = l.CustomerEmail;
    else if ((l.Channel === "SMS" || l.Channel === "WhatsApp") && l.CustomerMobile) resolvedRecipient = l.CustomerMobile;
  }
  const e = { bookingId: l.BookingId, key: l.EntityKey, audience: l.Audience, channel: l.Channel, recipient: resolvedRecipient, title: l.Title, body: l.Body };
  let result;
  try { result = await sendOne(pool, { Name: l.RuleName }, sit, e); } catch (err) { result = { status: "Failed", detail: err.message }; }
  await settle(pool, logId, result, true);
  if (resolvedRecipient && resolvedRecipient !== l.Recipient) {
    try {
      await pool.request().input("id", sql.BigInt, logId).input("to", sql.NVarChar(200), String(resolvedRecipient).slice(0, 200))
        .query("UPDATE dbo.CrmReminderLog SET Recipient = @to WHERE Id = @id");
    } catch { /* keep unique key intact if an identical recipient row already exists */ }
  }
  return { result };
}

// The channels a reminder sent by hand can go to: the customer channels of a rule, less Portal (it shows logged rule
// reminders only).
const HAND_CHANNELS = ["App", "SMS", "WhatsApp", "Email"];

/**
 * Send a reminder by hand: for one booking, the messages its active rules would send now — the same pending check,
 * wording and {fields} as the hourly run, with this booking's own figures and its next reminder number — plus the
 * booking's facts (for wording typed by hand) and where the customer can be reached.
 */
async function composeForBooking(bookingId, { today = new Date(), includeRuleId = null } = {}) {
  const pool = getPool();
  const b = (await pool.request().input("id", sql.Int, bookingId).query(`
    SELECT b.Id AS BookingId, b.BookingNo, b.BookingDate, b.ProjectId, b.ProjectName, b.UnitNo, b.AssignedTo, b.Status,
           a.ApplicantName, a.Mobile, a.Email
    FROM dbo.CrmBooking b JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId WHERE b.Id = @id`)).recordset[0];
  if (!b) return null;
  const situations = await loadSituations(pool);
  const rules = (await pool.request().input("pid", sql.Int, b.ProjectId).input("inc", sql.Int, includeRuleId).query(
    "SELECT * FROM dbo.CrmReminderRule WHERE (IsActive = 1 OR Id = @inc) AND (ProjectId IS NULL OR ProjectId = @pid) ORDER BY CASE WHEN Id = @inc THEN 0 ELSE 1 END, Name")).recordset;
  const ctx = newCtx(today);
  const suggestions = [];
  for (const rule of rules) {
    const sit = situations[rule.Situation];
    if (!sit) continue;
    const isExplicit = includeRuleId != null && rule.Id === includeRuleId;
    const routines = await loadRuleRoutines(pool, rule.Id);
    const activeCustomerRoutines = routines.filter(
      (rt) => rt.IsActive !== false && rt.Channels?.some((c) => c.Audience === "Customer" && c.IsActive !== false),
    );
    const routineCustomerChannels = activeCustomerRoutines.flatMap((rt) =>
      rt.Channels.filter((c) => c.Audience === "Customer" && c.IsActive !== false),
    );
    const dbChannels = routines.length
      ? []
      : (await pool.request().input("rule", sql.Int, rule.Id).query(
          "SELECT * FROM dbo.CrmReminderChannel WHERE RuleId = @rule AND Audience = N'Customer' AND IsActive = 1")).recordset;
    const channels = routines.length ? routineCustomerChannels : dbChannels;
    if (!channels.length && !isExplicit) continue;
    const effStartKey = activeCustomerRoutines[0]?.StartFrom || rule.StartFrom;
    if (!sit.starts.includes(effStartKey)) continue;
    const row = (await sit.pending(pool, { ...rule, StartFrom: effStartKey, ProjectId: b.ProjectId }, ctx)).find((r) => r.bookingId === bookingId);
    const start = row?.starts?.[effStartKey] || b.BookingDate;
    if (!row && !isExplicit) continue;
    const itemKey = row?.key || `booking:${bookingId}`;
    const sent = (await pool.request().input("rule", sql.Int, rule.Id).input("key", sql.NVarChar(60), itemKey).query(`
      SELECT MAX(Occurrence) AS N FROM dbo.CrmReminderLog WHERE RuleId = @rule AND EntityKey = @key AND Stage <> N'Escalate' AND Status = N'Sent'`)).recordset[0]?.N || 0;
    const baseFacts = row?.facts || commonFacts(b);
    const fallbackFacts = {
      ReferenceNo: b.BookingNo,
      ItemLabel: sit.label,
      Milestone: "Upcoming Milestone",
      Amount: "₹0",
      DueDate: start ? day(start) : "scheduled date",
      MilestoneCount: 1,
    };
    const facts = { ...fallbackFacts, ...baseFacts, StartDate: start ? day(start) : "", DaysSinceStart: start ? daysBetween(start, today) : 0, ReminderNo: sent + 1 };
    // One suggestion per wording: the App's title and message first, else the first channel written, or situation template.
    const tplFallback = sit.defaultTemplates?.["Customer:App"] || sit.defaultTemplates?.App || sit.defaultTemplates?.Bell;
    const pick = channels.find((c) => c.Channel === "App")
      || channels[0]
      || (routines.flatMap((rt) => rt.Channels || [])[0])
      || { Title: tplFallback?.title || rule.Name, Body: tplFallback?.body || `Dear {CustomerName}, reminder for {BookingNo}: ${sit.label}.` };
    suggestions.push({
      ruleId: rule.Id, ruleName: rule.Name, situation: sit.label, customerScreen: sit.customerScreen, reminderNo: sent + 1,
      overdueDays: effStartKey === "DueDate" ? Math.max(0, facts.DaysSinceStart) : null,
      title: render(pick.Title, facts) || rule.Name, body: render(pick.Body, facts), facts,
    });
  }
  return {
    booking: { id: b.BookingId, bookingNo: b.BookingNo, customer: b.ApplicantName, project: b.ProjectName, unit: b.UnitNo, status: b.Status },
    contact: { mobile: b.Mobile || null, email: b.Email || null },
    facts: commonFacts(b), channels: HAND_CHANNELS, suggestions, recent: await recentCustomerReminders(pool, bookingId),
  };
}

/** The customer's last reminders on a booking — automatic (delivered) and by hand — newest first, with whether today. */
async function recentCustomerReminders(pool, bookingId, take = 5) {
  const r = await pool.request().input("bid", sql.Int, bookingId).input("take", sql.Int, take).input("biz", sql.Int, businessOffsetMinutes()).query(`
    DECLARE @shift INT = @biz - DATEDIFF(MINUTE, SYSUTCDATETIME(), SYSDATETIME());
    SELECT TOP (@take) x.*, CAST(CASE WHEN CAST(DATEADD(MINUTE, @shift, x.At) AS DATE) = CAST(DATEADD(MINUTE, @biz, SYSUTCDATETIME()) AS DATE) THEN 1 ELSE 0 END AS BIT) AS Today
    FROM (
      SELECT l.SentAt AS At, N'Automatic' AS Kind, r.Name AS Name, l.Channel AS Detail, NULL AS ByName
      FROM dbo.CrmReminderLog l JOIN dbo.CrmReminderRule r ON r.Id = l.RuleId
      WHERE l.BookingId = @bid AND l.Audience = N'Customer' AND l.Status = N'Sent'
      UNION ALL
      SELECT a.ChangedAt, N'By hand', NULL, a.Detail, u.name
      FROM dbo.CrmReminderAudit a LEFT JOIN dbo.users u ON u.id = a.ChangedBy
      WHERE a.BookingId = @bid AND a.Action = N'Sent by hand'
    ) x ORDER BY x.At DESC`);
  return r.recordset;
}

/** Sends a hand-written or chosen reminder to the booking's customer on the channels picked; one result per channel. */
async function sendByHand({ bookingId, channels, title, body, ruleId = null }) {
  const pool = getPool();
  const c = await composeForBooking(bookingId, { includeRuleId: ruleId });
  if (!c) return { status: 404, error: "Booking not found" };
  // A chosen suggestion fills its own figures and opens its own page in the app; a message written by hand uses the
  // most pressing one's figures.
  const chosen = c.suggestions.find((s) => s.ruleId === ruleId) || c.suggestions[0];
  const facts = { ...c.facts, ...(chosen?.facts || {}) };
  const screen = chosen?.customerScreen || SITUATIONS.instalmentDue.customerScreen;
  const subject = render(title, facts).trim(), text = render(body, facts).trim();
  const results = [];
  for (const channel of channels) {
    let r;
    try {
      if (channel === "App") {
        const p = await sendToBookingCustomers(bookingId, { title: subject, body: text, data: { type: "portal", event: "reminder", screen } });
        r = p.sent > 0 ? { status: "Sent" } : { status: "NotSent", detail: "No phone signed in to the customer's app" };
      } else {
        const s = await sendAutoCommunication(pool, { bookingId, channel, subject, summary: `Reminder: ${subject}`, content: text,
          toMobile: channel === "Email" ? null : c.contact.mobile, toEmail: channel === "Email" ? c.contact.email : null });
        r = s.ok ? { status: "Sent" } : { status: s.skipped ? "NotSent" : "Failed", detail: s.error };
      }
    } catch (err) { r = { status: "Failed", detail: err.message }; }
    results.push({ channel, ...r });
  }
  return { result: { title: subject, body: text, results } };
}

let timer = null;
let running = false;
function startCrmReminderEngine() {
  schedulerState.active = true;
  schedulerState.startedAt = schedulerState.startedAt || new Date().toISOString();
  const run = () => {
    if (running) return; // the previous hourly run is still going
    running = true;
    schedulerState.nextRunAt = new Date(Date.now() + INTERVAL_MS).toISOString();
    runReminders({ trigger: "auto" })
      .finally(() => { running = false; })
      .then((s) => { const sent = s.reduce((a, r) => a + (r.sent || 0), 0); const failed = s.filter((r) => r.error);
        if (failed.length) logger.warn({ event: "CRM_REMINDER_RULES_FAILED", failed }, "Some reminder rules failed"); if (sent) logger.info({ event: "CRM_REMINDERS_SENT", sent, summary: s }, "CRM reminders sent"); })
      .catch((e) => logger.error({ event: "CRM_REMINDERS_RUN_FAILED", err: e.message }, "CRM reminder run failed"));
  };
  run();
  timer = setInterval(run, INTERVAL_MS);
}
function stopCrmReminderEngine() {
  if (timer) clearInterval(timer);
  timer = null;
  schedulerState.active = false;
  schedulerState.nextRunAt = null;
}

/** What the setup page offers: active situations with category, date anchors, {fields}, templates, and condition spec. */
async function situationList(pool = getPool(), opts = {}) {
  return Object.values(await loadSituations(pool, opts)).map((x) => ({
    key: x.key,
    label: x.label,
    category: x.category || "General",
    description: x.description,
    starts: x.starts,
    startLabels: x.startLabels || {},
    fields: x.fields,
    defaultTemplates: x.defaultTemplates || {},
    sampleFacts: x.sampleFacts || {},
    customerScreen: x.customerScreen,
    portalTarget: x.portalTarget,
    notifyType: x.notifyType,
    refType: x.refType,
    conditionConfig: x.conditionConfig || null,
    sortOrder: x.sortOrder ?? 0,
    isActive: x.isActive !== false,
    isSystem: !!x.isSystem,
  }));
}

module.exports = {
  SITUATIONS, ENTITY_CATALOG, VALID_RULE_OPS, loadSituations, loadSystemConfig, entityCatalogList,
  compileConditionEvaluator, buildRulePredicates, getEntityColumns, situationList, SCHEMA_MIGRATIONS,
  runReminders, getSchedulerStatus, checkRule, resendLog, startCrmReminderEngine, stopCrmReminderEngine,
  composeForBooking, sendByHand, recentCustomerReminders, HAND_CHANNELS,
  render, withinHours, businessOffsetMinutes, businessDate, schemaReady,
};
