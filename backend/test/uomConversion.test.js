// Stock kept in different units of one item is converted to the item's base unit before it is added up.
jest.mock("../redis", () => ({ bumpCacheVersion: jest.fn(async () => {}) }));
jest.mock("../middleware/cache", () => ({ cache: () => (_req, _res, next) => next() }));
jest.mock("../services/projectScope", () => ({ assertGodownAllowed: async () => true }));

const UOMS = [
  { Id: 1, UOMCode: "KG", UOMName: "Kilogram", Symbol: "KG", UOMCategory: "Weight", BaseFactor: 1 },
  { Id: 2, UOMCode: "MT", UOMName: "Metric Ton", Symbol: "MT", UOMCategory: "Weight", BaseFactor: 1000 },
  { Id: 3, UOMCode: "BAG", UOMName: "Bag", Symbol: "Bag", UOMCategory: null, BaseFactor: 1 },
  { Id: 4, UOMCode: "CFT", UOMName: "Cubic Feet", Symbol: "CFT", UOMCategory: null, BaseFactor: 1 },
  { Id: 5, UOMCode: "PCS", UOMName: "Pieces", Symbol: "Pcs", UOMCategory: "Count", BaseFactor: 1 },
];
const CEMENT = "11111111-1111-1111-1111-111111111111";
const ALTS = [{ ItemId: CEMENT, UOMCode: "CFT", ConversionFactor: 0.3 }];

const pool = {
  request() {
    const req = {
      input: () => req,
      query: async (text) => {
        if (/sys\.columns/.test(text)) return { recordset: [{ n: 1 }] };
        if (/FROM dbo\.UOMMaster/.test(text)) return { recordset: UOMS };
        if (/FROM dbo\.ItemUOMAlternate/.test(text)) return { recordset: ALTS };
        return { recordset: [] };
      },
    };
    return req;
  },
};
jest.mock("../db", () => ({ sql: require("mssql"), getPool: () => pool }));

const { loadUomConverter, resetUomConversionCache } = require("../services/uomConversion");
const { mergeIntoBaseUom } = require("../routes/inventoryMaster");

beforeEach(() => resetUomConversionCache());

const row = (itemId, uom, base, opening, inQ = 0, outQ = 0) => ({
  ItemID: itemId, ItemName: "x", ItemGroupName: "g", UOMID: null, UOMName: uom, UOMCode: uom, UOMSymbol: uom,
  BaseUOMCode: base, OpeningStock: opening, StockIn: inQ, StockOut: outQ, CustomerRate: null,
});

test("8 mm TMT in KG and in MT becomes one row in the item's unit: 617.76 KG + 3.3 MT = 3.91776 MT", async () => {
  const conv = await loadUomConverter(pool);
  const out = mergeIntoBaseUom([row("TMT", "KG", "MT", 617.76), row("TMT", "MT", "MT", 3.3)], conv);
  expect(out).toHaveLength(1);
  expect(out[0].UOMCode).toBe("MT");
  expect(out[0].OpeningStock).toBeCloseTo(3.91776, 6);
  expect(out[0].ConvertedFrom).toEqual([{ UOMCode: "KG", Closing: 617.76, Factor: 0.001 }]);
});

test("the same stock reads 3917.76 when the item's unit is KG", async () => {
  const conv = await loadUomConverter(pool);
  const out = mergeIntoBaseUom([row("TMT", "KG", "KG", 617.76), row("TMT", "MT", "KG", 3.3)], conv);
  expect(out).toHaveLength(1);
  expect(out[0].OpeningStock).toBeCloseTo(3917.76, 6);
});

test("an item's own unit converts by its own factor (1 CFT of cement = 0.3 Bag)", async () => {
  const conv = await loadUomConverter(pool);
  expect(conv.factor(CEMENT, "CFT", "BAG", "BAG")).toBeCloseTo(0.3, 9);
  expect(conv.factor(CEMENT, "BAG", "CFT", "BAG")).toBeCloseTo(1 / 0.3, 9);
  const out = mergeIntoBaseUom([row(CEMENT, "BAG", "BAG", 10), row(CEMENT, "CFT", "BAG", 100)], conv);
  expect(out).toHaveLength(1);
  expect(out[0].OpeningStock).toBeCloseTo(40, 9);
});

test("units nothing relates stay apart instead of being added in", async () => {
  const conv = await loadUomConverter(pool);
  const out = mergeIntoBaseUom([row("BOLT", "KG", "PCS", 5), row("BOLT", "PCS", "PCS", 200)], conv);
  expect(out).toHaveLength(2);
  expect(out.find((r) => r.UOMCode === "PCS").OpeningStock).toBe(200);
  expect(out.find((r) => r.UOMCode === "KG").Unconverted).toBe(true);
});

test("a unit written as its name or symbol is the same unit", async () => {
  const conv = await loadUomConverter(pool);
  expect(conv.codeOf("metric ton")).toBe("MT");
  expect(conv.factor("TMT", "Kilogram", "mt", "MT")).toBeCloseTo(0.001, 9);
});

test("an unconvertible row says what the masters are missing", async () => {
  const conv = await loadUomConverter(pool);
  expect(conv.whyNot("KG", "PCS")).toBe("KG is Weight and PCS is Count: set the conversion on the item's own units");
  expect(conv.whyNot("BAG", "KG")).toBe("BAG has no unit family or base factor in the UOM Master");
  expect(conv.whyNot("BUNDLE", "KG")).toBe('"BUNDLE" is not in the UOM Master');
  const out = mergeIntoBaseUom([row("BOLT", "KG", "PCS", 5), row("BOLT", "PCS", "PCS", 200)], conv);
  expect(out.find((r) => r.UOMCode === "KG").UnconvertedReason).toContain("KG is Weight and PCS is Count");
});
