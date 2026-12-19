const express = require("express");
const { fullAccessOnly } = require("../middleware/role");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const allowRoles = require("../middleware/role");
const {
  userPermissionCache,
  getEffectivePagePermissions,
  getRolePagePermissions,
  sanitizeUserRights,
} = require("../middleware/permissions");

const adminOnly = fullAccessOnly;

// GET non-admin users for dropdown. ?admins=1 adds admins and DBAs (Post-approval rights: they need that right given too).
// NOTE: role column was dropped in migration 006; now derived via RoleId → dbo.Role join
router.get("/users", authMiddleware, adminOnly, async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool.request().query(`
      SELECT u.id, u.name, u.RoleId AS roleId, ISNULL(r.RName, 'user') AS role
      FROM dbo.users u
      LEFT JOIN dbo.Role r ON u.RoleId = r.RId
      WHERE ISNULL(u.discontinue, 0) = 0
        AND LOWER(REPLACE(REPLACE(ISNULL(r.RName, ''), ' ', '_'), '-', '_')) NOT IN ('super_admin', 'sa', 'superadmin'${req.query.admins === "1" ? "" : ", 'admin', 'dba'"})
      ORDER BY u.name
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch users" });
  }
});

// GET own permissions -- any authenticated user can fetch their own.
// Merges role-level RoleRights with any per-user UserPageRightsJson overrides,
// so a user whose access comes entirely from their role (no override row)
// still sees their actual accessible pages instead of an empty list.
router.get("/my", authMiddleware, async (req, res) => {
  try {
    const userId = req.user?.userId ?? req.user?.id;
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    // A view-only Employee Portal session carries the viewer's user id: never hand it the viewer's own role and rights.
    if (req.user?.viewAs != null) return res.json({ rightsJson: [], roleId: req.user.roleId ?? null, role: req.user.role || "employee portal" });
    let roleId = req.user?.roleId;
    let role = req.user?.role ? allowRoles.normalizeRole(req.user.role) : undefined;
    try {
      const roleRow = await getPool()
        .request()
        .input("UserId", sql.Int, parseInt(userId))
        .query(`SELECT RoleId FROM dbo.users WHERE id = @UserId`);
      if (roleRow.recordset[0]?.RoleId != null) {
        roleId = roleRow.recordset[0].RoleId;
      }
      if (roleId != null) {
        const nameRow = await getPool()
          .request()
          .input("RoleId", sql.Int, parseInt(roleId))
          .query(`SELECT RName FROM dbo.Role WHERE RId = @RoleId`);
        if (nameRow.recordset[0]?.RName) {
          role = allowRoles.normalizeRole(nameRow.recordset[0].RName);
        }
      }
    } catch {
      /* fallback to JWT roleId / role if DB lookup unavailable */
    }
    const rightsJson = await getEffectivePagePermissions(
      parseInt(userId),
      roleId,
    );
    res.json({ rightsJson, roleId, role });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch own permissions" });
  }
});

// GET permissions for editing (raw per-user overrides only — this is what
// the Permission Editor loads and re-saves via PUT below, so it must stay
// the literal UserPageRightsJson row, not the merged effective view).
router.get("/:userId", authMiddleware, adminOnly, async (req, res) => {
  try {
    const pool = getPool();
    const result = await pool
      .request()
      .input("UserId", sql.Int, parseInt(req.params.userId)).query(`
        SELECT RightsJson
        FROM dbo.UserPageRightsJson
        WHERE UserId = @UserId AND IsActive = 1
      `);

    const row = result.recordset[0];
    let rightsJson = [];
    try {
      rightsJson = row?.RightsJson ? JSON.parse(row.RightsJson) : [];
    } catch (e) {}

    res.json({ rightsJson });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch permissions" });
  }
});

// GET a user's full effective access (their role's RoleRights merged with
// their personal UserPageRightsJson overrides) — for admins inspecting what
// a user can actually access, e.g. from the Users list or a user's profile.
router.get(
  "/:userId/effective",
  authMiddleware,
  adminOnly,
  async (req, res) => {
    try {
      const pool = getPool();
      const roleRow = await pool
        .request()
        .input("UserId", sql.Int, parseInt(req.params.userId))
        .query(`SELECT RoleId FROM dbo.users WHERE id = @UserId`);
      const roleId = roleRow.recordset[0]?.RoleId;

      const [rightsJson, roleRightsJson] = await Promise.all([
        getEffectivePagePermissions(parseInt(req.params.userId), roleId),
        getRolePagePermissions(roleId),
      ]);

      res.json({ rightsJson, roleRightsJson });
    } catch (err) {
      res.status(500).json({ error: "Failed to fetch effective permissions" });
    }
  },
);

// SAVE permissions
router.put("/:userId", authMiddleware, adminOnly, async (req, res) => {
  const { rightsJson } = req.body;
  if (!Array.isArray(rightsJson)) {
    return res.status(400).json({ error: "rightsJson must be an array" });
  }

  try {
    const pool = getPool();
    const sanitized = sanitizeUserRights(rightsJson);
    const jsonString = JSON.stringify(sanitized);

    await pool
      .request()
      .input("UserId", sql.Int, parseInt(req.params.userId))
      .input("RightsJson", sql.NVarChar(sql.MAX), jsonString).query(`
        MERGE dbo.UserPageRightsJson AS target
        USING (VALUES (@UserId, @RightsJson)) AS source (UserId, RightsJson)
        ON target.UserId = source.UserId
        WHEN MATCHED THEN
          UPDATE SET RightsJson = source.RightsJson, UpdatedAt = GETDATE(), IsActive = 1
        WHEN NOT MATCHED THEN
          INSERT (UserId, RightsJson, IsActive, CreatedAt, UpdatedAt)
          VALUES (source.UserId, source.RightsJson, 1, GETDATE(), GETDATE());
      `);

    userPermissionCache.invalidateUser(req.params.userId);

    // Push to this specific user's active session(s) so their sidebar/menu
    // refreshes immediately rather than waiting on the periodic client poll
    // (or a re-login) to notice the change. Mirrors the role-level push in
    // routes/roles.js's SET ROLE RIGHTS handler.
    try {
      require("../socket")
        .getIo()
        .to(`user:${req.params.userId}`)
        .emit("permissions:updated");
    } catch {
      /* socket.io not initialized (e.g. tests) — no-op */
    }

    res.json({ success: true, message: "Permissions saved successfully" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to save permissions" });
  }
});

module.exports = router;
