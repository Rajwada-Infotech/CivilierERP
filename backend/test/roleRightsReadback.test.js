process.env.NODE_ENV = "test";

let mockRoleRightsRows = [];
let mockUserRightsJson = "[]";
let mockUserRoleId = 5;

jest.mock("../middleware/auth", () => (req, _res, next) => {
  req.user = { userId: 1, id: 1, roleId: 1, role: "admin", email: "admin@example.com" };
  next();
});

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());

jest.mock("../middleware/cache", () => ({
  cache: () => (_req, _res, next) => next(),
}));

jest.mock("../redis", () => ({
  bumpCacheVersion: jest.fn(async () => {}),
}));

jest.mock("../db", () => {
  const sql = require("mssql");
  const fakePool = {
    request: () => ({
      input() {
        return this;
      },
      query: async (text) => {
        if (/FROM dbo\.RoleRights/i.test(text)) {
          return { recordset: mockRoleRightsRows };
        }
        if (/FROM dbo\.UserPageRightsJson/i.test(text)) {
          return { recordset: [{ RightsJson: mockUserRightsJson }] };
        }
        if (/SELECT RoleId FROM dbo\.users/i.test(text)) {
          return { recordset: [{ RoleId: mockUserRoleId }] };
        }
        return { recordset: [] };
      },
    }),
  };
  return { sql, getPool: () => fakePool };
});

const rolesRouter = require("../routes/roles");
const userRightsRouter = require("../routes/userRights");
const { permissionCache, userPermissionCache } = require("../middleware/permissions");

function invokeRouter(router, method, url, body = {}) {
  return new Promise((resolve, reject) => {
    const req = {
      method: method.toUpperCase(),
      url,
      originalUrl: url,
      path: url.split("?")[0],
      headers: {},
      query: {},
      body,
      params: {},
    };
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) {
        this.headers[k.toLowerCase()] = v;
      },
      getHeader(k) {
        return this.headers[k.toLowerCase()];
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        resolve({ status: this.statusCode, body: payload });
        return this;
      },
      send(payload) {
        resolve({ status: this.statusCode, body: payload });
        return this;
      },
      end(payload) {
        resolve({ status: this.statusCode, body: payload });
        return this;
      },
    };
    router.handle(req, res, (err) => {
      if (err) reject(err);
      else resolve({ status: 404, body: null });
    });
  });
}

beforeEach(() => {
  mockRoleRightsRows = [];
  mockUserRightsJson = "[]";
  mockUserRoleId = 5;
  permissionCache.invalidateAll();
  userPermissionCache.invalidateAll();
});

describe("Role & user rights readback", () => {
  test("GET /api/roles/:roleId/rights resolves SQL-seeded SubModule keys and UI-saved rows", async () => {
    mockRoleRightsRows = [
      {
        Module: "Sales",
        SubModule: "sale-order",
        CanView: 1, CanAdd: 1, CanEdit: 0, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0,
      },
      {
        Module: "Civil Work DPR",
        SubModule: "civilworkdpr-room-master",
        CanView: 1, CanAdd: 0, CanEdit: 1, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0,
      },
      {
        Module: "item master",
        SubModule: "item master",
        CanView: 1, CanAdd: 0, CanEdit: 0, CanDelete: 0, CanPrint: 1, CanExport: 0, CanPostApproval: 0,
      },
      {
        Module: "Rights",
        SubModule: "Menu",
        CanView: 1, CanAdd: 0, CanEdit: 1, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0,
      },
    ];

    const res = await invokeRouter(rolesRouter, "GET", "/5/rights");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { page: "sale-order", actions: ["view", "create"] },
      { page: "civilworkdpr-room-master", actions: ["view", "edit"] },
      { page: "item-master", actions: ["view", "print"] },
      { page: "menu-rights", actions: ["view", "edit"] },
    ]);
  });

  test("GET /api/user-rights/:userId/effective returns both effective rightsJson and roleRightsJson", async () => {
    mockRoleRightsRows = [
      {
        Module: "Sales",
        SubModule: "sale-order",
        CanView: 1, CanAdd: 1, CanEdit: 0, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0,
      },
      {
        Module: "Civil Work DPR",
        SubModule: "civilworkdpr-room-master",
        CanView: 1, CanAdd: 0, CanEdit: 0, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0,
      },
    ];
    mockUserRightsJson = JSON.stringify([
      { page: "sale-order", actions: [] },
      { page: "crm-bookings", actions: ["view"] },
    ]);

    const res = await invokeRouter(userRightsRouter, "GET", "/9/effective");
    expect(res.status).toBe(200);
    expect(res.body.rightsJson).toEqual(
      expect.arrayContaining([
        { page: "sale-order", actions: [] },
        { page: "civilworkdpr-room-master", actions: ["view"] },
        { page: "crm-bookings", actions: ["view"] },
      ]),
    );
    expect(res.body.roleRightsJson).toEqual(
      expect.arrayContaining([
        { page: "sale-order", actions: ["view", "create"] },
        { page: "civilworkdpr-room-master", actions: ["view"] },
      ]),
    );
  });

  test("GET /api/user-rights/my uses current dbo.users.RoleId rather than stale JWT roleId", async () => {
    mockUserRoleId = 12;
    mockRoleRightsRows = [
      {
        Module: "CRM",
        SubModule: "crm-bookings",
        CanView: 1, CanAdd: 0, CanEdit: 0, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0,
      },
    ];

    const res = await invokeRouter(userRightsRouter, "GET", "/my");
    expect(res.status).toBe(200);
    expect(res.body.rightsJson).toEqual(
      expect.arrayContaining([
        { page: "crm-bookings", actions: ["view"] },
      ]),
    );
  });
});
