// Saving a unit on the UOM Master page without its family or factor must not wipe them: a KG saved that way lost its
// Weight family and stopped converting to MT everywhere.
const express = require("express");
const request = require("supertest");

jest.mock("../redis", () => ({ bumpCacheVersion: jest.fn(async () => {}) }));
jest.mock("../middleware/cache", () => ({ cache: () => (_req, _res, next) => next() }));
jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/requirePageRight", () => ({ requirePageRight: () => (_req, _res, next) => next() }));

let mockInputs;
let mockLastSql;
jest.mock("../db", () => ({
  sql: require("mssql"),
  getPool: () => ({
    request() {
      const req = {
        input: (name, _type, value) => { mockInputs[name] = value; return req; },
        query: async (text) => { mockLastSql = text; return { recordset: [], rowsAffected: [1] }; },
      };
      return req;
    },
  }),
}));

const app = express();
app.use(express.json());
app.use("/uom", require("../routes/uomMaster"));

beforeEach(() => { mockInputs = {}; mockLastSql = ""; });

test("an edit without family or factor keeps the stored ones", async () => {
  const res = await request(app).put("/uom/3").send({ UOMName: "Kilogram", UOMCode: "KG", Symbol: "Kg", IsActive: true });
  expect(res.status).toBe(200);
  expect(mockInputs.SetCategory).toBe(0);
  expect(mockInputs.SetFactor).toBe(0);
  expect(mockLastSql).toMatch(/UOMCategory = CASE WHEN @SetCategory = 1 THEN @UOMCategory ELSE UOMCategory END/);
  expect(mockLastSql).toMatch(/BaseFactor  = CASE WHEN @SetFactor = 1 THEN @BaseFactor ELSE BaseFactor END/);
});

test("an edit that sends them sets them", async () => {
  const res = await request(app).put("/uom/4").send({ UOMName: "Metric Ton", UOMCode: "MT", Symbol: "MT", UOMCategory: "Weight", BaseFactor: 1000 });
  expect(res.status).toBe(200);
  expect(mockInputs.SetCategory).toBe(1);
  expect(mockInputs.UOMCategory).toBe("Weight");
  expect(mockInputs.SetFactor).toBe(1);
  expect(mockInputs.BaseFactor).toBe(1000);
});
