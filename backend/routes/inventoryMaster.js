const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const { assertGodownAllowed } = require("../services/projectScope");
const { cache } = require("../middleware/cache");
const { fullAccessOnly } = require("../middleware/role");
const { bumpCacheVersion } = require("../redis");
const { loadUomConverter, roundQty } = require("../services/uomConversion");

// Bust cache on restart so UOM join fixes take effect immediately
bumpCacheVersion("inventory-master").catch(() => {});

// ─── Helpers ─────────────────────────────────────────────────────────────────
async function hasColumn(pool, tableName, columnName) {
  const result = await pool
    .request()
    .input("tableName", sql.NVarChar(128), tableName)
    .input("columnName", sql.NVarChar(128), columnName).query(`
      SELECT COUNT(1) AS cnt
      FROM sys.columns
      WHERE object_id = OBJECT_ID(@tableName)
        AND name = @columnName
    `);
  return result.recordset[0].cnt > 0;
}

// ─── Schema cache (probed once on first request, reused thereafter) ───────────
let _schemaCache = null;

async function getSchema(pool) {
  // Re-probed until EntryDate exists, so migration 699 takes effect without a restart.
  if (_schemaCache && _schemaCache.hasEntryDate) return _schemaCache;
  const [hasCreatedDate, hasEntryDate, hasUomCol, hasUomOnItem, hasGodownCol] =
    await Promise.all([
      hasColumn(pool, "dbo.StockLedger", "CreatedDate"),
      hasColumn(pool, "dbo.StockLedger", "EntryDate"),
      hasColumn(pool, "dbo.StockLedger", "UOM"),
      hasColumn(pool, "dbo.Item_Master_Group", "M_UOM"),
      hasColumn(pool, "dbo.StockLedger", "GodownID"),
    ]);
  _schemaCache = {
    hasCreatedDate,
    hasEntryDate,
    hasUomCol,
    hasUomOnItem,
    hasGodownCol,
  };
  return _schemaCache;
}

// The query gives one row per unit an item's stock was kept in (8 mm TMT in KG and in MT). One item is one row, in
// its base unit (Item Master's M_UOM; without one, the unit of its first row): every other unit is converted through
// the masters (services/uomConversion.js) and added in, so the figures and the totals are in one unit. A unit nothing
// relates to the base stays a row of its own, marked Unconverted, rather than being added in as if it were the same.
function mergeIntoBaseUom(sqlRows, conv) {
  const out = [];
  const byItem = new Map();
  for (const r of sqlRows) {
    if (!byItem.has(r.ItemID)) byItem.set(r.ItemID, []);
    byItem.get(r.ItemID).push(r);
  }
  for (const [itemId, list] of byItem) {
    const baseCode = conv.codeOf(list[0].BaseUOMCode) || list.find((r) => r.UOMCode)?.UOMCode || null;
    const baseUom = baseCode ? conv.resolve(baseCode) : null;
    let merged = null;
    const apart = [];
    for (const r of list) {
      const f = !r.UOMCode || !baseCode ? 1 : conv.factor(itemId, r.UOMCode, baseCode, baseCode);
      const q = { OpeningStock: Number(r.OpeningStock || 0), StockIn: Number(r.StockIn || 0), StockOut: Number(r.StockOut || 0) };
      if (f == null) {
        apart.push({ ...r, ...q, Unconverted: true, UnconvertedReason: conv.whyNot(r.UOMCode, baseCode) });
        continue;
      }
      if (!merged) {
        merged = {
          ...r,
          UOMID: baseUom?.Id ?? r.UOMID, UOMName: baseUom?.UOMName ?? r.UOMName,
          UOMCode: baseUom?.UOMCode ?? r.UOMCode, UOMSymbol: baseUom?.Symbol ?? r.UOMSymbol,
          OpeningStock: 0, StockIn: 0, StockOut: 0, ConvertedFrom: [],
        };
      }
      merged.OpeningStock += q.OpeningStock * f;
      merged.StockIn += q.StockIn * f;
      merged.StockOut += q.StockOut * f;
      if (f !== 1 && (q.OpeningStock || q.StockIn || q.StockOut)) {
        merged.ConvertedFrom.push({ UOMCode: r.UOMCode, Closing: roundQty(q.OpeningStock + q.StockIn - q.StockOut), Factor: f });
      }
    }
    if (merged) {
      delete merged.BaseUOMCode;
      merged.OpeningStock = roundQty(merged.OpeningStock);
      merged.StockIn = roundQty(merged.StockIn);
      merged.StockOut = roundQty(merged.StockOut);
      out.push(merged);
    }
    for (const r of apart) {
      delete r.BaseUOMCode;
      out.push(r);
    }
  }
  return out;
}

/**
 * GET /api/inventory-master
 * ?date=YYYY-MM-DD  (default: today)
 * ?godownId=<int>   (required — no default)
 */
router.get("/", cache("inventory-master", 60), async (req, res) => {
  try {
    const pool = getPool();

    // ── Detect optional columns (cached after first request) ─────────────────
    const {
      hasCreatedDate,
      hasEntryDate,
      hasUomCol,
      hasUomOnItem,
      hasGodownCol,
    } = await getSchema(pool);

    const ledgerDateExpr =
      hasCreatedDate && hasEntryDate
        ? "COALESCE(sl.EntryDate, sl.CreatedDate)"
        : hasCreatedDate
          ? "sl.CreatedDate"
          : hasEntryDate
            ? "sl.EntryDate"
            : null;

    // ── Parse params ─────────────────────────────────────────────────────────
    const rawDate = req.query.date;
    const targetDate =
      rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : new Date().toISOString().slice(0, 10);

    const rawDateFrom = req.query.dateFrom;
    const rawDateTo   = req.query.dateTo;
    const dateFrom = rawDateFrom && /^\d{4}-\d{2}-\d{2}$/.test(rawDateFrom) ? rawDateFrom : null;
    const dateTo   = rawDateTo   && /^\d{4}-\d{2}-\d{2}$/.test(rawDateTo)   ? rawDateTo   : targetDate;

    const rawGodownId = req.query.godownId;
    const rawProjectId = req.query.projectId;
    let godownId = rawGodownId ? parseInt(rawGodownId, 10) : null;

    if (!godownId && rawProjectId) {
      // Resolve the godown that belongs to this project
      try {
        const projId = parseInt(rawProjectId, 10);
        const projRes = await pool
          .request()
          .input("projId", sql.Int, projId)
          .query(
            "SELECT TOP 1 GodownID FROM dbo.Godowns WHERE ProjectID=@projId AND IsMain=0 AND IsDeleted=0 ORDER BY GodownID",
          );
        godownId = projRes.recordset[0]?.GodownID || null;
      } catch {
        godownId = null;
      }
    }
    if (!(await assertGodownAllowed(req, res, godownId))) return;

    // ── UOM strategy ─────────────────────────────────────────────────────────
    // Every ledger movement (GRN, Material Issue, Transfer, Stock Update, ...)
    // records its own UOM on StockLedger.UOM. A Stock Update entered in
    // Pieces and a GRN entered in Sq Ft for the same item are NOT the same
    // unit and must never be summed into one "Closing Stock" number under
    // whichever UOM happens to be the item's declared default (M_UOM) — that
    // used to be exactly what this query did, which is why a quantity
    // entered in one UOM could get silently relabeled and added in under a
    // different one. So each distinct UOM actually used for an item within
    // the filtered godown/date window becomes its own row here, keyed on
    // sl.UOM; only an item with NO ledger rows in that window (genuinely
    // zero stock) falls back to its own declared default UOM so it still
    // appears in the list.
    //
    // A movement whose UOM is blank, or is text the UOM master doesn't know (a GRN line saved
    // as "PIECE" while the master calls it PSC), is not a different unit. The ledger UOM is
    // first resolved to a master code by code / name / symbol; whatever can't be resolved
    // belongs to the item's own unit (or its only ledger unit). Otherwise a 650 PSC opening
    // and a 7000 "PIECE" receipt for the same item showed as two lines, with the issue going
    // negative on one.
    const uomKeyExpr = hasUomCol
      ? hasUomOnItem
        ? "COALESCE(ucan.UOMCode, img.M_UOM, solo.OnlyUom, NULLIF(sl.UOM, ''))"
        : "COALESCE(ucan.UOMCode, solo.OnlyUom, NULLIF(sl.UOM, ''))"
      : hasUomOnItem
        ? "img.M_UOM"
        : null;

    let uomJoinClause = "";
    let uomSelect =
      "NULL AS UOMID, NULL AS UOMName, NULL AS UOMCode, NULL AS UOMSymbol";
    let uomGroupBy = "";

    if (uomKeyExpr) {
      uomJoinClause = `OUTER APPLY (
          SELECT TOP 1 um.UOMCode
          FROM dbo.UOMMaster um
          WHERE sl.UOM IS NOT NULL AND (
            um.UOMCode = sl.UOM
            OR UPPER(um.UOMName) = UPPER(sl.UOM)
            OR UPPER(um.Symbol) = UPPER(sl.UOM)
          )
          ORDER BY CASE WHEN um.UOMCode = sl.UOM THEN 0 ELSE 1 END
        ) ucan
        LEFT JOIN (
          SELECT CONVERT(NVARCHAR(50), ItemID) AS ItemKey, MAX(UOM) AS OnlyUom
          FROM dbo.StockLedger
          WHERE UOM IS NOT NULL AND LTRIM(RTRIM(UOM)) <> ''
          GROUP BY CONVERT(NVARCHAR(50), ItemID)
          HAVING COUNT(DISTINCT UOM) = 1
        ) solo ON solo.ItemKey = CONVERT(NVARCHAR(50), img.M_Id)
        LEFT JOIN dbo.UOMMaster uom ON uom.UOMCode = ${uomKeyExpr}`;
      uomSelect =
        "uom.Id AS UOMID, uom.UOMName AS UOMName, uom.UOMCode AS UOMCode, uom.Symbol AS UOMSymbol";
      uomGroupBy = `, ${uomKeyExpr}, uom.Id, uom.UOMName, uom.UOMCode, uom.Symbol`;
    }

    // ── Godown filter ────────────────────────────────────────────────────────
    let godownFilter = "";
    if (hasGodownCol && godownId) {
      godownFilter = "AND sl.GodownID = @godownId";
    }

    // ── Date filter expressions ──────────────────────────────────────────────
    // When dateFrom/dateTo are supplied: opening = before dateFrom, period = dateFrom..dateTo
    // Otherwise fall back to single-date mode (opening = before targetDate, period = targetDate)
    const openingExpr = ledgerDateExpr
      ? `ISNULL(SUM(CASE
           WHEN CAST(${ledgerDateExpr} AS DATE) < ${dateFrom ? "@dateFrom" : "@targetDate"}
           THEN CASE WHEN sl.Type = 'IN' THEN sl.Qty ELSE -sl.Qty END
           ELSE 0
         END), 0)`
      : "0";

    const periodFilter = ledgerDateExpr
      ? dateFrom
        ? `CAST(${ledgerDateExpr} AS DATE) >= @dateFrom AND CAST(${ledgerDateExpr} AS DATE) <= @dateTo`
        : `CAST(${ledgerDateExpr} AS DATE) = @targetDate`
      : null;

    const stockInExpr = periodFilter
      ? `ISNULL(SUM(CASE WHEN ${periodFilter} AND sl.Type = 'IN' THEN sl.Qty ELSE 0 END), 0)`
      : "0";

    const stockOutExpr = periodFilter
      ? `ISNULL(SUM(CASE WHEN ${periodFilter} AND sl.Type = 'OUT' THEN sl.Qty ELSE 0 END), 0)`
      : "0";

    const dateRangeFilter = ledgerDateExpr
      ? `AND (${ledgerDateExpr} IS NULL OR CAST(${ledgerDateExpr} AS DATE) <= ${dateFrom ? "@dateTo" : "@targetDate"})`
      : "";

    // ── Build & run query ────────────────────────────────────────────────────
    const request = pool.request().input("targetDate", sql.Date, targetDate);
    if (dateFrom) {
      request.input("dateFrom", sql.Date, dateFrom);
      request.input("dateTo",   sql.Date, dateTo);
    }
    if (hasGodownCol && godownId) {
      request.input("godownId", sql.Int, godownId);
    }

    // ── Godown name ──────────────────────────────────────────────────────────
    let godownName = null;
    if (hasGodownCol && godownId) {
      try {
        const gdRes = await pool
          .request()
          .input("gid", sql.Int, godownId)
          .query(
            "SELECT TOP 1 GodownName FROM dbo.Godowns WHERE GodownID=@gid AND IsMain=0 AND IsDeleted=0",
          );
        if (gdRes.recordset.length) {
          godownName = gdRes.recordset[0].GodownName ?? null;
        }
      } catch {
        // non-fatal
      }
    }

    const result = await request.query(`
      SELECT
        CONVERT(NVARCHAR(50), img.M_Id)          AS ItemID,
        img.M_Name                               AS ItemName,
        ISNULL(grp.M_Name, img.M_Group)          AS ItemGroupName,
        ${uomSelect},
        ${hasUomOnItem ? "MAX(img.M_UOM)" : "NULL"} AS BaseUOMCode,
        ${openingExpr}                           AS OpeningStock,
        ${stockInExpr}                           AS StockIn,
        ${stockOutExpr}                          AS StockOut,
        NULL                                     AS CustomerRate
      FROM dbo.Item_Master_Group img
      LEFT JOIN dbo.Item_Master_Group grp
        ON grp.M_Id = img.Parent_Id
      LEFT JOIN dbo.StockLedger sl
        ON CONVERT(NVARCHAR(50), sl.ItemID) = CONVERT(NVARCHAR(50), img.M_Id)
        ${godownFilter}
        ${dateRangeFilter}
      ${uomJoinClause}
      WHERE img.Parent_Id IS NOT NULL
      GROUP BY
        img.M_Id, img.M_Name, img.M_Group, grp.M_Name
        ${uomGroupBy}
      ORDER BY ItemGroupName, ItemName
    `);

    const rows = mergeIntoBaseUom(result.recordset, await loadUomConverter(pool)).map((r) => ({
      ...r,
      CustomerRate: r.CustomerRate != null ? Number(r.CustomerRate) : null,
      ClosingStock: roundQty(r.OpeningStock + r.StockIn - r.StockOut),
      GodownName: godownName,
    }));

    res.json({
      date: targetDate,
      godownId,
      godownName,
      data: rows,
      total: rows.length,
    });
  } catch (err) {
    console.error("[inventory-master] GET error:", err.message);
    res.status(500).json({
      error: "Failed to fetch inventory master",
      message: err.message,
    });
  }
});

/**
 * GET /api/inventory-master/item-ledger
 * ?itemId=<int> (required) &godownId=<int> (required)
 * ?date=YYYY-MM-DD  or  ?dateFrom=&dateTo=  (same modes as the main list)
 *
 * Drill-down for the Stock page: every StockLedger movement (GRN receipt,
 * Material Issue, transfer, etc.) behind one item's In/Out figures for the
 * selected godown + period, so a user can trace a number back to the
 * document that produced it.
 */
router.get("/item-ledger", async (req, res) => {
  try {
    const pool = getPool();
    const { hasCreatedDate, hasEntryDate, hasGodownCol, hasUomOnItem } = await getSchema(pool);

    const ledgerDateExpr =
      hasCreatedDate && hasEntryDate
        ? "COALESCE(sl.EntryDate, sl.CreatedDate)"
        : hasCreatedDate
          ? "sl.CreatedDate"
          : hasEntryDate
            ? "sl.EntryDate"
            : null;

    const itemId = req.query.itemId;
    const godownId = req.query.godownId ? parseInt(req.query.godownId, 10) : null;
    if (!(await assertGodownAllowed(req, res, godownId))) return;
    if (!itemId) {
      return res.status(400).json({ error: "itemId is required" });
    }

    const isYmd = (v) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const rawDateFrom = req.query.dateFrom;
    const rawDateTo = req.query.dateTo;
    const dateFrom = isYmd(rawDateFrom) ? rawDateFrom : null;
    // The page sends its To date as dateTo (and no `date`): with no From date that day is the period, as in the main
    // list — it used to fall back to today here, so a past To date showed today's movements.
    const targetDate = isYmd(req.query.date) ? req.query.date : isYmd(rawDateTo) ? rawDateTo : new Date().toISOString().slice(0, 10);
    const dateTo = isYmd(rawDateTo) ? rawDateTo : targetDate;
    // Where the period starts: everything before it is the item's opening stock in the main list.
    const periodStart = dateFrom || targetDate;

    const periodFilter = ledgerDateExpr
      ? dateFrom
        ? `CAST(${ledgerDateExpr} AS DATE) >= @dateFrom AND CAST(${ledgerDateExpr} AS DATE) <= @dateTo`
        : `CAST(${ledgerDateExpr} AS DATE) = @targetDate`
      : "1=0";
    const beforeFilter = ledgerDateExpr ? `CAST(${ledgerDateExpr} AS DATE) < @periodStart` : "1=0";

    const request = pool
      .request()
      .input("itemId", sql.NVarChar(50), String(itemId))
      .input("targetDate", sql.Date, targetDate)
      .input("periodStart", sql.Date, periodStart);
    if (dateFrom) {
      request.input("dateFrom", sql.Date, dateFrom);
      request.input("dateTo", sql.Date, dateTo);
    }

    let godownFilter = "";
    if (hasGodownCol && godownId) {
      request.input("godownId", sql.Int, godownId);
      godownFilter = "AND sl.GodownID = @godownId";
    }

    // The period's movements, then what makes up the opening stock: its balance and the movements before the
    // period (receipts included), so the drill-down accounts for the whole closing figure, not only the period.
    const cols = `sl.StockID, sl.Type, sl.RefType, sl.RefID, sl.DocNo, sl.Qty, sl.UOM, ${ledgerDateExpr ? ledgerDateExpr : "NULL"} AS MovementDate`;
    const result = await request.query(`
      SELECT ${cols}
      FROM dbo.StockLedger sl
      WHERE CONVERT(NVARCHAR(50), sl.ItemID) = @itemId
        ${godownFilter}
        AND ${periodFilter}
      ORDER BY MovementDate DESC, sl.StockID DESC;

      SELECT sl.UOM, ISNULL(SUM(CASE WHEN sl.Type = 'IN' THEN sl.Qty ELSE -sl.Qty END), 0) AS Opening, COUNT(*) AS N
      FROM dbo.StockLedger sl
      WHERE CONVERT(NVARCHAR(50), sl.ItemID) = @itemId
        ${godownFilter}
        AND ${beforeFilter}
      GROUP BY sl.UOM;

      SELECT TOP 1 ${hasUomOnItem ? "M_UOM" : "NULL"} AS BaseUOM
      FROM dbo.Item_Master_Group WHERE CONVERT(NVARCHAR(50), M_Id) = @itemId;

      SELECT TOP 300 ${cols}
      FROM dbo.StockLedger sl
      WHERE CONVERT(NVARCHAR(50), sl.ItemID) = @itemId
        ${godownFilter}
        AND ${beforeFilter}
      ORDER BY MovementDate DESC, sl.StockID DESC;
    `);

    // In the item's base unit, as on the Stock list: a movement entered in another unit is converted and keeps what
    // was entered (EnteredQty / EnteredUOM); one nothing relates to the base keeps its own unit, marked Unconverted.
    const conv = await loadUomConverter(pool);
    const firstUnit = [...result.recordsets[0], ...result.recordsets[2]].map((r) => conv.codeOf(r.UOM)).find(Boolean) || null;
    const baseCode = conv.codeOf(result.recordsets[3]?.[0]?.BaseUOM) || firstUnit;
    const toBase = (qty, uom) => {
      const code = conv.codeOf(uom);
      if (!code || !baseCode || code === baseCode) return { qty, f: 1 };
      const f = conv.factor(itemId, code, baseCode, baseCode);
      return f == null ? { qty, f: null } : { qty: roundQty(qty * f), f };
    };
    const toRow = (r) => {
      const qty = Number(r.Qty || 0);
      const { qty: baseQty, f } = toBase(qty, r.UOM);
      if (f === 1) return { ...r, Qty: qty, UOM: baseCode && conv.codeOf(r.UOM) ? baseCode : r.UOM };
      if (f == null) return { ...r, Qty: qty, Unconverted: true };
      return { ...r, Qty: baseQty, UOM: baseCode, EnteredQty: qty, EnteredUOM: conv.codeOf(r.UOM) };
    };
    const rows = result.recordsets[0].map(toRow);
    const before = { Opening: 0, N: 0 };
    for (const g of result.recordsets[1]) {
      before.N += Number(g.N || 0);
      const { qty, f } = toBase(Number(g.Opening || 0), g.UOM);
      if (f != null) before.Opening += qty;
    }
    before.Opening = roundQty(before.Opening);
    const earlier = result.recordsets[2].map(toRow);

    res.json({
      itemId: String(itemId),
      godownId,
      periodStart,
      data: rows,
      total: rows.length,
      opening: Number(before.Opening || 0),
      baseUom: baseCode,
      earlierCount: Number(before.N || 0),
      earlier,
    });
  } catch (err) {
    console.error("[inventory-master] item-ledger GET error:", err.message);
    res.status(500).json({
      error: "Failed to fetch item ledger",
      message: err.message,
    });
  }
});

/**
 * POST /api/inventory-master/cache-bust
 */
router.post("/cache-bust", fullAccessOnly, async (req, res) => {
  try {
    await bumpCacheVersion("inventory-master");
    res.json({ message: "Inventory master cache cleared" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
module.exports.mergeIntoBaseUom = mergeIntoBaseUom; // for tests
