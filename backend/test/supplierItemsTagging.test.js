process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "supplier-items-tagging-test-secret";

/**
 * Bidirectional Supplier <-> Item tagging sync (dbo.SupplierItems + default_supplier_id).
 *
 * Verifies end-to-end both-way sync between AccountHeadMaster (Supplier Master)
 * and Item_Master_Group (Item Master):
 * - Tagging items on Supplier Master updates dbo.SupplierItems, clears stale
 *   default_supplier_id when an item is untagged, and surfaces in GET /api/item-master.
 * - Tagging suppliers (or setting default_supplier_id) on Item Master updates
 *   dbo.SupplierItems and surfaces in GET /api/account-head.
 * - Deleting either side cleans up dbo.SupplierItems and clears default_supplier_id.
 */

const jwt = require("jsonwebtoken");
const request = require("supertest");

jest.mock("../config/env", () => ({ loadEnv: jest.fn(), envPath: "" }));

jest.mock("../logger", () => {
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return logger;
});

jest.mock("../requestLogger", () => (req, _res, next) => {
  req.id = req.headers["x-request-id"] || "supplier-items-tagging-test-request";
  req.log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  next();
});

jest.mock("../routes/dba", () => {
  const express = require("express");
  return express.Router();
});

const mockBumpCacheVersion = jest.fn(async () => {});
jest.mock("../redis", () => ({
  bumpCacheVersion: (...args) => mockBumpCacheVersion(...args),
  redisGet: jest.fn(async () => null),
  redisSet: jest.fn(async () => {}),
  redisGetStrict: jest.fn(async () => null),
  pfaddActiveUser: jest.fn(async () => {}),
  localVersionCache: { invalidate: jest.fn(), get: jest.fn(async () => null), set: jest.fn() },
  permissionCache: { get: jest.fn(async () => null) },
}));

const ITEM_1 = "11111111-1111-1111-1111-111111111111";
const ITEM_2 = "22222222-2222-2222-2222-222222222222";
const ITEM_3 = "33333333-3333-3333-3333-333333333333";
const GROUP_ID = "99999999-9999-9999-9999-999999999999";

const SUPPLIER_CATALOG = new Map([
  [77, { LHeadName: "Acme Cement Co", LHeadCategory: "Goods" }],
  [88, { LHeadName: "Beta Steel Ltd", LHeadCategory: "Goods" }],
]);

let itemsStore = [];
let supplierItemsStore = [];
let deletedSupplierItemsFor = [];

const COLUMN_META_ROWS = [
  "LHeadId", "LHeadName", "LHeadCode", "LHeadType", "LHeadPhone", "LHeadEmail",
  "LHeadAddress", "LHeadContactPerson", "LHeadStatus", "LHeadPaymentTerms",
  "LBranchName", "LGST", "LGSTState", "LCountry", "LBelongsTo", "LDescription",
  "Status", "isEdited", "LGSTType", "LHeadPan", "LHeadCategory", "IsTdsApplicable",
  "CreatedBy", "CreatedAt", "UpdatedBy", "UpdatedAt", "ApprovedBy", "ApprovedAt",
].map((name) => ({ COLUMN_NAME: name, DATA_TYPE: "nvarchar", IS_NULLABLE: "YES" }));

function resetStores() {
  itemsStore = [
    { M_Id: ITEM_1, M_Name: "OPC Cement 53 Grade", M_code: "CEM-53", M_UOM: "BAG", Parent_Id: GROUP_ID, default_supplier_id: null },
    { M_Id: ITEM_2, M_Name: "TMT Steel 12mm", M_code: "STL-12", M_UOM: "MT", Parent_Id: GROUP_ID, default_supplier_id: null },
    { M_Id: ITEM_3, M_Name: "River Sand", M_code: "SND-01", M_UOM: "CFT", Parent_Id: GROUP_ID, default_supplier_id: null },
  ];
  supplierItemsStore = [];
  deletedSupplierItemsFor = [];
}

function makeFakePool() {
  const handleQuery = async (text, inputs) => {
    if (/INFORMATION_SCHEMA\.COLUMNS/i.test(text)) {
      return { recordset: COLUMN_META_ROWS };
    }
    if (/WHERE object_id = OBJECT_ID\(N'dbo\.Item_Master_Group'\)/i.test(text)) {
      return {
        recordset: [
          { name: "M_UOM" },
          { name: "default_supplier_id" },
          { name: "M_GLHeadId" },
          { name: "M_CostCenterId" },
          { name: "M_DaysOfSupply" },
          { name: "M_IsActive" },
        ],
      };
    }
    if (/SELECT OBJECT_ID\('dbo\.SupplierItems'/i.test(text)) {
      return { recordset: [{ tid: 999 }] };
    }
    if (/SELECT COL_LENGTH\('dbo\.Item_Master_Group', 'default_supplier_id'\)/i.test(text)) {
      return { recordset: [{ colLen: 4 }] };
    }
    if (/FROM dbo\.AccountHeadMaster lh/i.test(text)) {
      return {
        recordset: Array.from(SUPPLIER_CATALOG.entries()).map(([id, meta]) => ({
          LHeadId: id,
          LHeadName: meta.LHeadName,
          LHeadType: "S",
          LHeadCategory: meta.LHeadCategory,
          LHeadStatus: true,
          Status: "Active",
        })),
      };
    }
    if (/FROM dbo\.AccountGroup WHERE Code = 'SCS'/i.test(text)) {
      return { recordset: [{ AGId: 42 }] };
    }
    if (/FROM dbo\.users WHERE email = @email/i.test(text)) {
      return { recordset: [] };
    }
    if (/FROM dbo\.Role WHERE LOWER\(RName\)/i.test(text)) {
      return { recordset: [{ RId: 9 }] };
    }
    if (/SELECT Status, RTRIM\(LHeadType\) AS LHeadType FROM dbo\.AccountHeadMaster/i.test(text)) {
      return { recordset: [{ Status: "Active", LHeadType: "S" }] };
    }
    if (/FROM dbo\.SupplierItems si[\s\S]*JOIN dbo\.Item_Master_Group im/i.test(text)) {
      const sids = new Set(
        Object.entries(inputs)
          .filter(([k]) => k.startsWith("sid"))
          .map(([, v]) => v),
      );
      const rows = supplierItemsStore
        .filter((r) => sids.has(r.SupplierLHeadId))
        .map((r) => {
          const item = itemsStore.find((it) => it.M_Id.toLowerCase() === r.ItemId.toLowerCase());
          return {
            SupplierLHeadId: r.SupplierLHeadId,
            ItemId: r.ItemId,
            ItemName: item?.M_Name || "Unknown",
            ItemCode: item?.M_code || null,
            UOM: item?.M_UOM || null,
          };
        });
      return { recordset: rows };
    }
    if (/FROM dbo\.SupplierItems si[\s\S]*JOIN dbo\.AccountHeadMaster supp/i.test(text)) {
      const filterItemId = inputs.itemId ? String(inputs.itemId).toLowerCase() : null;
      const rows = supplierItemsStore
        .filter((r) => !filterItemId || r.ItemId.toLowerCase() === filterItemId)
        .map((r) => {
          const supp = SUPPLIER_CATALOG.get(r.SupplierLHeadId) || { LHeadName: "Unknown", LHeadCategory: null };
          return {
            ItemId: r.ItemId,
            LHeadId: r.SupplierLHeadId,
            LHeadName: supp.LHeadName,
            LHeadCategory: supp.LHeadCategory,
          };
        });
      return { recordset: rows };
    }
    if (/SELECT M_code FROM dbo\.Item_Master_Group WHERE M_Id = @id/i.test(text)) {
      const found = itemsStore.find((it) => it.M_Id.toLowerCase() === String(inputs.id).toLowerCase());
      return { recordset: found ? [{ M_code: found.M_code }] : [] };
    }
    if (/FROM dbo\.Item_Master_Group[\s\S]*UPPER\(LTRIM\(RTRIM\(M_code\)\)\)/i.test(text)) {
      return { recordset: [] };
    }
    if (/FROM dbo\.Item_Master_Group item/i.test(text)) {
      const list = inputs.M_Id
        ? itemsStore.filter((it) => it.M_Id.toLowerCase() === String(inputs.M_Id).toLowerCase())
        : itemsStore;
      return {
        recordset: list.map((it) => ({
          ...it,
          ParentGroupName: "Civil Materials",
          DefaultSupplierName: it.default_supplier_id ? SUPPLIER_CATALOG.get(it.default_supplier_id)?.LHeadName || null : null,
          M_IsActive: true,
        })),
      };
    }
    if (/INSERT INTO dbo\.AccountHeadMaster/i.test(text)) {
      return { recordset: [{ LHeadId: 77 }] };
    }
    if (/INSERT INTO dbo\.Item_Master_Group/i.test(text)) {
      const newId = ITEM_3;
      itemsStore.push({
        M_Id: newId,
        M_Name: inputs.M_Name,
        M_code: inputs.M_code,
        M_UOM: inputs.M_UOM || null,
        Parent_Id: inputs.Parent_Id,
        default_supplier_id: inputs.default_supplier_id ?? null,
      });
      return { recordset: [{ M_Id: newId }] };
    }
    if (/UPDATE dbo\.Item_Master_Group SET[\s\S]*WHERE M_Id = @M_Id/i.test(text)) {
      const idx = itemsStore.findIndex((it) => it.M_Id.toLowerCase() === String(inputs.M_Id).toLowerCase());
      if (idx === -1) return { rowsAffected: [0], recordset: [] };
      itemsStore[idx] = {
        ...itemsStore[idx],
        M_Name: inputs.M_Name,
        M_code: inputs.M_code,
        default_supplier_id: inputs.default_supplier_id ?? null,
      };
      return { rowsAffected: [1], recordset: [] };
    }
    if (/UPDATE img[\s\S]*SET img\.default_supplier_id = NULL/i.test(text)) {
      for (const it of itemsStore) {
        if (
          it.default_supplier_id === inputs.supplierId &&
          !supplierItemsStore.some(
            (si) => si.SupplierLHeadId === inputs.supplierId && si.ItemId.toLowerCase() === it.M_Id.toLowerCase(),
          )
        ) {
          it.default_supplier_id = null;
        }
      }
      return { recordset: [] };
    }
    if (/UPDATE dbo\.Item_Master_Group SET default_supplier_id = NULL WHERE default_supplier_id = @id/i.test(text)) {
      const idNum = Number(inputs.id);
      for (const it of itemsStore) {
        if (it.default_supplier_id === idNum) it.default_supplier_id = null;
      }
      return { recordset: [] };
    }
    if (/DELETE FROM dbo\.SupplierItems WHERE SupplierLHeadId = @supplierId/i.test(text)) {
      supplierItemsStore = supplierItemsStore.filter((r) => r.SupplierLHeadId !== inputs.supplierId);
      return { recordset: [] };
    }
    if (/DELETE FROM dbo\.SupplierItems WHERE SupplierLHeadId = @id/i.test(text)) {
      const idNum = Number(inputs.id);
      deletedSupplierItemsFor.push(idNum);
      supplierItemsStore = supplierItemsStore.filter((r) => r.SupplierLHeadId !== idNum);
      return { recordset: [] };
    }
    if (/DELETE FROM dbo\.SupplierItems WHERE ItemId = @itemId/i.test(text)) {
      const key = String(inputs.itemId).toLowerCase();
      supplierItemsStore = supplierItemsStore.filter((r) => r.ItemId.toLowerCase() !== key);
      return { recordset: [] };
    }
    if (/DELETE FROM dbo\.Item_Master_Group WHERE M_Id = @M_Id/i.test(text)) {
      const key = String(inputs.M_Id).toLowerCase();
      const before = itemsStore.length;
      itemsStore = itemsStore.filter((it) => it.M_Id.toLowerCase() !== key);
      return { rowsAffected: [before - itemsStore.length], recordset: [] };
    }
    if (/IF NOT EXISTS[\s\S]*INSERT INTO dbo\.SupplierItems/i.test(text)) {
      const exists = supplierItemsStore.some(
        (r) => r.SupplierLHeadId === inputs.supplierId && r.ItemId.toLowerCase() === String(inputs.itemId).toLowerCase(),
      );
      if (!exists) {
        supplierItemsStore.push({
          SupplierLHeadId: inputs.supplierId,
          ItemId: String(inputs.itemId),
          CreatedBy: inputs.createdBy,
        });
      }
      return { recordset: [] };
    }
    if (/INSERT INTO dbo\.SupplierItems/i.test(text)) {
      supplierItemsStore.push({
        SupplierLHeadId: inputs.supplierId,
        ItemId: String(inputs.itemId),
        CreatedBy: inputs.createdBy,
      });
      return { recordset: [] };
    }
    if (/SELECT 1 AS hit FROM dbo\.PageRights/i.test(text)) {
      return { recordset: [{ hit: 1 }] };
    }
    if (/SELECT RoleId, RName/i.test(text) || /FROM dbo\.RolePermissions/i.test(text)) {
      return { recordset: [] };
    }
    return { recordset: [] };
  };

  const makeReq = () => {
    const inputs = {};
    const req = {
      input: (name, _type, val) => {
        inputs[name] = val;
        return req;
      },
      query: (text) => handleQuery(text, inputs),
    };
    return req;
  };

  return {
    request: makeReq,
    transaction: () => ({
      begin: jest.fn(async () => {}),
      commit: jest.fn(async () => {}),
      rollback: jest.fn(async () => {}),
      request: makeReq,
    }),
  };
}

let mockPool;
jest.mock("../db", () => {
  const realSql = jest.requireActual("mssql");
  return {
    sql: realSql,
    getPool: () => mockPool,
    connectDB: jest.fn(async () => mockPool),
    getReadPool: () => mockPool,
  };
});

const { createApp } = require("../server");

function makeAdminToken() {
  return jwt.sign(
    { userId: 1, email: "admin@civilier.in", name: "Admin", role: "admin" },
    process.env.JWT_SECRET,
    { expiresIn: "1h" },
  );
}

describe("Bidirectional Supplier <-> Item tagging sync", () => {
  let app;
  let token;

  beforeAll(async () => {
    mockPool = makeFakePool();
    app = await createApp();
    token = makeAdminToken();
  });

  beforeEach(() => {
    resetStores();
    mockBumpCacheVersion.mockClear();
  });

  test("Supplier Master POST tags deduplicated items and Item Master GET immediately reflects them", async () => {
    const res = await request(app)
      .post("/api/account-head")
      .set("Authorization", `Bearer ${token}`)
      .send({
        LHeadName: "Acme Cement Co",
        LHeadType: "S",
        LHeadCategory: "Goods",
        LHeadPan: "AAPFU0939F",
        LGSTType: "Unregistered",
        SuppliedItemIds: [ITEM_1, ITEM_1.toUpperCase(), "not-a-uuid", ITEM_2],
      });

    expect(res.status).toBe(200);
    expect(supplierItemsStore).toHaveLength(2);
    expect(mockBumpCacheVersion).toHaveBeenCalledWith("account-head-master");
    expect(mockBumpCacheVersion).toHaveBeenCalledWith("item-master");

    const itemRes = await request(app)
      .get(`/api/item-master/${ITEM_1}`)
      .set("Authorization", `Bearer ${token}`);
    expect(itemRes.status).toBe(200);
    expect(itemRes.body.SuppliedByIds).toEqual([77]);
    expect(itemRes.body.SuppliedBy).toEqual([
      { LHeadId: 77, LHeadName: "Acme Cement Co", LHeadCategory: "Goods" },
    ]);
  });

  test("Untagging an item in Supplier Master PUT clears stale default_supplier_id on Item Master", async () => {
    itemsStore[0].default_supplier_id = 77;
    supplierItemsStore = [
      { SupplierLHeadId: 77, ItemId: ITEM_1, CreatedBy: "Admin" },
      { SupplierLHeadId: 77, ItemId: ITEM_2, CreatedBy: "Admin" },
    ];

    const res = await request(app)
      .put("/api/account-head/77")
      .set("Authorization", `Bearer ${token}`)
      .send({
        LHeadName: "Acme Cement Co",
        LHeadType: "S",
        LHeadCategory: "Goods",
        LHeadPan: "AAPFU0939F",
        LGSTType: "Unregistered",
        SuppliedItemIds: [ITEM_2],
      });

    expect(res.status).toBe(200);
    expect(supplierItemsStore.map((r) => r.ItemId)).toEqual([ITEM_2]);
    expect(itemsStore[0].default_supplier_id).toBeNull();
  });

  test("Item Master PUT syncs default_supplier_id + supplier_ids and Supplier Master GET reflects them", async () => {
    const putRes = await request(app)
      .put(`/api/item-master/${ITEM_1}`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        M_Name: "OPC Cement 53 Grade",
        M_code: "CEM-53",
        Parent_Id: GROUP_ID,
        default_supplier_id: 77,
        supplier_ids: [88],
      });

    expect(putRes.status).toBe(200);
    expect(mockBumpCacheVersion).toHaveBeenCalledWith("item-master");
    expect(mockBumpCacheVersion).toHaveBeenCalledWith("account-head-master");

    const suppListRes = await request(app)
      .get("/api/account-head?type=S,V")
      .set("Authorization", `Bearer ${token}`);
    expect(suppListRes.status).toBe(200);
    const acme = suppListRes.body.find((s) => s.LHeadId === 77);
    const beta = suppListRes.body.find((s) => s.LHeadId === 88);
    expect(acme.SuppliedItemIds).toEqual([ITEM_1]);
    expect(beta.SuppliedItemIds).toEqual([ITEM_1]);
  });

  test("Item Master POST with default_supplier_id syncs dbo.SupplierItems and Supplier Master GET", async () => {
    itemsStore = itemsStore.filter((it) => it.M_Id !== ITEM_3);
    const createRes = await request(app)
      .post("/api/item-master")
      .set("Authorization", `Bearer ${token}`)
      .send({
        M_Name: "River Sand",
        M_code: "SND-01",
        Parent_Id: GROUP_ID,
        default_supplier_id: 88,
        supplier_ids: [77, 88],
      });

    expect(createRes.status).toBe(201);
    expect(supplierItemsStore.map((r) => r.SupplierLHeadId)).toEqual([77, 88]);

    const itemListRes = await request(app)
      .get("/api/item-master")
      .set("Authorization", `Bearer ${token}`);
    expect(itemListRes.status).toBe(200);
    const sand = itemListRes.body.find((i) => i.M_Id === ITEM_3);
    expect(sand.SuppliedByIds).toEqual([77, 88]);
  });

  test("DELETE supplier cleans up dbo.SupplierItems and clears default_supplier_id; DELETE item cleans up dbo.SupplierItems", async () => {
    itemsStore[0].default_supplier_id = 77;
    supplierItemsStore = [
      { SupplierLHeadId: 77, ItemId: ITEM_1, CreatedBy: "Admin" },
      { SupplierLHeadId: 88, ItemId: ITEM_2, CreatedBy: "Admin" },
    ];

    const delSupp = await request(app)
      .delete("/api/account-head/77")
      .set("Authorization", `Bearer ${token}`);
    expect(delSupp.status).toBe(200);
    expect(deletedSupplierItemsFor).toEqual([77]);
    expect(itemsStore[0].default_supplier_id).toBeNull();
    expect(supplierItemsStore).toHaveLength(1);

    const delItem = await request(app)
      .delete(`/api/item-master/${ITEM_2}`)
      .set("Authorization", `Bearer ${token}`);
    expect(delItem.status).toBe(200);
    expect(supplierItemsStore).toHaveLength(0);
  });
});
