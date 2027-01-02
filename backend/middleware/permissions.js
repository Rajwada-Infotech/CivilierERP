const { getPool, sql } = require("../db");
const { normalizeRole, hasFullAccess, isSuperAdmin } = require("./role");

// ─── IN-PROCESS PERMISSION CACHE ─────────────────────────────────────────────
const PERMISSION_CACHE_TTL_MS = 5 * 60 * 1000;

const permissionCache = (() => {
  const store = new Map();

  function key(roleId, module, subModule) {
    return `${roleId}:${module}:${subModule}`;
  }

  async function get(roleId, module, subModule) {
    const k = key(roleId, module, subModule);
    const entry = store.get(k);
    if (entry && Date.now() - entry.fetchedAt < PERMISSION_CACHE_TTL_MS) {
      return entry.row;
    }

    const pool = getPool();
    const result = await pool
      .request()
      .input("RoleId", sql.Int, roleId)
      .input("Module", sql.VarChar, module)
      .input("SubModule", sql.VarChar, subModule).query(`
        SELECT CanView, CanAdd, CanEdit, CanDelete
        FROM RoleRights
        WHERE RoleId = @RoleId
          AND Module = @Module
          AND SubModule = @SubModule
      `);

    const row = result.recordset[0] ?? null;
    store.set(k, { row, fetchedAt: Date.now() });
    return row;
  }

  function invalidateRole(roleId) {
    for (const k of store.keys()) {
      if (k.startsWith(`${roleId}:`)) store.delete(k);
    }
  }

  function invalidateAll() {
    store.clear();
  }

  return { get, invalidateRole, invalidateAll };
})();


const userPermissionCache = (() => {
  const store = new Map();

  async function get(userId) {
    const key = String(userId);
    const entry = store.get(key);
    if (entry && Date.now() - entry.fetchedAt < PERMISSION_CACHE_TTL_MS) {
      return entry.rights;
    }

    const pool = getPool();
    const result = await pool.request().input("UserId", sql.Int, Number(userId))
      .query(`
        SELECT RightsJson
        FROM dbo.UserPageRightsJson
        WHERE UserId = @UserId AND IsActive = 1
      `);

    let rights = [];
    try {
      const parsed = JSON.parse(result.recordset[0]?.RightsJson || "[]");
      rights = Array.isArray(parsed)
        ? parsed.filter(
            (r) => r && typeof r.page === "string" && r.page.trim().length > 0,
          )
        : [];
    } catch {
      rights = [];
    }

    store.set(key, { rights, fetchedAt: Date.now() });
    return rights;
  }

  function invalidateUser(userId) {
    store.delete(String(userId));
  }

  function invalidateAll() {
    store.clear();
  }

  return { get, invalidateUser, invalidateAll };
})();

const ACTION_TO_PAGE_ACTION = {
  CanView: "view",
  CanAdd: "create",
  CanEdit: "edit",
  CanDelete: "delete",
};

// ─── ACTION NAME NORMALIZATION ───────────────────────────────────────────────
// checkPermission() is meant to be called with the canonical "CanView" /
// "CanAdd" / "CanEdit" / "CanDelete" names (these are the literal RoleRights
// column names). Some route files (e.g. followupDemands.js, followupPayments.js)
// were written using a shorthand "read"/"write" vocabulary instead. Passing an
// unrecognized action string used to silently resolve to `undefined` in both
// `permission[action]` and `ACTION_TO_PAGE_ACTION[action]`, which always
// evaluates false — meaning those routes could NEVER be granted to anyone
// except the full-access roles (role.js hasFullAccess), no matter what an admin set in Role Rights or the
// Permission Editor. This map normalizes known shorthand to the canonical
// names so that bug class can't silently recur. Prefer fixing call sites to
// use the canonical names directly; this is a safety net, not a license to
// keep using shorthand.
const ACTION_ALIASES = {
  read: "CanView",
  view: "CanView",
  write: "CanEdit",
  create: "CanAdd",
  add: "CanAdd",
  edit: "CanEdit",
  update: "CanEdit",
  delete: "CanDelete",
  remove: "CanDelete",
};

function normalizeAction(action) {
  if (ACTION_TO_PAGE_ACTION[action]) return action;
  return ACTION_ALIASES[action] || action;
}

const PERMISSION_PAGE_KEYS = {
  // "type-of-doc" is the key TypeOfDocMaster.tsx actually checks today —
  // "document-type"/"typeofdoc" are older aliases for the same page kept
  // for compatibility. Missing "type-of-doc" here meant a saved grant for
  // this page could never resolve back to the key the live page checks.
  "admin:documenttype": ["type-of-doc", "document-type", "typeofdoc"],
  "engineering:boq": ["boq"],
  "engineering:dpr": ["dpr"],
  // Matches roles.js's ROLE_RIGHTS_PAGE_MAP submodule "EngineeringDashboard"
  // (not plain "Dashboard" — that would kebab down to bare "dashboard" as a
  // fallback candidate here, colliding with the Home page's own key).
  "engineering:engineeringdashboard": ["engineering-dashboard"],
  // Was ["engineering-dashboard", "work-done"] — "engineering-dashboard"
  // now saves under its own SubModule ("Dashboard", see roles.js's
  // ROLE_RIGHTS_PAGE_MAP), so it no longer belongs in the WorkDone bundle.
  // Leaving it here would still leak Engineering Dashboard access to any
  // *existing* RoleRights row saved under the old WorkDone pairing.
  "engineering:workdone": ["work-done"],
  "engineering:workorders": ["engineering-work-order", "work-order"],
  "finance:brs": ["brs"],
  "finance:dashboard": ["finance-dashboard"],
  "finance:expensebooking": ["expense-booking"],
  "finance:payments": ["new-payment", "payments"],
  "finance:receivedpayments": ["received-payment"],
  "finance:reports": ["reports"],
  // TrialBalance.tsx checks "trial-balance" specifically — was missing
  // here, so a granted permission never resolved back to it.
  "finance:transactions": ["trial-balance", "transactions"],
  "followup:agreements": ["followup-agreements"],
  "followup:applicants": ["followup-applicants", "followup-applications"],
  "followup:bookings": ["followup-bookings"],
  "followup:constructionupdates": ["followup-construction-updates"],
  "followup:handover": ["followup-handover"],
  "followup:noc": ["followup-noc"],
  "followup:salesdeed": ["followup-sales-deed"],
  "followup:unitselections": ["followup-unit-selections"],
  "material:customersaleorders": ["customer-sale-orders"],
  "material:grn": ["grn-master", "grns"],
  // Matches roles.js's ROLE_RIGHTS_PAGE_MAP submodule "MaterialDashboard"
  // (not plain "Dashboard" — same bare-"dashboard"-fallback collision with
  // the Home page's own key already fixed for Engineering Dashboard).
  "material:materialdashboard": ["material-dashboard"],
  "material:purchaseorders": ["purchase-orders"],
  "material:stockledger": ["stock-ledger"],
  "material:vehicleinout": ["vehicle-in-out"],
  "rights:menu": ["menu-rights", "admin_menu_rights"],
  "rights:rolemaster": ["roles"],
  // WidgetsRights.tsx checks "widgets-rights" — roles.js's ROLE_RIGHTS_PAGE_MAP
  // saves it as Module="Rights", SubModule="Widgets" (compact -> "widgets"),
  // which without this entry only ever produced the candidate "widgets",
  // never "widgets-rights" itself.
  "rights:widgets": ["widgets-rights"],
  "user control:manage users": ["users"],
  "useractivity:list": ["activity-browser", "user-activity"],
  "users:list": ["users"],
  "salesautomation:socialmedia": ["sa-social-media"],
  "salesautomation:campaigns": ["sa-campaigns"],
  "salesautomation:ads": ["sa-ads"],
};

function compact(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function kebab(value) {
  return String(value || "")
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[\s_]+/g, "-")
    .toLowerCase();
}

function getCandidatePageKeys(module, subModule) {
  const key = `${compact(module)}:${compact(subModule)}`;
  const mapped = PERMISSION_PAGE_KEYS[key] || [];
  const sub = kebab(subModule);
  const mod = kebab(module);
  const all = [...new Set([...mapped, sub, `${mod}-${sub}`])];
  return all;
}

async function getRolePagePermissions(roleId) {
  if (!roleId) return [];
  const pool = getPool();
  const result = await pool.request().input("RoleId", sql.Int, roleId).query(`
      SELECT Module, SubModule, CanView, CanAdd, CanEdit, CanDelete, CanPrint, CanExport, CanPostApproval
      FROM dbo.RoleRights
      WHERE RoleId = @RoleId
    `);

  const byPage = new Map();
  for (const row of result.recordset) {
    const actions = [];
    if (row.CanView) actions.push("view");
    if (row.CanAdd) actions.push("create");
    if (row.CanEdit) actions.push("edit");
    if (row.CanDelete) actions.push("delete");
    if (row.CanPrint) actions.push("print");
    if (row.CanExport) actions.push("export");
    if (row.CanPostApproval) actions.push("post-approval");
    if (actions.length === 0) continue;

    for (const page of getCandidatePageKeys(row.Module, row.SubModule)) {
      const existing = byPage.get(page) ?? new Set();
      actions.forEach((a) => existing.add(a));
      byPage.set(page, existing);
    }
  }

  return Array.from(byPage.entries()).map(([page, actions]) => ({
    page,
    actions: Array.from(actions),
  }));
}

// A per-user override REPLACES the role's grant for any page it touches —
// it is not unioned with it. If it were a union, unchecking an action in
// Custom User-wise mode (MenuRights.tsx) could never actually revoke
// anything the user's role already grants, since the role's entry for that
// same page would keep re-adding it. Only pages the user has never
// customized (no entry at all in their own UserPageRightsJson) fall back to
// the role baseline — that's the "overrides add on top of the role" case
// (extending access beyond it); restricting below it now works too.
function mergePagePermissions(rolePerms, userPerms) {
  const byPage = new Map();
  for (const entry of rolePerms || []) {
    const page = String(entry?.page || "").toLowerCase();
    if (!page) continue;
    const actions = Array.isArray(entry?.actions) ? entry.actions : [];
    byPage.set(page, new Set(actions.map((a) => String(a).toLowerCase())));
  }
  for (const entry of userPerms || []) {
    const page = String(entry?.page || "").toLowerCase();
    if (!page) continue;
    const actions = Array.isArray(entry?.actions) ? entry.actions : [];
    // Full override, not union — even an empty actions list here means
    // "this user's access to this page is explicitly none", not "unset".
    byPage.set(page, new Set(actions.map((a) => String(a).toLowerCase())));
  }
  return Array.from(byPage.entries()).map(([page, actions]) => ({
    page,
    actions: Array.from(actions),
  }));
}

function sanitizeUserRights(rawList) {
  if (!Array.isArray(rawList)) return [];
  const byPage = new Map();
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const page = String(item.page ?? "").trim().toLowerCase();
    if (!page) continue;
    const rawActions = Array.isArray(item.actions) ? item.actions : [];
    const actions = Array.from(
      new Set(
        rawActions
          .map((a) => String(a ?? "").trim().toLowerCase())
          .filter(Boolean),
      ),
    );
    byPage.set(page, { page, actions });
  }
  return Array.from(byPage.values());
}

async function getEffectivePagePermissions(userId, roleId) {
  const [rolePerms, userPerms] = await Promise.all([
    getRolePagePermissions(roleId),
    userPermissionCache.get(userId),
  ]);
  return mergePagePermissions(rolePerms, userPerms);
}

/**
 * Effective (role + per-user merged) check for a single page/action pair —
 * used by guardEdit()'s "post-approval" bypass so routes can ask "can this
 * user edit an already-Approved record on this page?" without duplicating
 * getEffectivePagePermissions' merge-and-scan logic at every call site.
 */
async function userHasEffectivePageRight(userId, roleId, pageKey, action) {
  if (!userId || !pageKey) return false;
  const effective = await getEffectivePagePermissions(userId, roleId);
  const targetPage = String(pageKey).toLowerCase();
  const targetAction = String(action).toLowerCase();
  return effective.some((right) => {
    const page = String(right?.page || "").toLowerCase();
    if (page !== targetPage) return false;
    const actions = Array.isArray(right?.actions)
      ? right.actions.map((item) => String(item).toLowerCase())
      : [];
    return actions.includes(targetAction);
  });
}

async function resolveUserOverrideForModule(userId, module, subModule, action) {
  if (!userId) return { hasOverride: false, allowed: false };
  const pageAction = ACTION_TO_PAGE_ACTION[normalizeAction(action)];
  if (!pageAction) return { hasOverride: false, allowed: false };

  const rights = await userPermissionCache.get(userId);
  if (!Array.isArray(rights) || rights.length === 0) {
    return { hasOverride: false, allowed: false };
  }

  const candidates = getCandidatePageKeys(module, subModule).map((page) =>
    String(page).toLowerCase(),
  );
  const byPage = new Map(
    rights.map((right) => [String(right?.page || "").toLowerCase(), right]),
  );

  // Prefer the canonical (first) page key when present so an explicit revoke
  // (actions: []) on the live key cannot be bypassed by a leftover legacy
  // alias entry in UserPageRightsJson (e.g. "document-type" vs "type-of-doc").
  let matched = null;
  for (const candidate of candidates) {
    if (byPage.has(candidate)) {
      matched = byPage.get(candidate);
      break;
    }
  }
  if (!matched) {
    return { hasOverride: false, allowed: false };
  }

  const actions = Array.isArray(matched?.actions)
    ? matched.actions.map((item) => String(item).toLowerCase())
    : [];
  return { hasOverride: true, allowed: actions.includes(pageAction) };
}

async function userHasPermission(userId, module, subModule, action) {
  const { allowed } = await resolveUserOverrideForModule(
    userId,
    module,
    subModule,
    action,
  );
  return allowed;
}


async function userHasPermissionByPage(userId, pageKey, action) {
  if (!userId || !pageKey) return false;
  const rights = await userPermissionCache.get(userId);
  if (!Array.isArray(rights) || rights.length === 0) return false;

  const targetPage = String(pageKey).toLowerCase();
  const targetAction = String(action).toLowerCase();

  return rights.some((right) => {
    const page = String(right && right.page || "").toLowerCase();
    if (page !== targetPage) return false;
    const actions = Array.isArray(right && right.actions)
      ? right.actions.map((item) => String(item).toLowerCase())
      : [];
    return actions.includes(targetAction);
  });
}
// "CanEdit" on Material / Purchase Order -> a sentence naming both, for the 403.
const denied = (module, subModule, action) => {
  const right = String(action || "").replace(/^Can/i, "") || "View";
  const where = [subModule, module].filter(Boolean).join(" in ");
  return {
    error: `You don't have the "${right}" right on ${where || "this page"}. Ask your admin to give it to your role in Role Rights.`,
    code: "NO_PAGE_RIGHT",
  };
};
// Set only by middleware/reportRights.js, on a GET whose report right it has already checked: the list behind a report then
// does not ask for its page's right too. A Symbol cannot come from a request.
const REPORT_CALL = Symbol("report-call");

const checkPermission = (module, subModule, action = "CanView") => {
  return async (req, res, next) => {
    if (req[REPORT_CALL] === true) return next();
    try {
      const roleId = req.user?.roleId;
      const role = normalizeRole(req.user?.role);
      const userId = req.user?.userId ?? req.user?.id;
      const normalizedAction = normalizeAction(action);

      if (!roleId) {
        return res
          .status(401)
          .json({ error: "Invalid token - missing roleId" });
      }

      // Super users bypass permission checks
      if (hasFullAccess(role)) return next();

      // Per-user overrides take precedence over RoleRights (including explicit
      // revokes with actions: []), matching getEffectivePagePermissions.
      const override = await resolveUserOverrideForModule(
        userId,
        module,
        subModule,
        normalizedAction,
      );
      if (override.hasOverride) {
        if (override.allowed) return next();
        return res.status(403).json(denied(module, subModule, normalizedAction));
      }

      const permission = await permissionCache.get(roleId, module, subModule);

      if (permission && Number(permission[normalizedAction]) === 1) {
        return next();
      }

      return res.status(403).json(denied(module, subModule, normalizedAction));
    } catch (err) {
      console.error("Permission check failed:", err);
      res.status(500).json({ error: "Permission check error" });
    }
  };
};

/**
 * Convenience wrapper for the 7 guardEdit()-gated routes: "can this request's
 * user edit an already-Approved record on pageKey?" The super admin always
 * can; everyone else, admins and DBAs included, needs the "post-approval"
 * action granted via Menu Rights / Post-approval rights (role baseline merged
 * with their own overrides).
 */
async function resolveAllowPostApproval(req, pageKey) {
  if (isSuperAdmin(req.user?.role)) return true;
  const userId = req.user?.userId ?? req.user?.id;
  const keys = Array.isArray(pageKey) ? pageKey : [pageKey];
  for (const key of keys) {
    if (await userHasEffectivePageRight(userId, req.user?.roleId, key, "post-approval")) {
      return true;
    }
  }
  return false;
}

/**
 * For an edit route whose record is Approved: null when this person may edit it (the post-approval right on the
 * document's page), else the reason to answer (403). Admin > Post-approval rights is where the right is given.
 */
async function postApprovalRefusal(req, pageKey, label) {
  if (await resolveAllowPostApproval(req, pageKey)) return null;
  return `This ${label} is approved. To edit it you need the post-approval right on it: ask your admin to turn it on in Post-approval rights.`;
}

module.exports = {
  checkPermission,
  REPORT_CALL,
  permissionCache,
  userPermissionCache,
  getEffectivePagePermissions,
  getRolePagePermissions,
  getCandidatePageKeys,
  userHasPermissionByPage,
  userHasEffectivePageRight,
  resolveAllowPostApproval,
  postApprovalRefusal,
  hasFullAccess,
  sanitizeUserRights,
};