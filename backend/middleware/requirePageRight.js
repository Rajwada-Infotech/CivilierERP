const { getEffectivePagePermissions, REPORT_CALL } = require("./permissions");
const { hasFullAccess } = require("./role");

// Who may use a page is set in Role Rights (decided 2026-11-10): no role has pages written in code. Only the
// full-access roles (role.js) pass without a right.

// ── What a refusal says ────────────────────────────────────────────────────────────────────────────
// A bare "Access denied" told people nothing; this names the page (its Role Rights label) and the right that is
// missing, so they know what to ask their admin for. Labels are read once a few minutes.
const ACTION_LABEL = { view: "View", create: "Create", edit: "Edit", delete: "Delete", print: "Print", export: "Export", approve: "Approve" };
let labelCache = { at: 0, map: new Map() };
async function pageLabels() {
  if (Date.now() - labelCache.at < 5 * 60_000) return labelCache.map;
  try {
    const { getPool } = require("../db");
    const r = await getPool().request().query("SELECT PageKey, Label, Module FROM dbo.PageDefinitions");
    labelCache = { at: Date.now(), map: new Map(r.recordset.map((x) => [String(x.PageKey).toLowerCase(), x.Module ? `${x.Label} (${x.Module})` : x.Label])) };
  } catch {
    labelCache = { at: Date.now(), map: labelCache.map };
  }
  return labelCache.map;
}
const humanise = (key) => String(key).replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** The 403 body for a missing page right: { error, code: "NO_PAGE_RIGHT", pages, actions }. */
async function deniedBody(pageKeys, actions) {
  const keys = [].concat(pageKeys).map((k) => String(k).toLowerCase());
  const acts = [].concat(actions).map((a) => String(a).toLowerCase());
  const labels = await pageLabels();
  const pages = keys.map((k) => labels.get(k) || humanise(k));
  const rights = acts.map((a) => `"${ACTION_LABEL[a] || humanise(a)}"`);
  const error =
    `You don't have the ${rights.join(" or ")} right on ${pages.join(" or ")}. ` +
    `Ask your admin to give it to your role in ${keys[0]?.startsWith("report-") ? "Reports Rights" : "Role Rights"}.`;
  return { error, code: "NO_PAGE_RIGHT", pages: keys, actions: acts };
}

/**
 * Authorization middleware keyed directly on the `page` slug stored in
 * dbo.UserPageRightsJson (e.g. "financial-year-master", "item-master") and,
 * as of this version, also on role-level defaults in dbo.RoleRights.
 *
 * History: this used to call userHasPermissionByPage(), which only checked
 * the per-user row in UserPageRightsJson. RoleRights was empty in
 * production at the time, so role-level defaults were a dead path anyway —
 * every new user got NULL rights and required a manual per-user grant via
 * Menu Rights (or SSMS) before they could access anything, even pages their
 * role should logically always have.
 *
 * RoleRights is now seeded for role-level baselines (see migration 123),
 * and getEffectivePagePermissions(userId, roleId) merges role-level rights
 * with any per-user overrides/additions in UserPageRightsJson. A user with
 * no per-user row at all now still gets whatever their role grants.
 *
 * action: one of "view" | "create" | "edit" | "delete" | "print" | "export"
 * (matches the literal strings stored in RightsJson actions arrays, and the
 * same strings produced by getRolePagePermissions() from RoleRights columns).
 */
function requirePageRight(pageKey, action) {
  return async (req, res, next) => {
    if (req[REPORT_CALL] === true) return next();
    try {
      const role = (req.user?.role || "").toLowerCase();
      if (hasFullAccess(role)) return next();


      const userId = req.user?.userId ?? req.user?.id;
      const roleId = req.user?.roleId;
      if (!userId) {
        return res.status(401).json({ error: "Invalid token - missing user id" });
      }

      const targetPage = String(pageKey).toLowerCase();
      const targetAction = String(action).toLowerCase();

      const effective = await getEffectivePagePermissions(userId, roleId);
      const allowed = effective.some((right) => {
        const page = String(right?.page || "").toLowerCase();
        if (page !== targetPage) return false;
        const actions = Array.isArray(right?.actions)
          ? right.actions.map((item) => String(item).toLowerCase())
          : [];
        return actions.includes(targetAction);
      });

      if (!allowed) {
        return res.status(403).json(await deniedBody(pageKey, action));
      }
      return next();
    } catch (err) {
      console.error("requirePageRight check failed:", err);
      return res.status(500).json({ error: "Permission check error" });
    }
  };
}

/**
 * Same check as requirePageRight, but passes if the user has the given
 * action on ANY of several page keys — for endpoints genuinely shared by
 * more than one page (e.g. removing a parking allotment is reachable both
 * from a booking's own detail view and from the standalone Parking Booking
 * page, and a user might only hold rights on one of the two pages).
 */
function requireAnyPageRight(pageKeys, action) {
  return async (req, res, next) => {
    if (req[REPORT_CALL] === true) return next();
    try {
      const role = (req.user?.role || "").toLowerCase();
      if (hasFullAccess(role)) return next();


      const userId = req.user?.userId ?? req.user?.id;
      const roleId = req.user?.roleId;
      if (!userId) {
        return res.status(401).json({ error: "Invalid token - missing user id" });
      }

      const targetAction = String(action).toLowerCase();
      const targetPages = new Set(pageKeys.map((k) => String(k).toLowerCase()));

      const effective = await getEffectivePagePermissions(userId, roleId);
      const allowed = effective.some((right) => {
        const page = String(right?.page || "").toLowerCase();
        if (!targetPages.has(page)) return false;
        const actions = Array.isArray(right?.actions)
          ? right.actions.map((item) => String(item).toLowerCase())
          : [];
        return actions.includes(targetAction);
      });

      if (!allowed) {
        return res.status(403).json(await deniedBody(pageKeys, action));
      }
      return next();
    } catch (err) {
      console.error("requireAnyPageRight check failed:", err);
      return res.status(500).json({ error: "Permission check error" });
    }
  };
}

/**
 * Whether the caller holds ANY of the given actions on a page (superusers always do).
 * Used where one endpoint serves several steps of a workflow — e.g. uploading an
 * attachment is part of both creating and editing a document, so a create-only
 * user must not be refused.
 */
async function hasAnyPageAction(req, pageKey, actions) {
  const role = (req.user?.role || "").toLowerCase();
  if (hasFullAccess(role)) return true;
  const userId = req.user?.userId ?? req.user?.id;
  if (!userId) return false;
  const target = String(pageKey).toLowerCase();
  const wanted = actions.map((x) => String(x).toLowerCase());
  const effective = await getEffectivePagePermissions(userId, req.user?.roleId);
  return effective.some(
    (right) =>
      String(right?.page || "").toLowerCase() === target &&
      Array.isArray(right?.actions) &&
      right.actions.some((x) => wanted.includes(String(x).toLowerCase())),
  );
}

function requireAnyPageAction(pageKey, actions) {
  return async (req, res, next) => {
    try {
      if (!req.user?.userId && !req.user?.id) return res.status(401).json({ error: "Invalid token - missing user id" });
      if (await hasAnyPageAction(req, pageKey, actions)) return next();
      return res.status(403).json(await deniedBody(pageKey, actions));
    } catch (err) {
      console.error("requireAnyPageAction check failed:", err);
      return res.status(500).json({ error: "Permission check error" });
    }
  };
}

// The page's right for what the request does: GET reads (view), POST creates, PUT / PATCH edit, DELETE deletes. For
// routes that belong to one page, so Role Rights decides who may use them (full-access roles always may).
const ACTION_OF_METHOD = { GET: "view", HEAD: "view", POST: "create", PUT: "edit", PATCH: "edit", DELETE: "delete" };
function pageRightByMethod(pageKey) {
  return (req, res, next) => {
    const action = ACTION_OF_METHOD[req.method] || "edit";
    return Array.isArray(pageKey)
      ? requireAnyPageRight(pageKey, action)(req, res, next)
      : requirePageRight(pageKey, action)(req, res, next);
  };
}

module.exports = { requirePageRight, requireAnyPageRight, requireAnyPageAction, hasAnyPageAction, pageRightByMethod, deniedBody };