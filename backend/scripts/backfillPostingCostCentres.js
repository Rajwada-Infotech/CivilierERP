// Fills in the cost centre on GRN and invoice postings that went to the General Ledger as "Unassigned".
//
// Postings used to take an item's cost centre only from its purchase-order line, which is blank on POs made before
// the item was tagged in Item Master. They now fall back to the item's own cost centre (services/itemCostCentre.js);
// this does the same for what was already posted.
//
// Only the CostCenterId of lines that have none is set; amounts, accounts and voucher numbers are not touched (a cost
// centre is a reporting tag, so this needs no reversal). A document is filled only when every one of its items
// resolves to the same cost centre. One that mixes cost centres would have to be split into separate lines, so it is
// listed and left for a re-post.
//
// Dry run unless APPLY=1.
//   node scripts/backfillPostingCostCentres.js
//   APPLY=1 node scripts/backfillPostingCostCentres.js
// Script Console: paste with ./db and ./services paths (it runs in the backend folder) and set APPLY = 1 to write.

const { connectDB, getPool, closeDB, sql } = require(require("fs").existsSync(__dirname + "/../db.js") ? "../db" : "./db");
const { resolveItemCostCentres } = require(require("fs").existsSync(__dirname + "/../services/itemCostCentre.js") ? "../services/itemCostCentre" : "./services/itemCostCentre");

const APPLY = process.env.APPLY === "1";

const receivedItemIds = (grnItems) => {
  let items = [];
  try { items = JSON.parse(grnItems || "[]"); } catch { items = []; }
  if (!Array.isArray(items)) return [];
  return items
    .filter((it) => Number(it.receivedQty || it.ReceivedQty || 0) > 0 || Number(it.quantity || it.Quantity || 0) > 0 || Number(it.totalAmount || 0) > 0)
    .map((it) => String(it.itemId || it.ItemId || "").trim())
    .filter(Boolean);
};

/** The cost-centre ids (null = none) of every item on these GRNs. */
async function grnCostCentres(pool, grnIds) {
  const out = [];
  for (const grnId of grnIds) {
    const r = await pool.request().input("id", sql.Int, grnId).query("SELECT GRNItems, POID FROM dbo.GoodsReceiptNotes WHERE GRNID = @id");
    const grn = r.recordset[0];
    if (!grn) continue;
    const map = await resolveItemCostCentres(pool, sql, receivedItemIds(grn.GRNItems), grn.POID);
    for (const cc of map.values()) out.push(cc?.id ?? null);
  }
  return out;
}

async function poCostCentres(pool, poId) {
  const r = await pool.request().input("id", sql.Int, poId).query("SELECT CONVERT(NVARCHAR(100), ItemId) AS ItemId FROM dbo.PurchaseOrderItems WHERE PurchaseOrderID = @id");
  const map = await resolveItemCostCentres(pool, sql, r.recordset.map((x) => x.ItemId), poId);
  return [...map.values()].map((cc) => cc?.id ?? null);
}

async function invoiceCostCentres(pool, ebId) {
  const r = await pool.request().input("id", sql.Int, ebId).query("SELECT ESourceType, ESourceId, ELinkedGrnIds FROM dbo.ExpenseBooking WHERE EId = @id");
  const eb = r.recordset[0];
  if (!eb || !eb.ESourceId) return [];
  if (eb.ESourceType === "GRN") {
    let ids = [];
    try { ids = JSON.parse(eb.ELinkedGrnIds || "[]"); } catch { ids = []; }
    ids = (Array.isArray(ids) && ids.length ? ids : [eb.ESourceId]).map((x) => parseInt(x, 10)).filter(Boolean);
    return grnCostCentres(pool, ids);
  }
  if (eb.ESourceType === "PO") return poCostCentres(pool, parseInt(eb.ESourceId, 10));
  return []; // a direct booking has no items to take a cost centre from
}

async function main() {
  await connectDB();
  const pool = getPool();
  const docs = (await pool.request().query(`
    SELECT SourceType, SourceId, MIN(VoucherNo) AS VoucherNo, COUNT(*) AS Lines
    FROM dbo.GeneralLedgerEntry
    WHERE IsReversed = 0 AND CostCenterId IS NULL AND SourceType IN ('GRNPosting', 'GRN', 'InvoicePosting')
    GROUP BY SourceType, SourceId
    ORDER BY SourceType, SourceId
  `)).recordset;
  const ccNames = new Map((await pool.request().query("SELECT CostCenterId, Name FROM dbo.CostCenter")).recordset.map((c) => [c.CostCenterId, c.Name]));

  console.log(`${APPLY ? "APPLY" : "DRY RUN"}: ${docs.length} posted document(s) have lines without a cost centre.\n`);
  const tally = { filled: 0, lines: 0, mixed: [], none: 0 };

  for (const d of docs) {
    const ccs = d.SourceType === "InvoicePosting" ? await invoiceCostCentres(pool, d.SourceId) : await grnCostCentres(pool, [d.SourceId]);
    const distinct = [...new Set(ccs)];
    const label = `${d.SourceType} ${d.SourceId} (${d.VoucherNo})`;
    if (!distinct.length || (distinct.length === 1 && distinct[0] == null)) { tally.none++; continue; }
    if (distinct.length > 1) {
      tally.mixed.push(`${label}: ${distinct.map((id) => (id == null ? "none" : ccNames.get(id) || `#${id}`)).join(", ")}`);
      continue;
    }
    const ccId = distinct[0];
    console.log(`${label}: ${d.Lines} line(s) → ${ccNames.get(ccId) || `#${ccId}`}`);
    tally.filled++;
    tally.lines += d.Lines;
    if (APPLY) {
      await pool.request().input("cc", sql.Int, ccId).input("t", sql.NVarChar(30), d.SourceType).input("id", sql.Int, d.SourceId).query(`
        UPDATE dbo.GeneralLedgerEntry SET CostCenterId = @cc
        WHERE SourceType = @t AND SourceId = @id AND IsReversed = 0 AND CostCenterId IS NULL
      `);
    }
  }

  console.log(`\n${tally.filled} document(s), ${tally.lines} line(s) ${APPLY ? "filled" : "would be filled"}.`);
  console.log(`${tally.none} document(s) left: none of their items has a cost centre (PO line or Item Master).`);
  if (tally.mixed.length) {
    console.log(`${tally.mixed.length} document(s) left: their items name different cost centres, so the lines would have to be split (re-post them):`);
    for (const m of tally.mixed) console.log(`  ${m}`);
  }
  if (!APPLY) console.log("\nNothing written. Run again with APPLY=1 to write.");
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => closeDB().catch(() => {}));
