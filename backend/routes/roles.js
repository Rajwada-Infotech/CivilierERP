const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const {
  checkPermission,
  permissionCache,
  userPermissionCache,
  getCandidatePageKeys,
} = require("../middleware/permissions");
const { fullAccessOnly, hasFullAccess } = require("../middleware/role");
const { clearUserAuthCache } = require("../middleware/auth");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion, invalidateUserSession } = require("../redis");
const { validateBody } = require("../middleware/validateRequest");
const {
  roleMasterCreateSchema,
  roleMasterUpdateSchema,
} = require("../validation/roleMasterSchemas");

const cleanStr = (v, len = 255) => {
  if (!v || String(v).trim() === "") return null;
  return String(v).trim().slice(0, len);
};

// ─── ROLE RIGHTS ↔ PAGE KEY MAP ───────────────────────────────────────────────
// Single source of truth for translating between the page keys the Permission
// Editor / Role Rights UI sends and the exact {Module, SubModule} pair each
// route actually checks via checkPermission()/checkPermissionForMethod().
//
// Previously this list only covered 6 page keys; every other page (e.g.
// "engineering-work-order") fell back to `page.replace(/-/g, " ")` for BOTH
// Module and SubModule — producing values like Module="engineering work
// order" that never match any route's real check (Engineering/WorkOrders),
// so granting that right from the UI silently did nothing and the page kept
// 403'ing. This map is built directly from a grep of every checkPermission /
// checkPermissionForMethod call in routes/, so it reflects what's actually
// enforced.
const ROLE_RIGHTS_PAGE_MAP = {
  "type-of-doc": { module: "Admin", submodule: "DocumentType" },
  "document-type": { module: "Admin", submodule: "DocumentType" },
  typeofdoc: { module: "Admin", submodule: "DocumentType" },
  boq: { module: "Engineering", submodule: "BOQ" },
  "engineering-boq": { module: "Engineering", submodule: "BOQ" },
  "work-done": { module: "Engineering", submodule: "WorkDone" },
  // Was submodule: "WorkDone" — same {Module,SubModule} pair as "work-done"
  // above, so the two collapsed into one RoleRights row: granting Work
  // Done always silently also granted the Engineering Dashboard (and vice
  // versa), with no way to give one without the other. They're genuinely
  // distinct, separately-checked pages (EngineeringDashboard.tsx only
  // checks "engineering-dashboard"; WorkOrderMaster/WorkDone pages never
  // check it) — own submodule so they save as separate rows. Using plain
  // "Dashboard" here would kebab down to bare "dashboard" as a fallback
  // candidate in getCandidatePageKeys, colliding with the Home page's own
  // key — "EngineeringDashboard" avoids that entirely.
  "engineering-dashboard": { module: "Engineering", submodule: "EngineeringDashboard" },
  dpr: { module: "Engineering", submodule: "DPR" },
  "engineering-work-order": { module: "Engineering", submodule: "WorkOrders" },
  "work-order": { module: "Engineering", submodule: "WorkOrders" },
  brs: { module: "Finance", submodule: "BRS" },
  "expense-booking": { module: "Finance", submodule: "ExpenseBooking" },
  "new-payment": { module: "Finance", submodule: "Payments" },
  payments: { module: "Finance", submodule: "Payments" },
  "received-payment": { module: "Finance", submodule: "ReceivedPayments" },
  reports: { module: "Finance", submodule: "Reports" },
  "trial-balance": { module: "Finance", submodule: "Transactions" },
  transactions: { module: "Finance", submodule: "Transactions" },
  "followup-agreement-workflow": {
    module: "Followup",
    submodule: "AgreementWorkflow",
  },
  "followup-agreements": { module: "Followup", submodule: "Agreements" },
  "followup-construction-updates": {
    module: "Followup",
    submodule: "ConstructionUpdates",
  },
  "followup-escalation": { module: "Followup", submodule: "Escalation" },
  "followup-handover": { module: "Followup", submodule: "Handover" },
  "followup-legal-milestones": {
    module: "Followup",
    submodule: "LegalMilestones",
  },
  "followup-noc": { module: "Followup", submodule: "NOC" },
  "followup-possession-notice": {
    module: "Followup",
    submodule: "PossessionNotice",
  },
  "followup-pre-possession": { module: "Followup", submodule: "PrePossession" },
  "followup-sales-deed": { module: "Followup", submodule: "SalesDeed" },
  "followup-unit-selections": {
    module: "Followup",
    submodule: "UnitSelections",
  },
  "followup-unit-selection": {
    module: "Followup",
    submodule: "UnitSelections",
  },
  "grn-master": { module: "Material", submodule: "GRN" },
  grns: { module: "Material", submodule: "GRN" },
  "purchase-orders": { module: "Material", submodule: "PurchaseOrders" },
  "vehicle-in-out": { module: "Material", submodule: "VehicleInOut" },
  "stock-ledger": { module: "Material", submodule: "StockLedger" },
  "customer-sale-orders": { module: "Material", submodule: "CustomerSaleOrders" },
  // Must match routes/materialDashboard.js's own
  // checkPermissionForMethod("Material", "MaterialDashboard") exactly - that
  // middleware does a raw RoleRights.Module/SubModule lookup with no
  // page-key translation. Without this explicit entry, the naive fallback
  // would save Module=SubModule="material dashboard" (one merged lowercase
  // string), which never matches - Material Dashboard's route guard would
  // pass (page-key system) but its data endpoint would still 403.
  "material-dashboard": { module: "Material", submodule: "MaterialDashboard" },
  "menu-rights": { module: "Rights", submodule: "Menu" },
  admin_menu_rights: { module: "Rights", submodule: "Menu" },
  // Was { module: "Rights", submodule: "Menu" } — collided with menu-rights/
  // admin_menu_rights above (same Module_SubModule pair), so
  // getCandidatePageKeys (middleware/permissions.js) could only ever
  // resolve the saved grant back to "menu-rights", never to "roles" itself
  // — granting Role Master access via Menu Rights silently did nothing.
  // "RoleMaster" matches the existing PERMISSION_PAGE_KEYS["rights:rolemaster"]
  // entry, which was already sitting there unused for exactly this pairing.
  roles: { module: "Rights", submodule: "RoleMaster" },
  "widgets-rights": { module: "Rights", submodule: "Widgets" },
  "activity-browser": { module: "UserActivity", submodule: "List" },
  "user-activity": { module: "UserActivity", submodule: "List" },
  users: { module: "Users", submodule: "List" },
};

// Reverse lookup (Module_SubModule -> page key) for GET, built from the same
// map above so the read and write directions can never drift apart again.
const ROLE_RIGHTS_REVERSE_MAP = {};
for (const [page, { module, submodule }] of Object.entries(
  ROLE_RIGHTS_PAGE_MAP,
)) {
  const key = `${module}_${submodule}`;
  if (!ROLE_RIGHTS_REVERSE_MAP[key]) ROLE_RIGHTS_REVERSE_MAP[key] = page; // first match wins
}

const ROLE_RIGHT_ACTIONS = {
  CanView: "view", CanAdd: "create", CanEdit: "edit", CanDelete: "delete", CanPrint: "print", CanExport: "export", CanPostApproval: "post-approval",
};

/**
 * A role's rows by the page each is for: Map(page key -> { rows, actions }). Rows come as the page key itself
 * ("crm-noc"), as a page saved here ("item master"), as a pair from the map above, or as a module and a short name
 * ("Maintenance" + "bills" is the page maintenance-bills, "Loan" + "dashboard" is loan-dashboard and not Home).
 */
async function roleRightsByPage(request, roleId) {
  const rows = (await request().input("RoleId", sql.Int, roleId).query(`
    SELECT Id, Module, SubModule, CanView, CanAdd, CanEdit, CanDelete, CanPrint, CanExport, CanPostApproval
    FROM dbo.RoleRights WHERE RoleId = @RoleId
  `)).recordset;
  const known = new Set((await request().query("SELECT PageKey FROM dbo.PageDefinitions")).recordset.map((p) => String(p.PageKey).toLowerCase()));
  const byPage = new Map();
  for (const row of rows) {
    const module = String(row.Module || "").trim();
    const sub = String(row.SubModule || "").trim() || module;
    if (!sub) continue;
    const [short, full] = getCandidatePageKeys(module, sub).slice(-2);
    const page = ROLE_RIGHTS_REVERSE_MAP[`${module}_${sub}`] || (full && known.has(full) ? full : short);
    const entry = byPage.get(page) ?? { rows: [], actions: new Set() };
    entry.rows.push(row);
    for (const [column, action] of Object.entries(ROLE_RIGHT_ACTIONS)) if (Number(row[column]) === 1) entry.actions.add(action);
    byPage.set(page, entry);
  }
  return byPage;
}

function generateRoleCode(rName) {
  if (!rName) return null;
  const words = rName
    .trim()
    .split(/\s+/)
    .filter((w) => w);
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words
    .map((w) => w[0])
    .join("")
    .slice(0, 5)
    .toUpperCase();
}

// GET LIST (minimal) — for dropdowns; only requires a valid token
// Returns RId + RName so any authenticated user can populate a role select.
router.get(
  "/list",
  authMiddleware,
  cache("roles:list", 120),
  async (req, res) => {
    try {
      const pool = getPool();
      const result = await pool.request().query(`
      SELECT RId, RName FROM dbo.Role ORDER BY RName ASC
    `);
      res.json(result.recordset);
    } catch (err) {
      console.error("GET ROLES LIST ERROR:", err);
      res
        .status(500)
        .json({ error: "Failed to fetch roles list", message: err.message });
    }
  },
);

// GET ALL (full detail) — admin only, used by Role Master page
router.get(
  "/",
  authMiddleware,
  checkPermission("Rights", "Menu", "CanView"),
  cache("roles", 120),
  async (req, res) => {
    try {
      const pool = getPool();
      const result = await pool.request().query(`
      SELECT RId, RName, RCode, RDesc, RCreatedBy, RCreatedAt,
             RUpdatedBy, RUpdatedAt, RApprovedBy, RApprovedAt
      FROM dbo.Role ORDER BY RId DESC
    `);
      res.json(result.recordset);
    } catch (err) {
      console.error("GET ROLES ERROR:", err);
      res
        .status(500)
        .json({ error: "Failed to fetch roles", message: err.message });
    }
  },
);

// CREATE
router.post(
  "/",
  authMiddleware,
  fullAccessOnly,
  validateBody(roleMasterCreateSchema),
  async (req, res) => {
    const { RName, RDesc } = req.body;

    try {
      const userEmail = req.user?.name || String(req.user?.id || "system"); // ✅ email
      const pool = getPool();
      const cleanName = RName.trim();
      const rCode = generateRoleCode(cleanName);

      const existing = await pool
        .request()
        .input("RName", sql.NVarChar(100), cleanName)
        .query("SELECT COUNT(*) as cnt FROM dbo.Role WHERE RName = @RName");
      if (existing.recordset[0].cnt > 0)
        return res.status(400).json({ error: "Role Name must be unique" });

      const result = await pool
        .request()
        .input("RName", sql.NVarChar(100), cleanName)
        .input("RCode", sql.NVarChar(20), rCode)
        .input("RDesc", sql.NVarChar(255), cleanStr(RDesc))
        .input("RCreatedBy", sql.NVarChar(100), userEmail) // ✅ was NVarChar(50) with integer string
        .query(`
        INSERT INTO dbo.Role (RName, RCode, RDesc, RCreatedBy)
        OUTPUT INSERTED.*
        VALUES (@RName, @RCode, @RDesc, @RCreatedBy)
      `);

      // Invalidate cached GET /api/roles and /api/roles/list so the new
      // row is visible immediately instead of waiting out the cache TTL.
      await bumpCacheVersion("roles");
      await bumpCacheVersion("roles:list");

      res.status(201).json(result.recordset[0]);
    } catch (err) {
      console.error("CREATE ROLE ERROR:", err);
      res
        .status(500)
        .json({ error: "Failed to create role", message: err.message });
    }
  },
);

// UPDATE
router.put(
  "/:id",
  authMiddleware,
  fullAccessOnly,
  validateBody(roleMasterUpdateSchema),
  async (req, res) => {
    const { id } = req.params;
    const { RName, RDesc } = req.body;
    const userEmail = req.user?.name || String(req.user?.id || "system"); // ✅ email

    try {
      const roleId = parseId(id);
      if (!roleId) return res.status(400).json({ error: "Invalid roleId" });
      const pool = getPool();
      let nameChanged = false;
      if (RName?.trim()) {
        const cleanName = RName.trim();
        const prevRow = await pool
          .request()
          .input("id", sql.Int, roleId)
          .query("SELECT RName FROM dbo.Role WHERE RId = @id");
        if (!prevRow.recordset.length) {
          return res.status(404).json({ error: "Role not found" });
        }
        nameChanged =
          String(prevRow.recordset[0].RName || "").trim().toLowerCase() !==
          cleanName.toLowerCase();

        const existing = await pool
          .request()
          .input("RName", sql.NVarChar(100), cleanName)
          .input("id", sql.Int, roleId)
          .query(
            "SELECT COUNT(*) as cnt FROM dbo.Role WHERE RName = @RName AND RId != @id",
          );
        if (existing.recordset[0].cnt > 0)
          return res.status(400).json({ error: "Role Name must be unique" });

        const rCode = generateRoleCode(cleanName);
        await pool
          .request()
          .input("RId", sql.Int, roleId)
          .input("RName", sql.NVarChar(100), cleanName)
          .input("RCode", sql.NVarChar(20), rCode)
          .input("RDesc", sql.NVarChar(255), cleanStr(RDesc))
          .input("RUpdatedBy", sql.NVarChar(100), userEmail) // ✅ email
          .query(`
          UPDATE dbo.Role SET
            RName=@RName, RCode=@RCode, RDesc=@RDesc,
            RUpdatedBy=@RUpdatedBy, RUpdatedAt=SYSDATETIME()
          WHERE RId=@RId
        `);
      } else if (RDesc !== undefined) {
        const upd = await pool
          .request()
          .input("RId", sql.Int, roleId)
          .input("RDesc", sql.NVarChar(255), cleanStr(RDesc))
          .input("RUpdatedBy", sql.NVarChar(100), userEmail) // ✅ email
          .query(`
          UPDATE dbo.Role SET RDesc=@RDesc, RUpdatedBy=@RUpdatedBy, RUpdatedAt=SYSDATETIME()
          WHERE RId=@RId
        `);
        if (upd.rowsAffected[0] === 0) {
          return res.status(404).json({ error: "Role not found" });
        }
      }

      // If the role name changed (which may grant/revoke privileged status or
      // update live session role labels), flush permission & auth caches for
      // users holding this role and notify their active sessions immediately.
      if (nameChanged) {
        permissionCache.invalidateRole(roleId);
        try {
          const affected = await pool
            .request()
            .input("RoleId", sql.Int, roleId)
            .query("SELECT id FROM dbo.users WHERE RoleId = @RoleId");
          for (const row of affected.recordset) {
            userPermissionCache.invalidateUser(row.id);
            if (typeof clearUserAuthCache === "function") clearUserAuthCache(row.id);
            invalidateUserSession?.(row.id)?.catch?.(() => {});
          }
        } catch {
          /* non-fatal — cache TTLs cover fallback */
        }
        try {
          require("../socket").getIo().to(`role:${roleId}`).emit("permissions:updated");
        } catch {
          /* socket.io not initialized — no-op */
        }
      }

      // Invalidate cached GET /api/roles and /api/roles/list so the update
      // is visible immediately instead of waiting out the cache TTL.
      await bumpCacheVersion("roles");
      await bumpCacheVersion("roles:list");

      res.json({ success: true, message: "Role updated successfully" });
    } catch (err) {
      console.error("UPDATE ROLE ERROR:", err);
      res
        .status(500)
        .json({ error: "Failed to update role", message: err.message });
    }
  },
);

// DELETE
router.delete(
  "/:id",
  authMiddleware,
  fullAccessOnly,
  async (req, res) => {
    let transaction;
    try {
      const roleId = parseId(req.params.id);
      if (!roleId) return res.status(400).json({ error: "Invalid roleId" });

      const pool = getPool();
      const targetRow = await pool
        .request()
        .input("RId", sql.Int, roleId)
        .query("SELECT RName FROM dbo.Role WHERE RId = @RId");
      if (!targetRow.recordset.length) {
        return res.status(404).json({ error: "Role not found" });
      }
      if (hasFullAccess(targetRow.recordset[0].RName)) {
        return res
          .status(403)
          .json({ error: "Cannot delete a system privileged role" });
      }

      const usersRes = await pool
        .request()
        .input("RId", sql.Int, roleId)
        .query("SELECT COUNT(*) AS cnt FROM dbo.users WHERE RoleId = @RId");
      const assignedCount = usersRes.recordset[0]?.cnt ?? 0;
      if (assignedCount > 0) {
        return res.status(409).json({
          error: `Role is assigned to ${assignedCount} user${assignedCount === 1 ? "" : "s"} and cannot be deleted`,
        });
      }

      transaction = new sql.Transaction(pool);
      await transaction.begin();

      await new sql.Request(transaction)
        .input("RId", sql.Int, roleId)
        .query("DELETE FROM dbo.RoleRights WHERE RoleId = @RId");
      await new sql.Request(transaction)
        .input("RId", sql.Int, roleId)
        .query("DELETE FROM dbo.RoleWidgetRights WHERE RoleId = @RId");
      const del = await new sql.Request(transaction)
        .input("RId", sql.Int, roleId)
        .query("DELETE FROM dbo.Role WHERE RId = @RId");

      if (del.rowsAffected[0] === 0) {
        await transaction.rollback();
        return res.status(404).json({ error: "Role not found" });
      }

      await transaction.commit();

      permissionCache.invalidateRole(roleId);

      // Invalidate cached GET /api/roles and /api/roles/list so the
      // deletion is reflected immediately instead of waiting out the TTL.
      await bumpCacheVersion("roles");
      await bumpCacheVersion("roles:list");

      res.json({ success: true, message: "Role deleted successfully" });
    } catch (err) {
      if (transaction) {
        try {
          await transaction.rollback();
        } catch {
          /* ignore rollback errors */
        }
      }
      console.error("DELETE ROLE ERROR:", err);
      res
        .status(500)
        .json({ error: "Failed to delete role", message: err.message });
    }
  },
);

// GET ROLE RIGHTS
router.get(
  "/:roleId/rights",
  authMiddleware,
  checkPermission("Rights", "Menu", "CanView"),
  async (req, res) => {
  try {
    const pool = getPool();
    const byPage = await roleRightsByPage(() => pool.request(), parseInt(req.params.roleId));
    const frontendRights = [...byPage]
      .filter(([, { actions }]) => actions.size > 0)
      .map(([page, { actions }]) => ({ page, actions: [...actions] }));

    return res.json(frontendRights);
  } catch (err) {
    console.error("GET RIGHTS ERROR:", err);
    return res.status(500).json({ error: "Failed to fetch rights" });
  }
});

const ADMIN_PROTECTED_PAGES = new Set([
  "menu-rights",
  "widget-rights",
  "widgets-rights",
  "fin-year-rights",
  "approval-setup",
  "post-approval-rights",
  "project-access",
  "page-definitions",
  "users",
  "role-master",
  "roles",
  "dba-control-panel",
  "dba-ads",
  "dba-reminders",
  "dba-payment-logs",
  "dba-dashboard",
  "dba-profile",
  "dba-gl-posting-failures",
]);

// SET ROLE RIGHTS
router.post(
  "/:roleId/rights",
  authMiddleware,
  checkPermission("Rights", "Menu", "CanEdit"),
  async (req, res) => {
  let transaction;
  try {
    const roleId = parseId(req.params.roleId);
    if (!roleId) return res.status(400).json({ error: "Invalid roleId" });
    const { pagePermissions } = req.body;
    if (!Array.isArray(pagePermissions)) {
      return res.status(400).json({ error: "pagePermissions must be an array" });
    }

    const pool = getPool();
    if (!hasFullAccess(req.user?.role)) {
      if (Number(req.user?.roleId) === roleId) {
        return res
          .status(403)
          .json({ error: "Cannot modify your own role's rights" });
      }
      const targetRole = await pool
        .request()
        .input("RoleId", sql.Int, roleId)
        .query("SELECT RName FROM dbo.Role WHERE RId = @RoleId");
      if (targetRole.recordset[0] && hasFullAccess(targetRole.recordset[0].RName)) {
        return res
          .status(403)
          .json({ error: "Cannot modify a privileged role's rights" });
      }
      const touchesProtected = pagePermissions.some(
        (p) =>
          p &&
          Array.isArray(p.actions) &&
          p.actions.length > 0 &&
          ADMIN_PROTECTED_PAGES.has(String(p.page ?? "").trim().toLowerCase()),
      );
      if (touchesProtected) {
        return res
          .status(403)
          .json({ error: "Cannot grant admin-only pages without full access" });
      }
    }

    // Deduplicate pagePermissions by page key (last entry wins)
    const deduped = new Map();
    for (const permission of pagePermissions) {
      if (!permission || typeof permission !== "object") continue;
      const page = String(permission.page ?? "").trim().toLowerCase();
      if (!page) continue;
      const actions = Array.isArray(permission.actions)
        ? Array.from(new Set(permission.actions.map((a) => String(a ?? "").trim().toLowerCase()).filter(Boolean)))
        : [];
      if (actions.length === 0) {
        deduped.delete(page);
        continue;
      }
      deduped.set(page, { page, actions });
    }

    transaction = new sql.Transaction(pool);
    await transaction.begin();

    // Only what changed is written. A right that stays keeps its rows untouched, and a changed one keeps the module and
    // name it is stored under, because some routes look those up as they are.
    const existing = await roleRightsByPage(() => new sql.Request(transaction), roleId);
    const writes = [];
    for (const permission of deduped.values()) {
      const held = existing.get(permission.page);
      if (held && held.actions.size === permission.actions.length && permission.actions.every((a) => held.actions.has(a))) {
        existing.delete(permission.page);
        continue;
      }
      const name = permission.page.replace(/-/g, " ");
      const mappings = held
        ? held.rows.map((r) => ({ module: r.Module, submodule: r.SubModule }))
        : [ROLE_RIGHTS_PAGE_MAP[permission.page] || { module: name, submodule: name }];
      for (const mapping of mappings) writes.push({ permission, mapping });
    }
    for (const row of [...existing.values()].flatMap((held) => held.rows)) {
      await new sql.Request(transaction).input("Id", sql.Int, row.Id).query("DELETE FROM dbo.RoleRights WHERE Id=@Id");
    }

    for (const { permission, mapping } of writes) {
      const actions = permission.actions;

      // Defensive coercion — a malformed/blank Module or SubModule here
      // (e.g. from a stale/empty PageKey) is what was crashing the whole
      // save with a tedious TDS "invalid data length" error on @Module,
      // taking every other page's rights down with it. Coerce to a safe
      // non-empty string instead of trusting the mapping blindly, and log
      // loudly so the source PageDefinitions row can still be found and
      // fixed properly.
      const moduleVal = String(mapping.module ?? "").trim().slice(0, 100) || "General";
      const submoduleVal = String(mapping.submodule ?? "").trim().slice(0, 100) || "General";
      if (moduleVal === "General" || submoduleVal === "General") {
        console.warn("SAVE RIGHTS: coerced blank Module/SubModule", {
          page: permission.page,
          mapping,
        });
      }

      try {
        await new sql.Request(transaction)
          .input("RoleId", sql.Int, roleId)
          .input("Module", sql.NVarChar(100), moduleVal)
          .input("SubModule", sql.NVarChar(100), submoduleVal)
          .input("CanView", sql.Bit, actions.includes("view") ? 1 : 0)
          .input("CanAdd", sql.Bit, actions.includes("create") ? 1 : 0)
          .input("CanEdit", sql.Bit, actions.includes("edit") ? 1 : 0)
          .input("CanDelete", sql.Bit, actions.includes("delete") ? 1 : 0)
          .input("CanPrint", sql.Bit, actions.includes("print") ? 1 : 0)
          .input("CanExport", sql.Bit, actions.includes("export") ? 1 : 0)
          .input("CanPostApproval", sql.Bit, actions.includes("post-approval") ? 1 : 0).query(`
            INSERT INTO dbo.RoleRights
              (RoleId, Module, SubModule, CanView, CanAdd, CanEdit, CanDelete, CanPrint, CanExport, CanPostApproval)
            VALUES
              (@RoleId, @Module, @SubModule, @CanView, @CanAdd, @CanEdit, @CanDelete, @CanPrint, @CanExport, @CanPostApproval)
          `);
      } catch (rowErr) {
        console.error("SAVE RIGHTS: row insert failed", {
          page: permission.page,
          moduleVal,
          submoduleVal,
          actions,
        });
        throw rowErr;
      }
    }

    await transaction.commit();

    // Invalidate in-process permission cache for this role so the change
    // is effective immediately without waiting for the 5-minute TTL.
    try {
      const { permissionCache } = require("../middleware/permissions");
      permissionCache.invalidateRole(roleId);
    } catch {
      /* permissions module not loaded yet — no-op */
    }

    // Push to every currently-connected user holding this role so their
    // session refreshes pagePermissions immediately instead of waiting on
    // the client's periodic poll (or requiring a re-login) to pick up the
    // change. Server-side enforcement (checkPermission) is already instant
    // via the cache invalidation above — this closes the same gap on the
    // client-rendered sidebar/menu.
    try {
      require("../socket").getIo().to(`role:${roleId}`).emit("permissions:updated");
    } catch {
      /* socket.io not initialized (e.g. tests) — no-op */
    }

    return res.json({ success: true });
  } catch (err) {
    console.error("SAVE RIGHTS ERROR:", err);
    // The transaction was never rolled back on failure here — on SQL
    // Server, an unrolled-back Transaction object holds onto its
    // dedicated pool connection until it's explicitly committed or rolled
    // back, so a failed save silently leaked one connection from the pool
    // every time this crashed. Roll back defensively (no-op if the
    // transaction was never opened, e.g. a failure before `.begin()`).
    if (transaction) {
      try {
        await transaction.rollback();
      } catch (rollbackErr) {
        console.error("SAVE RIGHTS: rollback failed", rollbackErr.message);
      }
    }
    return res.status(500).json({ error: "Failed to save rights" });
  }
});

module.exports = router;