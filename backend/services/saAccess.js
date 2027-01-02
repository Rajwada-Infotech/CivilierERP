const { sql } = require("../db");

const { hasFullAccess, isSuperAdmin } = require("../middleware/role");
const { isApproverFor, getWorkflow, userMatchesLevel } = require("./approvalService");
const { requireUserEmail } = require("../utils/routeHelpers");

// The "Marketing Head" switch in Approval Setup (decided 2026-11-10): who, besides the full-access roles, sees and
// manages every Sales Automation record (leads, tasks, reports, teams) and runs the CRM admin actions
// (change a booking's unit, escalate overdue milestones, run the SLA engine, see all service tickets). Set on the
// screen; migration 649 names the marketing_head role on it so the same people keep it.
const MARKETING_HEAD_MODULE = "marketing-head";
// Two more switches beside it (migration 809): who leads a sales team, and who works leads. No role name decides it.
const TEAM_LEAD_MODULE = "sales-team-lead";
const SALESPERSON_MODULE = "salesperson";

/** (userId, role) => "lead", "person" or null, as the two switches stand now. Someone named by both is a team lead. A
 *  full-access role counts only where the person is named: it passes every switch, but doesn't sell. */
async function salesKindFinder() {
  const [lead, person] = (await Promise.all([TEAM_LEAD_MODULE, SALESPERSON_MODULE].map((m) => getWorkflow(m)))).map((w) => w?.LevelDefs?.[0]);
  const named = (step, id, role) => !!step && (hasFullAccess(role) ? (step.userIds || []).map(Number).includes(Number(id)) : userMatchesLevel(step, role, id));
  return (id, role) => (named(lead, id, role) ? "lead" : named(person, id, role) ? "person" : null);
}

/** The active team leads and salespeople: `kind` (user id => "lead" / "person"), and each kind's ids as JSON for OPENJSON. */
async function salesPeople(pool) {
  const [find, users] = await Promise.all([salesKindFinder(),
    pool.request().query("SELECT u.id AS Id, r.RName AS Role FROM dbo.Users u LEFT JOIN dbo.Role r ON r.RId = u.RoleId WHERE u.discontinue = 0")]);
  const kind = new Map(users.recordset.map((u) => [u.Id, find(u.Id, u.Role)]).filter(([, k]) => k));
  const ids = (k) => JSON.stringify([...kind].filter(([, x]) => x === k).map(([id]) => id));
  return { kind, leads: ids("lead"), people: ids("person") };
}
/** Is the user in column `col` among the ids in input `name` (from salesPeople)? */
const inIds = (col, name) => `${col} IN (SELECT CAST(value AS INT) FROM OPENJSON(@${name}))`;

function actorId(req) {
  const id = req.user?.userId ?? req.user?.id;
  const numeric = Number(id);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

// Worked out once per request (server.js, after sign-in), so every caller below stays a plain check.
async function attachMarketingHead(req, _res, next) {
  try {
    req.marketingHead = !!req.user && !hasFullAccess(req.user.role) && (await isApproverFor(MARKETING_HEAD_MODULE, actorId(req), req.user.role));
  } catch (e) {
    console.error("[saAccess] Marketing Head switch check failed:", e.message);
    req.marketingHead = false;
  }
  try {
    req.salesKind = req.user ? (await salesKindFinder())(actorId(req), req.user.role) : null;
  } catch (e) {
    console.error("[saAccess] Sales switches check failed:", e.message);
    req.salesKind = "person"; // the narrowest view, never the whole company's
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
  return req.salesKind === "lead";
}

function isSalesPerson(req) {
  return req.salesKind === "person";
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

module.exports = { salesKindFinder, salesPeople, inIds, MARKETING_HEAD_MODULE, attachMarketingHead, actorId, isSaAdmin, isSaAdminUser, isSuperAdminOnly, isSaTeamLead, isSalesPerson, applyLeadScope, applyWorkScope, applyHelperScope, myLeadSql, applyReportScope, ownFiguresOnly, withOwner, requireUserEmail };
