const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const { CrmStatus, DEAD_BOOKING_SQL } = require("../constants/crmStatuses");
const { cleanPhoneFields } = require("../validation/phone");
const { linkLeadToCustomer } = require("../services/saHandoff");
const PHONE_LABELS = { Mobile: "Mobile", AltMobile: "Alternate mobile" };
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
// Project access: a customer opens only if one of their applications is in the user's projects.
router.param("id", require("../services/projectScope").crmCustomerGuard);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { actorId } = require("../services/saAccess");
const { getNextDocNumber } = require("../services/docNumber");
const { ensureCrmCustomerLedgerHead, syncCrmCustomerLedgerHead } = require("../services/crmLedger");
const { applyPagination } = require("../services/crmListPagination");

router.use(authMiddleware);

// Fields the Application page ("select company/project, auto-fetch
// everything from the customer") reads directly — PAN/Aadhaar/Address that
// live here instead of being typed fresh on every application. Co-Applicant
// is NOT among these: it's captured on the Application's own "Co-Applicant"
// tab instead (see crmCoApplicant.js, keyed by ApplicationId directly into
// dbo.CrmCoApplicant) and was never a CrmCustomer field.
//
// Address is split two ways:
//   - PermanentAddress/City/State/Pincode  → dbo.CrmCustomer's original
//     Address/City/State/Pincode columns (kept as-is, no rename)
//   - CurrentAddress/City/State/Pincode    → new columns; when
//     IsCurrentSameAsPermanent = 1 these are kept in lockstep with the
//     permanent fields on every write (see POST/PUT below), so any
//     consumer reading Current* directly always gets a real value instead
//     of having to fall back to Permanent* itself.
// Masked PAN/Aadhaar — for the list/search view only. GET /:id (used to
// pre-fill the Edit form) must NOT use this: the form round-trips whatever
// it receives back on save, so a masked value here would silently overwrite
// the real PAN/Aadhaar on file (and would usually fail the frontend's PAN
// format check first, blocking the save entirely either way).
const CUSTOMER_SELECT = `
  SELECT
    c.Id, c.CustomerNo, c.LeadId, c.CustomerName, c.Mobile, c.AltMobile, c.Email,
    CASE WHEN LEN(c.PanNo) >= 4 THEN CONCAT(REPLICATE(N'X', LEN(c.PanNo) - 4), RIGHT(c.PanNo, 4)) ELSE c.PanNo END AS PanNo,
    CASE WHEN LEN(c.AadhaarNo) >= 4 THEN CONCAT(REPLICATE(N'X', LEN(c.AadhaarNo) - 4), RIGHT(c.AadhaarNo, 4)) ELSE c.AadhaarNo END AS AadhaarNo,
    c.Occupation, c.AnnualIncome, c.GstNo,
    c.Address AS PermanentAddress, c.City AS PermanentCity, c.State AS PermanentState, c.Pincode AS PermanentPincode,
    c.CurrentAddress, c.CurrentCity, c.CurrentState, c.CurrentPincode, c.IsCurrentSameAsPermanent,
    c.DateOfBirth, c.InvoiceMode,
    c.Notes, c.IsActive, c.CreatedAt, c.UpdatedAt,
    cu.name AS CreatedByName,
    l.LeadUid, l.Classification AS LeadClassification,
    (SELECT COUNT(*) FROM dbo.CrmApplication a WHERE a.CustomerId = c.Id) AS ApplicationCount,
    -- Every project the customer is linked to through an application (and so
    -- its booking), distinct, by name; '|'-separated for the list page.
    (SELECT STRING_AGG(px.name, '|') WITHIN GROUP (ORDER BY px.name)
       FROM (SELECT DISTINCT e.name FROM dbo.CrmApplication pa
             JOIN dbo.enterprise e ON e.id = pa.ProjectId
             WHERE pa.CustomerId = c.Id) px) AS ProjectNames
  FROM dbo.CrmCustomer c
  LEFT JOIN dbo.Users cu ON cu.id = c.CreatedBy
  LEFT JOIN dbo.SaLead l ON l.Id = c.LeadId
`;

// Real (unmasked) PAN/Aadhaar — for GET /:id only, see note above.
const CUSTOMER_SELECT_DETAIL = CUSTOMER_SELECT.replace(
  "CASE WHEN LEN(c.PanNo) >= 4 THEN CONCAT(REPLICATE(N'X', LEN(c.PanNo) - 4), RIGHT(c.PanNo, 4)) ELSE c.PanNo END AS PanNo,",
  "c.PanNo,",
).replace(
  "CASE WHEN LEN(c.AadhaarNo) >= 4 THEN CONCAT(REPLICATE(N'X', LEN(c.AadhaarNo) - 4), RIGHT(c.AadhaarNo, 4)) ELSE c.AadhaarNo END AS AadhaarNo,",
  "c.AadhaarNo,",
);

// Customer identity can span projects, but project restricted staff should
// only see the application count and project names associated with projects
// they can access. The scope is resolved by attachProjectScope and contains
// integer IDs only (projectPredicate emits an SQL-safe integer list).
function customerSelectForScope(select, projectScope) {
  if (!projectScope) return select;
  const projectPredicate = require("../services/projectScope").projectPredicate;
  return select
    .replace(
      "(SELECT COUNT(*) FROM dbo.CrmApplication a WHERE a.CustomerId = c.Id)",
      `(SELECT COUNT(*) FROM dbo.CrmApplication a WHERE a.CustomerId = c.Id${projectPredicate(projectScope, "a.ProjectId")})`,
    )
    .replace(
      "WHERE pa.CustomerId = c.Id) px)",
      `WHERE pa.CustomerId = c.Id${projectPredicate(projectScope, "pa.ProjectId")}) px)`,
    );
}

function normalizeEmail(value) {
  const trimmed = String(value || "").trim().toLowerCase();
  return trimmed || null;
}

async function assertUniqueCustomerEmail(pool, email, excludeId = null) {
  const normalized = normalizeEmail(email);
  if (!normalized) return;

  const req = pool.request().input("email", sql.NVarChar(200), normalized);
  const exclude = excludeId ? "AND Id <> @id" : "";
  if (excludeId) req.input("id", sql.Int, excludeId);

  const existing = await req.query(`
    SELECT TOP 1 Id, CustomerNo, CustomerName
    FROM dbo.CrmCustomer
    WHERE IsActive = 1
      AND LOWER(LTRIM(RTRIM(Email))) = @email
      ${exclude}
  `);
  if (!existing.recordset.length) return;

  const row = existing.recordset[0];
  const err = new Error(`A customer with this email already exists - ${row.CustomerNo} (${row.CustomerName})`);
  err.status = 409;
  throw err;
}

const CUSTOMER_SORT_MAP = {
  CustomerNo: "c.CustomerNo",
  CustomerName: "c.CustomerName",
  Mobile: "ISNULL(c.Mobile, N'zzzz')",
  PanNo: "ISNULL(NULLIF(LTRIM(RTRIM(c.PanNo)), N''), N'zzzz')",
  City: "ISNULL(NULLIF(LTRIM(RTRIM(c.City)), N''), ISNULL(NULLIF(LTRIM(RTRIM(c.CurrentCity)), N''), N'zzzz'))",
  InvoiceMode: "ISNULL(c.InvoiceMode, N'NonInvoice')",
  ApplicationCount: "(SELECT COUNT(*) FROM dbo.CrmApplication a WHERE a.CustomerId = c.Id)",
  CreatedAt: "c.CreatedAt",
};

function buildCustomerWhere(req0, query, projectScope, opts = {}) {
  const { search, invoiceMode, view, focus } = query;
  const companyId = query.companyId ? parseInt(query.companyId, 10) : null;
  const projectId = query.projectId ? parseInt(query.projectId, 10) : null;
  const blockId = query.blockId ? parseInt(query.blockId, 10) : null;
  const { projectPredicate } = require("../services/projectScope");
  const conds = ["c.IsActive = 1"];

  // A restricted user sees customers with an application in their projects, and those with none yet.
  if (projectScope) {
    conds.push(`(EXISTS (SELECT 1 FROM dbo.CrmApplication sa WHERE sa.CustomerId = c.Id ${projectPredicate(projectScope, "sa.ProjectId")}) OR NOT EXISTS (SELECT 1 FROM dbo.CrmApplication sa2 WHERE sa2.CustomerId = c.Id))`);
  }
  if (search) {
    req0.input("srch", sql.NVarChar(200), `%${String(search).trim()}%`);
    conds.push(`(
      c.CustomerName LIKE @srch
      OR c.Mobile LIKE @srch
      OR c.AltMobile LIKE @srch
      OR c.Email LIKE @srch
      OR c.CustomerNo LIKE @srch
      OR c.PanNo LIKE @srch
      OR c.City LIKE @srch
      OR c.CurrentCity LIKE @srch
    )`);
  }
  if (companyId) {
    req0.input("companyId", sql.Int, companyId);
    conds.push("EXISTS (SELECT 1 FROM dbo.CrmApplication a WHERE a.CustomerId = c.Id AND a.CompanyId = @companyId)");
  }
  if (projectId) {
    req0.input("projectId", sql.Int, projectId);
    conds.push("EXISTS (SELECT 1 FROM dbo.CrmApplication a WHERE a.CustomerId = c.Id AND a.ProjectId = @projectId)");
  }
  if (blockId) {
    req0.input("blockId", sql.Int, blockId);
    conds.push("(EXISTS (SELECT 1 FROM dbo.CrmApplication a JOIN dbo.UnitMaster um ON um.Id = a.PreferredUnitId WHERE a.CustomerId = c.Id AND um.BlockId = @blockId) OR EXISTS (SELECT 1 FROM dbo.CrmApplication a2 JOIN dbo.CrmApplicationPlot ap ON ap.ApplicationId = a2.Id AND ap.Status = N'Active' JOIN dbo.PlotMaster pm ON pm.Id = ap.PlotId WHERE a2.CustomerId = c.Id AND pm.BlockId = @blockId))");
  }

  if (opts.includeViewFilters) {
    if (view === "withApps") {
      conds.push("EXISTS (SELECT 1 FROM dbo.CrmApplication a WHERE a.CustomerId = c.Id)");
    } else if (view === "noApps") {
      conds.push("NOT EXISTS (SELECT 1 FROM dbo.CrmApplication a WHERE a.CustomerId = c.Id)");
    } else if (view === "missingKyc") {
      conds.push(`(
        NULLIF(LTRIM(RTRIM(ISNULL(c.PanNo, N''))), N'') IS NULL
        OR NULLIF(LTRIM(RTRIM(ISNULL(c.Email, N''))), N'') IS NULL
        OR NULLIF(LTRIM(RTRIM(ISNULL(c.Address, N''))), N'') IS NULL
      )`);
    } else if (view === "invoice") {
      conds.push("c.InvoiceMode = N'Invoice'");
    }

    if (invoiceMode === "Invoice" || invoiceMode === "NonInvoice") {
      req0.input("invoiceMode", sql.NVarChar(30), invoiceMode);
      conds.push("ISNULL(c.InvoiceMode, N'NonInvoice') = @invoiceMode");
    }

    if (focus === "missingPan") {
      conds.push("NULLIF(LTRIM(RTRIM(ISNULL(c.PanNo, N''))), N'') IS NULL");
    } else if (focus === "missingEmail") {
      conds.push("NULLIF(LTRIM(RTRIM(ISNULL(c.Email, N''))), N'') IS NULL");
    } else if (focus === "missingAddress") {
      conds.push("NULLIF(LTRIM(RTRIM(ISNULL(c.Address, N''))), N'') IS NULL");
    }
  }

  return `WHERE ${conds.join(" AND ")}`;
}

// GET /counts — tab & KYC-completeness counters under current global scope
router.get("/counts", requireAnyPageRight(["crm-customers", "crm-resales", "crm-ownership-changes"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const req0 = pool.request();
    const where = buildCustomerWhere(req0, req.query, req.projectScope, { includeViewFilters: false });
    const result = await req0.query(`
      SELECT
        COUNT(*) AS allCount,
        SUM(apps.HasApp) AS withAppsCount,
        SUM(1 - apps.HasApp) AS noAppsCount,
        SUM(CASE WHEN (
          NULLIF(LTRIM(RTRIM(ISNULL(c.PanNo, N''))), N'') IS NULL
          OR NULLIF(LTRIM(RTRIM(ISNULL(c.Email, N''))), N'') IS NULL
          OR NULLIF(LTRIM(RTRIM(ISNULL(c.Address, N''))), N'') IS NULL
        ) THEN 1 ELSE 0 END) AS missingKycCount,
        SUM(CASE WHEN c.InvoiceMode = N'Invoice' THEN 1 ELSE 0 END) AS invoiceCount,
        SUM(CASE WHEN ISNULL(c.InvoiceMode, N'NonInvoice') <> N'Invoice' THEN 1 ELSE 0 END) AS nonInvoiceCount,
        SUM(CASE WHEN NULLIF(LTRIM(RTRIM(ISNULL(c.PanNo, N''))), N'') IS NULL THEN 1 ELSE 0 END) AS missingPanCount,
        SUM(CASE WHEN NULLIF(LTRIM(RTRIM(ISNULL(c.Email, N''))), N'') IS NULL THEN 1 ELSE 0 END) AS missingEmailCount,
        SUM(CASE WHEN NULLIF(LTRIM(RTRIM(ISNULL(c.Address, N''))), N'') IS NULL THEN 1 ELSE 0 END) AS missingAddressCount
      FROM dbo.CrmCustomer c
      -- Outside the SUMs: SQL Server refuses a subquery inside an aggregate.
      CROSS APPLY (SELECT CASE WHEN EXISTS (SELECT 1 FROM dbo.CrmApplication a WHERE a.CustomerId = c.Id) THEN 1 ELSE 0 END AS HasApp) apps
      ${where}
    `);
    const d = result.recordset[0] || {};
    res.json({
      all: Number(d.allCount) || 0,
      withApps: Number(d.withAppsCount) || 0,
      noApps: Number(d.noAppsCount) || 0,
      missingKyc: Number(d.missingKycCount) || 0,
      invoice: Number(d.invoiceCount) || 0,
      nonInvoice: Number(d.nonInvoiceCount) || 0,
      missingPan: Number(d.missingPanCount) || 0,
      missingEmail: Number(d.missingEmailCount) || 0,
      missingAddress: Number(d.missingAddressCount) || 0,
    });
  } catch (e) {
    console.error("[crm-customers] GET /counts error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET / — all customers (paginated when ?page= is passed, array when omitted for pickers)
// Resale and Ownership Changes pick the new buyer from this list, so their rights read it too.
router.get("/", requireAnyPageRight(["crm-customers", "crm-resales", "crm-ownership-changes"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const req0 = pool.request();
    const countReq = pool.request();
    const where = buildCustomerWhere(req0, req.query, req.projectScope, { includeViewFilters: true });
    const countWhere = buildCustomerWhere(countReq, req.query, req.projectScope, { includeViewFilters: true });

    const sortKey = String(req.query.sortKey || "CreatedAt");
    const sortExpr = Object.hasOwn(CUSTOMER_SORT_MAP, sortKey) ? CUSTOMER_SORT_MAP[sortKey] : CUSTOMER_SORT_MAP.CreatedAt;
    const sortDir = req.query.sortDir === "asc" ? "ASC" : "DESC";
    const orderSql = `ORDER BY ${sortExpr} ${sortDir}, c.Id DESC`;

    if (!req.query.page) {
      const result = await req0.query(`${customerSelectForScope(CUSTOMER_SELECT, req.projectScope)} ${where} ${orderSql}`);
      return res.json(result.recordset);
    }

    const { page, pageSize, offset } = applyPagination(req, 25, 200);
    req0.input("offset", sql.Int, offset);
    req0.input("pageSize", sql.Int, pageSize);
    const [result, countResult] = await Promise.all([
      req0.query(`${customerSelectForScope(CUSTOMER_SELECT, req.projectScope)} ${where} ${orderSql} OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`),
      // The same WHERE as the rows (it used to repeat the filters without the project scope, so a restricted
      // user's total counted customers they can't see).
      countReq.query(`SELECT COUNT(*) AS total FROM dbo.CrmCustomer c ${countWhere}`),
    ]);
    res.json({ rows: result.recordset, total: countResult.recordset[0].total, page, pageSize });
  } catch (e) {
    console.error("[crm-customers] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /suggest — lightweight duplicate-detection endpoint called by the New
// Customer form in real time (on Mobile/PAN/Name blur) and on explicit
// submit, so staff see potential duplicates BEFORE they create a new record.
// Returns up to 5 candidates ranked by match strength:
//   1. Exact mobile match  (highest confidence — almost certainly the same person)
//   2. Exact PAN match     (legally unique per person — definitely the same person)
//   3. Exact email match   (high confidence)
//   4. Name LIKE % match   (lower confidence — catches "Rahul Sharma" vs "Rahul K Sharma")
// Route placed BEFORE /:id so Express doesn't mistake "suggest" for a numeric ID.
router.get("/suggest", requirePageRight("crm-customers", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const { mobile, pan, email, name, excludeId } = req.query;
    const req0 = pool.request();
    if (excludeId) req0.input("excl", sql.Int, parseInt(excludeId));

    // Plain predicates only — joined with " AND " below. A stray pre-baked
    // "AND c.Id <> @excl" fragment here used to produce a doubled "AND AND"
    // (or, with no excludeId, an empty predicate between two ANDs) — this
    // endpoint threw a SQL syntax error on every single call, regardless of
    // excludeId, and had apparently never actually been exercised live.
    const conds = ["c.IsActive = 1"];
    // Same scope as the list above.
    if (req.projectScope) conds.push(`(EXISTS (SELECT 1 FROM dbo.CrmApplication sa WHERE sa.CustomerId = c.Id ${require("../services/projectScope").projectPredicate(req.projectScope, "sa.ProjectId")}) OR NOT EXISTS (SELECT 1 FROM dbo.CrmApplication sa2 WHERE sa2.CustomerId = c.Id))`);
    if (excludeId) conds.push("c.Id <> @excl");
    const orClauses = [];

    if (mobile?.toString().trim()) {
      req0.input("mob", sql.NVarChar(20), mobile.toString().trim());
      orClauses.push("c.Mobile = @mob");
    }
    if (pan?.toString().trim()) {
      req0.input("pan", sql.NVarChar(20), pan.toString().trim().toUpperCase());
      orClauses.push("UPPER(c.PanNo) = @pan");
    }
    if (email?.toString().trim()) {
      req0.input("email", sql.NVarChar(200), email.toString().trim().toLowerCase());
      orClauses.push("LOWER(c.Email) = @email");
    }
    // Name is a REFINEMENT signal only, never an independent match trigger —
    // it still feeds @name into scoreExpr below to rank an already-real
    // (mobile/PAN/email) match higher when the name also lines up. Used to
    // also push its own bare LIKE '%name%' into orClauses, which meant any
    // two unrelated customers merely sharing a name substring (a common
    // first name, "KUMAR", "DEVI", ...) got flagged as "possible duplicates"
    // even with completely different mobile numbers and PANs — the frontend
    // always sends the current name alongside mobile/PAN on every check
    // (CrmCustomers.tsx checkDuplicates), so this fired constantly on
    // ordinary, unrelated registrations.
    if (name?.toString().trim()) {
      req0.input("name", sql.NVarChar(200), `%${name.toString().trim()}%`);
    }

    if (!orClauses.length) return res.json([]);

    conds.push(`(${orClauses.join(" OR ")})`);

    // Score each candidate so exact-mobile and exact-PAN matches float to the
    // top of the list — those are near-certainties, name matches are hints.
    const scoreExpr = [
      mobile?.toString().trim() ? "CASE WHEN c.Mobile = @mob THEN 40 ELSE 0 END" : "0",
      pan?.toString().trim()    ? "CASE WHEN UPPER(c.PanNo) = @pan THEN 40 ELSE 0 END" : "0",
      email?.toString().trim()  ? "CASE WHEN LOWER(c.Email) = @email THEN 20 ELSE 0 END" : "0",
      name?.toString().trim()   ? "CASE WHEN c.CustomerName LIKE @name THEN 10 ELSE 0 END" : "0",
    ].join(" + ");

    const result = await req0.query(`
      SELECT TOP 5
        c.Id, c.CustomerNo, c.CustomerName, c.Mobile, c.AltMobile, c.Email, c.PanNo,
        c.Address AS PermanentAddress, c.City AS PermanentCity,
        (SELECT COUNT(*) FROM dbo.CrmApplication a WHERE a.CustomerId = c.Id) AS ApplicationCount,
        (${scoreExpr}) AS MatchScore
      FROM dbo.CrmCustomer c
      WHERE ${conds.join(" AND ")}
      ORDER BY (${scoreExpr}) DESC, c.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-customers] GET /suggest error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── Bulk import (CRM → Customers → Import) ───────────────────────────────────
// Keep these explicit /import/* routes before /:id. Express route order matters:
// otherwise "import" is treated as an id and the import UI cannot fetch its
// field contract.
router.get("/import/fields", requirePageRight("crm-customers", "create"), (req, res) => {
  const { FIELDS, MAX_ROWS } = require("../services/crmCustomerImport");
  res.json({ fields: FIELDS, maxRows: MAX_ROWS });
});

router.post("/import/preview", requirePageRight("crm-customers", "create"), async (req, res) => {
  try {
    const { analyze } = require("../services/crmCustomerImport");
    res.json(await analyze(getPool(), req.body?.rows));
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    console.error("[crm-customers] POST /import/preview:", e.message);
    res.status(500).json({ error: "Couldn't check the file" });
  }
});

router.post("/import/apply", requirePageRight("crm-customers", "create"), async (req, res) => {
  try {
    const { apply } = require("../services/crmCustomerImport");
    const existing = ["fill", "update"].includes(req.body?.existing) ? req.body.existing : "skip";
    const out = await apply(getPool(), req.body?.rows, {
      existing,
      fileName: req.body?.fileName,
      sourceTag: req.body?.sourceTag,
      excludedRowNos: req.body?.excludedRowNos,
      actorUserId: actorId(req),
      actorName: req.user?.name || req.user?.email || "import",
    });
    res.json(out);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    console.error("[crm-customers] POST /import/apply:", e.message);
    res.status(500).json({ error: e.message || "The import failed" });
  }
});

// GET /:id — single customer plus every application filed under them, so
// staff can see their full history in one place (not just the latest one).
// Also aggregates outstanding payment across EVERY booking this customer
// has — not just one booking at a time like Customer 360's per-row figures
// — since a customer with two units should see one true total, not have to
// add up two separate numbers themselves.
router.get("/:id", requirePageRight("crm-customers", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const [custRes, appsRes, outstandingRes] = await Promise.all([
      pool.request().input("id", sql.Int, id).query(`${customerSelectForScope(CUSTOMER_SELECT_DETAIL, req.projectScope)} WHERE c.Id = @id`),
      pool.request().input("id", sql.Int, id).query(`
        SELECT a.Id, a.ApplicationNo, a.Status, a.InterestedProject, a.CreatedAt,
               b.Id AS BookingId, b.BookingNo, b.Status AS BookingStatus
        FROM dbo.CrmApplication a
        OUTER APPLY (SELECT TOP 1 Id, BookingNo, Status FROM dbo.CrmBooking WHERE ApplicationId = a.Id ORDER BY CreatedAt DESC) b
        WHERE a.CustomerId = @id ${req.projectScope ? require("../services/projectScope").projectPredicate(req.projectScope, "a.ProjectId") : ""}
        ORDER BY a.CreatedAt DESC
      `),
      pool.request().input("id", sql.Int, id).query(`
        SELECT
          ISNULL(SUM(CASE WHEN m.Status NOT IN ('${CrmStatus.PAID}', 'Waived') THEN m.AmountDue - ISNULL(m.AmountPaid, 0) ELSE 0 END), 0) AS TotalOutstanding,
          ISNULL(SUM(ISNULL(m.AmountPaid, 0)), 0) + ISNULL((
            SELECT SUM(CASE WHEN ISNULL(oa.Status, '') NOT IN ('Bounced', 'Held', 'Void', 'Cancelled', 'Refunded')
              AND oa.Amount > ISNULL(oa.AppliedAmount, 0) THEN oa.Amount - ISNULL(oa.AppliedAmount, 0) ELSE 0 END)
            FROM dbo.CrmOnAccountPayment oa
            JOIN dbo.CrmBooking ob ON ob.Id = oa.BookingId
            JOIN dbo.CrmApplication oapp ON oapp.Id = ob.ApplicationId
            WHERE oapp.CustomerId = @id AND ob.IsActive = 1 AND ob.Status NOT IN ${DEAD_BOOKING_SQL}
              ${req.projectScope ? require("../services/projectScope").projectPredicate(req.projectScope, "ob.ProjectId") : ""}
          ), 0) AS TotalPaid,
          ISNULL(SUM(CASE WHEN m.Status <> 'Waived' THEN m.AmountDue ELSE 0 END), 0) AS TotalDue
        FROM dbo.CrmPaymentMilestone m
        JOIN dbo.CrmBooking b ON b.Id = m.BookingId
        JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
        WHERE a.CustomerId = @id AND b.IsActive = 1 AND b.Status NOT IN ${DEAD_BOOKING_SQL}
          ${req.projectScope ? require("../services/projectScope").projectPredicate(req.projectScope, "b.ProjectId") : ""}
      `),
    ]);
    if (!custRes.recordset.length) return res.status(404).json({ error: "Customer not found" });
    res.json({
      ...custRes.recordset[0],
      applications: appsRes.recordset,
      outstanding: outstandingRes.recordset[0],
    });
  } catch (e) {
    console.error("[crm-customers] GET /:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// Resolves the Current-address fields to write, given the incoming payload.
// When IsCurrentSameAsPermanent is truthy (including "unset", which
// defaults to true — same-as-permanent is the common case), Current* is
// copied from Permanent* on every write rather than left blank, so any
// consumer reading CurrentAddress directly (without knowing about the
// flag) always sees a real value.
function resolveCurrentAddress(b) {
  const sameAsPermanent = b.IsCurrentSameAsPermanent !== false;
  if (sameAsPermanent) {
    return {
      sameAsPermanent: true,
      currentAddress: b.PermanentAddress?.trim() || null,
      currentCity: b.PermanentCity || null,
      currentState: b.PermanentState || null,
      currentPincode: b.PermanentPincode || null,
    };
  }
  return {
    sameAsPermanent: false,
    currentAddress: b.CurrentAddress?.trim() || null,
    currentCity: b.CurrentCity || null,
    currentState: b.CurrentState || null,
    currentPincode: b.CurrentPincode || null,
  };
}

// POST / — register a new customer. Name/Mobile/PAN/Permanent Address are
// the must-needed fields kept mandatory; everything else (Aadhaar,
// Occupation, Annual Income, DOB, current address,
// city/state/pincode) is optional detail filled in as it becomes
// available. Deduped by Mobile — reusing an existing customer instead of
// silently creating a second identity for the same phone number,
// mirroring the SaLead dedup pattern already used elsewhere in the CRM.
router.post("/", requirePageRight("crm-customers", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;

    // Full input validation via Zod schema (replaces the manual CustomerName check below)
    const { customerCreateSchema } = require("../validation/crmBookingSchemas");
    const parsed = customerCreateSchema.safeParse(b || {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid request body" });
    }

    // Server-side requiredness for Customer Name — the frontend already
    // enforces this, but relying on that alone left this endpoint creating
    // nameless customers whenever it was hit directly, which then crashed
    // Application creation downstream with a raw SQL NOT NULL error (see
    // createCrmApplicationRecord in crmEntityCreation.js). Mobile is
    // deliberately NOT required — that's an intentional business decision,
    // and CrmCustomer.Mobile / CrmApplication.Mobile are both nullable to
    // match (migrations 425 and 445).
    if (!b.CustomerName?.trim()) return res.status(400).json({ error: "Customer Name is required" });
    // Stored the one way (validation/phone.js) so the duplicate check below finds the same number however it was typed.
    const phoneError = cleanPhoneFields(b, PHONE_LABELS);
    if (phoneError) return res.status(400).json({ error: phoneError });

    // This is the actual "only a converted lead may enter the CRM module"
    // gate — Leads -> Customer is now the real entry point (Applications
    // only ever pick an existing Customer, see CrmApplication.tsx), so the
    // check belongs here, not on Application creation. Blocks a lead that
    // hasn't been converted yet, and blocks reusing a lead that's already
    // linked to another live customer (mirrors the LeadId gate
    // createCrmApplicationRecord used to enforce directly).
    if (b.LeadId) {
      const lr = await pool.request().input("lid", sql.Int, parseInt(b.LeadId))
        .query("SELECT Status FROM dbo.SaLead WHERE Id = @lid");
      if (!lr.recordset.length) return res.status(400).json({ error: "Selected lead does not exist" });
      if (lr.recordset[0].Status !== "Converted") {
        return res.status(400).json({ error: `This lead isn't converted yet (status: ${lr.recordset[0].Status}) — only converted leads can be linked to a customer` });
      }
      const already = await pool.request().input("lid", sql.Int, parseInt(b.LeadId))
        .query("SELECT Id, CustomerNo, CustomerName FROM dbo.CrmCustomer WHERE LeadId = @lid AND IsActive = 1");
      if (already.recordset.length) {
        return res.status(409).json({ error: `This lead is already linked to another customer — ${already.recordset[0].CustomerNo} (${already.recordset[0].CustomerName})` });
      }
    }

    if (b.Mobile?.trim()) {
      const existing = await pool.request().input("mob", sql.NVarChar(20), b.Mobile.trim())
        .query("SELECT Id, CustomerNo, CustomerName FROM dbo.CrmCustomer WHERE Mobile = @mob AND IsActive = 1");
      if (existing.recordset.length) {
        // A repeat buyer: the lead goes onto the customer on file, whose details stay as they are.
        const known = existing.recordset[0];
        if (b.LeadId && await linkLeadToCustomer(pool, known.Id, parseInt(b.LeadId, 10), actorId(req))) {
          return res.json({ success: true, id: known.Id, CustomerNo: known.CustomerNo, CustomerName: known.CustomerName, linkedExisting: true });
        }
        return res.status(409).json({
          error: `A customer with this mobile number already exists — ${known.CustomerNo} (${known.CustomerName})`,
          existingCustomerId: known.Id,
        });
      }
    }

    const email = normalizeEmail(b.Email);
    await assertUniqueCustomerEmail(pool, email);
    // A GST-registered buyer's GSTIN (migration 568): checked, PAN must match.
    const gst = require("../services/gstin").checkGstin(b.GstNo, { pan: b.PanNo });
    if (gst.error) return res.status(400).json({ error: gst.error });

    // The insert is shared with the bulk import (services/crmCustomerImport.js):
    // InvoiceMode defaults to NonInvoice for anything but "Invoice" (CHECK-
    // constrained column), current address follows IsCurrentSameAsPermanent.
    const { insertCrmCustomer } = require("../services/crmCustomerImport");
    const { id: newId, customerNo } = await insertCrmCustomer(pool, { ...b, Email: email, GstNo: gst.value }, actorId(req));

    // Eagerly create the "Customer Master" ledger head (dbo.AccountHeadMaster,
    // LHeadType='C') instead of waiting for the first GL-posting event —
    // otherwise a customer with an application/booking but no payment yet
    // is invisible to the Sales module's Customer Sale Order picker and
    // Finance's customer lists until money actually moves. Never blocks
    // customer creation if this fails.
    try {
      await ensureCrmCustomerLedgerHead(pool, newId, req.user?.name || req.user?.email || "system");
    } catch (ledgerErr) {
      console.error("[crm-customers] ledger head creation failed:", ledgerErr.message);
    }

    res.status(201).json({ success: true, id: newId, CustomerNo: customerNo });
  } catch (e) {
    if (e.status === 409) return res.status(409).json({ error: e.message });
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique")) {
      return res.status(409).json({ error: "A customer with this mobile number or email already exists" });
    }
    console.error("[crm-customers] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id — edit. Mobile is intentionally left editable here (typos
// happen) but stays subject to the same unique-while-active index.
router.put("/:id", requirePageRight("crm-customers", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body;
    const phoneError = cleanPhoneFields(b, PHONE_LABELS);
    if (phoneError) return res.status(400).json({ error: phoneError });
    const email = normalizeEmail(b.Email);
    await assertUniqueCustomerEmail(pool, email, id);
    // GSTIN: changed only when the form sends it ("" clears it); checked
    // against the PAN being saved (or the one on file).
    const gstSent = Object.prototype.hasOwnProperty.call(b, "GstNo");
    let gstValue = null;
    if (gstSent) {
      const onFile = b.PanNo ? null : (await pool.request().input("id", sql.Int, id).query("SELECT PanNo FROM dbo.CrmCustomer WHERE Id = @id")).recordset[0]?.PanNo;
      const gst = require("../services/gstin").checkGstin(b.GstNo, { pan: b.PanNo || onFile });
      if (gst.error) return res.status(400).json({ error: gst.error });
      gstValue = gst.value;
    }
    // The portal login signs in with the mobile number (crmPortal.js POST /login), so the email is optional here.
    // Its first password is made from the name and the mobile: when either changes while the customer is still on it,
    // it is made again below so the rule shown to them keeps working. Read before the edit to see what changes.
    const before = (await pool.request().input("id", sql.Int, id).query(`
      SELECT c.CustomerName, c.Mobile, pu.Id AS PortalUserId, pu.MustChangePassword
      FROM dbo.CrmCustomer c LEFT JOIN dbo.CrmCustomerPortalUser pu ON pu.CustomerId = c.Id WHERE c.Id = @id`)).recordset[0];

    const cur = resolveCurrentAddress(b);

    // The canonical Customer record and its two denormalized copies
    // (CrmApplication's ApplicantName/Mobile/Email, CrmCustomerPortalUser's
    // Email) must stay in lockstep — see the comment below on why. Wrapped
    // so a failure partway through can't leave the canonical record edited
    // while a linked application or the portal login still point at the
    // stale value.
    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request()
        .input("id",       sql.Int,           id)
        .input("name",      sql.NVarChar(200), b.CustomerName || null)
        .input("mob",       sql.NVarChar(20),  b.Mobile || null)
        .input("altmob",    sql.NVarChar(20),  b.AltMobile ?? null)
        .input("email",     sql.NVarChar(200), email)
        .input("pan",       sql.NVarChar(20),  b.PanNo || null)
        .input("aadhaar",   sql.NVarChar(20),  b.AadhaarNo ?? null)
        .input("occ",       sql.NVarChar(100), b.Occupation ?? null)
        .input("income",    sql.Decimal(18, 2), b.AnnualIncome !== "" && b.AnnualIncome != null ? parseFloat(b.AnnualIncome) : null)
        .input("addr",      sql.NVarChar(500), b.PermanentAddress || null)
        .input("city",      sql.NVarChar(100), b.PermanentCity ?? null)
        .input("state",     sql.NVarChar(100), b.PermanentState ?? null)
        .input("pin",       sql.NVarChar(10),  b.PermanentPincode ?? null)
        .input("curaddr",   sql.NVarChar(500), cur.currentAddress)
        .input("curcity",   sql.NVarChar(100), cur.currentCity)
        .input("curstate",  sql.NVarChar(100), cur.currentState)
        .input("curpin",    sql.NVarChar(10),  cur.currentPincode)
        .input("cursame",   sql.Bit,           cur.sameAsPermanent ? 1 : 0)
        .input("dob",       sql.Date,          b.DateOfBirth || null)
        .input("invmode",   sql.NVarChar(20),  b.InvoiceMode === "Invoice" || b.InvoiceMode === "NonInvoice" ? b.InvoiceMode : null)
        .input("gstset",    sql.Bit,           gstSent ? 1 : 0)
        .input("gst",       sql.NVarChar(15),  gstValue)
        .input("notes",     sql.NVarChar(sql.MAX), b.Notes ?? null)
        .input("ub",        sql.Int,           actorId(req))
        .query(`
          UPDATE dbo.CrmCustomer SET
            CustomerName = ISNULL(@name, CustomerName), Mobile = ISNULL(@mob, Mobile),
            AltMobile = @altmob, Email = @email,
            PanNo = ISNULL(@pan, PanNo), AadhaarNo = @aadhaar, Occupation = @occ, AnnualIncome = @income,
            Address = ISNULL(@addr, Address), City = @city, State = @state, Pincode = @pin,
            CurrentAddress = @curaddr, CurrentCity = @curcity, CurrentState = @curstate, CurrentPincode = @curpin,
            IsCurrentSameAsPermanent = @cursame,
            DateOfBirth = ISNULL(@dob, DateOfBirth),
            InvoiceMode = ISNULL(@invmode, InvoiceMode),
            GstNo = CASE WHEN @gstset = 1 THEN @gst ELSE GstNo END,
            Notes = @notes, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
          WHERE Id = @id
        `);

      // CrmApplication.Email/Mobile/AltMobile were originally seeded FROM the
      // customer at application-creation time but are separate copies — left
      // unsynced, an edit here (e.g. correcting a typo) would silently leave
      // every linked application, and therefore that application's already-
      // provisioned portal login lookup, pointing at the stale value. Keep
      // them in lockstep since CrmCustomer is the canonical identity record.
      await tx.request()
        .input("id",     sql.Int,          id)
        .input("name",   sql.NVarChar(200), b.CustomerName || null)
        .input("mob",    sql.NVarChar(20), b.Mobile || null)
        .input("altmob", sql.NVarChar(20), b.AltMobile ?? null)
        .input("email",  sql.NVarChar(200), email)
        .query(`
          UPDATE dbo.CrmApplication SET
            ApplicantName = ISNULL(@name, ApplicantName),
            Mobile = ISNULL(@mob, Mobile),
            AltMobile = @altmob,
            Email = @email
          WHERE CustomerId = @id
        `);

      await tx.request()
        .input("id", sql.Int, id)
        .input("email", sql.NVarChar(200), email)
        .query(`
          UPDATE dbo.CrmCustomerPortalUser
          SET Email = @email
          WHERE CustomerId = @id
        `);

      // Still on the first password, and the name or mobile changed: make it again from the new details.
      if (before?.PortalUserId && before.MustChangePassword) {
        const { normalizeMobile, defaultPortalPassword } = require("../services/crmPortalProvision");
        const name = b.CustomerName || before.CustomerName, mobile = b.Mobile || before.Mobile;
        const changed = name !== before.CustomerName || normalizeMobile(mobile) !== normalizeMobile(before.Mobile);
        const pw = changed ? defaultPortalPassword(name, mobile) : null;
        if (pw) {
          await tx.request().input("pid", sql.Int, before.PortalUserId).input("hash", sql.NVarChar(255), await require("bcrypt").hash(pw, 10))
            .query("UPDATE dbo.CrmCustomerPortalUser SET PasswordHash = @hash WHERE Id = @pid");
        }
      }

      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }

    // Same lockstep guarantee, extended to the "Customer Master" ledger head
    // (dbo.AccountHeadMaster, LHeadType='C') that the Sales module's Customer
    // Sale Orders and Finance's ledger/Trial Balance reports actually read —
    // ensureCrmCustomerLedgerHead only ever wrote this once, at first
    // payment, so an edit here previously left that master record stale
    // forever. No-op if the customer has no ledger head yet.
    try {
      // Re-read the row's now-current InvoiceMode rather than trusting
      // whatever the client did or didn't send — the UPDATE above already
      // applied ISNULL(@invmode, InvoiceMode), so this is the real final
      // value regardless of whether this PUT touched it at all.
      const finalMode = await pool.request().input("id", sql.Int, id)
        .query("SELECT InvoiceMode FROM dbo.CrmCustomer WHERE Id = @id");
      await syncCrmCustomerLedgerHead(pool, id, {
        CustomerName: b.CustomerName, Mobile: b.Mobile, Email: email, Address: b.PermanentAddress, PanNo: b.PanNo,
        InvoiceMode: finalMode.recordset[0]?.InvoiceMode,
      });
    } catch (ledgerErr) {
      console.error("[crm-customers] ledger head sync failed:", ledgerErr.message);
    }

    res.json({ success: true });
  } catch (e) {
    if (e.status === 409) return res.status(409).json({ error: e.message });
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique")) {
      return res.status(409).json({ error: "A customer with this mobile number or email already exists" });
    }
    console.error("[crm-customers] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /:id — soft-delete a customer (IsActive = 0). CrmCustomer records are
// never hard-deleted (they anchor Applications/Bookings/ledger history); this
// just removes them from every customer list/picker, all of which filter
// IsActive = 1.
//
// Guard: only allowed when the customer has NO live booking. A booking counts
// as live unless its Status is a terminal one (Cancelled / Rejected / Expired)
// — so an Approved booking, or one still Pending/in approval, blocks the
// delete. Staff must cancel the booking through the Cancellation flow first.
// Applications with no booking do not block (they carry no money/allotment on
// their own); they simply become inactive-customer history.
router.delete("/:id", requirePageRight("crm-customers", "delete"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid customer id" });

    const cust = await pool.request().input("id", sql.Int, id)
      .query("SELECT Id, CustomerNo, CustomerName, IsActive FROM dbo.CrmCustomer WHERE Id = @id");
    if (!cust.recordset.length) return res.status(404).json({ error: "Customer not found" });
    if (!cust.recordset[0].IsActive) {
      return res.status(409).json({ error: "This customer has already been deleted" });
    }

    // Any booking that isn't in a terminal state blocks the delete.
    const liveBookings = await pool.request().input("id", sql.Int, id).query(`
      SELECT b.BookingNo, b.Status
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      WHERE a.CustomerId = @id
        AND b.IsActive = 1
        AND b.Status NOT IN ${require("../constants/crmStatuses").DEAD_BOOKING_SQL}
      ORDER BY b.BookingNo
    `);
    if (liveBookings.recordset.length) {
      const list = liveBookings.recordset
        .map((r) => `${r.BookingNo} (${r.Status})`)
        .join(", ");
      return res.status(400).json({
        error: `Cannot delete ${cust.recordset[0].CustomerNo} — it has ${liveBookings.recordset.length} active or approved booking${liveBookings.recordset.length === 1 ? "" : "s"}: ${list}. Cancel the booking(s) through the Cancellation flow first.`,
      });
    }

    // Soft-delete the customer and disable any portal login tied to it, in one
    // transaction so a deleted customer can never still sign in to the portal.
    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request().input("id", sql.Int, id).input("ub", sql.Int, actorId(req))
        .query("UPDATE dbo.CrmCustomer SET IsActive = 0, UpdatedBy = @ub, UpdatedAt = SYSDATETIME() WHERE Id = @id");
      await tx.request().input("id", sql.Int, id)
        .query("UPDATE dbo.CrmCustomerPortalUser SET IsActive = 0 WHERE CustomerId = @id");
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw txErr;
    }

    res.json({ success: true, message: `Customer ${cust.recordset[0].CustomerNo} deleted` });
  } catch (e) {
    console.error("[crm-customers] DELETE error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

module.exports = router;
