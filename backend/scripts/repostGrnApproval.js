// Re-posts one GRN's approval voucher (SourceType 'GRN') so its lines carry their cost centres.
//
// postGRNApproval used to give the whole voucher one cost centre, or none when the GRN's items belonged to different
// ones (scripts/backfillPostingCostCentres.js lists those as "re-post them"). It now posts one set of lines per cost
// centre (services/generalLedger.js buildGrnApprovalVoucher); this posts that voucher for a GRN that is already in the
// ledger, with the same voucher number and date, and marks the old lines reversed (IsReversed = 1, kept for the audit
// trail, as everywhere else).
//
// It refuses when the accounts or amounts would change, not just the cost centres: that is a different correction.
// The new voucher is posted first and the old lines reversed after, so a failure leaves the GRN posted once.
//
// Dry run unless APPLY=1. GRN = the GRN's document number (default GRN-2026-00006).
//   GRN=GRN-2026-00006 node scripts/repostGrnApproval.js
//   GRN=GRN-2026-00006 APPLY=1 node scripts/repostGrnApproval.js
// Script Console: paste as-is (it runs in the backend folder) and set GRN, and APPLY = 1 to write.

const fs = require("fs");
const here = (p) => (fs.existsSync(`${__dirname}/../${p}.js`) ? `../${p}` : `./${p}`);
const { connectDB, getPool, closeDB, sql } = require(here("db"));
const { buildGrnApprovalVoucher, postVoucher } = require(here("services/generalLedger"));

const APPLY = process.env.APPLY === "1";
const GRN_NO = String(process.env.GRN || "GRN-2026-00006").trim();
const money = (n) => Number(n || 0).toFixed(2).padStart(12);

(async () => {
  await connectDB();
  const pool = getPool();

  const grnRes = await pool.request().input("No", sql.NVarChar(50), GRN_NO).query(`
    SELECT grn.GRNID, grn.DocNo, grn.GRNNo, grn.GRNDate, grn.GRNItems, grn.TotalAmount, grn.POID, p.CompanyId, p.ProjectId
    FROM dbo.GoodsReceiptNotes grn
    LEFT JOIN dbo.PurchaseOrders p ON p.PurchaseOrderID = grn.POID
    WHERE grn.DocNo = @No OR grn.GRNNo = @No`);
  if (grnRes.recordset.length !== 1) {
    console.log(grnRes.recordset.length ? `${GRN_NO} matches ${grnRes.recordset.length} GRNs; nothing done.` : `No GRN ${GRN_NO}.`);
    return;
  }
  const grn = grnRes.recordset[0];

  const liveRes = await pool.request().input("Id", sql.Int, grn.GRNID).query(`
    SELECT e.EntryId, e.SourceType, e.VoucherNo, e.VoucherDate, e.LHeadId, h.LHeadName, e.DebitAmount, e.CreditAmount,
           e.CostCenterId, cc.Name AS CostCenterName, e.Narration
    FROM dbo.GeneralLedgerEntry e
    LEFT JOIN dbo.AccountHeadMaster h ON h.LHeadId = e.LHeadId
    LEFT JOIN dbo.CostCenter cc ON cc.CostCenterId = e.CostCenterId
    WHERE e.SourceId = @Id AND e.SourceType IN ('GRN', 'GRNPosting') AND e.IsReversed = 0
    ORDER BY e.EntryId`);
  const live = liveRes.recordset.filter((r) => r.SourceType === "GRN");
  if (liveRes.recordset.some((r) => r.SourceType === "GRNPosting")) {
    console.log(`${GRN_NO} is posted through Post to GL (GRNPosting), which already splits by cost centre; nothing done.`);
    return;
  }
  if (!live.length) { console.log(`${GRN_NO} has no live approval posting; nothing done.`); return; }

  let items = [];
  try { items = JSON.parse(grn.GRNItems || "[]"); } catch { items = []; }
  if (!Array.isArray(items)) items = [];
  const voucher = await buildGrnApprovalVoucher(pool, grn, items);
  if (!voucher) { console.log(`${GRN_NO} total is not above zero; nothing done.`); return; }

  const ccIds = [...new Set(voucher.legs.map((l) => l.costCenterId).filter((x) => x != null))];
  const ccNames = new Map();
  if (ccIds.length) {
    const r = await pool.request().query(`SELECT CostCenterId, Name FROM dbo.CostCenter WHERE CostCenterId IN (${ccIds.map(Number).join(",")})`);
    for (const x of r.recordset) ccNames.set(x.CostCenterId, x.Name);
  }
  const headIds = [...new Set(voucher.legs.map((l) => l.lHeadId))];
  const headNames = new Map();
  {
    const r = await pool.request().query(`SELECT LHeadId, LHeadName FROM dbo.AccountHeadMaster WHERE LHeadId IN (${headIds.map(Number).join(",")})`);
    for (const x of r.recordset) headNames.set(x.LHeadId, x.LHeadName);
  }

  console.log(`${GRN_NO} (GRN ${grn.GRNID}), voucher ${live[0].VoucherNo}\n\nNow:`);
  for (const r of live)
    console.log(`  #${r.EntryId}  ${String(r.LHeadName).padEnd(34)} Dr ${money(r.DebitAmount)}  Cr ${money(r.CreditAmount)}  ${r.CostCenterName || "Unassigned"}`);
  console.log(`\nRe-posted:`);
  const fresh = voucher.legs.filter((l) => Math.round((l.debit || 0) * 100) || Math.round((l.credit || 0) * 100));
  for (const l of fresh)
    console.log(`        ${String(headNames.get(l.lHeadId)).padEnd(34)} Dr ${money(l.debit)}  Cr ${money(l.credit)}  ${l.costCenterId != null ? ccNames.get(l.costCenterId) : "Unassigned"}`);

  // Same accounts and amounts, only the split by cost centre may differ.
  const byHead = (rows, h, d, c) => {
    const m = new Map();
    for (const r of rows) m.set(r[h], (m.get(r[h]) || 0) + Math.round(Number(r[d] || 0) * 100) - Math.round(Number(r[c] || 0) * 100));
    return m;
  };
  const was = byHead(live, "LHeadId", "DebitAmount", "CreditAmount");
  const will = byHead(fresh, "lHeadId", "debit", "credit");
  const drift = [...new Set([...was.keys(), ...will.keys()])].filter((h) => (was.get(h) || 0) !== (will.get(h) || 0));
  if (drift.length) {
    console.log(`\nThe accounts or amounts would change too (${drift.map((h) => headNames.get(h) || live.find((r) => r.LHeadId === h)?.LHeadName || h).join(", ")}),`);
    console.log("not just the cost centres. That needs a different correction; nothing done.");
    return;
  }
  const sig = (h, d, c, cc) => `${h}|${Math.round(Number(d || 0) * 100)}|${Math.round(Number(c || 0) * 100)}|${cc ?? ""}`;
  const liveSig = live.map((r) => sig(r.LHeadId, r.DebitAmount, r.CreditAmount, r.CostCenterId)).sort().join(",");
  const freshSig = fresh.map((l) => sig(l.lHeadId, l.debit, l.credit, l.costCenterId ?? voucher.costCenterId)).sort().join(",");
  if (liveSig === freshSig) {
    console.log("\nThe lines already match, cost centres included; nothing to do.");
    return;
  }

  if (!APPLY) { console.log("\nNothing written. Run again with APPLY=1 to re-post."); return; }

  await postVoucher(pool, {
    voucherNo: live[0].VoucherNo,
    voucherDate: live[0].VoucherDate,
    sourceType: "GRN",
    sourceId: grn.GRNID,
    companyId: grn.CompanyId ?? null,
    projectId: grn.ProjectId ?? null,
    costCenterId: voucher.costCenterId,
    createdBy: "script:repostGrnApproval",
    legs: voucher.legs,
  });
  const ids = live.map((r) => Number(r.EntryId));
  const rev = await pool.request().query(`UPDATE dbo.GeneralLedgerEntry SET IsReversed = 1 WHERE EntryId IN (${ids.join(",")}) AND IsReversed = 0`);
  console.log(`\nRe-posted ${fresh.length} line(s); the old ${rev.rowsAffected[0]} line(s) (#${ids.join(", #")}) are marked reversed.`);
})()
  .catch((err) => { console.error("Failed:", err.message); process.exitCode = 1; })
  .finally(() => closeDB().catch(() => {}));
