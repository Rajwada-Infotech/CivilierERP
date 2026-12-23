const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);

const { getPool, sql } = require("../db");
const { cache } = require("../middleware/cache");
const { usersHaveCreatedBy } = require("../services/usersCreatedBy");
const { MODULES, rankAllowed } = require("../services/moduleUsage");

// ── Personalised Home ────────────────────────────────────────────────────────
// POST /usage records that the caller just worked in a module; GET
// /module-ranking orders their accessible modules by how much and how recently
// they work in them, which the Home page uses to decide which tiles lead.
// Not cached: the answer is per user.
router.post("/usage", async (req, res) => {
  const userId = parseInt(req.user?.userId ?? req.user?.id, 10);
  const module = String(req.body?.module || "");
  if (!Number.isFinite(userId)) return res.status(401).json({ error: "Not authenticated" });
  if (!MODULES.includes(module)) return res.status(400).json({ error: "Unknown module" });
  try {
    const pool = getPool();
    await pool.request()
      .input("userId", sql.Int, userId)
      .input("module", sql.NVarChar(40), module)
      .query(`
        MERGE dbo.UserModuleUsage AS t
        USING (SELECT @userId AS UserId, @module AS Module) AS s
          ON t.UserId = s.UserId AND t.Module = s.Module
        WHEN MATCHED THEN UPDATE SET VisitCount = t.VisitCount + 1, LastVisitedAt = SYSUTCDATETIME()
        WHEN NOT MATCHED THEN INSERT (UserId, Module, VisitCount, LastVisitedAt) VALUES (s.UserId, s.Module, 1, SYSUTCDATETIME());
      `);
    res.json({ success: true });
  } catch (err) {
    // Table not created yet (code deployed before `migrate.js up` ran migration 539): usage tracking is
    // best-effort, so don't 500 every page view.
    if (err.number === 208) return res.json({ success: true, skipped: true });
    console.error("[homeActivity] POST /usage:", err.message);
    res.status(500).json({ error: "Failed to record usage" });
  }
});

router.get("/module-ranking", async (req, res) => {
  const userId = parseInt(req.user?.userId ?? req.user?.id, 10);
  if (!Number.isFinite(userId)) return res.status(401).json({ error: "Not authenticated" });
  const allowedModules = req.query.modules
    ? String(req.query.modules).split(",").map((m) => m.trim()).filter((m) => MODULES.includes(m))
    : null;
  try {
    const pool = getPool();
    const r = await pool.request().input("userId", sql.Int, userId).query(`
      SELECT Module AS module, VisitCount AS visitCount, LastVisitedAt AS lastVisitedAt
      FROM dbo.UserModuleUsage WHERE UserId = @userId
    `);
    res.json(rankAllowed(r.recordset, allowedModules));
  } catch (err) {
    // Same as /usage: no table yet means no history, i.e. the default order.
    if (err.number === 208) return res.json(rankAllowed([], allowedModules));
    console.error("[homeActivity] GET /module-ranking:", err.message);
    res.status(500).json({ error: "Failed to load module ranking" });
  }
});

// ── Lightweight sales summary for Home dashboard ─────────────────────────────
// Returns only SQL-aggregated scalars — no row transfer — so the home page
// doesn't have to pull 500+ sale order rows just to count/sum them.
router.get("/sales-summary", cache("home-sales-summary", 120, { dropOnAnyWrite: true }), async (req, res) => {
  try {
    const pool = getPool();
    const now = new Date();
    const monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const result = await pool.request()
      .input("monthPrefix", sql.NVarChar(7), monthPrefix)
      .query(`
        SELECT
          COUNT(*)                                                                AS total,
          COUNT(CASE WHEN Status NOT IN ('Deleted','Cancelled') THEN 1 END)      AS active,
          COUNT(CASE WHEN LOWER(ISNULL(Status,'')) LIKE '%approved%'
                          AND Status NOT IN ('Deleted','Cancelled') THEN 1 END)  AS approved,
          COUNT(CASE WHEN LOWER(ISNULL(Status,'')) IN ('pending','draft')
                          AND Status NOT IN ('Deleted','Cancelled') THEN 1 END)  AS pendingApproval,
          ISNULL(SUM(CASE WHEN LEFT(CONVERT(VARCHAR(10),
                            COALESCE(OrderDate, CreatedAt, '2000-01-01'), 120), 7) = @monthPrefix
                          AND Status NOT IN ('Deleted','Cancelled')
                          THEN ISNULL(TotalAmount,0) ELSE 0 END), 0)             AS thisMonthAmount,
          ISNULL(SUM(CASE WHEN Status NOT IN ('Deleted','Cancelled')
                          THEN ISNULL(TotalAmount,0) ELSE 0 END), 0)             AS totalAmount
        FROM dbo.SaleOrders
      `);
    const row = result.recordset[0] ?? {};
    res.json({
      total:          row.total          ?? 0,
      approved:       row.approved       ?? 0,
      pendingApproval:row.pendingApproval ?? 0,
      thisMonthAmount:row.thisMonthAmount ?? 0,
      totalAmount:    row.totalAmount    ?? 0,
    });
  } catch (err) {
    console.error("[homeActivity] GET /sales-summary:", err.message);
    res.status(500).json({ error: err.message });
  }
});


// ── Universal "recent activity" feed ────────────────────────────────────────
// One normalized row per recently-created transactional record, UNIONed
// across every core module table, ordered newest-first. Each branch is
// gated by the caller's ?modules= list (the same access flags the Home
// page already computes) so a user only sees activity for modules they can
// open. Add a new module by appending one SOURCES entry — no other change.
//
// Normalized shape (every branch must SELECT these columns in this order):
//   Kind, Module, DocNo, Title, Subtitle, Actor, Amount, Status, At, Href, RecId (the record's id, for /activity-doc)

const SOURCES = {
  // ── Finance ──────────────────────────────────────────────────────────────
  finance_payment: {
    module: "finance",
    sql: `
      SELECT TOP (@perSource)
        'payment' AS Kind, 'finance' AS Module,
        p.DocNo AS DocNo,
        CONCAT('Payment : ', ISNULL(p.DocNo, CONCAT('#', p.PPaymentID))) AS Title,
        CONCAT(ISNULL(p.PPaymentName, '—'), ' · ', ISNULL(p.PMode, '')) AS Subtitle,
        p.PCreatedBy AS Actor,
        CAST(p.PAmount AS DECIMAL(18,2)) AS Amount,
        p.Status AS Status,
        CAST(COALESCE(p.PCreatedAt, p.PDate, '2000-01-01') AS DATETIME2) AS At,
        '/payments' AS Href,
        p.PPaymentID AS RecId
      FROM dbo.NewPayment p
      ORDER BY p.PPaymentID DESC`,
  },
  finance_receipt: {
    module: "finance",
    sql: `
      SELECT TOP (@perSource)
        'receipt' AS Kind, 'finance' AS Module,
        r.RPDocNo AS DocNo,
        CONCAT('Received : ', ISNULL(r.RPDocNo, CONCAT('#', r.RPPaymentID))) AS Title,
        CONCAT(ISNULL(r.RPReceivedFrom, '—'), ' · ', ISNULL(r.RPMode, '')) AS Subtitle,
        r.RPCreatedBy AS Actor,
        CAST(r.RPAmount AS DECIMAL(18,2)) AS Amount,
        r.RPStatus AS Status,
        CAST(COALESCE(r.RPCreatedAt, r.RPDocDate, '2000-01-01') AS DATETIME2) AS At,
        '/received-payments' AS Href,
        r.RPPaymentID AS RecId
      FROM dbo.ReceivedPayment r
      ORDER BY r.RPPaymentID DESC`,
  },
  finance_jv: {
    module: "finance",
    sql: `
      SELECT TOP (@perSource)
        'journal' AS Kind, 'finance' AS Module,
        jv.JVNo AS DocNo,
        CONCAT('Journal Voucher : ', ISNULL(jv.JVNo, CONCAT('#', jv.JVID))) AS Title,
        LEFT(ISNULL(jv.Narration, '—'), 120) AS Subtitle,
        jv.CreatedBy AS Actor,
        CAST((SELECT SUM(DebitAmount) FROM dbo.JournalVoucherLines WHERE JVID = jv.JVID) AS DECIMAL(18,2)) AS Amount,
        jv.Status AS Status,
        CAST(COALESCE(jv.CreatedAt, jv.JVDate, '2000-01-01') AS DATETIME2) AS At,
        '/journal-voucher' AS Href,
        jv.JVID AS RecId
      FROM dbo.JournalVoucher jv
      ORDER BY jv.JVID DESC`,
  },

  // ── Material / Procurement ───────────────────────────────────────────────
  material_grn: {
    module: "material",
    sql: `
      SELECT TOP (@perSource)
        'grn' AS Kind, 'material' AS Module,
        grn.GRNNo AS DocNo,
        CONCAT('GRN : ', ISNULL(grn.GRNNo, CONCAT('#', grn.GRNID))) AS Title,
        ISNULL(s.LHeadName, '—') AS Subtitle,
        (SELECT TOP 1 l.UserEmail FROM dbo.UserActivityLog l
          WHERE (l.Resource = '/api/grns' OR l.Resource LIKE '/api/grns/from-transfer/%') AND l.ActionType = 'create'
            AND ISJSON(l.Details) = 1 AND JSON_VALUE(l.Details, '$.record.id') = CAST(grn.GRNID AS NVARCHAR(20))
          ORDER BY l.CreatedAt) AS Actor,
        CAST(grn.TotalAmount AS DECIMAL(18,2)) AS Amount,
        grn.Status AS Status,
        CAST(COALESCE(grn.CreatedDate, grn.GRNDate, '2000-01-01') AS DATETIME2) AS At,
        CONCAT('/material/grn?view=', grn.GRNID) AS Href,
        grn.GRNID AS RecId
      FROM dbo.GoodsReceiptNotes grn
      LEFT JOIN dbo.AccountHeadMaster s ON s.LHeadId = grn.SupplierID
      ORDER BY grn.GRNID DESC`,
  },
  material_po: {
    module: "material",
    sql: `
      SELECT TOP (@perSource)
        'po' AS Kind, 'material' AS Module,
        po.PurchaseOrderNo AS DocNo,
        CONCAT('Purchase Order : ', ISNULL(po.PurchaseOrderNo, CONCAT('#', po.PurchaseOrderID))) AS Title,
        ISNULL(ah.LHeadName, '—') AS Subtitle,
        po.CreatedBy AS Actor,
        CAST(po.TotalAmount AS DECIMAL(18,2)) AS Amount,
        po.Status AS Status,
        CAST(COALESCE(po.CreatedAt, po.PODate, '2000-01-01') AS DATETIME2) AS At,
        CONCAT('/material/purchase-order?view=', po.PurchaseOrderID) AS Href,
        po.PurchaseOrderID AS RecId
      FROM dbo.PurchaseOrders po
      LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = po.SupplierID
      ORDER BY po.PurchaseOrderID DESC`,
  },
  material_expense: {
    module: "material",
    sql: `
      SELECT TOP (@perSource)
        'expense' AS Kind, 'material' AS Module,
        eb.EDocNo AS DocNo,
        CONCAT('Invoice : ', ISNULL(eb.EDocNo, CONCAT('#', eb.Eid))) AS Title,
        COALESCE(ah.LHeadName, ep.name, eb.EProjectName, '—') AS Subtitle,
        CAST(eb.ECreatedBy AS NVARCHAR(20)) AS Actor,
        CAST(eb.EAmount AS DECIMAL(18,2)) AS Amount,
        eb.EStatus AS Status,
        CAST(COALESCE(eb.ECreatedAt, eb.EDocDate, '2000-01-01') AS DATETIME2) AS At,
        CONCAT('/material/expense-booking?view=', eb.Eid) AS Href,
        eb.Eid AS RecId
      FROM dbo.ExpenseBooking eb
      LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = eb.LHeadId
      -- EProjectName holds the project's id on newer rows.
      LEFT JOIN dbo.enterprise ep ON CAST(ep.id AS NVARCHAR(20)) = eb.EProjectName
      WHERE ISNULL(eb.EStatus, '') <> 'Draft'
      ORDER BY eb.Eid DESC`,
  },
  material_wo: {
    module: "material",
    sql: `
      SELECT TOP (@perSource)
        'workorder' AS Kind, 'engineering' AS Module,
        h.DocumentNumber AS DocNo,
        CONCAT('Work Order : ', ISNULL(h.DocumentNumber, CONCAT('#', h.Id))) AS Title,
        ISNULL(con.LHeadName, ISNULL(ep.name, '—')) AS Subtitle,
        h.CreatedBy AS Actor,
        CAST(h.TotalAmount AS DECIMAL(18,2)) AS Amount,
        h.Status AS Status,
        CAST(COALESCE(h.DocumentDate, '2000-01-01') AS DATETIME2) AS At,
        CONCAT('/engineering/work-order?view=', h.Id) AS Href,
        h.Id AS RecId
      FROM dbo.WorkOrderHeader h
      LEFT JOIN dbo.enterprise ep ON ep.id = h.ProjectId
      LEFT JOIN dbo.AccountHeadMaster con ON con.LHeadId = h.ContractorId
      ORDER BY h.Id DESC`,
  },

  // ── Sales ────────────────────────────────────────────────────────────────
  sales_order: {
    module: "sales",
    sql: `
      SELECT TOP (@perSource)
        'saleorder' AS Kind, 'sales' AS Module,
        so.DocNo AS DocNo,
        CONCAT('Sale Order : ', ISNULL(so.DocNo, CONCAT('#', so.SaleOrderID))) AS Title,
        COALESCE(buyer.LHeadName, tc.name, '—') AS Subtitle,
        so.CreatedBy AS Actor,
        CAST(so.TotalAmount AS DECIMAL(18,2)) AS Amount,
        so.Status AS Status,
        CAST(COALESCE(so.CreatedAt, so.OrderDate, '2000-01-01') AS DATETIME2) AS At,
        '/sales/sale-order' AS Href,
        so.SaleOrderID AS RecId
      FROM dbo.SaleOrders so
      LEFT JOIN dbo.enterprise tc ON tc.id = so.ToCompanyID
      LEFT JOIN dbo.AccountHeadMaster buyer ON buyer.LHeadId = so.BuyerLHeadId
      ORDER BY so.SaleOrderID DESC`,
  },
  sales_invoice: {
    module: "sales",
    sql: `
      SELECT TOP (@perSource)
        'saleinvoice' AS Kind, 'sales' AS Module,
        si.SaleInvoiceNo AS DocNo,
        CONCAT('Sale Invoice : ', ISNULL(si.SaleInvoiceNo, CONCAT('#', si.SaleInvoiceID))) AS Title,
        ISNULL(ah.LHeadName, '—') AS Subtitle,
        si.CreatedBy AS Actor,
        CAST(si.Amount AS DECIMAL(18,2)) AS Amount,
        si.PaymentStatus AS Status,
        CAST(COALESCE(si.CreatedAt, si.InvoiceDate, '2000-01-01') AS DATETIME2) AS At,
        '/sales/sale-invoice' AS Href,
        si.SaleInvoiceID AS RecId
      FROM dbo.SaleInvoices si
      LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = si.CustomerID
      WHERE ISNULL(si.IsDeleted, 0) = 0
      ORDER BY si.SaleInvoiceID DESC`,
  },

  // ── CRM ──────────────────────────────────────────────────────────────────
  crm_booking: {
    module: "crm",
    sql: `
      SELECT TOP (@perSource)
        'booking' AS Kind, 'crm' AS Module,
        b.BookingNo AS DocNo,
        CONCAT('Booking : ', ISNULL(b.BookingNo, CONCAT('#', b.Id))) AS Title,
        ISNULL(pr.name, '—') AS Subtitle,
        CAST(b.CreatedBy AS NVARCHAR(20)) AS Actor,
        CAST(NULL AS DECIMAL(18,2)) AS Amount,
        b.Status AS Status,
        CAST(COALESCE(b.CreatedAt, '2000-01-01') AS DATETIME2) AS At,
        '/crm/dashboard' AS Href,
        b.Id AS RecId
      FROM dbo.CrmBooking b
      LEFT JOIN dbo.enterprise pr ON pr.id = b.ProjectId
      ORDER BY b.Id DESC`,
  },

  // ── Tickets ──────────────────────────────────────────────────────────────
  ticket_new: {
    module: "ticket",
    sql: `
      SELECT TOP (@perSource)
        'ticket' AS Kind, 'ticket' AS Module,
        CONCAT('#', t.id) AS DocNo,
        CONCAT('Ticket : #', t.id, ' — ', LEFT(ISNULL(t.subject, 'Untitled'), 80)) AS Title,
        CONCAT(ISNULL(t.customer_name, '—'), ' · ', ISNULL(t.priority, '')) AS Subtitle,
        t.created_by AS Actor,
        CAST(NULL AS DECIMAL(18,2)) AS Amount,
        t.status AS Status,
        CAST(COALESCE(t.created_at, '2000-01-01') AS DATETIME2) AS At,
        '/ticket' AS Href,
        t.id AS RecId
      FROM dbo.tickets t
      ORDER BY t.id DESC`,
  },

  // ── Follow-Up / Task Master ──────────────────────────────────────────────
  task_new: {
    module: "followup",
    sql: `
      SELECT TOP (@perSource)
        'task' AS Kind, 'followup' AS Module,
        t.TaskNo AS DocNo,
        CONCAT('Task : ', ISNULL(t.TaskNo, CONCAT('#', t.Id)), ' — ', LEFT(ISNULL(t.Subject, ''), 70)) AS Title,
        CONCAT(ISNULL(t.Priority, ''), ' · ', ISNULL(au.name, 'Unassigned')) AS Subtitle,
        cu.name AS Actor,
        CAST(NULL AS DECIMAL(18,2)) AS Amount,
        t.Status AS Status,
        CAST(COALESCE(t.CreatedAt, '2000-01-01') AS DATETIME2) AS At,
        '/followup' AS Href,
        t.Id AS RecId
      FROM dbo.TaskMaster t
      LEFT JOIN dbo.users au ON au.id = t.AssignedTo
      LEFT JOIN dbo.users cu ON cu.id = t.CreatedBy
      WHERE ISNULL(t.IsDeleted, 0) = 0
      ORDER BY t.Id DESC`,
  },

  // ── Fixed Asset ──────────────────────────────────────────────────────────
  fa_record: {
    module: "fixedasset",
    sql: `
      SELECT TOP (@perSource)
        'fa_record' AS Kind, 'fixedasset' AS Module,
        fa.DocNo AS DocNo,
        CONCAT('Fixed Asset : ', ISNULL(fa.DocNo, fa.AssetCode)) AS Title,
        CONCAT(ISNULL(fa.AssetName, '—'), ' · ', ISNULL(fa.AssetCategory, '')) AS Subtitle,
        fa.CreatedBy AS Actor,
        CAST(fa.PurchaseCost AS DECIMAL(18,2)) AS Amount,
        fa.AssetStatus AS Status,
        CAST(COALESCE(fa.CreatedAt, '2000-01-01') AS DATETIME2) AS At,
        '/fixed-asset/record' AS Href,
        fa.AssetId AS RecId
      FROM dbo.FixedAssetRecord fa
      WHERE fa.AssetCode IS NOT NULL AND fa.Status <> 'Deleted'
      ORDER BY fa.AssetId DESC`,
  },
  fa_assignment: {
    module: "fixedasset",
    sql: `
      SELECT TOP (@perSource)
        'fa_assignment' AS Kind, 'fixedasset' AS Module,
        a.DocNo AS DocNo,
        CONCAT('Assignment : ', ISNULL(a.DocNo, CONCAT('#', a.AssignmentId))) AS Title,
        CONCAT(ISNULL(fa.FAItemCode, N'—'), N' → ', ISNULL(u.name, N'—')) AS Subtitle,
        a.CreatedBy AS Actor,
        CAST(NULL AS DECIMAL(18,2)) AS Amount,
        a.Status AS Status,
        CAST(COALESCE(a.CreatedAt, a.DocDate, '2000-01-01') AS DATETIME2) AS At,
        '/fixed-asset/assignment' AS Href,
        a.AssignmentId AS RecId
      FROM dbo.FixedAssetAssignment a
      LEFT JOIN dbo.users u ON u.id = a.UserId
      LEFT JOIN dbo.FixedAssetRecord fa ON fa.AssetId = a.AssetId
      WHERE a.Status <> 'Deleted'
      ORDER BY a.AssignmentId DESC`,
  },
  fa_transfer: {
    module: "fixedasset",
    sql: `
      SELECT TOP (@perSource)
        'fa_transfer' AS Kind, 'fixedasset' AS Module,
        h.DocNo AS DocNo,
        CONCAT('Asset Transfer : ', ISNULL(h.DocNo, CONCAT('#', h.Id))) AS Title,
        CONCAT(ISNULL(fu.name, N'—'), N' → ', ISNULL(tu.name, N'—')) AS Subtitle,
        CAST(h.TransferredBy AS NVARCHAR(20)) AS Actor,
        CAST(NULL AS DECIMAL(18,2)) AS Amount,
        h.Status AS Status,
        CAST(COALESCE(h.CreatedAt, h.TransferDate, '2000-01-01') AS DATETIME2) AS At,
        '/fixed-asset/transfer' AS Href,
        h.Id AS RecId
      FROM dbo.AssetTransferHistory h
      LEFT JOIN dbo.users fu ON fu.id = h.FromUserId
      LEFT JOIN dbo.users tu ON tu.id = h.ToUserId
      WHERE h.Status <> 'Deleted'
      ORDER BY h.Id DESC`,
  },
  fa_quality: {
    module: "fixedasset",
    sql: `
      SELECT TOP (@perSource)
        'fa_quality' AS Kind, 'fixedasset' AS Module,
        q.DocNo AS DocNo,
        CONCAT('Quality Check : ', ISNULL(q.DocNo, CONCAT('#', q.QualityCheckId))) AS Title,
        CONCAT(ISNULL(q.FAItemCode, '—'), ' · ', ISNULL(q.QualityStatus, '')) AS Subtitle,
        q.CreatedBy AS Actor,
        CAST(NULL AS DECIMAL(18,2)) AS Amount,
        q.FollowUpStatus AS Status,
        CAST(COALESCE(q.CreatedAt, q.DocDate, '2000-01-01') AS DATETIME2) AS At,
        '/fixed-asset/quality-check' AS Href,
        q.QualityCheckId AS RecId
      FROM dbo.FixedAssetQualityCheck q
      WHERE q.Status <> 'Deleted'
      ORDER BY q.QualityCheckId DESC`,
  },

  // ── Admin ────────────────────────────────────────────────────────────────
  admin_user: {
    module: "admin",
    sql: `
      SELECT TOP (@perSource)
        'user' AS Kind, 'admin' AS Module,
        NULL AS DocNo,
        CONCAT('User added — ', u.name) AS Title,
        ISNULL((SELECT TOP 1 r.RName FROM dbo.Role r WHERE r.RId = u.RoleId), u.email) AS Subtitle,
        /*USER_ACTOR*/NULL AS Actor,
        CAST(NULL AS DECIMAL(18,2)) AS Amount,
        CASE WHEN ISNULL(u.discontinue, 0) = 1 THEN 'Inactive' ELSE 'Active' END AS Status,
        CAST(COALESCE(u.created_datetime, '2000-01-01') AS DATETIME2) AS At,
        '/admin' AS Href,
        u.id AS RecId
      FROM dbo.users u
      ORDER BY u.id DESC`,
  },
};

// Who added a user, when the column exists (migration 535); otherwise the feed shows no actor.
const USER_ACTOR_SQL =
  "(SELECT TOP 1 COALESCE(NULLIF(cu.name, ''), cu.email) FROM dbo.users cu WHERE cu.id = u.CreatedBy)";
const sourceSql = (s, hasCreatedBy) =>
  s.sql.replace("/*USER_ACTOR*/NULL", hasCreatedBy ? USER_ACTOR_SQL : "NULL");
// One source as a union branch. Tables record their creator as an email, a display name or a user id (and a GRN's
// only in the activity log), so each is shown as that user's current name; anything else (a seed tag) as it is.
const branchSql = (s, hasCreatedBy) => `
  SELECT x.Kind, x.Module, x.DocNo, x.Title, x.Subtitle, COALESCE(au.name, x.Actor) AS Actor,
    x.Amount, x.Status, x.At, x.Href, x.RecId
  FROM (${sourceSql(s, hasCreatedBy)}) x
  OUTER APPLY (
    SELECT TOP 1 NULLIF(LTRIM(RTRIM(u.name)), '') AS name FROM dbo.users u
    WHERE x.Actor IS NOT NULL AND (u.email = x.Actor OR CAST(u.id AS NVARCHAR(20)) = x.Actor)
  ) au`;

router.get("/activity-feed", cache("home-activity-feed", 45, { dropOnAnyWrite: true }), async (req, res) => {
  try {
    const pool = getPool();

    const limit = Math.min(80, Math.max(10, parseInt(req.query.limit, 10) || 40));
    // ?modules=finance,material,... — empty/absent = all (privileged view)
    const requested = String(req.query.modules || "")
      .split(",")
      .map((m) => m.trim().toLowerCase())
      .filter(Boolean);
    const allow = requested.length ? new Set(requested) : null;

    const hasCreatedBy = await usersHaveCreatedBy(pool);
    const branches = Object.values(SOURCES)
      .filter((s) => !allow || allow.has(s.module))
      .map((s) => branchSql(s, hasCreatedBy));

    if (!branches.length) return res.json({ items: [] });

    const perSource = Math.max(8, Math.ceil(limit / 2));
    const unionSql = `
      SELECT TOP (@limit) *
      FROM (
        ${branches.join("\n        UNION ALL\n        ")}
      ) feed
      ORDER BY At DESC`;

    const result = await pool.request()
      .input("limit", sql.Int, limit)
      .input("perSource", sql.Int, perSource)
      .query(unionSql);

    res.json({ items: result.recordset });
  } catch (err) {
    console.error("[homeActivity] GET /:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Per-day totals for the "Actions this week" charts ────────────────────────
// Counts and rupee value of everything created on each of the last 7 days
// (India days, UTC+5:30), across the same module sources as the feed. The feed
// itself is only the newest ~50 rows, which spans a day or two on a busy site —
// charting that made every earlier day read zero — so this aggregates in SQL
// instead. Each source contributes up to PER_SOURCE of its newest rows (a
// week of activity in any one table is far below that), then they are bucketed
// by day.
const WEEK_PER_SOURCE = 3000;
const IST_MINUTES = 330;

router.get("/activity-week", cache("home-activity-week", 60, { dropOnAnyWrite: true }), async (req, res) => {
  try {
    const pool = getPool();
    const requested = String(req.query.modules || "")
      .split(",")
      .map((m) => m.trim().toLowerCase())
      .filter(Boolean);
    const allow = requested.length ? new Set(requested) : null;

    // The last 7 India calendar days, oldest first, as "YYYY-MM-DD".
    const istNow = new Date(Date.now() + IST_MINUTES * 60_000);
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(istNow);
      d.setUTCDate(d.getUTCDate() - (6 - i));
      return d.toISOString().slice(0, 10);
    });

    const hasCreatedBy = await usersHaveCreatedBy(pool);
    const branches = Object.values(SOURCES)
      .filter((s) => !allow || allow.has(s.module))
      .map((s) => branchSql(s, hasCreatedBy));
    if (!branches.length) {
      return res.json({ days: days.map((date) => ({ date, count: 0, amount: 0 })) });
    }

    // Stamps are the database clock (UTC): shift to IST before taking the date.
    // Start a day early so IST-day edges are never cut off.
    const from = new Date(Date.now() - 8 * 24 * 60 * 60_000);
    const result = await pool.request()
      .input("perSource", sql.Int, WEEK_PER_SOURCE)
      .input("from", sql.DateTime2, from)
      .query(`
        SELECT CAST(DATEADD(MINUTE, ${IST_MINUTES}, feed.At) AS DATE) AS Day,
               COUNT(*) AS Cnt,
               ISNULL(SUM(feed.Amount), 0) AS Amt
        FROM (
          ${branches.join(" UNION ALL ")}
        ) feed
        WHERE feed.At >= @from
        GROUP BY CAST(DATEADD(MINUTE, ${IST_MINUTES}, feed.At) AS DATE)`);

    const byDay = new Map(
      result.recordset.map((r) => [new Date(r.Day).toISOString().slice(0, 10), r]),
    );
    res.json({
      days: days.map((date) => ({
        date,
        count: Number(byDay.get(date)?.Cnt || 0),
        amount: Math.round(Number(byDay.get(date)?.Amt || 0)),
      })),
    });
  } catch (err) {
    console.error("[homeActivity] GET /activity-week:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── One day's documents, for the breakdown that opens from a bar of the seven-day chart ──
// ?date=YYYY-MM-DD (an India day, one of the last seven) and the same ?modules= as the chart, so a user only sees
// the modules the chart counted for them. The documents are newest first, capped at DAY_LIMIT; the totals by module
// and by person cover the whole day.
const DAY_LIMIT = 500;

router.get("/activity-day", cache("home-activity-day", 60, { dropOnAnyWrite: true }), async (req, res) => {
  try {
    const date = String(req.query.date || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
      return res.status(400).json({ error: "Give the day as YYYY-MM-DD." });
    }
    // The India day as a UTC window: 00:00 IST is 18:30 UTC the evening before.
    const start = new Date(Date.parse(`${date}T00:00:00Z`) - IST_MINUTES * 60_000);
    const end = new Date(start.getTime() + 24 * 60 * 60_000);
    if (start.getTime() < Date.now() - 9 * 24 * 60 * 60_000 || start.getTime() > Date.now()) {
      return res.status(400).json({ error: "Only the last seven days can be opened." });
    }

    const pool = getPool();
    const requested = String(req.query.modules || "")
      .split(",")
      .map((m) => m.trim().toLowerCase())
      .filter(Boolean);
    const allow = requested.length ? new Set(requested) : null;
    const hasCreatedBy = await usersHaveCreatedBy(pool);
    const branches = Object.values(SOURCES)
      .filter((s) => !allow || allow.has(s.module))
      .map((s) => branchSql(s, hasCreatedBy));
    if (!branches.length) return res.json({ date, total: 0, items: [] });

    // Three result sets from one pass: the documents (newest first, capped), and the whole day's totals by module
    // and by person, so the breakdown adds up to the bar even when there are more documents than are listed.
    const result = await pool.request()
      .input("perSource", sql.Int, WEEK_PER_SOURCE)
      .input("start", sql.DateTime2, start)
      .input("end", sql.DateTime2, end)
      .input("limit", sql.Int, DAY_LIMIT)
      .query(`
        SELECT feed.* INTO #day
        FROM (
          ${branches.join(" UNION ALL ")}
        ) feed
        WHERE feed.At >= @start AND feed.At < @end;

        SELECT TOP (@limit) * FROM #day ORDER BY At DESC;
        SELECT Module, COUNT(*) AS Cnt, ISNULL(SUM(Amount), 0) AS Amt FROM #day GROUP BY Module;
        SELECT NULLIF(LTRIM(RTRIM(ISNULL(Actor, ''))), '') AS Actor, COUNT(*) AS Cnt, ISNULL(SUM(Amount), 0) AS Amt
        FROM #day GROUP BY NULLIF(LTRIM(RTRIM(ISNULL(Actor, ''))), '');
        DROP TABLE #day;`);

    const [items = [], modules = [], people = []] = result.recordsets;
    const tally = (rows, key) =>
      rows
        .map((r) => ({ [key]: r[key[0].toUpperCase() + key.slice(1)] ?? null, count: Number(r.Cnt) || 0, amount: Math.round(Number(r.Amt) || 0) }))
        .sort((a, b) => b.count - a.count || b.amount - a.amount);
    const byModule = tally(modules, "module");
    res.json({
      date,
      total: byModule.reduce((n, m) => n + m.count, 0),
      amount: byModule.reduce((n, m) => n + m.amount, 0),
      byModule,
      byPerson: tally(people, "actor"),
      items,
    });
  } catch (err) {
    console.error("[homeActivity] GET /activity-day:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Project network detail ───────────────────────────────────────────────────
// What the Home page's Project network panel opens when a company or project
// node is clicked: the record itself plus enough of what hangs off it (blocks,
// a floor-by-floor unit stack, plot grid, unit mix, sales and purchase totals)
// to read the project at a glance. Inventory status follows the unit matrix's
// rule (Booked = approved booking with its booking-amount milestone paid; any
// other live booking or hold = On hold). Money is included only for callers
// who could see it on its own page: sales value with the unit matrix's right,
// purchase value with Purchase Orders'. No customer names leave this endpoint.
const { hasAnyPageAction, deniedBody } = require("../middleware/requirePageRight");
const { projectAllowed, projectPredicate } = require("../services/projectScope");
const { DEAD_BOOKING_SQL } = require("../constants/crmStatuses");
const { sortNatural } = require("../utils/routeHelpers");

const STATUS_WHEN_SQL = `
    WHEN bk.Id IS NOT NULL AND bk.Status = 'Approved' AND EXISTS (
      SELECT 1 FROM dbo.CrmPaymentMilestone m WHERE m.BookingId = bk.Id AND m.MilestoneNo = 1
        AND m.ExtraChargeId IS NULL AND m.ParkingAllotmentId IS NULL AND m.Status = 'Paid'
    ) THEN 'Booked'
    WHEN bk.Id IS NOT NULL OR h.Id IS NOT NULL THEN 'OnHold'
    ELSE 'Available'`;
const UNIT_STATUS_SQL = `CASE ${STATUS_WHEN_SQL} END`;

const asNum = (v) => (v == null ? null : Number(v));

async function projectInventory(pool, projectId) {
  const [blocksRes, unitsRes, plotsRes] = await Promise.all([
    pool.request().input("pid", sql.Int, projectId).query(`
      SELECT b.Id, b.BlockName, COALESCE(bt.Name, pt.Name) AS TypeName,
             (SELECT COUNT(*) FROM dbo.ParkingSlot s WHERE s.BlockId = b.Id AND s.IsActive = 1) AS ParkingSlots,
             (SELECT COUNT(*) FROM dbo.ParkingSlot s WHERE s.BlockId = b.Id AND s.IsActive = 1
                AND EXISTS (SELECT 1 FROM dbo.CrmParkingAllotment pa WHERE pa.ParkingSlotId = s.Id AND pa.IsActive = 1)) AS ParkingAllotted
      FROM dbo.BlockMaster b
      LEFT JOIN dbo.enterprise e ON e.id = b.ProjectId
      LEFT JOIN dbo.ProjectTypeMaster bt ON bt.Id = b.ProjectTypeId
      LEFT JOIN dbo.ProjectTypeMaster pt ON pt.Id = e.project_type_id
      WHERE b.ProjectId = @pid AND b.IsActive = 1
    `),
    pool.request().input("pid", sql.Int, projectId).query(`
      SELECT TOP 3000
        u.Id, u.UnitName, u.FloorNo, u.BlockId, u.UnitType, knd.Name AS KindName,
        u.CarpetAreaSqFt, u.SuperBuiltUpAreaSqFt, u.AreaSqFt, u.RatePerSqFt, u.Facing,
        ${UNIT_STATUS_SQL} AS Status,
        CASE WHEN bk.Id IS NOT NULL THEN bk.GrandTotal END AS BookedValue
      FROM dbo.UnitMaster u
      OUTER APPLY (SELECT TOP 1 k.Name, k.IsLand FROM dbo.CrmConstructedAssetKind k WHERE k.Code = u.UnitKind) knd
      OUTER APPLY (
        SELECT TOP 1 cb.Id, cb.Status, cb.GrandTotal FROM dbo.CrmBooking cb
        WHERE cb.UnitId = u.Id AND cb.IsActive = 1 AND cb.Status NOT IN ${DEAD_BOOKING_SQL}
          AND (cb.Status = 'Approved' OR cb.ConfirmDeadline IS NULL OR cb.ConfirmDeadline >= SYSDATETIME())
        ORDER BY cb.Id DESC
      ) bk
      OUTER APPLY (
        SELECT TOP 1 ih.Id FROM dbo.CrmInventoryHold ih
        WHERE ih.EntityType = 'Unit' AND ih.EntityId = u.Id AND ih.Status = 'Active' AND ih.HoldUntil >= SYSDATETIME()
      ) h
      WHERE u.ProjectId = @pid AND u.IsActive = 1 AND ISNULL(knd.IsLand, 0) = 0
    `),
    pool.request().input("pid", sql.Int, projectId).query(`
      SELECT TOP 2000
        p.Id, COALESCE(p.PlotName, p.PlotNo) AS PlotName, p.BlockId, p.GridRow, p.GridCol,
        p.AreaSqFt, p.RatePerSqFt, p.Facing, p.IsCornerPlot, p.PlotWidthFt, p.PlotDepthFt,
        CASE
          WHEN p.ConvertedUnitId IS NOT NULL THEN 'Converted'
          ${STATUS_WHEN_SQL}
        END AS Status,
        bk.GrandTotal AS BookedValue
      FROM dbo.PlotMaster p
      OUTER APPLY (
        SELECT TOP 1 cb.Id, cb.Status, cb.GrandTotal
        FROM dbo.CrmBookingPlot bp JOIN dbo.CrmBooking cb ON cb.Id = bp.BookingId
        WHERE bp.PlotId = p.Id AND bp.Status = N'Active' AND cb.IsActive = 1 AND cb.Status NOT IN ${DEAD_BOOKING_SQL}
      ) bk
      OUTER APPLY (
        SELECT TOP 1 ih.Id FROM dbo.CrmInventoryHold ih
        WHERE ih.EntityType = N'Plot' AND ih.EntityId = p.Id AND ih.Status = N'Active' AND ih.HoldUntil >= SYSDATETIME()
      ) h
      WHERE p.ProjectId = @pid AND p.IsActive = 1
    `),
  ]);

  const units = sortNatural(unitsRes.recordset, "FloorNo", "UnitName");
  const tally = (rows) => ({
    total: rows.length,
    booked: rows.filter((r) => r.Status === "Booked").length,
    onHold: rows.filter((r) => r.Status === "OnHold").length,
    available: rows.filter((r) => r.Status === "Available").length,
  });

  const blocks = sortNatural(blocksRes.recordset, "BlockName").map((b) => {
    const mine = units.filter((u) => u.BlockId === b.Id);
    const floors = [...new Set(mine.map((u) => u.FloorNo).filter((f) => f != null))].sort((x, y) => x - y);
    return {
      id: b.Id,
      name: b.BlockName,
      type: b.TypeName || null,
      floors: floors.length,
      topFloor: floors.length ? floors[floors.length - 1] : null,
      parking: { total: b.ParkingSlots, allotted: b.ParkingAllotted },
      units: tally(mine),
    };
  });

  // Unit mix: one row per unit type with its count, sold share and typical size/rate.
  const mixMap = new Map();
  for (const u of units) {
    const k = u.UnitType || u.KindName || "Unspecified";
    const m = mixMap.get(k) ?? { type: k, count: 0, booked: 0, areaSum: 0, areaN: 0, rateSum: 0, rateN: 0 };
    m.count++;
    if (u.Status === "Booked") m.booked++;
    const area = asNum(u.SuperBuiltUpAreaSqFt ?? u.AreaSqFt ?? u.CarpetAreaSqFt);
    if (area) { m.areaSum += area; m.areaN++; }
    if (u.RatePerSqFt) { m.rateSum += Number(u.RatePerSqFt); m.rateN++; }
    mixMap.set(k, m);
  }
  const unitMix = [...mixMap.values()]
    .sort((a, b) => b.count - a.count)
    .map((m) => ({
      type: m.type,
      count: m.count,
      booked: m.booked,
      avgAreaSqFt: m.areaN ? Math.round(m.areaSum / m.areaN) : null,
      avgRatePerSqFt: m.rateN ? Math.round(m.rateSum / m.rateN) : null,
    }));

  const plots = sortNatural(plotsRes.recordset, "PlotName");
  const bookedValue = [...units, ...plots]
    .filter((r) => r.Status === "Booked" || r.Status === "OnHold")
    .reduce((s, r) => s + (Number(r.BookedValue) || 0), 0);

  return {
    blocks,
    unitMix,
    units: units.map((u) => ({
      id: u.Id, name: u.UnitName, floor: u.FloorNo, blockId: u.BlockId, type: u.UnitType || u.KindName || null,
      area: asNum(u.SuperBuiltUpAreaSqFt ?? u.AreaSqFt ?? u.CarpetAreaSqFt), facing: u.Facing || null, status: u.Status,
    })),
    plots: plots.map((p) => ({
      id: p.Id, name: p.PlotName, blockId: p.BlockId, row: p.GridRow, col: p.GridCol,
      area: asNum(p.AreaSqFt), facing: p.Facing || null, corner: !!p.IsCornerPlot,
      width: asNum(p.PlotWidthFt), depth: asNum(p.PlotDepthFt), status: p.Status,
    })),
    totals: { units: tally(units), plots: { ...tally(plots), converted: plots.filter((p) => p.Status === "Converted").length } },
    bookedValue,
  };
}

router.get("/network/project/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid project id" });
  if (!projectAllowed(req.projectScope, id)) return res.status(403).json({ error: "You don't have access to this project." });
  try {
    const pool = getPool();
    const [projRes, inv, canSales, canPurchase] = await Promise.all([
      pool.request().input("id", sql.Int, id).query(`
        SELECT p.id AS Id, p.name AS Name, p.short_name AS ShortName, p.business_identity AS Code,
               p.description AS Description, p.status AS Status, p.rera_no AS Priority,
               p.start_date AS StartDate, p.end_date AS EndDate, p.team_size AS TeamSize,
               p.address AS Address1, p.address_line2 AS Address2, p.address_line3 AS Address3, p.pincode AS Pincode,
               p.latitude AS Latitude, p.longitude AS Longitude, p.remarks AS Remarks,
               -- the project's own logo, else its company's, else the group's
               COALESCE(NULLIF(p.logo, ''), NULLIF(c.logo, ''), NULLIF(grp.logo, '')) AS Logo,
               CASE WHEN p.discontinue = 1 THEN 0 ELSE 1 END AS IsActive,
               pt.Name AS TypeName, ISNULL(pt.HasFloors, 1) AS HasFloors, ISNULL(pt.SellsLand, 0) AS SellsLand,
               c.id AS CompanyId, c.name AS CompanyName,
               ISNULL(p.jv_enabled, 0) AS JvEnabled, p.jv_company_name AS JvCompanyName,
               (SELECT STRING_AGG(ce.name, ', ') FROM dbo.ProjectCompanies pc
                  JOIN dbo.enterprise ce ON ce.id = pc.CompanyId
                 WHERE pc.ProjectId = p.id AND pc.CompanyId <> ISNULL(p.company_id, -1)) AS CoCompanies,
               (SELECT COUNT(*) FROM dbo.UserProjectAccess upa WHERE upa.ProjectId = p.id) AS AssignedUsers,
               (SELECT COUNT(*) FROM dbo.CrmApplication a WHERE a.ProjectId = p.id AND a.IsActive = 1
                  AND a.Status NOT IN ('Cancelled', 'Rejected', 'Expired')) AS Applications,
               (SELECT COUNT(*) FROM dbo.CrmBooking cb WHERE cb.ProjectId = p.id AND cb.IsActive = 1
                  AND cb.Status NOT IN ${DEAD_BOOKING_SQL}) AS Bookings
        FROM dbo.enterprise p
        LEFT JOIN dbo.enterprise c ON c.id = p.company_id
        LEFT JOIN dbo.enterprise grp ON grp.id = c.enterprise_id AND grp.business_type = 'E'
        LEFT JOIN dbo.ProjectTypeMaster pt ON pt.Id = p.project_type_id
        WHERE p.id = @id AND p.business_type = 'P'
      `),
      projectInventory(pool, id),
      hasAnyPageAction(req, "crm-unit-matrix", ["view"]),
      hasAnyPageAction(req, "purchase-orders", ["view"]),
    ]);
    const p = projRes.recordset[0];
    if (!p) return res.status(404).json({ error: "Project not found" });

    let purchase = null;
    if (canPurchase) {
      const po = await pool.request().input("id", sql.Int, id).query(`
        SELECT COUNT(*) AS Orders, ISNULL(SUM(TotalAmount), 0) AS Value, MAX(PODate) AS LastOrder
        FROM dbo.PurchaseOrders WHERE ProjectId = @id AND ISNULL(Status, '') NOT IN ('Cancelled', 'Rejected')
      `);
      const r = po.recordset[0];
      purchase = { orders: r.Orders, value: Number(r.Value) || 0, lastOrder: r.LastOrder };
    }

    const { bookedValue, ...inventory } = inv;
    res.json({
      project: {
        id: p.Id, name: p.Name, shortName: p.ShortName, code: p.Code, description: p.Description,
        status: p.Status, active: !!p.IsActive, priority: p.Priority, type: p.TypeName,
        hasFloors: !!p.HasFloors, sellsLand: !!p.SellsLand,
        startDate: p.StartDate, endDate: p.EndDate, teamSize: p.TeamSize,
        address: [p.Address1, p.Address2, p.Address3].filter(Boolean).join(", ") || null, pincode: p.Pincode,
        latitude: asNum(p.Latitude), longitude: asNum(p.Longitude), logo: p.Logo, remarks: p.Remarks,
        company: p.CompanyId != null ? { id: p.CompanyId, name: p.CompanyName } : null,
        jv: p.JvEnabled ? p.JvCompanyName || "Joint venture" : null,
        coCompanies: p.CoCompanies ? p.CoCompanies.split(", ") : [],
        assignedUsers: p.AssignedUsers,
      },
      ...inventory,
      sales: canSales ? { applications: p.Applications, bookings: p.Bookings, bookedValue } : null,
      purchase,
    });
  } catch (err) {
    console.error("[homeActivity] GET /network/project:", err.message);
    res.status(500).json({ error: "Failed to load the project" });
  }
});

router.get("/network/company/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid company id" });
  try {
    const pool = getPool();
    const scope = projectPredicate(req.projectScope, "p.id");
    const [coRes, projRes] = await Promise.all([
      pool.request().input("id", sql.Int, id).query(`
        SELECT c.id AS Id, c.name AS Name, c.description AS LegalName, c.short_name AS ShortName,
               c.business_identity AS Code, c.entity_type AS Type, c.cr_code AS Industry,
               c.date_of_establishment AS Incorporated, c.cin AS CIN, c.pan_no AS PAN, c.gst_no AS GST,
               c.address AS Address1, c.address_line2 AS Address2, c.city AS City, c.state AS State,
               c.country AS Country, c.pincode AS Pincode, c.phone_number AS Phone, c.email AS Email,
               c.website AS Website, COALESCE(NULLIF(c.logo, ''), NULLIF(parent.logo, '')) AS Logo, c.currency AS Currency,
               c.authorized_capital AS AuthorizedCapital, c.paid_up_capital AS PaidUpCapital,
               COALESCE(parent.name, c.belongs_to) AS Enterprise
        FROM dbo.enterprise c
        LEFT JOIN dbo.enterprise parent ON parent.id = c.enterprise_id AND parent.business_type = 'E'
        WHERE c.id = @id AND c.business_type = 'C'
      `),
      pool.request().input("id", sql.Int, id).query(`
        SELECT p.id AS Id, p.name AS Name, p.short_name AS ShortName, p.status AS Status,
               CASE WHEN p.discontinue = 1 THEN 0 ELSE 1 END AS IsActive,
               pt.Name AS TypeName, p.start_date AS StartDate, p.end_date AS EndDate, p.team_size AS TeamSize,
               CASE WHEN p.company_id = @id THEN 0 ELSE 1 END AS CoOwned,
               (SELECT COUNT(*) FROM dbo.BlockMaster b WHERE b.ProjectId = p.id AND b.IsActive = 1) AS Blocks,
               u.Units, u.Booked, u.OnHold,
               (SELECT COUNT(*) FROM dbo.PlotMaster pl WHERE pl.ProjectId = p.id AND pl.IsActive = 1) AS Plots
        FROM dbo.enterprise p
        LEFT JOIN dbo.ProjectTypeMaster pt ON pt.Id = p.project_type_id
        OUTER APPLY (
          SELECT COUNT(*) AS Units,
                 SUM(CASE WHEN s.Status = 'Booked' THEN 1 ELSE 0 END) AS Booked,
                 SUM(CASE WHEN s.Status = 'OnHold' THEN 1 ELSE 0 END) AS OnHold
          FROM dbo.UnitMaster u
          OUTER APPLY (SELECT TOP 1 k.IsLand FROM dbo.CrmConstructedAssetKind k WHERE k.Code = u.UnitKind) knd
          OUTER APPLY (
            SELECT TOP 1 cb.Id, cb.Status FROM dbo.CrmBooking cb
            WHERE cb.UnitId = u.Id AND cb.IsActive = 1 AND cb.Status NOT IN ${DEAD_BOOKING_SQL}
              AND (cb.Status = 'Approved' OR cb.ConfirmDeadline IS NULL OR cb.ConfirmDeadline >= SYSDATETIME())
            ORDER BY cb.Id DESC
          ) bk
          OUTER APPLY (
            SELECT TOP 1 ih.Id FROM dbo.CrmInventoryHold ih
            WHERE ih.EntityType = 'Unit' AND ih.EntityId = u.Id AND ih.Status = 'Active' AND ih.HoldUntil >= SYSDATETIME()
          ) h
          CROSS APPLY (SELECT ${UNIT_STATUS_SQL} AS Status) s
          WHERE u.ProjectId = p.id AND u.IsActive = 1 AND ISNULL(knd.IsLand, 0) = 0
        ) u
        WHERE p.business_type = 'P'
          AND (p.company_id = @id OR EXISTS (SELECT 1 FROM dbo.ProjectCompanies pc WHERE pc.ProjectId = p.id AND pc.CompanyId = @id))
          ${scope}
      `),
    ]);
    const c = coRes.recordset[0];
    if (!c) return res.status(404).json({ error: "Company not found" });
    const projects = sortNatural(projRes.recordset, "Name").map((p) => ({
      id: p.Id, name: p.Name, shortName: p.ShortName, status: p.Status, active: !!p.IsActive,
      type: p.TypeName, startDate: p.StartDate, endDate: p.EndDate, teamSize: p.TeamSize, coOwned: !!p.CoOwned,
      blocks: p.Blocks, plots: p.Plots,
      units: { total: p.Units || 0, booked: p.Booked || 0, onHold: p.OnHold || 0,
        available: Math.max(0, (p.Units || 0) - (p.Booked || 0) - (p.OnHold || 0)) },
    }));
    const sum = (f) => projects.reduce((s, p) => s + f(p), 0);
    res.json({
      company: {
        id: c.Id, name: c.Name, legalName: c.LegalName, shortName: c.ShortName, code: c.Code, type: c.Type,
        industry: c.Industry, incorporated: c.Incorporated, cin: c.CIN, pan: c.PAN, gst: c.GST,
        address: [c.Address1, c.Address2, c.City, c.State, c.Pincode, c.Country].filter(Boolean).join(", ") || null,
        phone: c.Phone, email: c.Email, website: c.Website, logo: c.Logo, enterprise: c.Enterprise,
        currency: c.Currency,
        capital: { authorized: asNum(c.AuthorizedCapital), paidUp: asNum(c.PaidUpCapital) },
      },
      projects,
      totals: {
        projects: projects.length,
        active: projects.filter((p) => p.active).length,
        blocks: sum((p) => p.blocks),
        plots: sum((p) => p.plots),
        units: sum((p) => p.units.total),
        booked: sum((p) => p.units.booked),
        onHold: sum((p) => p.units.onHold),
        team: sum((p) => p.teamSize || 0),
      },
    });
  } catch (err) {
    console.error("[homeActivity] GET /network/company:", err.message);
    res.status(500).json({ error: "Failed to load the company" });
  }
});

// ── One document, for the popup that opens from a row of the day breakdown ───────────────────────
// GET /activity-doc?kind=po&id=123. Needs view on the document's page. Returns labelled fields (type: text | money |
// date | num) and, for documents with items, a lines table. Kinds not listed here show only the row the day already has.
const DOC_VIEWS = {
  payment: {
    page: "new-payment",
    fields: [["Paid to", "p.PPaymentName"], ["Date", "p.PDate", "date"], ["Mode", "p.PMode"], ["Bank", "COALESCE(bk.LHeadName, p.PBankName)"],
      ["Cheque / reference", "COALESCE(p.PChequeNo, p.PNeftNumber, p.PRtgsReference, p.PImpsReference, p.PUpiTransactionId, p.PCardReference)"],
      ["Company", "COALESCE(pc.name, p.PCompany)"], ["Project", "COALESCE(pp.name, p.PProject)"], ["Amount", "p.PAmount", "money"], ["TDS", "NULLIF(p.TDSAmount, 0)", "money"],
      ["Remarks", "p.PRemarks"], ["Approved by", "p.ApprovedBy"], ["Approved on", "p.ApprovedAt", "date"], ["Rejection note", "p.RejectionNote"]],
    // PCompany / PProject hold a name on older rows and an enterprise id on newer ones.
    from: `dbo.NewPayment p LEFT JOIN dbo.AccountHeadMaster bk ON bk.LHeadId = p.PBankID
           LEFT JOIN dbo.enterprise pc ON CAST(pc.id AS NVARCHAR(20)) = p.PCompany
           LEFT JOIN dbo.enterprise pp ON CAST(pp.id AS NVARCHAR(20)) = p.PProject WHERE p.PPaymentID = @id`,
    lines: { title: "Against expense bookings",
      cols: [["Expense booking", "l.EDocNo"], ["Allocated", "l.AllocatedAmount", "money"], ["TDS", "l.TDSAmount", "money"]],
      from: "dbo.PaymentExpenseBookingLink l WHERE l.PPaymentID = @id ORDER BY l.LinkId" },
  },
  receipt: {
    page: "received-payment",
    fields: [["Received from", "COALESCE(r.RPReceivedFrom, r.RPCustomerName)"], ["Date", "r.RPDocDate", "date"], ["Mode", "r.RPMode"],
      ["Deposited in", "COALESCE(r.RPDepositBankName, r.RPBankName)"], ["Cheque / reference", "COALESCE(r.RPCheckNumber, r.RPTransactionId)"],
      ["Company", "r.RPCompanyName"], ["Project", "r.RPProjectName"], ["Amount", "r.RPAmount", "money"], ["Remarks", "r.RPRemarks"],
      ["Approved by", "r.RPApprovedBy"], ["Approved on", "r.RPApprovedAt", "date"], ["Rejection note", "r.RPRejectionNote"]],
    from: "dbo.ReceivedPayment r WHERE r.RPPaymentID = @id",
  },
  journal: {
    page: "journal-voucher",
    fields: [["Date", "jv.JVDate", "date"], ["Narration", "jv.Narration"], ["Status", "jv.Status"]],
    from: "dbo.JournalVoucher jv WHERE jv.JVID = @id",
    lines: { title: "Entries",
      cols: [["Ledger", "ISNULL(ah.LHeadName, CONCAT('#', l.LHeadId))"], ["Debit", "NULLIF(l.DebitAmount, 0)", "money"],
        ["Credit", "NULLIF(l.CreditAmount, 0)", "money"], ["Narration", "l.Narration"]],
      from: "dbo.JournalVoucherLines l LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = l.LHeadId WHERE l.JVID = @id ORDER BY l.SortOrder, l.LineID" },
  },
  grn: {
    page: "grn-master",
    fields: [["Supplier", "s.LHeadName"], ["Date", "COALESCE(g.GRNDate, g.DocDate)", "date"], ["Purchase order", "po.PurchaseOrderNo"],
      ["Total", "g.TotalAmount", "money"], ["Remarks", "g.Remarks"], ["Approved by", "g.ApprovedBy"], ["Approved on", "g.ApprovedAt", "date"],
      ["Rejection note", "g.RejectionNote"]],
    from: `dbo.GoodsReceiptNotes g LEFT JOIN dbo.AccountHeadMaster s ON s.LHeadId = g.SupplierID
           LEFT JOIN dbo.PurchaseOrders po ON po.PurchaseOrderID = g.POID WHERE g.GRNID = @id`,
    lines: { title: "Items received",
      cols: [["Item", "j.itemName"], ["Received", "j.receivedQty", "num"], ["Rate", "COALESCE(j.unitRate, j.rate)", "money"],
        ["GST %", "j.gstPct", "num"], ["Amount", "j.totalAmount", "money"]],
      from: `dbo.GoodsReceiptNotes g CROSS APPLY OPENJSON(CASE WHEN ISJSON(g.GRNItems) = 1 THEN g.GRNItems ELSE '[]' END)
             WITH (itemName nvarchar(400), receivedQty decimal(18,3), rate decimal(18,2), unitRate decimal(18,2), gstPct decimal(9,2), totalAmount decimal(18,2)) j
             WHERE g.GRNID = @id` },
  },
  po: {
    page: "purchase-orders",
    fields: [["Supplier", "s.LHeadName"], ["Date", "po.PODate", "date"], ["Expected delivery", "po.ExpectedDeliveryDate", "date"],
      ["Company", "COALESCE(c.name, po.CompanyName)"], ["Project", "pr.name"], ["Payment terms", "po.PaymentTerms"],
      ["Subtotal", "po.SubtotalAmount", "money"], ["Total", "po.TotalAmount", "money"], ["Remarks", "po.Remarks"],
      ["Approved by", "po.ApprovedBy"], ["Approved on", "po.ApprovedAt", "date"], ["Rejection note", "po.RejectionNote"]],
    from: `dbo.PurchaseOrders po LEFT JOIN dbo.AccountHeadMaster s ON s.LHeadId = po.SupplierID
           LEFT JOIN dbo.enterprise c ON c.id = po.CompanyId LEFT JOIN dbo.enterprise pr ON pr.id = po.ProjectId
           WHERE po.PurchaseOrderID = @id`,
    lines: { title: "Items",
      cols: [["Item", "i.ItemName"], ["Qty", "i.Quantity", "num"], ["Unit", "i.UomName"], ["Rate", "i.Rate", "money"],
        ["Tax %", "i.TaxPct", "num"], ["Received", "i.ReceivedQty", "num"], ["Amount", "i.LineAmount", "money"]],
      from: "dbo.PurchaseOrderItems i WHERE i.PurchaseOrderID = @id ORDER BY i.SortOrder, i.Id" },
  },
  expense: {
    page: "expense-booking",
    fields: [["Party", "COALESCE(ah.LHeadName, eb.EName)"], ["Date", "eb.EDocDate", "date"], ["Project", "COALESCE(ep.name, eb.EProjectName)"],
      ["Document type", "eb.EDocumentType"], ["Vendor invoice", "eb.EVendorInvoiceNo"], ["Vendor invoice date", "eb.EVendorInvoiceDate", "date"],
      ["Amount", "eb.EAmount", "money"], ["Net amount", "eb.ENetAmount", "money"], ["TDS", "NULLIF(eb.TDSAmount, 0)", "money"],
      ["Paid", "eb.ETotalPaid", "money"], ["Remaining", "eb.ERemainingAmount", "money"], ["Remarks", "eb.ERemarks"],
      ["Approved by", "eb.ApprovedBy"], ["Approved on", "eb.ApprovedAt", "date"], ["Rejection note", "eb.RejectionNote"]],
    from: `dbo.ExpenseBooking eb LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = eb.LHeadId
           LEFT JOIN dbo.enterprise ep ON CAST(ep.id AS NVARCHAR(20)) = eb.EProjectName WHERE eb.EId = @id`,
    lines: { title: "Expense heads",
      cols: [["Ledger", "ISNULL(ah.LHeadName, CONCAT('#', a.LHeadId))"], ["Amount", "a.Amount", "money"]],
      from: `dbo.ExpenseHeadAllocation a LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = a.LHeadId
             WHERE a.SourceType = 'ExpenseBooking' AND a.SourceId = @id ORDER BY a.AllocationId` },
  },
  workorder: {
    page: "engineering-work-order",
    fields: [["Contractor", "con.LHeadName"], ["Date", "h.DocumentDate", "date"], ["Company", "c.name"], ["Project", "pr.name"],
      ["Total", "h.TotalAmount", "money"], ["Remarks", "h.Remarks"], ["Approved by", "h.ApprovedBy"], ["Approved on", "h.ApprovedAt", "date"],
      ["Rejection note", "h.RejectionNote"]],
    from: `dbo.WorkOrderHeader h LEFT JOIN dbo.AccountHeadMaster con ON con.LHeadId = h.ContractorId
           LEFT JOIN dbo.enterprise c ON c.id = h.CompanyId LEFT JOIN dbo.enterprise pr ON pr.id = h.ProjectId WHERE h.Id = @id`,
    lines: { title: "Activities",
      cols: [["Group", "COALESCE(ag.activity_name, a.AGroupName)"], ["Activity", "COALESCE(act.activity_name, a.ActivityName)"],
        ["Area", "a.Area", "num"], ["Unit", "uom.UOMName"], ["Rate", "a.Rate", "money"],
        ["Labour", "a.LabourAmount", "money"], ["Material", "a.MaterialAmount", "money"], ["Total", "a.GrandTotal", "money"]],
      from: `dbo.WorkOrderActivities a LEFT JOIN dbo.EngineeringActivityMaster ag ON ag.id = a.ActivityGroupId
             LEFT JOIN dbo.EngineeringActivityMaster act ON act.id = a.ActivityId LEFT JOIN dbo.UOMMaster uom ON uom.Id = a.UOMId
             WHERE a.WorkOrderHeaderId = @id ORDER BY a.Id` },
  },
  saleorder: {
    page: "sale-order",
    fields: [["Buyer", "COALESCE(buyer.LHeadName, tc.name)"], ["Date", "so.OrderDate", "date"], ["From", "fc.name"],
      ["Basic", "so.BasicAmount", "money"], ["Tax", "so.TaxAmount", "money"], ["Total", "so.TotalAmount", "money"], ["Remarks", "so.Remarks"]],
    from: `dbo.SaleOrders so LEFT JOIN dbo.AccountHeadMaster buyer ON buyer.LHeadId = so.BuyerLHeadId
           LEFT JOIN dbo.enterprise tc ON tc.id = so.ToCompanyID LEFT JOIN dbo.enterprise fc ON fc.id = so.FromCompanyID
           WHERE so.SaleOrderID = @id`,
    lines: { title: "Items",
      cols: [["Item", "j.itemName"], ["Qty", "j.qty", "num"], ["Unit", "j.uom"], ["Rate", "j.rate", "money"], ["GST %", "j.gstRate", "num"],
        ["Tax", "j.taxAmount", "money"], ["Total", "j.total", "money"]],
      from: `dbo.SaleOrders so CROSS APPLY OPENJSON(CASE WHEN ISJSON(so.SaleItems) = 1 THEN so.SaleItems ELSE '[]' END)
             WITH (itemName nvarchar(400), qty decimal(18,3), uom nvarchar(50), rate decimal(18,2), gstRate decimal(9,2), taxAmount decimal(18,2), total decimal(18,2)) j
             WHERE so.SaleOrderID = @id` },
  },
  saleinvoice: {
    page: "sale-invoice",
    fields: [["Customer", "ah.LHeadName"], ["Date", "si.InvoiceDate", "date"], ["Sale order", "so.DocNo"], ["Company", "c.name"],
      ["Project", "pr.name"], ["Amount", "si.Amount", "money"], ["Received", "si.AmountReceived", "money"], ["Remarks", "si.Remarks"]],
    from: `dbo.SaleInvoices si LEFT JOIN dbo.AccountHeadMaster ah ON ah.LHeadId = si.CustomerID
           LEFT JOIN dbo.SaleOrders so ON so.SaleOrderID = si.SaleOrderID
           LEFT JOIN dbo.enterprise c ON c.id = si.CompanyId LEFT JOIN dbo.enterprise pr ON pr.id = si.ProjectId
           WHERE si.SaleInvoiceID = @id`,
  },
};

router.get("/activity-doc", async (req, res) => {
  try {
    const view = DOC_VIEWS[String(req.query.kind || "")];
    const id = parseInt(req.query.id, 10);
    if (!view || !Number.isFinite(id)) return res.json({ fields: [], lines: null });
    if (!(await hasAnyPageAction(req, view.page, ["view"]))) return res.status(403).json(await deniedBody(view.page, "view"));

    const pool = getPool();
    const head = await pool.request().input("id", sql.Int, id)
      .query(`SELECT ${view.fields.map(([, expr], i) => `${expr} AS f${i}`).join(", ")} FROM ${view.from}`);
    const row = head.recordset[0];
    if (!row) return res.status(404).json({ error: "This document no longer exists" });
    const fields = view.fields
      .map(([label, , type = "text"], i) => ({ label, type, value: row[`f${i}`] }))
      .filter((f) => f.value != null && String(f.value).trim() !== "");

    let lines = null;
    if (view.lines) {
      const r = await pool.request().input("id", sql.Int, id)
        .query(`SELECT ${view.lines.cols.map(([, expr], i) => `${expr} AS c${i}`).join(", ")} FROM ${view.lines.from}`);
      lines = {
        title: view.lines.title,
        columns: view.lines.cols.map(([label, , type = "text"]) => ({ label, type })),
        rows: r.recordset.map((x) => view.lines.cols.map((_, i) => x[`c${i}`] ?? null)),
      };
    }
    res.json({ fields, lines });
  } catch (err) {
    console.error("[homeActivity] GET /activity-doc:", err.message);
    res.status(500).json({ error: "Failed to load the document" });
  }
});

module.exports = router;
