process.env.NODE_ENV = "test";

let mockRoleRightsRows = [];
let mockPageKeys = [];
const mockWrites = [];
let mockUserRightsJson = "[]";
let mockUserRoleId = 5;
let mockRoleName = null;
let mockAuthUser = { userId: 1, id: 1, roleId: 1, role: "admin", email: "admin@example.com" };

jest.mock("../middleware/auth", () => (req, _res, next) => {
  req.user = { ...mockAuthUser };
  next();
});

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());

jest.mock("../middleware/cache", () => ({
  cache: () => (_req, _res, next) => next(),
}));

jest.mock("../redis", () => ({
  bumpCacheVersion: jest.fn(async () => {}),
  invalidateUserSession: jest.fn(async () => {}),
}));

jest.mock("../db", () => {
  const real = require("mssql");
  const sql = Object.assign(Object.create(real), {
    Transaction: class { async begin() {} async commit() {} async rollback() {} },
    Request: class {
      constructor() { this.given = {}; }
      input(name, _type, value) { this.given[name] = value; return this; }
      async query(text) {
        if (!/^\s*SELECT/i.test(text)) { mockWrites.push({ what: text.trim().split(" ")[0], ...this.given }); return { recordset: [] }; }
        return fakePool.request().query(text);
      }
    },
  });
  const fakePool = {
    request: () => ({
      input() {
        return this;
      },
      query: async (text) => {
        if (/FROM dbo\.RoleRights/i.test(text)) {
          return { recordset: mockRoleRightsRows };
        }
        if (/FROM dbo\.PageDefinitions/i.test(text)) {
          return { recordset: mockPageKeys.map((PageKey) => ({ PageKey })) };
        }
        if (/FROM dbo\.UserPageRightsJson/i.test(text)) {
          return { recordset: [{ RightsJson: mockUserRightsJson }] };
        }
        if (/SELECT RoleId FROM dbo\.users/i.test(text)) {
          return { recordset: [{ RoleId: mockUserRoleId }] };
        }
        if (/SELECT RName FROM dbo\.Role/i.test(text)) {
          return { recordset: mockRoleName ? [{ RName: mockRoleName }] : [] };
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
  mockPageKeys = [];
  mockWrites.length = 0;
  mockRoleRightsRows = [];
  mockUserRightsJson = "[]";
  mockUserRoleId = 5;
  mockRoleName = null;
  mockAuthUser = { userId: 1, id: 1, roleId: 1, role: "admin", email: "admin@example.com" };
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
    mockRoleName = "Project Manager";
    mockRoleRightsRows = [
      {
        Module: "CRM",
        SubModule: "crm-bookings",
        CanView: 1, CanAdd: 0, CanEdit: 0, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0,
      },
    ];

    const res = await invokeRouter(userRightsRouter, "GET", "/my");
    expect(res.status).toBe(200);
    expect(res.body.roleId).toBe(12);
    expect(res.body.role).toBe("project manager");
    expect(res.body.rightsJson).toEqual(
      expect.arrayContaining([
        { page: "crm-bookings", actions: ["view"] },
      ]),
    );
  });

  test("GET /api/roles/:roleId/rights returns canonical active page keys on reverse readback", async () => {
    mockRoleRightsRows = [
      { Module: "Admin", SubModule: "DocumentType", CanView: 1, CanAdd: 0, CanEdit: 0, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0 },
      { Module: "Finance", SubModule: "Transactions", CanView: 1, CanAdd: 0, CanEdit: 0, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0 },
      { Module: "UserActivity", SubModule: "List", CanView: 1, CanAdd: 0, CanEdit: 0, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0 },
      { Module: "Engineering", SubModule: "WorkOrders", CanView: 1, CanAdd: 1, CanEdit: 0, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0 },
      { Module: "Material", SubModule: "StockLedger", CanView: 1, CanAdd: 0, CanEdit: 0, CanDelete: 0, CanPrint: 1, CanExport: 0, CanPostApproval: 0 },
      { Module: "Material", SubModule: "CustomerSaleOrders", CanView: 1, CanAdd: 0, CanEdit: 0, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0 },
    ];

    const res = await invokeRouter(rolesRouter, "GET", "/5/rights");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { page: "type-of-doc", actions: ["view"] },
      { page: "trial-balance", actions: ["view"] },
      { page: "activity-browser", actions: ["view"] },
      { page: "engineering-work-order", actions: ["view", "create"] },
      { page: "stock-ledger", actions: ["view", "print"] },
      { page: "customer-sale-orders", actions: ["view"] },
    ]);
  });

  describe("rights stored as a module and a short name", () => {
    const row = (Id, Module, SubModule, more = {}) => ({ Id, Module, SubModule, CanView: 1, CanAdd: 0, CanEdit: 0, CanDelete: 0, CanPrint: 0, CanExport: 0, CanPostApproval: 0, ...more });
    beforeEach(() => {
      mockPageKeys = ["dashboard", "maintenance-dashboard", "maintenance-bills", "loan-dashboard", "records", "balance-sheet"];
      mockRoleRightsRows = [row(1, "Maintenance", "dashboard"), row(2, "Loan", "dashboard"), row(3, "Maintenance", "bills", { CanAdd: 1 }), row(4, "Records", "records"), row(5, "Finance", "Balance Sheet")];
    });

    test("are read as their own pages, not merged into Home", async () => {
      const res = await invokeRouter(rolesRouter, "GET", "/5/rights");
      expect(res.body.map((r) => r.page)).toEqual(["maintenance-dashboard", "loan-dashboard", "maintenance-bills", "records", "balance-sheet"]);
    });

    test("stay untouched when something else is saved", async () => {
      const { body } = await invokeRouter(rolesRouter, "GET", "/5/rights");
      const res = await invokeRouter(rolesRouter, "POST", "/5/rights", { pagePermissions: [...body, { page: "report-pdc", actions: ["view"] }] });
      expect(res.status).toBe(200);
      expect(mockWrites).toEqual([expect.objectContaining({ what: "INSERT", SubModule: "report pdc", CanView: 1 })]);
    });

    test("keep their module and name when changed, and go when taken away", async () => {
      const { body } = await invokeRouter(rolesRouter, "GET", "/5/rights");
      const pagePermissions = body.filter((r) => r.page !== "loan-dashboard").map((r) => (r.page === "maintenance-bills" ? { ...r, actions: ["view"] } : r));
      await invokeRouter(rolesRouter, "POST", "/5/rights", { pagePermissions });
      expect(mockWrites).toEqual([
        { what: "DELETE", Id: 2 },
        { what: "DELETE", Id: 3 },
        expect.objectContaining({ what: "INSERT", Module: "Maintenance", SubModule: "bills", CanView: 1, CanAdd: 0 }),
      ]);
    });
  });

  test("GET /api/roles/:roleId/rights denies non-admin callers without menu-rights view", async () => {
    mockAuthUser = { userId: 22, id: 22, roleId: 5, role: "engineer", email: "eng@example.com" };
    mockRoleRightsRows = [];

    const res = await invokeRouter(rolesRouter, "GET", "/5/rights");
    expect(res.status).toBe(403);
  });

  test("POST /api/roles/:roleId/rights validates pagePermissions array and blocks self/admin escalation", async () => {
    const badRes = await invokeRouter(rolesRouter, "POST", "/5/rights", {});
    expect(badRes.status).toBe(400);

    // Delegate user (marketing_head) with Rights/Menu CanEdit trying to edit own role -> 403
    mockAuthUser = { userId: 25, id: 25, roleId: 6, role: "marketing_head", email: "mh@example.com" };
    mockUserRightsJson = JSON.stringify([{ page: "menu-rights", actions: ["view", "edit"] }]);
    const selfRes = await invokeRouter(rolesRouter, "POST", "/6/rights", {
      pagePermissions: [{ page: "sale-order", actions: ["view"] }],
    });
    expect(selfRes.status).toBe(403);

    // Delegate user trying to grant an admin-only page on another role -> 403
    mockRoleName = "Sales Executive";
    const adminPageRes = await invokeRouter(rolesRouter, "POST", "/7/rights", {
      pagePermissions: [{ page: "users", actions: ["view"] }],
    });
    expect(adminPageRes.status).toBe(403);
  });

  test("DELETE /api/roles/:id refuses deleting a privileged role", async () => {
    mockRoleName = "Super Admin";
    const res = await invokeRouter(rolesRouter, "DELETE", "/1");
    expect(res.status).toBe(403);
  });
});
