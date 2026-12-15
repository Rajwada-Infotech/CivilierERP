const express = require("express");
const { sumMoney } = require("../services/bookingUnits");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
// Project access: a restricted user gets 403 on records outside their projects.
{ const { crmProjectGuards, crmViaBookingSql } = require("../services/projectScope"); crmProjectGuards(router, crmViaBookingSql("CrmMutation")); }
const { projectParamGuard, projectPredicate, assertBookingAllowed } = require("../services/projectScope");
// A document id in the path (the file download takes nothing else) follows its mutation's project.
router.param("docId", projectParamGuard("SELECT b.ProjectId FROM dbo.CrmMutationDocument x JOIN dbo.CrmMutation m ON m.Id = x.MutationId JOIN dbo.CrmBooking b ON b.Id = m.BookingId WHERE x.Id = @id"));
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { validateBody } = require("../middleware/validateRequest");
const { crmMutationCreateSchema, crmMutationApproveSchema } = require("../validation/crmMutationSchemas");
const { actorId } = require("../services/saAccess");
const { getNextDocNumber } = require("../services/docNumber");
const { requireActiveBooking, getProjectSaleGate } = require("../services/crmWorkflowGuards");
const { assertBookingProjectScope } = require("../services/assertBookingProjectScope");
const { canPerformCrmGatedAction } = require("../services/approvalService");
const { logCrmAudit } = require("../services/crmAudit");
const { verifyFileMatchesDeclaredType } = require("../services/fileSignature");
const multer = require("multer");

router.use(authMiddleware);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => {
    const allowedTypes = [
      'application/pdf', 'image/jpeg', 'image/png', 'image/webp',
      'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain',
    ];
    if (allowedTypes.includes(file.mimetype)) cb(null, true);
    else cb(new Error(`File type ${file.mimetype} not supported`), false);
  },
});

// Mutation tracks the municipal-record update (Khata Transfer) that follows
// Sale Deed registration. Gate: CrmRegistry.Status = 'Completed' — the deed
// must be officially registered before municipal records can be updated.
// The real process is not a bare Applied -> Approved: the municipal
// authority routinely raises a query/objection requiring resubmission
// (mirrors Sale Deed's Senior-Reject -> reprepare -> resubmit loop), and a
// mutation fee + old/new Khata numbers are real outcomes worth recording.
const MUT_SELECT = `
  SELECT m.*, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName, a.Mobile, b.ApplicationId,
         COALESCE(bn.ProjectName, b.ProjectName) AS ProjectName,
         sd.DeedNo, sd.RegistrationNo, reg.Id AS RegistryId, reg.RegNo, reg.SubRegistrarOffice,
         -- the mandatory documents and how many are verified: approval waits for all of them
         (SELECT COUNT(*) FROM dbo.CrmMutationDocument d WHERE d.MutationId = m.Id AND d.IsMandatory = 1) AS DocsRequired,
         (SELECT COUNT(*) FROM dbo.CrmMutationDocument d WHERE d.MutationId = m.Id AND d.IsMandatory = 1 AND d.Status = 'Verified') AS DocsVerified
  FROM dbo.CrmMutation m
  JOIN dbo.CrmBooking b ON b.Id = m.BookingId
  JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
  LEFT JOIN dbo.CrmSalesDeed sd ON sd.BookingId = b.Id AND ISNULL(sd.Status, '') <> 'Cancelled'
  LEFT JOIN dbo.CrmRegistry reg ON reg.BookingId = b.Id AND reg.Status = 'Completed'
`;

// The realistic mandatory-document set a municipal Khata Transfer
// application actually needs — the "Registered Deed Copy" is always
// synced automatically from Registry below rather than re-requested.
const MANDATORY_DOC_TEMPLATE = [
  { type: "RegisteredDeedCopy", label: "Registered Sale Deed Copy" },
  { type: "MutationApplicationForm", label: "Mutation Application Form" },
  { type: "PropertyTaxReceipt", label: "Latest Property Tax Receipt" },
];

async function logMutationHistory(mutationId, action, remarks, actorIdVal, actorType = 'Staff', executor = null) {
  const pool = executor || getPool();
  await pool.request()
    .input('mid', sql.Int, mutationId)
    .input('act', sql.NVarChar(40), action)
    .input('rem', sql.NVarChar(sql.MAX), remarks || null)
    .input('atype', sql.NVarChar(20), actorType)
    .input('aid', sql.Int, actorIdVal)
    .query(`INSERT INTO dbo.CrmMutationLog (MutationId, Action, Remarks, ActorType, ActorId, CreatedAt)
            VALUES (@mid, @act, @rem, @atype, @aid, SYSDATETIME())`);
}

// ── List: server-side paging / search / sort / status counts ─────────────────
// Same contract as CrmPossessionNotice / CrmPrePossession:
//   GET /?page=1&pageSize=25&search=&status=&sortKey=&sortDir=&companyId=&projectId=&blockId=
//   → { rows, total, counts: { All, Applied, QueryRaised, Approved } }
// `counts` honours search + company/project/block but NOT status, so the tabs
// always show what each status would contain. Without `page` the legacy
// full-array response is returned so existing callers keep working.
const MUT_STATUSES = ["Applied", "QueryRaised", "Approved"];
const MUT_SORT = {
  MutationNo: "m.MutationNo",
  ApplicantName: "a.ApplicantName",
  BookingNo: "b.BookingNo",
  Status: "m.Status",
  ApplicationDate: "m.ApplicationDate",
  ApprovedDate: "m.ApprovedDate",
  CreatedAt: "m.CreatedAt",
  ProjectName: "COALESCE(bn.ProjectName, b.ProjectName)",
  Authority: "m.Authority",
  MutationFee: "m.MutationFee",
};
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function buildMutWhere(request, query, includeStatus, projectScope = null) {
  const conds = [];
  if (projectScope) conds.push(require("../services/projectScope").projectPredicate(projectScope, "b.ProjectId", "").trim());
  const intOf = (v) => { const x = parseInt(v, 10); return Number.isInteger(x) ? x : null; };
  const companyId = intOf(query.companyId);
  const projectId = intOf(query.projectId);
  const blockId = intOf(query.blockId);
  if (companyId) { request.input("companyId", sql.Int, companyId); conds.push("b.CompanyId = @companyId"); }
  if (projectId) { request.input("projectId", sql.Int, projectId); conds.push("b.ProjectId = @projectId"); }
  if (blockId)   { request.input("blockId", sql.Int, blockId);     conds.push("b.BlockId = @blockId"); }
  const search = String(query.search || "").trim().slice(0, 100);
  if (search) {
    request.input("search", sql.NVarChar(220), `%${search.replace(/[\[%_]/g, "[$&]")}%`);
    conds.push("(a.ApplicantName LIKE @search OR b.BookingNo LIKE @search OR m.MutationNo LIKE @search OR COALESCE(bn.UnitNo, b.UnitNo) LIKE @search)");
  }
  // Applied between two dates (either end optional).
  if (ISO_DATE.test(query.dateFrom || "")) { request.input("dateFrom", sql.Date, query.dateFrom); conds.push("m.ApplicationDate >= @dateFrom"); }
  if (ISO_DATE.test(query.dateTo || "")) { request.input("dateTo", sql.Date, query.dateTo); conds.push("m.ApplicationDate < DATEADD(day, 1, @dateTo)"); }
  if (includeStatus && MUT_STATUSES.includes(query.status)) {
    request.input("status", sql.NVarChar(20), query.status);
    conds.push("m.Status = @status");
  }
  return conds.length ? "WHERE " + conds.join(" AND ") : "";
}

router.get("/", requirePageRight("crm-mutation", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const SELECT_WITH_BLOCK = `${MUT_SELECT} LEFT JOIN dbo.UnitMaster um ON um.Id = b.UnitId`;
    const sortCol = Object.hasOwn(MUT_SORT, req.query.sortKey) ? MUT_SORT[req.query.sortKey] : MUT_SORT.CreatedAt;
    const dir = req.query.sortDir === "asc" ? "ASC" : "DESC";

    // No page: every matching row, sorted (the Excel export, and callers that read the whole list).
    if (req.query.page === undefined) {
      const r0 = pool.request();
      const where = buildMutWhere(r0, req.query, true, req.projectScope);
      const result = await r0.query(`${SELECT_WITH_BLOCK} ${where} ORDER BY ${sortCol} ${dir}, m.Id DESC`);
      return res.json(result.recordset);
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 25));

    const countReq = pool.request();
    const countWhere = buildMutWhere(countReq, req.query, false, req.projectScope);
    const countRes = await countReq.query(
      `SELECT m.Status, COUNT(*) AS C, ISNULL(SUM(m.MutationFee), 0) AS Fee FROM dbo.CrmMutation m
       JOIN dbo.CrmBooking b ON b.Id = m.BookingId
       JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
       LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
       ${countWhere} GROUP BY m.Status`
    );
    const counts = { All: 0 };
    const fees = { All: sumMoney(countRes.recordset, (row) => row.Fee) };
    for (const row of countRes.recordset) { counts[row.Status] = row.C; counts.All += row.C; fees[row.Status] = Number(row.Fee); }
    const total = MUT_STATUSES.includes(req.query.status) ? (counts[req.query.status] || 0) : counts.All;
    const feeTotal = MUT_STATUSES.includes(req.query.status) ? (fees[req.query.status] || 0) : fees.All;

    const pageReq = pool.request();
    const pageWhere = buildMutWhere(pageReq, req.query, true, req.projectScope);
    pageReq.input("offset", sql.Int, (page - 1) * pageSize);
    pageReq.input("pageSize", sql.Int, pageSize);
    const rowsRes = await pageReq.query(
      `${SELECT_WITH_BLOCK} ${pageWhere} ORDER BY ${sortCol} ${dir}, m.Id DESC OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`
    );
    // statusCounts (no All) for the sheet page's tabs; counts kept for other callers.
    const { All: _all, ...statusCounts } = counts;
    res.json({ rows: rowsRes.recordset, total, counts, statusCounts, page, pageSize, summary: { feeTotal } });

  } catch (e) {
    console.error("[crm-mutation] GET error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

router.get("/booking/:bookingId", requirePageRight("crm-mutation", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const bookingId = parseId(req.params.bookingId);
    if (bookingId === null) return res.status(400).json({ error: "Invalid bookingId" });
    const result = await pool.request().input("bid", sql.Int, bookingId)
      .query(`${MUT_SELECT} WHERE m.BookingId = @bid`);
    res.json(result.recordset[0] || null);
  } catch (e) {
    console.error("[crm-mutation] GET /booking/:id error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /eligible-bookings — bookings whose Sale Deed Registry is Completed
// and don't have a Mutation tracker yet.
router.get("/eligible-bookings", requirePageRight("crm-mutation", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const scope = req.projectScope ? require("../services/projectScope").projectPredicate(req.projectScope, "b.ProjectId") : "";
    const result = await pool.request().query(`
      SELECT b.Id, b.BookingNo, COALESCE(bn.UnitNo, b.UnitNo) AS UnitNo, a.ApplicantName,
             reg.RegNo, sd.DeedNo
      FROM dbo.CrmBooking b
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.vw_CrmBookingDisplay bn ON bn.BookingId = b.Id
      JOIN dbo.CrmRegistry reg ON reg.BookingId = b.Id AND reg.Status = 'Completed'
      LEFT JOIN dbo.CrmSalesDeed sd ON sd.BookingId = b.Id AND ISNULL(sd.Status, '') <> 'Cancelled'
      WHERE b.Status <> 'Cancelled'
        ${scope}
        -- Only bookings POST / accepts (getProjectSaleGate.requiresMutation).
        AND ISNULL(b.IsParkingOnly, 0) = 0
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmMutation WHERE BookingId = b.Id)
      ORDER BY b.CreatedAt DESC
    `);
    res.json(result.recordset);
  } catch (e) {
    console.error("[crm-mutation] eligible-bookings error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /:id — full detail: the tracker row, its documents and its history.
router.get("/:id", requirePageRight("crm-mutation", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const [mutRes, docRes, logRes] = await Promise.all([
      pool.request().input('id', sql.Int, id).query(`${MUT_SELECT} WHERE m.Id = @id`),
      pool.request().input('id', sql.Int, id).query(`
        SELECT x.Id, x.DocumentType, x.Label, x.IsMandatory, x.Status, x.FileName, x.MimeType, x.FileSize,
               x.UploadedAt, x.UploadedByType, x.Remarks, x.CreatedAt,
               CASE WHEN x.Status IN ('Verified', 'Rejected') THEN rv.name END AS ReviewedByName,
               CASE WHEN x.Status IN ('Verified', 'Rejected') THEN x.UpdatedAt END AS ReviewedAt,
               CASE WHEN x.FileBase64 IS NOT NULL THEN 1 ELSE 0 END AS HasFile
        FROM dbo.CrmMutationDocument x LEFT JOIN dbo.Users rv ON rv.id = x.UpdatedBy
        WHERE x.MutationId = @id ORDER BY x.CreatedAt
      `),
      pool.request().input('id', sql.Int, id).query(`
        SELECT l.*, u.name AS ActorName
        FROM dbo.CrmMutationLog l
        LEFT JOIN dbo.Users u ON u.id = l.ActorId
        WHERE l.MutationId = @id ORDER BY l.CreatedAt DESC
      `),
    ]);
    if (!mutRes.recordset[0]) return res.status(404).json({ error: "Mutation not found" });
    res.json({ mutation: mutRes.recordset[0], documents: docRes.recordset, history: logRes.recordset });
  } catch (e) {
    console.error("[crm-mutation] GET /:id error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST / — start mutation tracking. Gate: Sale Deed Registry must be Completed.
router.post("/", requirePageRight("crm-mutation", "create"), validateBody(crmMutationCreateSchema), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body;
    if (!b.BookingId) return res.status(400).json({ error: "BookingId is required" });
    const bookingId = parseInt(b.BookingId, 10);
    if (!(await assertBookingAllowed(req, res, bookingId))) return;

    const projectId = await assertBookingProjectScope(req, res, bookingId);
    if (projectId === false) return;

    const activeErr = await requireActiveBooking(pool, bookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    const legalTrack = await getProjectSaleGate(pool, bookingId);
    if (!legalTrack.requiresMutation) {
      return res.status(400).json({ error: "Mutation is not applicable to this legal track" });
    }

    const reg = await pool.request().input("bid", sql.Int, bookingId)
      .query("SELECT TOP 1 Id, Status, RegistrationNo, SubRegistrarOffice FROM dbo.CrmRegistry WHERE BookingId = @bid ORDER BY CASE WHEN Status = 'Cancelled' THEN 1 ELSE 0 END, Id DESC");
    if (!reg.recordset.length || reg.recordset[0].Status !== "Completed") {
      return res.status(400).json({ error: "Mutation requires the Sale Deed Registry to be Completed — the deed must be officially registered at the Sub-Registrar Office before mutation can be applied" });
    }
    const registryId = reg.recordset[0].Id;

    // The registered deed's own scanned copy already lives on the Registry
    // tracker (its ExecutedDeed document, itself synced from the Sale
    // Deed) — pull it across the same way Registry pulls from Sale Deed,
    // instead of asking staff to attach the same file a third time.
    const src = await pool.request().input("rid", sql.Int, registryId).query(`
      SELECT TOP 1 FileName, MimeType, FileSize, FileBase64
      FROM dbo.CrmRegistryDocument
      WHERE RegistryId = @rid AND DocumentType = 'ExecutedDeed' AND Status = 'Verified' AND FileBase64 IS NOT NULL
      ORDER BY UpdatedAt DESC
    `);
    const syncedDeedCopy = src.recordset[0] || null;

    const mutNo = await getNextDocNumber(pool, "MUT", "MUT");
    // The mutation and its mandatory-document checklist are saved together —
    // one mutation per booking and no cancel, so a half-saved one (no
    // checklist) would have stuck on the booking for good.
    const tx = pool.transaction();
    await tx.begin();
    let mutationId;
    try {
    const result = await tx.request()
      .input("no",   sql.NVarChar(30),  mutNo)
      .input("bid",  sql.Int,           bookingId)
      .input("ano",  sql.NVarChar(100), b.ApplicationNo   || null)
      .input("ad",   sql.Date,          b.ApplicationDate || null)
      .input("auth", sql.NVarChar(200), b.Authority       || null)
      .input("okhata", sql.NVarChar(100), b.OldKhataNo || null)
      .input("fee",  sql.Decimal(18,2), b.MutationFee != null && b.MutationFee !== "" ? parseFloat(b.MutationFee) : null)
      .input("rem",  sql.NVarChar(sql.MAX), b.Remarks     || null)
      .input("cb",   sql.Int,           actorId(req))
      .query(`
        INSERT INTO dbo.CrmMutation (MutationNo, BookingId, Status, ApplicationNo, ApplicationDate, Authority, OldKhataNo, MutationFee, Remarks, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@no, @bid, 'Applied', @ano, @ad, @auth, @okhata, @fee, @rem, @cb, SYSDATETIME())
      `);
    mutationId = result.recordset[0].Id;

    for (const doc of MANDATORY_DOC_TEMPLATE) {
      const synced = doc.type === 'RegisteredDeedCopy' ? syncedDeedCopy : null;
      await tx.request()
        .input('mid', sql.Int, mutationId)
        .input('dt', sql.NVarChar(50), doc.type)
        .input('lbl', sql.NVarChar(255), doc.label)
        .input('cb', sql.Int, actorId(req))
        .input('st', sql.NVarChar(30), synced ? 'Verified' : 'Requested')
        .input('fn', sql.NVarChar(255), synced?.FileName || null)
        .input('mt', sql.NVarChar(100), synced?.MimeType || null)
        .input('fs', sql.Int, synced?.FileSize || null)
        .input('b64', sql.NVarChar(sql.MAX), synced?.FileBase64 || null)
        .input('rem', sql.NVarChar(sql.MAX), synced ? "Synced automatically from the Registry's verified deed copy." : null)
        .query(`
          INSERT INTO dbo.CrmMutationDocument
            (MutationId, DocumentType, Label, IsMandatory, Status, FileName, MimeType, FileSize, FileBase64,
             UploadedByType, UploadedAt, RequestedBy, RequestedAt, Remarks, CreatedBy, CreatedAt)
          VALUES (@mid, @dt, @lbl, 1, @st, @fn, @mt, @fs, @b64,
             CASE WHEN @b64 IS NOT NULL THEN 'System' ELSE NULL END, CASE WHEN @b64 IS NOT NULL THEN SYSDATETIME() ELSE NULL END,
             @cb, SYSDATETIME(), @rem, @cb, SYSDATETIME())
        `);
    }

    await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back */ }
      throw txErr;
    }

    await logMutationHistory(mutationId, 'Applied', syncedDeedCopy ? 'Registered deed copy synced automatically from Registry.' : null, actorId(req));

    res.status(201).json({ success: true, id: mutationId, MutationNo: mutNo });
  } catch (e) {
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique"))
      return res.status(409).json({ error: "Mutation tracking already started for this booking" });
    console.error("[crm-mutation] POST error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /:id — update editable metadata fields only. Status is never accepted here;
// use PUT /:id/approve, /:id/query, or /:id/resubmit for status transitions.
router.put("/:id", requirePageRight("crm-mutation", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body;

    const cur = await pool.request().input("id", sql.Int, id).query("SELECT BookingId, Status FROM dbo.CrmMutation WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Mutation record not found" });

    if (b.Status) return res.status(400).json({ error: "Use /approve, /query or /resubmit to change status" });

    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    await pool.request()
      .input("id",   sql.Int, id)
      .input("ano",  sql.NVarChar(100), b.ApplicationNo   || null)
      .input("ad",   sql.Date,          b.ApplicationDate || null)
      .input("apno", sql.NVarChar(100), b.ApprovedNo      || null)
      .input("apd",  sql.Date,          b.ApprovedDate    || null)
      .input("auth", sql.NVarChar(200), b.Authority       || null)
      .input("okhata", sql.NVarChar(100), b.OldKhataNo || null)
      .input("nkhata", sql.NVarChar(100), b.NewKhataNo || null)
      .input("fee",  sql.Decimal(18,2), b.MutationFee != null && b.MutationFee !== "" ? parseFloat(b.MutationFee) : null)
      .input("rem",  sql.NVarChar(sql.MAX), b.Remarks     || null)
      .input("ub",   sql.Int,           actorId(req))
      .query(`
        UPDATE dbo.CrmMutation SET
          ApplicationNo   = ISNULL(@ano,  ApplicationNo),
          ApplicationDate = ISNULL(@ad,   ApplicationDate),
          ApprovedNo      = ISNULL(@apno, ApprovedNo),
          ApprovedDate    = ISNULL(@apd,  ApprovedDate),
          Authority       = ISNULL(@auth, Authority),
          OldKhataNo      = ISNULL(@okhata, OldKhataNo),
          NewKhataNo      = ISNULL(@nkhata, NewKhataNo),
          MutationFee     = ISNULL(@fee, MutationFee),
          Remarks         = ISNULL(@rem,  Remarks),
          UpdatedBy       = @ub,
          UpdatedAt       = SYSDATETIME()
        WHERE Id = @id
      `);
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-mutation] PUT error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /:id/query — the municipal authority raised a query/objection on the
// application. Mirrors Sale Deed's Senior-Reject: resets the mandatory
// documents back to Requested so the actual correction is forced, not just
// a status label change, and requires remarks describing what's wrong.
router.put("/:id/query", requirePageRight("crm-mutation", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const remarks = req.body?.Remarks;
    if (!remarks?.trim()) return res.status(400).json({ error: "Remarks describing the query are required" });

    const cur = await pool.request().input("id", sql.Int, id).query("SELECT BookingId, Status FROM dbo.CrmMutation WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Mutation record not found" });
    if (cur.recordset[0].Status !== "Applied") return res.status(400).json({ error: `Cannot raise a query from status ${cur.recordset[0].Status}` });
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    // Multi-table write (Mutation status + bulk document reset + history) —
    // wrapped so a failure partway through can never leave the tracker in
    // QueryRaised with its mandatory documents still sitting Verified.
    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request().input("id", sql.Int, id).input("rem", sql.NVarChar(sql.MAX), remarks.trim()).input("ub", sql.Int, actorId(req)).query(`
        UPDATE dbo.CrmMutation SET Status = 'QueryRaised', QueryRemarks = @rem, QueryRaisedAt = SYSDATETIME(),
          UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);

      // Only reset staff-uploaded documents (not the ones synced automatically
      // from Registry) — a query is about what the applicant/staff submitted,
      // not about the registration itself. NULL Remarks is the NORMAL case for
      // any document nobody has rejected yet — `Remarks NOT LIKE '...'` alone
      // evaluates to NULL (not TRUE) for a NULL Remarks row in SQL Server, so
      // that condition silently excluded exactly the common case from ever
      // being reset, leaving the mandatory document sitting there Verified
      // through an entire query-raised cycle. Confirmed live: a document with
      // no Remarks stayed Verified after a query was raised on it.
      await tx.request().input("id", sql.Int, id).input("ub", sql.Int, actorId(req)).query(`
        UPDATE dbo.CrmMutationDocument SET
          Status = 'Requested', FileBase64 = NULL, FileName = NULL, MimeType = NULL, FileSize = NULL,
          UploadedByType = NULL, UploadedAt = NULL, UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
        WHERE MutationId = @id AND IsMandatory = 1
          AND (Remarks IS NULL OR Remarks NOT LIKE 'Synced automatically%')
      `);

      await logMutationHistory(id, 'QueryRaised', remarks.trim(), actorId(req), 'Staff', tx);
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-mutation] PUT /:id/query error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /:id/resubmit — after a query has been addressed, send it back to
// Applied for the authority to reconsider.
router.put("/:id/resubmit", requirePageRight("crm-mutation", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });

    const cur = await pool.request().input("id", sql.Int, id).query("SELECT BookingId, Status FROM dbo.CrmMutation WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Mutation record not found" });
    if (cur.recordset[0].Status !== "QueryRaised") return res.status(400).json({ error: `Cannot resubmit from status ${cur.recordset[0].Status}` });
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });

    const docs = await pool.request().input("id", sql.Int, id).query(`
      SELECT COUNT(*) AS Required, SUM(CASE WHEN Status = 'Verified' THEN 1 ELSE 0 END) AS Verified
      FROM dbo.CrmMutationDocument WHERE MutationId = @id AND IsMandatory = 1
    `);
    const { Required, Verified } = docs.recordset[0];
    if (Number(Required) > 0 && Number(Verified) < Number(Required)) {
      return res.status(400).json({ error: `${Verified || 0}/${Required} mandatory documents verified — fix and verify the documents the query flagged before resubmitting` });
    }

    await pool.request().input("id", sql.Int, id).input("ub", sql.Int, actorId(req)).query(`
      UPDATE dbo.CrmMutation SET Status = 'Applied', UpdatedBy = @ub, UpdatedAt = SYSDATETIME() WHERE Id = @id
    `);
    await logMutationHistory(id, 'Resubmitted', null, actorId(req));
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-mutation] PUT /:id/resubmit error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /:id/approve — advance from Applied → Approved. One-way; cannot be reversed.
router.put("/:id/approve", requirePageRight("crm-mutation", "edit"), validateBody(crmMutationApproveSchema), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const b = req.body;
    if (!b.NewKhataNo?.trim()) return res.status(400).json({ error: "New Khata No. is required" });

    const cur = await pool.request().input("id", sql.Int, id)
      .query("SELECT BookingId, Status, MutationNo FROM dbo.CrmMutation WHERE Id = @id");
    if (!cur.recordset.length) return res.status(404).json({ error: "Mutation record not found" });
    if (cur.recordset[0].Status === "Approved") return res.status(400).json({ error: "Already approved" });
    if (cur.recordset[0].Status !== "Applied") return res.status(400).json({ error: `Cannot approve from status ${cur.recordset[0].Status} — resolve the open query first` });

    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    if (!(await canPerformCrmGatedAction("crm-mutation-approve", actorId(req), req.user?.role)))
      return res.status(403).json({ error: "You are not authorised to approve a mutation — requires Legal Head or CRM Administrator" });

    const docs = await pool.request().input("id", sql.Int, id).query(`
      SELECT COUNT(*) AS Required, SUM(CASE WHEN Status = 'Verified' THEN 1 ELSE 0 END) AS Verified
      FROM dbo.CrmMutationDocument WHERE MutationId = @id AND IsMandatory = 1
    `);
    const { Required, Verified } = docs.recordset[0];
    if (Number(Required) > 0 && Number(Verified) < Number(Required)) {
      return res.status(400).json({ error: `${Verified || 0}/${Required} mandatory documents verified — all must be verified before approval` });
    }

    // Terminal, one-way transition (Applied -> Approved cannot be reversed) —
    // wrapped so a failure between the status flip, the audit row, and the
    // history entry can never leave the mutation Approved with no trail of it.
    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request()
        .input("id",   sql.Int, id)
        .input("apno", sql.NVarChar(100), b.ApprovedNo   || null)
        .input("apd",  sql.Date,          b.ApprovedDate || null)
        .input("nkhata", sql.NVarChar(100), b.NewKhataNo.trim())
        .input("rem",  sql.NVarChar(sql.MAX), b.Remarks  || null)
        .input("ub",   sql.Int,           actorId(req))
        .query(`
          UPDATE dbo.CrmMutation SET
            Status       = 'Approved',
            ApprovedNo   = ISNULL(@apno, ApprovedNo),
            ApprovedDate = ISNULL(@apd,  CONVERT(DATE, SYSDATETIME())),
            NewKhataNo   = @nkhata,
            Remarks      = ISNULL(@rem,  Remarks),
            UpdatedBy    = @ub,
            UpdatedAt    = SYSDATETIME()
          WHERE Id = @id
        `);

      await logCrmAudit(tx, "Mutation", id, actorId(req), [
        { field: "Status", oldVal: cur.recordset[0].Status, newVal: "Approved" },
      ]);
      await logMutationHistory(id, 'Approved', `New Khata No. ${b.NewKhataNo.trim()}`, actorId(req), 'Staff', tx);
      await tx.commit();
    } catch (txErr) {
      try { await tx.rollback(); } catch (_) { /* already rolled back or connection lost */ }
      throw txErr;
    }

    res.json({ success: true });
  } catch (e) {
    console.error("[crm-mutation] PUT /:id/approve error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST /:id/documents/upload
router.post("/:id/documents/upload", requirePageRight("crm-mutation", "edit"), upload.array('files'), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const { DocumentType = 'Other', Label, IsMandatory = 0, Remarks } = req.body;

    const mut = await pool.request().input("id", sql.Int, id).query("SELECT Status FROM dbo.CrmMutation WHERE Id = @id");
    if (!mut.recordset.length) return res.status(404).json({ error: "Mutation not found" });
    if (mut.recordset[0].Status === "Approved") return res.status(400).json({ error: "Cannot modify documents for an approved mutation" });

    // Validate every file's actual bytes before writing any of them — a
    // signature failure on a later file must not leave earlier ones already
    // committed while the request as a whole reports an error.
    for (const file of req.files || []) {
      const sigErr = verifyFileMatchesDeclaredType(file);
      if (sigErr) return res.status(400).json({ error: `${file.originalname}: ${sigErr}` });
    }

    for (const file of req.files || []) {
      const b64 = file.buffer.toString('base64');
      const reqCheck = await pool.request()
        .input("mid", sql.Int, id)
        .input("dt", sql.NVarChar(50), DocumentType)
        .query("SELECT TOP 1 Id FROM dbo.CrmMutationDocument WHERE MutationId = @mid AND DocumentType = @dt AND Status IN ('Requested', 'Rejected') AND IsMandatory = 1 ORDER BY CreatedAt ASC");

      if (reqCheck.recordset.length > 0) {
        await pool.request()
          .input("docid", sql.Int, reqCheck.recordset[0].Id)
          .input("b64", sql.NVarChar(sql.MAX), b64)
          .input("fn", sql.NVarChar(255), file.originalname)
          .input("mt", sql.NVarChar(100), file.mimetype)
          .input("fs", sql.Int, file.size)
          .input("rem", sql.NVarChar(sql.MAX), Remarks || null)
          .input("ub", sql.Int, actorId(req))
          .query(`
            UPDATE dbo.CrmMutationDocument SET
              FileBase64 = @b64, FileName = @fn, MimeType = @mt, FileSize = @fs,
              Status = 'Uploaded', UploadedByType = 'Staff', UploadedAt = SYSDATETIME(),
              Remarks = ISNULL(@rem, Remarks), UpdatedBy = @ub, UpdatedAt = SYSDATETIME()
            WHERE Id = @docid
          `);
      } else {
        await pool.request()
          .input("mid", sql.Int, id)
          .input("dt", sql.NVarChar(50), DocumentType)
          .input("lbl", sql.NVarChar(255), Label || file.originalname)
          .input("ism", sql.Bit, parseInt(IsMandatory, 10) || 0)
          .input("fn", sql.NVarChar(255), file.originalname)
          .input("mt", sql.NVarChar(100), file.mimetype)
          .input("fs", sql.Int, file.size)
          .input("b64", sql.NVarChar(sql.MAX), b64)
          .input("rem", sql.NVarChar(sql.MAX), Remarks || null)
          .input("cb", sql.Int, actorId(req))
          .query(`
            INSERT INTO dbo.CrmMutationDocument
              (MutationId, DocumentType, Label, IsMandatory, Status, FileName, MimeType, FileSize, FileBase64,
               UploadedByType, UploadedAt, Remarks, CreatedBy, CreatedAt)
            VALUES (@mid, @dt, @lbl, @ism, 'Uploaded', @fn, @mt, @fs, @b64,
               'Staff', SYSDATETIME(), @rem, @cb, SYSDATETIME())
          `);
      }
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-mutation] documents/upload error:", e.message);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// POST /:id/documents/request
router.post("/:id/documents/request", requirePageRight("crm-mutation", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const { DocumentType, Label, IsMandatory = true } = req.body;
    if (!DocumentType?.trim()) return res.status(400).json({ error: "DocumentType is required" });

    const mut = await pool.request().input("id", sql.Int, id).query("SELECT Status FROM dbo.CrmMutation WHERE Id = @id");
    if (!mut.recordset.length) return res.status(404).json({ error: "Mutation not found" });
    if (mut.recordset[0].Status === "Approved") return res.status(400).json({ error: "Cannot request documents for an approved mutation" });

    const dup = await pool.request().input("mid", sql.Int, id).input("dt", sql.NVarChar(50), DocumentType.trim())
      .query("SELECT TOP 1 Id FROM dbo.CrmMutationDocument WHERE MutationId = @mid AND DocumentType = @dt AND Status IN ('Requested', 'Uploaded')");
    if (dup.recordset.length) return res.status(409).json({ error: `A ${DocumentType} request is already open` });

    await pool.request()
      .input('mid', sql.Int, id)
      .input('dt', sql.NVarChar(50), DocumentType.trim())
      .input('lbl', sql.NVarChar(255), Label?.trim() || DocumentType.trim())
      .input('ism', sql.Bit, IsMandatory ? 1 : 0)
      .input('cb', sql.Int, actorId(req))
      .query(`
        INSERT INTO dbo.CrmMutationDocument (MutationId, DocumentType, Label, IsMandatory, Status, RequestedBy, RequestedAt, CreatedBy, CreatedAt)
        VALUES (@mid, @dt, @lbl, @ism, 'Requested', @cb, SYSDATETIME(), @cb, SYSDATETIME())
      `);
    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// PUT /:id/documents/:docId — review a document (Verify/Reject).
router.put("/:id/documents/:docId", requirePageRight("crm-mutation", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const docId = parseId(req.params.docId);
    if (docId === null) return res.status(400).json({ error: "Invalid docId" });
    const { Status, Remarks } = req.body;

    if (Status !== undefined && !["Verified", "Rejected"].includes(Status)) {
      return res.status(400).json({ error: "Status must be Verified or Rejected" });
    }
    if (Status === "Rejected" && !Remarks?.trim()) {
      return res.status(400).json({ error: "Remarks are required when rejecting a document" });
    }

    // Every other mutating endpoint in this file gates on the booking still
    // being active and (once Approved) locks further changes — this one was
    // missing both, so a document could be silently re-verified/rejected on
    // a cancelled booking or an already-Approved mutation with no audit trail.
    const cur = await pool.request().input("id", sql.Int, id).input("docid", sql.Int, docId)
      .query("SELECT m.BookingId, m.Status FROM dbo.CrmMutation m JOIN dbo.CrmMutationDocument d ON d.MutationId = m.Id WHERE m.Id = @id AND d.Id = @docid");
    if (!cur.recordset.length) return res.status(404).json({ error: "Mutation document not found" });
    if (cur.recordset[0].Status === "Approved") {
      return res.status(400).json({ error: "Cannot change a document once the mutation is Approved" });
    }
    const activeErr = await requireActiveBooking(pool, cur.recordset[0].BookingId);
    if (activeErr) return res.status(400).json({ error: activeErr });
    if (Status === "Verified") {
      // Same rule as Sale Deed / Registry documents: nothing is verified without a file.
      const f = await pool.request().input("docid", sql.Int, docId).query("SELECT FileBase64 FROM dbo.CrmMutationDocument WHERE Id = @docid");
      if (!f.recordset[0]?.FileBase64) return res.status(400).json({ error: "Upload the file before verifying this document." });
    }

    await pool.request()
      .input("docid", sql.Int, docId)
      .input("st", sql.NVarChar(30), Status)
      .input("rem", sql.NVarChar(sql.MAX), Remarks)
      .input("ub", sql.Int, actorId(req))
      .query(`
        UPDATE dbo.CrmMutationDocument SET Status = ISNULL(@st, Status), Remarks = ISNULL(@rem, Remarks), UpdatedBy = @ub, UpdatedAt = SYSDATETIME() WHERE Id = @docid
      `);
    if (Status) {
      await logMutationHistory(id, Status === "Verified" ? "DocumentVerified" : "DocumentRejected", Remarks || null, actorId(req));
    }
    res.json({ success: true });
  } catch (e) {
    console.error("[unexpected error]", e);
    res.status(500).json({ error: "An internal error occurred. Please try again later." });
  }
});

// GET /documents/file/:docId
// Route-audit finding: had no permission gate beyond the blanket
// router.use(authMiddleware) — any authenticated user, any role, could
// iterate docId and download any Mutation document. Now requires the same
// "view" right every other GET route in this file already does.
router.get("/documents/file/:docId", requirePageRight("crm-mutation", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const doc = await pool.request().input("docid", sql.Int, parseInt(req.params.docId, 10)).query(`
      SELECT FileName, MimeType, FileBase64 FROM dbo.CrmMutationDocument WHERE Id = @docid
    `);
    if (!doc.recordset.length || !doc.recordset[0].FileBase64) return res.status(404).send("File not found");
    const row = doc.recordset[0];
    const buffer = Buffer.from(row.FileBase64, 'base64');
    res.setHeader('Content-Type', row.MimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${row.FileName || 'document'}"`);
    res.send(buffer);
  } catch (e) {
    res.status(500).send(e.message);
  }
});

module.exports = router;
