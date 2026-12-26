const express = require("express");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { cleanNames } = require("../middleware/cleanNames");
// Account Head Master: names are saved without stray spaces (see middleware/cleanNames.js).
router.use(cleanNames(["LHeadName", "LHeadCode", "DisplayName"]));
const { getPool, sql } = require("../db");
const { cache } = require("../middleware/cache");
const { bumpCacheVersion } = require("../redis");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { parseId } = require("../middleware/validateRequest");
const bcrypt = require("bcrypt");
const { usersHaveCreatedBy } = require("../services/usersCreatedBy");
const { requireApprover } = require("../middleware/requireApprover");


// Brokers are account heads too (LHeadType 'BR'), kept from Broker Master. Its users were refused every save here,
// since only Account Head's rights counted. A broker row — the stored one for an id, else the one being created —
// also takes Broker Master's rights; any other type, or turning a broker into another type, still needs Account Head.
const headRight = (action) => async (req, res, next) => {
  try {
    const bodyType = req.body?.LHeadType ?? req.body?.lHeadType;
    let isBroker = bodyType == null ? null : String(bodyType).toUpperCase() === "BR";
    const id = parseInt(req.params.id, 10);
    if (Number.isFinite(id)) {
      const r = await getPool().request().input("id", sql.Int, id)
        .query("SELECT LHeadType FROM dbo.AccountHeadMaster WHERE LHeadId = @id");
      const stored = r.recordset[0]?.LHeadType;
      isBroker = String(stored || "").toUpperCase() === "BR" && isBroker !== false;
    }
    return requireAnyPageRight(
      isBroker
        ? action === "view"
          ? ["account-head", "crm-broker-master", "broker-master", "crm-brokerage-rate-tiers"]
          : ["account-head", "crm-broker-master", "broker-master"]
        : ["account-head"],
      action
    )(req, res, next);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// ── Broker RERA certificate upload — mirrors crmBookingDocuments.js's
// disk-storage + streamed-GET pattern exactly (private upload dir, random
// filename, path-traversal guard on read). Only ever attached to
// LHeadType='BR' rows.
const BROKER_CERT_DIR = path.join(__dirname, "../uploads/broker-certificates");
if (!fs.existsSync(BROKER_CERT_DIR)) fs.mkdirSync(BROKER_CERT_DIR, { recursive: true });
const brokerCertUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, BROKER_CERT_DIR),
    filename: (_req, file, cb) => {
      const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
      cb(null, `${Date.now()}_${Math.round(Math.random() * 1e9)}_${safe}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ALLOWED = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
    if (ALLOWED.includes(file.mimetype)) return cb(null, true);
    cb(new Error("File type not allowed — upload a PDF or image"));
  },
});

// SUNDRY CREDITORS (migration 260628/154, Code='SCS') — every broker's
// ledger head lands here automatically instead of staff manually picking an
// Account Group; also the default for a new Customer/Applicant
// (LHeadType='A', CustomerMaster.tsx) when no group is explicitly chosen —
// Customer Master's Account Group field is a normal editable picker (not
// force-locked the way Broker/Supplier/Contractor's still is), so this only
// covers the "nothing sent" case, not every Customer unconditionally.
let _sundryCreditorsGroupId;
async function getSundryCreditorsGroupId(pool) {
  if (_sundryCreditorsGroupId !== undefined) return _sundryCreditorsGroupId;
  const r = await pool.request().query("SELECT TOP 1 AGId FROM dbo.AccountGroup WHERE Code = 'SCS'");
  _sundryCreditorsGroupId = r.recordset[0]?.AGId ?? null;
  return _sundryCreditorsGroupId;
}

// SUNDRY DEBTORS (Code='SDS') — the default for a new Customer/Applicant
// (LHeadType='A', CustomerMaster.tsx) when no group is explicitly chosen.
// Briefly defaulted to Sundry Creditors instead when the Account Group
// field's lock was first opened; reverted — customers are Sundry Debtors
// (see migration 423, which also moved every existing Customer Master
// head back). The field itself stays a normal editable picker either way;
// this only covers the "nothing sent" case.
let _sundryDebtorsGroupId;
async function getSundryDebtorsGroupId(pool) {
  if (_sundryDebtorsGroupId !== undefined) return _sundryDebtorsGroupId;
  const r = await pool.request().query("SELECT TOP 1 AGId FROM dbo.AccountGroup WHERE Code = 'SDS'");
  _sundryDebtorsGroupId = r.recordset[0]?.AGId ?? null;
  return _sundryDebtorsGroupId;
}

// Matches backend/routes/users.js's SALT_ROUNDS exactly — reusing the same
// bcrypt library and cost factor per the "no new encryption mechanism" spec,
// not introducing a second constant that could silently drift out of sync.
const SALT_ROUNDS = 12;

// Default Supplier Portal login password applied when an admin creates a
// supplier without setting one explicitly — never blocks creation on
// picking a password up front. Always changeable afterwards via the edit
// endpoint's optional SupplierPassword field.
const DEFAULT_SUPPLIER_PASSWORD = "123456";

// A Supplier Portal login only ever makes sense for a real Supplier —
// LHeadType='S' also covers Landlord (Vendor Master's Type field has no
// dedicated LHeadType/column of its own for Landlord, see
// SupplierMaster.tsx's lheadTypeForVendorType comment; Vendor gets its own
// LHeadType='V' and never reaches this check at all). Without the category
// check here, saving a Landlord silently created portal credentials nobody
// asked for.
// Vendor Master's heads (Supplier / Vendor / Landlord) have no approval stage: created Active, always editable and
// deletable like any unapproved head, and the submit / approve / reject steps refuse them.
const isVendorType = (t) => t === "S" || t === "V";
const NO_VENDOR_APPROVAL = "Vendors have no approval step.";

// A party's TDS limit as typed on the form: a positive amount, or NULL (= the standard ₹30k / ₹1L, services/tds.js).
function tdsLimitValue(v) {
  const n = Number(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function isSupplierPortalHead(LHeadType, LHeadCategory) {
  return LHeadType === "S" && LHeadCategory !== "Landlord";
}

// ── Auto-generate a unique Supplier Portal login email ─────────────────────
// Format: <sanitized supplier name>@civilier.in. Collisions (two suppliers
// with the same/very similar name) get a numeric suffix before the @ —
// checked against dbo.users.email (UNIQUE-constrained there), the only
// table a supplier's login identity actually lives in. AccountHeadMaster
// is the shared, generic ledger-head table (suppliers/customers/banks/GL
// heads as rows, distinguished by LHeadType) and deliberately has no
// login-related columns at all — a supplier's credentials are a dbo.users
// row (role='supplier', LinkedLHeadId -> this ledger head), exactly the
// same mechanism every other user in the system authenticates through.
async function generateSupplierLoginEmail(pool, supplierName) {
  const base =
    String(supplierName || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "") || "supplier";

  for (let suffix = 0; suffix < 1000; suffix++) {
    const candidate = `${base}${suffix || ""}@civilier.in`;
    const existing = await pool
      .request()
      .input("email", sql.NVarChar(150), candidate)
      .query("SELECT 1 AS hit FROM dbo.users WHERE email = @email");
    if (!existing.recordset.length) return candidate;
  }
  // Astronomically unlikely (1000 same-named suppliers), but never loop forever.
  throw new Error("Couldn't generate a unique supplier login email — too many name collisions.");
}

let accountHeadColumnMetaPromise = null;

async function getAccountHeadColumnMeta() {
  if (!accountHeadColumnMetaPromise) {
    accountHeadColumnMetaPromise = getPool()
      .request()
      .query(
        `
        SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = 'AccountHeadMaster'
      `,
      )
      .then((result) => {
        const meta = new Map();
        result.recordset.forEach((row) => {
          meta.set(row.COLUMN_NAME.toLowerCase(), {
            name: row.COLUMN_NAME,
            type: row.DATA_TYPE,
            isNullable: row.IS_NULLABLE === "YES",
          });
        });
        return meta;
      })
      .catch(() => new Map());
  }
  return accountHeadColumnMetaPromise;
}

const getColumn = (meta, columnName) =>
  meta.get(columnName.toLowerCase()) || null;
const hasColumn = (meta, columnName) => Boolean(getColumn(meta, columnName));

const requireUserName = (req, res) => {
  const email = req.user?.name;
  if (!email) {
    res.status(401).json({ error: "User context missing" });
    return null;
  }
  return email;
};

// ── Supplier–Item tagging helpers (dbo.SupplierItems) ───────────────────────
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let _hasSupplierItemsTable = false;

async function hasSupplierItemsTable(poolOrTx) {
  if (_hasSupplierItemsTable) return true;
  const r = await poolOrTx
    .request()
    .query("SELECT OBJECT_ID('dbo.SupplierItems', 'U') AS tid");
  if (r.recordset[0]?.tid) {
    _hasSupplierItemsTable = true;
    return true;
  }
  return false;
}

function normalizeSuppliedItemIds(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const val of raw) {
    const s = String(val ?? "").trim();
    if (!UUID_RE.test(s)) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

async function attachSupplierItems(pool, rows) {
  if (!rows.length) return rows;
  const vendorIds = [
    ...new Set(
      rows
        .filter((r) => isVendorType(String(r.LHeadType || "").trim()))
        .map((r) => r.LHeadId)
        .filter((id) => Number.isInteger(id)),
    ),
  ];
  if (!vendorIds.length) return rows;
  if (!(await hasSupplierItemsTable(pool))) return rows;

  const bySupplier = new Map();
  // Chunk IN (...) parameters so large lists never hit SQL Server's 2100-param limit.
  for (let offset = 0; offset < vendorIds.length; offset += 500) {
    const chunk = vendorIds.slice(offset, offset + 500);
    const req = pool.request();
    const placeholders = chunk.map((id, i) => {
      req.input(`sid${i}`, sql.Int, id);
      return `@sid${i}`;
    });
    const result = await req.query(`
      SELECT
        si.SupplierLHeadId,
        CONVERT(NVARCHAR(36), si.ItemId) AS ItemId,
        im.M_Name AS ItemName,
        im.M_code AS ItemCode,
        im.M_UOM  AS UOM
      FROM dbo.SupplierItems si
      JOIN dbo.Item_Master_Group im ON im.M_Id = si.ItemId
      WHERE si.SupplierLHeadId IN (${placeholders.join(", ")})
      ORDER BY im.M_Name ASC
    `);
    for (const row of result.recordset) {
      if (!bySupplier.has(row.SupplierLHeadId)) bySupplier.set(row.SupplierLHeadId, []);
      bySupplier.get(row.SupplierLHeadId).push({
        ItemId: row.ItemId,
        ItemName: row.ItemName,
        ItemCode: row.ItemCode || null,
        UOM: row.UOM || null,
      });
    }
  }

  for (const row of rows) {
    if (!isVendorType(String(row.LHeadType || "").trim())) continue;
    const items = bySupplier.get(row.LHeadId) || [];
    row.SuppliedItems = items;
    row.SuppliedItemIds = items.map((i) => i.ItemId);
  }
  return rows;
}

async function syncSupplierItems(tx, supplierLHeadId, itemIds, actor) {
  if (!(await hasSupplierItemsTable(tx))) return;
  await tx
    .request()
    .input("supplierId", sql.Int, supplierLHeadId)
    .query("DELETE FROM dbo.SupplierItems WHERE SupplierLHeadId = @supplierId");

  const cleanIds = normalizeSuppliedItemIds(itemIds);
  for (const itemId of cleanIds) {
    await tx
      .request()
      .input("supplierId", sql.Int, supplierLHeadId)
      .input("itemId", sql.UniqueIdentifier, itemId)
      .input("createdBy", sql.NVarChar(100), actor || null)
      .query(`
        INSERT INTO dbo.SupplierItems (SupplierLHeadId, ItemId, CreatedBy)
        VALUES (@supplierId, @itemId, @createdBy)
      `);
  }

  // Bidirectional sync: if an item previously pointed to this supplier via
  // Item_Master_Group.default_supplier_id and was untagged here, clear that
  // default_supplier_id so Item Master never shows a stale supplier link.
  const colRes = await tx
    .request()
    .query("SELECT COL_LENGTH('dbo.Item_Master_Group', 'default_supplier_id') AS colLen");
  if (colRes.recordset[0]?.colLen) {
    await tx
      .request()
      .input("supplierId", sql.Int, supplierLHeadId)
      .query(`
        UPDATE img
        SET img.default_supplier_id = NULL
        FROM dbo.Item_Master_Group img
        WHERE img.default_supplier_id = @supplierId
          AND NOT EXISTS (
            SELECT 1 FROM dbo.SupplierItems si
            WHERE si.SupplierLHeadId = @supplierId AND si.ItemId = img.M_Id
          )
      `);
  }
}

// ─── GET single by id ───────────────────────────────────────────────────────
router.get("/:id", async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ error: "Invalid id" });
    }
    const columnMeta = await getAccountHeadColumnMeta();
    const selectColumns = [
      "lh.LHeadId",
      "ISNULL(lh.DisplayName, lh.LHeadName) AS LHeadName",
      "lh.LHeadCode",
      "lh.LHeadType",
      "lh.LHeadPhone",
      "lh.LHeadEmail",
      "lh.LHeadAddress",
      "lh.LHeadContactPerson",
      "lh.LHeadStatus",
      "lh.LHeadPaymentTerms",
      "lh.LBranchName",
      "lh.LGST",
      "lh.LGSTState",
      "lh.LCountry",
      "lh.LBelongsTo",
      "lh.LDescription",
      "lh.LAccountNo",
      "lh.LIFSCCode",
    ];
    if (hasColumn(columnMeta, "LGSTType")) selectColumns.push("lh.LGSTType");
    if (hasColumn(columnMeta, "LHeadPan")) selectColumns.push("lh.LHeadPan");
    if (hasColumn(columnMeta, "LHeadRera")) selectColumns.push("lh.LHeadRera");
    if (hasColumn(columnMeta, "LHeadCertificateUrl"))
      selectColumns.push("lh.LHeadCertificateUrl");
    if (hasColumn(columnMeta, "LHeadCertificateFileName"))
      selectColumns.push("lh.LHeadCertificateFileName");
    if (hasColumn(columnMeta, "LHeadCategory"))
      selectColumns.push("lh.LHeadCategory");
    if (hasColumn(columnMeta, "IsTdsApplicable"))
      selectColumns.push("lh.IsTdsApplicable");
    if (hasColumn(columnMeta, "TdsLimitApplicable"))
      selectColumns.push("lh.TdsLimitApplicable");
    if (hasColumn(columnMeta, "TdsSingleBillLimit")) selectColumns.push("lh.TdsSingleBillLimit");
    if (hasColumn(columnMeta, "TdsYearlyLimit")) selectColumns.push("lh.TdsYearlyLimit");
    if (hasColumn(columnMeta, "InvoiceMode"))
      selectColumns.push("lh.InvoiceMode");
    if (hasColumn(columnMeta, "LBankName")) selectColumns.push("lh.LBankName");
    if (hasColumn(columnMeta, "LBranchCode"))
      selectColumns.push("lh.LBranchCode");

    // Login email lives on dbo.users (RoleId -> the 'supplier' row in
    // dbo.Role, LinkedLHeadId -> this row), not on AccountHeadMaster — same
    // table every other user's login identity lives in. Safe to expose
    // (it's a username, not a secret); the bcrypt hash itself is never
    // selected in any GET response. dbo.users has no plain 'role' string
    // column — migration 006 dropped it in favor of RoleId years ago; a
    // join on su.role here would always 500.
    const query = `SELECT ${selectColumns.join(", ")},
        su.email AS SupplierLoginEmail
      FROM dbo.AccountHeadMaster lh
      LEFT JOIN dbo.users su ON su.LinkedLHeadId = lh.LHeadId
        AND su.RoleId = (SELECT TOP 1 RId FROM dbo.Role WHERE LOWER(RName) = 'supplier')
      WHERE lh.LHeadId = @id`;

    const result = await pool.request().input("id", sql.Int, id).query(query);

    if (!result.recordset.length) {
      return res.status(404).json({ error: "Not found" });
    }
    await attachSupplierItems(pool, result.recordset);
    res.json(result.recordset[0]);
  } catch (err) {
    console.error("GET BY ID ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── GET all ──────────────────────────────────────────────────────────────────
router.get("/", cache("account-head-master", 300), async (req, res) => {
  try {
    const pool = getPool();
    const columnMeta = await getAccountHeadColumnMeta();
    const selectColumns = [
      "lh.LHeadId",
      "ISNULL(lh.DisplayName, lh.LHeadName) AS LHeadName",
      "lh.LHeadCode",
      "lh.LHeadType",
      "lh.LHeadPhone",
      "lh.LHeadEmail",
      "lh.LHeadAddress",
      "lh.LHeadContactPerson",
      "lh.LHeadStatus",
      "lh.LHeadPaymentTerms",
      "lh.LBranchName",
      "lh.LGST",
      "lh.LGSTState",
      "lh.LCountry",
      "lh.LBelongsTo",
      "lh.LDescription",
      "lh.isEdited",
      "lh.Status", // ← approval status
      "lh.LAccountNo",
      "lh.LIFSCCode",
    ];

    if (hasColumn(columnMeta, "LGSTType")) selectColumns.push("lh.LGSTType");
    if (hasColumn(columnMeta, "LHeadPan")) selectColumns.push("lh.LHeadPan");
    if (hasColumn(columnMeta, "LHeadRera")) selectColumns.push("lh.LHeadRera");
    if (hasColumn(columnMeta, "LHeadCertificateUrl"))
      selectColumns.push("lh.LHeadCertificateUrl");
    if (hasColumn(columnMeta, "LHeadCertificateFileName"))
      selectColumns.push("lh.LHeadCertificateFileName");
    if (hasColumn(columnMeta, "LHeadCategory"))
      selectColumns.push("lh.LHeadCategory");
    if (hasColumn(columnMeta, "IsTdsApplicable"))
      selectColumns.push("lh.IsTdsApplicable");
    if (hasColumn(columnMeta, "TdsLimitApplicable"))
      selectColumns.push("lh.TdsLimitApplicable");
    if (hasColumn(columnMeta, "TdsSingleBillLimit")) selectColumns.push("lh.TdsSingleBillLimit");
    if (hasColumn(columnMeta, "TdsYearlyLimit")) selectColumns.push("lh.TdsYearlyLimit");
    if (hasColumn(columnMeta, "InvoiceMode"))
      selectColumns.push("lh.InvoiceMode");
    if (hasColumn(columnMeta, "LBankName")) selectColumns.push("lh.LBankName");
    if (hasColumn(columnMeta, "LBranchCode"))
      selectColumns.push("lh.LBranchCode");
    if (hasColumn(columnMeta, "CreatedAt")) selectColumns.push("lh.CreatedAt");
    if (hasColumn(columnMeta, "UpdatedAt")) selectColumns.push("lh.UpdatedAt");
    if (hasColumn(columnMeta, "ApprovedBy"))
      selectColumns.push("lh.ApprovedBy");
    if (hasColumn(columnMeta, "ApprovedAt"))
      selectColumns.push("lh.ApprovedAt");
    if (hasColumn(columnMeta, "CreatedBy"))
      selectColumns.push("lh.CreatedBy AS CreatedByEmail");
    if (hasColumn(columnMeta, "UpdatedBy"))
      selectColumns.push("lh.UpdatedBy AS UpdatedByEmail");

    // Login email lives on dbo.users (RoleId -> 'supplier', LinkedLHeadId ->
    // this row) — see GET /:id above for the full rationale.
    let query = `SELECT
        ${selectColumns.join(",\n        ")},
        ag.Name         AS GroupName,
        ag.ParentGroupId,
        parent.Name     AS ParentGroupName,
        su.email        AS SupplierLoginEmail
      FROM dbo.AccountHeadMaster lh
      LEFT JOIN dbo.AccountGroup ag     ON ag.AGId     = lh.LBelongsTo
      LEFT JOIN dbo.AccountGroup parent ON parent.AGId = ag.ParentGroupId
      LEFT JOIN dbo.users su            ON su.LinkedLHeadId = lh.LHeadId
        AND su.RoleId = (SELECT TOP 1 RId FROM dbo.Role WHERE LOWER(RName) = 'supplier')`;

    const request = pool.request();
    const conditions = [];
    if (req.query.type) {
      // Accepts a single type ("S") or a comma-separated list ("S,V") —
      // SupplierMaster.tsx's Vendor Master list fetches Supplier+Vendor
      // heads together since Vendor entries save as LHeadType='V'.
      const types = String(req.query.type).split(",").map((t) => t.trim()).filter(Boolean);
      if (types.length > 1) {
        const params = types.map((t, i) => `@type${i}`);
        conditions.push(`lh.LHeadType IN (${params.join(",")})`);
        types.forEach((t, i) => request.input(`type${i}`, sql.VarChar(50), t));
      } else {
        conditions.push("lh.LHeadType = @type");
        request.input("type", sql.VarChar(50), req.query.type);
      }
      // LHeadType='C' collides with projectMaster.js's ensureProjectLedgerHeads,
      // which reuses 'C' for a project's own auto-created Customer ledger head
      // (LHeadCode 'PRJ-<id>-CUST') rather than "Contractor". Every caller of
      // this route with type=C means real Contractors (the Payable-To picker
      // on the Invoice page, Work Order supplier field, etc.) — same exclusion
      // already applied in the /options endpoint below, just missing here.
      // Without it, Contractor pickers get flooded with unrelated project
      // customer-ledger rows.
      if (req.query.type === "C") {
        conditions.push("ISNULL(lh.LHeadCode, '') NOT LIKE '%CUST%'");
      }
      // A project's auto-created Supplier ledger head (LHeadCode 'PRJ-<id>-SUPP',
      // named "<Project> (<Company>)") is an internal inter-company ledger, not a
      // real vendor — keep it out of Vendor Master and every typed picker. It is
      // still a normal head for the ledger / Trial Balance / Inter-Company Stock
      // Transfer, which look it up directly rather than through this list.
      conditions.push(`ISNULL(lh.LHeadCode, '') NOT LIKE 'PRJ-%-SUPP'`);
      // Partner Master gives every Partner TWO heads (Capital + Current
      // Account) — a party picker asking for type=P wants one row per
      // Partner, not two. Always resolves to the Current Account head; the
      // Capital side isn't posted to from a generic party picker (yet).
      if (req.query.type === "P") {
        conditions.push("lh.LHeadCode LIKE '%-CUR'");
      }
      // Landlord is stored as LHeadType='S' with LHeadCategory='Landlord'
      // (see SupplierMaster.tsx's vendorTypeFromCategory) — there's no
      // separate LHeadType for it, so procurement pickers (PO/GRN/Item
      // Master/Work Order/Vehicle In-Out) that want Vendors+Suppliers but
      // NOT Landlords ask for this explicitly via ?excludeCategory=Landlord.
      if (req.query.excludeCategory) {
        conditions.push("ISNULL(lh.LHeadCategory, '') <> @excludeCategory");
        request.input("excludeCategory", sql.NVarChar(100), req.query.excludeCategory);
      }
    }
    if (req.query.groupId) {
      conditions.push("lh.LBelongsTo = @groupId");
      request.input("groupId", sql.Int, parseInt(req.query.groupId, 10));
    }
    if (conditions.length) {
      query += " WHERE " + conditions.join(" AND ");
    }

    const result = await request.query(query);
    await attachSupplierItems(pool, result.recordset);
    res.json(result.recordset);
  } catch (err) {
    console.error("GET ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── POST — create (always Draft) ─────────────────────────────────────────────
router.post("/", headRight("create"), async (req, res) => {
  const {
    LHeadName,
    LHeadCode,
    LHeadPhone,
    LHeadEmail,
    LHeadAddress,
    LHeadContactPerson,
    LHeadStatus,
    LHeadPaymentTerms,
    LBranchName,
    LGST,
    LGSTState,
    LCountry,
    LBelongsTo,
    LDescription,
    LGSTType,
    LHeadPan,
    LHeadRera,
    LHeadCategory,
    LHeadType,
  IsTdsApplicable,
    TdsLimitApplicable,
    TdsSingleBillLimit,
    TdsYearlyLimit,
    InvoiceMode,
    SupplierPassword: supplierPasswordPlain,
    // Bank Details section (Vendor Master / Contractor Master) — all four
    // optional. LAccountNo/LIFSCCode already exist on this table (normally
    // only written by Bank Master's own routes for LHeadType='B'); reused
    // as-is here for a Supplier/Contractor's own bank account.
    LAccountNo,
    LIFSCCode,
    LBankName,
    LBranchCode,
    SuppliedItemIds,
  } = req.body;

  try {
    const userName = requireUserName(req, res);
    if (!userName) return;

    // LHeadName is a NOT NULL column with no fallback default in the insert
    // below (unlike LHeadAddress/LHeadContactPerson/LHeadType, which all
    // fall back to a placeholder) — omitting it used to reach the database
    // and crash with an unhandled SQL "Cannot insert the value NULL" 500
    // instead of a clean validation error. Same bug class found and fixed
    // across purchaseOrders.js, expenseBooking.js, workOrder.js,
    // materialIssues.js, chequeMasterSchemas.js, debitNote.js,
    // cardMasterSchemas.js, and roomMaster.js during a live-DB workflow test.
    // Checked before the supplier-password rule below so a request missing
    // BOTH fields reports the more fundamental error first (matches the
    // existing precedence other required-field checks in this route use).
    if (!LHeadName || !LHeadName.trim()) {
      return res.status(400).json({ error: "LHeadName is required." });
    }

    // ── Supplier login password — defaults to "123456" when not supplied,
    // so creating a supplier never blocks on picking a password up front.
    // An admin can still set/override it here or change it later via the
    // edit endpoint below. Only validated (min length) when explicitly given.
    if (isSupplierPortalHead(LHeadType, LHeadCategory) && supplierPasswordPlain && supplierPasswordPlain.length < 6) {
      return res.status(400).json({
        error: "Supplier password must be at least 6 characters.",
        code: "INVALID_SUPPLIER_PASSWORD",
      });
    }

    // ── Account Group is mandatory (not required for suppliers/customers/contractors) ──
    if (
      !LBelongsTo &&
      LHeadType !== "S" &&
      LHeadType !== "V" &&
      LHeadType !== "A" &&
      LHeadType !== "C" &&
      LHeadType !== "BR"
    ) {
      return res.status(400).json({
        error:
          "Please select an Account Group before creating a Ledger Account.",
        code: "MISSING_ACCOUNT_GROUP",
      });
    }

    // ── PAN is mandatory for suppliers ──
    if (LHeadType === "S" && !(LHeadPan && LHeadPan.trim())) {
      return res.status(400).json({
        error: "PAN is mandatory for suppliers.",
        code: "MISSING_PAN",
      });
    }

    // ── Phone must fit the LHeadPhone column (VarChar(15)) ──
    if (LHeadPhone && LHeadPhone.length > 15) {
      return res.status(400).json({
        error: "Phone number must be 15 characters or fewer.",
        code: "PHONE_TOO_LONG",
      });
    }

    const pool = getPool();
    const columnMeta = await getAccountHeadColumnMeta();

    // Brokers, Suppliers, and Contractors all always land in SUNDRY
    // CREDITORS — never trust a client-supplied LBelongsTo for these types
    // (payable-side ledger heads), so one is never left invisible in Trial
    // Balance the way a NULL-group head would be (see trialBalance.js's
    // `WHERE ahm.LBelongsTo IS NOT NULL` filter).
    //
    // LHeadType='C' still collides with one remaining code path that reuses
    // 'C' to mean "Customer" rather than "Contractor" —
    // projectMaster.js's ensureProjectLedgerHeads (LHeadCode 'PRJ-<id>-CUST').
    // crmLedger.js's ensureCrmCustomerLedgerHead used to collide here too but
    // now correctly mints LHeadType='A' (see migration 224). Those rows
    // belong in SUNDRY DEBTORS, not Creditors, so any code containing
    // 'CUST' is excluded from this block.
    const isCustomerHeadMislabelledC = (LHeadCode || "").includes("CUST");
    let effectiveLBelongsTo = LBelongsTo;
    if (
      !isCustomerHeadMislabelledC &&
      (LHeadType === "BR" || LHeadType === "S" || LHeadType === "V" || LHeadType === "C")
    ) {
      effectiveLBelongsTo = await getSundryCreditorsGroupId(pool);
    } else if (LHeadType === "A" && !LBelongsTo) {
      // Customers/Applicants (CustomerMaster.tsx) default to SUNDRY
      // DEBTORS — briefly defaulted to Sundry Creditors instead when the
      // Account Group field's lock was first opened, then reverted (see
      // migration 423). The field itself stays a normal editable picker
      // (whatever the client actually sends is respected); this only fills
      // in a default when the client sends nothing at all.
      effectiveLBelongsTo = await getSundryDebtorsGroupId(pool);
    }

    // Both need to be resolved before the insert (email generation queries
    // the DB for collisions; hashing is async), and both only apply to
    // suppliers.
    let supplierLoginEmail = null;
    let supplierPasswordHash = null;
    if (isSupplierPortalHead(LHeadType, LHeadCategory)) {
      supplierLoginEmail = await generateSupplierLoginEmail(pool, LHeadName);
      supplierPasswordHash = await bcrypt.hash(supplierPasswordPlain || DEFAULT_SUPPLIER_PASSWORD, SALT_ROUNDS);
    }

    const tx = pool.transaction();
    await tx.begin();
    let newLHeadId;
    try {
    const request = tx
      .request()
      .input("LHeadName", sql.NVarChar(200), LHeadName)
      .input("LHeadCode", sql.NVarChar(20), LHeadCode || null)
      .input("LHeadPhone", sql.VarChar(15), LHeadPhone || null)
      .input("LHeadEmail", sql.NVarChar(100), LHeadEmail || null)
      .input("LHeadAddress", sql.VarChar(300), LHeadAddress || "N/A")
      .input(
        "LHeadContactPerson",
        sql.VarChar(100),
        LHeadContactPerson || "N/A",
      )
      .input("LHeadStatus", sql.Bit, LHeadStatus !== false ? 1 : 0)
      .input("LHeadPaymentTerms", sql.NVarChar(100), LHeadPaymentTerms || "N/A")
      .input(
        "LBranchName",
        sql.VarChar(100),
        LHeadType === "B" ? LBranchName || "Main" : (LBranchName ?? null),
      )
      .input("LGST", sql.VarChar(20), LGST || null)
      .input("LGSTState", sql.VarChar(50), LGSTState || null)
      .input("LCountry", sql.VarChar(50), LCountry || "India")
      .input("LBelongsTo", sql.Int, effectiveLBelongsTo || null)
      .input("LDescription", sql.NVarChar, LDescription || null)
      .input("LHeadType", sql.VarChar(50), LHeadType || "GL")
      // Vendors (Supplier / Vendor / Landlord) have no approval stage — saved straight as Active, the normal status of a
      // live ledger. Every other head starts as Draft.
      .input("Status", sql.NVarChar(20), LHeadType === "S" || LHeadType === "V" ? "Active" : "Draft")
      .input("LAccountNo", sql.VarChar(20), LAccountNo || null)
      .input("LIFSCCode", sql.NVarChar(11), LIFSCCode || null);

    const insertColumns = [
      "LHeadName",
      "LHeadCode",
      "LHeadPhone",
      "LHeadEmail",
      "LHeadAddress",
      "LHeadContactPerson",
      "LHeadStatus",
      "LHeadPaymentTerms",
      "LBranchName",
      "LGST",
      "LGSTState",
      "LCountry",
      "LBelongsTo",
      "LDescription",
      "LHeadType",
      "Status",
      "LAccountNo",
      "LIFSCCode",
    ];
    const insertValues = insertColumns.map((col) => `@${col}`);

    if (hasColumn(columnMeta, "LGSTType")) {
      request.input("LGSTType", sql.NVarChar(50), LGSTType || null);
      insertColumns.push("LGSTType");
      insertValues.push("@LGSTType");
    }
    if (hasColumn(columnMeta, "LHeadPan")) {
      request.input("LHeadPan", sql.NVarChar(50), LHeadPan || null);
      insertColumns.push("LHeadPan");
      insertValues.push("@LHeadPan");
    }
    if (hasColumn(columnMeta, "LHeadRera")) {
      request.input("LHeadRera", sql.NVarChar(50), LHeadRera || null);
      insertColumns.push("LHeadRera");
      insertValues.push("@LHeadRera");
    }
    if (hasColumn(columnMeta, "LHeadCategory")) {
      request.input("LHeadCategory", sql.NVarChar(100), LHeadCategory || null);
      insertColumns.push("LHeadCategory");
      insertValues.push("@LHeadCategory");
    }
    if (hasColumn(columnMeta, "IsTdsApplicable")) {
      request.input("IsTdsApplicable", sql.Bit, IsTdsApplicable ? 1 : 0);
      insertColumns.push("IsTdsApplicable");
      insertValues.push("@IsTdsApplicable");
    }
    // TDS Limit — when ON, TDS deducts only once the ₹30k single-bill /
    // ₹1L yearly-cumulative threshold is crossed (spec Section 13); when
    // OFF, TDS Applicable deducts on every eligible bill unconditionally.
    // Defaults true (threshold logic on) when omitted, matching the
    // behaviour every party had before this toggle existed.
    if (hasColumn(columnMeta, "TdsLimitApplicable")) {
      request.input("TdsLimitApplicable", sql.Bit, TdsLimitApplicable === false ? 0 : 1);
      insertColumns.push("TdsLimitApplicable");
      insertValues.push("@TdsLimitApplicable");
    }
    // A party's own TDS limits (migration 635) — blank = the standard ₹30k / ₹1L.
    for (const [col, val] of [["TdsSingleBillLimit", TdsSingleBillLimit], ["TdsYearlyLimit", TdsYearlyLimit]]) {
      if (!hasColumn(columnMeta, col)) continue;
      request.input(col, sql.Decimal(18, 2), tdsLimitValue(val));
      insertColumns.push(col);
      insertValues.push("@" + col);
    }
    // Invoice / Non-Invoice (migration 420) — only meaningful for
    // LHeadType='A' (Customer Master) rows, but the column itself is
    // generic on this shared table, same as every other optional field
    // here. Defaults to the column's own DB default ('NonInvoice') when
    // omitted or sent as anything other than the two real values, rather
    // than trusting an arbitrary client string into a CHECK-constrained
    // column.
    if (hasColumn(columnMeta, "InvoiceMode")) {
      request.input("InvoiceMode", sql.NVarChar(20), InvoiceMode === "Invoice" ? "Invoice" : "NonInvoice");
      insertColumns.push("InvoiceMode");
      insertValues.push("@InvoiceMode");
    }
    if (hasColumn(columnMeta, "LBankName")) {
      request.input("LBankName", sql.NVarChar(150), LBankName || null);
      insertColumns.push("LBankName");
      insertValues.push("@LBankName");
    }
    if (hasColumn(columnMeta, "LBranchCode")) {
      request.input("LBranchCode", sql.NVarChar(20), LBranchCode || null);
      insertColumns.push("LBranchCode");
      insertValues.push("@LBranchCode");
    }
    if (hasColumn(columnMeta, "CreatedBy")) {
      request.input("CreatedBy", sql.NVarChar(100), userName);
      insertColumns.push("CreatedBy");
      insertValues.push("@CreatedBy");
    }
    if (hasColumn(columnMeta, "CreatedAt")) {
      request.input("CreatedAt", sql.DateTime2, new Date());
      insertColumns.push("CreatedAt");
      insertValues.push("@CreatedAt");
    }
    const inserted = await request.query(`
      INSERT INTO dbo.AccountHeadMaster (${insertColumns.join(", ")})
      OUTPUT INSERTED.LHeadId
      VALUES (${insertValues.join(", ")})
    `);
    newLHeadId = inserted.recordset[0].LHeadId;

    // ── Wire up real Supplier Portal login ──────────────────────────────────
    // AccountHeadMaster never stores login credentials — a supplier's login
    // is a dbo.users row (bcrypt hash, role='supplier', LinkedLHeadId
    // pointing back here), the exact mechanism the existing Supplier Portal
    // login (routes/users.js POST /login + routes/supplierPortal.js
    // resolveSupplier) already uses, per the seed pattern in
    // migrations/260702/157-quotation-l1-supplier-portal.sql. Without this,
    // the supplier's new email/password would be stored but could never
    // actually log in anywhere.
    if (isSupplierPortalHead(LHeadType, LHeadCategory)) {
      const roleRow = await tx
        .request()
        .query("SELECT TOP 1 RId FROM dbo.Role WHERE LOWER(RName) = 'supplier'");
      const supplierRoleId = roleRow.recordset[0]?.RId ?? null;
      // Who saved the supplier is who added its login (Recent Activity shows it).
      const withCreatedBy = await usersHaveCreatedBy(getPool());

      await tx
        .request()
        .input("name", sql.NVarChar(200), LHeadName)
        .input("email", sql.NVarChar(150), supplierLoginEmail)
        .input("password", sql.NVarChar(255), supplierPasswordHash)
        .input("RoleId", sql.Int, supplierRoleId)
        .input("LinkedLHeadId", sql.Int, newLHeadId)
        .input("createdBy", sql.Int, req.user?.userId ?? null).query(`
          INSERT INTO dbo.users (name, email, password, RoleId, created_datetime, discontinue, can_accept_tickets, LinkedLHeadId${withCreatedBy ? ", CreatedBy" : ""})
          VALUES (@name, @email, @password, @RoleId, GETDATE(), 0, 0, @LinkedLHeadId${withCreatedBy ? ", @createdBy" : ""})
        `);
    }

    if (isVendorType(LHeadType) && Array.isArray(SuppliedItemIds) && SuppliedItemIds.length > 0) {
      await syncSupplierItems(tx, newLHeadId, SuppliedItemIds, userName);
    }

    await tx.commit();
    } catch (txErr) {
      try {
        await tx.rollback();
      } catch {
        /* best-effort — original error is what propagates */
      }
      throw txErr;
    }

    await bumpCacheVersion("account-head-master");
    if (isVendorType(LHeadType)) {
      await bumpCacheVersion("item-master");
    }
    res.json({
      message: "Ledger head added successfully",
      LHeadId: newLHeadId,
      ...(supplierLoginEmail ? { SupplierLoginEmail: supplierLoginEmail } : {}),
      ...(isSupplierPortalHead(LHeadType, LHeadCategory) && !supplierPasswordPlain
        ? { SupplierPasswordDefaulted: true, SupplierDefaultPassword: DEFAULT_SUPPLIER_PASSWORD }
        : {}),
    });
  } catch (err) {
    console.error("INSERT ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── GET options ───────────────────────────────────────────────────────────────
router.get("/options", async (req, res) => {
  try {
    const pool = getPool();
    // Excludes projectMaster.js's auto-created 'PRJ-<id>-CUST' rows — those
    // reuse LHeadType='C' to mean "Customer" (the project's own receivable
    // ledger), the same collision documented above at the POST handler's
    // isCustomerHeadMislabelledC check. Every /options?type=...,C caller in
    // this codebase (Payment page's Payee/Party, Material Issues, Work
    // Order) means real Contractors, never a project's own customer ledger,
    // so this exclusion is unconditional rather than gated on the requested
    // type — without it the same project name shows up twice (once as its
    // legitimate Supplier ledger, once as this mislabelled Customer one).
    // Partner Master (LHeadType='P') gives every Partner TWO heads (Capital
    // + Current Account) — general party pickers (Invoice Payable To,
    // Payment Payee/Party, Vendor filter) show a Partner as ONE entry, not
    // two, and that one entry always resolves to the Current Account head;
    // the Capital Account side is posted to separately (not from a generic
    // party picker) once that flow exists. Label stays the plain
    // LHeadName here (no "(Current Account)" suffix) since there's only
    // ever one row per partner in this filtered list — the suffix only
    // earns its keep where both heads legitimately appear together (e.g.
    // Partner Master's own listing, Trial Balance).
    let query = `SELECT LHeadId AS id,
                 CASE WHEN LHeadType = 'P' THEN LHeadName ELSE ISNULL(DisplayName, LHeadName) END AS label,
                 LHeadContactPerson AS contactPerson, RTRIM(LHeadType) AS type, LHeadCategory AS category
                 FROM dbo.AccountHeadMaster
                 WHERE LHeadStatus = 1 AND ISNULL(LHeadCode, '') NOT LIKE '%CUST%'
                   AND ISNULL(LHeadCode, '') NOT LIKE 'PRJ-%-SUPP'
                   AND (LHeadType <> 'P' OR LHeadCode LIKE '%-CUR')`;
    const request = pool.request();
    if (req.query.type) {
      // Accepts a single type ("S") or a comma-separated list ("S,C") —
      // the Payment page's Payee/Party picker needs both Suppliers and
      // Contractors since a Contract can be tagged to either.
      const types = String(req.query.type).split(",").map((t) => t.trim()).filter(Boolean);
      if (types.length === 1) {
        query += " AND LHeadType = @type";
        request.input("type", sql.VarChar(50), types[0]);
      } else if (types.length > 1) {
        const params = types.map((t, i) => `@type${i}`);
        query += ` AND LHeadType IN (${params.join(",")})`;
        types.forEach((t, i) => request.input(`type${i}`, sql.VarChar(50), t));
      }
    }
    // See the /GET route's identical excludeCategory handling — Landlord
    // has no dedicated LHeadType, only LHeadCategory='Landlord' on an
    // LHeadType='S' row, so procurement pickers exclude it this way.
    if (req.query.excludeCategory) {
      query += " AND ISNULL(LHeadCategory, '') <> @excludeCategory";
      request.input("excludeCategory", sql.NVarChar(100), req.query.excludeCategory);
    }
    query += " ORDER BY LHeadName";
    const result = await request.query(query);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GET bank options ──────────────────────────────────────────────────────────
router.get("/bank-options", async (req, res) => {
  try {
    const pool = getPool();
    const columnMeta = await getAccountHeadColumnMeta();
    // Same column-name fallback bankMaster.js uses when saving BCompanyName —
    // whichever of these actually exists on this DB holds the company label
    // picked from the same company dropdown ChequeMaster's Company field uses.
    const companyCol =
      getColumn(columnMeta, "CompanyName")?.name ||
      getColumn(columnMeta, "LCompanyName")?.name ||
      "LDescription";
    const result = await pool.request().query(`
      SELECT LHeadId AS id, LHeadName AS label,
             LAccountNo AS accountNumber, LIFSCCode AS ifscCode,
             LBranchName AS branchName, ${companyCol} AS companyName
      FROM dbo.AccountHeadMaster
      WHERE LHeadType = 'B' AND LHeadStatus = 1
      ORDER BY LHeadName
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── PUT /:id/submit — user submits for approval ───────────────────────────────
router.put("/:id/submit", requirePageRight("account-head", "edit"), async (req, res) => {
  try {
    const userName = requireUserName(req, res);
    if (!userName) return;

    const pool = getPool();

    // Only the creator can submit, and only from Draft or Rejected
    const existing = await pool
      .request()
      .input("id", sql.Int, req.params.id)
      .query(
        "SELECT Status, CreatedBy, RTRIM(LHeadType) AS LHeadType FROM dbo.AccountHeadMaster WHERE LHeadId = @id",
      );

    const row = existing.recordset[0];
    if (!row) return res.status(404).json({ error: "Record not found" });
    if (isVendorType(row.LHeadType)) return res.status(400).json({ error: NO_VENDOR_APPROVAL });
    if (!["Draft", "Rejected"].includes(row.Status)) {
      return res
        .status(400)
        .json({ error: `Cannot submit from status: ${row.Status}` });
    }

    await pool
      .request()
      .input("id", sql.Int, req.params.id)
      .input("UpdatedBy", sql.NVarChar(100), userName).query(`
        UPDATE dbo.AccountHeadMaster SET
          Status    = 'Pending',
          UpdatedBy = @UpdatedBy,
          UpdatedAt = SYSDATETIME()
        WHERE LHeadId = @id
      `);

    await bumpCacheVersion("account-head-master");
    res.json({ message: "Submitted for approval" });
  } catch (err) {
    console.error("SUBMIT ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── PUT /:id/approve — an Account Head approver (Approval Setup) approves ────
router.put("/:id/approve", requireApprover("account-heads", "account heads"), async (req, res) => {
  try {
    const userName = requireUserName(req, res);
    if (!userName) return;

    const pool = getPool();

    const existing = await pool
      .request()
      .input("id", sql.Int, req.params.id)
      .query("SELECT Status, RTRIM(LHeadType) AS LHeadType FROM dbo.AccountHeadMaster WHERE LHeadId = @id");

    const row = existing.recordset[0];
    if (!row) return res.status(404).json({ error: "Record not found" });
    if (isVendorType(row.LHeadType)) return res.status(400).json({ error: NO_VENDOR_APPROVAL });
    if (row.Status !== "Pending") {
      return res
        .status(400)
        .json({ error: `Cannot approve from status: ${row.Status}` });
    }

    await pool
      .request()
      .input("id", sql.Int, req.params.id)
      .input("ApprovedBy", sql.NVarChar(100), userName).query(`
        UPDATE dbo.AccountHeadMaster SET
          Status     = 'Approved',
          ApprovedBy = @ApprovedBy,
          ApprovedAt = SYSDATETIME()
        WHERE LHeadId = @id
      `);

    await bumpCacheVersion("account-head-master");
    res.json({ message: "Record approved successfully" });
  } catch (err) {
    console.error("APPROVE ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── PUT /:id/reject — an Account Head approver (Approval Setup) rejects ──────
router.put("/:id/reject", requireApprover("account-heads", "account heads"), async (req, res) => {
  try {
    const userName = requireUserName(req, res);
    if (!userName) return;

    const { reason } = req.body; // optional rejection reason

    const pool = getPool();

    const existing = await pool
      .request()
      .input("id", sql.Int, req.params.id)
      .query("SELECT Status, RTRIM(LHeadType) AS LHeadType FROM dbo.AccountHeadMaster WHERE LHeadId = @id");

    const row = existing.recordset[0];
    if (!row) return res.status(404).json({ error: "Record not found" });
    if (isVendorType(row.LHeadType)) return res.status(400).json({ error: NO_VENDOR_APPROVAL });
    if (row.Status !== "Pending") {
      return res
        .status(400)
        .json({ error: `Cannot reject from status: ${row.Status}` });
    }

    await pool
      .request()
      .input("id", sql.Int, req.params.id)
      .input("UpdatedBy", sql.NVarChar(100), userName)
      .input("reason", sql.NVarChar(500), reason || null).query(`
        UPDATE dbo.AccountHeadMaster SET
          Status    = 'Rejected',
          UpdatedBy = @UpdatedBy,
          UpdatedAt = SYSDATETIME()
        WHERE LHeadId = @id
      `);

    await bumpCacheVersion("account-head-master");
    res.json({ message: "Record rejected" });
  } catch (err) {
    console.error("REJECT ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── PUT /:id — update (blocked if Approved) ──────────────────────────────────
router.put("/:id", headRight("edit"), async (req, res) => {
  const {
    LHeadName,
    LHeadCode,
    LHeadPhone,
    LHeadEmail,
    LHeadAddress,
    LHeadContactPerson,
    LHeadStatus,
    LHeadPaymentTerms,
    LBranchName,
    LGST,
    LGSTState,
    LCountry,
    LBelongsTo,
    LDescription,
    LGSTType,
    LHeadPan,
    LHeadRera,
    LHeadCategory,
    LHeadType,
    IsTdsApplicable,
    TdsLimitApplicable,
    TdsSingleBillLimit,
    TdsYearlyLimit,
    InvoiceMode,
    SupplierPassword: supplierPasswordPlain,
    LAccountNo,
    LIFSCCode,
    LBankName,
    LBranchCode,
    SuppliedItemIds,
  } = req.body;

  try {
    const userName = requireUserName(req, res);
    if (!userName) return;

    // Same NOT NULL column as POST / — this UPDATE overwrites it
    // unconditionally (LHeadName=@LHeadName, not a COALESCE-style partial
    // update), so omitting it here would null out the existing value and
    // crash the same way the create path did before the fix above.
    if (!LHeadName || !LHeadName.trim()) {
      return res.status(400).json({ error: "LHeadName is required." });
    }

    // Password is optional on edit (only mandatory at creation) — an admin
    // resetting it types a new one; leaving it blank keeps the existing
    // hash untouched on both AccountHeadMaster and the linked dbo.users row.
    if (isSupplierPortalHead(LHeadType, LHeadCategory) && supplierPasswordPlain && supplierPasswordPlain.length < 6) {
      return res.status(400).json({
        error: "Supplier password must be at least 6 characters.",
        code: "MISSING_SUPPLIER_PASSWORD",
      });
    }

    const pool = getPool();

    // Block editing approved records
    const existing = await pool
      .request()
      .input("id", sql.Int, req.params.id)
      .query("SELECT Status, RTRIM(LHeadType) AS LHeadType FROM dbo.AccountHeadMaster WHERE LHeadId = @id");

    const row = existing.recordset[0];
    if (!row) return res.status(404).json({ error: "Record not found" });
    // Vendors (Vendor Master: Supplier / Vendor / Landlord) have no approval step — no screen submits or approves
    // them — so they stay editable whatever Status says (one set to Approved by a script was locked for good).
    const isVendorHead = isVendorType(row.LHeadType);
    if (row.Status === "Approved" && !isVendorHead) {
      return res.status(400).json({ error: "Cannot edit an approved record" });
    }

    // ── Account Group is mandatory (not required for suppliers/customers/contractors) ──
    if (
      !LBelongsTo &&
      LHeadType !== "S" &&
      LHeadType !== "V" &&
      LHeadType !== "A" &&
      LHeadType !== "C" &&
      LHeadType !== "BR"
    ) {
      return res.status(400).json({
        error: "Please select an Account Group before saving a Ledger Account.",
        code: "MISSING_ACCOUNT_GROUP",
      });
    }

    // ── PAN is mandatory for suppliers ──
    if (LHeadType === "S" && !(LHeadPan && LHeadPan.trim())) {
      return res.status(400).json({
        error: "PAN is mandatory for suppliers.",
        code: "MISSING_PAN",
      });
    }

    // ── Phone must fit the LHeadPhone column (VarChar(15)) ──
    if (LHeadPhone && LHeadPhone.length > 15) {
      return res.status(400).json({
        error: "Phone number must be 15 characters or fewer.",
        code: "PHONE_TOO_LONG",
      });
    }

    const columnMeta = await getAccountHeadColumnMeta();

    // Same auto-assignment as POST / — a broker/supplier/contractor's group
    // is never client-editable, even on update. Excludes any 'CUST'-coded
    // head, which also uses LHeadType='C' but means "Customer" (Sundry
    // Debtors), not Contractor — see POST / for detail.
    const isCustomerHeadMislabelledC = (LHeadCode || "").includes("CUST");
    let effectiveLBelongsTo = LBelongsTo;
    if (
      !isCustomerHeadMislabelledC &&
      (LHeadType === "BR" || LHeadType === "S" || LHeadType === "V" || LHeadType === "C")
    ) {
      effectiveLBelongsTo = await getSundryCreditorsGroupId(pool);
    } else if (LHeadType === "A" && !LBelongsTo) {
      // Same open lock as POST / — only defaults when nothing was sent.
      effectiveLBelongsTo = await getSundryCreditorsGroupId(pool);
    }

    let newSupplierPasswordHash = null;
    if (isSupplierPortalHead(LHeadType, LHeadCategory) && supplierPasswordPlain) {
      newSupplierPasswordHash = await bcrypt.hash(supplierPasswordPlain, SALT_ROUNDS);
    }

    const tx = pool.transaction();
    await tx.begin();
    try {
    const request = tx
      .request()
      .input("id", sql.Int, req.params.id)
      .input("LHeadName", sql.NVarChar(200), LHeadName)
      .input("LHeadCode", sql.NVarChar(20), LHeadCode || null)
      .input("LHeadPhone", sql.VarChar(15), LHeadPhone || null)
      .input("LHeadEmail", sql.NVarChar(100), LHeadEmail || null)
      // Both columns are NOT NULL — same "N/A" fallback POST / already uses
      // on create. Falling back to null here (as this used to) 500'd every
      // edit that left either field blank, since create never wrote a real
      // null for a row to begin with.
      .input("LHeadAddress", sql.VarChar(300), LHeadAddress || "N/A")
      .input("LHeadContactPerson", sql.VarChar(100), LHeadContactPerson || "N/A")
      .input("LHeadStatus", sql.Bit, LHeadStatus !== false ? 1 : 0)
      .input("LHeadPaymentTerms", sql.NVarChar(100), LHeadPaymentTerms || null)
      .input("LBranchName", sql.VarChar(100), LBranchName || null)
      .input("LGST", sql.VarChar(20), LGST || null)
      .input("LGSTState", sql.VarChar(50), LGSTState || null)
      .input("LCountry", sql.VarChar(50), LCountry || null)
      .input("LBelongsTo", sql.Int, effectiveLBelongsTo || null)
      .input("LDescription", sql.NVarChar, LDescription || null)
      .input("LAccountNo", sql.VarChar(20), LAccountNo || null)
      .input("LIFSCCode", sql.NVarChar(11), LIFSCCode || null);

    const updates = [
      "LHeadName=@LHeadName",
      "LHeadCode=@LHeadCode",
      "LHeadPhone=@LHeadPhone",
      "LHeadEmail=@LHeadEmail",
      "LHeadAddress=@LHeadAddress",
      "LHeadContactPerson=@LHeadContactPerson",
      "LHeadStatus=@LHeadStatus",
      "LHeadPaymentTerms=@LHeadPaymentTerms",
      "LBranchName=@LBranchName",
      "LGST=@LGST",
      "LGSTState=@LGSTState",
      "LCountry=@LCountry",
      "LBelongsTo=@LBelongsTo",
      "LDescription=@LDescription",
      "isEdited=1",
      "Status='Draft'", // editing resets back to Draft
      "LAccountNo=@LAccountNo",
      "LIFSCCode=@LIFSCCode",
    ];

    if (hasColumn(columnMeta, "LGSTType")) {
      request.input("LGSTType", sql.NVarChar(50), LGSTType || null);
      updates.push("LGSTType=@LGSTType");
    }
    if (hasColumn(columnMeta, "LHeadPan")) {
      request.input("LHeadPan", sql.NVarChar(50), LHeadPan || null);
      updates.push("LHeadPan=@LHeadPan");
    }
    if (hasColumn(columnMeta, "LHeadRera")) {
      request.input("LHeadRera", sql.NVarChar(50), LHeadRera || null);
      updates.push("LHeadRera=@LHeadRera");
    }
    if (hasColumn(columnMeta, "LHeadCategory")) {
      request.input("LHeadCategory", sql.NVarChar(100), LHeadCategory || null);
      updates.push("LHeadCategory=@LHeadCategory");
    }
    if (hasColumn(columnMeta, "IsTdsApplicable")) {
      request.input("IsTdsApplicable", sql.Bit, IsTdsApplicable ? 1 : 0);
      updates.push("IsTdsApplicable=@IsTdsApplicable");
    }
    if (hasColumn(columnMeta, "TdsLimitApplicable")) {
      request.input("TdsLimitApplicable", sql.Bit, TdsLimitApplicable === false ? 0 : 1);
      updates.push("TdsLimitApplicable=@TdsLimitApplicable");
    }
    for (const [col, val] of [["TdsSingleBillLimit", TdsSingleBillLimit], ["TdsYearlyLimit", TdsYearlyLimit]]) {
      if (!hasColumn(columnMeta, col) || val === undefined) continue;
      request.input(col, sql.Decimal(18, 2), tdsLimitValue(val));
      updates.push(`${col}=@${col}`);
    }
    if (hasColumn(columnMeta, "InvoiceMode")) {
      request.input("InvoiceMode", sql.NVarChar(20), InvoiceMode === "Invoice" ? "Invoice" : "NonInvoice");
      updates.push("InvoiceMode=@InvoiceMode");
    }
    if (hasColumn(columnMeta, "LBankName")) {
      request.input("LBankName", sql.NVarChar(150), LBankName || null);
      updates.push("LBankName=@LBankName");
    }
    if (hasColumn(columnMeta, "LBranchCode")) {
      request.input("LBranchCode", sql.NVarChar(20), LBranchCode || null);
      updates.push("LBranchCode=@LBranchCode");
    }
    if (hasColumn(columnMeta, "UpdatedBy")) {
      request.input("UpdatedBy", sql.NVarChar(100), userName);
      updates.push("UpdatedBy=@UpdatedBy");
    }
    if (hasColumn(columnMeta, "UpdatedAt")) {
      updates.push("UpdatedAt=SYSDATETIME()");
    }

    await request.query(`
      UPDATE dbo.AccountHeadMaster SET ${updates.join(", ")}
      WHERE LHeadId = @id
    `);

    // Update the linked Supplier Portal login (dbo.users) — AccountHeadMaster
    // never stores credentials (see POST / above). Note: LHeadName
    // intentionally is NOT synced back to the login email here even if it
    // changed — regenerating a supplier's login email on every name edit
    // would silently invalidate credentials they already know, so the
    // login email is fixed at creation time (see POST / and
    // generateSupplierLoginEmail).
    if (newSupplierPasswordHash) {
      await tx
        .request()
        .input("id", sql.Int, req.params.id)
        .input("password", sql.NVarChar(255), newSupplierPasswordHash)
        .query("UPDATE dbo.users SET password=@password WHERE LinkedLHeadId=@id AND RoleId = (SELECT RId FROM dbo.Role WHERE LOWER(RName) = 'supplier')");
    }

    if (isVendorType(LHeadType || row.LHeadType) && Array.isArray(SuppliedItemIds)) {
      await syncSupplierItems(tx, parseInt(req.params.id, 10), SuppliedItemIds, userName);
    }

    await tx.commit();
    } catch (txErr) {
      try {
        await tx.rollback();
      } catch {
        /* best-effort — original error is what propagates */
      }
      throw txErr;
    }

    await bumpCacheVersion("account-head-master");
    if (isVendorType(LHeadType || row.LHeadType)) {
      await bumpCacheVersion("item-master");
    }
    res.json({ message: "Ledger head updated" });
  } catch (err) {
    console.error("UPDATE ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── DELETE ────────────────────────────────────────────────────────────────────
router.delete("/:id", headRight("delete"), async (req, res) => {
  try {
    const pool = getPool();

    // Block deleting approved records
    const existing = await pool
      .request()
      .input("id", sql.Int, req.params.id)
      .query("SELECT Status, RTRIM(LHeadType) AS LHeadType FROM dbo.AccountHeadMaster WHERE LHeadId = @id");

    const row = existing.recordset[0];
    if (row?.Status === "Approved" && !isVendorType(row.LHeadType)) {
      return res
        .status(400)
        .json({ error: "Cannot delete an approved record" });
    }

    const tx = pool.transaction();
    await tx.begin();
    try {
      if (await hasSupplierItemsTable(tx)) {
        await tx
          .request()
          .input("id", sql.Int, req.params.id)
          .query("DELETE FROM dbo.SupplierItems WHERE SupplierLHeadId = @id");
      }
      if (isVendorType(row?.LHeadType)) {
        const colRes = await tx
          .request()
          .query("SELECT COL_LENGTH('dbo.Item_Master_Group', 'default_supplier_id') AS colLen");
        if (colRes.recordset[0]?.colLen) {
          await tx
            .request()
            .input("id", sql.Int, req.params.id)
            .query("UPDATE dbo.Item_Master_Group SET default_supplier_id = NULL WHERE default_supplier_id = @id");
        }
      }

      await tx
        .request()
        .input("id", sql.Int, req.params.id)
        .query("DELETE FROM dbo.AccountHeadMaster WHERE LHeadId = @id");
      await tx.commit();
    } catch (txErr) {
      try {
        await tx.rollback();
      } catch {
        /* best-effort */
      }
      throw txErr;
    }

    await bumpCacheVersion("account-head-master");
    if (isVendorType(row?.LHeadType)) {
      await bumpCacheVersion("item-master");
    }
    res.json({ message: "Ledger head deleted" });
  } catch (err) {
    console.error("DELETE ERROR:", err.message);
    if (err.number === 547) {
      return res.status(409).json({
        error: "This account head cannot be deleted — it already has ledger entries or transactions posted against it.",
      });
    }
    res.status(500).json({ error: err.message });
  }
});

// POST /:id/certificate — RERA/broker certificate upload, single file.
// Scoped to LHeadType='BR' rows only — this is a broker-only concept even
// though it lives on the shared AccountHeadMaster table.
router.post("/:id/certificate", headRight("edit"), (req, res) => {
  brokerCertUpload.single("file")(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    try {
      if (!req.file) return res.status(400).json({ error: "No file uploaded" });
      const id = parseId(req.params.id);
      if (id === null) return res.status(400).json({ error: "Invalid id" });
      const pool = getPool();
      const row = await pool.request().input("id", sql.Int, id)
        .query("SELECT LHeadType FROM dbo.AccountHeadMaster WHERE LHeadId = @id");
      if (!row.recordset.length || row.recordset[0].LHeadType !== "BR") {
        const resolved = path.resolve(req.file.path);
        if (resolved.startsWith(path.resolve(BROKER_CERT_DIR) + path.sep)) fs.unlink(resolved, () => {});
        return res.status(404).json({ error: "Broker not found" });
      }
      await pool.request()
        .input("id", sql.Int, id)
        .input("url", sql.NVarChar(500), req.file.path)
        .input("fn", sql.NVarChar(300), req.file.originalname)
        .query(`
          UPDATE dbo.AccountHeadMaster SET
            LHeadCertificateUrl = @url, LHeadCertificateFileName = @fn, UpdatedAt = SYSDATETIME()
          WHERE LHeadId = @id
        `);
      await bumpCacheVersion("account-head-master");
      res.status(201).json({ success: true, fileName: req.file.originalname });
    } catch (e) {
      if (req.file) {
        const resolved = path.resolve(req.file.path);
        if (resolved.startsWith(path.resolve(BROKER_CERT_DIR) + path.sep)) fs.unlink(resolved, () => {});
      }
      console.error("[account-head] certificate upload error:", e.message);
      res.status(500).json({ error: e.message });
    }
  });
});

// GET /:id/certificate/file — stream the certificate for inline preview/download
router.get("/:id/certificate/file", headRight("view"), async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const result = await getPool().request().input("id", sql.Int, id)
      .query("SELECT LHeadCertificateUrl, LHeadCertificateFileName FROM dbo.AccountHeadMaster WHERE LHeadId = @id");
    if (!result.recordset.length || !result.recordset[0].LHeadCertificateUrl) return res.status(404).json({ error: "Certificate not found" });
    const doc = result.recordset[0];

    const resolvedPath = path.resolve(doc.LHeadCertificateUrl);
    if (!resolvedPath.startsWith(path.resolve(BROKER_CERT_DIR) + path.sep)) return res.status(403).json({ error: "That file is outside the folder it may be read from, so it was refused." });
    if (!fs.existsSync(resolvedPath)) return res.status(404).json({ error: "File not found on disk" });

    res.setHeader("Content-Disposition", `inline; filename="${doc.LHeadCertificateFileName || "certificate"}"`);
    fs.createReadStream(resolvedPath).pipe(res);
  } catch (e) {
    console.error("[account-head] certificate GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;