process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret";

const jwt = require("jsonwebtoken");

let mockDbUser = { discontinue: 0, RoleId: 9, roleName: "Accountant" };
let mockRedisStore = new Map();

jest.mock("../db", () => {
  const sql = require("mssql");
  const pool = {
    request: () => ({
      input() {
        return this;
      },
      query: async (text) => {
        if (/FROM dbo\.users/i.test(text)) {
          return { recordset: mockDbUser ? [mockDbUser] : [] };
        }
        return { recordset: [] };
      },
    }),
  };
  return { sql, getPool: () => pool };
});

jest.mock("../redis", () => ({
  USER_VALID_PREFIX: "user-valid:",
  pfaddActiveUser: jest.fn(async () => {}),
  redisGetStrict: jest.fn(async () => null),
  redisGet: jest.fn(async (key) => mockRedisStore.get(key) ?? null),
  redisSet: jest.fn(async (key, val) => {
    mockRedisStore.set(key, val);
  }),
}));

const authMiddleware = require("../middleware/auth");
const { clearUserAuthCache } = authMiddleware;

function runAuth(token) {
  return new Promise((resolve) => {
    const req = {
      headers: { authorization: `Bearer ${token}` },
      originalUrl: "/api/test",
    };
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        resolve({ nextCalled: false, status: this.statusCode, body });
        return this;
      },
    };
    authMiddleware(req, res, () => {
      resolve({ nextCalled: true, user: req.user });
    });
  });
}

describe("auth middleware live RoleId and role sync", () => {
  beforeEach(() => {
    mockRedisStore = new Map();
    mockDbUser = { discontinue: 0, RoleId: 9, roleName: "Accountant" };
    clearUserAuthCache(42);
  });

  test("replaces stale JWT role and roleId with live DB state after role reassignment", async () => {
    const token = jwt.sign(
      { userId: 42, roleId: 1, role: "admin", email: "user@example.com" },
      process.env.JWT_SECRET,
      { expiresIn: "1h" },
    );

    process.env.NODE_ENV = "production";
    try {
      const first = await runAuth(token);
      expect(first.nextCalled).toBe(true);
      expect(first.user.roleId).toBe(9);
      expect(first.user.role).toBe("accounts_head");

      // Admin updates role to 15 (Project Manager) and clears caches
      mockDbUser = { discontinue: 0, RoleId: 15, roleName: "Project Manager" };
      mockRedisStore.clear();
      clearUserAuthCache(42);

      const second = await runAuth(token);
      expect(second.nextCalled).toBe(true);
      expect(second.user.roleId).toBe(15);
      expect(second.user.role).toBe("project manager");
    } finally {
      process.env.NODE_ENV = "test";
    }
  });
});
