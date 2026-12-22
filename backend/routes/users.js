const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql, queryWithRetry } = require("../db");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { redisGet, redisSet, redisDel, invalidateUserSession } = require("../redis");
const { blacklistToken } = require("../middleware/blacklist");
const authMiddleware = require("../middleware/auth");
const { clearUserAuthCache } = authMiddleware;
const { checkPermission, sanitizeUserRights } = require("../middleware/permissions");
const allowRoles = require("../middleware/role");
const { recordLogin } = require("../lib/loginHistory");
const { usersHaveCreatedBy } = require("../services/usersCreatedBy");
const { usersHaveStatusReason } = require("../services/usersStatusReason");
const { usersHaveWhatsApp, cleanWhatsApp } = require("../services/usersWhatsApp");
const { normalizeRole: normalizeRoleFromRoleMiddleware } = allowRoles;

// Privileged roles that can always list users (Password Reset, User Management)

// Roles allowed to be assigned as an Agreement's Legal Executive. Filtered by
// RName (the stable, human-assigned role code), not RId — role IDs are
// auto-increment and not guaranteed to match across environments, RName is
// what migrations actually seed by. legal_head can also prepare paperwork in
// smaller teams even though their primary function is senior approval, so
// both legal roles are included rather than just legal_person.
// TEMP (continuous dev/testing only): super_admin included so testing isn't
// blocked on real legal-role users existing in every environment. Remove
// once real legal_head/legal_person accounts are seeded everywhere this
// matters — this is a scope hole if it ships to production as-is.
const LEGAL_EXECUTIVE_ROLES = ["legal_head", "legal_person", "super_admin"];

const SALT_ROUNDS = 12;
const MAX_LOGIN_ATTEMPTS = 50;
const LOCKOUT_SECONDS = 15 * 60;

// When an email doesn't exist we still run a bcrypt.compare against this hash
// so the response time matches the "user found, wrong password" path —
// otherwise the timing difference reveals which emails are registered (user
// enumeration). Computed once at module load at the same cost factor.
const dummyHashPromise = bcrypt.hash(
  "timing-equalizer-not-a-real-password",
  SALT_ROUNDS,
);

// ======================
// ROLE NORMALIZER - Root Cause Fix
// ======================
const normalizeRole = normalizeRoleFromRoleMiddleware;

// ======================
// QUICK SIGN-IN (Employee Portal App, migration 776): a device secret unlocked by PIN / fingerprint on the phone.
// ======================
router.post("/device-login", async (req, res) => {
  try {
    const pool = getPool();
    const d = await require("../services/deviceLogin").verify(pool, req.body?.id, req.body?.secret);
    if (!d) return res.status(401).json({ error: "Quick sign-in has ended on this phone — sign in with your password." });
    const user = (await pool.request().input("Id", sql.Int, d.userId).query(`
      SELECT u.id, u.name, u.email, u.RoleId, u.discontinue, ISNULL(u.can_accept_tickets, 0) AS can_accept_tickets,
             ISNULL(u.ShowLoginReminders, 1) AS ShowLoginReminders, r.RName AS roleName
      FROM dbo.users u LEFT JOIN dbo.Role r ON u.RoleId = r.RId WHERE u.id = @Id`)).recordset[0];
    const role = user ? normalizeRole(user.roleName) : null;
    if (!user || user.discontinue || role !== "employee portal") {
      await require("../services/deviceLogin").revoke(pool, { id: req.body?.id, userId: d.userId }).catch(() => {});
      return res.status(403).json({ error: "Your Employee Portal access is off — contact HR." });
    }
    const email = String(d.employeeEmail || user.email).trim().toLowerCase();
    recordLogin(req, { userId: user.id, email, portal: "employee", success: true });
    const token = jwt.sign({ userId: user.id, roleId: user.RoleId, role, email, name: user.name }, process.env.JWT_SECRET,
      { expiresIn: `${require("../services/hrSettings").get("employeeSessionDays")}d` });
    res.json({ success: true, token, user: { id: user.id, name: user.name, email, role, roleId: user.RoleId, can_accept_tickets: !!user.can_accept_tickets,
      showLoginReminders: !!user.ShowLoginReminders, pagePermissions: null } });
  } catch (err) {
    console.error("[users] device-login:", err.message);
    res.status(500).json({ error: "Sign-in is temporarily unavailable. Please try again." });
  }
});

// ======================
// LOGIN
// ======================
router.post("/login", async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required" });
  }

  // Normalize email early to avoid subtle DB mismatches (whitespace, casing)
  const normalizedEmail = String(email).trim().toLowerCase();
  const incomingPassword = String(password);

  // The Employee Portal is a separate login system: its attempts and lockouts are counted apart from the ERP login's.
  const portalLogin = req.body.portal === "employee";
  const lockKey = `login:lock:${portalLogin ? "emp:" : ""}${normalizedEmail}`;
  const attemptsKey = `login:attempts:${portalLogin ? "emp:" : ""}${normalizedEmail}`;

  // Skip rate limiting for local development
  const isLocal =
    req.ip === "::1" ||
    req.ip === "127.0.0.1" ||
    req.ip === "::ffff:127.0.0.1" ||
    req.ip?.includes("127.0.0.1");

  try {
    // Redis may be unavailable — never let a cache check block login
    try {
      const locked = isLocal ? null : await redisGet(lockKey);
      if (locked) {
        return res.status(429).json({
          error: "Too many attempts. Try again later.",
        });
      }
    } catch {
      // Redis down — skip lockout check, proceed to DB auth
    }

    // Employee Portal sign-in never looks at ERP credentials: the typed e-mail finds the employee, and the employee's own
    // portal credential (dbo.EmployeePortalLogin -> its dbo.users row) is the only account that can match. An ERP login on
    // the same e-mail is a different row with a different password.
    let lookupEmail = normalizedEmail;
    if (portalLogin) {
      try {
        const pl = await queryWithRetry(async (request) =>
          request.input("e", sql.NVarChar, normalizedEmail).query(`
            SELECT u.email FROM dbo.EmployeePortalLogin l
            JOIN dbo.EmployeeMaster em ON em.EmployeeId = l.EmployeeId AND em.IsActive = 1
            JOIN dbo.users u ON u.id = l.UserId
            WHERE LOWER(LTRIM(RTRIM(em.Email))) = @e
          `),
        );
        lookupEmail = pl.recordset.length === 1 ? String(pl.recordset[0].email).trim().toLowerCase() : "no-portal-login@portal.invalid";
      } catch (dbErr) {
        console.error("Login DB Error (portal lookup):", dbErr);
        return res.status(503).json({ error: "Login service is temporarily unavailable. Please try again in a moment." });
      }
    }

    let result;
    try {
      result = await queryWithRetry(async (request) =>
        request
          .input("email", sql.NVarChar, lookupEmail).query(`
            SELECT u.id, u.name, u.email, u.RoleId, u.password, u.discontinue,
                   ISNULL(u.can_accept_tickets, 0) AS can_accept_tickets,
                   ISNULL(u.ShowLoginReminders, 1) AS ShowLoginReminders,
                   r.RName AS roleName
            FROM dbo.users u
            LEFT JOIN dbo.Role r ON u.RoleId = r.RId
            WHERE u.email = @email
          `),
      );
    } catch (dbErr) {
      // Pool exhausted / dead connection (tarn "operation timed out") —
      // queryWithRetry already retried twice on transient errors, so if
      // we're here the DB genuinely isn't answering. Tell the user that
      // plainly instead of letting Express's generic 500 (or a silent
      // hang up to requestTimeout) look like "login is broken".
      console.error("Login DB Error:", dbErr);
      return res.status(503).json({
        error: "Login service is temporarily unavailable. Please try again in a moment.",
      });
    }

    const user = result.recordset[0];
    if (!user) {
      // Equalise timing with the wrong-password path to avoid user enumeration.
      await bcrypt.compare(incomingPassword, await dummyHashPromise);
      if (process.env.NODE_ENV === "development") {
        console.warn("[Login] No user found for email:", normalizedEmail);
      }
      if (!isLocal) await incrementLoginAttempts(attemptsKey, lockKey);
      recordLogin(req, { email: normalizedEmail, portal: req.body.portal, success: false, reason: "Unknown e-mail" });
      return res.status(401).json({ error: "Invalid credentials" });
    }

    if (user.discontinue) {
      recordLogin(req, { userId: user.id, email: normalizedEmail, portal: req.body.portal, success: false, reason: "Account inactive" });
      return res.status(403).json({ error: "User inactive" });
    }

    const match = await bcrypt.compare(password, user.password);

    if (process.env.NODE_ENV === "development") {
      console.warn("[Login] bcrypt compare result:", {
        matched: match,
        email: normalizedEmail,
      });
    }

    if (!match) {
      if (!isLocal) await incrementLoginAttempts(attemptsKey, lockKey);
      recordLogin(req, { userId: user.id, email: normalizedEmail, portal: req.body.portal, success: false, reason: "Wrong password" });
      return res.status(401).json({ error: "Invalid credentials" });
    }

    try {
      await redisDel(attemptsKey);
      await redisDel(lockKey);
    } catch {}

    // FIXED: Normalize role
    const normalizedRole = normalizeRole(user.roleName);

    // Each login page is for its own people. Checked after the password, so a page can't be used to learn who has an account.
    // `portal` comes from the web login pages; apps already installed on phones don't send it and are left as they were.
    const portal = req.body.portal;
    if (portal === "staff" || portal === "supplier" || portal === "employee") {
      const isSupplier = normalizedRole === "supplier" || String(user.roleName || "").trim().toLowerCase() === "supplier";
      const isEmployee = normalizedRole === "employee portal";
      const refuse = (message) => {
        recordLogin(req, { userId: user.id, email: normalizedEmail, portal, success: false, reason: "Wrong login page" });
        return res.status(403).json({ error: message });
      };
      if (portal === "staff" && isSupplier) {
        return refuse("Supplier accounts sign in on the Supplier Portal.");
      }
      if (portal === "staff" && isEmployee) {
        return refuse("Employee accounts sign in on the Employee Portal.");
      }
      if (portal === "staff" && normalizedRole === "customer") {
        return refuse("Customer accounts sign in on Civilier Home.");
      }
      if (portal === "supplier" && !isSupplier) {
        return refuse("This page is for supplier accounts. Please use the main login.");
      }
      if (portal === "employee" && !isEmployee) {
        return refuse("This page is for employee accounts. Please use the main login.");
      }
    }

    // Maintenance mode: only a super admin may sign in.
    {
      const { getMaintenanceState } = require("../services/maintenanceMode");
      const { maintenanceBody, isSuperAdmin } = require("../middleware/maintenanceGate");
      const maintenance = await getMaintenanceState();
      if (maintenance.active && maintenance.enforced && !isSuperAdmin(normalizedRole)) {
        return res.status(503).json(maintenanceBody(maintenance));
      }
    }

    recordLogin(req, { userId: user.id, email: normalizedEmail, portal, success: true });

    // A portal credential carries a private placeholder e-mail; the session shows the employee's real one.
    const sessionEmail = portalLogin ? normalizedEmail : user.email;
    const token = jwt.sign(
      {
        userId: user.id,
        roleId: user.RoleId,
        role: normalizedRole,
        email: sessionEmail,
        name: user.name,
      },
      process.env.JWT_SECRET,
      // Employee Portal / app sign-ins last longer (HR Policy Settings → "Stay signed in for", default 30 days).
      { expiresIn: normalizedRole === "employee portal" ? `${require("../services/hrSettings").get("employeeSessionDays")}d` : "7d" },
    );

    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        name: user.name,
        email: sessionEmail,
        role: normalizedRole,
        roleId: user.RoleId,
        can_accept_tickets: !!user.can_accept_tickets,
        showLoginReminders: !!user.ShowLoginReminders,
        pagePermissions: await (async () => {
          try {
            const {
              getEffectivePagePermissions,
            } = require("../middleware/permissions");
            const merged = await getEffectivePagePermissions(
              user.id,
              user.RoleId,
            );
            return merged.length ? merged : null;
          } catch {
            return null;
          }
        })(),
      },
    });
  } catch (err) {
    console.error("Login Error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ======================
// AUTH REQUIRED BELOW THIS LINE
// ======================
router.use(authMiddleware);

async function incrementLoginAttempts(attemptsKey, lockKey) {
  try {
    const attempts = parseInt((await redisGet(attemptsKey)) || "0") + 1;
    await redisSet(attemptsKey, String(attempts), LOCKOUT_SECONDS);
    if (attempts >= MAX_LOGIN_ATTEMPTS) {
      await redisSet(lockKey, "1", LOCKOUT_SECONDS);
    }
  } catch {}
}

// ======================
// LOGOUT
// ======================
router.post("/logout", authMiddleware, async (req, res) => {
  try {
    if (req.token && req.user?.exp) {
      await blacklistToken(req.token, req.user.exp);
    }
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: "Logout failed" });
  }
});

// ======================
// GET USERS
// ======================
// Open to any privileged role (super_admin / admin / dba) so that the
// Password Reset and User Management pages always load, regardless of
// whether a RoleRights row exists for "Users / List" in the DB.
router.get(
  "/legal-executives",
  authMiddleware,
  async (req, res) => {
    try {
      const pool = getPool();
      const req0 = pool.request();
      LEGAL_EXECUTIVE_ROLES.forEach((role, i) => req0.input(`role${i}`, sql.NVarChar(50), role));
      const inClause = LEGAL_EXECUTIVE_ROLES.map((_, i) => `@role${i}`).join(",");
      const result = await req0.query(`
        SELECT u.id, u.name, u.email, r.RName AS roleName
        FROM dbo.users u
        JOIN dbo.Role r ON u.RoleId = r.RId
        WHERE r.RName IN (${inClause})
          AND ISNULL(u.discontinue, 0) = 0
        ORDER BY u.name
      `);
      res.json(result.recordset);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  },
);

router.get(
  "/",
  authMiddleware,
  allowRoles.fullAccessOnly,
  async (req, res) => {
    try {
      const pool = getPool();
      const withReason = await usersHaveStatusReason(pool);
      const withWa = await usersHaveWhatsApp(pool);
      const result = await pool.request().query(`
        SELECT u.id, u.name, u.email, u.RoleId,
               r.RName AS roleName,
               u.created_datetime, u.discontinue,${withReason ? " u.StatusReason, u.StatusChangedAt, u.StatusChangedBy," : ""}
               ISNULL(u.can_accept_tickets, 0) AS can_accept_tickets,
               -- lists get the small thumbnail when there is one (migration 575)
               COALESCE(u.avatar_thumb, u.avatar_url) AS avatar_url,
               CAST(CASE WHEN u.avatar_url IS NOT NULL AND u.avatar_thumb IS NULL THEN 1 ELSE 0 END AS BIT) AS avatar_needs_thumb,
               u.DepartmentId, d.DepartmentName${withWa ? ", u.WhatsAppNo" : ""}
        FROM dbo.users u
        LEFT JOIN dbo.Role r ON u.RoleId = r.RId
        LEFT JOIN dbo.DepartmentMaster d ON d.Id = u.DepartmentId
      `);

      // Normalize roles for frontend
      const normalizedUsers = result.recordset.map((user) => ({
        ...user,
        role: normalizeRole(user.roleName),
        roleName: user.roleName,
        can_accept_tickets: !!user.can_accept_tickets,
      }));

      res.json(normalizedUsers);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  },
);

// ======================
// MY WHATSAPP NUMBER — any logged-in user reads / sets their own (migration 626), e.g. from Land Enquiries.
// ======================
router.get("/me/whatsapp", authMiddleware, async (req, res) => {
  try {
    const pool = getPool();
    if (!(await usersHaveWhatsApp(pool))) return res.json({ available: false, WhatsAppNo: null });
    const r = await pool.request().input("id", sql.Int, req.user?.userId).query("SELECT WhatsAppNo FROM dbo.users WHERE id = @id");
    res.json({ available: true, WhatsAppNo: r.recordset[0]?.WhatsAppNo ?? null });
  } catch (err) {
    res.status(500).json({ error: "Couldn't load your WhatsApp number" });
  }
});

router.put("/me/whatsapp", authMiddleware, (req, res) => saveWhatsApp(req, res));

// Your own number, or (admins only) another user's — e.g. the "Add WhatsApp" button beside "Enquiry by".
router.put("/:id/whatsapp", authMiddleware, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid user" });
  const isSelf = id === Number(req.user?.userId);
  if (!isSelf && !["super_admin", "admin", "dba"].includes(req.user?.role)) {
    return res.status(403).json({ error: "Only that user or an administrator can set this WhatsApp number" });
  }
  req.targetUserId = id;
  return saveWhatsApp(req, res);
});

async function saveWhatsApp(req, res) {
  const no = cleanWhatsApp(req.body?.WhatsAppNo);
  if (!no || no.replace(/\D/g, "").length < 10) return res.status(400).json({ error: "Enter a valid WhatsApp number (at least 10 digits)" });
  try {
    const pool = getPool();
    if (!(await usersHaveWhatsApp(pool))) return res.status(503).json({ error: "WhatsApp numbers are not set up yet (migration 626)" });
    const r = await pool.request().input("id", sql.Int, req.targetUserId ?? req.user?.userId).input("no", sql.NVarChar(20), no)
      .query("UPDATE dbo.users SET WhatsAppNo = @no WHERE id = @id");
    if (!r.rowsAffected[0]) return res.status(404).json({ error: "User not found" });
    res.json({ message: "WhatsApp number saved", WhatsAppNo: no });
  } catch (err) {
    res.status(500).json({ error: "Couldn't save the WhatsApp number" });
  }
}

// ======================
// CREATE USER
// ======================
router.post(
  "/",
  authMiddleware,
  checkPermission("Users", "List", "CanAdd"),
  async (req, res) => {
    const { name, email, RoleId, roleId, password, can_accept_tickets, DepartmentId, WhatsAppNo } =
      req.body;
    if (!password) {
      return res.status(400).json({ error: "Password required" });
    }
    const assignedRoleId = Number(RoleId ?? roleId);
    try {
      const hashed = await bcrypt.hash(password, SALT_ROUNDS);
      const pool = getPool();
      const withCreatedBy = await usersHaveCreatedBy(pool);
      const withWa = await usersHaveWhatsApp(pool);
      await pool
        .request()
        .input("name", sql.NVarChar, name)
        .input("email", sql.NVarChar, email)
        .input("RoleId", sql.Int, assignedRoleId)
        .input("can_accept_tickets", sql.Bit, can_accept_tickets ? 1 : 0)
        .input("DepartmentId", sql.Int, DepartmentId ? Number(DepartmentId) : null)
        .input("createdBy", sql.Int, req.user?.userId ?? null)
        .input("WhatsAppNo", sql.NVarChar(20), cleanWhatsApp(WhatsAppNo))
        .input("password", sql.NVarChar, hashed).query(`
          INSERT INTO dbo.users (name, email, password, RoleId, created_datetime, discontinue, can_accept_tickets, DepartmentId${withCreatedBy ? ", CreatedBy" : ""}${withWa ? ", WhatsAppNo" : ""})
          VALUES (
            @name, @email, @password, @RoleId,
            GETDATE(), 0, @can_accept_tickets, @DepartmentId${withCreatedBy ? ", @createdBy" : ""}${withWa ? ", @WhatsAppNo" : ""}
          )
        `);
      res.json({ message: "User created" });
    } catch (err) {
      // SQL Server unique constraint violation (error number 2627 or 2601)
      if (
        err.number === 2627 ||
        err.number === 2601 ||
        (err.message && err.message.includes("duplicate key"))
      ) {
        return res
          .status(409)
          .json({ error: "A user with this email address already exists." });
      }
      res.status(500).json({ error: err.message });
    }
  },
);

// ======================
// UPDATE USER
// ======================
router.put(
  "/:id",
  authMiddleware,
  checkPermission("Users", "List", "CanEdit"),
  async (req, res) => {
    const { id } = req.params;
    const { name, email, RoleId, roleId, discontinue, can_accept_tickets, DepartmentId, WhatsAppNo, reason } =
      req.body;
    try {
      const pool = getPool();

      // Making a user active or inactive is locked behind a written reason (kept in the activity log). An edit that does
      // not mention the status leaves it as it is - it used to switch the account back on.
      const current = await pool.request().input("id", sql.Int, id)
        .query("SELECT RoleId, ISNULL(discontinue, 0) AS discontinue FROM dbo.users WHERE id = @id");
      if (!current.recordset.length) return res.status(404).json({ error: "User not found" });
      const prevRoleId = current.recordset[0].RoleId != null ? Number(current.recordset[0].RoleId) : null;
      const wasInactive = !!current.recordset[0].discontinue;
      const nowInactive = discontinue === undefined ? wasInactive : !!discontinue;
      const statusChanges = nowInactive !== wasInactive;
      if (statusChanges && nowInactive && Number(id) === Number(req.user?.userId)) {
        return res.status(400).json({ error: "Cannot deactivate your own account." });
      }
      const statusReason = String(reason ?? "").trim();
      if (statusChanges && statusReason.length < 5) {
        return res.status(400).json({ error: "Give a reason (at least 5 characters) for making this user active or inactive." });
      }
      if (statusChanges) res.locals.activityMessage = `${nowInactive ? "Made inactive" : "Made active"}: ${statusReason}`.slice(0, 120);

      // If only `discontinue` was sent (toggle active/inactive), skip updating
      // name/email/RoleId so we don't accidentally NULL them out.
      const isToggleOnly =
        discontinue !== undefined &&
        name === undefined &&
        email === undefined &&
        RoleId === undefined &&
        roleId === undefined &&
        can_accept_tickets === undefined &&
        DepartmentId === undefined &&
        WhatsAppNo === undefined;

      if (isToggleOnly) {
        await pool
          .request()
          .input("id", sql.Int, id)
          .input("discontinue", sql.Bit, discontinue ? 1 : 0)
          .query(`UPDATE dbo.users SET discontinue=@discontinue WHERE id=@id`);
      } else {
        const assignedRoleId = Number(RoleId ?? roleId);
        // WhatsApp number: only written when the form sent it (older callers leave it as it is).
        const setWa = WhatsAppNo !== undefined && (await usersHaveWhatsApp(pool));
        await pool
          .request()
          .input("id", sql.Int, id)
          .input("name", sql.NVarChar, name)
          .input("email", sql.NVarChar, email)
          .input("RoleId", sql.Int, assignedRoleId)
          .input(
            "can_accept_tickets",
            sql.Bit,
            can_accept_tickets === undefined
              ? null
              : can_accept_tickets
                ? 1
                : 0,
          )
          .input("DepartmentId", sql.Int, DepartmentId ? Number(DepartmentId) : null)
          .input("WhatsAppNo", sql.NVarChar(20), cleanWhatsApp(WhatsAppNo))
          .input("discontinue", sql.Bit, nowInactive ? 1 : 0).query(`
          UPDATE dbo.users
          SET name=@name,
              email=@email,
              RoleId=@RoleId,
              discontinue=@discontinue,
              can_accept_tickets=COALESCE(@can_accept_tickets, can_accept_tickets),
              DepartmentId=@DepartmentId${setWa ? ",\n              WhatsAppNo=@WhatsAppNo" : ""}
          WHERE id=@id
        `);
      }

      // Remember why, by whom and when the status last changed (the Users list shows it under the status).
      if (statusChanges && (await usersHaveStatusReason(pool))) {
        await pool.request()
          .input("id", sql.Int, id)
          .input("reason", sql.NVarChar(120), statusReason.slice(0, 120))
          .input("by", sql.NVarChar(200), String(req.user?.name || req.user?.email || "").slice(0, 200) || null)
          .query("UPDATE dbo.users SET StatusReason = @reason, StatusChangedAt = SYSDATETIME(), StatusChangedBy = @by WHERE id = @id");
      }

      // Discontinuing a user must stop their existing tokens immediately,
      // same as an outright delete — re-activating is safe to leave to the
      // cache's own short TTL since there's no urgency there.
      const nextRoleId = !isToggleOnly && Number.isFinite(Number(RoleId ?? roleId))
        ? Number(RoleId ?? roleId)
        : prevRoleId;
      const roleChanged = nextRoleId !== null && prevRoleId !== null && nextRoleId !== prevRoleId;

      if (discontinue || roleChanged || statusChanges) {
        if (typeof clearUserAuthCache === "function") clearUserAuthCache(id);
        invalidateUserSession(id).catch(() => {});
      }

      // If role or status changed, invalidate cached permissions & project
      // scope and notify the user's active session(s) immediately.
      try {
        const { userPermissionCache } = require("../middleware/permissions");
        userPermissionCache.invalidateUser(id);
      } catch {}
      try {
        const { invalidateProjectScope } = require("../services/projectScope");
        invalidateProjectScope(id);
      } catch {}
      try {
        const io = require("../socket").getIo();
        if (roleChanged && typeof io.in === "function") {
          io.in(`user:${id}`)
            .fetchSockets?.()
            ?.then((sockets) => {
              for (const s of sockets) {
                s.leave(`role:${prevRoleId}`);
                s.join(`role:${nextRoleId}`);
              }
            })
            .catch(() => {});
        }
        io.to(`user:${id}`).emit("permissions:updated");
        io.to(`user:${id}`).emit("widgets:updated");
      } catch {}

      res.json({ message: "User updated" });
    } catch (err) {
      if (
        err.number === 2627 ||
        err.number === 2601 ||
        (err.message && err.message.includes("duplicate key"))
      ) {
        return res
          .status(409)
          .json({ error: "A user with this email address already exists." });
      }
      res.status(500).json({ error: err.message });
    }
  },
);

// ======================
// DELETE USER
// ======================
router.delete(
  "/:id",
  authMiddleware,
  checkPermission("Users", "List", "CanDelete"),
  async (req, res) => {
    const { id } = req.params;
    if (parseInt(id) === req.user?.userId) {
      return res.status(400).json({ error: "Cannot delete yourself" });
    }
    const pool = getPool();
    // Reassignment + NULL-out + ownership-delete + final DELETE must be atomic.
    // Without a transaction, a failure partway (or an unlisted FK) leaves the
    // user half-deleted: some references reassigned to admin, some rows gone,
    // but the user row still present — an inconsistent, hard-to-recover state.
    const tx = new sql.Transaction(pool);
    try {
      await tx.begin();

      // Clear nullable audit/assignment references before deleting.
      // Per-user rights rows are deleted because their UserId columns are required.
      // NOT NULL FK columns reassigned to admin; nullable ones set NULL; ownership rows deleted
      await tx
        .request()
        .input("id", sql.Int, id)
        .input("adminId", sql.Int, req.user.userId).query(`
          -- NOT NULL CreatedBy/UserId/AssignedTo: reassign to the deleting admin
          UPDATE dbo.AccountGroup         SET CreatedBy  = @adminId WHERE CreatedBy  = @id;
          UPDATE dbo.BankMaster           SET CreatedBy  = @adminId WHERE CreatedBy  = @id;
          UPDATE dbo.FinYear              SET FCreatedBy = @adminId WHERE FCreatedBy = @id;
          UPDATE dbo.HSN                  SET CreatedBy  = @adminId WHERE CreatedBy  = @id;
          UPDATE dbo.TaskComments         SET UserId     = @adminId WHERE UserId     = @id;
          UPDATE dbo.Tasks                SET AssignedTo = @adminId WHERE AssignedTo = @id;

          -- Nullable audit columns: SET NULL
          UPDATE dbo.AccountGroup         SET UpdatedBy   = NULL WHERE UpdatedBy   = @id;
          UPDATE dbo.AccountGroup         SET ApprovedBy  = NULL WHERE ApprovedBy  = @id;
          UPDATE dbo.BankMaster           SET UpdatedBy   = NULL WHERE UpdatedBy   = @id;
          UPDATE dbo.BankMaster           SET ApprovedBy  = NULL WHERE ApprovedBy  = @id;
          UPDATE dbo.Billing_Terms_Master SET CreatedBy   = NULL WHERE CreatedBy   = @id;
          UPDATE dbo.Billing_Terms_Master SET UpdatedBy   = NULL WHERE UpdatedBy   = @id;
          UPDATE dbo.Billing_Terms_Master SET ApprovedBy  = NULL WHERE ApprovedBy  = @id;
          UPDATE dbo.DebitNote            SET created_by  = NULL WHERE created_by  = @id;
          UPDATE dbo.DebitNote            SET updated_by  = NULL WHERE updated_by  = @id;
          UPDATE dbo.DebitNote            SET approved_by = NULL WHERE approved_by = @id;
          UPDATE dbo.ExpenseBooking       SET ECreatedBy  = NULL WHERE ECreatedBy  = @id;
          UPDATE dbo.ExpenseBooking       SET EApprovedBy = NULL WHERE EApprovedBy = @id;
          UPDATE dbo.FinYear              SET FUpdatedBy  = NULL WHERE FUpdatedBy  = @id;
          UPDATE dbo.FinYear              SET FApprovedBy = NULL WHERE FApprovedBy = @id;
          UPDATE dbo.HSN                  SET UpdatedBy   = NULL WHERE UpdatedBy   = @id;
          UPDATE dbo.HSN                  SET ApprovedBy  = NULL WHERE ApprovedBy  = @id;
          UPDATE dbo.TCMaster             SET CreatedBy   = NULL WHERE CreatedBy   = @id;
          UPDATE dbo.TCMaster             SET UpdatedBy   = NULL WHERE UpdatedBy   = @id;
          UPDATE dbo.TCMaster             SET ApprovedBy  = NULL WHERE ApprovedBy  = @id;
          UPDATE dbo.UOMMaster            SET CreatedBy   = NULL WHERE CreatedBy   = @id;
          UPDATE dbo.UOMMaster            SET UpdatedBy   = NULL WHERE UpdatedBy   = @id;
          UPDATE dbo.UOMMaster            SET ApprovedBy  = NULL WHERE ApprovedBy  = @id;

          -- CRM tables with a real FK to Users — never wired up when the CRM
          -- module was built, so deleting a user ever assigned/referenced on
          -- any of these would hit a live FK violation. All nullable.
          UPDATE dbo.CrmAgreementDocument SET RequestedBy    = NULL WHERE RequestedBy    = @id;
          UPDATE dbo.CrmApplication       SET AssignedTo     = NULL WHERE AssignedTo     = @id;
          UPDATE dbo.CrmBooking           SET AssignedTo     = NULL WHERE AssignedTo     = @id;
          UPDATE dbo.CrmCancellation      SET RequestedBy    = NULL WHERE RequestedBy    = @id;
          UPDATE dbo.CrmCancellation      SET ApprovedBy     = NULL WHERE ApprovedBy     = @id;
          UPDATE dbo.CrmHandover          SET KeyHandoverBy  = NULL WHERE KeyHandoverBy  = @id;
          UPDATE dbo.CrmServiceTicket     SET AssignedTo     = NULL WHERE AssignedTo     = @id;
          UPDATE dbo.CrmSnagItem          SET RaisedBy       = NULL WHERE RaisedBy       = @id;
          UPDATE dbo.CrmSnagItem          SET ResolvedBy     = NULL WHERE ResolvedBy     = @id;
          UPDATE dbo.CrmWelcomeCall       SET CalledBy       = NULL WHERE CalledBy       = @id;

          -- Ownership rows: delete entirely (UserId is NOT NULL in these tables)
          DELETE FROM dbo.UserPageRightsJson WHERE UserId = @id;
          DELETE FROM dbo.UserWidgetRights   WHERE UserId = @id;
          DELETE FROM dbo.SaNotification     WHERE UserId = @id;
        `);

      // All FK references cleared — safe to delete
      const delResult = await tx
        .request()
        .input("id", sql.Int, id)
        .query("DELETE FROM dbo.users WHERE id = @id");

      await tx.commit();

      if (!delResult.rowsAffected[0]) {
        return res.status(404).json({ error: "User not found" });
      }

      // Deleted — any still-valid JWT for this user must stop working on
      // their very next request, not after the auth middleware's cache TTL.
      if (typeof clearUserAuthCache === "function") clearUserAuthCache(id);
      invalidateUserSession(id).catch(() => {});

      res.json({ message: "User deleted" });
    } catch (err) {
      try {
        await tx.rollback();
      } catch {
        /* rollback best-effort — original error is what matters */
      }
      console.error(
        "[DELETE USER] SQL error:",
        err.message,
        "| errNum:",
        err.number,
      );
      // FK violation (547) means this user is still referenced by a table
      // the cascade above doesn't yet clear/reassign — there are dozens of
      // NOT NULL CreatedBy/UpdatedBy/AssignedTo-style columns across the
      // schema, and new ones get added as modules grow. Rather than leak
      // the raw SQL Server text (unreadable to an admin, and the table name
      // it names is the one true lead to actually fixing the cascade),
      // surface a clear, actionable message and log the offending table for
      // whoever adds the missing UPDATE/DELETE line above next.
      if (err.number === 547) {
        const tableMatch = /table\s+"dbo\.([^"]+)"/i.exec(err.message || "");
        const offendingTable = tableMatch?.[1];
        console.error(
          `[DELETE USER] Missing cascade entry for dbo.${offendingTable || "?"} — add an UPDATE/DELETE for it above.`,
        );
        return res.status(409).json({
          error: offendingTable
            ? `This user cannot be deleted yet — they're still referenced in "${offendingTable}", which isn't cleared automatically. Reassign or remove those records first, or ask an admin to extend the delete cascade for this table.`
            : "This user cannot be deleted — they're still referenced by other records that aren't cleared automatically.",
        });
      }
      res.status(500).json({ error: err.message });
    }
  },
);

// ======================
// PATCH USER PAGE PERMISSIONS
// Called by AuthContext.updateUserPagePermissions()
// Stores the permissions JSON in dbo.UserPageRightsJson
// ======================
router.patch(
  "/:id/permissions",
  authMiddleware,
  checkPermission("Users", "List", "CanEdit"),
  async (req, res) => {
    const { id } = req.params;
    const { pagePermissions } = req.body;

    if (!Array.isArray(pagePermissions)) {
      return res
        .status(400)
        .json({ error: "pagePermissions must be an array" });
    }

    try {
      const pool = getPool();
      const jsonStr = JSON.stringify(sanitizeUserRights(pagePermissions));

      await pool
        .request()
        .input("id", sql.Int, id)
        .input("perms", sql.NVarChar(sql.MAX), jsonStr).query(`
          MERGE dbo.UserPageRightsJson AS target
          USING (VALUES (@id, @perms)) AS source (UserId, RightsJson)
          ON target.UserId = source.UserId
          WHEN MATCHED THEN
            UPDATE SET RightsJson = source.RightsJson, UpdatedAt = GETDATE(), IsActive = 1
          WHEN NOT MATCHED THEN
            INSERT (UserId, RightsJson, IsActive, CreatedAt, UpdatedAt)
            VALUES (source.UserId, source.RightsJson, 1, GETDATE(), GETDATE());
        `);

      try {
        const { userPermissionCache } = require("../middleware/permissions");
        userPermissionCache.invalidateUser(id);
      } catch {}

      // Push to this user's active session(s) so their sidebar/menu
      // refreshes immediately — mirrors the same push in
      // routes/userRights.js's PUT /:userId (SAVE permissions) handler,
      // which this route duplicates for the AuthContext caller.
      try {
        require("../socket").getIo().to(`user:${id}`).emit("permissions:updated");
      } catch {
        /* socket.io not initialized (e.g. tests) — no-op */
      }

      res.json({ message: "Permissions updated" });
    } catch (err) {
      console.error("PATCH /users/:id/permissions error:", err);
      res.status(500).json({ error: err.message });
    }
  },
);

// ======================
// PATCH USER TICKET ACCEPTANCE
// ======================
router.patch(
  "/:id/ticket-access",
  authMiddleware,
  checkPermission("Users", "List", "CanEdit"),
  async (req, res) => {
    const { id } = req.params;
    const { can_accept_tickets } = req.body;

    if (typeof can_accept_tickets !== "boolean") {
      return res
        .status(400)
        .json({ error: "can_accept_tickets must be a boolean" });
    }

    try {
      const pool = getPool();
      const result = await pool
        .request()
        .input("id", sql.Int, id)
        .input("can_accept_tickets", sql.Bit, can_accept_tickets ? 1 : 0)
        .query(`
          UPDATE dbo.users
          SET can_accept_tickets = @can_accept_tickets
          WHERE id = @id
        `);

      if (result.rowsAffected?.[0] === 0) {
        return res.status(404).json({ error: "User not found" });
      }

      res.json({
        message: "Ticket acceptance updated",
        can_accept_tickets,
      });
    } catch (err) {
      console.error("PATCH /users/:id/ticket-access error:", err);
      res.status(500).json({ error: err.message });
    }
  },
);

// ======================
// RESET USER PASSWORD (admin action - no current password required)
// ======================
router.patch(
  "/:id/reset-password",
  authMiddleware,
  checkPermission("Users", "List", "CanEdit"),
  async (req, res) => {
    const { id } = req.params;
    const { new_password } = req.body;

    if (!new_password || new_password.length < 6) {
      return res
        .status(400)
        .json({ error: "Password must be at least 6 characters" });
    }

    try {
      const pool = getPool();
      const hashed = await bcrypt.hash(new_password, SALT_ROUNDS);
      await pool
        .request()
        .input("id", sql.Int, id)
        .input("password", sql.NVarChar, hashed)
        .query("UPDATE dbo.users SET password = @password WHERE id = @id");
      await require("../services/deviceLogin").revoke(pool, { userId: Number(id), all: true }).catch(() => {}); // quick sign-in ends

      res.json({ message: "Password reset successfully" });
    } catch (err) {
      console.error("PATCH /users/:id/reset-password error:", err);
      res.status(500).json({ error: err.message });
    }
  },
);

module.exports = router;
module.exports.LEGAL_EXECUTIVE_ROLES = LEGAL_EXECUTIVE_ROLES;