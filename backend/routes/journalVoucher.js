const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authenticateToken = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { bumpCacheVersion } = require("../redis");
const {
  resolveDocTypeId,
  lockNextDocNumber,
  backPatchRecordId,
} = require("../utils/docNumberLock");
const { transition, guardEdit, guardEditAnyStage, restartApprovalCycle, getRecordStatus } = require("../services/approvalService");
const { resolveAllowPostApproval } = require("../middleware/permissions");
const { postJournalVoucherApproval, hasPosting, reversePostingBySource } = require("../services/generalLedger");
const { projectPredicate, projectParamGuard, assertProjectRawAllowed } = require("../services/projectScope");
const { snapshotRow, recordAmendment } = require("../services/amendmentLog");
const { ledgerOptionGroup } = require("../utils/ledgerOptionGroup");
const { validateSettlementMode, normalizeSettlementMode, assertChequeLeafFree } = require("../utils/settlementMode");
const { assertProjectVisibleToCompany } = require("../services/projectVisibility");

function requireUser(req, res) {
  const email = req.user?.email || req.user?.name;
  if (!email) {
    res.status(401).json({ error: "User context missing" });
    return null;
  }
  return email;
}

/** Validate a JV lines payload: at least 2 lines, each with a positive
 * debit XOR credit and a valid LHeadId, and total debit === total credit
 * (to the cent) — mirrors the balance check in generalLedger.js's
 * postVoucher(), enforced here too so a bad JV never reaches the DB. */
function validateLines(lines) {
  if (!Array.isArray(lines) || lines.length < 2) {
    return "At least 2 lines are required for a Journal Voucher.";
  }
  let totalDebit = 0;
  let totalCredit = 0;
  for (const line of lines) {
    if (!line.LHeadId) return "Every line requires an LHeadId.";
    const debit = Number(line.DebitAmount) || 0;
    const credit = Number(line.CreditAmount) || 0;
    if ((debit > 0 && credit > 0) || (debit <= 0 && credit <= 0)) {
      return "Every line must have either a positive DebitAmount or a positive CreditAmount, not both or neither.";
    }
    totalDebit += debit;
    totalCredit += credit;
  }
  totalDebit = Math.round(totalDebit * 100) / 100;
  totalCredit = Math.round(totalCredit * 100) / 100;
  if (Math.abs(totalDebit - totalCredit) > 0.01) {
    return `Voucher does not balance: total debit ${totalDebit} !== total credit ${totalCredit}.`;
  }
  return null;
}

/** Drawings/remuneration must be booked against the specific partner's own
 * Current Account (Partner Master, "(For Withdrawings)"), never a generic
 * hand-made "Partners Drawings" head — that head has no partner attached, so
 * the Balance Sheet can't tell whose drawings they are (it showed up as an
 * unexplained "Partners Drawings" pseudo-partner). Blocks any line on a
 * non-partner head whose name or group is a drawings account. */
// The same test decides both: the save check below, and which heads GET /ledger-options shows as not selectable.
// Expects AccountHeadMaster as ahm and AccountGroup as ag (LEFT JOIN on ag.AGId = ahm.LBelongsTo).
const GENERIC_DRAWINGS_SQL = "(ISNULL(ahm.LHeadType, '') <> 'P' AND (ahm.LHeadName LIKE '%drawing%' OR ag.Name LIKE '%drawing%'))";
const GENERIC_DRAWINGS_REASON = "No partner attached — use the partner's own \"(For Withdrawings)\" account";

async function assertNoGenericDrawingsHead(pool, lines) {
  const ids = [...new Set(lines.map((l) => parseInt(l.LHeadId, 10)).filter(Number.isFinite))];
  if (!ids.length) return null;
  const r = await pool.request().query(`
    SELECT ahm.LHeadId AS id, ISNULL(ahm.DisplayName, ahm.LHeadName) AS name
    FROM dbo.AccountHeadMaster ahm
    LEFT JOIN dbo.AccountGroup ag ON ag.AGId = ahm.LBelongsTo
    WHERE ahm.LHeadId IN (${ids.join(",")}) AND ${GENERIC_DRAWINGS_SQL}
  `);
  if (!r.recordset.length) return null;
  const bad = r.recordset[0];
  // Name the line, so on a long voucher the person can see which one to change.
  const lineNo = lines.findIndex((l) => parseInt(l.LHeadId, 10) === bad.id) + 1;
  return `Line ${lineNo}: "${bad.name}" is a generic drawings account with no partner attached. Post drawings/remuneration to the partner's own Current Account ("… (For Withdrawings)") instead, so it shows against the right partner.`;
}

// ── GET / — list, with filters ──────────────────────────────────────────────
// Any :id route — refuse a voucher whose project is outside the user's scope.
router.param("id", projectParamGuard("SELECT ProjectId FROM dbo.JournalVoucher WHERE JVID = @id"));

router.get("/", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const { status, companyId, projectId, dateFrom, dateTo } = req.query;
    const request = pool.request();
    const conditions = [];
    if (req.projectScope) conditions.push(projectPredicate(req.projectScope, "jv.ProjectId", "").trim());

    // companyId is optional — the list page shows every company's vouchers
    // by default (no company filter in its UI); only scope when given.
    if (companyId) {
      conditions.push("jv.CompanyId = @companyId");
      request.input("companyId", sql.Int, parseInt(companyId, 10));
    }

    if (status) {
      conditions.push("jv.Status = @status");
      request.input("status", sql.NVarChar(20), status);
    }
    if (projectId) {
      conditions.push("jv.ProjectId = @projectId");
      request.input("projectId", sql.Int, parseInt(projectId, 10));
    }
    if (dateFrom) {
      conditions.push("jv.JVDate >= @dateFrom");
      request.input("dateFrom", sql.Date, dateFrom);
    }
    if (dateTo) {
      conditions.push("jv.JVDate <= @dateTo");
      request.input("dateTo", sql.Date, dateTo);
    }

    // Search (the list page's box): number, narration, status, company, project, who made it, account names, amount.
    const q = String(req.query.search || "").trim();
    if (q) {
      // LIKE wildcards typed in the box are matched literally.
      request.input("q", sql.NVarChar(200), `%${q.replace(/[[%_]/g, (ch) => `[${ch}]`)}%`);
      const digits = q.replace(/[,\s₹]/g, "");
      const amount = /^\d+(\.\d+)?$/.test(digits);
      if (amount) request.input("qAmt", sql.NVarChar(60), `%${digits}%`);
      conditions.push(`(jv.JVNo LIKE @q OR jv.Narration LIKE @q OR jv.Status LIKE @q OR co.name LIKE @q OR pr.name LIKE @q
        OR jv.CreatedBy LIKE @q
        OR EXISTS (SELECT 1 FROM dbo.JournalVoucherLines l JOIN dbo.AccountHeadMaster ahm ON ahm.LHeadId = l.LHeadId
                    WHERE l.JVID = jv.JVID AND ISNULL(ahm.DisplayName, ahm.LHeadName) LIKE @q)${amount ? `
        OR CAST((SELECT SUM(DebitAmount) FROM dbo.JournalVoucherLines WHERE JVID = jv.JVID) AS NVARCHAR(60)) LIKE @qAmt` : ""})`);
    }

    let query = `
      SELECT jv.JVID, jv.JVNo, jv.JVDate, jv.Narration, jv.CompanyId, jv.ProjectId,
             co.name AS CompanyName, pr.name AS ProjectName,
             jv.Status, jv.CreatedBy, jv.CreatedAt,
             (SELECT SUM(DebitAmount) FROM dbo.JournalVoucherLines WHERE JVID = jv.JVID) AS TotalAmount,
             -- Account heads on the voucher's lines, so the list can be searched by name.
             (SELECT STRING_AGG(ISNULL(ahm.DisplayName, ahm.LHeadName), ', ')
                FROM dbo.JournalVoucherLines l
                JOIN dbo.AccountHeadMaster ahm ON ahm.LHeadId = l.LHeadId
               WHERE l.JVID = jv.JVID) AS AccountNames,
             CASE WHEN EXISTS (
               SELECT 1 FROM dbo.GeneralLedgerEntry gle
               WHERE gle.SourceType = 'JournalVoucher' AND gle.SourceId = jv.JVID AND gle.IsReversed = 0
             ) THEN 1 ELSE 0 END AS PostedToGL
      FROM dbo.JournalVoucher jv
      LEFT JOIN dbo.enterprise co ON co.id = jv.CompanyId
      LEFT JOIN dbo.enterprise pr ON pr.id = jv.ProjectId
    `;
    // ?page= — one page, searched and filtered here, with the total and the status counts. The per-voucher extras
    // (total, account names, posted-to-GL) are worked out only for the rows on that page: the whole-table list did
    // them for every voucher on every load, which is what made the page slow as vouchers piled up.
    if (req.query.page !== undefined) {
      const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
      const pageSize = Math.min(100, Math.max(1, Number.parseInt(req.query.pageSize, 10) || 20));
      request.input("Off", sql.Int, (page - 1) * pageSize).input("Size", sql.Int, pageSize);
      const filterSql = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
      // The tiles count every voucher the person can see, whatever the search or filters.
      const scopeSql = req.projectScope ? `WHERE ${projectPredicate(req.projectScope, "jv.ProjectId", "").trim()}` : "";
      const r = await request.query(`
        WITH pg AS (
          SELECT jv.JVID
          FROM dbo.JournalVoucher jv
          LEFT JOIN dbo.enterprise co ON co.id = jv.CompanyId
          LEFT JOIN dbo.enterprise pr ON pr.id = jv.ProjectId
          ${filterSql}
          ORDER BY jv.JVDate DESC, jv.JVID DESC
          OFFSET @Off ROWS FETCH NEXT @Size ROWS ONLY
        )
        SELECT jv.JVID, jv.JVNo, jv.JVDate, jv.Narration, jv.CompanyId, jv.ProjectId,
               co.name AS CompanyName, pr.name AS ProjectName,
               jv.Status, jv.CreatedBy, jv.CreatedAt,
               (SELECT SUM(DebitAmount) FROM dbo.JournalVoucherLines WHERE JVID = jv.JVID) AS TotalAmount,
               (SELECT STRING_AGG(ISNULL(ahm.DisplayName, ahm.LHeadName), ', ')
                  FROM dbo.JournalVoucherLines l
                  JOIN dbo.AccountHeadMaster ahm ON ahm.LHeadId = l.LHeadId
                 WHERE l.JVID = jv.JVID) AS AccountNames,
               CASE WHEN EXISTS (
                 SELECT 1 FROM dbo.GeneralLedgerEntry gle
                 WHERE gle.SourceType = 'JournalVoucher' AND gle.SourceId = jv.JVID AND gle.IsReversed = 0
               ) THEN 1 ELSE 0 END AS PostedToGL
        FROM pg
        JOIN dbo.JournalVoucher jv ON jv.JVID = pg.JVID
        LEFT JOIN dbo.enterprise co ON co.id = jv.CompanyId
        LEFT JOIN dbo.enterprise pr ON pr.id = jv.ProjectId
        ORDER BY jv.JVDate DESC, jv.JVID DESC;

        SELECT COUNT(*) AS total
        FROM dbo.JournalVoucher jv
        LEFT JOIN dbo.enterprise co ON co.id = jv.CompanyId
        LEFT JOIN dbo.enterprise pr ON pr.id = jv.ProjectId
        ${filterSql};

        SELECT COUNT(*) AS allRows,
               SUM(CASE WHEN jv.Status = 'Approved' THEN 1 ELSE 0 END) AS approved,
               SUM(CASE WHEN jv.Status = 'Pending' THEN 1 ELSE 0 END) AS pending,
               SUM(CASE WHEN jv.Status = 'Draft' THEN 1 ELSE 0 END) AS draft
        FROM dbo.JournalVoucher jv ${scopeSql};
      `);
      const c = r.recordsets[2][0] || {};
      return res.json({
        rows: r.recordsets[0],
        total: r.recordsets[1][0]?.total || 0,
        page,
        pageSize,
        counts: { total: c.allRows || 0, approved: c.approved || 0, pending: c.pending || 0, draft: c.draft || 0 },
      });
    }

    if (conditions.length) query += " WHERE " + conditions.join(" AND ");
    query += " ORDER BY jv.JVDate DESC, jv.JVID DESC";

    const result = await request.query(query);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /ledger-options — every approved account head, any type ─────────────
// A JV corrects account-head mismatches, which can involve Customer,
// Supplier, and Bank heads just as often as pure GL heads — unlike
// /api/general-ledger/options (used by Trial Balance etc.), which is
// intentionally GL-only. Must be registered before "/:id" below, or Express
// would treat "ledger-options" as an id.
router.get("/ledger-options", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    // LHeadType = 'LN' (Loan) heads are excluded — those are exclusively
    // maintained by the loan module's own posting (postVoucher with
    // sourceType LoanPosting/LoanRepayment, see loanSanction.js), which
    // keeps them in lockstep with dbo.LoanSanction's own balance tracking.
    // A manual JV debiting/crediting one directly would desync that
    // tracking from Trial Balance with no way for the loan module to
    // notice or reconcile it.
    //
    // Status = 'Approved' used to be required here, but Status is a
    // three-valued workflow field (Draft/Approved/Active — not a simple
    // Draft/Approved toggle), and 'Active' is the normal steady-state value
    // for most real, everyday heads (every Bank, most Contractors and
    // Suppliers). Requiring literally 'Approved' silently excluded almost
    // everything usable (confirmed on dev: 40 Active + 26 Draft heads vs.
    // only 19 truly Approved) — Customers, Brokers, Contractors, Suppliers,
    // and most GL heads never showed up in this picker at all. Every other
    // consumer of account heads (GET /api/account-head, used by the
    // Invoice/Payment pickers) never filtered by Status in the first
    // place — LHeadStatus (the real active/inactive toggle) is what
    // actually governs usability.
    const result = await pool.request().query(`
      SELECT ahm.LHeadId AS id, ISNULL(ahm.DisplayName, ahm.LHeadName) AS label, ahm.LHeadCode AS code, ahm.LHeadType AS type,
        ahm.LHeadCategory AS category,
        -- Bank heads only — lets the frontend show "...1234" alongside the
        -- bank name so picking between two accounts at the same bank
        -- doesn't require opening Bank Master to tell them apart.
        CASE WHEN ahm.LHeadType = 'B' THEN RIGHT(ahm.LAccountNo, 4) ELSE NULL END AS accountNoLast4,
        -- A generic drawings head is refused on save (assertNoGenericDrawingsHead): the picker shows it greyed out
        -- with this reason instead of letting someone choose it and only find out when saving.
        CASE WHEN ${GENERIC_DRAWINGS_SQL} THEN 1 ELSE 0 END AS genericDrawings
      FROM dbo.AccountHeadMaster ahm
      LEFT JOIN dbo.AccountGroup ag ON ag.AGId = ahm.LBelongsTo
      WHERE ISNULL(ahm.LHeadStatus, 1) = 1 AND ahm.LHeadType <> 'LN'
      ORDER BY ahm.LHeadType, ahm.LHeadName
    `);
    // "group" is what the picker groups/labels by — see ledgerOptionGroup for
    // why LHeadType alone would mislabel Landlords, Cash and project ledgers.
    res.json(
      result.recordset.map(({ category, genericDrawings, ...row }) => ({
        ...row,
        group: ledgerOptionGroup(row.type, category, row.code),
        blockedReason: genericDrawings ? GENERIC_DRAWINGS_REASON : null,
      })),
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /payable-lines — JV credit legs still owed, for the Payment page ────
// A Journal Voucher can record a liability (e.g. DR Expense / CR Party)
// with no cash movement — once Approved it already posts straight to
// dbo.GeneralLedgerEntry (postJournalVoucherApproval). Settling that
// liability is a separate later payment (DR the same head, CR bank), picked
// from this list on the Payment page's "Journal Vouchers" tab. Only a JV's
// CREDIT lines are ever "payable" (a debit line is where the JV recorded an
// increase, not something you owe); only lines still carrying an unpaid
// balance (CreditAmount minus whatever's already linked via
// NewPayment.JVLineId) are returned. Registered before "/:id" for the same
// reason as /ledger-options above.
router.get("/payable-lines", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const { companyId, projectId } = req.query;
    const request = pool.request();
    const conditions = [];
    if (req.projectScope) conditions.push(projectPredicate(req.projectScope, "jv.ProjectId", "").trim());
    if (companyId) {
      conditions.push("jv.CompanyId = @companyId");
      request.input("companyId", sql.Int, parseInt(companyId, 10));
    }
    if (projectId) {
      conditions.push("jv.ProjectId = @projectId");
      request.input("projectId", sql.Int, parseInt(projectId, 10));
    }

    let query = `
      SELECT jvl.LineID, jvl.JVID, jv.JVNo, jv.JVDate, jv.Narration,
             jv.CompanyId, jv.ProjectId, co.name AS CompanyName, pr.name AS ProjectName,
             jvl.LHeadId, ISNULL(ahm.DisplayName, ahm.LHeadName) AS LHeadName, ahm.LHeadType,
             jvl.CreditAmount,
             -- Only Approved payments count as "paid" — same convention
             -- ExpenseBooking's own ETotalPaid/ERemainingAmount uses (a
             -- Pending payment can still be Rejected and never reduces the
             -- real liability until it's actually approved).
             ISNULL((
               SELECT SUM(np.PAmount) FROM dbo.NewPayment np
               WHERE np.JVLineId = jvl.LineID AND np.Status = 'Approved'
             ), 0)
             -- A payment settling several JV lines (migration 620) gives each its own share.
             + ISNULL((
               SELECT SUM(l.Amount) FROM dbo.PaymentJvLineLink l JOIN dbo.NewPayment np ON np.PPaymentID = l.PPaymentID
               WHERE l.JVLineId = jvl.LineID AND np.Status = 'Approved'
             ), 0) AS PaidAmount
      FROM dbo.JournalVoucherLines jvl
      JOIN dbo.JournalVoucher jv ON jv.JVID = jvl.JVID
      JOIN dbo.AccountHeadMaster ahm ON ahm.LHeadId = jvl.LHeadId
      LEFT JOIN dbo.enterprise co ON co.id = jv.CompanyId
      LEFT JOIN dbo.enterprise pr ON pr.id = jv.ProjectId
      WHERE jv.Status = 'Approved'
        AND jvl.CreditAmount > 0
        AND EXISTS (
          SELECT 1 FROM dbo.GeneralLedgerEntry gle
          WHERE gle.SourceType = 'JournalVoucher' AND gle.SourceId = jv.JVID AND gle.IsReversed = 0
        )
    `;
    if (conditions.length) query += " AND " + conditions.join(" AND ");
    query += " ORDER BY jv.JVDate DESC, jv.JVID DESC";

    const result = await request.query(query);
    const lines = result.recordset
      .map((r) => ({
        ...r,
        RemainingAmount: Math.round((Number(r.CreditAmount) - Number(r.PaidAmount)) * 100) / 100,
      }))
      .filter((r) => r.RemainingAmount > 0.01);
    res.json(lines);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /:id — header + lines ───────────────────────────────────────────────
router.get("/:id", authenticateToken, async (req, res) => {
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const header = await pool
      .request()
      .input("id", sql.Int, id).query(`
        SELECT jv.*, co.name AS CompanyName, pr.name AS ProjectName, bk.LHeadName AS BankName,
               COALESCE(cu.name, jv.CreatedBy) AS CreatedByName
        FROM dbo.JournalVoucher jv
        LEFT JOIN dbo.users cu ON cu.email = jv.CreatedBy
        LEFT JOIN dbo.enterprise co ON co.id = jv.CompanyId
        LEFT JOIN dbo.enterprise pr ON pr.id = jv.ProjectId
        LEFT JOIN dbo.AccountHeadMaster bk ON bk.LHeadId = jv.BankId
        WHERE jv.JVID = @id
      `);
    if (!header.recordset.length) return res.status(404).json({ error: "Not found" });

    const lines = await pool
      .request()
      .input("id", sql.Int, id).query(`
        SELECT jvl.LineID, jvl.LHeadId, lh.LHeadName, lh.LHeadType, lh.LHeadCode,
               jvl.DebitAmount, jvl.CreditAmount, jvl.Narration, jvl.SortOrder
        FROM dbo.JournalVoucherLines jvl
        LEFT JOIN dbo.AccountHeadMaster lh ON lh.LHeadId = jvl.LHeadId
        WHERE jvl.JVID = @id
        ORDER BY jvl.SortOrder, jvl.LineID
      `);

    const postedToGL = await hasPosting(pool, "JournalVoucher", id);
    res.json({ ...header.recordset[0], PostedToGL: postedToGL, lines: lines.recordset });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST / — create (Draft, auto-submitted to Pending) ──────────────────────
router.post("/", authenticateToken, requirePageRight("journal-voucher", "create"), async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;

  try {
    const pool = getPool();
    const { JVDate, Narration, CompanyId, ProjectId, lines = [], finYear } = req.body;
    if (!(await assertProjectRawAllowed(req, res, ProjectId))) return;

    if (!JVDate) return res.status(400).json({ error: "JVDate is required." });
    const linesError = validateLines(lines);
    if (linesError) return res.status(400).json({ error: linesError });
    const drawingsError = await assertNoGenericDrawingsHead(pool, lines);
    if (drawingsError) return res.status(400).json({ error: drawingsError });
    const modeError = validateSettlementMode(req.body);
    if (modeError) return res.status(400).json({ error: modeError });
    try {
      await assertProjectVisibleToCompany(pool, ProjectId, CompanyId);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }

    const settle = normalizeSettlementMode(req.body);
    if (settle.ChequeLotId) {
      try {
        settle.ChequeLotNumber = await assertChequeLeafFree(pool, {
          lotId: settle.ChequeLotId,
          chequeNo: settle.ChequeNo,
          bankId: settle.BankId,
        });
      } catch (err) {
        return res.status(err.status || 400).json({ error: err.message });
      }
    }

    const dtId = await resolveDocTypeId(pool, sql, "JV");
    const finalDocNo = await lockNextDocNumber(pool, sql, {
      docTypeId: dtId,
      finYear,
      tableName: "JournalVoucher",
      docNoColumn: "JVNo",
      issuedBy: user,
    });

    // Header + lines must be one atomic unit — matches the transaction
    // pattern established across materialRequests.js/quotations.js this
    // session: a mid-loop failure on the line inserts must not leave a
    // permanently-committed, unbalanced header.
    const tx = pool.transaction();
    await tx.begin();
    let newId;
    try {
      const insertHdr = await tx
        .request()
        .input("JVNo", sql.NVarChar(100), finalDocNo || null)
        .input("JVDate", sql.Date, JVDate)
        .input("Narration", sql.NVarChar(500), Narration || null)
        .input("CompanyId", sql.Int, CompanyId || null)
        .input("ProjectId", sql.Int, ProjectId || null)
        .input("DocTypeId", sql.Int, dtId || null)
        .input("Mode", sql.NVarChar(30), settle.Mode)
        .input("BankId", sql.Int, settle.BankId)
        .input("ChequeLotId", sql.Int, settle.ChequeLotId)
        .input("ChequeLotNumber", sql.NVarChar(50), settle.ChequeLotNumber || null)
        .input("ChequeNo", sql.NVarChar(20), settle.ChequeNo)
        .input("ChequeDate", sql.Date, settle.ChequeDate)
        .input("IsPostDated", sql.Bit, settle.IsPostDated)
        .input("DigitalRefNumber", sql.NVarChar(100), settle.DigitalRefNumber)
        .input("CreatedBy", sql.NVarChar(150), user).query(`
          INSERT INTO dbo.JournalVoucher
            (JVNo, JVDate, Narration, CompanyId, ProjectId, Status, DocTypeId, CreatedBy,
             Mode, BankId, ChequeLotId, ChequeLotNumber, ChequeNo, ChequeDate, IsPostDated, DigitalRefNumber)
          OUTPUT INSERTED.JVID
          VALUES (@JVNo, @JVDate, @Narration, @CompanyId, @ProjectId, 'Draft', @DocTypeId, @CreatedBy,
                  @Mode, @BankId, @ChequeLotId, @ChequeLotNumber, @ChequeNo, @ChequeDate, @IsPostDated, @DigitalRefNumber)
        `);

      newId = insertHdr.recordset[0].JVID;

      let sortOrder = 0;
      for (const line of lines) {
        await tx
          .request()
          .input("JVID", sql.Int, newId)
          .input("LHeadId", sql.Int, parseInt(line.LHeadId, 10))
          .input("DebitAmount", sql.Decimal(18, 2), Number(line.DebitAmount) || 0)
          .input("CreditAmount", sql.Decimal(18, 2), Number(line.CreditAmount) || 0)
          .input("Narration", sql.NVarChar(255), line.Narration || null)
          .input("SortOrder", sql.Int, sortOrder++).query(`
            INSERT INTO dbo.JournalVoucherLines
              (JVID, LHeadId, DebitAmount, CreditAmount, Narration, SortOrder)
            VALUES (@JVID, @LHeadId, @DebitAmount, @CreditAmount, @Narration, @SortOrder)
          `);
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

    if (finalDocNo) {
      await backPatchRecordId(pool, sql, finalDocNo, "JournalVoucher", newId);
    }
    await bumpCacheVersion("journal-voucher");

    // Auto-submit: transition Draft -> Pending immediately, matching
    // grns.js/materialRequests.js's convention — no manual "Submit" step
    // required after creation.
    try {
      await transition("journal-voucher", newId, "Pending", req.user?.email, req.user?.role);
    } catch (submitErr) {
      console.warn("JV auto-submit failed (non-fatal):", submitErr.message);
    }

    res.status(201).json({ JVID: newId, JVNo: finalDocNo, message: "Journal Voucher created" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /:id — edit ─────────────────────────────────────────────────────────
// Draft/Rejected: freely editable. Approved: only with the "post-approval"
// right (guardEdit), and editing one re-opens it — its existing GL posting
// is reversed, the edited numbers save, and it drops back to Pending so it
// goes through approval again (which re-posts the new numbers). This is
// deliberately stricter than a silent in-place correction: numbers that
// already hit the General Ledger don't get overwritten there without a
// fresh approval on the new figures.
router.put("/:id", authenticateToken, requirePageRight("journal-voucher", "edit"), async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;

  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    let wasApproved = false;
    let wasRejected = false;
    let wasPending = false;
    let beforeSnapshot = null;
    try {
      const allowPostApproval = await resolveAllowPostApproval(req, "journal-voucher");
      // Any stage is editable: Draft/Rejected as before, Approved reopens for approval (its GL
      // posting is reversed below), and Pending simply stays Pending.
      const currentStatus = await guardEditAnyStage("journal-voucher", id, { allowPostApproval });
      wasApproved = currentStatus === "Approved";
      wasRejected = currentStatus === "Rejected";
      wasPending = currentStatus === "Pending";
      if (wasApproved) {
        beforeSnapshot = await snapshotRow(pool, "dbo.JournalVoucher", "JVID", id);
      }
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const { JVDate, Narration, CompanyId, ProjectId, lines = [] } = req.body;
    if (!(await assertProjectRawAllowed(req, res, ProjectId))) return;
    if (!JVDate) return res.status(400).json({ error: "JVDate is required." });
    const linesError = validateLines(lines);
    if (linesError) return res.status(400).json({ error: linesError });
    const drawingsError = await assertNoGenericDrawingsHead(pool, lines);
    if (drawingsError) return res.status(400).json({ error: drawingsError });
    const modeError = validateSettlementMode(req.body);
    if (modeError) return res.status(400).json({ error: modeError });
    try {
      await assertProjectVisibleToCompany(pool, ProjectId, CompanyId);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }

    const settle = normalizeSettlementMode(req.body);
    if (settle.ChequeLotId) {
      try {
        settle.ChequeLotNumber = await assertChequeLeafFree(pool, {
          lotId: settle.ChequeLotId,
          chequeNo: settle.ChequeNo,
          bankId: settle.BankId,
          excludeJVId: id,
        });
      } catch (err) {
        return res.status(err.status || 400).json({ error: err.message });
      }
    }

    // Editing rewrites every line (delete-all, re-insert) — a line a
    // Payment already references via NewPayment.JVLineId (FK_NewPayment_
    // JVLineId) would otherwise either orphan that payment or hit a raw FK
    // violation mid-transaction. Only reachable once a JV can be Approved
    // (and therefore payable) and then re-edited, so this guard only needs
    // to apply on that path.
    if (wasApproved) {
      const payCheck = await pool
        .request()
        .input("id", sql.Int, id).query(`
          SELECT (SELECT COUNT(*) FROM dbo.NewPayment np
                  JOIN dbo.JournalVoucherLines jvl ON jvl.LineID = np.JVLineId
                  WHERE jvl.JVID = @id)
               + (SELECT COUNT(*) FROM dbo.PaymentJvLineLink l
                  JOIN dbo.JournalVoucherLines jvl ON jvl.LineID = l.JVLineId
                  WHERE jvl.JVID = @id) AS cnt
        `);
      if (Number(payCheck.recordset[0]?.cnt) > 0) {
        return res.status(409).json({
          error: "This voucher has payments recorded against it. Delete or unlink those payments first, then edit.",
        });
      }
    }

    const tx = pool.transaction();
    await tx.begin();
    try {
      const updateReq = tx
        .request()
        .input("id", sql.Int, id)
        .input("JVDate", sql.Date, JVDate)
        .input("Narration", sql.NVarChar(500), Narration || null)
        .input("CompanyId", sql.Int, CompanyId || null)
        .input("ProjectId", sql.Int, ProjectId || null)
        .input("Mode", sql.NVarChar(30), settle.Mode)
        .input("BankId", sql.Int, settle.BankId)
        .input("ChequeLotId", sql.Int, settle.ChequeLotId)
        .input("ChequeLotNumber", sql.NVarChar(50), settle.ChequeLotNumber || null)
        .input("ChequeNo", sql.NVarChar(20), settle.ChequeNo)
        .input("ChequeDate", sql.Date, settle.ChequeDate)
        .input("IsPostDated", sql.Bit, settle.IsPostDated)
        .input("DigitalRefNumber", sql.NVarChar(100), settle.DigitalRefNumber)
        .input("UpdatedBy", sql.NVarChar(150), user);

      // Only Approved actually needs its Status reset here — Draft/Rejected
      // keep whatever status they already have (matches guardEdit, which
      // only special-cases Approved; Draft/Rejected pass through unchanged).
      const statusSet = wasApproved ? ", Status='Pending'" : "";
      await updateReq.query(`
          UPDATE dbo.JournalVoucher
          SET JVDate=@JVDate, Narration=@Narration, CompanyId=@CompanyId,
              ProjectId=@ProjectId,
              Mode=@Mode, BankId=@BankId, ChequeLotId=@ChequeLotId, ChequeLotNumber=@ChequeLotNumber,
              ChequeNo=@ChequeNo, ChequeDate=@ChequeDate, IsPostDated=@IsPostDated,
              DigitalRefNumber=@DigitalRefNumber,
              UpdatedBy=@UpdatedBy, UpdatedAt=SYSDATETIME()${statusSet}
          WHERE JVID=@id
        `);

      await tx.request().input("id", sql.Int, id).query(
        "DELETE FROM dbo.JournalVoucherLines WHERE JVID=@id",
      );

      let sortOrder = 0;
      for (const line of lines) {
        await tx
          .request()
          .input("JVID", sql.Int, id)
          .input("LHeadId", sql.Int, parseInt(line.LHeadId, 10))
          .input("DebitAmount", sql.Decimal(18, 2), Number(line.DebitAmount) || 0)
          .input("CreditAmount", sql.Decimal(18, 2), Number(line.CreditAmount) || 0)
          .input("Narration", sql.NVarChar(255), line.Narration || null)
          .input("SortOrder", sql.Int, sortOrder++).query(`
            INSERT INTO dbo.JournalVoucherLines
              (JVID, LHeadId, DebitAmount, CreditAmount, Narration, SortOrder)
            VALUES (@JVID, @LHeadId, @DebitAmount, @CreditAmount, @Narration, @SortOrder)
          `);
      }

      // Reverse whatever this voucher already posted to the GL — the old
      // numbers no longer reflect what's on the voucher, and it only
      // re-posts (fresh, via postJournalVoucherApproval's own idempotent
      // hasPosting() check) once it's approved again with the new numbers.
      if (wasApproved) {
        await reversePostingBySource(tx, "JournalVoucher", id);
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

    await bumpCacheVersion("journal-voucher");
    await bumpCacheVersion("general-ledger");

    if (wasApproved && beforeSnapshot) {
      try {
        const afterSnapshot = await snapshotRow(pool, "dbo.JournalVoucher", "JVID", id);
        await recordAmendment({
          refDocType: "journal-voucher",
          refDocId: id,
          refDocNo: afterSnapshot?.JVNo || beforeSnapshot.JVNo,
          projectName: null,
          companyName: null,
          changedBy: req.user?.email || req.user?.name || null,
          before: beforeSnapshot,
          after: afterSnapshot,
        });
      } catch (logErr) {
        console.error("Amendment log error (journal-voucher):", logErr.message);
      }
    }

    // Edited while Pending: it stays Pending, but earlier sign-offs were given to the old
    // numbers — start a fresh approval cycle so the edited voucher is reviewed from level 1.
    if (wasPending) {
      try {
        await restartApprovalCycle("journal-voucher", id, user, req.user?.role, null, null, req.user?.userId ?? req.user?.id ?? null);
      } catch (cycleErr) {
        console.error("[journal-voucher] could not restart approval cycle after pending edit:", cycleErr.message);
      }
    }

    // A corrected, previously-Rejected voucher goes straight back into the
    // approval queue on save — no separate "Submit" click. transition()'s
    // Pending branch writes a fresh Level=0 marker, which restarts approval
    // at level 1 regardless of what was approved before the rejection (see
    // approvalService.js's currentCycleCutoffSql).
    let resubmitted = false;
    if (wasRejected) {
      try {
        await transition("journal-voucher", id, "Pending", user, req.user?.role);
        resubmitted = true;
      } catch (resubmitErr) {
        console.error("[journal-voucher] auto-resubmit after edit failed:", resubmitErr.message);
        return res.status(207).json({
          message: "Journal Voucher updated, but could not be re-submitted for approval — submit it manually.",
          resubmitError: resubmitErr.message,
        });
      }
    }

    res.json({
      message: wasApproved
        ? "Journal Voucher updated — previous GL posting reversed, sent back for approval"
        : wasPending
          ? "Journal Voucher updated — still pending approval (approval restarted from level 1)"
        : resubmitted
          ? "Journal Voucher updated and re-submitted for approval"
          : "Journal Voucher updated",
      reopenedForApproval: wasApproved,
      resubmitted,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /:id ──────────────────────────────────────────────────────────────
// Any status is deletable (Draft/Pending/Rejected freely; Approved reverses
// its GL posting first, same convention as expenseBooking.js's DELETE) —
// blocked only if a Payment is already recorded against one of its lines,
// which would otherwise orphan that payment or hit a raw FK violation.
router.delete("/:id", authenticateToken, requirePageRight("journal-voucher", "delete"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const existing = await pool
      .request()
      .input("id", sql.Int, id)
      .query("SELECT JVID FROM dbo.JournalVoucher WHERE JVID = @id");
    if (!existing.recordset.length) return res.status(404).json({ error: "Not found" });

    const payCheck = await pool
      .request()
      .input("id", sql.Int, id).query(`
        SELECT (SELECT COUNT(*) FROM dbo.NewPayment np
                JOIN dbo.JournalVoucherLines jvl ON jvl.LineID = np.JVLineId
                WHERE jvl.JVID = @id)
             + (SELECT COUNT(*) FROM dbo.PaymentJvLineLink l
                JOIN dbo.JournalVoucherLines jvl ON jvl.LineID = l.JVLineId
                WHERE jvl.JVID = @id) AS cnt
      `);
    if (Number(payCheck.recordset[0]?.cnt) > 0) {
      return res.status(409).json({
        error: "This voucher has payments recorded against it. Delete or unlink those payments first.",
      });
    }

    await reversePostingBySource(pool, "JournalVoucher", id);

    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request().input("id", sql.Int, id).query(
        "DELETE FROM dbo.JournalVoucherLines WHERE JVID=@id",
      );
      await tx.request().input("id", sql.Int, id).query(
        "DELETE FROM dbo.JournalVoucher WHERE JVID=@id",
      );
      await tx.commit();
    } catch (txErr) {
      try {
        await tx.rollback();
      } catch {
        /* best-effort — original error is what propagates */
      }
      throw txErr;
    }

    await bumpCacheVersion("journal-voucher");
    await bumpCacheVersion("general-ledger");
    res.json({ message: "Journal Voucher deleted" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /:id/approve — Pending → Approved (super_admin, OR anyone named as
// an approver on this JV's current level in Approval Setup) ────────────────
// requirePageRight("journal-voucher", "edit") used to gate this route too —
// that 403'd anyone who wasn't a super_admin before the request ever reached
// transition() below, even someone Approval Setup explicitly named as an
// approver (e.g. Prashant) on this record's current level. transition()
// already implements the full, correct authorization (role whitelist,
// approval-inbox edit right, or named workflow approver) — it's the single
// authority for who can approve/reject here, so this route only needs to be
// authenticated, not additionally gated on the ordinary page-edit right.
router.put("/:id/approve", authenticateToken, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;

  try {
    const pool = getPool();
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const current = await pool
      .request()
      .input("id", sql.Int, id)
      .query("SELECT Status FROM dbo.JournalVoucher WHERE JVID = @id");
    if (!current.recordset.length) return res.status(404).json({ error: "Not found" });

    // If already Approved (a prior posting attempt failed after the status
    // transition succeeded), skip transition() -- it would reject re-entering
    // Approved -- and just retry the post. postJournalVoucherApproval() is
    // idempotent via hasPosting(), so retrying is safe.
    const alreadyApproved = current.recordset[0].Status === "Approved";

    let transitionResult = {};
    if (!alreadyApproved) {
      transitionResult = await transition(
        "journal-voucher", id, "Approved", user, req.user?.role, req.body?.note,
        req.user?.userId ?? req.user?.id ?? null,
      );
    }

    if (alreadyApproved) {
      try {
        await postJournalVoucherApproval(pool, id, user);
      } catch (postErr) {
        return res.status(500).json({
          error: `Voucher approved, but GL posting failed: ${postErr.message}. Re-submit approval to retry posting.`,
        });
      }
    }

    await bumpCacheVersion("journal-voucher");
    await bumpCacheVersion("general-ledger");
    res.json({ message: "Journal Voucher approved and posted to GL", ...transitionResult });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// ── PUT /:id/reject — same authorization as /:id/approve above ──────────────
router.put("/:id/reject", authenticateToken, async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;

  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

    const result = await transition("journal-voucher", id, "Rejected", user, req.user?.role, req.body?.note, req.user?.userId ?? req.user?.id ?? null);
    await bumpCacheVersion("journal-voucher");
    res.json({ message: "Journal Voucher rejected", ...result });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

module.exports = router;
