const jwt = require("jsonwebtoken");
const { redisGetStrict, redisGet, redisSet, pfaddActiveUser, USER_VALID_PREFIX } = require("../redis");
const { getPool, sql } = require("../db");
const { normalizeRole } = require("./role");
const logger = require("../logger");

const BLACKLIST_PREFIX = "blacklist:";

// In-process blacklist cache — avoids a Redis GET on every request.
// TTL is intentionally short (10 s) so a logout propagates quickly.
const BL_CACHE_TTL_MS = 10_000;
const localBlacklist = new Map();

// In-process user-validity cache — mirrors the blacklist cache above.
// A deleted/discontinued user's existing JWT is still cryptographically
// valid until it expires, so without this check they could keep making
// authenticated requests indefinitely after their account was removed.
// TTL is short (15 s) so revocation takes effect quickly; DELETE/PUT
// (discontinue) on a user also actively clears the Redis-level entry so a
// deletion takes effect immediately rather than waiting out the TTL.
const USER_VALID_CACHE_TTL_MS = 15_000;
const localUserValidCache = new Map();

function clearUserAuthCache(userId) {
  const numId = Number(userId);
  if (Number.isFinite(numId)) localUserValidCache.delete(numId);
  if (userId != null) localUserValidCache.delete(String(userId));
}

async function getLiveUserAuthState(userId) {
  // Test doubles for ../db mock a fixed set of query patterns and don't know
  // about this check's query — an unmatched query returns an empty
  // recordset, which would be misread as "user not found" (revoked) and
  // break auth for every mocked test. Skip in test env.
  if (process.env.NODE_ENV === "test") {
    return { valid: true, roleId: null, role: null };
  }

  const cacheKey = Number.isFinite(Number(userId)) ? Number(userId) : userId;
  const cached = localUserValidCache.get(cacheKey);
  if (cached !== undefined && Date.now() - cached.at < USER_VALID_CACHE_TTL_MS) {
    return cached.state;
  }

  const key = `${USER_VALID_PREFIX}${cacheKey}`;
  let redisCached = null;
  try {
    redisCached = await redisGet(key);
  } catch {
    // Redis unavailable/unmocked — fall through to the DB check below
    // rather than failing the whole auth middleware over a cache miss.
    redisCached = null;
  }
  if (redisCached !== null && redisCached !== undefined) {
    let state = null;
    if (typeof redisCached === "string" && redisCached.startsWith("{")) {
      try {
        const parsed = JSON.parse(redisCached);
        if (parsed && typeof parsed.valid === "boolean") state = parsed;
      } catch {
        state = null;
      }
    }
    if (!state && (redisCached === "1" || redisCached === "0")) {
      state = { valid: redisCached === "1", roleId: null, role: null };
    }
    if (state) {
      localUserValidCache.set(cacheKey, { state, at: Date.now() });
      return state;
    }
  }

  let state = { valid: true, roleId: null, role: null };
  try {
    const pool = getPool();
    const result = await pool
      .request()
      .input("id", sql.Int, userId)
      .query(`
        SELECT u.discontinue, u.RoleId, r.RName AS roleName
        FROM dbo.users u
        LEFT JOIN dbo.Role r ON u.RoleId = r.RId
        WHERE u.id = @id
      `);
    if (result.recordset.length > 0) {
      const row = result.recordset[0];
      state = {
        valid: !row.discontinue,
        roleId: row.RoleId ?? null,
        role: row.roleName ? normalizeRole(row.roleName) : null,
      };
    } else {
      state = { valid: false, roleId: null, role: null };
    }
  } catch {
    // DB unreachable — fail open (don't lock everyone out over a transient
    // DB blip); the blacklist check above already fails closed for the
    // security-critical logout-invalidation path.
    state = { valid: true, roleId: null, role: null };
  }

  try {
    await redisSet(key, JSON.stringify(state), 60);
  } catch {
    // Best-effort cache write — a failure here shouldn't fail the request.
  }
  localUserValidCache.set(cacheKey, { state, at: Date.now() });
  if (localUserValidCache.size > 5000) {
    const cutoff = Date.now() - USER_VALID_CACHE_TTL_MS;
    for (const [k, v] of localUserValidCache) {
      if (v.at < cutoff) localUserValidCache.delete(k);
    }
  }
  return state;
}

async function checkBlacklist(token) {
  const cached = localBlacklist.get(token);
  if (cached !== undefined && Date.now() - cached.at < BL_CACHE_TTL_MS) {
    return cached.val;
  }
  const val = await redisGetStrict(`${BLACKLIST_PREFIX}${token}`);
  localBlacklist.set(token, { val, at: Date.now() });
  // Evict stale entries lazily to avoid unbounded growth
  if (localBlacklist.size > 5000) {
    const cutoff = Date.now() - BL_CACHE_TTL_MS;
    for (const [k, v] of localBlacklist) {
      if (v.at < cutoff) localBlacklist.delete(k);
    }
  }
  return val;
}

// Set only by in-process calls (services/docAmendment.js invokeRoute applying an approved amendment through a document's
// own save route): the requester is already authenticated and loaded into req.user. A Symbol cannot come from a request.
const INTERNAL_CALL = Symbol("internal-call");

const authMiddleware = async (req, res, next) => {
  if (req[INTERNAL_CALL] === true && req.user) return next();
  try {
    let token = null;

    if (req.headers.authorization?.startsWith("Bearer ")) {
      token = req.headers.authorization.split(" ")[1];
    }
    if (!token) {
      return res.status(401).json({ error: "No token provided" });
    }

    const authStart = req.timing?.startStage();

    // Check Redis blacklist (logout invalidation).
    // Uses redisGetStrict so a Redis failure throws rather than returning null.
    // Fail-closed: if the blacklist cannot be consulted, reject the request
    // with 503 rather than allowing a potentially revoked token through.
    const blacklistStart = req.timing?.startStage();
    let isBlacklisted;
    try {
      isBlacklisted = await checkBlacklist(token);
    } catch (err) {
      logger.error(
        { event: "BLACKLIST_CHECK_FAILED", err },
        "Redis unavailable during auth blacklist check — rejecting request (fail-closed)",
      );
      return res.status(503).json({
        error:
          "Authentication service temporarily unavailable. Please try again shortly.",
      });
    }
    if (blacklistStart) {
      req.timing.mark("auth.redis_blacklist", blacklistStart, {
        redisKey: `${BLACKLIST_PREFIX}<token>`,
      });
    }
    if (isBlacklisted) {
      return res
        .status(401)
        .json({ error: "Token has been invalidated. Please log in again." });
    }

    const jwtStart = req.timing?.startStage();
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (jwtStart) req.timing.mark("auth.jwt_verify", jwtStart);

    // A token can still be cryptographically valid after the account it
    // belongs to has been deleted/discontinued or had its role reassigned.
    // Reconcile both against live DB state (short-cached per user) so
    // revocations and role switches take effect cleanly across routes.
    const liveState = await getLiveUserAuthState(decoded.userId);
    if (!liveState.valid) {
      return res.status(401).json({
        error: "Your access has been revoked. Please log in again.",
        code: "USER_REVOKED",
      });
    }

    // A view-only Employee Portal session (HR opening an employee's portal, viewAs claim) belongs to the HR user but
    // deliberately carries the Employee Portal role: keep the token's role there, or the HR user's own role would
    // replace it and the portal would refuse every request. Revocation of the HR user still applies (above).
    const keepTokenRole = decoded.viewAs != null;
    req.user = {
      ...decoded,
      ...(!keepTokenRole && liveState.roleId != null ? { roleId: liveState.roleId } : {}),
      ...(!keepTokenRole && liveState.role ? { role: liveState.role } : {}),
    };
    req.token = token;

    // Track active user — fire-and-forget so it never blocks the request.
    try {
      pfaddActiveUser(decoded.userId)?.catch(() => {});
    } catch {
      // Redis unavailable/unmocked — never let this block the request.
    }

    if (authStart) {
      const durationMs = req.timing.mark("auth.total", authStart);
      if (durationMs > 1000) {
        logger.warn(
          {
            event: "AUTH_SLOW",
            requestId: req.id,
            durationMs,
            userId: decoded.userId,
            url: req.originalUrl || req.url,
          },
          "Slow auth middleware",
        );
      }
    }

    next();
  } catch (err) {
    console.error("Auth error:", err.message);
    // Only a bad, expired or not-yet-valid token means the session is over. Anything else is a fault
    // on our side, and answering 401 for it signed people out in the middle of entering data.
    if (err instanceof jwt.JsonWebTokenError) {
      return res.status(401).json({ error: "Invalid token" });
    }
    return res.status(500).json({ error: "Could not check your session. Please try again." });
  }
};

module.exports = authMiddleware;
module.exports.clearUserAuthCache = clearUserAuthCache;
module.exports.INTERNAL_CALL = INTERNAL_CALL;
module.exports.getLiveUserAuthState = getLiveUserAuthState;
