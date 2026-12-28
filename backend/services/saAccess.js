const { sql } = require("../db");

const { hasFullAccess, isSuperAdmin } = require("../middleware/role");
const { isApproverFor } = require("./approvalService");
const { requireUserEmail } = require("../utils/routeHelpers");

// The "Marketing Head" switch in Approval Setup (decided 2026-11-10): who, besides the full-access roles, sees and
// manages every Sales Automation record (leads, tasks, commissions, reports, teams) and runs the CRM admin actions
// (change a booking's unit, escalate overdue milestones, run the SLA engine, see all service tickets). Set on the
// screen; migration 649 names the marketing_head role on it so the same people keep it.
const MARKETING_HEAD_MODULE = "marketing-head";
function actorId(req) {
  const id = req.user?.userId ?? req.user?.id;
  const numeric = Number(id);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

function normalizeRole(role) {
  return String(role || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

// Worked out once per request (server.js, after sign-in), so every caller below stays a plain check.
async function attachMarketingHead(req, _res, next) {
  try {
    req.marketingHead = !!req.user && !hasFullAccess(req.user.role) && (await isApproverFor(MARKETING_HEAD_MODULE, actorId(req), req.user.role));
  } catch (e) {
    console.error("[saAccess] Marketing Head switch check failed:", e.message);
    req.marketingHead = false;
  }
  next();
}

function isSaAdmin(req) {
  return hasFullAccess(req.user?.role) || req.marketingHead === true;
}

/** The same question about somebody else: a full-access role, or named by the Marketing Head switch. */
const isSaAdminUser = async (userId, role) => hasFullAccess(role) || isApproverFor(MARKETING_HEAD_MODULE, userId, role);

// Deliberately narrower than isSaAdmin above — used for identity/contact
// fields (Mobile, AltMobile, Email) on a confirmed lead/application, where
// even admin/dba/marketing_head having free rein is the exact security gap
// being closed. Only the literal "super_admin" role, no aliases.
function isSuperAdminOnly(req) {
  return isSuperAdmin(req.user?.role);
}

function isSaTeamLead(req) {
  return normalizeRole(req.user?.role) === "sales_team_lead";
}

function isSalesPerson(req) {
  return normalizeRole(req.user?.role) === "sales_person";
}

function applyLeadScope(request, req, alias = "l") {
  if (isSaAdmin(req)) return "1=1";
  const id = actorId(req);
  if (!id) return "1=0";
  request.input("ActorUserId", sql.Int, id);
  if (isSaTeamLead(req)) {
    // Team lead sees all leads assigned to them OR any of their salespersons
    return `(${alias}.AssignedTeamLeadId = @ActorUserId OR ${alias}.AssignedSalespersonId IN (SELECT MemberUserId FROM dbo.SaSalesTeam WHERE TeamLeadUserId = @ActorUserId AND IsActive = 1))`;
  }
  // Sales person sees only their own assigned leads
  return `${alias}.AssignedSalespersonId = @ActorUserId`;
}

// The lead scope, plus work on someone else's lead given to this person: column names who it was given to
// ("v.ExecutiveId", "t.AssignedTo").
function applyWorkScope(request, req, column, alias = "l") {
  const scope = applyLeadScope(request, req, alias);
  return scope === "1=1" || scope === "1=0" ? scope : `(${scope} OR ${column} = @ActorUserId)`;
}

// One lead's page, and logging or booking on it: the lead scope, plus anyone given a visit or task on that lead.
function applyHelperScope(request, req) {
  const scope = applyLeadScope(request, req, "l");
  return scope === "1=1" || scope === "1=0" ? scope : `(${scope}
    OR EXISTS (SELECT 1 FROM dbo.SaSiteVisit sv WHERE sv.LeadId = l.Id AND sv.IsActive = 1 AND sv.ExecutiveId = @ActorUserId)
    OR EXISTS (SELECT 1 FROM dbo.SaLeadTask st WHERE st.LeadId = l.Id AND st.AssignedTo = @ActorUserId))`;
}

// My Day: the leads this person works themself — theirs, or their team's that no salesperson has yet.
function myLeadSql(request, userId) {
  request.input("MeUserId", sql.Int, userId);
  return "(l.AssignedSalespersonId = @MeUserId OR (l.AssignedTeamLeadId = @MeUserId AND l.AssignedSalespersonId IS NULL))";
}

// Reports show the whole company, except to a salesperson or team lead: they get their own leads.
const ownFiguresOnly = (req) => !isSaAdmin(req) && (isSalesPerson(req) || isSaTeamLead(req));
const applyReportScope = (request, req, column = null) =>
  (!ownFiguresOnly(req) ? "1=1" : column ? applyWorkScope(request, req, column) : applyLeadScope(request, req, "l"));

/** A lead someone in sales adds is theirs (and their team lead's) unless they name another owner. */
async function withOwner(pool, req, lead) {
  if (lead.AssignedSalespersonId) return lead;
  const me = actorId(req);
  if (isSaTeamLead(req)) return { ...lead, AssignedTeamLeadId: lead.AssignedTeamLeadId || me };
  if (!isSalesPerson(req)) return lead;
  const team = await pool.request().input("me", sql.Int, me)
    .query("SELECT TOP 1 TeamLeadUserId FROM dbo.SaSalesTeam WHERE MemberUserId = @me AND IsActive = 1");
  return { ...lead, AssignedSalespersonId: me, AssignedTeamLeadId: lead.AssignedTeamLeadId || team.recordset[0]?.TeamLeadUserId || null };
}

// approvalService.transition() needs the actor's email (for ApprovalAuditLog),
// not their numeric id — mirrors the requireUserEmail() helper every other
// module wired into the shared Approval Inbox already defines locally.

module.exports = { MARKETING_HEAD_MODULE, attachMarketingHead, actorId, isSaAdmin, isSaAdminUser, isSuperAdminOnly, isSaTeamLead, isSalesPerson, applyLeadScope, applyWorkScope, applyHelperScope, myLeadSql, applyReportScope, ownFiguresOnly, withOwner, requireUserEmail };
