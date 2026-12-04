"use strict";

// Unit conversion for quantities of one item, so figures kept in different units (8 mm TMT received in KG and in MT)
// are never added up as if they were the same unit. Two sources, both from the masters, nothing hard-coded:
//   - UOMMaster.UOMCategory / BaseFactor (migration 229): units of one physical family convert by their factors
//     (Weight: KG = 1, MT = 1000), for any item.
//   - ItemUOMAlternate (migration 236): an item's own extra units, 1 unit = ConversionFactor of the item's base unit
//     (Item_Master_Group.M_UOM), for ratios no family fixes (cement: 1 CFT = 0.3 Bag).
// A unit the masters can't relate to the base gets no factor (null): the caller keeps it apart rather than guess.

const { sql } = require("../db");

const TTL_MS = 60_000;
let cached = null;

async function loadTables(pool) {
  if (cached && Date.now() - cached.at < TTL_MS) return cached;
  // If the masters can't be read, nothing converts (every unit stands as it is) rather than the page failing.
  let uoms = [];
  try {
    const uomRes = await pool.request().query(`
      SELECT Id, UOMCode, UOMName, Symbol,
             ${await columnOrNull(pool, "dbo.UOMMaster", "UOMCategory")} AS UOMCategory,
             ${await columnOrNull(pool, "dbo.UOMMaster", "BaseFactor")} AS BaseFactor
      FROM dbo.UOMMaster`);
    uoms = uomRes?.recordset || [];
  } catch {
    /* no conversion */
  }
  let alts = [];
  try {
    alts = (await pool.request().query(`
      SELECT UPPER(CONVERT(NVARCHAR(50), ItemId)) AS ItemId, UOMCode, ConversionFactor FROM dbo.ItemUOMAlternate`))?.recordset || [];
  } catch {
    /* before migration 236: no per-item units */
  }
  cached = { at: Date.now(), uoms, alts };
  return cached;
}

async function columnOrNull(pool, table, column) {
  const r = await pool.request()
    .input("t", sql.NVarChar(128), table).input("c", sql.NVarChar(128), column)
    .query("SELECT COUNT(1) AS n FROM sys.columns WHERE object_id = OBJECT_ID(@t) AND name = @c");
  return r?.recordset?.[0]?.n > 0 ? column : "NULL";
}

/** Drop the cached masters (after a UOM or item-unit edit). */
function resetUomConversionCache() {
  cached = null;
}

/** A converter over the current masters. */
async function loadUomConverter(pool) {
  const { uoms, alts } = await loadTables(pool);
  const byKey = new Map();
  for (const u of uoms) {
    for (const k of [u.UOMCode, u.UOMName, u.Symbol]) {
      const key = String(k ?? "").trim().toUpperCase();
      if (key && !byKey.has(key)) byKey.set(key, u);
    }
  }
  // The unit's code wins over another unit's name or symbol spelled the same.
  for (const u of uoms) {
    const key = String(u.UOMCode ?? "").trim().toUpperCase();
    if (key) byKey.set(key, u);
  }
  const altsByItem = new Map();
  for (const a of alts) {
    const f = Number(a.ConversionFactor);
    if (!(f > 0)) continue;
    if (!altsByItem.has(a.ItemId)) altsByItem.set(a.ItemId, new Map());
    altsByItem.get(a.ItemId).set(String(a.UOMCode).trim().toUpperCase(), f);
  }

  /** The master's row for a unit written as its code, name or symbol; null when unknown. */
  const resolve = (text) => {
    const key = String(text ?? "").trim().toUpperCase();
    return key ? byKey.get(key) ?? null : null;
  };
  const codeOf = (text) => resolve(text)?.UOMCode ?? null;
  const family = (code) => {
    const u = resolve(code);
    const f = Number(u?.BaseFactor);
    return u?.UOMCategory && f > 0 ? { cat: u.UOMCategory, f } : null;
  };

  // How many of the item's base unit one `code` is; null when nothing relates them.
  const sizeInBase = (itemKey, code, baseCode) => {
    if (code === baseCode) return 1;
    const itemAlts = altsByItem.get(itemKey);
    if (itemAlts?.has(code)) return itemAlts.get(code);
    const fc = family(code);
    const fb = family(baseCode);
    if (fc && fb && fc.cat === fb.cat) return fc.f / fb.f;
    // Through one of the item's own units of the same family (KG, when the item has MT as an alternate).
    if (fc && itemAlts) {
      for (const [alt, altFactor] of itemAlts) {
        const fa = family(alt);
        if (fa && fa.cat === fc.cat) return (fc.f / fa.f) * altFactor;
      }
    }
    return null;
  };

  /**
   * Multiply a quantity in `from` by this to get it in `to`, for the item `itemId` whose base unit is `baseUom`.
   * null when the masters don't relate the two units.
   */
  const factor = (itemId, from, to, baseUom) => {
    const a = codeOf(from);
    const b = codeOf(to);
    if (!a || !b) return null;
    if (a === b) return 1;
    const fa = family(a);
    const fb = family(b);
    if (fa && fb && fa.cat === fb.cat) return fa.f / fb.f;
    const base = codeOf(baseUom);
    if (!base) return null;
    const itemKey = String(itemId ?? "").toUpperCase();
    const sa = sizeInBase(itemKey, a, base);
    const sb = sizeInBase(itemKey, b, base);
    return sa != null && sb != null && sb !== 0 ? sa / sb : null;
  };

  /** Why `from` can't be put in `to`, in words for the page (what to set in the masters). */
  const whyNot = (from, to) => {
    const a = codeOf(from);
    const b = codeOf(to);
    if (!a) return `"${from}" is not in the UOM Master`;
    if (!b) return `"${to}" is not in the UOM Master`;
    const fa = family(a);
    const fb = family(b);
    if (!fa) return `${a} has no unit family or base factor in the UOM Master`;
    if (!fb) return `${b} has no unit family or base factor in the UOM Master`;
    if (fa.cat !== fb.cat) return `${a} is ${fa.cat} and ${b} is ${fb.cat}: set the conversion on the item's own units`;
    return `No conversion from ${a} to ${b}`;
  };

  return { resolve, codeOf, factor, whyNot };
}

/**
 * The same rule in SQL, for queries that add up StockLedger rows: OUTER APPLYs (to put after the StockLedger join)
 * that give `${p}.Factor`, which takes the ledger row's quantity (in its own UOM, written as code, name or symbol)
 * into its item's base unit (Item_Master_Group.M_UOM). Sum `${slAlias}.Qty * ${p}.Factor` instead of the bare Qty.
 * A unit the masters don't relate to the base, an unknown unit, or an item with no base unit counts as it stands
 * (factor 1), as before.
 */
function ledgerQtyInBaseSql(slAlias = "sl", p = "cv") {
  const uom = `${slAlias}.UOM`;
  return `
      OUTER APPLY (
        SELECT TOP 1 im.M_Id AS ItemGuid, bu.UOMCode, bu.UOMCategory, bu.BaseFactor
        FROM dbo.Item_Master_Group im
        LEFT JOIN dbo.UOMMaster bu ON bu.UOMCode = im.M_UOM
        WHERE CONVERT(NVARCHAR(100), im.M_Id) = CONVERT(NVARCHAR(100), ${slAlias}.ItemID)
      ) ${p}b
      OUTER APPLY (
        SELECT TOP 1 fu.UOMCode, fu.UOMCategory, fu.BaseFactor
        FROM dbo.UOMMaster fu
        WHERE ${uom} IS NOT NULL AND (fu.UOMCode = ${uom} OR UPPER(fu.UOMName) = UPPER(${uom}) OR UPPER(fu.Symbol) = UPPER(${uom}))
        ORDER BY CASE WHEN fu.UOMCode = ${uom} THEN 0 ELSE 1 END
      ) ${p}f
      OUTER APPLY (
        SELECT TOP 1 a.ConversionFactor
        FROM dbo.ItemUOMAlternate a
        WHERE a.ItemId = ${p}b.ItemGuid AND a.UOMCode = ${p}f.UOMCode AND a.ConversionFactor > 0
      ) ${p}a
      OUTER APPLY (
        SELECT CAST(COALESCE(
          CASE WHEN ${p}f.UOMCode IS NULL OR ${p}b.UOMCode IS NULL OR ${p}f.UOMCode = ${p}b.UOMCode THEN 1 END,
          CASE WHEN ${p}f.UOMCategory IS NOT NULL AND ${p}f.UOMCategory = ${p}b.UOMCategory AND ${p}b.BaseFactor > 0
               THEN CAST(${p}f.BaseFactor AS FLOAT) / CAST(${p}b.BaseFactor AS FLOAT) END,
          CAST(${p}a.ConversionFactor AS FLOAT),
          1) AS FLOAT) AS Factor
      ) ${p}`;
}

/** Each item's base unit (Item_Master_Group.M_UOM), by item id as text: Map(id -> UOM code or null). */
async function itemBaseUoms(pool, itemIds) {
  const ids = [...new Set(itemIds.map((x) => String(x)))].filter(Boolean);
  const out = new Map();
  if (!ids.length) return out;
  const req = pool.request();
  const params = ids.map((id, i) => {
    req.input(`i${i}`, sql.NVarChar(100), id);
    return `@i${i}`;
  });
  const r = await req.query(`
    SELECT CONVERT(NVARCHAR(100), M_Id) AS Id, M_UOM AS BaseUOM
    FROM dbo.Item_Master_Group WHERE CONVERT(NVARCHAR(100), M_Id) IN (${params.join(",")})`);
  for (const row of r?.recordset || []) out.set(String(row.Id).toUpperCase(), row.BaseUOM || null);
  return out;
}

/** Rounded to 6 places, so 3.3 MT + 617.76 KG reads 3.91776, not 3.9177600000000004. */
const roundQty = (n) => Math.round(Number(n) * 1e6) / 1e6;

module.exports = { loadUomConverter, resetUomConversionCache, roundQty, ledgerQtyInBaseSql, itemBaseUoms };
