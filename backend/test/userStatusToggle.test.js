process.env.NODE_ENV = "test";

/**
 * End-to-end handler tests for PUT /api/users/:id activation & deactivation:
 * - Deactivating an active user (toggle-only and full-edit)
 * - Reactivating an inactive user
 * - Immediately deactivating again (no 90-day hold)
 * - Self-deactivation guard, reason length guard, 404 on missing user
 * - Auth/session/permission cache invalidation on both transitions
 */
let mockUsers = new Map();
let mockQueries = [];
const mockClearUserAuthCache = jest.fn();
const mockInvalidateUserSession = jest.fn().mockResolvedValue();
const mockInvalidateUserPerm = jest.fn();
const mockInvalidateScope = jest.fn();

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/auth", () => {
  const fn = (req, _res, next) => {
    req.user = { userId: 1, name: "Super Admin", email: "admin@civiliererp.in", role: "super_admin" };
    next();
  };
  fn.clearUserAuthCache = mockClearUserAuthCache;
  return fn;
});
jest.mock("../middleware/permissions", () => ({
  checkPermission: () => (_req, _res, next) => next(),
  userPermissionCache: { invalidate: jest.fn(), invalidateUser: mockInvalidateUserPerm },
  permissionCache: { invalidateAll: jest.fn(), invalidateRole: jest.fn() },
}));
jest.mock("../middleware/role", () => ({
  fullAccessOnly: (_req, _res, next) => next(),
  normalizeRole: (r) => String(r || "").toLowerCase(),
}));
jest.mock("../redis", () => ({
  redisGet: jest.fn(),
  redisSet: jest.fn(),
  redisDel: jest.fn(),
  invalidateUserSession: mockInvalidateUserSession,
  bumpCacheVersion: jest.fn().mockResolvedValue(),
  getCacheVersion: jest.fn().mockResolvedValue(1),
  getRedis: () => null,
}));
jest.mock("../middleware/blacklist", () => ({ blacklistToken: jest.fn() }));
jest.mock("../middleware/cache", () => ({ cache: () => (_req, _res, next) => next() }));
jest.mock("../services/projectScope", () => ({ invalidateProjectScope: mockInvalidateScope }));
jest.mock("../socket", () => ({ getIo: () => ({ to: () => ({ emit: jest.fn() }), in: () => ({}) }) }));
jest.mock("../db", () => ({
  sql: require("mssql"),
  getPool: () => ({
    request: () => {
      const r = {
        inputs: {},
        input(name, _t, v) {
          r.inputs[name] = v;
          return r;
        },
        query: async (text) => {
          mockQueries.push({ text, inputs: { ...r.inputs } });
          if (/COL_LENGTH\('dbo\.users', 'StatusReason'\)/.test(text)) {
            return { recordset: [{ len: 120 }] };
          }
          if (/COL_LENGTH\('dbo\.users', 'WhatsAppNo'\)/.test(text)) {
            return { recordset: [{ len: 20 }] };
          }
          if (/SELECT RoleId, ISNULL\(discontinue, 0\) AS discontinue FROM dbo\.users WHERE id = @id/.test(text)) {
            const u = mockUsers.get(Number(r.inputs.id));
            return { recordset: u ? [{ RoleId: u.RoleId, discontinue: u.discontinue ? 1 : 0 }] : [] };
          }
          if (/UPDATE dbo\.users SET discontinue=@discontinue WHERE id=@id/.test(text)) {
            const u = mockUsers.get(Number(r.inputs.id));
            if (u) u.discontinue = !!r.inputs.discontinue;
            return { recordset: [] };
          }
          if (/UPDATE dbo\.users\s+SET name=@name/.test(text)) {
            const u = mockUsers.get(Number(r.inputs.id));
            if (u) {
              u.name = r.inputs.name;
              u.email = r.inputs.email;
              u.RoleId = r.inputs.RoleId;
              u.discontinue = !!r.inputs.discontinue;
            }
            return { recordset: [] };
          }
          if (/UPDATE dbo\.users SET StatusReason = @reason/.test(text)) {
            const u = mockUsers.get(Number(r.inputs.id));
            if (u) {
              u.StatusReason = r.inputs.reason;
              u.StatusChangedBy = r.inputs.by;
              u.StatusChangedAt = new Date().toISOString();
            }
            return { recordset: [] };
          }
          return { recordset: [] };
        },
      };
      return r;
    },
  }),
}));

const usersRouter = require("../routes/users");

function findPutHandler() {
  const layer = usersRouter.stack.find((l) => l.route && l.route.path === "/:id" && l.route.methods.put);
  const handlers = layer.route.stack;
  return handlers[handlers.length - 1].handle;
}

async function callPut(id, body, actorId = 1) {
  const handler = findPutHandler();
  const req = {
    params: { id: String(id) },
    body,
    user: { userId: actorId, name: "Super Admin", email: "admin@civiliererp.in", role: "super_admin" },
  };
  let statusCode = 200;
  let jsonBody = null;
  const res = {
    locals: {},
    status(code) {
      statusCode = code;
      return res;
    },
    json(data) {
      jsonBody = data;
      return res;
    },
  };
  await handler(req, res);
  return { status: statusCode, body: jsonBody, locals: res.locals };
}

beforeEach(() => {
  mockUsers = new Map([
    [1, { id: 1, name: "Super Admin", email: "admin@civiliererp.in", RoleId: 1, discontinue: false }],
    [
      2,
      {
        id: 2,
        name: "Sanjit Kumar Ray",
        email: "sanjitkumar@civiliererp.in",
        RoleId: 4,
        discontinue: false,
        StatusChangedAt: new Date().toISOString(),
      },
    ],
  ]);
  mockQueries = [];
  jest.clearAllMocks();
});

describe("PUT /api/users/:id activation & deactivation", () => {
  it("deactivates an active user, logs reason, and invalidates auth/session", async () => {
    const res = await callPut(2, { discontinue: true, reason: "Left the organization" });
    expect(res.status).toBe(200);
    expect(mockUsers.get(2).discontinue).toBe(true);
    expect(mockUsers.get(2).StatusReason).toBe("Left the organization");
    expect(res.locals.activityMessage).toBe("Made inactive: Left the organization");
    expect(mockClearUserAuthCache).toHaveBeenCalledWith("2");
    expect(mockInvalidateUserSession).toHaveBeenCalledWith("2");
    expect(mockInvalidateUserPerm).toHaveBeenCalledWith("2");
  });

  it("activates an inactive user and clears cached auth/session", async () => {
    mockUsers.get(2).discontinue = true;
    const res = await callPut(2, { discontinue: false, reason: "Rejoined accounts team" });
    expect(res.status).toBe(200);
    expect(mockUsers.get(2).discontinue).toBe(false);
    expect(mockUsers.get(2).StatusReason).toBe("Rejoined accounts team");
    expect(res.locals.activityMessage).toBe("Made active: Rejoined accounts team");
    expect(mockClearUserAuthCache).toHaveBeenCalledWith("2");
    expect(mockInvalidateUserSession).toHaveBeenCalledWith("2");
  });

  it("allows full round-trip: deactivate -> activate -> deactivate immediately with no 90-day hold", async () => {
    const r1 = await callPut(2, { discontinue: true, reason: "Temporary leave" });
    expect(r1.status).toBe(200);
    expect(mockUsers.get(2).discontinue).toBe(true);

    const r2 = await callPut(2, { discontinue: false, reason: "Returned early" });
    expect(r2.status).toBe(200);
    expect(mockUsers.get(2).discontinue).toBe(false);

    const r3 = await callPut(2, { discontinue: true, reason: "Transfer completed" });
    expect(r3.status).toBe(200);
    expect(mockUsers.get(2).discontinue).toBe(true);
  });

  it("supports activation/deactivation via full-edit payload", async () => {
    const res = await callPut(2, {
      name: "Sanjit Kumar Ray",
      email: "sanjitkumar@civiliererp.in",
      RoleId: 4,
      discontinue: true,
      reason: "Deactivated from edit drawer",
    });
    expect(res.status).toBe(200);
    expect(mockUsers.get(2).discontinue).toBe(true);
    expect(mockUsers.get(2).StatusReason).toBe("Deactivated from edit drawer");
  });

  it("rejects deactivating your own account", async () => {
    const res = await callPut(1, { discontinue: true, reason: "Testing self block" }, 1);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/own account/i);
    expect(mockUsers.get(1).discontinue).toBe(false);
  });

  it("requires at least 5 characters for status change reason", async () => {
    const res = await callPut(2, { discontinue: true, reason: "abc" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at least 5 characters/i);
    expect(mockUsers.get(2).discontinue).toBe(false);
  });

  it("returns 404 when user does not exist", async () => {
    const res = await callPut(999, { discontinue: true, reason: "Nonexistent user" });
    expect(res.status).toBe(404);
  });
});
