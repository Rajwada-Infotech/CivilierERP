// backend/services/generalLedger.js
//
// Double-entry posting engine. Every approved transaction (GRN, Expense
// Booking, Payment Made, Received Payment) posts a balanced voucher here —
// two or more legs sharing a VoucherNo, where total debits = total credits.
//
// Trial Balance reads straight off this table (GROUP BY LHeadId) instead of
// re-deriving balances by scanning source documents per account type.
//
// Posting starts capturing from 2026-06-28 — no historical backfill.

const { sql } = require("../db");
const { REFUND_CLOSED_SQL } = require("../constants/crmStatuses");
const { round2, sumMoney } = require("./bookingUnits");
const { autoCreateFixedAssetsFromGRN } = require("./fixedAssetAutoAlloc");
const { normalizePaymentDimensions } = require("./paymentDimensions");

// ── System GL account names (seeded by migration 125) ───────────────────────
const GL_ACCOUNTS = {
  PURCHASE: "Purchase A/c",
  PENDING_GRN_PROVISION: "PROVISION FOR PENDING GRN A/C",
  PROVISIONAL_CREDIT: "Provisional Credit Available",
  // Singleton pooled "advance to supplier/contractor" head (migration 178,
  // AccountGroup wiring in 230) — was seeded but never actually posted to
  // until postOnAccountAdjustment/postPaymentApproval below.
  ON_ACCOUNT: "Company On Account A/c",
  // Pooled liability for a standalone Received Payment (no invoice,
  // contract, or CRM milestone/booking to apply against) — see
  // postReceivedPaymentApproval below. Migration 424 seeded a new head
  // named "Advance from Customers A/c" for this; migration 425 consolidated
  // it onto the pre-existing "Advance from Customer" head instead (same
  // concept, one head, no "A/c" suffix) — this name must match that head.
  ADVANCE_FROM_CUSTOMERS: "Advance from Customer",
  // Cash-mode counter-account is NOT listed here — since migration 418 it's
  // a real, user-selectable Bank (LHeadType='B'), resolved via
  // getCashInHandBankId() by LHeadCode='CASH-IN-HAND', not this
  // GL-only-lookup name map (see getGLHeadId's LHeadType='GL' filter).
  // Singleton counter-account for Debit Note value adjustments (migration
  // 359) — see postDebitNoteAdjustment below.
  DEBIT_NOTE_ADJUSTMENT: "Debit Note Adjustment A/c",
  // Capitalization account for GRN lines whose Item Master item is tagged
  // M_Type='Fixed Asset' (migration 385) — see postGRNApproval below. Falls
  // back to per-item Item Master GL tag (M_GLHeadId) when one is set.
  FIXED_ASSET: "Fixed Assets A/c",
};

/** Same "advance / on account" Payment Reason match used by newPayment.js's
 * standalone-advance OnAccountLedger hook — kept identical so GL posting and
 * the OA-balance side-effect always agree on what counts as an advance. */
function isAdvancePaymentReason(paymentName) {
  const reasonNorm = (paymentName || "").trim().toLowerCase();
  return (
    reasonNorm.includes("advance") ||
    reasonNorm.includes("on a/c") ||
    reasonNorm.includes("on ac") ||
    reasonNorm.includes("on-account") ||
    reasonNorm.includes("on account")
  );
}

// Small in-process cache — these are fixed system accounts, id never changes
// once seeded, so there's no need to hit the DB on every posting call.
const glHeadIdCache = new Map();

/**
 * Resolve a GL head by its STABLE CODE, falling back to its name.
 *
 * getGLHeadId() below matches on LHeadName, which is a display string a user
 * can edit from Account Head Master. Renaming "Sale of Land" to anything else
 * makes every posting that asks for it throw — at posting time, after the
 * invoice is already approved. LHeadCode is the key that is not meant to change
 * (migrations 472 / 484 set CRM-SALE-INCOME and CRM-SALE-LAND).
 *
 * The name fallback is kept because older databases may predate the codes, so
 * this is strictly more robust than either lookup alone: it survives a rename,
 * and still works where the code was never set.
 */
async function getGLHeadIdByCode(pool, code, fallbackName) {
  const cacheKey = `code:${code}`;
  if (glHeadIdCache.has(cacheKey)) return glHeadIdCache.get(cacheKey);
  const result = await pool
    .request()
    .input("Code", sql.NVarChar(100), code)
    .query(`SELECT TOP 1 LHeadId FROM dbo.AccountHeadMaster WHERE LHeadCode = @Code AND LHeadType = 'GL'`);
  const id = result.recordset[0]?.LHeadId ?? null;
  if (id != null) {
    glHeadIdCache.set(cacheKey, id);
    return id;
  }
  if (!fallbackName) {
    throw new Error(`GL account with code "${code}" not found in AccountHeadMaster (LHeadType='GL')`);
  }
  return getGLHeadId(pool, fallbackName);
}

async function getGLHeadId(pool, name) {
  if (glHeadIdCache.has(name)) return glHeadIdCache.get(name);
  const result = await pool
    .request()
    .input("Name", sql.NVarChar(200), name)
    .query(
      `SELECT TOP 1 LHeadId FROM dbo.AccountHeadMaster WHERE LHeadName = @Name AND LHeadType = 'GL'`,
    );
  const id = result.recordset[0]?.LHeadId ?? null;
  if (!id) {
    throw new Error(
      `GL account "${name}" not found in AccountHeadMaster (LHeadType='GL')`,
    );
  }
  glHeadIdCache.set(name, id);
  return id;
}

// Cash-in-Hand (migration 418) is LHeadType='B' — unlike every other
// GL_ACCOUNTS singleton, it's meant to be user-selectable as a real Bank on
// the Payment page (picking it there locks Payment Mode to Cash), not just
// an invisible fallback — so getGLHeadId's LHeadType='GL' filter can never
// find it. Resolved by LHeadCode instead, same sentinel-lookup convention
// 'DUMMY-BANK' uses elsewhere (Sale Invoice Cash payments, Contract Master
// advance allocation) rather than a name match.
//
// One head PER COMPANY (LHeadCode `CASH-C-<companyId>`), not the single
// global 'CASH-IN-HAND' head migration 418 originally seeded — every
// company's cash payments used to credit that ONE shared bucket, so
// Company A's physical cash-on-hand balance was indistinguishable from
// Company B's. Get-or-create, mirroring loanSanction.js's
// ensureLoanLedgerHead — lazily seeds a company's own head the first time
// it actually makes a cash payment, so no migration/backfill is needed for
// companies that already existed, and new companies get one automatically
// too. The old global 'CASH-IN-HAND' head is left untouched (its
// historical GL activity stays exactly where it is) and is only used as a
// last-resort fallback when a payment has no resolvable companyId at all.
const cashInHandBankIdCache = new Map(); // companyId -> LHeadId
async function ensureCashInHandHead(pool, companyId, createdBy) {
  const code = `CASH-C-${companyId}`;
  const existing = await pool
    .request()
    .input("code", sql.NVarChar(20), code)
    .query(`SELECT LHeadId FROM dbo.AccountHeadMaster WHERE LHeadCode = @code`);
  if (existing.recordset.length) return existing.recordset[0].LHeadId;

  const companyRes = await pool
    .request()
    .input("id", sql.Int, companyId)
    .query(`SELECT name FROM dbo.enterprise WHERE id = @id`);
  const companyName = companyRes.recordset[0]?.name || `Company ${companyId}`;

  const banksGroup = await pool.request().query(`SELECT TOP 1 AGId FROM dbo.AccountGroup WHERE Code = 'BNK'`);
  const banksGroupId = banksGroup.recordset[0]?.AGId ?? null;

  const inserted = await pool
    .request()
    .input("LHeadName", sql.NVarChar(200), `Cash in Hand - ${companyName}`)
    .input("LHeadCode", sql.NVarChar(20), code)
    .input("LHeadAddress", sql.NVarChar(300), "N/A")
    .input("LHeadContactPerson", sql.NVarChar(100), "System Admin")
    .input("LHeadType", sql.VarChar(50), "B")
    .input("LHeadStatus", sql.Bit, 1)
    .input("LBelongsTo", sql.Int, banksGroupId)
    .input("Status", sql.NVarChar(20), "Approved")
    .input("DisplayName", sql.NVarChar(200), `Cash in Hand — ${companyName}`)
    .input("CompanyName", sql.NVarChar(500), companyName)
    .input("CreatedBy", sql.NVarChar(150), createdBy || "system").query(`
      INSERT INTO dbo.AccountHeadMaster
        (LHeadName, LHeadCode, LHeadAddress, LHeadContactPerson, LHeadType, LHeadStatus,
         LBelongsTo, Status, DisplayName, CompanyName, ApprovedBy, ApprovedAt, CreatedBy, CreatedAt)
      OUTPUT INSERTED.LHeadId
      VALUES
        (@LHeadName, @LHeadCode, @LHeadAddress, @LHeadContactPerson, @LHeadType, @LHeadStatus,
         @LBelongsTo, @Status, @DisplayName, @CompanyName, @CreatedBy, SYSDATETIME(), @CreatedBy, SYSDATETIME())
    `);
  try {
    const { bumpCacheVersion } = require("../redis");
    await bumpCacheVersion("account-head-master");
  } catch { /* cache invalidation is best-effort, never block posting on it */ }
  return inserted.recordset[0].LHeadId;
}

async function getCashInHandBankId(pool, companyId, createdBy) {
  if (!companyId) {
    // No resolvable company — fall back to the original global head rather
    // than failing the posting outright (e.g. a payment predating any
    // company scoping, or a party/JV payment where companyId genuinely
    // isn't known).
    const result = await pool
      .request()
      .query(`SELECT TOP 1 LHeadId FROM dbo.AccountHeadMaster WHERE LHeadCode = 'CASH-IN-HAND' AND Status = 'Approved'`);
    return result.recordset[0]?.LHeadId ?? null;
  }
  if (cashInHandBankIdCache.has(companyId)) return cashInHandBankIdCache.get(companyId);
  const id = await ensureCashInHandHead(pool, companyId, createdBy);
  if (id) cashInHandBankIdCache.set(companyId, id);
  return id;
}

/** Resolve an AccountHeadMaster row by exact name match (the established
 * convention in this codebase for Contractor/Supplier links that don't have
 * a direct FK — e.g. ExpenseBooking.EName is literally the chosen head's
 * LHeadName). Returns null if no match. */
async function getHeadIdByName(pool, name) {
  if (!name) return null;
  const result = await pool
    .request()
    .input("Name", sql.NVarChar(200), name)
    .query(
      `SELECT TOP 1 LHeadId FROM dbo.AccountHeadMaster WHERE LHeadName = @Name`,
    );
  return result.recordset[0]?.LHeadId ?? null;
}

/** Has this source document already been posted? Guards against double
 * posting if an approval transition is somehow re-entered. */
async function hasPosting(pool, sourceType, sourceId) {
  const result = await pool
    .request()
    .input("SourceType", sql.NVarChar(30), sourceType)
    .input("SourceId", sql.Int, sourceId)
    .query(
      `SELECT TOP 1 1 AS found FROM dbo.GeneralLedgerEntry WHERE SourceType = @SourceType AND SourceId = @SourceId AND IsReversed = 0`,
    );
  return result.recordset.length > 0;
}

async function hasCompleteFundTransferPosting(pool, ftId) {
  const result = await pool.request().input("id", sql.Int, ftId).query(`
    SELECT ft.TransferType, ft.SourceCompanyId, ft.DestinationCompanyId,
      COUNT(DISTINCT CASE WHEN gle.IsReversed = 0
        AND gle.CompanyId IN (ft.SourceCompanyId, ft.DestinationCompanyId)
        THEN gle.CompanyId END) AS PostedCompanies
    FROM dbo.FundTransfer ft
    LEFT JOIN dbo.GeneralLedgerEntry gle
      ON gle.SourceType = 'FundTransfer' AND gle.SourceId = ft.FTId
    WHERE ft.FTId = @id
    GROUP BY ft.TransferType, ft.SourceCompanyId, ft.DestinationCompanyId
  `);
  const row = result.recordset[0];
  if (!row) return false;
  const expectedCompanies = Number(row.SourceCompanyId) === Number(row.DestinationCompanyId) ? 1 : 2;
  return Number(row.PostedCompanies || 0) === expectedCompanies;
}

async function hasCompanyFundTransferPosting(pool, ftId, companyId) {
  const result = await pool.request()
    .input("id", sql.Int, ftId)
    .input("companyId", sql.Int, companyId)
    .query(`SELECT TOP 1 1 AS found FROM dbo.GeneralLedgerEntry
      WHERE SourceType = 'FundTransfer' AND SourceId = @id AND CompanyId = @companyId AND IsReversed = 0`);
  return result.recordset.length > 0;
}

/**
 * Post a balanced voucher. `legs` is an array of
 *   { lHeadId, debit?, credit?, narration? }
 * Throws unless total debit === total credit to the paisa, on the rounded legs it stores — a balance error here
 * means the calling code's accounting logic is wrong, not a retryable issue.
 */
async function postVoucher(pool, {
  voucherNo,
  voucherDate,
  legs,
  sourceType,
  sourceId,
  companyId = null,
  projectId = null,
  costCenterId = null,
  createdBy = null,
  // Optional direct Fixed-Asset linkage (migration 404) — set by the
  // depreciation / FA-maintenance posting services, NULL for every other
  // module. Stamped onto every leg of the voucher.
  assetId = null,
  finYear = null,
  faItemCode = null,
}) {
  if (!legs || legs.length < 2) {
    throw new Error("postVoucher requires at least 2 legs");
  }

  // Checked on exactly what is stored — each leg to the paisa — and to the paisa, in whole paise. It used to
  // total the unrounded legs, allow a 1-paisa difference, and round each leg only when saving it, so a voucher
  // could pass the check and still be stored a paisa out of balance (one such GRN voucher is on production).
  const paise = (n) => Math.round(round2(n || 0) * 100);
  const debitPaise = legs.reduce((s, l) => s + paise(l.debit), 0);
  const creditPaise = legs.reduce((s, l) => s + paise(l.credit), 0);
  if (debitPaise !== creditPaise) {
    throw new Error(
      `Voucher ${voucherNo} does not balance: debit ${debitPaise / 100} !== credit ${creditPaise / 100}`,
    );
  }

  // All legs must be inserted atomically — a partial write leaves the ledger
  // unbalanced and hasPosting() then blocks any retry. Use a transaction.
  const tx = pool.transaction();
  await tx.begin();
  try {
    for (const leg of legs) {
      if (!leg.lHeadId) throw new Error(`Voucher ${voucherNo} has a leg with no lHeadId`);
      const debit = round2(leg.debit || 0);
      const credit = round2(leg.credit || 0);
      if (debit === 0 && credit === 0) continue;

      await tx
        .request()
        .input("VoucherNo", sql.NVarChar(50), voucherNo)
        .input("VoucherDate", sql.Date, voucherDate)
        .input("LHeadId", sql.Int, leg.lHeadId)
        .input("DebitAmount", sql.Decimal(18, 2), debit)
        .input("CreditAmount", sql.Decimal(18, 2), credit)
        .input("Narration", sql.NVarChar(255), leg.narration || null)
        .input("SourceType", sql.NVarChar(30), sourceType)
        .input("SourceId", sql.Int, sourceId)
        .input("CompanyId", sql.Int, companyId)
        // A leg may name its own project (a merged payment spanning projects); otherwise the voucher's.
        .input("ProjectId", sql.Int, leg.projectId ?? projectId)
        .input("CostCenterId", sql.Int, leg.costCenterId ?? costCenterId)
        .input("CreatedBy", sql.NVarChar(150), createdBy)
        .input("AssetId", sql.Int, assetId)
        .input("FinYear", sql.NVarChar(20), finYear)
        .input("FAItemCode", sql.NVarChar(200), faItemCode).query(`
          INSERT INTO dbo.GeneralLedgerEntry
            (VoucherNo, VoucherDate, LHeadId, DebitAmount, CreditAmount, Narration,
             SourceType, SourceId, CompanyId, ProjectId, CostCenterId, CreatedBy,
             AssetId, FinYear, FAItemCode)
          VALUES
            (@VoucherNo, @VoucherDate, @LHeadId, @DebitAmount, @CreditAmount, @Narration,
             @SourceType, @SourceId, @CompanyId, @ProjectId, @CostCenterId, @CreatedBy,
             @AssetId, @FinYear, @FAItemCode)
        `);
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Module-specific posting rules
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GRN approved — goods received, not yet invoiced (GR/IR clearing pattern).
 * Also the single point where a GRN's items are credited to StockLedger —
 * see the inline comment below for why that's gated on approval rather
 * than GRN creation.
 *   Dr Purchase A/c ................. taxable/base amount of non-fixed-asset lines
 *   Dr Fixed Assets A/c (or item's own GL tag) . taxable/base amount of
 *                                     lines whose Item Master item is tagged
 *                                     M_Type='Fixed Asset' — capitalized
 *                                     straight onto the balance sheet instead
 *                                     of falling into Purchase A/c (an
 *                                     expense-side head), which is why fixed
 *                                     asset purchases never used to show up
 *                                     under the FIXED ASSETS group in Trial
 *                                     Balance/the Balance Sheet.
 *   Dr Provisional Credit Available .. GST amount (input tax credit, pending)
 *   Cr PROVISION FOR PENDING GRN A/C . total incl. GST
 */
/**
 * The voucher postGRNApproval posts for a GRN (SourceType 'GRN'); scripts/repostGrnApproval.js re-posts with it too.
 *   Dr Purchase A/c (or the item's own GL head) / Fixed Asset head ... base amount
 *   Dr Provisional Credit Available ................................ GST (total - base)
 *   Cr Provision for Pending GRN .................................... total incl. GST
 * One set of legs per cost centre (the PO line's, else the item's own — services/itemCostCentre.js), each leg tagged
 * with it. The GST (total - base) is shared out by each item's own GST (its gstAmount, else base x gstPct; by base
 * amount when the items carry neither), the last cost centre taking the paisa rest, so every cost centre's legs balance. A GRN whose items all share one cost centre gets the same legs as before, with that cost centre.
 * Returns null when the GRN total is <= 0.
 */
async function buildGrnApprovalVoucher(pool, grn, items) {
  const totalInclGst = round2(Number(grn.TotalAmount) || 0);
  if (totalInclGst <= 0) return null;
  const docNo = grn.DocNo || grn.GRNNo || `GRN-${grn.GRNID}`;

  // Split the base amount between ordinary Purchase A/c lines and lines whose Item Master item is tagged
  // M_Type='Fixed Asset' (capitalised onto their own head); any item tagged with its own GL Account
  // (Item_Master_Group.M_GLHeadId, migration 295) posts there instead of the shared Purchase A/c.
  const { resolveItemGlHeads } = require("./itemGlHead");
  const itemIds = items.map((it) => it.itemId).filter((id) => id != null).map(String);
  const itemGlMap = await resolveItemGlHeads(pool, sql, itemIds);
  const itemCcs = await require("./itemCostCentre").resolveItemCostCentres(pool, sql, itemIds, grn.POID);

  // cost centre (null = unassigned) -> { purchase: Map<head, bucket>, fixedAsset: Map<head, bucket> }
  const byCc = new Map();
  for (const it of items) {
    const amt = Number(it.totalAmount) || 0;
    const itemId = it.itemId != null ? String(it.itemId) : null;
    const master = itemId ? itemGlMap.get(itemId) : null;
    const ccId = itemId ? (itemCcs.get(itemId)?.id ?? null) : null;
    if (!byCc.has(ccId)) byCc.set(ccId, { purchase: new Map(), fixedAsset: new Map(), gstWeight: 0 });
    const group = byCc.get(ccId);
    const lineGst = Number(it.gstAmount ?? NaN);
    const pct = Number(it.gstPct ?? it.GstPct ?? NaN);
    group.gstWeight += Number.isFinite(lineGst) ? lineGst : Number.isFinite(pct) ? (amt * pct) / 100 : 0;
    const itemName = it.itemName || it.ItemName || it.description || it.Description || null;
    const target = master?.isFixedAsset ? group.fixedAsset : group.purchase;
    const headId = master?.isFixedAsset ? master.glHeadId : (master?.glHeadId ?? null);
    const bucket = target.get(headId) ?? { amount: 0, itemNames: [] };
    bucket.amount += amt;
    if (itemName) bucket.itemNames.push(itemName);
    target.set(headId, bucket);
  }
  if (byCc.size === 0) byCc.set(null, { purchase: new Map(), fixedAsset: new Map(), gstWeight: 0 });

  // See services/grnPosting.js's itemNameSuffix — the same "which item earned this leg" suffix on both GRN paths.
  const itemNameSuffix = (itemNames) => {
    const unique = [...new Set(itemNames)];
    if (unique.length === 0) return "";
    if (unique.length <= 2) return ` — ${unique.join(", ")}`;
    return ` — ${unique[0]} & ${unique.length - 1} more`;
  };

  // Every leg to the paisa: base buckets rounded, the GST the exact rest of the total, shared out by base.
  const groups = [...byCc.entries()].map(([ccId, g]) => {
    const buckets = [...g.purchase.values(), ...g.fixedAsset.values()];
    for (const b of buckets) b.amount = round2(b.amount);
    return { ccId, g, base: sumMoney(buckets, (b) => b.amount), weight: Math.max(0, g.gstWeight) };
  });
  const baseAmount = sumMoney(groups, (x) => x.base);
  const gstAmount = Math.max(0, round2(totalInclGst - baseAmount));
  const totalWeight = groups.reduce((t, x) => t + x.weight, 0);
  const share = (x) => (totalWeight > 0 ? x.weight / totalWeight : baseAmount > 0 ? x.base / baseAmount : 0);
  let gstLeft = gstAmount;
  groups.forEach((x, i) => {
    x.gst = i === groups.length - 1 ? round2(gstLeft) : round2(gstAmount * share(x));
    gstLeft = round2(gstLeft - x.gst);
  });
  // A total below the base (gst clamped to 0) is credited exactly, as before: the last group's credit takes the rest.
  let creditLeft = totalInclGst;

  const purchaseHeadId = await getGLHeadId(pool, GL_ACCOUNTS.PURCHASE);
  const provisionalCreditHeadId = await getGLHeadId(pool, GL_ACCOUNTS.PROVISIONAL_CREDIT);
  const pendingGrnHeadId = await getGLHeadId(pool, GL_ACCOUNTS.PENDING_GRN_PROVISION);

  const split = groups.length > 1;
  const legs = [];
  groups.forEach(({ ccId, g, base, gst }, i) => {
    const costCenterId = ccId;
    const groupNames = [...g.purchase.values(), ...g.fixedAsset.values()].flatMap((b) => b.itemNames);
    for (const [lHeadId, { amount, itemNames }] of g.purchase)
      legs.push({ lHeadId: lHeadId || purchaseHeadId, debit: amount, costCenterId, narration: `GRN ${docNo} — goods received (base)${itemNameSuffix(itemNames)}` });
    for (const [lHeadId, { amount, itemNames }] of g.fixedAsset)
      legs.push({ lHeadId, debit: amount, costCenterId, narration: `GRN ${docNo} — fixed asset received (capitalized)${itemNameSuffix(itemNames)}` });
    legs.push({ lHeadId: provisionalCreditHeadId, debit: gst, costCenterId, narration: `GRN ${docNo} — input GST credit (provisional)${split ? itemNameSuffix(groupNames) : ""}` });
    const credit = i === groups.length - 1 ? round2(creditLeft) : round2(base + gst);
    creditLeft = round2(creditLeft - credit);
    legs.push({ lHeadId: pendingGrnHeadId, credit, costCenterId, narration: `GRN ${docNo} — goods received, not yet invoiced${split ? itemNameSuffix(groupNames) : ""}` });
  });

  return { docNo, legs, costCenterId: split ? null : groups[0].ccId, totalInclGst };
}

async function postGRNApproval(pool, grnId, userEmail) {
  if (await hasPosting(pool, "GRN", grnId))
    return { posted: true, reason: "already posted (idempotent)" };

  // routes/grns.js's POST /:id/post-to-gl (SourceType='GRNPosting') is the
  // authoritative posting path for a GRN — it independently guards against
  // re-entry the same way this function does, but neither ever checked for
  // the OTHER's posting, so a GRN approved (auto-posting here) and later
  // run through the manual "Post to GL" action got double-posted to GL
  // under two different accounting treatments (see migration 410's cleanup
  // of the historical cases this caused). If GRNPosting already handled
  // this GRN, defer to it entirely.
  if (await hasPosting(pool, "GRNPosting", grnId))
    return { posted: true, reason: "already posted via GRNPosting (authoritative)" };

  const result = await pool.request().input("GRNID", sql.Int, grnId).query(`
    SELECT grn.GRNID, grn.DocNo, grn.GRNNo, grn.GRNDate, grn.GRNItems,
           grn.TotalAmount, grn.SupplierID, grn.POID, grn.GodownID,
           p.CompanyId, p.ProjectId
    FROM dbo.GoodsReceiptNotes grn
    LEFT JOIN dbo.PurchaseOrders p ON p.PurchaseOrderID = grn.POID
    WHERE grn.GRNID = @GRNID
  `);
  const grn = result.recordset[0];
  if (!grn) return { posted: false, reason: `GRN ${grnId} not found` };
  if (!grn.SupplierID)
    return { posted: false, reason: `GRN ${grnId} has no SupplierID` };

  let items = [];
  try {
    items = JSON.parse(grn.GRNItems || "[]");
    if (!Array.isArray(items)) items = [];
  } catch {
    items = [];
  }

  const docNo = grn.DocNo || grn.GRNNo || `GRN-${grnId}`;

  // Credit the warehouse now that the delivery has cleared approval — stock
  // deliberately does NOT move at GRN creation (a Draft/Pending GRN hasn't
  // been vetted yet, so it shouldn't inflate available stock). This is the
  // single place a GRN's items ever get counted. Delete-then-insert makes
  // it idempotent against re-entrant approval attempts. Runs independently
  // of the GL voucher below — a zero/negative-value GRN (e.g. free samples)
  // still received real, countable goods even if there's nothing to post
  // to accounts.
  await pool
    .request()
    .input("RefID", sql.Int, grnId)
    .query(`DELETE FROM StockLedger WHERE RefType = 'GRN' AND RefID = @RefID`);
  for (const item of items) {
    if (item.itemId && Number(item.receivedQty) > 0) {
      await pool
        .request()
        .input("ItemID", sql.NVarChar(50), item.itemId)
        .input("Qty", sql.Decimal(18, 2), Number(item.receivedQty))
        .input("UOM", sql.NVarChar(20), item.uom || null)
        .input("RefID", sql.Int, grnId)
        .input("DocNo", sql.NVarChar(100), docNo)
        .input("GodownID", sql.Int, grn.GodownID || null).query(`
          INSERT INTO StockLedger (ItemID, Qty, UOM, Type, RefType, RefID, DocNo, GodownID, CreatedDate)
          VALUES (@ItemID, @Qty, @UOM, 'IN', 'GRN', @RefID, @DocNo, @GodownID, GETDATE())
        `);
    }
  }

  // Fixed-asset-tagged items (Item Master M_Type='Fixed Asset') get a
  // Pending Fixed Asset Record row the moment they're physically received —
  // regardless of whether this GRN ends up postable to GL below (e.g. a
  // free/zero-value receipt still received a real, trackable asset).
  try {
    await autoCreateFixedAssetsFromGRN(pool, grnId, userEmail);
  } catch (err) {
    console.error(`[postGRNApproval] fixed-asset auto-allocation failed for GRN ${grnId} (non-fatal):`, err.message);
  }

  const voucher = await buildGrnApprovalVoucher(pool, grn, items);
  if (!voucher)
    return { posted: false, stockPosted: true, reason: `GRN ${grnId} total is ${round2(Number(grn.TotalAmount) || 0)} (<= 0)` };

  await postVoucher(pool, {
    voucherNo: voucher.docNo,
    voucherDate: grn.GRNDate,
    sourceType: "GRN",
    sourceId: grnId,
    companyId: grn.CompanyId ?? null,
    projectId: grn.ProjectId ?? null,
    costCenterId: voucher.costCenterId,
    createdBy: userEmail,
    legs: voucher.legs,
  });
  return { posted: true, stockPosted: true };
}

/**
 * Expense Booking approved.
 *
 * GRN-sourced: the invoice is now matched to the GRN — clear the GR/IR
 * provision into a real supplier liability.
 *   Dr PROVISION FOR PENDING GRN A/C . GRN's incl-GST total
 *   Dr Purchase A/c .................. billing-term delta, if ENetAmount
 *                                       differs from the GRN total (e.g.
 *                                       freight added at booking time) —
 *                                       simplification: lumped onto
 *                                       Purchase A/c rather than a
 *                                       dedicated "Other Charges" GL
 *   Cr Supplier ....................... final payable (ENetAmount)
 *
 * Non-GRN-sourced (PO / WO_PO / WORK_DONE / standalone):
 *   Dr Purchase A/c ................... EAmount (basic/taxable)
 *   Dr Provisional Credit Available ... ENetAmount - EAmount (GST + terms,
 *                                       simplification: not split further)
 *   Cr Supplier/Contractor ............ ENetAmount, resolved by matching
 *                                       EName to AccountHeadMaster.LHeadName
 *                                       (the existing convention in this
 *                                       codebase — EName IS the chosen
 *                                       head's label when no source doc
 *                                       supplies a stricter FK)
 */
async function postExpenseBookingApproval(pool, ebId, userEmail) {
  if (await hasPosting(pool, "ExpenseBooking", ebId))
    return { posted: true, reason: "already posted (idempotent)" };

  // routes/expenseBooking.js's POST /:id/post-to-gl (SourceType='InvoicePosting')
  // is the authoritative posting path for an invoice — it independently
  // guards against re-entry the same way this function does, but neither
  // ever checked for the OTHER's posting, so an invoice approved (auto-
  // posting here) and later run through the manual "Post to GL" action got
  // double-credited to the vendor under two different accounting treatments
  // (see migration 409's cleanup of the historical cases this caused). If
  // InvoicePosting already handled this invoice, defer to it entirely.
  if (await hasPosting(pool, "InvoicePosting", ebId))
    return { posted: true, reason: "already posted via InvoicePosting (authoritative)" };

  const result = await pool.request().input("Eid", sql.Int, ebId).query(`
    SELECT eb.Eid, eb.EDocNo, eb.EDocDate, eb.EAmount, eb.ENetAmount,
           eb.ESourceType, eb.ESourceId, eb.EName, eb.ECompanyId, eb.EProjectName,
           eb.EBillingTermsData, eb.LHeadId
    FROM dbo.ExpenseBooking eb
    WHERE eb.Eid = @Eid
  `);
  const eb = result.recordset[0];
  if (!eb) return { posted: false, reason: `ExpenseBooking ${ebId} not found` };

  const netAmount = Number(eb.ENetAmount ?? eb.EAmount) || 0;
  if (netAmount <= 0)
    return { posted: false, reason: `ExpenseBooking ${ebId} net amount is ${netAmount} (<= 0)` };

  const companyId = eb.ECompanyId ?? null;
  const projectId = Number.isFinite(parseInt(eb.EProjectName, 10))
    ? parseInt(eb.EProjectName, 10)
    : null;
  const docNo = eb.EDocNo || `EXB-${ebId}`;
  const voucherDate = eb.EDocDate;

  if (eb.ESourceType === "GRN" && eb.ESourceId) {
    const grnId = parseInt(eb.ESourceId, 10);
    const grnResult = await pool
      .request()
      .input("GRNID", sql.Int, grnId)
      .query(
        `SELECT GRNID, TotalAmount, SupplierID FROM dbo.GoodsReceiptNotes WHERE GRNID = @GRNID`,
      );
    const grn = grnResult.recordset[0];
    if (!grn || !grn.SupplierID)
      return {
        posted: false,
        reason: `ExpenseBooking ${ebId}: source GRN ${grnId} missing or has no SupplierID`,
      };

    const grnTotal = Number(grn.TotalAmount) || 0;
    // eb.ENetAmount is the GST-inclusive payable; when it's unset (older/
    // incompletely-saved bookings) the module-level `netAmount` above falls
    // back to eb.EAmount — the taxable BASE amount, not tax-inclusive — which
    // silently credited the supplier only the base amount instead of the
    // full invoice payable. For a GRN-linked booking the GRN's own
    // (incl-GST) TotalAmount is the correct fallback instead.
    //
    // A SET-but-wrong ENetAmount hits the exact same problem through a
    // different door: the (delta = effectiveNetAmount - grnTotal) legs
    // below exist to route a genuine billing-term adjustment (freight,
    // discount) to Purchase A/c instead of the supplier — but when
    // EBillingTermsData has no actual terms recorded, there's no legitimate
    // reason for ENetAmount to differ from the GRN's own total at all, so a
    // mismatch there is data corruption, not a real adjustment. Trusting it
    // anyway silently routed the gap (here, the GST portion) to Purchase
    // A/c instead of the supplier, understating what they're actually owed.
    let billingTerms = [];
    try {
      const parsed = eb.EBillingTermsData ? JSON.parse(eb.EBillingTermsData) : [];
      if (Array.isArray(parsed)) billingTerms = parsed;
    } catch { /* malformed — treat as no terms */ }
    const hasBillingTerms = billingTerms.length > 0;
    const effectiveNetAmount = eb.ENetAmount != null && (hasBillingTerms || Number(eb.ENetAmount) === grnTotal)
      ? netAmount
      : grnTotal;
    const delta = effectiveNetAmount - grnTotal; // billing-term adjustment, can be negative

    const pendingGrnHeadId = await getGLHeadId(
      pool,
      GL_ACCOUNTS.PENDING_GRN_PROVISION,
    );
    const purchaseHeadId = await getGLHeadId(pool, GL_ACCOUNTS.PURCHASE);

    const legs = [
      {
        lHeadId: pendingGrnHeadId,
        debit: grnTotal,
        narration: `${docNo} — clear GR/IR provision against GRN`,
      },
      {
        lHeadId: grn.SupplierID,
        credit: effectiveNetAmount,
        narration: `${docNo} — supplier liability booked`,
      },
    ];
    if (Math.abs(delta) > 0.01) {
      // Net debit-side adjustment to balance the voucher when billing terms
      // change the final payable vs. the GRN's original incl-GST total.
      if (delta > 0) {
        legs.push({
          lHeadId: purchaseHeadId,
          debit: delta,
          narration: `${docNo} — billing term adjustment`,
        });
      } else {
        legs.push({
          lHeadId: purchaseHeadId,
          credit: -delta,
          narration: `${docNo} — billing term adjustment`,
        });
      }
    }

    await postVoucher(pool, {
      voucherNo: docNo,
      voucherDate,
      sourceType: "ExpenseBooking",
      sourceId: ebId,
      companyId,
      projectId,
      createdBy: userEmail,
      legs,
    });
    return { posted: true };
  }

  // Non-GRN sourced (PO / WO_PO / WORK_DONE / standalone)
  // eb.LHeadId is the actual FK to the chosen party — use it directly.
  // eb.EName is a free-text purpose/description field on a direct (TOD)
  // booking ("Payment for Shiv Shakti Building Materials"), NOT
  // necessarily the party's exact ledger name, despite this function's
  // old assumption that "EName IS the chosen head's label" — an exact
  // string match against it silently failed (posted:false, no error
  // surfaced anywhere) for the vast majority of TOD bookings, leaving
  // their invoice liability permanently unposted even after a payment
  // against them was posted. Falls back to the EName match only for
  // older rows saved before LHeadId existed on this table.
  const supplierHeadId = eb.LHeadId || (await getHeadIdByName(pool, eb.EName));
  // can't determine counter-account — skip rather than guess wrong
  if (!supplierHeadId)
    return {
      posted: false,
      reason: `ExpenseBooking ${ebId}: no LHeadId set and EName "${eb.EName}" did not match any AccountHeadMaster head`,
    };

  const baseAmount = round2(Number(eb.EAmount) || 0);
  const gstAndTerms = Math.max(0, round2(netAmount - baseAmount));

  // Multi Expense Head tagging (migration 303, dbo.ExpenseHeadAllocation) —
  // a direct/TOD booking can tag its own Dr leg(s) to specific GL heads
  // instead of the generic Purchase A/c, e.g. "Director or Partner
  // Remuneration" rather than every direct payment lumping into Purchase.
  // routes/expenseBooking.js's create/update handlers already validate that
  // these rows sum to the booking's own net (GST-inclusive) amount before
  // saving — see the comment there: "each row is its own future Dr leg...
  // together they must add up to exactly what's owed to the supplier". This
  // function used to ignore the table entirely and always debit Purchase
  // A/c for the base amount, silently discarding the user's chosen head the
  // moment the booking got approved.
  const { getAllocations } = require("./expenseHeadAllocation");
  const allocations = await getAllocations(pool, sql, "ExpenseBooking", ebId);
  const allocSum = Math.round(allocations.reduce((s, a) => s + a.amount, 0) * 100) / 100;
  const useAllocations = allocations.length > 0 && Math.abs(allocSum - netAmount) < 0.5;

  let debitLegs;
  if (useAllocations) {
    // The heads can differ from the invoice total by its round-off (up to 50 paise, the tolerance the booking
    // screen allows); the last head carries the exact rest so the voucher balances. Before, the legs were the
    // heads as entered and postVoucher refused anything off by more than a paisa — approving such a booking
    // failed (or, off by exactly a paisa, posted out of balance).
    debitLegs = allocations.map((a) => ({
      lHeadId: a.lHeadId,
      debit: round2(a.amount),
      narration: `${docNo} — ${a.lHeadName || "expense booked"}`,
    }));
    const last = debitLegs[debitLegs.length - 1];
    const rest = round2(round2(netAmount) - sumMoney(debitLegs.slice(0, -1), (l) => l.debit));
    if (rest >= 0) last.debit = rest; // never a negative leg: a head too small to carry it posts as entered
  } else {
    const purchaseHeadId = await getGLHeadId(pool, GL_ACCOUNTS.PURCHASE);
    const provisionalCreditHeadId = await getGLHeadId(
      pool,
      GL_ACCOUNTS.PROVISIONAL_CREDIT,
    );
    debitLegs = [
      {
        lHeadId: purchaseHeadId,
        debit: baseAmount,
        narration: `${docNo} — expense booked (base)`,
      },
      {
        lHeadId: provisionalCreditHeadId,
        debit: gstAndTerms,
        narration: `${docNo} — GST / billing terms`,
      },
    ];
  }

  await postVoucher(pool, {
    voucherNo: docNo,
    voucherDate,
    sourceType: "ExpenseBooking",
    sourceId: ebId,
    companyId,
    projectId,
    createdBy: userEmail,
    legs: [
      ...debitLegs,
      {
        lHeadId: supplierHeadId,
        credit: netAmount,
        narration: `${docNo} — supplier/contractor liability`,
      },
    ],
  });
  return { posted: true };
}

/**
 * Payment Made approved.
 *   Dr Supplier/Contractor ... reduces what we owe them
 *   Cr Bank ................... cash leaves the bank
 *
 * The supplier/contractor head is resolved via the linked ExpenseBooking
 * (PExpenseRef → EDocNo): exact FK through the GRN if GRN-sourced, otherwise
 * name match on EName. If there's no expense ref to resolve from, the
 * posting is skipped rather than guessing the wrong counter-account.
 */
// Resolves the counter-account (supplier/contractor AccountHeadMaster row)
// a payment should post against. Shared by postPaymentApproval below and by
// newPayment.js's own posting endpoints, which previously searched for a
// system-generated GL head literally named "supplier"/"creditor" — no such
// account exists (every vendor has their own ledger), so that always failed
// with "Supplier/Creditor system ledger not configured."
//
// Precedence:
//   1. Contract-linked payment (advance against a Contract, no real invoice
//      yet) — resolve straight from the Contract's own party tag. Takes
//      priority because for this case PExpenseRef (if set at all) holds the
//      Contract's own DocNo, not a real ExpenseBooking reference.
//   2. PExpenseRef → the linked ExpenseBooking's own resolved supplier
//      (GRN's SupplierID, or a name-matched head for other source types).
//   3. PPartyId — the direct party picked on the payment form, last resort.
async function resolvePaymentSupplierHeadId(pool, payment) {
  let supplierHeadId = null;

  if (payment.ContractId) {
    const contractResult = await pool
      .request()
      .input("ContractId", sql.Int, payment.ContractId)
      .query(`SELECT ContactPartyId FROM dbo.Contract WHERE ContractId = @ContractId`);
    supplierHeadId = contractResult.recordset[0]?.ContactPartyId ?? null;
  }

  if (!supplierHeadId && payment.PExpenseRef) {
    // EMI payments store PExpenseRef as "{parentEDocNo}-EMI-{n}".
    // Strip the suffix to resolve the parent booking for GL purposes.
    const lookupRef = payment.PExpenseRef.replace(/-EMI-\d+$/i, "");

    const ebResult = await pool
      .request()
      .input("EDocNo", sql.NVarChar(100), lookupRef)
      .query(`
        SELECT eb.ESourceType, eb.ESourceId, eb.EName
        FROM dbo.ExpenseBooking eb
        WHERE eb.EDocNo = @EDocNo
      `);
    const eb = ebResult.recordset[0];
    if (eb) {
      if (eb.ESourceType === "GRN" && eb.ESourceId) {
        const grnResult = await pool
          .request()
          .input("GRNID", sql.Int, parseInt(eb.ESourceId, 10))
          .query(`SELECT SupplierID FROM dbo.GoodsReceiptNotes WHERE GRNID = @GRNID`);
        supplierHeadId = grnResult.recordset[0]?.SupplierID ?? null;
      } else {
        supplierHeadId = await getHeadIdByName(pool, eb.EName);
      }
    }
  }

  // Direct-invoice / manual payments carry PPartyId (AccountHeadMaster.LHeadId)
  // straight from the party picker — the last, most literal fallback.
  if (!supplierHeadId && payment.PPartyId) {
    supplierHeadId = payment.PPartyId;
  }

  return supplierHeadId;
}

async function postPaymentApproval(pool, paymentId, userEmail) {
  if (await hasPosting(pool, "NewPayment", paymentId))
    return { posted: true, reason: "already posted (idempotent)" };

  // routes/newPayment.js's POST /:id/post-to-gl (SourceType='PaymentPosting')
  // is the authoritative posting path for a payment — it independently
  // guards against re-entry the same way this function does, but neither
  // ever checked for the OTHER's posting, so a payment approved (auto-
  // posting here) and later run through the manual "Post to GL" action got
  // double-posted under two different accounting treatments (same bug
  // class as GRN/GRNPosting and ExpenseBooking/InvoicePosting). If
  // PaymentPosting already handled this payment, defer to it entirely.
  if (await hasPosting(pool, "PaymentPosting", paymentId))
    return { posted: true, reason: "already posted via PaymentPosting (authoritative)" };

  const result = await pool
    .request()
    .input("PPaymentID", sql.Int, paymentId)
    .query(`
      SELECT PPaymentID, Status, PAmount, PDate, PBankID, PMode, PExpenseRef, DocNo,
             PCompany, PProject, ContractId, PPartyId, PPaymentName, JVLineId,
             ISNULL(TDSAmount, 0) AS TDSAmount, TDSId
      FROM dbo.NewPayment
      WHERE PPaymentID = @PPaymentID
    `);
  const payment = result.recordset[0];
  if (!payment) return { posted: false, reason: `Payment ${paymentId} not found` };
  if (payment.Status !== "Approved") return { skipped: true, reason: `Payment ${paymentId} is ${payment.Status}, not Approved` };

  // Cash-mode payments never carry a PBankID (Payment.tsx disables the Bank
  // field for Cash) — that company's own Cash-in-Hand head stands in for
  // the bank leg instead of hard-failing for lack of one.
  let bankId = payment.PBankID;
  if (!bankId && payment.PMode === "Cash") {
    bankId = await getCashInHandBankId(pool, parseInt(payment.PCompany, 10) || null, userEmail).catch(() => null);
  }
  if (!bankId)
    return { posted: false, reason: `Payment ${paymentId} has no PBankID (bank account)` };

  const amount = Number(payment.PAmount) || 0;
  if (amount <= 0)
    return { posted: false, reason: `Payment ${paymentId} amount is ${amount} (<= 0)` };

  // A payment saved from the form holds the company's and project's NAME; the ledger needs their ids (parseInt of a name is NaN,
  // which posted the entries with no company and no project).
  const dims = await normalizePaymentDimensions(pool, { PCompany: payment.PCompany, PProject: payment.PProject });
  const companyId = parseInt(dims.PCompany, 10);
  const projectId = parseInt(dims.PProject, 10);
  const docNo = payment.DocNo || `PMT-${paymentId}`;

  // Loan disbursement (Customer Loan's original "Company to Customer"
  // direction — we lend TO a customer, money goes OUT via NewPayment) —
  // this Payment IS the loan's own real bank-side leg. Debit the loan's
  // own BorrowerLHeadId (the customer's shadow ledger head, e.g.
  // "Loan - <CustomerName>") directly instead of falling through to
  // resolvePaymentSupplierHeadId below, which would land on PPartyId — the
  // customer's ORDINARY head (the same one used for regular sales/AR), a
  // different account entirely, silently orphaning this entry from the
  // loan's own bookkeeping instead of the two tying together into one
  // trail. Mirrors postReceivedPaymentApproval's identical fix for the
  // opposite (money coming in) direction.
  const loanDisbursementRes = await pool
    .request()
    .input("PaymentId", sql.Int, paymentId)
    .query(`
      SELECT LoanId, LoanNo, BorrowerLHeadId FROM dbo.LoanSanction
      WHERE DisbursementPaymentType = 'NewPayment' AND DisbursementPaymentId = @PaymentId
    `);
  if (loanDisbursementRes.recordset.length) {
    const loan = loanDisbursementRes.recordset[0];
    if (!loan.BorrowerLHeadId) {
      return { posted: false, reason: `Loan ${loan.LoanNo} has no BorrowerLHeadId — cannot post this disbursement.` };
    }
    await postVoucher(pool, {
      voucherNo: docNo,
      voucherDate: payment.PDate,
      sourceType: "NewPayment",
      sourceId: paymentId,
      companyId: Number.isFinite(companyId) ? companyId : null,
      projectId: Number.isFinite(projectId) ? projectId : null,
      createdBy: userEmail,
      legs: [
        { lHeadId: loan.BorrowerLHeadId, debit: amount, narration: `${docNo} — loan disbursement sent (${loan.LoanNo})` },
        { lHeadId: bankId, credit: amount, narration: `${docNo} — loan disbursement sent (${loan.LoanNo})` },
      ],
    });
    return { posted: true };
  }

  // Loan repayment via NewPayment — not exercised by any current caller
  // (every loan type's repayment goes through Received Payment instead,
  // see postReceivedPaymentApproval's matching guard), but the /:id/pay
  // route does accept newPaymentId, so guard it the same way in case that
  // ever changes: the loan's own repayment posting (SourceType=
  // 'LoanRepayment') would already cover it completely.
  const loanRepaymentRes = await pool
    .request()
    .input("PaymentId", sql.Int, paymentId)
    .query(`SELECT TOP 1 LoanId FROM dbo.LoanPayment WHERE NewPaymentId = @PaymentId`);
  if (loanRepaymentRes.recordset.length) {
    return {
      posted: false,
      reason: `This Payment settles LoanId ${loanRepaymentRes.recordset[0].LoanId}'s repayment — already posted via the loan's own repayment GL entry (see the loan's Posting tab), not posted again here.`,
    };
  }

  // TDS (migration 304) — when set, the credit side splits into Bank (net
  // of TDS) + TDS Payable; every debit-side branch below (Expense Head
  // allocations, standalone advance, or a normal supplier payment) keeps
  // debiting its full, un-reduced amount — only the credit legs change.
  //
  // Invoice-linked payments (PExpenseRef set) are the one exception: TDS
  // was already carved out as its own liability leg when the INVOICE
  // itself was posted (see routes/expenseBooking.js post-to-gl). The
  // payment's own TDSAmount here is only an inherited display/eligibility
  // snapshot (tds.js's resolveInvoiceLinkedTds — "Section 8, read-only
  // inheritance, not re-selected") — applying it to the payment's own GL
  // split too would post a SECOND TDS Payable credit for the same amount,
  // double-counting the liability. Only a standalone/contract payment
  // (no linked invoice, TDS never deducted anywhere else yet) should
  // actually split TDS out of its own posting. A payment settling a
  // Journal Voucher line (JVLineId) is the same case: TDS, if any, was
  // already withheld as its own liability leg when the JV was posted.
  const tdsAmount = (payment.PExpenseRef || payment.JVLineId) ? 0 : Number(payment.TDSAmount) || 0;
  if (tdsAmount > amount) {
    return { posted: false, reason: `Payment ${paymentId}: TDS amount (₹${tdsAmount}) exceeds the payment amount (₹${amount}) — data issue, re-save the payment.` };
  }
  let tdsPayableHeadId = null;
  if (tdsAmount > 0) {
    // TDS withheld on the payment is credited to TDS Payable A/c.
    const { getPaymentTdsHeadId } = require("./tds");
    tdsPayableHeadId = await getPaymentTdsHeadId(pool, sql, payment.TDSId);
    if (!tdsPayableHeadId) {
      return { posted: false, reason: `Payment ${paymentId}: TDS Payable system ledger not configured.` };
    }
  }
  const bankAndTdsLegs = (bankId, bankNarration, tdsNarration) => [
    { lHeadId: bankId, credit: amount - tdsAmount, narration: bankNarration },
    ...(tdsAmount > 0 ? [{ lHeadId: tdsPayableHeadId, credit: tdsAmount, narration: tdsNarration }] : []),
  ];

  // Direct Expense Payment (migration 303, dbo.ExpenseHeadAllocation) — pays
  // one or more Expense Heads straight from the bank, with no invoice,
  // contract, or party involved at all. When present, these ARE the debit
  // legs; the whole supplier/party/advance resolution below is skipped
  // entirely (there is no counter-party to resolve).
  const { getAllocations } = require("./expenseHeadAllocation");
  const allocations = await getAllocations(pool, sql, "NewPayment", paymentId);
  if (allocations.length > 0) {
    const allocSum = Math.round(allocations.reduce((s, a) => s + a.amount, 0) * 100) / 100;
    if (Math.abs(allocSum - amount) > 0.5) {
      return {
        posted: false,
        reason: `Payment ${paymentId}: Expense Head amounts (₹${allocSum.toFixed(2)}) no longer add up to the payment amount (₹${amount.toFixed(2)}) — re-save the payment before approving.`,
      };
    }
    await postVoucher(pool, {
      voucherNo: docNo,
      voucherDate: payment.PDate,
      sourceType: "NewPayment",
      sourceId: paymentId,
      companyId: Number.isFinite(companyId) ? companyId : null,
      projectId: Number.isFinite(projectId) ? projectId : null,
      createdBy: userEmail,
      legs: [
        ...allocations.map((a) => ({
          lHeadId: a.lHeadId,
          debit: a.amount,
          narration: `${docNo} — ${a.lHeadName} (direct expense payment)`,
        })),
        ...bankAndTdsLegs(bankId, `${docNo} — direct expense payment`, `${docNo} — TDS`),
      ],
    });
    return { posted: true };
  }

  // "Merge invoices into one payment" (migration 501) — one payment
  // settling several ExpenseBooking invoices at once, all sharing the same
  // supplier. Posted as ONE Dr-Supplier leg PER invoice (so the GL stays
  // traceable to each invoice's own amount, same as the Direct Expense
  // Payment case above) + a single combined Bank/Cash credit leg for the
  // total — the actual cash movement really is one payment, not several.
  // No TDS leg here: see isMergedForTds's comment in newPayment.js — every
  // invoice already carries its own, already-posted TDS.
  const { getLinks } = require("./paymentExpenseBookingLink");
  const mergedLinks = await getLinks(pool, sql, paymentId);
  if (mergedLinks.length > 0) {
    const linkSum = Math.round(mergedLinks.reduce((s, l) => s + l.allocatedAmount, 0) * 100) / 100;
    if (Math.abs(linkSum - amount) > 0.5) {
      return {
        posted: false,
        reason: `Payment ${paymentId}: merged invoice amounts (₹${linkSum.toFixed(2)}) no longer add up to the payment amount (₹${amount.toFixed(2)}) — re-save the payment before approving.`,
      };
    }
    const mergedSupplierHeadId = await resolvePaymentSupplierHeadId(pool, payment);
    if (!mergedSupplierHeadId) {
      return { posted: false, reason: `Payment ${paymentId}: could not resolve the merged payment's supplier/party account.` };
    }
    await postVoucher(pool, {
      voucherNo: docNo,
      voucherDate: payment.PDate,
      sourceType: "NewPayment",
      sourceId: paymentId,
      companyId: Number.isFinite(companyId) ? companyId : null,
      projectId: Number.isFinite(projectId) ? projectId : null,
      createdBy: userEmail,
      legs: [
        ...mergedLinks.map((l) => ({
          lHeadId: mergedSupplierHeadId,
          debit: l.allocatedAmount,
          projectId: l.projectId ?? undefined,
          narration: `${docNo} — ${l.eDocNo} (merged payment)`,
        })),
        { lHeadId: bankId, credit: amount, narration: `${docNo} — payment made (merged invoices)` },
      ],
    });
    return { posted: true };
  }

  // A standalone advance/on-account payment (no invoice, no contract — see
  // newPayment.js's matching OnAccountLedger CREDIT hook) is booked as an
  // advance ASSET, not a reduction of what we owe the party — so its Dr leg
  // goes to the pooled "Company On Account A/c" head instead of the party's
  // own payable head. Everything else (a real invoice payment) keeps
  // debiting the party head as before.
  const isStandaloneAdvance =
    !payment.PExpenseRef && !payment.ContractId && payment.PPartyId &&
    isAdvancePaymentReason(payment.PPaymentName);

  const supplierHeadId = isStandaloneAdvance
    ? await getGLHeadId(pool, GL_ACCOUNTS.ON_ACCOUNT)
    : await resolvePaymentSupplierHeadId(pool, payment);

  if (!supplierHeadId)
    return {
      posted: false,
      reason: payment.PExpenseRef
        ? `Payment ${paymentId}: could not resolve supplier from expense ref "${payment.PExpenseRef}"`
        : `Payment ${paymentId}: no PExpenseRef/ContractId/PPartyId, cannot resolve counter-account`,
    };

  await postVoucher(pool, {
    voucherNo: docNo,
    voucherDate: payment.PDate,
    sourceType: "NewPayment",
    sourceId: paymentId,
    companyId: Number.isFinite(companyId) ? companyId : null,
    projectId: Number.isFinite(projectId) ? projectId : null,
    createdBy: userEmail,
    legs: [
      {
        lHeadId: supplierHeadId,
        debit: amount,
        narration: isStandaloneAdvance
          ? `${docNo} — advance / on account payment`
          : `${docNo} — payment made`,
      },
      ...bankAndTdsLegs(bankId, `${docNo} — payment made`, `${docNo} — TDS`),
    ],
  });
  return { posted: true };
}

/**
 * On Account Adjustment — applies a party's existing advance balance against
 * an invoice's outstanding payable. Pure internal transfer, no cash/bank
 * account involved (per explicit spec — replaces the old "Dummy Bank"
 * synthetic-payment mechanism entirely):
 *
 *   Dr <party's own head>            (reduces what we owe them — Payable)
 *   Cr Company On Account A/c        (reduces the pooled advance asset)
 *
 * sourceId is the OnAccountLedger.OAId row this settles, so hasPosting()
 * guards each individual adjustment idempotently.
 */
async function postOnAccountAdjustment(pool, {
  oaId,
  partyHeadId,
  amount,
  expenseRef,
  voucherDate,
  companyId = null,
  projectId = null,
  createdBy = null,
}) {
  if (await hasPosting(pool, "OnAccountAdjustment", oaId))
    return { posted: true, reason: "already posted (idempotent)" };

  const onAccountHeadId = await getGLHeadId(pool, GL_ACCOUNTS.ON_ACCOUNT);
  const voucherNo = `OA-ADJ-${expenseRef}-${oaId}`;

  await postVoucher(pool, {
    voucherNo,
    voucherDate,
    sourceType: "OnAccountAdjustment",
    sourceId: oaId,
    companyId,
    projectId,
    createdBy,
    legs: [
      {
        lHeadId: partyHeadId,
        debit: amount,
        narration: `${voucherNo} — On Account adjusted against invoice ${expenseRef}`,
      },
      {
        lHeadId: onAccountHeadId,
        credit: amount,
        narration: `${voucherNo} — On Account adjusted against invoice ${expenseRef}`,
      },
    ],
  });
  return { posted: true, voucherNo };
}

/** Reverse a previously-posted On Account Adjustment voucher (deleting the
 * adjustment) — flips IsReversed so Trial Balance/hasPosting stop counting
 * it, without deleting the audit row itself. */
async function reverseOnAccountAdjustmentPosting(pool, oaId) {
  await pool
    .request()
    .input("OAId", sql.Int, oaId)
    .query(`
      UPDATE dbo.GeneralLedgerEntry
      SET IsReversed = 1
      WHERE SourceType = 'OnAccountAdjustment' AND SourceId = @OAId AND IsReversed = 0
    `);
}

/**
 * Debit Note saved — a value adjustment against an invoice that increases
 * what the invoice is worth (Adjusted Invoice Value = Original + Sum of
 * Debit Notes), not a return/discount that reduces it.
 *
 * Creditor-type parties (Supplier/Contractor/Broker — normally credit
 * balances, "how much we owe them") get MORE owed to them:
 *   Dr Debit Note Adjustment A/c ... amount
 *   Cr Party head ................. amount
 *
 * Debtor-type party (Customer — normally a debit balance, "how much they
 * owe us") gets MORE owed BY them:
 *   Dr Party head ................. amount
 *   Cr Debit Note Adjustment A/c ... amount
 */
async function postDebitNoteAdjustment(pool, {
  debitNoteId,
  partyHeadId,
  partyType,
  amount,
  docNo,
  invoiceDocNo,
  voucherDate,
  companyId = null,
  projectId = null,
  createdBy = null,
}) {
  if (await hasPosting(pool, "DebitNoteAdjustment", debitNoteId))
    return { posted: true, reason: "already posted (idempotent)" };

  const adjustmentHeadId = await getGLHeadId(pool, GL_ACCOUNTS.DEBIT_NOTE_ADJUSTMENT);
  const voucherNo = docNo || `DN-ADJ-${debitNoteId}`;
  const narration = `${voucherNo} — Debit Note against invoice ${invoiceDocNo}`;

  const isDebtor = partyType === "A"; // Customer

  await postVoucher(pool, {
    voucherNo,
    voucherDate,
    sourceType: "DebitNoteAdjustment",
    sourceId: debitNoteId,
    companyId,
    projectId,
    createdBy,
    legs: isDebtor
      ? [
          { lHeadId: partyHeadId, debit: amount, narration },
          { lHeadId: adjustmentHeadId, credit: amount, narration },
        ]
      : [
          { lHeadId: adjustmentHeadId, debit: amount, narration },
          { lHeadId: partyHeadId, credit: amount, narration },
        ],
  });
  return { posted: true, voucherNo };
}

/** Reverse a previously-posted Debit Note voucher — same flip-IsReversed
 * pattern as reverseOnAccountAdjustmentPosting. */
async function reverseDebitNotePosting(pool, debitNoteId) {
  await pool
    .request()
    .input("DebitNoteId", sql.Int, debitNoteId)
    .query(`
      UPDATE dbo.GeneralLedgerEntry
      SET IsReversed = 1
      WHERE SourceType = 'DebitNoteAdjustment' AND SourceId = @DebitNoteId AND IsReversed = 0
    `);
}

/**
 * Debit Note approved (via approvalService's Approval Inbox workflow —
 * matches the `GL_POSTERS[module]` signature every other module's poster
 * uses: (pool, recordId, userEmail) -> outcome). Loads the record itself
 * (routes/debitNote.js no longer posts inline on save) and posts + syncs the
 * linked invoice's bill status in one place.
 */
async function postDebitNoteApproval(pool, debitNoteId, userEmail) {
  if (await hasPosting(pool, "DebitNoteAdjustment", debitNoteId))
    return { posted: true, reason: "already posted (idempotent)" };

  const result = await pool.request().input("Id", sql.Int, debitNoteId).query(`
    SELECT dn.id, dn.DocNo, dn.DebitDate, dn.TotalAmount, dn.party_type,
           dn.supplier_id AS PartyId, dn.company_id, dn.project_id,
           eb.EDocNo AS InvoiceDocNo
    FROM dbo.DebitNote dn
    LEFT JOIN dbo.ExpenseBooking eb ON eb.Eid = dn.bill_id
    WHERE dn.id = @Id
  `);
  const dn = result.recordset[0];
  if (!dn) return { posted: false, reason: `Debit Note ${debitNoteId} not found` };
  if (!dn.InvoiceDocNo) return { posted: false, reason: `Debit Note ${debitNoteId} has no linked invoice` };

  const amount = Number(dn.TotalAmount) || 0;
  if (amount <= 0) return { posted: false, reason: `Debit Note ${debitNoteId} has no amount to post` };

  const outcome = await postDebitNoteAdjustment(pool, {
    debitNoteId: dn.id,
    partyHeadId: dn.PartyId,
    partyType: dn.party_type,
    amount,
    docNo: dn.DocNo,
    invoiceDocNo: dn.InvoiceDocNo,
    voucherDate: dn.DebitDate,
    companyId: dn.company_id,
    projectId: dn.project_id,
    createdBy: userEmail,
  });

  // syncBillStatus lives in utils/ (not services/) and has no reverse
  // dependency on this file, so requiring it here (rather than at module
  // load) avoids any risk of a require cycle.
  const { syncBillStatus } = require("../utils/syncBillStatus");
  await syncBillStatus(pool, sql, dn.InvoiceDocNo);

  return outcome;
}

/** Generic version of the reversal pattern above, for any (sourceType,
 * sourceId) pair — used by scripts/repostLegacyIntercompanyLoans.js to undo
 * a document's existing posting before reposting it with corrected values.
 * Preserves the audit trail (flips IsReversed rather than deleting), same
 * as every other reversal in this file. */
async function reversePostingBySource(pool, sourceType, sourceId) {
  await pool
    .request()
    .input("SourceType", sql.NVarChar(50), sourceType)
    .input("SourceId", sql.Int, sourceId)
    .query(`
      UPDATE dbo.GeneralLedgerEntry
      SET IsReversed = 1
      WHERE SourceType = @SourceType AND SourceId = @SourceId AND IsReversed = 0
    `);
}

/**
 * Received Payment approved.
 *   Dr Bank ...... cash comes into the bank
 *   Cr Customer ... reduces what they owe us
 *
 * Customer head resolved via the linked Sale Invoice (exact FK on
 * CustomerID) when present, otherwise by name match on RPCustomerName /
 * RPReceivedFrom.
 */
async function postReceivedPaymentApproval(pool, rpId, userEmail) {
  if (await hasPosting(pool, "ReceivedPayment", rpId))
    return { posted: true, reason: "already posted (idempotent)" };

  const result = await pool
    .request()
    .input("RPPaymentID", sql.Int, rpId)
    .query(`
      SELECT RPPaymentID, RPAmount, RPDocDate, RPDepositBankId, RPCustomerName,
             RPReceivedFrom, RPCompanyId, RPProjectId, SourceSaleInvoiceId, DocNo,
             ContractId, CrmMilestoneId, CrmBookingId, CrmApplicationId,
             ${(await pool.request().query("SELECT COL_LENGTH('dbo.ReceivedPayment', 'SourceCrmResaleId') AS c")).recordset[0].c != null ? "SourceCrmResaleId" : "CAST(NULL AS INT) AS SourceCrmResaleId"}
      FROM dbo.ReceivedPayment
      WHERE RPPaymentID = @RPPaymentID
    `);
  const rp = result.recordset[0];
  if (!rp) return { posted: false, reason: `ReceivedPayment ${rpId} not found` };
  if (!rp.RPDepositBankId)
    return { posted: false, reason: `ReceivedPayment ${rpId} has no RPDepositBankId` };

  const amount = Number(rp.RPAmount) || 0;
  if (amount <= 0)
    return { posted: false, reason: `ReceivedPayment ${rpId} amount is ${amount} (<= 0)` };

  const docNo = rp.DocNo || `RCV-${rpId}`;

  // Loan disbursement (Bank Loan, or Customer Loan's "Customer to Company"
  // direction — migration 402) — this ReceivedPayment IS the loan's own
  // real bank-side leg. Credit the loan's own LenderLHeadId (the external
  // lender's shadow ledger head, e.g. "Loan - <CustomerName>") directly
  // instead of falling through to the generic name/invoice-based customer
  // resolution below — that would land on the party's ORDINARY head (the
  // same one used for regular sales/AR), a different account entirely,
  // silently orphaning this entry from the loan's own bookkeeping instead
  // of the two tying together into one trail.
  const loanDisbursementRes = await pool
    .request()
    .input("RpId", sql.Int, rpId)
    .query(`
      SELECT LoanId, LoanNo, LenderLHeadId FROM dbo.LoanSanction
      WHERE DisbursementPaymentType = 'ReceivedPayment' AND DisbursementPaymentId = @RpId
    `);
  if (loanDisbursementRes.recordset.length) {
    const loan = loanDisbursementRes.recordset[0];
    if (!loan.LenderLHeadId) {
      return { posted: false, reason: `Loan ${loan.LoanNo} has no LenderLHeadId — cannot post this disbursement.` };
    }
    await postVoucher(pool, {
      voucherNo: docNo,
      voucherDate: rp.RPDocDate,
      sourceType: "ReceivedPayment",
      sourceId: rpId,
      companyId: rp.RPCompanyId ?? null,
      projectId: rp.RPProjectId ?? null,
      createdBy: userEmail,
      legs: [
        { lHeadId: rp.RPDepositBankId, debit: amount, narration: `${docNo} — loan disbursement received (${loan.LoanNo})` },
        { lHeadId: loan.LenderLHeadId, credit: amount, narration: `${docNo} — loan disbursement received (${loan.LoanNo})` },
      ],
    });
    return { posted: true };
  }

  // Loan repayment via Received Payment — every loan type's repayment is
  // recorded here (see LoanSanction.tsx's own comment on this), including
  // the "we're the borrower paying an external party back" shapes (Bank
  // Loan, Customer-to-Company). The loan's own repayment posting
  // (postCustomerLoanRepayment / postBankLoanRepayment below, SourceType=
  // 'LoanRepayment') already posts the complete, correct voucher — bank
  // leg AND loan-ledger leg together, in the right direction either way —
  // the moment POST /:id/pay runs, which happens at Received Payment
  // CREATION time, before this approval step. Posting again here under
  // SourceType='ReceivedPayment' would double-count the same bank
  // movement against the wrong (regular, not shadow) head. Skip entirely.
  const loanRepaymentRes = await pool
    .request()
    .input("RpId", sql.Int, rpId)
    .query(`SELECT TOP 1 LoanId FROM dbo.LoanPayment WHERE ReceivedPaymentId = @RpId`);
  if (loanRepaymentRes.recordset.length) {
    return {
      posted: false,
      reason: `This Received Payment settles LoanId ${loanRepaymentRes.recordset[0].LoanId}'s repayment — already posted via the loan's own repayment GL entry (see the loan's Posting tab), not posted again here.`,
    };
  }

  // Standalone advance — nothing yet to apply this receipt against (no
  // invoice, no contract, not a CRM milestone/booking payment). Crediting
  // the customer's own Sundry Debtors head here would be wrong: an advance
  // is a liability (goods/services still owed to them), not a reduction of
  // what they owe US — the two are opposite sides of the balance sheet.
  // Posts to the pooled "Advance from Customer" head instead (same
  // pattern as GL_ACCOUNTS.ON_ACCOUNT on the supplier side), tagged in the
  // narration with who it's actually from since the pooled head itself
  // carries no per-customer breakdown.
  const isStandaloneAdvance =
    !rp.SourceSaleInvoiceId && !rp.ContractId && !rp.CrmMilestoneId && !rp.CrmBookingId && !rp.CrmApplicationId && !rp.SourceCrmResaleId;

  let customerHeadId = null;
  if (rp.SourceCrmResaleId) {
    // A resale's transfer fee, paid by the NEW buyer: credits their own
    // customer account (the fee invoice debited it), never a name lookup.
    const buyer = (await pool.request().input("rid", sql.Int, rp.SourceCrmResaleId)
      .query("SELECT ToCustomerId FROM dbo.CrmUnitResale WHERE Id = @rid")).recordset[0];
    if (buyer?.ToCustomerId) customerHeadId = await require("./crmLedger").ensureCrmCustomerLedgerHead(pool, buyer.ToCustomerId, userEmail);
  } else if (isStandaloneAdvance) {
    customerHeadId = await getGLHeadId(pool, GL_ACCOUNTS.ADVANCE_FROM_CUSTOMERS);
  } else {
    if (rp.SourceSaleInvoiceId) {
      const siResult = await pool
        .request()
        .input("SaleInvoiceID", sql.Int, rp.SourceSaleInvoiceId)
        .query(`SELECT CustomerID FROM dbo.SaleInvoices WHERE SaleInvoiceID = @SaleInvoiceID`);
      customerHeadId = siResult.recordset[0]?.CustomerID ?? null;
    }
    if (!customerHeadId) {
      customerHeadId = await getHeadIdByName(
        pool,
        rp.RPCustomerName || rp.RPReceivedFrom,
      );
    }
  }
  if (!customerHeadId)
    return {
      posted: false,
      reason: `ReceivedPayment ${rpId}: could not resolve customer (invoice ${rp.SourceSaleInvoiceId ?? "none"}, name "${rp.RPCustomerName || rp.RPReceivedFrom}")`,
    };

  const creditNarration = isStandaloneAdvance
    ? `${docNo} — advance received from ${rp.RPCustomerName || rp.RPReceivedFrom || "customer"}`
    : `${docNo} — payment received`;

  await postVoucher(pool, {
    voucherNo: docNo,
    voucherDate: rp.RPDocDate,
    sourceType: "ReceivedPayment",
    sourceId: rpId,
    companyId: rp.RPCompanyId ?? null,
    projectId: rp.RPProjectId ?? null,
    createdBy: userEmail,
    legs: [
      {
        lHeadId: rp.RPDepositBankId,
        debit: amount,
        narration: `${docNo} — payment received`,
      },
      {
        lHeadId: customerHeadId,
        credit: amount,
        narration: creditNarration,
      },
    ],
  });
  return { posted: true };
}

/**
 * Journal Voucher approved.
 *
 * JV lines already ARE the legs (LHeadId + DebitAmount/CreditAmount) — no
 * derivation needed, unlike GRN/ExpenseBooking/Payment which compute their
 * legs from a document's amount fields. Just map each line straight onto
 * postVoucher()'s leg shape and post once.
 */
async function postJournalVoucherApproval(pool, jvId, userEmail) {
  if (await hasPosting(pool, "JournalVoucher", jvId))
    return { posted: true, reason: "already posted (idempotent)" };

  const hdrResult = await pool.request().input("JVID", sql.Int, jvId).query(`
    SELECT JVID, JVNo, JVDate, CompanyId, ProjectId FROM dbo.JournalVoucher WHERE JVID = @JVID
  `);
  const jv = hdrResult.recordset[0];
  if (!jv) return { posted: false, reason: `JournalVoucher ${jvId} not found` };

  const linesResult = await pool
    .request()
    .input("JVID", sql.Int, jvId)
    .query(
      `SELECT LHeadId, DebitAmount, CreditAmount, Narration FROM dbo.JournalVoucherLines WHERE JVID = @JVID ORDER BY SortOrder, LineID`,
    );
  const lines = linesResult.recordset;
  if (lines.length < 2)
    return { posted: false, reason: `JournalVoucher ${jvId} has fewer than 2 lines` };

  const docNo = jv.JVNo || `JV-${jvId}`;
  await postVoucher(pool, {
    voucherNo: docNo,
    voucherDate: jv.JVDate,
    sourceType: "JournalVoucher",
    sourceId: jvId,
    companyId: jv.CompanyId ?? null,
    projectId: jv.ProjectId ?? null,
    createdBy: userEmail,
    legs: lines.map((l) => ({
      lHeadId: l.LHeadId,
      debit: Number(l.DebitAmount) || 0,
      credit: Number(l.CreditAmount) || 0,
      narration: l.Narration || `${docNo} — journal voucher`,
    })),
  });
  return { posted: true };
}

// ── Fund Transfer (intra-company and inter-company bank-to-bank moves) ──────

/**
 * Fund Transfer approved.
 *
 * Intra-company (same company, two of its own bank accounts) — no loan
 * involved, per explicit instruction:
 *   Dr Destination Bank
 *   Cr Source Bank
 *
 * Inter-company (different companies): booked as a real dbo.LoanSanction
 * record (LoanType='Inter-Company', no interest, single bullet
 * installment) — not an ad-hoc GL head invented by this feature. Reuses
 * createLoanSanctionInternal() from routes/loanSanction.js, the same logic
 * the Loan Sanction page itself uses, so this loan shows up in the Loan
 * Dashboard/register exactly like one sanctioned by hand, with the same
 * per-company Loan ledger heads (LenderLHeadId/BorrowerLHeadId — one per
 * company, reused across every loan that company is ever a party to).
 *
 * The loan's own creation only credits the borrower's On-Account balance —
 * it deliberately does NOT touch GeneralLedgerEntry (a sanctioned loan can
 * predate real disbursement). Fund Transfer, unlike a loan sanctioned by
 * hand is paired with Fund Transfer approval as the recorded disbursement:
 * staff confirm real cash left one bank and arrived at another before
 * approval. The ERP does not initiate the external bank movement; this posts the combined bank-movement +
 * lender/borrower legs itself, in one shot, instead of also calling
 * loanSanction.js's separate POST /:id/post-to-gl (which would double-count
 * both loan heads). See that route's own guard against exactly this.
 *   Source (lender) company's books:      Dr Lender Loan head / Cr Source Bank
 *   Destination (borrower) company's books: Dr Destination Bank / Cr Borrower Loan head
 */
async function postFundTransferApproval(pool, ftId, userEmail) {
  const result = await pool.request().input("id", sql.Int, ftId).query(`
    SELECT FTId, DocNo, TransferDate, TransferType, SourceCompanyId, DestinationCompanyId,
           SourceBankId, DestinationBankId, Amount, Narration, LinkedLoanId
    FROM dbo.FundTransfer WHERE FTId = @id
  `);
  const ft = result.recordset[0];
  if (!ft) return { posted: false, reason: `FundTransfer ${ftId} not found` };
  if (await hasCompleteFundTransferPosting(pool, ftId))
    return { posted: true, reason: "already posted (idempotent)" };

  // CRM may reject a re-booking claim after its source credit was consumed
  // elsewhere. Its linked Fund Transfer must not then post as an unrelated
  // inter-company movement. Staff must reconcile the already-manual bank
  // movement outside this approval path if it happened before the claim ended.
  const rejectedCrmClaim = (await pool.request().input("ft", sql.Int, ftId).query(`
    SELECT TOP 1 Id FROM dbo.CrmRebookingTransfer
    WHERE FundTransferId = @ft AND Status = 'Rejected'
  `)).recordset[0];
  if (rejectedCrmClaim) {
    throw new Error(`Fund Transfer ${ftId} is linked to a rejected CRM re-booking claim and cannot be posted`);
  }
  const pendingCrmClaim = (await pool.request().input("ft", sql.Int, ftId).query(`
    SELECT TOP 1 rt.Id, rt.Status, rt.Amount, oa.Amount AS SourceAmount, oa.AppliedAmount,
      ISNULL((SELECT SUM(r.GrossAmount) FROM dbo.CrmRefund r
              WHERE r.SourceOnAccountId = rt.HeldOnAccountId
                AND r.Status NOT IN ${REFUND_CLOSED_SQL}), 0) AS OtherRefundClaims,
      ISNULL((SELECT SUM(t.Amount) FROM dbo.CrmRebookingTransfer t
              WHERE t.HeldOnAccountId = rt.HeldOnAccountId
                AND t.Status NOT IN ('Rejected', 'Applied') AND t.Id <> rt.Id), 0) AS OtherTransferClaims
    FROM dbo.CrmRebookingTransfer rt
    JOIN dbo.CrmOnAccountPayment oa ON oa.Id = rt.HeldOnAccountId
    WHERE rt.FundTransferId = @ft AND rt.Status = 'PendingTransfer'
  `)).recordset[0];
  if (pendingCrmClaim) {
    const available = Number(pendingCrmClaim.SourceAmount || 0)
      - Number(pendingCrmClaim.AppliedAmount || 0)
      - Number(pendingCrmClaim.OtherRefundClaims || 0)
      - Number(pendingCrmClaim.OtherTransferClaims || 0);
    if (Number(pendingCrmClaim.Amount) > available + 0.01) {
      throw new Error(`Fund Transfer ${ftId} is linked to CRM re-booking claim ${pendingCrmClaim.Id}, but only ${available.toFixed(2)} remains available from its held source credit`);
    }
  }

  const amount = Number(ft.Amount) || 0;
  if (amount <= 0)
    return { posted: false, reason: `FundTransfer ${ftId} amount is ${amount} (<= 0)` };

  const docNo = ft.DocNo || `FT-${ftId}`;
  const note = ft.Narration ? `: ${ft.Narration}` : "";

  if (ft.TransferType === "Intra") {
    await postVoucher(pool, {
      voucherNo: docNo,
      voucherDate: ft.TransferDate,
      sourceType: "FundTransfer",
      sourceId: ftId,
      companyId: ft.SourceCompanyId,
      createdBy: userEmail,
      legs: [
        { lHeadId: ft.DestinationBankId, debit: amount, narration: `${docNo} — fund transfer in${note}` },
        { lHeadId: ft.SourceBankId, credit: amount, narration: `${docNo} — fund transfer out${note}` },
      ],
    });
    return { posted: true };
  }

  let loanId = ft.LinkedLoanId;
  let loanNo;
  let lenderLHeadId;
  let borrowerLHeadId;
  if (loanId) {
    const linkedLoan = (await pool.request().input("loanId", sql.Int, loanId).query(`
      SELECT LoanId, LoanNo, LenderLHeadId, BorrowerLHeadId FROM dbo.LoanSanction WHERE LoanId = @loanId
    `)).recordset[0];
    if (!linkedLoan) throw new Error(`Linked LoanSanction ${loanId} for FundTransfer ${ftId} is missing`);
    ({ LoanId: loanId, LoanNo: loanNo, LenderLHeadId: lenderLHeadId, BorrowerLHeadId: borrowerLHeadId } = linkedLoan);
  } else {
    const { createLoanSanctionInternal } = require("../routes/loanSanction");
    const loan = await createLoanSanctionInternal({
      loanType: "Inter-Company",
      lenderCompanyId: ft.SourceCompanyId,
      lenderBankAccountId: ft.SourceBankId,
      borrowerCompanyId: ft.DestinationCompanyId,
      borrowerBankAccountId: ft.DestinationBankId,
      loanDate: ft.TransferDate,
      amount,
      hasInterest: false,
      purpose: `Inter-Company Fund Transfer ${docNo}${note}`,
    }, userEmail);
    ({ loanId, loanNo, lenderLHeadId, borrowerLHeadId } = loan);
    await pool.request().input("id", sql.Int, ftId).input("loanId", sql.Int, loanId)
      .query(`UPDATE dbo.FundTransfer SET LinkedLoanId = @loanId WHERE FTId = @id AND LinkedLoanId IS NULL`);
  }

  if (!(await hasCompanyFundTransferPosting(pool, ftId, ft.SourceCompanyId))) {
    await postVoucher(pool, {
      voucherNo: docNo,
      voucherDate: ft.TransferDate,
      sourceType: "FundTransfer",
      sourceId: ftId,
      companyId: ft.SourceCompanyId,
      createdBy: userEmail,
      legs: [
        { lHeadId: lenderLHeadId, debit: amount, narration: `${docNo} — inter-company loan ${loanNo} receivable (funds sent)${note}` },
        { lHeadId: ft.SourceBankId, credit: amount, narration: `${docNo} — fund transfer out` },
      ],
    });
  }
  if (!(await hasCompanyFundTransferPosting(pool, ftId, ft.DestinationCompanyId))) {
    await postVoucher(pool, {
      voucherNo: docNo,
      voucherDate: ft.TransferDate,
      sourceType: "FundTransfer",
      sourceId: ftId,
      companyId: ft.DestinationCompanyId,
      createdBy: userEmail,
      legs: [
        { lHeadId: ft.DestinationBankId, debit: amount, narration: `${docNo} — fund transfer in` },
        { lHeadId: borrowerLHeadId, credit: amount, narration: `${docNo} — inter-company loan ${loanNo} payable (funds received)${note}` },
      ],
    });
  }
  return { posted: true, loanId, loanNo };
}

module.exports = {
  getGLHeadIdByCode,
  GL_ACCOUNTS,
  getGLHeadId,
  getCashInHandBankId,
  ensureCashInHandHead,
  getHeadIdByName,
  hasPosting,
  hasCompleteFundTransferPosting,
  postVoucher,
  postGRNApproval,
  buildGrnApprovalVoucher,
  postExpenseBookingApproval,
  postPaymentApproval,
  resolvePaymentSupplierHeadId,
  postReceivedPaymentApproval,
  postJournalVoucherApproval,
  postFundTransferApproval,
  postOnAccountAdjustment,
  reverseOnAccountAdjustmentPosting,
  postDebitNoteAdjustment,
  postDebitNoteApproval,
  reverseDebitNotePosting,
  reversePostingBySource,
};
