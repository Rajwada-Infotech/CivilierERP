"use strict";

/**
 * The cost centre each received item posts to: the purchase-order line's own tag when it has one, otherwise the
 * item's own tag in Item Master (Item_Master_Group.M_CostCenterId). Used by every GRN and invoice posting, and their
 * previews, so all of them agree. Before, they read only the PO line, which is blank on POs made before the item was
 * tagged (or without a PO at all), and the posting showed "Unassigned" though the item names its cost centre.
 *
 * Returns Map<itemId (string), { id, name, code } | null>.
 */
async function resolveItemCostCentres(pool, sql, itemIds, poId) {
  const ids = [...new Set((itemIds || []).map((id) => String(id ?? "").trim()).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;

  const bind = (req, prefix) => ids.map((id, i) => { req.input(`${prefix}${i}`, sql.NVarChar(100), id); return `@${prefix}${i}`; }).join(",");

  const fromPo = new Map();
  if (poId) {
    const req = pool.request().input("POID", sql.Int, poId);
    const ph = bind(req, "p");
    const r = await req.query(`
      SELECT CONVERT(NVARCHAR(100), ItemId) AS ItemId, CostCenterId
      FROM dbo.PurchaseOrderItems
      WHERE PurchaseOrderID = @POID AND CostCenterId IS NOT NULL AND CONVERT(NVARCHAR(100), ItemId) IN (${ph})
    `);
    for (const row of r.recordset) fromPo.set(row.ItemId, row.CostCenterId);
  }

  const fromItem = new Map();
  const missing = ids.filter((id) => !fromPo.has(id));
  if (missing.length) {
    const req = pool.request();
    const ph = missing.map((id, i) => { req.input(`m${i}`, sql.NVarChar(100), id); return `@m${i}`; }).join(",");
    const r = await req.query(`
      SELECT CONVERT(NVARCHAR(100), M_Id) AS ItemId, MAX(M_CostCenterId) AS CostCenterId
      FROM dbo.Item_Master_Group
      WHERE M_CostCenterId IS NOT NULL AND CONVERT(NVARCHAR(100), M_Id) IN (${ph})
      GROUP BY M_Id
    `);
    for (const row of r.recordset) fromItem.set(row.ItemId, row.CostCenterId);
  }

  const ccIds = [...new Set([...fromPo.values(), ...fromItem.values()])];
  const names = new Map();
  if (ccIds.length) {
    const r = await pool.request().query(`SELECT CostCenterId, Name, Code FROM dbo.CostCenter WHERE CostCenterId IN (${ccIds.map((n) => parseInt(n, 10)).join(",")})`);
    for (const row of r.recordset) names.set(row.CostCenterId, { id: row.CostCenterId, name: row.Name, code: row.Code });
  }

  for (const id of ids) {
    const ccId = fromPo.get(id) ?? fromItem.get(id) ?? null;
    out.set(id, ccId == null ? null : names.get(ccId) || { id: ccId, name: null, code: null });
  }
  return out;
}

module.exports = { resolveItemCostCentres };
